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
  Coins,
  Plus,
  QrCode,
  Radio,
  RefreshCw,
  ScanLine,
  Search,
  Ship,
  Ticket,
  Usb,
  X,
  XCircle,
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
  BandActionHistoryEntry,
  getBandDocId,
  getBookingNfcSummary,
  getNfcDateKey,
  getNfcMonthKey,
  NfcCatalogProduct,
  playNfcBeep,
  registerPhysicalBandsToInventory,
  resolveBandFromInventory,
  StoredWristbandDoc,
  useLiveNfcCatalog,
  useRegisteredBandInventory,
} from './nfcHubHelpers';
import { logSystemEvent } from '../../lib/systemLogger';

interface NfcWriteViewProps {
  bookings: Booking[];
  wristbands?: StoredWristbandDoc[];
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

  // Step 1: Physical Band ID (Scan / Select from Band Stock / Type Manual)
  const [bandIdInput, setBandIdInput] = useState(
    initialPhysicalBandId ? initialPhysicalBandId.toUpperCase() : ''
  );
  const [saveNewToStock, setSaveNewToStock] = useState(true);
  const [isScanningBandUid, setIsScanningBandUid] = useState(false);

  // Booking List filters & sorting (Sort by Day & NFC Status)
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending_nfc' | 'complete_nfc'>('all');
  const [dayFilter, setDayFilter] = useState<string>('all');
  const [sortMode, setSortMode] = useState<'day_desc' | 'day_asc' | 'nfc_pending_first'>('day_desc');
  const [selectedBookingId, setSelectedBookingId] = useState<string>(initialBookingId || '');
  const [activeSlotIndex, setActiveSlotIndex] = useState<number>(initialSlotIndex || 1);
  const [lockerInput, setLockerInput] = useState('');

  // Cashless Coins & Optional Extras for Selected Person
  const [productSearch, setProductSearch] = useState('');
  const [selectedCatalogId, setSelectedCatalogId] = useState('');
  const [addProductQty, setAddProductQty] = useState(1);
  const [pointsToAdd, setPointsToAdd] = useState<number>(0);
  const [coinPaymentMethod, setCoinPaymentMethod] = useState<'Cash' | 'QRIS' | 'Card' | 'Prepaid'>('Cash');
  const [showOptionalExtras, setShowOptionalExtras] = useState(false);
  const [isSavingItem, setIsSavingItem] = useState(false);

  // Hardware Write & Success State
  const [isWriting, setIsWriting] = useState(false);
  const [showQrModal, setShowQrModal] = useState(false);
  const [writtenSuccess, setWrittenSuccess] = useState<WrittenSuccessSummary | null>(null);
  const writeAbortRef = useRef<AbortController | null>(null);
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

  // Registered Band Stock sorted Available -> In Use
  const stockOptions = useMemo(() => {
    const activeDocs = wristbands.filter((w) => w.status !== 'returned');
    return bandInventory
      .filter((b) => !b.retired)
      .map((band) => {
        const activeOn = activeDocs.find((w) => {
          if (band.bandNumber && w.bandNumber && band.bandNumber !== w.bandNumber) return false;
          return (
            physicalIdsMatch(w.uid, band.bandId) ||
            (w.chipUid ? physicalIdsMatch(w.chipUid, band.chipUid) : false)
          );
        });
        return { band, activeOn };
      })
      .sort((a, b) => Number(Boolean(a.activeOn)) - Number(Boolean(b.activeOn)));
  }, [bandInventory, wristbands]);

  const activeBookingsWithSummary = useMemo(() => {
    return bookings
      .filter((b) => b.status !== 'cancelled')
      .map((booking) => ({
        booking,
        summary: getBookingNfcSummary(booking, wristbands),
      }));
  }, [bookings, wristbands]);

  const statusCounts = useMemo(() => {
    let notWritten = 0;
    let written = 0;
    for (const item of activeBookingsWithSummary) {
      if (item.summary.written >= item.summary.required) written += 1;
      else notWritten += 1;
    }
    return {
      all: activeBookingsWithSummary.length,
      notWritten,
      written,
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
        if (statusFilter === 'pending_nfc') return summary.written < summary.required;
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
          booking.customerData.fullName.toLowerCase().includes(q) ||
          (booking.customerData.phone || '').toLowerCase().includes(q) ||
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
        if (aDone !== bDone) return aDone - bDone;
        return dateB.localeCompare(dateA);
      }
      if (sortMode === 'day_asc') {
        const cmp = dateA.localeCompare(dateB);
        return cmp !== 0 ? cmp : aDone - bDone;
      }
      // day_desc (default: latest day first)
      const cmp = dateB.localeCompare(dateA);
      return cmp !== 0 ? cmp : aDone - bDone;
    });
  }, [activeBookingsWithSummary, searchQuery, statusFilter, dayFilter, sortMode]);

  const selectedBooking = useMemo(
    () => bookings.find((b) => b.id === selectedBookingId) || null,
    [bookings, selectedBookingId]
  );

  const nfcSummary = useMemo(
    () => (selectedBooking ? getBookingNfcSummary(selectedBooking, wristbands) : null),
    [selectedBooking, wristbands]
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
      pendingInitialBandRef.current = undefined;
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

  const liveBandResolution = useMemo(() => {
    const raw = bandIdInput.trim();
    if (!raw) return null;
    const stockMatch = resolveBandFromInventory(raw, bandInventory);
    const canonical = stockMatch?.bandId || parsePhysicalBandId(raw).canonical || raw.toUpperCase();
    const parsed = parsePhysicalBandId(canonical);
    const activeConflict = wristbands.find((w) => {
      if (w.status === 'returned') return false;
      if (currentSlot && w.id === currentSlot.bandDocId) return false;
      if (parsed.bandNumber && w.bandNumber && parsed.bandNumber !== w.bandNumber) return false;
      return (
        physicalIdsMatch(w.uid, canonical) ||
        (w.chipUid ? physicalIdsMatch(w.chipUid, parsed.chipUid) : false)
      );
    });
    return { parsed, stockMatch, canonical, activeConflict };
  }, [bandIdInput, bandInventory, wristbands, currentSlot]);

  const currentBandPoints = activeBandDoc
    ? Number(activeBandDoc.pointsBalance ?? 0)
    : Number(currentSlot?.pointsBalance ?? 0);

  const currentBandEntitlements = useMemo<RfidEntitlementItem[]>(() => {
    if (activeBandDoc && Array.isArray(activeBandDoc.entitlements)) {
      return activeBandDoc.entitlements as RfidEntitlementItem[];
    }
    if (!selectedBooking) return [];
    return buildEntitlementsFromBooking(selectedBooking, undefined, { perBand: true });
  }, [activeBandDoc, selectedBooking]);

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

      const newEntitlement: RfidEntitlementItem = {
        id: `band-extra-${Date.now()}`,
        name: qty > 1 ? `${product.name} (×${qty})` : product.name,
        category: entCategoryMap[product.category] || 'Extra',
        quantity: qty,
        active: true,
        status: 'active',
      };

      const prevBandItems: BookedLineItem[] = Array.isArray(activeBandDoc?.bookedItems)
        ? [...activeBandDoc.bookedItems]
        : [];
      const nextBandItems = [...prevBandItems, newBookedItem];
      const nextEntitlements = [...currentBandEntitlements, newEntitlement];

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
          tourTitle: selectedBooking.tourTitle || 'Bundled Booking',
          packageName: selectedBooking.packageName || 'Standard',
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

  // Step 4 Finalize Pair/Write (including any queued pointsToAdd)
  const finalizeSlotWrite = async (
    uidToRecord: string,
    method: 'web_nfc' | 'usb_hid' | 'manual'
  ) => {
    if (!selectedBooking || !currentSlot || !nfcSummary) return;

    const addVal = Math.max(0, Math.round(pointsToAdd));
    const customerId = resolveCustomerIdFromBooking(selectedBooking);
    const nowIso = new Date().toISOString();
    const staffEmail = auth.currentUser?.email || auth.currentUser?.displayName || 'NFC Desk';
    const bandDocId = currentSlot.bandDocId || getBandDocId(selectedBooking.id, currentSlot.suffix);
    const expectedBalanceAfter = currentBandPoints + addVal;

    const canonicalUid =
      resolveBandFromInventory(uidToRecord, bandInventory)?.bandId ||
      parsePhysicalBandId(uidToRecord).canonical ||
      uidToRecord.trim().toUpperCase();

    let synced = true;
    if (isOnline) {
      try {
        if (saveNewToStock && !/^(NFC|USB)-/i.test(canonicalUid)) {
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
      nextUnwrittenSlotIndex: nextUnwritten?.slotIndex,
      nextUnwrittenCode: nextUnwritten?.bandCode,
      nextUnwrittenLabel: nextUnwritten?.label,
      totalWritten: totalWrittenAfter,
      totalRequired: nfcSummary.required,
      synced,
    });

    setPointsToAdd(0);
    setBandIdInput('');
    setFeedback(null);
    onWriteRecorded?.();
  };

  // Android Web NFC Write
  const handleWebNfcWrite = async () => {
    if (!selectedBooking || !currentSlot) return;

    if (!capabilities.supportsWebNfc) {
      if (bandIdInput.trim()) {
        await handleManualOrUsbBind('manual');
      } else {
        setFeedback({
          type: 'warning',
          title: 'Select or Scan a Band ID First',
          message:
            'Enter or select a Band ID (e.g. 040A909A/1001) in Step 1, or tap via USB reader.',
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
    if (!selectedBooking || !currentSlot) return;
    const resolved = resolveBandIdForWrite();
    if (!resolved) {
      setFeedback({
        type: 'warning',
        title: 'Enter or Select Band ID First',
        message: 'Scan a wristband, pick from the Band Stock list, or type 040A909A/1001 in Step 1.',
      });
      bandInputRef.current?.focus();
      return;
    }

    setIsWriting(true);
    try {
      playNfcBeep('ok', soundEnabled);
      await finalizeSlotWrite(resolved, method);
    } finally {
      setIsWriting(false);
    }
  };

  return (
    <div className="max-w-xl mx-auto space-y-4 tabular-nums">
      {/* Quiet Feedback Banner */}
      {feedback && (
        <div
          className={cn(
            'rounded-[20px] p-4 flex items-start justify-between gap-3 text-xs',
            feedback.type === 'success' && 'bg-emerald-50 text-emerald-950',
            feedback.type === 'error' && 'bg-rose-50 text-rose-950',
            feedback.type === 'warning' && 'bg-amber-50 text-amber-950',
            feedback.type === 'info' && 'bg-white border border-slate-200 text-slate-900'
          )}
        >
          <div className="flex items-start gap-2.5 min-w-0 flex-1">
            {feedback.type === 'success' && <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0 mt-0.5" />}
            {feedback.type === 'error' && <XCircle className="h-4 w-4 text-rose-600 shrink-0 mt-0.5" />}
            {feedback.type === 'warning' && <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />}
            {feedback.type === 'info' && <Radio className="h-4 w-4 text-primary shrink-0 mt-0.5" />}
            <div className="min-w-0 flex-1">
              <p className="font-bold">{feedback.title}</p>
              <p className="opacity-85 mt-0.5 leading-relaxed">{feedback.message}</p>
              {feedback.allowUidBind && capabilities.supportsWebNfc && (
                <button
                  type="button"
                  onClick={handleReadUidAndBind}
                  className="mt-2 px-4 py-1.5 rounded-full bg-white text-slate-900 text-[11px] font-semibold shadow-2xs cursor-pointer"
                >
                  Tap to Pair Chip ID Instead
                </button>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="h-7 w-7 rounded-full hover:bg-black/5 flex items-center justify-center shrink-0 cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* CLEAR SUCCESS STATE */}
      {writtenSuccess && (
        <div className="bg-white rounded-[24px] border border-emerald-200 p-5 space-y-4 shadow-2xs">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-3">
              <div className="h-10 w-10 rounded-full bg-emerald-600 text-white flex items-center justify-center shrink-0">
                <CheckCircle2 className="h-5 w-5" />
              </div>
              <div>
                <p className="text-xs font-semibold text-emerald-700">
                  Band Saved ({writtenSuccess.totalWritten}/{writtenSuccess.totalRequired} ready)
                </p>
                <h3 className="text-base font-bold text-slate-900 mt-0.5">
                  {writtenSuccess.slotLabel} · {writtenSuccess.guestName}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Band <span className="font-mono font-semibold text-slate-900">{writtenSuccess.bandId}</span>
                  {' · '}
                  <strong className="text-slate-900">{writtenSuccess.itemsCount} tour passes</strong>
                  {' · '}
                  <strong className="text-emerald-700">
                    {writtenSuccess.balanceAfter.toLocaleString()} Coins
                  </strong>
                  {writtenSuccess.pointsAdded > 0 && (
                    <span className="text-slate-500"> (+{writtenSuccess.pointsAdded} added)</span>
                  )}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setWrittenSuccess(null)}
              className="h-8 w-8 rounded-full bg-[#F4F5F7] text-slate-500 hover:text-slate-900 flex items-center justify-center cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex flex-wrap gap-2">
            {writtenSuccess.nextUnwrittenSlotIndex ? (
              <button
                type="button"
                onClick={() => {
                  setActiveSlotIndex(writtenSuccess.nextUnwrittenSlotIndex!);
                  setWrittenSuccess(null);
                  bandInputRef.current?.focus();
                }}
                className="flex-1 py-3 px-4 rounded-full bg-primary hover:bg-primary-hover text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <span>
                  Next Band ({writtenSuccess.nextUnwrittenSlotIndex}/{writtenSuccess.totalRequired} ·{' '}
                  {writtenSuccess.nextUnwrittenLabel})
                </span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  if (onClose) {
                    onClose();
                  } else {
                    setSelectedBookingId('');
                    setWrittenSuccess(null);
                    setFeedback(null);
                  }
                }}
                className="flex-1 py-3 px-4 rounded-full bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold cursor-pointer"
              >
                {onClose ? 'All Bands Ready · Done' : 'All Bands Ready · Booking List'}
              </button>
            )}

            {onNavigateToRead && (
              <button
                type="button"
                onClick={() =>
                  onNavigateToRead(writtenSuccess.bookingId, writtenSuccess.bandBookingId)
                }
                className="px-4 py-3 rounded-full bg-[#F4F5F7] hover:bg-slate-200/70 text-slate-900 text-xs font-semibold cursor-pointer"
              >
                Open in Reader
              </button>
            )}
          </div>
        </div>
      )}

      {/* ==================== VIEW 1: BOOKING LIST PAGE (DEFAULT WHEN OPENING WRITE NFC) ==================== */}
      {!selectedBooking ? (
        <section className="bg-white rounded-[24px] border border-slate-200/70 p-4 sm:p-5 space-y-4 shadow-2xs">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-bold text-slate-900">Write NFC · Bookings</h2>
              <p className="text-xs text-slate-500">
                {statusCounts.notWritten > 0
                  ? `${statusCounts.notWritten} booking${statusCounts.notWritten === 1 ? '' : 's'} need NFC bands`
                  : 'All active bookings written'}
              </p>
            </div>
            {bandIdInput.trim() && (
              <span className="rounded-full bg-[#F4F5F7] px-3 py-1.5 text-[11px] font-mono font-bold text-slate-900 shrink-0">
                Band: {bandIdInput.trim()}
              </span>
            )}
          </div>

          {/* Filter by NFC Status (Written or Not) */}
          <div className="flex items-center gap-6 border-b border-slate-100 text-xs overflow-x-auto">
            {[
              { id: 'all' as const, label: `All (${statusCounts.all})` },
              { id: 'pending_nfc' as const, label: `Not Written (${statusCounts.notWritten})` },
              { id: 'complete_nfc' as const, label: `Written (${statusCounts.written})` },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setStatusFilter(tab.id)}
                className={cn(
                  'pb-2.5 -mb-px whitespace-nowrap transition-colors cursor-pointer',
                  statusFilter === tab.id
                    ? 'border-b-2 border-slate-900 text-slate-900 font-bold'
                    : 'text-slate-400 font-medium hover:text-slate-700'
                )}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Search + Day Filter & Sort */}
          <div className="space-y-2">
            <div className="relative">
              <Search className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search guest, tour, or #ID..."
                className="w-full bg-[#F4F5F7] rounded-full pl-10 pr-3.5 py-2.5 text-xs text-slate-900 outline-none focus:ring-2 focus:ring-primary/20"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="relative flex items-center bg-[#F4F5F7] rounded-full px-3 py-2">
                <Calendar className="h-3.5 w-3.5 text-slate-400 mr-1.5 shrink-0" />
                <select
                  value={dayFilter}
                  onChange={(e) => setDayFilter(e.target.value)}
                  className="w-full bg-transparent text-xs font-semibold text-slate-700 outline-none cursor-pointer"
                >
                  <option value="all">All Days</option>
                  {availableDays.map((day) => (
                    <option key={day} value={day}>
                      {day}
                    </option>
                  ))}
                </select>
              </div>

              <select
                value={sortMode}
                onChange={(e) => setSortMode(e.target.value as any)}
                className="bg-[#F4F5F7] rounded-full px-3.5 py-2 text-xs font-semibold text-slate-700 outline-none cursor-pointer"
              >
                <option value="day_desc">Sort: Day (Newest)</option>
                <option value="day_asc">Sort: Day (Oldest)</option>
                <option value="nfc_pending_first">Sort: Not Written First</option>
              </select>
            </div>
          </div>

          {/* Booking Rows Sorted by Day */}
          {matchingBookings.length === 0 ? (
            <div className="bg-[#F4F5F7] rounded-[18px] py-8 px-4 text-center text-xs text-slate-500">
              No bookings match this filter.
            </div>
          ) : (
            <div className="space-y-2">
              {matchingBookings.map(({ booking: b, summary: sum }, idx) => {
                const currentDay = (b.date || '').slice(0, 10);
                const prevDay =
                  idx > 0 ? (matchingBookings[idx - 1].booking.date || '').slice(0, 10) : '';
                const showDayHeader = currentDay && currentDay !== prevDay;
                const isWritten = sum.written >= sum.required;

                return (
                  <React.Fragment key={b.id}>
                    {showDayHeader && (
                      <div className="pt-2 pb-0.5 px-1 flex items-center justify-between text-[11px] font-bold text-slate-400 uppercase tracking-wider">
                        <span>{currentDay}</span>
                      </div>
                    )}
                    <div
                      onClick={() => {
                        setSelectedBookingId(b.id);
                        setWrittenSuccess(null);
                        setFeedback(null);
                      }}
                      className="rounded-[18px] bg-[#F4F5F7] hover:bg-slate-200/70 p-3.5 flex items-center justify-between gap-3 transition-colors cursor-pointer"
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-bold text-slate-900 truncate">
                            {b.customerData.fullName}
                          </span>
                          <span className="font-mono text-[11px] text-slate-500 shrink-0">
                            #{b.id.slice(-6).toUpperCase()}
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-500 truncate">{b.tourTitle}</p>
                        <div className="flex flex-wrap items-center gap-2 pt-0.5 text-[11px]">
                          <span className="font-semibold text-slate-700">
                            {sum.required} {sum.required === 1 ? 'band' : 'bands'}
                          </span>
                          <span
                            className={cn(
                              'px-2 py-0.5 rounded-full font-semibold',
                              isWritten
                                ? 'bg-emerald-100 text-emerald-800'
                                : sum.written > 0
                                ? 'bg-amber-100 text-amber-800'
                                : 'bg-white text-slate-600'
                            )}
                          >
                            {isWritten
                              ? `Written (${sum.written}/${sum.required})`
                              : sum.written > 0
                              ? `${sum.written}/${sum.required} Written`
                              : `Not Written (0/${sum.required})`}
                          </span>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedBookingId(b.id);
                          setWrittenSuccess(null);
                          setFeedback(null);
                        }}
                        className={cn(
                          'px-3.5 py-2 rounded-full text-xs font-semibold flex items-center gap-1 shrink-0 cursor-pointer transition-colors',
                          isWritten
                            ? 'bg-white text-slate-900 hover:bg-slate-100'
                            : 'bg-primary text-white hover:bg-primary-hover'
                        )}
                      >
                        <span>Detail</span>
                        <ArrowRight className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </React.Fragment>
                );
              })}
            </div>
          )}
        </section>
      ) : (
        /* ==================== VIEW 2: BOOKING DETAILS & WRITE ONE BY ONE ==================== */
        <>
          {!focusedBookingOnly && (
            <div className="px-1">
              <button
                type="button"
                onClick={() => {
                  setSelectedBookingId('');
                  setWrittenSuccess(null);
                  setFeedback(null);
                }}
                className="rounded-full bg-white border border-slate-200/80 px-3.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>Booking List</span>
              </button>
            </div>
          )}

          {/* COMPACT BOOKING HEADER + GUEST BAND SWITCHER */}
          <section className="bg-white rounded-[22px] border border-[#EEF2F6] p-4 space-y-3 shadow-2xs">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h2 className="text-base font-bold text-[#0F172A] truncate">
                    {selectedBooking.customerData.fullName}
                  </h2>
                  <span className="font-mono text-xs text-[#64748B] shrink-0">
                    #{selectedBooking.id.slice(-6).toUpperCase()}
                  </span>
                </div>
                <p className="text-xs text-[#64748B] truncate mt-0.5">
                  {selectedBooking.tourTitle} · {selectedBooking.date}
                </p>
              </div>

              {nfcSummary && (
                <span
                  className={cn(
                    'px-2.5 py-1 rounded-full text-xs font-semibold shrink-0 tabular-nums',
                    nfcSummary.written >= nfcSummary.required
                      ? 'bg-emerald-100 text-emerald-800'
                      : 'bg-[#FDF4EF] text-[#C2410C]'
                  )}
                >
                  {nfcSummary.written}/{nfcSummary.required} Written
                </span>
              )}
            </div>

            {/* Compact Horizontal Guest Band Selector */}
            {nfcSummary && (
              <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-[#EEF2F6]">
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
                        'px-3 py-1.5 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer',
                        isActive
                          ? 'bg-[#0F172A] text-white'
                          : slot.written
                          ? 'bg-emerald-50 text-emerald-800 border border-emerald-200/80 hover:bg-emerald-100/70'
                          : 'bg-[#F8FAFC] text-[#475569] border border-[#E2E8F0] hover:bg-slate-100'
                      )}
                    >
                      {slot.written ? (
                        <Check className="h-3 w-3 shrink-0" />
                      ) : (
                        <span className="text-[11px] opacity-75">{slot.slotIndex}.</span>
                      )}
                      <span>{slot.label}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          {/* SINGLE-SCREEN SIMPLIFIED WRITER: (1) TOUR & ACTIVITIES + (2) CASHLESS COINS + (3) PAIR BAND */}
          {currentSlot && nfcSummary && (
            <section className="bg-white rounded-[22px] border border-[#EEF2F6] p-4 sm:p-5 space-y-4 shadow-2xs">
              {/* STEP 1: INCLUDED TOUR & ACTIVITIES TO WRITE */}
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="h-5 w-5 rounded-full bg-[#FDF4EF] text-[#C2410C] text-[11px] font-bold flex items-center justify-center shrink-0">
                      1
                    </span>
                    <h3 className="text-xs font-bold uppercase tracking-wider text-[#0F172A]">
                      Tour &amp; Activities to Write
                    </h3>
                  </div>
                  {catalogProducts.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowOptionalExtras((v) => !v)}
                      className="text-[11px] font-semibold text-[#C2410C] hover:text-[#9A3412] inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Plus className={cn('h-3 w-3 transition-transform', showOptionalExtras && 'rotate-45')} />
                      <span>{showOptionalExtras ? 'Close Extra' : 'Add Extra'}</span>
                    </button>
                  )}
                </div>

                <div className="rounded-2xl bg-[#F8FAFC] border border-[#EEF2F6] p-3 space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2 min-w-0">
                      <Ticket className="h-3.5 w-3.5 text-[#C2410C] shrink-0" />
                      <span className="font-semibold text-[#0F172A] truncate">
                        {selectedBooking.tourTitle}
                      </span>
                    </div>
                    <span className="text-[11px] font-semibold text-emerald-700 shrink-0">
                      Included
                    </span>
                  </div>

                  <div className="flex flex-wrap gap-1.5 pt-1">
                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-[#E2E8F0] text-[11px] font-medium text-[#334155]">
                      <Ship className="h-3 w-3 text-[#C2410C]" />
                      Boat Departure &amp; Return
                    </span>
                    {currentBandEntitlements.map((ent) => (
                      <span
                        key={ent.id}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-[#E2E8F0] text-[11px] font-medium text-[#334155]"
                      >
                        <Check className="h-3 w-3 text-emerald-600 shrink-0" />
                        <span className="truncate max-w-[200px]">{ent.name}</span>
                      </span>
                    ))}
                  </div>

                  {showOptionalExtras && catalogProducts.length > 0 && (
                    <div className="pt-2.5 mt-2 border-t border-[#E2E8F0] flex items-center gap-2">
                      <select
                        value={selectedCatalogId}
                        onChange={(e) => setSelectedCatalogId(e.target.value)}
                        className="flex-1 bg-white border border-[#E2E8F0] rounded-xl px-3 py-2 text-xs text-[#0F172A] outline-none focus:border-[#C2410C]"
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
                        className="px-3.5 py-2 rounded-xl bg-[#0F172A] hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer disabled:opacity-50 shrink-0"
                      >
                        {isSavingItem ? '...' : '+ Add'}
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {/* STEP 2: CASHLESS COINS FOR ON-LOCATION SPEND (ALWAYS VISIBLE) */}
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="h-5 w-5 rounded-full bg-[#FDF4EF] text-[#C2410C] text-[11px] font-bold flex items-center justify-center shrink-0">
                      2
                    </span>
                    <h3 className="text-xs font-bold uppercase tracking-wider text-[#0F172A]">
                      Cashless Coins (On-Location Spend)
                    </h3>
                  </div>
                  <span className="text-[11px] text-[#64748B] font-medium">
                    1 Coin = Rp 1.000
                  </span>
                </div>

                <div className="rounded-2xl bg-[#F8FAFC] border border-[#EEF2F6] p-3.5 space-y-3">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-[#64748B] flex items-center gap-1.5">
                      <Coins className="h-3.5 w-3.5 text-[#C2410C]" />
                      Current on band:{' '}
                      <strong className="text-[#0F172A]">
                        {currentBandPoints.toLocaleString()} Coins
                      </strong>
                    </span>
                    {pointsToAdd > 0 && (
                      <span className="font-bold text-[#C2410C]">
                        +{pointsToAdd.toLocaleString()} ({formatPrice(pointsToAdd * 1000)})
                      </span>
                    )}
                  </div>

                  {/* 1-Tap Coin Packs */}
                  <div className="grid grid-cols-5 gap-1.5">
                    {[
                      { val: 0, label: '0', sub: 'Tour only' },
                      { val: 100, label: '+100', sub: '100k' },
                      { val: 250, label: '+250', sub: '250k' },
                      { val: 500, label: '+500', sub: '500k' },
                      { val: 1000, label: '+1.000', sub: '1M' },
                    ].map((pack) => {
                      const active = pointsToAdd === pack.val;
                      return (
                        <button
                          key={pack.val}
                          type="button"
                          onClick={() => setPointsToAdd(pack.val)}
                          className={cn(
                            'py-2 px-1 rounded-xl border text-center transition-colors cursor-pointer',
                            active
                              ? 'bg-[#0F172A] text-white border-[#0F172A]'
                              : 'bg-white text-[#0F172A] border-[#E2E8F0] hover:border-slate-300'
                          )}
                        >
                          <span className="text-xs font-bold block">{pack.label}</span>
                          <span
                            className={cn(
                              'text-[10px] block',
                              active ? 'text-slate-300' : 'text-[#64748B]'
                            )}
                          >
                            {pack.sub}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {/* Custom Coin Input + Payment Method when Coins > 0 */}
                  <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                    <div className="relative flex-1">
                      <input
                        type="number"
                        min={0}
                        step={10}
                        value={pointsToAdd || ''}
                        onChange={(e) =>
                          setPointsToAdd(Math.max(0, Math.round(Number(e.target.value) || 0)))
                        }
                        placeholder="Custom coins (0 for none)"
                        className="w-full rounded-xl border border-[#E2E8F0] bg-white px-3 py-2 pr-14 text-xs font-semibold text-[#0F172A] outline-none focus:border-[#C2410C]"
                      />
                      <span className="text-[11px] text-[#64748B] absolute right-3 top-1/2 -translate-y-1/2">
                        coins
                      </span>
                    </div>

                    {pointsToAdd > 0 && (
                      <div className="flex items-center gap-1">
                        {(['Cash', 'QRIS', 'Card', 'Prepaid'] as const).map((pm) => (
                          <button
                            key={pm}
                            type="button"
                            onClick={() => setCoinPaymentMethod(pm)}
                            className={cn(
                              'px-2.5 py-2 rounded-xl text-[11px] font-semibold border cursor-pointer transition-colors',
                              coinPaymentMethod === pm
                                ? 'bg-[#FDF4EF] text-[#C2410C] border-[#C2410C]'
                                : 'bg-white text-[#475569] border-[#E2E8F0] hover:bg-slate-50'
                            )}
                          >
                            {pm}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  {pointsToAdd > 0 && (
                    <div className="text-[11px] text-[#475569] flex items-center justify-between pt-1 border-t border-[#E2E8F0]">
                      <span>
                        New balance after write:{' '}
                        <strong className="text-[#0F172A]">
                          {(currentBandPoints + pointsToAdd).toLocaleString()} Coins
                        </strong>
                      </span>
                      <span className="text-emerald-700 font-semibold">
                        Syncs to Accounting ({coinPaymentMethod})
                      </span>
                    </div>
                  )}
                </div>
              </div>

              {/* STEP 3: TAP / PAIR PHYSICAL WRISTBAND */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="h-5 w-5 rounded-full bg-[#FDF4EF] text-[#C2410C] text-[11px] font-bold flex items-center justify-center shrink-0">
                      3
                    </span>
                    <h3 className="text-xs font-bold uppercase tracking-wider text-[#0F172A]">
                      Pair Band · {currentSlot.label}
                    </h3>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setShowQrModal(true)}
                      className="h-8 w-8 rounded-full bg-[#F8FAFC] border border-[#E2E8F0] hover:bg-slate-100 text-[#475569] flex items-center justify-center cursor-pointer"
                      title="Show QR Pass"
                    >
                      <QrCode className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={isScanningBandUid}
                      onClick={handleScanBandIdOnly}
                      className="rounded-full bg-[#F8FAFC] border border-[#E2E8F0] hover:bg-slate-100 px-3 py-1.5 text-xs font-semibold text-[#0F172A] flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      {isScanningBandUid ? (
                        <RefreshCw className="h-3.5 w-3.5 animate-spin text-[#C2410C]" />
                      ) : (
                        <ScanLine className="h-3.5 w-3.5 text-[#C2410C]" />
                      )}
                      <span>{isScanningBandUid ? 'Tap Band...' : 'Scan ID'}</span>
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <div className="relative">
                    <Usb className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      ref={bandInputRef}
                      type="text"
                      value={bandIdInput}
                      onChange={(e) => setBandIdInput(e.target.value.toUpperCase())}
                      placeholder="Scan or type Band ID (e.g. 1001)"
                      className="w-full bg-[#F8FAFC] border border-[#E2E8F0] rounded-xl pl-9 pr-3 py-2.5 text-xs font-mono font-semibold text-[#0F172A] outline-none focus:border-[#C2410C] focus:bg-white"
                    />
                  </div>

                  {stockOptions.length > 0 && (
                    <select
                      value={
                        stockOptions.some((o) => o.band.bandId === bandIdInput.trim().toUpperCase())
                          ? bandIdInput.trim().toUpperCase()
                          : ''
                      }
                      onChange={(e) => {
                        if (e.target.value) setBandIdInput(e.target.value);
                      }}
                      className="w-full bg-[#F8FAFC] border border-[#E2E8F0] rounded-xl px-3 py-2.5 text-xs font-medium text-[#334155] outline-none focus:border-[#C2410C]"
                    >
                      <option value="">Pick from Band Stock ({stockOptions.length})...</option>
                      {stockOptions.map(({ band, activeOn }) => (
                        <option key={band.id} value={band.bandId}>
                          {band.bandId}
                          {activeOn ? ` · In use (${activeOn.guestName})` : ' · Ready'}
                        </option>
                      ))}
                    </select>
                  )}
                </div>

                {/* PRIMARY WRITE CTA */}
                <div className="pt-1 space-y-2">
                  {isWriting ? (
                    <button
                      type="button"
                      onClick={() => {
                        writeAbortRef.current?.abort();
                        writeAbortRef.current = null;
                        setIsWriting(false);
                      }}
                      className="w-full flex items-center justify-center gap-2 py-3.5 px-5 rounded-full bg-rose-600 hover:bg-rose-700 text-white text-sm font-bold cursor-pointer"
                    >
                      <RefreshCw className="h-4 w-4 animate-spin" />
                      <span>Hold Band to Phone... Cancel</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={handleWebNfcWrite}
                      className="w-full flex items-center justify-center gap-2 py-3.5 px-5 rounded-full bg-[#C2410C] hover:bg-[#9A3412] text-white text-sm font-bold cursor-pointer transition-colors"
                    >
                      <Radio className="h-4 w-4" />
                      <span>
                        {capabilities.supportsWebNfc
                          ? `Write Band ${currentSlot.slotIndex}/${nfcSummary.required}`
                          : `Save Band ${currentSlot.slotIndex}/${nfcSummary.required}`}
                        {pointsToAdd > 0
                          ? ` · Tour + ${pointsToAdd.toLocaleString()} Coins`
                          : ' · Tour & Activities'}
                      </span>
                    </button>
                  )}

                  {capabilities.supportsWebNfc && !isWriting && bandIdInput.trim() && (
                    <button
                      type="button"
                      onClick={() => handleManualOrUsbBind('manual')}
                      className="w-full py-1.5 text-xs font-semibold text-[#64748B] hover:text-[#0F172A] cursor-pointer"
                    >
                      Or save Band ID ({bandIdInput.trim()}) without NFC tap
                    </button>
                  )}
                </div>
              </div>
            </section>
          )}
        </>
      )}

      {/* QR Companion Modal */}
      {showQrModal && selectedBooking && currentSlot && (
        <div
          className="fixed inset-0 z-[230] bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setShowQrModal(false)}
        >
          <div
            className="bg-white rounded-[24px] border border-slate-200 max-w-sm w-full p-5 space-y-4 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  {selectedBooking.customerData.fullName} · {currentSlot.label}
                </h3>
                <p className="text-xs text-slate-500 font-mono">{currentSlot.bandCode}</p>
              </div>
              <button
                type="button"
                onClick={() => setShowQrModal(false)}
                className="h-8 w-8 rounded-full bg-[#F4F5F7] text-slate-500 hover:text-slate-900 flex items-center justify-center cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="bg-[#F4F5F7] rounded-[18px] p-5 flex justify-center">
              <div className="bg-white p-3 rounded-xl">
                <QRCode value={targetWriteUrl} size={180} />
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
