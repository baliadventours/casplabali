import {
  addDoc,
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import { auth, db } from './firebase';
import { Booking, BookingLog } from '../types';
import { DEFAULT_ACCOUNTING_SETTINGS, JournalLineItem } from '../components/Admin/EnterpriseAccounting/accountingSchema';
import { CategoryProductDoc } from './categoryModules';
import { ProductBundleDoc } from './erpBlueprintEngine';
import { resolveBookingRevenueSplit } from './packageAccounting';

export type BookingPaymentStatus =
  | 'pending'
  | 'invoiced'
  | 'partially_paid'
  | 'pending_ota_payout'
  | 'paid'
  | 'failed';

export type PaymentTermType = 'invoiced_credit' | 'ota_settlement' | 'immediate';

export interface PaymentStatusMeta {
  value: BookingPaymentStatus;
  label: string;
  shortLabel: string;
  textClass: string;
  badgeClass: string;
  accountingImpact: string;
}

export const PAYMENT_STATUS_OPTIONS: PaymentStatusMeta[] = [
  {
    value: 'pending',
    label: 'Unpaid',
    shortLabel: 'Unpaid',
    textClass: 'text-amber-700',
    badgeClass: 'bg-amber-50 border-amber-200 text-amber-800',
    accountingImpact: 'No cash received yet · Pending invoice / payment',
  },
  {
    value: 'invoiced',
    label: 'Invoiced',
    shortLabel: 'Invoiced',
    textClass: 'text-blue-700',
    badgeClass: 'bg-blue-50 border-blue-200 text-blue-800',
    accountingImpact: 'Recorded in Accounts Receivable (AR) · Awaiting transfer',
  },
  {
    value: 'partially_paid',
    label: 'Partially Paid',
    shortLabel: 'Partially Paid',
    textClass: 'text-orange-700',
    badgeClass: 'bg-orange-50 border-orange-200 text-orange-800',
    accountingImpact: 'Partial receipt posted · Remaining balance in AR',
  },
  {
    value: 'pending_ota_payout',
    label: 'Pending OTA Payout',
    shortLabel: 'Pending OTA Payout',
    textClass: 'text-indigo-700',
    badgeClass: 'bg-indigo-50 border-indigo-200 text-indigo-800',
    accountingImpact: 'Guest paid OTA · Held in AR pending periodic bank payout',
  },
  {
    value: 'paid',
    label: 'Paid',
    shortLabel: 'Paid',
    textClass: 'text-emerald-700',
    badgeClass: 'bg-emerald-50 border-emerald-200 text-emerald-800',
    accountingImpact: 'Settled · Customer Receipt clears Accounts Receivable',
  },
  {
    value: 'failed',
    label: 'Failed',
    shortLabel: 'Failed',
    textClass: 'text-rose-700',
    badgeClass: 'bg-rose-50 border-rose-200 text-rose-800',
    accountingImpact: 'Payment attempt failed',
  },
];

export function getPaymentStatusMeta(status?: string): PaymentStatusMeta {
  const normalized = String(status || 'pending').toLowerCase().trim();
  const matched = PAYMENT_STATUS_OPTIONS.find((opt) => opt.value === normalized);
  if (matched) return matched;
  return PAYMENT_STATUS_OPTIONS[0];
}

export function isInvoicePaymentMethod(paymentMethod?: string): boolean {
  const pm = String(paymentMethod || '').toLowerCase().trim();
  if (!pm) return false;
  return (
    pm.includes('invoiced') ||
    pm.includes('invoice') ||
    pm.includes('agent credit') ||
    pm.includes('post-paid') ||
    pm.includes('net terms') ||
    pm === 'credit'
  );
}

export function isOtaSettlementPaymentMethod(paymentMethod?: string): boolean {
  const pm = String(paymentMethod || '').toLowerCase().trim();
  if (!pm) return false;
  return (
    pm.includes('ota settlement') ||
    pm.includes('ota collect') ||
    pm.includes('channel collect') ||
    pm.includes('ota payout')
  );
}

export function inferPaymentTermType(
  paymentMethod?: string,
  bookingSource?: string
): PaymentTermType {
  if (isInvoicePaymentMethod(paymentMethod)) return 'invoiced_credit';
  if (
    isOtaSettlementPaymentMethod(paymentMethod) ||
    String(bookingSource || '').toLowerCase().startsWith('ota')
  ) {
    return 'ota_settlement';
  }
  return 'immediate';
}

export function resolveBookingDivisionCode(booking: Partial<Booking>): '00' | '01' | '02' | '03' | '04' {
  const title = `${booking.tourTitle || ''} ${booking.packageName || ''}`.toLowerCase();
  const cat = String(booking.bookedItems?.[0]?.category || '').toLowerCase();
  if (cat === 'boat' || title.includes('boat') || title.includes('fastboat')) return '01';
  if (cat === 'meal' || title.includes('lunch') || title.includes('buffet') || title.includes('f&b')) return '02';
  if (cat === 'activity' || title.includes('jetski') || title.includes('snorkel') || title.includes('watersport')) return '03';
  return '04';
}

function addDaysIso(isoDate: string, days: number): string {
  const base = isoDate && /^\d{4}-\d{2}-\d{2}$/.test(isoDate)
    ? new Date(`${isoDate}T00:00:00Z`)
    : new Date();
  base.setUTCDate(base.getUTCDate() + days);
  return base.toISOString().split('T')[0];
}

export function resolveInvoiceAmounts(booking: Partial<Booking>) {
  const gross = Math.max(0, Number(booking.totalAmount || (booking as any).totalPrice || 0));
  const isNetRateContract = booking.agentContractMode === 'net_rate';
  const comm = isNetRateContract
    ? 0
    : Math.max(0, Number(booking.agentCommissionAmount ?? booking.merchantFee ?? 0));
  const net = isNetRateContract
    ? gross
    : comm > 0
    ? Math.max(0, gross - comm)
    : Math.max(0, Number(booking.netAmount ?? booking.supplierEarnings ?? gross));
  const billableTotal = net;
  const paidAmount = Math.max(
    0,
    Number(
      booking.paidAmount ??
        (booking.paymentStatus === 'paid' ? billableTotal : 0)
    )
  );
  const balanceDue = Math.max(0, billableTotal - paidAmount);
  return { gross, comm, net, billableTotal, paidAmount, balanceDue };
}

export function buildDeterministicInvoiceNumber(booking: Partial<Booking> & { id: string }): string {
  if (booking.invoiceNumber) return booking.invoiceNumber;
  const baseDate = booking.date && /^\d{4}-\d{2}-\d{2}$/.test(booking.date)
    ? booking.date
    : new Date().toISOString().split('T')[0];
  const yy = baseDate.slice(2, 4);
  const mm = baseDate.slice(5, 7);
  return `INV-${yy}${mm}-${booking.id.slice(-5).toUpperCase()}`;
}

function buildInvoicePartyName(booking: Partial<Booking>): string {
  if (booking.agentName && !booking.isWalkIn) {
    return booking.agentAgencyName
      ? `${booking.agentName} (${booking.agentAgencyName})`
      : booking.agentName;
  }
  const src = String(booking.bookingSource || '');
  if (src.toLowerCase().startsWith('ota')) return src;
  return booking.customerData?.fullName || 'Customer';
}

function getRevenueAccountForDivision(divCode: '00' | '01' | '02' | '03' | '04'): string {
  const def = DEFAULT_ACCOUNTING_SETTINGS.defaultAccounts;
  if (divCode === '01') return def.salesBoatAccount;
  if (divCode === '02') return def.salesFnbAccount;
  if (divCode === '03') return def.salesWatersportAccount;
  return def.salesTourAccount;
}

/**
 * Idempotently creates/updates the Sales Invoice (`accounting_docs/inv_${booking.id}`)
 * and links `invoiceId` / `invoiceNumber` / `invoiceDate` / `invoiceDueDate` back to `bookings/${booking.id}`.
 * Optionally posts the AR journal entry (`accounting_journals/je_inv_${booking.id}`) when billed/invoiced.
 */
export async function ensureBookingInvoice(
  booking: Booking,
  opts?: {
    postArJournal?: boolean;
    markSent?: boolean;
    createdBy?: string;
  }
): Promise<{
  invoiceId: string;
  invoiceNumber: string;
  invoiceDate: string;
  invoiceDueDate: string;
  billableTotal: number;
}> {
  const invoiceId = booking.invoiceId || `inv_${booking.id}`;
  const invoiceNumber = buildDeterministicInvoiceNumber(booking);
  const invoiceDate = booking.invoiceDate || booking.date || new Date().toISOString().split('T')[0];
  const termType = booking.paymentTermType || inferPaymentTermType(booking.paymentMethod, booking.bookingSource);
  const defaultTermsDays = termType === 'ota_settlement' ? 30 : 14;
  const invoiceDueDate = booking.invoiceDueDate || addDaysIso(invoiceDate, defaultTermsDays);

  const { gross, comm, billableTotal, paidAmount } = resolveInvoiceAmounts(booking);
  const divCode = resolveBookingDivisionCode(booking);
  const partyName = buildInvoicePartyName(booking);
  const totalPax = Math.max(
    1,
    Number(booking.participants?.adults || 0) + Number(booking.participants?.children || 0)
  );
  const itemSummary = `${booking.tourTitle || 'Tour Booking'}${booking.packageName ? ` (${booking.packageName})` : ''} · ${totalPax} Pax · Guest: ${booking.customerData?.fullName || 'Guest'}`;

  // Resolve per-item & per-division revenue split (loads catalog fallback if bookedItems lack item prices)
  const hasExplicitMultiItemPrices =
    Array.isArray(booking.bookedItems) &&
    booking.bookedItems.some(
      (bi) =>
        Array.isArray(bi.redeemableItems) &&
        bi.redeemableItems.length > 0 &&
        bi.redeemableItems.every((ri) => Number(ri.allocatedRevenue || 0) > 0)
    );

  let catalogProducts: CategoryProductDoc[] = [];
  let productBundles: ProductBundleDoc[] = [];
  if (!hasExplicitMultiItemPrices && billableTotal > 0) {
    try {
      const [cpSnap, pbSnap] = await Promise.all([
        getDocs(query(collection(db, 'category_products'), limit(250))),
        getDocs(query(collection(db, 'product_bundles'), limit(100))),
      ]);
      catalogProducts = cpSnap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as CategoryProductDoc));
      productBundles = pbSnap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as ProductBundleDoc));
    } catch {
      // Non-blocking fallback when offline or restricted
    }
  }

  const revenueSplit = resolveBookingRevenueSplit(
    booking,
    billableTotal,
    catalogProducts,
    productBundles
  );
  const primaryDivCode =
    revenueSplit.byDivision.length === 1 ? revenueSplit.byDivision[0].divisionCode : divCode;

  const docStatus: 'OPEN' | 'PARTIAL' | 'PAID' =
    booking.paymentStatus === 'paid' || (billableTotal > 0 && paidAmount >= billableTotal)
      ? 'PAID'
      : booking.paymentStatus === 'partially_paid' || paidAmount > 0
      ? 'PARTIAL'
      : 'OPEN';

  const actor = opts?.createdBy || auth.currentUser?.email || 'system';
  const nowIso = new Date().toISOString();

  await setDoc(
    doc(db, 'accounting_docs', invoiceId),
    {
      docNumber: invoiceNumber,
      docType: 'SALES_INVOICE',
      side: 'AR',
      bookingId: booking.id,
      referenceDocNo: `#${booking.id.slice(-6).toUpperCase()}`,
      date: invoiceDate,
      dueDate: invoiceDueDate,
      partyName,
      partyEmail: booking.customerData?.email || '',
      agentId: booking.agentId || '',
      agentName: booking.agentName || '',
      agentContractMode: booking.agentContractMode || (comm > 0 ? 'commission' : undefined) || null,
      divisionCode: primaryDivCode,
      itemSummary,
      itemizedLines: revenueSplit.items.map((it) => ({
        label: it.label,
        divisionCode: it.divisionCode,
        accountCode: it.accountCode,
        accountName: it.accountName,
        baseItemPriceIDR: it.baseItemPriceIDR,
        allocatedIDR: it.allocatedIDR,
        quantity: it.quantity,
        ...(it.fromPackageName ? { fromPackageName: it.fromPackageName } : {}),
      })),
      divisionBreakdown: revenueSplit.byDivision,
      grossAmountIDR: gross,
      commissionAmountIDR: comm,
      subtotalIDR: billableTotal,
      taxPct: 0,
      taxAmountIDR: 0,
      pphPct: 0,
      pphAmountIDR: 0,
      totalIDR: billableTotal,
      total: billableTotal, // Required by firestore.rules accounting_docs rule
      paidAmountIDR: paidAmount,
      status: docStatus,
      paymentTermType: termType,
      notes: `Auto-generated for Booking #${booking.id.slice(-6).toUpperCase()} (${
        booking.agentContractMode === 'net_rate'
          ? 'Agent Net Rate · 0% Commission'
          : comm > 0
          ? 'Published Rate Less Commission'
          : booking.paymentMethod || 'Invoice'
      })`,
      createdBy: actor,
      updatedAt: serverTimestamp(),
      createdAt: serverTimestamp(),
    },
    { merge: true }
  );

  // Post Accounts Receivable journal (Dr 1-00-04 AR / Cr per-item division Revenue) idempotently when requested
  if (opts?.postArJournal && billableTotal > 0) {
    const creditLines: JournalLineItem[] =
      revenueSplit.items.length > 0
        ? revenueSplit.items
            .filter((it) => it.allocatedIDR > 0)
            .map((it) => ({
              accountCode: it.accountCode,
              accountName: it.accountName,
              divisionCode: it.divisionCode,
              debit: 0,
              credit: it.allocatedIDR,
              memo: it.fromPackageName
                ? `${it.label} (${it.fromPackageName}) · ${it.quantity}x`
                : `${it.label} · ${it.quantity}x`,
            }))
        : [
            {
              accountCode: getRevenueAccountForDivision(primaryDivCode),
              accountName: `Pendapatan Div ${primaryDivCode}`,
              divisionCode: primaryDivCode,
              debit: 0,
              credit: billableTotal,
              memo: itemSummary,
            },
          ];

    const lines: JournalLineItem[] = [
      {
        accountCode: DEFAULT_ACCOUNTING_SETTINGS.defaultAccounts.arAccount,
        accountName: 'Piutang Usaha (AR)',
        divisionCode: primaryDivCode,
        debit: billableTotal,
        credit: 0,
        memo: `${invoiceNumber} · ${partyName}`,
      },
      ...creditLines,
    ];
    await setDoc(
      doc(db, 'accounting_journals', `je_${invoiceId}`),
      {
        voucherNo: `JV-${invoiceNumber}`,
        date: invoiceDate,
        reference: invoiceNumber,
        bookingId: booking.id,
        description: `Sales Invoice ${invoiceNumber} — ${partyName}`,
        sourceModule: 'SALES_AR',
        lines,
        totalDebit: billableTotal,
        totalCredit: billableTotal,
        status: 'POSTED',
        createdBy: actor,
        createdAt: serverTimestamp(),
      },
      { merge: true }
    );
  }

  const nextInvoiceStatus: Booking['invoiceStatus'] =
    docStatus === 'PAID'
      ? 'paid'
      : docStatus === 'PARTIAL'
      ? 'partial'
      : opts?.markSent || booking.paymentStatus === 'invoiced'
      ? 'sent'
      : 'open';

  const bookingPatch: Record<string, any> = {
    invoiceId,
    invoiceNumber,
    invoiceStatus: nextInvoiceStatus,
    invoiceDate,
    invoiceDueDate,
    paymentTermType: termType,
    updatedAt: serverTimestamp(),
  };

  if (opts?.markSent) {
    bookingPatch.paymentStatus = 'invoiced';
    bookingPatch.invoiceSentAt = booking.invoiceSentAt || nowIso;
    const prevLogs = Array.isArray(booking.logs) ? booking.logs : [];
    bookingPatch.logs = [
      ...prevLogs,
      {
        timestamp: nowIso,
        type: 'system',
        message: `Invoice ${invoiceNumber} sent to ${partyName} (${billableTotal.toLocaleString('id-ID')} IDR) · Status set to Invoiced (AR awaiting settlement)`,
        userName: auth.currentUser?.displayName || actor,
      } as BookingLog,
    ];
  }

  try {
    const existingSnap = await getDoc(doc(db, 'bookings', booking.id));
    if (existingSnap.exists()) {
      await updateDoc(doc(db, 'bookings', booking.id), bookingPatch);
    }
  } catch {
    // Non-fatal if booking doc isn't persisted yet
  }

  return {
    invoiceId,
    invoiceNumber,
    invoiceDate,
    invoiceDueDate,
    billableTotal,
  };
}

/**
 * Transitions an invoice booking from Unpaid -> Invoiced and records the AR invoice journal.
 */
export async function markBookingInvoiceSent(booking: Booking): Promise<{
  invoiceNumber: string;
  invoiceSentAt: string;
}> {
  const res = await ensureBookingInvoice(booking, {
    postArJournal: true,
    markSent: true,
  });
  return {
    invoiceNumber: res.invoiceNumber,
    invoiceSentAt: new Date().toISOString(),
  };
}

/**
 * Records a partial or full payment receipt (e.g. Bank Transfer or OTA Payout / Bank Transfer),
 * updates `bookings/${booking.id}` paymentStatus (`partially_paid` or `paid`),
 * updates `accounting_docs/inv_${booking.id}`, creates a `CUSTOMER_RECEIPT`, and posts Dr Bank / Cr AR.
 */
export async function recordBookingInvoicePayment(
  booking: Booking,
  opts: {
    amountIDR: number;
    paymentMethod: string;
    reference?: string;
  }
): Promise<{
  nextPaymentStatus: 'partially_paid' | 'paid';
  nextPaidAmount: number;
  receiptNumber: string;
  invoiceNumber: string;
}> {
  const amount = Math.max(0, Math.round(Number(opts.amountIDR) || 0));
  if (amount <= 0) {
    throw new Error('Payment amount must be greater than zero.');
  }

  const ensured = await ensureBookingInvoice(booking, { postArJournal: true });
  const { billableTotal, paidAmount } = resolveInvoiceAmounts(booking);
  const nextPaidAmount = Math.min(billableTotal || amount, paidAmount + amount);
  const isFullSettlement = billableTotal <= 0 || nextPaidAmount >= billableTotal;
  const nextPaymentStatus: 'partially_paid' | 'paid' = isFullSettlement
    ? 'paid'
    : 'partially_paid';

  const today = new Date().toISOString().split('T')[0];
  const actor = auth.currentUser?.email || 'accounting';
  const receiptNumber = `CR-${Date.now().toString(36).toUpperCase().slice(-5)}`;
  const partyName = buildInvoicePartyName(booking);
  const divCode = resolveBookingDivisionCode(booking);

  // 1. Update Sales Invoice in accounting_docs
  await updateDoc(doc(db, 'accounting_docs', ensured.invoiceId), {
    paidAmountIDR: nextPaidAmount,
    status: isFullSettlement ? 'PAID' : 'PARTIAL',
    updatedAt: serverTimestamp(),
  });

  // 2. Create Customer Receipt document
  await addDoc(collection(db, 'accounting_docs'), {
    docNumber: receiptNumber,
    docType: 'CUSTOMER_RECEIPT',
    side: 'AR',
    bookingId: booking.id,
    date: today,
    partyName,
    divisionCode: divCode,
    referenceDocNo: ensured.invoiceNumber,
    itemSummary: `${opts.paymentMethod} receipt for ${ensured.invoiceNumber}${opts.reference ? ` (${opts.reference})` : ''}`,
    subtotalIDR: amount,
    taxPct: 0,
    taxAmountIDR: 0,
    totalIDR: amount,
    total: amount,
    paidAmountIDR: amount,
    status: 'PAID',
    createdBy: actor,
    createdAt: serverTimestamp(),
  });

  // 3. Post balanced journal entry: Dr Bank / Cr AR
  const lines: JournalLineItem[] = [
    {
      accountCode: DEFAULT_ACCOUNTING_SETTINGS.defaultAccounts.bankAccount,
      accountName: opts.paymentMethod || 'Bank BCA Operasional',
      divisionCode: '00',
      debit: amount,
      credit: 0,
      memo: `${receiptNumber} · ${ensured.invoiceNumber}`,
    },
    {
      accountCode: DEFAULT_ACCOUNTING_SETTINGS.defaultAccounts.arAccount,
      accountName: 'Piutang Usaha (AR)',
      divisionCode: divCode,
      debit: 0,
      credit: amount,
      memo: `Settlement ${ensured.invoiceNumber} — ${partyName}`,
    },
  ];
  await addDoc(collection(db, 'accounting_journals'), {
    voucherNo: `JV-${receiptNumber}`,
    date: today,
    reference: receiptNumber,
    bookingId: booking.id,
    description: `Customer Receipt ${receiptNumber} (${opts.paymentMethod}) — ${partyName}`,
    sourceModule: 'SALES_AR',
    lines,
    totalDebit: amount,
    totalCredit: amount,
    status: 'POSTED',
    createdBy: actor,
    createdAt: serverTimestamp(),
  });

  // 4. Update Booking status, paymentMethod & logs
  const prevLogs = Array.isArray(booking.logs) ? booking.logs : [];
  const nextLog: BookingLog = {
    timestamp: new Date().toISOString(),
    type: 'system',
    message: `Payment received: ${amount.toLocaleString('id-ID')} IDR via ${opts.paymentMethod}${opts.reference ? ` (Ref: ${opts.reference})` : ''} · Receipt ${receiptNumber} · Status: ${isFullSettlement ? 'Paid' : 'Partially Paid'}`,
    userName: auth.currentUser?.displayName || actor,
  };

  await updateDoc(doc(db, 'bookings', booking.id), {
    paymentStatus: nextPaymentStatus,
    paymentMethod: opts.paymentMethod,
    paidAmount: nextPaidAmount,
    invoiceStatus: isFullSettlement ? 'paid' : 'partial',
    logs: [...prevLogs, nextLog],
    updatedAt: serverTimestamp(),
  });

  return {
    nextPaymentStatus,
    nextPaidAmount,
    receiptNumber,
    invoiceNumber: ensured.invoiceNumber,
  };
}

export interface BookingInvoiceDisplaySummary {
  invoiceNumber: string;
  invoiceDate: string;
  invoiceDueDate: string;
  partyName: string;
  totalPax: number;
  gross: number;
  comm: number;
  billableTotal: number;
  paidAmount: number;
  balanceDue: number;
  termType: PaymentTermType;
  agentContractMode?: 'commission' | 'net_rate';
  statusMeta: PaymentStatusMeta;
}

export function buildBookingInvoiceSummary(booking: Booking): BookingInvoiceDisplaySummary {
  const invoiceNumber = buildDeterministicInvoiceNumber(booking);
  const invoiceDate = booking.invoiceDate || booking.date || new Date().toISOString().split('T')[0];
  const termType = booking.paymentTermType || inferPaymentTermType(booking.paymentMethod, booking.bookingSource);
  const invoiceDueDate = booking.invoiceDueDate || addDaysIso(invoiceDate, termType === 'ota_settlement' ? 30 : 14);
  const { gross, comm, billableTotal, paidAmount, balanceDue } = resolveInvoiceAmounts(booking);
  const statusMeta = getPaymentStatusMeta(booking.paymentStatus);
  const partyName = buildInvoicePartyName(booking);
  const totalPax = Math.max(
    1,
    Number(booking.participants?.adults || 0) + Number(booking.participants?.children || 0)
  );
  return {
    invoiceNumber,
    invoiceDate,
    invoiceDueDate,
    partyName,
    totalPax,
    gross,
    comm,
    billableTotal,
    paidAmount,
    balanceDue,
    termType,
    agentContractMode: booking.agentContractMode,
    statusMeta,
  };
}
