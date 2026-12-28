import React, { useEffect, useState, useMemo } from 'react';
import {
  collection,
  onSnapshot,
  addDoc,
  updateDoc,
  deleteDoc,
  doc,
  query,
  where,
  limit,
  serverTimestamp,
} from 'firebase/firestore';
import {
  Users,
  Briefcase,
  Search,
  Plus,
  RefreshCw,
  Award,
  Mail,
  Phone,
  Globe,
  CheckCircle2,
  ArrowRight,
  X,
  MessageSquare,
  MessageCircle,
  UserCheck,
  Trash2,
  Lock,
  Sliders,
  Edit2,
  Eye,
  EyeOff,
  KeyRound,
  Layers,
  Save,
} from 'lucide-react';
import { db } from '../lib/firebase';
import {
  deriveAgentLoginEmail,
  findDuplicateAgent,
  GeneratedAgentCredentials,
  generateSecureAgentPassword,
  normalizeAgentEmail,
  provisionAgentLoginAccount,
} from '../lib/agentAccountProvisioning';
import AgentCredentialsModal from '../components/Admin/AgentCredentialsModal';
import { Booking, Tour, Inquiry, AgentProfile, CommissionTier, CommissionType } from '../types';
import {
  usePlugins,
  resolveCustomerIdFromBooking,
  calculateBandRevenueShare,
} from './PluginContext';
import { isSimulatedBookingRecord } from './AccountingPlugin';
import {
  AccountingCurrency,
  formatAccountingPrice,
  toIDR,
} from '../components/Admin/Accounting/accountingTypes';
import {
  buildGuestWristbandSlots,
  StoredWristbandDoc,
} from '../components/Admin/nfcHubHelpers';
import EntitySearchCombobox from '../components/Admin/EntitySearchCombobox';
import {
  COMMISSION_TYPE_LABELS,
  DEFAULT_COMMISSION_TIERS,
  computeAgentPerformance,
  evaluateBandRecognition,
  getNextAgentTier,
  isAgentReferredBooking,
  resolveAgentTier,
  saveCommissionTiers,
  useCommissionTiers,
} from '../lib/commissionEngine';

interface CRMPluginProps {
  bookings: Booking[];
  tours: Tour[];
  inquiries?: Inquiry[];
}

interface CrmContact {
  id: string;
  customerId: string;
  fullName: string;
  email: string;
  phone: string;
  nationality: string;
  segment: 'VIP' | 'Repeat' | 'Corporate' | 'Explorer';
  lifetimeSpendIDR: number;
  bookingsCount: number;
  lastBookingDate: string;
  lastTourTitle: string;
  dietaryNotes: string;
  rfidTagUid?: string;
  agentName?: string | null;
  isWalkIn?: boolean;
  source?: string;
  isManualCrmContact?: boolean;
}

interface CrmDeal {
  id: string;
  title: string;
  companyName: string;
  contactPerson: string;
  contactEmail: string;
  paxCount: number;
  estimatedValueIDR: number;
  stage: 'Inquiry' | 'Custom Quote' | 'Deposit Paid' | 'Confirmed' | 'Completed';
  expectedDate: string;
  tourTitle: string;
  isUserCreated?: boolean;
}

const DEAL_STAGES: CrmDeal['stage'][] = [
  'Inquiry',
  'Custom Quote',
  'Deposit Paid',
  'Confirmed',
  'Completed',
];

const SIMULATED_EMAILS = new Set([
  'oliver.bennett@ukmail.co.uk',
  'hannah.mueller@berlin.de',
  'lucas.dubois@paris.fr',
  'mia.anderson@sydney.au',
  'alex.rivera@traveler.io',
]);

function isLegacySeededContact(c: any): boolean {
  const email = String(c.email || '').trim().toLowerCase();
  const name = String(c.fullName || '').trim().toLowerCase();
  if (SIMULATED_EMAILS.has(email)) return true;
  if (
    name === 'oliver bennett' ||
    name === 'hannah müller' ||
    name === 'lucas dubois' ||
    name === 'mia anderson' ||
    name === 'alex rivera'
  ) {
    return true;
  }
  return false;
}

function isLegacySeededDeal(d: any): boolean {
  if (d.isUserCreated === true) return false;
  const company = String(d.companyName || '').toLowerCase();
  const title = String(d.title || '').toLowerCase();
  if (
    company.includes('canva australia') ||
    company.includes('dbs innovation') ||
    company.includes('uluwatu bridal') ||
    company.includes('canggu digital nomads') ||
    company.includes('atlassian apac') ||
    title.includes('canva sydney') ||
    title.includes('singapore fintech') ||
    title.includes('luxury wedding groomsmen') ||
    title.includes('nomad summit')
  ) {
    return true;
  }
  return !d.isUserCreated;
}

export default function CRMPlugin({ bookings, tours, inquiries: inquiriesProp }: CRMPluginProps) {
  const {
    syncCoreBookingsToPlugins,
    postJournalEntryFromEvent,
    isSyncingPlugins,
  } = usePlugins();

  const [activeTab, setActiveTab] = useState<'directory' | 'agents' | 'pipeline' | 'chat'>('directory');
  const [currency, setCurrency] = useState<AccountingCurrency>('IDR');

  const [crmContacts, setCrmContacts] = useState<CrmContact[]>([]);
  const [deals, setDeals] = useState<CrmDeal[]>([]);
  const [agents, setAgents] = useState<AgentProfile[]>([]);
  const [agentUsers, setAgentUsers] = useState<AgentProfile[]>([]);
  const [wristbands, setWristbands] = useState<StoredWristbandDoc[]>([]);
  const [chatInquiries, setChatInquiries] = useState<any[]>([]);
  const [inquiryFilter, setInquiryFilter] = useState<string>('all');

  const { tiers: commissionTiers } = useCommissionTiers();
  const [showTierSettings, setShowTierSettings] = useState(false);
  const [tierDrafts, setTierDrafts] = useState<CommissionTier[]>(DEFAULT_COMMISSION_TIERS);
  const [isSavingTiers, setIsSavingTiers] = useState(false);
  const [tierNotice, setTierNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [selectedSegment, setSelectedSegment] = useState<string>('All');
  const [selectedContact, setSelectedContact] = useState<CrmContact | null>(null);

  const [showNewContactModal, setShowNewContactModal] = useState(false);
  const [showNewDealModal, setShowNewDealModal] = useState(false);
  const [showNewAgentModal, setShowNewAgentModal] = useState(false);
  const [editingAgentId, setEditingAgentId] = useState<string | null>(null);
  const [createAgentLogin, setCreateAgentLogin] = useState(true);
  const [generatedAgentPassword, setGeneratedAgentPassword] = useState('');
  const [showAgentPassword, setShowAgentPassword] = useState(true);
  const [isSavingAgentLogin, setIsSavingAgentLogin] = useState(false);
  const [agentFormError, setAgentFormError] = useState<string | null>(null);
  const [createdAgentCredentials, setCreatedAgentCredentials] =
    useState<GeneratedAgentCredentials | null>(null);

  const [contactForm, setContactForm] = useState({
    fullName: '',
    email: '',
    phone: '',
    nationality: '',
    segment: 'Explorer' as CrmContact['segment'],
    dietaryNotes: '',
  });

  const [dealForm, setDealForm] = useState({
    title: '',
    companyName: '',
    contactPerson: '',
    contactEmail: '',
    paxCount: 10,
    estimatedValueIDR: '',
    stage: 'Inquiry' as CrmDeal['stage'],
    expectedDate: new Date().toISOString().split('T')[0],
    tourTitle: tours[0]?.title || '',
  });

  const [agentForm, setAgentForm] = useState<{
    name: string;
    agencyName: string;
    phone: string;
    email: string;
    commissionType: CommissionType;
    commissionRate: number;
    fixedCommissionPerProductIDR: number;
    customCommissionIDR: number;
    tierMode: 'auto' | 'manual';
    tierId: string;
  }>({
    name: '',
    agencyName: '',
    phone: '',
    email: '',
    commissionType: 'percentage',
    commissionRate: 15,
    fixedCommissionPerProductIDR: 150000,
    customCommissionIDR: 200000,
    tierMode: 'auto',
    tierId: '',
  });

  useEffect(() => {
    setTierDrafts(commissionTiers);
  }, [commissionTiers]);

  useEffect(() => {
    const unsubContacts = onSnapshot(
      collection(db, 'crm_contacts'),
      (snap) => {
        const valid: CrmContact[] = [];
        snap.docs.forEach((d) => {
          const data = { id: d.id, ...(d.data() as any) };
          if (isLegacySeededContact(data)) return;
          valid.push({
            ...data,
            customerId: data.customerId || d.id,
            lifetimeSpendIDR: toIDR(data.lifetimeSpendIDR ?? data.lifetimeSpend ?? 0),
          });
        });
        setCrmContacts(valid);
      },
      (err) => console.warn('[CRMPlugin] contacts listener:', err.message)
    );

    const unsubDeals = onSnapshot(
      collection(db, 'crm_deals'),
      (snap) => {
        const validDeals: CrmDeal[] = [];
        snap.docs.forEach((d) => {
          const data = { id: d.id, ...(d.data() as any) };
          if (isLegacySeededDeal(data)) return;
          validDeals.push({
            ...data,
            estimatedValueIDR: toIDR(data.estimatedValueIDR ?? data.estimatedValue ?? 0),
          });
        });
        setDeals(validDeals);
      },
      (err) => console.warn('[CRMPlugin] deals listener:', err.message)
    );

    const unsubAgents = onSnapshot(
      collection(db, 'agents'),
      (snap) => setAgents(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }))),
      (err) => console.warn('[CRMPlugin] agents listener:', err.message)
    );

    const unsubAgentUsers = onSnapshot(
      query(collection(db, 'users'), where('role', '==', 'agent')),
      (snap) => {
        const mapped: AgentProfile[] = snap.docs.map((d) => {
          const data = d.data() as any;
          return {
            id: d.id,
            name: data.displayName || data.name || data.email || 'Partner Agent',
            agencyName: data.agencyName || data.companyName || 'Registered Agent Account',
            phone: data.phone || data.phoneNumber || '',
            email: data.email || '',
            commissionType: data.commissionType || 'percentage',
            commissionRate: typeof data.commissionRate === 'number' ? data.commissionRate : undefined,
            fixedCommissionPerProductIDR:
              typeof data.fixedCommissionPerProductIDR === 'number'
                ? data.fixedCommissionPerProductIDR
                : undefined,
            customCommissionIDR:
              typeof data.customCommissionIDR === 'number' ? data.customCommissionIDR : undefined,
            tierMode: data.tierMode || 'auto',
            tierId: data.tierId || undefined,
            status: data.status === 'inactive' ? 'inactive' : 'active',
          };
        });
        setAgentUsers(mapped);
      },
      (err) => console.warn('[CRMPlugin] agent users listener:', err.message)
    );

    const unsubWristbands = onSnapshot(
      query(collection(db, 'rfid_wristbands'), limit(1500)),
      (snap) =>
        setWristbands(
          snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<StoredWristbandDoc, 'id'>) }))
        ),
      () => {}
    );

    return () => {
      unsubContacts();
      unsubDeals();
      unsubAgents();
      unsubAgentUsers();
      unsubWristbands();
    };
  }, []);

  useEffect(() => {
    if (inquiriesProp && inquiriesProp.length > 0) {
      setChatInquiries(inquiriesProp);
      return;
    }
    const unsubInquiries = onSnapshot(
      collection(db, 'inquiries'),
      (snap) => {
        const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        setChatInquiries(list);
      },
      (err) => console.warn('[CRMPlugin] Inquiries listener warning:', err)
    );
    return () => unsubInquiries();
  }, [inquiriesProp]);

  // Unified agent directory merging `agents` + login-enabled `users (role === 'agent')`
  const unifiedAgents = useMemo<AgentProfile[]>(() => {
    const merged: AgentProfile[] = [];
    const seenIds = new Set<string>();
    const seenEmails = new Set<string>();
    const seenNames = new Set<string>();

    const register = (ag: AgentProfile) => {
      const idKey = String(ag.id || '').trim();
      const emailKey = String(ag.email || '').trim().toLowerCase();
      const nameKey = String(ag.name || '').trim().toLowerCase();

      const existingIdx = merged.findIndex(
        (m) =>
          (idKey && m.id === idKey) ||
          (emailKey && m.email && m.email.trim().toLowerCase() === emailKey) ||
          (nameKey && m.name.trim().toLowerCase() === nameKey)
      );

      if (existingIdx >= 0) {
        const prev = merged[existingIdx];
        merged[existingIdx] = {
          ...prev,
          email: prev.email || ag.email,
          phone: prev.phone || ag.phone,
          agencyName: prev.agencyName || ag.agencyName,
        };
        return;
      }

      if (idKey) seenIds.add(idKey);
      if (emailKey) seenEmails.add(emailKey);
      if (nameKey) seenNames.add(nameKey);
      merged.push(ag);
    };

    agents.forEach(register);
    agentUsers.forEach(register);
    return merged;
  }, [agents, agentUsers]);

  // Build unified 360° Traveler Profiles directly from live bookings + CRM contacts
  const unifiedContacts = useMemo<CrmContact[]>(() => {
    const map = new Map<string, CrmContact>();
    const emailIndex = new Map<string, string>();
    const phoneIndex = new Map<string, string>();

    const normalizePhone = (p?: string) => {
      const digits = String(p || '').replace(/\D/g, '');
      return digits.length >= 7 ? digits : '';
    };

    const resolveKey = (custId: string, email?: string, phone?: string): string => {
      const eKey = String(email || '').trim().toLowerCase();
      const pKey = normalizePhone(phone);
      if (custId && map.has(custId)) return custId;
      if (eKey && emailIndex.has(eKey)) return emailIndex.get(eKey)!;
      if (pKey && phoneIndex.has(pKey)) return phoneIndex.get(pKey)!;
      return custId;
    };

    const indexContact = (key: string, email?: string, phone?: string) => {
      const eKey = String(email || '').trim().toLowerCase();
      const pKey = normalizePhone(phone);
      if (eKey) emailIndex.set(eKey, key);
      if (pKey) phoneIndex.set(pKey, key);
    };

    // 1. Aggregate all real bookings unified by customerId / normalized email / normalized phone
    bookings
      .filter((b) => b.status !== 'cancelled' && !isSimulatedBookingRecord(b))
      .forEach((b) => {
        const email = String(b.customerData?.email || '').trim().toLowerCase();
        if (SIMULATED_EMAILS.has(email)) return;

        const rawCustId = b.customerId || resolveCustomerIdFromBooking(b);
        const key = resolveKey(rawCustId, b.customerData?.email, b.customerData?.phone);
        const spendIDR = toIDR(b.totalAmount || 0);
        const existing = map.get(key);

        const itemTitles =
          Array.isArray(b.bookedItems) && b.bookedItems.length > 0
            ? b.bookedItems.map((bi) => bi.title).join(', ')
            : b.tourTitle || 'Booked Package';

        if (existing) {
          existing.lifetimeSpendIDR += spendIDR;
          existing.bookingsCount += 1;
          if (!existing.email && b.customerData?.email) existing.email = b.customerData.email;
          if (!existing.phone && b.customerData?.phone) existing.phone = b.customerData.phone;
          if ((existing.nationality === '—' || !existing.nationality) && (b.customerData?.country || b.customerData?.nationality)) {
            existing.nationality = b.customerData?.country || b.customerData?.nationality || '—';
          }
          if (!existing.rfidTagUid && b.rfidUid) existing.rfidTagUid = b.rfidUid;
          if ((b.date || '') > existing.lastBookingDate) {
            existing.lastBookingDate = b.date || existing.lastBookingDate;
            existing.lastTourTitle = itemTitles;
          }
          // Preserve original agent referral lock permanently on the traveler record
          if (!existing.agentName && isAgentReferredBooking(b)) {
            existing.agentName = b.agentName || null;
            existing.isWalkIn = false;
            existing.source = `Agent: ${b.agentName}`;
          }
          existing.segment =
            existing.bookingsCount > 1
              ? 'Repeat'
              : existing.lifetimeSpendIDR >= 3500000
              ? 'VIP'
              : 'Explorer';
          indexContact(key, existing.email, existing.phone);
        } else {
          const referredByAgent = isAgentReferredBooking(b);
          const created: CrmContact = {
            id: key,
            customerId: key,
            fullName: b.customerData?.fullName || 'Guest Traveler',
            email: b.customerData?.email || '',
            phone: b.customerData?.phone || '',
            nationality: b.customerData?.country || b.customerData?.nationality || '—',
            segment: spendIDR >= 3500000 ? 'VIP' : 'Explorer',
            lifetimeSpendIDR: spendIDR,
            bookingsCount: 1,
            lastBookingDate: b.date || new Date().toISOString().split('T')[0],
            lastTourTitle: itemTitles,
            dietaryNotes: b.customerData?.specialRequirements || '',
            rfidTagUid: b.rfidUid || '',
            agentName: referredByAgent ? b.agentName || null : null,
            isWalkIn: referredByAgent ? false : Boolean(b.isWalkIn),
            source: referredByAgent
              ? `Agent: ${b.agentName}`
              : b.isWalkIn
              ? 'Walk-In Guest'
              : b.bookingSource || 'Direct',
          };
          map.set(key, created);
          indexContact(key, created.email, created.phone);
        }
      });

    // 2. Merge CRM contacts (preserving notes, RFID tag, locked agent, and adding standalone CRM contacts)
    crmContacts.forEach((mc) => {
      const key = resolveKey(mc.customerId, mc.email, mc.phone);
      const existing = map.get(key);
      if (existing) {
        if (!existing.dietaryNotes && mc.dietaryNotes) existing.dietaryNotes = mc.dietaryNotes;
        if (!existing.rfidTagUid && mc.rfidTagUid) existing.rfidTagUid = mc.rfidTagUid;
        if (!existing.email && mc.email) existing.email = mc.email;
        if (!existing.phone && mc.phone) existing.phone = mc.phone;
        if ((existing.nationality === '—' || !existing.nationality) && mc.nationality && mc.nationality !== '—') {
          existing.nationality = mc.nationality;
        }
        const lockedAgent = (mc as any).lockedAgentName || mc.agentName;
        if (!existing.agentName && lockedAgent) {
          existing.agentName = lockedAgent;
          existing.isWalkIn = false;
          existing.source = `Agent: ${lockedAgent}`;
        }
        indexContact(key, existing.email, existing.phone);
      } else if (mc.isManualCrmContact || mc.bookingsCount > 0 || mc.lifetimeSpendIDR > 0) {
        map.set(key, {
          ...mc,
          id: key,
          customerId: key,
        });
        indexContact(key, mc.email, mc.phone);
      }
    });

    return Array.from(map.values()).sort((a, b) => b.lifetimeSpendIDR - a.lifetimeSpendIDR);
  }, [bookings, crmContacts]);

  // Compute Agent Performance Summary + Live Commission Tiers from unified agents, `bookings`, and `wristbands`
  const agentStats = useMemo(() => {
    const map = new Map<
      string,
      {
        id: string;
        isRegistered: boolean;
        profile: AgentProfile | null;
        name: string;
        agencyName: string;
        phone: string;
        email: string;
        commissionType: CommissionType;
        commissionRate: number;
        fixedCommissionPerProductIDR: number;
        customCommissionIDR: number;
        tierMode: 'auto' | 'manual';
        resolvedTier: CommissionTier;
        nextTier: CommissionTier | null;
        redeemedBookingsCount: number;
        redeemedGrossIDR: number;
        bookingsCount: number;
        grossSalesIDR: number;
        commissionEarnedIDR: number;
        commissionPendingIDR: number;
        netRevenueIDR: number;
      }
    >();
    const idToKey = new Map<string, string>();

    const realBookings = bookings.filter((b) => !isSimulatedBookingRecord(b));

    unifiedAgents.forEach((ag) => {
      const perf = computeAgentPerformance({ id: ag.id, name: ag.name }, realBookings, wristbands);
      const tier = resolveAgentTier(ag, perf, commissionTiers);
      const nextTier = getNextAgentTier(tier, commissionTiers);
      const key = ag.name.trim().toLowerCase();
      if (ag.id) idToKey.set(ag.id, key);
      map.set(key, {
        id: ag.id,
        isRegistered: true,
        profile: ag,
        name: ag.name,
        agencyName: ag.agencyName || 'Partner Agent',
        phone: ag.phone || '—',
        email: ag.email || '—',
        commissionType: ag.commissionType || 'percentage',
        commissionRate: ag.commissionRate ?? tier.percentageRate,
        fixedCommissionPerProductIDR:
          ag.fixedCommissionPerProductIDR ?? tier.fixedPerProductIDR,
        customCommissionIDR: ag.customCommissionIDR ?? 0,
        tierMode: ag.tierMode || 'auto',
        resolvedTier: tier,
        nextTier,
        redeemedBookingsCount: perf.redeemedBookingsCount,
        redeemedGrossIDR: perf.redeemedGrossIDR,
        bookingsCount: 0,
        grossSalesIDR: 0,
        commissionEarnedIDR: 0,
        commissionPendingIDR: 0,
        netRevenueIDR: 0,
      });
    });

    realBookings
      .filter((b) => isAgentReferredBooking(b))
      .forEach((b) => {
        const keyById = b.agentId ? idToKey.get(b.agentId) : undefined;
        const key = keyById || (b.agentName || '').trim().toLowerCase();
        if (!key) return;
        const grossIDR = toIDR(b.totalAmount || 0);
        const commPct = Number(b.agentCommissionPercent || 0);
        const slots = buildGuestWristbandSlots(b, wristbands);

        let bookingEarnedCommIDR = 0;
        let bookingPendingCommIDR = 0;
        let bookingRecognizedNetIDR = 0;

        slots.forEach((slot) => {
          const share = calculateBandRevenueShare(b, {
            slotIndex: slot.slotIndex,
            guestType: slot.guestType,
            bandSuffix: slot.suffix,
            bandBookingId: slot.bandBookingId,
          });
          const rec = evaluateBandRecognition(b, slot);
          if (rec.isRecognized) {
            bookingEarnedCommIDR += share.bandCommIDR;
            bookingRecognizedNetIDR += share.bandNetIDR;
          } else {
            bookingPendingCommIDR += share.bandCommIDR;
          }
        });

        let cur = map.get(key);
        if (!cur) {
          const perf = computeAgentPerformance(
            { id: b.agentId || key, name: b.agentName || 'Agent' },
            realBookings,
            wristbands
          );
          const tier = resolveAgentTier(null, perf, commissionTiers);
          cur = {
            id: b.agentId || key,
            isRegistered: false,
            profile: null,
            name: b.agentName || 'Agent',
            agencyName: b.agentAgencyName || 'Referring Agent',
            phone: '—',
            email: '—',
            commissionType: b.commissionType || 'percentage',
            commissionRate: commPct || tier.percentageRate,
            fixedCommissionPerProductIDR:
              b.commissionFixedPerProductIDR ?? tier.fixedPerProductIDR,
            customCommissionIDR: 0,
            tierMode: 'auto',
            resolvedTier: tier,
            nextTier: getNextAgentTier(tier, commissionTiers),
            redeemedBookingsCount: perf.redeemedBookingsCount,
            redeemedGrossIDR: perf.redeemedGrossIDR,
            bookingsCount: 0,
            grossSalesIDR: 0,
            commissionEarnedIDR: 0,
            commissionPendingIDR: 0,
            netRevenueIDR: 0,
          };
        }

        cur.bookingsCount += 1;
        cur.grossSalesIDR += grossIDR;
        cur.commissionEarnedIDR += bookingEarnedCommIDR;
        cur.commissionPendingIDR += bookingPendingCommIDR;
        cur.netRevenueIDR += bookingRecognizedNetIDR;
        map.set(key, cur);
      });

    return Array.from(map.values()).sort((a, b) => b.grossSalesIDR - a.grossSalesIDR);
  }, [unifiedAgents, bookings, wristbands, commissionTiers]);

  const filteredContacts = unifiedContacts.filter((c) => {
    const matchesSegment = selectedSegment === 'All' || c.segment === selectedSegment;
    const q = searchQuery.toLowerCase();
    const matchesQuery =
      !q ||
      c.fullName?.toLowerCase().includes(q) ||
      c.customerId?.toLowerCase().includes(q) ||
      c.email?.toLowerCase().includes(q) ||
      c.nationality?.toLowerCase().includes(q) ||
      (c.agentName || '').toLowerCase().includes(q);
    return matchesSegment && matchesQuery;
  });

  const handleAddContact = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!contactForm.fullName.trim()) return;
    const customerId = resolveCustomerIdFromBooking({
      customerData: {
        fullName: contactForm.fullName,
        email: contactForm.email,
        phone: contactForm.phone,
        nationality: contactForm.nationality,
      },
    });
    await addDoc(collection(db, 'crm_contacts'), {
      ...contactForm,
      customerId,
      lifetimeSpendIDR: 0,
      bookingsCount: 0,
      lastBookingDate: new Date().toISOString().split('T')[0],
      lastTourTitle: 'Registered Profile',
      source: 'CRM Manual',
      isManualCrmContact: true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    setShowNewContactModal(false);
    setContactForm({
      fullName: '',
      email: '',
      phone: '',
      nationality: '',
      segment: 'Explorer',
      dietaryNotes: '',
    });
  };

  const openNewAgentModal = () => {
    setEditingAgentId(null);
    const defaultTier = commissionTiers[0] || DEFAULT_COMMISSION_TIERS[0];
    setAgentForm({
      name: '',
      agencyName: '',
      phone: '',
      email: '',
      commissionType: 'percentage',
      commissionRate: defaultTier.percentageRate,
      fixedCommissionPerProductIDR: defaultTier.fixedPerProductIDR,
      customCommissionIDR: 0,
      tierMode: 'auto',
      tierId: defaultTier.id,
    });
    setCreateAgentLogin(true);
    setGeneratedAgentPassword(generateSecureAgentPassword(12));
    setShowAgentPassword(true);
    setAgentFormError(null);
    setShowNewAgentModal(true);
  };

  const openEditAgentModal = (ag: (typeof agentStats)[number]) => {
    setEditingAgentId(ag.isRegistered ? ag.id : null);
    setAgentFormError(null);
    setAgentForm({
      name: ag.name,
      agencyName: ag.agencyName === 'Partner Agent' || ag.agencyName === 'Referring Agent' ? '' : ag.agencyName,
      phone: ag.phone === '—' ? '' : ag.phone,
      email: ag.email === '—' ? '' : ag.email,
      commissionType: ag.commissionType || 'percentage',
      commissionRate: ag.commissionRate ?? ag.resolvedTier.percentageRate,
      fixedCommissionPerProductIDR:
        ag.fixedCommissionPerProductIDR ?? ag.resolvedTier.fixedPerProductIDR,
      customCommissionIDR: ag.customCommissionIDR ?? 0,
      tierMode: ag.tierMode || 'auto',
      tierId: ag.profile?.tierId || ag.resolvedTier.id,
    });
    setShowNewAgentModal(true);
  };

  const handleSaveAgent = async (e: React.FormEvent) => {
    e.preventDefault();
    setAgentFormError(null);
    const cleanName = agentForm.name.trim();
    if (!cleanName) {
      setAgentFormError('Agent name is required.');
      return;
    }
    setIsSavingAgentLogin(true);
    try {
      const selectedManualTier = commissionTiers.find((t) => t.id === agentForm.tierId);
      const commRate = Math.max(0, Math.min(100, Number(agentForm.commissionRate) || 0));
      const cleanEmail = normalizeAgentEmail(agentForm.email);
      const cleanPhone = agentForm.phone.trim();
      const agentCode = `AGT-${Date.now().toString(36).slice(-4).toUpperCase()}`;
      const loginEmailToUse =
        !editingAgentId && createAgentLogin
          ? cleanEmail || deriveAgentLoginEmail(agentCode, cleanName)
          : cleanEmail;

      const dupMatch = await findDuplicateAgent({
        email: loginEmailToUse,
        phone: cleanPhone,
        excludeAgentId: editingAgentId || null,
      });
      if (dupMatch) {
        setAgentFormError(dupMatch.message);
        setIsSavingAgentLogin(false);
        return;
      }

      const payload = {
        name: cleanName,
        agencyName: agentForm.agencyName.trim(),
        companyName: agentForm.agencyName.trim() || cleanName,
        phone: cleanPhone,
        email: loginEmailToUse,
        commissionType: agentForm.commissionType,
        commissionRate: commRate,
        commissionRatePct: commRate,
        fixedCommissionPerProductIDR: Math.max(
          0,
          Math.round(Number(agentForm.fixedCommissionPerProductIDR) || 0)
        ),
        customCommissionIDR: Math.max(0, Math.round(Number(agentForm.customCommissionIDR) || 0)),
        tierMode: agentForm.tierMode,
        tierId: agentForm.tierMode === 'manual' ? selectedManualTier?.id || '' : '',
        tierName: agentForm.tierMode === 'manual' ? selectedManualTier?.name || '' : '',
        status: 'active' as const,
        updatedAt: serverTimestamp(),
      };

      let credentialsResult: GeneratedAgentCredentials | null = null;
      if (editingAgentId) {
        await updateDoc(doc(db, 'agents', editingAgentId), payload);
      } else {
        const createdRef = await addDoc(collection(db, 'agents'), {
          ...payload,
          code: agentCode,
          createdAt: serverTimestamp(),
        });
        if (createAgentLogin) {
          const tempPassword = generatedAgentPassword.trim() || generateSecureAgentPassword(12);
          credentialsResult = await provisionAgentLoginAccount({
            agentId: createdRef.id,
            agentCode,
            agentName: cleanName,
            companyName: agentForm.agencyName.trim() || cleanName,
            email: loginEmailToUse,
            phone: cleanPhone,
            password: tempPassword,
            commissionRatePct: commRate,
            onSiteCommissionRatePct: commRate,
          });
        }
      }
      setShowNewAgentModal(false);
      setEditingAgentId(null);
      if (credentialsResult) {
        setCreatedAgentCredentials(credentialsResult);
      }
    } catch (err: any) {
      setAgentFormError(err?.message || 'Unable to save agent profile.');
    } finally {
      setIsSavingAgentLogin(false);
    }
  };

  const handleSaveTiers = async () => {
    setIsSavingTiers(true);
    setTierNotice(null);
    try {
      await saveCommissionTiers(tierDrafts);
      setTierNotice({
        type: 'success',
        text: 'Commission performance tiers updated and synced across all booking flows.',
      });
      setTimeout(() => setTierNotice(null), 4000);
    } catch (err) {
      console.error('Failed to save commission tiers:', err);
      setTierNotice({
        type: 'error',
        text: 'Unable to save commission tiers. Manager or Superadmin role is required.',
      });
    } finally {
      setIsSavingTiers(false);
    }
  };

  const handleAddDeal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dealForm.title.trim() || !dealForm.companyName.trim()) return;
    await addDoc(collection(db, 'crm_deals'), {
      ...dealForm,
      paxCount: Number(dealForm.paxCount) || 1,
      estimatedValueIDR: Number(dealForm.estimatedValueIDR) || 0,
      isUserCreated: true,
      createdAt: serverTimestamp(),
    });
    setShowNewDealModal(false);
    setDealForm({
      title: '',
      companyName: '',
      contactPerson: '',
      contactEmail: '',
      paxCount: 10,
      estimatedValueIDR: '',
      stage: 'Inquiry',
      expectedDate: new Date().toISOString().split('T')[0],
      tourTitle: tours[0]?.title || '',
    });
  };

  const handleAdvanceDealStage = async (deal: CrmDeal, nextStage: CrmDeal['stage']) => {
    await updateDoc(doc(db, 'crm_deals', deal.id), {
      stage: nextStage,
    });
    if (nextStage === 'Confirmed') {
      await postJournalEntryFromEvent({
        referenceId: `B2B-${deal.id.slice(0, 5).toUpperCase()}`,
        sourceModule: 'Booking',
        description: `B2B Charter Confirmed: ${deal.companyName} (${deal.paxCount} Pax)`,
        grossAmount: deal.estimatedValueIDR,
        cogsAmount: 0,
        tourTitle: deal.tourTitle,
        department: 'Tour Operations',
      });
    }
  };

  const handleDeleteDeal = async (dealId: string) => {
    await deleteDoc(doc(db, 'crm_deals', dealId));
  };

  const totalLifetimeSpendIDR = unifiedContacts.reduce((s, c) => s + (c.lifetimeSpendIDR || 0), 0);
  const totalPipelineValueIDR = deals.reduce((s, d) => s + Number(d.estimatedValueIDR || 0), 0);
  const vipCount = unifiedContacts.filter((c) => c.segment === 'VIP').length;

  return (
    <div className="space-y-5 font-sans">
      {/* Compact Top Navigation Bar */}
      <div className="bg-[#FAFBFD] border border-[#EEF2F6] rounded-2xl px-4 py-3 flex flex-col xl:flex-row xl:items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 xl:pb-0">
          {[
            { id: 'directory', label: `Travelers (${unifiedContacts.length})`, icon: Users },
            { id: 'agents', label: `Referring Agents (${agentStats.length})`, icon: UserCheck },
            { id: 'pipeline', label: `B2B & Group Deals (${deals.length})`, icon: Briefcase },
            {
              id: 'chat',
              label: `Inquiries (${chatInquiries.length})`,
              icon: MessageSquare,
              badge: chatInquiries.filter((i: any) => i.status === 'new').length,
            },
          ].map((t) => {
            const Icon = t.icon;
            const isActive = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setActiveTab(t.id as any)}
                className={`flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  isActive
                    ? 'bg-brand-soft text-primary font-semibold'
                    : 'text-slate-500 font-medium hover:bg-slate-100/70 hover:text-slate-900'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{t.label}</span>
                {Boolean(t.badge) && (
                  <span className="px-1.5 py-0.2 rounded text-[10px] font-mono font-bold bg-amber-500 text-white">
                    {t.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 shrink-0">
          <div className="inline-flex rounded-xl bg-white p-0.5 border border-[#EEF2F6]">
            {(['IDR', 'USD'] as const).map((curr) => (
              <button
                key={curr}
                onClick={() => setCurrency(curr)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-mono transition-colors cursor-pointer ${
                  currency === curr
                    ? 'bg-brand-soft text-primary font-semibold'
                    : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                {curr === 'IDR' ? 'IDR (Rp)' : 'USD ($)'}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => syncCoreBookingsToPlugins(bookings, tours)}
            disabled={isSyncingPlugins}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-[#EEF2F6] hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isSyncingPlugins ? 'animate-spin' : ''}`} />
            <span>{isSyncingPlugins ? 'Syncing...' : 'Sync Bookings'}</span>
          </button>

          {activeTab === 'agents' && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowTierSettings((prev) => !prev)}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors ${
                  showTierSettings
                    ? 'bg-slate-900 border-slate-900 text-white'
                    : 'bg-white border-slate-200 hover:bg-slate-50 text-slate-700'
                }`}
              >
                <Sliders className="w-3.5 h-3.5" />
                <span>Commission Tiers</span>
              </button>
              <button
                type="button"
                onClick={openNewAgentModal}
                className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-primary hover:bg-primary-hover text-white text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Agent</span>
              </button>
            </div>
          )}

          {activeTab === 'pipeline' && (
            <button
              type="button"
              onClick={() => setShowNewDealModal(true)}
              className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-primary hover:bg-primary-hover text-white text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>New B2B Deal</span>
            </button>
          )}

          {activeTab === 'directory' && (
            <button
              type="button"
              onClick={() => setShowNewContactModal(true)}
              className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-primary hover:bg-primary-hover text-white text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Traveler</span>
            </button>
          )}
        </div>
      </div>

      {/* Compact 4-Metric KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-[#FAFBFD] p-5 rounded-2xl border border-[#EEF2F6]">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Booked Travelers</div>
          <div className="text-2xl font-bold tabular-nums text-primary mt-2">
            {unifiedContacts.length}
          </div>
          <div className="text-xs text-slate-400 mt-2">
            {vipCount} VIP Tier Guests
          </div>
        </div>

        <div className="bg-[#FAFBFD] p-5 rounded-2xl border border-[#EEF2F6]">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Total Customer LTV</div>
          <div className="text-2xl font-bold tabular-nums text-primary mt-2 truncate">
            {formatAccountingPrice(totalLifetimeSpendIDR, currency)}
          </div>
          <div className="text-xs text-slate-400 mt-2">
            From {bookings.filter((b) => b.status !== 'cancelled').length} active bookings
          </div>
        </div>

        <div className="bg-[#FAFBFD] p-5 rounded-2xl border border-[#EEF2F6]">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Partner Travel Agents</div>
          <div className="text-2xl font-bold tabular-nums text-primary mt-2">
            {agentStats.length}
          </div>
          <div className="text-xs text-slate-400 mt-2">
            Commission-tracked partners
          </div>
        </div>

        <div className="bg-[#FAFBFD] p-5 rounded-2xl border border-[#EEF2F6]">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Active B2B Pipeline</div>
          <div className="text-2xl font-bold tabular-nums text-primary mt-2 truncate">
            {formatAccountingPrice(totalPipelineValueIDR, currency)}
          </div>
          <div className="text-xs text-slate-400 mt-2">
            {deals.length} custom group deals
          </div>
        </div>
      </div>

      {/* TAB 1: 360° Traveler Directory */}
      {activeTab === 'directory' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          <div className="lg:col-span-2 bg-white rounded-2xl border border-[#EEF2F6] overflow-hidden">
            <div className="p-3.5 border-b border-[#EEF2F6] bg-[#FAFBFD] flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="relative flex-1">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  placeholder="Search guest name, CUS-ID, email, country, or agent..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full pl-8 pr-3 py-1.5 rounded-xl bg-white border border-[#EEF2F6] text-xs outline-none focus:border-primary"
                />
              </div>
              <div className="flex items-center gap-1 bg-white border border-[#EEF2F6] p-1 rounded-xl">
                {['All', 'VIP', 'Repeat', 'Explorer'].map((seg) => (
                  <button
                    key={seg}
                    type="button"
                    onClick={() => setSelectedSegment(seg)}
                    className={`px-2.5 py-1 rounded-lg text-xs cursor-pointer transition-colors ${
                      selectedSegment === seg
                        ? 'bg-brand-soft text-primary font-semibold'
                        : 'text-slate-500 font-medium hover:text-slate-900'
                    }`}
                  >
                    {seg}
                  </button>
                ))}
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-[10px] font-bold uppercase text-slate-500">
                    <th className="py-2.5 px-4">Traveler / Customer ID</th>
                    <th className="py-2.5 px-3">Attribution / Origin</th>
                    <th className="py-2.5 px-3">Booked Experience</th>
                    <th className="py-2.5 px-4 text-right">Lifetime Spend</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {filteredContacts.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-8 text-center text-slate-400">
                        No traveler profiles found. Create a booking to automatically populate guest records.
                      </td>
                    </tr>
                  ) : (
                    filteredContacts.map((c) => (
                      <tr
                        key={c.id}
                        onClick={() => setSelectedContact(c)}
                        className={`cursor-pointer transition-colors ${
                          selectedContact?.id === c.id
                            ? 'bg-brand-soft/60'
                            : 'hover:bg-slate-50'
                        }`}
                      >
                        <td className="py-2.5 px-4">
                          <div className="font-semibold text-slate-900">{c.fullName}</div>
                          <div className="flex items-center gap-1.5 mt-0.5">
                            <span className="font-mono text-[10px] font-bold text-blue-700 bg-blue-50 px-1.5 py-0.2 rounded">
                              {c.customerId}
                            </span>
                            <span className="text-[11px] text-slate-500 font-mono truncate max-w-[160px]">
                              {c.email || c.phone}
                            </span>
                          </div>
                        </td>
                        <td className="py-2.5 px-3">
                          <span
                            className={`px-2 py-0.5 rounded text-[10px] font-bold inline-block ${
                              c.agentName
                                ? 'bg-amber-50 text-amber-800 border border-amber-200'
                                : c.isWalkIn
                                ? 'bg-purple-50 text-purple-800 border border-purple-200'
                                : 'bg-slate-100 text-slate-700'
                            }`}
                          >
                            {c.source || 'Direct'}
                          </span>
                          <div className="text-[10px] text-slate-400 mt-0.5">
                            {c.segment} · {c.nationality}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-slate-700">
                          <div className="truncate max-w-[190px] font-medium">{c.lastTourTitle}</div>
                          <div className="text-[10px] font-mono text-slate-400">
                            {c.lastBookingDate} · {c.bookingsCount} booking(s)
                          </div>
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono tabular-nums font-bold text-emerald-700 whitespace-nowrap">
                          {formatAccountingPrice(c.lifetimeSpendIDR, currency)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* 360° Guest Inspector Drawer */}
          <div className="bg-white rounded-xl border border-slate-200 p-5">
            {selectedContact ? (
              <div className="space-y-4">
                <div className="flex items-start justify-between border-b border-slate-100 pb-3">
                  <div>
                    <span className="text-[10px] font-mono font-bold uppercase text-blue-700 bg-blue-50 px-2 py-0.5 rounded">
                      {selectedContact.customerId} · {selectedContact.segment}
                    </span>
                    <h3 className="text-base font-bold text-slate-900 mt-1.5">
                      {selectedContact.fullName}
                    </h3>
                    <p className="text-xs text-slate-500">
                      Origin: {selectedContact.nationality} · {selectedContact.source || 'Direct'}
                    </p>
                    {selectedContact.agentName && (
                      <div className="mt-1.5 inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-900 text-white text-[10px] font-semibold">
                        <Lock className="w-2.5 h-2.5" />
                        <span>Locked Referral: {selectedContact.agentName}</span>
                      </div>
                    )}
                  </div>
                  <Award className="w-5 h-5 text-amber-500 shrink-0" />
                </div>

                <div className="grid grid-cols-2 gap-2.5 font-mono tabular-nums">
                  <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                    <div className="text-[10px] font-sans text-slate-500">Lifetime Spend</div>
                    <div className="text-sm font-bold text-emerald-700 mt-0.5">
                      {formatAccountingPrice(selectedContact.lifetimeSpendIDR, currency)}
                    </div>
                  </div>
                  <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                    <div className="text-[10px] font-sans text-slate-500">Bookings</div>
                    <div className="text-sm font-bold text-slate-900 mt-0.5">
                      {selectedContact.bookingsCount} {selectedContact.bookingsCount === 1 ? 'Trip' : 'Trips'}
                    </div>
                  </div>
                </div>

                <div className="space-y-2 text-xs">
                  <div className="flex items-center gap-2 text-slate-700">
                    <Mail className="w-3.5 h-3.5 text-slate-400" />
                    <span className="font-mono">{selectedContact.email || '—'}</span>
                  </div>
                  <div className="flex items-center gap-2 text-slate-700">
                    <Phone className="w-3.5 h-3.5 text-slate-400" />
                    <span className="font-mono">{selectedContact.phone || '—'}</span>
                  </div>
                  <div className="flex items-center gap-2 text-slate-700">
                    <Globe className="w-3.5 h-3.5 text-slate-400" />
                    <span>Notes: {selectedContact.dietaryNotes || 'None reported'}</span>
                  </div>
                  {selectedContact.rfidTagUid && (
                    <div className="flex items-center gap-2 text-emerald-700 font-mono text-[11px] font-semibold">
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                      <span>RFID Linked: {selectedContact.rfidTagUid}</span>
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div className="h-full flex flex-col items-center justify-center text-center py-10 text-slate-400">
                <Users className="w-7 h-7 mb-2 stroke-1" />
                <p className="text-xs font-semibold text-slate-600">Select a traveler profile</p>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  View unified Customer ID, booked items, agent attribution, and RFID tag status.
                </p>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: Referring Agents & Partners Directory */}
      {activeTab === 'agents' && (
        <div className="space-y-4">
          {/* Performance Commission Tiers Overview & Editor */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Layers className="w-4 h-4 text-slate-900" />
                <div>
                  <h3 className="text-xs font-semibold text-slate-900">
                    Performance-Based Commission Tiers
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    Agents auto-upgrade as redeemed bookings or redeemed sales meet tier thresholds, or can be manually overridden per agent.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowTierSettings((prev) => !prev)}
                className="self-start sm:self-auto px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-[11px] font-semibold text-slate-700 cursor-pointer"
              >
                {showTierSettings ? 'Hide Tier Editor' : 'Adjust Tiers'}
              </button>
            </div>

            {tierNotice && (
              <div
                className={`px-3 py-2 rounded-lg text-xs font-medium border ${
                  tierNotice.type === 'success'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                    : 'bg-rose-50 border-rose-200 text-rose-800'
                }`}
              >
                {tierNotice.text}
              </div>
            )}

            {!showTierSettings ? (
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
                {commissionTiers.map((tier) => (
                  <div
                    key={tier.id}
                    className="p-3 rounded-lg bg-slate-50/80 border border-slate-200/80 space-y-1"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-slate-900">{tier.name}</span>
                      <span className="text-xs font-bold tabular-nums text-slate-900">
                        {tier.percentageRate}%
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-500 tabular-nums">
                      Fixed: {formatAccountingPrice(tier.fixedPerProductIDR, currency)} / item
                    </div>
                    <div className="text-[10px] text-slate-400 tabular-nums">
                      ≥ {tier.minBookings} redeemed or ≥ {formatAccountingPrice(tier.minRevenueIDR, currency)}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="space-y-3 pt-1">
                <div className="overflow-x-auto border border-slate-200 rounded-lg">
                  <table className="w-full text-left text-xs tabular-nums">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-medium text-slate-500">
                        <th className="py-2 px-3">Tier Name</th>
                        <th className="py-2 px-3">Min Redeemed Bookings</th>
                        <th className="py-2 px-3">Min Redeemed Sales (IDR)</th>
                        <th className="py-2 px-3">Percentage (%)</th>
                        <th className="py-2 px-3">Fixed / Product (IDR)</th>
                        <th className="py-2 px-3 text-right">Remove</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {tierDrafts.map((tier, idx) => (
                        <tr key={tier.id || idx}>
                          <td className="py-2 px-3">
                            <input
                              type="text"
                              value={tier.name}
                              onChange={(e) => {
                                const next = [...tierDrafts];
                                next[idx] = { ...next[idx], name: e.target.value };
                                setTierDrafts(next);
                              }}
                              className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-900 outline-none focus:border-slate-900"
                            />
                          </td>
                          <td className="py-2 px-3">
                            <input
                              type="number"
                              min={0}
                              value={tier.minBookings}
                              onChange={(e) => {
                                const next = [...tierDrafts];
                                next[idx] = { ...next[idx], minBookings: Math.max(0, Number(e.target.value) || 0) };
                                setTierDrafts(next);
                              }}
                              className="w-24 px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs outline-none focus:border-slate-900"
                            />
                          </td>
                          <td className="py-2 px-3">
                            <input
                              type="number"
                              min={0}
                              step={500000}
                              value={tier.minRevenueIDR}
                              onChange={(e) => {
                                const next = [...tierDrafts];
                                next[idx] = { ...next[idx], minRevenueIDR: Math.max(0, Number(e.target.value) || 0) };
                                setTierDrafts(next);
                              }}
                              className="w-36 px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs outline-none focus:border-slate-900"
                            />
                          </td>
                          <td className="py-2 px-3">
                            <input
                              type="number"
                              min={0}
                              max={100}
                              step={0.5}
                              value={tier.percentageRate}
                              onChange={(e) => {
                                const next = [...tierDrafts];
                                next[idx] = { ...next[idx], percentageRate: Math.max(0, Math.min(100, Number(e.target.value) || 0)) };
                                setTierDrafts(next);
                              }}
                              className="w-20 px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs outline-none focus:border-slate-900"
                            />
                          </td>
                          <td className="py-2 px-3">
                            <input
                              type="number"
                              min={0}
                              step={10000}
                              value={tier.fixedPerProductIDR}
                              onChange={(e) => {
                                const next = [...tierDrafts];
                                next[idx] = { ...next[idx], fixedPerProductIDR: Math.max(0, Number(e.target.value) || 0) };
                                setTierDrafts(next);
                              }}
                              className="w-32 px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs outline-none focus:border-slate-900"
                            />
                          </td>
                          <td className="py-2 px-3 text-right">
                            <button
                              type="button"
                              disabled={tierDrafts.length <= 1}
                              onClick={() => setTierDrafts(tierDrafts.filter((_, i) => i !== idx))}
                              className="p-1.5 text-slate-400 hover:text-rose-600 disabled:opacity-30 cursor-pointer"
                              title="Remove Tier"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setTierDrafts([
                          ...tierDrafts,
                          {
                            id: `tier_${Date.now()}`,
                            name: `Tier ${tierDrafts.length + 1}`,
                            minBookings: (tierDrafts[tierDrafts.length - 1]?.minBookings || 0) + 15,
                            minRevenueIDR: (tierDrafts[tierDrafts.length - 1]?.minRevenueIDR || 0) + 50000000,
                            percentageRate: Math.min(50, (tierDrafts[tierDrafts.length - 1]?.percentageRate || 10) + 5),
                            fixedPerProductIDR: (tierDrafts[tierDrafts.length - 1]?.fixedPerProductIDR || 100000) + 50000,
                          },
                        ])
                      }
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add Tier</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setTierDrafts(DEFAULT_COMMISSION_TIERS)}
                      className="px-3 py-1.5 rounded-lg text-xs font-medium text-slate-500 hover:text-slate-900 cursor-pointer"
                    >
                      Reset Defaults
                    </button>
                  </div>
                  <button
                    type="button"
                    disabled={isSavingTiers}
                    onClick={handleSaveTiers}
                    className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>{isSavingTiers ? 'Saving...' : 'Save Tier Schedule'}</span>
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Partner Agents Table */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs tabular-nums">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold text-[11px]">
                    <th className="py-2.5 px-4">Agent &amp; Agency</th>
                    <th className="py-2.5 px-3">Performance Tier</th>
                    <th className="py-2.5 px-3">Commission Rule</th>
                    <th className="py-2.5 px-3 text-center">Redeemed / Total</th>
                    <th className="py-2.5 px-3 text-right">Gross Volume</th>
                    <th className="py-2.5 px-3 text-right">Commission</th>
                    <th className="py-2.5 px-3 text-right">Net Revenue</th>
                    <th className="py-2.5 px-4 text-right">Manage</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {agentStats.map((ag) => (
                    <tr key={ag.id} className="hover:bg-slate-50/80">
                      <td className="py-2.5 px-4">
                        <div className="font-semibold text-slate-900">{ag.name}</div>
                        <div className="text-[11px] text-slate-500">
                          {ag.agencyName}
                          {ag.phone !== '—' ? ` · ${ag.phone}` : ag.email !== '—' ? ` · ${ag.email}` : ''}
                        </div>
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="inline-flex items-center gap-1.5">
                          <span className="px-2 py-0.5 rounded-md bg-slate-900 text-white text-[10px] font-semibold">
                            {ag.resolvedTier.name}
                          </span>
                          <span className="text-[10px] text-slate-500">
                            {ag.tierMode === 'manual' ? 'Manual' : 'Auto'}
                          </span>
                        </div>
                        {ag.tierMode !== 'manual' && ag.nextTier && (
                          <div className="text-[10px] text-slate-400 mt-0.5">
                            {ag.redeemedBookingsCount}/{ag.nextTier.minBookings} redeemed → {ag.nextTier.name}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="font-medium text-slate-800">
                          {COMMISSION_TYPE_LABELS[ag.commissionType]}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {ag.commissionType === 'percentage' && `${ag.commissionRate}% (Tier: ${ag.resolvedTier.percentageRate}%)`}
                          {ag.commissionType === 'fixed_per_product' &&
                            `${formatAccountingPrice(ag.fixedCommissionPerProductIDR, currency)} / product`}
                          {ag.commissionType === 'custom' &&
                            `${formatAccountingPrice(ag.customCommissionIDR, currency)} flat`}
                          {ag.commissionType === 'manual' && 'Entered per booking'}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-center font-semibold text-slate-800">
                        <span className="text-emerald-700">{ag.redeemedBookingsCount}</span>
                        <span className="text-slate-400"> / {ag.bookingsCount}</span>
                      </td>
                      <td className="py-2.5 px-3 text-right text-slate-900 whitespace-nowrap">
                        {formatAccountingPrice(ag.grossSalesIDR, currency)}
                      </td>
                      <td className="py-2.5 px-3 text-right whitespace-nowrap">
                        <span className="font-semibold text-emerald-700 block">
                          {formatAccountingPrice(ag.commissionEarnedIDR, currency)}
                        </span>
                        {ag.commissionPendingIDR > 0 && (
                          <span
                            className="text-[10px] font-medium text-amber-700 block"
                            title="Pending until band is redeemed or +1 day after no-show"
                          >
                            Pending: {formatAccountingPrice(ag.commissionPendingIDR, currency)}
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right font-semibold text-emerald-700 whitespace-nowrap">
                        {formatAccountingPrice(ag.netRevenueIDR, currency)}
                      </td>
                      <td className="py-2.5 px-4 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => openEditAgentModal(ag)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-medium cursor-pointer"
                        >
                          <Edit2 className="w-3 h-3" />
                          <span>{ag.isRegistered ? 'Edit' : 'Configure'}</span>
                        </button>
                      </td>
                    </tr>
                  ))}
                  {agentStats.length === 0 && (
                    <tr>
                      <td colSpan={8} className="py-8 text-center text-slate-400 text-xs">
                        No partner agents registered yet. Click &quot;Add Agent&quot; above or add one during booking creation.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: B2B & Group Charter Sales Kanban */}
      {activeTab === 'pipeline' && (
        <div className="grid grid-cols-1 md:grid-cols-3 xl:grid-cols-5 gap-3">
          {DEAL_STAGES.map((stage) => {
            const stageDeals = deals.filter((d) => d.stage === stage);
            const stageTotalIDR = stageDeals.reduce((s, d) => s + Number(d.estimatedValueIDR || 0), 0);

            return (
              <div
                key={stage}
                className="bg-slate-100/80 rounded-xl p-3 border border-slate-200 flex flex-col gap-2.5"
              >
                <div className="flex items-center justify-between px-1">
                  <div>
                    <h4 className="text-xs font-bold text-slate-900">{stage}</h4>
                    <p className="text-[11px] font-mono tabular-nums text-slate-500">
                      {stageDeals.length} deals · {formatAccountingPrice(stageTotalIDR, currency)}
                    </p>
                  </div>
                </div>

                <div className="space-y-2">
                  {stageDeals.map((deal) => {
                    const currentIdx = DEAL_STAGES.indexOf(deal.stage);
                    const nextStage =
                      currentIdx < DEAL_STAGES.length - 1
                        ? DEAL_STAGES[currentIdx + 1]
                        : null;

                    return (
                      <div
                        key={deal.id}
                        className="bg-white p-3.5 rounded-lg border border-slate-200 shadow-2xs space-y-2"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="text-[11px] font-mono text-blue-700 font-semibold">
                            {deal.companyName} · {deal.paxCount} Pax
                          </div>
                          <button
                            type="button"
                            onClick={() => handleDeleteDeal(deal.id)}
                            className="text-slate-300 hover:text-rose-600"
                            title="Delete Deal"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        <h5 className="text-xs font-bold text-slate-900 leading-snug">
                          {deal.title}
                        </h5>
                        <div className="text-[11px] text-slate-500">
                          Contact: {deal.contactPerson}
                        </div>
                        <div className="flex items-center justify-between pt-2 border-t border-slate-100 font-mono text-xs tabular-nums">
                          <span className="font-bold text-slate-900">
                            {formatAccountingPrice(deal.estimatedValueIDR, currency)}
                          </span>
                          <span className="text-[10px] text-slate-400">{deal.expectedDate}</span>
                        </div>
                        {nextStage && (
                          <button
                            type="button"
                            onClick={() => handleAdvanceDealStage(deal, nextStage)}
                            className="w-full flex items-center justify-center gap-1 py-1.5 px-2.5 rounded-lg bg-primary hover:bg-primary-hover text-white text-[11px] font-semibold cursor-pointer transition-colors"
                          >
                            <span>Move to {nextStage}</span>
                            <ArrowRight className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                  {stageDeals.length === 0 && (
                    <div className="py-6 text-center text-[11px] text-slate-400 border border-dashed border-slate-200 rounded-lg">
                      No deals in {stage}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* TAB 4: Guest Conversations & Inquiries */}
      {activeTab === 'chat' && (
        <div className="space-y-3">
          <div className="flex flex-col sm:flex-row items-center justify-between gap-3 bg-white p-3 rounded-xl border border-slate-200">
            <div className="flex flex-wrap items-center gap-1.5">
              {[
                { id: 'all', label: 'All Inquiries' },
                { id: 'new', label: 'New / Unanswered' },
                { id: 'replied', label: 'Replied' },
                { id: 'converted', label: 'Converted to Booking' },
                { id: 'closed', label: 'Closed' },
              ].map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setInquiryFilter(f.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                    inquiryFilter === f.id
                      ? 'bg-primary text-white'
                      : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            <div className="relative w-full sm:w-64">
              <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                placeholder="Search messages, names..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-9 pr-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs outline-none focus:border-blue-500"
              />
            </div>
          </div>

          <div className="space-y-3">
            {chatInquiries.length === 0 ? (
              <div className="bg-white p-10 text-center rounded-xl border border-slate-200 space-y-2">
                <MessageSquare className="w-7 h-7 text-slate-400 mx-auto" />
                <h4 className="text-sm font-bold text-slate-800">No Inquiries Yet</h4>
                <p className="text-xs text-slate-500 max-w-sm mx-auto">
                  Customer questions submitted from tour pages appear here automatically.
                </p>
              </div>
            ) : (
              chatInquiries
                .filter((inq: any) => {
                  if (inquiryFilter !== 'all' && inq.status !== inquiryFilter) return false;
                  if (!searchQuery.trim()) return true;
                  const q = searchQuery.toLowerCase();
                  return (
                    (inq.customerName || inq.userName || '').toLowerCase().includes(q) ||
                    (inq.email || inq.userEmail || '').toLowerCase().includes(q) ||
                    (inq.message || '').toLowerCase().includes(q) ||
                    (inq.tourTitle || inq.planTitle || '').toLowerCase().includes(q)
                  );
                })
                .map((inq: any) => {
                  const guestName = inq.customerName || inq.userName || 'Guest Traveler';
                  const guestEmail = inq.email || inq.userEmail || '';
                  const guestPhone = inq.phone || inq.userPhone || '';
                  const interest = inq.tourTitle || inq.planTitle || inq.subject || 'Tour Inquiry';
                  const status = inq.status || 'new';

                  return (
                    <div
                      key={inq.id}
                      className="bg-white p-4 rounded-xl border border-slate-200 space-y-3"
                    >
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
                        <div>
                          <div className="flex items-center gap-2">
                            <h4 className="text-sm font-bold text-slate-900">{guestName}</h4>
                            <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-slate-100 text-slate-700">
                              {status}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 font-mono mt-0.5">
                            {guestEmail && <span>{guestEmail}</span>}
                            {guestPhone && <span>• {guestPhone}</span>}
                            <span className="text-blue-600 font-sans font-semibold">• {interest}</span>
                          </div>
                        </div>

                        <select
                          value={status}
                          onChange={async (e) => {
                            await updateDoc(doc(db, 'inquiries', inq.id), {
                              status: e.target.value,
                              updatedAt: serverTimestamp(),
                            });
                          }}
                          className="bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1 text-xs font-semibold text-slate-700 outline-none cursor-pointer"
                        >
                          <option value="new">New</option>
                          <option value="replied">Replied</option>
                          <option value="converted">Converted to Booking</option>
                          <option value="closed">Closed</option>
                        </select>
                      </div>

                      <div className="bg-slate-50 p-3 rounded-lg text-xs text-slate-700">
                        {inq.message || inq.notes || 'No message body provided.'}
                      </div>

                      <div className="flex items-center justify-end gap-2">
                        {guestPhone && (
                          <a
                            href={`https://wa.me/${guestPhone.replace(/[^0-9]/g, '')}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold"
                          >
                            <MessageCircle className="w-3.5 h-3.5" />
                            <span>WhatsApp</span>
                          </a>
                        )}
                        {guestEmail && (
                          <a
                            href={`mailto:${guestEmail}`}
                            className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs font-semibold"
                          >
                            <Mail className="w-3.5 h-3.5" />
                            <span>Email</span>
                          </a>
                        )}
                      </div>
                    </div>
                  );
                })
            )}
          </div>
        </div>
      )}

      {/* Modal: New Traveler Profile */}
      {showNewContactModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 max-w-md w-full overflow-hidden shadow-xl">
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200">
              <h3 className="text-sm font-bold text-slate-900">Add Traveler Profile</h3>
              <button
                type="button"
                onClick={() => setShowNewContactModal(false)}
                className="p-1 text-slate-400 hover:text-slate-600"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleAddContact} className="p-5 space-y-3 text-xs">
              {unifiedContacts.length > 0 && (
                <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                    Search Existing Traveler (Check / Load Profile)
                  </label>
                  <EntitySearchCombobox
                    size="xs"
                    options={unifiedContacts.map((c) => ({
                      id: c.customerId || c.id,
                      label: c.fullName,
                      category: c.segment || 'Customer',
                      sublabel: [c.phone, c.email].filter(Boolean).join(' · ') || c.customerId,
                      meta: c.nationality || undefined,
                      keywords: `${c.customerId || ''} ${c.fullName} ${c.email || ''} ${c.phone || ''} ${c.nationality || ''}`,
                      data: c,
                    }))}
                    placeholder="Search existing customer by name, CUS-ID, phone, email..."
                    emptyLabel="No existing traveler matches — create new below"
                    onSelect={(opt) => {
                      if (!opt?.data) return;
                      const c = opt.data;
                      setContactForm({
                        ...contactForm,
                        fullName: c.fullName || '',
                        email: c.email === '—' ? '' : c.email || '',
                        phone: c.phone === '—' ? '' : c.phone || '',
                        nationality: c.nationality === '—' ? '' : c.nationality || '',
                        segment: (c.segment as any) || 'Explorer',
                      });
                    }}
                  />
                </div>
              )}
              <div>
                <label className="block font-bold text-slate-700 mb-1">Full Name</label>
                <input
                  type="text"
                  required
                  placeholder="Guest full name..."
                  value={contactForm.fullName}
                  onChange={(e) => setContactForm({ ...contactForm, fullName: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Email</label>
                  <input
                    type="email"
                    placeholder="guest@email.com"
                    value={contactForm.email}
                    onChange={(e) => setContactForm({ ...contactForm, email: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Phone / WhatsApp</label>
                  <input
                    type="text"
                    placeholder="+62..."
                    value={contactForm.phone}
                    onChange={(e) => setContactForm({ ...contactForm, phone: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 font-mono"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Country</label>
                  <input
                    type="text"
                    placeholder="e.g. Indonesia"
                    value={contactForm.nationality}
                    onChange={(e) => setContactForm({ ...contactForm, nationality: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Segment</label>
                  <select
                    value={contactForm.segment}
                    onChange={(e) => setContactForm({ ...contactForm, segment: e.target.value as any })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300"
                  >
                    <option value="Explorer">Explorer</option>
                    <option value="VIP">VIP</option>
                    <option value="Repeat">Repeat</option>
                    <option value="Corporate">Corporate</option>
                  </select>
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setShowNewContactModal(false)}
                  className="px-3.5 py-1.5 rounded-lg bg-slate-100 text-slate-700 font-bold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-3.5 py-1.5 rounded-lg bg-primary hover:bg-primary-hover text-white font-semibold cursor-pointer transition-colors"
                >
                  Save Profile
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Add / Edit Partner Agent */}
      {showNewAgentModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 max-w-lg w-full overflow-hidden shadow-xl">
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  {editingAgentId ? 'Edit Partner Travel Agent' : 'Add Partner Travel Agent'}
                </h3>
                <p className="text-[11px] text-slate-500">
                  Configure default commission structure and performance tier mode
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setShowNewAgentModal(false);
                  setEditingAgentId(null);
                }}
                className="p-1 text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveAgent} className="p-5 space-y-4 text-xs">
              {agentFormError && (
                <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-700 flex items-start gap-2">
                  <X className="w-3.5 h-3.5 shrink-0 mt-0.5 text-red-600" />
                  <span>{agentFormError}</span>
                </div>
              )}
              {!editingAgentId && agentStats.length > 0 && (
                <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                    Load Existing Agent (Edit or Configure Tier)
                  </label>
                  <EntitySearchCombobox
                    size="xs"
                    options={agentStats.map((ag) => ({
                      id: ag.id,
                      label: ag.name,
                      category: ag.agencyName || 'Agent',
                      sublabel: [ag.phone !== '—' ? ag.phone : '', ag.email !== '—' ? ag.email : ''].filter(Boolean).join(' · ') || undefined,
                      meta: ag.resolvedTier?.name || undefined,
                      keywords: `${ag.name} ${ag.agencyName || ''} ${ag.phone || ''} ${ag.email || ''}`,
                      data: ag,
                    }))}
                    placeholder="Search existing agent by name, agency, phone, or email..."
                    emptyLabel="No existing agent matches — create new below"
                    onSelect={(opt) => {
                      if (!opt?.data) return;
                      openEditAgentModal(opt.data);
                    }}
                  />
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Agent Name</label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Made Sujana"
                    value={agentForm.name}
                    onChange={(e) => setAgentForm({ ...agentForm, name: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 outline-none focus:border-slate-900"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Agency / Company</label>
                  <input
                    type="text"
                    placeholder="e.g. Bali Sun Travel"
                    value={agentForm.agencyName}
                    onChange={(e) => setAgentForm({ ...agentForm, agencyName: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 outline-none focus:border-slate-900"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Phone / WhatsApp</label>
                  <input
                    type="text"
                    placeholder="+62..."
                    value={agentForm.phone}
                    onChange={(e) => setAgentForm({ ...agentForm, phone: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 outline-none focus:border-slate-900 tabular-nums"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Email</label>
                  <input
                    type="email"
                    placeholder="agent@agency.com"
                    value={agentForm.email}
                    onChange={(e) => setAgentForm({ ...agentForm, email: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 outline-none focus:border-slate-900"
                  />
                </div>
              </div>

              {/* Commission Type Selector */}
              <div className="pt-2 border-t border-slate-100 space-y-2.5">
                <label className="block font-semibold text-slate-800">Default Commission Type</label>
                <div className="grid grid-cols-2 gap-2">
                  {(
                    ['percentage', 'fixed_per_product', 'custom', 'manual'] as CommissionType[]
                  ).map((ct) => {
                    const active = agentForm.commissionType === ct;
                    return (
                      <button
                        key={ct}
                        type="button"
                        onClick={() => setAgentForm({ ...agentForm, commissionType: ct })}
                        className={`px-3 py-2 rounded-lg border text-left transition-colors cursor-pointer ${
                          active
                            ? 'bg-slate-900 border-slate-900 text-white font-semibold'
                            : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        <div className="text-xs">{COMMISSION_TYPE_LABELS[ct]}</div>
                      </button>
                    );
                  })}
                </div>

                {agentForm.commissionType === 'percentage' && (
                  <div>
                    <label className="block font-medium text-slate-600 mb-1">
                      Default Percentage Rate (%)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      step={0.5}
                      value={agentForm.commissionRate}
                      onChange={(e) =>
                        setAgentForm({ ...agentForm, commissionRate: Number(e.target.value) })
                      }
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 outline-none focus:border-slate-900 tabular-nums"
                    />
                  </div>
                )}

                {agentForm.commissionType === 'fixed_per_product' && (
                  <div>
                    <label className="block font-medium text-slate-600 mb-1">
                      Fixed Commission per Product / Unit (IDR)
                    </label>
                    <input
                      type="number"
                      min={0}
                      step={10000}
                      value={agentForm.fixedCommissionPerProductIDR}
                      onChange={(e) =>
                        setAgentForm({
                          ...agentForm,
                          fixedCommissionPerProductIDR: Number(e.target.value),
                        })
                      }
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 outline-none focus:border-slate-900 tabular-nums"
                    />
                  </div>
                )}

                {agentForm.commissionType === 'custom' && (
                  <div>
                    <label className="block font-medium text-slate-600 mb-1">
                      Custom Flat Commission per Booking (IDR)
                    </label>
                    <input
                      type="number"
                      min={0}
                      step={10000}
                      value={agentForm.customCommissionIDR}
                      onChange={(e) =>
                        setAgentForm({
                          ...agentForm,
                          customCommissionIDR: Number(e.target.value),
                        })
                      }
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 outline-none focus:border-slate-900 tabular-nums"
                    />
                  </div>
                )}

                {agentForm.commissionType === 'manual' && (
                  <p className="text-[11px] text-slate-500 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
                    Staff will enter the exact commission amount manually during each booking or POS checkout.
                  </p>
                )}
              </div>

              {/* Performance Tier Assignment Mode */}
              <div className="pt-2 border-t border-slate-100 space-y-2.5">
                <label className="block font-semibold text-slate-800">Performance Tier Mode</label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setAgentForm({ ...agentForm, tierMode: 'auto' })}
                    className={`px-3 py-2 rounded-lg border text-left cursor-pointer transition-colors ${
                      agentForm.tierMode === 'auto'
                        ? 'bg-slate-900 border-slate-900 text-white font-semibold'
                        : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <div className="text-xs">Auto by Performance</div>
                    <div
                      className={`text-[10px] mt-0.5 ${
                        agentForm.tierMode === 'auto' ? 'text-slate-300' : 'text-slate-400'
                      }`}
                    >
                      Upgrades from redeemed sales
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setAgentForm({
                        ...agentForm,
                        tierMode: 'manual',
                        tierId: agentForm.tierId || commissionTiers[0]?.id || '',
                      })
                    }
                    className={`px-3 py-2 rounded-lg border text-left cursor-pointer transition-colors ${
                      agentForm.tierMode === 'manual'
                        ? 'bg-slate-900 border-slate-900 text-white font-semibold'
                        : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <div className="text-xs">Manual Tier Override</div>
                    <div
                      className={`text-[10px] mt-0.5 ${
                        agentForm.tierMode === 'manual' ? 'text-slate-300' : 'text-slate-400'
                      }`}
                    >
                      Assign fixed tier level
                    </div>
                  </button>
                </div>

                {agentForm.tierMode === 'manual' && (
                  <div>
                    <label className="block font-medium text-slate-600 mb-1">Assigned Tier</label>
                    <select
                      value={agentForm.tierId}
                      onChange={(e) => {
                        const chosen = commissionTiers.find((t) => t.id === e.target.value);
                        setAgentForm({
                          ...agentForm,
                          tierId: e.target.value,
                          ...(chosen
                            ? {
                                commissionRate: chosen.percentageRate,
                                fixedCommissionPerProductIDR: chosen.fixedPerProductIDR,
                              }
                            : {}),
                        });
                      }}
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white outline-none focus:border-slate-900"
                    >
                      {commissionTiers.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name} — {t.percentageRate}% / Fixed {formatAccountingPrice(t.fixedPerProductIDR, currency)}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              {!editingAgentId && (
                <div className="rounded-xl border border-[#99F6E4] bg-[#F0FDFA]/70 p-3.5 space-y-2.5">
                  <label className="flex items-start gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={createAgentLogin}
                      onChange={(e) => setCreateAgentLogin(e.target.checked)}
                      className="mt-0.5 rounded border-slate-300 text-[#0F766E] focus:ring-[#0F766E]"
                    />
                    <div>
                      <span className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                        <KeyRound className="h-3.5 w-3.5 text-[#0F766E]" />
                        Auto-create Agent Login &amp; Password
                      </span>
                      <span className="text-[11px] text-slate-600 block">
                        Creates an account for <code className="font-mono">/agent/login</code> without signing you out.
                      </span>
                    </div>
                  </label>
                  {createAgentLogin && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div>
                        <label className="text-[11px] font-semibold text-slate-600 block mb-1">
                          Login Email (auto if blank)
                        </label>
                        <input
                          type="text"
                          readOnly
                          value={
                            agentForm.email.trim().toLowerCase() ||
                            deriveAgentLoginEmail('', agentForm.name.trim() || 'agent')
                          }
                          className="w-full px-2.5 py-1.5 rounded-lg border border-[#CCFBF1] bg-white font-mono text-[11px] text-slate-800"
                        />
                      </div>
                      <div>
                        <label className="text-[11px] font-semibold text-slate-600 block mb-1">
                          Generated Password
                        </label>
                        <div className="flex items-center gap-1">
                          <div className="relative flex-1">
                            <input
                              type={showAgentPassword ? 'text' : 'password'}
                              value={generatedAgentPassword}
                              onChange={(e) => setGeneratedAgentPassword(e.target.value)}
                              minLength={8}
                              className="w-full pl-2.5 pr-7 py-1.5 rounded-lg border border-[#CCFBF1] bg-white font-mono font-bold text-[11px] text-slate-950 outline-none focus:border-[#0F766E]"
                            />
                            <button
                              type="button"
                              onClick={() => setShowAgentPassword((p) => !p)}
                              className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                            >
                              {showAgentPassword ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                            </button>
                          </div>
                          <button
                            type="button"
                            onClick={() => setGeneratedAgentPassword(generateSecureAgentPassword(12))}
                            title="Regenerate password"
                            className="p-1.5 rounded-lg border border-[#99F6E4] bg-white text-[#0F766E] hover:bg-[#CCFBF1]/40 cursor-pointer"
                          >
                            <RefreshCw className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => {
                    setShowNewAgentModal(false);
                    setEditingAgentId(null);
                  }}
                  className="px-3.5 py-1.5 rounded-lg bg-slate-100 text-slate-700 font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSavingAgentLogin}
                  className="px-4 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white font-semibold cursor-pointer transition-colors"
                >
                  {isSavingAgentLogin
                    ? 'Saving...'
                    : editingAgentId
                    ? 'Update Agent'
                    : 'Save Agent'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: New B2B Charter Deal */}
      {showNewDealModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 max-w-md w-full overflow-hidden shadow-xl">
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200">
              <h3 className="text-sm font-bold text-slate-900">New B2B / Group Charter Deal</h3>
              <button
                type="button"
                onClick={() => setShowNewDealModal(false)}
                className="p-1 text-slate-400 hover:text-slate-600"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleAddDeal} className="p-5 space-y-3 text-xs">
              <div>
                <label className="block font-bold text-slate-700 mb-1">Charter / Group Deal Title</label>
                <input
                  type="text"
                  required
                  placeholder="Enter group booking or charter title..."
                  value={dealForm.title}
                  onChange={(e) => setDealForm({ ...dealForm, title: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Company / Agency</label>
                  <input
                    type="text"
                    required
                    placeholder="Organization name..."
                    value={dealForm.companyName}
                    onChange={(e) => setDealForm({ ...dealForm, companyName: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Contact Person</label>
                  <input
                    type="text"
                    required
                    placeholder="Contact name..."
                    value={dealForm.contactPerson}
                    onChange={(e) => setDealForm({ ...dealForm, contactPerson: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Group Size (Pax)</label>
                  <input
                    type="number"
                    required
                    value={dealForm.paxCount}
                    onChange={(e) => setDealForm({ ...dealForm, paxCount: Number(e.target.value) })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Estimated Value (IDR)</label>
                  <input
                    type="number"
                    required
                    placeholder="e.g. 15000000"
                    value={dealForm.estimatedValueIDR}
                    onChange={(e) => setDealForm({ ...dealForm, estimatedValueIDR: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 font-mono"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setShowNewDealModal(false)}
                  className="px-3.5 py-1.5 rounded-lg bg-slate-100 text-slate-700 font-bold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-3.5 py-1.5 rounded-lg bg-primary hover:bg-primary-hover text-white font-semibold cursor-pointer transition-colors"
                >
                  Create Deal
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      <AgentCredentialsModal
        credentials={createdAgentCredentials}
        onClose={() => setCreatedAgentCredentials(null)}
      />
    </div>
  );
}
