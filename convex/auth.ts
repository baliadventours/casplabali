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
import { ConvexError, v } from 'convex/values';
import { BOSS_EMAILS, BOSS_ROLES, MANAGER_OR_BOSS_ROLES, STAFF_ROLES } from './collections';

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const RESET_TTL_MS = 60 * 60 * 1000; // 1 hour

const internalUpsertGoogleRef = makeFunctionReference<'mutation'>(
  'auth:internalUpsertGoogleAccount'
);

function throwAuthError(code: string, message: string): never {
  throw new ConvexError({ code, message });
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  const out = new Uint8Array(Math.floor(clean.length / 2));
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function randomHex(byteLength = 24): string {
  const bytes = new Uint8Array(byteLength);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < byteLength; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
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

// Pure-TS FIPS 180-4 SHA-256 fallback so session token hashing inside V8 queries/mutations
// never crashes even if crypto.subtle is restricted in an isolate.
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256HexFallback(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
      const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => n.toString(16).padStart(8, '0'))
    .join('');
}

export async function sha256Hex(value: string): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.digest === 'function') {
    try {
      const encoded = new TextEncoder().encode(value);
      const digest = await crypto.subtle.digest('SHA-256', encoded);
      return bytesToHex(new Uint8Array(digest));
    } catch {
      return sha256HexFallback(value);
    }
  }
  return sha256HexFallback(value);
}

async function hashPassword(password: string, saltHex: string): Promise<string> {
  if (typeof crypto === 'undefined' || !crypto.subtle) {
    throwAuthError(
      'auth/service-unavailable',
      'Authentication service is updating. Please refresh the page and try again.'
    );
  }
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

async function storeSessionByHash(
  db: GenericDatabaseWriter<GenericDataModel>,
  tokenHash: string,
  user: {
    uid: string;
    email: string;
    displayName: string;
    photoURL?: string;
    role: string;
  }
) {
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
  return user;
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
  await storeSessionByHash(db, tokenHash, user);
  return { token, user };
}

export async function resolveSessionFromTokenHash(
  db: GenericDatabaseReader<GenericDataModel>,
  tokenHash: string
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
  if (!tokenHash) return null;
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

export async function resolveSessionFromToken(
  db: GenericDatabaseReader<GenericDataModel>,
  token?: string | null
) {
  const clean = (token || '').trim();
  if (!clean || clean === 'undefined' || clean === 'null') return null;

  const tokenHash = await sha256Hex(clean);
  return await resolveSessionFromTokenHash(db, tokenHash);
}

// =============================================================================
// Internal Atomic DB Primitives (Called exclusively by `convex/authNode.ts`)
// =============================================================================

export const internalGetSignInContext = internalQueryGeneric({
  args: {
    email: v.string(),
  },
  handler: async (ctx, args) => {
    const email = args.email.trim().toLowerCase();
    const account: any = await ctx.db
      .query('auth_accounts')
      .withIndex('by_email', (q) => q.eq('email', email))
      .first();

    if (account) {
      return {
        found: true as const,
        accountId: account._id,
        uid: String(account.uid),
        email: String(account.email),
        displayName: String(account.displayName || email.split('@')[0]),
        photoURL: typeof account.photoURL === 'string' ? account.photoURL : undefined,
        role: String(account.role || 'customer'),
        passwordHash: typeof account.passwordHash === 'string' ? account.passwordHash : undefined,
        passwordSalt: typeof account.passwordSalt === 'string' ? account.passwordSalt : undefined,
      };
    }

    const migratedUser = await ctx.db
      .query('users')
      .withIndex('by_email', (q) => q.eq('email', email))
      .first();
    const anyAccount = await ctx.db.query('auth_accounts').first();

    return {
      found: false as const,
      hasMigratedUser: Boolean(migratedUser),
      hasAnyAccount: Boolean(anyAccount),
    };
  },
});

export const internalCompleteSignIn = internalMutationGeneric({
  args: {
    email: v.string(),
    sessionTokenHash: v.string(),
  },
  handler: async (ctx, args) => {
    const email = args.email.trim().toLowerCase();
    const account: any = await ctx.db
      .query('auth_accounts')
      .withIndex('by_email', (q) => q.eq('email', email))
      .first();
    if (!account) {
      throwAuthError('auth/invalid-credential', 'Invalid email or password.');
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

    const user = {
      uid: String(account.uid),
      email,
      displayName: String(account.displayName || email.split('@')[0]),
      photoURL: typeof account.photoURL === 'string' ? account.photoURL : undefined,
      role: finalRole,
    };

    await storeSessionByHash(ctx.db, args.sessionTokenHash, user);
    return user;
  },
});

export const internalCompleteSignUp = internalMutationGeneric({
  args: {
    email: v.string(),
    displayName: v.optional(v.string()),
    passwordHash: v.string(),
    passwordSalt: v.string(),
    fallbackUid: v.string(),
    sessionTokenHash: v.string(),
  },
  handler: async (ctx, args) => {
    const email = args.email.trim().toLowerCase();
    const existingAccount: any = await ctx.db
      .query('auth_accounts')
      .withIndex('by_email', (q) => q.eq('email', email))
      .first();

    if (existingAccount && existingAccount.passwordHash) {
      throwAuthError(
        'auth/email-already-in-use',
        'An account with this email already exists. Please sign in.'
      );
    }

    const existingUserDoc: any = await ctx.db
      .query('users')
      .withIndex('by_email', (q) => q.eq('email', email))
      .first();

    const uid = existingAccount?.uid || existingUserDoc?.docId || args.fallbackUid;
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
        passwordHash: args.passwordHash,
        passwordSalt: args.passwordSalt,
        provider: 'password',
        role: finalRole,
        updatedAt: now,
      });
    } else {
      await ctx.db.insert('auth_accounts', {
        uid,
        email,
        displayName: cleanName,
        passwordHash: args.passwordHash,
        passwordSalt: args.passwordSalt,
        provider: 'password',
        role: finalRole,
        createdAt: now,
        updatedAt: now,
      });
    }

    const user = {
      uid,
      email,
      displayName: cleanName,
      photoURL: existingAccount?.photoURL || existingUserDoc?.data?.photoURL,
      role: finalRole,
    };

    await storeSessionByHash(ctx.db, args.sessionTokenHash, user);
    return user;
  },
});

export const internalCompletePasswordReset = internalMutationGeneric({
  args: {
    resetTokenHash: v.string(),
    passwordHash: v.string(),
    passwordSalt: v.string(),
    sessionTokenHash: v.string(),
  },
  handler: async (ctx, args) => {
    const resetRow: any = await ctx.db
      .query('auth_reset_tokens')
      .withIndex('by_tokenHash', (q) => q.eq('tokenHash', args.resetTokenHash))
      .first();

    if (!resetRow || resetRow.usedAt || Number(resetRow.expiresAt) <= Date.now()) {
      throwAuthError(
        'auth/invalid-reset-token',
        'Password reset link is invalid or has expired. Please request a new one.'
      );
    }

    const now = new Date().toISOString();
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
        passwordHash: args.passwordHash,
        passwordSalt: args.passwordSalt,
        provider: 'password',
        updatedAt: now,
      });
    } else {
      await ctx.db.insert('auth_accounts', {
        uid,
        email: resetRow.email,
        displayName,
        passwordHash: args.passwordHash,
        passwordSalt: args.passwordSalt,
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

    const user = {
      uid,
      email: resetRow.email,
      displayName,
      photoURL,
      role: finalRole,
    };

    await storeSessionByHash(ctx.db, args.sessionTokenHash, user);
    return user;
  },
});

export const internalCompleteProfileUpdate = internalMutationGeneric({
  args: {
    sessionTokenHash: v.string(),
    displayName: v.optional(v.string()),
    photoURL: v.optional(v.string()),
    email: v.optional(v.string()),
    newPasswordHash: v.optional(v.string()),
    newPasswordSalt: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const session = await resolveSessionFromTokenHash(ctx.db, args.sessionTokenHash);
    if (!session) {
      throwAuthError('auth/unauthorized', 'Unauthorized: Please sign in again.');
    }

    const account: any = await ctx.db
      .query('auth_accounts')
      .withIndex('by_uid', (q) => q.eq('uid', session.uid))
      .first();

    if (!account) {
      throwAuthError('auth/user-not-found', 'Account not found.');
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
          throwAuthError('auth/email-already-in-use', 'That email address is already in use.');
        }
        updates.email = nextEmail;
      }
    }
    if (args.newPasswordHash && args.newPasswordSalt) {
      updates.passwordSalt = args.newPasswordSalt;
      updates.passwordHash = args.newPasswordHash;
    }

    await ctx.db.patch(account._id, updates);

    const sessRow: any = await ctx.db
      .query('auth_sessions')
      .withIndex('by_tokenHash', (q) => q.eq('tokenHash', args.sessionTokenHash))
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

export const internalCompleteAdminProvision = internalMutationGeneric({
  args: {
    sessionTokenHash: v.string(),
    email: v.string(),
    displayName: v.string(),
    role: v.optional(v.string()),
    passwordHash: v.string(),
    passwordSalt: v.string(),
    fallbackUid: v.string(),
  },
  handler: async (ctx, args) => {
    const actor = await resolveSessionFromTokenHash(ctx.db, args.sessionTokenHash);
    if (!actor || !actor.isManagerOrBoss) {
      throwAuthError(
        'auth/permission-denied',
        'Unauthorized: Super Admin or Manager privileges required to provision accounts.'
      );
    }

    const email = args.email.trim().toLowerCase();
    const displayName = args.displayName.trim() || email.split('@')[0];

    const existing: any = await ctx.db
      .query('auth_accounts')
      .withIndex('by_email', (q) => q.eq('email', email))
      .first();

    if (existing && existing.passwordHash) {
      throwAuthError('auth/email-already-in-use', 'An account with this email already exists.');
    }

    const existingUserDoc: any = await ctx.db
      .query('users')
      .withIndex('by_email', (q) => q.eq('email', email))
      .first();

    const uid = existing?.uid || existingUserDoc?.docId || args.fallbackUid;
    const now = new Date().toISOString();

    const requestedRole = (args.role || 'customer').trim().toLowerCase();
    const safeRole = BOSS_ROLES.has(requestedRole) && !actor.isBoss ? 'manager' : requestedRole;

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
        passwordHash: args.passwordHash,
        passwordSalt: args.passwordSalt,
        provider: 'password',
        role: finalRole,
        updatedAt: now,
      });
    } else {
      await ctx.db.insert('auth_accounts', {
        uid,
        email,
        displayName,
        passwordHash: args.passwordHash,
        passwordSalt: args.passwordSalt,
        provider: 'password',
        role: finalRole,
        createdAt: now,
        updatedAt: now,
      });
    }

    return { uid, email, displayName, role: finalRole };
  },
});

// =============================================================================
// Public Auth Mutations & Queries (Kept compatible for cached PWA clients too)
// =============================================================================

export const signUp = mutationGeneric({
  args: {
    email: v.string(),
    password: v.string(),
    displayName: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const email = args.email.trim().toLowerCase();
    if (!email || !email.includes('@')) {
      throwAuthError('auth/invalid-email', 'Please enter a valid email address.');
    }
    if (!args.password || args.password.length < 6) {
      throwAuthError('auth/weak-password', 'Password must be at least 6 characters.');
    }

    const existingAccount: any = await ctx.db
      .query('auth_accounts')
      .withIndex('by_email', (q) => q.eq('email', email))
      .first();

    if (existingAccount && existingAccount.passwordHash) {
      throwAuthError(
        'auth/email-already-in-use',
        'An account with this email already exists. Please sign in.'
      );
    }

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
      throwAuthError('auth/invalid-credential', 'Email and password are required.');
    }

    const account: any = await ctx.db
      .query('auth_accounts')
      .withIndex('by_email', (q) => q.eq('email', email))
      .first();

    if (!account) {
      const anyAccount = await ctx.db.query('auth_accounts').first();
      if (!anyAccount) {
        throwAuthError(
          'auth/setup-required',
          'No accounts exist in Convex yet. Click "Sign up" below to create your Super Admin account.'
        );
      }
      const migratedUser = await ctx.db
        .query('users')
        .withIndex('by_email', (q) => q.eq('email', email))
        .first();
      if (migratedUser) {
        throwAuthError(
          'auth/password-setup-required',
          'This account does not have a Convex password yet. Click "Sign up" or "Forgot password?" to set your password.'
        );
      }
      throwAuthError('auth/invalid-credential', 'Invalid email or password.');
    }

    if (!account.passwordHash || !account.passwordSalt) {
      throwAuthError(
        'auth/password-setup-required',
        'This account uses Google Sign-In or needs a password. Use Google Sign-In, "Sign up", or "Forgot password?".'
      );
    }

    const computed = await hashPassword(args.password, account.passwordSalt);
    if (!timingSafeEqual(computed, account.passwordHash)) {
      throwAuthError('auth/invalid-credential', 'Invalid email or password.');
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
      throwAuthError('auth/unauthorized', 'Unauthorized: Please sign in again.');
    }

    const account: any = await ctx.db
      .query('auth_accounts')
      .withIndex('by_uid', (q) => q.eq('uid', session.uid))
      .first();

    if (!account) {
      throwAuthError('auth/user-not-found', 'Account not found.');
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
          throwAuthError('auth/email-already-in-use', 'That email address is already in use.');
        }
        updates.email = nextEmail;
      }
    }
    if (args.newPassword !== undefined) {
      if (args.newPassword.length < 6) {
        throwAuthError('auth/weak-password', 'Password must be at least 6 characters.');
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
      throwAuthError(
        'auth/permission-denied',
        'Unauthorized: Super Admin or Manager privileges required to provision accounts.'
      );
    }

    const email = args.email.trim().toLowerCase();
    const displayName = args.displayName.trim() || email.split('@')[0];
    if (!email || !email.includes('@')) {
      throwAuthError('auth/invalid-email', 'Valid email is required.');
    }
    if (!args.password || args.password.length < 6) {
      throwAuthError('auth/weak-password', 'Temporary password must be at least 6 characters.');
    }

    const existing: any = await ctx.db
      .query('auth_accounts')
      .withIndex('by_email', (q) => q.eq('email', email))
      .first();

    if (existing && existing.passwordHash) {
      throwAuthError('auth/email-already-in-use', 'An account with this email already exists.');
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
    const safeRole = BOSS_ROLES.has(requestedRole) && !actor.isBoss ? 'manager' : requestedRole;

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
      throwAuthError('auth/invalid-reset-token', 'Reset token is missing.');
    }
    if (!args.newPassword || args.newPassword.length < 6) {
      throwAuthError('auth/weak-password', 'New password must be at least 6 characters.');
    }

    const tokenHash = await sha256Hex(cleanToken);
    const resetRow: any = await ctx.db
      .query('auth_reset_tokens')
      .withIndex('by_tokenHash', (q) => q.eq('tokenHash', tokenHash))
      .first();

    if (!resetRow || resetRow.usedAt || Number(resetRow.expiresAt) <= Date.now()) {
      throwAuthError(
        'auth/invalid-reset-token',
        'Password reset link is invalid or has expired. Please request a new one.'
      );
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
      throwAuthError('auth/invalid-credential', 'Missing Google credential.');
    }

    const res = await fetch(
      `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(cleanToken)}`
    );
    if (!res.ok) {
      throwAuthError('auth/invalid-credential', 'Google sign-in token verification failed.');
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
      throwAuthError('auth/invalid-email', 'Google account email is missing or not verified.');
    }

    return await ctx.runMutation(internalUpsertGoogleRef, {
      email: payload.email.toLowerCase(),
      displayName: payload.name || payload.email.split('@')[0],
      photoURL: payload.picture,
      googleSub: payload.sub,
    });
  },
});
