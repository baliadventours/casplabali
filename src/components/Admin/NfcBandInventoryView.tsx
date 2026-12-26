import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Plus,
  Radio,
  RotateCcw,
  ScanLine,
  Search,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { auth } from '../../lib/firebase';
import { Booking, UserProfile } from '../../types';
import { cn } from '../../lib/utils';
import {
  canRegisterPhysicalBand,
  NormalizedRole,
} from '../../lib/rbac';
import { logSystemEvent } from '../../lib/systemLogger';
import { DeleteRequestTarget } from './DeleteRequestModal';
import {
  parsePhysicalBandId,
  physicalIdsMatch,
} from '../../lib/nfcEngine';
import {
  clearPendingSanitationBands,
  getBandCoinBalance,
  playNfcBeep,
  RegisteredBandItem,
  registerPhysicalBandsToInventory,
  removeBandFromInventory,
  resolveBandFromInventory,
  StoredWristbandDoc,
  updateRegisteredBandItem,
  useRegisteredBandInventory,
} from './nfcHubHelpers';
import BandReturnCleanModal from './BandReturnCleanModal';
import { useContinuousNfcScanner } from './useContinuousNfcScanner';

interface NfcBandInventoryViewProps {
  wristbands?: StoredWristbandDoc[];
  bookings?: Booking[];
  soundEnabled?: boolean;
  currentUserProfile?: UserProfile | null;
  effectiveRole?: NormalizedRole;
  openAddModalToken?: number;
  onRequestDelete?: (target: DeleteRequestTarget) => void;
  onAssignBandToWrite?: (bandId: string, bookingId?: string) => void;
  onOpenBandInReader?: (bandBookingIdOrUid: string) => void;
}

interface BandRow {
  band: RegisteredBandItem;
  activeDoc?: StoredWristbandDoc;
  activeBooking?: Booking;
  inUse: boolean;
  needsClear: boolean;
  coins: number;
  guestName: string;
  bookingCode: string;
}

export default function NfcBandInventoryView({
  wristbands = [],
  bookings = [],
  soundEnabled = true,
  currentUserProfile,
  effectiveRole,
  openAddModalToken = 0,
}: NfcBandInventoryViewProps) {
  const canManageStock = canRegisterPhysicalBand(
    effectiveRole || currentUserProfile?.role,
    effectiveRole ? undefined : currentUserProfile?.email
  );

  const { bands, loading } = useRegisteredBandInventory();

  const [manualInput, setManualInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [filterTab, setFilterTab] = useState<'all' | 'ready' | 'needs_clear' | 'in_use'>('all');
  const [isSaving, setIsSaving] = useState(false);
  const [clearingId, setClearingId] = useState<string | null>(null);
  const [isClearingAll, setIsClearingAll] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const [returnModalRow, setReturnModalRow] = useState<BandRow | null>(null);
  const [sessionAddedCount, setSessionAddedCount] = useState(0);
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'warning' | 'error' | 'info';
    title: string;
    message?: string;
  } | null>(null);

  const manualInputRef = useRef<HTMLInputElement>(null);
  const bandsRef = useRef<RegisteredBandItem[]>(bands);

  useEffect(() => {
    bandsRef.current = bands;
  }, [bands]);

  useEffect(() => {
    if (openAddModalToken > 0) {
      manualInputRef.current?.focus();
    }
  }, [openAddModalToken]);

  // Compute next sequential 4-digit band number (e.g. "0001", "0002", ...)
  const getNextBandNumber = useCallback((existingBands: RegisteredBandItem[]): string => {
    let maxNum = 0;
    for (const b of existingBands) {
      const candidate = b.bandNumber || '';
      const num = parseInt(candidate.replace(/\D/g, ''), 10);
      if (Number.isFinite(num) && num > maxNum && num < 999999) {
        maxNum = num;
      }
    }
    return String(maxNum + 1).padStart(4, '0');
  }, []);

  // Core Scan-to-Add / Manual-Add handler (zero extra dialogs)
  const addBandByRawUid = useCallback(
    async (rawInput: string, source: 'web_nfc' | 'usb_hid' | 'manual') => {
      if (!canManageStock) {
        playNfcBeep('err', soundEnabled);
        setFeedback({
          type: 'error',
          title: 'Permission Required',
          message: 'Your role cannot add bands to stock.',
        });
        return;
      }

      const trimmed = rawInput.trim();
      if (!trimmed) return;

      const parsed = parsePhysicalBandId(trimmed);
      if (!parsed.canonical || parsed.chipUid.length < 4) {
        playNfcBeep('err', soundEnabled);
        setFeedback({
          type: 'warning',
          title: 'Invalid Band UID',
          message: 'Scan a valid NFC wristband or type its UID (e.g. 040A909A or 040A909A/0001).',
        });
        return;
      }

      // Check existing stock first (if it needs clear, 1 tap immediately clears it to Ready!)
      const existingMatch = resolveBandFromInventory(parsed.canonical, bandsRef.current);
      if (existingMatch) {
        if (existingMatch.condition === 'pending_sanitation') {
          setIsSaving(true);
          try {
            const staffName =
              currentUserProfile?.displayName ||
              auth.currentUser?.displayName ||
              auth.currentUser?.email ||
              'Staff';
            const nowIso = new Date().toISOString();
            await updateRegisteredBandItem(existingMatch.id, {
              condition: 'active',
              retired: false,
              sanitizedAt: nowIso,
              sanitizedBy: staffName,
              conditionUpdatedAt: nowIso,
            });
            playNfcBeep('ok', soundEnabled);
            setHighlightedId(existingMatch.id);
            setTimeout(() => setHighlightedId((prev) => (prev === existingMatch.id ? null : prev)), 2400);
            setFeedback({
              type: 'success',
              title: `Cleared & Ready · ${existingMatch.bandId}`,
              message: 'Band is now ready to write.',
            });
            if (source === 'manual') setManualInput('');
          } finally {
            setIsSaving(false);
          }
          return;
        }
        playNfcBeep('ok', soundEnabled);
        setHighlightedId(existingMatch.id);
        setTimeout(() => setHighlightedId((prev) => (prev === existingMatch.id ? null : prev)), 2400);
        setFeedback({
          type: 'info',
          title: `Already in Stock · ${existingMatch.bandId}`,
          message: 'Tap another wristband to add.',
        });
        if (source === 'manual') setManualInput('');
        return;
      }

      const finalBandId = parsed.bandNumber
        ? parsed.canonical
        : `${parsed.chipUid}/${getNextBandNumber(bandsRef.current)}`;

      setIsSaving(true);
      try {
        const staffName =
          currentUserProfile?.displayName ||
          auth.currentUser?.displayName ||
          auth.currentUser?.email ||
          'Staff';
        const { added, skipped } = await registerPhysicalBandsToInventory(
          [{ bandId: finalBandId }],
          staffName
        );

        if (added.length > 0) {
          const rec = added[0];
          playNfcBeep('ok', soundEnabled);
          setSessionAddedCount((c) => c + 1);
          setHighlightedId(rec.id);
          setTimeout(() => setHighlightedId((prev) => (prev === rec.id ? null : prev)), 2400);
          setFeedback({
            type: 'success',
            title: `Added Band ${rec.bandId}`,
            message: `Chip ${rec.chipColonHex || rec.chipUid} saved to stock. Tap next band.`,
          });
          logSystemEvent({
            category: 'nfc',
            action: 'Band Added to Stock',
            summary: `Registered physical band ${rec.bandId} (${source})`,
            targetCollection: 'settings',
            targetId: 'nfc_band_inventory',
            actorName: staffName,
          });
        } else if (skipped.length > 0) {
          playNfcBeep('ok', soundEnabled);
          setFeedback({
            type: 'info',
            title: `Already in Stock · ${skipped[0]}`,
            message: 'Tap another wristband to add.',
          });
        }
        if (source === 'manual') setManualInput('');
      } catch (err: any) {
        playNfcBeep('err', soundEnabled);
        setFeedback({
          type: 'error',
          title: 'Failed to Add Band',
          message: err?.message || 'Could not save band to inventory.',
        });
      } finally {
        setIsSaving(false);
      }
    },
    [canManageStock, currentUserProfile?.displayName, getNextBandNumber, soundEnabled]
  );

  // Always-on Android Web NFC + USB HID Scanner (Scan -> Add automatically!)
  const scanner = useContinuousNfcScanner({
    enabled: canManageStock,
    paused: isSaving || Boolean(returnModalRow),
    cooldownMs: 1800,
    onScan: (payload) => {
      void addBandByRawUid(payload.uid || payload.raw, payload.transport);
    },
    onReadError: (msg) => {
      playNfcBeep('err', soundEnabled);
      setFeedback({ type: 'error', title: 'Scan Error', message: msg });
    },
  });

  // Enrich rows with active wristband status
  const rows = useMemo<BandRow[]>(() => {
    const activeDocs = wristbands.filter((w) => w.status !== 'returned' && w.status !== 'lost');
    return bands
      .map((band) => {
        const activeDoc = activeDocs.find((w) => {
          if (band.bandNumber && w.bandNumber && band.bandNumber !== w.bandNumber) return false;
          return (
            physicalIdsMatch(w.uid, band.bandId) ||
            (w.chipUid ? physicalIdsMatch(w.chipUid, band.chipUid) : false)
          );
        });
        const activeBooking = activeDoc
          ? bookings.find((b) => b.id === activeDoc.bookingId)
          : undefined;
        const inUse = Boolean(activeDoc);
        const needsClear = !inUse && band.condition === 'pending_sanitation';
        return {
          band,
          activeDoc,
          activeBooking,
          inUse,
          needsClear,
          coins: activeDoc ? getBandCoinBalance(activeDoc) : 0,
          guestName: activeDoc?.guestName || activeBooking?.customerData?.fullName || '',
          bookingCode: activeDoc?.bookingId
            ? `#${activeDoc.bookingId.slice(-6).toUpperCase()}`
            : '',
        };
      })
      .sort((a, b) => {
        // Newest added first, or ascending by band number
        const aTime = a.band.createdAt || '';
        const bTime = b.band.createdAt || '';
        if (aTime !== bTime) return bTime.localeCompare(aTime);
        return (a.band.bandNumber || a.band.bandId).localeCompare(
          b.band.bandNumber || b.band.bandId,
          undefined,
          { numeric: true, sensitivity: 'base' }
        );
      });
  }, [bands, wristbands, bookings]);

  const counts = useMemo(() => {
    const inUse = rows.filter((r) => r.inUse).length;
    const needsClear = rows.filter((r) => r.needsClear).length;
    return {
      all: rows.length,
      ready: rows.length - inUse - needsClear,
      needsClear,
      inUse,
    };
  }, [rows]);

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return rows.filter((r) => {
      if (filterTab === 'ready' && (r.inUse || r.needsClear)) return false;
      if (filterTab === 'needs_clear' && !r.needsClear) return false;
      if (filterTab === 'in_use' && !r.inUse) return false;
      if (!q) return true;
      return (
        r.band.bandId.toLowerCase().includes(q) ||
        r.band.chipUid.toLowerCase().includes(q) ||
        (r.band.chipColonHex || '').toLowerCase().includes(q) ||
        (r.band.bandNumber || '').toLowerCase().includes(q) ||
        r.guestName.toLowerCase().includes(q) ||
        r.bookingCode.toLowerCase().includes(q)
      );
    });
  }, [rows, filterTab, searchQuery]);

  // 1-click Clear single band to Ready
  const handleClearSingleBand = async (row: BandRow) => {
    setClearingId(row.band.id);
    try {
      const staffName =
        currentUserProfile?.displayName ||
        auth.currentUser?.displayName ||
        auth.currentUser?.email ||
        'Staff';
      const nowIso = new Date().toISOString();
      await updateRegisteredBandItem(row.band.id, {
        condition: 'active',
        retired: false,
        sanitizedAt: nowIso,
        sanitizedBy: staffName,
        conditionUpdatedAt: nowIso,
      });
      playNfcBeep('ok', soundEnabled);
      setHighlightedId(row.band.id);
      setTimeout(() => setHighlightedId((prev) => (prev === row.band.id ? null : prev)), 2000);
      setFeedback({
        type: 'success',
        title: `Band ${row.band.bandId} Cleared & Ready`,
      });
    } catch (err: any) {
      playNfcBeep('err', soundEnabled);
      setFeedback({
        type: 'error',
        title: 'Clear Failed',
        message: err?.message || 'Unable to clear band.',
      });
    } finally {
      setClearingId(null);
    }
  };

  // 1-click Clear All pending bands to Ready
  const handleClearAllPending = async () => {
    if (counts.needsClear === 0 || isClearingAll) return;
    setIsClearingAll(true);
    try {
      const staffName =
        currentUserProfile?.displayName ||
        auth.currentUser?.displayName ||
        auth.currentUser?.email ||
        'Staff';
      const clearedCount = await clearPendingSanitationBands(staffName);
      playNfcBeep('ok', soundEnabled);
      if (filterTab === 'needs_clear') setFilterTab('ready');
      setFeedback({
        type: 'success',
        title: `Cleared ${clearedCount} Band${clearedCount === 1 ? '' : 's'} to Ready`,
        message: 'All cleared bands can now be written to guests immediately.',
      });
      logSystemEvent({
        category: 'nfc',
        action: 'Cleared Pending Bands to Ready',
        summary: `Cleared ${clearedCount} returned bands in Band Stock to Ready`,
        targetCollection: 'settings',
        targetId: 'nfc_band_inventory',
        actorName: staffName,
      });
    } catch (err: any) {
      playNfcBeep('err', soundEnabled);
      setFeedback({
        type: 'error',
        title: 'Clear All Failed',
        message: err?.message || 'Unable to clear bands.',
      });
    } finally {
      setIsClearingAll(false);
    }
  };

  // Direct 1-click Remove band from stock
  const handleRemoveBand = async (row: BandRow) => {
    if (row.inUse) {
      setFeedback({
        type: 'warning',
        title: 'Band Currently In Use',
        message: `Return ${row.band.bandId} from ${row.guestName || 'guest'} first before removing.`,
      });
      return;
    }

    setRemovingId(row.band.id);
    try {
      await removeBandFromInventory(row.band.id);
      playNfcBeep('ok', soundEnabled);
      setConfirmRemoveId(null);
      setFeedback({
        type: 'success',
        title: `Removed Band ${row.band.bandId}`,
      });
      logSystemEvent({
        category: 'nfc',
        action: 'Band Removed from Stock',
        summary: `Removed physical band ${row.band.bandId} from stock`,
        targetCollection: 'settings',
        targetId: 'nfc_band_inventory',
        actorName:
          currentUserProfile?.displayName ||
          auth.currentUser?.displayName ||
          auth.currentUser?.email ||
          'Staff',
      });
    } catch (err: any) {
      playNfcBeep('err', soundEnabled);
      setFeedback({
        type: 'error',
        title: 'Remove Failed',
        message: err?.message || 'Unable to remove band from stock.',
      });
    } finally {
      setRemovingId(null);
    }
  };

  return (
    <div className="max-w-5xl mx-auto space-y-4 tabular-nums">
      {/* ==================== TOP BAR: SCAN -> ADD (ALWAYS-ON) ==================== */}
      <section className="bg-white rounded-xl border border-slate-200 shadow-2xs overflow-hidden">
        <div className="p-4 sm:p-5 space-y-4">
          {/* Header + Live Scanner Status */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-bold tracking-tight text-slate-950">Band Stock</h2>
              <p className="text-xs font-medium text-slate-500 mt-0.5">
                Tap any wristband to add it automatically — no extra steps.
              </p>
            </div>

            {canManageStock && (
              <div className="flex items-center gap-2">
                {scanner.status === 'scanning' ? (
                  <div className="h-9 px-3.5 rounded-lg bg-[#F0FDFA] border border-[#99F6E4] text-[#0F766E] text-xs font-bold inline-flex items-center gap-2">
                    <span className="h-2 w-2 rounded-full bg-emerald-500 shrink-0" />
                    <Radio className="h-3.5 w-3.5 shrink-0" />
                    <span>NFC Auto-Scan Ready</span>
                  </div>
                ) : scanner.status === 'tap_to_arm' ? (
                  <button
                    type="button"
                    onClick={() => void scanner.armScanner()}
                    className="h-9 px-3.5 rounded-lg bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                  >
                    <ScanLine className="h-3.5 w-3.5" />
                    <span>Tap to Start Auto-Scanner</span>
                  </button>
                ) : (
                  <div className="h-9 px-3.5 rounded-lg bg-slate-50 border border-slate-200 text-slate-700 text-xs font-semibold inline-flex items-center gap-2">
                    <span className="h-2 w-2 rounded-full bg-emerald-500 shrink-0" />
                    <span>USB / Manual Scanner Ready</span>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Scan-Add Drop Zone + Manual/USB Input */}
          {canManageStock && (
            <div className="rounded-xl border border-[#99F6E4] bg-[#F0FDFA]/60 p-3.5 sm:p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="h-9 w-9 rounded-lg bg-[#0F766E] text-white flex items-center justify-center shrink-0">
                    <ScanLine className="h-4 w-4" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-slate-950">
                      {isSaving
                        ? 'Adding wristband...'
                        : scanner.status === 'scanning'
                        ? 'Hold Wristband to Phone — Adds Automatically'
                        : scanner.status === 'tap_to_arm'
                        ? 'Tap "Start Auto-Scanner" once, then tap wristbands'
                        : 'Tap Wristband on USB Reader or Enter UID Below'}
                    </p>
                    <p className="text-xs text-slate-600">
                      Next auto number:{' '}
                      <span className="font-mono font-bold text-[#0F766E]">
                        #{getNextBandNumber(bands)}
                      </span>
                      {sessionAddedCount > 0 && (
                        <>
                          {' · '}
                          <span className="font-semibold text-emerald-700">
                            +{sessionAddedCount} added this session
                          </span>
                        </>
                      )}
                    </p>
                  </div>
                </div>
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void addBandByRawUid(manualInput, 'manual');
                }}
                className="flex items-center gap-2"
              >
                <input
                  ref={manualInputRef}
                  type="text"
                  value={manualInput}
                  onChange={(e) => setManualInput(e.target.value.toUpperCase())}
                  placeholder="Scan or type Band UID (e.g. 040A909A or 040A909A/0001)..."
                  disabled={isSaving}
                  className="flex-1 h-10 bg-white border border-slate-200 rounded-lg px-3.5 text-sm font-mono font-semibold text-slate-950 placeholder:font-sans placeholder:font-normal placeholder:text-slate-400 outline-none focus:border-[#0F766E]"
                />
                <button
                  type="submit"
                  disabled={isSaving || !manualInput.trim()}
                  className="h-10 px-4 rounded-lg bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-45 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors shrink-0"
                >
                  <Plus className="h-4 w-4" />
                  <span>Add Band</span>
                </button>
              </form>
            </div>
          )}

          {/* Inline Feedback Strip */}
          {feedback && (
            <div
              role="status"
              className={cn(
                'rounded-lg border px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs',
                feedback.type === 'success' && 'bg-emerald-50 border-emerald-200 text-emerald-950',
                feedback.type === 'error' && 'bg-rose-50 border-rose-200 text-rose-950',
                feedback.type === 'warning' && 'bg-amber-50 border-amber-200 text-amber-950',
                feedback.type === 'info' && 'bg-slate-50 border-slate-200 text-slate-900'
              )}
            >
              <div className="flex items-center gap-2 min-w-0">
                {feedback.type === 'success' && (
                  <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                )}
                {feedback.type === 'error' && <XCircle className="h-4 w-4 text-rose-600 shrink-0" />}
                {feedback.type === 'warning' && (
                  <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0" />
                )}
                {feedback.type === 'info' && <Radio className="h-4 w-4 text-[#0F766E] shrink-0" />}
                <span className="font-bold truncate">{feedback.title}</span>
                {feedback.message && (
                  <span className="opacity-85 truncate hidden sm:inline">· {feedback.message}</span>
                )}
              </div>
              <button
                type="button"
                onClick={() => setFeedback(null)}
                className="h-6 w-6 rounded-md hover:bg-black/5 flex items-center justify-center shrink-0 cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>
      </section>

      {/* ==================== BAND STOCK LIST (REMOVE / RETURN) ==================== */}
      <section className="bg-white rounded-xl border border-slate-200 shadow-2xs overflow-hidden">
        {/* Filter Tabs + Search */}
        <div className="px-5 pt-3 pb-3 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-5 text-xs overflow-x-auto">
            {[
              { id: 'all' as const, label: `All (${counts.all})` },
              { id: 'ready' as const, label: `Ready (${counts.ready})` },
              ...(counts.needsClear > 0
                ? [{ id: 'needs_clear' as const, label: `Needs Clear (${counts.needsClear})` }]
                : []),
              { id: 'in_use' as const, label: `In Use (${counts.inUse})` },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilterTab(tab.id)}
                className={cn(
                  'pb-1.5 whitespace-nowrap transition-colors cursor-pointer',
                  filterTab === tab.id
                    ? 'border-b-2 border-[#0F766E] text-slate-950 font-bold'
                    : tab.id === 'needs_clear'
                    ? 'text-amber-700 font-semibold hover:text-amber-900'
                    : 'text-slate-500 font-medium hover:text-slate-900'
                )}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 w-full sm:w-auto">
            {canManageStock && counts.needsClear > 0 && (
              <button
                type="button"
                disabled={isClearingAll}
                onClick={() => void handleClearAllPending()}
                className="h-9 px-3 rounded-lg bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer shrink-0 transition-colors"
              >
                <Check className="h-3.5 w-3.5" />
                <span>{isClearingAll ? 'Clearing...' : `Clear All (${counts.needsClear})`}</span>
              </button>
            )}
            <div className="relative flex-1 sm:w-60">
              <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search band # or UID..."
                className="w-full h-9 bg-slate-50 focus:bg-white border border-slate-200 rounded-lg pl-8 pr-3 text-xs font-medium text-slate-950 placeholder:text-slate-400 outline-none focus:border-[#0F766E]"
              />
            </div>
          </div>
        </div>

        {loading ? (
          <div className="py-12 text-center text-xs font-medium text-slate-500">
            Loading band stock...
          </div>
        ) : filteredRows.length === 0 ? (
          <div className="py-12 px-5 text-center space-y-1">
            <p className="text-sm font-semibold text-slate-800">
              {rows.length === 0 ? 'No wristbands in stock yet' : 'No bands match your search'}
            </p>
            <p className="text-xs text-slate-500">
              Tap a wristband on the scanner above to add it immediately.
            </p>
          </div>
        ) : (
          <>
            {/* Desktop Clean Zero-Scroll Table */}
            <table className="hidden md:table w-full table-fixed border-collapse text-left">
              <thead>
                <tr className="bg-slate-50/80 text-slate-500 border-b border-slate-200/80 text-[11px] font-semibold uppercase tracking-wider">
                  <th className="py-3 pl-5 pr-3 w-[28%]">Band ID</th>
                  <th className="py-3 px-3 w-[22%]">Chip UID</th>
                  <th className="py-3 px-3 w-[16%]">Status</th>
                  <th className="py-3 px-3">Assigned Guest</th>
                  <th className="py-3 pl-3 pr-5 text-right w-[170px]">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredRows.map((row) => {
                  const isHighlighted = highlightedId === row.band.id;
                  const isConfirming = confirmRemoveId === row.band.id;
                  const isRemoving = removingId === row.band.id;
                  return (
                    <tr
                      key={row.band.id}
                      className={cn(
                        'transition-colors',
                        isHighlighted ? 'bg-[#F0FDFA]' : 'hover:bg-slate-50/70'
                      )}
                    >
                      <td className="py-3 pl-5 pr-3 align-middle min-w-0">
                        <span className="font-mono text-sm font-bold text-slate-950 truncate block">
                          {row.band.bandId}
                        </span>
                      </td>
                      <td className="py-3 px-3 align-middle min-w-0">
                        <span className="font-mono text-xs text-slate-600 truncate block">
                          {row.band.chipColonHex || row.band.chipUid}
                        </span>
                      </td>
                      <td className="py-3 px-3 align-middle whitespace-nowrap">
                        <span
                          className={cn(
                            'text-xs font-bold',
                            row.inUse
                              ? 'text-[#0F766E]'
                              : row.needsClear
                              ? 'text-amber-700'
                              : 'text-emerald-700'
                          )}
                        >
                          {row.inUse ? 'In Use' : row.needsClear ? 'Needs Clear' : 'Ready'}
                        </span>
                      </td>
                      <td className="py-3 px-3 align-middle min-w-0">
                        {row.inUse ? (
                          <div className="min-w-0">
                            <span className="text-xs font-semibold text-slate-900 truncate block">
                              {row.guestName || 'Active Guest'}
                            </span>
                            <span className="text-[11px] font-mono text-slate-500">
                              {row.bookingCode}
                              {row.coins > 0 ? ` · ${row.coins.toLocaleString()} Pts` : ''}
                            </span>
                          </div>
                        ) : (
                          <span className="text-xs text-slate-400">—</span>
                        )}
                      </td>
                      <td className="py-3 pl-3 pr-5 text-right align-middle whitespace-nowrap">
                        {!canManageStock ? (
                          <span className="text-xs text-slate-400">—</span>
                        ) : row.inUse ? (
                          <button
                            type="button"
                            onClick={() => setReturnModalRow(row)}
                            className="h-8 px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <RotateCcw className="h-3.5 w-3.5 text-[#0F766E]" />
                            <span>Return</span>
                          </button>
                        ) : isConfirming ? (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={isRemoving}
                              onClick={() => void handleRemoveBand(row)}
                              className="h-8 px-2.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                            >
                              <Check className="h-3.5 w-3.5" />
                              <span>Remove</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmRemoveId(null)}
                              className="h-8 w-8 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-500 inline-flex items-center justify-center cursor-pointer"
                              aria-label="Cancel remove"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ) : (
                          <div className="inline-flex items-center gap-1.5">
                            {row.needsClear && (
                              <button
                                type="button"
                                disabled={clearingId === row.band.id}
                                onClick={() => void handleClearSingleBand(row)}
                                className="h-8 px-2.5 rounded-lg bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1 cursor-pointer transition-colors"
                              >
                                <Check className="h-3.5 w-3.5" />
                                <span>{clearingId === row.band.id ? '...' : 'Clear'}</span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setConfirmRemoveId(row.band.id)}
                              className="h-8 px-2.5 rounded-lg border border-slate-200 bg-white hover:border-rose-300 hover:bg-rose-50 text-slate-600 hover:text-rose-700 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              <span>Remove</span>
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>

            {/* Mobile Compact Cards */}
            <div className="md:hidden divide-y divide-slate-100">
              {filteredRows.map((row) => {
                const isHighlighted = highlightedId === row.band.id;
                const isConfirming = confirmRemoveId === row.band.id;
                const isRemoving = removingId === row.band.id;
                return (
                  <div
                    key={row.band.id}
                    className={cn(
                      'p-4 flex items-center justify-between gap-3',
                      isHighlighted && 'bg-[#F0FDFA]'
                    )}
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <p className="font-mono text-sm font-bold text-slate-950 truncate">
                        {row.band.bandId}
                      </p>
                      <p className="font-mono text-[11px] text-slate-500 truncate">
                        {row.band.chipColonHex || row.band.chipUid}
                      </p>
                      <div className="flex items-center gap-2 text-xs pt-0.5">
                        <span
                          className={cn(
                            'font-bold',
                            row.inUse
                              ? 'text-[#0F766E]'
                              : row.needsClear
                              ? 'text-amber-700'
                              : 'text-emerald-700'
                          )}
                        >
                          {row.inUse ? 'In Use' : row.needsClear ? 'Needs Clear' : 'Ready'}
                        </span>
                        {row.inUse && row.guestName && (
                          <>
                            <span className="text-slate-300">·</span>
                            <span className="text-slate-700 truncate">{row.guestName}</span>
                          </>
                        )}
                      </div>
                    </div>

                    {canManageStock && (
                      <div className="shrink-0">
                        {row.inUse ? (
                          <button
                            type="button"
                            onClick={() => setReturnModalRow(row)}
                            className="h-9 px-3 rounded-lg border border-slate-200 bg-white text-slate-800 text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                          >
                            <RotateCcw className="h-3.5 w-3.5 text-[#0F766E]" />
                            <span>Return</span>
                          </button>
                        ) : isConfirming ? (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={isRemoving}
                              onClick={() => void handleRemoveBand(row)}
                              className="h-9 px-3 rounded-lg bg-rose-600 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                            >
                              Remove
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmRemoveId(null)}
                              className="h-9 w-9 rounded-lg border border-slate-200 bg-white text-slate-500 flex items-center justify-center cursor-pointer"
                            >
                              <X className="h-4 w-4" />
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center gap-1.5">
                            {row.needsClear && (
                              <button
                                type="button"
                                disabled={clearingId === row.band.id}
                                onClick={() => void handleClearSingleBand(row)}
                                className="h-9 px-3 rounded-lg bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                              >
                                <Check className="h-3.5 w-3.5" />
                                <span>Clear</span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setConfirmRemoveId(row.band.id)}
                              className="h-9 px-3 rounded-lg border border-slate-200 bg-white text-slate-600 hover:text-rose-700 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              <span>Remove</span>
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </>
        )}
      </section>

      {/* Safe Return Modal for In-Use Bands */}
      {returnModalRow && returnModalRow.activeDoc && (
        <BandReturnCleanModal
          isOpen={Boolean(returnModalRow)}
          wristband={returnModalRow.activeDoc}
          registeredBandId={returnModalRow.band.bandId}
          station="Band Stock"
          soundEnabled={soundEnabled}
          onClose={() => setReturnModalRow(null)}
          onCompleted={() => {
            const returnedBandId = returnModalRow.band.bandId;
            setReturnModalRow(null);
            setFeedback({
              type: 'success',
              title: `Band ${returnedBandId} Returned`,
            });
          }}
        />
      )}
    </div>
  );
}
