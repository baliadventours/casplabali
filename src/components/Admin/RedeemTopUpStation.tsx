import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import {
  Camera,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  Coins,
  Plus,
  Minus,
  ShoppingBag,
  Sparkles,
  Check,
  Search,
  Wallet,
  CreditCard,
  Banknote,
  RotateCcw,
  Package,
  ShieldAlert,
  X,
  ArrowRight,
  Lock,
  QrCode,
  ScanLine,
  Smartphone,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import {
  collection,
  addDoc,
  arrayUnion,
  doc,
  limit,
  onSnapshot,
  query,
  updateDoc,
  runTransaction,
} from 'firebase/firestore';
import { db, auth } from '../../lib/firebase';
import { Booking } from '../../types';
import { recognizeBookingRevenueOnRedeem, RfidEntitlementItem } from '../../plugins/PluginContext';
import {
  detectDeviceNfcCapabilities,
  parsePhysicalBandId,
  physicalIdsMatch,
} from '../../lib/nfcEngine';
import { requiresPhysicalScanToRedeem } from '../../lib/rbac';
import { CASPLA_V31_PARSED_IMPORT } from '../../lib/casplaPdfCatalogData';
import { resolveDivisionFromCategory, executeAtomicNfcTap } from '../../lib/erpBlueprintEngine';
import {
  AgentDirectoryEntry,
  executePointsOnlyAddonCheckout,
  recognizeItemRedemptionFinalRevenue,
  reconcilePosOrderFromBand,
  resolveBandAgentAttribution,
} from '../../lib/posAddonEngine';
import {
  CATEGORY_MODULE_BY_KEY,
  CATEGORY_MODULE_BY_ROLE,
  CategoryModuleKey,
  CategoryProductDoc,
  ItemIconKey,
  resolveEntitlementCategoryKey,
  resolveItemIconKey,
} from '../../lib/categoryModules';
import { ItemDomainIcon } from './CategoryModuleHub';
import {
  NfcCatalogProduct,
  StoredWristbandDoc,
  NFC_COIN_VALUE_IDR,
  getBandCoinBalance,
  idrToNfcCoins,
  formatBandBookingCode,
  getBandBookingId,
  playNfcBeep,
  useLiveNfcCatalog,
  useRegisteredBandInventory,
} from './nfcHubHelpers';
import { useContinuousNfcScanner } from './useContinuousNfcScanner';

export interface RedeemTopUpStationProps {
  bookings: Booking[];
  wristbands: StoredWristbandDoc[];
  effectiveRole?: string;
  initialBookingId?: string;
  initialUid?: string;
  initialCustomerId?: string;
  initialSuffix?: string;
  initialSlotIndex?: number;
  standalone?: boolean;
  embedded?: boolean;
  isOnline?: boolean;
  soundEnabled?: boolean;
  onClose?: () => void;
  onNavigateToWrite?: (bookingId?: string, uid?: string) => void;
  onOpenScanActivity?: () => void;
  onSendToPos?: (bandId: string) => void;
}

type ReaderTabMode = 'redeem' | 'purchase' | 'topup';
type CounterPaymentMethod = 'Cash (IDR)' | 'QRIS' | 'Card / EDC' | 'Bank Transfer';

interface ResolvedPackageItem {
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
  source?: 'package' | 'pos_addon';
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

const ITEM_ICON_BOX_CLASS: Record<CategoryModuleKey, string> = {
  package: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  tour: 'bg-violet-50 text-violet-700 border-violet-200',
  watersport: 'bg-teal-50 text-teal-700 border-teal-200',
  boat: 'bg-sky-50 text-sky-700 border-sky-200',
  fnb: 'bg-amber-50 text-amber-700 border-amber-200',
};

const CATEGORY_ORDER: Array<NfcCatalogProduct['category']> = [
  'Tour',
  'Activity',
  'Meal',
  'Rental',
  'Merchandise',
  'Add-On',
];

const CATEGORY_LABELS: Record<NfcCatalogProduct['category'], string> = {
  Tour: 'Tour Packages',
  Activity: 'Watersports & Activities',
  Meal: 'Food & Beverage (Beach Club)',
  Rental: 'Equipment Rentals',
  Merchandise: 'Merchandise & Souvenirs',
  'Add-On': 'VIP Upgrades & Add-Ons',
};

const QUICK_TOPUP_POINTS = [100, 250, 500, 1000, 1500];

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

function pointsToIdr(points: number): number {
  return Math.max(0, Math.round(Number(points || 0) * NFC_COIN_VALUE_IDR));
}

function formatPointsAsIdr(points: number): string {
  return `Rp ${pointsToIdr(points).toLocaleString('id-ID')}`;
}

export default function RedeemTopUpStation({
  bookings,
  wristbands,
  effectiveRole,
  initialBookingId,
  initialUid,
  initialSuffix,
  initialSlotIndex,
  embedded = false,
  soundEnabled = true,
  onClose,
}: RedeemTopUpStationProps) {
  const { products: legacyCatalogProducts, loading: catalogLoading } = useLiveNfcCatalog();
  const { bands: registeredBands } = useRegisteredBandInventory();
  const deviceCaps = useMemo(() => detectDeviceNfcCapabilities(), []);
  const [liveCategoryProducts, setLiveCategoryProducts] = useState<CategoryProductDoc[]>([]);
  const [agents, setAgents] = useState<AgentDirectoryEntry[]>([]);

  useEffect(() => {
    const q = query(collection(db, 'category_products'), limit(200));
    const unsub = onSnapshot(
      q,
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
        setLiveCategoryProducts(docs);
      },
      () => {}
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
      unsub();
      unsubAgents();
    };
  }, []);

  const roleCategoryModule = useMemo(() => {
    if (!effectiveRole) return null;
    return CATEGORY_MODULE_BY_ROLE[effectiveRole as keyof typeof CATEGORY_MODULE_BY_ROLE] || null;
  }, [effectiveRole]);

  // Merge live category_products + legacy NFC catalog with domain iconKey & categoryKey
  const catalogProducts = useMemo(() => {
    const merged: Array<
      NfcCatalogProduct & {
        categoryKey: CategoryModuleKey;
        iconKey: ItemIconKey;
        reiconName?: string;
        customIconSvg?: string;
      }
    > = [];
    const seenNames = new Set<string>();

    const catToLegacy: Record<CategoryModuleKey, NfcCatalogProduct['category']> = {
      package: 'Tour',
      tour: 'Tour',
      watersport: 'Activity',
      boat: 'Add-On',
      fnb: 'Meal',
    };

    for (const cp of liveCategoryProducts) {
      const keyName = (cp.name || '').trim().toLowerCase();
      if (!keyName || seenNames.has(keyName)) continue;
      seenNames.add(keyName);
      merged.push({
        id: cp.id,
        itemId: cp.id,
        name: cp.name,
        category: catToLegacy[cp.categoryKey],
        priceIdr: Number(cp.publishedPrice || 0),
        pointsCost: Number(cp.pointPrice || idrToNfcCoins(Number(cp.publishedPrice || 0))),
        sourceCollection: 'custom_menu',
        categoryKey: cp.categoryKey,
        iconKey: resolveItemIconKey(cp.iconKey, cp.name, cp.categoryKey),
        reiconName: cp.reiconName,
        customIconSvg: cp.customIconSvg,
      });
    }

    for (const lp of legacyCatalogProducts) {
      const keyName = (lp.name || '').trim().toLowerCase();
      if (!keyName || seenNames.has(keyName)) continue;
      seenNames.add(keyName);
      const cKey = resolveEntitlementCategoryKey({ name: lp.name, category: lp.category });
      merged.push({
        ...lp,
        categoryKey: cKey,
        iconKey: resolveItemIconKey(undefined, lp.name, cKey),
      });
    }

    return merged;
  }, [liveCategoryProducts, legacyCatalogProducts]);

  const enforcePhysicalScanOnly = useMemo(
    () => requiresPhysicalScanToRedeem(effectiveRole),
    [effectiveRole]
  );

  const canUseTopUp = effectiveRole !== 'fnb_staff';

  // Active Reader Tab: Redeem | Purchase | Top Up (Top Up hidden for F&B staff)
  const [activeTab, setActiveTab] = useState<ReaderTabMode>('redeem');

  useEffect(() => {
    if (!canUseTopUp && activeTab === 'topup') {
      setActiveTab('redeem');
    }
  }, [canUseTopUp, activeTab]);

  // Scanner state
  const [scanInput, setScanInput] = useState('');
  const [attachedBandDocId, setAttachedBandDocId] = useState<string | null>(null);
  const [verifiedByPhysicalScan, setVerifiedByPhysicalScan] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [scanHintNotice, setScanHintNotice] = useState<string | null>(null);
  const [actionFeedback, setActionFeedback] = useState<{
    type: 'success' | 'error';
    title: string;
    detail?: string;
  } | null>(null);
  const [isWebNfcScanning, setIsWebNfcScanning] = useState(false);
  const [showQrModal, setShowQrModal] = useState(false);
  const [qrCameraError, setQrCameraError] = useState<string | null>(null);
  const [processingId, setProcessingId] = useState<string | null>(null);

  // Purchase state (Catalog by Category with Published Rate)
  const [selectedCategory, setSelectedCategory] = useState<string>('ALL');
  const [productSearch, setProductSearch] = useState('');
  const [cartQty, setCartQty] = useState<Record<string, number>>({});
  const [processingPurchase, setProcessingPurchase] = useState(false);

  // Top-Up state (Counter Payment & Points Top Up)
  const [topUpPointsInput, setTopUpPointsInput] = useState<string>('250');
  const [counterPaymentMethod, setCounterPaymentMethod] = useState<CounterPaymentMethod>('Cash (IDR)');
  const [cashReceivedInput, setCashReceivedInput] = useState<string>('');
  const [counterReceiptNote, setCounterReceiptNote] = useState<string>('');
  const [processingTopUp, setProcessingTopUp] = useState(false);

  const scanInputRef = useRef<HTMLInputElement | null>(null);
  const webNfcAbortRef = useRef<AbortController | null>(null);
  const qrVideoRef = useRef<HTMLVideoElement | null>(null);
  const qrStreamRef = useRef<MediaStream | null>(null);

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

  // Auto-attach initial band ONLY if role is not restricted to physical scan
  useEffect(() => {
    if (enforcePhysicalScanOnly) return;
    if (!initialBookingId && !initialUid) return;

    const allDocs = Array.isArray(wristbands) ? wristbands : [];
    if (initialUid) {
      const cleanUid = initialUid.trim().toUpperCase();
      const found = allDocs.find(
        (w) =>
          w.id.toUpperCase() === cleanUid ||
          (w.uid || '').toUpperCase() === cleanUid ||
          physicalIdsMatch(w.uid, cleanUid) ||
          getBandBookingIdForDoc(w).toUpperCase() === cleanUid ||
          getBandCodeForDoc(w).toUpperCase() === cleanUid
      );
      if (found) {
        setAttachedBandDocId(found.id);
        setVerifiedByPhysicalScan(true);
        return;
      }
    }

    if (initialBookingId) {
      const matchingBands = allDocs.filter((w) => w.bookingId === initialBookingId);
      if (matchingBands.length > 0) {
        if (initialSuffix) {
          const bySuffix = matchingBands.find(
            (w) => (w.bandSuffix || '').toUpperCase() === initialSuffix.toUpperCase()
          );
          if (bySuffix) {
            setAttachedBandDocId(bySuffix.id);
            setVerifiedByPhysicalScan(true);
            return;
          }
        }
        const slotIdx = typeof initialSlotIndex === 'number' ? initialSlotIndex : 0;
        const chosen = matchingBands[Math.min(slotIdx, matchingBands.length - 1)];
        if (chosen) {
          setAttachedBandDocId(chosen.id);
          setVerifiedByPhysicalScan(true);
        }
      }
    }
  }, [
    enforcePhysicalScanOnly,
    initialBookingId,
    initialUid,
    initialSuffix,
    initialSlotIndex,
    wristbands,
  ]);

  // Resolve currently scanned band and its parent booking
  const attachedBand = useMemo(() => {
    if (!attachedBandDocId) return null;
    if (!verifiedByPhysicalScan && enforcePhysicalScanOnly) return null;
    const allDocs = Array.isArray(wristbands) ? wristbands : [];
    return allDocs.find((w) => w.id === attachedBandDocId) || null;
  }, [attachedBandDocId, wristbands, verifiedByPhysicalScan, enforcePhysicalScanOnly]);

  const attachedBooking = useMemo(() => {
    if (!attachedBand) return null;
    return bookings.find((b) => b.id === attachedBand.bookingId) || null;
  }, [attachedBand, bookings]);

  // Resolve Booked Package Name & Bundled Redeemable Items
  const resolvedPackageData = useMemo(() => {
    if (!attachedBand) {
      return {
        packageTitle: '',
        bundledItems: [] as ResolvedPackageItem[],
        redeemedCount: 0,
        totalCount: 0,
      };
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
      !/^standard publish package$/i.test(rawPkgName)
    ) {
      packageTitle = `${rawPkgName}: ${rawTourTitle}`;
    }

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
    const hasOnlyCoarseSingleItem =
      packageEntitlements.length === 0 ||
      (packageEntitlements.length === 1 &&
        (packageEntitlements[0].name.toLowerCase().includes(normTourLower) ||
          normTourLower.includes(packageEntitlements[0].name.toLowerCase())));

    const matchedCategoryProduct = liveCategoryProducts.find(
      (cp) =>
        (attachedBooking?.tourId && cp.id === attachedBooking.tourId) ||
        (attachedBand.tourId && cp.id === attachedBand.tourId) ||
        cp.name.trim().toLowerCase() === normTourLower
    );

    const pdfTourMatch = CASPLA_V31_PARSED_IMPORT.tours.find(
      (t) =>
        t.id === attachedBooking?.tourId ||
        t.id === attachedBand.tourId ||
        t.title.trim().toLowerCase() === normTourLower
    );

    const items: ResolvedPackageItem[] = [];

    const mapStoredEntitlement = (e: any): ResolvedPackageItem => {
      const lower = String(e.name || '').toLowerCase();
      const isPosAddon = e.source === 'pos_addon';
      const isDepart =
        !isPosAddon &&
        (lower.includes('bali - nusa penida') ||
          lower.includes('bali-nusa penida') ||
          lower.includes('bali → penida') ||
          lower.includes('gate check in sanur'));
      const isReturn =
        !isPosAddon &&
        (lower.includes('nusa penida - bali') ||
          lower.includes('nusa penida-bali') ||
          lower.includes('penida → bali') ||
          lower.includes('gate check out'));

      const entRedeemed = !e.active || e.status === 'inactive';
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
              categoryKey: e.categoryKey,
            });

      return {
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
        iconKey: resolveItemIconKey(e.iconKey, e.name, cKey),
        reiconName: e.reiconName,
        customIconSvg: e.customIconSvg,
        isRedeemed,
        redeemedAt:
          e.scannedAt ||
          (isDepart
            ? attachedBand.fastboatDepartRedeemedAt
            : isReturn
            ? attachedBand.fastboatReturnRedeemedAt
            : undefined),
        kind: isDepart ? 'depart_boat' : isReturn ? 'return_boat' : 'entitlement',
        source: isPosAddon ? 'pos_addon' : 'package',
        sourceEntitlementId: e.id,
        allocatedRevenue: isPosAddon ? Number(e.allocatedRevenue || e.pointsPaid || 0) : 0,
        posOrderId: e.posOrderId,
        posOrderRef: e.posOrderRef,
        productId: e.productId,
        productDocId: e.productDocId,
        unitLabel: e.unitLabel,
        pointsPaid: Number(e.pointsPaid || 0),
        agentId: e.agentId,
        agentName: e.agentName,
        commissionPct: Number(e.commissionPct || 0),
        allocatedCommissionIDR: Number(e.allocatedCommissionIDR || 0),
      };
    };

    if (
      hasOnlyCoarseSingleItem &&
      matchedCategoryProduct?.includedItems &&
      matchedCategoryProduct.includedItems.length > 0
    ) {
      const coarseRedeemed =
        packageEntitlements.length === 1 &&
        (!packageEntitlements[0].active || packageEntitlements[0].status === 'inactive');

      matchedCategoryProduct.includedItems.forEach((inc, idx) => {
        const lower = String(inc.label || '').toLowerCase();
        const isDepart =
          lower.includes('bali - nusa penida') ||
          lower.includes('bali-nusa penida') ||
          lower.includes('bali → penida');
        const isReturn =
          lower.includes('nusa penida - bali') ||
          lower.includes('nusa penida-bali') ||
          lower.includes('penida → bali');
        const cKey: CategoryModuleKey = inc.categoryKey || (isDepart || isReturn ? 'boat' : 'tour');
        const rawCat = CATEGORY_MODULE_BY_KEY[cKey].checkpointCategory;
        const safeCat: ResolvedPackageItem['category'] =
          rawCat === 'Meal'
            ? 'Meal'
            : rawCat === 'Transport' || isDepart || isReturn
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
          isRedeemed: isDepart
            ? coarseRedeemed || attachedBand.fastboatDepartStatus === 'redeemed'
            : isReturn
            ? coarseRedeemed || attachedBand.fastboatReturnStatus === 'redeemed'
            : coarseRedeemed,
          redeemedAt: isDepart
            ? attachedBand.fastboatDepartRedeemedAt
            : isReturn
            ? attachedBand.fastboatReturnRedeemedAt
            : packageEntitlements[0]?.scannedAt,
          kind: isDepart ? 'depart_boat' : isReturn ? 'return_boat' : 'entitlement',
          source: 'package',
          allocatedRevenue: 0,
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
        const lowerLabel = String(d.label || '').toLowerCase();
        const isDepart =
          lowerLabel.includes('bali - nusa penida') ||
          lowerLabel.includes('bali-nusa penida');
        const isReturn =
          lowerLabel.includes('nusa penida - bali') ||
          lowerLabel.includes('nusa penida-bali');
        const cat: ResolvedPackageItem['category'] =
          d.category === 'Meal'
            ? 'Meal'
            : d.category === 'Transport' || d.category === 'Gate' || isDepart || isReturn
            ? 'Transport'
            : d.category === 'Equipment'
            ? 'Add-On'
            : 'Activity';
        const cKey: CategoryModuleKey =
          isDepart || isReturn
            ? 'boat'
            : resolveEntitlementCategoryKey({ name: d.label, category: cat });

        items.push({
          id: `bundled-${d.id || idx + 1}`,
          label: d.label,
          category: cat,
          categoryKey: cKey,
          iconKey: resolveItemIconKey(undefined, d.label, cKey),
          isRedeemed: isDepart
            ? coarseRedeemed || attachedBand.fastboatDepartStatus === 'redeemed'
            : isReturn
            ? coarseRedeemed || attachedBand.fastboatReturnStatus === 'redeemed'
            : coarseRedeemed,
          redeemedAt: isDepart
            ? attachedBand.fastboatDepartRedeemedAt
            : isReturn
            ? attachedBand.fastboatReturnRedeemedAt
            : packageEntitlements[0]?.scannedAt,
          kind: isDepart ? 'depart_boat' : isReturn ? 'return_boat' : 'entitlement',
          source: 'package',
          allocatedRevenue: 0,
        });
      });
    } else {
      packageEntitlements.forEach((e) => {
        items.push(mapStoredEntitlement(e));
      });
    }

    // Always append POS Add-On entitlements purchased separately with wristband points
    posAddonEntitlements.forEach((e) => {
      items.push(mapStoredEntitlement(e));
    });

    const redeemedCount = items.filter((i) => i.isRedeemed).length;
    return {
      packageTitle,
      bundledItems: items,
      redeemedCount,
      totalCount: items.length,
    };
  }, [attachedBand, attachedBooking, liveCategoryProducts]);

  const roleScopedRedeem = useMemo(() => {
    if (!roleCategoryModule) {
      return {
        visibleItems: resolvedPackageData.bundledItems,
        otherCounterItems: [] as ResolvedPackageItem[],
      };
    }
    const visibleItems = resolvedPackageData.bundledItems.filter(
      (item) => item.categoryKey === roleCategoryModule.key
    );
    const otherCounterItems = resolvedPackageData.bundledItems.filter(
      (item) => item.categoryKey !== roleCategoryModule.key
    );
    return { visibleItems, otherCounterItems };
  }, [resolvedPackageData.bundledItems, roleCategoryModule]);

  // Match a scanned payload to an active wristband in Firestore
  const handleAttachByScanPayload = useCallback(
    (rawPayload: string) => {
      const trimmed = rawPayload.trim();
      if (!trimmed) return;
      setScanError(null);
      setScanHintNotice(null);
      setActionFeedback(null);

      // Extract URL query params if a QR URL was scanned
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
      const allBands = Array.isArray(wristbands) ? wristbands : [];

      let matched = allBands.find((w) => {
        if (!w.uid) return false;
        return (
          w.uid.trim().toUpperCase() === upperRaw ||
          physicalIdsMatch(w.uid, searchToken) ||
          (parsedPhysical.canonical && physicalIdsMatch(w.uid, parsedPhysical.canonical))
        );
      });

      if (!matched) {
        const cleanInput = upperRaw.replace(/^#/, '');
        matched = allBands.find((w) => {
          const code = getBandCodeForDoc(w).toUpperCase().replace(/^#/, '');
          const bandBookingId = getBandBookingIdForDoc(w).toUpperCase();
          return (
            w.id.toUpperCase() === cleanInput ||
            code === cleanInput ||
            bandBookingId === cleanInput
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
          matched = allBands.find(
            (w) =>
              w.id === `rfid_${reg.lastBandBookingId}` ||
              getBandBookingIdForDoc(w) === reg.lastBandBookingId
          );
        }
      }

      if (!matched) {
        setScanError(
          `No active paired wristband found for "${searchToken}". Please verify the band has been written and paired to a booking.`
        );
        return;
      }

      if (matched.status === 'returned') {
        setScanError(
          `Band ${getBandCodeForDoc(matched)} (${matched.uid}) has already been returned & cleared.`
        );
        return;
      }

      playNfcBeep('ok', soundEnabled);
      setAttachedBandDocId(matched.id);
      setVerifiedByPhysicalScan(true);
      setScanInput('');
      setCartQty({});
      setActionFeedback({
        type: 'success',
        title: `Band Scanned: ${matched.guestName || 'Guest'} (${getBandCodeForDoc(matched)})`,
        detail: `${matched.tourTitle || 'Package Booking'} loaded — tap any item to auto-confirm.`,
      });
    },
    [wristbands, registeredBands, soundEnabled]
  );

  // Always-on Android Web NFC + USB HID continuous scanner (stays live across guests like a POS scanner)
  const redeemScanner = useContinuousNfcScanner({
    enabled: !showQrModal,
    cooldownMs: 1800,
    onScan: (payload) => {
      const candidate = payload.bandBookingId || payload.uid;
      if (candidate) {
        handleAttachByScanPayload(candidate);
      }
    },
    onReadError: (msg) => {
      playNfcBeep('err', soundEnabled);
      setScanError(msg);
    },
  });

  const handleBigTapBandButton = async () => {
    setScanError(null);
    setScanHintNotice(null);

    if (redeemScanner.status === 'tap_to_arm') {
      await redeemScanner.armScanner();
      return;
    }

    if (redeemScanner.status === 'scanning') {
      setScanHintNotice('Auto-scanner is live — just hold any customer wristband against the phone.');
      return;
    }

    scanInputRef.current?.focus();
    setScanHintNotice('USB & Manual Scanner Ready — tap the wristband on your USB reader or type the Band Code below.');
  };

  const handleOpenQrCamera = async () => {
    setShowQrModal(true);
    setQrCameraError(null);
    if (!deviceCaps.supportsCameraQr) {
      setQrCameraError('Camera access is unavailable on this browser. Enter Band Code manually.');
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
        setQrCameraError('Live camera open. On Safari/iOS, point your native Camera app at the QR pass or enter the code below.');
      }
    } catch (err: any) {
      setQrCameraError(err?.message || 'Camera permission denied.');
    }
  };

  const handleResetBand = () => {
    setAttachedBandDocId(null);
    setVerifiedByPhysicalScan(false);
    setCartQty({});
    setScanError(null);
    setScanHintNotice(null);
    setActionFeedback(null);
    setTimeout(() => scanInputRef.current?.focus(), 50);
  };

  // ---------------------------------------------------------------------------
  // 1. REDEEM HANDLER (Single-click activity redemption on bundled package item)
  // ---------------------------------------------------------------------------
  const handleRedeemBundledItem = async (item: ResolvedPackageItem) => {
    if (!attachedBand) return;
    if (enforcePhysicalScanOnly && !verifiedByPhysicalScan) {
      setScanError('Physical band scan required before redeeming.');
      return;
    }
    if (item.isRedeemed) return;

    setProcessingId(item.id);
    setActionFeedback(null);
    const nowIso = new Date().toISOString();
    const staffEmail = auth.currentUser?.email || 'field-staff';

    try {
      const updatedEntitlements: RfidEntitlementItem[] = resolvedPackageData.bundledItems.map(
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
            source: bItem.source || 'package',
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

      const entIdToRedeem = item.sourceEntitlementId || item.id;
      const bandRef = doc(db, 'rfid_wristbands', attachedBand.id);
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(bandRef);
        if (!snap.exists()) throw new Error('Wristband record not found.');
        const data = snap.data() as any;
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
                  };
                }
                return e;
              })
            : updatedEntitlements;
        const finalEnts = patchedFresh || freshEnts.length === 0 ? nextEnts : updatedEntitlements;
        const redeemedIdSet = new Set<string>(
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
              redeemedIdSet.has(String(e?.id || ''))
          );

        const updates: Record<string, any> = {
          entitlements: finalEnts,
          redeemedEntitlements: arrayUnion(entIdToRedeem),
          hasAnyRedemption: true,
          redeemed: freshAllDone,
          lastActionAt: nowIso,
          lastActionSummary: `Redeemed: ${item.label}`,
        };

        if (item.kind === 'depart_boat') {
          updates.fastboatDepartStatus = 'redeemed';
          updates.fastboatDepartRedeemedAt = nowIso;
        } else if (item.kind === 'return_boat') {
          updates.fastboatReturnStatus = 'redeemed';
          updates.fastboatReturnRedeemedAt = nowIso;
        }

        tx.update(bandRef, updates);
      });

      const bandBookingId = getBandBookingIdForDoc(attachedBand);
      const bandCode = getBandCodeForDoc(attachedBand);
      const isPosAddon = item.source === 'pos_addon';
      const bookingTotal = Number(attachedBooking?.totalAmount || 0);
      const paxCount = Math.max(
        1,
        Number(attachedBooking?.participants?.adults || 0) +
          Number(attachedBooking?.participants?.children || 0)
      );
      const perBandValue = bookingTotal > 0 ? bookingTotal / paxCount : 0;
      const pkgCount = Math.max(
        1,
        resolvedPackageData.bundledItems.filter((i) => i.source !== 'pos_addon').length
      );
      // Bundled package items carry 0 independent item price (full package price is recorded once on the booking)
      const allocatedRevenue = isPosAddon
        ? Math.round(Number(item.allocatedRevenue || item.pointsPaid || 0))
        : 0;

      await addDoc(collection(db, 'rfid_logs'), {
        uid: attachedBand.uid,
        bandBookingId,
        bandCode,
        bookingId: attachedBand.bookingId,
        guestName: attachedBand.guestName,
        action: `Redeemed${isPosAddon ? ' Add-On' : ''}: ${item.label}`,
        location: item.label,
        timestamp: nowIso,
        amount: allocatedRevenue,
        status: 'success',
        category: item.categoryKey,
        source: isPosAddon ? 'pos_addon' : 'package',
        ...(item.posOrderId ? { posOrderId: item.posOrderId } : {}),
        operatorEmail: staffEmail,
      });

      const hasRealBooking =
        Boolean(attachedBand.bookingId) && !attachedBand.bookingId.startsWith('WLK-');
      if (!isPosAddon && hasRealBooking) {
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
        const resolvedAgent = resolveBandAgentAttribution(attachedBand, attachedBooking, agents);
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
          source: isPosAddon ? 'pos_addon' : 'package',
          posOrderId: item.posOrderId,
          posOrderRef: item.posOrderRef,
          agentId: item.agentId || (isPosAddon ? resolvedAgent?.agentId : undefined),
          agentName: item.agentName || (isPosAddon ? resolvedAgent?.agentName : undefined),
          commissionPct: item.commissionPct,
          allocatedCommissionIDR: item.allocatedCommissionIDR,
          staffEmail,
        });
        if (isPosAddon && (item.posOrderId || item.posOrderRef)) {
          await reconcilePosOrderFromBand({
            posOrderId: item.posOrderId,
            posOrderRef: item.posOrderRef,
            bandDocId: attachedBand.id,
            fallbackRedeemedAt: nowIso,
            staffEmail,
          }).catch((err) => console.warn('[RedeemTopUpStation] pos_orders reconcile failed:', err));
        }
      } catch (err) {
        console.warn('[RedeemTopUpStation] Final revenue sync failed:', err);
      }

      playNfcBeep('ok', soundEnabled);
      setActionFeedback({
        type: 'success',
        title: `Confirmed: ${item.label}`,
        detail: `${attachedBand.guestName} (${getBandCodeForDoc(attachedBand)}) · Auto-confirmed`,
      });
    } catch (err: any) {
      playNfcBeep('err', soundEnabled);
      setActionFeedback({
        type: 'error',
        title: 'Redemption Failed',
        detail: err?.message || 'Could not update wristband in Firestore.',
      });
    } finally {
      setProcessingId(null);
    }
  };

  // ---------------------------------------------------------------------------
  // 2. PURCHASE HELPERS & HANDLER (Products by Category with Published Rate, Point Payment)
  // ---------------------------------------------------------------------------
  const filteredProducts = useMemo(() => {
    const q = productSearch.trim().toLowerCase();
    return catalogProducts.filter((p) => {
      if (roleCategoryModule && p.categoryKey !== roleCategoryModule.key) return false;
      if (!roleCategoryModule && selectedCategory !== 'ALL' && p.category !== selectedCategory) {
        return false;
      }
      if (q && !p.name.toLowerCase().includes(q) && !p.category.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [catalogProducts, roleCategoryModule, selectedCategory, productSearch]);

  const productsGroupedByCategory = useMemo(() => {
    if (roleCategoryModule) {
      if (filteredProducts.length === 0) return [];
      return [
        {
          category: roleCategoryModule.label as any,
          label: `${roleCategoryModule.fullTitle} Catalog`,
          items: filteredProducts,
        },
      ];
    }
    const groups: Array<{
      category: NfcCatalogProduct['category'];
      label: string;
      items: typeof filteredProducts;
    }> = [];
    for (const cat of CATEGORY_ORDER) {
      const items = filteredProducts.filter((p) => p.category === cat);
      if (items.length > 0) {
        groups.push({
          category: cat,
          label: CATEGORY_LABELS[cat] || cat,
          items,
        });
      }
    }
    return groups;
  }, [filteredProducts, roleCategoryModule]);

  const cartSummary = useMemo(() => {
    const lines: Array<{
      product: NfcCatalogProduct;
      qty: number;
      subtotalPts: number;
      subtotalIdr: number;
    }> = [];
    let totalPoints = 0;
    let totalPublishedIdr = 0;

    Object.entries(cartQty).forEach(([prodId, qty]) => {
      if (qty <= 0) return;
      const product = catalogProducts.find((p) => p.id === prodId);
      if (!product) return;
      const publishedIdr = Number(product.priceIdr || pointsToIdr(product.pointsCost));
      const pts = Number(product.pointsCost || idrToNfcCoins(publishedIdr));
      const subtotalPts = pts * qty;
      const subtotalIdr = publishedIdr * qty;
      totalPoints += subtotalPts;
      totalPublishedIdr += subtotalIdr;
      lines.push({ product, qty, subtotalPts, subtotalIdr });
    });

    return {
      lines,
      totalItems: lines.reduce((sum, l) => sum + l.qty, 0),
      totalPoints,
      totalPublishedIdr,
    };
  }, [cartQty, catalogProducts]);

  const currentPointsBalance = useMemo(
    () => getBandCoinBalance(attachedBand),
    [attachedBand]
  );
  const pointsShortfall = Math.max(0, cartSummary.totalPoints - currentPointsBalance);
  const hasEnoughPointsForPurchase =
    cartSummary.totalItems > 0 && currentPointsBalance >= cartSummary.totalPoints;

  const updateProductCartQty = (productId: string, delta: number) => {
    setCartQty((prev) => {
      const next = (prev[productId] || 0) + delta;
      if (next <= 0) {
        const clone = { ...prev };
        delete clone[productId];
        return clone;
      }
      return { ...prev, [productId]: next };
    });
  };

  const handleProcessPointPurchase = async () => {
    if (!attachedBand || cartSummary.lines.length === 0) return;
    if (enforcePhysicalScanOnly && !verifiedByPhysicalScan) {
      setScanError('Physical band scan required before processing purchase.');
      return;
    }

    if (currentPointsBalance < cartSummary.totalPoints) {
      setActionFeedback({
        type: 'error',
        title: `Insufficient Band Points (Short ${pointsShortfall.toLocaleString()} Pts)`,
        detail: 'Please switch to Top Up to add points before completing this purchase.',
      });
      return;
    }

    setProcessingPurchase(true);
    setActionFeedback(null);
    const itemSummary = cartSummary.lines
      .map((l) => `${l.qty}x ${l.product.name}`)
      .join(', ');

    try {
      const resolvedAgent = resolveBandAgentAttribution(attachedBand, attachedBooking, agents);
      const result = await executePointsOnlyAddonCheckout({
        attachedBand,
        lines: cartSummary.lines.map((l) => {
          const matchedCat = liveCategoryProducts.find((cp) => cp.id === l.product.id);
          const categoryKey: CategoryModuleKey =
            matchedCat?.categoryKey ||
            resolveEntitlementCategoryKey({
              name: l.product.name,
              category: l.product.category,
            });
          return {
            docId: l.product.id,
            productId: matchedCat?.sku || l.product.id.slice(0, 8).toUpperCase(),
            name: l.product.name,
            categoryKey,
            divisionCode:
              matchedCat?.divisionCode ||
              CATEGORY_MODULE_BY_KEY[categoryKey]?.divisionCode ||
              resolveDivisionFromCategory(`${l.product.category} ${l.product.name}`),
            unitPriceIdr: Math.round(Number(l.product.priceIdr || pointsToIdr(l.product.pointsCost))),
            unitPointPrice: Math.round(Number(l.product.pointsCost || idrToNfcCoins(l.product.priceIdr))),
            qty: l.qty,
            iconKey: matchedCat?.iconKey,
            reiconName: matchedCat?.reiconName,
            customIconSvg: matchedCat?.customIconSvg,
          };
        }),
        staffEmail: auth.currentUser?.email || 'field-staff',
        stationLabel: 'On-Site Add-On Station',
        agent: resolvedAgent,
      });

      setCartQty({});
      setActionFeedback({
        type: 'success',
        title: `Add-Ons Written to Band (-${result.totalPoints.toLocaleString()} Pts)`,
        detail: `${itemSummary} • ${result.orderRef} • Balance: ${result.remainingPoints.toLocaleString()} Pts (Ready for division staff redeem)`,
      });
    } catch (err: any) {
      setActionFeedback({
        type: 'error',
        title: 'Purchase Failed',
        detail: err?.message || 'Unable to process point payment.',
      });
    } finally {
      setProcessingPurchase(false);
    }
  };

  // ---------------------------------------------------------------------------
  // 3. TOP UP HANDLER (Counter Payment & Guest Point Top Up)
  // ---------------------------------------------------------------------------
  const parsedTopUpPoints = useMemo(() => {
    const n = parseInt(topUpPointsInput.replace(/[^0-9]/g, ''), 10);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }, [topUpPointsInput]);

  const topUpAmountIdr = useMemo(() => pointsToIdr(parsedTopUpPoints), [parsedTopUpPoints]);

  const parsedCashReceivedIdr = useMemo(() => {
    const n = parseInt(cashReceivedInput.replace(/[^0-9]/g, ''), 10);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }, [cashReceivedInput]);

  const cashChangeDueIdr = useMemo(() => {
    if (counterPaymentMethod !== 'Cash (IDR)' || parsedCashReceivedIdr <= 0) return 0;
    return Math.max(0, parsedCashReceivedIdr - topUpAmountIdr);
  }, [counterPaymentMethod, parsedCashReceivedIdr, topUpAmountIdr]);

  const handleProcessCounterTopUp = async () => {
    if (!attachedBand) return;
    if (enforcePhysicalScanOnly && !verifiedByPhysicalScan) {
      setScanError('Physical band scan required before topping up points.');
      return;
    }
    if (parsedTopUpPoints <= 0) {
      setActionFeedback({
        type: 'error',
        title: 'Invalid Top-Up Amount',
        detail: 'Enter a valid number of points to top up.',
      });
      return;
    }

    setProcessingTopUp(true);
    setActionFeedback(null);
    const nowIso = new Date().toISOString();

    try {
      const bandRef = doc(db, 'rfid_wristbands', attachedBand.id);
      let updatedPoints = 0;

      await runTransaction(db, async (tx) => {
        const snap = await tx.get(bandRef);
        if (!snap.exists()) throw new Error('Wristband record not found.');
        const data = snap.data() as StoredWristbandDoc;
        const currentPts = getBandCoinBalance(data);
        updatedPoints = currentPts + parsedTopUpPoints;
        const updatedIdr = pointsToIdr(updatedPoints);

        tx.update(bandRef, {
          pointsBalance: updatedPoints,
          walletBalance: updatedIdr,
          balance: updatedIdr,
          lastActionAt: nowIso,
          lastActionSummary: `Counter Top-Up: +${parsedTopUpPoints} Pts`,
        });
      });

      await addDoc(collection(db, 'nfc_transactions'), {
        type: 'TOP_UP',
        uid: attachedBand.uid,
        bandBookingId: getBandBookingIdForDoc(attachedBand),
        bandCode: getBandCodeForDoc(attachedBand),
        bookingId: attachedBand.bookingId,
        guestName: attachedBand.guestName,
        pointsDelta: parsedTopUpPoints,
        pointsBalanceAfter: updatedPoints,
        amountIdr: topUpAmountIdr,
        paymentMethod: counterPaymentMethod,
        receiptNote: counterReceiptNote.trim() || undefined,
        createdAt: nowIso,
        operatorEmail: auth.currentUser?.email || 'counter-staff',
      });

      await addDoc(collection(db, 'rfid_logs'), {
        uid: attachedBand.uid,
        bandBookingId: getBandBookingIdForDoc(attachedBand),
        bandCode: getBandCodeForDoc(attachedBand),
        bookingId: attachedBand.bookingId,
        guestName: attachedBand.guestName,
        action: `Counter Top-Up: +${parsedTopUpPoints.toLocaleString()} Pts via ${counterPaymentMethod}`,
        location: 'Counter Top-Up',
        timestamp: nowIso,
        amount: topUpAmountIdr,
        points: parsedTopUpPoints,
        status: 'success',
        category: 'topup',
        operatorEmail: auth.currentUser?.email || 'counter-staff',
      });

      await addDoc(collection(db, 'accounting_entries'), {
        date: nowIso.slice(0, 10),
        createdAt: nowIso,
        type: 'LIABILITY',
        category: 'NFC Wristband Deposit (Prepaid)',
        description: `Band Top-Up Deposit +${parsedTopUpPoints} Pts (${getBandCodeForDoc(attachedBand)} - ${attachedBand.guestName}) via ${counterPaymentMethod}`,
        amount: topUpAmountIdr,
        paymentMethod: counterPaymentMethod,
        bookingId: attachedBand.bookingId,
        reference: getBandBookingIdForDoc(attachedBand),
        status: 'POSTED',
      });

      // Post double-entry Cash -> NFC Point Liability auto-journal
      try {
        await executeAtomicNfcTap({
          idempotencyKey: `topup_${attachedBand.id}_${Date.now()}`,
          nfcUid: attachedBand.uid || getBandCodeForDoc(attachedBand),
          bandDocId: attachedBand.id,
          bookingId: attachedBand.bookingId,
          divisionCode: '00',
          tapMode: 'TOPUP_POINT',
          itemName: `Counter Top-Up (${counterPaymentMethod})`,
          qty: parsedTopUpPoints,
          amountIDR: topUpAmountIdr,
          deductBandBalanceInTransaction: false,
          staffName: auth.currentUser?.email || 'counter-staff',
        });
      } catch {
        // Non-blocking auto-journal sync
      }

      setCashReceivedInput('');
      setCounterReceiptNote('');
      setActionFeedback({
        type: 'success',
        title: `Top-Up Successful (+${parsedTopUpPoints.toLocaleString()} Pts)`,
        detail: `Payment of Rp ${topUpAmountIdr.toLocaleString('id-ID')} received via ${counterPaymentMethod}. New Balance: ${updatedPoints.toLocaleString()} Pts.`,
      });
    } catch (err: any) {
      setActionFeedback({
        type: 'error',
        title: 'Top-Up Failed',
        detail: err?.message || 'Unable to save counter top-up.',
      });
    } finally {
      setProcessingTopUp(false);
    }
  };

  // Active wristbands list for quick test scan in non-restricted Admin/Boss mode only
  const activeBandsList = useMemo(() => {
    const allDocs = Array.isArray(wristbands) ? wristbands : [];
    return allDocs.filter((w) => w.status === 'active').slice(0, 6);
  }, [wristbands]);

  return (
    <div className="w-full max-w-5xl mx-auto">
      {/* =====================================================================
          STATE A: NO BAND SCANNED YET — SIMPLE BIG-BUTTON HERO (MOBILE & DESKTOP)
         ===================================================================== */}
      {!attachedBand ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-10 shadow-xs space-y-6">
          {/* Clean Centered Heading */}
          <div className="text-center max-w-lg mx-auto space-y-1.5">
            <div className="flex items-center justify-center gap-2">
              <h1 className="text-xl sm:text-2xl font-bold text-slate-950 tracking-tight">
                {roleCategoryModule
                  ? `Band Scanner · ${roleCategoryModule.counterLabel}`
                  : 'Band Scanner'}
              </h1>
              {enforcePhysicalScanOnly && (
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-red-700 bg-red-50 border border-red-200 px-2 py-0.5 rounded-md">
                  <Lock className="w-3 h-3" />
                  Scan Required
                </span>
              )}
              {embedded && onClose && (
                <button
                  type="button"
                  onClick={onClose}
                  className="p-1.5 rounded-lg border border-slate-200 text-slate-500 hover:text-slate-900 cursor-pointer"
                  title="Close"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
            <p className="text-sm text-slate-500 font-medium">
              {roleCategoryModule
                ? `Tap a guest wristband to redeem ${roleCategoryModule.label} items, purchase ${roleCategoryModule.label} products with points, or top up on counter.`
                : 'Tap a guest wristband to redeem bundled items, purchase with points, or top up on counter.'}
            </p>
            <div className="pt-1 flex justify-center">
              <Link
                to="/redeem"
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-[#F0FDFA] hover:border-[#0F766E] text-xs font-semibold text-slate-700 hover:text-[#0F766E] transition-colors"
              >
                <Smartphone className="w-3.5 h-3.5" />
                <span>Open Mobile Redeem &amp; POS PWA (/redeem)</span>
              </Link>
            </div>
          </div>

          {/* BIG SIMPLE HERO BUTTONS: Tap Band Here + Scan QR Pass */}
          <div className="max-w-xl mx-auto grid grid-cols-1 md:grid-cols-12 gap-3.5">
            <button
              type="button"
              onClick={handleBigTapBandButton}
              className={`md:col-span-8 rounded-2xl p-6 sm:p-7 border-2 transition-all cursor-pointer flex flex-col items-center justify-center gap-2.5 text-center shadow-xs ${
                redeemScanner.status === 'scanning'
                  ? 'bg-[#F0FDFA] border-[#0F766E] text-[#0F766E]'
                  : 'bg-[#0F766E] border-[#0F766E] hover:bg-[#115E59] text-white'
              }`}
            >
              <div
                className={`h-13 w-13 rounded-2xl flex items-center justify-center relative ${
                  redeemScanner.status === 'scanning'
                    ? 'bg-[#0F766E] text-white'
                    : 'bg-white/15 text-white'
                }`}
              >
                <ScanLine className="w-7 h-7" />
                {redeemScanner.status === 'scanning' && (
                  <span className="absolute -top-1 -right-1 h-3 w-3 rounded-full bg-emerald-400 ring-2 ring-white animate-pulse" />
                )}
              </div>
              <div className="text-lg sm:text-xl font-bold tracking-tight">
                {redeemScanner.status === 'scanning'
                  ? 'Scanner Ready — Tap Customer Band'
                  : redeemScanner.status === 'tap_to_arm'
                  ? 'Tap Once to Enable Auto-Scanner'
                  : 'USB Scanner Ready — Tap Band'}
              </div>
              <p
                className={`text-xs sm:text-sm font-medium ${
                  redeemScanner.status === 'scanning' ? 'text-[#115E59]' : 'text-white/90'
                }`}
              >
                {redeemScanner.status === 'scanning'
                  ? 'Auto-detects bands continuously — tap an item to auto-confirm'
                  : redeemScanner.status === 'tap_to_arm'
                  ? 'Tap once to arm continuous Android NFC scanning'
                  : 'Hold band to USB reader or scan QR pass'}
              </p>
            </button>

            <button
              type="button"
              onClick={handleOpenQrCamera}
              className="md:col-span-4 rounded-2xl p-5 sm:p-6 border-2 border-slate-200 bg-white hover:border-slate-900 text-slate-950 transition-all cursor-pointer flex flex-col items-center justify-center gap-2 text-center"
            >
              <div className="h-12 w-12 rounded-2xl bg-slate-100 text-slate-900 flex items-center justify-center">
                <Camera className="w-6 h-6" />
              </div>
              <div className="text-base font-bold tracking-tight">Scan QR Pass</div>
              <p className="text-xs font-medium text-slate-500">
                Verify band via camera
              </p>
            </button>
          </div>

          {/* Status / Error / Manual Scan Fallback Bar */}
          <div className="max-w-xl mx-auto space-y-3">
            {scanHintNotice && !scanError && (
              <div className="p-3 rounded-xl bg-teal-50 border border-teal-200 text-teal-800 text-xs font-medium text-center">
                {scanHintNotice}
              </div>
            )}

            {scanError && (
              <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-medium flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                <span>{scanError}</span>
              </div>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleAttachByScanPayload(scanInput);
              }}
              className="flex gap-2"
            >
              <input
                ref={scanInputRef}
                type="text"
                value={scanInput}
                onChange={(e) => setScanInput(e.target.value)}
                placeholder="Or enter Band UID / #Code..."
                className="flex-1 px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#0F766E] focus:border-[#0F766E] tabular-nums"
                autoFocus
              />
              <button
                type="submit"
                className="px-5 py-2.5 bg-slate-900 hover:bg-slate-800 text-white text-xs sm:text-sm font-bold rounded-xl transition-colors cursor-pointer shrink-0"
              >
                Open
              </button>
            </form>

            {/* Quick Active Bands only for unrestricted Boss/Manager preview */}
            {!enforcePhysicalScanOnly && activeBandsList.length > 0 && (
              <div className="pt-2 text-center">
                <p className="text-[11px] font-semibold text-slate-400 mb-2">
                  Active Wristbands
                </p>
                <div className="flex flex-wrap justify-center gap-1.5">
                  {activeBandsList.map((b) => {
                    const code = getBandCodeForDoc(b);
                    return (
                      <button
                        key={b.id}
                        type="button"
                        onClick={() => handleAttachByScanPayload(b.uid || code)}
                        className="px-2.5 py-1 rounded-lg text-xs font-semibold border border-slate-200 bg-slate-50 hover:bg-teal-50 hover:border-teal-300 text-slate-700 transition-colors cursor-pointer tabular-nums"
                      >
                        {code} • {b.guestName?.split(' ')[0] || 'Guest'}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>
      ) : (
        /* =====================================================================
           STATE B: BAND SCANNED — SIMPLE 3-BUTTON ACTION WORKSPACE (MOBILE & DESKTOP)
           ===================================================================== */
        <div className="space-y-4">
          {/* Guest & Band Summary Bar + 3 Big Mode Buttons: Redeem | Purchase | Top Up */}
          <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-xs space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="w-11 h-11 rounded-xl bg-[#0F766E] text-white flex items-center justify-center shrink-0">
                  <CheckCircle2 className="w-6 h-6" />
                </div>
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-base sm:text-lg font-bold text-slate-950">
                      {attachedBand.guestName || 'Caspla Guest'}
                    </h2>
                    <span className="px-2 py-0.5 rounded-md text-xs font-bold bg-slate-100 text-slate-800 border border-slate-200 tabular-nums">
                      {getBandCodeForDoc(attachedBand)}
                    </span>
                    <span className="px-2 py-0.5 rounded-md text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                      {attachedBand.slotLabel || `${attachedBand.guestType || 'Adult'} #${attachedBand.slotIndex || 1}`}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {resolvedPackageData.packageTitle} • UID <span className="font-mono">{attachedBand.uid}</span>
                  </p>
                </div>
              </div>

              {/* Points Balance + Scan Next Band */}
              <div className="flex items-center justify-between sm:justify-end gap-3 pt-2 sm:pt-0 border-t sm:border-t-0 border-slate-100">
                <div className="text-left sm:text-right">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    Band Points
                  </div>
                  <div className="text-lg font-bold text-[#0F766E] tabular-nums leading-tight">
                    {currentPointsBalance.toLocaleString()} Pts{' '}
                    <span className="text-xs font-medium text-slate-500">
                      ({formatPointsAsIdr(currentPointsBalance)})
                    </span>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={handleResetBand}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-bold text-slate-800 transition-colors cursor-pointer shrink-0"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Scan Next</span>
                </button>
              </div>
            </div>

            {/* Mode Bar: Redeem | Purchase | (Top Up when authorized) */}
            <div className={`grid gap-2.5 ${canUseTopUp ? 'grid-cols-3' : 'grid-cols-2'}`}>
              <button
                type="button"
                onClick={() => setActiveTab('redeem')}
                className={`flex flex-col sm:flex-row items-center justify-center gap-1.5 sm:gap-2 py-3.5 px-3 rounded-xl border-2 text-xs sm:text-sm font-bold transition-all cursor-pointer ${
                  activeTab === 'redeem'
                    ? 'bg-[#0F766E] border-[#0F766E] text-white shadow-xs'
                    : 'bg-white border-slate-200 text-slate-800 hover:border-slate-400'
                }`}
              >
                <CheckCircle2 className="w-5 h-5 shrink-0" />
                <span>Redeem</span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('purchase')}
                className={`flex flex-col sm:flex-row items-center justify-center gap-1.5 sm:gap-2 py-3.5 px-3 rounded-xl border-2 text-xs sm:text-sm font-bold transition-all cursor-pointer ${
                  activeTab === 'purchase'
                    ? 'bg-[#0F766E] border-[#0F766E] text-white shadow-xs'
                    : 'bg-white border-slate-200 text-slate-800 hover:border-slate-400'
                }`}
              >
                <ShoppingBag className="w-5 h-5 shrink-0" />
                <span>Purchase</span>
                {cartSummary.totalItems > 0 && (
                  <span
                    className={`px-1.5 py-0.5 text-[11px] rounded-md tabular-nums ${
                      activeTab === 'purchase'
                        ? 'bg-amber-400 text-slate-950'
                        : 'bg-[#0F766E] text-white'
                    }`}
                  >
                    {cartSummary.totalItems}
                  </span>
                )}
              </button>

              {canUseTopUp && (
                <button
                  type="button"
                  onClick={() => setActiveTab('topup')}
                  className={`flex flex-col sm:flex-row items-center justify-center gap-1.5 sm:gap-2 py-3.5 px-3 rounded-xl border-2 text-xs sm:text-sm font-bold transition-all cursor-pointer ${
                    activeTab === 'topup'
                      ? 'bg-[#0F766E] border-[#0F766E] text-white shadow-xs'
                      : 'bg-white border-slate-200 text-slate-800 hover:border-slate-400'
                  }`}
                >
                  <Coins className="w-5 h-5 shrink-0" />
                  <span>Top Up</span>
                </button>
              )}
            </div>
          </div>

          {/* Feedback Banner */}
          {actionFeedback && (
            <div
              className={`p-3.5 rounded-2xl border flex items-start justify-between gap-3 ${
                actionFeedback.type === 'error'
                  ? 'bg-red-50 border-red-200 text-red-700'
                  : 'bg-emerald-50 border-emerald-200 text-emerald-800'
              }`}
            >
              <div className="flex items-start gap-2.5">
                {actionFeedback.type === 'error' ? (
                  <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                ) : (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                )}
                <div>
                  <div className="text-xs sm:text-sm font-bold">{actionFeedback.title}</div>
                  {actionFeedback.detail && (
                    <div className="text-xs mt-0.5 opacity-90">{actionFeedback.detail}</div>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setActionFeedback(null)}
                className="text-xs font-semibold opacity-70 hover:opacity-100 cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* =================================================================
              MODE 1: REDEEM (Package Booked + Bundled Item List)
             ================================================================= */}
          {activeTab === 'redeem' && (
            <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-xs">
              <div className="p-4 sm:p-5 bg-slate-50 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-xl bg-[#0F766E] text-white flex items-center justify-center shrink-0 mt-0.5">
                    {roleCategoryModule ? (
                      <ItemDomainIcon
                        iconKey={roleCategoryModule.defaultIconKey}
                        className="w-5 h-5"
                      />
                    ) : (
                      <Package className="w-5 h-5" />
                    )}
                  </div>
                  <div>
                    <div className="text-[11px] font-bold uppercase tracking-wider text-[#0F766E]">
                      {roleCategoryModule
                        ? `${roleCategoryModule.counterLabel} • Redeemable Items`
                        : 'Package Booking • Bundled Items'}
                    </div>
                    <h3 className="text-base sm:text-lg font-bold text-slate-900 mt-0.5">
                      {resolvedPackageData.packageTitle}
                    </h3>
                  </div>
                </div>

                <span className="px-3 py-1.5 rounded-xl text-xs font-bold bg-white border border-slate-200 text-slate-800 tabular-nums self-start sm:self-auto">
                  {roleScopedRedeem.visibleItems.filter((i) => i.isRedeemed).length} /{' '}
                  {roleScopedRedeem.visibleItems.length} Redeemed
                </span>
              </div>

              {roleScopedRedeem.visibleItems.length === 0 ? (
                <div className="p-8 text-center space-y-1.5">
                  <p className="text-sm font-semibold text-slate-800">
                    No {roleCategoryModule?.label} items included on this wristband.
                  </p>
                  <p className="text-xs text-slate-500">
                    Switch to Purchase to sell {roleCategoryModule?.label} add-ons using Band Points.
                  </p>
                </div>
              ) : (
                <div className="divide-y divide-slate-200">
                  {roleScopedRedeem.visibleItems.map((item) => {
                    const isProcessing = processingId === item.id;
                    const catMeta = CATEGORY_MODULE_BY_KEY[item.categoryKey];
                    const canTapToRedeem = !item.isRedeemed && !isProcessing;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        disabled={!canTapToRedeem}
                        onClick={() => {
                          if (canTapToRedeem) {
                            void handleRedeemBundledItem(item);
                          }
                        }}
                        className={`w-full text-left p-4 sm:px-5 flex items-center justify-between gap-3 transition-colors ${
                          item.isRedeemed
                            ? 'bg-slate-50/70 cursor-default'
                            : 'bg-white hover:bg-[#F0FDFA] active:bg-[#CCFBF1] cursor-pointer'
                        }`}
                      >
                        <div className="flex items-center gap-3.5 min-w-0">
                          <div
                            className={`w-11 h-11 rounded-xl border flex items-center justify-center shrink-0 relative ${
                              item.isRedeemed
                                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                : ITEM_ICON_BOX_CLASS[item.categoryKey]
                            }`}
                          >
                            <ItemDomainIcon
                              iconKey={item.iconKey}
                              reiconName={item.reiconName}
                              customIconSvg={item.customIconSvg}
                              className="w-5 h-5"
                            />
                            {item.isRedeemed && (
                              <span className="absolute -bottom-1 -right-1 w-4 h-4 rounded-full bg-emerald-600 text-white flex items-center justify-center ring-2 ring-white">
                                <Check className="w-2.5 h-2.5" />
                              </span>
                            )}
                          </div>
                          <div className="min-w-0">
                            <div
                              className={`text-sm sm:text-base font-semibold ${
                                item.isRedeemed ? 'text-slate-500 line-through' : 'text-slate-900'
                              }`}
                            >
                              {item.label}
                            </div>
                            <div className="flex flex-wrap items-center gap-2 mt-0.5 text-xs text-slate-500">
                              <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 font-medium text-[11px]">
                                {catMeta.label}
                              </span>
                              {item.isRedeemed && item.redeemedAt ? (
                                <span className="text-emerald-700 font-medium tabular-nums">
                                  Confirmed at{' '}
                                  {new Date(item.redeemedAt).toLocaleTimeString([], {
                                    hour: '2-digit',
                                    minute: '2-digit',
                                  })}
                                </span>
                              ) : (
                                <span className="text-[#0F766E] font-medium">
                                  Tap to auto-confirm
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="shrink-0">
                          {item.isRedeemed ? (
                            <span className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              Confirmed
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#0F766E] text-white text-xs sm:text-sm font-bold shadow-xs">
                              {isProcessing ? (
                                <>
                                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                                  <span>Confirming...</span>
                                </>
                              ) : (
                                <>
                                  <CheckCircle2 className="w-4 h-4" />
                                  <span>Redeem</span>
                                </>
                              )}
                            </span>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}

              {roleCategoryModule && roleScopedRedeem.otherCounterItems.length > 0 && (
                <div className="px-4 sm:px-5 py-3 bg-slate-50 border-t border-slate-200 text-xs text-slate-500">
                  <span className="font-semibold text-slate-700">Other counter items on this band: </span>
                  {roleScopedRedeem.otherCounterItems
                    .map((i) => `${i.label} (${CATEGORY_MODULE_BY_KEY[i.categoryKey].label})`)
                    .join(' · ')}
                </div>
              )}
            </div>
          )}

          {/* =================================================================
              MODE 2: PURCHASE (All Products by Category with Published Rate, Point Payment)
             ================================================================= */}
          {activeTab === 'purchase' && (
            <div className="space-y-4">
              <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                  <div>
                    <h3 className="text-base font-bold text-slate-900">
                      {roleCategoryModule
                        ? `${roleCategoryModule.fullTitle} Products (Published Rate)`
                        : 'Available Products (Published Rate)'}
                    </h3>
                    <p className="text-xs text-slate-500">
                      {roleCategoryModule
                        ? `Showing ${roleCategoryModule.label} products for your counter. Pay using guest Band Points.`
                        : 'Select products by category and process purchase using guest Band Points.'}
                    </p>
                  </div>
                  <div className="relative w-full sm:w-60">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={productSearch}
                      onChange={(e) => setProductSearch(e.target.value)}
                      placeholder="Search products..."
                      className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#0F766E]"
                    />
                  </div>
                </div>

                {!roleCategoryModule && (
                  <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                    <button
                      type="button"
                      onClick={() => setSelectedCategory('ALL')}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold shrink-0 transition-colors cursor-pointer ${
                        selectedCategory === 'ALL'
                          ? 'bg-[#0F766E] text-white'
                          : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
                      }`}
                    >
                      All Categories
                    </button>
                    {CATEGORY_ORDER.map((cat) => (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => setSelectedCategory(cat)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-bold shrink-0 transition-colors cursor-pointer ${
                          selectedCategory === cat
                            ? 'bg-[#0F766E] text-white'
                            : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
                        }`}
                      >
                        {cat}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {cartSummary.totalItems > 0 && (
                <div className="bg-white border-2 border-[#0F766E] rounded-2xl p-4 shadow-sm space-y-3">
                  <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
                    <div className="flex items-center gap-2">
                      <ShoppingBag className="w-4 h-4 text-[#0F766E]" />
                      <span className="text-sm font-bold text-slate-900">
                        Selected Purchase ({cartSummary.totalItems} item{cartSummary.totalItems > 1 ? 's' : ''})
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setCartQty({})}
                      className="text-xs font-semibold text-slate-500 hover:text-red-600 cursor-pointer"
                    >
                      Clear Selection
                    </button>
                  </div>

                  <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                    {cartSummary.lines.map((line) => (
                      <div
                        key={line.product.id}
                        className="flex items-center justify-between text-xs py-1 border-b border-slate-100 last:border-0"
                      >
                        <div className="font-medium text-slate-800 truncate pr-2">
                          {line.qty}× {line.product.name}
                        </div>
                        <div className="flex items-center gap-3 shrink-0 tabular-nums">
                          <span className="text-slate-500">
                            Rp {line.subtotalIdr.toLocaleString('id-ID')}
                          </span>
                          <span className="font-bold text-[#0F766E]">
                            {line.subtotalPts.toLocaleString()} Pts
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                    <div>
                      <div className="text-xs text-slate-500">
                        Total Published Rate:{' '}
                        <strong className="text-slate-800 tabular-nums">
                          Rp {cartSummary.totalPublishedIdr.toLocaleString('id-ID')}
                        </strong>
                      </div>
                      <div className="text-sm font-bold text-slate-900 tabular-nums mt-0.5">
                        Point Payment Required:{' '}
                        <span className="text-[#0F766E]">
                          {cartSummary.totalPoints.toLocaleString()} Pts
                        </span>{' '}
                        <span className="text-xs font-normal text-slate-500">
                          (Band Balance: {currentPointsBalance.toLocaleString()} Pts)
                        </span>
                      </div>
                    </div>

                    {hasEnoughPointsForPurchase ? (
                      <button
                        type="button"
                        onClick={handleProcessPointPurchase}
                        disabled={processingPurchase}
                        className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-xs sm:text-sm font-bold shadow-xs transition-colors cursor-pointer disabled:opacity-50 shrink-0"
                      >
                        {processingPurchase ? (
                          <>
                            <RefreshCw className="w-4 h-4 animate-spin" />
                            <span>Processing...</span>
                          </>
                        ) : (
                          <>
                            <Coins className="w-4 h-4" />
                            <span>
                              Pay with Points (-{cartSummary.totalPoints.toLocaleString()} Pts)
                            </span>
                          </>
                        )}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setTopUpPointsInput(String(pointsShortfall));
                          setActiveTab('topup');
                        }}
                        className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-bold transition-colors cursor-pointer shrink-0"
                      >
                        <span>Top Up Shortfall (+{pointsShortfall.toLocaleString()} Pts)</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>

                  {!hasEnoughPointsForPurchase && (
                    <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-medium flex items-center gap-2">
                      <ShieldAlert className="w-4 h-4 text-red-600 shrink-0" />
                      <span>
                        Insufficient points on wristband! Guest needs{' '}
                        <strong className="tabular-nums">{cartSummary.totalPoints.toLocaleString()} Pts</strong>{' '}
                        but only has{' '}
                        <strong className="tabular-nums">{currentPointsBalance.toLocaleString()} Pts</strong>{' '}
                        (Short {pointsShortfall.toLocaleString()} Pts). Top up points first to complete purchase.
                      </span>
                    </div>
                  )}
                </div>
              )}

              {catalogLoading ? (
                <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center text-xs text-slate-500">
                  Loading published product catalog...
                </div>
              ) : productsGroupedByCategory.length === 0 ? (
                <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center text-xs text-slate-500">
                  No products match your filter.
                </div>
              ) : (
                <div className="space-y-4">
                  {productsGroupedByCategory.map((group) => (
                    <div
                      key={group.category}
                      className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-xs"
                    >
                      <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <span className="px-2 py-0.5 rounded-md bg-[#0F766E] text-white text-[11px] font-bold">
                            {group.category}
                          </span>
                          <h4 className="text-xs sm:text-sm font-bold text-slate-900">
                            {group.label}
                          </h4>
                        </div>
                        <span className="text-[11px] font-semibold text-slate-500">
                          Published Rate • Point Cost
                        </span>
                      </div>

                      <div className="divide-y divide-slate-100">
                        {group.items.map((prod) => {
                          const qty = cartQty[prod.id] || 0;
                          const publishedRateIdr = Number(
                            prod.priceIdr || pointsToIdr(prod.pointsCost)
                          );
                          const ptsCost = Number(
                            prod.pointsCost || idrToNfcCoins(publishedRateIdr)
                          );

                          return (
                            <div
                              key={prod.id}
                              className={`p-3.5 sm:px-4 flex items-center justify-between gap-3 transition-colors ${
                                qty > 0 ? 'bg-teal-50/40' : 'hover:bg-slate-50/60'
                              }`}
                            >
                              <div className="flex items-center gap-3 min-w-0">
                                <div
                                  className={`w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 ${
                                    ITEM_ICON_BOX_CLASS[prod.categoryKey || 'tour']
                                  }`}
                                >
                                  <ItemDomainIcon
                                    iconKey={prod.iconKey || 'tour'}
                                    reiconName={prod.reiconName}
                                    customIconSvg={prod.customIconSvg}
                                    className="w-5 h-5"
                                  />
                                </div>
                                <div className="min-w-0">
                                  <div className="text-xs sm:text-sm font-semibold text-slate-900 truncate">
                                    {prod.name}
                                  </div>
                                  <div className="flex flex-wrap items-center gap-2 mt-1 text-xs tabular-nums">
                                    <span className="font-bold text-slate-800">
                                      Published Rate: Rp {publishedRateIdr.toLocaleString('id-ID')}
                                    </span>
                                    <span className="text-slate-300">•</span>
                                    <span className="px-2 py-0.5 rounded-md bg-teal-50 text-teal-800 border border-teal-200 font-bold text-[11px]">
                                      {ptsCost.toLocaleString()} Pts
                                    </span>
                                  </div>
                                </div>
                              </div>

                              <div className="shrink-0">
                                {qty === 0 ? (
                                  <button
                                    type="button"
                                    onClick={() => updateProductCartQty(prod.id, 1)}
                                    className="inline-flex items-center gap-1 px-3.5 py-2 rounded-xl border border-[#0F766E] text-[#0F766E] hover:bg-[#0F766E] hover:text-white text-xs font-bold transition-colors cursor-pointer"
                                  >
                                    <Plus className="w-3.5 h-3.5" />
                                    <span>Add</span>
                                  </button>
                                ) : (
                                  <div className="inline-flex items-center gap-1.5 bg-white border border-[#0F766E] rounded-xl p-1">
                                    <button
                                      type="button"
                                      onClick={() => updateProductCartQty(prod.id, -1)}
                                      className="w-7 h-7 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 flex items-center justify-center cursor-pointer"
                                    >
                                      <Minus className="w-3.5 h-3.5" />
                                    </button>
                                    <span className="w-6 text-center text-xs font-bold text-slate-900 tabular-nums">
                                      {qty}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => updateProductCartQty(prod.id, 1)}
                                      className="w-7 h-7 rounded-lg bg-[#0F766E] hover:bg-[#115E59] text-white flex items-center justify-center cursor-pointer"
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
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* =================================================================
              MODE 3: TOP UP (Top up guest points & accept payment on counter)
             ================================================================= */}
          {activeTab === 'topup' && (
            <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-xs space-y-5">
              <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-4">
                <div>
                  <div className="text-[11px] font-bold uppercase tracking-wider text-[#0F766E]">
                    Counter Point Top-Up
                  </div>
                  <h3 className="text-base sm:text-lg font-bold text-slate-900 mt-0.5">
                    Top Up Guest Points & Accept Counter Payment
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Conversion rate: <strong>1 Point = Rp 1.000</strong>. Points are credited immediately to the scanned band.
                  </p>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-2">
                  1. Select or Enter Top-Up Points
                </label>
                <div className="grid grid-cols-3 sm:grid-cols-5 gap-2 mb-3">
                  {QUICK_TOPUP_POINTS.map((pts) => {
                    const active = parsedTopUpPoints === pts;
                    return (
                      <button
                        key={pts}
                        type="button"
                        onClick={() => setTopUpPointsInput(String(pts))}
                        className={`p-2.5 rounded-xl border text-center transition-all cursor-pointer tabular-nums ${
                          active
                            ? 'bg-[#0F766E] text-white border-[#0F766E] shadow-xs'
                            : 'bg-slate-50 hover:bg-slate-100 text-slate-800 border-slate-200'
                        }`}
                      >
                        <div className="text-xs sm:text-sm font-bold">+{pts.toLocaleString()} Pts</div>
                        <div className={`text-[11px] ${active ? 'text-teal-100' : 'text-slate-500'}`}>
                          Rp {(pts * 1000).toLocaleString('id-ID')}
                        </div>
                      </button>
                    );
                  })}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-500 mb-1">
                      Points to Add (Pts)
                    </label>
                    <input
                      type="number"
                      min={1}
                      value={topUpPointsInput}
                      onChange={(e) => setTopUpPointsInput(e.target.value)}
                      className="w-full px-3.5 py-2.5 text-sm font-bold border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#0F766E] tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-500 mb-1">
                      Counter Payment Amount Due (IDR)
                    </label>
                    <div className="w-full px-3.5 py-2.5 text-sm font-bold bg-slate-100 border border-slate-200 rounded-xl text-slate-900 tabular-nums">
                      Rp {topUpAmountIdr.toLocaleString('id-ID')}
                    </div>
                  </div>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-2">
                  2. Counter Payment Method
                </label>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {(
                    [
                      { id: 'Cash (IDR)', icon: Banknote },
                      { id: 'QRIS', icon: QrCode },
                      { id: 'Card / EDC', icon: CreditCard },
                      { id: 'Bank Transfer', icon: Wallet },
                    ] as const
                  ).map(({ id, icon: Icon }) => {
                    const active = counterPaymentMethod === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setCounterPaymentMethod(id)}
                        className={`flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl border text-xs font-bold transition-all cursor-pointer ${
                          active
                            ? 'bg-[#0F766E] text-white border-[#0F766E] shadow-xs'
                            : 'bg-white hover:bg-slate-50 text-slate-700 border-slate-200'
                        }`}
                      >
                        <Icon className="w-4 h-4 shrink-0" />
                        <span>{id}</span>
                      </button>
                    );
                  })}
                </div>

                {counterPaymentMethod === 'Cash (IDR)' && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-3 p-3 rounded-xl bg-slate-50 border border-slate-200">
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        Cash Received from Guest (Optional IDR)
                      </label>
                      <input
                        type="number"
                        value={cashReceivedInput}
                        onChange={(e) => setCashReceivedInput(e.target.value)}
                        placeholder={`e.g. ${topUpAmountIdr}`}
                        className="w-full px-3 py-2 text-xs font-semibold bg-white border border-slate-300 rounded-lg tabular-nums"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        Change Due to Guest
                      </label>
                      <div className="px-3 py-2 text-xs font-bold bg-white border border-slate-200 rounded-lg text-emerald-700 tabular-nums">
                        Rp {cashChangeDueIdr.toLocaleString('id-ID')}
                      </div>
                    </div>
                  </div>
                )}

                <div className="mt-3">
                  <label className="block text-[11px] font-semibold text-slate-500 mb-1">
                    Counter Receipt / Reference Note (Optional)
                  </label>
                  <input
                    type="text"
                    value={counterReceiptNote}
                    onChange={(e) => setCounterReceiptNote(e.target.value)}
                    placeholder="e.g. Receipt # or EDC approval code"
                    className="w-full px-3.5 py-2 text-xs border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#0F766E]"
                  />
                </div>
              </div>

              <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="text-xs text-slate-500 tabular-nums">
                    Current Balance: <strong>{currentPointsBalance.toLocaleString()} Pts</strong>
                    {' → '}New Balance:{' '}
                    <strong className="text-[#0F766E]">
                      {(currentPointsBalance + parsedTopUpPoints).toLocaleString()} Pts
                    </strong>
                  </div>
                  <div className="text-sm font-bold text-slate-900 tabular-nums">
                    Collect on Counter: Rp {topUpAmountIdr.toLocaleString('id-ID')} ({counterPaymentMethod})
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  {cartSummary.totalItems > 0 && (
                    <button
                      type="button"
                      onClick={() => setActiveTab('purchase')}
                      className="px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-xs font-bold text-slate-700 cursor-pointer"
                    >
                      Back to Purchase ({cartSummary.totalItems})
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={handleProcessCounterTopUp}
                    disabled={processingTopUp || parsedTopUpPoints <= 0}
                    className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-xs sm:text-sm font-bold shadow-xs transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {processingTopUp ? (
                      <>
                        <RefreshCw className="w-4 h-4 animate-spin" />
                        <span>Processing Top-Up...</span>
                      </>
                    ) : (
                      <>
                        <Sparkles className="w-4 h-4" />
                        <span>
                          Accept Payment & Top Up (+{parsedTopUpPoints.toLocaleString()} Pts)
                        </span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Camera QR Pass Modal */}
      {showQrModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full overflow-hidden shadow-xl border border-slate-200">
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Camera className="w-4 h-4 text-[#0F766E]" />
                <span className="text-sm font-bold text-slate-900">Scan QR Pass</span>
              </div>
              <button
                type="button"
                onClick={closeQrScanner}
                className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 space-y-3">
              <div className="rounded-xl overflow-hidden bg-slate-900 aspect-square flex items-center justify-center relative">
                <video
                  ref={qrVideoRef}
                  playsInline
                  muted
                  className="w-full h-full object-cover"
                />
              </div>

              {qrCameraError && (
                <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-medium">
                  {qrCameraError}
                </div>
              )}

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const val = scanInput.trim();
                  if (val) {
                    closeQrScanner();
                    handleAttachByScanPayload(val);
                  }
                }}
                className="flex gap-2"
              >
                <input
                  type="text"
                  value={scanInput}
                  onChange={(e) => setScanInput(e.target.value)}
                  placeholder="Enter code from pass..."
                  className="flex-1 px-3 py-2 text-xs border border-slate-300 rounded-xl"
                />
                <button
                  type="submit"
                  className="px-4 py-2 rounded-xl bg-[#0F766E] text-white text-xs font-bold cursor-pointer"
                >
                  Open
                </button>
              </form>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
