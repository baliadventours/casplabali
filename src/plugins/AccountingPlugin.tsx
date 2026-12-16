import React, { useState, useEffect, useMemo } from 'react';
import {
  collection,
  onSnapshot,
  doc,
  getDoc,
  setDoc,
  updateDoc,
  addDoc,
  deleteDoc,
  serverTimestamp,
  query,
  where,
  orderBy,
  limit,
} from 'firebase/firestore';
import { db, auth } from '../lib/firebase';
import { Booking, Tour, AgentProfile, UserProfile } from '../types';
import * as Icons from 'lucide-react';
import { canDirectDelete } from '../lib/rbac';
import { logSystemEvent } from '../lib/systemLogger';
import { DeleteRequestTarget } from '../components/Admin/DeleteRequestModal';
import {
  AccountingCurrency,
  AccountingItem,
  AccountingInvoice,
  AccountingBill,
  AccountingTransaction,
  AccountingBankAccount,
  AccountingJournalEntry,
  AccountingProductCategory,
  AccountingRevenueSummary,
  toIDR,
  getDefaultAccountingCurrency,
} from '../components/Admin/Accounting/accountingTypes';
import AccountingDashboard from '../components/Admin/Accounting/AccountingDashboard';
import AccountingItems from '../components/Admin/Accounting/AccountingItems';
import AccountingSales from '../components/Admin/Accounting/AccountingSales';
import AccountingPurchases from '../components/Admin/Accounting/AccountingPurchases';
import AccountingBanking from '../components/Admin/Accounting/AccountingBanking';
import AccountingReports from '../components/Admin/Accounting/AccountingReports';
import DepartmentalAccountingSuite from '../components/Admin/DepartmentalAccountingSuite';
import FixedAssetsDepreciation from '../components/Admin/FixedAssetsDepreciation';
import {
  calculateBandRevenueShare,
  recognizeBookingRevenueOnRedeem,
  resolveCustomerIdFromBooking,
} from './PluginContext';
import {
  buildGuestWristbandSlots,
  StoredWristbandDoc,
} from '../components/Admin/nfcHubHelpers';
import { evaluateBandRecognition } from '../lib/commissionEngine';

interface AccountingPluginProps {
  bookings: Booking[];
  tours: Tour[];
  currentUserProfile?: UserProfile | null;
  onRequestDelete?: (target: DeleteRequestTarget) => void;
}

type AccountingTopTab =
  | 'dashboard'
  | 'divisions'
  | 'assets'
  | 'sales'
  | 'purchases'
  | 'items'
  | 'banking'
  | 'reports';

const SIMULATED_GUEST_NAMES = [
  'lucas dubois',
  'oliver bennett',
  'hannah müller',
  'hannah mueller',
  'mia anderson',
  'alex rivera',
];

const SIMULATED_GUEST_EMAILS = new Set([
  'oliver.bennett@ukmail.co.uk',
  'hannah.mueller@berlin.de',
  'lucas.dubois@paris.fr',
  'mia.anderson@sydney.au',
  'alex.rivera@traveler.io',
]);

export function isSimulatedBookingRecord(b: any): boolean {
  const email = String(b?.customerData?.email || '').trim().toLowerCase();
  const name = String(b?.customerData?.fullName || '').trim().toLowerCase();
  const idLower = String(b?.id || '').toLowerCase();
  if (SIMULATED_GUEST_EMAILS.has(email)) return true;
  if (SIMULATED_GUEST_NAMES.some((n) => name.includes(n))) return true;
  if (idLower.includes('8rti3w')) return true;
  return false;
}

// Helper to detect legacy seeded bills from earlier versions
function isLegacySeededBill(b: any): boolean {
  const billNo = String(b.billNumber || '').toUpperCase();
  const vendor = String(b.vendorName || '').toLowerCase();
  const desc = String(b.description || '').toLowerCase();
  if (['BILL-7188', 'BILL-7102', 'BILL-7011', 'BILL-6944'].includes(billNo)) return true;
  if (
    vendor.includes('nusa penida catering') ||
    vendor.includes('pertamina marine fuel') ||
    vendor.includes('yamaha marine') ||
    vendor.includes('ksop sanur') ||
    vendor.includes('kesyahbandaran') ||
    vendor.includes('smarttag rfid') ||
    desc.includes('3,500 liters marine solar') ||
    desc.includes('retribusi dermaga') ||
    desc.includes('impeller replacement') ||
    desc.includes('8rti3w') ||
    SIMULATED_GUEST_NAMES.some((n) => desc.includes(n) || vendor.includes(n))
  ) {
    return true;
  }
  return false;
}

// Helper to detect legacy seeded catalog items from earlier versions
function isLegacySeededItem(item: any): boolean {
  if (item.isCustomUserItem === true) return false;
  const code = String(item.code || '').toUpperCase();
  const id = String(item.id || '');
  if (
    code.startsWith('WS-') ||
    code.startsWith('PKG-') ||
    code.startsWith('TKT-FB-') ||
    id.startsWith('caspla_') ||
    id.startsWith('ws_')
  ) {
    return true;
  }
  if (!item.isCustomUserItem) {
    return true;
  }
  return false;
}

// Helper to detect legacy seeded transactions (including TX-94812..94816, TX-19571, TX-20497, Lucas Dubois, GTJQ9VGA, etc.)
function isLegacySeededTransaction(tx: any): boolean {
  if (tx.isUserCreated === true) return false;
  const desc = String(tx.description || '').toLowerCase();
  const ref = String(tx.reference || '').toUpperCase();
  const cat = String(tx.category || '').toLowerCase();

  if (
    [
      'BILL-7188',
      'BILL-7102',
      'BILL-7011',
      'BILL-6944',
      'TX-94812',
      'TX-94813',
      'TX-94814',
      'TX-94815',
      'TX-94816',
      'TX-19571',
      'TX-20497',
    ].includes(ref)
  ) {
    return true;
  }

  // All legacy seeded transactions used TX-XXXXX reference numbers and lacked a bookingId or isUserCreated flag
  if (ref.startsWith('TX-') && !tx.isUserCreated) {
    return true;
  }

  if (
    SIMULATED_GUEST_NAMES.some((n) => desc.includes(n)) ||
    desc.includes('8rti3w') ||
    desc.includes('me8rti3w') ||
    desc.includes('gtjq9vga') ||
    desc.includes('da7664') ||
    desc.includes('manual top-up walk-in 1,000 pts') ||
    desc.includes('viator weekly net payout') ||
    desc.includes('nusa penida catering') ||
    desc.includes('pertamina marine') ||
    desc.includes('yamaha marine') ||
    desc.includes('ksop sanur') ||
    desc.includes('3,500 liters') ||
    cat === 'walk-in pier point sale' ||
    cat === 'ota channel settlement'
  ) {
    return true;
  }

  // If it is not linked to a booking and not a bill payment and not user-created, it's legacy seed data
  if (!tx.bookingId && !String(tx.id || '').startsWith('tx_pay_') && !tx.isUserCreated) {
    return true;
  }

  return false;
}

function isLegacySeededJournalEntry(je: any): boolean {
  const desc = String(je.description || '').toLowerCase();
  const ref = String(je.referenceId || '').toLowerCase();
  if (
    SIMULATED_GUEST_NAMES.some((n) => desc.includes(n)) ||
    desc.includes('8rti3w') ||
    ref.includes('8rti3w') ||
    desc.includes('gtjq9vga')
  ) {
    return true;
  }
  return false;
}

export default function AccountingPlugin({
  bookings,
  tours,
  currentUserProfile,
  onRequestDelete,
}: AccountingPluginProps) {
  const allowDirectDelete = canDirectDelete(currentUserProfile?.role, currentUserProfile?.email);
  const [activeTab, setActiveTab] = useState<AccountingTopTab>('dashboard');
  const [currency, setCurrency] = useState<AccountingCurrency>(() => getDefaultAccountingCurrency());
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncToast, setSyncToast] = useState<string | null>(null);

  useEffect(() => {
    const onCurrChange = () => {
      setCurrency(getDefaultAccountingCurrency());
    };
    window.addEventListener('site-currency-changed', onCurrChange);
    return () => window.removeEventListener('site-currency-changed', onCurrChange);
  }, []);

  // Live Firestore Collections
  const [customItems, setCustomItems] = useState<AccountingItem[]>([]);
  const [firestoreBills, setFirestoreBills] = useState<AccountingBill[]>([]);
  const [rawTransactions, setRawTransactions] = useState<AccountingTransaction[]>([]);
  const [rawJournalEntries, setRawJournalEntries] = useState<AccountingJournalEntry[]>([]);
  const [agents, setAgents] = useState<AgentProfile[]>([]);
  const [userAgents, setUserAgents] = useState<AgentProfile[]>([]);

  // Live Inventory Collections (Activities, Meals, Rentals, Merchandise, Add-Ons)
  const [activities, setActivities] = useState<any[]>([]);
  const [meals, setMeals] = useState<any[]>([]);
  const [rentals, setRentals] = useState<any[]>([]);
  const [merchandise, setMerchandise] = useState<any[]>([]);
  const [globalAddOns, setGlobalAddOns] = useState<any[]>([]);
  const [wristbands, setWristbands] = useState<StoredWristbandDoc[]>([]);

  // Purge any simulated bookings only when user holds direct delete permission (Manager/Boss)
  useEffect(() => {
    if (!allowDirectDelete) return;
    bookings.forEach((b) => {
      if (isSimulatedBookingRecord(b)) {
        deleteDoc(doc(db, 'bookings', b.id)).catch(() => {});
        deleteDoc(doc(db, 'rfid_wristbands', `rfid_${b.id}`)).catch(() => {});
        deleteDoc(doc(db, 'accounting_entries', `je_${b.id}`)).catch(() => {});
        deleteDoc(doc(db, 'accounting_transactions', `tx_in_${b.id}`)).catch(() => {});
        deleteDoc(doc(db, 'accounting_transactions', `tx_comm_${b.id}`)).catch(() => {});
        deleteDoc(doc(db, 'accounting_bills', `bill_comm_${b.id}`)).catch(() => {});
      }
    });
  }, [bookings, allowDirectDelete]);

  useEffect(() => {
    const unsubs = [
      onSnapshot(
        collection(db, 'accounting_items'),
        (snap) => {
          const validCustom: AccountingItem[] = [];
          snap.docs.forEach((d) => {
            const data = { id: d.id, ...(d.data() as any) };
            if (isLegacySeededItem(data)) {
              if (allowDirectDelete) deleteDoc(doc(db, 'accounting_items', d.id)).catch(() => {});
            } else {
              validCustom.push(data);
            }
          });
          setCustomItems(validCustom);
        },
        (err) => console.warn('accounting_items listener:', err)
      ),
      onSnapshot(
        collection(db, 'accounting_bills'),
        (snap) => {
          const validBills: AccountingBill[] = [];
          snap.docs.forEach((d) => {
            const data = { id: d.id, ...(d.data() as any) };
            if (isLegacySeededBill(data)) {
              if (allowDirectDelete) deleteDoc(doc(db, 'accounting_bills', d.id)).catch(() => {});
            } else {
              validBills.push(data);
            }
          });
          setFirestoreBills(validBills);
        },
        (err) => console.warn('accounting_bills listener:', err)
      ),
      onSnapshot(
        query(collection(db, 'accounting_transactions'), orderBy('date', 'desc'), limit(200)),
        (snap) => {
          const validTx: AccountingTransaction[] = [];
          snap.docs.forEach((d) => {
            const data = { id: d.id, ...(d.data() as any) };
            if (isLegacySeededTransaction(data)) {
              if (allowDirectDelete) deleteDoc(doc(db, 'accounting_transactions', d.id)).catch(() => {});
            } else {
              validTx.push(data);
            }
          });
          setRawTransactions(validTx);
        },
        (err) => console.warn('accounting_transactions listener:', err)
      ),
      onSnapshot(
        collection(db, 'accounting_entries'),
        (snap) => {
          const validJe: AccountingJournalEntry[] = [];
          snap.docs.forEach((d) => {
            const data = { id: d.id, ...(d.data() as any) };
            if (isLegacySeededJournalEntry(data)) {
              if (allowDirectDelete) deleteDoc(doc(db, 'accounting_entries', d.id)).catch(() => {});
            } else {
              validJe.push(data);
            }
          });
          setRawJournalEntries(validJe);
        },
        (err) => console.warn('accounting_entries listener:', err)
      ),
      onSnapshot(
        collection(db, 'agents'),
        (snap) => setAgents(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }))),
        (err) => console.warn('agents listener:', err)
      ),
      onSnapshot(
        query(collection(db, 'users'), where('role', '==', 'agent')),
        (snap) => {
          setUserAgents(
            snap.docs.map((d) => {
              const data = d.data() as any;
              return {
                id: d.id,
                name: data.displayName || data.name || data.email?.split('@')[0] || 'Agent',
                agencyName: data.companyName || data.agencyName || '',
                phone: data.whatsapp || data.phone || '',
                email: data.email || '',
                commissionType: data.commissionType || 'percentage',
                commissionRate: Number(data.commissionRate ?? 15),
                fixedCommissionPerProductIDR: Number(data.fixedCommissionPerProductIDR ?? 100000),
                customCommissionIDR: Number(data.customCommissionIDR ?? 0),
                tierMode: data.tierMode || 'auto',
                tierId: data.tierId || undefined,
                tierName: data.tierName || undefined,
                status: data.status || 'active',
              } as AgentProfile;
            })
          );
        },
        (err) => console.warn('agent users listener:', err)
      ),
      onSnapshot(
        collection(db, 'activities'),
        (snap) => setActivities(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }))),
        (err) => console.warn('activities listener:', err)
      ),
      onSnapshot(
        collection(db, 'meals'),
        (snap) => setMeals(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }))),
        (err) => console.warn('meals listener:', err)
      ),
      onSnapshot(
        collection(db, 'rentals'),
        (snap) => setRentals(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }))),
        (err) => console.warn('rentals listener:', err)
      ),
      onSnapshot(
        collection(db, 'merchandise'),
        (snap) => setMerchandise(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }))),
        (err) => console.warn('merchandise listener:', err)
      ),
      onSnapshot(
        collection(db, 'globalAddOns'),
        (snap) => setGlobalAddOns(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }))),
        (err) => console.warn('globalAddOns listener:', err)
      ),
      onSnapshot(
        query(collection(db, 'rfid_wristbands'), limit(1500)),
        (snap) => {
          setWristbands(
            snap.docs.map((d) => ({
              id: d.id,
              ...(d.data() as Omit<StoredWristbandDoc, 'id'>),
            }))
          );
        },
        (err) => console.warn('rfid_wristbands listener:', err)
      ),
    ];

    return () => unsubs.forEach((u) => u());
  }, []);

  // Merge standalone `agents` records with login-enabled `users` where role === 'agent'
  const unifiedAgents = useMemo<AgentProfile[]>(() => {
    const byId = new Map<string, AgentProfile>();
    const seenEmails = new Set<string>();
    const seenNames = new Set<string>();

    agents.forEach((a) => {
      byId.set(a.id, a);
      const emailKey = String(a.email || '').trim().toLowerCase();
      const nameKey = String(a.name || '').trim().toLowerCase();
      if (emailKey) seenEmails.add(emailKey);
      if (nameKey) seenNames.add(nameKey);
    });

    userAgents.forEach((ua) => {
      const emailKey = String(ua.email || '').trim().toLowerCase();
      const nameKey = String(ua.name || '').trim().toLowerCase();
      if (byId.has(ua.id)) return;
      if (emailKey && seenEmails.has(emailKey)) return;
      if (!emailKey && nameKey && seenNames.has(nameKey)) return;
      byId.set(ua.id, ua);
      if (emailKey) seenEmails.add(emailKey);
      if (nameKey) seenNames.add(nameKey);
    });

    return Array.from(byId.values());
  }, [agents, userAgents]);

  // Filter out simulated & cancelled bookings
  const validBookings = useMemo(
    () => (bookings || []).filter((b) => b.status !== 'cancelled' && !isSimulatedBookingRecord(b)),
    [bookings]
  );

  const validBookingIds = useMemo(
    () => new Set((bookings || []).filter((b) => !isSimulatedBookingRecord(b)).map((b) => b.id)),
    [bookings]
  );

  // Raw Firestore transactions/journals filtered for valid bookings (reconciled with redeemed bands below)
  const persistedNonBookingTransactions = useMemo<AccountingTransaction[]>(() => {
    return rawTransactions.filter((tx: any) => {
      if (isLegacySeededTransaction(tx)) return false;
      if (tx.bookingId && bookings.length > 0 && !validBookingIds.has(tx.bookingId)) {
        if (allowDirectDelete) deleteDoc(doc(db, 'accounting_transactions', tx.id)).catch(() => {});
        return false;
      }
      // Keep manual entries, bill/commission settlements, and RFID wallet top-ups separately from booking-derived inflows
      const isBookingAutoTx =
        Boolean(tx.bookingId) &&
        !tx.isUserCreated &&
        tx.sourceModule !== 'Commission_Settlement' &&
        tx.sourceModule !== 'RFID_Wallet' &&
        !String(tx.id || '').startsWith('tx_pay_');
      if (isBookingAutoTx) return false;
      return true;
    });
  }, [rawTransactions, validBookingIds, bookings.length, allowDirectDelete]);

  const persistedNonBookingJournals = useMemo<AccountingJournalEntry[]>(() => {
    return rawJournalEntries.filter((je: any) => {
      if (isLegacySeededJournalEntry(je)) return false;
      if (je.bookingId && bookings.length > 0 && !validBookingIds.has(je.bookingId)) {
        if (allowDirectDelete) deleteDoc(doc(db, 'accounting_entries', je.id)).catch(() => {});
        return false;
      }
      // Exclude stale whole-booking journals; per-band journals are strictly synchronized from redeemed bands
      if (je.bookingId) return false;
      return true;
    });
  }, [rawJournalEntries, validBookingIds, bookings.length, allowDirectDelete]);

  // 1. Compute Per-Band Recognized Invoices (Net Revenue & Commission = Redeemed Bands OR No-Show +1 Day ONLY)
  //    & Pending Revenue Invoices (Total Sales status = Pending Revenue & Pending Commission until redeemed or +1 day after no-show)
  const { invoices, pendingInvoices, revenueSummary, redeemedBandSlotsByBooking } = useMemo(() => {
    const redeemedList: AccountingInvoice[] = [];
    const pendingList: AccountingInvoice[] = [];
    const redeemedSlotsMap = new Map<
      string,
      Array<{
        booking: Booking;
        slotIndex: number;
        bandBookingId: string;
        bandCode: string;
        bandSuffix: string;
        slotLabel: string;
        guestType: 'Adult' | 'Child';
        bandDocId: string;
        uid?: string;
        shareRatio: number;
        recognitionTrigger: 'band_redeemed' | 'no_show_after_1_day';
        effectiveDate: string;
      }>
    >();

    let totalSalesGrossIDR = 0;
    let totalSalesCommissionIDR = 0;
    let totalSalesNetIDR = 0;
    let totalBandsCount = 0;
    let redeemedGrossIDR = 0;
    let redeemedCommissionIDR = 0;
    let redeemedNetRevenueIDR = 0;
    let redeemedBandsCount = 0;
    let noShowRecognizedBandsCount = 0;
    let pendingRevenueGrossIDR = 0;
    let pendingCommissionIDR = 0;
    let pendingRevenueNetIDR = 0;
    let pendingBandsCount = 0;
    let noShowPendingBandsCount = 0;

    // Live COGS lookup across all product collections so historical & live bookings reflect true unit costs
    const cogsById = new Map<string, number>();
    const cogsByTitle = new Map<string, number>();
    const registerCogs = (raw: any) => {
      const c = Math.max(0, Number(raw?.cogsIDR ?? raw?.purchasePriceIDR ?? 0));
      if (c <= 0) return;
      if (raw?.id) cogsById.set(String(raw.id), c);
      const t = String(raw?.title || raw?.name || '').trim().toLowerCase();
      if (t) cogsByTitle.set(t, c);
    };
    tours.forEach(registerCogs);
    activities.forEach(registerCogs);
    meals.forEach(registerCogs);
    rentals.forEach(registerCogs);
    merchandise.forEach(registerCogs);
    globalAddOns.forEach(registerCogs);
    customItems.forEach(registerCogs);

    const lookupUnitCogs = (id?: string, title?: string): number => {
      if (id) {
        const cleanId = String(id).replace(/^(tour_|activity_|meal_|rental_|rentals_|merch_|merchandise_)/, '');
        if (cogsById.has(cleanId)) return cogsById.get(cleanId)!;
        if (cogsById.has(String(id))) return cogsById.get(String(id))!;
      }
      if (title) {
        const key = title.trim().toLowerCase();
        if (cogsByTitle.has(key)) return cogsByTitle.get(key)!;
      }
      return 0;
    };

    const mapCategoryLabel = (cat?: string): AccountingProductCategory => {
      const c = (cat || '').toLowerCase();
      if (c.includes('activity')) return 'Activity';
      if (c.includes('meal') || c.includes('food')) return 'Meal';
      if (c.includes('rental')) return 'Rental';
      if (c.includes('merch')) return 'Merchandise';
      if (c.includes('addon')) return 'Add-On / Custom';
      return 'Tour Package';
    };

    validBookings.forEach((b) => {
      const slots = buildGuestWristbandSlots(b, wristbands);
      const totalSlots = Math.max(1, slots.length);
      const bookingDate = b.date || new Date().toISOString().split('T')[0];
      const bookingGrossIDR = toIDR(Number(b.totalAmount || 0));

      const dedupedBookedItems = Array.isArray(b.bookedItems)
        ? b.bookedItems.filter((bi, idx, arr) => {
            const key = `${(bi.category || '').toLowerCase()}::${(bi.title || '').trim().toLowerCase()}::${(bi.packageName || '').trim().toLowerCase()}`;
            return (
              arr.findIndex(
                (x) =>
                  `${(x.category || '').toLowerCase()}::${(x.title || '').trim().toLowerCase()}::${(x.packageName || '').trim().toLowerCase()}` ===
                  key
              ) === idx
            );
          })
        : [];

      const slotEvaluations = slots.map((s) => evaluateBandRecognition(b, s));
      const recognizedCountInBooking = slotEvaluations.filter((e) => e.isRecognized).length;

      slots.forEach((slot, sIdx) => {
        const rec = slotEvaluations[sIdx];
        const share = calculateBandRevenueShare(b, {
          slotIndex: slot.slotIndex,
          guestType: slot.guestType,
          bandSuffix: slot.suffix,
          bandBookingId: slot.bandBookingId,
          bandCode: slot.bandCode,
          slotLabel: slot.label,
        });

        const amountIDR = share.bandGrossIDR;
        const commIDR = share.bandCommIDR;
        const netIDR = share.bandNetIDR;
        const subtotal = Math.round(amountIDR / 1.11);
        const tax = amountIDR - subtotal;
        const shareRatio = share.bookingGross > 0 ? share.bandGross / share.bookingGross : 1 / totalSlots;

        let bookingCogsIDR = 0;
        if (dedupedBookedItems.length > 0) {
          bookingCogsIDR = dedupedBookedItems.reduce((sum, bi) => {
            const unitCogs =
              Math.max(0, Number((bi as any).cogsIDR || 0)) || lookupUnitCogs(bi.itemId || bi.id, bi.title);
            return sum + unitCogs * Math.max(1, Number(bi.quantity || 1));
          }, 0);
        }
        if (bookingCogsIDR <= 0 && Number((b as any).cogsIDR || 0) > 0) {
          bookingCogsIDR = Number((b as any).cogsIDR || 0);
        }
        if (bookingCogsIDR <= 0 && (b.tourId || b.tourTitle)) {
          bookingCogsIDR = lookupUnitCogs(b.tourId, b.tourTitle) * totalSlots;
        }
        const bandCogsIDR = Math.round(bookingCogsIDR * shareRatio);

        totalSalesGrossIDR += amountIDR;
        totalSalesCommissionIDR += commIDR;
        totalSalesNetIDR += netIDR;
        totalBandsCount += 1;

        const isBandRecognized = rec.isRecognized;
        const effectiveDate = rec.isNoShowMatured ? rec.effectiveRecognitionDate : bookingDate;

        const bandLineItems =
          dedupedBookedItems.length > 0
            ? dedupedBookedItems.map((bi) => {
                const fullSubIDR = toIDR(bi.subtotal || (bi.unitPrice || 0) * (bi.quantity || 1));
                const bandSubIDR = Math.round(fullSubIDR * shareRatio);
                return {
                  itemId: bi.itemId || bi.id,
                  category: mapCategoryLabel(bi.category),
                  description: `${bi.title}${bi.packageName ? ` (${bi.packageName})` : bi.subtitle ? ` (${bi.subtitle})` : ''} · ${slot.label}`,
                  quantity: 1,
                  unitPriceIDR: bandSubIDR,
                  totalPriceIDR: bandSubIDR,
                };
              })
            : [
                {
                  itemId: b.tourId || `item-${b.id.slice(0, 4)}`,
                  category: 'Tour Package' as AccountingProductCategory,
                  description: `${b.tourTitle || 'Booked Tour Package'} · ${slot.label}`,
                  quantity: 1,
                  unitPriceIDR: amountIDR,
                  totalPriceIDR: amountIDR,
                },
              ];

        const invRecord: AccountingInvoice = {
          id: `inv_${share.bandBookingId}`,
          invoiceNumber: `INV-${share.bandCode.replace(/^#/, '')}`,
          bookingId: b.id,
          bandBookingId: share.bandBookingId,
          bandCode: share.bandCode,
          slotLabel: share.slotLabel,
          revenueStatus: rec.isRedeemed
            ? 'redeemed'
            : rec.isNoShowMatured
            ? 'no_show_recognized'
            : rec.isNoShowPending
            ? 'no_show_pending'
            : 'pending_revenue',
          recognitionLabel: rec.badgeLabel,
          unlockDate: rec.unlockDate,
          bookingTotalIDR: bookingGrossIDR,
          redeemedBandsCount: recognizedCountInBooking,
          totalBandsCount: totalSlots,
          customerId: b.customerId || resolveCustomerIdFromBooking(b),
          customerName: b.customerData?.fullName || 'Guest Customer',
          customerEmail: b.customerData?.email || '',
          phone: b.customerData?.phone,
          country: b.customerData?.country || b.customerData?.nationality,
          date: effectiveDate,
          dueDate: effectiveDate,
          status:
            isBandRecognized &&
            (b.paymentStatus === 'paid' ||
              (!b.paymentStatus &&
                (b.status === 'confirmed' ||
                  b.status === 'completed' ||
                  b.status === 'no_show')))
              ? 'paid'
              : 'open',
          items: bandLineItems,
          subtotalIDR: subtotal,
          taxAmountIDR: tax,
          totalAmountIDR: amountIDR,
          isWalkIn: Boolean(b.isWalkIn) && !b.agentName && !b.agentId,
          agentId: b.agentId || null,
          agentName: b.agentName || null,
          commissionPercent: share.commissionPercent,
          commissionAmountIDR: commIDR,
          cogsAmountIDR: bandCogsIDR,
          netAmountIDR: netIDR,
          paymentMethod: b.paymentMethod || 'Direct',
          bookingSource:
            Boolean(b.isWalkIn) && !b.agentName
              ? 'Walk-In Guest'
              : b.agentName
              ? `Agent: ${b.agentName}`
              : b.bookingSource || 'Direct',
        };

        if (isBandRecognized) {
          redeemedGrossIDR += amountIDR;
          redeemedCommissionIDR += commIDR;
          redeemedNetRevenueIDR += netIDR;
          redeemedBandsCount += 1;
          if (rec.isNoShowMatured) noShowRecognizedBandsCount += 1;
          redeemedList.push(invRecord);

          const arr = redeemedSlotsMap.get(b.id) || [];
          arr.push({
            booking: b,
            slotIndex: slot.slotIndex,
            bandBookingId: share.bandBookingId,
            bandCode: share.bandCode,
            bandSuffix: share.bandSuffix,
            slotLabel: share.slotLabel,
            guestType: share.guestType,
            bandDocId: slot.bandDocId,
            uid: slot.uid,
            shareRatio,
            recognitionTrigger: rec.isNoShowMatured ? 'no_show_after_1_day' : 'band_redeemed',
            effectiveDate,
          });
          redeemedSlotsMap.set(b.id, arr);
        } else {
          pendingRevenueGrossIDR += amountIDR;
          pendingCommissionIDR += commIDR;
          pendingRevenueNetIDR += netIDR;
          pendingBandsCount += 1;
          if (rec.isNoShowPending) noShowPendingBandsCount += 1;
          pendingList.push(invRecord);
        }
      });
    });

    // Include non-booking Station Scan & Pay cashless purchases in confirmed revenue totals
    const stationCashlessRevenueIDR = persistedNonBookingTransactions
      .filter(
        (tx) =>
          tx.type === 'incoming' &&
          tx.sourceModule === 'POS' &&
          String(tx.category || '').toLowerCase().includes('nfc')
      )
      .reduce((sum, tx) => sum + Math.max(0, Number(tx.amountIDR || 0)), 0);

    const summary: AccountingRevenueSummary = {
      totalSalesGrossIDR: totalSalesGrossIDR + stationCashlessRevenueIDR,
      totalSalesCommissionIDR,
      totalSalesNetIDR: totalSalesNetIDR + stationCashlessRevenueIDR,
      totalBookingsCount: validBookings.length,
      totalBandsCount,
      redeemedGrossIDR: redeemedGrossIDR + stationCashlessRevenueIDR,
      redeemedCommissionIDR,
      redeemedNetRevenueIDR: redeemedNetRevenueIDR + stationCashlessRevenueIDR,
      redeemedBandsCount,
      noShowRecognizedBandsCount,
      pendingRevenueGrossIDR,
      pendingCommissionIDR,
      pendingRevenueNetIDR,
      pendingBandsCount,
      noShowPendingBandsCount,
    };

    return {
      invoices: redeemedList,
      pendingInvoices: pendingList,
      revenueSummary: summary,
      redeemedBandSlotsByBooking: redeemedSlotsMap,
    };
  }, [
    validBookings,
    wristbands,
    persistedNonBookingTransactions,
    tours,
    activities,
    meals,
    rentals,
    merchandise,
    globalAddOns,
    customItems,
  ]);

  // 1b. Reconciled Ledger Transactions: Live per-band recognized inflows (Redeemed OR No-Show +1 Day) + manual/bill/RFID transactions
  const transactions = useMemo<AccountingTransaction[]>(() => {
    const redeemedTxList: AccountingTransaction[] = invoices
      .filter((inv) => (inv.totalAmountIDR || 0) > 0)
      .map((inv) => {
        const pm = String(inv.paymentMethod || '').toLowerCase();
        const isRfidBand = pm.includes('rfid') || pm.includes('nfc') || pm.includes('band');
        const isCash = pm.includes('cash') || pm.includes('pos') || isRfidBand || inv.isWalkIn;
        const isAgentOrOta = Boolean(inv.agentName) || (inv.commissionAmountIDR || 0) > 0;
        const accountName = isCash
          ? 'Cash on Hand / Counter Desk'
          : isAgentOrOta
          ? 'Agent & OTA Settlement Clearing'
          : 'Bank Operating Account (BCA)';
        const netIDR = inv.netAmountIDR ?? inv.totalAmountIDR;
        const isNoShow = inv.revenueStatus === 'no_show_recognized';

        return {
          id: `tx_in_${inv.bandBookingId || inv.bookingId}`,
          date: inv.date,
          account: accountName,
          category: inv.isWalkIn
            ? 'Walk-In POS (Redeemed)'
            : isNoShow
            ? 'No-Show (+1 Day) Band Revenue'
            : 'Redeemed Band Revenue',
          description: `${isNoShow ? '[No-Show +1d] ' : ''}${inv.customerName} — ${inv.bandCode || inv.invoiceNumber}${inv.slotLabel ? ` (${inv.slotLabel})` : ''}`,
          reference: (inv.bandCode || inv.invoiceNumber).replace(/^#/, 'BND-'),
          type: 'incoming',
          amountIDR: netIDR,
          bookingId: inv.bookingId,
          customerId: inv.customerId,
          agentId: inv.agentId || undefined,
          agentName: inv.agentName || undefined,
          status: 'reconciled',
          sourceModule: inv.isWalkIn ? 'POS' : 'Booking',
        };
      });

    return [...redeemedTxList, ...persistedNonBookingTransactions].sort((a, b) =>
      (b.date || '').localeCompare(a.date || '')
    );
  }, [invoices, persistedNonBookingTransactions]);

  // 1c. Reconciled Double-Entry Journal Entries strictly from recognized bands (Redeemed OR No-Show +1d) + non-booking manual entries
  const journalEntries = useMemo<AccountingJournalEntry[]>(() => {
    const redeemedJournals: AccountingJournalEntry[] = invoices
      .filter((inv) => (inv.totalAmountIDR || 0) > 0)
      .map((inv) => {
        const grossIDR = inv.totalAmountIDR;
        const commIDR = inv.commissionAmountIDR || 0;
        const netIDR = inv.netAmountIDR ?? grossIDR;
        const taxIDR = inv.taxAmountIDR || Math.round(grossIDR - grossIDR / 1.11);
        const revExclTaxIDR = Math.max(0, grossIDR - taxIDR);
        const isNoShow = inv.revenueStatus === 'no_show_recognized';
        const tag = isNoShow ? 'No-Show (+1 Day)' : 'Band Redeemed';

        const lines: AccountingJournalEntry['lines'] = [
          {
            accountCode: '1010',
            accountName: 'Cash & Settlement Clearing (Net After Commission)',
            debitIDR: netIDR,
            creditIDR: 0,
          },
        ];
        if (commIDR > 0) {
          lines.push({
            accountCode: '5100',
            accountName: `Agent Commission Expense (${inv.agentName || 'Agent'} @ ${inv.commissionPercent || 0}%)`,
            debitIDR: commIDR,
            creditIDR: 0,
          });
        }
        lines.push({
          accountCode: inv.isWalkIn ? '4100' : '4000',
          accountName: inv.isWalkIn
            ? `Walk-In & On-Site POS Revenue (${tag})`
            : `Tour & Activity Sales Revenue (${tag})`,
          debitIDR: 0,
          creditIDR: revExclTaxIDR,
        });
        if (taxIDR > 0) {
          lines.push({
            accountCode: '2200',
            accountName: 'VAT / PPN Payable (11%)',
            debitIDR: 0,
            creditIDR: taxIDR,
          });
        }

        return {
          id: `je_${inv.bandBookingId || inv.bookingId}`,
          date: inv.date,
          description: `${tag}: ${inv.customerName} (${inv.bandCode || inv.invoiceNumber})`,
          bookingId: inv.bookingId,
          customerId: inv.customerId,
          agentName: inv.agentName || undefined,
          commissionPercent: inv.commissionPercent || 0,
          grossAmountIDR: grossIDR,
          commissionAmountIDR: commIDR,
          netAmountIDR: netIDR,
          status: 'posted',
          lines,
        };
      });

    return [...redeemedJournals, ...persistedNonBookingJournals].sort((a, b) =>
      (b.date || '').localeCompare(a.date || '')
    );
  }, [invoices, persistedNonBookingJournals]);

  // 2. Unify all live inventory products & compute revenue STRICTLY from recognized bands
  const unifiedItems = useMemo<AccountingItem[]>(() => {
    const salesByItemId = new Map<string, { qty: number; revenueIDR: number }>();
    const salesByTitle = new Map<string, { qty: number; revenueIDR: number }>();

    redeemedBandSlotsByBooking.forEach((slots) => {
      slots.forEach(({ booking: b, shareRatio }) => {
        if (Array.isArray(b.bookedItems) && b.bookedItems.length > 0) {
          const seenInBooking = new Set<string>();
          b.bookedItems.forEach((bi) => {
            const dedupeKey = `${(bi.category || '').toLowerCase()}::${(bi.title || '').trim().toLowerCase()}::${(bi.packageName || '').trim().toLowerCase()}`;
            if (seenInBooking.has(dedupeKey)) return;
            seenInBooking.add(dedupeKey);

            const fullSubIDR = toIDR(bi.subtotal || (bi.unitPrice || 0) * Number(bi.quantity || 1));
            const bandRevIDR = Math.round(fullSubIDR * shareRatio);
            if (bi.itemId) {
              const cur = salesByItemId.get(bi.itemId) || { qty: 0, revenueIDR: 0 };
              cur.qty += 1;
              cur.revenueIDR += bandRevIDR;
              salesByItemId.set(bi.itemId, cur);
            }
            if (bi.title) {
              const key = bi.title.trim().toLowerCase();
              const cur = salesByTitle.get(key) || { qty: 0, revenueIDR: 0 };
              cur.qty += 1;
              cur.revenueIDR += bandRevIDR;
              salesByTitle.set(key, cur);
            }
          });
        } else if (b.tourId || b.tourTitle) {
          const bandRevIDR = Math.round(toIDR(b.totalAmount || 0) * shareRatio);
          if (b.tourId) {
            const cur = salesByItemId.get(b.tourId) || { qty: 0, revenueIDR: 0 };
            cur.qty += 1;
            cur.revenueIDR += bandRevIDR;
            salesByItemId.set(b.tourId, cur);
          }
          if (b.tourTitle) {
            const key = b.tourTitle.trim().toLowerCase();
            const cur = salesByTitle.get(key) || { qty: 0, revenueIDR: 0 };
            cur.qty += 1;
            cur.revenueIDR += bandRevIDR;
            salesByTitle.set(key, cur);
          }
        }
      });
    });

    const getStats = (id: string, title: string) => {
      const byId = salesByItemId.get(id);
      if (byId) return byId;
      return salesByTitle.get((title || '').trim().toLowerCase()) || { qty: 0, revenueIDR: 0 };
    };

    const mapProduct = (
      raw: any,
      prefix: string,
      category: AccountingProductCategory,
      sourceCollection: AccountingItem['sourceCollection']
    ): AccountingItem => {
      const title = raw.title || raw.name || 'Untitled Item';
      const rawPrice = Number(raw.discountPrice || raw.regularPrice || raw.price || raw.dailyRate || 0);
      const priceIDR = toIDR(rawPrice);
      const stats = getStats(raw.id, title);

      return {
        id: `${sourceCollection}_${raw.id}`,
        code: `${prefix}-${String(raw.id).slice(0, 6).toUpperCase()}`,
        name: title,
        category,
        salePriceIDR: priceIDR,
        salePriceUSD: Number((priceIDR / 15500).toFixed(2)),
        purchasePriceIDR: Number(raw.cogsIDR || 0),
        taxRatePercent: 11,
        salesCount: stats.qty,
        totalRevenueIDR: stats.revenueIDR,
        isActive: raw.status ? raw.status === 'published' || raw.status === 'active' : true,
        sourceId: raw.id,
        sourceCollection,
        stockCount:
          (sourceCollection === 'rentals' || sourceCollection === 'merchandise') &&
          typeof raw.stockCount === 'number' &&
          !Number.isNaN(raw.stockCount)
            ? Math.max(0, raw.stockCount)
            : undefined,
      };
    };

    const rawCatalog: AccountingItem[] = [
      ...tours.map((t) => mapProduct(t, 'TR', 'Tour Package', 'tours')),
      ...activities.map((a) => mapProduct(a, 'ACT', 'Activity', 'activities')),
      ...meals.map((m) => mapProduct(m, 'ML', 'Meal', 'meals')),
      ...rentals.map((r) => mapProduct(r, 'RNT', 'Rental', 'rentals')),
      ...merchandise.map((m) => mapProduct(m, 'MRC', 'Merchandise', 'merchandise')),
      ...globalAddOns.map((g) => mapProduct(g, 'ADD', 'Add-On / Custom', 'globalAddOns')),
    ];

    customItems.forEach((ci: any) => {
      if (!ci.isCustomUserItem) return;
      const stats = getStats(ci.id, ci.name);
      rawCatalog.push({
        ...ci,
        salesCount: stats.qty,
        totalRevenueIDR: stats.revenueIDR,
        sourceCollection: 'accounting_items',
      });
    });

    // Deduplicate catalog by category + normalized name so identical products never appear twice
    const uniqueCatalogMap = new Map<string, AccountingItem>();
    rawCatalog.forEach((item) => {
      const key = `${item.category}::${item.name.trim().toLowerCase()}`;
      if (!uniqueCatalogMap.has(key)) {
        uniqueCatalogMap.set(key, item);
      }
    });

    return Array.from(uniqueCatalogMap.values());
  }, [tours, activities, meals, rentals, merchandise, globalAddOns, customItems, redeemedBandSlotsByBooking]);

  // 3. Unify Bills: Combine real `accounting_bills` from Firestore with live per-band Agent Commission payables
  //    ONLY recognized bands (Redeemed OR No-Show +1 Day) generate active agent commission bills; pending bands remain pending.
  const unifiedBills = useMemo<AccountingBill[]>(() => {
    const byId = new Map<string, AccountingBill>();
    const recognizedBandIds = new Set(
      invoices.map((inv) => inv.bandBookingId || inv.bookingId || inv.id)
    );
    const bookingsById = new Map(validBookings.map((bk) => [bk.id, bk]));

    firestoreBills.forEach((b) => {
      if (isLegacySeededBill(b)) return;
      const raw = b as any;
      if (String(b.id || '').startsWith('bill_comm_')) {
        const bbid = raw.bandBookingId || String(b.id).replace(/^bill_comm_/, '');
        // Do not include commission bills for bands that are still pending (<1 day / unredeemed)
        if (!recognizedBandIds.has(bbid)) return;

        const parentBooking = b.bookingId ? bookingsById.get(b.bookingId) : undefined;
        const paidBands = Array.isArray((parentBooking as any)?.paidCommissionBands)
          ? (parentBooking as any).paidCommissionBands
          : [];
        const actuallySettled =
          Boolean(raw.payoutId || raw.paidAt) ||
          (parentBooking as any)?.agentPayoutStatus === 'paid' ||
          paidBands.includes(bbid);

        byId.set(b.id, {
          ...b,
          status: actuallySettled ? 'paid' : 'open',
          paidAmountIDR: actuallySettled ? b.amountIDR : 0,
          vendorCategory: (b.vendorCategory as any) || 'Agent Commission',
        });
        return;
      }

      byId.set(b.id, {
        ...b,
        vendorCategory: (b.vendorCategory as any) || 'Supplier & Operator',
      });
    });

    // Ensure every recognized band (Redeemed OR No-Show +1 Day) with an agent commission is represented
    invoices.forEach((inv) => {
      const commIDR = Number(inv.commissionAmountIDR || 0);
      if (commIDR <= 0 && !inv.agentName) return;
      const billKey = inv.bandBookingId || inv.bookingId || inv.id;
      const billId = `bill_comm_${billKey}`;
      if (byId.has(billId)) return;

      const parentBooking = inv.bookingId ? bookingsById.get(inv.bookingId) : undefined;
      const paidBands = Array.isArray((parentBooking as any)?.paidCommissionBands)
        ? (parentBooking as any).paidCommissionBands
        : [];
      const isPaidOut =
        (parentBooking as any)?.agentPayoutStatus === 'paid' || paidBands.includes(billKey);
      const isNoShow = inv.revenueStatus === 'no_show_recognized';

      byId.set(billId, {
        id: billId,
        billNumber: `COM-${(inv.bandCode || inv.invoiceNumber).replace(/^#|^INV-/, '')}`,
        vendorName: inv.agentName || 'Referring Agent',
        vendorCategory: 'Agent Commission',
        date: inv.date,
        dueDate: inv.date,
        status: isPaidOut ? 'paid' : 'open',
        description: `Agent Commission (${inv.commissionPercent || 0}%) on ${
          isNoShow ? 'No-Show (+1 Day) Band' : 'Redeemed Band'
        } ${inv.bandCode || ''} (${inv.slotLabel || ''}) — ${inv.customerName}`,
        amountIDR: commIDR,
        paidAmountIDR: isPaidOut ? commIDR : 0,
        bookingId: inv.bookingId,
        customerId: inv.customerId,
        agentId: inv.agentId,
        commissionPercent: inv.commissionPercent,
        grossBookingIDR: inv.totalAmountIDR,
      });
    });

    return Array.from(byId.values()).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  }, [firestoreBills, invoices, validBookings]);

  // 4. Compute Bank & Cash Accounts dynamically from live transactions
  const accounts = useMemo<AccountingBankAccount[]>(() => {
    const baseAccounts: AccountingBankAccount[] = [
      {
        id: 'acc_bca',
        name: 'Bank Operating Account (BCA)',
        bankName: 'Bank Central Asia',
        accountNumber: '1010-BCA-OPS',
        type: 'Bank',
        balanceIDR: 0,
        incomingIDR: 0,
        outgoingIDR: 0,
        txCount: 0,
        currency: 'IDR',
      },
      {
        id: 'acc_cash',
        name: 'Cash on Hand / Counter Desk',
        bankName: 'Physical Cash Drawer',
        accountNumber: '1020-CASH-DESK',
        type: 'Cash',
        balanceIDR: 0,
        incomingIDR: 0,
        outgoingIDR: 0,
        txCount: 0,
        currency: 'IDR',
      },
      {
        id: 'acc_clearing_ota',
        name: 'Agent & OTA Settlement Clearing',
        bankName: 'Partner Clearing',
        accountNumber: '1030-CLR-AGENT',
        type: 'Clearing',
        balanceIDR: 0,
        incomingIDR: 0,
        outgoingIDR: 0,
        txCount: 0,
        currency: 'IDR',
      },
      {
        id: 'acc_nfc_float',
        name: 'RFID Wristband Cashless Float',
        bankName: 'Guest Prepaid Deposit',
        accountNumber: '2010-RFID-FLOAT',
        type: 'Prepaid Float',
        balanceIDR: 0,
        incomingIDR: 0,
        outgoingIDR: 0,
        txCount: 0,
        currency: 'IDR',
      },
    ];

    transactions.forEach((tx) => {
      if (isLegacySeededTransaction(tx)) return;
      const amt = Number(tx.amountIDR || 0);
      const acctName = (tx.account || '').toLowerCase();
      const catName = (tx.category || '').toLowerCase();

      let target = baseAccounts[0];
      // Check RFID/NFC Float FIRST because "cashless" contains the substring "cash"
      if (
        tx.sourceModule === 'RFID_Wallet' ||
        acctName.includes('rfid') ||
        acctName.includes('nfc') ||
        acctName.includes('float')
      ) {
        target = baseAccounts[3];
      } else if (acctName.includes('cash') || acctName.includes('kas')) {
        target = baseAccounts[1];
      } else if (
        acctName.includes('clearing') ||
        acctName.includes('agent') ||
        catName.includes('commission')
      ) {
        target = baseAccounts[2];
      }

      target.txCount += 1;
      if (tx.type === 'incoming') {
        target.incomingIDR += amt;
        target.balanceIDR += amt;
      } else {
        target.outgoingIDR += amt;
        target.balanceIDR -= amt;
      }
    });

    return baseAccounts;
  }, [transactions]);

  // 5. Sync All Handler (Prunes stale legacy whole-booking entries & syncs ONLY Redeemed OR No-Show +1 Day bands into Firestore)
  const handleSyncAll = async () => {
    setIsSyncing(true);
    try {
      const activeRedeemedBandKeys = new Set<string>();
      for (const [, slots] of redeemedBandSlotsByBooking.entries()) {
        for (const s of slots) activeRedeemedBandKeys.add(s.bandBookingId);
      }

      // Clean up stale legacy whole-booking or unredeemed auto-entries in Firestore
      if (allowDirectDelete) {
        for (const tx of rawTransactions as any[]) {
          const isBookingAutoTx =
            Boolean(tx.bookingId) &&
            !tx.isUserCreated &&
            tx.sourceModule !== 'Commission_Settlement' &&
            tx.sourceModule !== 'RFID_Wallet' &&
            !String(tx.id || '').startsWith('tx_pay_');
          if (isBookingAutoTx && (!tx.bandBookingId || !activeRedeemedBandKeys.has(tx.bandBookingId))) {
            deleteDoc(doc(db, 'accounting_transactions', tx.id)).catch(() => {});
          }
        }
        for (const je of rawJournalEntries as any[]) {
          if (je.bookingId && (!je.bandBookingId || !activeRedeemedBandKeys.has(je.bandBookingId))) {
            deleteDoc(doc(db, 'accounting_entries', je.id)).catch(() => {});
          }
        }
      }

      let syncedBands = 0;
      for (const [, slots] of redeemedBandSlotsByBooking.entries()) {
        for (const s of slots) {
          if (s.booking.status !== 'cancelled') {
            await recognizeBookingRevenueOnRedeem(s.booking, {
              rfidUid: s.uid,
              bandDocId: s.bandDocId,
              bandBookingId: s.bandBookingId,
              bandSuffix: s.bandSuffix,
              bandCode: s.bandCode,
              slotIndex: s.slotIndex,
              slotLabel: s.slotLabel,
              guestType: s.guestType,
              recognitionTrigger: s.recognitionTrigger,
              effectiveDate: s.effectiveDate,
              redeemedAt:
                s.recognitionTrigger === 'no_show_after_1_day'
                  ? `${s.effectiveDate}T00:00:00.000Z`
                  : s.booking.redeemedAt,
            });
            syncedBands += 1;
          }
        }
      }

      logSystemEvent({
        category: 'accounting',
        action: 'Ledger Synchronized',
        summary: `Synced ${syncedBands} recognized band(s) (Redeemed + No-Show +1d) & ${unifiedItems.length} catalog items with Accounting Ledger`,
      });
      setSyncToast(
        `Synchronized ${syncedBands} recognized band${syncedBands === 1 ? '' : 's'} (Redeemed & No-Show +1d) with Accounting Net Revenue (${revenueSummary.pendingBandsCount} pending bands remain in Pending Revenue).`
      );
      setTimeout(() => setSyncToast(null), 4000);
    } catch (err) {
      console.error('Error syncing accounting:', err);
    } finally {
      setIsSyncing(false);
    }
  };

  // Add Custom Item (explicitly flagged with `isCustomUserItem: true`)
  const handleAddItem = async (item: Omit<AccountingItem, 'id' | 'salesCount'>) => {
    const ref = await addDoc(collection(db, 'accounting_items'), {
      ...item,
      salesCount: 0,
      isCustomUserItem: true,
      createdAt: serverTimestamp(),
    });
    logSystemEvent({
      category: 'accounting',
      action: 'Accounting Item Added',
      summary: `Created accounting catalog item "${item.name}" (${item.code || ref.id})`,
      targetCollection: 'accounting_items',
      targetId: ref.id,
    });
  };

  // Inline COGS update that writes directly back to the product's source collection
  const handleUpdateItemCogs = async (item: AccountingItem, newCogsIDR: number) => {
    const cleanCogs = Math.max(0, Math.round(Number(newCogsIDR) || 0));
    const col = item.sourceCollection || 'accounting_items';
    const docId = col === 'accounting_items' ? item.id : item.sourceId;
    if (!docId) return;

    await updateDoc(doc(db, col, docId), {
      cogsIDR: cleanCogs,
      ...(col === 'accounting_items' ? { purchasePriceIDR: cleanCogs } : {}),
      updatedAt: serverTimestamp(),
    });

    logSystemEvent({
      category: 'accounting',
      action: 'Product COGS Updated',
      summary: `Updated unit COGS for "${item.name}" (${col}) to ${cleanCogs.toLocaleString()} IDR`,
      targetCollection: col,
      targetId: docId,
    });
    setSyncToast(`Updated COGS for "${item.name}" to Rp ${cleanCogs.toLocaleString('id-ID')}.`);
  };

  // Add Vendor / Commission Bill
  const handleAddBill = async (bill: Omit<AccountingBill, 'id' | 'paidAmountIDR'>) => {
    const ref = await addDoc(collection(db, 'accounting_bills'), {
      ...bill,
      paidAmountIDR: 0,
      isUserCreated: true,
      createdAt: serverTimestamp(),
    });
    logSystemEvent({
      category: 'accounting',
      action: 'Vendor Bill Created',
      summary: `Created bill ${bill.billNumber} for ${bill.vendorName} (${bill.amountIDR.toLocaleString()} IDR)`,
      targetCollection: 'accounting_bills',
      targetId: ref.id,
    });
  };

  // Settle / Mark Bill Paid (with two-way sync to Agent Payouts & Booking Commission Status)
  const handlePayBill = async (bill: AccountingBill) => {
    const nowDate = new Date().toISOString().split('T')[0];
    const isAgentCommissionBill =
      bill.vendorCategory === 'Agent Commission' || String(bill.id || '').startsWith('bill_comm_');
    const bandBookingId =
      (bill as any).bandBookingId ||
      (String(bill.id || '').startsWith('bill_comm_')
        ? String(bill.id).replace(/^bill_comm_/, '')
        : '');
    const payoutId = isAgentCommissionBill ? (bill as any).payoutId || `payout_${bill.id}` : undefined;
    const matchedAgent = isAgentCommissionBill
      ? unifiedAgents.find(
          (a) =>
            (bill.agentId && a.id === bill.agentId) ||
            String(a.name || '').trim().toLowerCase() === String(bill.vendorName || '').trim().toLowerCase()
        )
      : undefined;
    const resolvedAgentId = bill.agentId || matchedAgent?.id || null;

    await setDoc(
      doc(db, 'accounting_bills', bill.id),
      {
        ...bill,
        agentId: resolvedAgentId || bill.agentId || null,
        status: 'paid',
        paidAmountIDR: bill.amountIDR,
        ...(payoutId ? { payoutId } : {}),
        paidAt: serverTimestamp(),
      },
      { merge: true }
    );

    await setDoc(
      doc(db, 'accounting_transactions', `tx_pay_${bill.id}`),
      {
        date: nowDate,
        account:
          isAgentCommissionBill
            ? 'Agent & OTA Settlement Clearing'
            : 'Bank Operating Account (BCA)',
        category: bill.vendorCategory || 'Bill Settlement',
        description: `Paid ${bill.billNumber} — ${bill.vendorName} (${bill.description})`,
        reference: bill.billNumber,
        type: 'outgoing',
        amountIDR: bill.amountIDR,
        bookingId: bill.bookingId || null,
        customerId: bill.customerId || null,
        agentId: resolvedAgentId,
        agentName: bill.vendorName,
        ...(payoutId ? { payoutId } : {}),
        status: 'reconciled',
        sourceModule: 'Commission_Settlement',
        isUserCreated: true,
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );

    // Two-way settlement sync: mirror paid Agent Commission bills into `payouts` & `bookings.paidCommissionBands`
    if (isAgentCommissionBill && payoutId) {
      const processedBy =
        currentUserProfile?.displayName ||
        currentUserProfile?.email ||
        auth.currentUser?.email ||
        'Admin';

      await setDoc(
        doc(db, 'payouts', payoutId),
        {
          payoutType: 'agent_commission',
          agentId: resolvedAgentId || 'unknown',
          agentName: bill.vendorName,
          amountIDR: bill.amountIDR,
          amount: bill.amountIDR,
          currency: 'IDR',
          status: 'paid',
          paymentMethod: 'Bank Transfer',
          referenceNote: bill.billNumber,
          bookingIds: bill.bookingId ? [bill.bookingId] : [],
          bandBookingIds: bandBookingId ? [bandBookingId] : [],
          bandsCount: 1,
          sourceBillId: bill.id,
          processedBy,
          createdAt: serverTimestamp(),
          processedAt: serverTimestamp(),
        },
        { merge: true }
      ).catch((err) => console.warn('[Accounting] Failed to mirror commission bill to payouts:', err));

      if (bill.bookingId) {
        try {
          const bookingRef = doc(db, 'bookings', bill.bookingId);
          const bookingSnap = await getDoc(bookingRef);
          const liveBooking = bookingSnap.exists()
            ? ({ id: bookingSnap.id, ...(bookingSnap.data() as any) } as Booking)
            : bookings.find((b) => b.id === bill.bookingId);

          if (liveBooking) {
            const prevPaid: string[] = Array.isArray((liveBooking as any).paidCommissionBands)
              ? (liveBooking as any).paidCommissionBands
              : [];
            const nextPaid = Array.from(
              new Set([...prevPaid, ...(bandBookingId ? [bandBookingId] : [])])
            );
            const totalSlots = Math.max(
              1,
              buildGuestWristbandSlots(liveBooking, wristbands).length
            );
            const allBandsPaid = bandBookingId ? nextPaid.length >= totalSlots : true;

            await updateDoc(bookingRef, {
              paidCommissionBands: nextPaid,
              lastPayoutId: payoutId,
              lastPayoutAt: serverTimestamp(),
              ...(allBandsPaid
                ? {
                    agentPayoutStatus: 'paid',
                    payoutStatus: 'paid',
                    agentCommissionStatus: 'paid',
                    paidAt: serverTimestamp(),
                  }
                : {}),
              updatedAt: serverTimestamp(),
            });
          }
        } catch (err) {
          console.warn('[Accounting] Failed to sync paidCommissionBands onto booking:', err);
        }
      }
    }

    logSystemEvent({
      category: 'accounting',
      action: isAgentCommissionBill ? 'Agent Commission Bill Settled' : 'Vendor Bill Paid',
      summary: `Settled ${bill.billNumber} — ${bill.vendorName} (${bill.amountIDR.toLocaleString()} IDR)${payoutId ? ` · Synced to Payout ${payoutId}` : ''}`,
      targetCollection: 'accounting_bills',
      targetId: bill.id,
    });
  };

  // Add Manual Ledger Transaction
  const handleAddTransaction = async (tx: Omit<AccountingTransaction, 'id'>) => {
    const ref = await addDoc(collection(db, 'accounting_transactions'), {
      ...tx,
      isUserCreated: true,
      createdAt: serverTimestamp(),
    });
    logSystemEvent({
      category: 'accounting',
      action: 'Ledger Transaction Recorded',
      summary: `Recorded ${tx.type} transaction: ${tx.description} (${tx.amountIDR.toLocaleString()} IDR)`,
      targetCollection: 'accounting_transactions',
      targetId: ref.id,
    });
  };

  const handleDeleteTransaction = async (txId: string) => {
    const targetTx = transactions.find((t) => t.id === txId);
    if (!allowDirectDelete) {
      if (onRequestDelete) {
        onRequestDelete({
          targetCollection: 'accounting_transactions',
          targetId: txId,
          targetLabel: targetTx
            ? `${targetTx.description} (${targetTx.reference || txId})`
            : txId,
        });
      } else {
        setSyncToast('Manager approval is required before deleting any accounting entry.');
      }
      return;
    }

    await deleteDoc(doc(db, 'accounting_transactions', txId)).catch(() => {});
    logSystemEvent({
      category: 'accounting',
      action: 'Ledger Transaction Deleted',
      summary: `Deleted accounting transaction "${targetTx?.description || txId}"`,
      targetCollection: 'accounting_transactions',
      targetId: txId,
    });
  };

  const navTabs: { id: AccountingTopTab; label: string; badge?: number; icon: React.ElementType }[] = [
    { id: 'dashboard', label: 'Overview', icon: Icons.LayoutDashboard },
    { id: 'divisions', label: 'Divisions & Journals', icon: Icons.Layers },
    { id: 'assets', label: 'Fixed Assets', icon: Icons.Building2 },
    { id: 'sales', label: 'Sales & Invoices', badge: invoices.length, icon: Icons.FileSpreadsheet },
    {
      id: 'purchases',
      label: 'Commissions & Bills',
      badge: unifiedBills.filter((b) => b.status !== 'paid').length,
      icon: Icons.Percent,
    },
    { id: 'items', label: 'Catalog', badge: unifiedItems.length, icon: Icons.Package },
    { id: 'banking', label: 'Banking & Journal', badge: transactions.length, icon: Icons.Landmark },
    { id: 'reports', label: 'Reports', icon: Icons.PieChart },
  ];

  return (
    <div className="w-full space-y-5 font-sans text-slate-900">
      {/* Crisp Swiss-Monochrome Top Navigation & Controls */}
      <div className="bg-white border border-slate-200 rounded-xl p-2.5 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-1">
          {navTabs.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  isActive
                    ? 'bg-slate-900 text-white font-semibold'
                    : 'text-slate-600 font-medium hover:bg-slate-100 hover:text-slate-950'
                }`}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" />
                <span>{tab.label}</span>
                {tab.badge !== undefined && tab.badge > 0 && (
                  <span
                    className={`px-1.5 py-0.5 rounded text-[10px] leading-none tabular-nums font-semibold ${
                      isActive ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    {tab.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Right Controls: Currency Switcher & Ledger Sync */}
        <div className="flex items-center gap-2 shrink-0 ml-auto">
          <div className="inline-flex rounded-lg bg-slate-100 p-0.5 border border-slate-200/80">
            {(['IDR', 'USD'] as const).map((curr) => (
              <button
                key={curr}
                onClick={() => setCurrency(curr)}
                className={`px-2.5 py-1 rounded-md text-xs font-medium tabular-nums transition-colors cursor-pointer ${
                  currency === curr
                    ? 'bg-white text-slate-900 font-semibold shadow-2xs'
                    : 'text-slate-500 hover:text-slate-900'
                }`}
              >
                {curr === 'IDR' ? 'IDR' : 'USD'}
              </button>
            ))}
          </div>

          <button
            onClick={handleSyncAll}
            disabled={isSyncing}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-white hover:bg-slate-50 text-slate-800 border border-slate-200 hover:border-slate-300 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer disabled:opacity-50"
          >
            <Icons.RefreshCw className={`h-3.5 w-3.5 text-slate-500 ${isSyncing ? 'animate-spin' : ''}`} />
            <span>{isSyncing ? 'Syncing...' : 'Sync Ledger'}</span>
          </button>
        </div>
      </div>

      {syncToast && (
        <div className="px-4 py-2.5 bg-emerald-50 border border-emerald-200 rounded-xl text-xs font-medium text-emerald-900 flex items-center justify-between gap-2">
          <span>{syncToast}</span>
          <button onClick={() => setSyncToast(null)} className="text-emerald-700 hover:text-emerald-950 cursor-pointer">
            <Icons.X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Active Workspace Content */}
      {activeTab === 'dashboard' && (
        <AccountingDashboard
          bookings={validBookings}
          transactions={transactions}
          invoices={invoices}
          pendingInvoices={pendingInvoices}
          revenueSummary={revenueSummary}
          bills={unifiedBills}
          accounts={accounts}
          items={unifiedItems}
          currency={currency}
          onNavigateTab={(tab) => setActiveTab(tab)}
        />
      )}

      {activeTab === 'divisions' && (
        <DepartmentalAccountingSuite canDirectDelete={allowDirectDelete} />
      )}

      {activeTab === 'assets' && (
        <FixedAssetsDepreciation canDirectDelete={allowDirectDelete} />
      )}

      {activeTab === 'sales' && (
        <AccountingSales
          invoices={invoices}
          pendingInvoices={pendingInvoices}
          revenueSummary={revenueSummary}
          currency={currency}
        />
      )}

      {activeTab === 'purchases' && (
        <AccountingPurchases
          bills={unifiedBills}
          agents={unifiedAgents}
          currency={currency}
          onAddBill={handleAddBill}
          onPayBill={handlePayBill}
        />
      )}

      {activeTab === 'items' && (
        <AccountingItems
          items={unifiedItems}
          currency={currency}
          onAddItem={handleAddItem}
          onUpdateItemCogs={handleUpdateItemCogs}
          onSyncFromCatalog={handleSyncAll}
          isSyncing={isSyncing}
        />
      )}

      {activeTab === 'banking' && (
        <AccountingBanking
          transactions={transactions}
          accounts={accounts}
          journalEntries={journalEntries}
          currency={currency}
          onAddTransaction={handleAddTransaction}
          onDeleteTransaction={handleDeleteTransaction}
        />
      )}

      {activeTab === 'reports' && (
        <AccountingReports
          invoices={invoices}
          revenueSummary={revenueSummary}
          bills={unifiedBills}
          transactions={transactions}
          items={unifiedItems}
          currency={currency}
        />
      )}
    </div>
  );
}
