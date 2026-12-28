import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  addDoc,
  collection,
  doc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { signOut } from 'firebase/auth';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  BadgePercent,
  Banknote,
  Briefcase,
  Building2,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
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
  excludedCategories?: CategoryModuleKey[];
  excludedProductIds?: string[];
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
  status: 'pending_verification' | 'verifying' | 'verified' | 'rejected';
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

type DatePreset = 'all' | 'today' | 'tomorrow' | '7d' | 'month' | 'custom';

function normalizeToYmd(raw: any): string {
  if (!raw) return '';
  if (typeof raw === 'string') {
    const match = raw.match(/^\d{4}-\d{2}-\d{2}/);
    if (match) return match[0];
    const d = new Date(raw);
    if (!Number.isNaN(d.getTime())) {
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
        d.getDate()
      ).padStart(2, '0')}`;
    }
    return '';
  }
  const d =
    typeof raw?.toDate === 'function'
      ? raw.toDate()
      : raw instanceof Date
      ? raw
      : null;
  if (!d || Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}`;
}

function matchesDatePreset(rawDate: any, preset: DatePreset, customDate: string): boolean {
  if (preset === 'all') return true;
  const ymd = normalizeToYmd(rawDate);
  if (!ymd) return false;
  const today = todayYmd();
  if (preset === 'today') return ymd === today;
  if (preset === 'tomorrow') return ymd === tomorrowYmd();
  if (preset === 'custom') return !customDate || ymd === customDate;
  if (preset === 'month') return ymd.slice(0, 7) === today.slice(0, 7);
  if (preset === '7d') {
    const now = new Date(`${today}T00:00:00`);
    const target = new Date(`${ymd}T00:00:00`);
    if (Number.isNaN(target.getTime())) return false;
    const diffDays = Math.round((target.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
    return Math.abs(diffDays) <= 7;
  }
  return true;
}

const DATE_PRESET_OPTIONS: Array<{ value: DatePreset; label: string }> = [
  { value: 'all', label: 'All dates' },
  { value: 'today', label: 'Today' },
  { value: 'tomorrow', label: 'Tomorrow' },
  { value: '7d', label: '±7 days' },
  { value: 'month', label: 'This month' },
  { value: 'custom', label: 'Pick date' },
];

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
  const [bookingPaymentFilter, setBookingPaymentFilter] = useState<'all' | 'unpaid' | 'paid'>('all');
  const [bookingDatePreset, setBookingDatePreset] = useState<DatePreset>('all');
  const [bookingCustomDate, setBookingCustomDate] = useState<string>(todayYmd());

  const [rateSearch, setRateSearch] = useState('');
  const [rateCategoryFilter, setRateCategoryFilter] = useState<'all' | CategoryModuleKey>('all');

  const [txSearch, setTxSearch] = useState('');
  const [txFilter, setTxFilter] = useState<'all' | 'bookings' | 'onsite' | 'payouts'>('all');
  const [txDatePreset, setTxDatePreset] = useState<DatePreset>('all');
  const [txCustomDate, setTxCustomDate] = useState<string>(todayYmd());

  const [invoiceSubTab, setInvoiceSubTab] = useState<'invoices' | 'payment-history'>('invoices');
  const [invoiceSearch, setInvoiceSearch] = useState('');
  const [invoiceStatusFilter, setInvoiceStatusFilter] = useState<'all' | 'unpaid' | 'paid'>('all');
  const [invoiceDatePreset, setInvoiceDatePreset] = useState<DatePreset>('all');
  const [invoiceCustomDate, setInvoiceCustomDate] = useState<string>(todayYmd());

  const [paymentSearch, setPaymentSearch] = useState('');
  const [paymentStatusFilter, setPaymentStatusFilter] = useState<'all' | 'pending' | 'verified' | 'rejected'>('all');
  const [paymentDatePreset, setPaymentDatePreset] = useState<DatePreset>('all');
  const [paymentCustomDate, setPaymentCustomDate] = useState<string>(todayYmd());

  const [overviewFeedTab, setOverviewFeedTab] = useState<'active' | 'invoices' | 'all'>('active');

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
  const [bookingStep, setBookingStep] = useState<'details' | 'payment'>('details');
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
  const submittingPaymentRef = useRef(false);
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
    if (tab !== 'new-booking') {
      setBookingStep('details');
    }
    const next = new URLSearchParams(searchParams);
    next.set('tab', tab);
    setSearchParams(next, { replace: true });
  };

  // Redirect unauthenticated users back to the front-page login
  useEffect(() => {
    if (!authLoading && !user) {
      navigate('/agent/login', { replace: true, state: { from: '/agent' } });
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
        excludedCategories: Array.isArray(matchedDoc.excludedCategories)
          ? matchedDoc.excludedCategories
          : [],
        excludedProductIds: Array.isArray(matchedDoc.excludedProductIds)
          ? matchedDoc.excludedProductIds
          : [],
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
      excludedCategories: [],
      excludedProductIds: [],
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

    const excludedCats = new Set(agentProfile.excludedCategories || []);
    const excludedIds = new Set(agentProfile.excludedProductIds || []);
    return items
      .filter((item) => !excludedCats.has(item.categoryKey) && !excludedIds.has(item.id))
      .sort((a, b) => a.name.localeCompare(b.name));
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

  // Map every invoice/booking that already has a non-rejected payment submission (pending/verifying/verified)
  const activeSubmissionForBooking = useMemo(() => {
    const byBookingId = new Map<string, AgentPaymentSubmission>();
    const byInvoiceNo = new Map<string, AgentPaymentSubmission>();
    for (const sub of agentPaymentSubmissions) {
      if (sub.status === 'rejected') continue;
      (Array.isArray(sub.bookingIds) ? sub.bookingIds : []).forEach((bId) => {
        if (bId && !byBookingId.has(bId)) byBookingId.set(bId, sub);
      });
      (Array.isArray(sub.invoiceNumbers) ? sub.invoiceNumbers : []).forEach((inv) => {
        const key = String(inv || '').toUpperCase();
        if (key && !byInvoiceNo.has(key)) byInvoiceNo.set(key, sub);
      });
    }
    return (booking: Booking): AgentPaymentSubmission | null => {
      const direct = byBookingId.get(booking.id);
      if (direct) return direct;
      const invKey = buildDeterministicInvoiceNumber(booking).toUpperCase();
      return byInvoiceNo.get(invKey) || null;
    };
  }, [agentPaymentSubmissions]);

  // Open / unpaid invoices list for Payment Form
  const unpaidInvoices = useMemo(() => {
    return agentBookings
      .filter((b) => b.status !== 'cancelled')
      .map((b) => ({
        booking: b,
        summary: buildBookingInvoiceSummary(b),
        existingSubmission: activeSubmissionForBooking(b),
      }))
      .filter((x) => x.booking.paymentStatus !== 'paid' && x.summary.balanceDue > 0);
  }, [agentBookings, activeSubmissionForBooking]);

  const selectableUnpaidInvoices = useMemo(
    () => unpaidInvoices.filter((x) => !x.existingSubmission),
    [unpaidInvoices]
  );

  // Automatically drop any invoice from selection if it becomes locked by a live submission or paid status
  useEffect(() => {
    setSelectedInvoiceIds((prev) => {
      const allowed = new Set(selectableUnpaidInvoices.map((x) => x.booking.id));
      const next = prev.filter((id) => allowed.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [selectableUnpaidInvoices]);

  // Sync Payment Form amount when selected invoices change
  useEffect(() => {
    if (selectedInvoiceIds.length === 0) return;
    const sum = selectableUnpaidInvoices
      .filter((x) => selectedInvoiceIds.includes(x.booking.id))
      .reduce((acc, x) => acc + x.summary.balanceDue, 0);
    if (sum > 0) {
      setPayAmountInput(String(Math.round(sum)));
    }
  }, [selectedInvoiceIds, selectableUnpaidInvoices]);

  // Helper: Jump directly to Payment Form pre-selecting a specific invoice (blocked if already submitted/paid)
  const openPayFormForBooking = (booking: Booking) => {
    const sum = buildBookingInvoiceSummary(booking);
    if (booking.paymentStatus === 'paid' || sum.balanceDue <= 0) {
      showToast('error', `Invoice ${sum.invoiceNumber} is already fully paid.`);
      return;
    }
    const existing = activeSubmissionForBooking(booking);
    if (existing) {
      showToast(
        'error',
        `Payment for ${sum.invoiceNumber} was already submitted (${existing.referenceCode}) and is ${
          existing.status === 'verified' ? 'already verified' : 'awaiting Accounting verification'
        }.`
      );
      setDetailBooking(null);
      setInvoiceSubTab('payment-history');
      selectTab('invoices');
      return;
    }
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
  const goToPaymentStep = () => {
    if (bookingCalc.lines.length === 0) {
      showToast('error', 'Please select at least one product.');
      return;
    }
    if (!guestName.trim()) {
      const input = document.getElementById(
        'agent-guest-name-input'
      ) as HTMLInputElement | null;
      input?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      window.setTimeout(() => input?.focus(), 300);
      showToast('error', 'Please enter guest name to continue.');
      return;
    }
    if (!bookingDate) {
      const btn = document.getElementById('agent-travel-date-btn');
      btn?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      showToast('error', 'Please select a travel date.');
      return;
    }
    setBookingStep('payment');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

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
      setBookingStep('details');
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
      setBookingStep('details');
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
    if (submittingPaymentRef.current || submittingPayment) return;

    const amount = Math.round(Number(payAmountInput.replace(/[^0-9]/g, '')) || 0);
    if (amount <= 0) {
      showToast('error', 'Please enter a valid payment amount.');
      return;
    }
    if (!transferRef.trim() && !proofUrl.trim()) {
      showToast('error', 'Please enter a bank transfer reference number or attach a receipt.');
      return;
    }

    const matchedBookings = agentBookings.filter((b) => selectedInvoiceIds.includes(b.id));
    const invoiceNumbers = matchedBookings.map((b) => buildDeterministicInvoiceNumber(b));

    // Block already-paid or already-submitted invoices from live state
    for (const b of matchedBookings) {
      const sum = buildBookingInvoiceSummary(b);
      if (b.paymentStatus === 'paid' || sum.balanceDue <= 0) {
        showToast('error', `Invoice ${sum.invoiceNumber} is already paid and cannot be submitted again.`);
        return;
      }
      const existing = activeSubmissionForBooking(b);
      if (existing) {
        showToast(
          'error',
          `Duplicate blocked: ${sum.invoiceNumber} already has payment confirmation ${existing.referenceCode} (${
            existing.status === 'verified' ? 'Verified' : 'Pending Verification'
          }).`
        );
        return;
      }
    }

    // Prevent overpaying selected invoice balances
    if (matchedBookings.length > 0) {
      const selectedDueTotal = matchedBookings.reduce(
        (acc, b) => acc + buildBookingInvoiceSummary(b).balanceDue,
        0
      );
      if (selectedDueTotal > 0 && amount > selectedDueTotal) {
        showToast(
          'error',
          `Amount exceeds remaining balance (${formatIDR(selectedDueTotal)}) for selected invoice${
            matchedBookings.length > 1 ? 's' : ''
          }.`
        );
        return;
      }
    }

    submittingPaymentRef.current = true;
    setSubmittingPayment(true);
    const refCode = `PAY-${Date.now().toString(36).toUpperCase().slice(-6)}`;
    const nowIso = new Date().toISOString();

    try {
      // Fresh server-side check against agent's submitted payments to block race/cross-tab duplicates
      if (matchedBookings.length > 0) {
        const selectedIdSet = new Set(selectedInvoiceIds);
        const selectedInvSet = new Set(invoiceNumbers.map((x) => x.toUpperCase()));
        const existingSnap = await getDocs(
          query(
            collection(db, 'agent_payment_submissions'),
            where('submittedByUid', '==', user.uid),
            limit(100)
          )
        );
        for (const docSnap of existingSnap.docs) {
          const data = docSnap.data() as any;
          const st = String(data?.status || '').toLowerCase();
          if (st === 'rejected') continue;
          const bIds: string[] = Array.isArray(data?.bookingIds) ? data.bookingIds : [];
          const invs: string[] = Array.isArray(data?.invoiceNumbers) ? data.invoiceNumbers : [];
          const matchedId = bIds.find((id) => selectedIdSet.has(id));
          const matchedInv = invs.find((inv) => selectedInvSet.has(String(inv || '').toUpperCase()));
          if (matchedId || matchedInv) {
            showToast(
              'error',
              `Duplicate blocked: ${matchedInv || 'This invoice'} already has submission ${
                data?.referenceCode || docSnap.id.slice(-6).toUpperCase()
              } awaiting or completed verification.`
            );
            return;
          }
        }
      }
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
      submittingPaymentRef.current = false;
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
    navigate('/agent/login', { replace: true });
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
      if (bookingPaymentFilter === 'paid' && b.paymentStatus !== 'paid') return false;
      if (bookingPaymentFilter === 'unpaid' && b.paymentStatus === 'paid') return false;
      if (!matchesDatePreset(b.date || (b as any).createdAt, bookingDatePreset, bookingCustomDate)) {
        return false;
      }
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
  }, [
    agentBookings,
    bookingSearch,
    bookingStatusFilter,
    bookingPaymentFilter,
    bookingDatePreset,
    bookingCustomDate,
  ]);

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
    const q = invoiceSearch.trim().toLowerCase();
    return agentBookings
      .filter((b) => b.status !== 'cancelled')
      .map((b) => ({ booking: b, summary: buildBookingInvoiceSummary(b) }))
      .filter((x) => {
        if (invoiceStatusFilter === 'unpaid' && x.booking.paymentStatus === 'paid') return false;
        if (invoiceStatusFilter === 'paid' && x.booking.paymentStatus !== 'paid') return false;
        if (invoiceDatePreset !== 'all') {
          const matchesTravel = matchesDatePreset(
            x.booking.date || (x.booking as any).createdAt,
            invoiceDatePreset,
            invoiceCustomDate
          );
          const matchesDue = matchesDatePreset(
            x.summary.invoiceDueDate,
            invoiceDatePreset,
            invoiceCustomDate
          );
          if (!matchesTravel && !matchesDue) return false;
        }
        if (!q) return true;
        return (
          x.summary.invoiceNumber.toLowerCase().includes(q) ||
          x.booking.id.toLowerCase().includes(q) ||
          String(x.booking.customerData?.fullName || '').toLowerCase().includes(q) ||
          String(x.booking.tourTitle || x.booking.packageName || '').toLowerCase().includes(q)
        );
      });
  }, [agentBookings, invoiceStatusFilter, invoiceSearch, invoiceDatePreset, invoiceCustomDate]);

  const filteredPaymentSubmissions = useMemo(() => {
    const q = paymentSearch.trim().toLowerCase();
    return agentPaymentSubmissions.filter((sub) => {
      const normalizedStatus = String(sub.status || 'pending').toLowerCase();
      if (paymentStatusFilter === 'verified' && normalizedStatus !== 'verified') return false;
      if (paymentStatusFilter === 'rejected' && normalizedStatus !== 'rejected') return false;
      if (
        paymentStatusFilter === 'pending' &&
        normalizedStatus !== 'pending' &&
        normalizedStatus !== 'pending_verification'
      ) {
        return false;
      }
      if (!matchesDatePreset(sub.transferDate || sub.createdAt, paymentDatePreset, paymentCustomDate)) {
        return false;
      }
      if (!q) return true;
      return (
        String(sub.referenceCode || '').toLowerCase().includes(q) ||
        String(sub.transferReference || '').toLowerCase().includes(q) ||
        String(sub.senderAccountName || '').toLowerCase().includes(q) ||
        String(sub.senderBank || '').toLowerCase().includes(q) ||
        String(sub.paymentMethod || '').toLowerCase().includes(q) ||
        (sub.invoiceNumbers || []).some((n) => String(n).toLowerCase().includes(q))
      );
    });
  }, [
    agentPaymentSubmissions,
    paymentSearch,
    paymentStatusFilter,
    paymentDatePreset,
    paymentCustomDate,
  ]);

  const filteredConfirmedReceipts = useMemo(() => {
    const q = paymentSearch.trim().toLowerCase();
    return confirmedReceipts.filter((rc) => {
      if (paymentStatusFilter === 'pending' || paymentStatusFilter === 'rejected') return false;
      if (!matchesDatePreset(rc.date || rc.createdAt, paymentDatePreset, paymentCustomDate)) {
        return false;
      }
      if (!q) return true;
      return (
        String(rc.docNumber || '').toLowerCase().includes(q) ||
        String(rc.referenceDocNo || '').toLowerCase().includes(q) ||
        String(rc.itemSummary || '').toLowerCase().includes(q)
      );
    });
  }, [confirmedReceipts, paymentSearch, paymentStatusFilter, paymentDatePreset, paymentCustomDate]);

  // Unified transaction ledger entries (Bookings + On-Site Commissions + Payouts)
  const transactionLedger = useMemo(() => {
    const rows: Array<{
      id: string;
      date: string;
      rawDate: any;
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
          rawDate: b.date || (b as any).createdAt,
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
        rawDate: p.createdAt,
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

    const q = txSearch.trim().toLowerCase();
    return rows
      .filter((r) => {
        if (txFilter === 'bookings') return r.type === 'booking';
        if (txFilter === 'onsite') return r.type === 'onsite';
        if (txFilter === 'payouts') return r.type === 'payout';
        return true;
      })
      .filter((r) => matchesDatePreset(r.rawDate, txDatePreset, txCustomDate))
      .filter((r) => {
        if (!q) return true;
        return (
          r.reference.toLowerCase().includes(q) ||
          r.description.toLowerCase().includes(q) ||
          r.typeLabel.toLowerCase().includes(q) ||
          r.statusLabel.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => b.date.localeCompare(a.date));
  }, [agentBookings, agentPayouts, txFilter, txSearch, txDatePreset, txCustomDate]);

  if (authLoading || !user) {
    return (
      <div className="min-h-screen bg-[#F4F3EE] flex items-center justify-center p-6">
        <div className="bg-white border border-[#E9E7E0] rounded-[24px] shadow-[0_2px_12px_rgba(24,24,22,0.03)] p-8 max-w-sm w-full text-center space-y-3">
          <Loader2 className="w-7 h-7 animate-spin text-[#008C76] mx-auto" />
          <p className="text-sm font-semibold text-[#181816]">Loading Agent Partner Portal...</p>
        </div>
      </div>
    );
  }

  if (!canAccessPortal) {
    return (
      <div className="min-h-screen bg-[#F4F3EE] flex items-center justify-center p-6">
        <div className="bg-white border border-[#E9E7E0] rounded-[24px] shadow-[0_2px_12px_rgba(24,24,22,0.03)] p-8 max-w-md w-full text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-[#E6F7F4] border border-[#A8E4DA] text-[#008C76] flex items-center justify-center mx-auto">
            <AlertCircle className="w-6 h-6" />
          </div>
          <h1 className="text-lg font-bold text-[#181816]">Agent Partner Access Required</h1>
          <p className="text-sm text-[#6E6C64]">
            Your account ({user.email}) is currently assigned as{' '}
            <strong>{getRoleDisplayLabel(profile?.role, user.email)}</strong>. Please contact Caspla Reservations to link your Travel Agent partner contract.
          </p>
          <div className="flex flex-col sm:flex-row gap-2.5 justify-center pt-2">
            <Link
              to="/"
              className="px-4 py-2.5 rounded-xl bg-[#181816] hover:bg-[#2A2A27] text-white text-sm font-semibold"
            >
              Back to Sign In
            </Link>
            <button
              type="button"
              onClick={handleSignOut}
              className="px-4 py-2.5 rounded-xl border border-[#E9E7E0] bg-white hover:bg-slate-50 text-slate-700 text-sm font-semibold cursor-pointer"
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
    <div className="min-h-screen bg-[#F4F3EE] text-[#181816] flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-[264px] lg:shrink-0 bg-white border-r border-[#EAE8E1] flex-col justify-between sticky top-0 h-screen">
        <div className="p-5 space-y-6 overflow-y-auto">
          {/* Brand + Agency Identity */}
          <div className="space-y-2 pb-4 border-b border-[#EAE8E1]">
            <div className="text-[19px] font-extrabold tracking-[-0.025em] text-[#181816] truncate">
              {brandName}
            </div>
            {agentProfile && (
              <div className="space-y-0.5">
                <div className="text-[14px] font-bold text-[#00A88F] truncate">
                  {agentProfile.companyName}
                </div>
                <div className="text-[12px] font-medium text-[#6E6C64] tabular-nums">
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
                  className={`w-full min-h-[44px] px-3.5 py-2.5 rounded-full text-[13.5px] flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                    isActive
                      ? 'bg-[#EFECE6] text-[#181816] font-bold'
                      : 'text-[#6E6C64] hover:text-[#181816] hover:bg-[#F4F3EE] font-semibold'
                  }`}
                >
                  <span className="flex items-center gap-3 min-w-0">
                    <Icon
                      className={`w-[18px] h-[18px] shrink-0 ${
                        isActive ? 'stroke-[2.2]' : 'stroke-[1.75]'
                      }`}
                    />
                    <span className="truncate">{item.label}</span>
                  </span>
                  {item.count !== undefined && item.count > 0 && (
                    <span
                      className={`text-xs font-bold tabular-nums ${
                        isActive ? 'text-[#00A88F]' : 'text-[#6E6C64]'
                      }`}
                    >
                      {item.count}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Sidebar Footer */}
        <div className="p-4 border-t border-[#EAE8E1] space-y-2">
          {isManagerOrBoss(effectiveRole, user.email) && (
            <Link
              to="/admin"
              className="w-full min-h-[42px] px-3.5 rounded-full border border-[#E2DFD6] bg-[#F4F3EE] hover:bg-[#EFECE6] text-[13px] font-bold text-[#181816] flex items-center justify-center gap-2 transition-colors"
            >
              <Building2 className="w-4 h-4 text-[#00A88F]" />
              <span>Admin Console</span>
            </Link>
          )}
          <button
            type="button"
            onClick={handleSignOut}
            className="w-full min-h-[42px] px-3.5 rounded-full text-[13px] font-semibold text-[#6E6C64] hover:text-red-700 hover:bg-red-50 flex items-center justify-center gap-2 transition-colors cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
            <span>Sign Out</span>
          </button>
        </div>
      </aside>

      {/* Mobile All Menus Drawer */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-50 bg-[#181816]/40 backdrop-blur-[2px] lg:hidden flex"
          onClick={() => setMobileMenuOpen(false)}
        >
          <div
            className="w-[300px] max-w-[85vw] bg-[#F4F3EE] h-full flex flex-col justify-between p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-5 overflow-y-auto">
              <div className="flex items-center justify-between pb-3.5 border-b border-[#E2DFD6]">
                <div className="min-w-0">
                  <div className="text-[17px] font-extrabold text-[#181816] truncate tracking-[-0.02em]">
                    {agentProfile?.companyName || brandName}
                  </div>
                  <div className="text-[12.5px] text-[#00A88F] font-bold">
                    {agentProfile?.code ? `${agentProfile.code} · ` : ''}
                    {agentProfile?.contractMode === 'net_rate'
                      ? 'Net Rate Contract'
                      : `${agentProfile?.commissionRatePct ?? 15}% Commission`}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setMobileMenuOpen(false)}
                  className="min-h-[44px] min-w-[44px] -mr-2 rounded-full text-[#6E6C64] hover:bg-[#EFECE6] flex items-center justify-center cursor-pointer"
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
                      className={`w-full min-h-[46px] px-4 rounded-full text-[14px] flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                        isActive
                          ? 'bg-[#181816] text-white font-bold'
                          : 'text-[#181816] hover:bg-[#EFECE6] font-semibold'
                      }`}
                    >
                      <span className="flex items-center gap-3 min-w-0">
                        <Icon className="w-[19px] h-[19px] shrink-0" />
                        <span className="truncate">{item.label}</span>
                      </span>
                      {item.count !== undefined && item.count > 0 && (
                        <span
                          className={`text-xs font-bold tabular-nums ${
                            isActive ? 'text-[#5EEAD4]' : 'text-[#00A88F]'
                          }`}
                        >
                          {item.count}
                        </span>
                      )}
                    </button>
                  );
                })}
              </nav>
            </div>
            <div className="pt-3 border-t border-[#E2DFD6] space-y-2">
              {isManagerOrBoss(effectiveRole, user.email) && (
                <Link
                  to="/admin"
                  onClick={() => setMobileMenuOpen(false)}
                  className="w-full min-h-[46px] px-4 rounded-full border border-[#E2DFD6] bg-white hover:bg-[#EFECE6] text-[13.5px] font-bold text-[#181816] flex items-center justify-center gap-2 transition-colors"
                >
                  <Building2 className="w-4 h-4 text-[#00A88F]" />
                  <span>Admin Console</span>
                </Link>
              )}
              <button
                type="button"
                onClick={handleSignOut}
                className="w-full min-h-[46px] rounded-full border border-red-200 bg-red-50 text-red-700 text-[13.5px] font-bold flex items-center justify-center gap-2 cursor-pointer"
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
        {/* Top Bar matching reference: hamburger on mobile left, bold title, outlined + Book pill on right */}
        <header className="sticky top-0 z-30 bg-[#F4F3EE]/92 backdrop-blur-md border-b border-[#EAE8E1] px-4 sm:px-6 lg:px-8 h-[60px] sm:h-16 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open menu"
              className="lg:hidden min-w-[40px] min-h-[40px] -ml-1.5 rounded-full text-[#181816] hover:bg-[#EFECE6] flex items-center justify-center cursor-pointer shrink-0"
            >
              <Menu className="w-[22px] h-[22px] stroke-[2]" />
            </button>
            <div className="min-w-0">
              <div className="hidden sm:block text-xs font-medium text-[#6E6C64] truncate">
                Agent Portal / <span className="text-[#181816] font-semibold">{activeNavTitle}</span>
              </div>
              <h1 className="text-[20px] sm:text-[21px] font-extrabold text-[#181816] tracking-[-0.025em] truncate leading-tight">
                {activeTab === 'overview' ? 'Today' : activeNavTitle}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {activeTab !== 'new-booking' && (
              <button
                type="button"
                onClick={() => selectTab('new-booking')}
                className="min-h-[40px] px-4 rounded-full bg-white hover:bg-[#EFECE6] border border-[#E2DFD6] shadow-[0_1px_3px_rgba(24,24,22,0.04)] text-[#181816] text-[13.5px] font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
              >
                <Plus className="w-4 h-4 stroke-[2.25]" />
                <span>Book</span>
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
          {/* TAB 1: OVERVIEW (WARM STONE BENTO + WORKSPACE + ACTIVITY FEED)  */}
          {/* =============================================================== */}
          {activeTab === 'overview' && (() => {
            const compactIdr = (amount: number): string => {
              const n = Math.round(Number(amount || 0));
              if (Math.abs(n) >= 1_000_000_000)
                return `${(n / 1_000_000_000).toFixed(1).replace(/\.0$/, '')}B`;
              if (Math.abs(n) >= 1_000_000)
                return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
              if (Math.abs(n) >= 1_000) return `${Math.round(n / 1_000)}K`;
              return String(n);
            };

            const todayObj = new Date();
            const shortTodayLabel = todayObj.toLocaleDateString('en-US', {
              month: 'short',
              day: 'numeric',
            });

            // Real 10-day booking sparkline computed from agentBookings
            const days = Array.from({ length: 10 }, (_, idx) => {
              const d = new Date();
              d.setDate(d.getDate() - (9 - idx));
              const ymd = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
                d.getDate()
              ).padStart(2, '0')}`;
              const label = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
              const count = agentBookings.filter(
                (b) => b.status !== 'cancelled' && (b.date === ymd || String(b.createdAt || '').slice(0, 10) === ymd)
              ).length;
              return { ymd, label, count };
            });
            const maxCount = Math.max(1, ...days.map((d) => d.count));
            const sparkW = 140;
            const sparkH = 44;
            const sparkPts = days.map((d, i) => {
              const x = (i / Math.max(1, days.length - 1)) * sparkW;
              const y = sparkH - 6 - (d.count / maxCount) * (sparkH - 14);
              return `${x.toFixed(1)},${y.toFixed(1)}`;
            });
            const sparkLinePath = `M ${sparkPts.join(' L ')}`;
            const sparkAreaPath = `${sparkLinePath} L ${sparkW},${sparkH} L 0,${sparkH} Z`;

            const activeBookingsList = agentBookings.filter(
              (b) => b.status === 'confirmed' || b.status === 'pending'
            );

            const workspaceShortcuts: Array<{
              id: AgentPortalTab;
              label: string;
              icon: React.ComponentType<{ className?: string }>;
            }> = [
              { id: 'bookings', label: 'Bookings', icon: Calendar },
              { id: 'new-booking', label: 'New Book', icon: Plus },
              { id: 'invoices', label: 'Invoices', icon: Receipt },
              { id: 'payment-form', label: 'Payment', icon: CreditCard },
              { id: 'contract-rates', label: 'Rates', icon: BadgePercent },
              { id: 'transactions', label: 'Comm.', icon: HandCoins },
              { id: 'invoices', label: 'History', icon: History },
              { id: 'bank-profile', label: 'Profile', icon: Settings },
            ];

            return (
              <div className="space-y-4 sm:space-y-5">
                {/* 1. Hero Bento KPI Card (matches sample) */}
                <div className="bg-white border border-[#E9E7E0] rounded-[28px] p-4 sm:p-6 shadow-[0_2px_12px_rgba(24,24,22,0.035)] space-y-4">
                  <div className="flex items-baseline justify-between gap-3">
                    <h2 className="text-[19px] sm:text-[22px] font-extrabold tracking-[-0.025em] text-[#181816] truncate">
                      <span className="font-semibold text-[#6E6C64]">Today · </span>
                      {agentProfile?.companyName || brandName}
                    </h2>
                    <button
                      type="button"
                      onClick={() => selectTab('bookings')}
                      className="inline-flex items-center gap-0.5 text-[13.5px] font-semibold text-[#6E6C64] hover:text-[#181816] shrink-0 cursor-pointer tabular-nums"
                    >
                      <span>{shortTodayLabel}</span>
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>

                  {/* Asymmetric 2-Column Nested Stone Tiles */}
                  <div className="grid grid-cols-2 lg:grid-cols-12 gap-3 sm:gap-4">
                    {/* Left Tall Bookings Tile + Real Sparkline */}
                    <div className="lg:col-span-5 bg-[#EFECE6] rounded-[22px] p-4 sm:p-5 flex flex-col justify-between min-h-[212px] sm:min-h-[228px]">
                      <div className="space-y-2">
                        <div className="text-[14px] font-semibold text-[#6E6C64]">
                          Total bookings
                        </div>
                        <div className="text-[42px] sm:text-[48px] font-extrabold leading-none tracking-[-0.04em] text-[#181816] tabular-nums">
                          {summaryStats.totalBookings}
                        </div>
                        <div className="text-[13px] font-medium text-[#6E6C64] tabular-nums">
                          {summaryStats.activeBookings} active · {compactIdr(summaryStats.grossTotal)} vol
                        </div>
                      </div>

                      <div className="pt-4 space-y-1.5">
                        <svg
                          viewBox={`0 0 ${sparkW} ${sparkH}`}
                          className="w-full h-11 overflow-visible"
                          aria-hidden="true"
                        >
                          <defs>
                            <linearGradient id="agentSparkGrad" x1="0" y1="0" x2="0" y2="1">
                              <stop offset="0%" stopColor="#00A88F" stopOpacity="0.24" />
                              <stop offset="100%" stopColor="#00A88F" stopOpacity="0" />
                            </linearGradient>
                          </defs>
                          <path d={sparkAreaPath} fill="url(#agentSparkGrad)" />
                          <path
                            d={sparkLinePath}
                            fill="none"
                            stroke="#00A88F"
                            strokeWidth="2.6"
                            strokeLinejoin="round"
                            strokeLinecap="round"
                          />
                        </svg>
                        <div className="flex items-center justify-between text-[11.5px] font-medium text-[#6E6C64] tabular-nums">
                          <span>{days[0]?.label}</span>
                          <span>{days[days.length - 1]?.label}</span>
                        </div>
                      </div>
                    </div>

                    {/* Right Stacked Tiles */}
                    <div className="lg:col-span-7 grid grid-cols-1 lg:grid-cols-2 gap-3 sm:gap-4">
                      <button
                        type="button"
                        onClick={() => selectTab('invoices')}
                        className="bg-[#EFECE6] hover:bg-[#E7E3DB] rounded-[22px] p-4 sm:p-5 flex flex-col justify-between text-left transition-colors cursor-pointer"
                      >
                        <div className="text-[14px] font-semibold text-[#6E6C64]">
                          Open invoices
                        </div>
                        <div className="mt-2">
                          <div className="text-[34px] sm:text-[40px] font-extrabold leading-none tracking-[-0.03em] text-[#181816] tabular-nums">
                            {summaryStats.unpaidInvoiceCount}
                          </div>
                          <div className="text-[13px] font-medium text-[#6E6C64] tabular-nums mt-1.5 truncate">
                            {summaryStats.outstandingBalance > 0
                              ? `${formatIDR(summaryStats.outstandingBalance)} due`
                              : 'All settled'}
                          </div>
                        </div>
                      </button>

                      <button
                        type="button"
                        onClick={() => selectTab('transactions')}
                        className="bg-[#EFECE6] hover:bg-[#E7E3DB] rounded-[22px] p-4 sm:p-5 flex flex-col justify-between text-left transition-colors cursor-pointer"
                      >
                        <div className="text-[14px] font-semibold text-[#6E6C64]">
                          Commission
                        </div>
                        <div className="mt-2">
                          <div className="text-[30px] sm:text-[36px] font-extrabold leading-none tracking-[-0.03em] text-[#181816] tabular-nums truncate">
                            <span className="sm:hidden">
                              {compactIdr(summaryStats.totalCommissionEarned)}
                            </span>
                            <span className="hidden sm:inline">
                              {formatIDR(summaryStats.totalCommissionEarned)}
                            </span>
                          </div>
                          <div className="text-[13px] font-medium text-[#00A88F] tabular-nums mt-1.5 truncate">
                            {agentProfile?.contractMode === 'net_rate'
                              ? 'Net rate contract'
                              : `${agentProfile?.commissionRatePct ?? 0}% contract rate`}
                          </div>
                        </div>
                      </button>
                    </div>
                  </div>
                </div>

                {/* 2. Workspace Icon Grid Card (matches sample) */}
                <div className="bg-white border border-[#E9E7E0] rounded-[28px] p-4 sm:p-6 shadow-[0_2px_12px_rgba(24,24,22,0.035)] space-y-5">
                  <div className="flex items-center justify-between gap-3">
                    <h2 className="text-[19px] sm:text-[20px] font-extrabold tracking-[-0.02em] text-[#181816]">
                      Workspace
                    </h2>
                    <button
                      type="button"
                      onClick={() => selectTab('contract-rates')}
                      className="inline-flex items-center gap-0.5 text-[13.5px] font-semibold text-[#6E6C64] hover:text-[#181816] cursor-pointer"
                    >
                      <span>Rate sheet</span>
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="grid grid-cols-4 sm:grid-cols-8 gap-y-5 gap-x-2">
                    {workspaceShortcuts.map((sc) => {
                      const Icon = sc.icon;
                      return (
                        <button
                          key={sc.label}
                          type="button"
                          onClick={() => {
                            if (sc.label === 'History') {
                              setInvoiceSubTab('payment-history');
                            } else if (sc.label === 'Invoices') {
                              setInvoiceSubTab('invoices');
                            }
                            selectTab(sc.id);
                          }}
                          className="group flex flex-col items-center justify-center gap-2 py-1 rounded-2xl hover:bg-[#F4F3EE] transition-colors cursor-pointer min-h-[68px]"
                        >
                          <Icon className="w-[26px] h-[26px] text-[#181816] stroke-[1.7] group-hover:scale-105 transition-transform" />
                          <span className="text-[12.5px] sm:text-[13px] font-semibold text-[#181816] leading-tight">
                            {sc.label}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* 3. Underline-Tabbed Activity Card (matches sample Scheduled section) */}
                <div className="bg-white border border-[#E9E7E0] rounded-[28px] overflow-hidden shadow-[0_2px_12px_rgba(24,24,22,0.035)]">
                  <div className="px-4 sm:px-6 pt-5 pb-3 flex items-center justify-between gap-3">
                    <h2 className="text-[19px] sm:text-[20px] font-extrabold tracking-[-0.02em] text-[#181816]">
                      Activity
                    </h2>
                    <button
                      type="button"
                      onClick={() =>
                        selectTab(overviewFeedTab === 'invoices' ? 'invoices' : 'bookings')
                      }
                      className="inline-flex items-center gap-0.5 text-[13.5px] font-semibold text-[#6E6C64] hover:text-[#181816] cursor-pointer"
                    >
                      <span>View all</span>
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>

                  {/* Clean Underline Tabs */}
                  <div className="px-4 sm:px-6 border-b border-[#EAE8E1] grid grid-cols-3">
                    {(
                      [
                        { id: 'active', label: 'Upcoming', count: activeBookingsList.length },
                        { id: 'invoices', label: 'Invoices', count: unpaidInvoices.length },
                        { id: 'all', label: 'All', count: agentBookings.length },
                      ] as const
                    ).map((t) => {
                      const isActive = overviewFeedTab === t.id;
                      return (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => setOverviewFeedTab(t.id)}
                          className={`pb-3 pt-1 text-[14px] tabular-nums transition-colors relative cursor-pointer ${
                            isActive
                              ? 'font-extrabold text-[#181816]'
                              : 'font-semibold text-[#6E6C64] hover:text-[#181816]'
                          }`}
                        >
                          <span>{t.label}</span>{' '}
                          <span
                            className={`text-[13px] ${
                              isActive ? 'text-[#181816]' : 'text-[#929086]'
                            }`}
                          >
                            {t.count}
                          </span>
                          {isActive && (
                            <span
                              aria-hidden="true"
                              className="absolute bottom-0 inset-x-2 h-[2.5px] rounded-full bg-[#181816]"
                            />
                          )}
                        </button>
                      );
                    })}
                  </div>

                  {/* Feed Content */}
                  {dataLoading ? (
                    <div className="p-8 text-center text-sm font-medium text-[#6E6C64]">
                      <Loader2 className="w-5 h-5 animate-spin mx-auto mb-2 text-[#00A88F]" />
                      Loading activity...
                    </div>
                  ) : overviewFeedTab === 'invoices' ? (
                    unpaidInvoices.length === 0 ? (
                      <div className="p-8 text-center space-y-1.5">
                        <CheckCircle2 className="w-7 h-7 text-[#00A88F] mx-auto" />
                        <p className="text-[15px] font-bold text-[#181816]">All invoices settled</p>
                        <p className="text-[13px] text-[#6E6C64]">
                          Zero open balance right now.
                        </p>
                      </div>
                    ) : (
                      <div className="divide-y divide-[#EAE8E1]">
                        {unpaidInvoices.slice(0, 6).map(({ booking, summary }) => (
                          <div
                            key={booking.id}
                            className="px-4 sm:px-6 py-4 flex items-center justify-between gap-3"
                          >
                            <div className="flex items-center gap-3 min-w-0">
                              <div className="w-11 h-11 rounded-[14px] bg-[#EFECE6] flex items-center justify-center shrink-0">
                                <Receipt className="w-5 h-5 text-[#181816] stroke-[1.8]" />
                              </div>
                              <div className="min-w-0">
                                <div className="text-[15px] font-bold text-[#181816] truncate">
                                  {booking.customerData?.fullName || 'Guest'} · {summary.invoiceNumber}
                                </div>
                                <div className="text-[13px] font-medium text-[#6E6C64] tabular-nums truncate mt-0.5">
                                  Due {summary.invoiceDueDate} · {formatIDR(summary.balanceDue)}
                                </div>
                              </div>
                            </div>
                            {(() => {
                              const existing = activeSubmissionForBooking(booking);
                              if (existing) {
                                return (
                                  <span className="min-h-[36px] px-3.5 rounded-full bg-[#E6F7F4] border border-[#A8E4DA] text-[#008C76] text-[12px] font-bold inline-flex items-center whitespace-nowrap shrink-0">
                                    {existing.status === 'verified' ? 'Paid' : 'Pending'}
                                  </span>
                                );
                              }
                              return (
                                <button
                                  type="button"
                                  onClick={() => openPayFormForBooking(booking)}
                                  className="min-h-[38px] px-4 rounded-full bg-[#181816] hover:bg-[#2E2E2A] text-white text-[13px] font-bold cursor-pointer whitespace-nowrap shrink-0"
                                >
                                  Pay
                                </button>
                              );
                            })()}
                          </div>
                        ))}
                      </div>
                    )
                  ) : (() => {
                    const list =
                      overviewFeedTab === 'active' ? activeBookingsList : agentBookings;
                    if (list.length === 0) {
                      return (
                        <div className="p-8 text-center space-y-3">
                          <p className="text-[15px] font-bold text-[#181816]">No bookings yet</p>
                          <button
                            type="button"
                            onClick={() => selectTab('new-booking')}
                            className="min-h-[42px] px-5 rounded-full bg-[#181816] text-white text-[13.5px] font-bold cursor-pointer"
                          >
                            Create Booking
                          </button>
                        </div>
                      );
                    }
                    return (
                      <div className="divide-y divide-[#EAE8E1]">
                        {list.slice(0, 6).map((b) => {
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
                              className="w-full px-4 sm:px-6 py-4 hover:bg-[#F4F3EE]/70 flex items-center justify-between gap-3 text-left transition-colors cursor-pointer"
                            >
                              <div className="flex items-center gap-3 min-w-0">
                                <div className="w-11 h-11 rounded-[14px] bg-[#EFECE6] flex items-center justify-center shrink-0">
                                  <Calendar className="w-5 h-5 text-[#181816] stroke-[1.8]" />
                                </div>
                                <div className="min-w-0">
                                  <div className="text-[15px] font-bold text-[#181816] truncate">
                                    {b.customerData?.fullName || 'Guest'} · {b.tourTitle || b.packageName}
                                  </div>
                                  <div className="text-[13px] font-medium text-[#6E6C64] tabular-nums truncate mt-0.5">
                                    {b.date || '—'} · {pax} pax ·{' '}
                                    <span className="font-semibold text-[#181816]">
                                      {formatIDR(inv.billableTotal)}
                                    </span>{' '}
                                    · <span className={payMeta.textClass}>{payMeta.shortLabel}</span>
                                  </div>
                                </div>
                              </div>
                              <ChevronRight className="w-4 h-4 text-[#929086] shrink-0" />
                            </button>
                          );
                        })}
                      </div>
                    );
                  })()}
                </div>
              </div>
            );
          })()}

          {/* =============================================================== */}
          {/* TAB 2: QUICK MULTI-PRODUCT BOOKING                              */}
          {/* =============================================================== */}
          {activeTab === 'new-booking' && (
            <div className="space-y-4">
              {/* Step Progress Bar */}
              <div className="bg-white border border-[#E9E7E0] rounded-full p-1.5 flex items-center gap-1.5 shadow-[0_2px_12px_rgba(24,24,22,0.03)] max-w-md">
                <button
                  type="button"
                  onClick={() => setBookingStep('details')}
                  className={`flex-1 min-h-[40px] px-3 rounded-full text-[13px] font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer ${
                    bookingStep === 'details'
                      ? 'bg-[#181816] text-white'
                      : 'text-[#6E6C64] hover:bg-[#EFECE6] hover:text-[#181816]'
                  }`}
                >
                  <span
                    className={`w-5 h-5 rounded-full text-[11px] font-extrabold inline-flex items-center justify-center ${
                      bookingStep === 'details'
                        ? 'bg-[#00A88F] text-white'
                        : 'bg-[#E6F7F4] text-[#008C76]'
                    }`}
                  >
                    {bookingStep === 'payment' ? <Check className="w-3 h-3" /> : '1'}
                  </span>
                  <span>Details</span>
                </button>
                <button
                  type="button"
                  onClick={goToPaymentStep}
                  className={`flex-1 min-h-[40px] px-3 rounded-full text-[13px] font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer ${
                    bookingStep === 'payment'
                      ? 'bg-[#181816] text-white'
                      : 'text-[#6E6C64] hover:bg-[#EFECE6] hover:text-[#181816]'
                  }`}
                >
                  <span
                    className={`w-5 h-5 rounded-full text-[11px] font-extrabold inline-flex items-center justify-center ${
                      bookingStep === 'payment'
                        ? 'bg-[#00A88F] text-white'
                        : 'bg-[#EFECE6] text-[#6E6C64]'
                    }`}
                  >
                    2
                  </span>
                  <span>Payment</span>
                </button>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-6 items-start">
              {/* Left: Product Picker with inline participant steppers */}
              <div className={`lg:col-span-7 space-y-3 ${bookingStep === 'payment' ? 'hidden lg:block' : ''}`}>
                <div className="bg-white border border-[#E9E7E0] rounded-[24px] shadow-[0_2px_12px_rgba(24,24,22,0.03)] p-3 sm:p-3.5 space-y-2.5">
                  <div className="relative">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={bookingProductSearch}
                      onChange={(e) => setBookingProductSearch(e.target.value)}
                      placeholder="Search product..."
                      className="w-full min-h-[40px] pl-9 pr-3 text-xs sm:text-sm bg-[#F4F3EE] border border-[#E9E7E0] rounded-xl focus:bg-white focus:border-[#181816] outline-none"
                    />
                  </div>
                  <div className="flex items-center gap-1 p-1 bg-[#EFECE6] rounded-xl overflow-x-auto">
                    <button
                      type="button"
                      onClick={() => setBookingCategoryFilter('all')}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer whitespace-nowrap ${
                        bookingCategoryFilter === 'all'
                          ? 'bg-white text-[#181816] shadow-xs'
                          : 'text-[#6E6C64] hover:text-[#181816]'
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
                            ? 'bg-white text-[#181816] shadow-xs'
                            : 'text-[#6E6C64] hover:text-[#181816]'
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="bg-white border border-[#E9E7E0] rounded-[24px] shadow-[0_2px_12px_rgba(24,24,22,0.03)] divide-y divide-[#EFECE6] max-h-[540px] overflow-y-auto">
                  {filteredBookingProducts.length === 0 ? (
                    <div className="p-8 text-center text-xs text-[#6E6C64]">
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
                              ? 'bg-[#E6F7F4]'
                              : 'hover:bg-[#F4F3EE] cursor-pointer'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="text-[13px] sm:text-sm font-semibold text-[#181816] truncate">
                              {item.name}
                            </div>
                            <div className="text-[11px] sm:text-xs text-[#6E6C64] tabular-nums mt-0.5 truncate">
                              {CATEGORY_LABELS[item.categoryKey]} ·{' '}
                              <span className="font-semibold text-[#008C76]">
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
                              className="min-h-[38px] px-3.5 rounded-xl border border-[#A8E4DA] bg-white hover:bg-[#E6F7F4] text-[#008C76] text-xs font-semibold inline-flex items-center gap-1 shrink-0 cursor-pointer"
                            >
                              <Plus className="w-3.5 h-3.5" />
                              <span>Add</span>
                            </button>
                          ) : (
                            <div
                              className="flex items-center gap-1 bg-white border border-[#A8E4DA] rounded-xl p-0.5 shrink-0"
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
                                className="min-w-[34px] min-h-[34px] rounded-lg hover:bg-[#E6F7F4] text-[#008C76] flex items-center justify-center cursor-pointer"
                              >
                                <Minus className="w-3.5 h-3.5" />
                              </button>
                              <span className="min-w-[26px] text-center text-xs font-bold text-[#181816] tabular-nums">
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
                                className="min-w-[34px] min-h-[34px] rounded-lg bg-[#181816] hover:bg-[#2A2A27] text-white flex items-center justify-center cursor-pointer"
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

              {/* Right: Step 1 (Details) or Step 2 (Select Payment) */}
              <form
                id="agent-booking-checkout"
                onSubmit={handleCreateAgentBooking}
                className="lg:col-span-5 bg-white border border-[#E9E7E0] rounded-[24px] shadow-[0_2px_12px_rgba(24,24,22,0.03)] p-4 sm:p-5 space-y-4 lg:sticky lg:top-20"
              >
                {bookingStep === 'details' ? (
                  <>
                <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#EFECE6]">
                  <div>
                    <h2 className="text-sm sm:text-base font-bold text-[#181816]">
                      Selected Products ({bookingCalc.lines.length})
                    </h2>
                    <div className="text-[11px] text-[#6E6C64] tabular-nums">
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
                      className="text-xs font-semibold text-[#6E6C64] hover:text-red-600 cursor-pointer"
                    >
                      Clear
                    </button>
                  )}
                </div>

                {/* Selected Line Items */}
                {bookingCalc.lines.length === 0 ? (
                  <div className="p-4 rounded-xl border border-dashed border-[#DDDAD1] bg-[#F4F3EE] text-center text-xs text-[#6E6C64]">
                    Tap <span className="font-semibold text-[#008C76]">+ Add</span> on one or more products to start.
                  </div>
                ) : (
                  <div className="space-y-2.5 max-h-[260px] overflow-y-auto pr-0.5">
                    {bookingCalc.lines.map((line, idx) => {
                      const showChild =
                        Boolean(expandedChildLines[line.product.id]) || line.children > 0;
                      return (
                        <div
                          key={line.product.id}
                          className="p-3 rounded-xl border border-[#E9E7E0] bg-[#F4F3EE] space-y-2"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="text-xs font-bold text-[#181816] truncate">
                                {idx + 1}. {line.product.name}
                              </div>
                              <div className="text-[11px] text-[#6E6C64] tabular-nums">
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
                              <div className="flex items-center gap-0.5 bg-white border border-[#E9E7E0] rounded-lg p-0.5">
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
                              <span className="text-[11px] text-[#6E6C64]">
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
                                  className="text-[11px] font-semibold text-[#008C76] hover:underline ml-1 cursor-pointer"
                                >
                                  + Child
                                </button>
                              )}
                            </div>

                            <div className="text-xs font-bold text-[#181816] tabular-nums">
                              {formatIDR(line.netPayableTotal)}
                            </div>
                          </div>

                          {showChild && (
                            <div className="flex items-center gap-1.5 pt-1 border-t border-[#E9E7E0]">
                              <div className="flex items-center gap-0.5 bg-white border border-[#E9E7E0] rounded-lg p-0.5">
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
                              <span className="text-[11px] text-[#6E6C64] tabular-nums">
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
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 pt-2 border-t border-[#EFECE6]">
                  <div className="sm:col-span-7 space-y-1.5 min-w-0">
                    <label
                      htmlFor="agent-guest-name-input"
                      className="text-xs font-bold text-[#181816]"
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
                      className="w-full min-w-0 min-h-[44px] px-3.5 text-sm bg-[#F4F3EE] border border-[#E9E7E0] rounded-xl focus:bg-white focus:border-[#181816] outline-none"
                    />
                  </div>
                  <div className="sm:col-span-5 space-y-1.5 min-w-0">
                    <label
                      htmlFor="agent-travel-date-btn"
                      className="text-xs font-bold text-[#181816]"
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
                <div className="border border-[#E9E7E0] rounded-xl overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setShowOptionalBookingFields((v) => !v)}
                    aria-expanded={showOptionalBookingFields}
                    className="w-full px-3.5 py-3 bg-[#F4F3EE] hover:bg-slate-100/80 flex items-center justify-between gap-2 text-left transition-colors cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-[#181816]">
                        Optional details
                      </div>
                      <div className="text-[11px] text-[#6E6C64] tabular-nums truncate">
                        {bookingTimeSlot} WITA ·{' '}
                        {guestPhone || guestEmail || guestCountry
                          ? 'Contact added'
                          : 'Phone, email, country, notes'}
                      </div>
                    </div>
                    {showOptionalBookingFields ? (
                      <ChevronUp className="w-4 h-4 text-[#6E6C64] shrink-0" />
                    ) : (
                      <ChevronDown className="w-4 h-4 text-[#6E6C64] shrink-0" />
                    )}
                  </button>

                  {showOptionalBookingFields && (
                    <div className="p-3.5 space-y-3 border-t border-[#E9E7E0] bg-white">
                      <div className="space-y-1">
                        <label className="text-[11px] font-semibold text-[#57554E]">
                          Time Slot
                        </label>
                        <select
                          value={bookingTimeSlot}
                          onChange={(e) => setBookingTimeSlot(e.target.value)}
                          className="w-full min-h-[38px] px-2.5 text-xs bg-[#F4F3EE] border border-[#E9E7E0] rounded-lg focus:bg-white focus:border-[#181816] outline-none tabular-nums"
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
                          <label className="text-[11px] font-semibold text-[#57554E]">
                            Phone / WhatsApp
                          </label>
                          <input
                            type="tel"
                            value={guestPhone}
                            onChange={(e) => setGuestPhone(e.target.value)}
                            placeholder="+62 812..."
                            className="w-full min-h-[38px] px-2.5 text-xs bg-[#F4F3EE] border border-[#E9E7E0] rounded-lg focus:bg-white focus:border-[#181816] outline-none"
                          />
                        </div>
                        <div className="space-y-1">
                          <label className="text-[11px] font-semibold text-[#57554E]">Email</label>
                          <input
                            type="email"
                            value={guestEmail}
                            onChange={(e) => setGuestEmail(e.target.value)}
                            placeholder="guest@email.com"
                            className="w-full min-h-[38px] px-2.5 text-xs bg-[#F4F3EE] border border-[#E9E7E0] rounded-lg focus:bg-white focus:border-[#181816] outline-none"
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <div className="space-y-1">
                          <label className="text-[11px] font-semibold text-[#57554E]">
                            Country
                          </label>
                          <input
                            type="text"
                            value={guestCountry}
                            onChange={(e) => setGuestCountry(e.target.value)}
                            placeholder="e.g. Australia"
                            className="w-full min-h-[38px] px-2.5 text-xs bg-[#F4F3EE] border border-[#E9E7E0] rounded-lg focus:bg-white focus:border-[#181816] outline-none"
                          />
                        </div>
                        <div className="space-y-1">
                          <label className="text-[11px] font-semibold text-[#57554E]">
                            Voucher / Ref #
                          </label>
                          <input
                            type="text"
                            value={agentVoucherRef}
                            onChange={(e) => setAgentVoucherRef(e.target.value)}
                            placeholder="Agency ref"
                            className="w-full min-h-[38px] px-2.5 text-xs bg-[#F4F3EE] border border-[#E9E7E0] rounded-lg focus:bg-white focus:border-[#181816] outline-none"
                          />
                        </div>
                      </div>

                      <div className="space-y-1">
                        <label className="text-[11px] font-semibold text-[#57554E]">
                          Hotel / Pickup
                        </label>
                        <input
                          type="text"
                          value={pickupAddress}
                          onChange={(e) => setPickupAddress(e.target.value)}
                          placeholder="Hotel name & area"
                          className="w-full min-h-[38px] px-2.5 text-xs bg-[#F4F3EE] border border-[#E9E7E0] rounded-lg focus:bg-white focus:border-[#181816] outline-none"
                        />
                      </div>

                      <div className="space-y-1">
                        <label className="text-[11px] font-semibold text-[#57554E]">
                          Notes
                        </label>
                        <textarea
                          rows={2}
                          value={specialNotes}
                          onChange={(e) => setSpecialNotes(e.target.value)}
                          placeholder="Dietary or schedule notes..."
                          className="w-full p-2.5 text-xs bg-[#F4F3EE] border border-[#E9E7E0] rounded-lg focus:bg-white focus:border-[#181816] outline-none resize-none"
                        />
                      </div>
                    </div>
                  )}
                </div>

                {/* Live Contract Price Breakdown */}
                <div className="p-3.5 rounded-xl bg-[#F4F3EE] border border-[#E9E7E0] space-y-1.5 text-xs tabular-nums">
                  {bookingCalc.pricingBasis === 'net_rate' ? (
                    <>
                      <div className="flex justify-between text-[#6E6C64]">
                        <span>Published Ref ({bookingCalc.totalPax} pax)</span>
                        <span className="line-through">
                          {formatIDR(bookingCalc.publishedRefTotal)}
                        </span>
                      </div>
                      <div className="flex justify-between text-[#008C76] font-medium">
                        <span>Agency Margin</span>
                        <span>{formatIDR(bookingCalc.agencyMarginTotal)}</span>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="flex justify-between text-[#57554E]">
                        <span>Gross ({bookingCalc.totalPax} pax)</span>
                        <span>{formatIDR(bookingCalc.grossTotal)}</span>
                      </div>
                      <div className="flex justify-between text-[#008C76] font-medium">
                        <span>Commission ({bookingCalc.commissionPct}%)</span>
                        <span>- {formatIDR(bookingCalc.commissionTotal)}</span>
                      </div>
                    </>
                  )}
                  <div className="pt-1.5 border-t border-[#E9E7E0] flex justify-between items-baseline">
                    <span className="font-bold text-[#181816]">Net Payable</span>
                    <span className="text-base sm:text-lg font-bold text-[#181816]">
                      {formatIDR(bookingCalc.netPayableTotal)}
                    </span>
                  </div>
                </div>

                {/* Desktop Inline Next Step Button (Mobile uses the single floating bar below) */}
                <button
                  type="button"
                  disabled={bookingCalc.lines.length === 0}
                  onClick={goToPaymentStep}
                  className="hidden lg:flex w-full min-h-[52px] rounded-full bg-[#181816] hover:bg-[#2A2A27] text-white text-[15px] font-bold items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
                >
                  <span>Select Payment</span>
                  <ArrowRight className="w-4 h-4 text-[#00A88F]" />
                </button>
                  </>
                ) : (
                  <>
                    {/* Step 2 Header */}
                    <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#EFECE6]">
                      <div>
                        <h2 className="text-lg font-extrabold text-[#181816] leading-tight">
                          Select Payment
                        </h2>
                        <p className="text-xs text-[#6E6C64] mt-0.5">
                          Choose how you want to settle this booking
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setBookingStep('details')}
                        className="text-xs font-bold text-[#008C76] hover:underline cursor-pointer shrink-0"
                      >
                        Edit details
                      </button>
                    </div>

                    {/* Compact Booking Summary Pill */}
                    <div className="p-3.5 rounded-2xl bg-[#F4F3EE] border border-[#E9E7E0] flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-[15px] font-bold text-[#181816] truncate">
                          {guestName.trim() || 'Guest'}
                        </div>
                        <div className="text-xs text-[#6E6C64] tabular-nums truncate mt-0.5">
                          {bookingDate} · {bookingCalc.lines.length} item
                          {bookingCalc.lines.length === 1 ? '' : 's'} · {bookingCalc.totalPax} pax
                        </div>
                      </div>
                      <div className="text-right shrink-0 tabular-nums">
                        <div className="text-[10px] font-semibold uppercase tracking-wider text-[#6E6C64]">
                          Total
                        </div>
                        <div className="text-[15px] font-extrabold text-[#181816]">
                          {formatIDR(bookingCalc.netPayableTotal)}
                        </div>
                      </div>
                    </div>

                    {/* Payment Option Cards with Icons */}
                    <div className="space-y-2.5" role="radiogroup" aria-label="Payment method">
                      {(() => {
                        const creditLimit = Number(agentProfile?.creditLimitIDR || 0);
                        const overCreditLimit =
                          creditLimit > 0 &&
                          summaryStats.outstandingBalance + bookingCalc.netPayableTotal > creditLimit;

                        const paymentOptions: Array<{
                          value: string;
                          title: string;
                          subtitle: string;
                          badge?: string;
                          badgeTone?: 'teal' | 'amber' | 'stone';
                          Icon: React.ComponentType<{ className?: string }>;
                        }> = [
                          {
                            value: 'Agent Credit Invoice',
                            title: 'Agent Credit Invoice',
                            subtitle: 'Net terms invoice · Pay later via Invoices',
                            badge:
                              creditLimit > 0
                                ? overCreditLimit
                                  ? 'Exceeds credit limit'
                                  : `${formatIDR(summaryStats.creditAvailable)} available`
                                : 'Net terms',
                            badgeTone: overCreditLimit ? 'amber' : 'teal',
                            Icon: Receipt,
                          },
                          {
                            value: 'Prepaid Bank Transfer',
                            title: 'Prepaid Bank Transfer',
                            subtitle: company.bankName
                              ? `Transfer to ${company.bankName} · Upload proof`
                              : 'Transfer before trip · Upload payment proof',
                            badge: 'Instant booking',
                            badgeTone: 'stone',
                            Icon: Landmark,
                          },
                          {
                            value: 'Deposit + Balance Invoice',
                            title: 'Deposit + Balance Invoice',
                            subtitle: 'Settle partial deposit now · Balance on invoice',
                            badge:
                              creditLimit > 0 && overCreditLimit
                                ? 'Exceeds credit limit'
                                : 'Split payment',
                            badgeTone: creditLimit > 0 && overCreditLimit ? 'amber' : 'stone',
                            Icon: Wallet,
                          },
                        ];

                        return paymentOptions.map((opt) => {
                          const isSelected = bookingPaymentChoice === opt.value;
                          const Icon = opt.Icon;
                          return (
                            <button
                              key={opt.value}
                              type="button"
                              role="radio"
                              aria-checked={isSelected}
                              onClick={() => setBookingPaymentChoice(opt.value)}
                              className={`w-full p-3.5 sm:p-4 rounded-2xl border-2 text-left flex items-start gap-3.5 transition-all cursor-pointer ${
                                isSelected
                                  ? 'border-[#181816] bg-[#F4F3EE] shadow-[0_4px_16px_rgba(24,24,22,0.06)]'
                                  : 'border-[#E9E7E0] bg-white hover:border-[#CCC8BC] hover:bg-[#FAF9F6]'
                              }`}
                            >
                              <div
                                className={`w-12 h-12 rounded-2xl flex items-center justify-center shrink-0 transition-colors ${
                                  isSelected
                                    ? 'bg-[#181816] text-white'
                                    : 'bg-[#EFECE6] text-[#181816]'
                                }`}
                              >
                                <Icon className="w-5 h-5" />
                              </div>
                              <div className="flex-1 min-w-0">
                                <div className="flex items-center justify-between gap-2">
                                  <span className="text-[15px] font-bold text-[#181816] leading-snug">
                                    {opt.title}
                                  </span>
                                  <span
                                    className={`w-5 h-5 rounded-full border-2 flex items-center justify-center shrink-0 transition-colors ${
                                      isSelected
                                        ? 'border-[#00A88F] bg-[#00A88F] text-white'
                                        : 'border-[#C9C5B9] bg-white'
                                    }`}
                                  >
                                    {isSelected && <Check className="w-3 h-3 stroke-[3]" />}
                                  </span>
                                </div>
                                <p className="text-xs text-[#6E6C64] mt-0.5 leading-snug">
                                  {opt.subtitle}
                                </p>
                                {opt.badge && (
                                  <span
                                    className={`inline-block mt-2 text-[11px] font-bold tabular-nums px-2 py-0.5 rounded-full ${
                                      opt.badgeTone === 'teal'
                                        ? 'bg-[#E6F7F4] text-[#008C76]'
                                        : opt.badgeTone === 'amber'
                                        ? 'bg-[#E6F7F4] text-[#008C76]'
                                        : 'bg-[#EFECE6] text-[#57554E]'
                                    }`}
                                  >
                                    {opt.badge}
                                  </span>
                                )}
                              </div>
                            </button>
                          );
                        });
                      })()}
                    </div>

                    {/* Price Summary */}
                    <div className="p-3.5 rounded-2xl bg-[#F4F3EE] border border-[#E9E7E0] space-y-1.5 text-xs tabular-nums">
                      {bookingCalc.pricingBasis === 'net_rate' ? (
                        <>
                          <div className="flex justify-between text-[#6E6C64]">
                            <span>Published Ref ({bookingCalc.totalPax} pax)</span>
                            <span className="line-through">
                              {formatIDR(bookingCalc.publishedRefTotal)}
                            </span>
                          </div>
                          <div className="flex justify-between text-[#008C76] font-semibold">
                            <span>Agency Margin</span>
                            <span>{formatIDR(bookingCalc.agencyMarginTotal)}</span>
                          </div>
                        </>
                      ) : (
                        <>
                          <div className="flex justify-between text-[#57554E]">
                            <span>Gross ({bookingCalc.totalPax} pax)</span>
                            <span>{formatIDR(bookingCalc.grossTotal)}</span>
                          </div>
                          <div className="flex justify-between text-[#008C76] font-semibold">
                            <span>Commission ({bookingCalc.commissionPct}%)</span>
                            <span>- {formatIDR(bookingCalc.commissionTotal)}</span>
                          </div>
                        </>
                      )}
                      <div className="pt-1.5 border-t border-[#E9E7E0] flex justify-between items-baseline">
                        <span className="font-bold text-[#181816]">Net Payable</span>
                        <span className="text-lg font-extrabold text-[#181816]">
                          {formatIDR(bookingCalc.netPayableTotal)}
                        </span>
                      </div>
                    </div>

                    {/* Desktop Back & Confirm Buttons */}
                    <div className="hidden lg:flex items-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => setBookingStep('details')}
                        className="min-h-[52px] px-5 rounded-full border border-[#E9E7E0] bg-white hover:bg-[#EFECE6] text-[#181816] text-sm font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer shrink-0"
                      >
                        <ArrowLeft className="w-4 h-4" />
                        <span>Back</span>
                      </button>
                      <button
                        type="submit"
                        disabled={submittingBooking || bookingCalc.lines.length === 0}
                        className="flex-1 min-h-[52px] rounded-full bg-[#181816] hover:bg-[#2A2A27] text-white text-[15px] font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
                      >
                        {submittingBooking ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <>
                            <span>Confirm Booking</span>
                            <ArrowRight className="w-4 h-4 text-[#00A88F]" />
                          </>
                        )}
                      </button>
                    </div>
                  </>
                )}
              </form>

              {/* Single Floating Mobile Step Action Bar */}
              {bookingCalc.lines.length > 0 && (
                <div className="lg:hidden fixed bottom-[calc(5.25rem+env(safe-area-inset-bottom))] inset-x-4 z-30 flex justify-center">
                  {bookingStep === 'details' ? (
                    <button
                      type="button"
                      onClick={goToPaymentStep}
                      className="w-full max-w-[390px] min-h-[54px] px-5 rounded-full bg-[#181816] hover:bg-[#2A2A27] active:scale-[0.99] text-white shadow-[0_12px_32px_rgba(24,24,22,0.28)] flex items-center justify-between gap-3 text-[13px] font-semibold cursor-pointer tabular-nums transition-all"
                    >
                      <span className="text-white/80">
                        {bookingCalc.lines.length} item{bookingCalc.lines.length === 1 ? '' : 's'} ·{' '}
                        {bookingCalc.totalPax} pax
                      </span>
                      <span className="inline-flex items-center gap-1.5 font-extrabold text-[15px] text-white">
                        <span>Select Payment</span>
                        <ArrowRight className="w-4 h-4 text-[#00A88F]" />
                      </span>
                    </button>
                  ) : (
                    <div className="w-full max-w-[390px] flex items-center gap-2">
                      <button
                        type="button"
                        disabled={submittingBooking}
                        onClick={() => {
                          setBookingStep('details');
                          window.scrollTo({ top: 0, behavior: 'smooth' });
                        }}
                        aria-label="Back to booking details"
                        className="w-[54px] h-[54px] rounded-full bg-white border border-[#E9E7E0] text-[#181816] shadow-[0_8px_24px_rgba(24,24,22,0.14)] flex items-center justify-center shrink-0 cursor-pointer active:scale-95 transition-transform disabled:opacity-60"
                      >
                        <ArrowLeft className="w-5 h-5" />
                      </button>
                      <button
                        type="button"
                        disabled={submittingBooking}
                        onClick={() => {
                          const formEl = document.getElementById(
                            'agent-booking-checkout'
                          ) as HTMLFormElement | null;
                          formEl?.requestSubmit();
                        }}
                        className="flex-1 min-h-[54px] px-5 rounded-full bg-[#181816] hover:bg-[#2A2A27] active:scale-[0.99] text-white shadow-[0_12px_32px_rgba(24,24,22,0.28)] flex items-center justify-center gap-2 font-extrabold text-[15px] cursor-pointer tabular-nums transition-all disabled:opacity-60"
                      >
                        {submittingBooking ? (
                          <>
                            <Loader2 className="w-4 h-4 animate-spin" />
                            <span>Confirming...</span>
                          </>
                        ) : (
                          <>
                            <span>Confirm · {formatIDR(bookingCalc.netPayableTotal)}</span>
                            <ArrowRight className="w-4 h-4 text-[#00A88F]" />
                          </>
                        )}
                      </button>
                    </div>
                  )}
                </div>
              )}
              </div>
            </div>
          )}

          {/* =============================================================== */}
          {/* TAB 3: BOOKINGS TRACKER (COMPACT VIEW)                          */}
          {/* =============================================================== */}
          {activeTab === 'bookings' && (
            <div className="space-y-3 sm:space-y-4">
              <div className="bg-white border border-[#E9E7E0] rounded-[24px] shadow-[0_2px_12px_rgba(24,24,22,0.03)] p-3 sm:p-3.5 space-y-2.5">
                <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                  <div className="relative flex-1">
                    <Search className="w-4 h-4 text-[#929086] absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={bookingSearch}
                      onChange={(e) => setBookingSearch(e.target.value)}
                      placeholder="Search guest, product, or #code..."
                      className="w-full min-h-[40px] pl-9 pr-3 text-xs sm:text-sm bg-[#F4F3EE] border border-[#E9E7E0] rounded-xl focus:bg-white focus:border-[#181816] outline-none"
                    />
                  </div>
                  <div className="flex items-center gap-2">
                    <select
                      aria-label="Filter bookings by date"
                      value={bookingDatePreset}
                      onChange={(e) => setBookingDatePreset(e.target.value as DatePreset)}
                      className="min-h-[40px] px-3 text-xs font-semibold bg-[#F4F3EE] border border-[#E9E7E0] rounded-xl text-[#181816] outline-none focus:border-[#181816] cursor-pointer"
                    >
                      {DATE_PRESET_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                    <select
                      aria-label="Filter bookings by payment status"
                      value={bookingPaymentFilter}
                      onChange={(e) =>
                        setBookingPaymentFilter(e.target.value as 'all' | 'unpaid' | 'paid')
                      }
                      className="min-h-[40px] px-3 text-xs font-semibold bg-[#F4F3EE] border border-[#E9E7E0] rounded-xl text-[#181816] outline-none focus:border-[#181816] cursor-pointer"
                    >
                      <option value="all">All pay</option>
                      <option value="unpaid">Unpaid</option>
                      <option value="paid">Paid</option>
                    </select>
                  </div>
                </div>

                {bookingDatePreset === 'custom' && (
                  <div className="max-w-xs">
                    <ModernDatePicker
                      value={bookingCustomDate}
                      onChange={setBookingCustomDate}
                      placeholder="Pick booking date"
                      ariaLabel="Pick booking date"
                    />
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1 p-1 bg-[#EFECE6] rounded-full overflow-x-auto">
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
                        className={`px-3 py-1.5 rounded-full text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors ${
                          bookingStatusFilter === f.id
                            ? 'bg-[#181816] text-white shadow-xs'
                            : 'text-[#6E6C64] hover:text-[#181816]'
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                  {(bookingSearch ||
                    bookingStatusFilter !== 'all' ||
                    bookingPaymentFilter !== 'all' ||
                    bookingDatePreset !== 'all') && (
                    <button
                      type="button"
                      onClick={() => {
                        setBookingSearch('');
                        setBookingStatusFilter('all');
                        setBookingPaymentFilter('all');
                        setBookingDatePreset('all');
                      }}
                      className="text-xs font-bold text-[#008C76] hover:underline cursor-pointer px-1"
                    >
                      Clear filters
                    </button>
                  )}
                </div>
              </div>

              <div className="bg-white border border-[#E9E7E0] rounded-[24px] shadow-[0_2px_12px_rgba(24,24,22,0.03)] overflow-hidden">
                {filteredBookings.length === 0 ? (
                  <div className="p-8 text-center text-xs sm:text-sm text-[#6E6C64]">
                    No bookings found.
                  </div>
                ) : (
                  <div className="divide-y divide-[#EFECE6]">
                    {/* Compact Desktop Header Row */}
                    <div className="hidden md:grid md:grid-cols-12 gap-3 px-4 py-2.5 bg-[#F4F3EE] text-[10px] font-semibold uppercase tracking-wider text-[#6E6C64]">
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
                          className="px-3.5 sm:px-4 py-2.5 hover:bg-[#F4F3EE] active:bg-slate-50 cursor-pointer transition-colors"
                        >
                          {/* Compact Mobile 2-Line Row */}
                          <div className="md:hidden space-y-0.5">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[15px] font-bold text-[#181816] truncate">
                                {b.customerData?.fullName || 'Guest'}
                              </span>
                              <span className="text-[15px] font-extrabold text-[#181816] tabular-nums shrink-0">
                                {formatIDR(inv.billableTotal)}
                              </span>
                            </div>
                            <div className="flex items-center justify-between gap-2 text-[11px] tabular-nums">
                              <span className="text-[#6E6C64] truncate">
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
                              <div className="text-xs font-semibold text-[#181816]">
                                {b.date || '—'}
                              </div>
                              <div className="text-[11px] text-[#6E6C64]">
                                #{b.id.slice(-6).toUpperCase()}
                              </div>
                            </div>

                            <div className="col-span-3 min-w-0">
                              <div className="text-xs font-semibold text-[#181816] truncate">
                                {b.customerData?.fullName || 'Guest'}
                              </div>
                            </div>

                            <div className="col-span-4 min-w-0">
                              <div className="text-xs text-[#57554E] truncate tabular-nums">
                                {productLabel} · {pax} pax
                              </div>
                            </div>

                            <div className="col-span-2 text-right tabular-nums leading-tight">
                              <div className="text-xs font-bold text-[#181816]">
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
                                className="min-w-[32px] min-h-[32px] rounded-lg border border-[#E9E7E0] bg-white hover:bg-[#E6F7F4] hover:border-[#A8E4DA] text-[#008C76] flex items-center justify-center cursor-pointer"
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
                <div className="bg-white border border-[#E9E7E0] rounded-[24px] shadow-[0_2px_12px_rgba(24,24,22,0.03)] p-3.5 sm:p-5 min-w-0">
                  <div className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-[#6E6C64] truncate">
                    Contract Basis
                  </div>
                  <div className="text-sm sm:text-base font-bold text-[#008C76] mt-1 leading-tight">
                    {agentProfile.contractMode === 'net_rate'
                      ? 'Net Rate'
                      : 'Commission'}
                  </div>
                  <div className="text-[11px] sm:text-xs text-[#6E6C64] mt-0.5 leading-snug">
                    {agentProfile.contractMode === 'net_rate'
                      ? 'Wholesale net rates'
                      : `${agentProfile.commissionRatePct}% booking comm.`}
                  </div>
                </div>
                <div className="bg-white border border-[#E9E7E0] rounded-[24px] shadow-[0_2px_12px_rgba(24,24,22,0.03)] p-3.5 sm:p-5 min-w-0">
                  <div className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-[#6E6C64] truncate">
                    On-Site Comm.
                  </div>
                  <div className="text-sm sm:text-base font-bold text-[#181816] mt-1 leading-tight">
                    {agentProfile.onSiteCommissionRatePct}%
                  </div>
                  <div className="text-[11px] sm:text-xs text-[#6E6C64] mt-0.5 leading-snug">
                    Auto-credited on POS add-ons
                  </div>
                </div>
                <div className="bg-white border border-[#E9E7E0] rounded-[24px] shadow-[0_2px_12px_rgba(24,24,22,0.03)] p-3.5 sm:p-5 min-w-0">
                  <div className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-[#6E6C64] truncate">
                    Payment Terms
                  </div>
                  <div className="text-sm sm:text-base font-bold text-[#181816] mt-1 leading-tight capitalize">
                    {agentProfile.paymentMode.replace('_', ' ')}
                  </div>
                  <div className="text-[11px] sm:text-xs text-[#6E6C64] mt-0.5 leading-snug truncate">
                    Channel: {agentProfile.channelType}
                  </div>
                </div>
                <div className="bg-white border border-[#E9E7E0] rounded-[24px] shadow-[0_2px_12px_rgba(24,24,22,0.03)] p-3.5 sm:p-5 min-w-0">
                  <div className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-[#6E6C64] truncate">
                    Credit Limit
                  </div>
                  <div className="text-sm sm:text-base font-bold text-[#181816] mt-1 leading-tight truncate">
                    {agentProfile.creditLimitIDR > 0
                      ? formatIDR(agentProfile.creditLimitIDR)
                      : 'Prepaid'}
                  </div>
                  <div className="text-[11px] sm:text-xs text-[#6E6C64] mt-0.5 leading-snug truncate">
                    {agentProfile.creditLimitIDR > 0
                      ? `Avail: ${formatIDR(summaryStats.creditAvailable)}`
                      : 'Via bank transfer'}
                  </div>
                </div>
              </div>

              {/* Search, Category Filter & CSV Export */}
              <div className="bg-white border border-[#E9E7E0] rounded-[24px] shadow-[0_2px_12px_rgba(24,24,22,0.03)] p-4 flex flex-col md:flex-row md:items-center justify-between gap-3">
                <div className="flex flex-col sm:flex-row gap-2.5 flex-1">
                  <div className="relative flex-1 max-w-sm">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={rateSearch}
                      onChange={(e) => setRateSearch(e.target.value)}
                      placeholder="Search product or SKU..."
                      className="w-full min-h-[40px] pl-9 pr-3 text-xs bg-[#F4F3EE] border border-[#E9E7E0] rounded-xl focus:bg-white focus:border-[#181816] outline-none"
                    />
                  </div>
                  <div className="flex items-center gap-1 p-1 bg-[#EFECE6] rounded-xl overflow-x-auto">
                    <button
                      type="button"
                      onClick={() => setRateCategoryFilter('all')}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer whitespace-nowrap ${
                        rateCategoryFilter === 'all'
                          ? 'bg-white text-[#181816] shadow-xs'
                          : 'text-[#6E6C64]'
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
                            ? 'bg-white text-[#181816] shadow-xs'
                            : 'text-[#6E6C64]'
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
                  className="min-h-[40px] px-3.5 rounded-xl border border-[#E9E7E0] bg-white hover:bg-[#F4F3EE] text-xs font-semibold text-[#181816] inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Download className="w-3.5 h-3.5 text-[#008C76]" />
                  <span>Export Rate Sheet CSV</span>
                </button>
              </div>

              {/* Rate Sheet Table */}
              <div className="bg-white border border-[#E9E7E0] rounded-[24px] shadow-[0_2px_12px_rgba(24,24,22,0.03)] overflow-hidden">
                <div className="hidden md:grid md:grid-cols-12 gap-3 px-5 py-3 bg-[#F4F3EE] text-[11px] font-semibold uppercase tracking-wider text-[#6E6C64]">
                  <div className="col-span-4">Product / SKU</div>
                  <div className="col-span-2 text-right">Published Rate</div>
                  <div className="col-span-2 text-right">Contract Term</div>
                  <div className="col-span-2 text-right">Net Payable</div>
                  <div className="col-span-2 text-right">Action</div>
                </div>
                <div className="divide-y divide-[#EFECE6]">
                  {filteredRates.map((item) => (
                    <div
                      key={item.id}
                      className="px-4 sm:px-5 py-3.5 hover:bg-[#F4F3EE] grid grid-cols-1 md:grid-cols-12 gap-2.5 md:gap-3 items-center transition-colors"
                    >
                      <div className="md:col-span-4 min-w-0">
                        <div className="text-sm font-semibold text-[#181816] truncate">
                          {item.name}
                        </div>
                        <div className="text-[11px] sm:text-xs text-[#6E6C64] tabular-nums truncate">
                          {CATEGORY_LABELS[item.categoryKey]} · {item.sku} · {item.unitLabel}
                          {item.hasCustomOverride ? ' · Custom' : ''}
                        </div>
                      </div>

                      {/* Compact 2-column pricing summary on mobile */}
                      <div className="grid grid-cols-2 gap-2 md:contents">
                        <div className="md:col-span-2 md:text-right text-xs text-[#57554E] tabular-nums">
                          <span className="md:hidden block text-[10px] uppercase tracking-wider text-[#6E6C64]">
                            Published
                          </span>
                          {formatIDR(item.publishedPrice)}
                        </div>

                        <div className="md:col-span-2 md:text-right text-xs font-semibold text-[#008C76] tabular-nums">
                          <span className="md:hidden block text-[10px] uppercase tracking-wider text-[#6E6C64] font-semibold">
                            Contract Term
                          </span>
                          {item.pricingBasis === 'net_rate'
                            ? `Margin ${formatIDR(item.agencyMarginPerAdultIDR)}`
                            : `${item.commissionPct}% (${formatIDR(item.commissionAmountIDR)})`}
                        </div>
                      </div>

                      <div className="flex items-center justify-between md:contents pt-1 md:pt-0">
                        <div className="md:col-span-2 md:text-right text-sm font-bold text-[#181816] tabular-nums">
                          <span className="md:hidden block text-[10px] font-semibold uppercase tracking-wider text-[#6E6C64]">
                            Net Payable
                          </span>
                          {formatIDR(item.payablePerAdultIDR)}
                        </div>

                        <div className="md:col-span-2 flex md:justify-end">
                          <button
                            type="button"
                            onClick={() => openBookingWithProduct(item.id)}
                            className="min-h-[40px] md:min-h-[34px] px-4 md:px-3 rounded-lg bg-[#181816] hover:bg-[#2A2A27] text-white text-xs font-semibold cursor-pointer whitespace-nowrap"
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
                <div className="bg-white border border-[#E9E7E0] rounded-[24px] shadow-[0_2px_12px_rgba(24,24,22,0.03)] p-3.5 sm:p-5 min-w-0">
                  <div className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-[#6E6C64] truncate">
                    Total Commission
                  </div>
                  <div className="text-base sm:text-2xl font-bold text-[#008C76] mt-1 leading-tight truncate">
                    {formatIDR(summaryStats.totalCommissionEarned)}
                  </div>
                  <div className="text-[11px] sm:text-xs text-[#6E6C64] mt-1 truncate">
                    <span className="sm:hidden">On-site: {formatIDR(summaryStats.onSiteCommissionIDR)}</span>
                    <span className="hidden sm:inline">
                      Booking: {formatIDR(summaryStats.bookingCommissionTotal)} · On-Site:{' '}
                      {formatIDR(summaryStats.onSiteCommissionIDR)}
                    </span>
                  </div>
                </div>
                <div className="bg-white border border-[#E9E7E0] rounded-[24px] shadow-[0_2px_12px_rgba(24,24,22,0.03)] p-3.5 sm:p-5 min-w-0">
                  <div className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-[#6E6C64] truncate">
                    Pending Payout
                  </div>
                  <div className="text-base sm:text-2xl font-extrabold text-[#008C76] mt-1 leading-tight truncate">
                    {formatIDR(summaryStats.pendingPosPayoutIDR)}
                  </div>
                  <div className="text-[11px] sm:text-xs text-[#6E6C64] mt-1 truncate">
                    Awaiting transfer
                  </div>
                </div>
                <div className="col-span-2 sm:col-span-1 bg-white border border-[#E9E7E0] rounded-[24px] shadow-[0_2px_12px_rgba(24,24,22,0.03)] p-3.5 sm:p-5 min-w-0">
                  <div className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-[#6E6C64] truncate">
                    Settled Commission Payouts
                  </div>
                  <div className="text-base sm:text-2xl font-bold text-[#059669] mt-1 leading-tight truncate">
                    {formatIDR(summaryStats.settledPayoutIDR)}
                  </div>
                  <div className="text-[11px] sm:text-xs text-[#6E6C64] mt-1 truncate">
                    Disbursed to {agentProfile?.bankName || 'your registered bank'}
                  </div>
                </div>
              </div>

              {/* Filter & CSV Export */}
              <div className="bg-white border border-[#E9E7E0] rounded-[24px] shadow-[0_2px_12px_rgba(24,24,22,0.03)] p-3.5 sm:p-4 space-y-2.5">
                <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                  <div className="relative flex-1">
                    <Search className="w-4 h-4 text-[#929086] absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={txSearch}
                      onChange={(e) => setTxSearch(e.target.value)}
                      placeholder="Search guest, ref #, or description..."
                      className="w-full min-h-[40px] pl-9 pr-3 text-xs sm:text-sm bg-[#F4F3EE] border border-[#E9E7E0] rounded-xl focus:bg-white focus:border-[#181816] outline-none"
                    />
                  </div>
                  <div className="flex items-center gap-2">
                    <select
                      aria-label="Filter transactions by date"
                      value={txDatePreset}
                      onChange={(e) => setTxDatePreset(e.target.value as DatePreset)}
                      className="min-h-[40px] px-3 text-xs font-semibold bg-[#F4F3EE] border border-[#E9E7E0] rounded-xl text-[#181816] outline-none focus:border-[#181816] cursor-pointer"
                    >
                      {DATE_PRESET_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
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
                      className="min-h-[40px] px-3.5 rounded-xl border border-[#E9E7E0] bg-white hover:bg-[#F4F3EE] text-xs font-semibold text-[#181816] inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                    >
                      <FileSpreadsheet className="w-3.5 h-3.5 text-[#008C76]" />
                      <span className="hidden sm:inline">Export CSV</span>
                    </button>
                  </div>
                </div>

                {txDatePreset === 'custom' && (
                  <div className="max-w-xs">
                    <ModernDatePicker
                      value={txCustomDate}
                      onChange={setTxCustomDate}
                      placeholder="Pick date"
                      ariaLabel="Pick transaction date"
                    />
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1 p-1 bg-[#EFECE6] rounded-full overflow-x-auto">
                    {(
                      [
                        { id: 'all', label: 'All' },
                        { id: 'bookings', label: 'Bookings' },
                        { id: 'onsite', label: 'On-Site' },
                        { id: 'payouts', label: 'Payouts' },
                      ] as const
                    ).map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => setTxFilter(f.id)}
                        className={`px-3 py-1.5 rounded-full text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors ${
                          txFilter === f.id
                            ? 'bg-[#181816] text-white shadow-xs'
                            : 'text-[#6E6C64] hover:text-[#181816]'
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                  {(txSearch || txFilter !== 'all' || txDatePreset !== 'all') && (
                    <button
                      type="button"
                      onClick={() => {
                        setTxSearch('');
                        setTxFilter('all');
                        setTxDatePreset('all');
                      }}
                      className="text-xs font-bold text-[#008C76] hover:underline cursor-pointer px-1"
                    >
                      Clear filters
                    </button>
                  )}
                </div>
              </div>

              {/* Ledger List */}
              <div className="bg-white border border-[#E9E7E0] rounded-[24px] shadow-[0_2px_12px_rgba(24,24,22,0.03)] overflow-hidden">
                {transactionLedger.length === 0 ? (
                  <div className="p-10 text-center text-sm text-[#6E6C64]">
                    No transactions recorded for this filter yet.
                  </div>
                ) : (
                  <div className="divide-y divide-[#EFECE6]">
                    <div className="hidden md:grid md:grid-cols-12 gap-3 px-5 py-3 bg-[#F4F3EE] text-[11px] font-semibold uppercase tracking-wider text-[#6E6C64]">
                      <div className="col-span-2">Date / Ref</div>
                      <div className="col-span-4">Description</div>
                      <div className="col-span-2 text-right">Gross</div>
                      <div className="col-span-2 text-right">Commission</div>
                      <div className="col-span-2 text-right">Net / Status</div>
                    </div>
                    {transactionLedger.map((row) => (
                      <div
                        key={row.id}
                        className="px-5 py-3.5 hover:bg-[#F4F3EE] grid grid-cols-1 md:grid-cols-12 gap-3 items-center transition-colors"
                      >
                        <div className="md:col-span-2 tabular-nums">
                          <div className="text-xs font-bold text-[#181816]">{row.reference}</div>
                          <div className="text-xs text-[#6E6C64]">{row.date}</div>
                        </div>
                        <div className="md:col-span-4 min-w-0">
                          <div className="text-sm font-semibold text-[#181816] truncate">
                            {row.description}
                          </div>
                          <div className="text-xs text-[#6E6C64]">{row.typeLabel}</div>
                        </div>
                        <div className="md:col-span-2 md:text-right text-xs text-[#57554E] tabular-nums">
                          {row.grossIDR > 0 ? formatIDR(row.grossIDR) : '—'}
                        </div>
                        <div className="md:col-span-2 md:text-right text-xs font-semibold text-[#008C76] tabular-nums">
                          {row.commissionIDR > 0 ? formatIDR(row.commissionIDR) : '—'}
                        </div>
                        <div className="md:col-span-2 md:text-right tabular-nums">
                          <div className="text-sm font-bold text-[#181816]">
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
              {/* Pill Sub-tab Switcher & Simple Filters */}
              <div className="bg-white border border-[#E9E7E0] rounded-[24px] shadow-[0_2px_12px_rgba(24,24,22,0.03)] p-3 sm:p-3.5 space-y-2.5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                  <div className="inline-flex items-center gap-1 p-1 bg-[#EFECE6] rounded-full self-start">
                    <button
                      type="button"
                      onClick={() => setInvoiceSubTab('invoices')}
                      className={`px-3.5 py-1.5 rounded-full text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors ${
                        invoiceSubTab === 'invoices'
                          ? 'bg-[#181816] text-white shadow-xs'
                          : 'text-[#6E6C64] hover:text-[#181816]'
                      }`}
                    >
                      Invoices ({agentBookings.filter((b) => b.status !== 'cancelled').length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setInvoiceSubTab('payment-history')}
                      className={`px-3.5 py-1.5 rounded-full text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors ${
                        invoiceSubTab === 'payment-history'
                          ? 'bg-[#181816] text-white shadow-xs'
                          : 'text-[#6E6C64] hover:text-[#181816]'
                      }`}
                    >
                      Payments ({confirmedReceipts.length + agentPaymentSubmissions.length})
                    </button>
                  </div>

                  {invoiceSubTab === 'payment-history' && (
                    <button
                      type="button"
                      onClick={() => selectTab('payment-form')}
                      className="min-h-[38px] px-4 rounded-full bg-[#181816] hover:bg-[#2A2A27] text-white text-xs font-semibold cursor-pointer whitespace-nowrap self-start sm:self-auto"
                    >
                      Submit New Payment
                    </button>
                  )}
                </div>

                {invoiceSubTab === 'invoices' ? (
                  <>
                    <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                      <div className="relative flex-1">
                        <Search className="w-4 h-4 text-[#929086] absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          value={invoiceSearch}
                          onChange={(e) => setInvoiceSearch(e.target.value)}
                          placeholder="Search invoice #, guest, or product..."
                          className="w-full min-h-[40px] pl-9 pr-3 text-xs sm:text-sm bg-[#F4F3EE] border border-[#E9E7E0] rounded-xl focus:bg-white focus:border-[#181816] outline-none"
                        />
                      </div>
                      <select
                        aria-label="Filter invoices by date"
                        value={invoiceDatePreset}
                        onChange={(e) => setInvoiceDatePreset(e.target.value as DatePreset)}
                        className="min-h-[40px] px-3 text-xs font-semibold bg-[#F4F3EE] border border-[#E9E7E0] rounded-xl text-[#181816] outline-none focus:border-[#181816] cursor-pointer"
                      >
                        {DATE_PRESET_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    {invoiceDatePreset === 'custom' && (
                      <div className="max-w-xs">
                        <ModernDatePicker
                          value={invoiceCustomDate}
                          onChange={setInvoiceCustomDate}
                          placeholder="Pick invoice date"
                          ariaLabel="Pick invoice date"
                        />
                      </div>
                    )}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="inline-flex items-center gap-1 p-1 bg-[#EFECE6] rounded-full">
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
                                ? 'bg-[#181816] text-white shadow-xs'
                                : 'text-[#6E6C64] hover:text-[#181816]'
                            }`}
                          >
                            {f.label}
                          </button>
                        ))}
                      </div>
                      {(invoiceSearch || invoiceStatusFilter !== 'all' || invoiceDatePreset !== 'all') && (
                        <button
                          type="button"
                          onClick={() => {
                            setInvoiceSearch('');
                            setInvoiceStatusFilter('all');
                            setInvoiceDatePreset('all');
                          }}
                          className="text-xs font-bold text-[#008C76] hover:underline cursor-pointer px-1"
                        >
                          Clear filters
                        </button>
                      )}
                    </div>
                  </>
                ) : (
                  <>
                    <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                      <div className="relative flex-1">
                        <Search className="w-4 h-4 text-[#929086] absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          value={paymentSearch}
                          onChange={(e) => setPaymentSearch(e.target.value)}
                          placeholder="Search ref #, sender, bank, or invoice..."
                          className="w-full min-h-[40px] pl-9 pr-3 text-xs sm:text-sm bg-[#F4F3EE] border border-[#E9E7E0] rounded-xl focus:bg-white focus:border-[#181816] outline-none"
                        />
                      </div>
                      <select
                        aria-label="Filter payments by date"
                        value={paymentDatePreset}
                        onChange={(e) => setPaymentDatePreset(e.target.value as DatePreset)}
                        className="min-h-[40px] px-3 text-xs font-semibold bg-[#F4F3EE] border border-[#E9E7E0] rounded-xl text-[#181816] outline-none focus:border-[#181816] cursor-pointer"
                      >
                        {DATE_PRESET_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    {paymentDatePreset === 'custom' && (
                      <div className="max-w-xs">
                        <ModernDatePicker
                          value={paymentCustomDate}
                          onChange={setPaymentCustomDate}
                          placeholder="Pick payment date"
                          ariaLabel="Pick payment date"
                        />
                      </div>
                    )}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="inline-flex items-center gap-1 p-1 bg-[#EFECE6] rounded-full overflow-x-auto">
                        {(
                          [
                            { id: 'all', label: 'All' },
                            { id: 'pending', label: 'Pending' },
                            { id: 'verified', label: 'Verified' },
                            { id: 'rejected', label: 'Rejected' },
                          ] as const
                        ).map((f) => (
                          <button
                            key={f.id}
                            type="button"
                            onClick={() => setPaymentStatusFilter(f.id)}
                            className={`px-3 py-1.5 rounded-full text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors ${
                              paymentStatusFilter === f.id
                                ? 'bg-[#181816] text-white shadow-xs'
                                : 'text-[#6E6C64] hover:text-[#181816]'
                            }`}
                          >
                            {f.label}
                          </button>
                        ))}
                      </div>
                      {(paymentSearch || paymentStatusFilter !== 'all' || paymentDatePreset !== 'all') && (
                        <button
                          type="button"
                          onClick={() => {
                            setPaymentSearch('');
                            setPaymentStatusFilter('all');
                            setPaymentDatePreset('all');
                          }}
                          className="text-xs font-bold text-[#008C76] hover:underline cursor-pointer px-1"
                        >
                          Clear filters
                        </button>
                      )}
                    </div>
                  </>
                )}
              </div>

              {invoiceSubTab === 'invoices' ? (
                <div className="bg-white border border-[#E9E7E0] rounded-[24px] shadow-[0_2px_12px_rgba(24,24,22,0.03)] overflow-hidden">
                  {filteredInvoices.length === 0 ? (
                    <div className="p-8 text-center text-xs sm:text-sm text-[#6E6C64]">
                      No invoices match this filter.
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full border-collapse text-left">
                        <thead>
                          <tr className="bg-[#F4F3EE] border-b border-[#E9E7E0] text-[10px] font-semibold uppercase tracking-wider text-[#6E6C64]">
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
                        <tbody className="divide-y divide-[#EFECE6] text-xs tabular-nums">
                          {filteredInvoices.map(({ booking, summary }) => (
                            <tr
                              key={booking.id}
                              onClick={() => setInvoiceModalBooking(booking)}
                              className="hover:bg-[#F4F3EE] transition-colors cursor-pointer"
                            >
                              <td className="py-2.5 pl-4 pr-2 whitespace-nowrap align-middle">
                                <div className="font-semibold text-[#181816]">
                                  {summary.invoiceNumber}
                                </div>
                                <div className="text-[11px] text-[#6E6C64]">
                                  Due {summary.invoiceDueDate}
                                </div>
                              </td>
                              <td className="py-2.5 px-2 max-w-[180px] align-middle">
                                <div className="font-semibold text-[#181816] truncate">
                                  {booking.customerData?.fullName || 'Guest'}
                                </div>
                                <div className="text-[11px] text-[#6E6C64] truncate">
                                  {booking.tourTitle || booking.packageName} · {summary.totalPax}p
                                </div>
                              </td>
                              <td className="py-2.5 px-2 text-right whitespace-nowrap align-middle hidden sm:table-cell">
                                <div className="font-semibold text-[#181816]">
                                  {formatIDR(summary.billableTotal)}
                                </div>
                                {summary.comm > 0 && (
                                  <div className="text-[10px] text-[#008C76]">
                                    -{formatIDR(summary.comm)}
                                  </div>
                                )}
                              </td>
                              <td className="py-2.5 px-2 text-right whitespace-nowrap align-middle hidden md:table-cell text-[#57554E]">
                                {formatIDR(summary.paidAmount)}
                              </td>
                              <td className="py-2.5 px-2 text-right whitespace-nowrap align-middle">
                                <span
                                  className={`font-extrabold ${
                                    summary.balanceDue > 0 ? 'text-[#181816]' : 'text-[#008C76]'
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
                                    className="min-w-[30px] min-h-[30px] px-2 rounded-lg border border-[#E9E7E0] bg-white hover:bg-slate-50 text-[#181816] inline-flex items-center justify-center gap-1 cursor-pointer"
                                  >
                                    <Printer className="w-3.5 h-3.5 text-[#6E6C64]" />
                                    <span className="hidden lg:inline font-semibold">View</span>
                                  </button>
                                  {summary.balanceDue > 0 && booking.paymentStatus !== 'paid' && (() => {
                                    const existing = activeSubmissionForBooking(booking);
                                    if (existing) {
                                      return (
                                        <span
                                          title={`Already submitted (${existing.referenceCode})`}
                                          className="min-h-[30px] px-2.5 rounded-full bg-[#E6F7F4] border border-[#A8E4DA] text-[#008C76] text-[11px] font-bold inline-flex items-center whitespace-nowrap"
                                        >
                                          {existing.status === 'verified' ? 'Paid' : 'Pending'}
                                        </span>
                                      );
                                    }
                                    return (
                                      <button
                                        type="button"
                                        onClick={() => openPayFormForBooking(booking)}
                                        className="min-h-[30px] px-2.5 rounded-full bg-[#181816] hover:bg-[#2A2A27] text-white font-bold cursor-pointer"
                                      >
                                        Pay
                                      </button>
                                    );
                                  })()}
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
                  <div className="bg-white border border-[#E9E7E0] rounded-[24px] shadow-[0_2px_12px_rgba(24,24,22,0.03)] overflow-hidden">
                    <div className="px-5 py-4 border-b border-[#E9E7E0]">
                      <h3 className="text-sm font-bold text-[#181816]">
                        Submitted Payment Confirmations
                      </h3>
                      <p className="text-xs text-[#6E6C64]">
                        Bank transfers &amp; receipts submitted via your Payment Form
                      </p>
                    </div>
                    {filteredPaymentSubmissions.length === 0 ? (
                      <div className="p-8 text-center text-xs text-[#6E6C64]">
                        No payment confirmations match this filter.
                      </div>
                    ) : (
                      <div className="divide-y divide-[#EFECE6]">
                        {filteredPaymentSubmissions.map((sub) => (
                          <div
                            key={sub.id}
                            className="px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                          >
                            <div className="space-y-1 min-w-0">
                              <div className="flex flex-wrap items-center gap-2 text-xs">
                                <span className="font-bold text-[#181816] tabular-nums">
                                  {sub.referenceCode}
                                </span>
                                <span aria-hidden="true">·</span>
                                <span className="text-[#6E6C64] tabular-nums">{sub.transferDate}</span>
                                <span aria-hidden="true">·</span>
                                <span className="text-[#57554E]">{sub.paymentMethod}</span>
                              </div>
                              <div className="text-xs text-[#6E6C64]">
                                Sender: {sub.senderAccountName} ({sub.senderBank}) · Ref:{' '}
                                <span className="font-mono text-[#181816]">
                                  {sub.transferReference}
                                </span>
                              </div>
                              {sub.invoiceNumbers?.length > 0 && (
                                <div className="text-[11px] text-[#008C76] tabular-nums">
                                  Invoices: {sub.invoiceNumbers.join(', ')}
                                </div>
                              )}
                              {sub.notes && (
                                <div className="text-[11px] text-[#6E6C64]">{sub.notes}</div>
                              )}
                            </div>
                            <div className="sm:text-right shrink-0 tabular-nums space-y-1">
                              <div className="text-sm font-bold text-[#181816]">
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
                                  className="inline-block text-[11px] font-semibold text-[#008C76] hover:underline"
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
                  <div className="bg-white border border-[#E9E7E0] rounded-[24px] shadow-[0_2px_12px_rgba(24,24,22,0.03)] overflow-hidden">
                    <div className="px-5 py-4 border-b border-[#E9E7E0]">
                      <h3 className="text-sm font-bold text-[#181816]">
                        Verified Payment Receipts
                      </h3>
                      <p className="text-xs text-[#6E6C64]">
                        Official receipts posted by Caspla Accounting
                      </p>
                    </div>
                    {filteredConfirmedReceipts.length === 0 ? (
                      <div className="p-8 text-center text-xs text-[#6E6C64]">
                        No verified receipts match this filter.
                      </div>
                    ) : (
                      <div className="divide-y divide-[#EFECE6]">
                        {filteredConfirmedReceipts.map((rc) => (
                          <div
                            key={rc.id}
                            className="px-5 py-3.5 flex items-center justify-between gap-3"
                          >
                            <div className="min-w-0">
                              <div className="text-sm font-semibold text-[#181816] tabular-nums">
                                {rc.docNumber} · Ref {rc.referenceDocNo || '—'}
                              </div>
                              <div className="text-xs text-[#6E6C64] truncate">
                                {rc.date} · {rc.itemSummary}
                              </div>
                            </div>
                            <div className="text-right shrink-0 tabular-nums">
                              <div className="text-sm font-bold text-emerald-700">
                                {formatIDR(Number(rc.totalIDR || rc.total || 0))}
                              </div>
                              <div className="text-[11px] text-[#6E6C64]">Posted Receipt</div>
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
                <div className="bg-white border border-[#E9E7E0] rounded-[24px] shadow-[0_2px_12px_rgba(24,24,22,0.03)] p-5 space-y-4">
                  <div className="flex items-center gap-2.5">
                    <Landmark className="w-5 h-5 text-[#008C76]" />
                    <div>
                      <h2 className="text-sm font-bold text-[#181816]">
                        Official Bank Account Details
                      </h2>
                      <p className="text-xs text-[#6E6C64]">
                        Transfer invoice settlement to Caspla Bali Group
                      </p>
                    </div>
                  </div>

                  <div className="p-4 rounded-xl bg-[#F4F3EE] border border-[#E9E7E0] space-y-2 text-xs">
                    <div className="flex justify-between gap-2">
                      <span className="text-[#6E6C64]">Bank Name</span>
                      <span className="font-semibold text-[#181816]">
                        {company.bankName || 'Bank Central Asia (BCA)'}
                      </span>
                    </div>
                    <div className="flex justify-between items-center gap-2">
                      <span className="text-[#6E6C64]">Account Number</span>
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono font-bold text-[#181816] tabular-nums">
                          {company.bankAccountNumber || 'Contact Accounting'}
                        </span>
                        {company.bankAccountNumber && (
                          <button
                            type="button"
                            onClick={handleCopyCompanyBank}
                            className="p-1 rounded hover:bg-slate-200 text-[#008C76] cursor-pointer"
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
                      <span className="text-[#6E6C64]">Account Holder</span>
                      <span className="font-semibold text-[#181816]">
                        {company.bankAccountHolder || company.companyLegalName}
                      </span>
                    </div>
                    {company.swiftCode && (
                      <div className="flex justify-between gap-2">
                        <span className="text-[#6E6C64]">SWIFT Code</span>
                        <span className="font-mono font-semibold text-[#181816]">
                          {company.swiftCode}
                        </span>
                      </div>
                    )}
                  </div>
                </div>

                {/* Select Invoices to Pay */}
                <div className="bg-white border border-[#E9E7E0] rounded-[24px] shadow-[0_2px_12px_rgba(24,24,22,0.03)] overflow-hidden">
                  <div className="px-5 py-4 border-b border-[#E9E7E0] flex items-center justify-between">
                    <div>
                      <h3 className="text-sm font-bold text-[#181816]">
                        Select Open Invoices
                      </h3>
                      <p className="text-xs text-[#6E6C64]">
                        Check one or more invoices covered by this transfer
                      </p>
                    </div>
                    {selectableUnpaidInvoices.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          if (selectedInvoiceIds.length === selectableUnpaidInvoices.length) {
                            setSelectedInvoiceIds([]);
                          } else {
                            setSelectedInvoiceIds(selectableUnpaidInvoices.map((x) => x.booking.id));
                          }
                        }}
                        className="text-xs font-bold text-[#008C76] hover:underline cursor-pointer"
                      >
                        {selectedInvoiceIds.length === selectableUnpaidInvoices.length
                          ? 'Clear'
                          : 'Select all'}
                      </button>
                    )}
                  </div>

                  {unpaidInvoices.length === 0 ? (
                    <div className="p-6 text-center text-xs text-[#6E6C64]">
                      No open invoices right now. You can still submit an advance deposit payment using the form.
                    </div>
                  ) : (
                    <div className="divide-y divide-[#EFECE6] max-h-[340px] overflow-y-auto">
                      {unpaidInvoices.map(({ booking, summary, existingSubmission }) => {
                        const isLocked = Boolean(existingSubmission);
                        const checked = !isLocked && selectedInvoiceIds.includes(booking.id);
                        return (
                          <label
                            key={booking.id}
                            className={`px-5 py-3 flex items-center justify-between gap-3 transition-colors ${
                              isLocked
                                ? 'bg-[#F4F3EE]/60 opacity-70 cursor-not-allowed'
                                : checked
                                ? 'bg-[#E6F7F4] cursor-pointer'
                                : 'hover:bg-[#F4F3EE] cursor-pointer'
                            }`}
                          >
                            <div className="flex items-center gap-3 min-w-0">
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={isLocked}
                                onChange={(e) => {
                                  if (isLocked) return;
                                  if (e.target.checked) {
                                    setSelectedInvoiceIds((prev) =>
                                      prev.includes(booking.id) ? prev : [...prev, booking.id]
                                    );
                                  } else {
                                    setSelectedInvoiceIds((prev) =>
                                      prev.filter((id) => id !== booking.id)
                                    );
                                  }
                                }}
                                className="w-4 h-4 accent-[#181816] rounded cursor-pointer disabled:cursor-not-allowed"
                              />
                              <div className="min-w-0">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="text-xs font-bold text-[#181816] tabular-nums">
                                    {summary.invoiceNumber}
                                  </span>
                                  {existingSubmission && (
                                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-[#E6F7F4] border border-[#A8E4DA] text-[#008C76] whitespace-nowrap">
                                      {existingSubmission.status === 'verified'
                                        ? 'Verified'
                                        : `Pending · ${existingSubmission.referenceCode}`}
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] text-[#6E6C64] truncate">
                                  {booking.customerData?.fullName || 'Guest'} · {booking.date}
                                </div>
                              </div>
                            </div>
                            <span className="text-xs font-bold text-[#181816] tabular-nums shrink-0">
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
                className="lg:col-span-7 bg-white border border-[#E9E7E0] rounded-[24px] shadow-[0_2px_12px_rgba(24,24,22,0.03)] p-5 sm:p-6 space-y-4"
              >
                <div className="pb-3 border-b border-[#EFECE6]">
                  <h2 className="text-base font-bold text-[#181816]">
                    Submit Payment Confirmation
                  </h2>
                  <p className="text-xs text-[#6E6C64] mt-0.5">
                    Notify Caspla Accounting immediately after completing your transfer so invoices are marked Paid.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <label className="text-xs font-semibold text-[#57554E]">
                      Amount Transferred (IDR) *
                    </label>
                    <input
                      type="text"
                      required
                      inputMode="numeric"
                      value={payAmountInput}
                      onChange={(e) => setPayAmountInput(e.target.value.replace(/[^0-9]/g, ''))}
                      placeholder="e.g. 1500000"
                      className="w-full min-h-[42px] px-3 text-sm font-bold bg-[#F4F3EE] border border-[#E9E7E0] rounded-xl focus:bg-white focus:border-[#181816] outline-none tabular-nums"
                    />
                    {Number(payAmountInput) > 0 && (
                      <div className="text-[11px] text-[#008C76] font-semibold tabular-nums">
                        {formatIDR(Number(payAmountInput))}
                      </div>
                    )}
                  </div>

                  <div className="space-y-1">
                    <label className="text-xs font-semibold text-[#57554E]">Transfer Date *</label>
                    <input
                      type="date"
                      required
                      value={payDate}
                      onChange={(e) => setPayDate(e.target.value)}
                      className="w-full min-h-[42px] px-3 text-xs bg-[#F4F3EE] border border-[#E9E7E0] rounded-xl focus:bg-white focus:border-[#181816] outline-none tabular-nums"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <label className="text-xs font-semibold text-[#57554E]">Payment Method</label>
                    <select
                      value={payMethod}
                      onChange={(e) => setPayMethod(e.target.value)}
                      className="w-full min-h-[42px] px-3 text-xs bg-[#F4F3EE] border border-[#E9E7E0] rounded-xl focus:bg-white focus:border-[#181816] outline-none"
                    >
                      {PAYMENT_METHODS.map((pm) => (
                        <option key={pm} value={pm}>
                          {pm}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label className="text-xs font-semibold text-[#57554E]">
                      Bank Reference / UTR # *
                    </label>
                    <input
                      type="text"
                      value={transferRef}
                      onChange={(e) => setTransferRef(e.target.value)}
                      placeholder="e.g. TRF-8829104"
                      className="w-full min-h-[42px] px-3 text-xs font-mono bg-[#F4F3EE] border border-[#E9E7E0] rounded-xl focus:bg-white focus:border-[#181816] outline-none"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <label className="text-xs font-semibold text-[#57554E]">Sender Bank</label>
                    <input
                      type="text"
                      value={senderBank}
                      onChange={(e) => setSenderBank(e.target.value)}
                      placeholder="e.g. BCA / Mandiri / Wise"
                      className="w-full min-h-[42px] px-3 text-xs bg-[#F4F3EE] border border-[#E9E7E0] rounded-xl focus:bg-white focus:border-[#181816] outline-none"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-xs font-semibold text-[#57554E]">
                      Sender Account Name
                    </label>
                    <input
                      type="text"
                      value={senderAccountName}
                      onChange={(e) => setSenderAccountName(e.target.value)}
                      placeholder="PT Agency Name"
                      className="w-full min-h-[42px] px-3 text-xs bg-[#F4F3EE] border border-[#E9E7E0] rounded-xl focus:bg-white focus:border-[#181816] outline-none"
                    />
                  </div>
                </div>

                {/* Upload Transfer Receipt */}
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-[#57554E]">
                    Transfer Receipt Proof (Image or PDF, max 3 MB)
                  </label>
                  <div className="flex flex-col sm:flex-row gap-2.5">
                    <label className="min-h-[42px] px-4 rounded-xl border border-[#E9E7E0] bg-[#F4F3EE] hover:bg-slate-100 text-xs font-semibold text-[#181816] inline-flex items-center justify-center gap-2 cursor-pointer shrink-0">
                      <Upload className="w-4 h-4 text-[#008C76]" />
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
                      className="flex-1 min-h-[42px] px-3 text-xs bg-[#F4F3EE] border border-[#E9E7E0] rounded-xl focus:bg-white focus:border-[#181816] outline-none"
                    />
                  </div>
                  {proofFileName && (
                    <div className="text-xs text-[#008C76] font-semibold">
                      Attached: {proofFileName}
                    </div>
                  )}
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-semibold text-[#57554E]">Notes for Accounting</label>
                  <textarea
                    rows={2}
                    value={payNotes}
                    onChange={(e) => setPayNotes(e.target.value)}
                    placeholder="Optional payment breakdown or remark..."
                    className="w-full p-3 text-xs bg-[#F4F3EE] border border-[#E9E7E0] rounded-xl focus:bg-white focus:border-[#181816] outline-none resize-none"
                  />
                </div>

                <button
                  type="submit"
                  disabled={submittingPayment}
                  className="w-full min-h-[52px] rounded-full bg-[#181816] hover:bg-[#2A2A27] text-white text-[15px] font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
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
              className="max-w-2xl bg-white border border-[#E9E7E0] rounded-[24px] shadow-[0_2px_12px_rgba(24,24,22,0.03)] p-6 space-y-5"
            >
              <div className="pb-4 border-b border-[#EFECE6]">
                <h2 className="text-base font-bold text-[#181816]">
                  Commission Payout Bank &amp; Contact Details
                </h2>
                <p className="text-xs text-[#6E6C64] mt-0.5">
                  Contract terms ({agentProfile.contractMode === 'net_rate' ? 'Net Rate' : `${agentProfile.commissionRatePct}% Commission`}, Credit Limit) are managed by Caspla Admin. Update your bank account below for commission payouts.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="text-xs font-semibold text-[#57554E]">Agency / Company</label>
                  <input
                    type="text"
                    disabled
                    value={agentProfile.companyName}
                    className="w-full min-h-[42px] px-3 text-xs bg-slate-100 border border-[#E9E7E0] rounded-xl text-slate-600"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-semibold text-[#57554E]">Partner Email</label>
                  <input
                    type="text"
                    disabled
                    value={agentProfile.email}
                    className="w-full min-h-[42px] px-3 text-xs bg-slate-100 border border-[#E9E7E0] rounded-xl text-slate-600"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-semibold text-[#57554E]">Contact Person</label>
                  <input
                    type="text"
                    value={profileContactPerson}
                    onChange={(e) => setProfileContactPerson(e.target.value)}
                    className="w-full min-h-[42px] px-3 text-xs bg-[#F4F3EE] border border-[#E9E7E0] rounded-xl focus:bg-white focus:border-[#181816] outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-semibold text-[#57554E]">WhatsApp / Phone</label>
                  <input
                    type="tel"
                    value={profilePhone}
                    onChange={(e) => setProfilePhone(e.target.value)}
                    className="w-full min-h-[42px] px-3 text-xs bg-[#F4F3EE] border border-[#E9E7E0] rounded-xl focus:bg-white focus:border-[#181816] outline-none"
                  />
                </div>
              </div>

              <div className="pt-3 border-t border-[#EFECE6] space-y-4">
                <div className="text-xs font-bold text-[#181816]">Commission Payout Bank Account</div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div className="space-y-1">
                    <label className="text-xs font-semibold text-[#57554E]">Bank Name</label>
                    <input
                      type="text"
                      value={profileBankName}
                      onChange={(e) => setProfileBankName(e.target.value)}
                      placeholder="BCA / Mandiri"
                      className="w-full min-h-[42px] px-3 text-xs bg-[#F4F3EE] border border-[#E9E7E0] rounded-xl focus:bg-white focus:border-[#181816] outline-none"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-semibold text-[#57554E]">Account Number</label>
                    <input
                      type="text"
                      value={profileBankAccount}
                      onChange={(e) => setProfileBankAccount(e.target.value)}
                      placeholder="1234567890"
                      className="w-full min-h-[42px] px-3 text-xs font-mono bg-[#F4F3EE] border border-[#E9E7E0] rounded-xl focus:bg-white focus:border-[#181816] outline-none tabular-nums"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-semibold text-[#57554E]">Account Holder</label>
                    <input
                      type="text"
                      value={profileBankHolder}
                      onChange={(e) => setProfileBankHolder(e.target.value)}
                      placeholder="PT Agency Travel"
                      className="w-full min-h-[42px] px-3 text-xs bg-[#F4F3EE] border border-[#E9E7E0] rounded-xl focus:bg-white focus:border-[#181816] outline-none"
                    />
                  </div>
                </div>
              </div>

              <button
                type="submit"
                disabled={savingProfile}
                className="min-h-[44px] px-6 rounded-xl bg-[#181816] hover:bg-[#2A2A27] text-white text-xs font-semibold inline-flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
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
                  <div className="flex items-start justify-between gap-3 pb-4 border-b border-[#E9E7E0]">
                    <div>
                      <div className="text-xs font-semibold text-[#008C76] tabular-nums">
                        Booking #{detailBooking.id.slice(-6).toUpperCase()} · {sum.invoiceNumber}
                      </div>
                      <h3 className="text-lg font-bold text-[#181816] mt-0.5">
                        {detailBooking.customerData?.fullName || 'Guest'}
                      </h3>
                      <div className="text-xs text-[#6E6C64]">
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
                    <div className="p-3 rounded-xl bg-[#F4F3EE] border border-[#E9E7E0]">
                      <div className="text-[#6E6C64]">Travel Date</div>
                      <div className="font-bold text-[#181816] mt-0.5">
                        {detailBooking.date} {detailBooking.timeSlot ? `· ${detailBooking.timeSlot}` : ''}
                      </div>
                    </div>
                    <div className="p-3 rounded-xl bg-[#F4F3EE] border border-[#E9E7E0]">
                      <div className="text-[#6E6C64]">Participants</div>
                      <div className="font-bold text-[#181816] mt-0.5">
                        {detailBooking.participants?.adults || 0} Adult,{' '}
                        {detailBooking.participants?.children || 0} Child
                      </div>
                    </div>
                    <div className="p-3 rounded-xl bg-[#F4F3EE] border border-[#E9E7E0]">
                      <div className="text-[#6E6C64]">Guest Phone</div>
                      <div className="font-semibold text-[#181816] mt-0.5">
                        {detailBooking.customerData?.phone || '—'}
                      </div>
                    </div>
                    <div className="p-3 rounded-xl bg-[#F4F3EE] border border-[#E9E7E0]">
                      <div className="text-[#6E6C64]">Voucher / Ref</div>
                      <div className="font-semibold text-[#181816] mt-0.5">
                        {detailBooking.agentBookingId || '—'}
                      </div>
                    </div>
                  </div>

                  {/* Itemized Products Breakdown */}
                  {Array.isArray(detailBooking.bookedItems) && detailBooking.bookedItems.length > 0 && (
                    <div className="rounded-xl border border-[#E9E7E0] divide-y divide-[#EFECE6] overflow-hidden text-xs tabular-nums">
                      <div className="px-3.5 py-2 bg-[#F4F3EE] text-[10px] font-semibold uppercase tracking-wider text-[#6E6C64]">
                        Booked Products ({detailBooking.bookedItems.length})
                      </div>
                      {detailBooking.bookedItems.map((line, i) => (
                        <div
                          key={line.id || `${line.itemId}-${i}`}
                          className="px-3.5 py-2.5 flex items-center justify-between gap-2 bg-white"
                        >
                          <div className="min-w-0">
                            <div className="font-semibold text-[#181816] truncate">
                              {line.title || line.packageName}
                            </div>
                            <div className="text-[11px] text-[#6E6C64]">
                              {line.adultQty || 0} adult
                              {line.childQty ? `, ${line.childQty} child` : ''}
                            </div>
                          </div>
                          <div className="font-bold text-[#181816] shrink-0">
                            {formatIDR(line.subtotal || 0)}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Contract Pricing & Payment Summary */}
                  <div className="p-4 rounded-xl bg-[#F4F3EE] border border-[#E9E7E0] space-y-2 text-xs tabular-nums">
                    <div className="flex justify-between">
                      <span className="text-[#6E6C64]">Contract Basis</span>
                      <span className="font-semibold text-[#181816]">
                        {detailBooking.agentContractMode === 'net_rate'
                          ? 'Net Rate Contract'
                          : `Commission (${detailBooking.agentCommissionPercent || 0}%)`}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[#6E6C64]">Gross Amount</span>
                      <span className="font-semibold text-[#181816]">{formatIDR(sum.gross)}</span>
                    </div>
                    {sum.comm > 0 && (
                      <div className="flex justify-between text-[#008C76]">
                        <span>Agent Commission</span>
                        <span className="font-semibold">- {formatIDR(sum.comm)}</span>
                      </div>
                    )}
                    <div className="flex justify-between pt-2 border-t border-[#E9E7E0]">
                      <span className="font-bold text-[#181816]">Net Billable</span>
                      <span className="font-bold text-[#181816]">{formatIDR(sum.billableTotal)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[#6E6C64]">Paid</span>
                      <span className="font-semibold text-emerald-700">{formatIDR(sum.paidAmount)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[#6E6C64]">Balance Due</span>
                      <span className="font-extrabold text-[#181816]">{formatIDR(sum.balanceDue)}</span>
                    </div>
                  </div>

                  {/* Live Guest Wristband Tracking */}
                  <div className="space-y-2">
                    <div className="text-xs font-bold text-[#181816] flex items-center gap-1.5">
                      <Radio className="w-3.5 h-3.5 text-[#008C76]" />
                      <span>Guest Wristband &amp; Redemption Tracking ({linkedBands.length})</span>
                    </div>
                    {linkedBands.length === 0 ? (
                      <div className="p-3 rounded-xl border border-[#E9E7E0] text-xs text-[#6E6C64]">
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
                              className="p-3 rounded-xl border border-[#E9E7E0] flex items-center justify-between text-xs tabular-nums"
                            >
                              <div>
                                <div className="font-bold text-[#181816]">
                                  {w.bandCode || w.id} · {w.guestName || 'Guest'}
                                </div>
                                <div className="text-[#6E6C64]">
                                  Status: {w.status} · Redeemed {done}/{ents.length} items
                                </div>
                              </div>
                              <div className="font-semibold text-[#008C76]">
                                {Number(w.pointsBalance || 0).toLocaleString()} Pts
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Drawer Actions */}
                  <div className="flex flex-wrap gap-2.5 pt-3 border-t border-[#E9E7E0]">
                    <button
                      type="button"
                      onClick={() => {
                        const target = detailBooking;
                        setDetailBooking(null);
                        setInvoiceModalBooking(target);
                      }}
                      className="flex-1 min-h-[42px] px-4 rounded-xl border border-[#E9E7E0] bg-white hover:bg-slate-50 text-xs font-semibold text-[#181816] inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Printer className="w-4 h-4 text-[#6E6C64]" />
                      <span>View / Print Invoice</span>
                    </button>
                    {sum.balanceDue > 0 && detailBooking.paymentStatus !== 'paid' && (() => {
                      const existing = activeSubmissionForBooking(detailBooking);
                      if (existing) {
                        return (
                          <div className="flex-1 min-h-[42px] px-4 rounded-full bg-[#E6F7F4] border border-[#A8E4DA] text-[#008C76] text-xs font-bold inline-flex items-center justify-center gap-1.5">
                            <CheckCircle2 className="w-4 h-4" />
                            <span>
                              {existing.status === 'verified'
                                ? 'Payment Verified'
                                : `Pending · ${existing.referenceCode}`}
                            </span>
                          </div>
                        );
                      }
                      return (
                        <button
                          type="button"
                          onClick={() => openPayFormForBooking(detailBooking)}
                          className="flex-1 min-h-[42px] px-4 rounded-full bg-[#181816] hover:bg-[#2A2A27] text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                        >
                          <CreditCard className="w-4 h-4" />
                          <span>Submit Payment</span>
                        </button>
                      );
                    })()}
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

      {/* Floating Pill Dock + Detached Round + FAB (matches reference design) */}
      <div className="fixed bottom-[max(0.75rem,env(safe-area-inset-bottom))] inset-x-4 z-40 lg:hidden flex items-center justify-center gap-2.5 pointer-events-none">
        <nav
          aria-label="Mobile quick navigation"
          className="pointer-events-auto flex-1 max-w-[310px] h-[64px] bg-white/95 backdrop-blur-md border border-[#E9E7E0] rounded-full shadow-[0_10px_32px_rgba(24,24,22,0.10)] p-1.5 grid grid-cols-4 items-center gap-0.5"
        >
          {(
            [
              {
                id: 'bookings',
                label: 'Booking',
                icon: Calendar,
                active: !mobileMenuOpen && activeTab === 'bookings',
                hasDot: false,
                onClick: () => selectTab('bookings'),
              },
              {
                id: 'invoices',
                label: 'Invoice',
                icon: Receipt,
                active: !mobileMenuOpen && activeTab === 'invoices',
                hasDot: summaryStats.unpaidInvoiceCount > 0,
                onClick: () => selectTab('invoices'),
              },
              {
                id: 'payment-form',
                label: 'Payment',
                icon: CreditCard,
                active: !mobileMenuOpen && activeTab === 'payment-form',
                hasDot: false,
                onClick: () => selectTab('payment-form'),
              },
              {
                id: 'contract-rates',
                label: 'Rates',
                icon: BadgePercent,
                active: !mobileMenuOpen && activeTab === 'contract-rates',
                hasDot: false,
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
                aria-current={item.active ? 'page' : undefined}
                className={`relative h-full min-h-[44px] rounded-full flex flex-col items-center justify-center gap-1 transition-all cursor-pointer active:scale-95 ${
                  item.active
                    ? 'bg-[#ECEAE3] text-[#181816]'
                    : 'text-[#6E6C64] hover:text-[#181816]'
                }`}
              >
                <span className="relative flex items-center justify-center">
                  <Icon
                    className={`w-[21px] h-[21px] ${
                      item.active ? 'stroke-[2.25]' : 'stroke-[1.75]'
                    }`}
                  />
                  {item.hasDot && (
                    <span
                      aria-hidden="true"
                      className="absolute -top-0.5 -right-1 w-2.5 h-2.5 rounded-full bg-[#00A88F] ring-2 ring-white"
                    />
                  )}
                </span>
                <span
                  className={`text-[10.5px] leading-none tracking-[-0.01em] whitespace-nowrap ${
                    item.active ? 'font-bold text-[#181816]' : 'font-semibold'
                  }`}
                >
                  {item.label}
                </span>
              </button>
            );
          })}
        </nav>

        {/* Detached Round + Action Button */}
        <button
          type="button"
          onClick={() => selectTab(activeTab === 'new-booking' ? 'overview' : 'new-booking')}
          aria-label={activeTab === 'new-booking' ? 'Back to overview' : 'New booking'}
          title={activeTab === 'new-booking' ? 'Back to overview' : 'New booking'}
          className="pointer-events-auto w-[62px] h-[62px] shrink-0 rounded-full bg-[#181816] hover:bg-[#2A2A27] active:scale-95 text-white shadow-[0_10px_28px_rgba(24,24,22,0.22)] flex items-center justify-center transition-all cursor-pointer"
        >
          {activeTab === 'new-booking' ? (
            <X className="w-6 h-6 stroke-[2]" />
          ) : (
            <Plus className="w-7 h-7 stroke-[2]" />
          )}
        </button>
      </div>
    </div>
  );
}
