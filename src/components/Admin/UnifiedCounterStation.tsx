import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  addDoc,
  arrayUnion,
  collection,
  doc,
  limit,
  onSnapshot,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Banknote,
  BarChart3,
  Briefcase,
  Building2,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Coins,
  Compass,
  CreditCard,
  Maximize2,
  Menu,
  Minimize2,
  Minus,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  QrCode,
  Radio,
  Receipt,
  ReceiptText,
  RefreshCw,
  ScanLine,
  Search,
  Ship,
  ShoppingCart,
  Store,
  Trash2,
  UserPlus,
  Utensils,
  Wallet,
  Waves,
  X,
  Zap,
} from 'lucide-react';
import { auth, db } from '../../lib/firebase';
import { isD1BackendEnabled } from '../../lib/d1Client';
import { Booking, UserProfile } from '../../types';
import {
  CATEGORY_MODULE_BY_KEY,
  CATEGORY_MODULE_BY_ROLE,
  CategoryModuleKey,
  CategoryProductDoc,
  COUNTER_CATEGORY_MODULES,
  ItemIconKey,
  resolveEntitlementCategoryKey,
  resolveItemIconKey,
} from '../../lib/categoryModules';
import { ItemDomainIcon } from './CategoryModuleHub';
import {
  isManagerOrBoss,
  isRedeemOnlyStaffRole,
  NormalizedRole,
  requiresPhysicalScanToRedeem,
} from '../../lib/rbac';
import {
  detectDeviceNfcCapabilities,
  parsePhysicalBandId,
  physicalIdsMatch,
} from '../../lib/nfcEngine';
import { CASPLA_V31_PARSED_IMPORT } from '../../lib/casplaPdfCatalogData';
import {
  executeAtomicNfcTap,
  resolveDivisionFromCategory,
  todayLocalYmd,
} from '../../lib/erpBlueprintEngine';
import {
  AgentDirectoryEntry,
  d1PosAtomicCommitClient,
  executePointsOnlyAddonCheckout,
  issueWalkInBandWithTopUp,
  POS_PAYMENT_TENDER_LABELS,
  PosPaymentTender,
  recognizeItemRedemptionFinalRevenue,
  reconcilePosOrderFromBand,
  resolveBandAgentAttribution,
} from '../../lib/posAddonEngine';
import {
  buildEntitlementsFromBooking,
  recognizeBookingRevenueOnRedeem,
  RfidEntitlementItem,
} from '../../plugins/PluginContext';
import {
  BandRedeemTrackerRecord,
  formatBandBookingCode,
  getBandBookingId,
  getBandCoinBalance,
  idrToNfcCoins,
  NFC_COIN_VALUE_IDR,
  NotRedeemedReason,
  NotRedeemedReasonRecord,
  playNfcBeep,
  resolveBookedItemsForSlot,
  StoredWristbandDoc,
  useRegisteredBandInventory,
} from './nfcHubHelpers';
import { useContinuousNfcScanner } from './useContinuousNfcScanner';
import PosTransactionsAndReport from './PosTransactionsAndReport';

export type StationTab = 'pos' | 'topup' | 'redeem' | 'stats' | 'transactions' | 'report';
export type StationInitialView = 'launcher' | StationTab;
type TopUpPaymentMethod = 'Cash (IDR)' | 'QRIS' | 'Card / EDC' | 'Bank Transfer';
type BoatBoardingMode = 'depart' | 'return' | 'manual';

interface ScanFlashOverlay {
  tone: 'success' | 'error' | 'warning';
  headline: string;
  guestName: string;
  bandCode?: string;
  detail: string;
  subDetail?: string;
  actionLabel?: string;
  onAction?: () => void;
  secondaryLabel?: string;
  onSecondary?: () => void;
}

const BOAT_BOARDING_OPTIONS: Array<{
  id: BoatBoardingMode;
  label: string;
  shortLabel: string;
  subtitle: string;
}> = [
  {
    id: 'depart',
    label: 'Depart Boarding',
    shortLabel: 'Depart',
    subtitle: 'Sanur → Nusa Penida · 1-tap auto-board',
  },
  {
    id: 'return',
    label: 'Return Boarding',
    shortLabel: 'Return',
    subtitle: 'Nusa Penida → Sanur · 1-tap auto-board',
  },
  {
    id: 'manual',
    label: 'Both Legs (Manual)',
    shortLabel: 'Both (Manual)',
    subtitle: 'Scan band to view & tap Depart / Return',
  },
];

export interface UnifiedCounterStationProps {
  effectiveRole: NormalizedRole;
  wristbands?: StoredWristbandDoc[];
  bookings?: Booking[];
  currentUserProfile?: UserProfile | null;
  /** 'launcher' opens directly into the POS workspace unless launcher mode is explicitly chosen */
  initialView?: StationInitialView;
  /** Controlled active tab (used by standalone /redeem URL sync) */
  controlledTab?: StationTab;
  onTabChange?: (tab: StationTab) => void;
  /** Optional pre-selected band document ID */
  initialBandId?: string;
  onConsumeInitialBand?: () => void;
  /** Increment to reset back to initialView (e.g. clicking sidebar menu again) */
  resetToken?: number;
  /** Keep floating sticky bottom dock visible */
  mobileBottomDock?: boolean;
  /** Edge-to-edge full-screen POS shell (used on /redeem and /station) */
  fullScreenShell?: boolean;
  /** Hide the left desktop sidebar rail when Hamburger Menu handles Stats/History/Report */
  hideSidebar?: boolean;
  /** Controlled fullscreen state when header sits outside component */
  isFullScreen?: boolean;
  onToggleFullScreen?: () => void;
  /** Optional manager division scope filter */
  divisionFilter?: 'ALL' | CategoryModuleKey;
}

interface UnifiedRedeemItem {
  id: string;
  label: string;
  category: 'Transport' | 'Meal' | 'Activity' | 'Add-On';
  categoryKey: CategoryModuleKey;
  iconKey: ItemIconKey;
  reiconName?: string;
  customIconSvg?: string;
  isRedeemed: boolean;
  redeemedAt?: string;
  kind: 'depart_boat' | 'return_boat' | 'entitlement';
  source: 'package' | 'pos_addon';
  sourceEntitlementId?: string;
  allocatedRevenue?: number;
  posOrderId?: string;
  posOrderRef?: string;
  productId?: string;
  productDocId?: string;
  unitLabel?: string;
  pointsPaid?: number;
  agentId?: string;
  agentName?: string;
  commissionPct?: number;
  allocatedCommissionIDR?: number;
}

const PRESET_POINTS = [50, 100, 250, 500, 1000];

const CATEGORY_ICON_BG: Record<CategoryModuleKey, string> = {
  package: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  tour: 'bg-violet-50 text-violet-700 border-violet-200',
  watersport: 'bg-teal-50 text-teal-700 border-teal-200',
  boat: 'bg-sky-50 text-sky-700 border-sky-200',
  fnb: 'bg-amber-50 text-amber-700 border-amber-200',
};

const formatIDR = (val: number) =>
  `Rp ${Math.round(Number(val || 0)).toLocaleString('id-ID')}`;

function getBandCodeForDoc(w: StoredWristbandDoc): string {
  if (w.bandCode) return w.bandCode;
  return formatBandBookingCode(w.bookingId || 'CASPLA', w.bandSuffix || 'A1');
}

function getBandBookingIdForDoc(w: StoredWristbandDoc): string {
  if (w.bandBookingId) return w.bandBookingId;
  return getBandBookingId(w.bookingId || 'CASPLA', w.bandSuffix || 'A1');
}

export default function UnifiedCounterStation({
  effectiveRole,
  wristbands: wristbandsProp,
  bookings: bookingsProp,
  currentUserProfile,
  initialView = 'launcher',
  controlledTab,
  onTabChange,
  initialBandId = '',
  onConsumeInitialBand,
  resetToken = 0,
  mobileBottomDock = true,
  fullScreenShell = false,
  hideSidebar = false,
  isFullScreen: controlledFullScreen,
  onToggleFullScreen,
  divisionFilter = 'ALL',
}: UnifiedCounterStationProps) {
  const userEmail = currentUserProfile?.email || auth.currentUser?.email || '';
  const isBoatRole = effectiveRole === 'boat_staff';
  const isWatersportRole = effectiveRole === 'watersport_staff';
  const isTourRole = effectiveRole === 'tour_staff';
  const isFnbRole = effectiveRole === 'fnb_staff';
  const isRedeemOnly = isRedeemOnlyStaffRole(effectiveRole, userEmail);
  const canUsePos = !isRedeemOnly;
  const canUseTopUp = !isRedeemOnly && !isFnbRole;
  const canViewAllStaffReports = isManagerOrBoss(currentUserProfile?.role, userEmail);
  const enforcePhysicalScanOnly = useMemo(
    () => requiresPhysicalScanToRedeem(effectiveRole, userEmail) && !canViewAllStaffReports,
    [effectiveRole, userEmail, canViewAllStaffReports]
  );
  const lockedRoleModule = CATEGORY_MODULE_BY_ROLE[effectiveRole] || null;
  const deviceCaps = useMemo(() => detectDeviceNfcCapabilities(), []);
  const { bands: registeredBands } = useRegisteredBandInventory();

  // Role-first Express Tap-to-Pay & Boat Boarding Mode State
  const [expressTapToPay, setExpressTapToPay] = useState<boolean>(() => isFnbRole);
  const [boatBoardingMode, setBoatBoardingMode] = useState<BoatBoardingMode>(() => {
    try {
      const saved = localStorage.getItem('caspla_boat_boarding_leg_v1') as BoatBoardingMode | null;
      if (saved && ['depart', 'return', 'manual'].includes(saved)) {
        return saved;
      }
    } catch {
      // ignore storage errors
    }
    return 'depart';
  });
  const [boardedSessionCount, setBoardedSessionCount] = useState<number>(0);
  const [scanFlash, setScanFlash] = useState<ScanFlashOverlay | null>(null);
  const flashTimerRef = useRef<number | null>(null);
  const scanActionHookRef = useRef<((band: StoredWristbandDoc, fromPhysical: boolean) => void) | null>(
    null
  );

  const dismissScanFlash = useCallback(() => {
    if (flashTimerRef.current) {
      window.clearTimeout(flashTimerRef.current);
      flashTimerRef.current = null;
    }
    setScanFlash(null);
  }, []);

  const triggerScanFlash = useCallback((payload: ScanFlashOverlay, durationMs = 1750) => {
    if (flashTimerRef.current) {
      window.clearTimeout(flashTimerRef.current);
      flashTimerRef.current = null;
    }
    setScanFlash(payload);
    if (durationMs > 0) {
      flashTimerRef.current = window.setTimeout(() => {
        setScanFlash(null);
        flashTimerRef.current = null;
      }, durationMs);
    }
  }, []);

  useEffect(() => {
    return () => {
      if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
    };
  }, []);

  const handleSelectBoatBoardingMode = useCallback((nextMode: BoatBoardingMode) => {
    setBoatBoardingMode(nextMode);
    setBoardedSessionCount(0);
    try {
      localStorage.setItem('caspla_boat_boarding_leg_v1', nextMode);
    } catch {
      // ignore
    }
  }, []);

  // Collapsible Sidebar & Fullscreen State
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [mobileCartOpen, setMobileCartOpen] = useState(false);
  const [internalFullScreen, setInternalFullScreen] = useState(false);
  const isFullScreenActive = controlledFullScreen ?? internalFullScreen;

  useEffect(() => {
    const onFsChange = () => {
      if (!document.fullscreenElement && controlledFullScreen === undefined) {
        setInternalFullScreen(false);
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, [controlledFullScreen]);

  const handleToggleFullScreen = useCallback(async () => {
    if (onToggleFullScreen) {
      onToggleFullScreen();
      return;
    }
    const next = !internalFullScreen;
    setInternalFullScreen(next);
    try {
      if (next && !document.fullscreenElement && document.documentElement.requestFullscreen) {
        await document.documentElement.requestFullscreen();
      } else if (!next && document.fullscreenElement && document.exitFullscreen) {
        await document.exitFullscreen();
      }
    } catch {
      // Graceful fallback: CSS fixed inset-0 full-screen mode still activates cleanly inside iframes
    }
  }, [internalFullScreen, onToggleFullScreen]);

  // Navigation state: defaults directly into 3-column POS (or redeem for redeem-only roles)
  const resolvedDefaultTab: StationTab = isRedeemOnly
    ? 'redeem'
    : initialView === 'launcher'
    ? 'pos'
    : initialView;

  const [internalView, setInternalView] = useState<StationTab>(() => {
    if (controlledTab) return controlledTab;
    if (initialBandId && !isRedeemOnly) return 'pos';
    return resolvedDefaultTab;
  });

  const activeTab: StationTab = useMemo(() => {
    const candidate = controlledTab || internalView;
    if (isRedeemOnly && (candidate === 'pos' || candidate === 'topup')) return 'redeem';
    if (!canUseTopUp && candidate === 'topup') return canUsePos ? 'pos' : 'redeem';
    return candidate;
  }, [controlledTab, internalView, isRedeemOnly, canUseTopUp, canUsePos]);

  const setActiveTab = useCallback(
    (tab: StationTab) => {
      if (isRedeemOnly && (tab === 'pos' || tab === 'topup')) return;
      if (tab === 'topup' && !canUseTopUp) return;
      setInternalView(tab);
      setMobileSidebarOpen(false);
      if (tab !== 'pos') setMobileCartOpen(false);
      onTabChange?.(tab);
    },
    [isRedeemOnly, canUseTopUp, onTabChange]
  );

  useEffect(() => {
    if (resetToken > 0) {
      setInternalView(resolvedDefaultTab);
    }
  }, [resetToken, resolvedDefaultTab]);

  // Live collections (use passed props when available, fallback to own subscriptions)
  const [ownWristbands, setOwnWristbands] = useState<StoredWristbandDoc[]>([]);
  const [ownBookings, setOwnBookings] = useState<Booking[]>([]);
  const [products, setProducts] = useState<CategoryProductDoc[]>(() => {
    try {
      const cached = localStorage.getItem('caspla_pos_products_v1');
      if (cached) {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch {
      // ignore cache read errors
    }
    return [];
  });
  const [agents, setAgents] = useState<AgentDirectoryEntry[]>([]);
  const [loadingProducts, setLoadingProducts] = useState(() => products.length === 0);

  const hasExternalWristbands = wristbandsProp !== undefined;
  const hasExternalBookings = bookingsProp !== undefined;
  const wristbands = wristbandsProp ?? ownWristbands;
  const bookings = bookingsProp ?? ownBookings;

  useEffect(() => {
    if (hasExternalWristbands) return;
    return onSnapshot(
      query(collection(db, 'rfid_wristbands'), limit(350)),
      (snap) => {
        setOwnWristbands(
          snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as StoredWristbandDoc))
        );
      },
      () => {}
    );
  }, [hasExternalWristbands]);

  useEffect(() => {
    if (hasExternalBookings) return;
    return onSnapshot(
      query(collection(db, 'bookings'), limit(250)),
      (snap) => {
        setOwnBookings(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as Booking)));
      },
      () => {}
    );
  }, [hasExternalBookings]);

  useEffect(() => {
    const unsubProducts = onSnapshot(
      query(collection(db, 'category_products'), limit(300)),
      (snap) => {
        const list: CategoryProductDoc[] = snap.docs
          .map((d) => {
            const raw = d.data() as any;
            const normCat: CategoryModuleKey =
              raw.categoryKey === 'package'
                ? 'tour'
                : raw.categoryKey === 'watersport' ||
                  raw.categoryKey === 'boat' ||
                  raw.categoryKey === 'fnb'
                ? raw.categoryKey
                : 'tour';
            return { id: d.id, ...raw, categoryKey: normCat } as CategoryProductDoc;
          })
          .filter((p) => p.isActive !== false);
        setProducts(list);
        setLoadingProducts(false);
        try {
          localStorage.setItem('caspla_pos_products_v1', JSON.stringify(list));
        } catch {
          // ignore storage quota errors
        }
      },
      () => setLoadingProducts(false)
    );

    const unsubAgents = onSnapshot(
      query(collection(db, 'agents'), limit(200)),
      (snap) => {
        setAgents(
          snap.docs.map((d) => {
            const raw = d.data() as any;
            return {
              id: d.id,
              name: raw.name || raw.agencyName || raw.displayName || 'Travel Agent',
              contractMode: raw.contractMode === 'net_rate' ? 'net_rate' : 'commission',
              commissionRatePct: Number(raw.commissionRatePct ?? raw.commissionRate ?? 15),
              commissionRate: Number(raw.commissionRate ?? raw.commissionRatePct ?? 15),
              onSiteCommissionRatePct:
                raw.onSiteCommissionRatePct !== undefined
                  ? Number(raw.onSiteCommissionRatePct)
                  : Number(raw.commissionRatePct ?? raw.commissionRate ?? 15),
              productContracts: raw.productContracts,
            } as AgentDirectoryEntry;
          })
        );
      },
      () => {}
    );

    return () => {
      unsubProducts();
      unsubAgents();
    };
  }, []);

  // =========================================================================
  // SHARED ONE-CLICK BAND SCAN STATE (PERSISTS ACROSS POS | TOP UP | REDEEM)
  // =========================================================================
  const [attachedBandDocId, setAttachedBandDocId] = useState<string>(initialBandId || '');
  const [verifiedByPhysicalScan, setVerifiedByPhysicalScan] = useState<boolean>(false);
  const [scanInput, setScanInput] = useState('');
  const [showQuickPick, setShowQuickPick] = useState(false);
  const [showQrModal, setShowQrModal] = useState(false);
  const [qrCameraError, setQrCameraError] = useState<string | null>(null);
  const [scanHint, setScanHint] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    title: string;
    detail?: string;
    ctaLabel?: string;
    ctaTab?: StationTab;
  } | null>(null);

  const scanInputRef = useRef<HTMLInputElement | null>(null);
  const qrVideoRef = useRef<HTMLVideoElement | null>(null);
  const qrStreamRef = useRef<MediaStream | null>(null);

  // Walk-In Band Modal state
  const [showWalkInModal, setShowWalkInModal] = useState(false);
  const [walkInUid, setWalkInUid] = useState('');
  const [walkInGuestName, setWalkInGuestName] = useState('');
  const [walkInPhone, setWalkInPhone] = useState('');
  const [walkInPoints, setWalkInPoints] = useState('250');
  const [walkInTender, setWalkInTender] = useState<TopUpPaymentMethod>('Cash (IDR)');
  const [walkInAgentId, setWalkInAgentId] = useState('');
  const [walkInSubmitting, setWalkInSubmitting] = useState(false);

  // POS state
  const [selectedCategory, setSelectedCategory] = useState<'all' | CategoryModuleKey>(
    lockedRoleModule ? lockedRoleModule.key : 'all'
  );
  const [searchTerm, setSearchTerm] = useState('');
  const [cart, setCart] = useState<Record<string, number>>({});
  const [paymentTender, setPaymentTender] = useState<PosPaymentTender>('band_points');
  const [instantRedeem, setInstantRedeem] = useState<boolean>(effectiveRole === 'fnb_staff');
  const [instantRedeemManual, setInstantRedeemManual] = useState<boolean>(false);
  const [submittingPos, setSubmittingPos] = useState(false);

  // Top-Up state
  const [topUpPointsInput, setTopUpPointsInput] = useState('250');
  const [topUpPaymentMethod, setTopUpPaymentMethod] = useState<TopUpPaymentMethod>('Cash (IDR)');
  const [cashReceivedInput, setCashReceivedInput] = useState('');
  const [topUpNote, setTopUpNote] = useState('');
  const [submittingTopUp, setSubmittingTopUp] = useState(false);

  // Redeem state
  const [redeemingItemId, setRedeemingItemId] = useState<string | null>(null);
  const [showRedeemTracker, setShowRedeemTracker] = useState<boolean>(false);

  useEffect(() => {
    if (initialBandId) {
      setAttachedBandDocId(initialBandId);
      setVerifiedByPhysicalScan(true);
      if (!isRedeemOnly) setInternalView('pos');
      onConsumeInitialBand?.();
    }
  }, [initialBandId, isRedeemOnly, onConsumeInitialBand]);

  useEffect(() => {
    setSelectedCategory(lockedRoleModule ? lockedRoleModule.key : 'all');
    setExpressTapToPay(effectiveRole === 'fnb_staff');
    setInstantRedeem(effectiveRole === 'fnb_staff');
    setInstantRedeemManual(false);
    setCart({});
    setFeedback(null);
  }, [lockedRoleModule, effectiveRole]);

  const allowManualPick = !isRedeemOnly || !enforcePhysicalScanOnly;

  const activeWristbands = useMemo(
    () =>
      wristbands
        .filter((w) => w.status === 'active')
        .sort((a: any, b: any) =>
          String(b?.updatedAt || b?.createdAt || '').localeCompare(
            String(a?.updatedAt || a?.createdAt || '')
          )
        ),
    [wristbands]
  );

  const attachedBand = useMemo(() => {
    if (!attachedBandDocId) return null;
    if (isRedeemOnly && enforcePhysicalScanOnly && !verifiedByPhysicalScan) return null;
    return wristbands.find((w) => w.id === attachedBandDocId) || null;
  }, [attachedBandDocId, wristbands, isRedeemOnly, enforcePhysicalScanOnly, verifiedByPhysicalScan]);

  const attachedBooking = useMemo(() => {
    if (!attachedBand?.bookingId) return null;
    return bookings.find((b) => b.id === attachedBand.bookingId) || null;
  }, [attachedBand, bookings]);

  const resolvedAgent = useMemo(
    () => resolveBandAgentAttribution(attachedBand, attachedBooking, agents),
    [attachedBand, attachedBooking, agents]
  );

  const readyBandIds = useMemo(
    () =>
      registeredBands
        .filter((b) => b.condition === 'active' || !b.condition)
        .map((b) => b.bandId),
    [registeredBands]
  );

  const closeQrScanner = useCallback(() => {
    if (qrStreamRef.current) {
      qrStreamRef.current.getTracks().forEach((t) => t.stop());
      qrStreamRef.current = null;
    }
    setShowQrModal(false);
    setQrCameraError(null);
  }, []);

  useEffect(() => {
    return () => {
      if (qrStreamRef.current) {
        qrStreamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

  const extractScanToken = useCallback((rawPayload: string): string => {
    const trimmed = rawPayload.trim();
    if (!trimmed) return '';
    if (
      /^https?:\/\//i.test(trimmed) ||
      trimmed.includes('band=') ||
      trimmed.includes('bbid=') ||
      trimmed.includes('bid=') ||
      trimmed.includes('uid=')
    ) {
      try {
        const parsedUrl = new URL(
          trimmed.startsWith('http') ? trimmed : `https://caspla.local/?${trimmed}`
        );
        return (
          parsedUrl.searchParams.get('band') ||
          parsedUrl.searchParams.get('bbid') ||
          parsedUrl.searchParams.get('uid') ||
          parsedUrl.searchParams.get('bid') ||
          trimmed
        ).trim();
      } catch {
        return trimmed;
      }
    }
    return trimmed;
  }, []);

  const findBandInList = useCallback(
    (list: StoredWristbandDoc[], searchToken: string): StoredWristbandDoc | undefined => {
      const parsedPhysical = parsePhysicalBandId(searchToken);
      const upperRaw = searchToken.toUpperCase();
      const cleanInput = upperRaw.replace(/^#/, '');

      // 1. Hardware chip UID / decimal UID / reversed hex / bandId match
      let found = list.find((w) => {
        const rawW = w as any;
        const physicalCandidates = [
          w.uid,
          w.chipUid,
          w.chipColonHex,
          rawW.rfidUid,
          rawW.physicalUid,
        ].filter(Boolean) as string[];
        return physicalCandidates.some(
          (cand) =>
            cand.trim().toUpperCase() === upperRaw ||
            physicalIdsMatch(cand, searchToken) ||
            (parsedPhysical.canonical ? physicalIdsMatch(cand, parsedPhysical.canonical) : false)
        );
      });
      if (found) return found;

      // 2. Band Code (#FAO9F4-A1), Band Booking ID, Doc ID, Band Number, GT Code, Booking ID
      found = list.find((w) => {
        const rawW = w as any;
        const code = getBandCodeForDoc(w).toUpperCase().replace(/^#/, '');
        const bbid = getBandBookingIdForDoc(w).toUpperCase();
        const bandNum = String(w.bandNumber || '').trim().toUpperCase().replace(/^#/, '');
        const casplaSerial = String(w.casplaSerial || '').trim().toUpperCase();
        const gtCode = String(w.gtCode || '').trim().toUpperCase();
        const bookingId = String(w.bookingId || '').trim().toUpperCase();
        const bookingCode = String(rawW.bookingCode || '').trim().toUpperCase().replace(/^#/, '');
        return (
          w.id.toUpperCase() === cleanInput ||
          w.id.toUpperCase() === `RFID_${cleanInput}` ||
          code === cleanInput ||
          bbid === cleanInput ||
          (bandNum.length >= 2 && bandNum === cleanInput) ||
          (casplaSerial.length >= 3 && casplaSerial === cleanInput) ||
          (gtCode.length >= 3 && gtCode === cleanInput) ||
          (bookingId.length >= 4 && bookingId === cleanInput) ||
          (bookingCode.length >= 4 && bookingCode === cleanInput)
        );
      });
      if (found) return found;

      // 3. Cross-reference registered physical Band Stock (maps bandNumber <-> chipUid <-> lastBandBookingId)
      const reg = registeredBands.find((b) => {
        const bNum = String(b.bandNumber || '').trim().toUpperCase().replace(/^#/, '');
        return (
          physicalIdsMatch(b.bandId, searchToken) ||
          physicalIdsMatch(b.chipUid, searchToken) ||
          (parsedPhysical.chipUid
            ? b.chipUid.toUpperCase() === parsedPhysical.chipUid.toUpperCase()
            : false) ||
          (bNum.length >= 2 && bNum === cleanInput)
        );
      });
      if (reg) {
        if (reg.lastBandBookingId) {
          found = list.find(
            (w) =>
              w.id === `rfid_${reg.lastBandBookingId}` ||
              getBandBookingIdForDoc(w) === reg.lastBandBookingId
          );
          if (found) return found;
        }
        found = list.find(
          (w) =>
            physicalIdsMatch(w.uid, reg.bandId) ||
            physicalIdsMatch(w.uid, reg.chipUid) ||
            (w.chipUid ? physicalIdsMatch(w.chipUid, reg.chipUid) : false)
        );
        if (found) return found;
      }

      return undefined;
    },
    [registeredBands]
  );

  // Unified scan matcher (works for NFC chip UID, NDEF booking ID, QR URL, #BandCode, or Band Number)
  const handleAttachByScanPayload = useCallback(
    (rawPayload: string, fromPhysical = true) => {
      const trimmed = rawPayload.trim();
      if (!trimmed) return;
      setScanHint(null);
      setFeedback(null);

      // If Walk-In modal is open, fill the UID input directly!
      if (showWalkInModal) {
        playNfcBeep('ok', true);
        setWalkInUid(trimmed.toUpperCase());
        return;
      }

      const searchToken = extractScanToken(trimmed);
      if (!searchToken) return;

      // Always prioritize ACTIVE wristbands first so reused physical bands never match old returned records
      let matched = findBandInList(activeWristbands, searchToken);
      if (!matched) {
        const returnedBands = wristbands.filter((w) => w.status !== 'active');
        matched = findBandInList(returnedBands, searchToken);
      }

      if (!matched) {
        playNfcBeep('err', true);
        setFeedback({
          type: 'error',
          title: 'Active wristband not found',
          detail: `No active guest band matches "${searchToken}".`,
        });
        return;
      }

      if (matched.status === 'returned') {
        playNfcBeep('err', true);
        setFeedback({
          type: 'error',
          title: `Band ${getBandCodeForDoc(matched)} already returned`,
          detail: 'This wristband has been checked out and cleared.',
        });
        return;
      }

      playNfcBeep('ok', true);
      setAttachedBandDocId(matched.id);
      setVerifiedByPhysicalScan(fromPhysical);
      setScanInput('');
      setShowQuickPick(false);
      // Trigger Station-Locked Auto-Redeem or Express Tap-to-Pay immediately on band scan
      scanActionHookRef.current?.(matched, fromPhysical);
    },
    [
      activeWristbands,
      wristbands,
      extractScanToken,
      findBandInList,
      showWalkInModal,
    ]
  );

  // Auto-link immediately when a USB RFID reader types into the focused scan input (even without Enter)
  useEffect(() => {
    const raw = scanInput.trim();
    if (!raw || raw.length < 4 || showWalkInModal) return;

    const timer = window.setTimeout(() => {
      const searchToken = extractScanToken(raw);
      if (!searchToken || searchToken.length < 4) return;
      const exactActive = findBandInList(activeWristbands, searchToken);
      if (exactActive) {
        handleAttachByScanPayload(raw, true);
      }
    }, 110);

    return () => window.clearTimeout(timer);
  }, [
    scanInput,
    showWalkInModal,
    activeWristbands,
    extractScanToken,
    findBandInList,
    handleAttachByScanPayload,
  ]);

  // ALWAYS-ON NFC + USB HID scanner across the entire unified station
  const scanner = useContinuousNfcScanner({
    enabled: !showQrModal,
    cooldownMs: 1600,
    onScan: (payload) => {
      const candidate = payload.bandBookingId || payload.lookupKey || payload.uid;
      if (candidate) {
        handleAttachByScanPayload(candidate, true);
      }
    },
    onReadError: (msg) => {
      playNfcBeep('err', true);
      setFeedback({ type: 'error', title: 'NFC Scan Error', detail: msg });
    },
  });

  // ONE-CLICK SCAN ACTION
  const handleOneClickScan = async () => {
    setFeedback(null);
    setScanHint(null);

    // 1. If Android Chrome Web NFC needs 1-tap permission arm -> arm immediately
    if (scanner.status === 'tap_to_arm') {
      const armed = await scanner.armScanner();
      if (armed) {
        setScanHint('NFC live — tap guest wristband on phone now.');
      }
      return;
    }

    // 2. If Android Web NFC is already live -> confirm ready
    if (scanner.status === 'scanning') {
      setScanHint('NFC ready — tap guest wristband on back of phone now.');
      return;
    }

    // 3. On desktop / iOS: focus inline scanner input + open quick active band picker for counter/admin
    if (allowManualPick) {
      setShowQuickPick((prev) => !prev);
    }
    setTimeout(() => scanInputRef.current?.focus(), 40);
    setScanHint(
      allowManualPick
        ? 'Reader ready — tap wristband on USB reader, type #Code, or pick an active band below.'
        : 'Reader ready — tap guest wristband on your USB/NFC reader.'
    );
  };

  const handleOpenQrCamera = async () => {
    setShowQrModal(true);
    setQrCameraError(null);
    if (!deviceCaps.supportsCameraQr) {
      setQrCameraError('Camera unavailable in this browser. Tap NFC/USB or enter #Code.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment' },
      });
      qrStreamRef.current = stream;
      if (qrVideoRef.current) {
        qrVideoRef.current.srcObject = stream;
        await qrVideoRef.current.play();
      }
      if ('BarcodeDetector' in window) {
        const Detector = (window as any).BarcodeDetector;
        const detector = new Detector({ formats: ['qr_code', 'code_128'] });
        let cancelled = false;
        const tick = async () => {
          if (cancelled || !qrVideoRef.current || !qrStreamRef.current) return;
          try {
            const barcodes = await detector.detect(qrVideoRef.current);
            if (barcodes.length > 0 && barcodes[0].rawValue) {
              cancelled = true;
              const code = barcodes[0].rawValue;
              closeQrScanner();
              handleAttachByScanPayload(code, true);
              return;
            }
          } catch {
            // frame skip
          }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      } else {
        setQrCameraError('Enter the Band Code manually or tap the wristband on your NFC/USB reader.');
      }
    } catch (err: any) {
      setQrCameraError(err?.message || 'Camera permission denied.');
    }
  };

  const handleClearBand = () => {
    setAttachedBandDocId('');
    setVerifiedByPhysicalScan(false);
    setScanInput('');
    setScanHint(null);
    setFeedback(null);
  };

  // =========================================================================
  // RESOLVE REDEEMABLE ITEMS FOR ATTACHED BAND (PACKAGE + POS ADD-ONS)
  // =========================================================================
  const activeCounterFilter: CategoryModuleKey | null = useMemo(() => {
    if (lockedRoleModule) return lockedRoleModule.key;
    if (divisionFilter !== 'ALL') return divisionFilter;
    return null;
  }, [lockedRoleModule, divisionFilter]);

  const activeCounterLabel = activeCounterFilter
    ? CATEGORY_MODULE_BY_KEY[activeCounterFilter].label
    : 'Counter';

  const catalogCheckpointSources = useMemo(
    () =>
      products.map((cp) => ({
        id: cp.id,
        itemId: cp.id,
        name: cp.name,
        redeemableItems:
          Array.isArray(cp.includedItems) && cp.includedItems.length > 0
            ? cp.includedItems.map((inc, idx) => ({
                id: `${cp.id}_inc_${idx + 1}`,
                label: inc.label,
                redeemable: true,
                category:
                  inc.categoryKey === 'fnb'
                    ? 'Meal'
                    : inc.categoryKey === 'boat'
                    ? 'Transport'
                    : 'Activity',
                categoryKey: inc.categoryKey,
                iconKey: inc.iconKey,
                reiconName: inc.reiconName,
                customIconSvg: inc.customIconSvg,
                allocatedRevenue: Number(inc.allocatedRevenue || 0),
                order: idx + 1,
              }))
            : undefined,
      })),
    [products]
  );

  const resolveBandItems = useCallback(
    (
      band: StoredWristbandDoc | null,
      booking: Booking | null
    ): { packageTitle: string; allItems: UnifiedRedeemItem[] } => {
      if (!band) {
        return { packageTitle: '', allItems: [] as UnifiedRedeemItem[] };
      }

      // If this band belongs to a multi-item booking (e.g. 2× West Package + 1× Banana Boat + 1× Jetski),
      // derive the exact per-slot item assignment so even legacy bands written before the fix never double-count.
      const isMultiItemSlotBooking =
        Boolean(booking) &&
        Array.isArray(booking?.bookedItems) &&
        booking!.bookedItems!.length > 1 &&
        Boolean(band.slotIndex);

      const multiSlotTotal = isMultiItemSlotBooking
        ? Math.max(
            1,
            Number(booking?.participants?.adults || 0) +
              Number(booking?.participants?.children || 0) ||
              Number(booking?.nfcBandsRequired || band.totalSlots || 1)
          )
        : 1;

      const slotBookedItems = isMultiItemSlotBooking
        ? resolveBookedItemsForSlot(booking!, Number(band.slotIndex || 1), multiSlotTotal)
        : [];

      const slotDerivedTitle =
        slotBookedItems.length > 1
          ? slotBookedItems.map((it) => it.title).join(' + ')
          : slotBookedItems[0]?.title || '';

      const rawTourTitle = (
        slotDerivedTitle ||
        band.tourTitle ||
        booking?.tourTitle ||
        'Tour / Package'
      ).trim();
      const rawPkgName = (
        slotBookedItems[0]?.packageName ||
        band.packageName ||
        booking?.packageName ||
        ''
      ).trim();

      let packageTitle = rawTourTitle;
      if (
        rawPkgName &&
        !rawTourTitle.toLowerCase().includes(rawPkgName.toLowerCase()) &&
        !/^standard publish package$/i.test(rawPkgName) &&
        !/^published rate$/i.test(rawPkgName) &&
        !/^contract net rate$/i.test(rawPkgName) &&
        !/^standard$/i.test(rawPkgName)
      ) {
        packageTitle = `${rawPkgName}: ${rawTourTitle}`;
      }

      const isWalkInPointsBand =
        Boolean(band.isWalkIn) ||
        /^walk-in points band$/i.test(rawTourTitle) ||
        /^on-site points pass$/i.test(rawPkgName) ||
        (band.bookingId || '').startsWith('WLK-');

      const existingEntitlements = Array.isArray(band.entitlements) ? band.entitlements : [];
      const rawPackageEntitlements = existingEntitlements.filter(
        (e) => (e as any).source !== 'pos_addon' && !String(e.id || '').startsWith('band-extra-')
      );
      const posAddonEntitlements = existingEntitlements.filter(
        (e) => (e as any).source === 'pos_addon' || String(e.id || '').startsWith('band-extra-')
      );

      let packageEntitlements = rawPackageEntitlements;
      if (isMultiItemSlotBooking && !isWalkInPointsBand && booking) {
        const expectedSlotEnts = buildEntitlementsFromBooking(booking, undefined, {
          perBand: true,
          slotIndex: Number(band.slotIndex || 1),
          totalSlots: multiSlotTotal,
          catalogProducts: catalogCheckpointSources,
        });
        if (expectedSlotEnts.length > 0) {
          const usedStoredIndices = new Set<number>();
          packageEntitlements = expectedSlotEnts.map((exp) => {
            const expLower = exp.name.trim().toLowerCase();
            const matchIdx = rawPackageEntitlements.findIndex(
              (stored, idx) =>
                !usedStoredIndices.has(idx) &&
                (stored.id === exp.id ||
                  String(stored.name || '').trim().toLowerCase() === expLower)
            );
            if (matchIdx >= 0) {
              usedStoredIndices.add(matchIdx);
              const matched = rawPackageEntitlements[matchIdx];
              return {
                ...exp,
                id: matched.id,
                active: matched.active,
                status: matched.status,
                ...(matched.scannedAt ? { scannedAt: matched.scannedAt } : {}),
                ...(matched.scannedBy ? { scannedBy: matched.scannedBy } : {}),
              } as any;
            }
            return exp as any;
          });
        }
      }

      const normTourLower = rawTourTitle.toLowerCase();
      const bookingMatchesBandTitle =
        !slotDerivedTitle &&
        (!band.tourTitle ||
          band.tourTitle.trim().toLowerCase() === (booking?.tourTitle || '').trim().toLowerCase());
      const effectiveTourId =
        slotBookedItems[0]?.itemId ||
        band.tourId ||
        (bookingMatchesBandTitle ? booking?.tourId : undefined);

      const matchedCategoryProduct = products.find(
        (cp) =>
          cp.name.trim().toLowerCase() === normTourLower ||
          (effectiveTourId ? cp.id === effectiveTourId : false)
      );
      const pdfTourMatch = CASPLA_V31_PARSED_IMPORT.tours.find(
        (t) =>
          (effectiveTourId ? t.id === effectiveTourId : false) ||
          t.title.trim().toLowerCase() === normTourLower
      );

      const hasOnlyCoarseSingleItem =
        !isWalkInPointsBand &&
        (packageEntitlements.length === 0 ||
          (packageEntitlements.length === 1 &&
            (packageEntitlements[0].name.toLowerCase().includes(normTourLower) ||
              normTourLower.includes(packageEntitlements[0].name.toLowerCase()))));

      const items: UnifiedRedeemItem[] = [];

      const shouldExpandCatProduct =
        hasOnlyCoarseSingleItem &&
        matchedCategoryProduct?.includedItems &&
        (matchedCategoryProduct.includedItems.length > 1 ||
          (matchedCategoryProduct.includedItems.length === 1 &&
            matchedCategoryProduct.includedItems[0].label.trim().toLowerCase() !== normTourLower));

      const shouldExpandPdfTour =
        hasOnlyCoarseSingleItem &&
        pdfTourMatch &&
        Array.isArray(pdfTourMatch.redeemableItems) &&
        pdfTourMatch.redeemableItems.length > 1;

      if (shouldExpandCatProduct && matchedCategoryProduct?.includedItems) {
        const coarseRedeemed =
          packageEntitlements.length === 1 &&
          (!packageEntitlements[0].active || packageEntitlements[0].status === 'inactive');

        matchedCategoryProduct.includedItems.forEach((inc, idx) => {
          const cKey = resolveEntitlementCategoryKey({
            name: inc.label,
            categoryKey: inc.categoryKey,
          });
          const lower = inc.label.toLowerCase();
          const isDepart =
            lower.includes('bali - nusa penida') ||
            lower.includes('bali → penida') ||
            lower.includes('return boat');
          const isReturn =
            lower.includes('nusa penida - bali') || lower.includes('penida → bali');
          const isRedeemed = isDepart
            ? coarseRedeemed || band.fastboatDepartStatus === 'redeemed'
            : isReturn
            ? coarseRedeemed || band.fastboatReturnStatus === 'redeemed'
            : coarseRedeemed;

          const rawCat = CATEGORY_MODULE_BY_KEY[cKey].checkpointCategory;
          const safeCat: UnifiedRedeemItem['category'] =
            rawCat === 'Meal'
              ? 'Meal'
              : rawCat === 'Transport'
              ? 'Transport'
              : rawCat === 'Add-On' || rawCat === 'Equipment'
              ? 'Add-On'
              : 'Activity';

          items.push({
            id: `${matchedCategoryProduct.id}-inc-${idx + 1}`,
            label: inc.label,
            category: safeCat,
            categoryKey: cKey,
            iconKey: resolveItemIconKey(inc.iconKey, inc.label, cKey),
            reiconName: inc.reiconName,
            customIconSvg: inc.customIconSvg,
            isRedeemed,
            redeemedAt: isDepart
              ? band.fastboatDepartRedeemedAt
              : isReturn
              ? band.fastboatReturnRedeemedAt
              : packageEntitlements[0]?.scannedAt,
            kind: isDepart ? 'depart_boat' : isReturn ? 'return_boat' : 'entitlement',
            source: 'package',
            allocatedRevenue: Number(inc.allocatedRevenue || 0),
          });
        });
      } else if (shouldExpandPdfTour && pdfTourMatch?.redeemableItems) {
        const coarseRedeemed =
          packageEntitlements.length === 1 &&
          (!packageEntitlements[0].active || packageEntitlements[0].status === 'inactive');

        pdfTourMatch.redeemableItems.forEach((d: any, idx: number) => {
          const lower = String(d.label || '').toLowerCase();
          const isDepart =
            lower.includes('bali - nusa penida') || lower.includes('bali-nusa penida');
          const isReturn =
            lower.includes('nusa penida - bali') || lower.includes('nusa penida-bali');
          const cKey: CategoryModuleKey =
            isDepart || isReturn
              ? 'boat'
              : resolveEntitlementCategoryKey({ name: d.label, category: d.category });
          const isRedeemed = isDepart
            ? coarseRedeemed || band.fastboatDepartStatus === 'redeemed'
            : isReturn
            ? coarseRedeemed || band.fastboatReturnStatus === 'redeemed'
            : coarseRedeemed;

          const rawCat = CATEGORY_MODULE_BY_KEY[cKey].checkpointCategory;
          const safeCat: UnifiedRedeemItem['category'] =
            rawCat === 'Meal'
              ? 'Meal'
              : rawCat === 'Transport'
              ? 'Transport'
              : rawCat === 'Add-On' || rawCat === 'Equipment'
              ? 'Add-On'
              : 'Activity';

          items.push({
            id: `bundled-${d.id || idx + 1}`,
            label: d.label,
            category: safeCat,
            categoryKey: cKey,
            iconKey: resolveItemIconKey(undefined, d.label, cKey),
            isRedeemed,
            redeemedAt: isDepart
              ? band.fastboatDepartRedeemedAt
              : isReturn
              ? band.fastboatReturnRedeemedAt
              : packageEntitlements[0]?.scannedAt,
            kind: isDepart ? 'depart_boat' : isReturn ? 'return_boat' : 'entitlement',
            source: 'package',
          });
        });
      } else {
        packageEntitlements.forEach((e) => {
          const lower = e.name.toLowerCase();
          const isDepart =
            lower.includes('bali - nusa penida') ||
            lower.includes('bali → penida') ||
            lower.includes('gate check in sanur');
          const isReturn =
            lower.includes('nusa penida - bali') ||
            lower.includes('penida → bali') ||
            lower.includes('gate check out');

          const entRedeemed =
            !e.active || e.status === 'inactive' || (e.status as string) === 'redeemed';
          const isRedeemed = isDepart
            ? entRedeemed || band.fastboatDepartStatus === 'redeemed'
            : isReturn
            ? entRedeemed || band.fastboatReturnStatus === 'redeemed'
            : entRedeemed;

          const cKey: CategoryModuleKey =
            isDepart || isReturn
              ? 'boat'
              : resolveEntitlementCategoryKey({
                  name: e.name,
                  category: e.category,
                  checkpointCategory: e.checkpointCategory,
                  categoryKey: (e as any).categoryKey,
                });

          items.push({
            id: e.id,
            label: e.quantity > 1 ? `${e.name} (×${e.quantity})` : e.name,
            category:
              e.category === 'Meal'
                ? 'Meal'
                : e.category === 'Transport' || isDepart || isReturn
                ? 'Transport'
                : e.category === 'Add-On' || e.category === 'Extra'
                ? 'Add-On'
                : 'Activity',
            categoryKey: cKey,
            iconKey: resolveItemIconKey((e as any).iconKey, e.name, cKey),
            reiconName: (e as any).reiconName,
            customIconSvg: (e as any).customIconSvg,
            isRedeemed,
            redeemedAt:
              e.scannedAt ||
              (isDepart
                ? band.fastboatDepartRedeemedAt
                : isReturn
                ? band.fastboatReturnRedeemedAt
                : undefined),
            kind: isDepart ? 'depart_boat' : isReturn ? 'return_boat' : 'entitlement',
            source: 'package',
            sourceEntitlementId: e.id,
            allocatedRevenue: Number((e as any).allocatedRevenue || 0),
          });
        });
      }

      const redeemedIdSet = new Set<string>(
        Array.isArray((band as any).redeemedEntitlements)
          ? (band as any).redeemedEntitlements.map((id: any) => String(id || '').trim()).filter(Boolean)
          : []
      );

      posAddonEntitlements.forEach((e) => {
        const entId = String(e.id || '').trim();
        const entRedeemed =
          !e.active ||
          e.status === 'inactive' ||
          (e.status as string) === 'redeemed' ||
          (entId ? redeemedIdSet.has(entId) : false);
        const cKey: CategoryModuleKey = resolveEntitlementCategoryKey({
          name: e.name,
          category: e.category,
          checkpointCategory: e.checkpointCategory,
          categoryKey: (e as any).categoryKey,
        });

        items.push({
          id: e.id,
          label: e.name,
          category:
            e.category === 'Meal'
              ? 'Meal'
              : e.category === 'Transport'
              ? 'Transport'
              : e.category === 'Add-On' || e.category === 'Extra'
              ? 'Add-On'
              : 'Activity',
          categoryKey: cKey,
          iconKey: resolveItemIconKey((e as any).iconKey, e.name, cKey),
          reiconName: (e as any).reiconName,
          customIconSvg: (e as any).customIconSvg,
          isRedeemed: entRedeemed,
          redeemedAt: (e as any).redeemedAt || e.scannedAt,
          kind: 'entitlement',
          source: 'pos_addon',
          sourceEntitlementId: e.id,
          allocatedRevenue: Number((e as any).allocatedRevenue || (e as any).pointsPaid || 0),
          posOrderId: (e as any).posOrderId,
          posOrderRef: (e as any).posOrderRef,
          productId: (e as any).productId,
          productDocId: (e as any).productDocId,
          unitLabel: (e as any).unitLabel,
          pointsPaid: Number((e as any).pointsPaid || (e as any).allocatedRevenue || 0),
          agentId: (e as any).agentId,
          agentName: (e as any).agentName,
          commissionPct: Number((e as any).commissionPct || 0),
          allocatedCommissionIDR: Number((e as any).allocatedCommissionIDR || 0),
        });
      });

      return { packageTitle, allItems: items };
    },
    [products, catalogCheckpointSources]
  );

  const resolvedPackage = useMemo(
    () => resolveBandItems(attachedBand, attachedBooking),
    [resolveBandItems, attachedBand, attachedBooking]
  );

  const visibleRedeemItems = useMemo(() => {
    if (!activeCounterFilter) return resolvedPackage.allItems;
    return resolvedPackage.allItems.filter((item) => item.categoryKey === activeCounterFilter);
  }, [resolvedPackage.allItems, activeCounterFilter]);

  const unredeemedItems = useMemo(
    () => visibleRedeemItems.filter((i) => !i.isRedeemed),
    [visibleRedeemItems]
  );
  const redeemedItems = useMemo(
    () => visibleRedeemItems.filter((i) => i.isRedeemed),
    [visibleRedeemItems]
  );

  // =========================================================================
  // REDEEM TRACKER & UNREDEEMED BANDS ENGINE (PER REDEEM POINT + REPORT)
  // =========================================================================
  const extractServiceDateYmd = useCallback((raw: any): string | null => {
    if (!raw) return null;
    const toYmd = (d: Date): string | null => {
      if (Number.isNaN(d.getTime())) return null;
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
        d.getDate()
      ).padStart(2, '0')}`;
    };
    if (raw instanceof Date) return toYmd(raw);
    if (typeof raw === 'number' && Number.isFinite(raw)) return toYmd(new Date(raw));
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) return trimmed.slice(0, 10);
      return toYmd(new Date(trimmed));
    }
    if (typeof raw?.toDate === 'function') {
      try {
        return toYmd(raw.toDate());
      } catch {
        return null;
      }
    }
    if (typeof raw?.seconds === 'number') {
      return toYmd(new Date(raw.seconds * 1000));
    }
    return null;
  }, []);

  const bandRedeemRecords = useMemo<BandRedeemTrackerRecord[]>(() => {
    const bookingsById = new Map<string, Booking>();
    bookings.forEach((b) => {
      if (b?.id) bookingsById.set(b.id, b);
    });

    const todayYmd = todayLocalYmd();
    const records: BandRedeemTrackerRecord[] = [];

    wristbands.forEach((band) => {
      if (!band || band.status === 'lost' || band.reassignedToBandBookingId) return;
      const booking = band.bookingId ? bookingsById.get(band.bookingId) || null : null;
      const bandServiceDateYmd =
        extractServiceDateYmd(band.bookingDate) ||
        extractServiceDateYmd(booking?.date) ||
        extractServiceDateYmd((booking as any)?.tourDate) ||
        extractServiceDateYmd(band.issuedAt) ||
        extractServiceDateYmd((band as any).createdAt) ||
        todayYmd;

      const rawEntMap = new Map<string, any>();
      if (Array.isArray(band.entitlements)) {
        band.entitlements.forEach((e: any) => {
          if (e?.id) rawEntMap.set(String(e.id), e);
        });
      }

      const { allItems } = resolveBandItems(band, booking);
      if (allItems.length === 0) return;

      const bandCode =
        band.bandCode ||
        (band.bookingId && band.bandSuffix
          ? formatBandBookingCode(band.bookingId, band.bandSuffix)
          : '') ||
        band.casplaSerial ||
        band.uid ||
        band.id;
      const guestName =
        band.guestName ||
        (booking as any)?.customerData?.fullName ||
        (booking as any)?.customerName ||
        'Guest';
      const reasonsMap = band.notRedeemedReasons || {};

      allItems.forEach((item) => {
        const rawEnt = item.sourceEntitlementId ? rawEntMap.get(String(item.sourceEntitlementId)) : null;
        // POS add-ons should track under their purchase/redeem date so add-ons bought today
        // always show up in Today's Redeem Tracker even if the parent booking date differs.
        const itemDateYmd =
          item.source === 'pos_addon'
            ? extractServiceDateYmd(rawEnt?.purchasedAt) ||
              extractServiceDateYmd(rawEnt?.createdAt) ||
              extractServiceDateYmd(item.redeemedAt) ||
              extractServiceDateYmd(band.lastActionAt) ||
              bandServiceDateYmd
            : bandServiceDateYmd;

        const cleanLabel = item.label.replace(/\s*\(×1\)\s*$/i, '').trim() || item.label;
        const savedReason =
          reasonsMap[item.id] ||
          (item.sourceEntitlementId ? reasonsMap[item.sourceEntitlementId] : undefined);
        const catMeta = CATEGORY_MODULE_BY_KEY[item.categoryKey];
        records.push({
          key: `${band.id}__${item.id}`,
          bandDocId: band.id,
          bandCode,
          guestName,
          serviceDateYmd: itemDateYmd,
          itemId: item.id,
          itemLabel: cleanLabel,
          categoryKey: item.categoryKey,
          categoryLabel: catMeta?.label || item.category,
          source: item.source,
          isRedeemed: item.isRedeemed,
          redeemedAt: item.redeemedAt,
          notRedeemedReason: savedReason,
        });
      });
    });

    return records;
  }, [wristbands, bookings, resolveBandItems, extractServiceDateYmd]);

  const todayRedeemTracker = useMemo(() => {
    const todayYmd = todayLocalYmd();
    const map = new Map<
      string,
      { itemLabel: string; categoryLabel: string; toRedeem: number; redeemed: number; remaining: number }
    >();

    let totalToRedeem = 0;
    let totalRedeemed = 0;
    let pendingOtherDatesCount = 0;

    bandRedeemRecords.forEach((rec) => {
      if (activeCounterFilter && rec.categoryKey !== activeCounterFilter) return;
      const redeemedYmd = rec.isRedeemed ? extractServiceDateYmd(rec.redeemedAt) : null;
      const matchesToday = rec.serviceDateYmd === todayYmd || redeemedYmd === todayYmd;
      if (!matchesToday) {
        if (!rec.isRedeemed) pendingOtherDatesCount += 1;
        return;
      }

      const existing = map.get(rec.itemLabel) || {
        itemLabel: rec.itemLabel,
        categoryLabel: rec.categoryLabel,
        toRedeem: 0,
        redeemed: 0,
        remaining: 0,
      };
      existing.toRedeem += 1;
      totalToRedeem += 1;
      if (rec.isRedeemed) {
        existing.redeemed += 1;
        totalRedeemed += 1;
      } else {
        existing.remaining += 1;
      }
      map.set(rec.itemLabel, existing);
    });

    const items = Array.from(map.values()).sort(
      (a, b) => b.toRedeem - a.toRedeem || a.itemLabel.localeCompare(b.itemLabel)
    );

    return {
      todayYmd,
      totalToRedeem,
      totalRedeemed,
      totalRemaining: Math.max(0, totalToRedeem - totalRedeemed),
      pendingOtherDatesCount,
      items,
    };
  }, [bandRedeemRecords, activeCounterFilter, extractServiceDateYmd]);

  const handleSaveNotRedeemedReason = useCallback(
    async (
      bandDocId: string,
      itemId: string,
      reason: NotRedeemedReason | '',
      note?: string
    ) => {
      const band = wristbands.find((w) => w.id === bandDocId);
      const nextMap: Record<string, NotRedeemedReasonRecord> = {};
      if (band?.notRedeemedReasons) {
        Object.entries(band.notRedeemedReasons).forEach(([k, v]) => {
          if (!v || !v.reason) return;
          nextMap[k] = v.note
            ? { reason: v.reason, note: v.note, updatedAt: v.updatedAt, updatedBy: v.updatedBy }
            : { reason: v.reason, updatedAt: v.updatedAt, updatedBy: v.updatedBy };
        });
      }

      if (!reason) {
        delete nextMap[itemId];
      } else {
        const cleanNote = note?.trim();
        const entry: NotRedeemedReasonRecord = {
          reason,
          updatedAt: new Date().toISOString(),
          updatedBy: currentUserProfile?.displayName || userEmail || 'Staff',
        };
        if (cleanNote) entry.note = cleanNote;
        nextMap[itemId] = entry;
      }

      await updateDoc(doc(db, 'rfid_wristbands', bandDocId), {
        notRedeemedReasons: nextMap,
        updatedAt: serverTimestamp(),
      });
    },
    [wristbands, currentUserProfile?.displayName, userEmail]
  );

  // =========================================================================
  // POS COMPUTED VALUES & HANDLERS
  // =========================================================================
  const effectiveCategoryFilter: 'all' | CategoryModuleKey = lockedRoleModule
    ? lockedRoleModule.key
    : selectedCategory;

  const visibleProducts = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return products
      .filter((p) =>
        effectiveCategoryFilter === 'all' ? true : p.categoryKey === effectiveCategoryFilter
      )
      .filter((p) => {
        if (!q) return true;
        return (
          (p.name || '').toLowerCase().includes(q) ||
          (p.sku || '').toLowerCase().includes(q) ||
          (p.description || p.subtitle || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => a.categoryKey.localeCompare(b.categoryKey) || a.name.localeCompare(b.name));
  }, [products, effectiveCategoryFilter, searchTerm]);

  const cartLines = useMemo(() => {
    return Object.entries(cart)
      .filter(([, qty]) => qty > 0)
      .map(([id, qty]) => {
        const product = products.find((p) => p.id === id);
        return product ? { product, qty } : null;
      })
      .filter((x): x is { product: CategoryProductDoc; qty: number } => Boolean(x));
  }, [cart, products]);

  useEffect(() => {
    if (instantRedeemManual || effectiveRole === 'fnb_staff') return;
    if (cartLines.length === 0) {
      setInstantRedeem(false);
      return;
    }
    setInstantRedeem(cartLines.every((l) => l.product.categoryKey === 'fnb'));
  }, [cartLines, instantRedeemManual, effectiveRole]);

  const posTotals = useMemo(() => {
    let totalItems = 0;
    let totalIdr = 0;
    let totalPoints = 0;
    for (const line of cartLines) {
      totalItems += line.qty;
      const unitIdr = Number(line.product.publishedPrice || 0);
      const unitPts = Number(line.product.pointPrice || idrToNfcCoins(unitIdr));
      totalIdr += unitIdr * line.qty;
      totalPoints += unitPts * line.qty;
    }
    return { totalItems, totalIdr, totalPoints };
  }, [cartLines]);

  const isBandPoints = paymentTender === 'band_points';
  const bandPointsBalance = attachedBand ? getBandCoinBalance(attachedBand) : 0;
  const pointShortfall = Math.max(0, posTotals.totalPoints - bandPointsBalance);
  const hasInsufficientPoints = Boolean(
    attachedBand && isBandPoints && posTotals.totalPoints > 0 && pointShortfall > 0
  );
  const remainingBandPoints =
    attachedBand && isBandPoints
      ? Math.max(0, bandPointsBalance - posTotals.totalPoints)
      : Number.POSITIVE_INFINITY;
  const canSubmitPos =
    !submittingPos &&
    cartLines.length > 0 &&
    Boolean(attachedBand) &&
    (!isBandPoints || (posTotals.totalPoints > 0 && bandPointsBalance >= posTotals.totalPoints));

  const adjustQty = (productId: string, delta: number) => {
    if (delta > 0 && attachedBand && isBandPoints) {
      const prod = products.find((p) => p.id === productId);
      if (prod) {
        const unitIdr = Number(prod.publishedPrice || 0);
        const unitPts = Number(prod.pointPrice || idrToNfcCoins(unitIdr));
        if (posTotals.totalPoints + unitPts > bandPointsBalance) {
          const shortBy = posTotals.totalPoints + unitPts - bandPointsBalance;
          playNfcBeep('err', true);
          setFeedback({
            type: 'error',
            title: 'Insufficient Points — Cannot Add Item',
            detail: `${prod.name} requires ${unitPts.toLocaleString()} Pts, but ${
              attachedBand.guestName || 'Guest'
            } only has ${Math.max(0, bandPointsBalance - posTotals.totalPoints).toLocaleString()} Pts left. Top up +${shortBy.toLocaleString()} Pts or switch to Cash / QRIS / Card.`,
            ctaLabel: canUseTopUp ? `Top Up +${shortBy} Pts` : undefined,
            ctaTab: canUseTopUp ? 'topup' : undefined,
          });
          return;
        }
      }
    }
    setCart((prev) => {
      const nextQty = Math.max(0, (prev[productId] || 0) + delta);
      const next = { ...prev };
      if (nextQty === 0) delete next[productId];
      else next[productId] = nextQty;
      return next;
    });
  };

  const executePosSaleForBand = async (
    targetBand: StoredWristbandDoc,
    opts?: { autoClearAfter?: boolean; forceInstantRedeem?: boolean }
  ) => {
    setFeedback(null);
    if (cartLines.length === 0 || submittingPos) return;

    const livePts = getBandCoinBalance(targetBand);
    const liveShortfall = Math.max(0, posTotals.totalPoints - livePts);
    const targetBandCode = getBandCodeForDoc(targetBand);

    if (isBandPoints && liveShortfall > 0) {
      playNfcBeep('err', true);
      const shortIdr = liveShortfall * NFC_COIN_VALUE_IDR;
      const availIdr = livePts * NFC_COIN_VALUE_IDR;
      if (opts?.autoClearAfter) {
        triggerScanFlash(
          {
            tone: 'error',
            headline: 'INSUFFICIENT BALANCE',
            guestName: targetBand.guestName || 'Guest',
            bandCode: targetBandCode,
            detail: `Order ${formatIDR(posTotals.totalIdr)} · Band has ${formatIDR(availIdr)}`,
            subDetail: `Short by ${formatIDR(shortIdr)} (${liveShortfall.toLocaleString()} Pts)`,
            actionLabel: 'Switch to Cash',
            onAction: () => {
              setPaymentTender('cash');
              dismissScanFlash();
            },
            secondaryLabel: 'Cancel Order',
            onSecondary: () => {
              setCart({});
              setInstantRedeemManual(false);
              dismissScanFlash();
            },
          },
          4500
        );
      } else {
        setCart({});
        setInstantRedeemManual(false);
        setFeedback({
          type: 'error',
          title: 'Transaction Cancelled Automatically — Insufficient Balance',
          detail: `Order needed ${formatIDR(posTotals.totalIdr)}, band only has ${formatIDR(availIdr)} (short ${formatIDR(shortIdr)}). Order was cancelled.`,
          ctaLabel: canUseTopUp ? `Top Up +${formatIDR(shortIdr)}` : undefined,
          ctaTab: canUseTopUp ? 'topup' : undefined,
        });
      }
      return;
    }

    setSubmittingPos(true);
    try {
      const staffEmail = auth.currentUser?.email || userEmail || 'pos-staff';
      const targetBooking = targetBand.bookingId
        ? bookings.find((b) => b.id === targetBand.bookingId) || null
        : null;
      const targetAgent = resolveBandAgentAttribution(targetBand, targetBooking, agents);
      const effectiveInstant = Boolean(opts?.forceInstantRedeem ?? (isFnbRole || instantRedeem));

      const result = await executePointsOnlyAddonCheckout({
        attachedBand: targetBand,
        lines: cartLines.map(({ product, qty }) => ({
          productId: product.sku || product.id,
          docId: product.id,
          name: product.name,
          categoryKey: product.categoryKey,
          divisionCode: product.divisionCode,
          unitPriceIdr: Number(product.publishedPrice || 0),
          unitPointPrice: Number(
            product.pointPrice || idrToNfcCoins(Number(product.publishedPrice || 0))
          ),
          qty,
          iconKey: resolveItemIconKey(product.iconKey, product.name, product.categoryKey),
          reiconName: product.reiconName,
          customIconSvg: product.customIconSvg,
        })),
        agent: targetAgent,
        staffEmail,
        stationLabel: lockedRoleModule ? lockedRoleModule.counterLabel : 'Counter POS',
        paymentTender,
        instantRedeem: effectiveInstant,
      });

      setCart({});
      setInstantRedeemManual(false);
      playNfcBeep('ok', true);
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(40);
      }

      const remainingIdr = result.remainingPoints * NFC_COIN_VALUE_IDR;
      const tenderSummary =
        result.paymentTender === 'band_points'
          ? `Paid ${formatIDR(result.totalAmountIdr)} · Left ${formatIDR(remainingIdr)} (${result.remainingPoints.toLocaleString()} Pts)`
          : `${result.paymentMethod} · ${formatIDR(result.totalAmountIdr)}`;

      if (opts?.autoClearAfter || isFnbRole) {
        setAttachedBandDocId('');
        setVerifiedByPhysicalScan(false);
        setScanInput('');
      }

      triggerScanFlash(
        {
          tone: 'success',
          headline: result.instantRedeemed
            ? `PAID · ${formatIDR(result.totalAmountIdr)}`
            : `ADDED TO BAND · ${formatIDR(result.totalAmountIdr)}`,
          guestName: result.guestName,
          bandCode: result.bandCode,
          detail:
            result.paymentTender === 'band_points'
              ? `Balance left: ${formatIDR(remainingIdr)} (${result.remainingPoints.toLocaleString()} Pts)`
              : `Collected via ${result.paymentMethod}`,
          subDetail: `${result.orderRef} · ${
            result.instantRedeemed ? 'Delivered & Redeemed' : `${result.totalUnits} ticket(s) queued`
          }`,
        },
        1750
      );

      setFeedback({
        type: 'success',
        title: result.instantRedeemed
          ? `Delivered & Redeemed (${result.orderRef})`
          : `Added ${result.totalUnits} Ticket${result.totalUnits > 1 ? 's' : ''} to ${result.bandCode} (${result.orderRef})`,
        detail: `${result.guestName} · ${tenderSummary}`,
        ctaLabel: !result.instantRedeemed ? 'View in Redeem' : undefined,
        ctaTab: !result.instantRedeemed ? 'redeem' : undefined,
      });
    } catch (err: any) {
      playNfcBeep('err', true);
      const isInsufficient =
        err?.code === 'INSUFFICIENT_POINTS' ||
        String(err?.message || '').includes('INSUFFICIENT_POINTS') ||
        String(err?.message || '').toLowerCase().includes('insufficient band points');

      if (isInsufficient) {
        const reqPts = Number(err?.requiredPoints || posTotals.totalPoints || 0);
        const availPts = Number(err?.availablePoints ?? livePts ?? 0);
        const deficit = Math.max(0, reqPts - availPts);
        setCart({});
        setInstantRedeemManual(false);
        triggerScanFlash(
          {
            tone: 'error',
            headline: 'INSUFFICIENT BALANCE',
            guestName: targetBand.guestName || 'Guest',
            bandCode: targetBandCode,
            detail: `Required ${formatIDR(reqPts * NFC_COIN_VALUE_IDR)} · Available ${formatIDR(
              availPts * NFC_COIN_VALUE_IDR
            )}`,
            subDetail: 'Transaction aborted automatically.',
          },
          2600
        );
        setFeedback({
          type: 'error',
          title: 'Transaction Cancelled Automatically — Insufficient Balance',
          detail: `Order needed ${formatIDR(reqPts * NFC_COIN_VALUE_IDR)}, band only has ${formatIDR(
            availPts * NFC_COIN_VALUE_IDR
          )}. Transaction was aborted cleanly.`,
          ctaLabel: canUseTopUp && deficit > 0 ? `Top Up +${formatIDR(deficit * NFC_COIN_VALUE_IDR)}` : undefined,
          ctaTab: canUseTopUp && deficit > 0 ? 'topup' : undefined,
        });
      } else {
        setFeedback({
          type: 'error',
          title: 'Checkout failed',
          detail: err?.message || 'Could not complete order.',
        });
      }
    } finally {
      setSubmittingPos(false);
    }
  };

  const handleCompletePosSale = async (e: React.FormEvent) => {
    e.preventDefault();
    if (cartLines.length === 0) return;
    if (!attachedBand) {
      setFeedback({
        type: 'error',
        title: 'Scan a guest wristband first',
        detail: 'Tap the guest band so the order links straight to their profile.',
      });
      return;
    }
    await executePosSaleForBand(attachedBand, { autoClearAfter: isFnbRole });
  };

  // =========================================================================
  // TOP-UP COMPUTED VALUES & HANDLER (SINGLE-CALL ATOMIC D1 + FIRESTORE FALLBACK)
  // =========================================================================
  const parsedTopUpPoints = useMemo(() => {
    const n = parseInt(topUpPointsInput.replace(/[^0-9]/g, ''), 10);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }, [topUpPointsInput]);

  const topUpAmountIdr = parsedTopUpPoints * NFC_COIN_VALUE_IDR;
  const parsedCashReceived = useMemo(() => {
    const n = parseInt(cashReceivedInput.replace(/[^0-9]/g, ''), 10);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }, [cashReceivedInput]);
  const changeDueIdr =
    topUpPaymentMethod === 'Cash (IDR)' && parsedCashReceived > 0
      ? Math.max(0, parsedCashReceived - topUpAmountIdr)
      : 0;

  const handleConfirmTopUp = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    if (!attachedBand) {
      setFeedback({ type: 'error', title: 'Scan a guest wristband first.' });
      return;
    }
    if (parsedTopUpPoints <= 0) {
      setFeedback({ type: 'error', title: 'Enter a valid top-up amount.' });
      return;
    }

    setSubmittingTopUp(true);
    const nowIso = new Date().toISOString();
    const todayStr = todayLocalYmd();
    const refCode = `TOP-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
    const staffEmail = auth.currentUser?.email || userEmail || 'counter-staff';
    const bandCode = getBandCodeForDoc(attachedBand);
    const bandBookingId = getBandBookingIdForDoc(attachedBand);
    const debitCode = topUpPaymentMethod === 'Cash (IDR)' ? '1-00-01' : '1-00-02';
    const debitName =
      topUpPaymentMethod === 'Cash (IDR)'
        ? 'Kas Operasional (Cash on Hand)'
        : 'Bank BCA Operasional / QRIS / EDC';

    try {
      let updatedPoints = 0;

      if (isD1BackendEnabled()) {
        const expectedBalanceAfter = getBandCoinBalance(attachedBand) + parsedTopUpPoints;
        const historyEntry = {
          id: `topup_${Date.now()}`,
          timestamp: nowIso,
          bandDocId: attachedBand.id,
          bandBookingId,
          bandSuffix: attachedBand.bandSuffix || 'A1',
          uid: attachedBand.uid,
          bookingId: attachedBand.bookingId || refCode,
          slotIndex: Number(attachedBand.slotIndex || 1),
          slotLabel: attachedBand.slotLabel || 'Guest #1',
          actionType: 'POINTS_TOPUP' as const,
          title: `Counter Top-Up (+${formatIDR(topUpAmountIdr)})`,
          details: `${topUpPaymentMethod} · +${parsedTopUpPoints.toLocaleString()} Pts${
            topUpNote.trim() ? ` · ${topUpNote.trim()}` : ''
          }`,
          pointsDelta: parsedTopUpPoints,
          balanceAfter: expectedBalanceAfter,
          staffName: staffEmail,
        };

        const atomicRes = await d1PosAtomicCommitClient({
          mode: 'topup',
          bandDocId: attachedBand.id,
          pointsDelta: parsedTopUpPoints,
          bandPatch: {
            lastActionAt: nowIso,
            lastActionSummary: `Top-Up: +${formatIDR(topUpAmountIdr)} (${topUpPaymentMethod})`,
          },
          prependHistory: historyEntry,
          extraWrites: [
            {
              collection: 'nfc_transactions',
              docId: `topup_tx_${refCode}`,
              data: {
                refCode,
                type: 'TOP_UP',
                uid: attachedBand.uid || '',
                bandDocId: attachedBand.id,
                bandBookingId,
                bandCode,
                bookingId: attachedBand.bookingId || '',
                guestName: attachedBand.guestName || 'Guest',
                pointsDelta: parsedTopUpPoints,
                pointsBalanceAfter: expectedBalanceAfter,
                balanceAfter: expectedBalanceAfter,
                amountIdr: topUpAmountIdr,
                paymentMethod: topUpPaymentMethod,
                receiptNote: topUpNote.trim() || undefined,
                createdAt: nowIso,
                operatorEmail: staffEmail,
              },
            },
            {
              collection: 'rfid_logs',
              docId: `topup_log_${refCode}`,
              data: {
                uid: attachedBand.uid || '',
                bandDocId: attachedBand.id,
                bandBookingId,
                bandCode,
                bookingId: attachedBand.bookingId || refCode,
                guestName: attachedBand.guestName || 'Guest',
                action: `Counter Top-Up: +${parsedTopUpPoints.toLocaleString()} Pts via ${topUpPaymentMethod}`,
                location: 'Counter Top-Up',
                timestamp: nowIso,
                amount: topUpAmountIdr,
                points: parsedTopUpPoints,
                status: 'success',
                category: 'topup',
                operatorEmail: staffEmail,
              },
            },
            {
              collection: 'accounting_entries',
              docId: `topup_acc_${refCode}`,
              data: {
                date: todayStr,
                createdAt: nowIso,
                type: 'LIABILITY',
                category: 'NFC Wristband Deposit (Prepaid)',
                description: `Band Top-Up Deposit +${formatIDR(topUpAmountIdr)} (${bandCode} - ${attachedBand.guestName || 'Guest'}) via ${topUpPaymentMethod}`,
                amount: topUpAmountIdr,
                paymentMethod: topUpPaymentMethod,
                bookingId: attachedBand.bookingId || '',
                reference: refCode,
                status: 'POSTED',
              },
            },
            {
              collection: 'accounting_journals',
              docId: `jv_topup_${refCode}`,
              data: {
                entryNo: `JV-${refCode}`,
                date: todayStr,
                reference: refCode,
                description: `Band Top-Up ${bandCode} (+${formatIDR(topUpAmountIdr)} via ${topUpPaymentMethod})`,
                source: 'NFC_TOPUP',
                status: 'posted',
                totalDebit: topUpAmountIdr,
                totalCredit: topUpAmountIdr,
                lines: [
                  {
                    accountCode: debitCode,
                    accountName: debitName,
                    divisionCode: '00',
                    debit: topUpAmountIdr,
                    credit: 0,
                    memo: `Top-Up ${bandCode} (${topUpPaymentMethod})`,
                  },
                  {
                    accountCode: '2-00-02',
                    accountName: 'Deposit Gelang NFC Tamu (Unearned Points)',
                    divisionCode: '00',
                    debit: 0,
                    credit: topUpAmountIdr,
                    memo: `Guest Deposit ${attachedBand.guestName || 'Guest'}`,
                  },
                ],
                createdBy: staffEmail,
                createdAt: nowIso,
              },
            },
          ],
        });
        updatedPoints = atomicRes.pointsBalanceAfter;

        void executeAtomicNfcTap({
          idempotencyKey: `topup_${attachedBand.id}_${refCode}`,
          nfcUid: attachedBand.uid || bandCode,
          bandDocId: attachedBand.id,
          bookingId: attachedBand.bookingId || refCode,
          divisionCode: '00',
          tapMode: 'TOPUP_POINT',
          itemName: `Counter Top-Up (${topUpPaymentMethod})`,
          qty: parsedTopUpPoints,
          amountIDR: topUpAmountIdr,
          deductBandBalanceInTransaction: false,
          staffName: staffEmail,
        }).catch(() => {});
      } else {
        const bandRef = doc(db, 'rfid_wristbands', attachedBand.id);
        await runTransaction(db, async (tx) => {
          const snap = await tx.get(bandRef);
          if (!snap.exists()) throw new Error('Wristband record not found.');
          const data = snap.data() as any;
          const livePts = getBandCoinBalance({ id: snap.id, ...data });
          updatedPoints = livePts + parsedTopUpPoints;
          const updatedWalletIdr = updatedPoints * NFC_COIN_VALUE_IDR;

          const prevHistory = Array.isArray(data.bandHistory) ? data.bandHistory : [];
          const historyEntry = {
            id: `topup_${Date.now()}`,
            timestamp: nowIso,
            bandDocId: attachedBand.id,
            bandBookingId,
            bandSuffix: attachedBand.bandSuffix || 'A1',
            uid: attachedBand.uid,
            bookingId: attachedBand.bookingId || refCode,
            slotIndex: Number(attachedBand.slotIndex || 1),
            slotLabel: attachedBand.slotLabel || 'Guest #1',
            actionType: 'POINTS_TOPUP' as const,
            title: `Counter Top-Up (+${formatIDR(topUpAmountIdr)})`,
            details: `${topUpPaymentMethod} · +${parsedTopUpPoints.toLocaleString()} Pts${
              topUpNote.trim() ? ` · ${topUpNote.trim()}` : ''
            }`,
            pointsDelta: parsedTopUpPoints,
            balanceAfter: updatedPoints,
            staffName: staffEmail,
          };

          tx.update(bandRef, {
            pointsBalance: updatedPoints,
            walletBalance: updatedWalletIdr,
            balance: updatedPoints,
            bandHistory: [historyEntry, ...prevHistory].slice(0, 60),
            lastActionAt: nowIso,
            lastActionSummary: `Top-Up: +${formatIDR(topUpAmountIdr)} (${topUpPaymentMethod})`,
            updatedAt: serverTimestamp(),
          });
        });

        await addDoc(collection(db, 'nfc_transactions'), {
          refCode,
          type: 'TOP_UP',
          uid: attachedBand.uid || '',
          bandDocId: attachedBand.id,
          bandBookingId,
          bandCode,
          bookingId: attachedBand.bookingId || '',
          guestName: attachedBand.guestName || 'Guest',
          pointsDelta: parsedTopUpPoints,
          pointsBalanceAfter: updatedPoints,
          balanceAfter: updatedPoints,
          amountIdr: topUpAmountIdr,
          paymentMethod: topUpPaymentMethod,
          receiptNote: topUpNote.trim() || undefined,
          createdAt: nowIso,
          serverCreatedAt: serverTimestamp(),
          operatorEmail: staffEmail,
        });

        void Promise.allSettled([
          addDoc(collection(db, 'rfid_logs'), {
            uid: attachedBand.uid || '',
            bandDocId: attachedBand.id,
            bandBookingId,
            bandCode,
            bookingId: attachedBand.bookingId || refCode,
            guestName: attachedBand.guestName || 'Guest',
            action: `Counter Top-Up: +${parsedTopUpPoints.toLocaleString()} Pts via ${topUpPaymentMethod}`,
            location: 'Counter Top-Up',
            timestamp: nowIso,
            amount: topUpAmountIdr,
            points: parsedTopUpPoints,
            status: 'success',
            category: 'topup',
            operatorEmail: staffEmail,
          }),
          addDoc(collection(db, 'accounting_entries'), {
            date: todayStr,
            createdAt: nowIso,
            type: 'LIABILITY',
            category: 'NFC Wristband Deposit (Prepaid)',
            description: `Band Top-Up Deposit +${formatIDR(topUpAmountIdr)} (${bandCode} - ${attachedBand.guestName || 'Guest'}) via ${topUpPaymentMethod}`,
            amount: topUpAmountIdr,
            paymentMethod: topUpPaymentMethod,
            bookingId: attachedBand.bookingId || '',
            reference: refCode,
            status: 'POSTED',
          }),
          executeAtomicNfcTap({
            idempotencyKey: `topup_${attachedBand.id}_${refCode}`,
            nfcUid: attachedBand.uid || bandCode,
            bandDocId: attachedBand.id,
            bookingId: attachedBand.bookingId || refCode,
            divisionCode: '00',
            tapMode: 'TOPUP_POINT',
            itemName: `Counter Top-Up (${topUpPaymentMethod})`,
            qty: parsedTopUpPoints,
            amountIDR: topUpAmountIdr,
            deductBandBalanceInTransaction: false,
            staffName: staffEmail,
          }),
          setDoc(doc(db, 'accounting_journals', `jv_topup_${refCode}`), {
            entryNo: `JV-${refCode}`,
            date: todayStr,
            reference: refCode,
            description: `Band Top-Up ${bandCode} (+${formatIDR(topUpAmountIdr)} via ${topUpPaymentMethod})`,
            source: 'NFC_TOPUP',
            status: 'posted',
            totalDebit: topUpAmountIdr,
            totalCredit: topUpAmountIdr,
            lines: [
              {
                accountCode: debitCode,
                accountName: debitName,
                divisionCode: '00',
                debit: topUpAmountIdr,
                credit: 0,
                memo: `Top-Up ${bandCode} (${topUpPaymentMethod})`,
              },
              {
                accountCode: '2-00-02',
                accountName: 'Deposit Gelang NFC Tamu (Unearned Points)',
                divisionCode: '00',
                debit: 0,
                credit: topUpAmountIdr,
                memo: `Guest Deposit ${attachedBand.guestName || 'Guest'}`,
              },
            ],
            createdBy: staffEmail,
            createdAt: serverTimestamp(),
          }),
        ]);
      }

      playNfcBeep('ok', true);
      setCashReceivedInput('');
      setTopUpNote('');
      triggerScanFlash(
        {
          tone: 'success',
          headline: `TOP UP +${formatIDR(topUpAmountIdr)}`,
          guestName: attachedBand.guestName || 'Guest',
          bandCode,
          detail: `New Balance: ${formatIDR(updatedPoints * NFC_COIN_VALUE_IDR)} (${updatedPoints.toLocaleString()} Pts)`,
          subDetail: `${topUpPaymentMethod} · ${refCode}`,
        },
        1750
      );
      setFeedback({
        type: 'success',
        title: `Added +${formatIDR(topUpAmountIdr)} to ${bandCode} (${refCode})`,
        detail: `${attachedBand.guestName || 'Guest'} · ${topUpPaymentMethod} · New balance: ${formatIDR(
          updatedPoints * NFC_COIN_VALUE_IDR
        )} (${updatedPoints.toLocaleString()} Pts)`,
        ctaLabel: 'Go to POS',
        ctaTab: 'pos',
      });
    } catch (err: any) {
      playNfcBeep('err', true);
      setFeedback({
        type: 'error',
        title: 'Top-up failed',
        detail: err?.message || 'Could not add balance.',
      });
    } finally {
      setSubmittingTopUp(false);
    }
  };

  // =========================================================================
  // ONE-TAP REDEEM & STATION-LOCKED AUTO-REDEEM (ATOMIC D1 + FALLBACK)
  // =========================================================================
  const executeRedeemForBand = async (
    targetBand: StoredWristbandDoc,
    targetBooking: Booking | null,
    allItems: UnifiedRedeemItem[],
    item: UnifiedRedeemItem,
    opts?: { autoClearAfter?: boolean; checkpointLabel?: string }
  ) => {
    if (item.isRedeemed || redeemingItemId) return;
    setRedeemingItemId(item.id);
    setFeedback(null);

    const nowIso = new Date().toISOString();
    const staffEmail = auth.currentUser?.email || userEmail || 'station-staff';
    const bandBookingId = getBandBookingIdForDoc(targetBand);
    const bandCode = getBandCodeForDoc(targetBand);
    const stationTitle = opts?.checkpointLabel || activeCounterLabel;

    const updatedEntitlements: RfidEntitlementItem[] = allItems.map((bItem, idx) => {
      const isTarget = bItem.id === item.id;
      const nowRedeemed = isTarget ? true : bItem.isRedeemed;
      return {
        id: bItem.sourceEntitlementId || bItem.id,
        name: bItem.label,
        category: bItem.category,
        checkpointCategory: bItem.category,
        categoryKey: bItem.categoryKey,
        iconKey: bItem.iconKey,
        ...(bItem.reiconName ? { reiconName: bItem.reiconName } : {}),
        ...(bItem.customIconSvg ? { customIconSvg: bItem.customIconSvg } : {}),
        sequence: idx + 1,
        quantity: 1,
        source: bItem.source,
        ...(bItem.posOrderId ? { posOrderId: bItem.posOrderId } : {}),
        ...(bItem.posOrderRef ? { posOrderRef: bItem.posOrderRef } : {}),
        ...(bItem.productId ? { productId: bItem.productId } : {}),
        ...(bItem.productDocId ? { productDocId: bItem.productDocId } : {}),
        ...(bItem.unitLabel ? { unitLabel: bItem.unitLabel } : {}),
        ...(bItem.pointsPaid ? { pointsPaid: bItem.pointsPaid } : {}),
        ...(bItem.agentId ? { agentId: bItem.agentId } : {}),
        ...(bItem.agentName ? { agentName: bItem.agentName } : {}),
        ...(typeof bItem.commissionPct === 'number' && bItem.commissionPct > 0
          ? { commissionPct: bItem.commissionPct }
          : {}),
        ...(typeof bItem.allocatedCommissionIDR === 'number' && bItem.allocatedCommissionIDR > 0
          ? { allocatedCommissionIDR: bItem.allocatedCommissionIDR }
          : {}),
        allocatedRevenue: bItem.allocatedRevenue,
        active: !nowRedeemed,
        status: nowRedeemed ? 'inactive' : 'active',
        scannedAt: isTarget ? nowIso : bItem.redeemedAt,
        scannedBy: isTarget ? staffEmail : undefined,
      };
    });

    const allRedeemed =
      updatedEntitlements.length > 0 &&
      updatedEntitlements.every((e) => !e.active || e.status === 'inactive');
    const allocatedRevenue =
      item.source === 'pos_addon'
        ? Math.round(Number(item.allocatedRevenue || item.pointsPaid || 0))
        : 0;
    const currentCoins = getBandCoinBalance(targetBand);
    const historyEntry = {
      id: `redeem_${Date.now()}`,
      timestamp: nowIso,
      bandDocId: targetBand.id,
      bandBookingId,
      bandSuffix: targetBand.bandSuffix,
      uid: targetBand.uid,
      bookingId: targetBand.bookingId || '',
      slotIndex: Number(targetBand.slotIndex || 1),
      slotLabel: targetBand.slotLabel || 'Guest #1',
      actionType: 'ACTIVITY_REDEEMED',
      title: `Redeemed${item.source === 'pos_addon' ? ' Add-On' : ''}: ${item.label}`,
      details: `Redeem Station (${stationTitle})${
        item.posOrderRef ? ` · ${item.posOrderRef}` : ''
      }`,
      pointsDelta: 0,
      balanceAfter: currentCoins,
      staffName: staffEmail,
    };

    const entIdToRedeem = item.sourceEntitlementId || item.id;
    const hasRealBooking =
      Boolean(targetBand.bookingId) && !targetBand.bookingId.startsWith('WLK-');
    const divCode =
      CATEGORY_MODULE_BY_KEY[item.categoryKey]?.divisionCode ||
      resolveDivisionFromCategory(`${item.category} ${item.label}`);
    const targetAgent = resolveBandAgentAttribution(targetBand, targetBooking, agents);
    const effectiveAgentId =
      item.agentId || (item.source === 'pos_addon' ? targetAgent?.agentId : undefined);
    const effectiveAgentName =
      item.agentName || (item.source === 'pos_addon' ? targetAgent?.agentName : undefined);
    const effectiveCommIDR =
      item.source === 'pos_addon' && effectiveAgentId
        ? Math.max(0, Math.round(Number(item.allocatedCommissionIDR || 0)))
        : 0;

    try {
      if (isD1BackendEnabled()) {
        const bandPatch: Record<string, any> = {
          hasAnyRedemption: true,
          lastActionAt: nowIso,
          lastActionSummary: `Redeemed (${stationTitle}): ${item.label}`,
        };
        if (item.kind === 'depart_boat') {
          bandPatch.fastboatDepartStatus = 'redeemed';
          bandPatch.fastboatDepartRedeemedAt = nowIso;
        } else if (item.kind === 'return_boat') {
          bandPatch.fastboatReturnStatus = 'redeemed';
          bandPatch.fastboatReturnRedeemedAt = nowIso;
        }

        const extraWrites: Array<{ collection: string; docId: string; data: Record<string, any> }> = [
          {
            collection: 'rfid_logs',
            docId: `red_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            data: {
              uid: targetBand.uid,
              bandBookingId,
              bandCode,
              bookingId: targetBand.bookingId,
              guestName: targetBand.guestName,
              action: `Redeemed (${stationTitle}${item.source === 'pos_addon' ? ' Add-On' : ''}): ${item.label}`,
              location: `${stationTitle} Redeem Station`,
              timestamp: nowIso,
              amount: allocatedRevenue,
              status: 'success',
              category: item.categoryKey,
              source: item.source,
              ...(item.posOrderId ? { posOrderId: item.posOrderId } : {}),
              ...(item.posOrderRef ? { posOrderRef: item.posOrderRef } : {}),
              operatorEmail: staffEmail,
            },
          },
        ];

        // Include agent commission payout write inside the atomic staff commit so field staff
        // never hit 403 permission-denied on ACCOUNTING_STRICT_WRITE_COLLECTIONS.
        if (item.source === 'pos_addon' && effectiveAgentId && effectiveCommIDR > 0) {
          const safeEntKey = `${targetBand.id}_${entIdToRedeem}`
            .replace(/[^a-zA-Z0-9_-]/g, '_')
            .slice(0, 95);
          extraWrites.push({
            collection: 'payouts',
            docId: `pos_comm_${safeEntKey}`,
            data: {
              type: 'agent_commission',
              source: 'pos_addon',
              agentId: effectiveAgentId,
              agentName: effectiveAgentName || 'Travel Agent',
              bookingId: targetBand.bookingId || item.posOrderRef || '',
              posOrderId: item.posOrderId || '',
              posOrderRef: item.posOrderRef || '',
              bandCode,
              guestName: targetBand.guestName || 'Guest',
              itemName: item.label,
              itemLabel: item.label,
              divisionCode: divCode,
              grossAmount: allocatedRevenue,
              commissionPct: Number(item.commissionPct || 0),
              amount: effectiveCommIDR,
              amountIDR: effectiveCommIDR,
              currency: 'IDR',
              status: 'pending',
              paymentMethod: 'Bank Transfer',
              referenceNote: `POS Add-On ${item.posOrderRef || bandCode}: ${item.label}`,
              notes: `On-Site POS Add-On (${item.posOrderRef || bandCode}): ${item.label} · ${Number(item.commissionPct || 0)}% Comm (Redeemed)`,
              redeemedAt: nowIso,
              redeemedBy: staffEmail,
              createdAt: nowIso,
              updatedAt: nowIso,
            },
          });
        }

        // Only send fallback full entitlements array if this band has no stored entitlements yet
        const hasStoredEntitlements =
          Array.isArray(targetBand.entitlements) && targetBand.entitlements.length > 0;
        if (!hasStoredEntitlements) {
          bandPatch.entitlements = updatedEntitlements;
          bandPatch.redeemed = allRedeemed;
        }

        await d1PosAtomicCommitClient({
          mode: 'redeem',
          bandDocId: targetBand.id,
          bandPatch,
          prependHistory: historyEntry,
          redeemedEntitlementId: entIdToRedeem,
          redeemPatch: {
            entitlementId: entIdToRedeem,
            scannedAt: nowIso,
            scannedBy: staffEmail,
            itemLabel: item.label,
            redeemLocation: stationTitle,
          },
          ...(item.source === 'pos_addon' && (item.posOrderId || item.posOrderRef)
            ? {
                posOrderRedeemSync: {
                  posOrderId: item.posOrderId,
                  posOrderRef: item.posOrderRef,
                  lastRedeemedAt: nowIso,
                  lastRedeemedBy: staffEmail,
                },
              }
            : {}),
          extraWrites,
        });
      } else {
        const bandRef = doc(db, 'rfid_wristbands', targetBand.id);
        await runTransaction(db, async (tx) => {
          const snap = await tx.get(bandRef);
          if (!snap.exists()) throw new Error('Wristband record not found.');
          const data = snap.data() as any;
          const prevHistory = Array.isArray(data.bandHistory) ? data.bandHistory : [];
          const freshEnts: any[] = Array.isArray(data.entitlements) ? data.entitlements : [];
          let patchedFresh = false;
          const nextEnts =
            freshEnts.length > 0
              ? freshEnts.map((e: any) => {
                  if (String(e?.id || '') === entIdToRedeem) {
                    patchedFresh = true;
                    return {
                      ...e,
                      active: false,
                      status: 'inactive',
                      scannedAt: nowIso,
                      scannedBy: staffEmail,
                      redeemedAt: nowIso,
                      redeemedBy: staffEmail,
                      redeemLocation: stationTitle,
                    };
                  }
                  return e;
                })
              : updatedEntitlements;

          const finalEnts = patchedFresh || freshEnts.length === 0 ? nextEnts : updatedEntitlements;
          const freshRedeemedIds = new Set<string>(
            [
              ...(Array.isArray(data.redeemedEntitlements) ? data.redeemedEntitlements : []),
              entIdToRedeem,
            ].map((id: any) => String(id || ''))
          );
          const freshAllDone =
            finalEnts.length > 0 &&
            finalEnts.every(
              (e: any) =>
                !e?.active ||
                e?.status === 'inactive' ||
                e?.status === 'redeemed' ||
                freshRedeemedIds.has(String(e?.id || ''))
            );

          const bandUpdates: Record<string, any> = {
            entitlements: finalEnts,
            redeemedEntitlements: arrayUnion(entIdToRedeem),
            hasAnyRedemption: true,
            redeemed: freshAllDone,
            bandHistory: [historyEntry, ...prevHistory].slice(0, 60),
            lastActionAt: nowIso,
            lastActionSummary: `Redeemed (${stationTitle}): ${item.label}`,
            updatedAt: serverTimestamp(),
          };
          if (item.kind === 'depart_boat') {
            bandUpdates.fastboatDepartStatus = 'redeemed';
            bandUpdates.fastboatDepartRedeemedAt = nowIso;
          } else if (item.kind === 'return_boat') {
            bandUpdates.fastboatReturnStatus = 'redeemed';
            bandUpdates.fastboatReturnRedeemedAt = nowIso;
          }
          tx.update(bandRef, bandUpdates);
        });

        await addDoc(collection(db, 'rfid_logs'), {
          uid: targetBand.uid,
          bandBookingId,
          bandCode,
          bookingId: targetBand.bookingId,
          guestName: targetBand.guestName,
          action: `Redeemed (${stationTitle}${item.source === 'pos_addon' ? ' Add-On' : ''}): ${item.label}`,
          location: `${stationTitle} Redeem Station`,
          timestamp: nowIso,
          amount: allocatedRevenue,
          status: 'success',
          category: item.categoryKey,
          source: item.source,
          ...(item.posOrderId ? { posOrderId: item.posOrderId } : {}),
          ...(item.posOrderRef ? { posOrderRef: item.posOrderRef } : {}),
          operatorEmail: staffEmail,
        }).catch((err) => console.warn('[UnifiedCounterStation] rfid_logs write failed:', err));
      }

      const redeemBgTasks: Array<Promise<unknown>> = [
        recognizeItemRedemptionFinalRevenue({
          bandDocId: targetBand.id,
          bandUid: targetBand.uid || bandCode,
          bandCode,
          bookingId: hasRealBooking ? targetBand.bookingId : undefined,
          guestName: targetBand.guestName || 'Guest',
          entitlementId: entIdToRedeem,
          itemName: item.label,
          categoryKey: item.categoryKey,
          divisionCode: divCode,
          allocatedRevenueIDR: allocatedRevenue,
          source: item.source,
          posOrderId: item.posOrderId,
          posOrderRef: item.posOrderRef,
          agentId: effectiveAgentId,
          agentName: effectiveAgentName,
          commissionPct: item.commissionPct,
          allocatedCommissionIDR: effectiveCommIDR,
          staffEmail,
          // In D1 mode pos_orders was already atomically updated in d1PosAtomicCommitClient
          skipOrderProgressUpdate: isD1BackendEnabled(),
        }).catch((err) =>
          console.warn('[UnifiedCounterStation] recognizeItemRedemptionFinalRevenue failed:', err)
        ),
      ];

      if (item.source === 'pos_addon' && (item.posOrderId || item.posOrderRef) && !isD1BackendEnabled()) {
        redeemBgTasks.push(
          reconcilePosOrderFromBand({
            posOrderId: item.posOrderId,
            posOrderRef: item.posOrderRef,
            bandDocId: targetBand.id,
            fallbackRedeemedAt: nowIso,
            staffEmail,
          }).catch((err) => console.warn('[UnifiedCounterStation] pos_orders sync failed:', err))
        );
      }

      if (item.source !== 'pos_addon' && hasRealBooking) {
        const bookingUpdates: Record<string, any> = {
          redeemedBands: arrayUnion(bandBookingId),
          redeemedAt: nowIso,
          redeemedBy: staffEmail,
          updatedAt: serverTimestamp(),
        };
        if (item.kind === 'depart_boat') {
          bookingUpdates.fastboatDepartStatus = 'redeemed';
          bookingUpdates.fastboatDepartRedeemedAt = nowIso;
        } else if (item.kind === 'return_boat') {
          bookingUpdates.fastboatReturnStatus = 'redeemed';
          bookingUpdates.fastboatReturnRedeemedAt = nowIso;
        }
        redeemBgTasks.push(
          updateDoc(doc(db, 'bookings', targetBand.bookingId), bookingUpdates),
          recognizeBookingRevenueOnRedeem(targetBooking || targetBand.bookingId, {
            rfidUid: targetBand.uid,
            redeemedBy: staffEmail,
            redeemedAt: nowIso,
            redeemedItemName: item.label,
            bandDocId: targetBand.id,
            bandBookingId,
            bandSuffix: targetBand.bandSuffix,
            bandCode,
            slotIndex: targetBand.slotIndex,
            slotLabel: targetBand.slotLabel,
            guestType: targetBand.guestType,
          })
        );
      }

      if (item.source === 'pos_addon') {
        await Promise.allSettled(redeemBgTasks);
      } else {
        void Promise.allSettled(redeemBgTasks);
      }

      playNfcBeep('ok', true);
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(40);
      }

      if (opts?.autoClearAfter) {
        setBoardedSessionCount((c) => c + 1);
        setAttachedBandDocId('');
        setVerifiedByPhysicalScan(false);
        setScanInput('');
      }

      triggerScanFlash(
        {
          tone: 'success',
          headline: isBoatRole ? 'BOARDED' : 'OK · REDEEMED',
          guestName: targetBand.guestName || 'Guest',
          bandCode,
          detail: item.label,
          subDetail: `${stationTitle} · Ready for next guest`,
        },
        1600
      );

      setFeedback({
        type: 'success',
        title: `${isBoatRole ? 'Boarded' : 'Redeemed'}: ${item.label}`,
        detail: `${targetBand.guestName || 'Guest'} (${bandCode})${
          item.source === 'pos_addon' && allocatedRevenue > 0
            ? ` · Final Revenue ${formatIDR(allocatedRevenue)} posted`
            : ' · Completed'
        }`,
      });
    } catch (err: any) {
      playNfcBeep('err', true);
      triggerScanFlash(
        {
          tone: 'error',
          headline: 'REDEEM FAILED',
          guestName: targetBand.guestName || 'Guest',
          bandCode,
          detail: err?.message || 'Could not redeem item.',
        },
        2400
      );
      setFeedback({
        type: 'error',
        title: 'Redemption failed',
        detail: err?.message || 'Could not redeem item.',
      });
    } finally {
      setRedeemingItemId(null);
    }
  };

  const handleRedeemItem = async (item: UnifiedRedeemItem) => {
    if (!attachedBand || item.isRedeemed || redeemingItemId) return;
    if (enforcePhysicalScanOnly && !verifiedByPhysicalScan) {
      setFeedback({ type: 'error', title: 'Scan guest wristband physically first.' });
      return;
    }
    await executeRedeemForBand(attachedBand, attachedBooking, resolvedPackage.allItems, item);
  };

  const runBoatAutoBoarding = async (targetBand: StoredWristbandDoc) => {
    if (!isBoatRole || boatBoardingMode === 'manual') return;
    const targetBooking = targetBand.bookingId
      ? bookings.find((b) => b.id === targetBand.bookingId) || null
      : null;
    const { allItems } = resolveBandItems(targetBand, targetBooking);
    const bandCode = getBandCodeForDoc(targetBand);
    const legLabel = boatBoardingMode === 'depart' ? 'Depart Boat' : 'Return Boat';

    const matchesLeg = (item: UnifiedRedeemItem): boolean => {
      const lower = item.label.toLowerCase();
      if (boatBoardingMode === 'depart') {
        return (
          item.kind === 'depart_boat' ||
          (item.categoryKey === 'boat' &&
            (lower.includes('depart') ||
              lower.includes('bali - nusa penida') ||
              lower.includes('sanur')))
        );
      }
      return (
        item.kind === 'return_boat' ||
        (item.categoryKey === 'boat' &&
          (lower.includes('return') || lower.includes('nusa penida - bali')))
      );
    };

    const matchingItems = allItems.filter(matchesLeg);
    const firstPending = matchingItems.find((i) => !i.isRedeemed);

    if (firstPending) {
      await executeRedeemForBand(targetBand, targetBooking, allItems, firstPending, {
        autoClearAfter: true,
        checkpointLabel: legLabel,
      });
      return;
    }

    if (matchingItems.length > 0) {
      const prev = matchingItems[0];
      const prevTime = prev.redeemedAt
        ? new Date(prev.redeemedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        : '';
      playNfcBeep('err', true);
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate([120, 60, 120]);
      }
      setAttachedBandDocId('');
      setVerifiedByPhysicalScan(false);
      triggerScanFlash(
        {
          tone: 'error',
          headline: 'ALREADY BOARDED',
          guestName: targetBand.guestName || 'Guest',
          bandCode,
          detail: prev.label,
          subDetail: prevTime ? `Previously boarded at ${prevTime}` : 'Already boarded earlier',
        },
        2400
      );
      return;
    }

    playNfcBeep('err', true);
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate([120, 60, 120]);
    }
    triggerScanFlash(
      {
        tone: 'warning',
        headline: 'NO BOAT TICKET',
        guestName: targetBand.guestName || 'Guest',
        bandCode,
        detail: `No ${legLabel} ticket on this band`,
        subDetail: 'Direct guest to Main Counter desk',
      },
      2800
    );
  };

  // Wire live scan hook for Boat Auto-Boarding & F&B/Counter Express Tap-to-Pay
  scanActionHookRef.current = (matchedBand, fromPhysical) => {
    if (!fromPhysical) return;
    if (activeTab === 'redeem' && isBoatRole && boatBoardingMode !== 'manual') {
      void runBoatAutoBoarding(matchedBand);
      return;
    }
    if (
      activeTab === 'pos' &&
      canUsePos &&
      (expressTapToPay || isFnbRole) &&
      cartLines.length > 0 &&
      paymentTender === 'band_points' &&
      !submittingPos
    ) {
      void executePosSaleForBand(matchedBand, {
        autoClearAfter: true,
        forceInstantRedeem: isFnbRole ? true : instantRedeem,
      });
    }
  };

  // =========================================================================
  // WALK-IN BAND ISSUANCE HANDLER
  // =========================================================================
  const handleIssueWalkIn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!walkInUid.trim()) return;
    setWalkInSubmitting(true);
    try {
      const matchedAgent = agents.find((a) => a.id === walkInAgentId) || null;
      const pts = Math.max(0, parseInt(walkInPoints.replace(/[^0-9]/g, ''), 10) || 0);
      const res = await issueWalkInBandWithTopUp({
        physicalUid: walkInUid.trim(),
        guestName: walkInGuestName.trim() || 'Walk-In Guest',
        guestPhone: walkInPhone.trim(),
        initialPoints: pts,
        tender: walkInTender,
        agent: matchedAgent ? { id: matchedAgent.id, name: matchedAgent.name } : null,
        staffEmail: auth.currentUser?.email || userEmail || 'counter-staff',
      });
      playNfcBeep('ok', true);
      setAttachedBandDocId(res.bandDocId);
      setVerifiedByPhysicalScan(true);
      setShowWalkInModal(false);
      setWalkInUid('');
      setWalkInGuestName('');
      setWalkInPhone('');
      setWalkInAgentId('');
      setFeedback({
        type: 'success',
        title: `Walk-In Band Ready: ${res.bandCode}`,
        detail: `${res.pointsBalance.toLocaleString()} Pts loaded (${formatIDR(res.amountIdr)}). Attached and ready for POS.`,
      });
    } catch (err: any) {
      playNfcBeep('err', true);
      setFeedback({
        type: 'error',
        title: 'Could not issue walk-in band',
        detail: err?.message || 'Try again.',
      });
    } finally {
      setWalkInSubmitting(false);
    }
  };

  // =========================================================================
  // ROLE-SPECIFIC STATION METADATA, SIDEBAR & FLOATING STICKY FOOTER
  // =========================================================================
  const stationMeta = useMemo(() => {
    if (isBoatRole) {
      return {
        title: 'Boat Boarding',
        subtitle: 'Scan guest wristband to board Depart or Return fast boat.',
        emptyTitle: 'No Boat Tickets Pending',
        emptyHint: 'This guest has no remaining boat boarding tickets.',
        actionVerb: 'Board',
        icon: Ship,
      };
    }
    if (isWatersportRole) {
      return {
        title: 'Watersport Scanner',
        subtitle: 'Tap guest wristband to view and redeem Watersport activities only.',
        emptyTitle: 'No Watersport Items Ready',
        emptyHint: 'This wristband has no pending Watersport activities.',
        actionVerb: 'Redeem',
        icon: Waves,
      };
    }
    if (isTourRole) {
      return {
        title: 'Tour Scanner',
        subtitle: 'Tap guest wristband to view and redeem Tour items only.',
        emptyTitle: 'No Tour Items Ready',
        emptyHint: 'This wristband has no pending Tour items.',
        actionVerb: 'Redeem',
        icon: Compass,
      };
    }
    if (isFnbRole) {
      return {
        title: 'F&B Restaurant POS',
        subtitle: 'Sell F&B menu items or redeem included guest meals.',
        emptyTitle: 'No F&B Meal Tickets Pending',
        emptyHint: 'All included F&B meals redeemed. Switch to F&B POS to sell extra items.',
        actionVerb: 'Serve',
        icon: Utensils,
      };
    }
    return {
      title: 'Counter POS & Top-Up',
      subtitle: 'Sell extra add-ons, top up guest band wallet, or inspect items.',
      emptyTitle: 'All Items Redeemed',
      emptyHint: 'Switch to Add-On POS to sell extra activities or meals.',
      actionVerb: 'Redeem',
      icon: Store,
    };
  }, [isBoatRole, isWatersportRole, isTourRole, isFnbRole]);

  const homeTab: StationTab = isRedeemOnly ? 'redeem' : 'pos';
  const isOverlayMenuTab =
    activeTab === 'stats' || activeTab === 'transactions' || activeTab === 'report';
  const showLeftSidebar = !hideSidebar && !isRedeemOnly;
  const showRightOrderColumn = canUsePos && !isOverlayMenuTab && activeTab === 'pos';

  const sidebarItems = useMemo(() => {
    const list: Array<{
      id: StationTab;
      label: string;
      icon: React.ComponentType<{ className?: string }>;
      badge?: string | null;
    }> = [];
    if (canUsePos) {
      list.push({
        id: 'pos',
        label: isFnbRole ? 'F&B POS' : 'Add-On POS',
        icon: isFnbRole ? Utensils : Store,
        badge: posTotals.totalItems > 0 ? String(posTotals.totalItems) : null,
      });
    }
    if (canUseTopUp) {
      list.push({
        id: 'topup',
        label: 'Top Up',
        icon: Wallet,
        badge: null,
      });
    }
    list.push({
      id: 'redeem',
      label: isBoatRole ? 'Boarding' : isFnbRole ? 'F&B Redeem' : 'Redeem',
      icon: ScanLine,
      badge: unredeemedItems.length > 0 ? String(unredeemedItems.length) : null,
    });
    list.push({
      id: 'stats',
      label: 'Redeem Stats',
      icon: BarChart3,
      badge: null,
    });
    list.push({
      id: 'transactions',
      label: 'History',
      icon: ReceiptText,
      badge: null,
    });
    list.push({
      id: 'report',
      label: 'Report',
      icon: Receipt,
      badge: null,
    });
    return list;
  }, [canUsePos, canUseTopUp, isFnbRole, isBoatRole, posTotals.totalItems, unredeemedItems.length]);

  const dockTabs = useMemo(
    () =>
      sidebarItems.filter(
        (item) => item.id === 'pos' || item.id === 'topup' || item.id === 'redeem'
      ),
    [sidebarItems]
  );

  const filteredQuickBands = useMemo(() => {
    const q = scanInput.trim().toLowerCase();
    if (!q) return activeWristbands.slice(0, 8);
    return activeWristbands
      .filter((w) => {
        const code = getBandCodeForDoc(w).toLowerCase();
        return (
          code.includes(q) ||
          (w.uid || '').toLowerCase().includes(q) ||
          (w.guestName || '').toLowerCase().includes(q)
        );
      })
      .slice(0, 8);
  }, [activeWristbands, scanInput]);

  // Shell classes: true full-screen when expanded or standalone, sleek framed workspace inside Admin
  const rootShellClass = isFullScreenActive
    ? 'fixed inset-0 z-[70] bg-[#F8FAFC] flex flex-col h-screen w-screen overflow-hidden'
    : fullScreenShell
    ? 'flex flex-col flex-1 min-h-0 h-full w-full bg-[#F8FAFC] overflow-hidden'
    : 'flex flex-col bg-[#F8FAFC] border border-[#E2E8F0] rounded-2xl overflow-hidden h-[calc(100vh-120px)] min-h-[640px]';

  // Reusable Band Scanner Box (positioned above Order Box for POS/Counter, or top of simple role scanner)
  const renderBandScannerBox = (showWalletDetails = true) => (
    <div className="space-y-2.5">
      {attachedBand ? (
        <div className="rounded-xl bg-[#F0FDFA] border border-[#99F6E4] p-3 space-y-2">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-lg bg-[#0F766E] text-white flex items-center justify-center shrink-0">
                <Radio className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <div className="text-sm font-bold text-[#0F172A] truncate">
                  {attachedBand.guestName || 'Guest'}
                </div>
                <div className="flex items-center gap-1.5 text-[11px] font-mono font-bold text-[#0F766E] tabular-nums">
                  <span>{getBandCodeForDoc(attachedBand)}</span>
                  {resolvedAgent && (
                    <span className="inline-flex items-center gap-0.5 font-sans font-semibold text-slate-600 truncate">
                      · <Briefcase className="w-3 h-3 text-[#0F766E] shrink-0" />
                      <span className="truncate">{resolvedAgent.agentName}</span>
                    </span>
                  )}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={handleClearBand}
              className="px-2.5 py-1.5 rounded-lg bg-white border border-[#CBD5E1] hover:bg-slate-50 text-[11px] font-bold text-[#0F172A] cursor-pointer shrink-0"
            >
              Next Guest
            </button>
          </div>

          {showWalletDetails && (
            <div className="flex items-center justify-between pt-2 border-t border-[#CCFBF1] text-xs tabular-nums">
              <div>
                <span className="text-[#475569]">Wallet: </span>
                <strong className="text-[#0F766E] text-sm">
                  {formatIDR(bandPointsBalance * NFC_COIN_VALUE_IDR)}
                </strong>
                <span className="text-[11px] text-[#64748B] ml-1">
                  ({bandPointsBalance.toLocaleString()} Pts)
                </span>
              </div>
              <button
                type="button"
                onClick={() => setActiveTab('redeem')}
                className="text-[11px] font-bold text-[#0F766E] hover:underline cursor-pointer"
              >
                {unredeemedItems.length} item{unredeemedItems.length === 1 ? '' : 's'} ready
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-2">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleOneClickScan}
              className="flex-1 px-3 py-2 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
            >
              <ScanLine className="w-4 h-4" />
              <span>
                {scanner.status === 'tap_to_arm'
                  ? 'Enable NFC'
                  : scanner.status === 'scanning'
                  ? 'NFC Live'
                  : 'Scan Band'}
              </span>
            </button>

            <button
              type="button"
              onClick={handleOpenQrCamera}
              title="Scan QR Pass"
              className="px-2.5 py-2 rounded-xl border border-[#CBD5E1] bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1 transition-colors cursor-pointer shrink-0"
            >
              <Camera className="w-4 h-4 text-slate-500" />
              <span>QR</span>
            </button>

            {canUseTopUp && (
              <button
                type="button"
                onClick={() => setShowWalkInModal(true)}
                className="px-2.5 py-2 rounded-xl border border-[#99F6E4] bg-[#F0FDFA] hover:bg-[#CCFBF1] text-xs font-bold text-[#0F766E] inline-flex items-center gap-1 transition-colors cursor-pointer shrink-0"
              >
                <UserPlus className="w-3.5 h-3.5" />
                <span>Walk-In</span>
              </button>
            )}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleAttachByScanPayload(scanInput, true);
            }}
            className="flex items-center gap-1.5"
          >
            <input
              ref={scanInputRef}
              type="text"
              value={scanInput}
              onChange={(e) => {
                setScanInput(e.target.value);
                if (allowManualPick && e.target.value.trim().length > 0) {
                  setShowQuickPick(true);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Tab' && scanInput.trim().length >= 3) {
                  e.preventDefault();
                  handleAttachByScanPayload(scanInput, true);
                }
              }}
              placeholder="Tap reader or enter #Code / guest..."
              className="w-full px-3 py-2 text-xs bg-white border border-[#CBD5E1] rounded-xl focus:outline-none focus:border-[#0F766E]"
            />
            {scanInput.trim() && (
              <button
                type="submit"
                className="px-3 py-2 rounded-xl bg-[#0F172A] hover:bg-slate-800 text-white text-xs font-bold cursor-pointer shrink-0"
              >
                Go
              </button>
            )}
          </form>

          {scanHint && <p className="text-[11px] text-[#0F766E] font-medium">{scanHint}</p>}

          {allowManualPick && showQuickPick && filteredQuickBands.length > 0 && (
            <div className="max-h-36 overflow-y-auto pt-1.5 border-t border-slate-200/70 space-y-1">
              {filteredQuickBands.map((w) => (
                <button
                  key={w.id}
                  type="button"
                  onClick={() => {
                    playNfcBeep('ok', true);
                    setAttachedBandDocId(w.id);
                    setVerifiedByPhysicalScan(true);
                    setShowQuickPick(false);
                    setScanInput('');
                  }}
                  className="w-full text-left px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:border-[#0F766E] hover:bg-[#F0FDFA] text-xs text-slate-800 transition-colors cursor-pointer flex items-center justify-between gap-2 tabular-nums"
                >
                  <span className="truncate">
                    <span className="font-mono font-bold text-[#0F766E]">
                      {getBandCodeForDoc(w)}
                    </span>{' '}
                    · {w.guestName || 'Guest'}
                  </span>
                  <span className="text-[11px] font-bold text-slate-500 shrink-0">
                    {formatIDR(getBandCoinBalance(w) * NFC_COIN_VALUE_IDR)}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );

  // =========================================================================
  // ROLE-FOCUSED WORKSPACE SHELL
  // =========================================================================
  return (
    <div className={rootShellClass}>
      {/* Compact Internal Top Bar (only shown when expanded into overlay fullscreen or embedded inside Admin) */}
      {(!fullScreenShell || isFullScreenActive) && (
        <div className="h-12 px-3 sm:px-4 bg-[#0F766E] text-white flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => setMobileSidebarOpen(true)}
              aria-label="Open menu"
              className="md:hidden p-1.5 rounded-lg bg-white/10 hover:bg-white/20 cursor-pointer"
            >
              <Menu className="w-4 h-4" />
            </button>
            <span className="text-sm font-bold tracking-tight truncate">
              Caspla POS &amp; Counter
            </span>
            <span className="hidden sm:inline text-xs text-teal-100/90 truncate">
              · {activeCounterLabel}
            </span>
          </div>

          <button
            type="button"
            onClick={handleToggleFullScreen}
            title={isFullScreenActive ? 'Exit Full Screen' : 'Full Screen'}
            aria-label={isFullScreenActive ? 'Exit Full Screen' : 'Enter Full Screen'}
            className="p-2 rounded-lg bg-white/10 hover:bg-white/20 text-white transition-colors cursor-pointer inline-flex items-center gap-1.5 text-xs font-semibold"
          >
            {isFullScreenActive ? (
              <Minimize2 className="w-4 h-4" />
            ) : (
              <Maximize2 className="w-4 h-4" />
            )}
            <span className="hidden sm:inline">
              {isFullScreenActive ? 'Exit' : 'Full Screen'}
            </span>
          </button>
        </div>
      )}

      {/* ROLE WORKSPACE MAIN BODY */}
      <div className="flex-1 flex flex-col lg:flex-row min-h-0 overflow-hidden">
        {/* =============================================================== */}
        {/* OPTIONAL COLLAPSIBLE SIDEBAR (Only shown in Admin embedded mode)*/}
        {/* =============================================================== */}
        {showLeftSidebar && (
          <aside
            className={`hidden md:flex flex-col shrink-0 bg-white border-r border-[#E2E8F0] transition-all duration-200 select-none ${
              sidebarCollapsed ? 'w-[68px]' : 'w-[204px]'
            }`}
          >
          <div
            className={`h-12 px-3 border-b border-[#F1F5F9] flex items-center ${
              sidebarCollapsed ? 'justify-center' : 'justify-between'
            }`}
          >
            {!sidebarCollapsed && (
              <span className="text-[11px] font-bold uppercase tracking-wider text-[#64748B]">
                Station Menu
              </span>
            )}
            <button
              type="button"
              onClick={() => setSidebarCollapsed((c) => !c)}
              title={sidebarCollapsed ? 'Expand Sidebar' : 'Collapse Sidebar'}
              aria-label={sidebarCollapsed ? 'Expand Sidebar' : 'Collapse Sidebar'}
              className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#F1F5F9] transition-colors cursor-pointer"
            >
              {sidebarCollapsed ? (
                <PanelLeftOpen className="w-4 h-4" />
              ) : (
                <PanelLeftClose className="w-4 h-4" />
              )}
            </button>
          </div>

          <nav aria-label="POS Sidebar Navigation" className="flex-1 p-2 space-y-1 overflow-y-auto">
            {sidebarItems.map((item) => {
              const Icon = item.icon;
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  title={sidebarCollapsed ? item.label : undefined}
                  onClick={() => setActiveTab(item.id)}
                  className={`w-full relative flex items-center rounded-xl transition-colors cursor-pointer ${
                    sidebarCollapsed
                      ? 'justify-center p-2.5'
                      : 'justify-between gap-2.5 px-3 py-2.5'
                  } ${
                    isActive
                      ? 'bg-[#0F766E] text-white shadow-2xs'
                      : 'text-[#475569] hover:text-[#0F172A] hover:bg-[#F1F5F9]'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Icon className="w-[18px] h-[18px] shrink-0" />
                    {!sidebarCollapsed && (
                      <span className="text-xs font-bold truncate">{item.label}</span>
                    )}
                  </div>
                  {item.badge && (
                    <span
                      className={`${
                        sidebarCollapsed
                          ? 'absolute -top-0.5 -right-0.5 min-w-[16px] h-[16px] px-1 text-[10px]'
                          : 'px-1.5 py-0.5 text-[10px]'
                      } rounded-full font-bold tabular-nums flex items-center justify-center ${
                        isActive
                          ? 'bg-white/25 text-white'
                          : 'bg-[#F0FDFA] text-[#0F766E] border border-[#99F6E4]'
                      }`}
                    >
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          {/* Bottom Fullscreen Toggle in Sidebar Rail */}
          <div className="p-2 border-t border-[#F1F5F9]">
            <button
              type="button"
              onClick={handleToggleFullScreen}
              title={isFullScreenActive ? 'Exit Full Screen' : 'Full Screen'}
              className={`w-full flex items-center rounded-xl text-[#475569] hover:text-[#0F172A] hover:bg-[#F1F5F9] transition-colors cursor-pointer ${
                sidebarCollapsed ? 'justify-center p-2.5' : 'gap-2.5 px-3 py-2'
              }`}
            >
              {isFullScreenActive ? (
                <Minimize2 className="w-4 h-4 shrink-0 text-[#0F766E]" />
              ) : (
                <Maximize2 className="w-4 h-4 shrink-0 text-[#0F766E]" />
              )}
              {!sidebarCollapsed && (
                <span className="text-xs font-semibold truncate">
                  {isFullScreenActive ? 'Exit Full Screen' : 'Full Screen'}
                </span>
              )}
            </button>
          </div>
          </aside>
        )}

        {/* Mobile Drawer Sidebar (< md, only when sidebar is enabled) */}
        {showLeftSidebar && mobileSidebarOpen && (
          <div
            className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-xs md:hidden flex"
            onClick={() => setMobileSidebarOpen(false)}
          >
            <div
              className="w-64 max-w-[80vw] bg-white h-full flex flex-col shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="h-14 px-4 border-b border-[#E2E8F0] flex items-center justify-between">
                <span className="text-sm font-bold text-[#0F172A]">Station Menu</span>
                <button
                  type="button"
                  onClick={() => setMobileSidebarOpen(false)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
                {sidebarItems.map((item) => {
                  const Icon = item.icon;
                  const isActive = activeTab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setActiveTab(item.id)}
                      className={`w-full flex items-center justify-between px-3.5 py-3 rounded-xl text-sm font-bold cursor-pointer transition-colors ${
                        isActive
                          ? 'bg-[#0F766E] text-white'
                          : 'text-[#475569] hover:bg-[#F1F5F9]'
                      }`}
                    >
                      <span className="inline-flex items-center gap-2.5">
                        <Icon className="w-4 h-4" />
                        {item.label}
                      </span>
                      {item.badge && (
                        <span
                          className={`px-2 py-0.5 rounded-full text-[11px] font-bold tabular-nums ${
                            isActive ? 'bg-white/20 text-white' : 'bg-[#F0FDFA] text-[#0F766E]'
                          }`}
                        >
                          {item.badge}
                        </span>
                      )}
                    </button>
                  );
                })}
              </nav>
            </div>
          </div>
        )}

        {/* =============================================================== */}
        {/* MAIN WORKSPACE                                                  */}
        {/* =============================================================== */}
        <div className="flex-1 min-w-0 flex flex-col min-h-0 overflow-hidden bg-[#F8FAFC]">
          {/* Mobile Compact Section Bar (only when embedded sidebar mode is enabled) */}
          {showLeftSidebar && (
            <div className="md:hidden px-3 pt-2.5 pb-1 flex items-center justify-between gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setMobileSidebarOpen(true)}
                className="px-3 py-1.5 rounded-xl bg-white border border-[#E2E8F0] text-xs font-bold text-[#0F172A] inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Menu className="w-3.5 h-3.5 text-[#0F766E]" />
                <span>
                  {sidebarItems.find((i) => i.id === activeTab)?.label || 'Menu'}
                </span>
              </button>

              <button
                type="button"
                onClick={handleToggleFullScreen}
                aria-label="Toggle Full Screen"
                className="p-2 rounded-xl bg-white border border-[#E2E8F0] text-[#475569] cursor-pointer"
              >
                {isFullScreenActive ? (
                  <Minimize2 className="w-4 h-4" />
                ) : (
                  <Maximize2 className="w-4 h-4" />
                )}
              </button>
            </div>
          )}

          {/* Feedback Banner */}
          {feedback && (
            <div className="px-4 pt-3 shrink-0">
              <div
                className={`rounded-2xl border px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 ${
                  feedback.type === 'success'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : 'bg-red-50 border-red-200 text-red-900'
                }`}
              >
                <div className="flex items-start gap-2.5">
                  <CheckCircle2
                    className={`w-5 h-5 shrink-0 mt-0.5 ${
                      feedback.type === 'success' ? 'text-emerald-600' : 'text-red-600'
                    }`}
                  />
                  <div>
                    <p className="text-sm font-bold">{feedback.title}</p>
                    {feedback.detail && (
                      <p className="text-xs opacity-90 mt-0.5">{feedback.detail}</p>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {feedback.ctaLabel && feedback.ctaTab && (
                    <button
                      type="button"
                      onClick={() => {
                        if (feedback.ctaTab === 'topup' && pointShortfall > 0) {
                          setTopUpPointsInput(String(pointShortfall));
                        }
                        setFeedback(null);
                        setActiveTab(feedback.ctaTab!);
                      }}
                      className="px-3 py-1.5 rounded-lg bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <span>{feedback.ctaLabel}</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setFeedback(null)}
                    className="text-xs font-semibold opacity-70 hover:opacity-100 cursor-pointer px-1.5"
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Center Scrollable Content */}
          <div
            className={`flex-1 overflow-y-auto p-3.5 sm:p-4 lg:p-5 ${
              activeTab === 'pos' && canUsePos ? 'pb-40 lg:pb-6' : 'pb-28 lg:pb-6'
            }`}
          >
            {/* VIEW A: POS CATALOG */}
            {activeTab === 'pos' && canUsePos && (
              <div className="space-y-3.5">
                {/* Sticky Search & Category Filter Bar */}
                <div className="sticky top-0 z-10 bg-white/95 backdrop-blur-xs border border-[#E2E8F0] rounded-2xl p-2.5 flex flex-col xl:flex-row xl:items-center gap-2 shadow-2xs">
                  <div className="relative flex-1">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={searchTerm}
                      onChange={(e) => setSearchTerm(e.target.value)}
                      placeholder="Search products or SKU..."
                      className="w-full pl-9 pr-3 py-2 text-sm border border-[#E2E8F0] rounded-xl bg-[#F8FAFC] focus:bg-white focus:outline-none focus:border-[#0F766E]"
                    />
                  </div>

                  {!lockedRoleModule && (
                    <div className="flex items-center gap-1 overflow-x-auto pb-0.5 xl:pb-0">
                      <button
                        type="button"
                        onClick={() => setSelectedCategory('all')}
                        className={`px-3 py-1.5 rounded-xl text-xs font-semibold shrink-0 transition-colors cursor-pointer ${
                          selectedCategory === 'all'
                            ? 'bg-[#0F766E] text-white'
                            : 'bg-[#F1F5F9] text-[#475569] hover:bg-slate-200'
                        }`}
                      >
                        All
                      </button>
                      {COUNTER_CATEGORY_MODULES.map((mod) => (
                        <button
                          key={mod.key}
                          type="button"
                          onClick={() => setSelectedCategory(mod.key)}
                          className={`px-3 py-1.5 rounded-xl text-xs font-semibold shrink-0 transition-colors cursor-pointer ${
                            selectedCategory === mod.key
                              ? 'bg-[#0F766E] text-white'
                              : 'bg-[#F1F5F9] text-[#475569] hover:bg-slate-200'
                          }`}
                        >
                          {mod.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {loadingProducts ? (
                  <div className="bg-white border border-[#E2E8F0] rounded-2xl p-10 text-center text-sm text-slate-500">
                    Loading products...
                  </div>
                ) : visibleProducts.length === 0 ? (
                  <div className="bg-white border border-[#E2E8F0] rounded-2xl p-10 text-center text-sm text-slate-500">
                    No products found in this category.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                    {visibleProducts.map((prod) => {
                      const qty = cart[prod.id] || 0;
                      const iconKey = resolveItemIconKey(prod.iconKey, prod.name, prod.categoryKey);
                      const publishedPrice = Number(prod.publishedPrice || 0);
                      const pts = Number(prod.pointPrice || idrToNfcCoins(publishedPrice));
                      const modMeta = CATEGORY_MODULE_BY_KEY[prod.categoryKey];
                      const cannotAffordMore =
                        Boolean(attachedBand) && isBandPoints && remainingBandPoints < pts;

                      return (
                        <div
                          key={prod.id}
                          onClick={() => {
                            if (qty === 0) adjustQty(prod.id, 1);
                          }}
                          className={`group bg-white rounded-2xl border p-3.5 flex flex-col justify-between gap-3 transition-all min-w-0 ${
                            qty > 0
                              ? 'border-[#0F766E] ring-1 ring-[#0F766E]/20 shadow-xs'
                              : cannotAffordMore
                              ? 'border-[#E2E8F0] opacity-70 cursor-not-allowed'
                              : 'border-[#E2E8F0] hover:border-[#0F766E]/50 hover:shadow-xs cursor-pointer'
                          }`}
                        >
                          <div className="flex items-start gap-3 min-w-0">
                            <div
                              className={`w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 ${CATEGORY_ICON_BG[prod.categoryKey]}`}
                            >
                              <ItemDomainIcon
                                iconKey={iconKey}
                                reiconName={prod.reiconName}
                                customIconSvg={prod.customIconSvg}
                                className="w-5 h-5"
                              />
                            </div>
                            <div className="min-w-0 flex-1">
                              <span className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider truncate block font-mono">
                                {modMeta.label} · {prod.sku}
                              </span>
                              <h3 className="text-sm font-bold text-[#0F172A] leading-snug mt-0.5 line-clamp-2">
                                {prod.name}
                              </h3>
                            </div>
                          </div>

                          <div className="pt-2.5 border-t border-[#F1F5F9] flex items-end justify-between gap-2 min-w-0">
                            <div className="tabular-nums min-w-0">
                              <div className="text-[15px] font-bold text-[#0F766E] leading-tight truncate">
                                {formatIDR(publishedPrice)}
                              </div>
                              <div className="text-[11px] text-[#64748B] mt-0.5 truncate">
                                {pts.toLocaleString()} Pts · /{prod.unitLabel || 'pax'}
                              </div>
                            </div>

                            {qty === 0 ? (
                              <button
                                type="button"
                                disabled={cannotAffordMore}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  adjustQty(prod.id, 1);
                                }}
                                className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-bold transition-colors shrink-0 ${
                                  cannotAffordMore
                                    ? 'bg-red-50 text-red-600 border border-red-200 cursor-not-allowed'
                                    : 'bg-[#0F766E] hover:bg-[#115E59] text-white cursor-pointer'
                                }`}
                              >
                                {cannotAffordMore ? (
                                  <span>Low Bal</span>
                                ) : (
                                  <>
                                    <Plus className="w-3.5 h-3.5" />
                                    <span>Add</span>
                                  </>
                                )}
                              </button>
                            ) : (
                              <div
                                onClick={(e) => e.stopPropagation()}
                                className="inline-flex items-center gap-1 bg-[#F1F5F9] rounded-xl p-1 shrink-0"
                              >
                                <button
                                  type="button"
                                  onClick={() => adjustQty(prod.id, -1)}
                                  className="w-7 h-7 rounded-lg bg-white border border-[#E2E8F0] flex items-center justify-center text-slate-700 hover:bg-slate-50 cursor-pointer"
                                  aria-label="Decrease quantity"
                                >
                                  <Minus className="w-3.5 h-3.5" />
                                </button>
                                <span className="w-6 text-center text-xs font-bold text-[#0F172A] tabular-nums">
                                  {qty}
                                </span>
                                <button
                                  type="button"
                                  disabled={cannotAffordMore}
                                  onClick={() => adjustQty(prod.id, 1)}
                                  className="w-7 h-7 rounded-lg bg-[#0F766E] text-white flex items-center justify-center hover:bg-[#115E59] cursor-pointer disabled:bg-slate-300 disabled:cursor-not-allowed"
                                  aria-label="Increase quantity"
                                >
                                  <Plus className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* VIEW B: COUNTER TOP UP */}
            {activeTab === 'topup' && canUseTopUp && (
              <form
                onSubmit={handleConfirmTopUp}
                className="max-w-2xl mx-auto bg-white border border-[#E2E8F0] rounded-2xl p-5 sm:p-6 space-y-5 shadow-2xs"
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h2 className="text-lg font-bold text-[#0F172A]">Top Up Band Wallet</h2>
                    <p className="text-xs text-[#64748B] mt-0.5">
                      Rp 1.000 = 1 Pt · Instant cloud wallet deposit (no chip rewrite).
                    </p>
                  </div>
                  {attachedBand && (
                    <div className="text-right tabular-nums shrink-0">
                      <div className="text-[11px] text-[#64748B]">After Top-Up</div>
                      <div className="text-base font-bold text-[#0F766E]">
                        {formatIDR((bandPointsBalance + parsedTopUpPoints) * NFC_COIN_VALUE_IDR)}
                      </div>
                      <div className="text-[10px] text-[#64748B]">
                        {(bandPointsBalance + parsedTopUpPoints).toLocaleString()} Pts
                      </div>
                    </div>
                  )}
                </div>

                {/* Inline Band Scanner (no overlapping POS cart on mobile or desktop) */}
                <div className="p-3 rounded-xl bg-[#FAFBF9] border border-[#E2E8F0]">
                  {renderBandScannerBox(true)}
                </div>

                {/* Preset Amounts (IDR-first) */}
                <div className="grid grid-cols-3 sm:grid-cols-5 gap-2">
                  {PRESET_POINTS.map((preset) => {
                    const active = parsedTopUpPoints === preset;
                    return (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setTopUpPointsInput(String(preset))}
                        className={`py-2.5 px-2 rounded-xl border text-center transition-colors cursor-pointer tabular-nums ${
                          active
                            ? 'bg-[#0F766E] border-[#0F766E] text-white'
                            : 'bg-white border-slate-200 text-slate-800 hover:bg-slate-50'
                        }`}
                      >
                        <div className="text-xs sm:text-sm font-bold">
                          {formatIDR(preset * NFC_COIN_VALUE_IDR)}
                        </div>
                        <div
                          className={`text-[11px] mt-0.5 ${
                            active ? 'text-teal-100' : 'text-slate-500'
                          }`}
                        >
                          +{preset.toLocaleString()} Pts
                        </div>
                      </button>
                    );
                  })}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">
                      Custom Points
                    </label>
                    <input
                      type="number"
                      min={1}
                      step={1}
                      value={topUpPointsInput}
                      onChange={(e) => setTopUpPointsInput(e.target.value)}
                      className="w-full px-3.5 py-2.5 text-sm font-semibold tabular-nums border border-slate-200 rounded-xl bg-slate-50 focus:bg-white focus:outline-none focus:border-[#0F766E]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">
                      Collect Amount (IDR)
                    </label>
                    <div className="w-full px-3.5 py-2.5 text-sm font-bold tabular-nums border border-slate-200 rounded-xl bg-slate-50 text-[#0F766E]">
                      {formatIDR(topUpAmountIdr)}
                    </div>
                  </div>
                </div>

                {/* Payment Method */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {(
                    [
                      { id: 'Cash (IDR)', label: 'Cash', icon: Banknote },
                      { id: 'QRIS', label: 'QRIS', icon: QrCode },
                      { id: 'Card / EDC', label: 'Card / EDC', icon: CreditCard },
                      { id: 'Bank Transfer', label: 'Transfer', icon: Building2 },
                    ] as Array<{
                      id: TopUpPaymentMethod;
                      label: string;
                      icon: React.ComponentType<{ className?: string }>;
                    }>
                  ).map((opt) => {
                    const Icon = opt.icon;
                    const active = topUpPaymentMethod === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setTopUpPaymentMethod(opt.id)}
                        className={`flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-xl border text-xs font-semibold transition-colors cursor-pointer ${
                          active
                            ? 'bg-[#0F766E] border-[#0F766E] text-white'
                            : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        <Icon className="w-4 h-4 shrink-0" />
                        <span>{opt.label}</span>
                      </button>
                    );
                  })}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {topUpPaymentMethod === 'Cash (IDR)' && (
                    <div>
                      <label className="block text-xs font-medium text-slate-600 mb-1">
                        Cash Received (Optional)
                      </label>
                      <input
                        type="number"
                        min={0}
                        step={1000}
                        value={cashReceivedInput}
                        onChange={(e) => setCashReceivedInput(e.target.value)}
                        placeholder="e.g. 500000"
                        className="w-full px-3.5 py-2 text-sm tabular-nums border border-slate-200 rounded-xl bg-slate-50 focus:bg-white focus:outline-none focus:border-[#0F766E]"
                      />
                      {parsedCashReceived > 0 && (
                        <p className="text-xs mt-1 tabular-nums text-slate-600">
                          Change:{' '}
                          <strong className="text-[#0F766E]">{formatIDR(changeDueIdr)}</strong>
                        </p>
                      )}
                    </div>
                  )}
                  <div className={topUpPaymentMethod === 'Cash (IDR)' ? '' : 'sm:col-span-2'}>
                    <label className="block text-xs font-medium text-slate-600 mb-1">
                      Note (Optional)
                    </label>
                    <input
                      type="text"
                      value={topUpNote}
                      onChange={(e) => setTopUpNote(e.target.value)}
                      placeholder="Receipt / desk ref..."
                      className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-xl bg-slate-50 focus:bg-white focus:outline-none focus:border-[#0F766E]"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={submittingTopUp || !attachedBand || parsedTopUpPoints <= 0}
                  className="w-full py-3.5 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-sm font-bold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
                >
                  {submittingTopUp ? (
                    <>
                      <RefreshCw className="w-4 h-4 animate-spin" />
                      <span>Adding Points...</span>
                    </>
                  ) : !attachedBand ? (
                    <>
                      <ScanLine className="w-4 h-4" />
                      <span>Scan Band Above to Top Up</span>
                    </>
                  ) : (
                    <>
                      <Coins className="w-4 h-4" />
                      <span>
                        Confirm Top Up +{parsedTopUpPoints.toLocaleString()} Pts (
                        {formatIDR(topUpAmountIdr)})
                      </span>
                    </>
                  )}
                </button>
              </form>
            )}

            {/* VIEW C: SIMPLE ROLE-FOCUSED SCANNER & REDEEM (Boat / Watersport / Tour / F&B / Counter) */}
            {activeTab === 'redeem' && (
              <div className="max-w-2xl mx-auto space-y-4">
                {/* Show attached guest bar with Next Guest button only after a band is scanned */}
                {!showRightOrderColumn && attachedBand && renderBandScannerBox(false)}

                {/* BOAT ROLE ONLY: Clean 3-button Depart / Return / Both Boarding Leg Selector */}
                {isBoatRole && (
                  <div className="bg-white border border-[#E2E8F0] rounded-2xl p-3 space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-bold text-[#0F172A] inline-flex items-center gap-1.5">
                        <Ship className="w-3.5 h-3.5 text-[#0F766E]" />
                        <span>Boarding Mode</span>
                      </span>
                      <span className="text-[11px] text-[#64748B]">
                        {BOAT_BOARDING_OPTIONS.find((o) => o.id === boatBoardingMode)?.subtitle}
                      </span>
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      {BOAT_BOARDING_OPTIONS.map((opt) => {
                        const active = boatBoardingMode === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => handleSelectBoatBoardingMode(opt.id)}
                            className={`px-3 py-2.5 rounded-xl border text-xs font-bold transition-colors cursor-pointer ${
                              active
                                ? 'bg-[#0F766E] border-[#0F766E] text-white'
                                : 'bg-[#F8FAFC] border-[#E2E8F0] text-[#475569] hover:border-[#0F766E]/40 hover:text-[#0F172A]'
                            }`}
                          >
                            {opt.shortLabel}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* SCANNER BUTTON FIRST (moved up above redeem counters) */}
                {!attachedBand ? (
                  <div className="bg-white border border-[#E2E8F0] rounded-3xl p-6 sm:p-8 text-center space-y-4">
                    <button
                      type="button"
                      onClick={handleOneClickScan}
                      className="w-36 h-36 rounded-full bg-[#0F766E] hover:bg-[#115E59] text-white mx-auto flex flex-col items-center justify-center gap-2 shadow-lg shadow-teal-900/15 transition-all cursor-pointer active:scale-95"
                    >
                      <ScanLine className="w-9 h-9" />
                      <span className="text-sm font-bold">
                        {scanner.status === 'tap_to_arm'
                          ? 'Enable NFC'
                          : isBoatRole && boatBoardingMode !== 'manual'
                          ? 'Tap to Board'
                          : 'Tap to Scan'}
                      </span>
                    </button>
                    <div className="space-y-1">
                      <h2 className="text-lg font-bold text-[#0F172A]">
                        {isBoatRole
                          ? boatBoardingMode === 'depart'
                            ? 'Ready · Depart Boarding'
                            : boatBoardingMode === 'return'
                            ? 'Ready · Return Boarding'
                            : 'Ready · Boat Boarding'
                          : `Ready · ${stationMeta.title}`}
                      </h2>
                      <p className="text-xs text-[#64748B] max-w-md mx-auto">
                        {isBoatRole && boatBoardingMode !== 'manual'
                          ? 'Hold guest wristband to your reader — automatically boards this leg with a full-screen GREEN / RED flash.'
                          : stationMeta.subtitle}
                      </p>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-4">
                    <div className="bg-white border border-[#E2E8F0] rounded-2xl overflow-hidden">
                      <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <h2 className="text-sm font-bold text-[#0F172A]">
                            {isBoatRole
                              ? `Boat Boarding (${unredeemedItems.length})`
                              : isWatersportRole
                              ? `Watersport Items (${unredeemedItems.length})`
                              : isTourRole
                              ? `Tour Items (${unredeemedItems.length})`
                              : isFnbRole
                              ? `F&B Meal Tickets (${unredeemedItems.length})`
                              : `Ready to Redeem (${unredeemedItems.length})`}
                          </h2>
                          {resolvedPackage.packageTitle && (
                            <p className="text-xs text-slate-500 mt-0.5 truncate">
                              {resolvedPackage.packageTitle}
                            </p>
                          )}
                        </div>
                        {canUsePos && (
                          <button
                            type="button"
                            onClick={() => setActiveTab('pos')}
                            className="text-xs font-bold text-[#0F766E] hover:underline cursor-pointer shrink-0"
                          >
                            + {isFnbRole ? 'F&B POS' : 'Buy Add-On'}
                          </button>
                        )}
                      </div>

                      {unredeemedItems.length === 0 ? (
                        <div className="p-8 text-center space-y-2">
                          <CheckCircle2 className="w-8 h-8 text-emerald-600 mx-auto" />
                          <p className="text-sm font-bold text-slate-900">
                            {stationMeta.emptyTitle}
                          </p>
                          <p className="text-xs text-slate-500">{stationMeta.emptyHint}</p>
                          <button
                            type="button"
                            onClick={handleClearBand}
                            className="mt-2 px-4 py-2 rounded-xl bg-[#F1F5F9] hover:bg-slate-200 text-[#0F172A] text-xs font-bold cursor-pointer"
                          >
                            Scan Next Guest
                          </button>
                        </div>
                      ) : (
                        <div className="divide-y divide-slate-100">
                          {unredeemedItems.map((item) => {
                            const isBusy = redeemingItemId === item.id;
                            return (
                              <div
                                key={item.id}
                                className="px-5 py-3.5 flex items-center justify-between gap-3"
                              >
                                <div className="flex items-center gap-3 min-w-0">
                                  <div
                                    className={`w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 ${CATEGORY_ICON_BG[item.categoryKey]}`}
                                  >
                                    <ItemDomainIcon
                                      iconKey={item.iconKey}
                                      reiconName={item.reiconName}
                                      customIconSvg={item.customIconSvg}
                                      className="w-5 h-5"
                                    />
                                  </div>
                                  <div className="min-w-0">
                                    <div className="text-sm font-bold text-slate-900 truncate">
                                      {item.label}
                                    </div>
                                    <div className="text-xs text-slate-500">
                                      {item.source === 'pos_addon' ? 'Add-On' : 'Package'} ·{' '}
                                      {CATEGORY_MODULE_BY_KEY[item.categoryKey]?.label ||
                                        item.category}
                                    </div>
                                  </div>
                                </div>

                                <button
                                  type="button"
                                  disabled={Boolean(redeemingItemId)}
                                  onClick={() => handleRedeemItem(item)}
                                  className="px-4 py-2.5 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 shrink-0"
                                >
                                  {isBusy ? (
                                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                                  ) : (
                                    <Check className="w-3.5 h-3.5" />
                                  )}
                                  <span>{isBusy ? 'Saving...' : stationMeta.actionVerb}</span>
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    {redeemedItems.length > 0 && (
                      <div className="bg-white border border-[#E2E8F0] rounded-2xl overflow-hidden">
                        <div className="px-5 py-3 border-b border-slate-100 text-xs font-bold text-slate-500 uppercase tracking-wide">
                          {isBoatRole ? 'Boarded' : 'Redeemed'} ({redeemedItems.length})
                        </div>
                        <div className="divide-y divide-slate-100">
                          {redeemedItems.map((item) => (
                            <div
                              key={item.id}
                              className="px-5 py-3 flex items-center justify-between gap-3 text-slate-500"
                            >
                              <div className="min-w-0">
                                <div className="text-sm font-medium text-slate-600 line-through truncate">
                                  {item.label}
                                </div>
                                {item.redeemedAt && (
                                  <div className="text-[11px] text-slate-400 tabular-nums">
                                    {new Date(item.redeemedAt).toLocaleTimeString([], {
                                      hour: '2-digit',
                                      minute: '2-digit',
                                    })}
                                  </div>
                                )}
                              </div>
                              <span className="text-xs font-semibold text-emerald-700 inline-flex items-center gap-1 shrink-0">
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                Done
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* REDEEM NUMBERS BELOW SCANNER — SPLIT INTO 2 BOLD CARDS + FULL REPORT BUTTON */}
                <div className="space-y-3 tabular-nums">
                  <div className="grid grid-cols-2 gap-3">
                    {/* Card 1: To Redeem Today */}
                    <div className="bg-white border border-[#E2E8F0] rounded-2xl p-4 sm:p-5 flex flex-col justify-between shadow-2xs min-w-0">
                      <div className="text-4xl sm:text-5xl font-extrabold tracking-tight text-[#0F172A] leading-none">
                        {todayRedeemTracker.totalToRedeem.toLocaleString()}
                      </div>
                      <div className="mt-2.5 space-y-0.5">
                        <div className="text-xs sm:text-sm font-bold text-[#475569]">
                          to redeem today
                        </div>
                        <div className="text-[11px] font-medium text-[#64748B] truncate">
                          {todayRedeemTracker.totalRemaining > 0
                            ? `${todayRedeemTracker.totalRemaining.toLocaleString()} left`
                            : todayRedeemTracker.pendingOtherDatesCount > 0
                            ? `${todayRedeemTracker.pendingOtherDatesCount.toLocaleString()} on other dates`
                            : todayRedeemTracker.todayYmd}
                        </div>
                      </div>
                    </div>

                    {/* Card 2: Redeemed */}
                    <div className="bg-[#F0FDFA] border border-[#99F6E4] rounded-2xl p-4 sm:p-5 flex flex-col justify-between shadow-2xs min-w-0">
                      <div className="text-4xl sm:text-5xl font-extrabold tracking-tight text-[#0F766E] leading-none">
                        {todayRedeemTracker.totalRedeemed.toLocaleString()}
                      </div>
                      <div className="mt-2.5 space-y-1.5">
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-xs sm:text-sm font-bold text-[#0F766E]">
                            redeemed
                          </span>
                          <span className="text-[11px] font-bold text-[#0F766E]/80 shrink-0">
                            {todayRedeemTracker.totalToRedeem > 0
                              ? `${Math.min(
                                  100,
                                  Math.round(
                                    (todayRedeemTracker.totalRedeemed /
                                      todayRedeemTracker.totalToRedeem) *
                                      100
                                  )
                                )}%`
                              : '0%'}
                          </span>
                        </div>
                        <div className="w-full h-1.5 rounded-full bg-white/80 overflow-hidden">
                          <div
                            className="h-full rounded-full bg-[#0F766E] transition-all"
                            style={{
                              width: `${
                                todayRedeemTracker.totalToRedeem > 0
                                  ? Math.min(
                                      100,
                                      Math.round(
                                        (todayRedeemTracker.totalRedeemed /
                                          todayRedeemTracker.totalToRedeem) *
                                          100
                                      )
                                    )
                                  : 0
                              }%`,
                            }}
                          />
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Full Report Button + Optional Item Breakdown Toggle */}
                  <div className="flex items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => setActiveTab('report')}
                      className="flex-1 px-4 py-3 rounded-2xl bg-white border border-[#E2E8F0] hover:border-[#0F766E] hover:bg-[#F0FDFA] text-[#0F172A] hover:text-[#0F766E] text-xs sm:text-sm font-bold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer shadow-2xs"
                    >
                      <BarChart3 className="w-4 h-4 text-[#0F766E]" />
                      <span>Full report</span>
                    </button>

                    {todayRedeemTracker.items.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setShowRedeemTracker((prev) => !prev)}
                        aria-label="Toggle item breakdown"
                        className="px-3.5 py-3 rounded-2xl bg-white border border-[#E2E8F0] hover:bg-slate-50 text-[#475569] text-xs font-bold inline-flex items-center gap-1 transition-colors cursor-pointer shrink-0 shadow-2xs"
                      >
                        <span>Items ({todayRedeemTracker.items.length})</span>
                        {showRedeemTracker ? (
                          <ChevronUp className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5" />
                        )}
                      </button>
                    )}
                  </div>

                  {showRedeemTracker && todayRedeemTracker.items.length > 0 && (
                    <div className="bg-white border border-[#E2E8F0] rounded-2xl p-3.5 space-y-2">
                      <div className="text-[11px] font-bold uppercase tracking-wider text-[#64748B] pb-1 border-b border-[#F1F5F9]">
                        {activeCounterLabel} Breakdown · {todayRedeemTracker.todayYmd}
                      </div>
                      <div className="space-y-2">
                        {todayRedeemTracker.items.map((row) => {
                          const pct =
                            row.toRedeem > 0
                              ? Math.min(100, Math.round((row.redeemed / row.toRedeem) * 100))
                              : 0;
                          return (
                            <div key={row.itemLabel} className="space-y-1">
                              <div className="flex items-center justify-between gap-2 text-xs">
                                <span className="font-semibold text-[#0F172A] truncate">
                                  {row.itemLabel}
                                </span>
                                <span className="font-bold shrink-0">
                                  <span className="text-[#0F766E]">
                                    {row.redeemed.toLocaleString()}
                                  </span>
                                  <span className="text-[#94A3B8] font-medium"> / </span>
                                  <span className="text-[#0F172A]">
                                    {row.toRedeem.toLocaleString()}
                                  </span>
                                  {row.remaining > 0 && (
                                    <span className="ml-1.5 text-[10px] font-semibold text-amber-700">
                                      ({row.remaining} left)
                                    </span>
                                  )}
                                </span>
                              </div>
                              <div className="w-full h-1 rounded-full bg-slate-100 overflow-hidden">
                                <div
                                  className="h-full rounded-full bg-[#0F766E] transition-all"
                                  style={{ width: `${pct}%` }}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* VIEW D, E, F: REDEEM STATS, HISTORY & REPORT (FULL-WIDTH WITH BACK BUTTON) */}
            {isOverlayMenuTab && (
              <div className="max-w-5xl mx-auto space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setActiveTab(homeTab)}
                    className="px-3.5 py-2 rounded-xl bg-white border border-[#E2E8F0] hover:bg-slate-50 text-xs font-bold text-[#0F172A] inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <ArrowLeft className="w-3.5 h-3.5 text-[#0F766E]" />
                    <span>Back to {stationMeta.title}</span>
                  </button>
                </div>

                <PosTransactionsAndReport
                  mode={activeTab as 'stats' | 'transactions' | 'report'}
                  staffEmail={userEmail}
                  staffDisplayName={currentUserProfile?.displayName || undefined}
                  stationDefaultLabel={stationMeta.title}
                  canViewAllStaff={canViewAllStaffReports}
                  enableCashDrawer={!isRedeemOnly}
                  categoryFilter={activeCounterFilter}
                  roleLabel={stationMeta.title}
                  bandRedeemRecords={bandRedeemRecords}
                  onSaveNotRedeemedReason={handleSaveNotRedeemedReason}
                  onSelectBandCode={(code) => {
                    handleAttachByScanPayload(code, true);
                    setActiveTab(homeTab);
                  }}
                />
              </div>
            )}
          </div>
        </div>

        {/* =============================================================== */}
        {/* RIGHT COLUMN (DESKTOP) / SLIDE-UP SHEET (MOBILE) FOR ADD-ON POS */}
        {/* =============================================================== */}
        {showRightOrderColumn && (
          <>
            {mobileCartOpen && (
              <div
                className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-xs lg:hidden"
                onClick={() => setMobileCartOpen(false)}
                aria-hidden="true"
              />
            )}
            <aside
              className={
                mobileCartOpen
                  ? 'fixed inset-x-0 bottom-0 z-50 max-h-[90dvh] rounded-t-3xl shadow-2xl lg:static lg:z-auto lg:max-h-none lg:rounded-none lg:shadow-none w-full lg:w-[370px] xl:w-[400px] shrink-0 bg-white border-t lg:border-t-0 lg:border-l border-[#E2E8F0] flex flex-col min-h-0 overflow-hidden'
                  : 'hidden lg:flex w-[370px] xl:w-[400px] shrink-0 bg-white border-l border-[#E2E8F0] flex-col min-h-0 overflow-hidden'
              }
            >
              {/* Mobile Sheet Header with close button */}
              <div className="lg:hidden flex items-center justify-between px-4 pt-3 pb-2 border-b border-[#F1F5F9] shrink-0">
                <div className="flex items-center gap-2 min-w-0">
                  <div className="w-8 h-1 rounded-full bg-slate-300 mr-1" aria-hidden="true" />
                  <span className="text-xs font-bold text-[#0F172A] truncate">
                    Checkout · Order ({posTotals.totalItems})
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setMobileCartOpen(false)}
                  aria-label="Close order drawer"
                  className="w-8 h-8 rounded-lg bg-[#F1F5F9] hover:bg-slate-200 flex items-center justify-center text-slate-600 cursor-pointer shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* TOP SECTION: BAND SCANNER (POSITIONED DIRECTLY ABOVE ORDER BOX) */}
              <div className="p-3.5 border-b border-[#E2E8F0] bg-[#FAFBF9] shrink-0">
                {renderBandScannerBox(true)}
              </div>

              {/* BOTTOM SECTION: ORDER BOX (DIRECTLY BELOW BAND SCANNER) */}
              <form
                onSubmit={handleCompletePosSale}
                className="flex-1 flex flex-col min-h-0 overflow-hidden"
              >
              {/* Order Header */}
              <div className="px-4 py-3 border-b border-[#F1F5F9] flex items-center justify-between gap-2 shrink-0">
                <div className="flex items-center gap-2 min-w-0">
                  <ShoppingCart className="w-4 h-4 text-[#0F766E] shrink-0" />
                  <h2 className="text-sm font-bold text-[#0F172A] truncate">
                    Order ({posTotals.totalItems})
                  </h2>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {!isFnbRole ? (
                    <button
                      type="button"
                      onClick={() => setExpressTapToPay((v) => !v)}
                      title="Auto-charge & reset when guest taps wristband"
                      className={`px-2 py-1 rounded-lg text-[11px] font-bold inline-flex items-center gap-1 border transition-colors cursor-pointer ${
                        expressTapToPay
                          ? 'bg-[#F0FDFA] border-[#0F766E] text-[#0F766E]'
                          : 'bg-white border-[#E2E8F0] text-[#64748B] hover:text-[#0F172A]'
                      }`}
                    >
                      <Zap className="w-3 h-3" />
                      <span>Express Tap</span>
                    </button>
                  ) : (
                    <span className="px-2 py-1 rounded-lg text-[11px] font-bold inline-flex items-center gap-1 bg-[#F0FDFA] border border-[#99F6E4] text-[#0F766E]">
                      <Zap className="w-3 h-3" />
                      <span>Express F&amp;B</span>
                    </span>
                  )}

                  {cartLines.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setCart({})}
                      className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-red-600 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Clear</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Payment Tender Selector */}
              <div className="px-4 pt-3 pb-2 shrink-0">
                <div className="grid grid-cols-2 gap-1.5">
                  {(
                    [
                      { id: 'band_points', label: 'Band Wallet', icon: Coins },
                      { id: 'cash', label: 'Cash', icon: Banknote },
                      { id: 'qris', label: 'QRIS', icon: QrCode },
                      { id: 'card', label: 'Card / EDC', icon: CreditCard },
                    ] as Array<{
                      id: PosPaymentTender;
                      label: string;
                      icon: React.ComponentType<{ className?: string }>;
                    }>
                  ).map((opt) => {
                    const Icon = opt.icon;
                    const active = paymentTender === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setPaymentTender(opt.id)}
                        className={`flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-xl border text-xs font-semibold transition-colors cursor-pointer ${
                          active
                            ? 'bg-[#0F766E] border-[#0F766E] text-white'
                            : 'bg-white border-[#E2E8F0] text-[#334155] hover:bg-[#F8FAFC]'
                        }`}
                      >
                        <Icon className="w-3.5 h-3.5 shrink-0" />
                        <span>{opt.label}</span>
                      </button>
                    );
                  })}
                </div>

                {hasInsufficientPoints && (
                  <div className="mt-2 p-2.5 rounded-xl bg-red-50 border border-red-200 space-y-2 text-xs text-red-900">
                    <div className="flex items-center justify-between gap-2 tabular-nums">
                      <span className="font-bold">
                        Low Balance (Short {formatIDR(pointShortfall * NFC_COIN_VALUE_IDR)})
                      </span>
                      <span className="text-[11px] font-semibold text-red-700">
                        Bal: {formatIDR(bandPointsBalance * NFC_COIN_VALUE_IDR)}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setCart({});
                          setInstantRedeemManual(false);
                        }}
                        className="flex-1 px-2.5 py-1.5 rounded-lg bg-white border border-red-300 hover:bg-red-100 text-red-700 font-bold text-[11px] cursor-pointer"
                      >
                        Cancel Order
                      </button>
                      {canUseTopUp ? (
                        <button
                          type="button"
                          onClick={() => {
                            setTopUpPointsInput(String(pointShortfall));
                            setActiveTab('topup');
                          }}
                          className="flex-1 px-2.5 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white font-bold text-[11px] cursor-pointer"
                        >
                          Top Up +{formatIDR(pointShortfall * NFC_COIN_VALUE_IDR)}
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setPaymentTender('cash')}
                          className="flex-1 px-2.5 py-1.5 rounded-lg bg-[#0F766E] hover:bg-[#115E59] text-white font-bold text-[11px] cursor-pointer"
                        >
                          Pay Cash
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Scrollable Cart Lines */}
              <div className="flex-1 overflow-y-auto px-4 py-2 min-h-[120px]">
                {cartLines.length === 0 ? (
                  <div className="h-full min-h-[110px] flex flex-col items-center justify-center text-center text-xs text-slate-400 gap-1.5">
                    <ShoppingCart className="w-6 h-6 text-slate-300" />
                    <p>
                      {expressTapToPay || isFnbRole
                        ? 'Tap items, then tap guest band to auto-charge.'
                        : 'Tap products to build an order.'}
                    </p>
                  </div>
                ) : (
                  <div className="divide-y divide-[#F1F5F9]">
                    {cartLines.map(({ product, qty }) => {
                      const unitPrice = Number(product.publishedPrice || 0);
                      const unitPts = Number(product.pointPrice || idrToNfcCoins(unitPrice));
                      const canIncrementLine =
                        !attachedBand || !isBandPoints || remainingBandPoints >= unitPts;
                      return (
                        <div
                          key={product.id}
                          className="py-2.5 flex items-center justify-between gap-2 text-xs"
                        >
                          <div className="min-w-0 flex-1">
                            <p className="font-semibold text-[#0F172A] truncate">{product.name}</p>
                            <p className="text-[#64748B] tabular-nums">
                              {formatIDR(unitPrice)} each
                            </p>
                          </div>

                          <div className="inline-flex items-center gap-1 bg-[#F1F5F9] rounded-lg p-0.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => adjustQty(product.id, -1)}
                              className="w-6 h-6 rounded-md bg-white border border-slate-200 flex items-center justify-center text-slate-700 cursor-pointer"
                            >
                              <Minus className="w-3 h-3" />
                            </button>
                            <span className="w-5 text-center font-bold tabular-nums">{qty}</span>
                            <button
                              type="button"
                              disabled={!canIncrementLine}
                              onClick={() => adjustQty(product.id, 1)}
                              className="w-6 h-6 rounded-md bg-[#0F766E] text-white flex items-center justify-center cursor-pointer disabled:bg-slate-300 disabled:cursor-not-allowed"
                            >
                              <Plus className="w-3 h-3" />
                            </button>
                          </div>

                          <span className="font-bold text-[#0F766E] tabular-nums w-[82px] text-right shrink-0">
                            {formatIDR(unitPrice * qty)}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Sticky Order Footer */}
              <div className="p-4 border-t border-[#E2E8F0] bg-[#FAFBF9] space-y-3 shrink-0 pb-[calc(1rem+env(safe-area-inset-bottom))] lg:pb-4">
                {!isFnbRole && (
                  <label className="flex items-start gap-2.5 p-2.5 rounded-xl border border-[#E2E8F0] bg-white cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={instantRedeem}
                      onChange={(e) => {
                        setInstantRedeem(e.target.checked);
                        setInstantRedeemManual(true);
                      }}
                      className="mt-0.5 w-4 h-4 accent-[#0F766E] rounded cursor-pointer"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-semibold text-[#0F172A] flex items-center gap-1.5">
                        <Zap className="w-3.5 h-3.5 text-[#0F766E]" />
                        <span>Deliver &amp; Redeem Now</span>
                      </div>
                      <p className="text-[11px] text-[#64748B]">
                        {instantRedeem
                          ? 'Redeems immediately (F&B / Bar).'
                          : 'Queues on band for field redemption.'}
                      </p>
                    </div>
                  </label>
                )}

                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[#64748B]">Total</span>
                  <div className="text-right tabular-nums">
                    <div
                      className={`text-xl font-bold leading-tight ${
                        hasInsufficientPoints ? 'text-red-600' : 'text-[#0F766E]'
                      }`}
                    >
                      {formatIDR(posTotals.totalIdr)}
                    </div>
                    <div className="text-[11px] text-[#64748B]">
                      {isBandPoints
                        ? `${posTotals.totalPoints.toLocaleString()} Pts · Band Wallet`
                        : POS_PAYMENT_TENDER_LABELS[paymentTender]}
                    </div>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={!canSubmitPos}
                  className={`w-full py-3 rounded-xl text-white text-sm font-bold flex items-center justify-center gap-2 transition-colors ${
                    hasInsufficientPoints
                      ? 'bg-red-600 opacity-90 cursor-not-allowed'
                      : 'bg-[#0F766E] hover:bg-[#115E59] cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed'
                  }`}
                >
                  {submittingPos ? (
                    <>
                      <RefreshCw className="w-4 h-4 animate-spin" />
                      <span>Processing...</span>
                    </>
                  ) : !attachedBand ? (
                    <>
                      <ScanLine className="w-4 h-4" />
                      <span>
                        {(expressTapToPay || isFnbRole) && cartLines.length > 0 && isBandPoints
                          ? 'Tap Guest Band to Auto-Charge'
                          : 'Scan Band Above to Checkout'}
                      </span>
                    </>
                  ) : hasInsufficientPoints ? (
                    <>
                      <X className="w-4 h-4" />
                      <span>Insufficient Balance — Cannot Proceed</span>
                    </>
                  ) : isFnbRole || instantRedeem ? (
                    <>
                      <Zap className="w-4 h-4" />
                      <span>Charge &amp; Serve Now</span>
                    </>
                  ) : (
                    <>
                      <Receipt className="w-4 h-4" />
                      <span>Confirm &amp; Add to Band</span>
                    </>
                  )}
                </button>
              </div>
              </form>
            </aside>
          </>
        )}
      </div>

      {/* ================================================================= */}
      {/* COMPACT MOBILE ORDER BAR (Add-On POS only, floats above dock)     */}
      {/* ================================================================= */}
      {showRightOrderColumn && !mobileCartOpen && (
        <div
          className={`fixed inset-x-3.5 z-30 lg:hidden ${
            mobileBottomDock && !isOverlayMenuTab && dockTabs.length > 1
              ? 'bottom-[calc(5.25rem+env(safe-area-inset-bottom))]'
              : 'bottom-[calc(0.75rem+env(safe-area-inset-bottom))]'
          }`}
        >
          <button
            type="button"
            onClick={() => setMobileCartOpen(true)}
            className="w-full h-14 px-4 rounded-2xl bg-[#0F766E] hover:bg-[#115E59] text-white shadow-[0_8px_24px_rgba(15,118,110,0.32)] flex items-center justify-between gap-3 cursor-pointer active:scale-[0.99] transition-all"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-xl bg-white/15 flex items-center justify-center shrink-0">
                <ShoppingCart className="w-4 h-4" />
              </div>
              <div className="text-left min-w-0">
                <div className="text-xs font-bold leading-tight truncate">
                  {posTotals.totalItems > 0
                    ? `Order (${posTotals.totalItems}) · ${formatIDR(posTotals.totalIdr)}`
                    : attachedBand
                    ? attachedBand.guestName || 'Band Ready'
                    : 'Order (0) · Tap to Scan Band'}
                </div>
                <div className="text-[11px] text-teal-100 leading-tight truncate">
                  {attachedBand
                    ? `${getBandCodeForDoc(attachedBand)} · ${bandPointsBalance.toLocaleString()} Pts`
                    : POS_PAYMENT_TENDER_LABELS[paymentTender]}
                </div>
              </div>
            </div>
            <span className="px-3 py-1.5 rounded-xl bg-white text-[#0F766E] text-xs font-extrabold shrink-0 whitespace-nowrap">
              {posTotals.totalItems > 0 ? 'Checkout' : 'Open'}
            </span>
          </button>
        </div>
      )}

      {/* ================================================================= */}
      {/* FLOATING WARM-STONE PILL MENU FOOTER (POS | Top Up | Redeem)      */}
      {/* ================================================================= */}
      {mobileBottomDock && !isOverlayMenuTab && dockTabs.length > 1 && (
        <nav
          aria-label="Station Quick Dock"
          className="fixed bottom-[calc(0.75rem+env(safe-area-inset-bottom))] inset-x-3.5 sm:left-1/2 sm:right-auto sm:-translate-x-1/2 sm:w-full sm:max-w-[390px] z-40 pointer-events-none"
        >
          <div
            className={`pointer-events-auto h-[64px] bg-white/95 backdrop-blur-md rounded-full shadow-[0_8px_28px_rgba(24,24,22,0.10)] border border-[#E9E7E0] px-1.5 grid gap-0.5 items-center ${
              dockTabs.length === 3 ? 'grid-cols-3' : 'grid-cols-2'
            }`}
          >
            {dockTabs.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  aria-current={isActive ? 'page' : undefined}
                  className={`relative h-[52px] rounded-full flex flex-col items-center justify-center gap-0.5 transition-all cursor-pointer ${
                    isActive
                      ? 'bg-[#ECEAE3] text-[#181816]'
                      : 'text-[#6E6C64] hover:text-[#181816]'
                  }`}
                >
                  <div className="relative inline-flex">
                    <Icon className={`w-[20px] h-[20px] ${isActive ? 'stroke-[2.4]' : 'stroke-[1.9]'}`} />
                    {tab.badge && (
                      <span className="absolute -top-1.5 -right-3 min-w-[16px] h-[16px] px-1 rounded-full text-[10px] font-extrabold flex items-center justify-center tabular-nums bg-[#00A88F] text-white ring-2 ring-white">
                        {tab.badge}
                      </span>
                    )}
                  </div>
                  <span className={`text-[10.5px] leading-none truncate max-w-full px-1 ${isActive ? 'font-extrabold text-[#181816]' : 'font-semibold text-[#6E6C64]'}`}>
                    {tab.label}
                  </span>
                </button>
              );
            })}
          </div>
        </nav>
      )}

      {/* ================================================================= */}
      {/* WALK-IN BAND MODAL                                                */}
      {/* ================================================================= */}
      {showWalkInModal && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setShowWalkInModal(false)}
        >
          <form
            onSubmit={handleIssueWalkIn}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md bg-white rounded-2xl border border-slate-200 shadow-xl overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">Issue Walk-In Band</h3>
              <button
                type="button"
                onClick={() => setShowWalkInModal(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3.5">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  Physical Band UID (Tap band or pick ready stock)
                </label>
                <input
                  type="text"
                  required
                  value={walkInUid}
                  onChange={(e) => setWalkInUid(e.target.value)}
                  placeholder="Tap NFC band or type ID..."
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-xl bg-slate-50 focus:bg-white focus:outline-none focus:border-[#0F766E]"
                />
                {readyBandIds.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 mt-2">
                    {readyBandIds.slice(0, 6).map((id) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setWalkInUid(id)}
                        className="px-2 py-1 rounded-md border border-slate-200 bg-slate-50 hover:border-[#0F766E] text-[11px] font-mono text-slate-700 cursor-pointer"
                      >
                        {id}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">
                    Guest Name
                  </label>
                  <input
                    type="text"
                    required
                    value={walkInGuestName}
                    onChange={(e) => setWalkInGuestName(e.target.value)}
                    placeholder="Guest name"
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl bg-slate-50 focus:bg-white focus:outline-none focus:border-[#0F766E]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">
                    Phone (Optional)
                  </label>
                  <input
                    type="text"
                    value={walkInPhone}
                    onChange={(e) => setWalkInPhone(e.target.value)}
                    placeholder="+62..."
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl bg-slate-50 focus:bg-white focus:outline-none focus:border-[#0F766E]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">
                    Starting Points
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={walkInPoints}
                    onChange={(e) => setWalkInPoints(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-semibold tabular-nums border border-slate-200 rounded-xl bg-slate-50 focus:bg-white focus:outline-none focus:border-[#0F766E]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">
                    Payment
                  </label>
                  <select
                    value={walkInTender}
                    onChange={(e) => setWalkInTender(e.target.value as TopUpPaymentMethod)}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl bg-slate-50 focus:bg-white focus:outline-none focus:border-[#0F766E]"
                  >
                    <option value="Cash (IDR)">Cash</option>
                    <option value="QRIS">QRIS</option>
                    <option value="Card / EDC">Card / EDC</option>
                    <option value="Bank Transfer">Transfer</option>
                  </select>
                </div>
              </div>

              {agents.length > 0 && (
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">
                    Referring Agent (Optional)
                  </label>
                  <select
                    value={walkInAgentId}
                    onChange={(e) => setWalkInAgentId(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl bg-slate-50 focus:bg-white focus:outline-none focus:border-[#0F766E]"
                  >
                    <option value="">Direct Walk-In (No Agent)</option>
                    {agents.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <button
                type="submit"
                disabled={walkInSubmitting || !walkInUid.trim()}
                className="w-full py-3 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-sm font-bold cursor-pointer disabled:opacity-50"
              >
                {walkInSubmitting ? 'Issuing Band...' : 'Issue & Attach Band'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ================================================================= */}
      {/* QR CAMERA MODAL                                                   */}
      {/* ================================================================= */}
      {showQrModal && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={closeQrScanner}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm bg-white rounded-2xl overflow-hidden border border-slate-200 shadow-lg"
          >
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
              <span className="text-sm font-bold text-slate-900">Scan Guest QR Pass</span>
              <button
                type="button"
                onClick={closeQrScanner}
                className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 cursor-pointer"
                aria-label="Close scanner"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-3">
              <div className="relative aspect-square bg-slate-900 rounded-xl overflow-hidden flex items-center justify-center">
                <video
                  ref={qrVideoRef}
                  className="w-full h-full object-cover"
                  playsInline
                  muted
                />
              </div>
              {qrCameraError && (
                <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-xl p-2.5">
                  {qrCameraError}
                </p>
              )}
              <button
                type="button"
                onClick={closeQrScanner}
                className="w-full py-2.5 rounded-xl border border-slate-200 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* HIGH-CONTRAST FULL-SCREEN SCAN FLASH OVERLAY (GREEN / RED / AMBER)*/}
      {/* ================================================================= */}
      {scanFlash && (
        <div
          role="alert"
          onClick={dismissScanFlash}
          className={`fixed inset-0 z-[90] flex items-center justify-center p-6 cursor-pointer transition-opacity ${
            scanFlash.tone === 'success'
              ? 'bg-emerald-600/95'
              : scanFlash.tone === 'warning'
              ? 'bg-amber-600/95'
              : 'bg-red-600/95'
          } text-white backdrop-blur-xs`}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md text-center space-y-4"
          >
            <div className="w-24 h-24 rounded-full bg-white/20 mx-auto flex items-center justify-center">
              {scanFlash.tone === 'success' ? (
                <CheckCircle2 className="w-14 h-14 text-white" />
              ) : scanFlash.tone === 'warning' ? (
                <AlertTriangle className="w-14 h-14 text-white" />
              ) : (
                <X className="w-14 h-14 text-white" />
              )}
            </div>

            <div className="space-y-1.5">
              <div className="text-3xl sm:text-4xl font-extrabold tracking-tight uppercase tabular-nums">
                {scanFlash.headline}
              </div>
              <div className="text-lg font-bold text-white/95">
                {scanFlash.guestName}
                {scanFlash.bandCode ? ` · ${scanFlash.bandCode}` : ''}
              </div>
              <div className="text-sm font-semibold text-white/90 tabular-nums">
                {scanFlash.detail}
              </div>
              {scanFlash.subDetail && (
                <div className="text-xs text-white/80 tabular-nums">{scanFlash.subDetail}</div>
              )}
            </div>

            {(scanFlash.actionLabel || scanFlash.secondaryLabel) && (
              <div className="flex items-center justify-center gap-2.5 pt-2">
                {scanFlash.actionLabel && scanFlash.onAction && (
                  <button
                    type="button"
                    onClick={scanFlash.onAction}
                    className="px-5 py-2.5 rounded-xl bg-white text-[#0F172A] text-sm font-bold hover:bg-slate-100 cursor-pointer shadow-md"
                  >
                    {scanFlash.actionLabel}
                  </button>
                )}
                {scanFlash.secondaryLabel && scanFlash.onSecondary && (
                  <button
                    type="button"
                    onClick={scanFlash.onSecondary}
                    className="px-5 py-2.5 rounded-xl bg-black/25 border border-white/30 text-white text-sm font-bold hover:bg-black/35 cursor-pointer"
                  >
                    {scanFlash.secondaryLabel}
                  </button>
                )}
              </div>
            )}

            <button
              type="button"
              onClick={dismissScanFlash}
              className="text-xs font-semibold text-white/75 hover:text-white underline cursor-pointer pt-1"
            >
              Tap anywhere to continue
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
