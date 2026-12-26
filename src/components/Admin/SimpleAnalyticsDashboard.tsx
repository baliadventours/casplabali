import React, { useState, useEffect, useMemo } from 'react';
import { db } from '../../lib/firebase';
import { collection, onSnapshot, query, orderBy } from 'firebase/firestore';
import {
  Users, Eye, Globe, Search,
  Loader2, ArrowUpRight, TrendingUp, Compass, Monitor, Phone, Tablet, Laptop
} from 'lucide-react';
import {
  ResponsiveContainer, AreaChart, Area, XAxis, YAxis, Tooltip
} from 'recharts';

interface PageViewLog {
  id: string;
  path: string;
  referrer: string;
  userAgent: string;
  sessionId: string;
  keywords: string;
  timestamp: string;
}

export default function SimpleAnalyticsDashboard() {
  const [logs, setLogs] = useState<PageViewLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<'hour' | 'day' | 'month' | 'year'>('day');

  useEffect(() => {
    const q = query(
      collection(db, 'analytics_pageviews'),
      orderBy('timestamp', 'desc')
    );

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const parsed: PageViewLog[] = snapshot.docs.map(doc => {
        const data = doc.data();
        return {
          id: doc.id,
          path: data.path || '/',
          referrer: data.referrer || 'Direct / Bookmark',
          userAgent: data.userAgent || '',
          sessionId: data.sessionId || '',
          keywords: data.keywords || '',
          timestamp: data.timestamp || new Date().toISOString()
        };
      });
      setLogs(parsed);
      setLoading(false);
    }, (error) => {
      console.error('[Analytics Dashboard] Error streaming traffic:', error);
      setLoading(false);
    });

    return () => unsubscribe();
  }, []);

  const stats = useMemo(() => {
    const now = new Date();
    const fifteenMinutesAgo = new Date(now.getTime() - 15 * 60 * 1000);

    const liveSessions = new Set<string>();
    const uniqueSessionIds = new Set<string>();
    const totalPageviews = logs.length;

    logs.forEach(log => {
      const logTime = new Date(log.timestamp);
      uniqueSessionIds.add(log.sessionId);
      if (logTime >= fifteenMinutesAgo) {
        liveSessions.add(log.sessionId);
      }
    });

    return {
      liveCount: Math.max(liveSessions.size, logs.length > 0 ? 1 : 0),
      uniqueCount: uniqueSessionIds.size,
      totalPageviews
    };
  }, [logs]);

  const chartData = useMemo(() => {
    if (logs.length === 0) return [];

    const groupedMap: Record<string, { pageviews: number; visitors: Set<string> }> = {};

    logs.forEach(log => {
      const d = new Date(log.timestamp);
      let key = '';

      if (activeTab === 'hour') {
        const hr = d.getHours().toString().padStart(2, '0');
        key = `${hr}:00`;
      } else if (activeTab === 'day') {
        const options: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short' };
        key = d.toLocaleDateString('en-US', options);
      } else if (activeTab === 'month') {
        key = d.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
      } else if (activeTab === 'year') {
        key = d.getFullYear().toString();
      }

      if (!groupedMap[key]) {
        groupedMap[key] = { pageviews: 0, visitors: new Set() };
      }
      groupedMap[key].pageviews += 1;
      groupedMap[key].visitors.add(log.sessionId);
    });

    const sortedKeys = Object.keys(groupedMap);
    if (activeTab === 'hour') {
      sortedKeys.sort((a, b) => parseInt(a) - parseInt(b));
    } else {
      sortedKeys.sort((a, b) => {
        const itemA = logs.find(log => {
          const d = new Date(log.timestamp);
          if (activeTab === 'day') {
            return d.toLocaleDateString('en-US', { weekday: 'short', day: 'numeric', month: 'short' }) === a;
          } else if (activeTab === 'month') {
            return d.toLocaleDateString('en-US', { month: 'long', year: 'numeric' }) === a;
          }
          return d.getFullYear().toString() === a;
        });
        const itemB = logs.find(log => {
          const d = new Date(log.timestamp);
          if (activeTab === 'day') {
            return d.toLocaleDateString('en-US', { weekday: 'short', day: 'numeric', month: 'short' }) === b;
          } else if (activeTab === 'month') {
            return d.toLocaleDateString('en-US', { month: 'long', year: 'numeric' }) === b;
          }
          return d.getFullYear().toString() === b;
        });

        if (!itemA || !itemB) return 0;
        return new Date(itemA.timestamp).getTime() - new Date(itemB.timestamp).getTime();
      });
    }

    return sortedKeys.map(k => ({
      name: k,
      pageviews: groupedMap[k].pageviews,
      visitors: groupedMap[k].visitors.size
    }));
  }, [logs, activeTab]);

  const referrers = useMemo(() => {
    const counts: Record<string, number> = {};
    logs.forEach(log => {
      let ref = log.referrer || 'Direct / Bookmark';
      if (ref.includes('google')) ref = 'Google Search';
      else if (ref.includes('instagram')) ref = 'Instagram Social';
      else if (ref.includes('facebook') || ref.includes('fb')) ref = 'Facebook Social';
      else if (ref.includes('tripadvisor')) ref = 'TripAdvisor';
      else if (ref.includes('bing') || ref.includes('yahoo')) ref = 'Search Engines';

      counts[ref] = (counts[ref] || 0) + 1;
    });

    return Object.entries(counts)
      .map(([name, value]) => ({ name, value }))
      .sort((a, b) => b.value - a.value)
      .slice(0, 5);
  }, [logs]);

  const topPages = useMemo(() => {
    const counts: Record<string, number> = {};
    logs.forEach(log => {
      counts[log.path] = (counts[log.path] || 0) + 1;
    });

    return Object.entries(counts)
      .map(([path, views]) => ({ path, views }))
      .sort((a, b) => b.views - a.views)
      .slice(0, 5);
  }, [logs]);

  const parsedKeywords = useMemo(() => {
    const counts: Record<string, number> = {};
    logs.forEach(log => {
      if (log.keywords && log.keywords.trim() !== '') {
        const kw = log.keywords.toLowerCase().trim();
        counts[kw] = (counts[kw] || 0) + 1;
      }
    });

    return Object.entries(counts)
      .map(([word, count]) => ({ word, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 5);
  }, [logs]);

  const devices = useMemo(() => {
    let mobile = 0;
    let desktop = 0;
    let tablet = 0;

    logs.forEach(log => {
      const ua = log.userAgent.toLowerCase();
      if (ua.includes('ipad')) {
        tablet++;
      } else if (ua.includes('mobi') || ua.includes('android') || ua.includes('iphone')) {
        mobile++;
      } else {
        desktop++;
      }
    });

    const total = logs.length || 1;

    return [
      { name: 'Mobile', value: mobile, percentage: Math.round((mobile / total) * 100), color: '#0F766E', icon: Phone },
      { name: 'Desktop', value: desktop, percentage: Math.round((desktop / total) * 100), color: '#00A88F', icon: Laptop },
      { name: 'Tablet', value: tablet, percentage: Math.round((tablet / total) * 100), color: '#64748B', icon: Tablet }
    ];
  }, [logs]);

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center p-20 bg-white rounded-xl border border-slate-200 min-h-[360px]">
        <Loader2 className="h-6 w-6 text-primary animate-spin mb-3" />
        <p className="text-xs font-medium text-slate-500">Loading traffic metrics...</p>
      </div>
    );
  }

  return (
    <div className="space-y-5 text-left tabular-nums">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 text-[10px] font-semibold uppercase tracking-wider">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-600" />
              Live
            </span>
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Site Telemetry & Traffic
            </span>
          </div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Website Traffic Insights</h1>
        </div>

        <div className="inline-flex bg-[#FAFBFD] border border-[#EEF2F6] rounded-xl p-1 self-start md:self-auto">
          {(['hour', 'day', 'month', 'year'] as const).map(tab => (
            <button
              key={tab}
              onClick={() => setActiveTab(tab)}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                activeTab === tab
                  ? 'bg-brand-soft text-primary font-semibold'
                  : 'text-slate-500 hover:text-slate-900'
              }`}
            >
              {tab === 'hour' ? 'Hourly' : tab === 'day' ? 'Daily' : tab === 'month' ? 'Monthly' : 'Yearly'}
            </button>
          ))}
        </div>
      </div>

      {/* KPI Cards (2x2 on mobile, 4-col on desktop) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="bg-[#FAFBFD] border border-[#EEF2F6] rounded-2xl p-4 sm:p-5 flex flex-col justify-between min-w-0">
          <span className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-slate-400 truncate">
            Live Online
          </span>
          <div className="flex items-baseline justify-between gap-1.5 mt-2">
            <span className="text-2xl sm:text-[28px] font-bold text-primary tabular-nums tracking-tight leading-none">
              {stats.liveCount}
            </span>
            <span className="text-[10px] sm:text-xs font-semibold text-emerald-600 shrink-0 whitespace-nowrap">
              Active 15m
            </span>
          </div>
          <p className="text-[10px] sm:text-xs text-slate-400 mt-2 truncate">
            Sessions active now
          </p>
        </div>

        <div className="bg-[#FAFBFD] border border-[#EEF2F6] rounded-2xl p-4 sm:p-5 flex flex-col justify-between min-w-0">
          <span className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-slate-400 truncate">
            Unique Sessions
          </span>
          <div className="flex items-baseline justify-between gap-1.5 mt-2">
            <span className="text-2xl sm:text-[28px] font-bold text-primary tabular-nums tracking-tight leading-none">
              {stats.uniqueCount}
            </span>
            <span className="text-[10px] sm:text-xs font-semibold text-emerald-600 shrink-0 whitespace-nowrap">
              Visitors
            </span>
          </div>
          <p className="text-[10px] sm:text-xs text-slate-400 mt-2 truncate">
            Distinct browser sessions
          </p>
        </div>

        <div className="bg-[#FAFBFD] border border-[#EEF2F6] rounded-2xl p-4 sm:p-5 flex flex-col justify-between min-w-0">
          <span className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-slate-400 truncate">
            Total Pageviews
          </span>
          <div className="flex items-baseline justify-between gap-1.5 mt-2">
            <span className="text-2xl sm:text-[28px] font-bold text-primary tabular-nums tracking-tight leading-none">
              {stats.totalPageviews}
            </span>
            <span className="text-[10px] sm:text-xs font-semibold text-emerald-600 shrink-0 whitespace-nowrap">
              Direct hits
            </span>
          </div>
          <p className="text-[10px] sm:text-xs text-slate-400 mt-2 truncate">
            Total storefront route loads
          </p>
        </div>

        <div className="bg-[#FAFBFD] border border-[#EEF2F6] rounded-2xl p-4 sm:p-5 flex flex-col justify-between min-w-0">
          <span className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-slate-400 truncate">
            Pages / Session
          </span>
          <div className="flex items-baseline justify-between gap-1.5 mt-2">
            <span className="text-2xl sm:text-[28px] font-bold text-primary tabular-nums tracking-tight leading-none">
              {stats.uniqueCount > 0 ? (stats.totalPageviews / stats.uniqueCount).toFixed(1) : '0.0'}
            </span>
            <span className="text-[10px] sm:text-xs font-semibold text-slate-500 shrink-0 whitespace-nowrap">
              Depth
            </span>
          </div>
          <p className="text-[10px] sm:text-xs text-slate-400 mt-2 truncate">
            Avg views per visitor
          </p>
        </div>
      </div>

      {/* Main Chart & Devices (7:5 Split) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="bg-[#FAFBFD] border border-[#EEF2F6] rounded-2xl p-6 lg:col-span-7 flex flex-col justify-between">
          <div className="flex items-center justify-between mb-6">
            <div>
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Traffic Dynamics</h3>
              <p className="text-xs text-slate-500 mt-1">Visitor volume grouped by {activeTab}</p>
            </div>
            <div className="flex items-center gap-4">
              <span className="flex items-center gap-1.5 text-xs font-medium text-slate-500">
                <span className="w-2.5 h-2.5 rounded-full bg-primary" /> Views
              </span>
              <span className="flex items-center gap-1.5 text-xs font-medium text-slate-500">
                <span className="w-2.5 h-2.5 rounded-full bg-brand-amber" /> Uniques
              </span>
            </div>
          </div>

          <div className="h-72 w-full">
            {chartData.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-full text-slate-400 gap-2">
                <TrendingUp className="h-6 w-6" />
                <span className="text-xs font-medium">No visits tracked yet in this period</span>
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartData} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                  <defs>
                    <linearGradient id="colorPVBrand" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#0F766E" stopOpacity={0.22} />
                      <stop offset="95%" stopColor="#0F766E" stopOpacity={0} />
                    </linearGradient>
                    <linearGradient id="colorVTBrand" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#00A88F" stopOpacity={0.2} />
                      <stop offset="95%" stopColor="#00A88F" stopOpacity={0} />
                    </linearGradient>
                  </defs>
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
                    contentStyle={{
                      backgroundColor: '#FFFFFF',
                      borderRadius: '12px',
                      border: '1px solid #EEF2F6',
                      boxShadow: '0 6px 16px -3px rgba(15, 23, 42, 0.06)',
                      fontSize: '12px',
                      fontWeight: 600
                    }}
                  />
                  <Area type="monotone" dataKey="pageviews" name="Pageviews" stroke="#0F766E" strokeWidth={2} fillOpacity={1} fill="url(#colorPVBrand)" />
                  <Area type="monotone" dataKey="visitors" name="Unique Visitors" stroke="#00A88F" strokeWidth={2} fillOpacity={1} fill="url(#colorVTBrand)" />
                </AreaChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>

        <div className="bg-[#FAFBFD] border border-[#EEF2F6] rounded-2xl p-6 lg:col-span-5 flex flex-col justify-between">
          <div>
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Explorer Devices</h3>
            <p className="text-xs text-slate-500 mt-1 mb-6">Client device distribution</p>

            {logs.length === 0 ? (
              <div className="flex flex-col items-center justify-center p-8 text-slate-400 h-48">
                <Monitor className="h-6 w-6 mb-2" />
                <span className="text-xs font-medium">Awaiting device logs</span>
              </div>
            ) : (
              <div className="space-y-5">
                {devices.map(device => {
                  const DeviceIcon = device.icon;
                  return (
                    <div key={device.name} className="flex items-center justify-between">
                      <div className="flex items-center gap-3">
                        <div className="p-2.5 bg-white border border-[#EEF2F6] text-primary rounded-xl">
                          <DeviceIcon className="h-4 w-4" />
                        </div>
                        <div>
                          <span className="font-semibold text-sm text-slate-900 block">{device.name}</span>
                          <span className="text-xs text-slate-400 tabular-nums">{device.value} visits</span>
                        </div>
                      </div>
                      <div className="text-right">
                        <span className="font-bold text-primary text-base tabular-nums">{device.percentage}%</span>
                        <div className="w-24 h-1.5 bg-slate-100 rounded-full overflow-hidden mt-1">
                          <div className="h-full rounded-full" style={{ width: `${device.percentage}%`, backgroundColor: device.color }} />
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="pt-4 mt-6 border-t border-[#EEF2F6] flex items-center justify-between">
            <span className="text-xs font-medium text-slate-400">Tracker Status</span>
            <span className="text-xs font-semibold text-emerald-700 bg-emerald-50 px-2.5 py-1 rounded-lg">
              Operational
            </span>
          </div>
        </div>
      </div>

      {/* Bottom Breakdown Row */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
        <div className="bg-[#FAFBFD] border border-[#EEF2F6] rounded-2xl p-6">
          <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Referral Channels</h3>
          <p className="text-xs text-slate-500 mt-1 mb-5">Where guests arrived from</p>

          {referrers.length === 0 ? (
            <p className="text-xs text-slate-400 py-8 text-center">No referrers logged</p>
          ) : (
            <div className="space-y-3.5">
              {referrers.map(referrer => {
                const percent = Math.round((referrer.value / (logs.length || 1)) * 100);
                return (
                  <div key={referrer.name} className="flex items-center gap-3 text-xs">
                    <span className="w-[40%] font-medium text-primary truncate">{referrer.name}</span>
                    <div className="flex-1 h-1.5 bg-slate-100 rounded-full overflow-hidden">
                      <div className="h-full bg-primary rounded-full" style={{ width: `${percent}%` }} />
                    </div>
                    <span className="text-slate-700 font-semibold shrink-0 tabular-nums">{referrer.value}</span>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="bg-[#FAFBFD] border border-[#EEF2F6] rounded-2xl p-6">
          <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Acquisition Keywords</h3>
          <p className="text-xs text-slate-500 mt-1 mb-5">Search phrases parsed from URL queries</p>

          {parsedKeywords.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-6 text-slate-400 text-center">
              <Search className="h-5 w-5 mb-1.5" />
              <p className="text-xs font-medium">No keywords detected yet</p>
              <p className="text-[11px] text-slate-400 mt-1">Append ?q=nusa+penida to any URL to track</p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {parsedKeywords.map(kw => (
                <div key={kw.word} className="flex justify-between items-center py-2 border-b border-[#EEF2F6] last:border-0">
                  <span className="text-xs font-semibold text-primary bg-brand-soft px-2.5 py-1 rounded-lg">
                    "{kw.word}"
                  </span>
                  <span className="text-xs font-bold text-slate-900 tabular-nums">{kw.count} hits</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="bg-[#FAFBFD] border border-[#EEF2F6] rounded-2xl p-6">
          <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Popular Pages</h3>
          <p className="text-xs text-slate-500 mt-1 mb-5">Most visited storefront routes</p>

          {topPages.length === 0 ? (
            <p className="text-xs text-slate-400 py-8 text-center">No pages logged</p>
          ) : (
            <div className="space-y-3.5">
              {topPages.map(page => {
                const maxViews = topPages[0]?.views || 1;
                const ratio = Math.round((page.views / maxViews) * 100);
                return (
                  <div key={page.path} className="flex items-center gap-3 text-xs">
                    <span className="w-[42%] text-primary font-medium truncate">{page.path}</span>
                    <div className="flex-1 h-1.5 bg-slate-100 rounded-full overflow-hidden">
                      <div className="h-full bg-brand-amber rounded-full" style={{ width: `${ratio}%` }} />
                    </div>
                    <span className="font-bold text-slate-900 shrink-0 tabular-nums">{page.views}</span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
