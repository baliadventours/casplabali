// =============================================================================
// Caspla Bali Group — Cloudflare D1 Edge API Client
// Holds bearer token strictly in JS memory (never localStorage/sessionStorage);
// persistent browser sessions are restored seamlessly via HttpOnly cookies.
// =============================================================================

let inMemorySessionToken: string | null = null;

export function getD1SessionToken(): string | null {
  return inMemorySessionToken;
}

export function setD1SessionToken(token: string | null) {
  inMemorySessionToken = token && token.trim().length > 0 ? token.trim() : null;
}

export function isD1BackendEnabled(): boolean {
  const backend = ((import.meta.env.VITE_DB_BACKEND as string | undefined) || 'd1')
    .trim()
    .toLowerCase();
  return backend !== 'firestore';
}

export class D1ClientError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(message: string, code = 'd1/error', status = 500) {
    super(message);
    this.name = 'D1ClientError';
    this.code = code;
    this.status = status;
  }
}

export async function d1Request<T = any>(
  path: string,
  options?: {
    method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
    body?: unknown;
  }
): Promise<T> {
  const method = options?.method || 'POST';
  const headers: Record<string, string> = {
    'X-Requested-With': 'CasplaOps',
  };

  if (options?.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (inMemorySessionToken) {
    headers['Authorization'] = `Bearer ${inMemorySessionToken}`;
  }

  const res = await fetch(path, {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    headers,
    ...(options?.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });

  const payload = (await res.json().catch(() => ({}))) as {
    error?: string;
    code?: string;
  } & T;

  if (!res.ok) {
    throw new D1ClientError(
      payload?.error || `Request failed (${res.status})`,
      payload?.code || `http/${res.status}`,
      res.status
    );
  }

  return payload as T;
}

// =============================================================================
// Lightweight Local Pub/Sub Bus for Instant UI Updates on Writes & Auth Changes
// =============================================================================

type MutationListener = (collection: string, docId?: string) => void;
const mutationListeners = new Set<MutationListener>();

export function subscribeD1Mutations(listener: MutationListener): () => void {
  mutationListeners.add(listener);
  return () => {
    mutationListeners.delete(listener);
  };
}

export function emitD1Mutation(collection: string, docId?: string) {
  for (const listener of Array.from(mutationListeners)) {
    try {
      listener(collection, docId);
    } catch {
      // ignore listener errors
    }
  }
}

type AuthChangeListener = () => void;
const authChangeListeners = new Set<AuthChangeListener>();

export function subscribeD1AuthRefresh(listener: AuthChangeListener): () => void {
  authChangeListeners.add(listener);
  return () => {
    authChangeListeners.delete(listener);
  };
}

export function emitD1AuthRefresh() {
  for (const listener of Array.from(authChangeListeners)) {
    try {
      listener();
    } catch {
      // ignore listener errors
    }
  }
}
