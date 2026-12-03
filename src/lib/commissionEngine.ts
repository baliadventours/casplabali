import { useEffect, useState } from 'react';
import { doc, onSnapshot, serverTimestamp, setDoc } from 'firebase/firestore';
import { db } from './firebase';
import { AgentProfile, BookedLineItem, Booking, CommissionTier, CommissionType } from '../types';
import {
  buildGuestWristbandSlots,
  GuestWristbandSlot,
  StoredWristbandDoc,
} from '../components/Admin/nfcHubHelpers';
import { toIDR } from '../components/Admin/Accounting/accountingTypes';

export type BandRecognitionStatus =
  | 'redeemed'
  | 'no_show_matured'
  | 'no_show_pending'
  | 'pending';

export interface BandRecognitionEvaluation {
  status: BandRecognitionStatus;
  recognitionStatus: BandRecognitionStatus;
  /** True ONLY when band is redeemed OR is a No-Show where >= 1 full day has elapsed */
  isRecognized: boolean;
  isRedeemed: boolean;
  isNoShow: boolean;
  isNoShowMatured: boolean;
  isNoShowPending: boolean;
  commissionStatus: 'pending' | 'earned';
  tripDate: string;
  unlockDate: string;
  effectiveRecognitionDate: string;
  daysSinceTrip: number;
  badgeLabel: string;
}

function parseYmdToUtcMs(dateStr?: string): number | null {
  const clean = String(dateStr || '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return null;
  const [y, m, d] = clean.split('-').map(Number);
  if (!y || !m || !d) return null;
  return Date.UTC(y, m - 1, d);
}

function formatUtcMsToYmd(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Core Business Rule:
 * - Revenue and Agent Commission remain "pending" until the guest's NFC wristband is redeemed
 *   OR the booking/band is a No-Show.
 * - If No-Show (either explicitly marked `status === 'no_show'` or unredeemed after the scheduled trip date),
 *   commission and revenue are calculated AFTER ONE DAY (i.e., `today >= tripDate + 1 day`).
 */
export function evaluateBandRecognition(
  booking: Partial<Booking> & { id: string },
  slot: {
    written?: boolean;
    redeemed?: boolean;
    hasAnyRedemption?: boolean;
    bandBookingId?: string;
    slotIndex?: number;
    bandDoc?: any;
  },
  now: Date = new Date()
): BandRecognitionEvaluation {
  const todayUtcMs = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const todayStr = formatUtcMsToYmd(todayUtcMs);
  const rawTripDate = String(booking.date || '').trim().slice(0, 10);
  const tripUtcMs = parseYmdToUtcMs(rawTripDate) ?? todayUtcMs;
  const tripDate = formatUtcMsToYmd(tripUtcMs);
  const unlockUtcMs = tripUtcMs + 86400000; // +1 calendar day after trip date
  const unlockDate = formatUtcMsToYmd(unlockUtcMs);
  const daysSinceTrip = Math.floor((todayUtcMs - tripUtcMs) / 86400000);

  const bandId = slot.bandBookingId || `${booking.id}-B${slot.slotIndex || 1}`;
  const isBandInRedeemedList =
    Array.isArray(booking.redeemedBands) && booking.redeemedBands.includes(bandId);
  const bandDocRedeemed = Boolean(
    slot.bandDoc &&
      (slot.bandDoc.redeemed === true ||
        (Array.isArray(slot.bandDoc.entitlements) &&
          slot.bandDoc.entitlements.some((ent: any) => ent.status === 'redeemed')))
  );
  const isBandRedeemed = Boolean(
    slot.hasAnyRedemption || slot.redeemed || isBandInRedeemedList || bandDocRedeemed
  );

  if (isBandRedeemed) {
    const redeemedDate =
      (booking.redeemedAt && String(booking.redeemedAt).slice(0, 10)) || tripDate || todayStr;
    return {
      status: 'redeemed',
      recognitionStatus: 'redeemed',
      isRecognized: true,
      isRedeemed: true,
      isNoShow: false,
      isNoShowMatured: false,
      isNoShowPending: false,
      commissionStatus: 'earned',
      tripDate,
      unlockDate,
      effectiveRecognitionDate: redeemedDate,
      daysSinceTrip,
      badgeLabel: 'Redeemed',
    };
  }

  // Also check if admin explicitly marked `status === 'no_show'` with a `noShowAt` timestamp
  const explicitNoShow = booking.status === 'no_show';
  const noShowAtMs = booking.noShowAt ? parseYmdToUtcMs(booking.noShowAt) : null;
  const daysSinceNoShowMark =
    noShowAtMs !== null ? Math.floor((todayUtcMs - noShowAtMs) / 86400000) : -1;

  // A No-Show matures after 1 full day has passed since the scheduled trip date
  // (or 1 day after `noShowAt` if marked No-Show on a booking)
  const hasOneDayElapsed =
    daysSinceTrip >= 1 || (explicitNoShow && daysSinceNoShowMark >= 1);

  if (booking.status !== 'cancelled' && hasOneDayElapsed) {
    return {
      status: 'no_show_matured',
      recognitionStatus: 'no_show_matured',
      isRecognized: true,
      isRedeemed: false,
      isNoShow: true,
      isNoShowMatured: true,
      isNoShowPending: false,
      commissionStatus: 'earned',
      tripDate,
      unlockDate,
      effectiveRecognitionDate: unlockDate,
      daysSinceTrip,
      badgeLabel: 'No-Show (+1d)',
    };
  }

  if (explicitNoShow) {
    return {
      status: 'no_show_pending',
      recognitionStatus: 'no_show_pending',
      isRecognized: false,
      isRedeemed: false,
      isNoShow: true,
      isNoShowMatured: false,
      isNoShowPending: true,
      commissionStatus: 'pending',
      tripDate,
      unlockDate,
      effectiveRecognitionDate: unlockDate,
      daysSinceTrip,
      badgeLabel: `No-Show (Calc +1d: ${unlockDate})`,
    };
  }

  return {
    status: 'pending',
    recognitionStatus: 'pending',
    isRecognized: false,
    isRedeemed: false,
    isNoShow: false,
    isNoShowMatured: false,
    isNoShowPending: false,
    commissionStatus: 'pending',
    tripDate,
    unlockDate,
    effectiveRecognitionDate: tripDate,
    daysSinceTrip,
    badgeLabel: 'Pending',
  };
}

export function evaluateBookingCommissionAndRevenueState(
  booking: Booking,
  wristbands?: StoredWristbandDoc[],
  now: Date = new Date()
) {
  const slots = buildGuestWristbandSlots(booking, wristbands);
  const evaluations = slots.map((slot) => ({
    slot,
    recognition: evaluateBandRecognition(booking, slot, now),
  }));

  const totalSlots = Math.max(1, evaluations.length);
  const redeemedCount = evaluations.filter((e) => e.recognition.isRedeemed).length;
  const noShowMaturedCount = evaluations.filter((e) => e.recognition.isNoShowMatured).length;
  const noShowPendingCount = evaluations.filter((e) => e.recognition.isNoShowPending).length;
  const recognizedCount = redeemedCount + noShowMaturedCount;
  const pendingCount = Math.max(0, totalSlots - recognizedCount);
  const allRecognized = recognizedCount >= totalSlots;
  const anyRecognized = recognizedCount > 0;

  const isAlreadyPaidOut =
    (booking as any).agentPayoutStatus === 'paid' || booking.payoutStatus === 'paid';

  const commissionStatus: 'pending' | 'earned' | 'paid' = isAlreadyPaidOut
    ? 'paid'
    : anyRecognized
    ? 'earned'
    : 'pending';

  const unlockDate = evaluations[0]?.recognition.unlockDate || booking.date || '';

  let statusLabel = 'Pending (Until Band Redeemed / No-Show +1d)';
  if (isAlreadyPaidOut) {
    statusLabel = 'Commission Paid';
  } else if (redeemedCount > 0 && redeemedCount >= totalSlots) {
    statusLabel = 'Calculated (Band Redeemed)';
  } else if (noShowMaturedCount > 0 && recognizedCount >= totalSlots) {
    statusLabel = 'Calculated (No-Show +1 Day)';
  } else if (recognizedCount > 0) {
    statusLabel = `Partial (${recognizedCount}/${totalSlots} Calculated)`;
  } else if (noShowPendingCount > 0 || booking.status === 'no_show') {
    statusLabel = `No-Show Pending (Calculates +1d on ${unlockDate})`;
  }

  return {
    slots: evaluations,
    totalSlots,
    redeemedCount,
    redeemedBandsCount: redeemedCount,
    noShowMaturedCount,
    noShowMaturedBandsCount: noShowMaturedCount,
    noShowPendingCount,
    noShowPendingBandsCount: noShowPendingCount,
    recognizedCount,
    recognizedBandsCount: recognizedCount,
    pendingCount,
    allRecognized,
    anyRecognized,
    commissionStatus,
    statusLabel,
    unlockDate,
  };
}

export const DEFAULT_COMMISSION_TIERS: CommissionTier[] = [
  {
    id: 'bronze',
    name: 'Bronze',
    minBookings: 0,
    minRevenueIDR: 0,
    percentageRate: 10,
    fixedPerProductIDR: 100000,
  },
  {
    id: 'silver',
    name: 'Silver',
    minBookings: 10,
    minRevenueIDR: 25000000,
    percentageRate: 15,
    fixedPerProductIDR: 150000,
  },
  {
    id: 'gold',
    name: 'Gold',
    minBookings: 25,
    minRevenueIDR: 75000000,
    percentageRate: 20,
    fixedPerProductIDR: 200000,
  },
  {
    id: 'platinum',
    name: 'Platinum',
    minBookings: 50,
    minRevenueIDR: 150000000,
    percentageRate: 25,
    fixedPerProductIDR: 250000,
  },
];

export const COMMISSION_TYPE_LABELS: Record<CommissionType, string> = {
  percentage: 'Percentage (%)',
  fixed_per_product: 'Fixed per Product',
  custom: 'Custom Commission',
  manual: 'Manual Entry',
};

const COMMISSION_TIERS_DOC = () => doc(db, 'settings', 'commission_tiers');

export function normalizeCommissionTiers(raw: any): CommissionTier[] {
  if (!Array.isArray(raw) || raw.length === 0) return DEFAULT_COMMISSION_TIERS;
  const cleaned: CommissionTier[] = raw
    .map((t, idx) => ({
      id: String(t?.id || `tier_${idx + 1}`).trim(),
      name: String(t?.name || `Tier ${idx + 1}`).trim(),
      minBookings: Math.max(0, Math.floor(Number(t?.minBookings ?? 0) || 0)),
      minRevenueIDR: Math.max(0, Math.round(Number(t?.minRevenueIDR ?? 0) || 0)),
      percentageRate: Math.max(0, Math.min(100, Number(t?.percentageRate ?? 10) || 0)),
      fixedPerProductIDR: Math.max(0, Math.round(Number(t?.fixedPerProductIDR ?? 0) || 0)),
    }))
    .filter((t) => t.name.length > 0);

  if (cleaned.length === 0) return DEFAULT_COMMISSION_TIERS;
  return cleaned.sort(
    (a, b) => a.minBookings - b.minBookings || a.minRevenueIDR - b.minRevenueIDR
  );
}

export function useCommissionTiers() {
  const [tiers, setTiers] = useState<CommissionTier[]>(DEFAULT_COMMISSION_TIERS);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const unsub = onSnapshot(
      COMMISSION_TIERS_DOC(),
      (snap) => {
        if (snap.exists() && Array.isArray(snap.data()?.tiers)) {
          setTiers(normalizeCommissionTiers(snap.data().tiers));
        } else {
          setTiers(DEFAULT_COMMISSION_TIERS);
        }
        setLoading(false);
      },
      () => {
        setTiers(DEFAULT_COMMISSION_TIERS);
        setLoading(false);
      }
    );
    return () => unsub();
  }, []);

  return { tiers, loading };
}

export async function saveCommissionTiers(tiers: CommissionTier[], updatedBy?: string): Promise<void> {
  const normalized = normalizeCommissionTiers(tiers);
  await setDoc(
    COMMISSION_TIERS_DOC(),
    {
      tiers: normalized,
      updatedBy: updatedBy || 'Admin',
      updatedAt: serverTimestamp(),
    },
    { merge: true }
  );
}

export interface AgentPerformanceStats {
  redeemedBookingsCount: number;
  totalBookingsCount: number;
  redeemedGrossIDR: number;
  totalGrossIDR: number;
}

export function computeAgentPerformance(
  agent: Pick<AgentProfile, 'id' | 'name'>,
  bookings: Booking[],
  wristbands?: StoredWristbandDoc[]
): AgentPerformanceStats {
  const agentId = (agent.id || '').trim();
  const agentNameLower = (agent.name || '').trim().toLowerCase();

  let redeemedBookingsCount = 0;
  let totalBookingsCount = 0;
  let redeemedGrossIDR = 0;
  let totalGrossIDR = 0;

  for (const b of bookings) {
    if (b.status === 'cancelled') continue;
    const matchesId = Boolean(agentId && b.agentId && b.agentId === agentId);
    const matchesName = Boolean(
      agentNameLower && b.agentName && b.agentName.trim().toLowerCase() === agentNameLower
    );
    if (!matchesId && !matchesName) continue;

    totalBookingsCount += 1;
    const grossIDR = toIDR(Number(b.totalAmount || 0));
    totalGrossIDR += grossIDR;

    const slots = buildGuestWristbandSlots(b, wristbands);
    const recognizedSlots = slots.filter((s) => evaluateBandRecognition(b, s).isRecognized);
    if (recognizedSlots.length > 0) {
      redeemedBookingsCount += 1;
      const ratio = slots.length > 0 ? Math.min(1, recognizedSlots.length / slots.length) : 1;
      redeemedGrossIDR += Math.round(grossIDR * ratio);
    }
  }

  return {
    redeemedBookingsCount,
    totalBookingsCount,
    redeemedGrossIDR,
    totalGrossIDR,
  };
}

export function resolveAgentTier(
  agent: Partial<AgentProfile> | null | undefined,
  performance: AgentPerformanceStats,
  tiers: CommissionTier[] = DEFAULT_COMMISSION_TIERS
): CommissionTier {
  const sorted = normalizeCommissionTiers(tiers);

  if (agent?.tierMode === 'manual' && agent?.tierId) {
    const manualMatch = sorted.find(
      (t) => t.id === agent.tierId || t.name.toLowerCase() === (agent.tierName || '').toLowerCase()
    );
    if (manualMatch) return manualMatch;
  }

  let active = sorted[0];
  for (const tier of sorted) {
    const meetsBookings = performance.redeemedBookingsCount >= tier.minBookings;
    const meetsRevenue =
      tier.minRevenueIDR > 0 && performance.redeemedGrossIDR >= tier.minRevenueIDR;
    if (meetsBookings || meetsRevenue) {
      active = tier;
    }
  }
  return active;
}

export function getNextAgentTier(
  activeTier: CommissionTier,
  tiers: CommissionTier[] = DEFAULT_COMMISSION_TIERS
): CommissionTier | null {
  const sorted = normalizeCommissionTiers(tiers);
  const idx = sorted.findIndex((t) => t.id === activeTier.id);
  if (idx < 0 || idx >= sorted.length - 1) return null;
  return sorted[idx + 1];
}

export function countBookedProductUnits(
  items?: Array<Partial<BookedLineItem> & { qty?: number; quantity?: number }>,
  fallbackCount = 1
): number {
  if (!Array.isArray(items) || items.length === 0) return Math.max(1, fallbackCount);
  const sum = items.reduce(
    (acc, item) => acc + Math.max(1, Number(item.quantity ?? item.qty ?? 1) || 1),
    0
  );
  return Math.max(1, sum);
}

export interface CommissionCalculationInput {
  commissionType: CommissionType;
  grossAmount: number;
  productUnitsCount: number;
  percentageRate?: number;
  fixedPerProductAmount?: number;
  customCommissionAmount?: number;
  manualCommissionAmount?: number;
}

export interface CommissionCalculationResult {
  commissionType: CommissionType;
  commissionAmount: number;
  commissionPercent: number;
  netAmount: number;
  productUnitsCount: number;
  fixedPerProductAmount: number;
}

export function calculateCommissionBreakdown(
  input: CommissionCalculationInput
): CommissionCalculationResult {
  const gross = Math.max(0, Number(input.grossAmount || 0));
  const units = Math.max(1, Math.floor(Number(input.productUnitsCount || 1) || 1));
  const type: CommissionType = input.commissionType || 'percentage';

  let commissionAmount = 0;
  let commissionPercent = 0;
  let fixedPerProductAmount = 0;

  if (type === 'percentage') {
    const pct = Math.max(0, Math.min(100, Number(input.percentageRate || 0)));
    commissionPercent = pct;
    commissionAmount = Number(((gross * pct) / 100).toFixed(2));
  } else if (type === 'fixed_per_product') {
    fixedPerProductAmount = Math.max(0, Number(input.fixedPerProductAmount || 0));
    commissionAmount = Math.min(gross, Number((fixedPerProductAmount * units).toFixed(2)));
    commissionPercent = gross > 0 ? Number(((commissionAmount / gross) * 100).toFixed(2)) : 0;
  } else if (type === 'custom') {
    commissionAmount = Math.min(gross, Math.max(0, Number(input.customCommissionAmount || 0)));
    commissionPercent = gross > 0 ? Number(((commissionAmount / gross) * 100).toFixed(2)) : 0;
  } else {
    // manual
    commissionAmount = Math.min(gross, Math.max(0, Number(input.manualCommissionAmount || 0)));
    commissionPercent = gross > 0 ? Number(((commissionAmount / gross) * 100).toFixed(2)) : 0;
  }

  const netAmount = Math.max(0, Number((gross - commissionAmount).toFixed(2)));

  return {
    commissionType: type,
    commissionAmount,
    commissionPercent,
    netAmount,
    productUnitsCount: units,
    fixedPerProductAmount,
  };
}

// ============================================================================
// LOCKED GUEST REFERRAL RESOLVER
// Ensures any guest originally referred by an agent ALWAYS retains that agent
// on subsequent/on-location extra bookings and cannot be reassigned or stripped.
// ============================================================================

export interface LockedGuestReferral {
  agentId: string;
  agentName: string;
  agentAgencyName?: string;
  originalBookingId?: string;
  customerId?: string;
  matchedBy: 'booking' | 'rfid' | 'customerId' | 'email' | 'phone' | 'name';
}

const GENERIC_GUEST_NAMES = new Set([
  '',
  'walk-in guest',
  'walk in guest',
  'walk-in',
  'guest',
  'guest traveler',
  'customer',
  'anonymous',
  'n/a',
]);

const normalizePhoneDigits = (raw?: string): string =>
  String(raw || '').replace(/[^0-9]/g, '');

const normalizeEmail = (raw?: string): string =>
  String(raw || '').trim().toLowerCase();

const normalizeName = (raw?: string): string =>
  String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');

export function isAgentReferredBooking(b?: Partial<Booking> | null): boolean {
  if (!b) return false;
  if (b.status === 'cancelled') return false;
  const agentName = String(b.agentName || '').trim();
  const agentId = String(b.agentId || '').trim();
  if (!agentId && !agentName) return false;
  // Exclude OTA channels (Viator, Klook, GYG, Airbnb) that populate agentName without an agentId
  if (!agentId && /^ota\s*-/i.test(agentName)) return false;
  if (/^(walk-in|direct|pos\b)/i.test(agentName) && !agentId) return false;
  return true;
}

export function resolveLockedGuestReferral(
  lookup: {
    bookingId?: string;
    rfidUid?: string;
    customerId?: string;
    email?: string;
    phone?: string;
    fullName?: string;
  },
  bookings: Booking[],
  crmContacts: any[] = [],
  wristbands: StoredWristbandDoc[] = []
): LockedGuestReferral | null {
  const cleanBookingId = String(lookup.bookingId || '').trim();
  const cleanRfidUid = String(lookup.rfidUid || '').trim().toUpperCase();
  const cleanCustomerId = String(lookup.customerId || '').trim();
  const cleanEmail = normalizeEmail(lookup.email);
  const cleanPhone = normalizePhoneDigits(lookup.phone);
  const cleanName = normalizeName(lookup.fullName);

  // Sort bookings oldest-first so the ORIGINAL referring agent always wins
  const chronologicalAgentBookings = [...bookings]
    .filter((b) => isAgentReferredBooking(b))
    .sort((a, b) => {
      const aTime =
        (a.createdAt as any)?.seconds ||
        (a.date ? new Date(a.date).getTime() / 1000 : Number.MAX_SAFE_INTEGER);
      const bTime =
        (b.createdAt as any)?.seconds ||
        (b.date ? new Date(b.date).getTime() / 1000 : Number.MAX_SAFE_INTEGER);
      return aTime - bTime;
    });

  // 1. Direct bookingId lookup
  if (cleanBookingId) {
    const directBooking = chronologicalAgentBookings.find((b) => b.id === cleanBookingId);
    if (directBooking) {
      return {
        agentId: directBooking.agentId || '',
        agentName: directBooking.agentName || 'Travel Agent',
        agentAgencyName: directBooking.agentAgencyName || '',
        originalBookingId: directBooking.id,
        customerId: directBooking.customerId,
        matchedBy: 'booking',
      };
    }
  }

  // 2. Active RFID wristband lookup -> trace back to its booking
  if (cleanRfidUid && wristbands.length > 0) {
    const band = wristbands.find(
      (w) =>
        w.id === cleanRfidUid ||
        String(w.uid || '').toUpperCase() === cleanRfidUid ||
        String(w.bandCode || '').toUpperCase() === cleanRfidUid ||
        String(w.bandBookingId || '').toUpperCase() === cleanRfidUid
    );
    if (band?.bookingId) {
      const bandBooking = chronologicalAgentBookings.find((b) => b.id === band.bookingId);
      if (bandBooking) {
        return {
          agentId: bandBooking.agentId || '',
          agentName: bandBooking.agentName || 'Travel Agent',
          agentAgencyName: bandBooking.agentAgencyName || '',
          originalBookingId: bandBooking.id,
          customerId: bandBooking.customerId || band.customerId,
          matchedBy: 'rfid',
        };
      }
    }
  }

  // 3. Match by customerId in historical bookings
  if (cleanCustomerId) {
    const byCustBooking = chronologicalAgentBookings.find(
      (b) => b.customerId && b.customerId === cleanCustomerId
    );
    if (byCustBooking) {
      return {
        agentId: byCustBooking.agentId || '',
        agentName: byCustBooking.agentName || 'Travel Agent',
        agentAgencyName: byCustBooking.agentAgencyName || '',
        originalBookingId: byCustBooking.id,
        customerId: byCustBooking.customerId,
        matchedBy: 'customerId',
      };
    }

    const crmMatch = crmContacts.find(
      (c) =>
        (c.customerId === cleanCustomerId || c.id === cleanCustomerId) &&
        (c.lockedAgentId || c.lockedAgentName || c.agentId || c.agentName)
    );
    if (crmMatch) {
      const agName = String(crmMatch.lockedAgentName || crmMatch.agentName || '').trim();
      const agId = String(crmMatch.lockedAgentId || crmMatch.agentId || '').trim();
      if ((agId || agName) && !/^ota\s*-/i.test(agName)) {
        return {
          agentId: agId,
          agentName: agName || 'Travel Agent',
          agentAgencyName: crmMatch.agentAgencyName || '',
          customerId: crmMatch.customerId || crmMatch.id,
          matchedBy: 'customerId',
        };
      }
    }
  }

  // 4. Match by Email
  if (cleanEmail && cleanEmail.includes('@') && !cleanEmail.includes('walkin')) {
    const byEmail = chronologicalAgentBookings.find(
      (b) => normalizeEmail(b.customerData?.email) === cleanEmail
    );
    if (byEmail) {
      return {
        agentId: byEmail.agentId || '',
        agentName: byEmail.agentName || 'Travel Agent',
        agentAgencyName: byEmail.agentAgencyName || '',
        originalBookingId: byEmail.id,
        customerId: byEmail.customerId,
        matchedBy: 'email',
      };
    }

    const crmEmail = crmContacts.find(
      (c) =>
        normalizeEmail(c.email) === cleanEmail &&
        (c.lockedAgentId || c.lockedAgentName || c.agentId || c.agentName)
    );
    if (crmEmail) {
      const agName = String(crmEmail.lockedAgentName || crmEmail.agentName || '').trim();
      const agId = String(crmEmail.lockedAgentId || crmEmail.agentId || '').trim();
      if ((agId || agName) && !/^ota\s*-/i.test(agName)) {
        return {
          agentId: agId,
          agentName: agName || 'Travel Agent',
          agentAgencyName: crmEmail.agentAgencyName || '',
          customerId: crmEmail.customerId || crmEmail.id,
          matchedBy: 'email',
        };
      }
    }
  }

  // 5. Match by Phone (minimum 7 digits)
  if (cleanPhone.length >= 7) {
    const byPhone = chronologicalAgentBookings.find((b) => {
      const bp = normalizePhoneDigits(b.customerData?.phone);
      return bp.length >= 7 && (bp === cleanPhone || bp.endsWith(cleanPhone.slice(-8)));
    });
    if (byPhone) {
      return {
        agentId: byPhone.agentId || '',
        agentName: byPhone.agentName || 'Travel Agent',
        agentAgencyName: byPhone.agentAgencyName || '',
        originalBookingId: byPhone.id,
        customerId: byPhone.customerId,
        matchedBy: 'phone',
      };
    }
  }

  // 6. Exact full name match (skip generic names like "Walk-In Guest")
  if (cleanName.length >= 3 && !GENERIC_GUEST_NAMES.has(cleanName)) {
    const byName = chronologicalAgentBookings.find(
      (b) => normalizeName(b.customerData?.fullName) === cleanName
    );
    if (byName) {
      return {
        agentId: byName.agentId || '',
        agentName: byName.agentName || 'Travel Agent',
        agentAgencyName: byName.agentAgencyName || '',
        originalBookingId: byName.id,
        customerId: byName.customerId,
        matchedBy: 'name',
      };
    }

    const crmName = crmContacts.find(
      (c) =>
        normalizeName(c.fullName || c.guestName || c.name) === cleanName &&
        (c.lockedAgentId || c.lockedAgentName || c.agentId || c.agentName)
    );
    if (crmName) {
      const agName = String(crmName.lockedAgentName || crmName.agentName || '').trim();
      const agId = String(crmName.lockedAgentId || crmName.agentId || '').trim();
      if ((agId || agName) && !/^ota\s*-/i.test(agName)) {
        return {
          agentId: agId,
          agentName: agName || 'Travel Agent',
          agentAgencyName: crmName.agentAgencyName || '',
          customerId: crmName.customerId || crmName.id,
          matchedBy: 'name',
        };
      }
    }
  }

  return null;
}
