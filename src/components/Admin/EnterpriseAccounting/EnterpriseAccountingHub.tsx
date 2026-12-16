import React, { useEffect, useMemo, useState } from 'react';
import { collection, deleteDoc, doc, limit, onSnapshot, query } from 'firebase/firestore';
import { AlertTriangle, CheckCircle2, Loader2, RotateCcw, X } from 'lucide-react';
import { db } from '../../../lib/firebase';
import { Booking, UserProfile } from '../../../types';
import { cn } from '../../../lib/utils';
import { canDirectDelete, isBossRole, NormalizedRole } from '../../../lib/rbac';
import { logSystemEvent } from '../../../lib/systemLogger';
import type { DeleteRequestTarget } from '../DeleteRequestModal';
import { getBandCoinBalance, NFC_COIN_VALUE_IDR, StoredWristbandDoc } from '../nfcHubHelpers';
import {
  executeAccountingResetToZero,
  isBookingBeforeLedgerReset,
  isWristbandBeforeLedgerReset,
} from './accountingReset';
import {
  ACCOUNTING_NAV_SECTIONS,
  AccountingBudgetDoc,
  AccountingSectionId,
  AccountingSettingsDoc,
  CashBankVoucherDoc,
  CoaAccountDoc,
  CurrencyRateDoc,
  DEFAULT_ACCOUNTING_SETTINGS,
  DEFAULT_CURRENCIES,
  DEFAULT_INDONESIAN_COA,
  InventoryItemDoc,
  InventoryMoveDoc,
  JournalVoucherDoc,
  TaxRecordDoc,
  TradeDocumentDoc,
} from './accountingSchema';
import AccountingSectionCore from './AccountingSectionCore';
import AccountingSectionTrade from './AccountingSectionTrade';
import AccountingSectionOpsTax from './AccountingSectionOpsTax';
import { CategoryProductDoc } from '../../../lib/categoryModules';
import { ProductBundleDoc } from '../../../lib/erpBlueprintEngine';
import {
  resolveBookingRevenueSplit,
  RevenueDivisionCode,
} from '../../../lib/packageAccounting';

export interface ItemizedRevenueBreakdownRow {
  key: string;
  label: string;
  divisionCode: RevenueDivisionCode;
  accountCode: string;
  accountName: string;
  totalAllocatedIDR: number;
  bookingCount: number;
  totalQty: number;
  packages: string[];
}

interface EnterpriseAccountingHubProps {
  activeSection: AccountingSectionId;
  bookings: Booking[];
  wristbands: StoredWristbandDoc[];
  effectiveRole: NormalizedRole;
  currentUserProfile?: UserProfile | null;
  onNavigateSection: (sectionId: AccountingSectionId) => void;
  onRequestDelete?: (target: DeleteRequestTarget) => void;
}

export default function EnterpriseAccountingHub({
  activeSection,
  bookings,
  wristbands,
  effectiveRole,
  currentUserProfile,
  onNavigateSection,
  onRequestDelete,
}: EnterpriseAccountingHubProps) {
  const allowDirectDelete = canDirectDelete(effectiveRole);
  const isSuperAdmin = isBossRole(effectiveRole, currentUserProfile?.email);
  const [toast, setToast] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [customCoa, setCustomCoa] = useState<CoaAccountDoc[]>([]);
  const [journals, setJournals] = useState<JournalVoucherDoc[]>([]);
  const [customCurrencies, setCustomCurrencies] = useState<CurrencyRateDoc[]>([]);
  const [budgets, setBudgets] = useState<AccountingBudgetDoc[]>([]);
  const [cashBankVouchers, setCashBankVouchers] = useState<CashBankVoucherDoc[]>([]);
  const [tradeDocs, setTradeDocs] = useState<TradeDocumentDoc[]>([]);
  const [inventoryItems, setInventoryItems] = useState<InventoryItemDoc[]>([]);
  const [inventoryMoves, setInventoryMoves] = useState<InventoryMoveDoc[]>([]);
  const [taxRecords, setTaxRecords] = useState<TaxRecordDoc[]>([]);
  const [categoryProducts, setCategoryProducts] = useState<CategoryProductDoc[]>([]);
  const [productBundles, setProductBundles] = useState<ProductBundleDoc[]>([]);
  const [settings, setSettings] = useState<AccountingSettingsDoc>(DEFAULT_ACCOUNTING_SETTINGS);
  const [showResetModal, setShowResetModal] = useState(false);
  const [resettingToZero, setResettingToZero] = useState(false);

  const handleNotify = (type: 'success' | 'error', text: string) => {
    setToast({ type, text });
    window.setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, 4500);
  };

  const handleDeleteRecord = async (
    targetCollection: string,
    targetId: string,
    targetLabel: string
  ) => {
    if (!allowDirectDelete) {
      if (onRequestDelete) {
        onRequestDelete({ targetCollection, targetId, targetLabel });
      } else {
        handleNotify(
          'error',
          'Manager or Superadmin authorization is required to delete accounting records.'
        );
      }
      return;
    }
    if (!window.confirm(`Permanently delete ${targetLabel}? This action cannot be undone.`)) {
      return;
    }
    try {
      await deleteDoc(doc(db, targetCollection, targetId));
      await logSystemEvent({
        category: 'accounting',
        action: 'ACCOUNTING_RECORD_DELETED',
        targetCollection,
        targetId,
        targetLabel,
        severity: 'warning',
        actorProfile: currentUserProfile,
      });
      handleNotify('success', `Deleted ${targetLabel}.`);
    } catch (err: any) {
      handleNotify('error', err?.message || `Failed to delete ${targetLabel}.`);
    }
  };

  const handleConfirmResetToZero = async () => {
    if (!isSuperAdmin || resettingToZero) return;
    setResettingToZero(true);
    try {
      const res = await executeAccountingResetToZero(currentUserProfile);
      setShowResetModal(false);
      handleNotify(
        'success',
        `Accounting cleaned to Rp 0 (${res.totalDeleted} records cleared${
          res.totalVoidedErp > 0 ? `, ${res.totalVoidedErp} ERP journals voided` : ''
        }).`
      );
    } catch (err: any) {
      handleNotify('error', err?.message || 'Failed to clean accounting data to 0.');
    } finally {
      setResettingToZero(false);
    }
  };

  useEffect(() => {
    const unsubs: Array<() => void> = [];

    unsubs.push(
      onSnapshot(
        query(collection(db, 'accounting_coa'), limit(150)),
        (snap) => setCustomCoa(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }))),
        () => {}
      )
    );
    unsubs.push(
      onSnapshot(
        query(collection(db, 'accounting_journals'), limit(150)),
        (snap) => {
          const list = snap.docs
            .map((d) => ({ id: d.id, ...(d.data() as any) } as JournalVoucherDoc))
            .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
          setJournals(list);
        },
        () => {}
      )
    );
    unsubs.push(
      onSnapshot(
        query(collection(db, 'accounting_currencies'), limit(30)),
        (snap) => setCustomCurrencies(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }))),
        () => {}
      )
    );
    unsubs.push(
      onSnapshot(
        query(collection(db, 'accounting_budgets'), limit(100)),
        (snap) => setBudgets(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }))),
        () => {}
      )
    );
    unsubs.push(
      onSnapshot(
        query(collection(db, 'accounting_vouchers'), limit(150)),
        (snap) => {
          const list = snap.docs
            .map((d) => ({ id: d.id, ...(d.data() as any) } as CashBankVoucherDoc))
            .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
          setCashBankVouchers(list);
        },
        () => {}
      )
    );
    unsubs.push(
      onSnapshot(
        query(collection(db, 'accounting_docs'), limit(200)),
        (snap) => {
          const list = snap.docs
            .map((d) => ({ id: d.id, ...(d.data() as any) } as TradeDocumentDoc))
            .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
          setTradeDocs(list);
        },
        () => {}
      )
    );
    unsubs.push(
      onSnapshot(
        query(collection(db, 'accounting_inventory_items'), limit(150)),
        (snap) => setInventoryItems(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }))),
        () => {}
      )
    );
    unsubs.push(
      onSnapshot(
        query(collection(db, 'accounting_inventory_moves'), limit(100)),
        (snap) => {
          const list = snap.docs
            .map((d) => ({ id: d.id, ...(d.data() as any) } as InventoryMoveDoc))
            .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
          setInventoryMoves(list);
        },
        () => {}
      )
    );
    unsubs.push(
      onSnapshot(
        query(collection(db, 'accounting_tax_records'), limit(150)),
        (snap) => setTaxRecords(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }))),
        () => {}
      )
    );
    unsubs.push(
      onSnapshot(
        query(collection(db, 'category_products'), limit(300)),
        (snap) => setCategoryProducts(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as CategoryProductDoc))),
        () => {}
      )
    );
    unsubs.push(
      onSnapshot(
        query(collection(db, 'product_bundles'), limit(150)),
        (snap) => setProductBundles(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as ProductBundleDoc))),
        () => {}
      )
    );
    unsubs.push(
      onSnapshot(
        doc(db, 'accounting_settings', 'primary'),
        (snap) => {
          if (snap.exists()) {
            const raw = snap.data() as Partial<AccountingSettingsDoc>;
            setSettings({
              ...DEFAULT_ACCOUNTING_SETTINGS,
              ...raw,
              defaultAccounts: {
                ...DEFAULT_ACCOUNTING_SETTINGS.defaultAccounts,
                ...(raw.defaultAccounts || {}),
              },
            });
          }
        },
        () => {}
      )
    );

    return () => unsubs.forEach((u) => u());
  }, []);

  // Merge default Indonesian SAK COA + custom Firestore accounts
  const coaAccounts = useMemo<CoaAccountDoc[]>(() => {
    const byCode = new Map<string, CoaAccountDoc>();
    DEFAULT_INDONESIAN_COA.forEach((a) => byCode.set(a.code, a));
    customCoa.forEach((a) => byCode.set(a.code, a));
    return Array.from(byCode.values()).sort((a, b) => a.code.localeCompare(b.code));
  }, [customCoa]);

  const currencies = useMemo<CurrencyRateDoc[]>(() => {
    const byCode = new Map<string, CurrencyRateDoc>();
    DEFAULT_CURRENCIES.forEach((c) => byCode.set(c.code, c));
    customCurrencies.forEach((c) => byCode.set(c.code, c));
    return Array.from(byCode.values());
  }, [customCurrencies]);

  // Index active post-reset bookings by ID for fast lookup & itemized revenue split
  const activeBookings = useMemo(
    () =>
      bookings.filter(
        (b) =>
          b.status !== 'cancelled' && !isBookingBeforeLedgerReset(b, settings.ledgerResetAt)
      ),
    [bookings, settings.ledgerResetAt]
  );

  const activeBookingsById = useMemo(() => {
    const map = new Map<string, Booking>();
    activeBookings.forEach((b) => map.set(b.id, b));
    return map;
  }, [activeBookings]);

  // Itemized per-product / per-package-item revenue breakdown across all active bookings
  const itemizedRevenueRows = useMemo<ItemizedRevenueBreakdownRow[]>(() => {
    const map = new Map<string, ItemizedRevenueBreakdownRow>();
    activeBookings.forEach((b) => {
      const amt = Number(b.totalAmount || (b as any).totalPrice || 0);
      if (amt <= 0) return;
      const split = resolveBookingRevenueSplit(b, amt, categoryProducts, productBundles);
      split.items.forEach((it) => {
        if (it.allocatedIDR <= 0) return;
        const key = `${it.divisionCode}::${it.label.trim().toLowerCase()}`;
        const existing = map.get(key);
        if (existing) {
          existing.totalAllocatedIDR += it.allocatedIDR;
          existing.bookingCount += 1;
          existing.totalQty += it.quantity;
          if (it.fromPackageName && !existing.packages.includes(it.fromPackageName)) {
            existing.packages.push(it.fromPackageName);
          }
        } else {
          map.set(key, {
            key,
            label: it.label,
            divisionCode: it.divisionCode,
            accountCode: it.accountCode,
            accountName: it.accountName,
            totalAllocatedIDR: it.allocatedIDR,
            bookingCount: 1,
            totalQty: it.quantity,
            packages: it.fromPackageName ? [it.fromPackageName] : [],
          });
        }
      });
    });
    return Array.from(map.values()).sort((a, b) => b.totalAllocatedIDR - a.totalAllocatedIDR);
  }, [activeBookings, categoryProducts, productBundles]);

  // Compute live account balances from opening balances + posted journals + itemized booking splits
  const accountBalances = useMemo(() => {
    const bal: Record<string, number> = {};
    coaAccounts.forEach((a) => {
      bal[a.code] = Number(a.openingBalanceIDR || 0);
    });

    // Collect bookings that already have posted AR/Receipt journals to avoid double counting
    const journalBookingIds = new Set<string>();
    journals.forEach((j: any) => {
      if (j.bookingId) journalBookingIds.add(String(j.bookingId));
      if (typeof j.id === 'string' && j.id.startsWith('je_inv_')) {
        journalBookingIds.add(j.id.slice('je_inv_'.length));
      }
    });

    // Fold active bookings (post-reset and without posted journals) split across individual item COA accounts
    activeBookings
      .filter((b) => !journalBookingIds.has(b.id))
      .forEach((b) => {
        const amt = Number(b.totalAmount || (b as any).totalPrice || 0);
        if (amt <= 0) return;

        const split = resolveBookingRevenueSplit(b, amt, categoryProducts, productBundles);
        split.byDivision.forEach((divLine) => {
          bal[divLine.accountCode] = (bal[divLine.accountCode] || 0) + divLine.amountIDR;
        });

        const paidAmt = Math.min(amt, Math.max(0, Number(b.paidAmount || 0)));
        if (b.paymentStatus === 'paid') {
          bal['1-00-02'] = (bal['1-00-02'] || 0) + amt;
        } else if (b.paymentStatus === 'partially_paid' && paidAmt > 0) {
          bal['1-00-02'] = (bal['1-00-02'] || 0) + paidAmt;
          bal['1-00-04'] = (bal['1-00-04'] || 0) + Math.max(0, amt - paidAmt);
        } else if (
          b.status === 'pending' ||
          b.paymentStatus === 'pending' ||
          b.paymentStatus === 'invoiced' ||
          b.paymentStatus === 'partially_paid' ||
          b.paymentStatus === 'pending_ota_payout'
        ) {
          bal['1-00-04'] = (bal['1-00-04'] || 0) + amt;
        } else {
          bal['1-00-02'] = (bal['1-00-02'] || 0) + amt;
        }
      });

    // Fold posted double-entry journals (auto-reallocate legacy single-line package invoice journals across item divisions)
    journals.forEach((j: any) => {
      const lines = Array.isArray(j.lines) ? j.lines : [];
      const linkedBookingId =
        j.bookingId ||
        (typeof j.id === 'string' && j.id.startsWith('je_inv_')
          ? j.id.slice('je_inv_'.length)
          : '');
      const linkedBooking = linkedBookingId ? activeBookingsById.get(String(linkedBookingId)) : undefined;
      const revCreditLines = lines.filter(
        (ln: any) => String(ln.accountCode || '').startsWith('4-') && Number(ln.credit || 0) > 0
      );

      let legacySplitOverride: ReturnType<typeof resolveBookingRevenueSplit> | null = null;
      if (linkedBooking && revCreditLines.length === 1) {
        const singleCredit = Math.round(Number(revCreditLines[0].credit || 0));
        const candidate = resolveBookingRevenueSplit(
          linkedBooking,
          singleCredit,
          categoryProducts,
          productBundles
        );
        if (candidate.byDivision.length > 1) {
          legacySplitOverride = candidate;
        }
      }

      lines.forEach((ln: any) => {
        if (
          legacySplitOverride &&
          String(ln.accountCode || '').startsWith('4-') &&
          Number(ln.credit || 0) > 0
        ) {
          legacySplitOverride.byDivision.forEach((divLine) => {
            bal[divLine.accountCode] = (bal[divLine.accountCode] || 0) + divLine.amountIDR;
          });
          return;
        }
        const acc = coaAccounts.find((a) => a.code === ln.accountCode);
        const isDebitNormal =
          !acc || acc.category === 'ASSET' || acc.category === 'COGS' || acc.category === 'EXPENSE';
        const delta = isDebitNormal
          ? Number(ln.debit || 0) - Number(ln.credit || 0)
          : Number(ln.credit || 0) - Number(ln.debit || 0);
        bal[ln.accountCode] = (bal[ln.accountCode] || 0) + delta;
      });
    });

    return bal;
  }, [coaAccounts, activeBookings, activeBookingsById, journals, categoryProducts, productBundles]);

  const financialTotals = useMemo(() => {
    const cashAndBankIDR =
      (accountBalances['1-00-01'] || 0) +
      (accountBalances['1-00-02'] || 0) +
      (accountBalances['1-00-03'] || 0);
    const arBalanceIDR = Math.max(0, accountBalances['1-00-04'] || 0);
    const apBalanceIDR = Math.max(0, accountBalances['2-00-01'] || 0);
    const invVal = inventoryItems.reduce((s, i) => s + i.stockQty * i.unitCostIDR, 0);
    const inventoryIDR = Math.max(invVal, accountBalances['1-02-01'] || 0);
    const fixedAssetsNetIDR =
      (accountBalances['1-01-10'] || 0) + (accountBalances['1-01-11'] || 0);

    const nfcLiabilityIDR = wristbands
      .filter((w) => w.status === 'active' && !isWristbandBeforeLedgerReset(w, settings.ledgerResetAt))
      .reduce((s, w) => s + getBandCoinBalance(w) * NFC_COIN_VALUE_IDR, 0);

    const revenueIDR = coaAccounts
      .filter((a) => a.category === 'REVENUE')
      .reduce((s, a) => s + Math.max(0, accountBalances[a.code] || 0), 0);
    const cogsIDR = coaAccounts
      .filter((a) => a.category === 'COGS')
      .reduce((s, a) => s + Math.max(0, accountBalances[a.code] || 0), 0);
    const expensesIDR = coaAccounts
      .filter((a) => a.category === 'EXPENSE')
      .reduce((s, a) => s + Math.max(0, accountBalances[a.code] || 0), 0);

    const grossProfitIDR = revenueIDR - cogsIDR;
    const netProfitIDR = grossProfitIDR - expensesIDR;
    const totalAssetsIDR =
      cashAndBankIDR + arBalanceIDR + inventoryIDR + fixedAssetsNetIDR + (accountBalances['1-00-06'] || 0);
    const totalLiabilitiesIDR =
      apBalanceIDR +
      Math.max(nfcLiabilityIDR, accountBalances['2-00-02'] || 0) +
      (accountBalances['2-00-03'] || 0) +
      (accountBalances['2-00-04'] || 0);
    const totalEquityIDR =
      (accountBalances['3-00-01'] || 0) + (accountBalances['3-00-02'] || 0) + netProfitIDR;

    return {
      cashAndBankIDR,
      arBalanceIDR,
      apBalanceIDR,
      inventoryIDR,
      fixedAssetsNetIDR,
      totalAssetsIDR,
      totalLiabilitiesIDR,
      totalEquityIDR,
      revenueIDR,
      cogsIDR,
      expensesIDR,
      grossProfitIDR,
      netProfitIDR,
      nfcLiabilityIDR,
    };
  }, [accountBalances, coaAccounts, inventoryItems, wristbands, settings.ledgerResetAt]);

  const currentMeta =
    ACCOUNTING_NAV_SECTIONS.find((s) => s.id === activeSection) || ACCOUNTING_NAV_SECTIONS[0];

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-2 border-b border-[#EBE9E2] pb-4">
        <div>
          <p className="text-[11px] font-bold uppercase tracking-wider text-[#0F766E]">
            Accounting · Section {currentMeta.number} of 10
          </p>
          <h2 className="text-xl sm:text-2xl font-bold text-slate-950 tracking-tight mt-0.5">
            {currentMeta.label}
          </h2>
          <p className="text-xs sm:text-sm text-slate-500 mt-0.5">{currentMeta.subtitle}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div className="text-xs text-slate-500 tabular-nums">
            {settings.companyName} · NPWP {settings.npwp}
          </div>
          {allowDirectDelete && (
            <button
              type="button"
              onClick={() => setShowResetModal(true)}
              disabled={resettingToZero}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-rose-200 bg-rose-50/70 hover:bg-rose-100 text-rose-700 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Reset Data to Rp 0</span>
            </button>
          )}
        </div>
      </div>

      {toast && (
        <div
          className={cn(
            'rounded-xl px-4 py-3 border text-xs font-semibold flex items-center justify-between gap-3',
            toast.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-red-50 border-red-200 text-red-700'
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

      {(activeSection === 'acc-dashboard' ||
        activeSection === 'acc-gl' ||
        activeSection === 'acc-cashbank') && (
        <AccountingSectionCore
          section={activeSection}
          coaAccounts={coaAccounts}
          accountBalances={accountBalances}
          journals={journals}
          currencies={currencies}
          budgets={budgets}
          cashBankVouchers={cashBankVouchers}
          tradeDocs={tradeDocs}
          taxRecords={taxRecords}
          settings={settings}
          financialTotals={financialTotals}
          itemizedRevenueRows={itemizedRevenueRows}
          canDirectDelete={allowDirectDelete}
          onDeleteRecord={handleDeleteRecord}
          onNotify={handleNotify}
          onNavigateSection={onNavigateSection}
        />
      )}

      {(activeSection === 'acc-sales-ar' || activeSection === 'acc-purchases-ap') && (
        <AccountingSectionTrade
          section={activeSection}
          tradeDocs={tradeDocs}
          bookings={bookings}
          settings={settings}
          canDirectDelete={allowDirectDelete}
          onDeleteRecord={handleDeleteRecord}
          onNotify={handleNotify}
        />
      )}

      {(activeSection === 'acc-inventory' ||
        activeSection === 'acc-fixed-assets' ||
        activeSection === 'acc-tax' ||
        activeSection === 'acc-reports' ||
        activeSection === 'acc-settings') && (
        <AccountingSectionOpsTax
          section={activeSection}
          coaAccounts={coaAccounts}
          accountBalances={accountBalances}
          journals={journals}
          tradeDocs={tradeDocs}
          inventoryItems={inventoryItems}
          inventoryMoves={inventoryMoves}
          taxRecords={taxRecords}
          settings={settings}
          financialTotals={financialTotals}
          itemizedRevenueRows={itemizedRevenueRows}
          canDirectDelete={allowDirectDelete}
          isSuperAdmin={isSuperAdmin}
          onDeleteRecord={handleDeleteRecord}
          onRequestDelete={onRequestDelete}
          currentUserProfile={currentUserProfile}
          onNotify={handleNotify}
          onOpenResetModal={isSuperAdmin ? () => setShowResetModal(true) : undefined}
        />
      )}

      {showResetModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[2px] flex items-center justify-center p-4">
          <div className="bg-white border border-rose-200 rounded-2xl max-w-md w-full p-6 shadow-xl space-y-4">
            <div className="flex items-start gap-3">
              <div className="h-10 w-10 rounded-xl bg-rose-100 border border-rose-200 text-rose-700 flex items-center justify-center shrink-0">
                <AlertTriangle className="h-5 w-5" />
              </div>
              <div className="space-y-1">
                <h3 className="text-base font-bold text-slate-950">Clean Accounting Data to Rp 0?</h3>
                <p className="text-xs text-slate-600 leading-relaxed">
                  This permanently clears all journal vouchers, trade invoices/bills, cash &amp; bank
                  vouchers, custom COA balances, budgets, inventory valuations, fixed assets, tax
                  records, and payouts so every balance starts cleanly at <strong>Rp 0</strong>.
                  Your bookings, tours, and customer records remain intact.
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                disabled={resettingToZero}
                onClick={() => setShowResetModal(false)}
                className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={resettingToZero}
                onClick={handleConfirmResetToZero}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                {resettingToZero ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RotateCcw className="h-3.5 w-3.5" />
                )}
                <span>{resettingToZero ? 'Cleaning to Rp 0...' : 'Confirm Reset to Rp 0'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
