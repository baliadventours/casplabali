import { useState, useEffect, useMemo, useRef } from "react";
import { Link } from "react-router-dom";
import { db, auth } from "../../lib/firebase";
import { updateDoc, deleteDoc, doc, serverTimestamp, getDoc, collection, addDoc } from "firebase/firestore";
import { Booking, UserProfile, Guide, BookingLog, CommunicationSettings, Tour } from "../../types";
import * as Icons from "lucide-react";
import { 
  format, 
  parseISO, 
  addDays, 
  isToday, 
  startOfMonth, 
  endOfMonth, 
  eachDayOfInterval, 
  startOfWeek, 
  endOfWeek, 
  addMonths, 
  isSameMonth, 
  isSameDay, 
  subMonths 
} from "date-fns";
import { cn, formatPrice } from "../../lib/utils";
import { sendCustomWhatsApp, generateBookingMessage } from "../../lib/whatsappService";
import { sendBookingEmail } from "../../lib/emailService";
import {
  calculateBandRevenueShare,
  issueRfidAndSyncBookingToLedger,
  normalizeBookingSourceLabel,
  resolveCustomerIdFromBooking,
  releaseInventoryForBooking,
} from "../../plugins/PluginContext";
import {
  classifyWebNfcError,
  normalizeTagUid,
  toWebNdefWritePayload,
} from "../../lib/nfcEngine";
import ManualBookingModal from "./ManualBookingModal";
import OtaImportModal from "./OtaImportModal";
import RfidBookingDetailModal from "./RfidBookingDetailModal";
import RfidHardwareWriterModal from "./RfidHardwareWriterModal";
import NfcWriteView from "./NfcWriteView";
import NfcReadView from "./NfcReadView";
import { buildGuestWristbandSlots, getBookingNfcSummary, GuestWristbandSlot, StoredWristbandDoc } from "./nfcHubHelpers";
import QRCode from "react-qr-code";
import BandRefillModal from "./BandRefillModal";
import BandReturnCleanModal from "./BandReturnCleanModal";
import { canDirectDelete, canRedeemBand, NormalizedRole, normalizeRole } from "../../lib/rbac";
import { logSystemEvent } from "../../lib/systemLogger";
import { evaluateBandRecognition } from "../../lib/commissionEngine";
import EntitySearchCombobox, { EntitySearchOption } from "./EntitySearchCombobox";

interface BookingManagerProps {
  setGlobalSelectedBooking: (booking: Booking | null) => void;
  setOriginalBooking: (booking: Booking | null) => void;
  setIsBookingDetailOpen: (open: boolean) => void;
  setAssignBooking: (booking: Booking | null) => void;
  setIsAssignOpen: (open: boolean) => void;
  handlePrintManifest: (booking: Booking) => void;
  updateBookingStatus: (id: string, status: any) => Promise<void>;
  handleDeleteBooking: (id: string) => Promise<void>;
  allGuides: Guide[];
  currentUserProfile: UserProfile | null;
  bookings: Booking[];
  wristbands?: StoredWristbandDoc[];
  initialView?: 'list' | 'daily' | 'calendar';
  initialNfcFilter?: 'all' | 'written' | 'not_written';
  initialNfcFilterToken?: number;
  initialWriteBookingId?: string;
  initialPhysicalBandId?: string;
  onClearInitialWrite?: () => void;
  onClearPhysicalBandId?: () => void;
  tours?: Tour[];
  commSettings?: any;
  effectiveRole?: NormalizedRole;
}

export default function BookingManager({
  setGlobalSelectedBooking,
  setOriginalBooking,
  setIsBookingDetailOpen,
  setAssignBooking,
  setIsAssignOpen,
  handlePrintManifest,
  updateBookingStatus,
  handleDeleteBooking,
  allGuides = [],
  currentUserProfile,
  bookings = [],
  wristbands = [],
  initialView = 'list',
  initialNfcFilter,
  initialNfcFilterToken,
  initialWriteBookingId,
  initialPhysicalBandId,
  onClearInitialWrite,
  onClearPhysicalBandId,
  tours = [],
  commSettings,
  effectiveRole,
}: BookingManagerProps) {
  const resolvedRole: NormalizedRole =
    effectiveRole || normalizeRole(currentUserProfile?.role, currentUserProfile?.email);
  const isFieldRedeemOnly = resolvedRole === 'field' || resolvedRole === 'tour_operation';
  const canRedeemHere = canRedeemBand(resolvedRole);
  const canWriteOrBook = !isFieldRedeemOnly && resolvedRole !== 'accounting';

  // Navigation & Display Toggles — Sleek Table is the default view
  const [viewMode, setViewMode] = useState<'cards' | 'list' | 'daily' | 'calendar'>(() => {
    if (initialView === 'calendar') return 'calendar';
    if (initialView === 'daily') return 'daily';
    const saved = localStorage.getItem("booking_manager_view_mode_v3");
    if (saved === 'cards' || saved === 'list' || saved === 'daily' || saved === 'calendar') {
      return saved;
    }
    return 'list';
  });

  useEffect(() => {
    localStorage.setItem("booking_manager_view_mode_v3", viewMode);
  }, [viewMode]);
  const [searchQuery, setSearchQuery] = useState("");

  // Simplified Quick Modals (Single-page operations)
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [selectedRfidBooking, setSelectedRfidBooking] = useState<Booking | null>(null);
  const [isRfidModalOpen, setIsRfidModalOpen] = useState(false);
  const [hardwareWriteBooking, setHardwareWriteBooking] = useState<Booking | null>(null);
  const [isHardwareWriterOpen, setIsHardwareWriterOpen] = useState(false);
  const [writerModalBooking, setWriterModalBooking] = useState<Booking | null>(null);
  const [qrPassBooking, setQrPassBooking] = useState<Booking | null>(null);
  const [checkoutBandTarget, setCheckoutBandTarget] = useState<StoredWristbandDoc | null>(null);
  const [refillModalBooking, setRefillModalBooking] = useState<{
    booking: Booking;
    slotIndex: number;
  } | null>(null);
  const [readerModalState, setReaderModalState] = useState<{
    booking: Booking;
    slotIndex?: number;
    suffix?: string;
    uid?: string;
  } | null>(null);
  
  // High-performance Pagination (Critical for 1000 Bookings/Day)
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);

  // Time-frame filters: default to All Dates unless Calendar or explicit date filter is chosen
  const [selectedYear, setSelectedYear] = useState<string>("all");
  const [selectedMonth, setSelectedMonth] = useState<string>("all");
  const [selectedDay, setSelectedDay] = useState<string>("all");
  const [dateFilterType, setDateFilterType] = useState<'tour' | 'booked'>('tour'); // Filter by departure date or booking creation date
  const [customRange, setCustomRange] = useState<{ start: string; end: string }>({ start: "", end: "" });
  const [quickShortcut, setQuickShortcut] = useState<string>("all");

  // Grid/Data filters
  const [filterStatus, setFilterStatus] = useState<string>("all");
  const [filterGuideState, setFilterGuideState] = useState<string>("all"); // 'all', 'assigned', 'unassigned'
  const [filterSource, setFilterSource] = useState<string>("all");
  const [filterTourId, setFilterTourId] = useState<string>("all");
  const [filterNfcStatus, setFilterNfcStatus] = useState<'all' | 'written' | 'not_written'>(
    initialNfcFilter || 'all'
  );
  const [showAdvancedFilters, setShowAdvancedFilters] = useState(false);

  const tourFilterOptions = useMemo<EntitySearchOption[]>(
    () => [
      { id: 'all', label: 'All Tours', category: 'Filter' },
      ...tours.map((t) => ({
        id: t.id,
        label: t.title,
        category: t.supplierName || 'Tour',
        sublabel: [t.location, t.duration].filter(Boolean).join(' · ') || undefined,
        keywords: `${t.title} ${t.location || ''} ${t.supplierName || ''}`,
      })),
    ],
    [tours]
  );

  // Sync external Pending-Write filter triggers (e.g. topbar "+ Write", Dashboard "Today Task", or Band Stock handoff)
  useEffect(() => {
    if (!initialNfcFilterToken) return;
    if (initialNfcFilter) {
      setViewMode((prev) => (prev === 'list' ? 'list' : 'cards'));
      setFilterNfcStatus(initialNfcFilter);
    }
  }, [initialNfcFilterToken, initialNfcFilter]);

  // Auto-open inline NFC Write modal when navigated directly from Dashboard Today Task
  useEffect(() => {
    if (!initialWriteBookingId) return;
    const target = bookings.find((b) => b.id === initialWriteBookingId);
    if (target) {
      setWriterModalBooking(target);
      onClearInitialWrite?.();
    }
  }, [initialWriteBookingId, bookings, onClearInitialWrite]);

  // Multi-Select States for bulk updates
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulkGuide, setBulkGuide] = useState<string>("");
  const [isBulkProcessing, setIsBulkProcessing] = useState(false);

  // Loading indicator for row level async operations
  const [savingRowId, setSavingRowId] = useState<string | null>(null);
  const [, setCurrencyTick] = useState(0);

  // Direct Single-Click NFC Write state (Booking List inline writer bar)
  const [nfcTargetBooking, setNfcTargetBooking] = useState<Booking | null>(null);
  const [nfcBannerState, setNfcBannerState] = useState<{
    status: 'listening_web_nfc' | 'usb_ready' | 'success' | 'error';
    title: string;
    message: string;
  } | null>(null);
  const [nfcUsbInput, setNfcUsbInput] = useState('');
  const [isCommittingNfc, setIsCommittingNfc] = useState(false);
  const nfcAbortRef = useRef<AbortController | null>(null);
  const nfcUsbInputRef = useRef<HTMLInputElement | null>(null);

  const [nfcBannerSlot, setNfcBannerSlot] = useState<GuestWristbandSlot | null>(null);

  const isBookingNfcWritten = (b: Booking) => getBookingNfcSummary(b, wristbands).state === 'complete';

  useEffect(() => {
    return () => {
      nfcAbortRef.current?.abort();
    };
  }, []);

  // Sync state with prop updates & global currency setting changes
  useEffect(() => {
    if (initialView === 'calendar' || initialView === 'daily') {
      setViewMode(initialView);
    }
  }, [initialView]);

  useEffect(() => {
    const onCurrChange = () => setCurrencyTick((n) => n + 1);
    window.addEventListener('site-currency-changed', onCurrChange);
    return () => window.removeEventListener('site-currency-changed', onCurrChange);
  }, []);

  // Guides scoped by supplier permission rules
  const guides = useMemo(() => {
    if (currentUserProfile?.role === 'supplier') {
      return allGuides.filter(g => g.supplierId === currentUserProfile.uid);
    }
    return allGuides;
  }, [allGuides, currentUserProfile]);

  // Dynamically compile available tours list from bookings list + prop tours list
  const tourOptions = useMemo(() => {
    const optionsMap = new Map<string, string>();
    
    // Add official tours list if provided
    if (tours && tours.length > 0) {
      tours.forEach(t => {
        if (t.id && t.title) {
          optionsMap.set(t.id, t.title);
        }
      });
    }
    
    // Supplement from existing bookings to ensure old/custom tours can be filtered as well
    bookings.forEach(b => {
      if (b.tourId && b.tourTitle) {
        optionsMap.set(b.tourId, b.tourTitle);
      } else if (b.tourTitle) {
        optionsMap.set(b.tourTitle, b.tourTitle);
      }
    });

    return Array.from(optionsMap.entries())
      .map(([id, title]) => ({ id, title }))
      .sort((a, b) => a.title.localeCompare(b.title));
  }, [tours, bookings]);

  // Dynamically build years options based on actual bookings data + default list
  const yearOptions = useMemo(() => {
    const years = new Set<string>();
    const currentYear = new Date().getFullYear();
    years.add((currentYear - 1).toString());
    years.add(currentYear.toString());
    years.add((currentYear + 1).toString());
    
    bookings.forEach(b => {
      if (b.date) {
        const yr = b.date.split('-')[0];
        if (yr && yr.length === 4) years.add(yr);
      }
    });
    return Array.from(years).sort().reverse();
  }, [bookings]);

  // Stage 1: Apply role/tour/status/guide/date/search filters BEFORE channel tabs & NFC filter
  const bookingsBeforeSourceFilter = useMemo(() => {
    const todayStr = format(new Date(), 'yyyy-MM-dd');
    const tomorrowStr = format(addDays(new Date(), 1), 'yyyy-MM-dd');
    const monthStartStr = format(startOfMonth(new Date()), 'yyyy-MM-dd');
    const monthEndStr = format(endOfMonth(new Date()), 'yyyy-MM-dd');

    return bookings
      .filter(b => {
        if (currentUserProfile?.role === 'supplier' || resolvedRole === 'supplier') {
          return b.supplierId === currentUserProfile?.uid;
        }
        return true;
      })
      .filter(b => {
        if (filterTourId !== 'all') {
          return b.tourId === filterTourId || b.tourTitle === filterTourId;
        }
        return true;
      })
      .filter(b => {
        if (filterStatus !== 'all' && b.status !== filterStatus) return false;
        return true;
      })
      .filter(b => {
        if (filterGuideState === 'assigned') return !!b.assignedGuideId;
        if (filterGuideState === 'unassigned') return b.status !== 'cancelled' && !b.assignedGuideId;
        return true;
      })
      .filter(b => {
        let targetDateStr = b.date;

        if (dateFilterType === 'booked') {
          try {
            if (b.createdAt) {
              const createdDate = typeof b.createdAt === 'string'
                ? parseISO(b.createdAt)
                : (b.createdAt.toDate ? b.createdAt.toDate() : new Date(b.createdAt));
              targetDateStr = format(createdDate, 'yyyy-MM-dd');
            }
          } catch (e) {
            targetDateStr = b.date;
          }
        }

        if (!targetDateStr) return false;

        if (quickShortcut !== 'all') {
          if (quickShortcut === 'today') return targetDateStr === todayStr;
          if (quickShortcut === 'tomorrow') return targetDateStr === tomorrowStr;
          if (quickShortcut === 'this_week') {
            const weekStart = format(startOfWeek(new Date(), { weekStartsOn: 1 }), 'yyyy-MM-dd');
            const weekEnd = format(endOfWeek(new Date(), { weekStartsOn: 1 }), 'yyyy-MM-dd');
            return targetDateStr >= weekStart && targetDateStr <= weekEnd;
          }
          if (quickShortcut === 'this_month') return targetDateStr >= monthStartStr && targetDateStr <= monthEndStr;
        }

        if (customRange.start && customRange.end) {
          return targetDateStr >= customRange.start && targetDateStr <= customRange.end;
        } else if (customRange.start) {
          return targetDateStr >= customRange.start;
        } else if (customRange.end) {
          return targetDateStr <= customRange.end;
        }

        if (selectedYear !== 'all' || selectedMonth !== 'all' || selectedDay !== 'all') {
          const dateParts = targetDateStr.split('-');
          if (dateParts.length < 3) return false;
          const [yr, mo, dy] = dateParts;

          if (selectedYear !== 'all' && yr !== selectedYear) return false;
          if (selectedMonth !== 'all' && mo !== selectedMonth) return false;
          if (selectedDay !== 'all' && dy !== selectedDay) return false;
        }

        return true;
      })
      .filter(b => {
        if (!searchQuery.trim()) return true;
        const q = searchQuery.toLowerCase().trim();
        const normSource = normalizeBookingSourceLabel(b.bookingSource, b.paymentMethod).toLowerCase();
        const matchesBand = wristbands.some(
          (w) =>
            w.bookingId === b.id &&
            (
              (w.uid || '').toLowerCase().includes(q) ||
              (w.bandCode || '').toLowerCase().includes(q) ||
              (w.guestName || '').toLowerCase().includes(q)
            )
        );
        return (
          matchesBand ||
          b.id.toLowerCase().includes(q) ||
          (b.paymentId || "").toLowerCase().includes(q) ||
          b.customerData.fullName.toLowerCase().includes(q) ||
          b.customerData.email.toLowerCase().includes(q) ||
          (b.customerData.phone || "").toLowerCase().includes(q) ||
          (b.customerData.pickupAddress || "").toLowerCase().includes(q) ||
          (b.tourTitle || "").toLowerCase().includes(q) ||
          (b.packageName || "").toLowerCase().includes(q) ||
          (b.assignedGuideName || "").toLowerCase().includes(q) ||
          (b.agentName || "").toLowerCase().includes(q) ||
          (b.internalNotes || "").toLowerCase().includes(q) ||
          normSource.includes(q)
        );
      });
  }, [bookings, wristbands, filterStatus, filterGuideState, dateFilterType, selectedYear, selectedMonth, selectedDay, quickShortcut, customRange, searchQuery, currentUserProfile, resolvedRole, filterTourId]);

  // Computed real-time channel counts for header tabs (aligned with current non-channel/non-NFC filters)
  const channelCounts = useMemo(() => {
    let direct = 0;
    let ota = 0;
    let agent = 0;
    let walkin = 0;

    bookingsBeforeSourceFilter.forEach(b => {
      const norm = normalizeBookingSourceLabel(b.bookingSource, b.paymentMethod);
      if (norm === 'Direct Website' || norm === 'Direct') direct++;
      else if (norm.startsWith('OTA') || /viator|getyourguide|gyg|klook|airbnb|expedia/i.test(b.bookingSource || '')) ota++;
      else if (norm.startsWith('Agent') || /agent/i.test(b.bookingSource || '')) agent++;
      else if (norm.includes('Walk-In') || norm.includes('Offline') || /pos|walkin|counter/i.test(b.bookingSource || '') || /pos|counter|cash/i.test(b.paymentMethod || '')) walkin++;
      else direct++;
    });

    return { direct, ota, agent, walkin, total: bookingsBeforeSourceFilter.length };
  }, [bookingsBeforeSourceFilter]);

  // Stage 2: Apply channel tab filter BEFORE NFC Written/Unwritten filter so KPI summary stays stable
  const bookingsBeforeNfcFilter = useMemo(() => {
    return bookingsBeforeSourceFilter.filter(b => {
      if (filterSource === 'all') return true;
      const norm = normalizeBookingSourceLabel(b.bookingSource, b.paymentMethod);
      if (filterSource === 'Direct') {
        return norm === 'Direct Website' || norm === 'Direct';
      }
      if (filterSource === 'OTA') {
        return norm.startsWith('OTA') || /viator|getyourguide|gyg|klook|airbnb|expedia/i.test(b.bookingSource || '');
      }
      if (filterSource === 'Agent') {
        return norm.startsWith('Agent') || /agent/i.test(b.bookingSource || '');
      }
      if (filterSource === 'WalkIn') {
        return norm.includes('Walk-In') || norm.includes('Offline') || /pos|walkin|counter/i.test(b.bookingSource || '') || /pos|counter|cash/i.test(b.paymentMethod || '');
      }
      return norm === filterSource || b.bookingSource === filterSource;
    });
  }, [bookingsBeforeSourceFilter, filterSource]);

  // Stage 3: Apply NFC Written/Unwritten toggle and sort for the table/cards view
  const filteredBookings = useMemo(() => {
    return bookingsBeforeNfcFilter
      .filter(b => {
        if (filterNfcStatus === 'written') return b.status !== 'cancelled' && isBookingNfcWritten(b);
        if (filterNfcStatus === 'not_written') return b.status !== 'cancelled' && !isBookingNfcWritten(b);
        return true;
      })
      .sort((a, b) => {
        return b.date.localeCompare(a.date) || (b.time || '').localeCompare(a.time || '');
      });
  }, [bookingsBeforeNfcFilter, filterNfcStatus, wristbands]);

  // Aggregate stats telemetry (Computed BEFORE filterNfcStatus so Unwritten / Written / Total stay 100% consistent)
  const stats = useMemo(() => {
    const list = bookingsBeforeNfcFilter;
    const totalCount = list.length;
    const pendingCount = list.filter(b => b.status === 'pending').length;
    const confirmedCount = list.filter(b => b.status === 'confirmed').length;
    const completedCount = list.filter(b => b.status === 'completed').length;
    const cancelledCount = list.filter(b => b.status === 'cancelled').length;
    
    const activePax = list
      .filter(b => b.status !== 'cancelled')
      .reduce((sum, b) => sum + ((b.participants?.adults || 0) + (b.participants?.children || 0)), 0);
      
    const activeRevenue = list
      .filter(b => b.status === 'confirmed' || b.status === 'completed')
      .reduce((sum, b) => sum + (b.totalAmount || 0), 0);

    let redeemedNetRevenue = 0;
    let pendingRevenue = 0;
    let redeemedBands = 0;
    let totalBands = 0;

    list
      .filter(b => b.status !== 'cancelled')
      .forEach((b) => {
        const slots = buildGuestWristbandSlots(b, wristbands);
        totalBands += slots.length;
        slots.forEach((slot) => {
          const share = calculateBandRevenueShare(b, {
            bandBookingId: slot.bandBookingId,
            bandSuffix: slot.suffix,
            slotIndex: slot.slotIndex,
            slotLabel: slot.label,
            guestType: slot.guestType,
          });
          const rec = evaluateBandRecognition(b, slot);
          if (rec.isRecognized) {
            redeemedBands += 1;
            redeemedNetRevenue += share.bandNet;
          } else {
            pendingRevenue += share.bandGross;
          }
        });
      });

    const assignedCount = list.filter(b => b.status !== 'cancelled' && b.assignedGuideId).length;
    const uncompletedActiveCount = list.filter(b => b.status !== 'cancelled' && b.status !== 'completed').length;
    const unassignedCount = uncompletedActiveCount - list.filter(b => b.status !== 'cancelled' && b.status !== 'completed' && b.assignedGuideId).length;

    const nfcWrittenCount = list.filter(b => b.status !== 'cancelled' && isBookingNfcWritten(b)).length;
    const nfcNotWrittenCount = list.filter(b => b.status !== 'cancelled' && !isBookingNfcWritten(b)).length;

    return {
      total: totalCount,
      pending: pendingCount,
      confirmed: confirmedCount,
      completed: completedCount,
      cancelled: cancelledCount,
      pax: activePax,
      revenue: activeRevenue,
      redeemedNetRevenue,
      pendingRevenue,
      redeemedBands,
      totalBands,
      assigned: assignedCount,
      unassigned: Math.max(0, unassignedCount),
      nfcWritten: nfcWrittenCount,
      nfcNotWritten: nfcNotWrittenCount,
    };
  }, [bookingsBeforeNfcFilter, wristbands]);

  // Core Pagination Renders
  const paginatedList = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filteredBookings.slice(start, start + pageSize);
  }, [filteredBookings, currentPage, pageSize]);

  const totalPages = Math.max(1, Math.ceil(filteredBookings.length / pageSize));

  // Reset pagination dynamically whenever standard filters adapt
  useEffect(() => {
    setCurrentPage(1);
    setSelectedIds([]);
  }, [filterStatus, filterGuideState, filterSource, filterNfcStatus, dateFilterType, selectedYear, selectedMonth, selectedDay, quickShortcut, customRange, searchQuery, filterTourId]);

  // Direct Single-Click NFC Write Helper (Supports Multi-Guest Bookings: 1 band per person)
  const commitQuickNfcWriteToCloud = async (
    booking: Booking,
    method: 'web_nfc' | 'usb_hid',
    uid?: string,
    slotOverride?: GuestWristbandSlot | null
  ) => {
    setIsCommittingNfc(true);
    try {
      const summary = getBookingNfcSummary(booking);
      const slot =
        slotOverride || summary.slots.find((s) => !s.written) || summary.slots[0];
      const res = await issueRfidAndSyncBookingToLedger(booking, {
        customRfidUid: uid || undefined,
        rfidWriteMethod: method,
        slotIndex: slot.slotIndex,
        slotLabel: slot.label,
        guestType: slot.guestType,
        bandSuffix: slot.suffix,
        bandBookingId: slot.bandBookingId,
        totalSlots: summary.required,
      });
      await addDoc(collection(db, 'rfid_logs'), {
        bandDocId: res.bandDocId,
        bandBookingId: res.bandBookingId,
        bandSuffix: res.bandSuffix,
        bandCode: res.bandCode,
        uid: res.rfidUid,
        customerId: res.customerId,
        bookingId: booking.id,
        slotIndex: slot.slotIndex,
        slotLabel: slot.label,
        guestName: `${booking.customerData.fullName} (${slot.label})`,
        checkpoint: method === 'web_nfc' ? 'Bookings Direct NFC (Phone)' : 'Bookings Direct NFC (USB/BT)',
        actionType: 'WRISTBAND_ENCODED',
        entitlementName: `${res.bandCode} · ${slot.label}`,
        amountDelta: 0,
        balanceAfter: res.pointsBalance,
        result: 'SUCCESS',
        timestamp: new Date().toISOString(),
        scannedBy: auth.currentUser?.email || 'Admin Booking List',
      });
      const doneNow = Math.min(summary.required, summary.written + (slot.written ? 0 : 1));
      const remainingBands = Math.max(0, summary.required - doneNow);
      setNfcBannerState({
        status: 'success',
        title: `${res.bandCode} (${slot.label}) Written (${doneNow}/${summary.required}) · ${booking.customerData.fullName}`,
        message:
          remainingBands > 0
            ? `Wristband ${res.rfidUid} synced as ${res.bandCode}. Tap "Write Next Band" to encode the remaining ${remainingBands} wristband(s).`
            : `All ${summary.required}/${summary.required} wristbands written & synced (${method === 'web_nfc' ? 'Mobile NFC' : 'USB / BT Reader'}).`,
      });
    } catch (err: any) {
      setNfcBannerState({
        status: 'error',
        title: 'Cloud Sync Failed',
        message: err?.message || 'Unable to save NFC status to Firestore.',
      });
    } finally {
      setIsCommittingNfc(false);
    }
  };

  const handleDirectNfcWrite = async (booking: Booking) => {
    nfcAbortRef.current?.abort();
    nfcAbortRef.current = null;
    setNfcBannerState(null);
    setWriterModalBooking(booking);
  };

  const handleDirectUidReadAndBind = async (booking: Booking) => {
    nfcAbortRef.current?.abort();
    const hasWebNfc =
      typeof window !== 'undefined' && 'NDEFReader' in window && window.isSecureContext;
    if (!hasWebNfc) return;

    const summary = getBookingNfcSummary(booking);
    const slot = nfcBannerSlot || summary.slots.find((s) => !s.written) || summary.slots[0];

    try {
      const controller = new AbortController();
      nfcAbortRef.current = controller;
      setNfcBannerState({
        status: 'listening_web_nfc',
        title: `Tap ${slot.bandCode} (${slot.label}) to Read UID · ${booking.customerData.fullName}`,
        message: 'Hold wristband (MIFARE 1K / F08 / NTAG) to phone NFC coil to read & link UID...',
      });
      await new Promise((r) => setTimeout(r, 120));
      const NDEFReaderClass = (window as any).NDEFReader;
      const ndef = new NDEFReaderClass();

      const serial = await new Promise<string>((resolve, reject) => {
        const onAbort = () => reject(new DOMException('Cancelled', 'AbortError'));
        controller.signal.addEventListener('abort', onAbort, { once: true });
        ndef.onreading = (ev: any) => {
          controller.signal.removeEventListener('abort', onAbort);
          const s = ev?.serialNumber ? normalizeTagUid(ev.serialNumber).colonHex : '';
          resolve(s || `NFC-${booking.id.slice(-6).toUpperCase()}-${slot.suffix}`);
        };
        ndef.onreadingerror = (ev: any) => {
          const s = ev?.serialNumber ? normalizeTagUid(ev.serialNumber).colonHex : '';
          controller.signal.removeEventListener('abort', onAbort);
          if (s) resolve(s);
          else reject(new Error('Non-NDEF UID blocked by phone OS. Use USB reader input below.'));
        };
        ndef.scan({ signal: controller.signal }).catch((e: any) => {
          controller.signal.removeEventListener('abort', onAbort);
          reject(e);
        });
      });

      controller.abort();
      await commitQuickNfcWriteToCloud(booking, 'web_nfc', serial, slot);
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        setNfcBannerState({
          status: 'error',
          title: 'UID Read Failed',
          message: err?.message || 'Unable to read UID.',
        });
      }
    } finally {
      nfcAbortRef.current = null;
    }
  };

  // Inline Quick Actions (Direct updates on Row level)
  const handleQuickStatusUpdate = async (booking: Booking, nextStatus: any) => {
    setSavingRowId(booking.id);
    try {
      const logger: BookingLog = {
        timestamp: new Date().toISOString(),
        type: 'status_change',
        message: `Status updated to ${nextStatus.toUpperCase()} via Quick Dispatch Controls`,
        userName: auth.currentUser?.displayName || auth.currentUser?.email || 'Admin'
      };
      
      await updateDoc(doc(db, 'bookings', booking.id), {
        status: nextStatus,
        updatedAt: serverTimestamp(),
        logs: [...(booking.logs || []), logger]
      });

      if (nextStatus === 'cancelled' && booking.status !== 'cancelled') {
        await releaseInventoryForBooking(booking).catch(() => {});
      }
    } catch (e) {
      console.error(e);
      alert("Error updating status inline.");
    } finally {
      setSavingRowId(null);
    }
  };

  const handleQuickAssignGuide = async (booking: Booking, guideId: string) => {
    setSavingRowId(booking.id);
    try {
      if (!guideId) {
        // Unassignment Flow
        const logger: BookingLog = {
          timestamp: new Date().toISOString(),
          type: 'assignment',
          message: `Guide unassigned via Quick Dispatch Controls`,
          userName: auth.currentUser?.displayName || auth.currentUser?.email || 'Admin'
        };
        await updateDoc(doc(db, 'bookings', booking.id), {
          assignedGuideId: null,
          assignedGuideName: null,
          assignedGuideWhatsapp: null,
          updatedAt: serverTimestamp(),
          logs: [...(booking.logs || []), logger]
        });
      } else {
        const guide = guides.find(g => g.id === guideId);
        if (guide) {
          // Trigger automatic dispatch flow (same as Admin parent method!)
          await handleTriggerGuideDispatch(booking, guide);
        }
      }
    } catch (e) {
      console.error(e);
      alert("Error assigning guide inline.");
    } finally {
      setSavingRowId(null);
    }
  };

  // Automated notification and email services trigger
  const handleTriggerGuideDispatch = async (booking: Booking, guide: Guide) => {
    // Scaffold WhatsApp messages
    let dispatchMsg = `*Tour Details Assignment*\n\n`;
    dispatchMsg += `Name of guest: ${booking.customerData.fullName}\n`;
    dispatchMsg += `No of guest: ${booking.participants.adults} Adults, ${booking.participants.children} Children\n`;
    dispatchMsg += `Pick up address: ${booking.customerData.pickupAddress || 'N/A'}\n`;
    dispatchMsg += `Guest Whatsapp Number: ${booking.customerData.phone}\n`;
    dispatchMsg += `Tour date: ${booking.date}\n`;
    dispatchMsg += `Tours: ${booking.tourTitle}\n`;
    dispatchMsg += `Package Booked: ${booking.packageName}\n`;

    if (booking.selectedAddOns && booking.selectedAddOns.length > 0) {
      dispatchMsg += `\n*Add-ons:*\n`;
      booking.selectedAddOns.forEach(addon => {
        dispatchMsg += `- ${addon.name} (x${addon.quantity})\n`;
      });
    }

    const packagedBooking = {
      ...booking,
      assignedGuideId: guide.id,
      assignedGuideName: guide.name,
      assignedGuideWhatsapp: guide.whatsapp
    };

    // Whapi Dispatch Notification to Guide
    try {
      await sendCustomWhatsApp(guide.whatsapp, dispatchMsg, packagedBooking, true, false);
    } catch (err) {
      console.warn("Guide WhatsApp auto dispatch failed:", err);
    }

    // Whapi Notification update to Guest
    try {
      const settingsSnap = await getDoc(doc(db, 'communicationSettings', 'global'));
      const settings = settingsSnap.exists() ? settingsSnap.data() as CommunicationSettings : null;
      
      let customerMsg = `*Guide Assigned*\n\nHello ${booking.customerData.fullName}, we have assigned a guide for your tour "${booking.tourTitle}" on ${booking.date}.\n\n*Your Guide:* ${guide.name}\n*Guide WhatsApp:* ${guide.whatsapp}\n\nOur guide will contact you soon for pickup details. Enjoy your trip!`;
      
      if (settings?.whatsappTemplates?.guide_assigned?.enabled) {
        const template = settings.whatsappTemplates.guide_assigned.message;
        customerMsg = generateBookingMessage(template, packagedBooking);
      }
      
      await sendCustomWhatsApp(booking.customerData.phone || '', customerMsg, packagedBooking, false, true);
    } catch (err) {
      console.warn("Guest WhatsApp auto alert failed:", err);
    }

    // Email Dispatch Alerts
    try {
      await sendBookingEmail('guide_assigned', packagedBooking);
    } catch (err) {
      console.warn("Guide auto email Dispatch alert failed:", err);
    }

    // Commit state updates to database
    const logger: BookingLog = {
      timestamp: new Date().toISOString(),
      type: 'assignment',
      message: `Guide assigned: ${guide.name} (+${guide.whatsapp})`,
      userName: auth.currentUser?.displayName || auth.currentUser?.email || 'Admin'
    };

    await updateDoc(doc(db, 'bookings', booking.id), {
      assignedGuideId: guide.id,
      assignedGuideName: guide.name,
      assignedGuideWhatsapp: guide.whatsapp,
      updatedAt: serverTimestamp(),
      logs: [...(booking.logs || []), logger]
    });
  };

  // Bulk Actions
  const handleToggleSelectAll = () => {
    const listIds = paginatedList.map(b => b.id);
    const allSelected = listIds.every(id => selectedIds.includes(id));
    
    if (allSelected) {
      setSelectedIds(prev => prev.filter(id => !listIds.includes(id)));
    } else {
      setSelectedIds(prev => {
        const next = [...prev];
        listIds.forEach(id => {
          if (!next.includes(id)) next.push(id);
        });
        return next;
      });
    }
  };

  const handleSelectRow = (id: string, e: any) => {
    e.stopPropagation();
    setSelectedIds(prev => 
      prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]
    );
  };

  const executeBulkStatusChange = async (nextStatus: 'confirmed' | 'cancelled' | 'completed' | 'pending') => {
    if (!selectedIds.length) return;
    if (!confirm(`Are you sure you want to change status to ${nextStatus.toUpperCase()} for the ${selectedIds.length} selected bookings?`)) return;

    setIsBulkProcessing(true);
    try {
      for (const id of selectedIds) {
        const b = bookings.find(x => x.id === id);
        if (b) {
          const logger: BookingLog = {
            timestamp: new Date().toISOString(),
            type: 'status_change',
            message: `Bulk status update to: ${nextStatus.toUpperCase()}`,
            userName: auth.currentUser?.displayName || auth.currentUser?.email || 'Admin'
          };
          await updateDoc(doc(db, 'bookings', id), {
            status: nextStatus,
            updatedAt: serverTimestamp(),
            logs: [...(b.logs || []), logger]
          });
          if (nextStatus === 'cancelled' && b.status !== 'cancelled') {
            await releaseInventoryForBooking(b).catch(() => {});
          }
        }
      }
      alert(`Bulk update complete! Modified status to ${nextStatus.toUpperCase()} on ${selectedIds.length} items.`);
      setSelectedIds([]);
    } catch (e) {
      console.error(e);
      alert("Failure executing bulk updates.");
    } finally {
      setIsBulkProcessing(false);
    }
  };

  const executeBulkGuideAssign = async () => {
    if (!selectedIds.length || !bulkGuide) return;
    const guide = guides.find(g => g.id === bulkGuide);
    if (!guide) return;

    if (!confirm(`Do you wish to dispatch ${guide.name} for the ${selectedIds.length} selected bookings?`)) return;

    setIsBulkProcessing(true);
    try {
      let runCount = 0;
      for (const id of selectedIds) {
        const b = bookings.find(x => x.id === id);
        if (b && b.status !== 'cancelled') {
          await handleTriggerGuideDispatch(b, guide);
          runCount++;
        }
      }
      alert(`Successfully dispatched ${guide.name} to ${runCount} active tours.`);
      setSelectedIds([]);
      setBulkGuide("");
    } catch (e) {
      console.error(e);
      alert("Error occurred during bulk guide dispatching.");
    } finally {
      setIsBulkProcessing(false);
    }
  };

  const executeBulkDelete = async () => {
    if (!canDirectDelete(currentUserProfile?.role, currentUserProfile?.email)) {
      alert("Permission Required: Deleting bookings requires Manager or Boss approval. Open a booking row to submit a Manager delete request.");
      return;
    }
    if (!selectedIds.length) return;
    if (!confirm(`Confirm permanent deletion of ${selectedIds.length} selected bookings? This action is irreversible.`)) return;

    setIsBulkProcessing(true);
    try {
      for (const id of selectedIds) {
        await deleteDoc(doc(db, 'bookings', id));
      }
      logSystemEvent({
        category: 'booking',
        action: 'Bulk Bookings Deleted',
        summary: `Permanently deleted ${selectedIds.length} booking(s) via bulk action`,
        targetCollection: 'bookings',
      });
      alert(`Successfully removed ${selectedIds.length} booking records.`);
      setSelectedIds([]);
    } catch (e) {
      console.error(e);
      alert("Bulk delete operations aborted due to missing permissions.");
    } finally {
      setIsBulkProcessing(false);
    }
  };

  // Excel Spreadsheet Download Parser
  const exportToExcelFormat = () => {
    const listToExport = filteredBookings;
    if (!listToExport.length) {
      alert("No matching bookings to export.");
      return;
    }

    const headers = [
      "ID", "Trip Date", "Pickup Time", "Customer Lead Name", "WhatsApp", "Email", 
      "Nationality", "Tour Title", "Selected Product Package", "Pax Size", "Total Value",
      "Source", "Dispatch Status", "Assigned Operator/Driver", "Internal Notes"
    ];

    const dataCSV = listToExport.map(b => [
      b.id, b.date, b.time || 'N/A', b.customerData.fullName, b.customerData.phone, b.customerData.email,
      b.customerData.nationality || b.customerData.country || 'N/A', b.tourTitle, b.packageName,
      `Adults: ${b.participants?.adults || 0} - Children: ${b.participants?.children || 0}`, b.totalAmount,
      b.bookingSource || 'Direct', b.status, b.assignedGuideName || '🚨 UNASSIGNED',
      (b.internalNotes || '').replace(/\r?\n|\r/g, ' ')
    ]);

    const finalCSVString = [
      headers.join(','),
      ...dataCSV.map(row => row.map(val => `"${String(val).replace(/"/g, '""')}"`).join(','))
    ].join('\n');

    const byteBlob = new Blob([finalCSVString], { type: 'text/csv;charset=utf-8;' });
    const dynamicURL = URL.createObjectURL(byteBlob);
    const trigger = document.createElement("a");
    trigger.setAttribute("href", dynamicURL);
    trigger.setAttribute("download", `spreadsheet_bookings_${format(new Date(), 'yyyy-MM-dd')}.csv`);
    document.body.appendChild(trigger);
    trigger.click();
    document.body.removeChild(trigger);
  };

  // Landscape optimized printable manifest generator
  const triggerLandscapePrintPdf = () => {
    const printer = window.open('', '_blank');
    if (!printer) return;

    const manifestTableRows = filteredBookings.map(b => `
      <tr style="border-bottom: 1px solid #e1e8ed; font-size: 11px;">
        <td style="padding: 6px 10px; font-family: monospace; font-weight: bold; color: #1e293b;">#${b.id.slice(-8)}</td>
        <td style="padding: 6px 10px;">${b.date} <br><small style="color:#64748b font-weight: bold;">${b.time || ''}</small></td>
        <td style="padding: 6px 10px; font-weight: bold; color: #0f172a;">${b.customerData.fullName}<br><small style="color: #64748b; font-weight: normal;">+${b.customerData.phone}</small></td>
        <td style="padding: 6px 10px;"><strong>${b.tourTitle}</strong><br><small style="color:#0ea5e9; font-weight: bold;">${b.packageName}</small></td>
        <td style="padding: 6px 10px; font-weight: bold; text-align: center;">${(b.participants?.adults || 0) + (b.participants?.children || 0)} PAX<br><span style="font-size: 9px; color:#64748b">${b.participants?.adults}A, ${b.participants?.children}C</span></td>
        <td style="padding: 6px 10px; text-align: right; font-family: monospace; font-weight: bold; color: #16a34a;">${formatPrice(b.totalAmount)}</td>
        <td style="padding: 6px 10px;">
          <span style="display:inline-block; padding: 2.5px 6px; border-radius: 4px; font-size: 8px; font-weight: 900; text-transform: uppercase;
            background-color: ${b.status === 'confirmed' ? '#dcfce7; color: #15803d' : b.status === 'completed' ? '#dbeafe; color: #1d4ed8' : b.status === 'cancelled' ? '#fee2e2; color: #b91c1c' : '#fef3c7; color: #b45309'}">
            ${b.status}
          </span>
        </td>
        <td style="padding: 6px 10px; font-weight: bold; font-size: 10px;">${b.assignedGuideName || '<span style="color:#e11d48; font-weight:900;">🚨 VACANT</span>'}</td>
        <td style="padding: 6px 10px; font-size: 10px; color:#475569;">${b.internalNotes || b.customerData.pickupAddress || ''}</td>
      </tr>
    `).join('');

    printer.document.write(`
      <html>
        <head>
          <title>OPERATIONS MANIFEST REPORT - ${format(new Date(), 'yyyy-MM-dd')}</title>
          <style>
            body { font-family: 'Inter', system-ui, -apple-system, sans-serif; color: #0f172a; margin: 25px; }
            table { width: 100%; border-collapse: collapse; margin-top: 20px; }
            th { background-color: #f8fafc; border-bottom: 2px solid #cbd5e1; padding: 10px; font-size: 10px; font-weight: 850; text-transform: uppercase; tracking: 0.05em; text-align: left; color:#475569; }
            .header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 3.5px solid #0f172a; padding-bottom: 12px; }
            .header h1 { font-size: 20px; font-weight: 900; text-transform: uppercase; letter-spacing: -0.01em; margin: 0; }
            .telemetry-row { display: grid; grid-template-columns: repeat(4, 1fr); gap: 15px; margin-top: 15px; background-color: #f1f5f9; padding: 15px; border-radius: 8px; }
            .telemetry-card { display: flex; flex-direction: column; }
            .telemetry-card span { font-size: 9px; font-weight: 800; color: #64748b; text-transform: uppercase; }
            .telemetry-card strong { font-size: 17px; font-weight: 900; margin-top: 3px; }
            @media print {
              body { margin: 10px; }
              .ctrl-panel-btn { display: none; }
            }
          </style>
        </head>
        <body>
          <div class="header">
            <div>
              <h1>Operations Departure Manifest</h1>
              <p style="font-size: 11px; margin-top: 3px; font-weight: bold; color: #475569;">
                Printed on ${format(new Date(), 'dd MMMM yyyy HH:mm')} | Scoped Manifest Filters
              </p>
            </div>
            <button onclick="window.print()" class="ctrl-panel-btn" style="padding: 10px 18px; bg-color: #0ea5e9; background: #0ea5e9; color: white; border: none; font-weight: 900; border-radius: 6px; text-transform: uppercase; font-size: 10px; cursor: pointer;">
              🖨️ LANDSCAPE PRINT / EXPORT PDF
            </button>
          </div>

          <div class="telemetry-row">
            <div class="telemetry-card">
              <span>ACTIVE MANIFESTED TRIPS</span>
              <strong>${stats.total} Reservations</strong>
            </div>
            <div class="telemetry-card">
              <span>MANIFEST CAPACITY</span>
              <strong>${stats.pax} Passengers</strong>
            </div>
            <div class="telemetry-card">
              <span>AGGREGATE DISPATCH VALUE</span>
              <strong>${formatPrice(stats.revenue)}</strong>
            </div>
            <div class="telemetry-card">
              <span>DISPATCHING RATIO</span>
              <strong>${stats.assigned} Assigned / ${stats.unassigned} Vacant</strong>
            </div>
          </div>

          <table>
            <thead>
              <tr>
                <th style="width: 85px;">ID</th>
                <th style="width: 110px;">Scheduled Drop</th>
                <th style="width: 140px;">Passenger Lead</th>
                <th>Tour Manifest Component</th>
                <th style="width: 90px; text-align: center;">Seats</th>
                <th style="text-align: right; width: 110px;">Collect Amount</th>
                <th style="width: 90px;">Status</th>
                <th style="width: 130px;">Assigned Crew</th>
                <th style="width: 200px;">Internal Dispatch Logistics/Address</th>
              </tr>
            </thead>
            <tbody>
              ${manifestTableRows}
            </tbody>
          </table>
        </body>
      </html>
    `);
    printer.document.close();
  };

  // Chronological Daily Dispatch View States
  const [targetDailyDate, setTargetDailyDate] = useState<string>(format(new Date(), 'yyyy-MM-dd'));

  const targetDailyBookings = useMemo(() => {
    return bookings
      .filter(b => {
        if (currentUserProfile?.role === 'supplier') {
          return b.supplierId === currentUserProfile.uid;
        }
        return true;
      })
      .filter(b => b.date === targetDailyDate)
      .sort((a, b) => (a.time || '').localeCompare(b.time || ''));
  }, [bookings, targetDailyDate, currentUserProfile]);

  const dailyScheduleStats = useMemo(() => {
    const active = targetDailyBookings;
    const total = active.length;
    const uncompletedActive = active.filter(b => b.status !== 'cancelled' && b.status !== 'completed').length;
    const assigned = active.filter(b => b.status !== 'cancelled' && b.assignedGuideId).length;
    
    const passengerSum = active
      .filter(b => b.status !== 'cancelled')
      .reduce((sum, b) => sum + ((b.participants?.adults || 0) + (b.participants?.children || 0)), 0);

    return {
      total,
      pax: passengerSum,
      assigned,
      unassigned: Math.max(0, uncompletedActive - active.filter(b => b.status !== 'cancelled' && b.status !== 'completed' && b.assignedGuideId).length),
      cancelled: active.filter(b => b.status === 'cancelled').length
    };
  }, [targetDailyBookings]);

  // Share Brief Dispatch sheet formatted text on Clipboard for driver groups WhatsApping
  const handleCopyWhatsappBriefing = () => {
    if (!targetDailyBookings.length) {
      alert("No operations scheduled on this date to brief.");
      return;
    }
    let briefingText = `*🚨 DISPATCH DIRECTIVE SHEET - ${format(parseISO(targetDailyDate), 'EEEE, d MMMM yyyy').toUpperCase()}*\n`;
    briefingText += `Capacity Load: ${dailyScheduleStats.pax} Passengers | Jobs: ${dailyScheduleStats.total} Tours\n`;
    briefingText += `========================================\n\n`;

    targetDailyBookings.forEach((b, index) => {
      if (b.status === 'cancelled') return;
      briefingText += `${index + 1}. *[${b.time || 'Pending Departure Time'}]* - Ref: #${b.id.slice(-8)}\n`;
      briefingText += `   *Activity:* ${b.tourTitle}\n`;
      briefingText += `   *Pkg:* ${b.packageName}\n`;
      briefingText += `   *Customer:* ${b.customerData.fullName} (Seats: ${b.participants.adults}A, ${b.participants.children}C)\n`;
      briefingText += `   *WhatsApp:* +${b.customerData.phone}\n`;
      briefingText += `   *Pickup Address:* ${b.customerData.pickupAddress || 'No Address Provided'}\n`;
      briefingText += `   *Dispatch Crew:* ${b.assignedGuideName ? `✅ ${b.assignedGuideName} (+${b.assignedGuideWhatsapp})` : '🚨 UNASSIGNED - NEEDS ACTION'}\n`;
      briefingText += `   *Status:* ${b.status.toUpperCase()} | *Collect Value:* ${formatPrice(b.totalAmount)} (${b.paymentStatus === 'paid' ? 'PAID ✅' : 'COLLECT CASH 💵'})\n`;
      if (b.internalNotes) briefingText += `   *Logistics Note:* "${b.internalNotes}"\n`;
      briefingText += `\n`;
    });

    navigator.clipboard.writeText(briefingText);
    alert("📋 WhatsApp Courier Format Sheet copied to clipboard! Paste directly to driver or logistics channels.");
  };

  // Calendar Engine Grid Calculations (safe when selectedYear/selectedMonth are 'all')
  const effectiveCalendarYear = selectedYear !== 'all' ? selectedYear : new Date().getFullYear().toString();
  const effectiveCalendarMonth = selectedMonth !== 'all' ? selectedMonth : (new Date().getMonth() + 1).toString().padStart(2, '0');
  const calendarMonthStart = startOfMonth(new Date(`${effectiveCalendarYear}-${effectiveCalendarMonth}-15`));
  const calendarMonthEnd = endOfMonth(calendarMonthStart);
  const calendarWeekStart = startOfWeek(calendarMonthStart);
  const calendarWeekEnd = endOfWeek(calendarMonthEnd);

  const calendarDays = useMemo(() => {
    try {
      return eachDayOfInterval({
        start: calendarWeekStart,
        end: calendarWeekEnd,
      });
    } catch (e) {
      return [];
    }
  }, [calendarWeekStart, calendarWeekEnd]);

  const handleNextMonth = () => {
    const nextDate = addMonths(calendarMonthStart, 1);
    setSelectedYear(nextDate.getFullYear().toString());
    setSelectedMonth((nextDate.getMonth() + 1).toString().padStart(2, '0'));
  };

  const handlePrevMonth = () => {
    const prevDate = subMonths(calendarMonthStart, 1);
    setSelectedYear(prevDate.getFullYear().toString());
    setSelectedMonth((prevDate.getMonth() + 1).toString().padStart(2, '0'));
  };

  const goToToday = () => {
    const today = new Date();
    setSelectedYear(today.getFullYear().toString());
    setSelectedMonth((today.getMonth() + 1).toString().padStart(2, '0'));
    setSelectedDay(today.getDate().toString().padStart(2, '0'));
  };

  const getBookingsForDay = (day: Date) => {
    const dayStr = format(day, "yyyy-MM-dd");
    return bookings
      .filter(b => {
        if (currentUserProfile?.role === "supplier") {
          return b.supplierId === currentUserProfile.uid;
        }
        return true;
      })
      .filter(b => b.date === dayStr);
  };

  return (
    <div className="space-y-4 text-slate-800 font-sans">
      {initialPhysicalBandId && (
        <div className="bg-brand-soft border border-brand-border rounded-2xl px-4 py-3 flex items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2.5 min-w-0">
            <Icons.Radio className="h-4 w-4 text-primary shrink-0" />
            <span className="text-slate-800">
              Ready to assign physical band{' '}
              <strong className="font-mono text-primary">{initialPhysicalBandId}</strong> — click{' '}
              <strong>Write</strong> on any pending booking below.
            </span>
          </div>
          {onClearPhysicalBandId && (
            <button
              type="button"
              onClick={onClearPhysicalBandId}
              className="p-1 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-black/5 cursor-pointer shrink-0"
              title="Clear selected physical band"
            >
              <Icons.X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      )}

      {/* Swiss Minimalist Bookings Header, Wristband Status Strip & Filter Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <h1 className="text-xl font-bold text-slate-950 tracking-tight leading-tight">
              {isFieldRedeemOnly ? 'Booking List' : 'Booking & Pair'}
            </h1>
            <p className="text-sm font-medium text-slate-500 mt-1">
              {format(new Date(), 'EEEE, MMMM d')} ·{' '}
              {isFieldRedeemOnly
                ? 'Search bookings and redeem active guest wristbands'
                : 'Create bookings, pair wristbands, and add extra points'}
            </p>
          </div>
          
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center bg-slate-100 p-0.5 rounded-lg border border-slate-200">
              <button
                type="button"
                onClick={() => { setViewMode('list'); setQuickShortcut('all'); }}
                className={cn(
                  "min-h-[38px] px-3 py-1.5 rounded-md text-sm font-semibold flex items-center gap-1.5 transition-colors cursor-pointer",
                  viewMode === 'list' ? "bg-slate-950 text-white font-bold" : "text-slate-600 hover:text-slate-950"
                )}
              >
                <Icons.List className="h-4 w-4" /> Table
              </button>
              <button
                type="button"
                onClick={() => { setViewMode('cards'); }}
                className={cn(
                  "min-h-[38px] px-3 py-1.5 rounded-md text-sm font-semibold flex items-center gap-1.5 transition-colors cursor-pointer",
                  viewMode === 'cards' ? "bg-slate-950 text-white font-bold" : "text-slate-600 hover:text-slate-950"
                )}
              >
                <Icons.LayoutGrid className="h-4 w-4" /> Cards
              </button>
              <button
                type="button"
                onClick={() => { setViewMode('daily'); }}
                className={cn(
                  "min-h-[38px] px-3 py-1.5 rounded-md text-sm font-semibold flex items-center gap-1.5 transition-colors cursor-pointer",
                  viewMode === 'daily' ? "bg-slate-950 text-white font-bold" : "text-slate-600 hover:text-slate-950"
                )}
              >
                <Icons.Clock4 className="h-4 w-4" /> Schedule
              </button>
              <button
                type="button"
                onClick={() => { setViewMode('calendar'); }}
                className={cn(
                  "min-h-[38px] px-3 py-1.5 rounded-md text-sm font-semibold flex items-center gap-1.5 transition-colors cursor-pointer",
                  viewMode === 'calendar' ? "bg-slate-950 text-white font-bold" : "text-slate-600 hover:text-slate-950"
                )}
              >
                <Icons.CalendarDays className="h-4 w-4" /> Calendar
              </button>
            </div>

            {canWriteOrBook && (
              <>
                <button
                  onClick={exportToExcelFormat}
                  title="Export CSV"
                  className="h-10 w-10 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 hover:border-slate-300 text-slate-700 hover:text-slate-950 flex items-center justify-center transition-colors cursor-pointer"
                >
                  <Icons.Download className="h-4 w-4" />
                </button>

                <button
                  onClick={() => setIsImportModalOpen(true)}
                  className="min-h-[40px] px-3.5 py-2 rounded-lg text-sm font-bold border border-slate-200 bg-white hover:bg-slate-50 hover:border-slate-300 text-slate-900 transition-colors flex items-center gap-2 cursor-pointer"
                >
                  <Icons.DownloadCloud className="h-4 w-4 text-slate-500" />
                  <span>Import OTA</span>
                </button>

                <button
                  onClick={() => setIsCreateModalOpen(true)}
                  className="min-h-[40px] px-4 py-2 rounded-lg text-sm font-bold bg-[#0F766E] hover:bg-[#115E59] text-white transition-colors flex items-center gap-2 cursor-pointer"
                >
                  <Icons.Plus className="h-4 w-4" />
                  <span>New Booking</span>
                </button>
              </>
            )}
          </div>
        </div>

        {/* Clean 4-Metric Summary Strip */}
        {(() => {
          const totalTracked = Math.max(1, stats.nfcWritten + stats.nfcNotWritten);
          const writtenPct = Math.round((stats.nfcWritten / totalTracked) * 100);
          return (
            <div className="grid grid-cols-2 lg:grid-cols-4 bg-white border border-slate-200 rounded-xl overflow-hidden divide-y sm:divide-y-0 sm:divide-x divide-slate-200 tabular-nums">
              <button
                type="button"
                onClick={() =>
                  setFilterNfcStatus((prev) => (prev === 'not_written' ? 'all' : 'not_written'))
                }
                className={cn(
                  'text-left p-4 sm:p-5 transition-colors cursor-pointer',
                  filterNfcStatus === 'not_written'
                    ? 'bg-slate-950 text-white'
                    : 'hover:bg-slate-50 text-slate-950'
                )}
              >
                <div
                  className={cn(
                    'text-xs font-bold uppercase tracking-wider',
                    filterNfcStatus === 'not_written' ? 'text-slate-300' : 'text-slate-500'
                  )}
                >
                  Unwritten
                </div>
                <div
                  className={cn(
                    'text-xl sm:text-2xl font-bold tracking-tight mt-1 leading-tight',
                    filterNfcStatus === 'not_written'
                      ? 'text-white'
                      : stats.nfcNotWritten > 0
                      ? 'text-red-600'
                      : 'text-slate-950'
                  )}
                >
                  {stats.nfcNotWritten}
                </div>
                <p
                  className={cn(
                    'text-xs mt-1 font-medium truncate',
                    filterNfcStatus === 'not_written' ? 'text-slate-300' : 'text-slate-500'
                  )}
                >
                  Needs band pairing
                </p>
              </button>

              <button
                type="button"
                onClick={() =>
                  setFilterNfcStatus((prev) => (prev === 'written' ? 'all' : 'written'))
                }
                className={cn(
                  'text-left p-4 sm:p-5 transition-colors cursor-pointer',
                  filterNfcStatus === 'written'
                    ? 'bg-slate-950 text-white'
                    : 'hover:bg-slate-50 text-slate-950'
                )}
              >
                <div
                  className={cn(
                    'text-xs font-bold uppercase tracking-wider',
                    filterNfcStatus === 'written' ? 'text-slate-300' : 'text-slate-500'
                  )}
                >
                  Written &amp; Ready
                </div>
                <div
                  className={cn(
                    'text-xl sm:text-2xl font-bold tracking-tight mt-1 leading-tight',
                    filterNfcStatus === 'written' ? 'text-white' : 'text-emerald-700'
                  )}
                >
                  {stats.nfcWritten}
                </div>
                <p
                  className={cn(
                    'text-xs mt-1 font-medium truncate',
                    filterNfcStatus === 'written' ? 'text-slate-300' : 'text-slate-500'
                  )}
                >
                  {writtenPct}% ready
                </p>
              </button>

              <div className="p-4 sm:p-5">
                <div className="text-xs font-bold uppercase tracking-wider text-slate-500">
                  Total Bookings
                </div>
                <div className="text-xl sm:text-2xl font-bold tracking-tight text-slate-950 mt-1 leading-tight">
                  {stats.total}
                </div>
                <p className="text-xs font-medium text-slate-500 mt-1 truncate">
                  {stats.pax} guests · {stats.confirmed} confirmed
                </p>
              </div>

              <div className="p-4 sm:p-5 min-w-0">
                <div className="text-xs font-bold uppercase tracking-wider text-slate-500 truncate">
                  Net Revenue
                </div>
                <div className="text-lg sm:text-xl font-bold tracking-tight text-emerald-700 mt-1 truncate leading-tight">
                  {formatPrice(stats.redeemedNetRevenue)}
                </div>
                <p className="text-xs font-medium text-slate-500 mt-1 truncate">
                  {stats.redeemedBands}/{stats.totalBands} redeemed
                </p>
              </div>
            </div>
          );
        })()}

        {/* Crisp Underline Channel Tabs */}
        <div className="flex items-center gap-6 border-b border-slate-200 text-sm overflow-x-auto pt-1 tabular-nums">
          {[
            { id: 'all', label: `All (${channelCounts.total})` },
            { id: 'Agent', label: `Agent (${channelCounts.agent})` },
            { id: 'WalkIn', label: `Walk-In (${channelCounts.walkin})` },
            { id: 'Direct', label: `Website (${channelCounts.direct})` },
            { id: 'OTA', label: `OTA (${channelCounts.ota})` },
          ].map((tab) => (
            <button
              key={tab.id}
              onClick={() => setFilterSource(tab.id)}
              className={cn(
                "pb-3 -mb-px transition-colors cursor-pointer whitespace-nowrap",
                filterSource === tab.id
                  ? "border-b-2 border-slate-950 text-slate-950 font-bold"
                  : "text-slate-500 font-semibold hover:text-slate-950"
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Single-Row Search & Quick Filter Bar */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[240px]">
            <Icons.Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
            <input
              type="text"
              placeholder="Search guest, #booking ID, wristband code/UID, phone..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full min-h-[42px] pl-10 pr-9 py-2 bg-white rounded-lg text-sm font-medium text-slate-950 placeholder:text-slate-400 border border-slate-200 focus:border-slate-950 outline-none transition-colors"
            />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery('')}
                className="absolute right-3 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-900 cursor-pointer"
              >
                <Icons.X className="h-4 w-4" />
              </button>
            )}
          </div>

          <select
            value={quickShortcut}
            onChange={(e) => {
              setQuickShortcut(e.target.value);
              if (e.target.value !== 'custom') {
                setCustomRange({ start: '', end: '' });
              }
            }}
            className={cn(
              "min-h-[42px] bg-white border border-slate-200 focus:border-slate-950 rounded-lg px-3 py-2 text-sm font-semibold outline-none cursor-pointer transition-colors",
              quickShortcut !== 'all' || customRange.start ? "text-[#0F766E] border-[#99F6E4]" : "text-slate-800"
            )}
          >
            <option value="all">All Dates</option>
            <option value="today">Today</option>
            <option value="tomorrow">Tomorrow</option>
            <option value="this_week">This Week</option>
            <option value="this_month">This Month</option>
            <option value="custom">Custom Date...</option>
          </select>

          {quickShortcut === 'custom' && (
            <div className="flex flex-wrap items-center gap-1.5 w-full sm:w-auto">
              <input
                type="date"
                value={customRange.start}
                onChange={(e) => setCustomRange(p => ({ ...p, start: e.target.value }))}
                className="min-h-[42px] min-w-0 flex-1 sm:flex-none appearance-none bg-white border border-slate-200 rounded-lg px-3 py-2 text-sm font-medium text-slate-900 outline-none focus:border-slate-950"
              />
              <span className="text-slate-400 text-sm">–</span>
              <input
                type="date"
                value={customRange.end}
                onChange={(e) => setCustomRange(p => ({ ...p, end: e.target.value }))}
                className="min-h-[42px] min-w-0 flex-1 sm:flex-none appearance-none bg-white border border-slate-200 rounded-lg px-3 py-2 text-sm font-medium text-slate-900 outline-none focus:border-slate-950"
              />
            </div>
          )}

          <select
            value={filterStatus}
            onChange={(e) => setFilterStatus(e.target.value)}
            className={cn(
              "min-h-[42px] bg-white border border-slate-200 focus:border-slate-950 rounded-lg px-3 py-2 text-sm font-semibold outline-none cursor-pointer transition-colors",
              filterStatus !== 'all' ? "text-[#0F766E] border-[#99F6E4]" : "text-slate-800"
            )}
          >
            <option value="all">All Status</option>
            <option value="confirmed">Confirmed</option>
            <option value="pending">Pending</option>
            <option value="completed">Completed</option>
            <option value="no_show">No Show</option>
            <option value="cancelled">Cancelled</option>
          </select>

          <select
            value={filterNfcStatus}
            onChange={(e) => setFilterNfcStatus(e.target.value as 'all' | 'written' | 'not_written')}
            className={cn(
              "min-h-[42px] bg-white border border-slate-200 focus:border-slate-950 rounded-lg px-3 py-2 text-sm font-semibold outline-none cursor-pointer transition-colors",
              filterNfcStatus !== 'all' ? "text-[#0F766E] border-[#99F6E4]" : "text-slate-800"
            )}
          >
            <option value="all">All Wristbands</option>
            <option value="written">Written &amp; Ready</option>
            <option value="not_written">Unwritten · Needs Band</option>
          </select>

          {tours.length > 0 && (
            <div className="w-full sm:w-56">
              <EntitySearchCombobox
                size="sm"
                options={tourFilterOptions}
                value={filterTourId === 'all' ? '' : filterTourId}
                placeholder="Filter by tour..."
                emptyLabel="No matching tours"
                onSelect={(opt) => setFilterTourId(opt && opt.id !== 'all' ? opt.id : 'all')}
                inputClassName="min-h-[42px] bg-white border-slate-200 rounded-lg text-sm"
              />
            </div>
          )}

          {(filterStatus !== 'all' || filterSource !== 'all' || filterNfcStatus !== 'all' || filterTourId !== 'all' || quickShortcut !== 'all' || filterGuideState !== 'all' || selectedYear !== 'all' || selectedMonth !== 'all' || selectedDay !== 'all' || searchQuery || customRange.start) && (
            <button
              onClick={() => {
                setFilterStatus('all');
                setFilterSource('all');
                setFilterNfcStatus('all');
                setFilterTourId('all');
                setQuickShortcut('all');
                setFilterGuideState('all');
                setSelectedYear('all');
                setSelectedMonth('all');
                setSelectedDay('all');
                setSearchQuery('');
                setCustomRange({ start: '', end: '' });
              }}
              className="min-h-[42px] text-sm font-bold text-slate-600 hover:text-slate-950 transition-colors px-3 py-2 flex items-center gap-1.5 cursor-pointer"
            >
              <Icons.RotateCcw className="h-4 w-4" /> Reset
            </button>
          )}
        </div>
      </div>

      {/* Multi-Select Bulk Actions Bar */}
      {canWriteOrBook && selectedIds.length > 0 && (
        <div className="bg-slate-950 text-white rounded-xl p-3.5 flex flex-col md:flex-row md:items-center justify-between gap-3 border border-slate-800 sticky bottom-4 z-40">
          <div className="flex items-center gap-2.5">
            <div className="h-7 w-7 rounded-lg bg-[#0F766E] text-white font-mono font-bold text-xs flex items-center justify-center tabular-nums">
              {selectedIds.length}
            </div>
            <div>
              <p className="text-sm font-bold text-white leading-none">Selected bookings</p>
              <p className="text-xs text-slate-400 mt-0.5">Apply bulk status or guide assignment</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => executeBulkStatusChange('confirmed')}
              className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-lg transition-colors cursor-pointer"
              disabled={isBulkProcessing}
            >
              Confirm
            </button>
            <button
              onClick={() => executeBulkStatusChange('completed')}
              className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-white text-xs font-bold rounded-lg transition-colors cursor-pointer"
              disabled={isBulkProcessing}
            >
              Complete
            </button>
            <button
              onClick={() => executeBulkStatusChange('cancelled')}
              className="px-3 py-1.5 bg-rose-950 hover:bg-rose-900 text-rose-200 border border-rose-800 text-xs font-bold rounded-lg transition-colors cursor-pointer"
              disabled={isBulkProcessing}
            >
              Cancel
            </button>

            {canDirectDelete(currentUserProfile?.role, currentUserProfile?.email) && (
              <button
                onClick={executeBulkDelete}
                className="px-3 py-1.5 bg-transparent hover:bg-rose-950 text-rose-300 border border-slate-700 text-xs font-bold rounded-lg transition-colors cursor-pointer"
                disabled={isBulkProcessing}
              >
                Delete
              </button>
            )}

            <div className="h-5 w-px bg-slate-700 hidden md:block" />

            <div className="flex items-center gap-1.5 text-slate-900">
              <div className="w-48">
                <EntitySearchCombobox
                  size="xs"
                  options={guides.map((g) => ({
                    id: g.id,
                    label: g.name,
                    sublabel: g.whatsapp ? `+${g.whatsapp}` : undefined,
                    category: 'Guide',
                    keywords: `${g.name} ${g.whatsapp || ''}`,
                  }))}
                  value={bulkGuide}
                  placeholder="Search guide to assign..."
                  emptyLabel="No matching guides"
                  onSelect={(opt) => setBulkGuide(opt ? opt.id : '')}
                />
              </div>
              <button
                onClick={executeBulkGuideAssign}
                className="px-3.5 py-1.5 bg-[#0F766E] text-white hover:bg-[#115E59] rounded-lg text-xs font-bold transition-colors disabled:opacity-40 cursor-pointer"
                disabled={!bulkGuide || isBulkProcessing}
              >
                Apply
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 0. SIMPLE GUEST CARDS VIEW (DEFAULT — 1-TAP PAIR BAND) */}
      {viewMode === 'cards' && (
        <div className="space-y-4">
          {/* Plain-English 1-Tap Quick Filters */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1 bg-slate-100 p-0.5 rounded-lg border border-slate-200">
              {[
                {
                  id: 'today',
                  label: 'Today',
                  active: quickShortcut === 'today' && filterNfcStatus === 'all',
                  onClick: () => {
                    setQuickShortcut('today');
                    setFilterNfcStatus('all');
                  },
                },
                {
                  id: 'need_band',
                  label: `Need Band (${stats.nfcNotWritten})`,
                  active: filterNfcStatus === 'not_written',
                  onClick: () => {
                    setFilterNfcStatus('not_written');
                  },
                },
                {
                  id: 'band_ready',
                  label: `Band Ready (${stats.nfcWritten})`,
                  active: filterNfcStatus === 'written',
                  onClick: () => {
                    setFilterNfcStatus('written');
                  },
                },
                {
                  id: 'all',
                  label: 'All',
                  active: quickShortcut === 'all' && filterNfcStatus === 'all',
                  onClick: () => {
                    setQuickShortcut('all');
                    setFilterNfcStatus('all');
                  },
                },
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={tab.onClick}
                  className={cn(
                    'min-h-[36px] px-3 py-1.5 rounded-md text-xs font-bold transition-colors cursor-pointer tabular-nums whitespace-nowrap',
                    tab.active
                      ? 'bg-slate-950 text-white'
                      : 'text-slate-600 hover:text-slate-950'
                  )}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <span className="text-xs font-semibold text-slate-500 tabular-nums">
              Showing {paginatedList.length} of {filteredBookings.length} bookings
            </span>
          </div>

          {paginatedList.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-3">
              <Icons.CalendarCheck className="h-9 w-9 text-slate-300 mx-auto" />
              <div>
                <h3 className="text-base font-bold text-slate-950">No guests match this filter</h3>
                <p className="text-sm text-slate-500 mt-1">
                  Switch to All or add a new guest booking to get started.
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setQuickShortcut('all');
                    setFilterNfcStatus('all');
                    setSearchQuery('');
                  }}
                  className="min-h-[40px] px-4 py-2 rounded-lg border border-slate-200 bg-white text-sm font-bold text-slate-800 hover:bg-slate-50 cursor-pointer"
                >
                  Show All Guests
                </button>
                <button
                  type="button"
                  onClick={() => setIsCreateModalOpen(true)}
                  className="min-h-[40px] px-4 py-2 rounded-lg bg-[#0F766E] hover:bg-[#115E59] text-white text-sm font-bold cursor-pointer inline-flex items-center gap-1.5"
                >
                  <Icons.Plus className="h-4 w-4" />
                  <span>New Booking</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {paginatedList.map((booking) => {
                const adults = Number(booking.participants?.adults || 0);
                const children = Number(booking.participants?.children || 0);
                const totalPax = Math.max(1, adults + children);
                const nfcSummary = getBookingNfcSummary(booking, wristbands);
                const isCancelled = booking.status === 'cancelled';
                const missingBands = Math.max(0, nfcSummary.required - nfcSummary.written);
                const needsBand = !isCancelled && nfcSummary.state !== 'complete';
                const shortCode = `#${booking.id.slice(-6).toUpperCase()}`;
                const normSource = normalizeBookingSourceLabel(booking.bookingSource, booking.paymentMethod);
                const activeBandsForBooking = wristbands.filter(
                  (w) =>
                    w.bookingId === booking.id &&
                    w.status !== 'returned' &&
                    w.status !== 'lost'
                );
                const firstWrittenSlot = nfcSummary.slots.find((s) => s.written) || null;
                const firstUnredeemedSlot =
                  nfcSummary.slots.find((s) => s.written && !s.redeemed) || firstWrittenSlot;
                const totalBandCoins = activeBandsForBooking.reduce(
                  (sum, w) => sum + Number(w.pointsBalance || 0),
                  0
                );

                const openDetails = () => {
                  setGlobalSelectedBooking(booking);
                  setOriginalBooking(booking);
                  setIsBookingDetailOpen(true);
                };

                return (
                  <div
                    key={booking.id}
                    className={cn(
                      'bg-white border rounded-xl p-5 transition-colors flex flex-col justify-between gap-4',
                      isCancelled
                        ? 'border-slate-200 opacity-75'
                        : needsBand
                        ? 'border-[#99F6E4] hover:border-[#0F766E]/60'
                        : 'border-slate-200 hover:border-slate-300'
                    )}
                  >
                    <div
                      className={cn(
                        'rounded-lg px-3 py-2 flex items-center justify-between gap-2 text-xs font-bold uppercase tracking-wider tabular-nums border',
                        isCancelled
                          ? 'bg-slate-50 border-slate-200 text-slate-500'
                          : booking.status === 'completed' && activeBandsForBooking.length === 0
                          ? 'bg-slate-50 border-slate-200 text-slate-700'
                          : needsBand
                          ? 'bg-[#F0FDFA] border-[#99F6E4] text-[#0F766E]'
                          : 'bg-emerald-50 border-emerald-200 text-emerald-900'
                      )}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        {isCancelled ? (
                          <Icons.XCircle className="h-4 w-4 text-rose-500 shrink-0" />
                        ) : needsBand ? (
                          <Icons.Radio className="h-4 w-4 text-[#0F766E] shrink-0" />
                        ) : (
                          <Icons.CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                        )}
                        <span className="truncate">
                          {isCancelled
                            ? 'Cancelled'
                            : booking.status === 'completed' && activeBandsForBooking.length === 0
                            ? 'Checked Out · Returned'
                            : nfcSummary.written === 0
                            ? `Unwritten · Needs ${missingBands} ${missingBands === 1 ? 'Band' : 'Bands'}`
                            : needsBand
                            ? `Partial · ${nfcSummary.written}/${nfcSummary.required} Written`
                            : `Written & Ready · ${nfcSummary.written}/${nfcSummary.required}`}
                        </span>
                      </div>

                      {!isCancelled && nfcSummary.written > 0 && (
                        <span className="text-xs font-mono font-bold shrink-0 normal-case">
                          {totalBandCoins > 0 ? `${totalBandCoins.toLocaleString()} pts` : `${nfcSummary.redeemed}/${nfcSummary.written} used`}
                        </span>
                      )}
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <h3 className="text-lg font-bold text-slate-950 tracking-tight truncate">
                            {booking.customerData?.fullName || 'Guest'}
                          </h3>
                          <p className="text-sm font-medium text-slate-500 mt-0.5 tabular-nums">
                            <span>{booking.date || 'No date'}</span>
                            <span aria-hidden="true"> · </span>
                            <span>
                              {adults}A{children > 0 ? ` + ${children}C` : ''}
                            </span>
                            <span aria-hidden="true"> · </span>
                            <span className="font-mono font-bold text-slate-800">{shortCode}</span>
                          </p>
                        </div>
                        <span className="text-base font-bold text-slate-950 tabular-nums shrink-0">
                          {formatPrice(Number(booking.totalAmount || 0))}
                        </span>
                      </div>

                      <p className="text-[15px] font-bold text-slate-900 truncate">
                        {booking.tourTitle || 'Custom Booking'}
                        {booking.packageName ? ` — ${booking.packageName}` : ''}
                      </p>

                      <p className="text-sm font-medium text-slate-500 truncate">
                        <span>{booking.agentName ? `Agent: ${booking.agentName}` : normSource}</span>
                        <span aria-hidden="true"> · </span>
                        <span>{totalPax} {totalPax === 1 ? 'guest' : 'guests'}</span>
                        {activeBandsForBooking[0]?.bandCode && (
                          <>
                            <span aria-hidden="true"> · </span>
                            <span className="font-mono text-slate-800 font-bold">
                              Band {activeBandsForBooking[0].bandCode}
                            </span>
                          </>
                        )}
                      </p>
                    </div>

                    <div className="pt-3.5 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setQrPassBooking(booking)}
                          title="Show Booking QR"
                          className="min-h-[40px] px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-sm font-bold text-slate-800 transition-colors cursor-pointer inline-flex items-center gap-1.5"
                        >
                          <Icons.QrCode className="h-4 w-4 text-slate-600" />
                          <span>QR</span>
                        </button>
                        <button
                          type="button"
                          onClick={openDetails}
                          className="min-h-[40px] px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-sm font-bold text-slate-800 transition-colors cursor-pointer"
                        >
                          Details
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {canRedeemHere && !isCancelled && nfcSummary.written > 0 && firstWrittenSlot && (
                          <button
                            type="button"
                            onClick={() =>
                              setReaderModalState({
                                booking,
                                slotIndex: firstUnredeemedSlot?.slotIndex || firstWrittenSlot.slotIndex,
                                suffix: firstUnredeemedSlot?.suffix || firstWrittenSlot.suffix,
                                uid: firstUnredeemedSlot?.uid || firstWrittenSlot.uid,
                              })
                            }
                            className="min-h-[40px] px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold transition-colors cursor-pointer inline-flex items-center gap-1.5"
                          >
                            <Icons.ScanLine className="h-4 w-4" />
                            <span>Redeem</span>
                          </button>
                        )}
                        {canWriteOrBook && !isCancelled && nfcSummary.written > 0 && firstWrittenSlot && (
                          <button
                            type="button"
                            onClick={() =>
                              setRefillModalBooking({
                                booking,
                                slotIndex: firstWrittenSlot.slotIndex,
                              })
                            }
                            className="min-h-[40px] px-3 py-1.5 rounded-lg border border-[#99F6E4] bg-[#F0FDFA] hover:bg-[#CCFBF1]/70 text-[#0F766E] text-sm font-bold transition-colors cursor-pointer inline-flex items-center gap-1"
                          >
                            <Icons.Plus className="h-4 w-4" />
                            <span>Points</span>
                          </button>
                        )}
                        {canWriteOrBook && !isCancelled && activeBandsForBooking.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setCheckoutBandTarget(activeBandsForBooking[0])}
                            className="min-h-[40px] px-3 py-1.5 rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 text-sm font-bold text-red-700 transition-colors cursor-pointer inline-flex items-center gap-1.5"
                          >
                            <Icons.RotateCcw className="h-4 w-4" />
                            <span>Return</span>
                          </button>
                        )}
                        {canWriteOrBook && !isCancelled && needsBand && (
                          <button
                            type="button"
                            onClick={() => setWriterModalBooking(booking)}
                            className="min-h-[40px] px-3.5 py-1.5 rounded-lg bg-[#0F766E] hover:bg-[#115E59] text-white text-sm font-bold transition-colors cursor-pointer inline-flex items-center gap-1.5"
                          >
                            <Icons.Radio className="h-4 w-4" />
                            <span>Write Band</span>
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {totalPages > 1 && (
            <div className="flex items-center justify-between pt-2 text-xs text-slate-600">
              <button
                type="button"
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                disabled={currentPage === 1}
                className="min-h-[40px] px-4 py-2 rounded-lg bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-40 font-bold cursor-pointer"
              >
                Previous
              </button>
              <span className="font-bold text-slate-950 tabular-nums">
                Page {currentPage} of {totalPages}
              </span>
              <button
                type="button"
                onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                disabled={currentPage === totalPages}
                className="min-h-[40px] px-4 py-2 rounded-lg bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-40 font-bold cursor-pointer"
              >
                Next
              </button>
            </div>
          )}
        </div>
      )}

      {/* 1. SIMPLE, NON-SCROLLING BOOKING LIST */}
      {viewMode === 'list' && (() => {
        const mappedRows = paginatedList.map((booking) => {
          const totalPassengers = (booking.participants?.adults || 0) + (booking.participants?.children || 0);
          const isRowSelected = selectedIds.includes(booking.id);
          const grossAmt = Number(booking.totalAmount || 0);
          const commPct = Number(booking.agentCommissionPercent ?? 0);
          const commAmt = Number(booking.agentCommissionAmount ?? booking.merchantFee ?? 0);
          const netAmt = Number(booking.netAmount ?? booking.supplierEarnings ?? Math.max(0, grossAmt - commAmt));

          const dedupedItems = (() => {
            const seen = new Set<string>();
            const list: Array<{ title: string; packageName?: string; quantity: number; category?: string }> = [];
            if (Array.isArray(booking.bookedItems) && booking.bookedItems.length > 0) {
              for (const bi of booking.bookedItems) {
                const key = `${(bi.category || 'item').toLowerCase()}::${(bi.title || '').trim().toLowerCase()}::${(bi.packageName || '').trim().toLowerCase()}`;
                if (seen.has(key)) continue;
                seen.add(key);
                list.push({
                  title: bi.title,
                  packageName: bi.packageName,
                  quantity: Math.max(1, Number(bi.quantity || 1)),
                  category: bi.category,
                });
              }
            } else {
              if (booking.tourTitle) {
                seen.add(`tour::${booking.tourTitle.trim().toLowerCase()}::${(booking.packageName || '').trim().toLowerCase()}`);
                list.push({
                  title: booking.tourTitle,
                  packageName: booking.packageName,
                  quantity: Math.max(1, totalPassengers),
                  category: 'tour',
                });
              }
              if (Array.isArray(booking.selectedAddOns)) {
                for (const ad of booking.selectedAddOns) {
                  const key = `addon::${(ad.name || '').trim().toLowerCase()}`;
                  if (seen.has(key) || (booking.tourTitle && ad.name?.trim().toLowerCase() === booking.tourTitle.trim().toLowerCase())) continue;
                  seen.add(key);
                  list.push({
                    title: ad.name,
                    quantity: 1,
                    category: 'activity',
                  });
                }
              }
            }
            return list;
          })();

          const primaryItem = dedupedItems[0] || {
            title: booking.tourTitle || 'Custom Booking',
            packageName: booking.packageName,
            quantity: Math.max(1, totalPassengers),
          };
          const extraItems = dedupedItems.slice(1);

          const normSource = normalizeBookingSourceLabel(booking.bookingSource, booking.paymentMethod);
          const isWalkIn = booking.isWalkIn || normSource.includes('Walk-In') || normSource.includes('Offline');
          const channelLabel = isWalkIn
            ? 'Walk-In / POS'
            : booking.agentName
            ? `Agent: ${booking.agentName}`
            : normSource;

          const openDetails = () => {
            setGlobalSelectedBooking(booking);
            setOriginalBooking(booking);
            setIsBookingDetailOpen(true);
          };

          return {
            booking,
            totalPassengers,
            isRowSelected,
            grossAmt,
            commPct,
            commAmt,
            netAmt,
            primaryItem,
            extraItems,
            channelLabel,
            openDetails,
          };
        });

        return (
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            {/* Mobile Card List */}
            <div className="md:hidden divide-y divide-slate-200 tabular-nums">
              {paginatedList.length > 0 && (
                <div className="px-4 py-2.5 bg-slate-50 flex items-center justify-between text-xs font-bold text-slate-600">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={paginatedList.length > 0 && paginatedList.every(b => selectedIds.includes(b.id))}
                      onChange={handleToggleSelectAll}
                      className="rounded border-slate-300 text-[#0F766E] focus:ring-[#0F766E] cursor-pointer h-3.5 w-3.5"
                    />
                    <span>Select all ({paginatedList.length})</span>
                  </label>
                  <span>Tap row for details</span>
                </div>
              )}

              {mappedRows.map(({
                booking,
                totalPassengers,
                isRowSelected,
                grossAmt,
                commPct,
                commAmt,
                netAmt,
                primaryItem,
                extraItems,
                channelLabel,
                openDetails,
              }) => {
                const nfcSummary = getBookingNfcSummary(booking, wristbands);
                const isCancelled = booking.status === 'cancelled';
                const canWrite = !isCancelled && !nfcSummary.allWritten;
                const canRedeem = !isCancelled && nfcSummary.slots.some((s) => s.written && !s.redeemed);
                const firstUnredeemedSlot =
                  nfcSummary.slots.find((s) => s.written && !s.redeemed) || null;
                const ptsVal =
                  booking.pointsBalance !== undefined
                    ? booking.pointsBalance
                    : booking.packagePoints || 0;
                return (
                <div
                  key={booking.id}
                  onClick={openDetails}
                  className={cn(
                    "bg-white transition-colors cursor-pointer",
                    isCancelled && "opacity-75",
                    isRowSelected && "bg-[#F0FDFA]/50"
                  )}
                >
                  <div
                    className={cn(
                      "px-4 py-2 flex items-center justify-between gap-2 text-xs font-bold uppercase tracking-wider border-b border-slate-100",
                      isCancelled
                        ? "bg-slate-50 text-slate-500"
                        : nfcSummary.allWritten
                        ? "bg-emerald-50/70 text-emerald-900"
                        : nfcSummary.written > 0
                        ? "bg-red-50 text-red-700"
                        : "bg-[#F0FDFA] text-[#0F766E]"
                    )}
                  >
                    <span className="truncate">
                      {isCancelled
                        ? "Cancelled"
                        : nfcSummary.allWritten
                        ? `Written & Ready · ${nfcSummary.written}/${nfcSummary.required}`
                        : nfcSummary.written > 0
                        ? `Partial · ${nfcSummary.written}/${nfcSummary.required} Written`
                        : `Unwritten · Needs ${nfcSummary.required} Band`}
                    </span>
                    <span
                      className={cn(
                        "text-xs font-bold capitalize shrink-0",
                        booking.status === "confirmed"
                          ? "text-emerald-700"
                          : booking.status === "cancelled"
                          ? "text-rose-700"
                          : "text-slate-600"
                      )}
                    >
                      {booking.status}
                    </span>
                  </div>

                  <div className="p-4 space-y-3">
                    <div className="flex items-start gap-2.5 min-w-0">
                      {canWriteOrBook && (
                        <div className="pt-1 shrink-0" onClick={e => e.stopPropagation()}>
                          <input
                            type="checkbox"
                            checked={isRowSelected}
                            onChange={(e) => handleSelectRow(booking.id, e)}
                            className="rounded border-slate-300 text-[#0F766E] focus:ring-[#0F766E] cursor-pointer h-4 w-4"
                          />
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="font-bold text-slate-950 text-base truncate">
                          {booking.customerData.fullName}
                        </div>
                        <div className="text-sm font-medium text-slate-500 mt-0.5">
                          #{booking.id.slice(-6).toUpperCase()} · {booking.date} · {totalPassengers} {totalPassengers === 1 ? 'Guest' : 'Guests'}
                        </div>
                        <div className="font-bold text-slate-900 text-sm leading-snug mt-1.5 line-clamp-2">
                          {primaryItem.title}
                          {primaryItem.packageName && (
                            <span className="text-slate-500 font-medium ml-1">
                              ({primaryItem.packageName})
                            </span>
                          )}
                        </div>
                        <div className="text-sm text-slate-500 truncate mt-0.5">
                          {channelLabel}
                          {ptsVal > 0 && (
                            <span className="text-[#0F766E] font-bold"> · {ptsVal.toLocaleString()} pts</span>
                          )}
                          {extraItems.length > 0 && (
                            <span className="text-slate-800 font-semibold">
                              {' · '}+{extraItems.length} more {extraItems.length === 1 ? 'item' : 'items'}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="pt-3 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2.5">
                      <div className="min-w-0">
                        <div className="font-bold text-slate-950 text-base">
                          {formatPrice(netAmt)}
                        </div>
                        <div className="text-xs font-medium text-slate-500 truncate">
                          {commAmt > 0
                            ? `Gross ${formatPrice(grossAmt)} (-${commPct > 0 ? `${commPct}%` : formatPrice(commAmt)})`
                            : booking.paymentStatus === 'paid'
                            ? 'Paid'
                            : 'Pending'}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 shrink-0" onClick={e => e.stopPropagation()}>
                        {canWriteOrBook && canWrite && (
                          <button
                            type="button"
                            onClick={() => handleDirectNfcWrite(booking)}
                            className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-[#0F766E] hover:bg-[#115E59] text-white text-sm font-bold transition-colors whitespace-nowrap cursor-pointer"
                          >
                            Write Band
                          </button>
                        )}
                        {canRedeemHere && canRedeem && (
                          <button
                            type="button"
                            onClick={() =>
                              setReaderModalState({
                                booking,
                                slotIndex: firstUnredeemedSlot?.slotIndex || 1,
                                suffix: firstUnredeemedSlot?.suffix,
                                uid: firstUnredeemedSlot?.uid,
                              })
                            }
                            className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold transition-colors whitespace-nowrap cursor-pointer"
                          >
                            Redeem
                          </button>
                        )}
                        {canWriteOrBook && !isCancelled && nfcSummary.written > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              const firstWritten = nfcSummary.slots.find((s) => s.written);
                              if (firstWritten) {
                                setRefillModalBooking({
                                  booking,
                                  slotIndex: firstWritten.slotIndex,
                                });
                              }
                            }}
                            className="min-h-[38px] px-3 py-1.5 rounded-lg border border-[#99F6E4] bg-[#F0FDFA] hover:bg-[#CCFBF1]/70 text-[#0F766E] text-sm font-bold transition-colors whitespace-nowrap cursor-pointer"
                          >
                            + Pts
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={openDetails}
                          className="min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-800 text-sm font-bold transition-colors cursor-pointer"
                        >
                          Details
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
                );
              })}

              {filteredBookings.length === 0 && (
                <div className="p-10 text-center text-slate-400 text-sm font-medium">
                  No matching bookings found.
                </div>
              )}
            </div>

            {/* Clean, Simple Zero-Scroll Desktop Table */}
            <table className="hidden md:table w-full table-fixed border-collapse text-left bg-white tabular-nums">
              <thead>
                <tr className="bg-slate-50 text-slate-500 border-b border-slate-200 text-xs font-semibold uppercase tracking-wider">
                  {canWriteOrBook && (
                    <th className="py-3 px-3 text-center w-[40px]">
                      <input
                        type="checkbox"
                        checked={paginatedList.length > 0 && paginatedList.every(b => selectedIds.includes(b.id))}
                        onChange={handleToggleSelectAll}
                        className="rounded border-slate-300 text-[#0F766E] focus:ring-[#0F766E] cursor-pointer h-4 w-4"
                      />
                    </th>
                  )}
                  <th className="py-3 px-3 w-[23%]">Guest &amp; Date</th>
                  <th className="py-3 px-3 w-[23%]">Tour &amp; Source</th>
                  <th className="py-3 px-3 w-[18%]">Status</th>
                  <th className="py-3 px-3 w-[14%] text-right">Amount</th>
                  <th className="py-3 px-3 w-[22%] text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {mappedRows.map(({
                  booking,
                  totalPassengers,
                  isRowSelected,
                  netAmt,
                  primaryItem,
                  extraItems,
                  channelLabel,
                  openDetails,
                }) => {
                  const nfcSummary = getBookingNfcSummary(booking, wristbands);
                  const isCancelled = booking.status === 'cancelled';
                  const canWrite = !isCancelled && !nfcSummary.allWritten;
                  const firstWrittenSlot = nfcSummary.slots.find((s) => s.written) || null;
                  const firstUnredeemedSlot =
                    nfcSummary.slots.find((s) => s.written && !s.redeemed) || firstWrittenSlot;
                  const bookingBands = wristbands.filter(
                    (w) => w.bookingId === booking.id && w.status !== 'returned' && w.status !== 'lost'
                  );
                  const bandCodes = bookingBands
                    .map((w) => w.bandCode || w.uid.slice(-6).toUpperCase())
                    .filter(Boolean)
                    .slice(0, 2)
                    .join(', ');
                  const totalBandPoints = bookingBands.reduce(
                    (sum, w) => sum + Number(w.pointsBalance || 0),
                    0
                  );

                  return (
                  <tr
                    key={booking.id}
                    className={cn(
                      "hover:bg-slate-50/70 transition-colors cursor-pointer group",
                      isRowSelected && "bg-[#F0FDFA]/50"
                    )}
                    onClick={openDetails}
                  >
                    {canWriteOrBook && (
                      <td className="py-3.5 px-3 text-center" onClick={e => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          checked={isRowSelected}
                          onChange={(e) => handleSelectRow(booking.id, e)}
                          className="rounded border-slate-300 text-[#0F766E] focus:ring-[#0F766E] cursor-pointer h-4 w-4"
                        />
                      </td>
                    )}

                    {/* 1. Guest & Date */}
                    <td className="py-3.5 px-3 min-w-0">
                      <div className="font-semibold text-slate-900 text-sm truncate">
                        {booking.customerData.fullName}
                      </div>
                      <div className="text-xs text-slate-500 mt-0.5 truncate">
                        <span className="font-mono font-medium text-slate-700">
                          #{booking.id.slice(-6).toUpperCase()}
                        </span>
                        <span> · {booking.date} · {totalPassengers} pax</span>
                      </div>
                    </td>

                    {/* 2. Tour & Source */}
                    <td className="py-3.5 px-3 min-w-0">
                      <div className="font-medium text-slate-800 text-sm truncate">
                        {primaryItem.title}
                      </div>
                      <div className="text-xs text-slate-500 mt-0.5 truncate">
                        <span>{channelLabel}</span>
                        {extraItems.length > 0 && (
                          <span className="text-slate-700 font-semibold">
                            {' · '}+{extraItems.length} more
                          </span>
                        )}
                      </div>
                    </td>

                    {/* 3. Simple Status */}
                    <td className="py-3.5 px-3 min-w-0" onClick={e => e.stopPropagation()}>
                      {isCancelled ? (
                        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-600">
                          <span className="h-2 w-2 rounded-full bg-red-500 shrink-0" />
                          <span>Cancelled</span>
                        </span>
                      ) : booking.status === 'completed' && bookingBands.length === 0 && nfcSummary.written > 0 ? (
                        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600">
                          <span className="h-2 w-2 rounded-full bg-slate-400 shrink-0" />
                          <span>Returned</span>
                        </span>
                      ) : nfcSummary.allWritten ? (
                        <div className="space-y-0.5 min-w-0">
                          <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700">
                            <span className="h-2 w-2 rounded-full bg-emerald-500 shrink-0" />
                            <span>Written ({nfcSummary.written}/{nfcSummary.required})</span>
                            {totalBandPoints > 0 && (
                              <span className="text-slate-500 font-medium">
                                · {totalBandPoints.toLocaleString()} pts
                              </span>
                            )}
                          </div>
                          {bandCodes && (
                            <div className="text-[11px] font-mono text-slate-400 truncate pl-3.5">
                              {bandCodes}
                            </div>
                          )}
                        </div>
                      ) : nfcSummary.written > 0 ? (
                        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-600">
                          <span className="h-2 w-2 rounded-full bg-red-500 shrink-0" />
                          <span>Partial ({nfcSummary.written}/{nfcSummary.required})</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-600">
                          <span className="h-2 w-2 rounded-full bg-red-500 shrink-0" />
                          <span>Unwritten (0/{nfcSummary.required})</span>
                        </span>
                      )}
                    </td>

                    {/* 4. Amount */}
                    <td className="py-3.5 px-3 text-right whitespace-nowrap">
                      <div className="font-semibold text-slate-900 text-sm">
                        {formatPrice(netAmt)}
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        {booking.paymentStatus === 'paid' ? 'Paid' : 'Pending'}
                      </div>
                    </td>

                    {/* 5. Quick Actions */}
                    <td className="py-3.5 px-3 text-right" onClick={e => e.stopPropagation()}>
                      <div className="flex items-center justify-end gap-1.5">
                        {canWriteOrBook && canWrite ? (
                          <button
                            type="button"
                            onClick={() => handleDirectNfcWrite(booking)}
                            className="min-h-[34px] px-3 py-1.5 rounded-lg bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
                          >
                            Write Band
                          </button>
                        ) : !isCancelled && firstWrittenSlot ? (
                          <>
                            {canRedeemHere && (
                              <button
                                type="button"
                                onClick={() =>
                                  setReaderModalState({
                                    booking,
                                    slotIndex: firstUnredeemedSlot?.slotIndex || firstWrittenSlot.slotIndex,
                                    suffix: firstUnredeemedSlot?.suffix || firstWrittenSlot.suffix,
                                    uid: firstUnredeemedSlot?.uid || firstWrittenSlot.uid,
                                  })
                                }
                                className="min-h-[34px] px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
                              >
                                Redeem
                              </button>
                            )}
                            {canWriteOrBook && (
                              <button
                                type="button"
                                onClick={() =>
                                  setRefillModalBooking({
                                    booking,
                                    slotIndex: firstWrittenSlot.slotIndex,
                                  })
                                }
                                title="Add extra points to active wristband"
                                className="min-h-[34px] px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-[#0F766E] text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
                              >
                                + Pts
                              </button>
                            )}
                          </>
                        ) : null}

                        <button
                          type="button"
                          onClick={openDetails}
                          aria-label="Open booking details"
                          className="min-h-[34px] px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
                        >
                          Details
                        </button>
                      </div>
                    </td>
                  </tr>
                  );
                })}

                {filteredBookings.length === 0 && (
                  <tr>
                    <td colSpan={canWriteOrBook ? 6 : 5} className="p-12 text-center text-slate-400 text-sm font-medium">
                      No matching bookings found.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>

          {/* Minimalist Paginator Footer */}
          {filteredBookings.length > 0 && (
            <div className="flex flex-col sm:flex-row items-center justify-between gap-3 px-5 py-3.5 border-t border-slate-200 text-xs font-semibold text-slate-600">
              <div className="flex items-center gap-2.5">
                <span>Rows per page</span>
                <select
                  value={pageSize}
                  onChange={e => setPageSize(Number(e.target.value))}
                  className="bg-white border border-slate-200 rounded-lg px-2.5 py-1 font-bold outline-none text-slate-900"
                >
                  <option value={25}>25</option>
                  <option value={50}>50</option>
                  <option value={100}>100</option>
                  <option value={250}>250</option>
                </select>
                <span className="tabular-nums">
                  {Math.min(filteredBookings.length, (currentPage - 1) * pageSize + 1)}–{Math.min(filteredBookings.length, currentPage * pageSize)} of {filteredBookings.length}
                </span>
              </div>

              <div className="flex items-center gap-1.5 font-medium text-slate-600">
                <button
                  onClick={() => setCurrentPage(1)}
                  disabled={currentPage === 1}
                  className="px-3 py-1 bg-[#F4F5F7] rounded-full hover:bg-slate-200/70 disabled:opacity-40 cursor-pointer"
                >
                  First
                </button>
                <button
                  onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                  disabled={currentPage === 1}
                  className="px-3 py-1 bg-[#F4F5F7] rounded-full hover:bg-slate-200/70 disabled:opacity-40 cursor-pointer"
                >
                  Prev
                </button>
                <span className="px-2.5 py-1 text-slate-900 font-mono tabular-nums">
                  {currentPage} / {totalPages}
                </span>
                <button
                  onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                  disabled={currentPage === totalPages}
                  className="px-3 py-1 bg-[#F4F5F7] rounded-full hover:bg-slate-200/70 disabled:opacity-40 cursor-pointer"
                >
                  Next
                </button>
                <button
                  onClick={() => setCurrentPage(totalPages)}
                  disabled={currentPage === totalPages}
                  className="px-3 py-1 bg-[#F4F5F7] rounded-full hover:bg-slate-200/70 disabled:opacity-40 cursor-pointer"
                >
                  Last
                </button>
              </div>
            </div>
          )}
          </div>
        );
      })()}

      {/* 2. CHRONOLOGICAL OPERATIONS DAILY SCHEDULE / DISPATCH */}
      {viewMode === 'daily' && (
        <div className="space-y-4 animate-in fade-in duration-200">
          
          {/* Daily Schedule Navigation Strip */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-2xs flex flex-col sm:flex-row items-center justify-between gap-4">
            <div className="flex items-center gap-2">
              <button
                onClick={() => setTargetDailyDate(format(addDays(parseISO(targetDailyDate), -1), 'yyyy-MM-dd'))}
                className="p-2 hover:bg-slate-50 border border-slate-200 rounded-lg text-slate-500 hover:text-slate-900 transition-colors cursor-pointer"
              >
                <Icons.ChevronLeft className="h-4 w-4" />
              </button>
              <h3 className="text-sm font-bold text-slate-900 min-w-[200px] text-center">
                {format(parseISO(targetDailyDate), 'EEEE, d MMMM yyyy')}
              </h3>
              <button
                onClick={() => setTargetDailyDate(format(addDays(parseISO(targetDailyDate), 1), 'yyyy-MM-dd'))}
                className="p-2 hover:bg-slate-50 border border-slate-200 rounded-lg text-slate-500 hover:text-slate-900 transition-colors cursor-pointer"
              >
                <Icons.ChevronRight className="h-4 w-4" />
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <input
                type="date"
                value={targetDailyDate}
                onChange={e => setTargetDailyDate(e.target.value)}
                className="bg-white border border-slate-200 rounded-lg px-3 py-1.5 text-xs font-semibold outline-none block text-slate-700"
              />
              <button
                onClick={() => setTargetDailyDate(format(new Date(), 'yyyy-MM-dd'))}
                className="px-3.5 py-1.5 hover:bg-slate-50 border border-slate-200 font-semibold text-xs rounded-lg transition-colors text-slate-700 cursor-pointer"
              >
                Today
              </button>
              <button
                onClick={handleCopyWhatsappBriefing}
                className="px-4 py-1.5 bg-primary hover:bg-primary-hover text-white font-semibold text-xs rounded-lg transition-colors flex items-center gap-1.5 shadow-2xs cursor-pointer"
              >
                <Icons.Copy className="h-3.5 w-3.5" /> Copy Dispatch Note
              </button>
            </div>
          </div>

          {/* Daily level dispatch aggregations card info */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 tabular-nums">
            <div className="bg-white border p-3.5 rounded-xl border-slate-200">
              <p className="text-xs font-medium text-slate-500">Total tours today</p>
              <p className="text-xl font-bold text-slate-900 mt-0.5">{dailyScheduleStats.total} Runs</p>
            </div>
            <div className="bg-white border p-3.5 rounded-xl border-slate-200">
              <p className="text-xs font-medium text-slate-500">Passenger volume</p>
              <p className="text-xl font-bold text-primary mt-0.5">{dailyScheduleStats.pax} Guests</p>
            </div>
            <div className="bg-white border p-3.5 rounded-xl border-emerald-200 bg-emerald-50/30">
              <p className="text-xs font-medium text-emerald-700">Dispatched crews</p>
              <p className="text-xl font-bold text-emerald-800 mt-0.5">{dailyScheduleStats.assigned} Guides</p>
            </div>
            <div className="bg-red-50/60 border p-3.5 rounded-xl border-red-200">
              <p className="text-xs font-medium text-red-700">Remaining vacancies</p>
              <p className="text-xl font-bold text-red-700 mt-0.5">{dailyScheduleStats.unassigned} Vacant</p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {targetDailyBookings.map((b) => {
              const paxCount = (b.participants?.adults || 0) + (b.participants?.children || 0);
              const isUrgentUnassigned = b.status !== 'cancelled' && !b.assignedGuideId;

              return (
                <div
                  key={b.id}
                  onClick={() => {
                    setGlobalSelectedBooking(b);
                    setOriginalBooking(b);
                    setIsBookingDetailOpen(true);
                  }}
                  className={cn(
                    "bg-white rounded-xl border p-4 hover:shadow-md transition-all cursor-pointer flex flex-col justify-between space-y-3 relative group tabular-nums",
                    b.status === 'cancelled' ? "border-rose-200 opacity-60" :
                    isUrgentUnassigned ? "border-red-200 bg-red-50/30 hover:border-red-300" :
                    "border-slate-200 hover:border-primary"
                  )}
                >
                  <div className="space-y-2.5">
                    
                    {/* Departure Slot Header */}
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-1.5 text-xs text-slate-500">
                        <Icons.Clock className="h-4 w-4 text-primary" />
                        <span className="font-bold text-slate-900 text-sm">{b.time || "Clock Pending"}</span>
                      </div>
                      <span className={cn(
                        "inline-block px-2 py-0.5 rounded text-[11px] font-semibold border capitalize",
                        b.status === 'confirmed' ? "bg-brand-soft text-primary-hover border-brand-border" :
                        b.status === 'completed' ? "bg-emerald-50 text-emerald-700 border-emerald-200" :
                        b.status === 'cancelled' ? "bg-rose-50 text-rose-700 border-rose-200" :
                        "bg-red-50 text-red-700 border-red-200"
                      )}>
                        {b.status}
                      </span>
                    </div>

                    {/* Booking Title */}
                    <div>
                      <span className="font-mono text-[11px] font-medium text-slate-400">#{b.id.slice(-8)}</span>
                      <h4 className="font-bold text-sm text-slate-900 group-hover:text-primary transition-colors line-clamp-2 mt-0.5">
                        {b.tourTitle}
                      </h4>
                      <p className="text-xs text-slate-500 mt-0.5">
                        {b.packageName}
                      </p>
                    </div>

                    {/* Customer Info segment */}
                    <div className="bg-slate-50 p-2.5 rounded-lg border border-slate-200/80 text-xs space-y-1">
                      <div className="flex justify-between">
                        <span className="text-slate-500 font-medium">Guest Lead</span>
                        <span className="font-semibold text-slate-900 text-right max-w-[160px] truncate">{b.customerData.fullName}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-500 font-medium">Passenger Load</span>
                        <span className="font-semibold text-primary font-mono">{paxCount} Seats ({b.participants?.adults}A, {b.participants?.children}C)</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-500 font-medium">Phone / Contact</span>
                        <span className="font-medium text-slate-700 select-all truncate">+{b.customerData.phone}</span>
                      </div>
                    </div>

                    {b.customerData.pickupAddress && (
                      <div className="text-[10px] font-bold text-gray-500 flex items-start gap-1 p-1">
                        <Icons.MapPin className="h-3 w-3 text-red-400 shrink-0 mt-0.5" />
                        <span className="line-clamp-2 leading-tight">Pickup: {b.customerData.pickupAddress}</span>
                      </div>
                    )}
                  </div>

                  {/* Guide Assignment Section inside Row */}
                  <div className="pt-2 border-t border-gray-50" onClick={e => e.stopPropagation()}>
                    {b.status === 'cancelled' ? (
                      <div className="bg-red-50 text-red-700 text-xs font-bold py-2 rounded-lg text-center">
                        Trip Cancelled
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between">
                          <label className="text-xs font-semibold text-gray-500">Assigned Driver/Guide</label>
                          {b.assignedGuideId ? (
                            <span className="text-[10px] font-semibold text-primary bg-orange-50 px-1.5 py-0.5 rounded">Dispatched</span>
                          ) : (
                            <span className="text-[10px] font-semibold text-red-700 bg-red-50 px-1.5 py-0.5 rounded">Needs Assignment</span>
                          )}
                        </div>
                        <EntitySearchCombobox
                          size="xs"
                          options={guides.map((g) => ({
                            id: g.id,
                            label: g.name,
                            sublabel: g.whatsapp ? `+${g.whatsapp}` : undefined,
                            category: 'Guide / Driver',
                            keywords: `${g.name} ${g.whatsapp || ''}`,
                          }))}
                          value={b.assignedGuideId || ''}
                          placeholder="Search & assign driver/guide..."
                          emptyLabel="No matching guides"
                          onSelect={(opt) => handleQuickAssignGuide(b, opt ? opt.id : '')}
                          inputClassName={cn(
                            b.assignedGuideId
                              ? 'bg-emerald-50/70 text-emerald-900 border-emerald-200'
                              : 'bg-red-50/60 text-red-900 border-red-200'
                          )}
                        />
                      </div>
                    )}
                  </div>
                </div>
              );
            })}

            {targetDailyBookings.length === 0 && (
              <div className="col-span-full py-20 text-center bg-gray-50/20 border border-gray-150 border-dashed rounded-2xl">
                <Icons.Sparkles className="h-8 w-8 text-gray-300 mx-auto mb-2" />
                <p className="text-gray-400 font-semibold text-xs text-center">No active departures scheduled for this day</p>
              </div>
            )}
          </div>
        </div>
      )}

      {/* 3. MONTHLY SCHEDULE CALENDAR IN COMBINATION WITH DROP DOWNS */}
      {viewMode === 'calendar' && (
        <div className="space-y-4 animate-in fade-in duration-200">
          
          <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-2xs">
            <div className="flex flex-col sm:flex-row items-center justify-between gap-4 mb-5">
              <div className="flex items-center gap-2">
                <button 
                  onClick={handlePrevMonth} 
                  className="p-2 hover:bg-slate-50 border border-slate-200 rounded-lg text-slate-500 hover:text-slate-900 transition-colors cursor-pointer"
                >
                  <Icons.ChevronLeft className="h-4 w-4" />
                </button>
                <h3 className="text-sm font-bold text-slate-900 min-w-[200px] text-center">
                  {format(calendarMonthStart, 'MMMM yyyy')}
                </h3>
                <button 
                  onClick={handleNextMonth} 
                  className="p-2 hover:bg-slate-50 border border-slate-200 rounded-lg text-slate-500 hover:text-slate-900 transition-colors cursor-pointer"
                >
                  <Icons.ChevronRight className="h-4 w-4" />
                </button>
              </div>

              <div className="flex items-center gap-2">
                <button
                  onClick={goToToday}
                  className="px-4 py-1.5 bg-primary hover:bg-primary-hover text-white font-semibold text-xs rounded-lg transition-colors flex items-center gap-1.5 shadow-2xs cursor-pointer"
                >
                  <Icons.Calendar className="h-3.5 w-3.5" /> Back to today
                </button>
              </div>
            </div>

            <div className="grid grid-cols-7 gap-px rounded-xl overflow-hidden bg-slate-200 border border-slate-200">
              {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(day => (
                <div key={day} className="bg-slate-50 py-2.5 text-center">
                  <span className="text-xs font-semibold text-slate-500">{day}</span>
                </div>
              ))}
              
              {calendarDays.map((day, idx) => {
                const dayBookings = getBookingsForDay(day);
                const isSelected =
                  selectedYear !== 'all' &&
                  selectedMonth !== 'all' &&
                  selectedDay !== 'all' &&
                  isSameDay(day, new Date(`${selectedYear}-${selectedMonth}-${selectedDay}`));
                const isCurrentMonth = isSameMonth(day, calendarMonthStart);
                const totalPaxCount = dayBookings.reduce((sum, b) => sum + ((b.participants?.adults || 0) + (b.participants?.children || 0)), 0);

                return (
                  <div 
                    key={idx}
                    onClick={() => {
                      setSelectedDay(format(day, 'dd'));
                      setSelectedMonth(format(day, 'MM'));
                      setSelectedYear(format(day, 'yyyy'));
                      setViewMode('list'); // Jump straight into target listings!
                    }}
                    className={cn(
                      "min-h-[100px] bg-white p-2.5 transition-all cursor-pointer relative flex flex-col justify-between hover:bg-brand-soft/40 tabular-nums",
                      !isCurrentMonth && "bg-slate-50/70 text-slate-300",
                      isToday(day) && "bg-brand-soft/60"
                    )}
                  >
                    <div className="flex justify-between items-start">
                      <span className={cn(
                        "text-xs font-semibold transition-colors",
                        !isCurrentMonth ? "text-slate-300" : isToday(day) ? "text-primary font-bold text-sm" : "text-slate-700",
                        isSelected && "text-primary-hover font-bold"
                      )}>
                        {format(day, 'd')}
                      </span>
                      {dayBookings.length > 0 && isCurrentMonth && (
                        <span className={cn(
                          "flex h-2 w-2 rounded-full",
                          dayBookings.some(b => b.status === 'pending') ? "bg-brand-amber" : "bg-primary"
                        )} />
                      )}
                    </div>

                    {dayBookings.length > 0 && isCurrentMonth && (
                      <div className="space-y-0.5">
                        <div className="text-xs font-bold text-slate-900 leading-none">
                          {dayBookings.length} Tours
                        </div>
                        <div className="text-[11px] font-medium text-slate-500 flex items-center gap-1 whitespace-nowrap">
                          <Icons.Users className="h-3 w-3 text-primary" />
                          {totalPaxCount} Pax
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Modals for Unified Single-Page Operations */}
      <ManualBookingModal
        isOpen={isCreateModalOpen}
        onClose={() => setIsCreateModalOpen(false)}
        onSuccess={() => {
          // realtime snapshot in Admin.tsx automatically updates bookings list
        }}
        tours={tours}
      />

      <OtaImportModal
        isOpen={isImportModalOpen}
        onClose={() => setIsImportModalOpen(false)}
        onSuccess={() => {
          // realtime snapshot in Admin.tsx automatically updates bookings list
        }}
        tours={tours}
        commSettings={commSettings}
      />

      <RfidBookingDetailModal
        booking={selectedRfidBooking}
        isOpen={isRfidModalOpen}
        onClose={() => {
          setIsRfidModalOpen(false);
          setSelectedRfidBooking(null);
        }}
      />

      <RfidHardwareWriterModal
        booking={hardwareWriteBooking}
        isOpen={isHardwareWriterOpen}
        onClose={() => {
          setIsHardwareWriterOpen(false);
          setHardwareWriteBooking(null);
        }}
      />

      {writerModalBooking && canWriteOrBook && (
        <div
          className="fixed inset-0 z-[210] bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5 overflow-y-auto"
          onClick={() => setWriterModalBooking(null)}
        >
          <div
            className="w-full max-w-3xl bg-white rounded-xl border border-slate-200 p-4 sm:p-5 shadow-xl max-h-[92vh] overflow-y-auto space-y-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-2.5 border-b border-slate-200">
              <div>
                <h2 className="text-base font-bold text-slate-950 tracking-tight">Write NFC Wristband</h2>
                <p className="text-xs font-medium text-slate-500">
                  Auto-advances through group bands and closes automatically when complete
                </p>
              </div>
              <button
                type="button"
                onClick={() => setWriterModalBooking(null)}
                aria-label="Close write modal"
                className="h-9 w-9 rounded-lg border border-slate-200 bg-white text-slate-500 hover:text-slate-950 hover:bg-slate-50 flex items-center justify-center cursor-pointer"
              >
                <Icons.X className="h-4 w-4" />
              </button>
            </div>
            <NfcWriteView
              bookings={bookings}
              wristbands={wristbands}
              effectiveRole={resolvedRole}
              initialBookingId={writerModalBooking.id}
              initialPhysicalBandId={initialPhysicalBandId || undefined}
              onWriteRecorded={() => onClearPhysicalBandId?.()}
              focusedBookingOnly
              onClose={() => setWriterModalBooking(null)}
            />
          </div>
        </div>
      )}

      {readerModalState && canRedeemHere && (
        <div
          className="fixed inset-0 z-[210] bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5 overflow-y-auto"
          onClick={() => setReaderModalState(null)}
        >
          <div
            className="w-full max-w-2xl bg-white rounded-xl border border-slate-200 p-4 sm:p-5 shadow-xl max-h-[92vh] overflow-y-auto space-y-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-2.5 border-b border-slate-200">
              <div>
                <h2 className="text-base font-bold text-slate-950 tracking-tight">
                  Redeem NFC Band · {readerModalState.booking.customerData.fullName}
                </h2>
                <p className="text-xs font-medium text-slate-500">
                  #{readerModalState.booking.id.slice(-6).toUpperCase()} · {readerModalState.booking.date} · Auto-advances or closes after redeem
                </p>
              </div>
              <button
                type="button"
                onClick={() => setReaderModalState(null)}
                aria-label="Close redeem modal"
                className="h-9 w-9 rounded-lg border border-slate-200 bg-white text-slate-500 hover:text-slate-950 hover:bg-slate-50 flex items-center justify-center cursor-pointer"
              >
                <Icons.X className="h-4 w-4" />
              </button>
            </div>
            <NfcReadView
              bookings={bookings}
              wristbands={wristbands}
              effectiveRole={resolvedRole}
              initialBookingId={readerModalState.booking.id}
              initialSlotIndex={readerModalState.slotIndex}
              initialSuffix={readerModalState.suffix}
              initialUid={readerModalState.uid}
              onClose={() => setReaderModalState(null)}
              onNavigateToWrite={
                canWriteOrBook
                  ? (bookingId) => {
                      const target = bookings.find((b) => b.id === bookingId) || readerModalState.booking;
                      setReaderModalState(null);
                      setWriterModalBooking(target);
                    }
                  : undefined
              }
            />
          </div>
        </div>
      )}

      {refillModalBooking && (() => {
        const liveBooking =
          bookings.find((b) => b.id === refillModalBooking.booking.id) ||
          refillModalBooking.booking;
        const summary = getBookingNfcSummary(liveBooking, wristbands);
        const writtenSlots = summary.slots.filter((s) => s.written);
        const activeSlot =
          writtenSlots.find((s) => s.slotIndex === refillModalBooking.slotIndex) ||
          writtenSlots[0];
        if (!activeSlot) return null;
        const wb =
          wristbands.find(
            (w) =>
              w.id === activeSlot.bandDocId ||
              (w.bookingId === liveBooking.id && w.slotIndex === activeSlot.slotIndex)
          ) || null;
        const currentPoints =
          wb?.pointsBalance !== undefined
            ? Number(wb.pointsBalance)
            : Number(liveBooking.pointsBalance ?? liveBooking.packagePoints ?? 0);
        return (
          <BandRefillModal
            isOpen
            onClose={() => setRefillModalBooking(null)}
            guestName={liveBooking.customerData.fullName}
            bandCode={activeSlot.bandCode}
            bandDocId={activeSlot.bandDocId}
            bandBookingId={activeSlot.bandBookingId}
            bandSuffix={activeSlot.suffix}
            uid={activeSlot.uid || wb?.uid || activeSlot.bandBookingId}
            customerId={resolveCustomerIdFromBooking(liveBooking)}
            bookingId={liveBooking.id}
            slotIndex={activeSlot.slotIndex}
            slotLabel={activeSlot.label}
            totalSlots={summary.required}
            phone={liveBooking.customerData?.phone || ''}
            gtCode={liveBooking.gtCode || ''}
            tourTitle={liveBooking.tourTitle || ''}
            locker={wb?.lockerNumber || ''}
            entitlements={wb?.entitlements || []}
            wristband={wb}
            currentPoints={currentPoints}
            initialAmount={250}
          />
        );
      })()}
      {/* Step 1 & 2: Guest Booking QR Code & Identity Verification Pass */}
      {qrPassBooking && (
        <div
          className="fixed inset-0 z-[220] bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setQrPassBooking(null)}
        >
          <div
            className="w-full max-w-md bg-white rounded-3xl border border-[#EEF2F6] shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-[#EEF2F6] flex items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">Booking QR &amp; Check-In</h3>
                <p className="text-xs text-slate-500">
                  Step 1–2 · Verify guest identity &amp; link NFC band
                </p>
              </div>
              <button
                type="button"
                onClick={() => setQrPassBooking(null)}
                aria-label="Close QR pass"
                className="h-9 w-9 rounded-full bg-[#F8FAFC] hover:bg-slate-100 text-slate-500 flex items-center justify-center cursor-pointer"
              >
                <Icons.X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-6 space-y-5 text-center">
              <div className="inline-flex flex-col items-center bg-white border border-[#EEF2F6] rounded-2xl p-5">
                <QRCode
                  value={`CASPLA:${qrPassBooking.id}`}
                  size={168}
                  bgColor="#FFFFFF"
                  fgColor="#0F172A"
                />
                <div className="mt-3 font-mono text-lg font-bold text-slate-900 tracking-wider">
                  #{qrPassBooking.id.slice(-6).toUpperCase()}
                </div>
              </div>

              <div className="bg-[#F8FAFC] border border-[#EEF2F6] rounded-2xl p-4 text-left space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500">Guest Name</span>
                  <span className="font-bold text-slate-900">
                    {qrPassBooking.customerData?.fullName || 'Guest'}
                  </span>
                </div>
                {qrPassBooking.customerData?.phone && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-500">WhatsApp / Phone</span>
                    <span className="font-semibold text-slate-900 tabular-nums">
                      {qrPassBooking.customerData.phone}
                    </span>
                  </div>
                )}
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500">Package</span>
                  <span className="font-semibold text-slate-900 text-right truncate max-w-[220px]">
                    {qrPassBooking.tourTitle || 'Tour'}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500">Date &amp; Guests</span>
                  <span className="font-semibold text-slate-900 tabular-nums">
                    {qrPassBooking.date} ·{' '}
                    {Number(qrPassBooking.participants?.adults || 0) +
                      Number(qrPassBooking.participants?.children || 0)}{' '}
                    pax
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500">Total</span>
                  <span className="font-bold text-[#0F766E] tabular-nums">
                    {formatPrice(Number(qrPassBooking.totalAmount || 0))}
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setQrPassBooking(null)}
                  className="flex-1 min-h-[46px] rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
                >
                  Close
                </button>
                {canWriteOrBook && (
                  <button
                    type="button"
                    onClick={() => {
                      const target = qrPassBooking;
                      setQrPassBooking(null);
                      setWriterModalBooking(target);
                    }}
                    className="flex-1 min-h-[46px] rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-bold cursor-pointer inline-flex items-center justify-center gap-1.5"
                  >
                    <Icons.Radio className="h-4 w-4" />
                    <span>Verify &amp; Pair Band</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Step 5: Direct Check-Out & Band Return Modal from Guest Cards */}
      <BandReturnCleanModal
        isOpen={Boolean(checkoutBandTarget)}
        onClose={() => setCheckoutBandTarget(null)}
        wristband={checkoutBandTarget}
        station="Front Desk Check-Out"
      />
    </div>
  );
}
