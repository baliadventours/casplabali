import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  GoogleAuthProvider,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
} from 'firebase/auth';
import {
  addDoc,
  arrayUnion,
  collection,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  updateDoc,
} from 'firebase/firestore';
import {
  AlertTriangle,
  ArrowRight,
  Camera,
  Check,
  CheckCircle2,
  Chrome,
  Coins,
  Eye,
  EyeOff,
  LayoutDashboard,
  Loader2,
  Lock,
  LogOut,
  Mail,
  Menu,
  Receipt,
  RefreshCw,
  RotateCcw,
  ScanLine,
  Share2,
  Smartphone,
  Store,
  Wallet,
  X,
} from 'lucide-react';
import { auth, db } from '../lib/firebase';
import { useAuth } from '../lib/AuthContext';
import { useSettings } from '../lib/SettingsContext';
import { Booking } from '../types';
import {
  getRoleDisplayLabel,
  isManagerOrBoss,
  isRedeemOnlyStaffRole,
  NormalizedRole,
  normalizeRole,
  requiresPhysicalScanToRedeem,
} from '../lib/rbac';
import {
  canUseRedeemPosPwa,
  formatAuthErrorMessage,
  resolveRoleDestination,
  syncSignedInUserProfile,
} from '../lib/authRedirect';
import {
  CATEGORY_MODULE_BY_KEY,
  CATEGORY_MODULE_BY_ROLE,
  CategoryModuleKey,
  CategoryProductDoc,
  COUNTER_CATEGORY_MODULES,
  ItemIconKey,
  resolveEntitlementCategoryKey,
  resolveItemIconKey,
} from '../lib/categoryModules';
import { ItemDomainIcon } from '../components/Admin/CategoryModuleHub';
import {
  attachHidKeyboardScanner,
  detectDeviceNfcCapabilities,
  parseNdefReadingEvent,
  parsePhysicalBandId,
  physicalIdsMatch,
} from '../lib/nfcEngine';
import { CASPLA_V31_PARSED_IMPORT } from '../lib/casplaPdfCatalogData';
import { resolveDivisionFromCategory } from '../lib/erpBlueprintEngine';
import {
  AgentDirectoryEntry,
  recognizeItemRedemptionFinalRevenue,
  resolveBandAgentAttribution,
} from '../lib/posAddonEngine';
import { recognizeBookingRevenueOnRedeem, RfidEntitlementItem } from '../plugins/PluginContext';
import {
  formatBandBookingCode,
  getBandBookingId,
  getBandCoinBalance,
  playNfcBeep,
  StoredWristbandDoc,
  useLiveNfcCatalog,
  useRegisteredBandInventory,
} from '../components/Admin/nfcHubHelpers';
import { PWAInstallButton } from '../components/PWAInstallButton';
import RedeemPosCatalogView, { CompletedReceipt } from '../components/RedeemPwa/RedeemPosCatalogView';
import RedeemTopUpTab from '../components/RedeemPwa/RedeemTopUpTab';

type PwaTabId = 'pos' | 'redeem' | 'topup' | 'activity';

interface MobileRedeemItem {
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

interface RecentPosOrderDoc {
  id: string;
  orderRef?: string;
  customerName?: string;
  paymentMethod?: string;
  totalAmount?: number;
  totalItems?: number;
  totalUnits?: number;
  redeemedUnits?: number;
  recognizedRevenueIDR?: number;
  revenueStatus?: 'unearned' | 'partial_redeemed' | 'redeemed';
  agentName?: string;
  totalCommissionIDR?: number;
  items?: Array<{ productId?: string; name?: string; qty?: number; subtotal?: number }>;
  createdAt?: string;
}

interface RecentRfidLogDoc {
  id: string;
  bandCode?: string;
  guestName?: string;
  action?: string;
  location?: string;
  timestamp?: string;
  amount?: number;
  operatorEmail?: string;
}

const formatIDR = (val: number) =>
  `Rp ${Math.round(Number(val || 0)).toLocaleString('id-ID')}`;

function getBandCodeForDoc(w: StoredWristbandDoc): string {
  if (w.bandCode) return w.bandCode;
  const suffix = w.bandSuffix || 'A1';
  return formatBandBookingCode(w.bookingId || 'CASPLA', suffix);
}

function getBandBookingIdForDoc(w: StoredWristbandDoc): string {
  if (w.bandBookingId) return w.bandBookingId;
  const suffix = w.bandSuffix || 'A1';
  return getBandBookingId(w.bookingId || 'CASPLA', suffix);
}

function parseInitialTab(param: string | null): PwaTabId | null {
  if (param === 'pos' || param === 'redeem' || param === 'topup' || param === 'activity') {
    return param;
  }
  return null;
}

export default function MobileBandReader() {
  const { user, profile, loading } = useAuth();
  const { settings } = useSettings();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { bands: registeredBands } = useRegisteredBandInventory();
  const { products: legacyCatalogProducts } = useLiveNfcCatalog();
  const deviceCaps = useMemo(() => detectDeviceNfcCapabilities(), []);

  // Auth form state
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [redirectingNotice, setRedirectingNotice] = useState<string | null>(null);

  // Active PWA tab & UI chrome
  const urlTab = parseInitialTab(searchParams.get('tab'));
  const [activeTab, setActiveTab] = useState<PwaTabId>(urlTab || 'pos');
  const [hasInitializedRoleTab, setHasInitializedRoleTab] = useState(Boolean(urlTab));
  const [cartSummary, setCartSummary] = useState({ itemCount: 0, totalIdr: 0 });
  const [showAccountSheet, setShowAccountSheet] = useState(false);
  const [shareToast, setShareToast] = useState<string | null>(null);

  // Live Firestore collections
  const [wristbands, setWristbands] = useState<StoredWristbandDoc[]>([]);
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [agents, setAgents] = useState<AgentDirectoryEntry[]>([]);
  const [categoryProducts, setCategoryProducts] = useState<CategoryProductDoc[]>([]);
  const [recentPosOrders, setRecentPosOrders] = useState<RecentPosOrderDoc[]>([]);
  const [recentRfidLogs, setRecentRfidLogs] = useState<RecentRfidLogDoc[]>([]);
  const [topUpPrefillPoints, setTopUpPrefillPoints] = useState<number | null>(null);

  // Counter scope & scan state
  const [managerCategoryFilter, setManagerCategoryFilter] = useState<'ALL' | CategoryModuleKey>('ALL');
  const [scanInput, setScanInput] = useState('');
  const [attachedBandDocId, setAttachedBandDocId] = useState<string | null>(null);
  const [verifiedByPhysicalScan, setVerifiedByPhysicalScan] = useState(false);
  const [isWebNfcScanning, setIsWebNfcScanning] = useState(false);
  const [showQrModal, setShowQrModal] = useState(false);
  const [qrCameraError, setQrCameraError] = useState<string | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [scanHint, setScanHint] = useState<string | null>(null);
  const [processingId, setProcessingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    title: string;
    detail?: string;
  } | null>(null);

  const scanInputRef = useRef<HTMLInputElement | null>(null);
  const webNfcAbortRef = useRef<AbortController | null>(null);
  const qrVideoRef = useRef<HTMLVideoElement | null>(null);
  const qrStreamRef = useRef<MediaStream | null>(null);

  const effectiveRole: NormalizedRole = normalizeRole(profile?.role, user?.email);
  const isRedeemOnly = isRedeemOnlyStaffRole(effectiveRole, user?.email);
  const canUseTopUpTab = !isRedeemOnly && effectiveRole !== 'fnb_staff';
  const isStationAuthorized = Boolean(user && canUseRedeemPosPwa(profile?.role, user.email));
  const canSwitchCounter = !isRedeemOnly && isManagerOrBoss(effectiveRole, user?.email);
  const enforcePhysicalScanOnly = useMemo(
    () => requiresPhysicalScanToRedeem(effectiveRole, user?.email),
    [effectiveRole, user?.email]
  );

  // Swap <link rel="manifest"> dynamically so /redeem is always directly installable as standalone PWA
  useEffect(() => {
    const prevTitle = document.title;
    document.title = 'Caspla Redeem & POS';

    let manifestLink = document.querySelector('link[rel="manifest"]') as HTMLLinkElement | null;
    const prevHref = manifestLink?.getAttribute('href') || null;
    let createdLink = false;

    if (!manifestLink) {
      manifestLink = document.createElement('link');
      manifestLink.rel = 'manifest';
      document.head.appendChild(manifestLink);
      createdLink = true;
    }
    manifestLink.href = '/redeem-manifest.webmanifest';

    const appleTitle = document.querySelector('meta[name="apple-mobile-web-app-title"]');
    const prevAppleTitle = appleTitle?.getAttribute('content') || null;
    if (appleTitle) appleTitle.setAttribute('content', 'Caspla POS');

    return () => {
      document.title = prevTitle;
      if (createdLink && manifestLink?.parentNode) {
        manifestLink.parentNode.removeChild(manifestLink);
      } else if (manifestLink && prevHref) {
        manifestLink.setAttribute('href', prevHref);
      }
      if (appleTitle && prevAppleTitle) {
        appleTitle.setAttribute('content', prevAppleTitle);
      }
    };
  }, []);

  // Auto-redirect signed-in users whose associated account role belongs outside the Redeem/POS station
  useEffect(() => {
    if (loading || !user || authBusy) return;
    if (isStationAuthorized) {
      setRedirectingNotice(null);
      return;
    }
    // Wait briefly if profile doc is still hydrating for non-master email
    if (!profile && !canUseRedeemPosPwa(undefined, user.email)) {
      const dest = resolveRoleDestination({
        role: 'customer',
        email: user.email,
        origin: 'redeem',
      });
      setRedirectingNotice(`Redirecting to your account workspace...`);
      const timer = setTimeout(() => {
        navigate(dest, { replace: true });
      }, 650);
      return () => clearTimeout(timer);
    }

    const dest = resolveRoleDestination({
      role: profile?.role,
      email: user.email,
      origin: 'redeem',
    });
    const roleLabel = getRoleDisplayLabel(profile?.role, user.email);
    setRedirectingNotice(`Signed in as ${roleLabel}. Opening your workspace...`);
    const timer = setTimeout(() => {
      navigate(dest, { replace: true });
    }, 600);
    return () => clearTimeout(timer);
  }, [loading, user, profile, isStationAuthorized, authBusy, navigate]);

  // Strictly lock Redeem-Only division staff to the 'redeem' screen (ignore ?tab=pos/topup/activity)
  useEffect(() => {
    if (!isStationAuthorized) return;
    if (isRedeemOnly) {
      if (activeTab !== 'redeem') {
        setActiveTab('redeem');
      }
      if (searchParams.get('tab') && searchParams.get('tab') !== 'redeem') {
        const next = new URLSearchParams(searchParams);
        next.delete('tab');
        setSearchParams(next, { replace: true });
      }
      if (!hasInitializedRoleTab) setHasInitializedRoleTab(true);
      return;
    }

    if (!canUseTopUpTab && activeTab === 'topup') {
      setActiveTab('pos');
    }

    if (hasInitializedRoleTab) return;
    if (effectiveRole === 'counter' || effectiveRole === 'fnb_staff') {
      setActiveTab('pos');
    } else {
      setActiveTab('pos');
    }
    setHasInitializedRoleTab(true);
  }, [
    isStationAuthorized,
    isRedeemOnly,
    canUseTopUpTab,
    activeTab,
    effectiveRole,
    hasInitializedRoleTab,
    searchParams,
    setSearchParams,
  ]);

  // Sync tab selection to URL query cleanly (blocked to 'redeem' for Redeem-Only staff)
  const selectTab = useCallback(
    (tab: PwaTabId) => {
      const safeTab: PwaTabId = isRedeemOnly
        ? 'redeem'
        : !canUseTopUpTab && tab === 'topup'
        ? 'pos'
        : tab;
      setActiveTab(safeTab);
      const next = new URLSearchParams(searchParams);
      if (isRedeemOnly) {
        next.delete('tab');
      } else {
        next.set('tab', safeTab);
      }
      setSearchParams(next, { replace: true });
    },
    [isRedeemOnly, canUseTopUpTab, searchParams, setSearchParams]
  );

  // Strict counter scope from user role (e.g. watersport_staff -> watersport only, fnb_staff -> fnb only)
  const fixedRoleCategoryModule = useMemo(() => {
    return CATEGORY_MODULE_BY_ROLE[effectiveRole as keyof typeof CATEGORY_MODULE_BY_ROLE] || null;
  }, [effectiveRole]);

  const activeCounterFilter: CategoryModuleKey | null = useMemo(() => {
    if (fixedRoleCategoryModule) return fixedRoleCategoryModule.key;
    if (canSwitchCounter && managerCategoryFilter !== 'ALL') return managerCategoryFilter;
    return null;
  }, [fixedRoleCategoryModule, canSwitchCounter, managerCategoryFilter]);

  const activeCounterLabel = useMemo(() => {
    if (fixedRoleCategoryModule) return fixedRoleCategoryModule.label;
    if (activeCounterFilter) return CATEGORY_MODULE_BY_KEY[activeCounterFilter].label;
    return getRoleDisplayLabel(effectiveRole, user?.email);
  }, [fixedRoleCategoryModule, activeCounterFilter, effectiveRole, user?.email]);

  // Live Firestore subscriptions when signed in as station/POS staff
  useEffect(() => {
    if (!isStationAuthorized) return;

    const unsubBands = onSnapshot(
      query(collection(db, 'rfid_wristbands'), orderBy('updatedAt', 'desc'), limit(1200)),
      (snap) => {
        setWristbands(
          snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as StoredWristbandDoc))
        );
      },
      () => {
        onSnapshot(
          query(collection(db, 'rfid_wristbands'), limit(1200)),
          (snap) => {
            setWristbands(
              snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as StoredWristbandDoc))
            );
          },
          () => {}
        );
      }
    );

    const unsubBookings = onSnapshot(
      query(collection(db, 'bookings'), orderBy('createdAt', 'desc'), limit(600)),
      (snap) => {
        setBookings(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as Booking)));
      },
      () => {
        onSnapshot(
          query(collection(db, 'bookings'), limit(600)),
          (snap) => {
            setBookings(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as Booking)));
          },
          () => {}
        );
      }
    );

    const unsubProducts = onSnapshot(
      query(collection(db, 'category_products'), limit(300)),
      (snap) => {
        const docs = snap.docs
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
        setCategoryProducts(docs);
      },
      () => {}
    );

    const unsubPosOrders = onSnapshot(
      query(collection(db, 'pos_orders'), orderBy('createdAt', 'desc'), limit(50)),
      (snap) => {
        setRecentPosOrders(
          snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as RecentPosOrderDoc))
        );
      },
      () => {
        onSnapshot(
          query(collection(db, 'pos_orders'), limit(50)),
          (snap) => {
            setRecentPosOrders(
              snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as RecentPosOrderDoc))
            );
          },
          () => {}
        );
      }
    );

    const unsubLogs = onSnapshot(
      query(collection(db, 'rfid_logs'), orderBy('timestamp', 'desc'), limit(50)),
      (snap) => {
        setRecentRfidLogs(
          snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as RecentRfidLogDoc))
        );
      },
      () => {
        onSnapshot(
          query(collection(db, 'rfid_logs'), limit(50)),
          (snap) => {
            setRecentRfidLogs(
              snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as RecentRfidLogDoc))
            );
          },
          () => {}
        );
      }
    );

    const unsubAgents = onSnapshot(
      query(collection(db, 'agents'), limit(200)),
      (snap) => {
        setAgents(
          snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as AgentDirectoryEntry))
        );
      },
      () => {}
    );

    return () => {
      unsubBands();
      unsubBookings();
      unsubProducts();
      unsubPosOrders();
      unsubLogs();
      unsubAgents();
    };
  }, [isStationAuthorized]);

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
      if (webNfcAbortRef.current) webNfcAbortRef.current.abort();
      if (qrStreamRef.current) {
        qrStreamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

  // Share direct /redeem PWA link
  const handleShareRedeemPwa = async () => {
    const shareUrl = `${window.location.origin}/redeem`;
    const shareData = {
      title: 'Caspla Redeem & POS',
      text: 'Open or install the Caspla Redeem Station & Cashier POS app:',
      url: shareUrl,
    };

    try {
      if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
        await navigator.share(shareData);
        setShareToast('Shared /redeem PWA link');
      } else if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(shareUrl);
        setShareToast('Copied /redeem link to clipboard');
      } else {
        setShareToast(shareUrl);
      }
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        try {
          await navigator.clipboard?.writeText(shareUrl);
          setShareToast('Copied /redeem link to clipboard');
        } catch {
          setShareToast('Share URL: /redeem');
        }
      }
    }
    setTimeout(() => setShareToast(null), 2800);
  };

  // Auth handlers with automatic role-based routing
  const finishRedeemAuth = async (params: {
    uid: string;
    email?: string | null;
    displayName?: string | null;
    photoURL?: string | null;
  }) => {
    const synced = await syncSignedInUserProfile(params);
    const dest = resolveRoleDestination({
      role: synced.role,
      email: params.email,
      origin: 'redeem',
    });
    if (!canUseRedeemPosPwa(synced.role, params.email)) {
      const roleLabel = getRoleDisplayLabel(synced.role, params.email);
      setRedirectingNotice(`Signed in as ${roleLabel}. Redirecting to your workspace...`);
      navigate(dest, { replace: true });
    } else if (dest.includes('tab=pos')) {
      setActiveTab('pos');
      setHasInitializedRoleTab(true);
    }
  };

  const handleEmailSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthBusy(true);
    setAuthError(null);
    try {
      const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
      await finishRedeemAuth({
        uid: cred.user.uid,
        email: cred.user.email,
        displayName: cred.user.displayName,
        photoURL: cred.user.photoURL,
      });
    } catch (err: any) {
      setAuthError(formatAuthErrorMessage(err));
    } finally {
      setAuthBusy(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setAuthBusy(true);
    setAuthError(null);
    try {
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });
      const cred = await signInWithPopup(auth, provider);
      await finishRedeemAuth({
        uid: cred.user.uid,
        email: cred.user.email,
        displayName: cred.user.displayName,
        photoURL: cred.user.photoURL,
      });
    } catch (err: any) {
      setAuthError(formatAuthErrorMessage(err));
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSignOut = async () => {
    setShowAccountSheet(false);
    setAttachedBandDocId(null);
    setVerifiedByPhysicalScan(false);
    setFeedback(null);
    setScanError(null);
    setRedirectingNotice(null);
    setHasInitializedRoleTab(false);
    await signOut(auth);
  };

  // Resolve active scanned band & parent booking
  const attachedBand = useMemo(() => {
    if (!attachedBandDocId) return null;
    if (enforcePhysicalScanOnly && !verifiedByPhysicalScan) return null;
    return wristbands.find((w) => w.id === attachedBandDocId) || null;
  }, [attachedBandDocId, wristbands, enforcePhysicalScanOnly, verifiedByPhysicalScan]);

  const attachedBooking = useMemo(() => {
    if (!attachedBand) return null;
    return bookings.find((b) => b.id === attachedBand.bookingId) || null;
  }, [attachedBand, bookings]);

  const resolvedAgent = useMemo(
    () => resolveBandAgentAttribution(attachedBand, attachedBooking, agents),
    [attachedBand, attachedBooking, agents]
  );

  const readyBandIds = useMemo(
    () => registeredBands.filter((b) => b.condition === 'active' || !b.condition).map((b) => b.bandId),
    [registeredBands]
  );

  // Resolve bundled package items AND POS add-on items for Redeem tab (always merged, never clobbering each other)
  const resolvedPackage = useMemo(() => {
    if (!attachedBand) {
      return { packageTitle: '', allItems: [] as MobileRedeemItem[] };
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

    const matchedCategoryProduct = categoryProducts.find(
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

    const items: MobileRedeemItem[] = [];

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
        const safeCat: MobileRedeemItem['category'] =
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
            : resolveEntitlementCategoryKey({
                name: d.label,
                category: d.category,
              });
        const isRedeemed = isDepart
          ? coarseRedeemed || attachedBand.fastboatDepartStatus === 'redeemed'
          : isReturn
          ? coarseRedeemed || attachedBand.fastboatReturnStatus === 'redeemed'
          : coarseRedeemed;

        const rawCat = CATEGORY_MODULE_BY_KEY[cKey].checkpointCategory;
        const safeCat: MobileRedeemItem['category'] =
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

    // Always append POS Add-On entitlements purchased on-site with wristband points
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
  }, [attachedBand, attachedBooking, categoryProducts]);

  const visibleItems = useMemo(() => {
    if (!activeCounterFilter) return resolvedPackage.allItems;
    return resolvedPackage.allItems.filter((item) => item.categoryKey === activeCounterFilter);
  }, [resolvedPackage.allItems, activeCounterFilter]);

  const hiddenOtherItemsCount = Math.max(
    0,
    resolvedPackage.allItems.length - visibleItems.length
  );
  const redeemedVisibleCount = visibleItems.filter((i) => i.isRedeemed).length;
  const allVisibleRedeemed =
    visibleItems.length > 0 && redeemedVisibleCount >= visibleItems.length;

  // Match scanned UID / QR / Band Code to wristband
  const handleAttachByScanPayload = useCallback(
    (rawPayload: string) => {
      const trimmed = rawPayload.trim();
      if (!trimmed) return;
      setScanError(null);
      setScanHint(null);
      setFeedback(null);

      let searchToken = trimmed;
      if (/^https?:\/\//i.test(trimmed) || trimmed.includes('band=') || trimmed.includes('bid=')) {
        try {
          const parsedUrl = new URL(
            trimmed.startsWith('http') ? trimmed : `https://caspla.local/?${trimmed}`
          );
          searchToken =
            parsedUrl.searchParams.get('band') ||
            parsedUrl.searchParams.get('bbid') ||
            parsedUrl.searchParams.get('uid') ||
            parsedUrl.searchParams.get('bid') ||
            trimmed;
        } catch {
          searchToken = trimmed;
        }
      }

      const parsedPhysical = parsePhysicalBandId(searchToken);
      const upperRaw = searchToken.toUpperCase();

      let matched = wristbands.find((w) => {
        if (!w.uid) return false;
        return (
          w.uid.trim().toUpperCase() === upperRaw ||
          physicalIdsMatch(w.uid, searchToken) ||
          (parsedPhysical.canonical && physicalIdsMatch(w.uid, parsedPhysical.canonical))
        );
      });

      if (!matched) {
        const cleanInput = upperRaw.replace(/^#/, '');
        matched = wristbands.find((w) => {
          const code = getBandCodeForDoc(w).toUpperCase().replace(/^#/, '');
          const bbid = getBandBookingIdForDoc(w).toUpperCase();
          return (
            w.id.toUpperCase() === cleanInput ||
            code === cleanInput ||
            bbid === cleanInput
          );
        });
      }

      if (!matched && parsedPhysical.chipUid) {
        const reg = registeredBands.find(
          (b) =>
            physicalIdsMatch(b.bandId, searchToken) ||
            b.chipUid.toUpperCase() === parsedPhysical.chipUid.toUpperCase()
        );
        if (reg?.lastBandBookingId) {
          matched = wristbands.find(
            (w) =>
              w.id === `rfid_${reg.lastBandBookingId}` ||
              getBandBookingIdForDoc(w) === reg.lastBandBookingId
          );
        }
      }

      if (!matched) {
        playNfcBeep('err', true);
        setScanError(`No active wristband found for "${searchToken}".`);
        return;
      }

      if (matched.status === 'returned') {
        playNfcBeep('err', true);
        setScanError(`Band ${getBandCodeForDoc(matched)} has already been returned & cleared.`);
        return;
      }

      playNfcBeep('ok', true);
      setAttachedBandDocId(matched.id);
      setVerifiedByPhysicalScan(true);
      setScanInput('');
    },
    [wristbands, registeredBands]
  );

  // Global USB HID keyboard wedge listener
  useEffect(() => {
    if (!isStationAuthorized) return;
    return attachHidKeyboardScanner({
      onScan: (code) => {
        handleAttachByScanPayload(code);
      },
    });
  }, [isStationAuthorized, handleAttachByScanPayload]);

  const handleTapNfcButton = async () => {
    setScanError(null);
    setScanHint(null);

    if (!deviceCaps.supportsWebNfc || typeof (window as any).NDEFReader === 'undefined') {
      scanInputRef.current?.focus();
      setScanHint('Hold band to your USB reader or enter the Band Code below.');
      return;
    }

    try {
      setIsWebNfcScanning(true);
      const controller = new AbortController();
      webNfcAbortRef.current = controller;
      const NDEFReaderCtor = (window as any).NDEFReader;
      const reader = new NDEFReaderCtor();
      await reader.scan({ signal: controller.signal });
      reader.onreading = (event: any) => {
        const parsed = parseNdefReadingEvent(event);
        controller.abort();
        setIsWebNfcScanning(false);
        const candidate =
          parsed.casplaMeta?.bandBookingId || parsed.casplaMeta?.uid || parsed.uid;
        if (candidate) {
          handleAttachByScanPayload(candidate);
        }
      };
      reader.onreadingerror = () => {
        setIsWebNfcScanning(false);
        setScanError('Could not read NFC band. Hold steady near back of phone.');
      };
    } catch (err: any) {
      setIsWebNfcScanning(false);
      if (err?.name !== 'AbortError') {
        scanInputRef.current?.focus();
        setScanHint('Tap wristband on USB reader or enter Band UID / #Code.');
      }
    }
  };

  const handleOpenQrCamera = async () => {
    setShowQrModal(true);
    setQrCameraError(null);
    if (!deviceCaps.supportsCameraQr) {
      setQrCameraError('Camera unavailable in this browser. Enter Band Code manually.');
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
              handleAttachByScanPayload(code);
              return;
            }
          } catch {
            // frame skip
          }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      } else {
        setQrCameraError('Point your native Camera app at the QR pass or enter the code.');
      }
    } catch (err: any) {
      setQrCameraError(err?.message || 'Camera permission denied.');
    }
  };

  const handleScanNext = () => {
    setAttachedBandDocId(null);
    setVerifiedByPhysicalScan(false);
    setScanError(null);
    setScanHint(null);
    setFeedback(null);
    setTimeout(() => scanInputRef.current?.focus(), 60);
  };

  // ONE-TAP AUTO-CONFIRM REDEEM + FULL SYSTEM SYNC
  const handleAutoConfirmRedeem = async (item: MobileRedeemItem) => {
    if (!attachedBand || item.isRedeemed || processingId) return;
    if (enforcePhysicalScanOnly && !verifiedByPhysicalScan) {
      setScanError('Scan customer wristband first.');
      return;
    }

    setProcessingId(item.id);
    setFeedback(null);
    const nowIso = new Date().toISOString();
    const staffEmail = auth.currentUser?.email || profile?.email || 'mobile-staff';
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
          id: `mob_redeem_${Date.now()}`,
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

      const matchedProd = categoryProducts.find(
        (cp) =>
          cp.redeemLabel?.toLowerCase() === item.label.toLowerCase() ||
          cp.name.toLowerCase() === item.label.toLowerCase()
      );
      const bookingTotal = Number(attachedBooking?.totalAmount || 0);
      const paxCount = Math.max(
        1,
        Number(attachedBooking?.participants?.adults || 0) +
          Number(attachedBooking?.participants?.children || 0)
      );
      const perBandValue = bookingTotal > 0 ? bookingTotal / paxCount : 0;
      const packageItemCount = Math.max(
        1,
        resolvedPackage.allItems.filter((i) => i.source !== 'pos_addon').length
      );
      // Bundled package items carry 0 independent item price (full package price is recorded once on the booking)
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
      });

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

      // Stage 3 Accounting: Log NFC tap; only standalone POS Add-Ons post independent per-item revenue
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
        // Non-blocking departmental ledger sync
      }

      playNfcBeep('ok', true);
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(40);
      }

      setFeedback({
        type: 'success',
        title: `Redeemed: ${item.label}`,
        detail:
          item.source === 'pos_addon'
            ? `${attachedBand.guestName || 'Guest'} (${bandCode}) · POS Add-On Redeemed${
                allocatedRevenue > 0 ? ` (${formatIDR(allocatedRevenue)})` : ''
              }`
            : `${attachedBand.guestName || 'Guest'} (${bandCode}) · Package Entitlement Redeemed`,
      });
    } catch (err: any) {
      playNfcBeep('err', true);
      setFeedback({
        type: 'error',
        title: 'Redemption Failed',
        detail: err?.message || 'Could not save redemption.',
      });
    } finally {
      setProcessingId(null);
    }
  };

  const activeBandsPreview = useMemo(
    () => wristbands.filter((w) => w.status === 'active').slice(0, 6),
    [wristbands]
  );

  // Today's shift metrics for Activity tab (distinguishing Final Redeemed vs Pending Unearned POS Revenue)
  const shiftMetrics = useMemo(() => {
    const todayPrefix = new Date().toISOString().slice(0, 10);
    const todaysOrders = recentPosOrders.filter(
      (o) => typeof o.createdAt === 'string' && o.createdAt.startsWith(todayPrefix)
    );
    const todaysFinalRedeemedIdr = todaysOrders.reduce((sum, o) => {
      if (o.revenueStatus) {
        return sum + Number(o.recognizedRevenueIDR || 0);
      }
      return sum + Number(o.totalAmount || 0);
    }, 0);
    const todaysPendingUnearnedIdr = todaysOrders.reduce((sum, o) => {
      if (!o.revenueStatus) return sum;
      const pending = Math.max(
        0,
        Number(o.totalAmount || 0) - Number(o.recognizedRevenueIDR || 0)
      );
      return sum + pending;
    }, 0);
    const todaysRedemptions = recentRfidLogs.filter(
      (l) =>
        typeof l.timestamp === 'string' &&
        l.timestamp.startsWith(todayPrefix) &&
        (l.action || '').toLowerCase().includes('redeemed')
    ).length;

    return {
      todaysFinalRedeemedIdr,
      todaysPendingUnearnedIdr,
      todaysOrderCount: todaysOrders.length,
      todaysRedemptions,
    };
  }, [recentPosOrders, recentRfidLogs]);

  const handleSaleCompleted = useCallback((_receipt: CompletedReceipt) => {
    // Live Firestore snapshot updates recentPosOrders automatically
  }, []);

  // =========================================================================
  // RENDER: LOADING / ROLE REDIRECTING STATE
  // =========================================================================
  if (loading || (user && !isStationAuthorized && redirectingNotice)) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] text-[#0F172A] flex flex-col">
        <header className="h-14 bg-[#0F766E] text-white px-4 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <Smartphone className="w-5 h-5" />
            <span className="font-bold text-base tracking-tight">Caspla Redeem &amp; POS</span>
          </div>
        </header>
        <div className="flex-1 flex flex-col items-center justify-center p-6 text-center gap-3">
          <Loader2 className="w-7 h-7 animate-spin text-[#0F766E]" />
          <p className="text-sm font-semibold text-[#0F172A]">
            {redirectingNotice || 'Loading station...'}
          </p>
        </div>
      </div>
    );
  }

  // =========================================================================
  // RENDER: BUILT-IN /REDEEM LOGIN SCREEN (SHAREABLE & INSTALLABLE AS PWA)
  // =========================================================================
  if (!user || !isStationAuthorized) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] text-[#0F172A] flex flex-col">
        <header className="h-14 bg-[#0F766E] text-white px-4 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src="/pwa-192x192.png"
              alt="Caspla POS"
              className="w-7 h-7 rounded-lg bg-white/10 shrink-0"
            />
            <span className="font-bold text-sm sm:text-base tracking-tight truncate">
              Caspla Redeem &amp; POS
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={handleShareRedeemPwa}
              className="min-w-[40px] min-h-[40px] px-2.5 rounded-lg bg-white/15 hover:bg-white/25 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
              title="Share /redeem PWA link"
            >
              <Share2 className="w-4 h-4" />
              <span className="hidden sm:inline">Share PWA</span>
            </button>
            <PWAInstallButton
              compact
              showGuideFallback
              appName="Caspla Redeem & POS"
              className="bg-white text-[#0F766E] hover:bg-slate-100 border-0"
            />
          </div>
        </header>

        {shareToast && (
          <div className="bg-[#0F172A] text-white text-xs font-semibold text-center py-2 px-4">
            {shareToast}
          </div>
        )}

        <main className="flex-1 flex items-center justify-center p-4">
          <div className="w-full max-w-sm bg-white rounded-2xl border border-[#E2E8F0] shadow-sm p-6 space-y-5">
            <div className="text-center space-y-1.5">
              {settings?.logoURL ? (
                <img
                  src={settings.logoURL}
                  alt={settings.siteName || 'Caspla Bali'}
                  className="h-12 w-auto object-contain mx-auto mb-2"
                />
              ) : (
                <div className="w-13 h-13 rounded-2xl bg-[#F0FDFA] border border-[#99F6E4] text-[#0F766E] flex items-center justify-center mx-auto mb-2">
                  <Store className="w-6 h-6" />
                </div>
              )}
              <h1 className="text-xl font-bold text-[#0F172A] tracking-tight">
                Station &amp; POS Sign In
              </h1>
              <p className="text-xs text-[#64748B]">
                Sign in to open your role-scoped Redeem Station, Cashier POS, or Operations workspace.
              </p>
            </div>

            {authError && (
              <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-medium flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
                <span>{authError}</span>
              </div>
            )}

            <form onSubmit={handleEmailSignIn} className="space-y-3.5">
              <div className="space-y-1">
                <label className="text-xs font-semibold text-[#475569]">Account Email</label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="email"
                    required
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="counter@casplabali.com"
                    className="w-full pl-10 pr-3.5 py-2.5 min-h-[44px] text-sm bg-[#F8FAFC] border border-[#E2E8F0] rounded-xl focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#0F766E]/25 focus:border-[#0F766E]"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-xs font-semibold text-[#475569]">Password</label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full pl-10 pr-11 py-2.5 min-h-[44px] text-sm bg-[#F8FAFC] border border-[#E2E8F0] rounded-xl focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#0F766E]/25 focus:border-[#0F766E]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 min-w-[36px] min-h-[36px] flex items-center justify-center text-slate-400 hover:text-slate-600 cursor-pointer"
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={authBusy}
                className="w-full min-h-[46px] rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white font-bold text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
              >
                {authBusy ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <>
                    <span>Sign In</span>
                    <ArrowRight className="w-4 h-4" />
                  </>
                )}
              </button>

              <div className="relative my-2">
                <div className="absolute inset-0 flex items-center">
                  <div className="w-full border-t border-[#E2E8F0]" />
                </div>
                <div className="relative flex justify-center text-xs">
                  <span className="bg-white px-3 text-slate-400">or</span>
                </div>
              </div>

              <button
                type="button"
                onClick={handleGoogleSignIn}
                disabled={authBusy}
                className="w-full min-h-[44px] rounded-xl bg-[#F8FAFC] hover:bg-slate-100 border border-[#E2E8F0] text-[#0F172A] font-semibold text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
              >
                <Chrome className="w-4 h-4 text-[#0F766E]" />
                <span>Continue with Google</span>
              </button>
            </form>

            <div className="pt-3 border-t border-[#F1F5F9] flex items-center justify-between text-xs text-[#64748B]">
              <span>Auto-routes by account role</span>
              <Link
                to="/login"
                className="font-semibold text-[#0F766E] hover:underline"
              >
                Full Portal
              </Link>
            </div>
          </div>
        </main>
      </div>
    );
  }

  // =========================================================================
  // RENDER: SIGNED-IN MOBILE CASHIER POS & REDEEM STATION PWA
  // =========================================================================
  const attachedBandCode = attachedBand ? getBandCodeForDoc(attachedBand) : null;
  const attachedBandPoints = attachedBand ? getBandCoinBalance(attachedBand) : 0;

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-[#0F172A] flex flex-col">
      {/* Compact Single-Row Sticky Top App Bar (52px height) */}
      <header className="sticky top-0 z-30 h-[52px] bg-[#0F766E] text-white px-3 sm:px-5 flex items-center justify-between gap-2 shadow-xs">
        <div className="flex items-center gap-2.5 min-w-0">
          <img
            src="/pwa-192x192.png"
            alt="Caspla POS"
            className="w-7 h-7 rounded-lg bg-white/10 shrink-0"
          />
          <div className="min-w-0">
            <div className="text-sm font-bold tracking-tight truncate leading-tight">
              {isRedeemOnly ? 'Caspla Redeem Station' : 'Caspla POS & Redeem'}
            </div>
            <div className="text-[11px] text-white/85 truncate leading-tight">
              {activeCounterLabel} · {profile?.displayName || user.email?.split('@')[0]}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={handleShareRedeemPwa}
            aria-label="Share Redeem & POS PWA"
            className="min-w-[40px] min-h-[40px] px-2 rounded-lg hover:bg-white/15 text-white inline-flex items-center justify-center gap-1.5 text-xs font-semibold transition-colors cursor-pointer"
          >
            <Share2 className="w-4 h-4" />
            <span className="hidden md:inline">Share</span>
          </button>

          <PWAInstallButton
            compact
            appName={isRedeemOnly ? 'Caspla Redeem Station' : 'Caspla Redeem & POS'}
            className="bg-white/15 hover:bg-white/25 text-white border-0 min-h-[38px]"
          />

          <button
            type="button"
            onClick={() => setShowAccountSheet(true)}
            aria-label="Open station menu"
            className="min-w-[40px] min-h-[40px] rounded-lg hover:bg-white/15 text-white flex items-center justify-center transition-colors cursor-pointer"
          >
            <Menu className="w-5 h-5" />
          </button>
        </div>
      </header>

      {/* Share confirmation toast */}
      {shareToast && (
        <div className="fixed top-14 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-xl bg-[#0F172A] text-white text-xs font-semibold shadow-lg">
          {shareToast}
        </div>
      )}

      {/* Slim Attached Wristband Strip (shown on POS & Top-Up when a band is active) */}
      {!isRedeemOnly && attachedBand && activeTab !== 'redeem' && (
        <div className="bg-[#F0FDFA] border-b border-[#99F6E4] px-3 sm:px-5 py-2">
          <div className="max-w-7xl mx-auto flex items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 min-w-0">
              <Coins className="w-4 h-4 text-[#0F766E] shrink-0" />
              <span className="font-bold text-[#0F172A] truncate">
                {attachedBand.guestName || 'Guest'}
              </span>
              <span className="font-mono text-[#64748B] tabular-nums hidden sm:inline">
                {attachedBandCode}
              </span>
              <span className="font-bold text-[#0F766E] tabular-nums shrink-0">
                · {attachedBandPoints.toLocaleString()} Pts
              </span>
              {resolvedAgent && (
                <span className="hidden md:inline text-[11px] font-semibold text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-md truncate">
                  Agent: {resolvedAgent.agentName}
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={handleScanNext}
              className="text-[11px] font-bold text-[#115E59] hover:underline cursor-pointer shrink-0"
            >
              Detach
            </button>
          </div>
        </div>
      )}

      {/* Main Responsive Content Canvas (generous bottom padding for floating sticky footer + mobile cart bar) */}
      <main
        className={`flex-1 w-full max-w-7xl mx-auto px-3 sm:px-5 pt-4 ${
          isRedeemOnly
            ? 'pb-8'
            : activeTab === 'pos' && cartSummary.itemCount > 0
            ? 'pb-40 lg:pb-28'
            : 'pb-28'
        }`}
      >
        {/* =============================================================== */}
        {/* TAB 1: CASHIER POS (POINTS-ONLY ADD-ON CATALOG)                 */}
        {/* =============================================================== */}
        {!isRedeemOnly && activeTab === 'pos' && (
          <RedeemPosCatalogView
            categoryProducts={categoryProducts}
            legacyProducts={legacyCatalogProducts}
            lockedCategoryKey={activeCounterFilter}
            attachedBand={attachedBand}
            resolvedAgent={resolvedAgent}
            staffEmail={user.email || ''}
            onRequestScanBand={() => selectTab('redeem')}
            onRequestTopUpShortfall={(shortfallPts) => {
              setTopUpPrefillPoints(shortfallPts);
              selectTab('topup');
            }}
            onRequestIssueWalkInBand={() => {
              setAttachedBandDocId(null);
              setVerifiedByPhysicalScan(false);
              selectTab('topup');
            }}
            onCartSummaryChange={setCartSummary}
            onSaleCompleted={handleSaleCompleted}
          />
        )}

        {/* =============================================================== */}
        {/* TAB 2: NFC / QR REDEEM STATION                                  */}
        {/* =============================================================== */}
        {activeTab === 'redeem' && (
          <div className="max-w-2xl mx-auto space-y-4">
            {!attachedBand ? (
              <div className="bg-white rounded-2xl border border-[#E2E8F0] p-6 sm:p-8 shadow-2xs flex flex-col items-center text-center gap-5">
                <div className="space-y-1">
                  <div className="text-xs font-semibold uppercase tracking-wider text-[#0F766E]">
                    {activeCounterLabel}
                  </div>
                  <h1 className="text-xl font-bold text-[#0F172A]">Scan Customer Band</h1>
                  <p className="text-xs text-[#64748B] max-w-xs mx-auto">
                    {fixedRoleCategoryModule
                      ? `Showing only ${fixedRoleCategoryModule.label} items to redeem.`
                      : 'Tap customer NFC wristband or scan QR pass to redeem items or charge points.'}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={handleTapNfcButton}
                  className={`w-44 h-44 rounded-full flex flex-col items-center justify-center gap-2 transition-all cursor-pointer shadow-sm active:scale-95 ${
                    isWebNfcScanning
                      ? 'bg-[#F0FDFA] border-4 border-[#0F766E] text-[#0F766E]'
                      : 'bg-[#0F766E] hover:bg-[#115E59] text-white'
                  }`}
                >
                  <ScanLine className="w-11 h-11" />
                  <span className="text-sm font-bold tracking-tight px-3">
                    {isWebNfcScanning ? 'Hold Band Near Phone...' : 'Tap Customer Band'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={handleOpenQrCamera}
                  className="w-full max-w-xs min-h-[44px] rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] hover:bg-slate-100 text-[#0F172A] text-xs font-bold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  <Camera className="w-4 h-4 text-[#0F766E]" />
                  <span>Scan QR Pass</span>
                </button>

                {scanHint && !scanError && (
                  <div className="w-full max-w-xs p-3 rounded-xl bg-[#F0FDFA] border border-[#99F6E4] text-[#115E59] text-xs font-medium">
                    {scanHint}
                  </div>
                )}

                {scanError && (
                  <div className="w-full max-w-xs p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-medium flex items-start gap-2 text-left">
                    <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                    <span>{scanError}</span>
                  </div>
                )}

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    handleAttachByScanPayload(scanInput);
                  }}
                  className="w-full max-w-xs flex gap-2"
                >
                  <input
                    ref={scanInputRef}
                    type="text"
                    value={scanInput}
                    onChange={(e) => setScanInput(e.target.value)}
                    placeholder="Band UID or #Code..."
                    className="flex-1 min-h-[44px] px-3.5 text-sm border border-[#E2E8F0] bg-[#F8FAFC] rounded-xl focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#0F766E]/25 focus:border-[#0F766E] tabular-nums"
                  />
                  <button
                    type="submit"
                    className="min-h-[44px] px-4 rounded-xl bg-[#0F172A] hover:bg-slate-800 text-white text-xs font-bold transition-colors cursor-pointer shrink-0"
                  >
                    Scan
                  </button>
                </form>

                {!enforcePhysicalScanOnly && activeBandsPreview.length > 0 && (
                  <div className="w-full pt-3 border-t border-[#F1F5F9] space-y-2">
                    <div className="text-[11px] font-semibold text-slate-400">
                      Active Wristbands
                    </div>
                    <div className="flex flex-wrap justify-center gap-1.5">
                      {activeBandsPreview.map((b) => {
                        const code = getBandCodeForDoc(b);
                        return (
                          <button
                            key={b.id}
                            type="button"
                            onClick={() => handleAttachByScanPayload(b.uid || code)}
                            className="min-h-[38px] px-2.5 py-1 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] hover:bg-[#F0FDFA] hover:border-[#0F766E] text-xs font-semibold text-slate-700 cursor-pointer tabular-nums transition-colors"
                          >
                            {code} · {b.guestName?.split(' ')[0] || 'Guest'}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <>
                {/* Guest & Band Summary Card */}
                <div className="bg-white rounded-2xl border border-[#E2E8F0] p-4 shadow-2xs flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 min-w-0">
                      <div className="text-base font-bold text-[#0F172A] truncate">
                        {attachedBand.guestName || 'Caspla Guest'}
                      </div>
                      {resolvedAgent && (
                        <span className="text-[10.5px] font-bold text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-md truncate shrink-0">
                          {resolvedAgent.agentName}
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-[#64748B] truncate mt-0.5 tabular-nums">
                      <span className="font-mono font-semibold text-[#0F766E]">
                        {attachedBandCode}
                      </span>
                      <span aria-hidden="true"> · </span>
                      <span className="font-semibold text-[#0F172A]">
                        {attachedBandPoints.toLocaleString()} Pts
                      </span>
                      <span aria-hidden="true"> · </span>
                      <span>{resolvedPackage.packageTitle}</span>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={handleScanNext}
                    className="min-h-[44px] px-3.5 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] hover:bg-slate-100 text-xs font-bold text-[#0F172A] inline-flex items-center gap-1.5 transition-colors cursor-pointer shrink-0 whitespace-nowrap"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Scan Next</span>
                  </button>
                </div>

                {/* Quick Cross-Actions for this Band (Hidden for Redeem-Only Staff) */}
                {!isRedeemOnly && (
                  <div className={canUseTopUpTab ? 'grid grid-cols-2 gap-2' : 'grid grid-cols-1 gap-2'}>
                    <button
                      type="button"
                      onClick={() => selectTab('pos')}
                      className="min-h-[44px] px-3 rounded-xl bg-white border border-[#E2E8F0] hover:border-[#0F766E] text-xs font-bold text-[#0F172A] inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                    >
                      <Store className="w-4 h-4 text-[#0F766E]" />
                      <span>
                        {effectiveRole === 'fnb_staff' ? 'Restaurant Order / POS' : 'Buy Add-Ons (Pts)'}
                      </span>
                    </button>
                    {canUseTopUpTab && (
                      <button
                        type="button"
                        onClick={() => selectTab('topup')}
                        className="min-h-[44px] px-3 rounded-xl bg-white border border-[#E2E8F0] hover:border-[#0F766E] text-xs font-bold text-[#0F172A] inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                      >
                        <Wallet className="w-4 h-4 text-[#0F766E]" />
                        <span>Top Up Points</span>
                      </button>
                    )}
                  </div>
                )}

                {feedback && (
                  <div
                    className={`p-3.5 rounded-2xl border flex items-start justify-between gap-3 ${
                      feedback.type === 'error'
                        ? 'bg-red-50 border-red-200 text-red-700'
                        : 'bg-emerald-50 border-emerald-200 text-emerald-800'
                    }`}
                  >
                    <div className="flex items-start gap-2.5 min-w-0">
                      {feedback.type === 'error' ? (
                        <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                      ) : (
                        <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                      )}
                      <div className="min-w-0">
                        <div className="text-xs font-bold">{feedback.title}</div>
                        {feedback.detail && (
                          <div className="text-[11px] mt-0.5 opacity-90">{feedback.detail}</div>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setFeedback(null)}
                      className="text-[11px] font-semibold opacity-75 hover:opacity-100 cursor-pointer shrink-0"
                    >
                      Close
                    </button>
                  </div>
                )}

                {visibleItems.length === 0 ? (
                  <div className="bg-white rounded-2xl border border-[#E2E8F0] p-8 text-center space-y-3">
                    <p className="text-sm font-bold text-[#0F172A]">
                      No {activeCounterLabel} items on this wristband.
                    </p>
                    <p className="text-xs text-[#64748B]">
                      {hiddenOtherItemsCount > 0
                        ? `${hiddenOtherItemsCount} item(s) belong to another division.`
                        : isRedeemOnly
                        ? 'Scan another customer wristband to check for redeemable items.'
                        : 'Scan another customer band or switch to POS to buy add-ons with points.'}
                    </p>
                    <button
                      type="button"
                      onClick={handleScanNext}
                      className="min-h-[44px] px-5 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Scan Next Band</span>
                    </button>
                  </div>
                ) : (
                  <div
                    className={
                      visibleItems.length > 2
                        ? 'grid grid-cols-2 gap-3'
                        : 'grid grid-cols-1 gap-3.5'
                    }
                  >
                    {visibleItems.map((item) => {
                      const isBusy = processingId === item.id;
                      const isTwoCol = visibleItems.length > 2;
                      const isPosAddon = item.source === 'pos_addon';
                      return (
                        <button
                          key={item.id}
                          type="button"
                          disabled={item.isRedeemed || Boolean(processingId)}
                          onClick={() => handleAutoConfirmRedeem(item)}
                          className={`group bg-white rounded-2xl border transition-all flex flex-col items-center justify-between text-center shadow-2xs ${
                            isTwoCol ? 'p-4 min-h-[184px]' : 'p-6 min-h-[196px]'
                          } ${
                            item.isRedeemed
                              ? 'border-emerald-200 bg-emerald-50/20 cursor-default'
                              : isPosAddon
                              ? 'border-[#99F6E4] hover:border-[#0F766E] active:scale-[0.98] cursor-pointer'
                              : 'border-[#E2E8F0] hover:border-[#0F766E] active:scale-[0.98] cursor-pointer'
                          }`}
                        >
                          <div className="w-full flex flex-col items-center gap-1">
                            <span
                              className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-md ${
                                isPosAddon
                                  ? 'bg-[#F0FDFA] text-[#0F766E] border border-[#99F6E4]'
                                  : 'bg-[#F1F5F9] text-[#475569]'
                              }`}
                            >
                              {isPosAddon
                                ? item.unitLabel
                                  ? `POS Add-On · ${item.unitLabel}`
                                  : 'POS Add-On'
                                : 'Package'}
                            </span>
                            <div
                              className={`font-bold text-[#0F172A] leading-snug line-clamp-2 ${
                                isTwoCol ? 'text-xs sm:text-sm' : 'text-base'
                              }`}
                            >
                              {item.label}
                            </div>
                          </div>

                          <div className="my-2.5 relative flex items-center justify-center">
                            <div
                              className={`rounded-full flex items-center justify-center transition-all ${
                                isTwoCol ? 'w-18 h-18' : 'w-22 h-22'
                              } ${
                                item.isRedeemed
                                  ? 'bg-[#16A34A] text-white shadow-sm'
                                  : isBusy
                                  ? 'bg-[#0F766E] text-white'
                                  : 'bg-slate-100 border-2 border-slate-200 text-[#0F766E] group-hover:bg-[#F0FDFA] group-hover:border-[#0F766E]'
                              }`}
                            >
                              {isBusy ? (
                                <RefreshCw
                                  className={isTwoCol ? 'w-7 h-7 animate-spin' : 'w-8 h-8 animate-spin'}
                                />
                              ) : (
                                <ItemDomainIcon
                                  iconKey={item.iconKey}
                                  reiconName={item.reiconName}
                                  customIconSvg={item.customIconSvg}
                                  label={item.label}
                                  categoryKey={item.categoryKey}
                                  className={isTwoCol ? 'w-8 h-8' : 'w-9 h-9'}
                                />
                              )}
                            </div>
                            {item.isRedeemed && (
                              <span className="absolute -bottom-0.5 -right-0.5 w-7 h-7 rounded-full bg-white border-2 border-[#16A34A] text-[#16A34A] flex items-center justify-center shadow-xs">
                                <Check className="w-4 h-4 stroke-[2.75]" />
                              </span>
                            )}
                          </div>

                          <div
                            className={`text-xs font-semibold tabular-nums ${
                              item.isRedeemed
                                ? 'text-[#15803D]'
                                : isBusy
                                ? 'text-[#0F766E]'
                                : 'text-[#64748B] group-hover:text-[#0F766E]'
                            }`}
                          >
                            {isBusy
                              ? 'Confirming...'
                              : item.isRedeemed
                              ? item.redeemedAt
                                ? `Redeemed · ${new Date(item.redeemedAt).toLocaleTimeString([], {
                                    hour: '2-digit',
                                    minute: '2-digit',
                                  })}`
                                : 'Redeemed'
                              : 'Tap to redeem'}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}

                {allVisibleRedeemed && (
                  <button
                    type="button"
                    onClick={handleScanNext}
                    className="w-full min-h-[48px] rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-sm font-bold flex items-center justify-center gap-2 shadow-xs transition-colors cursor-pointer"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    <span>All Redeemed · Scan Next Band</span>
                  </button>
                )}
              </>
            )}
          </div>
        )}

        {/* =============================================================== */}
        {/* TAB 3: WRISTBAND POINT TOP-UP & WALK-IN BAND ISSUANCE           */}
        {/* =============================================================== */}
        {canUseTopUpTab && activeTab === 'topup' && (
          <RedeemTopUpTab
            attachedBand={attachedBand}
            staffEmail={user.email || ''}
            prefillPoints={topUpPrefillPoints}
            onClearPrefillPoints={() => setTopUpPrefillPoints(null)}
            onRequestScanBand={() => selectTab('redeem')}
            onReturnToPos={() => selectTab('pos')}
            agents={agents}
            readyBandIds={readyBandIds}
            onWalkInBandIssued={(docId) => {
              setAttachedBandDocId(docId);
              setVerifiedByPhysicalScan(true);
              selectTab('pos');
            }}
          />
        )}

        {/* =============================================================== */}
        {/* TAB 4: TODAY'S SHIFT ACTIVITY & RECEIPTS                        */}
        {/* =============================================================== */}
        {!isRedeemOnly && activeTab === 'activity' && (
          <div className="max-w-3xl mx-auto space-y-4">
            {/* Compact Today Summary Strip */}
            <div className="grid grid-cols-3 gap-2.5 sm:gap-3">
              <div className="bg-white rounded-2xl border border-[#E2E8F0] p-3.5">
                <div className="text-[11px] font-semibold text-[#64748B]">Final Redeemed</div>
                <div className="text-base sm:text-xl font-bold text-[#0F766E] tabular-nums mt-1 truncate">
                  {formatIDR(shiftMetrics.todaysFinalRedeemedIdr)}
                </div>
              </div>
              <div className="bg-white rounded-2xl border border-[#E2E8F0] p-3.5">
                <div className="text-[11px] font-semibold text-[#64748B]">Pending Redeem</div>
                <div className="text-base sm:text-xl font-bold text-amber-700 tabular-nums mt-1 truncate">
                  {formatIDR(shiftMetrics.todaysPendingUnearnedIdr)}
                </div>
              </div>
              <div className="bg-white rounded-2xl border border-[#E2E8F0] p-3.5">
                <div className="text-[11px] font-semibold text-[#64748B]">Redemptions</div>
                <div className="text-base sm:text-xl font-bold text-[#0F172A] tabular-nums mt-1">
                  {shiftMetrics.todaysRedemptions}
                </div>
              </div>
            </div>

            {/* Recent POS Orders */}
            <div className="bg-white rounded-2xl border border-[#E2E8F0] overflow-hidden">
              <div className="px-4 py-3 border-b border-[#F1F5F9] flex items-center justify-between">
                <h2 className="text-sm font-bold text-[#0F172A]">Recent POS Add-On Orders</h2>
                <span className="text-xs font-semibold text-[#64748B] tabular-nums">
                  {recentPosOrders.length} recent
                </span>
              </div>
              {recentPosOrders.length === 0 ? (
                <div className="p-6 text-center text-xs text-[#64748B]">
                  No POS orders recorded yet.
                </div>
              ) : (
                <div className="divide-y divide-[#F1F5F9]">
                  {recentPosOrders.slice(0, 15).map((order) => {
                    const status = order.revenueStatus || 'redeemed';
                    const statusLabel =
                      status === 'unearned'
                        ? 'Pending Redeem'
                        : status === 'partial_redeemed'
                        ? `Redeemed ${order.redeemedUnits || 0}/${order.totalUnits || 0}`
                        : 'Final Revenue';
                    const statusColor =
                      status === 'unearned'
                        ? 'text-amber-700'
                        : status === 'partial_redeemed'
                        ? 'text-[#0F766E]'
                        : 'text-emerald-700';

                    return (
                      <div
                        key={order.id}
                        className="px-4 py-3 flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 text-xs">
                            <span className="font-mono font-bold text-[#0F766E] tabular-nums">
                              {order.orderRef || order.id.slice(0, 8)}
                            </span>
                            <span className="font-semibold text-[#0F172A] truncate">
                              {order.customerName || 'Guest'}
                            </span>
                            {order.agentName && (
                              <span className="text-[10px] font-semibold text-amber-800 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded truncate">
                                {order.agentName}
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-[#64748B] truncate mt-0.5">
                            {(order.items || [])
                              .map((i) => `${i.productId ? `${i.productId} ` : ''}${i.name} ×${i.qty || 1}`)
                              .join(', ') || 'POS Add-On'}
                          </div>
                        </div>
                        <div className="text-right shrink-0 tabular-nums">
                          <div className="text-sm font-bold text-[#0F172A]">
                            {formatIDR(Number(order.totalAmount || 0))}
                          </div>
                          <div className={`text-[11px] font-semibold ${statusColor}`}>
                            {statusLabel}
                            {order.createdAt
                              ? ` · ${new Date(order.createdAt).toLocaleTimeString([], {
                                  hour: '2-digit',
                                  minute: '2-digit',
                                })}`
                              : ''}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Recent Band Redemptions & Scans */}
            <div className="bg-white rounded-2xl border border-[#E2E8F0] overflow-hidden">
              <div className="px-4 py-3 border-b border-[#F1F5F9] flex items-center justify-between">
                <h2 className="text-sm font-bold text-[#0F172A]">Recent Band Scans &amp; Redemptions</h2>
                <span className="text-xs font-semibold text-[#64748B] tabular-nums">
                  {recentRfidLogs.length} recent
                </span>
              </div>
              {recentRfidLogs.length === 0 ? (
                <div className="p-6 text-center text-xs text-[#64748B]">
                  No wristband activity logged yet.
                </div>
              ) : (
                <div className="divide-y divide-[#F1F5F9]">
                  {recentRfidLogs.slice(0, 15).map((log) => (
                    <div
                      key={log.id}
                      className="px-4 py-3 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-[#0F172A] truncate">
                          {log.action || 'Band Scan'}
                        </div>
                        <div className="text-[11px] text-[#64748B] truncate mt-0.5 tabular-nums">
                          {log.guestName || 'Guest'}
                          {log.bandCode ? ` · ${log.bandCode}` : ''}
                        </div>
                      </div>
                      <div className="text-right shrink-0 text-[11px] text-[#64748B] tabular-nums">
                        {log.timestamp
                          ? new Date(log.timestamp).toLocaleTimeString([], {
                              hour: '2-digit',
                              minute: '2-digit',
                            })
                          : '—'}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </main>

      {/* ================================================================= */}
      {/* FLOATING STICKY FOOTER MENU (HIDDEN FOR REDEEM-ONLY DIVISION STAFF) */}
      {/* ================================================================= */}
      {!isRedeemOnly && (
        <nav
          aria-label="Redeem and POS Navigation"
          className="fixed bottom-3 left-3 right-3 sm:left-1/2 sm:-translate-x-1/2 sm:w-full sm:max-w-md z-40 pb-[env(safe-area-inset-bottom)]"
        >
          <div
            className={`bg-[#0F172A]/95 backdrop-blur-md text-white rounded-2xl shadow-xl shadow-slate-950/25 border border-white/10 p-1.5 grid gap-1 ${
              canUseTopUpTab ? 'grid-cols-4' : 'grid-cols-3'
            }`}
          >
            {(
              [
                {
                  id: 'pos' as const,
                  label: effectiveRole === 'fnb_staff' ? 'Resto POS' : 'POS',
                  icon: Store,
                  badge: cartSummary.itemCount > 0 ? String(cartSummary.itemCount) : null,
                },
                {
                  id: 'redeem' as const,
                  label: effectiveRole === 'fnb_staff' ? 'Redeem F&B' : 'Redeem',
                  icon: ScanLine,
                  badge: attachedBand ? '✓' : null,
                },
                ...(canUseTopUpTab
                  ? [
                      {
                        id: 'topup' as const,
                        label: 'Top-Up',
                        icon: Wallet,
                        badge: null,
                      },
                    ]
                  : []),
                {
                  id: 'activity' as const,
                  label: 'Activity',
                  icon: Receipt,
                  badge: null,
                },
              ]
            ).map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => selectTab(tab.id)}
                  className={`relative min-h-[46px] rounded-xl flex flex-col items-center justify-center gap-0.5 transition-all cursor-pointer ${
                    isActive
                      ? 'bg-[#0F766E] text-white shadow-xs'
                      : 'text-slate-300 hover:text-white hover:bg-white/10'
                  }`}
                >
                  <div className="relative">
                    <Icon className="w-[19px] h-[19px]" />
                    {tab.badge && (
                      <span
                        className={`absolute -top-1.5 -right-2.5 min-w-[16px] h-[16px] px-1 rounded-full text-[10px] font-bold flex items-center justify-center tabular-nums ${
                          tab.id === 'redeem'
                            ? 'bg-emerald-500 text-white'
                            : 'bg-amber-400 text-[#0F172A]'
                        }`}
                      >
                        {tab.badge}
                      </span>
                    )}
                  </div>
                  <span className="text-[10.5px] font-semibold tracking-tight leading-none mt-0.5">
                    {tab.label}
                  </span>
                </button>
              );
            })}
          </div>
        </nav>
      )}

      {/* ================================================================= */}
      {/* ACCOUNT, COUNTER FILTER & PWA SHARE BOTTOM SHEET                  */}
      {/* ================================================================= */}
      {showAccountSheet && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setShowAccountSheet(false)}
        >
          <div
            className="w-full sm:max-w-sm bg-white rounded-t-3xl sm:rounded-2xl shadow-2xl border border-[#E2E8F0] overflow-hidden pb-[env(safe-area-inset-bottom)]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-10 h-1.5 bg-slate-300 rounded-full mx-auto mt-2.5 sm:hidden" />

            <div className="px-5 py-4 border-b border-[#F1F5F9] flex items-center justify-between">
              <div className="min-w-0">
                <div className="text-sm font-bold text-[#0F172A] truncate">
                  {profile?.displayName || user.displayName || user.email}
                </div>
                <div className="text-xs text-[#0F766E] font-semibold">
                  {getRoleDisplayLabel(effectiveRole, user.email)}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowAccountSheet(false)}
                aria-label="Close station menu"
                className="min-w-[36px] min-h-[36px] rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              {/* Manager/Superadmin Division Filter */}
              {canSwitchCounter && (
                <div className="space-y-2">
                  <div className="text-xs font-bold text-[#475569]">
                    Division Filter (Preview / Scope)
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => setManagerCategoryFilter('ALL')}
                      className={`min-h-[36px] px-3 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                        managerCategoryFilter === 'ALL'
                          ? 'bg-[#0F766E] text-white'
                          : 'bg-[#F1F5F9] text-[#334155] hover:bg-slate-200'
                      }`}
                    >
                      All Divisions
                    </button>
                    {COUNTER_CATEGORY_MODULES.map((mod) => (
                      <button
                        key={mod.key}
                        type="button"
                        onClick={() => setManagerCategoryFilter(mod.key)}
                        className={`min-h-[36px] px-3 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                          managerCategoryFilter === mod.key
                            ? 'bg-[#0F766E] text-white'
                            : 'bg-[#F1F5F9] text-[#334155] hover:bg-slate-200'
                        }`}
                      >
                        {mod.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Share & Install PWA Controls */}
              <div className="space-y-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowAccountSheet(false);
                    handleShareRedeemPwa();
                  }}
                  className="w-full min-h-[44px] px-4 rounded-xl bg-[#F0FDFA] border border-[#99F6E4] text-[#0F766E] font-bold text-xs flex items-center justify-center gap-2 hover:bg-[#CCFBF1] transition-colors cursor-pointer"
                >
                  <Share2 className="w-4 h-4" />
                  <span>Share Direct /redeem PWA Link</span>
                </button>

                <PWAInstallButton
                  showGuideFallback
                  appName="Caspla Redeem & POS"
                  className="w-full min-h-[44px] justify-center rounded-xl"
                />

                {canSwitchCounter && (
                  <Link
                    to="/admin"
                    onClick={() => setShowAccountSheet(false)}
                    className="w-full min-h-[44px] px-4 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] hover:bg-slate-100 text-[#0F172A] font-bold text-xs flex items-center justify-center gap-2 transition-colors"
                  >
                    <LayoutDashboard className="w-4 h-4 text-[#0F766E]" />
                    <span>Open Full Admin Console</span>
                  </Link>
                )}

                <button
                  type="button"
                  onClick={handleSignOut}
                  className="w-full min-h-[44px] px-4 rounded-xl border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 font-bold text-xs flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  <LogOut className="w-4 h-4" />
                  <span>Sign Out</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Camera QR Scanner Modal */}
      {showQrModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-sm bg-white rounded-2xl overflow-hidden border border-slate-200 shadow-lg">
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
                className="w-full min-h-[44px] rounded-xl border border-slate-200 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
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
