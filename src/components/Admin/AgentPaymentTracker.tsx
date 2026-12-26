import React, { useEffect, useMemo, useState } from 'react';
import {
  collection,
  limit,
  onSnapshot,
  query,
} from 'firebase/firestore';
import {
  AlertTriangle,
  ArrowRight,
  Building2,
  Check,
  CheckCircle2,
  ChevronRight,
  Download,
  FileText,
  HandCoins,
  Loader2,
  Receipt,
  Search,
  Send,
  Wallet,
  X,
} from 'lucide-react';
import { db } from '../../lib/firebase';
import { Booking, UserProfile } from '../../types';
import { canProcessPayments, NormalizedRole } from '../../lib/rbac';
import {
  buildDeterministicInvoiceNumber,
  getPaymentStatusMeta,
  markBookingInvoiceSent,
  recordBookingInvoicePayment,
  resolveInvoiceAmounts,
} from '../../lib/bookingPayment';
import { normalizeBookingSourceLabel } from '../../plugins/PluginContext';
import { cn } from '../../lib/utils';

interface AgentPaymentTrackerProps {
  bookings: Booking[];
  users: UserProfile[];
  effectiveRole: NormalizedRole;
  currentUserProfile?: UserProfile | null;
  onOpenBooking?: (booking: Booking) => void;
}

type ViewTab = 'agents' | 'bookings' | 'receipts';
type StatusFilter =
  | 'all'
  | 'outstanding'
  | 'overdue'
  | 'partially_paid'
  | 'invoiced'
  | 'pending_ota_payout'
  | 'paid';

interface NormalizedAgentRecord {
  key: string;
  id: string;
  name: string;
  companyName: string;
  email: string;
  phone: string;
  channelType: 'AGENT' | 'OTA' | 'CORPORATE' | 'HOTEL';
  paymentMode: string;
  contractMode: 'commission' | 'net_rate';
  creditLimitIDR: number;
  commissionRatePct: number;
  fromDirectory: boolean;
}

interface TrackedBookingRow {
  booking: Booking;
  agentKey: string;
  agentName: string;
  agentCompany: string;
  channelType: 'AGENT' | 'OTA' | 'CORPORATE' | 'HOTEL';
  invoiceNumber: string;
  invoiceDate: string;
  dueDate: string;
  grossAmount: number;
  commissionAmount: number;
  billableTotal: number;
  paidAmount: number;
  balanceDue: number;
  isPaid: boolean;
  isPartial: boolean;
  isOverdue: boolean;
  daysOverdue: number;
  paymentStatus: string;
  statusLabel: string;
  statusBadgeClass: string;
}

interface AgentSummaryRow {
  agent: NormalizedAgentRecord;
  bookingsCount: number;
  paidCount: number;
  openCount: number;
  overdueCount: number;
  totalBilled: number;
  totalCollected: number;
  totalBalanceDue: number;
  totalOverdueAmount: number;
  totalCommission: number;
  collectionRatePct: number;
  creditUsedPct: number;
  oldestDueDate: string | null;
  maxDaysOverdue: number;
  bookings: TrackedBookingRow[];
}

interface ReceiptRow {
  id: string;
  receiptNumber: string;
  date: string;
  partyName: string;
  invoiceRef: string;
  bookingId: string;
  agentKey: string;
  agentName: string;
  methodSummary: string;
  amountIDR: number;
  createdBy: string;
}

const PAYMENT_METHOD_OPTIONS = [
  'Bank Transfer (BCA)',
  'Bank Transfer (Mandiri)',
  'OTA Payout / Settlement',
  'Cash',
  'QRIS / EDC Card',
  'Other',
];

function formatIdr(val: number): string {
  return `Rp ${Math.round(Number(val || 0)).toLocaleString('id-ID')}`;
}

function formatCompactIdr(val: number): string {
  const num = Number(val || 0);
  const abs = Math.abs(num);
  if (abs >= 1_000_000_000) return `Rp ${(num / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `Rp ${(num / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `Rp ${Math.round(num / 1_000).toLocaleString('id-ID')}K`;
  return `Rp ${Math.round(num).toLocaleString('id-ID')}`;
}

function norm(raw?: string | null): string {
  return String(raw || '').trim().toLowerCase();
}

function addDaysIso(isoDate: string, days: number): string {
  const base =
    isoDate && /^\d{4}-\d{2}-\d{2}$/.test(isoDate)
      ? new Date(`${isoDate}T00:00:00Z`)
      : new Date();
  base.setUTCDate(base.getUTCDate() + days);
  return base.toISOString().split('T')[0];
}

function diffDaysIso(earlier: string, later: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(earlier) || !/^\d{4}-\d{2}-\d{2}$/.test(later)) return 0;
  const a = new Date(`${earlier}T00:00:00Z`).getTime();
  const b = new Date(`${later}T00:00:00Z`).getTime();
  return Math.max(0, Math.floor((b - a) / 86_400_000));
}

function csvCell(val: unknown): string {
  let s = String(val ?? '');
  if (/^[=+\-@\t\r]/.test(s)) {
    s = `'${s}`;
  }
  return `"${s.replace(/"/g, '""')}"`;
}

function isAgentOrOtaBooking(b: Booking): boolean {
  if (b.status === 'cancelled' || b.status === 'no_show') return false;
  if (b.isWalkIn) return false;
  const src = String(b.bookingSource || '').toLowerCase();
  const pm = String(b.paymentMethod || '').toLowerCase();
  if (b.agentId || (b.agentName && b.agentName.trim())) return true;
  if (src.startsWith('ota') || src.includes('agent') || src.includes('viator') || src.includes('klook') || src.includes('getyourguide') || src.includes('tripadvisor') || src.includes('booking.com')) {
    return true;
  }
  if (pm.includes('agent credit') || pm.includes('ota settlement') || pm.includes('ota collect') || pm.includes('invoiced')) {
    return true;
  }
  return false;
}

export default function AgentPaymentTracker({
  bookings,
  users,
  effectiveRole,
  currentUserProfile,
  onOpenBooking,
}: AgentPaymentTrackerProps) {
  const [firestoreAgents, setFirestoreAgents] = useState<any[]>([]);
  const [accountingDocs, setAccountingDocs] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  const [tab, setTab] = useState<ViewTab>('agents');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [channelFilter, setChannelFilter] = useState<string>('ALL');

  const [selectedAgentKey, setSelectedAgentKey] = useState<string | null>(null);
  const [paymentModal, setPaymentModal] = useState<{
    mode: 'single' | 'bulk';
    agent: NormalizedAgentRecord;
    bookingRow?: TrackedBookingRow;
    openRows?: TrackedBookingRow[];
  } | null>(null);

  const [payAmountInput, setPayAmountInput] = useState('');
  const [payMethod, setPayMethod] = useState(PAYMENT_METHOD_OPTIONS[0]);
  const [payRef, setPayRef] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [busyBookingId, setBusyBookingId] = useState<string | null>(null);
  const [toast, setToast] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const canSettle = canProcessPayments(effectiveRole, currentUserProfile?.email);
  const todayIso = useMemo(() => new Date().toISOString().split('T')[0], []);

  const showToast = (type: 'success' | 'error', text: string) => {
    setToast({ type, text });
    window.setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, 4500);
  };

  useEffect(() => {
    let agentsDone = false;
    let docsDone = false;
    const checkDone = () => {
      if (agentsDone && docsDone) setLoading(false);
    };

    const unsubAgents = onSnapshot(
      query(collection(db, 'agents'), limit(250)),
      (snap) => {
        setFirestoreAgents(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) })));
        agentsDone = true;
        checkDone();
      },
      () => {
        agentsDone = true;
        checkDone();
      }
    );

    const unsubDocs = onSnapshot(
      query(collection(db, 'accounting_docs'), limit(400)),
      (snap) => {
        setAccountingDocs(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) })));
        docsDone = true;
        checkDone();
      },
      () => {
        docsDone = true;
        checkDone();
      }
    );

    return () => {
      unsubAgents();
      unsubDocs();
    };
  }, []);

  // Build directory of agents from `agents` collection + `users` (role === 'agent')
  const directoryAgents = useMemo<NormalizedAgentRecord[]>(() => {
    const byKey = new Map<string, NormalizedAgentRecord>();

    firestoreAgents.forEach((raw) => {
      const key = norm(raw.email) || `id:${raw.id}`;
      byKey.set(key, {
        key,
        id: raw.id,
        name: raw.name || raw.displayName || raw.companyName || 'Agent Partner',
        companyName: raw.companyName || raw.agencyName || raw.name || '',
        email: raw.email || '',
        phone: raw.phone || raw.whatsapp || '',
        channelType: (raw.channelType || 'AGENT') as NormalizedAgentRecord['channelType'],
        paymentMode: String(raw.paymentMode || 'CREDIT_INVOICE'),
        contractMode:
          raw.contractMode === 'net_rate' || raw.pricingMode === 'NET_RATE'
            ? 'net_rate'
            : 'commission',
        creditLimitIDR: Number(raw.creditLimitIDR ?? raw.creditLimit ?? 0),
        commissionRatePct: Number(raw.commissionRatePct ?? raw.commissionRate ?? 15),
        fromDirectory: true,
      });
    });

    users
      .filter((u) => u.role === 'agent')
      .forEach((u) => {
        const key = norm(u.email) || `uid:${u.uid}`;
        if (!byKey.has(key)) {
          byKey.set(key, {
            key,
            id: u.uid,
            name: u.displayName || u.email?.split('@')[0] || 'Agent Partner',
            companyName: u.companyName || u.displayName || '',
            email: u.email || '',
            phone: u.phoneNumber || (u as any).phone || '',
            channelType: 'AGENT',
            paymentMode: 'CREDIT_INVOICE',
            contractMode: 'commission',
            creditLimitIDR: 0,
            commissionRatePct: Number(u.discountRate ?? u.commissionRate ?? 15),
            fromDirectory: true,
          });
        }
      });

    return Array.from(byKey.values());
  }, [firestoreAgents, users]);

  // Index sales invoices from accounting_docs by bookingId
  const salesDocByBooking = useMemo(() => {
    const map = new Map<string, any>();
    accountingDocs.forEach((d) => {
      if (d.docType === 'SALES_INVOICE' && d.bookingId) {
        map.set(String(d.bookingId), d);
      }
    });
    return map;
  }, [accountingDocs]);

  // Group all agent/OTA bookings and ensure virtual agent records exist for unmatched OTAs/agents
  const { agentSummaries, allTrackedBookings, bookingIdToAgent } = useMemo(() => {
    const agentMap = new Map<string, NormalizedAgentRecord>();
    directoryAgents.forEach((a) => agentMap.set(a.key, a));

    const matchAgentForBooking = (b: Booking): NormalizedAgentRecord => {
      const bAgentId = String(b.agentId || '').trim();
      const bEmail = norm((b as any).agentEmail);
      const bName = norm(b.agentName);
      const bAgency = norm(b.agentAgencyName);
      const bUserId = String(b.userId || '').trim();

      const found = directoryAgents.find((ag) => {
        if (bAgentId && ag.id === bAgentId) return true;
        if (bUserId && ag.id === bUserId) return true;
        if (bEmail && ag.email && norm(ag.email) === bEmail) return true;
        if (bName && norm(ag.name) === bName) return true;
        if (bAgency && ag.companyName && norm(ag.companyName) === bAgency) return true;
        return false;
      });
      if (found) return found;

      // Fallback virtual partner entry so OTA / ad-hoc agent bookings are always tracked
      const normSource = normalizeBookingSourceLabel(b.bookingSource, b.paymentMethod);
      const isOta =
        String(b.bookingSource || '').toLowerCase().startsWith('ota') ||
        normSource.toLowerCase().includes('viator') ||
        normSource.toLowerCase().includes('klook') ||
        normSource.toLowerCase().includes('getyourguide') ||
        normSource.toLowerCase().includes('tripadvisor') ||
        normSource.toLowerCase().includes('booking.com');
      const fallbackName = (b.agentName && b.agentName.trim()) || normSource || 'Agent Partner';
      const fallbackKey = bEmail || `virtual:${norm(fallbackName) || b.id}`;

      if (!agentMap.has(fallbackKey)) {
        agentMap.set(fallbackKey, {
          key: fallbackKey,
          id: bAgentId || fallbackKey,
          name: fallbackName,
          companyName: b.agentAgencyName || (isOta ? 'OTA Channel' : 'Partner Booking'),
          email: String((b as any).agentEmail || ''),
          phone: '',
          channelType: isOta ? 'OTA' : 'AGENT',
          paymentMode: isOta ? 'OTA_SETTLEMENT' : 'CREDIT_INVOICE',
          contractMode: b.agentContractMode === 'net_rate' ? 'net_rate' : 'commission',
          creditLimitIDR: 0,
          commissionRatePct: 0,
          fromDirectory: false,
        });
      }
      return agentMap.get(fallbackKey)!;
    };

    const rowsByAgentKey = new Map<string, TrackedBookingRow[]>();
    const trackedRows: TrackedBookingRow[] = [];
    const bookingMap = new Map<string, { agentKey: string; agentName: string }>();

    bookings.filter(isAgentOrOtaBooking).forEach((b) => {
      const ag = matchAgentForBooking(b);
      const linkedDoc = salesDocByBooking.get(b.id);
      const amounts = resolveInvoiceAmounts(b);

      const invoiceNumber = linkedDoc?.docNumber || buildDeterministicInvoiceNumber(b);
      const invoiceDate =
        linkedDoc?.date || b.invoiceDate || String(b.date || '').slice(0, 10) || todayIso;
      const termDays = ag.channelType === 'OTA' ? 30 : 14;
      const dueDate = linkedDoc?.dueDate || b.invoiceDueDate || addDaysIso(invoiceDate, termDays);

      const billableTotal = Number(linkedDoc?.totalIDR ?? amounts.billableTotal);
      const paidAmount = Math.min(
        billableTotal > 0 ? billableTotal : Number.MAX_SAFE_INTEGER,
        Math.max(0, Number(linkedDoc?.paidAmountIDR ?? amounts.paidAmount))
      );
      const balanceDue = Math.max(0, billableTotal - paidAmount);

      const isPaid =
        b.paymentStatus === 'paid' ||
        linkedDoc?.status === 'PAID' ||
        (billableTotal > 0 && balanceDue === 0);
      const isPartial = !isPaid && (b.paymentStatus === 'partially_paid' || paidAmount > 0);
      const isOverdue = !isPaid && Boolean(dueDate && dueDate < todayIso) && balanceDue > 0;
      const daysOverdue = isOverdue ? diffDaysIso(dueDate, todayIso) : 0;

      const pmMeta = getPaymentStatusMeta(
        isPaid ? 'paid' : isPartial ? 'partially_paid' : b.paymentStatus
      );
      const statusLabel = isPaid
        ? 'Paid'
        : isOverdue
        ? `Overdue · ${daysOverdue}d`
        : pmMeta.shortLabel;
      const statusBadgeClass = isPaid
        ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
        : isOverdue
        ? 'bg-red-50 text-red-700 border-red-200'
        : pmMeta.badgeClass;

      const row: TrackedBookingRow = {
        booking: b,
        agentKey: ag.key,
        agentName: ag.name,
        agentCompany: ag.companyName,
        channelType: ag.channelType,
        invoiceNumber,
        invoiceDate,
        dueDate,
        grossAmount: amounts.gross,
        commissionAmount: amounts.comm,
        billableTotal,
        paidAmount,
        balanceDue,
        isPaid,
        isPartial,
        isOverdue,
        daysOverdue,
        paymentStatus: String(b.paymentStatus || 'pending'),
        statusLabel,
        statusBadgeClass,
      };

      trackedRows.push(row);
      bookingMap.set(b.id, { agentKey: ag.key, agentName: ag.name });
      const list = rowsByAgentKey.get(ag.key) || [];
      list.push(row);
      rowsByAgentKey.set(ag.key, list);
    });

    trackedRows.sort((a, b) => {
      if (a.isOverdue !== b.isOverdue) return a.isOverdue ? -1 : 1;
      if (a.isPaid !== b.isPaid) return a.isPaid ? 1 : -1;
      return b.invoiceDate.localeCompare(a.invoiceDate);
    });

    const summaries: AgentSummaryRow[] = [];
    agentMap.forEach((ag) => {
      const agRows = (rowsByAgentKey.get(ag.key) || []).sort((a, b) => {
        if (a.isPaid !== b.isPaid) return a.isPaid ? 1 : -1;
        return a.dueDate.localeCompare(b.dueDate);
      });
      // Include all agents with bookings, or directory agents with credit limit/active profile
      if (agRows.length === 0 && !ag.fromDirectory) return;

      const totalBilled = agRows.reduce((s, r) => s + r.billableTotal, 0);
      const totalCollected = agRows.reduce((s, r) => s + r.paidAmount, 0);
      const totalBalanceDue = agRows.reduce((s, r) => s + r.balanceDue, 0);
      const totalOverdueAmount = agRows
        .filter((r) => r.isOverdue)
        .reduce((s, r) => s + r.balanceDue, 0);
      const totalCommission = agRows.reduce((s, r) => s + r.commissionAmount, 0);
      const paidCount = agRows.filter((r) => r.isPaid).length;
      const openRows = agRows.filter((r) => !r.isPaid);
      const overdueRows = agRows.filter((r) => r.isOverdue);

      const oldestDueDate =
        openRows.length > 0
          ? openRows.reduce((min, r) => (r.dueDate < min ? r.dueDate : min), openRows[0].dueDate)
          : null;
      const maxDaysOverdue = overdueRows.reduce((m, r) => Math.max(m, r.daysOverdue), 0);

      summaries.push({
        agent: ag,
        bookingsCount: agRows.length,
        paidCount,
        openCount: openRows.length,
        overdueCount: overdueRows.length,
        totalBilled,
        totalCollected,
        totalBalanceDue,
        totalOverdueAmount,
        totalCommission,
        collectionRatePct: totalBilled > 0 ? Math.min(100, Math.round((totalCollected / totalBilled) * 100)) : 0,
        creditUsedPct:
          ag.creditLimitIDR > 0
            ? Math.min(100, Math.round((totalBalanceDue / ag.creditLimitIDR) * 100))
            : 0,
        oldestDueDate,
        maxDaysOverdue,
        bookings: agRows,
      });
    });

    // Sort: highest overdue / balance due first, then billed descending, then name
    summaries.sort((a, b) => {
      if (a.totalOverdueAmount !== b.totalOverdueAmount) {
        return b.totalOverdueAmount - a.totalOverdueAmount;
      }
      if (a.totalBalanceDue !== b.totalBalanceDue) {
        return b.totalBalanceDue - a.totalBalanceDue;
      }
      if (a.totalBilled !== b.totalBilled) {
        return b.totalBilled - a.totalBilled;
      }
      return a.agent.name.localeCompare(b.agent.name);
    });

    return {
      agentSummaries: summaries,
      allTrackedBookings: trackedRows,
      bookingIdToAgent: bookingMap,
    };
  }, [directoryAgents, bookings, salesDocByBooking, todayIso]);

  // Receipts log from accounting_docs where docType === 'CUSTOMER_RECEIPT'
  const receiptsList = useMemo<ReceiptRow[]>(() => {
    const out: ReceiptRow[] = [];
    accountingDocs.forEach((d) => {
      if (d.docType !== 'CUSTOMER_RECEIPT') return;
      const bId = String(d.bookingId || '');
      const matchedAgent = bId ? bookingIdToAgent.get(bId) : undefined;
      if (!matchedAgent) {
        // Also keep receipts whose party name matches any known agent
        const partyNorm = norm(d.partyName);
        const byParty = agentSummaries.find(
          (a) =>
            partyNorm &&
            (partyNorm.includes(norm(a.agent.name)) ||
              (a.agent.companyName && partyNorm.includes(norm(a.agent.companyName))))
        );
        if (!byParty) return;
        out.push({
          id: d.id,
          receiptNumber: String(d.docNumber || d.id),
          date: String(d.date || todayIso).slice(0, 10),
          partyName: String(d.partyName || byParty.agent.name),
          invoiceRef: String(d.referenceDocNo || '—'),
          bookingId: bId,
          agentKey: byParty.agent.key,
          agentName: byParty.agent.name,
          methodSummary: String(d.itemSummary || 'Payment received'),
          amountIDR: Number(d.totalIDR ?? d.total ?? d.paidAmountIDR ?? 0),
          createdBy: String(d.createdBy || 'accounting'),
        });
        return;
      }
      out.push({
        id: d.id,
        receiptNumber: String(d.docNumber || d.id),
        date: String(d.date || todayIso).slice(0, 10),
        partyName: String(d.partyName || matchedAgent.agentName),
        invoiceRef: String(d.referenceDocNo || '—'),
        bookingId: bId,
        agentKey: matchedAgent.agentKey,
        agentName: matchedAgent.agentName,
        methodSummary: String(d.itemSummary || 'Payment received'),
        amountIDR: Number(d.totalIDR ?? d.total ?? d.paidAmountIDR ?? 0),
        createdBy: String(d.createdBy || 'accounting'),
      });
    });
    return out.sort((a, b) => b.date.localeCompare(a.date));
  }, [accountingDocs, bookingIdToAgent, agentSummaries, todayIso]);

  // Global KPI totals across all tracked agent bookings
  const kpis = useMemo(() => {
    const totalBilled = allTrackedBookings.reduce((s, r) => s + r.billableTotal, 0);
    const totalCollected = allTrackedBookings.reduce((s, r) => s + r.paidAmount, 0);
    const totalBalanceDue = allTrackedBookings.reduce((s, r) => s + r.balanceDue, 0);
    const overdueRows = allTrackedBookings.filter((r) => r.isOverdue);
    const totalOverdue = overdueRows.reduce((s, r) => s + r.balanceDue, 0);
    const openAgentsCount = agentSummaries.filter((a) => a.totalBalanceDue > 0).length;
    const overdueAgentsCount = agentSummaries.filter((a) => a.overdueCount > 0).length;
    const collectionPct =
      totalBilled > 0 ? Math.min(100, Math.round((totalCollected / totalBilled) * 100)) : 0;

    return {
      totalBilled,
      totalCollected,
      totalBalanceDue,
      totalOverdue,
      bookingsCount: allTrackedBookings.length,
      openBookingsCount: allTrackedBookings.filter((r) => !r.isPaid).length,
      overdueBookingsCount: overdueRows.length,
      openAgentsCount,
      overdueAgentsCount,
      collectionPct,
    };
  }, [allTrackedBookings, agentSummaries]);

  const filteredAgents = useMemo(() => {
    const q = norm(search);
    return agentSummaries.filter((row) => {
      if (channelFilter !== 'ALL' && row.agent.channelType !== channelFilter) return false;
      if (statusFilter === 'outstanding' && row.totalBalanceDue <= 0) return false;
      if (statusFilter === 'overdue' && row.overdueCount === 0) return false;
      if (statusFilter === 'partially_paid' && !row.bookings.some((b) => b.isPartial)) return false;
      if (statusFilter === 'invoiced' && !row.bookings.some((b) => b.paymentStatus === 'invoiced')) return false;
      if (statusFilter === 'pending_ota_payout' && !row.bookings.some((b) => b.paymentStatus === 'pending_ota_payout')) return false;
      if (statusFilter === 'paid' && (row.bookingsCount === 0 || row.totalBalanceDue > 0)) return false;
      if (!q) return true;
      return (
        norm(row.agent.name).includes(q) ||
        norm(row.agent.companyName).includes(q) ||
        norm(row.agent.email).includes(q) ||
        row.bookings.some(
          (b) =>
            norm(b.invoiceNumber).includes(q) ||
            norm(b.booking.id).includes(q) ||
            norm(b.booking.customerData?.fullName).includes(q)
        )
      );
    });
  }, [agentSummaries, search, statusFilter, channelFilter]);

  const filteredBookings = useMemo(() => {
    const q = norm(search);
    return allTrackedBookings.filter((row) => {
      if (channelFilter !== 'ALL' && row.channelType !== channelFilter) return false;
      if (statusFilter === 'outstanding' && row.isPaid) return false;
      if (statusFilter === 'overdue' && !row.isOverdue) return false;
      if (statusFilter === 'partially_paid' && !row.isPartial) return false;
      if (statusFilter === 'invoiced' && row.paymentStatus !== 'invoiced') return false;
      if (statusFilter === 'pending_ota_payout' && row.paymentStatus !== 'pending_ota_payout') return false;
      if (statusFilter === 'paid' && !row.isPaid) return false;
      if (!q) return true;
      return (
        norm(row.agentName).includes(q) ||
        norm(row.agentCompany).includes(q) ||
        norm(row.invoiceNumber).includes(q) ||
        norm(row.booking.id).includes(q) ||
        norm(row.booking.customerData?.fullName).includes(q) ||
        norm(row.booking.tourTitle).includes(q)
      );
    });
  }, [allTrackedBookings, search, statusFilter, channelFilter]);

  const filteredReceipts = useMemo(() => {
    const q = norm(search);
    return receiptsList.filter((r) => {
      if (!q) return true;
      return (
        norm(r.receiptNumber).includes(q) ||
        norm(r.agentName).includes(q) ||
        norm(r.partyName).includes(q) ||
        norm(r.invoiceRef).includes(q) ||
        norm(r.methodSummary).includes(q)
      );
    });
  }, [receiptsList, search]);

  const selectedAgentSummary = useMemo(
    () => (selectedAgentKey ? agentSummaries.find((a) => a.agent.key === selectedAgentKey) || null : null),
    [selectedAgentKey, agentSummaries]
  );

  const selectedAgentReceipts = useMemo(
    () => (selectedAgentKey ? receiptsList.filter((r) => r.agentKey === selectedAgentKey) : []),
    [selectedAgentKey, receiptsList]
  );

  const openSinglePaymentModal = (agent: NormalizedAgentRecord, row: TrackedBookingRow) => {
    setPaymentModal({ mode: 'single', agent, bookingRow: row });
    setPayAmountInput(String(Math.round(row.balanceDue)));
    setPayMethod(agent.channelType === 'OTA' ? 'OTA Payout / Settlement' : PAYMENT_METHOD_OPTIONS[0]);
    setPayRef('');
  };

  const openBulkPaymentModal = (summary: AgentSummaryRow) => {
    const openRows = summary.bookings
      .filter((r) => !r.isPaid && r.balanceDue > 0)
      .sort((a, b) => a.dueDate.localeCompare(b.dueDate));
    if (openRows.length === 0) return;
    setPaymentModal({ mode: 'bulk', agent: summary.agent, openRows });
    setPayAmountInput(String(Math.round(summary.totalBalanceDue)));
    setPayMethod(
      summary.agent.channelType === 'OTA' ? 'OTA Payout / Settlement' : PAYMENT_METHOD_OPTIONS[0]
    );
    setPayRef('');
  };

  const handleMarkInvoiced = async (row: TrackedBookingRow) => {
    if (!canSettle) return;
    setBusyBookingId(row.booking.id);
    try {
      const res = await markBookingInvoiceSent(row.booking);
      showToast('success', `Invoice ${res.invoiceNumber} marked as sent (AR posted).`);
    } catch (err: any) {
      showToast('error', err?.message || 'Failed to mark invoice as sent.');
    } finally {
      setBusyBookingId(null);
    }
  };

  const handleSubmitPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!paymentModal || !canSettle) return;
    const rawAmount = Math.round(Number(String(payAmountInput).replace(/[^\d.]/g, '')) || 0);
    if (rawAmount <= 0) {
      showToast('error', 'Enter a valid payment amount greater than 0.');
      return;
    }

    setSubmitting(true);
    try {
      if (paymentModal.mode === 'single' && paymentModal.bookingRow) {
        const res = await recordBookingInvoicePayment(paymentModal.bookingRow.booking, {
          amountIDR: rawAmount,
          paymentMethod: payMethod,
          reference: payRef.trim() || undefined,
        });
        showToast(
          'success',
          `Recorded ${formatIdr(rawAmount)} from ${paymentModal.agent.name} · Receipt ${res.receiptNumber} (${res.nextPaymentStatus === 'paid' ? 'Paid' : 'Partially Paid'})`
        );
      } else if (paymentModal.mode === 'bulk' && paymentModal.openRows) {
        // FIFO allocation oldest due date first
        let remaining = rawAmount;
        let allocatedCount = 0;
        let totalAllocated = 0;
        for (const row of paymentModal.openRows) {
          if (remaining <= 0) break;
          const applyAmt = Math.min(remaining, Math.round(row.balanceDue));
          if (applyAmt <= 0) continue;
          await recordBookingInvoicePayment(row.booking, {
            amountIDR: applyAmt,
            paymentMethod: payMethod,
            reference: payRef.trim() || `Bulk settlement`,
          });
          remaining -= applyAmt;
          totalAllocated += applyAmt;
          allocatedCount += 1;
        }
        showToast(
          'success',
          `Allocated ${formatIdr(totalAllocated)} across ${allocatedCount} invoice${allocatedCount === 1 ? '' : 's'} for ${paymentModal.agent.name}.`
        );
      }
      setPaymentModal(null);
    } catch (err: any) {
      showToast('error', err?.message || 'Failed to record agent payment.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleExportCsv = () => {
    const header =
      tab === 'agents'
        ? [
            'Agent Name',
            'Company',
            'Channel',
            'Payment Mode',
            'Total Bookings',
            'Paid Bookings',
            'Open Bookings',
            'Total Billed (IDR)',
            'Collected (IDR)',
            'Balance Due (IDR)',
            'Overdue (IDR)',
            'Collection Rate %',
            'Oldest Due Date',
          ]
        : [
            'Invoice #',
            'Booking ID',
            'Agent',
            'Channel',
            'Guest',
            'Product',
            'Invoice Date',
            'Due Date',
            'Billable (IDR)',
            'Paid (IDR)',
            'Balance Due (IDR)',
            'Status',
          ];

    const lines =
      tab === 'agents'
        ? filteredAgents.map((r) => [
            r.agent.name,
            r.agent.companyName,
            r.agent.channelType,
            r.agent.paymentMode,
            r.bookingsCount,
            r.paidCount,
            r.openCount,
            Math.round(r.totalBilled),
            Math.round(r.totalCollected),
            Math.round(r.totalBalanceDue),
            Math.round(r.totalOverdueAmount),
            r.collectionRatePct,
            r.oldestDueDate || '',
          ])
        : filteredBookings.map((r) => [
            r.invoiceNumber,
            r.booking.id,
            r.agentName,
            r.channelType,
            r.booking.customerData?.fullName || 'Guest',
            r.booking.tourTitle || r.booking.packageName || 'Booking',
            r.invoiceDate,
            r.dueDate,
            Math.round(r.billableTotal),
            Math.round(r.paidAmount),
            Math.round(r.balanceDue),
            r.statusLabel,
          ]);

    const csv = [header, ...lines].map((row) => row.map(csvCell).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `agent-payments-${tab}-${todayIso}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-5 max-w-[1440px] mx-auto">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            Accounts Receivable · Partner Settlement
          </p>
          <h1 className="text-2xl font-bold tracking-tight text-slate-950 mt-0.5">
            Agent Payment Tracker
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            Track incoming payments, unpaid balances, due dates, and receipts from travel agents and OTA partners.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={tab === 'receipts'}
            className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-[10px] border border-slate-200 bg-white text-sm font-medium text-slate-700 hover:bg-slate-50 hover:border-slate-300 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <Download className="h-4 w-4 text-slate-500" />
            <span>Export CSV</span>
          </button>
        </div>
      </div>

      {/* Toast Feedback */}
      {toast && (
        <div
          className={cn(
            'flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm font-medium',
            toast.type === 'success'
              ? 'bg-[#F0FDFA] border-[#99F6E4] text-[#115E59]'
              : 'bg-red-50 border-red-200 text-red-700'
          )}
        >
          <div className="flex items-center gap-2 min-w-0">
            {toast.type === 'success' ? (
              <CheckCircle2 className="h-4 w-4 shrink-0" />
            ) : (
              <AlertTriangle className="h-4 w-4 shrink-0" />
            )}
            <span className="truncate">{toast.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="p-1 rounded-lg hover:bg-black/5 cursor-pointer shrink-0"
            aria-label="Dismiss notification"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Overdue Alert Strip */}
      {kpis.overdueBookingsCount > 0 && (
        <button
          type="button"
          onClick={() => {
            setStatusFilter('overdue');
            setTab('agents');
          }}
          className="w-full flex items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50/90 px-4 py-2.5 text-left hover:bg-red-50 transition-colors cursor-pointer"
        >
          <div className="flex items-center gap-2 text-[13px] font-semibold text-red-700">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>
              {kpis.overdueBookingsCount} overdue agent invoice
              {kpis.overdueBookingsCount === 1 ? '' : 's'} ({formatCompactIdr(kpis.totalOverdue)}) across{' '}
              {kpis.overdueAgentsCount} partner{kpis.overdueAgentsCount === 1 ? '' : 's'}
            </span>
          </div>
          <span className="inline-flex items-center gap-1 text-xs font-semibold text-red-700 shrink-0">
            Filter overdue <ArrowRight className="h-3.5 w-3.5" />
          </span>
        </button>
      )}

      {/* Top KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-[0_1px_2px_0_rgb(15_23_42/0.03)]">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Total Agent Billed
            </span>
            <Wallet className="h-4 w-4 text-slate-400" />
          </div>
          <p className="text-2xl font-bold text-slate-950 mt-2 tabular-nums">
            {formatIdr(kpis.totalBilled)}
          </p>
          <p className="text-xs text-slate-500 mt-1 tabular-nums">
            {kpis.bookingsCount} booking{kpis.bookingsCount === 1 ? '' : 's'} · {agentSummaries.filter((a) => a.bookingsCount > 0).length} active partner{agentSummaries.filter((a) => a.bookingsCount > 0).length === 1 ? '' : 's'}
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-[0_1px_2px_0_rgb(15_23_42/0.03)]">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Collected from Agents
            </span>
            <CheckCircle2 className="h-4 w-4 text-[#0F766E]" />
          </div>
          <p className="text-2xl font-bold text-[#0F766E] mt-2 tabular-nums">
            {formatIdr(kpis.totalCollected)}
          </p>
          <div className="mt-2 flex items-center gap-2">
            <div className="h-1.5 flex-1 rounded-full bg-slate-100 overflow-hidden">
              <div
                className="h-full rounded-full bg-[#0F766E] transition-all duration-300"
                style={{ width: `${kpis.collectionPct}%` }}
              />
            </div>
            <span className="text-xs font-semibold text-[#115E59] tabular-nums">
              {kpis.collectionPct}%
            </span>
          </div>
        </div>

        <div
          onClick={() => setStatusFilter('outstanding')}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => e.key === 'Enter' && setStatusFilter('outstanding')}
          className="rounded-2xl border border-slate-200 bg-white p-4 shadow-[0_1px_2px_0_rgb(15_23_42/0.03)] hover:border-[#99F6E4] transition-colors cursor-pointer"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Outstanding Balance
            </span>
            <HandCoins className="h-4 w-4 text-amber-600" />
          </div>
          <p className="text-2xl font-bold text-slate-950 mt-2 tabular-nums">
            {formatIdr(kpis.totalBalanceDue)}
          </p>
          <p className="text-xs text-slate-500 mt-1 tabular-nums">
            {kpis.openBookingsCount} open invoice{kpis.openBookingsCount === 1 ? '' : 's'} · {kpis.openAgentsCount} partner{kpis.openAgentsCount === 1 ? '' : 's'} owing
          </p>
        </div>

        <div
          onClick={() => setStatusFilter('overdue')}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => e.key === 'Enter' && setStatusFilter('overdue')}
          className={cn(
            'rounded-2xl border bg-white p-4 shadow-[0_1px_2px_0_rgb(15_23_42/0.03)] transition-colors cursor-pointer',
            kpis.totalOverdue > 0
              ? 'border-red-200 hover:border-red-300'
              : 'border-slate-200 hover:border-slate-300'
          )}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Overdue Past Due Date
            </span>
            <AlertTriangle
              className={cn('h-4 w-4', kpis.totalOverdue > 0 ? 'text-red-600' : 'text-slate-400')}
            />
          </div>
          <p
            className={cn(
              'text-2xl font-bold mt-2 tabular-nums',
              kpis.totalOverdue > 0 ? 'text-red-600' : 'text-slate-950'
            )}
          >
            {formatIdr(kpis.totalOverdue)}
          </p>
          <p className="text-xs text-slate-500 mt-1 tabular-nums">
            {kpis.overdueBookingsCount} overdue · {kpis.overdueAgentsCount} partner{kpis.overdueAgentsCount === 1 ? '' : 's'}
          </p>
        </div>
      </div>

      {/* Controls Bar: Tabs + Search + Filters */}
      <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden shadow-[0_1px_2px_0_rgb(15_23_42/0.03)]">
        <div className="p-3.5 border-b border-slate-100 flex flex-col lg:flex-row lg:items-center gap-3 justify-between">
          {/* Segmented View Tabs */}
          <div className="inline-flex items-center p-1 rounded-xl bg-slate-100 border border-slate-200/70 self-start">
            {(
              [
                { id: 'agents', label: `By Agent (${filteredAgents.length})` },
                { id: 'bookings', label: `Bookings (${filteredBookings.length})` },
                { id: 'receipts', label: `Receipts Log (${filteredReceipts.length})` },
              ] as Array<{ id: ViewTab; label: string }>
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={cn(
                  'px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap',
                  tab === t.id
                    ? 'bg-white text-slate-950 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                )}
              >
                {t.label}
              </button>
            ))}
          </div>

          {/* Search & Dropdown Filters */}
          <div className="flex flex-wrap items-center gap-2 flex-1 lg:justify-end">
            <div className="relative flex-1 min-w-[200px] max-w-xs">
              <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search agent, invoice, guest..."
                className="w-full h-9 pl-9 pr-3 rounded-[10px] border border-slate-200 bg-slate-50/70 text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-[#0F766E] focus:outline-none focus:ring-2 focus:ring-[#0F766E]/15 transition-colors"
              />
            </div>

            {tab !== 'receipts' && (
              <>
                <select
                  aria-label="Filter by payment status"
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
                  className="h-9 px-3 rounded-[10px] border border-slate-200 bg-white text-xs font-semibold text-slate-700 focus:border-[#0F766E] focus:outline-none cursor-pointer"
                >
                  <option value="all">Status: All</option>
                  <option value="outstanding">Balance Due (Unpaid)</option>
                  <option value="overdue">Overdue Only</option>
                  <option value="partially_paid">Partially Paid</option>
                  <option value="invoiced">Invoiced</option>
                  <option value="pending_ota_payout">Pending OTA Payout</option>
                  <option value="paid">Fully Paid</option>
                </select>

                <select
                  aria-label="Filter by channel"
                  value={channelFilter}
                  onChange={(e) => setChannelFilter(e.target.value)}
                  className="h-9 px-3 rounded-[10px] border border-slate-200 bg-white text-xs font-semibold text-slate-700 focus:border-[#0F766E] focus:outline-none cursor-pointer"
                >
                  <option value="ALL">Channel: All</option>
                  <option value="AGENT">Agents</option>
                  <option value="OTA">OTA Channels</option>
                  <option value="CORPORATE">Corporate</option>
                  <option value="HOTEL">Hotels</option>
                </select>
              </>
            )}

            {(statusFilter !== 'all' || channelFilter !== 'ALL' || search) && (
              <button
                type="button"
                onClick={() => {
                  setStatusFilter('all');
                  setChannelFilter('ALL');
                  setSearch('');
                }}
                className="h-9 px-2.5 rounded-[10px] text-xs font-semibold text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer"
              >
                Reset
              </button>
            )}
          </div>
        </div>

        {/* Loading State */}
        {loading ? (
          <div className="py-16 flex flex-col items-center justify-center gap-2 text-slate-500">
            <Loader2 className="h-5 w-5 animate-spin text-[#0F766E]" />
            <span className="text-sm font-medium">Loading agent payment ledger...</span>
          </div>
        ) : tab === 'agents' ? (
          /* BY AGENT TABLE (zero horizontal scroll on desktop) */
          <div className="divide-y divide-slate-100">
            <div className="hidden md:grid md:grid-cols-12 gap-3 px-4 py-2.5 bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              <div className="col-span-3">Agent &amp; Channel</div>
              <div className="col-span-2 text-right">Total Billed</div>
              <div className="col-span-2 text-right">Collected</div>
              <div className="col-span-2 text-right">Balance Due</div>
              <div className="col-span-2">Status / Due</div>
              <div className="col-span-1 text-right">Action</div>
            </div>

            {filteredAgents.length === 0 ? (
              <div className="py-14 text-center px-4">
                <Building2 className="h-8 w-8 text-slate-300 mx-auto mb-2" />
                <p className="text-sm font-semibold text-slate-700">No matching agent accounts</p>
                <p className="text-xs text-slate-500 mt-1">
                  Try clearing your filters or create an agent booking to begin tracking settlements.
                </p>
              </div>
            ) : (
              filteredAgents.map((row) => (
                <div
                  key={row.agent.key}
                  onClick={() => setSelectedAgentKey(row.agent.key)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => e.key === 'Enter' && setSelectedAgentKey(row.agent.key)}
                  className="grid grid-cols-1 md:grid-cols-12 gap-2 md:gap-3 px-4 py-3.5 items-center hover:bg-slate-50/90 transition-colors cursor-pointer"
                >
                  <div className="md:col-span-3 min-w-0">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-sm font-semibold text-slate-950 truncate">
                        {row.agent.name}
                      </span>
                      <span className="px-1.5 py-0.5 rounded-md bg-slate-100 text-slate-600 text-[10px] font-semibold uppercase tracking-wide shrink-0">
                        {row.agent.channelType}
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 truncate mt-0.5">
                      {row.bookingsCount} booking{row.bookingsCount === 1 ? '' : 's'}
                      {row.bookingsCount > 0 ? ` · ${row.paidCount} paid` : ''}
                      {row.agent.companyName && row.agent.companyName !== row.agent.name
                        ? ` · ${row.agent.companyName}`
                        : ''}
                    </p>
                  </div>

                  <div className="md:col-span-2 flex md:block items-center justify-between md:text-right">
                    <span className="md:hidden text-xs text-slate-500">Billed</span>
                    <span className="text-sm font-semibold text-slate-900 tabular-nums">
                      {formatIdr(row.totalBilled)}
                    </span>
                  </div>

                  <div className="md:col-span-2 flex md:block items-center justify-between md:text-right">
                    <span className="md:hidden text-xs text-slate-500">Collected</span>
                    <div>
                      <span className="text-sm font-semibold text-[#0F766E] tabular-nums">
                        {formatIdr(row.totalCollected)}
                      </span>
                      {row.totalBilled > 0 && (
                        <p className="text-[11px] text-slate-400 tabular-nums">
                          {row.collectionRatePct}% collected
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="md:col-span-2 flex md:block items-center justify-between md:text-right">
                    <span className="md:hidden text-xs text-slate-500">Balance Due</span>
                    <div>
                      <span
                        className={cn(
                          'text-sm font-bold tabular-nums',
                          row.totalOverdueAmount > 0
                            ? 'text-red-600'
                            : row.totalBalanceDue > 0
                            ? 'text-slate-950'
                            : 'text-slate-400'
                        )}
                      >
                        {formatIdr(row.totalBalanceDue)}
                      </span>
                      {row.agent.creditLimitIDR > 0 && row.totalBalanceDue > 0 && (
                        <p className="text-[11px] text-slate-400 tabular-nums">
                          {row.creditUsedPct}% of limit
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="md:col-span-2 flex flex-col items-start gap-0.5">
                    {row.bookingsCount === 0 ? (
                      <span className="text-xs font-medium text-slate-400">No bookings yet</span>
                    ) : row.totalBalanceDue <= 0 ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 text-[11px] font-semibold text-emerald-700">
                        <Check className="h-3 w-3" /> Settled
                      </span>
                    ) : row.overdueCount > 0 ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-red-50 border border-red-200 text-[11px] font-semibold text-red-700 tabular-nums">
                        Overdue · {row.maxDaysOverdue}d
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-50 border border-amber-200 text-[11px] font-semibold text-amber-800">
                        {row.openCount} Open
                      </span>
                    )}
                    {row.oldestDueDate && row.totalBalanceDue > 0 && (
                      <span className="text-[11px] text-slate-400 tabular-nums">
                        Due {row.oldestDueDate}
                      </span>
                    )}
                  </div>

                  <div className="md:col-span-1 flex items-center justify-end gap-1">
                    <span className="inline-flex items-center gap-0.5 text-xs font-semibold text-[#0F766E] hover:text-[#115E59]">
                      Details <ChevronRight className="h-3.5 w-3.5" />
                    </span>
                  </div>
                </div>
              ))
            )}
          </div>
        ) : tab === 'bookings' ? (
          /* ALL AGENT BOOKINGS TABLE */
          <div className="divide-y divide-slate-100">
            <div className="hidden md:grid md:grid-cols-12 gap-3 px-4 py-2.5 bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              <div className="col-span-3">Invoice &amp; Guest</div>
              <div className="col-span-2">Agent</div>
              <div className="col-span-2 text-right">Billed / Paid</div>
              <div className="col-span-2 text-right">Balance Due</div>
              <div className="col-span-1">Status</div>
              <div className="col-span-2 text-right">Action</div>
            </div>

            {filteredBookings.length === 0 ? (
              <div className="py-14 text-center px-4">
                <FileText className="h-8 w-8 text-slate-300 mx-auto mb-2" />
                <p className="text-sm font-semibold text-slate-700">No matching agent bookings</p>
              </div>
            ) : (
              filteredBookings.map((row) => {
                const ag = agentSummaries.find((a) => a.agent.key === row.agentKey)?.agent;
                return (
                  <div
                    key={row.booking.id}
                    className="grid grid-cols-1 md:grid-cols-12 gap-2 md:gap-3 px-4 py-3 items-center hover:bg-slate-50/80 transition-colors"
                  >
                    <div className="md:col-span-3 min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="text-sm font-semibold text-slate-950 tabular-nums truncate">
                          {row.invoiceNumber}
                        </span>
                        <span className="text-[11px] text-slate-400 tabular-nums shrink-0">
                          #{row.booking.id.slice(-6).toUpperCase()}
                        </span>
                      </div>
                      <p className="text-xs text-slate-500 truncate mt-0.5">
                        {row.booking.customerData?.fullName || 'Guest'} · {row.booking.tourTitle || row.booking.packageName}
                      </p>
                    </div>

                    <div className="md:col-span-2 min-w-0">
                      <button
                        type="button"
                        onClick={() => setSelectedAgentKey(row.agentKey)}
                        className="text-sm font-medium text-[#0F766E] hover:underline truncate max-w-full cursor-pointer text-left"
                      >
                        {row.agentName}
                      </button>
                      <p className="text-[11px] text-slate-400 tabular-nums">
                        Due {row.dueDate}
                      </p>
                    </div>

                    <div className="md:col-span-2 flex md:block items-center justify-between md:text-right">
                      <span className="md:hidden text-xs text-slate-500">Billed / Paid</span>
                      <div>
                        <p className="text-sm font-semibold text-slate-900 tabular-nums">
                          {formatIdr(row.billableTotal)}
                        </p>
                        <p className="text-[11px] text-[#0F766E] tabular-nums">
                          Paid {formatIdr(row.paidAmount)}
                        </p>
                      </div>
                    </div>

                    <div className="md:col-span-2 flex md:block items-center justify-between md:text-right">
                      <span className="md:hidden text-xs text-slate-500">Balance Due</span>
                      <span
                        className={cn(
                          'text-sm font-bold tabular-nums',
                          row.isOverdue
                            ? 'text-red-600'
                            : row.balanceDue > 0
                            ? 'text-slate-950'
                            : 'text-slate-400'
                        )}
                      >
                        {formatIdr(row.balanceDue)}
                      </span>
                    </div>

                    <div className="md:col-span-1">
                      <span
                        className={cn(
                          'inline-flex items-center px-2 py-0.5 rounded-md border text-[11px] font-semibold whitespace-nowrap',
                          row.statusBadgeClass
                        )}
                      >
                        {row.statusLabel}
                      </span>
                    </div>

                    <div className="md:col-span-2 flex items-center justify-end gap-1.5 flex-wrap">
                      {!row.isPaid && canSettle && ag && (
                        <button
                          type="button"
                          onClick={() => openSinglePaymentModal(ag, row)}
                          className="h-7 px-2.5 rounded-lg bg-[#0F766E] text-white text-xs font-semibold hover:bg-[#115E59] transition-colors cursor-pointer whitespace-nowrap"
                        >
                          Record Pay
                        </button>
                      )}
                      {!row.isPaid && row.paymentStatus === 'pending' && canSettle && (
                        <button
                          type="button"
                          disabled={busyBookingId === row.booking.id}
                          onClick={() => handleMarkInvoiced(row)}
                          className="h-7 px-2 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer disabled:opacity-50"
                          title="Mark Invoiced & Post AR"
                        >
                          {busyBookingId === row.booking.id ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Send className="h-3.5 w-3.5" />
                          )}
                        </button>
                      )}
                      {onOpenBooking && (
                        <button
                          type="button"
                          onClick={() => onOpenBooking(row.booking)}
                          className="h-7 px-2.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer"
                        >
                          View
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        ) : (
          /* RECEIPTS LOG TABLE */
          <div className="divide-y divide-slate-100">
            <div className="hidden md:grid md:grid-cols-12 gap-3 px-4 py-2.5 bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              <div className="col-span-2">Receipt #</div>
              <div className="col-span-2">Date</div>
              <div className="col-span-3">Agent / Party</div>
              <div className="col-span-3">Method &amp; Reference</div>
              <div className="col-span-2 text-right">Amount</div>
            </div>

            {filteredReceipts.length === 0 ? (
              <div className="py-14 text-center px-4">
                <Receipt className="h-8 w-8 text-slate-300 mx-auto mb-2" />
                <p className="text-sm font-semibold text-slate-700">No agent payment receipts recorded yet</p>
                <p className="text-xs text-slate-500 mt-1">
                  When you record a payment from an agent, the official receipt and GL journal appear here automatically.
                </p>
              </div>
            ) : (
              filteredReceipts.map((r) => (
                <div
                  key={r.id}
                  className="grid grid-cols-1 md:grid-cols-12 gap-2 md:gap-3 px-4 py-3 items-center hover:bg-slate-50/80 transition-colors"
                >
                  <div className="md:col-span-2">
                    <span className="text-sm font-semibold text-slate-950 tabular-nums">
                      {r.receiptNumber}
                    </span>
                    <p className="text-[11px] text-slate-400 tabular-nums">{r.invoiceRef}</p>
                  </div>
                  <div className="md:col-span-2 text-xs font-medium text-slate-600 tabular-nums">
                    {r.date}
                  </div>
                  <div className="md:col-span-3 min-w-0">
                    <button
                      type="button"
                      onClick={() => setSelectedAgentKey(r.agentKey)}
                      className="text-sm font-semibold text-[#0F766E] hover:underline truncate max-w-full cursor-pointer text-left"
                    >
                      {r.agentName}
                    </button>
                    <p className="text-[11px] text-slate-400 truncate">By {r.createdBy}</p>
                  </div>
                  <div className="md:col-span-3 text-xs text-slate-600 truncate">
                    {r.methodSummary}
                  </div>
                  <div className="md:col-span-2 text-left md:text-right">
                    <span className="text-sm font-bold text-[#0F766E] tabular-nums">
                      +{formatIdr(r.amountIDR)}
                    </span>
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </div>

      {/* AGENT PAYMENT DETAILS SLIDE-OVER DRAWER */}
      {selectedAgentSummary && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-slate-950/40 backdrop-blur-[2px]"
          onClick={() => setSelectedAgentKey(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl h-full bg-white shadow-2xl border-l border-slate-200 flex flex-col overflow-hidden"
          >
            {/* Drawer Header */}
            <div className="px-6 py-4 border-b border-slate-200 flex items-start justify-between gap-4 shrink-0 bg-slate-50/60">
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="text-lg font-bold text-slate-950 truncate">
                    {selectedAgentSummary.agent.name}
                  </h2>
                  <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 text-[10px] font-bold uppercase tracking-wider">
                    {selectedAgentSummary.agent.channelType}
                  </span>
                </div>
                <p className="text-xs text-slate-500 mt-1 truncate">
                  {[
                    selectedAgentSummary.agent.companyName !== selectedAgentSummary.agent.name
                      ? selectedAgentSummary.agent.companyName
                      : '',
                    selectedAgentSummary.agent.email,
                    selectedAgentSummary.agent.phone,
                    selectedAgentSummary.agent.paymentMode.replace(/_/g, ' '),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedAgentKey(null)}
                aria-label="Close drawer"
                className="h-8 w-8 rounded-lg flex items-center justify-center text-slate-500 hover:bg-slate-200/70 hover:text-slate-900 cursor-pointer shrink-0"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Drawer Body */}
            <div className="flex-1 overflow-y-auto p-6 space-y-5">
              {/* Mini KPI Summary */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="rounded-xl border border-slate-200 p-3 bg-white">
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                    Total Billed
                  </p>
                  <p className="text-sm font-bold text-slate-950 mt-1 tabular-nums">
                    {formatIdr(selectedAgentSummary.totalBilled)}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 p-3 bg-white">
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                    Collected
                  </p>
                  <p className="text-sm font-bold text-[#0F766E] mt-1 tabular-nums">
                    {formatIdr(selectedAgentSummary.totalCollected)}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 p-3 bg-white">
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                    Balance Due
                  </p>
                  <p className="text-sm font-bold text-slate-950 mt-1 tabular-nums">
                    {formatIdr(selectedAgentSummary.totalBalanceDue)}
                  </p>
                </div>
                <div
                  className={cn(
                    'rounded-xl border p-3 bg-white',
                    selectedAgentSummary.totalOverdueAmount > 0 ? 'border-red-200' : 'border-slate-200'
                  )}
                >
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                    Overdue
                  </p>
                  <p
                    className={cn(
                      'text-sm font-bold mt-1 tabular-nums',
                      selectedAgentSummary.totalOverdueAmount > 0 ? 'text-red-600' : 'text-slate-900'
                    )}
                  >
                    {formatIdr(selectedAgentSummary.totalOverdueAmount)}
                  </p>
                </div>
              </div>

              {/* Credit Limit Utilization */}
              {selectedAgentSummary.agent.creditLimitIDR > 0 && (
                <div className="rounded-xl border border-slate-200 p-4 bg-slate-50/70">
                  <div className="flex items-center justify-between text-xs font-semibold mb-2">
                    <span className="text-slate-700">Credit Limit Utilization</span>
                    <span className="tabular-nums text-slate-900">
                      {formatIdr(selectedAgentSummary.totalBalanceDue)} /{' '}
                      {formatIdr(selectedAgentSummary.agent.creditLimitIDR)} ({selectedAgentSummary.creditUsedPct}%)
                    </span>
                  </div>
                  <div className="h-2 rounded-full bg-slate-200 overflow-hidden">
                    <div
                      className={cn(
                        'h-full rounded-full transition-all',
                        selectedAgentSummary.creditUsedPct >= 90
                          ? 'bg-red-600'
                          : selectedAgentSummary.creditUsedPct >= 70
                          ? 'bg-amber-500'
                          : 'bg-[#0F766E]'
                      )}
                      style={{ width: `${selectedAgentSummary.creditUsedPct}%` }}
                    />
                  </div>
                </div>
              )}

              {/* Bulk Payment CTA */}
              {canSettle && selectedAgentSummary.openCount > 0 && (
                <div className="flex items-center justify-between gap-3 rounded-xl border border-[#99F6E4] bg-[#F0FDFA] px-4 py-3">
                  <div>
                    <p className="text-sm font-semibold text-[#115E59]">
                      {selectedAgentSummary.openCount} unpaid invoice
                      {selectedAgentSummary.openCount === 1 ? '' : 's'} totaling{' '}
                      {formatIdr(selectedAgentSummary.totalBalanceDue)}
                    </p>
                    <p className="text-xs text-[#0F766E] mt-0.5">
                      Record a lump-sum transfer and apply automatically to oldest due invoices first.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => openBulkPaymentModal(selectedAgentSummary)}
                    className="h-9 px-3.5 rounded-[10px] bg-[#0F766E] text-white text-xs font-semibold hover:bg-[#115E59] transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  >
                    Record Settlement
                  </button>
                </div>
              )}

              {/* Bookings Breakdown */}
              <div>
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2.5">
                  Bookings &amp; Invoices ({selectedAgentSummary.bookings.length})
                </h3>
                {selectedAgentSummary.bookings.length === 0 ? (
                  <p className="text-xs text-slate-500 border border-dashed border-slate-200 rounded-xl p-6 text-center">
                    No active bookings for this agent yet.
                  </p>
                ) : (
                  <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
                    {selectedAgentSummary.bookings.map((r) => (
                      <div key={r.booking.id} className="p-3.5 bg-white space-y-2">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-sm font-semibold text-slate-950 tabular-nums">
                                {r.invoiceNumber}
                              </span>
                              <span
                                className={cn(
                                  'px-1.5 py-0.5 rounded-md border text-[10px] font-semibold',
                                  r.statusBadgeClass
                                )}
                              >
                                {r.statusLabel}
                              </span>
                            </div>
                            <p className="text-xs text-slate-500 truncate mt-0.5">
                              {r.booking.customerData?.fullName || 'Guest'} ·{' '}
                              {r.booking.tourTitle || r.booking.packageName} · Due {r.dueDate}
                            </p>
                          </div>
                          <div className="text-right shrink-0">
                            <p className="text-sm font-bold text-slate-950 tabular-nums">
                              {formatIdr(r.billableTotal)}
                            </p>
                            <p className="text-[11px] text-slate-500 tabular-nums">
                              Paid {formatIdr(r.paidAmount)} · Due {formatIdr(r.balanceDue)}
                            </p>
                          </div>
                        </div>
                        <div className="flex items-center justify-end gap-1.5">
                          {!r.isPaid && r.paymentStatus === 'pending' && canSettle && (
                            <button
                              type="button"
                              disabled={busyBookingId === r.booking.id}
                              onClick={() => handleMarkInvoiced(r)}
                              className="h-7 px-2.5 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
                            >
                              {busyBookingId === r.booking.id ? 'Sending...' : 'Mark Invoiced'}
                            </button>
                          )}
                          {!r.isPaid && canSettle && (
                            <button
                              type="button"
                              onClick={() => openSinglePaymentModal(selectedAgentSummary.agent, r)}
                              className="h-7 px-2.5 rounded-lg bg-[#0F766E] text-white text-xs font-semibold hover:bg-[#115E59] cursor-pointer"
                            >
                              Record Payment
                            </button>
                          )}
                          {onOpenBooking && (
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedAgentKey(null);
                                onOpenBooking(r.booking);
                              }}
                              className="h-7 px-2.5 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                            >
                              View Booking
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Payment Receipts for This Agent */}
              <div>
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2.5">
                  Payment Receipts Received ({selectedAgentReceipts.length})
                </h3>
                {selectedAgentReceipts.length === 0 ? (
                  <p className="text-xs text-slate-500 border border-dashed border-slate-200 rounded-xl p-5 text-center">
                    No receipts recorded for this agent yet.
                  </p>
                ) : (
                  <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
                    {selectedAgentReceipts.map((rc) => (
                      <div
                        key={rc.id}
                        className="px-3.5 py-2.5 bg-white flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-slate-900 tabular-nums">
                            {rc.receiptNumber} · {rc.date} · Ref {rc.invoiceRef}
                          </p>
                          <p className="text-[11px] text-slate-500 truncate mt-0.5">
                            {rc.methodSummary}
                          </p>
                        </div>
                        <span className="text-xs font-bold text-[#0F766E] tabular-nums shrink-0">
                          +{formatIdr(rc.amountIDR)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* RECORD PAYMENT MODAL (Single or Bulk FIFO Settlement) */}
      {paymentModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/45 backdrop-blur-[2px]"
          onClick={() => !submitting && setPaymentModal(null)}
        >
          <form
            onSubmit={handleSubmitPayment}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white shadow-2xl overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-slate-100 flex items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-slate-950">
                  {paymentModal.mode === 'bulk'
                    ? 'Record Agent Settlement'
                    : 'Record Agent Payment'}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  {paymentModal.agent.name}
                  {paymentModal.mode === 'single' && paymentModal.bookingRow
                    ? ` · ${paymentModal.bookingRow.invoiceNumber}`
                    : ` · FIFO across ${paymentModal.openRows?.length || 0} open invoice(s)`}
                </p>
              </div>
              <button
                type="button"
                disabled={submitting}
                onClick={() => setPaymentModal(null)}
                className="h-8 w-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
                aria-label="Close modal"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              {paymentModal.mode === 'single' && paymentModal.bookingRow && (
                <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 flex items-center justify-between text-xs">
                  <span className="text-slate-600">Current Balance Due</span>
                  <span className="font-bold text-slate-950 tabular-nums">
                    {formatIdr(paymentModal.bookingRow.balanceDue)}
                  </span>
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Amount Received (IDR)
                </label>
                <input
                  type="number"
                  min={1}
                  required
                  value={payAmountInput}
                  onChange={(e) => setPayAmountInput(e.target.value)}
                  className="w-full h-10 px-3 rounded-[10px] border border-slate-200 bg-slate-50/70 text-sm font-semibold text-slate-950 tabular-nums focus:bg-white focus:border-[#0F766E] focus:outline-none focus:ring-2 focus:ring-[#0F766E]/15"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Payment Method
                </label>
                <select
                  value={payMethod}
                  onChange={(e) => setPayMethod(e.target.value)}
                  className="w-full h-10 px-3 rounded-[10px] border border-slate-200 bg-white text-sm text-slate-900 focus:border-[#0F766E] focus:outline-none cursor-pointer"
                >
                  {PAYMENT_METHOD_OPTIONS.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Transfer Reference / Note (Optional)
                </label>
                <input
                  type="text"
                  value={payRef}
                  onChange={(e) => setPayRef(e.target.value)}
                  placeholder="e.g. TRF-BCA-20261226-001"
                  className="w-full h-10 px-3 rounded-[10px] border border-slate-200 bg-slate-50/70 text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-[#0F766E] focus:outline-none"
                />
              </div>

              <p className="text-[11px] text-slate-500 leading-relaxed">
                Posts a Customer Receipt and balanced General Ledger entry (Debit Bank / Credit Accounts Receivable) automatically.
              </p>
            </div>

            <div className="px-5 py-3.5 border-t border-slate-100 bg-slate-50/60 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setPaymentModal(null)}
                className="h-9 px-4 rounded-[10px] border border-slate-200 bg-white text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="inline-flex items-center gap-1.5 h-9 px-4 rounded-[10px] bg-[#0F766E] text-white text-sm font-semibold hover:bg-[#115E59] transition-colors cursor-pointer disabled:opacity-50"
              >
                {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
                <span>Confirm Payment</span>
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
