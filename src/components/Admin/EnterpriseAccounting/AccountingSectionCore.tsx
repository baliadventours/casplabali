import React, { useMemo, useState } from 'react';
import {
  addDoc,
  collection,
  doc,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import {
  AlertTriangle,
  ArrowLeftRight,
  ArrowRight,
  BookOpen,
  CalendarClock,
  CheckCircle2,
  Coins,
  FilePlus2,
  Landmark,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  Scale,
  Trash2,
  TrendingUp,
  Unlock,
} from 'lucide-react';
import { auth, db } from '../../../lib/firebase';
import { cn } from '../../../lib/utils';
import {
  AccountingBudgetDoc,
  AccountingSettingsDoc,
  CashBankVoucherDoc,
  CoaAccountCategory,
  CoaAccountDoc,
  CurrencyRateDoc,
  currentMonthKey,
  formatIdr,
  JournalLineItem,
  JournalVoucherDoc,
  TaxRecordDoc,
  todayIsoDate,
  TradeDocumentDoc,
} from './accountingSchema';

import type { ItemizedRevenueBreakdownRow } from './EnterpriseAccountingHub';

export interface CoreSectionProps {
  section: 'acc-dashboard' | 'acc-gl' | 'acc-cashbank';
  coaAccounts: CoaAccountDoc[];
  accountBalances: Record<string, number>;
  journals: JournalVoucherDoc[];
  currencies: CurrencyRateDoc[];
  budgets: AccountingBudgetDoc[];
  cashBankVouchers: CashBankVoucherDoc[];
  tradeDocs: TradeDocumentDoc[];
  taxRecords: TaxRecordDoc[];
  settings: AccountingSettingsDoc;
  financialTotals: {
    cashAndBankIDR: number;
    arBalanceIDR: number;
    apBalanceIDR: number;
    inventoryIDR: number;
    fixedAssetsNetIDR: number;
    totalAssetsIDR: number;
    totalLiabilitiesIDR: number;
    totalEquityIDR: number;
    revenueIDR: number;
    cogsIDR: number;
    expensesIDR: number;
    grossProfitIDR: number;
    netProfitIDR: number;
    nfcLiabilityIDR: number;
  };
  itemizedRevenueRows?: ItemizedRevenueBreakdownRow[];
  canDirectDelete?: boolean;
  onDeleteRecord?: (targetCollection: string, targetId: string, targetLabel: string) => void;
  onNotify: (type: 'success' | 'error', text: string) => void;
  onNavigateSection: (sec: any) => void;
}

export default function AccountingSectionCore({
  section,
  coaAccounts,
  accountBalances,
  journals,
  currencies,
  budgets,
  cashBankVouchers,
  tradeDocs,
  taxRecords,
  settings,
  financialTotals,
  itemizedRevenueRows = [],
  canDirectDelete = false,
  onDeleteRecord,
  onNotify,
  onNavigateSection,
}: CoreSectionProps) {
  // Sub-tabs per section
  const [dashTab, setDashTab] = useState<'summary' | 'reminders' | 'ratios'>('summary');
  const [glTab, setGlTab] = useState<'coa' | 'journal' | 'currencies' | 'budgeting' | 'period-end'>('coa');
  const [cbTab, setCbTab] = useState<'deposit' | 'payment' | 'transfer' | 'reconcile'>('deposit');

  // --- GL: Add Account State ---
  const [newCoaCode, setNewCoaCode] = useState('');
  const [newCoaName, setNewCoaName] = useState('');
  const [newCoaCat, setNewCoaCat] = useState<CoaAccountCategory>('EXPENSE');
  const [newCoaSub, setNewCoaSub] = useState('Operating Expense');
  const [newCoaDiv, setNewCoaDiv] = useState<'00' | '01' | '02' | '03' | '04'>('00');
  const [newCoaOpening, setNewCoaOpening] = useState('0');
  const [savingCoa, setSavingCoa] = useState(false);

  // --- GL: Journal Voucher State ---
  const [jvDate, setJvDate] = useState(todayIsoDate());
  const [jvRef, setJvRef] = useState('');
  const [jvDesc, setJvDesc] = useState('');
  const [jvLines, setJvLines] = useState<JournalLineItem[]>([
    { accountCode: '6-00-01', accountName: 'Beban Gaji & Tunjangan Karyawan', divisionCode: '00', debit: 0, credit: 0 },
    { accountCode: '1-00-02', accountName: 'Bank BCA Operasional', divisionCode: '00', debit: 0, credit: 0 },
  ]);
  const [savingJv, setSavingJv] = useState(false);

  // --- GL: Currency State ---
  const [curCode, setCurCode] = useState('GBP');
  const [curName, setCurName] = useState('British Pound');
  const [curSymbol, setCurSymbol] = useState('£');
  const [curRate, setCurRate] = useState('20150');
  const [savingCur, setSavingCur] = useState(false);

  // --- GL: Budget State ---
  const [budPeriod, setBudPeriod] = useState(currentMonthKey());
  const [budAccountCode, setBudAccountCode] = useState('4-04-01');
  const [budAmount, setBudAmount] = useState('150000000');
  const [budNotes, setBudNotes] = useState('');
  const [savingBud, setSavingBud] = useState(false);

  // --- GL: Period End State ---
  const [periodToClose, setPeriodToClose] = useState(currentMonthKey());
  const [closingPeriod, setClosingPeriod] = useState(false);

  // --- Cash & Bank Form State ---
  const [cbDate, setCbDate] = useState(todayIsoDate());
  const [cbBankCode, setCbBankCode] = useState('1-00-02');
  const [cbCounterAccount, setCbCounterAccount] = useState('4-04-01');
  const [cbTransferToCode, setCbTransferToCode] = useState('1-00-01');
  const [cbParty, setCbParty] = useState('');
  const [cbAmount, setCbAmount] = useState('');
  const [cbRef, setCbRef] = useState('');
  const [cbMemo, setCbMemo] = useState('');
  const [savingCb, setSavingCb] = useState(false);

  // --- Bank Reconciliation State ---
  const [reconAccountCode, setReconAccountCode] = useState('1-00-02');
  const [statementEndingBalance, setStatementEndingBalance] = useState('');

  const cashBankAccounts = useMemo(
    () => coaAccounts.filter((a) => a.subCategory === 'Cash & Bank' || a.code.startsWith('1-00-01') || a.code.startsWith('1-00-02') || a.code.startsWith('1-00-03')),
    [coaAccounts]
  );

  // Quick Financial Ratios
  const ratios = useMemo(() => {
    const currentAssets =
      financialTotals.cashAndBankIDR + financialTotals.arBalanceIDR + financialTotals.inventoryIDR;
    const currentLiabilities = Math.max(1, financialTotals.totalLiabilitiesIDR);
    const currentRatio = currentAssets / currentLiabilities;
    const cashRatio = financialTotals.cashAndBankIDR / currentLiabilities;
    const grossMarginPct =
      financialTotals.revenueIDR > 0
        ? (financialTotals.grossProfitIDR / financialTotals.revenueIDR) * 100
        : 0;
    const netMarginPct =
      financialTotals.revenueIDR > 0
        ? (financialTotals.netProfitIDR / financialTotals.revenueIDR) * 100
        : 0;
    const opexRatioPct =
      financialTotals.revenueIDR > 0
        ? (financialTotals.expensesIDR / financialTotals.revenueIDR) * 100
        : 0;
    const debtToEquity =
      financialTotals.totalEquityIDR > 0
        ? financialTotals.totalLiabilitiesIDR / financialTotals.totalEquityIDR
        : 0;

    return [
      {
        label: 'Current Ratio',
        value: `${currentRatio.toFixed(2)}x`,
        benchmark: 'Target ≥ 1.50x',
        healthy: currentRatio >= 1.5,
        formula: 'Current Assets / Current Liabilities',
      },
      {
        label: 'Cash Ratio',
        value: `${cashRatio.toFixed(2)}x`,
        benchmark: 'Target ≥ 0.80x',
        healthy: cashRatio >= 0.8,
        formula: 'Cash & Bank / Current Liabilities',
      },
      {
        label: 'Gross Profit Margin',
        value: `${grossMarginPct.toFixed(1)}%`,
        benchmark: 'Target ≥ 45%',
        healthy: grossMarginPct >= 45,
        formula: '(Revenue − COGS) / Revenue',
      },
      {
        label: 'Net Profit Margin',
        value: `${netMarginPct.toFixed(1)}%`,
        benchmark: 'Target ≥ 18%',
        healthy: netMarginPct >= 18,
        formula: 'Net Profit / Revenue',
      },
      {
        label: 'Operating Expense Ratio',
        value: `${opexRatioPct.toFixed(1)}%`,
        benchmark: 'Target ≤ 35%',
        healthy: opexRatioPct <= 35,
        formula: 'Operating Expenses / Revenue',
      },
      {
        label: 'Debt-to-Equity Ratio',
        value: `${debtToEquity.toFixed(2)}x`,
        benchmark: 'Target ≤ 1.00x',
        healthy: debtToEquity <= 1,
        formula: 'Total Liabilities / Total Equity',
      },
    ];
  }, [financialTotals]);

  // Reminders derived from live open invoices, bills, tax filings, and period lock
  const reminders = useMemo(() => {
    const items: Array<{
      id: string;
      severity: 'high' | 'medium' | 'info';
      title: string;
      detail: string;
      actionLabel: string;
      targetSection: string;
    }> = [];

    const openAr = tradeDocs.filter((d) => d.docType === 'SALES_INVOICE' && d.status !== 'PAID' && d.status !== 'CANCELLED');
    if (openAr.length > 0) {
      const openArTotal = openAr.reduce((s, d) => s + Math.max(0, d.totalIDR - d.paidAmountIDR), 0);
      items.push({
        id: 'rem-ar',
        severity: 'high',
        title: `${openAr.length} Open Sales Invoices (AR)`,
        detail: `${formatIdr(openArTotal)} awaiting customer/agent receipt settlement.`,
        actionLabel: 'Open Sales & AR',
        targetSection: 'acc-sales-ar',
      });
    }

    const openAp = tradeDocs.filter((d) => d.docType === 'PURCHASE_INVOICE' && d.status !== 'PAID' && d.status !== 'CANCELLED');
    if (openAp.length > 0) {
      const openApTotal = openAp.reduce((s, d) => s + Math.max(0, d.totalIDR - d.paidAmountIDR), 0);
      items.push({
        id: 'rem-ap',
        severity: 'medium',
        title: `${openAp.length} Unpaid Vendor Invoices (AP)`,
        detail: `${formatIdr(openApTotal)} scheduled for vendor payment disbursement.`,
        actionLabel: 'Open Purchases & AP',
        targetSection: 'acc-purchases-ap',
      });
    }

    const unfiledTax = taxRecords.filter((t) => t.status === 'DRAFT' || t.status === 'APPROVED');
    items.push({
      id: 'rem-tax',
      severity: unfiledTax.length > 0 ? 'high' : 'info',
      title: `SPT Masa PPN & PPh Filing (${currentMonthKey()})`,
      detail:
        unfiledTax.length > 0
          ? `${unfiledTax.length} draft/approved e-Faktur & PPh withholding records pending monthly SPT submission (due 20th / end of next month).`
          : 'Review PPN Keluaran 11% vs PPN Masukan 11% and PPh 23 withholdings before monthly DJP filing.',
      actionLabel: 'Open Indonesian Tax',
      targetSection: 'acc-tax',
    });

    const unreconciledCount = cashBankVouchers.filter((v) => !v.reconciled).length;
    if (unreconciledCount > 0) {
      items.push({
        id: 'rem-recon',
        severity: 'medium',
        title: `${unreconciledCount} Unreconciled Cash & Bank Entries`,
        detail: 'Match ledger deposits, payments, and transfers against your BCA/Mandiri statement.',
        actionLabel: 'Reconcile Bank',
        targetSection: 'acc-cashbank',
      });
    }

    items.push({
      id: 'rem-period',
      severity: 'info',
      title: `Period Lock Active Through ${settings.lockedThroughPeriod || 'Not set'}`,
      detail: 'Run monthly depreciation and lock completed fiscal periods to prevent backdated changes.',
      actionLabel: 'Open Period End',
      targetSection: 'acc-gl',
    });

    return items;
  }, [tradeDocs, taxRecords, cashBankVouchers, settings.lockedThroughPeriod]);

  // --- Handlers ---
  const handleAddCoaAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    const code = newCoaCode.trim();
    const name = newCoaName.trim();
    if (!code || !name) {
      onNotify('error', 'Account code and name are required.');
      return;
    }
    setSavingCoa(true);
    try {
      const id = `coa_${code.replace(/[^a-zA-Z0-9]+/g, '_').toLowerCase()}`;
      await setDoc(
        doc(db, 'accounting_coa', id),
        {
          code,
          name,
          category: newCoaCat,
          subCategory: newCoaSub.trim() || newCoaCat,
          divisionCode: newCoaDiv,
          openingBalanceIDR: Number(newCoaOpening) || 0,
          isActive: true,
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
      setNewCoaCode('');
      setNewCoaName('');
      setNewCoaOpening('0');
      onNotify('success', `Saved COA account ${code} · ${name}.`);
    } catch (err: any) {
      onNotify('error', err?.message || 'Failed to save COA account.');
    } finally {
      setSavingCoa(false);
    }
  };

  const jvTotalDebit = useMemo(
    () => jvLines.reduce((s, l) => s + Math.max(0, Number(l.debit) || 0), 0),
    [jvLines]
  );
  const jvTotalCredit = useMemo(
    () => jvLines.reduce((s, l) => s + Math.max(0, Number(l.credit) || 0), 0),
    [jvLines]
  );
  const jvBalanced = jvTotalDebit > 0 && Math.abs(jvTotalDebit - jvTotalCredit) < 1;

  const handlePostJournalVoucher = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!jvBalanced) {
      onNotify('error', 'Journal Voucher must be balanced (Total Debit must equal Total Credit > 0).');
      return;
    }
    if (!jvDesc.trim()) {
      onNotify('error', 'Enter a journal description.');
      return;
    }
    setSavingJv(true);
    try {
      const voucherNo = `JV-${new Date().getFullYear()}-${String(journals.length + 1).padStart(4, '0')}`;
      await addDoc(collection(db, 'accounting_journals'), {
        voucherNo,
        date: jvDate,
        reference: jvRef.trim() || voucherNo,
        description: jvDesc.trim(),
        sourceModule: 'MANUAL_JV',
        lines: jvLines.map((l) => {
          const matched = coaAccounts.find((a) => a.code === l.accountCode);
          return {
            accountCode: l.accountCode,
            accountName: matched?.name || l.accountName,
            divisionCode: l.divisionCode || '00',
            debit: Math.max(0, Number(l.debit) || 0),
            credit: Math.max(0, Number(l.credit) || 0),
          };
        }),
        totalDebit: jvTotalDebit,
        totalCredit: jvTotalCredit,
        status: 'POSTED',
        createdBy: auth.currentUser?.email || 'accounting',
        createdAt: serverTimestamp(),
      });
      setJvRef('');
      setJvDesc('');
      setJvLines([
        { accountCode: '6-00-01', accountName: 'Beban Gaji & Tunjangan Karyawan', divisionCode: '00', debit: 0, credit: 0 },
        { accountCode: '1-00-02', accountName: 'Bank BCA Operasional', divisionCode: '00', debit: 0, credit: 0 },
      ]);
      onNotify('success', `Posted Journal Voucher ${voucherNo} (${formatIdr(jvTotalDebit)}).`);
    } catch (err: any) {
      onNotify('error', err?.message || 'Failed to post Journal Voucher.');
    } finally {
      setSavingJv(false);
    }
  };

  const handleSaveCurrency = async (e: React.FormEvent) => {
    e.preventDefault();
    const code = curCode.trim().toUpperCase();
    const rate = Number(curRate) || 0;
    if (!code || rate <= 0) {
      onNotify('error', 'Enter a valid currency code and positive IDR exchange rate.');
      return;
    }
    setSavingCur(true);
    try {
      await setDoc(
        doc(db, 'accounting_currencies', `cur_${code.toLowerCase()}`),
        {
          code,
          name: curName.trim() || code,
          symbol: curSymbol.trim() || code,
          rateToIDR: rate,
          updatedAt: todayIsoDate(),
          savedAt: serverTimestamp(),
        },
        { merge: true }
      );
      onNotify('success', `Updated exchange rate: 1 ${code} = ${formatIdr(rate)}.`);
    } catch (err: any) {
      onNotify('error', err?.message || 'Failed to save currency.');
    } finally {
      setSavingCur(false);
    }
  };

  const handleSaveBudget = async (e: React.FormEvent) => {
    e.preventDefault();
    const amt = Math.max(0, Number(budAmount) || 0);
    const acc = coaAccounts.find((a) => a.code === budAccountCode);
    if (!acc || amt <= 0) {
      onNotify('error', 'Select an account and positive budget amount.');
      return;
    }
    setSavingBud(true);
    try {
      const id = `bud_${budPeriod}_${acc.code.replace(/[^a-zA-Z0-9]+/g, '_')}`;
      await setDoc(
        doc(db, 'accounting_budgets', id),
        {
          period: budPeriod,
          accountCode: acc.code,
          accountName: acc.name,
          divisionCode: acc.divisionCode,
          budgetAmountIDR: amt,
          notes: budNotes.trim(),
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
      setBudNotes('');
      onNotify('success', `Saved ${budPeriod} budget for ${acc.name} (${formatIdr(amt)}).`);
    } catch (err: any) {
      onNotify('error', err?.message || 'Failed to save budget.');
    } finally {
      setSavingBud(false);
    }
  };

  const handleLockPeriodEnd = async () => {
    setClosingPeriod(true);
    try {
      await setDoc(
        doc(db, 'accounting_settings', 'primary'),
        {
          ...settings,
          lockedThroughPeriod: periodToClose,
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
      onNotify('success', `Accounting Period End closed & locked through ${periodToClose}.`);
    } catch (err: any) {
      onNotify('error', err?.message || 'Unable to lock period.');
    } finally {
      setClosingPeriod(false);
    }
  };

  const handlePostCashBank = async (e: React.FormEvent) => {
    e.preventDefault();
    const amt = Math.max(0, Number(cbAmount) || 0);
    if (amt <= 0) {
      onNotify('error', 'Enter a valid amount in IDR.');
      return;
    }

    const voucherType =
      cbTab === 'deposit'
        ? 'OTHER_DEPOSIT'
        : cbTab === 'payment'
        ? 'OTHER_PAYMENT'
        : 'TRANSFER';

    const bankAcc = coaAccounts.find((a) => a.code === cbBankCode);
    const otherAcc = coaAccounts.find(
      (a) => a.code === (voucherType === 'TRANSFER' ? cbTransferToCode : cbCounterAccount)
    );
    if (!bankAcc || !otherAcc) {
      onNotify('error', 'Select valid source and destination accounts.');
      return;
    }
    if (voucherType === 'TRANSFER' && bankAcc.code === otherAcc.code) {
      onNotify('error', 'Source and destination bank accounts must be different.');
      return;
    }

    setSavingCb(true);
    try {
      const prefix =
        voucherType === 'OTHER_DEPOSIT' ? 'DEP' : voucherType === 'OTHER_PAYMENT' ? 'PAY' : 'TRF';
      const voucherNo = `${prefix}-${Date.now().toString(36).toUpperCase().slice(-5)}`;

      const fromAcc = voucherType === 'OTHER_DEPOSIT' ? otherAcc : bankAcc;
      const toAcc = voucherType === 'OTHER_DEPOSIT' ? bankAcc : otherAcc;

      await addDoc(collection(db, 'accounting_vouchers'), {
        voucherNo,
        voucherType,
        date: cbDate,
        fromAccountCode: fromAcc.code,
        fromAccountName: fromAcc.name,
        toAccountCode: toAcc.code,
        toAccountName: toAcc.name,
        counterparty: cbParty.trim() || (voucherType === 'TRANSFER' ? 'Internal Transfer' : 'Counterparty'),
        amountIDR: amt,
        paymentRef: cbRef.trim() || voucherNo,
        memo: cbMemo.trim() || `${voucherType.replace('_', ' ')} ${voucherNo}`,
        reconciled: false,
        createdBy: auth.currentUser?.email || 'accounting',
        createdAt: serverTimestamp(),
      });

      // Post balanced double-entry journal automatically
      const lines: JournalLineItem[] = [
        {
          accountCode: toAcc.code,
          accountName: toAcc.name,
          divisionCode: toAcc.divisionCode,
          debit: amt,
          credit: 0,
        },
        {
          accountCode: fromAcc.code,
          accountName: fromAcc.name,
          divisionCode: fromAcc.divisionCode,
          debit: 0,
          credit: amt,
        },
      ];

      await addDoc(collection(db, 'accounting_journals'), {
        voucherNo: `JV-${voucherNo}`,
        date: cbDate,
        reference: voucherNo,
        description: `${voucherType.replace('_', ' ')}: ${cbMemo.trim() || cbParty.trim() || voucherNo}`,
        sourceModule: 'CASH_BANK',
        lines,
        totalDebit: amt,
        totalCredit: amt,
        status: 'POSTED',
        createdBy: auth.currentUser?.email || 'accounting',
        createdAt: serverTimestamp(),
      });

      setCbAmount('');
      setCbParty('');
      setCbRef('');
      setCbMemo('');
      onNotify('success', `Recorded ${voucherNo} (${formatIdr(amt)}) & posted journal.`);
    } catch (err: any) {
      onNotify('error', err?.message || 'Failed to save Cash & Bank voucher.');
    } finally {
      setSavingCb(false);
    }
  };

  const handleToggleReconciled = async (v: CashBankVoucherDoc) => {
    try {
      await updateDoc(doc(db, 'accounting_vouchers', v.id), {
        reconciled: !v.reconciled,
        reconciledDate: !v.reconciled ? todayIsoDate() : '',
      });
    } catch (err: any) {
      onNotify('error', err?.message || 'Unable to update reconciliation status.');
    }
  };

  // ===========================================================================
  // SECTION 1: DASHBOARD (Financial Summary · Reminders · Quick Financial Ratios)
  // ===========================================================================
  if (section === 'acc-dashboard') {
    return (
      <div className="space-y-5">
        <div className="inline-flex items-center gap-1 p-1 bg-[#EFECE6] rounded-xl border border-[#E5E2DA]">
          {(
            [
              { id: 'summary', label: 'Financial Summary' },
              { id: 'reminders', label: `Reminders (${reminders.length})` },
              { id: 'ratios', label: 'Quick Financial Ratios' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setDashTab(t.id)}
              className={cn(
                'px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap',
                dashTab === t.id
                  ? 'bg-[#0F766E] text-white shadow-2xs'
                  : 'text-slate-600 hover:text-slate-950'
              )}
            >
              {t.label}
            </button>
          ))}
        </div>

        {dashTab === 'summary' && (
          <div className="space-y-5">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="bg-white border border-[#EBE9E2] rounded-xl p-4">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  Cash &amp; Bank Balance
                </p>
                <p className="text-xl sm:text-2xl font-bold text-[#0F766E] tabular-nums mt-1">
                  {formatIdr(financialTotals.cashAndBankIDR)}
                </p>
                <p className="text-xs text-slate-500 mt-0.5">Kas + BCA + Mandiri</p>
              </div>
              <div className="bg-white border border-[#EBE9E2] rounded-xl p-4">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  Total Revenue (YTD)
                </p>
                <p className="text-xl sm:text-2xl font-bold text-slate-950 tabular-nums mt-1">
                  {formatIdr(financialTotals.revenueIDR)}
                </p>
                <p className="text-xs text-slate-500 mt-0.5">
                  Gross Profit: {formatIdr(financialTotals.grossProfitIDR)}
                </p>
              </div>
              <div className="bg-white border border-[#EBE9E2] rounded-xl p-4">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  Net Profit (Laba Bersih)
                </p>
                <p
                  className={cn(
                    'text-xl sm:text-2xl font-bold tabular-nums mt-1',
                    financialTotals.netProfitIDR >= 0 ? 'text-emerald-700' : 'text-red-600'
                  )}
                >
                  {formatIdr(financialTotals.netProfitIDR)}
                </p>
                <p className="text-xs text-slate-500 mt-0.5">
                  After COGS &amp; Operating Expenses
                </p>
              </div>
              <div className="bg-white border border-[#EBE9E2] rounded-xl p-4">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  AR vs AP Position
                </p>
                <p className="text-xl sm:text-2xl font-bold text-slate-950 tabular-nums mt-1">
                  {formatIdr(financialTotals.arBalanceIDR)}
                </p>
                <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                  AP Payable: {formatIdr(financialTotals.apBalanceIDR)}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              {/* Balance Sheet Snapshot */}
              <div className="bg-white border border-[#EBE9E2] rounded-2xl p-5 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-bold text-slate-950">Balance Sheet Snapshot</h3>
                  <button
                    type="button"
                    onClick={() => onNavigateSection('acc-reports')}
                    className="text-xs font-semibold text-[#0F766E] hover:underline inline-flex items-center gap-1 cursor-pointer"
                  >
                    <span>Full Statements</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                </div>
                <div className="divide-y divide-[#F0EFE9] text-sm">
                  {[
                    { label: 'Total Assets (Aset)', val: financialTotals.totalAssetsIDR, bold: true },
                    { label: '  Cash & Bank', val: financialTotals.cashAndBankIDR },
                    { label: '  Accounts Receivable', val: financialTotals.arBalanceIDR },
                    { label: '  Inventory & Stock', val: financialTotals.inventoryIDR },
                    { label: '  Fixed Assets (Net)', val: financialTotals.fixedAssetsNetIDR },
                    { label: 'Total Liabilities (Liabilitas)', val: financialTotals.totalLiabilitiesIDR, bold: true },
                    { label: '  NFC Guest Point Deposit Liability', val: financialTotals.nfcLiabilityIDR },
                    { label: 'Total Equity (Ekuitas)', val: financialTotals.totalEquityIDR, bold: true },
                  ].map((row) => (
                    <div key={row.label} className="py-2 flex items-center justify-between gap-2">
                      <span className={row.bold ? 'font-bold text-slate-950' : 'text-slate-600 pl-3 text-xs'}>
                        {row.label}
                      </span>
                      <span className={cn('tabular-nums', row.bold ? 'font-bold text-slate-950' : 'text-xs font-semibold text-slate-700')}>
                        {formatIdr(row.val)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Recent Journal Activity */}
              <div className="bg-white border border-[#EBE9E2] rounded-2xl p-5 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-bold text-slate-950">Recent Journal Vouchers</h3>
                  <button
                    type="button"
                    onClick={() => onNavigateSection('acc-gl')}
                    className="text-xs font-semibold text-[#0F766E] hover:underline inline-flex items-center gap-1 cursor-pointer"
                  >
                    <span>General Ledger</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                </div>
                {journals.length === 0 ? (
                  <p className="text-xs text-slate-500 py-8 text-center">
                    No journal entries posted yet. Post a Journal Voucher or Cash/Bank entry to start the ledger.
                  </p>
                ) : (
                  <div className="divide-y divide-[#F0EFE9]">
                    {journals.slice(0, 6).map((j) => (
                      <div key={j.id} className="py-2.5 flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-xs font-bold text-slate-950 truncate">
                            {j.voucherNo} · {j.description}
                          </p>
                          <p className="text-[11px] text-slate-500 tabular-nums">
                            {j.date} · {j.sourceModule}
                          </p>
                        </div>
                        <span className="text-xs font-bold text-[#0F766E] tabular-nums shrink-0">
                          {formatIdr(j.totalDebit)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Itemized Revenue by Division & Package Components */}
            <div className="bg-white border border-[#EBE9E2] rounded-2xl p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-950">
                    Itemized Revenue Allocation (Packages &amp; Single Services)
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Every multi-item package splits automatically into Boat, F&amp;B, Watersport, and Tour COA accounts by each item&apos;s price.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigateSection('acc-reports')}
                  className="text-xs font-semibold text-[#0F766E] hover:underline inline-flex items-center gap-1 cursor-pointer"
                >
                  <span>Division Reports</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>

              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                {[
                  { code: '4-01-01', label: 'Div 01 · Boat' },
                  { code: '4-02-01', label: 'Div 02 · F&B / Restaurant' },
                  { code: '4-03-01', label: 'Div 03 · Watersport' },
                  { code: '4-04-01', label: 'Div 04 · Tour' },
                ].map((d) => (
                  <div key={d.code} className="rounded-xl border border-[#EBE9E2] bg-[#FAF9F6] px-3.5 py-2.5">
                    <p className="text-[11px] font-medium text-slate-500 truncate">{d.label}</p>
                    <p className="text-sm font-bold text-slate-950 tabular-nums mt-0.5">
                      {formatIdr(Math.max(0, accountBalances[d.code] || 0))}
                    </p>
                    <p className="text-[10px] font-mono text-slate-400">{d.code}</p>
                  </div>
                ))}
              </div>

              {itemizedRevenueRows.length === 0 ? (
                <p className="text-xs text-slate-400 py-4 text-center">
                  No itemized booking revenue recorded yet.
                </p>
              ) : (
                <div className="divide-y divide-[#F0EFE9]">
                  {itemizedRevenueRows.slice(0, 10).map((row) => (
                    <div key={row.key} className="py-2.5 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-slate-950 truncate">{row.label}</p>
                        <p className="text-[11px] text-slate-500 truncate tabular-nums">
                          <span className="font-mono text-[#0F766E]">{row.accountCode}</span> · Div {row.divisionCode} · {row.totalQty}x across {row.bookingCount} booking{row.bookingCount > 1 ? 's' : ''}
                          {row.packages.length > 0 ? ` · From: ${row.packages.join(', ')}` : ''}
                        </p>
                      </div>
                      <span className="text-xs font-bold text-slate-950 tabular-nums shrink-0">
                        {formatIdr(row.totalAllocatedIDR)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {dashTab === 'reminders' && (
          <div className="bg-white border border-[#EBE9E2] rounded-2xl divide-y divide-[#F0EFE9]">
            {reminders.map((r) => (
              <div key={r.id} className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-start gap-3">
                  <div
                    className={cn(
                      'h-9 w-9 rounded-xl border flex items-center justify-center shrink-0 mt-0.5',
                      r.severity === 'high'
                        ? 'bg-red-50 border-red-200 text-red-600'
                        : r.severity === 'medium'
                        ? 'bg-amber-50 border-amber-200 text-amber-700'
                        : 'bg-[#F0FDFA] border-[#99F6E4] text-[#0F766E]'
                    )}
                  >
                    {r.severity === 'high' ? (
                      <AlertTriangle className="h-4 w-4" />
                    ) : (
                      <CalendarClock className="h-4 w-4" />
                    )}
                  </div>
                  <div>
                    <p className="text-sm font-bold text-slate-950">{r.title}</p>
                    <p className="text-xs text-slate-600 mt-0.5">{r.detail}</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigateSection(r.targetSection)}
                  className="px-3.5 py-2 rounded-xl border border-slate-200 hover:border-[#0F766E] hover:text-[#0F766E] text-xs font-semibold text-slate-700 transition-colors cursor-pointer whitespace-nowrap self-start sm:self-auto"
                >
                  {r.actionLabel}
                </button>
              </div>
            ))}
          </div>
        )}

        {dashTab === 'ratios' && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {ratios.map((rt) => (
              <div key={rt.label} className="bg-white border border-[#EBE9E2] rounded-2xl p-5 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                    {rt.label}
                  </p>
                  <span
                    className={cn(
                      'text-[11px] font-bold',
                      rt.healthy ? 'text-emerald-700' : 'text-amber-700'
                    )}
                  >
                    {rt.healthy ? 'Healthy' : 'Watch'}
                  </span>
                </div>
                <p className="text-2xl font-bold text-slate-950 tabular-nums">{rt.value}</p>
                <p className="text-xs text-slate-500">{rt.formula}</p>
                <p className="text-[11px] font-medium text-[#0F766E]">{rt.benchmark}</p>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  // ===========================================================================
  // SECTION 2: GENERAL LEDGER (COA · Journal Voucher · Currencies · Budgeting · Period End)
  // ===========================================================================
  if (section === 'acc-gl') {
    return (
      <div className="space-y-5">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-[#EFECE6] rounded-xl border border-[#E5E2DA] w-fit">
          {(
            [
              { id: 'coa', label: 'Chart of Accounts (COA)' },
              { id: 'journal', label: 'Journal Voucher' },
              { id: 'currencies', label: 'Currencies' },
              { id: 'budgeting', label: 'Budgeting' },
              { id: 'period-end', label: 'Period End' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setGlTab(t.id)}
              className={cn(
                'px-3 py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap',
                glTab === t.id
                  ? 'bg-[#0F766E] text-white shadow-2xs'
                  : 'text-slate-600 hover:text-slate-950'
              )}
            >
              {t.label}
            </button>
          ))}
        </div>

        {/* 2.1 CHART OF ACCOUNTS */}
        {glTab === 'coa' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <div className="lg:col-span-8 bg-white border border-[#EBE9E2] rounded-2xl overflow-hidden">
              <div className="px-4 py-3 border-b border-[#EBE9E2] bg-[#FAF9F6] flex items-center justify-between">
                <h3 className="text-sm font-bold text-slate-950">
                  Chart of Accounts — Indonesian SAK ({coaAccounts.length})
                </h3>
                <span className="text-xs text-slate-500">Live Ledger Balances</span>
              </div>
              <div className="divide-y divide-[#F0EFE9]">
                <div className="hidden sm:grid sm:grid-cols-12 gap-2 px-4 py-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500 bg-slate-50">
                  <div className="col-span-2">Code</div>
                  <div className="col-span-5">Account Name</div>
                  <div className="col-span-2">Type</div>
                  <div className="col-span-3 text-right">Balance (IDR)</div>
                </div>
                {coaAccounts.map((acc) => (
                  <div key={acc.id} className="grid grid-cols-1 sm:grid-cols-12 gap-2 px-4 py-3 items-center text-sm hover:bg-slate-50/70">
                    <div className="sm:col-span-2 font-mono text-xs font-bold text-slate-700 tabular-nums">
                      {acc.code}
                    </div>
                    <div className="sm:col-span-5 min-w-0">
                      <p className="font-semibold text-slate-950 truncate">{acc.name}</p>
                      <p className="text-[11px] text-slate-500">
                        {acc.subCategory} · Div {acc.divisionCode}
                      </p>
                    </div>
                    <div className="sm:col-span-2 text-xs font-semibold text-slate-600">
                      {acc.category}
                    </div>
                    <div className="sm:col-span-3 flex items-center sm:justify-end gap-2 font-bold text-slate-950 tabular-nums">
                      <span>{formatIdr(accountBalances[acc.code] ?? acc.openingBalanceIDR)}</span>
                      {!acc.isSystem && onDeleteRecord && (
                        <button
                          type="button"
                          onClick={() =>
                            onDeleteRecord('accounting_coa', acc.id, `COA Account ${acc.code} — ${acc.name}`)
                          }
                          title={canDirectDelete ? 'Delete Account' : 'Request Manager Delete Approval'}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer shrink-0"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <form onSubmit={handleAddCoaAccount} className="lg:col-span-4 bg-white border border-[#EBE9E2] rounded-2xl p-5 space-y-3 h-fit">
              <h3 className="text-sm font-bold text-slate-950 flex items-center gap-2">
                <Plus className="h-4 w-4 text-[#0F766E]" />
                <span>Add COA Account</span>
              </h3>
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-700">Account Code *</label>
                <input
                  required
                  value={newCoaCode}
                  onChange={(e) => setNewCoaCode(e.target.value)}
                  placeholder="e.g. 6-02-05"
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-mono outline-none focus:border-[#0F766E] focus:bg-white"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-700">Account Name *</label>
                <input
                  required
                  value={newCoaName}
                  onChange={(e) => setNewCoaName(e.target.value)}
                  placeholder="e.g. Beban Listrik Beach Club"
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm outline-none focus:border-[#0F766E] focus:bg-white"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <label className="text-xs font-semibold text-slate-700">Category</label>
                  <select
                    value={newCoaCat}
                    onChange={(e) => setNewCoaCat(e.target.value as CoaAccountCategory)}
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs font-semibold outline-none cursor-pointer"
                  >
                    <option value="ASSET">Asset</option>
                    <option value="LIABILITY">Liability</option>
                    <option value="EQUITY">Equity</option>
                    <option value="REVENUE">Revenue</option>
                    <option value="COGS">COGS</option>
                    <option value="EXPENSE">Expense</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-semibold text-slate-700">Division</label>
                  <select
                    value={newCoaDiv}
                    onChange={(e) => setNewCoaDiv(e.target.value as any)}
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs font-semibold outline-none cursor-pointer"
                  >
                    <option value="00">00 · HQ</option>
                    <option value="01">01 · Boat</option>
                    <option value="02">02 · F&amp;B</option>
                    <option value="03">03 · Watersport</option>
                    <option value="04">04 · Tour</option>
                  </select>
                </div>
              </div>
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-700">Opening Balance (IDR)</label>
                <input
                  type="number"
                  value={newCoaOpening}
                  onChange={(e) => setNewCoaOpening(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm tabular-nums outline-none focus:border-[#0F766E] focus:bg-white"
                />
              </div>
              <button
                type="submit"
                disabled={savingCoa}
                className="w-full py-2.5 rounded-xl bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-50 text-white text-xs font-semibold cursor-pointer inline-flex items-center justify-center gap-2"
              >
                {savingCoa && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>Save Account</span>
              </button>
            </form>
          </div>
        )}

        {/* 2.2 JOURNAL VOUCHER */}
        {glTab === 'journal' && (
          <div className="space-y-5">
            <form onSubmit={handlePostJournalVoucher} className="bg-white border border-[#EBE9E2] rounded-2xl p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-slate-950 flex items-center gap-2">
                  <FilePlus2 className="h-4 w-4 text-[#0F766E]" />
                  <span>New Double-Entry Journal Voucher</span>
                </h3>
                <span
                  className={cn(
                    'text-xs font-bold tabular-nums',
                    jvBalanced ? 'text-emerald-700' : 'text-amber-700'
                  )}
                >
                  Debit {formatIdr(jvTotalDebit)} · Credit {formatIdr(jvTotalCredit)}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <input
                  type="date"
                  value={jvDate}
                  onChange={(e) => setJvDate(e.target.value)}
                  className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm tabular-nums outline-none focus:border-[#0F766E]"
                />
                <input
                  type="text"
                  value={jvRef}
                  onChange={(e) => setJvRef(e.target.value)}
                  placeholder="Ref No (e.g. MEMO-01)"
                  className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm outline-none focus:border-[#0F766E]"
                />
                <input
                  required
                  type="text"
                  value={jvDesc}
                  onChange={(e) => setJvDesc(e.target.value)}
                  placeholder="Journal description..."
                  className="sm:col-span-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm outline-none focus:border-[#0F766E]"
                />
              </div>

              <div className="space-y-2">
                {jvLines.map((line, idx) => (
                  <div key={idx} className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                    <select
                      value={line.accountCode}
                      onChange={(e) => {
                        const acc = coaAccounts.find((a) => a.code === e.target.value);
                        setJvLines((prev) =>
                          prev.map((row, i) =>
                            i === idx
                              ? {
                                  ...row,
                                  accountCode: e.target.value,
                                  accountName: acc?.name || e.target.value,
                                  divisionCode: acc?.divisionCode || '00',
                                }
                              : row
                          )
                        );
                      }}
                      className="sm:col-span-6 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold outline-none cursor-pointer"
                    >
                      {coaAccounts.map((a) => (
                        <option key={a.id} value={a.code}>
                          {a.code} — {a.name}
                        </option>
                      ))}
                    </select>
                    <input
                      type="number"
                      min={0}
                      placeholder="Debit (IDR)"
                      value={line.debit || ''}
                      onChange={(e) =>
                        setJvLines((prev) =>
                          prev.map((row, i) =>
                            i === idx ? { ...row, debit: Number(e.target.value) || 0, credit: 0 } : row
                          )
                        )
                      }
                      className="sm:col-span-3 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold tabular-nums outline-none focus:border-[#0F766E]"
                    />
                    <input
                      type="number"
                      min={0}
                      placeholder="Credit (IDR)"
                      value={line.credit || ''}
                      onChange={(e) =>
                        setJvLines((prev) =>
                          prev.map((row, i) =>
                            i === idx ? { ...row, credit: Number(e.target.value) || 0, debit: 0 } : row
                          )
                        )
                      }
                      className="sm:col-span-3 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold tabular-nums outline-none focus:border-[#0F766E]"
                    />
                  </div>
                ))}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                <button
                  type="button"
                  onClick={() =>
                    setJvLines((prev) => [
                      ...prev,
                      {
                        accountCode: coaAccounts[0]?.code || '1-00-01',
                        accountName: coaAccounts[0]?.name || 'Kas',
                        divisionCode: '00',
                        debit: 0,
                        credit: 0,
                      },
                    ])
                  }
                  className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  + Add Line
                </button>

                <button
                  type="submit"
                  disabled={savingJv || !jvBalanced}
                  className="px-5 py-2 rounded-xl bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-50 text-white text-xs font-semibold cursor-pointer inline-flex items-center gap-2"
                >
                  {savingJv && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  <span>Post Balanced Voucher</span>
                </button>
              </div>
            </form>

            <div className="bg-white border border-[#EBE9E2] rounded-2xl overflow-hidden">
              <div className="px-4 py-3 border-b border-[#EBE9E2] bg-[#FAF9F6] text-sm font-bold text-slate-950">
                Posted Journal Ledger ({journals.length})
              </div>
              {journals.length === 0 ? (
                <p className="p-8 text-center text-xs text-slate-500">No journal vouchers recorded yet.</p>
              ) : (
                <div className="divide-y divide-[#F0EFE9]">
                  {journals.slice(0, 25).map((j) => (
                    <div key={j.id} className="p-4 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className="font-mono text-xs font-bold text-[#0F766E]">{j.voucherNo}</span>
                          <span className="text-xs text-slate-400 mx-2">·</span>
                          <span className="text-sm font-semibold text-slate-950">{j.description}</span>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="text-xs font-semibold text-slate-500 tabular-nums">
                            {j.date} · {formatIdr(j.totalDebit)}
                          </span>
                          {onDeleteRecord && (
                            <button
                              type="button"
                              onClick={() =>
                                onDeleteRecord(
                                  'accounting_journals',
                                  j.id,
                                  `Journal ${j.voucherNo} — ${j.description}`
                                )
                              }
                              title={canDirectDelete ? 'Delete Journal' : 'Request Manager Delete Approval'}
                              className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-xs text-slate-600 pl-2">
                        {(j.lines || []).map((ln, i) => (
                          <div key={i} className="flex items-center justify-between gap-2 bg-slate-50 px-2.5 py-1.5 rounded-lg">
                            <span className="truncate">
                              <strong className="font-mono">{ln.accountCode}</strong> {ln.accountName}
                            </span>
                            <span className="tabular-nums font-semibold shrink-0">
                              {ln.debit > 0 ? `Dr ${formatIdr(ln.debit)}` : `Cr ${formatIdr(ln.credit)}`}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* 2.3 CURRENCIES */}
        {glTab === 'currencies' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <div className="lg:col-span-8 bg-white border border-[#EBE9E2] rounded-2xl overflow-hidden">
              <div className="px-4 py-3 border-b border-[#EBE9E2] bg-[#FAF9F6] text-sm font-bold text-slate-950">
                Active Currencies &amp; BI Exchange Rates
              </div>
              <div className="divide-y divide-[#F0EFE9]">
                {currencies.map((c) => (
                  <div key={c.id} className="px-4 py-3.5 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <div className="h-9 w-9 rounded-xl bg-[#F0FDFA] border border-[#99F6E4] text-[#0F766E] font-bold text-xs flex items-center justify-center">
                        {c.symbol}
                      </div>
                      <div>
                        <p className="text-sm font-bold text-slate-950">
                          {c.code} · {c.name}
                        </p>
                        <p className="text-xs text-slate-500">
                          {c.isBase ? 'Base Functional Currency' : `Updated: ${c.updatedAt || 'Active'}`}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <p className="text-sm font-bold text-slate-950 tabular-nums">
                        1 {c.code} = {formatIdr(c.rateToIDR)}
                      </p>
                      {!c.isBase && onDeleteRecord && (
                        <button
                          type="button"
                          onClick={() =>
                            onDeleteRecord('accounting_currencies', c.id, `Currency ${c.code} (${c.name})`)
                          }
                          title={canDirectDelete ? 'Delete Currency' : 'Request Manager Delete Approval'}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <form onSubmit={handleSaveCurrency} className="lg:col-span-4 bg-white border border-[#EBE9E2] rounded-2xl p-5 space-y-3 h-fit">
              <h3 className="text-sm font-bold text-slate-950 flex items-center gap-2">
                <Coins className="h-4 w-4 text-[#0F766E]" />
                <span>Add / Update Currency Rate</span>
              </h3>
              <div className="grid grid-cols-2 gap-2">
                <input
                  required
                  value={curCode}
                  onChange={(e) => setCurCode(e.target.value)}
                  placeholder="USD / AUD"
                  className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-mono uppercase outline-none focus:border-[#0F766E]"
                />
                <input
                  value={curSymbol}
                  onChange={(e) => setCurSymbol(e.target.value)}
                  placeholder="Symbol ($)"
                  className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm outline-none focus:border-[#0F766E]"
                />
              </div>
              <input
                value={curName}
                onChange={(e) => setCurName(e.target.value)}
                placeholder="Currency Name"
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm outline-none focus:border-[#0F766E]"
              />
              <input
                required
                type="number"
                min={1}
                value={curRate}
                onChange={(e) => setCurRate(e.target.value)}
                placeholder="Rate to IDR"
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-bold tabular-nums outline-none focus:border-[#0F766E]"
              />
              <button
                type="submit"
                disabled={savingCur}
                className="w-full py-2.5 rounded-xl bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
              >
                {savingCur ? 'Saving...' : 'Save Exchange Rate'}
              </button>
            </form>
          </div>
        )}

        {/* 2.4 BUDGETING */}
        {glTab === 'budgeting' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <div className="lg:col-span-8 bg-white border border-[#EBE9E2] rounded-2xl overflow-hidden">
              <div className="px-4 py-3 border-b border-[#EBE9E2] bg-[#FAF9F6] text-sm font-bold text-slate-950">
                Departmental Budget vs Actual ({budgets.length})
              </div>
              {budgets.length === 0 ? (
                <p className="p-8 text-center text-xs text-slate-500">
                  No monthly budgets configured yet. Set a revenue or expense target on the right.
                </p>
              ) : (
                <div className="divide-y divide-[#F0EFE9]">
                  {budgets.map((b) => {
                    const actual = Math.abs(accountBalances[b.accountCode] || 0);
                    const pct = b.budgetAmountIDR > 0 ? Math.min(100, Math.round((actual / b.budgetAmountIDR) * 100)) : 0;
                    return (
                      <div key={b.id} className="p-4 space-y-2">
                        <div className="flex items-center justify-between gap-2 text-sm">
                          <div>
                            <p className="font-semibold text-slate-950">
                              {b.accountCode} · {b.accountName}
                            </p>
                            <p className="text-xs text-slate-500">
                              Period {b.period} · Div {b.divisionCode}
                              {b.notes ? ` · ${b.notes}` : ''}
                            </p>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <div className="text-right tabular-nums">
                              <p className="font-bold text-slate-950">{formatIdr(actual)}</p>
                              <p className="text-xs text-slate-500">Budget {formatIdr(b.budgetAmountIDR)} ({pct}%)</p>
                            </div>
                            {onDeleteRecord && (
                              <button
                                type="button"
                                onClick={() =>
                                  onDeleteRecord(
                                    'accounting_budgets',
                                    b.id,
                                    `Budget ${b.period} — ${b.accountCode} ${b.accountName}`
                                  )
                                }
                                title={canDirectDelete ? 'Delete Budget' : 'Request Manager Delete Approval'}
                                className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                        <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
                          <div
                            className="h-full bg-[#0F766E] rounded-full transition-all"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <form onSubmit={handleSaveBudget} className="lg:col-span-4 bg-white border border-[#EBE9E2] rounded-2xl p-5 space-y-3 h-fit">
              <h3 className="text-sm font-bold text-slate-950 flex items-center gap-2">
                <TrendingUp className="h-4 w-4 text-[#0F766E]" />
                <span>Set Account Budget</span>
              </h3>
              <input
                type="month"
                value={budPeriod}
                onChange={(e) => setBudPeriod(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm tabular-nums outline-none focus:border-[#0F766E]"
              />
              <select
                value={budAccountCode}
                onChange={(e) => setBudAccountCode(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold outline-none cursor-pointer"
              >
                {coaAccounts
                  .filter((a) => a.category === 'REVENUE' || a.category === 'COGS' || a.category === 'EXPENSE')
                  .map((a) => (
                    <option key={a.id} value={a.code}>
                      {a.code} — {a.name}
                    </option>
                  ))}
              </select>
              <input
                type="number"
                min={0}
                value={budAmount}
                onChange={(e) => setBudAmount(e.target.value)}
                placeholder="Monthly Budget (IDR)"
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-bold tabular-nums outline-none focus:border-[#0F766E]"
              />
              <input
                type="text"
                value={budNotes}
                onChange={(e) => setBudNotes(e.target.value)}
                placeholder="Target notes (e.g. Peak holiday season)"
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm outline-none focus:border-[#0F766E]"
              />
              <button
                type="submit"
                disabled={savingBud}
                className="w-full py-2.5 rounded-xl bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
              >
                {savingBud ? 'Saving...' : 'Save Budget Line'}
              </button>
            </form>
          </div>
        )}

        {/* 2.5 PERIOD END */}
        {glTab === 'period-end' && (
          <div className="bg-white border border-[#EBE9E2] rounded-2xl p-6 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[#F0EFE9] pb-4">
              <div>
                <h3 className="text-base font-bold text-slate-950">Period End Closing &amp; Lock</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Currently locked through{' '}
                  <strong className="text-slate-900 tabular-nums">
                    {settings.lockedThroughPeriod || 'None'}
                  </strong>
                  . Locking prevents backdated journal or invoice edits.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="month"
                  value={periodToClose}
                  onChange={(e) => setPeriodToClose(e.target.value)}
                  className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm tabular-nums outline-none focus:border-[#0F766E]"
                />
                <button
                  type="button"
                  disabled={closingPeriod}
                  onClick={handleLockPeriodEnd}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold cursor-pointer whitespace-nowrap"
                >
                  <Lock className="h-3.5 w-3.5" />
                  <span>{closingPeriod ? 'Closing...' : 'Close & Lock Period'}</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
              {[
                {
                  title: '1. Verify Bank Reconciliation',
                  desc: 'Confirm BCA, Mandiri, and Cash Drawer statements match General Ledger balances.',
                  btn: 'Open Cash & Bank',
                  sec: 'acc-cashbank',
                },
                {
                  title: '2. Post Fixed Asset Depreciation',
                  desc: 'Run monthly straight-line depreciation for boats, jetskis, and beach club assets.',
                  btn: 'Open Fixed Assets',
                  sec: 'acc-fixed-assets',
                },
                {
                  title: '3. Reconcile PPN & PPh SPT Masa',
                  desc: 'Match Output VAT (11%) vs Input VAT and finalize PPh 21/23 withholding tax.',
                  btn: 'Open Taxation',
                  sec: 'acc-tax',
                },
              ].map((step) => (
                <div key={step.title} className="border border-[#EBE9E2] rounded-xl p-4 space-y-2">
                  <p className="font-bold text-slate-950 text-sm">{step.title}</p>
                  <p className="text-slate-600">{step.desc}</p>
                  <button
                    type="button"
                    onClick={() => onNavigateSection(step.sec)}
                    className="text-[#0F766E] font-semibold hover:underline cursor-pointer inline-flex items-center gap-1 pt-1"
                  >
                    <span>{step.btn}</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  }

  // ===========================================================================
  // SECTION 3: CASH & BANK (Other Deposit · Other Payment · Transfer · Reconciliation)
  // ===========================================================================
  const reconVouchers = cashBankVouchers.filter(
    (v) => v.fromAccountCode === reconAccountCode || v.toAccountCode === reconAccountCode
  );
  const ledgerReconBalance = accountBalances[reconAccountCode] || 0;
  const statementBalNum = Number(statementEndingBalance) || 0;
  const reconDiff = statementEndingBalance ? statementBalNum - ledgerReconBalance : 0;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-1 p-1 bg-[#EFECE6] rounded-xl border border-[#E5E2DA] w-fit">
        {(
          [
            { id: 'deposit', label: 'Other Deposit' },
            { id: 'payment', label: 'Other Payment' },
            { id: 'transfer', label: 'Cash/Bank Transfer' },
            { id: 'reconcile', label: 'Bank Reconciliation' },
          ] as const
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setCbTab(t.id)}
            className={cn(
              'px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap',
              cbTab === t.id
                ? 'bg-[#0F766E] text-white shadow-2xs'
                : 'text-slate-600 hover:text-slate-950'
            )}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Bank Account Balances Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {cashBankAccounts.slice(0, 3).map((acc) => (
          <div key={acc.id} className="bg-white border border-[#EBE9E2] rounded-xl p-4">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              {acc.code} · {acc.name}
            </p>
            <p className="text-xl font-bold text-slate-950 tabular-nums mt-1">
              {formatIdr(accountBalances[acc.code] ?? acc.openingBalanceIDR)}
            </p>
          </div>
        ))}
      </div>

      {cbTab === 'reconcile' ? (
        <div className="bg-white border border-[#EBE9E2] rounded-2xl p-5 space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-end border-b border-[#F0EFE9] pb-4">
            <div className="space-y-1">
              <label className="text-xs font-semibold text-slate-700">Bank / Cash Account</label>
              <select
                value={reconAccountCode}
                onChange={(e) => setReconAccountCode(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-semibold outline-none cursor-pointer"
              >
                {cashBankAccounts.map((a) => (
                  <option key={a.id} value={a.code}>
                    {a.code} — {a.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-xs font-semibold text-slate-700">
                Bank Statement Ending Balance (IDR)
              </label>
              <input
                type="number"
                value={statementEndingBalance}
                onChange={(e) => setStatementEndingBalance(e.target.value)}
                placeholder={String(Math.round(ledgerReconBalance))}
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-bold tabular-nums outline-none focus:border-[#0F766E]"
              />
            </div>
            <div className="rounded-xl bg-[#FAF9F6] border border-[#EBE9E2] px-4 py-2.5 flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-600">Difference</span>
              <span
                className={cn(
                  'text-sm font-bold tabular-nums',
                  Math.abs(reconDiff) < 1 ? 'text-emerald-700' : 'text-red-600'
                )}
              >
                {formatIdr(reconDiff)}
              </span>
            </div>
          </div>

          {reconVouchers.length === 0 ? (
            <p className="text-xs text-slate-500 text-center py-6">
              No Cash &amp; Bank transactions recorded for this account yet.
            </p>
          ) : (
            <div className="divide-y divide-[#F0EFE9]">
              {reconVouchers.map((v) => (
                <div key={v.id} className="py-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-slate-950 truncate">
                      {v.voucherNo} · {v.counterparty} ({v.memo})
                    </p>
                    <p className="text-xs text-slate-500 tabular-nums">
                      {v.date} · {v.voucherType.replace('_', ' ')} · {v.fromAccountCode} → {v.toAccountCode}
                    </p>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    <span className="text-sm font-bold text-slate-950 tabular-nums">
                      {formatIdr(v.amountIDR)}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleToggleReconciled(v)}
                      className={cn(
                        'px-3 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer',
                        v.reconciled
                          ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                          : 'bg-white border-slate-200 text-slate-700 hover:border-[#0F766E]'
                      )}
                    >
                      {v.reconciled ? 'Cleared' : 'Mark Cleared'}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <form onSubmit={handlePostCashBank} className="lg:col-span-5 bg-white border border-[#EBE9E2] rounded-2xl p-5 space-y-3 h-fit">
            <h3 className="text-sm font-bold text-slate-950 flex items-center gap-2">
              {cbTab === 'transfer' ? (
                <ArrowLeftRight className="h-4 w-4 text-[#0F766E]" />
              ) : (
                <Landmark className="h-4 w-4 text-[#0F766E]" />
              )}
              <span>
                {cbTab === 'deposit'
                  ? 'Record Other Deposit (Penerimaan Lain)'
                  : cbTab === 'payment'
                  ? 'Record Other Payment (Pengeluaran Lain)'
                  : 'Cash / Bank Transfer'}
              </span>
            </h3>

            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-700">Date</label>
                <input
                  type="date"
                  value={cbDate}
                  onChange={(e) => setCbDate(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm tabular-nums outline-none focus:border-[#0F766E]"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-700">Amount (IDR) *</label>
                <input
                  required
                  type="number"
                  min={1}
                  value={cbAmount}
                  onChange={(e) => setCbAmount(e.target.value)}
                  placeholder="0"
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-bold tabular-nums outline-none focus:border-[#0F766E]"
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-semibold text-slate-700">
                {cbTab === 'deposit'
                  ? 'Deposit Into Bank / Cash'
                  : cbTab === 'payment'
                  ? 'Pay From Bank / Cash'
                  : 'Transfer From Account'}
              </label>
              <select
                value={cbBankCode}
                onChange={(e) => setCbBankCode(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold outline-none cursor-pointer"
              >
                {cashBankAccounts.map((a) => (
                  <option key={a.id} value={a.code}>
                    {a.code} — {a.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-semibold text-slate-700">
                {cbTab === 'transfer' ? 'Transfer To Account' : 'Offset COA Account'}
              </label>
              <select
                value={cbTab === 'transfer' ? cbTransferToCode : cbCounterAccount}
                onChange={(e) =>
                  cbTab === 'transfer'
                    ? setCbTransferToCode(e.target.value)
                    : setCbCounterAccount(e.target.value)
                }
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold outline-none cursor-pointer"
              >
                {(cbTab === 'transfer' ? cashBankAccounts : coaAccounts).map((a) => (
                  <option key={a.id} value={a.code}>
                    {a.code} — {a.name}
                  </option>
                ))}
              </select>
            </div>

            <input
              type="text"
              value={cbParty}
              onChange={(e) => setCbParty(e.target.value)}
              placeholder={cbTab === 'transfer' ? 'Reference / Cashier Name' : 'Payee / Payer Name'}
              className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm outline-none focus:border-[#0F766E]"
            />
            <input
              type="text"
              value={cbMemo}
              onChange={(e) => setCbMemo(e.target.value)}
              placeholder="Memo / Description (posts auto-journal)..."
              className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm outline-none focus:border-[#0F766E]"
            />

            <button
              type="submit"
              disabled={savingCb}
              className="w-full py-2.5 rounded-xl bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-50 text-white text-xs font-semibold cursor-pointer inline-flex items-center justify-center gap-2"
            >
              {savingCb && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>Save &amp; Post Journal</span>
            </button>
          </form>

          <div className="lg:col-span-7 bg-white border border-[#EBE9E2] rounded-2xl overflow-hidden">
            <div className="px-4 py-3 border-b border-[#EBE9E2] bg-[#FAF9F6] text-sm font-bold text-slate-950">
              Recent Cash &amp; Bank Vouchers ({cashBankVouchers.length})
            </div>
            {cashBankVouchers.length === 0 ? (
              <p className="p-8 text-center text-xs text-slate-500">
                No deposits, payments, or transfers recorded yet.
              </p>
            ) : (
              <div className="divide-y divide-[#F0EFE9]">
                {cashBankVouchers.slice(0, 20).map((v) => (
                  <div key={v.id} className="px-4 py-3 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-slate-950 truncate">
                        {v.voucherNo} · {v.counterparty}
                      </p>
                      <p className="text-xs text-slate-500 truncate">
                        {v.date} · {v.voucherType.replace('_', ' ')} · {v.memo}
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="text-sm font-bold text-[#0F766E] tabular-nums">
                        {formatIdr(v.amountIDR)}
                      </span>
                      {onDeleteRecord && (
                        <button
                          type="button"
                          onClick={() =>
                            onDeleteRecord(
                              'accounting_vouchers',
                              v.id,
                              `Voucher ${v.voucherNo} — ${v.counterparty}`
                            )
                          }
                          title={canDirectDelete ? 'Delete Voucher' : 'Request Manager Delete Approval'}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
