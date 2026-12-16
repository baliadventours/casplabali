import React, { useState, useEffect, useMemo } from 'react';
import { db, auth, handleFirestoreError, OperationType } from '../../lib/firebase';
import { collection, addDoc, query, where, getDocs, serverTimestamp } from 'firebase/firestore';
import { Tour, Booking, BookedLineItem, AgentProfile, CommissionType } from '../../types';
import * as Icons from 'lucide-react';
import { cn, formatPrice } from '../../lib/utils';
import { extractBookingFromEmail, ExtractedBooking } from '../../services/geminiService';
import {
  issueRfidAndSyncBookingToLedger,
  normalizeBookingSourceLabel,
  resolveCustomerIdFromBooking,
  deductInventoryForBooking,
  BookingSourceChannel,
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
import { COUNTRIES } from '../../constants';
import RfidHardwareWriterModal from './RfidHardwareWriterModal';
import EntitySearchCombobox from './EntitySearchCombobox';
import {
  BookingPaymentStatus,
  ensureBookingInvoice,
  inferPaymentTermType,
  isInvoicePaymentMethod,
  isOtaSettlementPaymentMethod,
  PAYMENT_STATUS_OPTIONS,
} from '../../lib/bookingPayment';
import { useOtaChannels } from '../../lib/otaChannels';

interface OtaImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
  tours: Tour[];
  commSettings?: any;
}

interface CatalogItem {
  id: string;
  title: string;
  category: 'tour' | 'activity' | 'meal' | 'rental' | 'merchandise';
  price: number;
}

export default function OtaImportModal({
  isOpen,
  onClose,
  onSuccess,
  tours,
  commSettings,
}: OtaImportModalProps) {
  const [activeTab, setActiveTab] = useState<'ai' | 'quick'>('ai');
  const [emailText, setEmailText] = useState('');
  const [isExtracting, setIsExtracting] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [createdBookingForRfid, setCreatedBookingForRfid] = useState<Booking | null>(null);
  const [isHardwareWriterOpen, setIsHardwareWriterOpen] = useState(false);

  // Live Firestore Catalog & Agents
  const [allCatalogItems, setAllCatalogItems] = useState<CatalogItem[]>([]);
  const [savedAgents, setSavedAgents] = useState<AgentProfile[]>([]);
  const [crmContacts, setCrmContacts] = useState<any[]>([]);
  const [existingBookings, setExistingBookings] = useState<Booking[]>([]);
  const { tiers: commissionTiers } = useCommissionTiers();
  const { activeChannels: otaChannelsList } = useOtaChannels();

  // Customer & Booking State
  const [customerId, setCustomerId] = useState<string>(() => `CUS-${Math.floor(100000 + Math.random() * 900000)}`);
  const [formData, setFormData] = useState<Partial<ExtractedBooking>>({
    customerName: '',
    customerEmail: '',
    customerPhone: '',
    customerCountry: 'Australia',
    tourTitle: '',
    date: new Date().toISOString().split('T')[0],
    adults: 2,
    children: 0,
    totalAmount: 0,
    currency: 'USD',
    source: 'OTA - Viator',
    bookingReference: '',
    specialRequirements: '',
  });

  const [selectedTourId, setSelectedTourId] = useState('');
  const [selectedPackageName, setSelectedPackageName] = useState('Standard');
  const [matchedItems, setMatchedItems] = useState<BookedLineItem[]>([]);
  const [sourceMode, setSourceMode] = useState<'ota' | 'agent' | 'walkin' | 'direct'>('ota');
  const [otaChannel, setOtaChannel] = useState<BookingSourceChannel>('OTA - Viator');
  const [selectedAgentId, setSelectedAgentId] = useState<string>('');
  const [showQuickAddAgent, setShowQuickAddAgent] = useState(false);
  const [newAgentName, setNewAgentName] = useState('');
  const [newAgentAgency, setNewAgentAgency] = useState('');
  const [newAgentPhone, setNewAgentPhone] = useState('');
  const [newAgentComm, setNewAgentComm] = useState<number>(15);

  const [commissionType, setCommissionType] = useState<CommissionType>('percentage');
  const [commissionRate, setCommissionRate] = useState<number>(20);
  const [fixedPerProductAmount, setFixedPerProductAmount] = useState<number>(100000);
  const [customCommissionAmount, setCustomCommissionAmount] = useState<number | null>(null);
  const [manualCommissionAmount, setManualCommissionAmount] = useState<number>(0);
  const [needsPickup, setNeedsPickup] = useState(false);
  const [pickupLocation, setPickupLocation] = useState('');
  const [timeSlot, setTimeSlot] = useState('09:00 AM');
  const [paymentMethod, setPaymentMethod] = useState<string>('OTA Settlement');
  const [paymentStatus, setPaymentStatus] = useState<BookingPaymentStatus>('pending_ota_payout');

  // Load live catalog items, agents, and CRM contacts
  useEffect(() => {
    if (!isOpen) return;
    let isMounted = true;
    const loadLiveResources = async () => {
      try {
        const [actSnap, mealSnap, rentSnap, merchSnap, agentsSnap, usersSnap, crmSnap, bookingsSnap] =
          await Promise.all([
            getDocs(collection(db, 'activities')).catch(() => null),
            getDocs(collection(db, 'meals')).catch(() => null),
            getDocs(collection(db, 'rentals')).catch(() => null),
            getDocs(collection(db, 'merchandise')).catch(() => null),
            getDocs(collection(db, 'agents')).catch(() => null),
            getDocs(collection(db, 'users')).catch(() => null),
            getDocs(collection(db, 'crm_contacts')).catch(() => null),
            getDocs(collection(db, 'bookings')).catch(() => null),
          ]);

        if (!isMounted) return;

        const catalog: CatalogItem[] = [];
        tours.forEach((t) => {
          catalog.push({
            id: t.id,
            title: t.title,
            category: 'tour',
            price: Number(t.regularPrice || 50),
          });
        });
        actSnap?.forEach((d) => {
          const data = d.data();
          catalog.push({
            id: d.id,
            title: data.title || data.name || 'Activity',
            category: 'activity',
            price: Number(data.regularPrice || data.price || 35),
          });
        });
        mealSnap?.forEach((d) => {
          const data = d.data();
          catalog.push({
            id: d.id,
            title: data.title || data.name || 'Meal',
            category: 'meal',
            price: Number(data.regularPrice || data.price || 15),
          });
        });
        rentSnap?.forEach((d) => {
          const data = d.data();
          catalog.push({
            id: d.id,
            title: data.title || data.name || 'Rental',
            category: 'rental',
            price: Number(data.regularPrice || data.price || 20),
          });
        });
        merchSnap?.forEach((d) => {
          const data = d.data();
          catalog.push({
            id: d.id,
            title: data.title || data.name || 'Merchandise',
            category: 'merchandise',
            price: Number(data.regularPrice || data.price || 15),
          });
        });
        setAllCatalogItems(catalog);

        const agentMap = new Map<string, AgentProfile>();
        agentsSnap?.forEach((d) => {
          const data = d.data();
          agentMap.set(d.id, {
            id: d.id,
            name: data.name || data.displayName || 'Agent',
            agencyName: data.agencyName || data.companyName || '',
            phone: data.phone || data.whatsapp || '',
            email: data.email || '',
            commissionType: data.commissionType || 'percentage',
            commissionRate: Number(data.commissionRate ?? 15),
            fixedCommissionPerProductIDR: Number(data.fixedCommissionPerProductIDR ?? 100000),
            customCommissionIDR: Number(data.customCommissionIDR ?? 0),
            tierMode: data.tierMode || 'auto',
            tierId: data.tierId || undefined,
            tierName: data.tierName || undefined,
            status: 'active',
          });
        });
        usersSnap?.forEach((d) => {
          const data = d.data();
          if (data.role === 'agent' && !agentMap.has(d.id)) {
            agentMap.set(d.id, {
              id: d.id,
              name: data.displayName || data.name || 'Agent',
              agencyName: data.companyName || '',
              phone: data.whatsapp || data.phone || '',
              email: data.email || '',
              commissionType: data.commissionType || 'percentage',
              commissionRate: Number(data.commissionRate ?? 15),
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
        crmSnap?.forEach((d) => contacts.push({ id: d.id, ...d.data() }));
        setCrmContacts(contacts);

        const loadedBookings: Booking[] = [];
        bookingsSnap?.forEach((d) => loadedBookings.push({ id: d.id, ...(d.data() as any) } as Booking));
        setExistingBookings(loadedBookings);
      } catch (err) {
        console.warn('[OtaImportModal] Error loading live collections:', err);
      }
    };
    loadLiveResources();
    return () => {
      isMounted = false;
    };
  }, [isOpen, tours]);

  useEffect(() => {
    if (!selectedTourId && tours.length > 0) {
      setSelectedTourId(tours[0].id);
      setSelectedPackageName(tours[0].packages?.[0]?.name || 'Standard');
    }
  }, [tours, selectedTourId]);

  const currentTour = useMemo(
    () => tours.find((t) => t.id === selectedTourId) || tours[0] || null,
    [tours, selectedTourId]
  );

  const lockedReferral = useMemo(
    () =>
      resolveLockedGuestReferral(
        {
          customerId,
          email: formData.customerEmail,
          phone: formData.customerPhone,
          fullName: formData.customerName,
        },
        existingBookings,
        crmContacts
      ),
    [customerId, formData.customerEmail, formData.customerPhone, formData.customerName, existingBookings, crmContacts]
  );

  const availableAgents = useMemo(() => {
    if (!lockedReferral) return savedAgents;
    const exists = savedAgents.some(
      (a) =>
        (lockedReferral.agentId && a.id === lockedReferral.agentId) ||
        a.name.trim().toLowerCase() === lockedReferral.agentName.trim().toLowerCase()
    );
    if (exists) return savedAgents;
    return [
      {
        id: lockedReferral.agentId || `locked_${lockedReferral.agentName.toLowerCase().replace(/\s+/g, '_')}`,
        name: lockedReferral.agentName,
        agencyName: lockedReferral.agentAgencyName || '',
        commissionType: 'percentage' as CommissionType,
        commissionRate: 15,
        fixedCommissionPerProductIDR: 100000,
        tierMode: 'auto' as const,
        status: 'active' as const,
      },
      ...savedAgents,
    ];
  }, [savedAgents, lockedReferral]);

  useEffect(() => {
    if (!lockedReferral) return;
    setSourceMode('agent');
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

  const selectedAgent = useMemo(
    () => availableAgents.find((a) => a.id === selectedAgentId) || null,
    [availableAgents, selectedAgentId]
  );

  const activeAgentTier = useMemo(() => {
    if (!selectedAgent) return null;
    const perf = computeAgentPerformance(selectedAgent, existingBookings);
    return resolveAgentTier(selectedAgent, perf, commissionTiers);
  }, [selectedAgent, existingBookings, commissionTiers]);

  // Fuzzy match extracted item against live catalog
  const matchCatalogItem = (rawTitle: string, preferredCategory?: string): CatalogItem | null => {
    if (!rawTitle) return null;
    const q = rawTitle.toLowerCase().trim();
    const byExactOrSub = allCatalogItems.find(
      (item) =>
        (!preferredCategory || item.category === preferredCategory) &&
        (item.title.toLowerCase().includes(q) || q.includes(item.title.toLowerCase()))
    );
    if (byExactOrSub) return byExactOrSub;

    // Word token overlap
    const words = q.split(/\s+/).filter((w) => w.length > 2);
    let best: CatalogItem | null = null;
    let bestScore = 0;
    for (const item of allCatalogItems) {
      const targetLower = item.title.toLowerCase();
      let score = 0;
      for (const w of words) {
        if (targetLower.includes(w)) score++;
      }
      if (score > bestScore) {
        bestScore = score;
        best = item;
      }
    }
    return bestScore > 0 ? best : null;
  };

  // Heuristic parser fallback if AI endpoint fails
  function parseVoucherTextFallback(text: string): Partial<ExtractedBooking> {
    const res: Partial<ExtractedBooking> = {
      customerName: '',
      customerEmail: '',
      customerPhone: '',
      customerCountry: 'Australia',
      tourTitle: '',
      date: new Date().toISOString().split('T')[0],
      adults: 2,
      children: 0,
      totalAmount: 0,
      currency: 'USD',
      source: 'OTA - Viator',
      bookingReference: `REF-${Date.now().toString().slice(-6)}`,
      items: [],
    };

    const lines = text.split('\n');
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (/reference|booking ref|voucher code|booking id/i.test(line)) {
        const parts = line.split(/[:#]/);
        if (parts[1]) res.bookingReference = parts[1].trim();
      } else if (/traveler|customer|guest name|lead|client/i.test(line)) {
        const parts = line.split(/[:]/);
        if (parts[1]) res.customerName = parts[1].trim();
      } else if (/phone|whatsapp|tel|mobile/i.test(line)) {
        const parts = line.split(/[:]/);
        if (parts[1]) res.customerPhone = parts[1].trim();
      } else if (/email/i.test(line)) {
        const parts = line.split(/[:]/);
        if (parts[1]) res.customerEmail = parts[1].trim();
      } else if (/country|nationality/i.test(line)) {
        const parts = line.split(/[:]/);
        if (parts[1]) res.customerCountry = parts[1].trim();
      } else if (/agent|agency|referred by/i.test(line)) {
        const parts = line.split(/[:]/);
        if (parts[1]) res.agentName = parts[1].trim();
      } else if (/activity|tour|product/i.test(line)) {
        const parts = line.split(/[:]/);
        if (parts[1]) res.tourTitle = parts[1].trim();
      } else if (/date|tour date/i.test(line)) {
        const match = line.match(/\d{4}-\d{2}-\d{2}/);
        if (match) res.date = match[0];
      } else if (/adult/i.test(line)) {
        const match = line.match(/(\d+)\s*adult/i);
        if (match) res.adults = parseInt(match[1]);
      } else if (/child/i.test(line)) {
        const match = line.match(/(\d+)\s*child/i);
        if (match) res.children = parseInt(match[1]);
      } else if (/commission/i.test(line)) {
        const pctMatch = line.match(/(\d+(?:\.\d+)?)\s*%/);
        if (pctMatch) res.commissionPercent = parseFloat(pctMatch[1]);
        const amtMatch = line.match(/\$\s*(\d+(?:\.\d+)?)/);
        if (amtMatch) res.commissionAmount = parseFloat(amtMatch[1]);
      } else if (/gross|total amount|price/i.test(line)) {
        const match = line.match(/\$?(\d+(?:\.\d+)?)/);
        if (match) res.totalAmount = parseFloat(match[1]);
      }
    }

    if (/viator/i.test(text)) res.source = 'OTA - Viator';
    else if (/getyourguide|gyg/i.test(text)) res.source = 'OTA - GetYourGuide';
    else if (/klook/i.test(text)) res.source = 'OTA - Klook';
    else if (/trip\.com|tripcom/i.test(text)) res.source = 'OTA - Trip.com';
    else if (/airbnb/i.test(text)) res.source = 'OTA - Airbnb';
    else if (/traveloka/i.test(text)) res.source = 'OTA - Traveloka';
    else if (/walk-in|walk in/i.test(text)) {
      res.source = 'Walk-In / Offline';
      res.isWalkIn = true;
    } else if (res.agentName || /agent/i.test(text)) {
      res.source = 'Agent - Email';
    }

    return res;
  }

  // Handle AI & Multi-Source Extraction + Matching
  const handleExtract = async () => {
    if (!emailText.trim()) return;
    setIsExtracting(true);
    setSuccessMessage(null);

    try {
      let extracted: Partial<ExtractedBooking>;
      try {
        extracted = await extractBookingFromEmail(emailText, commSettings?.geminiApiKey);
      } catch (err) {
        console.warn('AI extraction fell back to heuristic parser:', err);
        extracted = parseVoucherTextFallback(emailText);
      }

      setFormData((prev) => ({
        ...prev,
        ...extracted,
        date: extracted.date || prev.date || new Date().toISOString().split('T')[0],
        adults: extracted.adults || 2,
        children: extracted.children || 0,
      }));

      // Match or generate Customer ID (`CUS-XXXXXX`)
      const matchedContact = crmContacts.find(
        (c) =>
          (extracted.customerEmail &&
            c.email?.toLowerCase() === extracted.customerEmail.toLowerCase()) ||
          (extracted.customerPhone &&
            c.phone?.replace(/\D/g, '') === extracted.customerPhone.replace(/\D/g, ''))
      );
      if (matchedContact) {
        setCustomerId(matchedContact.customerId || matchedContact.id);
      } else {
        setCustomerId(
          resolveCustomerIdFromBooking({
            id: extracted.bookingReference || 'IMP',
            customerData: {
              fullName: extracted.customerName || 'Guest',
              email: extracted.customerEmail || '',
              phone: extracted.customerPhone || '',
            },
          })
        );
      }

      // Match Tour and multi-category items against live Firestore inventory
      const newBundled: BookedLineItem[] = [];
      const paxCount = Math.max(1, (extracted.adults || 1) + (extracted.children || 0));

      if (extracted.tourTitle) {
        const matchedTour = matchCatalogItem(extracted.tourTitle, 'tour');
        if (matchedTour) {
          setSelectedTourId(matchedTour.id);
          newBundled.push({
            id: `tour_${matchedTour.id}`,
            itemId: matchedTour.id,
            category: 'tour',
            title: matchedTour.title,
            packageName: extracted.packageName || 'Standard',
            quantity: paxCount,
            unitPrice: matchedTour.price,
            subtotal: matchedTour.price * paxCount,
          });
        }
      }

      if (Array.isArray(extracted.items)) {
        extracted.items.forEach((rawItem, idx) => {
          const matched = matchCatalogItem(rawItem.title, rawItem.category);
          const cat = matched?.category || rawItem.category || 'activity';
          const title = matched?.title || rawItem.title;
          // Avoid duplicating the primary tour
          if (newBundled.some((b) => b.title.toLowerCase() === title.toLowerCase())) return;
          const qty = rawItem.quantity || paxCount;
          const price = rawItem.unitPrice ?? matched?.price ?? 25;
          newBundled.push({
            id: `ext_${cat}_${idx}`,
            itemId: matched?.id || `custom_${idx}`,
            category: cat,
            title,
            quantity: qty,
            unitPrice: price,
            subtotal: price * qty,
          });
        });
      }

      if (newBundled.length > 0) {
        setMatchedItems(newBundled);
        if (!extracted.totalAmount || extracted.totalAmount <= 0) {
          const sum = newBundled.reduce((acc, i) => acc + i.subtotal, 0);
          setFormData((p) => ({ ...p, totalAmount: sum }));
        }
      }

      // Match Agent vs Walk-In vs OTA Source
      const srcLower = (extracted.source || '').toLowerCase();
      if (extracted.isWalkIn || srcLower.includes('walk')) {
        setSourceMode('walkin');
        setOtaChannel('Walk-In / Offline');
        setCommissionRate(0);
        setCustomCommissionAmount(0);
      } else if (extracted.agentName || srcLower.includes('agent')) {
        setSourceMode('agent');
        setOtaChannel('Agent - Email');
        const matchedAg = savedAgents.find(
          (a) =>
            a.name.toLowerCase().includes((extracted.agentName || '').toLowerCase()) ||
            (a.agencyName || '').toLowerCase().includes((extracted.agentName || '').toLowerCase())
        );
        if (matchedAg) {
          setSelectedAgentId(matchedAg.id);
          setCommissionRate(extracted.commissionPercent ?? matchedAg.commissionRate ?? 15);
        } else if (extracted.agentName) {
          setNewAgentName(extracted.agentName);
          setNewAgentAgency(extracted.agentAgencyName || '');
          setShowQuickAddAgent(true);
          setCommissionRate(extracted.commissionPercent ?? 15);
        }
      } else {
        setSourceMode('ota');
        const matchedOta = otaChannelsList.find(
          (ch) =>
            srcLower.includes(ch.name.toLowerCase()) ||
            srcLower.includes(ch.id.toLowerCase())
        );
        if (matchedOta) {
          setOtaChannel(matchedOta.sourceLabel as BookingSourceChannel);
        } else if (srcLower.includes('viator')) setOtaChannel('OTA - Viator');
        else if (srcLower.includes('getyourguide') || srcLower.includes('gyg'))
          setOtaChannel('OTA - GetYourGuide');
        else if (srcLower.includes('klook')) setOtaChannel('OTA - Klook');
        else if (srcLower.includes('trip.com') || srcLower.includes('tripcom'))
          setOtaChannel('OTA - Trip.com');
        else if (srcLower.includes('airbnb')) setOtaChannel('OTA - Airbnb');
        else if (srcLower.includes('traveloka')) setOtaChannel('OTA - Traveloka');
        if (extracted.commissionPercent !== undefined && extracted.commissionPercent > 0) {
          setCommissionRate(extracted.commissionPercent);
        } else if (matchedOta) {
          setCommissionRate(matchedOta.defaultCommissionPct);
        }
      }

      if (extracted.commissionAmount !== undefined && extracted.commissionAmount > 0) {
        setCustomCommissionAmount(extracted.commissionAmount);
      } else {
        setCustomCommissionAmount(null);
      }

      if (extracted.specialRequirements) {
        setPickupLocation(extracted.specialRequirements);
        setNeedsPickup(true);
      }

      setActiveTab('quick');
    } catch (error: any) {
      console.error('Extraction error:', error);
    } finally {
      setIsExtracting(false);
    }
  };

  const handleQuickSaveAgent = async () => {
    if (!newAgentName.trim()) return;
    try {
      const payload = {
        name: newAgentName.trim(),
        agencyName: newAgentAgency.trim() || newAgentName.trim(),
        phone: newAgentPhone.trim(),
        email: '',
        commissionRate: Number(newAgentComm) || 15,
        status: 'active' as const,
        createdAt: new Date().toISOString(),
      };
      const docRef = await addDoc(collection(db, 'agents'), payload);
      const created: AgentProfile = { id: docRef.id, ...payload };
      setSavedAgents((prev) => [created, ...prev]);
      setSelectedAgentId(created.id);
      setCommissionRate(created.commissionRate || 15);
      setShowQuickAddAgent(false);
    } catch (err) {
      console.error('Failed saving quick agent:', err);
    }
  };

  // Financial & Commission Summary (supports all 4 commission types)
  const productUnitsCount = useMemo(
    () => countBookedProductUnits(matchedItems, Math.max(1, (formData.adults || 1) + (formData.children || 0))),
    [matchedItems, formData.adults, formData.children]
  );

  const financials = useMemo(() => {
    const gross = Number(formData.totalAmount || 0);
    const effectiveMode = lockedReferral ? 'agent' : sourceMode;
    const isWalkIn = effectiveMode === 'walkin';
    if (isWalkIn) {
      return {
        gross,
        commissionType: 'percentage' as CommissionType,
        commissionPercent: 0,
        commissionAmount: 0,
        netAmount: gross,
        productUnitsCount,
        fixedPerProductAmount: 0,
      };
    }

    if (effectiveMode === 'agent') {
      const calc = calculateCommissionBreakdown({
        commissionType,
        grossAmount: gross,
        productUnitsCount,
        percentageRate: commissionRate,
        fixedPerProductAmount,
        customCommissionAmount: customCommissionAmount ?? 0,
        manualCommissionAmount,
      });
      return { gross, ...calc };
    }

    const pct = Math.max(0, Math.min(100, commissionRate));
    const commAmt =
      customCommissionAmount !== null
        ? customCommissionAmount
        : Number(((gross * pct) / 100).toFixed(2));
    const effectivePct = gross > 0 ? Number(((commAmt / gross) * 100).toFixed(2)) : 0;
    const net = Math.max(0, Number((gross - commAmt).toFixed(2)));
    return {
      gross,
      commissionType: 'percentage' as CommissionType,
      commissionPercent: customCommissionAmount !== null ? effectivePct : pct,
      commissionAmount: commAmt,
      netAmount: net,
      productUnitsCount,
      fixedPerProductAmount: 0,
    };
  }, [
    formData.totalAmount,
    sourceMode,
    lockedReferral,
    commissionType,
    commissionRate,
    fixedPerProductAmount,
    customCommissionAmount,
    manualCommissionAmount,
    productUnitsCount,
  ]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setSuccessMessage(null);

    const selectedTour = tours.find((t) => t.id === selectedTourId) || tours[0];
    if (!selectedTour) {
      setErrorMessage('No tours available in catalog to match.');
      return;
    }

    setIsSubmitting(true);

    try {
      const voucherRef =
        formData.bookingReference?.trim() || `IMP-${Date.now().toString().slice(-6)}`;
      const finalCustomerId = customerId.trim() || `CUS-${Date.now().toString().slice(-6)}`;

      const matchedPkg = selectedTour.packages?.find((p) => p.name === selectedPackageName);
      const otaCheckpoints =
        Array.isArray(matchedPkg?.redeemableItems) && matchedPkg.redeemableItems.length > 0
          ? matchedPkg.redeemableItems
          : Array.isArray(selectedTour.redeemableItems) && selectedTour.redeemableItems.length > 0
          ? selectedTour.redeemableItems
          : undefined;

      const paxCount = Math.max(1, (formData.adults || 1) + (formData.children || 0));
      const finalBookedItems: BookedLineItem[] =
        matchedItems.length > 0
          ? matchedItems
          : [
              {
                id: `tour_${selectedTour.id}`,
                itemId: selectedTour.id,
                category: 'tour',
                title: selectedTour.title,
                packageName: selectedPackageName || 'Standard',
                quantity: paxCount,
                unitPrice: Number(((formData.totalAmount || 100) / paxCount).toFixed(2)),
                subtotal: Number(formData.totalAmount || 100),
                date: formData.date || new Date().toISOString().split('T')[0],
                timeSlot,
                ...(otaCheckpoints ? { redeemableItems: otaCheckpoints } : {}),
              },
            ];

      const effectiveMode = lockedReferral ? 'agent' : sourceMode;
      const isWalkIn = effectiveMode === 'walkin';
      const effectiveSourceLabel =
        effectiveMode === 'walkin'
          ? 'Walk-In / Offline'
          : effectiveMode === 'agent'
          ? lockedReferral
            ? 'Agent - Extra Booking (On Location)'
            : 'Agent - Email'
          : effectiveMode === 'direct'
          ? 'Direct Website'
          : otaChannel;

      const bookingData: Omit<Booking, 'id'> = {
        customerId: lockedReferral?.customerId || finalCustomerId,
        tourId: selectedTour.id,
        tourTitle: selectedTour.title,
        userId: auth.currentUser?.uid || 'admin-importer',
        supplierId: selectedTour.supplierId || '',
        supplierName: selectedTour.supplierName || '',
        customerData: {
          fullName: formData.customerName?.trim() || `Guest (${finalCustomerId})`,
          email: formData.customerEmail?.trim() || 'guest@casplabali.com',
          phone: formData.customerPhone?.trim() || '+62812345678',
          country: formData.customerCountry || 'Australia',
          nationality: formData.customerCountry || 'Australia',
          needsPickup: needsPickup || Boolean(pickupLocation.trim()),
          pickupAddress:
            needsPickup || pickupLocation.trim()
              ? pickupLocation.trim() || formData.specialRequirements || 'Pickup Requested (Address TBD)'
              : 'Meet at Pier / Beach Club',
          specialRequirements: formData.specialRequirements?.trim() || '',
        },
        date: formData.date || new Date().toISOString().split('T')[0],
        time: timeSlot,
        timeSlot: timeSlot,
        participants: {
          adults: Math.max(1, formData.adults || 1),
          children: Math.max(0, formData.children || 0),
        },
        packageName: selectedPackageName || selectedTour.packages?.[0]?.name || 'Standard',
        bookedItems: finalBookedItems,
        selectedAddOns: finalBookedItems
          .filter((i) => i.category !== 'tour')
          .map((i) => ({
            id: i.itemId,
            name: `[${i.category.toUpperCase()}] ${i.title}`,
            price: i.unitPrice,
            quantity: i.quantity,
          })),
        isWalkIn,
        agentId: lockedReferral
          ? lockedReferral.agentId || selectedAgent?.id || ''
          : effectiveMode === 'agent'
          ? selectedAgent?.id || ''
          : '',
        agentName: lockedReferral
          ? lockedReferral.agentName
          : effectiveMode === 'agent'
          ? selectedAgent?.name || newAgentName || 'Partner Agent'
          : isWalkIn
          ? ''
          : normalizeBookingSourceLabel(effectiveSourceLabel, effectiveSourceLabel),
        agentAgencyName: lockedReferral
          ? lockedReferral.agentAgencyName || selectedAgent?.agencyName || ''
          : effectiveMode === 'agent'
          ? selectedAgent?.agencyName || ''
          : '',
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
        totalAmount: financials.gross,
        merchantFee: financials.commissionAmount,
        supplierEarnings: financials.netAmount,
        status: 'confirmed',
        paymentMethod,
        paymentStatus,
        paymentTermType: inferPaymentTermType(paymentMethod, effectiveSourceLabel),
        paidAmount: paymentStatus === 'paid' ? financials.netAmount : 0,
        paymentId: voucherRef,
        bookingSource: normalizeBookingSourceLabel(effectiveSourceLabel, effectiveSourceLabel),
        redeemed: false,
        redeemedBands: [],
        noShowRecognizedBands: [],
        redeemedAmount: 0,
        redeemedNetAmount: 0,
        pendingRevenueAmount: financials.gross,
        revenueStatus: 'pending_revenue',
        accountingSynced: false,
        internalNotes: `Extracted & Matched (${effectiveSourceLabel}) | Ref: ${voucherRef} | Gross: $${financials.gross.toFixed(
          2
        )} | Comm (${financials.commissionPercent}%): $${financials.commissionAmount.toFixed(
          2
        )} | Net: $${financials.netAmount.toFixed(2)}`,
        logs: [
          {
            timestamp: new Date().toISOString(),
            type: 'system',
            message: `Extracted & Matched Booking (${voucherRef}) | Customer ID: ${finalCustomerId} | Net Payout: $${financials.netAmount.toFixed(
              2
            )} (${financials.commissionPercent}% commission) | Payment: ${paymentMethod}`,
            userName: auth.currentUser?.displayName || 'Multi-Source Importer',
          },
        ],
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };

      const docRef = await addDoc(collection(db, 'bookings'), bookingData);
      const fullBooking: Booking = { id: docRef.id, ...bookingData };

      if (isInvoicePaymentMethod(paymentMethod) || paymentStatus === 'invoiced') {
        await ensureBookingInvoice(fullBooking, {
          postArJournal: paymentStatus === 'invoiced',
          markSent: paymentStatus === 'invoiced',
          createdBy: auth.currentUser?.email || 'Multi-Source Importer',
        }).catch(() => {});
      }

      await deductInventoryForBooking(fullBooking).catch(() => {});
      const rfidResult = await issueRfidAndSyncBookingToLedger(fullBooking);

      setCreatedBookingForRfid({
        ...fullBooking,
        rfidUid: rfidResult.rfidUid,
        customerId: rfidResult.customerId,
      });

      setSuccessMessage(
        `Booking Imported & Matched! Assigned Customer ID ${rfidResult.customerId}, RFID ${rfidResult.rfidUid} (${rfidResult.entitlements.length} entitlements), and posted Gross $${financials.gross.toFixed(2)} / Commission $${financials.commissionAmount.toFixed(2)} / Net $${financials.netAmount.toFixed(2)} to Double-Entry Accounting.`
      );
      onSuccess();
    } catch (err: any) {
      console.error('Error importing booking:', err);
      setErrorMessage(
        err instanceof Error
          ? `Failed to create booking: ${err.message}`
          : 'Failed to create booking. Please check your connection and try again.'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center p-3 md:p-5 overflow-y-auto">
      <div
        className="fixed inset-0 bg-slate-950/60 backdrop-blur-xs transition-opacity"
        onClick={onClose}
      />

      <div className="relative bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-4xl max-h-[93vh] flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-150">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between bg-white text-slate-900">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-brand-soft border border-brand-border text-primary flex items-center justify-center">
              <Icons.DownloadCloud className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-base font-bold tracking-tight flex items-center gap-2 text-slate-900">
                Extract &amp; Match Multi-Source Booking
                <span className="text-[11px] font-mono font-semibold px-2 py-0.5 rounded bg-brand-soft text-primary-hover border border-brand-border">
                  OTA · Agent · WhatsApp · Walk-In
                </span>
              </h3>
              <p className="text-xs text-slate-500">
                Extract customer details, match live Tours/Activities/Meals/Rentals, attribute Agent Commission, and sync to Accounting + RFID.
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-800 hover:bg-slate-100 transition-colors cursor-pointer"
          >
            <Icons.X className="h-5 w-5" />
          </button>
        </div>

        {/* Tab Switcher */}
        <div className="flex border-b border-slate-200 bg-slate-50 p-2 gap-2">
          <button
            type="button"
            onClick={() => setActiveTab('ai')}
            className={cn(
              'flex-1 flex items-center justify-center gap-2 py-2 rounded-lg text-xs font-semibold transition-all cursor-pointer',
              activeTab === 'ai'
                ? 'bg-white text-primary shadow-2xs border border-slate-200'
                : 'text-slate-600 hover:text-slate-900'
            )}
          >
            <Icons.Sparkles className="h-4 w-4 text-primary" />
            <span>1. Paste Voucher / Email / Agent Message</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('quick')}
            className={cn(
              'flex-1 flex items-center justify-center gap-2 py-2 rounded-lg text-xs font-semibold transition-all cursor-pointer',
              activeTab === 'quick'
                ? 'bg-white text-primary shadow-2xs border border-slate-200'
                : 'text-slate-600 hover:text-slate-900'
            )}
          >
            <Icons.CheckSquare className="h-4 w-4 text-emerald-600" />
            <span>2. Review Matched Inventory, Agent Commission &amp; Save</span>
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto flex-1 space-y-5 text-xs">
          {successMessage && (
            <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-300 text-emerald-950 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <Icons.CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0 mt-0.5" />
                <div>
                  <div className="font-black">Booking Extracted, Matched & Synced!</div>
                  <div className="text-[11px] text-emerald-800 mt-0.5">{successMessage}</div>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {createdBookingForRfid && (
                  <button
                    type="button"
                    onClick={() => setIsHardwareWriterOpen(true)}
                    className="px-3.5 py-2 rounded-lg bg-primary hover:bg-primary-hover text-white font-semibold flex items-center gap-1.5 cursor-pointer"
                  >
                    <Icons.Radio className="h-3.5 w-3.5" />
                    <span>Write Physical RFID</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={onClose}
                  className="px-3.5 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-semibold cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          )}

          {activeTab === 'ai' && (
            <div className="space-y-4">
              <div className="bg-brand-soft p-4 rounded-xl border border-brand-border text-slate-900">
                <span className="font-bold block text-sm mb-1 text-primary-hover">
                  Paste OTA Voucher, Agent Booking Email, or WhatsApp Reservation Text
                </span>
                <p className="text-slate-700 text-xs">
                  Automatically extracts Customer Name, Email, Country, Phone, Referring Agent (or Walk-In), Commission % &amp; Net Amount, and matches booked Tours, Activities, Meals, and Rentals against your live Firestore database.
                </p>
              </div>

              <textarea
                rows={9}
                value={emailText}
                onChange={(e) => setEmailText(e.target.value)}
                placeholder="Paste raw OTA confirmation email, travel agent voucher, or WhatsApp booking message here..."
                className="w-full bg-white border border-slate-200 rounded-xl p-4 text-xs font-mono text-slate-800 outline-none focus:border-primary"
              />

              <div className="flex items-center justify-between">
                <span className="text-xs text-slate-400 font-mono">
                  {emailText.length} characters
                </span>
                <button
                  type="button"
                  onClick={handleExtract}
                  disabled={!emailText.trim() || isExtracting}
                  className="px-5 py-2.5 rounded-lg bg-primary hover:bg-primary-hover text-white text-xs font-semibold shadow-2xs flex items-center gap-2 cursor-pointer disabled:opacity-50"
                >
                  {isExtracting ? (
                    <>
                      <Icons.Loader2 className="h-4 w-4 animate-spin" />
                      <span>Extracting &amp; Matching Live Inventory...</span>
                    </>
                  ) : (
                    <>
                      <Icons.Sparkles className="h-4 w-4" />
                      <span>Extract &amp; Match Booking</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          )}

          {activeTab === 'quick' && (
            <form onSubmit={handleSubmit} className="space-y-4">
              {/* Source & Agent Attribution */}
              <div className="bg-slate-50 p-4 rounded-xl border border-slate-200 space-y-3">
                {lockedReferral && (
                  <div className="p-2.5 rounded-lg bg-slate-900 text-white flex items-center gap-2 text-xs">
                    <Icons.Lock className="h-3.5 w-3.5 shrink-0" />
                    <span>
                      Referral Locked to <strong>{lockedReferral.agentName}</strong> — Existing agent-referred guest cannot be reassigned or removed.
                    </span>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold uppercase tracking-wider text-slate-700 text-[11px]">
                    1. Source Attribution &amp; Customer ID ({customerId})
                  </span>
                  <div className="flex items-center gap-1 bg-white p-1 rounded-lg border border-slate-200">
                    {(
                      [
                        { id: 'ota', label: 'OTA Voucher' },
                        { id: 'agent', label: 'Referred by Agent' },
                        { id: 'walkin', label: 'Walk-In (No Agent)' },
                        { id: 'direct', label: 'Direct Website' },
                      ] as const
                    ).map((m) => {
                      const isLockedOut = Boolean(lockedReferral && m.id !== 'agent');
                      return (
                        <button
                          key={m.id}
                          type="button"
                          disabled={isLockedOut}
                          onClick={() => {
                            if (isLockedOut) return;
                            setSourceMode(m.id);
                            if (m.id === 'walkin') {
                              setCommissionRate(0);
                              setCustomCommissionAmount(0);
                              setPaymentMethod('Cash');
                              setPaymentStatus('paid');
                            } else if (m.id === 'direct') {
                              setCommissionRate(0);
                              setCustomCommissionAmount(0);
                              setPaymentMethod('Bank Transfer (BCA)');
                              setPaymentStatus('paid');
                            } else if (m.id === 'agent') {
                              setCommissionRate(activeAgentTier?.percentageRate ?? selectedAgent?.commissionRate ?? 15);
                              setCustomCommissionAmount(null);
                              setPaymentMethod('Invoiced (Credit)');
                              setPaymentStatus('pending');
                            } else if (m.id === 'ota') {
                              setPaymentMethod('OTA Settlement');
                              setPaymentStatus('pending_ota_payout');
                            }
                          }}
                          className={cn(
                            'px-2.5 py-1 rounded-md text-xs font-semibold transition-colors',
                            sourceMode === m.id
                              ? 'bg-slate-900 text-white'
                              : isLockedOut
                              ? 'text-slate-300 cursor-not-allowed'
                              : 'text-slate-600 hover:bg-slate-100 cursor-pointer'
                          )}
                        >
                          {m.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {sourceMode === 'ota' && !lockedReferral && (
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    {otaChannelsList.map((ch) => (
                      <button
                        key={ch.id}
                        type="button"
                        onClick={() => {
                          setOtaChannel(ch.sourceLabel as BookingSourceChannel);
                          setCommissionRate(ch.defaultCommissionPct);
                          setCustomCommissionAmount(null);
                        }}
                        className={cn(
                          'p-2.5 rounded-lg border text-left font-semibold cursor-pointer transition-colors',
                          otaChannel === ch.sourceLabel
                            ? 'bg-slate-900 text-white border-slate-900'
                            : 'bg-white text-slate-700 border-slate-200 hover:border-slate-300'
                        )}
                      >
                        <div className="truncate">{ch.name}</div>
                        <div className="text-[11px] opacity-85">{ch.defaultCommissionPct}% Comm</div>
                      </button>
                    ))}
                  </div>
                )}

                {sourceMode === 'agent' && (
                  <div className="space-y-2.5">
                    <div className="flex items-center gap-2">
                      <div className="flex-1 min-w-0">
                        <EntitySearchCombobox
                          size="sm"
                          clearable={!lockedReferral}
                          disabled={Boolean(lockedReferral)}
                          value={selectedAgentId}
                          placeholder="Search existing agent or agency..."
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
                            const id = opt?.id || '';
                            setSelectedAgentId(id);
                            const ag = availableAgents.find((a) => a.id === id);
                            if (ag) {
                              setCommissionType(ag.commissionType || 'percentage');
                              setCommissionRate(ag.commissionRate ?? 15);
                              setFixedPerProductAmount(ag.fixedCommissionPerProductIDR ?? 100000);
                              setCustomCommissionAmount(ag.customCommissionIDR ?? null);
                            }
                          }}
                        />
                      </div>
                      {!lockedReferral && (
                        <button
                          type="button"
                          onClick={() => setShowQuickAddAgent(!showQuickAddAgent)}
                          className="px-3 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white font-semibold cursor-pointer"
                        >
                          + Quick-Add Agent
                        </button>
                      )}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <select
                        value={commissionType}
                        onChange={(e) => setCommissionType(e.target.value as CommissionType)}
                        className="bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-900"
                      >
                        <option value="percentage">Percentage (%)</option>
                        <option value="fixed_per_product">Fixed per Product</option>
                        <option value="custom">Custom Commission</option>
                        <option value="manual">Manual Entry</option>
                      </select>

                      {commissionType === 'percentage' && (
                        <input
                          type="number"
                          min={0}
                          max={100}
                          value={commissionRate}
                          onChange={(e) => setCommissionRate(Math.max(0, Math.min(100, Number(e.target.value) || 0)))}
                          placeholder="Rate %"
                          className="bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 font-mono text-xs"
                        />
                      )}
                      {commissionType === 'fixed_per_product' && (
                        <input
                          type="number"
                          min={0}
                          step={5000}
                          value={fixedPerProductAmount}
                          onChange={(e) => setFixedPerProductAmount(Math.max(0, Number(e.target.value) || 0))}
                          placeholder="Per product amount"
                          className="bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 font-mono text-xs"
                        />
                      )}
                      {commissionType === 'custom' && (
                        <input
                          type="number"
                          min={0}
                          step={5000}
                          value={customCommissionAmount ?? 0}
                          onChange={(e) => setCustomCommissionAmount(Math.max(0, Number(e.target.value) || 0))}
                          placeholder="Custom amount"
                          className="bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 font-mono text-xs"
                        />
                      )}
                      {commissionType === 'manual' && (
                        <input
                          type="number"
                          min={0}
                          step={5000}
                          value={manualCommissionAmount}
                          onChange={(e) => setManualCommissionAmount(Math.max(0, Number(e.target.value) || 0))}
                          placeholder="Manual amount"
                          className="bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 font-mono text-xs"
                        />
                      )}

                      <div className="bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-[11px] flex items-center justify-between text-slate-700 tabular-nums">
                        <span>{COMMISSION_TYPE_LABELS[commissionType]}</span>
                        <span className="font-semibold text-slate-900">
                          {formatPrice(financials.commissionAmount)}
                        </span>
                      </div>
                    </div>

                    {showQuickAddAgent && (
                      <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 p-2.5 bg-white rounded-lg border border-brand-border">
                        <input
                          type="text"
                          placeholder="Agent Name *"
                          value={newAgentName}
                          onChange={(e) => setNewAgentName(e.target.value)}
                          className="px-2.5 py-1.5 border border-slate-200 rounded-lg font-semibold"
                        />
                        <input
                          type="text"
                          placeholder="Agency Name"
                          value={newAgentAgency}
                          onChange={(e) => setNewAgentAgency(e.target.value)}
                          className="px-2.5 py-1.5 border border-slate-200 rounded-lg"
                        />
                        <input
                          type="number"
                          placeholder="Comm %"
                          value={newAgentComm}
                          onChange={(e) => setNewAgentComm(Number(e.target.value))}
                          className="px-2.5 py-1.5 border border-slate-200 rounded-lg font-mono"
                        />
                        <button
                          type="button"
                          onClick={handleQuickSaveAgent}
                          className="px-3 py-1.5 rounded-lg bg-primary hover:bg-primary-hover text-white font-semibold cursor-pointer"
                        >
                          Save Agent
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Search & Load Existing Customer */}
              {(crmContacts.length > 0 || existingBookings.length > 0) && (
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-slate-700 shrink-0">
                    Load Existing Customer
                  </span>
                  <div className="w-full sm:w-80">
                    <EntitySearchCombobox
                      size="xs"
                      placeholder="Search guest by name, phone, email, or CUS-ID..."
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
                            keywords: `${cid} ${name} ${c.phone || ''} ${c.email || ''}`,
                            data: {
                              customerId: cid,
                              customerName: name,
                              customerPhone: c.phone || c.guestPhone || c.whatsapp || '',
                              customerEmail: c.email || c.guestEmail || '',
                              customerCountry: c.country || c.nationality || '',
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
                              keywords: `${cid} ${name} ${b.customerData?.phone || ''} ${b.customerData?.email || ''}`,
                              data: {
                                customerId: cid,
                                customerName: name,
                                customerPhone: b.customerData?.phone || '',
                                customerEmail: b.customerData?.email || '',
                                customerCountry: b.customerData?.country || b.customerData?.nationality || '',
                              },
                            });
                          }
                        });
                        return Array.from(map.values());
                      })()}
                      onSelect={(opt) => {
                        if (!opt?.data) return;
                        const d = opt.data;
                        if (d.customerId) setCustomerId(d.customerId.toUpperCase());
                        setFormData((p) => ({
                          ...p,
                          customerName: d.customerName || p.customerName,
                          customerPhone: d.customerPhone || p.customerPhone,
                          customerEmail: d.customerEmail || p.customerEmail,
                          customerCountry: d.customerCountry || p.customerCountry,
                        }));
                      }}
                    />
                  </div>
                </div>
              )}

              {/* Customer & Matched Tour Fields */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <span className="text-[11px] font-semibold text-slate-600 block mb-1">Customer ID *</span>
                  <input
                    type="text"
                    value={customerId}
                    onChange={(e) => setCustomerId(e.target.value.toUpperCase())}
                    className="w-full bg-brand-soft/60 border border-brand-border rounded-lg px-3 py-2 font-mono font-bold text-primary-hover"
                  />
                </div>
                <div>
                  <span className="text-[11px] font-bold text-slate-600 block mb-1">Booking / Voucher Ref</span>
                  <input
                    type="text"
                    value={formData.bookingReference || ''}
                    onChange={(e) => setFormData((p) => ({ ...p, bookingReference: e.target.value }))}
                    className="w-full bg-white border border-slate-300 rounded-xl px-3 py-2 font-mono font-bold"
                  />
                </div>
                <div>
                  <span className="text-[11px] font-bold text-slate-600 block mb-1">Activity Date *</span>
                  <input
                    type="date"
                    value={formData.date || ''}
                    onChange={(e) => setFormData((p) => ({ ...p, date: e.target.value }))}
                    className="w-full bg-white border border-slate-300 rounded-xl px-3 py-2 font-bold"
                  />
                </div>

                <div>
                  <span className="text-[11px] font-bold text-slate-600 block mb-1">Customer Full Name *</span>
                  <input
                    type="text"
                    value={formData.customerName || ''}
                    onChange={(e) => setFormData((p) => ({ ...p, customerName: e.target.value }))}
                    className="w-full bg-white border border-slate-300 rounded-xl px-3 py-2 font-bold"
                  />
                </div>
                <div>
                  <span className="text-[11px] font-bold text-slate-600 block mb-1">Phone / WhatsApp</span>
                  <input
                    type="tel"
                    value={formData.customerPhone || ''}
                    onChange={(e) => setFormData((p) => ({ ...p, customerPhone: e.target.value }))}
                    className="w-full bg-white border border-slate-300 rounded-xl px-3 py-2 font-mono font-bold"
                  />
                </div>
                <div>
                  <span className="text-[11px] font-bold text-slate-600 block mb-1">Country / Nationality</span>
                  <select
                    value={formData.customerCountry || 'Australia'}
                    onChange={(e) => setFormData((p) => ({ ...p, customerCountry: e.target.value }))}
                    className="w-full bg-white border border-slate-300 rounded-xl px-3 py-2 font-bold"
                  >
                    {COUNTRIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="sm:col-span-3 flex flex-col sm:flex-row sm:items-center gap-2.5 bg-slate-50 border border-slate-200 rounded-xl p-3">
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-[11px] font-bold text-slate-600">Pick up</span>
                    <div className="inline-flex bg-white border border-slate-200 p-0.5 rounded-lg">
                      <button
                        type="button"
                        onClick={() => setNeedsPickup(false)}
                        className={cn(
                          'px-2.5 py-1 rounded-md text-xs font-semibold cursor-pointer transition-colors',
                          !needsPickup ? 'bg-slate-900 text-white' : 'text-slate-600'
                        )}
                      >
                        No
                      </button>
                      <button
                        type="button"
                        onClick={() => setNeedsPickup(true)}
                        className={cn(
                          'px-2.5 py-1 rounded-md text-xs font-semibold cursor-pointer transition-colors',
                          needsPickup ? 'bg-[#0F766E] text-white' : 'text-slate-600'
                        )}
                      >
                        Yes
                      </button>
                    </div>
                  </div>
                  {needsPickup && (
                    <input
                      type="text"
                      value={pickupLocation}
                      onChange={(e) => setPickupLocation(e.target.value)}
                      placeholder="Pick up address (Hotel / Villa / Area in Bali)..."
                      className="flex-1 bg-white border border-slate-300 rounded-lg px-3 py-1.5 text-xs font-semibold text-slate-900 outline-none focus:border-[#0F766E]"
                    />
                  )}
                </div>

                <div className="sm:col-span-2">
                  <span className="text-[11px] font-bold text-slate-600 block mb-1">Matched Primary Tour *</span>
                  <EntitySearchCombobox
                    size="sm"
                    clearable={false}
                    value={selectedTourId}
                    placeholder="Search existing tour..."
                    emptyLabel="No matching tours found"
                    options={tours.map((t) => ({
                      id: t.id,
                      label: t.title,
                      category: t.supplierName || 'Tour',
                      sublabel: [t.location, t.duration].filter(Boolean).join(' · ') || undefined,
                      keywords: `${t.title} ${t.location || ''} ${t.supplierName || ''}`,
                    }))}
                    onSelect={(opt) => opt && setSelectedTourId(opt.id)}
                  />
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <span className="text-[11px] font-bold text-slate-600 block mb-1">Adults</span>
                    <input
                      type="number"
                      min={1}
                      value={formData.adults || 1}
                      onChange={(e) => setFormData((p) => ({ ...p, adults: Number(e.target.value) }))}
                      className="w-full bg-white border border-slate-300 rounded-xl px-3 py-2 font-mono font-bold"
                    />
                  </div>
                  <div>
                    <span className="text-[11px] font-bold text-slate-600 block mb-1">Children</span>
                    <input
                      type="number"
                      min={0}
                      value={formData.children || 0}
                      onChange={(e) => setFormData((p) => ({ ...p, children: Number(e.target.value) }))}
                      className="w-full bg-white border border-slate-300 rounded-xl px-3 py-2 font-mono font-bold"
                    />
                  </div>
                </div>
              </div>

              {/* Commission & Accounting Settlement Box */}
              <div className="p-4 bg-slate-50 text-slate-900 rounded-xl border border-slate-200 space-y-3 tabular-nums">
                <div className="flex items-center justify-between">
                  <span className="font-bold uppercase tracking-wider text-xs flex items-center gap-1.5 text-slate-800">
                    <Icons.Calculator className="h-4 w-4 text-primary" />
                    Commission &amp; Net Accounting Settlement
                  </span>
                  <span className="text-[11px] font-mono text-emerald-700 font-medium">
                    Auto-Posts to Double-Entry Ledger
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                  <div className="bg-white p-3 rounded-lg border border-slate-200">
                    <span className="text-[11px] text-slate-500 font-semibold block">
                      Gross Booking Amount
                    </span>
                    <input
                      type="number"
                      min={0}
                      step="0.01"
                      value={formData.totalAmount || 0}
                      onChange={(e) =>
                        setFormData((p) => ({ ...p, totalAmount: parseFloat(e.target.value) || 0 }))
                      }
                      className="w-full bg-transparent font-mono text-base font-bold text-slate-900 outline-none mt-1 border-b border-slate-200 focus:border-primary"
                    />
                  </div>

                  <div className="bg-white p-3 rounded-lg border border-slate-200">
                    <span className="text-[11px] text-amber-700 font-semibold block">
                      Commission (%)
                    </span>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      step="0.5"
                      disabled={sourceMode === 'walkin'}
                      value={financials.commissionPercent}
                      onChange={(e) => {
                        setCommissionRate(parseFloat(e.target.value) || 0);
                        setCustomCommissionAmount(null);
                      }}
                      className="w-full bg-transparent font-mono text-base font-bold text-amber-700 outline-none mt-1 border-b border-slate-200 focus:border-primary disabled:opacity-40"
                    />
                  </div>

                  <div className="bg-white p-3 rounded-lg border border-slate-200">
                    <span className="text-[11px] text-rose-700 font-semibold block">
                      Commission Amount
                    </span>
                    <input
                      type="number"
                      min={0}
                      step="0.01"
                      disabled={sourceMode === 'walkin'}
                      value={financials.commissionAmount}
                      onChange={(e) => setCustomCommissionAmount(parseFloat(e.target.value) || 0)}
                      className="w-full bg-transparent font-mono text-base font-bold text-rose-700 outline-none mt-1 border-b border-slate-200 focus:border-primary disabled:opacity-40"
                    />
                  </div>

                  <div className="bg-emerald-50 p-3 rounded-lg border border-emerald-200">
                    <span className="text-[11px] text-emerald-700 font-semibold block">
                      Net Settlement
                    </span>
                    <div className="font-mono text-lg font-bold text-emerald-800 mt-1">
                      {formatPrice(financials.netAmount)}
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  <div className="bg-white p-2.5 rounded-lg border border-slate-200">
                    <span className="text-[11px] text-slate-500 font-semibold block mb-1">
                      Payment Term / Method
                    </span>
                    <select
                      value={paymentMethod}
                      onChange={(e) => {
                        const val = e.target.value;
                        setPaymentMethod(val);
                        if (isInvoicePaymentMethod(val)) setPaymentStatus('pending');
                        else if (isOtaSettlementPaymentMethod(val)) setPaymentStatus('pending_ota_payout');
                        else setPaymentStatus('paid');
                      }}
                      className="w-full bg-white text-xs font-bold text-slate-900 outline-none cursor-pointer"
                    >
                      <option value="OTA Settlement">OTA Settlement (Channel Collect)</option>
                      <option value="Invoiced (Credit)">Invoiced (Credit / Agent Post-Paid)</option>
                      <option value="Bank Transfer (BCA)">Bank Transfer</option>
                      <option value="Cash">Cash</option>
                      <option value="QRIS / E-Wallet">QRIS / E-Wallet</option>
                      <option value="Credit / Debit Card">Credit / Debit Card</option>
                    </select>
                  </div>
                  <div className="bg-white p-2.5 rounded-lg border border-slate-200">
                    <span className="text-[11px] text-slate-500 font-semibold block mb-1">
                      Initial Payment Status
                    </span>
                    <select
                      value={paymentStatus}
                      onChange={(e) => setPaymentStatus(e.target.value as BookingPaymentStatus)}
                      className="w-full bg-white text-xs font-bold text-slate-900 outline-none cursor-pointer"
                    >
                      {PAYMENT_STATUS_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>

              {errorMessage && (
                <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-900 flex items-center gap-2.5">
                  <Icons.AlertCircle className="h-4 w-4 text-rose-600 shrink-0" />
                  <span className="font-semibold text-xs">{errorMessage}</span>
                </div>
              )}

              <div className="pt-2 flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 font-semibold text-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="px-5 py-2 rounded-lg bg-primary hover:bg-primary-hover text-white font-semibold shadow-2xs flex items-center gap-2 cursor-pointer disabled:opacity-50"
                >
                  {isSubmitting ? (
                    <>
                      <Icons.Loader2 className="h-4 w-4 animate-spin" />
                      <span>Saving &amp; Syncing Ledger...</span>
                    </>
                  ) : (
                    <>
                      <Icons.CheckCircle2 className="h-4 w-4" />
                      <span>Save Matched Booking &amp; Sync Accounting</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>

      {createdBookingForRfid && (
        <RfidHardwareWriterModal
          booking={createdBookingForRfid}
          isOpen={isHardwareWriterOpen}
          onClose={() => setIsHardwareWriterOpen(false)}
        />
      )}
    </div>
  );
}
