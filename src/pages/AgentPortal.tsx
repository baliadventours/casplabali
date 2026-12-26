import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  addDoc,
  collection,
  doc,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import { signOut } from 'firebase/auth';
import {
  AlertCircle,
  ArrowRight,
  BadgePercent,
  Banknote,
  Briefcase,
  Building2,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  CreditCard,
  Download,
  FileSpreadsheet,
  FileText,
  HandCoins,
  History,
  Landmark,
  LayoutDashboard,
  Loader2,
  LogOut,
  Menu,
  Minus,
  Package,
  Plus,
  Printer,
  Radio,
  Receipt,
  Search,
  Send,
  Settings,
  Trash2,
  Upload,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import { auth, db } from '../lib/firebase';
import { useAuth } from '../lib/AuthContext';
import { useSettings } from '../lib/SettingsContext';
import { useCompanySettings } from '../lib/companySettings';
import ModernDatePicker from '../components/ModernDatePicker';
import {
  AgentProductContract,
  BookedLineItem,
  Booking,
  Tour,
} from '../types';
import {
  CATEGORY_MODULES,
  CategoryModuleKey,
  CategoryProductDoc,
} from '../lib/categoryModules';
import {
  buildBookingInvoiceSummary,
  buildDeterministicInvoiceNumber,
  ensureBookingInvoice,
  getPaymentStatusMeta,
  resolveInvoiceAmounts,
} from '../lib/bookingPayment';
import { getRoleDisplayLabel, isManagerOrBoss, normalizeRole } from '../lib/rbac';
import BookingInvoiceModal from '../components/Admin/BookingInvoiceModal';
import { StoredWristbandDoc } from '../components/Admin/nfcHubHelpers';

type AgentPortalTab =
  | 'overview'
  | 'new-booking'
  | 'bookings'
  | 'contract-rates'
  | 'transactions'
  | 'invoices'
  | 'payment-form'
  | 'bank-profile';

interface AgentContractProfile {
  id: string;
  source: 'agents' | 'users';
  code: string;
  name: string;
  companyName: string;
  contactPerson: string;
  email: string;
  phone: string;
  channelType: 'AGENT' | 'OTA' | 'CORPORATE' | 'HOTEL';
  contractMode: 'commission' | 'net_rate';
  paymentMode: 'PREPAID' | 'DEPOSIT' | 'CREDIT_INVOICE';
  commissionRatePct: number;
  onSiteCommissionRatePct: number;
  creditLimitIDR: number;
  bankName: string;
  bankAccountNumber: string;
  bankAccountHolder: string;
  status: 'active' | 'paused';
  notes?: string;
  productContracts: Record<string, AgentProductContract>;
}

interface CatalogRateItem {
  id: string;
  sku: string;
  name: string;
  categoryKey: CategoryModuleKey;
  publishedPrice: number;
  childPublishedPrice: number;
  baseNetPrice: number;
  unitLabel: string;
  pricingBasis: 'commission' | 'net_rate';
  commissionPct: number;
  commissionAmountIDR: number;
  contractNetRateIDR: number;
  payablePerAdultIDR: number;
  payablePerChildIDR: number;
  agencyMarginPerAdultIDR: number;
  hasCustomOverride: boolean;
  redeemableItems?: any[];
}

export interface AgentPaymentSubmission {
  id: string;
  referenceCode: string;
  agentId: string;
  agentName: string;
  agentCompany: string;
  agentEmail: string;
  bookingIds: string[];
  invoiceNumbers: string[];
  amountIDR: number;
  paymentMethod: string;
  transferDate: string;
  senderBank: string;
  senderAccountName: string;
  transferReference: string;
  proofUrl?: string;
  proofFileName?: string;
  notes?: string;
  status: 'pending_verification' | 'verified' | 'rejected';
  verifiedAt?: string;
  verifiedBy?: string;
  rejectionReason?: string;
  submittedByUid: string;
  createdAt?: any;
}

const TIME_SLOTS = ['07:30', '08:00', '08:30', '09:00', '10:30', '13:00', '15:00'];

const PAYMENT_METHODS = [
  'Bank Transfer (BCA)',
  'Bank Transfer (Mandiri)',
  'Bank Transfer (BNI / BRI)',
  'QRIS',
  'Wise / International Transfer',
  'Cash at Counter',
];

const CATEGORY_LABELS: Record<CategoryModuleKey, string> = {
  package: 'Package',
  tour: 'Tour',
  boat: 'Boat',
  watersport: 'Watersport',
  fnb: 'F&B',
};

function formatIDR(val: number): string {
  return `Rp ${Math.round(Number(val || 0)).toLocaleString('id-ID')}`;
}

function normalizeCatKey(raw: any): CategoryModuleKey {
  if (
    raw === 'package' ||
    raw === 'tour' ||
    raw === 'boat' ||
    raw === 'watersport' ||
    raw === 'fnb'
  ) {
    return raw;
  }
  return 'tour';
}

function toTimestampMs(val: any): number {
  if (!val) return 0;
  if (typeof val === 'number') return val;
  if (typeof val === 'string') {
    const t = Date.parse(val);
    return Number.isFinite(t) ? t : 0;
  }
  if (typeof val?.toMillis === 'function') return val.toMillis();
  if (typeof val?.seconds === 'number') return val.seconds * 1000;
  return 0;
}

function formatDateShort(val: any): string {
  if (!val) return '—';
  if (typeof val === 'string' && /^\d{4}-\d{2}-\d{2}/.test(val)) {
    return val.slice(0, 10);
  }
  const ms = toTimestampMs(val);
  if (!ms) return String(val);
  return new Date(ms).toISOString().slice(0, 10);
}

function todayYmd(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function tomorrowYmd(): string {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function downloadCsvFile(filename: string, headers: string[], rows: Array<Array<string | number>>) {
  const escape = (cell: string | number) => {
    const s = String(cell ?? '');
    if (s.includes(',') || s.includes('"') || s.includes('\n')) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  };
  const csv = [headers.map(escape).join(','), ...rows.map((r) => r.map(escape).join(','))].join(
    '\n'
  );
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export default function AgentPortal() {
  const { user, profile, loading: authLoading } = useAuth();
  const { settings } = useSettings();
  const { company } = useCompanySettings();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const effectiveRole = normalizeRole(profile?.role, user?.email);
  const canAccessPortal =
    Boolean(user) &&
    (effectiveRole === 'agent' || isManagerOrBoss(effectiveRole, user?.email));

  const urlTab = searchParams.get('tab') as AgentPortalTab | null;
  const validTabs: AgentPortalTab[] = [
    'overview',
    'new-booking',
    'bookings',
    'contract-rates',
    'transactions',
    'invoices',
    'payment-form',
    'bank-profile',
  ];
  const [activeTab, setActiveTab] = useState<AgentPortalTab>(
    urlTab && validTabs.includes(urlTab) ? urlTab : 'overview'
  );
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Live collections
  const [agentDocs, setAgentDocs] = useState<any[]>([]);
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [wristbands, setWristbands] = useState<StoredWristbandDoc[]>([]);
  const [payouts, setPayouts] = useState<any[]>([]);
  const [accountingDocs, setAccountingDocs] = useState<any[]>([]);
  const [paymentSubmissions, setPaymentSubmissions] = useState<AgentPaymentSubmission[]>([]);
  const [categoryProducts, setCategoryProducts] = useState<CategoryProductDoc[]>([]);
  const [legacyTours, setLegacyTours] = useState<Tour[]>([]);
  const [dataLoading, setDataLoading] = useState(true);

  // Global toast feedback
  const [toast, setToast] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const showToast = (type: 'success' | 'error', text: string) => {
    setToast({ type, text });
    window.setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, 5000);
  };

  // Invoice modal & Booking Detail drawer
  const [invoiceModalBooking, setInvoiceModalBooking] = useState<Booking | null>(null);
  const [detailBooking, setDetailBooking] = useState<Booking | null>(null);

  // Filters
  const [bookingSearch, setBookingSearch] = useState('');
  const [bookingStatusFilter, setBookingStatusFilter] = useState<'all' | 'active' | 'completed' | 'cancelled'>('all');
  const [rateSearch, setRateSearch] = useState('');
  const [rateCategoryFilter, setRateCategoryFilter] = useState<'all' | CategoryModuleKey>('all');
  const [txFilter, setTxFilter] = useState<'all' | 'bookings' | 'onsite' | 'payouts'>('all');
  const [invoiceSubTab, setInvoiceSubTab] = useState<'invoices' | 'payment-history'>('invoices');
  const [invoiceStatusFilter, setInvoiceStatusFilter] = useState<'all' | 'unpaid' | 'paid'>('all');

  // New Booking Form State (multi-product cart; Guest Name is the only required field)
  const [bookingProductSearch, setBookingProductSearch] = useState('');
  const [bookingCategoryFilter, setBookingCategoryFilter] = useState<'all' | CategoryModuleKey>('all');
  const [selectedBookingLines, setSelectedBookingLines] = useState<
    Array<{ productId: string; adults: number; children: number }>
  >([]);
  const [showOptionalBookingFields, setShowOptionalBookingFields] = useState(false);
  const [expandedChildLines, setExpandedChildLines] = useState<Record<string, boolean>>({});
  const [bookingDate, setBookingDate] = useState<string>(tomorrowYmd());
  const [bookingTimeSlot, setBookingTimeSlot] = useState<string>('08:00');
  const [guestName, setGuestName] = useState('');
  const [guestEmail, setGuestEmail] = useState('');
  const [guestPhone, setGuestPhone] = useState('');
  const [guestCountry, setGuestCountry] = useState('');
  const [pickupAddress, setPickupAddress] = useState('');
  const [agentVoucherRef, setAgentVoucherRef] = useState('');
  const [specialNotes, setSpecialNotes] = useState('');
  const [bookingPaymentChoice, setBookingPaymentChoice] = useState<string>('Agent Credit Invoice');
  const [submittingBooking, setSubmittingBooking] = useState(false);

  // Payment Form State
  const [selectedInvoiceIds, setSelectedInvoiceIds] = useState<string[]>([]);
  const [payAmountInput, setPayAmountInput] = useState('');
  const [payMethod, setPayMethod] = useState(PAYMENT_METHODS[0]);
  const [payDate, setPayDate] = useState(todayYmd());
  const [senderBank, setSenderBank] = useState('');
  const [senderAccountName, setSenderAccountName] = useState('');
  const [transferRef, setTransferRef] = useState('');
  const [proofUrl, setProofUrl] = useState('');
  const [proofFileName, setProofFileName] = useState('');
  const [payNotes, setPayNotes] = useState('');
  const [submittingPayment, setSubmittingPayment] = useState(false);
  const [copiedBank, setCopiedBank] = useState(false);

  // Bank & Contact Profile Form State
  const [profileBankName, setProfileBankName] = useState('');
  const [profileBankAccount, setProfileBankAccount] = useState('');
  const [profileBankHolder, setProfileBankHolder] = useState('');
  const [profileContactPerson, setProfileContactPerson] = useState('');
  const [profilePhone, setProfilePhone] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);

  const selectTab = (tab: AgentPortalTab) => {
    setActiveTab(tab);
    setMobileMenuOpen(false);
    const next = new URLSearchParams(searchParams);
    next.set('tab', tab);
    setSearchParams(next, { replace: true });
  };

  // Redirect unauthenticated users back to the front-page login
  useEffect(() => {
    if (!authLoading && !user) {
      navigate('/', { replace: true, state: { from: '/agent' } });
    }
  }, [authLoading, user, navigate]);

  // Live subscriptions for Agent Portal
  useEffect(() => {
    if (!canAccessPortal || !user) return;
    setDataLoading(true);
    const unsubs: Array<() => void> = [];

    unsubs.push(
      onSnapshot(
        query(collection(db, 'agents'), limit(200)),
        (snap) => {
          setAgentDocs(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) })));
          setDataLoading(false);
        },
        () => setDataLoading(false)
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'bookings'), limit(800)),
        (snap) => {
          setBookings(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as Booking)));
        },
        () => {}
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'rfid_wristbands'), limit(800)),
        (snap) => {
          setWristbands(
            snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as StoredWristbandDoc))
          );
        },
        () => {}
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'payouts'), limit(400)),
        (snap) => {
          setPayouts(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) })));
        },
        () => {}
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'accounting_docs'), limit(500)),
        (snap) => {
          setAccountingDocs(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) })));
        },
        () => {}
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'agent_payment_submissions'), limit(300)),
        (snap) => {
          setPaymentSubmissions(
            snap.docs
              .map((d) => ({ id: d.id, ...(d.data() as any) } as AgentPaymentSubmission))
              .sort((a, b) => toTimestampMs(b.createdAt) - toTimestampMs(a.createdAt))
          );
        },
        () => {}
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'category_products'), limit(300)),
        (snap) => {
          setCategoryProducts(
            snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as CategoryProductDoc))
          );
        },
        () => {}
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'tours'), limit(150)),
        (snap) => {
          setLegacyTours(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as Tour)));
        },
        () => {}
      )
    );

    return () => {
      unsubs.forEach((u) => u());
    };
  }, [canAccessPortal, user]);

  // Resolve the signed-in agent's contract record
  const agentProfile = useMemo<AgentContractProfile | null>(() => {
    if (!user) return null;
    const cleanEmail = (user.email || '').trim().toLowerCase();
    const matchedDoc =
      agentDocs.find((a) => a.id === user.uid) ||
      agentDocs.find((a) => String(a.email || '').trim().toLowerCase() === cleanEmail) ||
      (isManagerOrBoss(effectiveRole, user.email) ? agentDocs[0] : null);

    if (matchedDoc) {
      const pricingMode =
        matchedDoc.contractMode === 'net_rate' || matchedDoc.pricingMode === 'NET_RATE'
          ? 'NET_RATE'
          : 'PUBLISHED';
      const contractMode: 'commission' | 'net_rate' =
        matchedDoc.contractMode === 'net_rate' || pricingMode === 'NET_RATE'
          ? 'net_rate'
          : 'commission';
      const commPct = Number(matchedDoc.commissionRatePct ?? matchedDoc.commissionRate ?? 15);
      return {
        id: matchedDoc.id,
        source: 'agents',
        code: matchedDoc.code || `AGT-${String(matchedDoc.id).slice(0, 5).toUpperCase()}`,
        name: matchedDoc.name || matchedDoc.displayName || profile?.displayName || 'Travel Partner',
        companyName:
          matchedDoc.companyName || matchedDoc.agencyName || matchedDoc.name || 'Travel Agency',
        contactPerson: matchedDoc.contactPerson || matchedDoc.name || profile?.displayName || '',
        email: matchedDoc.email || user.email || '',
        phone: matchedDoc.phone || matchedDoc.whatsapp || profile?.phoneNumber || '',
        channelType: (matchedDoc.channelType || 'AGENT') as AgentContractProfile['channelType'],
        contractMode,
        paymentMode: (matchedDoc.paymentMode || 'CREDIT_INVOICE') as AgentContractProfile['paymentMode'],
        commissionRatePct: commPct,
        onSiteCommissionRatePct: Number(matchedDoc.onSiteCommissionRatePct ?? commPct),
        creditLimitIDR: Number(matchedDoc.creditLimitIDR ?? matchedDoc.creditLimit ?? 0),
        bankName: matchedDoc.bankName || matchedDoc.payoutDetails?.bankName || '',
        bankAccountNumber:
          matchedDoc.bankAccountNumber || matchedDoc.payoutDetails?.accountNumber || '',
        bankAccountHolder:
          matchedDoc.bankAccountHolder || matchedDoc.payoutDetails?.accountHolder || '',
        status: matchedDoc.status === 'paused' || matchedDoc.status === 'inactive' ? 'paused' : 'active',
        notes: matchedDoc.notes || '',
        productContracts:
          matchedDoc.productContracts && typeof matchedDoc.productContracts === 'object'
            ? matchedDoc.productContracts
            : {},
      };
    }

    // Fallback to user profile doc when agent was created under `users` only
    const basePct = Number(profile?.discountRate ?? profile?.commissionRate ?? 15);
    return {
      id: user.uid,
      source: 'users',
      code: `AGT-${user.uid.slice(0, 5).toUpperCase()}`,
      name: profile?.displayName || user.displayName || user.email?.split('@')[0] || 'Agent Partner',
      companyName: profile?.companyName || profile?.displayName || 'Partner Agency',
      contactPerson: profile?.displayName || user.displayName || '',
      email: user.email || '',
      phone: profile?.phoneNumber || '',
      channelType: 'AGENT',
      contractMode: 'commission',
      paymentMode: 'CREDIT_INVOICE',
      commissionRatePct: basePct,
      onSiteCommissionRatePct: basePct,
      creditLimitIDR: 0,
      bankName: profile?.payoutDetails?.bankName || '',
      bankAccountNumber: profile?.payoutDetails?.accountNumber || '',
      bankAccountHolder: profile?.payoutDetails?.accountHolder || '',
      status: 'active',
      productContracts: {},
    };
  }, [agentDocs, user, profile, effectiveRole]);

  // Keep payment choice & bank profile inputs synced with loaded contract
  useEffect(() => {
    if (!agentProfile) return;
    setProfileBankName(agentProfile.bankName || '');
    setProfileBankAccount(agentProfile.bankAccountNumber || '');
    setProfileBankHolder(agentProfile.bankAccountHolder || '');
    setProfileContactPerson(agentProfile.contactPerson || '');
    setProfilePhone(agentProfile.phone || '');
    setSenderAccountName((prev) => prev || agentProfile.companyName || agentProfile.name || '');

    if (agentProfile.paymentMode === 'PREPAID') {
      setBookingPaymentChoice('Prepaid Bank Transfer');
    } else if (agentProfile.paymentMode === 'DEPOSIT') {
      setBookingPaymentChoice('Deposit + Balance Invoice');
    } else {
      setBookingPaymentChoice('Agent Credit Invoice');
    }
  }, [agentProfile?.id, agentProfile?.paymentMode]);

  // Scope bookings strictly to this agent
  const agentBookings = useMemo<Booking[]>(() => {
    if (!agentProfile || !user) return [];
    const idSet = new Set([agentProfile.id, user.uid, agentProfile.code].filter(Boolean));
    const nameSet = new Set(
      [agentProfile.name, agentProfile.companyName]
        .map((s) => String(s || '').trim().toLowerCase())
        .filter(Boolean)
    );
    const emailLower = (agentProfile.email || user.email || '').trim().toLowerCase();

    return bookings
      .filter((b) => {
        const bAgentId = String(b.agentId || b.supplierId || '').trim();
        const bAgentName = String(b.agentName || b.supplierName || b.agentAgencyName || '')
          .trim()
          .toLowerCase();
        const bookedByUid = String(b.bookedBy?.uid || '').trim();
        const bookedByEmail = String(b.bookedBy?.email || '').trim().toLowerCase();
        const bAgentEmail = String((b as any).agentEmail || '').trim().toLowerCase();
        return (
          (bAgentId && idSet.has(bAgentId)) ||
          (b.userId && idSet.has(b.userId)) ||
          (bookedByUid && idSet.has(bookedByUid)) ||
          (emailLower && (bookedByEmail === emailLower || bAgentEmail === emailLower)) ||
          (bAgentName && nameSet.has(bAgentName))
        );
      })
      .sort((a, b) => {
        const dDiff = String(b.date || '').localeCompare(String(a.date || ''));
        if (dDiff !== 0) return dDiff;
        return toTimestampMs((b as any).createdAt) - toTimestampMs((a as any).createdAt);
      });
  }, [bookings, agentProfile, user]);

  const agentBookingIds = useMemo(() => new Set(agentBookings.map((b) => b.id)), [agentBookings]);

  // Wristband map by bookingId for live operational status tracking
  const bandsByBookingId = useMemo(() => {
    const map: Record<string, StoredWristbandDoc[]> = {};
    wristbands.forEach((w) => {
      if (!w.bookingId) return;
      if (!map[w.bookingId]) map[w.bookingId] = [];
      map[w.bookingId].push(w);
    });
    return map;
  }, [wristbands]);

  // Scoped payouts (commissions & on-site POS add-on commissions)
  const agentPayouts = useMemo(() => {
    if (!agentProfile || !user) return [];
    const idSet = new Set([agentProfile.id, user.uid].filter(Boolean));
    const nameSet = new Set(
      [agentProfile.name, agentProfile.companyName]
        .map((s) => String(s || '').trim().toLowerCase())
        .filter(Boolean)
    );
    return payouts
      .filter((p) => {
        const pId = String(p.agentId || p.supplierId || '').trim();
        const pName = String(p.agentName || p.supplierName || '').trim().toLowerCase();
        return (pId && idSet.has(pId)) || (pName && nameSet.has(pName));
      })
      .sort((a, b) => toTimestampMs(b.createdAt) - toTimestampMs(a.createdAt));
  }, [payouts, agentProfile, user]);

  // Scoped confirmed payment receipts from accounting_docs
  const confirmedReceipts = useMemo(() => {
    if (!agentProfile) return [];
    return accountingDocs
      .filter(
        (d) =>
          d.docType === 'CUSTOMER_RECEIPT' &&
          (agentBookingIds.has(String(d.bookingId || '')) ||
            String(d.agentId || '') === agentProfile.id)
      )
      .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  }, [accountingDocs, agentBookingIds, agentProfile]);

  // Scoped payment submissions
  const agentPaymentSubmissions = useMemo(() => {
    if (!agentProfile || !user) return [];
    const emailLower = (agentProfile.email || user.email || '').trim().toLowerCase();
    return paymentSubmissions.filter(
      (s) =>
        s.agentId === agentProfile.id ||
        s.submittedByUid === user.uid ||
        (emailLower && String(s.agentEmail || '').trim().toLowerCase() === emailLower)
    );
  }, [paymentSubmissions, agentProfile, user]);

  // Build unified Contract Rate Catalog (category_products + legacy tours)
  const catalogRates = useMemo<CatalogRateItem[]>(() => {
    if (!agentProfile) return [];
    const items: CatalogRateItem[] = [];
    const seenNames = new Set<string>();

    const computeItem = (raw: {
      id: string;
      sku: string;
      name: string;
      categoryKey: CategoryModuleKey;
      publishedPrice: number;
      childPrice?: number;
      baseNetPrice?: number;
      unitLabel?: string;
      redeemableItems?: any[];
    }): CatalogRateItem => {
      const pub = Math.max(0, Math.round(Number(raw.publishedPrice || 0)));
      const childPub = Math.max(
        0,
        Math.round(Number(raw.childPrice || 0) > 0 ? Number(raw.childPrice) : pub * 0.75)
      );
      const override = agentProfile.productContracts?.[raw.id];
      const pricingBasis: 'commission' | 'net_rate' = agentProfile.contractMode;

      const defaultPct = Math.max(0, Math.min(100, Number(agentProfile.commissionRatePct || 0)));
      const effectivePct =
        override?.commissionPct !== undefined && !Number.isNaN(Number(override.commissionPct))
          ? Math.max(0, Math.min(100, Number(override.commissionPct)))
          : defaultPct;

      if (pricingBasis === 'net_rate') {
        const netAdult =
          override?.netRate && Number(override.netRate) > 0
            ? Math.round(Number(override.netRate))
            : raw.baseNetPrice && Number(raw.baseNetPrice) > 0 && Number(raw.baseNetPrice) < pub
            ? Math.round(Number(raw.baseNetPrice))
            : Math.round(pub * (1 - effectivePct / 100));
        const ratio = pub > 0 ? netAdult / pub : 1;
        const netChild = Math.round(childPub * ratio);
        return {
          id: raw.id,
          sku: raw.sku,
          name: raw.name,
          categoryKey: raw.categoryKey,
          publishedPrice: pub,
          childPublishedPrice: childPub,
          baseNetPrice: Number(raw.baseNetPrice || 0),
          unitLabel: raw.unitLabel || 'per pax',
          pricingBasis: 'net_rate',
          commissionPct: 0,
          commissionAmountIDR: 0,
          contractNetRateIDR: netAdult,
          payablePerAdultIDR: netAdult,
          payablePerChildIDR: netChild,
          agencyMarginPerAdultIDR: Math.max(0, pub - netAdult),
          hasCustomOverride: Boolean(override),
          redeemableItems: raw.redeemableItems,
        };
      }

      const commAdult = Math.round(pub * (effectivePct / 100));
      const commChild = Math.round(childPub * (effectivePct / 100));
      return {
        id: raw.id,
        sku: raw.sku,
        name: raw.name,
        categoryKey: raw.categoryKey,
        publishedPrice: pub,
        childPublishedPrice: childPub,
        baseNetPrice: Number(raw.baseNetPrice || 0),
        unitLabel: raw.unitLabel || 'per pax',
        pricingBasis: 'commission',
        commissionPct: effectivePct,
        commissionAmountIDR: commAdult,
        contractNetRateIDR: Math.max(0, pub - commAdult),
        payablePerAdultIDR: Math.max(0, pub - commAdult),
        payablePerChildIDR: Math.max(0, childPub - commChild),
        agencyMarginPerAdultIDR: commAdult,
        hasCustomOverride: Boolean(override),
        redeemableItems: raw.redeemableItems,
      };
    };

    categoryProducts
      .filter((p) => p.isActive !== false && Number(p.publishedPrice || 0) > 0)
      .forEach((p) => {
        const key = String(p.name || '').trim().toLowerCase();
        if (key) seenNames.add(key);
        items.push(
          computeItem({
            id: p.id,
            sku: p.sku || p.id.slice(0, 6).toUpperCase(),
            name: p.name,
            categoryKey: normalizeCatKey(p.categoryKey),
            publishedPrice: Number(p.publishedPrice || 0),
            childPrice: Number((p as any).childPrice || 0),
            baseNetPrice: Number(p.netAgentPrice || 0),
            unitLabel: p.unitLabel || 'per pax',
            redeemableItems: (p as any).redeemableItems,
          })
        );
      });

    legacyTours
      .filter((t) => !t.status || t.status === 'published')
      .forEach((t) => {
        const key = String(t.title || '').trim().toLowerCase();
        if (seenNames.has(key)) return;
        const firstPkg = Array.isArray(t.packages) && t.packages[0] ? t.packages[0] : null;
        const pub = Number(
          firstPkg?.flatAdultPrice ||
            firstPkg?.tiers?.[0]?.adultPrice ||
            t.regularPrice ||
            0
        );
        if (pub <= 0) return;
        items.push(
          computeItem({
            id: t.id,
            sku: `TR-${t.id.slice(0, 5).toUpperCase()}`,
            name: t.title,
            categoryKey: firstPkg?.redeemableItems?.length ? 'package' : 'tour',
            publishedPrice: pub,
            childPrice: Number((firstPkg as any)?.childPrice || (t as any).childPrice || 0),
            baseNetPrice: 0,
            unitLabel: 'per pax',
            redeemableItems: firstPkg?.redeemableItems,
          })
        );
      });

    return items.sort((a, b) => a.name.localeCompare(b.name));
  }, [agentProfile, categoryProducts, legacyTours]);

  // Multi-product booking line helpers
  const addBookingProduct = (productId: string) => {
    setSelectedBookingLines((prev) =>
      prev.some((l) => l.productId === productId)
        ? prev
        : [...prev, { productId, adults: 1, children: 0 }]
    );
  };

  const updateBookingLine = (
    productId: string,
    patch: Partial<{ adults: number; children: number }>
  ) => {
    setSelectedBookingLines((prev) =>
      prev
        .map((l) => {
          if (l.productId !== productId) return l;
          const nextAdults =
            patch.adults !== undefined ? Math.max(0, Math.min(100, patch.adults)) : l.adults;
          const nextChildren =
            patch.children !== undefined ? Math.max(0, Math.min(100, patch.children)) : l.children;
          return { ...l, adults: nextAdults, children: nextChildren };
        })
        .filter((l) => l.adults + l.children > 0)
    );
  };

  const removeBookingLine = (productId: string) => {
    setSelectedBookingLines((prev) => prev.filter((l) => l.productId !== productId));
    setExpandedChildLines((prev) => {
      if (!prev[productId]) return prev;
      const copy = { ...prev };
      delete copy[productId];
      return copy;
    });
  };

  // Live multi-product booking price calculation
  const bookingCalc = useMemo(() => {
    const resolvedLines = selectedBookingLines
      .map((line) => {
        const product = catalogRates.find((c) => c.id === line.productId);
        if (!product) return null;
        const safeAdults = Math.max(0, line.adults);
        const safeChildren = Math.max(0, line.children);
        const linePax = safeAdults + safeChildren;
        if (linePax <= 0) return null;
        const pubTotal =
          safeAdults * product.publishedPrice + safeChildren * product.childPublishedPrice;

        if (product.pricingBasis === 'net_rate') {
          const netTotal =
            safeAdults * product.payablePerAdultIDR + safeChildren * product.payablePerChildIDR;
          return {
            product,
            adults: safeAdults,
            children: safeChildren,
            pax: linePax,
            grossAdult: product.payablePerAdultIDR,
            grossChild: product.payablePerChildIDR,
            grossTotal: netTotal,
            publishedRefTotal: pubTotal,
            commissionPct: 0,
            commissionTotal: 0,
            netPayableTotal: netTotal,
            agencyMarginTotal: Math.max(0, pubTotal - netTotal),
            pricingBasis: 'net_rate' as const,
          };
        }

        const commTotal = Math.round(pubTotal * (product.commissionPct / 100));
        const netTotal = Math.max(0, pubTotal - commTotal);
        return {
          product,
          adults: safeAdults,
          children: safeChildren,
          pax: linePax,
          grossAdult: product.publishedPrice,
          grossChild: product.childPublishedPrice,
          grossTotal: pubTotal,
          publishedRefTotal: pubTotal,
          commissionPct: product.commissionPct,
          commissionTotal: commTotal,
          netPayableTotal: netTotal,
          agencyMarginTotal: commTotal,
          pricingBasis: 'commission' as const,
        };
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x));

    const totalAdults = resolvedLines.reduce((s, l) => s + l.adults, 0);
    const totalChildren = resolvedLines.reduce((s, l) => s + l.children, 0);
    const totalPax = totalAdults + totalChildren;
    const grossTotal = resolvedLines.reduce((s, l) => s + l.grossTotal, 0);
    const publishedRefTotal = resolvedLines.reduce((s, l) => s + l.publishedRefTotal, 0);
    const commissionTotal = resolvedLines.reduce((s, l) => s + l.commissionTotal, 0);
    const netPayableTotal = resolvedLines.reduce((s, l) => s + l.netPayableTotal, 0);
    const agencyMarginTotal = resolvedLines.reduce((s, l) => s + l.agencyMarginTotal, 0);

    const allNetRate =
      resolvedLines.length > 0 && resolvedLines.every((l) => l.pricingBasis === 'net_rate');
    const pricingBasis: 'net_rate' | 'commission' =
      resolvedLines.length > 0
        ? allNetRate
          ? 'net_rate'
          : 'commission'
        : agentProfile?.contractMode || 'commission';
    const commissionPct =
      pricingBasis === 'net_rate'
        ? 0
        : resolvedLines.length === 1
        ? resolvedLines[0].commissionPct
        : publishedRefTotal > 0
        ? Math.round((commissionTotal / publishedRefTotal) * 100)
        : agentProfile?.commissionRatePct || 0;

    return {
      lines: resolvedLines,
      totalAdults,
      totalChildren,
      totalPax,
      grossTotal,
      publishedRefTotal,
      commissionTotal,
      netPayableTotal,
      agencyMarginTotal,
      pricingBasis,
      commissionPct,
    };
  }, [selectedBookingLines, catalogRates, agentProfile]);

  // Financial & Operational KPIs
  const summaryStats = useMemo(() => {
    const nonCancelled = agentBookings.filter((b) => b.status !== 'cancelled');
    let grossTotal = 0;
    let bookingCommissionTotal = 0;
    let totalBillable = 0;
    let totalPaid = 0;
    let outstandingBalance = 0;
    let unpaidInvoiceCount = 0;

    nonCancelled.forEach((b) => {
      const inv = resolveInvoiceAmounts(b);
      grossTotal += inv.gross;
      bookingCommissionTotal += inv.comm;
      totalBillable += inv.billableTotal;
      totalPaid += inv.paidAmount;
      if (b.paymentStatus !== 'paid' && inv.balanceDue > 0) {
        outstandingBalance += inv.balanceDue;
        unpaidInvoiceCount += 1;
      }
    });

    const onSitePayouts = agentPayouts.filter((p) => p.source === 'POS_ADDON');
    const onSiteCommissionIDR = onSitePayouts.reduce((s, p) => s + Number(p.amountIDR || 0), 0);
    const settledPayoutIDR = agentPayouts
      .filter((p) => String(p.status || '').toLowerCase() === 'paid')
      .reduce((s, p) => s + Number(p.amountIDR || 0), 0);
    const pendingPosPayoutIDR = onSitePayouts
      .filter((p) => String(p.status || '').toLowerCase() !== 'paid')
      .reduce((s, p) => s + Number(p.amountIDR || 0), 0);
    const pendingSubmissionsIDR = agentPaymentSubmissions
      .filter((s) => s.status === 'pending_verification')
      .reduce((sum, s) => sum + Number(s.amountIDR || 0), 0);

    const creditLimit = agentProfile?.creditLimitIDR || 0;
    const creditAvailable = creditLimit > 0 ? Math.max(0, creditLimit - outstandingBalance) : 0;

    return {
      totalBookings: agentBookings.length,
      activeBookings: agentBookings.filter(
        (b) => b.status === 'confirmed' || b.status === 'pending'
      ).length,
      grossTotal,
      bookingCommissionTotal,
      onSiteCommissionIDR,
      totalCommissionEarned: bookingCommissionTotal + onSiteCommissionIDR,
      settledPayoutIDR,
      pendingPosPayoutIDR,
      totalBillable,
      totalPaid,
      outstandingBalance,
      unpaidInvoiceCount,
      pendingSubmissionsIDR,
      creditLimit,
      creditAvailable,
    };
  }, [agentBookings, agentPayouts, agentPaymentSubmissions, agentProfile]);

  // Open / unpaid invoices list for Payment Form
  const unpaidInvoices = useMemo(() => {
    return agentBookings
      .filter((b) => b.status !== 'cancelled')
      .map((b) => ({ booking: b, summary: buildBookingInvoiceSummary(b) }))
      .filter((x) => x.booking.paymentStatus !== 'paid' && x.summary.balanceDue > 0);
  }, [agentBookings]);

  // Sync Payment Form amount when selected invoices change
  useEffect(() => {
    if (selectedInvoiceIds.length === 0) return;
    const sum = unpaidInvoices
      .filter((x) => selectedInvoiceIds.includes(x.booking.id))
      .reduce((acc, x) => acc + x.summary.balanceDue, 0);
    if (sum > 0) {
      setPayAmountInput(String(Math.round(sum)));
    }
  }, [selectedInvoiceIds, unpaidInvoices]);

  // Helper: Jump directly to Payment Form pre-selecting a specific invoice
  const openPayFormForBooking = (booking: Booking) => {
    const sum = buildBookingInvoiceSummary(booking);
    setSelectedInvoiceIds([booking.id]);
    setPayAmountInput(String(Math.round(sum.balanceDue || sum.billableTotal)));
    setDetailBooking(null);
    selectTab('payment-form');
  };

  // Helper: Jump to Make Booking adding a product from Contract Rates
  const openBookingWithProduct = (productId: string) => {
    addBookingProduct(productId);
    selectTab('new-booking');
  };

  // =========================================================================
  // HANDLER 1: SUBMIT NEW AGENT BOOKING (MULTI-PRODUCT, LOCKED CONTRACT RATE)
  // =========================================================================
  const handleCreateAgentBooking = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!agentProfile || !user) return;
    if (agentProfile.status === 'paused') {
      showToast('error', 'Your partner contract is currently paused. Contact Caspla Reservations.');
      return;
    }
    if (bookingCalc.lines.length === 0) {
      showToast('error', 'Please select at least one product.');
      return;
    }
    if (!guestName.trim() || !bookingDate) {
      showToast('error', 'Please enter guest name and travel date.');
      return;
    }

    const safeDate = bookingDate;
    const totalPax = Math.max(1, bookingCalc.totalPax);
    const isCreditMethod =
      bookingPaymentChoice.toLowerCase().includes('credit') ||
      bookingPaymentChoice.toLowerCase().includes('invoice');

    // Enforce credit limit if configured on agent contract
    if (
      isCreditMethod &&
      agentProfile.creditLimitIDR > 0 &&
      summaryStats.outstandingBalance + bookingCalc.netPayableTotal > agentProfile.creditLimitIDR
    ) {
      showToast(
        'error',
        `This booking exceeds your available credit limit (${formatIDR(summaryStats.creditAvailable)} remaining). Please submit payment for open invoices or select Prepaid Bank Transfer.`
      );
      return;
    }

    setSubmittingBooking(true);
    const nowIso = new Date().toISOString();

    try {
      const bookedItems: BookedLineItem[] = bookingCalc.lines.map((line) => ({
        id: `line-${line.product.id}`,
        itemId: line.product.id,
        category:
          line.product.categoryKey === 'fnb'
            ? 'meal'
            : line.product.categoryKey === 'watersport' || line.product.categoryKey === 'boat'
            ? 'activity'
            : 'tour',
        title: line.product.name,
        packageName: line.product.name,
        unitPrice: line.grossAdult,
        quantity: line.pax,
        adultQty: line.adults,
        childQty: line.children,
        adultPrice: line.grossAdult,
        childPrice: line.grossChild,
        subtotal: line.grossTotal,
        ...(Array.isArray(line.product.redeemableItems) && line.product.redeemableItems.length > 0
          ? { redeemableItems: line.product.redeemableItems }
          : {}),
      }));

      const firstLine = bookingCalc.lines[0];
      const summaryTitle =
        bookingCalc.lines.length === 1
          ? firstLine.product.name
          : `${firstLine.product.name} + ${bookingCalc.lines.length - 1} more`;
      const summaryPackage =
        bookingCalc.lines.length === 1
          ? firstLine.product.name
          : `${bookingCalc.lines.length} Products`;

      const initialPaymentStatus: Booking['paymentStatus'] = isCreditMethod ? 'invoiced' : 'pending';
      const bookingPayload: Omit<Booking, 'id'> = {
        tourId: firstLine.product.id,
        tourTitle: summaryTitle,
        packageName: summaryPackage,
        userId: user.uid,
        createdAt: nowIso,
        customerData: {
          fullName: guestName.trim(),
          email: guestEmail.trim().toLowerCase() || agentProfile.email,
          phone: guestPhone.trim() || agentProfile.phone || '',
          country: guestCountry.trim() || '',
          needsPickup: Boolean(pickupAddress.trim()),
          pickupAddress: pickupAddress.trim() || '',
          specialRequirements: specialNotes.trim() || '',
        },
        date: safeDate,
        timeSlot: bookingTimeSlot,
        participants: {
          adults: Math.max(1, bookingCalc.totalAdults),
          children: Math.max(0, bookingCalc.totalChildren),
        },
        bookedItems,
        selectedAddOns: [],
        isWalkIn: false,
        agentId: agentProfile.id,
        agentName: agentProfile.name,
        agentAgencyName: agentProfile.companyName,
        ...(agentVoucherRef.trim() ? { agentBookingId: agentVoucherRef.trim() } : {}),
        agentReferralLocked: true,
        agentContractMode: bookingCalc.pricingBasis,
        agentCommissionPercent: bookingCalc.commissionPct,
        agentCommissionAmount: bookingCalc.commissionTotal,
        agentCommissionStatus:
          bookingCalc.pricingBasis === 'net_rate'
            ? 'none'
            : bookingCalc.commissionTotal > 0
            ? 'deducted_on_invoice'
            : 'none',
        netAmount: bookingCalc.netPayableTotal,
        supplierEarnings: bookingCalc.netPayableTotal,
        totalAmount: bookingCalc.grossTotal,
        status: 'confirmed',
        paymentMethod: bookingPaymentChoice,
        paymentStatus: initialPaymentStatus,
        paymentTermType: isCreditMethod ? 'invoiced_credit' : 'immediate',
        paidAmount: 0,
        paymentId: null,
        bookingSource: 'Agent',
        nfcBandsRequired: totalPax,
        nfcBandsWritten: 0,
        pricingBreakdown: {
          adultRate: firstLine.grossAdult,
          childRate: firstLine.grossChild,
          packageTotal: bookingCalc.grossTotal,
        },
        bookedBy: {
          uid: user.uid,
          name: agentProfile.contactPerson || agentProfile.name,
          email: user.email || agentProfile.email,
          role: 'agent',
        },
        logs: [
          {
            timestamp: nowIso,
            type: 'system',
            message: `Booked via Agent Portal by ${agentProfile.companyName} (${
              bookingCalc.lines.length
            } product${bookingCalc.lines.length === 1 ? '' : 's'} · ${
              bookingCalc.pricingBasis === 'net_rate'
                ? `Net Rate Contract · ${formatIDR(bookingCalc.netPayableTotal)}`
                : `Commission Contract ${bookingCalc.commissionPct}% · Gross ${formatIDR(bookingCalc.grossTotal)} / Net ${formatIDR(bookingCalc.netPayableTotal)}`
            })`,
            userName: agentProfile.name,
          },
        ],
      };

      const docRef = await addDoc(collection(db, 'bookings'), {
        ...bookingPayload,
        agentEmail: agentProfile.email.trim().toLowerCase(),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      const createdBooking: Booking = { id: docRef.id, ...bookingPayload };

      // Auto-create deterministic Sales Invoice (non-blocking if accounting_docs write is skipped)
      let invNumber = buildDeterministicInvoiceNumber(createdBooking);
      try {
        const inv = await ensureBookingInvoice(createdBooking, {
          postArJournal: false,
          markSent: isCreditMethod,
          createdBy: user.email || agentProfile.email,
        });
        invNumber = inv.invoiceNumber;
      } catch {
        // Invoice preview still builds deterministically from booking fields
      }

      setSelectedBookingLines([]);
      setExpandedChildLines({});
      setShowOptionalBookingFields(false);
      setGuestName('');
      setGuestEmail('');
      setGuestPhone('');
      setGuestCountry('');
      setPickupAddress('');
      setAgentVoucherRef('');
      setSpecialNotes('');

      showToast(
        'success',
        `Booking #${docRef.id.slice(-6).toUpperCase()} confirmed (${invNumber}) · ${formatIDR(bookingCalc.netPayableTotal)}`
      );
      selectTab('bookings');
    } catch (err: any) {
      showToast('error', err?.message || 'Could not create booking. Please retry.');
    } finally {
      setSubmittingBooking(false);
    }
  };

  // =========================================================================
  // HANDLER 2: SUBMIT PAYMENT CONFIRMATION FORM
  // =========================================================================
  const handleProofFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 3 * 1024 * 1024) {
      showToast('error', 'Please upload a receipt image or PDF smaller than 3 MB.');
      return;
    }
    setProofFileName(file.name);
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setProofUrl(reader.result);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleSubmitPaymentForm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!agentProfile || !user) return;
    const amount = Math.round(Number(payAmountInput.replace(/[^0-9]/g, '')) || 0);
    if (amount <= 0) {
      showToast('error', 'Please enter a valid payment amount.');
      return;
    }
    if (!transferRef.trim() && !proofUrl.trim()) {
      showToast('error', 'Please enter a bank transfer reference number or attach a receipt.');
      return;
    }

    setSubmittingPayment(true);
    const refCode = `PAY-${Date.now().toString(36).toUpperCase().slice(-6)}`;
    const nowIso = new Date().toISOString();
    const matchedBookings = agentBookings.filter((b) => selectedInvoiceIds.includes(b.id));
    const invoiceNumbers = matchedBookings.map((b) => buildDeterministicInvoiceNumber(b));

    try {
      const subRef = await addDoc(collection(db, 'agent_payment_submissions'), {
        referenceCode: refCode,
        agentId: agentProfile.id,
        agentName: agentProfile.name,
        agentCompany: agentProfile.companyName,
        agentEmail: (agentProfile.email || user.email || '').trim().toLowerCase(),
        bookingIds: selectedInvoiceIds,
        invoiceNumbers,
        amountIDR: amount,
        paymentMethod: payMethod,
        transferDate: payDate || todayYmd(),
        senderBank: senderBank.trim() || 'Bank Transfer',
        senderAccountName: senderAccountName.trim() || agentProfile.companyName,
        transferReference: transferRef.trim() || refCode,
        ...(proofUrl.trim() ? { proofUrl: proofUrl.trim() } : {}),
        ...(proofFileName ? { proofFileName } : {}),
        notes: payNotes.trim() || '',
        status: 'pending_verification',
        submittedByUid: user.uid,
        createdAt: serverTimestamp(),
      });

      // Append a visible audit log note to each referenced booking so Accounting sees it immediately
      await Promise.all(
        matchedBookings.map(async (b) => {
          try {
            const prevLogs = Array.isArray(b.logs) ? b.logs : [];
            await updateDoc(doc(db, 'bookings', b.id), {
              lastPaymentSubmissionId: subRef.id,
              lastPaymentSubmittedAt: nowIso,
              logs: [
                ...prevLogs,
                {
                  timestamp: nowIso,
                  type: 'system',
                  message: `Agent payment confirmation submitted (${refCode}): ${formatIDR(amount)} via ${payMethod} · Ref: ${transferRef.trim() || 'Attached receipt'} · Awaiting Accounting verification`,
                  userName: agentProfile.name,
                },
              ],
              updatedAt: serverTimestamp(),
            });
          } catch {
            // Non-blocking log sync
          }
        })
      );

      setSelectedInvoiceIds([]);
      setPayAmountInput('');
      setTransferRef('');
      setProofUrl('');
      setProofFileName('');
      setPayNotes('');

      showToast(
        'success',
        `Payment confirmation ${refCode} (${formatIDR(amount)}) submitted for Accounting verification.`
      );
      setInvoiceSubTab('payment-history');
      selectTab('invoices');
    } catch (err: any) {
      showToast('error', err?.message || 'Could not submit payment confirmation.');
    } finally {
      setSubmittingPayment(false);
    }
  };

  // =========================================================================
  // HANDLER 3: SAVE BANK PAYOUT & CONTACT PROFILE
  // =========================================================================
  const handleSaveBankProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!agentProfile || !user) return;
    setSavingProfile(true);
    try {
      const targetCol = agentProfile.source === 'agents' ? 'agents' : 'users';
      const targetId = agentProfile.source === 'agents' ? agentProfile.id : user.uid;
      await setDoc(
        doc(db, targetCol, targetId),
        {
          bankName: profileBankName.trim(),
          bankAccountNumber: profileBankAccount.trim(),
          bankAccountHolder: profileBankHolder.trim(),
          payoutDetails: {
            bankName: profileBankName.trim(),
            accountNumber: profileBankAccount.trim(),
            accountHolder: profileBankHolder.trim(),
          },
          contactPerson: profileContactPerson.trim(),
          phone: profilePhone.trim(),
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
      showToast('success', 'Bank payout and contact details saved.');
    } catch (err: any) {
      showToast('error', err?.message || 'Could not update profile.');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleCopyCompanyBank = async () => {
    if (!company.bankAccountNumber) return;
    try {
      await navigator.clipboard.writeText(company.bankAccountNumber);
      setCopiedBank(true);
      setTimeout(() => setCopiedBank(false), 2000);
    } catch {
      // ignore clipboard restriction
    }
  };

  const handleSignOut = async () => {
    await signOut(auth);
    navigate('/', { replace: true });
  };

  // Filtered lists
  const filteredBookings = useMemo(() => {
    const q = bookingSearch.trim().toLowerCase();
    return agentBookings.filter((b) => {
      if (bookingStatusFilter === 'active' && (b.status === 'cancelled' || b.status === 'completed')) {
        return false;
      }
      if (bookingStatusFilter === 'completed' && b.status !== 'completed') return false;
      if (bookingStatusFilter === 'cancelled' && b.status !== 'cancelled') return false;
      if (!q) return true;
      const invNo = buildDeterministicInvoiceNumber(b).toLowerCase();
      return (
        b.id.toLowerCase().includes(q) ||
        invNo.includes(q) ||
        String(b.customerData?.fullName || '').toLowerCase().includes(q) ||
        String(b.tourTitle || '').toLowerCase().includes(q) ||
        String(b.agentBookingId || '').toLowerCase().includes(q)
      );
    });
  }, [agentBookings, bookingSearch, bookingStatusFilter]);

  const filteredRates = useMemo(() => {
    const q = rateSearch.trim().toLowerCase();
    return catalogRates.filter((item) => {
      if (rateCategoryFilter !== 'all' && item.categoryKey !== rateCategoryFilter) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.sku.toLowerCase().includes(q) ||
        CATEGORY_LABELS[item.categoryKey].toLowerCase().includes(q)
      );
    });
  }, [catalogRates, rateSearch, rateCategoryFilter]);

  const filteredBookingProducts = useMemo(() => {
    const q = bookingProductSearch.trim().toLowerCase();
    return catalogRates.filter((item) => {
      if (bookingCategoryFilter !== 'all' && item.categoryKey !== bookingCategoryFilter) return false;
      if (!q) return true;
      return item.name.toLowerCase().includes(q) || item.sku.toLowerCase().includes(q);
    });
  }, [catalogRates, bookingProductSearch, bookingCategoryFilter]);

  const filteredInvoices = useMemo(() => {
    return agentBookings
      .filter((b) => b.status !== 'cancelled')
      .map((b) => ({ booking: b, summary: buildBookingInvoiceSummary(b) }))
      .filter((x) => {
        if (invoiceStatusFilter === 'unpaid') return x.booking.paymentStatus !== 'paid';
        if (invoiceStatusFilter === 'paid') return x.booking.paymentStatus === 'paid';
        return true;
      });
  }, [agentBookings, invoiceStatusFilter]);

  // Unified transaction ledger entries (Bookings + On-Site Commissions + Payouts)
  const transactionLedger = useMemo(() => {
    const rows: Array<{
      id: string;
      date: string;
      type: 'booking' | 'onsite' | 'payout';
      typeLabel: string;
      reference: string;
      description: string;
      grossIDR: number;
      commissionIDR: number;
      netIDR: number;
      statusLabel: string;
      statusTone: 'emerald' | 'amber' | 'blue' | 'slate';
      booking?: Booking;
    }> = [];

    agentBookings
      .filter((b) => b.status !== 'cancelled')
      .forEach((b) => {
        const inv = resolveInvoiceAmounts(b);
        const payMeta = getPaymentStatusMeta(b.paymentStatus);
        rows.push({
          id: `bk_${b.id}`,
          date: b.date || formatDateShort((b as any).createdAt),
          type: 'booking',
          typeLabel: b.agentContractMode === 'net_rate' ? 'Net Booking' : 'Booking',
          reference: `#${b.id.slice(-6).toUpperCase()}`,
          description: `${b.customerData?.fullName || 'Guest'} · ${b.tourTitle || b.packageName}`,
          grossIDR: inv.gross,
          commissionIDR: inv.comm,
          netIDR: inv.billableTotal,
          statusLabel: payMeta.shortLabel,
          statusTone:
            b.paymentStatus === 'paid'
              ? 'emerald'
              : b.paymentStatus === 'invoiced'
              ? 'blue'
              : 'amber',
          booking: b,
        });
      });

    agentPayouts.forEach((p) => {
      const isOnsite = p.source === 'POS_ADDON';
      const isPaid = String(p.status || '').toLowerCase() === 'paid';
      rows.push({
        id: `py_${p.id}`,
        date: formatDateShort(p.createdAt),
        type: isOnsite ? 'onsite' : 'payout',
        typeLabel: isOnsite ? 'On-Site Add-On Comm.' : 'Commission Payout',
        reference: p.posOrderRef || `PAY-${String(p.id).slice(-5).toUpperCase()}`,
        description: isOnsite
          ? `${p.guestName || 'Referred Guest'} · ${p.itemLabel || 'On-Site Add-On'}`
          : `${p.paymentMethod || 'Bank Transfer'}${p.referenceNote ? ` · ${p.referenceNote}` : ''}`,
        grossIDR: 0,
        commissionIDR: Number(p.amountIDR || 0),
        netIDR: Number(p.amountIDR || 0),
        statusLabel: isPaid ? 'Settled' : 'Pending Payout',
        statusTone: isPaid ? 'emerald' : 'amber',
      });
    });

    return rows
      .filter((r) => {
        if (txFilter === 'bookings') return r.type === 'booking';
        if (txFilter === 'onsite') return r.type === 'onsite';
        if (txFilter === 'payouts') return r.type === 'payout';
        return true;
      })
      .sort((a, b) => b.date.localeCompare(a.date));
  }, [agentBookings, agentPayouts, txFilter]);

  if (authLoading || !user) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center p-6">
        <div className="bg-white border border-[#E2E8F0] rounded-2xl p-8 max-w-sm w-full text-center space-y-3">
          <Loader2 className="w-7 h-7 animate-spin text-[#0F766E] mx-auto" />
          <p className="text-sm font-semibold text-[#0F172A]">Loading Agent Partner Portal...</p>
        </div>
      </div>
    );
  }

  if (!canAccessPortal) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center p-6">
        <div className="bg-white border border-[#E2E8F0] rounded-2xl p-8 max-w-md w-full text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-amber-50 border border-amber-200 text-amber-700 flex items-center justify-center mx-auto">
            <AlertCircle className="w-6 h-6" />
          </div>
          <h1 className="text-lg font-bold text-[#0F172A]">Agent Partner Access Required</h1>
          <p className="text-sm text-[#64748B]">
            Your account ({user.email}) is currently assigned as{' '}
            <strong>{getRoleDisplayLabel(profile?.role, user.email)}</strong>. Please contact Caspla Reservations to link your Travel Agent partner contract.
          </p>
          <div className="flex flex-col sm:flex-row gap-2.5 justify-center pt-2">
            <Link
              to="/"
              className="px-4 py-2.5 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-sm font-semibold"
            >
              Back to Sign In
            </Link>
            <button
              type="button"
              onClick={handleSignOut}
              className="px-4 py-2.5 rounded-xl border border-[#E2E8F0] bg-white hover:bg-slate-50 text-slate-700 text-sm font-semibold cursor-pointer"
            >
              Sign Out
            </button>
          </div>
        </div>
      </div>
    );
  }

  const navItems: Array<{
    id: AgentPortalTab;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    count?: number;
  }> = [
    { id: 'overview', label: 'Overview', icon: LayoutDashboard },
    { id: 'new-booking', label: 'New Booking', icon: Plus },
    { id: 'bookings', label: 'Bookings', icon: Calendar, count: summaryStats.activeBookings },
    { id: 'contract-rates', label: 'Contract Rates', icon: BadgePercent },
    { id: 'transactions', label: 'Transactions & Comm.', icon: HandCoins },
    {
      id: 'invoices',
      label: 'Invoices & History',
      icon: Receipt,
      count: summaryStats.unpaidInvoiceCount,
    },
    { id: 'payment-form', label: 'Payment Form', icon: CreditCard },
    { id: 'bank-profile', label: 'Payout Bank & Profile', icon: Settings },
  ];

  const activeNavTitle =
    navItems.find((n) => n.id === activeTab)?.label || 'Agent Partner Portal';

  const brandName = settings?.siteName || 'Caspla Bali Group';

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-[#0F172A] flex">
      {/* Desktop Sidebar (248px) */}
      <aside className="hidden lg:flex lg:w-[252px] lg:shrink-0 bg-white border-r border-[#E2E8F0] flex-col justify-between sticky top-0 h-screen">
        <div className="p-5 space-y-6 overflow-y-auto">
          {/* Brand + Agency Identity */}
          <div className="space-y-3 pb-4 border-b border-[#F1F5F9]">
            <div className="text-base font-bold tracking-tight text-[#0F172A] truncate">
              {brandName}
            </div>
            {agentProfile && (
              <div className="space-y-0.5">
                <div className="text-xs font-semibold text-[#0F766E] truncate">
                  {agentProfile.companyName}
                </div>
                <div className="text-[11px] text-[#64748B] tabular-nums">
                  {agentProfile.code} ·{' '}
                  {agentProfile.contractMode === 'net_rate'
                    ? 'Net Rate Contract'
                    : `${agentProfile.commissionRatePct}% Commission`}
                </div>
              </div>
            )}
          </div>

          {/* Primary Navigation */}
          <nav className="space-y-1" aria-label="Agent portal navigation">
            {navItems.map((item) => {
              const Icon = item.icon;
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => selectTab(item.id)}
                  className={`w-full min-h-[40px] px-3 py-2 rounded-xl text-xs font-semibold flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                    isActive
                      ? 'bg-[#F0FDFA] text-[#0F766E] border border-[#99F6E4]'
                      : 'text-[#475569] hover:text-[#0F172A] hover:bg-[#F8FAFC] border border-transparent'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </span>
                  {item.count !== undefined && item.count > 0 && (
                    <span className="text-[11px] font-bold tabular-nums text-[#0F766E]">
                      {item.count}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Sidebar Footer */}
        <div className="p-4 border-t border-[#E2E8F0] space-y-2">
          {isManagerOrBoss(effectiveRole, user.email) && (
            <Link
              to="/admin"
              className="w-full min-h-[38px] px-3 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] hover:bg-slate-100 text-xs font-semibold text-[#0F172A] flex items-center justify-center gap-2 transition-colors"
            >
              <Building2 className="w-3.5 h-3.5 text-[#0F766E]" />
              <span>Admin Console</span>
            </Link>
          )}
          <button
            type="button"
            onClick={handleSignOut}
            className="w-full min-h-[38px] px-3 rounded-xl text-xs font-semibold text-[#64748B] hover:text-red-700 hover:bg-red-50 flex items-center justify-center gap-2 transition-colors cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out</span>
          </button>
        </div>
      </aside>

      {/* Mobile All Menus Drawer */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-[2px] lg:hidden flex"
          onClick={() => setMobileMenuOpen(false)}
        >
          <div
            className="w-[290px] max-w-[85vw] bg-white h-full flex flex-col justify-between p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-5 overflow-y-auto">
              <div className="flex items-center justify-between pb-3 border-b border-[#E2E8F0]">
                <div className="min-w-0">
                  <div className="text-sm font-bold text-[#0F172A] truncate">
                    {agentProfile?.companyName || brandName}
                  </div>
                  <div className="text-[11px] text-[#0F766E] font-semibold">
                    {agentProfile?.code ? `${agentProfile.code} · ` : ''}
                    {agentProfile?.contractMode === 'net_rate'
                      ? 'Net Rate Contract'
                      : `${agentProfile?.commissionRatePct ?? 15}% Commission`}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setMobileMenuOpen(false)}
                  className="min-h-[44px] min-w-[44px] -mr-2 rounded-xl text-slate-500 hover:bg-slate-100 flex items-center justify-center cursor-pointer"
                  aria-label="Close navigation"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              <nav className="space-y-1" aria-label="All agent menus">
                {navItems.map((item) => {
                  const Icon = item.icon;
                  const isActive = activeTab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => selectTab(item.id)}
                      className={`w-full min-h-[44px] px-3 rounded-xl text-xs font-semibold flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                        isActive
                          ? 'bg-[#F0FDFA] text-[#0F766E] border border-[#99F6E4]'
                          : 'text-[#475569] hover:bg-[#F8FAFC] border border-transparent'
                      }`}
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        <Icon className="w-4 h-4 shrink-0" />
                        <span className="truncate">{item.label}</span>
                      </span>
                      {item.count !== undefined && item.count > 0 && (
                        <span className="text-[11px] font-bold tabular-nums text-[#0F766E]">
                          {item.count}
                        </span>
                      )}
                    </button>
                  );
                })}
              </nav>
            </div>
            <div className="pt-3 border-t border-[#E2E8F0] space-y-2">
              {isManagerOrBoss(effectiveRole, user.email) && (
                <Link
                  to="/admin"
                  onClick={() => setMobileMenuOpen(false)}
                  className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] hover:bg-slate-100 text-xs font-semibold text-[#0F172A] flex items-center justify-center gap-2 transition-colors"
                >
                  <Building2 className="w-4 h-4 text-[#0F766E]" />
                  <span>Admin Console</span>
                </Link>
              )}
              <button
                type="button"
                onClick={handleSignOut}
                className="w-full min-h-[44px] rounded-xl border border-red-200 bg-red-50 text-red-700 text-xs font-bold flex items-center justify-center gap-2 cursor-pointer"
              >
                <LogOut className="w-4 h-4" />
                <span>Sign Out</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Content Viewport */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar Contract: Compact title on mobile, breadcrumb on sm+, 1 primary CTA on right */}
        <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-md border-b border-[#E2E8F0] px-3.5 sm:px-6 lg:px-8 h-14 sm:h-16 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="min-w-0">
              <div className="hidden sm:block text-xs text-[#64748B] truncate">
                Agent Portal / <span className="text-[#0F172A] font-semibold">{activeNavTitle}</span>
              </div>
              <h1 className="text-[15px] sm:text-lg font-bold text-[#0F172A] tracking-tight truncate">
                {activeTab === 'overview' && agentProfile?.companyName
                  ? agentProfile.companyName
                  : activeNavTitle}
              </h1>
              {activeTab === 'overview' && agentProfile && (
                <div className="sm:hidden text-[11px] font-medium text-[#0F766E] truncate tabular-nums">
                  {agentProfile.code} ·{' '}
                  {agentProfile.contractMode === 'net_rate'
                    ? 'Net Rate'
                    : `${agentProfile.commissionRatePct}% Comm.`}
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {activeTab !== 'new-booking' && (
              <button
                type="button"
                onClick={() => selectTab('new-booking')}
                className="min-h-[38px] sm:min-h-[40px] px-3 sm:px-4 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
              >
                <Plus className="w-4 h-4" />
                <span>New Booking</span>
              </button>
            )}
          </div>
        </header>

        {/* Global Toast Notification */}
        {toast && (
          <div className="px-4 sm:px-6 lg:px-8 pt-4">
            <div
              className={`rounded-xl border px-4 py-3 text-xs font-semibold flex items-center justify-between gap-3 ${
                toast.type === 'success'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-red-50 border-red-200 text-red-900'
              }`}
            >
              <div className="flex items-center gap-2">
                {toast.type === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                ) : (
                  <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
                )}
                <span>{toast.text}</span>
              </div>
              <button
                type="button"
                onClick={() => setToast(null)}
                className="opacity-70 hover:opacity-100 cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        <main
          className={`flex-1 px-3.5 sm:px-6 lg:px-8 py-4 sm:py-6 lg:pb-8 max-w-[1360px] w-full mx-auto space-y-4 sm:space-y-6 ${
            activeTab === 'new-booking' && bookingCalc.lines.length > 0
              ? 'pb-[calc(9.5rem+env(safe-area-inset-bottom))]'
              : 'pb-[calc(6.25rem+env(safe-area-inset-bottom))]'
          }`}
        >
          {/* =============================================================== */}
          {/* TAB 1: OVERVIEW                                                 */}
          {/* =============================================================== */}
          {activeTab === 'overview' && (
            <div className="space-y-4 sm:space-y-6">
              {/* Contract Terms Summary Strip */}
              {agentProfile && (
                <div className="bg-white border border-[#E2E8F0] rounded-2xl p-4 sm:p-5 flex flex-col md:flex-row md:items-center justify-between gap-3.5 sm:gap-4">
                  <div className="space-y-1 min-w-0">
                    <div className="text-[11px] sm:text-xs font-semibold text-[#64748B]">
                      Active Partner Contract · {agentProfile.code}
                    </div>
                    <div className="hidden sm:block text-lg font-bold text-[#0F172A]">
                      {agentProfile.companyName}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] sm:text-xs text-[#475569] tabular-nums">
                      <span className="font-semibold text-[#0F766E]">
                        {agentProfile.contractMode === 'net_rate'
                          ? 'Net Rate Contract'
                          : `${agentProfile.commissionRatePct}% Booking Comm.`}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>On-Site: {agentProfile.onSiteCommissionRatePct}%</span>
                      <span className="hidden sm:inline" aria-hidden="true">
                        ·
                      </span>
                      <span className="hidden sm:inline">
                        Terms: {agentProfile.paymentMode.replace('_', ' ')}
                      </span>
                      {agentProfile.creditLimitIDR > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>
                            Avail: {formatIDR(summaryStats.creditAvailable)}
                            <span className="hidden sm:inline">
                              {' '}
                              / {formatIDR(agentProfile.creditLimitIDR)}
                            </span>
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="grid grid-cols-2 md:flex items-center gap-2 shrink-0 w-full md:w-auto">
                    <button
                      type="button"
                      onClick={() => selectTab('contract-rates')}
                      className="min-h-[42px] sm:min-h-[40px] px-3 sm:px-3.5 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] hover:bg-slate-100 text-xs font-semibold text-[#0F172A] cursor-pointer whitespace-nowrap text-center"
                    >
                      Rate Sheet
                    </button>
                    <button
                      type="button"
                      onClick={() => selectTab('payment-form')}
                      className="min-h-[42px] sm:min-h-[40px] px-3 sm:px-3.5 rounded-xl border border-[#99F6E4] bg-[#F0FDFA] hover:bg-[#CCFBF1] text-xs font-semibold text-[#0F766E] cursor-pointer whitespace-nowrap text-center"
                    >
                      Submit Payment
                    </button>
                  </div>
                </div>
              )}

              {/* 2-Column Mobile / 4-Column Desktop KPI Grid */}
              <div className="grid grid-cols-2 xl:grid-cols-4 gap-2.5 sm:gap-4">
                <div className="bg-white border border-[#E2E8F0] rounded-2xl p-3.5 sm:p-5 space-y-1 sm:space-y-1.5 min-w-0">
                  <div className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-[#64748B] truncate">
                    Total Bookings
                  </div>
                  <div className="text-lg sm:text-2xl font-bold text-[#0F172A] tabular-nums leading-tight">
                    {summaryStats.totalBookings}
                  </div>
                  <div className="text-[11px] sm:text-xs text-[#64748B] tabular-nums truncate">
                    {summaryStats.activeBookings} upcoming
                  </div>
                </div>

                <div className="bg-white border border-[#E2E8F0] rounded-2xl p-3.5 sm:p-5 space-y-1 sm:space-y-1.5 min-w-0">
                  <div className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-[#64748B] truncate">
                    {agentProfile?.contractMode === 'net_rate'
                      ? 'Contract Volume'
                      : 'Gross Bookings'}
                  </div>
                  <div className="text-base sm:text-2xl font-bold text-[#0F172A] tabular-nums leading-tight truncate">
                    {formatIDR(summaryStats.grossTotal)}
                  </div>
                  <div className="text-[11px] sm:text-xs text-[#64748B] tabular-nums truncate">
                    Net: {formatIDR(summaryStats.totalBillable)}
                  </div>
                </div>

                <div className="bg-white border border-[#E2E8F0] rounded-2xl p-3.5 sm:p-5 space-y-1 sm:space-y-1.5 min-w-0">
                  <div className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-[#64748B] truncate">
                    Commission Earned
                  </div>
                  <div className="text-base sm:text-2xl font-bold text-[#0F766E] tabular-nums leading-tight truncate">
                    {formatIDR(summaryStats.totalCommissionEarned)}
                  </div>
                  <div className="text-[11px] sm:text-xs text-[#64748B] tabular-nums truncate">
                    <span className="sm:hidden">
                      On-site: {formatIDR(summaryStats.onSiteCommissionIDR)}
                    </span>
                    <span className="hidden sm:inline">
                      Booking: {formatIDR(summaryStats.bookingCommissionTotal)} · On-site:{' '}
                      {formatIDR(summaryStats.onSiteCommissionIDR)}
                    </span>
                  </div>
                </div>

                <div className="bg-white border border-[#E2E8F0] rounded-2xl p-3.5 sm:p-5 space-y-1 sm:space-y-1.5 min-w-0">
                  <div className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-[#64748B] truncate">
                    Balance Due
                  </div>
                  <div
                    className={`text-base sm:text-2xl font-bold tabular-nums leading-tight truncate ${
                      summaryStats.outstandingBalance > 0 ? 'text-[#D97706]' : 'text-[#059669]'
                    }`}
                  >
                    {formatIDR(summaryStats.outstandingBalance)}
                  </div>
                  <div className="text-[11px] sm:text-xs text-[#64748B] tabular-nums truncate">
                    {summaryStats.unpaidInvoiceCount} open invoice
                    {summaryStats.unpaidInvoiceCount === 1 ? '' : 's'}
                    {summaryStats.pendingSubmissionsIDR > 0
                      ? ` · ${formatIDR(summaryStats.pendingSubmissionsIDR)} verifying`
                      : ''}
                  </div>
                </div>
              </div>

              {/* Recent Bookings & Open Invoices Split */}
              <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 sm:gap-5">
                <div className="xl:col-span-7 bg-white border border-[#E2E8F0] rounded-2xl overflow-hidden">
                  <div className="px-4 sm:px-5 py-3.5 sm:py-4 border-b border-[#E2E8F0] flex items-center justify-between gap-3">
                    <div>
                      <h2 className="text-sm font-bold text-[#0F172A]">Recent Bookings</h2>
                      <p className="hidden sm:block text-xs text-[#64748B]">
                        Click any booking to view wristband status and invoice
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => selectTab('bookings')}
                      className="min-h-[36px] px-1 text-xs font-semibold text-[#0F766E] hover:underline cursor-pointer shrink-0"
                    >
                      View all
                    </button>
                  </div>

                  {dataLoading ? (
                    <div className="p-8 text-center text-xs text-[#64748B]">
                      <Loader2 className="w-5 h-5 animate-spin mx-auto mb-2 text-[#0F766E]" />
                      Loading bookings...
                    </div>
                  ) : agentBookings.length === 0 ? (
                    <div className="p-6 sm:p-8 text-center space-y-3">
                      <p className="text-sm font-semibold text-[#0F172A]">No bookings yet</p>
                      <p className="text-xs text-[#64748B]">
                        Create your first guest reservation using your contracted partner rates.
                      </p>
                      <button
                        type="button"
                        onClick={() => selectTab('new-booking')}
                        className="min-h-[42px] px-4 rounded-xl bg-[#0F766E] text-white text-xs font-semibold cursor-pointer"
                      >
                        Create First Booking
                      </button>
                    </div>
                  ) : (
                    <div className="divide-y divide-[#F1F5F9]">
                      {agentBookings.slice(0, 6).map((b) => {
                        const inv = resolveInvoiceAmounts(b);
                        const payMeta = getPaymentStatusMeta(b.paymentStatus);
                        const pax =
                          Number(b.participants?.adults || 0) +
                          Number(b.participants?.children || 0);
                        return (
                          <button
                            key={b.id}
                            type="button"
                            onClick={() => setDetailBooking(b)}
                            className="w-full px-4 sm:px-5 py-3 sm:py-3.5 hover:bg-[#F8FAFC] active:bg-slate-50 flex items-center justify-between gap-3 text-left transition-colors cursor-pointer"
                          >
                            <div className="min-w-0">
                              <div className="text-[13px] sm:text-sm font-semibold text-[#0F172A] truncate">
                                {b.customerData?.fullName || 'Guest'} · {b.tourTitle || b.packageName}
                              </div>
                              <div className="text-[11px] sm:text-xs text-[#64748B] tabular-nums mt-0.5 truncate">
                                #{b.id.slice(-6).toUpperCase()} · {b.date || '—'} · {pax} Pax ·{' '}
                                <span className={payMeta.textClass}>{payMeta.shortLabel}</span>
                              </div>
                            </div>
                            <div className="text-right shrink-0 tabular-nums">
                              <div className="text-[13px] sm:text-sm font-bold text-[#0F172A]">
                                {formatIDR(inv.billableTotal)}
                              </div>
                              {inv.comm > 0 && (
                                <div className="text-[11px] text-[#0F766E] font-medium">
                                  Comm. {formatIDR(inv.comm)}
                                </div>
                              )}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Open Invoices & Quick Pay */}
                <div className="xl:col-span-5 bg-white border border-[#E2E8F0] rounded-2xl overflow-hidden">
                  <div className="px-4 sm:px-5 py-3.5 sm:py-4 border-b border-[#E2E8F0] flex items-center justify-between gap-3">
                    <div>
                      <h2 className="text-sm font-bold text-[#0F172A]">Open Invoices</h2>
                      <p className="hidden sm:block text-xs text-[#64748B]">
                        Unpaid or partially paid partner invoices
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => selectTab('invoices')}
                      className="min-h-[36px] px-1 text-xs font-semibold text-[#0F766E] hover:underline cursor-pointer shrink-0"
                    >
                      All invoices
                    </button>
                  </div>

                  {unpaidInvoices.length === 0 ? (
                    <div className="p-6 sm:p-8 text-center space-y-1.5">
                      <CheckCircle2 className="w-6 h-6 text-emerald-600 mx-auto" />
                      <p className="text-sm font-semibold text-[#0F172A]">All invoices settled</p>
                      <p className="text-xs text-[#64748B]">
                        You have zero outstanding balance at the moment.
                      </p>
                    </div>
                  ) : (
                    <div className="divide-y divide-[#F1F5F9]">
                      {unpaidInvoices.slice(0, 5).map(({ booking, summary }) => (
                        <div
                          key={booking.id}
                          className="px-4 sm:px-5 py-3 sm:py-3.5 flex items-center justify-between gap-3"
                        >
                          <div className="min-w-0">
                            <div className="text-[13px] sm:text-sm font-semibold text-[#0F172A] tabular-nums truncate">
                              {summary.invoiceNumber}
                            </div>
                            <div className="text-[11px] sm:text-xs text-[#64748B] truncate">
                              {booking.customerData?.fullName || 'Guest'} · Due {summary.invoiceDueDate}
                            </div>
                          </div>
                          <div className="flex items-center gap-2.5 sm:gap-3 shrink-0">
                            <div className="text-right tabular-nums">
                              <div className="text-[13px] sm:text-sm font-bold text-[#D97706]">
                                {formatIDR(summary.balanceDue)}
                              </div>
                              <div className="text-[11px] text-[#64748B]">
                                {summary.statusMeta.shortLabel}
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => openPayFormForBooking(booking)}
                              className="min-h-[40px] sm:min-h-[34px] px-3.5 sm:px-3 rounded-lg bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold cursor-pointer whitespace-nowrap"
                            >
                              Pay
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* =============================================================== */}
          {/* TAB 2: QUICK MULTI-PRODUCT BOOKING                              */}
          {/* =============================================================== */}
          {activeTab === 'new-booking' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-6 items-start">
              {/* Left: Product Picker with inline participant steppers */}
              <div className="lg:col-span-7 space-y-3">
                <div className="bg-white border border-[#E2E8F0] rounded-2xl p-3 sm:p-3.5 space-y-2.5">
                  <div className="relative">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={bookingProductSearch}
                      onChange={(e) => setBookingProductSearch(e.target.value)}
                      placeholder="Search product..."
                      className="w-full min-h-[40px] pl-9 pr-3 text-xs sm:text-sm bg-[#F8FAFC] border border-[#E2E8F0] rounded-xl focus:bg-white focus:border-[#0F766E] outline-none"
                    />
                  </div>
                  <div className="flex items-center gap-1 p-1 bg-[#F1F5F9] rounded-xl overflow-x-auto">
                    <button
                      type="button"
                      onClick={() => setBookingCategoryFilter('all')}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer whitespace-nowrap ${
                        bookingCategoryFilter === 'all'
                          ? 'bg-white text-[#0F172A] shadow-xs'
                          : 'text-[#64748B] hover:text-[#0F172A]'
                      }`}
                    >
                      All
                    </button>
                    {CATEGORY_MODULES.map((m) => (
                      <button
                        key={m.key}
                        type="button"
                        onClick={() => setBookingCategoryFilter(m.key)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer whitespace-nowrap ${
                          bookingCategoryFilter === m.key
                            ? 'bg-white text-[#0F172A] shadow-xs'
                            : 'text-[#64748B] hover:text-[#0F172A]'
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="bg-white border border-[#E2E8F0] rounded-2xl divide-y divide-[#F1F5F9] max-h-[540px] overflow-y-auto">
                  {filteredBookingProducts.length === 0 ? (
                    <div className="p-8 text-center text-xs text-[#64748B]">
                      No active products match your search.
                    </div>
                  ) : (
                    filteredBookingProducts.map((item) => {
                      const line = selectedBookingLines.find((l) => l.productId === item.id);
                      const isAdded = Boolean(line);
                      const linePax = line ? line.adults + line.children : 0;

                      return (
                        <div
                          key={item.id}
                          onClick={() => {
                            if (!isAdded) addBookingProduct(item.id);
                          }}
                          className={`px-3.5 sm:px-4 py-3 flex items-center justify-between gap-3 transition-colors ${
                            isAdded
                              ? 'bg-[#F0FDFA]'
                              : 'hover:bg-[#F8FAFC] cursor-pointer'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="text-[13px] sm:text-sm font-semibold text-[#0F172A] truncate">
                              {item.name}
                            </div>
                            <div className="text-[11px] sm:text-xs text-[#64748B] tabular-nums mt-0.5 truncate">
                              {CATEGORY_LABELS[item.categoryKey]} ·{' '}
                              <span className="font-semibold text-[#0F766E]">
                                {formatIDR(item.payablePerAdultIDR)}
                              </span>
                              /{item.unitLabel}
                            </div>
                          </div>

                          {!isAdded ? (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                addBookingProduct(item.id);
                              }}
                              className="min-h-[38px] px-3.5 rounded-xl border border-[#99F6E4] bg-white hover:bg-[#F0FDFA] text-[#0F766E] text-xs font-semibold inline-flex items-center gap-1 shrink-0 cursor-pointer"
                            >
                              <Plus className="w-3.5 h-3.5" />
                              <span>Add</span>
                            </button>
                          ) : (
                            <div
                              className="flex items-center gap-1 bg-white border border-[#99F6E4] rounded-xl p-0.5 shrink-0"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <button
                                type="button"
                                aria-label={`Decrease participants for ${item.name}`}
                                onClick={() =>
                                  updateBookingLine(item.id, {
                                    adults: Math.max(0, (line?.adults || 0) - 1),
                                  })
                                }
                                className="min-w-[34px] min-h-[34px] rounded-lg hover:bg-[#F0FDFA] text-[#0F766E] flex items-center justify-center cursor-pointer"
                              >
                                <Minus className="w-3.5 h-3.5" />
                              </button>
                              <span className="min-w-[26px] text-center text-xs font-bold text-[#0F172A] tabular-nums">
                                {linePax}
                              </span>
                              <button
                                type="button"
                                aria-label={`Increase participants for ${item.name}`}
                                onClick={() =>
                                  updateBookingLine(item.id, {
                                    adults: (line?.adults || 0) + 1,
                                  })
                                }
                                className="min-w-[34px] min-h-[34px] rounded-lg bg-[#0F766E] hover:bg-[#115E59] text-white flex items-center justify-center cursor-pointer"
                              >
                                <Plus className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </div>

              {/* Right: Selected Products + Guest Name (only required) + Collapsed Optional */}
              <form
                id="agent-booking-checkout"
                onSubmit={handleCreateAgentBooking}
                className="lg:col-span-5 bg-white border border-[#E2E8F0] rounded-2xl p-4 sm:p-5 space-y-4 lg:sticky lg:top-20"
              >
                <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#F1F5F9]">
                  <div>
                    <h2 className="text-sm sm:text-base font-bold text-[#0F172A]">
                      Selected Products ({bookingCalc.lines.length})
                    </h2>
                    <div className="text-[11px] text-[#64748B] tabular-nums">
                      {bookingCalc.totalPax} participant{bookingCalc.totalPax === 1 ? '' : 's'} total
                    </div>
                  </div>
                  {bookingCalc.lines.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedBookingLines([]);
                        setExpandedChildLines({});
                      }}
                      className="text-xs font-semibold text-[#64748B] hover:text-red-600 cursor-pointer"
                    >
                      Clear
                    </button>
                  )}
                </div>

                {/* Selected Line Items */}
                {bookingCalc.lines.length === 0 ? (
                  <div className="p-4 rounded-xl border border-dashed border-[#CBD5E1] bg-[#F8FAFC] text-center text-xs text-[#64748B]">
                    Tap <span className="font-semibold text-[#0F766E]">+ Add</span> on one or more products to start.
                  </div>
                ) : (
                  <div className="space-y-2.5 max-h-[260px] overflow-y-auto pr-0.5">
                    {bookingCalc.lines.map((line, idx) => {
                      const showChild =
                        Boolean(expandedChildLines[line.product.id]) || line.children > 0;
                      return (
                        <div
                          key={line.product.id}
                          className="p-3 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] space-y-2"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="text-xs font-bold text-[#0F172A] truncate">
                                {idx + 1}. {line.product.name}
                              </div>
                              <div className="text-[11px] text-[#64748B] tabular-nums">
                                {formatIDR(line.product.payablePerAdultIDR)}/pax
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => removeBookingLine(line.product.id)}
                              aria-label={`Remove ${line.product.name}`}
                              className="p-1 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 cursor-pointer shrink-0"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>

                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5">
                              <div className="flex items-center gap-0.5 bg-white border border-[#E2E8F0] rounded-lg p-0.5">
                                <button
                                  type="button"
                                  aria-label={`Decrease adults for ${line.product.name}`}
                                  onClick={() =>
                                    updateBookingLine(line.product.id, {
                                      adults: Math.max(0, line.adults - 1),
                                    })
                                  }
                                  className="min-w-[28px] min-h-[28px] rounded hover:bg-slate-100 flex items-center justify-center cursor-pointer"
                                >
                                  <Minus className="w-3 h-3" />
                                </button>
                                <span className="min-w-[22px] text-center text-xs font-bold tabular-nums">
                                  {line.adults}
                                </span>
                                <button
                                  type="button"
                                  aria-label={`Increase adults for ${line.product.name}`}
                                  onClick={() =>
                                    updateBookingLine(line.product.id, {
                                      adults: line.adults + 1,
                                    })
                                  }
                                  className="min-w-[28px] min-h-[28px] rounded hover:bg-slate-100 flex items-center justify-center cursor-pointer"
                                >
                                  <Plus className="w-3 h-3" />
                                </button>
                              </div>
                              <span className="text-[11px] text-[#64748B]">
                                {showChild ? 'Adult' : 'Pax'}
                              </span>
                              {!showChild && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedChildLines((prev) => ({
                                      ...prev,
                                      [line.product.id]: true,
                                    }))
                                  }
                                  className="text-[11px] font-semibold text-[#0F766E] hover:underline ml-1 cursor-pointer"
                                >
                                  + Child
                                </button>
                              )}
                            </div>

                            <div className="text-xs font-bold text-[#0F172A] tabular-nums">
                              {formatIDR(line.netPayableTotal)}
                            </div>
                          </div>

                          {showChild && (
                            <div className="flex items-center gap-1.5 pt-1 border-t border-[#E2E8F0]">
                              <div className="flex items-center gap-0.5 bg-white border border-[#E2E8F0] rounded-lg p-0.5">
                                <button
                                  type="button"
                                  aria-label={`Decrease children for ${line.product.name}`}
                                  onClick={() =>
                                    updateBookingLine(line.product.id, {
                                      children: Math.max(0, line.children - 1),
                                    })
                                  }
                                  className="min-w-[28px] min-h-[28px] rounded hover:bg-slate-100 flex items-center justify-center cursor-pointer"
                                >
                                  <Minus className="w-3 h-3" />
                                </button>
                                <span className="min-w-[22px] text-center text-xs font-bold tabular-nums">
                                  {line.children}
                                </span>
                                <button
                                  type="button"
                                  aria-label={`Increase children for ${line.product.name}`}
                                  onClick={() =>
                                    updateBookingLine(line.product.id, {
                                      children: line.children + 1,
                                    })
                                  }
                                  className="min-w-[28px] min-h-[28px] rounded hover:bg-slate-100 flex items-center justify-center cursor-pointer"
                                >
                                  <Plus className="w-3 h-3" />
                                </button>
                              </div>
                              <span className="text-[11px] text-[#64748B] tabular-nums">
                                Child ({formatIDR(line.product.payablePerChildIDR)})
                              </span>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Required Fields: Guest Name & Travel Date */}
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 pt-2 border-t border-[#F1F5F9]">
                  <div className="sm:col-span-7 space-y-1.5 min-w-0">
                    <label
                      htmlFor="agent-guest-name-input"
                      className="text-xs font-bold text-[#0F172A]"
                    >
                      Guest Name <span className="text-red-600">*</span>
                    </label>
                    <input
                      id="agent-guest-name-input"
                      type="text"
                      required
                      value={guestName}
                      onChange={(e) => setGuestName(e.target.value)}
                      placeholder="Enter lead guest name"
                      className="w-full min-w-0 min-h-[44px] px-3.5 text-sm bg-[#F8FAFC] border border-[#E2E8F0] rounded-xl focus:bg-white focus:border-[#0F766E] outline-none"
                    />
                  </div>
                  <div className="sm:col-span-5 space-y-1.5 min-w-0">
                    <label
                      htmlFor="agent-travel-date-btn"
                      className="text-xs font-bold text-[#0F172A]"
                    >
                      Travel Date <span className="text-red-600">*</span>
                    </label>
                    <ModernDatePicker
                      id="agent-travel-date-btn"
                      value={bookingDate}
                      onChange={setBookingDate}
                      minDate={todayYmd()}
                      placeholder="Select date"
                      ariaLabel="Select travel date"
                    />
                  </div>
                </div>

                {/* Collapsible Optional Fields */}
                <div className="border border-[#E2E8F0] rounded-xl overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setShowOptionalBookingFields((v) => !v)}
                    aria-expanded={showOptionalBookingFields}
                    className="w-full px-3.5 py-3 bg-[#F8FAFC] hover:bg-slate-100/80 flex items-center justify-between gap-2 text-left transition-colors cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-[#0F172A]">
                        Optional details
                      </div>
                      <div className="text-[11px] text-[#64748B] tabular-nums truncate">
                        {bookingTimeSlot} WITA ·{' '}
                        {guestPhone || guestEmail || guestCountry
                          ? 'Contact added'
                          : 'Phone, email, country, notes'}
                      </div>
                    </div>
                    {showOptionalBookingFields ? (
                      <ChevronUp className="w-4 h-4 text-[#64748B] shrink-0" />
                    ) : (
                      <ChevronDown className="w-4 h-4 text-[#64748B] shrink-0" />
                    )}
                  </button>

                  {showOptionalBookingFields && (
                    <div className="p-3.5 space-y-3 border-t border-[#E2E8F0] bg-white">
                      <div className="space-y-1">
                        <label className="text-[11px] font-semibold text-[#475569]">
                          Time Slot
                        </label>
                        <select
                          value={bookingTimeSlot}
                          onChange={(e) => setBookingTimeSlot(e.target.value)}
                          className="w-full min-h-[38px] px-2.5 text-xs bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg focus:bg-white focus:border-[#0F766E] outline-none tabular-nums"
                        >
                          {TIME_SLOTS.map((t) => (
                            <option key={t} value={t}>
                              {t} WITA
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <div className="space-y-1">
                          <label className="text-[11px] font-semibold text-[#475569]">
                            Phone / WhatsApp
                          </label>
                          <input
                            type="tel"
                            value={guestPhone}
                            onChange={(e) => setGuestPhone(e.target.value)}
                            placeholder="+62 812..."
                            className="w-full min-h-[38px] px-2.5 text-xs bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg focus:bg-white focus:border-[#0F766E] outline-none"
                          />
                        </div>
                        <div className="space-y-1">
                          <label className="text-[11px] font-semibold text-[#475569]">Email</label>
                          <input
                            type="email"
                            value={guestEmail}
                            onChange={(e) => setGuestEmail(e.target.value)}
                            placeholder="guest@email.com"
                            className="w-full min-h-[38px] px-2.5 text-xs bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg focus:bg-white focus:border-[#0F766E] outline-none"
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <div className="space-y-1">
                          <label className="text-[11px] font-semibold text-[#475569]">
                            Country
                          </label>
                          <input
                            type="text"
                            value={guestCountry}
                            onChange={(e) => setGuestCountry(e.target.value)}
                            placeholder="e.g. Australia"
                            className="w-full min-h-[38px] px-2.5 text-xs bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg focus:bg-white focus:border-[#0F766E] outline-none"
                          />
                        </div>
                        <div className="space-y-1">
                          <label className="text-[11px] font-semibold text-[#475569]">
                            Voucher / Ref #
                          </label>
                          <input
                            type="text"
                            value={agentVoucherRef}
                            onChange={(e) => setAgentVoucherRef(e.target.value)}
                            placeholder="Agency ref"
                            className="w-full min-h-[38px] px-2.5 text-xs bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg focus:bg-white focus:border-[#0F766E] outline-none"
                          />
                        </div>
                      </div>

                      <div className="space-y-1">
                        <label className="text-[11px] font-semibold text-[#475569]">
                          Hotel / Pickup
                        </label>
                        <input
                          type="text"
                          value={pickupAddress}
                          onChange={(e) => setPickupAddress(e.target.value)}
                          placeholder="Hotel name & area"
                          className="w-full min-h-[38px] px-2.5 text-xs bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg focus:bg-white focus:border-[#0F766E] outline-none"
                        />
                      </div>

                      <div className="space-y-1">
                        <label className="text-[11px] font-semibold text-[#475569]">
                          Settlement Terms
                        </label>
                        <select
                          value={bookingPaymentChoice}
                          onChange={(e) => setBookingPaymentChoice(e.target.value)}
                          className="w-full min-h-[38px] px-2.5 text-xs bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg focus:bg-white focus:border-[#0F766E] outline-none"
                        >
                          <option value="Agent Credit Invoice">Agent Credit Invoice (Net Terms)</option>
                          <option value="Prepaid Bank Transfer">Prepaid Bank Transfer</option>
                          <option value="Deposit + Balance Invoice">Deposit + Balance Invoice</option>
                        </select>
                      </div>

                      <div className="space-y-1">
                        <label className="text-[11px] font-semibold text-[#475569]">
                          Notes
                        </label>
                        <textarea
                          rows={2}
                          value={specialNotes}
                          onChange={(e) => setSpecialNotes(e.target.value)}
                          placeholder="Dietary or schedule notes..."
                          className="w-full p-2.5 text-xs bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg focus:bg-white focus:border-[#0F766E] outline-none resize-none"
                        />
                      </div>
                    </div>
                  )}
                </div>

                {/* Live Contract Price Breakdown */}
                <div className="p-3.5 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] space-y-1.5 text-xs tabular-nums">
                  {bookingCalc.pricingBasis === 'net_rate' ? (
                    <>
                      <div className="flex justify-between text-[#64748B]">
                        <span>Published Ref ({bookingCalc.totalPax} pax)</span>
                        <span className="line-through">
                          {formatIDR(bookingCalc.publishedRefTotal)}
                        </span>
                      </div>
                      <div className="flex justify-between text-[#0F766E] font-medium">
                        <span>Agency Margin</span>
                        <span>{formatIDR(bookingCalc.agencyMarginTotal)}</span>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="flex justify-between text-[#475569]">
                        <span>Gross ({bookingCalc.totalPax} pax)</span>
                        <span>{formatIDR(bookingCalc.grossTotal)}</span>
                      </div>
                      <div className="flex justify-between text-[#0F766E] font-medium">
                        <span>Commission ({bookingCalc.commissionPct}%)</span>
                        <span>- {formatIDR(bookingCalc.commissionTotal)}</span>
                      </div>
                    </>
                  )}
                  <div className="pt-1.5 border-t border-[#E2E8F0] flex justify-between items-baseline">
                    <span className="font-bold text-[#0F172A]">Net Payable</span>
                    <span className="text-base sm:text-lg font-bold text-[#0F172A]">
                      {formatIDR(bookingCalc.netPayableTotal)}
                    </span>
                  </div>
                </div>

                {/* Desktop Inline Submit Button (Mobile uses the single floating summary/submit bar below) */}
                <button
                  type="submit"
                  disabled={submittingBooking || bookingCalc.lines.length === 0}
                  className="hidden lg:flex w-full min-h-[46px] rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-sm font-semibold items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
                >
                  {submittingBooking ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <>
                      <span>
                        Confirm Booking
                        {bookingCalc.netPayableTotal > 0
                          ? ` · ${formatIDR(bookingCalc.netPayableTotal)}`
                          : ''}
                      </span>
                      <ArrowRight className="w-4 h-4" />
                    </>
                  )}
                </button>
              </form>

              {/* Single Floating Mobile Summary & Submit Button */}
              {bookingCalc.lines.length > 0 && (
                <div className="lg:hidden fixed bottom-[calc(5.25rem+env(safe-area-inset-bottom))] inset-x-4 z-30 flex justify-center">
                  <button
                    type="button"
                    disabled={submittingBooking}
                    onClick={() => {
                      if (!guestName.trim()) {
                        const input = document.getElementById(
                          'agent-guest-name-input'
                        ) as HTMLInputElement | null;
                        input?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        window.setTimeout(() => input?.focus(), 300);
                        showToast('error', 'Please enter guest name to confirm booking.');
                        return;
                      }
                      if (!bookingDate) {
                        const btn = document.getElementById('agent-travel-date-btn');
                        btn?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        showToast('error', 'Please select a travel date.');
                        return;
                      }
                      const formEl = document.getElementById(
                        'agent-booking-checkout'
                      ) as HTMLFormElement | null;
                      formEl?.requestSubmit();
                    }}
                    className="w-full max-w-[390px] min-h-[50px] px-4 rounded-2xl bg-[#0F766E] hover:bg-[#115E59] active:scale-[0.99] text-white shadow-[0_10px_28px_rgba(15,118,110,0.32)] flex items-center justify-between gap-3 text-xs font-semibold cursor-pointer tabular-nums transition-all disabled:opacity-60"
                  >
                    {submittingBooking ? (
                      <span className="w-full flex items-center justify-center gap-2 text-sm">
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Confirming...</span>
                      </span>
                    ) : (
                      <>
                        <span className="text-white/95">
                          {bookingCalc.lines.length} item{bookingCalc.lines.length === 1 ? '' : 's'} ·{' '}
                          {bookingCalc.totalPax} pax
                        </span>
                        <span className="inline-flex items-center gap-1.5 font-bold text-sm text-white">
                          <span>Confirm · {formatIDR(bookingCalc.netPayableTotal)}</span>
                          <ArrowRight className="w-4 h-4" />
                        </span>
                      </>
                    )}
                  </button>
                </div>
              )}
            </div>
          )}

          {/* =============================================================== */}
          {/* TAB 3: BOOKINGS TRACKER (COMPACT VIEW)                          */}
          {/* =============================================================== */}
          {activeTab === 'bookings' && (
            <div className="space-y-3 sm:space-y-4">
              <div className="bg-white border border-[#E2E8F0] rounded-2xl p-3 sm:p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <div className="relative flex-1 max-w-md">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={bookingSearch}
                    onChange={(e) => setBookingSearch(e.target.value)}
                    placeholder="Search guest or #code..."
                    className="w-full min-h-[38px] pl-9 pr-3 text-xs bg-[#F8FAFC] border border-[#E2E8F0] rounded-xl focus:bg-white focus:border-[#0F766E] outline-none"
                  />
                </div>
                <div className="flex items-center gap-1 p-1 bg-[#F1F5F9] rounded-xl overflow-x-auto">
                  {(
                    [
                      { id: 'all', label: 'All' },
                      { id: 'active', label: 'Upcoming' },
                      { id: 'completed', label: 'Done' },
                      { id: 'cancelled', label: 'Cancelled' },
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setBookingStatusFilter(f.id)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer whitespace-nowrap ${
                        bookingStatusFilter === f.id
                          ? 'bg-white text-[#0F172A] shadow-xs'
                          : 'text-[#64748B] hover:text-[#0F172A]'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="bg-white border border-[#E2E8F0] rounded-2xl overflow-hidden">
                {filteredBookings.length === 0 ? (
                  <div className="p-8 text-center text-xs sm:text-sm text-[#64748B]">
                    No bookings found.
                  </div>
                ) : (
                  <div className="divide-y divide-[#F1F5F9]">
                    {/* Compact Desktop Header Row */}
                    <div className="hidden md:grid md:grid-cols-12 gap-3 px-4 py-2.5 bg-[#F8FAFC] text-[10px] font-semibold uppercase tracking-wider text-[#64748B]">
                      <div className="col-span-2">Date / Code</div>
                      <div className="col-span-3">Guest</div>
                      <div className="col-span-4">Product</div>
                      <div className="col-span-2 text-right">Total</div>
                      <div className="col-span-1 text-right">Inv</div>
                    </div>

                    {filteredBookings.map((b) => {
                      const inv = resolveInvoiceAmounts(b);
                      const payMeta = getPaymentStatusMeta(b.paymentStatus);
                      const pax =
                        Number(b.participants?.adults || 0) +
                        Number(b.participants?.children || 0);
                      const itemsCount = Array.isArray(b.bookedItems) ? b.bookedItems.length : 0;
                      const productLabel =
                        b.tourTitle ||
                        (itemsCount > 1
                          ? `${b.bookedItems[0]?.title || b.packageName} + ${itemsCount - 1}`
                          : b.packageName);

                      return (
                        <div
                          key={b.id}
                          onClick={() => setDetailBooking(b)}
                          className="px-3.5 sm:px-4 py-2.5 hover:bg-[#F8FAFC] active:bg-slate-50 cursor-pointer transition-colors"
                        >
                          {/* Compact Mobile 2-Line Row */}
                          <div className="md:hidden space-y-0.5">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[13px] font-semibold text-[#0F172A] truncate">
                                {b.customerData?.fullName || 'Guest'}
                              </span>
                              <span className="text-[13px] font-bold text-[#0F172A] tabular-nums shrink-0">
                                {formatIDR(inv.billableTotal)}
                              </span>
                            </div>
                            <div className="flex items-center justify-between gap-2 text-[11px] tabular-nums">
                              <span className="text-[#64748B] truncate">
                                {b.date || '—'} · {productLabel} · {pax}p
                              </span>
                              <span className={`font-semibold shrink-0 ${payMeta.textClass}`}>
                                {payMeta.shortLabel}
                              </span>
                            </div>
                          </div>

                          {/* Compact Desktop Single-Row */}
                          <div className="hidden md:grid md:grid-cols-12 gap-3 items-center">
                            <div className="col-span-2 tabular-nums leading-tight">
                              <div className="text-xs font-semibold text-[#0F172A]">
                                {b.date || '—'}
                              </div>
                              <div className="text-[11px] text-[#64748B]">
                                #{b.id.slice(-6).toUpperCase()}
                              </div>
                            </div>

                            <div className="col-span-3 min-w-0">
                              <div className="text-xs font-semibold text-[#0F172A] truncate">
                                {b.customerData?.fullName || 'Guest'}
                              </div>
                            </div>

                            <div className="col-span-4 min-w-0">
                              <div className="text-xs text-[#475569] truncate tabular-nums">
                                {productLabel} · {pax} pax
                              </div>
                            </div>

                            <div className="col-span-2 text-right tabular-nums leading-tight">
                              <div className="text-xs font-bold text-[#0F172A]">
                                {formatIDR(inv.billableTotal)}
                              </div>
                              <div className={`text-[10px] font-semibold ${payMeta.textClass}`}>
                                {payMeta.shortLabel}
                              </div>
                            </div>

                            <div className="col-span-1 flex justify-end">
                              <button
                                type="button"
                                aria-label={`View invoice for ${b.customerData?.fullName || 'Guest'}`}
                                title="View Invoice"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setInvoiceModalBooking(b);
                                }}
                                className="min-w-[32px] min-h-[32px] rounded-lg border border-[#E2E8F0] bg-white hover:bg-[#F0FDFA] hover:border-[#99F6E4] text-[#0F766E] flex items-center justify-center cursor-pointer"
                              >
                                <Printer className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* =============================================================== */}
          {/* TAB 4: CONTRACT RATES SHEET                                     */}
          {/* =============================================================== */}
          {activeTab === 'contract-rates' && agentProfile && (
            <div className="space-y-5">
              {/* Contract Terms Header (2-col on mobile, 4-col on desktop) */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4 tabular-nums">
                <div className="bg-white border border-[#E2E8F0] rounded-2xl p-3.5 sm:p-5 min-w-0">
                  <div className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-[#64748B] truncate">
                    Contract Basis
                  </div>
                  <div className="text-sm sm:text-base font-bold text-[#0F766E] mt-1 leading-tight">
                    {agentProfile.contractMode === 'net_rate'
                      ? 'Net Rate'
                      : 'Commission'}
                  </div>
                  <div className="text-[11px] sm:text-xs text-[#64748B] mt-0.5 leading-snug">
                    {agentProfile.contractMode === 'net_rate'
                      ? 'Wholesale net rates'
                      : `${agentProfile.commissionRatePct}% booking comm.`}
                  </div>
                </div>
                <div className="bg-white border border-[#E2E8F0] rounded-2xl p-3.5 sm:p-5 min-w-0">
                  <div className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-[#64748B] truncate">
                    On-Site Comm.
                  </div>
                  <div className="text-sm sm:text-base font-bold text-[#0F172A] mt-1 leading-tight">
                    {agentProfile.onSiteCommissionRatePct}%
                  </div>
                  <div className="text-[11px] sm:text-xs text-[#64748B] mt-0.5 leading-snug">
                    Auto-credited on POS add-ons
                  </div>
                </div>
                <div className="bg-white border border-[#E2E8F0] rounded-2xl p-3.5 sm:p-5 min-w-0">
                  <div className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-[#64748B] truncate">
                    Payment Terms
                  </div>
                  <div className="text-sm sm:text-base font-bold text-[#0F172A] mt-1 leading-tight capitalize">
                    {agentProfile.paymentMode.replace('_', ' ')}
                  </div>
                  <div className="text-[11px] sm:text-xs text-[#64748B] mt-0.5 leading-snug truncate">
                    Channel: {agentProfile.channelType}
                  </div>
                </div>
                <div className="bg-white border border-[#E2E8F0] rounded-2xl p-3.5 sm:p-5 min-w-0">
                  <div className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-[#64748B] truncate">
                    Credit Limit
                  </div>
                  <div className="text-sm sm:text-base font-bold text-[#0F172A] mt-1 leading-tight truncate">
                    {agentProfile.creditLimitIDR > 0
                      ? formatIDR(agentProfile.creditLimitIDR)
                      : 'Prepaid'}
                  </div>
                  <div className="text-[11px] sm:text-xs text-[#64748B] mt-0.5 leading-snug truncate">
                    {agentProfile.creditLimitIDR > 0
                      ? `Avail: ${formatIDR(summaryStats.creditAvailable)}`
                      : 'Via bank transfer'}
                  </div>
                </div>
              </div>

              {/* Search, Category Filter & CSV Export */}
              <div className="bg-white border border-[#E2E8F0] rounded-2xl p-4 flex flex-col md:flex-row md:items-center justify-between gap-3">
                <div className="flex flex-col sm:flex-row gap-2.5 flex-1">
                  <div className="relative flex-1 max-w-sm">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={rateSearch}
                      onChange={(e) => setRateSearch(e.target.value)}
                      placeholder="Search product or SKU..."
                      className="w-full min-h-[40px] pl-9 pr-3 text-xs bg-[#F8FAFC] border border-[#E2E8F0] rounded-xl focus:bg-white focus:border-[#0F766E] outline-none"
                    />
                  </div>
                  <div className="flex items-center gap-1 p-1 bg-[#F1F5F9] rounded-xl overflow-x-auto">
                    <button
                      type="button"
                      onClick={() => setRateCategoryFilter('all')}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer whitespace-nowrap ${
                        rateCategoryFilter === 'all'
                          ? 'bg-white text-[#0F172A] shadow-xs'
                          : 'text-[#64748B]'
                      }`}
                    >
                      All
                    </button>
                    {CATEGORY_MODULES.map((m) => (
                      <button
                        key={m.key}
                        type="button"
                        onClick={() => setRateCategoryFilter(m.key)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer whitespace-nowrap ${
                          rateCategoryFilter === m.key
                            ? 'bg-white text-[#0F172A] shadow-xs'
                            : 'text-[#64748B]'
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() =>
                    downloadCsvFile(
                      `caspla-contract-rates-${agentProfile.code.toLowerCase()}.csv`,
                      [
                        'SKU',
                        'Product',
                        'Category',
                        'Pricing Basis',
                        'Published Rate (IDR)',
                        'Commission %',
                        'Commission / Margin (IDR)',
                        'Net Payable to Caspla (IDR)',
                      ],
                      filteredRates.map((r) => [
                        r.sku,
                        r.name,
                        CATEGORY_LABELS[r.categoryKey],
                        r.pricingBasis === 'net_rate' ? 'Net Rate' : 'Commission',
                        r.publishedPrice,
                        r.commissionPct,
                        r.agencyMarginPerAdultIDR,
                        r.payablePerAdultIDR,
                      ])
                    )
                  }
                  className="min-h-[40px] px-3.5 rounded-xl border border-[#E2E8F0] bg-white hover:bg-[#F8FAFC] text-xs font-semibold text-[#0F172A] inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Download className="w-3.5 h-3.5 text-[#0F766E]" />
                  <span>Export Rate Sheet CSV</span>
                </button>
              </div>

              {/* Rate Sheet Table */}
              <div className="bg-white border border-[#E2E8F0] rounded-2xl overflow-hidden">
                <div className="hidden md:grid md:grid-cols-12 gap-3 px-5 py-3 bg-[#F8FAFC] text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
                  <div className="col-span-4">Product / SKU</div>
                  <div className="col-span-2 text-right">Published Rate</div>
                  <div className="col-span-2 text-right">Contract Term</div>
                  <div className="col-span-2 text-right">Net Payable</div>
                  <div className="col-span-2 text-right">Action</div>
                </div>
                <div className="divide-y divide-[#F1F5F9]">
                  {filteredRates.map((item) => (
                    <div
                      key={item.id}
                      className="px-4 sm:px-5 py-3.5 hover:bg-[#F8FAFC] grid grid-cols-1 md:grid-cols-12 gap-2.5 md:gap-3 items-center transition-colors"
                    >
                      <div className="md:col-span-4 min-w-0">
                        <div className="text-sm font-semibold text-[#0F172A] truncate">
                          {item.name}
                        </div>
                        <div className="text-[11px] sm:text-xs text-[#64748B] tabular-nums truncate">
                          {CATEGORY_LABELS[item.categoryKey]} · {item.sku} · {item.unitLabel}
                          {item.hasCustomOverride ? ' · Custom' : ''}
                        </div>
                      </div>

                      {/* Compact 2-column pricing summary on mobile */}
                      <div className="grid grid-cols-2 gap-2 md:contents">
                        <div className="md:col-span-2 md:text-right text-xs text-[#475569] tabular-nums">
                          <span className="md:hidden block text-[10px] uppercase tracking-wider text-[#64748B]">
                            Published
                          </span>
                          {formatIDR(item.publishedPrice)}
                        </div>

                        <div className="md:col-span-2 md:text-right text-xs font-semibold text-[#0F766E] tabular-nums">
                          <span className="md:hidden block text-[10px] uppercase tracking-wider text-[#64748B] font-semibold">
                            Contract Term
                          </span>
                          {item.pricingBasis === 'net_rate'
                            ? `Margin ${formatIDR(item.agencyMarginPerAdultIDR)}`
                            : `${item.commissionPct}% (${formatIDR(item.commissionAmountIDR)})`}
                        </div>
                      </div>

                      <div className="flex items-center justify-between md:contents pt-1 md:pt-0">
                        <div className="md:col-span-2 md:text-right text-sm font-bold text-[#0F172A] tabular-nums">
                          <span className="md:hidden block text-[10px] font-semibold uppercase tracking-wider text-[#64748B]">
                            Net Payable
                          </span>
                          {formatIDR(item.payablePerAdultIDR)}
                        </div>

                        <div className="md:col-span-2 flex md:justify-end">
                          <button
                            type="button"
                            onClick={() => openBookingWithProduct(item.id)}
                            className="min-h-[40px] md:min-h-[34px] px-4 md:px-3 rounded-lg bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold cursor-pointer whitespace-nowrap"
                          >
                            Book Now
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* =============================================================== */}
          {/* TAB 5: TRANSACTIONS & COMMISSION                                */}
          {/* =============================================================== */}
          {activeTab === 'transactions' && (
            <div className="space-y-5">
              {/* Commission Summary KPI Row (2-col on mobile, 3-col on desktop) */}
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 sm:gap-4 tabular-nums">
                <div className="bg-white border border-[#E2E8F0] rounded-2xl p-3.5 sm:p-5 min-w-0">
                  <div className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-[#64748B] truncate">
                    Total Commission
                  </div>
                  <div className="text-base sm:text-2xl font-bold text-[#0F766E] mt-1 leading-tight truncate">
                    {formatIDR(summaryStats.totalCommissionEarned)}
                  </div>
                  <div className="text-[11px] sm:text-xs text-[#64748B] mt-1 truncate">
                    <span className="sm:hidden">On-site: {formatIDR(summaryStats.onSiteCommissionIDR)}</span>
                    <span className="hidden sm:inline">
                      Booking: {formatIDR(summaryStats.bookingCommissionTotal)} · On-Site:{' '}
                      {formatIDR(summaryStats.onSiteCommissionIDR)}
                    </span>
                  </div>
                </div>
                <div className="bg-white border border-[#E2E8F0] rounded-2xl p-3.5 sm:p-5 min-w-0">
                  <div className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-[#64748B] truncate">
                    Pending Payout
                  </div>
                  <div className="text-base sm:text-2xl font-bold text-[#D97706] mt-1 leading-tight truncate">
                    {formatIDR(summaryStats.pendingPosPayoutIDR)}
                  </div>
                  <div className="text-[11px] sm:text-xs text-[#64748B] mt-1 truncate">
                    Awaiting transfer
                  </div>
                </div>
                <div className="col-span-2 sm:col-span-1 bg-white border border-[#E2E8F0] rounded-2xl p-3.5 sm:p-5 min-w-0">
                  <div className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-[#64748B] truncate">
                    Settled Commission Payouts
                  </div>
                  <div className="text-base sm:text-2xl font-bold text-[#059669] mt-1 leading-tight truncate">
                    {formatIDR(summaryStats.settledPayoutIDR)}
                  </div>
                  <div className="text-[11px] sm:text-xs text-[#64748B] mt-1 truncate">
                    Disbursed to {agentProfile?.bankName || 'your registered bank'}
                  </div>
                </div>
              </div>

              {/* Filter & CSV Export */}
              <div className="bg-white border border-[#E2E8F0] rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center gap-1 p-1 bg-[#F1F5F9] rounded-xl overflow-x-auto">
                  {(
                    [
                      { id: 'all', label: 'All Activity' },
                      { id: 'bookings', label: 'Bookings' },
                      { id: 'onsite', label: 'On-Site Add-On Comm.' },
                      { id: 'payouts', label: 'Payouts' },
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setTxFilter(f.id)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer whitespace-nowrap ${
                        txFilter === f.id
                          ? 'bg-white text-[#0F172A] shadow-xs'
                          : 'text-[#64748B]'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={() =>
                    downloadCsvFile(
                      `caspla-agent-transactions-${todayYmd()}.csv`,
                      ['Date', 'Type', 'Reference', 'Description', 'Gross (IDR)', 'Commission (IDR)', 'Net (IDR)', 'Status'],
                      transactionLedger.map((r) => [
                        r.date,
                        r.typeLabel,
                        r.reference,
                        r.description,
                        r.grossIDR,
                        r.commissionIDR,
                        r.netIDR,
                        r.statusLabel,
                      ])
                    )
                  }
                  className="min-h-[38px] px-3.5 rounded-xl border border-[#E2E8F0] bg-white hover:bg-[#F8FAFC] text-xs font-semibold text-[#0F172A] inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5 text-[#0F766E]" />
                  <span>Export CSV</span>
                </button>
              </div>

              {/* Ledger List */}
              <div className="bg-white border border-[#E2E8F0] rounded-2xl overflow-hidden">
                {transactionLedger.length === 0 ? (
                  <div className="p-10 text-center text-sm text-[#64748B]">
                    No transactions recorded for this filter yet.
                  </div>
                ) : (
                  <div className="divide-y divide-[#F1F5F9]">
                    <div className="hidden md:grid md:grid-cols-12 gap-3 px-5 py-3 bg-[#F8FAFC] text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
                      <div className="col-span-2">Date / Ref</div>
                      <div className="col-span-4">Description</div>
                      <div className="col-span-2 text-right">Gross</div>
                      <div className="col-span-2 text-right">Commission</div>
                      <div className="col-span-2 text-right">Net / Status</div>
                    </div>
                    {transactionLedger.map((row) => (
                      <div
                        key={row.id}
                        className="px-5 py-3.5 hover:bg-[#F8FAFC] grid grid-cols-1 md:grid-cols-12 gap-3 items-center transition-colors"
                      >
                        <div className="md:col-span-2 tabular-nums">
                          <div className="text-xs font-bold text-[#0F172A]">{row.reference}</div>
                          <div className="text-xs text-[#64748B]">{row.date}</div>
                        </div>
                        <div className="md:col-span-4 min-w-0">
                          <div className="text-sm font-semibold text-[#0F172A] truncate">
                            {row.description}
                          </div>
                          <div className="text-xs text-[#64748B]">{row.typeLabel}</div>
                        </div>
                        <div className="md:col-span-2 md:text-right text-xs text-[#475569] tabular-nums">
                          {row.grossIDR > 0 ? formatIDR(row.grossIDR) : '—'}
                        </div>
                        <div className="md:col-span-2 md:text-right text-xs font-semibold text-[#0F766E] tabular-nums">
                          {row.commissionIDR > 0 ? formatIDR(row.commissionIDR) : '—'}
                        </div>
                        <div className="md:col-span-2 md:text-right tabular-nums">
                          <div className="text-sm font-bold text-[#0F172A]">
                            {formatIDR(row.netIDR)}
                          </div>
                          <div
                            className={`text-[11px] font-semibold ${
                              row.statusTone === 'emerald'
                                ? 'text-emerald-700'
                                : row.statusTone === 'blue'
                                ? 'text-blue-700'
                                : 'text-amber-700'
                            }`}
                          >
                            {row.statusLabel}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* =============================================================== */}
          {/* TAB 6: INVOICES & PAYMENT HISTORY                               */}
          {/* =============================================================== */}
          {activeTab === 'invoices' && (
            <div className="space-y-4">
              {/* Pill Sub-tab Switcher */}
              <div className="bg-white border border-[#E2E8F0] rounded-2xl p-3 sm:p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <div className="inline-flex items-center gap-1 p-1 bg-[#F1F5F9] rounded-full self-start">
                  <button
                    type="button"
                    onClick={() => setInvoiceSubTab('invoices')}
                    className={`px-3.5 py-1.5 rounded-full text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors ${
                      invoiceSubTab === 'invoices'
                        ? 'bg-[#0F172A] text-white shadow-xs'
                        : 'text-[#64748B] hover:text-[#0F172A]'
                    }`}
                  >
                    Invoices ({agentBookings.filter((b) => b.status !== 'cancelled').length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setInvoiceSubTab('payment-history')}
                    className={`px-3.5 py-1.5 rounded-full text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors ${
                      invoiceSubTab === 'payment-history'
                        ? 'bg-[#0F172A] text-white shadow-xs'
                        : 'text-[#64748B] hover:text-[#0F172A]'
                    }`}
                  >
                    Payments ({confirmedReceipts.length + agentPaymentSubmissions.length})
                  </button>
                </div>

                {invoiceSubTab === 'invoices' ? (
                  <div className="inline-flex items-center gap-1 p-1 bg-[#F1F5F9] rounded-full self-start sm:self-auto">
                    {(
                      [
                        { id: 'all', label: 'All' },
                        { id: 'unpaid', label: 'Open' },
                        { id: 'paid', label: 'Paid' },
                      ] as const
                    ).map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => setInvoiceStatusFilter(f.id)}
                        className={`px-3 py-1.5 rounded-full text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors ${
                          invoiceStatusFilter === f.id
                            ? 'bg-[#0F172A] text-white shadow-xs'
                            : 'text-[#64748B] hover:text-[#0F172A]'
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => selectTab('payment-form')}
                    className="min-h-[38px] px-4 rounded-full bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold cursor-pointer whitespace-nowrap self-start sm:self-auto"
                  >
                    Submit New Payment
                  </button>
                )}
              </div>

              {invoiceSubTab === 'invoices' ? (
                <div className="bg-white border border-[#E2E8F0] rounded-2xl overflow-hidden">
                  {filteredInvoices.length === 0 ? (
                    <div className="p-8 text-center text-xs sm:text-sm text-[#64748B]">
                      No invoices match this filter.
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full border-collapse text-left">
                        <thead>
                          <tr className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[10px] font-semibold uppercase tracking-wider text-[#64748B]">
                            <th className="py-2.5 pl-4 pr-2 whitespace-nowrap">Invoice #</th>
                            <th className="py-2.5 px-2 whitespace-nowrap">Guest</th>
                            <th className="py-2.5 px-2 whitespace-nowrap text-right hidden sm:table-cell">
                              Billable
                            </th>
                            <th className="py-2.5 px-2 whitespace-nowrap text-right hidden md:table-cell">
                              Paid
                            </th>
                            <th className="py-2.5 px-2 whitespace-nowrap text-right">Balance</th>
                            <th className="py-2.5 px-2 whitespace-nowrap">Status</th>
                            <th className="py-2.5 pl-2 pr-4 whitespace-nowrap text-right">
                              Action
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#F1F5F9] text-xs tabular-nums">
                          {filteredInvoices.map(({ booking, summary }) => (
                            <tr
                              key={booking.id}
                              onClick={() => setInvoiceModalBooking(booking)}
                              className="hover:bg-[#F8FAFC] transition-colors cursor-pointer"
                            >
                              <td className="py-2.5 pl-4 pr-2 whitespace-nowrap align-middle">
                                <div className="font-semibold text-[#0F172A]">
                                  {summary.invoiceNumber}
                                </div>
                                <div className="text-[11px] text-[#64748B]">
                                  Due {summary.invoiceDueDate}
                                </div>
                              </td>
                              <td className="py-2.5 px-2 max-w-[180px] align-middle">
                                <div className="font-semibold text-[#0F172A] truncate">
                                  {booking.customerData?.fullName || 'Guest'}
                                </div>
                                <div className="text-[11px] text-[#64748B] truncate">
                                  {booking.tourTitle || booking.packageName} · {summary.totalPax}p
                                </div>
                              </td>
                              <td className="py-2.5 px-2 text-right whitespace-nowrap align-middle hidden sm:table-cell">
                                <div className="font-semibold text-[#0F172A]">
                                  {formatIDR(summary.billableTotal)}
                                </div>
                                {summary.comm > 0 && (
                                  <div className="text-[10px] text-[#0F766E]">
                                    -{formatIDR(summary.comm)}
                                  </div>
                                )}
                              </td>
                              <td className="py-2.5 px-2 text-right whitespace-nowrap align-middle hidden md:table-cell text-[#475569]">
                                {formatIDR(summary.paidAmount)}
                              </td>
                              <td className="py-2.5 px-2 text-right whitespace-nowrap align-middle">
                                <span
                                  className={`font-bold ${
                                    summary.balanceDue > 0 ? 'text-[#D97706]' : 'text-[#059669]'
                                  }`}
                                >
                                  {formatIDR(summary.balanceDue)}
                                </span>
                              </td>
                              <td className="py-2.5 px-2 whitespace-nowrap align-middle">
                                <span className={`font-semibold ${summary.statusMeta.textClass}`}>
                                  {summary.statusMeta.shortLabel}
                                </span>
                              </td>
                              <td
                                className="py-2.5 pl-2 pr-4 whitespace-nowrap align-middle text-right"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <div className="inline-flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    aria-label={`View invoice ${summary.invoiceNumber}`}
                                    title="View Invoice"
                                    onClick={() => setInvoiceModalBooking(booking)}
                                    className="min-w-[30px] min-h-[30px] px-2 rounded-lg border border-[#E2E8F0] bg-white hover:bg-slate-50 text-[#0F172A] inline-flex items-center justify-center gap-1 cursor-pointer"
                                  >
                                    <Printer className="w-3.5 h-3.5 text-[#64748B]" />
                                    <span className="hidden lg:inline font-semibold">View</span>
                                  </button>
                                  {summary.balanceDue > 0 && booking.paymentStatus !== 'paid' && (
                                    <button
                                      type="button"
                                      onClick={() => openPayFormForBooking(booking)}
                                      className="min-h-[30px] px-2.5 rounded-lg bg-[#0F766E] hover:bg-[#115E59] text-white font-semibold cursor-pointer"
                                    >
                                      Pay
                                    </button>
                                  )}
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              ) : (
                <div className="space-y-5">
                  {/* Submitted Payment Confirmations */}
                  <div className="bg-white border border-[#E2E8F0] rounded-2xl overflow-hidden">
                    <div className="px-5 py-4 border-b border-[#E2E8F0]">
                      <h3 className="text-sm font-bold text-[#0F172A]">
                        Submitted Payment Confirmations
                      </h3>
                      <p className="text-xs text-[#64748B]">
                        Bank transfers &amp; receipts submitted via your Payment Form
                      </p>
                    </div>
                    {agentPaymentSubmissions.length === 0 ? (
                      <div className="p-8 text-center text-xs text-[#64748B]">
                        No payment confirmations submitted yet.
                      </div>
                    ) : (
                      <div className="divide-y divide-[#F1F5F9]">
                        {agentPaymentSubmissions.map((sub) => (
                          <div
                            key={sub.id}
                            className="px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                          >
                            <div className="space-y-1 min-w-0">
                              <div className="flex flex-wrap items-center gap-2 text-xs">
                                <span className="font-bold text-[#0F172A] tabular-nums">
                                  {sub.referenceCode}
                                </span>
                                <span aria-hidden="true">·</span>
                                <span className="text-[#64748B] tabular-nums">{sub.transferDate}</span>
                                <span aria-hidden="true">·</span>
                                <span className="text-[#475569]">{sub.paymentMethod}</span>
                              </div>
                              <div className="text-xs text-[#64748B]">
                                Sender: {sub.senderAccountName} ({sub.senderBank}) · Ref:{' '}
                                <span className="font-mono text-[#0F172A]">
                                  {sub.transferReference}
                                </span>
                              </div>
                              {sub.invoiceNumbers?.length > 0 && (
                                <div className="text-[11px] text-[#0F766E] tabular-nums">
                                  Invoices: {sub.invoiceNumbers.join(', ')}
                                </div>
                              )}
                              {sub.notes && (
                                <div className="text-[11px] text-[#64748B]">{sub.notes}</div>
                              )}
                            </div>
                            <div className="sm:text-right shrink-0 tabular-nums space-y-1">
                              <div className="text-sm font-bold text-[#0F172A]">
                                {formatIDR(sub.amountIDR)}
                              </div>
                              <div
                                className={`text-xs font-semibold ${
                                  sub.status === 'verified'
                                    ? 'text-emerald-700'
                                    : sub.status === 'rejected'
                                    ? 'text-red-700'
                                    : 'text-amber-700'
                                }`}
                              >
                                {sub.status === 'verified'
                                  ? 'Verified & Recorded'
                                  : sub.status === 'rejected'
                                  ? `Rejected${sub.rejectionReason ? `: ${sub.rejectionReason}` : ''}`
                                  : 'Pending Accounting Verification'}
                              </div>
                              {sub.proofUrl && (
                                <a
                                  href={sub.proofUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-block text-[11px] font-semibold text-[#0F766E] hover:underline"
                                >
                                  View Receipt
                                </a>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Verified Accounting Receipts */}
                  <div className="bg-white border border-[#E2E8F0] rounded-2xl overflow-hidden">
                    <div className="px-5 py-4 border-b border-[#E2E8F0]">
                      <h3 className="text-sm font-bold text-[#0F172A]">
                        Verified Payment Receipts
                      </h3>
                      <p className="text-xs text-[#64748B]">
                        Official receipts posted by Caspla Accounting
                      </p>
                    </div>
                    {confirmedReceipts.length === 0 ? (
                      <div className="p-8 text-center text-xs text-[#64748B]">
                        Verified receipts will appear here once Accounting records payment.
                      </div>
                    ) : (
                      <div className="divide-y divide-[#F1F5F9]">
                        {confirmedReceipts.map((rc) => (
                          <div
                            key={rc.id}
                            className="px-5 py-3.5 flex items-center justify-between gap-3"
                          >
                            <div className="min-w-0">
                              <div className="text-sm font-semibold text-[#0F172A] tabular-nums">
                                {rc.docNumber} · Ref {rc.referenceDocNo || '—'}
                              </div>
                              <div className="text-xs text-[#64748B] truncate">
                                {rc.date} · {rc.itemSummary}
                              </div>
                            </div>
                            <div className="text-right shrink-0 tabular-nums">
                              <div className="text-sm font-bold text-emerald-700">
                                {formatIDR(Number(rc.totalIDR || rc.total || 0))}
                              </div>
                              <div className="text-[11px] text-[#64748B]">Posted Receipt</div>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* =============================================================== */}
          {/* TAB 7: PAYMENT CONFIRMATION FORM                                */}
          {/* =============================================================== */}
          {activeTab === 'payment-form' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              {/* Left: Official Caspla Bank Details + Select Open Invoices */}
              <div className="lg:col-span-5 space-y-5">
                <div className="bg-white border border-[#E2E8F0] rounded-2xl p-5 space-y-4">
                  <div className="flex items-center gap-2.5">
                    <Landmark className="w-5 h-5 text-[#0F766E]" />
                    <div>
                      <h2 className="text-sm font-bold text-[#0F172A]">
                        Official Bank Account Details
                      </h2>
                      <p className="text-xs text-[#64748B]">
                        Transfer invoice settlement to Caspla Bali Group
                      </p>
                    </div>
                  </div>

                  <div className="p-4 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] space-y-2 text-xs">
                    <div className="flex justify-between gap-2">
                      <span className="text-[#64748B]">Bank Name</span>
                      <span className="font-semibold text-[#0F172A]">
                        {company.bankName || 'Bank Central Asia (BCA)'}
                      </span>
                    </div>
                    <div className="flex justify-between items-center gap-2">
                      <span className="text-[#64748B]">Account Number</span>
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono font-bold text-[#0F172A] tabular-nums">
                          {company.bankAccountNumber || 'Contact Accounting'}
                        </span>
                        {company.bankAccountNumber && (
                          <button
                            type="button"
                            onClick={handleCopyCompanyBank}
                            className="p-1 rounded hover:bg-slate-200 text-[#0F766E] cursor-pointer"
                            title="Copy account number"
                          >
                            {copiedBank ? (
                              <Check className="w-3.5 h-3.5" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="flex justify-between gap-2">
                      <span className="text-[#64748B]">Account Holder</span>
                      <span className="font-semibold text-[#0F172A]">
                        {company.bankAccountHolder || company.companyLegalName}
                      </span>
                    </div>
                    {company.swiftCode && (
                      <div className="flex justify-between gap-2">
                        <span className="text-[#64748B]">SWIFT Code</span>
                        <span className="font-mono font-semibold text-[#0F172A]">
                          {company.swiftCode}
                        </span>
                      </div>
                    )}
                  </div>
                </div>

                {/* Select Invoices to Pay */}
                <div className="bg-white border border-[#E2E8F0] rounded-2xl overflow-hidden">
                  <div className="px-5 py-4 border-b border-[#E2E8F0] flex items-center justify-between">
                    <div>
                      <h3 className="text-sm font-bold text-[#0F172A]">
                        Select Open Invoices
                      </h3>
                      <p className="text-xs text-[#64748B]">
                        Check one or more invoices covered by this transfer
                      </p>
                    </div>
                    {unpaidInvoices.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          if (selectedInvoiceIds.length === unpaidInvoices.length) {
                            setSelectedInvoiceIds([]);
                          } else {
                            setSelectedInvoiceIds(unpaidInvoices.map((x) => x.booking.id));
                          }
                        }}
                        className="text-xs font-semibold text-[#0F766E] hover:underline cursor-pointer"
                      >
                        {selectedInvoiceIds.length === unpaidInvoices.length
                          ? 'Clear'
                          : 'Select all'}
                      </button>
                    )}
                  </div>

                  {unpaidInvoices.length === 0 ? (
                    <div className="p-6 text-center text-xs text-[#64748B]">
                      No open invoices right now. You can still submit an advance deposit payment using the form.
                    </div>
                  ) : (
                    <div className="divide-y divide-[#F1F5F9] max-h-[340px] overflow-y-auto">
                      {unpaidInvoices.map(({ booking, summary }) => {
                        const checked = selectedInvoiceIds.includes(booking.id);
                        return (
                          <label
                            key={booking.id}
                            className={`px-5 py-3 flex items-center justify-between gap-3 cursor-pointer transition-colors ${
                              checked ? 'bg-[#F0FDFA]' : 'hover:bg-[#F8FAFC]'
                            }`}
                          >
                            <div className="flex items-center gap-3 min-w-0">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={(e) => {
                                  if (e.target.checked) {
                                    setSelectedInvoiceIds((prev) => [...prev, booking.id]);
                                  } else {
                                    setSelectedInvoiceIds((prev) =>
                                      prev.filter((id) => id !== booking.id)
                                    );
                                  }
                                }}
                                className="w-4 h-4 accent-[#0F766E] rounded cursor-pointer"
                              />
                              <div className="min-w-0">
                                <div className="text-xs font-bold text-[#0F172A] tabular-nums">
                                  {summary.invoiceNumber}
                                </div>
                                <div className="text-[11px] text-[#64748B] truncate">
                                  {booking.customerData?.fullName || 'Guest'} · {booking.date}
                                </div>
                              </div>
                            </div>
                            <span className="text-xs font-bold text-[#0F172A] tabular-nums shrink-0">
                              {formatIDR(summary.balanceDue)}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              {/* Right: Payment Submission Form */}
              <form
                onSubmit={handleSubmitPaymentForm}
                className="lg:col-span-7 bg-white border border-[#E2E8F0] rounded-2xl p-5 sm:p-6 space-y-4"
              >
                <div className="pb-3 border-b border-[#F1F5F9]">
                  <h2 className="text-base font-bold text-[#0F172A]">
                    Submit Payment Confirmation
                  </h2>
                  <p className="text-xs text-[#64748B] mt-0.5">
                    Notify Caspla Accounting immediately after completing your transfer so invoices are marked Paid.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <label className="text-xs font-semibold text-[#475569]">
                      Amount Transferred (IDR) *
                    </label>
                    <input
                      type="text"
                      required
                      inputMode="numeric"
                      value={payAmountInput}
                      onChange={(e) => setPayAmountInput(e.target.value.replace(/[^0-9]/g, ''))}
                      placeholder="e.g. 1500000"
                      className="w-full min-h-[42px] px-3 text-sm font-bold bg-[#F8FAFC] border border-[#E2E8F0] rounded-xl focus:bg-white focus:border-[#0F766E] outline-none tabular-nums"
                    />
                    {Number(payAmountInput) > 0 && (
                      <div className="text-[11px] text-[#0F766E] font-semibold tabular-nums">
                        {formatIDR(Number(payAmountInput))}
                      </div>
                    )}
                  </div>

                  <div className="space-y-1">
                    <label className="text-xs font-semibold text-[#475569]">Transfer Date *</label>
                    <input
                      type="date"
                      required
                      value={payDate}
                      onChange={(e) => setPayDate(e.target.value)}
                      className="w-full min-h-[42px] px-3 text-xs bg-[#F8FAFC] border border-[#E2E8F0] rounded-xl focus:bg-white focus:border-[#0F766E] outline-none tabular-nums"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <label className="text-xs font-semibold text-[#475569]">Payment Method</label>
                    <select
                      value={payMethod}
                      onChange={(e) => setPayMethod(e.target.value)}
                      className="w-full min-h-[42px] px-3 text-xs bg-[#F8FAFC] border border-[#E2E8F0] rounded-xl focus:bg-white focus:border-[#0F766E] outline-none"
                    >
                      {PAYMENT_METHODS.map((pm) => (
                        <option key={pm} value={pm}>
                          {pm}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label className="text-xs font-semibold text-[#475569]">
                      Bank Reference / UTR # *
                    </label>
                    <input
                      type="text"
                      value={transferRef}
                      onChange={(e) => setTransferRef(e.target.value)}
                      placeholder="e.g. TRF-8829104"
                      className="w-full min-h-[42px] px-3 text-xs font-mono bg-[#F8FAFC] border border-[#E2E8F0] rounded-xl focus:bg-white focus:border-[#0F766E] outline-none"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <label className="text-xs font-semibold text-[#475569]">Sender Bank</label>
                    <input
                      type="text"
                      value={senderBank}
                      onChange={(e) => setSenderBank(e.target.value)}
                      placeholder="e.g. BCA / Mandiri / Wise"
                      className="w-full min-h-[42px] px-3 text-xs bg-[#F8FAFC] border border-[#E2E8F0] rounded-xl focus:bg-white focus:border-[#0F766E] outline-none"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-xs font-semibold text-[#475569]">
                      Sender Account Name
                    </label>
                    <input
                      type="text"
                      value={senderAccountName}
                      onChange={(e) => setSenderAccountName(e.target.value)}
                      placeholder="PT Agency Name"
                      className="w-full min-h-[42px] px-3 text-xs bg-[#F8FAFC] border border-[#E2E8F0] rounded-xl focus:bg-white focus:border-[#0F766E] outline-none"
                    />
                  </div>
                </div>

                {/* Upload Transfer Receipt */}
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-[#475569]">
                    Transfer Receipt Proof (Image or PDF, max 3 MB)
                  </label>
                  <div className="flex flex-col sm:flex-row gap-2.5">
                    <label className="min-h-[42px] px-4 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] hover:bg-slate-100 text-xs font-semibold text-[#0F172A] inline-flex items-center justify-center gap-2 cursor-pointer shrink-0">
                      <Upload className="w-4 h-4 text-[#0F766E]" />
                      <span>{proofFileName ? 'Change File' : 'Upload Receipt'}</span>
                      <input
                        type="file"
                        accept="image/*,.pdf"
                        onChange={handleProofFileChange}
                        className="hidden"
                      />
                    </label>
                    <input
                      type="url"
                      value={proofUrl.startsWith('data:') ? '' : proofUrl}
                      onChange={(e) => {
                        setProofFileName('');
                        setProofUrl(e.target.value);
                      }}
                      placeholder="Or paste receipt link (Google Drive, etc.)"
                      className="flex-1 min-h-[42px] px-3 text-xs bg-[#F8FAFC] border border-[#E2E8F0] rounded-xl focus:bg-white focus:border-[#0F766E] outline-none"
                    />
                  </div>
                  {proofFileName && (
                    <div className="text-xs text-[#0F766E] font-semibold">
                      Attached: {proofFileName}
                    </div>
                  )}
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-semibold text-[#475569]">Notes for Accounting</label>
                  <textarea
                    rows={2}
                    value={payNotes}
                    onChange={(e) => setPayNotes(e.target.value)}
                    placeholder="Optional payment breakdown or remark..."
                    className="w-full p-3 text-xs bg-[#F8FAFC] border border-[#E2E8F0] rounded-xl focus:bg-white focus:border-[#0F766E] outline-none resize-none"
                  />
                </div>

                <button
                  type="submit"
                  disabled={submittingPayment}
                  className="w-full min-h-[46px] rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-sm font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
                >
                  {submittingPayment ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <>
                      <Send className="w-4 h-4" />
                      <span>Submit Payment Confirmation</span>
                    </>
                  )}
                </button>
              </form>
            </div>
          )}

          {/* =============================================================== */}
          {/* TAB 8: PAYOUT BANK & PARTNER PROFILE                            */}
          {/* =============================================================== */}
          {activeTab === 'bank-profile' && agentProfile && (
            <form
              onSubmit={handleSaveBankProfile}
              className="max-w-2xl bg-white border border-[#E2E8F0] rounded-2xl p-6 space-y-5"
            >
              <div className="pb-4 border-b border-[#F1F5F9]">
                <h2 className="text-base font-bold text-[#0F172A]">
                  Commission Payout Bank &amp; Contact Details
                </h2>
                <p className="text-xs text-[#64748B] mt-0.5">
                  Contract terms ({agentProfile.contractMode === 'net_rate' ? 'Net Rate' : `${agentProfile.commissionRatePct}% Commission`}, Credit Limit) are managed by Caspla Admin. Update your bank account below for commission payouts.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="text-xs font-semibold text-[#475569]">Agency / Company</label>
                  <input
                    type="text"
                    disabled
                    value={agentProfile.companyName}
                    className="w-full min-h-[42px] px-3 text-xs bg-slate-100 border border-[#E2E8F0] rounded-xl text-slate-600"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-semibold text-[#475569]">Partner Email</label>
                  <input
                    type="text"
                    disabled
                    value={agentProfile.email}
                    className="w-full min-h-[42px] px-3 text-xs bg-slate-100 border border-[#E2E8F0] rounded-xl text-slate-600"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-semibold text-[#475569]">Contact Person</label>
                  <input
                    type="text"
                    value={profileContactPerson}
                    onChange={(e) => setProfileContactPerson(e.target.value)}
                    className="w-full min-h-[42px] px-3 text-xs bg-[#F8FAFC] border border-[#E2E8F0] rounded-xl focus:bg-white focus:border-[#0F766E] outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-semibold text-[#475569]">WhatsApp / Phone</label>
                  <input
                    type="tel"
                    value={profilePhone}
                    onChange={(e) => setProfilePhone(e.target.value)}
                    className="w-full min-h-[42px] px-3 text-xs bg-[#F8FAFC] border border-[#E2E8F0] rounded-xl focus:bg-white focus:border-[#0F766E] outline-none"
                  />
                </div>
              </div>

              <div className="pt-3 border-t border-[#F1F5F9] space-y-4">
                <div className="text-xs font-bold text-[#0F172A]">Commission Payout Bank Account</div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div className="space-y-1">
                    <label className="text-xs font-semibold text-[#475569]">Bank Name</label>
                    <input
                      type="text"
                      value={profileBankName}
                      onChange={(e) => setProfileBankName(e.target.value)}
                      placeholder="BCA / Mandiri"
                      className="w-full min-h-[42px] px-3 text-xs bg-[#F8FAFC] border border-[#E2E8F0] rounded-xl focus:bg-white focus:border-[#0F766E] outline-none"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-semibold text-[#475569]">Account Number</label>
                    <input
                      type="text"
                      value={profileBankAccount}
                      onChange={(e) => setProfileBankAccount(e.target.value)}
                      placeholder="1234567890"
                      className="w-full min-h-[42px] px-3 text-xs font-mono bg-[#F8FAFC] border border-[#E2E8F0] rounded-xl focus:bg-white focus:border-[#0F766E] outline-none tabular-nums"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-semibold text-[#475569]">Account Holder</label>
                    <input
                      type="text"
                      value={profileBankHolder}
                      onChange={(e) => setProfileBankHolder(e.target.value)}
                      placeholder="PT Agency Travel"
                      className="w-full min-h-[42px] px-3 text-xs bg-[#F8FAFC] border border-[#E2E8F0] rounded-xl focus:bg-white focus:border-[#0F766E] outline-none"
                    />
                  </div>
                </div>
              </div>

              <button
                type="submit"
                disabled={savingProfile}
                className="min-h-[44px] px-6 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold inline-flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
              >
                {savingProfile ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Check className="w-4 h-4" />
                )}
                <span>Save Bank &amp; Contact Details</span>
              </button>
            </form>
          )}
        </main>
      </div>

      {/* ================================================================= */}
      {/* SLIDE-OVER BOOKING DETAILS DRAWER (PROGRESSIVE DISCLOSURE)        */}
      {/* ================================================================= */}
      {detailBooking && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/50 flex justify-end"
          onClick={() => setDetailBooking(null)}
        >
          <div
            className="w-full max-w-lg bg-white h-full overflow-y-auto p-6 space-y-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            {(() => {
              const sum = buildBookingInvoiceSummary(detailBooking);
              const linkedBands = bandsByBookingId[detailBooking.id] || [];
              return (
                <>
                  <div className="flex items-start justify-between gap-3 pb-4 border-b border-[#E2E8F0]">
                    <div>
                      <div className="text-xs font-semibold text-[#0F766E] tabular-nums">
                        Booking #{detailBooking.id.slice(-6).toUpperCase()} · {sum.invoiceNumber}
                      </div>
                      <h3 className="text-lg font-bold text-[#0F172A] mt-0.5">
                        {detailBooking.customerData?.fullName || 'Guest'}
                      </h3>
                      <div className="text-xs text-[#64748B]">
                        {detailBooking.tourTitle || detailBooking.packageName}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setDetailBooking(null)}
                      className="p-2 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  {/* Guest & Schedule */}
                  <div className="grid grid-cols-2 gap-3 text-xs tabular-nums">
                    <div className="p-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0]">
                      <div className="text-[#64748B]">Travel Date</div>
                      <div className="font-bold text-[#0F172A] mt-0.5">
                        {detailBooking.date} {detailBooking.timeSlot ? `· ${detailBooking.timeSlot}` : ''}
                      </div>
                    </div>
                    <div className="p-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0]">
                      <div className="text-[#64748B]">Participants</div>
                      <div className="font-bold text-[#0F172A] mt-0.5">
                        {detailBooking.participants?.adults || 0} Adult,{' '}
                        {detailBooking.participants?.children || 0} Child
                      </div>
                    </div>
                    <div className="p-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0]">
                      <div className="text-[#64748B]">Guest Phone</div>
                      <div className="font-semibold text-[#0F172A] mt-0.5">
                        {detailBooking.customerData?.phone || '—'}
                      </div>
                    </div>
                    <div className="p-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0]">
                      <div className="text-[#64748B]">Voucher / Ref</div>
                      <div className="font-semibold text-[#0F172A] mt-0.5">
                        {detailBooking.agentBookingId || '—'}
                      </div>
                    </div>
                  </div>

                  {/* Itemized Products Breakdown */}
                  {Array.isArray(detailBooking.bookedItems) && detailBooking.bookedItems.length > 0 && (
                    <div className="rounded-xl border border-[#E2E8F0] divide-y divide-[#F1F5F9] overflow-hidden text-xs tabular-nums">
                      <div className="px-3.5 py-2 bg-[#F8FAFC] text-[10px] font-semibold uppercase tracking-wider text-[#64748B]">
                        Booked Products ({detailBooking.bookedItems.length})
                      </div>
                      {detailBooking.bookedItems.map((line, i) => (
                        <div
                          key={line.id || `${line.itemId}-${i}`}
                          className="px-3.5 py-2.5 flex items-center justify-between gap-2 bg-white"
                        >
                          <div className="min-w-0">
                            <div className="font-semibold text-[#0F172A] truncate">
                              {line.title || line.packageName}
                            </div>
                            <div className="text-[11px] text-[#64748B]">
                              {line.adultQty || 0} adult
                              {line.childQty ? `, ${line.childQty} child` : ''}
                            </div>
                          </div>
                          <div className="font-bold text-[#0F172A] shrink-0">
                            {formatIDR(line.subtotal || 0)}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Contract Pricing & Payment Summary */}
                  <div className="p-4 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] space-y-2 text-xs tabular-nums">
                    <div className="flex justify-between">
                      <span className="text-[#64748B]">Contract Basis</span>
                      <span className="font-semibold text-[#0F172A]">
                        {detailBooking.agentContractMode === 'net_rate'
                          ? 'Net Rate Contract'
                          : `Commission (${detailBooking.agentCommissionPercent || 0}%)`}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[#64748B]">Gross Amount</span>
                      <span className="font-semibold text-[#0F172A]">{formatIDR(sum.gross)}</span>
                    </div>
                    {sum.comm > 0 && (
                      <div className="flex justify-between text-[#0F766E]">
                        <span>Agent Commission</span>
                        <span className="font-semibold">- {formatIDR(sum.comm)}</span>
                      </div>
                    )}
                    <div className="flex justify-between pt-2 border-t border-[#E2E8F0]">
                      <span className="font-bold text-[#0F172A]">Net Billable</span>
                      <span className="font-bold text-[#0F172A]">{formatIDR(sum.billableTotal)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[#64748B]">Paid</span>
                      <span className="font-semibold text-emerald-700">{formatIDR(sum.paidAmount)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[#64748B]">Balance Due</span>
                      <span className="font-bold text-[#D97706]">{formatIDR(sum.balanceDue)}</span>
                    </div>
                  </div>

                  {/* Live Guest Wristband Tracking */}
                  <div className="space-y-2">
                    <div className="text-xs font-bold text-[#0F172A] flex items-center gap-1.5">
                      <Radio className="w-3.5 h-3.5 text-[#0F766E]" />
                      <span>Guest Wristband &amp; Redemption Tracking ({linkedBands.length})</span>
                    </div>
                    {linkedBands.length === 0 ? (
                      <div className="p-3 rounded-xl border border-[#E2E8F0] text-xs text-[#64748B]">
                        Wristbands will appear here once issued at Sanur Ticketing on the day of travel.
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {linkedBands.map((w) => {
                          const ents = Array.isArray((w as any).entitlements)
                            ? (w as any).entitlements
                            : [];
                          const done = ents.filter((e: any) => e.redeemed).length;
                          return (
                            <div
                              key={w.id}
                              className="p-3 rounded-xl border border-[#E2E8F0] flex items-center justify-between text-xs tabular-nums"
                            >
                              <div>
                                <div className="font-bold text-[#0F172A]">
                                  {w.bandCode || w.id} · {w.guestName || 'Guest'}
                                </div>
                                <div className="text-[#64748B]">
                                  Status: {w.status} · Redeemed {done}/{ents.length} items
                                </div>
                              </div>
                              <div className="font-semibold text-[#0F766E]">
                                {Number(w.pointsBalance || 0).toLocaleString()} Pts
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Drawer Actions */}
                  <div className="flex flex-wrap gap-2.5 pt-3 border-t border-[#E2E8F0]">
                    <button
                      type="button"
                      onClick={() => {
                        const target = detailBooking;
                        setDetailBooking(null);
                        setInvoiceModalBooking(target);
                      }}
                      className="flex-1 min-h-[42px] px-4 rounded-xl border border-[#E2E8F0] bg-white hover:bg-slate-50 text-xs font-semibold text-[#0F172A] inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Printer className="w-4 h-4 text-[#64748B]" />
                      <span>View / Print Invoice</span>
                    </button>
                    {sum.balanceDue > 0 && detailBooking.paymentStatus !== 'paid' && (
                      <button
                        type="button"
                        onClick={() => openPayFormForBooking(detailBooking)}
                        className="flex-1 min-h-[42px] px-4 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                      >
                        <CreditCard className="w-4 h-4" />
                        <span>Submit Payment</span>
                      </button>
                    )}
                  </div>
                </>
              );
            })()}
          </div>
        </div>
      )}

      {/* Printable Official Invoice Modal (Read-only for Agent) */}
      <BookingInvoiceModal
        booking={invoiceModalBooking}
        onClose={() => setInvoiceModalBooking(null)}
        canManage={false}
        onToast={showToast}
      />

      {/* Floating Pill Dock Mobile Navigation */}
      <div className="fixed bottom-[max(0.75rem,env(safe-area-inset-bottom))] inset-x-4 z-40 lg:hidden flex justify-center pointer-events-none">
        <nav
          aria-label="Mobile quick navigation"
          className="pointer-events-auto w-full max-w-[390px] bg-white/95 backdrop-blur-md border border-[#E2E8F0] rounded-full shadow-[0_8px_28px_rgba(15,23,42,0.10)] p-1.5"
        >
          <div className="grid grid-cols-5 items-center gap-1">
            {(
              [
                {
                  id: 'bookings',
                  label: 'Booking',
                  icon: Calendar,
                  active: !mobileMenuOpen && activeTab === 'bookings',
                  badge: summaryStats.activeBookings,
                  onClick: () => selectTab('bookings'),
                },
                {
                  id: 'invoices',
                  label: 'Invoice',
                  icon: Receipt,
                  active: !mobileMenuOpen && activeTab === 'invoices',
                  badge: summaryStats.unpaidInvoiceCount,
                  onClick: () => selectTab('invoices'),
                },
                {
                  id: 'payment-form',
                  label: 'Payment',
                  icon: CreditCard,
                  active: !mobileMenuOpen && activeTab === 'payment-form',
                  badge: 0,
                  onClick: () => selectTab('payment-form'),
                },
                {
                  id: 'contract-rates',
                  label: 'Contract Rate',
                  icon: BadgePercent,
                  active: !mobileMenuOpen && activeTab === 'contract-rates',
                  badge: 0,
                  onClick: () => selectTab('contract-rates'),
                },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={item.onClick}
                  aria-label={item.label}
                  title={item.label}
                  aria-current={item.active ? 'page' : undefined}
                  className={`relative h-11 min-h-[44px] rounded-full flex items-center justify-center transition-all cursor-pointer active:scale-95 ${
                    item.active
                      ? 'bg-[#0F172A] text-white shadow-xs'
                      : 'text-[#475569] hover:text-[#0F172A] hover:bg-[#F8FAFC]'
                  }`}
                >
                  <Icon
                    className={`w-[20px] h-[20px] ${
                      item.active ? 'stroke-[2.25]' : 'stroke-[1.75]'
                    }`}
                  />
                  {item.badge > 0 && (
                    <span
                      className={`absolute top-1.5 right-2.5 min-w-[16px] h-4 px-1 rounded-full text-[9px] font-bold leading-4 text-center tabular-nums ${
                        item.active
                          ? 'bg-[#0F766E] text-white ring-2 ring-[#0F172A]'
                          : 'bg-[#0F766E] text-white'
                      }`}
                    >
                      {item.badge > 99 ? '99+' : item.badge}
                    </span>
                  )}
                </button>
              );
            })}

            {/* Far-right initials circle button for All Menus */}
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="All Menus"
              title="All Menus"
              aria-expanded={mobileMenuOpen}
              className="h-11 min-h-[44px] rounded-full flex items-center justify-center cursor-pointer active:scale-95 transition-transform"
            >
              <span
                className={`w-9 h-9 rounded-full text-white text-xs font-bold flex items-center justify-center tracking-tight transition-all ${
                  mobileMenuOpen
                    ? 'bg-[#0F172A] ring-2 ring-[#0F766E] ring-offset-2'
                    : 'bg-[#0F766E] hover:bg-[#115E59]'
                }`}
              >
                {(() => {
                  const src = String(
                    agentProfile?.companyName || agentProfile?.name || user?.email || 'MN'
                  ).trim();
                  const parts = src.split(/\s+/).filter(Boolean);
                  return parts.length >= 2
                    ? `${parts[0][0]}${parts[1][0]}`.toUpperCase()
                    : src.slice(0, 2).toUpperCase();
                })()}
              </span>
            </button>
          </div>
        </nav>
      </div>
    </div>
  );
}
