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

export type ExecutivePeriod = 'today' | '7d' | 'month' | 'all';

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

interface MonthOnSiteTotals {
  thisMonthPosIDR: number;
  thisMonthTopUpIDR: number;
  lastMonthPosIDR: number;
  lastMonthTopUpIDR: number;
  dailyOnSiteMap: Record<string, number>;
}

function toLocalYmd(d: Date = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function resolveBookingCreatedYmd(b: Booking): string {
  const raw: any = (b as any).createdAt;
  if (raw) {
    if (typeof raw?.toDate === 'function') return toLocalYmd(raw.toDate());
    if (typeof raw === 'object' && typeof raw.seconds === 'number') {
      return toLocalYmd(new Date(raw.seconds * 1000));
    }
    if (typeof raw === 'string') {
      const d = new Date(raw);
      if (!Number.isNaN(d.getTime())) return toLocalYmd(d);
    }
  }
  return (b.date || '').slice(0, 10);
}

function resolveBookingEffectiveYmd(b: Booking): string {
  const created = resolveBookingCreatedYmd(b);
  if (created && created.length === 10) return created;
  return (b.date || '').slice(0, 10);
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
  const [chartMetric, setChartMetric] = useState<'revenue' | 'bookings'>('revenue');
  const [productTab, setProductTab] = useState<'products' | 'addons'>('products');
  const [activityTab, setActivityTab] = useState<'recent' | 'today'>('recent');

  const now = useMemo(() => new Date(), []);
  const todayYmd = useMemo(() => toLocalYmd(now), [now]);
  const thisMonthPrefix = todayYmd.slice(0, 7);

  const lastMonthDate = useMemo(() => {
    const d = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    return d;
  }, [now]);
  const lastMonthPrefix = `${lastMonthDate.getFullYear()}-${String(
    lastMonthDate.getMonth() + 1
  ).padStart(2, '0')}`;

  const sevenDaysAgoYmd = useMemo(() => {
    const d = new Date(now);
    d.setDate(d.getDate() - 6);
    return toLocalYmd(d);
  }, [now]);

  const tomorrowYmd = useMemo(() => {
    const d = new Date(now);
    d.setDate(d.getDate() + 1);
    return toLocalYmd(d);
  }, [now]);

  // Fetch lightweight month-to-date & last-month on-site POS/Top-up summary
  const [onSiteTotals, setOnSiteTotals] = useState<MonthOnSiteTotals>({
    thisMonthPosIDR: 0,
    thisMonthTopUpIDR: 0,
    lastMonthPosIDR: 0,
    lastMonthTopUpIDR: 0,
    dailyOnSiteMap: {},
  });

  useEffect(() => {
    let cancelled = false;
    const loadMonthlyOnSite = async () => {
      try {
        const [nfcTxSnap, posSnap] = await Promise.all([
          getDocs(query(collection(db, 'nfc_transactions'), limit(350))).catch(() => null),
          getDocs(query(collection(db, 'pos_orders'), limit(250))).catch(() => null),
        ]);

        let thisMonthTopUpIDR = 0;
        let lastMonthTopUpIDR = 0;
        let thisMonthPosIDR = 0;
        let lastMonthPosIDR = 0;
        const dailyOnSiteMap: Record<string, number> = {};

        if (nfcTxSnap) {
          nfcTxSnap.docs.forEach((docSnap) => {
            const data = docSnap.data() as any;
            const dateKey = String(data.dateKey || data.dateTime || '').slice(0, 10);
            if (!dateKey || dateKey.length !== 10) return;
            const pts = Number(data.points || 0);
            const amount = Number(data.amountIDR ?? Math.abs(pts) * NFC_COIN_VALUE_IDR);
            if (data.category === 'MANUAL_TOPUP' || data.category === 'TOPUP') {
              if (dateKey.startsWith(thisMonthPrefix)) thisMonthTopUpIDR += amount;
              else if (dateKey.startsWith(lastMonthPrefix)) lastMonthTopUpIDR += amount;
              dailyOnSiteMap[dateKey] = (dailyOnSiteMap[dateKey] || 0) + amount;
            }
          });
        }

        if (posSnap) {
          posSnap.docs.forEach((docSnap) => {
            const data = docSnap.data() as any;
            const dateKey = String(
              data.lastRedeemedAt || data.createdAt || data.timestamp || data.date || ''
            ).slice(0, 10);
            if (!dateKey || dateKey.length !== 10) return;
            const amount = data.revenueStatus
              ? Number(data.recognizedRevenueIDR || 0)
              : Number(data.totalIDR ?? data.totalAmount ?? 0);
            if (amount <= 0) return;
            if (dateKey.startsWith(thisMonthPrefix)) thisMonthPosIDR += amount;
            else if (dateKey.startsWith(lastMonthPrefix)) lastMonthPosIDR += amount;
            dailyOnSiteMap[dateKey] = (dailyOnSiteMap[dateKey] || 0) + amount;
          });
        }

        if (!cancelled) {
          setOnSiteTotals({
            thisMonthPosIDR,
            thisMonthTopUpIDR,
            lastMonthPosIDR,
            lastMonthTopUpIDR,
            dailyOnSiteMap,
          });
        }
      } catch {
        // Non-blocking executive summary enhancement
      }
    };
    loadMonthlyOnSite();
    return () => {
      cancelled = true;
    };
  }, [thisMonthPrefix, lastMonthPrefix]);

  // Comprehensive executive analytics computed 100% from live bookings, tours, users & wristbands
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

    // Anchor KPI buckets (Today, This Month, Last Month, Tomorrow, Payment Collection)
    let todaySalesBookings = 0;
    let todaySalesRevenueIDR = 0;
    let todaySalesPax = 0;
    let thisMonthBookings = 0;
    let thisMonthRevenueIDR = 0;
    let thisMonthPax = 0;
    let thisMonthEarnedIDR = 0;
    let lastMonthBookings = 0;
    let lastMonthRevenueIDR = 0;
    let tomorrowBookings = 0;
    let tomorrowPax = 0;

    let paidRevenueIDR = 0;
    let unpaidRevenueIDR = 0;
    let paidBookingsCount = 0;
    let unpaidBookingsCount = 0;
    let totalCommissionPayableIDR = 0;

    // Enrich bookings once so period filters & charts stay fast
    const enriched = activeBookings.map((b) => {
      const effectiveYmd = resolveBookingEffectiveYmd(b);
      const tripYmd = (b.date || '').slice(0, 10);
      const grossIDR = getBookingGrossIDR(b);
      const pax = getBookingPax(b);
      const channel = classifyBookingChannel(b);
      const normalizedSource = normalizeBookingSourceLabel(b.bookingSource, b.paymentMethod);

      const slots = buildGuestWristbandSlots(b, wristbands);
      let earnedIDR = 0;
      let commissionIDR = 0;
      for (const slot of slots) {
        const share = calculateBandRevenueShare(b, {
          slotIndex: slot.slotIndex,
          guestType: slot.guestType,
          bandSuffix: slot.suffix,
          bandBookingId: slot.bandBookingId,
        });
        const rec = evaluateBandRecognition(b, slot);
        if (rec.isRecognized) {
          earnedIDR += share.bandGrossIDR;
          commissionIDR += share.bandCommission;
        }
      }

      if (effectiveYmd === todayYmd || tripYmd === todayYmd) {
        todaySalesBookings += 1;
        todaySalesRevenueIDR += grossIDR;
        todaySalesPax += pax;
      }
      if (effectiveYmd.startsWith(thisMonthPrefix) || tripYmd.startsWith(thisMonthPrefix)) {
        thisMonthBookings += 1;
        thisMonthRevenueIDR += grossIDR;
        thisMonthPax += pax;
        thisMonthEarnedIDR += earnedIDR;
      } else if (
        effectiveYmd.startsWith(lastMonthPrefix) ||
        tripYmd.startsWith(lastMonthPrefix)
      ) {
        lastMonthBookings += 1;
        lastMonthRevenueIDR += grossIDR;
      }

      if (tripYmd === tomorrowYmd) {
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

      totalCommissionPayableIDR += Number(b.agentCommissionAmount || commissionIDR || 0);

      return {
        booking: b,
        effectiveYmd,
        tripYmd,
        grossIDR,
        earnedIDR,
        pax,
        channel,
        normalizedSource,
      };
    });

    // Period-filtered subset for interactive panels (Products, Source of Booking, Trend Chart)
    const periodItems = enriched.filter((item) => {
      if (period === 'today') {
        return item.effectiveYmd === todayYmd || item.tripYmd === todayYmd;
      }
      if (period === '7d') {
        return (
          (item.effectiveYmd >= sevenDaysAgoYmd && item.effectiveYmd <= todayYmd) ||
          (item.tripYmd >= sevenDaysAgoYmd && item.tripYmd <= todayYmd)
        );
      }
      if (period === 'month') {
        return (
          item.effectiveYmd.startsWith(thisMonthPrefix) ||
          item.tripYmd.startsWith(thisMonthPrefix)
        );
      }
      return true;
    });

    const periodRevenueIDR = periodItems.reduce((sum, i) => sum + i.grossIDR, 0);
    const periodPax = periodItems.reduce((sum, i) => sum + i.pax, 0);

    // 1. Source of Booking Breakdown (4 core channels + granular top named sources)
    const channelStats: Record<
      CustomerChannelType,
      { count: number; pax: number; revenueIDR: number }
    > = {
      website: { count: 0, pax: 0, revenueIDR: 0 },
      ota: { count: 0, pax: 0, revenueIDR: 0 },
      agent: { count: 0, pax: 0, revenueIDR: 0 },
      walkin: { count: 0, pax: 0, revenueIDR: 0 },
    };

    const namedSourceMap = new Map<
      string,
      { label: string; count: number; revenueIDR: number; pax: number }
    >();

    for (const item of periodItems) {
      const c = channelStats[item.channel];
      c.count += 1;
      c.pax += item.pax;
      c.revenueIDR += item.grossIDR;

      const rawLabel =
        item.booking.bookingSource?.trim() || item.normalizedSource || 'Direct Website';
      const key = rawLabel.toLowerCase();
      const prev = namedSourceMap.get(key) || {
        label: rawLabel,
        count: 0,
        revenueIDR: 0,
        pax: 0,
      };
      prev.count += 1;
      prev.revenueIDR += item.grossIDR;
      prev.pax += item.pax;
      namedSourceMap.set(key, prev);
    }

    const channelsOrdered = (Object.keys(channelStats) as CustomerChannelType[])
      .map((key) => ({
        key,
        ...CHANNEL_META[key],
        ...channelStats[key],
        sharePct:
          periodRevenueIDR > 0
            ? (channelStats[key].revenueIDR / periodRevenueIDR) * 100
            : periodItems.length > 0
              ? (channelStats[key].count / periodItems.length) * 100
              : 0,
      }))
      .sort((a, b) => b.revenueIDR - a.revenueIDR || b.count - a.count);

    const topNamedSources = Array.from(namedSourceMap.values())
      .sort((a, b) => b.revenueIDR - a.revenueIDR || b.count - a.count)
      .slice(0, 6);

    // 2. Most Booked Products (Tours & Packages + Add-Ons)
    const productMap = new Map<
      string,
      {
        key: string;
        title: string;
        subtitle: string;
        category: string;
        bookings: number;
        pax: number;
        revenueIDR: number;
        tourId?: string;
      }
    >();

    const addonMap = new Map<
      string,
      {
        key: string;
        name: string;
        qty: number;
        bookings: number;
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
          const cur = productMap.get(pKey) || {
            key: pKey,
            title,
            subtitle: li.packageName || li.subtitle || b.packageName || 'Standard Package',
            category: li.category
              ? li.category.charAt(0).toUpperCase() + li.category.slice(1)
              : 'Tour',
            bookings: 0,
            pax: 0,
            revenueIDR: 0,
            tourId: li.itemId || b.tourId,
          };
          if (!seenInBooking.has(pKey)) {
            cur.bookings += 1;
            seenInBooking.add(pKey);
          }
          cur.pax += Math.max(1, Number(li.quantity || item.pax));
          cur.revenueIDR += Math.max(0, Number(li.subtotal || 0));
          productMap.set(pKey, cur);
        }
      } else {
        const title = (b.tourTitle || 'Custom Experience').trim();
        const pKey = title.toLowerCase();
        const cur = productMap.get(pKey) || {
          key: pKey,
          title,
          subtitle: b.packageName || 'Standard Package',
          category: 'Tour Package',
          bookings: 0,
          pax: 0,
          revenueIDR: 0,
          tourId: b.tourId,
        };
        cur.bookings += 1;
        cur.pax += item.pax;
        cur.revenueIDR += item.grossIDR;
        productMap.set(pKey, cur);
      }

      // Selected add-ons
      const addOns = Array.isArray(b.selectedAddOns) ? b.selectedAddOns : [];
      for (const ao of addOns) {
        const name = (ao.name || '').trim();
        if (!name) continue;
        const aKey = name.toLowerCase();
        const qty = Math.max(1, Number(ao.quantity || 1));
        const rev = Math.max(0, Number(ao.price || 0) * qty);
        const cur = addonMap.get(aKey) || {
          key: aKey,
          name,
          qty: 0,
          bookings: 0,
          revenueIDR: 0,
        };
        cur.qty += qty;
        cur.bookings += 1;
        cur.revenueIDR += rev;
        addonMap.set(aKey, cur);
      }
    }

    const totalProductRev = Array.from(productMap.values()).reduce(
      (s, p) => s + p.revenueIDR,
      0
    );

    const topProducts = Array.from(productMap.values())
      .sort((a, b) => b.bookings - a.bookings || b.revenueIDR - a.revenueIDR)
      .slice(0, 6)
      .map((p) => ({
        ...p,
        sharePct: totalProductRev > 0 ? (p.revenueIDR / totalProductRev) * 100 : 0,
      }));

    const topAddOns = Array.from(addonMap.values())
      .sort((a, b) => b.qty - a.qty || b.revenueIDR - a.revenueIDR)
      .slice(0, 6);

    // 3. Trend Chart Series (adapts cleanly to selected period)
    const chartSeries: Array<{
      key: string;
      label: string;
      revenueIDR: number;
      bookings: number;
      pax: number;
    }> = [];

    if (period === 'all') {
      // Last 6 months rollup
      for (let i = 5; i >= 0; i--) {
        const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
        const ym = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
        const label = d.toLocaleDateString('en-US', { month: 'short', year: '2-digit' });
        let rev = 0;
        let cnt = 0;
        let pax = 0;
        for (const item of enriched) {
          if (item.effectiveYmd.startsWith(ym)) {
            rev += item.grossIDR;
            cnt += 1;
            pax += item.pax;
          }
        }
        Object.entries(onSiteTotals.dailyOnSiteMap).forEach(([dateKey, amt]) => {
          if (dateKey.startsWith(ym)) rev += amt;
        });
        chartSeries.push({ key: ym, label, revenueIDR: rev, bookings: cnt, pax });
      }
    } else {
      const daysCount = period === 'today' ? 7 : period === '7d' ? 7 : 30;
      const bucketMap = new Map<
        string,
        { key: string; label: string; revenueIDR: number; bookings: number; pax: number }
      >();
      for (let i = daysCount - 1; i >= 0; i--) {
        const d = new Date(now);
        d.setDate(d.getDate() - i);
        const ymd = toLocalYmd(d);
        const label = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
        bucketMap.set(ymd, {
          key: ymd,
          label,
          revenueIDR: onSiteTotals.dailyOnSiteMap[ymd] || 0,
          bookings: 0,
          pax: 0,
        });
      }
      for (const item of enriched) {
        const target = bucketMap.get(item.effectiveYmd) || bucketMap.get(item.tripYmd);
        if (target) {
          target.revenueIDR += item.grossIDR;
          target.bookings += 1;
          target.pax += item.pax;
        }
      }
      chartSeries.push(...Array.from(bucketMap.values()));
    }

    const peakChartPoint = chartSeries.reduce(
      (best, cur) => (cur.revenueIDR > best.revenueIDR ? cur : best),
      chartSeries[0] || { key: '', label: '—', revenueIDR: 0, bookings: 0, pax: 0 }
    );
    const chartTotalRev = chartSeries.reduce((s, p) => s + p.revenueIDR, 0);
    const chartAvgRev = chartSeries.length > 0 ? chartTotalRev / chartSeries.length : 0;

    // 4. Recent Bookings list (sorted newest first)
    const recentBookings = [...enriched]
      .sort((a, b) => b.effectiveYmd.localeCompare(a.effectiveYmd))
      .slice(0, 6);

    // 5. User & Catalog summaries
    const customerCount = users.filter((u) => u.role === 'customer').length;
    const agentCount = users.filter((u) => u.role === 'agent').length;
    const supplierCount = users.filter((u) => u.role === 'supplier').length;
    const staffCount = users.filter(
      (u) => !['customer', 'agent', 'supplier'].includes(u.role)
    ).length;
    const publishedToursCount = tours.filter((t) => t.status === 'published').length;

    const totalAllTimeRevenueIDR = ops.totalGrossRevenueIDR;
    const avgOrderValueIDR =
      enriched.length > 0 ? totalAllTimeRevenueIDR / enriched.length : 0;

    const combinedTodayRevenueIDR =
      Math.max(ops.todayGrossRevenueIDR, todaySalesRevenueIDR) +
      todayPosIDR +
      todayTopUpIDR +
      todayAddOnIDR;

    const combinedThisMonthRevenueIDR =
      thisMonthRevenueIDR + onSiteTotals.thisMonthPosIDR + onSiteTotals.thisMonthTopUpIDR;
    const combinedLastMonthRevenueIDR =
      lastMonthRevenueIDR + onSiteTotals.lastMonthPosIDR + onSiteTotals.lastMonthTopUpIDR;

    const momDeltaPct =
      combinedLastMonthRevenueIDR > 0
        ? ((combinedThisMonthRevenueIDR - combinedLastMonthRevenueIDR) /
            combinedLastMonthRevenueIDR) *
          100
        : null;

    const dayOfMonth = Math.max(1, now.getDate());
    const mtdDailyAvgIDR = combinedThisMonthRevenueIDR / dayOfMonth;

    const paymentCollectionRatePct =
      paidRevenueIDR + unpaidRevenueIDR > 0
        ? (paidRevenueIDR / (paidRevenueIDR + unpaidRevenueIDR)) * 100
        : 0;

    const recognitionRatePct =
      totalAllTimeRevenueIDR > 0
        ? (ops.earnedRevenueIDR / totalAllTimeRevenueIDR) * 100
        : 0;

    return {
      todaySalesBookings,
      todaySalesPax,
      combinedTodayRevenueIDR,
      thisMonthBookings,
      thisMonthPax,
      thisMonthEarnedIDR,
      combinedThisMonthRevenueIDR,
      combinedLastMonthRevenueIDR,
      momDeltaPct,
      mtdDailyAvgIDR,
      lastMonthBookings,
      tomorrowBookings,
      tomorrowPax,
      cancelledCount: cancelledOrNoShow.length,
      avgOrderValueIDR,
      paidRevenueIDR,
      unpaidRevenueIDR,
      paidBookingsCount,
      unpaidBookingsCount,
      paymentCollectionRatePct,
      recognitionRatePct,
      totalCommissionPayableIDR,
      periodBookingsCount: periodItems.length,
      periodRevenueIDR,
      periodPax,
      channelsOrdered,
      topNamedSources,
      topProducts,
      topAddOns,
      chartSeries,
      peakChartPoint,
      chartAvgRev,
      recentBookings,
      customerCount,
      agentCount,
      supplierCount,
      staffCount,
      publishedToursCount,
    };
  }, [
    bookings,
    wristbands,
    users,
    tours,
    ops,
    period,
    todayYmd,
    thisMonthPrefix,
    lastMonthPrefix,
    sevenDaysAgoYmd,
    tomorrowYmd,
    todayPosIDR,
    todayTopUpIDR,
    todayAddOnIDR,
    onSiteTotals,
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

  const periodLabel =
    period === 'today'
      ? 'Today'
      : period === '7d'
        ? 'Last 7 Days'
        : period === 'month'
          ? currentMonthLabel
          : 'All Time';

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
      {/* Executive Header & Period Filter */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-500">
            <span>Superadmin Executive Summary</span>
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
          {/* Interactive Period Switcher */}
          <div
            className="inline-flex items-center bg-[#EEEDE8] p-1 rounded-xl border border-[#E2E0D8]"
            role="tablist"
            aria-label="Dashboard breakdown period"
          >
            {(
              [
                { id: 'today', label: 'Today' },
                { id: '7d', label: '7 Days' },
                { id: 'month', label: 'This Month' },
                { id: 'all', label: 'All Time' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                role="tab"
                aria-selected={period === opt.id}
                onClick={() => setPeriod(opt.id)}
                className={cn(
                  'px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap',
                  period === opt.id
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
            onClick={() =>
              onOpenClassicSummary ? onOpenClassicSummary() : onNavigate('analytics')
            }
            className="px-3.5 py-2 rounded-xl bg-white border border-[#E2E0D8] hover:border-slate-300 text-xs font-semibold text-slate-700 hover:text-slate-950 inline-flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap"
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

      {/* Conditional Red Warning / Action Strip */}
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

      {/* SECTION 1: 4-COLUMN EXECUTIVE FINANCIAL & SALES KPI STRIP */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        {/* KPI 1: Today's Revenue */}
        <div className="bg-white border border-[#EBE9E2] rounded-2xl p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-500">Today&apos;s Revenue</span>
              <button
                type="button"
                onClick={() => onNavigate('plugin-accounting')}
                className="text-xs font-semibold text-[#0F766E] hover:text-[#115E59] inline-flex items-center gap-0.5 cursor-pointer"
              >
                <span>Details</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="text-2xl font-bold text-slate-950 tracking-tight mt-2 truncate">
              {formatAccountingPrice(analytics.combinedTodayRevenueIDR, currency)}
            </div>
            <p className="text-xs font-medium text-slate-500 mt-1">
              {analytics.todaySalesBookings} bookings · {analytics.todaySalesPax} guests today
            </p>
          </div>
          <div className="mt-4 pt-3 border-t border-[#F1EFE9] flex items-center justify-between text-xs">
            <span className="text-slate-500 font-medium">On-site POS &amp; Top-Up</span>
            <span className="font-semibold text-[#0F766E]">
              {formatCompactMoney(todayPosIDR + todayTopUpIDR + todayAddOnIDR, currency)}
            </span>
          </div>
        </div>

        {/* KPI 2: This Month Revenue */}
        <div className="bg-white border border-[#EBE9E2] rounded-2xl p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-500">
                This Month ({now.toLocaleDateString('en-US', { month: 'short' })})
              </span>
              <button
                type="button"
                onClick={() => onNavigate('reports')}
                className="text-xs font-semibold text-[#0F766E] hover:text-[#115E59] inline-flex items-center gap-0.5 cursor-pointer"
              >
                <span>Details</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="text-2xl font-bold text-slate-950 tracking-tight mt-2 truncate">
              {formatAccountingPrice(analytics.combinedThisMonthRevenueIDR, currency)}
            </div>
            <div className="flex items-center gap-1.5 mt-1 text-xs font-medium">
              {analytics.momDeltaPct !== null ? (
                <span
                  className={cn(
                    'inline-flex items-center gap-0.5 font-semibold',
                    analytics.momDeltaPct >= 0 ? 'text-emerald-700' : 'text-red-600'
                  )}
                >
                  {analytics.momDeltaPct >= 0 ? (
                    <ArrowUpRight className="h-3.5 w-3.5" />
                  ) : (
                    <ArrowDownRight className="h-3.5 w-3.5" />
                  )}
                  {analytics.momDeltaPct >= 0 ? '+' : ''}
                  {analytics.momDeltaPct.toFixed(1)}% vs last month
                </span>
              ) : (
                <span className="text-slate-500">
                  {analytics.thisMonthBookings} bookings · {analytics.thisMonthPax} guests
                </span>
              )}
            </div>
          </div>
          <div className="mt-4 pt-3 border-t border-[#F1EFE9] flex items-center justify-between text-xs">
            <span className="text-slate-500 font-medium">Daily average (MTD)</span>
            <span className="font-semibold text-slate-900">
              {formatCompactMoney(analytics.mtdDailyAvgIDR, currency)} / day
            </span>
          </div>
        </div>

        {/* KPI 3: Total Sales & AOV */}
        <div className="bg-white border border-[#EBE9E2] rounded-2xl p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-500">Gross Sales &amp; Orders</span>
              <button
                type="button"
                onClick={() => onNavigate('bookings')}
                className="text-xs font-semibold text-[#0F766E] hover:text-[#115E59] inline-flex items-center gap-0.5 cursor-pointer"
              >
                <span>Details</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="text-2xl font-bold text-slate-950 tracking-tight mt-2 truncate">
              {formatAccountingPrice(ops.totalGrossRevenueIDR, currency)}
            </div>
            <p className="text-xs font-medium text-slate-500 mt-1">
              {ops.totalBookingsCount} active · {ops.totalPaxCount} guests
              {analytics.cancelledCount > 0 ? ` · ${analytics.cancelledCount} cancelled` : ''}
            </p>
          </div>
          <div className="mt-4 pt-3 border-t border-[#F1EFE9] flex items-center justify-between text-xs">
            <span className="text-slate-500 font-medium">Avg. Order Value</span>
            <span className="font-semibold text-slate-900">
              {formatCompactMoney(analytics.avgOrderValueIDR, currency)}
            </span>
          </div>
        </div>

        {/* KPI 4: Earned (Redeemed) vs Pending Revenue */}
        <div className="bg-white border border-[#EBE9E2] rounded-2xl p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-500">Earned Revenue</span>
              <button
                type="button"
                onClick={() => onNavigate('nfc-bands')}
                className="text-xs font-semibold text-[#0F766E] hover:text-[#115E59] inline-flex items-center gap-0.5 cursor-pointer"
              >
                <span>Details</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="text-2xl font-bold text-emerald-700 tracking-tight mt-2 truncate">
              {formatAccountingPrice(ops.earnedRevenueIDR, currency)}
            </div>
            <p className="text-xs font-medium text-slate-500 mt-1">
              {analytics.recognitionRatePct.toFixed(0)}% redeemed · Pending:{' '}
              {formatCompactMoney(ops.pendingRevenueIDR, currency)}
            </p>
          </div>
          <div className="mt-4 pt-3 border-t border-[#F1EFE9] flex items-center justify-between text-xs">
            <span className="text-slate-500 font-medium">Agent Commission</span>
            <span className="font-semibold text-slate-900">
              {formatCompactMoney(analytics.totalCommissionPayableIDR, currency)}
            </span>
          </div>
        </div>
      </div>

      {/* SECTION 2: REVENUE TREND CHART (7 COLS) + SOURCE OF BOOKING (5 COLS) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Left: Sales & Revenue Trend */}
        <section className="lg:col-span-7 bg-white border border-[#EBE9E2] rounded-2xl p-5 sm:p-6 flex flex-col justify-between">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <div>
              <h2 className="text-base font-bold text-slate-950 tracking-tight">
                Sales &amp; Revenue Trend
              </h2>
              <p className="text-xs font-medium text-slate-500 mt-0.5">
                {period === 'all'
                  ? 'Last 6 months combined booking & on-site revenue'
                  : period === '7d' || period === 'today'
                    ? 'Last 7 days daily sales performance'
                    : 'Last 30 days daily sales performance'}
              </p>
            </div>

            <div className="flex items-center gap-2">
              <div className="inline-flex items-center bg-[#F3F2EE] p-0.5 rounded-lg">
                <button
                  type="button"
                  onClick={() => setChartMetric('revenue')}
                  className={cn(
                    'px-2.5 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer',
                    chartMetric === 'revenue'
                      ? 'bg-white text-slate-950 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-950'
                  )}
                >
                  Revenue
                </button>
                <button
                  type="button"
                  onClick={() => setChartMetric('bookings')}
                  className={cn(
                    'px-2.5 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer',
                    chartMetric === 'bookings'
                      ? 'bg-white text-slate-950 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-950'
                  )}
                >
                  Bookings
                </button>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('analytics')}
                className="text-xs font-semibold text-[#0F766E] hover:text-[#115E59] inline-flex items-center gap-0.5 cursor-pointer"
              >
                <span>Details</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <div className="w-full h-[230px]">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart
                data={analytics.chartSeries}
                margin={{ top: 8, right: 8, left: -12, bottom: 0 }}
              >
                <defs>
                  <linearGradient id="superadminRevGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#0F766E" stopOpacity={0.22} />
                    <stop offset="95%" stopColor="#0F766E" stopOpacity={0.01} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#EFECE6" vertical={false} />
                <XAxis
                  dataKey="label"
                  tick={{ fontSize: 11, fill: '#64748B' }}
                  axisLine={false}
                  tickLine={false}
                  minTickGap={22}
                />
                <YAxis
                  tick={{ fontSize: 11, fill: '#64748B' }}
                  axisLine={false}
                  tickLine={false}
                  tickFormatter={(v: number) =>
                    chartMetric === 'revenue' ? formatCompactMoney(v, currency) : String(v)
                  }
                />
                <Tooltip
                  content={({ active, payload, label }) => {
                    if (!active || !payload || payload.length === 0) return null;
                    const row = payload[0].payload as {
                      revenueIDR: number;
                      bookings: number;
                      pax: number;
                    };
                    return (
                      <div className="bg-slate-950 text-white rounded-xl px-3.5 py-2.5 text-xs shadow-lg space-y-1">
                        <div className="font-semibold text-slate-300">{label}</div>
                        <div className="font-bold text-sm">
                          {formatAccountingPrice(row.revenueIDR, currency)}
                        </div>
                        <div className="text-slate-300">
                          {row.bookings} bookings · {row.pax} guests
                        </div>
                      </div>
                    );
                  }}
                />
                <Area
                  type="monotone"
                  dataKey={chartMetric === 'revenue' ? 'revenueIDR' : 'bookings'}
                  stroke="#0F766E"
                  strokeWidth={2.25}
                  fill="url(#superadminRevGrad)"
                  activeDot={{ r: 4, fill: '#0F766E', stroke: '#FFFFFF', strokeWidth: 2 }}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>

          {/* Chart Summary Footer */}
          <div className="grid grid-cols-3 gap-3 pt-4 mt-4 border-t border-[#F1EFE9]">
            <div>
              <div className="text-[11px] font-semibold text-slate-500">
                Peak {period === 'all' ? 'Month' : 'Day'}
              </div>
              <div className="text-sm font-bold text-slate-950 mt-0.5 truncate">
                {analytics.peakChartPoint.revenueIDR > 0
                  ? `${analytics.peakChartPoint.label} · ${formatCompactMoney(
                      analytics.peakChartPoint.revenueIDR,
                      currency
                    )}`
                  : 'No sales yet'}
              </div>
            </div>
            <div>
              <div className="text-[11px] font-semibold text-slate-500">
                Avg / {period === 'all' ? 'Month' : 'Day'}
              </div>
              <div className="text-sm font-bold text-slate-950 mt-0.5 truncate">
                {formatCompactMoney(analytics.chartAvgRev, currency)}
              </div>
            </div>
            <div>
              <div className="text-[11px] font-semibold text-slate-500">Paid Collection</div>
              <div className="text-sm font-bold text-emerald-700 mt-0.5">
                {analytics.paymentCollectionRatePct.toFixed(0)}% collected
              </div>
            </div>
          </div>
        </section>

        {/* Right: Source of Booking */}
        <section className="lg:col-span-5 bg-white border border-[#EBE9E2] rounded-2xl p-5 sm:p-6 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-2 mb-4">
              <div>
                <h2 className="text-base font-bold text-slate-950 tracking-tight">
                  Source of Booking
                </h2>
                <p className="text-xs font-medium text-slate-500 mt-0.5">
                  {periodLabel} · {analytics.periodBookingsCount} bookings · {analytics.periodPax}{' '}
                  guests
                </p>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('bookings')}
                className="text-xs font-semibold text-[#0F766E] hover:text-[#115E59] inline-flex items-center gap-0.5 cursor-pointer"
              >
                <span>Details</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>

            {analytics.periodBookingsCount === 0 ? (
              <div className="rounded-xl bg-[#F7F6F2] px-4 py-8 text-center">
                <p className="text-sm font-semibold text-slate-700">
                  No bookings in {periodLabel.toLowerCase()}
                </p>
                <p className="text-xs text-slate-500 mt-1">
                  Switch period to &ldquo;All Time&rdquo; or create a booking to see channel share.
                </p>
              </div>
            ) : (
              <div className="space-y-4">
                {analytics.channelsOrdered.map((ch) => {
                  const Icon = ch.icon;
                  return (
                    <div key={ch.key} className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-2 min-w-0">
                          <Icon className={cn('h-3.5 w-3.5 shrink-0', ch.color)} />
                          <span className="font-semibold text-slate-900 truncate">{ch.label}</span>
                          <span className="text-slate-400 shrink-0">
                            {ch.count} ({ch.pax} pax)
                          </span>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="font-bold text-slate-950">
                            {formatCompactMoney(ch.revenueIDR, currency)}
                          </span>
                          <span className="text-slate-500 w-10 text-right">
                            {ch.sharePct.toFixed(0)}%
                          </span>
                        </div>
                      </div>
                      <div className="h-2 w-full rounded-full bg-[#F1EFE9] overflow-hidden">
                        <div
                          className={cn('h-full rounded-full transition-all', ch.barBg)}
                          style={{ width: `${Math.max(ch.count > 0 ? 4 : 0, Math.min(100, ch.sharePct))}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Named Sub-Sources Breakdown + Payout Link */}
          <div className="pt-4 mt-5 border-t border-[#F1EFE9] space-y-2.5">
            {analytics.topNamedSources.length > 0 && (
              <div>
                <div className="text-[11px] font-semibold text-slate-500 mb-1.5">
                  Top Booking Channels ({periodLabel})
                </div>
                <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs">
                  {analytics.topNamedSources.slice(0, 4).map((src) => (
                    <div
                      key={src.label}
                      className="flex items-center justify-between gap-2 min-w-0"
                    >
                      <span className="text-slate-600 truncate">{src.label}</span>
                      <span className="font-semibold text-slate-900 shrink-0">
                        {src.count} · {formatCompactMoney(src.revenueIDR, currency)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="flex items-center justify-between pt-2 text-xs">
              <button
                type="button"
                onClick={() => onNavigate('payouts')}
                className="font-semibold text-slate-600 hover:text-slate-950 inline-flex items-center gap-1 cursor-pointer"
              >
                <span>Agent &amp; Partner Payouts</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => onNavigate('users-agents')}
                className="font-semibold text-[#0F766E] hover:text-[#115E59] inline-flex items-center gap-1 cursor-pointer"
              >
                <span>Manage Agents</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </section>
      </div>

      {/* SECTION 3: MOST BOOKED PRODUCTS (7 COLS) + COMPLETE BUSINESS SUMMARY (5 COLS) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Left: Most Booked Products */}
        <section className="lg:col-span-7 bg-white border border-[#EBE9E2] rounded-2xl p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <div>
              <h2 className="text-base font-bold text-slate-950 tracking-tight">
                Most Booked Products
              </h2>
              <p className="text-xs font-medium text-slate-500 mt-0.5">
                Ranked by booking volume &amp; revenue · {periodLabel}
              </p>
            </div>

            <div className="flex items-center gap-2">
              <div className="inline-flex items-center bg-[#F3F2EE] p-0.5 rounded-lg">
                <button
                  type="button"
                  onClick={() => setProductTab('products')}
                  className={cn(
                    'px-2.5 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer',
                    productTab === 'products'
                      ? 'bg-white text-slate-950 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-950'
                  )}
                >
                  Tours &amp; Packages
                </button>
                <button
                  type="button"
                  onClick={() => setProductTab('addons')}
                  className={cn(
                    'px-2.5 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer',
                    productTab === 'addons'
                      ? 'bg-white text-slate-950 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-950'
                  )}
                >
                  Add-Ons
                </button>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('all-tours')}
                className="text-xs font-semibold text-[#0F766E] hover:text-[#115E59] inline-flex items-center gap-0.5 cursor-pointer"
              >
                <span>All Products</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {productTab === 'products' ? (
            analytics.topProducts.length === 0 ? (
              <div className="rounded-xl bg-[#F7F6F2] px-4 py-10 text-center">
                <p className="text-sm font-semibold text-slate-700">
                  No product bookings recorded in {periodLabel.toLowerCase()}
                </p>
                <button
                  type="button"
                  onClick={() => setPeriod('all')}
                  className="mt-2 text-xs font-semibold text-[#0F766E] hover:underline cursor-pointer"
                >
                  View all-time top products
                </button>
              </div>
            ) : (
              <div className="divide-y divide-[#F1EFE9]">
                <div className="grid grid-cols-12 pb-2 text-[11px] font-semibold text-slate-400">
                  <div className="col-span-6">Product</div>
                  <div className="col-span-2 text-right">Bookings</div>
                  <div className="col-span-3 text-right">Revenue</div>
                  <div className="col-span-1 text-right">Share</div>
                </div>
                {analytics.topProducts.map((item, idx) => (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => onNavigate('all-tours')}
                    className="w-full grid grid-cols-12 items-center py-3 text-left hover:bg-[#FAF9F6] -mx-2 px-2 rounded-lg transition-colors cursor-pointer group"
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
                      <div className="text-[11px] text-slate-500">{item.pax} pax</div>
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
            )
          ) : analytics.topAddOns.length === 0 ? (
            <div className="rounded-xl bg-[#F7F6F2] px-4 py-10 text-center">
              <p className="text-sm font-semibold text-slate-700">
                No add-on purchases recorded in {periodLabel.toLowerCase()}
              </p>
              <button
                type="button"
                onClick={() => onNavigate('addons')}
                className="mt-2 text-xs font-semibold text-[#0F766E] hover:underline cursor-pointer"
              >
                Manage global add-ons
              </button>
            </div>
          ) : (
            <div className="divide-y divide-[#F1EFE9]">
              <div className="grid grid-cols-12 pb-2 text-[11px] font-semibold text-slate-400">
                <div className="col-span-7">Add-On / Extra</div>
                <div className="col-span-2 text-right">Qty Sold</div>
                <div className="col-span-3 text-right">Revenue</div>
              </div>
              {analytics.topAddOns.map((ao, idx) => (
                <button
                  key={ao.key}
                  type="button"
                  onClick={() => onNavigate('addons')}
                  className="w-full grid grid-cols-12 items-center py-3 text-left hover:bg-[#FAF9F6] -mx-2 px-2 rounded-lg transition-colors cursor-pointer"
                >
                  <div className="col-span-7 flex items-center gap-2.5 min-w-0 pr-2">
                    <span className="text-xs font-bold text-slate-400 w-5 shrink-0">
                      #{idx + 1}
                    </span>
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-slate-950 truncate">{ao.name}</div>
                      <div className="text-[11px] text-slate-500">
                        In {ao.bookings} booking{ao.bookings > 1 ? 's' : ''}
                      </div>
                    </div>
                  </div>
                  <div className="col-span-2 text-right text-sm font-bold text-slate-900">
                    {ao.qty}
                  </div>
                  <div className="col-span-3 text-right text-sm font-bold text-slate-950">
                    {formatCompactMoney(ao.revenueIDR, currency)}
                  </div>
                </button>
              ))}
            </div>
          )}
        </section>

        {/* Right: Complete Business Health & Operations Summary */}
        <section className="lg:col-span-5 bg-white border border-[#EBE9E2] rounded-2xl p-5 sm:p-6">
          <div className="flex items-center justify-between gap-2 mb-3">
            <div>
              <h2 className="text-base font-bold text-slate-950 tracking-tight">
                Complete Business Summary
              </h2>
              <p className="text-xs font-medium text-slate-500 mt-0.5">
                Live breakdown across finance, bands, operations &amp; partners
              </p>
            </div>
          </div>

          <div className="divide-y divide-[#F1EFE9]">
            {/* Row 1: Payment Collection */}
            <div className="py-3 flex items-center justify-between gap-3">
              <div className="flex items-start gap-2.5 min-w-0">
                <CreditCard className="h-4 w-4 text-[#0F766E] mt-0.5 shrink-0" />
                <div className="min-w-0">
                  <div className="text-xs font-bold text-slate-950">Payment Collection</div>
                  <div className="text-xs text-slate-500 mt-0.5">
                    Paid: <span className="font-semibold text-emerald-700">{formatCompactMoney(analytics.paidRevenueIDR, currency)}</span> ({analytics.paidBookingsCount})
                    {' · '}
                    <span className={analytics.unpaidBookingsCount > 0 ? 'font-semibold text-red-600' : ''}>
                      Unpaid: {formatCompactMoney(analytics.unpaidRevenueIDR, currency)} ({analytics.unpaidBookingsCount})
                    </span>
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('bookings')}
                className="text-xs font-semibold text-[#0F766E] hover:text-[#115E59] inline-flex items-center gap-0.5 shrink-0 cursor-pointer"
              >
                <span>Details</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>

            {/* Row 2: Wristband & Cashless Fleet */}
            <div className="py-3 flex items-center justify-between gap-3">
              <div className="flex items-start gap-2.5 min-w-0">
                <Radio className="h-4 w-4 text-[#0F766E] mt-0.5 shrink-0" />
                <div className="min-w-0">
                  <div className="text-xs font-bold text-slate-950">Wristband &amp; Cashless Pool</div>
                  <div className="text-xs text-slate-500 mt-0.5">
                    {projectedActiveBands.length} active · {ops.todayRedeemedBands} redeemed today ·{' '}
                    {warehouseStats.ready} ready · {warehouseStats.cleaning} sanitize
                  </div>
                  <div className="text-[11px] font-semibold text-[#0F766E] mt-0.5">
                    Held coin liability: {ops.activeCoinsTotal.toLocaleString()} pts ({formatCompactMoney(ops.activeCoinLiabilityIDR, currency)})
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('nfc-bands')}
                className="text-xs font-semibold text-[#0F766E] hover:text-[#115E59] inline-flex items-center gap-0.5 shrink-0 cursor-pointer"
              >
                <span>Details</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>

            {/* Row 3: Departures & Field Queue */}
            <div className="py-3 flex items-center justify-between gap-3">
              <div className="flex items-start gap-2.5 min-w-0">
                <Calendar className="h-4 w-4 text-[#0F766E] mt-0.5 shrink-0" />
                <div className="min-w-0">
                  <div className="text-xs font-bold text-slate-950">Scheduled Departures</div>
                  <div className="text-xs text-slate-500 mt-0.5">
                    Today: {ops.todayArrivals.length} trips ({ops.todayGuests} pax) · Tomorrow:{' '}
                    {analytics.tomorrowBookings} trips ({analytics.tomorrowPax} pax)
                  </div>
                  {ops.allPendingBands.length > 0 && (
                    <div className="text-[11px] font-semibold text-red-600 mt-0.5">
                      {ops.allPendingBands.length} bookings still need wristband pairing
                    </div>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('schedule')}
                className="text-xs font-semibold text-[#0F766E] hover:text-[#115E59] inline-flex items-center gap-0.5 shrink-0 cursor-pointer"
              >
                <span>Details</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>

            {/* Row 4: Customers & Partner Network */}
            <div className="py-3 flex items-center justify-between gap-3">
              <div className="flex items-start gap-2.5 min-w-0">
                <Users className="h-4 w-4 text-[#0F766E] mt-0.5 shrink-0" />
                <div className="min-w-0">
                  <div className="text-xs font-bold text-slate-950">Customers &amp; Network</div>
                  <div className="text-xs text-slate-500 mt-0.5">
                    {analytics.customerCount} customers · {analytics.agentCount} travel agents ·{' '}
                    {analytics.supplierCount} suppliers · {analytics.staffCount} staff
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('users-customers')}
                className="text-xs font-semibold text-[#0F766E] hover:text-[#115E59] inline-flex items-center gap-0.5 shrink-0 cursor-pointer"
              >
                <span>Details</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>

            {/* Row 5: Catalog & Governance */}
            <div className="py-3 last:pb-0 flex items-center justify-between gap-3">
              <div className="flex items-start gap-2.5 min-w-0">
                <TrendingUp className="h-4 w-4 text-[#0F766E] mt-0.5 shrink-0" />
                <div className="min-w-0">
                  <div className="text-xs font-bold text-slate-950">Catalog &amp; Governance</div>
                  <div className="text-xs text-slate-500 mt-0.5">
                    {analytics.publishedToursCount} published of {tours.length} tours ·{' '}
                    <span className={pendingDeleteRequests.length > 0 ? 'font-semibold text-red-600' : ''}>
                      {pendingDeleteRequests.length} pending delete requests
                    </span>
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('system-logs')}
                className="text-xs font-semibold text-[#0F766E] hover:text-[#115E59] inline-flex items-center gap-0.5 shrink-0 cursor-pointer"
              >
                <span>Details</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </section>
      </div>

      {/* SECTION 4: RECENT SALES & DEPARTURE QUEUE (7 COLS) + EXECUTIVE WORKSPACE SHORTCUTS (5 COLS) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Left: Recent Bookings / Today's Departures */}
        <section className="lg:col-span-7 bg-white border border-[#EBE9E2] rounded-2xl p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <div>
              <h2 className="text-base font-bold text-slate-950 tracking-tight">
                {activityTab === 'recent' ? 'Recent Bookings' : "Today's Departure Queue"}
              </h2>
              <p className="text-xs font-medium text-slate-500 mt-0.5">
                {activityTab === 'recent'
                  ? 'Latest guest reservations across all booking sources'
                  : `${ops.todayArrivals.length} scheduled arrivals for ${todayDisplayDate}`}
              </p>
            </div>

            <div className="flex items-center gap-2">
              <div className="inline-flex items-center bg-[#F3F2EE] p-0.5 rounded-lg">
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
                  Recent Sales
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
              <div className="rounded-xl bg-[#F7F6F2] px-4 py-8 text-center text-xs text-slate-500">
                No active bookings recorded yet.
              </div>
            ) : (
              <div className="divide-y divide-[#F1EFE9]">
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
                          className="px-3 py-1.5 rounded-lg bg-[#F3F2EE] hover:bg-[#E7E5DF] text-xs font-semibold text-slate-800 cursor-pointer transition-colors"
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
            <div className="rounded-xl bg-[#F7F6F2] px-4 py-8 text-center">
              <p className="text-sm font-semibold text-slate-700">No departures scheduled today</p>
              <p className="text-xs text-slate-500 mt-1">
                {analytics.tomorrowBookings} booking{analytics.tomorrowBookings === 1 ? '' : 's'}{' '}
                scheduled for tomorrow.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-[#F1EFE9]">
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
                          : 'bg-[#F3F2EE] hover:bg-[#E7E5DF] text-slate-800'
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

        {/* Right: Quick Executive Workspace */}
        <section className="lg:col-span-5 bg-white border border-[#EBE9E2] rounded-2xl p-5 sm:p-6 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-2 mb-4">
              <div>
                <h2 className="text-base font-bold text-slate-950 tracking-tight">
                  Workspace Shortcuts
                </h2>
                <p className="text-xs font-medium text-slate-500 mt-0.5">
                  Direct access to daily operations &amp; financial tools
                </p>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('reports')}
                className="text-xs font-semibold text-[#0F766E] hover:text-[#115E59] inline-flex items-center gap-0.5 cursor-pointer"
              >
                <span>Reports</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              {quickShortcuts.map((shortcut) => {
                const Icon = shortcut.icon;
                return (
                  <button
                    key={shortcut.label}
                    type="button"
                    onClick={shortcut.onClick}
                    className="flex items-center gap-2.5 px-3.5 py-3 rounded-xl bg-[#F7F6F2] hover:bg-[#EEEDE8] text-left transition-colors cursor-pointer group"
                  >
                    <Icon className="h-4 w-4 text-slate-700 group-hover:text-[#0F766E] shrink-0 transition-colors" />
                    <span className="text-xs font-semibold text-slate-800 group-hover:text-slate-950 truncate">
                      {shortcut.label}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="mt-4 pt-3 border-t border-[#F1EFE9] flex items-center justify-between text-xs">
            <span className="text-slate-500 font-medium">
              Need deeper cohort &amp; P&amp;L analysis?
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
    </div>
  );
};

export default SuperadminBusinessDashboard;
