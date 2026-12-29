import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  Calendar,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Coins,
  Download,
  QrCode,
  Radio,
  RefreshCw,
  Search,
  Sparkles,
  Users,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { cn } from '../../lib/utils';
import { escapeCsvCell } from '../../lib/security';
import {
  fetchNfcScansForDateRange,
  getNfcDateKey,
  getNfcMonthKey,
  LiveTerminalLogItem,
} from './nfcHubHelpers';

interface NfcScanActivityViewProps {
  onOpenBandInReader?: (bandBookingIdOrUid: string) => void;
  defaultView?: 'date' | 'month';
}

const PAGE_SIZE = 50;

function shiftDateKey(dateKey: string, deltaDays: number): string {
  const d = new Date(`${dateKey}T12:00:00`);
  if (Number.isNaN(d.getTime())) return getNfcDateKey();
  d.setDate(d.getDate() + deltaDays);
  return getNfcDateKey(d);
}

function shiftMonthKey(monthKey: string, deltaMonths: number): string {
  const [yStr, mStr] = monthKey.split('-');
  const y = Number(yStr) || new Date().getFullYear();
  const m = (Number(mStr) || 1) - 1;
  const d = new Date(y, m + deltaMonths, 15);
  return getNfcMonthKey(d);
}

function getMonthBounds(monthKey: string): {
  startKey: string;
  endKey: string;
  daysInMonth: number;
  label: string;
} {
  const [yStr, mStr] = monthKey.split('-');
  const y = Number(yStr) || new Date().getFullYear();
  const m = Number(mStr) || 1;
  const daysInMonth = new Date(y, m, 0).getDate();
  const mm = String(m).padStart(2, '0');
  const label = new Date(y, m - 1, 1).toLocaleDateString('en-US', {
    month: 'long',
    year: 'numeric',
  });
  return {
    startKey: `${y}-${mm}-01`,
    endKey: `${y}-${mm}-${String(daysInMonth).padStart(2, '0')}`,
    daysInMonth,
    label,
  };
}

function classifyScanAction(actionType: string): 'write' | 'redeem' | 'purchase' | 'topup' | 'withdraw' | 'other' {
  const u = (actionType || '').toUpperCase();
  if (u.includes('ENCODED') || u.includes('WRITE')) return 'write';
  if (u.includes('REDEEM') || u.includes('GATE') || u.includes('FASTBOAT')) return 'redeem';
  if (u.includes('WITHDRAW')) return 'withdraw';
  if (u.includes('TOPUP') || u.includes('GT_CODE')) return 'topup';
  if (u.includes('PURCHASE') || u.includes('DEDUCT') || u.includes('PRODUCT')) return 'purchase';
  return 'other';
}

export default function NfcScanActivityView({
  onOpenBandInReader,
  defaultView = 'date',
}: NfcScanActivityViewProps) {
  const [viewMode, setViewMode] = useState<'date' | 'month'>(defaultView);
  const [selectedDate, setSelectedDate] = useState<string>(() => getNfcDateKey());
  const [selectedMonth, setSelectedMonth] = useState<string>(() => getNfcMonthKey());

  const [scans, setScans] = useState<LiveTerminalLogItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [actionFilter, setActionFilter] = useState<
    'all' | 'write' | 'redeem' | 'purchase' | 'topup' | 'withdraw'
  >('all');
  const [page, setPage] = useState(1);

  const loadRange = async () => {
    setLoading(true);
    try {
      if (viewMode === 'date') {
        const items = await fetchNfcScansForDateRange(selectedDate, selectedDate, 2500);
        setScans(items);
      } else {
        const { startKey, endKey } = getMonthBounds(selectedMonth);
        const items = await fetchNfcScansForDateRange(startKey, endKey, 5000);
        setScans(items);
      }
      setPage(1);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadRange();
  }, [viewMode, selectedDate, selectedMonth]);

  const metrics = useMemo(() => {
    let writes = 0;
    let redeems = 0;
    let purchases = 0;
    let topups = 0;
    let withdrawals = 0;
    const uniqueBands = new Set<string>();

    for (const s of scans) {
      const kind = classifyScanAction(s.actionType);
      if (kind === 'write') writes++;
      else if (kind === 'redeem') redeems++;
      else if (kind === 'purchase') purchases++;
      else if (kind === 'topup') topups++;
      else if (kind === 'withdraw') withdrawals++;
      const key = s.bandBookingId || s.uid || s.bookingId;
      if (key) uniqueBands.add(key);
    }

    return {
      total: scans.length,
      writes,
      redeems,
      purchases,
      topups,
      withdrawals,
      uniqueBands: uniqueBands.size,
    };
  }, [scans]);

  // Date view hourly breakdown (00:00 - 23:00)
  const hourlyChartData = useMemo(() => {
    if (viewMode !== 'date') return [];
    const buckets = Array.from({ length: 24 }, (_, hour) => ({
      hour: `${String(hour).padStart(2, '0')}:00`,
      shortHour: `${String(hour).padStart(2, '0')}`,
      total: 0,
      redeems: 0,
      writes: 0,
    }));

    for (const s of scans) {
      const d = new Date(s.timestamp);
      if (Number.isNaN(d.getTime())) continue;
      const h = d.getHours();
      if (buckets[h]) {
        buckets[h].total += 1;
        const kind = classifyScanAction(s.actionType);
        if (kind === 'redeem') buckets[h].redeems += 1;
        if (kind === 'write') buckets[h].writes += 1;
      }
    }
    return buckets;
  }, [scans, viewMode]);

  const peakHourLabel = useMemo(() => {
    if (hourlyChartData.length === 0) return '-';
    let best = hourlyChartData[0];
    for (const row of hourlyChartData) {
      if (row.total > best.total) best = row;
    }
    return best.total > 0 ? `${best.hour} (${best.total})` : 'No scans';
  }, [hourlyChartData]);

  // Monthly view daily breakdown (Day 1..N)
  const monthlyDailyRows = useMemo(() => {
    if (viewMode !== 'month') return [];
    const { daysInMonth } = getMonthBounds(selectedMonth);
    const map: Record<
      string,
      {
        dateKey: string;
        dayLabel: string;
        total: number;
        writes: number;
        redeems: number;
        purchases: number;
        topups: number;
        uniqueCount: number;
        bands: Set<string>;
      }
    > = {};

    for (let day = 1; day <= daysInMonth; day++) {
      const dd = String(day).padStart(2, '0');
      const key = `${selectedMonth}-${dd}`;
      map[key] = {
        dateKey: key,
        dayLabel: String(day),
        total: 0,
        writes: 0,
        redeems: 0,
        purchases: 0,
        topups: 0,
        uniqueCount: 0,
        bands: new Set<string>(),
      };
    }

    for (const s of scans) {
      const bucket = map[s.dateKey];
      if (!bucket) continue;
      bucket.total += 1;
      const kind = classifyScanAction(s.actionType);
      if (kind === 'write') bucket.writes += 1;
      else if (kind === 'redeem') bucket.redeems += 1;
      else if (kind === 'purchase') bucket.purchases += 1;
      else if (kind === 'topup') bucket.topups += 1;
      const bKey = s.bandBookingId || s.uid || s.bookingId;
      if (bKey) bucket.bands.add(bKey);
    }

    return Object.values(map).map((row) => ({
      dateKey: row.dateKey,
      dayLabel: row.dayLabel,
      total: row.total,
      writes: row.writes,
      redeems: row.redeems,
      purchases: row.purchases,
      topups: row.topups,
      uniqueCount: row.bands.size,
    }));
  }, [scans, viewMode, selectedMonth]);

  const filteredScans = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return scans.filter((s) => {
      if (actionFilter !== 'all' && classifyScanAction(s.actionType) !== actionFilter) {
        return false;
      }
      if (!q) return true;
      return (
        (s.guestName || '').toLowerCase().includes(q) ||
        (s.uid || '').toLowerCase().includes(q) ||
        (s.bandBookingId || '').toLowerCase().includes(q) ||
        (s.bookingId || '').toLowerCase().includes(q) ||
        (s.title || '').toLowerCase().includes(q) ||
        (s.staffName || '').toLowerCase().includes(q)
      );
    });
  }, [scans, searchQuery, actionFilter]);

  const totalPages = Math.max(1, Math.ceil(filteredScans.length / PAGE_SIZE));
  const pagedScans = useMemo(() => {
    const safePage = Math.min(page, totalPages);
    const start = (safePage - 1) * PAGE_SIZE;
    return filteredScans.slice(start, start + PAGE_SIZE);
  }, [filteredScans, page, totalPages]);

  const exportCsv = () => {
    const rows = [
      ['Timestamp', 'Date', 'Band ID', 'Band Code', 'Guest', 'Action', 'Title', 'Points Delta', 'Staff'],
      ...filteredScans.map((s) => [
        s.timestamp,
        s.dateKey,
        s.uid,
        s.bandBookingId || s.bookingId || '',
        s.guestName || '',
        s.actionType,
        s.title,
        String(s.pointsDelta ?? 0),
        s.staffName || '',
      ]),
    ];
    const csv = rows
      .map((r) => r.map(escapeCsvCell).join(','))
      .join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download =
      viewMode === 'date'
        ? `caspla-nfc-scans-${selectedDate}.csv`
        : `caspla-nfc-scans-${selectedMonth}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const capacityPercent =
    viewMode === 'date'
      ? Math.min(100, Math.round((metrics.total / 1000) * 100))
      : Math.min(
          100,
          Math.round(
            (metrics.total / (1000 * getMonthBounds(selectedMonth).daysInMonth)) * 100
          )
        );

  return (
    <div className="space-y-5 tabular-nums text-left">
      {/* Header Controls Card */}
      <div className="bg-white rounded-2xl border border-[#EEF2F6] p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <h2 className="text-base sm:text-lg font-bold text-slate-900">
              NFC Scan Throughput &amp; Activity
            </h2>
            <span className="text-[11px] font-semibold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-md">
              1,000+ scans/day ready
            </span>
          </div>
          <p className="text-xs text-slate-500">
            Inspect daily hourly peaks or monthly scan trends across all piers &amp; checkpoints.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Date vs Month View Switch */}
          <div className="inline-flex rounded-xl bg-[#F4F5F7] p-1 border border-[#EEF2F6]">
            <button
              type="button"
              onClick={() => setViewMode('date')}
              className={cn(
                'px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors',
                viewMode === 'date'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-500 hover:text-slate-900'
              )}
            >
              <Calendar className="h-3.5 w-3.5" />
              <span>Date View</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('month')}
              className={cn(
                'px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors',
                viewMode === 'month'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-500 hover:text-slate-900'
              )}
            >
              <CalendarDays className="h-3.5 w-3.5" />
              <span>Monthly View</span>
            </button>
          </div>

          {/* Date or Month Picker */}
          {viewMode === 'date' ? (
            <div className="flex items-center gap-1 bg-[#FAFBFD] border border-[#EEF2F6] rounded-xl px-1.5 py-1">
              <button
                type="button"
                onClick={() => setSelectedDate((d) => shiftDateKey(d, -1))}
                className="h-7 w-7 rounded-lg hover:bg-slate-200/60 flex items-center justify-center text-slate-600 cursor-pointer"
                title="Previous day"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <input
                type="date"
                value={selectedDate}
                onChange={(e) => e.target.value && setSelectedDate(e.target.value)}
                className="bg-transparent text-xs font-semibold text-slate-900 px-1.5 outline-none"
              />
              <button
                type="button"
                onClick={() => setSelectedDate((d) => shiftDateKey(d, 1))}
                className="h-7 w-7 rounded-lg hover:bg-slate-200/60 flex items-center justify-center text-slate-600 cursor-pointer"
                title="Next day"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-1 bg-[#FAFBFD] border border-[#EEF2F6] rounded-xl px-1.5 py-1">
              <button
                type="button"
                onClick={() => setSelectedMonth((m) => shiftMonthKey(m, -1))}
                className="h-7 w-7 rounded-lg hover:bg-slate-200/60 flex items-center justify-center text-slate-600 cursor-pointer"
                title="Previous month"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <input
                type="month"
                value={selectedMonth}
                onChange={(e) => e.target.value && setSelectedMonth(e.target.value)}
                className="bg-transparent text-xs font-semibold text-slate-900 px-1.5 outline-none"
              />
              <button
                type="button"
                onClick={() => setSelectedMonth((m) => shiftMonthKey(m, 1))}
                className="h-7 w-7 rounded-lg hover:bg-slate-200/60 flex items-center justify-center text-slate-600 cursor-pointer"
                title="Next month"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={loadRange}
            disabled={loading}
            className="h-9 px-3 rounded-xl bg-[#FAFBFD] border border-[#EEF2F6] hover:bg-slate-100 text-xs font-semibold text-slate-700 flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
            <span>Refresh</span>
          </button>

          <button
            type="button"
            onClick={exportCsv}
            disabled={filteredScans.length === 0}
            className="h-9 px-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
          >
            <Download className="h-3.5 w-3.5" />
            <span>CSV</span>
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 sm:gap-4">
        <div className="bg-white rounded-2xl border border-[#EEF2F6] p-4">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Total Scans</span>
            <Radio className="h-4 w-4 text-primary" />
          </div>
          <p className="text-2xl font-bold text-slate-900 mt-1.5">
            {metrics.total.toLocaleString()}
          </p>
          <p className="text-[11px] text-slate-400 mt-1">
            {viewMode === 'date'
              ? `${capacityPercent}% of 1,000/day load`
              : `${getMonthBounds(selectedMonth).label}`}
          </p>
        </div>

        <div className="bg-white rounded-2xl border border-[#EEF2F6] p-4">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Redeems &amp; Gates</span>
            <QrCode className="h-4 w-4 text-emerald-600" />
          </div>
          <p className="text-2xl font-bold text-slate-900 mt-1.5">
            {metrics.redeems.toLocaleString()}
          </p>
          <p className="text-[11px] text-slate-400 mt-1">Boat + tour redemptions</p>
        </div>

        <div className="bg-white rounded-2xl border border-[#EEF2F6] p-4">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Bands Written</span>
            <Sparkles className="h-4 w-4 text-sky-600" />
          </div>
          <p className="text-2xl font-bold text-slate-900 mt-1.5">
            {metrics.writes.toLocaleString()}
          </p>
          <p className="text-[11px] text-slate-400 mt-1">Encoded wristbands</p>
        </div>

        <div className="bg-white rounded-2xl border border-[#EEF2F6] p-4">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Points &amp; Extras</span>
            <Coins className="h-4 w-4 text-amber-600" />
          </div>
          <p className="text-2xl font-bold text-slate-900 mt-1.5">
            {(metrics.topups + metrics.purchases + metrics.withdrawals).toLocaleString()}
          </p>
          <p className="text-[11px] text-slate-400 mt-1">
            +{metrics.topups} top-up · {metrics.purchases} spend
          </p>
        </div>

        <div className="bg-white rounded-2xl border border-[#EEF2F6] p-4 col-span-2 lg:col-span-1">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>{viewMode === 'date' ? 'Peak Hour' : 'Unique Bands'}</span>
            {viewMode === 'date' ? (
              <Activity className="h-4 w-4 text-primary" />
            ) : (
              <Users className="h-4 w-4 text-primary" />
            )}
          </div>
          <p className="text-lg sm:text-xl font-bold text-slate-900 mt-2 truncate">
            {viewMode === 'date' ? peakHourLabel : metrics.uniqueBands.toLocaleString()}
          </p>
          <p className="text-[11px] text-slate-400 mt-1">
            {viewMode === 'date'
              ? `${metrics.uniqueBands} unique bands active`
              : 'Distinct guests/slots'}
          </p>
        </div>
      </div>

      {/* Throughput Visualization Chart */}
      <div className="bg-white rounded-2xl border border-[#EEF2F6] p-4 sm:p-5 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              {viewMode === 'date'
                ? `Hourly Scan Load · ${selectedDate}`
                : `Daily Scan Volume · ${getMonthBounds(selectedMonth).label}`}
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              {viewMode === 'date'
                ? 'Scans per hour across check-in desks, boats & activities'
                : 'Click any bar or day row below to inspect hourly detail'}
            </p>
          </div>
        </div>

        <div className="h-56 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart
              data={(viewMode === 'date' ? hourlyChartData : monthlyDailyRows) as Array<Record<string, any>>}
              margin={{ top: 8, right: 8, left: -16, bottom: 0 }}
            >
              <CartesianGrid strokeDasharray="3 3" stroke="#EEF2F6" vertical={false} />
              <XAxis
                dataKey={viewMode === 'date' ? 'shortHour' : 'dayLabel'}
                tickLine={false}
                axisLine={false}
                tick={{ fontSize: 11, fill: '#94A3B8' }}
              />
              <YAxis
                tickLine={false}
                axisLine={false}
                allowDecimals={false}
                tick={{ fontSize: 11, fill: '#94A3B8' }}
              />
              <Tooltip
                contentStyle={{
                  backgroundColor: '#FFFFFF',
                  borderRadius: '12px',
                  border: '1px solid #EEF2F6',
                  fontSize: '12px',
                  fontWeight: 600,
                }}
              />
              <Bar
                dataKey="total"
                name="Total Scans"
                fill="#0F766E"
                radius={[6, 6, 0, 0]}
              />
              <Bar
                dataKey="redeems"
                name="Redeems"
                fill="#0F172A"
                radius={[6, 6, 0, 0]}
              />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* Monthly Day-by-Day Table */}
      {viewMode === 'month' && (
        <div className="bg-white rounded-2xl border border-[#EEF2F6] overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#EEF2F6] flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-900">Daily Breakdown</h3>
            <span className="text-xs text-slate-400">
              {monthlyDailyRows.filter((r) => r.total > 0).length} active days
            </span>
          </div>
          <div className="divide-y divide-[#EEF2F6] max-h-80 overflow-y-auto">
            {monthlyDailyRows
              .filter((r) => r.total > 0)
              .reverse()
              .map((row) => (
                <button
                  key={row.dateKey}
                  type="button"
                  onClick={() => {
                    setSelectedDate(row.dateKey);
                    setViewMode('date');
                  }}
                  className="w-full px-5 py-3 flex items-center justify-between gap-4 hover:bg-[#FAFBFD] text-left cursor-pointer transition-colors"
                >
                  <div>
                    <p className="text-xs font-bold text-slate-900">{row.dateKey}</p>
                    <p className="text-[11px] text-slate-500">
                      {row.uniqueCount} bands · {row.writes} writes · {row.redeems} redeems ·{' '}
                      {row.purchases} extras
                    </p>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    <span className="text-xs font-bold text-primary">
                      {row.total.toLocaleString()} scans
                    </span>
                    <ArrowRight className="h-3.5 w-3.5 text-slate-400" />
                  </div>
                </button>
              ))}
            {monthlyDailyRows.every((r) => r.total === 0) && (
              <div className="p-8 text-center text-xs text-slate-400">
                No NFC scans recorded in {getMonthBounds(selectedMonth).label}.
              </div>
            )}
          </div>
        </div>
      )}

      {/* Paginated High-Volume Scan Log */}
      <div className="bg-white rounded-2xl border border-[#EEF2F6] overflow-hidden">
        <div className="p-4 sm:p-5 border-b border-[#EEF2F6] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              Scan Ledger ({filteredScans.length.toLocaleString()})
            </h3>
            <p className="text-xs text-slate-500">
              Paginated at {PAGE_SIZE} rows per page for instant rendering at 1,000+ scans/day.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setPage(1);
                }}
                placeholder="Search guest, band ID, staff..."
                className="bg-[#FAFBFD] border border-[#EEF2F6] rounded-xl pl-8 pr-3 py-1.5 text-xs outline-none focus:border-primary w-48 sm:w-56"
              />
            </div>

            <select
              value={actionFilter}
              onChange={(e) => {
                setActionFilter(e.target.value as any);
                setPage(1);
              }}
              className="bg-[#FAFBFD] border border-[#EEF2F6] rounded-xl px-3 py-1.5 text-xs font-medium text-slate-700 outline-none"
            >
              <option value="all">All Actions</option>
              <option value="redeem">Redeems &amp; Boat</option>
              <option value="write">Writes / Paired</option>
              <option value="purchase">Purchases / Extras</option>
              <option value="topup">Point Top-ups</option>
              <option value="withdraw">Withdrawals</option>
            </select>
          </div>
        </div>

        <div className="divide-y divide-[#EEF2F6]">
          {pagedScans.map((item) => (
            <div
              key={item.id}
              className="px-4 sm:px-5 py-3 flex items-center justify-between gap-3 hover:bg-[#FAFBFD] transition-colors"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold text-slate-900 truncate">
                    {item.title}
                  </span>
                  {item.bandBookingId && (
                    <span className="text-[11px] font-mono text-primary font-semibold shrink-0">
                      #{item.bandBookingId.slice(-9).toUpperCase()}
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-slate-500 truncate mt-0.5">
                  {item.guestName || 'Guest'} · Band {item.uid || '-'}
                  {item.checkpoint ? ` · ${item.checkpoint}` : ''}
                  {item.staffName ? ` · by ${item.staffName}` : ''}
                </p>
              </div>

              <div className="flex items-center gap-3 shrink-0 text-right">
                {item.pointsDelta !== 0 && (
                  <span
                    className={cn(
                      'text-xs font-bold',
                      item.pointsDelta > 0 ? 'text-emerald-600' : 'text-slate-900'
                    )}
                  >
                    {item.pointsDelta > 0 ? `+${item.pointsDelta}` : item.pointsDelta} pts
                  </span>
                )}
                <span className="text-[11px] text-slate-400">
                  {new Date(item.timestamp).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
                {onOpenBandInReader && (item.bandBookingId || item.uid) && (
                  <button
                    type="button"
                    onClick={() => onOpenBandInReader(item.bandBookingId || item.uid)}
                    className="px-2.5 py-1 rounded-lg bg-[#F4F5F7] hover:bg-slate-200/70 text-[11px] font-semibold text-slate-700 cursor-pointer"
                  >
                    Open
                  </button>
                )}
              </div>
            </div>
          ))}

          {pagedScans.length === 0 && (
            <div className="p-10 text-center text-xs text-slate-400">
              {loading ? 'Loading scan records...' : 'No NFC scans match this filter.'}
            </div>
          )}
        </div>

        {/* Pagination */}
        {totalPages > 1 && (
          <div className="px-5 py-3 border-t border-[#EEF2F6] bg-[#FAFBFD] flex items-center justify-between text-xs">
            <span className="text-slate-500">
              Page {page} of {totalPages} ({filteredScans.length.toLocaleString()} scans)
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="px-3 py-1 rounded-lg bg-white border border-[#EEF2F6] text-slate-700 font-semibold disabled:opacity-40 cursor-pointer flex items-center gap-1"
              >
                <ArrowLeft className="h-3 w-3" /> Prev
              </button>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="px-3 py-1 rounded-lg bg-white border border-[#EEF2F6] text-slate-700 font-semibold disabled:opacity-40 cursor-pointer flex items-center gap-1"
              >
                Next <ArrowRight className="h-3 w-3" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
