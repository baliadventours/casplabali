import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Ban,
  CheckCircle2,
  ListPlus,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  ScanLine,
  Search,
  ShieldAlert,
  Sparkles,
  Tag,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { doc, serverTimestamp, updateDoc } from 'firebase/firestore';
import { auth, db } from '../../lib/firebase';
import { Booking, UserProfile } from '../../types';
import { cn } from '../../lib/utils';
import { canDirectDelete, canRedeemBand, canRegisterPhysicalBand, NormalizedRole } from '../../lib/rbac';
import { logSystemEvent } from '../../lib/systemLogger';
import { DeleteRequestTarget } from './DeleteRequestModal';
import {
  attachHidKeyboardScanner,
  detectDeviceNfcCapabilities,
  parsePhysicalBandId,
  physicalIdsMatch,
} from '../../lib/nfcEngine';
import {
  getBandCoinBalance,
  playNfcBeep,
  RegisteredBandItem,
  registerPhysicalBandsToInventory,
  removeBandFromInventory,
  StoredWristbandDoc,
  updateRegisteredBandItem,
  useRegisteredBandInventory,
} from './nfcHubHelpers';
import BandReturnCleanModal from './BandReturnCleanModal';

interface NfcBandInventoryViewProps {
  wristbands?: StoredWristbandDoc[];
  bookings?: Booking[];
  soundEnabled?: boolean;
  currentUserProfile?: UserProfile | null;
  effectiveRole?: NormalizedRole;
  onRequestDelete?: (target: DeleteRequestTarget) => void;
  onAssignBandToWrite?: (bandId: string) => void;
  onOpenBandInReader?: (bandBookingIdOrUid: string) => void;
}

type BandLifecycleState = 'available' | 'in_use' | 'pending_sanitation' | 'lost' | 'damaged';

export default function NfcBandInventoryView({
  wristbands = [],
  bookings = [],
  soundEnabled = true,
  currentUserProfile,
  effectiveRole,
  onRequestDelete,
  onAssignBandToWrite,
  onOpenBandInReader,
}: NfcBandInventoryViewProps) {
  const canRegisterBands = canRegisterPhysicalBand(
    effectiveRole || currentUserProfile?.role,
    effectiveRole ? undefined : currentUserProfile?.email
  );
  const canOpenReader = canRedeemBand(
    effectiveRole || currentUserProfile?.role,
    effectiveRole ? undefined : currentUserProfile?.email
  );
  const capabilities = useMemo(() => detectDeviceNfcCapabilities(), []);
  const { bands, loading } = useRegisteredBandInventory();

  const [singleBandInput, setSingleBandInput] = useState('');
  const [singleLabelInput, setSingleLabelInput] = useState('');
  const [showBulkMode, setShowBulkMode] = useState(false);
  const [bulkInput, setBulkInput] = useState('');

  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<
    'all' | 'available' | 'in_use' | 'pending_sanitation' | 'flagged'
  >('all');

  const [isSaving, setIsSaving] = useState(false);
  const [isReadingNfc, setIsReadingNfc] = useState(false);
  const [processingBandId, setProcessingBandId] = useState<string | null>(null);
  const [returnTarget, setReturnTarget] = useState<{
    band: RegisteredBandItem;
    activeDoc: StoredWristbandDoc;
    scanVerified?: boolean;
  } | null>(null);
  const [verifyClearTarget, setVerifyClearTarget] = useState<RegisteredBandItem | null>(null);
  const [lifecycleScanInput, setLifecycleScanInput] = useState('');
  const readAbortRef = useRef<AbortController | null>(null);
  const bandInputRef = useRef<HTMLInputElement>(null);

  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error' | 'warning' | 'info';
    title: string;
    message: string;
  } | null>(null);

  const parsedPreview = useMemo(
    () => parsePhysicalBandId(singleBandInput),
    [singleBandInput]
  );

  // Map each registered physical band to its live lifecycle state
  const enrichedBands = useMemo(() => {
    const activeDocs = wristbands
      .filter((w) => w.status !== 'returned' && w.status !== 'lost')
      .slice()
      .sort((a, b) => {
        const ta = new Date(a.issuedAt || a.lastActionAt || 0).getTime();
        const tb = new Date(b.issuedAt || b.lastActionAt || 0).getTime();
        return tb - ta;
      });

    return bands.map((band) => {
      const condition: 'active' | 'pending_sanitation' | 'lost' | 'damaged' =
        band.condition === 'lost'
          ? 'lost'
          : band.condition === 'damaged' || band.retired
          ? 'damaged'
          : band.condition === 'pending_sanitation'
          ? 'pending_sanitation'
          : 'active';

      const activeDoc =
        condition === 'active'
          ? activeDocs.find((w) => {
              if (band.bandNumber && w.bandNumber && band.bandNumber !== w.bandNumber) {
                return false;
              }
              return (
                physicalIdsMatch(w.uid, band.bandId) ||
                (w.chipUid ? physicalIdsMatch(w.chipUid, band.chipUid) : false)
              );
            })
          : undefined;

      const activeBooking = activeDoc
        ? bookings.find((b) => b.id === activeDoc.bookingId)
        : undefined;

      const isCancelledBooking = activeBooking?.status === 'cancelled';
      const inUse = Boolean(activeDoc && !isCancelledBooking && condition === 'active');

      const lifecycle: BandLifecycleState =
        condition === 'lost'
          ? 'lost'
          : condition === 'damaged'
          ? 'damaged'
          : condition === 'pending_sanitation'
          ? 'pending_sanitation'
          : inUse
          ? 'in_use'
          : 'available';

      return {
        band,
        activeDoc: inUse ? activeDoc : undefined,
        activeBooking: inUse ? activeBooking : undefined,
        inUse,
        lifecycle,
      };
    });
  }, [bands, wristbands, bookings]);

  const counts = useMemo(() => {
    const total = enrichedBands.length;
    const inUse = enrichedBands.filter((x) => x.lifecycle === 'in_use').length;
    const available = enrichedBands.filter((x) => x.lifecycle === 'available').length;
    const pendingSanitation = enrichedBands.filter(
      (x) => x.lifecycle === 'pending_sanitation'
    ).length;
    const lost = enrichedBands.filter((x) => x.lifecycle === 'lost').length;
    const damaged = enrichedBands.filter((x) => x.lifecycle === 'damaged').length;
    return { total, inUse, available, pendingSanitation, lost, damaged, flagged: lost + damaged };
  }, [enrichedBands]);

  const filteredBands = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return enrichedBands.filter(({ band, activeDoc, lifecycle }) => {
      if (statusFilter === 'available' && lifecycle !== 'available') return false;
      if (statusFilter === 'in_use' && lifecycle !== 'in_use') return false;
      if (statusFilter === 'pending_sanitation' && lifecycle !== 'pending_sanitation') return false;
      if (statusFilter === 'flagged' && lifecycle !== 'lost' && lifecycle !== 'damaged') return false;
      if (!q) return true;
      return (
        band.bandId.toLowerCase().includes(q) ||
        band.chipUid.toLowerCase().includes(q) ||
        band.chipColonHex.toLowerCase().includes(q) ||
        (band.bandNumber || '').toLowerCase().includes(q) ||
        (band.label || '').toLowerCase().includes(q) ||
        (band.lastGuestName || '').toLowerCase().includes(q) ||
        (activeDoc?.guestName || '').toLowerCase().includes(q) ||
        (activeDoc?.bandCode || '').toLowerCase().includes(q)
      );
    });
  }, [enrichedBands, searchQuery, statusFilter]);

  const handleTapPhoneToFillUid = async () => {
    if (isReadingNfc) {
      readAbortRef.current?.abort();
      readAbortRef.current = null;
      setIsReadingNfc(false);
      return;
    }

    if (!capabilities.supportsWebNfc) {
      setFeedback({
        type: 'warning',
        title: 'Phone NFC Read Needs Android Chrome/Edge',
        message:
          'Type the ID printed on the wristband (e.g. 040A909A/1001) or click the Band ID box and tap your USB reader.',
      });
      bandInputRef.current?.focus();
      return;
    }

    try {
      const controller = new AbortController();
      readAbortRef.current = controller;
      const NDEFReaderClass = (window as any).NDEFReader;
      const ndef = new NDEFReaderClass();
      setIsReadingNfc(true);
      setFeedback({
        type: 'info',
        title: 'Hold Wristband to Phone Back',
        message: 'Reading hardware chip UID to prefill the Band ID...',
      });

      const serial = await new Promise<string>((resolve, reject) => {
        const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
        controller.signal.addEventListener('abort', onAbort, { once: true });
        ndef.onreading = (ev: any) => {
          controller.signal.removeEventListener('abort', onAbort);
          const s = String(ev?.serialNumber || '').trim();
          if (s) resolve(s);
          else reject(new Error('Hardware UID unavailable on tag.'));
        };
        ndef.onreadingerror = () => {
          controller.signal.removeEventListener('abort', onAbort);
          reject(new Error('Could not read chip UID. Hold steady and retry.'));
        };
        ndef.scan({ signal: controller.signal }).catch((err: any) => {
          controller.signal.removeEventListener('abort', onAbort);
          reject(err);
        });
      });

      controller.abort();
      playNfcBeep('ok', soundEnabled);

      const parsed = parsePhysicalBandId(serial);
      const existingMatch = bands.find((b) => physicalIdsMatch(b.bandId, parsed.chipUid));
      if (existingMatch) {
        setSingleBandInput(existingMatch.bandId);
        setFeedback({
          type: 'info',
          title: `Recognized Existing Band: ${existingMatch.bandId}`,
          message: `Chip ${parsed.chipColonHex} is already registered as ${existingMatch.bandId}.`,
        });
      } else {
        setSingleBandInput(`${parsed.chipUid}/`);
        setFeedback({
          type: 'success',
          title: `Chip UID Read: ${parsed.chipUid}`,
          message: 'Type your band number after "/" (for example: 1001) and click Add Band.',
        });
        setTimeout(() => bandInputRef.current?.focus(), 60);
      }
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        playNfcBeep('err', soundEnabled);
        setFeedback({
          type: 'error',
          title: 'NFC Tap Failed',
          message: err?.message || 'Could not read tag hardware UID.',
        });
      }
    } finally {
      readAbortRef.current = null;
      setIsReadingNfc(false);
    }
  };

  const handleAddSingleBand = async (e: React.FormEvent) => {
    e.preventDefault();
    const raw = singleBandInput.trim();
    if (!raw) return;

    const parsed = parsePhysicalBandId(raw);
    if (!parsed.canonical || parsed.chipUid.length < 4) {
      setFeedback({
        type: 'warning',
        title: 'Enter a Valid Band ID',
        message: 'Use the printed/hardware format such as 040A909A/1001 or chip UID 040A909A.',
      });
      return;
    }

    setIsSaving(true);
    try {
      const staff = auth.currentUser?.displayName || auth.currentUser?.email || 'Admin Staff';
      const { added, skipped } = await registerPhysicalBandsToInventory(
        [{ bandId: parsed.canonical, label: singleLabelInput.trim() || undefined }],
        staff
      );

      if (added.length > 0) {
        logSystemEvent({
          category: 'nfc',
          action: 'Physical Band Registered',
          summary: `Registered physical NFC band ${added[0].bandId} into stock`,
          targetCollection: 'rfid_band_inventory',
          targetId: added[0].id,
          actorName: staff,
        });
        playNfcBeep('ok', soundEnabled);
        setSingleBandInput('');
        setSingleLabelInput('');
        setFeedback({
          type: 'success',
          title: `Registered Band ${added[0].bandId}`,
          message: `Saved unique physical Band ID (Chip ${added[0].chipColonHex}${
            added[0].bandNumber ? ` · #${added[0].bandNumber}` : ''
          }). Ready for booking assignment.`,
        });
      } else if (skipped.length > 0) {
        playNfcBeep('err', soundEnabled);
        setFeedback({
          type: 'warning',
          title: 'Duplicate Band ID Skipped',
          message: `${skipped[0]} is already in your Band Stock registry.`,
        });
      }
    } catch (err: any) {
      playNfcBeep('err', soundEnabled);
      setFeedback({
        type: 'error',
        title: 'Could Not Save Band',
        message: err?.message || 'Admin permission or network issue.',
      });
    } finally {
      setIsSaving(false);
    }
  };

  const handleBulkImport = async () => {
    const lines = bulkInput
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    if (lines.length === 0) return;

    const entries = lines
      .map((line) => {
        const [rawId, ...rest] = line.split(/[,\t|]/);
        return {
          bandId: (rawId || '').trim(),
          label: rest.join(' ').trim() || undefined,
        };
      })
      .filter((e) => parsePhysicalBandId(e.bandId).chipUid.length >= 4);

    if (entries.length === 0) {
      setFeedback({
        type: 'warning',
        title: 'No Valid Band IDs Found',
        message: 'Paste one Band ID per line (for example: 040A909A/1001).',
      });
      return;
    }

    setIsSaving(true);
    try {
      const staff = auth.currentUser?.displayName || auth.currentUser?.email || 'Admin Staff';
      const { added, skipped } = await registerPhysicalBandsToInventory(entries, staff);
      playNfcBeep('ok', soundEnabled);
      logSystemEvent({
        category: 'nfc',
        action: 'Bulk Physical Bands Imported',
        summary: `Imported ${added.length} NFC band(s) to stock (${skipped.length} duplicates skipped)`,
        targetCollection: 'rfid_band_inventory',
        actorName: staff,
      });
      setBulkInput('');
      setShowBulkMode(false);
      setFeedback({
        type: 'success',
        title: `Imported ${added.length} Band(s)`,
        message:
          skipped.length > 0
            ? `Added ${added.length} unique band(s); skipped ${skipped.length} duplicate(s).`
            : `All ${added.length} unique physical bands are ready for booking assignment.`,
      });
    } catch (err: any) {
      playNfcBeep('err', soundEnabled);
      setFeedback({
        type: 'error',
        title: 'Bulk Import Failed',
        message: err?.message || 'Unable to save bands to Firestore.',
      });
    } finally {
      setIsSaving(false);
    }
  };

  const handleMarkReturned = async (
    band: RegisteredBandItem,
    activeDoc: StoredWristbandDoc
  ) => {
    setProcessingBandId(band.id);
    try {
      await updateDoc(doc(db, 'rfid_wristbands', activeDoc.id), {
        status: 'returned',
        reassignedAt: new Date().toISOString(),
        updatedAt: serverTimestamp(),
      });
      logSystemEvent({
        category: 'nfc',
        action: 'Wristband Returned & Reset',
        summary: `Returned band ${band.bandId} (${activeDoc.bandCode || activeDoc.bookingId}) back to available stock`,
        targetCollection: 'rfid_wristbands',
        targetId: activeDoc.id,
      });
      playNfcBeep('ok', soundEnabled);
      setFeedback({
        type: 'success',
        title: `Band ${band.bandId} Returned to Stock`,
        message: `${activeDoc.bandCode || activeDoc.bookingId}'s guest history remains saved; ${band.bandId} is now Available for reuse.`,
      });
    } catch (err: any) {
      playNfcBeep('err', soundEnabled);
      setFeedback({
        type: 'error',
        title: 'Return Failed',
        message: err?.message || 'Could not mark wristband as returned.',
      });
    } finally {
      setProcessingBandId(null);
    }
  };

  const handleSanitizeAndResetBand = async (band: RegisteredBandItem) => {
    setProcessingBandId(band.id);
    try {
      const nowIso = new Date().toISOString();
      const staff = auth.currentUser?.displayName || auth.currentUser?.email || 'Warehouse Staff';
      await updateRegisteredBandItem(band.id, {
        condition: 'active',
        retired: false,
        conditionUpdatedAt: nowIso,
        sanitizedAt: nowIso,
        sanitizedBy: staff,
      });
      logSystemEvent({
        category: 'nfc',
        action: 'Band Sanitized, Inspected & Reset (Scan Verified)',
        summary: `Scanned, sanitized, inspected & reset ${band.bandId} — Ready for Next Guest`,
        targetCollection: 'rfid_band_inventory',
        targetId: band.id,
        actorName: staff,
      });
      playNfcBeep('ok', soundEnabled);
      setVerifyClearTarget(null);
      setFeedback({
        type: 'success',
        title: `${band.bandId} · Scanned, Reset & Ready for Next Guest`,
        message: 'Physical band scan verified. Sanitation, inspection, and data reset recorded.',
      });
    } catch (err: any) {
      playNfcBeep('err', soundEnabled);
      setFeedback({
        type: 'error',
        title: 'Sanitation Update Failed',
        message: err?.message || 'Could not reset this wristband.',
      });
    } finally {
      setProcessingBandId(null);
    }
  };

  const handleLifecycleScan = (rawScan: string) => {
    const cleaned = rawScan.trim();
    if (!cleaned) return;
    const norm = (s?: string) => (s || '').replace(/^#/, '').trim().toUpperCase();
    const scannedNorm = norm(cleaned);

    if (verifyClearTarget) {
      const matchesTarget =
        physicalIdsMatch(cleaned, verifyClearTarget.bandId) ||
        physicalIdsMatch(cleaned, verifyClearTarget.chipUid) ||
        scannedNorm === norm(verifyClearTarget.bandId) ||
        scannedNorm === norm(verifyClearTarget.chipUid) ||
        (verifyClearTarget.lastBandCode && scannedNorm === norm(verifyClearTarget.lastBandCode));
      if (matchesTarget) {
        setLifecycleScanInput('');
        void handleSanitizeAndResetBand(verifyClearTarget);
      } else {
        playNfcBeep('err', soundEnabled);
        setFeedback({
          type: 'warning',
          title: `Wrong Band Scanned (${cleaned})`,
          message: `Expected physical band ${verifyClearTarget.bandId} to clear & reset.`,
        });
      }
      return;
    }

    const matchedEntry = enrichedBands.find(({ band, activeDoc }) => {
      return (
        physicalIdsMatch(cleaned, band.bandId) ||
        physicalIdsMatch(cleaned, band.chipUid) ||
        scannedNorm === norm(band.bandId) ||
        scannedNorm === norm(band.chipUid) ||
        (activeDoc &&
          (physicalIdsMatch(cleaned, activeDoc.uid) ||
            scannedNorm === norm(activeDoc.bandCode) ||
            scannedNorm === norm(activeDoc.bandBookingId)))
      );
    });

    if (!matchedEntry) {
      playNfcBeep('err', soundEnabled);
      setFeedback({
        type: 'warning',
        title: `Band Not Found (${cleaned})`,
        message: 'No registered band matched this scan.',
      });
      return;
    }

    setLifecycleScanInput('');
    if (matchedEntry.lifecycle === 'in_use' && matchedEntry.activeDoc) {
      playNfcBeep('ok', soundEnabled);
      setReturnTarget({
        band: matchedEntry.band,
        activeDoc: matchedEntry.activeDoc,
        scanVerified: true,
      });
      return;
    }

    if (matchedEntry.lifecycle === 'pending_sanitation') {
      void handleSanitizeAndResetBand(matchedEntry.band);
      return;
    }

    playNfcBeep('ok', soundEnabled);
    setFeedback({
      type: 'info',
      title: `Scanned ${matchedEntry.band.bandId}`,
      message: `Current status: ${
        matchedEntry.lifecycle === 'available' ? 'Ready for Guest' : matchedEntry.lifecycle
      }.`,
    });
  };

  useEffect(() => {
    if (returnTarget) return;
    const detach = attachHidKeyboardScanner({
      onScan: (code) => {
        if (code && code.trim().length >= 3) {
          handleLifecycleScan(code);
        }
      },
    });
    return detach;
  }, [returnTarget, verifyClearTarget, enrichedBands]);

  const handleSetBandCondition = async (
    band: RegisteredBandItem,
    nextCondition: 'active' | 'lost' | 'damaged',
    activeDoc?: StoredWristbandDoc
  ) => {
    setProcessingBandId(band.id);
    try {
      const nowIso = new Date().toISOString();
      if (nextCondition !== 'active' && activeDoc) {
        await updateDoc(doc(db, 'rfid_wristbands', activeDoc.id), {
          status: nextCondition === 'lost' ? 'lost' : 'returned',
          deactivatedAt: nowIso,
          updatedAt: serverTimestamp(),
        });
      }

      await updateRegisteredBandItem(band.id, {
        condition: nextCondition,
        retired: nextCondition !== 'active',
        conditionUpdatedAt: nowIso,
      });

      const actionLabel =
        nextCondition === 'active'
          ? 'Band Restored to Stock'
          : nextCondition === 'lost'
          ? 'Band Deactivated (Lost)'
          : 'Band Flagged Damaged';

      logSystemEvent({
        category: 'nfc',
        action: actionLabel,
        summary: `${actionLabel}: ${band.bandId}`,
        targetCollection: 'rfid_band_inventory',
        targetId: band.id,
      });
      playNfcBeep('ok', soundEnabled);
      setFeedback({
        type: nextCondition === 'active' ? 'success' : 'warning',
        title: `${band.bandId} · ${actionLabel}`,
        message:
          nextCondition === 'active'
            ? 'Wristband is back in Available circulation.'
            : 'Wristband has been pulled out of circulation so it will not be assigned to new guests.',
      });
    } catch (err: any) {
      playNfcBeep('err', soundEnabled);
      setFeedback({
        type: 'error',
        title: 'Status Update Failed',
        message: err?.message || 'Could not update wristband lifecycle status.',
      });
    } finally {
      setProcessingBandId(null);
    }
  };

  const handleRemoveBand = async (band: RegisteredBandItem) => {
    if (!canDirectDelete(currentUserProfile?.role, currentUserProfile?.email)) {
      if (onRequestDelete) {
        onRequestDelete({
          targetCollection: 'rfid_band_inventory',
          targetId: band.id,
          targetLabel: `Physical Band ${band.bandId}`,
        });
      } else {
        setFeedback({
          type: 'warning',
          title: 'Manager Approval Required',
          message: 'Only a Manager or Boss can delete physical band records directly.',
        });
      }
      return;
    }

    setProcessingBandId(band.id);
    try {
      await removeBandFromInventory(band.id);
      logSystemEvent({
        category: 'nfc',
        action: 'Physical Band Deleted',
        summary: `Removed physical band ${band.bandId} from stock registry`,
        targetCollection: 'rfid_band_inventory',
        targetId: band.id,
      });
      setFeedback({
        type: 'info',
        title: `Removed ${band.bandId}`,
        message: 'Band removed from stock registry. Past guest booking history is unaffected.',
      });
    } catch (err: any) {
      setFeedback({
        type: 'error',
        title: 'Delete Failed',
        message: err?.message || 'Unable to remove band from registry.',
      });
    } finally {
      setProcessingBandId(null);
    }
  };

  return (
    <div className="space-y-4 tabular-nums">
      {feedback && (
        <div
          className={cn(
            'rounded-xl border p-3.5 flex items-start justify-between gap-3 text-xs',
            feedback.type === 'success' && 'bg-emerald-50 border-emerald-200 text-emerald-950',
            feedback.type === 'error' && 'bg-rose-50 border-rose-200 text-rose-950',
            feedback.type === 'warning' && 'bg-red-50 border-red-200 text-red-700',
            feedback.type === 'info' && 'bg-brand-soft border-brand-border text-slate-900'
          )}
        >
          <div className="flex items-start gap-2.5 min-w-0 flex-1">
            {feedback.type === 'success' && (
              <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0 mt-0.5" />
            )}
            {feedback.type === 'error' && (
              <XCircle className="h-4 w-4 text-rose-600 shrink-0 mt-0.5" />
            )}
            {feedback.type === 'warning' && (
              <AlertTriangle className="h-4 w-4 text-red-600 shrink-0 mt-0.5" />
            )}
            {feedback.type === 'info' && (
              <Radio className="h-4 w-4 text-primary shrink-0 mt-0.5" />
            )}
            <div className="min-w-0">
              <p className="font-bold">{feedback.title}</p>
              <p className="opacity-90 mt-0.5">{feedback.message}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="p-1 rounded hover:bg-black/5 cursor-pointer shrink-0"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Lifecycle KPI Bento Summary */}
      <div className="bg-white border border-slate-200/70 rounded-[22px] p-4 sm:p-5 space-y-4 shadow-2xs">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-bold text-slate-900 tracking-tight">
              NFC Band Stock &amp; Lifecycle Control
            </h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Scan physical wristbands to collect, return, or clear &amp; reset them safely.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
          <div className="bg-[#F4F5F7] rounded-[16px] p-3.5 space-y-1">
            <span className="text-xs text-slate-500 block">Total stock</span>
            <div className="text-xl font-bold text-slate-900">{counts.total}</div>
            <span className="text-xs text-slate-500 block">Physical bands</span>
          </div>
          <div className="bg-[#F4F5F7] rounded-[16px] p-3.5 space-y-1">
            <span className="text-xs text-slate-500 block">Ready for guest</span>
            <div className="text-xl font-bold text-emerald-700">{counts.available}</div>
            <span className="text-xs text-slate-500 block">Clean &amp; available</span>
          </div>
          <div className="bg-[#F4F5F7] rounded-[16px] p-3.5 space-y-1">
            <span className="text-xs text-slate-500 block">In use</span>
            <div className="text-xl font-bold text-[#0F766E]">{counts.inUse}</div>
            <span className="text-xs text-slate-500 block">With guests now</span>
          </div>
          <button
            type="button"
            onClick={() => setStatusFilter('pending_sanitation')}
            className="text-left bg-red-50 hover:bg-red-100/70 border border-red-200 rounded-[16px] p-3.5 space-y-1 transition-colors cursor-pointer"
          >
            <span className="text-xs font-semibold text-red-700 block">Needs cleaning</span>
            <div className="text-xl font-bold text-red-700">{counts.pendingSanitation}</div>
            <span className="text-xs text-red-600 block">Scan to clear &amp; reset</span>
          </button>
          <div className="bg-[#F4F5F7] rounded-[16px] p-3.5 space-y-1">
            <span className="text-xs text-slate-500 block">Lost / damaged</span>
            <div className="text-xl font-bold text-rose-700">{counts.flagged}</div>
            <span className="text-xs text-slate-500 block">
              {counts.lost} lost · {counts.damaged} damaged
            </span>
          </div>
        </div>

        {/* Physical Band Scan Bar for Collect / Return / Clear & Reset */}
        <div
          className={cn(
            'rounded-xl border p-3.5 space-y-2 transition-colors',
            verifyClearTarget
              ? 'border-red-300 bg-red-50'
              : 'border-teal-200 bg-[#F0FDFA]/80'
          )}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ScanLine
                className={cn(
                  'h-4 w-4 shrink-0',
                  verifyClearTarget ? 'text-red-600' : 'text-[#0F766E]'
                )}
              />
              <span
                className={cn(
                  'text-xs font-bold',
                  verifyClearTarget ? 'text-red-700' : 'text-slate-900'
                )}
              >
                {verifyClearTarget
                  ? `Scan Required: Tap or scan band ${verifyClearTarget.bandId} to Clear & Mark Ready`
                  : 'Scan Physical Band to Collect, Return, or Clear & Reset'}
              </span>
            </div>
            {verifyClearTarget && (
              <button
                type="button"
                onClick={() => setVerifyClearTarget(null)}
                className="text-[11px] font-semibold text-red-700 hover:underline cursor-pointer"
              >
                Cancel Verification
              </button>
            )}
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleLifecycleScan(lifecycleScanInput);
            }}
            className="flex flex-wrap items-center gap-2"
          >
            <input
              type="text"
              value={lifecycleScanInput}
              onChange={(e) => setLifecycleScanInput(e.target.value)}
              placeholder={
                verifyClearTarget
                  ? `Tap USB reader or scan ${verifyClearTarget.bandId}...`
                  : 'Tap USB NFC reader or scan band UID / #BandCode...'
              }
              className="flex-1 min-w-[200px] px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-mono text-slate-900 focus:outline-none focus:border-teal-600"
            />
            <button
              type="submit"
              className="px-3.5 py-2 rounded-lg bg-[#0F766E] hover:bg-[#0D9488] text-white text-xs font-semibold cursor-pointer"
            >
              Verify Scan
            </button>
          </form>
        </div>
      </div>

      {/* Add Physical Band Card — only visible for roles authorized to register bands */}
      {canRegisterBands && (
      <div className="bg-white border border-slate-200/80 rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold text-slate-900">
              Register Physical Wristbands
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Add reusable Band IDs like{' '}
              <span className="font-mono font-semibold text-slate-700">040A909A/1001</span>.
              Hardware NFC &amp; USB scans (<span className="font-mono">04:0A:90:9A</span>) sync automatically.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleTapPhoneToFillUid}
              className={cn(
                'px-3 py-1.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors',
                isReadingNfc
                  ? 'bg-emerald-600 border-emerald-700 text-white'
                  : 'bg-[#F0FDFA] border-[#99F6E4] text-[#0F766E] hover:bg-teal-100/70'
              )}
            >
              <ScanLine className={cn('h-3.5 w-3.5', isReadingNfc && 'animate-pulse')} />
              <span>{isReadingNfc ? 'Tap Band... (Stop)' : 'Read Chip UID (NFC)'}</span>
            </button>
            <button
              type="button"
              onClick={() => setShowBulkMode((v) => !v)}
              className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <ListPlus className="h-3.5 w-3.5 text-primary" />
              <span>{showBulkMode ? 'Single Entry' : 'Bulk Paste'}</span>
            </button>
          </div>
        </div>

        {!showBulkMode ? (
          <form onSubmit={handleAddSingleBand} className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
              <div className="sm:col-span-6">
                <label className="text-[11px] font-semibold text-slate-600 block mb-1">
                  Unique Physical Band ID *
                </label>
                <input
                  ref={bandInputRef}
                  type="text"
                  required
                  value={singleBandInput}
                  onChange={(e) => setSingleBandInput(e.target.value.toUpperCase())}
                  placeholder="e.g. 040A909A/1001"
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-xs font-mono font-semibold text-slate-900 outline-none focus:border-primary focus:bg-white"
                />
              </div>
              <div className="sm:col-span-4">
                <label className="text-[11px] font-semibold text-slate-600 block mb-1">
                  Label / Strap Color (Optional)
                </label>
                <input
                  type="text"
                  value={singleLabelInput}
                  onChange={(e) => setSingleLabelInput(e.target.value)}
                  placeholder="e.g. Orange Adult Strap"
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-xs text-slate-900 outline-none focus:border-primary focus:bg-white"
                />
              </div>
              <div className="sm:col-span-2 flex items-end">
                <button
                  type="submit"
                  disabled={isSaving || !singleBandInput.trim()}
                  className="w-full py-2 px-3 rounded-lg bg-primary hover:bg-primary-hover text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-45 h-[34px]"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>{isSaving ? 'Saving...' : 'Add Band'}</span>
                </button>
              </div>
            </div>

            {parsedPreview.chipUid && (
              <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-600 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
                <span>
                  Canonical ID:{' '}
                  <strong className="font-mono text-primary">{parsedPreview.canonical}</strong>
                </span>
                <span>·</span>
                <span>
                  Chip UID:{' '}
                  <strong className="font-mono text-slate-900">{parsedPreview.chipColonHex}</strong>
                </span>
                {parsedPreview.bandNumber && (
                  <>
                    <span>·</span>
                    <span>
                      Band #:{' '}
                      <strong className="font-mono text-slate-900">{parsedPreview.bandNumber}</strong>
                    </span>
                  </>
                )}
              </div>
            )}
          </form>
        ) : (
          <div className="space-y-2.5">
            <label className="text-[11px] font-semibold text-slate-600 block">
              Paste Band IDs (one per line, optional comma label)
            </label>
            <textarea
              rows={4}
              value={bulkInput}
              onChange={(e) => setBulkInput(e.target.value.toUpperCase())}
              placeholder={'040A909A/1001, Adult Orange\n040A909B/1002, Child Small'}
              className="w-full bg-slate-50 border border-slate-200 rounded-lg p-3 text-xs font-mono text-slate-900 outline-none focus:border-primary focus:bg-white"
            />
            <div className="flex justify-end">
              <button
                type="button"
                disabled={isSaving || !bulkInput.trim()}
                onClick={handleBulkImport}
                className="px-4 py-2 rounded-lg bg-primary hover:bg-primary-hover text-white text-xs font-semibold cursor-pointer disabled:opacity-45"
              >
                {isSaving ? 'Importing...' : 'Import Unique Bands'}
              </button>
            </div>
          </div>
        )}
      </div>
      )}

      {/* Reusable Band Stock List */}
      <div className="bg-white border border-slate-200/80 rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
              <Tag className="h-4 w-4 text-primary" />
              <span>Band Inventory Registry ({counts.total})</span>
            </h3>
            <p className="text-xs text-slate-500">
              {counts.available} available · {counts.inUse} in use · {counts.flagged} lost/damaged
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search ID, 1001, guest..."
                className="bg-slate-50 border border-slate-200 rounded-lg pl-8 pr-3 py-1.5 text-xs outline-none focus:border-primary w-48"
              />
            </div>

            <div className="flex flex-wrap items-center gap-1 bg-slate-100 p-1 rounded-lg">
              {[
                { id: 'all', label: `All (${counts.total})` },
                { id: 'available', label: `Ready (${counts.available})` },
                { id: 'in_use', label: `In Use (${counts.inUse})` },
                { id: 'pending_sanitation', label: `Needs Cleaning (${counts.pendingSanitation})` },
                { id: 'flagged', label: `Lost / Damaged (${counts.flagged})` },
              ].map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setStatusFilter(t.id as any)}
                  className={cn(
                    'px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer transition-colors whitespace-nowrap',
                    statusFilter === t.id
                      ? 'bg-white text-slate-900 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  )}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {loading && bands.length === 0 ? (
          <p className="text-xs text-slate-400 py-8 text-center">Loading Band Stock...</p>
        ) : filteredBands.length === 0 ? (
          <div className="border border-dashed border-slate-200 rounded-xl p-8 text-center text-xs text-slate-400">
            No wristbands match this filter. Register physical wristband IDs above (e.g.{' '}
            <span className="font-mono">040A909A/1001</span>).
          </div>
        ) : (
          <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
            {filteredBands.map(({ band, activeDoc, lifecycle }) => {
              const isBusy = processingBandId === band.id;
              return (
                <div
                  key={band.id}
                  className={cn(
                    'p-3.5 bg-white flex flex-col md:flex-row md:items-center justify-between gap-3 text-xs transition-colors',
                    (lifecycle === 'lost' || lifecycle === 'damaged') && 'bg-rose-50/30'
                  )}
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={cn(
                          'font-mono font-bold text-sm',
                          lifecycle === 'lost' || lifecycle === 'damaged'
                            ? 'text-slate-500 line-through'
                            : 'text-primary'
                        )}
                      >
                        {band.bandId}
                      </span>
                      <span
                        className={cn(
                          'text-xs font-semibold',
                          lifecycle === 'in_use' && 'text-[#0F766E]',
                          lifecycle === 'available' && 'text-emerald-700',
                          lifecycle === 'pending_sanitation' && 'text-red-600',
                          lifecycle === 'lost' && 'text-rose-700',
                          lifecycle === 'damaged' && 'text-slate-600'
                        )}
                      >
                        {lifecycle === 'in_use'
                          ? 'In Use'
                          : lifecycle === 'available'
                          ? 'Ready for Guest'
                          : lifecycle === 'pending_sanitation'
                          ? 'Needs Cleaning & Reset'
                          : lifecycle === 'lost'
                          ? 'Lost'
                          : 'Damaged'}
                      </span>
                      {band.label && (
                        <span className="text-[11px] text-slate-500">· {band.label}</span>
                      )}
                      <span className="text-[11px] text-slate-500">
                        · Used {band.usageCount || 0}×
                      </span>
                    </div>

                    <div className="text-[11px] text-slate-500 flex flex-wrap items-center gap-2">
                      <span className="font-mono">Chip: {band.chipColonHex || band.chipUid}</span>
                      {lifecycle === 'in_use' && activeDoc ? (
                        <>
                          <span>·</span>
                          <span className="font-semibold text-slate-800">
                            Active Guest: {activeDoc.guestName} ({activeDoc.bandCode || activeDoc.bandBookingId}) ·{' '}
                            {getBandCoinBalance(activeDoc).toLocaleString()} Coins
                          </span>
                        </>
                      ) : band.lastGuestName ? (
                        <>
                          <span>·</span>
                          <span>
                            Last guest: {band.lastGuestName}{' '}
                            {band.lastBandCode ? `(${band.lastBandCode})` : ''}
                          </span>
                        </>
                      ) : null}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    {lifecycle === 'in_use' && activeDoc ? (
                      <>
                        {onOpenBandInReader && canOpenReader && (
                          <button
                            type="button"
                            onClick={() =>
                              onOpenBandInReader(activeDoc.bandBookingId || band.bandId)
                            }
                            className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-semibold cursor-pointer transition-colors"
                          >
                            Inspect
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() =>
                            setReturnTarget({ band, activeDoc, scanVerified: false })
                          }
                          className="px-2.5 py-1.5 rounded-lg border border-[#99F6E4] bg-[#F0FDFA] hover:bg-teal-100/80 text-[#0F766E] text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-45 transition-colors"
                        >
                          <ScanLine className="h-3 w-3" />
                          <span>Scan to Return</span>
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleSetBandCondition(band, 'lost', activeDoc)}
                          className="px-2.5 py-1.5 rounded-lg border border-rose-200 bg-white hover:bg-rose-50 text-rose-700 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-45 transition-colors"
                          title="Deactivate lost band and block future assignment"
                        >
                          <ShieldAlert className="h-3 w-3" />
                          <span>Mark Lost</span>
                        </button>
                      </>
                    ) : lifecycle === 'pending_sanitation' ? (
                      <>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => {
                            setVerifyClearTarget(band);
                            setFeedback({
                              type: 'warning',
                              title: `Scan Required to Clear ${band.bandId}`,
                              message: `Tap or scan physical band ${band.bandId} above to verify and reset it to Ready.`,
                            });
                          }}
                          className={cn(
                            'min-h-[34px] px-3 py-1.5 rounded-lg text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45 transition-colors',
                            verifyClearTarget?.id === band.id
                              ? 'bg-red-600 hover:bg-red-700 text-white'
                              : 'bg-emerald-600 hover:bg-emerald-700 text-white'
                          )}
                        >
                          <ScanLine className="h-3 w-3" />
                          <span>
                            {verifyClearTarget?.id === band.id
                              ? 'Waiting for Scan...'
                              : 'Scan to Clear & Reset'}
                          </span>
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleSetBandCondition(band, 'damaged')}
                          className="min-h-[34px] px-2.5 py-1.5 rounded-lg border border-rose-200 bg-white hover:bg-rose-50 text-rose-700 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-45 transition-colors"
                          title="Failed physical inspection — mark damaged"
                        >
                          <Ban className="h-3 w-3" />
                          <span>Damaged</span>
                        </button>
                      </>
                    ) : lifecycle === 'available' ? (
                      <>
                        {onAssignBandToWrite && (
                          <button
                            type="button"
                            onClick={() => onAssignBandToWrite(band.bandId)}
                            className="px-3 py-1.5 rounded-lg bg-primary hover:bg-primary-hover text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer transition-colors"
                          >
                            <span>Assign in Bookings</span>
                            <ArrowRight className="h-3 w-3" />
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleSetBandCondition(band, 'damaged')}
                          className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-45 transition-colors"
                          title="Pull damaged strap out of circulation"
                        >
                          <Ban className="h-3 w-3" />
                          <span>Damaged</span>
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleSetBandCondition(band, 'lost')}
                          className="px-2.5 py-1.5 rounded-lg border border-rose-200 bg-white hover:bg-rose-50 text-rose-700 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-45 transition-colors"
                          title="Flag band as lost"
                        >
                          <ShieldAlert className="h-3 w-3" />
                          <span>Lost</span>
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleSetBandCondition(band, 'active')}
                        className="px-3 py-1.5 rounded-lg border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-45 transition-colors"
                      >
                        <RefreshCw className="h-3 w-3" />
                        <span>Restore to Stock</span>
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleRemoveBand(band)}
                      className="p-1.5 rounded-lg border border-slate-200 text-slate-400 hover:text-rose-600 hover:border-rose-200 cursor-pointer disabled:opacity-40 transition-colors"
                      title="Remove from Band Stock"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <BandReturnCleanModal
        isOpen={Boolean(returnTarget)}
        onClose={() => setReturnTarget(null)}
        wristband={returnTarget?.activeDoc || null}
        registeredBandId={returnTarget?.band.bandId}
        station="Front Desk"
        soundEnabled={soundEnabled}
        initialScanVerified={Boolean(returnTarget?.scanVerified)}
        onCompleted={(res) => {
          setFeedback({
            type: 'success',
            title: `Band ${res.bandId} Returned, Cleaned & Ready`,
            message:
              res.refundedCoins > 0
                ? `Reimbursed ${res.refundedCoins.toLocaleString()} Coins (${res.refundMethod}) and marked Available for reuse.`
                : 'NFC data cleaned and band marked Available for reuse.',
          });
        }}
      />
    </div>
  );
}
