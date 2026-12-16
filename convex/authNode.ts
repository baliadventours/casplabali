'use node';

import crypto from 'node:crypto';
import { actionGeneric, makeFunctionReference } from 'convex/server';
import { ConvexError, v } from 'convex/values';

const internalGetSignInContextRef = makeFunctionReference<'query'>(
  'auth:internalGetSignInContext'
);
const internalCompleteSignInRef = makeFunctionReference<'mutation'>(
  'auth:internalCompleteSignIn'
);
const internalCompleteSignUpRef = makeFunctionReference<'mutation'>(
  'auth:internalCompleteSignUp'
);
const internalCompletePasswordResetRef = makeFunctionReference<'mutation'>(
  'auth:internalCompletePasswordReset'
);
const internalCompleteProfileUpdateRef = makeFunctionReference<'mutation'>(
  'auth:internalCompleteProfileUpdate'
);
const internalCompleteAdminProvisionRef = makeFunctionReference<'mutation'>(
  'auth:internalCompleteAdminProvision'
);

function throwAuthError(code: string, message: string): never {
  throw new ConvexError({ code, message });
}

function randomHexNode(byteLength = 24): string {
  return crypto.randomBytes(byteLength).toString('hex');
}

function sha256HexNode(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function hashPasswordNode(password: string, saltHex: string): string {
  const saltBuf = Buffer.from(saltHex.trim(), 'hex');
  return crypto.pbkdf2Sync(password, saltBuf, 100_000, 32, 'sha256').toString('hex');
}

function timingSafeEqualHex(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export const signIn = actionGeneric({
  args: {
    email: v.string(),
    password: v.string(),
  },
  handler: async (ctx, args) => {
    const email = args.email.trim().toLowerCase();
    if (!email || !args.password) {
      throwAuthError('auth/invalid-credential', 'Email and password are required.');
    }

    const lookup = (await ctx.runQuery(internalGetSignInContextRef, {
      email,
    })) as {
      found: boolean;
      uid?: string;
      email?: string;
      displayName?: string;
      photoURL?: string;
      role?: string;
      passwordHash?: string;
      passwordSalt?: string;
      hasMigratedUser?: boolean;
      hasAnyAccount?: boolean;
    };

    if (!lookup.found) {
      if (!lookup.hasAnyAccount) {
        throwAuthError(
          'auth/setup-required',
          'No accounts exist in Convex yet. Click "Sign up" below to create your Super Admin account.'
        );
      }
      if (lookup.hasMigratedUser) {
        throwAuthError(
          'auth/password-setup-required',
          'This account does not have a Convex password yet. Click "Sign up" or "Forgot password?" to set your password.'
        );
      }
      throwAuthError('auth/invalid-credential', 'Invalid email or password.');
    }

    if (!lookup.passwordHash || !lookup.passwordSalt) {
      throwAuthError(
        'auth/password-setup-required',
        'This account uses Google Sign-In or needs a password. Use Google Sign-In, "Sign up", or "Forgot password?".'
      );
    }

    const computed = hashPasswordNode(args.password, lookup.passwordSalt);
    if (!timingSafeEqualHex(computed, lookup.passwordHash)) {
      throwAuthError('auth/invalid-credential', 'Invalid email or password.');
    }

    const token = `caspla_sess_${randomHexNode(32)}`;
    const sessionTokenHash = sha256HexNode(token);
    const user = await ctx.runMutation(internalCompleteSignInRef, {
      email,
      sessionTokenHash,
    });

    return { token, user };
  },
});

export const signUp = actionGeneric({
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

    const passwordSalt = randomHexNode(16);
    const passwordHash = hashPasswordNode(args.password, passwordSalt);
    const fallbackUid = `usr_${randomHexNode(12)}`;
    const token = `caspla_sess_${randomHexNode(32)}`;
    const sessionTokenHash = sha256HexNode(token);

    const user = await ctx.runMutation(internalCompleteSignUpRef, {
      email,
      ...(args.displayName !== undefined ? { displayName: args.displayName } : {}),
      passwordHash,
      passwordSalt,
      fallbackUid,
      sessionTokenHash,
    });

    return { token, user };
  },
});

export const confirmPasswordReset = actionGeneric({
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

    const resetTokenHash = sha256HexNode(cleanToken);
    const passwordSalt = randomHexNode(16);
    const passwordHash = hashPasswordNode(args.newPassword, passwordSalt);
    const sessionToken = `caspla_sess_${randomHexNode(32)}`;
    const sessionTokenHash = sha256HexNode(sessionToken);

    const user = await ctx.runMutation(internalCompletePasswordResetRef, {
      resetTokenHash,
      passwordHash,
      passwordSalt,
      sessionTokenHash,
    });

    return { token: sessionToken, user };
  },
});

export const updateAccountProfile = actionGeneric({
  args: {
    token: v.string(),
    displayName: v.optional(v.string()),
    photoURL: v.optional(v.string()),
    email: v.optional(v.string()),
    newPassword: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const cleanToken = args.token.trim();
    if (!cleanToken) {
      throwAuthError('auth/unauthorized', 'Unauthorized: Please sign in again.');
    }

    let newPasswordHash: string | undefined;
    let newPasswordSalt: string | undefined;

    if (args.newPassword !== undefined) {
      if (args.newPassword.length < 6) {
        throwAuthError('auth/weak-password', 'Password must be at least 6 characters.');
      }
      newPasswordSalt = randomHexNode(16);
      newPasswordHash = hashPasswordNode(args.newPassword, newPasswordSalt);
    }

    const sessionTokenHash = sha256HexNode(cleanToken);
    return await ctx.runMutation(internalCompleteProfileUpdateRef, {
      sessionTokenHash,
      ...(args.displayName !== undefined ? { displayName: args.displayName } : {}),
      ...(args.photoURL !== undefined ? { photoURL: args.photoURL } : {}),
      ...(args.email !== undefined ? { email: args.email } : {}),
      ...(newPasswordHash ? { newPasswordHash } : {}),
      ...(newPasswordSalt ? { newPasswordSalt } : {}),
    });
  },
});

export const adminProvisionUser = actionGeneric({
  args: {
    token: v.string(),
    email: v.string(),
    password: v.string(),
    displayName: v.string(),
    role: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const cleanToken = args.token.trim();
    if (!cleanToken) {
      throwAuthError('auth/unauthorized', 'Unauthorized: Please sign in again.');
    }
    const email = args.email.trim().toLowerCase();
    const displayName = args.displayName.trim() || email.split('@')[0];
    if (!email || !email.includes('@')) {
      throwAuthError('auth/invalid-email', 'Valid email is required.');
    }
    if (!args.password || args.password.length < 6) {
      throwAuthError('auth/weak-password', 'Temporary password must be at least 6 characters.');
    }

    const passwordSalt = randomHexNode(16);
    const passwordHash = hashPasswordNode(args.password, passwordSalt);
    const fallbackUid = `usr_${randomHexNode(12)}`;
    const sessionTokenHash = sha256HexNode(cleanToken);

    return await ctx.runMutation(internalCompleteAdminProvisionRef, {
      sessionTokenHash,
      email,
      displayName,
      ...(args.role !== undefined ? { role: args.role } : {}),
      passwordHash,
      passwordSalt,
      fallbackUid,
    });
  },
});
