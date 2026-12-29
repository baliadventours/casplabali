import { useEffect, useMemo, useState } from 'react';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  where,
} from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { parsePhysicalBandId, physicalIdsMatch } from '../../lib/nfcEngine';
import { BookedLineItem, Booking, ProductInclusionItem } from '../../types';
import { getBaliTodayYmd } from '../../lib/pricingEngine';

export type BandWriteWindowStatus = 'today' | 'tomorrow' | 'past' | 'future_locked' | 'unknown';

export interface BandWriteEligibility {
  status: BandWriteWindowStatus;
  allowed: boolean;
  priority: number; // 0 = Today, 1 = Tomorrow, 2 = Past/Other, 3 = Future Locked
  label: string;
  writableFromYmd?: string;
  reason?: string;
}

export function addYmdDays(baseYmd: string, days: number): string {
  const clean = String(baseYmd || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return '';
  const [y, m, d] = clean.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

/**
 * Single source of truth for wristband writing priority & date lock (Bali WITA timezone):
 *   - Today              -> Priority 0 (allowed)
 *   - Tomorrow           -> Priority 1 (allowed)
 *   - Past / Earlier     -> Priority 2 (allowed for late check-ins / backfill)
 *   - Day after tomorrow+ -> Priority 3 (LOCKED — cannot be written today)
 */
export function getBandWriteEligibility(
  bookingDate?: string | null,
  todayOverrideYmd?: string
): BandWriteEligibility {
  const todayYmd = todayOverrideYmd || getBaliTodayYmd();
  const tomorrowYmd = addYmdDays(todayYmd, 1);
  const cleanDate = String(bookingDate || '').trim().slice(0, 10);

  if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) {
    return { status: 'unknown', allowed: true, priority: 2, label: '' };
  }
  if (cleanDate === todayYmd) {
    return { status: 'today', allowed: true, priority: 0, label: 'Today' };
  }
  if (cleanDate === tomorrowYmd) {
    return { status: 'tomorrow', allowed: true, priority: 1, label: 'Tomorrow' };
  }
  if (cleanDate > tomorrowYmd) {
    const writableFromYmd = addYmdDays(cleanDate, -1);
    return {
      status: 'future_locked',
      allowed: false,
      priority: 3,
      label: 'Locked',
      writableFromYmd,
      reason: `Only Today (${todayYmd}) and Tomorrow (${tomorrowYmd}) can be written today. Available from ${writableFromYmd}.`,
    };
  }
  return { status: 'past', allowed: true, priority: 2, label: 'Past' };
}

export interface BandActionHistoryEntry {
  id: string;
  timestamp: string;
  bandDocId: string;
  bandBookingId: string;
  bandSuffix?: string;
  uid: string;
  bookingId: string;
  slotIndex: number;
  slotLabel: string;
  actionType:
    | 'WRISTBAND_ENCODED'
    | 'POINTS_TOPUP'
    | 'POINTS_PURCHASE'
    | 'POINTS_WITHDRAWAL'
    | 'ACTIVITY_REDEEMED'
    | 'FASTBOAT_CHECKIN'
    | 'PRODUCT_ADDED'
    | 'BAND_RETURNED_CLEANED';
  title: string;
  details?: string;
  pointsDelta: number;
  balanceAfter: number;
  staffName?: string;
}

export const NFC_COIN_VALUE_IDR = 1000;

/**
 * Canonical coin balance reader across POS, Redeem Station, Reader, Writer, and Band Stock.
 * 1 Coin (Point) = Rp 1.000.
 */
export function getBandCoinBalance(
  wb?: Partial<StoredWristbandDoc> | Record<string, any> | null
): number {
  if (!wb) return 0;
  if (
    wb.pointsBalance !== undefined &&
    wb.pointsBalance !== null &&
    !Number.isNaN(Number(wb.pointsBalance))
  ) {
    return Math.max(0, Math.round(Number(wb.pointsBalance)));
  }
  if (
    wb.walletBalance !== undefined &&
    wb.walletBalance !== null &&
    Number(wb.walletBalance) > 0
  ) {
    return Math.max(0, Math.round(Number(wb.walletBalance) / NFC_COIN_VALUE_IDR));
  }
  if ((wb as Record<string, any>).coins !== undefined && Number((wb as Record<string, any>).coins) > 0) {
    return Math.max(0, Math.round(Number((wb as Record<string, any>).coins)));
  }
  const legacyBal = (wb as Record<string, any>).balance;
  if (legacyBal !== undefined && legacyBal !== null && Number(legacyBal) > 0) {
    const num = Number(legacyBal);
    return num >= NFC_COIN_VALUE_IDR ? Math.round(num / NFC_COIN_VALUE_IDR) : Math.round(num);
  }
  return 0;
}

export function idrToNfcCoins(amountIdr: number): number {
  const safe = Math.max(0, Math.round(Number(amountIdr || 0)));
  if (safe <= 0) return 0;
  return Math.round(safe / NFC_COIN_VALUE_IDR);
}

export interface BandPurchaseRecord {
  id: string;
  itemId: string;
  name: string;
  category: string;
  pointsCost: number;
  priceIdr?: number;
  purchasedAt: string;
  staffName?: string;
}

export interface GuestWristbandSlot {
  slotIndex: number;
  suffix: string; // e.g. A1, A2, C1
  bandBookingId: string; // e.g. <bookingId>-A1
  bandCode: string; // e.g. #FAO9F4-A1
  bandDocId: string; // e.g. rfid_<bookingId>-A1
  guestType: 'Adult' | 'Child';
  label: string;
  written: boolean;
  redeemed: boolean;
  hasAnyRedemption: boolean;
  redeemedCount: number;
  totalRedeemable: number;
  uid?: string;
  rfidWriteMethod?: 'usb_hid' | 'web_nfc' | 'manual';
  writtenAt?: string;
  pointsBalance: number;
  entitlementsCount: number;
  extraItemsCount: number;
  purchasesCount: number;
  assignedItemTitle?: string;
  assignedItemCategory?: string;
}

export interface BookingNfcSummary {
  required: number;
  written: number;
  redeemed: number;
  redeemedAnyCount: number;
  allWritten: boolean;
  allRedeemed: boolean;
  state: 'complete' | 'partial' | 'none';
  slots: GuestWristbandSlot[];
}

export interface NfcCatalogProduct {
  id: string;
  itemId: string;
  sourceCollection:
    | 'activities'
    | 'meals'
    | 'rentals'
    | 'merchandise'
    | 'tours'
    | 'addons'
    | 'category_products'
    | 'custom_menu';
  category: 'Activity' | 'Meal' | 'Rental' | 'Merchandise' | 'Tour' | 'Add-On';
  name: string;
  priceIdr: number;
  pointsCost: number;
  isCustom?: boolean;
  redeemableItems?: ProductInclusionItem[];
  packages?: Array<{
    name?: string;
    redeemableItems?: ProductInclusionItem[];
  }>;
}

export interface StoredWristbandDoc {
  id: string;
  uid: string;
  chipUid?: string;
  chipColonHex?: string;
  bandNumber?: string;
  casplaSerial?: string;
  customerId?: string;
  gtCode?: string;
  bookingId: string;
  bandBookingId?: string;
  bandSuffix?: string;
  bandCode?: string;
  slotIndex?: number;
  totalSlots?: number;
  guestType?: 'Adult' | 'Child';
  slotLabel?: string;
  bookingSource?: string;
  isWalkIn?: boolean;
  agentId?: string | null;
  agentName?: string | null;
  guestName: string;
  guestEmail?: string;
  guestPhone?: string;
  tourId?: string;
  tourTitle: string;
  packageName?: string;
  bookingDate?: string;
  paxCount: number;
  walletBalance: number;
  pointsBalance?: number;
  packagePoints?: number;
  fastboatDepartStatus?: 'valid' | 'redeemed';
  fastboatReturnStatus?: 'valid' | 'redeemed';
  fastboatDepartRedeemedAt?: string;
  fastboatReturnRedeemedAt?: string;
  rfidWriteMethod?: 'usb_hid' | 'web_nfc' | 'manual' | 'virtual';
  physicallyWritten?: boolean;
  lockerNumber: string;
  status: 'active' | 'frozen' | 'completed' | 'checked_out' | 'returned' | 'lost';
  reassignedToBandBookingId?: string;
  reassignedAt?: string;
  bookedItems?: BookedLineItem[];
  entitlements?: Array<{
    id: string;
    name: string;
    category: 'Activity' | 'Add-On' | 'Extra' | 'Transport' | 'Meal';
    checkpointCategory?: string;
    categoryKey?: 'package' | 'tour' | 'watersport' | 'boat' | 'fnb';
    divisionCode?: string;
    iconKey?: string;
    reiconName?: string;
    customIconSvg?: string;
    sequence?: number;
    quantity: number;
    allocatedRevenue?: number;
    source?: 'package' | 'pos_addon';
    posOrderId?: string;
    posOrderRef?: string;
    productId?: string;
    productDocId?: string;
    unitLabel?: string;
    pointsPaid?: number;
    agentId?: string;
    agentName?: string;
    commissionPct?: number;
    allocatedCommissionIDR?: number;
    active: boolean;
    status: 'active' | 'inactive';
    scannedAt?: string;
    scannedBy?: string;
    redeemedSlots?: number[];
  }>;
  purchases?: BandPurchaseRecord[];
  bandHistory?: BandActionHistoryEntry[];
  lastActionAt?: string;
  lastActionSummary?: string;
  returnedAt?: string;
  cleanedAt?: string;
  cleanedBy?: string;
  reimbursedPoints?: number;
  reimbursementMethod?: string;
  notRedeemedReasons?: Record<string, NotRedeemedReasonRecord>;
  issuedAt?: string;
  updatedAt?: any;
}

export const NOT_REDEEMED_REASONS = [
  'No show',
  'Guest not taking the activity',
  'Injured/Sick',
  'Weather',
  'Others',
] as const;

export type NotRedeemedReason = (typeof NOT_REDEEMED_REASONS)[number];

export interface NotRedeemedReasonRecord {
  reason: NotRedeemedReason;
  note?: string;
  updatedAt: string;
  updatedBy: string;
}

export interface BandRedeemTrackerRecord {
  key: string;
  bandDocId: string;
  bandCode: string;
  guestName: string;
  serviceDateYmd: string;
  itemId: string;
  itemLabel: string;
  categoryKey: 'package' | 'tour' | 'watersport' | 'boat' | 'fnb';
  categoryLabel: string;
  source: 'package' | 'pos_addon';
  isRedeemed: boolean;
  redeemedAt?: string;
  notRedeemedReason?: NotRedeemedReasonRecord;
}

export function resolveBandGuestTypeAndNumber(
  slotIndex: number,
  adultsCount: number,
  childrenCount: number
): { guestType: 'Adult' | 'Child'; typeNumber: number; suffix: string } {
  const adults = Math.max(0, Number(adultsCount || 0));
  const children = Math.max(0, Number(childrenCount || 0));
  const idx = Math.max(1, Number(slotIndex || 1));

  if (adults === 0 && children > 0) {
    return { guestType: 'Child', typeNumber: idx, suffix: `C${idx}` };
  }
  if (idx <= adults || adults === 0) {
    return { guestType: 'Adult', typeNumber: idx, suffix: `A${idx}` };
  }
  const childNum = idx - adults;
  return { guestType: 'Child', typeNumber: childNum, suffix: `C${childNum}` };
}

export function getBandBookingId(bookingId: string, suffix: string): string {
  return `${bookingId}-${suffix.toUpperCase()}`;
}

export function formatBandBookingCode(bookingId: string, suffix: string): string {
  return `#${bookingId.slice(-6).toUpperCase()}-${suffix.toUpperCase()}`;
}

export function getBandDocId(
  bookingId: string,
  slotIndexOrSuffix: number | string = 1,
  adultsCount = 0,
  childrenCount = 0
): string {
  if (typeof slotIndexOrSuffix === 'string') {
    const cleanSuffix = slotIndexOrSuffix.trim().toUpperCase() || 'A1';
    return `rfid_${bookingId}-${cleanSuffix}`;
  }
  const { suffix } = resolveBandGuestTypeAndNumber(
    slotIndexOrSuffix,
    adultsCount,
    childrenCount
  );
  return `rfid_${bookingId}-${suffix}`;
}

/**
 * Maps a booking's bookedItems cleanly to an individual wristband slot (1-indexed).
 *
 * - Group multi-item bookings (e.g. 2× West Package + 1× Banana Boat + 1× Jetski = 4 bands):
 *   Expands items 1-to-1 across slots so Slot 1 & 2 get West Package, Slot 3 gets Banana Boat,
 *   and Slot 4 gets Jetski — never duplicating all items onto every band.
 * - Legacy/shared add-on bookings (e.g. 2 pax with 2× Tour + 1× Jetski = 2 bands):
 *   Items with qty >= totalSlots go on every band (qty 1 each); items with qty < totalSlots
 *   are assigned only to the first `qty` bands so total counts across bands always match the booking.
 */
export function resolveBookedItemsForSlot(
  booking: Partial<Booking>,
  slotIndex: number,
  totalSlots?: number
): BookedLineItem[] {
  const rawItems = Array.isArray(booking.bookedItems) ? booking.bookedItems : [];
  if (rawItems.length === 0) return [];

  const deduped: BookedLineItem[] = [];
  const seen = new Set<string>();
  rawItems.forEach((bi) => {
    const key = `${(bi.category || 'item').toLowerCase()}::${(bi.title || '').trim().toLowerCase()}::${(bi.packageName || '').trim().toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    deduped.push(bi);
  });

  const adults = Math.max(0, Number(booking.participants?.adults || 0));
  const children = Math.max(0, Number(booking.participants?.children || 0));
  const safeTotalSlots = Math.max(
    1,
    Number(totalSlots || 0) || adults + children || Number(booking.nfcBandsRequired || 0) || 1
  );
  const safeSlot = Math.max(1, Math.min(safeTotalSlots, Number(slotIndex || 1)));

  const sumQty = deduped.reduce((sum, bi) => sum + Math.max(1, Number(bi.quantity || 1)), 0);

  if (sumQty === safeTotalSlots || (deduped.length > 1 && sumQty <= safeTotalSlots)) {
    const expanded: BookedLineItem[] = [];
    deduped.forEach((bi) => {
      const q = Math.max(1, Number(bi.quantity || 1));
      for (let i = 0; i < q; i++) {
        expanded.push({
          ...bi,
          quantity: 1,
          adultQty: 1,
          childQty: 0,
        });
      }
    });
    const assigned = expanded[safeSlot - 1];
    return assigned ? [assigned] : [];
  }

  const slotItems: BookedLineItem[] = [];
  deduped.forEach((bi) => {
    const q = Math.max(1, Number(bi.quantity || 1));
    if (q >= safeTotalSlots || safeSlot <= q) {
      slotItems.push({
        ...bi,
        quantity: 1,
        adultQty: 1,
        childQty: 0,
      });
    }
  });
  return slotItems;
}

export function buildGuestWristbandSlots(
  booking: Booking,
  wristbands?: StoredWristbandDoc[]
): GuestWristbandSlot[] {
  const adults = Math.max(0, Number(booking.participants?.adults || 0));
  const children = Math.max(0, Number(booking.participants?.children || 0));
  const paxTotal = adults + children;
  const totalRequired = Math.max(
    1,
    paxTotal > 0 ? paxTotal : Number(booking.nfcBandsRequired || 0) || 1
  );

  const recordedBands = Array.isArray(booking.nfcBands) ? booking.nfcBands : [];
  const legacySingleWritten =
    booking.rfidWriteMethod === 'web_nfc' ||
    booking.rfidWriteMethod === 'usb_hid' ||
    Boolean(booking.rfidWrittenAt);

  const slots: GuestWristbandSlot[] = [];

  for (let i = 1; i <= totalRequired; i++) {
    const { guestType, typeNumber, suffix } = resolveBandGuestTypeAndNumber(
      i,
      adults,
      children
    );
    const label = `${guestType} #${typeNumber}`;
    const bandBookingId = getBandBookingId(booking.id, suffix);
    const bandCode = formatBandBookingCode(booking.id, suffix);
    const primaryBandDocId = `rfid_${bandBookingId}`;
    const legacySlotDocId = `rfid_${booking.id}_g${i}`;

    const matchBand = recordedBands.find(
      (b) => b.bandBookingId === bandBookingId || b.suffix === suffix || b.slotIndex === i
    );
    const liveDoc =
      wristbands?.find((w) => w.id === primaryBandDocId) ||
      wristbands?.find((w) => w.bandBookingId === bandBookingId) ||
      wristbands?.find((w) => w.id === legacySlotDocId) ||
      wristbands?.find(
        (w) => w.bookingId === booking.id && w.slotIndex === i && w.status !== 'returned'
      ) ||
      (i === 1
        ? wristbands?.find(
            (w) => w.id === `rfid_${booking.id}` && !w.slotIndex && w.status !== 'returned'
          )
        : undefined);

    const bandDocId = liveDoc?.id || primaryBandDocId;

    const PLACEHOLDER_UID_RE = /^(RFID|NFC|USB|VIRTUAL|AUTO)-/i;
    const isPlaceholderUid = (uid?: string) => !uid || PLACEHOLDER_UID_RE.test(uid.trim());

    const hasManualPhysicalBand =
      liveDoc?.physicallyWritten === true ||
      (liveDoc?.rfidWriteMethod === 'manual' &&
        liveDoc?.physicallyWritten !== false &&
        !isPlaceholderUid(liveDoc?.uid) &&
        Boolean(liveDoc?.bandNumber || liveDoc?.chipUid));

    const matchBandIsReal = Boolean(matchBand && !isPlaceholderUid(matchBand.uid));

    const isWritten =
      matchBandIsReal ||
      liveDoc?.rfidWriteMethod === 'web_nfc' ||
      liveDoc?.rfidWriteMethod === 'usb_hid' ||
      hasManualPhysicalBand ||
      (i === 1 &&
        legacySingleWritten &&
        !isPlaceholderUid(booking.rfidUid) &&
        recordedBands.length === 0);

    const entitlements = Array.isArray(liveDoc?.entitlements) ? liveDoc.entitlements : [];
    const bookedItems = Array.isArray(liveDoc?.bookedItems) ? liveDoc.bookedItems : [];
    const extraItemsCount = bookedItems.filter((it) => it.id?.startsWith('nfc-add-')).length;
    const purchasesCount = Array.isArray(liveDoc?.purchases) ? liveDoc.purchases.length : 0;

    const redeemedEntCount = entitlements.filter(
      (e) => e.active === false || e.status === 'inactive' || Boolean(e.scannedAt)
    ).length;
    const totalEntCount = entitlements.length;
    const fastboatRedeemedOnBand =
      liveDoc?.fastboatDepartStatus === 'redeemed' || liveDoc?.fastboatReturnStatus === 'redeemed';
    const listedInRedeemedBands =
      Array.isArray(booking.redeemedBands) && booking.redeemedBands.includes(bandBookingId);
    const hasPerBandTracking =
      Array.isArray(booking.redeemedBands) && booking.redeemedBands.length > 0;

    // Legacy fallback: only treat booking.redeemed=true as covering every slot if there is no per-band list
    // AND no individual wristbands exist showing partial redemption
    const bookingFullyCompleted =
      booking.status === 'completed' ||
      (Boolean(booking.redeemed) && !hasPerBandTracking && totalRequired === 1);

    const slotFullyRedeemedByDoc =
      liveDoc?.status === 'completed' ||
      liveDoc?.status === 'checked_out' ||
      (totalEntCount > 0 && redeemedEntCount >= totalEntCount);

    const hasAnyRedemption =
      redeemedEntCount > 0 ||
      fastboatRedeemedOnBand ||
      liveDoc?.status === 'completed' ||
      liveDoc?.status === 'checked_out' ||
      listedInRedeemedBands ||
      bookingFullyCompleted ||
      (i === 1 &&
        !hasPerBandTracking &&
        (booking.fastboatDepartStatus === 'redeemed' ||
          booking.fastboatReturnStatus === 'redeemed'));

    const isRedeemed =
      slotFullyRedeemedByDoc ||
      (totalEntCount === 0 && (fastboatRedeemedOnBand || listedInRedeemedBands)) ||
      bookingFullyCompleted;

    const slotBookedItems = resolveBookedItemsForSlot(booking, i, totalRequired);
    const assignedItemTitle =
      slotBookedItems.length > 0
        ? slotBookedItems
            .map((it) => String(it.title || '').trim())
            .filter(Boolean)
            .join(' + ')
        : liveDoc?.tourTitle || booking.tourTitle || undefined;
    const assignedItemCategory = slotBookedItems[0]?.category || undefined;

    slots.push({
      slotIndex: i,
      suffix,
      bandBookingId,
      bandCode,
      bandDocId,
      guestType,
      label: liveDoc?.slotLabel || matchBand?.label || label,
      written: isWritten,
      redeemed: isRedeemed,
      hasAnyRedemption,
      redeemedCount: redeemedEntCount,
      totalRedeemable: totalEntCount,
      uid:
        (isWritten ? liveDoc?.uid || matchBand?.uid : undefined) ||
        (i === 1 && isWritten ? booking.rfidUid : undefined),
      rfidWriteMethod:
        (isWritten &&
        (liveDoc?.rfidWriteMethod === 'web_nfc' ||
          liveDoc?.rfidWriteMethod === 'usb_hid' ||
          liveDoc?.rfidWriteMethod === 'manual')
          ? liveDoc.rfidWriteMethod
          : undefined) ||
        (matchBandIsReal ? matchBand?.rfidWriteMethod : undefined) ||
        (i === 1 && isWritten && legacySingleWritten ? (booking.rfidWriteMethod as any) : undefined),
      writtenAt:
        (isWritten ? matchBand?.writtenAt || liveDoc?.issuedAt : undefined) ||
        (i === 1 && isWritten ? booking.rfidWrittenAt : undefined),
      pointsBalance: Number(
        liveDoc?.pointsBalance ?? matchBand?.pointsAllocated ?? 0
      ),
      entitlementsCount: entitlements.length,
      extraItemsCount,
      purchasesCount,
      assignedItemTitle,
      assignedItemCategory,
    });
  }

  return slots;
}

export function getBookingNfcSummary(
  booking: Booking,
  wristbands?: StoredWristbandDoc[]
): BookingNfcSummary {
  const slots = buildGuestWristbandSlots(booking, wristbands);
  const required = slots.length;
  const written = slots.filter((s) => s.written).length;
  const redeemed = slots.filter((s) => s.redeemed).length;
  const redeemedAnyCount = slots.filter((s) => s.hasAnyRedemption).length;
  const allWritten = required > 0 && written >= required;
  const allRedeemed =
    (required > 0 && redeemed >= required) ||
    booking.status === 'completed';
  const state: BookingNfcSummary['state'] =
    allWritten ? 'complete' : written > 0 ? 'partial' : 'none';
  return { required, written, redeemed, redeemedAnyCount, allWritten, allRedeemed, state, slots };
}

export function isBookingNfcWritten(booking: Booking, wristbands?: StoredWristbandDoc[]): boolean {
  const summary = getBookingNfcSummary(booking, wristbands);
  return summary.state === 'complete';
}

export function playNfcBeep(kind: 'ok' | 'err' = 'ok', enabled = true) {
  if (!enabled || typeof window === 'undefined') return;
  try {
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = kind === 'ok' ? 'sine' : 'triangle';
    osc.frequency.setValueAtTime(kind === 'ok' ? 880 : 320, ctx.currentTime);
    if (kind === 'ok') {
      osc.frequency.exponentialRampToValueAtTime(1320, ctx.currentTime + 0.08);
    }
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.16);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.17);
  } catch {
    // ignore audio restrictions
  }
}

export interface LiveTerminalLogItem {
  id: string;
  timestamp: string;
  dateKey: string; // YYYY-MM-DD local
  monthKey: string; // YYYY-MM local
  bandDocId?: string;
  bandBookingId?: string;
  bandSuffix?: string;
  uid: string;
  bookingId?: string;
  slotIndex?: number;
  slotLabel?: string;
  guestName?: string;
  actionType: string;
  title: string;
  pointsDelta: number;
  balanceAfter?: number;
  checkpoint?: string;
  staffName?: string;
  source: 'rfid_logs' | 'nfc_transactions';
}

export function getNfcDateKey(input: string | Date = new Date()): string {
  const d = typeof input === 'string' ? new Date(input) : input;
  if (Number.isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function getNfcMonthKey(input: string | Date = new Date()): string {
  const key = getNfcDateKey(input);
  return key ? key.slice(0, 7) : '';
}

function mapRfidLogDoc(d: any): LiveTerminalLogItem {
  const data = d.data() as any;
  const ts = String(data.timestamp || '');
  const dKey = String(data.dateKey || (ts ? getNfcDateKey(ts) : ''));
  return {
    id: `log_${d.id}`,
    timestamp: ts,
    dateKey: dKey,
    monthKey: String(data.monthKey || (dKey ? dKey.slice(0, 7) : '')),
    bandDocId: data.bandDocId || undefined,
    bandBookingId: data.bandBookingId || undefined,
    bandSuffix: data.bandSuffix || undefined,
    uid: String(data.uid || ''),
    bookingId: data.bookingId || undefined,
    slotIndex: typeof data.slotIndex === 'number' ? data.slotIndex : undefined,
    slotLabel: data.slotLabel || undefined,
    guestName: data.guestName || undefined,
    actionType: String(data.actionType || 'SCAN'),
    title: String(data.entitlementName || data.actionType || 'NFC Action'),
    pointsDelta: Number(data.amountDelta || 0),
    balanceAfter: typeof data.balanceAfter === 'number' ? data.balanceAfter : undefined,
    checkpoint: data.checkpoint || undefined,
    staffName: data.scannedBy || undefined,
    source: 'rfid_logs',
  };
}

function mapNfcTxDoc(d: any): LiveTerminalLogItem {
  const data = d.data() as any;
  const ts = String(data.dateTime || '');
  const dKey = String(data.dateKey || (ts ? getNfcDateKey(ts) : ''));
  return {
    id: `tx_${d.id}`,
    timestamp: ts,
    dateKey: dKey,
    monthKey: String(data.monthKey || (dKey ? dKey.slice(0, 7) : '')),
    bandDocId: data.bandDocId || undefined,
    bandBookingId: data.bandBookingId || undefined,
    bandSuffix: data.bandSuffix || undefined,
    uid: String(data.nfcCardId || ''),
    bookingId: data.bookingId || undefined,
    slotIndex: typeof data.slotIndex === 'number' ? data.slotIndex : undefined,
    slotLabel: data.slotLabel || undefined,
    guestName: data.guestName || undefined,
    actionType: String(data.category || 'POINTS'),
    title: String(data.remarks || data.category || 'Points Transaction'),
    pointsDelta: Number(data.points || 0),
    balanceAfter: typeof data.pointsAfter === 'number' ? data.pointsAfter : undefined,
    checkpoint: data.merchant || undefined,
    staffName: data.staffName || undefined,
    source: 'nfc_transactions',
  };
}

/**
 * Direct Firestore lookup fallback for 1,000+ scans/day scale:
 * Even if an active listener only holds the most recent N wristbands, scanning any
 * band UID, bandBookingId, or #XXXXXX-A1 resolves immediately from Firestore.
 */
export async function lookupWristbandDirectInFirestore(
  rawIdentifier: string
): Promise<StoredWristbandDoc | null> {
  const clean = (rawIdentifier || '').trim();
  if (!clean) return null;

  const withoutPrefix = clean.replace(/^(#|rfid_)/i, '').trim();
  const candidates: string[] = [];
  if (clean.startsWith('rfid_')) candidates.push(clean);
  if (withoutPrefix) candidates.push(`rfid_${withoutPrefix}`);

  for (const docId of candidates) {
    try {
      const snap = await getDoc(doc(db, 'rfid_wristbands', docId));
      if (snap.exists()) {
        return { id: snap.id, ...(snap.data() as Omit<StoredWristbandDoc, 'id'>) };
      }
    } catch {
      // continue to query lookups
    }
  }

  const parsed = parsePhysicalBandId(clean);
  const queryFields: Array<{ field: string; value: string }> = [];
  if (parsed.canonical) queryFields.push({ field: 'uid', value: parsed.canonical });
  if (parsed.chipUid) queryFields.push({ field: 'chipUid', value: parsed.chipUid });
  if (parsed.bandNumber) queryFields.push({ field: 'bandNumber', value: parsed.bandNumber });
  queryFields.push({ field: 'uid', value: clean.toUpperCase() });
  queryFields.push({ field: 'bandBookingId', value: withoutPrefix });

  for (const qf of queryFields) {
    if (!qf.value) continue;
    try {
      const snap = await getDocs(
        query(collection(db, 'rfid_wristbands'), where(qf.field, '==', qf.value), limit(5))
      );
      if (!snap.empty) {
        const active = snap.docs.find((d) => d.data()?.status !== 'returned') || snap.docs[0];
        return { id: active.id, ...(active.data() as Omit<StoredWristbandDoc, 'id'>) };
      }
    } catch {
      // continue fallback
    }
  }

  return null;
}

/**
 * High-volume range query for NFC Scan Activity (supports Date View and Monthly View
 * up to 1,000+ scans/day using bounded range queries + clean fallback).
 */
export async function fetchNfcScansForDateRange(
  startDateKey: string,
  endDateKey: string,
  maxDocs = 3000
): Promise<LiveTerminalLogItem[]> {
  const startLocal = new Date(`${startDateKey}T00:00:00`);
  const endLocal = new Date(`${endDateKey}T23:59:59.999`);
  const startIso = Number.isNaN(startLocal.getTime())
    ? `${startDateKey}T00:00:00.000Z`
    : startLocal.toISOString();
  const endIso = Number.isNaN(endLocal.getTime())
    ? `${endDateKey}T23:59:59.999Z`
    : endLocal.toISOString();

  const fetchCollection = async (
    colName: 'rfid_logs' | 'nfc_transactions',
    tsField: 'timestamp' | 'dateTime',
    mapper: (d: any) => LiveTerminalLogItem
  ): Promise<LiveTerminalLogItem[]> => {
    try {
      const snap = await getDocs(
        query(
          collection(db, colName),
          where(tsField, '>=', startIso),
          where(tsField, '<=', endIso),
          orderBy(tsField, 'desc'),
          limit(maxDocs)
        )
      );
      return snap.docs.map(mapper);
    } catch {
      try {
        const fallbackSnap = await getDocs(
          query(collection(db, colName), orderBy(tsField, 'desc'), limit(maxDocs))
        );
        return fallbackSnap.docs
          .map(mapper)
          .filter((item) => item.dateKey >= startDateKey && item.dateKey <= endDateKey);
      } catch {
        const plainSnap = await getDocs(query(collection(db, colName), limit(maxDocs)));
        return plainSnap.docs
          .map(mapper)
          .filter((item) => item.dateKey >= startDateKey && item.dateKey <= endDateKey);
      }
    }
  };

  const [logs, txs] = await Promise.all([
    fetchCollection('rfid_logs', 'timestamp', mapRfidLogDoc),
    fetchCollection('nfc_transactions', 'dateTime', mapNfcTxDoc),
  ]);

  return [...logs, ...txs]
    .filter((item) => Boolean(item.timestamp))
    .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
}

export function useLiveBandActivity(limitCount = 120) {
  const [rfidLogs, setRfidLogs] = useState<LiveTerminalLogItem[]>([]);
  const [nfcTxs, setNfcTxs] = useState<LiveTerminalLogItem[]>([]);

  useEffect(() => {
    let unsubLogsFallback: (() => void) | null = null;
    const unsubLogs = onSnapshot(
      query(collection(db, 'rfid_logs'), orderBy('timestamp', 'desc'), limit(limitCount)),
      (snap) => setRfidLogs(snap.docs.map(mapRfidLogDoc)),
      () => {
        unsubLogsFallback = onSnapshot(
          query(collection(db, 'rfid_logs'), limit(limitCount)),
          (snap) => setRfidLogs(snap.docs.map(mapRfidLogDoc)),
          () => {}
        );
      }
    );

    let unsubTxFallback: (() => void) | null = null;
    const unsubTx = onSnapshot(
      query(collection(db, 'nfc_transactions'), orderBy('dateTime', 'desc'), limit(limitCount)),
      (snap) => setNfcTxs(snap.docs.map(mapNfcTxDoc)),
      () => {
        unsubTxFallback = onSnapshot(
          query(collection(db, 'nfc_transactions'), limit(limitCount)),
          (snap) => setNfcTxs(snap.docs.map(mapNfcTxDoc)),
          () => {}
        );
      }
    );

    return () => {
      unsubLogs();
      unsubTx();
      unsubLogsFallback?.();
      unsubTxFallback?.();
    };
  }, [limitCount]);

  const liveLogs = useMemo(() => {
    return [...rfidLogs, ...nfcTxs]
      .filter((item) => Boolean(item.timestamp))
      .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
      .slice(0, limitCount);
  }, [rfidLogs, nfcTxs, limitCount]);

  const latestAction = liveLogs[0] || null;

  return { liveLogs, latestAction, rfidLogs, nfcTxs };
}

export function useLiveNfcCatalog() {
  const [collectionProducts, setCollectionProducts] = useState<NfcCatalogProduct[]>([]);
  const [customMenuProducts, setCustomMenuProducts] = useState<NfcCatalogProduct[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const mapCollections: Array<{
      col: 'activities' | 'meals' | 'rentals' | 'merchandise' | 'tours' | 'globalAddOns';
      category: NfcCatalogProduct['category'];
      source: NfcCatalogProduct['sourceCollection'];
    }> = [
      { col: 'activities', category: 'Activity', source: 'activities' },
      { col: 'meals', category: 'Meal', source: 'meals' },
      { col: 'rentals', category: 'Rental', source: 'rentals' },
      { col: 'merchandise', category: 'Merchandise', source: 'merchandise' },
      { col: 'tours', category: 'Tour', source: 'tours' },
      { col: 'globalAddOns', category: 'Add-On', source: 'addons' },
    ];

    const store: Record<string, NfcCatalogProduct[]> = {};
    let settled = 0;

    const unsubs = mapCollections.map(({ col, category, source }) =>
      onSnapshot(
        query(collection(db, col), limit(80)),
        (snap) => {
          store[col] = snap.docs
            .map((d) => {
              const data = d.data() as any;
              const name = String(data.title || data.name || '').trim();
              const priceIdr = Number(
                data.regularPrice ||
                  data.publishAdult ||
                  data.onlinePriceIdr ||
                  data.price ||
                  data.priceIdr ||
                  data.dailyRate ||
                  data.discountPrice ||
                  0
              );
              const pts = Number(
                data.points ||
                  data.pointsCost ||
                  (priceIdr > 0 ? Math.max(10, Math.round(priceIdr / 1000)) : 50)
              );
              return {
                id: `${col}-${d.id}`,
                itemId: d.id,
                sourceCollection: source,
                category,
                name,
                priceIdr,
                pointsCost: pts,
                redeemableItems: Array.isArray(data.redeemableItems)
                  ? data.redeemableItems
                  : undefined,
                packages: Array.isArray(data.packages) ? data.packages : undefined,
              } as NfcCatalogProduct;
            })
            .filter((p) => p.name.length > 0);
          setCollectionProducts(Object.values(store).flat());
          settled++;
          if (settled >= mapCollections.length) setLoading(false);
        },
        () => {
          settled++;
          if (settled >= mapCollections.length) setLoading(false);
        }
      )
    );

    const unsubCatProducts = onSnapshot(
      query(collection(db, 'category_products'), limit(160)),
      (snap) => {
        store.category_products = snap.docs
          .filter((d) => (d.data() as any).isActive !== false)
          .map((d) => {
            const data = d.data() as any;
            const catKey = String(data.categoryKey || 'tour');
            const category: NfcCatalogProduct['category'] =
              catKey === 'watersport'
                ? 'Activity'
                : catKey === 'fnb'
                ? 'Meal'
                : catKey === 'boat'
                ? 'Tour'
                : 'Tour';
            const priceIdr = Number(data.publishedPrice || 0);
            const pts = Number(
              data.pointPrice || (priceIdr > 0 ? Math.max(1, Math.round(priceIdr / 1000)) : 0)
            );
            const mappedRedeemables =
              Array.isArray(data.includedItems) && data.includedItems.length > 0
                ? data.includedItems.map((inc: any, idx: number) => ({
                    id: String(inc.id || `inc_${idx + 1}`),
                    label: String(inc.label || '').trim(),
                    redeemable: true,
                    category:
                      inc.categoryKey === 'fnb'
                        ? 'Meal'
                        : inc.categoryKey === 'boat'
                        ? 'Transport'
                        : 'Activity',
                    categoryKey: inc.categoryKey || 'tour',
                    iconKey: inc.iconKey,
                    reiconName: inc.reiconName,
                    customIconSvg: inc.customIconSvg,
                    allocatedRevenue: 0,
                    order: idx + 1,
                  }))
                : Array.isArray(data.redeemableItems) && data.redeemableItems.length > 0
                ? data.redeemableItems
                : undefined;
            return {
              id: `catprod-${d.id}`,
              itemId: d.id,
              sourceCollection: 'category_products' as const,
              category,
              name: String(data.name || '').trim(),
              priceIdr,
              pointsCost: pts,
              redeemableItems: mappedRedeemables,
            } as NfcCatalogProduct;
          })
          .filter((p) => p.name.length > 0);
        setCollectionProducts(Object.values(store).flat());
      },
      () => {}
    );

    const unsubMenu = onSnapshot(
      doc(db, 'settings', 'caspla_band_menu'),
      (snap) => {
        if (snap.exists() && Array.isArray(snap.data()?.items)) {
          const items = (snap.data().items as any[])
            .map((it) => {
              const priceIdr = Number(it.regularPrice || it.onlinePriceIdr || it.priceIdr || 0);
              return {
                id: String(it.id || `custom-${Date.now()}`),
                itemId: String(it.id || ''),
                sourceCollection: 'custom_menu' as const,
                category: (it.category || 'Activity') as NfcCatalogProduct['category'],
                name: String(it.name || '').trim(),
                priceIdr,
                pointsCost: Number(
                  it.points || it.pointsCost || (priceIdr > 0 ? Math.round(priceIdr / 1000) : 50)
                ),
                isCustom: true,
              };
            })
            .filter((p) => p.name.length > 0);
          setCustomMenuProducts(items);
        } else {
          setCustomMenuProducts([]);
        }
      },
      () => {}
    );

    return () => {
      unsubs.forEach((u) => u());
      unsubCatProducts();
      unsubMenu();
    };
  }, []);

  const products = useMemo(() => {
    const map = new Map<string, NfcCatalogProduct>();

    for (const p of customMenuProducts) {
      map.set(p.id, p);
    }
    for (const p of collectionProducts) {
      if (!map.has(p.id)) {
        map.set(p.id, p);
      }
    }

    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [collectionProducts, customMenuProducts]);

  return { products, customMenuProducts, loading };
}

export interface RegisteredBandItem {
  id: string; // canonical key e.g. 040A909A_1001
  bandId: string; // canonical formatted ID e.g. 040A909A/1001
  chipUid: string; // e.g. 040A909A
  chipColonHex: string; // e.g. 04:0A:90:9A
  bandNumber?: string; // e.g. 1001
  label?: string;
  notes?: string;
  retired?: boolean;
  condition?: 'active' | 'pending_sanitation' | 'lost' | 'damaged';
  conditionReason?: string;
  conditionUpdatedAt?: string;
  sanitizedAt?: string;
  sanitizedBy?: string;
  usageCount: number;
  lastBookingId?: string;
  lastBandBookingId?: string;
  lastBandCode?: string;
  lastGuestName?: string;
  lastUsedAt?: string;
  createdAt: string;
  createdBy?: string;
}

const BAND_INVENTORY_DOC_REF = () => doc(db, 'settings', 'nfc_band_inventory');

export function makeRegisteredBandKey(rawBandId: string): string {
  const parsed = parsePhysicalBandId(rawBandId);
  return parsed.canonical.replace(/[^A-Z0-9]+/g, '_');
}

export function resolveBandFromInventory(
  rawQuery: string,
  inventory: RegisteredBandItem[]
): RegisteredBandItem | undefined {
  const clean = (rawQuery || '').trim().toUpperCase();
  if (!clean || inventory.length === 0) return undefined;

  // 1. Exact canonical or full physical ID / chip UID / decimal USB match
  const direct = inventory.find(
    (b) =>
      b.bandId.toUpperCase() === clean ||
      physicalIdsMatch(b.bandId, clean) ||
      physicalIdsMatch(b.chipUid, clean)
  );
  if (direct) return direct;

  // 2. Match printed short Band Number after slash (e.g. "1001" -> "040A909A/1001")
  const byNumber = inventory.find(
    (b) => b.bandNumber && b.bandNumber.toUpperCase() === clean
  );
  return byNumber;
}

export function useRegisteredBandInventory() {
  const [bands, setBands] = useState<RegisteredBandItem[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const unsub = onSnapshot(
      BAND_INVENTORY_DOC_REF(),
      (snap) => {
        if (snap.exists() && Array.isArray(snap.data()?.bands)) {
          const list = (snap.data().bands as any[])
            .map((b) => ({
              id: String(b.id || makeRegisteredBandKey(b.bandId || '')),
              bandId: String(b.bandId || '').trim().toUpperCase(),
              chipUid: String(b.chipUid || '').trim().toUpperCase(),
              chipColonHex: String(b.chipColonHex || '').trim().toUpperCase(),
              bandNumber: b.bandNumber ? String(b.bandNumber).trim().toUpperCase() : undefined,
              label: b.label ? String(b.label) : undefined,
              notes: b.notes ? String(b.notes) : undefined,
              retired: Boolean(b.retired),
              condition: (
                b.condition === 'lost' ||
                b.condition === 'damaged' ||
                b.condition === 'pending_sanitation' ||
                b.condition === 'active'
                  ? b.condition
                  : b.retired
                  ? 'damaged'
                  : 'active'
              ) as 'active' | 'pending_sanitation' | 'lost' | 'damaged',
              conditionReason: b.conditionReason ? String(b.conditionReason) : undefined,
              conditionUpdatedAt: b.conditionUpdatedAt ? String(b.conditionUpdatedAt) : undefined,
              sanitizedAt: b.sanitizedAt ? String(b.sanitizedAt) : undefined,
              sanitizedBy: b.sanitizedBy ? String(b.sanitizedBy) : undefined,
              usageCount: Number(b.usageCount || 0),
              lastBookingId: b.lastBookingId || undefined,
              lastBandBookingId: b.lastBandBookingId || undefined,
              lastBandCode: b.lastBandCode || undefined,
              lastGuestName: b.lastGuestName || undefined,
              lastUsedAt: b.lastUsedAt || undefined,
              createdAt: String(b.createdAt || ''),
              createdBy: b.createdBy || undefined,
            }))
            .filter((b) => Boolean(b.bandId));
          setBands(list);
        } else {
          setBands([]);
        }
        setLoading(false);
      },
      () => {
        setLoading(false);
      }
    );
    return () => unsub();
  }, []);

  return { bands, loading };
}

export async function registerPhysicalBandsToInventory(
  entries: Array<{ bandId: string; label?: string; notes?: string }>,
  createdBy?: string
): Promise<{ added: RegisteredBandItem[]; skipped: string[] }> {
  const snap = await getDoc(BAND_INVENTORY_DOC_REF());
  const existing: RegisteredBandItem[] =
    snap.exists() && Array.isArray(snap.data()?.bands) ? [...snap.data().bands] : [];

  const added: RegisteredBandItem[] = [];
  const skipped: string[] = [];
  const nowIso = new Date().toISOString();

  for (const entry of entries) {
    const parsed = parsePhysicalBandId(entry.bandId);
    if (!parsed.canonical) continue;

    const alreadyExists = existing.some(
      (b) =>
        b.bandId.toUpperCase() === parsed.canonical ||
        (parsed.bandNumber && b.bandNumber
          ? b.bandId.toUpperCase() === parsed.canonical
          : physicalIdsMatch(b.bandId, parsed.canonical))
    );

    if (alreadyExists) {
      skipped.push(parsed.canonical);
      continue;
    }

    const record: RegisteredBandItem = {
      id: makeRegisteredBandKey(parsed.canonical),
      bandId: parsed.canonical,
      chipUid: parsed.chipUid,
      chipColonHex: parsed.chipColonHex,
      ...(parsed.bandNumber ? { bandNumber: parsed.bandNumber } : {}),
      ...(entry.label?.trim() ? { label: entry.label.trim() } : {}),
      ...(entry.notes?.trim() ? { notes: entry.notes.trim() } : {}),
      usageCount: 0,
      createdAt: nowIso,
      ...(createdBy ? { createdBy } : {}),
    };

    existing.unshift(record);
    added.push(record);
  }

  if (added.length > 0) {
    await setDoc(
      BAND_INVENTORY_DOC_REF(),
      {
        bands: existing,
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );
  }

  return { added, skipped };
}

export async function recordBandUsageInInventory(
  rawBandId: string,
  meta: {
    bookingId?: string;
    bandBookingId?: string;
    bandCode?: string;
    guestName?: string;
    createdBy?: string;
  }
): Promise<RegisteredBandItem | null> {
  const parsed = parsePhysicalBandId(rawBandId);
  if (!parsed.canonical) return null;

  // Skip synthetic fallback IDs like NFC-XXX-A1 or USB-XXX-A1 unless explicit real hardware/manual ID
  if (/^(NFC|USB)-/i.test(parsed.canonical) && !parsed.bandNumber) {
    return null;
  }

  const snap = await getDoc(BAND_INVENTORY_DOC_REF());
  const existing: RegisteredBandItem[] =
    snap.exists() && Array.isArray(snap.data()?.bands) ? [...snap.data().bands] : [];

  const nowIso = new Date().toISOString();
  const idx = existing.findIndex(
    (b) =>
      b.bandId.toUpperCase() === parsed.canonical ||
      physicalIdsMatch(b.bandId, parsed.canonical)
  );

  let updatedRecord: RegisteredBandItem;
  if (idx >= 0) {
    const prev = existing[idx];
    const sameBandBooking =
      meta.bandBookingId && prev.lastBandBookingId === meta.bandBookingId;
    updatedRecord = {
      ...prev,
      retired: false,
      condition: 'active',
      usageCount: sameBandBooking ? prev.usageCount : Number(prev.usageCount || 0) + 1,
      lastBookingId: meta.bookingId || prev.lastBookingId,
      lastBandBookingId: meta.bandBookingId || prev.lastBandBookingId,
      lastBandCode: meta.bandCode || prev.lastBandCode,
      lastGuestName: meta.guestName || prev.lastGuestName,
      lastUsedAt: nowIso,
    };
    existing[idx] = updatedRecord;
  } else {
    updatedRecord = {
      id: makeRegisteredBandKey(parsed.canonical),
      bandId: parsed.canonical,
      chipUid: parsed.chipUid,
      chipColonHex: parsed.chipColonHex,
      ...(parsed.bandNumber ? { bandNumber: parsed.bandNumber } : {}),
      usageCount: 1,
      lastBookingId: meta.bookingId,
      lastBandBookingId: meta.bandBookingId,
      lastBandCode: meta.bandCode,
      lastGuestName: meta.guestName,
      lastUsedAt: nowIso,
      createdAt: nowIso,
      ...(meta.createdBy ? { createdBy: meta.createdBy } : {}),
    };
    existing.unshift(updatedRecord);
  }

  await setDoc(
    BAND_INVENTORY_DOC_REF(),
    {
      bands: existing,
      updatedAt: serverTimestamp(),
    },
    { merge: true }
  );

  return updatedRecord;
}

export async function updateRegisteredBandItem(
  bandKeyOrId: string,
  patch: Partial<
    Pick<
      RegisteredBandItem,
      | 'label'
      | 'notes'
      | 'retired'
      | 'condition'
      | 'conditionReason'
      | 'conditionUpdatedAt'
      | 'sanitizedAt'
      | 'sanitizedBy'
    >
  >
): Promise<void> {
  const snap = await getDoc(BAND_INVENTORY_DOC_REF());
  if (!snap.exists() || !Array.isArray(snap.data()?.bands)) return;
  const existing: RegisteredBandItem[] = [...snap.data().bands];
  const next = existing.map((b) =>
    b.id === bandKeyOrId ||
    b.bandId === bandKeyOrId ||
    physicalIdsMatch(b.bandId, bandKeyOrId) ||
    physicalIdsMatch(b.chipUid, bandKeyOrId)
      ? { ...b, ...patch }
      : b
  );
  await setDoc(
    BAND_INVENTORY_DOC_REF(),
    { bands: next, updatedAt: serverTimestamp() },
    { merge: true }
  );
}

export async function clearPendingSanitationBands(
  staffName = 'Staff',
  bandIds?: string[]
): Promise<number> {
  const snap = await getDoc(BAND_INVENTORY_DOC_REF());
  if (!snap.exists() || !Array.isArray(snap.data()?.bands)) return 0;
  const existing: RegisteredBandItem[] = [...snap.data().bands];
  const nowIso = new Date().toISOString();
  let clearedCount = 0;

  const next = existing.map((b) => {
    if (b.condition !== 'pending_sanitation') return b;
    if (
      bandIds &&
      bandIds.length > 0 &&
      !bandIds.some(
        (id) =>
          b.id === id ||
          b.bandId === id ||
          physicalIdsMatch(b.bandId, id) ||
          physicalIdsMatch(b.chipUid, id)
      )
    ) {
      return b;
    }
    clearedCount += 1;
    return {
      ...b,
      condition: 'active' as const,
      retired: false,
      sanitizedAt: nowIso,
      sanitizedBy: staffName,
      conditionUpdatedAt: nowIso,
    };
  });

  if (clearedCount > 0) {
    await setDoc(
      BAND_INVENTORY_DOC_REF(),
      { bands: next, updatedAt: serverTimestamp() },
      { merge: true }
    );
  }
  return clearedCount;
}

export async function removeBandFromInventory(bandKeyOrId: string): Promise<void> {
  const snap = await getDoc(BAND_INVENTORY_DOC_REF());
  if (!snap.exists() || !Array.isArray(snap.data()?.bands)) return;
  const existing: RegisteredBandItem[] = [...snap.data().bands];
  const next = existing.filter((b) => b.id !== bandKeyOrId && b.bandId !== bandKeyOrId);
  await setDoc(
    BAND_INVENTORY_DOC_REF(),
    { bands: next, updatedAt: serverTimestamp() },
    { merge: true }
  );
}

