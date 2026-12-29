import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  addDoc,
  collection,
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import QRCode from 'react-qr-code';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  Coins,
  Copy,
  Lock,
  Plus,
  Printer,
  QrCode,
  Radio,
  RefreshCw,
  ScanLine,
  Search,
  Ship,
  SkipForward,
  Ticket,
  Usb,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import { db, auth } from '../../lib/firebase';
import { BookedLineItem, Booking } from '../../types';
import { cn, formatPrice } from '../../lib/utils';
import {
  buildEntitlementsFromBooking,
  issueRfidAndSyncBookingToLedger,
  recordNfcLedgerEvent,
  resolveCustomerIdFromBooking,
  RfidEntitlementItem,
} from '../../plugins/PluginContext';
import {
  appendOfflineNfcQueue,
  classifyWebNfcError,
  detectDeviceNfcCapabilities,
  estimateNdefBytes,
  loadScanHistory,
  NfcOutboundRecord,
  parsePhysicalBandId,
  physicalIdsMatch,
  saveScanHistory,
  toWebNdefWritePayload,
} from '../../lib/nfcEngine';
import {
  addYmdDays,
  BandActionHistoryEntry,
  clearPendingSanitationBands,
  getBandDocId,
  getBandWriteEligibility,
  getBookingNfcSummary,
  getNfcDateKey,
  getNfcMonthKey,
  NfcCatalogProduct,
  playNfcBeep,
  registerPhysicalBandsToInventory,
  resolveBandFromInventory,
  StoredWristbandDoc,
  updateRegisteredBandItem,
  useLiveNfcCatalog,
  useRegisteredBandInventory,
} from './nfcHubHelpers';
import { getBaliTodayYmd } from '../../lib/pricingEngine';
import { logSystemEvent } from '../../lib/systemLogger';
import { canRegisterPhysicalBand, NormalizedRole } from '../../lib/rbac';
import {
  ContinuousNfcScanPayload,
  useContinuousNfcScanner,
} from './useContinuousNfcScanner';

interface NfcWriteViewProps {
  bookings: Booking[];
  wristbands?: StoredWristbandDoc[];
  effectiveRole?: NormalizedRole;
  initialBookingId?: string;
  initialSlotIndex?: number;
  initialPhysicalBandId?: string;
  isOnline?: boolean;
  standalone?: boolean;
  soundEnabled?: boolean;
  focusedBookingOnly?: boolean;
  onClose?: () => void;
  onWriteRecorded?: () => void;
  onNavigateToRead?: (bookingId?: string, uid?: string) => void;
}

interface WrittenSuccessSummary {
  bandId: string;
  bandCode: string;
  bandBookingId: string;
  slotLabel: string;
  guestName: string;
  bookingId: string;
  pointsAdded: number;
  balanceAfter: number;
  itemsCount: number;
  nextUnwrittenSlotIndex?: number;
  nextUnwrittenCode?: string;
  nextUnwrittenLabel?: string;
  totalWritten: number;
  totalRequired: number;
  synced: boolean;
}

export default function NfcWriteView({
  bookings,
  wristbands = [],
  effectiveRole,
  initialBookingId,
  initialSlotIndex,
  initialPhysicalBandId,
  isOnline = true,
  standalone = false,
  soundEnabled = true,
  focusedBookingOnly = false,
  onClose,
  onWriteRecorded,
  onNavigateToRead,
}: NfcWriteViewProps) {
  const capabilities = useMemo(() => detectDeviceNfcCapabilities(), []);
  const { products: catalogProducts, loading: catalogLoading } = useLiveNfcCatalog();
  const { bands: bandInventory } = useRegisteredBandInventory();
  const canAutoRegisterStock = useMemo(
    () => (effectiveRole ? canRegisterPhysicalBand(effectiveRole) : true),
    [effectiveRole]
  );

  // Step 1: Physical Band ID (Auto-Select Next Ready Band / Scan / Pick Stock / Type)
  const [bandIdInput, setBandIdInput] = useState(
    initialPhysicalBandId ? initialPhysicalBandId.toUpperCase() : ''
  );
  const [autoSelectNextBand, setAutoSelectNextBand] = useState(true);
  const [isAutoSelectedBand, setIsAutoSelectedBand] = useState(false);
  const [recentlyWrittenUids, setRecentlyWrittenUids] = useState<string[]>([]);
  const [saveNewToStock, setSaveNewToStock] = useState(canAutoRegisterStock);
  const [isScanningBandUid, setIsScanningBandUid] = useState(false);

  // Booking List filters & sorting (Sort by Day & NFC Status)
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending_nfc' | 'partial_nfc' | 'complete_nfc'>('all');
  const [dayFilter, setDayFilter] = useState<string>('all');
  const [sortMode, setSortMode] = useState<'day_desc' | 'day_asc' | 'nfc_pending_first'>('nfc_pending_first');
  const [selectedBookingId, setSelectedBookingId] = useState<string>(initialBookingId || '');
  const [activeSlotIndex, setActiveSlotIndex] = useState<number>(initialSlotIndex || 1);
  const [lockerInput, setLockerInput] = useState('');

  // Mass Write Queue Selection & Sequential Batch Runner
  const [checkedBookingIds, setCheckedBookingIds] = useState<string[]>([]);
  const [massWriteQueue, setMassWriteQueue] = useState<string[]>([]);
  const [massWriteIndex, setMassWriteIndex] = useState<number>(0);

  // Cashless Coins & Optional Extras for Selected Person (collapsed by default for simplicity)
  const [productSearch, setProductSearch] = useState('');
  const [selectedCatalogId, setSelectedCatalogId] = useState('');
  const [addProductQty, setAddProductQty] = useState(1);
  const [pointsToAdd, setPointsToAdd] = useState<number>(0);
  const [coinPaymentMethod, setCoinPaymentMethod] = useState<'Cash' | 'QRIS' | 'Card' | 'Prepaid'>('Cash');
  const [showOptionalExtras, setShowOptionalExtras] = useState(false);
  const [showCoinsAndExtras, setShowCoinsAndExtras] = useState(false);
  const [isSavingItem, setIsSavingItem] = useState(false);

  // Hardware Write & Success State
  const [autoWriteOnScan, setAutoWriteOnScan] = useState(true);
  const [isWriting, setIsWriting] = useState(false);
  const [showQrModal, setShowQrModal] = useState(false);
  const [writtenSuccess, setWrittenSuccess] = useState<WrittenSuccessSummary | null>(null);
  const [receiptCopied, setReceiptCopied] = useState(false);
  const writeAbortRef = useRef<AbortController | null>(null);
  const writingLockRef = useRef(false);
  const bandInputRef = useRef<HTMLInputElement>(null);
  const pendingInitialBandRef = useRef<string | undefined>(initialPhysicalBandId);

  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error' | 'warning' | 'info';
    title: string;
    message: string;
    allowUidBind?: boolean;
  } | null>(null);

  useEffect(() => {
    setSelectedBookingId(initialBookingId || '');
  }, [initialBookingId]);

  useEffect(() => {
    if (initialSlotIndex && initialSlotIndex > 0) setActiveSlotIndex(initialSlotIndex);
  }, [initialSlotIndex]);

  useEffect(() => {
    if (initialPhysicalBandId) {
      pendingInitialBandRef.current = initialPhysicalBandId.toUpperCase();
      setBandIdInput(initialPhysicalBandId.toUpperCase());
    }
  }, [initialPhysicalBandId]);

  useEffect(() => {
    return () => {
      writeAbortRef.current?.abort();
    };
  }, []);

  // Registered Band Stock sorted Available (ascending band number) -> Needs Clear -> In Use
  const stockOptions = useMemo(() => {
    const activeDocs = wristbands.filter((w) => w.status !== 'returned' && w.status !== 'lost');
    return bandInventory
      .filter((b) => !b.retired && b.condition !== 'damaged' && b.condition !== 'lost')
      .map((band) => {
        const activeOn = activeDocs.find((w) => {
          if (band.bandNumber && w.bandNumber && band.bandNumber !== w.bandNumber) return false;
          return (
            physicalIdsMatch(w.uid, band.bandId) ||
            (w.chipUid ? physicalIdsMatch(w.chipUid, band.chipUid) : false)
          );
        });
        const wasRecentlyWritten = recentlyWrittenUids.some(
          (u) =>
            physicalIdsMatch(u, band.bandId) ||
            (band.chipUid ? physicalIdsMatch(u, band.chipUid) : false)
        );
        const needsClear = band.condition === 'pending_sanitation';
        return { band, activeOn, needsClear, wasRecentlyWritten };
      })
      .sort((a, b) => {
        const aBusy = Number(Boolean(a.activeOn || a.needsClear || a.wasRecentlyWritten));
        const bBusy = Number(Boolean(b.activeOn || b.needsClear || b.wasRecentlyWritten));
        if (aBusy !== bBusy) return aBusy - bBusy;
        const aNum = a.band.bandNumber || a.band.bandId;
        const bNum = b.band.bandNumber || b.band.bandId;
        return aNum.localeCompare(bNum, undefined, { numeric: true, sensitivity: 'base' });
      });
  }, [bandInventory, wristbands, recentlyWrittenUids]);

  const readyStockBands = useMemo(
    () => stockOptions.filter((o) => !o.activeOn && !o.needsClear && !o.wasRecentlyWritten),
    [stockOptions]
  );

  const needsClearStockBands = useMemo(
    () => stockOptions.filter((o) => !o.activeOn && o.needsClear && !o.wasRecentlyWritten),
    [stockOptions]
  );

  const [isClearingPendingBands, setIsClearingPendingBands] = useState(false);

  const handleClearAllNeedsClearBands = async () => {
    if (needsClearStockBands.length === 0 || isClearingPendingBands) return;
    setIsClearingPendingBands(true);
    try {
      const staffName =
        auth.currentUser?.displayName || auth.currentUser?.email || 'Ticketing Desk';
      const cleared = await clearPendingSanitationBands(staffName);
      playNfcBeep('ok', soundEnabled);
      setFeedback({
        type: 'success',
        title: `Cleared ${cleared} Band${cleared === 1 ? '' : 's'} to Ready`,
        message: 'Ready to tap or select from Band Stock.',
      });
    } catch (err: any) {
      playNfcBeep('err', soundEnabled);
      setFeedback({
        type: 'error',
        title: 'Clear Failed',
        message: err?.message || 'Unable to clear pending bands.',
      });
    } finally {
      setIsClearingPendingBands(false);
    }
  };

  const getNextReadyBandId = (excludeIds: string[] = []): string => {
    const candidate = readyStockBands.find(
      (o) =>
        !excludeIds.some(
          (ex) =>
            physicalIdsMatch(ex, o.band.bandId) ||
            (o.band.chipUid ? physicalIdsMatch(ex, o.band.chipUid) : false)
        )
    );
    return candidate ? candidate.band.bandId : '';
  };

  const activeBookingsWithSummary = useMemo(() => {
    return bookings
      .filter((b) => b.status !== 'cancelled')
      .map((booking) => ({
        booking,
        summary: getBookingNfcSummary(booking, wristbands),
        eligibility: getBandWriteEligibility(booking.date),
      }));
  }, [bookings, wristbands]);

  const statusCounts = useMemo(() => {
    let notWritten = 0;
    let partial = 0;
    let written = 0;
    for (const item of activeBookingsWithSummary) {
      if (item.summary.written >= item.summary.required) written += 1;
      else if (item.summary.written > 0) {
        partial += 1;
        notWritten += 1;
      } else {
        notWritten += 1;
      }
    }
    return {
      all: activeBookingsWithSummary.length,
      notWritten,
      partial,
      written,
    };
  }, [activeBookingsWithSummary]);

  const dayBandStats = useMemo(() => {
    const todayYmd = getBaliTodayYmd();
    const tomorrowYmd = addYmdDays(todayYmd, 1);

    const summarize = (ymd: string) => {
      let bookingsCount = 0;
      let totalBands = 0;
      let writtenBands = 0;
      let unwrittenBands = 0;
      for (const { booking, summary } of activeBookingsWithSummary) {
        if ((booking.date || '').slice(0, 10) !== ymd) continue;
        bookingsCount += 1;
        const req = Math.max(0, summary.required || 0);
        const wr = Math.min(req, Math.max(0, summary.written || 0));
        totalBands += req;
        writtenBands += wr;
        unwrittenBands += Math.max(0, req - wr);
      }
      return {
        ymd,
        bookingsCount,
        totalBands,
        writtenBands,
        unwrittenBands,
        pct: totalBands > 0 ? Math.round((writtenBands / totalBands) * 100) : 0,
      };
    };

    const formatShortDate = (ymd: string) => {
      const [y, m, d] = ymd.split('-').map(Number);
      if (!y || !m || !d) return ymd;
      return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-GB', {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        timeZone: 'UTC',
      });
    };

    return {
      today: { ...summarize(todayYmd), dateLabel: formatShortDate(todayYmd) },
      tomorrow: { ...summarize(tomorrowYmd), dateLabel: formatShortDate(tomorrowYmd) },
    };
  }, [activeBookingsWithSummary]);

  const availableDays = useMemo(() => {
    const days = Array.from(
      new Set(
        activeBookingsWithSummary
          .map((item) => item.booking.date)
          .filter((d): d is string => Boolean(d && /^\d{4}-\d{2}-\d{2}/.test(d)))
          .map((d) => d.slice(0, 10))
      )
    );
    return days.sort((a, b) => b.localeCompare(a));
  }, [activeBookingsWithSummary]);

  const matchingBookings = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = activeBookingsWithSummary
      .filter(({ summary }) => {
        if (statusFilter === 'pending_nfc') return summary.written === 0;
        if (statusFilter === 'partial_nfc') return summary.written > 0 && summary.written < summary.required;
        if (statusFilter === 'complete_nfc') return summary.written >= summary.required;
        return true;
      })
      .filter(({ booking }) => {
        if (dayFilter === 'all') return true;
        return (booking.date || '').slice(0, 10) === dayFilter;
      })
      .filter(({ booking }) => {
        if (!q) return true;
        return (
          booking.id.toLowerCase().includes(q) ||
          (booking.agentBookingId || '').toLowerCase().includes(q) ||
          (booking.agentName || '').toLowerCase().includes(q) ||
          (booking.bookingSource || '').toLowerCase().includes(q) ||
          (booking.customerData?.fullName || '').toLowerCase().includes(q) ||
          (booking.customerData?.phone || '').toLowerCase().includes(q) ||
          (booking.tourTitle || '').toLowerCase().includes(q) ||
          (booking.gtCode || '').toLowerCase().includes(q)
        );
      });

    return [...list].sort((a, b) => {
      const dateA = (a.booking.date || '').slice(0, 10);
      const dateB = (b.booking.date || '').slice(0, 10);
      const aDone = a.summary.written >= a.summary.required ? 1 : 0;
      const bDone = b.summary.written >= b.summary.required ? 1 : 0;

      if (sortMode === 'nfc_pending_first') {
        // Priority: Today (0) -> Tomorrow (1) -> Past (2) -> Future Locked (3)
        if (a.eligibility.priority !== b.eligibility.priority) {
          return a.eligibility.priority - b.eligibility.priority;
        }
        // Within each priority window, show unwritten bookings first
        if (aDone !== bDone) return aDone - bDone;
        // For future/past, show closest date first (ascending for upcoming, descending for past)
        if (a.eligibility.status === 'future_locked') {
          return dateA.localeCompare(dateB);
        }
        return dateB.localeCompare(dateA);
      }
      if (sortMode === 'day_asc') {
        const cmp = dateA.localeCompare(dateB);
        return cmp !== 0 ? cmp : aDone - bDone;
      }
      // day_desc
      const cmp = dateB.localeCompare(dateA);
      return cmp !== 0 ? cmp : aDone - bDone;
    });
  }, [activeBookingsWithSummary, searchQuery, statusFilter, dayFilter, sortMode]);

  const unwrittenMatchingIds = useMemo(
    () =>
      matchingBookings
        .filter(({ summary, eligibility }) => summary.written < summary.required && eligibility.allowed)
        .map(({ booking }) => booking.id),
    [matchingBookings]
  );

  const selectedUnwrittenIds = useMemo(
    () => checkedBookingIds.filter((id) => unwrittenMatchingIds.includes(id)),
    [checkedBookingIds, unwrittenMatchingIds]
  );

  const openBookingWriter = (bookingId: string) => {
    setMassWriteQueue([]);
    setMassWriteIndex(0);
    setSelectedBookingId(bookingId);
    setWrittenSuccess(null);
    setFeedback(null);
    if (autoSelectNextBand && !pendingInitialBandRef.current) {
      const nextId = getNextReadyBandId();
      setBandIdInput(nextId);
      setIsAutoSelectedBand(Boolean(nextId));
    }
  };

  const startMassWrite = (bookingIds: string[]) => {
    const queue = bookingIds.filter((id) => {
      const entry = activeBookingsWithSummary.find((x) => x.booking.id === id);
      return entry && entry.summary.written < entry.summary.required && entry.eligibility.allowed;
    });
    if (queue.length === 0) {
      setFeedback({
        type: 'info',
        title: 'Nothing to Mass Write',
        message: 'Only Today and Tomorrow unwritten bookings can be mass written today.',
      });
      return;
    }
    const nextId = autoSelectNextBand ? getNextReadyBandId() : '';
    setMassWriteQueue(queue);
    setMassWriteIndex(0);
    setSelectedBookingId(queue[0]);
    setWrittenSuccess(null);
    if (nextId) {
      setBandIdInput(nextId);
      setIsAutoSelectedBand(true);
    }
    setFeedback({
      type: 'info',
      title: `Mass Write Started (${queue.length} booking${queue.length === 1 ? '' : 's'})`,
      message: nextId
        ? `Auto-selected band ${nextId}. Click Write or tap NFC — the next band selects automatically.`
        : 'Tap, scan, or pick a ready band for each guest. The queue advances automatically.',
    });
  };

  const exitMassWrite = () => {
    setMassWriteQueue([]);
    setMassWriteIndex(0);
    setSelectedBookingId('');
    setWrittenSuccess(null);
    setFeedback(null);
  };

  const skipMassWriteBooking = () => {
    if (massWriteQueue.length === 0) return;
    const nextIdx = massWriteIndex + 1;
    if (nextIdx < massWriteQueue.length) {
      const nextId = autoSelectNextBand ? getNextReadyBandId() : '';
      setMassWriteIndex(nextIdx);
      setSelectedBookingId(massWriteQueue[nextIdx]);
      setWrittenSuccess(null);
      setBandIdInput(nextId);
      setIsAutoSelectedBand(Boolean(nextId));
      setFeedback({
        type: 'info',
        title: `Moved to Booking ${nextIdx + 1} of ${massWriteQueue.length}`,
        message: nextId
          ? `Ready with auto-selected band ${nextId}.`
          : 'Ready to write next booking wristbands.',
      });
    } else {
      exitMassWrite();
    }
  };

  const fillNextReadyStockBand = () => {
    if (readyStockBands.length === 0) {
      setFeedback({
        type: 'warning',
        title: 'No Ready Stock Bands Available',
        message: 'Register new bands in Band Stock or scan a physical wristband directly.',
      });
      return;
    }
    const currentNorm = bandIdInput.trim().toUpperCase();
    const currentIdx = readyStockBands.findIndex((o) =>
      physicalIdsMatch(o.band.bandId, currentNorm)
    );
    const nextOption =
      currentIdx >= 0
        ? readyStockBands[(currentIdx + 1) % readyStockBands.length]
        : readyStockBands[0];
    setBandIdInput(nextOption.band.bandId);
    setIsAutoSelectedBand(true);
    bandInputRef.current?.focus();
  };

  const selectedBooking = useMemo(
    () => bookings.find((b) => b.id === selectedBookingId) || null,
    [bookings, selectedBookingId]
  );

  const nfcSummary = useMemo(
    () => (selectedBooking ? getBookingNfcSummary(selectedBooking, wristbands) : null),
    [selectedBooking, wristbands]
  );

  const nextUnwrittenBookingEntry = useMemo(
    () =>
      matchingBookings.find(
        ({ booking, summary }) =>
          booking.id !== selectedBookingId && summary.written < summary.required
      ) || null,
    [matchingBookings, selectedBookingId]
  );

  useEffect(() => {
    if (!selectedBooking) return;
    const sum = getBookingNfcSummary(selectedBooking, wristbands);
    if (!initialSlotIndex) {
      const firstUnwritten = sum.slots.find((s) => !s.written);
      setActiveSlotIndex(firstUnwritten ? firstUnwritten.slotIndex : 1);
    }
    setLockerInput(
      selectedBooking.lockerNumber ||
        `L-${101 + (Math.abs(selectedBooking.id.charCodeAt(0) * 7 + selectedBooking.id.length * 13) % 88)}`
    );
    if (pendingInitialBandRef.current) {
      setBandIdInput(pendingInitialBandRef.current);
      setIsAutoSelectedBand(false);
      pendingInitialBandRef.current = undefined;
    } else if (autoSelectNextBand) {
      const nextId = getNextReadyBandId();
      if (nextId) {
        setBandIdInput(nextId);
        setIsAutoSelectedBand(true);
      }
    }
    setPointsToAdd(0);
    setWrittenSuccess(null);
  }, [selectedBooking?.id]);

  useEffect(() => {
    if (!nfcSummary) return;
    if (activeSlotIndex > nfcSummary.required) {
      setActiveSlotIndex(1);
    }
  }, [nfcSummary?.required, activeSlotIndex]);

  const currentSlot = useMemo(() => {
    if (!nfcSummary) return null;
    return nfcSummary.slots.find((s) => s.slotIndex === activeSlotIndex) || nfcSummary.slots[0];
  }, [nfcSummary, activeSlotIndex]);

  const activeBandDoc = useMemo(() => {
    if (!selectedBooking || !currentSlot) return null;
    return (
      wristbands.find((w) => w.id === currentSlot.bandDocId) ||
      wristbands.find((w) => w.bandBookingId === currentSlot.bandBookingId) ||
      wristbands.find(
        (w) =>
          w.id === `rfid_${selectedBooking.id}_g${currentSlot.slotIndex}` &&
          w.status !== 'returned'
      ) ||
      wristbands.find(
        (w) =>
          w.bookingId === selectedBooking.id &&
          w.slotIndex === currentSlot.slotIndex &&
          w.status !== 'returned'
      ) ||
      (currentSlot.slotIndex === 1
        ? wristbands.find(
            (w) => w.id === `rfid_${selectedBooking.id}` && !w.slotIndex && w.status !== 'returned'
          )
        : undefined) ||
      null
    );
  }, [wristbands, selectedBooking, currentSlot]);

  useEffect(() => {
    if (activeBandDoc?.lockerNumber) {
      setLockerInput(activeBandDoc.lockerNumber);
    }
  }, [activeBandDoc?.id, activeBandDoc?.lockerNumber]);

  const isCurrentSlotActiveBand = Boolean(
    activeBandDoc && activeBandDoc.status !== 'returned' && activeBandDoc.status !== 'lost'
  );

  const liveBandResolution = useMemo(() => {
    const raw = bandIdInput.trim();
    if (!raw) return null;
    const stockMatch = resolveBandFromInventory(raw, bandInventory);
    const canonical = stockMatch?.bandId || parsePhysicalBandId(raw).canonical || raw.toUpperCase();
    const parsed = parsePhysicalBandId(canonical);
    const activeConflict = wristbands.find((w) => {
      if (w.status === 'returned' || w.status === 'lost') return false;
      if (parsed.bandNumber && w.bandNumber && parsed.bandNumber !== w.bandNumber) return false;
      return (
        physicalIdsMatch(w.uid, canonical) ||
        (w.chipUid ? physicalIdsMatch(w.chipUid, parsed.chipUid) : false)
      );
    });
    const needsClear = Boolean(stockMatch && stockMatch.condition === 'pending_sanitation');
    return { parsed, stockMatch, canonical, activeConflict, needsClear };
  }, [bandIdInput, bandInventory, wristbands]);

  // Keep Band ID auto-populated with the next ready stock band when Auto-Next is ON
  useEffect(() => {
    if (!selectedBooking || !autoSelectNextBand || isCurrentSlotActiveBand) return;
    if (pendingInitialBandRef.current) return;
    const currentTrimmed = bandIdInput.trim();
    const isBusy =
      Boolean(liveBandResolution?.activeConflict || liveBandResolution?.needsClear) ||
      (Boolean(currentTrimmed) &&
        recentlyWrittenUids.some((u) => physicalIdsMatch(u, currentTrimmed)));
    if (!currentTrimmed || (isAutoSelectedBand && isBusy)) {
      const nextId = getNextReadyBandId();
      if (nextId && nextId !== currentTrimmed) {
        setBandIdInput(nextId);
        setIsAutoSelectedBand(true);
      }
    }
  }, [
    selectedBooking?.id,
    activeSlotIndex,
    autoSelectNextBand,
    isCurrentSlotActiveBand,
    readyStockBands,
    bandIdInput,
    isAutoSelectedBand,
    liveBandResolution?.activeConflict,
    liveBandResolution?.needsClear,
    recentlyWrittenUids,
  ]);

  const currentBandPoints = activeBandDoc
    ? Number(activeBandDoc.pointsBalance ?? 0)
    : Number(currentSlot?.pointsBalance ?? 0);

  const currentBandEntitlements = useMemo<RfidEntitlementItem[]>(() => {
    if (activeBandDoc && Array.isArray(activeBandDoc.entitlements)) {
      return activeBandDoc.entitlements as RfidEntitlementItem[];
    }
    if (!selectedBooking) return [];
    return buildEntitlementsFromBooking(selectedBooking, undefined, {
      perBand: true,
      slotIndex: currentSlot?.slotIndex || 1,
      totalSlots: nfcSummary?.required || 1,
      catalogProducts,
    });
  }, [
    activeBandDoc,
    selectedBooking,
    currentSlot?.slotIndex,
    nfcSummary?.required,
    catalogProducts,
  ]);

  const currentBandExtras = useMemo(() => {
    if (activeBandDoc && Array.isArray(activeBandDoc.bookedItems)) {
      return activeBandDoc.bookedItems.filter((it) => it.id?.startsWith('nfc-add-'));
    }
    return [];
  }, [activeBandDoc]);

  const targetWriteUrl = useMemo(() => {
    if (!selectedBooking) return '';
    const origin =
      typeof window !== 'undefined' ? window.location.origin : 'https://casplabaligroup.com';
    const slotNum = currentSlot?.slotIndex || 1;
    const suffix = currentSlot?.suffix || 'A1';
    return `${origin}/nfc?b=${encodeURIComponent(selectedBooking.id)}&s=${encodeURIComponent(suffix)}&g=${slotNum}`;
  }, [selectedBooking, currentSlot?.slotIndex, currentSlot?.suffix]);

  const outboundRecords: NfcOutboundRecord[] = useMemo(() => {
    if (!targetWriteUrl) return [];
    return [
      {
        recordType: 'url',
        data: targetWriteUrl,
        previewLabel: `${currentSlot?.bandCode || `#${currentSlot?.slotIndex || 1}`} (${currentSlot?.label || 'Guest'})`,
      },
    ];
  }, [targetWriteUrl, currentSlot?.bandCode, currentSlot?.slotIndex, currentSlot?.label]);

  const payloadBytes = useMemo(() => estimateNdefBytes(outboundRecords), [outboundRecords]);

  const filteredCatalogProducts = useMemo(() => {
    const q = productSearch.trim().toLowerCase();
    return catalogProducts.filter(
      (p) => !q || p.name.toLowerCase().includes(q) || p.category.toLowerCase().includes(q)
    );
  }, [catalogProducts, productSearch]);

  useEffect(() => {
    if (
      filteredCatalogProducts.length > 0 &&
      (!selectedCatalogId || !filteredCatalogProducts.some((p) => p.id === selectedCatalogId))
    ) {
      setSelectedCatalogId(filteredCatalogProducts[0].id);
    }
  }, [filteredCatalogProducts, selectedCatalogId]);

  const resolveBandIdForWrite = (hardwareRaw?: string): string => {
    const manualRaw = bandIdInput.trim();
    if (hardwareRaw) {
      const hwParsed = parsePhysicalBandId(hardwareRaw);
      if (manualRaw && physicalIdsMatch(hardwareRaw, manualRaw)) {
        return parsePhysicalBandId(manualRaw).canonical || manualRaw.toUpperCase();
      }
      const hwFromStock = resolveBandFromInventory(hardwareRaw, bandInventory);
      if (hwFromStock) return hwFromStock.bandId;
      return hwParsed.canonical || hardwareRaw.toUpperCase();
    }
    if (manualRaw) {
      const manualFromStock = resolveBandFromInventory(manualRaw, bandInventory);
      if (manualFromStock) return manualFromStock.bandId;
      return parsePhysicalBandId(manualRaw).canonical || manualRaw.toUpperCase();
    }
    return '';
  };

  // Step 1 Action: Scan Physical Band UID directly into Band ID field
  const handleScanBandIdOnly = async () => {
    if (!capabilities.supportsWebNfc) {
      setFeedback({
        type: 'info',
        title: 'Scan via USB Reader or Pick from Band Stock',
        message: 'Tap the wristband on your USB NFC reader or choose its ID (e.g. 040A909A/1001) below.',
      });
      bandInputRef.current?.focus();
      return;
    }

    writeAbortRef.current?.abort();
    setIsScanningBandUid(true);
    setFeedback({
      type: 'info',
      title: 'Hold Wristband to Phone',
      message: 'Reading physical Band ID...',
    });

    try {
      const controller = new AbortController();
      writeAbortRef.current = controller;
      const NDEFReaderClass = (window as any).NDEFReader;
      const ndef = new NDEFReaderClass();

      const serial = await new Promise<string>((resolve, reject) => {
        const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
        controller.signal.addEventListener('abort', onAbort, { once: true });
        ndef.onreading = (ev: any) => {
          controller.signal.removeEventListener('abort', onAbort);
          const s = (ev?.serialNumber || '').toUpperCase();
          if (s) resolve(s);
          else reject(new Error('No chip serial returned from wristband.'));
        };
        ndef.onreadingerror = () => {
          controller.signal.removeEventListener('abort', onAbort);
          reject(new Error('Could not read wristband UID. Hold steady and try again.'));
        };
        ndef.scan({ signal: controller.signal }).catch((e: any) => {
          controller.signal.removeEventListener('abort', onAbort);
          reject(e);
        });
      });

      controller.abort();
      playNfcBeep('ok', soundEnabled);
      const matched = resolveBandFromInventory(serial, bandInventory);
      const formatted = matched?.bandId || parsePhysicalBandId(serial).canonical || serial;
      setBandIdInput(formatted);
      setFeedback({
        type: 'success',
        title: `Band Scanned: ${formatted}`,
        message: matched
          ? `Matched registered stock band (${matched.usageCount || 0}× used). Select guest slot below to pair.`
          : 'Now select the person slot below to pair.',
      });
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        playNfcBeep('err', soundEnabled);
        setFeedback({
          type: 'error',
          title: 'Band Scan Failed',
          message: err?.message || 'Select the Band ID from the list or type it manually.',
        });
      }
    } finally {
      writeAbortRef.current = null;
      setIsScanningBandUid(false);
    }
  };

  // Step 3 Action: Add Extra Item from Firestore Inventory to THIS Person Slot
  const handleAddProductToBand = async () => {
    if (!selectedBooking || !currentSlot) return;
    const product: NfcCatalogProduct | undefined = catalogProducts.find(
      (p) => p.id === selectedCatalogId
    );
    if (!product) {
      setFeedback({
        type: 'warning',
        title: 'Select an Inventory Item',
        message: 'Choose an item from the live inventory list first.',
      });
      return;
    }

    setIsSavingItem(true);
    try {
      const qty = Math.max(1, addProductQty);
      const lineTotal = product.priceIdr * qty;
      const nowIso = new Date().toISOString();
      const staffName = auth.currentUser?.displayName || auth.currentUser?.email || 'NFC Desk';

      const categoryMap: Record<NfcCatalogProduct['category'], BookedLineItem['category']> = {
        Activity: 'activity',
        Meal: 'meal',
        Rental: 'rental',
        Merchandise: 'merchandise',
        Tour: 'tour',
        'Add-On': 'activity',
      };
      const entCategoryMap: Record<NfcCatalogProduct['category'], RfidEntitlementItem['category']> = {
        Activity: 'Activity',
        Meal: 'Meal',
        Rental: 'Add-On',
        Merchandise: 'Extra',
        Tour: 'Activity',
        'Add-On': 'Add-On',
      };

      const bandDocId = currentSlot.bandDocId || getBandDocId(selectedBooking.id, currentSlot.suffix);
      const bandUid =
        resolveBandIdForWrite() ||
        currentSlot.uid ||
        activeBandDoc?.uid ||
        `NFC-${selectedBooking.id.slice(-6).toUpperCase()}-${currentSlot.suffix}`;

      const newBookedItem: BookedLineItem = {
        id: `nfc-add-${Date.now()}`,
        itemId: product.itemId || product.id,
        category: categoryMap[product.category] || 'activity',
        title: product.name,
        quantity: qty,
        unitPrice: product.priceIdr,
        subtotal: lineTotal,
        date: selectedBooking.date,
      };

      const addedCheckpoints =
        Array.isArray(product.redeemableItems) && product.redeemableItems.length > 0
          ? product.redeemableItems
              .filter((cp) => cp && cp.label && cp.redeemable !== false)
              .sort((a, b) => Number(a.order || 0) - Number(b.order || 0))
          : [];

      const newEntitlementsToAppend: RfidEntitlementItem[] =
        addedCheckpoints.length > 0
          ? addedCheckpoints.map((cp, cpIdx) => ({
              id: `band-extra-${Date.now()}-${cpIdx}`,
              name: qty > 1 ? `${cp.label} (×${qty})` : cp.label,
              category:
                cp.category === 'Meal'
                  ? 'Meal'
                  : cp.category === 'Gate' || cp.category === 'Transport'
                  ? 'Transport'
                  : cp.category === 'Activity'
                  ? 'Activity'
                  : 'Add-On',
              checkpointCategory: cp.category || product.category,
              sequence: currentBandEntitlements.length + cpIdx + 1,
              quantity: qty,
              active: true,
              status: 'active',
            }))
          : [
              {
                id: `band-extra-${Date.now()}`,
                name: qty > 1 ? `${product.name} (×${qty})` : product.name,
                category: entCategoryMap[product.category] || 'Extra',
                checkpointCategory: product.category,
                sequence: currentBandEntitlements.length + 1,
                quantity: qty,
                active: true,
                status: 'active',
              },
            ];

      const prevBandItems: BookedLineItem[] = Array.isArray(activeBandDoc?.bookedItems)
        ? [...activeBandDoc.bookedItems]
        : [];
      const nextBandItems = [...prevBandItems, newBookedItem];
      const nextEntitlements = [...currentBandEntitlements, ...newEntitlementsToAppend];

      const historyEntry: BandActionHistoryEntry = {
        id: `bh_${Date.now()}`,
        timestamp: nowIso,
        bandDocId,
        bandBookingId: currentSlot.bandBookingId,
        bandSuffix: currentSlot.suffix,
        uid: bandUid,
        bookingId: selectedBooking.id,
        slotIndex: currentSlot.slotIndex,
        slotLabel: currentSlot.label,
        actionType: 'PRODUCT_ADDED',
        title: `Added Extra: ${product.name} ×${qty}`,
        pointsDelta: 0,
        balanceAfter: currentBandPoints,
        staffName,
      };

      const prevHistory = Array.isArray(activeBandDoc?.bandHistory)
        ? activeBandDoc.bandHistory
        : [];

      if (!activeBandDoc) {
        await issueRfidAndSyncBookingToLedger(selectedBooking, {
          slotIndex: currentSlot.slotIndex,
          slotLabel: currentSlot.label,
          guestType: currentSlot.guestType,
          bandSuffix: currentSlot.suffix,
          bandBookingId: currentSlot.bandBookingId,
          totalSlots: nfcSummary?.required || 1,
          lockerNumber: lockerInput.trim() || undefined,
          rfidWriteMethod: 'manual',
          bandEntitlements: nextEntitlements,
          bandHistoryEntry: historyEntry,
        });
      }

      await setDoc(
        doc(db, 'rfid_wristbands', bandDocId),
        {
          uid: bandUid,
          bookingId: selectedBooking.id,
          bandBookingId: currentSlot.bandBookingId,
          bandSuffix: currentSlot.suffix,
          bandCode: currentSlot.bandCode,
          slotIndex: currentSlot.slotIndex,
          totalSlots: nfcSummary?.required || 1,
          guestType: currentSlot.guestType,
          slotLabel: currentSlot.label,
          status:
            activeBandDoc?.status && activeBandDoc.status !== 'returned'
              ? activeBandDoc.status
              : 'active',
          guestName: selectedBooking.customerData.fullName,
          guestPhone: selectedBooking.customerData.phone || '',
          ...(selectedBooking.agentId ? { agentId: selectedBooking.agentId } : {}),
          ...(selectedBooking.agentName ? { agentName: selectedBooking.agentName } : {}),
          tourTitle:
            activeBandDoc?.tourTitle ||
            currentSlot.assignedItemTitle ||
            selectedBooking.tourTitle ||
            'Bundled Booking',
          packageName:
            activeBandDoc?.packageName || selectedBooking.packageName || 'Standard',
          bookingDate: selectedBooking.date || nowIso.split('T')[0],
          lockerNumber: lockerInput.trim() || activeBandDoc?.lockerNumber || 'L-101',
          bookedItems: nextBandItems,
          entitlements: nextEntitlements,
          bandHistory: [historyEntry, ...prevHistory].slice(0, 60),
          lastActionAt: nowIso,
          lastActionSummary: historyEntry.title,
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );

      await addDoc(collection(db, 'rfid_logs'), {
        bandDocId,
        bandBookingId: currentSlot.bandBookingId,
        bandSuffix: currentSlot.suffix,
        bandCode: currentSlot.bandCode,
        uid: bandUid,
        customerId: resolveCustomerIdFromBooking(selectedBooking),
        bookingId: selectedBooking.id,
        slotIndex: currentSlot.slotIndex,
        slotLabel: currentSlot.label,
        guestName: selectedBooking.customerData.fullName,
        checkpoint: 'Band Writer Desk',
        actionType: 'PRODUCT_ADDED',
        entitlementName: `${product.name} ×${qty} (${currentSlot.bandCode})`,
        amountDelta: 0,
        balanceAfter: currentBandPoints,
        result: 'SUCCESS',
        timestamp: nowIso,
        dateKey: getNfcDateKey(nowIso),
        monthKey: getNfcMonthKey(nowIso),
        scannedBy: staffName,
      });

      logSystemEvent({
        category: 'nfc',
        action: 'NFC Extra Added',
        summary: `Added ${product.name} ×${qty} onto ${currentSlot.bandCode} (${selectedBooking.customerData.fullName})`,
        targetCollection: 'rfid_wristbands',
        targetId: bandDocId,
        actorName: staffName,
      });

      try {
        const bRef = doc(db, 'bookings', selectedBooking.id);
        const bSnap = await getDoc(bRef);
        if (bSnap.exists()) {
          const existingBookingItems = Array.isArray(bSnap.data()?.bookedItems)
            ? [...bSnap.data().bookedItems]
            : [];
          await updateDoc(bRef, {
            bookedItems: [
              ...existingBookingItems,
              { ...newBookedItem, subtitle: `${currentSlot.bandCode} (${currentSlot.label})` },
            ],
            totalAmount:
              Number(bSnap.data()?.totalAmount || selectedBooking.totalAmount || 0) + lineTotal,
            updatedAt: serverTimestamp(),
          });
        }
      } catch {
        // virtual/POS record safely handled on band doc
      }

      playNfcBeep('ok', soundEnabled);
      setAddProductQty(1);
      setFeedback({
        type: 'success',
        title: `Added Extra to ${currentSlot.bandCode}: ${product.name} ×${qty}`,
        message: `Assigned strictly to ${currentSlot.label}.`,
      });
    } catch (err: any) {
      playNfcBeep('err', soundEnabled);
      setFeedback({
        type: 'error',
        title: 'Could Not Add Item',
        message: err?.message || 'Unable to save extra item.',
      });
    } finally {
      setIsSavingItem(false);
    }
  };

  // Add extra points directly onto an already-active band WITHOUT rewriting its physical UID
  const handleAddPointsToActiveBand = async () => {
    if (!selectedBooking || !currentSlot || !activeBandDoc) return;
    const addVal = Math.max(0, Math.round(pointsToAdd));
    if (addVal <= 0) {
      setFeedback({
        type: 'warning',
        title: 'Select Points to Add',
        message: 'Choose a coin pack or enter custom points on the left first.',
      });
      return;
    }

    setIsWriting(true);
    try {
      const nowIso = new Date().toISOString();
      const staffEmail = auth.currentUser?.email || auth.currentUser?.displayName || 'Desk';
      const nextBalance = currentBandPoints + addVal;
      const prevHistory = Array.isArray(activeBandDoc.bandHistory)
        ? activeBandDoc.bandHistory
        : [];
      const historyEntry: BandActionHistoryEntry = {
        id: `bh_${Date.now()}`,
        timestamp: nowIso,
        bandDocId: activeBandDoc.id,
        bandBookingId: currentSlot.bandBookingId,
        bandSuffix: currentSlot.suffix,
        uid: activeBandDoc.uid,
        bookingId: selectedBooking.id,
        slotIndex: currentSlot.slotIndex,
        slotLabel: currentSlot.label,
        actionType: 'POINTS_TOPUP',
        title: `Added +${addVal.toLocaleString()} Coins (${coinPaymentMethod})`,
        pointsDelta: addVal,
        balanceAfter: nextBalance,
        staffName: staffEmail,
      };

      await setDoc(
        doc(db, 'rfid_wristbands', activeBandDoc.id),
        {
          pointsBalance: nextBalance,
          balance: nextBalance * 1000,
          bandHistory: [historyEntry, ...prevHistory].slice(0, 60),
          lastActionAt: nowIso,
          lastActionSummary: historyEntry.title,
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );

      await addDoc(collection(db, 'rfid_logs'), {
        bandDocId: activeBandDoc.id,
        bandBookingId: currentSlot.bandBookingId,
        bandSuffix: currentSlot.suffix,
        bandCode: currentSlot.bandCode,
        uid: activeBandDoc.uid,
        customerId: resolveCustomerIdFromBooking(selectedBooking),
        bookingId: selectedBooking.id,
        slotIndex: currentSlot.slotIndex,
        slotLabel: currentSlot.label,
        guestName: selectedBooking.customerData.fullName,
        checkpoint: 'Booking & Pair Desk',
        actionType: 'POINTS_TOPUP',
        entitlementName: `+${addVal.toLocaleString()} Coins (${coinPaymentMethod})`,
        amountDelta: addVal,
        balanceAfter: nextBalance,
        result: 'SUCCESS',
        timestamp: nowIso,
        dateKey: getNfcDateKey(nowIso),
        monthKey: getNfcMonthKey(nowIso),
        scannedBy: staffEmail,
      });

      const writeLedgerAccountMap: Record<typeof coinPaymentMethod, string> = {
        Cash: 'Cash on Hand / Counter Desk',
        QRIS: 'QRIS Digital Wallet',
        Card: 'EDC Card Terminal',
        Prepaid: 'Prepaid Tour Package / Bank',
      };
      await recordNfcLedgerEvent({
        id: `nfc_topup_${activeBandDoc.id}_${Date.now()}`,
        bookingId: selectedBooking.id,
        bandCode: currentSlot.bandCode,
        guestName: selectedBooking.customerData.fullName,
        kind: 'topup',
        amountIDR: addVal * 1000,
        account: writeLedgerAccountMap[coinPaymentMethod],
        description: `Cashless Coins Added (+${addVal} coins · ${coinPaymentMethod}) on active band ${currentSlot.bandCode} (${selectedBooking.customerData.fullName})`,
      });

      playNfcBeep('ok', soundEnabled);
      setPointsToAdd(0);
      setFeedback({
        type: 'success',
        title: `Added +${addVal.toLocaleString()} Coins`,
        message: `${currentSlot.label} balance is now ${nextBalance.toLocaleString()} Coins.`,
      });
    } catch (err: any) {
      playNfcBeep('err', soundEnabled);
      setFeedback({
        type: 'error',
        title: 'Could Not Add Points',
        message: err?.message || 'Unable to update active band balance.',
      });
    } finally {
      setIsWriting(false);
    }
  };

  // Step 4 Finalize Pair/Write (including any queued pointsToAdd)
  const finalizeSlotWrite = async (
    uidToRecord: string,
    method: 'web_nfc' | 'usb_hid' | 'manual'
  ) => {
    if (!selectedBooking || !currentSlot || !nfcSummary) return;

    // HARD GUARD 1: Active slot cannot be rewritten before band is returned
    if (isCurrentSlotActiveBand) {
      playNfcBeep('err', soundEnabled);
      setFeedback({
        type: 'error',
        title: 'Active Band Cannot Be Rewritten',
        message: `Band ${activeBandDoc?.uid} is currently active and must be returned before rewriting. You can still add extra points or add-ons.`,
      });
      return;
    }

    const addVal = Math.max(0, Math.round(pointsToAdd));
    const customerId = resolveCustomerIdFromBooking(selectedBooking);
    const nowIso = new Date().toISOString();
    const staffEmail = auth.currentUser?.email || auth.currentUser?.displayName || 'NFC Desk';
    const bandDocId = currentSlot.bandDocId || getBandDocId(selectedBooking.id, currentSlot.suffix);
    const expectedBalanceAfter = currentBandPoints + addVal;

    const stockEntry = resolveBandFromInventory(uidToRecord, bandInventory);
    const canonicalUid =
      stockEntry?.bandId ||
      parsePhysicalBandId(uidToRecord).canonical ||
      uidToRecord.trim().toUpperCase();

    // HARD GUARD 2: Physical band UID currently active on ANY guest cannot be overwritten until returned
    const parsedCanonical = parsePhysicalBandId(canonicalUid);
    const activeUidConflict = wristbands.find((w) => {
      if (w.status === 'returned' || w.status === 'lost') return false;
      if (parsedCanonical.bandNumber && w.bandNumber && parsedCanonical.bandNumber !== w.bandNumber) {
        return false;
      }
      return (
        physicalIdsMatch(w.uid, canonicalUid) ||
        (w.chipUid ? physicalIdsMatch(w.chipUid, parsedCanonical.chipUid) : false)
      );
    });

    if (activeUidConflict) {
      playNfcBeep('err', soundEnabled);
      setFeedback({
        type: 'error',
        title: 'Band Already Active — Return Required',
        message: `Band ${canonicalUid} is currently in use by ${activeUidConflict.guestName || 'another guest'} and cannot be rewritten before it is returned.`,
      });
      return;
    }

    // Auto-clear returned band if it was still flagged pending_sanitation (zero friction)
    if (stockEntry && stockEntry.condition === 'pending_sanitation') {
      const nowClearIso = new Date().toISOString();
      await updateRegisteredBandItem(stockEntry.id, {
        condition: 'active',
        retired: false,
        sanitizedAt: nowClearIso,
        sanitizedBy: staffEmail,
        conditionUpdatedAt: nowClearIso,
      }).catch(() => {});
    }

    let synced = true;
    if (isOnline) {
      try {
        if (canAutoRegisterStock && saveNewToStock && !/^(NFC|USB)-/i.test(canonicalUid)) {
          await registerPhysicalBandsToInventory(
            [{ bandId: canonicalUid }],
            staffEmail
          ).catch(() => {});
        }

        const issued = await issueRfidAndSyncBookingToLedger(selectedBooking, {
          customRfidUid: canonicalUid,
          lockerNumber: lockerInput.trim() || undefined,
          rfidWriteMethod: method,
          markBandWritten: true,
          slotIndex: currentSlot.slotIndex,
          slotLabel: currentSlot.label,
          guestType: currentSlot.guestType,
          bandSuffix: currentSlot.suffix,
          bandBookingId: currentSlot.bandBookingId,
          totalSlots: nfcSummary.required,
          pointsToAdd: addVal,
          catalogProducts,
        });

        await addDoc(collection(db, 'rfid_logs'), {
          bandDocId: issued.bandDocId || bandDocId,
          bandBookingId: issued.bandBookingId || currentSlot.bandBookingId,
          bandSuffix: issued.bandSuffix || currentSlot.suffix,
          bandCode: issued.bandCode || currentSlot.bandCode,
          uid: canonicalUid,
          customerId,
          bookingId: selectedBooking.id,
          slotIndex: currentSlot.slotIndex,
          guestType: currentSlot.guestType,
          slotLabel: currentSlot.label,
          guestName: selectedBooking.customerData.fullName,
          checkpoint:
            method === 'web_nfc'
              ? 'Band Writer (Phone NFC)'
              : method === 'usb_hid'
              ? 'Band Writer (USB Reader)'
              : 'Band Writer (Manual)',
          actionType: 'WRISTBAND_ENCODED',
          entitlementName: `${issued.bandCode} · ${currentSlot.label} · ${canonicalUid}${
            addVal > 0 ? ` · +${addVal} pts` : ''
          }`,
          amountDelta: addVal,
          balanceAfter: issued.pointsBalance,
          result: 'SUCCESS',
          timestamp: nowIso,
          dateKey: getNfcDateKey(nowIso),
          monthKey: getNfcMonthKey(nowIso),
          scannedBy: staffEmail,
        });

        logSystemEvent({
          category: 'nfc',
          action: 'Wristband Encoded',
          summary: `Encoded ${issued.bandCode} (${canonicalUid}) for ${selectedBooking.customerData.fullName}${addVal > 0 ? ` with +${addVal} pts` : ''}`,
          targetCollection: 'rfid_wristbands',
          targetId: issued.bandDocId || bandDocId,
          actorName: staffEmail,
        });

        if (addVal > 0) {
          const writeLedgerAccountMap: Record<typeof coinPaymentMethod, string> = {
            Cash: 'Cash on Hand / Counter Desk',
            QRIS: 'QRIS Digital Wallet',
            Card: 'EDC Card Terminal',
            Prepaid: 'Prepaid Tour Package / Bank',
          };

          await addDoc(collection(db, 'nfc_transactions'), {
            dateTime: nowIso,
            dateKey: getNfcDateKey(nowIso),
            monthKey: getNfcMonthKey(nowIso),
            category: 'MANUAL_TOPUP',
            gtCode: selectedBooking.gtCode || '',
            phone: selectedBooking.customerData?.phone || '',
            nfcCardId: canonicalUid,
            bandDocId: issued.bandDocId || bandDocId,
            bandBookingId: issued.bandBookingId || currentSlot.bandBookingId,
            bandSuffix: issued.bandSuffix || currentSlot.suffix,
            bandCode: issued.bandCode || currentSlot.bandCode,
            bookingId: selectedBooking.id,
            slotIndex: currentSlot.slotIndex,
            slotLabel: currentSlot.label,
            guestName: selectedBooking.customerData.fullName,
            merchant: 'Band Writer Desk',
            paymentMethod: coinPaymentMethod,
            points: addVal,
            pointsAfter: issued.pointsBalance,
            gtRefNumber: issued.bandCode || currentSlot.bandCode,
            status: 'SUCCESSFUL',
            remarks: `Loaded +${addVal} coins (${coinPaymentMethod}) on ${currentSlot.bandCode} write`,
            staffName: staffEmail,
          });

          await recordNfcLedgerEvent({
            id: `topup_write_${currentSlot.bandBookingId}_${Date.now()}`,
            bookingId: selectedBooking.id,
            bandCode: currentSlot.bandCode,
            guestName: selectedBooking.customerData.fullName,
            kind: 'topup',
            amountIDR: addVal * 1000,
            account: writeLedgerAccountMap[coinPaymentMethod],
            description: `Cashless Coins Loaded (+${addVal} coins · ${coinPaymentMethod}) on ${currentSlot.bandCode} (${selectedBooking.customerData.fullName})`,
          });
        }
      } catch (err) {
        console.warn('[NfcWriteView] Cloud write queued offline:', err);
        synced = false;
      }
    } else {
      synced = false;
    }

    if (!synced) {
      appendOfflineNfcQueue({
        id: `q_${Date.now()}`,
        createdAt: nowIso,
        action: 'pair_wristband',
        bookingId: selectedBooking.id,
        uid: canonicalUid,
        payload: {
          bandDocId,
          bandBookingId: currentSlot.bandBookingId,
          bandSuffix: currentSlot.suffix,
          bandCode: currentSlot.bandCode,
          bookingSnapshot: selectedBooking,
          lockerNumber: lockerInput.trim() || undefined,
          method,
          slotIndex: currentSlot.slotIndex,
          slotLabel: currentSlot.label,
          guestType: currentSlot.guestType,
          totalSlots: nfcSummary.required,
          pointsToAdd: addVal,
          guestName: selectedBooking.customerData.fullName,
          summary: `Paired ${currentSlot.bandCode} (${currentSlot.label}) · ${canonicalUid}`,
        },
      });
    }

    const prevHist = loadScanHistory();
    saveScanHistory(
      [
        {
          id: `write_${Date.now()}`,
          timestamp: nowIso,
          direction: 'write' as const,
          transport: method,
          uid: canonicalUid,
          os: capabilities.osLabel,
          recordCount: 1,
          totalBytes: payloadBytes,
          summary: `Written ${currentSlot.bandCode} (${currentSlot.label}) · ${canonicalUid} · ${selectedBooking.customerData.fullName}`,
          records: outboundRecords.map((r, i) => ({
            index: i,
            recordType: r.recordType,
            decodedText: String(r.data),
            byteLength: payloadBytes,
            hexPreview: r.previewLabel,
          })),
          casplaMeta: {
            uid: canonicalUid,
            bookingId: selectedBooking.id,
            bandBookingId: currentSlot.bandBookingId,
            bandSuffix: currentSlot.suffix,
            bandDocId,
            slotIndex: currentSlot.slotIndex,
            customerId,
            guestName: selectedBooking.customerData.fullName,
          },
          syncedToCloud: synced,
        },
        ...prevHist,
      ].slice(0, 100)
    );

    const nextUnwritten = nfcSummary.slots.find(
      (s) => s.slotIndex !== currentSlot.slotIndex && !s.written
    );
    const totalWrittenAfter = nfcSummary.slots.filter(
      (s) => s.written || s.slotIndex === currentSlot.slotIndex
    ).length;

    // Track locally so the next ready stock band skips canonicalUid immediately without waiting for snapshot lag
    setRecentlyWrittenUids((prev) =>
      prev.some((u) => physicalIdsMatch(u, canonicalUid)) ? prev : [canonicalUid, ...prev].slice(0, 60)
    );
    const nextReadyBandId = autoSelectNextBand ? getNextReadyBandId([canonicalUid]) : '';

    setPointsToAdd(0);
    setBandIdInput(nextReadyBandId);
    setIsAutoSelectedBand(Boolean(nextReadyBandId));
    onWriteRecorded?.();

    if (nextUnwritten) {
      // Auto-advance directly to the next unwritten guest slot + auto-selected next band
      setActiveSlotIndex(nextUnwritten.slotIndex);
      setWrittenSuccess(null);
      setFeedback({
        type: 'success',
        title: `Written ${currentSlot.label} (${canonicalUid}) · ${totalWrittenAfter}/${nfcSummary.required}`,
        message: nextReadyBandId
          ? `Next: ${nextUnwritten.label} · Auto-selected band ${nextReadyBandId}`
          : `Moved automatically to ${nextUnwritten.label}. Tap or scan next wristband.`,
      });
      setTimeout(() => {
        bandInputRef.current?.focus();
      }, 80);
    } else {
      // Final band of current booking written
      if (massWriteQueue.length > 0 && massWriteIndex + 1 < massWriteQueue.length) {
        const nextIdx = massWriteIndex + 1;
        const nextBookingId = massWriteQueue[nextIdx];
        const nextEntry = bookings.find((b) => b.id === nextBookingId);
        setMassWriteIndex(nextIdx);
        setSelectedBookingId(nextBookingId);
        setWrittenSuccess(null);
        setFeedback({
          type: 'success',
          title: `Completed ${selectedBooking.customerData.fullName} · Booking ${nextIdx + 1}/${massWriteQueue.length}`,
          message: nextReadyBandId
            ? `Next: ${nextEntry?.customerData?.fullName || `#${nextBookingId.slice(-6).toUpperCase()}`} · Auto-selected band ${nextReadyBandId}`
            : `Ready to write wristband for ${nextEntry?.customerData?.fullName || `#${nextBookingId.slice(-6).toUpperCase()}`}.`,
        });
        setTimeout(() => {
          bandInputRef.current?.focus();
        }, 120);
        return;
      }

      const wasMassWriteBatch = massWriteQueue.length > 0;
      setWrittenSuccess({
        bandId: canonicalUid,
        bandCode: currentSlot.bandCode,
        bandBookingId: currentSlot.bandBookingId,
        slotLabel: currentSlot.label,
        guestName: selectedBooking.customerData.fullName,
        bookingId: selectedBooking.id,
        pointsAdded: addVal,
        balanceAfter: expectedBalanceAfter,
        itemsCount: currentBandEntitlements.length,
        nextUnwrittenSlotIndex: undefined,
        nextUnwrittenCode: undefined,
        nextUnwrittenLabel: undefined,
        totalWritten: totalWrittenAfter,
        totalRequired: nfcSummary.required,
        synced,
      });
      setFeedback({
        type: 'success',
        title: wasMassWriteBatch
          ? `Mass Write Complete (${massWriteQueue.length} booking${massWriteQueue.length === 1 ? '' : 's'})`
          : `All ${totalWrittenAfter}/${nfcSummary.required} Band${totalWrittenAfter === 1 ? '' : 's'} Written`,
        message: onClose
          ? 'All bands written. Closing automatically...'
          : nextReadyBandId
          ? `Ready for next booking · Next band ${nextReadyBandId} pre-selected.`
          : 'All bands for this booking are encoded.',
      });
      if (wasMassWriteBatch) {
        setMassWriteQueue([]);
        setMassWriteIndex(0);
        setCheckedBookingIds([]);
      }
      if (onClose) {
        setTimeout(() => {
          onClose();
        }, 800);
      }
    }
  };

  // Android Web NFC Write
  const handleWebNfcWrite = async () => {
    if (!selectedBooking || !currentSlot) return;

    const writeWindow = getBandWriteEligibility(selectedBooking.date);
    if (!writeWindow.allowed) {
      playNfcBeep('err', soundEnabled);
      setFeedback({
        type: 'error',
        title: 'Writing Locked for Future Date',
        message: writeWindow.reason || 'Only Today and Tomorrow bookings can be written today.',
      });
      return;
    }

    if (isCurrentSlotActiveBand) {
      setFeedback({
        type: 'error',
        title: 'Active Band Locked',
        message: 'This band is active and cannot be rewritten until returned. Add extra points or add-ons instead.',
      });
      return;
    }

    if (liveBandResolution?.activeConflict) {
      playNfcBeep('err', soundEnabled);
      setFeedback({
        type: 'error',
        title: 'Band Already Active',
        message: `Band ${liveBandResolution.canonical} is currently in use by ${liveBandResolution.activeConflict.guestName || 'another guest'} and must be returned before rewriting.`,
      });
      return;
    }

    if (!capabilities.supportsWebNfc) {
      if (bandIdInput.trim()) {
        await handleManualOrUsbBind('manual');
      } else {
        setFeedback({
          type: 'warning',
          title: 'Select or Scan a Band ID First',
          message:
            'Enter or select a Band ID (e.g. 040A909A/1001), or tap via USB reader.',
        });
        bandInputRef.current?.focus();
      }
      return;
    }

    const prepared = toWebNdefWritePayload(outboundRecords);
    if (!prepared.records || prepared.records.length === 0) return;

    writeAbortRef.current?.abort();
    setIsWriting(true);

    try {
      await new Promise((r) => setTimeout(r, 120));
      const controller = new AbortController();
      writeAbortRef.current = controller;
      const NDEFReaderClass = (window as any).NDEFReader;
      const ndef = new NDEFReaderClass();

      setFeedback({
        type: 'info',
        title: `Hold Wristband to Phone — ${currentSlot.bandCode} (${currentSlot.label})`,
        message: 'Writing booking pass onto wristband...',
      });

      await ndef.write(prepared, { signal: controller.signal });
      playNfcBeep('ok', soundEnabled);

      const resolvedUid =
        resolveBandIdForWrite() ||
        (currentSlot.uid && !/^(NFC|USB)-/i.test(currentSlot.uid)
          ? currentSlot.uid
          : `NFC-${selectedBooking.id.slice(-6).toUpperCase()}-${currentSlot.suffix}`);

      await finalizeSlotWrite(resolvedUid, 'web_nfc');
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        setFeedback({ type: 'info', title: 'Cancelled', message: 'Ready when you are.' });
      } else {
        playNfcBeep('err', soundEnabled);
        const diag = classifyWebNfcError(err, payloadBytes);
        setFeedback({
          type: 'error',
          title: diag.title,
          message: `${diag.message} You can also pick/type the Band ID (040A909A/1001) in Step 1 and tap Save Band ID.`,
          allowUidBind: diag.suggestion === 'switch_to_uid_bind',
        });
      }
    } finally {
      writeAbortRef.current = null;
      setIsWriting(false);
    }
  };

  // Fallback for MIFARE Classic 1K / F08: Read Hardware UID & Sync with Manual / Stock 040A909A/1001
  const handleReadUidAndBind = async () => {
    if (!selectedBooking || !currentSlot || !capabilities.supportsWebNfc) return;

    writeAbortRef.current?.abort();
    setIsWriting(true);

    try {
      await new Promise((r) => setTimeout(r, 120));
      const controller = new AbortController();
      writeAbortRef.current = controller;
      const NDEFReaderClass = (window as any).NDEFReader;
      const ndef = new NDEFReaderClass();

      setFeedback({
        type: 'info',
        title: `Tap Wristband to Read UID for ${currentSlot.label}`,
        message: 'Hold wristband against back of phone...',
      });

      const serial = await new Promise<string>((resolve, reject) => {
        const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
        controller.signal.addEventListener('abort', onAbort, { once: true });

        ndef.onreading = (ev: any) => {
          controller.signal.removeEventListener('abort', onAbort);
          const s = (ev?.serialNumber || '').toUpperCase();
          if (s) resolve(s);
          else reject(new Error('Chip serial unavailable.'));
        };
        ndef.onreadingerror = () => {
          controller.signal.removeEventListener('abort', onAbort);
          reject(new Error('Could not read chip serial. Hold steady and try again.'));
        };
        ndef.scan({ signal: controller.signal }).catch((e: any) => {
          controller.signal.removeEventListener('abort', onAbort);
          reject(e);
        });
      });

      controller.abort();
      playNfcBeep('ok', soundEnabled);
      const syncedBandId = resolveBandIdForWrite(serial);
      await finalizeSlotWrite(syncedBandId || serial, 'web_nfc');
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        playNfcBeep('err', soundEnabled);
        setFeedback({
          type: 'error',
          title: 'UID Read Failed',
          message:
            err?.message || 'Select the Band ID from Step 1 and save manually instead.',
        });
      }
    } finally {
      writeAbortRef.current = null;
      setIsWriting(false);
    }
  };

  // Manual / USB HID Pair & Save
  const handleManualOrUsbBind = async (method: 'manual' | 'usb_hid') => {
    if (!selectedBooking || !currentSlot || writingLockRef.current) return;
    const writeWindow = getBandWriteEligibility(selectedBooking.date);
    if (!writeWindow.allowed) {
      playNfcBeep('err', soundEnabled);
      setFeedback({
        type: 'error',
        title: 'Writing Locked for Future Date',
        message: writeWindow.reason || 'Only Today and Tomorrow bookings can be written today.',
      });
      return;
    }
    const resolved = resolveBandIdForWrite();
    if (!resolved) {
      setFeedback({
        type: 'warning',
        title: 'Tap Wristband or Select Band ID',
        message: 'Tap a wristband on the scanner, or choose a Band ID below.',
      });
      bandInputRef.current?.focus();
      return;
    }

    writingLockRef.current = true;
    setIsWriting(true);
    try {
      playNfcBeep('ok', soundEnabled);
      await finalizeSlotWrite(resolved, method);
    } finally {
      writingLockRef.current = false;
      setIsWriting(false);
    }
  };

  // Always-On Continuous Scanner Handler (Android Web NFC + USB HID)
  // Mass Write: always Scan -> Auto Write!
  // Single Write: Scan -> Write -> Done! (auto-writes immediately when autoWriteOnScan is ON)
  const handleContinuousScan = async (payload: ContinuousNfcScanPayload) => {
    if (!selectedBooking || !currentSlot || isCurrentSlotActiveBand || writingLockRef.current) {
      return;
    }
    const writeWindow = getBandWriteEligibility(selectedBooking.date);
    if (!writeWindow.allowed) {
      playNfcBeep('err', soundEnabled);
      setFeedback({
        type: 'error',
        title: 'Writing Locked for Future Date',
        message: writeWindow.reason || 'Only Today and Tomorrow bookings can be written today.',
      });
      return;
    }

    const stockMatch = resolveBandFromInventory(payload.uid, bandInventory);
    const canonicalUid =
      stockMatch?.bandId ||
      parsePhysicalBandId(payload.uid).canonical ||
      payload.uid.trim().toUpperCase();

    if (!canonicalUid) return;

    setBandIdInput(canonicalUid);
    setIsAutoSelectedBand(false);

    // Prevent accidental double-write of a band that was just written seconds ago
    if (recentlyWrittenUids.some((u) => physicalIdsMatch(u, canonicalUid))) {
      playNfcBeep('err', soundEnabled);
      setFeedback({
        type: 'warning',
        title: `Band ${canonicalUid} Already Written`,
        message: 'Tap the next wristband to continue.',
      });
      return;
    }

    const parsedCanonical = parsePhysicalBandId(canonicalUid);
    const activeConflict = wristbands.find((w) => {
      if (w.status === 'returned' || w.status === 'lost') return false;
      if (parsedCanonical.bandNumber && w.bandNumber && parsedCanonical.bandNumber !== w.bandNumber) {
        return false;
      }
      return (
        physicalIdsMatch(w.uid, canonicalUid) ||
        (w.chipUid ? physicalIdsMatch(w.chipUid, parsedCanonical.chipUid) : false)
      );
    });

    if (activeConflict) {
      playNfcBeep('err', soundEnabled);
      setFeedback({
        type: 'error',
        title: 'Band Already In Use',
        message: `${canonicalUid} is active on ${activeConflict.guestName || 'another guest'}. Tap a different band.`,
      });
      return;
    }

    // Returned bands flagged pending_sanitation auto-clear seamlessly when tapped/written

    const shouldAutoWrite = massWriteQueue.length > 0 || autoWriteOnScan;
    if (!shouldAutoWrite) {
      playNfcBeep('ok', soundEnabled);
      setFeedback({
        type: 'info',
        title: `Detected Band ${canonicalUid}`,
        message: `Tap "Write Band" to assign to ${currentSlot.label}.`,
      });
      return;
    }

    writingLockRef.current = true;
    setIsWriting(true);
    try {
      playNfcBeep('ok', soundEnabled);
      await finalizeSlotWrite(canonicalUid, payload.transport);
    } finally {
      writingLockRef.current = false;
      setIsWriting(false);
    }
  };

  const isWriterScannerActive = Boolean(
    selectedBooking && currentSlot && !isCurrentSlotActiveBand && !showQrModal
  );

  const writerScanner = useContinuousNfcScanner({
    enabled: isWriterScannerActive,
    paused: isWriting,
    cooldownMs: 1800,
    onScan: (payload) => {
      void handleContinuousScan(payload);
    },
    onReadError: (msg) => {
      playNfcBeep('err', soundEnabled);
      setFeedback({
        type: 'error',
        title: 'Could Not Read Band',
        message: msg,
      });
    },
  });

  return (
    <div className={cn('mx-auto space-y-3 tabular-nums', focusedBookingOnly ? 'w-full' : 'max-w-6xl')}>
      {/* Compact Inline Feedback Banner */}
      {feedback && (
        <div
          role="status"
          className={cn(
            'rounded-lg border px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs',
            feedback.type === 'success' && 'bg-emerald-50 border-emerald-200 text-emerald-950',
            feedback.type === 'error' && 'bg-rose-50 border-rose-200 text-rose-950',
            feedback.type === 'warning' && 'bg-red-50 border-red-200 text-red-700',
            feedback.type === 'info' && 'bg-slate-50 border-slate-200 text-slate-900'
          )}
        >
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            {feedback.type === 'success' && <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />}
            {feedback.type === 'error' && <XCircle className="h-4 w-4 text-rose-600 shrink-0" />}
            {feedback.type === 'warning' && <AlertTriangle className="h-4 w-4 text-red-600 shrink-0" />}
            {feedback.type === 'info' && <Radio className="h-4 w-4 text-[#0F766E] shrink-0" />}
            <div className="min-w-0 flex-1">
              <span className="font-bold">{feedback.title}</span>
              <span className="mx-1.5 opacity-40">·</span>
              <span className="opacity-90">{feedback.message}</span>
              {feedback.allowUidBind && capabilities.supportsWebNfc && (
                <button
                  type="button"
                  onClick={handleReadUidAndBind}
                  className="ml-2 px-2.5 py-1 rounded-md bg-white border border-slate-200 text-slate-900 text-[11px] font-bold cursor-pointer hover:bg-slate-50"
                >
                  Tap to Pair Chip ID
                </button>
              )}
            </div>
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

      {/* Brief Auto-Closing Success Strip (only visible during the transition) */}
      {writtenSuccess && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0" />
            <div className="min-w-0">
              <p className="text-sm font-bold text-slate-950 truncate">
                {writtenSuccess.slotLabel} Written · {writtenSuccess.bandId}
              </p>
              <p className="text-xs text-slate-600">
                {writtenSuccess.totalWritten}/{writtenSuccess.totalRequired} bands ready ·{' '}
                {writtenSuccess.balanceAfter.toLocaleString()} Coins
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                const lines = [
                  'CASPLA BALI GROUP — CHECK-IN E-RECEIPT',
                  `Guest: ${writtenSuccess.guestName} (${writtenSuccess.slotLabel})`,
                  `Booking Code: ${writtenSuccess.bandCode}`,
                  `NFC Band ID: ${writtenSuccess.bandId}`,
                  `Passes Loaded: ${writtenSuccess.itemsCount} activities`,
                  `Deposit / Coin Balance: ${writtenSuccess.balanceAfter.toLocaleString()} Coins (Rp ${(writtenSuccess.balanceAfter * 1000).toLocaleString('id-ID')})`,
                  `Time: ${new Date().toLocaleString()}`,
                ].join('\n');
                navigator.clipboard?.writeText(lines).catch(() => {});
                setReceiptCopied(true);
                setTimeout(() => setReceiptCopied(false), 2500);
              }}
              className="px-3 py-1.5 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-slate-900 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Copy className="h-3.5 w-3.5 text-slate-500" />
              <span>{receiptCopied ? 'Copied' : 'E-Receipt'}</span>
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="px-3 py-1.5 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-slate-900 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Printer className="h-3.5 w-3.5 text-slate-500" />
              <span>Print</span>
            </button>
            {onNavigateToRead && (
              <button
                type="button"
                onClick={() =>
                  onNavigateToRead(writtenSuccess.bookingId, writtenSuccess.bandBookingId)
                }
                className="px-3 py-1.5 rounded-md bg-slate-950 hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer"
              >
                Open Reader
              </button>
            )}
          </div>
        </div>
      )}

      {/* ==================== VIEW 1: WRITE BAND BOOKING TABLE ==================== */}
      {!selectedBooking ? (
        <div className="space-y-3">
          {/* Today & Tomorrow Two-Column Band Counters */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {[
              {
                key: 'today' as const,
                title: "Today's Bands",
                badge: 'Priority 1',
                stats: dayBandStats.today,
                isToday: true,
              },
              {
                key: 'tomorrow' as const,
                title: "Tomorrow's Bands",
                badge: 'Priority 2',
                stats: dayBandStats.tomorrow,
                isToday: false,
              },
            ].map(({ key, title, badge, stats, isToday }) => {
              const isActive = dayFilter === stats.ymd;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setDayFilter((prev) => (prev === stats.ymd ? 'all' : stats.ymd))}
                  className={cn(
                    'w-full text-left rounded-xl border bg-white p-5 transition-all cursor-pointer shadow-2xs',
                    isActive
                      ? 'border-[#0F766E] ring-2 ring-[#0F766E]/15'
                      : isToday
                        ? 'border-[#0F766E]/35 hover:border-[#0F766E]/70'
                        : 'border-slate-200 hover:border-slate-300'
                  )}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <span
                          className={cn(
                            'text-xs font-bold uppercase tracking-wider',
                            isToday ? 'text-[#0F766E]' : 'text-slate-600'
                          )}
                        >
                          {title}
                        </span>
                        <span className="text-[11px] font-medium text-slate-400">
                          · {badge}
                        </span>
                      </div>
                      <p className="text-xs font-medium text-slate-500 mt-0.5">
                        {stats.dateLabel} · {stats.bookingsCount} booking{stats.bookingsCount === 1 ? '' : 's'}
                      </p>
                    </div>
                    <span
                      className={cn(
                        'text-[11px] font-semibold whitespace-nowrap',
                        isActive ? 'text-[#0F766E]' : 'text-slate-400'
                      )}
                    >
                      {isActive ? 'Filtered · Clear' : 'Filter list'}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-4 mt-4 pt-4 border-t border-slate-100">
                    <div>
                      <p
                        className={cn(
                          'text-4xl sm:text-5xl font-bold leading-none tracking-tight tabular-nums',
                          stats.unwrittenBands > 0
                            ? isToday
                              ? 'text-slate-950'
                              : 'text-slate-800'
                            : 'text-slate-300'
                        )}
                      >
                        {stats.unwrittenBands}
                      </p>
                      <p className="text-xs font-semibold text-slate-600 mt-2">
                        Unwritten
                      </p>
                    </div>
                    <div className="pl-4 border-l border-slate-100">
                      <p
                        className={cn(
                          'text-4xl sm:text-5xl font-bold leading-none tracking-tight tabular-nums',
                          stats.writtenBands > 0 ? 'text-[#0F766E]' : 'text-slate-300'
                        )}
                      >
                        {stats.writtenBands}
                      </p>
                      <p className="text-xs font-semibold text-slate-600 mt-2">
                        Written
                      </p>
                    </div>
                  </div>

                  <div className="mt-4 space-y-1.5">
                    <div className="h-1.5 w-full rounded-full bg-slate-100 overflow-hidden">
                      <div
                        className={cn(
                          'h-full rounded-full transition-all duration-300',
                          isToday ? 'bg-[#0F766E]' : 'bg-slate-600'
                        )}
                        style={{ width: `${stats.pct}%` }}
                      />
                    </div>
                    <div className="flex items-center justify-between text-[11px] font-medium text-slate-500 tabular-nums">
                      <span>
                        {stats.writtenBands} of {stats.totalBands} band{stats.totalBands === 1 ? '' : 's'} ready
                      </span>
                      <span className="font-semibold text-slate-700">{stats.pct}%</span>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

          <section className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-2xs">
          {/* Header & Mass Write Action */}
          <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-bold tracking-tight text-slate-950">Write Band</h2>
              <p className="text-xs font-medium text-slate-500 mt-0.5">
                {statusCounts.notWritten > 0
                  ? `${statusCounts.notWritten} booking${statusCounts.notWritten === 1 ? '' : 's'} pending · Select any booking to write`
                  : 'All active bookings have wristbands written'}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <div className="h-9 px-3 rounded-lg border border-slate-200 bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-2">
                <span className="h-2 w-2 rounded-full bg-emerald-500 shrink-0" />
                <span>{readyStockBands.length} bands ready</span>
                {readyStockBands[0] && (
                  <>
                    <span className="text-slate-300">·</span>
                    <span className="font-mono font-bold text-slate-950">
                      Next: {readyStockBands[0].band.bandId}
                    </span>
                  </>
                )}
              </div>
              <button
                type="button"
                disabled={unwrittenMatchingIds.length === 0}
                onClick={() =>
                  startMassWrite(
                    selectedUnwrittenIds.length > 0 ? selectedUnwrittenIds : unwrittenMatchingIds
                  )
                }
                className="h-9 px-4 rounded-lg bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-45 text-white text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
              >
                <Zap className="h-3.5 w-3.5" />
                <span>
                  {selectedUnwrittenIds.length > 0
                    ? `Mass Write (${selectedUnwrittenIds.length})`
                    : `Mass Write (${unwrittenMatchingIds.length})`}
                </span>
              </button>
            </div>
          </div>

          {/* Filter Tabs + Search Bar */}
          <div className="px-5 pt-3 pb-3 border-b border-slate-200 space-y-3 bg-white">
            <div className="flex items-center gap-6 border-b border-slate-100 text-xs overflow-x-auto">
              {[
                { id: 'all' as const, label: `All (${statusCounts.all})` },
                { id: 'pending_nfc' as const, label: `Unwritten (${statusCounts.notWritten - statusCounts.partial})` },
                { id: 'partial_nfc' as const, label: `Partial (${statusCounts.partial})` },
                { id: 'complete_nfc' as const, label: `Written (${statusCounts.written})` },
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setStatusFilter(tab.id)}
                  className={cn(
                    'pb-2.5 -mb-px whitespace-nowrap transition-colors cursor-pointer',
                    statusFilter === tab.id
                      ? 'border-b-2 border-[#0F766E] text-slate-950 font-bold'
                      : 'text-slate-500 font-medium hover:text-slate-900'
                  )}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
              <div className="relative sm:col-span-6">
                <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search #ID, agent, or guest name..."
                  className="w-full h-10 bg-white border border-slate-200 rounded-lg pl-9 pr-3 text-sm font-medium text-slate-950 placeholder:text-slate-400 outline-none focus:border-[#0F766E]"
                />
              </div>

              <div className="relative sm:col-span-3 flex items-center bg-white border border-slate-200 rounded-lg px-3 h-10">
                <Calendar className="h-3.5 w-3.5 text-slate-400 mr-2 shrink-0" />
                <select
                  value={dayFilter}
                  onChange={(e) => setDayFilter(e.target.value)}
                  className="w-full bg-transparent text-xs font-semibold text-slate-800 outline-none cursor-pointer"
                >
                  <option value="all">All Days</option>
                  <option value={dayBandStats.today.ymd}>Today ({dayBandStats.today.ymd})</option>
                  <option value={dayBandStats.tomorrow.ymd}>Tomorrow ({dayBandStats.tomorrow.ymd})</option>
                  {availableDays
                    .filter((day) => day !== dayBandStats.today.ymd && day !== dayBandStats.tomorrow.ymd)
                    .map((day) => (
                      <option key={day} value={day}>
                        {day}
                      </option>
                    ))}
                </select>
              </div>

              <select
                value={sortMode}
                onChange={(e) => setSortMode(e.target.value as any)}
                className="sm:col-span-3 h-10 bg-white border border-slate-200 rounded-lg px-3 text-xs font-semibold text-slate-800 outline-none focus:border-[#0F766E] cursor-pointer"
              >
                <option value="nfc_pending_first">Priority (Today → Tomorrow)</option>
                <option value="day_desc">Newest First</option>
                <option value="day_asc">Oldest First</option>
              </select>
            </div>
          </div>

          {/* Exact-Column Write Band Table: ID | Agent | Guest | No of Guest/Band | Status | Action */}
          {matchingBookings.length === 0 ? (
            <div className="py-12 px-5 text-center text-sm font-medium text-slate-500">
              No bookings match this filter.
            </div>
          ) : (
            <>
              {/* Desktop Zero-Scroll Table */}
              <table className="hidden md:table w-full table-fixed border-collapse text-left bg-white tabular-nums">
                <thead>
                  <tr className="bg-slate-50/80 text-slate-500 border-b border-slate-200/80 text-[11px] font-semibold uppercase tracking-wider">
                    <th className="py-3 pl-4 pr-2 text-center w-[40px]">
                      <input
                        type="checkbox"
                        aria-label="Select all unwritten bookings for mass write"
                        disabled={unwrittenMatchingIds.length === 0}
                        checked={
                          unwrittenMatchingIds.length > 0 &&
                          unwrittenMatchingIds.every((id) => checkedBookingIds.includes(id))
                        }
                        onChange={(e) => {
                          if (e.target.checked) {
                            setCheckedBookingIds(unwrittenMatchingIds);
                          } else {
                            setCheckedBookingIds([]);
                          }
                        }}
                        className="rounded border-slate-300 text-[#0F766E] focus:ring-[#0F766E] cursor-pointer h-4 w-4 disabled:opacity-40"
                      />
                    </th>
                    <th className="py-3 px-3 w-[112px]">ID</th>
                    <th className="py-3 px-3 w-[18%]">Agent</th>
                    <th className="py-3 px-3">Guest</th>
                    <th className="py-3 px-3 w-[148px]">No of Guest/Band</th>
                    <th className="py-3 px-3 w-[144px]">Status</th>
                    <th className="py-3 pl-3 pr-5 text-right w-[204px]">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {matchingBookings.map(({ booking: b, summary: sum, eligibility }) => {
                    const isWritten = sum.written >= sum.required;
                    const isPartial = sum.written > 0 && sum.written < sum.required;
                    const isLockedFuture = !eligibility.allowed;
                    const isChecked = checkedBookingIds.includes(b.id);
                    const totalGuests =
                      Math.max(
                        1,
                        Number(b.participants?.adults || 0) + Number(b.participants?.children || 0)
                      ) || sum.required;
                    const agentDisplay =
                      b.agentName && !b.isWalkIn
                        ? b.agentName
                        : b.isWalkIn
                        ? 'Walk-In'
                        : b.bookingSource || 'Direct';
                    const statusText = isWritten
                      ? 'Written'
                      : isLockedFuture
                      ? 'Locked'
                      : isPartial
                      ? `${sum.written} of ${sum.required} written`
                      : 'Unwritten';

                    return (
                      <tr
                        key={b.id}
                        onClick={() => openBookingWriter(b.id)}
                        className={cn(
                          'transition-colors cursor-pointer',
                          isLockedFuture
                            ? 'bg-slate-50/40 hover:bg-slate-50'
                            : 'hover:bg-slate-50/80',
                          isChecked && 'bg-[#F0FDFA]/50'
                        )}
                      >
                        <td
                          className="py-3.5 pl-4 pr-2 text-center align-middle"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <input
                            type="checkbox"
                            disabled={isWritten || isLockedFuture}
                            checked={isChecked}
                            title={isLockedFuture ? eligibility.reason : undefined}
                            aria-label={`Select booking ${b.id.slice(-6).toUpperCase()}`}
                            onChange={(e) => {
                              if (e.target.checked) {
                                setCheckedBookingIds((prev) =>
                                  prev.includes(b.id) ? prev : [...prev, b.id]
                                );
                              } else {
                                setCheckedBookingIds((prev) => prev.filter((id) => id !== b.id));
                              }
                            }}
                            className="rounded border-slate-300 text-[#0F766E] focus:ring-[#0F766E] cursor-pointer h-4 w-4 disabled:opacity-30"
                          />
                        </td>

                        {/* ID */}
                        <td className="py-3.5 px-3 align-middle min-w-0">
                          <div className="font-mono text-xs font-bold text-slate-950 truncate">
                            #{b.id.slice(-6).toUpperCase()}
                          </div>
                          {b.agentBookingId && (
                            <div className="font-mono text-[11px] text-slate-500 truncate mt-0.5">
                              {b.agentBookingId}
                            </div>
                          )}
                        </td>

                        {/* Agent */}
                        <td className="py-3.5 px-3 align-middle min-w-0">
                          <div className="text-[13px] font-medium text-slate-800 truncate">
                            {agentDisplay}
                          </div>
                        </td>

                        {/* Guest */}
                        <td className="py-3.5 px-3 align-middle min-w-0">
                          <div className="text-[13.5px] font-semibold text-slate-950 truncate">
                            {b.customerData?.fullName || 'Guest'}
                          </div>
                          <div className="text-xs text-slate-500 truncate mt-0.5 flex items-center gap-1.5">
                            <span>{b.date || '—'}</span>
                            {eligibility.status === 'today' && (
                              <span className="font-semibold text-[#0F766E]">· Today</span>
                            )}
                            {eligibility.status === 'tomorrow' && (
                              <span className="font-semibold text-slate-700">· Tomorrow</span>
                            )}
                            {isLockedFuture && eligibility.writableFromYmd && (
                              <span className="text-slate-400">· From {eligibility.writableFromYmd}</span>
                            )}
                          </div>
                        </td>

                        {/* No of Guest/Band */}
                        <td className="py-3.5 px-3 align-middle whitespace-nowrap">
                          <span className="text-[13px] font-semibold text-slate-900">
                            {totalGuests} {totalGuests === 1 ? 'Guest' : 'Guests'} / {sum.required}{' '}
                            {sum.required === 1 ? 'Band' : 'Bands'}
                          </span>
                        </td>

                        {/* Status: Written / Unwritten / X of Y written / Locked */}
                        <td className="py-3.5 px-3 align-middle whitespace-nowrap">
                          <span
                            className={cn(
                              'text-xs font-bold inline-flex items-center gap-1',
                              isWritten
                                ? 'text-emerald-700'
                                : isLockedFuture
                                ? 'text-slate-500'
                                : isPartial
                                ? 'text-[#0F766E]'
                                : 'text-amber-700'
                            )}
                          >
                            {isLockedFuture && <Lock className="h-3 w-3 shrink-0" />}
                            {statusText}
                          </span>
                        </td>

                        {/* Action: Write Band | Mass Write | Locked */}
                        <td
                          className="py-3.5 pl-3 pr-5 text-right align-middle whitespace-nowrap"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="inline-flex items-center justify-end gap-1.5">
                            {isLockedFuture ? (
                              <button
                                type="button"
                                disabled
                                title={eligibility.reason}
                                className="h-8 px-3 rounded-lg bg-slate-100 border border-slate-200 text-slate-400 text-xs font-semibold inline-flex items-center gap-1.5 cursor-not-allowed"
                              >
                                <Lock className="h-3.5 w-3.5" />
                                <span>Locked</span>
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => openBookingWriter(b.id)}
                                className={cn(
                                  'h-8 px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors',
                                  isWritten
                                    ? 'bg-white border border-slate-200 text-slate-800 hover:bg-slate-50'
                                    : 'bg-[#0F766E] text-white hover:bg-[#115E59]'
                                )}
                              >
                                <Radio className="h-3.5 w-3.5" />
                                <span>{isWritten ? 'Manage' : 'Write Band'}</span>
                              </button>
                            )}

                            {!isWritten && !isLockedFuture && sum.required - sum.written > 1 && (
                              <button
                                type="button"
                                onClick={() => startMassWrite([b.id])}
                                title="Write all bands for this booking sequentially"
                                className="h-8 px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-[#F0FDFA] hover:border-[#0F766E] text-slate-800 hover:text-[#0F766E] text-xs font-semibold inline-flex items-center gap-1 cursor-pointer transition-colors"
                              >
                                <Zap className="h-3 w-3" />
                                <span>Mass</span>
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>

              {/* Mobile Compact Cards */}
              <div className="md:hidden divide-y divide-slate-100">
                {matchingBookings.map(({ booking: b, summary: sum, eligibility }) => {
                  const isWritten = sum.written >= sum.required;
                  const isPartial = sum.written > 0 && sum.written < sum.required;
                  const isLockedFuture = !eligibility.allowed;
                  const totalGuests =
                    Math.max(
                      1,
                      Number(b.participants?.adults || 0) + Number(b.participants?.children || 0)
                    ) || sum.required;
                  const agentDisplay =
                    b.agentName && !b.isWalkIn
                      ? b.agentName
                      : b.isWalkIn
                      ? 'Walk-In'
                      : b.bookingSource || 'Direct';
                  const statusText = isWritten
                    ? 'Written'
                    : isLockedFuture
                    ? 'Locked'
                    : isPartial
                    ? `${sum.written} of ${sum.required} written`
                    : 'Unwritten';

                  return (
                    <div
                      key={b.id}
                      onClick={() => openBookingWriter(b.id)}
                      className="p-4 flex items-center justify-between gap-3 cursor-pointer hover:bg-slate-50/70"
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs font-bold text-slate-700">
                            #{b.id.slice(-6).toUpperCase()}
                          </span>
                          <span className="text-xs text-slate-500 truncate">{agentDisplay}</span>
                        </div>
                        <p className="text-sm font-bold text-slate-950 truncate">
                          {b.customerData?.fullName || 'Guest'}
                        </p>
                        <div className="flex items-center gap-2 text-xs">
                          <span className="text-slate-600">
                            {totalGuests}G / {sum.required}B
                          </span>
                          <span className="text-slate-300">·</span>
                          <span
                            className={cn(
                              'font-bold',
                              isWritten
                                ? 'text-emerald-700'
                                : isLockedFuture
                                ? 'text-slate-500'
                                : isPartial
                                ? 'text-[#0F766E]'
                                : 'text-amber-700'
                            )}
                          >
                            {statusText}
                          </span>
                          {eligibility.status === 'today' && (
                            <span className="font-semibold text-[#0F766E]">· Today</span>
                          )}
                          {eligibility.status === 'tomorrow' && (
                            <span className="font-semibold text-slate-600">· Tomorrow</span>
                          )}
                        </div>
                      </div>
                      {isLockedFuture ? (
                        <button
                          type="button"
                          disabled
                          title={eligibility.reason}
                          className="h-9 px-3 rounded-lg bg-slate-100 border border-slate-200 text-slate-400 text-xs font-bold inline-flex items-center gap-1.5 shrink-0 cursor-not-allowed"
                        >
                          <Lock className="h-3.5 w-3.5" />
                          <span>Locked</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            openBookingWriter(b.id);
                          }}
                          className={cn(
                            'h-9 px-3 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 shrink-0 cursor-pointer',
                            isWritten
                              ? 'bg-white border border-slate-200 text-slate-900'
                              : 'bg-[#0F766E] text-white'
                          )}
                        >
                          <span>{isWritten ? 'Manage' : 'Write Band'}</span>
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          )}
          </section>
        </div>
      ) : (
        /* ==================== VIEW 2: SIMPLE AUTO-ADVANCE WRISTBAND WRITER ==================== */
        <div className={cn('space-y-3', !focusedBookingOnly && 'max-w-2xl mx-auto')}>
          {/* Active Mass Write Queue Progress Bar */}
          {massWriteQueue.length > 0 && (
            <div className="rounded-xl border border-[#99F6E4] bg-[#F0FDFA] px-4 py-3 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="h-8 w-8 rounded-lg bg-[#0F766E] text-white flex items-center justify-center shrink-0">
                  <Zap className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <p className="text-xs font-bold text-[#115E59] uppercase tracking-wider">
                    Mass Write · Booking {massWriteIndex + 1} of {massWriteQueue.length} · Auto-Write ON
                  </p>
                  <p className="text-xs text-slate-700 truncate">
                    Scan wristband to auto-write &amp; advance to the next guest automatically.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {massWriteIndex + 1 < massWriteQueue.length && (
                  <button
                    type="button"
                    onClick={skipMassWriteBooking}
                    className="h-8 px-3 rounded-lg bg-white border border-slate-200 hover:bg-slate-50 text-slate-800 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                  >
                    <span>Skip</span>
                    <SkipForward className="h-3.5 w-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={exitMassWrite}
                  className="h-8 px-3 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer"
                >
                  Exit
                </button>
              </div>
            </div>
          )}

          {/* Top Navigation & Auto-Write Toggle */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            {!focusedBookingOnly ? (
              <button
                type="button"
                onClick={() => {
                  setMassWriteQueue([]);
                  setMassWriteIndex(0);
                  setSelectedBookingId('');
                  setWrittenSuccess(null);
                  setFeedback(null);
                }}
                className="h-9 rounded-lg bg-white border border-slate-200 px-3 text-xs font-bold text-slate-800 hover:bg-slate-50 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>All Bookings</span>
              </button>
            ) : (
              <div />
            )}

            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold text-slate-500">
                {readyStockBands.length} ready in stock
              </span>
              {massWriteQueue.length > 0 ? (
                <span className="h-8 px-2.5 rounded-lg border border-[#99F6E4] bg-[#F0FDFA] text-[#0F766E] text-xs font-bold inline-flex items-center gap-1.5">
                  <Zap className="h-3.5 w-3.5" />
                  <span>Auto-Write ON</span>
                </span>
              ) : (
                <button
                  type="button"
                  role="switch"
                  aria-checked={autoWriteOnScan}
                  onClick={() => setAutoWriteOnScan((v) => !v)}
                  className={cn(
                    'h-8 px-2.5 rounded-lg border text-xs font-bold inline-flex items-center gap-2 transition-colors cursor-pointer',
                    autoWriteOnScan
                      ? 'bg-[#F0FDFA] border-[#99F6E4] text-[#0F766E]'
                      : 'bg-white border-slate-200 text-slate-600'
                  )}
                >
                  <span
                    className={cn(
                      'w-7 h-4 rounded-full p-0.5 flex items-center transition-colors',
                      autoWriteOnScan ? 'bg-[#0F766E] justify-end' : 'bg-slate-300 justify-start'
                    )}
                  >
                    <span className="h-3 w-3 rounded-full bg-white shadow-2xs" />
                  </span>
                  <span>Auto-Write on Scan</span>
                </button>
              )}
            </div>
          </div>

          {/* MAIN SIMPLE WRISTBAND WRITER CARD */}
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-2xs">
            {/* Booking & Guest Header */}
            <div className="p-4 sm:p-5 border-b border-slate-200 space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h2 className="text-lg font-bold tracking-tight text-slate-950 truncate">
                      {selectedBooking.customerData?.fullName || 'Guest'}
                    </h2>
                    <span className="font-mono text-xs font-bold text-slate-500 shrink-0">
                      #{selectedBooking.id.slice(-6).toUpperCase()}
                    </span>
                    {(selectedBooking.agentName || selectedBooking.bookingSource) && (
                      <span className="text-xs font-medium text-slate-500 truncate">
                        · {selectedBooking.agentName || selectedBooking.bookingSource}
                      </span>
                    )}
                  </div>
                  <p className="text-xs font-medium text-slate-600 truncate mt-0.5">
                    {selectedBooking.tourTitle} · {selectedBooking.date}
                  </p>
                </div>

                {nfcSummary && (
                  <div className="text-right shrink-0">
                    <span
                      className={cn(
                        'text-base font-bold tabular-nums block',
                        nfcSummary.written >= nfcSummary.required
                          ? 'text-emerald-700'
                          : 'text-[#0F766E]'
                      )}
                    >
                      {nfcSummary.written} / {nfcSummary.required}
                    </span>
                    <span className="text-[11px] font-semibold text-slate-500">
                      {nfcSummary.written >= nfcSummary.required ? 'All Written' : 'Bands Written'}
                    </span>
                  </div>
                )}
              </div>

              {/* Guest Slot Selector Pills */}
              {nfcSummary && nfcSummary.slots.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 pt-2.5 border-t border-slate-100">
                  {nfcSummary.slots.map((slot) => {
                    const isActive = currentSlot?.slotIndex === slot.slotIndex;
                    return (
                      <button
                        key={slot.slotIndex}
                        type="button"
                        onClick={() => {
                          setActiveSlotIndex(slot.slotIndex);
                          setWrittenSuccess(null);
                        }}
                        className={cn(
                          'px-3 py-1.5 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer border',
                          isActive
                            ? 'bg-slate-950 text-white border-slate-950'
                            : slot.written
                            ? 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100/70'
                            : 'bg-white text-slate-700 border-slate-200 hover:border-slate-400'
                        )}
                      >
                        {slot.written ? (
                          <Check className="h-3.5 w-3.5 shrink-0" />
                        ) : (
                          <span className="text-[11px] opacity-70">{slot.slotIndex}.</span>
                        )}
                        <span>{slot.label}</span>
                        {slot.assignedItemTitle &&
                          selectedBooking &&
                          Array.isArray(selectedBooking.bookedItems) &&
                          selectedBooking.bookedItems.length > 1 && (
                            <span
                              className={cn(
                                'text-[10px] font-medium max-w-[140px] truncate',
                                isActive
                                  ? 'text-slate-300'
                                  : slot.written
                                  ? 'text-emerald-700/80'
                                  : 'text-slate-500'
                              )}
                            >
                              · {slot.assignedItemTitle}
                            </span>
                          )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* PRIMARY WRITE STAGE */}
            {currentSlot && nfcSummary && (
              <div className="p-4 sm:p-5 space-y-4">
                {isCurrentSlotActiveBand && activeBandDoc ? (
                  /* ALREADY WRITTEN SLOT VIEW */
                  <div className="space-y-4">
                    <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-4 flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="h-10 w-10 rounded-lg bg-emerald-600 text-white flex items-center justify-center shrink-0">
                          <CheckCircle2 className="h-5 w-5" />
                        </div>
                        <div className="min-w-0">
                          <p className="text-xs font-bold uppercase tracking-wider text-emerald-800">
                            {currentSlot.label} · Written &amp; Active
                          </p>
                          <p className="font-mono text-base font-bold text-slate-950 truncate">
                            {activeBandDoc.uid}
                          </p>
                          {(activeBandDoc.tourTitle || currentSlot.assignedItemTitle) && (
                            <p className="text-xs font-semibold text-emerald-900/80 truncate mt-0.5">
                              {activeBandDoc.tourTitle || currentSlot.assignedItemTitle}
                            </p>
                          )}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setShowQrModal(true)}
                        className="h-9 px-3 rounded-lg bg-white border border-emerald-200 hover:bg-emerald-100/50 text-emerald-900 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <QrCode className="h-3.5 w-3.5" />
                        <span>QR Pass</span>
                      </button>
                    </div>

                    {/* Next Action when all bands of this booking are written */}
                    {nfcSummary.written >= nfcSummary.required && !focusedBookingOnly && (
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        {nextUnwrittenBookingEntry && (
                          <button
                            type="button"
                            onClick={() => openBookingWriter(nextUnwrittenBookingEntry.booking.id)}
                            className="flex-1 min-h-[46px] px-4 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-sm font-bold inline-flex items-center justify-center gap-2 cursor-pointer transition-colors"
                          >
                            <span>
                              Next Booking: {nextUnwrittenBookingEntry.booking.customerData?.fullName || 'Guest'}
                            </span>
                            <ArrowRight className="h-4 w-4" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedBookingId('');
                            setWrittenSuccess(null);
                            setFeedback(null);
                          }}
                          className={cn(
                            'min-h-[46px] px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-800 text-sm font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer',
                            !nextUnwrittenBookingEntry && 'w-full'
                          )}
                        >
                          <ArrowLeft className="h-4 w-4" />
                          <span>Back to Bookings</span>
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  /* UNWRITTEN SLOT — ALWAYS-ON SCAN -> WRITE -> DONE */
                  <div className="space-y-4">
                    {/* Always-On Auto-Scanner Stage */}
                    <div
                      className={cn(
                        'rounded-xl border p-4 flex flex-wrap items-center justify-between gap-3 transition-colors',
                        isWriting
                          ? 'bg-emerald-50 border-emerald-200'
                          : writerScanner.status === 'scanning'
                          ? 'bg-[#F0FDFA] border-[#99F6E4]'
                          : 'bg-slate-50 border-slate-200'
                      )}
                    >
                      <div className="flex items-center gap-3 min-w-0 flex-1">
                        <div
                          className={cn(
                            'h-11 w-11 rounded-xl flex items-center justify-center shrink-0',
                            isWriting
                              ? 'bg-emerald-600 text-white'
                              : writerScanner.status === 'scanning'
                              ? 'bg-[#0F766E] text-white'
                              : 'bg-slate-900 text-white'
                          )}
                        >
                          {isWriting ? (
                            <RefreshCw className="h-5 w-5 animate-spin" />
                          ) : (
                            <ScanLine className="h-5 w-5" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                              Guest {currentSlot.slotIndex} of {nfcSummary.required} · {currentSlot.label}
                            </span>
                            {writerScanner.status === 'scanning' && !isWriting && (
                              <span className="inline-flex items-center gap-1 text-[11px] font-bold text-[#0F766E]">
                                <span className="h-2 w-2 rounded-full bg-emerald-500 animate-pulse" />
                                Scanner Ready
                              </span>
                            )}
                          </div>
                          <p className="text-sm sm:text-base font-bold text-slate-950 mt-0.5">
                            {isWriting
                              ? `Writing ${bandIdInput || 'wristband'}...`
                              : writerScanner.status === 'tap_to_arm'
                              ? 'Tap "Start Auto-Scanner" once, then tap wristbands'
                              : massWriteQueue.length > 0
                              ? 'Tap Wristband to Auto-Write'
                              : autoWriteOnScan
                              ? 'Tap Wristband to Write — Done Automatically'
                              : 'Tap Wristband to Detect UID'}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {writerScanner.status === 'tap_to_arm' && (
                          <button
                            type="button"
                            onClick={() => void writerScanner.armScanner()}
                            className="h-9 px-3.5 rounded-lg bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <Radio className="h-3.5 w-3.5" />
                            <span>Start Auto-Scanner</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setShowQrModal(true)}
                          className="h-9 px-2.5 rounded-lg bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                          title="Show QR Pass"
                        >
                          <QrCode className="h-3.5 w-3.5" />
                          <span>QR</span>
                        </button>
                      </div>
                    </div>

                    {/* Manual / Stock Fallback (for Desktop or Specific Band Selection) */}
                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <label className="text-xs font-bold text-slate-700">
                          Band ID (Scan or Pick from Stock)
                        </label>
                        {isAutoSelectedBand && bandIdInput.trim() && (
                          <span className="text-[11px] font-bold text-[#0F766E]">
                            Next ready band pre-selected
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-2">
                        <div className="relative flex-1">
                          <Usb className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                          <input
                            ref={bandInputRef}
                            type="text"
                            value={bandIdInput}
                            onChange={(e) => {
                              setBandIdInput(e.target.value.toUpperCase());
                              setIsAutoSelectedBand(false);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && bandIdInput.trim() && !isWriting) {
                                e.preventDefault();
                                void handleManualOrUsbBind('usb_hid');
                              }
                            }}
                            placeholder="Tap wristband or enter Band ID (e.g. 040A909A/0001)"
                            className="w-full h-11 bg-slate-50 focus:bg-white border border-slate-300 rounded-xl pl-10 pr-3 text-sm font-mono font-bold text-slate-950 placeholder:font-sans placeholder:font-normal placeholder:text-slate-400 outline-none focus:border-[#0F766E]"
                          />
                        </div>

                        {readyStockBands.length > 1 && (
                          <button
                            type="button"
                            onClick={fillNextReadyStockBand}
                            title="Skip to next ready band in stock"
                            className="h-11 px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-800 text-xs font-bold inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
                          >
                            <SkipForward className="h-4 w-4 text-[#0F766E]" />
                            <span className="hidden sm:inline">Next</span>
                          </button>
                        )}
                      </div>

                      {liveBandResolution?.activeConflict && (
                        <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700 font-semibold">
                          Band <span className="font-mono font-bold">{liveBandResolution.canonical}</span> is currently active on{' '}
                          <span className="font-bold">{liveBandResolution.activeConflict.guestName || 'another guest'}</span>. Return it first or tap another band.
                        </div>
                      )}

                      {!liveBandResolution?.activeConflict && liveBandResolution?.needsClear && (
                        <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 flex items-center justify-between gap-2 text-xs text-amber-900">
                          <span className="font-medium">
                            Returned band <span className="font-mono font-bold">{liveBandResolution.canonical}</span> will auto-clear when written.
                          </span>
                        </div>
                      )}

                      {needsClearStockBands.length > 0 && (
                        <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 flex items-center justify-between gap-2">
                          <span className="text-xs font-medium text-amber-900">
                            <span className="font-bold">{needsClearStockBands.length}</span> returned band{needsClearStockBands.length === 1 ? '' : 's'} waiting to clear
                          </span>
                          <button
                            type="button"
                            disabled={isClearingPendingBands}
                            onClick={() => void handleClearAllNeedsClearBands()}
                            className="h-7 px-2.5 rounded-md bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-50 text-white text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer shrink-0 transition-colors"
                          >
                            <Check className="h-3 w-3" />
                            <span>
                              {isClearingPendingBands
                                ? 'Clearing...'
                                : `Clear All (${needsClearStockBands.length})`}
                            </span>
                          </button>
                        </div>
                      )}

                      {stockOptions.length > 0 && (
                        <select
                          value={
                            stockOptions.some(
                              (o) =>
                                !o.activeOn &&
                                !o.wasRecentlyWritten &&
                                physicalIdsMatch(o.band.bandId, bandIdInput.trim().toUpperCase())
                            )
                              ? stockOptions.find(
                                  (o) =>
                                    !o.activeOn &&
                                    !o.wasRecentlyWritten &&
                                    physicalIdsMatch(o.band.bandId, bandIdInput.trim().toUpperCase())
                                )?.band.bandId || ''
                              : ''
                          }
                          onChange={(e) => {
                            if (e.target.value) {
                              setBandIdInput(e.target.value);
                              setIsAutoSelectedBand(false);
                            }
                          }}
                          className="w-full h-10 bg-white border border-slate-200 rounded-lg px-3 text-xs font-semibold text-slate-700 outline-none focus:border-[#0F766E]"
                        >
                          <option value="">
                            Choose from Band Stock ({readyStockBands.length} ready
                            {needsClearStockBands.length > 0
                              ? ` · ${needsClearStockBands.length} returned`
                              : ''}
                            )...
                          </option>
                          {stockOptions.map(({ band, activeOn, needsClear, wasRecentlyWritten }) => (
                            <option
                              key={band.id}
                              value={band.bandId}
                              disabled={Boolean(activeOn || wasRecentlyWritten)}
                            >
                              {band.bandId}
                              {activeOn
                                ? ` · Active (${activeOn.guestName})`
                                : wasRecentlyWritten
                                ? ' · Just Written'
                                : needsClear
                                ? ' · Auto-Clear on Write'
                                : ' · Ready'}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>

                    {/* PRIMARY MANUAL WRITE CTA */}
                    {(() => {
                      const selectedWriteWindow = getBandWriteEligibility(selectedBooking?.date);
                      return (
                        <div className="pt-1 space-y-2">
                          {!selectedWriteWindow.allowed && (
                            <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-800 font-medium flex items-start gap-2">
                              <Lock className="h-4 w-4 shrink-0 mt-0.5 text-amber-700" />
                              <span>{selectedWriteWindow.reason}</span>
                            </div>
                          )}
                          <button
                            type="button"
                            disabled={Boolean(
                              isWriting ||
                                !bandIdInput.trim() ||
                                liveBandResolution?.activeConflict ||
                                !selectedWriteWindow.allowed
                            )}
                            onClick={() => void handleManualOrUsbBind('manual')}
                            className="w-full min-h-[48px] flex items-center justify-center gap-2 py-3 px-4 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-sm font-bold cursor-pointer transition-colors disabled:opacity-45 disabled:cursor-not-allowed shadow-xs"
                          >
                            {isWriting ? (
                              <RefreshCw className="h-4 w-4 animate-spin" />
                            ) : !selectedWriteWindow.allowed ? (
                              <Lock className="h-4 w-4" />
                            ) : (
                              <Radio className="h-4 w-4" />
                            )}
                            <span>
                              {isWriting
                                ? 'Writing...'
                                : !selectedWriteWindow.allowed
                                ? `Locked · Available ${selectedWriteWindow.writableFromYmd}`
                                : `Write Band ${currentSlot.slotIndex}/${nfcSummary.required}${
                                    bandIdInput.trim() ? ` · ${bandIdInput.trim()}` : ''
                                  }${pointsToAdd > 0 ? ` (+${pointsToAdd.toLocaleString()} Coins)` : ''}`}
                            </span>
                          </button>
                        </div>
                      );
                    })()}
                  </div>
                )}

                {/* COMPACT INCLUDED PASSES & COLLAPSIBLE COINS/EXTRAS */}
                <div className="pt-3 border-t border-slate-100 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2 text-slate-600 min-w-0">
                      <Ship className="h-3.5 w-3.5 text-[#0F766E] shrink-0" />
                      <span className="font-semibold text-slate-800 truncate">
                        Passes: Boat Departure &amp; Return
                        {currentBandEntitlements.length > 0
                          ? ` + ${currentBandEntitlements.length} ${currentBandEntitlements.length === 1 ? 'activity' : 'activities'}`
                          : ''}
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={() => setShowCoinsAndExtras((v) => !v)}
                      className="text-xs font-bold text-slate-600 hover:text-[#0F766E] inline-flex items-center gap-1 cursor-pointer shrink-0"
                    >
                      <Coins className="h-3.5 w-3.5" />
                      <span>
                        {pointsToAdd > 0
                          ? `Coins (+${pointsToAdd})`
                          : 'Optional: Coins & Extras'}
                      </span>
                      <ChevronDown
                        className={cn(
                          'h-3.5 w-3.5 transition-transform',
                          showCoinsAndExtras && 'rotate-180'
                        )}
                      />
                    </button>
                  </div>

                  {showCoinsAndExtras && (
                    <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 space-y-3.5">
                      {/* Included Activities Breakdown */}
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                            Included on Band
                          </span>
                          {catalogProducts.length > 0 && (
                            <button
                              type="button"
                              onClick={() => setShowOptionalExtras((v) => !v)}
                              className="text-xs font-bold text-[#0F766E] hover:text-[#115E59] inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Plus className={cn('h-3.5 w-3.5 transition-transform', showOptionalExtras && 'rotate-45')} />
                              <span>{showOptionalExtras ? 'Close' : 'Add Extra'}</span>
                            </button>
                          )}
                        </div>
                        <div className="bg-white border border-slate-200 rounded-lg divide-y divide-slate-100">
                          <div className="px-3 py-1.5 flex items-center justify-between gap-2 text-xs">
                            <span className="font-semibold text-slate-900 truncate">
                              Boat Departure &amp; Return
                            </span>
                            <span className="text-[11px] font-bold text-emerald-700">Included</span>
                          </div>
                          {currentBandEntitlements.map((ent, idx) => (
                            <div key={ent.id} className="px-3 py-1.5 flex items-center justify-between gap-2 text-xs">
                              <span className="font-medium text-slate-800 truncate">
                                {ent.sequence ?? idx + 1}. {ent.name}
                              </span>
                              <span className="text-[11px] font-semibold text-slate-500 shrink-0">
                                {ent.checkpointCategory || ent.category}
                              </span>
                            </div>
                          ))}
                        </div>

                        {showOptionalExtras && catalogProducts.length > 0 && (
                          <div className="flex items-center gap-2 pt-1">
                            <select
                              value={selectedCatalogId}
                              onChange={(e) => setSelectedCatalogId(e.target.value)}
                              className="flex-1 h-9 bg-white border border-slate-200 rounded-lg px-2.5 text-xs font-medium text-slate-900 outline-none focus:border-[#0F766E]"
                            >
                              {filteredCatalogProducts.map((p) => (
                                <option key={p.id} value={p.id}>
                                  {p.name} ({formatPrice(p.priceIdr)})
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              disabled={isSavingItem || !selectedCatalogId}
                              onClick={handleAddProductToBand}
                              className="h-9 px-3 rounded-lg bg-slate-950 hover:bg-slate-800 text-white text-xs font-bold cursor-pointer disabled:opacity-50 shrink-0"
                            >
                              {isSavingItem ? '...' : '+ Add'}
                            </button>
                          </div>
                        )}
                      </div>

                      {/* Cashless Coins Top-Up */}
                      <div className="space-y-2 pt-2.5 border-t border-slate-200">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                            Cashless Coins
                          </span>
                          <span className="text-xs font-bold text-slate-950 tabular-nums">
                            Balance: {currentBandPoints.toLocaleString()}
                            {pointsToAdd > 0 && (
                              <span className="text-[#0F766E]"> +{pointsToAdd.toLocaleString()}</span>
                            )}
                          </span>
                        </div>

                        <div className="grid grid-cols-5 gap-1.5">
                          {[
                            { val: 0, label: '0', sub: 'None' },
                            { val: 100, label: '+100', sub: '100k' },
                            { val: 250, label: '+250', sub: '250k' },
                            { val: 500, label: '+500', sub: '500k' },
                            { val: 1000, label: '+1k', sub: '1M' },
                          ].map((pack) => {
                            const active = pointsToAdd === pack.val;
                            return (
                              <button
                                key={pack.val}
                                type="button"
                                onClick={() => setPointsToAdd(pack.val)}
                                className={cn(
                                  'py-1.5 px-1 rounded-lg border text-center transition-colors cursor-pointer',
                                  active
                                    ? 'bg-slate-950 text-white border-slate-950'
                                    : 'bg-white text-slate-900 border-slate-200 hover:border-slate-400'
                                )}
                              >
                                <span className="text-xs font-bold block">{pack.label}</span>
                                <span className={cn('text-[10px] block', active ? 'text-slate-300' : 'text-slate-500')}>
                                  {pack.sub}
                                </span>
                              </button>
                            );
                          })}
                        </div>

                        <div className="flex items-center gap-2">
                          <div className="relative flex-1">
                            <input
                              type="number"
                              min={0}
                              step={10}
                              value={pointsToAdd || ''}
                              onChange={(e) =>
                                setPointsToAdd(Math.max(0, Math.round(Number(e.target.value) || 0)))
                              }
                              placeholder="Custom coins (1 = Rp 1.000)"
                              className="w-full h-9 rounded-lg border border-slate-200 bg-white px-3 pr-10 text-xs font-bold text-slate-950 outline-none focus:border-[#0F766E]"
                            />
                            <span className="text-[11px] font-medium text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2">
                              pts
                            </span>
                          </div>

                          {pointsToAdd > 0 && (
                            <div className="flex items-center gap-1 shrink-0">
                              {(['Cash', 'QRIS', 'Card', 'Prepaid'] as const).map((pm) => (
                                <button
                                  key={pm}
                                  type="button"
                                  onClick={() => setCoinPaymentMethod(pm)}
                                  className={cn(
                                    'h-9 px-2 rounded-lg text-[11px] font-bold border cursor-pointer transition-colors',
                                    coinPaymentMethod === pm
                                      ? 'bg-[#F0FDFA] text-[#0F766E] border-[#0F766E]'
                                      : 'bg-white text-slate-600 border-slate-200 hover:border-slate-400'
                                  )}
                                >
                                  {pm}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>

                        {isCurrentSlotActiveBand && activeBandDoc && pointsToAdd > 0 && (
                          <button
                            type="button"
                            disabled={isWriting}
                            onClick={handleAddPointsToActiveBand}
                            className="w-full h-9 rounded-lg bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                          >
                            {isWriting
                              ? 'Saving Coins...'
                              : `Add +${pointsToAdd.toLocaleString()} Coins to Active Band`}
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* QR Companion Modal */}
      {showQrModal && selectedBooking && currentSlot && (
        <div
          className="fixed inset-0 z-[230] bg-slate-950/50 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setShowQrModal(false)}
        >
          <div
            className="bg-white rounded-xl border border-slate-200 max-w-sm w-full p-5 space-y-4 shadow-md"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-950">
                  {selectedBooking.customerData.fullName} · {currentSlot.label}
                </h3>
                <p className="text-xs text-slate-500 font-mono">{currentSlot.bandCode}</p>
              </div>
              <button
                type="button"
                onClick={() => setShowQrModal(false)}
                className="h-8 w-8 rounded-lg hover:bg-slate-100 text-slate-500 hover:text-slate-950 flex items-center justify-center cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="border border-slate-200 rounded-lg p-5 flex justify-center bg-white">
              <QRCode value={targetWriteUrl} size={180} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
