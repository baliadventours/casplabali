import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  collection,
  addDoc,
  onSnapshot,
  serverTimestamp,
  doc,
  runTransaction,
} from 'firebase/firestore';
import { auth, db } from '../lib/firebase';
import {
  usePlugins,
  recognizeBookingRevenueOnRedeem,
  RfidEntitlementItem,
} from './PluginContext';
import { Tour, Booking, AgentProfile, CommissionType } from '../types';
import {
  ShoppingBag,
  Search,
  Plus,
  Minus,
  Trash2,
  CreditCard,
  Banknote,
  QrCode,
  Radio,
  Wifi,
  WifiOff,
  Maximize2,
  CheckCircle2,
  RefreshCw,
  Receipt,
  X,
  User,
  Lock,
  Coins,
  ScanLine,
  AlertTriangle,
} from 'lucide-react';
import { cn } from '../lib/utils';
import {
  AccountingCurrency,
  formatAccountingPrice,
  getDefaultAccountingCurrency,
  toIDR,
} from '../components/Admin/Accounting/accountingTypes';
import { logSystemEvent } from '../lib/systemLogger';
import {
  COMMISSION_TYPE_LABELS,
  calculateCommissionBreakdown,
  computeAgentPerformance,
  resolveAgentTier,
  resolveLockedGuestReferral,
  useCommissionTiers,
} from '../lib/commissionEngine';
import EntitySearchCombobox, { EntitySearchOption } from '../components/Admin/EntitySearchCombobox';
import BandRefillModal from '../components/Admin/BandRefillModal';
import {
  BandActionHistoryEntry,
  BandPurchaseRecord,
  getBandCoinBalance,
  getNfcDateKey,
  getNfcMonthKey,
  idrToNfcCoins,
  NFC_COIN_VALUE_IDR,
  playNfcBeep,
  resolveBandFromInventory,
  StoredWristbandDoc,
  useRegisteredBandInventory,
} from '../components/Admin/nfcHubHelpers';
import {
  detectDeviceNfcCapabilities,
  normalizeTagUid,
  parseNdefReadingEvent,
  parsePhysicalBandId,
  physicalIdsMatch,
} from '../lib/nfcEngine';

interface POSProduct {
  id: string;
  sourceId: string;
  sourceCollection: 'tours' | 'activities' | 'meals' | 'rentals' | 'merchandise';
  name: string;
  category: 'Walk-In Tickets' | 'Activities' | 'Food & Beverage' | 'Rentals' | 'Merch & Gear';
  priceIDR: number;
  subtitle?: string;
}

interface CartItem {
  product: POSProduct;
  qty: number;
}

interface OfflineTransaction {
  id: string;
  guestName: string;
  items: CartItem[];
  subtotalIDR: number;
  taxIDR: number;
  totalIDR: number;
  paymentMethod: 'Cash' | 'Card / EDC' | 'QRIS' | 'RFID Band';
  rfidUid?: string;
  timestamp: string;
  synced: boolean;
}

interface POSPluginProps {
  tours?: Tour[];
  standalone?: boolean;
}

export default function POSPlugin({ tours: propTours = [], standalone = false }: POSPluginProps) {
  const { isPluginEnabled } = usePlugins();
  const [currency, setCurrency] = useState<AccountingCurrency>(() => getDefaultAccountingCurrency());
  const [activeCategory, setActiveCategory] = useState<string>('All');
  const [searchQuery, setSearchQuery] = useState('');
  const [cart, setCart] = useState<CartItem[]>([]);
  const [guestName, setGuestName] = useState('');
  const [selectedExistingBookingId, setSelectedExistingBookingId] = useState<string>('');
  const [paymentMethod, setPaymentMethod] = useState<'Cash' | 'Card / EDC' | 'QRIS' | 'RFID Band'>('Cash');
  const [selectedRfidBandId, setSelectedRfidBandId] = useState<string>('');
  const [isOfflineMode, setIsOfflineMode] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isScanningBand, setIsScanningBand] = useState(false);
  const [refillModalOpen, setRefillModalOpen] = useState(false);

  const capabilities = useMemo(() => detectDeviceNfcCapabilities(), []);
  const { bands: bandInventory } = useRegisteredBandInventory();
  const bandInventoryRef = useRef(bandInventory);
  bandInventoryRef.current = bandInventory;
  const nfcAbortRef = useRef<AbortController | null>(null);
  const wedgeBufferRef = useRef('');
  const wedgeLastKeyRef = useRef(0);

  // Commission state for on-location extra bookings by agent-referred guests
  const [posCommissionType, setPosCommissionType] = useState<CommissionType>('percentage');
  const [posCommissionPercent, setPosCommissionPercent] = useState<number>(15);
  const [posFixedPerProductIDR, setPosFixedPerProductIDR] = useState<number>(100000);
  const [posCustomCommissionIDR, setPosCustomCommissionIDR] = useState<number>(0);
  const [posManualCommissionIDR, setPosManualCommissionIDR] = useState<number>(0);

  // Live catalog collections
  const [liveTours, setLiveTours] = useState<Tour[]>([]);
  const [liveActivities, setLiveActivities] = useState<any[]>([]);
  const [liveMeals, setLiveMeals] = useState<any[]>([]);
  const [liveRentals, setLiveRentals] = useState<any[]>([]);
  const [liveMerch, setLiveMerch] = useState<any[]>([]);
  const [wristbands, setWristbands] = useState<StoredWristbandDoc[]>([]);
  const [liveBookings, setLiveBookings] = useState<Booking[]>([]);
  const [liveAgents, setLiveAgents] = useState<AgentProfile[]>([]);
  const [crmContacts, setCrmContacts] = useState<any[]>([]);
  const [recentOrders, setRecentOrders] = useState<any[]>([]);
  const { tiers: commissionTiers } = useCommissionTiers();

  // Offline Queue & Receipt State
  const [offlineQueue, setOfflineQueue] = useState<OfflineTransaction[]>(() => {
    try {
      const saved = localStorage.getItem('caspla_pos_offline_queue');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });
  const [lastReceipt, setLastReceipt] = useState<{
    orderCode: string;
    guestName: string;
    items: CartItem[];
    subtotalIDR: number;
    taxIDR: number;
    totalIDR: number;
    paymentMethod: string;
    timestamp: string;
    queuedOffline?: boolean;
    coinsDeducted?: number;
    bandBalanceAfter?: number;
    bandCode?: string;
    attachedToursCount?: number;
  } | null>(null);
  const [toast, setToast] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    const onCurrChange = () => setCurrency(getDefaultAccountingCurrency());
    window.addEventListener('site-currency-changed', onCurrChange);
    return () => window.removeEventListener('site-currency-changed', onCurrChange);
  }, []);

  useEffect(() => {
    const unsubs = [
      onSnapshot(
        collection(db, 'tours'),
        (snap) => setLiveTours(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as Tour))),
        () => {}
      ),
      onSnapshot(
        collection(db, 'activities'),
        (snap) => setLiveActivities(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }))),
        () => {}
      ),
      onSnapshot(
        collection(db, 'meals'),
        (snap) => setLiveMeals(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }))),
        () => {}
      ),
      onSnapshot(
        collection(db, 'rentals'),
        (snap) => setLiveRentals(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }))),
        () => {}
      ),
      onSnapshot(
        collection(db, 'merchandise'),
        (snap) => setLiveMerch(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }))),
        () => {}
      ),
      onSnapshot(
        collection(db, 'rfid_wristbands'),
        (snap) => setWristbands(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }))),
        () => {}
      ),
      onSnapshot(
        collection(db, 'bookings'),
        (snap) => setLiveBookings(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as Booking))),
        () => {}
      ),
      onSnapshot(
        collection(db, 'agents'),
        (snap) => setLiveAgents(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as AgentProfile))),
        () => {}
      ),
      onSnapshot(
        collection(db, 'crm_contacts'),
        (snap) => setCrmContacts(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }))),
        () => {}
      ),
      onSnapshot(
        collection(db, 'pos_orders'),
        (snap) => {
          const list = snap.docs
            .map((d) => ({ id: d.id, ...(d.data() as any) }))
            .sort((a, b) => (b.timestamp || '').localeCompare(a.timestamp || ''))
            .slice(0, 8);
          setRecentOrders(list);
        },
        () => {}
      ),
    ];
    return () => unsubs.forEach((u) => u());
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem('caspla_pos_offline_queue', JSON.stringify(offlineQueue));
    } catch {
      // ignore storage quota errors
    }
  }, [offlineQueue]);

  // Build unified deduplicated POS catalog with proper IDR pricing
  const catalog = useMemo<POSProduct[]>(() => {
    const toursSource = propTours.length > 0 ? propTours : liveTours;
    const items: POSProduct[] = [];

    toursSource.forEach((t) => {
      if (t.status && t.status !== 'published' && (t.status as string) !== 'active') return;
      const rawPrice = Number(t.discountPrice || t.regularPrice || 0);
      const priceIDR = toIDR(rawPrice);
      if (priceIDR <= 0) return;
      items.push({
        id: `tours_${t.id}`,
        sourceId: t.id,
        sourceCollection: 'tours',
        name: t.title || 'Tour Package',
        category: 'Walk-In Tickets',
        priceIDR,
        subtitle: t.duration || 'Tour Package',
      });
    });

    liveActivities.forEach((a) => {
      if (a.status && a.status !== 'active' && a.status !== 'published') return;
      const rawPrice = Number(a.discountPrice || a.regularPrice || a.price || 0);
      const priceIDR = toIDR(rawPrice);
      if (priceIDR <= 0) return;
      items.push({
        id: `activities_${a.id}`,
        sourceId: a.id,
        sourceCollection: 'activities',
        name: a.title || a.name || 'Activity',
        category: 'Activities',
        priceIDR,
        subtitle: a.duration || 'Water Sport & Activity',
      });
    });

    liveMeals.forEach((m) => {
      if (m.status && m.status !== 'active' && m.status !== 'published') return;
      const rawPrice = Number(m.discountPrice || m.regularPrice || m.price || 0);
      const priceIDR = toIDR(rawPrice);
      if (priceIDR <= 0) return;
      items.push({
        id: `meals_${m.id}`,
        sourceId: m.id,
        sourceCollection: 'meals',
        name: m.title || m.name || 'Beach Club Menu',
        category: 'Food & Beverage',
        priceIDR,
        subtitle: m.mealType || 'Beach Club F&B',
      });
    });

    liveRentals.forEach((r) => {
      if (r.status && r.status !== 'active' && r.status !== 'published') return;
      const rawPrice = Number(r.dailyRate || r.discountPrice || r.regularPrice || r.price || 0);
      const priceIDR = toIDR(rawPrice);
      if (priceIDR <= 0) return;
      items.push({
        id: `rentals_${r.id}`,
        sourceId: r.id,
        sourceCollection: 'rentals',
        name: r.title || r.name || 'Rental Equipment',
        category: 'Rentals',
        priceIDR,
        subtitle: r.unit || 'Rental Gear',
      });
    });

    liveMerch.forEach((m) => {
      if (m.status && m.status !== 'active' && m.status !== 'published') return;
      const rawPrice = Number(m.discountPrice || m.regularPrice || m.price || 0);
      const priceIDR = toIDR(rawPrice);
      if (priceIDR <= 0) return;
      items.push({
        id: `merch_${m.id}`,
        sourceId: m.id,
        sourceCollection: 'merchandise',
        name: m.title || m.name || 'Merchandise',
        category: 'Merch & Gear',
        priceIDR,
        subtitle: 'Merchandise',
      });
    });

    // Deduplicate by category + lowercase name
    const seen = new Set<string>();
    return items.filter((item) => {
      const k = `${item.category}::${item.name.trim().toLowerCase()}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }, [propTours, liveTours, liveActivities, liveMeals, liveRentals, liveMerch]);

  const categories = useMemo(() => {
    const base = ['All', 'Walk-In Tickets', 'Activities', 'Food & Beverage', 'Rentals', 'Merch & Gear'];
    return base.map((cat) => ({
      name: cat,
      count: cat === 'All' ? catalog.length : catalog.filter((i) => i.category === cat).length,
    }));
  }, [catalog]);

  const filteredCatalog = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return catalog.filter((item) => {
      const matchCat = activeCategory === 'All' || item.category === activeCategory;
      const matchSearch =
        !q ||
        item.name.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q) ||
        (item.subtitle || '').toLowerCase().includes(q);
      return matchCat && matchSearch;
    });
  }, [catalog, activeCategory, searchQuery]);

  // Cart totals (VAT 11% included so POS total equals Accounting Booking Gross with zero mismatch)
  const totalIDR = useMemo(
    () => cart.reduce((sum, item) => sum + item.product.priceIDR * item.qty, 0),
    [cart]
  );
  const subtotalExclTaxIDR = Math.round(totalIDR / 1.11);
  const taxIncludedIDR = totalIDR - subtotalExclTaxIDR;
  const totalUnits = cart.reduce((sum, c) => sum + c.qty, 0);

  const activeWristbands = useMemo(
    () => wristbands.filter((w) => w.status !== 'returned' && w.status !== 'lost' && (w.status as string) !== 'damaged'),
    [wristbands]
  );

  const activeWristbandsRef = useRef(activeWristbands);
  activeWristbandsRef.current = activeWristbands;

  const selectedBand = useMemo(
    () => (selectedRfidBandId ? activeWristbands.find((w) => w.id === selectedRfidBandId) || null : null),
    [activeWristbands, selectedRfidBandId]
  );
  const requiredCoins = idrToNfcCoins(totalIDR);
  const selectedBandCoins = getBandCoinBalance(selectedBand);
  const selectedBandIDR = selectedBandCoins * NFC_COIN_VALUE_IDR;
  const bandShortfallCoins =
    paymentMethod === 'RFID Band' && selectedBand && requiredCoins > selectedBandCoins
      ? requiredCoins - selectedBandCoins
      : 0;

  const selectWristbandAndLinkGuest = (wb: StoredWristbandDoc | null) => {
    if (!wb) {
      setSelectedRfidBandId('');
      return;
    }
    setSelectedRfidBandId(wb.id);
    if (wb.guestName) setGuestName(wb.guestName);
    if (wb.bookingId) setSelectedExistingBookingId(wb.bookingId);
  };

  // Match any scanned physical NFC UID, band number, or #REF-A1 to an active guest wristband
  const matchScannedBandInPos = (rawInput: string): StoredWristbandDoc | null => {
    const clean = rawInput.trim();
    if (!clean) return null;
    const list = activeWristbandsRef.current;
    const stockHit = resolveBandFromInventory(clean, bandInventoryRef.current);
    const candidates = [clean, stockHit?.bandId, stockHit?.chipUid].filter(Boolean) as string[];
    const normKeys = candidates.map((c) => normalizeTagUid(c));

    for (const band of list) {
      const fields = [
        band.id,
        band.bandBookingId,
        band.bandCode,
        band.uid,
        band.chipUid,
        band.chipColonHex,
        band.casplaSerial,
      ].filter(Boolean) as string[];

      const physHit = candidates.some((cand) => {
        const parsedCand = parsePhysicalBandId(cand);
        if (parsedCand.bandNumber && band.bandNumber && parsedCand.bandNumber !== band.bandNumber) {
          return false;
        }
        return fields.some((f) => physicalIdsMatch(cand, f));
      });
      if (physHit) return band;

      const fieldNorms = fields.map((f) => normalizeTagUid(f));
      if (
        normKeys.some((k) =>
          fieldNorms.some(
            (fn) => (k.clean && fn.clean === k.clean) || (k.compact.length >= 4 && fn.compact === k.compact)
          )
        )
      ) {
        return band;
      }
    }
    return null;
  };

  // Global USB NFC keyboard-wedge listener for instant tap-to-pay at POS counter
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
      ) {
        return;
      }
      const now = Date.now();
      if (now - wedgeLastKeyRef.current > 120) {
        wedgeBufferRef.current = '';
      }
      wedgeLastKeyRef.current = now;

      if (e.key === 'Enter') {
        const payload = wedgeBufferRef.current.trim();
        wedgeBufferRef.current = '';
        if (payload.length >= 3) {
          const hit = matchScannedBandInPos(payload);
          if (hit) {
            e.preventDefault();
            playNfcBeep('ok', true);
            setPaymentMethod('RFID Band');
            selectWristbandAndLinkGuest(hit);
            const coins = getBandCoinBalance(hit);
            setToast({
              type: 'success',
              text: `Band ${hit.bandCode || hit.uid} scanned · ${hit.guestName} (${coins.toLocaleString()} Coins / ${formatAccountingPrice(coins * NFC_COIN_VALUE_IDR, currency)})`,
            });
          }
        }
        return;
      }
      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        wedgeBufferRef.current += e.key;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      nfcAbortRef.current?.abort();
    };
  }, [currency]);

  const handleTapNfcBandInPos = async () => {
    if (isScanningBand) {
      nfcAbortRef.current?.abort();
      nfcAbortRef.current = null;
      setIsScanningBand(false);
      return;
    }

    setPaymentMethod('RFID Band');

    if (!capabilities.supportsWebNfc) {
      setToast({
        type: 'success',
        text: 'USB NFC reader ready — tap guest wristband on the reader or search by name/code below.',
      });
      return;
    }

    try {
      const controller = new AbortController();
      nfcAbortRef.current = controller;
      const NDEFReaderClass = (window as any).NDEFReader;
      const ndef = new NDEFReaderClass();
      setIsScanningBand(true);
      setToast({ type: 'success', text: 'Hold guest NFC wristband to the back of the device...' });

      ndef.onreading = (event: any) => {
        const parsed = parseNdefReadingEvent(event);
        controller.abort();
        nfcAbortRef.current = null;
        setIsScanningBand(false);

        const rawKey =
          parsed.casplaMeta?.bandBookingId ||
          parsed.casplaMeta?.bandDocId ||
          parsed.uid;
        const hit = matchScannedBandInPos(rawKey) || matchScannedBandInPos(parsed.uid);
        if (hit) {
          playNfcBeep('ok', true);
          selectWristbandAndLinkGuest(hit);
          const coins = getBandCoinBalance(hit);
          setToast({
            type: 'success',
            text: `Band ${hit.bandCode || hit.uid} scanned · ${hit.guestName} (${coins.toLocaleString()} Coins available)`,
          });
        } else {
          playNfcBeep('err', true);
          setToast({
            type: 'error',
            text: `Scanned tag (${parsed.uid}) is not assigned to an active guest booking.`,
          });
        }
      };

      ndef.onreadingerror = () => {
        playNfcBeep('err', true);
        setToast({ type: 'error', text: 'Could not read wristband. Hold it flat and try again.' });
      };

      await ndef.scan({ signal: controller.signal });
    } catch (err: any) {
      setIsScanningBand(false);
      if (err?.name !== 'AbortError') {
        setToast({ type: 'error', text: err?.message || 'Web NFC unavailable. Use USB reader or dropdown.' });
      }
    }
  };

  // Recent non-cancelled bookings for quick guest linking on location
  const activeGuestBookings = useMemo(() => {
    return [...liveBookings]
      .filter((b) => b.status !== 'cancelled' && b.customerData?.fullName)
      .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  }, [liveBookings]);

  const posGuestSearchOptions = useMemo<EntitySearchOption[]>(() => {
    const opts: EntitySearchOption[] = activeGuestBookings.map((b) => ({
      id: `bk:${b.id}`,
      label: b.customerData?.fullName || 'Guest',
      category: b.agentName && !b.isWalkIn ? `Agent: ${b.agentName}` : 'Booking',
      sublabel: [b.date, b.customerData?.phone || b.customerData?.email].filter(Boolean).join(' · '),
      meta: b.customerId || `#${b.id.slice(-5).toUpperCase()}`,
      keywords: `${b.id} ${b.customerId || ''} ${b.customerData?.fullName || ''} ${b.customerData?.phone || ''} ${b.customerData?.email || ''} ${b.agentName || ''} ${b.date || ''}`,
      data: { kind: 'booking', booking: b },
    }));

    const seenNames = new Set(
      activeGuestBookings.map((b) => (b.customerData?.fullName || '').trim().toLowerCase())
    );
    crmContacts.forEach((c) => {
      const name = String(c.fullName || c.guestName || c.name || '').trim();
      if (!name || seenNames.has(name.toLowerCase())) return;
      seenNames.add(name.toLowerCase());
      opts.push({
        id: `crm:${c.id}`,
        label: name,
        category: c.lockedAgentName || c.agentName ? `Agent: ${c.lockedAgentName || c.agentName}` : 'Customer',
        sublabel: [c.phone || c.whatsapp, c.email].filter(Boolean).join(' · ') || undefined,
        meta: c.customerId || undefined,
        keywords: `${name} ${c.phone || ''} ${c.whatsapp || ''} ${c.email || ''} ${c.customerId || ''} ${c.lockedAgentName || ''}`,
        data: { kind: 'crm', contact: c },
      });
    });

    return opts;
  }, [activeGuestBookings, crmContacts]);

  const posWristbandSearchOptions = useMemo<EntitySearchOption[]>(() => {
    return activeWristbands.map((wb) => {
      const coins = getBandCoinBalance(wb);
      const idrVal = coins * NFC_COIN_VALUE_IDR;
      return {
        id: wb.id,
        label: wb.guestName || 'Guest',
        category: wb.bandCode || wb.uid || wb.id.slice(-6),
        sublabel: `${coins.toLocaleString()} Coins (${formatAccountingPrice(idrVal, currency)})`,
        meta: wb.slotLabel || (wb.bookingId ? `#${String(wb.bookingId).slice(-5).toUpperCase()}` : undefined),
        keywords: `${wb.guestName || ''} ${wb.uid || ''} ${wb.bandCode || ''} ${wb.bandBookingId || ''} ${wb.bandNumber || ''} ${wb.id} ${wb.bookingId || ''}`,
        data: wb,
      };
    });
  }, [activeWristbands, currency]);

  // Auto-detect if this POS guest (via linked booking, RFID band, or name) was originally referred by an agent
  const lockedReferral = useMemo(() => {
    const selectedBand =
      paymentMethod === 'RFID Band' && selectedRfidBandId
        ? wristbands.find((w) => w.id === selectedRfidBandId)
        : null;
    const lookupBookingId = selectedExistingBookingId || selectedBand?.bookingId || '';
    const lookupName = guestName.trim() || selectedBand?.guestName || '';
    if (!lookupBookingId && !selectedRfidBandId && !lookupName) return null;
    return resolveLockedGuestReferral(
      {
        bookingId: lookupBookingId,
        rfidUid: selectedRfidBandId || undefined,
        fullName: lookupName,
      },
      liveBookings,
      crmContacts,
      wristbands
    );
  }, [
    selectedExistingBookingId,
    paymentMethod,
    selectedRfidBandId,
    guestName,
    liveBookings,
    crmContacts,
    wristbands,
  ]);

  const lockedAgentObj = useMemo(() => {
    if (!lockedReferral) return null;
    return (
      liveAgents.find(
        (a) =>
          (lockedReferral.agentId && a.id === lockedReferral.agentId) ||
          a.name.trim().toLowerCase() === lockedReferral.agentName.trim().toLowerCase()
      ) || {
        id: lockedReferral.agentId || 'locked',
        name: lockedReferral.agentName,
        agencyName: lockedReferral.agentAgencyName || '',
        commissionType: 'percentage' as CommissionType,
        commissionRate: 15,
        fixedCommissionPerProductIDR: 100000,
        tierMode: 'auto' as const,
        status: 'active' as const,
      }
    );
  }, [lockedReferral, liveAgents]);

  const lockedAgentTier = useMemo(() => {
    if (!lockedAgentObj) return null;
    const perf = computeAgentPerformance(lockedAgentObj, liveBookings, wristbands);
    return resolveAgentTier(lockedAgentObj, perf, commissionTiers);
  }, [lockedAgentObj, liveBookings, wristbands, commissionTiers]);

  // Apply locked agent's configured commission type & tier rate automatically when detected
  useEffect(() => {
    if (!lockedAgentObj) return;
    const defType: CommissionType = lockedAgentObj.commissionType || 'percentage';
    setPosCommissionType(defType);
    setPosCommissionPercent(
      lockedAgentTier?.percentageRate ?? lockedAgentObj.commissionRate ?? 15
    );
    setPosFixedPerProductIDR(
      lockedAgentObj.fixedCommissionPerProductIDR ??
        lockedAgentTier?.fixedPerProductIDR ??
        100000
    );
    setPosCustomCommissionIDR(lockedAgentObj.customCommissionIDR ?? 0);
  }, [lockedAgentObj?.id, lockedAgentTier?.id]);

  const posCommissionBreakdown = useMemo(() => {
    if (!lockedReferral || totalIDR <= 0) {
      return {
        commissionType: 'percentage' as CommissionType,
        commissionAmount: 0,
        commissionPercent: 0,
        netAmount: totalIDR,
        productUnitsCount: Math.max(1, totalUnits),
        fixedPerProductAmount: 0,
      };
    }
    return calculateCommissionBreakdown({
      commissionType: posCommissionType,
      grossAmount: totalIDR,
      productUnitsCount: Math.max(1, totalUnits),
      percentageRate: posCommissionPercent,
      fixedPerProductAmount: posFixedPerProductIDR,
      customCommissionAmount: posCustomCommissionIDR,
      manualCommissionAmount: posManualCommissionIDR,
    });
  }, [
    lockedReferral,
    totalIDR,
    totalUnits,
    posCommissionType,
    posCommissionPercent,
    posFixedPerProductIDR,
    posCustomCommissionIDR,
    posManualCommissionIDR,
  ]);

  const addToCart = (product: POSProduct) => {
    setCart((prev) => {
      const existing = prev.find((c) => c.product.id === product.id);
      if (existing) {
        return prev.map((c) => (c.product.id === product.id ? { ...c, qty: c.qty + 1 } : c));
      }
      return [...prev, { product, qty: 1 }];
    });
  };

  const updateQty = (productId: string, delta: number) => {
    setCart((prev) =>
      prev
        .map((c) => (c.product.id === productId ? { ...c, qty: c.qty + delta } : c))
        .filter((c) => c.qty > 0)
    );
  };

  const removeFromCart = (productId: string) => {
    setCart((prev) => prev.filter((c) => c.product.id !== productId));
  };

  const persistOrderOnline = async (tx: OfflineTransaction) => {
    const nowDate = tx.timestamp.split('T')[0];
    const orderCode = `POS-${tx.id.slice(-6).toUpperCase()}`;
    const staff = auth.currentUser?.displayName || auth.currentUser?.email || 'POS Cashier';

    let coinsDeducted = 0;
    let bandBalanceAfter: number | undefined;
    let usedBandCode: string | undefined;
    let attachedToursCount = 0;

    // 1. Atomically deduct NFC Coins (`pointsBalance`) if paying by RFID Band & attach purchased tours/activities as redeemable entitlements
    if (tx.paymentMethod === 'RFID Band' && tx.rfidUid) {
      const band = wristbands.find((w) => w.id === tx.rfidUid || w.uid === tx.rfidUid);
      if (!band) {
        throw new Error('Selected NFC wristband could not be found. Please scan or select an active band.');
      }

      const coinsToCharge = idrToNfcCoins(tx.totalIDR);
      const itemSummary = tx.items.map((i) => `${i.qty}x ${i.product.name}`).join(', ');
      const newTourEntitlements: RfidEntitlementItem[] = tx.items
        .filter(
          (c) =>
            c.product.sourceCollection === 'tours' ||
            c.product.sourceCollection === 'activities'
        )
        .map((c, idx) => ({
          id: `pos-ent-${tx.id}-${idx}`,
          name: c.qty > 1 ? `${c.qty}x ${c.product.name}` : c.product.name,
          category: 'Activity',
          quantity: c.qty,
          active: true,
          status: 'active',
        }));

      attachedToursCount = newTourEntitlements.length;

      const txResult = await runTransaction(db, async (txn) => {
        const bandRef = doc(db, 'rfid_wristbands', band.id);
        const snap = await txn.get(bandRef);
        const currentData = snap.exists() ? (snap.data() as StoredWristbandDoc) : band;
        const serverCoins = getBandCoinBalance(currentData);

        if (serverCoins < coinsToCharge) {
          throw new Error(
            `Insufficient wristband balance (${serverCoins.toLocaleString()} Coins / ${formatAccountingPrice(
              serverCoins * NFC_COIN_VALUE_IDR,
              currency
            )} available; ${coinsToCharge.toLocaleString()} Coins needed).`
          );
        }

        const nextCoins = serverCoins - coinsToCharge;
        const purchaseRecord: BandPurchaseRecord = {
          id: `pos_${tx.id}`,
          itemId: orderCode,
          name: itemSummary,
          category: tx.items[0]?.product.category || 'POS Purchase',
          pointsCost: coinsToCharge,
          priceIdr: tx.totalIDR,
          purchasedAt: tx.timestamp,
          staffName: staff,
        };

        const historyEntry: BandActionHistoryEntry = {
          id: `bh_${tx.id}`,
          timestamp: tx.timestamp,
          bandDocId: band.id,
          bandBookingId: currentData.bandBookingId || currentData.bookingId || band.id,
          bandSuffix: currentData.bandSuffix,
          uid: currentData.uid || band.uid,
          bookingId: currentData.bookingId || '',
          slotIndex: currentData.slotIndex || 1,
          slotLabel: currentData.slotLabel || 'Guest Band',
          actionType: 'POINTS_PURCHASE',
          title: `POS Order ${orderCode}: ${itemSummary}`,
          details: `Beach Club & Pier POS · ${formatAccountingPrice(tx.totalIDR, 'IDR')}`,
          pointsDelta: -coinsToCharge,
          balanceAfter: nextCoins,
          staffName: staff,
        };

        const prevPurchases = Array.isArray(currentData.purchases) ? currentData.purchases : [];
        const prevHistory = Array.isArray(currentData.bandHistory) ? currentData.bandHistory : [];
        const prevEntitlements = Array.isArray(currentData.entitlements)
          ? currentData.entitlements
          : [];

        txn.set(
          bandRef,
          {
            pointsBalance: nextCoins,
            walletBalance: nextCoins * NFC_COIN_VALUE_IDR,
            purchases: [purchaseRecord, ...prevPurchases].slice(0, 60),
            bandHistory: [historyEntry, ...prevHistory].slice(0, 60),
            ...(newTourEntitlements.length > 0
              ? { entitlements: [...prevEntitlements, ...newTourEntitlements] }
              : {}),
            lastActionAt: tx.timestamp,
            lastActionSummary: `POS ${orderCode} (-${coinsToCharge} coins)`,
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );

        return { nextCoins, bandCode: currentData.bandCode || currentData.uid || band.id };
      });

      coinsDeducted = coinsToCharge;
      bandBalanceAfter = txResult.nextCoins;
      usedBandCode = txResult.bandCode;

      await addDoc(collection(db, 'nfc_transactions'), {
        dateTime: tx.timestamp,
        dateKey: getNfcDateKey(tx.timestamp),
        monthKey: getNfcMonthKey(tx.timestamp),
        category: 'DEDUCT',
        gtCode: band.gtCode || '',
        phone: band.guestPhone || '',
        nfcCardId: band.uid,
        bandDocId: band.id,
        bandBookingId: band.bandBookingId || band.bookingId || '',
        bandSuffix: band.bandSuffix || '',
        bandCode: usedBandCode,
        bookingId: band.bookingId || '',
        slotIndex: band.slotIndex || 1,
        slotLabel: band.slotLabel || 'Guest Band',
        guestName: band.guestName || tx.guestName,
        merchant: 'Beach Club & Pier POS',
        refId: orderCode,
        points: -coinsToCharge,
        pointsAfter: bandBalanceAfter,
        gtRefNumber: usedBandCode,
        status: 'SUCCESSFUL',
        remarks: `POS Order ${orderCode}: ${itemSummary} (-${coinsToCharge} coins)`,
        staffName: staff,
      });

      await addDoc(collection(db, 'rfid_logs'), {
        bandDocId: band.id,
        bandBookingId: band.bandBookingId || band.bookingId || '',
        bandSuffix: band.bandSuffix || '',
        bandCode: usedBandCode,
        uid: band.uid,
        customerId: band.customerId || '',
        bookingId: band.bookingId || '',
        slotIndex: band.slotIndex || 1,
        slotLabel: band.slotLabel || 'Guest Band',
        guestName: band.guestName || tx.guestName,
        checkpoint: 'Beach Club & Pier POS',
        actionType: 'POINTS_PURCHASE',
        entitlementName: `POS ${orderCode}: ${itemSummary} (-${coinsToCharge} coins)`,
        amountDelta: -coinsToCharge,
        balanceAfter: bandBalanceAfter,
        result: 'APPROVED',
        timestamp: tx.timestamp,
        dateKey: getNfcDateKey(tx.timestamp),
        monthKey: getNfcMonthKey(tx.timestamp),
        scannedBy: staff,
      });

      playNfcBeep('ok', true);
    }

    // 2. Write POS order record
    await addDoc(collection(db, 'pos_orders'), {
      orderCode,
      guestName: tx.guestName,
      items: tx.items.map((c) => ({
        id: c.product.sourceId,
        name: c.product.name,
        category: c.product.category,
        qty: c.qty,
        unitPriceIDR: c.product.priceIDR,
        subtotalIDR: c.product.priceIDR * c.qty,
      })),
      subtotalIDR: tx.subtotalIDR,
      taxIDR: tx.taxIDR,
      totalIDR: tx.totalIDR,
      currency: 'IDR',
      paymentMethod: tx.paymentMethod,
      rfidUid: tx.rfidUid || null,
      bandCode: usedBandCode || null,
      coinsDeducted: coinsDeducted || 0,
      bandBalanceAfter: bandBalanceAfter ?? null,
      timestamp: tx.timestamp,
      createdAt: serverTimestamp(),
    });

    // 3. Create canonical Booking & preserve locked agent referrals / commission
    const mappedBookedItems = tx.items.map((c) => ({
      id: c.product.sourceId,
      itemId: c.product.sourceId,
      category:
        c.product.sourceCollection === 'tours'
          ? 'tour'
          : c.product.sourceCollection === 'activities'
          ? 'activity'
          : c.product.sourceCollection === 'meals'
          ? 'meal'
          : c.product.sourceCollection === 'rentals'
          ? 'rental'
          : 'merchandise',
      title: c.product.name,
      unitPrice: c.product.priceIDR,
      quantity: c.qty,
      subtotal: c.product.priceIDR * c.qty,
    }));

    const hasRedeemableTourOrActivity = tx.items.some(
      (c) =>
        c.product.sourceCollection === 'tours' ||
        c.product.sourceCollection === 'activities'
    );

    const referralForTx =
      lockedReferral ||
      resolveLockedGuestReferral(
        {
          bookingId: selectedExistingBookingId,
          rfidUid: tx.rfidUid,
          fullName: tx.guestName,
        },
        liveBookings,
        crmContacts,
        wristbands
      );

    const hasLockedAgent = Boolean(referralForTx);
    const commCalc = hasLockedAgent
      ? posCommissionBreakdown
      : {
          commissionType: 'percentage' as CommissionType,
          commissionAmount: 0,
          commissionPercent: 0,
          netAmount: tx.totalIDR,
          productUnitsCount: totalUnits,
          fixedPerProductAmount: 0,
        };

    const bookingPayload = {
      ...(referralForTx?.customerId ? { customerId: referralForTx.customerId } : {}),
      tourId: tx.items[0]?.product.sourceId || 'pos-walkin',
      tourTitle:
        tx.items.length === 1
          ? tx.items[0].product.name
          : `${tx.items[0]?.product.name || 'POS Order'} + ${tx.items.length - 1} more`,
      bookedItems: mappedBookedItems,
      date: nowDate,
      status: hasRedeemableTourOrActivity ? 'confirmed' : 'completed',
      paymentStatus: 'paid',
      paymentMethod: tx.paymentMethod,
      bookingSource: hasLockedAgent
        ? 'POS Extra Booking (Agent Referred)'
        : 'POS Terminal (Walk-In)',
      isWalkIn: !hasLockedAgent,
      ...(hasLockedAgent
        ? {
            agentId: referralForTx!.agentId || '',
            agentName: referralForTx!.agentName,
            agentAgencyName: referralForTx!.agentAgencyName || '',
            agentReferralLocked: true,
            isExtraOnLocationBooking: true,
            originalReferringBookingId: referralForTx!.originalBookingId || '',
            commissionType: commCalc.commissionType,
            ...(commCalc.commissionType === 'fixed_per_product'
              ? {
                  commissionFixedPerProductIDR: commCalc.fixedPerProductAmount,
                  commissionProductCount: commCalc.productUnitsCount,
                }
              : {}),
            ...(lockedAgentTier ? { commissionTierName: lockedAgentTier.name } : {}),
            agentCommissionPercent: commCalc.commissionPercent,
            agentCommissionAmount: commCalc.commissionAmount,
            agentCommissionStatus: hasRedeemableTourOrActivity ? 'pending' : 'payable',
            netAmount: commCalc.netAmount,
            merchantFee: commCalc.commissionAmount,
            supplierEarnings: commCalc.netAmount,
          }
        : {
            agentCommissionPercent: 0,
            agentCommissionAmount: 0,
            agentCommissionStatus: 'pending',
            netAmount: tx.totalIDR,
          }),
      totalAmount: tx.totalIDR,
      currency: 'IDR',
      participants: { adults: 1, children: 0 },
      nfcBandsRequired: 1,
      nfcBandsWritten: tx.paymentMethod === 'RFID Band' && usedBandCode ? 1 : 0,
      nfcBands: [],
      wristbandStatus: tx.paymentMethod === 'RFID Band' ? 'active' : 'preloaded',
      redeemed: !hasRedeemableTourOrActivity,
      redeemedBands: [],
      noShowRecognizedBands: [],
      redeemedAmount: hasRedeemableTourOrActivity ? 0 : tx.totalIDR,
      redeemedNetAmount: hasRedeemableTourOrActivity ? 0 : commCalc.netAmount,
      pendingRevenueAmount: hasRedeemableTourOrActivity ? tx.totalIDR : 0,
      revenueStatus: hasRedeemableTourOrActivity ? 'pending_revenue' : 'recognized',
      accountingSynced: false,
      accountingRevenueRecognized: !hasRedeemableTourOrActivity,
      customerData: {
        fullName: tx.guestName || 'Walk-In Guest',
        email: '',
        phone: '',
      },
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    const bookingRef = await addDoc(collection(db, 'bookings'), bookingPayload);

    // Immediate counter goods (F&B, Rentals, Merchandise) recognize confirmed revenue right away
    if (!hasRedeemableTourOrActivity) {
      await recognizeBookingRevenueOnRedeem(
        { id: bookingRef.id, ...(bookingPayload as any) } as Booking,
        {
          rfidUid: tx.rfidUid,
          redeemedBy: staff,
          redeemedAt: tx.timestamp,
          redeemedItemName: `POS Counter Sale ${orderCode}`,
          bandCode: usedBandCode,
        }
      ).catch(() => {});
    }

    logSystemEvent({
      category: 'booking',
      action: hasLockedAgent ? 'POS Extra Booking (Agent Referred)' : 'POS Walk-In Sale Recorded',
      summary: `${orderCode} · ${tx.guestName || 'Walk-In Guest'} · ${formatAccountingPrice(tx.totalIDR, 'IDR')} (${tx.paymentMethod}${coinsDeducted > 0 ? ` · -${coinsDeducted} coins` : ''})${hasLockedAgent ? ` · Agent: ${referralForTx!.agentName} (${formatAccountingPrice(commCalc.commissionAmount, 'IDR')} comm)` : ''}`,
      targetCollection: 'bookings',
      targetId: bookingRef.id,
    });

    return {
      orderCode,
      coinsDeducted,
      bandBalanceAfter,
      bandCode: usedBandCode,
      attachedToursCount,
    };
  };

  const handleCheckout = async (skipShortfallCheck = false) => {
    if (cart.length === 0) return;
    if (paymentMethod === 'RFID Band' && !selectedRfidBandId) {
      setToast({ type: 'error', text: 'Tap or select a guest NFC wristband before charging.' });
      return;
    }

    if (
      !skipShortfallCheck &&
      !isOfflineMode &&
      paymentMethod === 'RFID Band' &&
      selectedBand &&
      bandShortfallCoins > 0
    ) {
      setRefillModalOpen(true);
      return;
    }

    setIsProcessing(true);
    setToast(null);

    const tx: OfflineTransaction = {
      id: `pos_${Date.now()}`,
      guestName: guestName.trim() || selectedBand?.guestName || 'Walk-In Guest',
      items: cart,
      subtotalIDR: subtotalExclTaxIDR,
      taxIDR: taxIncludedIDR,
      totalIDR,
      paymentMethod,
      rfidUid: paymentMethod === 'RFID Band' ? selectedRfidBandId : undefined,
      timestamp: new Date().toISOString(),
      synced: false,
    };

    try {
      if (isOfflineMode) {
        setOfflineQueue((prev) => [tx, ...prev]);
        setLastReceipt({
          orderCode: `OFF-${tx.id.slice(-6).toUpperCase()}`,
          guestName: tx.guestName,
          items: tx.items,
          subtotalIDR: tx.subtotalIDR,
          taxIDR: tx.taxIDR,
          totalIDR: tx.totalIDR,
          paymentMethod: tx.paymentMethod,
          timestamp: tx.timestamp,
          queuedOffline: true,
        });
        setCart([]);
        setGuestName('');
        setSelectedExistingBookingId('');
        setToast({ type: 'success', text: 'Sale saved to offline queue. Sync when connection resumes.' });
      } else {
        const result = await persistOrderOnline(tx);
        setLastReceipt({
          orderCode: result.orderCode,
          guestName: tx.guestName,
          items: tx.items,
          subtotalIDR: tx.subtotalIDR,
          taxIDR: tx.taxIDR,
          totalIDR: tx.totalIDR,
          paymentMethod: tx.paymentMethod,
          timestamp: tx.timestamp,
          coinsDeducted: result.coinsDeducted || undefined,
          bandBalanceAfter: result.bandBalanceAfter,
          bandCode: result.bandCode,
          attachedToursCount: result.attachedToursCount,
        });
        setCart([]);
        setGuestName('');
        setSelectedExistingBookingId('');
        setToast({
          type: 'success',
          text:
            result.coinsDeducted > 0
              ? `Paid ${result.orderCode} via Band ${result.bandCode} (-${result.coinsDeducted.toLocaleString()} Coins · Remaining ${Number(result.bandBalanceAfter ?? 0).toLocaleString()} Coins).${result.attachedToursCount > 0 ? ` ${result.attachedToursCount} tour/activity pass(es) added to band.` : ''}`
              : `Payment ${result.orderCode} recorded (${formatAccountingPrice(tx.totalIDR, currency)}) and synced to Accounting.`,
        });
      }
    } catch (err: any) {
      setToast({ type: 'error', text: err?.message || 'Unable to complete POS sale.' });
    } finally {
      setIsProcessing(false);
    }
  };

  const handleSyncOfflineQueue = async () => {
    const unsynced = offlineQueue.filter((t) => !t.synced);
    if (unsynced.length === 0) return;
    setIsProcessing(true);
    try {
      for (const tx of unsynced) {
        await persistOrderOnline(tx);
      }
      setOfflineQueue([]);
      setToast({
        type: 'success',
        text: `Synced ${unsynced.length} queued offline POS ${unsynced.length === 1 ? 'sale' : 'sales'} to Accounting.`,
      });
    } catch (err: any) {
      setToast({ type: 'error', text: err?.message || 'Failed to sync queued sales.' });
    } finally {
      setIsProcessing(false);
    }
  };

  if (!isPluginEnabled('pos')) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-2">
        <ShoppingBag className="h-8 w-8 text-slate-400 mx-auto" />
        <h3 className="text-sm font-semibold text-slate-900">POS Register Disabled</h3>
        <p className="text-xs text-slate-500">Enable the POS module from Plugin Settings to use the counter register.</p>
      </div>
    );
  }

  return (
    <div
      className={cn(
        'space-y-4 font-sans text-slate-900',
        standalone && 'min-h-screen bg-[#F8FAFC] p-4 sm:p-6'
      )}
    >
      {/* Crisp Swiss-Monochrome POS Top Bar */}
      <div className="bg-white border border-slate-200 rounded-xl px-4 py-3 flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="h-9 w-9 rounded-lg bg-slate-900 text-white flex items-center justify-center shrink-0">
            <ShoppingBag className="h-4 w-4" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold text-slate-900">Beach Club &amp; Pier POS</h2>
              <span
                className={cn(
                  'inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium border',
                  isOfflineMode
                    ? 'bg-amber-50 text-amber-800 border-amber-200'
                    : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                )}
              >
                {isOfflineMode ? <WifiOff className="h-3 w-3" /> : <Wifi className="h-3 w-3" />}
                <span>{isOfflineMode ? 'Offline Queue' : 'Online · Synced'}</span>
              </span>
            </div>
            <p className="text-xs text-slate-500">
              Walk-in tickets, watersports, F&amp;B &amp; rentals — auto-posted to Accounting
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Currency Switcher */}
          <div className="inline-flex bg-slate-100 p-0.5 rounded-lg border border-slate-200/80">
            {(['IDR', 'USD'] as const).map((curr) => (
              <button
                key={curr}
                type="button"
                onClick={() => setCurrency(curr)}
                className={cn(
                  'px-2.5 py-1 rounded-md text-xs font-medium tabular-nums transition-colors cursor-pointer',
                  currency === curr
                    ? 'bg-white text-slate-900 font-semibold shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                )}
              >
                {curr}
              </button>
            ))}
          </div>

          {offlineQueue.length > 0 && !isOfflineMode && (
            <button
              type="button"
              onClick={handleSyncOfflineQueue}
              disabled={isProcessing}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200 text-xs font-medium cursor-pointer"
            >
              <RefreshCw className={cn('h-3.5 w-3.5', isProcessing && 'animate-spin')} />
              <span>Sync {offlineQueue.length} Queued</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setIsOfflineMode(!isOfflineMode)}
            className={cn(
              'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors cursor-pointer',
              isOfflineMode
                ? 'bg-slate-900 text-white border-slate-900'
                : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
            )}
          >
            {isOfflineMode ? <WifiOff className="h-3.5 w-3.5" /> : <Wifi className="h-3.5 w-3.5 text-slate-500" />}
            <span>{isOfflineMode ? 'Go Online' : 'Offline Mode'}</span>
          </button>

          <a
            href="#/pos"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 text-xs font-medium transition-colors"
          >
            <Maximize2 className="h-3.5 w-3.5 text-slate-500" />
            <span>Fullscreen</span>
          </a>
        </div>
      </div>

      {/* Inline Toast */}
      {toast && (
        <div
          className={cn(
            'px-4 py-2.5 rounded-xl border text-xs font-medium flex items-center justify-between gap-2',
            toast.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-rose-50 border-rose-200 text-rose-900'
          )}
        >
          <span>{toast.text}</span>
          <button type="button" onClick={() => setToast(null)} className="opacity-70 hover:opacity-100 cursor-pointer">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Main Split Workspace: Left Catalog (8 cols) + Right Register Ticket (4 cols) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* LEFT: Catalog Browser */}
        <div className="lg:col-span-8 space-y-3.5">
          {/* Search + Category Pills */}
          <div className="bg-white border border-slate-200 rounded-xl p-3 space-y-3">
            <div className="relative">
              <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search tours, activities, beach club meals, rentals, or gear..."
                className="w-full pl-9 pr-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-slate-900 outline-none transition-colors"
              />
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {categories.map((cat) => {
                const active = activeCategory === cat.name;
                return (
                  <button
                    key={cat.name}
                    type="button"
                    onClick={() => setActiveCategory(cat.name)}
                    className={cn(
                      'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer',
                      active
                        ? 'bg-slate-900 text-white font-semibold'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200/80 hover:text-slate-900'
                    )}
                  >
                    <span>{cat.name}</span>
                    <span
                      className={cn(
                        'text-[10px] tabular-nums px-1.5 py-0.5 rounded',
                        active ? 'bg-white/20 text-white' : 'bg-white text-slate-500'
                      )}
                    >
                      {cat.count}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Product Grid */}
          {filteredCatalog.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-12 text-center">
              <p className="text-xs font-medium text-slate-500">No items match your search or category filter.</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
              {filteredCatalog.map((item) => {
                const inCart = cart.find((c) => c.product.id === item.id);
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => addToCart(item)}
                    className={cn(
                      'group text-left bg-white rounded-xl p-4 border transition-all cursor-pointer flex flex-col justify-between min-h-[116px]',
                      inCart
                        ? 'border-[1.5px] border-slate-900 bg-slate-50/40'
                        : 'border-slate-200 hover:border-slate-400'
                    )}
                  >
                    <div className="space-y-1">
                      <div className="flex items-start justify-between gap-2">
                        <span className="text-[11px] font-medium text-slate-500">
                          {item.category}
                        </span>
                        {inCart && (
                          <span className="inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-md bg-slate-900 text-white text-[10px] font-semibold tabular-nums">
                            {inCart.qty}
                          </span>
                        )}
                      </div>
                      <h3 className="text-xs font-semibold text-slate-900 leading-snug line-clamp-2">
                        {item.name}
                      </h3>
                    </div>

                    <div className="mt-3 pt-2.5 border-t border-slate-100 flex items-center justify-between gap-2">
                      <span className="text-sm font-bold text-slate-900 tabular-nums">
                        {formatAccountingPrice(item.priceIDR, currency)}
                      </span>
                      <span className="h-6 w-6 rounded-md border border-slate-200 bg-white group-hover:bg-slate-900 group-hover:border-slate-900 group-hover:text-white text-slate-600 flex items-center justify-center transition-colors">
                        <Plus className="h-3.5 w-3.5" />
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {/* Recent POS Orders Strip */}
          {recentOrders.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-4 py-2.5 border-b border-slate-200 flex items-center justify-between">
                <h3 className="text-xs font-semibold text-slate-900">Recent Register Sales</h3>
                <span className="text-[11px] text-slate-500 tabular-nums">Last {recentOrders.length} orders</span>
              </div>
              <div className="divide-y divide-slate-100">
                {recentOrders.slice(0, 4).map((ord) => (
                  <div key={ord.id} className="px-4 py-2.5 flex items-center justify-between gap-3 text-xs">
                    <div className="min-w-0">
                      <p className="font-medium text-slate-900 truncate">
                        {ord.orderCode || `POS-${ord.id.slice(-5).toUpperCase()}`} · {ord.guestName || 'Walk-In Guest'}
                      </p>
                      <p className="text-[11px] text-slate-500 truncate">
                        {ord.paymentMethod || 'Cash'} ·{' '}
                        {Array.isArray(ord.items) ? `${ord.items.length} line item(s)` : 'POS Sale'}
                      </p>
                    </div>
                    <span className="font-semibold text-slate-900 tabular-nums shrink-0">
                      {formatAccountingPrice(toIDR(Number(ord.totalIDR ?? ord.total ?? 0)), currency)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* RIGHT: Clean Light-Mode Swiss Register Ticket */}
        <div className="lg:col-span-4 lg:sticky lg:top-20">
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col">
            {/* Ticket Header */}
            <div className="px-4 py-3.5 border-b border-slate-200 flex items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">Active Register Ticket</h3>
                <p className="text-[11px] text-slate-500 tabular-nums">
                  {totalUnits} {totalUnits === 1 ? 'item' : 'items'} in cart
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleTapNfcBandInPos}
                  className={cn(
                    'inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-semibold transition-colors cursor-pointer',
                    isScanningBand
                      ? 'bg-emerald-600 text-white border-emerald-600'
                      : 'bg-[#FDF4EF] text-[#C2410C] border-[#F5D0BE] hover:bg-[#FCE8DC]'
                  )}
                  title="Tap or scan a guest NFC band to pay with coins"
                >
                  <ScanLine className="h-3.5 w-3.5" />
                  <span>{isScanningBand ? 'Tap Band...' : 'Tap Band'}</span>
                </button>
                {cart.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setCart([])}
                    className="text-xs font-medium text-slate-500 hover:text-rose-600 cursor-pointer"
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>

            {/* Guest Link & Locked Referral Detection */}
            <div className="px-4 py-3 border-b border-slate-100 bg-slate-50/60 space-y-2">
              {posGuestSearchOptions.length > 0 && (
                <EntitySearchCombobox
                  size="xs"
                  options={posGuestSearchOptions}
                  value={selectedExistingBookingId ? `bk:${selectedExistingBookingId}` : ''}
                  placeholder="Search existing customer or booking (name, phone, agent)..."
                  emptyLabel="No matching guests or bookings"
                  onSelect={(opt) => {
                    if (!opt) {
                      setSelectedExistingBookingId('');
                      return;
                    }
                    if (opt.data?.kind === 'booking' && opt.data.booking) {
                      setSelectedExistingBookingId(opt.data.booking.id);
                      if (opt.data.booking.customerData?.fullName) {
                        setGuestName(opt.data.booking.customerData.fullName);
                      }
                    } else if (opt.data?.kind === 'crm') {
                      setSelectedExistingBookingId('');
                      setGuestName(opt.label);
                    }
                  }}
                />
              )}

              <div className="relative">
                <User className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={guestName}
                  onChange={(e) => {
                    setGuestName(e.target.value);
                    if (!e.target.value.trim()) setSelectedExistingBookingId('');
                  }}
                  placeholder="Guest name (optional — defaults to Walk-In Guest)"
                  className="w-full pl-8 pr-3 py-1.5 bg-white border border-slate-200 rounded-lg text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 outline-none"
                />
              </div>

              {lockedReferral && (
                <div className="rounded-lg border border-slate-900 bg-slate-900 text-white p-2.5 space-y-2 text-[11px]">
                  <div className="flex items-start gap-2">
                    <Lock className="h-3.5 w-3.5 shrink-0 mt-0.5 text-slate-200" />
                    <div className="min-w-0">
                      <p className="font-semibold truncate">
                        Locked Referral: {lockedReferral.agentName}
                        {lockedAgentTier ? ` · ${lockedAgentTier.name}` : ''}
                      </p>
                      <p className="text-[10px] text-slate-300">
                        Extra on-location booking — referral cannot be removed; commission applies.
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-1.5 pt-1 border-t border-slate-700">
                    <select
                      value={posCommissionType}
                      onChange={(e) => setPosCommissionType(e.target.value as CommissionType)}
                      className="bg-slate-800 border border-slate-700 rounded-md px-2 py-1 text-[11px] text-white outline-none"
                    >
                      <option value="percentage">Percentage (%)</option>
                      <option value="fixed_per_product">Fixed / Product</option>
                      <option value="custom">Custom (IDR)</option>
                      <option value="manual">Manual (IDR)</option>
                    </select>

                    {posCommissionType === 'percentage' && (
                      <input
                        type="number"
                        min={0}
                        max={100}
                        step="0.5"
                        value={posCommissionPercent}
                        onChange={(e) =>
                          setPosCommissionPercent(Math.max(0, Math.min(100, Number(e.target.value) || 0)))
                        }
                        className="bg-slate-800 border border-slate-700 rounded-md px-2 py-1 text-[11px] text-white font-mono outline-none"
                      />
                    )}
                    {posCommissionType === 'fixed_per_product' && (
                      <input
                        type="number"
                        min={0}
                        step={5000}
                        value={posFixedPerProductIDR}
                        onChange={(e) =>
                          setPosFixedPerProductIDR(Math.max(0, Number(e.target.value) || 0))
                        }
                        className="bg-slate-800 border border-slate-700 rounded-md px-2 py-1 text-[11px] text-white font-mono outline-none"
                      />
                    )}
                    {posCommissionType === 'custom' && (
                      <input
                        type="number"
                        min={0}
                        step={5000}
                        value={posCustomCommissionIDR}
                        onChange={(e) =>
                          setPosCustomCommissionIDR(Math.max(0, Number(e.target.value) || 0))
                        }
                        className="bg-slate-800 border border-slate-700 rounded-md px-2 py-1 text-[11px] text-white font-mono outline-none"
                      />
                    )}
                    {posCommissionType === 'manual' && (
                      <input
                        type="number"
                        min={0}
                        step={5000}
                        value={posManualCommissionIDR}
                        onChange={(e) =>
                          setPosManualCommissionIDR(Math.max(0, Number(e.target.value) || 0))
                        }
                        placeholder="Comm IDR"
                        className="bg-slate-800 border border-slate-700 rounded-md px-2 py-1 text-[11px] text-white font-mono outline-none"
                      />
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Cart Items List */}
            <div className="p-4 max-h-[280px] overflow-y-auto divide-y divide-slate-100">
              {cart.length === 0 ? (
                <div className="py-10 text-center space-y-2">
                  <Receipt className="h-7 w-7 text-slate-300 mx-auto" />
                  <p className="text-xs font-medium text-slate-500">Select items from the catalog to build a ticket</p>
                </div>
              ) : (
                cart.map(({ product, qty }) => (
                  <div key={product.id} className="py-2.5 first:pt-0 last:pb-0 flex items-center justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-medium text-slate-900 truncate">{product.name}</p>
                      <p className="text-[11px] text-slate-500 tabular-nums">
                        {formatAccountingPrice(product.priceIDR, currency)} each
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => updateQty(product.id, -1)}
                        className="h-6 w-6 rounded-md border border-slate-200 hover:border-slate-400 flex items-center justify-center text-slate-600 cursor-pointer"
                      >
                        <Minus className="h-3 w-3" />
                      </button>
                      <span className="w-5 text-center text-xs font-semibold tabular-nums">{qty}</span>
                      <button
                        type="button"
                        onClick={() => updateQty(product.id, 1)}
                        className="h-6 w-6 rounded-md border border-slate-200 hover:border-slate-400 flex items-center justify-center text-slate-600 cursor-pointer"
                      >
                        <Plus className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => removeFromCart(product.id)}
                        className="h-6 w-6 rounded-md text-slate-400 hover:text-rose-600 flex items-center justify-center cursor-pointer ml-0.5"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>

            {/* Totals Breakdown */}
            <div className="px-4 py-3.5 bg-slate-50/70 border-t border-slate-200 space-y-1.5 text-xs tabular-nums">
              <div className="flex items-center justify-between text-slate-600">
                <span>Subtotal (Excl. Tax)</span>
                <span>{formatAccountingPrice(subtotalExclTaxIDR, currency)}</span>
              </div>
              <div className="flex items-center justify-between text-slate-500">
                <span>Included PB1 / VAT (11%)</span>
                <span>{formatAccountingPrice(taxIncludedIDR, currency)}</span>
              </div>
              {lockedReferral && totalIDR > 0 && (
                <>
                  <div className="flex items-center justify-between text-amber-700 font-medium">
                    <span>
                      Agent Comm ({COMMISSION_TYPE_LABELS[posCommissionBreakdown.commissionType]} ·{' '}
                      {posCommissionBreakdown.commissionPercent}%)
                    </span>
                    <span>-{formatAccountingPrice(posCommissionBreakdown.commissionAmount, currency)}</span>
                  </div>
                  <div className="flex items-center justify-between text-emerald-700 font-semibold">
                    <span>Net Revenue (After Comm)</span>
                    <span>{formatAccountingPrice(posCommissionBreakdown.netAmount, currency)}</span>
                  </div>
                </>
              )}
              <div className="pt-2 border-t border-slate-200 flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-900">Total Due</span>
                <span className="text-lg font-bold text-slate-900">
                  {formatAccountingPrice(totalIDR, currency)}
                </span>
              </div>
            </div>

            {/* Payment Method Selector (Tripbone crisp selectable cards) */}
            <div className="p-4 border-t border-slate-200 space-y-3">
              <p className="text-xs font-medium text-slate-700">Payment Method</p>
              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    { id: 'Cash', label: 'Cash', icon: Banknote },
                    { id: 'Card / EDC', label: 'Card / EDC', icon: CreditCard },
                    { id: 'QRIS', label: 'QRIS', icon: QrCode },
                    { id: 'RFID Band', label: 'RFID Band', icon: Radio },
                  ] as const
                ).map((m) => {
                  const Icon = m.icon;
                  const selected = paymentMethod === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setPaymentMethod(m.id)}
                      className={cn(
                        'flex items-center gap-2 px-3 py-2.5 rounded-lg text-xs transition-colors cursor-pointer text-left',
                        selected
                          ? 'border-[1.5px] border-slate-900 bg-slate-50 text-slate-950 font-semibold'
                          : 'border border-slate-200 bg-white text-slate-600 font-medium hover:border-slate-300'
                      )}
                    >
                      <Icon className={cn('h-4 w-4 shrink-0', selected ? 'text-slate-900' : 'text-slate-400')} />
                      <span className="truncate">{m.label}</span>
                    </button>
                  );
                })}
              </div>

              {paymentMethod === 'RFID Band' && (
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-[11px] font-medium text-slate-600">
                      Guest NFC Wristband (1 Coin = Rp 1.000)
                    </label>
                    <button
                      type="button"
                      onClick={handleTapNfcBandInPos}
                      className="text-[11px] font-semibold text-[#C2410C] hover:underline inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Radio className="h-3 w-3" />
                      <span>{isScanningBand ? 'Cancel Scan' : 'Scan NFC'}</span>
                    </button>
                  </div>

                  <EntitySearchCombobox
                    size="sm"
                    options={posWristbandSearchOptions}
                    value={selectedRfidBandId}
                    placeholder="Tap band on reader or search guest, code, UID..."
                    emptyLabel="No active wristbands found"
                    onSelect={(opt) => selectWristbandAndLinkGuest(opt ? (opt.data as StoredWristbandDoc) : null)}
                  />

                  {selectedBand && (
                    <div
                      className={cn(
                        'rounded-xl border p-3 space-y-2 text-xs tabular-nums',
                        bandShortfallCoins > 0
                          ? 'bg-amber-50/80 border-amber-200'
                          : 'bg-[#F8FAFC] border-[#EEF2F6]'
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <p className="font-semibold text-[#0F172A] truncate">
                            {selectedBand.guestName}{' '}
                            <span className="font-mono text-[#64748B]">
                              {selectedBand.bandCode || selectedBand.uid}
                            </span>
                          </p>
                          <p className="text-[11px] text-[#64748B]">
                            Available:{' '}
                            <strong className="text-[#0F172A]">
                              {selectedBandCoins.toLocaleString()} Coins
                            </strong>{' '}
                            ({formatAccountingPrice(selectedBandIDR, currency)})
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => setRefillModalOpen(true)}
                          className="px-2.5 py-1.5 rounded-lg bg-white border border-[#E2E8F0] hover:border-[#C2410C] text-[#C2410C] text-[11px] font-semibold inline-flex items-center gap-1 shrink-0 cursor-pointer transition-colors"
                        >
                          <Plus className="h-3 w-3" />
                          <span>Top Up</span>
                        </button>
                      </div>

                      {totalIDR > 0 && (
                        <div className="pt-2 border-t border-slate-200/70 flex items-center justify-between gap-2 text-[11px]">
                          <span className="text-[#64748B]">
                            Order: <strong className="text-[#0F172A]">{requiredCoins.toLocaleString()} Coins</strong>
                          </span>
                          {bandShortfallCoins > 0 ? (
                            <span className="font-bold text-amber-800 inline-flex items-center gap-1">
                              <AlertTriangle className="h-3 w-3" />
                              Short {bandShortfallCoins.toLocaleString()} Coins
                            </span>
                          ) : (
                            <span className="font-bold text-emerald-700">
                              Remaining: {(selectedBandCoins - requiredCoins).toLocaleString()} Coins
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              <button
                type="button"
                disabled={cart.length === 0 || isProcessing}
                onClick={() => handleCheckout(false)}
                className={cn(
                  'w-full py-2.5 px-4 rounded-lg text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-2 tabular-nums',
                  paymentMethod === 'RFID Band' && bandShortfallCoins > 0
                    ? 'bg-amber-600 hover:bg-amber-700'
                    : paymentMethod === 'RFID Band'
                    ? 'bg-[#C2410C] hover:bg-[#9A3412]'
                    : 'bg-slate-900 hover:bg-slate-800'
                )}
              >
                {paymentMethod === 'RFID Band' ? (
                  <Coins className="h-4 w-4" />
                ) : (
                  <CheckCircle2 className="h-4 w-4" />
                )}
                <span>
                  {isProcessing
                    ? 'Processing Payment...'
                    : paymentMethod === 'RFID Band' && bandShortfallCoins > 0
                    ? `Top Up +${bandShortfallCoins.toLocaleString()} Coins & Pay`
                    : paymentMethod === 'RFID Band' && totalIDR > 0
                    ? `Pay with Band · ${requiredCoins.toLocaleString()} Coins (${formatAccountingPrice(totalIDR, currency)})`
                    : `Charge ${formatAccountingPrice(totalIDR, currency)}`}
                </span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Inline Mid-Trip Refill Modal directly from POS when guest wants to add coins or is short */}
      {selectedBand && (
        <BandRefillModal
          isOpen={refillModalOpen}
          onClose={() => setRefillModalOpen(false)}
          guestName={selectedBand.guestName || guestName || 'Guest'}
          bandCode={selectedBand.bandCode || selectedBand.uid || selectedBand.id}
          bandDocId={selectedBand.id}
          bandBookingId={selectedBand.bandBookingId || selectedBand.bookingId || selectedBand.id}
          bandSuffix={selectedBand.bandSuffix || 'A1'}
          uid={selectedBand.uid}
          customerId={selectedBand.customerId}
          bookingId={selectedBand.bookingId}
          slotIndex={selectedBand.slotIndex || 1}
          slotLabel={selectedBand.slotLabel || 'Guest Band'}
          totalSlots={selectedBand.totalSlots || 1}
          phone={selectedBand.guestPhone || ''}
          gtCode={selectedBand.gtCode || ''}
          tourTitle={selectedBand.tourTitle || ''}
          locker={selectedBand.lockerNumber || ''}
          entitlements={(selectedBand.entitlements as RfidEntitlementItem[]) || []}
          wristband={selectedBand}
          currentPoints={selectedBandCoins}
          shortfallPoints={bandShortfallCoins}
          pendingItem={
            bandShortfallCoins > 0 && cart.length > 0
              ? {
                  id: 'pos-cart',
                  itemId: 'pos-cart',
                  sourceCollection: 'custom_menu',
                  category: 'Activity',
                  name:
                    cart.length === 1
                      ? `${cart[0].qty}x ${cart[0].product.name}`
                      : `POS Order (${totalUnits} items)`,
                  priceIdr: totalIDR,
                  pointsCost: requiredCoins,
                }
              : null
          }
          onRefillComplete={(newBal, meta) => {
            setToast({
              type: 'success',
              text: `Added +${meta.addedPoints.toLocaleString()} Coins (${meta.paymentMethod}). Band balance is now ${newBal.toLocaleString()} Coins.`,
            });
            if (meta.completePendingPurchase && cart.length > 0) {
              setTimeout(() => {
                handleCheckout(true);
              }, 120);
            }
          }}
        />
      )}

      {/* Receipt Confirmation Modal */}
      {lastReceipt && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/40 backdrop-blur-xs">
          <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full shadow-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                <h3 className="text-sm font-semibold text-slate-900">
                  {lastReceipt.queuedOffline ? 'Saved to Offline Queue' : 'Payment Completed'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setLastReceipt(null)}
                className="p-1 text-slate-400 hover:text-slate-900 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-5 space-y-3 text-xs tabular-nums">
              <div className="flex justify-between text-slate-600">
                <span>Receipt #</span>
                <span className="font-semibold text-slate-900">{lastReceipt.orderCode}</span>
              </div>
              <div className="flex justify-between text-slate-600">
                <span>Guest</span>
                <span className="font-medium text-slate-900">{lastReceipt.guestName}</span>
              </div>
              <div className="flex justify-between text-slate-600">
                <span>Method</span>
                <span className="font-medium text-slate-900">
                  {lastReceipt.paymentMethod}
                  {lastReceipt.bandCode ? ` (${lastReceipt.bandCode})` : ''}
                </span>
              </div>

              {lastReceipt.coinsDeducted && lastReceipt.coinsDeducted > 0 && (
                <div className="rounded-lg bg-[#F8FAFC] border border-[#EEF2F6] p-2.5 space-y-1">
                  <div className="flex justify-between text-[#475569]">
                    <span>NFC Coins Deducted</span>
                    <span className="font-bold text-[#C2410C]">
                      -{lastReceipt.coinsDeducted.toLocaleString()} Coins
                    </span>
                  </div>
                  {typeof lastReceipt.bandBalanceAfter === 'number' && (
                    <div className="flex justify-between text-[#475569]">
                      <span>Remaining Band Balance</span>
                      <span className="font-bold text-emerald-700">
                        {lastReceipt.bandBalanceAfter.toLocaleString()} Coins (
                        {formatAccountingPrice(lastReceipt.bandBalanceAfter * NFC_COIN_VALUE_IDR, currency)})
                      </span>
                    </div>
                  )}
                  {lastReceipt.attachedToursCount && lastReceipt.attachedToursCount > 0 ? (
                    <p className="text-[11px] text-emerald-700 font-medium pt-1">
                      Added {lastReceipt.attachedToursCount} redeemable pass(es) directly to guest&apos;s wristband.
                    </p>
                  ) : null}
                </div>
              )}

              <div className="border-t border-b border-slate-200 py-2.5 space-y-1.5">
                {lastReceipt.items.map((c) => (
                  <div key={c.product.id} className="flex justify-between gap-2">
                    <span className="text-slate-700 truncate">
                      {c.qty}x {c.product.name}
                    </span>
                    <span className="font-medium text-slate-900 shrink-0">
                      {formatAccountingPrice(c.product.priceIDR * c.qty, currency)}
                    </span>
                  </div>
                ))}
              </div>

              <div className="flex justify-between text-sm font-bold text-slate-900 pt-1">
                <span>Total Paid</span>
                <span>{formatAccountingPrice(lastReceipt.totalIDR, currency)}</span>
              </div>
            </div>

            <div className="px-5 py-3 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => window.print()}
                className="px-3.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-xs font-medium cursor-pointer"
              >
                Print Receipt
              </button>
              <button
                type="button"
                onClick={() => setLastReceipt(null)}
                className="px-4 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium cursor-pointer"
              >
                New Sale
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
