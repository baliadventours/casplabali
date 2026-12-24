import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  Maximize2,
  Minimize2,
  Nfc,
  RotateCcw,
} from 'lucide-react';
import { useContinuousNfcScanner } from '../components/Admin/useContinuousNfcScanner';
import { ItemDomainIcon } from '../components/Admin/CategoryModuleHub';
import { playNfcBeep } from '../components/Admin/nfcHubHelpers';
import { CategoryModuleKey } from '../lib/categoryModules';
import { cn } from '../lib/utils';

interface KioskEntitlementItem {
  id: string;
  label: string;
  category: string;
  categoryKey: string;
  isRedeemed: boolean;
  redeemedAt?: string;
  source: 'package' | 'pos_addon';
}

interface KioskLookupResult {
  found: boolean;
  reason?: string;
  bandStatus?: string;
  bandNumber?: string;
  guestName?: string;
  bookingCode?: string;
  tourTitle?: string;
  date?: string;
  guestsCount?: number;
  pointsBalance?: number;
  pointsValueIdr?: number;
  items?: KioskEntitlementItem[];
}

const AUTO_RESET_SECONDS = 45;

function formatTimeShort(raw?: string): string {
  if (!raw) return '';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function formatIdr(value: number): string {
  return `Rp ${Math.round(Number(value || 0)).toLocaleString('id-ID')}`;
}

function toSafeCategoryKey(val?: string): CategoryModuleKey {
  if (val === 'package' || val === 'tour' || val === 'boat' || val === 'watersport' || val === 'fnb') {
    return val;
  }
  return 'tour';
}

export default function GuestKioskPage() {
  const [result, setResult] = useState<KioskLookupResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [manualCode, setManualCode] = useState('');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState<number>(AUTO_RESET_SECONDS);

  const manualInputRef = useRef<HTMLInputElement>(null);

  // Track browser fullscreen state
  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const toggleFullscreen = useCallback(async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // Fullscreen may be blocked by iframe or browser policy
    }
  }, []);

  const resetScreen = useCallback(() => {
    setResult(null);
    setErrorMsg(null);
    setManualCode('');
    setSecondsLeft(AUTO_RESET_SECONDS);
  }, []);

  // Auto-clear guest view after idle window so the screen stays ready for the next guest
  useEffect(() => {
    if (!result && !errorMsg) return;
    setSecondsLeft(AUTO_RESET_SECONDS);
    const interval = window.setInterval(() => {
      setSecondsLeft((prev) => {
        if (prev <= 1) {
          window.clearInterval(interval);
          setResult(null);
          setErrorMsg(null);
          setManualCode('');
          return AUTO_RESET_SECONDS;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(interval);
  }, [result, errorMsg]);

  const lookupBand = useCallback(async (rawCode: string) => {
    const clean = rawCode.trim();
    if (!clean) return;
    setLoading(true);
    setErrorMsg(null);

    try {
      const res = await fetch(`/api/kiosk/lookup?code=${encodeURIComponent(clean)}`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      const data = (await res.json().catch(() => ({}))) as KioskLookupResult & { error?: string };

      if (!res.ok) {
        throw new Error(data?.error || 'Could not check wristband right now.');
      }

      if (!data.found) {
        playNfcBeep('err');
        setResult(null);
        setErrorMsg('Wristband not recognized. Please tap again or ask our staff for assistance.');
        return;
      }

      playNfcBeep('ok');
      setResult(data);
      setManualCode('');
    } catch (err: any) {
      playNfcBeep('err');
      setResult(null);
      setErrorMsg(err?.message || 'Unable to read booking information right now.');
    } finally {
      setLoading(false);
    }
  }, []);

  const scanner = useContinuousNfcScanner({
    enabled: true,
    cooldownMs: 2200,
    onScan: (payload) => {
      const token = payload.bandBookingId || payload.uid || payload.lookupKey || payload.raw;
      if (token) {
        void lookupBand(token);
      }
    },
    onReadError: (msg) => {
      setErrorMsg(msg);
    },
  });

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualCode.trim()) return;
    void lookupBand(manualCode.trim());
  };

  const unredeemedItems = useMemo(
    () => (result?.items || []).filter((item) => !item.isRedeemed),
    [result]
  );

  const redeemedItems = useMemo(
    () => (result?.items || []).filter((item) => item.isRedeemed),
    [result]
  );

  const isUnassigned = result?.found && result.bandStatus === 'ready_unassigned';

  return (
    <div className="min-h-screen w-full bg-[#F8FAFC] text-slate-900 flex flex-col select-none">
      {/* Minimal Single-Row Header: Brand Wordmark + Fullscreen Action Only */}
      <header className="w-full px-6 sm:px-10 py-5 flex items-center justify-between border-b border-slate-200/80 bg-white">
        <span className="text-lg font-semibold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
          Caspla Bali
        </span>
        <button
          type="button"
          onClick={toggleFullscreen}
          className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 transition-colors cursor-pointer whitespace-nowrap shrink-0"
        >
          {isFullscreen ? (
            <>
              <Minimize2 className="h-3.5 w-3.5 text-slate-500" />
              <span>Exit Full Screen</span>
            </>
          ) : (
            <>
              <Maximize2 className="h-3.5 w-3.5 text-slate-500" />
              <span>Full Screen</span>
            </>
          )}
        </button>
      </header>

      {/* Main Centered Content Area */}
      <main className="flex-1 flex flex-col items-center justify-center px-6 py-10 sm:py-14">
        {loading ? (
          <div className="flex flex-col items-center justify-center gap-4 text-center">
            <Loader2 className="h-10 w-10 animate-spin text-[#0F766E]" />
            <p className="text-base font-medium text-slate-700">Reading wristband...</p>
          </div>
        ) : result?.found ? (
          <div className="w-full max-w-3xl bg-white border border-slate-200 rounded-2xl overflow-hidden">
            {isUnassigned ? (
              <div className="p-8 sm:p-12 text-center space-y-4">
                <div className="mx-auto h-14 w-14 rounded-full bg-slate-100 border border-slate-200 flex items-center justify-center text-slate-600">
                  <Nfc className="h-7 w-7" />
                </div>
                <h1 className="text-2xl font-semibold text-slate-900 text-balance">
                  Wristband Ready — Not Linked Yet
                </h1>
                <p className="text-sm text-slate-600 max-w-md mx-auto">
                  {result.bandNumber ? `Band #${result.bandNumber} ` : 'This wristband '}
                  is not linked to a booking yet. Please visit the Ticketing Desk to activate your trip.
                </p>
              </div>
            ) : (
              <>
                {/* Guest Summary & Points Balance */}
                <div className="p-6 sm:p-8 border-b border-slate-200 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-6">
                  <div className="space-y-1.5 min-w-0">
                    <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-900 truncate">
                      {result.guestName || 'Guest'}
                    </h1>
                    <p className="text-base font-medium text-slate-700">
                      {result.tourTitle || 'Caspla Bali Experience'}
                    </p>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 pt-0.5 tabular-nums">
                      {result.date && <span>{result.date}</span>}
                      {result.date && result.bookingCode && <span aria-hidden="true">·</span>}
                      {result.bookingCode && <span>Ref {result.bookingCode}</span>}
                      {result.bandNumber && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>Band #{result.bandNumber}</span>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Points Balance */}
                  <div className="sm:text-right shrink-0">
                    <p className="text-xs font-medium text-slate-500">Points Balance</p>
                    <p className="text-3xl sm:text-4xl font-bold text-[#0F766E] tabular-nums tracking-tight mt-0.5">
                      {Number(result.pointsBalance || 0).toLocaleString('id-ID')}{' '}
                      <span className="text-base font-semibold text-slate-500">pts</span>
                    </p>
                    <p className="text-xs text-slate-500 tabular-nums mt-0.5">
                      {formatIdr(result.pointsValueIdr || 0)}
                    </p>
                  </div>
                </div>

                {/* Unredeemed vs Redeemed Lists */}
                <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-slate-200">
                  {/* Unredeemed / Remaining */}
                  <section className="p-6 sm:p-8 space-y-4">
                    <div className="flex items-baseline justify-between gap-2">
                      <h2 className="text-sm font-semibold text-slate-900">Unredeemed</h2>
                      <span className="text-xs text-slate-500 tabular-nums">
                        {unredeemedItems.length} remaining
                      </span>
                    </div>

                    {unredeemedItems.length === 0 ? (
                      <p className="text-sm text-slate-500 py-4">
                        All included items have been redeemed.
                      </p>
                    ) : (
                      <ul className="divide-y divide-slate-100">
                        {unredeemedItems.map((item) => (
                          <li key={item.id} className="py-3 flex items-center gap-3">
                            <div className="h-8 w-8 rounded-lg bg-[#F0FDFA] border border-[#99F6E4] text-[#0F766E] flex items-center justify-center shrink-0">
                              <ItemDomainIcon
                                label={item.label}
                                categoryKey={toSafeCategoryKey(item.categoryKey)}
                                className="h-4 w-4"
                              />
                            </div>
                            <div className="min-w-0 flex-1">
                              <p className="text-sm font-medium text-slate-900 truncate">
                                {item.label}
                              </p>
                              {item.source === 'pos_addon' && (
                                <p className="text-xs text-slate-500">Add-on purchase</p>
                              )}
                            </div>
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>

                  {/* Redeemed */}
                  <section className="p-6 sm:p-8 space-y-4 bg-slate-50/40">
                    <div className="flex items-baseline justify-between gap-2">
                      <h2 className="text-sm font-semibold text-slate-900">Redeemed</h2>
                      <span className="text-xs text-slate-500 tabular-nums">
                        {redeemedItems.length} completed
                      </span>
                    </div>

                    {redeemedItems.length === 0 ? (
                      <p className="text-sm text-slate-500 py-4">
                        No items redeemed yet.
                      </p>
                    ) : (
                      <ul className="divide-y divide-slate-200/70">
                        {redeemedItems.map((item) => {
                          const t = formatTimeShort(item.redeemedAt);
                          return (
                            <li key={item.id} className="py-3 flex items-center justify-between gap-3">
                              <div className="flex items-center gap-3 min-w-0">
                                <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                                <span className="text-sm text-slate-600 truncate">
                                  {item.label}
                                </span>
                              </div>
                              {t && (
                                <span className="text-xs text-slate-400 tabular-nums shrink-0">
                                  {t}
                                </span>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </section>
                </div>
              </>
            )}

            {/* Quiet Footer Row */}
            <div className="px-6 sm:px-8 py-4 border-t border-slate-200 bg-slate-50 flex items-center justify-between gap-4">
              <span className="text-xs text-slate-500 tabular-nums">
                Clearing automatically in {secondsLeft}s
              </span>
              <button
                type="button"
                onClick={resetScreen}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>Done</span>
              </button>
            </div>
          </div>
        ) : (
          /* Idle / Ready-to-Scan View */
          <div className="w-full max-w-lg text-center space-y-8">
            <div className="space-y-5">
              <div className="mx-auto h-24 w-24 rounded-full bg-[#F0FDFA] border border-[#99F6E4] flex items-center justify-center text-[#0F766E]">
                <Nfc className="h-11 w-11" />
              </div>

              <div className="space-y-2.5">
                <h1 className="text-3xl sm:text-4xl font-semibold tracking-tight text-slate-900 text-balance">
                  Tap Your Wristband
                </h1>
                <p className="text-base text-slate-600 max-w-md mx-auto">
                  Hold your wristband against the reader to view your booking, points balance, and remaining activities.
                </p>
              </div>
            </div>

            {scanner.supportsWebNfc && scanner.status === 'tap_to_arm' && (
              <div>
                <button
                  type="button"
                  onClick={() => void scanner.armScanner()}
                  className="inline-flex items-center justify-center gap-2 px-6 py-3 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Nfc className="h-4 w-4" />
                  <span>Enable NFC Reader</span>
                </button>
              </div>
            )}

            {errorMsg && (
              <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 flex items-center justify-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{errorMsg}</span>
              </div>
            )}

            {/* Discreet Manual Fallback Input */}
            <form
              onSubmit={handleManualSubmit}
              className="pt-4 border-t border-slate-200/80 flex items-center gap-2 max-w-sm mx-auto"
            >
              <input
                ref={manualInputRef}
                type="text"
                value={manualCode}
                onChange={(e) => setManualCode(e.target.value)}
                placeholder="Or enter Band ID / Booking Code"
                aria-label="Band ID or Booking Code"
                className={cn(
                  'flex-1 px-3.5 py-2.5 rounded-lg border border-slate-200 bg-white text-sm text-slate-900',
                  'placeholder:text-slate-400 focus:outline-none focus:border-[#0F766E] transition-colors'
                )}
              />
              <button
                type="submit"
                disabled={!manualCode.trim()}
                className="px-4 py-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 text-sm font-medium text-slate-700 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                Check
              </button>
            </form>
          </div>
        )}
      </main>
    </div>
  );
}
