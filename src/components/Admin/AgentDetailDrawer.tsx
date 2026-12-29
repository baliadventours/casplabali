import React, { useEffect, useMemo, useRef, useState } from 'react';
import { isSafeHttpUrl } from '../../lib/security';
import {
  collection,
  doc,
  getDoc,
  limit,
  onSnapshot,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import {
  ArrowLeft,
  ArrowRight,
  BadgePercent,
  Building2,
  Check,
  CheckCircle2,
  CreditCard,
  FileText,
  HandCoins,
  Loader2,
  Mail,
  Package,
  Phone,
  Receipt,
  Save,
  Search,
  Settings,
  Sparkles,
  Trash2,
  UserCheck,
  XCircle,
} from 'lucide-react';
import { db } from '../../lib/firebase';
import {
  AgentProductContract,
  Booking,
  Tour,
} from '../../types';
import {
  CATEGORY_MODULES,
  CategoryModuleKey,
  CategoryProductDoc,
  computeProductCommission,
} from '../../lib/categoryModules';
import {
  buildDeterministicInvoiceNumber,
  getPaymentStatusMeta,
  markBookingInvoiceSent,
  recordBookingInvoicePayment,
  resolveInvoiceAmounts,
} from '../../lib/bookingPayment';
import BookingInvoiceModal from './BookingInvoiceModal';
import { cn } from '../../lib/utils';

export interface AgentDirectoryRecord {
  id: string;
  source: 'agents' | 'users';
  code: string;
  name: string;
  companyName: string;
  contactPerson: string;
  email: string;
  phone: string;
  channelType: 'AGENT' | 'OTA' | 'CORPORATE' | 'HOTEL';
  pricingMode: 'PUBLISHED' | 'NET_RATE';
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

export interface AgentPayoutDoc {
  id: string;
  agentId: string;
  agentName: string;
  amountIDR: number;
  status: string;
  source?: string;
  posOrderRef?: string;
  itemLabel?: string;
  guestName?: string;
  paymentMethod: string;
  referenceNote?: string;
  bookingIds: string[];
  bandBookingIds: string[];
  createdAt?: any;
  processedBy?: string;
}

export interface AgentStatsSummary {
  bookingCount: number;
  grossIDR: number;
  commissionIDR: number;
  pendingPayoutIDR: number;
  settledPayoutIDR: number;
  pendingPaymentIDR: number;
  pendingPosPayoutCount?: number;
  matchedBookings: Booking[];
  pendingCommissionBookings: Booking[];
}

export interface ActiveCatalogProduct {
  id: string;
  sku: string;
  name: string;
  categoryKey: CategoryModuleKey;
  publishedPrice: number;
  baseNetPrice: number;
  baseCommissionPct: number;
  unitLabel: string;
}

interface AgentDetailDrawerProps {
  isOpen: boolean;
  agent: AgentDirectoryRecord | null;
  stats: AgentStatsSummary | null;
  payoutRecords: AgentPayoutDoc[];
  onClose: () => void;
  onEditProfile?: (agent: AgentDirectoryRecord) => void;
  onToggleStatus?: (agent: AgentDirectoryRecord) => void;
  onDeleteAgent?: (agent: AgentDirectoryRecord) => void;
  canDeleteAgent?: boolean;
  canProcessPayments?: boolean;
  onToast: (type: 'success' | 'error', text: string) => void;
}

type AgentPageMenu = 'contract' | 'bookings' | 'commission' | 'settings';
type BookingsSubView = 'bookings' | 'invoices';
type BookingHistoryFilter = 'active' | 'completed' | 'cancelled' | 'all';
type PayoutHistoryFilter = 'pending' | 'settled' | 'all';
type InvoiceHistoryFilter = 'sent' | 'paid' | 'cancelled' | 'all';

function formatIdr(val: number): string {
  return `Rp ${Math.round(Number(val || 0)).toLocaleString('id-ID')}`;
}

function normalizeCategoryKey(raw: any): CategoryModuleKey {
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

const CATEGORY_LABEL_MAP: Record<CategoryModuleKey, string> = {
  package: 'Package',
  tour: 'Tour',
  boat: 'Boat',
  watersport: 'Watersport',
  fnb: 'F&B',
};

export default function AgentDetailDrawer({
  isOpen,
  agent,
  stats,
  payoutRecords,
  onClose,
  onToggleStatus,
  onDeleteAgent,
  canDeleteAgent = false,
  canProcessPayments = false,
  onToast,
}: AgentDetailDrawerProps) {
  // Primary 4-menu navigation for this agent's single page
  const [activeMenu, setActiveMenu] = useState<AgentPageMenu>('contract');

  // Active products catalog for Contract Rate menu
  const [categoryProducts, setCategoryProducts] = useState<CategoryProductDoc[]>([]);
  const [legacyTours, setLegacyTours] = useState<Tour[]>([]);
  const [loadingProducts, setLoadingProducts] = useState(false);

  // Contract Rate Editor State
  const [contractMode, setContractMode] = useState<'commission' | 'net_rate'>('commission');
  const [onSiteCommissionPct, setOnSiteCommissionPct] = useState('15');
  const [productSearch, setProductSearch] = useState('');
  const [productCategoryFilter, setProductCategoryFilter] = useState<'all' | CategoryModuleKey>('all');
  const [draftContracts, setDraftContracts] = useState<Record<string, AgentProductContract>>({});
  const [draftExcludedCategories, setDraftExcludedCategories] = useState<CategoryModuleKey[]>([]);
  const [draftExcludedProductIds, setDraftExcludedProductIds] = useState<string[]>([]);
  const [contractInclusionFilter, setContractInclusionFilter] = useState<'all' | 'included' | 'excluded'>('all');
  const [bulkCommissionPct, setBulkCommissionPct] = useState('15');
  const [bulkDiscountPct, setBulkDiscountPct] = useState('15');
  const [savingContracts, setSavingContracts] = useState(false);

  // Accounting Invoices & Agent Payment Confirmations listeners
  const [accountingInvoices, setAccountingInvoices] = useState<any[]>([]);
  const [agentPaymentSubs, setAgentPaymentSubs] = useState<any[]>([]);
  const [submissionBusyId, setSubmissionBusyId] = useState<string | null>(null);
  const [invoiceBusyId, setInvoiceBusyId] = useState<string | null>(null);
  const [invoiceModalBooking, setInvoiceModalBooking] = useState<Booking | null>(null);

  // Bookings & Invoices filters
  const [bookingsSubView, setBookingsSubView] = useState<BookingsSubView>('bookings');
  const [bookingFilter, setBookingFilter] = useState<BookingHistoryFilter>('active');
  const [invoiceFilter, setInvoiceFilter] = useState<InvoiceHistoryFilter>('sent');

  // Commission filter
  const [payoutFilter, setPayoutFilter] = useState<PayoutHistoryFilter>('pending');

  // Settings inline form state
  const [settingsCode, setSettingsCode] = useState('');
  const [settingsName, setSettingsName] = useState('');
  const [settingsCompany, setSettingsCompany] = useState('');
  const [settingsContactPerson, setSettingsContactPerson] = useState('');
  const [settingsEmail, setSettingsEmail] = useState('');
  const [settingsPhone, setSettingsPhone] = useState('');
  const [settingsChannel, setSettingsChannel] = useState<'AGENT' | 'OTA' | 'CORPORATE' | 'HOTEL'>('AGENT');
  const [settingsContractMode, setSettingsContractMode] = useState<'commission' | 'net_rate'>('commission');
  const [settingsPayment, setSettingsPayment] = useState<'PREPAID' | 'DEPOSIT' | 'CREDIT_INVOICE'>('CREDIT_INVOICE');
  const [settingsCommissionPct, setSettingsCommissionPct] = useState('15');
  const [settingsOnSiteCommissionPct, setSettingsOnSiteCommissionPct] = useState('15');
  const [settingsCreditLimit, setSettingsCreditLimit] = useState('25000000');
  const [settingsBankName, setSettingsBankName] = useState('');
  const [settingsBankAccount, setSettingsBankAccount] = useState('');
  const [settingsBankHolder, setSettingsBankHolder] = useState('');
  const [settingsNotes, setSettingsNotes] = useState('');
  const [savingSettings, setSavingSettings] = useState(false);
  const [confirmDeleteStep, setConfirmDeleteStep] = useState(false);
  const verifyingSubmissionRef = useRef<string | null>(null);

  // Sync local form states when selected agent changes
  useEffect(() => {
    if (!agent) return;
    setContractMode(agent.contractMode);
    setOnSiteCommissionPct(String(agent.onSiteCommissionRatePct ?? agent.commissionRatePct ?? 15));
    setBulkCommissionPct(String(agent.commissionRatePct || 15));
    setBulkDiscountPct(String(agent.commissionRatePct || 15));
    setDraftContracts(agent.productContracts || {});
    setDraftExcludedCategories(Array.isArray(agent.excludedCategories) ? agent.excludedCategories : []);
    setDraftExcludedProductIds(Array.isArray(agent.excludedProductIds) ? agent.excludedProductIds : []);
    setContractInclusionFilter('all');

    setSettingsCode(agent.code || '');
    setSettingsName(agent.name || '');
    setSettingsCompany(agent.companyName || '');
    setSettingsContactPerson(agent.contactPerson || '');
    setSettingsEmail(agent.email || '');
    setSettingsPhone(agent.phone || '');
    setSettingsChannel(agent.channelType || 'AGENT');
    setSettingsContractMode(agent.contractMode || 'commission');
    setSettingsPayment(agent.paymentMode || 'CREDIT_INVOICE');
    setSettingsCommissionPct(String(agent.commissionRatePct ?? 15));
    setSettingsOnSiteCommissionPct(String(agent.onSiteCommissionRatePct ?? agent.commissionRatePct ?? 15));
    setSettingsCreditLimit(String(agent.creditLimitIDR ?? 0));
    setSettingsBankName(agent.bankName || '');
    setSettingsBankAccount(agent.bankAccountNumber || '');
    setSettingsBankHolder(agent.bankAccountHolder || '');
    setSettingsNotes(agent.notes || '');
    setConfirmDeleteStep(false);
  }, [agent]);

  // Reset active tab when opening a different agent
  useEffect(() => {
    if (agent?.id) {
      setActiveMenu('contract');
      setBookingsSubView('bookings');
      setConfirmDeleteStep(false);
    }
  }, [agent?.id]);

  // Subscribe to active products & accounting invoices while page is open
  useEffect(() => {
    if (!isOpen) return;
    setLoadingProducts(true);

    const unsubCat = onSnapshot(
      query(collection(db, 'category_products'), limit(250)),
      (snap) => {
        setCategoryProducts(
          snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as CategoryProductDoc))
        );
        setLoadingProducts(false);
      },
      () => setLoadingProducts(false)
    );

    const unsubTours = onSnapshot(
      query(collection(db, 'tours'), limit(150)),
      (snap) => {
        setLegacyTours(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as Tour)));
      },
      () => {}
    );

    const unsubDocs = onSnapshot(
      query(collection(db, 'accounting_docs'), limit(250)),
      (snap) => {
        setAccountingInvoices(
          snap.docs
            .map((d) => ({ id: d.id, ...(d.data() as any) }))
            .filter((d) => d.docType === 'SALES_INVOICE')
        );
      },
      () => {}
    );

    const unsubPaySubs = onSnapshot(
      query(collection(db, 'agent_payment_submissions'), limit(200)),
      (snap) => {
        setAgentPaymentSubs(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) })));
      },
      () => {}
    );

    return () => {
      unsubCat();
      unsubTours();
      unsubDocs();
      unsubPaySubs();
    };
  }, [isOpen]);

  // Build unified list of ALL active products across Package, Tour, Boat, Watersport, F&B
  const activeProducts = useMemo<ActiveCatalogProduct[]>(() => {
    const seenNames = new Set<string>();
    const list: ActiveCatalogProduct[] = [];

    categoryProducts
      .filter((p) => p.isActive !== false)
      .forEach((p) => {
        const cat = normalizeCategoryKey(p.categoryKey);
        const pub = Math.max(0, Number(p.publishedPrice || 0));
        const net = Math.max(0, Number(p.netAgentPrice || 0));
        const comm = computeProductCommission(pub, net, p.commissionRatePct);
        const keyName = (p.name || '').trim().toLowerCase();
        if (keyName) seenNames.add(keyName);
        list.push({
          id: p.id,
          sku: p.sku || `${cat.slice(0, 3).toUpperCase()}-${p.id.slice(0, 4).toUpperCase()}`,
          name: p.name || 'Unnamed Product',
          categoryKey: cat,
          publishedPrice: pub,
          baseNetPrice: net > 0 ? net : Math.max(0, Math.round(pub * (1 - comm.pct / 100))),
          baseCommissionPct: comm.pct,
          unitLabel: p.unitLabel || CATEGORY_MODULES.find((m) => m.key === cat)?.defaultUnit || 'per pax',
        });
      });

    legacyTours
      .filter((t) => t.status === 'published')
      .forEach((t) => {
        const keyName = (t.title || '').trim().toLowerCase();
        if (!keyName || seenNames.has(keyName)) return;
        const pub = Math.max(
          0,
          Number(t.discountPrice || t.regularPrice || t.packages?.[0]?.tiers?.[0]?.adultPrice || 0)
        );
        const defaultPct = agent?.commissionRatePct || 15;
        list.push({
          id: `tour_${t.id}`,
          sku: `TR-${t.id.slice(0, 5).toUpperCase()}`,
          name: t.title || 'Tour Product',
          categoryKey: 'tour',
          publishedPrice: pub,
          baseNetPrice: Math.round(pub * (1 - defaultPct / 100)),
          baseCommissionPct: defaultPct,
          unitLabel: 'per person',
        });
      });

    return list.sort((a, b) => a.categoryKey.localeCompare(b.categoryKey) || a.name.localeCompare(b.name));
  }, [categoryProducts, legacyTours, agent?.commissionRatePct]);

  // Resolve effective contract row for each active product
  const resolvedProductRows = useMemo(() => {
    const defaultCommPct = agent?.commissionRatePct ?? 15;
    return activeProducts.map((prod) => {
      const existing = draftContracts[prod.id];
      const commissionPct =
        existing && typeof existing.commissionPct === 'number'
          ? existing.commissionPct
          : prod.baseCommissionPct > 0
          ? prod.baseCommissionPct
          : defaultCommPct;
      const netRate =
        existing && typeof existing.netRate === 'number' && existing.netRate >= 0
          ? existing.netRate
          : prod.baseNetPrice > 0
          ? prod.baseNetPrice
          : Math.max(0, Math.round(prod.publishedPrice * (1 - commissionPct / 100)));
      const commIDR = Math.round((prod.publishedPrice * commissionPct) / 100);
      const marginPct =
        prod.publishedPrice > 0
          ? Math.round(((prod.publishedPrice - netRate) / prod.publishedPrice) * 1000) / 10
          : 0;
      const isCatExcluded = draftExcludedCategories.includes(prod.categoryKey);
      const isProdExcluded = draftExcludedProductIds.includes(prod.id);
      const isExcluded = isCatExcluded || isProdExcluded;
      return {
        product: prod,
        commissionPct,
        netRate,
        commIDR,
        marginPct,
        isCustomized: Boolean(existing),
        isCatExcluded,
        isProdExcluded,
        isExcluded,
      };
    });
  }, [activeProducts, draftContracts, draftExcludedCategories, draftExcludedProductIds, agent?.commissionRatePct]);

  const contractInclusionCounts = useMemo(() => {
    const excluded = resolvedProductRows.filter((r) => r.isExcluded).length;
    return {
      total: resolvedProductRows.length,
      included: resolvedProductRows.length - excluded,
      excluded,
    };
  }, [resolvedProductRows]);

  const filteredProductRows = useMemo(() => {
    const q = productSearch.trim().toLowerCase();
    return resolvedProductRows.filter((row) => {
      if (productCategoryFilter !== 'all' && row.product.categoryKey !== productCategoryFilter) {
        return false;
      }
      if (contractInclusionFilter === 'included' && row.isExcluded) return false;
      if (contractInclusionFilter === 'excluded' && !row.isExcluded) return false;
      if (!q) return true;
      return (
        row.product.name.toLowerCase().includes(q) ||
        row.product.sku.toLowerCase().includes(q) ||
        CATEGORY_LABEL_MAP[row.product.categoryKey].toLowerCase().includes(q)
      );
    });
  }, [resolvedProductRows, productSearch, productCategoryFilter, contractInclusionFilter]);

  const toggleCategoryExclusion = (cat: CategoryModuleKey) => {
    setDraftExcludedCategories((prev) =>
      prev.includes(cat) ? prev.filter((c) => c !== cat) : [...prev, cat]
    );
  };

  const toggleProductExclusion = (productId: string) => {
    setDraftExcludedProductIds((prev) =>
      prev.includes(productId) ? prev.filter((id) => id !== productId) : [...prev, productId]
    );
  };

  const matchedBookings = useMemo(() => {
    return [...(stats?.matchedBookings || [])].sort((a, b) =>
      String(b.date || '').localeCompare(String(a.date || ''))
    );
  }, [stats?.matchedBookings]);

  const filteredBookings = useMemo(() => {
    return matchedBookings.filter((b) => {
      const isCancelled = b.status === 'cancelled' || b.status === 'no_show';
      const isCompleted = b.status === 'completed' || Boolean(b.redeemed);
      if (bookingFilter === 'active') return !isCancelled && !isCompleted;
      if (bookingFilter === 'completed') return isCompleted && !isCancelled;
      if (bookingFilter === 'cancelled') return isCancelled;
      return true;
    });
  }, [matchedBookings, bookingFilter]);

  // Unified Commission & Payout rows (Pending booking commissions + POS add-on + Settled payout records)
  const payoutRows = useMemo(() => {
    const rows: Array<{
      key: string;
      status: 'pending' | 'settled';
      refLabel: string;
      subLabel: string;
      date: string;
      methodLabel: string;
      amountIDR: number;
      badgeLabel: string;
    }> = [];

    (stats?.pendingCommissionBookings || []).forEach((b) => {
      const commAmt = Number(
        b.agentCommissionAmount ||
          Math.round(
            (Number(b.totalAmount || (b as any).totalPrice || 0) * (agent?.commissionRatePct || 15)) /
              100
          )
      );
      if (commAmt <= 0) return;
      rows.push({
        key: `pend_${b.id}`,
        status: 'pending',
        refLabel: `#${b.id.slice(-6).toUpperCase()} · ${b.customerData?.fullName || 'Guest'}`,
        subLabel: b.tourTitle || 'Tour Booking',
        date: String(b.date || '').slice(0, 10) || '—',
        methodLabel: b.redeemed ? 'Band Redeemed · Ready' : 'Awaiting Redemption / +1d',
        amountIDR: commAmt,
        badgeLabel: 'Pending Payout',
      });
    });

    payoutRecords.forEach((p) => {
      const dateStr = p.createdAt?.seconds
        ? new Date(p.createdAt.seconds * 1000).toISOString().slice(0, 10)
        : typeof p.createdAt === 'string'
        ? p.createdAt.slice(0, 10)
        : 'Recent';
      const isPaid = p.status === 'paid';
      const isPosAddon = p.source === 'pos_addon';
      rows.push({
        key: `${isPaid ? 'set' : 'pend_doc'}_${p.id}`,
        status: isPaid ? 'settled' : 'pending',
        refLabel: isPosAddon
          ? `${p.posOrderRef || 'POS Add-On'} · ${p.guestName || 'Guest'}`
          : p.referenceNote || `PAY-${p.id.slice(-6).toUpperCase()}`,
        subLabel: isPosAddon
          ? `POS Add-On Redeemed: ${p.itemLabel || p.referenceNote || 'On-Site Purchase'}`
          : `${p.bookingIds.length || p.bandBookingIds.length || 1} booking(s) ${
              isPaid ? 'settled' : 'pending'
            }`,
        date: dateStr,
        methodLabel: isPosAddon
          ? isPaid
            ? `POS Commission · ${p.paymentMethod || 'Settled'}`
            : 'POS Add-On Redeemed · Ready'
          : p.paymentMethod || 'Bank Transfer',
        amountIDR: p.amountIDR,
        badgeLabel: isPaid ? 'Settled' : isPosAddon ? 'POS Comm Pending' : 'Pending Payout',
      });
    });

    return rows;
  }, [stats?.pendingCommissionBookings, payoutRecords, agent?.commissionRatePct]);

  const filteredPayoutRows = useMemo(() => {
    if (payoutFilter === 'pending') return payoutRows.filter((r) => r.status === 'pending');
    if (payoutFilter === 'settled') return payoutRows.filter((r) => r.status === 'settled');
    return payoutRows;
  }, [payoutRows, payoutFilter]);

  const pendingCommissionCount = useMemo(
    () => payoutRows.filter((r) => r.status === 'pending').length,
    [payoutRows]
  );

  // Unified Invoices list built from agent bookings merged with accounting_docs SALES_INVOICE
  const invoiceRows = useMemo(() => {
    const docByBooking = new Map<string, any>();
    accountingInvoices.forEach((inv) => {
      if (inv.bookingId) docByBooking.set(inv.bookingId, inv);
    });

    return matchedBookings
      .filter(
        (b) =>
          Boolean(b.invoiceNumber || b.invoiceId || docByBooking.has(b.id)) ||
          b.paymentStatus === 'invoiced' ||
          b.paymentStatus === 'partially_paid' ||
          b.paymentStatus === 'pending' ||
          b.paymentTermType === 'invoiced_credit' ||
          b.paymentStatus === 'paid'
      )
      .map((b) => {
        const linkedDoc = docByBooking.get(b.id);
        const amounts = resolveInvoiceAmounts(b);
        const invoiceNumber = linkedDoc?.docNumber || buildDeterministicInvoiceNumber(b);
        const invoiceDate = linkedDoc?.date || b.invoiceDate || String(b.date || '').slice(0, 10) || '—';
        const dueDate = linkedDoc?.dueDate || b.invoiceDueDate || invoiceDate;
        const isCancelled = b.status === 'cancelled' || b.invoiceStatus === 'cancelled';
        const isPaid = !isCancelled && (b.paymentStatus === 'paid' || linkedDoc?.status === 'PAID');
        const categoryStatus: 'sent' | 'paid' | 'cancelled' = isCancelled
          ? 'cancelled'
          : isPaid
          ? 'paid'
          : 'sent';

        return {
          booking: b,
          invoiceNumber,
          invoiceDate,
          dueDate,
          billableTotal: Number(linkedDoc?.totalIDR ?? linkedDoc?.total ?? amounts.billableTotal),
          paidAmount: Number(linkedDoc?.paidAmountIDR ?? amounts.paidAmount),
          balanceDue: Math.max(
            0,
            Number(linkedDoc?.totalIDR ?? amounts.billableTotal) -
              Number(linkedDoc?.paidAmountIDR ?? amounts.paidAmount)
          ),
          statusMeta: getPaymentStatusMeta(b.paymentStatus),
          categoryStatus,
        };
      });
  }, [matchedBookings, accountingInvoices]);

  const filteredInvoiceRows = useMemo(() => {
    if (invoiceFilter === 'sent') return invoiceRows.filter((r) => r.categoryStatus === 'sent');
    if (invoiceFilter === 'paid') return invoiceRows.filter((r) => r.categoryStatus === 'paid');
    if (invoiceFilter === 'cancelled') return invoiceRows.filter((r) => r.categoryStatus === 'cancelled');
    return invoiceRows;
  }, [invoiceRows, invoiceFilter]);

  // Early return strictly AFTER all hooks
  if (!isOpen || !agent) return null;

  const updateProductCommission = (prod: ActiveCatalogProduct, rawPct: string) => {
    const pct = Math.max(0, Math.min(100, Number(rawPct) || 0));
    const derivedNet = Math.max(0, Math.round(prod.publishedPrice * (1 - pct / 100)));
    setDraftContracts((prev) => ({
      ...prev,
      [prod.id]: {
        productId: prod.id,
        productName: prod.name,
        sku: prod.sku,
        categoryKey: prod.categoryKey,
        publishedRate: prod.publishedPrice,
        commissionPct: pct,
        netRate: prev[prod.id]?.netRate ?? derivedNet,
      },
    }));
  };

  const updateProductNetRate = (prod: ActiveCatalogProduct, rawNet: string) => {
    const net = Math.max(0, Math.round(Number(rawNet) || 0));
    const derivedPct =
      prod.publishedPrice > 0
        ? Math.max(0, Math.round(((prod.publishedPrice - net) / prod.publishedPrice) * 1000) / 10)
        : 0;
    setDraftContracts((prev) => ({
      ...prev,
      [prod.id]: {
        productId: prod.id,
        productName: prod.name,
        sku: prod.sku,
        categoryKey: prod.categoryKey,
        publishedRate: prod.publishedPrice,
        commissionPct: prev[prod.id]?.commissionPct ?? derivedPct,
        netRate: net,
      },
    }));
  };

  const handleApplyBulkCommission = () => {
    const pct = Math.max(0, Math.min(100, Number(bulkCommissionPct) || 0));
    const next: Record<string, AgentProductContract> = { ...draftContracts };
    activeProducts.forEach((prod) => {
      const existing = next[prod.id];
      next[prod.id] = {
        productId: prod.id,
        productName: prod.name,
        sku: prod.sku,
        categoryKey: prod.categoryKey,
        publishedRate: prod.publishedPrice,
        commissionPct: pct,
        netRate: existing?.netRate ?? Math.max(0, Math.round(prod.publishedPrice * (1 - pct / 100))),
      };
    });
    setDraftContracts(next);
    onToast(
      'success',
      `Applied ${pct}% commission across ${activeProducts.length} active products. Click Save Contract to persist.`
    );
  };

  const handleGenerateContractNetRates = (mode: 'discount' | 'base_net') => {
    const discountPct = Math.max(0, Math.min(100, Number(bulkDiscountPct) || 0));
    const next: Record<string, AgentProductContract> = { ...draftContracts };
    activeProducts.forEach((prod) => {
      const generatedNet =
        mode === 'base_net'
          ? prod.baseNetPrice
          : Math.max(0, Math.round(prod.publishedPrice * (1 - discountPct / 100)));
      const effectivePct =
        prod.publishedPrice > 0
          ? Math.max(0, Math.round(((prod.publishedPrice - generatedNet) / prod.publishedPrice) * 1000) / 10)
          : 0;
      next[prod.id] = {
        productId: prod.id,
        productName: prod.name,
        sku: prod.sku,
        categoryKey: prod.categoryKey,
        publishedRate: prod.publishedPrice,
        commissionPct: next[prod.id]?.commissionPct ?? effectivePct,
        netRate: generatedNet,
      };
    });
    setDraftContracts(next);
    onToast(
      'success',
      mode === 'base_net'
        ? `Generated Contract Agent Rates from ${activeProducts.length} base product Net Rates. Click Save Contract to persist.`
        : `Generated Contract Agent Rates (${discountPct}% off Published) for ${activeProducts.length} products. Click Save Contract to persist.`
    );
  };

  const handleSaveContracts = async () => {
    setSavingContracts(true);
    try {
      const targetDocId = agent.source === 'agents' ? agent.id : `agent_${agent.id}`;
      const normalizedContracts: Record<string, AgentProductContract> = {};
      resolvedProductRows.forEach((row) => {
        normalizedContracts[row.product.id] = {
          productId: row.product.id,
          productName: row.product.name,
          sku: row.product.sku,
          categoryKey: row.product.categoryKey,
          publishedRate: row.product.publishedPrice,
          commissionPct: row.commissionPct,
          netRate: row.netRate,
        };
      });

      const nextPricingMode = contractMode === 'net_rate' ? 'NET_RATE' : 'PUBLISHED';
      const defaultRate =
        contractMode === 'commission'
          ? Math.max(0, Math.min(100, Number(bulkCommissionPct) || agent.commissionRatePct || 15))
          : agent.commissionRatePct;
      const cleanOnSiteRate = Math.max(
        0,
        Math.min(100, Number(onSiteCommissionPct) || agent.onSiteCommissionRatePct || defaultRate)
      );

      await setDoc(
        doc(db, 'agents', targetDocId),
        {
          code: agent.code,
          name: agent.name,
          companyName: agent.companyName,
          contactPerson: agent.contactPerson,
          email: agent.email,
          phone: agent.phone,
          channelType: agent.channelType,
          contractMode,
          pricingMode: nextPricingMode,
          commissionRatePct: defaultRate,
          commissionRate: defaultRate,
          onSiteCommissionRatePct: cleanOnSiteRate,
          productContracts: normalizedContracts,
          excludedCategories: draftExcludedCategories,
          excludedProductIds: draftExcludedProductIds,
          status: agent.status,
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );

      onToast(
        'success',
        `Saved ${contractMode === 'commission' ? 'Commission' : 'Contract Net Rate'} (${contractInclusionCounts.included} included, ${contractInclusionCounts.excluded} excluded).`
      );
    } catch (err: any) {
      onToast('error', err?.message || 'Unable to save agent contract rates.');
    } finally {
      setSavingContracts(false);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = settingsName.trim();
    if (!cleanName) {
      onToast('error', 'Agent name is required.');
      return;
    }

    setSavingSettings(true);
    try {
      const targetDocId = agent.source === 'agents' ? agent.id : `agent_${agent.id}`;
      const pricingMode = settingsContractMode === 'net_rate' ? 'NET_RATE' : 'PUBLISHED';
      const commPct = Math.max(0, Math.min(100, Number(settingsCommissionPct) || 0));
      const onSiteCommPct = Math.max(0, Math.min(100, Number(settingsOnSiteCommissionPct) || 0));

      await setDoc(
        doc(db, 'agents', targetDocId),
        {
          code: settingsCode.trim().toUpperCase() || agent.code,
          name: cleanName,
          companyName: settingsCompany.trim() || cleanName,
          contactPerson: settingsContactPerson.trim() || cleanName,
          email: settingsEmail.trim().toLowerCase(),
          phone: settingsPhone.trim(),
          channelType: settingsChannel,
          contractMode: settingsContractMode,
          pricingMode,
          paymentMode: settingsPayment,
          commissionRatePct: commPct,
          commissionRate: commPct,
          onSiteCommissionRatePct: onSiteCommPct,
          creditLimitIDR: Math.max(0, Number(settingsCreditLimit) || 0),
          bankName: settingsBankName.trim(),
          bankAccountNumber: settingsBankAccount.trim(),
          bankAccountHolder: settingsBankHolder.trim(),
          payoutDetails: {
            bankName: settingsBankName.trim(),
            accountNumber: settingsBankAccount.trim(),
            accountHolder: settingsBankHolder.trim(),
          },
          status: agent.status,
          notes: settingsNotes.trim(),
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );

      onToast('success', `Saved settings for ${cleanName}.`);
    } catch (err: any) {
      onToast('error', err?.message || 'Unable to save agent settings.');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleResetSettingsForm = () => {
    setSettingsCode(agent.code || '');
    setSettingsName(agent.name || '');
    setSettingsCompany(agent.companyName || '');
    setSettingsContactPerson(agent.contactPerson || '');
    setSettingsEmail(agent.email || '');
    setSettingsPhone(agent.phone || '');
    setSettingsChannel(agent.channelType || 'AGENT');
    setSettingsContractMode(agent.contractMode || 'commission');
    setSettingsPayment(agent.paymentMode || 'CREDIT_INVOICE');
    setSettingsCommissionPct(String(agent.commissionRatePct ?? 15));
    setSettingsOnSiteCommissionPct(String(agent.onSiteCommissionRatePct ?? agent.commissionRatePct ?? 15));
    setSettingsCreditLimit(String(agent.creditLimitIDR ?? 0));
    setSettingsBankName(agent.bankName || '');
    setSettingsBankAccount(agent.bankAccountNumber || '');
    setSettingsBankHolder(agent.bankAccountHolder || '');
    setSettingsNotes(agent.notes || '');
  };

  const handleMarkInvoiceSent = async (b: Booking) => {
    if (!canProcessPayments) {
      onToast('error', 'Only Accounting, Manager, or Super Admin can mark invoices as Sent.');
      return;
    }
    setInvoiceBusyId(b.id);
    try {
      const res = await markBookingInvoiceSent(b);
      onToast('success', `Invoice ${res.invoiceNumber} marked Sent (AR awaiting payment).`);
    } catch (err: any) {
      onToast('error', err?.message || 'Failed to mark invoice sent.');
    } finally {
      setInvoiceBusyId(null);
    }
  };

  const handleMarkInvoicePaid = async (b: Booking, balanceDue: number) => {
    if (!canProcessPayments) {
      onToast('error', 'Only Accounting, Manager, or Super Admin can record invoice payments.');
      return;
    }
    setInvoiceBusyId(b.id);
    try {
      const res = await recordBookingInvoicePayment(b, {
        amountIDR: Math.max(1, balanceDue),
        paymentMethod: 'Bank Transfer',
        reference: `AGT-${agent.code}`,
      });
      onToast('success', `Recorded Bank Transfer receipt ${res.receiptNumber} (${res.invoiceNumber}).`);
    } catch (err: any) {
      onToast('error', err?.message || 'Failed to record invoice payment.');
    } finally {
      setInvoiceBusyId(null);
    }
  };

  // Match payment confirmations submitted by this agent in Agent Portal
  const matchedPaymentSubmissions = useMemo(() => {
    if (!agent) return [];
    const code = (agent.code || '').trim().toLowerCase();
    const email = (agent.email || '').trim().toLowerCase();
    return agentPaymentSubs
      .filter((s) => {
        if (s.agentId && s.agentId === agent.id) return true;
        if (code && String(s.agentCode || '').trim().toLowerCase() === code) return true;
        if (email && String(s.agentEmail || '').trim().toLowerCase() === email) return true;
        return false;
      })
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  }, [agentPaymentSubs, agent]);

  const pendingPaymentSubCount = useMemo(
    () =>
      matchedPaymentSubmissions.filter(
        (s) => s.status === 'pending' || s.status === 'pending_verification'
      ).length,
    [matchedPaymentSubmissions]
  );

  const handleVerifyPaymentSubmission = async (sub: any) => {
    if (!canProcessPayments) {
      onToast('error', 'Only Accounting, Manager, or Super Admin can verify payments.');
      return;
    }
    if (verifyingSubmissionRef.current === sub.id || submissionBusyId === sub.id) {
      return;
    }
    verifyingSubmissionRef.current = sub.id;
    setSubmissionBusyId(sub.id);
    let claimed = false;

    try {
      const subRef = doc(db, 'agent_payment_submissions', sub.id);
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(subRef);
        if (!snap.exists()) throw new Error('Payment submission not found.');
        const currentStatus = String(snap.data()?.status || '').toLowerCase();
        if (currentStatus === 'verified') {
          throw new Error('This payment submission has already been verified.');
        }
        if (currentStatus === 'rejected') {
          throw new Error('This payment submission has already been rejected.');
        }
        if (currentStatus === 'verifying') {
          throw new Error('This payment submission is currently being verified.');
        }
        tx.update(subRef, { status: 'verifying', updatedAt: serverTimestamp() });
      });
      claimed = true;

      const targetIds: string[] = Array.isArray(sub.bookingIds) ? sub.bookingIds : [];
      let remaining = Math.max(0, Number(sub.amountIDR || 0));
      let recordedCount = 0;
      let skippedAlreadyPaidCount = 0;

      for (const bId of targetIds) {
        if (remaining <= 0) break;
        const freshSnap = await getDoc(doc(db, 'bookings', bId));
        const b: Booking | undefined = freshSnap.exists()
          ? ({ id: freshSnap.id, ...(freshSnap.data() as Omit<Booking, 'id'>) } as Booking)
          : matchedBookings.find((x) => x.id === bId);
        if (!b) continue;
        const { balanceDue } = resolveInvoiceAmounts(b);
        if (b.paymentStatus === 'paid' || balanceDue <= 0) {
          skippedAlreadyPaidCount += 1;
          continue;
        }
        const applyAmt = Math.min(remaining, balanceDue);
        if (applyAmt <= 0) continue;
        await recordBookingInvoicePayment(b, {
          amountIDR: applyAmt,
          paymentMethod: sub.paymentMethod || 'Bank Transfer',
          reference:
            sub.transferReference ||
            sub.referenceCode ||
            sub.referenceNumber ||
            `AGT-${agent?.code || 'PAY'}`,
        });
        remaining -= applyAmt;
        recordedCount += 1;
      }

      if (targetIds.length > 0 && recordedCount === 0 && skippedAlreadyPaidCount > 0) {
        await updateDoc(subRef, {
          status: 'rejected',
          rejectedAt: new Date().toISOString(),
          rejectionReason: 'Duplicate payment — linked invoice is already fully paid.',
          duplicateBlocked: true,
          updatedAt: serverTimestamp(),
        });
        onToast(
          'error',
          'Blocked duplicate payment: linked invoice is already fully paid. No second receipt was issued.'
        );
        return;
      }

      await updateDoc(subRef, {
        status: 'verified',
        verifiedAt: new Date().toISOString(),
        recordedBookingsCount: recordedCount,
        updatedAt: serverTimestamp(),
      });
      onToast(
        'success',
        recordedCount > 0
          ? `Payment verified & receipt issued for ${recordedCount} invoice${recordedCount > 1 ? 's' : ''}.`
          : 'Payment confirmation marked verified.'
      );
    } catch (err: any) {
      if (claimed) {
        try {
          await updateDoc(doc(db, 'agent_payment_submissions', sub.id), {
            status: 'pending_verification',
            updatedAt: serverTimestamp(),
          });
        } catch {
          // Best-effort restore
        }
      }
      onToast('error', err?.message || 'Failed to verify payment confirmation.');
    } finally {
      verifyingSubmissionRef.current = null;
      setSubmissionBusyId(null);
    }
  };

  const handleRejectPaymentSubmission = async (sub: any) => {
    if (!canProcessPayments) return;
    setSubmissionBusyId(sub.id);
    try {
      await updateDoc(doc(db, 'agent_payment_submissions', sub.id), {
        status: 'rejected',
        rejectedAt: new Date().toISOString(),
        updatedAt: serverTimestamp(),
      });
      onToast('success', 'Payment confirmation marked rejected.');
    } catch (err: any) {
      onToast('error', err?.message || 'Failed to update confirmation.');
    } finally {
      setSubmissionBusyId(null);
    }
  };

  const menuItems: Array<{
    id: AgentPageMenu;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    count?: number;
  }> = [
    { id: 'contract', label: 'Contract Rate', icon: BadgePercent },
    { id: 'bookings', label: 'Bookings', icon: FileText, count: matchedBookings.length },
    { id: 'commission', label: 'Commission', icon: HandCoins, count: pendingCommissionCount > 0 ? pendingCommissionCount : undefined },
    { id: 'settings', label: 'Settings', icon: Settings },
  ];

  return (
    <div className="space-y-6">
      {/* Top Breadcrumb & Agent Single-Page Header Card */}
      <div className="bg-white border border-[#EBE9E2] rounded-2xl overflow-hidden">
        {/* Breadcrumb & Status Row */}
        <div className="px-6 py-3.5 border-b border-slate-100 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 text-xs min-w-0">
            <button
              type="button"
              onClick={onClose}
              className="inline-flex items-center gap-1.5 font-semibold text-slate-600 hover:text-[#0F766E] transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#0F766E] rounded-md"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Back to Agents</span>
            </button>
            <span className="text-slate-300" aria-hidden="true">
              /
            </span>
            <span className="font-medium text-slate-900 truncate">{agent.name}</span>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <span className="hidden sm:inline text-xs text-slate-500 tabular-nums">
              {agent.paymentMode.replace('_', ' ')}
              {agent.creditLimitIDR > 0 ? ` · Limit ${formatIdr(agent.creditLimitIDR)}` : ''}
            </span>
            {onToggleStatus && agent.source === 'agents' ? (
              <button
                type="button"
                onClick={() => onToggleStatus(agent)}
                className={cn(
                  'px-3 py-1 rounded-lg text-xs font-semibold border transition-colors cursor-pointer whitespace-nowrap focus-visible:outline-2 focus-visible:outline-[#0F766E]',
                  agent.status === 'active'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-700 hover:bg-emerald-100'
                    : 'bg-slate-100 border-slate-200 text-slate-600 hover:bg-slate-200'
                )}
              >
                {agent.status === 'active' ? 'Active' : 'Paused'}
              </button>
            ) : (
              <span
                className={cn(
                  'text-xs font-semibold',
                  agent.status === 'active' ? 'text-emerald-700' : 'text-slate-500'
                )}
              >
                {agent.status === 'active' ? 'Active' : 'Paused'}
              </span>
            )}
          </div>
        </div>

        {/* Agent Identity & Quick Contact Reference */}
        <div className="px-6 py-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="flex items-start gap-3.5 min-w-0">
            <div className="h-11 w-11 rounded-xl bg-[#F0FDFA] border border-[#99F6E4] text-[#0F766E] flex items-center justify-center shrink-0 mt-0.5">
              <Building2 className="h-5 w-5" />
            </div>
            <div className="min-w-0 space-y-1">
              <div className="flex items-baseline gap-2.5 flex-wrap">
                <h1 className="text-xl font-bold text-slate-950 tracking-tight truncate">
                  {agent.name}
                </h1>
                <span className="font-mono text-xs font-semibold text-slate-500 tabular-nums">
                  {agent.code}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
                <span className="font-medium text-slate-700">{agent.companyName}</span>
                <span aria-hidden="true">·</span>
                <span>{agent.channelType}</span>
                <span aria-hidden="true">·</span>
                <span className="font-medium text-[#0F766E]">
                  {contractMode === 'commission' ? 'Commission Contract' : 'Net Rate Contract'}
                </span>
                {agent.contactPerson && agent.contactPerson !== agent.name && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>PIC: {agent.contactPerson}</span>
                  </>
                )}
              </div>
            </div>
          </div>

          {/* Quiet scannable Contact & Bank summary */}
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-slate-600 lg:justify-end">
            {agent.phone && (
              <span className="inline-flex items-center gap-1.5 tabular-nums whitespace-nowrap">
                <Phone className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                <span>{agent.phone}</span>
              </span>
            )}
            {agent.email && (
              <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                <Mail className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                <span>{agent.email}</span>
              </span>
            )}
            {agent.bankAccountNumber ? (
              <span className="inline-flex items-center gap-1.5 tabular-nums whitespace-nowrap">
                <CreditCard className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                <span>
                  {agent.bankName || 'Bank'} · <span className="font-mono font-medium text-slate-800">{agent.bankAccountNumber}</span>
                </span>
              </span>
            ) : (
              <button
                type="button"
                onClick={() => setActiveMenu('settings')}
                className="inline-flex items-center gap-1.5 text-amber-700 hover:text-amber-800 font-medium cursor-pointer whitespace-nowrap"
              >
                <CreditCard className="h-3.5 w-3.5 shrink-0" />
                <span>Add bank account</span>
              </button>
            )}
          </div>
        </div>

        {/* Dedicated 4-Item Agent Menu Bar */}
        <nav
          aria-label="Agent sections"
          className="px-6 border-t border-slate-100 bg-[#FAF9F6]/60 flex items-center gap-1 overflow-x-auto"
        >
          {menuItems.map((item) => {
            const Icon = item.icon;
            const isActive = activeMenu === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveMenu(item.id)}
                className={cn(
                  'relative inline-flex items-center gap-2 px-4 py-3 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#0F766E]',
                  isActive
                    ? 'text-[#0F766E]'
                    : 'text-slate-600 hover:text-slate-950'
                )}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" />
                <span>{item.label}</span>
                {typeof item.count === 'number' && (
                  <span
                    className={cn(
                      'text-[11px] font-semibold tabular-nums',
                      isActive ? 'text-[#0F766E]' : 'text-slate-400'
                    )}
                  >
                    ({item.count})
                  </span>
                )}
                {isActive && (
                  <span className="absolute inset-x-2 bottom-0 h-0.5 rounded-t-full bg-[#0F766E]" />
                )}
              </button>
            );
          })}
        </nav>
      </div>

      {/* Pricing-Method-Aware KPI Summary Strip (shown on operational menus) */}
      {activeMenu !== 'settings' && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white border border-[#EBE9E2] rounded-xl p-4">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Booking Total
            </p>
            <p className="text-xl font-bold text-slate-950 tabular-nums mt-1">
              {formatIdr(stats?.grossIDR || 0)}
            </p>
            <p className="text-xs text-slate-500 tabular-nums mt-0.5">
              {stats?.bookingCount || 0} confirmed {stats?.bookingCount === 1 ? 'booking' : 'bookings'}
            </p>
          </div>

          <div
            className={cn(
              'rounded-xl p-4 border',
              contractMode === 'commission'
                ? 'bg-[#F0FDFA] border-[#99F6E4]'
                : 'bg-white border-[#EBE9E2]'
            )}
          >
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              {contractMode === 'commission' ? 'Pending Payout (Primary)' : 'Pending Payout'}
            </p>
            <p className="text-xl font-bold text-[#0F766E] tabular-nums mt-1">
              {formatIdr(stats?.pendingPayoutIDR || 0)}
            </p>
            <p className="text-xs text-slate-500 tabular-nums mt-0.5">
              Settled: {formatIdr(stats?.settledPayoutIDR || 0)}
            </p>
          </div>

          <div
            className={cn(
              'rounded-xl p-4 border',
              contractMode === 'net_rate'
                ? 'bg-amber-50/70 border-amber-300'
                : 'bg-white border-[#EBE9E2]'
            )}
          >
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              {contractMode === 'net_rate' ? 'Pending Payment AR (Primary)' : 'Pending Payment'}
            </p>
            <p className="text-xl font-bold text-amber-700 tabular-nums mt-1">
              {formatIdr(stats?.pendingPaymentIDR || 0)}
            </p>
            <p className="text-xs text-slate-500 mt-0.5">Unpaid / invoiced bookings</p>
          </div>

          <div className="bg-white border border-[#EBE9E2] rounded-xl p-4">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Contract &amp; POS Comm
            </p>
            <p className="text-xl font-bold text-slate-950 mt-1 tabular-nums">
              {contractMode === 'commission' ? `${agent.commissionRatePct}% Comm` : 'Contract Net'}
            </p>
            <p className="text-xs text-[#0F766E] font-semibold tabular-nums mt-0.5">
              On-Site POS: {onSiteCommissionPct}% Comm Only
            </p>
          </div>
        </div>
      )}

      {/* ============================================================
          MENU 1: CONTRACT RATE
         ============================================================ */}
      {activeMenu === 'contract' && (
        <div className="bg-white border border-[#EBE9E2] rounded-2xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-slate-950">
                Pre-Booking Contract &amp; On-Site POS Commission
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {contractMode === 'commission'
                  ? 'Pre-booking & on-site POS both use Published Rate with Commission %. Payout matures upon redemption.'
                  : 'Pre-bookings use Net Rate Credit Invoicing; On-Site POS add-ons strictly use Published Rate + POS Commission % (no Net Rate on POS).'}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 shrink-0">
              <div className="inline-flex p-1 bg-slate-100 rounded-xl border border-slate-200">
                <button
                  type="button"
                  onClick={() => setContractMode('commission')}
                  className={cn(
                    'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap',
                    contractMode === 'commission'
                      ? 'bg-[#0F766E] text-white'
                      : 'text-slate-600 hover:text-slate-950'
                  )}
                >
                  <BadgePercent className="h-3.5 w-3.5" />
                  <span>Commission</span>
                </button>
                <button
                  type="button"
                  onClick={() => setContractMode('net_rate')}
                  className={cn(
                    'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap',
                    contractMode === 'net_rate'
                      ? 'bg-[#0F766E] text-white'
                      : 'text-slate-600 hover:text-slate-950'
                  )}
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>Net Rate</span>
                </button>
              </div>

              <button
                type="button"
                disabled={savingContracts}
                onClick={handleSaveContracts}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-50 text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
              >
                {savingContracts ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="h-3.5 w-3.5" />
                )}
                <span>Save Contract</span>
              </button>
            </div>
          </div>

          {/* Bulk Contract Tools + Product Filters */}
          <div className="px-6 py-3.5 bg-[#FAF9F6] border-b border-slate-200 flex flex-col xl:flex-row xl:items-center xl:justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="relative w-56">
                <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={productSearch}
                  onChange={(e) => setProductSearch(e.target.value)}
                  placeholder="Filter active products..."
                  className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-slate-200 bg-white text-xs outline-none focus:border-[#0F766E]"
                />
              </div>
              <div className="inline-flex items-center gap-1 p-0.5 bg-white border border-slate-200 rounded-lg">
                {(['all', 'package', 'tour', 'boat', 'watersport', 'fnb'] as const).map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setProductCategoryFilter(cat)}
                    className={cn(
                      'px-2.5 py-1 rounded-md text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors',
                      productCategoryFilter === cat
                        ? 'bg-slate-900 text-white'
                        : 'text-slate-600 hover:text-slate-950'
                    )}
                  >
                    {cat === 'all' ? 'All' : CATEGORY_LABEL_MAP[cat]}
                  </button>
                ))}
              </div>
              <div className="inline-flex items-center gap-1 p-0.5 bg-white border border-slate-200 rounded-lg">
                {(
                  [
                    { id: 'all', label: `All (${contractInclusionCounts.total})` },
                    { id: 'included', label: `Included (${contractInclusionCounts.included})` },
                    { id: 'excluded', label: `Excluded (${contractInclusionCounts.excluded})` },
                  ] as const
                ).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setContractInclusionFilter(f.id)}
                    className={cn(
                      'px-2.5 py-1 rounded-md text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors',
                      contractInclusionFilter === f.id
                        ? f.id === 'excluded'
                          ? 'bg-rose-600 text-white'
                          : 'bg-[#0F766E] text-white'
                        : 'text-slate-600 hover:text-slate-950'
                    )}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <div className="flex items-center gap-1.5 bg-[#F0FDFA] border border-[#99F6E4] rounded-lg px-2.5 py-1">
                <span className="text-xs font-semibold text-[#115E59] whitespace-nowrap">
                  On-Site POS Comm:
                </span>
                <input
                  type="number"
                  min={0}
                  max={100}
                  step="0.5"
                  value={onSiteCommissionPct}
                  onChange={(e) => setOnSiteCommissionPct(e.target.value)}
                  className="w-14 px-1.5 py-0.5 text-right text-xs font-bold text-[#0F766E] bg-white border border-[#99F6E4] rounded tabular-nums outline-none"
                />
                <span className="text-xs font-bold text-[#0F766E]">%</span>
              </div>

              {contractMode === 'commission' ? (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-semibold text-slate-600">Bulk:</span>
                  <div className="flex items-center border border-slate-200 rounded-lg bg-white overflow-hidden">
                    <input
                      type="number"
                      min={0}
                      max={100}
                      step="0.5"
                      value={bulkCommissionPct}
                      onChange={(e) => setBulkCommissionPct(e.target.value)}
                      className="w-16 px-2.5 py-1 text-xs font-bold text-[#0F766E] tabular-nums outline-none"
                    />
                    <span className="px-2 text-xs font-semibold text-slate-400 bg-slate-50 border-l border-slate-200 py-1">
                      %
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={handleApplyBulkCommission}
                    className="px-3 py-1.5 rounded-lg border border-[#99F6E4] bg-[#F0FDFA] hover:bg-[#CCFBF1] text-[#0F766E] text-xs font-semibold cursor-pointer whitespace-nowrap"
                  >
                    Apply All
                  </button>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex items-center border border-slate-200 rounded-lg bg-white overflow-hidden">
                    <input
                      type="number"
                      min={0}
                      max={100}
                      step="0.5"
                      value={bulkDiscountPct}
                      onChange={(e) => setBulkDiscountPct(e.target.value)}
                      className="w-14 px-2 py-1 text-xs font-bold text-[#0F766E] tabular-nums outline-none"
                    />
                    <span className="px-2 text-xs font-semibold text-slate-400 bg-slate-50 border-l border-slate-200 py-1">
                      % off
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleGenerateContractNetRates('discount')}
                    className="px-3 py-1.5 rounded-lg border border-[#99F6E4] bg-[#F0FDFA] hover:bg-[#CCFBF1] text-[#0F766E] text-xs font-semibold cursor-pointer whitespace-nowrap"
                  >
                    Gen Net
                  </button>
                  <button
                    type="button"
                    onClick={() => handleGenerateContractNetRates('base_net')}
                    className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer whitespace-nowrap"
                  >
                    Base Net
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Category Include / Exclude Toggles */}
          <div className="px-6 py-2.5 bg-white border-b border-slate-200 flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 mr-1">
              Categories in contract:
            </span>
            {(['package', 'tour', 'boat', 'watersport', 'fnb'] as const).map((cat) => {
              const isExcluded = draftExcludedCategories.includes(cat);
              const catCount = resolvedProductRows.filter((r) => r.product.categoryKey === cat).length;
              return (
                <button
                  key={cat}
                  type="button"
                  onClick={() => toggleCategoryExclusion(cat)}
                  className={cn(
                    'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap',
                    isExcluded
                      ? 'bg-rose-50 border-rose-200 text-rose-700 line-through'
                      : 'bg-[#F0FDFA] border-[#99F6E4] text-[#0F766E] hover:bg-[#CCFBF1]'
                  )}
                  title={isExcluded ? `Click to include ${CATEGORY_LABEL_MAP[cat]}` : `Click to exclude ${CATEGORY_LABEL_MAP[cat]}`}
                >
                  <span
                    className={cn(
                      'w-1.5 h-1.5 rounded-full',
                      isExcluded ? 'bg-rose-500' : 'bg-[#0F766E]'
                    )}
                  />
                  <span>{CATEGORY_LABEL_MAP[cat]}</span>
                  <span className="text-[10px] opacity-75 no-underline">({catCount})</span>
                </button>
              );
            })}
            <span className="text-[11px] text-slate-400 ml-auto hidden sm:inline">
              Excluded categories &amp; products are hidden from this agent&apos;s portal. Click Save Contract to apply.
            </span>
          </div>

          {/* Full-Page Product Contract Table */}
          {loadingProducts ? (
            <div className="p-10 flex items-center justify-center gap-2 text-xs text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin text-[#0F766E]" />
              <span>Pulling active products from catalog...</span>
            </div>
          ) : filteredProductRows.length === 0 ? (
            <div className="p-10 text-center space-y-2">
              <Package className="h-7 w-7 text-slate-300 mx-auto" />
              <p className="text-xs font-semibold text-slate-700">No active products match your filter</p>
              <p className="text-xs text-slate-500">
                Add products in Package, Tour, Boat, Watersport, or F&amp;B to configure per-product agent contracts.
              </p>
            </div>
          ) : (
            <table className="w-full text-left text-xs tabular-nums">
              <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="py-3 pl-6 pr-2 w-24">Include</th>
                  <th className="py-3 px-3">Product</th>
                  <th className="py-3 px-3">Category</th>
                  <th className="py-3 px-3 text-right">Published Rate</th>
                  {contractMode === 'commission' ? (
                    <>
                      <th className="py-3 px-3 text-right">Commission (%)</th>
                      <th className="py-3 px-6 text-right">Commission Value</th>
                    </>
                  ) : (
                    <>
                      <th className="py-3 px-3 text-right">Pre-Book Net (IDR)</th>
                      <th className="py-3 px-3 text-right">On-Site POS Comm (%)</th>
                      <th className="py-3 px-6 text-right">Net Margin</th>
                    </>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredProductRows.map(({ product, commissionPct, netRate, commIDR, marginPct, isCatExcluded, isProdExcluded, isExcluded }) => (
                  <tr
                    key={product.id}
                    className={cn(
                      'transition-colors',
                      isExcluded ? 'bg-rose-50/35 opacity-70' : 'hover:bg-slate-50/70'
                    )}
                  >
                    <td className="py-3 pl-6 pr-2 whitespace-nowrap">
                      {isCatExcluded ? (
                        <button
                          type="button"
                          onClick={() => toggleCategoryExclusion(product.categoryKey)}
                          className="px-2 py-1 rounded-md border border-rose-200 bg-rose-50 text-rose-700 text-[10px] font-semibold cursor-pointer whitespace-nowrap"
                          title="Excluded by category. Click to re-include category."
                        >
                          Cat. Off
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => toggleProductExclusion(product.id)}
                          aria-pressed={!isProdExcluded}
                          className={cn(
                            'px-2.5 py-1 rounded-md border text-[11px] font-semibold cursor-pointer transition-colors whitespace-nowrap',
                            isProdExcluded
                              ? 'border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100'
                              : 'border-[#99F6E4] bg-[#F0FDFA] text-[#0F766E] hover:bg-[#CCFBF1]'
                          )}
                        >
                          {isProdExcluded ? 'Excluded' : 'Included'}
                        </button>
                      )}
                    </td>
                    <td className="py-3 px-3">
                      <p className={cn('font-semibold', isExcluded ? 'text-slate-500 line-through' : 'text-slate-900')}>
                        {product.name}
                      </p>
                      <p className="text-[11px] font-mono text-slate-400">
                        {product.sku} · {product.unitLabel}
                      </p>
                    </td>
                    <td className="py-3 px-3 text-slate-600 font-medium whitespace-nowrap">
                      {CATEGORY_LABEL_MAP[product.categoryKey]}
                    </td>
                    <td className="py-3 px-3 text-right font-medium text-slate-700 whitespace-nowrap">
                      {formatIdr(product.publishedPrice)}
                    </td>

                    {contractMode === 'commission' ? (
                      <>
                        <td className="py-3 px-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center border border-slate-200 rounded-lg bg-white focus-within:border-[#0F766E] overflow-hidden">
                            <input
                              type="number"
                              min={0}
                              max={100}
                              step="0.5"
                              disabled={isExcluded}
                              value={commissionPct}
                              onChange={(e) => updateProductCommission(product, e.target.value)}
                              className="w-16 px-2 py-1.5 text-right text-xs font-bold text-[#0F766E] outline-none disabled:opacity-50"
                            />
                            <span className="px-2 text-[11px] text-slate-400 bg-slate-50 border-l border-slate-200 py-1.5">
                              %
                            </span>
                          </div>
                        </td>
                        <td className="py-3 px-6 text-right font-bold text-[#0F766E] whitespace-nowrap">
                          {isExcluded ? '—' : formatIdr(commIDR)}
                        </td>
                      </>
                    ) : (
                      <>
                        <td className="py-3 px-3 text-right whitespace-nowrap">
                          <input
                            type="number"
                            min={0}
                            step="1000"
                            disabled={isExcluded}
                            value={netRate}
                            onChange={(e) => updateProductNetRate(product, e.target.value)}
                            className="w-28 px-2.5 py-1.5 text-right rounded-lg border border-slate-200 bg-white focus:border-[#0F766E] text-xs font-bold text-slate-950 outline-none disabled:opacity-50"
                          />
                        </td>
                        <td className="py-3 px-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center border border-[#99F6E4] rounded-lg bg-[#F0FDFA]/60 focus-within:border-[#0F766E] overflow-hidden">
                            <input
                              type="number"
                              min={0}
                              max={100}
                              step="0.5"
                              disabled={isExcluded}
                              value={commissionPct}
                              onChange={(e) => updateProductCommission(product, e.target.value)}
                              className="w-14 px-2 py-1.5 text-right text-xs font-bold text-[#0F766E] bg-transparent outline-none disabled:opacity-50"
                            />
                            <span className="px-1.5 text-[11px] text-[#0F766E] border-l border-[#99F6E4] py-1.5">
                              %
                            </span>
                          </div>
                        </td>
                        <td className="py-3 px-6 text-right whitespace-nowrap">
                          {isExcluded ? (
                            <span className="text-slate-400 font-semibold">—</span>
                          ) : (
                            <span
                              className={cn(
                                'font-semibold',
                                marginPct >= 0 ? 'text-[#0F766E]' : 'text-rose-600'
                              )}
                            >
                              {marginPct}% ({formatIdr(product.publishedPrice - netRate)})
                            </span>
                          )}
                        </td>
                      </>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {/* ============================================================
          MENU 2: BOOKINGS (with Bookings + Invoices & AR sub-views)
         ============================================================ */}
      {activeMenu === 'bookings' && (
        <div className="bg-white border border-[#EBE9E2] rounded-2xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-xl w-fit">
              <button
                type="button"
                onClick={() => setBookingsSubView('bookings')}
                className={cn(
                  'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors',
                  bookingsSubView === 'bookings'
                    ? 'bg-white text-slate-950 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-950'
                )}
              >
                <FileText className="h-3.5 w-3.5" />
                <span>Bookings ({matchedBookings.length})</span>
              </button>
              <button
                type="button"
                onClick={() => setBookingsSubView('invoices')}
                className={cn(
                  'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors',
                  bookingsSubView === 'invoices'
                    ? 'bg-white text-slate-950 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-950'
                )}
              >
                <Receipt className="h-3.5 w-3.5" />
                <span>Invoices &amp; AR ({invoiceRows.length})</span>
                {pendingPaymentSubCount > 0 && (
                  <span className="ml-1 px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-bold">
                    {pendingPaymentSubCount} proof
                  </span>
                )}
              </button>
            </div>

            {bookingsSubView === 'bookings' ? (
              <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
                {(['active', 'completed', 'cancelled', 'all'] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setBookingFilter(f)}
                    className={cn(
                      'px-2.5 py-1 rounded-md text-xs font-semibold capitalize cursor-pointer whitespace-nowrap transition-colors',
                      bookingFilter === f
                        ? 'bg-[#0F766E] text-white'
                        : 'text-slate-600 hover:text-slate-950'
                    )}
                  >
                    {f === 'all' ? 'All Bookings' : f}
                  </button>
                ))}
              </div>
            ) : (
              <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
                {(['sent', 'paid', 'cancelled', 'all'] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setInvoiceFilter(f)}
                    className={cn(
                      'px-2.5 py-1 rounded-md text-xs font-semibold capitalize cursor-pointer whitespace-nowrap transition-colors',
                      invoiceFilter === f
                        ? 'bg-[#0F766E] text-white'
                        : 'text-slate-600 hover:text-slate-950'
                    )}
                  >
                    {f === 'all' ? 'All Invoices' : f}
                  </button>
                ))}
              </div>
            )}
          </div>

          {bookingsSubView === 'bookings' ? (
            filteredBookings.length === 0 ? (
              <div className="p-10 text-center text-xs text-slate-500">
                No {bookingFilter === 'all' ? '' : bookingFilter} bookings found for {agent.name}.
              </div>
            ) : (
              <table className="w-full text-left text-xs tabular-nums">
                <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="py-3 px-6">Booking ID</th>
                    <th className="py-3 px-3">Guest &amp; Trip Date</th>
                    <th className="py-3 px-3">Product</th>
                    <th className="py-3 px-3 text-right">Amount</th>
                    <th className="py-3 px-3 text-right">Status</th>
                    <th className="py-3 px-6 text-right">Invoice</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredBookings.map((b) => {
                    const pmMeta = getPaymentStatusMeta(b.paymentStatus);
                    const pax =
                      Number(b.participants?.adults || 0) +
                      Number(b.participants?.children || 0);
                    return (
                      <tr key={b.id} className="hover:bg-slate-50/70 transition-colors">
                        <td className="py-3 px-6 font-mono font-semibold text-slate-900 whitespace-nowrap">
                          #{b.id.slice(-6).toUpperCase()}
                        </td>
                        <td className="py-3 px-3">
                          <p className="font-semibold text-slate-900">
                            {b.customerData?.fullName || 'Guest'}
                          </p>
                          <p className="text-[11px] text-slate-500">
                            {String(b.date || '').slice(0, 10)} · {pax || 1} pax
                          </p>
                        </td>
                        <td className="py-3 px-3 text-slate-700 max-w-[260px] truncate">
                          {b.tourTitle || b.packageName || 'Tour Booking'}
                        </td>
                        <td className="py-3 px-3 text-right font-semibold text-slate-950 whitespace-nowrap">
                          {formatIdr(Number(b.totalAmount || (b as any).totalPrice || 0))}
                        </td>
                        <td className="py-3 px-3 text-right whitespace-nowrap">
                          <span className="capitalize font-semibold text-slate-700">
                            {b.redeemed ? 'Completed' : b.status.replace('_', ' ')}
                          </span>
                          <span className={cn('ml-2 text-[11px] font-semibold', pmMeta.textClass)}>
                            · {pmMeta.shortLabel}
                          </span>
                        </td>
                        <td className="py-3 px-6 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => setInvoiceModalBooking(b)}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 hover:border-[#0F766E] text-xs font-semibold text-slate-800 transition-colors cursor-pointer"
                          >
                            <FileText className="h-3.5 w-3.5 text-[#0F766E]" />
                            <span>Invoice</span>
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )
          ) : (
            <div>
              {matchedPaymentSubmissions.length > 0 && (
                <div className="px-6 py-4 border-b border-slate-200 bg-amber-50/40 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <p className="text-xs font-bold text-slate-900">
                        Agent Payment Confirmations ({matchedPaymentSubmissions.length})
                      </p>
                      <p className="text-[11px] text-slate-600">
                        Submitted from the Agent Partner Portal. Verifying automatically records receipts &amp; updates invoice balances.
                      </p>
                    </div>
                  </div>
                  <div className="space-y-2">
                    {matchedPaymentSubmissions.slice(0, 8).map((sub) => {
                      const isPending =
                        !sub.status ||
                        sub.status === 'pending' ||
                        sub.status === 'pending_verification';
                      const isBusy = submissionBusyId === sub.id;
                      const invNums: string[] = Array.isArray(sub.invoiceNumbers) ? sub.invoiceNumbers : [];
                      const refDisplay =
                        sub.transferReference || sub.referenceCode || sub.referenceNumber || 'No ref';
                      const dateDisplay =
                        sub.transferDate || sub.paymentDate || String(sub.createdAt || '').slice(0, 10);
                      const senderDisplay =
                        sub.senderAccountName || sub.senderName || '';
                      const proofLink = sub.proofUrl || sub.receiptUrl || '';
                      return (
                        <div
                          key={sub.id}
                          className="rounded-xl border border-slate-200 bg-white px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                        >
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex flex-wrap items-center gap-2 text-xs">
                              <span className="font-bold text-slate-950 tabular-nums">
                                {formatIdr(Number(sub.amountIDR || 0))}
                              </span>
                              <span className="text-slate-400">·</span>
                              <span className="font-semibold text-slate-700">{sub.paymentMethod || 'Bank Transfer'}</span>
                              <span className="text-slate-400">·</span>
                              <span className="font-mono text-slate-600">{refDisplay}</span>
                              <span
                                className={cn(
                                  'text-[11px] font-bold uppercase tracking-wide',
                                  sub.status === 'verified'
                                    ? 'text-emerald-700'
                                    : sub.status === 'rejected'
                                      ? 'text-rose-700'
                                      : 'text-amber-700'
                                )}
                              >
                                {sub.status === 'verified'
                                  ? 'Verified'
                                  : sub.status === 'rejected'
                                    ? 'Rejected'
                                    : 'Pending Verification'}
                              </span>
                            </div>
                            <p className="text-[11px] text-slate-500">
                              Date: {dateDisplay}
                              {senderDisplay
                                ? ` · Sender: ${senderDisplay}${sub.senderBank ? ` (${sub.senderBank})` : ''}`
                                : ''}
                              {invNums.length > 0 ? ` · Invoices: ${invNums.join(', ')}` : ''}
                            </p>
                            {sub.notes && (
                              <p className="text-[11px] text-slate-600 italic">{sub.notes}</p>
                            )}
                            {proofLink && (isSafeHttpUrl(proofLink) || (proofLink.startsWith('/') && !proofLink.startsWith('//'))) && (
                              <a
                                href={proofLink}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-block text-[11px] font-semibold text-[#0F766E] hover:underline"
                              >
                                View Payment Proof
                              </a>
                            )}
                          </div>
                          {canProcessPayments && isPending && (
                            <div className="flex items-center gap-2 shrink-0">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleVerifyPaymentSubmission(sub)}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0F766E] hover:bg-[#0D655E] text-white text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                              >
                                {isBusy ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <CheckCircle2 className="h-3.5 w-3.5" />
                                )}
                                <span>Verify &amp; Record</span>
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleRejectPaymentSubmission(sub)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-rose-50 hover:text-rose-700 text-slate-600 text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                              >
                                <XCircle className="h-3.5 w-3.5" />
                                <span>Reject</span>
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {filteredInvoiceRows.length === 0 ? (
                <div className="p-10 text-center text-xs text-slate-500">
                  No {invoiceFilter === 'all' ? '' : invoiceFilter} invoices found for {agent.name}.
                </div>
              ) : (
                <table className="w-full text-left text-xs tabular-nums">
                  <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    <tr>
                      <th className="py-3 px-6">Invoice #</th>
                      <th className="py-3 px-3">Booking / Guest</th>
                      <th className="py-3 px-3">Due Date</th>
                      <th className="py-3 px-3 text-right">Billed Total</th>
                      <th className="py-3 px-3 text-right">Balance Due</th>
                      <th className="py-3 px-3">Status</th>
                      <th className="py-3 px-6 text-right">Action</th>
                    </tr>
                  </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredInvoiceRows.map((inv) => {
                  const isBusy = invoiceBusyId === inv.booking.id;
                  return (
                    <tr key={inv.booking.id} className="hover:bg-slate-50/70 transition-colors">
                      <td className="py-3 px-6 font-mono font-semibold text-slate-900 whitespace-nowrap">
                        {inv.invoiceNumber}
                      </td>
                      <td className="py-3 px-3">
                        <p className="font-semibold text-slate-900">
                          {inv.booking.customerData?.fullName || 'Guest'}
                        </p>
                        <p className="text-[11px] text-slate-500 truncate max-w-[220px]">
                          #{inv.booking.id.slice(-6).toUpperCase()} · {inv.booking.tourTitle}
                        </p>
                      </td>
                      <td className="py-3 px-3 text-slate-600 whitespace-nowrap">{inv.dueDate}</td>
                      <td className="py-3 px-3 text-right font-semibold text-slate-900 whitespace-nowrap">
                        {formatIdr(inv.billableTotal)}
                      </td>
                      <td className="py-3 px-3 text-right font-bold text-amber-700 whitespace-nowrap">
                        {inv.balanceDue > 0 ? formatIdr(inv.balanceDue) : '—'}
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <span
                          className={cn(
                            'text-xs font-semibold',
                            inv.categoryStatus === 'cancelled'
                              ? 'text-rose-700'
                              : inv.statusMeta.textClass
                          )}
                        >
                          {inv.categoryStatus === 'cancelled' ? 'Cancelled' : inv.statusMeta.label}
                        </span>
                      </td>
                      <td className="py-3 px-6 text-right whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => setInvoiceModalBooking(inv.booking)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 hover:border-[#0F766E] text-slate-800 text-[11px] font-semibold cursor-pointer"
                          >
                            <FileText className="h-3 w-3 text-[#0F766E]" />
                            <span>Invoice</span>
                          </button>
                          {canProcessPayments && inv.categoryStatus === 'sent' && (
                            <>
                              {inv.booking.paymentStatus === 'pending' && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleMarkInvoiceSent(inv.booking)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-blue-200 bg-blue-50 hover:bg-blue-100 text-blue-700 text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                                >
                                  <span>Send</span>
                                  <ArrowRight className="h-3 w-3" />
                                </button>
                              )}
                              {inv.balanceDue > 0 && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleMarkInvoicePaid(inv.booking, inv.balanceDue)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#0F766E] hover:bg-[#115E59] text-white text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                                >
                                  {isBusy ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                  ) : (
                                    <Check className="h-3 w-3" />
                                  )}
                                  <span>Mark Paid</span>
                                </button>
                              )}
                            </>
                          )}
                          {inv.categoryStatus === 'paid' && (
                            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700">
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              <span>Settled</span>
                            </span>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
              )}
            </div>
          )}
        </div>
      )}

      {/* ============================================================
          MENU 3: COMMISSION & PAYOUTS
         ============================================================ */}
      {activeMenu === 'commission' && (
        <div className="bg-white border border-[#EBE9E2] rounded-2xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-slate-950">
                Commission &amp; Payout Ledger
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {agent.bankAccountNumber ? (
                  <>
                    Payout destination: <span className="font-medium text-slate-700">{agent.bankName || 'Bank'}</span> ·{' '}
                    <span className="font-mono font-medium text-slate-800 tabular-nums">{agent.bankAccountNumber}</span>
                    {agent.bankAccountHolder ? ` (${agent.bankAccountHolder})` : ''}
                  </>
                ) : (
                  <>
                    No payout bank account configured yet.{' '}
                    <button
                      type="button"
                      onClick={() => setActiveMenu('settings')}
                      className="font-semibold text-[#0F766E] hover:underline cursor-pointer"
                    >
                      Set up in Settings
                    </button>
                  </>
                )}
              </p>
            </div>

            <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit shrink-0">
              {(['pending', 'settled', 'all'] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setPayoutFilter(f)}
                  className={cn(
                    'px-2.5 py-1 rounded-md text-xs font-semibold capitalize cursor-pointer whitespace-nowrap transition-colors',
                    payoutFilter === f
                      ? 'bg-[#0F766E] text-white'
                      : 'text-slate-600 hover:text-slate-950'
                  )}
                >
                  {f === 'all' ? 'All History' : f}
                </button>
              ))}
            </div>
          </div>

          {/* Commission Breakdown Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-slate-200 border-b border-slate-200 bg-[#FAF9F6]/70">
            <div className="px-6 py-3.5">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Total Earned Commission
              </p>
              <p className="text-base font-bold text-slate-950 tabular-nums mt-0.5">
                {formatIdr(stats?.commissionIDR || 0)}
              </p>
            </div>
            <div className="px-6 py-3.5">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Pending Payout
              </p>
              <p className="text-base font-bold text-[#0F766E] tabular-nums mt-0.5">
                {formatIdr(stats?.pendingPayoutIDR || 0)}
              </p>
            </div>
            <div className="px-6 py-3.5">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Settled Payouts
              </p>
              <p className="text-base font-bold text-emerald-700 tabular-nums mt-0.5">
                {formatIdr(stats?.settledPayoutIDR || 0)}
              </p>
            </div>
          </div>

          {contractMode === 'net_rate' && filteredPayoutRows.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-500 max-w-lg mx-auto">
              Pre-bookings use <span className="font-semibold text-slate-800">Net Rate</span> Credit Invoicing. Commissions from guests&apos; redeemed <span className="font-semibold text-[#0F766E]">On-Site POS Add-Ons</span> will appear here automatically.
            </div>
          ) : filteredPayoutRows.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-500">
              No {payoutFilter === 'all' ? '' : payoutFilter} commission payouts recorded for {agent.name}.
            </div>
          ) : (
            <table className="w-full text-left text-xs tabular-nums">
              <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="py-3 px-6">Reference / Booking</th>
                  <th className="py-3 px-3">Date</th>
                  <th className="py-3 px-3">Settlement / Trigger</th>
                  <th className="py-3 px-3 text-right">Amount</th>
                  <th className="py-3 px-6 text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredPayoutRows.map((row) => (
                  <tr key={row.key} className="hover:bg-slate-50/70 transition-colors">
                    <td className="py-3 px-6">
                      <p className="font-semibold text-slate-900">{row.refLabel}</p>
                      <p className="text-[11px] text-slate-500">{row.subLabel}</p>
                    </td>
                    <td className="py-3 px-3 text-slate-600 whitespace-nowrap">{row.date}</td>
                    <td className="py-3 px-3 text-slate-700">{row.methodLabel}</td>
                    <td className="py-3 px-3 text-right font-bold text-[#0F766E] whitespace-nowrap">
                      {formatIdr(row.amountIDR)}
                    </td>
                    <td className="py-3 px-6 text-right whitespace-nowrap">
                      <span
                        className={cn(
                          'text-xs font-semibold',
                          row.status === 'settled' ? 'text-emerald-700' : 'text-amber-700'
                        )}
                      >
                        {row.badgeLabel}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {/* ============================================================
          MENU 4: SETTINGS (Profile, Contract Defaults, Banking & Status)
         ============================================================ */}
      {activeMenu === 'settings' && (
        <form onSubmit={handleSaveSettings} className="space-y-6">
          {/* Profile & Contact Card */}
          <div className="bg-white border border-[#EBE9E2] rounded-2xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
              <div>
                <h2 className="text-sm font-bold text-slate-950 flex items-center gap-2">
                  <UserCheck className="h-4 w-4 text-[#0F766E]" />
                  <span>Profile &amp; Contact Information</span>
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Update agent identity, company details, and primary contact channels.
                </p>
              </div>
              <button
                type="submit"
                disabled={savingSettings}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-50 text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
              >
                {savingSettings ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="h-3.5 w-3.5" />
                )}
                <span>Save Settings</span>
              </button>
            </div>

            <div className="p-6 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-slate-700 block">Agent ID / Code</label>
                  <input
                    type="text"
                    value={settingsCode}
                    onChange={(e) => setSettingsCode(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-mono tabular-nums outline-none focus:border-[#0F766E] focus:bg-white"
                  />
                </div>
                <div className="sm:col-span-2 space-y-1.5">
                  <label className="text-xs font-semibold text-slate-700 block">Agent Name *</label>
                  <input
                    required
                    type="text"
                    value={settingsName}
                    onChange={(e) => setSettingsName(e.target.value)}
                    placeholder="e.g. Bali Tropic Tours"
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm outline-none focus:border-[#0F766E] focus:bg-white"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-slate-700 block">Channel</label>
                  <select
                    value={settingsChannel}
                    onChange={(e) => setSettingsChannel(e.target.value as any)}
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm outline-none focus:border-[#0F766E] focus:bg-white cursor-pointer"
                  >
                    <option value="AGENT">Travel Agent</option>
                    <option value="OTA">OTA Partner</option>
                    <option value="HOTEL">Hotel Concierge</option>
                    <option value="CORPORATE">Corporate</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-slate-700 block">Company / Agency</label>
                  <input
                    type="text"
                    value={settingsCompany}
                    onChange={(e) => setSettingsCompany(e.target.value)}
                    placeholder="PT Bali Wisata..."
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm outline-none focus:border-[#0F766E] focus:bg-white"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-slate-700 block">Contact Person (PIC)</label>
                  <input
                    type="text"
                    value={settingsContactPerson}
                    onChange={(e) => setSettingsContactPerson(e.target.value)}
                    placeholder="e.g. Made Putra"
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm outline-none focus:border-[#0F766E] focus:bg-white"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-slate-700 block">Email</label>
                  <input
                    type="email"
                    value={settingsEmail}
                    onChange={(e) => setSettingsEmail(e.target.value)}
                    placeholder="reservations@agency.com"
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm outline-none focus:border-[#0F766E] focus:bg-white"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-slate-700 block">Phone / WhatsApp</label>
                  <input
                    type="text"
                    value={settingsPhone}
                    onChange={(e) => setSettingsPhone(e.target.value)}
                    placeholder="+62 812..."
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm tabular-nums outline-none focus:border-[#0F766E] focus:bg-white"
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Contract Defaults & Banking Grid */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Contract & Payment Terms */}
            <div className="lg:col-span-7 bg-white border border-[#EBE9E2] rounded-2xl p-6 space-y-4">
              <div>
                <h3 className="text-sm font-bold text-slate-950">Contract Defaults &amp; Payment Terms</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Configure default pricing mode, credit limit, and settlement terms.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-slate-700 block">Pre-Booking Contract</label>
                  <select
                    value={settingsContractMode}
                    onChange={(e) => setSettingsContractMode(e.target.value as 'commission' | 'net_rate')}
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm outline-none focus:border-[#0F766E] focus:bg-white cursor-pointer"
                  >
                    <option value="commission">Commission (%)</option>
                    <option value="net_rate">Net Rate</option>
                  </select>
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-slate-700 block">
                    {settingsContractMode === 'net_rate' ? 'Base Margin (%)' : 'Pre-Book Comm (%)'}
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    step="0.5"
                    value={settingsCommissionPct}
                    onChange={(e) => setSettingsCommissionPct(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-bold text-[#0F766E] tabular-nums outline-none focus:border-[#0F766E] focus:bg-white"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-[#0F766E] block">
                    On-Site POS Comm (%)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    step="0.5"
                    value={settingsOnSiteCommissionPct}
                    onChange={(e) => setSettingsOnSiteCommissionPct(e.target.value)}
                    className="w-full rounded-xl border border-[#99F6E4] bg-[#F0FDFA] px-3 py-2 text-sm font-bold text-[#0F766E] tabular-nums outline-none focus:border-[#0F766E] focus:bg-white"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-slate-700 block">Payment Terms</label>
                  <select
                    value={settingsPayment}
                    onChange={(e) => setSettingsPayment(e.target.value as any)}
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm outline-none focus:border-[#0F766E] focus:bg-white cursor-pointer"
                  >
                    <option value="CREDIT_INVOICE">Credit Invoice (NET 14/30)</option>
                    <option value="DEPOSIT">Prepaid Deposit</option>
                    <option value="PREPAID">Pay per Booking</option>
                  </select>
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-slate-700 block">Credit Limit (IDR)</label>
                  <input
                    type="number"
                    min={0}
                    value={settingsCreditLimit}
                    onChange={(e) => setSettingsCreditLimit(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm tabular-nums outline-none focus:border-[#0F766E] focus:bg-white"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-700 block">Contract Notes</label>
                <input
                  type="text"
                  value={settingsNotes}
                  onChange={(e) => setSettingsNotes(e.target.value)}
                  placeholder="Contract note or settlement cycle..."
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm outline-none focus:border-[#0F766E] focus:bg-white"
                />
              </div>

              <div className="rounded-xl bg-[#F0FDFA] border border-[#99F6E4] px-3.5 py-2.5 text-xs text-[#115E59]">
                <strong>On-Site POS Policy:</strong> Even when Pre-Booking Contract is set to <strong>Net Rate</strong>, on-site POS add-on purchases by this agent&apos;s guests are charged at <strong>Published Rate</strong> and earn <strong>On-Site POS Commission (%)</strong> upon redemption.
              </div>
            </div>

            {/* Banking Details */}
            <div className="lg:col-span-5 bg-white border border-[#EBE9E2] rounded-2xl p-6 flex flex-col justify-between gap-4">
              <div className="space-y-4">
                <div>
                  <h3 className="text-sm font-bold text-slate-950 flex items-center gap-2">
                    <CreditCard className="h-4 w-4 text-[#0F766E]" />
                    <span>Banking &amp; Payout Details</span>
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Destination bank account for commission payouts and settlements.
                  </p>
                </div>

                <div className="space-y-3">
                  <div className="space-y-1.5">
                    <label className="text-xs font-semibold text-slate-700 block">Bank Name</label>
                    <input
                      type="text"
                      value={settingsBankName}
                      onChange={(e) => setSettingsBankName(e.target.value)}
                      placeholder="e.g. Bank Central Asia (BCA)"
                      className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm outline-none focus:border-[#0F766E] focus:bg-white"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-xs font-semibold text-slate-700 block">Account Number</label>
                    <input
                      type="text"
                      value={settingsBankAccount}
                      onChange={(e) => setSettingsBankAccount(e.target.value)}
                      placeholder="e.g. 7700251076"
                      className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-mono tabular-nums outline-none focus:border-[#0F766E] focus:bg-white"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-xs font-semibold text-slate-700 block">Account Holder</label>
                    <input
                      type="text"
                      value={settingsBankHolder}
                      onChange={(e) => setSettingsBankHolder(e.target.value)}
                      placeholder="e.g. PT Bali Adventours"
                      className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm outline-none focus:border-[#0F766E] focus:bg-white"
                    />
                  </div>
                </div>
              </div>

              <div className="pt-4 border-t border-slate-100 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={handleResetSettingsForm}
                  className="px-4 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
                >
                  Reset
                </button>
                <button
                  type="submit"
                  disabled={savingSettings}
                  className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-50 text-white text-xs font-semibold transition-colors cursor-pointer"
                >
                  {savingSettings ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Save className="h-3.5 w-3.5" />
                  )}
                  <span>Save Changes</span>
                </button>
              </div>
            </div>
          </div>

          {/* Account Status & Danger Zone */}
          {agent.source === 'agents' && (onToggleStatus || (canDeleteAgent && onDeleteAgent)) && (
            <div className="bg-white border border-[#EBE9E2] rounded-2xl p-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
              <div>
                <h3 className="text-sm font-bold text-slate-950">Account Status &amp; Management</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Temporarily pause this partner or remove the agent record from the directory.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                {onToggleStatus && (
                  <button
                    type="button"
                    onClick={() => onToggleStatus(agent)}
                    className="px-4 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer whitespace-nowrap"
                  >
                    {agent.status === 'active' ? 'Pause Agent' : 'Activate Agent'}
                  </button>
                )}

                {canDeleteAgent && onDeleteAgent && (
                  confirmDeleteStep ? (
                    <div className="inline-flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteStep(false)}
                        className="px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteAgent(agent)}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold cursor-pointer whitespace-nowrap"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        <span>Confirm Remove</span>
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteStep(true)}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-semibold cursor-pointer whitespace-nowrap"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>Remove Agent</span>
                    </button>
                  )
                )}
              </div>
            </div>
          )}
        </form>
      )}

      {/* Printable & Actionable Invoice Modal */}
      <BookingInvoiceModal
        booking={invoiceModalBooking}
        onClose={() => setInvoiceModalBooking(null)}
        canManage={canProcessPayments}
        onToast={onToast}
      />
    </div>
  );
}
