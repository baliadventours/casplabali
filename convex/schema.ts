import { defineSchema, defineTable } from 'convex/server';
import { v } from 'convex/values';
import { APP_COLLECTIONS } from './collections';

function createCollectionTable() {
  return defineTable({
    docId: v.string(),
    status: v.optional(v.string()),
    email: v.optional(v.string()),
    uid: v.optional(v.string()),
    userId: v.optional(v.string()),
    bookingId: v.optional(v.string()),
    tourId: v.optional(v.string()),
    date: v.optional(v.string()),
    code: v.optional(v.string()),
    chatId: v.optional(v.string()),
    accountId: v.optional(v.string()),
    journalId: v.optional(v.string()),
    slug: v.optional(v.string()),
    category: v.optional(v.string()),
    createdAt: v.optional(v.string()),
    updatedAt: v.optional(v.string()),
    data: v.any(),
  })
    .index('by_docId', ['docId'])
    .index('by_status', ['status'])
    .index('by_userId', ['userId'])
    .index('by_email', ['email'])
    .index('by_bookingId', ['bookingId'])
    .index('by_date', ['date'])
    .index('by_code', ['code'])
    .index('by_chatId', ['chatId'])
    .index('by_slug', ['slug'])
    .index('by_updatedAt', ['updatedAt']);
}

const collectionTables = Object.fromEntries(
  APP_COLLECTIONS.map((collectionName) => [collectionName, createCollectionTable()])
) as Record<(typeof APP_COLLECTIONS)[number], ReturnType<typeof createCollectionTable>>;

export default defineSchema({
  ...collectionTables,
  uploads_meta: defineTable({
    docId: v.string(),
    storageId: v.id('_storage'),
    name: v.string(),
    mimetype: v.string(),
    size: v.number(),
    createdAt: v.string(),
  }).index('by_docId', ['docId']),

  auth_accounts: defineTable({
    uid: v.string(),
    email: v.string(),
    displayName: v.string(),
    photoURL: v.optional(v.string()),
    passwordHash: v.optional(v.string()),
    passwordSalt: v.optional(v.string()),
    provider: v.string(),
    role: v.string(),
    createdAt: v.string(),
    updatedAt: v.string(),
  })
    .index('by_uid', ['uid'])
    .index('by_email', ['email']),

  auth_sessions: defineTable({
    tokenHash: v.string(),
    uid: v.string(),
    email: v.string(),
    displayName: v.string(),
    photoURL: v.optional(v.string()),
    role: v.string(),
    expiresAt: v.number(),
    createdAt: v.string(),
  })
    .index('by_tokenHash', ['tokenHash'])
    .index('by_uid', ['uid']),

  auth_reset_tokens: defineTable({
    tokenHash: v.string(),
    uid: v.string(),
    email: v.string(),
    expiresAt: v.number(),
    usedAt: v.optional(v.string()),
    createdAt: v.string(),
  })
    .index('by_tokenHash', ['tokenHash'])
    .index('by_email', ['email']),
});
