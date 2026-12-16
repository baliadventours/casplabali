import React from 'react';
import { ConvexHttpClient } from 'convex/browser';
import { ConvexProvider, ConvexReactClient } from 'convex/react';
import { makeFunctionReference } from 'convex/server';

const DEFAULT_CONVEX_URL = 'https://next-falcon-268.convex.cloud';

export function getConvexUrl(): string {
  if ((import.meta.env.VITE_DB_BACKEND as string | undefined)?.trim().toLowerCase() === 'firestore') {
    return '';
  }
  const buildUrl = (import.meta.env.VITE_CONVEX_URL as string | undefined)?.trim() || '';
  if (buildUrl) return buildUrl;
  if (typeof window !== 'undefined') {
    const runtimeUrl = String((window as any).__CASPLA_RUNTIME__?.convexUrl || '').trim();
    if (runtimeUrl) return runtimeUrl;
  }
  return DEFAULT_CONVEX_URL;
}

let cachedReactClient: ConvexReactClient | null = null;
let cachedHttpClient: ConvexHttpClient | null = null;

export function isConvexConfigured(): boolean {
  return getConvexUrl().length > 0;
}

export async function ensureRuntimeConvexConfig(): Promise<string> {
  if ((import.meta.env.VITE_DB_BACKEND as string | undefined)?.trim().toLowerCase() === 'firestore') {
    return '';
  }
  if (typeof window !== 'undefined') {
    try {
      const res = await fetch('/api/runtime-config', { cache: 'no-store' });
      if (res.ok) {
        const cfg = (await res.json()) as { convexUrl?: string; adminEmail?: string };
        if (cfg?.convexUrl) {
          (window as any).__CASPLA_RUNTIME__ = cfg;
          return String(cfg.convexUrl).trim();
        }
      }
    } catch (err) {
      console.warn('[Convex] Failed to fetch /api/runtime-config:', err);
    }
  }
  return getConvexUrl();
}

export function getConvexReactClient(): ConvexReactClient | null {
  const url = getConvexUrl();
  if (!url) return null;
  if (!cachedReactClient) {
    cachedReactClient = new ConvexReactClient(url);
  }
  return cachedReactClient;
}

export function getConvexHttpClient(): ConvexHttpClient | null {
  const url = getConvexUrl();
  if (!url) return null;
  if (!cachedHttpClient) {
    cachedHttpClient = new ConvexHttpClient(url);
  }
  return cachedHttpClient;
}

const SESSION_STORAGE_KEY = 'caspla_convex_session_token';

export function getStoredSessionToken(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const val = window.localStorage.getItem(SESSION_STORAGE_KEY);
    return val && val.trim().length > 0 ? val.trim() : null;
  } catch {
    return null;
  }
}

export function setStoredSessionToken(token: string | null) {
  if (typeof window === 'undefined') return;
  try {
    if (token && token.trim().length > 0) {
      window.localStorage.setItem(SESSION_STORAGE_KEY, token.trim());
    } else {
      window.localStorage.removeItem(SESSION_STORAGE_KEY);
    }
  } catch {
    // ignore storage restriction
  }
}

export const convexRefs = {
  listCollection: makeFunctionReference<'query'>('documents:listCollection'),
  getDocument: makeFunctionReference<'query'>('documents:getDocument'),
  upsertDocument: makeFunctionReference<'mutation'>('documents:upsertDocument'),
  deleteDocument: makeFunctionReference<'mutation'>('documents:deleteDocument'),
  reserveInventory: makeFunctionReference<'mutation'>('documents:reserveInventory'),
  deductWristbandCoins: makeFunctionReference<'mutation'>('documents:deductWristbandCoins'),
  generateUploadUrl: makeFunctionReference<'mutation'>('storage:generateUploadUrl'),
  saveUploadMetadata: makeFunctionReference<'mutation'>('storage:saveUploadMetadata'),
  getFileUrl: makeFunctionReference<'query'>('storage:getFileUrl'),
  authSignUp: makeFunctionReference<'action'>('authNode:signUp'),
  authSignIn: makeFunctionReference<'action'>('authNode:signIn'),
  authGetSession: makeFunctionReference<'query'>('auth:getSession'),
  authSignOut: makeFunctionReference<'mutation'>('auth:signOut'),
  authUpdateProfile: makeFunctionReference<'action'>('authNode:updateAccountProfile'),
  authAdminProvisionUser: makeFunctionReference<'action'>('authNode:adminProvisionUser'),
  authConfirmPasswordReset: makeFunctionReference<'action'>('authNode:confirmPasswordReset'),
  authSignInWithGoogle: makeFunctionReference<'action'>('auth:signInWithGoogle'),
};

export const OptionalConvexProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const client = getConvexReactClient();
  if (!client) {
    return React.createElement(React.Fragment, null, children);
  }
  return React.createElement(ConvexProvider, { client }, children);
};

export async function convexListCollection<T = Record<string, any>>(
  collection: string,
  options?: { limit?: number; status?: string; userId?: string; bookingId?: string; chatId?: string }
): Promise<T[]> {
  const client = getConvexHttpClient();
  if (!client) {
    throw new Error('VITE_CONVEX_URL is not configured.');
  }
  return (await client.query(convexRefs.listCollection, {
    collection,
    ...(options || {}),
  })) as T[];
}

export async function convexGetDocument<T = Record<string, any>>(
  collection: string,
  docId: string
): Promise<T | null> {
  const client = getConvexHttpClient();
  if (!client) {
    throw new Error('VITE_CONVEX_URL is not configured.');
  }
  return (await client.query(convexRefs.getDocument, { collection, docId })) as T | null;
}

export async function convexUpsertDocument(
  collection: string,
  docId: string,
  data: Record<string, any>,
  merge = true
) {
  const client = getConvexHttpClient();
  if (!client) {
    throw new Error('VITE_CONVEX_URL is not configured.');
  }
  return await client.mutation(convexRefs.upsertDocument, {
    collection,
    docId,
    data,
    merge,
  });
}

export async function convexDeleteDocument(collection: string, docId: string) {
  const client = getConvexHttpClient();
  if (!client) {
    throw new Error('VITE_CONVEX_URL is not configured.');
  }
  return await client.mutation(convexRefs.deleteDocument, { collection, docId });
}
