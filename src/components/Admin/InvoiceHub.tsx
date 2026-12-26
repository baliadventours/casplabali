import React, { useEffect, useMemo, useState } from 'react';
import {
  collection,
  limit,
  onSnapshot,
  query,
} from 'firebase/firestore';
import {
  ArrowRight,
  Check,
  CheckCircle2,
  FileText,
  Loader2,
  Search,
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
import BookingInvoiceModal from './BookingInvoiceModal';
import { cn } from '../../lib/utils';

interface InvoiceHubProps {
  bookings: Booking[];
  effectiveRole: NormalizedRole;
  currentUserProfile?: UserProfile | null;
  onOpenBooking?: (booking: Booking) => void;
}

type InvoiceStatusFilter = 'all' | 'active' | 'paid' | 'overdue' | 'cancelled';

interface UnifiedInvoiceRow {
  id: string;
  invoiceNumber: string;
  invoiceDate: string;
  dueDate: string;
  agentOrParty: string;
  isAgentPartner: boolean;
  guestName: string;
  productTitle: string;
  bookingRef: string;
  billedTotal: number;
  paidAmount: number;
  balanceDue: number;
  statusGroup: 'active' | 'paid' | 'cancelled';
  isOverdue: boolean;
  statusLabel: string;
  statusTextClass: string;
  paymentStatus: string;
  booking: Booking | null;
}

function formatIdr(val: number): string {
  return `Rp ${Math.round(Number(val || 0)).toLocaleString('id-ID')}`;
}

function addDaysIso(isoDate: string, days: number): string {
  const base =
    isoDate && /^\d{4}-\d{2}-\d{2}$/.test(isoDate)
      ? new Date(`${isoDate}T00:00:00Z`)
      : new Date();
  base.setUTCDate(base.getUTCDate() + days);
  return base.toISOString().split('T')[0];
}

export default function InvoiceHub({
  bookings,
  effectiveRole,
  currentUserProfile,
}: InvoiceHubProps) {
  const [accountingDocs, setAccountingDocs] = useState<any[]>([]);
  const [loadingDocs, setLoadingDocs] = useState(true);
  const [statusFilter, setStatusFilter] = useState<InvoiceStatusFilter>('all');
  const [agentFilter, setAgentFilter] = useState<string>('ALL');
  const [search, setSearch] = useState('');
  const [previewBooking, setPreviewBooking] = useState<Booking | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [toast, setToast] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const canManageInvoices = canProcessPayments(effectiveRole, currentUserProfile?.email);

  const showToast = (type: 'success' | 'error', text: string) => {
    setToast({ type, text });
    window.setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, 4500);
  };

  useEffect(() => {
    const qDocs = query(collection(db, 'accounting_docs'), limit(300));
    const unsub = onSnapshot(
      qDocs,
      (snap) => {
        setAccountingDocs(
          snap.docs
            .map((d) => ({ id: d.id, ...(d.data() as any) }))
            .filter((d) => d.docType === 'SALES_INVOICE')
        );
        setLoadingDocs(false);
      },
      () => setLoadingDocs(false)
    );
    return () => unsub();
  }, []);

  // Scope bookings for agent role if applicable
  const scopedBookings = useMemo(() => {
    if (effectiveRole === 'agent' && currentUserProfile?.uid) {
      const uid = currentUserProfile.uid;
      const emailLower = String(currentUserProfile.email || '').trim().toLowerCase();
      return bookings.filter(
        (b) =>
          b.userId === uid ||
          b.agentId === uid ||
          (emailLower && String((b as any).agentEmail || '').trim().toLowerCase() === emailLower)
      );
    }
    return bookings;
  }, [bookings, effectiveRole, currentUserProfile]);

  const todayIso = useMemo(() => new Date().toISOString().split('T')[0], []);

  // Build unified invoice rows from all bookings + standalone SALES_INVOICE accounting_docs
  const allInvoices = useMemo<UnifiedInvoiceRow[]>(() => {
    const docByBooking = new Map<string, any>();
    const standaloneDocs: any[] = [];

    accountingDocs.forEach((d) => {
      if (d.bookingId) {
        docByBooking.set(String(d.bookingId), d);
      } else if (effectiveRole !== 'agent') {
        standaloneDocs.push(d);
      }
    });

    const rows: UnifiedInvoiceRow[] = [];

    scopedBookings.forEach((b) => {
      const linkedDoc = docByBooking.get(b.id);
      const amounts = resolveInvoiceAmounts(b);
      const invoiceNumber = linkedDoc?.docNumber || buildDeterministicInvoiceNumber(b);
      const invoiceDate =
        linkedDoc?.date || b.invoiceDate || String(b.date || '').slice(0, 10) || todayIso;
      const dueDate =
        linkedDoc?.dueDate || b.invoiceDueDate || addDaysIso(invoiceDate, 14);

      const billedTotal = Number(linkedDoc?.totalIDR ?? linkedDoc?.total ?? amounts.billableTotal);
      const paidAmount = Number(linkedDoc?.paidAmountIDR ?? amounts.paidAmount);
      const balanceDue = Math.max(0, billedTotal - paidAmount);

      const isCancelled = b.status === 'cancelled' || b.invoiceStatus === 'cancelled';
      const isPaid =
        !isCancelled &&
        (b.paymentStatus === 'paid' ||
          linkedDoc?.status === 'PAID' ||
          (billedTotal > 0 && balanceDue === 0));

      const statusGroup: 'active' | 'paid' | 'cancelled' = isCancelled
        ? 'cancelled'
        : isPaid
        ? 'paid'
        : 'active';

      const isOverdue = statusGroup === 'active' && Boolean(dueDate && dueDate < todayIso);
      const pmMeta = getPaymentStatusMeta(b.paymentStatus);

      const normSource = normalizeBookingSourceLabel(b.bookingSource, b.paymentMethod);
      const isWalkIn = b.isWalkIn || normSource.includes('Walk-In') || normSource.includes('Offline');
      const isAgentPartner = Boolean(b.agentName && !isWalkIn) || String(b.bookingSource || '').toLowerCase().startsWith('ota');
      const agentOrParty = b.agentName && !isWalkIn
        ? b.agentName
        : isWalkIn
        ? 'Walk-In / POS'
        : normSource || 'Direct Website';

      rows.push({
        id: b.id,
        invoiceNumber,
        invoiceDate,
        dueDate,
        agentOrParty,
        isAgentPartner,
        guestName: b.customerData?.fullName || 'Guest',
        productTitle: b.tourTitle || b.packageName || 'Tour Booking',
        bookingRef: `#${b.id.slice(-6).toUpperCase()}`,
        billedTotal,
        paidAmount,
        balanceDue,
        statusGroup,
        isOverdue,
        statusLabel: isCancelled
          ? 'Cancelled'
          : isPaid
          ? 'Paid'
          : isOverdue
          ? `Overdue · ${pmMeta.shortLabel}`
          : `Active · ${pmMeta.shortLabel}`,
        statusTextClass: isCancelled
          ? 'text-rose-700'
          : isPaid
          ? 'text-emerald-700'
          : isOverdue
          ? 'text-rose-600'
          : pmMeta.textClass,
        paymentStatus: String(b.paymentStatus || 'pending'),
        booking: b,
      });
    });

    // Include standalone accounting_docs SALES_INVOICE that have no matching booking
    standaloneDocs.forEach((d) => {
      const billedTotal = Number(d.totalIDR ?? d.total ?? 0);
      const paidAmount = Number(d.paidAmountIDR ?? 0);
      const balanceDue = Math.max(0, billedTotal - paidAmount);
      const isCancelled = d.status === 'VOID' || d.status === 'CANCELLED';
      const isPaid = !isCancelled && (d.status === 'PAID' || (billedTotal > 0 && balanceDue === 0));
      const statusGroup: 'active' | 'paid' | 'cancelled' = isCancelled
        ? 'cancelled'
        : isPaid
        ? 'paid'
        : 'active';
      const dueDate = String(d.dueDate || d.date || todayIso).slice(0, 10);
      const isOverdue = statusGroup === 'active' && Boolean(dueDate && dueDate < todayIso);

      rows.push({
        id: `doc_${d.id}`,
        invoiceNumber: String(d.docNumber || `INV-${String(d.id).slice(-5).toUpperCase()}`),
        invoiceDate: String(d.date || todayIso).slice(0, 10),
        dueDate,
        agentOrParty: String(d.agentName || d.partyName || 'Accounting Invoice'),
        isAgentPartner: Boolean(d.agentName || d.agentId),
        guestName: String(d.partyName || 'Customer'),
        productTitle: String(d.itemSummary || 'Manual Sales Invoice'),
        bookingRef: String(d.referenceDocNo || 'Manual AR'),
        billedTotal,
        paidAmount,
        balanceDue,
        statusGroup,
        isOverdue,
        statusLabel: isCancelled ? 'Cancelled' : isPaid ? 'Paid' : isOverdue ? 'Overdue' : 'Active · Open',
        statusTextClass: isCancelled
          ? 'text-rose-700'
          : isPaid
          ? 'text-emerald-700'
          : isOverdue
          ? 'text-rose-600'
          : 'text-blue-700',
        paymentStatus: isPaid ? 'paid' : 'invoiced',
        booking: null,
      });
    });

    return rows.sort((a, b) => b.invoiceDate.localeCompare(a.invoiceDate));
  }, [scopedBookings, accountingDocs, effectiveRole, todayIso]);

  // Distinct agent / channel options for dropdown filter
  const agentOptions = useMemo(() => {
    const set = new Set<string>();
    allInvoices.forEach((inv) => {
      if (inv.agentOrParty) set.add(inv.agentOrParty);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [allInvoices]);

  const filteredInvoices = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allInvoices.filter((inv) => {
      if (statusFilter === 'active' && inv.statusGroup !== 'active') return false;
      if (statusFilter === 'paid' && inv.statusGroup !== 'paid') return false;
      if (statusFilter === 'overdue' && !inv.isOverdue) return false;
      if (statusFilter === 'cancelled' && inv.statusGroup !== 'cancelled') return false;
      if (agentFilter !== 'ALL' && inv.agentOrParty !== agentFilter) return false;
      if (!q) return true;
      return (
        inv.invoiceNumber.toLowerCase().includes(q) ||
        inv.agentOrParty.toLowerCase().includes(q) ||
        inv.guestName.toLowerCase().includes(q) ||
        inv.productTitle.toLowerCase().includes(q) ||
        inv.bookingRef.toLowerCase().includes(q)
      );
    });
  }, [allInvoices, statusFilter, agentFilter, search]);

  const kpis = useMemo(() => {
    const nonCancelled = allInvoices.filter((i) => i.statusGroup !== 'cancelled');
    const activeList = allInvoices.filter((i) => i.statusGroup === 'active');
    const paidList = allInvoices.filter((i) => i.statusGroup === 'paid');
    const overdueList = allInvoices.filter((i) => i.isOverdue);
    const agentActiveList = activeList.filter((i) => i.isAgentPartner);

    return {
      totalCount: nonCancelled.length,
      totalBilled: nonCancelled.reduce((s, i) => s + i.billedTotal, 0),
      activeCount: activeList.length,
      activeBalance: activeList.reduce((s, i) => s + i.balanceDue, 0),
      paidCount: paidList.length,
      paidTotal: paidList.reduce((s, i) => s + i.billedTotal, 0),
      overdueCount: overdueList.length,
      agentActiveCount: agentActiveList.length,
      agentActiveBalance: agentActiveList.reduce((s, i) => s + i.balanceDue, 0),
    };
  }, [allInvoices]);

  const handleQuickSend = async (inv: UnifiedInvoiceRow) => {
    if (!inv.booking) return;
    setBusyId(inv.id);
    try {
      const res = await markBookingInvoiceSent(inv.booking);
      showToast('success', `Invoice ${res.invoiceNumber} marked Sent (Active AR).`);
    } catch (err: any) {
      showToast('error', err?.message || 'Failed to mark invoice sent.');
    } finally {
      setBusyId(null);
    }
  };

  const handleQuickMarkPaid = async (inv: UnifiedInvoiceRow) => {
    if (!inv.booking) return;
    setBusyId(inv.id);
    try {
      const res = await recordBookingInvoicePayment(inv.booking, {
        amountIDR: Math.max(1, inv.balanceDue || inv.billedTotal),
        paymentMethod: 'Bank Transfer (BCA)',
        reference: inv.invoiceNumber,
      });
      showToast('success', `Recorded payment (${res.receiptNumber}) · ${res.invoiceNumber} is now Paid.`);
    } catch (err: any) {
      showToast('error', err?.message || 'Failed to record invoice payment.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-6">
      {toast && (
        <div
          className={cn(
            'rounded-xl px-4 py-3 border text-xs font-semibold flex items-center justify-between gap-3',
            toast.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-700'
          )}
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{toast.text}</span>
          </div>
          <button type="button" onClick={() => setToast(null)} className="cursor-pointer">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Top 4 KPI Cards (2 columns on mobile, 4 on desktop) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3.5">
        <div className="bg-white border border-[#E9E7E0] rounded-[20px] p-3.5 sm:p-4 min-w-0 shadow-[0_2px_10px_rgba(24,24,22,0.03)]">
          <p className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-[#6E6C64] truncate">
            Total Invoiced
          </p>
          <p className="text-[15px] sm:text-xl lg:text-2xl font-extrabold text-[#181816] tabular-nums mt-1 whitespace-nowrap truncate">
            {formatIdr(kpis.totalBilled)}
          </p>
          <p className="text-[10.5px] sm:text-xs font-medium text-[#6E6C64] tabular-nums mt-0.5 truncate">
            {kpis.totalCount} {kpis.totalCount === 1 ? 'invoice' : 'invoices'}
          </p>
        </div>

        <div className="bg-white border border-[#E9E7E0] rounded-[20px] p-3.5 sm:p-4 min-w-0 shadow-[0_2px_10px_rgba(24,24,22,0.03)]">
          <p className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-[#6E6C64] truncate">
            Active / Unpaid
          </p>
          <p className="text-[15px] sm:text-xl lg:text-2xl font-extrabold text-[#181816] tabular-nums mt-1 whitespace-nowrap truncate">
            {formatIdr(kpis.activeBalance)}
          </p>
          <p className="text-[10.5px] sm:text-xs font-medium text-[#6E6C64] tabular-nums mt-0.5 truncate">
            {kpis.activeCount} active{kpis.overdueCount > 0 ? ` · ${kpis.overdueCount} overdue` : ''}
          </p>
        </div>

        <div className="bg-white border border-[#E9E7E0] rounded-[20px] p-3.5 sm:p-4 min-w-0 shadow-[0_2px_10px_rgba(24,24,22,0.03)]">
          <p className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-[#6E6C64] truncate">
            Paid Invoices
          </p>
          <p className="text-[15px] sm:text-xl lg:text-2xl font-extrabold text-[#008C76] tabular-nums mt-1 whitespace-nowrap truncate">
            {formatIdr(kpis.paidTotal)}
          </p>
          <p className="text-[10.5px] sm:text-xs font-medium text-[#6E6C64] tabular-nums mt-0.5 truncate">
            {kpis.paidCount} settled
          </p>
        </div>

        <div className="bg-white border border-[#E9E7E0] rounded-[20px] p-3.5 sm:p-4 min-w-0 shadow-[0_2px_10px_rgba(24,24,22,0.03)]">
          <p className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-[#6E6C64] truncate">
            Agent &amp; Partner AR
          </p>
          <p className="text-[15px] sm:text-xl lg:text-2xl font-extrabold text-[#181816] tabular-nums mt-1 whitespace-nowrap truncate">
            {formatIdr(kpis.agentActiveBalance)}
          </p>
          <p className="text-[10.5px] sm:text-xs font-medium text-[#6E6C64] tabular-nums mt-0.5 truncate">
            {kpis.agentActiveCount} unpaid partner {kpis.agentActiveCount === 1 ? 'invoice' : 'invoices'}
          </p>
        </div>
      </div>

      {/* Main Invoice Directory Card */}
      <div className="bg-white border border-[#E9E7E0] rounded-[24px] overflow-hidden shadow-[0_2px_12px_rgba(24,24,22,0.03)]">
        {/* Toolbar */}
        <div className="p-3 sm:p-4 border-b border-[#E9E7E0] flex flex-col lg:flex-row lg:items-center lg:justify-between gap-2.5 sm:gap-3">
          {/* Single-row scrollable status tab bar */}
          <div className="w-full lg:w-auto overflow-x-auto scrollbar-none">
            <div className="inline-flex flex-nowrap min-w-max items-center gap-0.5 p-1 bg-[#EFECE6] rounded-full">
              {(
                [
                  { id: 'all', label: `All (${allInvoices.length})` },
                  { id: 'active', label: `Active (${kpis.activeCount})` },
                  { id: 'paid', label: `Paid (${kpis.paidCount})` },
                  { id: 'overdue', label: `Overdue (${kpis.overdueCount})` },
                  { id: 'cancelled', label: 'Cancelled' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setStatusFilter(tab.id)}
                  className={cn(
                    'px-3 py-1.5 rounded-full text-xs font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0',
                    statusFilter === tab.id
                      ? 'bg-[#181816] text-white'
                      : 'text-[#57554E] hover:text-[#181816]'
                  )}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center gap-2">
            <select
              aria-label="Filter by Agent or Channel"
              value={agentFilter}
              onChange={(e) => setAgentFilter(e.target.value)}
              className="h-9 rounded-full border border-[#E9E7E0] bg-[#F4F3EE] focus:bg-white focus:border-[#00A88F] px-3.5 text-xs font-bold text-[#181816] outline-none cursor-pointer"
            >
              <option value="ALL">All Agents &amp; Channels</option>
              {agentOptions.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>

            <div className="relative sm:min-w-[210px]">
              <Search className="h-3.5 w-3.5 text-[#6E6C64] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search invoice #, agent, guest..."
                className="w-full h-9 pl-8 pr-3 rounded-full border border-[#E9E7E0] bg-[#F4F3EE] focus:bg-white focus:border-[#00A88F] text-xs font-semibold text-[#181816] placeholder:text-[#8C8A82] outline-none"
              />
            </div>
          </div>
        </div>

        {/* Loading / Empty / Responsive List & Table */}
        {loadingDocs && allInvoices.length === 0 ? (
          <div className="p-10 flex items-center justify-center gap-2 text-xs font-semibold text-[#6E6C64]">
            <Loader2 className="h-4 w-4 animate-spin text-[#00A88F]" />
            <span>Loading invoices...</span>
          </div>
        ) : filteredInvoices.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <FileText className="h-7 w-7 text-[#C4C1B6] mx-auto" />
            <p className="text-sm font-extrabold text-[#181816]">No invoices match your filter</p>
            <p className="text-xs text-[#6E6C64]">
              Try switching status tabs or clearing the agent and search filters.
            </p>
          </div>
        ) : (
          <>
            {/* Mobile Compact Card Rows (zero overlap, zero horizontal scroll) */}
            <div className="md:hidden divide-y divide-[#E9E7E0] tabular-nums">
              {filteredInvoices.map((inv) => {
                const isBusy = busyId === inv.id;
                return (
                  <div
                    key={inv.id}
                    className={cn(
                      'p-3.5 space-y-2 hover:bg-[#F4F3EE]/50 transition-colors',
                      inv.statusGroup === 'cancelled' && 'opacity-65'
                    )}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-mono text-[13px] font-extrabold text-[#181816]">
                            {inv.invoiceNumber}
                          </span>
                          <span className={cn('text-[11px] font-bold whitespace-nowrap', inv.statusTextClass)}>
                            {inv.statusLabel}
                          </span>
                        </div>
                        <p className="text-xs font-bold text-[#181816] truncate mt-0.5">
                          {inv.agentOrParty}
                        </p>
                        <p className="text-[11px] text-[#6E6C64] truncate">
                          {inv.guestName} · {inv.productTitle}
                        </p>
                        <p className="text-[10.5px] text-[#8C8A82] mt-0.5">
                          {inv.invoiceDate} · Due {inv.dueDate}
                        </p>
                      </div>

                      <div className="text-right shrink-0">
                        <p className="text-[13px] font-extrabold text-[#181816] whitespace-nowrap">
                          {formatIdr(inv.billedTotal)}
                        </p>
                        {inv.statusGroup === 'active' && inv.balanceDue > 0 ? (
                          <p className="text-[11px] font-bold text-rose-600 mt-0.5 whitespace-nowrap">
                            Due {formatIdr(inv.balanceDue)}
                          </p>
                        ) : inv.statusGroup === 'paid' ? (
                          <p className="text-[11px] font-bold text-[#008C76] mt-0.5 whitespace-nowrap">
                            Settled
                          </p>
                        ) : null}
                      </div>
                    </div>

                    <div className="flex items-center justify-end gap-1.5 pt-1">
                      {inv.booking && (
                        <button
                          type="button"
                          onClick={() => setPreviewBooking(inv.booking)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full border border-[#E9E7E0] bg-white hover:bg-[#ECEAE3] text-[11px] font-bold text-[#181816] transition-colors cursor-pointer"
                        >
                          <FileText className="h-3 w-3 text-[#008C76]" />
                          <span>Invoice</span>
                        </button>
                      )}

                      {canManageInvoices && inv.booking && inv.statusGroup === 'active' && (
                        <>
                          {inv.paymentStatus === 'pending' && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleQuickSend(inv)}
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full border border-blue-200 bg-blue-50 hover:bg-blue-100 text-blue-700 text-[11px] font-bold cursor-pointer disabled:opacity-50"
                            >
                              {isBusy ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <ArrowRight className="h-3 w-3" />
                              )}
                              <span>Send</span>
                            </button>
                          )}
                          {inv.paymentStatus !== 'pending' && inv.balanceDue > 0 && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleQuickMarkPaid(inv)}
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-[#008C76] hover:bg-[#00705E] text-white text-[11px] font-bold cursor-pointer disabled:opacity-50"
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
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Desktop Full Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-xs tabular-nums">
                <thead>
                  <tr className="bg-[#F4F3EE] border-b border-[#E9E7E0] text-[11px] font-bold uppercase tracking-wider text-[#6E6C64]">
                    <th className="py-3 px-4 w-[170px] whitespace-nowrap">Invoice #</th>
                    <th className="py-3 px-3 min-w-[180px]">Agent / Bill To</th>
                    <th className="py-3 px-3 min-w-[160px]">Product</th>
                    <th className="py-3 px-3 w-[135px] whitespace-nowrap">Status</th>
                    <th className="py-3 px-3 w-[150px] text-right whitespace-nowrap">Amount</th>
                    <th className="py-3 px-4 w-[200px] text-right whitespace-nowrap">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E9E7E0]">
                  {filteredInvoices.map((inv) => {
                    const isBusy = busyId === inv.id;
                    return (
                      <tr
                        key={inv.id}
                        className={cn(
                          'hover:bg-[#F4F3EE]/50 transition-colors',
                          inv.statusGroup === 'cancelled' && 'opacity-65'
                        )}
                      >
                        <td className="py-3.5 px-4 align-middle whitespace-nowrap">
                          <p className="font-mono font-extrabold text-[#181816]">
                            {inv.invoiceNumber}
                          </p>
                          <p className="text-[11px] text-[#6E6C64] mt-0.5">
                            {inv.invoiceDate} · Due {inv.dueDate}
                          </p>
                        </td>

                        <td className="py-3.5 px-3 align-middle max-w-[240px]">
                          <p className="font-bold text-[#181816] truncate">
                            {inv.agentOrParty}
                          </p>
                          <p className="text-[11px] text-[#6E6C64] truncate mt-0.5">
                            {inv.guestName} · <span className="font-mono">{inv.bookingRef}</span>
                          </p>
                        </td>

                        <td className="py-3.5 px-3 align-middle max-w-[220px]">
                          <p className="text-[#57554E] font-semibold truncate">{inv.productTitle}</p>
                        </td>

                        <td className="py-3.5 px-3 align-middle whitespace-nowrap">
                          <span className={cn('font-bold', inv.statusTextClass)}>
                            {inv.statusLabel}
                          </span>
                        </td>

                        <td className="py-3.5 px-3 text-right align-middle whitespace-nowrap">
                          <p className="font-extrabold text-[#181816]">
                            {formatIdr(inv.billedTotal)}
                          </p>
                          {inv.statusGroup === 'active' && inv.balanceDue > 0 ? (
                            <p className="text-[11px] font-bold text-rose-600 mt-0.5">
                              Due {formatIdr(inv.balanceDue)}
                            </p>
                          ) : inv.statusGroup === 'paid' ? (
                            <p className="text-[11px] font-bold text-[#008C76] mt-0.5">Settled</p>
                          ) : null}
                        </td>

                        <td className="py-3.5 px-4 text-right align-middle whitespace-nowrap">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            {inv.booking && (
                              <button
                                type="button"
                                onClick={() => setPreviewBooking(inv.booking)}
                                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full border border-[#E9E7E0] bg-white hover:bg-[#ECEAE3] text-xs font-bold text-[#181816] transition-colors cursor-pointer"
                              >
                                <FileText className="h-3.5 w-3.5 text-[#008C76]" />
                                <span>Invoice</span>
                              </button>
                            )}

                            {canManageInvoices && inv.booking && inv.statusGroup === 'active' && (
                              <>
                                {inv.paymentStatus === 'pending' && (
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => handleQuickSend(inv)}
                                    title="Mark Invoice Sent"
                                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full border border-blue-200 bg-blue-50 hover:bg-blue-100 text-blue-700 text-xs font-bold cursor-pointer disabled:opacity-50"
                                  >
                                    {isBusy ? (
                                      <Loader2 className="h-3 w-3 animate-spin" />
                                    ) : (
                                      <ArrowRight className="h-3 w-3" />
                                    )}
                                    <span>Send</span>
                                  </button>
                                )}
                                {inv.paymentStatus !== 'pending' && inv.balanceDue > 0 && (
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => handleQuickMarkPaid(inv)}
                                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-[#008C76] hover:bg-[#00705E] text-white text-xs font-bold cursor-pointer disabled:opacity-50"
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
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      {/* Printable & Actionable Invoice Modal */}
      <BookingInvoiceModal
        booking={previewBooking}
        onClose={() => setPreviewBooking(null)}
        canManage={canManageInvoices}
        onToast={showToast}
      />
    </div>
  );
}
