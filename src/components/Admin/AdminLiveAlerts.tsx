import React, { useEffect, useRef } from 'react';
import { ArrowRight, Bell, Radio, Volume2, VolumeX, X } from 'lucide-react';
import { cn } from '../../lib/utils';

export interface LiveAlertToast {
  id: string;
  bookingId?: string;
  sourceLabel: string;
  title: string;
  guestName: string;
  tourTitle: string;
  date?: string;
  pax?: number;
  createdAt: number;
  kind: 'booking' | 'inquiry';
}

const SOUND_MUTE_KEY = 'caspla_admin_sound_muted';

let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctx = window.AudioContext || (window as any).webkitAudioContext;
  if (!Ctx) return null;
  if (!sharedAudioCtx) {
    sharedAudioCtx = new Ctx();
  }
  return sharedAudioCtx;
}

export function isAlertSoundMuted(): boolean {
  try {
    return window.localStorage.getItem(SOUND_MUTE_KEY) === '1';
  } catch {
    return false;
  }
}

export function setAlertSoundMuted(muted: boolean): void {
  try {
    window.localStorage.setItem(SOUND_MUTE_KEY, muted ? '1' : '0');
  } catch {
    // ignore storage errors
  }
}

/**
 * Plays a crisp, pleasant synthesized notification chime via the Web Audio API
 * (zero external network dependency, respects mute preference).
 */
export function playNotificationChime(variant: 'booking' | 'inquiry' = 'booking', force = false): void {
  if (!force && isAlertSoundMuted()) return;
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }

    const now = ctx.currentTime;
    const notes =
      variant === 'booking'
        ? [
            { freq: 587.33, start: 0, dur: 0.16, peak: 0.13 }, // D5
            { freq: 880.0, start: 0.13, dur: 0.28, peak: 0.15 }, // A5
            { freq: 1174.66, start: 0.26, dur: 0.36, peak: 0.1 }, // D6
          ]
        : [
            { freq: 659.25, start: 0, dur: 0.18, peak: 0.1 }, // E5
            { freq: 783.99, start: 0.14, dur: 0.26, peak: 0.1 }, // G5
          ];

    notes.forEach(({ freq, start, dur, peak }) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + start);
      gain.gain.setValueAtTime(0.0001, now + start);
      gain.gain.exponentialRampToValueAtTime(peak, now + start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + start + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + start);
      osc.stop(now + start + dur + 0.02);
    });
  } catch {
    // autoplay may be blocked until first user gesture
  }
}

/**
 * Unlocks AudioContext on the first user click/keydown so later live booking chimes always play.
 */
export function useUnlockAudioOnFirstGesture(): void {
  useEffect(() => {
    const unlock = () => {
      const ctx = getAudioContext();
      if (ctx && ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
    window.addEventListener('pointerdown', unlock, { passive: true });
    window.addEventListener('keydown', unlock, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }, []);
}

interface TicketingBandAlertBannerProps {
  bandsToWriteToday: number;
  bookingsNeedingBandsToday: number;
  upcomingBandsPending?: number;
  onWriteNow: () => void;
  onDismiss: () => void;
}

export const TicketingBandAlertBanner: React.FC<TicketingBandAlertBannerProps> = ({
  bandsToWriteToday,
  bookingsNeedingBandsToday,
  upcomingBandsPending = 0,
  onWriteNow,
  onDismiss,
}) => {
  if (bandsToWriteToday <= 0) return null;

  const bandNoun = bandsToWriteToday === 1 ? 'band needs' : 'bands need';
  const bookingNoun = bookingsNeedingBandsToday === 1 ? 'booking' : 'bookings';

  return (
    <div
      role="status"
      aria-live="polite"
      className="relative overflow-hidden rounded-2xl bg-gradient-to-r from-[#0F172A] via-[#134E4A] to-[#0F766E] text-white border border-teal-800/60 shadow-sm"
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -right-12 -top-12 h-44 w-44 rounded-full bg-teal-300/15 blur-2xl"
      />
      <div className="relative px-4 py-3.5 sm:px-5 sm:py-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3.5 min-w-0">
          <div className="h-12 min-w-[3rem] px-2.5 rounded-xl bg-white/12 border border-white/20 flex items-center justify-center shrink-0 tabular-nums">
            <span className="text-xl font-bold tracking-tight text-white">
              {bandsToWriteToday}
            </span>
          </div>

          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs font-medium text-teal-100/90">
              <Radio className="h-3.5 w-3.5 shrink-0 text-teal-200" />
              <span>Ticketing Queue · Today</span>
            </div>
            <p className="text-[15px] sm:text-base font-bold text-white leading-snug mt-0.5">
              There {bandsToWriteToday === 1 ? 'is' : 'are'} {bandsToWriteToday} {bandNoun} to be written today.
            </p>
            <p className="text-xs text-teal-100/80 mt-0.5 tabular-nums">
              Across {bookingsNeedingBandsToday} {bookingNoun} scheduled today
              {upcomingBandsPending > 0 ? ` · ${upcomingBandsPending} more upcoming` : ''}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0 ml-auto">
          <button
            type="button"
            onClick={onWriteNow}
            className="h-10 px-4 rounded-xl bg-white text-[#0F172A] hover:bg-teal-50 font-bold text-xs sm:text-sm inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shadow-xs"
          >
            <span>Write Bands</span>
            <ArrowRight className="h-4 w-4 shrink-0" />
          </button>
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss today's wristband reminder"
            title="Dismiss reminder"
            className="h-9 w-9 rounded-lg text-teal-100/80 hover:text-white hover:bg-white/10 flex items-center justify-center transition-colors cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );
};

interface LiveBookingToastItemProps {
  toast: LiveAlertToast;
  soundMuted: boolean;
  onToggleSound: () => void;
  onOpen: (toast: LiveAlertToast) => void;
  onDismiss: (id: string) => void;
}

const LiveBookingToastItem: React.FC<LiveBookingToastItemProps> = ({
  toast,
  soundMuted,
  onToggleSound,
  onOpen,
  onDismiss,
}) => {
  const pausedRef = useRef(false);

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (pausedRef.current) return;
      if (Date.now() - toast.createdAt > 10000) {
        onDismiss(toast.id);
      }
    }, 500);
    return () => window.clearInterval(timer);
  }, [toast.id, toast.createdAt, onDismiss]);

  return (
    <div
      role="alert"
      onMouseEnter={() => {
        pausedRef.current = true;
      }}
      onMouseLeave={() => {
        pausedRef.current = false;
      }}
      className={cn(
        'w-full max-w-sm rounded-2xl bg-white border border-slate-200 shadow-lg overflow-hidden transition-all duration-200'
      )}
    >
      <div className="p-4 space-y-2.5">
        <div className="flex items-start justify-between gap-2.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className={cn(
                'h-9 w-9 rounded-xl flex items-center justify-center shrink-0',
                toast.kind === 'booking'
                  ? 'bg-teal-50 text-[#0F766E]'
                  : 'bg-amber-50 text-amber-700'
              )}
            >
              <Bell className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <p className="text-[11px] font-semibold text-[#0F766E] leading-tight">
                {toast.sourceLabel}
              </p>
              <h5 className="text-sm font-bold text-slate-950 truncate leading-snug">
                {toast.title}
              </h5>
            </div>
          </div>

          <div className="flex items-center gap-0.5 shrink-0">
            <button
              type="button"
              onClick={onToggleSound}
              title={soundMuted ? 'Unmute alert sound' : 'Mute alert sound'}
              aria-label={soundMuted ? 'Unmute alert sound' : 'Mute alert sound'}
              className="h-7 w-7 rounded-lg text-slate-400 hover:text-slate-800 hover:bg-slate-100 flex items-center justify-center transition-colors cursor-pointer"
            >
              {soundMuted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
            </button>
            <button
              type="button"
              onClick={() => onDismiss(toast.id)}
              aria-label="Dismiss notification"
              className="h-7 w-7 rounded-lg text-slate-400 hover:text-slate-800 hover:bg-slate-100 flex items-center justify-center transition-colors cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div className="pl-11.5 space-y-0.5">
          <p className="text-xs font-semibold text-slate-900 truncate">
            {toast.guestName}
          </p>
          <p className="text-xs text-slate-600 truncate">
            {toast.tourTitle}
          </p>
          {(toast.date || (toast.pax && toast.pax > 0)) && (
            <p className="text-[11px] text-slate-500 tabular-nums pt-0.5">
              {[
                toast.date || '',
                toast.pax && toast.pax > 0 ? `${toast.pax} pax` : '',
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          )}
        </div>

        <div className="pt-1 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={() => onOpen(toast)}
            className="h-8 px-3.5 rounded-lg bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer"
          >
            <span>{toast.kind === 'booking' ? 'View Booking' : 'Open Inquiries'}</span>
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
};

interface LiveBookingToastStackProps {
  toasts: LiveAlertToast[];
  soundMuted: boolean;
  onToggleSound: () => void;
  onOpen: (toast: LiveAlertToast) => void;
  onDismiss: (id: string) => void;
}

export const LiveBookingToastStack: React.FC<LiveBookingToastStackProps> = ({
  toasts,
  soundMuted,
  onToggleSound,
  onOpen,
  onDismiss,
}) => {
  if (toasts.length === 0) return null;

  return (
    <div
      aria-live="polite"
      className="fixed bottom-20 lg:bottom-5 right-4 z-[260] flex flex-col gap-2.5 w-[calc(100vw-2rem)] max-w-sm pointer-events-auto"
    >
      {toasts.slice(0, 3).map((toast) => (
        <LiveBookingToastItem
          key={toast.id}
          toast={toast}
          soundMuted={soundMuted}
          onToggleSound={onToggleSound}
          onOpen={onOpen}
          onDismiss={onDismiss}
        />
      ))}
    </div>
  );
};
