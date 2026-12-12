import { useCallback, useEffect, useState } from 'react';
import {
  addDoc,
  arrayUnion,
  collection,
  doc,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import { db } from './firebase';
import { Booking } from '../types';
import {
  deductInventoryForBooking,
  recognizeBookingRevenueOnRedeem,
  recordNfcLedgerEvent,
} from '../plugins/PluginContext';
import {
  BandActionHistoryEntry,
  getBandCoinBalance,
  getNfcDateKey,
  getNfcMonthKey,
  NFC_COIN_VALUE_IDR,
  StoredWristbandDoc,
} from '../components/Admin/nfcHubHelpers';

const CACHE_WRISTBANDS_KEY = 'caspla_offline_wristbands_v1';
const OFFLINE_QUEUE_KEY = 'caspla_offline_ops_queue_v1';
const OFFLINE_EVENT = 'caspla-offline-queue-updated';

export type OfflineOpStatus = 'queued' | 'syncing' | 'failed';

export interface OfflineRedeemOp {
  opId: string;
  type: 'OFFLINE_REDEEM';
  createdAt: string;
  status: OfflineOpStatus;
  errorMessage?: string;
  bandDocId: string;
  bandUid: string;
  bandCode?: string;
  bookingId: string;
  bandBookingId: string;
  guestName: string;
  entitlementId: string;
  entitlementTitle: string;
  station: string;
  staffName: string;
}

export interface OfflineTopUpOp {
  opId: string;
  type: 'OFFLINE_TOPUP';
  createdAt: string;
  status: OfflineOpStatus;
  errorMessage?: string;
  bandDocId: string;
  bandUid: string;
  bandCode?: string;
  bookingId?: string;
  guestName: string;
  coinsAdded: number;
  amountIDR: number;
  paymentMethod: string;
  station: string;
  staffName: string;
}

export interface OfflinePosItem {
  id: string;
  sourceId: string;
  sourceCollection: 'tours' | 'activities' | 'meals' | 'rentals' | 'merchandise';
  name: string;
  category: string;
  priceIDR: number;
  cogsIDR?: number;
  qty: number;
  trackStock?: boolean;
}

export interface OfflinePosPayOp {
  opId: string;
  type: 'OFFLINE_POS_PAY';
  createdAt: string;
  status: OfflineOpStatus;
  errorMessage?: string;
  bandDocId?: string;
  bandUid?: string;
  bandCode?: string;
  bookingId?: string;
  guestName: string;
  items: OfflinePosItem[];
  subtotalIDR: number;
  taxIDR: number;
  totalIDR: number;
  cogsIDR: number;
  paymentMethod: 'Cash' | 'Card / EDC' | 'QRIS' | 'RFID Band';
  coinsDeducted: number;
  station: string;
  staffName: string;
}

export interface OfflinePointsCutOp {
  opId: string;
  type: 'OFFLINE_POINTS_CUT';
  createdAt: string;
  status: OfflineOpStatus;
  errorMessage?: string;
  bandDocId: string;
  bandUid: string;
  bandCode?: string;
  bookingId?: string;
  guestName: string;
  pointsDeducted: number;
  rewardName: string;
  station: string;
  staffName: string;
}

export interface OfflineAddOnOp {
  opId: string;
  type: 'OFFLINE_ADDON';
  createdAt: string;
  status: OfflineOpStatus;
  errorMessage?: string;
  bandDocId: string;
  bandUid: string;
  bandCode?: string;
  bookingId?: string;
  guestName: string;
  addOnId: string;
  addOnName: string;
  addOnCategory: 'Add-On' | 'Extra' | 'Activity' | 'Meal' | 'Transport';
  pointsCost: number;
  payWithCoins: boolean;
  station: string;
  staffName: string;
}

export type OfflineOperation =
  | OfflineRedeemOp
  | OfflineTopUpOp
  | OfflinePosPayOp
  | OfflinePointsCutOp
  | OfflineAddOnOp;

function emitQueueUpdate() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(OFFLINE_EVENT));
  }
}

export function generateOfflineOpId(
  prefix: 'off_redeem' | 'off_topup' | 'off_pos' | 'off_cut' | 'off_addon'
): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

export function loadOfflineQueue(): OfflineOperation[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(OFFLINE_QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveOfflineQueue(queue: OfflineOperation[]): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(queue));
    emitQueueUpdate();
  } catch (err) {
    console.warn('[OfflineOpsQueue] Failed to persist queue:', err);
  }
}

export function enqueueOfflineOp(op: OfflineOperation): OfflineOperation[] {
  const current = loadOfflineQueue();
  if (current.some((item) => item.opId === op.opId)) {
    return current;
  }
  const next = [...current, op];
  saveOfflineQueue(next);
  return next;
}

export function removeOfflineOp(opId: string): OfflineOperation[] {
  const next = loadOfflineQueue().filter((item) => item.opId !== opId);
  saveOfflineQueue(next);
  return next;
}

export function cacheActiveWristbands(wristbands: StoredWristbandDoc[]): void {
  if (typeof window === 'undefined' || !Array.isArray(wristbands) || wristbands.length === 0) {
    return;
  }
  try {
    // Keep a compact snapshot of active/issued bands for instant offline lookup
    const compact = wristbands.slice(0, 600);
    localStorage.setItem(CACHE_WRISTBANDS_KEY, JSON.stringify(compact));
  } catch (err) {
    console.warn('[OfflineOpsQueue] Failed to cache wristbands:', err);
  }
}

export function loadCachedWristbands(): StoredWristbandDoc[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(CACHE_WRISTBANDS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * Projects a wristband's live or cached state with any un-synced local offline ops
 * so consecutive offline redemptions, coin top-ups, and cashless POS charges always
 * reflect accurate balances and prevent overspending or double-redemption.
 */
export function projectWristbandWithOfflineOps(
  band: StoredWristbandDoc,
  queue: OfflineOperation[]
): StoredWristbandDoc {
  if (!queue.length) return band;

  const relevant = queue.filter((op) => {
    if (op.bandDocId && op.bandDocId === band.id) return true;
    const bandUidUpper = String(band.uid || '').trim().toUpperCase();
    const opUidUpper = String(op.bandUid || '').trim().toUpperCase();
    return Boolean(bandUidUpper && opUidUpper && bandUidUpper === opUidUpper);
  });

  if (relevant.length === 0) return band;

  let projectedCoins = getBandCoinBalance(band);
  const entitlements = Array.isArray(band.entitlements)
    ? band.entitlements.map((e) => ({ ...e }))
    : [];
  const redeemedIds = new Set<string>(
    Array.isArray((band as any).redeemedEntitlements) ? (band as any).redeemedEntitlements : []
  );
  let hasAnyRedemption = Boolean((band as any).hasAnyRedemption);

  for (const op of relevant) {
    if (op.type === 'OFFLINE_TOPUP') {
      projectedCoins += Math.max(0, Number(op.coinsAdded || 0));
    } else if (op.type === 'OFFLINE_POS_PAY' && op.paymentMethod === 'RFID Band') {
      projectedCoins = Math.max(0, projectedCoins - Math.max(0, Number(op.coinsDeducted || 0)));
    } else if (op.type === 'OFFLINE_POINTS_CUT') {
      projectedCoins = Math.max(0, projectedCoins - Math.max(0, Number(op.pointsDeducted || 0)));
    } else if (op.type === 'OFFLINE_ADDON') {
      if (op.payWithCoins && op.pointsCost > 0) {
        projectedCoins = Math.max(0, projectedCoins - Math.max(0, Number(op.pointsCost || 0)));
      }
      if (!entitlements.some((e) => e.id === op.addOnId)) {
        entitlements.push({
          id: op.addOnId,
          name: op.addOnName,
          category: op.addOnCategory,
          quantity: 1,
          active: true,
          status: 'active',
        });
      }
    } else if (op.type === 'OFFLINE_REDEEM') {
      hasAnyRedemption = true;
      redeemedIds.add(op.entitlementId);
      for (const ent of entitlements) {
        if (ent.id === op.entitlementId || ent.name === op.entitlementTitle) {
          ent.active = false;
          ent.status = 'inactive';
          ent.scannedAt = op.createdAt;
          ent.scannedBy = op.staffName;
        }
      }
    }
  }

  return {
    ...band,
    pointsBalance: projectedCoins,
    walletBalance: projectedCoins * NFC_COIN_VALUE_IDR,
    entitlements,
    redeemedEntitlements: Array.from(redeemedIds),
    hasAnyRedemption,
  } as StoredWristbandDoc;
}

let isFlushingGlobal = false;

/**
 * Replays queued offline operations sequentially against Firestore, Inventory, and Accounting.
 * Uses deterministic opId references so re-running is idempotent and never double-posts.
 */
export async function flushOfflineOpsQueue(
  bookingsLookup?: Booking[]
): Promise<{ synced: number; failed: number; remaining: number }> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return { synced: 0, failed: 0, remaining: loadOfflineQueue().length };
  }
  if (isFlushingGlobal) {
    return { synced: 0, failed: 0, remaining: loadOfflineQueue().length };
  }

  const initialQueue = loadOfflineQueue();
  if (initialQueue.length === 0) {
    return { synced: 0, failed: 0, remaining: 0 };
  }

  isFlushingGlobal = true;
  let synced = 0;
  let failed = 0;
  let workingQueue: OfflineOperation[] = [...initialQueue];

  try {
    for (const op of initialQueue) {
      workingQueue = workingQueue.map((item) =>
        item.opId === op.opId ? { ...item, status: 'syncing', errorMessage: undefined } : item
      );
      saveOfflineQueue(workingQueue);

      try {
        await replaySingleOfflineOp(op, bookingsLookup);
        workingQueue = workingQueue.filter((item) => item.opId !== op.opId);
        saveOfflineQueue(workingQueue);
        synced += 1;
      } catch (err: any) {
        failed += 1;
        workingQueue = workingQueue.map((item) =>
          item.opId === op.opId
            ? { ...item, status: 'failed', errorMessage: err?.message || 'Sync error' }
            : item
        );
        saveOfflineQueue(workingQueue);
      }
    }
  } finally {
    isFlushingGlobal = false;
  }

  return { synced, failed, remaining: workingQueue.length };
}

async function replaySingleOfflineOp(
  op: OfflineOperation,
  bookingsLookup?: Booking[]
): Promise<void> {
  const nowIso = op.createdAt || new Date().toISOString();
  const dateKey = getNfcDateKey(new Date(nowIso));
  const monthKey = getNfcMonthKey(new Date(nowIso));

  if (op.type === 'OFFLINE_TOPUP') {
    const bandRef = doc(db, 'rfid_wristbands', op.bandDocId);
    let balanceAfter = op.coinsAdded;

    await runTransaction(db, async (tx) => {
      const snap = await tx.get(bandRef);
      if (!snap.exists()) throw new Error(`Wristband ${op.bandDocId} not found`);
      const data = snap.data() as any;
      const existingHistory: BandActionHistoryEntry[] = Array.isArray(data.bandHistory)
        ? data.bandHistory
        : [];
      if (existingHistory.some((h) => h.id === op.opId)) {
        balanceAfter = getBandCoinBalance({ id: snap.id, ...data });
        return; // Already synced idempotently
      }

      const prevCoins = getBandCoinBalance({ id: snap.id, ...data });
      balanceAfter = prevCoins + op.coinsAdded;
      const entry: BandActionHistoryEntry = {
        id: op.opId,
        timestamp: nowIso,
        bandDocId: op.bandDocId,
        bandBookingId: String(data.bandBookingId || op.bookingId || op.bandDocId),
        bandSuffix: data.bandSuffix,
        uid: op.bandUid,
        bookingId: op.bookingId || String(data.bookingId || ''),
        slotIndex: Number(data.slotIndex || 1),
        slotLabel: String(data.slotLabel || 'Guest #1'),
        actionType: 'POINTS_TOPUP',
        title: `Offline Top-Up +${op.coinsAdded} Coins`,
        details: `${op.station} · ${op.paymentMethod}`,
        pointsDelta: op.coinsAdded,
        balanceAfter,
        staffName: op.staffName,
      };

      tx.update(bandRef, {
        pointsBalance: balanceAfter,
        walletBalance: balanceAfter * NFC_COIN_VALUE_IDR,
        bandHistory: [entry, ...existingHistory].slice(0, 60),
        lastActionAt: nowIso,
        lastActionSummary: `Offline top-up +${op.coinsAdded} coins (${op.paymentMethod})`,
        updatedAt: serverTimestamp(),
      });
    });

    await setDoc(
      doc(db, 'nfc_transactions', op.opId),
      {
        dateTime: nowIso,
        dateKey,
        monthKey,
        category: 'MANUAL_TOPUP',
        nfcCardId: op.bandUid,
        bookingId: op.bookingId || null,
        merchant: op.station,
        points: op.coinsAdded,
        pointsAfter: balanceAfter,
        amountIDR: op.amountIDR,
        status: 'SUCCESSFUL',
        remarks: `Offline top-up synced (${op.paymentMethod})`,
        staffName: op.staffName,
        createdAt: serverTimestamp(),
      },
      { merge: true }
    );

    await recordNfcLedgerEvent({
      id: `nfc_topup_${op.opId}`,
      bookingId: op.bookingId,
      bandCode: op.bandCode || op.bandUid,
      guestName: op.guestName,
      kind: 'topup',
      amountIDR: op.amountIDR,
      description: `Offline Coin Top-Up (${op.coinsAdded} coins · ${op.paymentMethod})`,
    });
    return;
  }

  if (op.type === 'OFFLINE_REDEEM') {
    const bandRef = doc(db, 'rfid_wristbands', op.bandDocId);
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(bandRef);
      if (!snap.exists()) throw new Error(`Wristband ${op.bandDocId} not found`);
      const data = snap.data() as any;
      const existingHistory: BandActionHistoryEntry[] = Array.isArray(data.bandHistory)
        ? data.bandHistory
        : [];
      if (existingHistory.some((h) => h.id === op.opId)) {
        return; // Idempotent guard
      }

      const entitlements = Array.isArray(data.entitlements)
        ? data.entitlements.map((e: any) =>
            e.id === op.entitlementId || e.name === op.entitlementTitle || e.title === op.entitlementTitle
              ? { ...e, active: false, status: 'inactive', scannedAt: nowIso, scannedBy: op.staffName }
              : e
          )
        : [];

      const redeemedIds = Array.from(
        new Set([
          ...(Array.isArray(data.redeemedEntitlements) ? data.redeemedEntitlements : []),
          op.entitlementId,
        ])
      );
      const allRedeemed =
        entitlements.length > 0 &&
        entitlements.every((e: any) => e.active === false || e.status === 'inactive' || e.status === 'redeemed');

      const currentCoins = getBandCoinBalance({ id: snap.id, ...data });
      const entry: BandActionHistoryEntry = {
        id: op.opId,
        timestamp: nowIso,
        bandDocId: op.bandDocId,
        bandBookingId: op.bandBookingId || String(data.bandBookingId || op.bookingId || op.bandDocId),
        bandSuffix: data.bandSuffix,
        uid: op.bandUid,
        bookingId: op.bookingId || String(data.bookingId || ''),
        slotIndex: Number(data.slotIndex || 1),
        slotLabel: String(data.slotLabel || 'Guest #1'),
        actionType: 'ACTIVITY_REDEEMED',
        title: `Redeemed: ${op.entitlementTitle}`,
        details: `${op.station} · Synced from offline queue`,
        pointsDelta: 0,
        balanceAfter: currentCoins,
        staffName: op.staffName,
      };

      tx.update(bandRef, {
        entitlements,
        redeemedEntitlements: redeemedIds,
        hasAnyRedemption: true,
        redeemed: allRedeemed,
        bandHistory: [entry, ...existingHistory].slice(0, 60),
        lastActionAt: nowIso,
        lastActionSummary: `Offline redeem: ${op.entitlementTitle}`,
        updatedAt: serverTimestamp(),
      });
    });

    if (op.bookingId) {
      await updateDoc(doc(db, 'bookings', op.bookingId), {
        redeemedBands: arrayUnion(op.bandBookingId || op.bookingId),
        redeemedAt: nowIso,
        redeemedBy: op.staffName,
        updatedAt: serverTimestamp(),
      }).catch(() => {});

      const matchedBooking = bookingsLookup?.find((b) => b.id === op.bookingId);
      if (matchedBooking) {
        await recognizeBookingRevenueOnRedeem(matchedBooking, {
          bandBookingId: op.bandBookingId,
          redeemedBy: op.staffName,
        }).catch(() => {});
      }
    }

    await setDoc(
      doc(db, 'rfid_logs', op.opId),
      {
        uid: op.bandUid,
        bookingId: op.bookingId,
        guestName: op.guestName,
        checkpoint: op.station,
        actionType: 'ENTITLEMENT_REDEEMED',
        itemTitle: op.entitlementTitle,
        amountDelta: 0,
        result: 'APPROVED',
        staffName: op.staffName,
        remarks: 'Synced from offline station queue',
        timestamp: nowIso,
        createdAt: serverTimestamp(),
      },
      { merge: true }
    );
    return;
  }

  if (op.type === 'OFFLINE_POS_PAY') {
    let balanceAfter = 0;
    if (op.paymentMethod === 'RFID Band' && op.bandDocId && op.coinsDeducted > 0) {
      const bandRef = doc(db, 'rfid_wristbands', op.bandDocId);
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(bandRef);
        if (!snap.exists()) throw new Error(`Wristband ${op.bandDocId} not found`);
        const data = snap.data() as any;
        const existingHistory: BandActionHistoryEntry[] = Array.isArray(data.bandHistory)
          ? data.bandHistory
          : [];
        if (existingHistory.some((h) => h.id === op.opId)) {
          balanceAfter = getBandCoinBalance({ id: snap.id, ...data });
          return;
        }
        const prevCoins = getBandCoinBalance({ id: snap.id, ...data });
        balanceAfter = Math.max(0, prevCoins - op.coinsDeducted);
        const summaryLabel = op.items.map((i) => `${i.qty}x ${i.name}`).join(', ');
        const entry: BandActionHistoryEntry = {
          id: op.opId,
          timestamp: nowIso,
          bandDocId: op.bandDocId!,
          bandBookingId: String(data.bandBookingId || op.bookingId || op.bandDocId),
          bandSuffix: data.bandSuffix,
          uid: op.bandUid || String(data.uid || ''),
          bookingId: op.bookingId || String(data.bookingId || ''),
          slotIndex: Number(data.slotIndex || 1),
          slotLabel: String(data.slotLabel || 'Guest #1'),
          actionType: 'POINTS_PURCHASE',
          title: `Paid: ${summaryLabel}`,
          details: `${op.station} · Offline cashless synced`,
          pointsDelta: -op.coinsDeducted,
          balanceAfter,
          staffName: op.staffName,
        };
        tx.update(bandRef, {
          pointsBalance: balanceAfter,
          walletBalance: balanceAfter * NFC_COIN_VALUE_IDR,
          bandHistory: [entry, ...existingHistory].slice(0, 60),
          lastActionAt: nowIso,
          lastActionSummary: `Offline POS paid -${op.coinsDeducted} coins`,
          updatedAt: serverTimestamp(),
        });
      });

      await recordNfcLedgerEvent({
        id: `nfc_pos_${op.opId}`,
        bookingId: op.bookingId,
        bandCode: op.bandCode || op.bandUid,
        guestName: op.guestName,
        kind: 'purchase_revenue',
        amountIDR: op.totalIDR,
        description: `Offline POS Cashless (${op.items.map((i) => `${i.qty}x ${i.name}`).join(', ')})`,
      });
    } else {
      const account =
        op.paymentMethod === 'Cash'
          ? 'Cash on Hand / Counter Desk'
          : 'Card / EDC / QRIS Settlement';
      await setDoc(
        doc(db, 'accounting_transactions', `pos_tx_${op.opId}`),
        {
          date: dateKey,
          account,
          category: 'POS Walk-In Sale (Offline Synced)',
          description: `${op.guestName}: ${op.items.map((i) => `${i.qty}x ${i.name}`).join(', ')}`,
          reference: op.opId.slice(-8).toUpperCase(),
          bookingId: op.bookingId || null,
          amountIDR: op.totalIDR,
          type: 'incoming',
          status: 'reconciled',
          sourceModule: 'POS',
          createdAt: serverTimestamp(),
        },
        { merge: true }
      );
    }

    await setDoc(
      doc(db, 'pos_orders', op.opId),
      {
        orderNumber: op.opId.slice(-8).toUpperCase(),
        bookingId: op.bookingId || null,
        guestName: op.guestName,
        items: op.items,
        subtotalIDR: op.subtotalIDR,
        taxIDR: op.taxIDR,
        totalIDR: op.totalIDR,
        cogsIDR: op.cogsIDR,
        paymentMethod: op.paymentMethod,
        rfidUid: op.bandUid || null,
        status: 'paid',
        syncedFromOffline: true,
        cashierName: op.staffName,
        createdAt: serverTimestamp(),
      },
      { merge: true }
    );

    // Deduct stock / seat capacity for physical items or booked activities
    await deductInventoryForBooking({
      id: op.opId,
      date: dateKey,
      bookedItems: op.items.map((item) => ({
        id: item.id,
        itemId: item.sourceId,
        category:
          item.sourceCollection === 'tours'
            ? 'tour'
            : item.sourceCollection === 'activities'
            ? 'activity'
            : item.sourceCollection === 'meals'
            ? 'meal'
            : item.sourceCollection === 'rentals'
            ? 'rental'
            : 'merchandise',
        title: item.name,
        quantity: item.qty,
        unitPrice: item.priceIDR,
        subtotal: item.priceIDR * item.qty,
        cogsIDR: item.cogsIDR,
        sourceCollection: item.sourceCollection,
      })),
    } as Partial<Booking> & { id: string }).catch(() => {});

    await addDoc(collection(db, 'rfid_logs'), {
      uid: op.bandUid || 'POS-OFFLINE',
      bookingId: op.bookingId || null,
      guestName: op.guestName,
      checkpoint: op.station,
      actionType: 'POS_PURCHASE',
      amountDelta: op.paymentMethod === 'RFID Band' ? -op.totalIDR : op.totalIDR,
      balanceAfter: balanceAfter * NFC_COIN_VALUE_IDR,
      result: 'APPROVED',
      staffName: op.staffName,
      remarks: 'Synced from offline POS queue',
      timestamp: nowIso,
      createdAt: serverTimestamp(),
    }).catch(() => {});
    return;
  }

  if (op.type === 'OFFLINE_POINTS_CUT') {
    const bandRef = doc(db, 'rfid_wristbands', op.bandDocId);
    const amountIDR = op.pointsDeducted * NFC_COIN_VALUE_IDR;
    let balanceAfter = 0;

    await runTransaction(db, async (tx) => {
      const snap = await tx.get(bandRef);
      if (!snap.exists()) throw new Error(`Wristband ${op.bandDocId} not found`);
      const data = snap.data() as any;
      const existingHistory: BandActionHistoryEntry[] = Array.isArray(data.bandHistory)
        ? data.bandHistory
        : [];
      if (existingHistory.some((h) => h.id === op.opId)) {
        balanceAfter = getBandCoinBalance({ id: snap.id, ...data });
        return;
      }

      const prevCoins = getBandCoinBalance({ id: snap.id, ...data });
      balanceAfter = Math.max(0, prevCoins - op.pointsDeducted);
      const entry: BandActionHistoryEntry = {
        id: op.opId,
        timestamp: nowIso,
        bandDocId: op.bandDocId,
        bandBookingId: String(data.bandBookingId || op.bookingId || op.bandDocId),
        bandSuffix: data.bandSuffix,
        uid: op.bandUid,
        bookingId: op.bookingId || String(data.bookingId || ''),
        slotIndex: Number(data.slotIndex || 1),
        slotLabel: String(data.slotLabel || 'Guest #1'),
        actionType: 'POINTS_PURCHASE',
        title: `Redeemed: ${op.rewardName} (-${op.pointsDeducted} pts)`,
        details: `${op.station} · Synced from offline queue`,
        pointsDelta: -op.pointsDeducted,
        balanceAfter,
        staffName: op.staffName,
      };

      tx.update(bandRef, {
        pointsBalance: balanceAfter,
        walletBalance: balanceAfter * NFC_COIN_VALUE_IDR,
        bandHistory: [entry, ...existingHistory].slice(0, 60),
        lastActionAt: nowIso,
        lastActionSummary: `Cut -${op.pointsDeducted} pts (${op.rewardName})`,
        updatedAt: serverTimestamp(),
      });
    });

    await setDoc(
      doc(db, 'nfc_transactions', op.opId),
      {
        dateTime: nowIso,
        dateKey,
        monthKey,
        category: 'PURCHASE',
        nfcCardId: op.bandUid,
        bookingId: op.bookingId || null,
        merchant: op.station,
        points: -op.pointsDeducted,
        pointsAfter: balanceAfter,
        amountIDR,
        status: 'SUCCESSFUL',
        remarks: `Offline point redeem synced: ${op.rewardName}`,
        staffName: op.staffName,
        createdAt: serverTimestamp(),
      },
      { merge: true }
    );

    await recordNfcLedgerEvent({
      id: `nfc_cut_${op.opId}`,
      bookingId: op.bookingId,
      bandCode: op.bandCode || op.bandUid,
      guestName: op.guestName,
      kind: 'purchase_revenue',
      amountIDR,
      description: `Points Redeem (${op.rewardName} · -${op.pointsDeducted} pts)`,
    });
    return;
  }

  if (op.type === 'OFFLINE_ADDON') {
    const bandRef = doc(db, 'rfid_wristbands', op.bandDocId);
    const amountIDR = op.pointsCost * NFC_COIN_VALUE_IDR;
    let balanceAfter = 0;

    await runTransaction(db, async (tx) => {
      const snap = await tx.get(bandRef);
      if (!snap.exists()) throw new Error(`Wristband ${op.bandDocId} not found`);
      const data = snap.data() as any;
      const existingHistory: BandActionHistoryEntry[] = Array.isArray(data.bandHistory)
        ? data.bandHistory
        : [];
      if (existingHistory.some((h) => h.id === op.opId)) {
        balanceAfter = getBandCoinBalance({ id: snap.id, ...data });
        return;
      }

      const prevCoins = getBandCoinBalance({ id: snap.id, ...data });
      const deduct = op.payWithCoins && op.pointsCost > 0 ? op.pointsCost : 0;
      balanceAfter = Math.max(0, prevCoins - deduct);
      const entitlements = Array.isArray(data.entitlements) ? [...data.entitlements] : [];
      if (!entitlements.some((e: any) => e.id === op.addOnId)) {
        entitlements.push({
          id: op.addOnId,
          name: op.addOnName,
          category: op.addOnCategory,
          quantity: 1,
          active: true,
          status: 'active',
        });
      }

      const entry: BandActionHistoryEntry = {
        id: op.opId,
        timestamp: nowIso,
        bandDocId: op.bandDocId,
        bandBookingId: String(data.bandBookingId || op.bookingId || op.bandDocId),
        bandSuffix: data.bandSuffix,
        uid: op.bandUid,
        bookingId: op.bookingId || String(data.bookingId || ''),
        slotIndex: Number(data.slotIndex || 1),
        slotLabel: String(data.slotLabel || 'Guest #1'),
        actionType: 'PRODUCT_ADDED',
        title: `Add-On Added: ${op.addOnName}`,
        details:
          deduct > 0
            ? `${op.station} · Paid -${deduct} coins (offline synced)`
            : `${op.station} · Recorded on NFC band (offline synced)`,
        pointsDelta: -deduct,
        balanceAfter,
        staffName: op.staffName,
      };

      tx.update(bandRef, {
        pointsBalance: balanceAfter,
        walletBalance: balanceAfter * NFC_COIN_VALUE_IDR,
        entitlements,
        bandHistory: [entry, ...existingHistory].slice(0, 60),
        lastActionAt: nowIso,
        lastActionSummary: `Add-On: ${op.addOnName}`,
        updatedAt: serverTimestamp(),
      });
    });

    if (op.payWithCoins && op.pointsCost > 0) {
      await recordNfcLedgerEvent({
        id: `nfc_addon_${op.opId}`,
        bookingId: op.bookingId,
        bandCode: op.bandCode || op.bandUid,
        guestName: op.guestName,
        kind: 'purchase_revenue',
        amountIDR,
        description: `Field Add-On Paid with Band (${op.addOnName} · -${op.pointsCost} coins)`,
      });
    }
  }
}

export function useOfflineOpsSync(bookings?: Booking[]) {
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [queue, setQueue] = useState<OfflineOperation[]>(() => loadOfflineQueue());
  const [isSyncing, setIsSyncing] = useState(false);
  const [lastSyncResult, setLastSyncResult] = useState<{
    synced: number;
    failed: number;
    at: string;
  } | null>(null);

  const syncNow = useCallback(async () => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return { synced: 0, failed: 0, remaining: loadOfflineQueue().length };
    }
    setIsSyncing(true);
    try {
      const res = await flushOfflineOpsQueue(bookings);
      setQueue(loadOfflineQueue());
      if (res.synced > 0 || res.failed > 0) {
        setLastSyncResult({
          synced: res.synced,
          failed: res.failed,
          at: new Date().toISOString(),
        });
      }
      return res;
    } finally {
      setIsSyncing(false);
    }
  }, [bookings]);

  useEffect(() => {
    const refreshQueue = () => setQueue(loadOfflineQueue());
    const handleOnline = () => {
      setIsOnline(true);
      syncNow();
    };
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    window.addEventListener(OFFLINE_EVENT, refreshQueue);
    window.addEventListener('storage', refreshQueue);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener(OFFLINE_EVENT, refreshQueue);
      window.removeEventListener('storage', refreshQueue);
    };
  }, [syncNow]);

  return {
    isOnline,
    queue,
    pendingCount: queue.length,
    isSyncing,
    lastSyncResult,
    syncNow,
  };
}
