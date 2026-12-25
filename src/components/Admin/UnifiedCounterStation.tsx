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
  ArrowLeft,
  ArrowRight,
  Banknote,
  Briefcase,
  Building2,
  Camera,
  Check,
  CheckCircle2,
  Coins,
  CreditCard,
  Minus,
  Plus,
  QrCode,
  Radio,
  Receipt,
  RefreshCw,
  ScanLine,
  Search,
  ShoppingCart,
  Store,
  Trash2,
  UserPlus,
  Wallet,
  X,
  Zap,
} from 'lucide-react';
import { auth, db } from '../../lib/firebase';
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
  executePointsOnlyAddonCheckout,
  issueWalkInBandWithTopUp,
  POS_PAYMENT_TENDER_LABELS,
  PosPaymentTender,
  recognizeItemRedemptionFinalRevenue,
  resolveBandAgentAttribution,
} from '../../lib/posAddonEngine';
import { recognizeBookingRevenueOnRedeem, RfidEntitlementItem } from '../../plugins/PluginContext';
import {
  formatBandBookingCode,
  getBandBookingId,
  getBandCoinBalance,
  idrToNfcCoins,
  NFC_COIN_VALUE_IDR,
  playNfcBeep,
  StoredWristbandDoc,
  useRegisteredBandInventory,
} from './nfcHubHelpers';
import { useContinuousNfcScanner } from './useContinuousNfcScanner';

export type StationTab = 'pos' | 'topup' | 'redeem';
export type StationInitialView = 'launcher' | StationTab;
type TopUpPaymentMethod = 'Cash (IDR)' | 'QRIS' | 'Card / EDC' | 'Bank Transfer';

export interface UnifiedCounterStationProps {
  effectiveRole: NormalizedRole;
  wristbands?: StoredWristbandDoc[];
  bookings?: Booking[];
  currentUserProfile?: UserProfile | null;
  /** 'launcher' shows the clean 3-icon POS | Top Up | Redeem screen first; otherwise opens directly into the tab */
  initialView?: StationInitialView;
  /** Controlled active tab (used by standalone /redeem URL sync) */
  controlledTab?: StationTab;
  onTabChange?: (tab: StationTab) => void;
  /** Optional pre-selected band document ID */
  initialBandId?: string;
  onConsumeInitialBand?: () => void;
  /** Increment to reset back to initialView (e.g. clicking sidebar menu again) */
  resetToken?: number;
  /** Render mobile sticky bottom 3-icon dock (used on /redeem standalone PWA) */
  mobileBottomDock?: boolean;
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
  mobileBottomDock = false,
  divisionFilter = 'ALL',
}: UnifiedCounterStationProps) {
  const userEmail = currentUserProfile?.email || auth.currentUser?.email || '';
  const isRedeemOnly = isRedeemOnlyStaffRole(effectiveRole, userEmail);
  const canUsePos = !isRedeemOnly;
  const canUseTopUp = !isRedeemOnly && effectiveRole !== 'fnb_staff';
  const enforcePhysicalScanOnly = useMemo(
    () => requiresPhysicalScanToRedeem(effectiveRole, userEmail),
    [effectiveRole, userEmail]
  );
  const lockedRoleModule = CATEGORY_MODULE_BY_ROLE[effectiveRole] || null;
  const deviceCaps = useMemo(() => detectDeviceNfcCapabilities(), []);
  const { bands: registeredBands } = useRegisteredBandInventory();

  // Navigation state: 'launcher' (clean 3-icon screen) or active tab ('pos' | 'topup' | 'redeem')
  const [internalView, setInternalView] = useState<StationInitialView>(() => {
    if (isRedeemOnly) return 'redeem';
    if (controlledTab) return controlledTab;
    if (initialBandId) return 'pos';
    return initialView;
  });

  const activeView: StationInitialView = isRedeemOnly
    ? 'redeem'
    : controlledTab
    ? controlledTab
    : internalView;

  const setActiveTab = useCallback(
    (tab: StationTab) => {
      if (isRedeemOnly && tab !== 'redeem') return;
      if (tab === 'topup' && !canUseTopUp) return;
      setInternalView(tab);
      onTabChange?.(tab);
    },
    [isRedeemOnly, canUseTopUp, onTabChange]
  );

  useEffect(() => {
    if (resetToken > 0 && !isRedeemOnly) {
      setInternalView(initialView);
    }
  }, [resetToken, initialView, isRedeemOnly]);

  // Live collections (use passed props when available, fallback to own subscriptions)
  const [ownWristbands, setOwnWristbands] = useState<StoredWristbandDoc[]>([]);
  const [ownBookings, setOwnBookings] = useState<Booking[]>([]);
  const [products, setProducts] = useState<CategoryProductDoc[]>([]);
  const [agents, setAgents] = useState<AgentDirectoryEntry[]>([]);
  const [loadingProducts, setLoadingProducts] = useState(true);

  const wristbands = wristbandsProp ?? ownWristbands;
  const bookings = bookingsProp ?? ownBookings;

  useEffect(() => {
    const unsubs: Array<() => void> = [];

    if (!wristbandsProp) {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'rfid_wristbands'), limit(800)),
          (snap) => {
            setOwnWristbands(
              snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as StoredWristbandDoc))
            );
          },
          () => {}
        )
      );
    }

    if (!bookingsProp) {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'bookings'), limit(500)),
          (snap) => {
            setOwnBookings(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as Booking)));
          },
          () => {}
        )
      );
    }

    unsubs.push(
      onSnapshot(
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
        },
        () => setLoadingProducts(false)
      )
    );

    unsubs.push(
      onSnapshot(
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
      )
    );

    return () => {
      unsubs.forEach((u) => u());
    };
  }, [wristbandsProp, bookingsProp]);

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

  useEffect(() => {
    if (initialBandId) {
      setAttachedBandDocId(initialBandId);
      setVerifiedByPhysicalScan(true);
      if (!isRedeemOnly) setInternalView('pos');
      onConsumeInitialBand?.();
    }
  }, [initialBandId, isRedeemOnly, onConsumeInitialBand]);

  useEffect(() => {
    if (lockedRoleModule) setSelectedCategory(lockedRoleModule.key);
    if (effectiveRole === 'fnb_staff') {
      setInstantRedeem(true);
      setInstantRedeemManual(false);
    }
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

      // If user scanned while sitting on the 3-icon launcher, jump straight if redeem-only
      if (activeView === 'launcher' && isRedeemOnly) {
        setInternalView('redeem');
      }
    },
    [
      activeWristbands,
      wristbands,
      extractScanToken,
      findBandInList,
      showWalkInModal,
      activeView,
      isRedeemOnly,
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

  const resolvedPackage = useMemo(() => {
    if (!attachedBand) {
      return { packageTitle: '', allItems: [] as UnifiedRedeemItem[] };
    }

    const rawTourTitle = (
      attachedBooking?.tourTitle ||
      attachedBand.tourTitle ||
      'Tour / Package'
    ).trim();
    const rawPkgName = (
      attachedBooking?.packageName ||
      attachedBand.packageName ||
      ''
    ).trim();

    let packageTitle = rawTourTitle;
    if (
      rawPkgName &&
      !rawTourTitle.toLowerCase().includes(rawPkgName.toLowerCase()) &&
      !/^standard publish package$/i.test(rawPkgName) &&
      !/^published rate$/i.test(rawPkgName)
    ) {
      packageTitle = `${rawPkgName}: ${rawTourTitle}`;
    }

    const isWalkInPointsBand =
      Boolean(attachedBand.isWalkIn) ||
      /^walk-in points band$/i.test(rawTourTitle) ||
      /^on-site points pass$/i.test(rawPkgName) ||
      (attachedBand.bookingId || '').startsWith('WLK-');

    const existingEntitlements = Array.isArray(attachedBand.entitlements)
      ? attachedBand.entitlements
      : [];
    const packageEntitlements = existingEntitlements.filter(
      (e) => (e as any).source !== 'pos_addon'
    );
    const posAddonEntitlements = existingEntitlements.filter(
      (e) => (e as any).source === 'pos_addon'
    );

    const normTourLower = rawTourTitle.toLowerCase();
    const matchedCategoryProduct = products.find(
      (cp) => cp.name.trim().toLowerCase() === normTourLower || cp.id === attachedBooking?.tourId
    );
    const pdfTourMatch = CASPLA_V31_PARSED_IMPORT.tours.find(
      (t) =>
        t.id === attachedBooking?.tourId ||
        t.id === attachedBand.tourId ||
        t.title.trim().toLowerCase() === normTourLower
    );

    const hasOnlyCoarseSingleItem =
      !isWalkInPointsBand &&
      (packageEntitlements.length === 0 ||
        (packageEntitlements.length === 1 &&
          (packageEntitlements[0].name.toLowerCase().includes(normTourLower) ||
            normTourLower.includes(packageEntitlements[0].name.toLowerCase()))));

    const items: UnifiedRedeemItem[] = [];

    if (
      hasOnlyCoarseSingleItem &&
      matchedCategoryProduct?.includedItems &&
      matchedCategoryProduct.includedItems.length > 0
    ) {
      const coarseRedeemed =
        packageEntitlements.length === 1 &&
        (!packageEntitlements[0].active || packageEntitlements[0].status === 'inactive');

      matchedCategoryProduct.includedItems.forEach((inc, idx) => {
        const cKey = inc.categoryKey || 'tour';
        const lower = inc.label.toLowerCase();
        const isDepart =
          lower.includes('bali - nusa penida') ||
          lower.includes('bali → penida') ||
          lower.includes('return boat');
        const isReturn =
          lower.includes('nusa penida - bali') || lower.includes('penida → bali');
        const isRedeemed = isDepart
          ? coarseRedeemed || attachedBand.fastboatDepartStatus === 'redeemed'
          : isReturn
          ? coarseRedeemed || attachedBand.fastboatReturnStatus === 'redeemed'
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
            ? attachedBand.fastboatDepartRedeemedAt
            : isReturn
            ? attachedBand.fastboatReturnRedeemedAt
            : packageEntitlements[0]?.scannedAt,
          kind: isDepart ? 'depart_boat' : isReturn ? 'return_boat' : 'entitlement',
          source: 'package',
          allocatedRevenue: Number(inc.allocatedRevenue || 0),
        });
      });
    } else if (
      hasOnlyCoarseSingleItem &&
      pdfTourMatch &&
      Array.isArray(pdfTourMatch.redeemableItems) &&
      pdfTourMatch.redeemableItems.length > 0
    ) {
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
          ? coarseRedeemed || attachedBand.fastboatDepartStatus === 'redeemed'
          : isReturn
          ? coarseRedeemed || attachedBand.fastboatReturnStatus === 'redeemed'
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
            ? attachedBand.fastboatDepartRedeemedAt
            : isReturn
            ? attachedBand.fastboatReturnRedeemedAt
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
          ? entRedeemed || attachedBand.fastboatDepartStatus === 'redeemed'
          : isReturn
          ? entRedeemed || attachedBand.fastboatReturnStatus === 'redeemed'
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
              ? attachedBand.fastboatDepartRedeemedAt
              : isReturn
              ? attachedBand.fastboatReturnRedeemedAt
              : undefined),
          kind: isDepart ? 'depart_boat' : isReturn ? 'return_boat' : 'entitlement',
          source: 'package',
          sourceEntitlementId: e.id,
          allocatedRevenue: Number((e as any).allocatedRevenue || 0),
        });
      });
    }

    posAddonEntitlements.forEach((e) => {
      const entRedeemed =
        !e.active || e.status === 'inactive' || (e.status as string) === 'redeemed';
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
        redeemedAt: e.scannedAt,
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
  }, [attachedBand, attachedBooking, products]);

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
  const canSubmitPos =
    !submittingPos &&
    cartLines.length > 0 &&
    Boolean(attachedBand) &&
    (!isBandPoints || bandPointsBalance >= posTotals.totalPoints);

  const adjustQty = (productId: string, delta: number) => {
    setCart((prev) => {
      const nextQty = Math.max(0, (prev[productId] || 0) + delta);
      const next = { ...prev };
      if (nextQty === 0) delete next[productId];
      else next[productId] = nextQty;
      return next;
    });
  };

  const handleCompletePosSale = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    if (cartLines.length === 0) return;
    if (!attachedBand) {
      setFeedback({
        type: 'error',
        title: 'Scan a guest wristband first',
        detail: 'Tap the guest band so the add-on links straight to their profile.',
      });
      return;
    }
    if (isBandPoints && pointShortfall > 0) {
      setFeedback({
        type: 'error',
        title: `Short by ${pointShortfall.toLocaleString()} Pts`,
        detail: 'Top up points or switch payment method to Cash / QRIS / Card.',
        ctaLabel: canUseTopUp ? `Top Up +${pointShortfall} Pts` : undefined,
        ctaTab: canUseTopUp ? 'topup' : undefined,
      });
      return;
    }

    setSubmittingPos(true);
    try {
      const staffEmail = auth.currentUser?.email || userEmail || 'pos-staff';
      const result = await executePointsOnlyAddonCheckout({
        attachedBand,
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
        agent: resolvedAgent,
        staffEmail,
        stationLabel: lockedRoleModule ? lockedRoleModule.counterLabel : 'Counter POS',
        paymentTender,
        instantRedeem,
      });

      setCart({});
      setInstantRedeemManual(false);
      playNfcBeep('ok', true);

      const tenderSummary =
        result.paymentTender === 'band_points'
          ? `-${result.totalPoints.toLocaleString()} Pts (Bal: ${result.remainingPoints.toLocaleString()} Pts)`
          : `${result.paymentMethod} (${formatIDR(result.totalAmountIdr)})`;

      setFeedback({
        type: 'success',
        title: result.instantRedeemed
          ? `Delivered & Redeemed (${result.orderRef})`
          : `Added ${result.totalUnits} Ticket${result.totalUnits > 1 ? 's' : ''} to ${result.bandCode} (${result.orderRef})`,
        detail: `${result.guestName} · ${tenderSummary} · ${
          result.instantRedeemed ? 'Revenue recognized now.' : 'Ready to redeem (no chip rewrite).'
        }`,
        ctaLabel: !result.instantRedeemed ? 'View in Redeem' : undefined,
        ctaTab: !result.instantRedeemed ? 'redeem' : undefined,
      });
    } catch (err: any) {
      playNfcBeep('err', true);
      setFeedback({
        type: 'error',
        title: 'Checkout failed',
        detail: err?.message || 'Could not complete order.',
      });
    } finally {
      setSubmittingPos(false);
    }
  };

  // =========================================================================
  // TOP-UP COMPUTED VALUES & HANDLER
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
      setFeedback({ type: 'error', title: 'Enter a valid point amount.' });
      return;
    }

    setSubmittingTopUp(true);
    const nowIso = new Date().toISOString();
    const todayStr = todayLocalYmd();
    const refCode = `TOP-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
    const staffEmail = auth.currentUser?.email || userEmail || 'counter-staff';
    const bandCode = getBandCodeForDoc(attachedBand);
    const bandBookingId = getBandBookingIdForDoc(attachedBand);

    try {
      const bandRef = doc(db, 'rfid_wristbands', attachedBand.id);
      let updatedPoints = 0;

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
          title: `Counter Top-Up (+${parsedTopUpPoints.toLocaleString()} Pts)`,
          details: `${topUpPaymentMethod} · ${formatIDR(topUpAmountIdr)}${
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
          lastActionSummary: `Top-Up: +${parsedTopUpPoints.toLocaleString()} Pts (${topUpPaymentMethod})`,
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

      await addDoc(collection(db, 'rfid_logs'), {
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
      }).catch(() => {});

      await addDoc(collection(db, 'accounting_entries'), {
        date: todayStr,
        createdAt: nowIso,
        type: 'LIABILITY',
        category: 'NFC Wristband Deposit (Prepaid)',
        description: `Band Top-Up Deposit +${parsedTopUpPoints.toLocaleString()} Pts (${bandCode} - ${attachedBand.guestName || 'Guest'}) via ${topUpPaymentMethod}`,
        amount: topUpAmountIdr,
        paymentMethod: topUpPaymentMethod,
        bookingId: attachedBand.bookingId || '',
        reference: refCode,
        status: 'POSTED',
      }).catch(() => {});

      try {
        await executeAtomicNfcTap({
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
        });
      } catch {
        // Non-blocking ERP sync
      }

      try {
        const debitCode = topUpPaymentMethod === 'Cash (IDR)' ? '1-00-01' : '1-00-02';
        const debitName =
          topUpPaymentMethod === 'Cash (IDR)'
            ? 'Kas Operasional (Cash on Hand)'
            : 'Bank BCA Operasional / QRIS / EDC';
        await setDoc(doc(db, 'accounting_journals', `jv_topup_${refCode}`), {
          entryNo: `JV-${refCode}`,
          date: todayStr,
          reference: refCode,
          description: `Band Point Top-Up ${bandCode} (+${parsedTopUpPoints.toLocaleString()} Pts via ${topUpPaymentMethod})`,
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
        });
      } catch {
        // Non-blocking enterprise journal sync
      }

      playNfcBeep('ok', true);
      setCashReceivedInput('');
      setTopUpNote('');
      setFeedback({
        type: 'success',
        title: `Added +${parsedTopUpPoints.toLocaleString()} Pts to ${bandCode} (${refCode})`,
        detail: `${attachedBand.guestName || 'Guest'} · ${formatIDR(topUpAmountIdr)} via ${topUpPaymentMethod} · New balance: ${updatedPoints.toLocaleString()} Pts`,
        ctaLabel: 'Go to POS',
        ctaTab: 'pos',
      });
    } catch (err: any) {
      playNfcBeep('err', true);
      setFeedback({
        type: 'error',
        title: 'Top-up failed',
        detail: err?.message || 'Could not add points.',
      });
    } finally {
      setSubmittingTopUp(false);
    }
  };

  // =========================================================================
  // ONE-TAP REDEEM HANDLER
  // =========================================================================
  const handleRedeemItem = async (item: UnifiedRedeemItem) => {
    if (!attachedBand || item.isRedeemed || redeemingItemId) return;
    if (enforcePhysicalScanOnly && !verifiedByPhysicalScan) {
      setFeedback({ type: 'error', title: 'Scan guest wristband physically first.' });
      return;
    }

    setRedeemingItemId(item.id);
    setFeedback(null);
    const nowIso = new Date().toISOString();
    const staffEmail = auth.currentUser?.email || userEmail || 'station-staff';
    const bandBookingId = getBandBookingIdForDoc(attachedBand);
    const bandCode = getBandCodeForDoc(attachedBand);

    try {
      const bandRef = doc(db, 'rfid_wristbands', attachedBand.id);
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(bandRef);
        if (!snap.exists()) throw new Error('Wristband record not found.');
        const data = snap.data() as any;

        const updatedEntitlements: RfidEntitlementItem[] = resolvedPackage.allItems.map(
          (bItem, idx) => {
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
              ...(typeof bItem.allocatedCommissionIDR === 'number' &&
              bItem.allocatedCommissionIDR > 0
                ? { allocatedCommissionIDR: bItem.allocatedCommissionIDR }
                : {}),
              allocatedRevenue: bItem.allocatedRevenue,
              active: !nowRedeemed,
              status: nowRedeemed ? 'inactive' : 'active',
              scannedAt: isTarget ? nowIso : bItem.redeemedAt,
              scannedBy: isTarget ? staffEmail : undefined,
            };
          }
        );

        const allRedeemed =
          updatedEntitlements.length > 0 &&
          updatedEntitlements.every((e) => !e.active || e.status === 'inactive');
        const currentCoins = getBandCoinBalance({ id: snap.id, ...data });
        const prevHistory = Array.isArray(data.bandHistory) ? data.bandHistory : [];
        const historyEntry = {
          id: `redeem_${Date.now()}`,
          timestamp: nowIso,
          bandDocId: attachedBand.id,
          bandBookingId,
          bandSuffix: attachedBand.bandSuffix,
          uid: attachedBand.uid,
          bookingId: attachedBand.bookingId || '',
          slotIndex: Number(attachedBand.slotIndex || 1),
          slotLabel: attachedBand.slotLabel || 'Guest #1',
          actionType: 'ACTIVITY_REDEEMED',
          title: `Redeemed${item.source === 'pos_addon' ? ' Add-On' : ''}: ${item.label}`,
          details: `Redeem Station (${activeCounterLabel})${
            item.posOrderRef ? ` · ${item.posOrderRef}` : ''
          }`,
          pointsDelta: 0,
          balanceAfter: currentCoins,
          staffName: staffEmail,
        };

        const bandUpdates: Record<string, any> = {
          entitlements: updatedEntitlements,
          redeemedEntitlements: arrayUnion(item.sourceEntitlementId || item.id),
          hasAnyRedemption: true,
          redeemed: allRedeemed,
          bandHistory: [historyEntry, ...prevHistory].slice(0, 60),
          lastActionAt: nowIso,
          lastActionSummary: `Redeemed (${activeCounterLabel}): ${item.label}`,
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

      const allocatedRevenue =
        item.source === 'pos_addon'
          ? Math.round(Number(item.allocatedRevenue || item.pointsPaid || 0))
          : 0;

      await addDoc(collection(db, 'rfid_logs'), {
        uid: attachedBand.uid,
        bandBookingId,
        bandCode,
        bookingId: attachedBand.bookingId,
        guestName: attachedBand.guestName,
        action: `Redeemed (${activeCounterLabel}${item.source === 'pos_addon' ? ' Add-On' : ''}): ${item.label}`,
        location: `${activeCounterLabel} Redeem Station`,
        timestamp: nowIso,
        amount: allocatedRevenue,
        status: 'success',
        category: item.categoryKey,
        source: item.source,
        ...(item.posOrderId ? { posOrderId: item.posOrderId } : {}),
        operatorEmail: staffEmail,
      }).catch(() => {});

      const hasRealBooking =
        Boolean(attachedBand.bookingId) && !attachedBand.bookingId.startsWith('WLK-');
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
        await updateDoc(doc(db, 'bookings', attachedBand.bookingId), bookingUpdates).catch(
          () => {}
        );

        await recognizeBookingRevenueOnRedeem(attachedBooking || attachedBand.bookingId, {
          rfidUid: attachedBand.uid,
          redeemedBy: staffEmail,
          redeemedAt: nowIso,
          redeemedItemName: item.label,
          bandDocId: attachedBand.id,
          bandBookingId,
          bandSuffix: attachedBand.bandSuffix,
          bandCode,
          slotIndex: attachedBand.slotIndex,
          slotLabel: attachedBand.slotLabel,
          guestType: attachedBand.guestType,
        }).catch(() => {});
      }

      try {
        const divCode =
          CATEGORY_MODULE_BY_KEY[item.categoryKey]?.divisionCode ||
          resolveDivisionFromCategory(`${item.category} ${item.label}`);
        await recognizeItemRedemptionFinalRevenue({
          bandDocId: attachedBand.id,
          bandUid: attachedBand.uid || bandCode,
          bandCode,
          bookingId: hasRealBooking ? attachedBand.bookingId : undefined,
          guestName: attachedBand.guestName || 'Guest',
          entitlementId: item.sourceEntitlementId || item.id,
          itemName: item.label,
          categoryKey: item.categoryKey,
          divisionCode: divCode,
          allocatedRevenueIDR: allocatedRevenue,
          source: item.source,
          posOrderId: item.posOrderId,
          posOrderRef: item.posOrderRef,
          agentId: item.agentId || (item.source === 'pos_addon' ? resolvedAgent?.agentId : undefined),
          agentName:
            item.agentName || (item.source === 'pos_addon' ? resolvedAgent?.agentName : undefined),
          commissionPct: item.commissionPct,
          allocatedCommissionIDR: item.allocatedCommissionIDR,
          staffEmail,
        });
      } catch {
        // Non-blocking accounting sync
      }

      playNfcBeep('ok', true);
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(40);
      }

      setFeedback({
        type: 'success',
        title: `Redeemed: ${item.label}`,
        detail: `${attachedBand.guestName || 'Guest'} (${bandCode})${
          item.source === 'pos_addon' && allocatedRevenue > 0
            ? ` · Final Revenue ${formatIDR(allocatedRevenue)} posted`
            : ' · Completed'
        }`,
      });
    } catch (err: any) {
      playNfcBeep('err', true);
      setFeedback({
        type: 'error',
        title: 'Redemption failed',
        detail: err?.message || 'Could not redeem item.',
      });
    } finally {
      setRedeemingItemId(null);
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
  // 3-ICON MENU DEFINITION: POS | Top Up | Redeem
  // =========================================================================
  const menuTabs = useMemo(() => {
    const list: Array<{
      id: StationTab;
      label: string;
      icon: React.ComponentType<{ className?: string }>;
      badge?: string | null;
    }> = [];
    if (canUsePos) {
      list.push({
        id: 'pos',
        label: 'POS',
        icon: Store,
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
      label: 'Redeem',
      icon: ScanLine,
      badge: unredeemedItems.length > 0 ? String(unredeemedItems.length) : null,
    });
    return list;
  }, [canUsePos, canUseTopUp, posTotals.totalItems, unredeemedItems.length]);

  const filteredQuickBands = useMemo(() => {
    const q = scanInput.trim().toLowerCase();
    if (!q) return activeWristbands.slice(0, 10);
    return activeWristbands
      .filter((w) => {
        const code = getBandCodeForDoc(w).toLowerCase();
        return (
          code.includes(q) ||
          (w.uid || '').toLowerCase().includes(q) ||
          (w.guestName || '').toLowerCase().includes(q)
        );
      })
      .slice(0, 10);
  }, [activeWristbands, scanInput]);

  // =========================================================================
  // RENDER 1: CLEAN 3-ICON LAUNCHER SCREEN (POS | Top Up | Redeem)
  // =========================================================================
  if (activeView === 'launcher') {
    return (
      <div className="min-h-[66vh] flex items-center justify-center px-4 py-10">
        <div
          className={`w-full ${
            menuTabs.length === 3 ? 'max-w-3xl sm:grid-cols-3' : 'max-w-2xl sm:grid-cols-2'
          } grid grid-cols-1 gap-5`}
        >
          {menuTabs.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className="group bg-white border border-[#EBE9E2] hover:border-[#0F766E] rounded-3xl p-10 flex flex-col items-center justify-center gap-5 shadow-xs hover:shadow-md transition-all cursor-pointer focus-visible:outline-2 focus-visible:outline-[#0F766E]"
              >
                <div className="w-20 h-20 rounded-2xl bg-[#F0FDFA] border border-[#99F6E4] text-[#0F766E] group-hover:bg-[#0F766E] group-hover:text-white group-hover:border-[#0F766E] flex items-center justify-center transition-colors">
                  <Icon className="w-9 h-9" />
                </div>
                <span className="text-lg font-bold text-slate-900 tracking-tight">
                  {item.label}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  // =========================================================================
  // RENDER 2: UNIFIED WORKSPACE (1-CLICK SCAN BAR + 3-ICON SWITCHER + VIEW)
  // =========================================================================
  return (
    <div className={`space-y-4 ${mobileBottomDock ? 'pb-24' : ''}`}>
      {/* Top Bar: 3-Icon Switcher (Desktop/Admin) + Back to Launcher */}
      {!mobileBottomDock && menuTabs.length > 1 && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          {initialView === 'launcher' ? (
            <button
              type="button"
              onClick={() => setInternalView('launcher')}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 transition-colors cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Menu</span>
            </button>
          ) : (
            <div />
          )}

          {/* Clean 3-Icon Menu: POS | Top Up | Redeem */}
          <div
            role="tablist"
            aria-label="Counter Station Mode"
            className="inline-flex items-center gap-1 p-1 bg-white border border-[#EBE9E2] rounded-2xl shadow-xs"
          >
            {menuTabs.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeView === tab.id;
              return (
                <button
                  key={tab.id}
                  role="tab"
                  aria-selected={isActive}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition-colors cursor-pointer whitespace-nowrap ${
                    isActive
                      ? 'bg-[#0F766E] text-white'
                      : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
                  }`}
                >
                  <Icon className="w-4 h-4" />
                  <span>{tab.label}</span>
                  {tab.badge && (
                    <span
                      className={`px-1.5 py-0.5 rounded-md text-[10px] font-bold tabular-nums ${
                        isActive ? 'bg-white/20 text-white' : 'bg-[#F0FDFA] text-[#0F766E]'
                      }`}
                    >
                      {tab.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* PERSISTENT 1-CLICK GUEST BAND BAR (SHARED ACROSS ALL 3 MODES)     */}
      {/* ================================================================= */}
      <div className="bg-white border border-[#EBE9E2] rounded-2xl p-3.5 shadow-xs">
        {attachedBand ? (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-11 h-11 rounded-xl bg-[#F0FDFA] border border-[#99F6E4] text-[#0F766E] flex items-center justify-center shrink-0">
                <Radio className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-bold text-slate-900 truncate">
                    {attachedBand.guestName || 'Guest'}
                  </span>
                  <span className="text-xs font-mono font-bold text-[#0F766E] tabular-nums">
                    {getBandCodeForDoc(attachedBand)}
                  </span>
                  {resolvedAgent && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-600">
                      <Briefcase className="w-3 h-3 text-[#0F766E]" />
                      {resolvedAgent.agentName}
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500 mt-0.5 tabular-nums">
                  <span>
                    Balance:{' '}
                    <strong className="text-[#0F766E]">
                      {bandPointsBalance.toLocaleString()} Pts
                    </strong>
                  </span>
                  <span>·</span>
                  <span>
                    {unredeemedItems.length} item{unredeemedItems.length === 1 ? '' : 's'} ready to redeem
                  </span>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleClearBand}
                className="px-3.5 py-2 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-bold text-slate-700 inline-flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <ScanLine className="w-3.5 h-3.5" />
                <span>Next Guest</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleOneClickScan}
                className="px-4 py-2.5 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-bold inline-flex items-center gap-2 transition-colors cursor-pointer shrink-0"
              >
                <ScanLine className="w-4 h-4" />
                <span>
                  {scanner.status === 'tap_to_arm'
                    ? 'Tap to Enable NFC Scan'
                    : scanner.status === 'scanning'
                    ? 'NFC Live · Tap Band'
                    : 'Scan Band'}
                </span>
              </button>

              <button
                type="button"
                onClick={handleOpenQrCamera}
                title="Scan QR Pass with Camera"
                className="px-3 py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 transition-colors cursor-pointer shrink-0"
              >
                <Camera className="w-4 h-4 text-slate-500" />
                <span className="hidden sm:inline">QR</span>
              </button>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  handleAttachByScanPayload(scanInput, true);
                }}
                className="flex-1 min-w-[180px] flex items-center gap-1.5"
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
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:outline-none focus:border-[#0F766E]"
                />
                {scanInput.trim() && (
                  <button
                    type="submit"
                    className="px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold cursor-pointer shrink-0"
                  >
                    Go
                  </button>
                )}
              </form>

              {canUseTopUp && (
                <button
                  type="button"
                  onClick={() => setShowWalkInModal(true)}
                  className="px-3 py-2.5 rounded-xl border border-[#99F6E4] bg-[#F0FDFA] hover:bg-[#CCFBF1] text-xs font-bold text-[#0F766E] inline-flex items-center gap-1.5 transition-colors cursor-pointer shrink-0"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  <span>Walk-In</span>
                </button>
              )}
            </div>

            {scanHint && <p className="text-xs text-[#0F766E] font-medium">{scanHint}</p>}

            {/* Quick inline active band selector (available to Counter/Admin; hidden for redeem-only field roles) */}
            {allowManualPick && showQuickPick && filteredQuickBands.length > 0 && (
              <div className="pt-2 border-t border-slate-100 flex flex-wrap gap-1.5">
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
                    className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:border-[#0F766E] hover:bg-[#F0FDFA] text-xs text-slate-800 transition-colors cursor-pointer tabular-nums"
                  >
                    <span className="font-mono font-bold text-[#0F766E]">
                      {getBandCodeForDoc(w)}
                    </span>{' '}
                    · {w.guestName || 'Guest'} ({getBandCoinBalance(w).toLocaleString()} Pts)
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Feedback Banner */}
      {feedback && (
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
              {feedback.detail && <p className="text-xs opacity-90 mt-0.5">{feedback.detail}</p>}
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
      )}

      {/* ================================================================= */}
      {/* VIEW A: POS (ADD-ON SALES)                                        */}
      {/* ================================================================= */}
      {activeView === 'pos' && canUsePos && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Product Catalog */}
          <div className="lg:col-span-8 space-y-3.5">
            <div className="bg-white border border-[#EBE9E2] rounded-2xl p-3 flex flex-col sm:flex-row sm:items-center gap-2.5">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="Search products or SKU..."
                  className="w-full pl-9 pr-3 py-2 text-sm border border-[#E5E3DC] rounded-xl bg-[#FAF9F6] focus:bg-white focus:outline-none focus:border-[#0F766E]"
                />
              </div>

              {!lockedRoleModule && (
                <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
                  <button
                    type="button"
                    onClick={() => setSelectedCategory('all')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold shrink-0 transition-colors cursor-pointer ${
                      selectedCategory === 'all'
                        ? 'bg-[#0F766E] text-white'
                        : 'bg-[#F3F2EE] text-slate-700 hover:bg-[#EAE8E1]'
                    }`}
                  >
                    All
                  </button>
                  {COUNTER_CATEGORY_MODULES.map((mod) => (
                    <button
                      key={mod.key}
                      type="button"
                      onClick={() => setSelectedCategory(mod.key)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold shrink-0 transition-colors cursor-pointer ${
                        selectedCategory === mod.key
                          ? 'bg-[#0F766E] text-white'
                          : 'bg-[#F3F2EE] text-slate-700 hover:bg-[#EAE8E1]'
                      }`}
                    >
                      {mod.label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {loadingProducts ? (
              <div className="bg-white border border-[#EBE9E2] rounded-2xl p-10 text-center text-sm text-slate-500">
                Loading products...
              </div>
            ) : visibleProducts.length === 0 ? (
              <div className="bg-white border border-[#EBE9E2] rounded-2xl p-10 text-center text-sm text-slate-500">
                No products found in this category.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {visibleProducts.map((prod) => {
                  const qty = cart[prod.id] || 0;
                  const iconKey = resolveItemIconKey(prod.iconKey, prod.name, prod.categoryKey);
                  const publishedPrice = Number(prod.publishedPrice || 0);
                  const pts = Number(prod.pointPrice || idrToNfcCoins(publishedPrice));
                  const modMeta = CATEGORY_MODULE_BY_KEY[prod.categoryKey];

                  return (
                    <div
                      key={prod.id}
                      className={`bg-white rounded-2xl border p-4 flex flex-col justify-between gap-3 transition-all ${
                        qty > 0
                          ? 'border-[#0F766E] ring-1 ring-[#0F766E]/20'
                          : 'border-[#EBE9E2] hover:border-slate-300'
                      }`}
                    >
                      <div className="flex items-start gap-3">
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
                          <span className="text-[11px] font-semibold text-slate-400 uppercase tracking-wide truncate block font-mono">
                            {modMeta.label} · {prod.sku}
                          </span>
                          <h3 className="text-sm font-bold text-slate-900 leading-snug mt-0.5">
                            {prod.name}
                          </h3>
                        </div>
                      </div>

                      <div className="pt-2.5 border-t border-[#F1EFEA] flex items-end justify-between gap-2">
                        <div className="tabular-nums">
                          <div className="text-base font-bold text-[#0F766E]">
                            {pts.toLocaleString()} Pts
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {formatIDR(publishedPrice)}/{prod.unitLabel || 'pax'}
                          </div>
                        </div>

                        {qty === 0 ? (
                          <button
                            type="button"
                            onClick={() => adjustQty(prod.id, 1)}
                            className="inline-flex items-center gap-1 px-3.5 py-2 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold transition-colors cursor-pointer shrink-0"
                          >
                            <Plus className="w-3.5 h-3.5" />
                            <span>Add</span>
                          </button>
                        ) : (
                          <div className="inline-flex items-center gap-1.5 bg-[#F3F2EE] rounded-xl p-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => adjustQty(prod.id, -1)}
                              className="w-7 h-7 rounded-lg bg-white border border-[#E5E3DC] flex items-center justify-center text-slate-700 hover:bg-slate-50 cursor-pointer"
                              aria-label="Decrease quantity"
                            >
                              <Minus className="w-3.5 h-3.5" />
                            </button>
                            <span className="w-6 text-center text-xs font-bold text-slate-900 tabular-nums">
                              {qty}
                            </span>
                            <button
                              type="button"
                              onClick={() => adjustQty(prod.id, 1)}
                              className="w-7 h-7 rounded-lg bg-[#0F766E] text-white flex items-center justify-center hover:bg-[#115E59] cursor-pointer"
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

          {/* Right Cart & Checkout */}
          <form
            onSubmit={handleCompletePosSale}
            className="lg:col-span-4 bg-white border border-[#EBE9E2] rounded-2xl p-5 space-y-4 lg:sticky lg:top-4"
          >
            <div className="flex items-center justify-between border-b border-[#F1EFEA] pb-3">
              <div className="flex items-center gap-2">
                <ShoppingCart className="w-4 h-4 text-[#0F766E]" />
                <h2 className="text-sm font-bold text-slate-900">
                  Order ({posTotals.totalItems})
                </h2>
              </div>
              {cartLines.length > 0 && (
                <button
                  type="button"
                  onClick={() => setCart({})}
                  className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-red-600 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Clear
                </button>
              )}
            </div>

            {/* Payment Tender */}
            <div className="grid grid-cols-2 gap-1.5">
              {(
                [
                  { id: 'band_points', label: 'Band Points', icon: Coins },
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
                    className={`flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-lg border text-xs font-semibold transition-colors cursor-pointer ${
                      active
                        ? 'bg-[#0F766E] border-[#0F766E] text-white'
                        : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5 shrink-0" />
                    <span>{opt.label}</span>
                  </button>
                );
              })}
            </div>

            {/* Shortfall inline helper */}
            {attachedBand && isBandPoints && pointShortfall > 0 && posTotals.totalPoints > 0 && (
              <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 flex items-center justify-between gap-2 text-xs text-amber-900">
                <span className="tabular-nums">
                  Need <strong>{pointShortfall.toLocaleString()} Pts</strong> more
                </span>
                {canUseTopUp && (
                  <button
                    type="button"
                    onClick={() => {
                      setTopUpPointsInput(String(pointShortfall));
                      setActiveTab('topup');
                    }}
                    className="px-2.5 py-1 rounded-lg bg-amber-700 hover:bg-amber-800 text-white font-bold cursor-pointer shrink-0"
                  >
                    Top Up
                  </button>
                )}
              </div>
            )}

            {/* Cart Lines */}
            {cartLines.length === 0 ? (
              <div className="py-5 text-center text-xs text-slate-400">
                Tap products on the left to build an order.
              </div>
            ) : (
              <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                {cartLines.map(({ product, qty }) => {
                  const unitPrice = Number(product.publishedPrice || 0);
                  const unitPts = Number(product.pointPrice || idrToNfcCoins(unitPrice));
                  return (
                    <div
                      key={product.id}
                      className="flex items-center justify-between gap-2 text-xs pb-2 border-b border-[#F5F4F0] last:border-0"
                    >
                      <div className="min-w-0">
                        <p className="font-semibold text-slate-900 truncate">{product.name}</p>
                        <p className="text-slate-500 tabular-nums">
                          {qty} × {isBandPoints ? `${unitPts.toLocaleString()} Pts` : formatIDR(unitPrice)}
                        </p>
                      </div>
                      <span className="font-bold text-[#0F766E] tabular-nums shrink-0">
                        {isBandPoints
                          ? `${(unitPts * qty).toLocaleString()} Pts`
                          : formatIDR(unitPrice * qty)}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Instant Redeem Toggle */}
            <label className="flex items-start gap-2.5 p-3 rounded-xl border border-slate-200 bg-slate-50/70 cursor-pointer select-none">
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
                <div className="text-xs font-semibold text-slate-900 flex items-center gap-1.5">
                  <Zap className="w-3.5 h-3.5 text-[#0F766E]" />
                  <span>Deliver &amp; Redeem Now</span>
                </div>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  {instantRedeem
                    ? 'Redeems immediately (Restaurant / Bar).'
                    : 'Queues on band for field staff redemption (no rewrite).'}
                </p>
              </div>
            </label>

            {/* Total + Confirm */}
            <div className="pt-3 border-t border-[#EBE9E2] space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-500">Total</span>
                <div className="text-right tabular-nums">
                  <div className="text-lg font-bold text-[#0F766E]">
                    {isBandPoints
                      ? `${posTotals.totalPoints.toLocaleString()} Pts`
                      : formatIDR(posTotals.totalIdr)}
                  </div>
                  <div className="text-[11px] text-slate-500">
                    {isBandPoints
                      ? formatIDR(posTotals.totalIdr)
                      : POS_PAYMENT_TENDER_LABELS[paymentTender]}
                  </div>
                </div>
              </div>

              <button
                type="submit"
                disabled={!canSubmitPos}
                className="w-full py-3 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-sm font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
              >
                {submittingPos ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin" />
                    <span>Processing...</span>
                  </>
                ) : !attachedBand ? (
                  <>
                    <ScanLine className="w-4 h-4" />
                    <span>Scan Band Above to Checkout</span>
                  </>
                ) : instantRedeem ? (
                  <>
                    <Zap className="w-4 h-4" />
                    <span>Confirm &amp; Redeem Now</span>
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
        </div>
      )}

      {/* ================================================================= */}
      {/* VIEW B: COUNTER TOP UP                                            */}
      {/* ================================================================= */}
      {activeView === 'topup' && canUseTopUp && (
        <form
          onSubmit={handleConfirmTopUp}
          className="max-w-2xl mx-auto bg-white border border-[#EBE9E2] rounded-2xl p-6 space-y-5"
        >
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-lg font-bold text-slate-900">Top Up Point</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                1 Pt = Rp 1.000 · Recorded as Prepaid Deposit (no band rewrite).
              </p>
            </div>
            {attachedBand && (
              <div className="text-right tabular-nums">
                <div className="text-[11px] text-slate-500">After Top-Up</div>
                <div className="text-base font-bold text-[#0F766E]">
                  {(bandPointsBalance + parsedTopUpPoints).toLocaleString()} Pts
                </div>
              </div>
            )}
          </div>

          {/* Preset Points */}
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
                  <div className="text-sm font-bold">{preset.toLocaleString()} Pts</div>
                  <div className={`text-[11px] mt-0.5 ${active ? 'text-teal-100' : 'text-slate-500'}`}>
                    {formatIDR(preset * NFC_COIN_VALUE_IDR)}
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
                    Change: <strong className="text-[#0F766E]">{formatIDR(changeDueIdr)}</strong>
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
                  Confirm Top Up +{parsedTopUpPoints.toLocaleString()} Pts ({formatIDR(topUpAmountIdr)})
                </span>
              </>
            )}
          </button>
        </form>
      )}

      {/* ================================================================= */}
      {/* VIEW C: 1-TAP REDEEM                                              */}
      {/* ================================================================= */}
      {activeView === 'redeem' && (
        <div className="max-w-2xl mx-auto">
          {!attachedBand ? (
            <div className="bg-white border border-[#EBE9E2] rounded-3xl p-10 text-center space-y-5">
              <button
                type="button"
                onClick={handleOneClickScan}
                className="w-40 h-40 rounded-full bg-[#0F766E] hover:bg-[#115E59] text-white mx-auto flex flex-col items-center justify-center gap-2 shadow-lg shadow-teal-900/15 transition-all cursor-pointer active:scale-95"
              >
                <ScanLine className="w-10 h-10" />
                <span className="text-sm font-bold">
                  {scanner.status === 'tap_to_arm' ? 'Enable NFC' : 'Tap to Scan'}
                </span>
              </button>
              <div className="space-y-1">
                <h2 className="text-lg font-bold text-slate-900">Ready to Redeem</h2>
                <p className="text-xs text-slate-500">
                  Hold guest wristband to your NFC phone or USB reader — items appear immediately.
                </p>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              {/* Unredeemed Items */}
              <div className="bg-white border border-[#EBE9E2] rounded-2xl overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
                  <div>
                    <h2 className="text-sm font-bold text-slate-900">
                      Ready to Redeem ({unredeemedItems.length})
                    </h2>
                    {resolvedPackage.packageTitle && (
                      <p className="text-xs text-slate-500 mt-0.5">
                        {resolvedPackage.packageTitle}
                      </p>
                    )}
                  </div>
                  {canUsePos && (
                    <button
                      type="button"
                      onClick={() => setActiveTab('pos')}
                      className="text-xs font-bold text-[#0F766E] hover:underline cursor-pointer"
                    >
                      + Buy Add-On
                    </button>
                  )}
                </div>

                {unredeemedItems.length === 0 ? (
                  <div className="p-8 text-center space-y-1">
                    <CheckCircle2 className="w-8 h-8 text-emerald-600 mx-auto" />
                    <p className="text-sm font-bold text-slate-900">All items redeemed</p>
                    <p className="text-xs text-slate-500">
                      {canUsePos
                        ? 'Need an extra activity or meal? Tap POS to add it live.'
                        : 'Tap Next Guest above to scan the next wristband.'}
                    </p>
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
                                {CATEGORY_MODULE_BY_KEY[item.categoryKey]?.label || item.category}
                              </div>
                            </div>
                          </div>

                          <button
                            type="button"
                            disabled={Boolean(redeemingItemId)}
                            onClick={() => handleRedeemItem(item)}
                            className="px-4 py-2 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 shrink-0"
                          >
                            {isBusy ? (
                              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Check className="w-3.5 h-3.5" />
                            )}
                            <span>{isBusy ? 'Saving...' : 'Redeem'}</span>
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Already Redeemed Items */}
              {redeemedItems.length > 0 && (
                <div className="bg-white border border-[#EBE9E2] rounded-2xl overflow-hidden">
                  <div className="px-5 py-3 border-b border-slate-100 text-xs font-bold text-slate-500 uppercase tracking-wide">
                    Redeemed ({redeemedItems.length})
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
        </div>
      )}

      {/* ================================================================= */}
      {/* STICKY 3-ICON BOTTOM DOCK (STANDALONE /redeem PWA MODE)           */}
      {/* ================================================================= */}
      {mobileBottomDock && menuTabs.length > 1 && (
        <nav
          aria-label="Station Navigation"
          className="fixed bottom-3 left-3 right-3 sm:left-1/2 sm:-translate-x-1/2 sm:w-full sm:max-w-sm z-40 pb-[env(safe-area-inset-bottom)]"
        >
          <div
            className={`bg-[#0F172A]/95 backdrop-blur-md text-white rounded-2xl shadow-xl shadow-slate-950/25 border border-white/10 p-1.5 grid gap-1 ${
              menuTabs.length === 3 ? 'grid-cols-3' : 'grid-cols-2'
            }`}
          >
            {menuTabs.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeView === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`relative min-h-[48px] rounded-xl flex flex-col items-center justify-center gap-1 transition-all cursor-pointer ${
                    isActive
                      ? 'bg-[#0F766E] text-white'
                      : 'text-slate-300 hover:text-white hover:bg-white/10'
                  }`}
                >
                  <div className="relative">
                    <Icon className="w-[19px] h-[19px]" />
                    {tab.badge && (
                      <span className="absolute -top-1.5 -right-3 min-w-[16px] h-[16px] px-1 rounded-full text-[10px] font-bold flex items-center justify-center tabular-nums bg-amber-400 text-[#0F172A]">
                        {tab.badge}
                      </span>
                    )}
                  </div>
                  <span className="text-[11px] font-semibold tracking-tight leading-none">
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
    </div>
  );
}
