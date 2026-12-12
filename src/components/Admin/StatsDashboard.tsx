import React, { useMemo } from 'react';
import {
  TrendingUp,
  Users,
  DollarSign,
  Calendar,
  ArrowUpRight,
  ArrowDownRight,
  Map,
  MapPin,
  Globe,
  ShoppingBag,
  Clock,
  CheckCircle2,
  PieChart as PieIcon,
} from 'lucide-react';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from 'recharts';
import { isSimulatedBookingRecord } from '../../plugins/AccountingPlugin';
import {
  formatAccountingPrice,
  getDefaultAccountingCurrency,
  toIDR,
} from './Accounting/accountingTypes';

interface StatsDashboardProps {
  bookings: any[];
  tours: any[];
  users: any[];
  inquiries?: any[];
  role?: string;
}

const StatsDashboard = ({ bookings, tours, users, inquiries = [], role }: StatsDashboardProps) => {
  const isSupplier = role === 'supplier';
  const isAgent = role === 'agent';
  const isAdmin = role === 'admin';
  const currency = getDefaultAccountingCurrency();

  const realBookings = useMemo(
    () => (bookings || []).filter((b) => !isSimulatedBookingRecord(b)),
    [bookings]
  );

  // 1. Core aggregates (currency-normalized in IDR, excluding simulated & cancelled bookings)
  const totalRevenue = realBookings
    .filter((b) => (b.paymentStatus === 'paid' || b.status === 'confirmed' || b.status === 'completed') && b.status !== 'cancelled')
    .reduce((acc, curr) => acc + toIDR(isSupplier ? curr.supplierEarnings || 0 : curr.totalAmount || 0), 0);

  const totalAgentEarnings = isAgent
    ? realBookings
        .filter((b) => (b.paymentStatus === 'paid' || b.status === 'confirmed' || b.status === 'completed') && b.status !== 'cancelled')
        .reduce((acc, curr) => acc + toIDR(curr.agentCommissionAmount || curr.agentDiscount || 0), 0)
    : 0;

  const confirmedCount = realBookings.filter((b) => b.status === 'confirmed' || b.status === 'completed').length;
  const pendingCount = realBookings.filter((b) => b.status === 'pending').length;
  const newInquiriesCount = inquiries.filter((i) => i.status === 'new').length;
  const activeToursCount = tours.filter((t) => t.status === 'active' || t.status === 'published').length;

  const stats = [
    {
      label: isSupplier ? 'Your Revenue' : isAgent ? 'Your Earnings' : 'Total Revenue',
      value: formatAccountingPrice(isAgent ? totalAgentEarnings : totalRevenue, currency),
      icon: DollarSign,
      iconBg: 'bg-brand-soft text-primary border border-brand-border',
      trend: '+12.5%',
      isUp: true,
      description: 'Confirmed & paid bookings',
    },
    {
      label: isAgent ? 'Your Bookings' : 'Confirmed Bookings',
      value: isAgent ? realBookings.length.toString() : confirmedCount.toString(),
      icon: Calendar,
      iconBg: 'bg-slate-100 text-slate-700 border border-slate-200',
      trend: '+8.2%',
      isUp: true,
      description: 'Active scheduled departures',
    },
    {
      label: isAdmin ? 'Trip Inquiries' : 'Pending Requests',
      value: isAdmin ? newInquiriesCount.toString() : pendingCount.toString(),
      icon: isAdmin ? MapPin : Clock,
      iconBg: 'bg-amber-50 text-amber-700 border border-amber-200',
      trend: isAdmin ? (newInquiriesCount > 0 ? `${newInquiriesCount} New` : 'Clear') : '-2.4%',
      isUp: isAdmin ? newInquiriesCount > 0 : false,
      description: 'Awaiting follow-up',
    },
    {
      label: isSupplier ? 'Active Tours' : isAgent ? 'Gross Volume' : 'Registered Guests',
      value: isSupplier
        ? activeToursCount.toString()
        : isAgent
        ? formatAccountingPrice(totalRevenue, currency)
        : users.length.toString(),
      icon: isSupplier ? Map : isAgent ? TrendingUp : Users,
      iconBg: 'bg-slate-100 text-slate-700 border border-slate-200',
      trend: '+5.1%',
      isUp: true,
      description: isSupplier
        ? 'Published in live catalog'
        : isAgent
        ? 'Total passenger value'
        : 'Customer & staff accounts',
    },
  ];

  // 2. Parse and normalize booking dates
  const parsedBookings = useMemo(() => {
    return realBookings.map((b) => {
      let bookingDate = new Date();
      if (b.createdAt) {
        if (typeof b.createdAt.toDate === 'function') {
          bookingDate = b.createdAt.toDate();
        } else if (b.createdAt.seconds) {
          bookingDate = new Date(b.createdAt.seconds * 1000);
        } else if (typeof b.createdAt === 'string') {
          bookingDate = new Date(b.createdAt);
        } else if (b.createdAt instanceof Date) {
          bookingDate = b.createdAt;
        }
      } else if (b.date) {
        bookingDate = new Date(b.date);
      }
      return {
        ...b,
        parsedDate: bookingDate,
      };
    });
  }, [realBookings]);

  // 3. Last 7 Days aggregated trend chart data
  const chartData = useMemo(() => {
    const data: Record<string, { revenue: number; bookingsCount: number }> = {};

    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const key = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
      data[key] = { revenue: 0, bookingsCount: 0 };
    }

    parsedBookings.forEach((b) => {
      const isConfirmedOrPaid =
        (b.paymentStatus === 'paid' || b.status === 'confirmed' || b.status === 'completed') &&
        b.status !== 'cancelled';
      const key = b.parsedDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

      if (data[key] !== undefined) {
        if (isConfirmedOrPaid) {
          const rev = toIDR(
            isSupplier
              ? b.supplierEarnings || 0
              : isAgent
              ? b.agentCommissionAmount || b.agentDiscount || 0
              : b.totalAmount || 0
          );
          data[key].revenue += rev;
        }
        if (b.status !== 'cancelled') {
          data[key].bookingsCount += 1;
        }
      }
    });

    return Object.entries(data).map(([name, val]) => ({
      name,
      revenue: val.revenue,
      bookings: val.bookingsCount,
    }));
  }, [parsedBookings, isSupplier, isAgent]);

  // 4. Tour Performance Leaderboard
  const leaderBoardTours = useMemo(() => {
    const tourCounts: Record<string, { title: string; count: number; revenue: number }> = {};

    parsedBookings.forEach((b) => {
      if (b.status === 'cancelled') return;
      const id = b.tourId || 'custom_itinerary';
      const title = b.tourTitle || b.packageName || 'Private Custom Itinerary';

      if (!tourCounts[id]) {
        tourCounts[id] = { title, count: 0, revenue: 0 };
      }
      tourCounts[id].count += 1;
      const rev = toIDR(
        isSupplier
          ? b.supplierEarnings || 0
          : isAgent
          ? b.agentCommissionAmount || b.agentDiscount || 0
          : b.totalAmount || 0
      );
      tourCounts[id].revenue += rev;
    });

    return Object.values(tourCounts)
      .sort((a, b) => b.count - a.count)
      .slice(0, 4);
  }, [parsedBookings, isSupplier, isAgent]);

  // 5. Booking Channel Distribution
  const channelData = useMemo(() => {
    const channels: Record<string, number> = {};
    parsedBookings.forEach((b) => {
      if (b.status === 'cancelled') return;
      const source = b.bookingSource || 'Direct';
      channels[source] = (channels[source] || 0) + 1;
    });

    const total = Object.values(channels).reduce((a, b) => a + b, 0) || 1;
    const colors = ['#0F766E', '#D97706', '#0F172A', '#64748B', '#115E59', '#94A3B8'];

    return Object.entries(channels)
      .map(([name, value], index) => ({
        name,
        value,
        color: colors[index % colors.length],
        percentage: Math.round((value / total) * 100),
      }))
      .sort((a, b) => b.value - a.value)
      .slice(0, 4);
  }, [parsedBookings]);

  // 6. Recent activity stream
  const recentBookings = useMemo(() => {
    return [...parsedBookings]
      .sort((a, b) => b.parsedDate.getTime() - a.parsedDate.getTime())
      .slice(0, 5);
  }, [parsedBookings]);

  return (
    <div className="space-y-5 text-left tabular-nums">
      {/* 1. HELM-Style 4-Column KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
        {stats.map((stat) => (
          <div
            key={stat.label}
            className="p-5 md:p-6 bg-[#FAFBFD] rounded-2xl border border-[#EEF2F6] flex flex-col justify-between transition-colors hover:border-slate-200"
          >
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                {stat.label}
              </p>
              <div className="flex items-baseline justify-between gap-2 mt-2.5">
                <p className="text-2xl md:text-[26px] font-bold text-primary tracking-tight leading-none truncate">
                  {stat.value}
                </p>
                <span
                  className={`inline-flex items-center gap-0.5 text-xs font-semibold shrink-0 ${
                    stat.isUp ? 'text-emerald-600' : 'text-rose-600'
                  }`}
                >
                  <span>{stat.isUp ? '↑' : '↓'}</span>
                  <span>{stat.trend.replace(/^[+-]/, '')}</span>
                </span>
              </div>
            </div>
            <p className="text-xs text-slate-400 mt-3">
              {stat.description}
            </p>
          </div>
        ))}
      </div>

      {/* 2. HELM 7:5 Split — Performance Overview Chart & Top Performing Packages */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Left (7 cols): 7-Day Trend Chart */}
        <div className="lg:col-span-7 bg-[#FAFBFD] rounded-2xl border border-[#EEF2F6] p-6 flex flex-col justify-between">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-6">
            <div>
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Performance Overview
              </h3>
              <p className="text-xs text-slate-500 mt-1">
                Last 7 days turnover and confirmed reservation volume
              </p>
            </div>
            <div className="flex items-center gap-4 shrink-0 text-xs font-medium text-slate-500">
              <span className="flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-primary" />
                Revenue
              </span>
              <span className="flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-brand-amber" />
                Bookings
              </span>
            </div>
          </div>

          <div className="h-64 w-full">
            {realBookings.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-full text-slate-400 gap-2">
                <TrendingUp className="h-8 w-8 stroke-1" />
                <span className="text-xs font-semibold text-slate-600">
                  No bookings recorded yet
                </span>
                <span className="text-xs text-slate-400">
                  Confirmed bookings will populate the 7-day trend chart automatically.
                </span>
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartData} margin={{ top: 10, right: 10, left: -12, bottom: 0 }}>
                  <defs>
                    <linearGradient id="colorRevenue" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#0F766E" stopOpacity={0.18} />
                      <stop offset="95%" stopColor="#0F766E" stopOpacity={0} />
                    </linearGradient>
                    <linearGradient id="colorCount" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#D97706" stopOpacity={0.14} />
                      <stop offset="95%" stopColor="#D97706" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="#EEF2F6" vertical={false} />
                  <XAxis
                    dataKey="name"
                    tickLine={false}
                    axisLine={false}
                    tick={{ fontSize: 11, fontWeight: 500, fill: '#94A3B8' }}
                  />
                  <YAxis
                    tickLine={false}
                    axisLine={false}
                    allowDecimals={false}
                    tick={{ fontSize: 11, fontWeight: 500, fill: '#94A3B8' }}
                  />
                  <Tooltip
                    formatter={(value: any, name: string) => {
                      if (name === 'Revenue') return [formatAccountingPrice(Number(value || 0), currency), 'Revenue'];
                      return [value, 'Bookings'];
                    }}
                    contentStyle={{
                      backgroundColor: '#FFFFFF',
                      borderRadius: '12px',
                      border: '1px solid #EEF2F6',
                      boxShadow: '0 6px 16px -3px rgb(15 23 42 / 0.06)',
                      fontSize: '12px',
                      fontWeight: 600,
                      textAlign: 'left',
                    }}
                  />
                  <Area
                    type="monotone"
                    dataKey="revenue"
                    name="Revenue"
                    stroke="#0F766E"
                    strokeWidth={2}
                    fillOpacity={1}
                    fill="url(#colorRevenue)"
                  />
                  <Area
                    type="monotone"
                    dataKey="bookings"
                    name="Bookings"
                    stroke="#D97706"
                    strokeWidth={2}
                    fillOpacity={1}
                    fill="url(#colorCount)"
                  />
                </AreaChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>

        {/* Right (5 cols): Top Performing Packages (HELM Horizontal Bar Layout) */}
        <div className="lg:col-span-5 bg-[#FAFBFD] rounded-2xl border border-[#EEF2F6] p-6 flex flex-col justify-between">
          <div>
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Top Performing Packages
            </h3>
            <p className="text-xs text-slate-500 mt-1 mb-6">
              Most booked tours and experiences by volume
            </p>

            {leaderBoardTours.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-10 text-slate-400">
                <Map className="h-7 w-7 stroke-1.5 mb-2" />
                <p className="text-xs font-medium">No tour bookings recorded yet</p>
              </div>
            ) : (
              <div className="space-y-4">
                {leaderBoardTours.map((t, idx) => {
                  const maxRev = Math.max(...leaderBoardTours.map((item) => item.revenue || 0), 1);
                  const maxCount = leaderBoardTours[0]?.count || 1;
                  const ratio =
                    t.revenue > 0
                      ? Math.max(10, Math.round((t.revenue / maxRev) * 100))
                      : Math.max(10, Math.round((t.count / maxCount) * 100));

                  return (
                    <div key={idx} className="flex items-center gap-3 text-xs">
                      <span
                        className="w-[38%] font-medium text-primary truncate shrink-0"
                        title={t.title}
                      >
                        {t.title}
                      </span>
                      <div className="flex-1 h-2 bg-slate-100 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-primary rounded-full transition-all duration-300"
                          style={{ width: `${ratio}%` }}
                        />
                      </div>
                      <span className="font-semibold text-slate-800 shrink-0 text-right min-w-[90px]">
                        {formatAccountingPrice(t.revenue, currency)}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 3. Booking Channels & Recent Bookings Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Left (5 cols): Booking Channels Distribution */}
        <div className="lg:col-span-5 bg-[#FAFBFD] rounded-2xl border border-[#EEF2F6] p-6 flex flex-col justify-between">
          <div>
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Booking Channels
            </h3>
            <p className="text-xs text-slate-500 mt-1 mb-6">
              Source & partner attribution split
            </p>

            {channelData.length === 0 ? (
              <div className="flex flex-col items-center justify-center p-6 text-slate-400 h-44">
                <Globe className="h-6 w-6 stroke-1.5 mb-2" />
                <span className="text-xs font-medium">Awaiting booking activity</span>
              </div>
            ) : (
              <div className="space-y-4">
                {channelData.map((ch) => (
                  <div key={ch.name} className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <div className="flex items-center gap-2 min-w-0 pr-3">
                        <span
                          className="h-2.5 w-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: ch.color }}
                        />
                        <span className="font-medium text-slate-700 truncate">{ch.name}</span>
                      </div>
                      <span className="font-semibold text-slate-800 shrink-0">
                        {ch.percentage}% ({ch.value})
                      </span>
                    </div>
                    <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
                      <div
                        className="h-full rounded-full"
                        style={{ width: `${ch.percentage}%`, backgroundColor: ch.color }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="pt-4 border-t border-[#EEF2F6] flex items-center justify-between mt-6 text-xs">
            <span className="text-slate-400">Total Active Channels</span>
            <span className="font-semibold text-primary bg-brand-soft px-2.5 py-1 rounded-lg">
              {channelData.length} Active
            </span>
          </div>
        </div>

        {/* Right (7 cols): Recent Transactions & Stream Timeline */}
        <div className="lg:col-span-7 bg-[#FAFBFD] rounded-2xl border border-[#EEF2F6] p-6 flex flex-col justify-between">
          <div>
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Recent Bookings
            </h3>
            <p className="text-xs text-slate-500 mt-1 mb-5">
              Latest incoming reservations across all channels
            </p>

            {recentBookings.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-8 text-slate-400">
                <CheckCircle2 className="h-7 w-7 stroke-1.5 mb-2" />
                <p className="text-xs font-medium">No recent transactions detected</p>
              </div>
            ) : (
              <div className="divide-y divide-[#EEF2F6] border border-[#EEF2F6] rounded-xl overflow-hidden bg-white">
                {recentBookings.map((b, idx) => {
                  const isConfirmed = b.status === 'confirmed';
                  const isPending = b.status === 'pending';
                  const isCancelled = b.status === 'cancelled';

                  return (
                    <div
                      key={b.id || idx}
                      className="flex items-center justify-between px-4 py-3 bg-white hover:bg-slate-50/60 transition-colors gap-3"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-slate-900 truncate">
                          {b.customerData?.fullName || 'Walk-In Guest'}
                        </p>
                        <p className="text-[11px] text-slate-400 truncate mt-0.5">
                          {b.tourTitle || b.packageName || 'Booked Experience'} ·{' '}
                          {b.bookingSource || 'Direct'}
                        </p>
                      </div>

                      <div className="text-right flex items-center gap-3 shrink-0">
                        <span className="text-xs font-bold text-primary">
                          {formatAccountingPrice(
                            toIDR(
                              isSupplier
                                ? b.supplierEarnings || 0
                                : isAgent
                                ? b.agentCommissionAmount || b.agentDiscount || 0
                                : b.totalAmount || 0
                            ),
                            currency
                          )}
                        </span>
                        <span
                          className={`text-[10px] font-semibold px-2 py-0.5 rounded-lg capitalize ${
                            isConfirmed
                              ? 'text-emerald-700 bg-emerald-50'
                              : isPending
                              ? 'text-amber-700 bg-amber-50'
                              : isCancelled
                              ? 'text-rose-700 bg-rose-50'
                              : 'text-slate-700 bg-slate-100'
                          }`}
                        >
                          {b.status === 'review_required' ? 'Review Needed' : b.status || 'Confirmed'}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default StatsDashboard;
