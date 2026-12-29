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
import { escapeCsvCell, escapeHtml } from "../../lib/security";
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
import { addYmdDays, buildGuestWristbandSlots, getBandWriteEligibility, getBookingNfcSummary, GuestWristbandSlot, StoredWristbandDoc } from "./nfcHubHelpers";
import { getBaliTodayYmd } from "../../lib/pricingEngine";
import QRCode from "react-qr-code";
import BandRefillModal from "./BandRefillModal";
import BandReturnCleanModal from "./BandReturnCleanModal";
import {
  canCreateEditBooking,
  canDirectDelete,
  canManageBandLifecycle,
  canProcessPayments,
  canRedeemBand,
  canWriteBand,
  NormalizedRole,
  normalizeRole,
} from "../../lib/rbac";
import { logSystemEvent } from "../../lib/systemLogger";
import { evaluateBandRecognition } from "../../lib/commissionEngine";
import { getPaymentStatusMeta } from "../../lib/bookingPayment";
import BookingInvoiceModal from "./BookingInvoiceModal";
import EntitySearchCombobox, { EntitySearchOption } from "./EntitySearchCombobox";

interface BookingManagerProps {
  setGlobalSelectedBooking: (booking: Booking | null) => void;
  setOriginalBooking: (booking: Booking | null) => void;
  setIsBookingDetailOpen: (open: boolean) => void;
  setIsEditingTrip?: (val: boolean) => void;
  setBookingDetailFocusField?: (val: 'date' | null) => void;
  setAssignBooking: (booking: Booking | null) => void;
  setIsAssignOpen: (open: boolean) => void;
  handlePrintManifest: (booking: Booking) => void;
  updateBookingStatus: (id: string, status: any) => Promise<void>;
  handleDeleteBooking: (id: string) => Promise<void>;
  allGuides: Guide[];
  currentUserProfile: UserProfile | null;
  bookings: Booking[];
  wristbands?: StoredWristbandDoc[];
  initialView?: 'list' | 'cards' | 'daily' | 'calendar';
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
  setIsEditingTrip,
  setBookingDetailFocusField,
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
  const canRedeemHere = canRedeemBand(resolvedRole);
  const canEditBookings = canCreateEditBooking(resolvedRole, currentUserProfile?.email);
  const canWriteBandsHere = canWriteBand(resolvedRole, currentUserProfile?.email);
  const canManageBandsHere = canManageBandLifecycle(resolvedRole, currentUserProfile?.email);
  const canProcessPaymentHere = canProcessPayments(resolvedRole, currentUserProfile?.email);
  const allowDirectDelete = canDirectDelete(resolvedRole, currentUserProfile?.email);

  // Line 1 Display mode: List (default) | Card | Calendar
  const [viewMode, setViewMode] = useState<'cards' | 'list' | 'daily' | 'calendar'>(() => {
    if (initialView === 'calendar') return 'calendar';
    if (initialView === 'cards') return 'cards';
    const saved = localStorage.getItem("booking_manager_view_mode_v4");
    if (saved === 'cards' || saved === 'list' || saved === 'calendar') {
      return saved;
    }
    return 'list';
  });

  useEffect(() => {
    if (viewMode === 'list' || viewMode === 'cards' || viewMode === 'calendar') {
      localStorage.setItem("booking_manager_view_mode_v4", viewMode);
    }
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
  const [invoiceModalBooking, setInvoiceModalBooking] = useState<Booking | null>(null);
  const [openActionMenuId, setOpenActionMenuId] = useState<string | null>(null);
  const [deleteConfirmBooking, setDeleteConfirmBooking] = useState<Booking | null>(null);
  const [isDeletingBooking, setIsDeletingBooking] = useState(false);
  const [checkoutBandTarget, setCheckoutBandTarget] = useState<StoredWristbandDoc | null>(null);

  // Close row overflow menu on outside click or Escape
  useEffect(() => {
    if (!openActionMenuId) return;
    const handleCloseMenu = () => setOpenActionMenuId(null);
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenActionMenuId(null);
    };
    window.addEventListener('click', handleCloseMenu);
    window.addEventListener('keydown', handleKey);
    return () => {
      window.removeEventListener('click', handleCloseMenu);
      window.removeEventListener('keydown', handleKey);
    };
  }, [openActionMenuId]);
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
  const [sortField, setSortField] = useState<'participation_date' | 'booking_date'>('participation_date');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

  const getBookingCreatedMs = (booking: Booking): number => {
    const raw: any = booking.createdAt;
    if (!raw) return 0;
    if (typeof raw?.toMillis === 'function') return raw.toMillis();
    if (typeof raw?.toDate === 'function') return raw.toDate().getTime();
    if (typeof raw?.seconds === 'number') return raw.seconds * 1000;
    if (typeof raw === 'number') return raw;
    const parsed = new Date(raw).getTime();
    return Number.isFinite(parsed) ? parsed : 0;
  };

  const formatShortBookingDate = (booking: Booking): string => {
    const ms = getBookingCreatedMs(booking);
    if (!ms) return '';
    try {
      return format(new Date(ms), 'dd MMM yy');
    } catch {
      return '';
    }
  };

  const handleToggleSort = (field: 'participation_date' | 'booking_date') => {
    if (sortField === field) {
      setSortDir((prev) => (prev === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortField(field);
      setSortDir('desc');
    }
    setCurrentPage(1);
  };

  // Line 3 Filter defaults: Date = All, Status = All, Band Status = All
  const [selectedYear, setSelectedYear] = useState<string>("all");
  const [selectedMonth, setSelectedMonth] = useState<string>("all");
  const [selectedDay, setSelectedDay] = useState<string>("all");
  const [dateFilterType] = useState<'tour' | 'booked'>('tour');
  const [customRange, setCustomRange] = useState<{ start: string; end: string }>({ start: "", end: "" });
  const [quickShortcut, setQuickShortcut] = useState<string>("all");

  // Grid/Data filters
  const [filterStatus, setFilterStatus] = useState<string>("all");
  const [filterGuideState, setFilterGuideState] = useState<string>("all");
  const [filterSource, setFilterSource] = useState<string>("all");
  const [filterTourId, setFilterTourId] = useState<string>("all");
  const [filterNfcStatus, setFilterNfcStatus] = useState<'all' | 'written' | 'not_written'>(
    initialNfcFilter || 'all'
  );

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
      setViewMode((prev) => (prev === 'cards' ? 'cards' : 'list'));
      setFilterNfcStatus(initialNfcFilter);
      if (initialNfcFilter === 'not_written') {
        setQuickShortcut('all');
      }
    }
  }, [initialNfcFilterToken, initialNfcFilter]);

  // Auto-open inline NFC Write modal when navigated directly from Dashboard Today Task
  useEffect(() => {
    if (!initialWriteBookingId) return;
    const target = bookings.find((b) => b.id === initialWriteBookingId);
    if (target) {
      handleDirectNfcWrite(target);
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

  // Guides list
  const guides = useMemo(() => {
    return allGuides;
  }, [allGuides]);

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
        if (resolvedRole === 'agent' && currentUserProfile?.uid) {
          return b.userId === currentUserProfile.uid || b.agentId === currentUserProfile.uid;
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
        if (filterStatus === 'all') return true;
        if (filterStatus === 'paid') {
          return b.paymentStatus === 'paid' && b.status !== 'cancelled' && b.status !== 'no_show';
        }
        if (filterStatus === 'unpaid') {
          return b.paymentStatus !== 'paid' && b.status !== 'cancelled' && b.status !== 'no_show';
        }
        if (filterStatus === 'pending') {
          return (b.paymentStatus || 'pending') === 'pending' && b.status !== 'cancelled' && b.status !== 'no_show';
        }
        if (filterStatus === 'invoiced') {
          return b.paymentStatus === 'invoiced' && b.status !== 'cancelled' && b.status !== 'no_show';
        }
        if (filterStatus === 'partially_paid') {
          return b.paymentStatus === 'partially_paid' && b.status !== 'cancelled' && b.status !== 'no_show';
        }
        if (filterStatus === 'pending_ota_payout') {
          return b.paymentStatus === 'pending_ota_payout' && b.status !== 'cancelled' && b.status !== 'no_show';
        }
        if (filterStatus === 'cancelled') return b.status === 'cancelled';
        if (filterStatus === 'no_show') return b.status === 'no_show';
        if (filterStatus === 'completed') return b.status === 'completed';
        return b.status === filterStatus;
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
          (b.agentBookingId || "").toLowerCase().includes(q) ||
          (b.paymentId || "").toLowerCase().includes(q) ||
          (b.customerData?.fullName || "").toLowerCase().includes(q) ||
          (b.customerData?.email || "").toLowerCase().includes(q) ||
          (b.customerData?.phone || "").toLowerCase().includes(q) ||
          (b.customerData?.pickupAddress || "").toLowerCase().includes(q) ||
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
      else if (
        norm.startsWith('OTA') ||
        /viator|getyourguide|gyg|klook|airbnb|trip\.com|tripcom|traveloka|expedia|agoda|tiket|pelago/i.test(
          b.bookingSource || ''
        )
      )
        ota++;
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
        return (
          norm.startsWith('OTA') ||
          /viator|getyourguide|gyg|klook|airbnb|trip\.com|tripcom|traveloka|expedia|agoda|tiket|pelago/i.test(
            b.bookingSource || ''
          )
        );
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

  // Stage 3: Apply NFC Written / Need Written toggle and sort for the table/cards view
  const filteredBookings = useMemo(() => {
    return bookingsBeforeNfcFilter
      .filter(b => {
        if (filterNfcStatus === 'written') return b.status !== 'cancelled' && isBookingNfcWritten(b);
        if (filterNfcStatus === 'not_written') return b.status !== 'cancelled' && !isBookingNfcWritten(b);
        return true;
      })
      .sort((a, b) => {
        const factor = sortDir === 'asc' ? 1 : -1;
        if (sortField === 'booking_date') {
          const diff = getBookingCreatedMs(a) - getBookingCreatedMs(b);
          if (diff !== 0) return diff * factor;
          return (a.id || '').localeCompare(b.id || '') * factor;
        }
        const dateCmp = String(a.date || '').localeCompare(String(b.date || ''));
        if (dateCmp !== 0) return dateCmp * factor;
        return String(a.time || '').localeCompare(String(b.time || '')) * factor;
      });
  }, [bookingsBeforeNfcFilter, filterNfcStatus, wristbands, sortField, sortDir]);

  const openBookingModal = (
    booking: Booking,
    opts?: { edit?: boolean; focusDate?: boolean }
  ) => {
    setGlobalSelectedBooking(booking);
    setOriginalBooking(booking);
    setIsEditingTrip?.(Boolean(opts?.edit));
    setBookingDetailFocusField?.(opts?.focusDate ? 'date' : null);
    setIsBookingDetailOpen(true);
  };

  const getBookingLifecycleBadge = (
    booking: Booking,
    nfcSummary: ReturnType<typeof getBookingNfcSummary>
  ) => {
    const activeBands = wristbands.filter(
      (w) => w.bookingId === booking.id && w.status !== 'returned' && w.status !== 'lost'
    );
    const hasPartialItemRedeem = nfcSummary.slots.some(
      (s) => s.redeemedCount > 0 && !s.redeemed
    );

    if (booking.status === 'cancelled') {
      return {
        label: 'Cancelled',
        dotClass: 'bg-rose-500',
        textClass: 'text-rose-700',
        bannerClass: 'bg-rose-50/70 border-rose-200 text-rose-800',
      };
    }
    if (booking.status === 'no_show') {
      return {
        label: 'No Show',
        dotClass: 'bg-amber-500',
        textClass: 'text-amber-800',
        bannerClass: 'bg-amber-50/70 border-amber-200 text-amber-800',
      };
    }
    if (
      booking.status === 'completed' ||
      (nfcSummary.written > 0 && activeBands.length === 0 && nfcSummary.redeemed > 0)
    ) {
      return {
        label: 'Completed',
        dotClass: 'bg-slate-600',
        textClass: 'text-slate-800',
        bannerClass: 'bg-slate-50 border-slate-200 text-slate-800',
      };
    }
    if (nfcSummary.written === 0) {
      return {
        label: 'Unwritten',
        dotClass: 'bg-rose-500',
        textClass: 'text-rose-700',
        bannerClass: 'bg-[#F0FDFA] border-[#99F6E4] text-[#0F766E]',
      };
    }
    if (nfcSummary.redeemed >= nfcSummary.required && nfcSummary.required > 0) {
      return {
        label: 'Redeemed',
        dotClass: 'bg-emerald-600',
        textClass: 'text-emerald-700',
        bannerClass: 'bg-emerald-50 border-emerald-200 text-emerald-900',
      };
    }
    if (nfcSummary.redeemedAnyCount > 0 || hasPartialItemRedeem) {
      return {
        label: 'Partially Redeemed',
        dotClass: 'bg-amber-500',
        textClass: 'text-amber-700',
        bannerClass: 'bg-amber-50/70 border-amber-200 text-amber-900',
      };
    }
    return {
      label: 'Written',
      dotClass: 'bg-[#0F766E]',
      textClass: 'text-[#0F766E]',
      bannerClass: 'bg-emerald-50 border-emerald-200 text-emerald-900',
    };
  };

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

  // Booking Dashboard Summary Card Metrics (role-scoped active bookings across all dates/channels)
  const summaryCardStats = useMemo(() => {
    const todayStr = getBaliTodayYmd();
    const tomorrowStr = addYmdDays(todayStr, 1);

    const activeScoped = bookings.filter((b) => {
      if (b.status === 'cancelled') return false;
      if (resolvedRole === 'agent' && currentUserProfile?.uid) {
        return b.userId === currentUserProfile.uid || b.agentId === currentUserProfile.uid;
      }
      return true;
    });

    const todayList = activeScoped.filter((b) => b.date === todayStr);
    const tomorrowList = activeScoped.filter((b) => b.date === tomorrowStr);
    const unwrittenList = activeScoped.filter((b) => !isBookingNfcWritten(b));
    const writtenList = activeScoped.filter((b) => isBookingNfcWritten(b));

    const sumPax = (arr: Booking[]) =>
      arr.reduce(
        (s, b) =>
          s +
          Math.max(
            1,
            Number(b.participants?.adults || 0) + Number(b.participants?.children || 0)
          ),
        0
      );

    const paidList = activeScoped.filter((b) => b.paymentStatus === 'paid');
    const unpaidList = activeScoped.filter((b) => b.paymentStatus !== 'paid');
    const sumAmount = (arr: Booking[]) =>
      arr.reduce((s, b) => s + Math.max(0, Number(b.totalAmount || 0)), 0);

    return {
      todayCount: todayList.length,
      todayPax: sumPax(todayList),
      tomorrowCount: tomorrowList.length,
      tomorrowPax: sumPax(tomorrowList),
      unwrittenCount: unwrittenList.length,
      unwrittenBands: unwrittenList.reduce(
        (s, b) => s + Math.max(1, getBookingNfcSummary(b, wristbands).required - getBookingNfcSummary(b, wristbands).written),
        0
      ),
      writtenCount: writtenList.length,
      writtenBands: writtenList.reduce(
        (s, b) => s + getBookingNfcSummary(b, wristbands).written,
        0
      ),
      paidCount: paidList.length,
      paidAmountIDR: sumAmount(paidList),
      unpaidCount: unpaidList.length,
      unpaidAmountIDR: sumAmount(unpaidList),
    };
  }, [bookings, wristbands, currentUserProfile, resolvedRole]);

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
      const summary = getBookingNfcSummary(booking, wristbands);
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
        guestName: `${booking.customerData?.fullName || 'Guest'} (${slot.label})`,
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
        title: `${res.bandCode} (${slot.label}) Written (${doneNow}/${summary.required}) · ${booking.customerData?.fullName || 'Guest'}`,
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
    const writeWindow = getBandWriteEligibility(booking.date);
    if (!writeWindow.allowed) {
      setNfcBannerState({
        status: 'error',
        title: `Write Locked (${writeWindow.writableFromYmd ? `From ${writeWindow.writableFromYmd}` : 'Future Date'})`,
        message: writeWindow.reason || 'Only Today and Tomorrow bookings can be written today.',
      });
      return;
    }
    nfcAbortRef.current?.abort();
    nfcAbortRef.current = null;
    setNfcBannerState(null);
    setWriterModalBooking(booking);
  };

  const handleDirectUidReadAndBind = async (booking: Booking) => {
    const writeWindow = getBandWriteEligibility(booking.date);
    if (!writeWindow.allowed) {
      setNfcBannerState({
        status: 'error',
        title: `Write Locked (${writeWindow.writableFromYmd ? `From ${writeWindow.writableFromYmd}` : 'Future Date'})`,
        message: writeWindow.reason || 'Only Today and Tomorrow bookings can be written today.',
      });
      return;
    }
    nfcAbortRef.current?.abort();
    const hasWebNfc =
      typeof window !== 'undefined' && 'NDEFReader' in window && window.isSecureContext;
    if (!hasWebNfc) return;

    const summary = getBookingNfcSummary(booking, wristbands);
    const slot = nfcBannerSlot || summary.slots.find((s) => !s.written) || summary.slots[0];

    try {
      const controller = new AbortController();
      nfcAbortRef.current = controller;
      setNfcBannerState({
        status: 'listening_web_nfc',
        title: `Tap ${slot.bandCode} (${slot.label}) to Read UID · ${booking.customerData?.fullName || 'Guest'}`,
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
    dispatchMsg += `Name of guest: ${booking.customerData?.fullName || 'Guest'}\n`;
    dispatchMsg += `No of guest: ${booking.participants?.adults || 0} Adults, ${booking.participants?.children || 0} Children\n`;
    dispatchMsg += `Pick up address: ${booking.customerData?.pickupAddress || 'N/A'}\n`;
    dispatchMsg += `Guest Whatsapp Number: ${booking.customerData?.phone || 'N/A'}\n`;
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
      
      let customerMsg = `*Guide Assigned*\n\nHello ${booking.customerData?.fullName || 'Guest'}, we have assigned a guide for your tour "${booking.tourTitle}" on ${booking.date}.\n\n*Your Guide:* ${guide.name}\n*Guide WhatsApp:* ${guide.whatsapp}\n\nOur guide will contact you soon for pickup details. Enjoy your trip!`;
      
      if (settings?.whatsappTemplates?.guide_assigned?.enabled) {
        const template = settings.whatsappTemplates.guide_assigned.message;
        customerMsg = generateBookingMessage(template, packagedBooking);
      }
      
      await sendCustomWhatsApp(booking.customerData?.phone || '', customerMsg, packagedBooking, false, true);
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
    if (!allowDirectDelete) {
      alert("Permission Required: Deleting bookings requires Manager or Superadmin approval. Open a booking row to submit a Manager delete request.");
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
      b.id, b.date, b.time || 'N/A', b.customerData?.fullName || 'Guest', b.customerData?.phone || '', b.customerData?.email || '',
      b.customerData?.nationality || b.customerData?.country || 'N/A', b.tourTitle, b.packageName,
      `Adults: ${b.participants?.adults || 0} - Children: ${b.participants?.children || 0}`, b.totalAmount,
      b.bookingSource || 'Direct', b.status, b.assignedGuideName || '🚨 UNASSIGNED',
      (b.internalNotes || '').replace(/\r?\n|\r/g, ' ')
    ]);

    const finalCSVString = [
      headers.map(escapeCsvCell).join(','),
      ...dataCSV.map(row => row.map(escapeCsvCell).join(','))
    ].join('\n');

    const byteBlob = new Blob([finalCSVString], { type: 'text/csv;charset=utf-8;' });
    const dynamicURL = URL.createObjectURL(byteBlob);
    const trigger = document.createElement("a");
    trigger.setAttribute("href", dynamicURL);
    trigger.setAttribute("download", `spreadsheet_bookings_${format(new Date(), 'yyyy-MM-dd')}.csv`);
    document.body.appendChild(trigger);
    trigger.click();
    document.body.removeChild(trigger);
    URL.revokeObjectURL(dynamicURL);
  };

  // Landscape optimized printable manifest generator
  const triggerLandscapePrintPdf = () => {
    const printer = window.open('', '_blank');
    if (!printer) return;
    printer.opener = null;

    const manifestTableRows = filteredBookings.map(b => `
      <tr style="border-bottom: 1px solid #e1e8ed; font-size: 11px;">
        <td style="padding: 6px 10px; font-family: monospace; font-weight: bold; color: #1e293b;">#${escapeHtml(String(b.id || '').slice(-8))}</td>
        <td style="padding: 6px 10px;">${escapeHtml(b.date || '')} <br><small style="color:#64748b; font-weight: bold;">${escapeHtml(b.time || '')}</small></td>
        <td style="padding: 6px 10px; font-weight: bold; color: #0f172a;">${escapeHtml(b.customerData?.fullName || 'Guest')}<br><small style="color: #64748b; font-weight: normal;">+${escapeHtml(b.customerData?.phone || '')}</small></td>
        <td style="padding: 6px 10px;"><strong>${escapeHtml(b.tourTitle || '')}</strong><br><small style="color:#0ea5e9; font-weight: bold;">${escapeHtml(b.packageName || '')}</small></td>
        <td style="padding: 6px 10px; font-weight: bold; text-align: center;">${Number(b.participants?.adults || 0) + Number(b.participants?.children || 0)} PAX<br><span style="font-size: 9px; color:#64748b">${Number(b.participants?.adults || 0)}A, ${Number(b.participants?.children || 0)}C</span></td>
        <td style="padding: 6px 10px; text-align: right; font-family: monospace; font-weight: bold; color: #16a34a;">${escapeHtml(formatPrice(b.totalAmount))}</td>
        <td style="padding: 6px 10px;">
          <span style="display:inline-block; padding: 2.5px 6px; border-radius: 4px; font-size: 8px; font-weight: 900; text-transform: uppercase;
            background-color: ${b.status === 'confirmed' ? '#dcfce7; color: #15803d' : b.status === 'completed' ? '#dbeafe; color: #1d4ed8' : b.status === 'cancelled' ? '#fee2e2; color: #b91c1c' : '#fef3c7; color: #b45309'}">
            ${escapeHtml(b.status || '')}
          </span>
        </td>
        <td style="padding: 6px 10px; font-weight: bold; font-size: 10px;">${b.assignedGuideName ? escapeHtml(b.assignedGuideName) : '<span style="color:#e11d48; font-weight:900;">VACANT</span>'}</td>
        <td style="padding: 6px 10px; font-size: 10px; color:#475569;">${escapeHtml(b.internalNotes || b.customerData?.pickupAddress || '')}</td>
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
        if (resolvedRole === 'agent' && currentUserProfile?.uid) {
          return b.userId === currentUserProfile.uid || b.agentId === currentUserProfile.uid;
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
      briefingText += `   *Customer:* ${b.customerData?.fullName || 'Guest'} (Seats: ${b.participants?.adults || 0}A, ${b.participants?.children || 0}C)\n`;
      briefingText += `   *WhatsApp:* +${b.customerData?.phone || 'N/A'}\n`;
      briefingText += `   *Pickup Address:* ${b.customerData?.pickupAddress || 'No Address Provided'}\n`;
      briefingText += `   *Dispatch Crew:* ${b.assignedGuideName ? `✅ ${b.assignedGuideName} (+${b.assignedGuideWhatsapp})` : '🚨 UNASSIGNED - NEEDS ACTION'}\n`;
      const paymentDispatchTag =
        b.paymentStatus === 'paid'
          ? 'PAID ✅'
          : b.paymentStatus === 'pending_ota_payout'
          ? 'OTA SETTLEMENT (NO CASH) 🏦'
          : b.paymentStatus === 'invoiced'
          ? 'INVOICED (AR) 📄'
          : b.paymentStatus === 'partially_paid'
          ? 'PARTIALLY PAID 💳'
          : 'COLLECT CASH 💵';
      briefingText += `   *Status:* ${b.status.toUpperCase()} | *Collect Value:* ${formatPrice(b.totalAmount)} (${paymentDispatchTag})\n`;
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
        if (currentUserProfile?.role === "agent") {
          return b.userId === currentUserProfile.uid || b.agentId === currentUserProfile.uid;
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

      {/* Booking Summary Cards: Today | Tomorrow | Unwritten | Written (Click to Filter List) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 tabular-nums">
        {(
          [
            {
              id: 'today',
              label: 'Today',
              count: summaryCardStats.todayCount,
              caption: `${summaryCardStats.todayPax} guests scheduled`,
              icon: Icons.CalendarCheck2,
              active:
                quickShortcut === 'today' &&
                filterNfcStatus === 'all' &&
                filterStatus === 'all' &&
                filterSource === 'all',
              onClick: () => {
                const alreadyActive =
                  quickShortcut === 'today' &&
                  filterNfcStatus === 'all' &&
                  filterStatus === 'all' &&
                  filterSource === 'all';
                setFilterNfcStatus('all');
                setFilterStatus('all');
                setFilterSource('all');
                setFilterTourId('all');
                setSelectedYear('all');
                setSelectedMonth('all');
                setSelectedDay('all');
                setCustomRange({ start: '', end: '' });
                setQuickShortcut(alreadyActive ? 'all' : 'today');
                if (viewMode === 'calendar') setViewMode('list');
              },
            },
            {
              id: 'tomorrow',
              label: 'Tomorrow',
              count: summaryCardStats.tomorrowCount,
              caption: `${summaryCardStats.tomorrowPax} guests scheduled`,
              icon: Icons.CalendarClock,
              active:
                quickShortcut === 'tomorrow' &&
                filterNfcStatus === 'all' &&
                filterStatus === 'all' &&
                filterSource === 'all',
              onClick: () => {
                const alreadyActive =
                  quickShortcut === 'tomorrow' &&
                  filterNfcStatus === 'all' &&
                  filterStatus === 'all' &&
                  filterSource === 'all';
                setFilterNfcStatus('all');
                setFilterStatus('all');
                setFilterSource('all');
                setFilterTourId('all');
                setSelectedYear('all');
                setSelectedMonth('all');
                setSelectedDay('all');
                setCustomRange({ start: '', end: '' });
                setQuickShortcut(alreadyActive ? 'all' : 'tomorrow');
                if (viewMode === 'calendar') setViewMode('list');
              },
            },
            ...(resolvedRole === 'accounting'
              ? [
                  {
                    id: 'paid_card',
                    label: 'Paid',
                    count: summaryCardStats.paidCount,
                    caption: formatPrice(summaryCardStats.paidAmountIDR),
                    icon: Icons.CheckCircle2,
                    active:
                      filterStatus === 'paid' &&
                      quickShortcut === 'all' &&
                      filterSource === 'all',
                    onClick: () => {
                      const alreadyActive =
                        filterStatus === 'paid' &&
                        quickShortcut === 'all' &&
                        filterSource === 'all';
                      setQuickShortcut('all');
                      setFilterNfcStatus('all');
                      setFilterSource('all');
                      setFilterTourId('all');
                      setSelectedYear('all');
                      setSelectedMonth('all');
                      setSelectedDay('all');
                      setCustomRange({ start: '', end: '' });
                      setFilterStatus(alreadyActive ? 'all' : 'paid');
                      if (viewMode === 'calendar') setViewMode('list');
                    },
                  },
                  {
                    id: 'not_written',
                    label: 'Unpaid / Invoiced',
                    count: summaryCardStats.unpaidCount,
                    caption: formatPrice(summaryCardStats.unpaidAmountIDR),
                    icon: Icons.Clock,
                    active:
                      filterStatus === 'unpaid' &&
                      quickShortcut === 'all' &&
                      filterSource === 'all',
                    onClick: () => {
                      const alreadyActive =
                        filterStatus === 'unpaid' &&
                        quickShortcut === 'all' &&
                        filterSource === 'all';
                      setQuickShortcut('all');
                      setFilterNfcStatus('all');
                      setFilterSource('all');
                      setFilterTourId('all');
                      setSelectedYear('all');
                      setSelectedMonth('all');
                      setSelectedDay('all');
                      setCustomRange({ start: '', end: '' });
                      setFilterStatus(alreadyActive ? 'all' : 'unpaid');
                      if (viewMode === 'calendar') setViewMode('list');
                    },
                  },
                ]
              : [
                  {
                    id: 'not_written',
                    label: 'Unwritten',
                    count: summaryCardStats.unwrittenCount,
                    caption: `${summaryCardStats.unwrittenBands} bands need writing`,
                    icon: Icons.Radio,
                    active:
                      filterNfcStatus === 'not_written' &&
                      quickShortcut === 'all' &&
                      filterStatus === 'all' &&
                      filterSource === 'all',
                    onClick: () => {
                      const alreadyActive =
                        filterNfcStatus === 'not_written' &&
                        quickShortcut === 'all' &&
                        filterStatus === 'all' &&
                        filterSource === 'all';
                      setQuickShortcut('all');
                      setFilterStatus('all');
                      setFilterSource('all');
                      setFilterTourId('all');
                      setSelectedYear('all');
                      setSelectedMonth('all');
                      setSelectedDay('all');
                      setCustomRange({ start: '', end: '' });
                      setFilterNfcStatus(alreadyActive ? 'all' : 'not_written');
                      if (viewMode === 'calendar') setViewMode('list');
                    },
                  },
                  {
                    id: 'written',
                    label: 'Written',
                    count: summaryCardStats.writtenCount,
                    caption: `${summaryCardStats.writtenBands} bands ready`,
                    icon: Icons.CheckCircle2,
                    active:
                      filterNfcStatus === 'written' &&
                      quickShortcut === 'all' &&
                      filterStatus === 'all' &&
                      filterSource === 'all',
                    onClick: () => {
                      const alreadyActive =
                        filterNfcStatus === 'written' &&
                        quickShortcut === 'all' &&
                        filterStatus === 'all' &&
                        filterSource === 'all';
                      setQuickShortcut('all');
                      setFilterStatus('all');
                      setFilterSource('all');
                      setFilterTourId('all');
                      setSelectedYear('all');
                      setSelectedMonth('all');
                      setSelectedDay('all');
                      setCustomRange({ start: '', end: '' });
                      setFilterNfcStatus(alreadyActive ? 'all' : 'written');
                      if (viewMode === 'calendar') setViewMode('list');
                    },
                  },
                ]),
          ] as const
        ).map((card) => {
          const CardIcon = card.icon;
          return (
            <button
              key={card.id}
              type="button"
              onClick={card.onClick}
              className={cn(
                'text-left rounded-[12px] border p-4 transition-colors cursor-pointer shadow-2xs focus-visible:outline-2 focus-visible:outline-[#0F766E]',
                card.active
                  ? 'bg-[#F0FDFA] border-[#0F766E]'
                  : 'bg-white border-slate-200/90 hover:border-slate-300'
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <span
                  className={cn(
                    'text-[11px] font-semibold uppercase tracking-wider',
                    card.active ? 'text-[#0F766E]' : 'text-slate-500'
                  )}
                >
                  {card.label}
                </span>
                <CardIcon
                  className={cn(
                    'h-4 w-4 shrink-0',
                    card.active
                      ? 'text-[#0F766E]'
                      : card.id === 'not_written' && card.count > 0
                      ? 'text-rose-500'
                      : 'text-slate-400'
                  )}
                />
              </div>
              <div className="mt-1.5 flex items-baseline gap-1.5">
                <span
                  className={cn(
                    'text-2xl font-bold tracking-tight',
                    card.active ? 'text-[#0F766E]' : 'text-slate-950'
                  )}
                >
                  {card.count}
                </span>
                <span className="text-xs font-medium text-slate-500">
                  {card.count === 1 ? 'booking' : 'bookings'}
                </span>
              </div>
              <div className="mt-1 flex items-center justify-between gap-2 text-xs text-slate-500">
                <span className="truncate">{card.caption}</span>
                <span
                  className={cn(
                    'text-[11px] font-semibold shrink-0',
                    card.active ? 'text-[#0F766E]' : 'text-slate-400'
                  )}
                >
                  {card.active ? 'Filtered' : 'Filter →'}
                </span>
              </div>
            </button>
          );
        })}
      </div>

      {/* Modern Clean 3-Line Controls Surface */}
      <div className="bg-white border border-slate-200/90 rounded-[12px] shadow-2xs p-4 sm:p-5 space-y-3.5">
        {/* 1st Line: Display Switch (List | Card | Calendar) + Primary Actions */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex items-center bg-slate-100/80 p-1 rounded-[8px] border border-slate-200/80">
            <button
              type="button"
              onClick={() => setViewMode('list')}
              className={cn(
                "h-8 px-3 rounded-[6px] text-[13px] font-medium flex items-center gap-1.5 transition-all cursor-pointer whitespace-nowrap",
                viewMode === 'list'
                  ? "bg-white text-slate-950 font-semibold shadow-2xs"
                  : "text-slate-600 hover:text-slate-950"
              )}
            >
              <Icons.List className="h-3.5 w-3.5" />
              <span>List</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('cards')}
              className={cn(
                "h-8 px-3 rounded-[6px] text-[13px] font-medium flex items-center gap-1.5 transition-all cursor-pointer whitespace-nowrap",
                viewMode === 'cards'
                  ? "bg-white text-slate-950 font-semibold shadow-2xs"
                  : "text-slate-600 hover:text-slate-950"
              )}
            >
              <Icons.LayoutGrid className="h-3.5 w-3.5" />
              <span>Card</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('calendar')}
              className={cn(
                "h-8 px-3 rounded-[6px] text-[13px] font-medium flex items-center gap-1.5 transition-all cursor-pointer whitespace-nowrap",
                viewMode === 'calendar'
                  ? "bg-white text-slate-950 font-semibold shadow-2xs"
                  : "text-slate-600 hover:text-slate-950"
              )}
            >
              <Icons.CalendarDays className="h-3.5 w-3.5" />
              <span>Calendar</span>
            </button>
          </div>

          {canEditBookings && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={exportToExcelFormat}
                title="Export CSV"
                aria-label="Export CSV"
                className="h-9 w-9 rounded-[8px] border border-slate-200 bg-white hover:bg-slate-50 hover:border-slate-300 text-slate-600 hover:text-slate-950 flex items-center justify-center transition-colors cursor-pointer"
              >
                <Icons.Download className="h-4 w-4" />
              </button>

              <button
                type="button"
                onClick={() => setIsImportModalOpen(true)}
                className="h-9 px-3.5 rounded-[8px] text-[13px] font-semibold border border-slate-200 bg-white hover:bg-slate-50 hover:border-slate-300 text-slate-800 transition-colors flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <Icons.DownloadCloud className="h-3.5 w-3.5 text-slate-500" />
                <span>Import OTA</span>
              </button>

              <button
                type="button"
                onClick={() => setIsCreateModalOpen(true)}
                className="h-9 px-3.5 rounded-[8px] text-[13px] font-semibold bg-[#0F766E] hover:bg-[#115E59] text-white shadow-2xs transition-colors flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <Icons.Plus className="h-3.5 w-3.5" />
                <span>New Booking</span>
              </button>
            </div>
          )}
        </div>

        {/* 2nd Line: Channel Sort Tabs (All | Agent | Website | OTA | POS / Walk-In) */}
        <div className="flex items-center gap-6 border-b border-slate-200/80 text-[13px] overflow-x-auto tabular-nums">
          {[
            { id: 'all', label: 'All', count: channelCounts.total },
            { id: 'Agent', label: 'Agent', count: channelCounts.agent },
            { id: 'Direct', label: 'Website', count: channelCounts.direct },
            { id: 'OTA', label: 'OTA', count: channelCounts.ota },
            { id: 'WalkIn', label: 'POS / Walk-In', count: channelCounts.walkin },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilterSource(tab.id)}
              className={cn(
                "pb-2.5 -mb-px transition-colors cursor-pointer whitespace-nowrap inline-flex items-center gap-1.5",
                filterSource === tab.id
                  ? "border-b-2 border-[#0F766E] text-slate-950 font-semibold"
                  : "text-slate-500 font-medium hover:text-slate-900"
              )}
            >
              <span>{tab.label}</span>
              <span
                className={cn(
                  "text-xs",
                  filterSource === tab.id ? "text-[#0F766E] font-semibold" : "text-slate-400"
                )}
              >
                {tab.count}
              </span>
            </button>
          ))}
        </div>

        {/* 3rd Line: Search | Date (All default) | Status (All default) | Band Status (All default) */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[220px]">
            <Icons.Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400 pointer-events-none" />
            <input
              type="text"
              placeholder={
                resolvedRole === 'accounting'
                  ? 'Search guest, booking ID, agent, or tour...'
                  : 'Search guest, booking ID, band UID, or tour...'
              }
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full h-9 pl-9 pr-8 bg-slate-50/70 focus:bg-white rounded-[8px] text-[13px] font-medium text-slate-900 placeholder:text-slate-400 border border-slate-200 focus:border-slate-400 outline-none transition-colors"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-900 cursor-pointer"
              >
                <Icons.X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <div className="relative inline-flex items-center">
            <select
              aria-label="Filter by date"
              value={quickShortcut}
              onChange={(e) => {
                setQuickShortcut(e.target.value);
                if (e.target.value !== 'custom') {
                  setCustomRange({ start: '', end: '' });
                }
              }}
              className={cn(
                "appearance-none h-9 pl-3 pr-8 bg-white border rounded-[8px] text-[13px] font-medium outline-none cursor-pointer transition-colors",
                quickShortcut !== 'all'
                  ? "border-[#99F6E4] bg-[#F0FDFA]/60 text-[#0F766E] font-semibold"
                  : "border-slate-200 hover:border-slate-300 text-slate-700"
              )}
            >
              <option value="all">Date: All</option>
              <option value="today">Today</option>
              <option value="tomorrow">Tomorrow</option>
              <option value="this_week">This Week</option>
              <option value="this_month">This Month</option>
              <option value="custom">Custom Date</option>
            </select>
            <Icons.ChevronDown className="h-3.5 w-3.5 text-slate-400 pointer-events-none absolute right-2.5" />
          </div>

          {quickShortcut === 'custom' && (
            <div className="flex flex-wrap items-center gap-1.5 w-full sm:w-auto">
              <input
                type="date"
                value={customRange.start}
                onChange={(e) => setCustomRange(p => ({ ...p, start: e.target.value }))}
                className="h-9 min-w-0 flex-1 sm:flex-none appearance-none bg-white border border-slate-200 rounded-[8px] px-2.5 text-[13px] font-medium text-slate-900 outline-none focus:border-slate-400"
              />
              <span className="text-slate-400 text-xs">–</span>
              <input
                type="date"
                value={customRange.end}
                onChange={(e) => setCustomRange(p => ({ ...p, end: e.target.value }))}
                className="h-9 min-w-0 flex-1 sm:flex-none appearance-none bg-white border border-slate-200 rounded-[8px] px-2.5 text-[13px] font-medium text-slate-900 outline-none focus:border-slate-400"
              />
            </div>
          )}

          <div className="relative inline-flex items-center">
            <select
              aria-label="Filter by status"
              value={filterStatus}
              onChange={(e) => setFilterStatus(e.target.value)}
              className={cn(
                "appearance-none h-9 pl-3 pr-8 bg-white border rounded-[8px] text-[13px] font-medium outline-none cursor-pointer transition-colors",
                filterStatus !== 'all'
                  ? "border-[#99F6E4] bg-[#F0FDFA]/60 text-[#0F766E] font-semibold"
                  : "border-slate-200 hover:border-slate-300 text-slate-700"
              )}
            >
              <option value="all">Status: All</option>
              <option value="paid">Paid</option>
              <option value="unpaid">All Unpaid / Invoiced</option>
              <option value="pending">Unpaid</option>
              <option value="invoiced">Invoiced</option>
              <option value="partially_paid">Partially Paid</option>
              <option value="pending_ota_payout">Pending OTA Payout</option>
              <option value="cancelled">Cancelled</option>
              <option value="no_show">No Show</option>
              <option value="completed">Completed</option>
            </select>
            <Icons.ChevronDown className="h-3.5 w-3.5 text-slate-400 pointer-events-none absolute right-2.5" />
          </div>

          {resolvedRole !== 'accounting' && (
            <div className="relative inline-flex items-center">
              <select
                aria-label="Filter by band status"
                value={filterNfcStatus}
                onChange={(e) => setFilterNfcStatus(e.target.value as 'all' | 'written' | 'not_written')}
                className={cn(
                  "appearance-none h-9 pl-3 pr-8 bg-white border rounded-[8px] text-[13px] font-medium outline-none cursor-pointer transition-colors",
                  filterNfcStatus !== 'all'
                    ? "border-[#99F6E4] bg-[#F0FDFA]/60 text-[#0F766E] font-semibold"
                    : "border-slate-200 hover:border-slate-300 text-slate-700"
                )}
              >
                <option value="all">Band: All</option>
                <option value="written">Written</option>
                <option value="not_written">Need Written</option>
              </select>
              <Icons.ChevronDown className="h-3.5 w-3.5 text-slate-400 pointer-events-none absolute right-2.5" />
            </div>
          )}

          {(filterStatus !== 'all' || filterSource !== 'all' || filterNfcStatus !== 'all' || filterTourId !== 'all' || quickShortcut !== 'all' || selectedYear !== 'all' || selectedMonth !== 'all' || selectedDay !== 'all' || searchQuery || customRange.start) && (
            <button
              type="button"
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
              className="h-9 px-2.5 rounded-[8px] text-[13px] font-medium text-slate-500 hover:text-slate-950 hover:bg-slate-100 transition-colors inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Icons.RotateCcw className="h-3.5 w-3.5" />
              <span>Reset</span>
            </button>
          )}
        </div>
      </div>

      {/* Multi-Select Bulk Actions Bar */}
      {canEditBookings && selectedIds.length > 0 && (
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

            {allowDirectDelete && (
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

      {/* CARD VIEW */}
      {viewMode === 'cards' && (
        <div className="space-y-4">
          {paginatedList.length === 0 ? (
            <div className="bg-white border border-slate-200/90 rounded-[12px] p-10 text-center space-y-3 shadow-2xs">
              <Icons.CalendarCheck className="h-9 w-9 text-slate-300 mx-auto" />
              <div>
                <h3 className="text-base font-semibold text-slate-950">No bookings match current filters</h3>
                <p className="text-sm text-slate-500 mt-1">
                  Try clearing your search or changing the active date, status, or band filters.
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setQuickShortcut('all');
                    setFilterNfcStatus('all');
                    setFilterStatus('all');
                    setFilterSource('all');
                    setFilterTourId('all');
                    setFilterGuideState('all');
                    setSearchQuery('');
                    setCustomRange({ start: '', end: '' });
                  }}
                  className="h-9 px-4 rounded-[8px] border border-slate-200 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50 cursor-pointer"
                >
                  Reset Filters
                </button>
                {canEditBookings && (
                  <button
                    type="button"
                    onClick={() => setIsCreateModalOpen(true)}
                    className="h-9 px-4 rounded-[8px] bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold cursor-pointer inline-flex items-center gap-1.5"
                  >
                    <Icons.Plus className="h-3.5 w-3.5" />
                    <span>New Booking</span>
                  </button>
                )}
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

                const openDetails = () => openBookingModal(booking);
                const lifecycle = getBookingLifecycleBadge(booking, nfcSummary);

                return (
                  <div
                    key={booking.id}
                    className={cn(
                      'bg-white border rounded-[12px] p-5 shadow-2xs transition-colors flex flex-col justify-between gap-4',
                      isCancelled
                        ? 'border-slate-200 opacity-75'
                        : needsBand
                        ? 'border-[#99F6E4] hover:border-[#0F766E]/60'
                        : 'border-slate-200/90 hover:border-slate-300'
                    )}
                  >
                    <div
                      className={cn(
                        'rounded-[8px] px-3 py-2 flex items-center justify-between gap-2 text-xs font-semibold tabular-nums border',
                        lifecycle.bannerClass
                      )}
                    >
                      <span className="truncate">
                        {lifecycle.label}
                        {!isCancelled && nfcSummary.required > 0
                          ? ` · ${nfcSummary.written}/${nfcSummary.required} bands`
                          : ''}
                      </span>

                      {!isCancelled && nfcSummary.written > 0 && (
                        <span className="text-xs font-mono font-semibold shrink-0">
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
                        <span className={cn('font-semibold', getPaymentStatusMeta(booking.paymentStatus).textClass)}>
                          {getPaymentStatusMeta(booking.paymentStatus).label}
                        </span>
                        {booking.invoiceNumber ? (
                          <>
                            <span aria-hidden="true"> · </span>
                            <span className="font-mono text-xs text-slate-600">{booking.invoiceNumber}</span>
                          </>
                        ) : null}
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

                    <div className="pt-3.5 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setQrPassBooking(booking)}
                          title="Show Booking QR"
                          className="h-8 px-2.5 rounded-[6px] border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 transition-colors cursor-pointer inline-flex items-center gap-1.5"
                        >
                          <Icons.QrCode className="h-3.5 w-3.5 text-slate-500" />
                          <span>QR</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setInvoiceModalBooking(booking)}
                          title="View or Print Invoice"
                          className="h-8 px-2.5 rounded-[6px] border border-slate-200 bg-white hover:bg-slate-50 hover:border-[#0F766E] text-xs font-semibold text-slate-800 transition-colors cursor-pointer inline-flex items-center gap-1.5"
                        >
                          <Icons.FileText className="h-3.5 w-3.5 text-[#0F766E]" />
                          <span>Invoice</span>
                        </button>
                        <button
                          type="button"
                          onClick={openDetails}
                          className="h-8 px-3 rounded-[6px] border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 transition-colors cursor-pointer"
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
                            className="h-8 px-3 rounded-[6px] bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition-colors cursor-pointer inline-flex items-center gap-1.5"
                          >
                            <Icons.ScanLine className="h-3.5 w-3.5" />
                            <span>Redeem</span>
                          </button>
                        )}
                        {canProcessPaymentHere && !isCancelled && nfcSummary.written > 0 && firstWrittenSlot && (
                          <button
                            type="button"
                            onClick={() =>
                              setRefillModalBooking({
                                booking,
                                slotIndex: firstWrittenSlot.slotIndex,
                              })
                            }
                            className="h-8 px-3 rounded-[6px] border border-[#99F6E4] bg-[#F0FDFA] hover:bg-[#CCFBF1]/70 text-[#0F766E] text-xs font-semibold transition-colors cursor-pointer inline-flex items-center gap-1"
                          >
                            <Icons.Plus className="h-3.5 w-3.5" />
                            <span>Points</span>
                          </button>
                        )}
                        {canManageBandsHere && !isCancelled && activeBandsForBooking.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setCheckoutBandTarget(activeBandsForBooking[0])}
                            className="h-8 px-3 rounded-[6px] border border-red-200 bg-red-50 hover:bg-red-100 text-xs font-semibold text-red-700 transition-colors cursor-pointer inline-flex items-center gap-1.5"
                          >
                            <Icons.RotateCcw className="h-3.5 w-3.5" />
                            <span>Return</span>
                          </button>
                        )}
                        {canWriteBandsHere && !isCancelled && needsBand && (() => {
                          const writeWindow = getBandWriteEligibility(booking.date);
                          return (
                            <button
                              type="button"
                              disabled={!writeWindow.allowed}
                              title={writeWindow.reason || 'Write wristband'}
                              onClick={() => handleDirectNfcWrite(booking)}
                              className={`h-8 px-3 rounded-[6px] text-xs font-semibold transition-colors inline-flex items-center gap-1.5 ${
                                writeWindow.allowed
                                  ? 'bg-[#0F766E] hover:bg-[#115E59] text-white cursor-pointer'
                                  : 'bg-slate-100 text-slate-400 border border-slate-200 cursor-not-allowed'
                              }`}
                            >
                              {writeWindow.allowed ? (
                                <Icons.Radio className="h-3.5 w-3.5" />
                              ) : (
                                <Icons.Lock className="h-3.5 w-3.5" />
                              )}
                              <span>
                                {writeWindow.allowed
                                  ? 'Write Band'
                                  : `Locked (${writeWindow.writableFromYmd || 'Future'})`}
                              </span>
                            </button>
                          );
                        })()}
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
                className="h-8 px-3 rounded-[6px] bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-40 font-medium cursor-pointer"
              >
                Previous
              </button>
              <span className="font-semibold text-slate-950 tabular-nums">
                {currentPage} / {totalPages}
              </span>
              <button
                type="button"
                onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                disabled={currentPage === totalPages}
                className="h-8 px-3 rounded-[6px] bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-40 font-medium cursor-pointer"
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

          const openDetails = () => openBookingModal(booking);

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
          <div className="bg-white border border-slate-200/90 rounded-[12px] shadow-2xs overflow-visible">
            {/* Mobile / Tablet Card List */}
            <div className="lg:hidden divide-y divide-slate-200 tabular-nums">
              {paginatedList.length > 0 && (
                <div className="px-4 py-2.5 bg-slate-50/80 flex items-center justify-between text-xs font-semibold text-slate-600">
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
                primaryItem,
                extraItems,
                channelLabel,
                openDetails,
              }) => {
                const nfcSummary = getBookingNfcSummary(booking, wristbands);
                const lifecycle = getBookingLifecycleBadge(booking, nfcSummary);
                const isCancelled = booking.status === 'cancelled';
                const canWrite = !isCancelled && !nfcSummary.allWritten;
                const canRedeem = !isCancelled && nfcSummary.slots.some((s) => s.written && !s.redeemed);
                const firstUnredeemedSlot =
                  nfcSummary.slots.find((s) => s.written && !s.redeemed) || null;
                const payMeta = getPaymentStatusMeta(booking.paymentStatus);
                const payLabel = payMeta.label;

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
                  <div className="p-4 space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-start gap-2.5 min-w-0 flex-1">
                        {canEditBookings && (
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
                          <div className="font-semibold text-slate-950 text-[15px] truncate">
                            {booking.customerData?.fullName || 'Guest'}
                          </div>
                          <div className="text-xs font-medium text-slate-500 mt-0.5">
                            <span className="font-mono font-semibold text-slate-700">
                              #{booking.id.slice(-6).toUpperCase()}
                            </span>
                            {booking.agentBookingId && (
                              <span className="font-mono font-semibold text-[#0F766E]">
                                {' · '}Ref: {booking.agentBookingId}
                              </span>
                            )}
                            <span> · {booking.date}</span>
                            {booking.time ? <span> · {booking.time.replace(/\s*(AM|PM)$/i, '')}</span> : null}
                            <span> · {totalPassengers} pax</span>
                          </div>
                          <div className="font-medium text-slate-900 text-sm leading-snug mt-1.5">
                            {primaryItem.title}
                          </div>
                          <div className="text-xs text-slate-500 truncate mt-0.5">
                            {channelLabel}
                            {primaryItem.packageName ? ` · ${primaryItem.packageName}` : ''}
                            {extraItems.length > 0 && (
                              <span className="text-slate-700 font-semibold">
                                {' · '}+{extraItems.length} more
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="text-right shrink-0">
                        <span className={cn("text-xs font-semibold block", lifecycle.textClass)}>
                          {lifecycle.label}
                        </span>
                        <span className="text-[11px] text-slate-400">
                          {nfcSummary.written}/{nfcSummary.required} bands
                        </span>
                      </div>
                    </div>

                    <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2.5">
                      <div className="min-w-0">
                        <div className="font-semibold text-slate-950 text-[15px]">
                          {formatPrice(grossAmt)}
                        </div>
                        <div className="text-xs font-medium text-slate-500 truncate">
                          {payLabel}
                          {commAmt > 0
                            ? ` · Comm ${commPct > 0 ? `${commPct}%` : formatPrice(commAmt)}`
                            : ''}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 shrink-0" onClick={e => e.stopPropagation()}>
                        <button
                          type="button"
                          onClick={() => setInvoiceModalBooking(booking)}
                          className="h-8 px-2.5 rounded-[6px] border border-slate-200 bg-white hover:bg-slate-50 hover:border-[#0F766E] text-slate-800 text-xs font-semibold transition-colors cursor-pointer inline-flex items-center gap-1"
                        >
                          <Icons.FileText className="h-3.5 w-3.5 text-[#0F766E]" />
                          <span>Invoice</span>
                        </button>
                        <button
                          type="button"
                          onClick={openDetails}
                          className="h-8 px-3 rounded-[6px] border border-slate-200 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold transition-colors cursor-pointer"
                        >
                          Details
                        </button>
                        {canEditBookings && (
                          <button
                            type="button"
                            onClick={() => openBookingModal(booking, { edit: true })}
                            className="h-8 px-2.5 rounded-[6px] border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-colors cursor-pointer"
                          >
                            Edit
                          </button>
                        )}
                        {canWriteBandsHere && canWrite && (() => {
                          const writeWindow = getBandWriteEligibility(booking.date);
                          return (
                            <button
                              type="button"
                              disabled={!writeWindow.allowed}
                              title={writeWindow.reason || 'Write wristband'}
                              onClick={() => handleDirectNfcWrite(booking)}
                              className={`h-8 px-3 rounded-[6px] text-xs font-semibold transition-colors whitespace-nowrap inline-flex items-center gap-1.5 ${
                                writeWindow.allowed
                                  ? 'bg-[#0F766E] hover:bg-[#115E59] text-white cursor-pointer'
                                  : 'bg-slate-100 text-slate-400 border border-slate-200 cursor-not-allowed'
                              }`}
                            >
                              {!writeWindow.allowed && <Icons.Lock className="h-3.5 w-3.5" />}
                              <span>
                                {writeWindow.allowed
                                  ? 'Write Band'
                                  : `Locked (${writeWindow.writableFromYmd || 'Future'})`}
                              </span>
                            </button>
                          );
                        })()}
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
                            className="h-8 px-3 rounded-[6px] bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer"
                          >
                            Redeem
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
                );
              })}

              {filteredBookings.length === 0 && (
                <div className="p-8 text-center space-y-3">
                  <p className="text-slate-500 text-sm font-medium">
                    No bookings match the current filter.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setQuickShortcut('all');
                      setFilterNfcStatus('all');
                      setFilterStatus('all');
                      setFilterSource('all');
                      setSearchQuery('');
                    }}
                    className="h-9 px-4 rounded-[8px] border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 cursor-pointer"
                  >
                    Reset Filters
                  </button>
                </div>
              )}
            </div>

            {/* Clean Zero-Scroll Desktop Table */}
            <table className="hidden lg:table w-full table-fixed border-collapse text-left bg-white tabular-nums">
              <thead>
                <tr className="bg-slate-50/70 text-slate-500 border-b border-slate-200/80 text-[11px] font-semibold uppercase tracking-wider">
                  {canEditBookings && (
                    <th className="py-3 pl-4 pr-1.5 text-center w-[38px]">
                      <input
                        type="checkbox"
                        checked={paginatedList.length > 0 && paginatedList.every(b => selectedIds.includes(b.id))}
                        onChange={handleToggleSelectAll}
                        className="rounded border-slate-300 text-[#0F766E] focus:ring-[#0F766E] cursor-pointer h-4 w-4"
                      />
                    </th>
                  )}
                  <th className="py-3 px-2.5 w-[116px]">
                    <button
                      type="button"
                      onClick={() => handleToggleSort('booking_date')}
                      title="Sort by Booking Date"
                      className={cn(
                        "inline-flex items-center gap-1 uppercase tracking-wider cursor-pointer transition-colors whitespace-nowrap",
                        sortField === 'booking_date'
                          ? "text-[#0F766E] font-bold"
                          : "text-slate-500 hover:text-slate-900"
                      )}
                    >
                      <span>Booking Date</span>
                      {sortField === 'booking_date' ? (
                        sortDir === 'asc' ? (
                          <Icons.ArrowUp className="h-3 w-3 shrink-0" />
                        ) : (
                          <Icons.ArrowDown className="h-3 w-3 shrink-0" />
                        )
                      ) : (
                        <Icons.ArrowUpDown className="h-3 w-3 shrink-0 opacity-60" />
                      )}
                    </button>
                  </th>
                  <th className="py-3 px-2.5 w-[132px]">Agent Booking ID</th>
                  <th className="py-3 px-2.5">
                    <div className="flex items-center gap-2 whitespace-nowrap">
                      <span>Guest</span>
                      <span className="text-slate-300" aria-hidden="true">·</span>
                      <button
                        type="button"
                        onClick={() => handleToggleSort('participation_date')}
                        title="Sort by Participation Date"
                        className={cn(
                          "inline-flex items-center gap-1 uppercase tracking-wider cursor-pointer transition-colors whitespace-nowrap",
                          sortField === 'participation_date'
                            ? "text-[#0F766E] font-bold"
                            : "text-slate-500 hover:text-slate-900"
                        )}
                      >
                        <span>Participation Date</span>
                        {sortField === 'participation_date' ? (
                          sortDir === 'asc' ? (
                            <Icons.ArrowUp className="h-3 w-3 shrink-0" />
                          ) : (
                            <Icons.ArrowDown className="h-3 w-3 shrink-0" />
                          )
                        ) : (
                          <Icons.ArrowUpDown className="h-3 w-3 shrink-0 opacity-60" />
                        )}
                      </button>
                    </div>
                  </th>
                  <th className="py-3 px-2.5">Tour &amp; Source</th>
                  <th className="py-3 px-2.5 w-[124px]">Status</th>
                  <th className="py-3 px-2.5 w-[124px] text-right">Amount</th>
                  <th className="py-3 pl-2.5 pr-4 text-right w-[156px]">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {mappedRows.map(({
                  booking,
                  totalPassengers,
                  isRowSelected,
                  grossAmt,
                  primaryItem,
                  extraItems,
                  channelLabel,
                  openDetails,
                }, rowIdx) => {
                  const nfcSummary = getBookingNfcSummary(booking, wristbands);
                  const lifecycle = getBookingLifecycleBadge(booking, nfcSummary);
                  const isCancelled = booking.status === 'cancelled';
                  const canWrite = !isCancelled && !nfcSummary.allWritten;
                  const firstWrittenSlot = nfcSummary.slots.find((s) => s.written) || null;
                  const adultsCount = Number(booking.participants?.adults || 0);
                  const childrenCount = Number(booking.participants?.children || 0);
                  const compactPax =
                    childrenCount > 0 ? `${adultsCount}A+${childrenCount}C` : `${totalPassengers} Pax`;
                  const compactTime = booking.time
                    ? booking.time.replace(/\s*(AM|PM)$/i, '')
                    : '';
                  const payMeta = getPaymentStatusMeta(booking.paymentStatus);
                  const payLabel = payMeta.label;
                  const isMenuOpen = openActionMenuId === booking.id;
                  const openMenuUpward = mappedRows.length > 3 && rowIdx >= mappedRows.length - 2;
                  const hasMoreActions =
                    (canWriteBandsHere && canWrite) ||
                    (!canWrite && !isCancelled && Boolean(firstWrittenSlot) && canRedeemHere) ||
                    canEditBookings ||
                    allowDirectDelete;

                  return (
                  <tr
                    key={booking.id}
                    className={cn(
                      "hover:bg-slate-50/70 transition-colors cursor-pointer group",
                      isRowSelected && "bg-[#F0FDFA]/50"
                    )}
                    onClick={openDetails}
                  >
                    {canEditBookings && (
                      <td className="py-3.5 pl-4 pr-1.5 text-center align-middle" onClick={e => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          checked={isRowSelected}
                          onChange={(e) => handleSelectRow(booking.id, e)}
                          className="rounded border-slate-300 text-[#0F766E] focus:ring-[#0F766E] cursor-pointer h-4 w-4"
                        />
                      </td>
                    )}

                    {/* 1. Booking ID & Booking Date */}
                    <td className="py-3.5 px-2.5 align-middle whitespace-nowrap">
                      <div className="font-mono text-xs font-bold text-slate-900">
                        #{booking.id.slice(-6).toUpperCase()}
                      </div>
                      {formatShortBookingDate(booking) && (
                        <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                          {formatShortBookingDate(booking)}
                        </div>
                      )}
                    </td>

                    {/* 2. Agent Booking ID (+ Agent Label) */}
                    <td className="py-3.5 px-2.5 min-w-0 align-middle">
                      <div className="font-mono text-xs font-semibold text-slate-800 truncate">
                        {booking.agentBookingId || '—'}
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5 truncate">
                        {booking.agentName && !booking.isWalkIn ? booking.agentName : 'Direct / Walk-In'}
                      </div>
                    </td>

                    {/* 3. Guest Info (Guest, Date, Pax) */}
                    <td className="py-3.5 px-2.5 min-w-0 align-middle">
                      <div className="font-semibold text-slate-950 text-[13.5px] leading-snug truncate">
                        {booking.customerData?.fullName || 'Guest'}
                      </div>
                      <div className="text-xs text-slate-500 mt-0.5 truncate">
                        <span>{booking.date}</span>
                        {compactTime ? <span> {compactTime}</span> : null}
                        <span> · {compactPax}</span>
                      </div>
                    </td>

                    {/* 4. Tour & Source */}
                    <td className="py-3.5 px-2.5 min-w-0 align-middle">
                      <div className="font-medium text-slate-900 text-[13.5px] leading-snug truncate">
                        {primaryItem.title}
                      </div>
                      <div className="text-xs text-slate-500 mt-0.5 truncate">
                        <span>{channelLabel}</span>
                        {primaryItem.packageName ? <span> · {primaryItem.packageName}</span> : null}
                        {extraItems.length > 0 && (
                          <span className="text-slate-700 font-semibold">
                            {' · '}+{extraItems.length} more
                          </span>
                        )}
                      </div>
                    </td>

                    {/* 5. Status */}
                    <td className="py-3.5 px-2.5 min-w-0 align-middle">
                      <div className={cn("text-[13px] font-semibold leading-snug truncate", lifecycle.textClass)}>
                        {lifecycle.label}
                      </div>
                      <div className="text-xs text-slate-400 mt-0.5 truncate">
                        {nfcSummary.written}/{nfcSummary.required} bands
                      </div>
                    </td>

                    {/* 6. Amount */}
                    <td className="py-3.5 px-2.5 text-right whitespace-nowrap align-middle">
                      <div className="font-semibold text-slate-950 text-[13.5px] leading-snug">
                        {formatPrice(grossAmt)}
                      </div>
                      <div className={cn("text-xs font-medium mt-0.5 truncate", payMeta.textClass)}>
                        {payLabel}
                      </div>
                    </td>

                    {/* 7. Actions: 3 Icon-Only Buttons with Tooltips (Details | Invoice | Edit) + ... Overflow */}
                    <td className="py-3.5 pl-2.5 pr-4 text-right whitespace-nowrap align-middle" onClick={e => e.stopPropagation()}>
                      <div className="inline-flex items-center justify-end gap-1 relative">
                        {/* Details Icon Button */}
                        <div className="relative group/tip">
                          <button
                            type="button"
                            onClick={openDetails}
                            aria-label="Details"
                            title="Details"
                            className="h-8 w-8 rounded-[6px] border border-slate-200 bg-white hover:bg-slate-50 hover:border-slate-300 text-slate-600 hover:text-slate-950 inline-flex items-center justify-center transition-colors cursor-pointer"
                          >
                            <Icons.Eye className="h-3.5 w-3.5" />
                          </button>
                          <span className="pointer-events-none opacity-0 group-hover/tip:opacity-100 transition-opacity absolute bottom-full left-1/2 -translate-x-1/2 mb-1.5 px-2 py-1 rounded bg-slate-900 text-white text-[10.5px] font-semibold whitespace-nowrap z-30 shadow-sm">
                            Details
                          </span>
                        </div>

                        {/* Invoice Icon Button */}
                        <div className="relative group/tip">
                          <button
                            type="button"
                            onClick={() => setInvoiceModalBooking(booking)}
                            aria-label="Invoice"
                            title="Invoice"
                            className="h-8 w-8 rounded-[6px] border border-slate-200 bg-white hover:bg-[#F0FDFA] hover:border-[#0F766E] text-[#0F766E] inline-flex items-center justify-center transition-colors cursor-pointer"
                          >
                            <Icons.FileText className="h-3.5 w-3.5" />
                          </button>
                          <span className="pointer-events-none opacity-0 group-hover/tip:opacity-100 transition-opacity absolute bottom-full left-1/2 -translate-x-1/2 mb-1.5 px-2 py-1 rounded bg-slate-900 text-white text-[10.5px] font-semibold whitespace-nowrap z-30 shadow-sm">
                            Invoice
                          </span>
                        </div>

                        {/* Edit Booking Icon Button */}
                        {canEditBookings && (
                          <div className="relative group/tip">
                            <button
                              type="button"
                              onClick={() => openBookingModal(booking, { edit: true })}
                              aria-label="Edit Booking"
                              title="Edit Booking"
                              className="h-8 w-8 rounded-[6px] border border-slate-200 bg-white hover:bg-slate-50 hover:border-slate-300 text-slate-600 hover:text-slate-950 inline-flex items-center justify-center transition-colors cursor-pointer"
                            >
                              <Icons.Pencil className="h-3.5 w-3.5" />
                            </button>
                            <span className="pointer-events-none opacity-0 group-hover/tip:opacity-100 transition-opacity absolute bottom-full left-1/2 -translate-x-1/2 mb-1.5 px-2 py-1 rounded bg-slate-900 text-white text-[10.5px] font-semibold whitespace-nowrap z-30 shadow-sm">
                              Edit Booking
                            </span>
                          </div>
                        )}

                        {/* More Actions (...) Dropdown: Write Band, Reschedule, Delete */}
                        {hasMoreActions && (
                          <div className="relative">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setOpenActionMenuId((prev) => (prev === booking.id ? null : booking.id));
                              }}
                              aria-label="More booking actions"
                              aria-expanded={isMenuOpen}
                              title="More actions"
                              className={cn(
                                'h-8 w-8 rounded-[6px] border inline-flex items-center justify-center transition-colors cursor-pointer',
                                isMenuOpen
                                  ? 'border-slate-900 bg-slate-900 text-white'
                                  : 'border-slate-200 bg-white hover:bg-slate-50 hover:border-slate-300 text-slate-600 hover:text-slate-950'
                              )}
                            >
                              <Icons.MoreHorizontal className="h-3.5 w-3.5" />
                            </button>

                            {isMenuOpen && (
                              <div
                                onClick={(e) => e.stopPropagation()}
                                className={cn(
                                  'absolute right-0 w-44 rounded-xl bg-white border border-slate-200 shadow-lg py-1.5 z-40 text-left',
                                  openMenuUpward ? 'bottom-full mb-1.5' : 'top-full mt-1.5'
                                )}
                              >
                                {canWriteBandsHere && canWrite && (() => {
                                  const writeWindow = getBandWriteEligibility(booking.date);
                                  if (!writeWindow.allowed) {
                                    return (
                                      <button
                                        type="button"
                                        disabled
                                        title={writeWindow.reason}
                                        className="w-full px-3 py-2 text-xs font-semibold text-slate-400 flex items-center gap-2 cursor-not-allowed"
                                      >
                                        <Icons.Lock className="h-3.5 w-3.5 shrink-0" />
                                        <span>Locked ({writeWindow.writableFromYmd})</span>
                                      </button>
                                    );
                                  }
                                  return (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setOpenActionMenuId(null);
                                        handleDirectNfcWrite(booking);
                                      }}
                                      className="w-full px-3 py-2 text-xs font-semibold text-[#0F766E] hover:bg-[#F0FDFA] flex items-center gap-2 cursor-pointer transition-colors"
                                    >
                                      <Icons.Radio className="h-3.5 w-3.5 shrink-0" />
                                      <span>Write Band</span>
                                    </button>
                                  );
                                })()}

                                {!canWrite && !isCancelled && firstWrittenSlot && canRedeemHere && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setOpenActionMenuId(null);
                                      setReaderModalState({
                                        booking,
                                        slotIndex: firstWrittenSlot.slotIndex,
                                        suffix: firstWrittenSlot.suffix,
                                        uid: firstWrittenSlot.uid,
                                      });
                                    }}
                                    className="w-full px-3 py-2 text-xs font-semibold text-emerald-700 hover:bg-emerald-50 flex items-center gap-2 cursor-pointer transition-colors"
                                  >
                                    <Icons.CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                                    <span>Redeem Band</span>
                                  </button>
                                )}

                                {canEditBookings && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setOpenActionMenuId(null);
                                      openBookingModal(booking, { edit: true, focusDate: true });
                                    }}
                                    className="w-full px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 flex items-center gap-2 cursor-pointer transition-colors"
                                  >
                                    <Icons.CalendarClock className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                                    <span>Reschedule</span>
                                  </button>
                                )}

                                {allowDirectDelete && (
                                  <>
                                    <div className="my-1 border-t border-slate-100" />
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setOpenActionMenuId(null);
                                        setDeleteConfirmBooking(booking);
                                      }}
                                      className="w-full px-3 py-2 text-xs font-semibold text-rose-600 hover:bg-rose-50 flex items-center gap-2 cursor-pointer transition-colors"
                                    >
                                      <Icons.Trash2 className="h-3.5 w-3.5 shrink-0" />
                                      <span>Delete</span>
                                    </button>
                                  </>
                                )}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    </td>
                  </tr>
                  );
                })}

                {filteredBookings.length === 0 && (
                  <tr>
                    <td colSpan={canEditBookings ? 8 : 7} className="p-10 text-center space-y-3">
                      <p className="text-slate-500 text-sm font-medium">
                        No bookings match the current filter.
                      </p>
                      <button
                        type="button"
                        onClick={() => {
                          setQuickShortcut('all');
                          setFilterNfcStatus('all');
                          setFilterStatus('all');
                          setFilterSource('all');
                          setSearchQuery('');
                        }}
                        className="h-9 px-4 rounded-[8px] border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 cursor-pointer"
                      >
                        Reset Filters
                      </button>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>

          {/* Clean Paginator Footer */}
          {filteredBookings.length > 0 && (
            <div className="flex flex-col sm:flex-row items-center justify-between gap-3 px-4 py-3 border-t border-slate-200/80 bg-slate-50/40 text-xs font-medium text-slate-600">
              <div className="flex items-center gap-2.5">
                <span>Rows per page</span>
                <div className="relative inline-flex items-center">
                  <select
                    aria-label="Rows per page"
                    value={pageSize}
                    onChange={e => setPageSize(Number(e.target.value))}
                    className="appearance-none h-8 pl-2.5 pr-7 bg-white border border-slate-200 rounded-[6px] text-xs font-semibold outline-none text-slate-900 cursor-pointer"
                  >
                    <option value={25}>25</option>
                    <option value={50}>50</option>
                    <option value={100}>100</option>
                    <option value={250}>250</option>
                  </select>
                  <Icons.ChevronDown className="h-3 w-3 text-slate-400 pointer-events-none absolute right-2" />
                </div>
                <span className="tabular-nums text-slate-500">
                  {Math.min(filteredBookings.length, (currentPage - 1) * pageSize + 1)}–{Math.min(filteredBookings.length, currentPage * pageSize)} of {filteredBookings.length}
                </span>
              </div>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setCurrentPage(1)}
                  disabled={currentPage === 1}
                  className="h-8 px-2.5 rounded-[6px] border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 text-slate-700 font-medium cursor-pointer"
                >
                  First
                </button>
                <button
                  type="button"
                  onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                  disabled={currentPage === 1}
                  className="h-8 px-2.5 rounded-[6px] border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 text-slate-700 font-medium cursor-pointer"
                >
                  Prev
                </button>
                <span className="px-2.5 text-slate-900 font-semibold tabular-nums">
                  {currentPage} / {totalPages}
                </span>
                <button
                  type="button"
                  onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                  disabled={currentPage === totalPages}
                  className="h-8 px-2.5 rounded-[6px] border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 text-slate-700 font-medium cursor-pointer"
                >
                  Next
                </button>
                <button
                  type="button"
                  onClick={() => setCurrentPage(totalPages)}
                  disabled={currentPage === totalPages}
                  className="h-8 px-2.5 rounded-[6px] border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 text-slate-700 font-medium cursor-pointer"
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
                        <span className="font-semibold text-slate-900 text-right max-w-[160px] truncate">{b.customerData?.fullName || 'Guest'}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-500 font-medium">Passenger Load</span>
                        <span className="font-semibold text-primary font-mono">{paxCount} Seats ({b.participants?.adults || 0}A, {b.participants?.children || 0}C)</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-500 font-medium">Phone / Contact</span>
                        <span className="font-medium text-slate-700 select-all truncate">+{b.customerData?.phone || 'N/A'}</span>
                      </div>
                    </div>

                    {b.customerData?.pickupAddress && (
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
                      setQuickShortcut('all');
                      setFilterNfcStatus('all');
                      setSelectedDay(format(day, 'dd'));
                      setSelectedMonth(format(day, 'MM'));
                      setSelectedYear(format(day, 'yyyy'));
                      setViewMode('list');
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
        canProcessPayments={canProcessPaymentHere}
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

      {writerModalBooking && canWriteBandsHere && (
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
                  Redeem NFC Band · {readerModalState.booking.customerData?.fullName || 'Guest'}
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
                canWriteBandsHere
                  ? (bookingId) => {
                      const target = bookings.find((b) => b.id === bookingId) || readerModalState.booking;
                      setReaderModalState(null);
                      handleDirectNfcWrite(target);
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
            guestName={liveBooking.customerData?.fullName || 'Guest'}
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
                {canWriteBandsHere && (() => {
                  const writeWindow = getBandWriteEligibility(qrPassBooking.date);
                  return (
                    <button
                      type="button"
                      disabled={!writeWindow.allowed}
                      title={writeWindow.reason || 'Verify & pair wristband'}
                      onClick={() => {
                        const target = qrPassBooking;
                        setQrPassBooking(null);
                        handleDirectNfcWrite(target);
                      }}
                      className={`flex-1 min-h-[46px] rounded-xl text-xs font-bold inline-flex items-center justify-center gap-1.5 ${
                        writeWindow.allowed
                          ? 'bg-[#0F766E] hover:bg-[#115E59] text-white cursor-pointer'
                          : 'bg-slate-100 text-slate-400 border border-slate-200 cursor-not-allowed'
                      }`}
                    >
                      {writeWindow.allowed ? (
                        <Icons.Radio className="h-4 w-4" />
                      ) : (
                        <Icons.Lock className="h-4 w-4" />
                      )}
                      <span>
                        {writeWindow.allowed
                          ? 'Verify & Pair Band'
                          : `Locked (${writeWindow.writableFromYmd || 'Future'})`}
                      </span>
                    </button>
                  );
                })()}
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

      {/* Direct Booking Invoice Modal */}
      <BookingInvoiceModal
        booking={invoiceModalBooking}
        onClose={() => setInvoiceModalBooking(null)}
        canManage={canProcessPaymentHere}
      />

      {/* Inline Delete Booking Confirmation Modal */}
      {deleteConfirmBooking && (
        <div
          className="fixed inset-0 z-[230] bg-slate-950/50 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => !isDeletingBooking && setDeleteConfirmBooking(null)}
        >
          <div
            className="w-full max-w-md bg-white rounded-2xl border border-slate-200 shadow-xl p-6 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <div className="h-10 w-10 rounded-xl bg-rose-50 border border-rose-200 text-rose-600 flex items-center justify-center shrink-0">
                <Icons.Trash2 className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <h3 className="text-base font-bold text-slate-950">Delete Booking?</h3>
                <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                  Are you sure you want to permanently remove booking{' '}
                  <strong className="font-mono text-slate-900">
                    #{deleteConfirmBooking.id.slice(-6).toUpperCase()}
                  </strong>{' '}
                  for <strong className="text-slate-900">{deleteConfirmBooking.customerData?.fullName || 'Guest'}</strong>?
                  This action cannot be undone.
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={isDeletingBooking}
                onClick={() => setDeleteConfirmBooking(null)}
                className="h-9 px-4 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isDeletingBooking}
                onClick={async () => {
                  setIsDeletingBooking(true);
                  try {
                    await handleDeleteBooking(deleteConfirmBooking.id);
                    setDeleteConfirmBooking(null);
                  } finally {
                    setIsDeletingBooking(false);
                  }
                }}
                className="h-9 px-4 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {isDeletingBooking && <Icons.Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>Delete Booking</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
