import {
  convexRefs,
  getConvexHttpClient,
  getConvexReactClient,
  getStoredSessionToken,
  setStoredSessionToken,
} from './convexClient';

declare const __FIREBASE_WEB_CONFIG__:
  | {
      oAuthClientId?: string;
    }
  | undefined;

export interface User {
  uid: string;
  email: string | null;
  displayName: string | null;
  photoURL: string | null;
  emailVerified: boolean;
  isAnonymous: boolean;
  tenantId: string | null;
  providerData: Array<{
    providerId: string;
    email: string | null;
  }>;
  getIdToken: (forceRefresh?: boolean) => Promise<string>;
}

export interface UserCredential {
  user: User;
}

export type AuthListener = (user: User | null) => void;
export type AuthObserver =
  | AuthListener
  | {
      next?: AuthListener;
      error?: (err: Error) => void;
      complete?: () => void;
    };

export interface ConvexAuthInstance {
  __kind: 'convexAuth';
  currentUser: User | null;
  authStateReady: () => Promise<void>;
  onAuthStateChanged: (nextOrObserver: AuthObserver) => () => void;
  onIdTokenChanged: (nextOrObserver: AuthObserver) => () => void;
  signOut: () => Promise<void>;
  updateCurrentUser: (user: User | null) => Promise<void>;
}

const listeners = new Set<AuthListener>();
let activeUser: User | null = null;
let initialized = false;
let initPromise: Promise<void> | null = null;

function getClient() {
  const reactClient = getConvexReactClient();
  if (reactClient) return reactClient;
  const httpClient = getConvexHttpClient();
  if (httpClient) return httpClient;
  throw new Error('Convex client not initialized: VITE_CONVEX_URL is missing.');
}

function buildUserObject(raw: {
  uid: string;
  email?: string | null;
  displayName?: string | null;
  photoURL?: string | null;
}): User {
  return {
    uid: raw.uid,
    email: raw.email ?? null,
    displayName: raw.displayName ?? null,
    photoURL: raw.photoURL ?? null,
    emailVerified: true,
    isAnonymous: false,
    tenantId: null,
    providerData: [
      {
        providerId: 'convex',
        email: raw.email ?? null,
      },
    ],
    getIdToken: async () => getStoredSessionToken() || '',
  };
}

const singletonAuth: ConvexAuthInstance = {
  __kind: 'convexAuth',
  get currentUser() {
    return activeUser;
  },
  set currentUser(u: User | null) {
    activeUser = u;
  },
  authStateReady: () => ensureInitialized(),
  onAuthStateChanged: (nextOrObserver: AuthObserver) =>
    onAuthStateChanged(singletonAuth, nextOrObserver),
  onIdTokenChanged: (nextOrObserver: AuthObserver) =>
    onAuthStateChanged(singletonAuth, nextOrObserver),
  signOut: () => signOut(singletonAuth),
  updateCurrentUser: async (user: User | null) => {
    activeUser = user;
    initialized = true;
    notifyListeners();
  },
};

function notifyListeners() {
  for (const cb of Array.from(listeners)) {
    try {
      cb(activeUser);
    } catch (err) {
      console.error('[ConvexAuth listener error]:', err);
    }
  }
}

function applyAuthenticatedSession(token: string, rawUser: any): User {
  setStoredSessionToken(token);
  const userObj = buildUserObject(rawUser);
  activeUser = userObj;
  initialized = true;
  notifyListeners();
  return userObj;
}

async function ensureInitialized(): Promise<void> {
  if (initialized) return;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    const token = getStoredSessionToken();
    if (!token) {
      activeUser = null;
      initialized = true;
      return;
    }

    try {
      const client = getClient();
      const sessionUser = (await client.query(convexRefs.authGetSession, {
        token,
      })) as {
        uid: string;
        email?: string | null;
        displayName?: string | null;
        photoURL?: string | null;
      } | null;

      if (sessionUser?.uid) {
        activeUser = buildUserObject(sessionUser);
      } else {
        setStoredSessionToken(null);
        activeUser = null;
      }
    } catch (err) {
      console.warn('[ConvexAuth] Session restore check failed:', err);
      activeUser = null;
    } finally {
      initialized = true;
    }
  })();

  return initPromise;
}

export const inMemoryPersistence = { type: 'NONE' as const };

export function getAuth(_app?: any): ConvexAuthInstance {
  void ensureInitialized();
  return singletonAuth;
}

export async function setPersistence(_auth: any, _persistence: any): Promise<void> {
  // No-op compatibility shim; Convex sessions persist explicitly when signed in
}

export function onAuthStateChanged(
  _auth: any,
  nextOrObserver: AuthObserver
): () => void {
  const callback: AuthListener | null =
    typeof nextOrObserver === 'function'
      ? nextOrObserver
      : typeof nextOrObserver?.next === 'function'
      ? nextOrObserver.next.bind(nextOrObserver)
      : null;

  if (!callback) {
    return () => {};
  }

  listeners.add(callback);
  if (initialized) {
    callback(activeUser);
  } else {
    void ensureInitialized().then(() => {
      if (listeners.has(callback)) {
        callback(activeUser);
      }
    });
  }
  return () => {
    listeners.delete(callback);
  };
}

export function onIdTokenChanged(
  _auth: any,
  nextOrObserver: AuthObserver
): () => void {
  return onAuthStateChanged(_auth, nextOrObserver);
}

export async function signInWithEmailAndPassword(
  _auth: any,
  email: string,
  password: string
): Promise<UserCredential> {
  const client = getClient();
  const res = (await client.action(convexRefs.authSignIn, {
    email: email.trim().toLowerCase(),
    password,
  })) as { token: string; user: any };

  const user = applyAuthenticatedSession(res.token, res.user);
  return { user };
}

export async function createUserWithEmailAndPassword(
  _auth: any,
  email: string,
  password: string,
  displayName?: string
): Promise<UserCredential> {
  const client = getClient();
  const res = (await client.action(convexRefs.authSignUp, {
    email: email.trim().toLowerCase(),
    password,
    ...(displayName ? { displayName } : {}),
  })) as { token: string; user: any };

  const user = applyAuthenticatedSession(res.token, res.user);
  return { user };
}

export async function signOut(_auth?: any): Promise<void> {
  const token = getStoredSessionToken();
  setStoredSessionToken(null);
  activeUser = null;
  initialized = true;
  notifyListeners();

  if (token) {
    try {
      const client = getClient();
      await client.mutation(convexRefs.authSignOut, { token });
    } catch {
      // session already cleared client-side
    }
  }
}

export async function sendPasswordResetEmail(_auth: any, email: string): Promise<void> {
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes('@')) {
    throw new Error('Please enter a valid email address.');
  }

  const res = await fetch('/api/auth/forgot-password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: cleanEmail }),
  });

  const data = (await res.json().catch(() => ({}))) as { error?: string; success?: boolean };
  if (!res.ok) {
    throw new Error(data.error || 'Failed to send password reset email.');
  }
}

export async function confirmConvexPasswordReset(
  token: string,
  newPassword: string
): Promise<UserCredential> {
  const client = getClient();
  const res = (await client.action(convexRefs.authConfirmPasswordReset, {
    token,
    newPassword,
  })) as { token: string; user: any };

  const user = applyAuthenticatedSession(res.token, res.user);
  return { user };
}

export async function updateProfile(
  user: User,
  updates: { displayName?: string | null; photoURL?: string | null }
): Promise<void> {
  const token = getStoredSessionToken();
  if (!token) throw new Error('Not signed in.');
  const client = getClient();
  const updated = (await client.action(convexRefs.authUpdateProfile, {
    token,
    ...(updates.displayName !== undefined ? { displayName: updates.displayName || '' } : {}),
    ...(updates.photoURL !== undefined ? { photoURL: updates.photoURL || '' } : {}),
  })) as { uid: string; email?: string; displayName?: string; photoURL?: string };

  if (activeUser && activeUser.uid === user.uid) {
    activeUser = buildUserObject(updated);
    notifyListeners();
  }
}

export async function updateEmail(user: User, newEmail: string): Promise<void> {
  const token = getStoredSessionToken();
  if (!token) throw new Error('Not signed in.');
  const client = getClient();
  const updated = (await client.action(convexRefs.authUpdateProfile, {
    token,
    email: newEmail.trim().toLowerCase(),
  })) as { uid: string; email?: string; displayName?: string; photoURL?: string };

  if (activeUser && activeUser.uid === user.uid) {
    activeUser = buildUserObject(updated);
    notifyListeners();
  }
}

export async function updatePassword(_user: User, newPassword: string): Promise<void> {
  const token = getStoredSessionToken();
  if (!token) throw new Error('Not signed in.');
  const client = getClient();
  await client.action(convexRefs.authUpdateProfile, {
    token,
    newPassword,
  });
}

export async function adminProvisionConvexUser(params: {
  email: string;
  password: string;
  displayName: string;
  role?: string;
}): Promise<{ uid: string; email: string }> {
  const token = getStoredSessionToken();
  if (!token) {
    throw new Error('Superadmin session required to provision user accounts.');
  }
  const client = getClient();
  const res = (await client.action(convexRefs.authAdminProvisionUser, {
    token,
    email: params.email.trim().toLowerCase(),
    password: params.password,
    displayName: params.displayName.trim(),
    ...(params.role ? { role: params.role } : {}),
  })) as { uid: string; email: string };
  return res;
}

export class GoogleAuthProvider {
  setCustomParameters(_params: Record<string, string>) {}
}

function loadGoogleIdentityScript(): Promise<void> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Google Sign-In requires a browser environment.'));
  }
  if ((window as any).google?.accounts?.id) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const existing = document.querySelector('script[data-caspla-gis="1"]');
    if (existing) {
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener(
        'error',
        () => reject(new Error('Failed to load Google Sign-In script.')),
        { once: true }
      );
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.dataset.casplaGis = '1';
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('Failed to load Google Sign-In script.'));
    document.head.appendChild(script);
  });
}

export async function signInWithPopup(
  _auth: any,
  _provider: GoogleAuthProvider
): Promise<UserCredential> {
  const fallbackClientId =
    typeof __FIREBASE_WEB_CONFIG__ !== 'undefined' && __FIREBASE_WEB_CONFIG__?.oAuthClientId
      ? __FIREBASE_WEB_CONFIG__.oAuthClientId
      : '';
  const clientId = (
    (import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined) ||
    fallbackClientId ||
    ''
  ).trim();

  if (!clientId) {
    throw new Error(
      'Google Sign-In Client ID is not configured. Please sign in with your email and password.'
    );
  }

  await loadGoogleIdentityScript();
  const gsi = (window as any).google?.accounts?.id;
  if (!gsi) {
    throw new Error('Google Sign-In is unavailable. Please sign in with email and password.');
  }

  const idToken = await new Promise<string>((resolve, reject) => {
    let settled = false;
    const timeout = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(
          new Error(
            'Google Sign-In was dismissed or this domain is not yet added to Google OAuth Authorized Origins. You can sign in using email and password.'
          )
        );
      }
    }, 30000);

    gsi.initialize({
      client_id: clientId,
      callback: (response: { credential?: string }) => {
        if (settled) return;
        clearTimeout(timeout);
        if (response?.credential) {
          settled = true;
          resolve(response.credential);
        } else {
          settled = true;
          reject(new Error('Google Sign-In did not return a credential.'));
        }
      },
      use_fedcm_for_prompt: false,
    });

    gsi.prompt((notification: any) => {
      if (settled) return;
      if (notification?.isNotDisplayed?.() || notification?.isSkippedMoment?.()) {
        clearTimeout(timeout);
        settled = true;
        reject(
          new Error(
            'Google Sign-In prompt could not open for this origin. Please sign in with email and password.'
          )
        );
      }
    });
  });

  const client = getClient();
  const reactClient = getConvexReactClient();
  const executor = reactClient || client;
  const res = (await (executor as any).action(convexRefs.authSignInWithGoogle, {
    idToken,
  })) as { token: string; user: any };

  const user = applyAuthenticatedSession(res.token, res.user);
  return { user };
}
