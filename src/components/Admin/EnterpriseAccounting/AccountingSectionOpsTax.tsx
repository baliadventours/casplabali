import React, { useEffect, useMemo, useState } from 'react';
import {
  addDoc,
  collection,
  doc,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import {
  ArrowLeftRight,
  Building2,
  Download,
  FileCheck2,
  Landmark,
  Layers,
  Loader2,
  Package,
  Plus,
  Receipt,
  RotateCcw,
  Settings,
  ShieldCheck,
  Sliders,
  Trash2,
} from 'lucide-react';
import { auth, db } from '../../../lib/firebase';
import { cn } from '../../../lib/utils';
import FixedAssetsDepreciation from '../FixedAssetsDepreciation';
import { RbacRoleManager } from '../RbacRoleManager';
import SystemLogsView from '../SystemLogsView';
import { UserProfile } from '../../../types';
import type { DeleteRequestTarget } from '../DeleteRequestModal';
import {
  AccountingSettingsDoc,
  CoaAccountDoc,
  currentMonthKey,
  formatIdr,
  INDONESIAN_ASSET_TAX_CATEGORIES,
  InventoryItemDoc,
  InventoryMoveDoc,
  JournalVoucherDoc,
  TaxRecordDoc,
  todayIsoDate,
  TradeDocumentDoc,
} from './accountingSchema';

import type { ItemizedRevenueBreakdownRow } from './EnterpriseAccountingHub';

export interface OpsTaxSectionProps {
  section: 'acc-inventory' | 'acc-fixed-assets' | 'acc-tax' | 'acc-reports' | 'acc-settings';
  coaAccounts: CoaAccountDoc[];
  accountBalances: Record<string, number>;
  journals: JournalVoucherDoc[];
  tradeDocs: TradeDocumentDoc[];
  inventoryItems: InventoryItemDoc[];
  inventoryMoves: InventoryMoveDoc[];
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
  canDirectDelete: boolean;
  isSuperAdmin?: boolean;
  onDeleteRecord?: (targetCollection: string, targetId: string, targetLabel: string) => void;
  onRequestDelete?: (target: DeleteRequestTarget) => void;
  currentUserProfile?: UserProfile | null;
  onNotify: (type: 'success' | 'error', text: string) => void;
  onOpenResetModal?: () => void;
}

export default function AccountingSectionOpsTax({
  section,
  coaAccounts,
  accountBalances,
  journals,
  tradeDocs,
  inventoryItems,
  inventoryMoves,
  taxRecords,
  settings,
  financialTotals,
  itemizedRevenueRows = [],
  canDirectDelete,
  isSuperAdmin = false,
  onDeleteRecord,
  onRequestDelete,
  currentUserProfile,
  onNotify,
  onOpenResetModal,
}: OpsTaxSectionProps) {
  // Sub-tabs
  const [invTab, setInvTab] = useState<'items' | 'adjustment' | 'transfer' | 'assembly'>('items');
  const [faTab, setFaTab] = useState<'list' | 'tax-categories' | 'depreciation' | 'disposal'>('list');
  const [taxTab, setTaxTab] = useState<'efaktur' | 'pph' | 'spt'>('efaktur');
  const [repTab, setRepTab] = useState<'core' | 'gl' | 'operational'>('core');
  const [setTab, setSetTab] = useState<'company' | 'roles' | 'default-accounts' | 'audit'>('company');

  // --- Inventory Forms ---
  const [invSku, setInvSku] = useState('');
  const [invName, setInvName] = useState('');
  const [invCat, setInvCat] = useState<InventoryItemDoc['category']>('F&B Ingredients');
  const [invWarehouse, setInvWarehouse] = useState<InventoryItemDoc['warehouse']>('Nusa Penida Beach Club');
  const [invUnit, setInvUnit] = useState('pcs');
  const [invStock, setInvStock] = useState('25');
  const [invCost, setInvCost] = useState('45000');
  const [invSell, setInvSell] = useState('95000');
  const [savingInv, setSavingInv] = useState(false);

  const [moveItemId, setMoveItemId] = useState('');
  const [moveQty, setMoveQty] = useState('5');
  const [moveToWh, setMoveToWh] = useState<InventoryItemDoc['warehouse']>('Sanur Harbor');
  const [moveReason, setMoveReason] = useState('');
  const [savingMove, setSavingMove] = useState(false);

  // --- Fixed Asset Disposal Form ---
  const [dispAssetName, setDispAssetName] = useState('');
  const [dispBookVal, setDispBookVal] = useState('45000000');
  const [dispSalePrice, setDispSalePrice] = useState('52000000');
  const [dispNotes, setDispNotes] = useState('');
  const [savingDisp, setSavingDisp] = useState(false);

  // --- Indonesian Tax Forms ---
  const [taxPeriod, setTaxPeriod] = useState(currentMonthKey());
  const [taxDocNo, setTaxDocNo] = useState('010.008-26.00000101');
  const [taxDirection, setTaxDirection] = useState<'KELUARAN' | 'MASUKAN'>('KELUARAN');
  const [taxParty, setTaxParty] = useState('');
  const [taxNpwp, setTaxNpwp] = useState('00.000.000.0-000.000');
  const [taxBase, setTaxBase] = useState('');
  const [pphType, setPphType] = useState<'PPH_21' | 'PPH_23' | 'PPH_4_2'>('PPH_23');
  const [pphRate, setPphRate] = useState('2');
  const [sptBilling, setSptBilling] = useState('');
  const [sptNtpn, setSptNtpn] = useState('');
  const [savingTax, setSavingTax] = useState(false);

  // --- Settings Form ---
  const [companyDraft, setCompanyDraft] = useState<AccountingSettingsDoc>(settings);
  const [savingSettings, setSavingSettings] = useState(false);

  useEffect(() => {
    setCompanyDraft(settings);
  }, [settings]);

  // Inventory Handlers
  const handleAddInventoryItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!invSku.trim() || !invName.trim()) {
      onNotify('error', 'SKU and Item Name are required.');
      return;
    }
    setSavingInv(true);
    try {
      const id = `inv_${invSku.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_')}_${Date.now().toString(36).slice(-3)}`;
      await setDoc(doc(db, 'accounting_inventory_items', id), {
        sku: invSku.trim().toUpperCase(),
        name: invName.trim(),
        category: invCat,
        warehouse: invWarehouse,
        unit: invUnit.trim() || 'pcs',
        stockQty: Math.max(0, Number(invStock) || 0),
        reorderLevel: 10,
        unitCostIDR: Math.max(0, Number(invCost) || 0),
        sellPriceIDR: Math.max(0, Number(invSell) || 0),
        isAssembly: invTab === 'assembly',
        updatedAt: serverTimestamp(),
      });
      setInvSku('');
      setInvName('');
      onNotify('success', `Saved inventory item "${invName.trim()}".`);
    } catch (err: any) {
      onNotify('error', err?.message || 'Failed to save item.');
    } finally {
      setSavingInv(false);
    }
  };

  const handleRecordInventoryMove = async (
    moveType: 'ADJUSTMENT' | 'TRANSFER' | 'ASSEMBLY'
  ) => {
    const item = inventoryItems.find((i) => i.id === moveItemId) || inventoryItems[0];
    if (!item) {
      onNotify('error', 'Add an inventory item first.');
      return;
    }
    const qty = Number(moveQty) || 0;
    if (qty === 0) {
      onNotify('error', 'Enter a non-zero quantity.');
      return;
    }
    setSavingMove(true);
    try {
      const moveNo = `${moveType.slice(0, 3)}-${Date.now().toString(36).toUpperCase().slice(-5)}`;
      const totalCost = Math.abs(qty) * item.unitCostIDR;
      await addDoc(collection(db, 'accounting_inventory_moves'), {
        moveNo,
        moveType,
        date: todayIsoDate(),
        itemId: item.id,
        itemName: item.name,
        qtyDelta: qty,
        unitCostIDR: item.unitCostIDR,
        totalCostIDR: totalCost,
        fromWarehouse: item.warehouse,
        toWarehouse: moveType === 'TRANSFER' ? moveToWh : item.warehouse,
        reason: moveReason.trim() || `${moveType} ${item.name}`,
        createdBy: auth.currentUser?.email || 'accounting',
        createdAt: serverTimestamp(),
      });

      const nextQty = Math.max(0, item.stockQty + (moveType === 'TRANSFER' ? 0 : qty));
      await updateDoc(doc(db, 'accounting_inventory_items', item.id), {
        stockQty: nextQty,
        ...(moveType === 'TRANSFER' ? { warehouse: moveToWh } : {}),
        updatedAt: serverTimestamp(),
      });

      setMoveReason('');
      onNotify('success', `Recorded ${moveNo} (${moveType}) for ${item.name}.`);
    } catch (err: any) {
      onNotify('error', err?.message || 'Unable to record stock movement.');
    } finally {
      setSavingMove(false);
    }
  };

  // Disposal Journal Handler
  const handlePostDisposal = async (e: React.FormEvent) => {
    e.preventDefault();
    const book = Math.max(0, Number(dispBookVal) || 0);
    const proceeds = Math.max(0, Number(dispSalePrice) || 0);
    if (!dispAssetName.trim() || book <= 0) {
      onNotify('error', 'Enter asset name and net book value.');
      return;
    }
    setSavingDisp(true);
    try {
      const gainLoss = proceeds - book;
      const voucherNo = `DISP-${Date.now().toString(36).toUpperCase().slice(-5)}`;
      const lines = [
        { accountCode: settings.defaultAccounts.bankAccount, accountName: 'Bank BCA Operasional', divisionCode: '00', debit: proceeds, credit: 0 },
        { accountCode: '1-01-10', accountName: `Pelepasan Aset: ${dispAssetName.trim()}`, divisionCode: '00', debit: 0, credit: book },
      ];
      if (gainLoss > 0) {
        lines.push({ accountCode: '4-04-01', accountName: 'Laba Pelepasan Aset Tetap', divisionCode: '00', debit: 0, credit: gainLoss });
      } else if (gainLoss < 0) {
        lines.push({ accountCode: '6-00-04', accountName: 'Rugi Pelepasan Aset Tetap', divisionCode: '00', debit: Math.abs(gainLoss), credit: 0 });
      }
      const totalDebit = lines.reduce((s, l) => s + l.debit, 0);
      await addDoc(collection(db, 'accounting_journals'), {
        voucherNo,
        date: todayIsoDate(),
        reference: voucherNo,
        description: `Asset Disposal: ${dispAssetName.trim()} (${gainLoss >= 0 ? 'Gain' : 'Loss'} ${formatIdr(gainLoss)}) ${dispNotes}`,
        sourceModule: 'ASSET_DISPOSAL',
        lines,
        totalDebit,
        totalCredit: totalDebit,
        status: 'POSTED',
        createdBy: auth.currentUser?.email || 'accounting',
        createdAt: serverTimestamp(),
      });
      setDispAssetName('');
      setDispNotes('');
      onNotify('success', `Posted Disposal Journal ${voucherNo} (${gainLoss >= 0 ? 'Gain' : 'Loss'} ${formatIdr(gainLoss)}).`);
    } catch (err: any) {
      onNotify('error', err?.message || 'Failed to post asset disposal.');
    } finally {
      setSavingDisp(false);
    }
  };

  // Tax Handler
  const handleAddTaxRecord = async (e: React.FormEvent, mode: 'efaktur' | 'pph' | 'spt') => {
    e.preventDefault();
    const dpp = Math.max(0, Number(taxBase) || 0);
    if (!taxParty.trim() && mode !== 'spt') {
      onNotify('error', 'Counterparty name is required.');
      return;
    }
    setSavingTax(true);
    try {
      const rate = mode === 'efaktur' ? 11 : mode === 'pph' ? Number(pphRate) || 2 : 0;
      const taxAmt = mode === 'spt' ? dpp : Math.round((dpp * rate) / 100);
      await addDoc(collection(db, 'accounting_tax_records'), {
        taxType: mode === 'efaktur' ? 'E_FAKTUR' : mode === 'pph' ? pphType : 'SPT_MASA',
        taxPeriod,
        docNo: taxDocNo.trim() || `TAX-${Date.now().toString(36).toUpperCase().slice(-5)}`,
        direction: mode === 'efaktur' ? taxDirection : mode === 'pph' ? 'WITHHOLDING' : 'FILING',
        counterpartyName: mode === 'spt' ? `DJP SPT Masa ${taxPeriod}` : taxParty.trim(),
        counterpartyNpwp: taxNpwp.trim(),
        taxBaseIDR: dpp,
        taxRatePct: rate,
        taxAmountIDR: taxAmt,
        billingCode: sptBilling.trim(),
        ntpn: sptNtpn.trim(),
        status: mode === 'spt' && sptNtpn.trim() ? 'PAID' : 'APPROVED',
        createdAt: serverTimestamp(),
      });
      setTaxParty('');
      setTaxBase('');
      setSptBilling('');
      setSptNtpn('');
      onNotify('success', `Recorded Indonesian tax entry for period ${taxPeriod}.`);
    } catch (err: any) {
      onNotify('error', err?.message || 'Failed to save tax record.');
    } finally {
      setSavingTax(false);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    try {
      await setDoc(
        doc(db, 'accounting_settings', 'primary'),
        { ...companyDraft, updatedAt: serverTimestamp() },
        { merge: true }
      );
      onNotify('success', 'Saved Accounting Settings & Default Account mappings.');
    } catch (err: any) {
      onNotify('error', err?.message || 'Failed to save settings.');
    } finally {
      setSavingSettings(false);
    }
  };

  // Tax Summary KPIs for Indonesian Taxation
  const taxSummary = useMemo(() => {
    const ppnOut = taxRecords
      .filter((t) => t.taxType === 'E_FAKTUR' && t.direction === 'KELUARAN')
      .reduce((s, t) => s + t.taxAmountIDR, 0);
    const ppnIn = taxRecords
      .filter((t) => t.taxType === 'E_FAKTUR' && t.direction === 'MASUKAN')
      .reduce((s, t) => s + t.taxAmountIDR, 0);
    const pphTotal = taxRecords
      .filter((t) => t.taxType === 'PPH_21' || t.taxType === 'PPH_23' || t.taxType === 'PPH_4_2')
      .reduce((s, t) => s + t.taxAmountIDR, 0);
    return { ppnOut, ppnIn, ppnNetPayable: ppnOut - ppnIn, pphTotal };
  }, [taxRecords]);

  // ===========================================================================
  // SECTION 6: INVENTORY (Items · Adjustment · Transfer · Job Costing / Assembly)
  // ===========================================================================
  if (section === 'acc-inventory') {
    const totalValuation = inventoryItems.reduce((s, i) => s + i.stockQty * i.unitCostIDR, 0);
    return (
      <div className="space-y-5">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-[#EFECE6] rounded-xl border border-[#E5E2DA] w-fit">
          {(
            [
              { id: 'items', label: `Items (${inventoryItems.length})` },
              { id: 'adjustment', label: 'Inventory Adjustment' },
              { id: 'transfer', label: 'Item Transfer' },
              { id: 'assembly', label: 'Job Costing / Assembly' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setInvTab(t.id)}
              className={cn(
                'px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap',
                invTab === t.id
                  ? 'bg-[#0F766E] text-white shadow-2xs'
                  : 'text-slate-600 hover:text-slate-950'
              )}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white border border-[#EBE9E2] rounded-xl p-4">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Tracked SKUs</p>
            <p className="text-2xl font-bold text-slate-950 tabular-nums mt-1">{inventoryItems.length}</p>
          </div>
          <div className="bg-white border border-[#EBE9E2] rounded-xl p-4">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Stock Valuation</p>
            <p className="text-2xl font-bold text-[#0F766E] tabular-nums mt-1">{formatIdr(totalValuation)}</p>
          </div>
          <div className="bg-white border border-[#EBE9E2] rounded-xl p-4">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Low Stock Alerts</p>
            <p className="text-2xl font-bold text-amber-700 tabular-nums mt-1">
              {inventoryItems.filter((i) => i.stockQty <= i.reorderLevel).length}
            </p>
          </div>
          <div className="bg-white border border-[#EBE9E2] rounded-xl p-4">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Stock Movements</p>
            <p className="text-2xl font-bold text-slate-950 tabular-nums mt-1">{inventoryMoves.length}</p>
          </div>
        </div>

        {invTab === 'items' ? (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <div className="lg:col-span-8 bg-white border border-[#EBE9E2] rounded-2xl overflow-hidden">
              <div className="px-4 py-3 border-b border-[#EBE9E2] bg-[#FAF9F6] text-sm font-bold text-slate-950">
                Stock Items Register
              </div>
              {inventoryItems.length === 0 ? (
                <p className="p-8 text-center text-xs text-slate-500">
                  No inventory items yet. Add F&amp;B ingredients, snorkel gear, or marine spares on the right.
                </p>
              ) : (
                <div className="divide-y divide-[#F0EFE9]">
                  {inventoryItems.map((it) => (
                    <div key={it.id} className="px-4 py-3 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-slate-950 truncate">
                          {it.name} <span className="font-mono text-xs text-slate-400">({it.sku})</span>
                        </p>
                        <p className="text-xs text-slate-500">
                          {it.category} · {it.warehouse}
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <div className="text-right tabular-nums">
                          <p className="text-sm font-bold text-slate-950">
                            {it.stockQty} {it.unit}
                          </p>
                          <p className="text-xs text-[#0F766E]">
                            Cost {formatIdr(it.unitCostIDR)} · Val {formatIdr(it.stockQty * it.unitCostIDR)}
                          </p>
                        </div>
                        {onDeleteRecord && (
                          <button
                            type="button"
                            onClick={() =>
                              onDeleteRecord(
                                'accounting_inventory_items',
                                it.id,
                                `Inventory Item ${it.sku} — ${it.name}`
                              )
                            }
                            title={canDirectDelete ? 'Delete Item' : 'Request Manager Delete Approval'}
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

            <form onSubmit={handleAddInventoryItem} className="lg:col-span-4 bg-white border border-[#EBE9E2] rounded-2xl p-5 space-y-3 h-fit">
              <h3 className="text-sm font-bold text-slate-950 flex items-center gap-2">
                <Package className="h-4 w-4 text-[#0F766E]" />
                <span>Add Inventory Item</span>
              </h3>
              <div className="grid grid-cols-2 gap-2">
                <input
                  required
                  value={invSku}
                  onChange={(e) => setInvSku(e.target.value)}
                  placeholder="SKU (e.g. FUEL-01)"
                  className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-mono uppercase outline-none focus:border-[#0F766E]"
                />
                <input
                  value={invUnit}
                  onChange={(e) => setInvUnit(e.target.value)}
                  placeholder="Unit (pcs/kg/L)"
                  className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs outline-none focus:border-[#0F766E]"
                />
              </div>
              <input
                required
                value={invName}
                onChange={(e) => setInvName(e.target.value)}
                placeholder="Item Name *"
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm outline-none focus:border-[#0F766E]"
              />
              <select
                value={invCat}
                onChange={(e) => setInvCat(e.target.value as any)}
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold outline-none cursor-pointer"
              >
                <option value="F&B Ingredients">F&amp;B Ingredients</option>
                <option value="Watersport Gear">Watersport Gear</option>
                <option value="Boat Spares">Boat Spares</option>
                <option value="Merchandise">Merchandise</option>
                <option value="Consumables">Consumables</option>
              </select>
              <select
                value={invWarehouse}
                onChange={(e) => setInvWarehouse(e.target.value as any)}
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold outline-none cursor-pointer"
              >
                <option value="Nusa Penida Beach Club">Nusa Penida Beach Club</option>
                <option value="Sanur Harbor">Sanur Harbor</option>
                <option value="Boat Workshop">Boat Workshop</option>
                <option value="Main Kitchen">Main Kitchen</option>
              </select>
              <div className="grid grid-cols-3 gap-2">
                <input
                  type="number"
                  value={invStock}
                  onChange={(e) => setInvStock(e.target.value)}
                  placeholder="Qty"
                  className="rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs font-bold tabular-nums outline-none"
                />
                <input
                  type="number"
                  value={invCost}
                  onChange={(e) => setInvCost(e.target.value)}
                  placeholder="Unit Cost"
                  className="rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs tabular-nums outline-none"
                />
                <input
                  type="number"
                  value={invSell}
                  onChange={(e) => setInvSell(e.target.value)}
                  placeholder="Sell Price"
                  className="rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs tabular-nums outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={savingInv}
                className="w-full py-2.5 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold cursor-pointer"
              >
                {savingInv ? 'Saving...' : 'Save Item'}
              </button>
            </form>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <div className="lg:col-span-5 bg-white border border-[#EBE9E2] rounded-2xl p-5 space-y-3 h-fit">
              <h3 className="text-sm font-bold text-slate-950 flex items-center gap-2">
                {invTab === 'transfer' ? (
                  <ArrowLeftRight className="h-4 w-4 text-[#0F766E]" />
                ) : invTab === 'assembly' ? (
                  <Layers className="h-4 w-4 text-[#0F766E]" />
                ) : (
                  <Sliders className="h-4 w-4 text-[#0F766E]" />
                )}
                <span>
                  {invTab === 'adjustment'
                    ? 'Record Inventory Adjustment (+/-)'
                    : invTab === 'transfer'
                    ? 'Warehouse Item Transfer'
                    : 'Job Costing / Production Assembly'}
                </span>
              </h3>
              <select
                value={moveItemId}
                onChange={(e) => setMoveItemId(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold outline-none cursor-pointer"
              >
                {inventoryItems.length === 0 ? (
                  <option value="">Add an item in Items tab first</option>
                ) : (
                  inventoryItems.map((it) => (
                    <option key={it.id} value={it.id}>
                      {it.sku} — {it.name} ({it.stockQty} {it.unit} · {it.warehouse})
                    </option>
                  ))
                )}
              </select>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="number"
                  value={moveQty}
                  onChange={(e) => setMoveQty(e.target.value)}
                  placeholder="Qty Delta (+/-)"
                  className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-bold tabular-nums outline-none"
                />
                {invTab === 'transfer' && (
                  <select
                    value={moveToWh}
                    onChange={(e) => setMoveToWh(e.target.value as any)}
                    className="rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs font-semibold outline-none cursor-pointer"
                  >
                    <option value="Sanur Harbor">Sanur Harbor</option>
                    <option value="Nusa Penida Beach Club">Nusa Penida Beach Club</option>
                    <option value="Boat Workshop">Boat Workshop</option>
                    <option value="Main Kitchen">Main Kitchen</option>
                  </select>
                )}
              </div>
              <input
                type="text"
                value={moveReason}
                onChange={(e) => setMoveReason(e.target.value)}
                placeholder={
                  invTab === 'assembly'
                    ? 'Job Costing Batch (e.g. 50 Pax Buffet Lunch Batch)'
                    : 'Reason / Stock Opname Ref...'
                }
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm outline-none focus:border-[#0F766E]"
              />
              <button
                type="button"
                disabled={savingMove || inventoryItems.length === 0}
                onClick={() =>
                  handleRecordInventoryMove(
                    invTab === 'adjustment'
                      ? 'ADJUSTMENT'
                      : invTab === 'transfer'
                      ? 'TRANSFER'
                      : 'ASSEMBLY'
                  )
                }
                className="w-full py-2.5 rounded-xl bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
              >
                {savingMove ? 'Posting...' : 'Post Stock Transaction'}
              </button>
            </div>

            <div className="lg:col-span-7 bg-white border border-[#EBE9E2] rounded-2xl overflow-hidden">
              <div className="px-4 py-3 border-b border-[#EBE9E2] bg-[#FAF9F6] text-sm font-bold text-slate-950">
                Inventory Movement History ({inventoryMoves.length})
              </div>
              {inventoryMoves.length === 0 ? (
                <p className="p-8 text-center text-xs text-slate-500">No stock adjustments, transfers, or assemblies yet.</p>
              ) : (
                <div className="divide-y divide-[#F0EFE9]">
                  {inventoryMoves.slice(0, 20).map((m) => (
                    <div key={m.id} className="px-4 py-3 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-slate-950 truncate">
                          {m.moveNo} · {m.itemName}
                        </p>
                        <p className="text-xs text-slate-500">
                          {m.date} · {m.moveType} · {m.reason}
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <div className="text-right tabular-nums">
                          <p className="text-sm font-bold text-[#0F766E]">
                            {m.qtyDelta > 0 ? `+${m.qtyDelta}` : m.qtyDelta}
                          </p>
                          <p className="text-xs text-slate-500">{formatIdr(m.totalCostIDR)}</p>
                        </div>
                        {onDeleteRecord && (
                          <button
                            type="button"
                            onClick={() =>
                              onDeleteRecord(
                                'accounting_inventory_moves',
                                m.id,
                                `Stock Move ${m.moveNo} — ${m.itemName}`
                              )
                            }
                            title={canDirectDelete ? 'Delete Stock Move' : 'Request Manager Delete Approval'}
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

  // ===========================================================================
  // SECTION 7: FIXED ASSETS (List · Asset & Tax Categories · Depreciation · Disposal)
  // ===========================================================================
  if (section === 'acc-fixed-assets') {
    return (
      <div className="space-y-5">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-[#EFECE6] rounded-xl border border-[#E5E2DA] w-fit">
          {(
            [
              { id: 'list', label: 'Fixed Asset List' },
              { id: 'tax-categories', label: 'Asset & Tax Categories' },
              { id: 'depreciation', label: 'Depreciation' },
              { id: 'disposal', label: 'Asset Disposal' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setFaTab(t.id)}
              className={cn(
                'px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap',
                faTab === t.id
                  ? 'bg-[#0F766E] text-white shadow-2xs'
                  : 'text-slate-600 hover:text-slate-950'
              )}
            >
              {t.label}
            </button>
          ))}
        </div>

        {(faTab === 'list' || faTab === 'depreciation') && (
          <FixedAssetsDepreciation
            canDirectDelete={canDirectDelete}
            onRequestDelete={onRequestDelete}
          />
        )}

        {faTab === 'tax-categories' && (
          <div className="bg-white border border-[#EBE9E2] rounded-2xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#EBE9E2] bg-[#FAF9F6]">
              <h3 className="text-sm font-bold text-slate-950">
                Indonesian Fiscal Asset &amp; Tax Depreciation Groups (UU PPh Pasal 11)
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Standard fiscal useful life and depreciation rates for boats, jetskis, vehicles, and buildings.
              </p>
            </div>
            <div className="divide-y divide-[#F0EFE9]">
              {INDONESIAN_ASSET_TAX_CATEGORIES.map((cat) => (
                <div key={cat.group} className="p-4 sm:px-5 grid grid-cols-1 md:grid-cols-12 gap-3 items-center">
                  <div className="md:col-span-4">
                    <p className="text-sm font-bold text-slate-950">{cat.group}</p>
                    <p className="text-xs text-[#0F766E] font-semibold tabular-nums mt-0.5">
                      Useful Life: {cat.usefulLifeYears} Years · SL {cat.straightLineRatePct}%/yr
                      {cat.decliningBalanceRatePct > 0 ? ` · DB ${cat.decliningBalanceRatePct}%/yr` : ''}
                    </p>
                  </div>
                  <div className="md:col-span-8 text-xs text-slate-600">{cat.examples}</div>
                </div>
              ))}
            </div>
          </div>
        )}

        {faTab === 'disposal' && (
          <form onSubmit={handlePostDisposal} className="bg-white border border-[#EBE9E2] rounded-2xl p-6 max-w-xl space-y-4">
            <h3 className="text-sm font-bold text-slate-950 flex items-center gap-2">
              <Trash2 className="h-4 w-4 text-[#0F766E]" />
              <span>Record Fixed Asset Disposal / Sale</span>
            </h3>
            <p className="text-xs text-slate-500">
              Automatically computes Gain or Loss on Disposal (Sale Proceeds − Net Book Value) and posts a balanced journal voucher.
            </p>
            <input
              required
              type="text"
              value={dispAssetName}
              onChange={(e) => setDispAssetName(e.target.value)}
              placeholder="Asset Name (e.g. Yamaha Jetski VX-02)"
              className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm outline-none focus:border-[#0F766E]"
            />
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-700">Net Book Value (IDR)</label>
                <input
                  type="number"
                  min={1}
                  value={dispBookVal}
                  onChange={(e) => setDispBookVal(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-bold tabular-nums outline-none"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-700">Sale Proceeds (IDR)</label>
                <input
                  type="number"
                  min={0}
                  value={dispSalePrice}
                  onChange={(e) => setDispSalePrice(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-bold tabular-nums outline-none"
                />
              </div>
            </div>
            <input
              type="text"
              value={dispNotes}
              onChange={(e) => setDispNotes(e.target.value)}
              placeholder="Buyer name or disposal notes..."
              className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm outline-none"
            />
            <button
              type="submit"
              disabled={savingDisp}
              className="px-5 py-2.5 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold cursor-pointer inline-flex items-center gap-2"
            >
              {savingDisp && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>Post Asset Disposal Journal</span>
            </button>
          </form>
        )}
      </div>
    );
  }

  // ===========================================================================
  // SECTION 8: INDONESIAN TAXATION (e-Faktur · PPh Withholding · SPT Masa)
  // ===========================================================================
  if (section === 'acc-tax') {
    const filteredTax = taxRecords.filter((t) =>
      taxTab === 'efaktur'
        ? t.taxType === 'E_FAKTUR'
        : taxTab === 'pph'
        ? t.taxType === 'PPH_21' || t.taxType === 'PPH_23' || t.taxType === 'PPH_4_2'
        : t.taxType === 'SPT_MASA'
    );

    return (
      <div className="space-y-5">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-[#EFECE6] rounded-xl border border-[#E5E2DA] w-fit">
          {(
            [
              { id: 'efaktur', label: 'e-Faktur Management (PPN 11%)' },
              { id: 'pph', label: 'Income Tax Withholding (PPh)' },
              { id: 'spt', label: 'Monthly Tax Return (SPT Masa)' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTaxTab(t.id)}
              className={cn(
                'px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap',
                taxTab === t.id
                  ? 'bg-[#0F766E] text-white shadow-2xs'
                  : 'text-slate-600 hover:text-slate-950'
              )}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white border border-[#EBE9E2] rounded-xl p-4">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">PPN Keluaran (Output)</p>
            <p className="text-xl font-bold text-slate-950 tabular-nums mt-1">{formatIdr(taxSummary.ppnOut)}</p>
          </div>
          <div className="bg-white border border-[#EBE9E2] rounded-xl p-4">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">PPN Masukan (Input)</p>
            <p className="text-xl font-bold text-slate-950 tabular-nums mt-1">{formatIdr(taxSummary.ppnIn)}</p>
          </div>
          <div className="bg-white border border-[#EBE9E2] rounded-xl p-4">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">PPN Kurang / Lebih Bayar</p>
            <p className="text-xl font-bold text-[#0F766E] tabular-nums mt-1">{formatIdr(taxSummary.ppnNetPayable)}</p>
          </div>
          <div className="bg-white border border-[#EBE9E2] rounded-xl p-4">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Total PPh Withheld</p>
            <p className="text-xl font-bold text-slate-950 tabular-nums mt-1">{formatIdr(taxSummary.pphTotal)}</p>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <form
            onSubmit={(e) => handleAddTaxRecord(e, taxTab)}
            className="lg:col-span-5 bg-white border border-[#EBE9E2] rounded-2xl p-5 space-y-3 h-fit"
          >
            <h3 className="text-sm font-bold text-slate-950 flex items-center gap-2">
              <FileCheck2 className="h-4 w-4 text-[#0F766E]" />
              <span>
                {taxTab === 'efaktur'
                  ? 'Register e-Faktur Pajak (PPN 11%)'
                  : taxTab === 'pph'
                  ? 'Record Bukti Potong PPh (21 / 23 / 4(2))'
                  : 'Log SPT Masa Filing & NTPN'}
              </span>
            </h3>

            <div className="grid grid-cols-2 gap-2">
              <input
                type="month"
                value={taxPeriod}
                onChange={(e) => setTaxPeriod(e.target.value)}
                className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm tabular-nums outline-none"
              />
              <input
                type="text"
                value={taxDocNo}
                onChange={(e) => setTaxDocNo(e.target.value)}
                placeholder={taxTab === 'efaktur' ? 'NSFP 010.008-26...' : 'Doc / Bukti Potong No'}
                className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-mono outline-none"
              />
            </div>

            {taxTab === 'efaktur' && (
              <select
                value={taxDirection}
                onChange={(e) => setTaxDirection(e.target.value as any)}
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold outline-none cursor-pointer"
              >
                <option value="KELUARAN">Faktur Pajak Keluaran (Sales Output VAT 11%)</option>
                <option value="MASUKAN">Faktur Pajak Masukan (Purchase Input VAT 11%)</option>
              </select>
            )}

            {taxTab === 'pph' && (
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={pphType}
                  onChange={(e) => {
                    const next = e.target.value as any;
                    setPphType(next);
                    setPphRate(next === 'PPH_23' ? '2' : next === 'PPH_4_2' ? '0.5' : '5');
                  }}
                  className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold outline-none cursor-pointer"
                >
                  <option value="PPH_23">PPh Pasal 23 (Jasa/Charter 2%)</option>
                  <option value="PPH_21">PPh Pasal 21 (Payroll / Guide)</option>
                  <option value="PPH_4_2">PPh Pasal 4(2) Final (0.5% / 10%)</option>
                </select>
                <input
                  type="number"
                  step="0.5"
                  value={pphRate}
                  onChange={(e) => setPphRate(e.target.value)}
                  placeholder="Rate %"
                  className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-bold tabular-nums outline-none"
                />
              </div>
            )}

            {taxTab !== 'spt' && (
              <>
                <input
                  required
                  type="text"
                  value={taxParty}
                  onChange={(e) => setTaxParty(e.target.value)}
                  placeholder="Taxpayer / Counterparty Name *"
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm outline-none"
                />
                <input
                  type="text"
                  value={taxNpwp}
                  onChange={(e) => setTaxNpwp(e.target.value)}
                  placeholder="NPWP 16-digit"
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-mono outline-none"
                />
              </>
            )}

            <input
              required
              type="number"
              min={0}
              value={taxBase}
              onChange={(e) => setTaxBase(e.target.value)}
              placeholder={taxTab === 'spt' ? 'Total Tax Payable Settled (IDR)' : 'Tax Base / DPP (IDR)'}
              className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-bold tabular-nums outline-none"
            />

            {taxTab === 'spt' && (
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  value={sptBilling}
                  onChange={(e) => setSptBilling(e.target.value)}
                  placeholder="Kode Billing (ID Billing)"
                  className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-mono outline-none"
                />
                <input
                  type="text"
                  value={sptNtpn}
                  onChange={(e) => setSptNtpn(e.target.value)}
                  placeholder="NTPN Receipt Code"
                  className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-mono outline-none"
                />
              </div>
            )}

            <button
              type="submit"
              disabled={savingTax}
              className="w-full py-2.5 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold cursor-pointer"
            >
              {savingTax ? 'Saving...' : 'Save Tax Record'}
            </button>
          </form>

          <div className="lg:col-span-7 bg-white border border-[#EBE9E2] rounded-2xl overflow-hidden">
            <div className="px-4 py-3 border-b border-[#EBE9E2] bg-[#FAF9F6] text-sm font-bold text-slate-950">
              Registered Tax Documents ({filteredTax.length})
            </div>
            {filteredTax.length === 0 ? (
              <p className="p-8 text-center text-xs text-slate-500">
                No tax filings logged in this tab yet.
              </p>
            ) : (
              <div className="divide-y divide-[#F0EFE9]">
                {filteredTax.map((t) => (
                  <div key={t.id} className="px-4 py-3 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-slate-950 truncate">
                        <span className="font-mono text-xs text-[#0F766E]">{t.docNo}</span> · {t.counterpartyName}
                      </p>
                      <p className="text-xs text-slate-500 tabular-nums">
                        Masa {t.taxPeriod} · {t.direction} · DPP {formatIdr(t.taxBaseIDR)}
                        {t.ntpn ? ` · NTPN ${t.ntpn}` : ''}
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <div className="text-right tabular-nums">
                        <p className="text-sm font-bold text-slate-950">{formatIdr(t.taxAmountIDR)}</p>
                        <p className="text-[11px] font-semibold text-emerald-700">{t.status}</p>
                      </div>
                      {onDeleteRecord && (
                        <button
                          type="button"
                          onClick={() =>
                            onDeleteRecord(
                              'accounting_tax_records',
                              t.id,
                              `Tax Record ${t.docNo} — ${t.counterpartyName}`
                            )
                          }
                          title={canDirectDelete ? 'Delete Tax Record' : 'Request Manager Delete Approval'}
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
      </div>
    );
  }

  // ===========================================================================
  // SECTION 9: REPORTS (Core Financial Statements · GL Reports · Operational Reports)
  // ===========================================================================
  if (section === 'acc-reports') {
    const divisionStats = (['01', '02', '03', '04'] as const).map((div) => {
      const divNames: Record<string, string> = {
        '01': 'Div 01 · Boat',
        '02': 'Div 02 · F&B / Restaurant',
        '03': 'Div 03 · Watersport',
        '04': 'Div 04 · Tour & Package',
      };
      const rev = Math.abs(accountBalances[`4-${div}-01`] || 0);
      const cogs = Math.abs(accountBalances[`5-${div}-01`] || 0);
      return { div, label: divNames[div], rev, cogs, profit: rev - cogs };
    });

    return (
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-[#EFECE6] rounded-xl border border-[#E5E2DA]">
            {(
              [
                { id: 'core', label: 'Core Financial Statements' },
                { id: 'gl', label: 'General Ledger Reports' },
                { id: 'operational', label: 'Operational Reports' },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setRepTab(t.id)}
                className={cn(
                  'px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap',
                  repTab === t.id
                    ? 'bg-[#0F766E] text-white shadow-2xs'
                    : 'text-slate-600 hover:text-slate-950'
                )}
              >
                {t.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Print / Export PDF</span>
          </button>
        </div>

        {repTab === 'core' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {/* Income Statement */}
            <div className="bg-white border border-[#EBE9E2] rounded-2xl p-5 space-y-3">
              <h3 className="text-sm font-bold text-slate-950">
                Profit &amp; Loss Statement (Laporan Laba Rugi)
              </h3>
              <div className="divide-y divide-[#F0EFE9] text-sm">
                <div className="py-2 flex justify-between font-semibold">
                  <span>Operating Revenue (Pendapatan)</span>
                  <span className="tabular-nums">{formatIdr(financialTotals.revenueIDR)}</span>
                </div>
                <div className="py-2 flex justify-between text-slate-600">
                  <span>Cost of Goods Sold (HPP)</span>
                  <span className="tabular-nums">({formatIdr(financialTotals.cogsIDR)})</span>
                </div>
                <div className="py-2 flex justify-between font-bold text-slate-950 bg-slate-50 px-2 rounded">
                  <span>Gross Profit (Laba Kotor)</span>
                  <span className="tabular-nums">{formatIdr(financialTotals.grossProfitIDR)}</span>
                </div>
                <div className="py-2 flex justify-between text-slate-600">
                  <span>Operating Expenses (Beban Operasional)</span>
                  <span className="tabular-nums">({formatIdr(financialTotals.expensesIDR)})</span>
                </div>
                <div className="py-2.5 flex justify-between font-bold text-base text-[#0F766E]">
                  <span>Net Profit (Laba Bersih)</span>
                  <span className="tabular-nums">{formatIdr(financialTotals.netProfitIDR)}</span>
                </div>
              </div>
            </div>

            {/* Balance Sheet */}
            <div className="bg-white border border-[#EBE9E2] rounded-2xl p-5 space-y-3">
              <h3 className="text-sm font-bold text-slate-950">Balance Sheet (Neraca Keuangan)</h3>
              <div className="divide-y divide-[#F0EFE9] text-sm">
                <div className="py-2 flex justify-between text-slate-600">
                  <span>Cash &amp; Bank</span>
                  <span className="tabular-nums">{formatIdr(financialTotals.cashAndBankIDR)}</span>
                </div>
                <div className="py-2 flex justify-between text-slate-600">
                  <span>Accounts Receivable &amp; Inventory</span>
                  <span className="tabular-nums">
                    {formatIdr(financialTotals.arBalanceIDR + financialTotals.inventoryIDR)}
                  </span>
                </div>
                <div className="py-2 flex justify-between text-slate-600">
                  <span>Fixed Assets (Net)</span>
                  <span className="tabular-nums">{formatIdr(financialTotals.fixedAssetsNetIDR)}</span>
                </div>
                <div className="py-2 flex justify-between font-bold bg-slate-50 px-2 rounded">
                  <span>Total Assets</span>
                  <span className="tabular-nums">{formatIdr(financialTotals.totalAssetsIDR)}</span>
                </div>
                <div className="py-2 flex justify-between text-slate-600">
                  <span>Total Liabilities (AP + Tax + NFC Deposits)</span>
                  <span className="tabular-nums">{formatIdr(financialTotals.totalLiabilitiesIDR)}</span>
                </div>
                <div className="py-2 flex justify-between font-bold text-[#0F766E]">
                  <span>Total Equity</span>
                  <span className="tabular-nums">{formatIdr(financialTotals.totalEquityIDR)}</span>
                </div>
              </div>
            </div>
          </div>
        )}

        {repTab === 'gl' && (
          <div className="bg-white border border-[#EBE9E2] rounded-2xl overflow-hidden">
            <div className="px-4 py-3 border-b border-[#EBE9E2] bg-[#FAF9F6] text-sm font-bold text-slate-950">
              Trial Balance (Neraca Saldo)
            </div>
            <div className="divide-y divide-[#F0EFE9]">
              <div className="hidden sm:grid sm:grid-cols-12 gap-2 px-4 py-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500 bg-slate-50">
                <div className="col-span-2">Code</div>
                <div className="col-span-4">Account</div>
                <div className="col-span-3 text-right">Debit</div>
                <div className="col-span-3 text-right">Credit</div>
              </div>
              {coaAccounts.map((acc) => {
                const bal = accountBalances[acc.code] ?? acc.openingBalanceIDR;
                const isDebitNormal =
                  acc.category === 'ASSET' || acc.category === 'COGS' || acc.category === 'EXPENSE';
                const debitCol = isDebitNormal && bal >= 0 ? bal : !isDebitNormal && bal < 0 ? Math.abs(bal) : 0;
                const creditCol = !isDebitNormal && bal >= 0 ? bal : isDebitNormal && bal < 0 ? Math.abs(bal) : 0;
                return (
                  <div key={acc.id} className="grid grid-cols-1 sm:grid-cols-12 gap-2 px-4 py-2.5 text-xs items-center">
                    <div className="sm:col-span-2 font-mono font-bold text-slate-700">{acc.code}</div>
                    <div className="sm:col-span-4 font-semibold text-slate-900 truncate">{acc.name}</div>
                    <div className="sm:col-span-3 sm:text-right tabular-nums text-slate-700">
                      {debitCol > 0 ? formatIdr(debitCol) : '—'}
                    </div>
                    <div className="sm:col-span-3 sm:text-right tabular-nums text-slate-700">
                      {creditCol > 0 ? formatIdr(creditCol) : '—'}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {repTab === 'operational' && (
          <div className="space-y-5">
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              <div className="bg-white border border-[#EBE9E2] rounded-2xl p-5 space-y-3">
                <h3 className="text-sm font-bold text-slate-950">Profitability by Business Division</h3>
                <div className="divide-y divide-[#F0EFE9] text-sm">
                  {divisionStats.map((d) => (
                    <div key={d.div} className="py-2.5 flex items-center justify-between gap-2">
                      <div>
                        <p className="font-semibold text-slate-950">{d.label}</p>
                        <p className="text-xs text-slate-500 tabular-nums">
                          Rev {formatIdr(d.rev)} · COGS {formatIdr(d.cogs)}
                        </p>
                      </div>
                      <span className="font-bold text-[#0F766E] tabular-nums">{formatIdr(d.profit)}</span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="bg-white border border-[#EBE9E2] rounded-2xl p-5 space-y-3">
                <h3 className="text-sm font-bold text-slate-950">AR / AP Aging Summary</h3>
              <div className="divide-y divide-[#F0EFE9] text-sm tabular-nums">
                <div className="py-2.5 flex justify-between">
                  <span className="text-slate-600">Open Sales Invoices (AR)</span>
                  <span className="font-bold text-slate-950">
                    {tradeDocs.filter((d) => d.docType === 'SALES_INVOICE' && d.status !== 'PAID').length} docs ·{' '}
                    {formatIdr(financialTotals.arBalanceIDR)}
                  </span>
                </div>
                <div className="py-2.5 flex justify-between">
                  <span className="text-slate-600">Open Purchase Invoices (AP)</span>
                  <span className="font-bold text-slate-950">
                    {tradeDocs.filter((d) => d.docType === 'PURCHASE_INVOICE' && d.status !== 'PAID').length} docs ·{' '}
                    {formatIdr(financialTotals.apBalanceIDR)}
                  </span>
                </div>
                <div className="py-2.5 flex justify-between">
                  <span className="text-slate-600">Active Wristband Point Liability</span>
                  <span className="font-bold text-[#0F766E]">{formatIdr(financialTotals.nfcLiabilityIDR)}</span>
                </div>
              </div>
            </div>
            </div>

            <div className="bg-white border border-[#EBE9E2] rounded-2xl overflow-hidden">
              <div className="px-5 py-3.5 border-b border-[#EBE9E2] bg-[#FAF9F6] flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-950">
                    Itemized Revenue Allocation (By Individual Package Item &amp; Service)
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Breaks down every package booking into individual Boat, F&amp;B, Watersport, and Tour revenue lines.
                  </p>
                </div>
                <span className="text-xs font-bold text-[#0F766E] tabular-nums">
                  {formatIdr(itemizedRevenueRows.reduce((s, r) => s + r.totalAllocatedIDR, 0))}
                </span>
              </div>
              {itemizedRevenueRows.length === 0 ? (
                <p className="p-6 text-center text-xs text-slate-500">
                  No itemized booking revenue recorded yet.
                </p>
              ) : (
                <div className="divide-y divide-[#F0EFE9]">
                  <div className="hidden sm:grid sm:grid-cols-12 gap-2 px-5 py-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500 bg-slate-50">
                    <div className="col-span-5">Item / Service</div>
                    <div className="col-span-2">COA Account</div>
                    <div className="col-span-2 text-right">Qty / Bookings</div>
                    <div className="col-span-3 text-right">Allocated Revenue</div>
                  </div>
                  {itemizedRevenueRows.map((row) => (
                    <div
                      key={row.key}
                      className="grid grid-cols-1 sm:grid-cols-12 gap-1.5 sm:gap-2 px-5 py-3 text-xs items-center"
                    >
                      <div className="sm:col-span-5 min-w-0">
                        <p className="font-semibold text-slate-950 truncate">{row.label}</p>
                        {row.packages.length > 0 && (
                          <p className="text-[11px] text-slate-500 truncate">
                            Package: {row.packages.join(', ')}
                          </p>
                        )}
                      </div>
                      <div className="sm:col-span-2 font-mono text-slate-700">
                        {row.accountCode} · Div {row.divisionCode}
                      </div>
                      <div className="sm:col-span-2 sm:text-right text-slate-600 tabular-nums">
                        {row.totalQty}x ({row.bookingCount} bkg)
                      </div>
                      <div className="sm:col-span-3 sm:text-right font-bold text-slate-950 tabular-nums">
                        {formatIdr(row.totalAllocatedIDR)}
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

  // ===========================================================================
  // SECTION 10: SETTINGS & UTILITIES (Company Profile · Roles · Default Accounts · Audit Trail)
  // ===========================================================================
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-1 p-1 bg-[#EFECE6] rounded-xl border border-[#E5E2DA] w-fit">
        {(
          [
            { id: 'company', label: 'Company Profile', managerOnly: false },
            { id: 'default-accounts', label: 'Default Accounts', managerOnly: false },
            { id: 'roles', label: 'User Roles & Permissions', managerOnly: true },
            { id: 'audit', label: 'Audit Trail', managerOnly: true },
          ] as const
        )
          .filter((t) => !t.managerOnly || canDirectDelete)
          .map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setSetTab(t.id)}
              className={cn(
                'px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap',
                setTab === t.id
                  ? 'bg-[#0F766E] text-white shadow-2xs'
                  : 'text-slate-600 hover:text-slate-950'
              )}
            >
              {t.label}
            </button>
          ))}
      </div>

      {setTab === 'company' && (
        <form onSubmit={handleSaveSettings} className="bg-white border border-[#EBE9E2] rounded-2xl p-6 max-w-2xl space-y-4">
          <h3 className="text-sm font-bold text-slate-950 flex items-center gap-2">
            <Building2 className="h-4 w-4 text-[#0F766E]" />
            <span>Entity &amp; Fiscal Company Profile</span>
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-semibold text-slate-700">Legal Entity Name</label>
              <input
                value={companyDraft.companyName}
                onChange={(e) => setCompanyDraft({ ...companyDraft, companyName: e.target.value })}
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm outline-none focus:border-[#0F766E]"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-semibold text-slate-700">Company NPWP</label>
              <input
                value={companyDraft.npwp}
                onChange={(e) => setCompanyDraft({ ...companyDraft, npwp: e.target.value })}
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-mono outline-none focus:border-[#0F766E]"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-semibold text-slate-700">PKP Confirmation Number</label>
              <input
                value={companyDraft.pkpNumber}
                onChange={(e) => setCompanyDraft({ ...companyDraft, pkpNumber: e.target.value })}
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-mono outline-none focus:border-[#0F766E]"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-semibold text-slate-700">Base Currency</label>
              <input
                value={companyDraft.baseCurrency}
                onChange={(e) => setCompanyDraft({ ...companyDraft, baseCurrency: e.target.value })}
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm outline-none"
              />
            </div>
          </div>
          <div className="space-y-1">
            <label className="text-xs font-semibold text-slate-700">Registered Tax Address</label>
            <input
              value={companyDraft.address}
              onChange={(e) => setCompanyDraft({ ...companyDraft, address: e.target.value })}
              className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm outline-none focus:border-[#0F766E]"
            />
          </div>
          <button
            type="submit"
            disabled={savingSettings}
            className="px-5 py-2.5 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold cursor-pointer"
          >
            {savingSettings ? 'Saving...' : 'Save Company Profile'}
          </button>
        </form>
      )}

      {setTab === 'company' && isSuperAdmin && onOpenResetModal && (
        <div className="bg-rose-50/70 border border-rose-200 rounded-2xl p-6 max-w-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <h4 className="text-sm font-bold text-rose-950">Clean Up All Accounting Data to Rp 0</h4>
            <p className="text-xs text-rose-900/80 leading-relaxed">
              Permanently wipe all journals, invoices, vendor bills, cash/bank vouchers, budgets,
              inventory valuations, tax filings, fixed assets, and payouts so all ledger figures
              start at Rp 0.
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenResetModal}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold cursor-pointer shrink-0"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Reset Accounting to Rp 0</span>
          </button>
        </div>
      )}

      {setTab === 'roles' && canDirectDelete && (
        <RbacRoleManager
          currentUserProfile={currentUserProfile || null}
          users={[]}
          onOpenUserDirectory={() => {}}
        />
      )}

      {setTab === 'default-accounts' && (
        <form onSubmit={handleSaveSettings} className="bg-white border border-[#EBE9E2] rounded-2xl p-6 max-w-3xl space-y-4">
          <h3 className="text-sm font-bold text-slate-950 flex items-center gap-2">
            <Settings className="h-4 w-4 text-[#0F766E]" />
            <span>Default Auto-Journal Account Mapping</span>
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {(
              [
                ['cashAccount', 'Default Cash Account'],
                ['bankAccount', 'Default Bank Account'],
                ['arAccount', 'Accounts Receivable (Piutang)'],
                ['apAccount', 'Accounts Payable (Utang)'],
                ['salesBoatAccount', 'Revenue — Boat (Div 01)'],
                ['salesFnbAccount', 'Revenue — F&B (Div 02)'],
                ['salesWatersportAccount', 'Revenue — Watersport (Div 03)'],
                ['salesTourAccount', 'Revenue — Tour / Package (Div 04)'],
                ['cogsAccount', 'Default COGS (HPP)'],
                ['inventoryAccount', 'Default Inventory Asset'],
                ['ppnKeluaranAccount', 'PPN Keluaran (Output VAT 11%)'],
                ['ppnMasukanAccount', 'PPN Masukan (Input VAT 11%)'],
              ] as Array<[keyof AccountingSettingsDoc['defaultAccounts'], string]>
            ).map(([key, label]) => (
              <div key={key} className="space-y-1">
                <label className="text-xs font-semibold text-slate-700">{label}</label>
                <select
                  value={companyDraft.defaultAccounts[key]}
                  onChange={(e) =>
                    setCompanyDraft({
                      ...companyDraft,
                      defaultAccounts: {
                        ...companyDraft.defaultAccounts,
                        [key]: e.target.value,
                      },
                    })
                  }
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold outline-none cursor-pointer"
                >
                  {coaAccounts.map((a) => (
                    <option key={a.id} value={a.code}>
                      {a.code} — {a.name}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </div>
          <button
            type="submit"
            disabled={savingSettings}
            className="px-5 py-2.5 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold cursor-pointer"
          >
            {savingSettings ? 'Saving...' : 'Save Default Accounts'}
          </button>
        </form>
      )}

      {setTab === 'audit' && canDirectDelete && (
        <SystemLogsView currentUserProfile={currentUserProfile || null} />
      )}
    </div>
  );
}
