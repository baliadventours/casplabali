import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { ConvexError } from 'convex/values';
import { db } from './firebase';
import {
  getDefaultMenuForRole,
  isRedeemOnlyStaffRole,
  isStaffDashboardRole,
  NormalizedRole,
  normalizeRole,
} from './rbac';

export const STATION_PWA_ROLES = new Set<NormalizedRole>([
  'boss',
  'manager',
  'counter',
  'boat_staff',
  'watersport_staff',
  'fnb_staff',
  'tour_staff',
]);

export function canUseRedeemPosPwa(
  role?: string | null,
  email?: string | null
): boolean {
  const norm = normalizeRole(role, email);
  return STATION_PWA_ROLES.has(norm);
}

/**
 * Formats Firebase Auth & Firestore error codes into clear, actionable user messages.
 */
export function formatAuthErrorMessage(err: any): string {
  const convexData = err instanceof ConvexError ? err.data : err?.data;
  const convexCode =
    convexData && typeof convexData === 'object' && typeof convexData.code === 'string'
      ? convexData.code.toLowerCase()
      : '';
  const convexMessage =
    typeof convexData === 'string'
      ? convexData.trim()
      : convexData && typeof convexData === 'object' && typeof convexData.message === 'string'
      ? convexData.message.trim()
      : '';

  if (convexMessage) {
    return convexMessage;
  }

  const code = String(convexCode || err?.code || '').toLowerCase();
  const rawMessage = String(err?.message || '');

  if (code.includes('invalid-credential') || code.includes('wrong-password') || code.includes('user-not-found')) {
    return 'Invalid email or password. Please check your credentials and try again.';
  }
  if (code.includes('invalid-email')) {
    return 'Please enter a valid email address.';
  }
  if (code.includes('user-disabled')) {
    return 'This account has been disabled. Please contact your manager.';
  }
  if (code.includes('email-already-in-use')) {
    return 'An account with this email already exists. Please sign in instead.';
  }
  if (code.includes('weak-password')) {
    return 'Password should be at least 6 characters.';
  }
  if (code.includes('too-many-requests')) {
    return 'Too many sign-in attempts. Please wait a moment and try again.';
  }
  if (code.includes('popup-closed-by-user') || code.includes('cancelled-popup-request')) {
    return 'Google sign-in window was closed before completing. Please try again.';
  }
  if (code.includes('popup-blocked')) {
    return 'Sign-in popup was blocked by your browser. Please allow popups or sign in with Email & Password.';
  }
  if (code.includes('unauthorized-domain')) {
    return 'Google sign-in is not enabled on this preview domain. Please sign in with Email & Password.';
  }
  if (code.includes('network-request-failed')) {
    return 'Network connection unavailable. Check your internet connection and retry.';
  }
  if (code.includes('permission-denied')) {
    return 'Signed in, but profile access is restricted. Please ask a Manager or Superadmin to verify your role.';
  }

  const cleanedConvex = rawMessage
    .replace(/\[CONVEX[^\]]*\]\s*/gi, '')
    .replace(/\[Request ID:[^\]]*\]\s*/gi, '')
    .replace(/Uncaught ConvexError:\s*/gi, '')
    .replace(/Uncaught Error:\s*/gi, '')
    .replace(/Server Error\s*/gi, '')
    .replace(/Called by client\s*/gi, '')
    .replace(/\s+at handler\s+[\s\S]*$/i, '')
    .replace(/^Firebase:\s*/i, '')
    .replace(/\s*\(auth\/[^)]+\)\.?/i, '')
    .trim();

  if (!cleanedConvex) {
    return 'Sign-in could not be completed. If this is a new Convex account, click "Sign up" first or double-check your email and password.';
  }

  return cleanedConvex;
}

/**
 * Safely hydrates/merges a user's Firestore profile (including claiming any pre-assigned
 * staff profile created by Superadmin/Manager by email) without ever throwing fatal errors
 * that block valid sign-in redirects.
 */
export async function syncSignedInUserProfile(params: {
  uid: string;
  email?: string | null;
  displayName?: string | null;
  photoURL?: string | null;
  fallbackName?: string;
  isNewSignup?: boolean;
}): Promise<{ role: string | undefined; displayName?: string }> {
  const { uid, email, displayName, photoURL, fallbackName, isNewSignup } = params;
  const cleanEmail = (email || '').trim().toLowerCase();
  const profileRef = doc(db, 'users', uid);

  let existingSnap: any = null;
  let currentRole: string | undefined;
  let currentDisplayName: string | undefined;

  try {
    existingSnap = await getDoc(profileRef);
    if (existingSnap.exists()) {
      const data = existingSnap.data() as any;
      currentRole = data?.role;
      currentDisplayName = data?.displayName;
    }
  } catch (readErr) {
    console.warn('[AuthSync] Could not read existing user profile:', readErr);
  }

  const shouldLookupPreAssigned =
    Boolean(cleanEmail) && (Boolean(isNewSignup) || !existingSnap?.exists() || !currentRole || currentRole === 'customer');

  if (shouldLookupPreAssigned) {
    let migratedData: Record<string, any> = {};
    let preAssignedDocId: string | null = null;
    try {
      const q = query(collection(db, 'users'), where('email', '==', cleanEmail));
      const existingProfiles = await getDocs(q);
      const preAssignedDoc = existingProfiles.docs.find((d) => d.id !== uid);

      if (preAssignedDoc) {
        preAssignedDocId = preAssignedDoc.id;
        migratedData = { ...(preAssignedDoc.data() as Record<string, any>) };

        // Migrate any historical bookings/tour references safely if needed
        if (migratedData.role === 'supplier') {
          migratedData.role = 'agent';
        }
      }
    } catch (lookupErr) {
      console.warn('[AuthSync] Pre-assigned profile lookup skipped:', lookupErr);
    }

    const resolvedName =
      fallbackName?.trim() ||
      displayName ||
      migratedData.displayName ||
      currentDisplayName ||
      (cleanEmail ? cleanEmail.split('@')[0] : 'Staff Member');

    const resolvedRole = migratedData.role || currentRole || 'customer';

    if (!existingSnap?.exists() || migratedData.role) {
      try {
        const nextData = { ...migratedData };
        delete nextData.preAssigned;
        await setDoc(
          profileRef,
          {
            ...nextData,
            uid,
            email: cleanEmail || email || '',
            displayName: resolvedName,
            photoURL:
              photoURL ||
              nextData.photoURL ||
              (existingSnap?.exists() ? (existingSnap.data() as any)?.photoURL : '') ||
              '',
            role: resolvedRole,
            ...(preAssignedDocId ? { migratedFromPreAssignedId: preAssignedDocId } : {}),
            createdAt: existingSnap?.exists()
              ? (existingSnap.data() as any)?.createdAt || serverTimestamp()
              : serverTimestamp(),
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );
        currentRole = resolvedRole;
        currentDisplayName = resolvedName;

        if (preAssignedDocId) {
          try {
            await deleteDoc(doc(db, 'users', preAssignedDocId));
          } catch {
            // Ignore cleanup permission failure on temporary doc
          }
        }
      } catch (writeErr) {
        console.warn('[AuthSync] Profile write skipped:', writeErr);
        // Even if write was restricted, honor normalized role from email/pre-assigned data
        currentRole = resolvedRole;
      }
    }
  }

  // Re-read final role if possible
  try {
    const finalSnap = await getDoc(profileRef);
    if (finalSnap.exists()) {
      const data = finalSnap.data() as any;
      return {
        role: data?.role || currentRole,
        displayName: data?.displayName || currentDisplayName,
      };
    }
  } catch {
    // Fall back to resolved role
  }

  return { role: currentRole, displayName: currentDisplayName };
}

/**
 * Resolves the exact destination route after login based on associated account role
 * and where the user initiated sign-in (`/login` vs `/redeem`).
 */
export function resolveRoleDestination(params: {
  role?: string | null;
  email?: string | null;
  origin?: 'login' | 'redeem';
  requestedFrom?: string | null;
}): string {
  const { role, email, origin = 'login', requestedFrom } = params;
  const norm = normalizeRole(role, email);

  // Strict Redeem-Only Division Staff: ALWAYS redirect exclusively to /redeem (no other route/module)
  if (isRedeemOnlyStaffRole(norm, email)) {
    return '/redeem';
  }

  // If signing in from /redeem: keep station/POS roles on /redeem, redirect all others to their role workspace
  if (origin === 'redeem') {
    if (canUseRedeemPosPwa(norm, email)) {
      if (norm === 'counter' || norm === 'fnb_staff') return '/redeem?tab=pos';
      return '/redeem';
    }
    if (norm === 'agent') return '/agent';
    if (isStaffDashboardRole(norm, email)) {
      const defMenu = getDefaultMenuForRole(norm, email);
      return defMenu && defMenu !== 'dashboard' ? `/admin?menu=${defMenu}` : '/admin';
    }
    return '/customer/dashboard';
  }

  // Respect explicit deep-link `from` when valid and not root/login
  if (
    requestedFrom &&
    typeof requestedFrom === 'string' &&
    requestedFrom.startsWith('/') &&
    requestedFrom !== '/' &&
    !requestedFrom.startsWith('/login')
  ) {
    return requestedFrom;
  }

  // Standard role-based landing route from /login
  if (norm === 'counter' || norm === 'fnb_staff') return '/redeem?tab=pos';
  if (norm === 'agent') return '/agent';
  if (isStaffDashboardRole(norm, email)) {
    const defMenu = getDefaultMenuForRole(norm, email);
    return defMenu && defMenu !== 'dashboard' ? `/admin?menu=${defMenu}` : '/admin';
  }
  return '/customer/dashboard';
}
