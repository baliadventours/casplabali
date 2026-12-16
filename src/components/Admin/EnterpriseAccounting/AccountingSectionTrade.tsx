import React, { useMemo, useState } from 'react';
import {
  addDoc,
  collection,
  doc,
  serverTimestamp,
  updateDoc,
} from 'firebase/firestore';
import {
  ArrowRight,
  CheckCircle2,
  FileText,
  Loader2,
  Plus,
  Receipt,
  Trash2,
  Users,
} from 'lucide-react';
import { auth, db } from '../../../lib/firebase';
import { Booking } from '../../../types';
import { cn } from '../../../lib/utils';
import {
  AccountingSettingsDoc,
  formatIdr,
  JournalLineItem,
  todayIsoDate,
  TradeDocType,
  TradeDocumentDoc,
} from './accountingSchema';
import { isBookingBeforeLedgerReset } from './accountingReset';

export interface TradeSectionProps {
  section: 'acc-sales-ar' | 'acc-purchases-ap';
  tradeDocs: TradeDocumentDoc[];
  bookings: Booking[];
  settings: AccountingSettingsDoc;
  canDirectDelete?: boolean;
  onDeleteRecord?: (targetCollection: string, targetId: string, targetLabel: string) => void;
  onNotify: (type: 'success' | 'error', text: string) => void;
}

type ArSubTab =
  | 'customers'
  | 'SALES_QUOTATION'
  | 'SALES_ORDER'
  | 'DELIVERY_ORDER'
  | 'SALES_INVOICE'
  | 'CUSTOMER_RECEIPT'
  | 'SALES_RETURN';

type ApSubTab =
  | 'vendors'
  | 'PURCHASE_REQUISITION'
  | 'PURCHASE_ORDER'
  | 'RECEIVE_ITEMS'
  | 'PURCHASE_INVOICE'
  | 'VENDOR_PAYMENT'
  | 'PURCHASE_RETURN';

const AR_TABS: Array<{ id: ArSubTab; label: string }> = [
  { id: 'customers', label: 'Customers' },
  { id: 'SALES_QUOTATION', label: 'Sales Quotation' },
  { id: 'SALES_ORDER', label: 'Sales Order' },
  { id: 'DELIVERY_ORDER', label: 'Delivery Order' },
  { id: 'SALES_INVOICE', label: 'Sales Invoice' },
  { id: 'CUSTOMER_RECEIPT', label: 'Customer Receipt' },
  { id: 'SALES_RETURN', label: 'Sales Return & Credit Memo' },
];

const AP_TABS: Array<{ id: ApSubTab; label: string }> = [
  { id: 'vendors', label: 'Vendors / Suppliers' },
  { id: 'PURCHASE_REQUISITION', label: 'Purchase Requisition' },
  { id: 'PURCHASE_ORDER', label: 'Purchase Order' },
  { id: 'RECEIVE_ITEMS', label: 'Receive Items' },
  { id: 'PURCHASE_INVOICE', label: 'Purchase Invoice' },
  { id: 'VENDOR_PAYMENT', label: 'Vendor Payment' },
  { id: 'PURCHASE_RETURN', label: 'Purchase Return & Debit Memo' },
];

const NEXT_STAGE_MAP: Partial<Record<TradeDocType, { nextType: TradeDocType; label: string; prefix: string }>> = {
  SALES_QUOTATION: { nextType: 'SALES_ORDER', label: 'Convert to Sales Order', prefix: 'SO' },
  SALES_ORDER: { nextType: 'DELIVERY_ORDER', label: 'Create Delivery Order', prefix: 'DO' },
  DELIVERY_ORDER: { nextType: 'SALES_INVOICE', label: 'Generate Sales Invoice', prefix: 'INV' },
  PURCHASE_REQUISITION: { nextType: 'PURCHASE_ORDER', label: 'Approve to PO', prefix: 'PO' },
  PURCHASE_ORDER: { nextType: 'RECEIVE_ITEMS', label: 'Receive Items', prefix: 'GRN' },
  RECEIVE_ITEMS: { nextType: 'PURCHASE_INVOICE', label: 'Create Purchase Invoice', prefix: 'PINV' },
};

const DOC_PREFIX_MAP: Record<TradeDocType, string> = {
  SALES_QUOTATION: 'SQ',
  SALES_ORDER: 'SO',
  DELIVERY_ORDER: 'DO',
  SALES_INVOICE: 'INV',
  CUSTOMER_RECEIPT: 'CR',
  SALES_RETURN: 'CN',
  PURCHASE_REQUISITION: 'PR',
  PURCHASE_ORDER: 'PO',
  RECEIVE_ITEMS: 'GRN',
  PURCHASE_INVOICE: 'PINV',
  VENDOR_PAYMENT: 'VP',
  PURCHASE_RETURN: 'DN',
};

export default function AccountingSectionTrade({
  section,
  tradeDocs,
  bookings,
  settings,
  canDirectDelete = false,
  onDeleteRecord,
  onNotify,
}: TradeSectionProps) {
  const isAr = section === 'acc-sales-ar';
  const [arTab, setArTab] = useState<ArSubTab>('SALES_INVOICE');
  const [apTab, setApTab] = useState<ApSubTab>('PURCHASE_INVOICE');
  const activeSubTab = isAr ? arTab : apTab;

  // Create form state
  const [date, setDate] = useState(todayIsoDate());
  const [dueDate, setDueDate] = useState(todayIsoDate());
  const [partyName, setPartyName] = useState('');
  const [partyNpwp, setPartyNpwp] = useState('');
  const [divisionCode, setDivisionCode] = useState<'00' | '01' | '02' | '03' | '04'>('04');
  const [itemSummary, setItemSummary] = useState('');
  const [subtotalInput, setSubtotalInput] = useState('');
  const [taxPctInput, setTaxPctInput] = useState('11');
  const [pphPctInput, setPphPctInput] = useState('0');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);

  const sideDocs = useMemo(
    () => tradeDocs.filter((d) => d.side === (isAr ? 'AR' : 'AP')),
    [tradeDocs, isAr]
  );

  // Build Customers / Vendors ledger summary from Bookings + Trade Docs
  const partyDirectory = useMemo(() => {
    const map = new Map<
      string,
      { name: string; npwp: string; docCount: number; totalIDR: number; openBalanceIDR: number }
    >();

    if (isAr) {
      const invoiceBookingIds = new Set<string>(
        sideDocs
          .filter((d: any) => d.docType === 'SALES_INVOICE')
          .map((d: any) => d.bookingId || (typeof d.id === 'string' && d.id.startsWith('inv_') ? d.id.slice(4) : ''))
          .filter(Boolean)
      );

      bookings
        .filter(
          (b) =>
            b.status !== 'cancelled' &&
            !invoiceBookingIds.has(b.id) &&
            !isBookingBeforeLedgerReset(b, settings.ledgerResetAt)
        )
        .forEach((b) => {
          const name =
            b.customerData?.fullName ||
            (b as any).customerName ||
            b.agentName ||
            'Walk-In Guest';
          const key = name.trim().toLowerCase();
          const cur = map.get(key) || {
            name,
            npwp: '',
            docCount: 0,
            totalIDR: 0,
            openBalanceIDR: 0,
          };
          const amt = Number(b.totalAmount || (b as any).totalPrice || 0);
          const paid = Math.max(0, Number(b.paidAmount || 0));
          cur.docCount += 1;
          cur.totalIDR += amt;
          if (b.paymentStatus !== 'paid' && b.paymentStatus !== 'failed') {
            cur.openBalanceIDR += Math.max(0, amt - paid);
          }
          map.set(key, cur);
        });
    }

    sideDocs.forEach((d) => {
      const key = d.partyName.trim().toLowerCase();
      const cur = map.get(key) || {
        name: d.partyName,
        npwp: d.partyNpwp || '',
        docCount: 0,
        totalIDR: 0,
        openBalanceIDR: 0,
      };
      cur.docCount += 1;
      if (d.partyNpwp && !cur.npwp) cur.npwp = d.partyNpwp;
      if (
        d.docType === 'SALES_INVOICE' ||
        d.docType === 'PURCHASE_INVOICE'
      ) {
        cur.totalIDR += d.totalIDR;
        if (d.status !== 'PAID' && d.status !== 'CANCELLED') {
          cur.openBalanceIDR += Math.max(0, d.totalIDR - d.paidAmountIDR);
        }
      }
      map.set(key, cur);
    });

    return Array.from(map.values()).sort((a, b) => b.totalIDR - a.totalIDR);
  }, [isAr, bookings, sideDocs, settings.ledgerResetAt]);

  const filteredDocs = useMemo(() => {
    if (activeSubTab === 'customers' || activeSubTab === 'vendors') return [];
    return sideDocs.filter((d) => d.docType === activeSubTab);
  }, [sideDocs, activeSubTab]);

  const subtotalNum = Math.max(0, Number(subtotalInput) || 0);
  const taxPctNum = Math.max(0, Number(taxPctInput) || 0);
  const pphPctNum = Math.max(0, Number(pphPctInput) || 0);
  const taxAmount = Math.round((subtotalNum * taxPctNum) / 100);
  const pphAmount = Math.round((subtotalNum * pphPctNum) / 100);
  const totalNet = subtotalNum + taxAmount - pphAmount;

  const postAutoJournalForTrade = async (
    docType: TradeDocType,
    docNumber: string,
    party: string,
    sub: number,
    tax: number,
    tot: number,
    divCode: string
  ) => {
    const revAccount =
      divCode === '01'
        ? settings.defaultAccounts.salesBoatAccount
        : divCode === '02'
        ? settings.defaultAccounts.salesFnbAccount
        : divCode === '03'
        ? settings.defaultAccounts.salesWatersportAccount
        : settings.defaultAccounts.salesTourAccount;

    let lines: JournalLineItem[] = [];

    if (docType === 'SALES_INVOICE') {
      lines = [
        { accountCode: settings.defaultAccounts.arAccount, accountName: 'Piutang Usaha (AR)', divisionCode: divCode, debit: tot, credit: 0 },
        { accountCode: revAccount, accountName: `Pendapatan Div ${divCode}`, divisionCode: divCode, debit: 0, credit: sub },
      ];
      if (tax > 0) {
        lines.push({
          accountCode: settings.defaultAccounts.ppnKeluaranAccount,
          accountName: 'PPN Keluaran (11%)',
          divisionCode: '00',
          debit: 0,
          credit: tax,
        });
      }
    } else if (docType === 'CUSTOMER_RECEIPT') {
      lines = [
        { accountCode: settings.defaultAccounts.bankAccount, accountName: 'Bank BCA Operasional', divisionCode: '00', debit: tot, credit: 0 },
        { accountCode: settings.defaultAccounts.arAccount, accountName: 'Piutang Usaha (AR)', divisionCode: divCode, debit: 0, credit: tot },
      ];
    } else if (docType === 'SALES_RETURN') {
      lines = [
        { accountCode: revAccount, accountName: `Retur Penjualan Div ${divCode}`, divisionCode: divCode, debit: tot, credit: 0 },
        { accountCode: settings.defaultAccounts.arAccount, accountName: 'Piutang Usaha (AR)', divisionCode: divCode, debit: 0, credit: tot },
      ];
    } else if (docType === 'PURCHASE_INVOICE') {
      lines = [
        { accountCode: settings.defaultAccounts.cogsAccount, accountName: 'HPP / Biaya Pembelian', divisionCode: divCode, debit: sub, credit: 0 },
        { accountCode: settings.defaultAccounts.apAccount, accountName: 'Utang Usaha (AP)', divisionCode: divCode, debit: 0, credit: tot },
      ];
      if (tax > 0) {
        lines.push({
          accountCode: settings.defaultAccounts.ppnMasukanAccount,
          accountName: 'PPN Masukan (11%)',
          divisionCode: '00',
          debit: tax,
          credit: 0,
        });
      }
    } else if (docType === 'VENDOR_PAYMENT') {
      lines = [
        { accountCode: settings.defaultAccounts.apAccount, accountName: 'Utang Usaha (AP)', divisionCode: divCode, debit: tot, credit: 0 },
        { accountCode: settings.defaultAccounts.bankAccount, accountName: 'Bank BCA Operasional', divisionCode: '00', debit: 0, credit: tot },
      ];
    } else if (docType === 'PURCHASE_RETURN') {
      lines = [
        { accountCode: settings.defaultAccounts.apAccount, accountName: 'Utang Usaha (AP)', divisionCode: divCode, debit: tot, credit: 0 },
        { accountCode: settings.defaultAccounts.cogsAccount, accountName: 'Retur Pembelian', divisionCode: divCode, debit: 0, credit: tot },
      ];
    }

    if (lines.length === 0) return;
    const totalDebit = lines.reduce((s, l) => s + l.debit, 0);
    const totalCredit = lines.reduce((s, l) => s + l.credit, 0);
    if (Math.abs(totalDebit - totalCredit) > 1) return;

    await addDoc(collection(db, 'accounting_journals'), {
      voucherNo: `JV-${docNumber}`,
      date,
      reference: docNumber,
      description: `${docType.replace(/_/g, ' ')} — ${party}`,
      sourceModule: isAr ? 'SALES_AR' : 'PURCHASES_AP',
      lines,
      totalDebit,
      totalCredit,
      status: 'POSTED',
      createdBy: auth.currentUser?.email || 'accounting',
      createdAt: serverTimestamp(),
    });
  };

  const handleCreateDoc = async (e: React.FormEvent) => {
    e.preventDefault();
    if (activeSubTab === 'customers' || activeSubTab === 'vendors') return;
    const cleanParty = partyName.trim();
    if (!cleanParty || subtotalNum <= 0) {
      onNotify('error', 'Enter a customer/vendor name and positive amount.');
      return;
    }

    setSaving(true);
    try {
      const docType = activeSubTab as TradeDocType;
      const prefix = DOC_PREFIX_MAP[docType];
      const docNumber = `${prefix}-${new Date().getFullYear().toString().slice(-2)}${String(
        new Date().getMonth() + 1
      ).padStart(2, '0')}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;

      const isSettlement =
        docType === 'CUSTOMER_RECEIPT' || docType === 'VENDOR_PAYMENT';

      await addDoc(collection(db, 'accounting_docs'), {
        docNumber,
        docType,
        side: isAr ? 'AR' : 'AP',
        date,
        dueDate,
        partyName: cleanParty,
        partyNpwp: partyNpwp.trim(),
        divisionCode,
        itemSummary: itemSummary.trim() || `${docType.replace(/_/g, ' ')} items`,
        subtotalIDR: subtotalNum,
        taxPct: taxPctNum,
        taxAmountIDR: taxAmount,
        pphPct: pphPctNum,
        pphAmountIDR: pphAmount,
        totalIDR: totalNet,
        total: totalNet,
        paidAmountIDR: isSettlement ? totalNet : 0,
        status: isSettlement ? 'PAID' : 'OPEN',
        notes: notes.trim(),
        createdBy: auth.currentUser?.email || 'accounting',
        createdAt: serverTimestamp(),
      });

      await postAutoJournalForTrade(
        docType,
        docNumber,
        cleanParty,
        subtotalNum,
        taxAmount,
        subtotalNum + taxAmount,
        divisionCode
      );

      setPartyName('');
      setPartyNpwp('');
      setItemSummary('');
      setSubtotalInput('');
      setNotes('');
      onNotify('success', `Created ${docNumber} (${formatIdr(totalNet)}).`);
    } catch (err: any) {
      onNotify('error', err?.message || 'Failed to save document.');
    } finally {
      setSaving(false);
    }
  };

  const handleConvertNextStage = async (sourceDoc: TradeDocumentDoc) => {
    const next = NEXT_STAGE_MAP[sourceDoc.docType];
    if (!next) return;
    try {
      const nextDocNo = `${next.prefix}-${new Date().getFullYear().toString().slice(-2)}${String(
        new Date().getMonth() + 1
      ).padStart(2, '0')}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;

      await addDoc(collection(db, 'accounting_docs'), {
        docNumber: nextDocNo,
        docType: next.nextType,
        side: sourceDoc.side,
        date: todayIsoDate(),
        dueDate: sourceDoc.dueDate || todayIsoDate(),
        partyName: sourceDoc.partyName,
        partyNpwp: sourceDoc.partyNpwp || '',
        divisionCode: sourceDoc.divisionCode,
        referenceDocNo: sourceDoc.docNumber,
        itemSummary: sourceDoc.itemSummary,
        subtotalIDR: sourceDoc.subtotalIDR,
        taxPct: sourceDoc.taxPct,
        taxAmountIDR: sourceDoc.taxAmountIDR,
        pphPct: sourceDoc.pphPct || 0,
        pphAmountIDR: sourceDoc.pphAmountIDR || 0,
        totalIDR: sourceDoc.totalIDR,
        total: sourceDoc.totalIDR,
        paidAmountIDR: 0,
        status: 'OPEN',
        notes: `Converted from ${sourceDoc.docNumber}`,
        createdBy: auth.currentUser?.email || 'accounting',
        createdAt: serverTimestamp(),
      });

      await updateDoc(doc(db, 'accounting_docs', sourceDoc.id), {
        status: 'CLOSED',
        updatedAt: serverTimestamp(),
      });

      await postAutoJournalForTrade(
        next.nextType,
        nextDocNo,
        sourceDoc.partyName,
        sourceDoc.subtotalIDR,
        sourceDoc.taxAmountIDR,
        sourceDoc.subtotalIDR + sourceDoc.taxAmountIDR,
        sourceDoc.divisionCode
      );

      onNotify('success', `Converted ${sourceDoc.docNumber} → ${nextDocNo}.`);
    } catch (err: any) {
      onNotify('error', err?.message || 'Unable to convert document.');
    }
  };

  const handleMarkInvoicePaid = async (inv: TradeDocumentDoc) => {
    try {
      await updateDoc(doc(db, 'accounting_docs', inv.id), {
        paidAmountIDR: inv.totalIDR,
        status: 'PAID',
        updatedAt: serverTimestamp(),
      });
      const settleType: TradeDocType = isAr ? 'CUSTOMER_RECEIPT' : 'VENDOR_PAYMENT';
      const settleNo = `${DOC_PREFIX_MAP[settleType]}-${Date.now().toString(36).toUpperCase().slice(-5)}`;
      await addDoc(collection(db, 'accounting_docs'), {
        docNumber: settleNo,
        docType: settleType,
        side: inv.side,
        date: todayIsoDate(),
        partyName: inv.partyName,
        divisionCode: inv.divisionCode,
        referenceDocNo: inv.docNumber,
        itemSummary: `Settlement for ${inv.docNumber}`,
        subtotalIDR: inv.totalIDR,
        taxPct: 0,
        taxAmountIDR: 0,
        totalIDR: inv.totalIDR,
        total: inv.totalIDR,
        paidAmountIDR: inv.totalIDR,
        status: 'PAID',
        createdBy: auth.currentUser?.email || 'accounting',
        createdAt: serverTimestamp(),
      });
      await postAutoJournalForTrade(
        settleType,
        settleNo,
        inv.partyName,
        inv.totalIDR,
        0,
        inv.totalIDR,
        inv.divisionCode
      );
      onNotify('success', `Marked ${inv.docNumber} PAID & recorded ${settleNo}.`);
    } catch (err: any) {
      onNotify('error', err?.message || 'Unable to record payment.');
    }
  };

  return (
    <div className="space-y-5">
      {/* Sub-module tab bar */}
      <div className="flex flex-wrap items-center gap-1 p-1 bg-[#EFECE6] rounded-xl border border-[#E5E2DA]">
        {(isAr ? AR_TABS : AP_TABS).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => (isAr ? setArTab(t.id as ArSubTab) : setApTab(t.id as ApSubTab))}
            className={cn(
              'px-3 py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap',
              activeSubTab === t.id
                ? 'bg-[#0F766E] text-white shadow-2xs'
                : 'text-slate-600 hover:text-slate-950'
            )}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Customers / Vendors Directory */}
      {activeSubTab === 'customers' || activeSubTab === 'vendors' ? (
        <div className="bg-white border border-[#EBE9E2] rounded-2xl overflow-hidden">
          <div className="px-4 py-3 border-b border-[#EBE9E2] bg-[#FAF9F6] flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-950 flex items-center gap-2">
              <Users className="h-4 w-4 text-[#0F766E]" />
              <span>
                {isAr
                  ? `Customer & Agent Receivable Directory (${partyDirectory.length})`
                  : `Vendor & Supplier Payable Directory (${partyDirectory.length})`}
              </span>
            </h3>
          </div>
          {partyDirectory.length === 0 ? (
            <p className="p-8 text-center text-xs text-slate-500">
              No {isAr ? 'customers' : 'vendors'} recorded yet. Create an invoice or order to populate automatically.
            </p>
          ) : (
            <div className="divide-y divide-[#F0EFE9]">
              <div className="hidden sm:grid sm:grid-cols-12 gap-2 px-4 py-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500 bg-slate-50">
                <div className="col-span-5">{isAr ? 'Customer / Agent' : 'Vendor / Supplier'}</div>
                <div className="col-span-2 text-right">Transactions</div>
                <div className="col-span-2 text-right">Total Volume</div>
                <div className="col-span-3 text-right">
                  {isAr ? 'Open Receivable (AR)' : 'Open Payable (AP)'}
                </div>
              </div>
              {partyDirectory.slice(0, 40).map((p) => (
                <div key={p.name} className="grid grid-cols-1 sm:grid-cols-12 gap-2 px-4 py-3 items-center text-sm">
                  <div className="sm:col-span-5 min-w-0">
                    <p className="font-semibold text-slate-950 truncate">{p.name}</p>
                    {p.npwp && <p className="text-[11px] font-mono text-slate-500">NPWP: {p.npwp}</p>}
                  </div>
                  <div className="sm:col-span-2 sm:text-right text-xs font-semibold text-slate-600 tabular-nums">
                    {p.docCount} docs
                  </div>
                  <div className="sm:col-span-2 sm:text-right font-semibold text-slate-900 tabular-nums">
                    {formatIdr(p.totalIDR)}
                  </div>
                  <div className="sm:col-span-3 sm:text-right font-bold tabular-nums text-[#0F766E]">
                    {formatIdr(p.openBalanceIDR)}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Create Trade Document Form */}
          <form onSubmit={handleCreateDoc} className="lg:col-span-5 bg-white border border-[#EBE9E2] rounded-2xl p-5 space-y-3 h-fit">
            <h3 className="text-sm font-bold text-slate-950 flex items-center gap-2">
              <Plus className="h-4 w-4 text-[#0F766E]" />
              <span>
                New {(isAr ? AR_TABS : AP_TABS).find((t) => t.id === activeSubTab)?.label}
              </span>
            </h3>

            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-700">Date</label>
                <input
                  type="date"
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm tabular-nums outline-none focus:border-[#0F766E]"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-700">Due Date</label>
                <input
                  type="date"
                  value={dueDate}
                  onChange={(e) => setDueDate(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm tabular-nums outline-none focus:border-[#0F766E]"
                />
              </div>
            </div>

            <input
              required
              type="text"
              value={partyName}
              onChange={(e) => setPartyName(e.target.value)}
              placeholder={isAr ? 'Customer / Travel Agent Name *' : 'Vendor / Supplier Name *'}
              className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm outline-none focus:border-[#0F766E] focus:bg-white"
            />

            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                value={partyNpwp}
                onChange={(e) => setPartyNpwp(e.target.value)}
                placeholder="NPWP (Optional)"
                className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-mono outline-none focus:border-[#0F766E]"
              />
              <select
                value={divisionCode}
                onChange={(e) => setDivisionCode(e.target.value as any)}
                className="rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs font-semibold outline-none cursor-pointer"
              >
                <option value="04">Div 04 · Tour / Package</option>
                <option value="03">Div 03 · Watersport</option>
                <option value="01">Div 01 · Boat</option>
                <option value="02">Div 02 · F&amp;B</option>
                <option value="00">Div 00 · HQ / General</option>
              </select>
            </div>

            <input
              type="text"
              value={itemSummary}
              onChange={(e) => setItemSummary(e.target.value)}
              placeholder="Line items / service description..."
              className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm outline-none focus:border-[#0F766E] focus:bg-white"
            />

            <div className="grid grid-cols-3 gap-2">
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-700">Subtotal (IDR)</label>
                <input
                  required
                  type="number"
                  min={1}
                  value={subtotalInput}
                  onChange={(e) => setSubtotalInput(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-bold tabular-nums outline-none focus:border-[#0F766E]"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-700">PPN (%)</label>
                <input
                  type="number"
                  min={0}
                  max={25}
                  value={taxPctInput}
                  onChange={(e) => setTaxPctInput(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm tabular-nums outline-none focus:border-[#0F766E]"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-700">PPh (%)</label>
                <input
                  type="number"
                  min={0}
                  max={25}
                  step="0.5"
                  value={pphPctInput}
                  onChange={(e) => setPphPctInput(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm tabular-nums outline-none focus:border-[#0F766E]"
                />
              </div>
            </div>

            <div className="rounded-xl bg-[#FAF9F6] border border-[#EBE9E2] p-3 text-xs space-y-1 tabular-nums">
              <div className="flex justify-between text-slate-600">
                <span>PPN ({taxPctNum}%)</span>
                <span>{formatIdr(taxAmount)}</span>
              </div>
              {pphAmount > 0 && (
                <div className="flex justify-between text-amber-700">
                  <span>Withholding PPh ({pphPctNum}%)</span>
                  <span>-{formatIdr(pphAmount)}</span>
                </div>
              )}
              <div className="flex justify-between font-bold text-slate-950 text-sm pt-1 border-t border-slate-200">
                <span>Net Total</span>
                <span className="text-[#0F766E]">{formatIdr(totalNet)}</span>
              </div>
            </div>

            <button
              type="submit"
              disabled={saving}
              className="w-full py-2.5 rounded-xl bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-50 text-white text-xs font-semibold cursor-pointer inline-flex items-center justify-center gap-2"
            >
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>Save Document</span>
            </button>
          </form>

          {/* Document Listing */}
          <div className="lg:col-span-7 bg-white border border-[#EBE9E2] rounded-2xl overflow-hidden">
            <div className="px-4 py-3 border-b border-[#EBE9E2] bg-[#FAF9F6] flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-950 flex items-center gap-2">
                <FileText className="h-4 w-4 text-[#0F766E]" />
                <span>
                  {(isAr ? AR_TABS : AP_TABS).find((t) => t.id === activeSubTab)?.label} ({filteredDocs.length})
                </span>
              </h3>
            </div>

            {filteredDocs.length === 0 ? (
              <p className="p-8 text-center text-xs text-slate-500">
                No documents in this stage yet. Create one using the form or convert from the previous stage.
              </p>
            ) : (
              <div className="divide-y divide-[#F0EFE9]">
                {filteredDocs.map((d) => {
                  const nextStage = NEXT_STAGE_MAP[d.docType];
                  const canSettle =
                    (d.docType === 'SALES_INVOICE' || d.docType === 'PURCHASE_INVOICE') &&
                    d.status !== 'PAID';
                  return (
                    <div key={d.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs font-bold text-[#0F766E]">{d.docNumber}</span>
                          <span className="text-xs text-slate-400">·</span>
                          <span className="text-sm font-semibold text-slate-950 truncate">{d.partyName}</span>
                        </div>
                        <p className="text-xs text-slate-500 truncate mt-0.5">
                          {d.date} · Div {d.divisionCode} · {d.itemSummary}
                          {d.referenceDocNo ? ` · Ref ${d.referenceDocNo}` : ''}
                        </p>
                      </div>

                      <div className="flex items-center gap-2.5 shrink-0">
                        <div className="text-right tabular-nums">
                          <p className="text-sm font-bold text-slate-950">{formatIdr(d.totalIDR)}</p>
                          <p
                            className={cn(
                              'text-[11px] font-semibold',
                              d.status === 'PAID' || d.status === 'CLOSED'
                                ? 'text-emerald-700'
                                : 'text-amber-700'
                            )}
                          >
                            {d.status}
                          </p>
                        </div>

                        {nextStage && d.status !== 'CLOSED' && (
                          <button
                            type="button"
                            onClick={() => handleConvertNextStage(d)}
                            className="px-2.5 py-1.5 rounded-lg border border-[#99F6E4] bg-[#F0FDFA] hover:bg-[#CCFBF1] text-[11px] font-semibold text-[#115E59] cursor-pointer whitespace-nowrap inline-flex items-center gap-1"
                          >
                            <span>{nextStage.label}</span>
                            <ArrowRight className="h-3 w-3" />
                          </button>
                        )}

                        {canSettle && (
                          <button
                            type="button"
                            onClick={() => handleMarkInvoicePaid(d)}
                            className="px-3 py-1.5 rounded-lg bg-[#0F766E] hover:bg-[#115E59] text-white text-[11px] font-semibold cursor-pointer whitespace-nowrap inline-flex items-center gap-1"
                          >
                            <Receipt className="h-3 w-3" />
                            <span>{isAr ? 'Receive Payment' : 'Pay Vendor'}</span>
                          </button>
                        )}

                        {onDeleteRecord && (
                          <button
                            type="button"
                            onClick={() =>
                              onDeleteRecord(
                                'accounting_docs',
                                d.id,
                                `${d.docNumber} — ${d.partyName}`
                              )
                            }
                            title={canDirectDelete ? 'Delete Document' : 'Request Manager Delete Approval'}
                            className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
