import React, { useState, useEffect, useMemo } from 'react';
import { db, auth } from '../../lib/firebase';
import { collection, addDoc, getDocs, serverTimestamp } from 'firebase/firestore';
import { Tour, Booking, BookedLineItem, AgentProfile, ProductPackage, ProductInclusionItem, CommissionType } from '../../types';
import * as Icons from 'lucide-react';
import { cn, formatPrice, getCurrencySymbol, resolvePackagePricing } from '../../lib/utils';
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
import { StoredWristbandDoc } from './nfcHubHelpers';
import { COUNTRIES } from '../../constants';
import RfidHardwareWriterModal from './RfidHardwareWriterModal';
import EntitySearchCombobox from './EntitySearchCombobox';

interface ManualBookingModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
  tours: Tour[];
}

interface LiveInventoryItem {
  id: string;
  title: string;
  category: 'tour' | 'activity' | 'meal' | 'rental' | 'merchandise';
  price: number;
  childPrice?: number;
  cogsIDR?: number;
  packages?: ProductPackage[];
  timeSlots?: string[];
  redeemableItems?: ProductInclusionItem[];
}

export default function ManualBookingModal({
  isOpen,
  onClose,
  onSuccess,
  tours,
}: ManualBookingModalProps) {
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [createdBookingForRfid, setCreatedBookingForRfid] = useState<Booking | null>(null);
  const [isHardwareWriterOpen, setIsHardwareWriterOpen] = useState(false);

  // Live Catalog & Agent Data
  const [liveActivities, setLiveActivities] = useState<LiveInventoryItem[]>([]);
  const [liveMeals, setLiveMeals] = useState<LiveInventoryItem[]>([]);
  const [liveRentals, setLiveRentals] = useState<LiveInventoryItem[]>([]);
  const [liveMerch, setLiveMerch] = useState<LiveInventoryItem[]>([]);
  const [savedAgents, setSavedAgents] = useState<AgentProfile[]>([]);
  const [crmContacts, setCrmContacts] = useState<any[]>([]);
  const [existingBookings, setExistingBookings] = useState<Booking[]>([]);
  const [existingWristbands, setExistingWristbands] = useState<StoredWristbandDoc[]>([]);
  const { tiers: commissionTiers } = useCommissionTiers();

  // 1. Guest & Schedule State
  const [selectedExistingCustomerId, setSelectedExistingCustomerId] = useState<string>('');
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [nationality, setNationality] = useState('Indonesia');
  const [pickupAddress, setPickupAddress] = useState('');
  const [tourDate, setTourDate] = useState<string>(() => new Date().toISOString().split('T')[0]);
  const [tourTime, setTourTime] = useState<string>('09:00 AM');
  const [adults, setAdults] = useState<number>(2);
  const [children, setChildren] = useState<number>(0);

  // 2. Products & Packages Selector State
  const [activeCatalogTab, setActiveCatalogTab] = useState<'tour' | 'activity' | 'meal' | 'rental' | 'merchandise'>('tour');
  const [selectedItemId, setSelectedItemId] = useState<string>('');
  const [selectedPkgName, setSelectedPkgName] = useState<string>('');
  const [bookedItems, setBookedItems] = useState<BookedLineItem[]>([]);

  // 3. Source, Agent & Payment State
  const [attributionMode, setAttributionMode] = useState<'walkin' | 'agent' | 'ota'>('walkin');
  const [selectedAgentId, setSelectedAgentId] = useState<string>('');
  const [commissionType, setCommissionType] = useState<CommissionType>('percentage');
  const [commissionPercent, setCommissionPercent] = useState<number>(0);
  const [fixedPerProductAmount, setFixedPerProductAmount] = useState<number>(100000);
  const [customCommissionAmount, setCustomCommissionAmount] = useState<number>(0);
  const [manualCommissionAmount, setManualCommissionAmount] = useState<number>(0);
  const [otaChannelName, setOtaChannelName] = useState<BookingSourceChannel>('OTA - Viator');
  const [paymentMethod, setPaymentMethod] = useState<string>('Cash');
  const [paymentStatus, setPaymentStatus] = useState<'paid' | 'pending'>('paid');

  // Inline Quick-Add Agent State
  const [showQuickAddAgent, setShowQuickAddAgent] = useState(false);
  const [newAgentName, setNewAgentName] = useState('');
  const [newAgentAgency, setNewAgentAgency] = useState('');
  const [newAgentComm, setNewAgentComm] = useState<number>(20);
  const [isSavingAgent, setIsSavingAgent] = useState(false);

  // Minimalist Progressive Disclosure Toggles
  const [showOptionalGuestDetails, setShowOptionalGuestDetails] = useState(false);
  const [showExistingGuestSearch, setShowExistingGuestSearch] = useState(false);

  const currencySymbol = getCurrencySymbol();

  // Deduplicated Tour Catalog
  const liveTours = useMemo<LiveInventoryItem[]>(() => {
    const map = new Map<string, LiveInventoryItem>();
    tours.forEach((t) => {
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
  }, [tours]);

  // Load live inventory, agents, and CRM contacts when modal opens
  useEffect(() => {
    if (!isOpen) return;
    let isMounted = true;

    const loadCollections = async () => {
      try {
        const [actSnap, mealSnap, rentSnap, merchSnap, agentsSnap, usersSnap, crmSnap, bookingsSnap, bandsSnap] =
          await Promise.all([
            getDocs(collection(db, 'activities')).catch(() => null),
            getDocs(collection(db, 'meals')).catch(() => null),
            getDocs(collection(db, 'rentals')).catch(() => null),
            getDocs(collection(db, 'merchandise')).catch(() => null),
            getDocs(collection(db, 'agents')).catch(() => null),
            getDocs(collection(db, 'users')).catch(() => null),
            getDocs(collection(db, 'crm_contacts')).catch(() => null),
            getDocs(collection(db, 'bookings')).catch(() => null),
            getDocs(collection(db, 'rfid_wristbands')).catch(() => null),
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

        const agentMap = new Map<string, AgentProfile>();
        agentsSnap?.forEach((d) => {
          const data = d.data();
          agentMap.set(d.id, {
            id: d.id,
            name: data.name || data.displayName || 'Travel Agent',
            agencyName: data.agencyName || data.companyName || '',
            phone: data.phone || data.whatsapp || '',
            email: data.email || '',
            commissionType: data.commissionType || 'percentage',
            commissionRate: Number(data.commissionRate ?? 20),
            fixedCommissionPerProductIDR: Number(data.fixedCommissionPerProductIDR ?? 100000),
            customCommissionIDR: Number(data.customCommissionIDR ?? 0),
            tierMode: data.tierMode || 'auto',
            tierId: data.tierId || undefined,
            tierName: data.tierName || undefined,
            status: data.status || 'active',
          });
        });
        usersSnap?.forEach((d) => {
          const data = d.data();
          if (data.role === 'agent' && !agentMap.has(d.id)) {
            agentMap.set(d.id, {
              id: d.id,
              name: data.displayName || data.name || data.email || 'Partner Agent',
              agencyName: data.companyName || data.agencyName || '',
              phone: data.whatsapp || data.phone || '',
              email: data.email || '',
              commissionType: data.commissionType || 'percentage',
              commissionRate: Number(data.commissionRate ?? 20),
              fixedCommissionPerProductIDR: Number(data.fixedCommissionPerProductIDR ?? 100000),
              customCommissionIDR: Number(data.customCommissionIDR ?? 0),
              tierMode: data.tierMode || 'auto',
              tierId: data.tierId || undefined,
              tierName: data.tierName || undefined,
              status: 'active',
            });
          }
        });
        const mergedAgents = Array.from(agentMap.values());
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
        return liveActivities;
      case 'meal':
        return liveMeals;
      case 'rental':
        return liveRentals;
      case 'merchandise':
        return liveMerch;
    }
  }, [activeCatalogTab, liveTours, liveActivities, liveMeals, liveRentals, liveMerch]);

  // Keep selectedItemId and selectedPkgName synced when switching tabs or items
  useEffect(() => {
    if (currentCatalogList.length > 0) {
      const exists = currentCatalogList.find((x) => x.id === selectedItemId);
      const target = exists || currentCatalogList[0];
      setSelectedItemId(target.id);
      setSelectedPkgName(target.packages?.[0]?.name || '');
    } else {
      setSelectedItemId('');
      setSelectedPkgName('');
    }
  }, [activeCatalogTab, currentCatalogList]);

  const currentlySelectedCatalogItem = useMemo(
    () => currentCatalogList.find((x) => x.id === selectedItemId) || null,
    [currentCatalogList, selectedItemId]
  );

  // Recalculate quantities & tiered Adult/Child rates on existing Tour/Activity/Meal items when Adults/Children change
  useEffect(() => {
    const safeAdults = Math.max(1, Number(adults) || 1);
    const safeChildren = Math.max(0, Number(children) || 0);
    const totalPax = safeAdults + safeChildren;

    setBookedItems((prev) =>
      prev.map((bi) => {
        if (bi.category !== 'tour' && bi.category !== 'activity' && bi.category !== 'meal') {
          return bi;
        }
        const allCatalog = [...liveTours, ...liveActivities, ...liveMeals, ...liveRentals, ...liveMerch];
        const src = allCatalog.find((x) => x.category === bi.category && x.id === bi.itemId);
        const pkg = src?.packages?.find((p) => p.name === bi.packageName) || src?.packages?.[0];

        const resolved = pkg
          ? resolvePackagePricing(pkg, totalPax, bi.adultPrice ?? bi.unitPrice, safeAdults, safeChildren)
          : {
              adultPrice: bi.adultPrice ?? bi.unitPrice,
              childPrice: bi.childPrice ?? src?.childPrice ?? bi.unitPrice,
            };

        const nextAdultPrice = Number(resolved.adultPrice || 0);
        const nextChildPrice = Number(resolved.childPrice ?? nextAdultPrice);
        const nextSubtotal = Number(
          (safeAdults * nextAdultPrice + safeChildren * nextChildPrice).toFixed(2)
        );

        return {
          ...bi,
          quantity: totalPax,
          adultQty: safeAdults,
          childQty: safeChildren,
          unitPrice: nextAdultPrice,
          adultPrice: nextAdultPrice,
          childPrice: nextChildPrice,
          subtotal: nextSubtotal,
        };
      })
    );
  }, [adults, children, liveTours, liveActivities, liveMeals, liveRentals, liveMerch]);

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

  // Apply agent's configured commission type & performance tier defaults when agent or attribution changes
  useEffect(() => {
    if (attributionMode === 'walkin') {
      setCommissionType('percentage');
      setCommissionPercent(0);
    } else if (attributionMode === 'agent') {
      const ag = activeAgentObj;
      const tier = activeAgentTier;
      const defaultType: CommissionType = ag?.commissionType || 'percentage';
      setCommissionType(defaultType);
      setCommissionPercent(
        ag?.tierMode === 'manual' && tier
          ? tier.percentageRate
          : tier && ag?.tierMode !== undefined
          ? tier.percentageRate
          : ag?.commissionRate ?? tier?.percentageRate ?? 15
      );
      setFixedPerProductAmount(
        ag?.fixedCommissionPerProductIDR ?? tier?.fixedPerProductIDR ?? 100000
      );
      setCustomCommissionAmount(ag?.customCommissionIDR ?? 0);
    } else if (attributionMode === 'ota') {
      setCommissionType('percentage');
      setCommissionPercent(20);
    }
  }, [attributionMode, selectedAgentId, activeAgentObj?.id, activeAgentTier?.id]);

  // Add or update item in `bookedItems` (Strictly prevents duplicate rows!)
  const handleAddItem = (item?: LiveInventoryItem, explicitPkgName?: string) => {
    const target = item || currentlySelectedCatalogItem;
    if (!target) return;

    const pkgName =
      explicitPkgName !== undefined
        ? explicitPkgName
        : item
        ? item.packages?.[0]?.name || ''
        : selectedPkgName || target.packages?.[0]?.name || '';

    const pkgObj = target.packages?.find((p) => p.name === pkgName) || target.packages?.[0];
    const isPaxBased =
      target.category === 'tour' || target.category === 'activity' || target.category === 'meal';
    const safeAdults = Math.max(1, Number(adults) || 1);
    const safeChildren = Math.max(0, Number(children) || 0);
    const defaultQty = isPaxBased ? safeAdults + safeChildren : 1;

    const { adultPrice, childPrice } = resolvePackagePricing(
      pkgObj,
      defaultQty,
      target.price,
      isPaxBased ? safeAdults : 1,
      isPaxBased ? safeChildren : 0
    );
    const effectiveChildPrice = pkgObj ? childPrice : Number(target.childPrice ?? adultPrice);
    const initialSubtotal = isPaxBased
      ? Number((safeAdults * adultPrice + safeChildren * effectiveChildPrice).toFixed(2))
      : Number((defaultQty * adultPrice).toFixed(2));

    setBookedItems((prev) => {
      // Match by category + normalized title + packageName so identical items NEVER duplicate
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
        if (isPaxBased) {
          updated[matchIdx] = {
            ...current,
            quantity: defaultQty,
            adultQty: safeAdults,
            childQty: safeChildren,
            unitPrice: adultPrice,
            adultPrice,
            childPrice: effectiveChildPrice,
            subtotal: initialSubtotal,
          };
          return updated;
        }
        const nextQty = current.quantity + 1;
        const recalculatedUnit = pkgObj
          ? resolvePackagePricing(pkgObj, nextQty, current.unitPrice).adultPrice
          : current.unitPrice;
        updated[matchIdx] = {
          ...current,
          quantity: nextQty,
          unitPrice: recalculatedUnit,
          adultPrice: recalculatedUnit,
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
          adultQty: isPaxBased ? safeAdults : defaultQty,
          childQty: isPaxBased ? safeChildren : 0,
          unitPrice: adultPrice,
          adultPrice,
          childPrice: isPaxBased ? effectiveChildPrice : 0,
          subtotal: initialSubtotal,
          date: tourDate,
          timeSlot: target.timeSlots?.[0] || tourTime,
          ...(resolvedRedeemableItems ? { redeemableItems: resolvedRedeemableItems } : {}),
        },
      ];
    });
    setErrorMessage(null);
  };

  const handleUpdateItemQuantity = (id: string, delta: number) => {
    setBookedItems((prev) =>
      prev
        .map((item) => {
          if (item.id !== id) return item;
          const nextQty = item.quantity + delta;
          if (nextQty <= 0) return null;

          const allCatalog = [...liveTours, ...liveActivities, ...liveMeals, ...liveRentals, ...liveMerch];
          const src = allCatalog.find((x) => x.category === item.category && x.id === item.itemId);
          const pkg = src?.packages?.find((p) => p.name === item.packageName) || src?.packages?.[0];
          const nextUnitPrice = pkg
            ? resolvePackagePricing(pkg, nextQty, item.unitPrice).adultPrice
            : item.unitPrice;

          return {
            ...item,
            quantity: nextQty,
            adultQty: nextQty,
            childQty: 0,
            unitPrice: nextUnitPrice,
            adultPrice: nextUnitPrice,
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
        const isPaxBased =
          item.category === 'tour' || item.category === 'activity' || item.category === 'meal';
        const aQty = isPaxBased ? (item.adultQty ?? Math.max(1, adults)) : item.quantity;
        const cQty = isPaxBased ? (item.childQty ?? Math.max(0, children)) : 0;
        const cPrice = isPaxBased ? (item.childPrice ?? 0) : 0;
        const nextSubtotal = isPaxBased
          ? Number((aQty * safePrice + cQty * cPrice).toFixed(2))
          : Number((item.quantity * safePrice).toFixed(2));
        return {
          ...item,
          unitPrice: safePrice,
          adultPrice: safePrice,
          subtotal: nextSubtotal,
        };
      })
    );
  };

  const handleUpdateItemChildPrice = (id: string, nextChildPrice: number) => {
    const safeChildPrice = Math.max(0, nextChildPrice);
    setBookedItems((prev) =>
      prev.map((item) => {
        if (item.id !== id) return item;
        const aQty = item.adultQty ?? Math.max(1, adults);
        const cQty = item.childQty ?? Math.max(0, children);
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
    if (!newAgentName.trim()) return;
    setIsSavingAgent(true);
    try {
      const payload = {
        name: newAgentName.trim(),
        agencyName: newAgentAgency.trim() || newAgentName.trim(),
        phone: '',
        email: '',
        commissionRate: Number(newAgentComm) || 20,
        status: 'active' as const,
        createdAt: new Date().toISOString(),
      };
      const docRef = await addDoc(collection(db, 'agents'), payload);
      const created: AgentProfile = { id: docRef.id, ...payload };
      setSavedAgents((prev) => [created, ...prev]);
      setSelectedAgentId(created.id);
      setCommissionPercent(created.commissionRate || 20);
      setShowQuickAddAgent(false);
      setNewAgentName('');
      setNewAgentAgency('');
    } catch (err) {
      console.error('Failed saving agent:', err);
    } finally {
      setIsSavingAgent(false);
    }
  };

  // Financial Summary (supports Percentage, Fixed per Product, Custom, and Manual commission types)
  const productUnitsCount = useMemo(
    () => countBookedProductUnits(bookedItems, Math.max(1, (Number(adults) || 1) + (Number(children) || 0))),
    [bookedItems, adults, children]
  );

  const financials = useMemo(() => {
    const grossTotal = bookedItems.reduce((sum, item) => sum + item.subtotal, 0);
    if (attributionMode === 'walkin' && !lockedReferral) {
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

    const effectiveType: CommissionType =
      attributionMode === 'ota' && !lockedReferral ? 'percentage' : commissionType;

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
    attributionMode,
    lockedReferral,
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
      const totalRequiredBands = Math.max(1, (Number(adults) || 1) + (Number(children) || 0));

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
          pickupAddress: pickupAddress.trim() || 'Meet at Pier / Beach Club',
          specialRequirements: '',
        },
        date: tourDate,
        time: tourTime,
        timeSlot: tourTime,
        participants: {
          adults: Math.max(1, Number(adults) || 1),
          children: Math.max(0, Number(children) || 0),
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
        commissionType: effectiveMode === 'agent' ? financials.commissionType : 'percentage',
        ...(financials.commissionType === 'fixed_per_product'
          ? {
              commissionFixedPerProductIDR: financials.fixedPerProductAmount,
              commissionProductCount: financials.productUnitsCount,
            }
          : {}),
        ...(activeAgentTier && effectiveMode === 'agent'
          ? { commissionTierName: activeAgentTier.name }
          : {}),
        agentCommissionPercent: financials.commissionPercent,
        agentCommissionAmount: financials.commissionAmount,
        agentCommissionStatus: 'pending',
        netAmount: financials.netAmount,
        merchantFee: financials.commissionAmount,
        supplierEarnings: financials.netAmount,
        totalAmount: financials.grossTotal,
        status: 'confirmed',
        paymentMethod,
        paymentStatus,
        paymentId: bookingRef,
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
        internalNotes: lockedReferral
          ? `Extra booking locked to referring agent ${lockedReferral.agentName}`
          : '',
        accountingSynced: false,
        logs: [
          {
            timestamp: new Date().toISOString(),
            type: 'system',
            message: `Booking created (${sanitizedBookedItems.length} item${sanitizedBookedItems.length === 1 ? '' : 's'}) · Gross ${formatPrice(financials.grossTotal)} · Comm ${formatPrice(financials.commissionAmount)} (${COMMISSION_TYPE_LABELS[financials.commissionType]}) · Net ${formatPrice(financials.netAmount)}${lockedReferral ? ` · Referral Locked: ${lockedReferral.agentName}` : ''}`,
            userName: auth.currentUser?.displayName || auth.currentUser?.email || 'Admin',
          },
        ],
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };

      const docRef = await addDoc(collection(db, 'bookings'), bookingData);
      const fullBooking: Booking = { id: docRef.id, ...bookingData };

      // Sync customer to CRM, reserve tour seats / deduct stock, and normalize financial metadata
      await deductInventoryForBooking(fullBooking).catch(() => {});
      await issueRfidAndSyncBookingToLedger(fullBooking);

      onSuccess();
      onClose();
    } catch (err: any) {
      console.error('Error creating booking:', err);
      setErrorMessage(err?.message || 'Failed to create booking. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  if (!isOpen) return null;

  const catalogTabs = (
    [
      { id: 'tour', label: 'Tours', count: liveTours.length },
      { id: 'activity', label: 'Activities', count: liveActivities.length },
      { id: 'meal', label: 'Meals', count: liveMeals.length },
      { id: 'rental', label: 'Rentals', count: liveRentals.length },
      { id: 'merchandise', label: 'Merchandise', count: liveMerch.length },
    ] as const
  ).filter((tab) => tab.id === 'tour' || tab.count > 0);

  const PAYMENT_METHOD_PRESETS = [
    { value: 'Cash', label: 'Cash' },
    { value: 'QRIS / E-Wallet', label: 'QRIS' },
    { value: 'Credit / Debit Card', label: 'Card' },
    { value: 'Bank Transfer (BCA)', label: 'Transfer' },
    { value: 'Agent Credit / Collect', label: 'Agent Credit' },
  ] as const;

  return (
    <div
      className="fixed inset-0 z-[200] flex items-center justify-center p-2 sm:p-4 bg-slate-950/50 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="relative bg-white rounded-xl border border-slate-200 shadow-md w-full max-w-5xl max-h-[94vh] lg:h-[min(676px,92vh)] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Swiss Minimalist Single-Row Header */}
        <div className="h-14 px-5 border-b border-slate-200 flex items-center justify-between gap-3 bg-white shrink-0">
          <div className="flex items-center gap-4 min-w-0">
            <h3 className="text-xl font-bold text-slate-950 tracking-tight whitespace-nowrap">
              New Booking
            </h3>
            <div className="hidden sm:flex items-center gap-2">
              {(crmContacts.length > 0 || existingBookings.length > 0) && (
                <button
                  type="button"
                  onClick={() => setShowExistingGuestSearch((v) => !v)}
                  className={cn(
                    'h-8 px-3 rounded-md text-xs font-bold transition-colors cursor-pointer inline-flex items-center gap-1.5 border',
                    showExistingGuestSearch
                      ? 'bg-slate-950 text-white border-slate-950'
                      : 'bg-white text-slate-700 border-slate-200 hover:border-slate-400 hover:text-slate-950'
                  )}
                >
                  <Icons.Search className="h-3.5 w-3.5" />
                  <span>{showExistingGuestSearch ? 'Close Lookup' : 'Returning Guest'}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowOptionalGuestDetails((v) => !v)}
                className={cn(
                  'h-8 px-3 rounded-md text-xs font-bold transition-colors cursor-pointer inline-flex items-center gap-1.5 border',
                  showOptionalGuestDetails
                    ? 'bg-slate-950 text-white border-slate-950'
                    : 'bg-white text-slate-700 border-slate-200 hover:border-slate-400 hover:text-slate-950'
                )}
              >
                <Icons.SlidersHorizontal className="h-3.5 w-3.5" />
                <span>{showOptionalGuestDetails ? 'Hide Extra' : 'Email / Time / Country'}</span>
              </button>
            </div>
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

        {/* 2-Column POS Split Form (No Outer Scroll on Desktop) */}
        <form
          onSubmit={handleSubmit}
          className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12 overflow-y-auto lg:overflow-hidden"
        >
          {/* LEFT COLUMN (7/12): GUEST DETAILS + POS ITEM SELECTOR + ORDER CART */}
          <div className="lg:col-span-7 flex flex-col min-h-0 bg-white lg:border-r border-slate-200">
            <div className="p-5 space-y-4 shrink-0 border-b border-slate-200">
              {errorMessage && (
                <div className="px-3.5 py-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-sm font-semibold flex items-center gap-2">
                  <Icons.AlertCircle className="h-4 w-4 shrink-0 text-rose-600" />
                  <span>{errorMessage}</span>
                </div>
              )}

              {/* Mobile quick toggles */}
              <div className="flex sm:hidden items-center gap-2">
                {(crmContacts.length > 0 || existingBookings.length > 0) && (
                  <button
                    type="button"
                    onClick={() => setShowExistingGuestSearch((v) => !v)}
                    className={cn(
                      'h-8 px-3 rounded-md text-xs font-bold border cursor-pointer',
                      showExistingGuestSearch
                        ? 'bg-slate-950 text-white border-slate-950'
                        : 'bg-white text-slate-700 border-slate-200'
                    )}
                  >
                    Returning Guest
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowOptionalGuestDetails((v) => !v)}
                  className={cn(
                    'h-8 px-3 rounded-md text-xs font-bold border cursor-pointer',
                    showOptionalGuestDetails
                      ? 'bg-slate-950 text-white border-slate-950'
                      : 'bg-white text-slate-700 border-slate-200'
                  )}
                >
                  Extra Details
                </button>
              </div>

              {/* Optional Returning Guest Search */}
              {showExistingGuestSearch && (crmContacts.length > 0 || existingBookings.length > 0) && (
                <div className="pb-2 border-b border-slate-100">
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
                      setShowExistingGuestSearch(false);
                    }}
                  />
                </div>
              )}

              {/* Row 1: Guest Name + WhatsApp */}
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                <div className="sm:col-span-7">
                  <label className="text-xs font-bold text-slate-600 uppercase tracking-wider block mb-1">
                    Guest Name <span className="text-[#0F766E]">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Didi Suprapta"
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    className="w-full h-11 bg-white border border-slate-300 rounded-lg px-3.5 text-[15px] font-semibold text-slate-950 placeholder:text-slate-400 placeholder:font-normal outline-none focus:border-slate-950 transition-colors"
                  />
                </div>
                <div className="sm:col-span-5">
                  <label className="text-xs font-bold text-slate-600 uppercase tracking-wider block mb-1">
                    WhatsApp / Phone
                  </label>
                  <input
                    type="tel"
                    placeholder="+62 812..."
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    className="w-full h-11 bg-white border border-slate-300 rounded-lg px-3.5 text-[15px] font-semibold tabular-nums text-slate-950 placeholder:text-slate-400 placeholder:font-normal outline-none focus:border-slate-950 transition-colors"
                  />
                </div>
              </div>

              {/* Row 2: Tour Date + Adults + Children */}
              <div className="grid grid-cols-12 gap-3">
                <div className="col-span-6 sm:col-span-6 min-w-0">
                  <label className="text-xs font-bold text-slate-600 uppercase tracking-wider block mb-1">
                    Tour Date <span className="text-[#0F766E]">*</span>
                  </label>
                  <input
                    type="date"
                    required
                    value={tourDate}
                    onChange={(e) => setTourDate(e.target.value)}
                    className="w-full h-11 min-w-0 appearance-none bg-white border border-slate-300 rounded-lg px-3 text-[15px] font-semibold tabular-nums text-slate-950 outline-none focus:border-slate-950 transition-colors"
                  />
                </div>

                <div className="col-span-3 sm:col-span-3">
                  <label className="text-xs font-bold text-slate-600 uppercase tracking-wider block mb-1">
                    Adults
                  </label>
                  <div className="flex items-center justify-between h-11 bg-white border border-slate-300 rounded-lg px-1 tabular-nums">
                    <button
                      type="button"
                      onClick={() => setAdults((v) => Math.max(1, v - 1))}
                      className="h-8 w-8 rounded-md hover:bg-slate-100 text-slate-900 font-bold text-lg flex items-center justify-center cursor-pointer"
                      aria-label="Decrease adults"
                    >
                      −
                    </button>
                    <span className="text-base font-bold text-slate-950">{adults}</span>
                    <button
                      type="button"
                      onClick={() => setAdults((v) => v + 1)}
                      className="h-8 w-8 rounded-md hover:bg-slate-100 text-slate-900 font-bold text-lg flex items-center justify-center cursor-pointer"
                      aria-label="Increase adults"
                    >
                      +
                    </button>
                  </div>
                </div>

                <div className="col-span-3 sm:col-span-3">
                  <label className="text-xs font-bold text-slate-600 uppercase tracking-wider block mb-1">
                    Kids
                  </label>
                  <div className="flex items-center justify-between h-11 bg-white border border-slate-300 rounded-lg px-1 tabular-nums">
                    <button
                      type="button"
                      onClick={() => setChildren((v) => Math.max(0, v - 1))}
                      className="h-8 w-8 rounded-md hover:bg-slate-100 text-slate-900 font-bold text-lg flex items-center justify-center cursor-pointer"
                      aria-label="Decrease children"
                    >
                      −
                    </button>
                    <span className="text-base font-bold text-slate-950">{children}</span>
                    <button
                      type="button"
                      onClick={() => setChildren((v) => v + 1)}
                      className="h-8 w-8 rounded-md hover:bg-slate-100 text-slate-900 font-bold text-lg flex items-center justify-center cursor-pointer"
                      aria-label="Increase children"
                    >
                      +
                    </button>
                  </div>
                </div>
              </div>

              {/* Optional Details Row */}
              {showOptionalGuestDetails && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-2 border-t border-slate-100">
                  <div>
                    <label className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block mb-1">
                      Time
                    </label>
                    <select
                      value={tourTime}
                      onChange={(e) => setTourTime(e.target.value)}
                      className="w-full h-10 bg-white border border-slate-300 rounded-lg px-2.5 text-sm font-medium text-slate-900 outline-none focus:border-slate-950"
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
                  <div>
                    <label className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block mb-1">
                      Email
                    </label>
                    <input
                      type="email"
                      placeholder="guest@email.com"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      className="w-full h-10 bg-white border border-slate-300 rounded-lg px-2.5 text-sm text-slate-900 placeholder:text-slate-400 outline-none focus:border-slate-950"
                    />
                  </div>
                  <div>
                    <label className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block mb-1">
                      Country
                    </label>
                    <select
                      value={nationality}
                      onChange={(e) => setNationality(e.target.value)}
                      className="w-full h-10 bg-white border border-slate-300 rounded-lg px-2.5 text-sm font-medium text-slate-900 outline-none focus:border-slate-950"
                    >
                      {COUNTRIES.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}

              {/* POS Item Picker */}
              <div className="pt-2 border-t border-slate-100 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-4">
                    {catalogTabs.map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setActiveCatalogTab(tab.id)}
                        className={cn(
                          'text-xs font-bold uppercase tracking-wider pb-1 border-b-2 transition-colors cursor-pointer tabular-nums',
                          activeCatalogTab === tab.id
                            ? 'border-slate-950 text-slate-950'
                            : 'border-transparent text-slate-400 hover:text-slate-800'
                        )}
                      >
                        {tab.label} ({tab.count})
                      </button>
                    ))}
                  </div>
                  <span className="text-xs font-bold text-slate-500 tabular-nums">
                    {bookedItems.length} in order
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                  <div className="sm:col-span-6">
                    <EntitySearchCombobox
                      size="sm"
                      clearable={false}
                      value={selectedItemId}
                      placeholder={`Select ${activeCatalogTab === 'tour' ? 'tour' : activeCatalogTab}...`}
                      emptyLabel="No items match"
                      inputClassName="h-11 text-sm font-semibold rounded-lg border-slate-300"
                      options={currentCatalogList.map((item) => ({
                        id: item.id,
                        label: item.title,
                        meta: formatPrice(item.price),
                        keywords: `${item.title} ${item.category}`,
                        data: item,
                      }))}
                      onSelect={(opt) => {
                        if (!opt) return;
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
                        {currentlySelectedCatalogItem.packages.map((pkg, idx) => {
                          const isPaxCategory =
                            activeCatalogTab === 'tour' ||
                            activeCatalogTab === 'activity' ||
                            activeCatalogTab === 'meal';
                          const resolved = resolvePackagePricing(
                            pkg,
                            Math.max(1, adults + children),
                            currentlySelectedCatalogItem.price,
                            isPaxCategory ? adults : 1,
                            isPaxCategory ? children : 0
                          );
                          return (
                            <option key={pkg.id || idx} value={pkg.name}>
                              {pkg.name} — {formatPrice(resolved.adultPrice)}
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
              </div>
            </div>

            {/* POS Order Items List (Only this inner cart scrolls if >3 items) */}
            <div className="flex-1 min-h-0 overflow-y-auto px-5 py-3 bg-white">
              {bookedItems.length === 0 ? (
                <div className="h-full min-h-[120px] flex flex-col items-center justify-center text-center border border-dashed border-slate-200 rounded-lg px-4">
                  <p className="text-sm font-bold text-slate-900">Order is empty</p>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Choose a tour or product above and click Add.
                  </p>
                </div>
              ) : (
                <div className="divide-y divide-slate-200 tabular-nums">
                  {bookedItems.map((item) => {
                    const isPaxBased =
                      item.category === 'tour' ||
                      item.category === 'activity' ||
                      item.category === 'meal';
                    const aQty = isPaxBased ? (item.adultQty ?? adults) : item.quantity;
                    const cQty = isPaxBased ? (item.childQty ?? children) : 0;
                    const aPrice = item.adultPrice ?? item.unitPrice;
                    const cPrice = item.childPrice ?? 0;

                    return (
                      <div
                        key={item.id}
                        className="py-3 flex flex-wrap sm:flex-nowrap items-center justify-between gap-2.5"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-bold text-slate-950 truncate">{item.title}</p>
                          <p className="text-xs font-medium text-slate-500 truncate mt-0.5">
                            {item.packageName || item.category}
                            {' · '}
                            {isPaxBased && cQty > 0
                              ? `${aQty}A + ${cQty}C`
                              : `${item.quantity} ${isPaxBased ? 'pax' : 'qty'}`}
                          </p>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          {!(isPaxBased && cQty > 0) && (
                            <div className="inline-flex items-center border border-slate-300 rounded-md h-9 bg-white">
                              <button
                                type="button"
                                onClick={() => handleUpdateItemQuantity(item.id, -1)}
                                className="px-2 h-full text-slate-700 hover:text-slate-950 font-bold cursor-pointer"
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
                              >
                                +
                              </button>
                            </div>
                          )}

                          <input
                            type="number"
                            min={0}
                            step="any"
                            aria-label="Adult or unit price"
                            value={aPrice}
                            onChange={(e) => handleUpdateItemPrice(item.id, Number(e.target.value))}
                            className="w-24 h-9 text-right bg-slate-50 border border-slate-300 rounded-md px-2 text-sm font-bold text-slate-950 outline-none focus:bg-white focus:border-slate-950"
                          />

                          {isPaxBased && cQty > 0 && (
                            <input
                              type="number"
                              min={0}
                              step="any"
                              aria-label="Child price"
                              value={cPrice}
                              onChange={(e) => handleUpdateItemChildPrice(item.id, Number(e.target.value))}
                              className="w-20 h-9 text-right bg-slate-50 border border-slate-300 rounded-md px-2 text-sm font-bold text-slate-950 outline-none focus:bg-white focus:border-slate-950"
                            />
                          )}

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

          {/* RIGHT COLUMN (5/12): POS CHECKOUT RAIL — AGENT, PAYMENT TYPE, STATUS & TOTAL */}
          <div className="lg:col-span-5 flex flex-col justify-between min-h-0 bg-[#F8FAFC] p-5 gap-4">
            <div className="space-y-4 overflow-y-auto min-h-0 pr-0.5">
              {lockedReferral && (
                <div className="px-3.5 py-2.5 rounded-lg bg-slate-950 text-white flex items-center gap-2.5 text-xs">
                  <Icons.Lock className="h-4 w-4 shrink-0 text-amber-400" />
                  <span className="font-semibold truncate">
                    Locked Referral: {lockedReferral.agentName}
                  </span>
                </div>
              )}

              {/* 1. Channel / Agent Selector */}
              <div className="space-y-2.5">
                <label className="text-xs font-bold text-slate-600 uppercase tracking-wider block">
                  Booking Channel {lockedReferral ? '(Locked)' : ''}
                </label>
                <div className="grid grid-cols-3 bg-white border border-slate-200 p-1 rounded-lg">
                  {(
                    [
                      { id: 'walkin', label: 'Walk-In' },
                      { id: 'agent', label: 'Agent' },
                      { id: 'ota', label: 'OTA' },
                    ] as const
                  ).map((mode) => {
                    const isDisabled = Boolean(lockedReferral && mode.id !== 'agent');
                    return (
                      <button
                        key={mode.id}
                        type="button"
                        disabled={isDisabled}
                        onClick={() => !isDisabled && setAttributionMode(mode.id)}
                        className={cn(
                          'h-9 rounded-md text-sm font-bold transition-colors',
                          attributionMode === mode.id
                            ? 'bg-slate-950 text-white'
                            : isDisabled
                            ? 'text-slate-300 cursor-not-allowed'
                            : 'text-slate-600 hover:text-slate-950 cursor-pointer'
                        )}
                      >
                        {mode.label}
                      </button>
                    );
                  })}
                </div>

                {/* Agent Controls right in the checkout column */}
                {attributionMode === 'agent' && (
                  <div className="space-y-2.5 pt-1">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-slate-700">Select Travel Agent</span>
                      {!lockedReferral && (
                        <button
                          type="button"
                          onClick={() => setShowQuickAddAgent(!showQuickAddAgent)}
                          className="text-xs font-bold text-[#0F766E] hover:underline cursor-pointer"
                        >
                          {showQuickAddAgent ? 'Cancel' : '+ New Agent'}
                        </button>
                      )}
                    </div>

                    <EntitySearchCombobox
                      size="sm"
                      clearable={!lockedReferral}
                      disabled={Boolean(lockedReferral)}
                      value={selectedAgentId}
                      placeholder={
                        availableAgents.length === 0 ? 'No saved agents yet' : 'Search agent or agency...'
                      }
                      emptyLabel="No matching agents"
                      inputClassName="h-10 text-sm font-semibold rounded-lg border-slate-300 bg-white"
                      options={availableAgents.map((a) => ({
                        id: a.id,
                        label: a.name,
                        category: a.agencyName || 'Partner',
                        sublabel: [a.phone, a.email].filter(Boolean).join(' · ') || undefined,
                        meta: a.commissionRate ? `${a.commissionRate}%` : undefined,
                        keywords: `${a.name} ${a.agencyName || ''} ${a.phone || ''} ${a.email || ''}`,
                        data: a,
                      }))}
                      onSelect={(opt) => {
                        if (lockedReferral) return;
                        setSelectedAgentId(opt?.id || '');
                      }}
                    />

                    {showQuickAddAgent && !lockedReferral && (
                      <div className="grid grid-cols-2 gap-2 pt-1">
                        <input
                          type="text"
                          placeholder="Agent Name *"
                          value={newAgentName}
                          onChange={(e) => setNewAgentName(e.target.value)}
                          className="h-9 bg-white border border-slate-300 rounded-md px-2.5 text-xs font-semibold text-slate-900 outline-none"
                        />
                        <input
                          type="text"
                          placeholder="Agency"
                          value={newAgentAgency}
                          onChange={(e) => setNewAgentAgency(e.target.value)}
                          className="h-9 bg-white border border-slate-300 rounded-md px-2.5 text-xs text-slate-900 outline-none"
                        />
                        <input
                          type="number"
                          placeholder="Comm %"
                          value={newAgentComm}
                          onChange={(e) => setNewAgentComm(Number(e.target.value) || 0)}
                          className="h-9 bg-white border border-slate-300 rounded-md px-2.5 text-xs font-bold tabular-nums text-slate-900 outline-none"
                        />
                        <button
                          type="button"
                          disabled={isSavingAgent || !newAgentName.trim()}
                          onClick={handleQuickSaveAgent}
                          className="h-9 bg-slate-950 hover:bg-slate-800 text-white rounded-md text-xs font-bold cursor-pointer disabled:opacity-40"
                        >
                          {isSavingAgent ? 'Saving...' : 'Save Agent'}
                        </button>
                      </div>
                    )}

                    <div className="grid grid-cols-2 gap-2">
                      <select
                        value={commissionType}
                        onChange={(e) => {
                          const nextType = e.target.value as CommissionType;
                          setCommissionType(nextType);
                          if (nextType === 'percentage' && activeAgentTier) {
                            setCommissionPercent(
                              activeAgentObj?.tierMode === 'manual'
                                ? activeAgentTier.percentageRate
                                : activeAgentTier.percentageRate || activeAgentObj?.commissionRate || 15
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
                          value={commissionPercent}
                          onChange={(e) =>
                            setCommissionPercent(Math.max(0, Math.min(100, Number(e.target.value) || 0)))
                          }
                          className="h-10 bg-white border border-slate-300 rounded-lg px-3 text-sm font-bold tabular-nums text-slate-950 outline-none"
                        />
                      )}
                      {commissionType === 'fixed_per_product' && (
                        <input
                          type="number"
                          min={0}
                          step={5000}
                          value={fixedPerProductAmount}
                          onChange={(e) =>
                            setFixedPerProductAmount(Math.max(0, Number(e.target.value) || 0))
                          }
                          className="h-10 bg-white border border-slate-300 rounded-lg px-3 text-sm font-bold tabular-nums text-slate-950 outline-none"
                        />
                      )}
                      {commissionType === 'custom' && (
                        <input
                          type="number"
                          min={0}
                          step={5000}
                          value={customCommissionAmount}
                          onChange={(e) =>
                            setCustomCommissionAmount(Math.max(0, Number(e.target.value) || 0))
                          }
                          className="h-10 bg-white border border-slate-300 rounded-lg px-3 text-sm font-bold tabular-nums text-slate-950 outline-none"
                        />
                      )}
                      {commissionType === 'manual' && (
                        <input
                          type="number"
                          min={0}
                          step={5000}
                          value={manualCommissionAmount}
                          onChange={(e) =>
                            setManualCommissionAmount(Math.max(0, Number(e.target.value) || 0))
                          }
                          placeholder="Amount..."
                          className="h-10 bg-white border border-slate-300 rounded-lg px-3 text-sm font-bold tabular-nums text-slate-950 outline-none"
                        />
                      )}
                    </div>
                  </div>
                )}

                {/* OTA Controls right in the checkout column */}
                {attributionMode === 'ota' && (
                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <select
                      value={otaChannelName}
                      onChange={(e) => setOtaChannelName(e.target.value as BookingSourceChannel)}
                      className="h-10 bg-white border border-slate-300 rounded-lg px-2.5 text-sm font-semibold text-slate-900 outline-none"
                    >
                      <option value="OTA - Viator">Viator</option>
                      <option value="OTA - GetYourGuide">GetYourGuide</option>
                      <option value="OTA - Klook">Klook</option>
                      <option value="OTA - Airbnb">Airbnb</option>
                    </select>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      value={commissionPercent}
                      onChange={(e) =>
                        setCommissionPercent(Math.max(0, Math.min(100, Number(e.target.value) || 0)))
                      }
                      aria-label="OTA Commission percent"
                      placeholder="Comm %"
                      className="h-10 bg-white border border-slate-300 rounded-lg px-3 text-sm font-bold tabular-nums text-slate-950 outline-none"
                    />
                  </div>
                )}
              </div>

              {/* 2. POS Payment Type Quick Buttons */}
              <div className="space-y-2">
                <label className="text-xs font-bold text-slate-600 uppercase tracking-wider block">
                  Payment Type
                </label>
                <div className="grid grid-cols-3 gap-1.5">
                  {PAYMENT_METHOD_PRESETS.map((pm) => {
                    const active = paymentMethod === pm.value;
                    return (
                      <button
                        key={pm.value}
                        type="button"
                        onClick={() => setPaymentMethod(pm.value)}
                        className={cn(
                          'h-10 px-2 rounded-lg text-xs font-bold border transition-colors cursor-pointer whitespace-nowrap',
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
              </div>

              {/* 3. Payment Status */}
              <div className="space-y-2">
                <label className="text-xs font-bold text-slate-600 uppercase tracking-wider block">
                  Payment Status
                </label>
                <div className="grid grid-cols-2 bg-white border border-slate-200 p-1 rounded-lg">
                  <button
                    type="button"
                    onClick={() => setPaymentStatus('paid')}
                    className={cn(
                      'h-10 rounded-md text-sm font-bold transition-colors cursor-pointer',
                      paymentStatus === 'paid'
                        ? 'bg-emerald-700 text-white'
                        : 'text-slate-600 hover:text-slate-950'
                    )}
                  >
                    Paid
                  </button>
                  <button
                    type="button"
                    onClick={() => setPaymentStatus('pending')}
                    className={cn(
                      'h-10 rounded-md text-sm font-bold transition-colors cursor-pointer',
                      paymentStatus === 'pending'
                        ? 'bg-amber-600 text-white'
                        : 'text-slate-600 hover:text-slate-950'
                    )}
                  >
                    Unpaid
                  </button>
                </div>
              </div>
            </div>

            {/* Pinned POS Totals & Confirm Action */}
            <div className="pt-4 border-t border-slate-200 space-y-3 shrink-0 tabular-nums">
              {financials.commissionAmount > 0 && (
                <div className="flex items-center justify-between text-xs font-semibold text-slate-600">
                  <span>
                    Commission ({COMMISSION_TYPE_LABELS[commissionType]} · {financials.commissionPercent}%)
                  </span>
                  <span className="text-slate-950">−{formatPrice(financials.commissionAmount)}</span>
                </div>
              )}
              {financials.commissionAmount > 0 && (
                <div className="flex items-center justify-between text-xs font-bold text-emerald-700">
                  <span>Net Revenue</span>
                  <span>{formatPrice(financials.netAmount)}</span>
                </div>
              )}

              <div className="flex items-baseline justify-between gap-2">
                <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
                  Total Due
                </span>
                <span className="text-3xl font-bold text-slate-950 tracking-tight">
                  {formatPrice(financials.grossTotal)}
                </span>
              </div>

              <div className="grid grid-cols-12 gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="col-span-4 h-12 rounded-lg border border-slate-300 bg-white text-slate-800 hover:bg-slate-100 font-bold text-sm cursor-pointer transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting || bookedItems.length === 0}
                  className="col-span-8 h-12 rounded-lg bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-40 text-white font-bold text-base flex items-center justify-center gap-2 cursor-pointer transition-colors"
                >
                  {isSubmitting ? (
                    <>
                      <Icons.Loader2 className="h-4 w-4 animate-spin" />
                      <span>Saving...</span>
                    </>
                  ) : (
                    <>
                      <Icons.Check className="h-5 w-5" />
                      <span>Create Booking</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </form>
      </div>

      <RfidHardwareWriterModal
        booking={createdBookingForRfid}
        isOpen={isHardwareWriterOpen}
        onClose={() => setIsHardwareWriterOpen(false)}
      />
    </div>
  );
}
