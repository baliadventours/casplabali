import React, { useEffect, useMemo, useState } from 'react';
import {
  collection,
  doc,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
} from 'firebase/firestore';
import {
  ArrowRight,
  BadgePercent,
  Building2,
  Check,
  CheckCircle2,
  CreditCard,
  Edit2,
  FileText,
  HandCoins,
  Loader2,
  Mail,
  Package,
  Phone,
  Receipt,
  Save,
  Search,
  Sparkles,
  UserCheck,
  X,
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
  onEditProfile: (agent: AgentDirectoryRecord) => void;
  onToast: (type: 'success' | 'error', text: string) => void;
}

type HistorySectionTab = 'booking' | 'payout' | 'invoice';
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
  onEditProfile,
  onToast,
}: AgentDetailDrawerProps) {
  // Banking inline edit state
  const [editingBank, setEditingBank] = useState(false);
  const [savingBank, setSavingBank] = useState(false);
  const [bankName, setBankName] = useState('');
  const [bankAccountNumber, setBankAccountNumber] = useState('');
  const [bankAccountHolder, setBankAccountHolder] = useState('');

  // Active products catalog for Contract Mode (Commission / Net Rate)
  const [categoryProducts, setCategoryProducts] = useState<CategoryProductDoc[]>([]);
  const [legacyTours, setLegacyTours] = useState<Tour[]>([]);
  const [loadingProducts, setLoadingProducts] = useState(false);

  // Contract Mode Editor State
  const [contractMode, setContractMode] = useState<'commission' | 'net_rate'>('commission');
  const [onSiteCommissionPct, setOnSiteCommissionPct] = useState('15');
  const [productSearch, setProductSearch] = useState('');
  const [productCategoryFilter, setProductCategoryFilter] = useState<'all' | CategoryModuleKey>('all');
  const [draftContracts, setDraftContracts] = useState<Record<string, AgentProductContract>>({});
  const [bulkCommissionPct, setBulkCommissionPct] = useState('15');
  const [bulkDiscountPct, setBulkDiscountPct] = useState('15');
  const [savingContracts, setSavingContracts] = useState(false);

  // Accounting Invoices listener (to supplement bookings invoice status)
  const [accountingInvoices, setAccountingInvoices] = useState<any[]>([]);
  const [invoiceBusyId, setInvoiceBusyId] = useState<string | null>(null);

  // Booking & Payout & Invoice Tabs
  const [historyTab, setHistoryTab] = useState<HistorySectionTab>('booking');
  const [bookingFilter, setBookingFilter] = useState<BookingHistoryFilter>('active');
  const [payoutFilter, setPayoutFilter] = useState<PayoutHistoryFilter>('pending');
  const [invoiceFilter, setInvoiceFilter] = useState<InvoiceHistoryFilter>('sent');

  // Sync local form states when selected agent changes
  useEffect(() => {
    if (!agent) return;
    setEditingBank(false);
    setBankName(agent.bankName || '');
    setBankAccountNumber(agent.bankAccountNumber || '');
    setBankAccountHolder(agent.bankAccountHolder || agent.name || '');
    setContractMode(agent.contractMode);
    setOnSiteCommissionPct(String(agent.onSiteCommissionRatePct ?? agent.commissionRatePct ?? 15));
    setBulkCommissionPct(String(agent.commissionRatePct || 15));
    setBulkDiscountPct(String(agent.commissionRatePct || 15));
    setDraftContracts(agent.productContracts || {});
  }, [agent]);

  // Subscribe to active products & accounting invoices while drawer is open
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

    return () => {
      unsubCat();
      unsubTours();
      unsubDocs();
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
      return {
        product: prod,
        commissionPct,
        netRate,
        commIDR,
        marginPct,
        isCustomized: Boolean(existing),
      };
    });
  }, [activeProducts, draftContracts, agent?.commissionRatePct]);

  const filteredProductRows = useMemo(() => {
    const q = productSearch.trim().toLowerCase();
    return resolvedProductRows.filter((row) => {
      if (productCategoryFilter !== 'all' && row.product.categoryKey !== productCategoryFilter) {
        return false;
      }
      if (!q) return true;
      return (
        row.product.name.toLowerCase().includes(q) ||
        row.product.sku.toLowerCase().includes(q) ||
        CATEGORY_LABEL_MAP[row.product.categoryKey].toLowerCase().includes(q)
      );
    });
  }, [resolvedProductRows, productSearch, productCategoryFilter]);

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

  // Unified Payout rows (Pending booking commissions + Settled payout records)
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

  // Unified Invoices list built from agent bookings merged with accounting_docs SALES_INVOICE
  const invoiceRows = useMemo(() => {
    const docByBooking = new Map<string, any>();
    accountingInvoices.forEach((inv) => {
      if (inv.bookingId) docByBooking.set(inv.bookingId, inv);
    });

    const rows = matchedBookings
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

    return rows;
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
    onToast('success', `Applied ${pct}% commission across ${activeProducts.length} active products. Click Save Contract to persist.`);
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

  const handleSaveBankInline = async () => {
    setSavingBank(true);
    try {
      const targetDocId = agent.source === 'agents' ? agent.id : `agent_${agent.id}`;
      await setDoc(
        doc(db, 'agents', targetDocId),
        {
          code: agent.code,
          name: agent.name,
          companyName: agent.companyName,
          email: agent.email,
          phone: agent.phone,
          bankName: bankName.trim(),
          bankAccountNumber: bankAccountNumber.trim(),
          bankAccountHolder: bankAccountHolder.trim(),
          payoutDetails: {
            bankName: bankName.trim(),
            accountNumber: bankAccountNumber.trim(),
            accountHolder: bankAccountHolder.trim(),
          },
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
      setEditingBank(false);
      onToast('success', `Saved banking details for ${agent.name}.`);
    } catch (err: any) {
      onToast('error', err?.message || 'Unable to save banking details.');
    } finally {
      setSavingBank(false);
    }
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
          status: agent.status,
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );

      onToast(
        'success',
        `Saved ${contractMode === 'commission' ? 'Commission' : 'Contract Net Rate'} + ${cleanOnSiteRate}% On-Site POS Commission across ${Object.keys(normalizedContracts).length} products.`
      );
    } catch (err: any) {
      onToast('error', err?.message || 'Unable to save agent contract rates.');
    } finally {
      setSavingContracts(false);
    }
  };

  const handleMarkInvoiceSent = async (b: Booking) => {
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

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-xs flex justify-end">
      <div className="w-full max-w-5xl bg-[#F8FAFC] h-full flex flex-col border-l border-slate-200 shadow-2xl overflow-hidden">
        {/* Top Drawer Header */}
        <div className="px-6 py-4 bg-white border-b border-slate-200 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-10 w-10 rounded-xl bg-[#F0FDFA] border border-[#99F6E4] text-[#0F766E] flex items-center justify-center shrink-0">
              <Building2 className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2.5 flex-wrap">
                <h2 className="text-lg font-bold text-slate-950 truncate">{agent.name}</h2>
                <span className="font-mono text-xs font-semibold text-slate-600 bg-slate-100 border border-slate-200 px-2 py-0.5 rounded-md tabular-nums">
                  {agent.code}
                </span>
                <span
                  className={cn(
                    'text-[11px] font-semibold px-2 py-0.5 rounded-md border',
                    agent.status === 'active'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                      : 'bg-slate-100 border-slate-200 text-slate-600'
                  )}
                >
                  {agent.status === 'active' ? 'Active' : 'Paused'}
                </span>
              </div>
              <p className="text-xs text-slate-500 truncate mt-0.5">
                {agent.companyName} · {agent.channelType} ·{' '}
                {contractMode === 'commission' ? 'Commission Mode' : 'Net Rate Contract'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => onEditProfile(agent)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer whitespace-nowrap"
            >
              <Edit2 className="h-3.5 w-3.5" />
              <span>Edit Profile</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-100 text-slate-500 hover:text-slate-900 cursor-pointer"
              aria-label="Close agent details"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {/* 1. Identity, Contact & Banking Details Grid */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            {/* Agent ID, Name, Contact, Phone & Email */}
            <div className="lg:col-span-7 bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                  <UserCheck className="h-3.5 w-3.5 text-[#0F766E]" />
                  <span>Agent Profile &amp; Contact</span>
                </h3>
                <span className="text-[11px] font-medium text-slate-500">
                  {agent.paymentMode.replace('_', ' ')}
                  {agent.creditLimitIDR > 0 ? ` · Limit ${formatIdr(agent.creditLimitIDR)}` : ''}
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 pt-1">
                <div>
                  <p className="text-[11px] font-medium text-slate-400">Agent ID</p>
                  <p className="text-sm font-bold font-mono text-slate-950 tabular-nums mt-0.5">
                    {agent.code}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] font-medium text-slate-400">Agent Name</p>
                  <p className="text-sm font-semibold text-slate-950 truncate mt-0.5">{agent.name}</p>
                </div>
                <div className="col-span-2">
                  <p className="text-[11px] font-medium text-slate-400">Contact / Company</p>
                  <p className="text-sm font-semibold text-slate-900 truncate mt-0.5">
                    {agent.contactPerson || agent.companyName || '—'}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-3 border-t border-slate-100">
                <div className="flex items-center gap-2.5 text-xs">
                  <Phone className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                  <div>
                    <p className="text-[10px] font-medium text-slate-400 uppercase">Phone / WhatsApp</p>
                    <p className="font-semibold text-slate-900 tabular-nums">
                      {agent.phone || 'Not provided'}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2.5 text-xs min-w-0">
                  <Mail className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                  <div className="min-w-0">
                    <p className="text-[10px] font-medium text-slate-400 uppercase">Email</p>
                    <p className="font-semibold text-slate-900 truncate">
                      {agent.email || 'Not provided'}
                    </p>
                  </div>
                </div>
              </div>
            </div>

            {/* Banking Details Card */}
            <div className="lg:col-span-5 bg-white border border-slate-200 rounded-2xl p-5 flex flex-col justify-between">
              <div className="flex items-center justify-between gap-2 mb-3">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                  <CreditCard className="h-3.5 w-3.5 text-[#0F766E]" />
                  <span>Banking Details</span>
                </h3>
                {!editingBank ? (
                  <button
                    type="button"
                    onClick={() => setEditingBank(true)}
                    className="text-xs font-semibold text-[#0F766E] hover:text-[#115E59] cursor-pointer"
                  >
                    Edit
                  </button>
                ) : (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setEditingBank(false)}
                      className="text-xs font-medium text-slate-500 hover:text-slate-800 cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={savingBank}
                      onClick={handleSaveBankInline}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#0F766E] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                    >
                      {savingBank ? <Loader2 className="h-3 w-3 animate-spin" /> : <Save className="h-3 w-3" />}
                      <span>Save</span>
                    </button>
                  </div>
                )}
              </div>

              {editingBank ? (
                <div className="space-y-2.5">
                  <input
                    type="text"
                    value={bankName}
                    onChange={(e) => setBankName(e.target.value)}
                    placeholder="Bank Name (e.g. BCA / Mandiri)"
                    className="w-full px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 focus:bg-white focus:border-[#0F766E] text-xs outline-none"
                  />
                  <input
                    type="text"
                    value={bankAccountNumber}
                    onChange={(e) => setBankAccountNumber(e.target.value)}
                    placeholder="Account Number"
                    className="w-full px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 focus:bg-white focus:border-[#0F766E] text-xs font-mono tabular-nums outline-none"
                  />
                  <input
                    type="text"
                    value={bankAccountHolder}
                    onChange={(e) => setBankAccountHolder(e.target.value)}
                    placeholder="Account Holder Name"
                    className="w-full px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 focus:bg-white focus:border-[#0F766E] text-xs outline-none"
                  />
                </div>
              ) : agent.bankAccountNumber ? (
                <div className="space-y-2 pt-1">
                  <div>
                    <p className="text-[11px] font-medium text-slate-400">Bank Name</p>
                    <p className="text-sm font-semibold text-slate-950">{agent.bankName || 'Bank Account'}</p>
                  </div>
                  <div className="grid grid-cols-2 gap-3 pt-1">
                    <div>
                      <p className="text-[11px] font-medium text-slate-400">Account Number</p>
                      <p className="text-sm font-bold font-mono text-slate-900 tabular-nums">
                        {agent.bankAccountNumber}
                      </p>
                    </div>
                    <div>
                      <p className="text-[11px] font-medium text-slate-400">Account Holder</p>
                      <p className="text-sm font-medium text-slate-800 truncate">
                        {agent.bankAccountHolder || '—'}
                      </p>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="rounded-xl border border-dashed border-amber-200 bg-amber-50/60 p-3 text-xs text-amber-800">
                  No bank account recorded yet. Click <span className="font-semibold">Edit</span> to add payout transfer details.
                </div>
              )}
            </div>
          </div>

          {/* Pricing-Method-Aware KPI Summary Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="bg-white border border-slate-200 rounded-xl p-3.5">
              <p className="text-[11px] font-semibold text-slate-500">Booking Total</p>
              <p className="text-lg font-bold text-slate-950 tabular-nums mt-1">
                {formatIdr(stats?.grossIDR || 0)}
              </p>
              <p className="text-[11px] text-slate-500 tabular-nums">
                {stats?.bookingCount || 0} confirmed bookings
              </p>
            </div>
            <div
              className={cn(
                'rounded-xl p-3.5 border',
                contractMode === 'commission'
                  ? 'bg-[#F0FDFA] border-[#99F6E4]'
                  : 'bg-white border-slate-200'
              )}
            >
              <p className="text-[11px] font-semibold text-slate-600">
                {contractMode === 'commission' ? 'Pending Payout (Primary)' : 'Pending Payout'}
              </p>
              <p className="text-lg font-bold text-[#0F766E] tabular-nums mt-1">
                {formatIdr(stats?.pendingPayoutIDR || 0)}
              </p>
              <p className="text-[11px] text-slate-500 tabular-nums">
                Settled: {formatIdr(stats?.settledPayoutIDR || 0)}
              </p>
            </div>
            <div
              className={cn(
                'rounded-xl p-3.5 border',
                contractMode === 'net_rate'
                  ? 'bg-amber-50/70 border-amber-300'
                  : 'bg-white border-slate-200'
              )}
            >
              <p className="text-[11px] font-semibold text-slate-600">
                {contractMode === 'net_rate' ? 'Pending Payment AR (Primary)' : 'Pending Payment'}
              </p>
              <p className="text-lg font-bold text-amber-700 tabular-nums mt-1">
                {formatIdr(stats?.pendingPaymentIDR || 0)}
              </p>
              <p className="text-[11px] text-slate-500">Unpaid / invoiced bookings</p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-3.5">
              <p className="text-[11px] font-semibold text-slate-500">Contract &amp; POS Comm</p>
              <p className="text-lg font-bold text-slate-950 mt-1 tabular-nums">
                {contractMode === 'commission' ? `${agent.commissionRatePct}% Comm` : 'Contract Net'}
              </p>
              <p className="text-[11px] text-[#0F766E] font-semibold tabular-nums">
                On-Site POS: {onSiteCommissionPct}% Comm Only
              </p>
            </div>
          </div>

          {/* 2. Contract Mode: Commission vs Net Rate + Always-Active On-Site POS Commission */}
          <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-slate-950">
                  Pre-Booking Contract &amp; On-Site POS Commission
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {contractMode === 'commission'
                    ? 'Pre-booking & on-site POS both use Published Rate with Commission %. Payout matures upon redemption.'
                    : 'Pre-bookings use Net Rate Credit Invoicing; On-Site POS add-ons strictly use Published Rate + POS Commission % (no Net Rate on POS).'}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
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
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-50 text-white text-xs font-semibold cursor-pointer whitespace-nowrap"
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
            <div className="px-5 py-3 bg-[#FAF9F6] border-b border-slate-200 flex flex-col xl:flex-row xl:items-center xl:justify-between gap-3">
              {/* Filter by product category & search */}
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative w-52">
                  <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={productSearch}
                    onChange={(e) => setProductSearch(e.target.value)}
                    placeholder="Filter active products..."
                    className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-slate-200 bg-white text-xs outline-none focus:border-[#0F766E]"
                  />
                </div>
                <div className="inline-flex items-center gap-1 p-0.5 bg-white border border-slate-200 rounded-lg overflow-x-auto">
                  {(['all', 'package', 'tour', 'boat', 'watersport', 'fnb'] as const).map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setProductCategoryFilter(cat)}
                      className={cn(
                        'px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer whitespace-nowrap transition-colors',
                        productCategoryFilter === cat
                          ? 'bg-slate-900 text-white'
                          : 'text-slate-600 hover:text-slate-950'
                      )}
                    >
                      {cat === 'all' ? 'All' : CATEGORY_LABEL_MAP[cat]}
                    </button>
                  ))}
                </div>
              </div>

              {/* Always-Active On-Site POS Commission Default + Mode-Specific Bulk Generator */}
              <div className="flex flex-wrap items-center gap-2.5">
                <div className="flex items-center gap-1.5 bg-[#F0FDFA] border border-[#99F6E4] rounded-lg px-2.5 py-1">
                  <span className="text-[11px] font-bold text-[#115E59] whitespace-nowrap">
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
                  <span className="text-[11px] font-bold text-[#0F766E]">%</span>
                </div>

                {contractMode === 'commission' ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[11px] font-semibold text-slate-600">Bulk:</span>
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
                      <span className="px-2 text-[11px] font-semibold text-slate-400 bg-slate-50 border-l border-slate-200 py-1">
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
                      <span className="px-1.5 text-[11px] font-semibold text-slate-400 bg-slate-50 border-l border-slate-200 py-1">
                        % off
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleGenerateContractNetRates('discount')}
                      className="px-2.5 py-1.5 rounded-lg border border-[#99F6E4] bg-[#F0FDFA] hover:bg-[#CCFBF1] text-[#0F766E] text-xs font-semibold cursor-pointer whitespace-nowrap"
                    >
                      Gen Net
                    </button>
                    <button
                      type="button"
                      onClick={() => handleGenerateContractNetRates('base_net')}
                      className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer whitespace-nowrap"
                    >
                      Base Net
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* Active Products Table */}
            {loadingProducts ? (
              <div className="p-8 flex items-center justify-center gap-2 text-xs text-slate-500">
                <Loader2 className="h-4 w-4 animate-spin text-[#0F766E]" />
                <span>Pulling active products from catalog...</span>
              </div>
            ) : filteredProductRows.length === 0 ? (
              <div className="p-8 text-center space-y-2">
                <Package className="h-7 w-7 text-slate-300 mx-auto" />
                <p className="text-xs font-semibold text-slate-700">No active products match your filter</p>
                <p className="text-[11px] text-slate-500">
                  Add products in Package, Tour, Boat, Watersport, or F&amp;B to configure per-product agent contracts.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto max-h-[340px] overflow-y-auto">
                <table className="w-full text-left text-xs tabular-nums">
                  <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wider text-slate-500 z-10">
                    <tr>
                      <th className="py-2.5 px-4">Product</th>
                      <th className="py-2.5 px-3">Category</th>
                      <th className="py-2.5 px-3 text-right">Published Rate</th>
                      {contractMode === 'commission' ? (
                        <>
                          <th className="py-2.5 px-3 text-right">Commission (%)</th>
                          <th className="py-2.5 px-4 text-right">Commission Value</th>
                        </>
                      ) : (
                        <>
                          <th className="py-2.5 px-3 text-right">Pre-Book Net (IDR)</th>
                          <th className="py-2.5 px-3 text-right">On-Site POS Comm (%)</th>
                          <th className="py-2.5 px-4 text-right">Net Margin</th>
                        </>
                      )}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredProductRows.map(({ product, commissionPct, netRate, commIDR, marginPct }) => (
                      <tr key={product.id} className="hover:bg-slate-50/70 transition-colors">
                        <td className="py-2.5 px-4">
                          <p className="font-semibold text-slate-900">{product.name}</p>
                          <p className="text-[11px] font-mono text-slate-400">
                            {product.sku} · {product.unitLabel}
                          </p>
                        </td>
                        <td className="py-2.5 px-3">
                          <span className="text-[11px] font-semibold text-slate-600">
                            {CATEGORY_LABEL_MAP[product.categoryKey]}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-right font-medium text-slate-700 whitespace-nowrap">
                          {formatIdr(product.publishedPrice)}
                        </td>

                        {contractMode === 'commission' ? (
                          <>
                            <td className="py-2.5 px-3 text-right whitespace-nowrap">
                              <div className="inline-flex items-center border border-slate-200 rounded-lg bg-white focus-within:border-[#0F766E] overflow-hidden">
                                <input
                                  type="number"
                                  min={0}
                                  max={100}
                                  step="0.5"
                                  value={commissionPct}
                                  onChange={(e) => updateProductCommission(product, e.target.value)}
                                  className="w-16 px-2 py-1 text-right text-xs font-bold text-[#0F766E] outline-none"
                                />
                                <span className="px-1.5 text-[11px] text-slate-400 bg-slate-50 border-l border-slate-200 py-1">
                                  %
                                </span>
                              </div>
                            </td>
                            <td className="py-2.5 px-4 text-right font-bold text-[#0F766E] whitespace-nowrap">
                              {formatIdr(commIDR)}
                            </td>
                          </>
                        ) : (
                          <>
                            <td className="py-2.5 px-3 text-right whitespace-nowrap">
                              <input
                                type="number"
                                min={0}
                                step="1000"
                                value={netRate}
                                onChange={(e) => updateProductNetRate(product, e.target.value)}
                                className="w-28 px-2.5 py-1 text-right rounded-lg border border-slate-200 bg-white focus:border-[#0F766E] text-xs font-bold text-slate-950 outline-none"
                              />
                            </td>
                            <td className="py-2.5 px-3 text-right whitespace-nowrap">
                              <div className="inline-flex items-center border border-[#99F6E4] rounded-lg bg-[#F0FDFA]/60 focus-within:border-[#0F766E] overflow-hidden">
                                <input
                                  type="number"
                                  min={0}
                                  max={100}
                                  step="0.5"
                                  value={commissionPct}
                                  onChange={(e) => updateProductCommission(product, e.target.value)}
                                  className="w-14 px-2 py-1 text-right text-xs font-bold text-[#0F766E] bg-transparent outline-none"
                                />
                                <span className="px-1.5 text-[11px] text-[#0F766E] border-l border-[#99F6E4] py-1">
                                  %
                                </span>
                              </div>
                            </td>
                            <td className="py-2.5 px-4 text-right whitespace-nowrap">
                              <span
                                className={cn(
                                  'font-semibold',
                                  marginPct >= 0 ? 'text-[#0F766E]' : 'text-rose-600'
                                )}
                              >
                                {marginPct}% ({formatIdr(product.publishedPrice - netRate)})
                              </span>
                            </td>
                          </>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* 3. Booking, Payout & Invoice History */}
          <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-xl">
                <button
                  type="button"
                  onClick={() => setHistoryTab('booking')}
                  className={cn(
                    'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors',
                    historyTab === 'booking'
                      ? 'bg-white text-slate-950 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-950'
                  )}
                >
                  <FileText className="h-3.5 w-3.5" />
                  <span>Booking ({matchedBookings.length})</span>
                </button>
                <button
                  type="button"
                  onClick={() => setHistoryTab('payout')}
                  className={cn(
                    'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors',
                    historyTab === 'payout'
                      ? 'bg-white text-slate-950 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-950'
                  )}
                >
                  <HandCoins className="h-3.5 w-3.5" />
                  <span>Payout ({payoutRows.length})</span>
                </button>
                <button
                  type="button"
                  onClick={() => setHistoryTab('invoice')}
                  className={cn(
                    'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors',
                    historyTab === 'invoice'
                      ? 'bg-white text-slate-950 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-950'
                  )}
                >
                  <Receipt className="h-3.5 w-3.5" />
                  <span>Invoice ({invoiceRows.length})</span>
                </button>
              </div>

              {/* Contextual sub-filter tabs */}
              {historyTab === 'booking' && (
                <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                  {(['active', 'completed', 'cancelled', 'all'] as const).map((f) => (
                    <button
                      key={f}
                      type="button"
                      onClick={() => setBookingFilter(f)}
                      className={cn(
                        'px-2.5 py-1 rounded-md text-xs font-semibold capitalize cursor-pointer whitespace-nowrap',
                        bookingFilter === f
                          ? 'bg-[#0F766E] text-white'
                          : 'text-slate-600 hover:text-slate-950'
                      )}
                    >
                      {f === 'all' ? 'All Booking History' : f}
                    </button>
                  ))}
                </div>
              )}

              {historyTab === 'payout' && (
                <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                  {(['pending', 'settled', 'all'] as const).map((f) => (
                    <button
                      key={f}
                      type="button"
                      onClick={() => setPayoutFilter(f)}
                      className={cn(
                        'px-2.5 py-1 rounded-md text-xs font-semibold capitalize cursor-pointer whitespace-nowrap',
                        payoutFilter === f
                          ? 'bg-[#0F766E] text-white'
                          : 'text-slate-600 hover:text-slate-950'
                      )}
                    >
                      {f === 'all' ? 'All Payout History' : f}
                    </button>
                  ))}
                </div>
              )}

              {historyTab === 'invoice' && (
                <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                  {(['sent', 'paid', 'cancelled', 'all'] as const).map((f) => (
                    <button
                      key={f}
                      type="button"
                      onClick={() => setInvoiceFilter(f)}
                      className={cn(
                        'px-2.5 py-1 rounded-md text-xs font-semibold capitalize cursor-pointer whitespace-nowrap',
                        invoiceFilter === f
                          ? 'bg-[#0F766E] text-white'
                          : 'text-slate-600 hover:text-slate-950'
                      )}
                    >
                      {f === 'all' ? 'All Invoice History' : f}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* History Content Tables */}
            {historyTab === 'booking' && (
              <div className="overflow-x-auto">
                {filteredBookings.length === 0 ? (
                  <div className="p-8 text-center text-xs text-slate-500">
                    No {bookingFilter === 'all' ? '' : bookingFilter} bookings found for {agent.name}.
                  </div>
                ) : (
                  <table className="w-full text-left text-xs tabular-nums">
                    <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      <tr>
                        <th className="py-2.5 px-4">Booking ID</th>
                        <th className="py-2.5 px-3">Guest &amp; Trip Date</th>
                        <th className="py-2.5 px-3">Product</th>
                        <th className="py-2.5 px-3 text-right">Amount</th>
                        <th className="py-2.5 px-4 text-right">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredBookings.map((b) => {
                        const pmMeta = getPaymentStatusMeta(b.paymentStatus);
                        const pax =
                          Number(b.participants?.adults || 0) +
                          Number(b.participants?.children || 0);
                        return (
                          <tr key={b.id} className="hover:bg-slate-50/70">
                            <td className="py-2.5 px-4 font-mono font-semibold text-slate-900 whitespace-nowrap">
                              #{b.id.slice(-6).toUpperCase()}
                            </td>
                            <td className="py-2.5 px-3">
                              <p className="font-semibold text-slate-900">
                                {b.customerData?.fullName || 'Guest'}
                              </p>
                              <p className="text-[11px] text-slate-500">
                                {String(b.date || '').slice(0, 10)} · {pax || 1} pax
                              </p>
                            </td>
                            <td className="py-2.5 px-3 text-slate-700 max-w-[220px] truncate">
                              {b.tourTitle || b.packageName || 'Tour Booking'}
                            </td>
                            <td className="py-2.5 px-3 text-right font-semibold text-slate-950 whitespace-nowrap">
                              {formatIdr(Number(b.totalAmount || (b as any).totalPrice || 0))}
                            </td>
                            <td className="py-2.5 px-4 text-right whitespace-nowrap">
                              <span className="capitalize font-semibold text-slate-700">
                                {b.redeemed ? 'Completed' : b.status.replace('_', ' ')}
                              </span>
                              <span className={cn('ml-2 text-[11px] font-semibold', pmMeta.textClass)}>
                                · {pmMeta.shortLabel}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>
            )}

            {historyTab === 'payout' && (
              <div className="overflow-x-auto">
                {contractMode === 'net_rate' && filteredPayoutRows.length === 0 ? (
                  <div className="p-8 text-center text-xs text-slate-500">
                    Pre-bookings use <span className="font-semibold text-slate-800">Net Rate</span> Credit Invoicing. Commissions from guests&apos; redeemed <span className="font-semibold text-[#0F766E]">On-Site POS Add-Ons</span> will appear here automatically.
                  </div>
                ) : filteredPayoutRows.length === 0 ? (
                  <div className="p-8 text-center text-xs text-slate-500">
                    No {payoutFilter === 'all' ? '' : payoutFilter} commission payouts recorded for {agent.name}.
                  </div>
                ) : (
                  <table className="w-full text-left text-xs tabular-nums">
                    <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      <tr>
                        <th className="py-2.5 px-4">Reference / Booking</th>
                        <th className="py-2.5 px-3">Date</th>
                        <th className="py-2.5 px-3">Settlement / Trigger</th>
                        <th className="py-2.5 px-3 text-right">Amount</th>
                        <th className="py-2.5 px-4 text-right">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredPayoutRows.map((row) => (
                        <tr key={row.key} className="hover:bg-slate-50/70">
                          <td className="py-2.5 px-4">
                            <p className="font-semibold text-slate-900">{row.refLabel}</p>
                            <p className="text-[11px] text-slate-500">{row.subLabel}</p>
                          </td>
                          <td className="py-2.5 px-3 text-slate-600 whitespace-nowrap">{row.date}</td>
                          <td className="py-2.5 px-3 text-slate-700">{row.methodLabel}</td>
                          <td className="py-2.5 px-3 text-right font-bold text-[#0F766E] whitespace-nowrap">
                            {formatIdr(row.amountIDR)}
                          </td>
                          <td className="py-2.5 px-4 text-right whitespace-nowrap">
                            <span
                              className={cn(
                                'px-2 py-0.5 rounded-md text-[11px] font-semibold border capitalize',
                                row.status === 'settled'
                                  ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                                  : 'bg-amber-50 border-amber-200 text-amber-800'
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

            {historyTab === 'invoice' && (
              <div className="overflow-x-auto">
                {filteredInvoiceRows.length === 0 ? (
                  <div className="p-8 text-center text-xs text-slate-500">
                    No {invoiceFilter === 'all' ? '' : invoiceFilter} invoices found for {agent.name}.
                  </div>
                ) : (
                  <table className="w-full text-left text-xs tabular-nums">
                    <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      <tr>
                        <th className="py-2.5 px-4">Invoice #</th>
                        <th className="py-2.5 px-3">Booking / Guest</th>
                        <th className="py-2.5 px-3">Due Date</th>
                        <th className="py-2.5 px-3 text-right">Billed Total</th>
                        <th className="py-2.5 px-3 text-right">Balance Due</th>
                        <th className="py-2.5 px-3">Status</th>
                        <th className="py-2.5 px-4 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredInvoiceRows.map((inv) => {
                        const isBusy = invoiceBusyId === inv.booking.id;
                        return (
                          <tr key={inv.booking.id} className="hover:bg-slate-50/70">
                            <td className="py-2.5 px-4 font-mono font-semibold text-slate-900 whitespace-nowrap">
                              {inv.invoiceNumber}
                            </td>
                            <td className="py-2.5 px-3">
                              <p className="font-semibold text-slate-900">
                                {inv.booking.customerData?.fullName || 'Guest'}
                              </p>
                              <p className="text-[11px] text-slate-500 truncate max-w-[180px]">
                                #{inv.booking.id.slice(-6).toUpperCase()} · {inv.booking.tourTitle}
                              </p>
                            </td>
                            <td className="py-2.5 px-3 text-slate-600 whitespace-nowrap">{inv.dueDate}</td>
                            <td className="py-2.5 px-3 text-right font-semibold text-slate-900 whitespace-nowrap">
                              {formatIdr(inv.billableTotal)}
                            </td>
                            <td className="py-2.5 px-3 text-right font-bold text-amber-700 whitespace-nowrap">
                              {inv.balanceDue > 0 ? formatIdr(inv.balanceDue) : '—'}
                            </td>
                            <td className="py-2.5 px-3 whitespace-nowrap">
                              <span
                                className={cn(
                                  'px-2 py-0.5 rounded-md text-[11px] font-semibold border',
                                  inv.categoryStatus === 'cancelled'
                                    ? 'bg-rose-50 border-rose-200 text-rose-700'
                                    : inv.statusMeta.badgeClass
                                )}
                              >
                                {inv.categoryStatus === 'cancelled' ? 'Cancelled' : inv.statusMeta.label}
                              </span>
                            </td>
                            <td className="py-2.5 px-4 text-right whitespace-nowrap">
                              {inv.categoryStatus === 'sent' && (
                                <div className="inline-flex items-center gap-1.5">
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
                                </div>
                              )}
                              {inv.categoryStatus === 'paid' && (
                                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700">
                                  <CheckCircle2 className="h-3.5 w-3.5" />
                                  Settled
                                </span>
                              )}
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
        </div>
      </div>
    </div>
  );
}
