import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  collection,
  doc,
  getDoc,
  limit,
  onSnapshot,
  query,
  runTransaction,
  serverTimestamp,
  updateDoc,
} from 'firebase/firestore';
import {
  AlertTriangle,
  ArrowRight,
  Building2,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock,
  Download,
  ExternalLink,
  Eye,
  FileText,
  HandCoins,
  Loader2,
  Receipt,
  Search,
  Send,
  Wallet,
  X,
  XCircle,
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
import { isSafeExternalHttpUrl } from '../../lib/security';
import { cn } from '../../lib/utils';

interface AgentPaymentTrackerProps {
  bookings: Booking[];
  users: UserProfile[];
  effectiveRole: NormalizedRole;
  currentUserProfile?: UserProfile | null;
  onOpenBooking?: (booking: Booking) => void;
}

type ViewTab = 'submissions' | 'agents' | 'bookings' | 'receipts';
type StatusFilter =
  | 'all'
  | 'outstanding'
  | 'overdue'
  | 'partially_paid'
  | 'invoiced'
  | 'pending_ota_payout'
  | 'paid';
type SubmissionFilter = 'all' | 'pending' | 'verified' | 'rejected';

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

interface NormalizedSubmission {
  id: string;
  referenceCode: string;
  transferReference: string;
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
  proofUrl: string;
  proofFileName: string;
  notes: string;
  status: 'pending' | 'verified' | 'rejected';
  rejectionReason: string;
  verifiedAt?: string;
  rejectedAt?: string;
}

interface AgentSummaryRow {
  agent: NormalizedAgentRecord;
  bookingsCount: number;
  paidCount: number;
  openCount: number;
  overdueCount: number;
  pendingSubmissionsCount: number;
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
  if (/^[\s]*[=+\-@\t\r]/.test(s) && !/^[-+]?\d+(?:\.\d+)?$/.test(s.trim())) {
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
  if (
    src.startsWith('ota') ||
    src.includes('agent') ||
    src.includes('viator') ||
    src.includes('klook') ||
    src.includes('getyourguide') ||
    src.includes('tripadvisor') ||
    src.includes('booking.com')
  ) {
    return true;
  }
  if (
    pm.includes('agent credit') ||
    pm.includes('ota settlement') ||
    pm.includes('ota collect') ||
    pm.includes('invoiced')
  ) {
    return true;
  }
  return false;
}

function isSafeProofPreviewUrl(raw?: string | null): boolean {
  const s = String(raw || '').trim();
  if (!s) return false;
  if (isSafeExternalHttpUrl(s).safe) return true;
  if (s.startsWith('/') && !s.startsWith('//')) return true;
  if (/^data:image\/(png|jpe?g|webp|gif);base64,/i.test(s)) return true;
  return false;
}

function isImageUrl(raw: string): boolean {
  const s = raw.trim().toLowerCase();
  if (s.startsWith('data:image/')) return true;
  return /\.(png|jpe?g|webp|gif)(\?.*)?$/i.test(s);
}

function normalizeSubmissionStatus(raw?: string): 'pending' | 'verified' | 'rejected' {
  const s = String(raw || '').toLowerCase().trim();
  if (s === 'verified' || s === 'approved') return 'verified';
  if (s === 'rejected' || s === 'declined') return 'rejected';
  return 'pending';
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
  const [rawSubmissions, setRawSubmissions] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  const [tab, setTab] = useState<ViewTab>('agents');
  const didAutoSelectTab = useRef(false);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [submissionFilter, setSubmissionFilter] = useState<SubmissionFilter>('pending');
  const [channelFilter, setChannelFilter] = useState<string>('ALL');

  const [selectedAgentKey, setSelectedAgentKey] = useState<string | null>(null);
  const [proofPreview, setProofPreview] = useState<NormalizedSubmission | null>(null);
  const [rejectModalSub, setRejectModalSub] = useState<NormalizedSubmission | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [submissionBusyId, setSubmissionBusyId] = useState<string | null>(null);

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
    }, 5000);
  };

  useEffect(() => {
    let agentsDone = false;
    let docsDone = false;
    let subsDone = false;
    const checkDone = () => {
      if (agentsDone && docsDone && subsDone) setLoading(false);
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

    const unsubSubs = onSnapshot(
      query(collection(db, 'agent_payment_submissions'), limit(300)),
      (snap) => {
        setRawSubmissions(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) })));
        subsDone = true;
        checkDone();
      },
      () => {
        subsDone = true;
        checkDone();
      }
    );

    return () => {
      unsubAgents();
      unsubDocs();
      unsubSubs();
    };
  }, []);

  // Normalize all agent-submitted payment confirmations
  const submissions = useMemo<NormalizedSubmission[]>(() => {
    return rawSubmissions
      .map((s) => ({
        id: String(s.id),
        referenceCode: String(s.referenceCode || s.referenceNumber || `PAY-${String(s.id).slice(-6).toUpperCase()}`),
        transferReference: String(s.transferReference || s.referenceNumber || s.referenceCode || ''),
        agentId: String(s.agentId || ''),
        agentName: String(s.agentName || s.agentCompany || 'Agent Partner'),
        agentCompany: String(s.agentCompany || ''),
        agentEmail: String(s.agentEmail || '').trim().toLowerCase(),
        bookingIds: Array.isArray(s.bookingIds) ? s.bookingIds.map(String) : [],
        invoiceNumbers: Array.isArray(s.invoiceNumbers) ? s.invoiceNumbers.map(String) : [],
        amountIDR: Math.max(0, Number(s.amountIDR || 0)),
        paymentMethod: String(s.paymentMethod || 'Bank Transfer'),
        transferDate: String(s.transferDate || s.paymentDate || todayIso).slice(0, 10),
        senderBank: String(s.senderBank || ''),
        senderAccountName: String(s.senderAccountName || s.senderName || ''),
        proofUrl: String(s.proofUrl || s.receiptUrl || '').trim(),
        proofFileName: String(s.proofFileName || '').trim(),
        notes: String(s.notes || '').trim(),
        status: normalizeSubmissionStatus(s.status),
        rejectionReason: String(s.rejectionReason || '').trim(),
        verifiedAt: s.verifiedAt ? String(s.verifiedAt) : undefined,
        rejectedAt: s.rejectedAt ? String(s.rejectedAt) : undefined,
      }))
      .sort((a, b) => {
        const order = { pending: 0, verified: 1, rejected: 2 };
        if (order[a.status] !== order[b.status]) return order[a.status] - order[b.status];
        return b.transferDate.localeCompare(a.transferDate);
      });
  }, [rawSubmissions, todayIso]);

  const pendingSubmissions = useMemo(
    () => submissions.filter((s) => s.status === 'pending'),
    [submissions]
  );

  // Detect non-rejected submissions that target the exact same invoice/booking more than once
  const duplicateInvoiceSubIds = useMemo(() => {
    const counts = new Map<string, number>();
    const activeSubs = submissions.filter((s) => s.status !== 'rejected');
    for (const s of activeSubs) {
      const keys = new Set<string>([
        ...s.bookingIds.map((id) => `b:${id}`),
        ...s.invoiceNumbers.map((inv) => `i:${inv.toUpperCase()}`),
      ]);
      keys.forEach((k) => counts.set(k, (counts.get(k) || 0) + 1));
    }
    const dups = new Set<string>();
    for (const s of activeSubs) {
      const keys = [
        ...s.bookingIds.map((id) => `b:${id}`),
        ...s.invoiceNumbers.map((inv) => `i:${inv.toUpperCase()}`),
      ];
      if (keys.some((k) => (counts.get(k) || 0) > 1)) {
        dups.add(s.id);
      }
    }
    return dups;
  }, [submissions]);

  const verifyingSubRef = useRef<string | null>(null);

  // Auto-open Submitted Payments tab on first load if there are pending verifications
  useEffect(() => {
    if (!loading && !didAutoSelectTab.current) {
      didAutoSelectTab.current = true;
      if (pendingSubmissions.length > 0) {
        setTab('submissions');
        setSubmissionFilter('pending');
      }
    }
  }, [loading, pendingSubmissions.length]);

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

  const submissionMatchesAgent = (sub: NormalizedSubmission, ag: NormalizedAgentRecord): boolean => {
    if (sub.agentId && sub.agentId === ag.id) return true;
    if (sub.agentEmail && ag.email && norm(sub.agentEmail) === norm(ag.email)) return true;
    if (sub.agentName && norm(sub.agentName) === norm(ag.name)) return true;
    if (sub.agentCompany && ag.companyName && norm(sub.agentCompany) === norm(ag.companyName)) return true;
    return false;
  };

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
      const pendingSubsCount = pendingSubmissions.filter((s) => submissionMatchesAgent(s, ag)).length;
      if (agRows.length === 0 && !ag.fromDirectory && pendingSubsCount === 0) return;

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
        pendingSubmissionsCount: pendingSubsCount,
        totalBilled,
        totalCollected,
        totalBalanceDue,
        totalOverdueAmount,
        totalCommission,
        collectionRatePct:
          totalBilled > 0 ? Math.min(100, Math.round((totalCollected / totalBilled) * 100)) : 0,
        creditUsedPct:
          ag.creditLimitIDR > 0
            ? Math.min(100, Math.round((totalBalanceDue / ag.creditLimitIDR) * 100))
            : 0,
        oldestDueDate,
        maxDaysOverdue,
        bookings: agRows,
      });
    });

    summaries.sort((a, b) => {
      if (a.pendingSubmissionsCount !== b.pendingSubmissionsCount) {
        return b.pendingSubmissionsCount - a.pendingSubmissionsCount;
      }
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
  }, [directoryAgents, bookings, salesDocByBooking, todayIso, pendingSubmissions]);

  // Receipts log from accounting_docs where docType === 'CUSTOMER_RECEIPT'
  const receiptsList = useMemo<ReceiptRow[]>(() => {
    const out: ReceiptRow[] = [];
    accountingDocs.forEach((d) => {
      if (d.docType !== 'CUSTOMER_RECEIPT') return;
      const bId = String(d.bookingId || '');
      const matchedAgent = bId ? bookingIdToAgent.get(bId) : undefined;
      if (!matchedAgent) {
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

  // Global KPI totals across all tracked agent bookings + pending submissions
  const kpis = useMemo(() => {
    const totalBilled = allTrackedBookings.reduce((s, r) => s + r.billableTotal, 0);
    const totalCollected = allTrackedBookings.reduce((s, r) => s + r.paidAmount, 0);
    const totalBalanceDue = allTrackedBookings.reduce((s, r) => s + r.balanceDue, 0);
    const overdueRows = allTrackedBookings.filter((r) => r.isOverdue);
    const totalOverdue = overdueRows.reduce((s, r) => s + r.balanceDue, 0);
    const pendingSubTotal = pendingSubmissions.reduce((s, r) => s + r.amountIDR, 0);
    const openAgentsCount = agentSummaries.filter((a) => a.totalBalanceDue > 0).length;
    const overdueAgentsCount = agentSummaries.filter((a) => a.overdueCount > 0).length;
    const collectionPct =
      totalBilled > 0 ? Math.min(100, Math.round((totalCollected / totalBilled) * 100)) : 0;

    return {
      totalBilled,
      totalCollected,
      totalBalanceDue,
      totalOverdue,
      pendingSubTotal,
      pendingSubCount: pendingSubmissions.length,
      bookingsCount: allTrackedBookings.length,
      openBookingsCount: allTrackedBookings.filter((r) => !r.isPaid).length,
      overdueBookingsCount: overdueRows.length,
      openAgentsCount,
      overdueAgentsCount,
      collectionPct,
    };
  }, [allTrackedBookings, agentSummaries, pendingSubmissions]);

  const filteredSubmissions = useMemo(() => {
    const q = norm(search);
    return submissions.filter((s) => {
      if (submissionFilter !== 'all' && s.status !== submissionFilter) return false;
      if (!q) return true;
      return (
        norm(s.referenceCode).includes(q) ||
        norm(s.transferReference).includes(q) ||
        norm(s.agentName).includes(q) ||
        norm(s.agentCompany).includes(q) ||
        norm(s.senderAccountName).includes(q) ||
        norm(s.senderBank).includes(q) ||
        s.invoiceNumbers.some((inv) => norm(inv).includes(q))
      );
    });
  }, [submissions, submissionFilter, search]);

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

  const selectedAgentSubmissions = useMemo(
    () =>
      selectedAgentSummary
        ? submissions.filter((s) => submissionMatchesAgent(s, selectedAgentSummary.agent))
        : [],
    [selectedAgentSummary, submissions]
  );

  const selectedAgentReceipts = useMemo(
    () => (selectedAgentKey ? receiptsList.filter((r) => r.agentKey === selectedAgentKey) : []),
    [selectedAgentKey, receiptsList]
  );

  const handleVerifySubmission = async (sub: NormalizedSubmission) => {
    if (!canSettle) {
      showToast('error', 'Only Accounting, Manager, or Super Admin can verify agent payments.');
      return;
    }
    if (verifyingSubRef.current === sub.id || submissionBusyId === sub.id) {
      return;
    }
    verifyingSubRef.current = sub.id;
    setSubmissionBusyId(sub.id);
    let claimed = false;

    try {
      const subRef = doc(db, 'agent_payment_submissions', sub.id);

      // Atomically claim this submission so double-clicks or concurrent reviewers cannot verify twice
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(subRef);
        if (!snap.exists()) throw new Error('Payment submission no longer exists.');
        const currentStatus = String(snap.data()?.status || '').toLowerCase();
        if (currentStatus === 'verified') {
          throw new Error(`Submission ${sub.referenceCode} has already been verified.`);
        }
        if (currentStatus === 'rejected') {
          throw new Error(`Submission ${sub.referenceCode} has already been rejected.`);
        }
        if (currentStatus === 'verifying') {
          throw new Error(`Submission ${sub.referenceCode} is currently being verified.`);
        }
        tx.update(subRef, {
          status: 'verifying',
          updatedAt: serverTimestamp(),
        });
      });
      claimed = true;

      let remaining = sub.amountIDR;
      let recordedCount = 0;
      let skippedAlreadyPaidCount = 0;

      // Resolve linked bookings by ID or by matching invoiceNumbers
      const targetBookings: Booking[] = [];
      sub.bookingIds.forEach((bId) => {
        const found = bookings.find((b) => b.id === bId);
        if (found && !targetBookings.some((x) => x.id === found.id)) {
          targetBookings.push(found);
        }
      });
      if (targetBookings.length === 0 && sub.invoiceNumbers.length > 0) {
        const invSet = new Set(sub.invoiceNumbers.map((x) => x.toUpperCase()));
        bookings.forEach((b) => {
          const invNo = buildDeterministicInvoiceNumber(b).toUpperCase();
          if (invSet.has(invNo) && !targetBookings.some((x) => x.id === b.id)) {
            targetBookings.push(b);
          }
        });
      }

      for (const b of targetBookings) {
        if (remaining <= 0) break;
        // Always read the fresh Firestore booking doc so already-paid invoices are NEVER charged twice
        const freshSnap = await getDoc(doc(db, 'bookings', b.id));
        const freshBooking: Booking = freshSnap.exists()
          ? ({ id: freshSnap.id, ...(freshSnap.data() as Omit<Booking, 'id'>) } as Booking)
          : b;
        const { balanceDue } = resolveInvoiceAmounts(freshBooking);
        if (freshBooking.paymentStatus === 'paid' || balanceDue <= 0) {
          skippedAlreadyPaidCount += 1;
          continue;
        }
        const applyAmt = Math.min(remaining, balanceDue);
        if (applyAmt <= 0) continue;
        await recordBookingInvoicePayment(freshBooking, {
          amountIDR: applyAmt,
          paymentMethod: sub.paymentMethod || 'Bank Transfer',
          reference: sub.transferReference || sub.referenceCode,
        });
        remaining -= applyAmt;
        recordedCount += 1;
      }

      // If every linked invoice was already paid, block double-recording and mark duplicate rejected
      if (targetBookings.length > 0 && recordedCount === 0 && skippedAlreadyPaidCount > 0) {
        await updateDoc(subRef, {
          status: 'rejected',
          rejectedAt: new Date().toISOString(),
          rejectedBy: currentUserProfile?.email || 'accounting',
          rejectionReason: 'Duplicate payment — linked invoice is already fully paid.',
          duplicateBlocked: true,
          updatedAt: serverTimestamp(),
        });
        showToast(
          'error',
          `Blocked duplicate ${sub.referenceCode}: invoice is already fully paid. No second receipt was issued.`
        );
        return;
      }

      await updateDoc(subRef, {
        status: 'verified',
        verifiedAt: new Date().toISOString(),
        verifiedBy: currentUserProfile?.email || 'accounting',
        recordedBookingsCount: recordedCount,
        updatedAt: serverTimestamp(),
      });

      showToast(
        'success',
        recordedCount > 0
          ? `Verified ${sub.referenceCode} (${formatIdr(sub.amountIDR)}) & issued receipt for ${recordedCount} invoice${recordedCount === 1 ? '' : 's'}${
              skippedAlreadyPaidCount > 0 ? ` (${skippedAlreadyPaidCount} already-paid skipped)` : ''
            }.`
          : `Marked ${sub.referenceCode} as verified.`
      );
    } catch (err: any) {
      if (claimed) {
        // Restore pending state on transient failure so it is never stuck in 'verifying'
        try {
          await updateDoc(doc(db, 'agent_payment_submissions', sub.id), {
            status: 'pending_verification',
            updatedAt: serverTimestamp(),
          });
        } catch {
          // Best-effort restore
        }
      }
      showToast('error', err?.message || 'Failed to verify submitted payment.');
    } finally {
      verifyingSubRef.current = null;
      setSubmissionBusyId(null);
    }
  };

  const handleConfirmRejectSubmission = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rejectModalSub || !canSettle) return;
    setSubmissionBusyId(rejectModalSub.id);
    try {
      await updateDoc(doc(db, 'agent_payment_submissions', rejectModalSub.id), {
        status: 'rejected',
        rejectedAt: new Date().toISOString(),
        rejectedBy: currentUserProfile?.email || 'accounting',
        rejectionReason: rejectReason.trim() || 'Transfer could not be verified by Accounting',
        updatedAt: serverTimestamp(),
      });
      showToast('success', `Marked ${rejectModalSub.referenceCode} as rejected.`);
      setRejectModalSub(null);
      setRejectReason('');
    } catch (err: any) {
      showToast('error', err?.message || 'Failed to reject payment submission.');
    } finally {
      setSubmissionBusyId(null);
    }
  };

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
            reference: payRef.trim() || 'Bulk settlement',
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
      tab === 'submissions'
        ? [
            'Reference Code',
            'Transfer Date',
            'Agent',
            'Company',
            'Method',
            'Sender',
            'Sender Bank',
            'Transfer Ref',
            'Invoices',
            'Amount (IDR)',
            'Status',
          ]
        : tab === 'agents'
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
      tab === 'submissions'
        ? filteredSubmissions.map((s) => [
            s.referenceCode,
            s.transferDate,
            s.agentName,
            s.agentCompany,
            s.paymentMethod,
            s.senderAccountName,
            s.senderBank,
            s.transferReference,
            s.invoiceNumbers.join(' | '),
            Math.round(s.amountIDR),
            s.status,
          ])
        : tab === 'agents'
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
    <div className="space-y-4 sm:space-y-5 max-w-[1440px] mx-auto">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-2.5 sm:gap-3">
        <div>
          <p className="text-[10.5px] font-bold uppercase tracking-wider text-[#6E6C64]">
            Accounts Receivable · Partner Settlement
          </p>
          <h1 className="text-xl sm:text-2xl font-extrabold tracking-tight text-[#181816] mt-0.5">
            Agent Payment Tracker
          </h1>
          <p className="text-xs sm:text-sm text-[#6E6C64] mt-0.5">
            Review payment proofs, track unpaid balances, and record verified settlements.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={tab === 'receipts'}
            className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-full border border-[#E9E7E0] bg-white text-xs font-bold text-[#181816] hover:bg-[#ECEAE3] transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <Download className="h-3.5 w-3.5 text-[#008C76]" />
            <span>Export CSV</span>
          </button>
        </div>
      </div>

      {/* Toast Feedback */}
      {toast && (
        <div
          className={cn(
            'flex items-center justify-between gap-3 rounded-2xl border px-4 py-3 text-xs sm:text-sm font-bold',
            toast.type === 'success'
              ? 'bg-[#E6F7F4] border-[#A8E4DA] text-[#008C76]'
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
            className="p-1 rounded-full hover:bg-black/5 cursor-pointer shrink-0"
            aria-label="Dismiss notification"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Pending Verification Alert Banner */}
      {kpis.pendingSubCount > 0 && (
        <button
          type="button"
          onClick={() => {
            setTab('submissions');
            setSubmissionFilter('pending');
          }}
          className="w-full flex items-center justify-between gap-3 rounded-2xl border border-[#A8E4DA] bg-[#E6F7F4] px-4 py-3 text-left hover:bg-[#D7F1EC] transition-colors cursor-pointer"
        >
          <div className="flex items-center gap-2.5 text-xs sm:text-[13px] font-bold text-[#008C76] min-w-0">
            <Clock className="h-4 w-4 text-[#008C76] shrink-0" />
            <span className="truncate">
              {kpis.pendingSubCount} payment confirmation
              {kpis.pendingSubCount === 1 ? '' : 's'} to verify (
              <span className="tabular-nums">{formatIdr(kpis.pendingSubTotal)}</span>)
            </span>
          </div>
          <span className="inline-flex items-center gap-1 text-xs font-extrabold text-[#008C76] shrink-0">
            Review <ArrowRight className="h-3.5 w-3.5" />
          </span>
        </button>
      )}

      {/* Overdue Alert Strip */}
      {kpis.overdueBookingsCount > 0 && (
        <button
          type="button"
          onClick={() => {
            setStatusFilter('overdue');
            setTab('agents');
          }}
          className="w-full flex items-center justify-between gap-3 rounded-2xl border border-red-200 bg-red-50/90 px-4 py-2.5 text-left hover:bg-red-50 transition-colors cursor-pointer"
        >
          <div className="flex items-center gap-2 text-xs sm:text-[13px] font-bold text-red-700 min-w-0">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span className="truncate">
              {kpis.overdueBookingsCount} overdue invoice
              {kpis.overdueBookingsCount === 1 ? '' : 's'} ({formatCompactIdr(kpis.totalOverdue)}) across{' '}
              {kpis.overdueAgentsCount} partner{kpis.overdueAgentsCount === 1 ? '' : 's'}
            </span>
          </div>
          <span className="inline-flex items-center gap-1 text-xs font-extrabold text-red-700 shrink-0">
            Filter <ArrowRight className="h-3.5 w-3.5" />
          </span>
        </button>
      )}

      {/* Top KPI Cards (2 columns on mobile, 4 on desktop) */}
      <div className="grid grid-cols-2 xl:grid-cols-4 gap-2.5 sm:gap-3.5">
        <div
          onClick={() => {
            setTab('submissions');
            setSubmissionFilter('pending');
          }}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              setTab('submissions');
              setSubmissionFilter('pending');
            }
          }}
          className={cn(
            'rounded-[20px] border bg-white p-3.5 sm:p-4 shadow-[0_2px_10px_rgba(24,24,22,0.03)] transition-colors cursor-pointer min-w-0',
            kpis.pendingSubCount > 0
              ? 'border-[#00A88F] hover:border-[#008C76]'
              : 'border-[#E9E7E0] hover:border-[#00A88F]/60'
          )}
        >
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-[#6E6C64] truncate">
              Pending Verify
            </span>
            <Clock
              className={cn('h-3.5 w-3.5 sm:h-4 sm:w-4 shrink-0', kpis.pendingSubCount > 0 ? 'text-[#008C76]' : 'text-[#8C8A82]')}
            />
          </div>
          <p
            className={cn(
              'text-[15px] sm:text-xl lg:text-2xl font-extrabold mt-1.5 tabular-nums whitespace-nowrap truncate',
              kpis.pendingSubCount > 0 ? 'text-[#008C76]' : 'text-[#181816]'
            )}
          >
            {formatIdr(kpis.pendingSubTotal)}
          </p>
          <p className="text-[10.5px] sm:text-xs font-medium text-[#6E6C64] mt-1 tabular-nums truncate">
            {kpis.pendingSubCount} to review
          </p>
        </div>

        <div className="rounded-[20px] border border-[#E9E7E0] bg-white p-3.5 sm:p-4 shadow-[0_2px_10px_rgba(24,24,22,0.03)] min-w-0">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-[#6E6C64] truncate">
              Total Billed
            </span>
            <Wallet className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-[#8C8A82] shrink-0" />
          </div>
          <p className="text-[15px] sm:text-xl lg:text-2xl font-extrabold text-[#181816] mt-1.5 tabular-nums whitespace-nowrap truncate">
            {formatIdr(kpis.totalBilled)}
          </p>
          <p className="text-[10.5px] sm:text-xs font-medium text-[#6E6C64] mt-1 tabular-nums truncate">
            {kpis.bookingsCount} bookings · {agentSummaries.filter((a) => a.bookingsCount > 0).length} partner
            {agentSummaries.filter((a) => a.bookingsCount > 0).length === 1 ? '' : 's'}
          </p>
        </div>

        <div className="rounded-[20px] border border-[#E9E7E0] bg-white p-3.5 sm:p-4 shadow-[0_2px_10px_rgba(24,24,22,0.03)] min-w-0">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-[#6E6C64] truncate">
              Collected
            </span>
            <CheckCircle2 className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-[#008C76] shrink-0" />
          </div>
          <p className="text-[15px] sm:text-xl lg:text-2xl font-extrabold text-[#008C76] mt-1.5 tabular-nums whitespace-nowrap truncate">
            {formatIdr(kpis.totalCollected)}
          </p>
          <div className="mt-2 flex items-center gap-1.5">
            <div className="h-1.5 flex-1 rounded-full bg-[#EFECE6] overflow-hidden">
              <div
                className="h-full rounded-full bg-[#00A88F] transition-all duration-300"
                style={{ width: `${kpis.collectionPct}%` }}
              />
            </div>
            <span className="text-[10.5px] sm:text-xs font-extrabold text-[#008C76] tabular-nums">
              {kpis.collectionPct}%
            </span>
          </div>
        </div>

        <div
          onClick={() => {
            setTab('agents');
            setStatusFilter('outstanding');
          }}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              setTab('agents');
              setStatusFilter('outstanding');
            }
          }}
          className="rounded-[20px] border border-[#E9E7E0] bg-white p-3.5 sm:p-4 shadow-[0_2px_10px_rgba(24,24,22,0.03)] hover:border-[#00A88F]/60 transition-colors cursor-pointer min-w-0"
        >
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-[#6E6C64] truncate">
              Outstanding
            </span>
            <HandCoins className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-[#008C76] shrink-0" />
          </div>
          <p className="text-[15px] sm:text-xl lg:text-2xl font-extrabold text-[#181816] mt-1.5 tabular-nums whitespace-nowrap truncate">
            {formatIdr(kpis.totalBalanceDue)}
          </p>
          <p className="text-[10.5px] sm:text-xs font-medium text-[#6E6C64] mt-1 tabular-nums truncate">
            {kpis.openBookingsCount} open invoice{kpis.openBookingsCount === 1 ? '' : 's'}
            {kpis.overdueBookingsCount > 0 ? ` · ${kpis.overdueBookingsCount} overdue` : ''}
          </p>
        </div>
      </div>

      {/* Controls Bar: Single-Row Scrollable Tabs + Search + Filters */}
      <div className="rounded-[24px] border border-[#E9E7E0] bg-white overflow-hidden shadow-[0_2px_12px_rgba(24,24,22,0.03)]">
        <div className="p-3 sm:p-3.5 border-b border-[#E9E7E0] flex flex-col xl:flex-row xl:items-center gap-2.5 sm:gap-3 justify-between">
          {/* Segmented View Tabs (single scrollable row on mobile) */}
          <div className="w-full xl:w-auto overflow-x-auto scrollbar-none">
            <div className="inline-flex flex-nowrap min-w-max items-center p-1 rounded-full bg-[#EFECE6] gap-0.5">
              {(
                [
                  {
                    id: 'submissions',
                    label: 'Submitted',
                    count: kpis.pendingSubCount > 0 ? kpis.pendingSubCount : submissions.length,
                    highlight: kpis.pendingSubCount > 0,
                  },
                  { id: 'agents', label: 'By Agent', count: filteredAgents.length },
                  { id: 'bookings', label: 'Bookings', count: filteredBookings.length },
                  { id: 'receipts', label: 'Receipts', count: filteredReceipts.length },
                ] as Array<{ id: ViewTab; label: string; count: number; highlight?: boolean }>
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTab(t.id)}
                  className={cn(
                    'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0',
                    tab === t.id
                      ? 'bg-[#181816] text-white'
                      : 'text-[#57554E] hover:text-[#181816]'
                  )}
                >
                  <span>{t.label}</span>
                  <span
                    className={cn(
                      'px-1.5 py-0.5 rounded-full text-[10px] font-extrabold tabular-nums leading-none',
                      t.highlight
                        ? 'bg-[#00A88F] text-white'
                        : tab === t.id
                        ? 'bg-white/20 text-white'
                        : 'bg-white text-[#57554E]'
                    )}
                  >
                    {t.count}
                  </span>
                </button>
              ))}
            </div>
          </div>

          {/* Search & Dropdown Filters */}
          <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2 flex-1 xl:justify-end">
            <div className="relative flex-1 sm:min-w-[200px] sm:max-w-xs">
              <Search className="h-4 w-4 text-[#6E6C64] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search agent, ref, invoice..."
                className="w-full h-9 pl-9 pr-3 rounded-full border border-[#E9E7E0] bg-[#F4F3EE] text-xs font-semibold text-[#181816] placeholder:text-[#8C8A82] focus:bg-white focus:border-[#00A88F] focus:outline-none transition-colors"
              />
            </div>

            {tab === 'submissions' && (
              <select
                aria-label="Filter submitted payments by status"
                value={submissionFilter}
                onChange={(e) => setSubmissionFilter(e.target.value as SubmissionFilter)}
                className="h-9 px-3 rounded-[10px] border border-slate-200 bg-white text-xs font-semibold text-slate-700 focus:border-[#0F766E] focus:outline-none cursor-pointer"
              >
                <option value="all">All Submissions ({submissions.length})</option>
                <option value="pending">Pending Verification ({pendingSubmissions.length})</option>
                <option value="verified">Verified</option>
                <option value="rejected">Rejected</option>
              </select>
            )}

            {(tab === 'agents' || tab === 'bookings') && (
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

            {((tab === 'submissions' && submissionFilter !== 'all') ||
              statusFilter !== 'all' ||
              channelFilter !== 'ALL' ||
              search) && (
              <button
                type="button"
                onClick={() => {
                  setStatusFilter('all');
                  setChannelFilter('ALL');
                  setSubmissionFilter('all');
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
        ) : tab === 'submissions' ? (
          /* SUBMITTED PAYMENT CONFIRMATIONS FROM AGENT PORTAL */
          <div className="divide-y divide-slate-100">
            <div className="hidden md:grid md:grid-cols-12 gap-3 px-4 py-2.5 bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              <div className="col-span-3">Reference &amp; Agent</div>
              <div className="col-span-3">Sender &amp; Invoices</div>
              <div className="col-span-2 text-right">Amount</div>
              <div className="col-span-2">Status</div>
              <div className="col-span-2 text-right">Action</div>
            </div>

            {filteredSubmissions.length === 0 ? (
              <div className="py-14 text-center px-4">
                <CheckCircle2 className="h-8 w-8 text-slate-300 mx-auto mb-2" />
                <p className="text-sm font-semibold text-slate-700">
                  {submissionFilter === 'pending'
                    ? 'No pending payment confirmations'
                    : 'No matching payment submissions'}
                </p>
                <p className="text-xs text-slate-500 mt-1">
                  When an agent submits a transfer confirmation from the Agent Portal, it appears here for review and verification.
                </p>
              </div>
            ) : (
              filteredSubmissions.map((sub) => {
                const isBusy = submissionBusyId === sub.id;
                const canPreview = isSafeProofPreviewUrl(sub.proofUrl);
                return (
                  <div
                    key={sub.id}
                    className={cn(
                      'grid grid-cols-1 md:grid-cols-12 gap-2 md:gap-3 px-4 py-3.5 items-center transition-colors',
                      sub.status === 'pending' ? 'bg-amber-50/30 hover:bg-amber-50/60' : 'hover:bg-slate-50/80'
                    )}
                  >
                    <div className="md:col-span-3 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-bold text-slate-950 tabular-nums">
                          {sub.referenceCode}
                        </span>
                        <span className="text-[11px] text-slate-500 tabular-nums">
                          {sub.transferDate}
                        </span>
                      </div>
                      <p className="text-xs font-semibold text-[#0F766E] truncate mt-0.5">
                        {sub.agentName}
                        {sub.agentCompany && sub.agentCompany !== sub.agentName
                          ? ` · ${sub.agentCompany}`
                          : ''}
                      </p>
                      <p className="text-[11px] text-slate-500 truncate">{sub.paymentMethod}</p>
                    </div>

                    <div className="md:col-span-3 min-w-0 space-y-0.5">
                      <p className="text-xs text-slate-700 truncate">
                        Sender: {sub.senderAccountName || '—'}
                        {sub.senderBank ? ` (${sub.senderBank})` : ''}
                      </p>
                      <p className="text-[11px] font-mono text-slate-500 truncate">
                        Ref: {sub.transferReference || sub.referenceCode}
                      </p>
                      {sub.invoiceNumbers.length > 0 && (
                        <p className="text-[11px] font-semibold text-[#0F766E] truncate tabular-nums">
                          Invoices: {sub.invoiceNumbers.join(', ')}
                        </p>
                      )}
                      {sub.notes && (
                        <p className="text-[11px] text-slate-500 italic truncate">{sub.notes}</p>
                      )}
                    </div>

                    <div className="md:col-span-2 flex md:block items-center justify-between md:text-right">
                      <span className="md:hidden text-xs text-slate-500">Amount</span>
                      <span className="text-sm font-bold text-slate-950 tabular-nums">
                        {formatIdr(sub.amountIDR)}
                      </span>
                    </div>

                    <div className="md:col-span-2 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={cn(
                            'inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[11px] font-bold',
                            sub.status === 'verified'
                              ? 'bg-[#E6F7F4] border-[#A8E4DA] text-[#008C76]'
                              : sub.status === 'rejected'
                              ? 'bg-red-50 border-red-200 text-red-700'
                              : 'bg-[#EFECE6] border-[#DDDAD1] text-[#181816]'
                          )}
                        >
                          {sub.status === 'verified'
                            ? 'Verified'
                            : sub.status === 'rejected'
                            ? 'Rejected'
                            : 'Pending Verification'}
                        </span>
                        {duplicateInvoiceSubIds.has(sub.id) && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-50 border border-rose-200 text-rose-700 text-[10px] font-extrabold">
                            Duplicate invoice
                          </span>
                        )}
                      </div>
                      {sub.status === 'rejected' && sub.rejectionReason && (
                        <p className="text-[11px] text-red-600 truncate" title={sub.rejectionReason}>
                          {sub.rejectionReason}
                        </p>
                      )}
                      {canPreview && (
                        <button
                          type="button"
                          onClick={() => setProofPreview(sub)}
                          className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0F766E] hover:underline cursor-pointer"
                        >
                          <Eye className="h-3 w-3" />
                          <span>View Receipt</span>
                        </button>
                      )}
                    </div>

                    <div className="md:col-span-2 flex items-center justify-end gap-1.5 flex-wrap">
                      {sub.status === 'pending' && canSettle ? (
                        <>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleVerifySubmission(sub)}
                            className="inline-flex items-center gap-1 h-8 px-2.5 rounded-lg bg-[#0F766E] text-white text-xs font-semibold hover:bg-[#115E59] transition-colors cursor-pointer disabled:opacity-50"
                          >
                            {isBusy ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <CheckCircle2 className="h-3.5 w-3.5" />
                            )}
                            <span>Verify</span>
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => {
                              setRejectModalSub(sub);
                              setRejectReason('');
                            }}
                            className="inline-flex items-center gap-1 h-8 px-2.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-red-50 hover:text-red-700 hover:border-red-200 transition-colors cursor-pointer disabled:opacity-50"
                          >
                            <XCircle className="h-3.5 w-3.5" />
                            <span>Reject</span>
                          </button>
                        </>
                      ) : canPreview ? (
                        <button
                          type="button"
                          onClick={() => setProofPreview(sub)}
                          className="h-7 px-2.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                        >
                          Receipt
                        </button>
                      ) : (
                        <span className="text-[11px] text-slate-400">Done</span>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        ) : tab === 'agents' ? (
          /* BY AGENT TABLE */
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
                      {row.pendingSubmissionsCount > 0
                        ? ` · ${row.pendingSubmissionsCount} proof pending`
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
                    {row.pendingSubmissionsCount > 0 ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-50 border border-amber-300 text-[11px] font-semibold text-amber-800">
                        <Clock className="h-3 w-3" /> {row.pendingSubmissionsCount} Proof Pending
                      </span>
                    ) : row.bookingsCount === 0 ? (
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
                        {row.booking.customerData?.fullName || 'Guest'} ·{' '}
                        {row.booking.tourTitle || row.booking.packageName}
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
                      <p className="text-[11px] text-slate-400 tabular-nums">Due {row.dueDate}</p>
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
                <p className="text-sm font-semibold text-slate-700">
                  No agent payment receipts recorded yet
                </p>
                <p className="text-xs text-slate-500 mt-1">
                  When you verify a submitted payment or record a settlement, the official receipt appears here automatically.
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

              {/* Submitted Payment Confirmations for This Agent */}
              {selectedAgentSubmissions.length > 0 && (
                <div>
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2.5">
                    Submitted Payment Confirmations ({selectedAgentSubmissions.length})
                  </h3>
                  <div className="divide-y divide-slate-100 border border-amber-200 rounded-xl overflow-hidden bg-amber-50/20">
                    {selectedAgentSubmissions.map((sub) => {
                      const isBusy = submissionBusyId === sub.id;
                      const canPreview = isSafeProofPreviewUrl(sub.proofUrl);
                      return (
                        <div key={sub.id} className="p-3.5 bg-white space-y-2">
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="text-sm font-bold text-slate-950 tabular-nums">
                                  {sub.referenceCode}
                                </span>
                                <span
                                  className={cn(
                                    'px-1.5 py-0.5 rounded-md border text-[10px] font-semibold',
                                    sub.status === 'verified'
                                      ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                                      : sub.status === 'rejected'
                                      ? 'bg-red-50 border-red-200 text-red-700'
                                      : 'bg-amber-50 border-amber-200 text-amber-800'
                                  )}
                                >
                                  {sub.status === 'verified'
                                    ? 'Verified'
                                    : sub.status === 'rejected'
                                    ? 'Rejected'
                                    : 'Pending Verification'}
                                </span>
                              </div>
                              <p className="text-xs text-slate-500 mt-0.5">
                                {sub.transferDate} · {sub.paymentMethod} · Sender:{' '}
                                {sub.senderAccountName || '—'}
                              </p>
                              {sub.invoiceNumbers.length > 0 && (
                                <p className="text-[11px] font-semibold text-[#0F766E] tabular-nums mt-0.5">
                                  Invoices: {sub.invoiceNumbers.join(', ')}
                                </p>
                              )}
                            </div>
                            <span className="text-sm font-bold text-slate-950 tabular-nums shrink-0">
                              {formatIdr(sub.amountIDR)}
                            </span>
                          </div>
                          <div className="flex items-center justify-end gap-1.5 flex-wrap">
                            {canPreview && (
                              <button
                                type="button"
                                onClick={() => setProofPreview(sub)}
                                className="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg border border-slate-200 text-xs font-semibold text-[#0F766E] hover:bg-[#F0FDFA] cursor-pointer"
                              >
                                <Eye className="h-3 w-3" /> View Receipt
                              </button>
                            )}
                            {sub.status === 'pending' && canSettle && (
                              <>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleVerifySubmission(sub)}
                                  className="h-7 px-2.5 rounded-lg bg-[#0F766E] text-white text-xs font-semibold hover:bg-[#115E59] cursor-pointer disabled:opacity-50"
                                >
                                  {isBusy ? 'Verifying...' : 'Verify & Post'}
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => {
                                    setRejectModalSub(sub);
                                    setRejectReason('');
                                  }}
                                  className="h-7 px-2.5 rounded-lg border border-slate-200 text-xs font-semibold text-red-700 hover:bg-red-50 cursor-pointer disabled:opacity-50"
                                >
                                  Reject
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Credit Limit Utilization */}
              {selectedAgentSummary.agent.creditLimitIDR > 0 && (
                <div className="rounded-xl border border-slate-200 p-4 bg-slate-50/70">
                  <div className="flex items-center justify-between text-xs font-semibold mb-2">
                    <span className="text-slate-700">Credit Limit Utilization</span>
                    <span className="tabular-nums text-slate-900">
                      {formatIdr(selectedAgentSummary.totalBalanceDue)} /{' '}
                      {formatIdr(selectedAgentSummary.agent.creditLimitIDR)} (
                      {selectedAgentSummary.creditUsedPct}%)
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
                  Verified Payment Receipts ({selectedAgentReceipts.length})
                </h3>
                {selectedAgentReceipts.length === 0 ? (
                  <p className="text-xs text-slate-500 border border-dashed border-slate-200 rounded-xl p-5 text-center">
                    No verified receipts recorded for this agent yet.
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

      {/* PAYMENT PROOF PREVIEW MODAL */}
      {proofPreview && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-[2px]"
          onClick={() => setProofPreview(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl rounded-2xl border border-slate-200 bg-white shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
          >
            <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between gap-3 shrink-0">
              <div className="min-w-0">
                <h2 className="text-sm font-bold text-slate-950 truncate">
                  Payment Proof · {proofPreview.referenceCode} ({formatIdr(proofPreview.amountIDR)})
                </h2>
                <p className="text-xs text-slate-500 truncate">
                  {proofPreview.agentName} · {proofPreview.paymentMethod} · Ref{' '}
                  {proofPreview.transferReference || proofPreview.referenceCode}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setProofPreview(null)}
                className="h-8 w-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-900 hover:bg-slate-100 cursor-pointer shrink-0"
                aria-label="Close receipt preview"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 overflow-auto p-5 bg-slate-50 flex items-center justify-center min-h-[260px]">
              {isImageUrl(proofPreview.proofUrl) ? (
                <img
                  src={proofPreview.proofUrl}
                  alt={`Payment receipt ${proofPreview.referenceCode}`}
                  className="max-h-[60vh] max-w-full rounded-xl border border-slate-200 bg-white object-contain shadow-xs"
                />
              ) : (
                <div className="text-center space-y-3 p-6">
                  <FileText className="h-10 w-10 text-slate-400 mx-auto" />
                  <p className="text-sm font-medium text-slate-700">
                    {proofPreview.proofFileName || 'Attached payment document'}
                  </p>
                  {isSafeExternalHttpUrl(proofPreview.proofUrl).safe && (
                    <a
                      href={proofPreview.proofUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 h-9 px-4 rounded-[10px] bg-[#0F766E] text-white text-xs font-semibold hover:bg-[#115E59]"
                    >
                      <span>Open Document</span>
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  )}
                </div>
              )}
            </div>
            <div className="px-5 py-3 border-t border-slate-100 bg-white flex items-center justify-between gap-2 shrink-0">
              {isSafeExternalHttpUrl(proofPreview.proofUrl).safe ? (
                <a
                  href={proofPreview.proofUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-xs font-semibold text-[#0F766E] hover:underline"
                >
                  Open original <ExternalLink className="h-3.5 w-3.5" />
                </a>
              ) : (
                <span />
              )}
              <div className="flex items-center gap-2">
                {proofPreview.status === 'pending' && canSettle && (
                  <>
                    <button
                      type="button"
                      disabled={submissionBusyId === proofPreview.id}
                      onClick={async () => {
                        const target = proofPreview;
                        setProofPreview(null);
                        await handleVerifySubmission(target);
                      }}
                      className="h-8 px-3.5 rounded-lg bg-[#0F766E] text-white text-xs font-semibold hover:bg-[#115E59] cursor-pointer"
                    >
                      Verify &amp; Post Receipt
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const target = proofPreview;
                        setProofPreview(null);
                        setRejectModalSub(target);
                        setRejectReason('');
                      }}
                      className="h-8 px-3 rounded-lg border border-red-200 text-red-700 text-xs font-semibold hover:bg-red-50 cursor-pointer"
                    >
                      Reject
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => setProofPreview(null)}
                  className="h-8 px-3 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* REJECT SUBMISSION MODAL */}
      {rejectModalSub && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-slate-950/45 backdrop-blur-[2px]"
          onClick={() => !submissionBusyId && setRejectModalSub(null)}
        >
          <form
            onSubmit={handleConfirmRejectSubmission}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white shadow-2xl overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-slate-100 flex items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-slate-950">Reject Payment Confirmation</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  {rejectModalSub.referenceCode} · {rejectModalSub.agentName} ·{' '}
                  {formatIdr(rejectModalSub.amountIDR)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setRejectModalSub(null)}
                className="h-8 w-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
                aria-label="Close reject modal"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-5 space-y-3">
              <label className="block text-xs font-semibold text-slate-700">
                Reason shown to Agent (Optional)
              </label>
              <textarea
                rows={3}
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                placeholder="e.g. Transfer amount does not match bank statement, please re-upload clear receipt."
                className="w-full px-3 py-2 rounded-[10px] border border-slate-200 bg-slate-50/70 text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-red-400 focus:outline-none"
              />
            </div>
            <div className="px-5 py-3.5 border-t border-slate-100 bg-slate-50/60 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={submissionBusyId === rejectModalSub.id}
                onClick={() => setRejectModalSub(null)}
                className="h-9 px-4 rounded-[10px] border border-slate-200 bg-white text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submissionBusyId === rejectModalSub.id}
                className="inline-flex items-center gap-1.5 h-9 px-4 rounded-[10px] bg-red-600 text-white text-sm font-semibold hover:bg-red-700 cursor-pointer disabled:opacity-50"
              >
                {submissionBusyId === rejectModalSub.id && (
                  <Loader2 className="h-4 w-4 animate-spin" />
                )}
                <span>Confirm Reject</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* RECORD PAYMENT MODAL (Single or Bulk FIFO Settlement) */}
      {paymentModal && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-slate-950/45 backdrop-blur-[2px]"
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
