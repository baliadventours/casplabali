import React, { useState, useEffect, useMemo } from 'react';
import { db, auth } from '../../lib/firebase';
import { collection, addDoc, getDocs, limit, onSnapshot, query, serverTimestamp } from 'firebase/firestore';
import {
  Tour,
  Booking,
  BookedLineItem,
  AgentProfile,
  AgentProductContract,
  ProductPackage,
  ProductInclusionItem,
  CommissionType,
  RedeemCheckpointCategory,
} from '../../types';
import * as Icons from 'lucide-react';
import { cn, formatPrice, getCurrencySymbol, resolvePackagePricing } from '../../lib/utils';
import {
  deriveAgentLoginEmail,
  findDuplicateAgent,
  GeneratedAgentCredentials,
  generateSecureAgentPassword,
  normalizeAgentEmail,
  provisionAgentLoginAccount,
} from '../../lib/agentAccountProvisioning';
import AgentCredentialsModal from './AgentCredentialsModal';
import {
  CATEGORY_MODULE_BY_KEY,
  CategoryModuleKey,
  CategoryProductDoc,
  computeProductCommission,
} from '../../lib/categoryModules';
import {
  issueRfidAndSyncBookingToLedger,
  BookingSourceChannel,
  normalizeBookingSourceLabel,
  resolveCustomerIdFromBooking,
  deductInventoryForBooking,
} from '../../plugins/PluginContext';
import {
  COMMISSION_TYPE_LABELS,
  calculateCommissionBreakdown,
  computeAgentPerformance,
  countBookedProductUnits,
  resolveAgentTier,
  resolveLockedGuestReferral,
  useCommissionTiers,
} from '../../lib/commissionEngine';
import {
  computeBlendedCommissionPct,
  findAgentProductContractStrict,
  resolveCanonicalAgentUnitPricing,
} from '../../lib/pricingEngine';
import { StoredWristbandDoc } from './nfcHubHelpers';
import { COUNTRIES } from '../../constants';
import RfidHardwareWriterModal from './RfidHardwareWriterModal';
import EntitySearchCombobox from './EntitySearchCombobox';
import {
  BookingPaymentStatus,
  ensureBookingInvoice,
  getPaymentStatusMeta,
  inferPaymentTermType,
  isInvoicePaymentMethod,
  isOtaSettlementPaymentMethod,
  PAYMENT_STATUS_OPTIONS,
} from '../../lib/bookingPayment';
import { useOtaChannels } from '../../lib/otaChannels';

interface ManualBookingModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
  tours: Tour[];
  canProcessPayments?: boolean;
}

type CatalogTabId = 'tour' | 'activity' | 'boat' | 'meal' | 'rental' | 'merchandise';

interface LiveInventoryItem {
  id: string;
  title: string;
  subtitle?: string;
  sku?: string;
  category: 'tour' | 'activity' | 'meal' | 'rental' | 'merchandise';
  sourceCategoryKey?: CategoryModuleKey;
  price: number;
  agentPrice?: number;
  commissionPct?: number;
  childPrice?: number;
  cogsIDR?: number;
  packages?: ProductPackage[];
  timeSlots?: string[];
  redeemableItems?: ProductInclusionItem[];
}

function resolveAgentContractMode(agent?: AgentProfile | null): 'commission' | 'net_rate' {
  if (!agent) return 'commission';
  if (agent.contractMode === 'net_rate' || agent.pricingMode === 'NET_RATE') {
    return 'net_rate';
  }
  return 'commission';
}

function findAgentProductContract(
  agent: AgentProfile | null | undefined,
  item: { itemId?: string; id?: string; sku?: string; title?: string }
): AgentProductContract | null {
  return findAgentProductContractStrict(agent, item);
}

function resolveAgentAwareItemPrices(
  item: LiveInventoryItem,
  pkgObj: ProductPackage | undefined,
  totalPax: number,
  adultsCount: number,
  childrenCount: number,
  attributionMode: 'walkin' | 'agent' | 'ota',
  activeAgent: AgentProfile | null
): { adultPrice: number; childPrice: number; isNetRateApplied: boolean } {
  const baseResolved = resolvePackagePricing(
    pkgObj,
    totalPax,
    item.price,
    adultsCount,
    childrenCount
  );
  const pubAdult = Number(baseResolved.adultPrice || 0);
  const pubChild = Number(pkgObj ? baseResolved.childPrice : (item.childPrice ?? pubAdult));

  if (attributionMode === 'agent' && resolveAgentContractMode(activeAgent) === 'net_rate') {
    const resolvedNet = resolveCanonicalAgentUnitPricing({
      agent: activeAgent,
      item,
      publishedPriceIDR: pubAdult,
      baseNetPriceIDR: Number(item.agentPrice || 0),
    });
    const contractedNet = resolvedNet.unitPayableIDR;
    const childRatio = pubAdult > 0 && pubChild !== pubAdult ? pubChild / pubAdult : 1;
    return {
      adultPrice: contractedNet,
      childPrice: Math.round(contractedNet * childRatio),
      isNetRateApplied: true,
    };
  }

  return {
    adultPrice: pubAdult,
    childPrice: pubChild,
    isNetRateApplied: false,
  };
}

function mapCategoryProductToInventoryItem(
  cp: CategoryProductDoc,
  bookedCategory: LiveInventoryItem['category']
): LiveInventoryItem {
  const publishedPrice = Math.max(0, Number(cp.publishedPrice || 0));
  const netAgentPrice = Math.max(0, Number(cp.netAgentPrice || publishedPrice));
  const comm = computeProductCommission(publishedPrice, netAgentPrice, cp.commissionRatePct);

  const redeemableItems: ProductInclusionItem[] =
    Array.isArray(cp.includedItems) && cp.includedItems.length > 0
      ? cp.includedItems.map((inc, idx) => {
          const checkpointCat: RedeemCheckpointCategory =
            inc.categoryKey === 'boat'
              ? 'Transport'
              : inc.categoryKey === 'fnb'
              ? 'Meal'
              : 'Activity';
          return {
            id: `${cp.id}_inc_${idx}`,
            label: inc.label,
            name: inc.label,
            title: inc.label,
            category: checkpointCat,
            redeemable: true,
            order: idx + 1,
            categoryKey: inc.categoryKey,
            divisionCode: inc.divisionCode,
            ...(inc.iconKey ? { iconKey: inc.iconKey } : {}),
            ...(inc.reiconName ? { reiconName: inc.reiconName } : {}),
            ...(inc.customIconSvg ? { customIconSvg: inc.customIconSvg } : {}),
            allocatedRevenue: 0,
          };
        })
      : [
          {
            id: `${cp.id}_main`,
            label: cp.redeemLabel || cp.name,
            name: cp.redeemLabel || cp.name,
            title: cp.redeemLabel || cp.name,
            category: CATEGORY_MODULE_BY_KEY[cp.categoryKey]?.checkpointCategory || 'Activity',
            redeemable: true,
            order: 1,
            categoryKey:
              cp.categoryKey === 'boat' ||
              cp.categoryKey === 'watersport' ||
              cp.categoryKey === 'fnb'
                ? cp.categoryKey
                : 'tour',
            divisionCode: cp.divisionCode,
            ...(cp.iconKey ? { iconKey: cp.iconKey } : {}),
            ...(cp.reiconName ? { reiconName: cp.reiconName } : {}),
            ...(cp.customIconSvg ? { customIconSvg: cp.customIconSvg } : {}),
            allocatedRevenue: publishedPrice,
          },
        ];

  const inclusionLabels = redeemableItems.map((item) => item.label);
  const packages: ProductPackage[] = [
    {
      id: `${cp.id}_published`,
      name: 'Published Rate',
      inclusions: inclusionLabels,
      pricingMode: 'flat',
      tiers: [],
      flatAdultPrice: publishedPrice,
      flatChildPrice: publishedPrice,
      redeemableItems,
    },
  ];
  if (netAgentPrice > 0 && netAgentPrice !== publishedPrice) {
    packages.push({
      id: `${cp.id}_agent`,
      name: `Agent Rate (${comm.pct}% comm)`,
      inclusions: inclusionLabels,
      pricingMode: 'flat',
      tiers: [],
      flatAdultPrice: netAgentPrice,
      flatChildPrice: netAgentPrice,
      redeemableItems,
    });
  }

  return {
    id: cp.id,
    title: cp.name,
    subtitle: cp.description || cp.subtitle,
    sku: cp.sku,
    category: bookedCategory,
    sourceCategoryKey: cp.categoryKey,
    price: publishedPrice,
    agentPrice: netAgentPrice,
    commissionPct: comm.pct,
    childPrice: publishedPrice,
    packages,
    timeSlots: cp.scheduleSlot ? [cp.scheduleSlot] : undefined,
    redeemableItems,
  };
}

export default function ManualBookingModal({
  isOpen,
  onClose,
  onSuccess,
  tours,
  canProcessPayments = false,
}: ManualBookingModalProps) {
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [createdBookingForRfid, setCreatedBookingForRfid] = useState<Booking | null>(null);
  const [isHardwareWriterOpen, setIsHardwareWriterOpen] = useState(false);

  // Live Catalog & Agent Data
  const [liveCategoryProducts, setLiveCategoryProducts] = useState<CategoryProductDoc[]>([]);
  const [liveFirestoreTours, setLiveFirestoreTours] = useState<Tour[]>([]);
  const [liveActivities, setLiveActivities] = useState<LiveInventoryItem[]>([]);
  const [liveMeals, setLiveMeals] = useState<LiveInventoryItem[]>([]);
  const [liveRentals, setLiveRentals] = useState<LiveInventoryItem[]>([]);
  const [liveMerch, setLiveMerch] = useState<LiveInventoryItem[]>([]);
  const [savedAgents, setSavedAgents] = useState<AgentProfile[]>([]);
  const [crmContacts, setCrmContacts] = useState<any[]>([]);
  const [existingBookings, setExistingBookings] = useState<Booking[]>([]);
  const [existingWristbands, setExistingWristbands] = useState<StoredWristbandDoc[]>([]);
  const { tiers: commissionTiers } = useCommissionTiers();

  // 1. Wizard, Guest & Schedule State
  const [wizardStep, setWizardStep] = useState<'channel' | 'partner' | 'details' | 'payment' | 'success'>('channel');
  const [createdSummary, setCreatedSummary] = useState<{
    id: string;
    bookingRef: string;
    channelLabel: string;
    guestName: string;
    tourDate: string;
    tourTime: string;
    paxCount: number;
    itemCount: number;
    paymentMethod: string;
    paymentStatusLabel: string;
    totalDue: number;
    commissionAmount: number;
    isNetRateAgent: boolean;
    invoiceAutoCreated: boolean;
  } | null>(null);
  const [copiedBookingRef, setCopiedBookingRef] = useState(false);
  const [selectedExistingCustomerId, setSelectedExistingCustomerId] = useState<string>('');
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [nationality, setNationality] = useState('Indonesia');
  const [needsPickup, setNeedsPickup] = useState<boolean>(false);
  const [pickupAddress, setPickupAddress] = useState('');
  const [tourDate, setTourDate] = useState<string>(() => new Date().toISOString().split('T')[0]);
  const [tourTime, setTourTime] = useState<string>('09:00 AM');
  const [adults, setAdults] = useState<number>(2);
  const [children, setChildren] = useState<number>(0);

  // 2. Products & Packages Selector State
  const [activeCatalogTab, setActiveCatalogTab] = useState<CatalogTabId>('tour');
  const [selectedItemId, setSelectedItemId] = useState<string>('');
  const [hasUserPickedItem, setHasUserPickedItem] = useState<boolean>(false);
  const [selectedPkgName, setSelectedPkgName] = useState<string>('');
  const [bookedItems, setBookedItems] = useState<BookedLineItem[]>([]);

  // 3. Source, Agent & Payment State
  const { activeChannels: otaChannelsList } = useOtaChannels();
  const [attributionMode, setAttributionMode] = useState<'walkin' | 'agent' | 'ota'>('walkin');
  const [selectedAgentId, setSelectedAgentId] = useState<string>('');
  const [agentSearchQuery, setAgentSearchQuery] = useState<string>('');
  const [commissionType, setCommissionType] = useState<CommissionType>('percentage');
  const [commissionPercent, setCommissionPercent] = useState<number>(0);
  const [fixedPerProductAmount, setFixedPerProductAmount] = useState<number>(100000);
  const [customCommissionAmount, setCustomCommissionAmount] = useState<number>(0);
  const [manualCommissionAmount, setManualCommissionAmount] = useState<number>(0);
  const [hasManualCommissionOverride, setHasManualCommissionOverride] = useState<boolean>(false);
  const [otaChannelName, setOtaChannelName] = useState<BookingSourceChannel>('OTA - Viator');
  const [otaRef, setOtaRef] = useState<string>('');
  const [agentBookingId, setAgentBookingId] = useState<string>('');
  const [paymentMethod, setPaymentMethod] = useState<string>('Cash');
  const [paymentStatus, setPaymentStatus] = useState<BookingPaymentStatus>(
    canProcessPayments ? 'paid' : 'pending'
  );

  // Inline Quick-Add Agent State
  const [showQuickAddAgent, setShowQuickAddAgent] = useState(false);
  const [newAgentName, setNewAgentName] = useState('');
  const [newAgentAgency, setNewAgentAgency] = useState('');
  const [newAgentEmail, setNewAgentEmail] = useState('');
  const [newAgentPhone, setNewAgentPhone] = useState('');
  const [newAgentContractMode, setNewAgentContractMode] = useState<'commission' | 'net_rate'>('commission');
  const [newAgentComm, setNewAgentComm] = useState<number>(20);
  const [isSavingAgent, setIsSavingAgent] = useState(false);
  const [quickAgentError, setQuickAgentError] = useState<string | null>(null);
  const [quickAgentCredentials, setQuickAgentCredentials] =
    useState<GeneratedAgentCredentials | null>(null);

  // Minimalist Progressive Disclosure Toggle
  const [showOptionalGuestDetails, setShowOptionalGuestDetails] = useState(false);

  const currencySymbol = getCurrencySymbol();

  // Reset wizard cleanly whenever modal opens
  useEffect(() => {
    if (!isOpen) {
      setHasUserPickedItem(false);
      return;
    }

    setWizardStep('channel');
    setCreatedSummary(null);
    setCopiedBookingRef(false);
    setCreatedBookingForRfid(null);
    setErrorMessage(null);
    setSelectedExistingCustomerId('');
    setFullName('');
    setPhone('');
    setEmail('');
    setNationality('Indonesia');
    setNeedsPickup(false);
    setPickupAddress('');
    setTourDate(new Date().toISOString().split('T')[0]);
    setTourTime('09:00 AM');
    setAdults(2);
    setChildren(0);
    setActiveCatalogTab('tour');
    setHasUserPickedItem(false);
    setBookedItems([]);
    setAttributionMode('walkin');
    setHasManualCommissionOverride(false);
    setAgentSearchQuery('');
    setOtaRef('');
    setAgentBookingId('');
    setPaymentMethod('Cash');
    setPaymentStatus(canProcessPayments ? 'paid' : 'pending');
    setShowQuickAddAgent(false);
    setNewAgentContractMode('commission');
    setShowOptionalGuestDetails(false);

    const unsubProducts = onSnapshot(
      query(collection(db, 'category_products'), limit(250)),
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
            return {
              id: d.id,
              ...raw,
              categoryKey: normCat,
            } as CategoryProductDoc;
          })
          .filter((p) => p.isActive !== false)
          .sort((a, b) => {
            const aTime = a.updatedAt?.toMillis?.() || a.createdAt?.toMillis?.() || 0;
            const bTime = b.updatedAt?.toMillis?.() || b.createdAt?.toMillis?.() || 0;
            if (bTime !== aTime) return bTime - aTime;
            return (a.name || '').localeCompare(b.name || '');
          });
        setLiveCategoryProducts(list);
      },
      (err) => {
        console.warn('Error subscribing to category_products:', err);
      }
    );

    const unsubTours = onSnapshot(
      query(collection(db, 'tours'), limit(200)),
      (snap) => {
        const list: Tour[] = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as any),
        })) as Tour[];
        setLiveFirestoreTours(list);
      },
      (err) => {
        console.warn('Error subscribing to tours:', err);
      }
    );

    return () => {
      unsubProducts();
      unsubTours();
    };
  }, [isOpen]);

  // Merged & Deduplicated Tour / Package Catalog (Latest category_products first, then fresh Firestore tours)
  const liveTours = useMemo<LiveInventoryItem[]>(() => {
    const map = new Map<string, LiveInventoryItem>();

    // 1. Latest Products -> Package & Tour (from category_products) take priority
    liveCategoryProducts
      .filter((cp) => cp.categoryKey === 'package' || cp.categoryKey === 'tour' || cp.isPackage)
      .forEach((cp) => {
        const key = (cp.name || '').trim().toLowerCase();
        if (!key || map.has(key)) return;
        map.set(key, mapCategoryProductToInventoryItem(cp, 'tour'));
      });

    // 2. Fresh Firestore tours (falling back to prop while loading)
    const sourceTours = liveFirestoreTours.length > 0 ? liveFirestoreTours : tours;
    sourceTours.forEach((t) => {
      const key = (t.title || '').trim().toLowerCase();
      if (!key || map.has(key)) return;
      const baseAdult = Number(
        t.discountPrice || t.regularPrice || t.packages?.[0]?.tiers?.[0]?.adultPrice || 0
      );
      const baseChild = Number(
        t.packages?.[0]?.tiers?.[0]?.childPrice ??
          t.packages?.[0]?.flatChildPrice ??
          (t as any).childPrice ??
          baseAdult
      );
      map.set(key, {
        id: t.id,
        title: t.title,
        category: 'tour',
        price: baseAdult,
        childPrice: baseChild,
        packages: Array.isArray(t.packages) ? (t.packages as any) : undefined,
        timeSlots: Array.isArray((t as any).timeSlots) ? (t as any).timeSlots : undefined,
        redeemableItems: Array.isArray(t.redeemableItems) ? t.redeemableItems : undefined,
      });
    });

    return Array.from(map.values());
  }, [liveCategoryProducts, liveFirestoreTours, tours]);

  // Merged Watersport Catalog (category_products watersport + legacy activities)
  const mergedWatersportList = useMemo<LiveInventoryItem[]>(() => {
    const map = new Map<string, LiveInventoryItem>();
    liveCategoryProducts
      .filter((cp) => cp.categoryKey === 'watersport')
      .forEach((cp) => {
        const key = (cp.name || '').trim().toLowerCase();
        if (!key || map.has(key)) return;
        map.set(key, mapCategoryProductToInventoryItem(cp, 'activity'));
      });
    liveActivities.forEach((item) => {
      const key = item.title.trim().toLowerCase();
      if (!key || map.has(key)) return;
      map.set(key, item);
    });
    return Array.from(map.values());
  }, [liveCategoryProducts, liveActivities]);

  // Boat Catalog (category_products boat)
  const liveBoatList = useMemo<LiveInventoryItem[]>(() => {
    const map = new Map<string, LiveInventoryItem>();
    liveCategoryProducts
      .filter((cp) => cp.categoryKey === 'boat')
      .forEach((cp) => {
        const key = (cp.name || '').trim().toLowerCase();
        if (!key || map.has(key)) return;
        map.set(key, mapCategoryProductToInventoryItem(cp, 'tour'));
      });
    return Array.from(map.values());
  }, [liveCategoryProducts]);

  // Merged F&B Catalog (category_products fnb + legacy meals)
  const mergedFnbList = useMemo<LiveInventoryItem[]>(() => {
    const map = new Map<string, LiveInventoryItem>();
    liveCategoryProducts
      .filter((cp) => cp.categoryKey === 'fnb')
      .forEach((cp) => {
        const key = (cp.name || '').trim().toLowerCase();
        if (!key || map.has(key)) return;
        map.set(key, mapCategoryProductToInventoryItem(cp, 'meal'));
      });
    liveMeals.forEach((item) => {
      const key = item.title.trim().toLowerCase();
      if (!key || map.has(key)) return;
      map.set(key, item);
    });
    return Array.from(map.values());
  }, [liveCategoryProducts, liveMeals]);

  // Load live inventory, agents, and CRM contacts when modal opens
  useEffect(() => {
    if (!isOpen) return;
    let isMounted = true;

    const loadCollections = async () => {
      try {
        const [actSnap, mealSnap, rentSnap, merchSnap, agentsSnap, usersSnap, crmSnap, bookingsSnap, bandsSnap] =
          await Promise.all([
            getDocs(query(collection(db, 'activities'), limit(200))).catch(() => null),
            getDocs(query(collection(db, 'meals'), limit(200))).catch(() => null),
            getDocs(query(collection(db, 'rentals'), limit(200))).catch(() => null),
            getDocs(query(collection(db, 'merchandise'), limit(200))).catch(() => null),
            getDocs(query(collection(db, 'agents'), limit(200))).catch(() => null),
            getDocs(query(collection(db, 'users'), limit(250))).catch(() => null),
            getDocs(query(collection(db, 'crm_contacts'), limit(250))).catch(() => null),
            getDocs(query(collection(db, 'bookings'), limit(300))).catch(() => null),
            getDocs(query(collection(db, 'rfid_wristbands'), limit(300))).catch(() => null),
          ]);

        if (!isMounted) return;

        const dedupeItems = (
          snap: any,
          category: LiveInventoryItem['category'],
          fallbackPrice: number
        ): LiveInventoryItem[] => {
          const seen = new Map<string, LiveInventoryItem>();
          snap?.forEach((d: any) => {
            const data = d.data();
            const title = (data.title || data.name || '').trim();
            if (!title) return;
            const key = title.toLowerCase();
            if (seen.has(key)) return;
            const basePrice = Number(
              data.discountPrice || data.regularPrice || data.dailyRate || data.price || fallbackPrice
            );
            const baseChildPrice = Number(
              data.childPrice ??
                data.packages?.[0]?.flatChildPrice ??
                data.packages?.[0]?.tiers?.[0]?.childPrice ??
                basePrice
            );
            seen.set(key, {
              id: d.id,
              title,
              category,
              price: basePrice,
              childPrice: baseChildPrice,
              cogsIDR: Math.max(0, Number(data.cogsIDR || 0)),
              packages: Array.isArray(data.packages) ? data.packages : undefined,
              timeSlots: Array.isArray(data.timeSlots || data.diningTimes)
                ? data.timeSlots || data.diningTimes
                : undefined,
              redeemableItems: Array.isArray(data.redeemableItems)
                ? data.redeemableItems
                : undefined,
            });
          });
          return Array.from(seen.values());
        };

        setLiveActivities(dedupeItems(actSnap, 'activity', 150000));
        setLiveMeals(dedupeItems(mealSnap, 'meal', 100000));
        setLiveRentals(dedupeItems(rentSnap, 'rental', 200000));
        setLiveMerch(dedupeItems(merchSnap, 'merchandise', 100000));

        const agentByKey = new Map<string, AgentProfile>();
        agentsSnap?.forEach((d) => {
          const data = d.data() as any;
          const pricingMode: 'PUBLISHED' | 'NET_RATE' =
            data.contractMode === 'net_rate' || data.pricingMode === 'NET_RATE'
              ? 'NET_RATE'
              : 'PUBLISHED';
          const contractMode: 'commission' | 'net_rate' =
            data.contractMode === 'commission' || data.contractMode === 'net_rate'
              ? data.contractMode
              : pricingMode === 'NET_RATE'
              ? 'net_rate'
              : 'commission';
          const commPct = Number(data.commissionRatePct ?? data.commissionRate ?? data.commissionRatePercent ?? 15);
          const emailKey = String(data.email || '').trim().toLowerCase();
          const mapKey = emailKey || d.id;

          agentByKey.set(mapKey, {
            id: d.id,
            code: data.code || `AGT-${d.id.slice(0, 5).toUpperCase()}`,
            name: data.name || data.displayName || 'Travel Agent',
            companyName: data.companyName || data.agencyName || '',
            agencyName: data.agencyName || data.companyName || '',
            contactPerson: data.contactPerson || data.name || '',
            phone: data.phone || data.whatsapp || '',
            email: data.email || '',
            channelType: data.channelType || 'AGENT',
            pricingMode,
            contractMode,
            paymentMode: data.paymentMode || 'CREDIT_INVOICE',
            commissionType: data.commissionType || 'percentage',
            commissionRate: commPct,
            commissionRatePct: commPct,
            fixedCommissionPerProductIDR: Number(data.fixedCommissionPerProductIDR ?? 100000),
            customCommissionIDR: Number(data.customCommissionIDR ?? 0),
            creditLimitIDR: Number(data.creditLimitIDR ?? 25000000),
            bankName: data.bankName || data.payoutDetails?.bankName || '',
            bankAccountNumber: data.bankAccountNumber || data.payoutDetails?.accountNumber || '',
            bankAccountHolder: data.bankAccountHolder || data.payoutDetails?.accountHolder || '',
            productContracts:
              data.productContracts && typeof data.productContracts === 'object'
                ? (data.productContracts as Record<string, AgentProductContract>)
                : {},
            tierMode: data.tierMode || 'auto',
            tierId: data.tierId || undefined,
            tierName: data.tierName || undefined,
            status: data.status || 'active',
          });
        });

        usersSnap?.forEach((d) => {
          const data = d.data() as any;
          if (data.role !== 'agent') return;
          const emailKey = String(data.email || '').trim().toLowerCase();
          const alreadyHasDoc =
            (emailKey && agentByKey.has(emailKey)) ||
            Array.from(agentByKey.values()).some(
              (existing) => existing.id === d.id || existing.id === `agent_${d.id}`
            );
          if (alreadyHasDoc) return;

          const pricingMode: 'PUBLISHED' | 'NET_RATE' =
            data.contractMode === 'net_rate' || data.pricingMode === 'NET_RATE'
              ? 'NET_RATE'
              : 'PUBLISHED';
          const contractMode: 'commission' | 'net_rate' =
            data.contractMode === 'commission' || data.contractMode === 'net_rate'
              ? data.contractMode
              : pricingMode === 'NET_RATE'
              ? 'net_rate'
              : 'commission';
          const commPct = Number(data.commissionRatePct ?? data.commissionRate ?? data.commissionRatePercent ?? 15);
          agentByKey.set(emailKey || d.id, {
            id: d.id,
            code: data.code || `AGT-${d.id.slice(0, 5).toUpperCase()}`,
            name: data.displayName || data.name || data.email || 'Partner Agent',
            companyName: data.companyName || data.agencyName || '',
            agencyName: data.agencyName || data.companyName || '',
            contactPerson: data.contactPerson || data.displayName || data.name || '',
            phone: data.whatsapp || data.phone || '',
            email: data.email || '',
            channelType: data.channelType || 'AGENT',
            pricingMode,
            contractMode,
            paymentMode: data.paymentMode || 'CREDIT_INVOICE',
            commissionType: data.commissionType || 'percentage',
            commissionRate: commPct,
            commissionRatePct: commPct,
            fixedCommissionPerProductIDR: Number(data.fixedCommissionPerProductIDR ?? 100000),
            customCommissionIDR: Number(data.customCommissionIDR ?? 0),
            productContracts:
              data.productContracts && typeof data.productContracts === 'object'
                ? (data.productContracts as Record<string, AgentProductContract>)
                : {},
            tierMode: data.tierMode || 'auto',
            tierId: data.tierId || undefined,
            tierName: data.tierName || undefined,
            status: 'active',
          });
        });

        const mergedAgents = Array.from(agentByKey.values());
        setSavedAgents(mergedAgents);
        if (mergedAgents.length > 0 && !selectedAgentId) {
          setSelectedAgentId(mergedAgents[0].id);
        }

        const contacts: any[] = [];
        crmSnap?.forEach((d) => {
          const data = d.data();
          if (data.fullName || data.guestName || data.name) {
            contacts.push({ id: d.id, ...data });
          }
        });
        setCrmContacts(contacts);

        const loadedBookings: Booking[] = [];
        bookingsSnap?.forEach((d) => {
          loadedBookings.push({ id: d.id, ...(d.data() as any) } as Booking);
        });
        setExistingBookings(loadedBookings);

        const loadedBands: StoredWristbandDoc[] = [];
        bandsSnap?.forEach((d) => {
          loadedBands.push({ id: d.id, ...(d.data() as any) } as StoredWristbandDoc);
        });
        setExistingWristbands(loadedBands);
      } catch (err) {
        console.warn('Error loading catalog collections:', err);
      }
    };

    loadCollections();
    return () => {
      isMounted = false;
    };
  }, [isOpen]);

  // Active catalog list for the chosen tab
  const currentCatalogList = useMemo(() => {
    switch (activeCatalogTab) {
      case 'tour':
        return liveTours;
      case 'activity':
        return mergedWatersportList;
      case 'boat':
        return liveBoatList;
      case 'meal':
        return mergedFnbList;
      case 'rental':
        return liveRentals;
      case 'merchandise':
        return liveMerch;
    }
  }, [activeCatalogTab, liveTours, mergedWatersportList, liveBoatList, mergedFnbList, liveRentals, liveMerch]);

  const allCatalogItems = useMemo(
    () => [
      ...liveTours,
      ...mergedWatersportList,
      ...liveBoatList,
      ...mergedFnbList,
      ...liveRentals,
      ...liveMerch,
    ],
    [liveTours, mergedWatersportList, liveBoatList, mergedFnbList, liveRentals, liveMerch]
  );

  // Keep selectedItemId and selectedPkgName synced when switching tabs or when fresh products arrive
  useEffect(() => {
    if (currentCatalogList.length > 0) {
      const exists = hasUserPickedItem
        ? currentCatalogList.find((x) => x.id === selectedItemId)
        : undefined;
      const target = exists || currentCatalogList[0];
      setSelectedItemId(target.id);
      setSelectedPkgName(target.packages?.[0]?.name || '');
    } else {
      setSelectedItemId('');
      setSelectedPkgName('');
    }
  }, [activeCatalogTab, currentCatalogList, hasUserPickedItem]);

  const currentlySelectedCatalogItem = useMemo(
    () => currentCatalogList.find((x) => x.id === selectedItemId) || null,
    [currentCatalogList, selectedItemId]
  );

  // Detect whether this guest was previously referred by an agent -> STRICTLY LOCK attribution
  const lockedReferral = useMemo(
    () =>
      resolveLockedGuestReferral(
        {
          customerId: selectedExistingCustomerId,
          email,
          phone,
          fullName,
        },
        existingBookings,
        crmContacts,
        existingWristbands
      ),
    [selectedExistingCustomerId, email, phone, fullName, existingBookings, crmContacts, existingWristbands]
  );

  // Merge locked referring agent into selectable list if not yet registered in `agents`
  const availableAgents = useMemo(() => {
    if (!lockedReferral) return savedAgents;
    const exists = savedAgents.some(
      (a) =>
        (lockedReferral.agentId && a.id === lockedReferral.agentId) ||
        a.name.trim().toLowerCase() === lockedReferral.agentName.trim().toLowerCase()
    );
    if (exists) return savedAgents;
    const synthetic: AgentProfile = {
      id: lockedReferral.agentId || `locked_${lockedReferral.agentName.toLowerCase().replace(/\s+/g, '_')}`,
      name: lockedReferral.agentName,
      agencyName: lockedReferral.agentAgencyName || '',
      commissionType: 'percentage',
      commissionRate: 15,
      fixedCommissionPerProductIDR: 100000,
      tierMode: 'auto',
      status: 'active',
    };
    return [synthetic, ...savedAgents];
  }, [savedAgents, lockedReferral]);

  // Enforce locked referral immediately whenever an agent-referred returning guest is detected
  useEffect(() => {
    if (!lockedReferral) return;
    setAttributionMode('agent');
    setShowQuickAddAgent(false);
    const matched = availableAgents.find(
      (a) =>
        (lockedReferral.agentId && a.id === lockedReferral.agentId) ||
        a.name.trim().toLowerCase() === lockedReferral.agentName.trim().toLowerCase()
    );
    if (matched && matched.id !== selectedAgentId) {
      setSelectedAgentId(matched.id);
    }
  }, [lockedReferral, availableAgents]);

  const activeAgentObj = useMemo(
    () => availableAgents.find((a) => a.id === selectedAgentId) || null,
    [availableAgents, selectedAgentId]
  );

  const activeAgentPerformance = useMemo(() => {
    if (!activeAgentObj) return null;
    return computeAgentPerformance(activeAgentObj, existingBookings, existingWristbands);
  }, [activeAgentObj, existingBookings, existingWristbands]);

  const activeAgentTier = useMemo(() => {
    if (!activeAgentObj || !activeAgentPerformance) return null;
    return resolveAgentTier(activeAgentObj, activeAgentPerformance, commissionTiers);
  }, [activeAgentObj, activeAgentPerformance, commissionTiers]);

  const effectiveAttributionMode = lockedReferral ? 'agent' : attributionMode;
  const activeContractMode: 'commission' | 'net_rate' =
    effectiveAttributionMode === 'agent' ? resolveAgentContractMode(activeAgentObj) : 'commission';

  // Recalculate contract pricing (Net Rate vs Published Rate) per item without overwriting each item's independent quantity
  useEffect(() => {
    setBookedItems((prev) =>
      prev.map((bi) => {
        const qty = Math.max(1, Number(bi.quantity) || 1);
        const src = allCatalogItems.find((x) => x.category === bi.category && x.id === bi.itemId);
        if (!src) {
          const aPrice = Number(bi.adultPrice ?? bi.unitPrice ?? 0);
          return {
            ...bi,
            quantity: qty,
            adultQty: qty,
            childQty: 0,
            subtotal: Number((qty * aPrice).toFixed(2)),
          };
        }

        const pkg = src.packages?.find((p) => p.name === bi.packageName) || src.packages?.[0];

        const { adultPrice, isNetRateApplied } = resolveAgentAwareItemPrices(
          src,
          pkg,
          qty,
          qty,
          0,
          effectiveAttributionMode,
          activeAgentObj
        );

        return {
          ...bi,
          packageName: isNetRateApplied
            ? 'Contract Net Rate'
            : bi.packageName === 'Contract Net Rate'
            ? pkg?.name || 'Published Rate'
            : bi.packageName,
          quantity: qty,
          adultQty: qty,
          childQty: 0,
          unitPrice: adultPrice,
          adultPrice,
          childPrice: 0,
          subtotal: Number((qty * adultPrice).toFixed(2)),
        };
      })
    );
  }, [allCatalogItems, effectiveAttributionMode, activeAgentObj]);

  // Apply agent's configured contract mode & commission defaults when agent or attribution changes
  useEffect(() => {
    setHasManualCommissionOverride(false);
    if (effectiveAttributionMode === 'walkin') {
      setCommissionType('percentage');
      setCommissionPercent(0);
    } else if (effectiveAttributionMode === 'agent') {
      const ag = activeAgentObj;
      const tier = activeAgentTier;
      if (resolveAgentContractMode(ag) === 'net_rate') {
        setCommissionType('percentage');
        setCommissionPercent(0);
        setFixedPerProductAmount(0);
        setCustomCommissionAmount(0);
        setManualCommissionAmount(0);
      } else {
        const defaultType: CommissionType = ag?.commissionType || 'percentage';
        setCommissionType(defaultType);
        const explicitRate = ag?.commissionRatePct ?? ag?.commissionRate;
        setCommissionPercent(
          ag?.tierMode === 'manual' && tier
            ? tier.percentageRate
            : typeof explicitRate === 'number' && !Number.isNaN(explicitRate)
            ? explicitRate
            : tier?.percentageRate ?? 15
        );
        setFixedPerProductAmount(
          ag?.fixedCommissionPerProductIDR ?? tier?.fixedPerProductIDR ?? 100000
        );
        setCustomCommissionAmount(ag?.customCommissionIDR ?? 0);
      }
    } else if (effectiveAttributionMode === 'ota') {
      setCommissionType('percentage');
      const matchedOta = otaChannelsList.find(
        (ch) => ch.sourceLabel.toLowerCase() === String(otaChannelName).toLowerCase()
      );
      setCommissionPercent(matchedOta ? matchedOta.defaultCommissionPct : 20);
    }
  }, [effectiveAttributionMode, selectedAgentId, activeAgentObj?.id, activeAgentObj?.contractMode, activeAgentObj?.pricingMode, activeAgentTier?.id, otaChannelName, otaChannelsList]);

  // Add or increment an item in `bookedItems` with its own independent participant quantity
  const handleAddItem = (item?: LiveInventoryItem, explicitPkgName?: string) => {
    const target = item || currentlySelectedCatalogItem;
    if (!target) return;

    const rawPkgName =
      explicitPkgName !== undefined
        ? explicitPkgName
        : item
        ? item.packages?.[0]?.name || ''
        : selectedPkgName || target.packages?.[0]?.name || '';

    const pkgObj = target.packages?.find((p) => p.name === rawPkgName) || target.packages?.[0];
    const defaultQty = 1;

    const { adultPrice, isNetRateApplied } = resolveAgentAwareItemPrices(
      target,
      pkgObj,
      defaultQty,
      defaultQty,
      0,
      effectiveAttributionMode,
      activeAgentObj
    );
    const pkgName = isNetRateApplied ? 'Contract Net Rate' : rawPkgName;

    setBookedItems((prev) => {
      // Match by category + normalized title + packageName so identical items increment cleanly
      const matchIdx = prev.findIndex(
        (existing) =>
          existing.category === target.category &&
          (existing.itemId === target.id ||
            existing.title.trim().toLowerCase() === target.title.trim().toLowerCase()) &&
          (existing.packageName || '') === (pkgName || '')
      );

      if (matchIdx >= 0) {
        const updated = [...prev];
        const current = updated[matchIdx];
        const nextQty = current.quantity + 1;
        const recalculatedUnit = resolveAgentAwareItemPrices(
          target,
          pkgObj,
          nextQty,
          nextQty,
          0,
          effectiveAttributionMode,
          activeAgentObj
        ).adultPrice;
        updated[matchIdx] = {
          ...current,
          quantity: nextQty,
          adultQty: nextQty,
          childQty: 0,
          unitPrice: recalculatedUnit,
          adultPrice: recalculatedUnit,
          childPrice: 0,
          subtotal: Number((nextQty * recalculatedUnit).toFixed(2)),
        };
        return updated;
      }

      const resolvedRedeemableItems =
        Array.isArray(pkgObj?.redeemableItems) && pkgObj.redeemableItems.length > 0
          ? pkgObj.redeemableItems
          : Array.isArray(target.redeemableItems) && target.redeemableItems.length > 0
          ? target.redeemableItems
          : undefined;

      return [
        ...prev,
        {
          id: `${target.category}_${target.id}_${pkgName || 'std'}`,
          itemId: target.id,
          category: target.category,
          title: target.title,
          packageName: pkgName || undefined,
          quantity: defaultQty,
          adultQty: defaultQty,
          childQty: 0,
          unitPrice: adultPrice,
          adultPrice,
          childPrice: 0,
          subtotal: Number((defaultQty * adultPrice).toFixed(2)),
          date: tourDate,
          timeSlot: target.timeSlots?.[0] || tourTime,
          ...(resolvedRedeemableItems ? { redeemableItems: resolvedRedeemableItems } : {}),
        },
      ];
    });
    setErrorMessage(null);
  };

  // Update quantity strictly for the selected item only — never affects other items in the booking
  const handleUpdateItemQuantity = (id: string, delta: number) => {
    setBookedItems((prev) =>
      prev
        .map((item) => {
          if (item.id !== id) return item;
          const nextQty = item.quantity + delta;
          if (nextQty <= 0) return null;

          const src = allCatalogItems.find((x) => x.category === item.category && x.id === item.itemId);
          const pkg = src?.packages?.find((p) => p.name === item.packageName) || src?.packages?.[0];

          const nextUnitPrice = src
            ? resolveAgentAwareItemPrices(
                src,
                pkg,
                nextQty,
                nextQty,
                0,
                effectiveAttributionMode,
                activeAgentObj
              ).adultPrice
            : item.unitPrice;

          return {
            ...item,
            quantity: nextQty,
            adultQty: nextQty,
            childQty: 0,
            unitPrice: nextUnitPrice,
            adultPrice: nextUnitPrice,
            childPrice: 0,
            subtotal: Number((nextQty * nextUnitPrice).toFixed(2)),
          };
        })
        .filter(Boolean) as BookedLineItem[]
    );
  };

  const handleUpdateItemPrice = (id: string, nextPrice: number) => {
    const safePrice = Math.max(0, nextPrice);
    setBookedItems((prev) =>
      prev.map((item) => {
        if (item.id !== id) return item;
        const qty = Math.max(1, Number(item.quantity) || 1);
        return {
          ...item,
          unitPrice: safePrice,
          adultPrice: safePrice,
          subtotal: Number((qty * safePrice).toFixed(2)),
        };
      })
    );
  };

  const handleUpdateItemChildPrice = (id: string, nextChildPrice: number) => {
    const safeChildPrice = Math.max(0, nextChildPrice);
    setBookedItems((prev) =>
      prev.map((item) => {
        if (item.id !== id) return item;
        const aQty = item.adultQty ?? item.quantity;
        const cQty = item.childQty ?? 0;
        const aPrice = item.adultPrice ?? item.unitPrice;
        return {
          ...item,
          childPrice: safeChildPrice,
          subtotal: Number((aQty * aPrice + cQty * safeChildPrice).toFixed(2)),
        };
      })
    );
  };

  const handleRemoveItem = (id: string) => {
    setBookedItems((prev) => prev.filter((item) => item.id !== id));
  };

  const handleQuickSaveAgent = async () => {
    setQuickAgentError(null);
    const cleanName = newAgentName.trim();
    if (!cleanName) {
      setQuickAgentError('Agent name is required.');
      return;
    }
    setIsSavingAgent(true);
    try {
      const rateNum = newAgentContractMode === 'net_rate' ? 0 : Math.max(0, Number(newAgentComm) || 20);
      const agentCode = `AGT-${Date.now().toString(36).slice(-4).toUpperCase()}`;
      const cleanEmail =
        normalizeAgentEmail(newAgentEmail) || deriveAgentLoginEmail(agentCode, cleanName);
      const cleanPhone = newAgentPhone.trim();

      const dupMatch = await findDuplicateAgent({
        email: cleanEmail,
        phone: cleanPhone,
      });
      if (dupMatch) {
        setQuickAgentError(dupMatch.message);
        setIsSavingAgent(false);
        return;
      }

      const payload = {
        code: agentCode,
        name: cleanName,
        companyName: newAgentAgency.trim() || cleanName,
        agencyName: newAgentAgency.trim() || cleanName,
        phone: cleanPhone,
        email: cleanEmail,
        contractMode: newAgentContractMode,
        pricingMode: newAgentContractMode === 'net_rate' ? ('NET_RATE' as const) : ('PUBLISHED' as const),
        paymentMode: 'CREDIT_INVOICE' as const,
        commissionRate: rateNum,
        commissionRatePct: rateNum,
        status: 'active' as const,
        createdAt: new Date().toISOString(),
      };
      const docRef = await addDoc(collection(db, 'agents'), payload);
      const created: AgentProfile = { id: docRef.id, ...payload };
      setSavedAgents((prev) => [created, ...prev]);
      setSelectedAgentId(created.id);
      setCommissionPercent(rateNum);

      const tempPassword = generateSecureAgentPassword(12);
      const creds = await provisionAgentLoginAccount({
        agentId: docRef.id,
        agentCode,
        agentName: cleanName,
        companyName: newAgentAgency.trim() || cleanName,
        email: cleanEmail,
        phone: cleanPhone,
        password: tempPassword,
        commissionRatePct: rateNum,
        onSiteCommissionRatePct: rateNum,
      });
      setQuickAgentCredentials(creds);

      setShowQuickAddAgent(false);
      setNewAgentName('');
      setNewAgentAgency('');
      setNewAgentEmail('');
      setNewAgentPhone('');
      setQuickAgentError(null);
    } catch (err: any) {
      console.error('Failed saving agent:', err);
      setQuickAgentError(err?.message || 'Unable to save agent profile.');
    } finally {
      setIsSavingAgent(false);
    }
  };

  // Total participants across all independent line items in this group booking
  const totalBookingPax = useMemo(
    () => bookedItems.reduce((sum, item) => sum + Math.max(1, Number(item.quantity) || 1), 0),
    [bookedItems]
  );

  // Financial Summary (supports Net Rate 0% comm, Per-Product Commission, Fixed, Custom & Manual)
  const productUnitsCount = useMemo(
    () => countBookedProductUnits(bookedItems, Math.max(1, totalBookingPax)),
    [bookedItems, totalBookingPax]
  );

  const financials = useMemo(() => {
    const grossTotal = bookedItems.reduce((sum, item) => sum + item.subtotal, 0);
    if (effectiveAttributionMode === 'walkin') {
      return {
        grossTotal,
        commissionType: 'percentage' as CommissionType,
        commissionPercent: 0,
        commissionAmount: 0,
        netAmount: grossTotal,
        productUnitsCount,
        fixedPerProductAmount: 0,
      };
    }

    // Net Rate Agent Contract: Net rates applied at line-item level; NO commission applied
    if (effectiveAttributionMode === 'agent' && activeContractMode === 'net_rate') {
      return {
        grossTotal,
        commissionType: 'percentage' as CommissionType,
        commissionPercent: 0,
        commissionAmount: 0,
        netAmount: grossTotal,
        productUnitsCount,
        fixedPerProductAmount: 0,
      };
    }

    // Commission Agent Contract with per-product commission lookup (unless staff manually overrode in Step 4)
    if (
      effectiveAttributionMode === 'agent' &&
      activeContractMode === 'commission' &&
      !hasManualCommissionOverride &&
      commissionType === 'percentage' &&
      bookedItems.length > 0 &&
      activeAgentObj?.productContracts &&
      Object.keys(activeAgentObj.productContracts).length > 0
    ) {
      const fallbackPct = Number(
        activeAgentObj.commissionRatePct ??
          activeAgentObj.commissionRate ??
          activeAgentTier?.percentageRate ??
          commissionPercent ??
          0
      );
      let exactComm = 0;
      bookedItems.forEach((bi) => {
        const contract = findAgentProductContract(activeAgentObj, bi);
        const pct =
          contract && typeof contract.commissionPct === 'number'
            ? Number(contract.commissionPct)
            : fallbackPct;
        exactComm += Math.round((Number(bi.subtotal || 0) * Math.max(0, Math.min(100, pct))) / 100);
      });
      const safeComm = Math.min(grossTotal, Math.max(0, exactComm));
      const blendedPct =
        grossTotal > 0 ? computeBlendedCommissionPct(safeComm, grossTotal) : fallbackPct;
      return {
        grossTotal,
        commissionType: 'percentage' as CommissionType,
        commissionPercent: blendedPct,
        commissionAmount: safeComm,
        netAmount: Math.max(0, grossTotal - safeComm),
        productUnitsCount,
        fixedPerProductAmount,
      };
    }

    const effectiveType: CommissionType =
      effectiveAttributionMode === 'ota' ? 'percentage' : commissionType;

    const calc = calculateCommissionBreakdown({
      commissionType: effectiveType,
      grossAmount: grossTotal,
      productUnitsCount,
      percentageRate: commissionPercent,
      fixedPerProductAmount,
      customCommissionAmount,
      manualCommissionAmount,
    });

    return {
      grossTotal,
      ...calc,
    };
  }, [
    bookedItems,
    effectiveAttributionMode,
    activeContractMode,
    activeAgentObj,
    activeAgentTier,
    hasManualCommissionOverride,
    commissionType,
    commissionPercent,
    fixedPerProductAmount,
    customCommissionAmount,
    manualCommissionAmount,
    productUnitsCount,
  ]);

  const selectedAgent = activeAgentObj;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (wizardStep !== 'payment') return;
    setErrorMessage(null);

    if (bookedItems.length === 0) {
      setErrorMessage('Please add at least one Tour, Activity, Meal, or Rental item.');
      return;
    }

    setIsSubmitting(true);
    try {
      // Deduplicate bookedItems strictly by category + title + packageName
      const uniqueMap = new Map<string, BookedLineItem>();
      bookedItems.forEach((bi, idx) => {
        const key = `${bi.category}::${bi.title.trim().toLowerCase()}::${(bi.packageName || '').trim().toLowerCase()}`;
        const existing = uniqueMap.get(key);
        if (existing) {
          const combinedQty = existing.quantity + bi.quantity;
          uniqueMap.set(key, {
            ...existing,
            quantity: combinedQty,
            subtotal: Number((existing.subtotal + bi.subtotal).toFixed(2)),
          });
        } else {
          uniqueMap.set(key, {
            id: String(bi.id || `item_${idx}`),
            itemId: String(bi.itemId || `item_${idx}`),
            category: bi.category || 'tour',
            title: String(bi.title || 'Booked Item'),
            ...(bi.packageName ? { packageName: String(bi.packageName) } : {}),
            quantity: Math.max(1, Number(bi.quantity) || 1),
            ...(bi.adultQty !== undefined ? { adultQty: Number(bi.adultQty) } : {}),
            ...(bi.childQty !== undefined ? { childQty: Number(bi.childQty) } : {}),
            unitPrice: Number(bi.unitPrice) || 0,
            ...(bi.adultPrice !== undefined ? { adultPrice: Number(bi.adultPrice) } : {}),
            ...(bi.childPrice !== undefined ? { childPrice: Number(bi.childPrice) } : {}),
            subtotal: Number(bi.subtotal) || 0,
            date: String(tourDate),
            timeSlot: String(bi.timeSlot || tourTime),
            ...(Array.isArray(bi.redeemableItems) && bi.redeemableItems.length > 0
              ? { redeemableItems: bi.redeemableItems }
              : {}),
          });
        }
      });

      const sanitizedBookedItems = Array.from(uniqueMap.values());
      const primaryItem =
        sanitizedBookedItems.find((i) => i.category === 'tour') || sanitizedBookedItems[0];

      const resolvedName = fullName.trim() || 'Walk-In Guest';
      const resolvedPhone = phone.trim() || '';
      const resolvedEmail = email.trim() || '';

      const finalCustomerId = resolveCustomerIdFromBooking({
        id: 'NEW',
        customerId: selectedExistingCustomerId || undefined,
        customerData: {
          fullName: resolvedName,
          phone: resolvedPhone,
          email: resolvedEmail,
        },
      });

      // Strictly enforce locked guest referral on submit (admin cannot strip or override)
      const effectiveMode = lockedReferral ? 'agent' : attributionMode;
      const isWalkIn = effectiveMode === 'walkin';
      const effectiveAgentId = lockedReferral
        ? lockedReferral.agentId || selectedAgent?.id || ''
        : effectiveMode === 'agent'
        ? selectedAgent?.id || ''
        : '';
      const effectiveAgentName = lockedReferral
        ? lockedReferral.agentName
        : effectiveMode === 'agent'
        ? selectedAgent?.name || 'Travel Agent'
        : effectiveMode === 'ota'
        ? otaChannelName
        : '';
      const effectiveAgencyName = lockedReferral
        ? lockedReferral.agentAgencyName || selectedAgent?.agencyName || ''
        : effectiveMode === 'agent'
        ? selectedAgent?.agencyName || ''
        : '';

      const effectiveSource: BookingSourceChannel =
        effectiveMode === 'walkin'
          ? 'Walk-In / Offline'
          : effectiveMode === 'agent'
          ? lockedReferral
            ? 'Agent - Extra Booking (On Location)'
            : 'Agent - Phone'
          : otaChannelName;

      const bookingRef = `BK-${Date.now().toString().slice(-6)}`;
      const finalAdults = Math.max(
        1,
        sanitizedBookedItems.reduce((sum, item) => sum + Math.max(1, Number(item.quantity) || 1), 0)
      );
      const finalChildren = 0;
      const totalRequiredBands = finalAdults;

      const bookingData: Omit<Booking, 'id'> = {
        customerId: lockedReferral?.customerId || finalCustomerId,
        tourId: primaryItem.itemId,
        tourTitle: primaryItem.title,
        userId: auth.currentUser?.uid || 'admin-manual',
        supplierId: '',
        supplierName: '',
        customerData: {
          fullName: resolvedName,
          email: resolvedEmail,
          phone: resolvedPhone,
          country: nationality || 'Indonesia',
          nationality: nationality || 'Indonesia',
          needsPickup,
          pickupAddress: needsPickup
            ? pickupAddress.trim() || 'Pickup Requested (Address TBD)'
            : 'Meet at Pier / Beach Club',
          specialRequirements: '',
        },
        date: tourDate,
        time: tourTime,
        timeSlot: tourTime,
        participants: {
          adults: finalAdults,
          children: finalChildren,
        },
        packageName: primaryItem.packageName || 'Standard',
        bookedItems: sanitizedBookedItems,
        // Keep selectedAddOns empty when bookedItems is used so items are NEVER duplicated!
        selectedAddOns: [],
        pricingBreakdown: {
          adultRate: Number(primaryItem.adultPrice ?? primaryItem.unitPrice ?? 0),
          childRate: Number(primaryItem.childPrice ?? primaryItem.unitPrice ?? 0),
          packageTotal: Number(primaryItem.subtotal ?? financials.grossTotal ?? 0),
        },
        isWalkIn,
        agentId: effectiveAgentId,
        agentName: effectiveAgentName,
        agentAgencyName: effectiveAgencyName,
        agentReferralLocked: Boolean(lockedReferral || effectiveMode === 'agent'),
        ...(lockedReferral?.originalBookingId
          ? {
              originalReferringBookingId: lockedReferral.originalBookingId,
              isExtraOnLocationBooking: true,
            }
          : {}),
        ...(agentBookingId.trim() ? { agentBookingId: agentBookingId.trim() } : {}),
        commissionType: effectiveMode === 'agent' ? financials.commissionType : 'percentage',
        ...(financials.commissionType === 'fixed_per_product' && activeContractMode !== 'net_rate'
          ? {
              commissionFixedPerProductIDR: financials.fixedPerProductAmount,
              commissionProductCount: financials.productUnitsCount,
            }
          : {}),
        ...(activeAgentTier && effectiveMode === 'agent' && activeContractMode !== 'net_rate'
          ? { commissionTierName: activeAgentTier.name }
          : {}),
        ...(effectiveMode === 'agent' ? { agentContractMode: activeContractMode } : {}),
        agentCommissionPercent: financials.commissionPercent,
        agentCommissionAmount: financials.commissionAmount,
        agentCommissionStatus:
          effectiveMode === 'agent' && activeContractMode === 'net_rate'
            ? 'none'
            : effectiveMode === 'agent' &&
              isInvoicePaymentMethod(paymentMethod) &&
              financials.commissionAmount > 0
            ? 'deducted_on_invoice'
            : financials.commissionAmount > 0
            ? 'pending'
            : 'none',
        netAmount: financials.netAmount,
        merchantFee: financials.commissionAmount,
        supplierEarnings: financials.netAmount,
        totalAmount: financials.grossTotal,
        status: 'confirmed',
        paymentMethod,
        paymentStatus,
        paymentTermType: inferPaymentTermType(paymentMethod, effectiveSource),
        paidAmount:
          paymentStatus === 'paid'
            ? financials.netAmount > 0 && financials.commissionAmount > 0
              ? financials.netAmount
              : financials.grossTotal
            : 0,
        paymentId: effectiveMode === 'ota' && otaRef.trim() ? otaRef.trim() : bookingRef,
        bookingSource: normalizeBookingSourceLabel(effectiveSource, paymentMethod),
        wristbandStatus: 'preloaded',
        nfcBandsRequired: totalRequiredBands,
        nfcBandsWritten: 0,
        nfcBands: [],
        redeemed: false,
        redeemedBands: [],
        noShowRecognizedBands: [],
        redeemedAmount: 0,
        redeemedNetAmount: 0,
        pendingRevenueAmount: financials.grossTotal,
        revenueStatus: 'pending_revenue',
        internalNotes: [
          lockedReferral ? `Extra booking locked to referring agent ${lockedReferral.agentName}` : '',
          effectiveMode === 'agent'
            ? activeContractMode === 'net_rate'
              ? 'Agent Contract: Net Rate (0% Comm)'
              : 'Agent Contract: Commission (Published − Comm)'
            : '',
          effectiveMode === 'ota' && otaRef.trim() ? `OTA Ref: ${otaRef.trim()}` : '',
        ]
          .filter(Boolean)
          .join(' · '),
        accountingSynced: false,
        logs: [
          {
            timestamp: new Date().toISOString(),
            type: 'system',
            message: `Booking created (${sanitizedBookedItems.length} item${sanitizedBookedItems.length === 1 ? '' : 's'}) · ${
              effectiveMode === 'agent' && activeContractMode === 'net_rate'
                ? `Contract Net Total ${formatPrice(financials.grossTotal)} (0% Comm)`
                : `Published ${formatPrice(financials.grossTotal)} · Comm ${formatPrice(financials.commissionAmount)} (${COMMISSION_TYPE_LABELS[financials.commissionType]}) · Invoice Net ${formatPrice(financials.netAmount)}`
            } · Payment: ${paymentMethod} (${getPaymentStatusMeta(paymentStatus).label})${lockedReferral ? ` · Referral Locked: ${lockedReferral.agentName}` : ''}`,
            userName: auth.currentUser?.displayName || auth.currentUser?.email || 'Admin',
          },
        ],
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };

      const docRef = await addDoc(collection(db, 'bookings'), bookingData);
      const fullBooking: Booking = { id: docRef.id, ...bookingData };

      // Auto-generate AR invoice when booking is made with Agent contract, payment method Invoice, or status Invoiced
      if (
        effectiveMode === 'agent' ||
        isInvoicePaymentMethod(paymentMethod) ||
        paymentStatus === 'invoiced'
      ) {
        const shouldIssueInvoice =
          paymentStatus === 'invoiced' ||
          (effectiveMode === 'agent' && isInvoicePaymentMethod(paymentMethod) && paymentStatus !== 'pending');
        await ensureBookingInvoice(fullBooking, {
          postArJournal: shouldIssueInvoice || paymentStatus === 'pending_ota_payout',
          markSent: paymentStatus === 'invoiced',
          createdBy: auth.currentUser?.email || 'Admin',
        }).catch((invErr) => console.warn('Auto invoice generation warning:', invErr));
      }

      // Sync customer to CRM, reserve tour seats / deduct stock, and normalize financial metadata
      await deductInventoryForBooking(fullBooking).catch(() => {});
      await issueRfidAndSyncBookingToLedger(fullBooking);

      const invoiceAutoCreated =
        effectiveMode === 'agent' ||
        isInvoicePaymentMethod(paymentMethod) ||
        paymentStatus === 'invoiced';

      const finalTotalDue =
        effectiveMode === 'agent' && activeContractMode === 'net_rate'
          ? financials.grossTotal
          : financials.commissionAmount > 0
          ? financials.netAmount
          : financials.grossTotal;

      setCreatedBookingForRfid(fullBooking);
      setCreatedSummary({
        id: fullBooking.id,
        bookingRef,
        channelLabel:
          effectiveMode === 'walkin'
            ? 'Walk-In'
            : effectiveMode === 'agent'
            ? `Agent: ${effectiveAgentName || 'Partner'}${effectiveAgencyName ? ` (${effectiveAgencyName})` : ''}`
            : `${effectiveSource}${otaRef.trim() ? ` · ${otaRef.trim()}` : ''}`,
        guestName: fullName.trim() || 'Walk-In Guest',
        tourDate,
        tourTime,
        paxCount: finalAdults + finalChildren,
        itemCount: sanitizedBookedItems.length,
        paymentMethod,
        paymentStatusLabel: getPaymentStatusMeta(paymentStatus).label,
        totalDue: finalTotalDue,
        commissionAmount: financials.commissionAmount,
        isNetRateAgent: effectiveMode === 'agent' && activeContractMode === 'net_rate',
        invoiceAutoCreated,
      });
      setCopiedBookingRef(false);
      onSuccess();
      setWizardStep('success');
    } catch (err: any) {
      console.error('Error creating booking:', err);
      setErrorMessage(err?.message || 'Failed to create booking. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const filteredAgentOptions = useMemo(() => {
    const q = agentSearchQuery.trim().toLowerCase();
    if (!q) return availableAgents;
    return availableAgents.filter((a) => {
      const hay = `${a.name} ${a.agencyName || ''} ${a.phone || ''} ${a.email || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [availableAgents, agentSearchQuery]);

  const wizardSteps = useMemo(() => {
    if (effectiveAttributionMode === 'walkin') {
      return [
        { id: 'channel' as const, num: 1, label: 'Channel' },
        { id: 'details' as const, num: 2, label: 'Details' },
        { id: 'payment' as const, num: 3, label: 'Payment' },
        { id: 'success' as const, num: 4, label: 'Success' },
      ];
    }
    return [
      { id: 'channel' as const, num: 1, label: 'Channel' },
      {
        id: 'partner' as const,
        num: 2,
        label: effectiveAttributionMode === 'agent' ? 'Select Agent' : 'Pick OTA',
      },
      { id: 'details' as const, num: 3, label: 'Details' },
      { id: 'payment' as const, num: 4, label: 'Payment' },
      { id: 'success' as const, num: 5, label: 'Success' },
    ];
  }, [effectiveAttributionMode]);

  const handleStartNewBooking = () => {
    setWizardStep('channel');
    setCreatedSummary(null);
    setCopiedBookingRef(false);
    setCreatedBookingForRfid(null);
    setErrorMessage(null);
    setSelectedExistingCustomerId('');
    setFullName('');
    setPhone('');
    setEmail('');
    setNationality('Indonesia');
    setNeedsPickup(false);
    setPickupAddress('');
    setTourDate(new Date().toISOString().split('T')[0]);
    setTourTime('09:00 AM');
    setAdults(2);
    setChildren(0);
    setActiveCatalogTab('tour');
    setHasUserPickedItem(false);
    setBookedItems([]);
    setAttributionMode('walkin');
    setHasManualCommissionOverride(false);
    setAgentSearchQuery('');
    setOtaRef('');
    setAgentBookingId('');
    setPaymentMethod('Cash');
    setPaymentStatus(canProcessPayments ? 'paid' : 'pending');
    setShowQuickAddAgent(false);
    setNewAgentContractMode('commission');
    setShowOptionalGuestDetails(false);
  };

  if (!isOpen) return null;

  const catalogTabs = (
    [
      { id: 'tour' as CatalogTabId, label: 'Tour / Package', count: liveTours.length },
      { id: 'activity' as CatalogTabId, label: 'Watersport', count: mergedWatersportList.length },
      { id: 'boat' as CatalogTabId, label: 'Boat', count: liveBoatList.length },
      { id: 'meal' as CatalogTabId, label: 'F&B', count: mergedFnbList.length },
      { id: 'rental' as CatalogTabId, label: 'Rentals', count: liveRentals.length },
      { id: 'merchandise' as CatalogTabId, label: 'Merchandise', count: liveMerch.length },
    ]
  ).filter((tab) => tab.id === 'tour' || tab.count > 0);

  const PAYMENT_METHOD_PRESETS = [
    { value: 'Cash', label: 'Cash' },
    { value: 'QRIS / E-Wallet', label: 'QRIS' },
    { value: 'Credit / Debit Card', label: 'Card' },
    { value: 'Bank Transfer (BCA)', label: 'Bank Transfer' },
    { value: 'Invoiced (Credit)', label: 'Invoiced (Credit)' },
    { value: 'OTA Settlement', label: 'OTA Settlement' },
  ] as const;

  const handleSelectAttributionMode = (mode: 'walkin' | 'agent' | 'ota') => {
    setAttributionMode(mode);
    setHasManualCommissionOverride(false);
    setErrorMessage(null);
    if (mode === 'agent') {
      setPaymentMethod('Invoiced (Credit)');
      setPaymentStatus('invoiced');
    } else if (mode === 'ota') {
      setPaymentMethod('OTA Settlement');
      setPaymentStatus('pending_ota_payout');
      const currentMatch = otaChannelsList.find(
        (ch) => ch.sourceLabel.toLowerCase() === String(otaChannelName).toLowerCase()
      );
      const fallbackOta = currentMatch || otaChannelsList[0];
      if (fallbackOta) {
        setOtaChannelName(fallbackOta.sourceLabel as BookingSourceChannel);
        setCommissionPercent(fallbackOta.defaultCommissionPct);
      }
    } else {
      if (isInvoicePaymentMethod(paymentMethod) || isOtaSettlementPaymentMethod(paymentMethod)) {
        setPaymentMethod('Cash');
        setPaymentStatus(canProcessPayments ? 'paid' : 'pending');
      }
    }
  };

  const handleSelectPaymentMethod = (value: string) => {
    setPaymentMethod(value);
    if (isInvoicePaymentMethod(value)) {
      setPaymentStatus('invoiced');
    } else if (isOtaSettlementPaymentMethod(value)) {
      setPaymentStatus('pending_ota_payout');
    } else {
      setPaymentStatus(canProcessPayments ? 'paid' : 'pending');
    }
  };

  const currentStepIndex = Math.max(
    0,
    wizardSteps.findIndex((s) => s.id === wizardStep)
  );

  const handleProceedFromDetails = () => {
    setErrorMessage(null);
    if (!fullName.trim()) {
      setErrorMessage('Please enter the guest name.');
      return;
    }
    if (!tourDate) {
      setErrorMessage('Please select the tour date.');
      return;
    }
    if (needsPickup && !pickupAddress.trim()) {
      setShowOptionalGuestDetails(true);
      setErrorMessage('Please enter the pick up address.');
      return;
    }
    if (bookedItems.length === 0) {
      setErrorMessage('Please add at least one product or tour item to continue.');
      return;
    }
    setWizardStep('payment');
  };

  const activeChannelBadgeLabel =
    effectiveAttributionMode === 'walkin'
      ? 'Walk-In'
      : effectiveAttributionMode === 'agent'
      ? `Agent: ${activeAgentObj?.name || 'Select Agent'}${activeAgentObj?.agencyName ? ` (${activeAgentObj.agencyName})` : ''}`
      : `${otaChannelName}${otaRef.trim() ? ` · ${otaRef.trim()}` : ''}`;

  return (
    <div
      className="fixed inset-0 z-[200] flex items-center justify-center p-2 sm:p-4 bg-slate-950/50 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="relative bg-white rounded-xl border border-slate-200 shadow-md w-full max-w-4xl max-h-[94vh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Modal Header */}
        <div className="h-14 px-5 border-b border-slate-200 flex items-center justify-between gap-3 bg-white shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <h3 className="text-lg sm:text-xl font-bold text-slate-950 tracking-tight whitespace-nowrap">
              New Booking
            </h3>
            {wizardStep !== 'channel' && wizardStep !== 'success' && (
              <span className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-slate-200 bg-slate-50 text-xs font-bold text-slate-700 truncate max-w-[280px]">
                {effectiveAttributionMode === 'walkin' ? (
                  <Icons.Store className="h-3.5 w-3.5 text-[#0F766E] shrink-0" />
                ) : effectiveAttributionMode === 'agent' ? (
                  <Icons.Briefcase className="h-3.5 w-3.5 text-[#0F766E] shrink-0" />
                ) : (
                  <Icons.Globe className="h-3.5 w-3.5 text-[#0F766E] shrink-0" />
                )}
                <span className="truncate">{activeChannelBadgeLabel}</span>
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="h-9 w-9 rounded-lg text-slate-500 hover:text-slate-950 hover:bg-slate-100 flex items-center justify-center transition-colors cursor-pointer shrink-0"
          >
            <Icons.X className="h-5 w-5" />
          </button>
        </div>

        {/* Step Indicator Strip */}
        <div className="px-5 py-2.5 bg-slate-50/70 border-b border-slate-200 flex items-center gap-2 overflow-x-auto scrollbar-hide shrink-0">
          {wizardSteps.map((step, idx) => {
            const isActive = step.id === wizardStep;
            const isCompleted = idx < currentStepIndex;
            const isLockedChannel = lockedReferral && step.id === 'channel';
            const canJump = wizardStep !== 'success' && isCompleted && !isLockedChannel;
            return (
              <React.Fragment key={step.id}>
                <button
                  type="button"
                  disabled={!canJump}
                  onClick={() => {
                    if (canJump) {
                      setErrorMessage(null);
                      setWizardStep(step.id);
                    }
                  }}
                  className={cn(
                    'inline-flex items-center gap-2 px-2.5 py-1 rounded-md text-xs font-bold whitespace-nowrap transition-colors shrink-0',
                    isActive
                      ? 'bg-slate-950 text-white'
                      : isCompleted
                      ? 'text-[#0F766E] hover:bg-teal-50 cursor-pointer'
                      : 'text-slate-400 cursor-default'
                  )}
                >
                  <span
                    className={cn(
                      'h-5 w-5 rounded-full text-[11px] font-bold inline-flex items-center justify-center tabular-nums',
                      isActive
                        ? 'bg-[#0F766E] text-white'
                        : isCompleted
                        ? 'bg-teal-100 text-[#0F766E]'
                        : 'bg-slate-200 text-slate-500'
                    )}
                  >
                    {isCompleted ? <Icons.Check className="h-3 w-3" /> : step.num}
                  </span>
                  <span>{step.label}</span>
                </button>
                {idx < wizardSteps.length - 1 && (
                  <Icons.ChevronRight className="h-3.5 w-3.5 text-slate-300 shrink-0" />
                )}
              </React.Fragment>
            );
          })}
        </div>

        <form onSubmit={handleSubmit} className="flex-1 min-h-0 flex flex-col overflow-hidden">
          {/* STEP 1: CHOOSE BOOKING CHANNEL */}
          {wizardStep === 'channel' && (
            <div className="flex-1 overflow-y-auto p-6 sm:p-8 flex flex-col justify-center">
              <div className="max-w-3xl mx-auto w-full space-y-6">
                <div className="text-center space-y-1.5">
                  <h4 className="text-xl font-bold text-slate-950 tracking-tight">
                    Choose Booking Channel
                  </h4>
                  <p className="text-sm text-slate-500">
                    Select how this guest booked to configure partner attribution and payment workflow.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  {/* Walk-In Card */}
                  <button
                    type="button"
                    onClick={() => {
                      handleSelectAttributionMode('walkin');
                      setWizardStep('details');
                    }}
                    className="group text-left p-5 rounded-xl border border-slate-200 bg-white hover:border-[#0F766E] hover:bg-teal-50/20 transition-all cursor-pointer flex flex-col justify-between gap-5"
                  >
                    <div className="flex items-center justify-between">
                      <div className="h-12 w-12 rounded-xl bg-slate-100 group-hover:bg-[#0F766E] text-slate-800 group-hover:text-white flex items-center justify-center transition-colors">
                        <Icons.Store className="h-6 w-6" />
                      </div>
                      <Icons.ArrowRight className="h-4 w-4 text-slate-300 group-hover:text-[#0F766E] group-hover:translate-x-0.5 transition-all" />
                    </div>
                    <div>
                      <p className="text-base font-bold text-slate-950">Walk In</p>
                      <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                        Direct on-site guest or counter booking with immediate cash, QRIS, or card settlement.
                      </p>
                    </div>
                  </button>

                  {/* Agent Card */}
                  <button
                    type="button"
                    onClick={() => {
                      handleSelectAttributionMode('agent');
                      setWizardStep('partner');
                    }}
                    className="group text-left p-5 rounded-xl border border-slate-200 bg-white hover:border-[#0F766E] hover:bg-teal-50/20 transition-all cursor-pointer flex flex-col justify-between gap-5"
                  >
                    <div className="flex items-center justify-between">
                      <div className="h-12 w-12 rounded-xl bg-slate-100 group-hover:bg-[#0F766E] text-slate-800 group-hover:text-white flex items-center justify-center transition-colors">
                        <Icons.Briefcase className="h-6 w-6" />
                      </div>
                      <Icons.ArrowRight className="h-4 w-4 text-slate-300 group-hover:text-[#0F766E] group-hover:translate-x-0.5 transition-all" />
                    </div>
                    <div>
                      <p className="text-base font-bold text-slate-950">Agent</p>
                      <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                        Pick or search a registered travel agent with net commission rates & AR invoicing.
                      </p>
                    </div>
                  </button>

                  {/* OTA Card */}
                  <button
                    type="button"
                    onClick={() => {
                      handleSelectAttributionMode('ota');
                      setWizardStep('partner');
                    }}
                    className="group text-left p-5 rounded-xl border border-slate-200 bg-white hover:border-[#0F766E] hover:bg-teal-50/20 transition-all cursor-pointer flex flex-col justify-between gap-5"
                  >
                    <div className="flex items-center justify-between">
                      <div className="h-12 w-12 rounded-xl bg-slate-100 group-hover:bg-[#0F766E] text-slate-800 group-hover:text-white flex items-center justify-center transition-colors">
                        <Icons.Globe className="h-6 w-6" />
                      </div>
                      <Icons.ArrowRight className="h-4 w-4 text-slate-300 group-hover:text-[#0F766E] group-hover:translate-x-0.5 transition-all" />
                    </div>
                    <div>
                      <p className="text-base font-bold text-slate-950">OTA</p>
                      <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                        Viator, Klook, GetYourGuide, Trip.com, Airbnb, Traveloka & custom OTAs from Settings.
                      </p>
                    </div>
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* STEP 2: PARTNER PICKER (AGENT OR OTA) */}
          {wizardStep === 'partner' && (
            <div className="flex-1 min-h-0 flex flex-col">
              <div className="flex-1 overflow-y-auto p-5 sm:p-6">
                <div className="max-w-3xl mx-auto space-y-5">
                  {errorMessage && (
                    <div className="px-3.5 py-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-sm font-semibold flex items-center gap-2">
                      <Icons.AlertCircle className="h-4 w-4 shrink-0 text-rose-600" />
                      <span>{errorMessage}</span>
                    </div>
                  )}

                  {effectiveAttributionMode === 'agent' ? (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <h4 className="text-lg font-bold text-slate-950">Select Travel Agent</h4>
                          <p className="text-xs text-slate-500 mt-0.5">
                            Search registered partner agents or create a new agent profile.
                          </p>
                        </div>
                        {!lockedReferral && (
                          <button
                            type="button"
                            onClick={() => setShowQuickAddAgent((v) => !v)}
                            className="h-9 px-3 rounded-lg border border-slate-300 bg-white hover:border-slate-950 text-xs font-bold text-slate-900 inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <Icons.Plus className="h-3.5 w-3.5" />
                            <span>{showQuickAddAgent ? 'Close Form' : 'Quick Add Agent'}</span>
                          </button>
                        )}
                      </div>

                      {showQuickAddAgent && !lockedReferral && (
                        <div className="p-4 rounded-xl border border-slate-200 bg-slate-50 grid grid-cols-1 sm:grid-cols-12 gap-2.5">
                          {quickAgentError && (
                            <div className="sm:col-span-12 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-700 flex items-start gap-2">
                              <Icons.X className="h-3.5 w-3.5 shrink-0 mt-0.5 text-red-600" />
                              <span>{quickAgentError}</span>
                            </div>
                          )}
                          <input
                            type="text"
                            placeholder="Agent Name *"
                            value={newAgentName}
                            onChange={(e) => setNewAgentName(e.target.value)}
                            className="sm:col-span-3 h-10 bg-white border border-slate-300 rounded-lg px-3 text-sm font-semibold text-slate-900 outline-none focus:border-slate-950"
                          />
                          <input
                            type="text"
                            placeholder="Agency / Company"
                            value={newAgentAgency}
                            onChange={(e) => setNewAgentAgency(e.target.value)}
                            className="sm:col-span-3 h-10 bg-white border border-slate-300 rounded-lg px-3 text-sm text-slate-900 outline-none focus:border-slate-950"
                          />
                          <input
                            type="email"
                            placeholder="Login Email (auto if blank)"
                            value={newAgentEmail}
                            onChange={(e) => setNewAgentEmail(e.target.value)}
                            className="sm:col-span-3 h-10 bg-white border border-slate-300 rounded-lg px-3 text-sm text-slate-900 outline-none focus:border-slate-950"
                          />
                          <input
                            type="text"
                            placeholder="Phone / WhatsApp"
                            value={newAgentPhone}
                            onChange={(e) => setNewAgentPhone(e.target.value)}
                            className="sm:col-span-3 h-10 bg-white border border-slate-300 rounded-lg px-3 text-sm tabular-nums text-slate-900 outline-none focus:border-slate-950"
                          />
                          <select
                            value={newAgentContractMode}
                            onChange={(e) =>
                              setNewAgentContractMode(e.target.value as 'commission' | 'net_rate')
                            }
                            className="sm:col-span-5 h-10 bg-white border border-slate-300 rounded-lg px-2.5 text-xs font-bold text-slate-900 outline-none focus:border-slate-950"
                          >
                            <option value="commission">Commission Mode</option>
                            <option value="net_rate">Net Rate (0% Comm)</option>
                          </select>
                          {newAgentContractMode === 'commission' ? (
                            <input
                              type="number"
                              min={0}
                              max={100}
                              placeholder="Comm %"
                              value={newAgentComm}
                              onChange={(e) => setNewAgentComm(Number(e.target.value) || 0)}
                              className="sm:col-span-3 h-10 bg-white border border-slate-300 rounded-lg px-3 text-sm font-bold tabular-nums text-slate-900 outline-none focus:border-slate-950"
                            />
                          ) : (
                            <div className="sm:col-span-3 h-10 flex items-center justify-center text-xs font-semibold text-slate-500">
                              0% Comm
                            </div>
                          )}
                          <button
                            type="button"
                            disabled={isSavingAgent || !newAgentName.trim()}
                            onClick={handleQuickSaveAgent}
                            className="sm:col-span-4 h-10 bg-[#0F766E] hover:bg-[#115E59] text-white rounded-lg text-xs font-bold cursor-pointer disabled:opacity-40"
                          >
                            {isSavingAgent ? 'Creating...' : 'Save & Create Login'}
                          </button>
                          <p className="sm:col-span-12 text-[11px] text-slate-500">
                            Automatically generates an agent account and temporary password for <code className="font-mono">/agent/login</code>.
                          </p>
                        </div>
                      )}

                      <div className="relative">
                        <Icons.Search className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type="text"
                          value={agentSearchQuery}
                          onChange={(e) => setAgentSearchQuery(e.target.value)}
                          placeholder="Search agent name, agency, WhatsApp, or email..."
                          className="w-full h-11 pl-10 pr-3.5 bg-white border border-slate-300 rounded-lg text-sm font-medium text-slate-950 placeholder:text-slate-400 outline-none focus:border-slate-950"
                        />
                      </div>

                      {filteredAgentOptions.length === 0 ? (
                        <div className="p-8 rounded-xl border border-dashed border-slate-200 text-center">
                          <p className="text-sm font-bold text-slate-900">No matching agents found</p>
                          <p className="text-xs text-slate-500 mt-1">
                            Try a different search or click Quick Add Agent above.
                          </p>
                        </div>
                      ) : (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                          {filteredAgentOptions.map((agent) => {
                            const isSelected = selectedAgentId === agent.id;
                            const agMode = resolveAgentContractMode(agent);
                            const customProductCount = Object.keys(agent.productContracts || {}).length;
                            return (
                              <button
                                key={agent.id}
                                type="button"
                                disabled={Boolean(lockedReferral)}
                                onClick={() => setSelectedAgentId(agent.id)}
                                className={cn(
                                  'text-left p-3.5 rounded-xl border transition-all cursor-pointer flex items-start justify-between gap-3',
                                  isSelected
                                    ? 'border-[#0F766E] bg-teal-50/40 ring-1 ring-[#0F766E]'
                                    : 'border-slate-200 bg-white hover:border-slate-400'
                                )}
                              >
                                <div className="min-w-0">
                                  <p className="text-sm font-bold text-slate-950 truncate">
                                    {agent.name}
                                  </p>
                                  <p className="text-xs text-slate-500 truncate mt-0.5">
                                    {agent.agencyName || 'Independent Partner'}
                                    {customProductCount > 0 ? ` · ${customProductCount} product rates` : ''}
                                  </p>
                                  {(agent.phone || agent.email) && (
                                    <p className="text-[11px] text-slate-400 truncate mt-1 tabular-nums">
                                      {[agent.phone, agent.email].filter(Boolean).join(' · ')}
                                    </p>
                                  )}
                                </div>
                                <div className="shrink-0 flex flex-col items-end gap-1">
                                  {agMode === 'net_rate' ? (
                                    <span className="px-2 py-0.5 rounded-md bg-teal-50 border border-teal-200 text-[#0F766E] text-[11px] font-bold">
                                      Net Rate
                                    </span>
                                  ) : (
                                    <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-800 text-[11px] font-bold tabular-nums">
                                      {agent.commissionRatePct ?? agent.commissionRate ?? 15}% Comm
                                    </span>
                                  )}
                                  {isSelected && (
                                    <span className="inline-flex items-center gap-1 text-[11px] font-bold text-[#0F766E]">
                                      <Icons.Check className="h-3.5 w-3.5" />
                                      Selected
                                    </span>
                                  )}
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      )}

                      <div className="pt-2">
                        <label className="text-xs font-bold text-slate-600 uppercase tracking-wider block mb-1.5">
                          Agent Booking ID (Optional)
                        </label>
                        <input
                          type="text"
                          placeholder="e.g. AGT-2026-0842, VOUCHER-192..."
                          value={agentBookingId}
                          onChange={(e) => setAgentBookingId(e.target.value)}
                          className="w-full sm:max-w-sm h-11 bg-white border border-slate-300 rounded-lg px-3.5 text-sm font-semibold tabular-nums text-slate-950 placeholder:text-slate-400 outline-none focus:border-slate-950"
                        />
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <h4 className="text-lg font-bold text-slate-950">Pick OTA Channel</h4>
                          <p className="text-xs text-slate-500 mt-0.5">
                            Channels are loaded from Setting → OTA Channels. Select the booking source.
                          </p>
                        </div>
                        <span className="text-xs font-semibold text-slate-500 tabular-nums">
                          {otaChannelsList.length} active OTA{otaChannelsList.length === 1 ? '' : 's'}
                        </span>
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                        {otaChannelsList.map((ch) => {
                          const isSelected =
                            String(otaChannelName).toLowerCase() === ch.sourceLabel.toLowerCase();
                          return (
                            <button
                              key={ch.id}
                              type="button"
                              onClick={() => {
                                setOtaChannelName(ch.sourceLabel as BookingSourceChannel);
                                setCommissionPercent(ch.defaultCommissionPct);
                              }}
                              className={cn(
                                'text-left p-4 rounded-xl border transition-all cursor-pointer flex flex-col justify-between gap-3',
                                isSelected
                                  ? 'border-[#0F766E] bg-teal-50/40 ring-1 ring-[#0F766E]'
                                  : 'border-slate-200 bg-white hover:border-slate-400'
                              )}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <div
                                  className={cn(
                                    'h-9 w-9 rounded-lg flex items-center justify-center',
                                    isSelected
                                      ? 'bg-[#0F766E] text-white'
                                      : 'bg-slate-100 text-slate-700'
                                  )}
                                >
                                  <Icons.Globe className="h-4 w-4" />
                                </div>
                                <span className="text-xs font-bold text-slate-600 tabular-nums">
                                  {ch.defaultCommissionPct}%
                                </span>
                              </div>
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-sm font-bold text-slate-950 truncate">
                                  {ch.name}
                                </span>
                                {isSelected && (
                                  <Icons.Check className="h-4 w-4 text-[#0F766E] shrink-0" />
                                )}
                              </div>
                            </button>
                          );
                        })}
                      </div>

                      <div className="pt-2">
                        <label className="text-xs font-bold text-slate-600 uppercase tracking-wider block mb-1.5">
                          OTA Booking / Voucher Reference (Optional)
                        </label>
                        <input
                          type="text"
                          placeholder="e.g. BR-1098421, KLK-99381..."
                          value={otaRef}
                          onChange={(e) => setOtaRef(e.target.value)}
                          className="w-full sm:max-w-sm h-11 bg-white border border-slate-300 rounded-lg px-3.5 text-sm font-semibold tabular-nums text-slate-950 placeholder:text-slate-400 outline-none focus:border-slate-950"
                        />
                      </div>
                    </>
                  )}
                </div>
              </div>

              <div className="px-5 py-3.5 border-t border-slate-200 bg-white flex items-center justify-between gap-3 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setErrorMessage(null);
                    setWizardStep('channel');
                  }}
                  className="h-10 px-4 rounded-lg border border-slate-300 bg-white text-slate-800 hover:bg-slate-50 font-bold text-sm inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Icons.ArrowLeft className="h-4 w-4" />
                  <span>Back</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setErrorMessage(null);
                    if (
                      effectiveAttributionMode === 'agent' &&
                      availableAgents.length > 0 &&
                      !selectedAgentId
                    ) {
                      setErrorMessage('Please select a travel agent or add a new one.');
                      return;
                    }
                    setWizardStep('details');
                  }}
                  className="h-10 px-5 rounded-lg bg-[#0F766E] hover:bg-[#115E59] text-white font-bold text-sm inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <span>Next: Booking Details</span>
                  <Icons.ArrowRight className="h-4 w-4" />
                </button>
              </div>
            </div>
          )}

          {/* STEP 3: BOOKING DETAILS & ORDER ITEMS */}
          {wizardStep === 'details' && (
            <div className="flex-1 min-h-0 flex flex-col">
              <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-4">
                {errorMessage && (
                  <div className="px-3.5 py-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-sm font-semibold flex items-center gap-2">
                    <Icons.AlertCircle className="h-4 w-4 shrink-0 text-rose-600" />
                    <span>{errorMessage}</span>
                  </div>
                )}

                {lockedReferral && (
                  <div className="px-3.5 py-2 rounded-lg bg-slate-950 text-white flex items-center gap-2 text-xs">
                    <Icons.Lock className="h-4 w-4 shrink-0 text-amber-400" />
                    <span className="font-semibold truncate">
                      Locked Returning Guest Referral: {lockedReferral.agentName}
                    </span>
                  </div>
                )}

                {/* Required Fields Only: Guest Name & Tour Date */}
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-3.5 items-start">
                  <div className="sm:col-span-7">
                    <label className="text-xs font-bold text-slate-700 block mb-1.5">
                      Guest Name <span className="text-[#0F766E]">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      autoFocus
                      placeholder="e.g. Didi Suprapta"
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      className="w-full h-11 bg-white border border-slate-300 rounded-lg px-3.5 text-[15px] font-semibold text-slate-950 placeholder:text-slate-400 placeholder:font-normal outline-none focus:border-[#0F766E] focus:ring-1 focus:ring-[#0F766E]/30 transition-colors"
                    />
                  </div>
                  <div className="sm:col-span-5 min-w-0">
                    <label className="text-xs font-bold text-slate-700 block mb-1.5">
                      Tour Date <span className="text-[#0F766E]">*</span>
                    </label>
                    <input
                      type="date"
                      required
                      value={tourDate}
                      onChange={(e) => setTourDate(e.target.value)}
                      className="w-full h-11 min-w-0 appearance-none bg-white border border-slate-300 rounded-lg px-3.5 text-[15px] font-semibold tabular-nums text-slate-950 outline-none focus:border-[#0F766E] focus:ring-1 focus:ring-[#0F766E]/30 transition-colors"
                    />
                  </div>
                </div>

                {/* Collapsible Optional Fields Trigger */}
                <div className="flex items-center justify-between gap-3 pt-0.5">
                  <button
                    type="button"
                    aria-expanded={showOptionalGuestDetails}
                    onClick={() => setShowOptionalGuestDetails((v) => !v)}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-950 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <Icons.ChevronDown
                      className={cn(
                        'h-4 w-4 text-slate-400 transition-transform duration-150',
                        showOptionalGuestDetails && 'rotate-180 text-[#0F766E]'
                      )}
                    />
                    <span>
                      {showOptionalGuestDetails ? 'Hide additional details' : 'More details'}
                    </span>
                    {!showOptionalGuestDetails && (() => {
                      const filled = [
                        phone.trim() ? 'Phone' : '',
                        needsPickup ? 'Pick up' : '',
                        email.trim() ? 'Email' : '',
                        tourTime && tourTime !== '09:00 AM' ? tourTime : '',
                        nationality && nationality !== 'Indonesia' ? nationality : '',
                        effectiveAttributionMode === 'agent' && agentBookingId.trim() ? 'Ref ID' : '',
                        effectiveAttributionMode === 'ota' && otaRef.trim() ? 'OTA Ref' : '',
                      ].filter(Boolean);
                      return (
                        <span className="text-slate-400 font-normal">
                          {filled.length > 0
                            ? `· ${filled.join(' · ')}`
                            : '· Phone, pick up, time, email, returning guest'}
                        </span>
                      );
                    })()}
                  </button>

                  {!lockedReferral && (
                    <button
                      type="button"
                      onClick={() =>
                        setWizardStep(effectiveAttributionMode === 'walkin' ? 'channel' : 'partner')
                      }
                      className="text-xs font-semibold text-[#0F766E] hover:underline cursor-pointer whitespace-nowrap shrink-0"
                    >
                      Change {effectiveAttributionMode === 'walkin' ? 'Channel' : effectiveAttributionMode === 'agent' ? 'Agent' : 'OTA'}
                    </button>
                  )}
                </div>

                {/* Collapsible Optional Details Panel */}
                {showOptionalGuestDetails && (
                  <div className="p-4 rounded-xl bg-slate-50/80 border border-slate-200 space-y-3.5">
                    {(crmContacts.length > 0 || existingBookings.length > 0) && (
                      <div>
                        <label className="text-xs font-semibold text-slate-600 block mb-1">
                          Returning Guest Lookup
                        </label>
                        <EntitySearchCombobox
                          size="sm"
                          value={selectedExistingCustomerId}
                          placeholder="Find returning guest by name, phone, or CUS-ID..."
                          emptyLabel="No existing guests match"
                          options={(() => {
                            const map = new Map<string, any>();
                            crmContacts.forEach((c) => {
                              const name = String(c.fullName || c.guestName || c.name || '').trim();
                              if (!name) return;
                              const cid = String(c.customerId || c.id);
                              map.set((c.email || c.phone || cid).toLowerCase(), {
                                id: cid,
                                label: name,
                                category:
                                  c.lockedAgentName || c.agentName
                                    ? `Agent: ${c.lockedAgentName || c.agentName}`
                                    : 'CRM Guest',
                                sublabel:
                                  [c.phone || c.guestPhone || c.whatsapp, c.email || c.guestEmail]
                                    .filter(Boolean)
                                    .join(' · ') || cid,
                                meta: c.country || c.nationality || undefined,
                                keywords: `${cid} ${name} ${c.phone || ''} ${c.email || ''} ${
                                  c.lockedAgentName || c.agentName || ''
                                }`,
                                data: {
                                  fullName: name,
                                  phone: c.phone || c.guestPhone || c.whatsapp || '',
                                  email: c.email || c.guestEmail || '',
                                  country: c.country || c.nationality || '',
                                },
                              });
                            });
                            existingBookings.forEach((b) => {
                              const name = String(b.customerData?.fullName || '').trim();
                              if (!name || /^walk-in guest$/i.test(name)) return;
                              const cid = b.customerId || resolveCustomerIdFromBooking(b);
                              const key = (b.customerData?.email || b.customerData?.phone || cid).toLowerCase();
                              if (!map.has(key)) {
                                map.set(key, {
                                  id: cid,
                                  label: name,
                                  category: b.agentName && !b.isWalkIn ? `Agent: ${b.agentName}` : 'Past Booking',
                                  sublabel:
                                    [b.customerData?.phone, b.customerData?.email].filter(Boolean).join(' · ') || cid,
                                  meta: b.customerData?.country || b.customerData?.nationality || undefined,
                                  keywords: `${cid} ${name} ${b.customerData?.phone || ''} ${
                                    b.customerData?.email || ''
                                  } ${b.agentName || ''}`,
                                  data: {
                                    fullName: name,
                                    phone: b.customerData?.phone || '',
                                    email: b.customerData?.email || '',
                                    country: b.customerData?.country || b.customerData?.nationality || '',
                                  },
                                });
                              }
                            });
                            return Array.from(map.values());
                          })()}
                          onSelect={(opt) => {
                            if (!opt) {
                              setSelectedExistingCustomerId('');
                              return;
                            }
                            setSelectedExistingCustomerId(opt.id);
                            const d = opt.data;
                            if (d) {
                              setFullName(d.fullName || '');
                              setPhone(d.phone || '');
                              setEmail(d.email || '');
                              if (d.country) setNationality(d.country);
                            }
                          }}
                        />
                      </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                      <div className={effectiveAttributionMode === 'walkin' ? 'sm:col-span-6' : 'sm:col-span-5'}>
                        <label className="text-xs font-semibold text-slate-600 block mb-1">
                          WhatsApp / Phone
                        </label>
                        <input
                          type="tel"
                          placeholder="+62 812..."
                          value={phone}
                          onChange={(e) => setPhone(e.target.value)}
                          className="w-full h-10 bg-white border border-slate-300 rounded-lg px-3 text-sm font-medium tabular-nums text-slate-950 placeholder:text-slate-400 outline-none focus:border-slate-950 transition-colors"
                        />
                      </div>
                      <div className={effectiveAttributionMode === 'walkin' ? 'sm:col-span-6' : 'sm:col-span-4'}>
                        <label className="text-xs font-semibold text-slate-600 block mb-1">
                          Email
                        </label>
                        <input
                          type="email"
                          placeholder="guest@email.com"
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          className="w-full h-10 bg-white border border-slate-300 rounded-lg px-3 text-sm text-slate-950 placeholder:text-slate-400 outline-none focus:border-slate-950 transition-colors"
                        />
                      </div>
                      {effectiveAttributionMode === 'agent' && (
                        <div className="sm:col-span-3">
                          <label className="text-xs font-semibold text-slate-600 block mb-1">
                            Agent Booking ID
                          </label>
                          <input
                            type="text"
                            placeholder="e.g. AGT-8841"
                            value={agentBookingId}
                            onChange={(e) => setAgentBookingId(e.target.value)}
                            className="w-full h-10 bg-white border border-slate-300 rounded-lg px-3 text-sm font-mono font-medium tabular-nums text-slate-950 placeholder:text-slate-400 placeholder:font-sans outline-none focus:border-slate-950 transition-colors"
                          />
                        </div>
                      )}
                      {effectiveAttributionMode === 'ota' && (
                        <div className="sm:col-span-3">
                          <label className="text-xs font-semibold text-slate-600 block mb-1">
                            OTA Voucher Ref
                          </label>
                          <input
                            type="text"
                            placeholder="e.g. KLK-99381"
                            value={otaRef}
                            onChange={(e) => setOtaRef(e.target.value)}
                            className="w-full h-10 bg-white border border-slate-300 rounded-lg px-3 text-sm font-mono font-medium tabular-nums text-slate-950 placeholder:text-slate-400 placeholder:font-sans outline-none focus:border-slate-950 transition-colors"
                          />
                        </div>
                      )}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-start">
                      <div className="sm:col-span-3">
                        <label className="text-xs font-semibold text-slate-600 block mb-1">
                          Pick up
                        </label>
                        <div className="grid grid-cols-2 bg-white border border-slate-200 p-1 rounded-lg h-10">
                          <button
                            type="button"
                            onClick={() => setNeedsPickup(false)}
                            className={cn(
                              'rounded-md text-xs font-bold transition-colors cursor-pointer',
                              !needsPickup ? 'bg-slate-950 text-white' : 'text-slate-500 hover:text-slate-900'
                            )}
                          >
                            No
                          </button>
                          <button
                            type="button"
                            onClick={() => setNeedsPickup(true)}
                            className={cn(
                              'rounded-md text-xs font-bold transition-colors cursor-pointer',
                              needsPickup ? 'bg-[#0F766E] text-white' : 'text-slate-500 hover:text-slate-900'
                            )}
                          >
                            Yes
                          </button>
                        </div>
                      </div>
                      <div className="sm:col-span-5">
                        <label className="text-xs font-semibold text-slate-600 block mb-1">
                          Pick up address {needsPickup && <span className="text-[#0F766E]">*</span>}
                        </label>
                        <input
                          type="text"
                          disabled={!needsPickup}
                          value={needsPickup ? pickupAddress : ''}
                          onChange={(e) => setPickupAddress(e.target.value)}
                          placeholder={
                            needsPickup
                              ? 'Hotel, villa, or pick up address...'
                              : 'Self-arrival at Pier / Beach Club'
                          }
                          className={cn(
                            'w-full h-10 border rounded-lg px-3 text-sm font-medium outline-none transition-colors',
                            needsPickup
                              ? 'bg-white border-slate-300 text-slate-950 placeholder:text-slate-400 focus:border-slate-950'
                              : 'bg-slate-100/70 border-slate-200 text-slate-400 placeholder:text-slate-400 cursor-not-allowed'
                          )}
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <label className="text-xs font-semibold text-slate-600 block mb-1">
                          Time
                        </label>
                        <select
                          value={tourTime}
                          onChange={(e) => setTourTime(e.target.value)}
                          className="w-full h-10 bg-white border border-slate-300 rounded-lg px-2 text-xs font-semibold text-slate-900 outline-none focus:border-slate-950 tabular-nums"
                        >
                          {['07:30 AM', '08:00 AM', '09:00 AM', '10:30 AM', '01:00 PM', '02:30 PM', '04:00 PM'].map(
                            (t) => (
                              <option key={t} value={t}>
                                {t}
                              </option>
                            )
                          )}
                        </select>
                      </div>
                      <div className="sm:col-span-2">
                        <label className="text-xs font-semibold text-slate-600 block mb-1">
                          Country
                        </label>
                        <select
                          value={nationality}
                          onChange={(e) => setNationality(e.target.value)}
                          className="w-full h-10 bg-white border border-slate-300 rounded-lg px-2 text-xs font-semibold text-slate-900 outline-none focus:border-slate-950"
                        >
                          {COUNTRIES.map((c) => (
                            <option key={c} value={c}>
                              {c}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  </div>
                )}

                {/* Product & Order Picker */}
                <div className="pt-3 border-t border-slate-200 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-3.5 overflow-x-auto scrollbar-hide">
                      {catalogTabs.map((tab) => (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={() => {
                            setHasUserPickedItem(false);
                            setActiveCatalogTab(tab.id);
                          }}
                          className={cn(
                            'text-xs font-bold uppercase tracking-wider pb-1 border-b-2 transition-colors cursor-pointer tabular-nums shrink-0',
                            activeCatalogTab === tab.id
                              ? 'border-slate-950 text-slate-950'
                              : 'border-transparent text-slate-400 hover:text-slate-800'
                          )}
                        >
                          {tab.label} ({tab.count})
                        </button>
                      ))}
                    </div>
                    <span className="text-xs font-bold text-slate-500 tabular-nums shrink-0">
                      {bookedItems.length} in order{totalBookingPax > 0 ? ` · ${totalBookingPax} pax` : ''}
                    </span>
                  </div>

                  {effectiveAttributionMode === 'agent' && (
                    <div
                      className={cn(
                        'px-3.5 py-2 rounded-lg border text-xs font-medium flex items-center justify-between gap-2',
                        activeContractMode === 'net_rate'
                          ? 'bg-teal-50/60 border-teal-200 text-[#0F766E]'
                          : 'bg-blue-50/60 border-blue-200 text-blue-800'
                      )}
                    >
                      <span>
                        {activeContractMode === 'net_rate'
                          ? `Net Rate Contract (${activeAgentObj?.name}) — items use contracted Net Rate with 0% commission.`
                          : `Commission Contract (${activeAgentObj?.name}) — items use Published Rate; invoice issued less commission.`}
                      </span>
                      <span className="font-bold uppercase tracking-wider text-[10px] shrink-0">
                        {activeContractMode === 'net_rate' ? 'Net Rate' : 'Published − Comm'}
                      </span>
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                    <div className="sm:col-span-6">
                      <EntitySearchCombobox
                        size="sm"
                        clearable={false}
                        value={selectedItemId}
                        placeholder={`Select ${activeCatalogTab === 'tour' ? 'tour or package' : activeCatalogTab}...`}
                        emptyLabel="No items match"
                        inputClassName="h-11 text-sm font-semibold rounded-lg border-slate-300"
                        options={currentCatalogList.map((item) => {
                          const contract =
                            effectiveAttributionMode === 'agent'
                              ? findAgentProductContract(activeAgentObj, item)
                              : null;
                          const displayPrice =
                            effectiveAttributionMode === 'agent' && activeContractMode === 'net_rate'
                              ? contract?.netRate && contract.netRate > 0
                                ? contract.netRate
                                : item.agentPrice && item.agentPrice > 0
                                ? item.agentPrice
                                : item.price
                              : item.price;
                          const sublabelText =
                            effectiveAttributionMode === 'agent' && activeContractMode === 'net_rate'
                              ? `Published ${formatPrice(item.price)} · Net ${formatPrice(displayPrice)}`
                              : effectiveAttributionMode === 'agent' && activeContractMode === 'commission'
                              ? `Comm ${contract?.commissionPct ?? activeAgentObj?.commissionRatePct ?? activeAgentObj?.commissionRate ?? 15}%${item.sku ? ` · ${item.sku}` : ''}`
                              : item.agentPrice
                              ? `Agent ${formatPrice(item.agentPrice)}${item.sku ? ` · ${item.sku}` : ''}`
                              : item.subtitle || undefined;
                          return {
                            id: item.id,
                            label: item.title,
                            sublabel: sublabelText,
                            meta: formatPrice(displayPrice),
                            keywords: `${item.title} ${item.sku || ''} ${item.subtitle || ''} ${item.category}`,
                            data: item,
                          };
                        })}
                        onSelect={(opt) => {
                          if (!opt) return;
                          setHasUserPickedItem(true);
                          setSelectedItemId(opt.id);
                          const found = opt.data || currentCatalogList.find((x) => x.id === opt.id);
                          setSelectedPkgName(found?.packages?.[0]?.name || '');
                        }}
                      />
                    </div>

                    {currentlySelectedCatalogItem?.packages &&
                    currentlySelectedCatalogItem.packages.length > 0 ? (
                      <div className="sm:col-span-4 min-w-0">
                        <select
                          value={selectedPkgName}
                          onChange={(e) => setSelectedPkgName(e.target.value)}
                          className="w-full h-11 bg-white border border-slate-300 rounded-lg px-2.5 text-sm font-semibold text-slate-900 outline-none focus:border-slate-950"
                        >
                          {currentlySelectedCatalogItem.packages
                            .filter((pkg) =>
                              effectiveAttributionMode === 'agent'
                                ? !String(pkg.id || '').endsWith('_agent') &&
                                  !pkg.name.toLowerCase().startsWith('agent rate')
                                : true
                            )
                            .map((pkg, idx) => {
                              const resolved = resolveAgentAwareItemPrices(
                                currentlySelectedCatalogItem,
                                pkg,
                                1,
                                1,
                                0,
                                effectiveAttributionMode,
                                activeAgentObj
                              );
                              const labelName = resolved.isNetRateApplied
                                ? `${pkg.name} (Net)`
                                : pkg.name;
                              return (
                                <option key={pkg.id || idx} value={pkg.name}>
                                  {labelName} — {formatPrice(resolved.adultPrice)}
                                </option>
                              );
                            })}
                        </select>
                      </div>
                    ) : (
                      <div className="hidden sm:block sm:col-span-4" />
                    )}

                    <button
                      type="button"
                      disabled={!currentlySelectedCatalogItem}
                      onClick={() => handleAddItem()}
                      className="sm:col-span-2 h-11 px-3 rounded-lg bg-slate-950 hover:bg-slate-800 disabled:opacity-40 text-white font-bold text-sm flex items-center justify-center gap-1 cursor-pointer transition-colors whitespace-nowrap"
                    >
                      <Icons.Plus className="h-4 w-4" />
                      <span>Add</span>
                    </button>
                  </div>

                  {/* Added Order Items */}
                  {bookedItems.length === 0 ? (
                    <div className="py-5 flex flex-col items-center justify-center text-center border border-dashed border-slate-200 rounded-lg px-4">
                      <p className="text-sm font-bold text-slate-900">Order is empty</p>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Choose a tour or product above and click Add.
                      </p>
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-200 border border-slate-200 rounded-xl px-3.5 bg-white tabular-nums">
                      {bookedItems.map((item) => {
                        const isPaxBased =
                          item.category === 'tour' ||
                          item.category === 'activity' ||
                          item.category === 'meal';
                        const aPrice = item.adultPrice ?? item.unitPrice;

                        return (
                          <div
                            key={item.id}
                            className="py-2.5 flex flex-wrap sm:flex-nowrap items-center justify-between gap-2.5"
                          >
                            <div className="min-w-0 flex-1">
                              <p className="text-sm font-bold text-slate-950 truncate">{item.title}</p>
                              <p className="text-xs font-medium text-slate-500 truncate mt-0.5">
                                {item.packageName || item.category}
                                {' · '}
                                {item.quantity} {isPaxBased ? 'pax' : 'qty'}
                              </p>
                            </div>

                            <div className="flex items-center gap-2 shrink-0">
                              <div className="inline-flex items-center border border-slate-300 rounded-md h-9 bg-white">
                                <button
                                  type="button"
                                  onClick={() => handleUpdateItemQuantity(item.id, -1)}
                                  className="px-2 h-full text-slate-700 hover:text-slate-950 font-bold cursor-pointer"
                                  aria-label={`Decrease quantity for ${item.title}`}
                                >
                                  −
                                </button>
                                <span className="px-1.5 text-sm font-bold text-slate-950">
                                  {item.quantity}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => handleUpdateItemQuantity(item.id, 1)}
                                  className="px-2 h-full text-slate-700 hover:text-slate-950 font-bold cursor-pointer"
                                  aria-label={`Increase quantity for ${item.title}`}
                                >
                                  +
                                </button>
                              </div>

                              <input
                                type="number"
                                min={0}
                                step="any"
                                aria-label="Unit price"
                                value={aPrice}
                                onChange={(e) => handleUpdateItemPrice(item.id, Number(e.target.value))}
                                className="w-24 h-9 text-right bg-slate-50 border border-slate-300 rounded-md px-2 text-sm font-bold text-slate-950 outline-none focus:bg-white focus:border-slate-950"
                              />

                              <span className="text-sm font-bold text-slate-950 min-w-[82px] text-right">
                                {formatPrice(item.subtotal)}
                              </span>

                              <button
                                type="button"
                                onClick={() => handleRemoveItem(item.id)}
                                className="h-9 w-9 rounded-md text-slate-400 hover:text-rose-600 hover:bg-rose-50 flex items-center justify-center transition-colors cursor-pointer"
                                title="Remove item"
                              >
                                <Icons.Trash2 className="h-4 w-4" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              <div className="px-5 py-3.5 border-t border-slate-200 bg-white flex items-center justify-between gap-3 shrink-0 tabular-nums">
                <button
                  type="button"
                  onClick={() => {
                    setErrorMessage(null);
                    setWizardStep(effectiveAttributionMode === 'walkin' ? 'channel' : 'partner');
                  }}
                  className="h-10 px-4 rounded-lg border border-slate-300 bg-white text-slate-800 hover:bg-slate-50 font-bold text-sm inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Icons.ArrowLeft className="h-4 w-4" />
                  <span>Back</span>
                </button>

                <div className="flex items-center gap-4">
                  <div className="text-right hidden sm:block">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                      Subtotal
                    </p>
                    <p className="text-base font-bold text-slate-950">
                      {formatPrice(financials.grossTotal)}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleProceedFromDetails}
                    className="h-10 px-5 rounded-lg bg-[#0F766E] hover:bg-[#115E59] text-white font-bold text-sm inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <span>Next: Payment</span>
                    <Icons.ArrowRight className="h-4 w-4" />
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* STEP 4: PAYMENT & CONFIRMATION */}
          {wizardStep === 'payment' && (
            <div className="flex-1 min-h-0 flex flex-col">
              <div className="flex-1 min-h-0 overflow-y-auto p-5 sm:p-6">
                {errorMessage && (
                  <div className="mb-4 px-3.5 py-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-sm font-semibold flex items-center gap-2">
                    <Icons.AlertCircle className="h-4 w-4 shrink-0 text-rose-600" />
                    <span>{errorMessage}</span>
                  </div>
                )}

                <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                  {/* Booking Recap */}
                  <div className="lg:col-span-5 rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-3.5 h-fit">
                    <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-slate-200">
                      <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
                        Booking Summary
                      </span>
                      <button
                        type="button"
                        onClick={() => setWizardStep('details')}
                        className="text-xs font-bold text-[#0F766E] hover:underline cursor-pointer"
                      >
                        Edit Details
                      </button>
                    </div>

                    <div className="space-y-2 text-xs">
                      <div className="flex justify-between gap-2">
                        <span className="text-slate-500">Channel</span>
                        <span className="font-bold text-slate-950 text-right">{activeChannelBadgeLabel}</span>
                      </div>
                      <div className="flex justify-between gap-2">
                        <span className="text-slate-500">Guest</span>
                        <span className="font-bold text-slate-950 text-right">{fullName || 'Walk-In Guest'}</span>
                      </div>
                      {phone && (
                        <div className="flex justify-between gap-2">
                          <span className="text-slate-500">Phone</span>
                          <span className="font-semibold text-slate-800 tabular-nums">{phone}</span>
                        </div>
                      )}
                      <div className="flex justify-between gap-2">
                        <span className="text-slate-500">Schedule</span>
                        <span className="font-bold text-slate-950 tabular-nums">
                          {tourDate} · {tourTime}
                        </span>
                      </div>
                      <div className="flex justify-between gap-2">
                        <span className="text-slate-500">Total Pax</span>
                        <span className="font-bold text-slate-950 tabular-nums">
                          {totalBookingPax} pax
                        </span>
                      </div>
                      <div className="flex justify-between gap-2 items-start">
                        <span className="text-slate-500 shrink-0">Pick up</span>
                        <span className="font-semibold text-slate-900 text-right">
                          {needsPickup
                            ? `Yes — ${pickupAddress.trim() || 'Address TBD'}`
                            : 'No (Self-Arrival)'}
                        </span>
                      </div>
                    </div>

                    <div className="pt-2.5 border-t border-slate-200 space-y-1.5">
                      <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                        Items ({bookedItems.length})
                      </p>
                      {bookedItems.map((bi) => (
                        <div key={bi.id} className="flex items-center justify-between gap-2 text-xs tabular-nums">
                          <span className="text-slate-700 truncate">
                            {bi.title} × {bi.quantity}
                          </span>
                          <span className="font-bold text-slate-950 shrink-0">
                            {formatPrice(bi.subtotal)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Commission & Payment Controls */}
                  <div className="lg:col-span-7 space-y-4">
                    {effectiveAttributionMode === 'agent' && (
                      activeContractMode === 'net_rate' ? (
                        <div className="p-4 rounded-xl border border-teal-200 bg-teal-50/40 space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-bold text-[#0F766E] uppercase tracking-wider">
                              Contract Mode: Net Rate (No Commission)
                            </span>
                            <span className="text-xs font-bold text-slate-900">
                              {activeAgentObj?.name || 'Agent'}
                            </span>
                          </div>
                          <p className="text-xs text-slate-600 leading-relaxed">
                            Items are billed at contracted Net Rates. No commission is added or deducted, and the invoice is issued directly to the agent for the full Net total.
                          </p>
                        </div>
                      ) : (
                        <div className="p-4 rounded-xl border border-slate-200 bg-white space-y-3">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-bold text-slate-600 uppercase tracking-wider">
                              Agent Commission (Published − Comm)
                            </span>
                            <span className="text-xs font-bold text-slate-900">
                              {activeAgentObj?.name || 'Agent'}
                            </span>
                          </div>

                          <div className="grid grid-cols-2 gap-2">
                            <select
                              value={commissionType}
                              onChange={(e) => {
                                const nextType = e.target.value as CommissionType;
                                setHasManualCommissionOverride(nextType !== 'percentage');
                                setCommissionType(nextType);
                                if (nextType === 'percentage') {
                                  setCommissionPercent(
                                    activeAgentObj?.tierMode === 'manual' && activeAgentTier
                                      ? activeAgentTier.percentageRate
                                      : activeAgentObj?.commissionRatePct ??
                                          activeAgentObj?.commissionRate ??
                                          activeAgentTier?.percentageRate ??
                                          15
                                  );
                                } else if (nextType === 'fixed_per_product') {
                                  setFixedPerProductAmount(
                                    activeAgentObj?.fixedCommissionPerProductIDR ??
                                      activeAgentTier?.fixedPerProductIDR ??
                                      100000
                                  );
                                } else if (nextType === 'custom') {
                                  setCustomCommissionAmount(activeAgentObj?.customCommissionIDR ?? 0);
                                }
                              }}
                              className="h-10 bg-white border border-slate-300 rounded-lg px-2.5 text-xs font-bold text-slate-900 outline-none"
                            >
                              <option value="percentage">Comm (%)</option>
                              <option value="fixed_per_product">Fixed / Unit</option>
                              <option value="custom">Custom ({currencySymbol})</option>
                              <option value="manual">Manual ({currencySymbol})</option>
                            </select>

                            {commissionType === 'percentage' && (
                              <input
                                type="number"
                                min={0}
                                max={100}
                                step="0.5"
                                value={financials.commissionPercent}
                                onChange={(e) => {
                                  setHasManualCommissionOverride(true);
                                  setCommissionPercent(
                                    Math.max(0, Math.min(100, Number(e.target.value) || 0))
                                  );
                                }}
                                className="h-10 bg-white border border-slate-300 rounded-lg px-3 text-sm font-bold tabular-nums text-slate-950 outline-none"
                              />
                            )}
                            {commissionType === 'fixed_per_product' && (
                              <input
                                type="number"
                                min={0}
                                step={5000}
                                value={fixedPerProductAmount}
                                onChange={(e) => {
                                  setHasManualCommissionOverride(true);
                                  setFixedPerProductAmount(Math.max(0, Number(e.target.value) || 0));
                                }}
                                className="h-10 bg-white border border-slate-300 rounded-lg px-3 text-sm font-bold tabular-nums text-slate-950 outline-none"
                              />
                            )}
                            {commissionType === 'custom' && (
                              <input
                                type="number"
                                min={0}
                                step={5000}
                                value={customCommissionAmount}
                                onChange={(e) => {
                                  setHasManualCommissionOverride(true);
                                  setCustomCommissionAmount(Math.max(0, Number(e.target.value) || 0));
                                }}
                                className="h-10 bg-white border border-slate-300 rounded-lg px-3 text-sm font-bold tabular-nums text-slate-950 outline-none"
                              />
                            )}
                            {commissionType === 'manual' && (
                              <input
                                type="number"
                                min={0}
                                step={5000}
                                value={manualCommissionAmount}
                                onChange={(e) => {
                                  setHasManualCommissionOverride(true);
                                  setManualCommissionAmount(Math.max(0, Number(e.target.value) || 0));
                                }}
                                placeholder="Amount..."
                                className="h-10 bg-white border border-slate-300 rounded-lg px-3 text-sm font-bold tabular-nums text-slate-950 outline-none"
                              />
                            )}
                          </div>
                        </div>
                      )
                    )}

                    {effectiveAttributionMode === 'ota' && (
                      <div className="p-4 rounded-xl border border-slate-200 bg-white grid grid-cols-2 gap-3 items-center">
                        <div>
                          <label className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block mb-1">
                            OTA Channel
                          </label>
                          <p className="text-sm font-bold text-slate-950">{otaChannelName}</p>
                        </div>
                        <div>
                          <label className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block mb-1">
                            OTA Commission (%)
                          </label>
                          <input
                            type="number"
                            min={0}
                            max={100}
                            step="0.5"
                            value={commissionPercent}
                            onChange={(e) =>
                              setCommissionPercent(Math.max(0, Math.min(100, Number(e.target.value) || 0)))
                            }
                            className="w-full h-10 bg-white border border-slate-300 rounded-lg px-3 text-sm font-bold tabular-nums text-slate-950 outline-none"
                          />
                        </div>
                      </div>
                    )}

                    {/* Payment Type */}
                    <div className="space-y-2">
                      <label className="text-xs font-bold text-slate-600 uppercase tracking-wider block">
                        Payment Type
                      </label>
                      <div className="grid grid-cols-3 gap-2">
                        {PAYMENT_METHOD_PRESETS.map((pm) => {
                          const active = paymentMethod === pm.value;
                          return (
                            <button
                              key={pm.value}
                              type="button"
                              onClick={() => handleSelectPaymentMethod(pm.value)}
                              className={cn(
                                'h-10 px-2.5 rounded-lg text-xs font-bold border transition-colors cursor-pointer truncate',
                                active
                                  ? 'bg-slate-950 text-white border-slate-950'
                                  : 'bg-white text-slate-700 border-slate-200 hover:border-slate-400 hover:text-slate-950'
                              )}
                            >
                              {pm.label}
                            </button>
                          );
                        })}
                      </div>
                      {(isInvoicePaymentMethod(paymentMethod) || isOtaSettlementPaymentMethod(paymentMethod)) && (
                        <p className="text-xs font-medium text-[#0F766E]">
                          {isInvoicePaymentMethod(paymentMethod)
                            ? 'Auto-generates an AR Invoice linked in Booking Details.'
                            : 'OTA collects guest payment; bank reconciliation stays clear until OTA payout arrives.'}
                        </p>
                      )}
                    </div>

                    {/* Payment Status */}
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <label className="text-xs font-bold text-slate-600 uppercase tracking-wider block">
                          Payment Status
                        </label>
                        {!canProcessPayments && (
                          <span className="text-[11px] font-medium text-slate-500">
                            Paid confirmation is handled by Accounting
                          </span>
                        )}
                      </div>
                      <div className="grid grid-cols-3 gap-2">
                        {PAYMENT_STATUS_OPTIONS.filter((opt) => {
                          if (opt.value === 'failed') return false;
                          if (!canProcessPayments && (opt.value === 'paid' || opt.value === 'partially_paid')) {
                            return false;
                          }
                          return true;
                        }).map((opt) => {
                          const active = paymentStatus === opt.value;
                          const activeClass =
                            opt.value === 'paid'
                              ? 'bg-emerald-700 text-white border-emerald-700'
                              : opt.value === 'invoiced'
                              ? 'bg-blue-700 text-white border-blue-700'
                              : opt.value === 'partially_paid'
                              ? 'bg-orange-600 text-white border-orange-600'
                              : opt.value === 'pending_ota_payout'
                              ? 'bg-indigo-700 text-white border-indigo-700'
                              : 'bg-amber-600 text-white border-amber-600';
                          return (
                            <button
                              key={opt.value}
                              type="button"
                              onClick={() => setPaymentStatus(opt.value)}
                              className={cn(
                                'h-10 px-2.5 rounded-lg text-xs font-bold border transition-colors cursor-pointer truncate',
                                active
                                  ? activeClass
                                  : 'bg-white text-slate-700 border-slate-200 hover:border-slate-400 hover:text-slate-950'
                              )}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Totals Box */}
                    <div className="p-4 rounded-xl border border-slate-200 bg-[#F8FAFC] space-y-2 tabular-nums">
                      {effectiveAttributionMode === 'agent' && activeContractMode === 'net_rate' ? (
                        <div className="flex items-center justify-between text-xs font-semibold text-slate-600">
                          <span>Contract Basis · Net Rate</span>
                          <span>0% Commission</span>
                        </div>
                      ) : (
                        financials.commissionAmount > 0 && (
                          <>
                            <div className="flex items-center justify-between text-xs font-semibold text-slate-600">
                              <span>Total Published Rate</span>
                              <span className="text-slate-950">{formatPrice(financials.grossTotal)}</span>
                            </div>
                            <div className="flex items-center justify-between text-xs font-semibold text-amber-700">
                              <span>
                                − Commission ({COMMISSION_TYPE_LABELS[commissionType]} · {financials.commissionPercent}%)
                              </span>
                              <span>−{formatPrice(financials.commissionAmount)}</span>
                            </div>
                          </>
                        )
                      )}
                      <div className="flex items-baseline justify-between gap-2 pt-1 border-t border-slate-200/80">
                        <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
                          {effectiveAttributionMode === 'agent' &&
                          (isInvoicePaymentMethod(paymentMethod) || paymentStatus === 'invoiced')
                            ? 'Invoice Issued to Agent'
                            : financials.commissionAmount > 0
                            ? 'Net Total Due'
                            : 'Total Due'}
                        </span>
                        <span className="text-2xl font-bold text-[#0F766E] tracking-tight">
                          {formatPrice(
                            effectiveAttributionMode === 'agent' && activeContractMode === 'net_rate'
                              ? financials.grossTotal
                              : financials.commissionAmount > 0
                              ? financials.netAmount
                              : financials.grossTotal
                          )}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              <div className="px-5 py-3.5 border-t border-slate-200 bg-white flex items-center justify-between gap-3 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setErrorMessage(null);
                    setWizardStep('details');
                  }}
                  className="h-10 px-4 rounded-lg border border-slate-300 bg-white text-slate-800 hover:bg-slate-50 font-bold text-sm inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Icons.ArrowLeft className="h-4 w-4" />
                  <span>Back to Details</span>
                </button>

                <button
                  type="submit"
                  disabled={isSubmitting || bookedItems.length === 0}
                  className="h-11 px-6 rounded-lg bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-40 text-white font-bold text-sm inline-flex items-center justify-center gap-2 cursor-pointer transition-colors"
                >
                  {isSubmitting ? (
                    <>
                      <Icons.Loader2 className="h-4 w-4 animate-spin" />
                      <span>Saving Booking...</span>
                    </>
                  ) : (
                    <>
                      <Icons.Check className="h-4 w-4" />
                      <span>Create Booking</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          )}
          {/* STEP 5: SUCCESS */}
          {wizardStep === 'success' && createdSummary && (
            <div className="flex-1 min-h-0 flex flex-col">
              <div className="flex-1 overflow-y-auto p-6 sm:p-8 flex flex-col justify-center">
                <div className="max-w-lg mx-auto w-full space-y-6">
                  <div className="text-center space-y-2">
                    <div className="mx-auto h-14 w-14 rounded-full bg-emerald-50 text-emerald-600 flex items-center justify-center">
                      <Icons.Check className="h-7 w-7 stroke-[2.5]" />
                    </div>
                    <h4 className="text-2xl font-bold text-slate-950 tracking-tight">
                      Booking Created
                    </h4>
                    <div className="inline-flex items-center gap-2 text-sm text-slate-600">
                      <span>Reference</span>
                      <span className="font-mono font-bold text-slate-950 tabular-nums">
                        {createdSummary.bookingRef}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard?.writeText(createdSummary.bookingRef).catch(() => {});
                          setCopiedBookingRef(true);
                          window.setTimeout(() => setCopiedBookingRef(false), 1800);
                        }}
                        className="text-xs font-semibold text-[#0F766E] hover:underline cursor-pointer"
                      >
                        {copiedBookingRef ? 'Copied' : 'Copy'}
                      </button>
                    </div>
                  </div>

                  <div className="rounded-xl border border-slate-200 bg-slate-50/70 divide-y divide-slate-200/80 text-sm">
                    <div className="px-4 py-3 flex items-center justify-between gap-3">
                      <span className="text-slate-500">Channel</span>
                      <span className="font-semibold text-slate-950 text-right truncate max-w-[65%]">
                        {createdSummary.channelLabel}
                      </span>
                    </div>
                    <div className="px-4 py-3 flex items-center justify-between gap-3">
                      <span className="text-slate-500">Guest</span>
                      <span className="font-semibold text-slate-950 text-right">
                        {createdSummary.guestName}
                      </span>
                    </div>
                    <div className="px-4 py-3 flex items-center justify-between gap-3">
                      <span className="text-slate-500">Date & Order</span>
                      <span className="font-semibold text-slate-950 text-right tabular-nums">
                        {createdSummary.tourDate} · {createdSummary.itemCount} item{createdSummary.itemCount === 1 ? '' : 's'} · {createdSummary.paxCount} pax
                      </span>
                    </div>
                    <div className="px-4 py-3 flex items-center justify-between gap-3">
                      <span className="text-slate-500">Payment</span>
                      <span className="font-semibold text-slate-950 text-right">
                        {createdSummary.paymentMethod} · {createdSummary.paymentStatusLabel}
                      </span>
                    </div>
                    <div className="px-4 py-3.5 flex items-baseline justify-between gap-3 bg-white rounded-b-xl">
                      <span className="text-slate-600 font-semibold">
                        {createdSummary.isNetRateAgent
                          ? 'Net Contract Total'
                          : createdSummary.commissionAmount > 0
                          ? 'Net Total Due'
                          : 'Total Amount'}
                      </span>
                      <span className="text-xl font-bold text-[#0F766E] tabular-nums">
                        {formatPrice(createdSummary.totalDue)}
                      </span>
                    </div>
                  </div>

                  {createdSummary.invoiceAutoCreated && (
                    <p className="text-center text-xs text-slate-500">
                      An AR invoice has been generated and linked to this booking.
                    </p>
                  )}
                </div>
              </div>

              <div className="px-5 py-3.5 border-t border-slate-200 bg-white flex flex-wrap items-center justify-between gap-3 shrink-0">
                <button
                  type="button"
                  onClick={handleStartNewBooking}
                  className="h-10 px-4 rounded-lg border border-slate-300 bg-white text-slate-800 hover:bg-slate-50 font-semibold text-sm inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Icons.Plus className="h-4 w-4" />
                  <span>New Booking</span>
                </button>

                <div className="flex items-center gap-2.5">
                  {createdBookingForRfid && (
                    <button
                      type="button"
                      onClick={() => setIsHardwareWriterOpen(true)}
                      className="h-10 px-4 rounded-lg border border-slate-300 bg-white text-slate-800 hover:bg-slate-50 font-semibold text-sm inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Icons.Radio className="h-4 w-4 text-[#0F766E]" />
                      <span>Write Wristband</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={onClose}
                    className="h-10 px-6 rounded-lg bg-[#0F766E] hover:bg-[#115E59] text-white font-semibold text-sm inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                  >
                    <span>Done</span>
                  </button>
                </div>
              </div>
            </div>
          )}
        </form>
      </div>

      <RfidHardwareWriterModal
        booking={createdBookingForRfid}
        isOpen={isHardwareWriterOpen}
        onClose={() => setIsHardwareWriterOpen(false)}
      />

      <AgentCredentialsModal
        credentials={quickAgentCredentials}
        onClose={() => setQuickAgentCredentials(null)}
      />
    </div>
  );
}
