import {
  actionGeneric,
  internalMutationGeneric,
  internalQueryGeneric,
  makeFunctionReference,
  mutationGeneric,
  queryGeneric,
  type GenericDatabaseReader,
  type GenericDatabaseWriter,
  type GenericDataModel,
} from 'convex/server';
import { v } from 'convex/values';
import { BOSS_EMAILS, BOSS_ROLES, MANAGER_OR_BOSS_ROLES, STAFF_ROLES } from './collections';

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const RESET_TTL_MS = 60 * 60 * 1000; // 1 hour

const internalUpsertGoogleRef = makeFunctionReference<'mutation'>(
  'auth:internalUpsertGoogleAccount'
);

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function randomHex(byteLength = 24): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

function timingSafeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) {
    mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return mismatch === 0;
}

export async function sha256Hex(value: string): Promise<string> {
  const encoded = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  return bytesToHex(new Uint8Array(digest));
}

async function hashPassword(password: string, saltHex: string): Promise<string> {
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );
  const saltBytes = hexToBytes(saltHex);
  const derived = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: saltBytes.buffer as ArrayBuffer,
      iterations: 100_000,
      hash: 'SHA-256',
    },
    keyMaterial,
    256
  );
  return bytesToHex(new Uint8Array(derived));
}

function isBossEmail(email: string): boolean {
  const clean = email.trim().toLowerCase();
  const extraBoss = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  return BOSS_EMAILS.includes(clean) || (Boolean(extraBoss) && clean === extraBoss);
}

async function resolveUserDocRole(
  db: GenericDatabaseReader<GenericDataModel>,
  uid: string,
  email: string,
  fallbackRole = 'customer'
): Promise<string> {
  if (isBossEmail(email)) {
    return 'boss';
  }
  let userRow: any = await db
    .query('users')
    .withIndex('by_docId', (q) => q.eq('docId', uid))
    .first();
  if (!userRow && email) {
    userRow = await db
      .query('users')
      .withIndex('by_email', (q) => q.eq('email', email))
      .first();
  }
  const resolved = String(userRow?.data?.role || userRow?.role || fallbackRole || 'customer')
    .trim()
    .toLowerCase();
  if (resolved === 'admin' || resolved === 'superadmin') return 'boss';
  return resolved || 'customer';
}

async function ensureUsersProfileDoc(
  db: GenericDatabaseWriter<GenericDataModel>,
  params: {
    uid: string;
    email: string;
    displayName: string;
    photoURL?: string;
    role: string;
  }
) {
  const now = new Date().toISOString();
  const existing: any = await db
    .query('users')
    .withIndex('by_docId', (q) => q.eq('docId', params.uid))
    .first();

  // Claim any pre-assigned email profile created before signup
  let preAssigned: any = null;
  if (!existing && params.email) {
    preAssigned = await db
      .query('users')
      .withIndex('by_email', (q) => q.eq('email', params.email))
      .first();
  }

  const resolvedRole = isBossEmail(params.email)
    ? 'boss'
    : String(
        existing?.data?.role || preAssigned?.data?.role || params.role || 'customer'
      ).toLowerCase();

  const mergedData: Record<string, any> = {
    ...(preAssigned?.data || {}),
    ...(existing?.data || {}),
    id: params.uid,
    uid: params.uid,
    email: params.email,
    displayName:
      existing?.data?.displayName ||
      preAssigned?.data?.displayName ||
      params.displayName ||
      params.email.split('@')[0],
    ...(params.photoURL ? { photoURL: params.photoURL } : {}),
    role: resolvedRole,
    status: existing?.data?.status || preAssigned?.data?.status || 'active',
    updatedAt: now,
    createdAt: existing?.data?.createdAt || preAssigned?.data?.createdAt || now,
  };

  const record = {
    docId: params.uid,
    status: String(mergedData.status || 'active'),
    email: params.email,
    uid: params.uid,
    userId: params.uid,
    createdAt: String(mergedData.createdAt || now),
    updatedAt: now,
    data: mergedData,
  };

  if (existing) {
    await db.patch(existing._id, record);
  } else {
    await db.insert('users', record);
  }

  if (preAssigned && preAssigned._id !== existing?._id && preAssigned.docId !== params.uid) {
    await db.delete(preAssigned._id);
  }

  return resolvedRole;
}

async function issueSession(
  db: GenericDatabaseWriter<GenericDataModel>,
  user: {
    uid: string;
    email: string;
    displayName: string;
    photoURL?: string;
    role: string;
  }
) {
  const token = `caspla_sess_${randomHex(32)}`;
  const tokenHash = await sha256Hex(token);
  const nowIso = new Date().toISOString();
  await db.insert('auth_sessions', {
    tokenHash,
    uid: user.uid,
    email: user.email,
    displayName: user.displayName,
    ...(user.photoURL ? { photoURL: user.photoURL } : {}),
    role: user.role,
    expiresAt: Date.now() + SESSION_TTL_MS,
    createdAt: nowIso,
  });
  return { token, user };
}

export async function resolveSessionFromToken(
  db: GenericDatabaseReader<GenericDataModel>,
  token?: string | null
): Promise<{
  uid: string;
  email: string;
  displayName: string;
  photoURL?: string;
  role: string;
  isBoss: boolean;
  isManagerOrBoss: boolean;
  isStaff: boolean;
} | null> {
  const clean = (token || '').trim();
  if (!clean || clean === 'undefined' || clean === 'null') return null;

  const tokenHash = await sha256Hex(clean);
  const session: any = await db
    .query('auth_sessions')
    .withIndex('by_tokenHash', (q) => q.eq('tokenHash', tokenHash))
    .first();

  if (!session || Number(session.expiresAt) <= Date.now()) {
    return null;
  }

  const email = String(session.email || '').trim().toLowerCase();
  const uid = String(session.uid || '');
  const role = await resolveUserDocRole(db, uid, email, String(session.role || 'customer'));
  const bossByEmail = isBossEmail(email);
  const isBoss = bossByEmail || BOSS_ROLES.has(role);
  const isManagerOrBoss = isBoss || MANAGER_OR_BOSS_ROLES.has(role);
  const isStaff = isManagerOrBoss || STAFF_ROLES.has(role);

  return {
    uid,
    email,
    displayName: String(session.displayName || ''),
    photoURL: typeof session.photoURL === 'string' ? session.photoURL : undefined,
    role,
    isBoss,
    isManagerOrBoss,
    isStaff,
  };
}

export const signUp = mutationGeneric({
  args: {
    email: v.string(),
    password: v.string(),
    displayName: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const email = args.email.trim().toLowerCase();
    if (!email || !email.includes('@')) {
      throw new Error('Please enter a valid email address.');
    }
    if (!args.password || args.password.length < 6) {
      throw new Error('Password must be at least 6 characters.');
    }

    const existingAccount: any = await ctx.db
      .query('auth_accounts')
      .withIndex('by_email', (q) => q.eq('email', email))
      .first();

    if (existingAccount && existingAccount.passwordHash) {
      throw new Error('An account with this email already exists. Please sign in.');
    }

    // Reuse existing users docId if pre-assigned by admin or migrated
    const existingUserDoc: any = await ctx.db
      .query('users')
      .withIndex('by_email', (q) => q.eq('email', email))
      .first();

    const uid = existingAccount?.uid || existingUserDoc?.docId || `usr_${randomHex(12)}`;
    const salt = randomHex(16);
    const passwordHash = await hashPassword(args.password, salt);
    const now = new Date().toISOString();
    const cleanName =
      args.displayName?.trim() ||
      existingUserDoc?.data?.displayName ||
      email.split('@')[0];

    const initialRole = isBossEmail(email)
      ? 'boss'
      : String(existingUserDoc?.data?.role || existingAccount?.role || 'customer').toLowerCase();

    const finalRole = await ensureUsersProfileDoc(ctx.db, {
      uid,
      email,
      displayName: cleanName,
      photoURL: existingAccount?.photoURL || existingUserDoc?.data?.photoURL,
      role: initialRole,
    });

    if (existingAccount) {
      await ctx.db.patch(existingAccount._id, {
        uid,
        displayName: cleanName,
        passwordHash,
        passwordSalt: salt,
        provider: 'password',
        role: finalRole,
        updatedAt: now,
      });
    } else {
      await ctx.db.insert('auth_accounts', {
        uid,
        email,
        displayName: cleanName,
        passwordHash,
        passwordSalt: salt,
        provider: 'password',
        role: finalRole,
        createdAt: now,
        updatedAt: now,
      });
    }

    return await issueSession(ctx.db, {
      uid,
      email,
      displayName: cleanName,
      photoURL: existingAccount?.photoURL,
      role: finalRole,
    });
  },
});

export const signIn = mutationGeneric({
  args: {
    email: v.string(),
    password: v.string(),
  },
  handler: async (ctx, args) => {
    const email = args.email.trim().toLowerCase();
    if (!email || !args.password) {
      throw new Error('Email and password are required.');
    }

    const account: any = await ctx.db
      .query('auth_accounts')
      .withIndex('by_email', (q) => q.eq('email', email))
      .first();

    if (!account) {
      // Check if user migrated from Firestore without passwordHash yet
      const migratedUser = await ctx.db
        .query('users')
        .withIndex('by_email', (q) => q.eq('email', email))
        .first();
      if (migratedUser) {
        throw new Error(
          'Your account was migrated without a Convex password. Click "Forgot password?" to set your password.'
        );
      }
      throw new Error('Invalid email or password.');
    }

    if (!account.passwordHash || !account.passwordSalt) {
      throw new Error(
        'This account uses Google Sign-In or needs a password. Use Google Sign-In or "Forgot password?".'
      );
    }

    const computed = await hashPassword(args.password, account.passwordSalt);
    if (!timingSafeEqual(computed, account.passwordHash)) {
      throw new Error('Invalid email or password.');
    }

    const finalRole = await ensureUsersProfileDoc(ctx.db, {
      uid: account.uid,
      email,
      displayName: account.displayName,
      photoURL: account.photoURL,
      role: account.role,
    });

    if (finalRole !== account.role) {
      await ctx.db.patch(account._id, {
        role: finalRole,
        updatedAt: new Date().toISOString(),
      });
    }

    return await issueSession(ctx.db, {
      uid: account.uid,
      email,
      displayName: account.displayName,
      photoURL: account.photoURL,
      role: finalRole,
    });
  },
});

export const getSession = queryGeneric({
  args: {
    token: v.string(),
  },
  handler: async (ctx, args) => {
    const resolved = await resolveSessionFromToken(ctx.db, args.token);
    if (!resolved) return null;
    return {
      uid: resolved.uid,
      email: resolved.email,
      displayName: resolved.displayName,
      photoURL: resolved.photoURL,
      role: resolved.role,
    };
  },
});

export const signOut = mutationGeneric({
  args: {
    token: v.string(),
  },
  handler: async (ctx, args) => {
    const clean = args.token.trim();
    if (!clean) return { signedOut: true };
    const tokenHash = await sha256Hex(clean);
    const existing = await ctx.db
      .query('auth_sessions')
      .withIndex('by_tokenHash', (q) => q.eq('tokenHash', tokenHash))
      .first();
    if (existing) {
      await ctx.db.delete(existing._id);
    }
    return { signedOut: true };
  },
});

export const updateAccountProfile = mutationGeneric({
  args: {
    token: v.string(),
    displayName: v.optional(v.string()),
    photoURL: v.optional(v.string()),
    email: v.optional(v.string()),
    newPassword: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const session = await resolveSessionFromToken(ctx.db, args.token);
    if (!session) {
      throw new Error('Unauthorized: Please sign in again.');
    }

    const account: any = await ctx.db
      .query('auth_accounts')
      .withIndex('by_uid', (q) => q.eq('uid', session.uid))
      .first();

    if (!account) {
      throw new Error('Account not found.');
    }

    const now = new Date().toISOString();
    const updates: Record<string, any> = { updatedAt: now };

    if (args.displayName !== undefined) {
      updates.displayName = args.displayName.trim() || account.displayName;
    }
    if (args.photoURL !== undefined) {
      updates.photoURL = args.photoURL.trim();
    }
    if (args.email !== undefined) {
      const nextEmail = args.email.trim().toLowerCase();
      if (nextEmail && nextEmail !== account.email) {
        const collision: any = await ctx.db
          .query('auth_accounts')
          .withIndex('by_email', (q) => q.eq('email', nextEmail))
          .first();
        if (collision && collision.uid !== account.uid) {
          throw new Error('That email address is already in use.');
        }
        updates.email = nextEmail;
      }
    }
    if (args.newPassword !== undefined) {
      if (args.newPassword.length < 6) {
        throw new Error('Password must be at least 6 characters.');
      }
      const nextSalt = randomHex(16);
      updates.passwordSalt = nextSalt;
      updates.passwordHash = await hashPassword(args.newPassword, nextSalt);
    }

    await ctx.db.patch(account._id, updates);

    const tokenHash = await sha256Hex(args.token.trim());
    const sessRow: any = await ctx.db
      .query('auth_sessions')
      .withIndex('by_tokenHash', (q) => q.eq('tokenHash', tokenHash))
      .first();
    if (sessRow) {
      await ctx.db.patch(sessRow._id, {
        ...(updates.displayName ? { displayName: updates.displayName } : {}),
        ...(updates.photoURL !== undefined ? { photoURL: updates.photoURL } : {}),
        ...(updates.email ? { email: updates.email } : {}),
      });
    }

    const userRow: any = await ctx.db
      .query('users')
      .withIndex('by_docId', (q) => q.eq('docId', session.uid))
      .first();
    if (userRow) {
      const nextUserData = {
        ...(userRow.data || {}),
        ...(updates.displayName ? { displayName: updates.displayName } : {}),
        ...(updates.photoURL !== undefined ? { photoURL: updates.photoURL } : {}),
        ...(updates.email ? { email: updates.email } : {}),
        updatedAt: now,
      };
      await ctx.db.patch(userRow._id, {
        ...(updates.email ? { email: updates.email } : {}),
        updatedAt: now,
        data: nextUserData,
      });
    }

    return {
      uid: session.uid,
      email: updates.email || account.email,
      displayName: updates.displayName || account.displayName,
      photoURL: updates.photoURL !== undefined ? updates.photoURL : account.photoURL,
    };
  },
});

export const adminProvisionUser = mutationGeneric({
  args: {
    token: v.string(),
    email: v.string(),
    password: v.string(),
    displayName: v.string(),
    role: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const actor = await resolveSessionFromToken(ctx.db, args.token);
    if (!actor || !actor.isManagerOrBoss) {
      throw new Error('Unauthorized: Boss or Manager privileges required to provision accounts.');
    }

    const email = args.email.trim().toLowerCase();
    const displayName = args.displayName.trim() || email.split('@')[0];
    if (!email || !email.includes('@')) {
      throw new Error('Valid email is required.');
    }
    if (!args.password || args.password.length < 6) {
      throw new Error('Temporary password must be at least 6 characters.');
    }

    const existing: any = await ctx.db
      .query('auth_accounts')
      .withIndex('by_email', (q) => q.eq('email', email))
      .first();

    if (existing && existing.passwordHash) {
      throw new Error('An account with this email already exists.');
    }

    const existingUserDoc: any = await ctx.db
      .query('users')
      .withIndex('by_email', (q) => q.eq('email', email))
      .first();

    const uid = existing?.uid || existingUserDoc?.docId || `usr_${randomHex(12)}`;
    const salt = randomHex(16);
    const passwordHash = await hashPassword(args.password, salt);
    const now = new Date().toISOString();

    const requestedRole = (args.role || 'customer').trim().toLowerCase();
    const safeRole =
      (BOSS_ROLES.has(requestedRole) && !actor.isBoss)
        ? 'manager'
        : requestedRole;

    const finalRole = await ensureUsersProfileDoc(ctx.db, {
      uid,
      email,
      displayName,
      role: safeRole,
    });

    if (existing) {
      await ctx.db.patch(existing._id, {
        uid,
        displayName,
        passwordHash,
        passwordSalt: salt,
        provider: 'password',
        role: finalRole,
        updatedAt: now,
      });
    } else {
      await ctx.db.insert('auth_accounts', {
        uid,
        email,
        displayName,
        passwordHash,
        passwordSalt: salt,
        provider: 'password',
        role: finalRole,
        createdAt: now,
        updatedAt: now,
      });
    }

    return { uid, email, displayName, role: finalRole };
  },
});

export const confirmPasswordReset = mutationGeneric({
  args: {
    token: v.string(),
    newPassword: v.string(),
  },
  handler: async (ctx, args) => {
    const cleanToken = args.token.trim();
    if (!cleanToken) {
      throw new Error('Reset token is missing.');
    }
    if (!args.newPassword || args.newPassword.length < 6) {
      throw new Error('New password must be at least 6 characters.');
    }

    const tokenHash = await sha256Hex(cleanToken);
    const resetRow: any = await ctx.db
      .query('auth_reset_tokens')
      .withIndex('by_tokenHash', (q) => q.eq('tokenHash', tokenHash))
      .first();

    if (!resetRow || resetRow.usedAt || Number(resetRow.expiresAt) <= Date.now()) {
      throw new Error('Password reset link is invalid or has expired. Please request a new one.');
    }

    const now = new Date().toISOString();
    const salt = randomHex(16);
    const passwordHash = await hashPassword(args.newPassword, salt);

    const account: any = await ctx.db
      .query('auth_accounts')
      .withIndex('by_email', (q) => q.eq('email', resetRow.email))
      .first();

    let uid = resetRow.uid;
    let displayName = resetRow.email.split('@')[0];
    let photoURL: string | undefined;

    if (account) {
      uid = account.uid;
      displayName = account.displayName;
      photoURL = account.photoURL;
      await ctx.db.patch(account._id, {
        passwordHash,
        passwordSalt: salt,
        provider: 'password',
        updatedAt: now,
      });
    } else {
      await ctx.db.insert('auth_accounts', {
        uid,
        email: resetRow.email,
        displayName,
        passwordHash,
        passwordSalt: salt,
        provider: 'password',
        role: isBossEmail(resetRow.email) ? 'boss' : 'customer',
        createdAt: now,
        updatedAt: now,
      });
    }

    await ctx.db.patch(resetRow._id, { usedAt: now });

    const finalRole = await ensureUsersProfileDoc(ctx.db, {
      uid,
      email: resetRow.email,
      displayName,
      photoURL,
      role: isBossEmail(resetRow.email) ? 'boss' : 'customer',
    });

    return await issueSession(ctx.db, {
      uid,
      email: resetRow.email,
      displayName,
      photoURL,
      role: finalRole,
    });
  },
});

export const internalCreateResetToken = internalMutationGeneric({
  args: {
    email: v.string(),
  },
  handler: async (ctx, args) => {
    const email = args.email.trim().toLowerCase();
    if (!email) return { found: false as const };

    const account: any = await ctx.db
      .query('auth_accounts')
      .withIndex('by_email', (q) => q.eq('email', email))
      .first();
    const userDoc: any = await ctx.db
      .query('users')
      .withIndex('by_email', (q) => q.eq('email', email))
      .first();

    if (!account && !userDoc && !isBossEmail(email)) {
      return { found: false as const };
    }

    const uid = account?.uid || userDoc?.docId || `usr_${randomHex(12)}`;
    const displayName =
      account?.displayName ||
      userDoc?.data?.displayName ||
      email.split('@')[0];

    const rawToken = `rst_${randomHex(24)}`;
    const tokenHash = await sha256Hex(rawToken);
    const now = new Date().toISOString();

    await ctx.db.insert('auth_reset_tokens', {
      tokenHash,
      uid,
      email,
      expiresAt: Date.now() + RESET_TTL_MS,
      createdAt: now,
    });

    return {
      found: true as const,
      token: rawToken,
      email,
      displayName,
    };
  },
});

export const internalVerifySession = internalQueryGeneric({
  args: {
    token: v.string(),
  },
  handler: async (ctx, args) => {
    return await resolveSessionFromToken(ctx.db, args.token);
  },
});

export const internalUpsertGoogleAccount = internalMutationGeneric({
  args: {
    email: v.string(),
    displayName: v.string(),
    photoURL: v.optional(v.string()),
    googleSub: v.string(),
  },
  handler: async (ctx, args) => {
    const email = args.email.trim().toLowerCase();
    const existing: any = await ctx.db
      .query('auth_accounts')
      .withIndex('by_email', (q) => q.eq('email', email))
      .first();
    const existingUserDoc: any = await ctx.db
      .query('users')
      .withIndex('by_email', (q) => q.eq('email', email))
      .first();

    const uid = existing?.uid || existingUserDoc?.docId || `usr_${randomHex(12)}`;
    const now = new Date().toISOString();
    const displayName = args.displayName || existing?.displayName || email.split('@')[0];
    const photoURL = args.photoURL || existing?.photoURL;

    const finalRole = await ensureUsersProfileDoc(ctx.db, {
      uid,
      email,
      displayName,
      photoURL,
      role: isBossEmail(email) ? 'boss' : String(existing?.role || 'customer'),
    });

    if (existing) {
      await ctx.db.patch(existing._id, {
        displayName,
        ...(photoURL ? { photoURL } : {}),
        role: finalRole,
        updatedAt: now,
      });
    } else {
      await ctx.db.insert('auth_accounts', {
        uid,
        email,
        displayName,
        ...(photoURL ? { photoURL } : {}),
        provider: 'google',
        role: finalRole,
        createdAt: now,
        updatedAt: now,
      });
    }

    return await issueSession(ctx.db, {
      uid,
      email,
      displayName,
      photoURL,
      role: finalRole,
    });
  },
});

export const signInWithGoogle = actionGeneric({
  args: {
    idToken: v.string(),
  },
  handler: async (ctx, args) => {
    const cleanToken = args.idToken.trim();
    if (!cleanToken) {
      throw new Error('Missing Google credential.');
    }

    const res = await fetch(
      `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(cleanToken)}`
    );
    if (!res.ok) {
      throw new Error('Google sign-in token verification failed.');
    }
    const payload = (await res.json()) as {
      email?: string;
      email_verified?: string | boolean;
      name?: string;
      picture?: string;
      sub?: string;
    };

    const verified =
      payload.email_verified === true || payload.email_verified === 'true';
    if (!payload.email || !verified || !payload.sub) {
      throw new Error('Google account email is missing or not verified.');
    }

    return await ctx.runMutation(internalUpsertGoogleRef, {
      email: payload.email.toLowerCase(),
      displayName: payload.name || payload.email.split('@')[0],
      photoURL: payload.picture,
      googleSub: payload.sub,
    });
  },
});
