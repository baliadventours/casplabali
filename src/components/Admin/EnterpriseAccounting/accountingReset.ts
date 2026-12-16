import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import { db } from '../../../lib/firebase';
import { logSystemEvent } from '../../../lib/systemLogger';
import { Booking, UserProfile } from '../../../types';
import { StoredWristbandDoc } from '../nfcHubHelpers';

export const ACCOUNTING_RESET_COLLECTIONS = [
  'accounting_coa',
  'accounting_journals',
  'accounting_vouchers',
  'accounting_docs',
  'accounting_budgets',
  'accounting_inventory_items',
  'accounting_inventory_moves',
  'accounting_tax_records',
  'accounting_entries',
  'accounting_bills',
  'accounting_transactions',
  'accounting_accounts',
  'accounting_items',
  'budgets',
  'fixed_assets',
  'payouts',
] as const;

const MAX_BATCH_OPS = 400;

export function parseTimestampToMs(val: unknown): number | null {
  if (!val) return null;
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string') {
    const ms = Date.parse(val);
    return Number.isFinite(ms) ? ms : null;
  }
  if (val instanceof Date) {
    const ms = val.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof val === 'object') {
    const obj = val as Record<string, any>;
    if (typeof obj.toMillis === 'function') {
      const ms = obj.toMillis();
      return Number.isFinite(ms) ? ms : null;
    }
    if (typeof obj.seconds === 'number') {
      return obj.seconds * 1000 + Math.round(Number(obj.nanoseconds || 0) / 1e6);
    }
  }
  return null;
}

/**
 * Returns true if a booking pre-dates the most recent accounting reset timestamp,
 * so historical unjournaled bookings do not re-inflate Revenue / Bank / AR back from 0.
 */
export function isBookingBeforeLedgerReset(
  booking: Booking,
  ledgerResetAt?: string | null
): boolean {
  if (!ledgerResetAt) return false;
  const resetMs = Date.parse(ledgerResetAt);
  if (!Number.isFinite(resetMs)) return false;

  const createdMs = parseTimestampToMs((booking as any).createdAt);
  if (createdMs !== null) {
    return createdMs <= resetMs;
  }

  const bookingDateStr = String(booking.date || '').slice(0, 10);
  const resetDateStr = ledgerResetAt.slice(0, 10);
  if (bookingDateStr && resetDateStr) {
    return bookingDateStr <= resetDateStr;
  }
  return false;
}

/**
 * Returns true if a wristband's last recorded balance activity pre-dates the accounting reset.
 */
export function isWristbandBeforeLedgerReset(
  band: StoredWristbandDoc,
  ledgerResetAt?: string | null
): boolean {
  if (!ledgerResetAt) return false;
  const resetMs = Date.parse(ledgerResetAt);
  if (!Number.isFinite(resetMs)) return false;

  const actionMs =
    parseTimestampToMs(band.lastActionAt) ??
    parseTimestampToMs(band.updatedAt) ??
    parseTimestampToMs(band.issuedAt);
  if (actionMs !== null) {
    return actionMs <= resetMs;
  }

  const dateStr = String(band.bookingDate || '').slice(0, 10);
  const resetDateStr = ledgerResetAt.slice(0, 10);
  if (dateStr && resetDateStr) {
    return dateStr <= resetDateStr;
  }
  return false;
}

export interface AccountingResetResult {
  totalDeleted: number;
  totalVoidedErp: number;
  totalFailed: number;
  resetTimestamp: string;
}

/**
 * Wipes all persisted accounting documents, journals, trade docs, vouchers, budgets,
 * inventory valuations, tax filings, fixed assets, and payouts back to 0, voids any
 * active Departmental ERP journals, and stamps `ledgerResetAt` on `accounting_settings/primary`.
 */
export async function executeAccountingResetToZero(
  actorProfile?: UserProfile | null
): Promise<AccountingResetResult> {
  let totalDeleted = 0;
  let totalVoidedErp = 0;
  let totalFailed = 0;

  for (const colId of ACCOUNTING_RESET_COLLECTIONS) {
    try {
      const snap = await getDocs(collection(db, colId));
      const refs = snap.docs.map((d) => d.ref);
      for (let i = 0; i < refs.length; i += MAX_BATCH_OPS) {
        const chunk = refs.slice(i, i + MAX_BATCH_OPS);
        try {
          const batch = writeBatch(db);
          chunk.forEach((ref) => batch.delete(ref));
          await batch.commit();
          totalDeleted += chunk.length;
        } catch {
          for (const ref of chunk) {
            try {
              await deleteDoc(ref);
              totalDeleted++;
            } catch {
              totalFailed++;
            }
          }
        }
      }
    } catch {
      totalFailed++;
    }
  }

  // Departmental ERP journals (`erp_journals`) forbid delete in Firestore rules; void active ones instead.
  try {
    const erpSnap = await getDocs(collection(db, 'erp_journals'));
    for (const d of erpSnap.docs) {
      const data = d.data() as Record<string, any>;
      if (data.status === 'POSTED') {
        try {
          await updateDoc(d.ref, {
            status: 'VOID',
            reversedByJournalId: 'ACCOUNTING_RESET_TO_ZERO',
          });
          totalVoidedErp++;
        } catch {
          totalFailed++;
        }
      }
    }
  } catch {
    totalFailed++;
  }

  const resetTimestamp = new Date().toISOString();
  await setDoc(
    doc(db, 'accounting_settings', 'primary'),
    {
      ledgerResetAt: resetTimestamp,
      lockedThroughPeriod: '',
      updatedAt: serverTimestamp(),
    },
    { merge: true }
  );

  await logSystemEvent({
    category: 'accounting',
    action: 'ACCOUNTING_RESET_TO_ZERO',
    targetCollection: 'accounting_journals',
    targetLabel: 'All Accounting Data Reset to Rp 0',
    details: `Deleted ${totalDeleted} accounting records, voided ${totalVoidedErp} ERP journals (${totalFailed} failed), cutoff ${resetTimestamp}.`,
    severity: 'critical',
    actorProfile: actorProfile || null,
  });

  return {
    totalDeleted,
    totalVoidedErp,
    totalFailed,
    resetTimestamp,
  };
}
