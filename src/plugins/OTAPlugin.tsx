import React, { useEffect, useState, useMemo } from 'react';
import {
  collection,
  onSnapshot,
  updateDoc,
  setDoc,
  doc,
  getDocs,
  deleteDoc,
} from 'firebase/firestore';
import {
  Globe2,
  Lock,
  Unlock,
  Sliders,
  ArrowUpRight,
} from 'lucide-react';
import { db } from '../lib/firebase';
import { Booking, Tour } from '../types';
import { formatAccountingPrice, toIDR } from '../components/Admin/Accounting/accountingTypes';

interface OTAPluginProps {
  bookings: Booking[];
  tours: Tour[];
}

interface OtaChannel {
  id: string;
  name: 'Viator (Tripadvisor)' | 'GetYourGuide' | 'Klook' | 'Airbnb Experiences';
  code: 'viator' | 'getyourguide' | 'klook' | 'airbnb';
  connected: boolean;
  commissionPercent: number;
  markupPercent: number;
  sharedDailyAllotment: number;
  stopSellActive: boolean;
  lastSyncIso: string;
}

export default function OTAPlugin({ bookings, tours }: OTAPluginProps) {
  const [channels, setChannels] = useState<OtaChannel[]>([]);

  useEffect(() => {
    const unsubChannels = onSnapshot(
      collection(db, 'ota_channels'),
      (snap) => {
        const list = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<OtaChannel, 'id'>),
        }));
        setChannels(list);
      },
      (err) => console.warn('[OTAPlugin] channels listener:', err.message)
    );

    // Purge any old simulated OTA webhook logs
    const unsubLogs = onSnapshot(
      collection(db, 'ota_sync_logs'),
      (snap) => {
        snap.docs.forEach((d) => {
          const data = d.data() as any;
          const guest = String(data.guestName || '').toLowerCase();
          if (
            guest === 'oliver bennett' ||
            guest === 'hannah müller' ||
            guest === 'lucas dubois' ||
            guest === 'mia anderson'
          ) {
            deleteDoc(doc(db, 'ota_sync_logs', d.id)).catch(() => {});
          }
        });
      },
      () => {}
    );

    return () => {
      unsubChannels();
      unsubLogs();
    };
  }, []);

  // Initialize default OTA channel rate configs if empty
  useEffect(() => {
    const initChannels = async () => {
      try {
        const snap = await getDocs(collection(db, 'ota_channels'));
        if (snap.empty) {
          const nowIso = new Date().toISOString();
          const defaults: OtaChannel[] = [
            {
              id: 'viator',
              name: 'Viator (Tripadvisor)',
              code: 'viator',
              connected: true,
              commissionPercent: 22,
              markupPercent: 15,
              sharedDailyAllotment: 40,
              stopSellActive: false,
              lastSyncIso: nowIso,
            },
            {
              id: 'getyourguide',
              name: 'GetYourGuide',
              code: 'getyourguide',
              connected: true,
              commissionPercent: 25,
              markupPercent: 18,
              sharedDailyAllotment: 40,
              stopSellActive: false,
              lastSyncIso: nowIso,
            },
            {
              id: 'klook',
              name: 'Klook',
              code: 'klook',
              connected: true,
              commissionPercent: 20,
              markupPercent: 12,
              sharedDailyAllotment: 35,
              stopSellActive: false,
              lastSyncIso: nowIso,
            },
            {
              id: 'airbnb',
              name: 'Airbnb Experiences',
              code: 'airbnb',
              connected: true,
              commissionPercent: 20,
              markupPercent: 10,
              sharedDailyAllotment: 24,
              stopSellActive: false,
              lastSyncIso: nowIso,
            },
          ];
          for (const ch of defaults) {
            await setDoc(doc(db, 'ota_channels', ch.id), ch);
          }
        }
      } catch (e) {}
    };
    initChannels();
  }, []);

  const handleToggleConnection = async (ch: OtaChannel) => {
    await updateDoc(doc(db, 'ota_channels', ch.id), {
      connected: !ch.connected,
      lastSyncIso: new Date().toISOString(),
    });
  };

  const handleToggleStopSell = async (ch: OtaChannel) => {
    await updateDoc(doc(db, 'ota_channels', ch.id), {
      stopSellActive: !ch.stopSellActive,
      lastSyncIso: new Date().toISOString(),
    });
  };

  const handleUpdateRates = async (
    ch: OtaChannel,
    commissionPercent: number,
    markupPercent: number
  ) => {
    await updateDoc(doc(db, 'ota_channels', ch.id), {
      commissionPercent,
      markupPercent,
      lastSyncIso: new Date().toISOString(),
    });
  };

  // Live OTA & Agent Bookings from real `bookings`
  const otaAndPartnerBookings = useMemo(() => {
    return bookings.filter(
      (b) =>
        b.status !== 'cancelled' &&
        (String(b.bookingSource || '').toLowerCase().includes('ota') ||
          String(b.bookingSource || '').toLowerCase().includes('viator') ||
          String(b.bookingSource || '').toLowerCase().includes('getyourguide') ||
          String(b.bookingSource || '').toLowerCase().includes('klook') ||
          String(b.bookingSource || '').toLowerCase().includes('globaltix') ||
          Boolean(b.agentName))
    );
  }, [bookings]);

  return (
    <div className="space-y-5">
      <div className="bg-[#FAFBFD] p-5 rounded-2xl border border-[#EEF2F6] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-primary">
            <Globe2 className="w-4 h-4" />
            <span>Global Distribution & Channel Manager</span>
          </div>
          <h1 className="text-xl font-bold text-slate-900 mt-1">
            OTA & Partner Channel Rate Configuration
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Manage commission rates, retail markups, and shared daily allotments across partner channels.
          </p>
        </div>
      </div>

      {/* Connected OTA Channel Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
        {channels.map((ch) => (
          <div
            key={ch.id}
            className="bg-[#FAFBFD] rounded-2xl border border-[#EEF2F6] p-5 flex flex-col justify-between space-y-3"
          >
            <div>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <span className="text-[10px] font-mono font-bold uppercase text-primary">
                    {ch.connected ? 'ACTIVE CHANNEL' : 'PAUSED'}
                  </span>
                  <h3 className="text-sm font-bold text-slate-900 mt-0.5">{ch.name}</h3>
                </div>
                <button
                  type="button"
                  onClick={() => handleToggleConnection(ch)}
                  className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${
                    ch.connected ? 'bg-primary' : 'bg-slate-300'
                  }`}
                >
                  <span
                    className={`inline-block h-4 w-4 transform rounded-full bg-white transition ${
                      ch.connected ? 'translate-x-4' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2 mt-3 font-mono text-xs">
                <div className="p-2.5 rounded-xl bg-white border border-[#EEF2F6]">
                  <label className="block text-[10px] font-sans text-slate-400">
                    Commission %
                  </label>
                  <input
                    type="number"
                    value={ch.commissionPercent}
                    onChange={(e) =>
                      handleUpdateRates(ch, Number(e.target.value), ch.markupPercent)
                    }
                    className="w-full font-bold text-primary bg-transparent mt-0.5 focus:outline-none"
                  />
                </div>
                <div className="p-2.5 rounded-xl bg-white border border-[#EEF2F6]">
                  <label className="block text-[10px] font-sans text-slate-400">
                    Retail Markup %
                  </label>
                  <input
                    type="number"
                    value={ch.markupPercent}
                    onChange={(e) =>
                      handleUpdateRates(ch, ch.commissionPercent, Number(e.target.value))
                    }
                    className="w-full font-bold text-emerald-700 bg-transparent mt-0.5 focus:outline-none"
                  />
                </div>
              </div>
            </div>

            <div className="pt-2.5 border-t border-[#EEF2F6] flex items-center justify-between text-xs font-mono">
              <span className="text-slate-600">
                Allotment: <strong>{ch.sharedDailyAllotment}</strong>
              </span>
              <button
                type="button"
                onClick={() => handleToggleStopSell(ch)}
                className={`flex items-center gap-1 px-2.5 py-1 rounded-lg font-sans font-semibold text-[10px] cursor-pointer ${
                  ch.stopSellActive
                    ? 'bg-rose-100 text-rose-700'
                    : 'bg-brand-soft text-primary'
                }`}
              >
                {ch.stopSellActive ? (
                  <>
                    <Lock className="w-3 h-3" /> STOP-SELL ON
                  </>
                ) : (
                  <>
                    <Unlock className="w-3 h-3" /> SELLING OPEN
                  </>
                )}
              </button>
            </div>
          </div>
        ))}
      </div>

      {/* Rate Parity Matrix for Live Tours */}
      <div className="bg-white rounded-2xl border border-[#EEF2F6] overflow-hidden">
        <div className="px-5 py-4 border-b border-[#EEF2F6] bg-[#FAFBFD] flex items-center justify-between">
          <div>
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Multi-Channel Rate Parity & Net Margin Matrix (Live Tours)
            </h3>
          </div>
          <Sliders className="w-4 h-4 text-slate-400" />
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-[10px] font-bold uppercase text-slate-500">
                <th className="py-2.5 px-4">Tour Package</th>
                <th className="py-2.5 px-3 text-right">Direct Base Rate</th>
                <th className="py-2.5 px-3 text-right">Viator Retail / Net</th>
                <th className="py-2.5 px-3 text-right">GYG Retail / Net</th>
                <th className="py-2.5 px-4 text-right">Klook Retail / Net</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
              {tours.map((t) => {
                const rawPrice = Number(
                  t.discountPrice || t.regularPrice || (t as any).price || 0
                );
                const directIDR = toIDR(rawPrice);
                const viatorRetail = directIDR * 1.15;
                const viatorNet = viatorRetail * (1 - 0.22);
                const gygRetail = directIDR * 1.18;
                const gygNet = gygRetail * (1 - 0.25);
                const klookRetail = directIDR * 1.12;
                const klookNet = klookRetail * (1 - 0.2);

                return (
                  <tr key={t.id} className="hover:bg-slate-50">
                    <td className="py-2.5 px-4 font-sans font-semibold text-slate-900">
                      {t.title}
                    </td>
                    <td className="py-2.5 px-3 text-right font-bold text-slate-900">
                      {formatAccountingPrice(directIDR, 'IDR')}
                    </td>
                    <td className="py-2.5 px-3 text-right">
                      <span className="text-slate-700">{formatAccountingPrice(viatorRetail, 'IDR')}</span>
                      <span className="text-slate-400"> · </span>
                      <span className="text-emerald-700 font-bold">{formatAccountingPrice(viatorNet, 'IDR')}</span>
                    </td>
                    <td className="py-2.5 px-3 text-right">
                      <span className="text-slate-700">{formatAccountingPrice(gygRetail, 'IDR')}</span>
                      <span className="text-slate-400"> · </span>
                      <span className="text-emerald-700 font-bold">{formatAccountingPrice(gygNet, 'IDR')}</span>
                    </td>
                    <td className="py-2.5 px-4 text-right">
                      <span className="text-slate-700">{formatAccountingPrice(klookRetail, 'IDR')}</span>
                      <span className="text-slate-400"> · </span>
                      <span className="text-emerald-700 font-bold">{formatAccountingPrice(klookNet, 'IDR')}</span>
                    </td>
                  </tr>
                );
              })}
              {tours.length === 0 && (
                <tr>
                  <td colSpan={5} className="py-6 text-center font-sans text-slate-400">
                    No active tours found.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Live Imported OTA & Partner Bookings */}
      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
              Live OTA & Agent Bookings ({otaAndPartnerBookings.length})
            </h3>
          </div>
          <ArrowUpRight className="w-4 h-4 text-teal-600" />
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-[10px] font-bold uppercase text-slate-500">
                <th className="py-2.5 px-4">Booking / Cust ID</th>
                <th className="py-2.5 px-3">Channel / Agent</th>
                <th className="py-2.5 px-3">Guest · Experience</th>
                <th className="py-2.5 px-3 text-right">Gross Amount</th>
                <th className="py-2.5 px-3 text-right">Commission</th>
                <th className="py-2.5 px-4 text-right">Net Settlement</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
              {otaAndPartnerBookings.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center font-sans text-slate-400">
                    No OTA or partner bookings recorded yet. Import an OTA voucher or create an agent-referred booking in Bookings Management.
                  </td>
                </tr>
              ) : (
                otaAndPartnerBookings.map((b) => {
                  const grossIDR = toIDR(b.totalAmount || 0);
                  const commPct = Number(b.agentCommissionPercent || 0);
                  const rawComm =
                    b.agentCommissionAmount !== undefined
                      ? Number(b.agentCommissionAmount)
                      : (Number(b.totalAmount || 0) * commPct) / 100;
                  const commIDR = toIDR(rawComm);
                  const netIDR = Math.max(0, grossIDR - commIDR);

                  return (
                    <tr key={b.id} className="hover:bg-slate-50">
                      <td className="py-2.5 px-4 font-bold text-slate-900">
                        {b.customerId || `#${b.id.slice(-6).toUpperCase()}`}
                      </td>
                      <td className="py-2.5 px-3 font-sans font-semibold text-teal-700">
                        {b.agentName ? `Agent: ${b.agentName}` : b.bookingSource}
                      </td>
                      <td className="py-2.5 px-3 font-sans">
                        <span className="font-bold text-slate-900">{b.customerData?.fullName}</span>
                        <span className="text-slate-400"> · </span>
                        <span className="text-slate-600">{b.tourTitle}</span>
                      </td>
                      <td className="py-2.5 px-3 text-right text-slate-900">
                        {formatAccountingPrice(grossIDR, 'IDR')}
                      </td>
                      <td className="py-2.5 px-3 text-right text-amber-700">
                        {commIDR > 0 ? `-${formatAccountingPrice(commIDR, 'IDR')} (${commPct}%)` : '—'}
                      </td>
                      <td className="py-2.5 px-4 text-right font-bold text-emerald-700">
                        {formatAccountingPrice(netIDR, 'IDR')}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
