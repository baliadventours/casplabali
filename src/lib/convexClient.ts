import React from 'react';
import { ConvexHttpClient } from 'convex/browser';
import { ConvexProvider, ConvexReactClient } from 'convex/react';
import { makeFunctionReference } from 'convex/server';

const CONVEX_URL = (import.meta.env.VITE_CONVEX_URL as string | undefined)?.trim() || '';

let cachedReactClient: ConvexReactClient | null = null;
let cachedHttpClient: ConvexHttpClient | null = null;

export function isConvexConfigured(): boolean {
  return CONVEX_URL.length > 0;
}

export function getConvexUrl(): string {
  return CONVEX_URL;
}

export function getConvexReactClient(): ConvexReactClient | null {
  if (!CONVEX_URL) return null;
  if (!cachedReactClient) {
    cachedReactClient = new ConvexReactClient(CONVEX_URL);
  }
  return cachedReactClient;
}

export function getConvexHttpClient(): ConvexHttpClient | null {
  if (!CONVEX_URL) return null;
  if (!cachedHttpClient) {
    cachedHttpClient = new ConvexHttpClient(CONVEX_URL);
  }
  return cachedHttpClient;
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
