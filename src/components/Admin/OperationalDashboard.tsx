import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  Briefcase,
  Building2,
  Calculator,
  Calendar,
  CheckCircle2,
  ChevronRight,
  Clock,
  Coins,
  Globe,
  HeartHandshake,
  Lock,
  Map as MapIcon,
  Package,
  Radio,
  Settings,
  ShieldAlert,
  Store,
  TrendingUp,
  UserCheck,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import { Area, AreaChart, ResponsiveContainer, Tooltip } from 'recharts';
import { Booking, DeletePermissionRequest, Tour, UserProfile } from '../../types';
import { cn, formatPrice } from '../../lib/utils';
import {
  canAccessMenu,
  getOperationalToolTarget,
  getRoleDisplayLabel,
  isBossRole,
  isManagerOrBoss,
  normalizeRole,
} from '../../lib/rbac';
import {
  buildGuestWristbandSlots,
  getBookingNfcSummary,
  StoredWristbandDoc,
  useLiveBandActivity,
} from './nfcHubHelpers';
import { calculateBandRevenueShare } from '../../plugins/PluginContext';
import { isSimulatedBookingRecord } from '../../plugins/AccountingPlugin';
import { evaluateBandRecognition } from '../../lib/commissionEngine';
import {
  formatAccountingPrice,
  getDefaultAccountingCurrency,
} from './Accounting/accountingTypes';
import { classifyBookingChannel, CustomerChannelType } from './CustomerDatabaseView';

interface OperationalDashboardProps {
  bookings: Booking[];
  tours: Tour[];
  users: UserProfile[];
  wristbands: StoredWristbandDoc[];
  productsCount?: number;
  currentUserProfile?: UserProfile | null;
  pendingDeleteRequests?: DeletePermissionRequest[];
  onNavigate: (menuId: string, options?: { bookingId?: string }) => void;
}

type PeriodKey = 'today' | '7d' | '30d' | 'all';

type DetailDrawerTopic =
  | { kind: 'today_sale' }
  | { kind: 'confirmed_revenue' }
  | { kind: 'pending_revenue' }
  | { kind: 'total_revenue' }
  | { kind: 'channel_all' }
  | { kind: 'channel'; channel: CustomerChannelType }
  | { kind: 'nfc_ops' };

function toLocalYmd(d: Date = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function resolveBookingCreatedYmd(b: Booking): string {
  const raw = b.createdAt as any;
  if (raw) {
    if (typeof raw.toDate === 'function') {
      const d = raw.toDate();
      if (!Number.isNaN(d.getTime())) return toLocalYmd(d);
    } else if (typeof raw.seconds === 'number') {
      return toLocalYmd(new Date(raw.seconds * 1000));
    } else if (typeof raw === 'string') {
      const d = new Date(raw);
      if (!Number.isNaN(d.getTime())) return toLocalYmd(d);
    }
  }
  return (b.date || '').slice(0, 10);
}

const CHANNEL_CONFIG: Array<{
  id: CustomerChannelType;
  label: string;
  subtitle: string;
  icon: React.ComponentType<{ className?: string }>;
  barClass: string;
  badgeClass: string;
}> = [
  {
    id: 'website',
    label: 'Website',
    subtitle: 'Direct online checkout',
    icon: Globe,
    barClass: 'bg-emerald-600',
    badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  },
  {
    id: 'ota',
    label: 'OTA',
    subtitle: 'Viator, GYG, Klook & partners',
    icon: Building2,
    barClass: 'bg-violet-600',
    badgeClass: 'bg-violet-50 text-violet-700 border-violet-200',
  },
  {
    id: 'walkin',
    label: 'Walk-In',
    subtitle: 'POS & counter desk',
    icon: Store,
    barClass: 'bg-amber-600',
    badgeClass: 'bg-amber-50 text-amber-800 border-amber-200',
  },
  {
    id: 'agent',
    label: 'Agent',
    subtitle: 'Travel agent referrals',
    icon: UserCheck,
    barClass: 'bg-blue-600',
    badgeClass: 'bg-blue-50 text-blue-700 border-blue-200',
  },
];

export default function OperationalDashboard({
  bookings,
  tours,
  users,
  wristbands,
  productsCount = 0,
  currentUserProfile,
  pendingDeleteRequests = [],
  onNavigate,
}: OperationalDashboardProps) {
  const normRole = normalizeRole(currentUserProfile?.role, currentUserProfile?.email);
  const isBoss = isBossRole(currentUserProfile?.role, currentUserProfile?.email);
  const isMgmt = isManagerOrBoss(currentUserProfile?.role, currentUserProfile?.email);
  const currency = getDefaultAccountingCurrency();

  const todayYmd = useMemo(() => toLocalYmd(new Date()), []);
  const yesterdayYmd = useMemo(() => {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    return toLocalYmd(d);
  }, []);
  const tomorrowYmd = useMemo(() => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    return toLocalYmd(d);
  }, []);

  const [period, setPeriod] = useState<PeriodKey>('all');
  const [taskTab, setTaskTab] = useState<'today' | 'tomorrow' | 'all'>('today');
  const [detailTopic, setDetailTopic] = useState<DetailDrawerTopic | null>(null);
  const { liveLogs } = useLiveBandActivity(200);

  const todayLogs = useMemo(
    () => liveLogs.filter((l) => l.dateKey === todayYmd),
    [liveLogs, todayYmd]
  );

  const todayRefills = useMemo(() => {
    const topupLogs = todayLogs.filter((l) => {
      const a = (l.actionType || '').toUpperCase();
      return a.includes('TOPUP') || a.includes('REFILL');
    });
    const pointsTotal = topupLogs.reduce((sum, l) => sum + Math.max(0, Number(l.pointsDelta || 0)), 0);
    return { count: topupLogs.length, pointsTotal, valueIDR: pointsTotal * 1000, logs: topupLogs };
  }, [todayLogs]);

  const nonCancelledBookings = useMemo(
    () => bookings.filter((b) => b.status !== 'cancelled' && !isSimulatedBookingRecord(b)),
    [bookings]
  );

  // Enrich each booking with channel + per-band confirmed/pending breakdown once
  const enrichedBookings = useMemo(() => {
    return nonCancelledBookings.map((b) => {
      const channel = classifyBookingChannel(b);
      const createdYmd = resolveBookingCreatedYmd(b);
      const tripYmd = (b.date || '').slice(0, 10);
      const slots = buildGuestWristbandSlots(b, wristbands);
      const pax = Math.max(
        1,
        Number(b.participants?.adults || 0) + Number(b.participants?.children || 0)
      );

      let grossIDR = 0;
      let confirmedNetIDR = 0;
      let confirmedGrossIDR = 0;
      let pendingIDR = 0;
      let commissionPendingIDR = 0;
      let commissionEligibleIDR = 0;
      let redeemedBands = 0;

      for (const slot of slots) {
        const share = calculateBandRevenueShare(b, {
          bandBookingId: slot.bandBookingId,
          bandSuffix: slot.suffix,
          slotIndex: slot.slotIndex,
          slotLabel: slot.label,
          guestType: slot.guestType,
        });
        const rec = evaluateBandRecognition(b, slot);
        grossIDR += share.bandGrossIDR;
        if (rec.isRecognized) {
          redeemedBands += 1;
          confirmedGrossIDR += share.bandGrossIDR;
          confirmedNetIDR += share.bandNetIDR;
          commissionEligibleIDR += share.bandCommIDR;
        } else {
          pendingIDR += share.bandGrossIDR;
          commissionPendingIDR += share.bandCommIDR;
        }
      }

      return {
        booking: b,
        channel,
        createdYmd,
        tripYmd,
        pax,
        totalBands: slots.length,
        redeemedBands,
        grossIDR,
        confirmedNetIDR,
        confirmedGrossIDR,
        pendingIDR,
        commissionPendingIDR,
        commissionEligibleIDR,
      };
    });
  }, [nonCancelledBookings, wristbands, yesterdayYmd]);

  // Period-filtered dataset for Business Summary cards (Today's Sale always uses today)
  const periodFiltered = useMemo(() => {
    if (period === 'all') return enrichedBookings;
    const now = new Date();
    const cutoff = new Date(now);
    if (period === 'today') {
      return enrichedBookings.filter(
        (e) => e.createdYmd === todayYmd || e.tripYmd === todayYmd
      );
    }
    cutoff.setDate(cutoff.getDate() - (period === '7d' ? 6 : 29));
    const cutoffYmd = toLocalYmd(cutoff);
    return enrichedBookings.filter(
      (e) => (e.createdYmd && e.createdYmd >= cutoffYmd) || (e.tripYmd && e.tripYmd >= cutoffYmd)
    );
  }, [enrichedBookings, period, todayYmd]);

  // Business Summary Metrics
  const businessSummary = useMemo(() => {
    const todayRows = enrichedBookings.filter(
      (e) => e.createdYmd === todayYmd || e.tripYmd === todayYmd
    );
    const yesterdayRows = enrichedBookings.filter(
      (e) => e.createdYmd === yesterdayYmd || e.tripYmd === yesterdayYmd
    );

    const todaySaleGross = todayRows.reduce((s, r) => s + r.grossIDR, 0);
    const yesterdaySaleGross = yesterdayRows.reduce((s, r) => s + r.grossIDR, 0);
    const todayPax = todayRows.reduce((s, r) => s + r.pax, 0);
    const todayDeltaPct =
      yesterdaySaleGross > 0
        ? Math.round(((todaySaleGross - yesterdaySaleGross) / yesterdaySaleGross) * 100)
        : todaySaleGross > 0
        ? 100
        : 0;

    let totalGross = 0;
    let confirmedNet = 0;
    let confirmedGross = 0;
    let pendingRevenue = 0;
    let totalBands = 0;
    let redeemedBands = 0;
    let totalPax = 0;
    let commissionPending = 0;
    let commissionEligible = 0;

    const channelMap: Record<
      CustomerChannelType,
      {
        count: number;
        pax: number;
        gross: number;
        confirmed: number;
        pending: number;
        rows: typeof enrichedBookings;
      }
    > = {
      website: { count: 0, pax: 0, gross: 0, confirmed: 0, pending: 0, rows: [] },
      ota: { count: 0, pax: 0, gross: 0, confirmed: 0, pending: 0, rows: [] },
      walkin: { count: 0, pax: 0, gross: 0, confirmed: 0, pending: 0, rows: [] },
      agent: { count: 0, pax: 0, gross: 0, confirmed: 0, pending: 0, rows: [] },
    };

    for (const r of periodFiltered) {
      totalGross += r.grossIDR;
      confirmedNet += r.confirmedNetIDR;
      confirmedGross += r.confirmedGrossIDR;
      pendingRevenue += r.pendingIDR;
      totalBands += r.totalBands;
      redeemedBands += r.redeemedBands;
      totalPax += r.pax;
      commissionPending += r.commissionPendingIDR;
      commissionEligible += r.commissionEligibleIDR;

      const ch = channelMap[r.channel];
      ch.count += 1;
      ch.pax += r.pax;
      ch.gross += r.grossIDR;
      ch.confirmed += r.confirmedNetIDR;
      ch.pending += r.pendingIDR;
      ch.rows.push(r);
    }

    return {
      todayRows,
      todaySaleGross,
      todayPax,
      todayDeltaPct,
      totalGross,
      confirmedNet,
      confirmedGross,
      pendingRevenue,
      totalBands,
      redeemedBands,
      pendingBands: Math.max(0, totalBands - redeemedBands),
      totalBookings: periodFiltered.length,
      totalPax,
      avgOrderValue: periodFiltered.length > 0 ? totalGross / periodFiltered.length : 0,
      commissionPending,
      commissionEligible,
      channels: channelMap,
    };
  }, [enrichedBookings, periodFiltered, todayYmd, yesterdayYmd]);

  // Compute NFC write status for active bookings
  const bookingsWithNfc = useMemo(() => {
    return nonCancelledBookings
      .map((booking) => ({
        booking,
        summary: getBookingNfcSummary(booking, wristbands),
      }))
      .sort((a, b) => (b.booking.date || '').localeCompare(a.booking.date || ''));
  }, [nonCancelledBookings, wristbands]);

  const pendingWriteBookings = useMemo(
    () => bookingsWithNfc.filter((item) => item.summary.written < item.summary.required),
    [bookingsWithNfc]
  );

  const dueTodayPending = useMemo(
    () =>
      pendingWriteBookings.filter(
        (item) => (item.booking.date || '').slice(0, 10) === todayYmd
      ),
    [pendingWriteBookings, todayYmd]
  );

  const dueTomorrowPending = useMemo(
    () =>
      pendingWriteBookings.filter(
        (item) => (item.booking.date || '').slice(0, 10) === tomorrowYmd
      ),
    [pendingWriteBookings, tomorrowYmd]
  );

  const visibleTasks = useMemo(() => {
    if (taskTab === 'today') {
      return (dueTodayPending.length > 0 ? dueTodayPending : pendingWriteBookings).slice(0, 6);
    }
    if (taskTab === 'tomorrow') {
      return dueTomorrowPending.slice(0, 6);
    }
    return pendingWriteBookings.slice(0, 6);
  }, [taskTab, dueTodayPending, dueTomorrowPending, pendingWriteBookings]);

  const latestBookings = useMemo(() => {
    return [...nonCancelledBookings]
      .sort((a, b) => {
        const ta = a.createdAt?.seconds
          ? a.createdAt.seconds * 1000
          : new Date(a.createdAt || a.date || 0).getTime();
        const tb = b.createdAt?.seconds
          ? b.createdAt.seconds * 1000
          : new Date(b.createdAt || b.date || 0).getTime();
        return tb - ta;
      })
      .slice(0, 6);
  }, [nonCancelledBookings]);

  // 7-day sparkline points for Total Revenue card
  const sparkData = useMemo(() => {
    const days: Array<{ label: string; gross: number; confirmed: number }> = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const ymd = toLocalYmd(d);
      const matching = enrichedBookings.filter((e) => e.tripYmd === ymd || e.createdYmd === ymd);
      days.push({
        label: d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
        gross: matching.reduce((s, r) => s + r.grossIDR, 0),
        confirmed: matching.reduce((s, r) => s + r.confirmedNetIDR, 0),
      });
    }
    return days;
  }, [enrichedBookings]);

  const todayFormatted = useMemo(
    () =>
      new Date().toLocaleDateString('en-US', {
        weekday: 'long',
        month: 'short',
        day: 'numeric',
      }),
    []
  );

  const activeWristbandsCount = useMemo(
    () => wristbands.filter((w) => w.status !== 'returned').length,
    [wristbands]
  );

  const activeToursCount = useMemo(
    () => tours.filter((t) => t.status === 'published' || (t.status as string) === 'active').length,
    [tours]
  );

  // 8 Tools in 4x2 grid
  const tools = useMemo(() => {
    const list: Array<{
      key: 'booking' | 'tours' | 'products' | 'nfc' | 'accounting' | 'crm' | 'users' | 'settings';
      label: string;
      icon: React.ComponentType<{ className?: string }>;
      count?: number;
      menuId: string;
    }> = [
      {
        key: 'booking',
        label: 'Booking',
        icon: Briefcase,
        count: nonCancelledBookings.length,
        menuId: getOperationalToolTarget('booking', currentUserProfile?.role, currentUserProfile?.email),
      },
      {
        key: 'tours',
        label: 'Tours',
        icon: MapIcon,
        count: activeToursCount || tours.length,
        menuId: getOperationalToolTarget('tours', currentUserProfile?.role, currentUserProfile?.email),
      },
      {
        key: 'products',
        label: 'Products',
        icon: Package,
        count: productsCount || undefined,
        menuId: getOperationalToolTarget('products', currentUserProfile?.role, currentUserProfile?.email),
      },
      {
        key: 'nfc',
        label: 'NFC Stock & Control',
        icon: Radio,
        count: activeWristbandsCount || pendingWriteBookings.length,
        menuId: getOperationalToolTarget('nfc', currentUserProfile?.role, currentUserProfile?.email),
      },
      {
        key: 'accounting',
        label: 'Accounting',
        icon: Calculator,
        menuId: getOperationalToolTarget('accounting', currentUserProfile?.role, currentUserProfile?.email),
      },
      {
        key: 'crm',
        label: 'CRM Hub',
        icon: HeartHandshake,
        menuId: getOperationalToolTarget('crm', currentUserProfile?.role, currentUserProfile?.email),
      },
      {
        key: 'users',
        label: 'User Management',
        icon: Users,
        count: users.length || undefined,
        menuId: getOperationalToolTarget('users', currentUserProfile?.role, currentUserProfile?.email),
      },
      {
        key: 'settings',
        label: 'Settings',
        icon: Settings,
        menuId: getOperationalToolTarget('settings', currentUserProfile?.role, currentUserProfile?.email),
      },
    ];

    const firstAccessibleKey =
      list.find((t) => canAccessMenu(t.menuId, currentUserProfile))?.key || 'booking';

    return list.map((t) => ({
      ...t,
      allowed: canAccessMenu(t.menuId, currentUserProfile),
      isPrimary: t.key === firstAccessibleKey,
    }));
  }, [
    nonCancelledBookings.length,
    activeToursCount,
    tours.length,
    productsCount,
    pendingWriteBookings.length,
    activeWristbandsCount,
    users.length,
    currentUserProfile,
  ]);

  // Details drawer data resolver
  const drawerView = useMemo(() => {
    if (!detailTopic) return null;

    if (detailTopic.kind === 'today_sale') {
      return {
        title: "Today's Sale Breakdown",
        subtitle: `${todayFormatted} · ${businessSummary.todayRows.length} bookings · ${businessSummary.todayPax} pax`,
        kpis: [
          { label: "Today's Gross Sale", value: formatAccountingPrice(businessSummary.todaySaleGross, currency) },
          { label: 'Bookings Today', value: `${businessSummary.todayRows.length}` },
          { label: 'Total Guests', value: `${businessSummary.todayPax} pax` },
        ],
        rows: businessSummary.todayRows,
        valueMode: 'gross' as const,
        ctaLabel: 'Open Bookings List',
        ctaMenu: 'bookings',
      };
    }

    if (detailTopic.kind === 'confirmed_revenue') {
      const confirmedRows = periodFiltered.filter((r) => r.confirmedNetIDR > 0);
      return {
        title: 'Confirmed Revenue (Redeemed)',
        subtitle: `Recognized net revenue from ${businessSummary.redeemedBands}/${businessSummary.totalBands} redeemed bands`,
        kpis: [
          { label: 'Confirmed Net', value: formatAccountingPrice(businessSummary.confirmedNet, currency) },
          { label: 'Confirmed Gross', value: formatAccountingPrice(businessSummary.confirmedGross, currency) },
          { label: 'Eligible Comm.', value: formatAccountingPrice(businessSummary.commissionEligible, currency) },
        ],
        rows: confirmedRows,
        valueMode: 'confirmed' as const,
        ctaLabel: 'Open Accounting Ledger',
        ctaMenu: 'plugin-accounting',
      };
    }

    if (detailTopic.kind === 'pending_revenue') {
      const pendingRows = periodFiltered.filter((r) => r.pendingIDR > 0);
      return {
        title: 'Pending Revenue (Unredeemed)',
        subtitle: `${businessSummary.pendingBands} wristbands awaiting redemption on location`,
        kpis: [
          { label: 'Pending Revenue', value: formatAccountingPrice(businessSummary.pendingRevenue, currency) },
          { label: 'Unredeemed Bands', value: `${businessSummary.pendingBands}` },
          { label: 'Pending Comm.', value: formatAccountingPrice(businessSummary.commissionPending, currency) },
        ],
        rows: pendingRows,
        valueMode: 'pending' as const,
        ctaLabel: 'Open NFC & Bookings',
        ctaMenu: 'bookings',
      };
    }

    if (detailTopic.kind === 'total_revenue') {
      return {
        title: 'Total Sales & Revenue Overview',
        subtitle: `${businessSummary.totalBookings} active bookings · ${businessSummary.totalPax} total pax`,
        kpis: [
          { label: 'Total Gross Sales', value: formatAccountingPrice(businessSummary.totalGross, currency) },
          { label: 'Confirmed Net', value: formatAccountingPrice(businessSummary.confirmedNet, currency) },
          { label: 'Avg Order Value', value: formatAccountingPrice(businessSummary.avgOrderValue, currency) },
        ],
        rows: periodFiltered,
        valueMode: 'gross' as const,
        ctaLabel: 'Open Revenue Reports',
        ctaMenu: 'reports',
      };
    }

    if (detailTopic.kind === 'channel') {
      const cfg = CHANNEL_CONFIG.find((c) => c.id === detailTopic.channel)!;
      const stats = businessSummary.channels[detailTopic.channel];
      return {
        title: `${cfg.label} Channel Breakdown`,
        subtitle: `${cfg.subtitle} · ${stats.count} bookings (${stats.pax} pax)`,
        kpis: [
          { label: 'Channel Gross', value: formatAccountingPrice(stats.gross, currency) },
          { label: 'Confirmed Net', value: formatAccountingPrice(stats.confirmed, currency) },
          { label: 'Pending Revenue', value: formatAccountingPrice(stats.pending, currency) },
        ],
        rows: stats.rows,
        valueMode: 'gross' as const,
        ctaLabel: detailTopic.channel === 'agent' ? 'Open Agent Payouts' : 'Open Bookings',
        ctaMenu: detailTopic.channel === 'agent' ? 'payouts' : 'bookings',
      };
    }

    if (detailTopic.kind === 'channel_all') {
      return {
        title: 'All Booking Channels Summary',
        subtitle: 'Website, OTA, Walk-In, and Agent attribution comparison',
        kpis: [
          { label: 'Website + Walk-In', value: `${businessSummary.channels.website.count + businessSummary.channels.walkin.count}` },
          { label: 'OTA Partners', value: `${businessSummary.channels.ota.count}` },
          { label: 'Agent Referred', value: `${businessSummary.channels.agent.count}` },
        ],
        rows: periodFiltered,
        valueMode: 'gross' as const,
        ctaLabel: 'Open Customer Database',
        ctaMenu: 'users-customers',
      };
    }

    return {
      title: 'NFC Cashless & Daily Operations',
      subtitle: `${todayLogs.length} NFC scans logged today · ${activeWristbandsCount} active bands`,
      kpis: [
        { label: 'Refills Today', value: `${todayRefills.count} (+${todayRefills.pointsTotal} pts)` },
        { label: 'Refill Cash Value', value: formatAccountingPrice(todayRefills.valueIDR, currency) },
        { label: 'Writes Due Today', value: `${dueTodayPending.length}` },
      ],
      rows: dueTodayPending.map((d) => ({
        booking: d.booking,
        channel: classifyBookingChannel(d.booking),
        createdYmd: resolveBookingCreatedYmd(d.booking),
        tripYmd: (d.booking.date || '').slice(0, 10),
        pax: Math.max(1, Number(d.booking.participants?.adults || 0) + Number(d.booking.participants?.children || 0)),
        totalBands: d.summary.required,
        redeemedBands: d.summary.redeemed,
        grossIDR: Number(d.booking.totalAmount || 0),
        confirmedNetIDR: 0,
        confirmedGrossIDR: 0,
        pendingIDR: Number(d.booking.totalAmount || 0),
        commissionPendingIDR: 0,
        commissionEligibleIDR: 0,
      })),
      valueMode: 'gross' as const,
      ctaLabel: 'Open NFC Activity Log',
      ctaMenu: 'nfc-activity',
    };
  }, [
    detailTopic,
    todayFormatted,
    businessSummary,
    periodFiltered,
    currency,
    todayLogs.length,
    activeWristbandsCount,
    todayRefills,
    dueTodayPending,
  ]);

  return (
    <div className="space-y-5 tabular-nums text-left">
      {/* Pending Delete Approvals Alert for Boss & Manager */}
      {isMgmt && pendingDeleteRequests.length > 0 && (
        <div className="bg-red-50 rounded-2xl border border-red-200 px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-2xs">
          <div className="flex items-center gap-3">
            <div className="h-9 w-9 rounded-xl bg-white border border-red-200 text-red-600 flex items-center justify-center shrink-0">
              <ShieldAlert className="h-4.5 w-4.5" />
            </div>
            <div>
              <p className="text-xs font-bold text-slate-900">
                {pendingDeleteRequests.length} Delete{' '}
                {pendingDeleteRequests.length === 1 ? 'Request' : 'Requests'} Awaiting Manager Approval
              </p>
              <p className="text-[11px] text-slate-500">
                Latest: {pendingDeleteRequests[0].targetLabel} · requested by{' '}
                {pendingDeleteRequests[0].requestedByName}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('system-logs')}
            className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer shrink-0 whitespace-nowrap"
          >
            Review Approvals
          </button>
        </div>
      )}

      {/* ==================== 1. BUSINESS SUMMARY ==================== */}
      <section className="space-y-4">
        {/* Business Summary Header & Period Switcher */}
        <div className="bg-white rounded-2xl border border-[#EEF2F6] px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-2xs">
          <div className="flex items-center gap-2.5 min-w-0 flex-wrap">
            <h2 className="text-base sm:text-lg font-bold text-slate-900 tracking-tight">
              Business Summary
            </h2>
            <span className="text-[11px] font-semibold text-[#0F766E] bg-[#F0FDFA] border border-[#99F6E4] px-2.5 py-0.5 rounded-md">
              {getRoleDisplayLabel(currentUserProfile?.role, currentUserProfile?.email)}
            </span>
            <span className="text-xs text-slate-400 hidden md:inline">· {todayFormatted}</span>
          </div>

          <div className="flex items-center gap-1 bg-[#F4F6F9] p-1 rounded-xl border border-[#EEF2F6] self-start sm:self-auto">
            {(
              [
                { id: 'today', label: 'Today' },
                { id: '7d', label: '7 Days' },
                { id: '30d', label: '30 Days' },
                { id: 'all', label: 'All Time' },
              ] as Array<{ id: PeriodKey; label: string }>
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setPeriod(opt.id)}
                className={cn(
                  'px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer',
                  period === opt.id
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-500 hover:text-slate-800'
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* 4 Financial Summary Cards (2 columns on mobile, 4 on desktop; each with Details button) */}
        <div className="grid grid-cols-2 xl:grid-cols-4 gap-2.5 sm:gap-4">
          {/* Card 1: Today's Sale */}
          <div className="bg-white rounded-2xl border border-[#EEF2F6] p-3.5 sm:p-5 shadow-2xs flex flex-col justify-between gap-2.5 sm:gap-3 hover:border-slate-200 transition-colors min-w-0">
            <div className="min-w-0">
              <div className="flex items-center justify-between gap-1.5">
                <span className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-slate-400 truncate">
                  Today&apos;s Sale
                </span>
                <span
                  className={cn(
                    'text-[10px] sm:text-[11px] font-semibold px-1.5 sm:px-2 py-0.5 rounded-md shrink-0 whitespace-nowrap',
                    businessSummary.todayDeltaPct >= 0
                      ? 'bg-emerald-50 text-emerald-700'
                      : 'bg-rose-50 text-rose-700'
                  )}
                >
                  {businessSummary.todayDeltaPct >= 0 ? '↑' : '↓'}
                  {Math.abs(businessSummary.todayDeltaPct)}%
                </span>
              </div>
              <div className="text-sm sm:text-xl font-bold text-[#0F766E] tracking-tight mt-1.5 sm:mt-2 truncate">
                {formatAccountingPrice(businessSummary.todaySaleGross, currency)}
              </div>
              <p className="text-[10px] sm:text-xs text-slate-500 mt-1 truncate">
                {businessSummary.todayRows.length} bkg · {businessSummary.todayPax} pax
                <span className="hidden sm:inline"> today</span>
              </p>
            </div>
            <div className="pt-2 sm:pt-3 border-t border-[#EEF2F6] flex items-center justify-between gap-1.5">
              <span className="text-[10px] sm:text-[11px] text-slate-400 truncate">
                <span className="sm:hidden">Booked</span>
                <span className="hidden sm:inline">Gross sales booked today</span>
              </span>
              <button
                type="button"
                onClick={() => setDetailTopic({ kind: 'today_sale' })}
                className="inline-flex items-center gap-0.5 sm:gap-1 px-2 sm:px-2.5 py-1 rounded-lg bg-[#F4F6F9] hover:bg-slate-900 hover:text-white text-slate-700 text-[10px] sm:text-[11px] font-semibold transition-colors cursor-pointer shrink-0 whitespace-nowrap"
              >
                <span>Details</span>
                <ChevronRight className="h-3 w-3" />
              </button>
            </div>
          </div>

          {/* Card 2: Confirmed Revenue (Redeemed) */}
          <div className="bg-white rounded-2xl border border-[#EEF2F6] p-3.5 sm:p-5 shadow-2xs flex flex-col justify-between gap-2.5 sm:gap-3 hover:border-slate-200 transition-colors min-w-0">
            <div className="min-w-0">
              <div className="flex items-center justify-between gap-1.5">
                <span className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-slate-400 truncate">
                  <span className="sm:hidden">Confirmed</span>
                  <span className="hidden sm:inline">Confirmed Revenue</span>
                </span>
                <span className="inline-flex items-center gap-0.5 sm:gap-1 text-[10px] sm:text-[11px] font-semibold px-1.5 sm:px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 shrink-0 whitespace-nowrap">
                  <CheckCircle2 className="h-3 w-3" />
                  <span className="hidden sm:inline">Redeemed</span>
                </span>
              </div>
              <div className="text-sm sm:text-xl font-bold text-emerald-700 tracking-tight mt-1.5 sm:mt-2 truncate">
                {formatAccountingPrice(businessSummary.confirmedNet, currency)}
              </div>
              <p className="text-[10px] sm:text-xs text-slate-500 mt-1 truncate">
                {businessSummary.redeemedBands}/{businessSummary.totalBands} bands
                <span className="hidden sm:inline"> redeemed · Net after comm.</span>
              </p>
            </div>
            <div className="pt-2 sm:pt-3 border-t border-[#EEF2F6] flex items-center justify-between gap-1.5">
              <span className="text-[10px] sm:text-[11px] text-slate-400 truncate">
                <span className="sm:hidden">Net</span>
                <span className="hidden sm:inline">
                  Gross: {formatAccountingPrice(businessSummary.confirmedGross, currency)}
                </span>
              </span>
              <button
                type="button"
                onClick={() => setDetailTopic({ kind: 'confirmed_revenue' })}
                className="inline-flex items-center gap-0.5 sm:gap-1 px-2 sm:px-2.5 py-1 rounded-lg bg-[#F4F6F9] hover:bg-slate-900 hover:text-white text-slate-700 text-[10px] sm:text-[11px] font-semibold transition-colors cursor-pointer shrink-0 whitespace-nowrap"
              >
                <span>Details</span>
                <ChevronRight className="h-3 w-3" />
              </button>
            </div>
          </div>

          {/* Card 3: Pending Revenue */}
          <div className="bg-white rounded-2xl border border-[#EEF2F6] p-3.5 sm:p-5 shadow-2xs flex flex-col justify-between gap-2.5 sm:gap-3 hover:border-slate-200 transition-colors min-w-0">
            <div className="min-w-0">
              <div className="flex items-center justify-between gap-1.5">
                <span className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-slate-400 truncate">
                  <span className="sm:hidden">Pending</span>
                  <span className="hidden sm:inline">Pending Revenue</span>
                </span>
                <span className="inline-flex items-center gap-0.5 sm:gap-1 text-[10px] sm:text-[11px] font-semibold px-1.5 sm:px-2 py-0.5 rounded-md bg-red-50 text-red-700 shrink-0 whitespace-nowrap">
                  <Clock className="h-3 w-3" />
                  <span className="hidden sm:inline">Unredeemed</span>
                </span>
              </div>
              <div className="text-sm sm:text-xl font-bold text-red-600 tracking-tight mt-1.5 sm:mt-2 truncate">
                {formatAccountingPrice(businessSummary.pendingRevenue, currency)}
              </div>
              <p className="text-[10px] sm:text-xs text-slate-500 mt-1 truncate">
                {businessSummary.pendingBands} bands
                <span className="hidden sm:inline"> awaiting redemption</span>
                <span className="sm:hidden"> pending</span>
              </p>
            </div>
            <div className="pt-2 sm:pt-3 border-t border-[#EEF2F6] flex items-center justify-between gap-1.5">
              <span className="text-[10px] sm:text-[11px] text-slate-400 truncate">
                <span className="sm:hidden">Hold</span>
                <span className="hidden sm:inline">
                  Comm. hold: {formatAccountingPrice(businessSummary.commissionPending, currency)}
                </span>
              </span>
              <button
                type="button"
                onClick={() => setDetailTopic({ kind: 'pending_revenue' })}
                className="inline-flex items-center gap-0.5 sm:gap-1 px-2 sm:px-2.5 py-1 rounded-lg bg-[#F4F6F9] hover:bg-slate-900 hover:text-white text-slate-700 text-[10px] sm:text-[11px] font-semibold transition-colors cursor-pointer shrink-0 whitespace-nowrap"
              >
                <span>Details</span>
                <ChevronRight className="h-3 w-3" />
              </button>
            </div>
          </div>

          {/* Card 4: Total Revenue & Gross Volume + Mini Trend */}
          <div className="bg-white rounded-2xl border border-[#EEF2F6] p-3.5 sm:p-5 shadow-2xs flex flex-col justify-between gap-2.5 sm:gap-3 hover:border-slate-200 transition-colors min-w-0">
            <div className="min-w-0">
              <div className="flex items-center justify-between gap-1.5">
                <span className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-slate-400 truncate">
                  <span className="sm:hidden">Total Sales</span>
                  <span className="hidden sm:inline">Total Gross Sales</span>
                </span>
                <TrendingUp className="h-3.5 w-3.5 text-slate-400 shrink-0" />
              </div>
              <div className="text-sm sm:text-xl font-bold text-slate-900 tracking-tight mt-1.5 sm:mt-2 truncate">
                {formatAccountingPrice(businessSummary.totalGross, currency)}
              </div>
              <div className="h-8 sm:h-9 w-full mt-1.5">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={sparkData}>
                    <Tooltip
                      formatter={(val: any) => [
                        formatAccountingPrice(Number(val), currency),
                        'Gross',
                      ]}
                      contentStyle={{
                        backgroundColor: '#FFFFFF',
                        borderRadius: '10px',
                        border: '1px solid #E2E8F0',
                        fontSize: '11px',
                        fontWeight: 600,
                      }}
                    />
                    <Area
                      type="monotone"
                      dataKey="gross"
                      stroke="#0F766E"
                      strokeWidth={1.75}
                      fill="#0F766E"
                      fillOpacity={0.1}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </div>
            <div className="pt-2 sm:pt-3 border-t border-[#EEF2F6] flex items-center justify-between gap-1.5">
              <span className="text-[10px] sm:text-[11px] text-slate-400 truncate">
                {businessSummary.totalBookings} bkg · {businessSummary.totalPax} pax
              </span>
              <button
                type="button"
                onClick={() => setDetailTopic({ kind: 'total_revenue' })}
                className="inline-flex items-center gap-0.5 sm:gap-1 px-2 sm:px-2.5 py-1 rounded-lg bg-[#F4F6F9] hover:bg-slate-900 hover:text-white text-slate-700 text-[10px] sm:text-[11px] font-semibold transition-colors cursor-pointer shrink-0 whitespace-nowrap"
              >
                <span>Details</span>
                <ChevronRight className="h-3 w-3" />
              </button>
            </div>
          </div>
        </div>

        {/* Row 2: Booking Stats by Channel (Website, OTA, Walk-In, Agent) + NFC Cashless Card */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Booking Stats by Channel Card (8 cols) */}
          <div className="lg:col-span-8 bg-white rounded-2xl border border-[#EEF2F6] p-4 sm:p-5 shadow-2xs space-y-3.5 sm:space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-sm font-bold text-slate-900">Booking Stats by Channel</h3>
                <p className="text-xs text-slate-500 truncate">
                  Breakdown across Website, OTA, Walk-In, and Agent sources
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDetailTopic({ kind: 'channel_all' })}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#F4F6F9] hover:bg-slate-900 hover:text-white text-slate-700 text-xs font-semibold transition-colors cursor-pointer shrink-0"
              >
                <span>Details</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="grid grid-cols-2 xl:grid-cols-4 gap-2.5 sm:gap-3">
              {CHANNEL_CONFIG.map((ch) => {
                const stats = businessSummary.channels[ch.id];
                const sharePct =
                  businessSummary.totalBookings > 0
                    ? Math.round((stats.count / businessSummary.totalBookings) * 100)
                    : 0;
                const Icon = ch.icon;
                return (
                  <div
                    key={ch.id}
                    className="rounded-xl border border-[#EEF2F6] bg-[#FAFBFD] p-3 sm:p-3.5 flex flex-col justify-between gap-2.5 sm:gap-3 hover:border-slate-300 transition-colors min-w-0"
                  >
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-1.5">
                        <span
                          className={cn(
                            'inline-flex items-center gap-1 px-1.5 sm:px-2 py-0.5 rounded-md border text-[10px] sm:text-[11px] font-semibold truncate',
                            ch.badgeClass
                          )}
                        >
                          <Icon className="h-3 w-3 shrink-0" />
                          <span className="truncate">{ch.label}</span>
                        </span>
                        <span className="text-[11px] sm:text-xs font-bold text-slate-500 shrink-0">
                          {sharePct}%
                        </span>
                      </div>

                      <div className="min-w-0">
                        <div className="text-lg sm:text-xl font-bold text-slate-900 leading-tight">
                          {stats.count}{' '}
                          <span className="text-[10px] sm:text-xs font-medium text-slate-400">
                            bkg
                          </span>
                        </div>
                        <div className="text-[11px] sm:text-xs font-semibold text-slate-700 mt-0.5 truncate">
                          {formatAccountingPrice(stats.gross, currency)}
                        </div>
                      </div>

                      <div className="w-full h-1.5 bg-slate-200/70 rounded-full overflow-hidden">
                        <div
                          className={cn('h-full rounded-full transition-all', ch.barClass)}
                          style={{ width: `${Math.max(stats.count > 0 ? 6 : 0, sharePct)}%` }}
                        />
                      </div>
                    </div>

                    <div className="flex items-center justify-between pt-2 border-t border-slate-200/70">
                      <span className="text-[10px] sm:text-[11px] text-slate-400 truncate">
                        {stats.pax} pax
                      </span>
                      <button
                        type="button"
                        onClick={() => setDetailTopic({ kind: 'channel', channel: ch.id })}
                        className="text-[10px] sm:text-[11px] font-semibold text-slate-700 hover:text-[#0F766E] inline-flex items-center gap-0.5 cursor-pointer shrink-0"
                      >
                        <span>Details</span>
                        <ChevronRight className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* NFC Cashless, Refills & Queue Card (4 cols) */}
          <div className="lg:col-span-4 bg-white rounded-2xl border border-[#EEF2F6] p-5 shadow-2xs flex flex-col justify-between gap-4">
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">NFC &amp; Cashless Pulse</h3>
                  <p className="text-xs text-slate-500">Live band writes, scans &amp; refills</p>
                </div>
                <button
                  type="button"
                  onClick={() => setDetailTopic({ kind: 'nfc_ops' })}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#F4F6F9] hover:bg-slate-900 hover:text-white text-slate-700 text-[11px] font-semibold transition-colors cursor-pointer shrink-0"
                >
                  <span>Details</span>
                  <ChevronRight className="h-3 w-3" />
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div className="rounded-xl bg-[#FAFBFD] border border-[#EEF2F6] p-3">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    Writes Due Today
                  </span>
                  <div className="text-xl font-bold text-slate-900 mt-1">
                    {dueTodayPending.length}
                  </div>
                  <span className="text-[11px] text-slate-500">
                    {dueTomorrowPending.length} tomorrow
                  </span>
                </div>

                <div className="rounded-xl bg-[#FAFBFD] border border-[#EEF2F6] p-3">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    NFC Scans Today
                  </span>
                  <div className="text-xl font-bold text-slate-900 mt-1">
                    {todayLogs.length.toLocaleString()}
                  </div>
                  <span className="text-[11px] text-slate-500">
                    {activeWristbandsCount} active bands
                  </span>
                </div>
              </div>

              <div className="rounded-xl bg-[#F0FDFA] border border-[#99F6E4] px-3.5 py-2.5 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <Coins className="h-4 w-4 text-[#0F766E] shrink-0" />
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-slate-900 truncate">
                      {todayRefills.count} Band Refills Today
                    </div>
                    <div className="text-[11px] text-slate-600 truncate">
                      +{todayRefills.pointsTotal.toLocaleString()} pts (
                      {formatAccountingPrice(todayRefills.valueIDR, currency)})
                    </div>
                  </div>
                </div>
                {canAccessMenu('nfc-read', currentUserProfile) && (
                  <button
                    type="button"
                    onClick={() => onNavigate('nfc-read')}
                    className="px-2.5 py-1 rounded-lg bg-[#0F766E] hover:bg-[#115E59] text-white text-[11px] font-semibold cursor-pointer shrink-0"
                  >
                    Refill
                  </button>
                )}
              </div>
            </div>

            {isBoss && (
              <div className="pt-2 border-t border-[#EEF2F6] flex items-center justify-between text-xs">
                <span className="text-slate-500">Agent Payout Eligible</span>
                <span className="font-bold text-blue-700">
                  {formatAccountingPrice(businessSummary.commissionEligible, currency)}
                </span>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* ==================== 2. TOOLS (8-TILE GRID) ==================== */}
      <section className="bg-white rounded-2xl border border-[#EEF2F6] p-5 sm:p-6 space-y-4 shadow-2xs">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-bold text-slate-900">Tools</h2>
          {isMgmt && (
            <button
              type="button"
              onClick={() => onNavigate('system-logs')}
              className="text-xs font-medium text-slate-500 hover:text-primary flex items-center gap-1 cursor-pointer"
            >
              <span>Logs &amp; Approvals</span>
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {tools.map((tool) => {
            const Icon = tool.icon;
            return (
              <button
                key={tool.key}
                type="button"
                disabled={!tool.allowed}
                onClick={() => tool.allowed && onNavigate(tool.menuId)}
                className={cn(
                  'rounded-2xl p-4 text-left flex flex-col justify-between min-h-[100px] transition-all',
                  !tool.allowed
                    ? 'bg-[#FAFBFD] border border-[#EEF2F6] text-slate-400 opacity-60 cursor-not-allowed'
                    : tool.isPrimary
                    ? 'bg-primary hover:bg-primary-hover text-white cursor-pointer shadow-xs'
                    : 'bg-[#F4F6F8] hover:bg-slate-200/70 text-slate-900 cursor-pointer'
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={cn(
                      'text-xs sm:text-[13px] font-bold truncate',
                      tool.isPrimary && tool.allowed ? 'text-white' : 'text-slate-900'
                    )}
                  >
                    {tool.label}
                  </span>
                  {!tool.allowed && <Lock className="h-3 w-3 text-slate-400 shrink-0" />}
                </div>

                <div className="flex items-end justify-between mt-4">
                  <Icon
                    className={cn(
                      'h-4 w-4 shrink-0',
                      tool.isPrimary && tool.allowed ? 'text-white/95' : 'text-slate-700'
                    )}
                  />
                  {tool.count !== undefined && (
                    <span
                      className={cn(
                        'text-xs font-bold tabular-nums',
                        tool.isPrimary && tool.allowed ? 'text-white/90' : 'text-primary'
                      )}
                    >
                      {tool.count}
                    </span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* ==================== 3. TODAY TASK (LIST MODE) + LATEST BOOKING (LIST MODE) ==================== */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* TODAY TASK: BOOKINGS TO WRITE TO NFC */}
        <section className="bg-white rounded-[22px] border border-[#EEF2F6] p-5 sm:p-6 flex flex-col justify-between space-y-4">
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-bold text-slate-900">Today Task</h2>
                <p className="text-xs text-slate-500">Bookings waiting for NFC wristband write</p>
              </div>
              {canAccessMenu('nfc-write', currentUserProfile) && (
                <button
                  type="button"
                  onClick={() => onNavigate('nfc-write')}
                  className="text-xs font-semibold text-primary hover:text-primary-hover flex items-center gap-1 cursor-pointer shrink-0"
                >
                  <span>See More List</span>
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            {/* Underline Tabs */}
            <div className="flex items-center gap-5 border-b border-slate-100 text-xs">
              {[
                { id: 'today' as const, label: `Today (${dueTodayPending.length})` },
                { id: 'tomorrow' as const, label: `Tomorrow (${dueTomorrowPending.length})` },
                { id: 'all' as const, label: `Pending All (${pendingWriteBookings.length})` },
              ].map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTaskTab(t.id)}
                  className={cn(
                    'pb-2.5 -mb-px whitespace-nowrap cursor-pointer transition-colors',
                    taskTab === t.id
                      ? 'border-b-2 border-slate-900 text-slate-900 font-bold'
                      : 'text-slate-400 font-medium hover:text-slate-700'
                  )}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {/* List Mode Rows */}
            <div className="divide-y divide-[#EEF2F6]">
              {visibleTasks.map(({ booking, summary }) => {
                const paxCount =
                  Number(booking.participants?.adults || 0) +
                  Number(booking.participants?.children || 0);
                return (
                  <div
                    key={booking.id}
                    className="py-3 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-bold text-slate-900 truncate">
                          {booking.customerData?.fullName || 'Guest'}
                        </span>
                        <span className="text-[11px] font-mono text-slate-400 shrink-0">
                          #{booking.id.slice(-6).toUpperCase()}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500 truncate mt-0.5">
                        {booking.tourTitle || booking.packageName} · {booking.date} · {paxCount} pax
                      </p>
                    </div>

                    <div className="flex items-center gap-2.5 shrink-0">
                      <span className="text-[11px] font-semibold text-red-700 bg-red-50 px-2 py-0.5 rounded-md">
                        {summary.written}/{summary.required} Bands
                      </span>
                      {canAccessMenu('nfc-write', currentUserProfile) && (
                        <button
                          type="button"
                          onClick={() => onNavigate('nfc-write', { bookingId: booking.id })}
                          className="px-3 py-1.5 rounded-xl bg-primary hover:bg-primary-hover text-white text-xs font-semibold cursor-pointer"
                        >
                          Write
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}

              {visibleTasks.length === 0 && (
                <div className="py-10 text-center space-y-1">
                  <p className="text-xs font-semibold text-slate-700">
                    No pending NFC tasks in this view
                  </p>
                  <p className="text-[11px] text-slate-400">
                    All scheduled guest wristbands are paired or no departures match.
                  </p>
                </div>
              )}
            </div>
          </div>

          {canAccessMenu('nfc-write', currentUserProfile) && (
            <div className="pt-2 border-t border-[#EEF2F6]">
              <button
                type="button"
                onClick={() => onNavigate('nfc-write')}
                className="w-full py-2.5 rounded-xl bg-[#F4F6F8] hover:bg-slate-200/70 text-xs font-semibold text-slate-800 cursor-pointer transition-colors"
              >
                See More List ({pendingWriteBookings.length})
              </button>
            </div>
          )}
        </section>

        {/* LATEST BOOKING (LIST MODE) */}
        <section className="bg-white rounded-[22px] border border-[#EEF2F6] p-5 sm:p-6 flex flex-col justify-between space-y-4">
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-bold text-slate-900">Latest Booking</h2>
                <p className="text-xs text-slate-500">Most recent reservations across channels</p>
              </div>
              {canAccessMenu('bookings', currentUserProfile) && (
                <button
                  type="button"
                  onClick={() => onNavigate('bookings')}
                  className="text-xs font-semibold text-primary hover:text-primary-hover flex items-center gap-1 cursor-pointer shrink-0"
                >
                  <span>See More booking</span>
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <div className="divide-y divide-[#EEF2F6]">
              {latestBookings.map((b) => (
                <div
                  key={b.id}
                  className="py-3 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-bold text-slate-900 truncate">
                        {b.customerData?.fullName || 'Guest'}
                      </span>
                      <span className="text-[11px] font-mono text-slate-400 shrink-0">
                        #{b.id.slice(-6).toUpperCase()}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 truncate mt-0.5">
                      {b.tourTitle || b.packageName} · {b.date} · {b.bookingSource || 'Direct'}
                    </p>
                  </div>

                  <div className="flex items-center gap-2.5 shrink-0 text-right">
                    <span className="text-xs font-bold text-slate-900">
                      {formatPrice(Number(b.totalAmount || 0))}
                    </span>
                    <span
                      className={cn(
                        'text-[11px] font-semibold px-2 py-0.5 rounded-md capitalize',
                        b.status === 'confirmed' || b.status === 'completed'
                          ? 'bg-emerald-50 text-emerald-700'
                          : b.status === 'pending'
                          ? 'bg-red-50 text-red-700'
                          : 'bg-slate-100 text-slate-600'
                      )}
                    >
                      {b.status === 'review_required' ? 'Review' : b.status || 'Confirmed'}
                    </span>
                  </div>
                </div>
              ))}

              {latestBookings.length === 0 && (
                <div className="py-10 text-center text-xs text-slate-400">
                  No reservations recorded yet.
                </div>
              )}
            </div>
          </div>

          {canAccessMenu('bookings', currentUserProfile) && (
            <div className="pt-2 border-t border-[#EEF2F6]">
              <button
                type="button"
                onClick={() => onNavigate('bookings')}
                className="w-full py-2.5 rounded-xl bg-[#F4F6F8] hover:bg-slate-200/70 text-xs font-semibold text-slate-800 cursor-pointer transition-colors"
              >
                See More booking ({nonCancelledBookings.length})
              </button>
            </div>
          )}
        </section>
      </div>

      {/* ==================== BUSINESS SUMMARY DETAILS DRAWER ==================== */}
      {drawerView && (
        <div
          className="fixed inset-0 z-[220] bg-slate-950/45 backdrop-blur-[2px] flex justify-end"
          onClick={() => setDetailTopic(null)}
        >
          <div
            className="w-full max-w-xl bg-white h-full shadow-2xl border-l border-slate-200 flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="px-6 py-5 border-b border-slate-100 flex items-start justify-between gap-3">
              <div>
                <span className="text-[11px] font-semibold uppercase tracking-wider text-[#0F766E]">
                  Business Summary Details
                </span>
                <h3 className="text-lg font-bold text-slate-900 mt-0.5">{drawerView.title}</h3>
                <p className="text-xs text-slate-500 mt-0.5">{drawerView.subtitle}</p>
              </div>
              <button
                type="button"
                onClick={() => setDetailTopic(null)}
                className="h-8 w-8 rounded-lg border border-slate-200 text-slate-500 hover:text-slate-900 flex items-center justify-center cursor-pointer shrink-0"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* KPI Bar */}
            <div className="grid grid-cols-3 gap-2.5 px-6 py-4 bg-[#FAFBFD] border-b border-slate-100">
              {drawerView.kpis.map((kpi) => (
                <div key={kpi.label} className="rounded-xl bg-white border border-[#EEF2F6] p-3">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 block truncate">
                    {kpi.label}
                  </span>
                  <span className="text-sm font-bold text-slate-900 block mt-1 truncate">
                    {kpi.value}
                  </span>
                </div>
              ))}
            </div>

            {/* Records List */}
            <div className="flex-1 overflow-y-auto p-6 space-y-2.5">
              {drawerView.rows.length === 0 ? (
                <div className="py-14 text-center space-y-1.5">
                  <Calendar className="h-8 w-8 text-slate-300 mx-auto" />
                  <p className="text-sm font-semibold text-slate-700">No records in this segment</p>
                  <p className="text-xs text-slate-400">
                    Try switching the Business Summary period filter above.
                  </p>
                </div>
              ) : (
                <div className="divide-y divide-[#EEF2F6] border border-[#EEF2F6] rounded-xl overflow-hidden">
                  {drawerView.rows.slice(0, 50).map((row) => {
                    const chCfg = CHANNEL_CONFIG.find((c) => c.id === row.channel)!;
                    const displayVal =
                      drawerView.valueMode === 'confirmed'
                        ? row.confirmedNetIDR
                        : drawerView.valueMode === 'pending'
                        ? row.pendingIDR
                        : row.grossIDR;
                    return (
                      <div
                        key={row.booking.id}
                        className="p-3.5 bg-white hover:bg-slate-50/70 flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-bold text-slate-900 truncate">
                              {row.booking.customerData?.fullName || 'Guest'}
                            </span>
                            <span className="font-mono text-[10px] text-slate-400 shrink-0">
                              #{row.booking.id.slice(-6).toUpperCase()}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500 mt-0.5">
                            <span className="truncate max-w-[180px]">
                              {row.booking.tourTitle || row.booking.packageName || 'Booked Tour'}
                            </span>
                            <span>· {row.tripYmd || row.createdYmd}</span>
                            <span>· {row.pax} pax</span>
                            <span
                              className={cn(
                                'px-1.5 py-0.2 rounded border text-[10px] font-semibold',
                                chCfg.badgeClass
                              )}
                            >
                              {row.booking.agentName || chCfg.label}
                            </span>
                          </div>
                        </div>

                        <div className="text-right shrink-0">
                          <div className="text-xs font-bold text-slate-900">
                            {formatAccountingPrice(displayVal, currency)}
                          </div>
                          <div className="text-[10px] text-slate-500">
                            {row.redeemedBands}/{row.totalBands} redeemed
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Footer Action */}
            <div className="px-6 py-4 border-t border-slate-100 bg-white flex items-center justify-between gap-3">
              <span className="text-xs text-slate-500">
                Showing {Math.min(50, drawerView.rows.length)} of {drawerView.rows.length} records
              </span>
              {canAccessMenu(drawerView.ctaMenu, currentUserProfile) && (
                <button
                  type="button"
                  onClick={() => {
                    const target = drawerView.ctaMenu;
                    setDetailTopic(null);
                    onNavigate(target);
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer transition-colors"
                >
                  <span>{drawerView.ctaLabel}</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
