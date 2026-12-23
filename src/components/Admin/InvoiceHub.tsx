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
import { NormalizedRole } from '../../lib/rbac';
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

  const canManageInvoices =
    effectiveRole === 'boss' ||
    effectiveRole === 'manager' ||
    effectiveRole === 'reservation' ||
    effectiveRole === 'accounting';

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

      {/* Top 4 KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-[#EBE9E2] rounded-xl p-4">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            Total Invoiced
          </p>
          <p className="text-2xl font-bold text-slate-950 tabular-nums mt-1">
            {formatIdr(kpis.totalBilled)}
          </p>
          <p className="text-xs text-slate-500 tabular-nums mt-0.5">
            {kpis.totalCount} {kpis.totalCount === 1 ? 'invoice' : 'invoices'}
          </p>
        </div>

        <div className="bg-white border border-[#EBE9E2] rounded-xl p-4">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            Active / Unpaid
          </p>
          <p className="text-2xl font-bold text-amber-700 tabular-nums mt-1">
            {formatIdr(kpis.activeBalance)}
          </p>
          <p className="text-xs text-slate-500 tabular-nums mt-0.5">
            {kpis.activeCount} active{kpis.overdueCount > 0 ? ` · ${kpis.overdueCount} overdue` : ''}
          </p>
        </div>

        <div className="bg-white border border-[#EBE9E2] rounded-xl p-4">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            Paid Invoices
          </p>
          <p className="text-2xl font-bold text-[#0F766E] tabular-nums mt-1">
            {formatIdr(kpis.paidTotal)}
          </p>
          <p className="text-xs text-slate-500 tabular-nums mt-0.5">
            {kpis.paidCount} settled
          </p>
        </div>

        <div className="bg-white border border-[#EBE9E2] rounded-xl p-4">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            Agent &amp; Partner AR
          </p>
          <p className="text-2xl font-bold text-slate-950 tabular-nums mt-1">
            {formatIdr(kpis.agentActiveBalance)}
          </p>
          <p className="text-xs text-slate-500 tabular-nums mt-0.5">
            {kpis.agentActiveCount} unpaid partner {kpis.agentActiveCount === 1 ? 'invoice' : 'invoices'}
          </p>
        </div>
      </div>

      {/* Main Invoice Directory Card */}
      <div className="bg-white border border-[#EBE9E2] rounded-2xl overflow-hidden">
        {/* Toolbar */}
        <div className="p-4 border-b border-[#EBE9E2] flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5 flex-1">
            <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-xl">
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
                    'px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap',
                    statusFilter === tab.id
                      ? 'bg-white text-slate-950 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-950'
                  )}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <select
              aria-label="Filter by Agent or Channel"
              value={agentFilter}
              onChange={(e) => setAgentFilter(e.target.value)}
              className="rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:border-[#0F766E] px-3 py-1.5 text-xs font-medium text-slate-700 outline-none cursor-pointer"
            >
              <option value="ALL">All Agents &amp; Channels</option>
              {agentOptions.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>

            <div className="relative min-w-[210px]">
              <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search invoice #, agent, guest..."
                className="w-full pl-8 pr-3 py-1.5 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:border-[#0F766E] text-xs outline-none"
              />
            </div>
          </div>
        </div>

        {/* Table */}
        {loadingDocs && allInvoices.length === 0 ? (
          <div className="p-10 flex items-center justify-center gap-2 text-xs text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin text-[#0F766E]" />
            <span>Loading invoices...</span>
          </div>
        ) : filteredInvoices.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <FileText className="h-7 w-7 text-slate-300 mx-auto" />
            <p className="text-sm font-semibold text-slate-900">No invoices match your filter</p>
            <p className="text-xs text-slate-500">
              Try switching status tabs or clearing the agent and search filters.
            </p>
          </div>
        ) : (
          <table className="w-full table-fixed text-left text-xs tabular-nums">
            <thead>
              <tr className="bg-[#FAF9F6] border-b border-[#EBE9E2] text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                <th className="py-3 px-4 w-[165px]">Invoice #</th>
                <th className="py-3 px-3">Agent / Bill To</th>
                <th className="py-3 px-3">Product</th>
                <th className="py-3 px-3 w-[135px]">Status</th>
                <th className="py-3 px-3 w-[150px] text-right">Amount</th>
                <th className="py-3 px-4 w-[210px] text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F0EFE9]">
              {filteredInvoices.map((inv) => {
                const isBusy = busyId === inv.id;
                return (
                  <tr
                    key={inv.id}
                    className={cn(
                      'hover:bg-slate-50/80 transition-colors',
                      inv.statusGroup === 'cancelled' && 'opacity-65'
                    )}
                  >
                    {/* Invoice # & Due Date */}
                    <td className="py-3.5 px-4 align-middle">
                      <p className="font-mono font-semibold text-slate-950 truncate">
                        {inv.invoiceNumber}
                      </p>
                      <p className="text-[11px] text-slate-500 mt-0.5 truncate">
                        {inv.invoiceDate} · Due {inv.dueDate}
                      </p>
                    </td>

                    {/* Agent / Guest */}
                    <td className="py-3.5 px-3 align-middle min-w-0">
                      <p className="font-semibold text-slate-950 truncate">
                        {inv.agentOrParty}
                      </p>
                      <p className="text-[11px] text-slate-500 truncate mt-0.5">
                        {inv.guestName} · <span className="font-mono">{inv.bookingRef}</span>
                      </p>
                    </td>

                    {/* Product */}
                    <td className="py-3.5 px-3 align-middle min-w-0">
                      <p className="text-slate-700 font-medium truncate">{inv.productTitle}</p>
                    </td>

                    {/* Status */}
                    <td className="py-3.5 px-3 align-middle whitespace-nowrap">
                      <span className={cn('font-semibold', inv.statusTextClass)}>
                        {inv.statusLabel}
                      </span>
                    </td>

                    {/* Amount */}
                    <td className="py-3.5 px-3 text-right align-middle whitespace-nowrap">
                      <p className="font-semibold text-slate-950">
                        {formatIdr(inv.billedTotal)}
                      </p>
                      {inv.statusGroup === 'active' && inv.balanceDue > 0 ? (
                        <p className="text-[11px] font-medium text-amber-700 mt-0.5">
                          Due {formatIdr(inv.balanceDue)}
                        </p>
                      ) : inv.statusGroup === 'paid' ? (
                        <p className="text-[11px] text-emerald-700 mt-0.5">Settled</p>
                      ) : null}
                    </td>

                    {/* Actions */}
                    <td className="py-3.5 px-4 text-right align-middle whitespace-nowrap">
                      <div className="inline-flex items-center justify-end gap-1.5">
                        {inv.booking && (
                          <button
                            type="button"
                            onClick={() => setPreviewBooking(inv.booking)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 hover:border-[#0F766E] text-xs font-semibold text-slate-800 transition-colors cursor-pointer"
                          >
                            <FileText className="h-3.5 w-3.5 text-[#0F766E]" />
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
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-blue-200 bg-blue-50 hover:bg-blue-100 text-blue-700 text-xs font-semibold cursor-pointer disabled:opacity-50"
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
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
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
