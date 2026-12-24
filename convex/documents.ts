import {
  queryGeneric,
  mutationGeneric,
  internalQueryGeneric,
  internalMutationGeneric,
  type GenericDatabaseReader,
  type GenericDatabaseWriter,
  type GenericDataModel,
  type Auth,
} from 'convex/server';
import { ConvexError, v } from 'convex/values';
import {
  ACCOUNTING_OR_ABOVE_ROLES,
  ACCOUNTING_STRICT_WRITE_COLLECTIONS,
  APP_COLLECTIONS,
  APP_COLLECTION_SET,
  BOSS_EMAILS,
  BOSS_ONLY_READ_COLLECTIONS,
  BOSS_ROLES,
  COUNTER_OR_FIELD_ROLES,
  MANAGER_OR_BOSS_DELETE_COLLECTIONS,
  MANAGER_OR_BOSS_ROLES,
  PUBLIC_CREATE_COLLECTIONS,
  PUBLIC_READ_COLLECTIONS,
  RESERVATION_OR_ABOVE_ROLES,
  STAFF_ROLES,
  TICKETING_OR_ABOVE_ROLES,
} from './collections';
import { resolveSessionFromToken } from './auth';

interface ActorContext {
  authenticated: boolean;
  uid: string | null;
  email: string | null;
  role: string;
  isBoss: boolean;
  isManagerOrBoss: boolean;
  isStaff: boolean;
  isWorkerTrusted: boolean;
}

function timingSafeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) {
    mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return mismatch === 0;
}

function isTrustedWorkerSecret(secret?: string): boolean {
  const configured = process.env.CONVEX_WORKER_SECRET || '';
  if (!configured || !secret) return false;
  return timingSafeEqual(configured, secret);
}

function assertValidCollection(collection: string) {
  if (!APP_COLLECTION_SET.has(collection)) {
    throw new ConvexError(`Invalid or unsupported collection: ${collection}`);
  }
}

function extractIndexedFields(docId: string, payload: Record<string, any>) {
  const now = new Date().toISOString();
  const str = (val: unknown): string | undefined =>
    typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;

  return {
    docId,
    status: str(payload.status),
    email:
      str(payload.email)?.toLowerCase() ||
      str(payload.customerData?.email)?.toLowerCase() ||
      str(payload.customerEmail)?.toLowerCase(),
    uid: str(payload.uid),
    userId: str(payload.userId),
    bookingId: str(payload.bookingId),
    tourId: str(payload.tourId),
    date: str(payload.date) || str(payload.entryDate),
    code: str(payload.code) || str(payload.rfidCode) || str(payload.couponCode),
    chatId: str(payload.chatId),
    accountId: str(payload.accountId),
    journalId: str(payload.journalId),
    slug: str(payload.slug),
    category: str(payload.category),
    createdAt: str(payload.createdAt) || now,
    updatedAt: str(payload.updatedAt) || now,
    data: { ...payload, id: payload.id || docId },
  };
}

async function resolveActor(
  ctx: { auth: Auth; db: GenericDatabaseReader<GenericDataModel> },
  workerSecret?: string,
  sessionToken?: string
): Promise<ActorContext> {
  if (isTrustedWorkerSecret(workerSecret)) {
    return {
      authenticated: true,
      uid: 'cloudflare-worker',
      email: (process.env.ADMIN_EMAIL || 'baliadventours@gmail.com').toLowerCase(),
      role: 'superadmin',
      isBoss: true,
      isManagerOrBoss: true,
      isStaff: true,
      isWorkerTrusted: true,
    };
  }

  const convexSession = await resolveSessionFromToken(ctx.db, sessionToken);
  if (convexSession) {
    return {
      authenticated: true,
      uid: convexSession.uid,
      email: convexSession.email,
      role: convexSession.role,
      isBoss: convexSession.isBoss,
      isManagerOrBoss: convexSession.isManagerOrBoss,
      isStaff: convexSession.isStaff,
      isWorkerTrusted: false,
    };
  }

  const identity = await ctx.auth.getUserIdentity();
  if (!identity) {
    return {
      authenticated: false,
      uid: null,
      email: null,
      role: 'guest',
      isBoss: false,
      isManagerOrBoss: false,
      isStaff: false,
      isWorkerTrusted: false,
    };
  }

  const email = (identity.email || '').trim().toLowerCase() || null;
  const uid = identity.subject;
  const extraBossEmail = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const isBossByEmail =
    Boolean(email) &&
    (BOSS_EMAILS.includes(email!) || (Boolean(extraBossEmail) && email === extraBossEmail));

  let userRecord: any = null;
  if (uid) {
    userRecord = await ctx.db
      .query('users')
      .withIndex('by_docId', (q) => q.eq('docId', uid))
      .first();
  }
  if (!userRecord && email) {
    userRecord = await ctx.db
      .query('users')
      .withIndex('by_email', (q) => q.eq('email', email))
      .first();
  }

  const role = String(userRecord?.data?.role || userRecord?.role || 'customer').toLowerCase();
  const isBoss = isBossByEmail || BOSS_ROLES.has(role);
  const isManagerOrBoss = isBoss || MANAGER_OR_BOSS_ROLES.has(role);
  const isStaff = isManagerOrBoss || STAFF_ROLES.has(role);

  return {
    authenticated: true,
    uid,
    email,
    role,
    isBoss,
    isManagerOrBoss,
    isStaff,
    isWorkerTrusted: false,
  };
}

function hasLockedBookingAgent(data: Record<string, any> | null | undefined): boolean {
  if (!data) return false;
  if (data.agentReferralLocked === true) return true;
  if (typeof data.agentId === 'string' && data.agentId.trim().length > 0) return true;
  if (
    typeof data.agentName === 'string' &&
    data.agentName.trim().length > 0 &&
    !/^OTA\s*-/i.test(data.agentName)
  ) {
    return true;
  }
  return false;
}

function preserveLockedAgentReferral(
  existingData: Record<string, any> | null | undefined,
  incomingData: Record<string, any>
): Record<string, any> {
  if (!existingData || !hasLockedBookingAgent(existingData)) {
    return incomingData;
  }
  const merged = { ...incomingData };
  if (existingData.agentId) merged.agentId = existingData.agentId;
  if (existingData.agentName && !/^OTA\s*-/i.test(existingData.agentName)) {
    merged.agentName = existingData.agentName;
  }
  if (existingData.agentReferralLocked === true) {
    merged.agentReferralLocked = true;
  }
  if (existingData.isWalkIn !== true && merged.isWalkIn === true) {
    merged.isWalkIn = existingData.isWalkIn ?? false;
  }
  return merged;
}

function toClientDoc(row: any) {
  if (!row) return null;
  return {
    ...(row.data || {}),
    id: row.docId,
    _convexId: row._id,
  };
}

export const listCollection = queryGeneric({
  args: {
    collection: v.string(),
    limit: v.optional(v.number()),
    status: v.optional(v.string()),
    userId: v.optional(v.string()),
    bookingId: v.optional(v.string()),
    email: v.optional(v.string()),
    chatId: v.optional(v.string()),
    sessionToken: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    assertValidCollection(args.collection);
    const actor = await resolveActor(ctx, undefined, args.sessionToken);

    if (BOSS_ONLY_READ_COLLECTIONS.has(args.collection) && !actor.isManagerOrBoss) {
      throw new ConvexError(`Unauthorized: Manager or Boss privileges required for ${args.collection}.`);
    }

    const isPublic = PUBLIC_READ_COLLECTIONS.has(args.collection);
    if (!isPublic && !actor.isStaff) {
      // Allow customers to view only their own bookings, waivers, supportTickets, saved_itineraries, users
      const customerScoped = new Set([
        'bookings',
        'waivers',
        'supportTickets',
        'saved_itineraries',
        'users',
      ]);
      if (!actor.authenticated || !customerScoped.has(args.collection)) {
        throw new ConvexError(`Unauthorized: Staff authentication required to list ${args.collection}.`);
      }
    }

    const limit = Math.min(Math.max(args.limit ?? 500, 1), 2000);
    let rows: any[];

    if (args.bookingId) {
      rows = await ctx.db
        .query(args.collection)
        .withIndex('by_bookingId', (q) => q.eq('bookingId', args.bookingId))
        .take(limit);
    } else if (args.chatId) {
      rows = await ctx.db
        .query(args.collection)
        .withIndex('by_chatId', (q) => q.eq('chatId', args.chatId))
        .take(limit);
    } else if (args.userId) {
      rows = await ctx.db
        .query(args.collection)
        .withIndex('by_userId', (q) => q.eq('userId', args.userId))
        .take(limit);
    } else if (args.status) {
      rows = await ctx.db
        .query(args.collection)
        .withIndex('by_status', (q) => q.eq('status', args.status))
        .take(limit);
    } else {
      rows = await ctx.db.query(args.collection).take(limit);
    }

    // Filter customer-scoped collections strictly by actor UID/email when non-staff
    if (!isPublic && !actor.isStaff) {
      rows = rows.filter((row) => {
        const d = row.data || {};
        return (
          (actor.uid && (row.userId === actor.uid || row.docId === actor.uid || d.userId === actor.uid)) ||
          (actor.email &&
            (row.email === actor.email ||
              String(d.email || '').toLowerCase() === actor.email ||
              String(d.customerData?.email || '').toLowerCase() === actor.email))
        );
      });
    }

    return rows.map(toClientDoc);
  },
});

export const getDocument = queryGeneric({
  args: {
    collection: v.string(),
    docId: v.string(),
    sessionToken: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    assertValidCollection(args.collection);
    const actor = await resolveActor(ctx, undefined, args.sessionToken);

    if (BOSS_ONLY_READ_COLLECTIONS.has(args.collection) && !actor.isManagerOrBoss) {
      throw new ConvexError(`Unauthorized: Manager or Boss privileges required for ${args.collection}.`);
    }

    const row = await ctx.db
      .query(args.collection)
      .withIndex('by_docId', (q) => q.eq('docId', args.docId))
      .first();

    if (!row) return null;

    if (!PUBLIC_READ_COLLECTIONS.has(args.collection) && !actor.isStaff) {
      const d = row.data || {};
      const isOwner =
        actor.authenticated &&
        ((actor.uid && (row.userId === actor.uid || row.docId === actor.uid || d.userId === actor.uid)) ||
          (actor.email &&
            (row.email === actor.email ||
              String(d.customerData?.email || '').toLowerCase() === actor.email)));

      // Allow unauthenticated lookup ONLY for explicit booking tracking if ID matches and email wasn't requested otherwise
      if (!isOwner) {
        throw new ConvexError(`Unauthorized: Cannot read ${args.collection}/${args.docId}.`);
      }
    }

    return toClientDoc(row);
  },
});

export const upsertDocument = mutationGeneric({
  args: {
    collection: v.string(),
    docId: v.string(),
    data: v.any(),
    merge: v.optional(v.boolean()),
    sessionToken: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    assertValidCollection(args.collection);
    const actor = await resolveActor(ctx, undefined, args.sessionToken);

    const existing = await ctx.db
      .query(args.collection)
      .withIndex('by_docId', (q) => q.eq('docId', args.docId))
      .first();

    const isPublicCreate = !existing && PUBLIC_CREATE_COLLECTIONS.has(args.collection);
    const isSelfProfile =
      args.collection === 'users' && actor.authenticated && actor.uid === args.docId;

    if (!actor.isStaff && !isPublicCreate && !isSelfProfile) {
      throw new ConvexError(`Unauthorized: Staff authentication required to write ${args.collection}.`);
    }

    if (args.collection === 'system_logs' && existing) {
      throw new ConvexError('Forbidden: system_logs entries are append-only.');
    }

    // 1. Settings: RBAC matrix is strictly Super Admin only; other settings Manager/Boss only
    if (args.collection === 'settings') {
      if (args.docId === 'rbac_config' && !actor.isBoss) {
        throw new ConvexError('Forbidden: Only Super Admin can modify RBAC configuration.');
      }
      if (!actor.isManagerOrBoss) {
        throw new ConvexError('Forbidden: Only Manager or Super Admin can modify settings.');
      }
    }

    // 2. Users: strict role hierarchy (no self-escalation, Manager cannot edit/assign Boss or Manager)
    if (args.collection === 'users' && !actor.isBoss) {
      const targetExistingRole = String(existing?.data?.role || 'customer').toLowerCase();
      const requestedRole = String(args.data?.role ?? targetExistingRole).toLowerCase();
      if (isSelfProfile) {
        if (
          requestedRole !== targetExistingRole ||
          args.data?.useCustomPermissions !== undefined ||
          args.data?.customPermissions !== undefined ||
          (args.data?.status !== undefined && args.data?.status !== existing?.data?.status)
        ) {
          throw new ConvexError('Forbidden: Users cannot change their own role, status, or custom permissions.');
        }
      } else if (actor.isManagerOrBoss) {
        if (MANAGER_OR_BOSS_ROLES.has(targetExistingRole) || MANAGER_OR_BOSS_ROLES.has(requestedRole)) {
          throw new ConvexError('Forbidden: Managers cannot edit or assign Manager or Super Admin accounts.');
        }
      } else {
        throw new ConvexError('Forbidden: Only Super Admin or Manager can modify other user accounts.');
      }
    }

    // 3. Accounting & Payouts: Accounting / Manager / Boss only
    if (ACCOUNTING_STRICT_WRITE_COLLECTIONS.has(args.collection) && !ACCOUNTING_OR_ABOVE_ROLES.has(actor.role) && !actor.isBoss) {
      throw new ConvexError(`Forbidden: Accounting, Manager, or Super Admin role required to write ${args.collection}.`);
    }
    if (args.collection === 'accounting_docs' && existing && !ACCOUNTING_OR_ABOVE_ROLES.has(actor.role) && !actor.isBoss) {
      throw new ConvexError('Forbidden: Only Accounting, Manager, or Super Admin can update or settle invoices.');
    }

    // 4. Wristband Stock & Issued Bands: Ticketing / Counter / Field / Manager / Boss (NEVER Reservation/Accounting)
    if (args.collection === 'rfid_band_inventory' && !TICKETING_OR_ABOVE_ROLES.has(actor.role) && !actor.isBoss) {
      throw new ConvexError('Forbidden: Ticketing Staff, Manager, or Super Admin role required for Band Stock.');
    }
    if (
      args.collection === 'rfid_wristbands' &&
      !TICKETING_OR_ABOVE_ROLES.has(actor.role) &&
      !COUNTER_OR_FIELD_ROLES.has(actor.role) &&
      !actor.isBoss
    ) {
      throw new ConvexError('Forbidden: Ticketing, Counter, or Field Staff role required to modify wristbands.');
    }

    let nextData: Record<string, any> =
      args.merge !== false && existing?.data
        ? { ...existing.data, ...(args.data || {}) }
        : { ...(args.data || {}) };

    // 5. Bookings: enforce Reservation vs Ticketing vs Accounting write boundaries
    if (args.collection === 'bookings' && actor.authenticated && !actor.isManagerOrBoss) {
      const existingPay = String(existing?.data?.paymentStatus || 'pending').toLowerCase();
      const nextPay = String(nextData.paymentStatus || existingPay).toLowerCase();
      if (actor.role === 'reservation' && nextPay !== existingPay && (nextPay === 'paid' || nextPay === 'partially_paid')) {
        throw new ConvexError('Forbidden: Only Accounting, Manager, or Super Admin can mark bookings Paid.');
      }
      if (TICKETING_OR_ABOVE_ROLES.has(actor.role) && !RESERVATION_OR_ABOVE_ROLES.has(actor.role)) {
        const allowedTicketingFields = new Set([
          'rfidUid', 'wristbandStatus', 'rfidConverted', 'nfcBandsWritten', 'nfcBands',
          'rfidWriteMethod', 'rfidWrittenAt', 'bandWritten', 'bandUids', 'wristbandUids',
          'bandStatus', 'rfidStatus', 'customerId', 'gtCode', 'bandCode', 'bandBookingId',
          'pointsBalance', 'logs', 'updatedAt',
        ]);
        const touchedKeys = Object.keys(args.data || {});
        if (touchedKeys.some((k) => !allowedTicketingFields.has(k))) {
          throw new ConvexError('Forbidden: Ticketing Staff can only update wristband fields on bookings.');
        }
      }
    }

    if (args.collection === 'bookings') {
      nextData = preserveLockedAgentReferral(existing?.data, nextData);
    }

    const record = extractIndexedFields(args.docId, nextData);

    if (existing) {
      await ctx.db.patch(existing._id, record);
      return { id: args.docId, _convexId: existing._id, created: false };
    } else {
      const insertedId = await ctx.db.insert(args.collection, record);
      return { id: args.docId, _convexId: insertedId, created: true };
    }
  },
});

export const deleteDocument = mutationGeneric({
  args: {
    collection: v.string(),
    docId: v.string(),
    sessionToken: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    assertValidCollection(args.collection);
    const actor = await resolveActor(ctx, undefined, args.sessionToken);

    if (args.collection === 'system_logs') {
      throw new ConvexError('Forbidden: system_logs records are immutable.');
    }

    if (args.collection === 'rfid_band_inventory') {
      if (!TICKETING_OR_ABOVE_ROLES.has(actor.role) && !actor.isBoss) {
        throw new ConvexError('Unauthorized: Ticketing, Manager, or Super Admin required to remove band stock.');
      }
    } else if (MANAGER_OR_BOSS_DELETE_COLLECTIONS.has(args.collection)) {
      if (!actor.isManagerOrBoss) {
        throw new ConvexError(`Unauthorized: Manager or Boss approval required to delete from ${args.collection}.`);
      }
    } else if (!actor.isManagerOrBoss) {
      throw new ConvexError(`Unauthorized: Manager or Boss access required to delete from ${args.collection}.`);
    }

    const existing = await ctx.db
      .query(args.collection)
      .withIndex('by_docId', (q) => q.eq('docId', args.docId))
      .first();

    if (!existing) {
      return { deleted: false, reason: 'not_found' };
    }

    // Protect Boss/Superadmin accounts and prevent Manager from deleting Manager accounts
    if (args.collection === 'users') {
      const role = String(existing.data?.role || '').toLowerCase();
      const email = String(existing.email || existing.data?.email || '').toLowerCase();
      if (BOSS_ROLES.has(role) || BOSS_EMAILS.includes(email)) {
        throw new ConvexError('Forbidden: Superadmin / Boss accounts cannot be deleted.');
      }
      if (!actor.isBoss && MANAGER_OR_BOSS_ROLES.has(role)) {
        throw new ConvexError('Forbidden: Managers cannot delete other Manager accounts.');
      }
      if (actor.uid && args.docId === actor.uid) {
        throw new ConvexError('Forbidden: Users cannot delete their own account.');
      }
    }

    await ctx.db.delete(existing._id);
    return { deleted: true, id: args.docId };
  },
});

/**
 * Atomic inventory slot reservation preventing race conditions during concurrent bookings.
 */
export const reserveInventory = mutationGeneric({
  args: {
    tourId: v.string(),
    date: v.string(),
    quantity: v.number(),
    defaultMaxCapacity: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    if (args.quantity <= 0) {
      throw new ConvexError('Quantity must be greater than zero.');
    }
    const inventoryId = `${args.tourId}_${args.date}_daily`;
    const existing = await ctx.db
      .query('inventory')
      .withIndex('by_docId', (q) => q.eq('docId', inventoryId))
      .first();

    const maxCapacity = existing?.data?.maxCapacity ?? args.defaultMaxCapacity ?? 20;
    const bookedCount = existing?.data?.bookedCount ?? 0;

    if (bookedCount + args.quantity > maxCapacity) {
      return {
        success: false,
        error: 'Insufficient remaining capacity for selected date.',
        remainingSlots: Math.max(0, maxCapacity - bookedCount),
      };
    }

    const updatedPayload = {
      ...(existing?.data || {}),
      tourId: args.tourId,
      date: args.date,
      maxCapacity,
      bookedCount: bookedCount + args.quantity,
      updatedAt: new Date().toISOString(),
    };
    const record = extractIndexedFields(inventoryId, updatedPayload);

    if (existing) {
      await ctx.db.patch(existing._id, record);
    } else {
      await ctx.db.insert('inventory', record);
    }

    return {
      success: true,
      remainingSlots: maxCapacity - (bookedCount + args.quantity),
      bookedCount: bookedCount + args.quantity,
    };
  },
});

/**
 * Atomic NFC wristband coin redemption with idempotency lock in `nfc_tap_logs`.
 */
export const deductWristbandCoins = mutationGeneric({
  args: {
    bandDocId: v.string(),
    amount: v.number(),
    idempotencyKey: v.string(),
    itemName: v.optional(v.string()),
    station: v.optional(v.string()),
    cashierId: v.optional(v.string()),
    sessionToken: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const actor = await resolveActor(ctx, undefined, args.sessionToken);
    if (!actor.isStaff) {
      throw new ConvexError('Unauthorized: Staff role required for wristband redemption.');
    }
    if (args.amount <= 0) {
      throw new ConvexError('Deduction amount must be greater than zero.');
    }

    // 1. Idempotency protection
    const existingTap = await ctx.db
      .query('nfc_tap_logs')
      .withIndex('by_docId', (q) => q.eq('docId', args.idempotencyKey))
      .first();
    if (existingTap) {
      return {
        success: true,
        deduplicated: true,
        balanceAfter: existingTap.data?.balanceAfter ?? 0,
      };
    }

    // 2. Load wristband atomically inside Convex transaction
    const band = await ctx.db
      .query('rfid_wristbands')
      .withIndex('by_docId', (q) => q.eq('docId', args.bandDocId))
      .first();

    if (!band) {
      throw new ConvexError(`Wristband ${args.bandDocId} not found.`);
    }

    const currentCoins = Number(band.data?.balance ?? band.data?.coins ?? 0);
    if (currentCoins < args.amount) {
      return {
        success: false,
        error: 'Insufficient wristband coin balance.',
        currentBalance: currentCoins,
      };
    }

    const newBalance = currentCoins - args.amount;
    const now = new Date().toISOString();

    const updatedBand = {
      ...band.data,
      balance: newBalance,
      coins: newBalance,
      totalSpent: Number(band.data?.totalSpent || 0) + args.amount,
      lastTapAt: now,
      updatedAt: now,
    };
    await ctx.db.patch(band._id, extractIndexedFields(args.bandDocId, updatedBand));

    const tapLog = {
      id: args.idempotencyKey,
      bandId: args.bandDocId,
      code: band.code || band.data?.code || args.bandDocId,
      amount: args.amount,
      balanceBefore: currentCoins,
      balanceAfter: newBalance,
      itemName: args.itemName || 'POS Redemption',
      station: args.station || 'Redeem Station',
      cashierId: args.cashierId || actor.uid || 'staff',
      createdAt: now,
    };
    await ctx.db.insert('nfc_tap_logs', extractIndexedFields(args.idempotencyKey, tapLog));

    return {
      success: true,
      deduplicated: false,
      balanceAfter: newBalance,
    };
  },
});

// =============================================================================
// Internal Functions (Invoked securely from Convex HTTP Actions / Migration CLI)
// =============================================================================

export const workerListCollection = internalQueryGeneric({
  args: {
    collection: v.string(),
    limit: v.optional(v.number()),
    status: v.optional(v.string()),
    chatId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    assertValidCollection(args.collection);
    const limit = Math.min(Math.max(args.limit ?? 500, 1), 5000);
    let rows: any[];

    if (args.chatId) {
      rows = await ctx.db
        .query(args.collection)
        .withIndex('by_chatId', (q) => q.eq('chatId', args.chatId))
        .take(limit);
    } else if (args.status) {
      rows = await ctx.db
        .query(args.collection)
        .withIndex('by_status', (q) => q.eq('status', args.status))
        .take(limit);
    } else {
      rows = await ctx.db.query(args.collection).take(limit);
    }

    return rows.map(toClientDoc);
  },
});

export const workerGetDocument = internalQueryGeneric({
  args: {
    collection: v.string(),
    docId: v.string(),
  },
  handler: async (ctx, args) => {
    assertValidCollection(args.collection);
    const row = await ctx.db
      .query(args.collection)
      .withIndex('by_docId', (q) => q.eq('docId', args.docId))
      .first();
    return toClientDoc(row);
  },
});

export const workerUpsertDocument = internalMutationGeneric({
  args: {
    collection: v.string(),
    docId: v.string(),
    data: v.any(),
    merge: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    assertValidCollection(args.collection);
    const existing = await ctx.db
      .query(args.collection)
      .withIndex('by_docId', (q) => q.eq('docId', args.docId))
      .first();

    let nextData: Record<string, any> =
      args.merge !== false && existing?.data
        ? { ...existing.data, ...(args.data || {}) }
        : { ...(args.data || {}) };

    if (args.collection === 'bookings') {
      nextData = preserveLockedAgentReferral(existing?.data, nextData);
    }

    const record = extractIndexedFields(args.docId, nextData);
    if (existing) {
      await ctx.db.patch(existing._id, record);
    } else {
      await ctx.db.insert(args.collection, record);
    }
    return { success: true, id: args.docId };
  },
});

export const batchUpsertDocuments = mutationGeneric({
  args: {
    workerSecret: v.string(),
    collection: v.string(),
    documents: v.array(
      v.object({
        docId: v.string(),
        data: v.any(),
      })
    ),
  },
  handler: async (ctx, args) => {
    if (!isTrustedWorkerSecret(args.workerSecret)) {
      throw new ConvexError('Unauthorized: Valid CONVEX_WORKER_SECRET required for batch migration.');
    }
    assertValidCollection(args.collection);

    let inserted = 0;
    let updated = 0;

    for (const item of args.documents) {
      const existing = await ctx.db
        .query(args.collection)
        .withIndex('by_docId', (q) => q.eq('docId', item.docId))
        .first();
      const record = extractIndexedFields(item.docId, item.data || {});
      if (existing) {
        await ctx.db.patch(existing._id, record);
        updated++;
      } else {
        await ctx.db.insert(args.collection, record);
        inserted++;
      }
    }

    return { success: true, collection: args.collection, inserted, updated };
  },
});

export const exportAllCollections = internalQueryGeneric({
  args: {
    collections: v.optional(v.array(v.string())),
  },
  handler: async (ctx, args) => {
    const targetCollections = args.collections?.length
      ? args.collections.filter((c) => APP_COLLECTION_SET.has(c))
      : [...APP_COLLECTIONS];

    const snapshot: Record<string, any[]> = {};
    for (const col of targetCollections) {
      const rows = await ctx.db.query(col).collect();
      snapshot[col] = rows.map(toClientDoc);
    }
    return {
      exportedAt: new Date().toISOString(),
      collectionCount: targetCollections.length,
      data: snapshot,
    };
  },
});

export const resetCollectionData = internalMutationGeneric({
  args: {
    collection: v.string(),
  },
  handler: async (ctx, args) => {
    assertValidCollection(args.collection);
    const rows = await ctx.db.query(args.collection).collect();
    let deleted = 0;
    let preserved = 0;

    for (const row of rows) {
      if (args.collection === 'users') {
        const role = String(row.data?.role || '').toLowerCase();
        const email = String(row.email || row.data?.email || '').toLowerCase();
        if (BOSS_ROLES.has(role) || BOSS_EMAILS.includes(email)) {
          preserved++;
          continue;
        }
      }
      await ctx.db.delete(row._id);
      deleted++;
    }

    return { collection: args.collection, deleted, preserved };
  },
});
