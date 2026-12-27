import React, { useEffect, useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  BarChart3,
  Briefcase,
  CalendarCheck,
  ChevronRight,
  FileSpreadsheet,
  Globe,
  Package,
  RotateCcw,
  ScanLine,
  ShieldCheck,
  Sparkles,
  Store,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import { collection, getDocs, limit, query } from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { Booking, DeletePermissionRequest, Tour, UserProfile } from '../../types';
import { cn } from '../../lib/utils';
import {
  buildGuestWristbandSlots,
  getBookingNfcSummary,
  NFC_COIN_VALUE_IDR,
  StoredWristbandDoc,
} from './nfcHubHelpers';
import {
  calculateBandRevenueShare,
  normalizeBookingSourceLabel,
} from '../../plugins/PluginContext';
import { isSimulatedBookingRecord } from '../../plugins/AccountingPlugin';
import { evaluateBandRecognition } from '../../lib/commissionEngine';
import {
  CounterCategoryKey,
  resolveEntitlementCategoryKey,
} from '../../lib/categoryModules';
import {
  AccountingCurrency,
  formatAccountingPrice,
} from './Accounting/accountingTypes';
import { classifyBookingChannel, CustomerChannelType } from './CustomerDatabaseView';

export type ExecutivePeriod = 'today' | 'yesterday' | 'week' | 'month' | 'all';
export type GraphRange = 'week' | 'month' | 'year';

interface SuperadminOpsSummary {
  totalBookingsCount: number;
  confirmedBookingsCount: number;
  pendingBookingsCount: number;
  totalPaxCount: number;
  todayGuests: number;
  totalGrossRevenueIDR: number;
  todayGrossRevenueIDR: number;
  todayEarnedRevenueIDR: number;
  earnedRevenueIDR: number;
  pendingRevenueIDR: number;
  earnedCommissionIDR: number;
  todayNeedBandCount: number;
  todayTotalBands: number;
  todayRedeemedBands: number;
  unredeemedBookingsCount: number;
  activeCoinLiabilityIDR: number;
  activeCoinsTotal: number;
  todayArrivals: Array<{
    booking: Booking;
    written: number;
    required: number;
    needsBand: boolean;
    pax: number;
  }>;
  allPendingBands: Array<{
    booking: Booking;
    written: number;
    required: number;
    needsBand: boolean;
    pax: number;
  }>;
}

export interface SuperadminBusinessDashboardProps {
  bookings: Booking[];
  tours: Tour[];
  users: UserProfile[];
  wristbands: StoredWristbandDoc[];
  projectedActiveBands: StoredWristbandDoc[];
  pendingDeleteRequests: DeletePermissionRequest[];
  ops: SuperadminOpsSummary;
  currency: AccountingCurrency;
  todayPosIDR: number;
  todayTopUpIDR: number;
  todayAddOnIDR: number;
  warehouseStats: {
    total: number;
    ready: number;
    cleaning: number;
    damagedOrLost: number;
  };
  lowStockItems: Array<{
    id: string;
    name: string;
    stock: number;
    collectionName: string;
  }>;
  onNavigate: (menuId: string, options?: { bookingId?: string; bandId?: string }) => void;
  onOpenClassicSummary?: () => void;
  onOpenCheckoutPicker: () => void;
}

interface FinancialLedgerFeed {
  dailyPosMap: Record<string, number>;
  dailyExpensesMap: Record<string, number>;
  dailyTopUpMap: Record<string, number>;
  activeCatalogCount: number;
  productCategoryMap: Record<string, CounterCategoryKey>;
  loaded: boolean;
}

interface EnrichedExecutiveBooking {
  booking: Booking;
  serviceYmd: string;
  createdYmd: string;
  grossIDR: number;
  paidIDR: number;
  unpaidIDR: number;
  redeemedIDR: number;
  commissionTotal: number;
  pax: number;
  bandsTotal: number;
  bandsRedeemed: number;
  channel: CustomerChannelType;
  normalizedSource: string;
  debtorName: string;
  debtorIsAgent: boolean;
}

interface PeriodBucketSummary {
  id: ExecutivePeriod;
  label: string;
  subtitle: string;
  bookingsCount: number;
  guestsCount: number;
  redeemedValueIDR: number;
  totalBookingValueIDR: number;
  bookingRevenueIDR: number;
  posRevenueIDR: number;
  revenueIDR: number;
  expensesIDR: number;
  commissionIDR: number;
  netProfitIDR: number;
  realNetCashIDR: number;
  paidIDR: number;
  unpaidIDR: number;
  paidCount: number;
  unpaidCount: number;
  items: EnrichedExecutiveBooking[];
}

function toLocalYmd(d: Date = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function normalizeYmd(raw: unknown): string {
  if (!raw) return '';
  if (typeof raw === 'object' && raw !== null) {
    const obj: any = raw;
    if (typeof obj.toDate === 'function') {
      const dt = obj.toDate();
      if (dt instanceof Date && !Number.isNaN(dt.getTime())) return toLocalYmd(dt);
    }
    if (typeof obj.seconds === 'number') {
      const dt = new Date(obj.seconds * 1000);
      if (!Number.isNaN(dt.getTime())) return toLocalYmd(dt);
    }
  }
  const s = String(raw).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const dt = new Date(s);
  if (!Number.isNaN(dt.getTime())) return toLocalYmd(dt);
  return '';
}

function resolveBookingCreatedYmd(b: Booking): string {
  const created = normalizeYmd((b as any).createdAt);
  if (created) return created;
  return (b.date || '').slice(0, 10);
}

function resolveBookingServiceYmd(b: Booking): string {
  const trip = normalizeYmd(b.date);
  if (trip) return trip;
  return resolveBookingCreatedYmd(b);
}

function isExpenseAccountCode(code: unknown): boolean {
  const c = String(code || '').trim();
  return c.startsWith('5') || c.startsWith('6') || c.startsWith('7') || c.startsWith('8');
}

function isDemoLikeRecord(id: string, data: any): boolean {
  const idLower = String(id || '').toLowerCase();
  if (idLower.startsWith('demo_') || idLower.startsWith('seed_') || idLower.startsWith('sim_')) {
    return true;
  }
  if (data?.isDemo === true || data?.isSimulated === true) return true;
  return false;
}

function formatCompactMoney(amountIDR: number, currency: AccountingCurrency): string {
  const abs = Math.abs(amountIDR);
  if (currency === 'IDR') {
    if (abs >= 1_000_000_000) return `Rp ${(amountIDR / 1_000_000_000).toFixed(2)}B`;
    if (abs >= 1_000_000) return `Rp ${(amountIDR / 1_000_000).toFixed(1)}M`;
    if (abs >= 1_000) return `Rp ${Math.round(amountIDR / 1_000)}K`;
    return `Rp ${Math.round(amountIDR)}`;
  }
  return formatAccountingPrice(amountIDR, currency);
}

const CHANNEL_META: Record<
  CustomerChannelType,
  {
    label: string;
    shortLabel: string;
    color: string;
    barBg: string;
    icon: React.ComponentType<{ className?: string }>;
  }
> = {
  website: {
    label: 'Direct Website',
    shortLabel: 'Direct Website',
    color: 'text-[#0F766E]',
    barBg: 'bg-[#0F766E]',
    icon: Globe,
  },
  ota: {
    label: 'OTA Partners',
    shortLabel: 'OTA Partners',
    color: 'text-sky-700',
    barBg: 'bg-sky-600',
    icon: Store,
  },
  agent: {
    label: 'Travel Agents',
    shortLabel: 'Travel Agents',
    color: 'text-indigo-700',
    barBg: 'bg-indigo-600',
    icon: Briefcase,
  },
  walkin: {
    label: 'Walk-In & Offline',
    shortLabel: 'Walk-In',
    color: 'text-amber-700',
    barBg: 'bg-amber-500',
    icon: Users,
  },
};

const DIVISION_META: Record<
  CounterCategoryKey,
  { label: string; barBg: string; textColor: string }
> = {
  tour: { label: 'Tour', barBg: 'bg-violet-600', textColor: 'text-violet-700' },
  watersport: { label: 'Watersport', barBg: 'bg-[#0F766E]', textColor: 'text-[#0F766E]' },
  boat: { label: 'Boat', barBg: 'bg-sky-600', textColor: 'text-sky-700' },
  fnb: { label: 'F&B', barBg: 'bg-amber-500', textColor: 'text-amber-700' },
};

export const SuperadminBusinessDashboard: React.FC<SuperadminBusinessDashboardProps> = ({
  bookings,
  tours,
  users,
  wristbands,
  projectedActiveBands,
  pendingDeleteRequests,
  ops,
  currency,
  todayPosIDR,
  todayTopUpIDR,
  todayAddOnIDR,
  warehouseStats,
  lowStockItems,
  onNavigate,
  onOpenClassicSummary,
  onOpenCheckoutPicker,
}) => {
  const [period, setPeriod] = useState<ExecutivePeriod>('month');
  const [graphRange, setGraphRange] = useState<GraphRange>('month');
  const [activityTab, setActivityTab] = useState<'recent' | 'today'>('recent');
  const [detailPeriod, setDetailPeriod] = useState<ExecutivePeriod | null>(null);

  const now = useMemo(() => new Date(), []);
  const todayYmd = useMemo(() => toLocalYmd(now), [now]);

  const yesterdayYmd = useMemo(() => {
    const d = new Date(now);
    d.setDate(d.getDate() - 1);
    return toLocalYmd(d);
  }, [now]);

  // Business week: Monday -> Sunday containing today
  const weekStartYmd = useMemo(() => {
    const d = new Date(now);
    const day = d.getDay(); // 0=Sun, 1=Mon, ...
    const diff = day === 0 ? -6 : 1 - day;
    d.setDate(d.getDate() + diff);
    return toLocalYmd(d);
  }, [now]);

  const weekEndYmd = useMemo(() => {
    const d = new Date(now);
    const day = d.getDay();
    const diff = day === 0 ? 0 : 7 - day;
    d.setDate(d.getDate() + diff);
    return toLocalYmd(d);
  }, [now]);

  const thisMonthPrefix = todayYmd.slice(0, 7);
  const currentYearPrefix = String(now.getFullYear());

  const lastMonthDate = useMemo(
    () => new Date(now.getFullYear(), now.getMonth() - 1, 1),
    [now]
  );
  const lastMonthPrefix = `${lastMonthDate.getFullYear()}-${String(
    lastMonthDate.getMonth() + 1
  ).padStart(2, '0')}`;

  const tomorrowYmd = useMemo(() => {
    const d = new Date(now);
    d.setDate(d.getDate() + 1);
    return toLocalYmd(d);
  }, [now]);

  // Bounded one-time Firestore reads for POS, Expenses & Catalog (quota-efficient)
  const [ledgerFeed, setLedgerFeed] = useState<FinancialLedgerFeed>({
    dailyPosMap: {},
    dailyExpensesMap: {},
    dailyTopUpMap: {},
    activeCatalogCount: 0,
    productCategoryMap: {},
    loaded: false,
  });

  useEffect(() => {
    let cancelled = false;
    const loadFinancialFeed = async () => {
      try {
        const [
          posSnap,
          nfcTxSnap,
          billsSnap,
          accTxSnap,
          accJrnSnap,
          erpJrnSnap,
          catProdSnap,
        ] = await Promise.all([
          getDocs(query(collection(db, 'pos_orders'), limit(400))).catch(() => null),
          getDocs(query(collection(db, 'nfc_transactions'), limit(400))).catch(() => null),
          getDocs(query(collection(db, 'accounting_bills'), limit(400))).catch(() => null),
          getDocs(query(collection(db, 'accounting_transactions'), limit(400))).catch(() => null),
          getDocs(query(collection(db, 'accounting_journals'), limit(300))).catch(() => null),
          getDocs(query(collection(db, 'erp_journals'), limit(300))).catch(() => null),
          getDocs(query(collection(db, 'category_products'), limit(250))).catch(() => null),
        ]);

        const dailyPosMap: Record<string, number> = {};
        const dailyExpensesMap: Record<string, number> = {};
        const dailyTopUpMap: Record<string, number> = {};
        const productCategoryMap: Record<string, CounterCategoryKey> = {};
        let activeCatalogCount = 0;
        const seenPosRefs = new Set<string>();

        const addDay = (map: Record<string, number>, ymd: string, amount: number) => {
          if (!ymd || ymd.length !== 10 || !Number.isFinite(amount) || amount <= 0) return;
          map[ymd] = (map[ymd] || 0) + amount;
        };

        // 1. POS Orders (direct POS revenue excluding cancelled/voided/refunded)
        if (posSnap) {
          posSnap.docs.forEach((docSnap) => {
            const data = docSnap.data() as any;
            if (isDemoLikeRecord(docSnap.id, data)) return;
            const status = String(data.status || '').toLowerCase();
            if (['cancelled', 'canceled', 'void', 'voided', 'refunded'].includes(status)) return;
            const ymd = normalizeYmd(
              data.lastRedeemedAt || data.createdAt || data.timestamp || data.date
            );
            const amount = data.revenueStatus
              ? Number(data.recognizedRevenueIDR || 0)
              : Number(data.totalIDR ?? data.totalAmount ?? 0);
            if (amount <= 0) return;
            addDay(dailyPosMap, ymd, amount);
            seenPosRefs.add(docSnap.id);
            if (data.orderNumber) seenPosRefs.add(String(data.orderNumber));
            if (data.receiptNo) seenPosRefs.add(String(data.receiptNo));
          });
        }

        // 2. NFC Transactions (include POS purchases not already in pos_orders, plus track Top-Up separately)
        if (nfcTxSnap) {
          nfcTxSnap.docs.forEach((docSnap) => {
            const data = docSnap.data() as any;
            if (isDemoLikeRecord(docSnap.id, data)) return;
            const status = String(data.status || '').toUpperCase();
            if (['CANCELLED', 'FAILED', 'VOID', 'REVERSED'].includes(status)) return;
            const ymd = normalizeYmd(data.dateKey || data.dateTime || data.timestamp || data.createdAt);
            const pts = Number(data.points || 0);
            const amount = Number(data.amountIDR ?? Math.abs(pts) * NFC_COIN_VALUE_IDR);
            if (amount <= 0) return;
            const cat = String(data.category || '').toUpperCase();
            if (cat === 'MANUAL_TOPUP' || cat === 'TOPUP') {
              addDay(dailyTopUpMap, ymd, amount);
            } else if (['POS_PURCHASE', 'POS', 'ADDON', 'REDEMPTION_POS', 'FNB', 'RESTAURANT'].includes(cat)) {
              const refKey = String(data.orderId || data.posOrderId || data.gtRefNumber || '');
              if (refKey && seenPosRefs.has(refKey)) return;
              addDay(dailyPosMap, ymd, amount);
            }
          });
        }

        // 3. Global Expenses — Vendor / Operating Bills (accounting_bills)
        const billedIds = new Set<string>();
        if (billsSnap) {
          billsSnap.docs.forEach((docSnap) => {
            const data = docSnap.data() as any;
            if (isDemoLikeRecord(docSnap.id, data)) return;
            const status = String(data.status || '').toLowerCase();
            if (['void', 'voided', 'cancelled', 'canceled', 'draft'].includes(status)) return;
            const amount = Number(data.amountIDR ?? data.totalAmount ?? 0);
            if (amount <= 0) return;
            const ymd = normalizeYmd(data.date || data.billDate || data.createdAt || data.dueDate);
            addDay(dailyExpensesMap, ymd, amount);
            billedIds.add(docSnap.id);
          });
        }

        // 4. Global Expenses — Manual Outgoing Cash/Bank Transactions not tied to a bill settlement
        if (accTxSnap) {
          accTxSnap.docs.forEach((docSnap) => {
            const data = docSnap.data() as any;
            if (isDemoLikeRecord(docSnap.id, data)) return;
            if (data.type !== 'outgoing') return;
            if (docSnap.id.startsWith('tx_pay_')) {
              const paidBillId = docSnap.id.replace(/^tx_pay_/, '');
              if (billedIds.has(paidBillId)) return;
            }
            if (data.sourceModule === 'Commission_Settlement' && data.billId && billedIds.has(String(data.billId))) {
              return;
            }
            if (data.bookingId && String(data.category || '').toLowerCase().includes('commission')) {
              return;
            }
            const amount = Number(data.amountIDR || 0);
            if (amount <= 0) return;
            const ymd = normalizeYmd(data.date || data.createdAt);
            addDay(dailyExpensesMap, ymd, amount);
          });
        }

        // 5. Global Expenses — Manual Expense Journal Vouchers (accounting_journals)
        if (accJrnSnap) {
          accJrnSnap.docs.forEach((docSnap) => {
            const data = docSnap.data() as any;
            if (isDemoLikeRecord(docSnap.id, data)) return;
            const status = String(data.status || '').toLowerCase();
            if (['void', 'voided', 'cancelled', 'reversed', 'draft'].includes(status)) return;
            const src = String(data.sourceType || data.sourceModule || '').toLowerCase();
            if (src.includes('booking') || src.includes('bill') || src.includes('commission')) return;
            const ymd = normalizeYmd(data.date || data.journalDate || data.createdAt);
            const lines: any[] = Array.isArray(data.lines) ? data.lines : [];
            lines.forEach((ln) => {
              if (isExpenseAccountCode(ln?.accountCode || ln?.code)) {
                const debit = Number(ln?.debit || 0);
                const credit = Number(ln?.credit || 0);
                if (debit - credit > 0) addDay(dailyExpensesMap, ymd, debit - credit);
              }
            });
          });
        }

        // 6. Global Expenses — Departmental ERP Journals (erp_journals)
        if (erpJrnSnap) {
          erpJrnSnap.docs.forEach((docSnap) => {
            const data = docSnap.data() as any;
            if (isDemoLikeRecord(docSnap.id, data)) return;
            const status = String(data.status || '').toLowerCase();
            if (['void', 'voided', 'reversed', 'cancelled', 'draft'].includes(status)) return;
            const src = String(data.sourceType || data.sourceModule || '').toLowerCase();
            if (src.includes('booking') || src.includes('bill') || src.includes('pos') || src.includes('commission')) {
              return;
            }
            const ymd = normalizeYmd(data.journalDate || data.date || data.createdAt);
            const lines: any[] = Array.isArray(data.lines) ? data.lines : [];
            lines.forEach((ln) => {
              if (isExpenseAccountCode(ln?.accountCode || ln?.code)) {
                const debit = Number(ln?.debit || 0);
                const credit = Number(ln?.credit || 0);
                if (debit - credit > 0) addDay(dailyExpensesMap, ymd, debit - credit);
              }
            });
          });
        }

        // 7. Active Catalog Products (fixes legacy "0 tours" count & enriches division mix)
        if (catProdSnap) {
          catProdSnap.docs.forEach((docSnap) => {
            const data = docSnap.data() as any;
            if (isDemoLikeRecord(docSnap.id, data)) return;
            if (data.isActive !== false) activeCatalogCount += 1;
            const nameKey = String(data.name || '').trim().toLowerCase();
            if (nameKey) {
              const cat = resolveEntitlementCategoryKey({
                name: data.name,
                categoryKey: data.categoryKey === 'package' ? undefined : data.categoryKey,
              });
              productCategoryMap[nameKey] = cat;
            }
          });
        }

        if (!cancelled) {
          setLedgerFeed({
            dailyPosMap,
            dailyExpensesMap,
            dailyTopUpMap,
            activeCatalogCount,
            productCategoryMap,
            loaded: true,
          });
        }
      } catch {
        if (!cancelled) {
          setLedgerFeed((prev) => ({ ...prev, loaded: true }));
        }
      }
    };

    loadFinancialFeed();
    return () => {
      cancelled = true;
    };
  }, []);

  // Build quick user lookup for resolving agent names when booking only stores agentId
  const userNameById = useMemo(() => {
    const map = new Map<string, string>();
    users.forEach((u) => {
      const label = u.companyName || (u as { agencyName?: string }).agencyName || u.displayName || '';
      if (u.uid && label) map.set(u.uid, label);
    });
    return map;
  }, [users]);

  // Complete executive analytics from live bookings, wristbands, POS & global expenses
  const analytics = useMemo(() => {
    const nonSimulated = bookings.filter((b) => !isSimulatedBookingRecord(b));
    const cancelledOrNoShow = nonSimulated.filter(
      (b) => b.status === 'cancelled' || b.status === 'no_show'
    );
    const activeBookings = nonSimulated.filter(
      (b) => b.status !== 'cancelled' && b.status !== 'no_show'
    );

    const getBookingGrossIDR = (b: Booking): number => {
      const slots = buildGuestWristbandSlots(b, wristbands);
      if (slots.length > 0) {
        let sum = 0;
        for (const slot of slots) {
          sum += calculateBandRevenueShare(b, {
            slotIndex: slot.slotIndex,
            guestType: slot.guestType,
            bandSuffix: slot.suffix,
            bandBookingId: slot.bandBookingId,
          }).bandGrossIDR;
        }
        if (sum > 0) return sum;
      }
      return Math.max(0, Number(b.totalAmount || 0));
    };

    const getBookingPax = (b: Booking): number =>
      Math.max(1, Number(b.participants?.adults || 0) + Number(b.participants?.children || 0));

    let paidRevenueIDR = 0;
    let unpaidRevenueIDR = 0;
    let paidBookingsCount = 0;
    let unpaidBookingsCount = 0;
    let tomorrowBookings = 0;
    let tomorrowPax = 0;
    let totalCommissionPayableIDR = 0;

    const enriched = activeBookings.map((b) => {
      const serviceYmd = resolveBookingServiceYmd(b);
      const createdYmd = resolveBookingCreatedYmd(b);
      const grossIDR = getBookingGrossIDR(b);
      const pax = getBookingPax(b);
      const channel = classifyBookingChannel(b);
      const normalizedSource = normalizeBookingSourceLabel(b.bookingSource, b.paymentMethod);

      const slots = buildGuestWristbandSlots(b, wristbands);
      let redeemedIDR = 0;
      let commissionIDR = 0;
      let bandsRedeemed = 0;
      for (const slot of slots) {
        const share = calculateBandRevenueShare(b, {
          slotIndex: slot.slotIndex,
          guestType: slot.guestType,
          bandSuffix: slot.suffix,
          bandBookingId: slot.bandBookingId,
        });
        const rec = evaluateBandRecognition(b, slot);
        if (rec.isRecognized) {
          redeemedIDR += share.bandGrossIDR;
          commissionIDR += share.bandCommission;
          bandsRedeemed += 1;
        }
      }

      if (serviceYmd === tomorrowYmd) {
        tomorrowBookings += 1;
        tomorrowPax += pax;
      }

      if (b.paymentStatus === 'paid') {
        paidRevenueIDR += grossIDR;
        paidBookingsCount += 1;
      } else {
        unpaidRevenueIDR += grossIDR;
        unpaidBookingsCount += 1;
      }

      const commissionTotal = Number(b.agentCommissionAmount || commissionIDR || 0);
      totalCommissionPayableIDR += commissionTotal;

      let paidIDR = 0;
      let unpaidIDR = 0;
      if (b.paymentStatus === 'paid') {
        paidIDR = grossIDR;
      } else if (b.paymentStatus === 'partially_paid') {
        const part = Math.min(grossIDR, Math.max(0, Number(b.paidAmount || 0)));
        paidIDR = part;
        unpaidIDR = Math.max(0, grossIDR - part);
      } else {
        unpaidIDR = grossIDR;
      }

      const rawAgentName =
        (b.agentName || '').trim() ||
        (b.agentId ? userNameById.get(b.agentId) || '' : '') ||
        (channel === 'agent' || channel === 'ota' ? (b.bookingSource || '').trim() : '');
      const lowerAgent = rawAgentName.toLowerCase();
      const validAgentName =
        !b.isWalkIn &&
        rawAgentName &&
        !['walk-in', 'walk in', 'direct', 'website'].includes(lowerAgent)
          ? rawAgentName
          : '';
      const debtorName = validAgentName || b.customerData?.fullName || 'Direct Guest';
      const debtorIsAgent = Boolean(validAgentName);

      return {
        booking: b,
        serviceYmd,
        createdYmd,
        grossIDR,
        paidIDR,
        unpaidIDR,
        redeemedIDR,
        commissionTotal,
        pax,
        bandsTotal: slots.length,
        bandsRedeemed,
        channel,
        normalizedSource,
        debtorName,
        debtorIsAgent,
      };
    });

    const isInPeriod = (ymd: string, target: ExecutivePeriod): boolean => {
      if (target === 'all') return true;
      if (!ymd || ymd.length !== 10) return false;
      if (target === 'today') return ymd === todayYmd;
      if (target === 'yesterday') return ymd === yesterdayYmd;
      if (target === 'week') return ymd >= weekStartYmd && ymd <= weekEndYmd;
      return ymd.startsWith(thisMonthPrefix);
    };

    const sumDayMap = (map: Record<string, number>, target: ExecutivePeriod): number => {
      let total = 0;
      for (const [ymd, val] of Object.entries(map)) {
        if (isInPeriod(ymd, target)) total += val;
      }
      return total;
    };

    const buildSummaryCard = (
      id: ExecutivePeriod,
      label: string,
      subtitle: string
    ): PeriodBucketSummary => {
      const items = enriched.filter((it) => isInPeriod(it.serviceYmd, id));
      const bookingsCount = items.length;
      const guestsCount = items.reduce((s, it) => s + it.pax, 0);
      const totalBookingValueIDR = items.reduce((s, it) => s + it.grossIDR, 0);
      const redeemedValueIDR = items.reduce((s, it) => s + it.redeemedIDR, 0);
      const commissionIDR = items.reduce((s, it) => s + it.commissionTotal, 0);
      const posFromFeed = sumDayMap(ledgerFeed.dailyPosMap, id);
      const posRevenueIDR =
        id === 'today' || id === 'all'
          ? Math.max(posFromFeed, todayPosIDR + todayAddOnIDR)
          : posFromFeed;
      const expensesIDR = sumDayMap(ledgerFeed.dailyExpensesMap, id);
      const revenueIDR = totalBookingValueIDR + posRevenueIDR;
      const paidIDR = items.reduce((s, it) => s + it.paidIDR, 0);
      const unpaidIDR = items.reduce((s, it) => s + it.unpaidIDR, 0);
      const paidCount = items.filter((it) => it.booking.paymentStatus === 'paid').length;
      const unpaidCount = items.filter((it) => it.unpaidIDR > 0).length;

      return {
        id,
        label,
        subtitle,
        bookingsCount,
        guestsCount,
        redeemedValueIDR,
        totalBookingValueIDR,
        bookingRevenueIDR: totalBookingValueIDR,
        posRevenueIDR,
        revenueIDR,
        expensesIDR,
        commissionIDR,
        netProfitIDR: revenueIDR - expensesIDR - commissionIDR,
        realNetCashIDR: paidIDR + posRevenueIDR - expensesIDR - commissionIDR,
        paidIDR,
        unpaidIDR,
        paidCount,
        unpaidCount,
        items: [...items].sort((a, b) => b.serviceYmd.localeCompare(a.serviceYmd)),
      };
    };

    const weekShortRange = `${new Date(weekStartYmd + 'T00:00:00').toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
    })}–${new Date(weekEndYmd + 'T00:00:00').toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
    })}`;

    const summaryCards: PeriodBucketSummary[] = [
      buildSummaryCard(
        'today',
        'Today',
        now.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })
      ),
      buildSummaryCard(
        'yesterday',
        'Yesterday',
        new Date(yesterdayYmd + 'T00:00:00').toLocaleDateString('en-US', {
          weekday: 'short',
          month: 'short',
          day: 'numeric',
        })
      ),
      buildSummaryCard('week', 'Week', weekShortRange),
      buildSummaryCard(
        'month',
        'Month',
        now.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
      ),
      buildSummaryCard('all', 'All Time', 'All recorded bookings'),
    ];

    const activePeriodCard =
      summaryCards.find((c) => c.id === period) || summaryCards[3];

    // Daily / Monthly Revenue vs Expenses Bar Chart Data (Week | Month | Year)
    const graphSeries: Array<{
      key: string;
      label: string;
      revenueIDR: number;
      bookingRevenueIDR: number;
      posRevenueIDR: number;
      expensesIDR: number;
      netIDR: number;
      bookings: number;
      guests: number;
      isFuture: boolean;
      isToday: boolean;
    }> = [];

    const todayMonthPrefix = thisMonthPrefix;
    let todayChartLabel: string | null = null;

    if (graphRange === 'year') {
      for (let m = 0; m < 12; m++) {
        const d = new Date(now.getFullYear(), m, 1);
        const ym = `${currentYearPrefix}-${String(m + 1).padStart(2, '0')}`;
        const label = d.toLocaleDateString('en-US', { month: 'short' });
        if (ym === todayMonthPrefix) todayChartLabel = label;
        let bookingRev = 0;
        let bookingsCnt = 0;
        let guests = 0;
        for (const it of enriched) {
          if (it.serviceYmd.startsWith(ym)) {
            bookingRev += it.grossIDR;
            bookingsCnt += 1;
            guests += it.pax;
          }
        }
        let posRev = 0;
        for (const [ymd, val] of Object.entries(ledgerFeed.dailyPosMap)) {
          if (ymd.startsWith(ym)) posRev += val;
        }
        let expVal = 0;
        for (const [ymd, val] of Object.entries(ledgerFeed.dailyExpensesMap)) {
          if (ymd.startsWith(ym)) expVal += val;
        }
        const totalRev = bookingRev + posRev;
        graphSeries.push({
          key: ym,
          label,
          revenueIDR: totalRev,
          bookingRevenueIDR: bookingRev,
          posRevenueIDR: posRev,
          expensesIDR: expVal,
          netIDR: totalRev - expVal,
          bookings: bookingsCnt,
          guests,
          isFuture: ym > todayMonthPrefix,
          isToday: ym === todayMonthPrefix,
        });
      }
    } else if (graphRange === 'month') {
      const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
      for (let dayNum = 1; dayNum <= daysInMonth; dayNum++) {
        const ymd = `${thisMonthPrefix}-${String(dayNum).padStart(2, '0')}`;
        const label = String(dayNum);
        if (ymd === todayYmd) todayChartLabel = label;
        let bookingRev = 0;
        let bookingsCnt = 0;
        let guests = 0;
        for (const it of enriched) {
          if (it.serviceYmd === ymd) {
            bookingRev += it.grossIDR;
            bookingsCnt += 1;
            guests += it.pax;
          }
        }
        const rawPos = ledgerFeed.dailyPosMap[ymd] || 0;
        const posRev = ymd === todayYmd ? Math.max(rawPos, todayPosIDR + todayAddOnIDR) : rawPos;
        const expVal = ledgerFeed.dailyExpensesMap[ymd] || 0;
        const totalRev = bookingRev + posRev;
        graphSeries.push({
          key: ymd,
          label,
          revenueIDR: totalRev,
          bookingRevenueIDR: bookingRev,
          posRevenueIDR: posRev,
          expensesIDR: expVal,
          netIDR: totalRev - expVal,
          bookings: bookingsCnt,
          guests,
          isFuture: ymd > todayYmd,
          isToday: ymd === todayYmd,
        });
      }
    } else {
      const startDate = new Date(weekStartYmd + 'T00:00:00');
      for (let i = 0; i < 7; i++) {
        const d = new Date(startDate);
        d.setDate(startDate.getDate() + i);
        const ymd = toLocalYmd(d);
        const label = d.toLocaleDateString('en-US', { weekday: 'short', day: 'numeric' });
        if (ymd === todayYmd) todayChartLabel = label;
        let bookingRev = 0;
        let bookingsCnt = 0;
        let guests = 0;
        for (const it of enriched) {
          if (it.serviceYmd === ymd) {
            bookingRev += it.grossIDR;
            bookingsCnt += 1;
            guests += it.pax;
          }
        }
        const rawPos = ledgerFeed.dailyPosMap[ymd] || 0;
        const posRev = ymd === todayYmd ? Math.max(rawPos, todayPosIDR + todayAddOnIDR) : rawPos;
        const expVal = ledgerFeed.dailyExpensesMap[ymd] || 0;
        const totalRev = bookingRev + posRev;
        graphSeries.push({
          key: ymd,
          label,
          revenueIDR: totalRev,
          bookingRevenueIDR: bookingRev,
          posRevenueIDR: posRev,
          expensesIDR: expVal,
          netIDR: totalRev - expVal,
          bookings: bookingsCnt,
          guests,
          isFuture: ymd > todayYmd,
          isToday: ymd === todayYmd,
        });
      }
    }

    const graphTotals = graphSeries.reduce(
      (acc, p) => {
        acc.revenueIDR += p.revenueIDR;
        acc.bookingRevenueIDR += p.bookingRevenueIDR;
        acc.posRevenueIDR += p.posRevenueIDR;
        acc.expensesIDR += p.expensesIDR;
        acc.netIDR += p.netIDR;
        return acc;
      },
      { revenueIDR: 0, bookingRevenueIDR: 0, posRevenueIDR: 0, expensesIDR: 0, netIDR: 0 }
    );
    const graphMarginPct =
      graphTotals.revenueIDR > 0
        ? (graphTotals.netIDR / graphTotals.revenueIDR) * 100
        : null;

    // Unified period-filtered booking items driving Top lists, Divisions, and Channels
    const periodItems = activePeriodCard.items;

    // Revenue by Division (Boat · Watersport · F&B · Tour)
    const divisionTotals: Record<
      CounterCategoryKey,
      { bookings: number; guests: number; revenueIDR: number }
    > = {
      tour: { bookings: 0, guests: 0, revenueIDR: 0 },
      watersport: { bookings: 0, guests: 0, revenueIDR: 0 },
      boat: { bookings: 0, guests: 0, revenueIDR: 0 },
      fnb: { bookings: 0, guests: 0, revenueIDR: 0 },
    };

    const resolveLineDivision = (
      title: string,
      rawCategory?: string,
      fallbackCategoryKey?: CounterCategoryKey
    ): CounterCategoryKey => {
      const lookup = ledgerFeed.productCategoryMap[title.trim().toLowerCase()];
      return resolveEntitlementCategoryKey({
        name: title,
        category: rawCategory,
        categoryKey: lookup || fallbackCategoryKey,
      });
    };

    for (const item of periodItems) {
      const b = item.booking;
      const bookedItems = Array.isArray(b.bookedItems) ? b.bookedItems : [];
      if (bookedItems.length > 0) {
        const seenDiv = new Set<CounterCategoryKey>();
        for (const li of bookedItems) {
          const title = (li.title || b.tourTitle || 'Tour Package').trim();
          const div = resolveLineDivision(title, li.category);
          const subtotal = Math.max(0, Number(li.subtotal || 0));
          divisionTotals[div].revenueIDR += subtotal;
          divisionTotals[div].guests += Math.max(1, Number(li.quantity || item.pax));
          if (!seenDiv.has(div)) {
            divisionTotals[div].bookings += 1;
            seenDiv.add(div);
          }
        }
      } else {
        const div = resolveLineDivision(b.tourTitle || 'Tour Package');
        divisionTotals[div].revenueIDR += item.grossIDR;
        divisionTotals[div].guests += item.pax;
        divisionTotals[div].bookings += 1;
      }
    }

    const totalDivisionRev = Object.values(divisionTotals).reduce(
      (s, d) => s + d.revenueIDR,
      0
    );
    const divisions = (['tour', 'watersport', 'boat', 'fnb'] as CounterCategoryKey[])
      .map((key) => ({
        key,
        ...DIVISION_META[key],
        ...divisionTotals[key],
        sharePct: totalDivisionRev > 0 ? (divisionTotals[key].revenueIDR / totalDivisionRev) * 100 : 0,
      }))
      .sort((a, b) => b.revenueIDR - a.revenueIDR);

    // Channel Revenue Mix (unified period)
    const channelTotals: Record<
      CustomerChannelType,
      { bookings: number; guests: number; revenueIDR: number }
    > = {
      website: { bookings: 0, guests: 0, revenueIDR: 0 },
      ota: { bookings: 0, guests: 0, revenueIDR: 0 },
      agent: { bookings: 0, guests: 0, revenueIDR: 0 },
      walkin: { bookings: 0, guests: 0, revenueIDR: 0 },
    };
    for (const it of periodItems) {
      const ch = channelTotals[it.channel];
      ch.bookings += 1;
      ch.guests += it.pax;
      ch.revenueIDR += it.grossIDR;
    }
    const channels = (['website', 'ota', 'agent', 'walkin'] as CustomerChannelType[]).map(
      (channel) => {
        const row = channelTotals[channel];
        const sharePct =
          activePeriodCard.bookingRevenueIDR > 0
            ? (row.revenueIDR / activePeriodCard.bookingRevenueIDR) * 100
            : 0;
        return {
          channel,
          ...CHANNEL_META[channel],
          ...row,
          sharePct,
        };
      }
    );

    // Who Owes You Money (ALL unpaid active bookings grouped by Agent / Debtor, sorted by urgency)
    const debtorMap = new Map<
      string,
      {
        key: string;
        name: string;
        isAgent: boolean;
        unpaidIDR: number;
        bookingsCount: number;
        earliestYmd: string;
        hasOverdue: boolean;
        hasToday: boolean;
        sampleBookingId: string;
      }
    >();
    let overdueUnpaidCount = 0;
    let overdueUnpaidIDR = 0;

    for (const it of enriched) {
      if (it.unpaidIDR <= 0) continue;
      const isOverdue = Boolean(it.serviceYmd && it.serviceYmd < todayYmd);
      const isToday = it.serviceYmd === todayYmd;
      if (isOverdue) {
        overdueUnpaidCount += 1;
        overdueUnpaidIDR += it.unpaidIDR;
      }
      const key = `${it.debtorIsAgent ? 'a' : 'g'}:${it.debtorName.toLowerCase()}`;
      const cur = debtorMap.get(key) || {
        key,
        name: it.debtorName,
        isAgent: it.debtorIsAgent,
        unpaidIDR: 0,
        bookingsCount: 0,
        earliestYmd: it.serviceYmd || '9999-12-31',
        hasOverdue: false,
        hasToday: false,
        sampleBookingId: it.booking.id,
      };
      cur.unpaidIDR += it.unpaidIDR;
      cur.bookingsCount += 1;
      if (it.serviceYmd && it.serviceYmd < cur.earliestYmd) {
        cur.earliestYmd = it.serviceYmd;
        cur.sampleBookingId = it.booking.id;
      }
      if (isOverdue) cur.hasOverdue = true;
      if (isToday) cur.hasToday = true;
      debtorMap.set(key, cur);
    }

    const unpaidDebtors = Array.from(debtorMap.values())
      .sort((a, b) => {
        if (a.hasOverdue !== b.hasOverdue) return a.hasOverdue ? -1 : 1;
        if (a.hasToday !== b.hasToday) return a.hasToday ? -1 : 1;
        return b.unpaidIDR - a.unpaidIDR;
      })
      .slice(0, 6);

    // Top Package / Tour (unified period)
    const productMap = new Map<
      string,
      {
        key: string;
        title: string;
        subtitle: string;
        category: string;
        bookings: number;
        guests: number;
        revenueIDR: number;
      }
    >();

    for (const item of periodItems) {
      const b = item.booking;
      const bookedItems = Array.isArray(b.bookedItems) ? b.bookedItems : [];
      if (bookedItems.length > 0) {
        const seenInBooking = new Set<string>();
        for (const li of bookedItems) {
          const title = (li.title || b.tourTitle || 'Tour Package').trim();
          const pKey = title.toLowerCase();
          const resolvedDiv = resolveLineDivision(title, li.category);
          const cur = productMap.get(pKey) || {
            key: pKey,
            title,
            subtitle: li.packageName || li.subtitle || b.packageName || 'Standard Package',
            category: DIVISION_META[resolvedDiv].label,
            bookings: 0,
            guests: 0,
            revenueIDR: 0,
          };
          if (!seenInBooking.has(pKey)) {
            cur.bookings += 1;
            seenInBooking.add(pKey);
          }
          cur.guests += Math.max(1, Number(li.quantity || item.pax));
          cur.revenueIDR += Math.max(0, Number(li.subtotal || 0));
          productMap.set(pKey, cur);
        }
      } else {
        const title = (b.tourTitle || 'Custom Package').trim();
        const pKey = title.toLowerCase();
        const resolvedDiv = resolveLineDivision(title);
        const cur = productMap.get(pKey) || {
          key: pKey,
          title,
          subtitle: b.packageName || 'Standard Package',
          category: DIVISION_META[resolvedDiv].label,
          bookings: 0,
          guests: 0,
          revenueIDR: 0,
        };
        cur.bookings += 1;
        cur.guests += item.pax;
        cur.revenueIDR += item.grossIDR;
        productMap.set(pKey, cur);
      }
    }

    const totalProductRev = Array.from(productMap.values()).reduce(
      (s, p) => s + p.revenueIDR,
      0
    );
    const topPackages = Array.from(productMap.values())
      .sort((a, b) => b.revenueIDR - a.revenueIDR || b.bookings - a.bookings)
      .slice(0, 6)
      .map((p) => ({
        ...p,
        sharePct: totalProductRev > 0 ? (p.revenueIDR / totalProductRev) * 100 : 0,
      }));

    // Top Agents (includes each agent's unpaid balance in the selected period)
    const agentMap = new Map<
      string,
      {
        key: string;
        name: string;
        bookings: number;
        guests: number;
        revenueIDR: number;
        commissionIDR: number;
        unpaidIDR: number;
      }
    >();

    for (const item of periodItems) {
      if (!item.debtorIsAgent) continue;
      const lower = item.debtorName.toLowerCase();
      const cur = agentMap.get(lower) || {
        key: lower,
        name: item.debtorName,
        bookings: 0,
        guests: 0,
        revenueIDR: 0,
        commissionIDR: 0,
        unpaidIDR: 0,
      };
      cur.bookings += 1;
      cur.guests += item.pax;
      cur.revenueIDR += item.grossIDR;
      cur.commissionIDR += item.commissionTotal;
      cur.unpaidIDR += item.unpaidIDR;
      agentMap.set(lower, cur);
    }

    const totalAgentRev = Array.from(agentMap.values()).reduce((s, a) => s + a.revenueIDR, 0);
    const topAgents = Array.from(agentMap.values())
      .sort((a, b) => b.revenueIDR - a.revenueIDR || b.bookings - a.bookings)
      .slice(0, 6)
      .map((a) => ({
        ...a,
        sharePct: totalAgentRev > 0 ? (a.revenueIDR / totalAgentRev) * 100 : 0,
      }));

    const recentBookings = [...enriched]
      .sort((a, b) => b.createdYmd.localeCompare(a.createdYmd))
      .slice(0, 6);

    const agentCount = users.filter((u) => u.role === 'agent').length;
    const customerCount = users.filter((u) => u.role === 'customer').length;
    const staffCount = users.filter((u) => !['customer', 'agent'].includes(u.role)).length;
    const publishedToursCount = tours.filter(
      (t) => t.status === 'published' || (t as { status?: string }).status === 'active'
    ).length;
    const activeProductsCount =
      ledgerFeed.activeCatalogCount > 0
        ? ledgerFeed.activeCatalogCount
        : publishedToursCount > 0
          ? publishedToursCount
          : productMap.size;

    const sumAllDays = (map: Record<string, number>) =>
      Object.values(map).reduce((acc, v) => acc + v, 0);
    const topUpIDR =
      period === 'all'
        ? Math.max(sumAllDays(ledgerFeed.dailyTopUpMap), todayTopUpIDR)
        : period === 'today'
          ? Math.max(sumDayMap(ledgerFeed.dailyTopUpMap, 'today'), todayTopUpIDR)
          : sumDayMap(ledgerFeed.dailyTopUpMap, period);

    const periodBandsTotal = periodItems.reduce((s, it) => s + it.bandsTotal, 0);
    const periodBandsRedeemed = periodItems.reduce((s, it) => s + it.bandsRedeemed, 0);
    const periodDeferredIDR = Math.max(
      0,
      activePeriodCard.bookingRevenueIDR - activePeriodCard.redeemedValueIDR
    );
    const periodCollectionPct =
      activePeriodCard.bookingRevenueIDR > 0
        ? Math.round((activePeriodCard.paidIDR / activePeriodCard.bookingRevenueIDR) * 100)
        : 0;
    const periodRedeemedPct =
      activePeriodCard.bookingRevenueIDR > 0
        ? Math.round(
            (activePeriodCard.redeemedValueIDR / activePeriodCard.bookingRevenueIDR) * 100
          )
        : 0;
    const periodAovIDR =
      activePeriodCard.bookingsCount > 0
        ? activePeriodCard.bookingRevenueIDR / activePeriodCard.bookingsCount
        : 0;
    const periodPerPaxIDR =
      activePeriodCard.guestsCount > 0
        ? activePeriodCard.bookingRevenueIDR / activePeriodCard.guestsCount
        : 0;
    const periodCashMarginPct =
      activePeriodCard.paidIDR + activePeriodCard.posRevenueIDR > 0
        ? (activePeriodCard.realNetCashIDR /
            (activePeriodCard.paidIDR + activePeriodCard.posRevenueIDR)) *
          100
        : null;
    const periodBookedMarginPct =
      activePeriodCard.revenueIDR > 0
        ? (activePeriodCard.netProfitIDR / activePeriodCard.revenueIDR) * 100
        : null;

    return {
      summaryCards,
      activePeriodCard,
      topUpIDR,
      periodBandsTotal,
      periodBandsRedeemed,
      periodDeferredIDR,
      periodCollectionPct,
      periodRedeemedPct,
      periodAovIDR,
      periodPerPaxIDR,
      periodCashMarginPct,
      periodBookedMarginPct,
      divisions,
      channels,
      unpaidDebtors,
      overdueUnpaidCount,
      overdueUnpaidIDR,
      graphSeries,
      todayChartLabel,
      graphTotals,
      graphMarginPct,
      topPackages,
      topAgents,
      recentBookings,
      paidRevenueIDR,
      unpaidRevenueIDR,
      paidBookingsCount,
      unpaidBookingsCount,
      totalCommissionPayableIDR,
      tomorrowBookings,
      tomorrowPax,
      cancelledCount: cancelledOrNoShow.length,
      agentCount,
      customerCount,
      staffCount,
      activeProductsCount,
      totalActiveBookings: activeBookings.length,
      totalActiveGuests: enriched.reduce((s, i) => s + i.pax, 0),
    };
  }, [
    bookings,
    wristbands,
    users,
    tours,
    userNameById,
    ledgerFeed,
    period,
    graphRange,
    todayYmd,
    yesterdayYmd,
    weekStartYmd,
    weekEndYmd,
    thisMonthPrefix,
    currentYearPrefix,
    lastMonthPrefix,
    tomorrowYmd,
    todayPosIDR,
    todayTopUpIDR,
    todayAddOnIDR,
    now,
  ]);

  const todayDisplayDate = now.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
  const currentMonthLabel = now.toLocaleDateString('en-US', {
    month: 'long',
    year: 'numeric',
  });

  const selectedPeriodLabel =
    period === 'today'
      ? 'Today'
      : period === 'yesterday'
        ? 'Yesterday'
        : period === 'week'
          ? 'This Week'
          : period === 'all'
            ? 'All Time'
            : currentMonthLabel;

  const attentionAlerts = useMemo(() => {
    const items: Array<{ label: string; onClick: () => void }> = [];
    if (pendingDeleteRequests.length > 0) {
      items.push({
        label: `${pendingDeleteRequests.length} delete approval${pendingDeleteRequests.length > 1 ? 's' : ''} awaiting review`,
        onClick: () => onNavigate('system-logs'),
      });
    }
    if (ops.todayNeedBandCount > 0) {
      items.push({
        label: `${ops.todayNeedBandCount} unwritten band${ops.todayNeedBandCount > 1 ? 's' : ''} today`,
        onClick: () => onNavigate('nfc-write'),
      });
    }
    if (analytics.overdueUnpaidCount > 0) {
      items.push({
        label: `${analytics.overdueUnpaidCount} overdue unpaid (${formatCompactMoney(analytics.overdueUnpaidIDR, currency)})`,
        onClick: () => onNavigate('invoices'),
      });
    }
    if (lowStockItems.length > 0) {
      items.push({
        label: `${lowStockItems.length} item${lowStockItems.length > 1 ? 's' : ''} low stock`,
        onClick: () => onNavigate('all-tours'),
      });
    }
    return items;
  }, [
    pendingDeleteRequests.length,
    ops.todayNeedBandCount,
    analytics.overdueUnpaidCount,
    analytics.overdueUnpaidIDR,
    lowStockItems.length,
    currency,
    onNavigate,
  ]);

  const quickShortcuts = [
    { label: 'Bookings', icon: CalendarCheck, onClick: () => onNavigate('bookings') },
    { label: 'Accounting', icon: FileSpreadsheet, onClick: () => onNavigate('plugin-accounting') },
    { label: 'Band Reader', icon: ScanLine, onClick: () => onNavigate('nfc-station') },
    { label: 'Write Band', icon: Sparkles, onClick: () => onNavigate('nfc-write') },
    { label: 'Products', icon: Package, onClick: () => onNavigate('all-tours') },
    { label: 'Agent Payouts', icon: Wallet, onClick: () => onNavigate('payouts') },
    { label: 'Team & Roles', icon: ShieldCheck, onClick: () => onNavigate('access-roles') },
    { label: 'Collect & Return', icon: RotateCcw, onClick: onOpenCheckoutPicker },
  ];

  const activeCard = analytics.activePeriodCard;

  return (
    <div className="max-w-7xl mx-auto space-y-5 tabular-nums">
      {/* Executive Header & Unified Period Switcher */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-500">
            <span>Owner Executive Summary</span>
            <span aria-hidden="true">·</span>
            <span>{todayDisplayDate}</span>
            <span aria-hidden="true">·</span>
            <span>{selectedPeriodLabel}</span>
          </div>
          <h1 className="text-2xl sm:text-[26px] font-bold tracking-tight text-slate-950 mt-0.5">
            Business Overview
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Unified Period Switcher: Today | Yesterday | Week | Month | All Time */}
          <div
            className="inline-flex items-center bg-slate-100 p-1 rounded-xl overflow-x-auto max-w-full"
            role="tablist"
            aria-label="Business summary period"
          >
            {analytics.summaryCards.map((card) => {
              const active = period === card.id;
              return (
                <button
                  key={card.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setPeriod(card.id)}
                  className={cn(
                    'px-2.5 sm:px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0',
                    active
                      ? 'bg-white text-[#0F766E] shadow-2xs'
                      : 'text-slate-600 hover:text-slate-950'
                  )}
                >
                  {card.label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() =>
              onOpenClassicSummary ? onOpenClassicSummary() : onNavigate('analytics')
            }
            className="px-3.5 py-2 rounded-xl bg-white border border-slate-200 hover:border-slate-300 text-xs font-semibold text-slate-700 hover:text-slate-950 inline-flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap shrink-0"
          >
            <BarChart3 className="h-3.5 w-3.5 text-[#0F766E]" />
            <span className="hidden sm:inline">System Analytics</span>
            <span className="sm:hidden">Analytics</span>
          </button>

          <button
            type="button"
            onClick={() => onNavigate('plugin-accounting')}
            className="px-3.5 py-2 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap shrink-0"
          >
            <FileSpreadsheet className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Accounting Ledger</span>
            <span className="sm:hidden">Ledger</span>
          </button>
        </div>
      </div>

      {/* Conditional Action Alert Strip (non-duplicated urgent items only) */}
      {attentionAlerts.length > 0 && (
        <div className="bg-red-50 border border-red-200 rounded-2xl px-4 py-2.5 flex items-center gap-2.5">
          <AlertTriangle className="h-4 w-4 text-red-600 shrink-0" />
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-semibold text-red-700">
            {attentionAlerts.map((alert, idx) => (
              <React.Fragment key={alert.label}>
                {idx > 0 && <span className="text-red-300" aria-hidden="true">·</span>}
                <button
                  type="button"
                  onClick={alert.onClick}
                  className="inline-flex items-center gap-0.5 hover:underline cursor-pointer text-left"
                >
                  <span>{alert.label}</span>
                  <ChevronRight className="h-3.5 w-3.5 shrink-0" />
                </button>
              </React.Fragment>
            ))}
          </div>
        </div>
      )}

      {/* ==================== SECTION 1: MONEY REALITY (4 KPI CARDS, 2x2 ON MOBILE) ==================== */}
      <section className="grid grid-cols-2 xl:grid-cols-4 gap-3 sm:gap-4" aria-label="Key financial metrics">
        {/* Card 1: Cash Collected */}
        <button
          type="button"
          onClick={() => onNavigate('invoices')}
          className="text-left bg-white border border-slate-200 hover:border-[#0F766E]/60 rounded-2xl p-4 sm:p-5 flex flex-col justify-between gap-3 transition-colors cursor-pointer min-w-0"
        >
          <div className="w-full">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] sm:text-xs font-semibold text-slate-500 truncate">
                Cash Collected
              </span>
              <span
                className={cn(
                  'text-[11px] font-bold shrink-0',
                  analytics.periodCollectionPct >= 80
                    ? 'text-emerald-700'
                    : activeCard.unpaidCount > 0
                      ? 'text-rose-600'
                      : 'text-slate-500'
                )}
              >
                {analytics.periodCollectionPct}%
              </span>
            </div>
            <div className="text-lg sm:text-2xl font-bold text-emerald-700 tracking-tight mt-1 truncate">
              {formatCompactMoney(activeCard.paidIDR, currency)}
            </div>
            <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden mt-2.5">
              <div
                className="h-full bg-emerald-600 rounded-full transition-all"
                style={{ width: `${Math.min(100, Math.max(0, analytics.periodCollectionPct))}%` }}
              />
            </div>
          </div>
          <div className="w-full flex items-center justify-between gap-1 text-[11px] pt-2 border-t border-slate-100">
            <span className={cn('truncate font-semibold', activeCard.unpaidIDR > 0 ? 'text-rose-600' : 'text-slate-500')}>
              Unpaid {formatCompactMoney(activeCard.unpaidIDR, currency)}
            </span>
            <span className="text-slate-500 font-medium shrink-0">
              {activeCard.unpaidCount} due
            </span>
          </div>
        </button>

        {/* Card 2: Earned / Delivered */}
        <button
          type="button"
          onClick={() => setDetailPeriod(period)}
          className="text-left bg-white border border-slate-200 hover:border-[#0F766E]/60 rounded-2xl p-4 sm:p-5 flex flex-col justify-between gap-3 transition-colors cursor-pointer min-w-0"
        >
          <div className="w-full">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] sm:text-xs font-semibold text-slate-500 truncate">
                Earned / Delivered
              </span>
              <span className="text-[11px] font-bold text-[#0F766E] shrink-0">
                {analytics.periodRedeemedPct}%
              </span>
            </div>
            <div className="text-lg sm:text-2xl font-bold text-slate-950 tracking-tight mt-1 truncate">
              {formatCompactMoney(activeCard.redeemedValueIDR, currency)}
            </div>
            <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden mt-2.5">
              <div
                className="h-full bg-[#0F766E] rounded-full transition-all"
                style={{ width: `${Math.min(100, Math.max(0, analytics.periodRedeemedPct))}%` }}
              />
            </div>
          </div>
          <div className="w-full flex items-center justify-between gap-1 text-[11px] pt-2 border-t border-slate-100">
            <span className="truncate text-slate-500 font-medium">
              Pending {formatCompactMoney(analytics.periodDeferredIDR, currency)}
            </span>
            <span className="text-slate-700 font-semibold shrink-0">
              {analytics.periodBandsRedeemed}/{analytics.periodBandsTotal} bands
            </span>
          </div>
        </button>

        {/* Card 3: Booked Sales (includes accurate AOV & per-pax) */}
        <button
          type="button"
          onClick={() => setDetailPeriod(period)}
          className="text-left bg-white border border-slate-200 hover:border-[#0F766E]/60 rounded-2xl p-4 sm:p-5 flex flex-col justify-between gap-3 transition-colors cursor-pointer min-w-0"
        >
          <div className="w-full">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] sm:text-xs font-semibold text-slate-500 truncate">
                Booked Sales
              </span>
              <span className="text-[11px] font-semibold text-slate-500 shrink-0">
                {activeCard.bookingsCount} bkg
              </span>
            </div>
            <div className="text-lg sm:text-2xl font-bold text-slate-950 tracking-tight mt-1 truncate">
              {formatCompactMoney(activeCard.revenueIDR, currency)}
            </div>
            <div className="text-[11px] text-slate-500 mt-1.5 truncate">
              {activeCard.guestsCount} pax · POS {formatCompactMoney(activeCard.posRevenueIDR, currency)}
            </div>
          </div>
          <div className="w-full flex items-center justify-between gap-1 text-[11px] pt-2 border-t border-slate-100">
            <span className="truncate text-slate-500 font-medium">
              Avg {formatCompactMoney(analytics.periodAovIDR, currency)}/bkg
            </span>
            <span className="text-slate-700 font-semibold shrink-0">
              {formatCompactMoney(analytics.periodPerPaxIDR, currency)}/pax
            </span>
          </div>
        </button>

        {/* Card 4: Real Net Cash (Collected + POS - Expenses - Commissions) */}
        <button
          type="button"
          onClick={() => onNavigate('acc-reports')}
          className="text-left bg-white border border-slate-200 hover:border-[#0F766E]/60 rounded-2xl p-4 sm:p-5 flex flex-col justify-between gap-3 transition-colors cursor-pointer min-w-0"
        >
          <div className="w-full">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] sm:text-xs font-semibold text-slate-500 truncate">
                Real Net Cash
              </span>
              {analytics.periodCashMarginPct !== null ? (
                <span
                  className={cn(
                    'text-[11px] font-bold shrink-0',
                    analytics.periodCashMarginPct >= 0 ? 'text-emerald-700' : 'text-rose-600'
                  )}
                >
                  {analytics.periodCashMarginPct.toFixed(0)}%
                </span>
              ) : null}
            </div>
            <div
              className={cn(
                'text-lg sm:text-2xl font-bold tracking-tight mt-1 truncate',
                activeCard.realNetCashIDR >= 0 ? 'text-slate-950' : 'text-rose-600'
              )}
            >
              {activeCard.realNetCashIDR >= 0 ? '+' : ''}
              {formatCompactMoney(activeCard.realNetCashIDR, currency)}
            </div>
            <div className="text-[11px] text-slate-500 mt-1.5 truncate">
              Exp {formatCompactMoney(activeCard.expensesIDR, currency)} · Comm {formatCompactMoney(activeCard.commissionIDR, currency)}
            </div>
          </div>
          <div className="w-full flex items-center justify-between gap-1 text-[11px] pt-2 border-t border-slate-100">
            <span className="truncate text-slate-500 font-medium">Booked Net</span>
            <span
              className={cn(
                'font-semibold shrink-0',
                activeCard.netProfitIDR >= 0 ? 'text-emerald-700' : 'text-rose-600'
              )}
            >
              {activeCard.netProfitIDR >= 0 ? '+' : ''}
              {formatCompactMoney(activeCard.netProfitIDR, currency)}
            </span>
          </div>
        </button>
      </section>

      {/* ==================== SECTION 2: NEEDS ACTION RIGHT NOW (WHO OWES + TODAY'S READINESS) ==================== */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Left: Who Owes You Money (All-time unpaid AR sorted by overdue / today / amount) */}
        <section className="lg:col-span-7 bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 flex flex-col">
          <div className="flex flex-wrap items-start justify-between gap-2 pb-3 border-b border-slate-100">
            <div className="min-w-0">
              <h2 className="text-base font-bold text-slate-950 tracking-tight">
                Who Owes You Money
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {analytics.unpaidBookingsCount > 0 ? (
                  <>
                    <span className="font-semibold text-rose-600">
                      {formatCompactMoney(analytics.unpaidRevenueIDR, currency)}
                    </span>{' '}
                    unpaid across {analytics.unpaidBookingsCount} active booking
                    {analytics.unpaidBookingsCount === 1 ? '' : 's'}
                    {analytics.overdueUnpaidCount > 0 && (
                      <>
                        {' · '}
                        <span className="font-semibold text-rose-600">
                          {analytics.overdueUnpaidCount} overdue
                        </span>
                      </>
                    )}
                  </>
                ) : (
                  'All active bookings are paid in full'
                )}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('invoices')}
              className="text-xs font-semibold text-[#0F766E] hover:text-[#115E59] inline-flex items-center gap-0.5 cursor-pointer whitespace-nowrap shrink-0"
            >
              <span>View Invoices</span>
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>

          {analytics.unpaidDebtors.length === 0 ? (
            <div className="py-10 text-center flex-1 flex flex-col items-center justify-center">
              <p className="text-sm font-semibold text-emerald-700">Zero outstanding balance</p>
              <p className="text-xs text-slate-500 mt-1">
                Every active reservation has been settled.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100 flex-1">
              <div className="grid grid-cols-12 py-2.5 text-[11px] font-semibold text-slate-400">
                <div className="col-span-6">Agent / Guest</div>
                <div className="col-span-3 text-right">Trip Date</div>
                <div className="col-span-3 text-right">Balance Due</div>
              </div>
              {analytics.unpaidDebtors.map((d) => {
                const dateLabel =
                  d.earliestYmd === '9999-12-31'
                    ? '—'
                    : d.hasToday
                      ? 'Today'
                      : new Date(d.earliestYmd + 'T00:00:00').toLocaleDateString('en-US', {
                          month: 'short',
                          day: 'numeric',
                        });
                return (
                  <button
                    key={d.key}
                    type="button"
                    onClick={() => onNavigate('bookings', { bookingId: d.sampleBookingId })}
                    className="w-full grid grid-cols-12 items-center py-3 text-left hover:bg-slate-50 -mx-2 px-2 rounded-lg transition-colors cursor-pointer group"
                  >
                    <div className="col-span-6 min-w-0 pr-2">
                      <div className="text-sm font-semibold text-slate-950 truncate group-hover:text-[#0F766E] transition-colors">
                        {d.name}
                      </div>
                      <div className="text-[11px] text-slate-500 truncate">
                        {d.isAgent ? 'Travel Agent' : 'Direct Guest'} · {d.bookingsCount}{' '}
                        {d.bookingsCount === 1 ? 'booking' : 'bookings'}
                      </div>
                    </div>
                    <div className="col-span-3 text-right">
                      <div
                        className={cn(
                          'text-xs font-semibold whitespace-nowrap',
                          d.hasOverdue
                            ? 'text-rose-600'
                            : d.hasToday
                              ? 'text-amber-700'
                              : 'text-slate-600'
                        )}
                      >
                        {dateLabel}
                      </div>
                      {d.hasOverdue && (
                        <div className="text-[10px] font-semibold text-rose-600">Overdue</div>
                      )}
                    </div>
                    <div className="col-span-3 text-right">
                      <div className="text-sm font-bold text-rose-600 whitespace-nowrap">
                        {formatCompactMoney(d.unpaidIDR, currency)}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </section>

        {/* Right: Today's Readiness & Quick Actions */}
        <section className="lg:col-span-5 bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 flex flex-col justify-between gap-4">
          <div className="space-y-4">
            <div className="pb-3 border-b border-slate-100">
              <h2 className="text-base font-bold text-slate-950 tracking-tight">
                Today&apos;s Readiness
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Live arrivals, wristband status &amp; quick tools
              </p>
            </div>

            <div className="grid grid-cols-2 gap-x-5 gap-y-4 text-xs">
              <div>
                <div className="text-[11px] font-semibold text-slate-500">Arrivals Today</div>
                <div className="text-base font-bold text-slate-950 mt-0.5">
                  {ops.todayArrivals.length} bkg · {ops.todayGuests} pax
                </div>
                <div className="text-[11px] text-slate-500 mt-0.5">
                  Tomorrow: {analytics.tomorrowBookings} bkg ({analytics.tomorrowPax} pax)
                </div>
              </div>

              <div>
                <div className="text-[11px] font-semibold text-slate-500">Bands Redeemed</div>
                <div className="text-base font-bold text-slate-950 mt-0.5">
                  {ops.todayRedeemedBands} / {ops.todayTotalBands}
                </div>
                <div
                  className={cn(
                    'text-[11px] font-semibold mt-0.5',
                    ops.todayNeedBandCount > 0 ? 'text-rose-600' : 'text-emerald-700'
                  )}
                >
                  {ops.todayNeedBandCount > 0
                    ? `${ops.todayNeedBandCount} unwritten`
                    : 'All bands written'}
                </div>
              </div>

              <div>
                <div className="text-[11px] font-semibold text-slate-500">Wristband Pool</div>
                <div className="text-base font-bold text-slate-950 mt-0.5">
                  {projectedActiveBands.length} active
                </div>
                <div className="text-[11px] text-slate-500 mt-0.5">
                  {warehouseStats.ready} ready in stock
                </div>
              </div>

              <div>
                <div className="text-[11px] font-semibold text-slate-500">Coin Liability</div>
                <div className="text-base font-bold text-[#0F766E] mt-0.5">
                  {formatCompactMoney(ops.activeCoinLiabilityIDR, currency)}
                </div>
                <div className="text-[11px] text-slate-500 mt-0.5">
                  Top-up: {formatCompactMoney(analytics.topUpIDR, currency)}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2 pt-3 border-t border-slate-100">
              {quickShortcuts.map((shortcut) => {
                const Icon = shortcut.icon;
                return (
                  <button
                    key={shortcut.label}
                    type="button"
                    onClick={shortcut.onClick}
                    className="flex items-center gap-2 px-3 py-2 rounded-xl bg-slate-50 hover:bg-slate-100 text-left transition-colors cursor-pointer group"
                  >
                    <Icon className="h-3.5 w-3.5 text-slate-500 group-hover:text-[#0F766E] shrink-0 transition-colors" />
                    <span className="text-xs font-semibold text-slate-800 group-hover:text-slate-950 truncate">
                      {shortcut.label}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="pt-3 border-t border-slate-100 flex items-center justify-between text-xs">
            <span className="text-slate-500 font-medium">
              {analytics.activeProductsCount} active product{analytics.activeProductsCount === 1 ? '' : 's'} · {analytics.agentCount} agent{analytics.agentCount === 1 ? '' : 's'}
            </span>
            <button
              type="button"
              onClick={() => onNavigate('plugin-accounting')}
              className="font-semibold text-[#0F766E] hover:text-[#115E59] inline-flex items-center gap-0.5 cursor-pointer"
            >
              <span>Open P&amp;L</span>
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </section>
      </div>

      {/* ==================== SECTION 3: DAILY BAR CHART + DIVISION & CHANNEL BREAKDOWN ==================== */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Left: Daily Revenue vs Expenses Bar Chart */}
        <section className="lg:col-span-7 bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 flex flex-col justify-between">
          <div>
            <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
              <div>
                <h2 className="text-base font-bold text-slate-950 tracking-tight">
                  Revenue vs Expenses
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  {graphRange === 'year'
                    ? `${now.getFullYear()} monthly booked sales & POS vs expenses`
                    : graphRange === 'month'
                      ? `${currentMonthLabel} daily bars · dashed line marks Today`
                      : `This week daily bars · dashed line marks Today`}
                </p>
              </div>

              <div className="flex items-center gap-3">
                <div className="hidden sm:flex items-center gap-3 text-[11px] font-semibold text-slate-600">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2.5 w-2.5 rounded-xs bg-[#0F766E]" />
                    Revenue
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2.5 w-2.5 rounded-xs bg-rose-600" />
                    Expenses
                  </span>
                </div>

                <div
                  className="inline-flex items-center bg-slate-100 p-0.5 rounded-lg"
                  role="tablist"
                  aria-label="Chart timeframe"
                >
                  {(
                    [
                      { id: 'week', label: 'Week' },
                      { id: 'month', label: 'Month' },
                      { id: 'year', label: 'Year' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      role="tab"
                      aria-selected={graphRange === opt.id}
                      onClick={() => setGraphRange(opt.id)}
                      className={cn(
                        'px-2.5 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap',
                        graphRange === opt.id
                          ? 'bg-white text-slate-950 shadow-2xs'
                          : 'text-slate-600 hover:text-slate-950'
                      )}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="w-full h-[250px]">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={analytics.graphSeries}
                  margin={{ top: 10, right: 8, left: -8, bottom: 0 }}
                  barGap={2}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                  <XAxis
                    dataKey="label"
                    tick={{ fontSize: 11, fill: '#64748B' }}
                    axisLine={false}
                    tickLine={false}
                    minTickGap={10}
                  />
                  <YAxis
                    tick={{ fontSize: 11, fill: '#64748B' }}
                    axisLine={false}
                    tickLine={false}
                    tickFormatter={(v: number) => formatCompactMoney(v, currency)}
                  />
                  {analytics.todayChartLabel && (
                    <ReferenceLine
                      x={analytics.todayChartLabel}
                      stroke="#0F172A"
                      strokeDasharray="3 3"
                      strokeWidth={1.2}
                      label={{
                        value: 'Today',
                        position: 'insideTopRight',
                        fill: '#0F172A',
                        fontSize: 10,
                        fontWeight: 600,
                      }}
                    />
                  )}
                  <Tooltip
                    cursor={{ fill: '#F1F5F9' }}
                    content={({ active, payload, label }) => {
                      if (!active || !payload || payload.length === 0) return null;
                      const row = payload[0].payload as (typeof analytics.graphSeries)[number];
                      return (
                        <div className="bg-slate-950 text-white rounded-xl px-4 py-3 text-xs shadow-lg space-y-1.5 min-w-[200px]">
                          <div className="font-semibold text-slate-300 border-b border-slate-800 pb-1">
                            {label}
                            {row.isFuture ? ' (Scheduled)' : ''} · {row.bookings} bkg ({row.guests} pax)
                          </div>
                          <div className="flex items-center justify-between gap-4">
                            <span className="text-teal-300">Revenue</span>
                            <span className="font-bold">
                              {formatAccountingPrice(row.revenueIDR, currency)}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-4 text-[11px] text-slate-400 pl-2">
                            <span>Booking / POS</span>
                            <span>
                              {formatCompactMoney(row.bookingRevenueIDR, currency)} /{' '}
                              {formatCompactMoney(row.posRevenueIDR, currency)}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-4">
                            <span className="text-rose-300">Expenses</span>
                            <span className="font-bold">
                              {formatAccountingPrice(row.expensesIDR, currency)}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-4 border-t border-slate-800 pt-1">
                            <span className="text-slate-300">Net</span>
                            <span
                              className={cn(
                                'font-bold',
                                row.netIDR >= 0 ? 'text-emerald-400' : 'text-rose-400'
                              )}
                            >
                              {row.netIDR >= 0 ? '+' : ''}
                              {formatAccountingPrice(row.netIDR, currency)}
                            </span>
                          </div>
                        </div>
                      );
                    }}
                  />
                  <Bar
                    dataKey="revenueIDR"
                    name="Revenue"
                    fill="#0F766E"
                    radius={[4, 4, 0, 0]}
                    maxBarSize={22}
                  />
                  <Bar
                    dataKey="expensesIDR"
                    name="Expenses"
                    fill="#E11D48"
                    radius={[4, 4, 0, 0]}
                    maxBarSize={22}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-4 mt-4 border-t border-slate-100">
            <div>
              <div className="text-[11px] font-semibold text-slate-500">Revenue</div>
              <div className="text-sm font-bold text-slate-950 mt-0.5 truncate">
                {formatCompactMoney(analytics.graphTotals.revenueIDR, currency)}
              </div>
            </div>
            <div>
              <div className="text-[11px] font-semibold text-slate-500">Expenses</div>
              <div className="text-sm font-bold text-rose-600 mt-0.5 truncate">
                {formatCompactMoney(analytics.graphTotals.expensesIDR, currency)}
              </div>
            </div>
            <div>
              <div className="text-[11px] font-semibold text-slate-500">Booked Net</div>
              <div
                className={cn(
                  'text-sm font-bold mt-0.5 truncate',
                  analytics.graphTotals.netIDR >= 0 ? 'text-emerald-700' : 'text-rose-600'
                )}
              >
                {analytics.graphTotals.netIDR >= 0 ? '+' : ''}
                {formatCompactMoney(analytics.graphTotals.netIDR, currency)}
              </div>
            </div>
            <div>
              <div className="text-[11px] font-semibold text-slate-500">Margin</div>
              <div
                className={cn(
                  'text-sm font-bold mt-0.5 inline-flex items-center gap-0.5',
                  analytics.graphMarginPct === null
                    ? 'text-slate-400'
                    : analytics.graphMarginPct >= 0
                      ? 'text-emerald-700'
                      : 'text-rose-600'
                )}
              >
                {analytics.graphMarginPct !== null ? (
                  <>
                    {analytics.graphMarginPct >= 0 ? (
                      <ArrowUpRight className="h-3.5 w-3.5 shrink-0" />
                    ) : (
                      <ArrowDownRight className="h-3.5 w-3.5 shrink-0" />
                    )}
                    <span>{analytics.graphMarginPct.toFixed(1)}%</span>
                  </>
                ) : (
                  <span>—</span>
                )}
              </div>
            </div>
          </div>
        </section>

        {/* Right: Revenue by Division + Sales Channels (no nested cards) */}
        <section className="lg:col-span-5 bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 flex flex-col justify-between gap-5">
          {/* Divisions */}
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-bold text-slate-950 tracking-tight">
                  Revenue by Division
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Boat, Watersport, F&amp;B &amp; Tour · {selectedPeriodLabel}
                </p>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('all-tours')}
                className="text-xs font-semibold text-[#0F766E] hover:text-[#115E59] inline-flex items-center gap-0.5 cursor-pointer whitespace-nowrap"
              >
                <span>Catalog</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="space-y-3 pt-1">
              {analytics.divisions.map((div) => (
                <div key={div.key} className="space-y-1">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <div className="min-w-0">
                      <span className="font-semibold text-slate-900">{div.label}</span>
                      <span className="text-slate-400 ml-1.5 text-[11px]">
                        {div.bookings} bkg · {div.guests} pax
                      </span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="font-bold text-slate-950">
                        {formatCompactMoney(div.revenueIDR, currency)}
                      </span>
                      <span className="text-[11px] font-semibold text-slate-500 w-8 text-right">
                        {Math.round(div.sharePct)}%
                      </span>
                    </div>
                  </div>
                  <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
                    <div
                      className={cn('h-full rounded-full transition-all', div.barBg)}
                      style={{ width: `${div.revenueIDR > 0 ? Math.max(3, div.sharePct) : 0}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Sales Channels (clean hairline divider, full clear labels) */}
          <div className="pt-4 border-t border-slate-100 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-slate-950">Sales Channels</h3>
              <button
                type="button"
                onClick={() =>
                  onOpenClassicSummary ? onOpenClassicSummary() : onNavigate('analytics')
                }
                className="text-xs font-semibold text-[#0F766E] hover:text-[#115E59] inline-flex items-center gap-0.5 cursor-pointer whitespace-nowrap"
              >
                <span>Breakdown</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden flex">
              {analytics.channels.map((ch) =>
                ch.sharePct > 0 ? (
                  <div
                    key={ch.channel}
                    title={`${ch.label}: ${ch.sharePct.toFixed(1)}%`}
                    className={cn('h-full transition-all', ch.barBg)}
                    style={{ width: `${Math.max(2, ch.sharePct)}%` }}
                  />
                ) : null
              )}
            </div>

            <div className="grid grid-cols-2 gap-x-4 gap-y-2.5 text-xs">
              {analytics.channels.map((ch) => (
                <button
                  key={ch.channel}
                  type="button"
                  onClick={() =>
                    onNavigate(ch.channel === 'agent' ? 'users-agents' : 'bookings')
                  }
                  className="flex items-center justify-between gap-2 text-left hover:text-[#0F766E] transition-colors cursor-pointer min-w-0"
                >
                  <span className="truncate font-medium text-slate-600">{ch.shortLabel}</span>
                  <span className="font-bold text-slate-950 shrink-0 whitespace-nowrap">
                    {formatCompactMoney(ch.revenueIDR, currency)}
                    <span className="text-[11px] font-medium text-slate-400 ml-1">
                      {Math.round(ch.sharePct)}%
                    </span>
                  </span>
                </button>
              ))}
            </div>
          </div>
        </section>
      </div>

      {/* ==================== SECTION 4: TOP PACKAGES & TOP AGENTS ==================== */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Left: Top Package / Tour */}
        <section className="lg:col-span-6 bg-white border border-slate-200 rounded-2xl p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
            <div>
              <h2 className="text-base font-bold text-slate-950 tracking-tight">
                Top Packages &amp; Tours
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Ranked by booking revenue · {selectedPeriodLabel}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('all-tours')}
              className="text-xs font-semibold text-[#0F766E] hover:text-[#115E59] inline-flex items-center gap-0.5 cursor-pointer whitespace-nowrap"
            >
              <span>All Products</span>
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>

          {analytics.topPackages.length === 0 ? (
            <div className="py-10 text-center">
              <p className="text-sm font-semibold text-slate-700">
                No bookings in {selectedPeriodLabel.toLowerCase()}
              </p>
              {period !== 'all' && (
                <button
                  type="button"
                  onClick={() => setPeriod('all')}
                  className="mt-2 text-xs font-semibold text-[#0F766E] hover:underline cursor-pointer"
                >
                  Switch to All Time
                </button>
              )}
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              <div className="grid grid-cols-12 pb-2 text-[11px] font-semibold text-slate-400">
                <div className="col-span-6">Product</div>
                <div className="col-span-2 text-right">Booking</div>
                <div className="col-span-3 text-right">Revenue</div>
                <div className="col-span-1 text-right">Share</div>
              </div>
              {analytics.topPackages.map((item, idx) => (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => onNavigate('all-tours')}
                  className="w-full grid grid-cols-12 items-center py-3 text-left hover:bg-slate-50 -mx-2 px-2 rounded-lg transition-colors cursor-pointer group"
                >
                  <div className="col-span-6 flex items-center gap-2.5 min-w-0 pr-2">
                    <span className="text-xs font-bold text-slate-400 w-5 shrink-0">
                      #{idx + 1}
                    </span>
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-slate-950 truncate group-hover:text-[#0F766E] transition-colors">
                        {item.title}
                      </div>
                      <div className="text-[11px] text-slate-500 truncate">
                        {item.category} · {item.subtitle}
                      </div>
                    </div>
                  </div>
                  <div className="col-span-2 text-right">
                    <div className="text-sm font-bold text-slate-900">{item.bookings}</div>
                    <div className="text-[11px] text-slate-500">{item.guests} pax</div>
                  </div>
                  <div className="col-span-3 text-right">
                    <div className="text-sm font-bold text-slate-950">
                      {formatCompactMoney(item.revenueIDR, currency)}
                    </div>
                  </div>
                  <div className="col-span-1 text-right text-xs font-semibold text-[#0F766E]">
                    {item.sharePct.toFixed(0)}%
                  </div>
                </button>
              ))}
            </div>
          )}
        </section>

        {/* Right: Top Agents (with unpaid balance visibility) */}
        <section className="lg:col-span-6 bg-white border border-slate-200 rounded-2xl p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
            <div>
              <h2 className="text-base font-bold text-slate-950 tracking-tight">
                Top Agents
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Sales &amp; unpaid balance · {selectedPeriodLabel}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('users-agents')}
              className="text-xs font-semibold text-[#0F766E] hover:text-[#115E59] inline-flex items-center gap-0.5 cursor-pointer whitespace-nowrap"
            >
              <span>Manage Agents</span>
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>

          {analytics.topAgents.length === 0 ? (
            <div className="py-10 text-center">
              <p className="text-sm font-semibold text-slate-700">
                No agent bookings in {selectedPeriodLabel.toLowerCase()}
              </p>
              {period !== 'all' && (
                <button
                  type="button"
                  onClick={() => setPeriod('all')}
                  className="mt-2 text-xs font-semibold text-[#0F766E] hover:underline cursor-pointer"
                >
                  Switch to All Time
                </button>
              )}
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              <div className="grid grid-cols-12 pb-2 text-[11px] font-semibold text-slate-400">
                <div className="col-span-6">Agent</div>
                <div className="col-span-2 text-right">Booking</div>
                <div className="col-span-3 text-right">Revenue</div>
                <div className="col-span-1 text-right">Share</div>
              </div>
              {analytics.topAgents.map((agent, idx) => (
                <button
                  key={agent.key}
                  type="button"
                  onClick={() => onNavigate('users-agents')}
                  className="w-full grid grid-cols-12 items-center py-3 text-left hover:bg-slate-50 -mx-2 px-2 rounded-lg transition-colors cursor-pointer group"
                >
                  <div className="col-span-6 flex items-center gap-2.5 min-w-0 pr-2">
                    <span className="text-xs font-bold text-slate-400 w-5 shrink-0">
                      #{idx + 1}
                    </span>
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-slate-950 truncate group-hover:text-[#0F766E] transition-colors">
                        {agent.name}
                      </div>
                      <div className="text-[11px] truncate">
                        {agent.commissionIDR > 0 ? (
                          <span className="text-slate-500">
                            Comm {formatCompactMoney(agent.commissionIDR, currency)}
                          </span>
                        ) : (
                          <span className="text-slate-500">Partner Agent</span>
                        )}
                        {agent.unpaidIDR > 0 && (
                          <>
                            <span className="text-slate-300"> · </span>
                            <span className="font-semibold text-rose-600">
                              Unpaid {formatCompactMoney(agent.unpaidIDR, currency)}
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="col-span-2 text-right">
                    <div className="text-sm font-bold text-slate-900">{agent.bookings}</div>
                    <div className="text-[11px] text-slate-500">{agent.guests} pax</div>
                  </div>
                  <div className="col-span-3 text-right">
                    <div className="text-sm font-bold text-slate-950">
                      {formatCompactMoney(agent.revenueIDR, currency)}
                    </div>
                  </div>
                  <div className="col-span-1 text-right text-xs font-semibold text-[#0F766E]">
                    {agent.sharePct.toFixed(0)}%
                  </div>
                </button>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* ==================== SECTION 5: RECENT BOOKINGS / TODAY'S DEPARTURES ==================== */}
      <section className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div>
            <h2 className="text-base font-bold text-slate-950 tracking-tight">
              {activityTab === 'recent' ? 'Recent Bookings' : "Today's Departure Queue"}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {activityTab === 'recent'
                ? 'Latest guest reservations across all channels'
                : `${ops.todayArrivals.length} scheduled arrivals for ${todayDisplayDate}`}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <div className="inline-flex items-center bg-slate-100 p-0.5 rounded-lg">
              <button
                type="button"
                onClick={() => setActivityTab('recent')}
                className={cn(
                  'px-2.5 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer',
                  activityTab === 'recent'
                    ? 'bg-white text-slate-950 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-950'
                )}
              >
                Recent
              </button>
              <button
                type="button"
                onClick={() => setActivityTab('today')}
                className={cn(
                  'px-2.5 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer',
                  activityTab === 'today'
                    ? 'bg-white text-slate-950 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-950'
                )}
              >
                Today ({ops.todayArrivals.length})
              </button>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('bookings')}
              className="text-xs font-semibold text-[#0F766E] hover:text-[#115E59] inline-flex items-center gap-0.5 cursor-pointer"
            >
              <span>View All</span>
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {activityTab === 'recent' ? (
          analytics.recentBookings.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-500">
              No active bookings recorded yet.
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {analytics.recentBookings.map(({ booking: b, grossIDR, pax, normalizedSource }) => {
                const summary = getBookingNfcSummary(b, wristbands);
                const isPaid = b.paymentStatus === 'paid';
                return (
                  <div
                    key={b.id}
                    className="py-3 first:pt-1 last:pb-1 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-bold text-slate-950 truncate">
                          {b.customerData?.fullName || 'Guest'}
                        </span>
                        <span className="text-xs font-mono text-slate-400 shrink-0">
                          #{b.id.slice(-6).toUpperCase()}
                        </span>
                      </div>
                      <div className="text-xs text-slate-500 truncate mt-0.5">
                        {b.tourTitle || 'Tour'} · {b.date} · {pax} pax · {normalizedSource}
                      </div>
                    </div>

                    <div className="flex items-center gap-3 shrink-0">
                      <div className="text-right">
                        <div className="text-sm font-bold text-slate-950">
                          {formatCompactMoney(grossIDR, currency)}
                        </div>
                        <div className="text-[11px] font-semibold">
                          <span className={isPaid ? 'text-emerald-700' : 'text-rose-600'}>
                            {isPaid ? 'Paid' : 'Unpaid'}
                          </span>
                          <span className="text-slate-300"> · </span>
                          <span
                            className={
                              summary.state === 'complete' ? 'text-slate-500' : 'text-amber-700'
                            }
                          >
                            {summary.written}/{summary.required} bands
                          </span>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => onNavigate('bookings', { bookingId: b.id })}
                        className="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-xs font-semibold text-slate-800 cursor-pointer transition-colors"
                      >
                        Details
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )
        ) : ops.todayArrivals.length === 0 ? (
          <div className="py-8 text-center">
            <p className="text-sm font-semibold text-slate-700">No departures scheduled today</p>
            <p className="text-xs text-slate-500 mt-1">
              {analytics.tomorrowBookings} booking{analytics.tomorrowBookings === 1 ? '' : 's'}{' '}
              scheduled for tomorrow.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {ops.todayArrivals.slice(0, 6).map((item) => (
              <div
                key={item.booking.id}
                className="py-3 first:pt-1 last:pb-1 flex items-center justify-between gap-3"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-bold text-slate-950 truncate">
                      {item.booking.customerData?.fullName || 'Guest'}
                    </span>
                    <span className="text-xs font-mono text-slate-400 shrink-0">
                      #{item.booking.id.slice(-6).toUpperCase()}
                    </span>
                  </div>
                  <div className="text-xs text-slate-500 truncate mt-0.5">
                    {item.booking.tourTitle || 'Tour'} · {item.pax}{' '}
                    {item.pax === 1 ? 'guest' : 'guests'}
                  </div>
                </div>

                <div className="flex items-center gap-3 shrink-0">
                  <span
                    className={cn(
                      'text-xs font-semibold',
                      item.needsBand ? 'text-rose-600' : 'text-emerald-700'
                    )}
                  >
                    {item.needsBand
                      ? `Unwritten (${item.written}/${item.required})`
                      : `Ready (${item.written}/${item.required})`}
                  </span>
                  <button
                    type="button"
                    onClick={() => onNavigate('bookings', { bookingId: item.booking.id })}
                    className={cn(
                      'px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors',
                      item.needsBand
                        ? 'bg-slate-950 hover:bg-slate-800 text-white'
                        : 'bg-slate-100 hover:bg-slate-200 text-slate-800'
                    )}
                  >
                    {item.needsBand ? '+ Write Band' : 'Details'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Period Details Slide-Over Drawer */}
      {detailPeriod && (() => {
        const drawerCard = analytics.summaryCards.find((c) => c.id === detailPeriod);
        if (!drawerCard) return null;
        const deferredIDR = Math.max(0, drawerCard.totalBookingValueIDR - drawerCard.redeemedValueIDR);
        return (
          <div
            className="fixed inset-0 z-50 bg-slate-950/40 backdrop-blur-[2px] flex justify-end"
            onClick={() => setDetailPeriod(null)}
          >
            <div
              className="bg-white w-full max-w-2xl h-full flex flex-col shadow-xl border-l border-slate-200 tabular-nums"
              onClick={(e) => e.stopPropagation()}
            >
              {/* Drawer Header */}
              <div className="px-6 py-4 border-b border-slate-200 flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[11px] font-semibold text-[#0F766E]">
                    Period Financial Breakdown
                  </div>
                  <h3 className="text-lg font-bold text-slate-950 tracking-tight mt-0.5">
                    {drawerCard.label} · {drawerCard.subtitle}
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setDetailPeriod(null)}
                  aria-label="Close period details"
                  className="h-9 w-9 rounded-lg border border-slate-200 hover:bg-slate-50 flex items-center justify-center text-slate-500 hover:text-slate-950 cursor-pointer shrink-0"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {/* Period Quick Switcher */}
              <div className="px-6 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center gap-1.5">
                {analytics.summaryCards.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => {
                      setDetailPeriod(c.id);
                      setPeriod(c.id);
                    }}
                    className={cn(
                      'px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap',
                      c.id === detailPeriod
                        ? 'bg-[#0F766E] text-white'
                        : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-100'
                    )}
                  >
                    {c.label}
                  </button>
                ))}
              </div>

              {/* Drawer Body */}
              <div className="flex-1 overflow-y-auto p-6 space-y-5">
                <div className="grid grid-cols-2 gap-3">
                  <div className="rounded-xl border border-slate-200 p-4">
                    <div className="text-[11px] font-semibold text-slate-500">Booked Sales + POS</div>
                    <div className="text-lg font-bold text-slate-950 mt-1">
                      {formatAccountingPrice(drawerCard.revenueIDR, currency)}
                    </div>
                    <div className="text-[11px] text-slate-500 mt-1">
                      Booking {formatAccountingPrice(drawerCard.bookingRevenueIDR, currency)} · POS{' '}
                      {formatAccountingPrice(drawerCard.posRevenueIDR, currency)}
                    </div>
                  </div>
                  <div className="rounded-xl border border-slate-200 p-4">
                    <div className="text-[11px] font-semibold text-slate-500">Cash Collected</div>
                    <div className="text-lg font-bold text-emerald-700 mt-1">
                      {formatAccountingPrice(drawerCard.paidIDR, currency)}
                    </div>
                    <div className="text-[11px] text-slate-500 mt-1">
                      {drawerCard.paidCount} paid · Unpaid {formatAccountingPrice(drawerCard.unpaidIDR, currency)} ({drawerCard.unpaidCount})
                    </div>
                  </div>
                  <div className="rounded-xl border border-slate-200 p-4">
                    <div className="text-[11px] font-semibold text-slate-500">Earned vs Pending</div>
                    <div className="text-lg font-bold text-[#0F766E] mt-1">
                      {formatAccountingPrice(drawerCard.redeemedValueIDR, currency)}
                    </div>
                    <div className="text-[11px] text-slate-500 mt-1">
                      Pending unredeemed: {formatAccountingPrice(deferredIDR, currency)}
                    </div>
                  </div>
                  <div className="rounded-xl border border-slate-200 p-4">
                    <div className="text-[11px] font-semibold text-slate-500">Real Net Cash</div>
                    <div
                      className={cn(
                        'text-lg font-bold mt-1',
                        drawerCard.realNetCashIDR >= 0 ? 'text-emerald-700' : 'text-rose-600'
                      )}
                    >
                      {drawerCard.realNetCashIDR >= 0 ? '+' : ''}
                      {formatAccountingPrice(drawerCard.realNetCashIDR, currency)}
                    </div>
                    <div className="text-[11px] text-slate-500 mt-1">
                      Exp {formatCompactMoney(drawerCard.expensesIDR, currency)} · Comm{' '}
                      {formatCompactMoney(drawerCard.commissionIDR, currency)}
                    </div>
                  </div>
                </div>

                {/* Bookings List */}
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-sm font-bold text-slate-950">
                      Bookings in {drawerCard.label} ({drawerCard.items.length})
                    </h4>
                    <span className="text-xs font-medium text-slate-500">
                      {drawerCard.guestsCount} guest{drawerCard.guestsCount === 1 ? '' : 's'}
                    </span>
                  </div>

                  {drawerCard.items.length === 0 ? (
                    <div className="rounded-xl border border-slate-200 bg-slate-50 py-10 px-4 text-center">
                      <p className="text-sm font-semibold text-slate-700">
                        No bookings scheduled in {drawerCard.label.toLowerCase()}
                      </p>
                      <p className="text-xs text-slate-500 mt-1">
                        Switch periods above or open the full booking list.
                      </p>
                    </div>
                  ) : (
                    <div className="rounded-xl border border-slate-200 divide-y divide-slate-100 overflow-hidden">
                      {drawerCard.items.map((it) => {
                        const b = it.booking;
                        const summary = getBookingNfcSummary(b, wristbands);
                        const payStatus = b.paymentStatus || 'pending';
                        const isPaid = payStatus === 'paid';
                        const isInvoiced = payStatus === 'invoiced';
                        return (
                          <div
                            key={b.id}
                            className="p-3.5 hover:bg-slate-50 flex flex-wrap items-center justify-between gap-3 transition-colors"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2">
                                <span className="text-sm font-bold text-slate-950 truncate">
                                  {b.customerData?.fullName || 'Guest'}
                                </span>
                                <span className="text-xs font-mono text-slate-400 shrink-0">
                                  #{b.id.slice(-6).toUpperCase()}
                                </span>
                              </div>
                              <div className="text-xs text-slate-500 truncate mt-0.5">
                                {b.tourTitle || 'Tour Package'} · {it.serviceYmd} · {it.pax} pax · {it.normalizedSource}
                              </div>
                              <div className="text-[11px] font-semibold mt-1">
                                <span
                                  className={
                                    isPaid
                                      ? 'text-emerald-700'
                                      : isInvoiced
                                        ? 'text-sky-700'
                                        : 'text-rose-600'
                                  }
                                >
                                  {isPaid
                                    ? 'Paid'
                                    : isInvoiced
                                      ? 'Invoiced'
                                      : payStatus === 'partially_paid'
                                        ? 'Partial'
                                        : 'Unpaid'}
                                </span>
                                <span className="text-slate-300"> · </span>
                                <span className="text-slate-500">
                                  {summary.written}/{summary.required} bands
                                </span>
                                {it.redeemedIDR > 0 && (
                                  <>
                                    <span className="text-slate-300"> · </span>
                                    <span className="text-[#0F766E]">
                                      Redeemed {formatCompactMoney(it.redeemedIDR, currency)}
                                    </span>
                                  </>
                                )}
                              </div>
                            </div>
                            <div className="flex items-center gap-3 shrink-0">
                              <div className="text-right">
                                <div className="text-sm font-bold text-slate-950">
                                  {formatAccountingPrice(it.grossIDR, currency)}
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() => {
                                  setDetailPeriod(null);
                                  onNavigate('bookings', { bookingId: b.id });
                                }}
                                className="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-[#0F766E] text-slate-800 hover:text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
                              >
                                View
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              {/* Drawer Footer */}
              <div className="px-6 py-4 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setDetailPeriod(null);
                      onNavigate('bookings');
                    }}
                    className="px-3.5 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-800 cursor-pointer whitespace-nowrap"
                  >
                    All Bookings
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setDetailPeriod(null);
                      onNavigate('invoices');
                    }}
                    className="px-3.5 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-800 cursor-pointer whitespace-nowrap"
                  >
                    Invoices
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setDetailPeriod(null);
                    onNavigate('acc-reports');
                  }}
                  className="px-4 py-2 rounded-lg bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <FileSpreadsheet className="h-3.5 w-3.5" />
                  <span>Open Accounting Reports</span>
                </button>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
};

export default SuperadminBusinessDashboard;
