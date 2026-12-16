import { httpRouter, httpActionGeneric, makeFunctionReference } from 'convex/server';

const http = httpRouter();

const workerListRef = makeFunctionReference<'query'>('documents:workerListCollection');
const workerGetRef = makeFunctionReference<'query'>('documents:workerGetDocument');
const workerUpsertRef = makeFunctionReference<'mutation'>('documents:workerUpsertDocument');
const exportAllRef = makeFunctionReference<'query'>('documents:exportAllCollections');
const resetColRef = makeFunctionReference<'mutation'>('documents:resetCollectionData');
const batchUpsertRef = makeFunctionReference<'mutation'>('documents:batchUpsertDocuments');
const saveUploadMetaRef = makeFunctionReference<'mutation'>('storage:internalSaveUploadMetadata');
const getUploadMetaRef = makeFunctionReference<'query'>('storage:internalGetUploadMetadata');
const verifySessionRef = makeFunctionReference<'query'>('auth:internalVerifySession');
const createResetTokenRef = makeFunctionReference<'mutation'>('auth:internalCreateResetToken');

function timingSafeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function isAuthorizedWorkerRequest(request: Request): boolean {
  const configured = process.env.CONVEX_WORKER_SECRET || '';
  if (!configured) return false;
  const provided =
    request.headers.get('X-Worker-Secret') ||
    request.headers.get('Authorization')?.replace(/^Bearer\s+/i, '') ||
    '';
  return timingSafeEqual(configured, provided);
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
    },
  });
}

http.route({
  path: '/api/health',
  method: 'GET',
  handler: httpActionGeneric(async () => {
    return jsonResponse({
      status: 'ok',
      engine: 'convex',
      timestamp: new Date().toISOString(),
    });
  }),
});

http.route({
  path: '/api/worker/query',
  method: 'POST',
  handler: httpActionGeneric(async (ctx, request) => {
    if (!isAuthorizedWorkerRequest(request)) {
      return jsonResponse({ error: 'Unauthorized worker call' }, 401);
    }
    const body = (await request.json()) as {
      action: 'list' | 'get' | 'exportAll';
      collection?: string;
      docId?: string;
      limit?: number;
      status?: string;
      chatId?: string;
      collections?: string[];
    };

    if (body.action === 'get' && body.collection && body.docId) {
      const doc = await ctx.runQuery(workerGetRef, {
        collection: body.collection,
        docId: body.docId,
      });
      return jsonResponse({ data: doc });
    }

    if (body.action === 'list' && body.collection) {
      const list = await ctx.runQuery(workerListRef, {
        collection: body.collection,
        limit: body.limit,
        status: body.status,
        chatId: body.chatId,
      });
      return jsonResponse({ data: list });
    }

    if (body.action === 'exportAll') {
      const snapshot = await ctx.runQuery(exportAllRef, {
        collections: body.collections,
      });
      return jsonResponse(snapshot);
    }

    return jsonResponse({ error: 'Invalid query action payload' }, 400);
  }),
});

http.route({
  path: '/api/worker/mutate',
  method: 'POST',
  handler: httpActionGeneric(async (ctx, request) => {
    if (!isAuthorizedWorkerRequest(request)) {
      return jsonResponse({ error: 'Unauthorized worker call' }, 401);
    }
    const body = (await request.json()) as {
      action: 'upsert' | 'batchUpsert' | 'resetCollection';
      collection?: string;
      docId?: string;
      data?: any;
      merge?: boolean;
      documents?: Array<{ docId: string; data: any }>;
    };

    if (body.action === 'upsert' && body.collection && body.docId) {
      const result = await ctx.runMutation(workerUpsertRef, {
        collection: body.collection,
        docId: body.docId,
        data: body.data || {},
        merge: body.merge,
      });
      return jsonResponse(result);
    }

    if (body.action === 'batchUpsert' && body.collection && Array.isArray(body.documents)) {
      const result = await ctx.runMutation(batchUpsertRef, {
        workerSecret: process.env.CONVEX_WORKER_SECRET || '',
        collection: body.collection,
        documents: body.documents,
      });
      return jsonResponse(result);
    }

    if (body.action === 'resetCollection' && body.collection) {
      const result = await ctx.runMutation(resetColRef, {
        collection: body.collection,
      });
      return jsonResponse(result);
    }

    return jsonResponse({ error: 'Invalid mutation action payload' }, 400);
  }),
});

http.route({
  path: '/api/upload',
  method: 'POST',
  handler: httpActionGeneric(async (ctx, request) => {
    if (!isAuthorizedWorkerRequest(request)) {
      return jsonResponse({ error: 'Unauthorized upload proxy call' }, 401);
    }

    const contentType = request.headers.get('Content-Type') || 'application/octet-stream';
    const rawName = request.headers.get('X-File-Name') || `upload-${Date.now()}.bin`;
    const safeName = rawName.replace(/[^a-zA-Z0-9_.-]/g, '_');
    const docId = `img_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;

    const blob = await request.blob();
    const storageId = await ctx.storage.store(blob);

    await ctx.runMutation(saveUploadMetaRef, {
      docId,
      storageId,
      name: safeName,
      mimetype: contentType,
      size: blob.size,
    });

    return jsonResponse({
      success: true,
      docId,
      url: `/api/uploads/${docId}`,
    });
  }),
});

http.route({
  pathPrefix: '/api/uploads/',
  method: 'GET',
  handler: httpActionGeneric(async (ctx, request) => {
    const url = new URL(request.url);
    const docId = url.pathname.split('/api/uploads/')[1]?.split('/')[0];
    if (!docId) {
      return new Response('Missing file ID', { status: 400 });
    }

    const meta = await ctx.runQuery(getUploadMetaRef, { docId });
    if (meta && meta.storageId) {
      const blob = await ctx.storage.get(meta.storageId);
      if (blob) {
        return new Response(blob, {
          status: 200,
          headers: {
            'Content-Type': meta.mimetype || 'image/webp',
            'Cache-Control': 'public, max-age=31536000, immutable',
          },
        });
      }
    }

    // Legacy base64 fallback in `uploads` table (from migrated Firestore records)
    const legacy = await ctx.runQuery(workerGetRef, {
      collection: 'uploads',
      docId,
    });
    if (legacy && typeof legacy.base64 === 'string') {
      const binaryStr = atob(legacy.base64);
      const bytes = new Uint8Array(binaryStr.length);
      for (let i = 0; i < binaryStr.length; i++) {
        bytes[i] = binaryStr.charCodeAt(i);
      }
      return new Response(bytes, {
        status: 200,
        headers: {
          'Content-Type': legacy.mimetype || 'image/webp',
          'Cache-Control': 'public, max-age=31536000',
        },
      });
    }

    return new Response('File not found', { status: 404 });
  }),
});

http.route({
  path: '/api/auth/verify',
  method: 'POST',
  handler: httpActionGeneric(async (ctx, request) => {
    if (!isAuthorizedWorkerRequest(request)) {
      return jsonResponse({ error: 'Unauthorized worker call' }, 401);
    }
    const body = (await request.json().catch(() => ({}))) as { token?: string };
    if (!body.token) {
      return jsonResponse({ valid: false });
    }
    const actor = await ctx.runQuery(verifySessionRef, { token: body.token });
    if (!actor) {
      return jsonResponse({ valid: false });
    }
    return jsonResponse({ valid: true, actor });
  }),
});

http.route({
  path: '/api/auth/request-reset',
  method: 'POST',
  handler: httpActionGeneric(async (ctx, request) => {
    if (!isAuthorizedWorkerRequest(request)) {
      return jsonResponse({ error: 'Unauthorized worker call' }, 401);
    }
    const body = (await request.json().catch(() => ({}))) as { email?: string };
    if (!body.email) {
      return jsonResponse({ found: false }, 400);
    }
    const result = await ctx.runMutation(createResetTokenRef, { email: body.email });
    return jsonResponse(result);
  }),
});

export default http;
