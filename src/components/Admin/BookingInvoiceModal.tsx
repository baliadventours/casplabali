import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowRight,
  Check,
  CheckCircle2,
  CreditCard,
  FileText,
  Landmark,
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
import { resolveCompanyLogo, useCompanySettings } from '../../lib/companySettings';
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
  const { company } = useCompanySettings();
  const companyLogo = resolveCompanyLogo(company);

  const [localPatch, setLocalPatch] = useState<Partial<Booking>>({});
  const [busyAction, setBusyAction] = useState<'save' | 'send' | 'pay' | null>(null);
  const [showPayForm, setShowPayForm] = useState(false);
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState('Bank Transfer (BCA)');
  const [payRef, setPayRef] = useState('');
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);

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
          : company.bankName
          ? `Bank Transfer (${company.bankName})`
          : 'Bank Transfer (BCA)'
      );
    }
  }, [booking?.id]);

  // Escape key closes modal; keep printing-invoice active while modal is open so native print & button print both isolate the invoice cleanly
  useEffect(() => {
    if (!booking) return;
    document.body.classList.add('printing-invoice');
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const onBeforePrint = () => {
      document.body.classList.add('printing-invoice');
      if (overlayRef.current) overlayRef.current.scrollTop = 0;
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('beforeprint', onBeforePrint);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('beforeprint', onBeforePrint);
      document.body.classList.remove('printing-invoice');
    };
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
      const out: Array<{ title: string; subtitle?: string; qty: number; unitPrice: number; amount: number }> = [];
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
          unitPrice: unit > 0 ? unit : Math.round(sub / qty),
          amount: sub,
        });
      }
      const sumSub = out.reduce((s, i) => s + i.amount, 0);
      if (out.length === 1 && sumSub === 0 && gross > 0) {
        out[0].amount = gross;
        out[0].unitPrice = Math.round(gross / Math.max(1, out[0].qty));
      }
      if (out.length > 0) return out;
    }

    return [
      {
        title: effectiveBooking.tourTitle || 'Tour / Package Booking',
        subtitle: effectiveBooking.packageName || undefined,
        qty: totalPax,
        unitPrice: Math.round(gross / Math.max(1, totalPax)),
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

  const handlePrintInvoice = () => {
    document.body.classList.add('printing-invoice');
    if (overlayRef.current) overlayRef.current.scrollTop = 0;
    window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
    window.requestAnimationFrame(() => {
      window.setTimeout(() => {
        window.print();
      }, 60);
    });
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

  const fullAddressLine = [company.officeAddress, company.companyCity, company.companyCountry]
    .map((s) => (s || '').trim())
    .filter(Boolean)
    .join(', ');

  const contactLine = [
    company.supportPhone,
    company.billingEmail || company.supportEmail,
    company.companyWebsite ? company.companyWebsite.replace(/^https?:\/\//i, '') : '',
  ]
    .map((s) => (s || '').trim())
    .filter(Boolean)
    .join(' · ');

  const statusStampLabel = isCancelled
    ? 'CANCELLED'
    : isPaid
    ? 'PAID'
    : effectiveBooking.paymentStatus === 'partially_paid'
    ? 'PARTIAL'
    : 'UNPAID';

  const statusStampClass = isCancelled
    ? 'border-rose-300 bg-rose-50 text-rose-700'
    : isPaid
    ? 'border-emerald-300 bg-emerald-50 text-emerald-700'
    : 'border-amber-300 bg-amber-50 text-amber-800';

  const modalNode = (
    <div className="invoice-print-portal">
      <div
        ref={overlayRef}
        className="invoice-print-overlay fixed inset-0 z-[220] bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-3 sm:p-6 overflow-y-auto print:static print:inset-auto print:block print:bg-white print:p-0 print:overflow-visible"
        onClick={onClose}
      >
        <div
          className="invoice-print-sheet w-full max-w-[790px] bg-white rounded-2xl border border-slate-200 shadow-2xl overflow-hidden my-auto print:max-w-none print:rounded-none print:border-0 print:shadow-none print:my-0 print:overflow-visible"
          onClick={(e) => e.stopPropagation()}
        >
        {/* Modal Chrome Toolbar (Hidden on Print) */}
        <div className="no-print px-6 py-3.5 border-b border-slate-200 flex items-center justify-between gap-3 bg-[#FAF9F6]">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-9 w-9 rounded-xl bg-[#F0FDFA] border border-[#99F6E4] text-[#0F766E] flex items-center justify-center shrink-0">
              <FileText className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[#0F766E]">
                Sales Invoice · Print Preview
              </p>
              <h3 className="text-sm font-bold text-slate-950 font-mono tabular-nums truncate">
                {invoiceSummary.invoiceNumber}
              </h3>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handlePrintInvoice}
              className="h-8 px-3.5 rounded-lg bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
            >
              <Printer className="h-3.5 w-3.5" />
              <span>Print / Save PDF</span>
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

        {/* Printable A4 Invoice Body */}
        <div className="invoice-print-body p-6 sm:p-8 space-y-6 print:p-0 print:space-y-4 text-xs tabular-nums max-h-[78vh] print:max-h-none overflow-y-auto print:overflow-visible bg-white">
          {/* Inline Feedback Notice (Hidden on Print) */}
          {notice && (
            <div
              className={cn(
                'no-print rounded-xl px-3.5 py-2.5 border text-xs font-semibold flex items-center justify-between gap-2',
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

          {/* Brand Top Accent Strip + Header */}
          <div className="border-t-[3px] border-[#0F766E] pt-5 print:pt-4 flex flex-col sm:flex-row print:flex-row sm:items-start print:items-start justify-between gap-6 print:gap-5 pb-5 print:pb-4 border-b border-slate-200 invoice-avoid-break">
            {/* Company Identity + Dynamic Logo */}
            <div className="space-y-2 max-w-md print:max-w-[60%]">
              {companyLogo ? (
                <div className="mb-2.5 print:mb-2">
                  <img
                    src={companyLogo}
                    alt={company.companyLegalName || company.siteName}
                    className="max-h-14 print:max-h-12 max-w-[220px] w-auto object-contain object-left"
                  />
                </div>
              ) : (
                <div className="inline-flex items-center gap-2 mb-1">
                  <span className="h-8 w-8 rounded-lg bg-[#0F766E] text-white font-bold text-sm flex items-center justify-center">
                    {(company.siteName || 'C').slice(0, 1).toUpperCase()}
                  </span>
                  <span className="text-lg font-bold tracking-tight text-slate-950">
                    {company.siteName}
                  </span>
                </div>
              )}

              <div>
                <p className="text-sm font-bold text-slate-950 leading-snug">
                  {company.companyLegalName || company.siteName}
                </p>
                {company.companyTagline && (
                  <p className="text-[11px] text-slate-500 mt-0.5">{company.companyTagline}</p>
                )}
                {fullAddressLine && (
                  <p className="text-[11px] text-slate-600 mt-1.5 leading-relaxed">
                    {fullAddressLine}
                  </p>
                )}
                {contactLine && (
                  <p className="text-[11px] text-slate-500 mt-0.5">{contactLine}</p>
                )}
                {company.taxId && (
                  <p className="text-[11px] text-slate-600 font-mono mt-1">
                    NPWP / Tax ID: <span className="font-semibold text-slate-800">{company.taxId}</span>
                  </p>
                )}
              </div>
            </div>

            {/* Right Invoice Title & Metadata */}
            <div className="sm:text-right print:text-right space-y-2 shrink-0">
              <div className="flex sm:flex-col print:flex-col sm:items-end print:items-end items-center justify-between gap-2">
                <h1 className="text-2xl font-bold tracking-tight text-slate-950 uppercase">
                  Invoice
                </h1>
                <span
                  className={cn(
                    'inline-flex items-center px-2.5 py-0.5 rounded-md border text-[11px] font-bold tracking-wider uppercase',
                    statusStampClass
                  )}
                >
                  {statusStampLabel}
                </span>
              </div>

              <div className="pt-1 space-y-1 text-[11.5px]">
                <div className="flex sm:justify-end print:justify-end justify-between gap-4">
                  <span className="text-slate-500">Invoice No.</span>
                  <strong className="font-mono text-slate-950">{invoiceSummary.invoiceNumber}</strong>
                </div>
                <div className="flex sm:justify-end print:justify-end justify-between gap-4">
                  <span className="text-slate-500">Issue Date</span>
                  <strong className="text-slate-900">{invoiceSummary.invoiceDate}</strong>
                </div>
                <div className="flex sm:justify-end print:justify-end justify-between gap-4">
                  <span className="text-slate-500">Due Date</span>
                  <strong className="text-slate-900">{invoiceSummary.invoiceDueDate}</strong>
                </div>
              </div>
            </div>
          </div>

          {/* Bill To & Booking Reference */}
          <div className="grid grid-cols-1 sm:grid-cols-2 print:grid-cols-2 gap-4 print:gap-3 invoice-avoid-break">
            <div className="bg-slate-50/80 border border-slate-200/80 rounded-xl p-4 space-y-1">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                Billed To
              </span>
              <p className="text-sm font-bold text-slate-950">{invoiceSummary.partyName}</p>
              <p className="text-slate-700">
                Lead Guest: <strong className="text-slate-900">{effectiveBooking.customerData?.fullName || 'Guest'}</strong>{' '}
                ({invoiceSummary.totalPax} Pax)
              </p>
              {effectiveBooking.customerData?.email && (
                <p className="text-slate-500">{effectiveBooking.customerData.email}</p>
              )}
              {effectiveBooking.customerData?.phone && (
                <p className="text-slate-500">{effectiveBooking.customerData.phone}</p>
              )}
            </div>

            <div className="bg-slate-50/80 border border-slate-200/80 rounded-xl p-4 space-y-1">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                Reservation Details
              </span>
              <div className="grid grid-cols-[112px_1fr] gap-y-1 text-[11.5px]">
                <span className="text-slate-500">Booking ID</span>
                <strong className="font-mono text-slate-950">
                  #{effectiveBooking.id.slice(-6).toUpperCase()}
                </strong>
                {effectiveBooking.agentBookingId && (
                  <>
                    <span className="text-slate-500">Agent Ref ID</span>
                    <strong className="font-mono text-[#0F766E]">
                      {effectiveBooking.agentBookingId}
                    </strong>
                  </>
                )}
                <span className="text-slate-500">Trip Date</span>
                <strong className="text-slate-900">
                  {effectiveBooking.date || '—'}
                  {effectiveBooking.time ? ` · ${effectiveBooking.time}` : ''}
                </strong>
                <span className="text-slate-500">Payment Method</span>
                <strong className="text-slate-900">{effectiveBooking.paymentMethod || 'Invoice'}</strong>
              </div>
            </div>
          </div>

          {/* Line Items Table */}
          <div className="border border-slate-200 rounded-xl overflow-hidden">
            <table className="w-full border-collapse text-left">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[10.5px] font-bold uppercase tracking-wider text-slate-500">
                  <th className="py-2.5 pl-4 pr-2 w-8">#</th>
                  <th className="py-2.5 px-2">Description / Service</th>
                  <th className="py-2.5 px-2 text-center w-20">Qty / Pax</th>
                  <th className="py-2.5 px-2 text-right w-28">Unit Rate</th>
                  <th className="py-2.5 pl-2 pr-4 text-right w-32">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {lineItems.map((item, idx) => (
                  <tr key={`${item.title}-${idx}`}>
                    <td className="py-3 pl-4 pr-2 text-slate-400 font-mono align-top">{idx + 1}</td>
                    <td className="py-3 px-2 align-top">
                      <p className="font-semibold text-slate-950 leading-snug">{item.title}</p>
                      {item.subtitle && (
                        <p className="text-[11px] text-slate-500 mt-0.5">{item.subtitle}</p>
                      )}
                    </td>
                    <td className="py-3 px-2 text-center text-slate-700 align-top">{item.qty}</td>
                    <td className="py-3 px-2 text-right text-slate-600 whitespace-nowrap align-top">
                      {formatIdr(item.unitPrice)}
                    </td>
                    <td className="py-3 pl-2 pr-4 text-right font-semibold text-slate-950 whitespace-nowrap align-top">
                      {formatIdr(item.amount)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Payment Instructions (Left) + Totals Summary (Right) */}
          <div className="grid grid-cols-1 sm:grid-cols-12 print:grid-cols-12 gap-5 print:gap-4 items-start invoice-avoid-break">
            {/* Bank Transfer Info */}
            <div className="sm:col-span-6 print:col-span-6 rounded-xl border border-slate-200 bg-slate-50/70 p-4 print:p-3.5 space-y-2">
              <p className="text-[10.5px] font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                <Landmark className="h-3.5 w-3.5 text-[#0F766E]" />
                <span>Bank Transfer Information</span>
              </p>
              <div className="grid grid-cols-[96px_1fr] gap-y-1 text-[11.5px]">
                <span className="text-slate-500">Bank</span>
                <strong className="text-slate-950">{company.bankName || '—'}</strong>
                <span className="text-slate-500">Account No.</span>
                <strong className="font-mono text-slate-950">{company.bankAccountNumber || '—'}</strong>
                <span className="text-slate-500">Account Name</span>
                <strong className="text-slate-950">{company.bankAccountHolder || company.companyLegalName}</strong>
                {company.bankBranch && (
                  <>
                    <span className="text-slate-500">Branch</span>
                    <span className="text-slate-700">{company.bankBranch}</span>
                  </>
                )}
                {company.swiftCode && (
                  <>
                    <span className="text-slate-500">SWIFT / BIC</span>
                    <span className="font-mono text-slate-700">{company.swiftCode}</span>
                  </>
                )}
              </div>
              {company.invoiceFooterNote && (
                <p className="text-[10.5px] text-slate-500 pt-2 border-t border-slate-200/80 leading-relaxed">
                  {company.invoiceFooterNote}
                </p>
              )}
            </div>

            {/* Totals Breakdown */}
            <div className="sm:col-span-6 print:col-span-6 space-y-2 sm:pl-4 print:pl-3">
              <div className="flex justify-between text-slate-600 py-1">
                <span>
                  {invoiceSummary.agentContractMode === 'net_rate'
                    ? 'Contract Net Rate Total'
                    : 'Subtotal (Published Rate)'}
                </span>
                <span className="font-medium text-slate-900">{formatIdr(invoiceSummary.gross)}</span>
              </div>
              {invoiceSummary.comm > 0 && invoiceSummary.agentContractMode !== 'net_rate' && (
                <div className="flex justify-between text-amber-700 py-1">
                  <span>− Agent / Channel Commission</span>
                  <span>−{formatIdr(invoiceSummary.comm)}</span>
                </div>
              )}
              <div className="flex justify-between font-semibold text-slate-900 py-1 border-t border-slate-100">
                <span>Net Receivable</span>
                <span>{formatIdr(invoiceSummary.billableTotal)}</span>
              </div>
              <div className="flex justify-between text-emerald-700 py-1">
                <span>Paid to Date</span>
                <span>{formatIdr(invoiceSummary.paidAmount)}</span>
              </div>
              <div className="flex justify-between items-center rounded-lg bg-[#F0FDFA] border border-[#99F6E4] px-3.5 py-2.5 mt-1">
                <span className="text-xs font-bold uppercase tracking-wider text-[#115E59]">
                  Balance Due
                </span>
                <span className="text-base font-bold text-[#0F766E]">
                  {formatIdr(invoiceSummary.balanceDue)}
                </span>
              </div>
            </div>
          </div>

          {/* Authorized Signatory Footer (Always crisp on print) */}
          <div className="pt-5 print:pt-4 border-t border-slate-200 flex flex-col sm:flex-row print:flex-row sm:items-end print:items-end justify-between gap-4 invoice-avoid-break">
            <div className="text-[11px] text-slate-500 space-y-0.5">
              <p className="font-semibold text-slate-700">
                Thank you for choosing {company.siteName || company.companyLegalName}.
              </p>
              <p>This is a computer-generated invoice and is valid without a wet signature.</p>
            </div>
            <div className="sm:text-right print:text-right shrink-0">
              <p className="text-[10.5px] uppercase tracking-wider text-slate-400 font-semibold">
                Authorized By
              </p>
              <p className="text-xs font-bold text-slate-900 mt-4">
                {company.invoiceSignatureName || 'Finance & Accounting Department'}
              </p>
              <p className="text-[11px] text-slate-500">
                {company.invoiceSignatureTitle || company.companyLegalName}
              </p>
            </div>
          </div>

          {/* Inline Record Payment Form (Hidden on Print) */}
          {canManage && !isCancelled && !isPaid && showPayForm && (
            <form
              onSubmit={handleRecordPayment}
              className="no-print rounded-xl border border-[#99F6E4] bg-[#F0FDFA]/70 p-4 space-y-3"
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

        {/* Action Footer (Hidden on Print) */}
        <div className="no-print px-6 py-3.5 border-t border-slate-200 bg-[#FAF9F6] flex flex-wrap items-center justify-between gap-2">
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
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalNode, document.body) : modalNode;
}
