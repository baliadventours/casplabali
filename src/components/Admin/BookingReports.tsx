import React, { useState, useEffect, useMemo } from 'react';
import { db } from '../../lib/firebase';
import { collection, onSnapshot, query, limit } from 'firebase/firestore';
import { Booking, UserProfile } from '../../types';
import {
  Download,
  Calendar,
  TrendingUp,
  Clock,
  CheckCircle2,
  Percent,
  Search,
  Filter,
} from 'lucide-react';
import { cn } from '../../lib/utils';
import { escapeCsvCell } from '../../lib/security';
import {
  format,
  startOfDay,
  endOfDay,
  startOfWeek,
  endOfWeek,
  startOfMonth,
  endOfMonth,
  startOfYear,
  endOfYear,
  isWithinInterval,
  parseISO,
} from 'date-fns';
import {
  AccountingCurrency,
  formatAccountingPrice,
  getDefaultAccountingCurrency,
} from './Accounting/accountingTypes';
import { isSimulatedBookingRecord } from '../../plugins/AccountingPlugin';
import { calculateBandRevenueShare } from '../../plugins/PluginContext';
import { buildGuestWristbandSlots, StoredWristbandDoc } from './nfcHubHelpers';
import { evaluateBandRecognition } from '../../lib/commissionEngine';
import { isManagerOrBoss, normalizeRole } from '../../lib/rbac';
import EntitySearchCombobox from './EntitySearchCombobox';

interface BookingReportsProps {
  currentUserProfile: UserProfile | null;
  bookingsProp?: Booking[];
  wristbandsProp?: StoredWristbandDoc[];
}

type DatePeriod = 'all' | 'daily' | 'weekly' | 'monthly' | 'annually';

interface BookingReportRow {
  booking: Booking;
  bookingDate: string;
  customerName: string;
  tourTitle: string;
  sourceLabel: string;
  agentKey: string;
  agentName: string | null;
  totalBands: number;
  redeemedBands: number;
  totalSalesIDR: number;
  pendingIDR: number;
  redeemedGrossIDR: number;
  redeemedCommissionIDR: number;
  redeemedNetIDR: number;
  commissionPercent: number;
}

export default function BookingReports({
  currentUserProfile,
  bookingsProp,
  wristbandsProp,
}: BookingReportsProps) {
  const [localBookings, setLocalBookings] = useState<Booking[]>([]);
  const [localWristbands, setLocalWristbands] = useState<StoredWristbandDoc[]>([]);
  const [loading, setLoading] = useState(!bookingsProp);
  const [period, setPeriod] = useState<DatePeriod>('all');
  const [selectedDate, setSelectedDate] = useState<Date>(new Date());
  const [selectedAgent, setSelectedAgent] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [currency, setCurrency] = useState<AccountingCurrency>(() => getDefaultAccountingCurrency());

  const normRole = normalizeRole(currentUserProfile?.role, currentUserProfile?.email);
  const canViewAllAgents = isManagerOrBoss(currentUserProfile?.role, currentUserProfile?.email) || normRole === 'accounting';
  const isAgentRole = currentUserProfile?.role === 'agent';

  useEffect(() => {
    const onCurrChange = () => setCurrency(getDefaultAccountingCurrency());
    window.addEventListener('site-currency-changed', onCurrChange);
    return () => window.removeEventListener('site-currency-changed', onCurrChange);
  }, []);

  // Subscribe to Firestore only if props were not passed from Admin shell
  useEffect(() => {
    if (bookingsProp && wristbandsProp) {
      setLoading(false);
      return;
    }
    const unsubs: Array<() => void> = [];
    if (!bookingsProp) {
      unsubs.push(
        onSnapshot(
          collection(db, 'bookings'),
          (snap) => {
            setLocalBookings(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as Booking)));
            setLoading(false);
          },
          () => setLoading(false)
        )
      );
    }
    if (!wristbandsProp) {
      unsubs.push(
        onSnapshot(query(collection(db, 'rfid_wristbands'), limit(1500)), (snap) => {
          setLocalWristbands(
            snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<StoredWristbandDoc, 'id'>) }))
          );
        })
      );
    }
    return () => unsubs.forEach((u) => u());
  }, [bookingsProp, wristbandsProp]);

  const bookings = bookingsProp ?? localBookings;
  const wristbands = wristbandsProp ?? localWristbands;

  // Build canonical per-booking rows using the EXACT same per-band engine as AccountingPlugin
  const allRows = useMemo<BookingReportRow[]>(() => {
    const validBookings = (bookings || []).filter((b) => {
      if (b.status === 'cancelled' || isSimulatedBookingRecord(b)) return false;
      if (isAgentRole && currentUserProfile?.uid) {
        const matchesId = b.agentId === currentUserProfile.uid;
        const matchesName =
          Boolean(currentUserProfile.displayName) &&
          (b.agentName || '').toLowerCase() === currentUserProfile.displayName.toLowerCase();
        return matchesId || matchesName;
      }
      return true;
    });

    return validBookings
      .map((b) => {
        const slots = buildGuestWristbandSlots(b, wristbands);
        const totalBands = Math.max(1, slots.length);
        let totalSalesIDR = 0;
        let pendingIDR = 0;
        let redeemedGrossIDR = 0;
        let redeemedCommissionIDR = 0;
        let redeemedNetIDR = 0;
        let redeemedBands = 0;
        let commissionPercent = Number(b.agentCommissionPercent || 0);

        slots.forEach((slot) => {
          const share = calculateBandRevenueShare(b, {
            slotIndex: slot.slotIndex,
            guestType: slot.guestType,
            bandSuffix: slot.suffix,
            bandBookingId: slot.bandBookingId,
            bandCode: slot.bandCode,
            slotLabel: slot.label,
          });
          if (share.commissionPercent > 0) commissionPercent = share.commissionPercent;
          totalSalesIDR += share.bandGrossIDR;
          const rec = evaluateBandRecognition(b, slot);
          if (rec.isRecognized) {
            redeemedBands += 1;
            redeemedGrossIDR += share.bandGrossIDR;
            redeemedCommissionIDR += share.bandCommIDR;
            redeemedNetIDR += share.bandNetIDR;
          } else {
            pendingIDR += share.bandGrossIDR;
          }
        });

        const bookingDate = (b.date || '').slice(0, 10) || new Date().toISOString().split('T')[0];
        const agentName = !b.isWalkIn && b.agentName ? b.agentName.trim() : null;
        const agentKey = agentName
          ? `agent:${agentName.toLowerCase()}`
          : b.isWalkIn
          ? 'walkin'
          : 'direct';
        const sourceLabel = b.isWalkIn
          ? 'Walk-In / POS'
          : agentName
          ? agentName
          : b.bookingSource || 'Direct / Website';

        return {
          booking: b,
          bookingDate,
          customerName: b.customerData?.fullName || 'Guest Customer',
          tourTitle:
            b.tourTitle ||
            (Array.isArray(b.bookedItems) && b.bookedItems[0]?.title) ||
            'Booked Experience',
          sourceLabel,
          agentKey,
          agentName,
          totalBands,
          redeemedBands,
          totalSalesIDR,
          pendingIDR,
          redeemedGrossIDR,
          redeemedCommissionIDR,
          redeemedNetIDR,
          commissionPercent,
        };
      })
      .sort((a, b) => b.bookingDate.localeCompare(a.bookingDate));
  }, [bookings, wristbands, isAgentRole, currentUserProfile]);

  // Distinct referring agents for filter dropdown
  const agentOptions = useMemo(() => {
    const map = new Map<string, string>();
    allRows.forEach((r) => {
      if (r.agentName) map.set(r.agentKey, r.agentName);
    });
    return Array.from(map.entries()).map(([key, label]) => ({ key, label }));
  }, [allRows]);

  const filteredRows = useMemo(() => {
    let start: Date | null = null;
    let end: Date | null = null;
    if (period === 'daily') {
      start = startOfDay(selectedDate);
      end = endOfDay(selectedDate);
    } else if (period === 'weekly') {
      start = startOfWeek(selectedDate);
      end = endOfWeek(selectedDate);
    } else if (period === 'monthly') {
      start = startOfMonth(selectedDate);
      end = endOfMonth(selectedDate);
    } else if (period === 'annually') {
      start = startOfYear(selectedDate);
      end = endOfYear(selectedDate);
    }

    const q = searchQuery.trim().toLowerCase();

    return allRows.filter((r) => {
      if (start && end) {
        try {
          const parsed = parseISO(r.bookingDate);
          if (!isWithinInterval(parsed, { start, end })) return false;
        } catch {
          return false;
        }
      }
      if (selectedAgent !== 'all') {
        if (selectedAgent === 'direct_only' && (r.agentName || r.booking.isWalkIn)) return false;
        else if (selectedAgent === 'walkin_only' && !r.booking.isWalkIn) return false;
        else if (selectedAgent === 'agents_only' && !r.agentName) return false;
        else if (selectedAgent.startsWith('agent:') && r.agentKey !== selectedAgent) return false;
      }
      if (q) {
        const hay = `${r.booking.id} ${r.customerName} ${r.tourTitle} ${r.sourceLabel} ${r.bookingDate}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [allRows, period, selectedDate, selectedAgent, searchQuery]);

  const stats = useMemo(() => {
    return filteredRows.reduce(
      (acc, r) => {
        acc.totalSalesIDR += r.totalSalesIDR;
        acc.pendingIDR += r.pendingIDR;
        acc.redeemedGrossIDR += r.redeemedGrossIDR;
        acc.redeemedCommissionIDR += r.redeemedCommissionIDR;
        acc.redeemedNetIDR += r.redeemedNetIDR;
        acc.totalBands += r.totalBands;
        acc.redeemedBands += r.redeemedBands;
        acc.pendingBands += r.totalBands - r.redeemedBands;
        return acc;
      },
      {
        totalSalesIDR: 0,
        pendingIDR: 0,
        redeemedGrossIDR: 0,
        redeemedCommissionIDR: 0,
        redeemedNetIDR: 0,
        totalBands: 0,
        redeemedBands: 0,
        pendingBands: 0,
      }
    );
  }, [filteredRows]);

  const exportCSV = () => {
    const headers = [
      'Booking ID',
      'Trip Date',
      'Guest Name',
      'Tour / Product',
      'Source / Agent',
      'Bands Redeemed',
      'Total Bands',
      'Total Sale (IDR)',
      'Pending Revenue (IDR)',
      'Agent Commission (IDR)',
      'Net Revenue Redeemed (IDR)',
    ];
    const rows = filteredRows.map((r) => [
      r.booking.id,
      r.bookingDate,
      r.customerName,
      r.tourTitle,
      r.sourceLabel,
      r.redeemedBands,
      r.totalBands,
      r.totalSalesIDR,
      r.pendingIDR,
      r.redeemedCommissionIDR,
      r.redeemedNetIDR,
    ]);
    const csvContent = [
      headers.map(escapeCsvCell).join(','),
      ...rows.map((row) => row.map(escapeCsvCell).join(',')),
    ].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute(
      'download',
      `Caspla_Revenue_Report_${period}_${format(new Date(), 'yyyy-MM-dd')}.csv`
    );
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  if (loading) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-12 flex flex-col items-center justify-center gap-3">
        <div className="h-6 w-6 rounded-full border-2 border-slate-200 border-t-slate-900 animate-spin" />
        <p className="text-xs font-medium text-slate-500">Syncing live revenue data...</p>
      </div>
    );
  }

  return (
    <div className="space-y-5 font-sans text-slate-900">
      {/* Header & Controls Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900 tracking-tight">
            Revenue &amp; Settlement Reports
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Synced live with Accounting Ledger · Net Revenue reflects redeemed bands only
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Period Switcher */}
          <div className="inline-flex bg-slate-100 p-0.5 rounded-lg border border-slate-200/80">
            {(
              [
                { id: 'all', label: 'All Time' },
                { id: 'daily', label: 'Daily' },
                { id: 'weekly', label: 'Weekly' },
                { id: 'monthly', label: 'Monthly' },
                { id: 'annually', label: 'Annual' },
              ] as const
            ).map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setPeriod(p.id)}
                className={cn(
                  'px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer',
                  period === p.id
                    ? 'bg-white text-slate-900 font-semibold shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                )}
              >
                {p.label}
              </button>
            ))}
          </div>

          {/* Currency Toggle */}
          <div className="inline-flex bg-slate-100 p-0.5 rounded-lg border border-slate-200/80">
            {(['IDR', 'USD'] as const).map((curr) => (
              <button
                key={curr}
                type="button"
                onClick={() => setCurrency(curr)}
                className={cn(
                  'px-2.5 py-1 rounded-md text-xs font-medium tabular-nums transition-colors cursor-pointer',
                  currency === curr
                    ? 'bg-white text-slate-900 font-semibold shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                )}
              >
                {curr}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={exportCSV}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-medium transition-colors cursor-pointer"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Export CSV</span>
          </button>
        </div>
      </div>

      {/* Filters Strip */}
      <div className="bg-white border border-slate-200 rounded-xl p-3 flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search guest, booking ID, tour, or agent..."
            className="w-full pl-8 pr-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-slate-900 outline-none transition-colors"
          />
        </div>

        {period !== 'all' && (
          <div className="flex items-center gap-2">
            <Calendar className="h-3.5 w-3.5 text-slate-400" />
            <input
              type="date"
              value={format(selectedDate, 'yyyy-MM-dd')}
              onChange={(e) => e.target.value && setSelectedDate(parseISO(e.target.value))}
              className="px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs font-medium text-slate-800 focus:bg-white focus:border-slate-900 outline-none tabular-nums"
            />
          </div>
        )}

        {canViewAllAgents && (
          <div className="flex items-center gap-2 w-full sm:w-64">
            <Filter className="h-3.5 w-3.5 text-slate-400 shrink-0" />
            <EntitySearchCombobox
              size="xs"
              options={[
                { id: 'all', label: 'All Channels & Agents', category: 'Channel' },
                { id: 'agents_only', label: 'Agent-Referred Only', category: 'Channel' },
                { id: 'direct_only', label: 'Direct / Website Only', category: 'Channel' },
                { id: 'walkin_only', label: 'Walk-In / POS Only', category: 'Channel' },
                ...agentOptions.map((a) => ({
                  id: a.key,
                  label: a.label,
                  category: 'Agent',
                  keywords: `agent ${a.label}`,
                })),
              ]}
              value={selectedAgent === 'all' ? '' : selectedAgent}
              placeholder="Search channel or existing agent..."
              emptyLabel="No matching agent or channel"
              onSelect={(opt) => setSelectedAgent(opt && opt.id !== 'all' ? opt.id : 'all')}
              inputClassName="bg-slate-50 border-slate-200 focus:bg-white focus:border-slate-900"
            />
          </div>
        )}
      </div>

      {/* 4 Reconciled KPI Cards (Zero fake trends — 100% live DB totals) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-500">Total Sales (Pipeline)</span>
            <TrendingUp className="h-4 w-4 text-slate-400" />
          </div>
          <p className="mt-2 text-xl font-bold text-slate-900 tabular-nums">
            {formatAccountingPrice(stats.totalSalesIDR, currency)}
          </p>
          <p className="mt-1 text-xs text-slate-500 tabular-nums">
            {filteredRows.length} {filteredRows.length === 1 ? 'booking' : 'bookings'} · {stats.totalBands} bands
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-500">Pending Revenue</span>
            <Clock className="h-4 w-4 text-amber-600" />
          </div>
          <p className="mt-2 text-xl font-bold text-amber-700 tabular-nums">
            {formatAccountingPrice(stats.pendingIDR, currency)}
          </p>
          <p className="mt-1 text-xs text-slate-500 tabular-nums">
            {stats.pendingBands} unredeemed {stats.pendingBands === 1 ? 'band' : 'bands'}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-500">Agent Commissions</span>
            <Percent className="h-4 w-4 text-slate-400" />
          </div>
          <p className="mt-2 text-xl font-bold text-slate-900 tabular-nums">
            {formatAccountingPrice(stats.redeemedCommissionIDR, currency)}
          </p>
          <p className="mt-1 text-xs text-slate-500 tabular-nums">
            Earned on redeemed bands
          </p>
        </div>

        <div className="bg-white border border-slate-900 rounded-xl p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-700">Net Revenue (Redeemed)</span>
            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
          </div>
          <p className="mt-2 text-xl font-bold text-emerald-700 tabular-nums">
            {formatAccountingPrice(stats.redeemedNetIDR, currency)}
          </p>
          <p className="mt-1 text-xs text-slate-500 tabular-nums">
            {stats.redeemedBands}/{stats.totalBands} bands redeemed
          </p>
        </div>
      </div>

      {/* Reconciled Booking Settlement Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-semibold text-slate-900">Booking Settlement Breakdown</h3>
            <p className="text-[11px] text-slate-500">
              Each row reflects exact per-band redemption status synced with Accounting &amp; NFC Stock
            </p>
          </div>
          <span className="text-xs font-medium text-slate-500 tabular-nums">
            {filteredRows.length} {filteredRows.length === 1 ? 'record' : 'records'}
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs tabular-nums">
            <thead>
              <tr className="bg-slate-50/80 border-b border-slate-200 text-[11px] font-medium text-slate-500">
                <th className="py-2.5 px-4">Guest &amp; Experience</th>
                <th className="py-2.5 px-3">Date</th>
                <th className="py-2.5 px-3">Channel / Agent</th>
                <th className="py-2.5 px-3 text-center">Bands</th>
                <th className="py-2.5 px-3 text-right">Total Sale</th>
                <th className="py-2.5 px-3 text-right">Pending Rev</th>
                <th className="py-2.5 px-3 text-right">Agent Comm</th>
                <th className="py-2.5 px-4 text-right">Net Revenue</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredRows.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-12 text-center text-slate-400 text-xs">
                    No bookings match the selected date range or channel filter.
                  </td>
                </tr>
              ) : (
                filteredRows.map((row) => (
                  <tr key={row.booking.id} className="hover:bg-slate-50/70 transition-colors">
                    <td className="py-3 px-4">
                      <p className="font-semibold text-slate-900 leading-tight">{row.customerName}</p>
                      <p className="text-[11px] text-slate-500 truncate max-w-[220px] mt-0.5">
                        {row.tourTitle} · #{row.booking.id.slice(-6).toUpperCase()}
                      </p>
                    </td>
                    <td className="py-3 px-3 text-slate-600 whitespace-nowrap">{row.bookingDate}</td>
                    <td className="py-3 px-3">
                      <span
                        className={cn(
                          'inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-medium border',
                          row.agentName
                            ? 'bg-slate-100 text-slate-800 border-slate-200'
                            : 'bg-white text-slate-600 border-slate-200'
                        )}
                      >
                        {row.sourceLabel}
                      </span>
                    </td>
                    <td className="py-3 px-3 text-center whitespace-nowrap">
                      <span
                        className={cn(
                          'inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-semibold',
                          row.redeemedBands === row.totalBands
                            ? 'bg-emerald-50 text-emerald-700'
                            : row.redeemedBands > 0
                            ? 'bg-amber-50 text-amber-700'
                            : 'bg-slate-100 text-slate-600'
                        )}
                      >
                        {row.redeemedBands}/{row.totalBands}
                      </span>
                    </td>
                    <td className="py-3 px-3 text-right font-medium text-slate-900 whitespace-nowrap">
                      {formatAccountingPrice(row.totalSalesIDR, currency)}
                    </td>
                    <td className="py-3 px-3 text-right text-amber-700 whitespace-nowrap">
                      {row.pendingIDR > 0 ? formatAccountingPrice(row.pendingIDR, currency) : '—'}
                    </td>
                    <td className="py-3 px-3 text-right text-slate-600 whitespace-nowrap">
                      {row.redeemedCommissionIDR > 0
                        ? `-${formatAccountingPrice(row.redeemedCommissionIDR, currency)}`
                        : '—'}
                    </td>
                    <td className="py-3 px-4 text-right font-semibold text-emerald-700 whitespace-nowrap">
                      {formatAccountingPrice(row.redeemedNetIDR, currency)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
            {filteredRows.length > 0 && (
              <tfoot>
                <tr className="bg-slate-50 border-t border-slate-200 font-semibold text-xs">
                  <td colSpan={4} className="py-2.5 px-4 text-right text-slate-600">
                    Total ({filteredRows.length} bookings · {stats.redeemedBands}/{stats.totalBands} bands redeemed)
                  </td>
                  <td className="py-2.5 px-3 text-right text-slate-900 whitespace-nowrap">
                    {formatAccountingPrice(stats.totalSalesIDR, currency)}
                  </td>
                  <td className="py-2.5 px-3 text-right text-amber-700 whitespace-nowrap">
                    {formatAccountingPrice(stats.pendingIDR, currency)}
                  </td>
                  <td className="py-2.5 px-3 text-right text-slate-700 whitespace-nowrap">
                    {stats.redeemedCommissionIDR > 0
                      ? `-${formatAccountingPrice(stats.redeemedCommissionIDR, currency)}`
                      : '—'}
                  </td>
                  <td className="py-2.5 px-4 text-right text-emerald-700 whitespace-nowrap">
                    {formatAccountingPrice(stats.redeemedNetIDR, currency)}
                  </td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>
    </div>
  );
}
