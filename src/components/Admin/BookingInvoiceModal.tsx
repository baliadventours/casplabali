import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Check,
  CheckCircle2,
  CreditCard,
  FileText,
  Loader2,
  Printer,
  X,
} from 'lucide-react';
import { Booking } from '../../types';
import {
  buildBookingInvoiceSummary,
  ensureBookingInvoice,
  getPaymentStatusMeta,
  isOtaSettlementPaymentMethod,
  markBookingInvoiceSent,
  recordBookingInvoicePayment,
} from '../../lib/bookingPayment';
import { DEFAULT_ACCOUNTING_SETTINGS } from './EnterpriseAccounting/accountingSchema';
import { cn } from '../../lib/utils';

export interface BookingInvoiceModalProps {
  booking: Booking | null;
  onClose: () => void;
  canManage?: boolean;
  onBookingUpdated?: (updated: Partial<Booking> & { id: string }) => void;
  onToast?: (type: 'success' | 'error', text: string) => void;
}

function formatIdr(val: number): string {
  return `Rp ${Math.round(Number(val || 0)).toLocaleString('id-ID')}`;
}

export default function BookingInvoiceModal({
  booking,
  onClose,
  canManage = true,
  onBookingUpdated,
  onToast,
}: BookingInvoiceModalProps) {
  const [localPatch, setLocalPatch] = useState<Partial<Booking>>({});
  const [busyAction, setBusyAction] = useState<'save' | 'send' | 'pay' | null>(null);
  const [showPayForm, setShowPayForm] = useState(false);
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState('Bank Transfer (BCA)');
  const [payRef, setPayRef] = useState('');
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const effectiveBooking = useMemo<Booking | null>(() => {
    if (!booking) return null;
    return { ...booking, ...localPatch };
  }, [booking, localPatch]);

  const invoiceSummary = useMemo(
    () => (effectiveBooking ? buildBookingInvoiceSummary(effectiveBooking) : null),
    [effectiveBooking]
  );

  useEffect(() => {
    setLocalPatch({});
    setShowPayForm(false);
    setNotice(null);
    setPayRef('');
    if (booking) {
      const sum = buildBookingInvoiceSummary(booking);
      setPayAmount(String(sum.balanceDue || sum.billableTotal || 0));
      setPayMethod(
        isOtaSettlementPaymentMethod(booking.paymentMethod) ||
          String(booking.bookingSource || '').toLowerCase().startsWith('ota')
          ? 'OTA Payout / Bank Transfer'
          : 'Bank Transfer (BCA)'
      );
    }
  }, [booking?.id]);

  // Escape key closes modal
  useEffect(() => {
    if (!booking) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [booking, onClose]);

  const lineItems = useMemo(() => {
    if (!effectiveBooking) return [];
    const totalPax = Math.max(
      1,
      Number(effectiveBooking.participants?.adults || 0) +
        Number(effectiveBooking.participants?.children || 0)
    );
    const gross = Number(effectiveBooking.totalAmount || (effectiveBooking as any).totalPrice || 0);

    if (Array.isArray(effectiveBooking.bookedItems) && effectiveBooking.bookedItems.length > 0) {
      const seen = new Set<string>();
      const out: Array<{ title: string; subtitle?: string; qty: number; amount: number }> = [];
      for (const bi of effectiveBooking.bookedItems) {
        const key = `${(bi.title || '').trim().toLowerCase()}::${(bi.packageName || '').trim().toLowerCase()}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const qty = Math.max(1, Number(bi.quantity || totalPax));
        const unit = Number(bi.unitPrice || 0);
        const sub = Number(bi.subtotal || unit * qty || 0);
        out.push({
          title: bi.title || effectiveBooking.tourTitle || 'Tour / Package',
          subtitle: bi.packageName || bi.category,
          qty,
          amount: sub,
        });
      }
      const sumSub = out.reduce((s, i) => s + i.amount, 0);
      if (out.length === 1 && sumSub === 0 && gross > 0) {
        out[0].amount = gross;
      }
      if (out.length > 0) return out;
    }

    return [
      {
        title: effectiveBooking.tourTitle || 'Tour / Package Booking',
        subtitle: effectiveBooking.packageName || undefined,
        qty: totalPax,
        amount: gross,
      },
    ];
  }, [effectiveBooking]);

  if (!effectiveBooking || !invoiceSummary) return null;

  const isCancelled = effectiveBooking.status === 'cancelled';
  const isPaid = effectiveBooking.paymentStatus === 'paid' || invoiceSummary.balanceDue <= 0;
  const paymentMeta = getPaymentStatusMeta(effectiveBooking.paymentStatus);

  const pushFeedback = (type: 'success' | 'error', text: string) => {
    setNotice({ type, text });
    onToast?.(type, text);
  };

  const handleEnsureInvoice = async () => {
    setBusyAction('save');
    setNotice(null);
    try {
      const res = await ensureBookingInvoice(effectiveBooking, {
        postArJournal:
          effectiveBooking.paymentStatus === 'invoiced' ||
          effectiveBooking.paymentStatus === 'pending_ota_payout',
      });
      const patch: Partial<Booking> = {
        invoiceId: res.invoiceId,
        invoiceNumber: res.invoiceNumber,
        invoiceDate: res.invoiceDate,
        invoiceDueDate: res.invoiceDueDate,
        invoiceStatus: isPaid ? 'paid' : 'open',
      };
      setLocalPatch((prev) => ({ ...prev, ...patch }));
      onBookingUpdated?.({ id: effectiveBooking.id, ...patch });
      pushFeedback('success', `Invoice ${res.invoiceNumber} saved to Accounting AR.`);
    } catch (err: any) {
      pushFeedback('error', err?.message || 'Unable to issue invoice.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleMarkSent = async () => {
    setBusyAction('send');
    setNotice(null);
    try {
      const res = await markBookingInvoiceSent(effectiveBooking);
      const patch: Partial<Booking> = {
        paymentStatus: 'invoiced',
        invoiceNumber: res.invoiceNumber,
        invoiceStatus: 'sent',
        invoiceSentAt: res.invoiceSentAt,
      };
      setLocalPatch((prev) => ({ ...prev, ...patch }));
      onBookingUpdated?.({ id: effectiveBooking.id, ...patch });
      pushFeedback('success', `Invoice ${res.invoiceNumber} marked Sent (AR Active).`);
    } catch (err: any) {
      pushFeedback('error', err?.message || 'Unable to mark invoice sent.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleRecordPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    const amt = Math.max(0, Math.round(Number(payAmount) || 0));
    if (amt <= 0) {
      pushFeedback('error', 'Enter a valid payment amount greater than zero.');
      return;
    }
    setBusyAction('pay');
    setNotice(null);
    try {
      const res = await recordBookingInvoicePayment(effectiveBooking, {
        amountIDR: amt,
        paymentMethod: payMethod,
        reference: payRef.trim() || undefined,
      });
      const patch: Partial<Booking> = {
        paymentStatus: res.nextPaymentStatus,
        paymentMethod: payMethod,
        paidAmount: res.nextPaidAmount,
        invoiceNumber: res.invoiceNumber,
        invoiceStatus: res.nextPaymentStatus === 'paid' ? 'paid' : 'partial',
      };
      setLocalPatch((prev) => ({ ...prev, ...patch }));
      onBookingUpdated?.({ id: effectiveBooking.id, ...patch });
      const remaining = Math.max(0, invoiceSummary.billableTotal - res.nextPaidAmount);
      setPayAmount(String(remaining));
      setPayRef('');
      setShowPayForm(false);
      pushFeedback(
        'success',
        `Payment ${formatIdr(amt)} recorded (${res.receiptNumber}) · Status: ${getPaymentStatusMeta(res.nextPaymentStatus).label}.`
      );
    } catch (err: any) {
      pushFeedback('error', err?.message || 'Unable to record invoice payment.');
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[220] bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-3 sm:p-6 overflow-y-auto"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl bg-white rounded-2xl border border-slate-200 shadow-2xl overflow-hidden my-auto"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Modal Header */}
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-3 bg-[#FAF9F6]">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-9 w-9 rounded-xl bg-[#F0FDFA] border border-[#99F6E4] text-[#0F766E] flex items-center justify-center shrink-0">
              <FileText className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[#0F766E]">
                Sales Invoice
              </p>
              <h3 className="text-base font-bold text-slate-950 font-mono tabular-nums truncate">
                {invoiceSummary.invoiceNumber}
              </h3>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => window.print()}
              className="h-8 px-3 rounded-lg bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
            >
              <Printer className="h-3.5 w-3.5" />
              <span>Print / PDF</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close invoice modal"
              className="h-8 w-8 rounded-lg border border-slate-200 bg-white text-slate-500 hover:text-slate-900 hover:bg-slate-50 flex items-center justify-center cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="p-6 space-y-5 text-xs tabular-nums max-h-[82vh] overflow-y-auto">
          {notice && (
            <div
              className={cn(
                'rounded-xl px-3.5 py-2.5 border text-xs font-semibold flex items-center justify-between gap-2',
                notice.type === 'success'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-rose-50 border-rose-200 text-rose-700'
              )}
            >
              <span>{notice.text}</span>
              <button
                type="button"
                onClick={() => setNotice(null)}
                className="cursor-pointer opacity-70 hover:opacity-100"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* Company & Dates */}
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 border-b border-slate-200 pb-4">
            <div>
              <p className="text-base font-bold text-slate-950">
                {DEFAULT_ACCOUNTING_SETTINGS.companyName}
              </p>
              <p className="text-slate-500 mt-0.5">{DEFAULT_ACCOUNTING_SETTINGS.address}</p>
              <p className="text-slate-500 font-mono mt-0.5">
                NPWP: {DEFAULT_ACCOUNTING_SETTINGS.npwp}
              </p>
            </div>
            <div className="sm:text-right space-y-1">
              <p
                className={cn(
                  'text-xs font-bold uppercase tracking-wider',
                  isCancelled ? 'text-rose-700' : paymentMeta.textClass
                )}
              >
                {isCancelled ? 'Cancelled' : paymentMeta.label}
              </p>
              <p className="text-slate-600">
                Invoice Date: <strong className="text-slate-900">{invoiceSummary.invoiceDate}</strong>
              </p>
              <p className="text-slate-600">
                Due Date: <strong className="text-slate-900">{invoiceSummary.invoiceDueDate}</strong>
              </p>
            </div>
          </div>

          {/* Bill To & Booking Reference */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="bg-slate-50 border border-slate-200/80 rounded-xl p-3.5 space-y-0.5">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                Bill To
              </span>
              <p className="text-sm font-bold text-slate-950">{invoiceSummary.partyName}</p>
              <p className="text-slate-600">
                Lead Guest: {effectiveBooking.customerData?.fullName || 'Guest'} ({invoiceSummary.totalPax} Pax)
              </p>
              {effectiveBooking.customerData?.email && (
                <p className="text-slate-500">{effectiveBooking.customerData.email}</p>
              )}
              {effectiveBooking.customerData?.phone && (
                <p className="text-slate-500">{effectiveBooking.customerData.phone}</p>
              )}
            </div>

            <div className="bg-slate-50 border border-slate-200/80 rounded-xl p-3.5 space-y-0.5">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                Booking Reference
              </span>
              <p className="font-mono font-bold text-slate-900">
                #{effectiveBooking.id.slice(-6).toUpperCase()} · {effectiveBooking.date || '—'}
              </p>
              <p className="text-slate-600">
                Payment Method:{' '}
                <strong className="text-slate-900">{effectiveBooking.paymentMethod || 'Invoice'}</strong>
              </p>
              <p className="text-slate-500">{paymentMeta.accountingImpact}</p>
            </div>
          </div>

          {/* Items Table */}
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                <th className="py-2">Item / Service</th>
                <th className="py-2 text-center">Qty / Pax</th>
                <th className="py-2 text-right">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {lineItems.map((item, idx) => (
                <tr key={`${item.title}-${idx}`}>
                  <td className="py-2.5 pr-3">
                    <p className="font-semibold text-slate-900">{item.title}</p>
                    {item.subtitle && (
                      <p className="text-[11px] text-slate-500">{item.subtitle}</p>
                    )}
                  </td>
                  <td className="py-2.5 px-2 text-center text-slate-700">{item.qty}</td>
                  <td className="py-2.5 pl-3 text-right font-semibold text-slate-900 whitespace-nowrap">
                    {formatIdr(item.amount)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          {/* Totals */}
          <div className="border-t border-slate-200 pt-3.5 ml-auto max-w-xs space-y-1.5">
            <div className="flex justify-between text-slate-600">
              <span>
                {invoiceSummary.agentContractMode === 'net_rate'
                  ? 'Contract Net Rate Total'
                  : 'Total Published Rate'}
              </span>
              <span>{formatIdr(invoiceSummary.gross)}</span>
            </div>
            {invoiceSummary.comm > 0 && invoiceSummary.agentContractMode !== 'net_rate' && (
              <div className="flex justify-between text-amber-700">
                <span>− Agent / Channel Commission</span>
                <span>−{formatIdr(invoiceSummary.comm)}</span>
              </div>
            )}
            <div className="flex justify-between font-semibold text-slate-900">
              <span>Net Receivable</span>
              <span>{formatIdr(invoiceSummary.billableTotal)}</span>
            </div>
            <div className="flex justify-between text-emerald-700">
              <span>Paid to Date</span>
              <span>{formatIdr(invoiceSummary.paidAmount)}</span>
            </div>
            <div className="flex justify-between border-t border-slate-900 pt-2 text-sm font-bold text-slate-950">
              <span>Balance Due</span>
              <span className="text-[#0F766E]">{formatIdr(invoiceSummary.balanceDue)}</span>
            </div>
          </div>

          {/* Inline Record Payment Form */}
          {canManage && !isCancelled && !isPaid && showPayForm && (
            <form
              onSubmit={handleRecordPayment}
              className="rounded-xl border border-[#99F6E4] bg-[#F0FDFA]/70 p-4 space-y-3"
            >
              <div className="flex items-center justify-between">
                <p className="text-xs font-bold text-[#115E59] flex items-center gap-1.5">
                  <CreditCard className="h-3.5 w-3.5" />
                  <span>Record Invoice Payment</span>
                </p>
                <button
                  type="button"
                  onClick={() => setShowPayForm(false)}
                  className="text-slate-500 hover:text-slate-800 cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-700 block">Amount (IDR)</label>
                  <input
                    type="number"
                    min={1}
                    required
                    value={payAmount}
                    onChange={(e) => setPayAmount(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-bold text-slate-950 outline-none focus:border-[#0F766E]"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-700 block">Payment Method</label>
                  <select
                    value={payMethod}
                    onChange={(e) => setPayMethod(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs outline-none focus:border-[#0F766E] cursor-pointer"
                  >
                    <option value="Bank Transfer (BCA)">Bank Transfer (BCA)</option>
                    <option value="Bank Transfer (Mandiri)">Bank Transfer (Mandiri)</option>
                    <option value="OTA Payout / Bank Transfer">OTA Payout / Bank Transfer</option>
                    <option value="Cash">Cash</option>
                    <option value="QRIS">QRIS</option>
                    <option value="Credit Card / EDC">Credit Card / EDC</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-700 block">Reference / Note</label>
                  <input
                    type="text"
                    value={payRef}
                    onChange={(e) => setPayRef(e.target.value)}
                    placeholder="Transfer ref..."
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs outline-none focus:border-[#0F766E]"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowPayForm(false)}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busyAction !== null}
                  className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
                >
                  {busyAction === 'pay' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Check className="h-3.5 w-3.5" />
                  )}
                  <span>Confirm Payment</span>
                </button>
              </div>
            </form>
          )}
        </div>

        {/* Action Footer */}
        <div className="px-6 py-3.5 border-t border-slate-200 bg-[#FAF9F6] flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs text-slate-500">
            {isPaid ? (
              <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-700">
                <CheckCircle2 className="h-4 w-4" />
                <span>Invoice fully settled</span>
              </span>
            ) : isCancelled ? (
              <span className="font-semibold text-rose-700">Booking cancelled</span>
            ) : (
              <span>
                {effectiveBooking.invoiceNumber
                  ? 'Linked to Accounting Accounts Receivable'
                  : 'Not yet persisted in Accounting AR'}
              </span>
            )}
          </div>

          {canManage && !isCancelled && (
            <div className="flex flex-wrap items-center gap-2">
              {!effectiveBooking.invoiceNumber && (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={handleEnsureInvoice}
                  className="h-8 px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {busyAction === 'save' && <Loader2 className="h-3 w-3 animate-spin" />}
                  <span>Save Invoice</span>
                </button>
              )}

              {!isPaid && effectiveBooking.paymentStatus === 'pending' && (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={handleMarkSent}
                  className="h-8 px-3 rounded-lg border border-blue-200 bg-blue-50 hover:bg-blue-100 text-blue-700 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {busyAction === 'send' ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <ArrowRight className="h-3 w-3" />
                  )}
                  <span>Mark Sent</span>
                </button>
              )}

              {!isPaid && !showPayForm && (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => setShowPayForm(true)}
                  className="h-8 px-3.5 rounded-lg bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <Check className="h-3.5 w-3.5" />
                  <span>Record Payment</span>
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
