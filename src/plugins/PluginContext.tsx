import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';
import {
  doc,
  onSnapshot,
  setDoc,
  collection,
  getDoc,
  getDocs,
  addDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  runTransaction,
  serverTimestamp,
} from 'firebase/firestore';
import { db } from '../lib/firebase';
import { Booking, Tour } from '../types';
import { generateGTCode, generateCasplaSerial, resolveCasplaPoints } from '../lib/casplaConfig';
import { parsePhysicalBandId } from '../lib/nfcEngine';
import {
  formatBandBookingCode,
  getBandBookingId,
  recordBandUsageInInventory,
  resolveBandGuestTypeAndNumber,
  resolveBookedItemsForSlot,
  StoredWristbandDoc,
} from '../components/Admin/nfcHubHelpers';
export { resolveBookedItemsForSlot };
import { evaluateBandRecognition } from '../lib/commissionEngine';
import { CASPLA_V31_PARSED_IMPORT } from '../lib/casplaPdfCatalogData';

export type PluginId = 'accounting' | 'crm' | 'kiosk' | 'rfid' | 'pos' | 'ota';

export type BookingSourceChannel =
  | 'Direct Website'
  | 'OTA - Viator'
  | 'OTA - GetYourGuide'
  | 'OTA - Klook'
  | 'OTA - Airbnb'
  | 'OTA - Trip.com'
  | 'OTA - Traveloka'
  | `OTA - ${string}`
  | 'Agent - Phone'
  | 'Agent - Email'
  | 'Agent - Walk-In'
  | 'Agent - Extra Booking (On Location)'
  | 'Walk-In / Offline';

export interface RfidEntitlementItem {
  id: string;
  name: string;
  category: 'Activity' | 'Add-On' | 'Extra' | 'Transport' | 'Meal';
  checkpointCategory?: string;
  sequence?: number;
  quantity: number;
  active: boolean; // true = Ready to scan; false = Inactive (already taken/scanned by staff)
  status: 'active' | 'inactive';
  scannedAt?: string;
  scannedBy?: string;
  purchasedAt?: string;
  redeemedAt?: string;
  redeemedBy?: string;
  redeemLocation?: string;
  /** Optional link to an extra POS booking so redeeming this entitlement recognizes that booking's revenue & commission */
  sourceBookingId?: string;
  sourceBandBookingId?: string;
  sourceBandCode?: string;
  /** Category-counter scoping & icon metadata for multi-category packages */
  categoryKey?: 'package' | 'tour' | 'watersport' | 'boat' | 'fnb';
  divisionCode?: string;
  iconKey?: string;
  reiconName?: string;
  customIconSvg?: string;
  sourcePackageName?: string;
  allocatedRevenue?: number;
  /** Distinguishes pre-booked package inclusions from Counter/POS point add-ons */
  source?: 'package' | 'pos_addon';
  posOrderId?: string;
  posOrderRef?: string;
  productId?: string;
  productDocId?: string;
  unitLabel?: string;
  pointsPaid?: number;
  /** Travel Agent attribution & commission (on-site POS add-ons are commission-only, matured on redeem) */
  agentId?: string;
  agentName?: string;
  commissionPct?: number;
  allocatedCommissionIDR?: number;
}

export interface PluginDefinition {
  id: PluginId;
  name: string;
  shortName: string;
  tagline: string;
  description: string;
  version: string;
  category: 'Back-Office & Finance' | 'Guest Lifecycle' | 'On-Site Hardware' | 'Global Distribution';
  collections: string[];
  terminalRoute?: string;
  adminMenuId: string;
  features: string[];
}

export interface PluginSettingsConfig {
  enabledPlugins: Record<PluginId, boolean>;
  accountingConfig: {
    taxRatePercent: number;
    serviceChargePercent: number;
    defaultGuideCostPerPax: number;
    defaultTransportCostPerBooking: number;
    defaultMealGearCostPerPax: number;
    fiscalYear: string;
    autoPostBookings: boolean;
  };
  crmConfig: {
    vipThresholdAmount: number;
    autoPreArrivalWaiverHours: number;
    autoPostTourReviewLink: boolean;
  };
  kioskConfig: {
    requireWaiverSignature: boolean;
    enableWalkInTicketing: boolean;
    enableRfidPairingStep: boolean;
    idleTimeoutSeconds: number;
  };
  rfidConfig: {
    refundableBandDeposit: number;
    defaultTopUpPresets: number[];
    enablePhotoTapAutoTag: boolean;
  };
  posConfig: {
    autoSyncWhenOnline: boolean;
    allowRfidWalletTender: boolean;
    defaultPosTaxPercent: number;
  };
  otaConfig: {
    autoLockSharedInventory: boolean;
    rateParityTolerancePercent: number;
  };
}

export const ENTERPRISE_PLUGINS: PluginDefinition[] = [
  {
    id: 'accounting',
    name: 'Accounting & Budgeting Pro',
    shortName: 'Accounting & Budget',
    tagline: 'Double-entry general ledger, departmental budgets, tour unit COGS, and tax statements',
    description:
      'Automatically syncs all booking revenue across Direct Website, OTA, Agent (Phone/Email/Walk-In), and Offline POS into balanced debit/credit journal entries, departmental budgets, and tour margins.',
    version: '2.5.0',
    category: 'Back-Office & Finance',
    collections: ['accounting_accounts', 'accounting_entries', 'budgets'],
    adminMenuId: 'plugin-accounting',
    features: [
      'Auto-Sync All Booking Sources to Ledger',
      'Departmental Budgets vs. Actuals',
      'Tour Unit Economics & COGS Margin',
      'Tax & Statutory P&L Export',
    ],
  },
  {
    id: 'crm',
    name: 'Omnichannel CRM & B2B Pipeline',
    shortName: 'CRM & Pipeline',
    tagline: '360° traveler profiles, LTV segmentation, B2B group charter Kanban, and lifecycle journeys',
    description:
      'Unifies guest history across Web, OTA, Agent, POS, and RFID on-site spend. Assigns persistent Customer IDs linked to RFID wristbands and manages corporate charters.',
    version: '2.3.0',
    category: 'Guest Lifecycle',
    collections: ['crm_contacts', 'crm_deals', 'crm_automations'],
    adminMenuId: 'plugin-crm',
    features: [
      'Customer ID & 360° Traveler Directory',
      'B2B & Group Charter Sales Kanban',
      'Signed Waiver & RFID Entitlement Link',
      'Automated WhatsApp/Email Journeys',
    ],
  },
  {
    id: 'kiosk',
    name: 'Self-Service Arrival Kiosk',
    shortName: 'Self-Service Kiosk',
    tagline: 'Touch-screen QR check-in, digital liability waivers, upsells, and RFID wristband encoding',
    description:
      'Dedicated full-screen arrival terminal (/kiosk) allowing guests from any booking source to scan vouchers, sign digital waivers, add extras, and encode their RFID wristband.',
    version: '2.0.0',
    category: 'On-Site Hardware',
    collections: ['waivers', 'rfid_wristbands'],
    terminalRoute: '/kiosk',
    adminMenuId: 'plugin-kiosk',
    features: [
      'Fast QR / Booking Code Check-In',
      'HTML5 Touch Signature Waiver Pad',
      'Add-On & Wallet Top-Up Upsells',
      '1-Tap RFID Pairing & Thermal Pass',
    ],
  },
  {
    id: 'rfid',
    name: 'Smart Venue RFID Ecosystem',
    shortName: 'RFID Smart Venue',
    tagline: 'Booking-to-RFID converter, Customer ID activity entitlements, staff scanner & cashless wallet',
    description:
      'Converts every confirmed booking (Direct, OTA, Agent Phone/Email/Walk-In, Offline POS) into an RFID wristband storing Customer ID, booked activities, add-ons, and extras. Each activity scanned by staff immediately becomes inactive.',
    version: '3.4.0',
    category: 'On-Site Hardware',
    collections: ['rfid_wristbands', 'rfid_logs'],
    adminMenuId: 'plugin-rfid',
    features: [
      'All-Source Booking → RFID Converter',
      'Mapped Activities, Add-Ons & Extras',
      'Staff Scan → Mark Activity Inactive',
      'Cashless Wallet & Waterfall Photo Tap',
    ],
  },
  {
    id: 'pos',
    name: 'Offline-First POS Register',
    shortName: 'Offline POS',
    tagline: 'Walk-in & offline booking register with outbox queue, RFID issuance, and auto-accounting sync',
    description:
      'High-speed counter point-of-sale (/pos) for walk-in and offline bookings, F&B, and merch. Issues active RFID wristbands for walk-in guests and syncs all revenue to the Accounting Ledger.',
    version: '2.7.0',
    category: 'On-Site Hardware',
    collections: ['pos_items', 'pos_orders'],
    terminalRoute: '/pos',
    adminMenuId: 'plugin-pos',
    features: [
      'Walk-In & Offline Booking → RFID Band',
      'Offline Outbox Queue & Cloud Sync',
      'Pay via Cash, Card, QRIS & RFID Tap',
      'Auto-Post Revenue to Accounting',
    ],
  },
  {
    id: 'ota',
    name: 'Live OTA Channel Manager',
    shortName: 'OTA Channel Manager',
    tagline: 'Two-way inventory sync, rate markup/commission matrix, and webhooks for Viator, GYG, Klook & Airbnb',
    description:
      'Synchronizes shared tour availability across Viator, GetYourGuide, Klook, and Airbnb. Incoming OTA bookings automatically generate RFID wristbands with mapped entitlements and post net payouts to Accounting.',
    version: '2.9.0',
    category: 'Global Distribution',
    collections: ['ota_channels', 'ota_sync_logs'],
    adminMenuId: 'plugin-ota',
    features: [
      'Viator, GetYourGuide, Klook & Airbnb',
      'Rate Parity & Commission Calculator',
      'OTA Booking → Auto RFID & Ledger Sync',
      'Live Webhook Reservation Sync',
    ],
  },
];

const DEFAULT_PLUGIN_SETTINGS: PluginSettingsConfig = {
  enabledPlugins: {
    accounting: true,
    crm: true,
    kiosk: true,
    rfid: true,
    pos: true,
    ota: true,
  },
  accountingConfig: {
    taxRatePercent: 11,
    serviceChargePercent: 5,
    defaultGuideCostPerPax: 8,
    defaultTransportCostPerBooking: 15,
    defaultMealGearCostPerPax: 6,
    fiscalYear: '2026',
    autoPostBookings: true,
  },
  crmConfig: {
    vipThresholdAmount: 250,
    autoPreArrivalWaiverHours: 24,
    autoPostTourReviewLink: true,
  },
  kioskConfig: {
    requireWaiverSignature: true,
    enableWalkInTicketing: true,
    enableRfidPairingStep: true,
    idleTimeoutSeconds: 90,
  },
  rfidConfig: {
    refundableBandDeposit: 5,
    defaultTopUpPresets: [25, 50, 100],
    enablePhotoTapAutoTag: true,
  },
  posConfig: {
    autoSyncWhenOnline: true,
    allowRfidWalletTender: true,
    defaultPosTaxPercent: 11,
  },
  otaConfig: {
    autoLockSharedInventory: true,
    rateParityTolerancePercent: 2,
  },
};

/**
 * Normalizes any raw bookingSource string into a clear, human-readable channel label
 * covering Direct Website, OTA, Agent (Phone, Email, Walk-In), and Walk-In / Offline.
 */
export function normalizeBookingSourceLabel(rawSource?: string, paymentMethod?: string): string {
  const s = (rawSource || '').toLowerCase().trim();
  const pm = (paymentMethod || '').toLowerCase().trim();
  if (!s || s === 'direct' || s === 'website' || s === 'direct website') {
    return 'Direct Website';
  }
  if (s.includes('viator')) return 'OTA - Viator';
  if (s.includes('getyourguide') || s.includes('gyg')) return 'OTA - GetYourGuide';
  if (s.includes('klook')) return 'OTA - Klook';
  if (s.includes('trip.com') || s.includes('tripcom')) return 'OTA - Trip.com';
  if (s.includes('airbnb')) return 'OTA - Airbnb';
  if (s.includes('traveloka')) return 'OTA - Traveloka';
  if (s.startsWith('ota - ') || s.startsWith('ota:')) {
    const customName = (rawSource || '').replace(/^ota\s*[-:]\s*/i, '').trim();
    return customName ? `OTA - ${customName}` : 'OTA - Custom';
  }
  if (s.includes('agent') && s.includes('phone')) return 'Agent - Phone';
  if (s.includes('agent') && s.includes('email')) return 'Agent - Email';
  if (s.includes('agent') && s.includes('walk')) return 'Agent - Walk-In';
  if (s.includes('agent')) return 'Agent - Direct';
  if (s.includes('phone')) return 'Agent - Phone';
  if (s.includes('email')) return 'Agent - Email';
  if (s.includes('walkin') || s.includes('walk-in') || s.includes('offline') || s.includes('pos') || pm.includes('pos')) {
    return 'Walk-In / Offline';
  }
  if (s.includes('kiosk')) return 'Walk-In / Kiosk';
  return rawSource || 'Direct Website';
}

/**
 * Builds the list of active RFID entitlements mapped from a Booking record's
 * unified `bookedItems` (Tours, Activities, Meals, Rentals, Merchandise), Add-Ons, and Transport.
 * Each entitlement starts as `active: true, status: 'active'`.
 * When staff scan the RFID wristband for that item, it becomes `active: false, status: 'inactive'`.
 */
export interface CatalogCheckpointSource {
  id?: string;
  itemId?: string;
  name?: string;
  title?: string;
  redeemableItems?: Array<{
    id?: string;
    label: string;
    redeemable?: boolean;
    category?: string;
    order?: number;
  }>;
  packages?: Array<{
    name?: string;
    redeemableItems?: Array<{
      id?: string;
      label: string;
      redeemable?: boolean;
      category?: string;
      order?: number;
    }>;
  }>;
}

function mapCheckpointCategory(
  rawCat?: string,
  fallbackCat: RfidEntitlementItem['category'] = 'Activity'
): RfidEntitlementItem['category'] {
  if (!rawCat) return fallbackCat;
  const c = rawCat.toLowerCase();
  if (c === 'meal') return 'Meal';
  if (c === 'transport' || c === 'gate') return 'Transport';
  if (c === 'equipment' || c === 'add-on' || c === 'addon') return 'Add-On';
  if (c === 'activity') return 'Activity';
  return fallbackCat;
}

function resolveCheckpointsForBookedItem(
  itemId: string | undefined,
  title: string | undefined,
  packageName: string | undefined,
  directCheckpoints: any[] | undefined,
  catalogProducts?: CatalogCheckpointSource[],
  itemCategory: string = 'tour'
) {
  if (Array.isArray(directCheckpoints) && directCheckpoints.length > 0) {
    const validDirect = directCheckpoints
      .filter((c) => c && c.label && c.redeemable !== false)
      .sort((a, b) => Number(a.order || 0) - Number(b.order || 0));
    if (validDirect.length > 0) {
      return validDirect;
    }
  }

  const normId = String(itemId || '').trim();
  const normTitle = String(title || '').trim().toLowerCase();
  const match = Array.isArray(catalogProducts)
    ? catalogProducts.find(
        (cp) =>
          (normId && (cp.itemId === normId || cp.id === normId)) ||
          (normTitle &&
            ((cp.title || '').trim().toLowerCase() === normTitle ||
              (cp.name || '').trim().toLowerCase() === normTitle))
      )
    : undefined;

  if (match) {
    const pkgMatch =
      packageName && Array.isArray(match.packages)
        ? match.packages.find(
            (p) => (p.name || '').trim().toLowerCase() === packageName.trim().toLowerCase()
          )
        : undefined;
    const matchAny = match as any;
    const sourceList =
      Array.isArray(pkgMatch?.redeemableItems) && pkgMatch!.redeemableItems!.length > 0
        ? pkgMatch!.redeemableItems!
        : Array.isArray(match.redeemableItems) && match.redeemableItems.length > 0
        ? match.redeemableItems
        : Array.isArray(matchAny.includedItems) && matchAny.includedItems.length > 0
        ? matchAny.includedItems
        : [];
    const filteredSource = sourceList
      .filter((c: any) => c && c.label && c.redeemable !== false)
      .sort((a: any, b: any) => Number(a.order || 0) - Number(b.order || 0));
    if (filteredSource.length > 0) {
      return filteredSource;
    }
    // Known catalog product with no sub-items: keep as a single item rather than auto-adding boarding passes
    return [];
  }

  // Fallback ONLY for exact matches in the legacy built-in Caspla PDF catalog
  const isTourOrPackage =
    itemCategory === 'tour' ||
    /package|tour|trip|safari|penida|explorer|escape|d1|1d|2d|3d/i.test(`${title || ''} ${packageName || ''}`);

  if (isTourOrPackage) {
    const pdfMatch = CASPLA_V31_PARSED_IMPORT.tours.find(
      (t) =>
        (normId && t.id === normId) ||
        (normTitle && t.title.trim().toLowerCase() === normTitle)
    );
    if (pdfMatch && Array.isArray(pdfMatch.redeemableItems) && pdfMatch.redeemableItems.length > 0) {
      return pdfMatch.redeemableItems;
    }
  }

  return [];
}

export function buildEntitlementsFromBooking(
  booking: Partial<Booking>,
  extraStrings?: string[],
  options?: {
    perBand?: boolean;
    slotIndex?: number;
    totalSlots?: number;
    catalogProducts?: CatalogCheckpointSource[];
  }
): RfidEntitlementItem[] {
  const perBand = Boolean(options?.perBand);
  const pax = perBand
    ? 1
    : Number(booking.participants?.adults || 1) + Number(booking.participants?.children || 0);
  const items: RfidEntitlementItem[] = [];
  const seenKeys = new Set<string>();
  let sequenceCounter = 1;

  // 1. Unified Multi-Category Booked Items (Tour, Activity, Meal, Rental, Merchandise)
  if (Array.isArray(booking.bookedItems) && booking.bookedItems.length > 0) {
    const sourceBookedItems =
      perBand && options?.slotIndex
        ? resolveBookedItemsForSlot(booking, options.slotIndex, options.totalSlots)
        : booking.bookedItems;

    sourceBookedItems.forEach((bi, idx) => {
      const dedupeKey = `${(bi.category || 'item').toLowerCase()}::${(bi.title || '').trim().toLowerCase()}::${(bi.packageName || '').trim().toLowerCase()}`;
      if (seenKeys.has(dedupeKey)) return;
      seenKeys.add(dedupeKey);

      const mappedCategory: RfidEntitlementItem['category'] =
        bi.category === 'meal'
          ? 'Meal'
          : bi.category === 'tour' || bi.category === 'activity'
          ? 'Activity'
          : 'Add-On';

      const checkpoints = resolveCheckpointsForBookedItem(
        bi.itemId,
        bi.title,
        bi.packageName,
        bi.redeemableItems,
        options?.catalogProducts,
        bi.category || 'tour'
      );

      if (checkpoints.length > 0) {
        checkpoints.forEach((cp: any, cpIdx) => {
          items.push({
            id: `cp-${bi.category}-${bi.itemId || idx}-${cp.id || cpIdx + 1}`,
            name: String(cp.label).trim(),
            category: mapCheckpointCategory(cp.category, mappedCategory),
            checkpointCategory: cp.category || mappedCategory,
            sequence: sequenceCounter++,
            quantity: perBand ? 1 : Number(bi.quantity || 1),
            active: true,
            status: 'active',
            ...(cp.categoryKey ? { categoryKey: cp.categoryKey } : {}),
            ...(cp.divisionCode ? { divisionCode: cp.divisionCode } : {}),
            ...(cp.iconKey ? { iconKey: cp.iconKey } : {}),
            ...(cp.reiconName ? { reiconName: cp.reiconName } : {}),
            ...(cp.customIconSvg ? { customIconSvg: cp.customIconSvg } : {}),
            ...(typeof cp.allocatedRevenue === 'number'
              ? { allocatedRevenue: cp.allocatedRevenue }
              : {}),
          });
        });
      } else {
        const GENERIC_LABEL_RE =
          /^(contract net rate|published rate|standard|standard publish package|watersport|tour|boat|f&b|package|activity|meal|add-on|addon|rental|merchandise)$/i;
        const cleanPkg = (bi.packageName || '').trim();
        const cleanSub = (bi.subtitle || '').trim();
        const pkgSuffix =
          cleanPkg && !GENERIC_LABEL_RE.test(cleanPkg)
            ? ` (${cleanPkg})`
            : cleanSub && !GENERIC_LABEL_RE.test(cleanSub)
            ? ` (${cleanSub})`
            : '';
        items.push({
          id: `item-${bi.category}-${bi.itemId || idx}`,
          name: `${bi.title}${pkgSuffix}${bi.timeSlot ? ` [${bi.timeSlot}]` : ''}`,
          category: mappedCategory,
          checkpointCategory: mappedCategory,
          sequence: sequenceCounter++,
          quantity: perBand ? 1 : Number(bi.quantity || 1),
          active: true,
          status: 'active',
        });
      }
    });
  } else if (booking.tourTitle) {
    // Fallback for single-tour bookings without bookedItems array
    const dedupeKey = `tour::${booking.tourTitle.trim().toLowerCase()}::${(booking.packageName || '').trim().toLowerCase()}`;
    seenKeys.add(dedupeKey);

    const checkpoints = resolveCheckpointsForBookedItem(
      booking.tourId,
      booking.tourTitle,
      booking.packageName,
      undefined,
      options?.catalogProducts,
      'tour'
    );

    if (checkpoints.length > 0) {
      checkpoints.forEach((cp: any, cpIdx) => {
        items.push({
          id: `cp-tour-${booking.tourId || 'main'}-${cp.id || cpIdx + 1}`,
          name: String(cp.label).trim(),
          category: mapCheckpointCategory(cp.category, 'Activity'),
          checkpointCategory: cp.category || 'Activity',
          sequence: sequenceCounter++,
          quantity: pax,
          active: true,
          status: 'active',
          ...(cp.categoryKey ? { categoryKey: cp.categoryKey } : {}),
          ...(cp.divisionCode ? { divisionCode: cp.divisionCode } : {}),
          ...(cp.iconKey ? { iconKey: cp.iconKey } : {}),
          ...(cp.reiconName ? { reiconName: cp.reiconName } : {}),
          ...(cp.customIconSvg ? { customIconSvg: cp.customIconSvg } : {}),
          ...(typeof cp.allocatedRevenue === 'number'
            ? { allocatedRevenue: cp.allocatedRevenue }
            : {}),
        });
      });
    } else {
      items.push({
        id: `act-main-${booking.tourId || 'tour'}`,
        name: `${booking.tourTitle}${booking.packageName ? ` (${booking.packageName})` : ''}`,
        category: 'Activity',
        checkpointCategory: 'Activity',
        sequence: sequenceCounter++,
        quantity: pax,
        active: true,
        status: 'active',
      });
    }

    // Only include legacy selectedAddOns when bookedItems was NOT used
    if (Array.isArray(booking.selectedAddOns) && booking.selectedAddOns.length > 0) {
      booking.selectedAddOns.forEach((addon, idx) => {
        const cleanName = (addon.name || '').replace(/^\[[A-Z]+\]\s*/i, '').trim().toLowerCase();
        if (!cleanName || Array.from(seenKeys).some((k) => k.includes(cleanName))) return;
        seenKeys.add(`addon::${cleanName}`);
        items.push({
          id: `addon-${addon.id || idx}`,
          name: addon.name,
          category: 'Add-On',
          checkpointCategory: 'Add-On',
          sequence: sequenceCounter++,
          quantity: perBand ? 1 : addon.quantity || 1,
          active: true,
          status: 'active',
        });
      });
    }
  }

  // 2. Selected Transport / Hotel Pickup
  if (booking.selectedTransport && booking.selectedTransport.name) {
    items.push({
      id: `trans-${booking.selectedTransport.id || 'pickup'}`,
      name: `Transport: ${booking.selectedTransport.name}`,
      category: 'Transport',
      checkpointCategory: 'Transport',
      sequence: sequenceCounter++,
      quantity: 1,
      active: true,
      status: 'active',
    });
  }

  // 3. Extras from Kiosk / POS / Special Requirements
  if (Array.isArray(extraStrings) && extraStrings.length > 0) {
    extraStrings.forEach((ext, idx) => {
      if (!ext) return;
      items.push({
        id: `extra-${idx}-${Date.now()}`,
        name: ext,
        category: 'Extra',
        checkpointCategory: 'Extra',
        sequence: sequenceCounter++,
        quantity: 1,
        active: true,
        status: 'active',
      });
    });
  }

  return items;
}

/**
 * Generates or resolves a deterministic Customer ID (`CUS-XXXXXX`) from a booking's customerId, userId, email, or phone.
 */
export function resolveCustomerIdFromBooking(booking: Partial<Booking> & { id?: string }): string {
  if (booking.customerId && booking.customerId.trim()) {
    return booking.customerId.trim().toUpperCase();
  }
  const email = (booking.customerData?.email || '').trim().toLowerCase();
  const phone = (booking.customerData?.phone || '').replace(/[^0-9]/g, '');
  const seed = email || phone || (booking.customerData?.fullName || '').trim().toLowerCase();
  if (seed) {
    let hash = 0;
    for (let i = 0; i < seed.length; i++) {
      hash = (hash << 5) - hash + seed.charCodeAt(i);
      hash |= 0;
    }
    return `CUS-${Math.abs(hash).toString(16).toUpperCase().padStart(6, '0').slice(0, 6)}`;
  }
  if (
    booking.userId &&
    booking.userId !== 'anonymous' &&
    booking.userId !== 'admin-manual'
  ) {
    return `CUS-${booking.userId.slice(0, 6).toUpperCase()}`;
  }
  return `CUS-${(booking.id || 'GUEST0').slice(0, 6).toUpperCase()}`;
}

/**
 * Standalone helper that can be called from ManualBookingModal, OtaImportModal, BookingManager, RFID Writer, Kiosk, or POS
 * to immediately:
 * 1) Convert/issue an RFID wristband containing the Customer ID (`CUS-XXXXXX`) and mapped entitlements
 * 2) Sync the booking revenue, Agent Commission (% & amount), and Net Amount into Double-Entry Accounting (`accounting_entries`, `accounting_transactions`, `accounting_bills`)
 * 3) Upsert the Customer ID into `crm_contacts`.
 */
const SIMULATED_NAMES = [
  'lucas dubois',
  'oliver bennett',
  'hannah müller',
  'hannah mueller',
  'mia anderson',
  'alex rivera',
];

const SIMULATED_EMAILS = new Set([
  'oliver.bennett@ukmail.co.uk',
  'hannah.mueller@berlin.de',
  'lucas.dubois@paris.fr',
  'mia.anderson@sydney.au',
  'alex.rivera@traveler.io',
]);

export function isSimulatedBooking(booking: any): boolean {
  const email = String(booking?.customerData?.email || '').trim().toLowerCase();
  const name = String(booking?.customerData?.fullName || '').trim().toLowerCase();
  const idLower = String(booking?.id || '').toLowerCase();
  if (SIMULATED_EMAILS.has(email)) return true;
  if (SIMULATED_NAMES.some((n) => name.includes(n))) return true;
  if (idLower.includes('8rti3w')) return true;
  return false;
}

export async function issueRfidAndSyncBookingToLedger(
  booking: Partial<Booking> & { id: string },
  options?: {
    walletTopUp?: number;
    extraItems?: string[];
    lockerNumber?: string;
    customRfidUid?: string;
    rfidWriteMethod?: 'usb_hid' | 'web_nfc' | 'manual';
    markBandWritten?: boolean;
    slotIndex?: number;
    slotLabel?: string;
    guestType?: 'Adult' | 'Child';
    bandSuffix?: string;
    bandBookingId?: string;
    totalSlots?: number;
    pointsToAdd?: number;
    bandEntitlements?: RfidEntitlementItem[];
    bandHistoryEntry?: Record<string, any>;
    catalogProducts?: CatalogCheckpointSource[];
  }
): Promise<{
  rfidUid: string;
  customerId: string;
  entitlements: RfidEntitlementItem[];
  bandDocId: string;
  bandBookingId: string;
  bandSuffix: string;
  bandCode: string;
  pointsBalance: number;
}> {
  const bookingId = booking.id;
  if (isSimulatedBooking(booking)) {
    deleteDoc(doc(db, 'bookings', bookingId)).catch(() => {});
    deleteDoc(doc(db, 'rfid_wristbands', `rfid_${bookingId}`)).catch(() => {});
    deleteDoc(doc(db, 'accounting_entries', `je_${bookingId}`)).catch(() => {});
    deleteDoc(doc(db, 'accounting_transactions', `tx_in_${bookingId}`)).catch(() => {});
    deleteDoc(doc(db, 'accounting_transactions', `tx_comm_${bookingId}`)).catch(() => {});
    deleteDoc(doc(db, 'accounting_bills', `bill_comm_${bookingId}`)).catch(() => {});
    return {
      rfidUid: '',
      customerId: '',
      entitlements: [],
      bandDocId: '',
      bandBookingId: '',
      bandSuffix: '',
      bandCode: '',
      pointsBalance: 0,
    };
  }
  const customerId = resolveCustomerIdFromBooking(booking);
  const gtCode = booking.gtCode || generateGTCode();

  const adultsCount = Math.max(0, Number(booking.participants?.adults || 0));
  const childrenCount = Math.max(0, Number(booking.participants?.children || 0));
  const paxCount = Math.max(1, adultsCount + childrenCount);
  const totalSlots = Math.max(1, Number(options?.totalSlots || booking.nfcBandsRequired || paxCount));
  const slotIndex = Math.max(1, Number(options?.slotIndex || 1));

  const resolvedSlot = resolveBandGuestTypeAndNumber(slotIndex, adultsCount, childrenCount);
  const inferredGuestType: 'Adult' | 'Child' = options?.guestType || resolvedSlot.guestType;
  const bandSuffix = (options?.bandSuffix || resolvedSlot.suffix).toUpperCase(); // A1, A2, C1...
  const bandBookingId = options?.bandBookingId || getBandBookingId(bookingId, bandSuffix); // e.g. <bookingId>-A1
  const bandCode = formatBandBookingCode(bookingId, bandSuffix); // e.g. #FAO9F4-A1
  const slotDocId = `rfid_${bandBookingId}`;
  const slotLabel =
    options?.slotLabel || `${inferredGuestType} #${resolvedSlot.typeNumber}`;

  // Read existing per-band document (check new suffix doc first, then legacy `_g{slotIndex}` doc)
  let existingSlotData: Record<string, any> | null = null;
  try {
    const slotSnap = await getDoc(doc(db, 'rfid_wristbands', slotDocId));
    if (slotSnap.exists()) {
      existingSlotData = slotSnap.data();
    } else {
      const legacySnap = await getDoc(doc(db, 'rfid_wristbands', `rfid_${bookingId}_g${slotIndex}`));
      if (legacySnap.exists()) {
        existingSlotData = legacySnap.data();
      }
    }
  } catch {
    // ignore read failure (e.g. offline)
  }

  const baseBandPoints = existingSlotData
    ? Number(existingSlotData.pointsBalance ?? 0)
    : totalSlots === 1 && slotIndex === 1
    ? Number(
        booking.pointsBalance !== undefined
          ? booking.pointsBalance
          : booking.packagePoints ?? resolveCasplaPoints(booking.packageName, booking.tourTitle)
      )
    : 0;

  const pointsAdded = Math.max(0, Number(options?.pointsToAdd || 0));
  const updatedPointsBalance = baseBandPoints + pointsAdded;
  const updatedPackagePoints = Math.max(
    Number(existingSlotData?.packagePoints || 0),
    updatedPointsBalance
  );

  const rawInputUid =
    options?.customRfidUid ||
    existingSlotData?.uid ||
    (slotIndex === 1 ? booking.rfidUid : undefined) ||
    `NFC-${bookingId.slice(-6).toUpperCase()}-${bandSuffix}`;
  const parsedPhysical = parsePhysicalBandId(rawInputUid);
  const rfidUid = parsedPhysical.canonical || rawInputUid;
  const casplaSerial =
    options?.customRfidUid
      ? parsedPhysical.canonical || options.customRfidUid
      : existingSlotData?.casplaSerial ||
        existingSlotData?.uid ||
        (slotIndex === 1 ? booking.casplaSerial || booking.rfidHardwareSerial : undefined) ||
        generateCasplaSerial(slotIndex);
  const lockerNumber =
    options?.lockerNumber ||
    existingSlotData?.lockerNumber ||
    booking.lockerNumber ||
    `L-${101 + (Math.abs(bookingId.charCodeAt(0) * 7 + bookingId.length * 13) % 88)}`;

  const bookingSource = normalizeBookingSourceLabel(
    booking.bookingSource,
    booking.paymentMethod
  );

  // Per-band entitlements: each band holds ONLY the specific item(s) assigned to this slot
  const slotBookedItems = resolveBookedItemsForSlot(booking, slotIndex, totalSlots);
  const slotPrimaryItem = slotBookedItems[0];
  const defaultPerBandEntitlements = buildEntitlementsFromBooking(booking, options?.extraItems, {
    perBand: true,
    slotIndex,
    totalSlots,
    catalogProducts: options?.catalogProducts,
  });
  let entitlements: RfidEntitlementItem[];
  if (Array.isArray(options?.bandEntitlements)) {
    entitlements = options.bandEntitlements;
  } else if (
    existingSlotData &&
    Array.isArray(existingSlotData.entitlements) &&
    existingSlotData.entitlements.length > 0
  ) {
    const existingIds = new Set(existingSlotData.entitlements.map((e: any) => e.id));
    const additions = defaultPerBandEntitlements.filter((e) => !existingIds.has(e.id));
    entitlements = [...existingSlotData.entitlements, ...additions];
  } else {
    entitlements = defaultPerBandEntitlements;
  }

  const walletBalance =
    updatedPointsBalance > 0
      ? updatedPointsBalance * 1000
      : Number(options?.walletTopUp ?? existingSlotData?.walletBalance ?? 0);
  const nowIso = new Date().toISOString();
  const isPhysicalWrite =
    options?.rfidWriteMethod === 'web_nfc' ||
    options?.rfidWriteMethod === 'usb_hid' ||
    Boolean(options?.markBandWritten && options?.customRfidUid);

  // Preserve & append per-band Redeem/Write/Purchase history keyed to THIS bandBookingId
  const prevHistory = Array.isArray(existingSlotData?.bandHistory)
    ? existingSlotData.bandHistory
    : [];
  const newHistoryEntries: Record<string, any>[] = [];
  if (options?.bandHistoryEntry) {
    newHistoryEntries.push(options.bandHistoryEntry);
  } else if (isPhysicalWrite || pointsAdded > 0) {
    newHistoryEntries.push({
      id: `bh_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      timestamp: nowIso,
      bandDocId: slotDocId,
      bandBookingId,
      bandSuffix,
      uid: rfidUid,
      bookingId,
      slotIndex,
      slotLabel,
      actionType: isPhysicalWrite ? 'WRISTBAND_ENCODED' : 'POINTS_TOPUP',
      title: isPhysicalWrite
        ? `Band ${bandCode} Assigned (${
            options?.rfidWriteMethod === 'web_nfc'
              ? 'Web NFC'
              : options?.rfidWriteMethod === 'usb_hid'
              ? 'USB HID'
              : 'Manual ID'
          })${pointsAdded > 0 ? ` +${pointsAdded} pts` : ''}`
        : `Points Loaded to ${bandCode} (+${pointsAdded} pts)`,
      pointsDelta: pointsAdded,
      balanceAfter: updatedPointsBalance,
      staffName: booking.bookedBy?.name || booking.bookedBy?.email || 'NFC Desk',
    });
  }
  const mergedHistory = [...newHistoryEntries, ...prevHistory].slice(0, 60);

  // Build updated multi-guest physical wristband registry on booking (status tracking only)
  const existingBands = Array.isArray(booking.nfcBands) ? [...booking.nfcBands] : [];
  if (isPhysicalWrite) {
    const filtered = existingBands.filter(
      (b) => b.bandBookingId !== bandBookingId && b.slotIndex !== slotIndex
    );
    filtered.push({
      slotIndex,
      suffix: bandSuffix,
      bandBookingId,
      guestType: inferredGuestType,
      label: slotLabel,
      uid: rfidUid,
      rfidWriteMethod: options!.rfidWriteMethod!,
      writtenAt: nowIso,
      pointsAllocated: updatedPointsBalance,
    });
    filtered.sort((a, b) => a.slotIndex - b.slotIndex);
    existingBands.splice(0, existingBands.length, ...filtered);
  }
  const nfcBandsWritten = existingBands.length;

  // Compute Gross, Agent Commission (% & Amount), and Net Amount
  const gross = Number(booking.totalAmount || 0);
  const isWalkIn = Boolean(booking.isWalkIn);
  const hasAgent = !isWalkIn && Boolean(booking.agentName || booking.agentId || bookingSource.startsWith('Agent'));
  const isOta = !isWalkIn && !hasAgent && bookingSource.startsWith('OTA');
  const isNetRateContract = booking.agentContractMode === 'net_rate';

  let commissionPercent = isNetRateContract ? 0 : Number(booking.agentCommissionPercent ?? 0);
  let commissionAmount = isNetRateContract ? 0 : Number(booking.agentCommissionAmount ?? 0);

  if (isNetRateContract) {
    commissionPercent = 0;
    commissionAmount = 0;
  } else if (hasAgent) {
    if (commissionAmount > 0 && commissionPercent <= 0 && gross > 0) {
      commissionPercent = Number(((commissionAmount / gross) * 100).toFixed(2));
    } else if (commissionPercent > 0 && commissionAmount <= 0 && gross > 0) {
      commissionAmount = Number(((gross * commissionPercent) / 100).toFixed(2));
    } else if (booking.agentDiscount && booking.agentDiscount > 0 && commissionAmount <= 0) {
      commissionAmount = Number(booking.agentDiscount);
      commissionPercent = gross > 0 ? Number(((commissionAmount / gross) * 100).toFixed(2)) : 0;
    }
  } else if (isOta && commissionAmount <= 0 && commissionPercent <= 0) {
    commissionPercent = 20;
    commissionAmount = Number((gross * 0.2).toFixed(2));
  } else if (isWalkIn) {
    commissionPercent = 0;
    commissionAmount = 0;
  }

  const netAmount = Number(Math.max(0, gross - commissionAmount).toFixed(2));

  try {
    // When a physical wristband (or 040A909A/1001 ID) is reused for a new booking/band, mark older assignments as 'returned'
    if (isPhysicalWrite && rfidUid) {
      try {
        const queriesToCheck = [
          getDocs(query(collection(db, 'rfid_wristbands'), where('uid', '==', rfidUid))),
        ];
        if (parsedPhysical.chipUid && parsedPhysical.chipUid.length >= 6) {
          queriesToCheck.push(
            getDocs(
              query(collection(db, 'rfid_wristbands'), where('chipUid', '==', parsedPhysical.chipUid))
            )
          );
          if (
            parsedPhysical.chipColonHex &&
            parsedPhysical.chipColonHex !== rfidUid
          ) {
            queriesToCheck.push(
              getDocs(
                query(
                  collection(db, 'rfid_wristbands'),
                  where('uid', '==', parsedPhysical.chipColonHex)
                )
              )
            );
          }
        }
        const snaps = await Promise.all(queriesToCheck);
        const retiredIds = new Set<string>();
        const retireOps: Promise<any>[] = [];
        for (const snap of snaps) {
          for (const d of snap.docs) {
            if (d.id === slotDocId || retiredIds.has(d.id)) continue;
            const docData = d.data();
            if (docData?.status === 'returned') continue;
            if (
              parsedPhysical.bandNumber &&
              docData?.bandNumber &&
              String(docData.bandNumber).toUpperCase() !== parsedPhysical.bandNumber
            ) {
              continue;
            }
            retiredIds.add(d.id);
            retireOps.push(
              updateDoc(doc(db, 'rfid_wristbands', d.id), {
                status: 'returned',
                reassignedToBandBookingId: bandBookingId,
                reassignedAt: nowIso,
                updatedAt: serverTimestamp(),
              }).catch(() => {})
            );
          }
        }
        if (retireOps.length > 0) await Promise.all(retireOps);
      } catch {
        // ignore duplicate check error offline
      }

      // Sync usage count & latest booking link in reusable Band Stock registry (settings/nfc_band_inventory)
      if (options?.customRfidUid) {
        recordBandUsageInInventory(rfidUid, {
          bookingId,
          bandBookingId,
          bandCode,
          guestName: booking.customerData?.fullName || 'Guest',
        }).catch(() => {});
      }
    }

    const bandPayload = {
      uid: rfidUid,
      ...(parsedPhysical.chipUid ? { chipUid: parsedPhysical.chipUid } : {}),
      ...(parsedPhysical.chipColonHex ? { chipColonHex: parsedPhysical.chipColonHex } : {}),
      ...(parsedPhysical.bandNumber ? { bandNumber: parsedPhysical.bandNumber } : {}),
      customerId,
      gtCode,
      casplaSerial,
      packagePoints: updatedPackagePoints,
      pointsBalance: updatedPointsBalance,
      fastboatDepartStatus: existingSlotData?.fastboatDepartStatus || 'valid',
      fastboatReturnStatus: existingSlotData?.fastboatReturnStatus || 'valid',
      ...(existingSlotData?.fastboatDepartRedeemedAt
        ? { fastboatDepartRedeemedAt: existingSlotData.fastboatDepartRedeemedAt }
        : {}),
      ...(existingSlotData?.fastboatReturnRedeemedAt
        ? { fastboatReturnRedeemedAt: existingSlotData.fastboatReturnRedeemedAt }
        : {}),
      bookingId,
      bandBookingId,
      bandSuffix,
      bandCode,
      slotIndex,
      totalSlots,
      guestType: inferredGuestType,
      slotLabel,
      bookingSource,
      isWalkIn,
      agentId: booking.agentId || null,
      agentName: booking.agentName || null,
      guestName: booking.customerData?.fullName || 'Guest',
      guestEmail: booking.customerData?.email || '',
      guestPhone: booking.customerData?.phone || '',
      guestCountry: booking.customerData?.country || booking.customerData?.nationality || '',
      tourId: slotPrimaryItem?.itemId || booking.tourId || '',
      tourTitle: slotPrimaryItem?.title || booking.tourTitle || 'Bundled Booking',
      packageName: slotPrimaryItem?.packageName || booking.packageName || 'Standard',
      bookedItems:
        Array.isArray(existingSlotData?.bookedItems) && existingSlotData.bookedItems.length > 0
          ? existingSlotData.bookedItems
          : slotBookedItems.length > 0
          ? slotBookedItems
          : booking.bookedItems || [],
      bookingDate: booking.date || nowIso.split('T')[0],
      paxCount: 1,
      walletBalance,
      lockerNumber,
      waiverSigned: true,
      status: 'active',
      entitlements,
      purchases: Array.isArray(existingSlotData?.purchases) ? existingSlotData.purchases : [],
      bandHistory: mergedHistory,
      lastActionAt: nowIso,
      lastActionSummary:
        newHistoryEntries[0]?.title || existingSlotData?.lastActionSummary || 'Band Ready',
      photoCount: Number(existingSlotData?.photoCount || 0),
      physicallyWritten: isPhysicalWrite || Boolean(existingSlotData?.physicallyWritten),
      rfidWriteMethod: isPhysicalWrite
        ? options?.rfidWriteMethod || 'manual'
        : existingSlotData?.rfidWriteMethod || 'virtual',
      issuedAt: existingSlotData?.issuedAt || nowIso,
      updatedAt: serverTimestamp(),
    };

    const shouldPersistWristbandDoc =
      isPhysicalWrite || pointsAdded > 0 || Array.isArray(options?.bandEntitlements);

    // 1. Store strictly per-band wristband doc ONLY when physically written or explicitly updated with points/entitlements
    if (shouldPersistWristbandDoc) {
      await setDoc(doc(db, 'rfid_wristbands', slotDocId), bandPayload, { merge: true });
    }

    // 2. Safely annotate existing Booking document with NFC band slot registry (never throws if doc missing)
    const isAlreadyRedeemed = Boolean(
      booking.redeemed ||
        booking.redeemedAt ||
        booking.status === 'completed' ||
        booking.fastboatDepartStatus === 'redeemed' ||
        booking.fastboatReturnStatus === 'redeemed'
    );

    try {
      const bookingRef = doc(db, 'bookings', bookingId);
      const bookingSnap = await getDoc(bookingRef);
      if (bookingSnap.exists()) {
        await updateDoc(bookingRef, {
          ...(isPhysicalWrite
            ? {
                rfidUid: slotIndex === 1 ? rfidUid : booking.rfidUid || rfidUid,
                wristbandStatus: 'issued',
                rfidConverted: true,
                nfcBandsWritten,
                nfcBands: existingBands,
                rfidWriteMethod: options?.rfidWriteMethod || 'manual',
                rfidWrittenAt: nowIso,
              }
            : {
                wristbandStatus:
                  nfcBandsWritten > 0
                    ? 'issued'
                    : booking.wristbandStatus || 'preloaded',
              }),
          customerId,
          gtCode,
          casplaSerial,
          bookingSource,
          agentCommissionPercent: commissionPercent,
          agentCommissionAmount: commissionAmount,
          agentCommissionStatus:
            (booking as any).agentPayoutStatus === 'paid'
              ? 'paid'
              : isAlreadyRedeemed
              ? 'earned'
              : booking.agentCommissionStatus || 'pending',
          netAmount,
          accountingSynced: isAlreadyRedeemed,
          lockerNumber,
          nfcBandsRequired: totalSlots,
        });
      }
    } catch {
      // ignore if booking doc is virtual or archived
    }

    // 3. Only recognize THIS specific band's revenue into Accounting if THIS band is Redeemed OR No-Show (+1 Day elapsed)
    const slotRec = evaluateBandRecognition(booking, {
      bandBookingId,
      slotIndex,
      bandDoc: existingSlotData,
    });
    if (slotRec.isRecognized && gross > 0 && booking.status !== 'cancelled') {
      await recognizeBookingRevenueOnRedeem(booking, {
        rfidUid,
        redeemedBy:
          slotRec.isNoShowMatured
            ? 'No-Show (+1 Day Auto-Recognition)'
            : booking.redeemedBy || booking.bookedBy?.name || 'Operations',
        redeemedAt: slotRec.isNoShowMatured
          ? `${slotRec.effectiveRecognitionDate}T00:00:00.000Z`
          : booking.redeemedAt || nowIso,
        bandDocId: slotDocId,
        bandBookingId,
        bandSuffix,
        bandCode,
        slotIndex,
        slotLabel,
        guestType: inferredGuestType,
        recognitionTrigger: slotRec.isNoShowMatured ? 'no_show_after_1_day' : 'band_redeemed',
        effectiveDate: slotRec.effectiveRecognitionDate,
      });
    }

    // 4. Upsert Customer Record in CRM (`crm_contacts/{customerId}`) via shared helper
    await upsertCrmContactFromBooking(booking, { rfidUid, customerIdOverride: customerId });
  } catch (err) {
    console.warn('[PluginContext] issueRfidAndSyncBookingToLedger warning:', err);
  }

  return {
    rfidUid,
    customerId,
    entitlements,
    bandDocId: slotDocId,
    bandBookingId,
    bandSuffix,
    bandCode,
    pointsBalance: updatedPointsBalance,
  };
}

function normalizeBandItemSignature(names: string[]): string {
  return names
    .map((n) => String(n || '').trim().toLowerCase())
    .filter(Boolean)
    .sort()
    .join('|');
}

/**
 * Checks whether any active written wristband for a booking has package entitlements
 * that do not match the expected per-slot entitlements from `booking.bookedItems`.
 */
export function detectBookingBandItemMismatch(
  booking: Booking,
  wristbands: StoredWristbandDoc[],
  catalogProducts?: CatalogCheckpointSource[]
): boolean {
  if (!booking || !Array.isArray(booking.bookedItems) || booking.bookedItems.length === 0) {
    return false;
  }
  const activeBands = wristbands.filter(
    (w) => w.bookingId === booking.id && w.status !== 'returned' && w.status !== 'lost'
  );
  if (activeBands.length === 0) return false;

  const adults = Math.max(0, Number(booking.participants?.adults || 0));
  const children = Math.max(0, Number(booking.participants?.children || 0));
  const totalSlots = Math.max(1, adults + children || Number(booking.nfcBandsRequired || 1));

  for (let i = 0; i < activeBands.length; i++) {
    const wb = activeBands[i];
    const slotIdx = Math.max(1, Number(wb.slotIndex || i + 1));
    const expected = buildEntitlementsFromBooking(booking, undefined, {
      perBand: true,
      slotIndex: slotIdx,
      totalSlots,
      catalogProducts,
    });
    const actualPackageEnts = (Array.isArray(wb.entitlements) ? wb.entitlements : []).filter(
      (e) => (e as any).source !== 'pos_addon' && !String(e.id || '').startsWith('band-extra-')
    );
    const expectedSig = normalizeBandItemSignature(expected.map((e) => e.name));
    const actualSig = normalizeBandItemSignature(actualPackageEnts.map((e) => e.name));
    if (expectedSig !== actualSig) {
      return true;
    }
  }
  return false;
}

/**
 * Re-syncs all active wristbands of a booking so each slot holds ONLY its assigned
 * per-slot booked item(s) & entitlements, while preserving any already-redeemed
 * items and any POS add-ons purchased on the band.
 */
export async function syncBookingWristbandsFromBookedItems(
  booking: Booking,
  wristbands: StoredWristbandDoc[],
  catalogProducts?: CatalogCheckpointSource[]
): Promise<{ updatedCount: number }> {
  const activeBands = wristbands.filter(
    (w) => w.bookingId === booking.id && w.status !== 'returned' && w.status !== 'lost'
  );
  if (activeBands.length === 0) return { updatedCount: 0 };

  const adults = Math.max(0, Number(booking.participants?.adults || 0));
  const children = Math.max(0, Number(booking.participants?.children || 0));
  const totalSlots = Math.max(1, adults + children || Number(booking.nfcBandsRequired || 1));

  let updatedCount = 0;
  for (let i = 0; i < activeBands.length; i++) {
    const wb = activeBands[i];
    const slotIdx = Math.max(1, Number(wb.slotIndex || i + 1));
    const slotBookedItems = resolveBookedItemsForSlot(booking, slotIdx, totalSlots);
    const slotPrimaryItem = slotBookedItems[0];

    const freshPackageEnts = buildEntitlementsFromBooking(booking, undefined, {
      perBand: true,
      slotIndex: slotIdx,
      totalSlots,
      catalogProducts,
    });

    const existingEnts = Array.isArray(wb.entitlements) ? wb.entitlements : [];
    const posAddonEnts = existingEnts.filter(
      (e) => (e as any).source === 'pos_addon' || String(e.id || '').startsWith('band-extra-')
    );
    const existingPkgEnts = existingEnts.filter(
      (e) => (e as any).source !== 'pos_addon' && !String(e.id || '').startsWith('band-extra-')
    );

    // Preserve redeemed status for any matching item already scanned on this band
    const mergedPackageEnts = freshPackageEnts.map((fresh) => {
      const prevMatch = existingPkgEnts.find(
        (prev) =>
          prev.id === fresh.id ||
          String(prev.name || '').trim().toLowerCase() === fresh.name.trim().toLowerCase()
      );
      if (prevMatch && (prevMatch.active === false || prevMatch.status === 'inactive' || prevMatch.scannedAt)) {
        return {
          ...fresh,
          active: false,
          status: 'inactive' as const,
          ...(prevMatch.scannedAt ? { scannedAt: prevMatch.scannedAt } : {}),
          ...(prevMatch.scannedBy ? { scannedBy: prevMatch.scannedBy } : {}),
        };
      }
      return fresh;
    });

    const preservedExtras = Array.isArray(wb.bookedItems)
      ? wb.bookedItems.filter((it) => it.id?.startsWith('nfc-add-'))
      : [];

    const nextTourTitle =
      slotBookedItems.length > 1
        ? slotBookedItems.map((it) => it.title).join(' + ')
        : slotPrimaryItem?.title || booking.tourTitle || wb.tourTitle || 'Bundled Booking';

    const nextTourId = slotPrimaryItem?.itemId || booking.tourId || wb.tourId || '';
    const nextPackageName =
      slotPrimaryItem?.packageName || booking.packageName || wb.packageName || 'Standard';

    await setDoc(
      doc(db, 'rfid_wristbands', wb.id),
      {
        tourId: nextTourId,
        tourTitle: nextTourTitle,
        packageName: nextPackageName,
        bookedItems: [...slotBookedItems, ...preservedExtras],
        entitlements: [...mergedPackageEnts, ...posAddonEnts],
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );
    updatedCount += 1;
  }

  return { updatedCount };
}

/**
 * Canonical CRM Contact upsert used across ALL booking channels
 * (Website Checkout, Manual Booking, OTA Import, Beach Club & Pier POS, and NFC Band Issuance).
 * Preserves existing non-empty contact info and NEVER overwrites or removes a locked referring agent.
 */
export async function upsertCrmContactFromBooking(
  booking: Partial<Booking> & { id?: string },
  opts?: { rfidUid?: string; customerIdOverride?: string }
): Promise<string | null> {
  try {
    const rawName = String(booking.customerData?.fullName || '').trim();
    const rawEmail = String(booking.customerData?.email || '').trim();
    const rawPhone = String(booking.customerData?.phone || '').trim();
    const lowerName = rawName.toLowerCase();
    const isAnonymousWalkIn =
      !rawEmail &&
      !rawPhone &&
      (!rawName ||
        lowerName === 'walk-in guest' ||
        lowerName === 'walk in guest' ||
        lowerName === 'walk-in' ||
        lowerName === 'guest');
    if (isAnonymousWalkIn && !booking.customerId && !opts?.customerIdOverride) {
      return null;
    }

    const customerId =
      opts?.customerIdOverride || booking.customerId || resolveCustomerIdFromBooking(booking);
    const nowIso = new Date().toISOString();
    const gross = Math.max(0, Number(booking.totalAmount || 0));
    const bookingSource = normalizeBookingSourceLabel(
      booking.bookingSource,
      booking.paymentMethod
    );
    const hasExplicitAgent = Boolean(
      booking.agentId ||
        (booking.agentName && !/^ota\s*-/i.test(String(booking.agentName).trim()))
    );
    const isWalkIn = Boolean(booking.isWalkIn) && !hasExplicitAgent;

    const crmRef = doc(db, 'crm_contacts', customerId);
    const existingCrmSnap = await getDoc(crmRef).catch(() => null);
    const existingCrm = existingCrmSnap?.exists() ? (existingCrmSnap.data() as any) : null;

    const existingLockedAgentId = String(existingCrm?.lockedAgentId || existingCrm?.agentId || '').trim();
    const existingLockedAgentName = String(existingCrm?.lockedAgentName || existingCrm?.agentName || '').trim();
    const incomingHasRealAgent = Boolean(!isWalkIn && hasExplicitAgent);

    const finalLockedAgentId =
      existingLockedAgentId || (incomingHasRealAgent ? booking.agentId || '' : '');
    const finalLockedAgentName =
      existingLockedAgentName || (incomingHasRealAgent ? booking.agentName || '' : '');
    const finalAgencyName =
      existingCrm?.agentAgencyName || (incomingHasRealAgent ? booking.agentAgencyName || '' : '');

    const prevBookingIds: string[] = Array.isArray(existingCrm?.bookingIds)
      ? existingCrm.bookingIds
      : [];
    const nextBookingIds =
      booking.id && !prevBookingIds.includes(booking.id)
        ? [...prevBookingIds, booking.id]
        : prevBookingIds;
    const isNewBookingForContact = Boolean(booking.id && !prevBookingIds.includes(booking.id));
    const prevSpend = Number(existingCrm?.lifetimeSpend || 0);
    const nextLifetimeSpend = isNewBookingForContact
      ? prevSpend + gross
      : Math.max(prevSpend, gross);

    const bestName =
      rawName && lowerName !== 'walk-in guest' && lowerName !== 'guest'
        ? rawName
        : existingCrm?.fullName || rawName || 'Guest';
    const bestEmail = rawEmail || existingCrm?.email || '';
    const bestPhone = rawPhone || existingCrm?.phone || '';
    const bestCountry =
      booking.customerData?.country ||
      booking.customerData?.nationality ||
      existingCrm?.country ||
      existingCrm?.nationality ||
      '';
    const bestNationality =
      booking.customerData?.nationality ||
      booking.customerData?.country ||
      existingCrm?.nationality ||
      existingCrm?.country ||
      '';

    await setDoc(
      crmRef,
      {
        customerId,
        fullName: bestName,
        email: bestEmail,
        phone: bestPhone,
        country: bestCountry,
        nationality: bestNationality,
        segment: nextLifetimeSpend >= 3500000 || (nextLifetimeSpend < 10000 && nextLifetimeSpend >= 250) ? 'VIP' : 'Explorer',
        lifetimeSpend: nextLifetimeSpend,
        bookingIds: nextBookingIds,
        bookingCount: Math.max(nextBookingIds.length, Number(existingCrm?.bookingCount || 0) || 1),
        lastBookingDate: booking.date || nowIso.split('T')[0],
        lastTourTitle: booking.tourTitle || existingCrm?.lastTourTitle || 'Bundled Booking',
        waiverSigned: existingCrm?.waiverSigned ?? true,
        dietaryNotes: booking.customerData?.specialRequirements || existingCrm?.dietaryNotes || '',
        ...(opts?.rfidUid || booking.rfidUid
          ? { rfidTagUid: opts?.rfidUid || booking.rfidUid }
          : existingCrm?.rfidTagUid
          ? { rfidTagUid: existingCrm.rfidTagUid }
          : {}),
        ...(finalLockedAgentId ? { agentId: finalLockedAgentId, lockedAgentId: finalLockedAgentId } : {}),
        ...(finalLockedAgentName
          ? { agentName: finalLockedAgentName, lockedAgentName: finalLockedAgentName }
          : { agentName: existingCrm?.agentName ?? null }),
        ...(finalAgencyName ? { agentAgencyName: finalAgencyName } : {}),
        isWalkIn: finalLockedAgentName ? false : isWalkIn,
        source: finalLockedAgentName ? `Agent: ${finalLockedAgentName}` : existingCrm?.source || bookingSource,
        updatedAt: serverTimestamp(),
        ...(!existingCrm ? { createdAt: serverTimestamp() } : {}),
      },
      { merge: true }
    );
    return customerId;
  } catch (err) {
    console.warn('[PluginContext] upsertCrmContactFromBooking warning:', err);
    return null;
  }
}

export interface BandRevenueShare {
  bookingId: string;
  slotIndex: number;
  totalSlots: number;
  guestType: 'Adult' | 'Child';
  bandSuffix: string;
  bandBookingId: string;
  bandCode: string;
  slotLabel: string;
  bookingGross: number;
  bandGross: number;
  commissionPercent: number;
  bandCommission: number;
  bandNet: number;
  bandGrossIDR: number;
  bandCommIDR: number;
  bandNetIDR: number;
}

/**
 * Calculates the exact proportional revenue share (Gross, Commission, Net)
 * for ONE specific guest wristband slot inside a booking.
 * Honors Adult vs Child tiered pricing when present and normalizes so all N bands
 * sum cleanly to the booking's totalAmount.
 */
export function calculateBandRevenueShare(
  bookingData: Partial<Booking> & { id: string },
  opts?: {
    slotIndex?: number;
    guestType?: 'Adult' | 'Child';
    bandSuffix?: string;
    bandBookingId?: string;
    bandCode?: string;
    slotLabel?: string;
  }
): BandRevenueShare {
  const bookingId = bookingData.id;
  const adults = Math.max(0, Number(bookingData.participants?.adults || 0));
  const children = Math.max(0, Number(bookingData.participants?.children || 0));
  const totalSlots = Math.max(
    1,
    Number(bookingData.nfcBandsRequired || 0) || adults + children || 1
  );

  // Resolve slotIndex, guestType, and suffix consistently
  let slotIndex = Math.max(1, Math.min(totalSlots, Math.floor(Number(opts?.slotIndex || 1))));
  let bandSuffix = (opts?.bandSuffix || '').trim().toUpperCase();
  if (!bandSuffix && opts?.bandBookingId) {
    const m = opts.bandBookingId.match(/-(A\d+|C\d+)$/i);
    if (m) bandSuffix = m[1].toUpperCase();
  }

  let guestType: 'Adult' | 'Child';
  let typeNumber = slotIndex;
  if (bandSuffix && /^C\d+$/i.test(bandSuffix)) {
    guestType = 'Child';
    typeNumber = Math.max(1, Number(bandSuffix.slice(1)) || 1);
    if (!opts?.slotIndex && adults > 0) {
      slotIndex = Math.min(totalSlots, adults + typeNumber);
    }
  } else if (bandSuffix && /^A\d+$/i.test(bandSuffix)) {
    guestType = 'Adult';
    typeNumber = Math.max(1, Number(bandSuffix.slice(1)) || 1);
    if (!opts?.slotIndex) {
      slotIndex = Math.min(totalSlots, typeNumber);
    }
  } else if (opts?.guestType) {
    guestType = opts.guestType;
    if (guestType === 'Child') {
      typeNumber = adults > 0 ? Math.max(1, slotIndex - adults) : slotIndex;
      bandSuffix = `C${typeNumber}`;
    } else {
      typeNumber = slotIndex;
      bandSuffix = `A${typeNumber}`;
    }
  } else if (adults === 0 && children > 0) {
    guestType = 'Child';
    typeNumber = slotIndex;
    bandSuffix = `C${typeNumber}`;
  } else if (slotIndex <= adults || adults === 0) {
    guestType = 'Adult';
    typeNumber = slotIndex;
    bandSuffix = `A${typeNumber}`;
  } else {
    guestType = 'Child';
    typeNumber = slotIndex - adults;
    bandSuffix = `C${typeNumber}`;
  }

  const bandBookingId = opts?.bandBookingId || `${bookingId}-${bandSuffix}`;
  const bandCode =
    opts?.bandCode || `#${bookingId.slice(-6).toUpperCase()}-${bandSuffix}`;
  const slotLabel = opts?.slotLabel || `${guestType} #${typeNumber}`;

  const bookingGross = Math.max(0, Number(bookingData.totalAmount || 0));
  const bookingSource = normalizeBookingSourceLabel(
    bookingData.bookingSource,
    bookingData.paymentMethod
  );
  const hasExplicitAgent = Boolean(
    bookingData.agentId ||
      (bookingData.agentName && !/^ota\s*-/i.test(String(bookingData.agentName).trim())) ||
      bookingSource.startsWith('Agent') ||
      bookingSource.includes('Agent Referred')
  );
  const isWalkIn = Boolean(bookingData.isWalkIn) && !hasExplicitAgent;
  const hasAgent = !isWalkIn && hasExplicitAgent;
  const isOta = !isWalkIn && !hasAgent && bookingSource.startsWith('OTA');

  const isNetRateContract = bookingData.agentContractMode === 'net_rate';
  let commissionPercent = isNetRateContract ? 0 : Number(bookingData.agentCommissionPercent ?? 0);
  let bookingCommissionAmount = isNetRateContract ? 0 : Number(bookingData.agentCommissionAmount ?? 0);

  if (isNetRateContract) {
    commissionPercent = 0;
    bookingCommissionAmount = 0;
  } else if (hasAgent) {
    // Honor explicit fixed_per_product, custom, manual, or stored agentCommissionAmount first
    if (bookingCommissionAmount > 0 && bookingGross > 0) {
      if (
        commissionPercent <= 0 ||
        bookingData.commissionType === 'fixed_per_product' ||
        bookingData.commissionType === 'custom' ||
        bookingData.commissionType === 'manual'
      ) {
        commissionPercent = Number(((bookingCommissionAmount / bookingGross) * 100).toFixed(2));
      }
    } else if (
      bookingData.commissionType === 'fixed_per_product' &&
      Number(bookingData.commissionFixedPerProductIDR || 0) > 0
    ) {
      const units = Math.max(
        1,
        Number(bookingData.commissionProductCount || 0) ||
          (Array.isArray(bookingData.bookedItems)
            ? bookingData.bookedItems.reduce((s, it) => s + Math.max(1, Number(it.quantity || 1)), 0)
            : totalSlots)
      );
      bookingCommissionAmount = Math.min(
        bookingGross,
        Number((Number(bookingData.commissionFixedPerProductIDR) * units).toFixed(2))
      );
      commissionPercent =
        bookingGross > 0
          ? Number(((bookingCommissionAmount / bookingGross) * 100).toFixed(2))
          : 0;
    } else if (commissionPercent > 0 && bookingCommissionAmount <= 0 && bookingGross > 0) {
      bookingCommissionAmount = Number(((bookingGross * commissionPercent) / 100).toFixed(2));
    } else if (
      bookingData.agentDiscount &&
      bookingData.agentDiscount > 0 &&
      bookingCommissionAmount <= 0
    ) {
      bookingCommissionAmount = Number(bookingData.agentDiscount);
      commissionPercent =
        bookingGross > 0
          ? Number(((bookingCommissionAmount / bookingGross) * 100).toFixed(2))
          : 0;
    }
  } else if (isOta && bookingCommissionAmount <= 0 && commissionPercent <= 0) {
    commissionPercent = 20;
    bookingCommissionAmount = Number((bookingGross * 0.2).toFixed(2));
  } else if (isWalkIn) {
    commissionPercent = 0;
    bookingCommissionAmount = 0;
  }

  // Compute exact band gross share:
  // 1) Separate any band-specific extra items (tagged with this bandCode) from shared base booking items
  let bandGross = 0;
  if (bookingGross > 0) {
    let rawAdultUnit = 0;
    let rawChildUnit = 0;
    let sharedTotal = 0;
    let bandSpecificExtrasTotal = 0;
    let allBandExtrasTotal = 0;

    if (Array.isArray(bookingData.bookedItems) && bookingData.bookedItems.length > 0) {
      for (const bi of bookingData.bookedItems) {
        const sub = Number(bi.subtotal || Number(bi.unitPrice || 0) * Number(bi.quantity || 1));
        const isBandExtra = Boolean(
          bi.id?.startsWith('nfc-add-') || (bi.subtitle && /#[A-Z0-9]{4,8}-(A|C)\d+/i.test(bi.subtitle))
        );
        if (isBandExtra) {
          allBandExtrasTotal += sub;
          if (
            bi.subtitle?.toUpperCase().includes(bandCode.toUpperCase()) ||
            bi.subtitle?.toUpperCase().includes(bandSuffix)
          ) {
            bandSpecificExtrasTotal += sub;
          }
          continue;
        }
        const isPaxItem =
          bi.category === 'tour' || bi.category === 'activity' || bi.category === 'meal';
        if (isPaxItem && (bi.adultPrice !== undefined || bi.childPrice !== undefined)) {
          const aPrice = Number(bi.adultPrice ?? bi.unitPrice ?? 0);
          const cPrice = Number(bi.childPrice ?? aPrice);
          rawAdultUnit += aPrice;
          rawChildUnit += cPrice;
        } else {
          sharedTotal += sub;
        }
      }
    } else if (bookingData.pricingBreakdown) {
      rawAdultUnit = Number(bookingData.pricingBreakdown.adultRate || 0);
      rawChildUnit = Number(
        bookingData.pricingBreakdown.childRate ?? bookingData.pricingBreakdown.adultRate ?? 0
      );
      sharedTotal = Number(bookingData.pricingBreakdown.transportTotal || 0);
    }

    const baseGross = Math.max(0, bookingGross - allBandExtrasTotal);
    const effectiveAdults = adults > 0 ? adults : children > 0 ? 0 : totalSlots;
    const effectiveChildren = children;
    const weightedSum =
      effectiveAdults * rawAdultUnit + effectiveChildren * rawChildUnit + sharedTotal;

    const computeRawSlotGross = (idx: number, gType: 'Adult' | 'Child', extraAmt: number) => {
      if (weightedSum > 0 && (rawAdultUnit > 0 || rawChildUnit > 0)) {
        const slotRawWeight =
          (gType === 'Child' ? rawChildUnit : rawAdultUnit) + sharedTotal / totalSlots;
        const scale = baseGross / weightedSum;
        return slotRawWeight * scale + extraAmt;
      }
      return baseGross / totalSlots + extraAmt;
    };

    const isUsdScaleCheck = bookingGross > 0 && bookingGross < 10000;
    const scaleMult = isUsdScaleCheck ? 15500 : 1;
    const totalBaseIDR = Math.round(baseGross * scaleMult);

    if (totalSlots > 1 && allBandExtrasTotal === 0) {
      let runningBaseIDR = 0;
      let thisSlotBaseIDR = 0;
      for (let i = 1; i <= totalSlots; i++) {
        const iType: 'Adult' | 'Child' =
          adults === 0 && children > 0
            ? 'Child'
            : i <= effectiveAdults
            ? 'Adult'
            : 'Child';
        if (i < totalSlots) {
          const rawVal = computeRawSlotGross(i, iType, 0);
          const rounded = Math.round(rawVal * scaleMult);
          runningBaseIDR += rounded;
          if (i === slotIndex) thisSlotBaseIDR = rounded;
        } else {
          const remainder = Math.max(0, totalBaseIDR - runningBaseIDR);
          if (i === slotIndex) thisSlotBaseIDR = remainder;
        }
      }
      bandGross = isUsdScaleCheck
        ? Number((thisSlotBaseIDR / 15500).toFixed(2))
        : thisSlotBaseIDR;
    } else {
      bandGross = Number(computeRawSlotGross(slotIndex, guestType, bandSpecificExtrasTotal).toFixed(2));
    }
  }

  const bandCommission =
    bookingGross > 0 && bookingCommissionAmount > 0
      ? Number(((bookingCommissionAmount * bandGross) / bookingGross).toFixed(2))
      : Number(((bandGross * commissionPercent) / 100).toFixed(2));
  const bandNet = Number(Math.max(0, bandGross - bandCommission).toFixed(2));

  const isUsdScale = bookingGross > 0 && bookingGross < 10000;
  const bandGrossIDR = isUsdScale ? Math.round(bandGross * 15500) : Math.round(bandGross);
  const bandCommIDR = isUsdScale ? Math.round(bandCommission * 15500) : Math.round(bandCommission);
  const bandNetIDR = Math.max(0, bandGrossIDR - bandCommIDR);

  return {
    bookingId,
    slotIndex,
    totalSlots,
    guestType,
    bandSuffix,
    bandBookingId,
    bandCode,
    slotLabel,
    bookingGross,
    bandGross,
    commissionPercent,
    bandCommission,
    bandNet,
    bandGrossIDR,
    bandCommIDR,
    bandNetIDR,
  };
}

/**
 * Records ONLY the specified redeemed (or No-Show +1 Day matured) wristband's value into the Accounting ledger
 * (not the entire booking value). Unredeemed bands (<1 day after trip) remain in Pending Revenue & Pending Commission.
 */
export async function recognizeBookingRevenueOnRedeem(
  bookingOrId: (Partial<Booking> & { id: string }) | string,
  opts?: {
    rfidUid?: string;
    redeemedBy?: string;
    redeemedAt?: string;
    redeemedItemName?: string;
    bandDocId?: string;
    bandBookingId?: string;
    bandSuffix?: string;
    bandCode?: string;
    slotIndex?: number;
    slotLabel?: string;
    guestType?: 'Adult' | 'Child';
    recognitionTrigger?: 'band_redeemed' | 'no_show_after_1_day';
    effectiveDate?: string;
  }
): Promise<{
  ok: boolean;
  bookingId: string;
  bandBookingId: string;
  grossIDR: number;
  netIDR: number;
  cogsAmountIDR?: number;
}> {
  const bookingId = typeof bookingOrId === 'string' ? bookingOrId : bookingOrId.id;
  if (!bookingId) {
    return { ok: false, bookingId: '', bandBookingId: '', grossIDR: 0, netIDR: 0 };
  }

  let bookingData: Partial<Booking> & { id: string } =
    typeof bookingOrId === 'string' ? { id: bookingId } : { ...bookingOrId };

  try {
    const snap = await getDoc(doc(db, 'bookings', bookingId));
    if (snap.exists()) {
      bookingData = { ...(snap.data() as Partial<Booking>), id: bookingId };
    }
  } catch {
    // ignore read error offline or missing virtual booking
  }

  if (bookingData.status === 'cancelled' || isSimulatedBooking(bookingData)) {
    return { ok: false, bookingId, bandBookingId: '', grossIDR: 0, netIDR: 0 };
  }

  // Compute ONLY this specific band's exact revenue share
  const share = calculateBandRevenueShare(bookingData, {
    slotIndex: opts?.slotIndex,
    guestType: opts?.guestType,
    bandSuffix: opts?.bandSuffix,
    bandBookingId: opts?.bandBookingId,
    bandCode: opts?.bandCode,
    slotLabel: opts?.slotLabel,
  });

  const isNoShowRecognition = opts?.recognitionTrigger === 'no_show_after_1_day';
  const entryKey = share.bandBookingId;
  const nowIso = opts?.redeemedAt || new Date().toISOString();
  const redeemedBy =
    opts?.redeemedBy ||
    (isNoShowRecognition ? 'No-Show (+1 Day Auto-Recognition)' : 'NFC Reader Desk');
  const customerId = resolveCustomerIdFromBooking(bookingData);
  const bookingSource = normalizeBookingSourceLabel(
    bookingData.bookingSource,
    bookingData.paymentMethod
  );
  const hasExplicitAgent = Boolean(
    bookingData.agentId ||
      (bookingData.agentName && !/^ota\s*-/i.test(String(bookingData.agentName).trim())) ||
      bookingSource.startsWith('Agent') ||
      bookingSource.includes('Agent Referred')
  );
  const isWalkIn = Boolean(bookingData.isWalkIn) && !hasExplicitAgent;
  const hasAgent = !isWalkIn && hasExplicitAgent;
  const isOta = !isWalkIn && !hasAgent && bookingSource.startsWith('OTA');

  const gross = share.bandGross;
  const commissionPercent = share.commissionPercent;
  const commissionAmount = share.bandCommission;
  const netAmount = share.bandNet;
  const grossIDR = share.bandGrossIDR;
  const commIDR = share.bandCommIDR;
  const netIDR = share.bandNetIDR;
  const bookingDate = opts?.effectiveDate || bookingData.date || nowIso.split('T')[0];
  const rfidUid = opts?.rfidUid || bookingData.rfidUid || '';

  // 1. Update booking with per-band redeemed/no-show list & exact Pending vs Recognized revenue totals
  try {
    const bookingRef = doc(db, 'bookings', bookingId);
    const bookingSnap = await getDoc(bookingRef);
    if (bookingSnap.exists()) {
      const prev = bookingSnap.data() as Partial<Booking>;
      const prevRedeemedBands = Array.isArray(prev.redeemedBands)
        ? prev.redeemedBands.filter(Boolean)
        : [];
      const prevNoShowBands = Array.isArray(prev.noShowRecognizedBands)
        ? prev.noShowRecognizedBands.filter(Boolean)
        : [];

      const nextRedeemedBands = isNoShowRecognition
        ? prevRedeemedBands
        : Array.from(new Set([...prevRedeemedBands, share.bandBookingId]));
      const nextNoShowBands = isNoShowRecognition
        ? Array.from(new Set([...prevNoShowBands, share.bandBookingId]))
        : prevNoShowBands;

      const allRecognizedBands = Array.from(
        new Set([...nextRedeemedBands, ...nextNoShowBands])
      );

      // Recompute total recognized gross & net strictly from the recognized bands list
      let totalRecognizedGross = 0;
      let totalRecognizedNet = 0;
      for (const bbid of allRecognizedBands) {
        const s = calculateBandRevenueShare(bookingData, { bandBookingId: bbid });
        totalRecognizedGross += s.bandGross;
        totalRecognizedNet += s.bandNet;
      }
      totalRecognizedGross = Number(Math.min(share.bookingGross, totalRecognizedGross).toFixed(2));
      totalRecognizedNet = Number(totalRecognizedNet.toFixed(2));
      const pendingRevenueAmount = Number(
        Math.max(0, share.bookingGross - totalRecognizedGross).toFixed(2)
      );
      const allBandsRecognized = allRecognizedBands.length >= share.totalSlots;
      const allPhysicallyRedeemed = nextRedeemedBands.length >= share.totalSlots;

      await updateDoc(bookingRef, {
        redeemedBands: nextRedeemedBands,
        noShowRecognizedBands: nextNoShowBands,
        redeemedAmount: totalRecognizedGross,
        redeemedNetAmount: totalRecognizedNet,
        pendingRevenueAmount,
        revenueStatus: allBandsRecognized
          ? allPhysicallyRedeemed
            ? 'redeemed'
            : 'no_show_recognized'
          : 'partial_redeemed',
        ...(isNoShowRecognition
          ? {}
          : {
              redeemed: allPhysicallyRedeemed,
              redeemedAt: prev?.redeemedAt || nowIso,
              redeemedBy: prev?.redeemedBy || redeemedBy,
            }),
        agentCommissionStatus:
          (prev as any)?.agentPayoutStatus === 'paid' ? 'paid' : 'earned',
        accountingSynced: true,
        accountingRevenueRecognized: true,
        updatedAt: serverTimestamp(),
      });
    }
  } catch {
    // ignore if virtual POS booking
  }

  // Clean up any legacy whole-booking accounting entries so only per-band entries exist
  if (entryKey !== bookingId) {
    deleteDoc(doc(db, 'accounting_entries', `je_${bookingId}`)).catch(() => {});
    deleteDoc(doc(db, 'accounting_transactions', `tx_in_${bookingId}`)).catch(() => {});
    deleteDoc(doc(db, 'accounting_transactions', `tx_comm_${bookingId}`)).catch(() => {});
    deleteDoc(doc(db, 'accounting_bills', `bill_comm_${bookingId}`)).catch(() => {});
  }

  if (gross <= 0) {
    return { ok: true, bookingId, bandBookingId: entryKey, grossIDR: 0, netIDR: 0 };
  }

  const taxRate = 0.11;
  const tax = Number((gross - gross / (1 + taxRate)).toFixed(2));
  const netRevenueBeforeComm = Number((gross - tax).toFixed(2));
  const recognitionTag = isNoShowRecognition ? 'No-Show (+1 Day)' : 'Band Redeemed';

  const lines: Array<{
    accountCode: string;
    accountName: string;
    debit: number;
    credit: number;
  }> = [
    {
      accountCode: '1010',
      accountName: 'Cash & Settlement Clearing (Net After Commission)',
      debit: netAmount,
      credit: 0,
    },
  ];
  if (commissionAmount > 0) {
    lines.push({
      accountCode: '5100',
      accountName: hasAgent
        ? `Agent Commission Expense (${bookingData.agentName || 'Agent'} @ ${commissionPercent}%)`
        : `OTA Channel Commission (${commissionPercent}%)`,
      debit: commissionAmount,
      credit: 0,
    });
  }
  lines.push({
    accountCode: bookingSource.includes('POS') ? '4100' : '4000',
    accountName: bookingSource.includes('POS')
      ? `Walk-In & On-Site POS Revenue (${recognitionTag})`
      : `Tour, Activity, Meal & Rental Sales Revenue (${recognitionTag})`,
    debit: 0,
    credit: netRevenueBeforeComm,
  });
  if (tax > 0) {
    lines.push({
      accountCode: '2200',
      accountName: 'VAT & Service Tax Payable (11%)',
      debit: 0,
      credit: tax,
    });
  }

  // Compute real per-band Cost of Goods Sold (COGS) from bookedItems, booking.cogsIDR, or source tour
  let totalBookingCogsIDR = 0;
  if (Array.isArray(bookingData.bookedItems) && bookingData.bookedItems.length > 0) {
    totalBookingCogsIDR = bookingData.bookedItems.reduce(
      (sum, bi) => sum + Math.max(0, Number((bi as any).cogsIDR || 0)) * Math.max(1, Number(bi.quantity || 1)),
      0
    );
  }
  if (totalBookingCogsIDR <= 0 && Number((bookingData as any).cogsIDR || 0) > 0) {
    totalBookingCogsIDR = Number((bookingData as any).cogsIDR || 0);
  }
  if (
    totalBookingCogsIDR <= 0 &&
    bookingData.tourId &&
    bookingData.tourId !== 'pos-walkin'
  ) {
    try {
      const tourSnap = await getDoc(doc(db, 'tours', bookingData.tourId));
      if (tourSnap.exists()) {
        const unitCogs = Number((tourSnap.data() as any)?.cogsIDR || 0);
        if (unitCogs > 0) {
          totalBookingCogsIDR = unitCogs * Math.max(1, share.totalSlots);
        }
      }
    } catch {
      // non-blocking
    }
  }
  const shareRatio =
    share.bookingGross > 0
      ? share.bandGross / share.bookingGross
      : 1 / Math.max(1, share.totalSlots);
  const bandCogsIDR = Math.round(totalBookingCogsIDR * shareRatio);
  const isEntryInIDR = grossIDR === Math.round(gross) || gross >= 50000;
  const bandCogs = isEntryInIDR
    ? bandCogsIDR
    : Number((bandCogsIDR / 15500).toFixed(2));

  if (bandCogs > 0) {
    lines.push(
      {
        accountCode: '5000',
        accountName: 'Cost of Goods Sold (COGS — Product & Operations Cost)',
        debit: bandCogs,
        credit: 0,
      },
      {
        accountCode: '1300',
        accountName: 'Operational Inventory & Supplier Cost Clearing',
        debit: 0,
        credit: bandCogs,
      }
    );
  }

  const totalDebit = Number(lines.reduce((s, l) => s + l.debit, 0).toFixed(2));
  const totalCredit = Number(lines.reduce((s, l) => s + l.credit, 0).toFixed(2));

  // 2. Post idempotent PER-BAND Double-Entry Journal Entry (`je_{bookingId}-{suffix}`)
  await setDoc(
    doc(db, 'accounting_entries', `je_${entryKey}`),
    {
      referenceId: share.bandCode.replace(/^#/, 'BND-'),
      bookingId,
      bandBookingId: share.bandBookingId,
      bandCode: share.bandCode,
      bandSuffix: share.bandSuffix,
      slotIndex: share.slotIndex,
      slotLabel: share.slotLabel,
      guestType: share.guestType,
      totalBookingSlots: share.totalSlots,
      recognitionScope: 'band',
      customerId,
      rfidUid,
      sourceModule: isOta
        ? 'OTA'
        : hasAgent
        ? 'Agent'
        : bookingSource.includes('POS')
        ? 'POS'
        : 'Booking',
      recognitionTrigger: isNoShowRecognition ? 'no_show_after_1_day' : 'band_redeemed',
      redeemedAt: nowIso,
      redeemedItemName:
        opts?.redeemedItemName || bookingData.tourTitle || recognitionTag,
      bookingSource,
      isWalkIn,
      agentId: bookingData.agentId || null,
      agentName: bookingData.agentName || null,
      commissionRatePercent: commissionPercent,
      commissionAmount,
      netAmount,
      description: `[${recognitionTag} ${share.bandCode} · ${share.slotLabel}] ${
        bookingData.tourTitle || 'Booking'
      } — ${bookingData.customerData?.fullName || 'Guest'} (${customerId} · Band Gross: ${gross}, Comm: ${commissionPercent}% / ${commissionAmount}, Band Net: ${netAmount})`,
      date: bookingDate,
      grossAmount: gross,
      bookingTotalAmount: share.bookingGross,
      netRevenue: netRevenueBeforeComm,
      taxAmount: tax,
      cogsAmount: bandCogs,
      cogsAmountIDR: bandCogsIDR,
      netMargin: Number((netRevenueBeforeComm - commissionAmount - bandCogs).toFixed(2)),
      tourId: bookingData.tourId || '',
      tourTitle: bookingData.tourTitle || '',
      department: 'Tour & Activity Operations',
      lines,
      totalDebit,
      totalCredit,
      status: 'posted',
      updatedAt: serverTimestamp(),
    },
    { merge: true }
  );

  // 3. Post incoming PER-BAND revenue transaction to Accounting Banking & Journal
  const pmLower = String(bookingData.paymentMethod || '').toLowerCase();
  const isCashOrBand =
    pmLower.includes('cash') ||
    pmLower.includes('rfid') ||
    pmLower.includes('nfc') ||
    pmLower.includes('band');
  await setDoc(
    doc(db, 'accounting_transactions', `tx_in_${entryKey}`),
    {
      date: bookingDate,
      account: isCashOrBand
        ? 'Cash on Hand / Counter Desk'
        : hasAgent || isOta
        ? 'Agent & OTA Settlement Clearing'
        : 'Bank Operating Account (BCA)',
      category: hasAgent
        ? 'Agent Referral Band Revenue'
        : isWalkIn
        ? 'Walk-In Band Revenue'
        : isNoShowRecognition
        ? 'No-Show (+1 Day) Band Revenue'
        : 'Redeemed Band Revenue',
      description: `${recognitionTag} ${share.bandCode} (${share.slotLabel}) — ${
        bookingData.customerData?.fullName || 'Guest'
      } [${customerId}]`,
      reference: share.bandCode.replace(/^#/, 'BND-'),
      bookingId,
      bandBookingId: share.bandBookingId,
      bandCode: share.bandCode,
      slotLabel: share.slotLabel,
      customerId,
      agentId: bookingData.agentId || null,
      agentName: bookingData.agentName || null,
      grossAmountIDR: grossIDR,
      commissionPercent,
      commissionAmountIDR: commIDR,
      netAmountIDR: netIDR,
      amountIDR: grossIDR,
      type: 'incoming',
      status: 'reconciled',
      sourceModule: 'Booking',
      isUserCreated: true,
      updatedAt: serverTimestamp(),
    },
    { merge: true }
  );

  if (commIDR > 0) {
    const paidCommissionBands = Array.isArray((bookingData as any).paidCommissionBands)
      ? (bookingData as any).paidCommissionBands
      : [];
    const isCommissionAlreadyPaidOut =
      (bookingData as any).agentPayoutStatus === 'paid' ||
      paidCommissionBands.includes(share.bandBookingId);

    await setDoc(
      doc(db, 'accounting_transactions', `tx_comm_${entryKey}`),
      {
        date: bookingDate,
        account: 'Agent & OTA Settlement Clearing',
        category: 'Agent & Partner Commission',
        description: `Commission (${commissionPercent}%) on ${recognitionTag} ${share.bandCode} (${share.slotLabel}) — ${
          bookingData.agentName || bookingSource
        } (${bookingData.customerData?.fullName || 'Guest'})`,
        reference: `COM-${share.bandCode.replace(/^#/, '')}`,
        bookingId,
        bandBookingId: share.bandBookingId,
        bandCode: share.bandCode,
        customerId,
        agentId: bookingData.agentId || null,
        agentName: bookingData.agentName || bookingSource,
        amountIDR: commIDR,
        type: 'outgoing',
        status: 'reconciled',
        sourceModule: 'Booking',
        isUserCreated: true,
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );
    await setDoc(
      doc(db, 'accounting_bills', `bill_comm_${entryKey}`),
      {
        billNumber: `COM-${share.bandCode.replace(/^#/, '')}`,
        vendorName: bookingData.agentName
          ? `${bookingData.agentName}${
              bookingData.agentAgencyName ? ` (${bookingData.agentAgencyName})` : ''
            }`
          : bookingSource,
        vendorCategory: 'Agent Commission',
        date: bookingDate,
        dueDate: bookingDate,
        status: isCommissionAlreadyPaidOut ? 'paid' : 'open',
        description: `Agent Commission (${commissionPercent}%) on ${recognitionTag} ${share.bandCode} (${share.slotLabel}) — Guest: ${
          bookingData.customerData?.fullName || 'Guest'
        }`,
        amountIDR: commIDR,
        paidAmountIDR: isCommissionAlreadyPaidOut ? commIDR : 0,
        bookingId,
        bandBookingId: share.bandBookingId,
        bandCode: share.bandCode,
        customerId,
        agentId: bookingData.agentId || null,
        commissionPercent,
        grossBookingIDR: grossIDR,
        recognitionTrigger: isNoShowRecognition ? 'no_show_after_1_day' : 'band_redeemed',
        isUserCreated: true,
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );
  } else {
    deleteDoc(doc(db, 'accounting_transactions', `tx_comm_${entryKey}`)).catch(() => {});
    deleteDoc(doc(db, 'accounting_bills', `bill_comm_${entryKey}`)).catch(() => {});
  }

  return { ok: true, bookingId, bandBookingId: entryKey, grossIDR, netIDR, cogsAmountIDR: bandCogsIDR };
}

/**
 * Shared atomic inventory deduction helper across Website, Manual Booking, OTA Import & POS.
 * - Decrements physical `stockCount` (clamped >= 0) on `rentals` & `merchandise`.
 * - Increments `bookedCount` on `inventory/{tourId}_{date}_{timeSlot}` for Tour seat capacity.
 * - Idempotent via `bookings/{id}.inventoryDeducted` so retries never double-deduct.
 */
export async function deductInventoryForBooking(
  booking: Partial<Booking> & { id?: string },
  opts?: { skipTourSeats?: boolean; force?: boolean }
): Promise<{ deductedItems: number; reservedTourSeats: number }> {
  if (!opts?.force && (booking as any)?.inventoryDeducted === true) {
    return { deductedItems: 0, reservedTourSeats: 0 };
  }

  const totalPax = Math.max(
    1,
    Number(booking.participants?.adults || 0) + Number(booking.participants?.children || 0)
  );
  const defaultDate = String(booking.date || new Date().toISOString().split('T')[0]).slice(0, 10);
  const defaultSlot = String(booking.timeSlot || (booking as any).time || 'daily').trim() || 'daily';

  const items =
    Array.isArray(booking.bookedItems) && booking.bookedItems.length > 0
      ? booking.bookedItems
      : booking.tourId && booking.tourId !== 'pos-walkin'
      ? [
          {
            id: booking.tourId,
            itemId: booking.tourId,
            category: 'tour' as const,
            title: booking.tourTitle || 'Tour',
            quantity: totalPax,
            unitPrice: 0,
            subtotal: 0,
            date: defaultDate,
            timeSlot: defaultSlot,
          },
        ]
      : [];

  let deductedItems = 0;
  let reservedTourSeats = 0;

  for (const item of items) {
    const qty = Math.max(1, Number(item.quantity || 1));
    const rawId = String(item.itemId || item.id || '').trim();
    if (!rawId || rawId === 'pos-walkin') continue;

    if (item.category === 'rental' || item.category === 'merchandise') {
      const colName = item.category === 'rental' ? 'rentals' : 'merchandise';
      const cleanDocId = rawId.replace(/^(rental_|rentals_|merch_|merchandise_)/, '');
      if (!cleanDocId) continue;
      try {
        const prodRef = doc(db, colName, cleanDocId);
        await runTransaction(db, async (tx) => {
          const snap = await tx.get(prodRef);
          if (!snap.exists()) return;
          const data = snap.data() as any;
          if (typeof data.stockCount === 'number' && !Number.isNaN(data.stockCount)) {
            tx.update(prodRef, {
              stockCount: Math.max(0, data.stockCount - qty),
              updatedAt: serverTimestamp(),
            });
            deductedItems += qty;
          }
        });
      } catch (err) {
        console.warn(`[InventorySync] Failed to deduct stock for ${colName}/${cleanDocId}:`, err);
      }
    } else if (!opts?.skipTourSeats && item.category === 'tour') {
      const cleanTourId = rawId.replace(/^tour_/, '');
      const dateKey = String(item.date || defaultDate).slice(0, 10);
      const slotKey = String(item.timeSlot || defaultSlot).trim() || 'daily';
      const invId = `${cleanTourId}_${dateKey}_${slotKey}`;
      try {
        let maxCap = 50;
        const tourSnap = await getDoc(doc(db, 'tours', cleanTourId)).catch(() => null);
        if (tourSnap?.exists()) {
          const td = tourSnap.data() as any;
          maxCap = Number((slotKey !== 'daily' && td.slotCapacity) || td.maxCapacity || 50);
        }
        const invRef = doc(db, 'inventory', invId);
        await runTransaction(db, async (tx) => {
          const invSnap = await tx.get(invRef);
          if (invSnap.exists()) {
            const cur = Number((invSnap.data() as any).bookedCount || 0);
            tx.update(invRef, {
              bookedCount: Math.max(0, cur + qty),
              updatedAt: serverTimestamp(),
            });
          } else {
            tx.set(invRef, {
              tourId: cleanTourId,
              date: dateKey,
              timeSlot: slotKey,
              bookedCount: qty,
              maxCapacity: maxCap,
              updatedAt: serverTimestamp(),
            });
          }
        });
        reservedTourSeats += qty;
      } catch (err) {
        console.warn(`[InventorySync] Failed to reserve tour seats for ${invId}:`, err);
      }
    }
  }

  if (booking.id) {
    await setDoc(
      doc(db, 'bookings', booking.id),
      {
        inventoryDeducted: true,
        inventoryDeductedAt: serverTimestamp(),
      },
      { merge: true }
    ).catch(() => {});
  }

  return { deductedItems, reservedTourSeats };
}

/**
 * Shared atomic inventory release helper when a booking is cancelled.
 * Restores physical `stockCount` on `rentals`/`merchandise` and releases `inventory` seats.
 * Idempotent via `bookings/{id}.inventoryReleased`.
 */
export async function releaseInventoryForBooking(
  booking: Partial<Booking> & { id: string }
): Promise<{ releasedItems: number; releasedTourSeats: number }> {
  if (!booking.id) return { releasedItems: 0, releasedTourSeats: 0 };
  if ((booking as any).inventoryReleased === true) {
    return { releasedItems: 0, releasedTourSeats: 0 };
  }

  try {
    const liveSnap = await getDoc(doc(db, 'bookings', booking.id));
    if (liveSnap.exists() && (liveSnap.data() as any)?.inventoryReleased === true) {
      return { releasedItems: 0, releasedTourSeats: 0 };
    }
  } catch {
    // continue with passed booking object
  }

  const totalPax = Math.max(
    1,
    Number(booking.participants?.adults || 0) + Number(booking.participants?.children || 0)
  );
  const defaultDate = String(booking.date || new Date().toISOString().split('T')[0]).slice(0, 10);
  const defaultSlot = String(booking.timeSlot || (booking as any).time || 'daily').trim() || 'daily';

  const items =
    Array.isArray(booking.bookedItems) && booking.bookedItems.length > 0
      ? booking.bookedItems
      : booking.tourId && booking.tourId !== 'pos-walkin'
      ? [
          {
            id: booking.tourId,
            itemId: booking.tourId,
            category: 'tour' as const,
            title: booking.tourTitle || 'Tour',
            quantity: totalPax,
            unitPrice: 0,
            subtotal: 0,
            date: defaultDate,
            timeSlot: defaultSlot,
          },
        ]
      : [];

  let releasedItems = 0;
  let releasedTourSeats = 0;

  for (const item of items) {
    const qty = Math.max(1, Number(item.quantity || 1));
    const rawId = String(item.itemId || item.id || '').trim();
    if (!rawId || rawId === 'pos-walkin') continue;

    if (item.category === 'rental' || item.category === 'merchandise') {
      const colName = item.category === 'rental' ? 'rentals' : 'merchandise';
      const cleanDocId = rawId.replace(/^(rental_|rentals_|merch_|merchandise_)/, '');
      if (!cleanDocId) continue;
      try {
        const prodRef = doc(db, colName, cleanDocId);
        await runTransaction(db, async (tx) => {
          const snap = await tx.get(prodRef);
          if (!snap.exists()) return;
          const data = snap.data() as any;
          if (typeof data.stockCount === 'number' && !Number.isNaN(data.stockCount)) {
            tx.update(prodRef, {
              stockCount: data.stockCount + qty,
              updatedAt: serverTimestamp(),
            });
            releasedItems += qty;
          }
        });
      } catch (err) {
        console.warn(`[InventorySync] Failed to release stock for ${colName}/${cleanDocId}:`, err);
      }
    } else if (item.category === 'tour') {
      const cleanTourId = rawId.replace(/^tour_/, '');
      const dateKey = String(item.date || defaultDate).slice(0, 10);
      const slotKey = String(item.timeSlot || defaultSlot).trim() || 'daily';
      const invId = `${cleanTourId}_${dateKey}_${slotKey}`;
      try {
        const invRef = doc(db, 'inventory', invId);
        await runTransaction(db, async (tx) => {
          const invSnap = await tx.get(invRef);
          if (!invSnap.exists()) return;
          const cur = Number((invSnap.data() as any).bookedCount || 0);
          tx.update(invRef, {
            bookedCount: Math.max(0, cur - qty),
            updatedAt: serverTimestamp(),
          });
          releasedTourSeats += qty;
        });
      } catch (err) {
        console.warn(`[InventorySync] Failed to release tour seats for ${invId}:`, err);
      }
    }
  }

  await setDoc(
    doc(db, 'bookings', booking.id),
    {
      inventoryReleased: true,
      inventoryReleasedAt: serverTimestamp(),
    },
    { merge: true }
  ).catch(() => {});

  return { releasedItems, releasedTourSeats };
}

/**
 * Records incremental Band Point Top-Ups, Cashless Purchases, POS Float Settlements,
 * or Point Balance Withdrawals in Accounting Ledger with zero double-counting:
 * - `topup`: Credits Guest Prepaid Float (`RFID Wristband Cashless Float`, incoming)
 * - `withdrawal`: Debits Guest Prepaid Float on band return/refund (outgoing)
 * - `float_settlement`: Debits Guest Prepaid Float when POS creates a booking paid by Band (outgoing)
 * - `purchase_revenue`: Station Scan & Pay purchase -> Debits Guest Prepaid Float (outgoing) AND
 *   records Earned On-Site Revenue (`Cash on Hand / Counter Desk`, incoming) + balanced Journal Entry.
 */
export async function recordNfcLedgerEvent(params: {
  id: string;
  bookingId?: string;
  bandCode?: string;
  guestName?: string;
  kind: 'topup' | 'purchase_revenue' | 'float_settlement' | 'withdrawal';
  amountIDR: number;
  description: string;
  account?: string;
}) {
  const amt = Math.max(0, Math.round(Number(params.amountIDR || 0)));
  if (amt <= 0) return;

  const today = new Date().toISOString().split('T')[0];
  const refCode = params.bandCode || params.id.slice(-8).toUpperCase();

  if (params.kind === 'topup') {
    await setDoc(
      doc(db, 'accounting_transactions', params.id),
      {
        date: today,
        account: 'RFID Wristband Cashless Float',
        category: 'NFC Wristband Points Top-Up',
        description: params.description,
        reference: refCode,
        bookingId: params.bookingId || null,
        amountIDR: amt,
        type: 'incoming',
        status: 'reconciled',
        sourceModule: 'RFID_Wallet',
        isUserCreated: true,
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );
    return;
  }

  if (params.kind === 'withdrawal' || params.kind === 'float_settlement') {
    await setDoc(
      doc(db, 'accounting_transactions', params.id),
      {
        date: today,
        account: 'RFID Wristband Cashless Float',
        category:
          params.kind === 'withdrawal'
            ? 'NFC Point Balance Withdrawal'
            : 'NFC Float Settlement (POS Band Spend)',
        description: params.description,
        reference: refCode,
        bookingId: params.bookingId || null,
        amountIDR: amt,
        type: 'outgoing',
        status: 'reconciled',
        sourceModule: 'RFID_Wallet',
        isUserCreated: true,
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );
    return;
  }

  // `purchase_revenue`: Station Scan & Pay / Band Reader cashless purchase
  // 1) Deduct from RFID Wristband Cashless Float (reduces guest prepaid liability)
  await setDoc(
    doc(db, 'accounting_transactions', `${params.id}_float`),
    {
      date: today,
      account: 'RFID Wristband Cashless Float',
      category: 'NFC Float Settlement (Coins Spent)',
      description: `Float Settlement: ${params.description}`,
      reference: refCode,
      bookingId: params.bookingId || null,
      amountIDR: amt,
      type: 'outgoing',
      status: 'reconciled',
      sourceModule: 'RFID_Wallet',
      isUserCreated: true,
      updatedAt: serverTimestamp(),
    },
    { merge: true }
  );

  // 2) Recognize earned On-Site Cashless Revenue
  await setDoc(
    doc(db, 'accounting_transactions', params.id),
    {
      date: today,
      account: params.account || 'Cash on Hand / Counter Desk',
      category: 'NFC On-Site Cashless Revenue',
      description: params.description,
      reference: refCode,
      bookingId: params.bookingId || null,
      amountIDR: amt,
      type: 'incoming',
      status: 'reconciled',
      sourceModule: 'POS',
      isUserCreated: true,
      updatedAt: serverTimestamp(),
    },
    { merge: true }
  );

  // 3) Balanced Double-Entry Journal Entry (Debit 2010 Float Liability, Credit 4100 Revenue + 2200 VAT)
  const taxIDR = Math.round(amt - amt / 1.11);
  const netRevIDR = Math.max(0, amt - taxIDR);
  await setDoc(
    doc(db, 'accounting_entries', `je_${params.id}`),
    {
      referenceId: refCode,
      date: today,
      sourceModule: 'POS',
      description: params.description,
      grossAmount: amt,
      netRevenue: netRevIDR,
      taxAmount: taxIDR,
      status: 'posted',
      lines: [
        {
          accountCode: '2010',
          accountName: 'RFID Wristband Cashless Float (Prepaid Liability Settled)',
          debitIDR: amt,
          creditIDR: 0,
        },
        {
          accountCode: '4100',
          accountName: 'On-Site NFC Cashless POS Revenue',
          debitIDR: 0,
          creditIDR: netRevIDR,
        },
        ...(taxIDR > 0
          ? [
              {
                accountCode: '2200',
                accountName: 'VAT / PPN Payable (11%)',
                debitIDR: 0,
                creditIDR: taxIDR,
              },
            ]
          : []),
      ],
      updatedAt: serverTimestamp(),
    },
    { merge: true }
  );
}

interface PluginContextType {
  pluginSettings: PluginSettingsConfig;
  isPluginEnabled: (id: PluginId) => boolean;
  togglePlugin: (id: PluginId, enabled?: boolean) => Promise<void>;
  updatePluginSettings: (partial: Partial<PluginSettingsConfig>) => Promise<void>;
  syncCoreBookingsToPlugins: (bookings: Booking[], tours?: Tour[]) => Promise<{
    accountingPosted: number;
    crmSynced: number;
    rfidConverted: number;
  }>;
  convertBookingToRfid: (
    booking: Partial<Booking> & { id: string },
    options?: {
      walletTopUp?: number;
      extraItems?: string[];
      lockerNumber?: string;
      customRfidUid?: string;
    }
  ) => Promise<{ rfidUid: string; customerId: string; entitlements: RfidEntitlementItem[] }>;
  postJournalEntryFromEvent: (payload: {
    referenceId: string;
    sourceModule: 'Booking' | 'POS' | 'RFID' | 'OTA' | 'Manual';
    bookingSource?: string;
    description: string;
    grossAmount: number;
    commissionAmount?: number;
    cogsAmount?: number;
    taxAmount?: number;
    tourId?: string;
    tourTitle?: string;
    department?: string;
    date?: string;
  }) => Promise<void>;
  isSyncingPlugins: boolean;
  lastSyncSummary: string | null;
}

const PluginContext = createContext<PluginContextType>({
  pluginSettings: DEFAULT_PLUGIN_SETTINGS,
  isPluginEnabled: () => true,
  togglePlugin: async () => {},
  updatePluginSettings: async () => {},
  syncCoreBookingsToPlugins: async () => ({
    accountingPosted: 0,
    crmSynced: 0,
    rfidConverted: 0,
  }),
  convertBookingToRfid: issueRfidAndSyncBookingToLedger,
  postJournalEntryFromEvent: async () => {},
  isSyncingPlugins: false,
  lastSyncSummary: null,
});

export const usePlugins = () => useContext(PluginContext);

export function PluginProvider({ children }: { children: React.ReactNode }) {
  const [pluginSettings, setPluginSettings] = useState<PluginSettingsConfig>(() => {
    if (typeof window !== 'undefined') {
      try {
        const cached = localStorage.getItem('bali_enterprise_plugin_settings');
        if (cached) {
          return { ...DEFAULT_PLUGIN_SETTINGS, ...JSON.parse(cached) };
        }
      } catch (e) {}
    }
    return DEFAULT_PLUGIN_SETTINGS;
  });
  const [isSyncingPlugins, setIsSyncingPlugins] = useState(false);
  const [lastSyncSummary, setLastSyncSummary] = useState<string | null>(null);

  useEffect(() => {
    const docRef = doc(db, 'settings', 'plugins');
    const unsub = onSnapshot(
      docRef,
      (snap) => {
        if (snap.exists()) {
          const data = snap.data() as Partial<PluginSettingsConfig>;
          const merged: PluginSettingsConfig = {
            ...DEFAULT_PLUGIN_SETTINGS,
            ...data,
            enabledPlugins: {
              ...DEFAULT_PLUGIN_SETTINGS.enabledPlugins,
              ...(data.enabledPlugins || {}),
            },
          };
          setPluginSettings(merged);
          try {
            localStorage.setItem('bali_enterprise_plugin_settings', JSON.stringify(merged));
          } catch (e) {}
        }
      },
      (err) => {
        console.warn('[PluginContext] Using local plugin registry fallback:', err.message);
      }
    );
    return () => unsub();
  }, []);

  const isPluginEnabled = useCallback(
    (id: PluginId) => {
      return pluginSettings.enabledPlugins?.[id] ?? true;
    },
    [pluginSettings.enabledPlugins]
  );

  const togglePlugin = async (id: PluginId, explicitState?: boolean) => {
    const nextEnabled = explicitState !== undefined ? explicitState : !isPluginEnabled(id);
    const updated: PluginSettingsConfig = {
      ...pluginSettings,
      enabledPlugins: {
        ...pluginSettings.enabledPlugins,
        [id]: nextEnabled,
      },
    };
    setPluginSettings(updated);
    try {
      localStorage.setItem('bali_enterprise_plugin_settings', JSON.stringify(updated));
      await setDoc(doc(db, 'settings', 'plugins'), updated, { merge: true });
    } catch (e) {
      console.warn('[PluginContext] Saved plugin state locally:', e);
    }
  };

  const updatePluginSettings = async (partial: Partial<PluginSettingsConfig>) => {
    const updated: PluginSettingsConfig = {
      ...pluginSettings,
      ...partial,
    };
    setPluginSettings(updated);
    try {
      localStorage.setItem('bali_enterprise_plugin_settings', JSON.stringify(updated));
      await setDoc(doc(db, 'settings', 'plugins'), updated, { merge: true });
    } catch (e) {
      console.warn('[PluginContext] Saved plugin settings locally:', e);
    }
  };

  const postJournalEntryFromEvent = async (payload: {
    referenceId: string;
    sourceModule: 'Booking' | 'POS' | 'RFID' | 'OTA' | 'Manual';
    bookingSource?: string;
    description: string;
    grossAmount: number;
    commissionAmount?: number;
    cogsAmount?: number;
    taxAmount?: number;
    tourId?: string;
    tourTitle?: string;
    department?: string;
    date?: string;
  }) => {
    if (!isPluginEnabled('accounting')) return;

    const gross = Number(payload.grossAmount || 0);
    if (gross <= 0) return;

    const taxRate = (pluginSettings.accountingConfig.taxRatePercent || 11) / 100;
    const tax =
      payload.taxAmount !== undefined
        ? Number(payload.taxAmount)
        : Number((gross - gross / (1 + taxRate)).toFixed(2));
    const commission = Number(payload.commissionAmount || 0);
    const cogs = Number(payload.cogsAmount || 0);
    const netRevenue = Number((gross - tax).toFixed(2));
    const cashReceived = Number((gross - commission).toFixed(2));

    const lines: Array<{
      accountCode: string;
      accountName: string;
      debit: number;
      credit: number;
    }> = [
      {
        accountCode: '1010',
        accountName: 'Cash & Settlement Clearing',
        debit: cashReceived,
        credit: 0,
      },
    ];

    if (commission > 0) {
      lines.push({
        accountCode: '5100',
        accountName: 'OTA & Partner Commission Expense',
        debit: commission,
        credit: 0,
      });
    }

    lines.push({
      accountCode: payload.sourceModule === 'POS' ? '4100' : '4000',
      accountName:
        payload.sourceModule === 'POS'
          ? 'On-Site POS, F&B & Merch Revenue'
          : 'Tour & Activity Sales Revenue',
      debit: 0,
      credit: netRevenue,
    });

    if (tax > 0) {
      lines.push({
        accountCode: '2200',
        accountName: 'VAT & Service Tax Payable (11%)',
        debit: 0,
        credit: tax,
      });
    }

    if (cogs > 0) {
      lines.push(
        {
          accountCode: '5000',
          accountName: 'Direct Tour COGS (Guides, Transport & Gear)',
          debit: cogs,
          credit: 0,
        },
        {
          accountCode: '2150',
          accountName: 'Accrued Guide & Supplier Payables',
          debit: 0,
          credit: cogs,
        }
      );
    }

    const totalDebit = Number(lines.reduce((s, l) => s + l.debit, 0).toFixed(2));
    const totalCredit = Number(lines.reduce((s, l) => s + l.credit, 0).toFixed(2));

    await addDoc(collection(db, 'accounting_entries'), {
      referenceId: payload.referenceId,
      sourceModule: payload.sourceModule,
      bookingSource: payload.bookingSource || payload.sourceModule,
      description: payload.description,
      date: payload.date || new Date().toISOString().split('T')[0],
      grossAmount: gross,
      netRevenue,
      taxAmount: tax,
      commissionAmount: commission,
      cogsAmount: cogs,
      netMargin: Number((netRevenue - commission - cogs).toFixed(2)),
      tourId: payload.tourId || '',
      tourTitle: payload.tourTitle || '',
      department: payload.department || 'Operations',
      lines,
      totalDebit,
      totalCredit,
      status: 'posted',
      createdAt: serverTimestamp(),
    });
  };

  const syncCoreBookingsToPlugins = async (bookings: Booking[], _tours?: Tour[]) => {
    setIsSyncingPlugins(true);
    let accountingPosted = 0;
    let crmSynced = 0;
    let rfidConverted = 0;

    try {
      // 1. Initialize standard Chart of Accounts with zero starting balances if empty
      const accountsSnap = await getDocs(collection(db, 'accounting_accounts'));
      if (accountsSnap.empty) {
        const defaultAccounts = [
          { code: '1010', name: 'Cash & Settlement Clearing', type: 'Asset', normalBalance: 'Debit', balance: 0 },
          { code: '1200', name: 'OTA & Agent Accounts Receivable', type: 'Asset', normalBalance: 'Debit', balance: 0 },
          { code: '2100', name: 'Unearned / Deferred Tour Revenue', type: 'Liability', normalBalance: 'Credit', balance: 0 },
          { code: '2150', name: 'Accrued Guide & Supplier Payables', type: 'Liability', normalBalance: 'Credit', balance: 0 },
          { code: '2200', name: 'VAT & Service Tax Payable (11%)', type: 'Liability', normalBalance: 'Credit', balance: 0 },
          { code: '2300', name: 'RFID Cashless Wallet Guest Liability', type: 'Liability', normalBalance: 'Credit', balance: 0 },
          { code: '4000', name: 'Tour, Activity, Meal & Rental Sales Revenue', type: 'Revenue', normalBalance: 'Credit', balance: 0 },
          { code: '4100', name: 'On-Site POS, F&B & Merch Revenue', type: 'Revenue', normalBalance: 'Credit', balance: 0 },
          { code: '5000', name: 'Direct Tour COGS (Guides, Transport & Gear)', type: 'COGS', normalBalance: 'Debit', balance: 0 },
          { code: '5100', name: 'OTA & Agent Commission Expense', type: 'Expense', normalBalance: 'Debit', balance: 0 },
        ];
        for (const acc of defaultAccounts) {
          await setDoc(doc(db, 'accounting_accounts', acc.code), {
            ...acc,
            updatedAt: serverTimestamp(),
          });
        }
      }

      // 2. Convert all active bookings across all sources into RFID Wristbands + Sync to Accounting & CRM
      const activeBookings = bookings.filter((b) => b.status !== 'cancelled').slice(0, 60);
      for (const booking of activeBookings) {
        await issueRfidAndSyncBookingToLedger(booking);
        rfidConverted++;
        accountingPosted++;
        crmSynced++;
      }

      setLastSyncSummary(
        `Converted ${rfidConverted} bookings into RFID wristbands & synced ${accountingPosted} entries to Accounting Ledger.`
      );
      return { accountingPosted, crmSynced, rfidConverted };
    } catch (err: any) {
      console.error('[PluginContext] Error syncing core bookings to plugins:', err);
      setLastSyncSummary(`Sync completed with local fallback.`);
      return { accountingPosted, crmSynced, rfidConverted };
    } finally {
      setIsSyncingPlugins(false);
    }
  };

  return (
    <PluginContext.Provider
      value={{
        pluginSettings,
        isPluginEnabled,
        togglePlugin,
        updatePluginSettings,
        syncCoreBookingsToPlugins,
        convertBookingToRfid: issueRfidAndSyncBookingToLedger,
        postJournalEntryFromEvent,
        isSyncingPlugins,
        lastSyncSummary,
      }}
    >
      {children}
    </PluginContext.Provider>
  );
}
