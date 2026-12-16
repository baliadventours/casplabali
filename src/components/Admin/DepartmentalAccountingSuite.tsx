import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  GitBranch,
  Layers,
  Plus,
  RotateCcw,
  Scale,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  collection,
  deleteDoc,
  doc,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
} from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { cn } from '../../lib/utils';
import {
  DEFAULT_ERP_ACCOUNTS,
  DIVISION_MAP,
  DivisionCode,
  ERP_DIVISIONS,
  ErpAccount,
  ErpJournalDoc,
  ErpJournalLine,
  FixedAssetDoc,
  IngredientDoc,
  NfcTapLogDoc,
  postDoubleEntryJournal,
  ProductBundleAllocation,
  ProductBundleDoc,
  reverseJournalEntry,
  roundMoney,
  seedDefaultErpChartOfAccounts,
  validateDoubleEntryLines,
} from '../../lib/erpBlueprintEngine';
import { CategoryProductDoc } from '../../lib/categoryModules';
import {
  buildProductBundleFromCategoryPackage,
  hydratePackageInclusionsWithCatalogPrices,
  normalizeRevenueDivision,
} from '../../lib/packageAccounting';

export interface DepartmentalAccountingSuiteProps {
  canDirectDelete?: boolean;
}

type SuiteSubTab = 'pnl' | 'balance' | 'journals' | 'coa' | 'bundles';

function formatIdr(amount: number): string {
  const rounded = Math.round(Number(amount || 0));
  if (rounded < 0) return `(Rp ${Math.abs(rounded).toLocaleString('id-ID')})`;
  return `Rp ${rounded.toLocaleString('id-ID')}`;
}

export const DepartmentalAccountingSuite: React.FC<DepartmentalAccountingSuiteProps> = ({
  canDirectDelete = false,
}) => {
  const [subTab, setSubTab] = useState<SuiteSubTab>('pnl');
  const [accounts, setAccounts] = useState<ErpAccount[]>(DEFAULT_ERP_ACCOUNTS);
  const [journals, setJournals] = useState<ErpJournalDoc[]>([]);
  const [tapLogs, setTapLogs] = useState<NfcTapLogDoc[]>([]);
  const [fixedAssets, setFixedAssets] = useState<FixedAssetDoc[]>([]);
  const [ingredients, setIngredients] = useState<IngredientDoc[]>([]);
  const [bundles, setBundles] = useState<ProductBundleDoc[]>([]);
  const [catalogProducts, setCatalogProducts] = useState<CategoryProductDoc[]>([]);

  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Manual Journal Composer
  const [showManualForm, setShowManualForm] = useState(false);
  const [manualDesc, setManualDesc] = useState('');
  const [manualLines, setManualLines] = useState<ErpJournalLine[]>([
    { accountId: '1-00-01', divisionCode: '00', debit: 0, credit: 0, memo: '' },
    { accountId: '4-01-01', divisionCode: '01', debit: 0, credit: 0, memo: '' },
  ]);

  // New Bundle Revenue Split Composer
  const [showBundleForm, setShowBundleForm] = useState(false);
  const [bundleSku, setBundleSku] = useState('');
  const [bundleName, setBundleName] = useState('');
  const [bundlePublished, setBundlePublished] = useState('950000');
  const [bundleNetAgent, setBundleNetAgent] = useState('760000');
  const [bundleAllocations, setBundleAllocations] = useState<ProductBundleAllocation[]>([
    { id: 'a1', label: 'Fastboat Return Ticket', divisionCode: '01', entitlementType: 'BOAT', entitlementQty: 2, allocatedRevenue: 400000 },
    { id: 'a2', label: 'Buffet Lunch', divisionCode: '02', entitlementType: 'BUFFET', entitlementQty: 1, allocatedRevenue: 150000 },
    { id: 'a3', label: 'Snorkeling Session', divisionCode: '03', entitlementType: 'WATERSPORT', entitlementQty: 1, allocatedRevenue: 250000 },
    { id: 'a4', label: 'Island Tour Transfer', divisionCode: '04', entitlementType: 'TOUR', entitlementQty: 1, allocatedRevenue: 150000 },
  ]);

  useEffect(() => {
    const unsubAcc = onSnapshot(
      query(collection(db, 'erp_accounts'), limit(150)),
      (snap) => {
        if (!snap.empty) {
          const list = snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }) as ErpAccount);
          list.sort((a, b) => a.code.localeCompare(b.code));
          setAccounts(list);
        } else {
          setAccounts(DEFAULT_ERP_ACCOUNTS);
        }
      },
      () => {}
    );

    const unsubJrn = onSnapshot(
      query(collection(db, 'erp_journals'), limit(300)),
      (snap) => {
        const list = snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }) as ErpJournalDoc);
        list.sort((a, b) => {
          const dCmp = (b.journalDate || '').localeCompare(a.journalDate || '');
          if (dCmp !== 0) return dCmp;
          return (b.journalNumber || '').localeCompare(a.journalNumber || '');
        });
        setJournals(list);
      },
      () => {}
    );

    const unsubTaps = onSnapshot(
      query(collection(db, 'nfc_tap_logs'), limit(150)),
      (snap) => {
        const list = snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }) as NfcTapLogDoc);
        list.sort((a, b) => (b.tappedAt || '').localeCompare(a.tappedAt || ''));
        setTapLogs(list);
      },
      () => {}
    );

    const unsubAssets = onSnapshot(
      query(collection(db, 'fixed_assets'), limit(150)),
      (snap) => {
        setFixedAssets(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }) as FixedAssetDoc));
      },
      () => {}
    );

    const unsubIngs = onSnapshot(
      query(collection(db, 'ingredients'), limit(150)),
      (snap) => {
        setIngredients(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }) as IngredientDoc));
      },
      () => {}
    );

    const unsubBundles = onSnapshot(
      query(collection(db, 'product_bundles'), limit(100)),
      (snap) => {
        setBundles(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }) as ProductBundleDoc));
      },
      () => {}
    );

    const unsubCatalog = onSnapshot(
      query(collection(db, 'category_products'), limit(300)),
      (snap) => {
        setCatalogProducts(
          snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }) as CategoryProductDoc)
        );
      },
      () => {}
    );

    return () => {
      unsubAcc();
      unsubJrn();
      unsubTaps();
      unsubAssets();
      unsubIngs();
      unsubBundles();
      unsubCatalog();
    };
  }, []);

  const accountByCode = useMemo(() => {
    const map = new Map<string, ErpAccount>();
    DEFAULT_ERP_ACCOUNTS.forEach((a) => map.set(a.code, a));
    accounts.forEach((a) => map.set(a.code, a));
    return map;
  }, [accounts]);

  // Compute Departmental P&L (00-04 + Consolidated) and Balance Sheet from POSTED Double-Entry Journals
  const financials = useMemo(() => {
    const postedJournals = journals.filter((j) => j.status === 'POSTED');

    const divPnl: Record<
      DivisionCode,
      { revenue: number; cogs: number; grossProfit: number; expense: number; netProfit: number }
    > = {
      '01': { revenue: 0, cogs: 0, grossProfit: 0, expense: 0, netProfit: 0 },
      '02': { revenue: 0, cogs: 0, grossProfit: 0, expense: 0, netProfit: 0 },
      '03': { revenue: 0, cogs: 0, grossProfit: 0, expense: 0, netProfit: 0 },
      '04': { revenue: 0, cogs: 0, grossProfit: 0, expense: 0, netProfit: 0 },
      '00': { revenue: 0, cogs: 0, grossProfit: 0, expense: 0, netProfit: 0 },
    };

    const accountBalances = new Map<string, number>();

    for (const j of postedJournals) {
      for (const line of j.lines || []) {
        const acc = accountByCode.get(line.accountId);
        const cat = acc?.category || (line.accountId.startsWith('4-') ? 'REVENUE' : line.accountId.startsWith('5-') ? 'COGS' : line.accountId.startsWith('6-') ? 'EXPENSE' : line.accountId.startsWith('2-') ? 'LIABILITY' : line.accountId.startsWith('3-') ? 'EQUITY' : 'ASSET');
        const normal = acc?.normalBalance || (cat === 'ASSET' || cat === 'COGS' || cat === 'EXPENSE' ? 'DEBIT' : 'CREDIT');
        const signed =
          normal === 'DEBIT'
            ? Number(line.debit || 0) - Number(line.credit || 0)
            : Number(line.credit || 0) - Number(line.debit || 0);

        accountBalances.set(
          line.accountId,
          roundMoney((accountBalances.get(line.accountId) || 0) + signed)
        );

        const div = (line.divisionCode || acc?.defaultDivision || '00') as DivisionCode;
        const bucket = divPnl[div] || divPnl['00'];
        if (cat === 'REVENUE') bucket.revenue = roundMoney(bucket.revenue + signed);
        else if (cat === 'COGS') bucket.cogs = roundMoney(bucket.cogs + signed);
        else if (cat === 'EXPENSE') bucket.expense = roundMoney(bucket.expense + signed);
      }
    }

    let totalRev = 0;
    let totalCogs = 0;
    let totalExp = 0;
    (Object.keys(divPnl) as DivisionCode[]).forEach((code) => {
      const b = divPnl[code];
      b.grossProfit = roundMoney(b.revenue - b.cogs);
      b.netProfit = roundMoney(b.grossProfit - b.expense);
      totalRev = roundMoney(totalRev + b.revenue);
      totalCogs = roundMoney(totalCogs + b.cogs);
      totalExp = roundMoney(totalExp + b.expense);
    });

    const consolidated = {
      revenue: totalRev,
      cogs: totalCogs,
      grossProfit: roundMoney(totalRev - totalCogs),
      expense: totalExp,
      netProfit: roundMoney(totalRev - totalCogs - totalExp),
    };

    // Balance Sheet buckets from ledger + live operational subledgers
    const cashBalance = accountBalances.get('1-00-01') || 0;
    const arBalance = accountBalances.get('1-00-02') || 0;
    const fnbInventoryLedger = accountBalances.get('1-02-01') || 0;
    const fnbInventoryLive = ingredients.reduce(
      (s, i) => s + Number(i.stockQty || 0) * Number(i.avgUnitCost || 0),
      0
    );
    const fixedAssetCostLive = fixedAssets
      .filter((a) => a.status === 'ACTIVE')
      .reduce((s, a) => s + Number(a.acquisitionCost || 0), 0);
    const fixedAssetAccumLive = fixedAssets
      .filter((a) => a.status === 'ACTIVE')
      .reduce((s, a) => s + Number(a.accumulatedDepreciation || 0), 0);
    const fixedAssetNbv = roundMoney(fixedAssetCostLive - fixedAssetAccumLive);

    const unearnedRev = accountBalances.get('2-00-01') || 0;
    const nfcPointLiability = accountBalances.get('2-00-02') || 0;
    const pb1TaxPayable = accountBalances.get('2-02-01') || 0;
    const serviceChargePayable = accountBalances.get('2-02-02') || 0;

    const totalAssets = roundMoney(
      cashBalance + arBalance + Math.max(fnbInventoryLedger, fnbInventoryLive) + fixedAssetNbv
    );
    const totalLiabilities = roundMoney(
      unearnedRev + nfcPointLiability + pb1TaxPayable + serviceChargePayable
    );
    const totalEquity = roundMoney((accountBalances.get('3-00-01') || 0) + consolidated.netProfit);

    return {
      postedCount: postedJournals.length,
      divPnl,
      consolidated,
      accountBalances,
      balanceSheet: {
        cashBalance,
        arBalance,
        inventoryValue: Math.max(fnbInventoryLedger, fnbInventoryLive),
        fixedAssetCostLive,
        fixedAssetAccumLive,
        fixedAssetNbv,
        totalAssets,
        unearnedRev,
        nfcPointLiability,
        pb1TaxPayable,
        serviceChargePayable,
        totalLiabilities,
        retainedEarnings: consolidated.netProfit,
        totalEquity,
      },
    };
  }, [journals, accountByCode, fixedAssets, ingredients]);

  const manualCheck = useMemo(() => validateDoubleEntryLines(manualLines), [manualLines]);

  const handlePostManualJournal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualDesc.trim() || !manualCheck.valid) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await postDoubleEntryJournal({
        sourceType: 'MANUAL',
        sourceId: `manual_${Date.now()}`,
        description: manualDesc.trim(),
        lines: manualLines,
      });
      setNotice({
        type: 'success',
        text: `Posted balanced journal ${res.journalNumber} (Debit = Credit = ${formatIdr(
          res.totalDebit
        )}).`,
      });
      setManualDesc('');
      setShowManualForm(false);
    } catch (err: any) {
      setNotice({ type: 'error', text: err?.message || 'Failed to post journal.' });
    } finally {
      setBusy(false);
    }
  };

  const handleReverseJournal = async (j: ErpJournalDoc) => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await reverseJournalEntry(j, 'Reversed by Accounting/Boss');
      setNotice({
        type: 'success',
        text: `Voided ${j.journalNumber} and created counter-balancing reversal journal ${res.reversalNumber}.`,
      });
    } catch (err: any) {
      setNotice({ type: 'error', text: err?.message || 'Journal reversal failed.' });
    } finally {
      setBusy(false);
    }
  };

  const handleSeedCoa = async () => {
    setBusy(true);
    try {
      const n = await seedDefaultErpChartOfAccounts();
      setNotice({
        type: 'success',
        text:
          n > 0
            ? `Saved ${n} departmental CoA accounts (00–04) to Firestore.`
            : 'Chart of Accounts is already initialized in Firestore.',
      });
    } catch (err: any) {
      setNotice({ type: 'error', text: err?.message || 'Failed to initialize CoA.' });
    } finally {
      setBusy(false);
    }
  };

  const handleSaveBundle = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bundleName.trim()) return;
    setBusy(true);
    setNotice(null);
    try {
      const id = `bnd_${Date.now().toString(36)}`;
      await setDoc(doc(db, 'product_bundles', id), {
        id,
        sku: (bundleSku.trim() || `PKG-${Date.now().toString().slice(-3)}`).toUpperCase(),
        name: bundleName.trim(),
        publishedPrice: roundMoney(Number(bundlePublished || 0)),
        netAgentPrice: roundMoney(Number(bundleNetAgent || 0)),
        allocations: bundleAllocations.filter((a) => a.label.trim()),
        isActive: true,
        updatedAt: serverTimestamp(),
      });
      setNotice({ type: 'success', text: `Saved bundle revenue split "${bundleName.trim()}".` });
      setBundleSku('');
      setBundleName('');
      setShowBundleForm(false);
    } catch (err: any) {
      setNotice({ type: 'error', text: err?.message || 'Failed to save bundle split.' });
    } finally {
      setBusy(false);
    }
  };

  const allocatedSum = bundleAllocations.reduce(
    (s, a) => s + Number(a.allocatedRevenue || 0),
    0
  );

  // Catalog items available to pick directly into Bundle Revenue Split with their real prices
  const pickableSingleProducts = useMemo(
    () =>
      catalogProducts
        .filter((p) => p.isActive !== false && !p.isPackage && p.categoryKey !== 'package')
        .sort((a, b) => (a.name || '').localeCompare(b.name || '')),
    [catalogProducts]
  );

  // Merge product_bundles with Packages from category_products so every package appears with its item splits
  const displayedBundles = useMemo<Array<ProductBundleDoc & { isFromCatalog?: boolean }>>(() => {
    const byKey = new Map<string, ProductBundleDoc & { isFromCatalog?: boolean }>();
    bundles.forEach((b) => {
      byKey.set((b.sku || b.name || b.id).trim().toLowerCase(), b);
    });
    catalogProducts
      .filter((p) => (p.isPackage || p.categoryKey === 'package') && Array.isArray(p.includedItems) && p.includedItems.length > 0)
      .forEach((p) => {
        const key = (p.sku || p.name || p.id).trim().toLowerCase();
        if (byKey.has(key)) return;
        const hydrated = hydratePackageInclusionsWithCatalogPrices(p.includedItems || [], catalogProducts);
        const derived = buildProductBundleFromCategoryPackage({
          packageDocId: p.id,
          sku: p.sku,
          name: p.name,
          publishedPrice: p.publishedPrice,
          netAgentPrice: p.netAgentPrice,
          inclusions: hydrated,
          isActive: p.isActive !== false,
        });
        byKey.set(key, { id: `bundle_${p.id}`, ...derived, isFromCatalog: true });
      });
    return Array.from(byKey.values());
  }, [bundles, catalogProducts]);

  const handlePickCatalogItemIntoBundle = (cp: CategoryProductDoc) => {
    const div = normalizeRevenueDivision(cp.divisionCode, cp.categoryKey, cp.name);
    const entType: ProductBundleAllocation['entitlementType'] =
      div === '01' ? 'BOAT' : div === '02' ? 'BUFFET' : div === '03' ? 'WATERSPORT' : 'TOUR';
    const price = Math.max(0, Math.round(Number(cp.publishedPrice || 0)));
    const nextRows: ProductBundleAllocation[] = [
      ...bundleAllocations,
      {
        id: `a_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        label: cp.redeemLabel || cp.name,
        divisionCode: div,
        entitlementType: entType,
        entitlementQty: 1,
        allocatedRevenue: price,
      },
    ];
    setBundleAllocations(nextRows);
    const nextSum = nextRows.reduce((s, r) => s + Math.max(0, Number(r.allocatedRevenue || 0)), 0);
    setBundlePublished(String(nextSum));
    setBundleNetAgent(String(Math.round(nextSum * 0.8)));
  };

  return (
    <div className="space-y-5 tabular-nums">
      {/* Sub-navigation */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex flex-wrap items-center bg-[#EEEDE8] p-1 rounded-xl border border-[#E2E0D8]">
          {[
            { id: 'pnl' as const, label: 'Laba Rugi Divisi (00–04)', icon: Layers },
            { id: 'balance' as const, label: 'Neraca & Arus Kas', icon: Scale },
            { id: 'journals' as const, label: `Auto-Journal (${journals.length})`, icon: BookOpen },
            { id: 'coa' as const, label: 'Chart of Accounts', icon: BookOpen },
            { id: 'bundles' as const, label: 'Bundle Revenue Split', icon: GitBranch },
          ].map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setSubTab(t.id)}
                className={cn(
                  'px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer',
                  subTab === t.id
                    ? 'bg-white text-slate-950 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-950'
                )}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>

        <div className="text-xs font-semibold text-slate-500">
          {financials.postedCount} posted journals · {tapLogs.length} idempotent NFC taps
        </div>
      </div>

      {notice && (
        <div
          className={cn(
            'rounded-xl px-4 py-3 text-xs font-semibold flex items-center justify-between gap-3 border',
            notice.type === 'error'
              ? 'bg-red-50 border-red-200 text-red-700'
              : 'bg-emerald-50 border-emerald-200 text-emerald-800'
          )}
        >
          <div className="flex items-center gap-2">
            {notice.type === 'error' ? (
              <AlertTriangle className="h-4 w-4 shrink-0" />
            ) : (
              <CheckCircle2 className="h-4 w-4 shrink-0" />
            )}
            <span>{notice.text}</span>
          </div>
          <button type="button" onClick={() => setNotice(null)} className="underline cursor-pointer">
            Dismiss
          </button>
        </div>
      )}

      {/* SUBTAB 1: DEPARTMENTAL & CONSOLIDATED P&L */}
      {subTab === 'pnl' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-[#EBE9E2] rounded-2xl p-4">
              <div className="text-xs font-semibold text-slate-500">Consolidated Revenue</div>
              <div className="text-xl font-bold text-slate-950 mt-1">
                {formatIdr(financials.consolidated.revenue)}
              </div>
              <div className="text-xs text-slate-500 mt-0.5">All 5 divisions combined</div>
            </div>
            <div className="bg-white border border-[#EBE9E2] rounded-2xl p-4">
              <div className="text-xs font-semibold text-slate-500">Total HPP / COGS</div>
              <div className="text-xl font-bold text-slate-950 mt-1">
                {formatIdr(financials.consolidated.cogs)}
              </div>
              <div className="text-xs text-slate-500 mt-0.5">Auto-deducted F&amp;B &amp; Ops HPP</div>
            </div>
            <div className="bg-white border border-[#EBE9E2] rounded-2xl p-4">
              <div className="text-xs font-semibold text-slate-500">Depreciation &amp; Opex</div>
              <div className="text-xl font-bold text-slate-950 mt-1">
                {formatIdr(financials.consolidated.expense)}
              </div>
              <div className="text-xs text-slate-500 mt-0.5">Includes straight-line depreciation</div>
            </div>
            <div className="bg-white border border-[#EBE9E2] rounded-2xl p-4">
              <div className="text-xs font-semibold text-slate-500">Consolidated Net Profit</div>
              <div
                className={cn(
                  'text-xl font-bold mt-1',
                  financials.consolidated.netProfit >= 0 ? 'text-emerald-700' : 'text-red-600'
                )}
              >
                {formatIdr(financials.consolidated.netProfit)}
              </div>
              <div className="text-xs text-slate-500 mt-0.5">From posted double-entry ledger</div>
            </div>
          </div>

          <div className="bg-white border border-[#EBE9E2] rounded-2xl p-5">
            <div className="flex items-center justify-between mb-4">
              <div>
                <h2 className="text-base font-bold text-slate-950">
                  Laba Rugi Departmental (Profit Centers 00–04) &amp; Konsolidasi
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Computed automatically from NFC tap journals, F&amp;B BOM HPP, and monthly asset depreciation
                </p>
              </div>
            </div>

            <div className="divide-y divide-[#F1EFE9]">
              <div className="grid grid-cols-12 pb-2 text-[11px] font-semibold text-slate-400">
                <div className="col-span-4">Division / Profit Center</div>
                <div className="col-span-2 text-right">Revenue</div>
                <div className="col-span-2 text-right">HPP / COGS</div>
                <div className="col-span-2 text-right">Dep. &amp; Opex</div>
                <div className="col-span-2 text-right">Net Profit</div>
              </div>
              {ERP_DIVISIONS.map((div) => {
                const row = financials.divPnl[div.code];
                return (
                  <div key={div.code} className="grid grid-cols-12 items-center py-3 text-xs">
                    <div className="col-span-4 min-w-0 pr-2">
                      <div className="font-bold text-slate-950 truncate">
                        {div.code} — {div.name}
                      </div>
                      <div className="text-[11px] text-slate-500 truncate">{div.description}</div>
                    </div>
                    <div className="col-span-2 text-right font-semibold text-slate-900">
                      {formatIdr(row.revenue)}
                    </div>
                    <div className="col-span-2 text-right font-medium text-slate-600">
                      {formatIdr(row.cogs)}
                    </div>
                    <div className="col-span-2 text-right font-medium text-slate-600">
                      {formatIdr(row.expense)}
                    </div>
                    <div
                      className={cn(
                        'col-span-2 text-right font-bold',
                        row.netProfit >= 0 ? 'text-emerald-700' : 'text-red-600'
                      )}
                    >
                      {formatIdr(row.netProfit)}
                    </div>
                  </div>
                );
              })}

              {/* Consolidated Total Row */}
              <div className="grid grid-cols-12 items-center pt-3.5 text-sm font-bold text-slate-950">
                <div className="col-span-4">KONSOLIDASI (TOTAL)</div>
                <div className="col-span-2 text-right">
                  {formatIdr(financials.consolidated.revenue)}
                </div>
                <div className="col-span-2 text-right">
                  {formatIdr(financials.consolidated.cogs)}
                </div>
                <div className="col-span-2 text-right">
                  {formatIdr(financials.consolidated.expense)}
                </div>
                <div
                  className={cn(
                    'col-span-2 text-right',
                    financials.consolidated.netProfit >= 0 ? 'text-[#0F766E]' : 'text-red-600'
                  )}
                >
                  {formatIdr(financials.consolidated.netProfit)}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* SUBTAB 2: BALANCE SHEET (NERACA) & CASH FLOW SUMMARY */}
      {subTab === 'balance' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <div className="bg-white border border-[#EBE9E2] rounded-2xl p-5 space-y-3">
            <h2 className="text-base font-bold text-slate-950">Aktiva (Assets)</h2>
            <div className="divide-y divide-[#F1EFE9] text-xs">
              <div className="py-2.5 flex justify-between">
                <span className="text-slate-600">1-00-01 · Kas &amp; Bank Operasional</span>
                <span className="font-bold text-slate-950">
                  {formatIdr(financials.balanceSheet.cashBalance)}
                </span>
              </div>
              <div className="py-2.5 flex justify-between">
                <span className="text-slate-600">1-00-02 · Piutang Agent &amp; OTA</span>
                <span className="font-bold text-slate-950">
                  {formatIdr(financials.balanceSheet.arBalance)}
                </span>
              </div>
              <div className="py-2.5 flex justify-between">
                <span className="text-slate-600">1-02-01 · Persediaan Bahan Baku Restoran</span>
                <span className="font-bold text-slate-950">
                  {formatIdr(financials.balanceSheet.inventoryValue)}
                </span>
              </div>
              <div className="py-2.5 flex justify-between">
                <span className="text-slate-600">1-XX-10 · Aset Tetap (Nilai Perolehan)</span>
                <span className="font-semibold text-slate-800">
                  {formatIdr(financials.balanceSheet.fixedAssetCostLive)}
                </span>
              </div>
              <div className="py-2.5 flex justify-between">
                <span className="text-slate-600">1-XX-19 · Akumulasi Penyusutan</span>
                <span className="font-semibold text-red-600">
                  {formatIdr(-financials.balanceSheet.fixedAssetAccumLive)}
                </span>
              </div>
              <div className="pt-3 flex justify-between text-sm font-bold text-slate-950">
                <span>Total Aktiva</span>
                <span className="text-[#0F766E]">
                  {formatIdr(financials.balanceSheet.totalAssets)}
                </span>
              </div>
            </div>
          </div>

          <div className="bg-white border border-[#EBE9E2] rounded-2xl p-5 space-y-3">
            <h2 className="text-base font-bold text-slate-950">Kewajiban &amp; Ekuitas</h2>
            <div className="divide-y divide-[#F1EFE9] text-xs">
              <div className="py-2.5 flex justify-between">
                <span className="text-slate-600">2-00-01 · Pendapatan Diterima di Muka</span>
                <span className="font-bold text-slate-950">
                  {formatIdr(financials.balanceSheet.unearnedRev)}
                </span>
              </div>
              <div className="py-2.5 flex justify-between">
                <span className="text-slate-600">2-00-02 · Liabilitas Point Gelang NFC</span>
                <span className="font-bold text-slate-950">
                  {formatIdr(financials.balanceSheet.nfcPointLiability)}
                </span>
              </div>
              <div className="py-2.5 flex justify-between">
                <span className="text-slate-600">2-02-01 · Utang Pajak Restoran PB1 10%</span>
                <span className="font-bold text-slate-950">
                  {formatIdr(financials.balanceSheet.pb1TaxPayable)}
                </span>
              </div>
              <div className="py-2.5 flex justify-between">
                <span className="text-slate-600">2-02-02 · Utang Service Charge Restoran</span>
                <span className="font-bold text-slate-950">
                  {formatIdr(financials.balanceSheet.serviceChargePayable)}
                </span>
              </div>
              <div className="py-2.5 flex justify-between">
                <span className="text-slate-600">3-00-01 · Ekuitas &amp; Laba Tahun Berjalan</span>
                <span className="font-bold text-emerald-700">
                  {formatIdr(financials.balanceSheet.totalEquity)}
                </span>
              </div>
              <div className="pt-3 flex justify-between text-sm font-bold text-slate-950">
                <span>Total Kewajiban + Ekuitas</span>
                <span>
                  {formatIdr(
                    financials.balanceSheet.totalLiabilities + financials.balanceSheet.totalEquity
                  )}
                </span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* SUBTAB 3: AUTO-JOURNAL DOUBLE-ENTRY LEDGER */}
      {subTab === 'journals' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs text-slate-500">
              Strict Double-Entry validation: every posted journal enforces SUM(Debit) == SUM(Credit) with one-click reversal.
            </p>
            <button
              type="button"
              onClick={() => setShowManualForm((v) => !v)}
              className="px-3.5 py-2 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Manual Journal Entry</span>
            </button>
          </div>

          {showManualForm && (
            <form
              onSubmit={handlePostManualJournal}
              className="bg-white border border-[#EBE9E2] rounded-2xl p-5 space-y-3"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-slate-950">New Double-Entry Journal</h3>
                <button
                  type="button"
                  onClick={() =>
                    setManualLines((prev) => [
                      ...prev,
                      { accountId: '1-00-01', divisionCode: '00', debit: 0, credit: 0, memo: '' },
                    ])
                  }
                  className="text-xs font-semibold text-[#0F766E] cursor-pointer"
                >
                  + Add Line
                </button>
              </div>

              <input
                required
                value={manualDesc}
                onChange={(e) => setManualDesc(e.target.value)}
                placeholder="Journal description (e.g., Pembelian BBM Fastboat Divisi 01)..."
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs"
              />

              <div className="space-y-2">
                {manualLines.map((line, idx) => (
                  <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                    <select
                      value={line.accountId}
                      onChange={(e) => {
                        const code = e.target.value;
                        const found = accountByCode.get(code);
                        setManualLines((prev) =>
                          prev.map((l, i) =>
                            i === idx
                              ? {
                                  ...l,
                                  accountId: code,
                                  divisionCode: found?.defaultDivision || l.divisionCode,
                                }
                              : l
                          )
                        );
                      }}
                      className="col-span-5 px-2.5 py-2 rounded-xl border border-slate-200 text-xs bg-white"
                    >
                      {accounts.map((a) => (
                        <option key={a.code} value={a.code}>
                          {a.code} — {a.name}
                        </option>
                      ))}
                    </select>
                    <select
                      value={line.divisionCode}
                      onChange={(e) => {
                        const dc = e.target.value as DivisionCode;
                        setManualLines((prev) =>
                          prev.map((l, i) => (i === idx ? { ...l, divisionCode: dc } : l))
                        );
                      }}
                      className="col-span-2 px-2 py-2 rounded-xl border border-slate-200 text-xs bg-white"
                    >
                      {ERP_DIVISIONS.map((d) => (
                        <option key={d.code} value={d.code}>
                          {d.code} {d.shortName}
                        </option>
                      ))}
                    </select>
                    <input
                      type="number"
                      min="0"
                      value={line.debit || ''}
                      onChange={(e) => {
                        const v = Number(e.target.value || 0);
                        setManualLines((prev) =>
                          prev.map((l, i) => (i === idx ? { ...l, debit: v, credit: v > 0 ? 0 : l.credit } : l))
                        );
                      }}
                      placeholder="Debit"
                      className="col-span-2 px-2.5 py-2 rounded-xl border border-slate-200 text-xs"
                    />
                    <input
                      type="number"
                      min="0"
                      value={line.credit || ''}
                      onChange={(e) => {
                        const v = Number(e.target.value || 0);
                        setManualLines((prev) =>
                          prev.map((l, i) => (i === idx ? { ...l, credit: v, debit: v > 0 ? 0 : l.debit } : l))
                        );
                      }}
                      placeholder="Credit"
                      className="col-span-2 px-2.5 py-2 rounded-xl border border-slate-200 text-xs"
                    />
                    <button
                      type="button"
                      disabled={manualLines.length <= 2}
                      onClick={() => setManualLines((prev) => prev.filter((_, i) => i !== idx))}
                      className="col-span-1 flex justify-end text-slate-400 hover:text-red-600 disabled:opacity-30 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#F1EFE9]">
                <div
                  className={cn(
                    'text-xs font-semibold',
                    manualCheck.valid ? 'text-emerald-700' : 'text-red-600'
                  )}
                >
                  Debit: {formatIdr(manualCheck.totalDebit)} · Credit:{' '}
                  {formatIdr(manualCheck.totalCredit)}
                  {!manualCheck.valid && manualCheck.error ? ` · ${manualCheck.error}` : ' · Balanced'}
                </div>
                <button
                  type="submit"
                  disabled={busy || !manualCheck.valid}
                  className="px-4 py-2 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  Post Journal
                </button>
              </div>
            </form>
          )}

          <div className="bg-white border border-[#EBE9E2] rounded-2xl p-5">
            {journals.length === 0 ? (
              <div className="py-10 text-center text-xs text-slate-500">
                No double-entry journals posted yet. Tap a wristband in Band Reader / Restaurant F&amp;B or run Monthly Depreciation to see automatic entries appear live.
              </div>
            ) : (
              <div className="divide-y divide-[#F1EFE9]">
                {journals.slice(0, 40).map((j) => (
                  <div key={j.id} className="py-3.5 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 text-xs">
                          <span className="font-mono font-bold text-slate-950">
                            {j.journalNumber}
                          </span>
                          <span className="text-slate-400">·</span>
                          <span className="font-semibold text-[#0F766E]">{j.sourceType}</span>
                          <span className="text-slate-400">·</span>
                          <span className="text-slate-500">{j.journalDate}</span>
                          {j.status === 'VOID' && (
                            <span className="font-bold text-red-600">VOID / REVERSED</span>
                          )}
                        </div>
                        <div className="text-sm font-semibold text-slate-900 mt-0.5">
                          {j.description}
                        </div>
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        <span className="text-xs font-bold text-slate-950">
                          {formatIdr(j.totalDebit)}
                        </span>
                        {j.status === 'POSTED' && j.sourceType !== 'REVERSAL' && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleReverseJournal(j)}
                            className="px-2.5 py-1 rounded-lg bg-red-50 hover:bg-red-100 text-red-700 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                          >
                            <RotateCcw className="h-3 w-3" />
                            <span>Reverse</span>
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="bg-[#FAF9F6] rounded-xl px-3 py-2 divide-y divide-[#EFECE6] text-xs">
                      {(j.lines || []).map((l, idx) => (
                        <div key={idx} className="grid grid-cols-12 py-1 gap-2">
                          <div className="col-span-6 truncate text-slate-700">
                            <span className="font-mono font-semibold text-slate-900">
                              {l.accountId}
                            </span>{' '}
                            {l.accountName || accountByCode.get(l.accountId)?.name || ''}
                          </div>
                          <div className="col-span-2 text-slate-500">
                            Div {l.divisionCode} ({DIVISION_MAP[l.divisionCode]?.shortName || 'HQ'})
                          </div>
                          <div className="col-span-2 text-right font-semibold text-slate-900">
                            {l.debit > 0 ? `Dr ${formatIdr(l.debit)}` : '—'}
                          </div>
                          <div className="col-span-2 text-right font-semibold text-slate-700">
                            {l.credit > 0 ? `Cr ${formatIdr(l.credit)}` : '—'}
                          </div>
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

      {/* SUBTAB 4: CHART OF ACCOUNTS (X-YY-ZZ) */}
      {subTab === 'coa' && (
        <div className="bg-white border border-[#EBE9E2] rounded-2xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-bold text-slate-950">
                Bagan Akun Departmental (CoA X-YY-ZZ)
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Standardized 5-division coding: 00 HQ, 01 Boat, 02 Restoran, 03 Watersport, 04 Tour
              </p>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={handleSeedCoa}
              className="px-3.5 py-2 rounded-xl bg-white border border-[#E2E0D8] hover:border-slate-300 text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Sparkles className="h-3.5 w-3.5 text-[#0F766E]" />
              <span>Sync Default CoA to Firestore</span>
            </button>
          </div>

          <div className="divide-y divide-[#F1EFE9]">
            <div className="grid grid-cols-12 pb-2 text-[11px] font-semibold text-slate-400">
              <div className="col-span-2">Code</div>
              <div className="col-span-4">Account Name</div>
              <div className="col-span-2">Category</div>
              <div className="col-span-2">Division</div>
              <div className="col-span-2 text-right">Ledger Balance</div>
            </div>
            {accounts.map((a) => (
              <div key={a.code} className="grid grid-cols-12 py-2.5 text-xs items-center">
                <div className="col-span-2 font-mono font-bold text-slate-950">{a.code}</div>
                <div className="col-span-4 font-semibold text-slate-800 truncate pr-2">
                  {a.name}
                </div>
                <div className="col-span-2 text-slate-600">{a.category}</div>
                <div className="col-span-2 text-slate-500">
                  {a.defaultDivision} {DIVISION_MAP[a.defaultDivision]?.shortName}
                </div>
                <div className="col-span-2 text-right font-bold text-slate-950">
                  {formatIdr(financials.accountBalances.get(a.code) || 0)}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* SUBTAB 5: PRODUCT BUNDLE REVENUE SPLITTING */}
      {subTab === 'bundles' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-bold text-slate-950">
                Paket Bundling &amp; Revenue Splitting per Divisi
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Define how multi-item package sales split revenue across Boat (01), Restoran (02), Watersport (03), and Tour (04) upon NFC tap redemption.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowBundleForm((v) => !v)}
                className="px-3.5 py-2 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Add Bundle Split</span>
              </button>
            </div>
          </div>

          {showBundleForm && (
            <form
              onSubmit={handleSaveBundle}
              className="bg-white border border-[#EBE9E2] rounded-2xl p-5 space-y-4"
            >
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">SKU</label>
                  <input
                    value={bundleSku}
                    onChange={(e) => setBundleSku(e.target.value)}
                    placeholder="PKG-D2"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs"
                  />
                </div>
                <div className="sm:col-span-1">
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Bundle Name *</label>
                  <input
                    required
                    value={bundleName}
                    onChange={(e) => setBundleName(e.target.value)}
                    placeholder="Nusa Penida VIP Bundle"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Published Rate (IDR)</label>
                  <input
                    type="number"
                    value={bundlePublished}
                    onChange={(e) => setBundlePublished(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Net Agent Rate (IDR)</label>
                  <input
                    type="number"
                    value={bundleNetAgent}
                    onChange={(e) => setBundleNetAgent(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs"
                  />
                </div>
              </div>

              <div className="space-y-2.5 pt-2 border-t border-[#F1EFE9]">
                {pickableSingleProducts.length > 0 && (
                  <div className="space-y-1.5">
                    <p className="text-[11px] font-semibold text-slate-500">
                      Quick-Pick from Catalog (auto-fills item price &amp; division):
                    </p>
                    <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                      {pickableSingleProducts.map((cp) => (
                        <button
                          key={cp.id}
                          type="button"
                          onClick={() => handlePickCatalogItemIntoBundle(cp)}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-slate-200 bg-[#FAF9F6] hover:bg-[#F0FDFA] hover:border-[#0F766E]/40 text-[11px] font-medium text-slate-800 cursor-pointer transition-colors"
                        >
                          <Plus className="h-3 w-3 text-[#0F766E]" />
                          <span>{cp.name}</span>
                          <span className="font-semibold text-[#0F766E] tabular-nums">
                            {formatIdr(cp.publishedPrice)}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <div className="flex items-center justify-between text-xs font-bold text-slate-800">
                  <span>Divisional Entitlements &amp; Allocated Revenue</span>
                  <button
                    type="button"
                    onClick={() =>
                      setBundleAllocations((prev) => [
                        ...prev,
                        {
                          id: `a_${Date.now()}`,
                          label: '',
                          divisionCode: '03',
                          entitlementType: 'WATERSPORT',
                          entitlementQty: 1,
                          allocatedRevenue: 100000,
                        },
                      ])
                    }
                    className="text-[#0F766E] cursor-pointer"
                  >
                    + Add Entitlement Row
                  </button>
                </div>
                {bundleAllocations.map((row, idx) => (
                  <div key={row.id} className="grid grid-cols-12 gap-2 items-center">
                    <input
                      value={row.label}
                      onChange={(e) =>
                        setBundleAllocations((prev) =>
                          prev.map((a, i) => (i === idx ? { ...a, label: e.target.value } : a))
                        )
                      }
                      placeholder="Entitlement item name"
                      className="col-span-5 px-2.5 py-2 rounded-xl border border-slate-200 text-xs"
                    />
                    <select
                      value={row.divisionCode}
                      onChange={(e) =>
                        setBundleAllocations((prev) =>
                          prev.map((a, i) =>
                            i === idx ? { ...a, divisionCode: e.target.value as DivisionCode } : a
                          )
                        )
                      }
                      className="col-span-3 px-2 py-2 rounded-xl border border-slate-200 text-xs bg-white"
                    >
                      {ERP_DIVISIONS.filter((d) => d.code !== '00').map((d) => (
                        <option key={d.code} value={d.code}>
                          {d.code} — {d.shortName}
                        </option>
                      ))}
                    </select>
                    <input
                      type="number"
                      min="1"
                      value={row.entitlementQty}
                      onChange={(e) =>
                        setBundleAllocations((prev) =>
                          prev.map((a, i) =>
                            i === idx ? { ...a, entitlementQty: Number(e.target.value || 1) } : a
                          )
                        )
                      }
                      className="col-span-1 px-2 py-2 rounded-xl border border-slate-200 text-xs"
                    />
                    <input
                      type="number"
                      min="0"
                      value={row.allocatedRevenue}
                      onChange={(e) =>
                        setBundleAllocations((prev) =>
                          prev.map((a, i) =>
                            i === idx
                              ? { ...a, allocatedRevenue: Number(e.target.value || 0) }
                              : a
                          )
                        )
                      }
                      className="col-span-2 px-2.5 py-2 rounded-xl border border-slate-200 text-xs"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setBundleAllocations((prev) => prev.filter((_, i) => i !== idx))
                      }
                      className="col-span-1 flex justify-end text-slate-400 hover:text-red-600 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>

              <div className="flex items-center justify-between pt-2 border-t border-[#F1EFE9]">
                <span className="text-xs font-semibold text-slate-700">
                  Allocated Sum:{' '}
                  <span
                    className={
                      Math.abs(allocatedSum - Number(bundlePublished || 0)) < 1
                        ? 'text-emerald-700 font-bold'
                        : 'text-amber-700 font-bold'
                    }
                  >
                    {formatIdr(allocatedSum)}
                  </span>{' '}
                  vs Published {formatIdr(Number(bundlePublished || 0))}
                </span>
                <button
                  type="submit"
                  disabled={busy}
                  className="px-4 py-2 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold cursor-pointer"
                >
                  Save Bundle
                </button>
              </div>
            </form>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {displayedBundles.map((b) => (
              <div
                key={b.id}
                className="bg-white border border-[#EBE9E2] rounded-2xl p-5 space-y-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-xs font-mono font-semibold text-[#0F766E]">{b.sku}</div>
                    <h3 className="text-sm font-bold text-slate-950">{b.name}</h3>
                    <div className="text-xs text-slate-500 mt-0.5">
                      Published: <span className="font-semibold text-slate-900">{formatIdr(b.publishedPrice)}</span> ·
                      Net Agent: <span className="font-semibold text-slate-900">{formatIdr(b.netAgentPrice)}</span>
                    </div>
                  </div>
                  {canDirectDelete && !b.isFromCatalog && (
                    <button
                      type="button"
                      onClick={() => deleteDoc(doc(db, 'product_bundles', b.id))}
                      className="text-slate-400 hover:text-red-600 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>

                <div className="divide-y divide-[#F1EFE9] text-xs">
                  {(b.allocations || []).map((a) => (
                    <div key={a.id} className="py-1.5 flex items-center justify-between gap-2">
                      <div className="truncate text-slate-700">
                        <span className="font-bold text-slate-900">Div {a.divisionCode}</span> ·{' '}
                        {a.label} ({a.entitlementQty}x)
                      </div>
                      <span className="font-bold text-slate-950 shrink-0">
                        {formatIdr(a.allocatedRevenue)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

export default DepartmentalAccountingSuite;
