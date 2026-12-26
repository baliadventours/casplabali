import React, { useEffect, useMemo, useState } from 'react';
import {
  Area,
  AreaChart,
  CartesianGrid,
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
  Calendar,
  CalendarCheck,
  ChevronRight,
  CreditCard,
  FileSpreadsheet,
  Globe,
  Package,
  Radio,
  RotateCcw,
  ScanLine,
  ShieldCheck,
  Sparkles,
  Store,
  TrendingUp,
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
  AccountingCurrency,
  formatAccountingPrice,
} from './Accounting/accountingTypes';
import { classifyBookingChannel, CustomerChannelType } from './CustomerDatabaseView';

export type ExecutivePeriod = 'today' | 'yesterday' | 'week' | 'month';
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
  loaded: boolean;
}

interface EnrichedExecutiveBooking {
  booking: Booking;
  serviceYmd: string;
  createdYmd: string;
  grossIDR: number;
  redeemedIDR: number;
  commissionTotal: number;
  pax: number;
  bandsTotal: number;
  bandsRedeemed: number;
  channel: CustomerChannelType;
  normalizedSource: string;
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
  netProfitIDR: number;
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
  { label: string; color: string; barBg: string; icon: React.ComponentType<{ className?: string }> }
> = {
  website: {
    label: 'Direct Website',
    color: 'text-[#0F766E]',
    barBg: 'bg-[#0F766E]',
    icon: Globe,
  },
  ota: {
    label: 'OTA Partners',
    color: 'text-sky-700',
    barBg: 'bg-sky-600',
    icon: Store,
  },
  agent: {
    label: 'Travel Agents',
    color: 'text-indigo-700',
    barBg: 'bg-indigo-600',
    icon: Briefcase,
  },
  walkin: {
    label: 'Walk-In & Offline',
    color: 'text-amber-700',
    barBg: 'bg-amber-500',
    icon: Users,
  },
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
  const [advScope, setAdvScope] = useState<'selected' | 'all'>('selected');
  const [graphRange, setGraphRange] = useState<GraphRange>('month');
  const [topListScope, setTopListScope] = useState<'selected' | 'all'>('selected');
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

  // Bounded one-time Firestore reads for POS transactions & global Expenses (quota-efficient)
  const [ledgerFeed, setLedgerFeed] = useState<FinancialLedgerFeed>({
    dailyPosMap: {},
    dailyExpensesMap: {},
    dailyTopUpMap: {},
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
        ] = await Promise.all([
          getDocs(query(collection(db, 'pos_orders'), limit(400))).catch(() => null),
          getDocs(query(collection(db, 'nfc_transactions'), limit(400))).catch(() => null),
          getDocs(query(collection(db, 'accounting_bills'), limit(400))).catch(() => null),
          getDocs(query(collection(db, 'accounting_transactions'), limit(400))).catch(() => null),
          getDocs(query(collection(db, 'accounting_journals'), limit(300))).catch(() => null),
          getDocs(query(collection(db, 'erp_journals'), limit(300))).catch(() => null),
        ]);

        const dailyPosMap: Record<string, number> = {};
        const dailyExpensesMap: Record<string, number> = {};
        const dailyTopUpMap: Record<string, number> = {};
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

        if (!cancelled) {
          setLedgerFeed({
            dailyPosMap,
            dailyExpensesMap,
            dailyTopUpMap,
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

      return {
        booking: b,
        serviceYmd,
        createdYmd,
        grossIDR,
        redeemedIDR,
        commissionTotal,
        pax,
        bandsTotal: slots.length,
        bandsRedeemed,
        channel,
        normalizedSource,
      };
    });

    const isInPeriod = (ymd: string, target: ExecutivePeriod): boolean => {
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

    // Build all 4 Business Summary Cards: Today | Yesterday | This Week | This Month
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
      const posFromFeed = sumDayMap(ledgerFeed.dailyPosMap, id);
      const posRevenueIDR =
        id === 'today' ? Math.max(posFromFeed, todayPosIDR + todayAddOnIDR) : posFromFeed;
      const expensesIDR = sumDayMap(ledgerFeed.dailyExpensesMap, id);
      const revenueIDR = totalBookingValueIDR + posRevenueIDR;

      let paidIDR = 0;
      let unpaidIDR = 0;
      let paidCount = 0;
      let unpaidCount = 0;
      for (const it of items) {
        if (it.booking.paymentStatus === 'paid') {
          paidIDR += it.grossIDR;
          paidCount += 1;
        } else if (it.booking.paymentStatus === 'partially_paid') {
          const paidPart = Math.min(it.grossIDR, Math.max(0, Number(it.booking.paidAmount || 0)));
          paidIDR += paidPart;
          unpaidIDR += Math.max(0, it.grossIDR - paidPart);
          unpaidCount += 1;
        } else {
          unpaidIDR += it.grossIDR;
          unpaidCount += 1;
        }
      }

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
        netProfitIDR: revenueIDR - expensesIDR,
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
        "Today's Summary",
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
      buildSummaryCard('week', 'This Week', weekShortRange),
      buildSummaryCard(
        'month',
        'This Month',
        now.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
      ),
    ];

    // Revenue vs Expenses Graph Data (Week | Month | Year)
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
    }> = [];

    if (graphRange === 'year') {
      for (let m = 0; m < 12; m++) {
        const d = new Date(now.getFullYear(), m, 1);
        const ym = `${currentYearPrefix}-${String(m + 1).padStart(2, '0')}`;
        const label = d.toLocaleDateString('en-US', { month: 'short' });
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
        });
      }
    } else if (graphRange === 'month') {
      const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
      for (let dayNum = 1; dayNum <= daysInMonth; dayNum++) {
        const ymd = `${thisMonthPrefix}-${String(dayNum).padStart(2, '0')}`;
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
          label: String(dayNum),
          revenueIDR: totalRev,
          bookingRevenueIDR: bookingRev,
          posRevenueIDR: posRev,
          expensesIDR: expVal,
          netIDR: totalRev - expVal,
          bookings: bookingsCnt,
          guests,
        });
      }
    } else {
      // 'week' -> 7 days (Mon–Sun of current week)
      const startDate = new Date(weekStartYmd + 'T00:00:00');
      for (let i = 0; i < 7; i++) {
        const d = new Date(startDate);
        d.setDate(startDate.getDate() + i);
        const ymd = toLocalYmd(d);
        const label = d.toLocaleDateString('en-US', { weekday: 'short', day: 'numeric' });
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

    // Subset driving Top Package/Tour and Top Agents lists
    const listItems =
      topListScope === 'all'
        ? enriched
        : enriched.filter((it) => isInPeriod(it.serviceYmd, period));

    // Top Package / Tour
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

    for (const item of listItems) {
      const b = item.booking;
      const bookedItems = Array.isArray(b.bookedItems) ? b.bookedItems : [];
      if (bookedItems.length > 0) {
        const seenInBooking = new Set<string>();
        for (const li of bookedItems) {
          const title = (li.title || b.tourTitle || 'Tour Package').trim();
          const pKey = title.toLowerCase();
          const cur = productMap.get(pKey) || {
            key: pKey,
            title,
            subtitle: li.packageName || li.subtitle || b.packageName || 'Standard Package',
            category: li.category
              ? li.category.charAt(0).toUpperCase() + li.category.slice(1)
              : 'Package',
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
        const cur = productMap.get(pKey) || {
          key: pKey,
          title,
          subtitle: b.packageName || 'Standard Package',
          category: 'Tour Package',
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

    // Top Agents (actual agent partners only — excludes Walk-In & direct website)
    const agentMap = new Map<
      string,
      {
        key: string;
        name: string;
        bookings: number;
        guests: number;
        revenueIDR: number;
        commissionIDR: number;
      }
    >();

    for (const item of listItems) {
      const b = item.booking;
      if (b.isWalkIn) continue;
      const rawAgentName =
        (b.agentName || '').trim() ||
        (b.agentId ? userNameById.get(b.agentId) || '' : '') ||
        (item.channel === 'agent' || item.channel === 'ota'
          ? (b.bookingSource || '').trim()
          : '');
      if (!rawAgentName) continue;
      const lower = rawAgentName.toLowerCase();
      if (lower === 'walk-in' || lower === 'walk in' || lower === 'direct' || lower === 'website') {
        continue;
      }
      const cur = agentMap.get(lower) || {
        key: lower,
        name: rawAgentName,
        bookings: 0,
        guests: 0,
        revenueIDR: 0,
        commissionIDR: 0,
      };
      cur.bookings += 1;
      cur.guests += item.pax;
      cur.revenueIDR += item.grossIDR;
      cur.commissionIDR += item.commissionTotal;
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
    const publishedToursCount = tours.filter((t) => t.status === 'published').length;

    // Advanced Business Summary metrics (scoped to Selected Period or All Time)
    const advItems =
      advScope === 'all'
        ? enriched
        : enriched.filter((it) => isInPeriod(it.serviceYmd, period));
    const sumAllDays = (map: Record<string, number>) =>
      Object.values(map).reduce((acc, v) => acc + v, 0);

    const advBookingsCount = advItems.length;
    const advGuestsCount = advItems.reduce((s, it) => s + it.pax, 0);
    const advBookingRevenueIDR = advItems.reduce((s, it) => s + it.grossIDR, 0);
    const advRedeemedValueIDR = advItems.reduce((s, it) => s + it.redeemedIDR, 0);
    const advDeferredValueIDR = Math.max(0, advBookingRevenueIDR - advRedeemedValueIDR);
    const advBandsTotal = advItems.reduce((s, it) => s + it.bandsTotal, 0);
    const advBandsRedeemed = advItems.reduce((s, it) => s + it.bandsRedeemed, 0);
    const advRedeemedPct =
      advBookingRevenueIDR > 0
        ? Math.round((advRedeemedValueIDR / advBookingRevenueIDR) * 100)
        : 0;

    let advPaidIDR = 0;
    let advUnpaidIDR = 0;
    let advPaidCount = 0;
    let advUnpaidCount = 0;
    let advCommissionTotalIDR = 0;
    let advAgentBookingsCount = 0;

    const advChannelTotals: Record<
      CustomerChannelType,
      { bookings: number; guests: number; revenueIDR: number; redeemedIDR: number }
    > = {
      website: { bookings: 0, guests: 0, revenueIDR: 0, redeemedIDR: 0 },
      ota: { bookings: 0, guests: 0, revenueIDR: 0, redeemedIDR: 0 },
      agent: { bookings: 0, guests: 0, revenueIDR: 0, redeemedIDR: 0 },
      walkin: { bookings: 0, guests: 0, revenueIDR: 0, redeemedIDR: 0 },
    };

    for (const it of advItems) {
      const ch = advChannelTotals[it.channel];
      ch.bookings += 1;
      ch.guests += it.pax;
      ch.revenueIDR += it.grossIDR;
      ch.redeemedIDR += it.redeemedIDR;

      if (it.channel === 'agent' || it.commissionTotal > 0) {
        advAgentBookingsCount += 1;
      }
      advCommissionTotalIDR += it.commissionTotal;

      if (it.booking.paymentStatus === 'paid') {
        advPaidIDR += it.grossIDR;
        advPaidCount += 1;
      } else if (it.booking.paymentStatus === 'partially_paid') {
        const part = Math.min(it.grossIDR, Math.max(0, Number(it.booking.paidAmount || 0)));
        advPaidIDR += part;
        advUnpaidIDR += Math.max(0, it.grossIDR - part);
        advUnpaidCount += 1;
      } else {
        advUnpaidIDR += it.grossIDR;
        advUnpaidCount += 1;
      }
    }

    const advPosRevenueIDR =
      advScope === 'all'
        ? Math.max(sumAllDays(ledgerFeed.dailyPosMap), todayPosIDR + todayAddOnIDR)
        : period === 'today'
          ? Math.max(sumDayMap(ledgerFeed.dailyPosMap, 'today'), todayPosIDR + todayAddOnIDR)
          : sumDayMap(ledgerFeed.dailyPosMap, period);

    const advTopUpIDR =
      advScope === 'all'
        ? Math.max(sumAllDays(ledgerFeed.dailyTopUpMap), todayTopUpIDR)
        : period === 'today'
          ? Math.max(sumDayMap(ledgerFeed.dailyTopUpMap, 'today'), todayTopUpIDR)
          : sumDayMap(ledgerFeed.dailyTopUpMap, period);

    const advExpensesIDR =
      advScope === 'all'
        ? sumAllDays(ledgerFeed.dailyExpensesMap)
        : sumDayMap(ledgerFeed.dailyExpensesMap, period);

    const advTotalRevenueIDR = advBookingRevenueIDR + advPosRevenueIDR;
    const advNetProfitIDR = advTotalRevenueIDR - advExpensesIDR;
    const advMarginPct =
      advTotalRevenueIDR > 0 ? (advNetProfitIDR / advTotalRevenueIDR) * 100 : null;
    const advAovIDR = advBookingsCount > 0 ? advBookingRevenueIDR / advBookingsCount : 0;
    const advCollectionPct =
      advBookingRevenueIDR > 0 ? Math.round((advPaidIDR / advBookingRevenueIDR) * 100) : 0;

    const advChannels = (['website', 'ota', 'agent', 'walkin'] as CustomerChannelType[]).map(
      (channel) => {
        const row = advChannelTotals[channel];
        const sharePct =
          advBookingRevenueIDR > 0 ? (row.revenueIDR / advBookingRevenueIDR) * 100 : 0;
        return {
          channel,
          ...CHANNEL_META[channel],
          ...row,
          sharePct,
        };
      }
    );

    const todayCard = summaryCards.find((c) => c.id === 'today');
    const yesterdayCard = summaryCards.find((c) => c.id === 'yesterday');
    const todayDeltaPct =
      yesterdayCard && yesterdayCard.revenueIDR > 0
        ? Math.round(
            (((todayCard?.revenueIDR || 0) - yesterdayCard.revenueIDR) /
              yesterdayCard.revenueIDR) *
              100
          )
        : (todayCard?.revenueIDR || 0) > 0
          ? 100
          : 0;

    const advSummary = {
      bookingsCount: advBookingsCount,
      guestsCount: advGuestsCount,
      totalRevenueIDR: advTotalRevenueIDR,
      bookingRevenueIDR: advBookingRevenueIDR,
      posRevenueIDR: advPosRevenueIDR,
      topUpIDR: advTopUpIDR,
      expensesIDR: advExpensesIDR,
      netProfitIDR: advNetProfitIDR,
      marginPct: advMarginPct,
      aovIDR: advAovIDR,
      redeemedValueIDR: advRedeemedValueIDR,
      deferredValueIDR: advDeferredValueIDR,
      redeemedPct: advRedeemedPct,
      bandsTotal: advBandsTotal,
      bandsRedeemed: advBandsRedeemed,
      paidIDR: advPaidIDR,
      unpaidIDR: advUnpaidIDR,
      paidCount: advPaidCount,
      unpaidCount: advUnpaidCount,
      collectionPct: advCollectionPct,
      commissionTotalIDR: advCommissionTotalIDR,
      agentBookingsCount: advAgentBookingsCount,
      todayDeltaPct,
      channels: advChannels,
    };

    return {
      summaryCards,
      advSummary,
      graphSeries,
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
      publishedToursCount,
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
    advScope,
    graphRange,
    topListScope,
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
          : currentMonthLabel;

  const listScopeLabel = topListScope === 'all' ? 'All Time' : selectedPeriodLabel;

  const attentionAlerts = useMemo(() => {
    const items: Array<{ label: string; action: string; onClick: () => void }> = [];
    if (pendingDeleteRequests.length > 0) {
      items.push({
        label: `${pendingDeleteRequests.length} delete approval${pendingDeleteRequests.length > 1 ? 's' : ''} awaiting boss review`,
        action: 'Review',
        onClick: () => onNavigate('system-logs'),
      });
    }
    if (ops.todayNeedBandCount > 0) {
      items.push({
        label: `${ops.todayNeedBandCount} wristband${ops.todayNeedBandCount > 1 ? 's' : ''} still unwritten for today's arrivals`,
        action: 'Write Bands',
        onClick: () => onNavigate('nfc-write'),
      });
    }
    if (analytics.unpaidBookingsCount > 0) {
      items.push({
        label: `${analytics.unpaidBookingsCount} unpaid booking${analytics.unpaidBookingsCount > 1 ? 's' : ''} (${formatCompactMoney(analytics.unpaidRevenueIDR, currency)} outstanding)`,
        action: 'View Unpaid',
        onClick: () => onNavigate('bookings'),
      });
    }
    if (lowStockItems.length > 0) {
      items.push({
        label: `${lowStockItems.length} catalog item${lowStockItems.length > 1 ? 's' : ''} low on stock`,
        action: 'Check Stock',
        onClick: () => onNavigate('all-tours'),
      });
    }
    return items;
  }, [
    pendingDeleteRequests.length,
    ops.todayNeedBandCount,
    analytics.unpaidBookingsCount,
    analytics.unpaidRevenueIDR,
    lowStockItems.length,
    currency,
    onNavigate,
  ]);

  const quickShortcuts = [
    { label: 'Bookings', icon: CalendarCheck, onClick: () => onNavigate('bookings') },
    { label: 'Accounting', icon: FileSpreadsheet, onClick: () => onNavigate('plugin-accounting') },
    { label: 'Band Reader', icon: ScanLine, onClick: () => onNavigate('nfc-station') },
    { label: 'Write Band', icon: Sparkles, onClick: () => onNavigate('nfc-write') },
    { label: 'Tours & Products', icon: Package, onClick: () => onNavigate('all-tours') },
    { label: 'Agent Payouts', icon: Wallet, onClick: () => onNavigate('payouts') },
    { label: 'Team & Roles', icon: ShieldCheck, onClick: () => onNavigate('access-roles') },
    { label: 'Collect & Return', icon: RotateCcw, onClick: onOpenCheckoutPicker },
  ];

  return (
    <div className="max-w-7xl mx-auto space-y-5 tabular-nums">
      {/* Executive Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-500">
            <span>Boss Executive Summary</span>
            <span>·</span>
            <span>{todayDisplayDate}</span>
            <span>·</span>
            <span>{currentMonthLabel}</span>
          </div>
          <h1 className="text-2xl sm:text-[26px] font-bold tracking-tight text-slate-950 mt-0.5">
            Business Overview
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() =>
              onOpenClassicSummary ? onOpenClassicSummary() : onNavigate('analytics')
            }
            className="px-3.5 py-2 rounded-xl bg-white border border-slate-200 hover:border-slate-300 text-xs font-semibold text-slate-700 hover:text-slate-950 inline-flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap"
          >
            <BarChart3 className="h-3.5 w-3.5 text-[#0F766E]" />
            <span>System Analytics</span>
          </button>

          <button
            type="button"
            onClick={() => onNavigate('plugin-accounting')}
            className="px-3.5 py-2 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap"
          >
            <FileSpreadsheet className="h-3.5 w-3.5" />
            <span>Accounting Ledger</span>
          </button>
        </div>
      </div>

      {/* Conditional Warning / Action Strip */}
      {attentionAlerts.length > 0 && (
        <div className="bg-red-50 border border-red-200 rounded-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <AlertTriangle className="h-4 w-4 text-red-600 shrink-0" />
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-semibold text-red-700">
              {attentionAlerts.map((alert, idx) => (
                <React.Fragment key={alert.label}>
                  {idx > 0 && <span className="text-red-300">·</span>}
                  <button
                    type="button"
                    onClick={alert.onClick}
                    className="inline-flex items-center gap-1 hover:underline cursor-pointer text-left"
                  >
                    <span>{alert.label}</span>
                    <ChevronRight className="h-3.5 w-3.5 shrink-0" />
                  </button>
                </React.Fragment>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ==================== SECTION 1: BUSINESS SUMMARY CARDS (TODAY | YESTERDAY | THIS WEEK | THIS MONTH) ==================== */}
      <section className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold text-slate-950 tracking-tight">
              Business Summary
            </h2>
            <p className="text-xs text-slate-500">
              Click any period card to filter Top Package/Tour and Top Agents below.
            </p>
          </div>
          <span className="text-xs font-medium text-slate-500">
            Selected: <span className="font-bold text-[#0F766E]">{selectedPeriodLabel}</span>
          </span>
        </div>

        <div className="grid grid-cols-2 xl:grid-cols-4 gap-2.5 sm:gap-4">
          {analytics.summaryCards.map((card) => {
            const isSelected = period === card.id;
            const redeemedPct =
              card.totalBookingValueIDR > 0
                ? Math.round((card.redeemedValueIDR / card.totalBookingValueIDR) * 100)
                : 0;
            const selectCardPeriod = () => {
              setPeriod(card.id);
              setTopListScope('selected');
            };
            const shortLabel =
              card.id === 'today' ? 'Today' : card.label;
            return (
              <div
                key={card.id}
                role="button"
                tabIndex={0}
                onClick={selectCardPeriod}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    selectCardPeriod();
                  }
                }}
                className={cn(
                  'text-left bg-white rounded-2xl p-3.5 sm:p-5 flex flex-col justify-between transition-all cursor-pointer border focus-visible:outline-2 focus-visible:outline-[#0F766E] min-w-0',
                  isSelected
                    ? 'border-[#0F766E] ring-1 ring-[#0F766E]/20 shadow-xs'
                    : 'border-slate-200 hover:border-slate-300'
                )}
              >
                <div className="w-full space-y-2.5 sm:space-y-3.5 min-w-0">
                  {/* Card Header */}
                  <div className="flex items-start justify-between gap-1.5">
                    <div className="min-w-0">
                      <div className="text-xs sm:text-sm font-bold text-slate-950 truncate">
                        <span className="sm:hidden">{shortLabel}</span>
                        <span className="hidden sm:inline">{card.label}</span>
                      </div>
                      <div className="text-[10px] sm:text-[11px] font-medium text-slate-500 mt-0.5 truncate">
                        <span>{card.subtitle}</span>
                        {isSelected && (
                          <>
                            <span className="mx-1 text-slate-300 hidden sm:inline">·</span>
                            <span className="font-bold text-[#0F766E] hidden sm:inline">Active</span>
                          </>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        selectCardPeriod();
                        setDetailPeriod(card.id);
                      }}
                      aria-label={`Open ${card.label} details`}
                      className="px-2 py-1 sm:px-2.5 rounded-lg bg-slate-100 hover:bg-[#0F766E] text-slate-700 hover:text-white text-[10px] sm:text-[11px] font-semibold inline-flex items-center gap-0.5 transition-colors cursor-pointer shrink-0 whitespace-nowrap"
                    >
                      <span className="hidden sm:inline">Details</span>
                      <ChevronRight className="h-3 w-3" />
                    </button>
                  </div>

                  {/* Primary Revenue Hero inside card */}
                  <div className="pt-2 border-t border-slate-100 min-w-0">
                    <div className="text-[10px] sm:text-[11px] font-semibold text-slate-500 truncate">
                      Revenue
                      <span className="hidden sm:inline"> (Booking + POS)</span>
                    </div>
                    <div className="text-base sm:text-xl font-bold text-slate-950 tracking-tight mt-0.5 truncate">
                      {formatCompactMoney(card.revenueIDR, currency)}
                    </div>
                    <div className="text-[10px] sm:text-[11px] text-slate-500 mt-0.5 truncate">
                      Bkg {formatCompactMoney(card.bookingRevenueIDR, currency)}
                      {' · '}POS {formatCompactMoney(card.posRevenueIDR, currency)}
                    </div>
                  </div>

                  {/* Compact Metric Rows */}
                  <div className="space-y-1.5 sm:space-y-2 pt-2 border-t border-slate-100 text-[11px] sm:text-xs">
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="text-slate-500 font-medium truncate">Booking</span>
                      <span className="font-bold text-slate-950 whitespace-nowrap shrink-0">
                        {card.bookingsCount} / {card.guestsCount}
                        <span className="hidden sm:inline"> pax</span>
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-1.5">
                      <span className="text-slate-500 font-medium truncate">Redeemed</span>
                      <span className="font-bold text-slate-950 whitespace-nowrap shrink-0">
                        <span className="text-emerald-700">
                          {formatCompactMoney(card.redeemedValueIDR, currency)}
                        </span>
                        <span className="text-slate-400 font-medium hidden sm:inline"> / </span>
                        <span className="hidden sm:inline">
                          {formatCompactMoney(card.totalBookingValueIDR, currency)}
                        </span>
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-1.5">
                      <span className="text-slate-500 font-medium truncate">Expenses</span>
                      <span className="font-bold text-rose-600 whitespace-nowrap shrink-0">
                        {formatCompactMoney(card.expensesIDR, currency)}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Card Footer: Net Profit & Redeemed % */}
                <div className="w-full mt-2.5 sm:mt-3.5 pt-2 sm:pt-2.5 border-t border-slate-100 flex items-center justify-between gap-1.5 text-[11px] sm:text-xs">
                  <span className="text-slate-500 font-medium truncate">
                    Net ({redeemedPct}%)
                  </span>
                  <span
                    className={cn(
                      'font-bold whitespace-nowrap shrink-0',
                      card.netProfitIDR >= 0 ? 'text-emerald-700' : 'text-rose-600'
                    )}
                  >
                    {card.netProfitIDR >= 0 ? '+' : ''}
                    {formatCompactMoney(card.netProfitIDR, currency)}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* ==================== SECTION 1B: ADVANCED BUSINESS SUMMARY ==================== */}
      <section className="space-y-3 sm:space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold text-slate-950 tracking-tight">
              Advanced Business Summary
            </h2>
            <p className="text-xs text-slate-500">
              Revenue realization, collections, channel mix &amp; cashflow ·{' '}
              <span className="font-semibold text-slate-700">
                {advScope === 'all' ? 'All Time' : selectedPeriodLabel}
              </span>
            </p>
          </div>
          <div className="inline-flex items-center bg-slate-100 p-0.5 rounded-xl">
            <button
              type="button"
              onClick={() => setAdvScope('selected')}
              className={cn(
                'px-2.5 sm:px-3 py-1 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap',
                advScope === 'selected'
                  ? 'bg-white text-slate-950 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-950'
              )}
            >
              {selectedPeriodLabel === currentMonthLabel ? 'Month' : selectedPeriodLabel}
            </button>
            <button
              type="button"
              onClick={() => setAdvScope('all')}
              className={cn(
                'px-2.5 sm:px-3 py-1 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap',
                advScope === 'all'
                  ? 'bg-white text-slate-950 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-950'
              )}
            >
              All Time
            </button>
          </div>
        </div>

        {/* 2x2 (mobile) / 4-col (desktop) Core Financial Signals */}
        <div className="grid grid-cols-2 xl:grid-cols-4 gap-2.5 sm:gap-4">
          {/* KPI 1: Confirmed vs Pending Revenue */}
          <button
            type="button"
            onClick={() => setDetailPeriod(period)}
            className="text-left bg-white border border-slate-200 hover:border-[#0F766E]/60 rounded-2xl p-3.5 sm:p-4 flex flex-col justify-between gap-2.5 transition-colors cursor-pointer min-w-0"
          >
            <div className="w-full">
              <div className="flex items-center justify-between gap-1.5">
                <span className="text-[11px] font-semibold text-slate-500 truncate">
                  Confirmed Revenue
                </span>
                <span className="text-[10px] sm:text-[11px] font-bold text-[#0F766E] shrink-0">
                  {analytics.advSummary.redeemedPct}%
                </span>
              </div>
              <div className="text-base sm:text-xl font-bold text-slate-950 tracking-tight mt-1 truncate">
                {formatCompactMoney(analytics.advSummary.redeemedValueIDR, currency)}
              </div>
              <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden mt-2">
                <div
                  className="h-full bg-[#0F766E] rounded-full transition-all"
                  style={{ width: `${Math.min(100, Math.max(0, analytics.advSummary.redeemedPct))}%` }}
                />
              </div>
            </div>
            <div className="w-full flex items-center justify-between gap-1 text-[10px] sm:text-[11px] text-slate-500 pt-1 border-t border-slate-100">
              <span className="truncate">
                Pending {formatCompactMoney(analytics.advSummary.deferredValueIDR, currency)}
              </span>
              <span className="font-semibold text-slate-700 shrink-0">
                {analytics.advSummary.bandsRedeemed}/{analytics.advSummary.bandsTotal}
              </span>
            </div>
          </button>

          {/* KPI 2: Payment Collection */}
          <button
            type="button"
            onClick={() => onNavigate('invoices')}
            className="text-left bg-white border border-slate-200 hover:border-[#0F766E]/60 rounded-2xl p-3.5 sm:p-4 flex flex-col justify-between gap-2.5 transition-colors cursor-pointer min-w-0"
          >
            <div className="w-full">
              <div className="flex items-center justify-between gap-1.5">
                <span className="text-[11px] font-semibold text-slate-500 truncate">
                  Paid Collection
                </span>
                <span
                  className={cn(
                    'text-[10px] sm:text-[11px] font-bold shrink-0',
                    analytics.advSummary.collectionPct >= 80
                      ? 'text-emerald-700'
                      : analytics.advSummary.unpaidCount > 0
                        ? 'text-rose-600'
                        : 'text-slate-500'
                  )}
                >
                  {analytics.advSummary.collectionPct}%
                </span>
              </div>
              <div className="text-base sm:text-xl font-bold text-emerald-700 tracking-tight mt-1 truncate">
                {formatCompactMoney(analytics.advSummary.paidIDR, currency)}
              </div>
              <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden mt-2">
                <div
                  className="h-full bg-emerald-600 rounded-full transition-all"
                  style={{ width: `${Math.min(100, Math.max(0, analytics.advSummary.collectionPct))}%` }}
                />
              </div>
            </div>
            <div className="w-full flex items-center justify-between gap-1 text-[10px] sm:text-[11px] pt-1 border-t border-slate-100">
              <span
                className={cn(
                  'truncate font-medium',
                  analytics.advSummary.unpaidIDR > 0 ? 'text-rose-600' : 'text-slate-500'
                )}
              >
                Unpaid {formatCompactMoney(analytics.advSummary.unpaidIDR, currency)}
              </span>
              <span className="font-semibold text-slate-700 shrink-0">
                {analytics.advSummary.unpaidCount} due
              </span>
            </div>
          </button>

          {/* KPI 3: Avg Order Value (AOV) */}
          <button
            type="button"
            onClick={() => onNavigate('bookings')}
            className="text-left bg-white border border-slate-200 hover:border-[#0F766E]/60 rounded-2xl p-3.5 sm:p-4 flex flex-col justify-between gap-2.5 transition-colors cursor-pointer min-w-0"
          >
            <div className="w-full">
              <div className="flex items-center justify-between gap-1.5">
                <span className="text-[11px] font-semibold text-slate-500 truncate">
                  Avg Order Value
                </span>
                <span
                  className={cn(
                    'text-[10px] sm:text-[11px] font-bold shrink-0',
                    analytics.advSummary.todayDeltaPct >= 0 ? 'text-emerald-700' : 'text-rose-600'
                  )}
                >
                  {analytics.advSummary.todayDeltaPct >= 0 ? '↑' : '↓'}
                  {Math.abs(analytics.advSummary.todayDeltaPct)}%
                </span>
              </div>
              <div className="text-base sm:text-xl font-bold text-slate-950 tracking-tight mt-1 truncate">
                {formatCompactMoney(analytics.advSummary.aovIDR, currency)}
              </div>
              <p className="text-[10px] sm:text-[11px] text-slate-500 mt-1 truncate">
                {analytics.advSummary.bookingsCount} booking{analytics.advSummary.bookingsCount === 1 ? '' : 's'} · {analytics.advSummary.guestsCount} pax
              </p>
            </div>
            <div className="w-full flex items-center justify-between gap-1 text-[10px] sm:text-[11px] text-slate-500 pt-1 border-t border-slate-100">
              <span className="truncate">Per pax</span>
              <span className="font-semibold text-slate-700 shrink-0">
                {formatCompactMoney(
                  analytics.advSummary.guestsCount > 0
                    ? analytics.advSummary.bookingRevenueIDR / analytics.advSummary.guestsCount
                    : 0,
                  currency
                )}
              </span>
            </div>
          </button>

          {/* KPI 4: Agent Commission & Margin */}
          <button
            type="button"
            onClick={() => onNavigate('payouts')}
            className="text-left bg-white border border-slate-200 hover:border-[#0F766E]/60 rounded-2xl p-3.5 sm:p-4 flex flex-col justify-between gap-2.5 transition-colors cursor-pointer min-w-0"
          >
            <div className="w-full">
              <div className="flex items-center justify-between gap-1.5">
                <span className="text-[11px] font-semibold text-slate-500 truncate">
                  Agent Commission
                </span>
                <Wallet className="h-3.5 w-3.5 text-[#0F766E] shrink-0" />
              </div>
              <div className="text-base sm:text-xl font-bold text-slate-950 tracking-tight mt-1 truncate">
                {formatCompactMoney(analytics.advSummary.commissionTotalIDR, currency)}
              </div>
              <p className="text-[10px] sm:text-[11px] text-slate-500 mt-1 truncate">
                {analytics.advSummary.agentBookingsCount} partner booking{analytics.advSummary.agentBookingsCount === 1 ? '' : 's'}
              </p>
            </div>
            <div className="w-full flex items-center justify-between gap-1 text-[10px] sm:text-[11px] text-slate-500 pt-1 border-t border-slate-100">
              <span className="truncate">Margin</span>
              <span
                className={cn(
                  'font-bold shrink-0',
                  analytics.advSummary.marginPct === null
                    ? 'text-slate-400'
                    : analytics.advSummary.marginPct >= 0
                      ? 'text-emerald-700'
                      : 'text-rose-600'
                )}
              >
                {analytics.advSummary.marginPct !== null
                  ? `${analytics.advSummary.marginPct.toFixed(1)}%`
                  : '—'}
              </span>
            </div>
          </button>
        </div>

        {/* Channel Revenue Mix (7 cols) + Cashflow & Band Velocity (5 cols) */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3.5 sm:gap-4">
          {/* Channel Revenue Mix */}
          <div className="lg:col-span-7 bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h3 className="text-sm font-bold text-slate-950">Channel Revenue Mix</h3>
                <p className="text-[11px] sm:text-xs text-slate-500 truncate">
                  Website, OTA, Agent &amp; Walk-In performance
                </p>
              </div>
              <button
                type="button"
                onClick={() =>
                  onOpenClassicSummary ? onOpenClassicSummary() : onNavigate('analytics')
                }
                className="text-xs font-semibold text-[#0F766E] hover:text-[#115E59] inline-flex items-center gap-0.5 cursor-pointer shrink-0 whitespace-nowrap"
              >
                <span>Breakdown</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>

            {/* Stacked Channel Share Bar */}
            <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden flex">
              {analytics.advSummary.channels.map((ch) =>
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

            {/* 2-col mobile / 4-col desktop channel tiles */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 sm:gap-3">
              {analytics.advSummary.channels.map((ch) => {
                const Icon = ch.icon;
                return (
                  <button
                    key={ch.channel}
                    type="button"
                    onClick={() =>
                      onNavigate(ch.channel === 'agent' ? 'users-agents' : 'bookings')
                    }
                    className="text-left rounded-xl bg-slate-50 hover:bg-slate-100/90 border border-slate-100 p-3 flex flex-col justify-between gap-2 transition-colors cursor-pointer min-w-0"
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className={cn('inline-flex items-center gap-1 text-[11px] font-semibold truncate', ch.color)}>
                        <Icon className="h-3 w-3 shrink-0" />
                        <span className="truncate">{ch.label.split(' ')[0]}</span>
                      </span>
                      <span className="text-[11px] font-bold text-slate-600 shrink-0">
                        {Math.round(ch.sharePct)}%
                      </span>
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-bold text-slate-950 truncate">
                        {formatCompactMoney(ch.revenueIDR, currency)}
                      </div>
                      <div className="text-[10px] sm:text-[11px] text-slate-500 truncate mt-0.5">
                        {ch.bookings} bkg · {ch.guests} pax
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Cashflow & Wristband Velocity (2x2 grid) */}
          <div className="lg:col-span-5 bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h3 className="text-sm font-bold text-slate-950">Cashflow &amp; Bands</h3>
                <p className="text-[11px] sm:text-xs text-slate-500 truncate">
                  POS, top-ups &amp; wristband liability
                </p>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('transactions')}
                className="text-xs font-semibold text-[#0F766E] hover:text-[#115E59] inline-flex items-center gap-0.5 cursor-pointer shrink-0 whitespace-nowrap"
              >
                <span>Ledger</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2.5 sm:gap-3">
              <div className="rounded-xl bg-slate-50 border border-slate-100 p-3 min-w-0">
                <div className="text-[10px] sm:text-[11px] font-semibold text-slate-500 truncate">
                  POS &amp; Add-Ons
                </div>
                <div className="text-sm sm:text-base font-bold text-slate-950 mt-1 truncate">
                  {formatCompactMoney(analytics.advSummary.posRevenueIDR, currency)}
                </div>
                <div className="text-[10px] text-slate-500 mt-0.5 truncate">
                  Today {formatCompactMoney(todayPosIDR + todayAddOnIDR, currency)}
                </div>
              </div>

              <div className="rounded-xl bg-slate-50 border border-slate-100 p-3 min-w-0">
                <div className="text-[10px] sm:text-[11px] font-semibold text-slate-500 truncate">
                  Top-Up Cash In
                </div>
                <div className="text-sm sm:text-base font-bold text-[#0F766E] mt-1 truncate">
                  {formatCompactMoney(analytics.advSummary.topUpIDR, currency)}
                </div>
                <div className="text-[10px] text-slate-500 mt-0.5 truncate">
                  Float {formatCompactMoney(ops.activeCoinLiabilityIDR, currency)}
                </div>
              </div>

              <div className="rounded-xl bg-slate-50 border border-slate-100 p-3 min-w-0">
                <div className="text-[10px] sm:text-[11px] font-semibold text-slate-500 truncate">
                  Net Profit
                </div>
                <div
                  className={cn(
                    'text-sm sm:text-base font-bold mt-1 truncate',
                    analytics.advSummary.netProfitIDR >= 0 ? 'text-emerald-700' : 'text-rose-600'
                  )}
                >
                  {analytics.advSummary.netProfitIDR >= 0 ? '+' : ''}
                  {formatCompactMoney(analytics.advSummary.netProfitIDR, currency)}
                </div>
                <div className="text-[10px] text-slate-500 mt-0.5 truncate">
                  Exp {formatCompactMoney(analytics.advSummary.expensesIDR, currency)}
                </div>
              </div>

              <div className="rounded-xl bg-slate-50 border border-slate-100 p-3 min-w-0">
                <div className="text-[10px] sm:text-[11px] font-semibold text-slate-500 truncate">
                  Today&apos;s Bands
                </div>
                <div className="text-sm sm:text-base font-bold text-slate-950 mt-1 truncate">
                  {ops.todayRedeemedBands}/{ops.todayTotalBands}
                  <span className="text-[11px] font-medium text-slate-500"> redeemed</span>
                </div>
                <div
                  className={cn(
                    'text-[10px] mt-0.5 truncate font-medium',
                    ops.todayNeedBandCount > 0 ? 'text-rose-600' : 'text-emerald-700'
                  )}
                >
                  {ops.todayNeedBandCount > 0
                    ? `${ops.todayNeedBandCount} unwritten`
                    : 'All written'}
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ==================== SECTION 2: REVENUE VS EXPENSES GRAPH (YEAR | MONTH | WEEK) ==================== */}
      <section className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
          <div>
            <h2 className="text-base font-bold text-slate-950 tracking-tight">
              Revenue vs Expenses
            </h2>
            <p className="text-xs font-medium text-slate-500 mt-0.5">
              {graphRange === 'year'
                ? `${now.getFullYear()} monthly combined revenue (Booking + POS) vs global expenses`
                : graphRange === 'month'
                  ? `${currentMonthLabel} daily revenue (Booking + POS) vs global expenses`
                  : `This week (${new Date(weekStartYmd + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} – ${new Date(weekEndYmd + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}) daily revenue vs global expenses`}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-4">
            {/* Inline Legend */}
            <div className="hidden sm:flex items-center gap-4 text-xs font-semibold text-slate-600">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm bg-[#0F766E]" />
                Revenue
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm bg-rose-600" />
                Expenses
              </span>
            </div>

            {/* Graph Range Switcher: Week | Month | Year */}
            <div
              className="inline-flex items-center bg-slate-100 p-1 rounded-xl"
              role="tablist"
              aria-label="Revenue vs expenses graph period"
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
                    'px-3 py-1 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap',
                    graphRange === opt.id
                      ? 'bg-white text-slate-950 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-950'
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => onNavigate('acc-reports')}
              className="text-xs font-semibold text-[#0F766E] hover:text-[#115E59] inline-flex items-center gap-0.5 cursor-pointer whitespace-nowrap"
            >
              <span>Details</span>
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div className="w-full h-[270px]">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart
              data={analytics.graphSeries}
              margin={{ top: 10, right: 12, left: -4, bottom: 0 }}
            >
              <defs>
                <linearGradient id="bossRevGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#0F766E" stopOpacity={0.2} />
                  <stop offset="95%" stopColor="#0F766E" stopOpacity={0.01} />
                </linearGradient>
                <linearGradient id="bossExpGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#E11D48" stopOpacity={0.16} />
                  <stop offset="95%" stopColor="#E11D48" stopOpacity={0.01} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
              <XAxis
                dataKey="label"
                tick={{ fontSize: 11, fill: '#64748B' }}
                axisLine={false}
                tickLine={false}
                minTickGap={16}
              />
              <YAxis
                tick={{ fontSize: 11, fill: '#64748B' }}
                axisLine={false}
                tickLine={false}
                tickFormatter={(v: number) => formatCompactMoney(v, currency)}
              />
              <Tooltip
                content={({ active, payload, label }) => {
                  if (!active || !payload || payload.length === 0) return null;
                  const row = payload[0].payload as (typeof analytics.graphSeries)[number];
                  return (
                    <div className="bg-slate-950 text-white rounded-xl px-4 py-3 text-xs shadow-lg space-y-1.5 min-w-[200px]">
                      <div className="font-semibold text-slate-300 border-b border-slate-800 pb-1">
                        {label} · {row.bookings} booking{row.bookings === 1 ? '' : 's'} ({row.guests} pax)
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
              <Area
                type="monotone"
                dataKey="revenueIDR"
                name="Revenue"
                stroke="#0F766E"
                strokeWidth={2.25}
                fill="url(#bossRevGrad)"
                activeDot={{ r: 4, fill: '#0F766E', stroke: '#FFFFFF', strokeWidth: 2 }}
              />
              <Area
                type="monotone"
                dataKey="expensesIDR"
                name="Expenses"
                stroke="#E11D48"
                strokeWidth={2}
                fill="url(#bossExpGrad)"
                activeDot={{ r: 4, fill: '#E11D48', stroke: '#FFFFFF', strokeWidth: 2 }}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>

        {/* Graph Summary Footer */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 pt-4 mt-4 border-t border-slate-100">
          <div>
            <div className="text-[11px] font-semibold text-slate-500">
              Total Revenue ({graphRange})
            </div>
            <div className="text-sm sm:text-base font-bold text-slate-950 mt-0.5 truncate">
              {formatAccountingPrice(analytics.graphTotals.revenueIDR, currency)}
            </div>
            <div className="text-[11px] text-slate-500 truncate">
              Booking {formatCompactMoney(analytics.graphTotals.bookingRevenueIDR, currency)} · POS{' '}
              {formatCompactMoney(analytics.graphTotals.posRevenueIDR, currency)}
            </div>
          </div>

          <div>
            <div className="text-[11px] font-semibold text-slate-500">
              Global Expenses ({graphRange})
            </div>
            <div className="text-sm sm:text-base font-bold text-rose-600 mt-0.5 truncate">
              {formatAccountingPrice(analytics.graphTotals.expensesIDR, currency)}
            </div>
            <div className="text-[11px] text-slate-500">
              Bills, outgoing cash &amp; expense journals
            </div>
          </div>

          <div>
            <div className="text-[11px] font-semibold text-slate-500">
              Net Profit ({graphRange})
            </div>
            <div
              className={cn(
                'text-sm sm:text-base font-bold mt-0.5 truncate',
                analytics.graphTotals.netIDR >= 0 ? 'text-emerald-700' : 'text-rose-600'
              )}
            >
              {analytics.graphTotals.netIDR >= 0 ? '+' : ''}
              {formatAccountingPrice(analytics.graphTotals.netIDR, currency)}
            </div>
            <div className="text-[11px] text-slate-500">Revenue minus global expenses</div>
          </div>

          <div>
            <div className="text-[11px] font-semibold text-slate-500">Operating Margin</div>
            <div
              className={cn(
                'text-sm sm:text-base font-bold mt-0.5 inline-flex items-center gap-1',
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
                    <ArrowUpRight className="h-4 w-4 shrink-0" />
                  ) : (
                    <ArrowDownRight className="h-4 w-4 shrink-0" />
                  )}
                  <span>{analytics.graphMarginPct.toFixed(1)}%</span>
                </>
              ) : (
                <span>—</span>
              )}
            </div>
            <div className="text-[11px] text-slate-500">
              {ledgerFeed.loaded ? 'Live ledger synced' : 'Syncing expenses...'}
            </div>
          </div>
        </div>
      </section>

      {/* ==================== SECTION 3: TOP PACKAGE / TOUR & TOP AGENTS ==================== */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Left: Top Package / Tour */}
        <section className="lg:col-span-6 bg-white border border-slate-200 rounded-2xl p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
            <div>
              <h2 className="text-base font-bold text-slate-950 tracking-tight">
                Top Package / Tour
              </h2>
              <p className="text-xs font-medium text-slate-500 mt-0.5">
                Ranked by booking revenue · {listScopeLabel}
              </p>
            </div>

            <div className="flex items-center gap-2">
              <div className="inline-flex items-center bg-slate-100 p-0.5 rounded-lg">
                <button
                  type="button"
                  onClick={() => setTopListScope('selected')}
                  className={cn(
                    'px-2.5 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap',
                    topListScope === 'selected'
                      ? 'bg-white text-slate-950 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-950'
                  )}
                >
                  {selectedPeriodLabel === currentMonthLabel ? 'Month' : selectedPeriodLabel}
                </button>
                <button
                  type="button"
                  onClick={() => setTopListScope('all')}
                  className={cn(
                    'px-2.5 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap',
                    topListScope === 'all'
                      ? 'bg-white text-slate-950 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-950'
                  )}
                >
                  All Time
                </button>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('all-tours')}
                className="text-xs font-semibold text-[#0F766E] hover:text-[#115E59] inline-flex items-center gap-0.5 cursor-pointer whitespace-nowrap"
              >
                <span>All</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {analytics.topPackages.length === 0 ? (
            <div className="rounded-xl bg-slate-50 border border-slate-100 px-4 py-10 text-center">
              <p className="text-sm font-semibold text-slate-700">
                No package or tour bookings in {listScopeLabel.toLowerCase()}
              </p>
              {topListScope !== 'all' && (
                <button
                  type="button"
                  onClick={() => setTopListScope('all')}
                  className="mt-2 text-xs font-semibold text-[#0F766E] hover:underline cursor-pointer"
                >
                  View all-time top packages
                </button>
              )}
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              <div className="grid grid-cols-12 pb-2 text-[11px] font-semibold text-slate-400">
                <div className="col-span-6">Package / Tour</div>
                <div className="col-span-2 text-right">Booking</div>
                <div className="col-span-3 text-right">Revenue</div>
                <div className="col-span-1 text-right">Share</div>
              </div>
              {analytics.topPackages.map((item, idx) => (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => onNavigate('all-tours')}
                  className="w-full grid grid-cols-12 items-center py-3 text-left hover:bg-slate-50/80 -mx-2 px-2 rounded-lg transition-colors cursor-pointer group"
                >
                  <div className="col-span-6 flex items-center gap-2.5 min-w-0 pr-2">
                    <span className="text-xs font-bold text-slate-400 w-5 shrink-0">
                      #{idx + 1}
                    </span>
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-slate-950 truncate group-hover:text-[#0F766E] transition-colors">
                        {item.title}
                      </div>
                      <div className="text-[11px] font-medium text-slate-500 truncate">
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

        {/* Right: Top Agents */}
        <section className="lg:col-span-6 bg-white border border-slate-200 rounded-2xl p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
            <div>
              <h2 className="text-base font-bold text-slate-950 tracking-tight">
                Top Agents
              </h2>
              <p className="text-xs font-medium text-slate-500 mt-0.5">
                Top performing travel agents &amp; partners · {listScopeLabel}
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
            <div className="rounded-xl bg-slate-50 border border-slate-100 px-4 py-10 text-center">
              <p className="text-sm font-semibold text-slate-700">
                No agent bookings in {listScopeLabel.toLowerCase()}
              </p>
              {topListScope !== 'all' && (
                <button
                  type="button"
                  onClick={() => setTopListScope('all')}
                  className="mt-2 text-xs font-semibold text-[#0F766E] hover:underline cursor-pointer"
                >
                  View all-time top agents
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
                  className="w-full grid grid-cols-12 items-center py-3 text-left hover:bg-slate-50/80 -mx-2 px-2 rounded-lg transition-colors cursor-pointer group"
                >
                  <div className="col-span-6 flex items-center gap-2.5 min-w-0 pr-2">
                    <span className="text-xs font-bold text-slate-400 w-5 shrink-0">
                      #{idx + 1}
                    </span>
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-slate-950 truncate group-hover:text-[#0F766E] transition-colors">
                        {agent.name}
                      </div>
                      <div className="text-[11px] font-medium text-slate-500 truncate">
                        {agent.commissionIDR > 0
                          ? `Comm: ${formatCompactMoney(agent.commissionIDR, currency)}`
                          : 'Partner Agent'}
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

      {/* ==================== SECTION 4: RECENT QUEUE & OPERATIONS PULSE ==================== */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Left: Recent Bookings / Today's Departure Queue */}
        <section className="lg:col-span-7 bg-white border border-slate-200 rounded-2xl p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <div>
              <h2 className="text-base font-bold text-slate-950 tracking-tight">
                {activityTab === 'recent' ? 'Recent Bookings' : "Today's Departure Queue"}
              </h2>
              <p className="text-xs font-medium text-slate-500 mt-0.5">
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
              <div className="rounded-xl bg-slate-50 px-4 py-8 text-center text-xs text-slate-500">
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
                            <span className={isPaid ? 'text-emerald-700' : 'text-red-600'}>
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
            <div className="rounded-xl bg-slate-50 px-4 py-8 text-center">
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
                        item.needsBand ? 'text-red-600' : 'text-emerald-700'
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

        {/* Right: Quick Operations Pulse & Workspace Shortcuts */}
        <section className="lg:col-span-5 bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 flex flex-col justify-between gap-4">
          <div className="space-y-3">
            <div>
              <h2 className="text-base font-bold text-slate-950 tracking-tight">
                Operations Pulse
              </h2>
              <p className="text-xs font-medium text-slate-500 mt-0.5">
                Live payments, wristband pool &amp; quick shortcuts
              </p>
            </div>

            <div className="divide-y divide-slate-100 text-xs">
              <button
                type="button"
                onClick={() => onNavigate('invoices')}
                className="w-full py-2.5 flex items-center justify-between gap-2 hover:bg-slate-50 -mx-2 px-2 rounded-lg transition-colors cursor-pointer text-left"
              >
                <span className="text-slate-500 inline-flex items-center gap-1.5">
                  <CreditCard className="h-3.5 w-3.5 text-[#0F766E]" />
                  <span>Paid / Unpaid</span>
                </span>
                <span className="font-bold text-slate-900 inline-flex items-center gap-1">
                  <span className="text-emerald-700">
                    {formatCompactMoney(analytics.paidRevenueIDR, currency)}
                  </span>
                  <span className="text-slate-300">/</span>
                  <span className={analytics.unpaidBookingsCount > 0 ? 'text-rose-600' : 'text-slate-600'}>
                    {formatCompactMoney(analytics.unpaidRevenueIDR, currency)}
                  </span>
                  <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
                </span>
              </button>

              <button
                type="button"
                onClick={() => onNavigate('nfc-bands')}
                className="w-full py-2.5 flex items-center justify-between gap-2 hover:bg-slate-50 -mx-2 px-2 rounded-lg transition-colors cursor-pointer text-left"
              >
                <span className="text-slate-500 inline-flex items-center gap-1.5">
                  <Radio className="h-3.5 w-3.5 text-[#0F766E]" />
                  <span>Wristbands</span>
                </span>
                <span className="font-bold text-slate-900 inline-flex items-center gap-1">
                  <span>{projectedActiveBands.length} active · {warehouseStats.ready} ready</span>
                  <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
                </span>
              </button>

              <button
                type="button"
                onClick={() => onNavigate('bookings')}
                className="w-full py-2.5 flex items-center justify-between gap-2 hover:bg-slate-50 -mx-2 px-2 rounded-lg transition-colors cursor-pointer text-left"
              >
                <span className="text-slate-500 inline-flex items-center gap-1.5">
                  <Calendar className="h-3.5 w-3.5 text-[#0F766E]" />
                  <span>Tomorrow</span>
                </span>
                <span className="font-bold text-slate-900 inline-flex items-center gap-1">
                  <span>{analytics.tomorrowBookings} bookings · {analytics.tomorrowPax} pax</span>
                  <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
                </span>
              </button>

              <button
                type="button"
                onClick={() => onNavigate('transactions')}
                className="w-full py-2.5 flex items-center justify-between gap-2 hover:bg-slate-50 -mx-2 px-2 rounded-lg transition-colors cursor-pointer text-left"
              >
                <span className="text-slate-500 inline-flex items-center gap-1.5">
                  <TrendingUp className="h-3.5 w-3.5 text-[#0F766E]" />
                  <span>Coin Liability</span>
                </span>
                <span className="font-bold text-[#0F766E] inline-flex items-center gap-1">
                  <span>{ops.activeCoinsTotal.toLocaleString()} pts ({formatCompactMoney(ops.activeCoinLiabilityIDR, currency)})</span>
                  <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
                </span>
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2 pt-1">
              {quickShortcuts.map((shortcut) => {
                const Icon = shortcut.icon;
                return (
                  <button
                    key={shortcut.label}
                    type="button"
                    onClick={shortcut.onClick}
                    className="flex items-center gap-2 px-3 py-2.5 rounded-xl bg-slate-50 hover:bg-slate-100 border border-slate-100 text-left transition-colors cursor-pointer group"
                  >
                    <Icon className="h-3.5 w-3.5 text-slate-600 group-hover:text-[#0F766E] shrink-0 transition-colors" />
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
              {analytics.publishedToursCount} tours · {analytics.agentCount} agents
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

      {/* Period Details Slide-Over Drawer */}
      {detailPeriod && (() => {
        const activeCard = analytics.summaryCards.find((c) => c.id === detailPeriod);
        if (!activeCard) return null;
        const deferredIDR = Math.max(0, activeCard.totalBookingValueIDR - activeCard.redeemedValueIDR);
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
                    Business Summary Breakdown
                  </div>
                  <h3 className="text-lg font-bold text-slate-950 tracking-tight mt-0.5">
                    {activeCard.label} · {activeCard.subtitle}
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
                {/* Financial Breakdown Grid */}
                <div className="grid grid-cols-2 gap-3">
                  <div className="rounded-xl border border-slate-200 p-4">
                    <div className="text-[11px] font-semibold text-slate-500">Total Revenue (Booking + POS)</div>
                    <div className="text-lg font-bold text-slate-950 mt-1">
                      {formatAccountingPrice(activeCard.revenueIDR, currency)}
                    </div>
                    <div className="text-[11px] text-slate-500 mt-1">
                      Booking {formatAccountingPrice(activeCard.bookingRevenueIDR, currency)} · POS {formatAccountingPrice(activeCard.posRevenueIDR, currency)}
                    </div>
                  </div>
                  <div className="rounded-xl border border-slate-200 p-4">
                    <div className="text-[11px] font-semibold text-slate-500">Payment Collection</div>
                    <div className="text-lg font-bold text-emerald-700 mt-1">
                      {formatAccountingPrice(activeCard.paidIDR, currency)}
                    </div>
                    <div className="text-[11px] text-slate-500 mt-1">
                      {activeCard.paidCount} paid · Unpaid {formatAccountingPrice(activeCard.unpaidIDR, currency)} ({activeCard.unpaidCount})
                    </div>
                  </div>
                  <div className="rounded-xl border border-slate-200 p-4">
                    <div className="text-[11px] font-semibold text-slate-500">Redeemed vs Deferred</div>
                    <div className="text-lg font-bold text-[#0F766E] mt-1">
                      {formatAccountingPrice(activeCard.redeemedValueIDR, currency)}
                    </div>
                    <div className="text-[11px] text-slate-500 mt-1">
                      Deferred unredeemed: {formatAccountingPrice(deferredIDR, currency)}
                    </div>
                  </div>
                  <div className="rounded-xl border border-slate-200 p-4">
                    <div className="text-[11px] font-semibold text-slate-500">Global Expenses &amp; Net</div>
                    <div
                      className={cn(
                        'text-lg font-bold mt-1',
                        activeCard.netProfitIDR >= 0 ? 'text-emerald-700' : 'text-rose-600'
                      )}
                    >
                      {activeCard.netProfitIDR >= 0 ? '+' : ''}
                      {formatAccountingPrice(activeCard.netProfitIDR, currency)}
                    </div>
                    <div className="text-[11px] text-rose-600 mt-1">
                      Expenses: {formatAccountingPrice(activeCard.expensesIDR, currency)}
                    </div>
                  </div>
                </div>

                {/* Bookings List for This Period */}
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-sm font-bold text-slate-950">
                      Bookings in {activeCard.label} ({activeCard.items.length})
                    </h4>
                    <span className="text-xs font-medium text-slate-500">
                      {activeCard.guestsCount} guest{activeCard.guestsCount === 1 ? '' : 's'}
                    </span>
                  </div>

                  {activeCard.items.length === 0 ? (
                    <div className="rounded-xl border border-slate-200 bg-slate-50 py-10 px-4 text-center">
                      <p className="text-sm font-semibold text-slate-700">
                        No bookings scheduled in {activeCard.label.toLowerCase()}
                      </p>
                      <p className="text-xs text-slate-500 mt-1">
                        Switch periods above or open the full booking list.
                      </p>
                    </div>
                  ) : (
                    <div className="rounded-xl border border-slate-200 divide-y divide-slate-100 overflow-hidden">
                      {activeCard.items.map((it) => {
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
                                <span className={isPaid ? 'text-emerald-700' : isInvoiced ? 'text-sky-700' : 'text-rose-600'}>
                                  {isPaid ? 'Paid' : isInvoiced ? 'Invoiced' : payStatus === 'partially_paid' ? 'Partial' : 'Unpaid'}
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
