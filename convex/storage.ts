import { mutationGeneric, queryGeneric, internalMutationGeneric, internalQueryGeneric } from 'convex/server';
import { v } from 'convex/values';
import { resolveSessionFromToken } from './auth';

export const generateUploadUrl = mutationGeneric({
  args: { sessionToken: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const session = await resolveSessionFromToken(ctx.db, args.sessionToken);
    const identity = session ? null : await ctx.auth.getUserIdentity();
    if (!session && !identity) {
      throw new Error('Unauthorized: Authentication required to request upload URL.');
    }
    return await ctx.storage.generateUploadUrl();
  },
});

export const saveUploadMetadata = mutationGeneric({
  args: {
    docId: v.string(),
    storageId: v.id('_storage'),
    name: v.string(),
    mimetype: v.string(),
    size: v.number(),
    sessionToken: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const session = await resolveSessionFromToken(ctx.db, args.sessionToken);
    const identity = session ? null : await ctx.auth.getUserIdentity();
    if (!session && !identity) {
      throw new Error('Unauthorized: Authentication required to register upload metadata.');
    }
    const existing = await ctx.db
      .query('uploads_meta')
      .withIndex('by_docId', (q) => q.eq('docId', args.docId))
      .first();

    const record = {
      docId: args.docId,
      storageId: args.storageId,
      name: args.name,
      mimetype: args.mimetype,
      size: args.size,
      createdAt: new Date().toISOString(),
    };

    if (existing) {
      await ctx.db.patch(existing._id, record);
    } else {
      await ctx.db.insert('uploads_meta', record);
    }

    return {
      docId: args.docId,
      url: `/api/uploads/${args.docId}`,
    };
  },
});

export const getFileUrl = queryGeneric({
  args: { docId: v.string() },
  handler: async (ctx, args) => {
    const meta = await ctx.db
      .query('uploads_meta')
      .withIndex('by_docId', (q) => q.eq('docId', args.docId))
      .first();

    if (!meta) return null;
    const url = await ctx.storage.getUrl(meta.storageId);
    return {
      docId: meta.docId,
      name: meta.name,
      mimetype: meta.mimetype,
      url,
    };
  },
});

export const internalSaveUploadMetadata = internalMutationGeneric({
  args: {
    docId: v.string(),
    storageId: v.id('_storage'),
    name: v.string(),
    mimetype: v.string(),
    size: v.number(),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query('uploads_meta')
      .withIndex('by_docId', (q) => q.eq('docId', args.docId))
      .first();
    const record = {
      docId: args.docId,
      storageId: args.storageId,
      name: args.name,
      mimetype: args.mimetype,
      size: args.size,
      createdAt: new Date().toISOString(),
    };
    if (existing) {
      await ctx.db.patch(existing._id, record);
    } else {
      await ctx.db.insert('uploads_meta', record);
    }
    return record;
  },
});

export const internalGetUploadMetadata = internalQueryGeneric({
  args: { docId: v.string() },
  handler: async (ctx, args) => {
    return await ctx.db
      .query('uploads_meta')
      .withIndex('by_docId', (q) => q.eq('docId', args.docId))
      .first();
  },
});
