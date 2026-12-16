import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Ban,
  Banknote,
  Calendar,
  CheckCircle2,
  Coins,
  Eraser,
  Landmark,
  ListPlus,
  Plus,
  Radio,
  RotateCcw,
  ScanLine,
  Search,
  ShieldAlert,
  Sparkles,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import {
  addDoc,
  collection,
  doc,
  runTransaction,
  serverTimestamp,
  updateDoc,
} from 'firebase/firestore';
import { auth, db } from '../../lib/firebase';
import { Booking, UserProfile } from '../../types';
import { cn, formatPrice } from '../../lib/utils';
import {
  canDirectDelete,
  canManageBandLifecycle,
  canRedeemBand,
  canRegisterPhysicalBand,
  NormalizedRole,
} from '../../lib/rbac';
import { logSystemEvent } from '../../lib/systemLogger';
import { DeleteRequestTarget } from './DeleteRequestModal';
import {
  attachHidKeyboardScanner,
  detectDeviceNfcCapabilities,
  parsePhysicalBandId,
  physicalIdsMatch,
} from '../../lib/nfcEngine';
import { recordNfcLedgerEvent } from '../../plugins/PluginContext';
import {
  BandActionHistoryEntry,
  getBandCoinBalance,
  getBookingNfcSummary,
  getNfcDateKey,
  getNfcMonthKey,
  NFC_COIN_VALUE_IDR,
  playNfcBeep,
  RegisteredBandItem,
  registerPhysicalBandsToInventory,
  removeBandFromInventory,
  StoredWristbandDoc,
  updateRegisteredBandItem,
  useRegisteredBandInventory,
} from './nfcHubHelpers';
import BandReturnCleanModal, { ReimbursementMethod } from './BandReturnCleanModal';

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

type BandLifecycleState = 'available' | 'in_use' | 'pending_sanitation' | 'damaged' | 'lost';
type StatusFilterValue = 'all' | BandLifecycleState;

interface EnrichedBandRow {
  band: RegisteredBandItem;
  activeDoc?: StoredWristbandDoc;
  activeBooking?: Booking;
  bookingCode: string;
  bookingName: string;
  coins: number;
  inUse: boolean;
  lifecycle: BandLifecycleState;
}

type ConfirmDialogState =
  | {
      kind: 'mark_lost' | 'mark_damaged' | 'restore_ready' | 'delete' | 'clear_sanitation';
      row: EnrichedBandRow;
    }
  | null;

function formatShortDate(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).slice(0, 10);
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

function getStatusLabel(state: BandLifecycleState): string {
  switch (state) {
    case 'available':
      return 'Ready';
    case 'in_use':
      return 'In Use';
    case 'pending_sanitation':
      return 'Need Clearing';
    case 'damaged':
      return 'Damaged';
    case 'lost':
      return 'Lost';
  }
}

export default function NfcBandInventoryView({
  wristbands = [],
  bookings = [],
  soundEnabled = true,
  currentUserProfile,
  effectiveRole,
  openAddModalToken = 0,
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
  const canManageLifecycle = canManageBandLifecycle(
    effectiveRole || currentUserProfile?.role,
    effectiveRole ? undefined : currentUserProfile?.email
  );
  const capabilities = useMemo(() => detectDeviceNfcCapabilities(), []);
  const { bands, loading } = useRegisteredBandInventory();

  // Filters & search/scan focus
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilterValue>('all');
  const [highlightedBandId, setHighlightedBandId] = useState<string | null>(null);
  const [isScanningSearch, setIsScanningSearch] = useState(false);

  // Add New Band Modal state
  const [showAddModal, setShowAddModal] = useState(false);
  const [showBulkMode, setShowBulkMode] = useState(false);
  const [singleBandInput, setSingleBandInput] = useState('');
  const [singleLabelInput, setSingleLabelInput] = useState('');
  const [bulkInput, setBulkInput] = useState('');
  const [isReadingNfcAdd, setIsReadingNfcAdd] = useState(false);
  const [isSavingBand, setIsSavingBand] = useState(false);

  // Row Actions & Confirmation Modals
  const [processingBandId, setProcessingBandId] = useState<string | null>(null);
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState>(null);
  const [clearScanVerifyInput, setClearScanVerifyInput] = useState('');

  // Assign to Booking Modal state
  const [assignTarget, setAssignTarget] = useState<EnrichedBandRow | null>(null);
  const [assignBookingSearch, setAssignBookingSearch] = useState('');
  const [selectedAssignBookingId, setSelectedAssignBookingId] = useState<string>('');

  // In Use -> Completed Modal state
  const [completeTarget, setCompleteTarget] = useState<EnrichedBandRow | null>(null);
  const [completeNextState, setCompleteNextState] = useState<'pending_sanitation' | 'available'>(
    'pending_sanitation'
  );
  const [completeRefundMethod, setCompleteRefundMethod] =
    useState<ReimbursementMethod>('Cash Refund');

  // In Use -> Check Point/Balance Modal state
  const [balanceTarget, setBalanceTarget] = useState<EnrichedBandRow | null>(null);

  // In Use -> Clearing Modal state
  const [returnTarget, setReturnTarget] = useState<{
    band: RegisteredBandItem;
    activeDoc: StoredWristbandDoc;
    scanVerified?: boolean;
  } | null>(null);

  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error' | 'warning' | 'info';
    title: string;
    message: string;
  } | null>(null);

  const searchAbortRef = useRef<AbortController | null>(null);
  const addAbortRef = useRef<AbortController | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const bandAddInputRef = useRef<HTMLInputElement>(null);
  const rowRefs = useRef<Record<string, HTMLTableRowElement | null>>({});

  useEffect(() => {
    if (openAddModalToken > 0 && canRegisterBands) {
      setShowAddModal(true);
      setTimeout(() => bandAddInputRef.current?.focus(), 60);
    }
  }, [openAddModalToken, canRegisterBands]);

  useEffect(() => {
    return () => {
      searchAbortRef.current?.abort();
      addAbortRef.current?.abort();
    };
  }, []);

  const parsedAddPreview = useMemo(() => parsePhysicalBandId(singleBandInput), [singleBandInput]);

  // Map each registered physical band to its live status & active booking
  const enrichedBands: EnrichedBandRow[] = useMemo(() => {
    const activeDocs = wristbands
      .filter((w) => w.status !== 'returned' && w.status !== 'lost' && w.status !== 'completed')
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

      const isCancelledBooking =
        activeBooking?.status === 'cancelled' || activeBooking?.status === 'completed';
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

      const resolvedDoc = inUse ? activeDoc : undefined;
      const resolvedBooking = inUse ? activeBooking : undefined;
      const bookingCode = resolvedDoc
        ? resolvedDoc.bandCode ||
          (resolvedBooking?.id
            ? `#${resolvedBooking.id.slice(-6).toUpperCase()}`
            : resolvedDoc.bandBookingId || resolvedDoc.bookingId || '')
        : '';
      const bookingName = resolvedDoc
        ? resolvedBooking?.customerData?.fullName || resolvedDoc.guestName || 'Guest'
        : '';

      return {
        band,
        activeDoc: resolvedDoc,
        activeBooking: resolvedBooking,
        bookingCode,
        bookingName,
        coins: resolvedDoc ? getBandCoinBalance(resolvedDoc) : 0,
        inUse,
        lifecycle,
      };
    });
  }, [bands, wristbands, bookings]);

  const counts = useMemo(() => {
    const total = enrichedBands.length;
    const available = enrichedBands.filter((x) => x.lifecycle === 'available').length;
    const inUse = enrichedBands.filter((x) => x.lifecycle === 'in_use').length;
    const pendingSanitation = enrichedBands.filter(
      (x) => x.lifecycle === 'pending_sanitation'
    ).length;
    const damaged = enrichedBands.filter((x) => x.lifecycle === 'damaged').length;
    const lost = enrichedBands.filter((x) => x.lifecycle === 'lost').length;
    return { total, available, inUse, pendingSanitation, damaged, lost };
  }, [enrichedBands]);

  const filteredBands = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return enrichedBands.filter((row) => {
      if (statusFilter !== 'all' && row.lifecycle !== statusFilter) return false;
      if (!q) return true;
      const { band, activeDoc, bookingCode, bookingName } = row;
      return (
        band.bandId.toLowerCase().includes(q) ||
        band.chipUid.toLowerCase().includes(q) ||
        band.chipColonHex.toLowerCase().includes(q) ||
        (band.bandNumber || '').toLowerCase().includes(q) ||
        (band.label || '').toLowerCase().includes(q) ||
        (band.lastGuestName || '').toLowerCase().includes(q) ||
        (band.lastBandCode || '').toLowerCase().includes(q) ||
        bookingCode.toLowerCase().includes(q) ||
        bookingName.toLowerCase().includes(q) ||
        (activeDoc?.bookingId || '').toLowerCase().includes(q) ||
        (activeDoc?.bandBookingId || '').toLowerCase().includes(q)
      );
    });
  }, [enrichedBands, searchQuery, statusFilter]);

  // Bookings available for Assign to a Booking modal (unwritten or partially written active bookings)
  const assignableBookings = useMemo(() => {
    const q = assignBookingSearch.trim().toLowerCase();
    return bookings
      .filter((b) => b.status !== 'cancelled' && b.status !== 'completed')
      .map((b) => {
        const summary = getBookingNfcSummary(b, wristbands);
        const code = `#${b.id.slice(-6).toUpperCase()}`;
        const customerName = b.customerData?.fullName || 'Guest';
        return { booking: b, summary, code, customerName };
      })
      .filter(({ summary }) => !summary.allWritten)
      .filter(({ booking, code, customerName }) => {
        if (!q) return true;
        return (
          code.toLowerCase().includes(q) ||
          booking.id.toLowerCase().includes(q) ||
          customerName.toLowerCase().includes(q) ||
          (booking.tourTitle || '').toLowerCase().includes(q) ||
          (booking.date || '').toLowerCase().includes(q)
        );
      })
      .slice(0, 30);
  }, [bookings, wristbands, assignBookingSearch]);

  // Scan / Search Redirect handler: jumps directly to matched band & isolates/highlights it
  const focusMatchedBand = (rawInput: string, fromScan = false) => {
    const cleaned = rawInput.trim();
    if (!cleaned) return;
    const norm = (s?: string) => (s || '').replace(/^#/, '').trim().toUpperCase();
    const cleanedNorm = norm(cleaned);

    const exact = enrichedBands.find(({ band, activeDoc, bookingCode }) => {
      return (
        physicalIdsMatch(cleaned, band.bandId) ||
        physicalIdsMatch(cleaned, band.chipUid) ||
        cleanedNorm === norm(band.bandId) ||
        cleanedNorm === norm(band.chipUid) ||
        (band.bandNumber && cleanedNorm === norm(band.bandNumber)) ||
        cleanedNorm === norm(bookingCode) ||
        (activeDoc &&
          (physicalIdsMatch(cleaned, activeDoc.uid) ||
            cleanedNorm === norm(activeDoc.bandCode) ||
            cleanedNorm === norm(activeDoc.bandBookingId) ||
            cleanedNorm === norm(activeDoc.bookingId)))
      );
    });

    if (exact) {
      playNfcBeep('ok', soundEnabled);
      setStatusFilter('all');
      setSearchQuery(exact.band.bandId);
      setHighlightedBandId(exact.band.id);
      setFeedback({
        type: 'info',
        title: `${fromScan ? 'Scanned' : 'Found'} Wristband ${exact.band.bandId}`,
        message: `Status: ${getStatusLabel(exact.lifecycle)}${
          exact.lifecycle === 'in_use' && exact.bookingName
            ? ` · ${exact.bookingCode} (${exact.bookingName})`
            : ''
        }`,
      });
      setTimeout(() => {
        const el = rowRefs.current[exact.band.id];
        el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 60);
      return;
    }

    // Fallback to partial text match if user typed manually
    const matches = enrichedBands.filter((row) => {
      const q = cleaned.toLowerCase();
      return (
        row.band.bandId.toLowerCase().includes(q) ||
        row.band.chipUid.toLowerCase().includes(q) ||
        row.bookingCode.toLowerCase().includes(q) ||
        row.bookingName.toLowerCase().includes(q) ||
        (row.band.lastGuestName || '').toLowerCase().includes(q)
      );
    });

    if (matches.length === 1) {
      const single = matches[0];
      playNfcBeep('ok', soundEnabled);
      setStatusFilter('all');
      setSearchQuery(single.band.bandId);
      setHighlightedBandId(single.band.id);
      setTimeout(() => {
        rowRefs.current[single.band.id]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 60);
      return;
    }

    if (matches.length > 1) {
      setStatusFilter('all');
      setSearchQuery(cleaned);
      setHighlightedBandId(null);
      return;
    }

    playNfcBeep('err', soundEnabled);
    setFeedback({
      type: 'warning',
      title: `Wristband Not Found (${cleaned})`,
      message: 'No registered wristband matched that code, chip UID, or booking.',
    });
  };

  // Global USB HID reader auto-redirect when no modal is blocking
  useEffect(() => {
    const anyModalOpen = Boolean(
      showAddModal ||
        confirmDialog ||
        assignTarget ||
        completeTarget ||
        balanceTarget ||
        returnTarget
    );
    if (anyModalOpen) return;

    const detach = attachHidKeyboardScanner({
      onScan: (code) => {
        if (code && code.trim().length >= 3) {
          focusMatchedBand(code, true);
        }
      },
    });
    return detach;
  }, [
    showAddModal,
    confirmDialog,
    assignTarget,
    completeTarget,
    balanceTarget,
    returnTarget,
    enrichedBands,
  ]);

  const handleScanSearchNfc = async () => {
    if (isScanningSearch) {
      searchAbortRef.current?.abort();
      searchAbortRef.current = null;
      setIsScanningSearch(false);
      return;
    }

    if (!capabilities.supportsWebNfc) {
      searchInputRef.current?.focus();
      setFeedback({
        type: 'info',
        title: 'Ready for USB Scanner or Manual Search',
        message:
          'Tap the wristband on your USB NFC reader, or type the Band Code / Booking ID / Name in the search box.',
      });
      return;
    }

    try {
      const controller = new AbortController();
      searchAbortRef.current = controller;
      const NDEFReaderClass = (window as any).NDEFReader;
      const ndef = new NDEFReaderClass();
      setIsScanningSearch(true);

      const serial = await new Promise<string>((resolve, reject) => {
        const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
        controller.signal.addEventListener('abort', onAbort, { once: true });
        ndef.onreading = (ev: any) => {
          controller.signal.removeEventListener('abort', onAbort);
          const s = String(ev?.serialNumber || '').trim();
          if (s) resolve(s);
          else reject(new Error('Hardware chip UID unavailable on tag.'));
        };
        ndef.onreadingerror = () => {
          controller.signal.removeEventListener('abort', onAbort);
          reject(new Error('Could not read wristband. Hold steady and try again.'));
        };
        ndef.scan({ signal: controller.signal }).catch((err: any) => {
          controller.signal.removeEventListener('abort', onAbort);
          reject(err);
        });
      });

      controller.abort();
      focusMatchedBand(serial, true);
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        playNfcBeep('err', soundEnabled);
        setFeedback({
          type: 'error',
          title: 'NFC Scan Failed',
          message: err?.message || 'Could not scan wristband. Type the code manually to search.',
        });
      }
    } finally {
      searchAbortRef.current = null;
      setIsScanningSearch(false);
    }
  };

  // Add New Band Handlers
  const handleTapPhoneForAdd = async () => {
    if (isReadingNfcAdd) {
      addAbortRef.current?.abort();
      addAbortRef.current = null;
      setIsReadingNfcAdd(false);
      return;
    }

    if (!capabilities.supportsWebNfc) {
      bandAddInputRef.current?.focus();
      setFeedback({
        type: 'warning',
        title: 'USB / Manual Entry Ready',
        message: 'Type the printed Band ID (e.g. 040A909A/1001) or tap your USB reader in the field.',
      });
      return;
    }

    try {
      const controller = new AbortController();
      addAbortRef.current = controller;
      const NDEFReaderClass = (window as any).NDEFReader;
      const ndef = new NDEFReaderClass();
      setIsReadingNfcAdd(true);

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
          reject(new Error('Failed to read chip UID.'));
        };
        ndef.scan({ signal: controller.signal }).catch((err: any) => {
          controller.signal.removeEventListener('abort', onAbort);
          reject(err);
        });
      });

      controller.abort();
      playNfcBeep('ok', soundEnabled);
      const parsed = parsePhysicalBandId(serial);
      setSingleBandInput(`${parsed.chipUid}/`);
      setTimeout(() => bandAddInputRef.current?.focus(), 60);
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        playNfcBeep('err', soundEnabled);
        setFeedback({
          type: 'error',
          title: 'Chip Read Failed',
          message: err?.message || 'Could not read tag hardware UID.',
        });
      }
    } finally {
      addAbortRef.current = null;
      setIsReadingNfcAdd(false);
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
        title: 'Invalid Band ID Format',
        message: 'Enter a valid Band ID such as 040A909A/1001 or chip UID 040A909A.',
      });
      return;
    }

    setIsSavingBand(true);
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
        setShowAddModal(false);
        setFeedback({
          type: 'success',
          title: `Band ${added[0].bandId} Added`,
          message: 'Wristband saved with status Ready and available for booking assignment.',
        });
      } else if (skipped.length > 0) {
        playNfcBeep('err', soundEnabled);
        setFeedback({
          type: 'warning',
          title: 'Duplicate Band ID',
          message: `${skipped[0]} already exists in Wristband Management.`,
        });
      }
    } catch (err: any) {
      playNfcBeep('err', soundEnabled);
      setFeedback({
        type: 'error',
        title: 'Could Not Add Band',
        message: err?.message || 'Permission or network issue while saving band.',
      });
    } finally {
      setIsSavingBand(false);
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
        message: 'Paste one Band ID per line (e.g. 040A909A/1001).',
      });
      return;
    }

    setIsSavingBand(true);
    try {
      const staff = auth.currentUser?.displayName || auth.currentUser?.email || 'Admin Staff';
      const { added, skipped } = await registerPhysicalBandsToInventory(entries, staff);
      playNfcBeep('ok', soundEnabled);
      logSystemEvent({
        category: 'nfc',
        action: 'Bulk Physical Bands Imported',
        summary: `Imported ${added.length} NFC band(s) (${skipped.length} duplicates skipped)`,
        targetCollection: 'rfid_band_inventory',
        actorName: staff,
      });
      setBulkInput('');
      setShowBulkMode(false);
      setShowAddModal(false);
      setFeedback({
        type: 'success',
        title: `Added ${added.length} Wristband(s)`,
        message:
          skipped.length > 0
            ? `Added ${added.length} unique band(s); ${skipped.length} duplicate(s) skipped.`
            : `All ${added.length} wristbands added with status Ready.`,
      });
    } catch (err: any) {
      playNfcBeep('err', soundEnabled);
      setFeedback({
        type: 'error',
        title: 'Bulk Add Failed',
        message: err?.message || 'Unable to save bands to inventory.',
      });
    } finally {
      setIsSavingBand(false);
    }
  };

  // Confirmation Action Executor (Lost, Damaged, Restore Ready, Delete, Clear Need Clearing)
  const executeConfirmedDialog = async () => {
    if (!confirmDialog) return;
    const { kind, row } = confirmDialog;
    const { band, activeDoc } = row;
    const nowIso = new Date().toISOString();
    const staff = auth.currentUser?.displayName || auth.currentUser?.email || 'Admin Staff';

    setProcessingBandId(band.id);
    try {
      if (kind === 'mark_lost' || kind === 'mark_damaged' || kind === 'restore_ready') {
        const nextCondition: 'active' | 'lost' | 'damaged' =
          kind === 'mark_lost' ? 'lost' : kind === 'mark_damaged' ? 'damaged' : 'active';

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
            ? 'Marked Ready'
            : nextCondition === 'lost'
            ? 'Marked Lost'
            : 'Marked Damaged';

        logSystemEvent({
          category: 'nfc',
          action: `Wristband ${actionLabel}`,
          summary: `${band.bandId} ${actionLabel}`,
          targetCollection: 'rfid_band_inventory',
          targetId: band.id,
          actorName: staff,
        });
        playNfcBeep('ok', soundEnabled);
        setConfirmDialog(null);
        setFeedback({
          type: nextCondition === 'active' ? 'success' : 'warning',
          title: `${band.bandId} · ${actionLabel}`,
          message:
            nextCondition === 'active'
              ? 'Wristband status updated to Ready and returned to active circulation.'
              : `Wristband marked ${actionLabel} and pulled from booking circulation.`,
        });
        return;
      }

      if (kind === 'clear_sanitation') {
        if (clearScanVerifyInput.trim()) {
          const norm = (s?: string) => (s || '').replace(/^#/, '').trim().toUpperCase();
          const typedNorm = norm(clearScanVerifyInput);
          const matches =
            physicalIdsMatch(clearScanVerifyInput, band.bandId) ||
            physicalIdsMatch(clearScanVerifyInput, band.chipUid) ||
            typedNorm === norm(band.bandId) ||
            typedNorm === norm(band.chipUid);
          if (!matches) {
            playNfcBeep('err', soundEnabled);
            setFeedback({
              type: 'warning',
              title: 'Scan Code Mismatch',
              message: `Scanned code "${clearScanVerifyInput}" does not match ${band.bandId}.`,
            });
            return;
          }
        }

        await updateRegisteredBandItem(band.id, {
          condition: 'active',
          retired: false,
          conditionUpdatedAt: nowIso,
          sanitizedAt: nowIso,
          sanitizedBy: staff,
        });
        logSystemEvent({
          category: 'nfc',
          action: 'Wristband Cleared & Marked Ready',
          summary: `Cleared and reset ${band.bandId} to Ready status`,
          targetCollection: 'rfid_band_inventory',
          targetId: band.id,
          actorName: staff,
        });
        playNfcBeep('ok', soundEnabled);
        setClearScanVerifyInput('');
        setConfirmDialog(null);
        setFeedback({
          type: 'success',
          title: `${band.bandId} · Cleared & Ready`,
          message: 'Wristband has been sanitized, reset, and marked Ready for the next booking.',
        });
        return;
      }

      if (kind === 'delete') {
        if (!canDirectDelete(currentUserProfile?.role, currentUserProfile?.email)) {
          setConfirmDialog(null);
          if (onRequestDelete) {
            onRequestDelete({
              targetCollection: 'rfid_band_inventory',
              targetId: band.id,
              targetLabel: `Wristband ${band.bandId}`,
            });
          } else {
            setFeedback({
              type: 'warning',
              title: 'Manager Approval Required',
              message: 'Only a Manager or Boss can delete wristband records directly.',
            });
          }
          return;
        }

        await removeBandFromInventory(band.id);
        logSystemEvent({
          category: 'nfc',
          action: 'Wristband Deleted',
          summary: `Removed wristband ${band.bandId} from inventory`,
          targetCollection: 'rfid_band_inventory',
          targetId: band.id,
          actorName: staff,
        });
        playNfcBeep('ok', soundEnabled);
        setConfirmDialog(null);
        setFeedback({
          type: 'success',
          title: `Deleted Wristband ${band.bandId}`,
          message: 'Wristband removed from inventory. Historical booking logs remain intact.',
        });
      }
    } catch (err: any) {
      playNfcBeep('err', soundEnabled);
      setFeedback({
        type: 'error',
        title: 'Action Failed',
        message: err?.message || 'Could not update wristband record.',
      });
    } finally {
      setProcessingBandId(null);
    }
  };

  // In Use -> Completed Executor (settles remaining coins, marks booking & wristband completed, moves band to Need Clearing or Ready)
  const executeCompletedTrip = async () => {
    if (!completeTarget || !completeTarget.activeDoc) return;
    const { band, activeDoc, bookingCode, bookingName } = completeTarget;
    const nowIso = new Date().toISOString();
    const staff = auth.currentUser?.displayName || auth.currentUser?.email || 'Admin Staff';
    const refId = `CMP-${Date.now().toString().slice(-6)}`;

    setProcessingBandId(band.id);
    try {
      const serverCoins = await runTransaction(db, async (tx) => {
        const bandRef = doc(db, 'rfid_wristbands', activeDoc.id);
        const snap = await tx.get(bandRef);
        const currentData = snap.exists() ? (snap.data() as StoredWristbandDoc) : activeDoc;
        const coinsLeft = getBandCoinBalance(currentData);
        const prevHistory = Array.isArray(currentData.bandHistory)
          ? currentData.bandHistory
          : [];
        const newEntries: BandActionHistoryEntry[] = [];

        if (coinsLeft > 0) {
          newEntries.push({
            id: `bh_cmp_ref_${Date.now()}`,
            timestamp: nowIso,
            bandDocId: activeDoc.id,
            bandBookingId: activeDoc.bandBookingId || activeDoc.bookingId,
            bandSuffix: activeDoc.bandSuffix,
            uid: band.bandId,
            bookingId: activeDoc.bookingId,
            slotIndex: activeDoc.slotIndex || 1,
            slotLabel: activeDoc.slotLabel || 'Guest Band',
            actionType: 'POINTS_WITHDRAWAL',
            title:
              completeRefundMethod === 'No Refund (Forfeit)'
                ? `Completed · Cleared ${coinsLeft} coins (No refund)`
                : `Completed · Reimbursed ${coinsLeft} coins (${completeRefundMethod})`,
            details: `${formatPrice(coinsLeft * NFC_COIN_VALUE_IDR)}`,
            pointsDelta: -coinsLeft,
            balanceAfter: 0,
            staffName: staff,
          });
        }

        newEntries.push({
          id: `bh_cmp_${Date.now() + 1}`,
          timestamp: nowIso,
          bandDocId: activeDoc.id,
          bandBookingId: activeDoc.bandBookingId || activeDoc.bookingId,
          bandSuffix: activeDoc.bandSuffix,
          uid: band.bandId,
          bookingId: activeDoc.bookingId,
          slotIndex: activeDoc.slotIndex || 1,
          slotLabel: activeDoc.slotLabel || 'Guest Band',
          actionType: 'BAND_RETURNED_CLEANED',
          title:
            completeNextState === 'pending_sanitation'
              ? 'Trip completed · Band collected (Need Clearing)'
              : 'Trip completed · Band marked Ready',
          pointsDelta: 0,
          balanceAfter: 0,
          staffName: staff,
        });

        tx.set(
          bandRef,
          {
            status: 'completed',
            pointsBalance: 0,
            walletBalance: 0,
            returnedAt: nowIso,
            deactivatedAt: nowIso,
            cleanedAt: completeNextState === 'available' ? nowIso : null,
            cleanedBy: completeNextState === 'available' ? staff : null,
            reimbursedPoints:
              coinsLeft > 0 && completeRefundMethod !== 'No Refund (Forfeit)' ? coinsLeft : 0,
            reimbursementMethod: coinsLeft > 0 ? completeRefundMethod : 'None',
            bandHistory: [...newEntries, ...prevHistory].slice(0, 60),
            lastActionAt: nowIso,
            lastActionSummary: 'Trip Completed',
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );

        return coinsLeft;
      });

      const refundedCoins =
        serverCoins > 0 && completeRefundMethod !== 'No Refund (Forfeit)' ? serverCoins : 0;
      const refundedIdr = refundedCoins * NFC_COIN_VALUE_IDR;

      if (serverCoins > 0) {
        await addDoc(collection(db, 'nfc_transactions'), {
          dateTime: nowIso,
          dateKey: getNfcDateKey(nowIso),
          monthKey: getNfcMonthKey(nowIso),
          category: 'WITHDRAWAL',
          gtCode: activeDoc.gtCode || '',
          phone: activeDoc.guestPhone || '',
          nfcCardId: band.bandId,
          bandDocId: activeDoc.id,
          bandBookingId: activeDoc.bandBookingId || activeDoc.bookingId,
          bandSuffix: activeDoc.bandSuffix || '',
          bandCode: bookingCode,
          bookingId: activeDoc.bookingId,
          slotIndex: activeDoc.slotIndex || 1,
          slotLabel: activeDoc.slotLabel || 'Guest Band',
          guestName: bookingName,
          merchant: 'Wristband Management',
          paymentMethod: completeRefundMethod,
          refId,
          points: -serverCoins,
          pointsAfter: 0,
          gtRefNumber: bookingCode,
          status: 'SUCCESSFUL',
          remarks:
            refundedCoins > 0
              ? `Completed Trip Refund: ${refundedCoins} coins (${formatPrice(refundedIdr)}) via ${completeRefundMethod}`
              : `Completed Trip Balance Cleared (${serverCoins} coins · No Refund)`,
          staffName: staff,
        });

        await addDoc(collection(db, 'rfid_logs'), {
          bandDocId: activeDoc.id,
          bandBookingId: activeDoc.bandBookingId || activeDoc.bookingId,
          bandSuffix: activeDoc.bandSuffix || '',
          bandCode: bookingCode,
          uid: band.bandId,
          customerId: activeDoc.customerId || '',
          bookingId: activeDoc.bookingId,
          slotIndex: activeDoc.slotIndex || 1,
          slotLabel: activeDoc.slotLabel || 'Guest Band',
          guestName: bookingName,
          checkpoint: 'Wristband Management',
          actionType: 'POINTS_WITHDRAWAL',
          entitlementName:
            refundedCoins > 0
              ? `Completed · Refunded ${refundedCoins} coins (${completeRefundMethod})`
              : `Completed · Cleared ${serverCoins} coins`,
          amountDelta: -serverCoins,
          balanceAfter: 0,
          result: 'APPROVED',
          timestamp: nowIso,
          dateKey: getNfcDateKey(nowIso),
          monthKey: getNfcMonthKey(nowIso),
          scannedBy: staff,
        });

        if (refundedCoins > 0 && refundedIdr > 0) {
          const ledgerAccount =
            completeRefundMethod === 'Cash Refund'
              ? 'Cash on Hand / Counter Desk'
              : 'Bank / QRIS Transfer';
          await recordNfcLedgerEvent({
            id: `complete_${activeDoc.bandBookingId || activeDoc.id}_${Date.now()}`,
            bookingId: activeDoc.bookingId,
            bandCode: bookingCode,
            guestName: bookingName,
            kind: 'withdrawal',
            amountIDR: refundedIdr,
            account: ledgerAccount,
            description: `Trip Completed Refund (${refundedCoins} coins · ${completeRefundMethod}) — ${bookingCode} (${bookingName})`,
          });
        }
      }

      if (activeDoc.bookingId) {
        await updateDoc(doc(db, 'bookings', activeDoc.bookingId), {
          checkedOutAt: nowIso,
          checkedOutBy: staff,
          status: 'completed',
          updatedAt: serverTimestamp(),
        }).catch(() => {});
      }

      await updateRegisteredBandItem(band.id, {
        condition: completeNextState === 'pending_sanitation' ? 'pending_sanitation' : 'active',
        retired: false,
        conditionUpdatedAt: nowIso,
        ...(completeNextState === 'available' ? { sanitizedAt: nowIso, sanitizedBy: staff } : {}),
      });

      logSystemEvent({
        category: 'nfc',
        action: 'Wristband Trip Completed',
        summary: `Completed ${band.bandId} for ${bookingCode} (${bookingName}) → ${
          completeNextState === 'pending_sanitation' ? 'Need Clearing' : 'Ready'
        }`,
        targetCollection: 'rfid_band_inventory',
        targetId: band.id,
        actorName: staff,
      });

      playNfcBeep('ok', soundEnabled);
      setCompleteTarget(null);
      setFeedback({
        type: 'success',
        title: `Completed · ${band.bandId}`,
        message: `${bookingCode} (${bookingName}) marked Completed.${
          refundedCoins > 0 ? ` Settled ${refundedCoins} coins via ${completeRefundMethod}.` : ''
        } Wristband moved to ${
          completeNextState === 'pending_sanitation' ? 'Need Clearing' : 'Ready'
        }.`,
      });
    } catch (err: any) {
      playNfcBeep('err', soundEnabled);
      setFeedback({
        type: 'error',
        title: 'Completion Failed',
        message: err?.message || 'Could not complete wristband session.',
      });
    } finally {
      setProcessingBandId(null);
    }
  };

  const confirmAssignToBooking = () => {
    if (!assignTarget) return;
    const bandId = assignTarget.band.bandId;
    const targetBooking = selectedAssignBookingId || undefined;
    setAssignTarget(null);
    setAssignBookingSearch('');
    setSelectedAssignBookingId('');
    setFeedback({
      type: 'success',
      title: `Assigning ${bandId}`,
      message: targetBooking
        ? 'Opening booking wristband writer for the selected booking.'
        : 'Opening pending bookings list to assign this wristband.',
    });
    onAssignBandToWrite?.(bandId, targetBooking);
  };

  const statCards: Array<{
    key: StatusFilterValue;
    label: string;
    value: number;
    subtext: string;
    toneClass: string;
  }> = [
    {
      key: 'all',
      label: 'Total Bands',
      value: counts.total,
      subtext: 'All registered straps',
      toneClass: 'text-slate-900',
    },
    {
      key: 'available',
      label: 'Ready',
      value: counts.available,
      subtext: 'Available to assign',
      toneClass: 'text-emerald-700',
    },
    {
      key: 'in_use',
      label: 'In Use',
      value: counts.inUse,
      subtext: 'Active on guests',
      toneClass: 'text-[#0F766E]',
    },
    {
      key: 'pending_sanitation',
      label: 'Need Clearing',
      value: counts.pendingSanitation,
      subtext: 'Awaiting wipe & reset',
      toneClass: counts.pendingSanitation > 0 ? 'text-red-600' : 'text-slate-900',
    },
    {
      key: 'damaged',
      label: 'Damaged / Lost',
      value: counts.damaged + counts.lost,
      subtext: `${counts.damaged} damaged · ${counts.lost} lost`,
      toneClass: counts.damaged + counts.lost > 0 ? 'text-rose-700' : 'text-slate-900',
    },
  ];

  return (
    <div className="space-y-4 tabular-nums">
      {/* Confirmation / Status Banner */}
      {feedback && (
        <div
          className={cn(
            'rounded-xl border px-4 py-3 flex items-start justify-between gap-3 text-xs',
            feedback.type === 'success' && 'bg-emerald-50 border-emerald-200 text-emerald-950',
            feedback.type === 'error' && 'bg-rose-50 border-rose-200 text-rose-950',
            feedback.type === 'warning' && 'bg-red-50 border-red-200 text-red-800',
            feedback.type === 'info' && 'bg-[#F0FDFA] border-[#99F6E4] text-slate-900'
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
              <Radio className="h-4 w-4 text-[#0F766E] shrink-0 mt-0.5" />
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
            aria-label="Dismiss notification"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Card Statistics */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        {statCards.map((card) => {
          const isSelected =
            statusFilter === card.key ||
            (card.key === 'damaged' && statusFilter === 'lost');
          return (
            <button
              key={card.key}
              type="button"
              onClick={() => {
                if (card.key === 'damaged' && statusFilter === 'damaged') {
                  setStatusFilter('lost');
                } else if (card.key === 'damaged' && statusFilter === 'lost') {
                  setStatusFilter('all');
                } else {
                  setStatusFilter((prev) => (prev === card.key ? 'all' : card.key));
                }
              }}
              className={cn(
                'text-left bg-white rounded-2xl border p-4 transition-colors cursor-pointer space-y-1',
                isSelected
                  ? 'border-[#0F766E] ring-1 ring-[#0F766E]/25 bg-[#F0FDFA]/40'
                  : 'border-slate-200 hover:border-slate-300'
              )}
            >
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 block">
                {card.label}
              </span>
              <div className={cn('text-2xl font-bold tracking-tight', card.toneClass)}>
                {card.value}
              </div>
              <span className="text-[11px] text-slate-500 block">{card.subtext}</span>
            </button>
          );
        })}
      </div>

      {/* Search Form (Scan to Search & Redirect OR Type Manually) */}
      <div className="bg-white border border-slate-200 rounded-2xl p-3.5 sm:p-4">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            focusMatchedBand(searchQuery, false);
          }}
          className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5"
        >
          <div className="relative flex-1 min-w-0">
            <Search className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                if (highlightedBandId) setHighlightedBandId(null);
              }}
              placeholder="Scan wristband or type Band Code, Chip UID, Booking ID, or Name..."
              className="w-full h-10 pl-10 pr-9 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:border-[#0F766E] text-xs font-medium text-slate-900 placeholder:text-slate-400 outline-none transition-colors"
            />
            {(searchQuery || highlightedBandId) && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setHighlightedBandId(null);
                }}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                title="Clear search"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleScanSearchNfc}
              className={cn(
                'h-10 px-3.5 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap',
                isScanningSearch
                  ? 'bg-emerald-600 border-emerald-700 text-white'
                  : 'bg-[#F0FDFA] border-[#99F6E4] text-[#0F766E] hover:bg-teal-100/70'
              )}
            >
              <ScanLine className={cn('h-3.5 w-3.5', isScanningSearch && 'animate-pulse')} />
              <span>{isScanningSearch ? 'Tap Band...' : 'Scan to Find'}</span>
            </button>

            <button
              type="submit"
              className="h-10 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer transition-colors whitespace-nowrap"
            >
              Find Band
            </button>
          </div>
        </form>
      </div>

      {/* Wristband List */}
      <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
        {/* Status Filter Strip */}
        <div className="px-4 py-3 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-1 bg-slate-100 p-1 rounded-xl">
            {(
              [
                { id: 'all', label: `All (${counts.total})` },
                { id: 'available', label: `Ready (${counts.available})` },
                { id: 'in_use', label: `In Use (${counts.inUse})` },
                { id: 'pending_sanitation', label: `Need Clearing (${counts.pendingSanitation})` },
                { id: 'damaged', label: `Damaged (${counts.damaged})` },
                { id: 'lost', label: `Lost (${counts.lost})` },
              ] as Array<{ id: StatusFilterValue; label: string }>
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setStatusFilter(tab.id)}
                className={cn(
                  'px-2.5 py-1.5 rounded-lg text-[11px] font-semibold whitespace-nowrap transition-colors cursor-pointer',
                  statusFilter === tab.id
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                )}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {(searchQuery || statusFilter !== 'all') && (
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setStatusFilter('all');
                setHighlightedBandId(null);
              }}
              className="text-xs font-semibold text-[#0F766E] hover:underline cursor-pointer"
            >
              Show All ({counts.total})
            </button>
          )}
        </div>

        {loading && bands.length === 0 ? (
          <div className="py-12 text-center text-xs text-slate-400">Loading wristbands...</div>
        ) : filteredBands.length === 0 ? (
          <div className="py-12 px-4 text-center space-y-2">
            <p className="text-xs font-semibold text-slate-700">No wristbands found</p>
            <p className="text-xs text-slate-500">
              {bands.length === 0
                ? 'Click "Add New Band" at the top right to register your first wristband.'
                : 'Try clearing the search query or switching status filter.'}
            </p>
          </div>
        ) : (
          <>
            {/* Desktop Clean 4-Column Table */}
            <div className="hidden md:block">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-100 bg-slate-50/70 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    <th className="py-2.5 px-4 w-[24%]">Code</th>
                    <th className="py-2.5 px-4 w-[26%]">Status</th>
                    <th className="py-2.5 px-4 w-[18%]">Stats</th>
                    <th className="py-2.5 px-4 w-[32%] text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {filteredBands.map((row) => {
                    const { band, activeDoc, bookingCode, bookingName, coins, lifecycle } = row;
                    const isBusy = processingBandId === band.id;
                    const isHighlighted = highlightedBandId === band.id;

                    return (
                      <tr
                        key={band.id}
                        ref={(el) => {
                          rowRefs.current[band.id] = el;
                        }}
                        className={cn(
                          'transition-colors',
                          isHighlighted
                            ? 'bg-[#F0FDFA] ring-1 ring-inset ring-[#0F766E]/40'
                            : lifecycle === 'lost' || lifecycle === 'damaged'
                            ? 'bg-slate-50/50 hover:bg-slate-50'
                            : 'hover:bg-slate-50/70'
                        )}
                      >
                        {/* Code */}
                        <td className="py-3 px-4 align-middle">
                          <div
                            className={cn(
                              'font-mono font-bold text-sm',
                              lifecycle === 'lost' || lifecycle === 'damaged'
                                ? 'text-slate-400 line-through'
                                : 'text-slate-900'
                            )}
                          >
                            {band.bandId}
                          </div>
                          <div className="text-[11px] text-slate-500 mt-0.5 truncate max-w-[230px]">
                            <span className="font-mono">{band.chipColonHex || band.chipUid}</span>
                            {band.label ? ` · ${band.label}` : ''}
                          </div>
                        </td>

                        {/* Status */}
                        <td className="py-3 px-4 align-middle">
                          <div
                            className={cn(
                              'font-semibold inline-flex items-center gap-1.5',
                              lifecycle === 'available' && 'text-emerald-700',
                              lifecycle === 'in_use' && 'text-[#0F766E]',
                              lifecycle === 'pending_sanitation' && 'text-red-600',
                              lifecycle === 'damaged' && 'text-amber-700',
                              lifecycle === 'lost' && 'text-rose-700'
                            )}
                          >
                            <span>{getStatusLabel(lifecycle)}</span>
                          </div>

                          {lifecycle === 'in_use' ? (
                            <div className="text-[11px] font-medium text-slate-700 mt-0.5 truncate max-w-[260px]">
                              <span className="font-mono font-semibold text-slate-900">
                                {bookingCode}
                              </span>
                              {' · '}
                              <span>{bookingName}</span>
                            </div>
                          ) : lifecycle === 'pending_sanitation' &&
                            (band.lastBandCode || band.lastGuestName) ? (
                            <div className="text-[11px] text-slate-500 mt-0.5 truncate max-w-[260px]">
                              Prev: {band.lastBandCode || ''} {band.lastGuestName || ''}
                            </div>
                          ) : null}
                        </td>

                        {/* Stats */}
                        <td className="py-3 px-4 align-middle">
                          <div className="font-medium text-slate-800">
                            Used {band.usageCount || 0}×
                          </div>
                          {lifecycle === 'in_use' ? (
                            <div className="text-[11px] font-semibold text-[#0F766E] mt-0.5">
                              {coins.toLocaleString()} Coins ·{' '}
                              {formatPrice(coins * NFC_COIN_VALUE_IDR)}
                            </div>
                          ) : (
                            <div className="text-[11px] text-slate-500 mt-0.5">
                              {band.lastUsedAt
                                ? `Last ${formatShortDate(band.lastUsedAt)}`
                                : `Added ${formatShortDate(band.createdAt)}`}
                            </div>
                          )}
                        </td>

                        {/* Action */}
                        <td className="py-3 px-4 align-middle text-right">
                          <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                            {lifecycle === 'in_use' && activeDoc ? (
                              <>
                                {canManageLifecycle && (
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => {
                                      setCompleteNextState('pending_sanitation');
                                      setCompleteRefundMethod('Cash Refund');
                                      setCompleteTarget(row);
                                    }}
                                    className="px-2.5 py-1.5 rounded-lg bg-[#0F766E] hover:bg-[#115E59] text-white text-[11px] font-semibold cursor-pointer disabled:opacity-45 transition-colors whitespace-nowrap"
                                  >
                                    Completed
                                  </button>
                                )}
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => setBalanceTarget(row)}
                                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-semibold cursor-pointer disabled:opacity-45 transition-colors whitespace-nowrap"
                                >
                                  Band Details / Balance
                                </button>
                                {canManageLifecycle && (
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() =>
                                      setReturnTarget({ band, activeDoc, scanVerified: false })
                                    }
                                    className="px-2.5 py-1.5 rounded-lg border border-[#99F6E4] bg-[#F0FDFA] hover:bg-teal-100/70 text-[#0F766E] text-[11px] font-semibold cursor-pointer disabled:opacity-45 transition-colors whitespace-nowrap"
                                  >
                                    Clearing
                                  </button>
                                )}
                              </>
                            ) : lifecycle === 'available' ? (
                              canManageLifecycle ? (
                                <>
                                  {onAssignBandToWrite && (
                                    <button
                                      type="button"
                                      disabled={isBusy}
                                      onClick={() => {
                                        setAssignBookingSearch('');
                                        setSelectedAssignBookingId('');
                                        setAssignTarget(row);
                                      }}
                                      className="px-2.5 py-1.5 rounded-lg bg-[#0F766E] hover:bg-[#115E59] text-white text-[11px] font-semibold cursor-pointer disabled:opacity-45 transition-colors whitespace-nowrap"
                                    >
                                      Assign to a Booking
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => setConfirmDialog({ kind: 'mark_lost', row })}
                                    className="px-2.5 py-1.5 rounded-lg border border-rose-200 bg-white hover:bg-rose-50 text-rose-700 text-[11px] font-semibold cursor-pointer disabled:opacity-45 transition-colors whitespace-nowrap"
                                  >
                                    Mark Lost
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => setConfirmDialog({ kind: 'mark_damaged', row })}
                                    className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-semibold cursor-pointer disabled:opacity-45 transition-colors whitespace-nowrap"
                                  >
                                    Mark Damaged
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => setConfirmDialog({ kind: 'delete', row })}
                                    className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-rose-50 text-slate-500 hover:text-rose-700 hover:border-rose-200 text-[11px] font-semibold cursor-pointer disabled:opacity-45 transition-colors whitespace-nowrap"
                                  >
                                    Delete
                                  </button>
                                </>
                              ) : (
                                <span className="text-[11px] font-medium text-slate-400">
                                  Ready in Stock
                                </span>
                              )
                            ) : lifecycle === 'pending_sanitation' ? (
                              canManageLifecycle ? (
                                <>
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => {
                                      setClearScanVerifyInput('');
                                      setConfirmDialog({ kind: 'clear_sanitation', row });
                                    }}
                                    className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold cursor-pointer disabled:opacity-45 transition-colors whitespace-nowrap"
                                  >
                                    Clearing
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => setConfirmDialog({ kind: 'mark_lost', row })}
                                    className="px-2.5 py-1.5 rounded-lg border border-rose-200 bg-white hover:bg-rose-50 text-rose-700 text-[11px] font-semibold cursor-pointer disabled:opacity-45 transition-colors whitespace-nowrap"
                                  >
                                    Mark Lost
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => setConfirmDialog({ kind: 'mark_damaged', row })}
                                    className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-semibold cursor-pointer disabled:opacity-45 transition-colors whitespace-nowrap"
                                  >
                                    Mark Damaged
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => setConfirmDialog({ kind: 'delete', row })}
                                    className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-rose-50 text-slate-500 hover:text-rose-700 hover:border-rose-200 text-[11px] font-semibold cursor-pointer disabled:opacity-45 transition-colors whitespace-nowrap"
                                  >
                                    Delete
                                  </button>
                                </>
                              ) : (
                                <span className="text-[11px] font-medium text-amber-700">
                                  Awaiting Clear
                                </span>
                              )
                            ) : canManageLifecycle ? (
                              <>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => setConfirmDialog({ kind: 'restore_ready', row })}
                                  className="px-2.5 py-1.5 rounded-lg border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-[11px] font-semibold cursor-pointer disabled:opacity-45 transition-colors whitespace-nowrap"
                                >
                                  Restore to Ready
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => setConfirmDialog({ kind: 'delete', row })}
                                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-rose-50 text-slate-500 hover:text-rose-700 hover:border-rose-200 text-[11px] font-semibold cursor-pointer disabled:opacity-45 transition-colors whitespace-nowrap"
                                >
                                  Delete
                                </button>
                              </>
                            ) : (
                              <span className="text-[11px] font-medium text-slate-400">
                                {getStatusLabel(lifecycle)}
                              </span>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile Card List (Zero Horizontal Scroll) */}
            <div className="md:hidden divide-y divide-slate-100">
              {filteredBands.map((row) => {
                const { band, activeDoc, bookingCode, bookingName, coins, lifecycle } = row;
                const isBusy = processingBandId === band.id;
                return (
                  <div
                    key={band.id}
                    className={cn(
                      'p-4 space-y-2.5 text-xs',
                      highlightedBandId === band.id && 'bg-[#F0FDFA]'
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="font-mono font-bold text-sm text-slate-900">
                          {band.bandId}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {band.chipColonHex || band.chipUid}
                          {band.label ? ` · ${band.label}` : ''}
                        </div>
                      </div>
                      <span
                        className={cn(
                          'text-xs font-semibold shrink-0',
                          lifecycle === 'available' && 'text-emerald-700',
                          lifecycle === 'in_use' && 'text-[#0F766E]',
                          lifecycle === 'pending_sanitation' && 'text-red-600',
                          lifecycle === 'damaged' && 'text-amber-700',
                          lifecycle === 'lost' && 'text-rose-700'
                        )}
                      >
                        {getStatusLabel(lifecycle)}
                      </span>
                    </div>

                    {lifecycle === 'in_use' && (
                      <div className="text-xs text-slate-700">
                        <span className="font-mono font-semibold text-slate-900">{bookingCode}</span>
                        {' · '}
                        <span>{bookingName}</span>
                        {' · '}
                        <span className="font-semibold text-[#0F766E]">
                          {coins.toLocaleString()} Coins
                        </span>
                      </div>
                    )}

                    <div className="text-[11px] text-slate-500">
                      Used {band.usageCount || 0}× ·{' '}
                      {band.lastUsedAt
                        ? `Last ${formatShortDate(band.lastUsedAt)}`
                        : `Added ${formatShortDate(band.createdAt)}`}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      {lifecycle === 'in_use' && activeDoc ? (
                        <>
                          {canManageLifecycle && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => {
                                setCompleteNextState('pending_sanitation');
                                setCompleteRefundMethod('Cash Refund');
                                setCompleteTarget(row);
                              }}
                              className="px-3 py-2 rounded-lg bg-[#0F766E] text-white text-[11px] font-semibold cursor-pointer"
                            >
                              Completed
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => setBalanceTarget(row)}
                            className="px-3 py-2 rounded-lg border border-slate-200 bg-white text-slate-700 text-[11px] font-semibold cursor-pointer"
                          >
                            Band Details / Balance
                          </button>
                          {canManageLifecycle && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                setReturnTarget({ band, activeDoc, scanVerified: false })
                              }
                              className="px-3 py-2 rounded-lg border border-[#99F6E4] bg-[#F0FDFA] text-[#0F766E] text-[11px] font-semibold cursor-pointer"
                            >
                              Clearing
                            </button>
                          )}
                        </>
                      ) : lifecycle === 'available' ? (
                        canManageLifecycle ? (
                          <>
                            {onAssignBandToWrite && (
                              <button
                                type="button"
                                onClick={() => {
                                  setAssignBookingSearch('');
                                  setSelectedAssignBookingId('');
                                  setAssignTarget(row);
                                }}
                                className="px-3 py-2 rounded-lg bg-[#0F766E] text-white text-[11px] font-semibold cursor-pointer"
                              >
                                Assign to a Booking
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setConfirmDialog({ kind: 'mark_lost', row })}
                              className="px-2.5 py-2 rounded-lg border border-rose-200 text-rose-700 text-[11px] font-semibold cursor-pointer"
                            >
                              Mark Lost
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDialog({ kind: 'mark_damaged', row })}
                              className="px-2.5 py-2 rounded-lg border border-slate-200 text-slate-700 text-[11px] font-semibold cursor-pointer"
                            >
                              Mark Damaged
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDialog({ kind: 'delete', row })}
                              className="px-2.5 py-2 rounded-lg border border-slate-200 text-slate-500 text-[11px] font-semibold cursor-pointer"
                            >
                              Delete
                            </button>
                          </>
                        ) : (
                          <span className="text-[11px] font-medium text-slate-400">
                            Ready in Stock
                          </span>
                        )
                      ) : lifecycle === 'pending_sanitation' ? (
                        canManageLifecycle ? (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                setClearScanVerifyInput('');
                                setConfirmDialog({ kind: 'clear_sanitation', row });
                              }}
                              className="px-3 py-2 rounded-lg bg-emerald-600 text-white text-[11px] font-semibold cursor-pointer"
                            >
                              Clearing
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDialog({ kind: 'mark_lost', row })}
                              className="px-2.5 py-2 rounded-lg border border-rose-200 text-rose-700 text-[11px] font-semibold cursor-pointer"
                            >
                              Mark Lost
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDialog({ kind: 'mark_damaged', row })}
                              className="px-2.5 py-2 rounded-lg border border-slate-200 text-slate-700 text-[11px] font-semibold cursor-pointer"
                            >
                              Mark Damaged
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDialog({ kind: 'delete', row })}
                              className="px-2.5 py-2 rounded-lg border border-slate-200 text-slate-500 text-[11px] font-semibold cursor-pointer"
                            >
                              Delete
                            </button>
                          </>
                        ) : (
                          <span className="text-[11px] font-medium text-amber-700">
                            Awaiting Clear
                          </span>
                        )
                      ) : canManageLifecycle ? (
                        <>
                          <button
                            type="button"
                            onClick={() => setConfirmDialog({ kind: 'restore_ready', row })}
                            className="px-3 py-2 rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-800 text-[11px] font-semibold cursor-pointer"
                          >
                            Restore to Ready
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDialog({ kind: 'delete', row })}
                            className="px-2.5 py-2 rounded-lg border border-slate-200 text-slate-500 text-[11px] font-semibold cursor-pointer"
                          >
                            Delete
                          </button>
                        </>
                      ) : (
                        <span className="text-[11px] font-medium text-slate-400">
                          {getStatusLabel(lifecycle)}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>

      {/* Add New Band Modal */}
      {showAddModal && canRegisterBands && (
        <div
          className="fixed inset-0 z-[260] bg-slate-950/50 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setShowAddModal(false)}
        >
          <div
            className="w-full max-w-lg bg-white rounded-2xl border border-slate-200 shadow-xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-slate-900">Add New Band</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Register physical wristbands into stock as Ready.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowBulkMode((v) => !v)}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                >
                  <ListPlus className="h-3.5 w-3.5" />
                  <span>{showBulkMode ? 'Single' : 'Bulk'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
                  aria-label="Close modal"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="p-5">
              {!showBulkMode ? (
                <form onSubmit={handleAddSingleBand} className="space-y-4">
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label className="text-xs font-semibold text-slate-700">
                        Band Code / Hardware UID *
                      </label>
                      <button
                        type="button"
                        onClick={handleTapPhoneForAdd}
                        className="text-xs font-semibold text-[#0F766E] hover:underline inline-flex items-center gap-1 cursor-pointer"
                      >
                        <ScanLine className="h-3.5 w-3.5" />
                        <span>{isReadingNfcAdd ? 'Tap Band Now...' : 'Read Chip UID'}</span>
                      </button>
                    </div>
                    <input
                      ref={bandAddInputRef}
                      type="text"
                      required
                      value={singleBandInput}
                      onChange={(e) => setSingleBandInput(e.target.value.toUpperCase())}
                      placeholder="e.g. 040A909A/1001"
                      className="w-full h-10 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:border-[#0F766E] px-3.5 text-xs font-mono font-semibold text-slate-900 outline-none"
                    />
                  </div>

                  <div>
                    <label className="text-xs font-semibold text-slate-700 block mb-1.5">
                      Label / Strap Color (Optional)
                    </label>
                    <input
                      type="text"
                      value={singleLabelInput}
                      onChange={(e) => setSingleLabelInput(e.target.value)}
                      placeholder="e.g. Teal Adult Strap"
                      className="w-full h-10 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:border-[#0F766E] px-3.5 text-xs text-slate-900 outline-none"
                    />
                  </div>

                  {parsedAddPreview.chipUid && (
                    <div className="rounded-xl bg-slate-50 border border-slate-200 px-3 py-2 text-[11px] text-slate-600 flex flex-wrap items-center gap-2">
                      <span>
                        ID: <strong className="font-mono text-slate-900">{parsedAddPreview.canonical}</strong>
                      </span>
                      <span>·</span>
                      <span>
                        Chip: <strong className="font-mono text-slate-900">{parsedAddPreview.chipColonHex}</strong>
                      </span>
                    </div>
                  )}

                  <div className="flex items-center justify-end gap-2 pt-2">
                    <button
                      type="button"
                      onClick={() => setShowAddModal(false)}
                      className="h-10 px-4 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={isSavingBand || !singleBandInput.trim()}
                      className="h-10 px-4 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>{isSavingBand ? 'Saving...' : 'Confirm Add Band'}</span>
                    </button>
                  </div>
                </form>
              ) : (
                <div className="space-y-4">
                  <div>
                    <label className="text-xs font-semibold text-slate-700 block mb-1.5">
                      Paste Band Codes (one per line, optional comma label)
                    </label>
                    <textarea
                      rows={5}
                      value={bulkInput}
                      onChange={(e) => setBulkInput(e.target.value.toUpperCase())}
                      placeholder={'040A909A/1001, Adult Teal\n040A909B/1002, Child Strap'}
                      className="w-full rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:border-[#0F766E] p-3 text-xs font-mono text-slate-900 outline-none"
                    />
                  </div>
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setShowAddModal(false)}
                      className="h-10 px-4 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={isSavingBand || !bulkInput.trim()}
                      onClick={handleBulkImport}
                      className="h-10 px-4 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold cursor-pointer disabled:opacity-45"
                    >
                      {isSavingBand ? 'Importing...' : 'Confirm Import'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Assign to a Booking Confirmation Modal */}
      {assignTarget && (
        <div
          className="fixed inset-0 z-[265] bg-slate-950/50 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setAssignTarget(null)}
        >
          <div
            className="w-full max-w-lg bg-white rounded-2xl border border-slate-200 shadow-xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">Assign to a Booking</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Confirm assigning wristband{' '}
                  <span className="font-mono font-bold text-slate-900">
                    {assignTarget.band.bandId}
                  </span>{' '}
                  to a guest booking.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAssignTarget(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-5 space-y-3">
              <div className="relative">
                <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={assignBookingSearch}
                  onChange={(e) => setAssignBookingSearch(e.target.value)}
                  placeholder="Optional: search pending Booking ID or Guest Name..."
                  className="w-full h-9 pl-9 pr-3 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:border-[#0F766E] text-xs outline-none"
                />
              </div>

              <div className="max-h-56 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-xl">
                {assignableBookings.length === 0 ? (
                  <p className="p-4 text-xs text-slate-500 text-center">
                    No pending bookings matched. You can still confirm to browse all bookings.
                  </p>
                ) : (
                  assignableBookings.map(({ booking, summary, code, customerName }) => {
                    const active = selectedAssignBookingId === booking.id;
                    return (
                      <button
                        key={booking.id}
                        type="button"
                        onClick={() =>
                          setSelectedAssignBookingId((prev) =>
                            prev === booking.id ? '' : booking.id
                          )
                        }
                        className={cn(
                          'w-full text-left px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs transition-colors cursor-pointer',
                          active ? 'bg-[#F0FDFA] text-slate-900' : 'hover:bg-slate-50'
                        )}
                      >
                        <div className="min-w-0">
                          <div className="font-semibold text-slate-900 truncate">
                            <span className="font-mono text-[#0F766E]">{code}</span> · {customerName}
                          </div>
                          <div className="text-[11px] text-slate-500 truncate flex items-center gap-1.5">
                            <Calendar className="h-3 w-3 shrink-0" />
                            <span>
                              {booking.date || 'No date'} · {booking.tourTitle || 'Tour Booking'}
                            </span>
                          </div>
                        </div>
                        <span className="text-[11px] font-semibold text-slate-600 shrink-0">
                          {summary.written}/{summary.required} bands
                        </span>
                      </button>
                    );
                  })
                )}
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setAssignTarget(null)}
                  className="h-10 px-4 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={confirmAssignToBooking}
                  className="h-10 px-4 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <span>
                    {selectedAssignBookingId
                      ? 'Confirm & Open Booking Writer'
                      : 'Confirm & Browse Bookings'}
                  </span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Generic Confirmation Modal (Mark Lost, Mark Damaged, Restore Ready, Clearing, Delete) */}
      {confirmDialog && (
        <div
          className="fixed inset-0 z-[265] bg-slate-950/50 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setConfirmDialog(null)}
        >
          <div
            className="w-full max-w-md bg-white rounded-2xl border border-slate-200 shadow-xl p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <div
                className={cn(
                  'h-10 w-10 rounded-xl flex items-center justify-center shrink-0',
                  confirmDialog.kind === 'restore_ready' || confirmDialog.kind === 'clear_sanitation'
                    ? 'bg-emerald-50 text-emerald-700'
                    : 'bg-rose-50 text-rose-700'
                )}
              >
                {confirmDialog.kind === 'mark_lost' && <ShieldAlert className="h-5 w-5" />}
                {confirmDialog.kind === 'mark_damaged' && <Ban className="h-5 w-5" />}
                {confirmDialog.kind === 'delete' && <Trash2 className="h-5 w-5" />}
                {confirmDialog.kind === 'restore_ready' && <RotateCcw className="h-5 w-5" />}
                {confirmDialog.kind === 'clear_sanitation' && <Eraser className="h-5 w-5" />}
              </div>
              <div className="min-w-0">
                <h3 className="text-base font-bold text-slate-900">
                  {confirmDialog.kind === 'mark_lost' && 'Confirm Mark Lost'}
                  {confirmDialog.kind === 'mark_damaged' && 'Confirm Mark Damaged'}
                  {confirmDialog.kind === 'delete' && 'Confirm Delete Wristband'}
                  {confirmDialog.kind === 'restore_ready' && 'Confirm Restore to Ready'}
                  {confirmDialog.kind === 'clear_sanitation' && 'Confirm Clearing & Reset'}
                </h3>
                <p className="text-xs text-slate-600 mt-1">
                  {confirmDialog.kind === 'mark_lost' && (
                    <>
                      Mark wristband{' '}
                      <strong className="font-mono text-slate-900">
                        {confirmDialog.row.band.bandId}
                      </strong>{' '}
                      as <strong>Lost</strong>? It will be pulled from circulation so it cannot be
                      assigned to bookings.
                    </>
                  )}
                  {confirmDialog.kind === 'mark_damaged' && (
                    <>
                      Mark wristband{' '}
                      <strong className="font-mono text-slate-900">
                        {confirmDialog.row.band.bandId}
                      </strong>{' '}
                      as <strong>Damaged</strong>? It will be pulled out of active stock.
                    </>
                  )}
                  {confirmDialog.kind === 'delete' && (
                    <>
                      Delete wristband{' '}
                      <strong className="font-mono text-slate-900">
                        {confirmDialog.row.band.bandId}
                      </strong>{' '}
                      permanently from inventory? Past booking logs will remain preserved.
                    </>
                  )}
                  {confirmDialog.kind === 'restore_ready' && (
                    <>
                      Restore wristband{' '}
                      <strong className="font-mono text-slate-900">
                        {confirmDialog.row.band.bandId}
                      </strong>{' '}
                      back to <strong>Ready</strong> status?
                    </>
                  )}
                  {confirmDialog.kind === 'clear_sanitation' && (
                    <>
                      Confirm physical cleaning &amp; reset for wristband{' '}
                      <strong className="font-mono text-slate-900">
                        {confirmDialog.row.band.bandId}
                      </strong>{' '}
                      to move it to <strong>Ready</strong>.
                    </>
                  )}
                </p>
              </div>
            </div>

            {confirmDialog.kind === 'clear_sanitation' && (
              <div className="space-y-1.5">
                <label className="text-[11px] font-semibold text-slate-600 block">
                  Optional Physical Scan Verification
                </label>
                <input
                  type="text"
                  value={clearScanVerifyInput}
                  onChange={(e) => setClearScanVerifyInput(e.target.value.toUpperCase())}
                  placeholder={`Tap band or leave blank to confirm (${confirmDialog.row.band.bandId})`}
                  className="w-full h-9 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:border-[#0F766E] px-3 text-xs font-mono outline-none"
                />
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={processingBandId === confirmDialog.row.band.id}
                onClick={() => setConfirmDialog(null)}
                className="h-10 px-4 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={processingBandId === confirmDialog.row.band.id}
                onClick={executeConfirmedDialog}
                className={cn(
                  'h-10 px-4 rounded-xl text-white text-xs font-semibold cursor-pointer disabled:opacity-45',
                  confirmDialog.kind === 'restore_ready' ||
                    confirmDialog.kind === 'clear_sanitation'
                    ? 'bg-emerald-600 hover:bg-emerald-700'
                    : 'bg-rose-600 hover:bg-rose-700'
                )}
              >
                {processingBandId === confirmDialog.row.band.id
                  ? 'Saving...'
                  : confirmDialog.kind === 'mark_lost'
                  ? 'Confirm Mark Lost'
                  : confirmDialog.kind === 'mark_damaged'
                  ? 'Confirm Mark Damaged'
                  : confirmDialog.kind === 'delete'
                  ? 'Confirm Delete'
                  : confirmDialog.kind === 'restore_ready'
                  ? 'Confirm Ready'
                  : 'Confirm Clear & Ready'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* In Use -> Completed Confirmation Modal */}
      {completeTarget && completeTarget.activeDoc && (
        <div
          className="fixed inset-0 z-[265] bg-slate-950/50 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setCompleteTarget(null)}
        >
          <div
            className="w-full max-w-md bg-white rounded-2xl border border-slate-200 shadow-xl p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">Confirm Completed Trip</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  <span className="font-mono font-bold text-slate-900">
                    {completeTarget.band.bandId}
                  </span>{' '}
                  · {completeTarget.bookingCode} ({completeTarget.bookingName})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCompleteTarget(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {completeTarget.coins > 0 && (
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-3.5 space-y-2.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-slate-700">Remaining Balance</span>
                  <span className="font-bold text-[#0F766E]">
                    {completeTarget.coins.toLocaleString()} Coins (
                    {formatPrice(completeTarget.coins * NFC_COIN_VALUE_IDR)})
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  {(
                    [
                      { id: 'Cash Refund', label: 'Cash Refund', icon: Banknote },
                      { id: 'Bank / QRIS Transfer', label: 'Transfer', icon: Landmark },
                      { id: 'No Refund (Forfeit)', label: 'No Refund', icon: XCircle },
                    ] as const
                  ).map((opt) => {
                    const Icon = opt.icon;
                    const active = completeRefundMethod === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setCompleteRefundMethod(opt.id)}
                        className={cn(
                          'px-2 py-2 rounded-lg border text-[11px] font-semibold flex items-center justify-center gap-1 cursor-pointer transition-colors',
                          active
                            ? 'bg-[#F0FDFA] border-[#0F766E] text-[#0F766E]'
                            : 'bg-white border-slate-200 text-slate-600'
                        )}
                      >
                        <Icon className="h-3.5 w-3.5 shrink-0" />
                        <span className="truncate">{opt.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="space-y-2">
              <span className="text-xs font-semibold text-slate-700 block">
                Wristband Status After Completion
              </span>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setCompleteNextState('pending_sanitation')}
                  className={cn(
                    'p-3 rounded-xl border text-left text-xs cursor-pointer transition-colors',
                    completeNextState === 'pending_sanitation'
                      ? 'bg-[#F0FDFA] border-[#0F766E]'
                      : 'bg-slate-50 border-slate-200'
                  )}
                >
                  <div className="font-bold text-slate-900">Need Clearing</div>
                  <div className="text-[11px] text-slate-500 mt-0.5">Send to cleaning queue</div>
                </button>
                <button
                  type="button"
                  onClick={() => setCompleteNextState('available')}
                  className={cn(
                    'p-3 rounded-xl border text-left text-xs cursor-pointer transition-colors',
                    completeNextState === 'available'
                      ? 'bg-emerald-50 border-emerald-600'
                      : 'bg-slate-50 border-slate-200'
                  )}
                >
                  <div className="font-bold text-slate-900">Ready Now</div>
                  <div className="text-[11px] text-slate-500 mt-0.5">Already wiped &amp; clean</div>
                </button>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={processingBandId === completeTarget.band.id}
                onClick={() => setCompleteTarget(null)}
                className="h-10 px-4 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={processingBandId === completeTarget.band.id}
                onClick={executeCompletedTrip}
                className="h-10 px-4 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span>
                  {processingBandId === completeTarget.band.id
                    ? 'Completing...'
                    : 'Confirm Completed'}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* In Use -> Check Point/Balance Modal */}
      {balanceTarget && balanceTarget.activeDoc && (
        <div
          className="fixed inset-0 z-[265] bg-slate-950/50 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setBalanceTarget(null)}
        >
          <div
            className="w-full max-w-lg bg-white rounded-2xl border border-slate-200 shadow-xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">Check Point &amp; Balance</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  <span className="font-mono font-bold text-slate-900">
                    {balanceTarget.band.bandId}
                  </span>{' '}
                  · {balanceTarget.bookingCode} ({balanceTarget.bookingName})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setBalanceTarget(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 max-h-[75vh] overflow-y-auto">
              <div className="rounded-xl bg-[#F0FDFA] border border-[#99F6E4] p-4 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <div className="h-10 w-10 rounded-xl bg-white text-[#0F766E] flex items-center justify-center border border-[#99F6E4]">
                    <Coins className="h-5 w-5" />
                  </div>
                  <div>
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      Current Point Balance
                    </div>
                    <div className="text-xl font-bold text-[#0F766E]">
                      {balanceTarget.coins.toLocaleString()} Coins
                    </div>
                  </div>
                </div>
                <div className="text-right">
                  <div className="text-[11px] text-slate-500">IDR Equivalent</div>
                  <div className="text-sm font-bold text-slate-900">
                    {formatPrice(balanceTarget.coins * NFC_COIN_VALUE_IDR)}
                  </div>
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 divide-y divide-slate-100 text-xs">
                <div className="px-3.5 py-2.5 flex items-center justify-between gap-2">
                  <span className="text-slate-500">Booking / Guest</span>
                  <span className="font-semibold text-slate-900">
                    {balanceTarget.bookingCode} · {balanceTarget.bookingName}
                  </span>
                </div>
                <div className="px-3.5 py-2.5 flex items-center justify-between gap-2">
                  <span className="text-slate-500">Tour / Package</span>
                  <span className="font-medium text-slate-800 truncate max-w-[260px]">
                    {balanceTarget.activeDoc.tourTitle ||
                      balanceTarget.activeBooking?.tourTitle ||
                      '—'}
                  </span>
                </div>
                {(balanceTarget.activeDoc.fastboatDepartStatus ||
                  balanceTarget.activeDoc.fastboatReturnStatus) && (
                  <div className="px-3.5 py-2.5 flex items-center justify-between gap-2">
                    <span className="text-slate-500">Fastboat Passes</span>
                    <span className="font-medium text-slate-800">
                      Depart: {balanceTarget.activeDoc.fastboatDepartStatus || 'valid'} · Return:{' '}
                      {balanceTarget.activeDoc.fastboatReturnStatus || 'valid'}
                    </span>
                  </div>
                )}
              </div>

              {Array.isArray(balanceTarget.activeDoc.entitlements) &&
                balanceTarget.activeDoc.entitlements.length > 0 && (
                  <div className="space-y-1.5">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 block">
                      Package Inclusions
                    </span>
                    <div className="border border-slate-200 rounded-xl divide-y divide-slate-100 text-xs">
                      {balanceTarget.activeDoc.entitlements.map((item) => (
                        <div
                          key={item.id}
                          className="px-3.5 py-2 flex items-center justify-between gap-2"
                        >
                          <span className="text-slate-800 font-medium">{item.name}</span>
                          <span
                            className={cn(
                              'text-[11px] font-semibold',
                              item.active ? 'text-emerald-700' : 'text-slate-400'
                            )}
                          >
                            {item.active ? `Active (${item.quantity || 1}×)` : 'Redeemed'}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

              {Array.isArray(balanceTarget.activeDoc.bandHistory) &&
                balanceTarget.activeDoc.bandHistory.length > 0 && (
                  <div className="space-y-1.5">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 block">
                      Recent Activity
                    </span>
                    <div className="border border-slate-200 rounded-xl divide-y divide-slate-100 text-xs">
                      {balanceTarget.activeDoc.bandHistory.slice(0, 4).map((h) => (
                        <div
                          key={h.id}
                          className="px-3.5 py-2 flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <div className="font-medium text-slate-800 truncate">{h.title}</div>
                            <div className="text-[11px] text-slate-500">
                              {formatShortDate(h.timestamp)}
                            </div>
                          </div>
                          {h.pointsDelta !== 0 && (
                            <span
                              className={cn(
                                'font-mono font-bold shrink-0',
                                h.pointsDelta > 0 ? 'text-emerald-700' : 'text-rose-700'
                              )}
                            >
                              {h.pointsDelta > 0 ? `+${h.pointsDelta}` : h.pointsDelta} Coins
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                {onOpenBandInReader && canOpenReader ? (
                  <button
                    type="button"
                    onClick={() => {
                      const target =
                        balanceTarget.activeDoc?.bandBookingId || balanceTarget.band.bandId;
                      setBalanceTarget(null);
                      onOpenBandInReader(target);
                    }}
                    className="h-10 px-3.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    Open in Scanner
                  </button>
                ) : (
                  <div />
                )}

                <button
                  type="button"
                  onClick={() => {
                    const checked = balanceTarget;
                    setBalanceTarget(null);
                    setFeedback({
                      type: 'success',
                      title: `Balance Confirmed · ${checked.band.bandId}`,
                      message: `${checked.bookingCode} (${checked.bookingName}) has ${checked.coins.toLocaleString()} Coins (${formatPrice(
                        checked.coins * NFC_COIN_VALUE_IDR
                      )}).`,
                    });
                  }}
                  className="h-10 px-4 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold cursor-pointer"
                >
                  Confirm &amp; Done
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* In Use -> Clearing Modal (handles reimbursement, chip wipe & reset) */}
      <BandReturnCleanModal
        isOpen={Boolean(returnTarget)}
        onClose={() => setReturnTarget(null)}
        wristband={returnTarget?.activeDoc || null}
        registeredBandId={returnTarget?.band.bandId}
        station="Wristband Management"
        soundEnabled={soundEnabled}
        initialScanVerified={Boolean(returnTarget?.scanVerified)}
        onCompleted={(res) => {
          setFeedback({
            type: 'success',
            title: `Cleared · Band ${res.bandId}`,
            message:
              res.refundedCoins > 0
                ? `Settled ${res.refundedCoins.toLocaleString()} Coins (${res.refundMethod}) and cleared band.`
                : 'NFC band cleared and returned.',
          });
        }}
      />
    </div>
  );
}
