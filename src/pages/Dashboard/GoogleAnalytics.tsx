import React, { useState, useEffect, useMemo } from 'react';
import {
  Activity,
  Settings,
  CheckCircle2,
  Database,
  Code,
  TrendingUp,
} from 'lucide-react';
import {
  getGAMeasurementId,
  getGACustomScript,
  setupGATags,
  injectCustomScript,
  trackGAEvent,
  recordedGAEvents,
} from '../../lib/googleAnalytics';
import { db } from '../../lib/firebase';
import {
  collection,
  doc,
  getDoc,
  onSnapshot,
  setDoc,
} from 'firebase/firestore';
import { Booking } from '../../types';
import { isSimulatedBookingRecord } from '../../plugins/AccountingPlugin';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  Cell,
  PieChart,
  Pie,
} from 'recharts';

export default function GoogleAnalytics() {
  const [measurementId, setMeasurementId] = useState(getGAMeasurementId());
  const [customScript, setCustomScript] = useState(getGACustomScript());
  const [newId, setNewId] = useState(measurementId);
  const [newScript, setNewScript] = useState(customScript);
  const [liveEvents, setLiveEvents] = useState<typeof recordedGAEvents>([]);
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [toursCount, setToursCount] = useState<number>(0);
  const [rfidLogsCount, setRfidLogsCount] = useState<number>(0);
  const [currentTestEventName, setCurrentTestEventName] = useState('booking_initiated');
  const [currentTestEventLabel, setCurrentTestEventLabel] = useState('');
  const [successMessage, setSuccessMessage] = useState('');

  useEffect(() => {
    const fetchRemoteSettings = async () => {
      try {
        const snap = await getDoc(doc(db, 'settings', 'analytics'));
        if (snap.exists()) {
          const data = snap.data();
          const remoteId = data.measurementId || '';
          const remoteScript = data.customScript || '';
          setMeasurementId(remoteId);
          setNewId(remoteId);
          setCustomScript(remoteScript);
          setNewScript(remoteScript);
        }
      } catch (err) {
        console.warn('[Analytics settings] Failed to sync remote configs:', err);
      }
    };
    fetchRemoteSettings();

    const unsubBookings = onSnapshot(
      collection(db, 'bookings'),
      (snap) => {
        const list = snap.docs
          .map((d) => ({ id: d.id, ...(d.data() as any) }) as Booking)
          .filter((b) => b.status !== 'cancelled' && !isSimulatedBookingRecord(b));
        setBookings(list);
      },
      () => {}
    );

    const unsubTours = onSnapshot(
      collection(db, 'tours'),
      (snap) => setToursCount(snap.size),
      () => {}
    );

    const unsubLogs = onSnapshot(
      collection(db, 'rfid_logs'),
      (snap) => setRfidLogsCount(snap.size),
      () => {}
    );

    return () => {
      unsubBookings();
      unsubTours();
      unsubLogs();
    };
  }, []);

  useEffect(() => {
    setLiveEvents([...recordedGAEvents]);
    const handleGAEvent = () => {
      setLiveEvents([...recordedGAEvents]);
    };
    window.addEventListener('ga-event-logged', handleGAEvent);
    return () => {
      window.removeEventListener('ga-event-logged', handleGAEvent);
    };
  }, []);

  const handleSaveId = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await setDoc(doc(db, 'settings', 'analytics'), {
        measurementId: newId.trim(),
        customScript: newScript.trim(),
        updatedAt: new Date().toISOString(),
      });

      localStorage.setItem('ga_measurement_id', newId.trim());
      localStorage.setItem('ga_custom_script', newScript.trim());

      setMeasurementId(newId.trim());
      setCustomScript(newScript.trim());

      setupGATags(newId.trim());
      injectCustomScript(newScript.trim());

      setSuccessMessage('Google Analytics configuration saved and deployed.');
      setTimeout(() => setSuccessMessage(''), 4000);
      trackGAEvent('update_measurement_id', 'admin', newId.trim());
    } catch (err) {
      console.error('Failed to update analytics settings:', err);
    }
  };

  const handleDispatchVerificationEvent = () => {
    trackGAEvent(
      currentTestEventName,
      'verification',
      currentTestEventLabel || 'GA4 Verification',
      1
    );
    setSuccessMessage(`Dispatched GA4 event "${currentTestEventName}" to dataLayer.`);
    setTimeout(() => setSuccessMessage(''), 3500);
  };

  // Real 7-day trend derived strictly from live bookings & captured GA events
  const dailyTrendData = useMemo(() => {
    const days: Array<{ key: string; date: string; bookings: number; events: number }> = [];
    const now = new Date();
    for (let i = 6; i >= 0; i--) {
      const d = new Date(now);
      d.setDate(now.getDate() - i);
      const iso = d.toISOString().split('T')[0];
      const label = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
      days.push({ key: iso, date: label, bookings: 0, events: 0 });
    }

    const byKey = new Map(days.map((d) => [d.key, d]));
    bookings.forEach((b) => {
      const dKey = b.date ? b.date.slice(0, 10) : '';
      const target = byKey.get(dKey);
      if (target) target.bookings += 1;
    });

    liveEvents.forEach((ev) => {
      const todayKey = new Date().toISOString().split('T')[0];
      const target = byKey.get(todayKey);
      if (target) target.events += 1;
    });

    return days;
  }, [bookings, liveEvents]);

  // Real acquisition channel breakdown from live bookings
  const channelData = useMemo(() => {
    const counts = new Map<string, number>();
    bookings.forEach((b) => {
      const src = b.isWalkIn
        ? 'Walk-In / POS'
        : b.agentName
        ? `Agent (${b.agentName})`
        : b.bookingSource || 'Direct Website';
      counts.set(src, (counts.get(src) || 0) + 1);
    });
    const total = Math.max(1, bookings.length);
    return Array.from(counts.entries())
      .map(([source, value]) => ({
        source,
        value,
        percentage: `${Math.round((value / total) * 100)}%`,
      }))
      .sort((a, b) => b.value - a.value);
  }, [bookings]);

  // Real booking redemption status breakdown
  const statusPieData = useMemo(() => {
    const redeemedCount = bookings.filter(
      (b) =>
        b.redeemed ||
        b.redeemedAt ||
        b.status === 'completed' ||
        b.fastboatDepartStatus === 'redeemed' ||
        b.fastboatReturnStatus === 'redeemed'
    ).length;
    const confirmedPendingCount = bookings.filter(
      (b) =>
        !(
          b.redeemed ||
          b.redeemedAt ||
          b.status === 'completed' ||
          b.fastboatDepartStatus === 'redeemed' ||
          b.fastboatReturnStatus === 'redeemed'
        ) && b.status === 'confirmed'
    ).length;
    const awaitingCount = Math.max(
      0,
      bookings.length - redeemedCount - confirmedPendingCount
    );

    return [
      { name: 'Redeemed', value: redeemedCount, color: '#059669' },
      { name: 'Confirmed', value: confirmedPendingCount, color: '#C2410C' },
      { name: 'Pending', value: awaitingCount, color: '#64748B' },
    ].filter((d) => d.value > 0);
  }, [bookings]);

  const redeemedTotal = bookings.filter(
    (b) =>
      b.redeemed ||
      b.redeemedAt ||
      b.status === 'completed' ||
      b.fastboatDepartStatus === 'redeemed' ||
      b.fastboatReturnStatus === 'redeemed'
  ).length;

  return (
    <div className="space-y-6 text-left tabular-nums">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
            Analytics &amp; GA4 Tracking
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            Live metrics computed strictly from Firestore bookings, NFC activity logs, and active Google Analytics events.
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <span
            className={`px-3 py-1.5 rounded-lg border font-semibold ${
              measurementId || customScript
                ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                : 'bg-amber-50 border-amber-200 text-amber-800'
            }`}
          >
            {measurementId ? `GA4 Active (${measurementId})` : customScript ? 'Custom Script Active' : 'GA4 Not Configured'}
          </span>
        </div>
      </div>

      {successMessage && (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs px-4 py-3 rounded-xl flex items-center gap-2 font-semibold">
          <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
          <span>{successMessage}</span>
        </div>
      )}

      {/* Live Firestore Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 block">
            Published Tours
          </span>
          <span className="text-2xl font-bold text-slate-900 mt-1 block">{toursCount}</span>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 block">
            Active Bookings
          </span>
          <span className="text-2xl font-bold text-slate-900 mt-1 block">{bookings.length}</span>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 block">
            Redeemed Bookings
          </span>
          <span className="text-2xl font-bold text-emerald-700 mt-1 block">{redeemedTotal}</span>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 block">
            NFC Terminal Scans
          </span>
          <span className="text-2xl font-bold text-primary mt-1 block">{rfidLogsCount}</span>
        </div>
      </div>

      {/* Config + Dispatcher + Live Event Log */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-center gap-2 mb-3">
              <div className="p-2 bg-brand-soft border border-brand-border rounded-lg text-primary">
                <Settings className="h-4 w-4" />
              </div>
              <h3 className="font-bold text-slate-900 text-base">GA4 Configuration</h3>
            </div>
            <form onSubmit={handleSaveId} className="space-y-3">
              <div>
                <label className="text-[11px] font-semibold text-slate-600 block mb-1">
                  GA4 Measurement ID
                </label>
                <input
                  type="text"
                  value={newId}
                  onChange={(e) => setNewId(e.target.value.toUpperCase().trim())}
                  placeholder="G-XXXXXXXXXX"
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2.5 text-xs font-mono text-slate-900 outline-none focus:border-primary focus:bg-white"
                />
              </div>
              <div>
                <label className="text-[11px] font-semibold text-slate-600 block mb-1">
                  Custom Head Script (Optional)
                </label>
                <textarea
                  value={newScript}
                  onChange={(e) => setNewScript(e.target.value)}
                  placeholder="<script>...</script>"
                  rows={6}
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2.5 text-[11px] font-mono text-slate-900 outline-none focus:border-primary focus:bg-white"
                />
              </div>
              <button
                type="submit"
                className="w-full py-2.5 bg-primary hover:bg-primary-hover text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer"
              >
                Save &amp; Deploy Configuration
              </button>
            </form>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-center gap-2 mb-3">
              <div className="p-2 bg-slate-100 rounded-lg text-slate-700">
                <Code className="h-4 w-4" />
              </div>
              <h3 className="font-bold text-slate-900 text-base">GA4 Tag Verification</h3>
            </div>
            <p className="text-xs text-slate-500 mb-4">
              Dispatch a real dataLayer event to verify your GA4 tag is firing cleanly.
            </p>
            <div className="space-y-3 text-xs">
              <div>
                <label className="text-[11px] font-semibold text-slate-600 block mb-1">
                  Event Name
                </label>
                <select
                  value={currentTestEventName}
                  onChange={(e) => setCurrentTestEventName(e.target.value)}
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2 text-xs font-medium text-slate-800"
                >
                  <option value="booking_initiated">booking_initiated</option>
                  <option value="booking_completed">booking_completed</option>
                  <option value="nfc_band_redeemed">nfc_band_redeemed</option>
                  <option value="add_to_wishlist">add_to_wishlist</option>
                </select>
              </div>
              <div>
                <label className="text-[11px] font-semibold text-slate-600 block mb-1">
                  Label / Parameter
                </label>
                <input
                  type="text"
                  value={currentTestEventLabel}
                  onChange={(e) => setCurrentTestEventLabel(e.target.value)}
                  placeholder="Optional label"
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2 text-xs text-slate-900"
                />
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={handleDispatchVerificationEvent}
            className="w-full mt-4 py-2.5 bg-slate-900 hover:bg-slate-800 text-white font-semibold text-xs rounded-lg transition-colors cursor-pointer"
          >
            Send Verification Event
          </button>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col">
          <div className="flex items-center gap-2 mb-3">
            <div className="p-2 bg-slate-100 rounded-lg text-slate-700">
              <Activity className="h-4 w-4" />
            </div>
            <h3 className="font-bold text-slate-900 text-base">Captured Session Events</h3>
          </div>
          <div className="h-60 overflow-y-auto border border-slate-200 rounded-lg bg-slate-50 p-3 space-y-2 font-mono text-[11px] text-slate-600">
            {liveEvents.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-full text-slate-400 space-y-2">
                <Database className="h-6 w-6 text-slate-300" />
                <span>No session events recorded yet.</span>
              </div>
            ) : (
              liveEvents.map((evt, idx) => (
                <div key={idx} className="p-2 bg-white rounded border border-slate-200 space-y-1">
                  <div className="flex justify-between items-center text-[10px]">
                    <span className="text-slate-400">{evt.timestamp}</span>
                    <span className="px-1.5 py-0.5 rounded bg-brand-soft text-primary-hover font-semibold uppercase">
                      {evt.type}
                    </span>
                  </div>
                  <div className="text-slate-900 font-semibold break-all">
                    {evt.type === 'pageview' ? `Page: ${evt.name}` : `Event: ${evt.name}`}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Live Charts from Real Bookings */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="bg-white border border-slate-200 rounded-xl p-5 lg:col-span-2">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h3 className="font-bold text-slate-900 text-base flex items-center gap-2">
                <TrendingUp className="h-4 w-4 text-primary" />
                7-Day Scheduled Bookings &amp; Events
              </h3>
              <p className="text-xs text-slate-500">Live booking dates and session events</p>
            </div>
          </div>
          <div className="h-60 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={dailyTrendData} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                <XAxis
                  dataKey="date"
                  tickLine={false}
                  axisLine={false}
                  tick={{ fontSize: 11, fill: '#64748B' }}
                />
                <YAxis
                  allowDecimals={false}
                  tickLine={false}
                  axisLine={false}
                  tick={{ fontSize: 11, fill: '#64748B' }}
                />
                <Tooltip />
                <Area
                  type="monotone"
                  dataKey="bookings"
                  name="Bookings"
                  stroke="#C2410C"
                  strokeWidth={2}
                  fill="#FFEDD5"
                />
                <Area
                  type="monotone"
                  dataKey="events"
                  name="Events"
                  stroke="#0EA5E9"
                  strokeWidth={2}
                  fill="#E0F2FE"
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between">
          <div>
            <h3 className="font-bold text-slate-900 text-base mb-1">Booking Status Split</h3>
            <p className="text-xs text-slate-500 mb-4">Live count across active bookings</p>
            {statusPieData.length === 0 ? (
              <div className="h-44 flex items-center justify-center text-xs text-slate-400">
                No active bookings recorded yet.
              </div>
            ) : (
              <div className="h-44 w-full flex items-center justify-center relative">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={statusPieData}
                      cx="50%"
                      cy="50%"
                      innerRadius={50}
                      outerRadius={70}
                      paddingAngle={3}
                      dataKey="value"
                    >
                      {statusPieData.map((entry, index) => (
                        <Cell key={`cell-${index}`} fill={entry.color} />
                      ))}
                    </Pie>
                  </PieChart>
                </ResponsiveContainer>
                <div className="absolute text-center">
                  <span className="text-xl font-bold text-slate-900 block leading-none">
                    {bookings.length}
                  </span>
                  <span className="text-[10px] font-semibold text-slate-400 uppercase mt-0.5 block">
                    Total
                  </span>
                </div>
              </div>
            )}
          </div>
          {statusPieData.length > 0 && (
            <div className="grid grid-cols-3 gap-2 pt-3 border-t border-slate-100 text-center">
              {statusPieData.map((st) => (
                <div key={st.name}>
                  <span className="text-[11px] font-semibold text-slate-800 block">
                    {st.name}
                  </span>
                  <span className="text-xs font-mono text-slate-500">{st.value}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Live Acquisition Channels */}
      <div className="bg-white border border-slate-200 rounded-xl p-5">
        <h3 className="font-bold text-slate-900 text-base mb-1">Booking Acquisition Channels</h3>
        <p className="text-xs text-slate-500 mb-4">Derived live from recorded bookings</p>
        {channelData.length === 0 ? (
          <p className="text-xs text-slate-400 py-4">No bookings recorded yet.</p>
        ) : (
          <div className="space-y-3">
            {channelData.map((row) => (
              <div key={row.source} className="space-y-1">
                <div className="flex justify-between text-xs font-semibold text-slate-800">
                  <span>{row.source}</span>
                  <span>
                    {row.value} ({row.percentage})
                  </span>
                </div>
                <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-primary rounded-full"
                    style={{ width: row.percentage }}
                  />
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
