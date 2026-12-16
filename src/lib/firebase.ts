import { initializeApp, deleteApp } from 'firebase/app';
import {
  getAuth,
  createUserWithEmailAndPassword,
  updateProfile,
  sendPasswordResetEmail,
  signOut,
  setPersistence,
  inMemoryPersistence,
  onAuthStateChanged,
} from 'firebase/auth';
import { getFirestore, initializeFirestore, doc, getDocFromServer } from 'firebase/firestore';
import { getStorage } from 'firebase/storage';
import { getConvexReactClient, isConvexConfigured } from './convexClient';

declare const __FIREBASE_WEB_CONFIG__: {
  apiKey?: string;
  authDomain?: string;
  projectId?: string;
  storageBucket?: string;
  messagingSenderId?: string;
  appId?: string;
  firestoreDatabaseId?: string;
} | undefined;

const fallbackWebConfig =
  typeof __FIREBASE_WEB_CONFIG__ !== 'undefined' && __FIREBASE_WEB_CONFIG__
    ? __FIREBASE_WEB_CONFIG__
    : {};

function sanitizeStorageBucket(bucket: string | undefined): string | undefined {
  if (!bucket) return bucket;
  let clean = bucket.trim();
  if (clean.startsWith('gs://')) {
    clean = clean.substring(5);
  }
  if (clean.startsWith('http://') || clean.startsWith('https://')) {
    try {
      const url = new URL(clean);
      const pathParts = url.pathname.split('/');
      const bIndex = pathParts.indexOf('b');
      if (bIndex !== -1 && pathParts[bIndex + 1]) {
        clean = pathParts[bIndex + 1];
      } else {
        clean = url.hostname;
      }
    } catch (e) {
      const match = clean.match(/\/v0\/b\/([^/]+)/);
      if (match && match[1]) {
        clean = match[1];
      }
    }
  }
  clean = clean.split('/')[0];
  return clean;
}

// Use environment variables if available (for production deployments like Vercel)
// Fallback to build-time Firebase web config loaded server-side by Vite
const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || fallbackWebConfig.apiKey,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || fallbackWebConfig.authDomain,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || fallbackWebConfig.projectId,
  storageBucket: sanitizeStorageBucket(import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || fallbackWebConfig.storageBucket),
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || fallbackWebConfig.messagingSenderId,
  appId: import.meta.env.VITE_FIREBASE_APP_ID || fallbackWebConfig.appId,
  // This is a custom property used in this app
  firestoreDatabaseId: import.meta.env.VITE_FIREBASE_FIRESTORE_DATABASE_ID || fallbackWebConfig.firestoreDatabaseId
};

const app = initializeApp(firebaseConfig);
const databaseId = firebaseConfig.firestoreDatabaseId || '(default)';
let firestoreDb;
try {
  firestoreDb = initializeFirestore(app, { ignoreUndefinedProperties: true }, databaseId);
} catch {
  firestoreDb = getFirestore(app, databaseId);
}
export const db = firestoreDb;
export const auth = getAuth(app);
export const storage = getStorage(app);

let convexAuthBound = false;
export function bindConvexAuthToken() {
  if (convexAuthBound || !isConvexConfigured()) return;
  const convexClient = getConvexReactClient();
  if (!convexClient) return;
  convexAuthBound = true;
  let lastUid: string | null | undefined = undefined;
  const bindConvexAuth = () => {
    convexClient.setAuth(async ({ forceRefreshToken }) => {
      await auth.authStateReady();
      const current = auth.currentUser;
      if (!current) return null;
      return await current.getIdToken(forceRefreshToken);
    });
  };
  bindConvexAuth();
  onAuthStateChanged(auth, (nextUser) => {
    const nextUid = nextUser?.uid ?? null;
    if (lastUid !== undefined && lastUid !== nextUid) {
      bindConvexAuth();
    }
    lastUid = nextUid;
  });
}

bindConvexAuthToken();

/**
 * Provisions a real Firebase Auth email/password user using an isolated
 * ephemeral secondary Firebase App instance so the active Superadmin session
 * is never interrupted and no double signup is required.
 */
export async function provisionAuthUserBySuperadmin(params: {
  email: string;
  password: string;
  displayName: string;
}): Promise<{ uid: string; email: string }> {
  const cleanEmail = params.email.trim().toLowerCase();
  const cleanName = params.displayName.trim();
  const appName = `superadmin-provision-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const secondaryApp = initializeApp(firebaseConfig, appName);
  const secondaryAuth = getAuth(secondaryApp);

  try {
    await setPersistence(secondaryAuth, inMemoryPersistence);
    const credential = await createUserWithEmailAndPassword(
      secondaryAuth,
      cleanEmail,
      params.password
    );
    if (cleanName) {
      await updateProfile(credential.user, { displayName: cleanName }).catch(() => {});
    }
    return {
      uid: credential.user.uid,
      email: credential.user.email || cleanEmail,
    };
  } finally {
    await signOut(secondaryAuth).catch(() => {});
    await deleteApp(secondaryApp).catch(() => {});
  }
}

/**
 * Triggers Firebase Auth's official password reset email for a user.
 */
export async function sendUserPasswordReset(email: string): Promise<void> {
  const cleanEmail = email.trim();
  if (!cleanEmail) {
    throw new Error('User does not have a valid email address.');
  }
  await sendPasswordResetEmail(auth, cleanEmail);
}

// Test connection
async function testConnection() {
  try {
    // Attempting to get a dummy doc to test responsiveness
    await getDocFromServer(doc(db, '_connection_test', 'test'));
  } catch (error: any) {
    if (error?.message?.includes('the client is offline')) {
      console.warn("[Firebase] Client is offline or database initializing:", error.message);
    }
  }
}
testConnection();

export * from './firestore-utils';
