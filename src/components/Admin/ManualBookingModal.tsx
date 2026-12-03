import React, { useState, useEffect, useMemo } from 'react';
import { db, auth } from '../../lib/firebase';
import { collection, addDoc, getDocs, serverTimestamp } from 'firebase/firestore';
import { Tour, Booking, BookedLineItem, AgentProfile, ProductPackage, CommissionType } from '../../types';
import * as Icons from 'lucide-react';
import { cn, formatPrice, getCurrencySymbol, resolvePackagePricing } from '../../lib/utils';
import {
  issueRfidAndSyncBookingToLedger,
  BookingSourceChannel,
  normalizeBookingSourceLabel,
  resolveCustomerIdFromBooking,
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
  packages?: ProductPackage[];
  timeSlots?: string[];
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
              packages: Array.isArray(data.packages) ? data.packages : undefined,
              timeSlots: Array.isArray(data.timeSlots || data.diningTimes)
                ? data.timeSlots || data.diningTimes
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

      // Sync customer to CRM and normalize financial metadata without writing any physical wristband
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

  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center p-3 md:p-5 overflow-y-auto">
      <div
        className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs transition-opacity"
        onClick={onClose}
      />

      <div className="relative bg-white rounded-xl shadow-xl border border-slate-200 w-full max-w-3xl max-h-[92vh] flex flex-col overflow-hidden">
        {/* Clean Minimalist Header */}
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between bg-white">
          <div>
            <h3 className="text-base font-semibold text-slate-900">New Booking</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Enter guest details, add products, and confirm. Syncs automatically with Inventory, RFID & Accounting.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
          >
            <Icons.X className="h-4 w-4" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-6 space-y-6 text-xs">
          {errorMessage && (
            <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 flex items-center gap-2">
              <Icons.AlertCircle className="h-4 w-4 shrink-0 text-rose-600" />
              <span>{errorMessage}</span>
            </div>
          )}

          {/* STEP 1: GUEST & SCHEDULE */}
          <div className="space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <h4 className="text-xs font-semibold text-slate-900 uppercase tracking-wider">
                1. Guest & Schedule
              </h4>
              {(crmContacts.length > 0 || existingBookings.length > 0) && (
                <div className="w-full sm:w-72">
                  <EntitySearchCombobox
                    size="xs"
                    value={selectedExistingCustomerId}
                    placeholder="Search existing customer (name, phone, CUS-ID)..."
                    emptyLabel="No existing customers match"
                    options={(() => {
                      const map = new Map<string, any>();
                      crmContacts.forEach((c) => {
                        const name = String(c.fullName || c.guestName || c.name || '').trim();
                        if (!name) return;
                        const cid = String(c.customerId || c.id);
                        map.set((c.email || c.phone || cid).toLowerCase(), {
                          id: cid,
                          label: name,
                          category: c.lockedAgentName || c.agentName ? `Agent: ${c.lockedAgentName || c.agentName}` : 'CRM Guest',
                          sublabel: [c.phone || c.guestPhone || c.whatsapp, c.email || c.guestEmail].filter(Boolean).join(' · ') || cid,
                          meta: c.country || c.nationality || undefined,
                          keywords: `${cid} ${name} ${c.phone || ''} ${c.email || ''} ${c.lockedAgentName || c.agentName || ''}`,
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
                            sublabel: [b.customerData?.phone, b.customerData?.email].filter(Boolean).join(' · ') || cid,
                            meta: b.customerData?.country || b.customerData?.nationality || undefined,
                            keywords: `${cid} ${name} ${b.customerData?.phone || ''} ${b.customerData?.email || ''} ${b.agentName || ''}`,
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
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="text-[11px] font-medium text-slate-600 block mb-1">
                  Guest Full Name *
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Didi Suprapta"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  className="w-full bg-white border border-slate-200 rounded-lg px-3 py-2 text-slate-900 outline-none focus:border-slate-400"
                />
              </div>

              <div>
                <label className="text-[11px] font-medium text-slate-600 block mb-1">
                  WhatsApp / Phone
                </label>
                <input
                  type="tel"
                  placeholder="+62 812..."
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  className="w-full bg-white border border-slate-200 rounded-lg px-3 py-2 font-mono text-slate-900 outline-none focus:border-slate-400"
                />
              </div>

              <div>
                <label className="text-[11px] font-medium text-slate-600 block mb-1">
                  Email (Optional)
                </label>
                <input
                  type="email"
                  placeholder="guest@email.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full bg-white border border-slate-200 rounded-lg px-3 py-2 text-slate-900 outline-none focus:border-slate-400"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
              <div className="col-span-2 sm:col-span-1 min-w-0">
                <label className="text-[11px] font-medium text-slate-600 block mb-1">Date *</label>
                <input
                  type="date"
                  required
                  value={tourDate}
                  onChange={(e) => setTourDate(e.target.value)}
                  className="w-full min-w-0 max-w-full appearance-none block bg-white border border-slate-200 rounded-lg px-2.5 py-2 font-mono text-slate-900 outline-none focus:border-slate-400"
                />
              </div>

              <div className="min-w-0">
                <label className="text-[11px] font-medium text-slate-600 block mb-1">Time</label>
                <select
                  value={tourTime}
                  onChange={(e) => setTourTime(e.target.value)}
                  className="w-full min-w-0 bg-white border border-slate-200 rounded-lg px-2.5 py-2 text-slate-900 outline-none focus:border-slate-400"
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

              <div className="min-w-0">
                <label className="text-[11px] font-medium text-slate-600 block mb-1">Adults</label>
                <input
                  type="number"
                  min={1}
                  value={adults}
                  onChange={(e) => setAdults(Math.max(1, Number(e.target.value) || 1))}
                  className="w-full min-w-0 bg-white border border-slate-200 rounded-lg px-3 py-2 font-mono text-slate-900 outline-none focus:border-slate-400"
                />
              </div>

              <div className="min-w-0">
                <label className="text-[11px] font-medium text-slate-600 block mb-1">Children</label>
                <input
                  type="number"
                  min={0}
                  value={children}
                  onChange={(e) => setChildren(Math.max(0, Number(e.target.value) || 0))}
                  className="w-full min-w-0 bg-white border border-slate-200 rounded-lg px-3 py-2 font-mono text-slate-900 outline-none focus:border-slate-400"
                />
              </div>

              <div className="col-span-2 sm:col-span-1 min-w-0">
                <label className="text-[11px] font-medium text-slate-600 block mb-1">Country</label>
                <select
                  value={nationality}
                  onChange={(e) => setNationality(e.target.value)}
                  className="w-full min-w-0 bg-white border border-slate-200 rounded-lg px-2.5 py-2 text-slate-900 outline-none focus:border-slate-400"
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

          {/* STEP 2: SELECT TOURS & PRODUCTS */}
          <div className="space-y-3 pt-4 border-t border-slate-100">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-semibold text-slate-900 uppercase tracking-wider">
                2. Select Tours & Products
              </h4>
              <span className="text-[11px] text-slate-500">
                {bookedItems.length} {bookedItems.length === 1 ? 'item' : 'items'} added
              </span>
            </div>

            {/* Category Selector Tabs */}
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: 'tour', label: 'Tours', count: liveTours.length },
                  { id: 'activity', label: 'Activities', count: liveActivities.length },
                  { id: 'meal', label: 'Meals', count: liveMeals.length },
                  { id: 'rental', label: 'Rentals', count: liveRentals.length },
                  { id: 'merchandise', label: 'Merchandise', count: liveMerch.length },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveCatalogTab(tab.id)}
                  className={cn(
                    'px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer',
                    activeCatalogTab === tab.id
                      ? 'bg-primary text-white'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200/70'
                  )}
                >
                  {tab.label} ({tab.count})
                </button>
              ))}
            </div>

            {/* Clean Item + Package Picker Bar */}
            <div className="flex flex-col sm:flex-row items-stretch sm:items-end gap-2 bg-slate-50 p-3 rounded-xl border border-slate-200">
              <div className="flex-1 min-w-0">
                <label className="text-[11px] font-medium text-slate-500 block mb-1">
                  Choose {activeCatalogTab === 'tour' ? 'Tour' : 'Product'}
                </label>
                <EntitySearchCombobox
                  size="sm"
                  clearable={false}
                  value={selectedItemId}
                  placeholder={`Search existing ${activeCatalogTab === 'tour' ? 'tour' : activeCatalogTab}...`}
                  emptyLabel="No items match in this category"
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
                currentlySelectedCatalogItem.packages.length > 0 && (
                  <div className="sm:w-64">
                    <label className="text-[11px] font-medium text-slate-500 block mb-1">
                      Package / Option
                    </label>
                    <select
                      value={selectedPkgName}
                      onChange={(e) => setSelectedPkgName(e.target.value)}
                      className="w-full bg-white border border-slate-200 rounded-lg px-3 py-2 text-xs font-medium text-slate-900 outline-none"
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
                        const rateSuffix = isPaxCategory
                          ? ` — Adult ${formatPrice(resolved.adultPrice)}${
                              children > 0 || resolved.childPrice !== resolved.adultPrice
                                ? ` · Child ${formatPrice(resolved.childPrice)}`
                                : ''
                            }`
                          : ` — ${formatPrice(resolved.adultPrice)}`;
                        return (
                          <option key={pkg.id || idx} value={pkg.name}>
                            {pkg.name}
                            {rateSuffix}
                          </option>
                        );
                      })}
                    </select>
                  </div>
                )}

              <button
                type="button"
                disabled={!currentlySelectedCatalogItem}
                onClick={() => handleAddItem()}
                className="px-4 py-2 rounded-lg bg-primary hover:bg-primary-hover disabled:opacity-40 text-white font-semibold text-xs flex items-center justify-center gap-1.5 cursor-pointer shrink-0 transition-colors"
              >
                <Icons.Plus className="h-3.5 w-3.5" />
                <span>Add to Booking</span>
              </button>
            </div>

            {/* Selected Items Table */}
            {bookedItems.length > 0 ? (
              <div className="border border-slate-200 rounded-xl overflow-hidden">
                {(() => {
                  const hasChildrenInBooking =
                    children > 0 || bookedItems.some((bi) => (bi.childQty ?? 0) > 0);
                  return (
                    <table className="w-full text-left text-xs tabular-nums">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-medium text-slate-500">
                          <th className="py-2 px-3">Product & Package</th>
                          <th className="py-2 px-2 text-center w-28">Pax / Qty</th>
                          <th className="py-2 px-3 text-right w-32">
                            {hasChildrenInBooking ? `Adult Price (${currencySymbol})` : `Unit Price (${currencySymbol})`}
                          </th>
                          {hasChildrenInBooking && (
                            <th className="py-2 px-3 text-right w-32">
                              Child Price ({currencySymbol})
                            </th>
                          )}
                          <th className="py-2 px-3 text-right w-32">Subtotal</th>
                          <th className="py-2 px-2 w-10"></th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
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
                            <tr key={item.id} className="bg-white">
                              <td className="py-2.5 px-3">
                                <div className="font-medium text-slate-900">{item.title}</div>
                                <div className="text-[11px] text-slate-500 capitalize">
                                  {item.category}
                                  {item.packageName ? ` · ${item.packageName}` : ''}
                                  {isPaxBased && cQty > 0 && (
                                    <span className="normal-case text-slate-600 ml-1">
                                      ({aQty} Adult × {formatPrice(aPrice)} + {cQty} Child ×{' '}
                                      {formatPrice(cPrice)})
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="py-2.5 px-2 text-center">
                                {isPaxBased && cQty > 0 ? (
                                  <div className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-100 border border-slate-200 text-[11px] font-semibold text-slate-800 whitespace-nowrap">
                                    <span>{aQty}A</span>
                                    <span className="text-slate-400">+</span>
                                    <span>{cQty}C</span>
                                  </div>
                                ) : (
                                  <div className="inline-flex items-center border border-slate-200 rounded-lg bg-slate-50">
                                    <button
                                      type="button"
                                      onClick={() => handleUpdateItemQuantity(item.id, -1)}
                                      className="px-2 py-1 text-slate-600 hover:text-slate-900 cursor-pointer"
                                    >
                                      -
                                    </button>
                                    <span className="px-2 font-mono font-semibold text-slate-900">
                                      {item.quantity}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => handleUpdateItemQuantity(item.id, 1)}
                                      className="px-2 py-1 text-slate-600 hover:text-slate-900 cursor-pointer"
                                    >
                                      +
                                    </button>
                                  </div>
                                )}
                              </td>
                              <td className="py-2.5 px-3 text-right">
                                <input
                                  type="number"
                                  min={0}
                                  step="any"
                                  value={aPrice}
                                  onChange={(e) =>
                                    handleUpdateItemPrice(item.id, Number(e.target.value))
                                  }
                                  className="w-24 text-right bg-slate-50 border border-slate-200 rounded-md px-2 py-1 font-mono text-slate-900 outline-none focus:bg-white focus:border-slate-400"
                                />
                              </td>
                              {hasChildrenInBooking && (
                                <td className="py-2.5 px-3 text-right">
                                  {isPaxBased && cQty > 0 ? (
                                    <input
                                      type="number"
                                      min={0}
                                      step="any"
                                      value={cPrice}
                                      onChange={(e) =>
                                        handleUpdateItemChildPrice(item.id, Number(e.target.value))
                                      }
                                      className="w-24 text-right bg-slate-50 border border-slate-200 rounded-md px-2 py-1 font-mono text-slate-900 outline-none focus:bg-white focus:border-slate-400"
                                    />
                                  ) : (
                                    <span className="text-slate-400">—</span>
                                  )}
                                </td>
                              )}
                              <td className="py-2.5 px-3 text-right font-mono font-semibold text-slate-900 whitespace-nowrap">
                                {formatPrice(item.subtotal)}
                              </td>
                              <td className="py-2.5 px-2 text-center">
                                <button
                                  type="button"
                                  onClick={() => handleRemoveItem(item.id)}
                                  className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer"
                                  title="Remove item"
                                >
                                  <Icons.Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  );
                })()}
              </div>
            ) : (
              <div className="border border-dashed border-slate-200 rounded-xl p-6 text-center text-slate-400 text-xs">
                No products added yet. Choose a Tour, Activity, Meal, or Rental above and click{' '}
                <strong className="text-slate-600">+ Add to Booking</strong>.
              </div>
            )}
          </div>

          {/* STEP 3: BOOKING SOURCE, AGENT & PAYMENT */}
          <div className="space-y-3 pt-4 border-t border-slate-100">
            <h4 className="text-xs font-semibold text-slate-900 uppercase tracking-wider">
              3. Channel, Commission & Payment
            </h4>

            {lockedReferral && (
              <div className="p-3 rounded-xl bg-slate-900 text-white flex items-start gap-2.5 text-xs">
                <Icons.Lock className="h-4 w-4 shrink-0 mt-0.5 text-slate-200" />
                <div className="space-y-0.5">
                  <p className="font-semibold">
                    Agent Referral Locked: {lockedReferral.agentName}
                    {lockedReferral.agentAgencyName ? ` (${lockedReferral.agentAgencyName})` : ''}
                  </p>
                  <p className="text-[11px] text-slate-300">
                    This guest was previously referred by an agent. Referral cannot be changed or removed, and commission will be calculated on this extra booking.
                  </p>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {/* Source Pill */}
              <div>
                <label className="text-[11px] font-medium text-slate-600 block mb-1">
                  Booking Source {lockedReferral ? '(Locked)' : ''}
                </label>
                <div className="grid grid-cols-3 bg-slate-100 p-0.5 rounded-lg border border-slate-200">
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
                        title={
                          isDisabled
                            ? `Locked to referring agent ${lockedReferral?.agentName}`
                            : mode.label
                        }
                        className={cn(
                          'py-1.5 rounded-md text-xs font-medium transition-colors',
                          attributionMode === mode.id
                            ? 'bg-white text-slate-950 shadow-2xs font-semibold'
                            : isDisabled
                            ? 'text-slate-300 cursor-not-allowed'
                            : 'text-slate-600 hover:text-slate-900 cursor-pointer'
                        )}
                      >
                        {mode.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Payment Method */}
              <div>
                <label className="text-[11px] font-medium text-slate-600 block mb-1">
                  Payment Method
                </label>
                <select
                  value={paymentMethod}
                  onChange={(e) => setPaymentMethod(e.target.value)}
                  className="w-full bg-white border border-slate-200 rounded-lg px-3 py-2 text-slate-900 outline-none"
                >
                  <option value="Cash">Cash</option>
                  <option value="Bank Transfer (BCA)">Bank Transfer (BCA)</option>
                  <option value="Credit / Debit Card">Credit / Debit Card</option>
                  <option value="QRIS / E-Wallet">QRIS / E-Wallet</option>
                  <option value="Agent Credit / Collect">Agent Credit / Collect</option>
                </select>
              </div>

              {/* Payment Status */}
              <div>
                <label className="text-[11px] font-medium text-slate-600 block mb-1">
                  Payment Status
                </label>
                <select
                  value={paymentStatus}
                  onChange={(e) => setPaymentStatus(e.target.value as 'paid' | 'pending')}
                  className="w-full bg-white border border-slate-200 rounded-lg px-3 py-2 text-slate-900 outline-none"
                >
                  <option value="paid">Paid / Settled</option>
                  <option value="pending">Unpaid / Pending</option>
                </select>
              </div>
            </div>

            {/* Conditional Agent or OTA Row */}
            {attributionMode === 'agent' && (
              <div className="bg-slate-50 p-3.5 rounded-xl border border-slate-200 space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-[11px] font-medium text-slate-600 flex items-center gap-1">
                        <span>Referring Travel Agent</span>
                        {lockedReferral && <Icons.Lock className="h-3 w-3 text-slate-700" />}
                      </label>
                      {!lockedReferral && (
                        <button
                          type="button"
                          onClick={() => setShowQuickAddAgent(!showQuickAddAgent)}
                          className="text-[11px] font-semibold text-slate-900 hover:underline cursor-pointer"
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
                      placeholder={availableAgents.length === 0 ? 'No saved agents yet' : 'Search existing agent or agency...'}
                      emptyLabel="No matching agents found"
                      options={availableAgents.map((a) => ({
                        id: a.id,
                        label: a.name,
                        category: a.agencyName || 'Partner Agent',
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
                  </div>

                  {/* Commission Type Selector */}
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-[11px] font-medium text-slate-600">
                        Commission Type
                      </label>
                      {activeAgentTier && (
                        <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-white border border-slate-200 text-slate-700">
                          {activeAgentTier.name} Tier · {activeAgentTier.percentageRate}%
                        </span>
                      )}
                    </div>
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
                      className="w-full bg-white border border-slate-200 rounded-lg px-3 py-2 text-slate-900 font-medium outline-none"
                    >
                      <option value="percentage">Percentage (%) — Tier / Rate</option>
                      <option value="fixed_per_product">Fixed per Product ({currencySymbol})</option>
                      <option value="custom">Custom Commission ({currencySymbol})</option>
                      <option value="manual">Manual Entry During Booking ({currencySymbol})</option>
                    </select>
                  </div>
                </div>

                {/* Dynamic Commission Value Input */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  {commissionType === 'percentage' && (
                    <div>
                      <label className="text-[11px] font-medium text-slate-600 block mb-1">
                        Commission Percentage (%)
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
                        className="w-full bg-white border border-slate-200 rounded-lg px-3 py-2 font-mono text-slate-900 outline-none"
                      />
                    </div>
                  )}

                  {commissionType === 'fixed_per_product' && (
                    <div>
                      <label className="text-[11px] font-medium text-slate-600 block mb-1">
                        Fixed Commission per Product Unit ({productUnitsCount} unit{productUnitsCount === 1 ? '' : 's'})
                      </label>
                      <input
                        type="number"
                        min={0}
                        step={5000}
                        value={fixedPerProductAmount}
                        onChange={(e) =>
                          setFixedPerProductAmount(Math.max(0, Number(e.target.value) || 0))
                        }
                        className="w-full bg-white border border-slate-200 rounded-lg px-3 py-2 font-mono text-slate-900 outline-none"
                      />
                    </div>
                  )}

                  {commissionType === 'custom' && (
                    <div>
                      <label className="text-[11px] font-medium text-slate-600 block mb-1">
                        Custom Commission Amount ({currencySymbol})
                      </label>
                      <input
                        type="number"
                        min={0}
                        step={5000}
                        value={customCommissionAmount}
                        onChange={(e) =>
                          setCustomCommissionAmount(Math.max(0, Number(e.target.value) || 0))
                        }
                        className="w-full bg-white border border-slate-200 rounded-lg px-3 py-2 font-mono text-slate-900 outline-none"
                      />
                    </div>
                  )}

                  {commissionType === 'manual' && (
                    <div>
                      <label className="text-[11px] font-medium text-slate-600 block mb-1">
                        Manual Commission Amount ({currencySymbol})
                      </label>
                      <input
                        type="number"
                        min={0}
                        step={5000}
                        value={manualCommissionAmount}
                        onChange={(e) =>
                          setManualCommissionAmount(Math.max(0, Number(e.target.value) || 0))
                        }
                        placeholder="Enter commission amount..."
                        className="w-full bg-white border border-slate-200 rounded-lg px-3 py-2 font-mono text-slate-900 outline-none"
                      />
                    </div>
                  )}

                  <div className="bg-white border border-slate-200 rounded-lg px-3 py-2 flex flex-col justify-center tabular-nums">
                    <span className="text-[10px] text-slate-500">
                      Calculated Commission ({COMMISSION_TYPE_LABELS[commissionType]})
                    </span>
                    <span className="text-xs font-semibold text-slate-900 mt-0.5">
                      {formatPrice(financials.commissionAmount)}{' '}
                      <span className="text-slate-500 font-normal">
                        ({financials.commissionPercent}% of gross)
                      </span>
                    </span>
                  </div>
                </div>

                {showQuickAddAgent && !lockedReferral && (
                  <div className="pt-2 border-t border-slate-200 grid grid-cols-1 sm:grid-cols-4 gap-2 items-end">
                    <input
                      type="text"
                      placeholder="Agent Name *"
                      value={newAgentName}
                      onChange={(e) => setNewAgentName(e.target.value)}
                      className="bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-slate-900 outline-none"
                    />
                    <input
                      type="text"
                      placeholder="Agency Name"
                      value={newAgentAgency}
                      onChange={(e) => setNewAgentAgency(e.target.value)}
                      className="bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-slate-900 outline-none"
                    />
                    <input
                      type="number"
                      placeholder="Comm %"
                      value={newAgentComm}
                      onChange={(e) => setNewAgentComm(Number(e.target.value) || 0)}
                      className="bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 font-mono text-slate-900 outline-none"
                    />
                    <button
                      type="button"
                      disabled={isSavingAgent || !newAgentName.trim()}
                      onClick={handleQuickSaveAgent}
                      className="bg-slate-900 hover:bg-slate-800 text-white rounded-lg px-3 py-1.5 font-semibold cursor-pointer disabled:opacity-40 transition-colors"
                    >
                      {isSavingAgent ? 'Saving...' : 'Save Agent'}
                    </button>
                  </div>
                )}
              </div>
            )}

            {attributionMode === 'ota' && (
              <div className="bg-slate-50 p-3 rounded-xl border border-slate-200 grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-[11px] font-medium text-slate-600 block mb-1">
                    OTA Channel
                  </label>
                  <select
                    value={otaChannelName}
                    onChange={(e) => setOtaChannelName(e.target.value as BookingSourceChannel)}
                    className="w-full bg-white border border-slate-200 rounded-lg px-3 py-2 text-slate-900 outline-none"
                  >
                    <option value="OTA - Viator">Viator</option>
                    <option value="OTA - GetYourGuide">GetYourGuide</option>
                    <option value="OTA - Klook">Klook</option>
                    <option value="OTA - Airbnb">Airbnb Experiences</option>
                  </select>
                </div>
                <div>
                  <label className="text-[11px] font-medium text-slate-600 block mb-1">
                    OTA Commission (%)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={commissionPercent}
                    onChange={(e) => setCommissionPercent(Math.max(0, Math.min(100, Number(e.target.value) || 0)))}
                    className="w-full bg-white border border-slate-200 rounded-lg px-3 py-2 font-mono text-slate-900 outline-none"
                  />
                </div>
              </div>
            )}
          </div>

          {/* Sticky Clean Summary & Submit Bar */}
          <div className="pt-4 border-t border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-4 text-xs tabular-nums">
              <div>
                <span className="text-slate-500 block text-[11px]">Gross Total</span>
                <span className="font-mono font-semibold text-slate-900 text-sm">
                  {formatPrice(financials.grossTotal)}
                </span>
              </div>

              {financials.commissionAmount > 0 && (
                <>
                  <span className="text-slate-300">−</span>
                  <div>
                    <span className="text-slate-500 block text-[11px]">
                      Commission ({financials.commissionPercent}%)
                    </span>
                    <span className="font-mono font-medium text-amber-700 text-sm">
                      -{formatPrice(financials.commissionAmount)}
                    </span>
                  </div>
                  <span className="text-slate-300">=</span>
                  <div>
                    <span className="text-slate-500 block text-[11px]">Net Settlement</span>
                    <span className="font-mono font-semibold text-emerald-700 text-sm">
                      {formatPrice(financials.netAmount)}
                    </span>
                  </div>
                </>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 font-medium text-xs cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isSubmitting || bookedItems.length === 0}
                className="px-5 py-2 rounded-lg bg-primary hover:bg-primary-hover disabled:opacity-40 text-white font-semibold text-xs flex items-center gap-2 cursor-pointer transition-colors"
              >
                {isSubmitting ? (
                  <>
                    <Icons.Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>Saving...</span>
                  </>
                ) : (
                  <>
                    <Icons.Check className="h-3.5 w-3.5" />
                    <span>Create Booking</span>
                  </>
                )}
              </button>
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
