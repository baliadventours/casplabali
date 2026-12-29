import { getAuth, sendPasswordResetEmail } from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';
import { adminProvisionD1User } from './d1AuthAdapter';

export const db = getFirestore();
export const auth = getAuth();

/**
 * Provisions a real email/password user inside Cloudflare D1 Auth (`auth_accounts` + `users`)
 * so the active Superadmin session is never interrupted and no double signup is required.
 */
export async function provisionAuthUserBySuperadmin(params: {
  email: string;
  password: string;
  displayName: string;
  role?: string;
}): Promise<{ uid: string; email: string }> {
  const cleanEmail = params.email.trim().toLowerCase();
  const cleanName = params.displayName.trim();

  return await adminProvisionD1User({
    email: cleanEmail,
    password: params.password,
    displayName: cleanName,
    ...(params.role ? { role: params.role } : {}),
  });
}

/**
 * Triggers branded password reset email via Worker HTTP Email delivery.
 */
export async function sendUserPasswordReset(email: string): Promise<void> {
  const cleanEmail = email.trim();
  if (!cleanEmail) {
    throw new Error('User does not have a valid email address.');
  }
  await sendPasswordResetEmail(auth, cleanEmail);
}

export * from './firestore-utils';
