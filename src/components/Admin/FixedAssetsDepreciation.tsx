import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  Calculator,
  CheckCircle2,
  Play,
  Plus,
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
  updateDoc,
} from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { cn } from '../../lib/utils';
import {
  calculateMonthlyDepreciation,
  DIVISION_MAP,
  DivisionCode,
  ERP_DIVISIONS,
  FixedAssetDoc,
  getDivisionAssetAccounts,
  roundMoney,
  runMonthlyDepreciationBatch,
  seedStarterFixedAssets,
  todayLocalYmd,
} from '../../lib/erpBlueprintEngine';

export interface FixedAssetsDepreciationProps {
  canDirectDelete?: boolean;
}

function formatIdr(amount: number): string {
  return `Rp ${Math.round(Number(amount || 0)).toLocaleString('id-ID')}`;
}

export const FixedAssetsDepreciation: React.FC<FixedAssetsDepreciationProps> = ({
  canDirectDelete = false,
}) => {
  const [assets, setAssets] = useState<FixedAssetDoc[]>([]);
  const [divisionFilter, setDivisionFilter] = useState<'ALL' | DivisionCode>('ALL');
  const [periodMonth, setPeriodMonth] = useState(() => todayLocalYmd().slice(0, 7));
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Add asset form state
  const [showForm, setShowForm] = useState(false);
  const [assetCode, setAssetCode] = useState('');
  const [name, setName] = useState('');
  const [divisionCode, setDivisionCode] = useState<DivisionCode>('01');
  const [acquisitionDate, setAcquisitionDate] = useState(() => todayLocalYmd());
  const [acquisitionCost, setAcquisitionCost] = useState('250000000');
  const [salvageValue, setSalvageValue] = useState('25000000');
  const [usefulLifeMonths, setUsefulLifeMonths] = useState('60');
  const [notes, setNotes] = useState('');

  useEffect(() => {
    const unsub = onSnapshot(
      query(collection(db, 'fixed_assets'), limit(200)),
      (snap) => {
        const list = snap.docs.map(
          (d) => ({ id: d.id, ...(d.data() as any) }) as FixedAssetDoc
        );
        list.sort((a, b) => (a.divisionCode || '').localeCompare(b.divisionCode || ''));
        setAssets(list);
      },
      () => {}
    );
    return () => unsub();
  }, []);

  const filteredAssets = useMemo(
    () =>
      divisionFilter === 'ALL'
        ? assets
        : assets.filter((a) => a.divisionCode === divisionFilter),
    [assets, divisionFilter]
  );

  const summary = useMemo(() => {
    let totalCost = 0;
    let totalAccum = 0;
    let totalNbv = 0;
    let monthlyChargeTotal = 0;
    let pendingThisMonthCount = 0;

    const byDivision: Record<
      DivisionCode,
      { count: number; cost: number; accum: number; nbv: number; monthly: number }
    > = {
      '00': { count: 0, cost: 0, accum: 0, nbv: 0, monthly: 0 },
      '01': { count: 0, cost: 0, accum: 0, nbv: 0, monthly: 0 },
      '02': { count: 0, cost: 0, accum: 0, nbv: 0, monthly: 0 },
      '03': { count: 0, cost: 0, accum: 0, nbv: 0, monthly: 0 },
      '04': { count: 0, cost: 0, accum: 0, nbv: 0, monthly: 0 },
    };

    for (const a of assets) {
      if (a.status !== 'ACTIVE') continue;
      const calc = calculateMonthlyDepreciation(a);
      totalCost += a.acquisitionCost;
      totalAccum += a.accumulatedDepreciation;
      totalNbv += calc.netBookValue;
      monthlyChargeTotal += calc.nextMonthlyCharge;
      if (a.lastDepreciatedMonth !== periodMonth && calc.nextMonthlyCharge > 0) {
        pendingThisMonthCount += 1;
      }

      const d = byDivision[a.divisionCode || '00'];
      d.count += 1;
      d.cost += a.acquisitionCost;
      d.accum += a.accumulatedDepreciation;
      d.nbv += calc.netBookValue;
      d.monthly += calc.nextMonthlyCharge;
    }

    return {
      totalCost,
      totalAccum,
      totalNbv,
      monthlyChargeTotal,
      pendingThisMonthCount,
      byDivision,
    };
  }, [assets, periodMonth]);

  const handleSeedAssets = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const count = await seedStarterFixedAssets();
      setNotice({
        type: 'success',
        text: `Loaded ${count} starter fixed assets across Boat, Restoran, Watersport, and Tour divisions.`,
      });
    } catch (err: any) {
      setNotice({ type: 'error', text: err?.message || 'Failed to load starter fixed assets.' });
    } finally {
      setBusy(false);
    }
  };

  const handleCreateAsset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setNotice(null);
    try {
      const id = `ast_${Date.now().toString(36)}`;
      const accts = getDivisionAssetAccounts(divisionCode);
      await setDoc(doc(db, 'fixed_assets', id), {
        id,
        assetCode: (assetCode.trim() || `AST-${divisionCode}-${Date.now().toString().slice(-3)}`).toUpperCase(),
        name: name.trim(),
        divisionCode,
        acquisitionDate,
        acquisitionCost: roundMoney(Number(acquisitionCost || 0)),
        salvageValue: roundMoney(Number(salvageValue || 0)),
        usefulLifeMonths: Math.max(1, Math.round(Number(usefulLifeMonths || 12))),
        accumulatedDepreciation: 0,
        assetAccountId: accts.assetAccountId,
        accumDepAccountId: accts.accumDepAccountId,
        depExpenseAccountId: accts.depExpenseAccountId,
        status: 'ACTIVE',
        notes: notes.trim(),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      setNotice({ type: 'success', text: `Registered fixed asset "${name.trim()}" in Division ${divisionCode}.` });
      setAssetCode('');
      setName('');
      setNotes('');
      setShowForm(false);
    } catch (err: any) {
      setNotice({ type: 'error', text: err?.message || 'Failed to register fixed asset.' });
    } finally {
      setBusy(false);
    }
  };

  const handleRunMonthlyDepreciation = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const result = await runMonthlyDepreciationBatch(assets, periodMonth);
      if (result.processedCount === 0) {
        setNotice({
          type: 'error',
          text: `No pending assets to depreciate for ${periodMonth} (already posted or fully depreciated).`,
        });
      } else {
        setNotice({
          type: 'success',
          text: `Posted ${result.processedCount} straight-line depreciation journals for ${periodMonth} totaling ${formatIdr(
            result.totalDepreciationIDR
          )} into the double-entry ledger.`,
        });
      }
    } catch (err: any) {
      setNotice({ type: 'error', text: err?.message || 'Monthly depreciation run failed.' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="max-w-7xl mx-auto space-y-5 tabular-nums">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold text-slate-500">
            Module 5 · Straight-Line Depreciation per Profit Center (00–04)
          </p>
          <h1 className="text-2xl font-bold tracking-tight text-slate-950 mt-0.5">
            Fixed Assets &amp; Monthly Depreciation
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {assets.length === 0 && (
            <button
              type="button"
              disabled={busy}
              onClick={handleSeedAssets}
              className="px-3.5 py-2 rounded-xl bg-white border border-[#E2E0D8] hover:border-slate-300 text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Sparkles className="h-3.5 w-3.5 text-[#0F766E]" />
              <span>Load Starter Assets</span>
            </button>
          )}
          <input
            type="month"
            value={periodMonth}
            onChange={(e) => setPeriodMonth(e.target.value)}
            className="px-3 py-2 rounded-xl bg-white border border-[#E2E0D8] text-xs font-semibold text-slate-800"
            aria-label="Depreciation Period Month"
          />
          <button
            type="button"
            disabled={busy || summary.pendingThisMonthCount === 0}
            onClick={handleRunMonthlyDepreciation}
            className="px-3.5 py-2 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5" />
            <span>
              Run Depreciation {periodMonth} ({summary.pendingThisMonthCount})
            </span>
          </button>
          <button
            type="button"
            onClick={() => setShowForm((v) => !v)}
            className="px-3.5 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Register Asset</span>
          </button>
        </div>
      </div>

      {/* Notice */}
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

      {/* KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-[#EBE9E2] rounded-2xl p-4">
          <div className="text-xs font-semibold text-slate-500">Total Acquisition Cost</div>
          <div className="text-xl font-bold text-slate-950 mt-1 truncate">
            {formatIdr(summary.totalCost)}
          </div>
          <div className="text-xs text-slate-500 mt-0.5">{assets.length} registered assets</div>
        </div>
        <div className="bg-white border border-[#EBE9E2] rounded-2xl p-4">
          <div className="text-xs font-semibold text-slate-500">Accumulated Depreciation</div>
          <div className="text-xl font-bold text-slate-950 mt-1 truncate">
            {formatIdr(summary.totalAccum)}
          </div>
          <div className="text-xs text-slate-500 mt-0.5">Posted to 1-XX-19 accounts</div>
        </div>
        <div className="bg-white border border-[#EBE9E2] rounded-2xl p-4">
          <div className="text-xs font-semibold text-slate-500">Net Book Value (NBV)</div>
          <div className="text-xl font-bold text-[#0F766E] mt-1 truncate">
            {formatIdr(summary.totalNbv)}
          </div>
          <div className="text-xs text-slate-500 mt-0.5">Active balance sheet value</div>
        </div>
        <div className="bg-white border border-[#EBE9E2] rounded-2xl p-4">
          <div className="text-xs font-semibold text-slate-500">Monthly Depreciation Run</div>
          <div className="text-xl font-bold text-slate-950 mt-1 truncate">
            {formatIdr(summary.monthlyChargeTotal)}
          </div>
          <div className="text-xs text-slate-500 mt-0.5">
            {summary.pendingThisMonthCount} pending for {periodMonth}
          </div>
        </div>
      </div>

      {/* Add Asset Form */}
      {showForm && (
        <form
          onSubmit={handleCreateAsset}
          className="bg-white border border-[#EBE9E2] rounded-2xl p-5 space-y-4"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-slate-950 flex items-center gap-1.5">
              <Calculator className="h-4 w-4 text-[#0F766E]" />
              <span>Register Fixed Asset (Straight-Line)</span>
            </h2>
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className="text-xs font-semibold text-slate-500 hover:text-slate-900 cursor-pointer"
            >
              Cancel
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Asset Code</label>
              <input
                value={assetCode}
                onChange={(e) => setAssetCode(e.target.value)}
                placeholder="AST-01-002"
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs"
              />
            </div>
            <div className="lg:col-span-2">
              <label className="block text-xs font-semibold text-slate-600 mb-1">Asset Name *</label>
              <input
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Fastboat Caspla 02 / Chiller / Jet Ski"
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Division</label>
              <select
                value={divisionCode}
                onChange={(e) => setDivisionCode(e.target.value as DivisionCode)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs bg-white"
              >
                {ERP_DIVISIONS.map((d) => (
                  <option key={d.code} value={d.code}>
                    {d.code} — {d.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Acquisition Date</label>
              <input
                type="date"
                value={acquisitionDate}
                onChange={(e) => setAcquisitionDate(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Acquisition Cost (IDR)
              </label>
              <input
                type="number"
                min="0"
                value={acquisitionCost}
                onChange={(e) => setAcquisitionCost(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Salvage / Residual Value (IDR)
              </label>
              <input
                type="number"
                min="0"
                value={salvageValue}
                onChange={(e) => setSalvageValue(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Useful Life (Months)
              </label>
              <input
                type="number"
                min="1"
                value={usefulLifeMonths}
                onChange={(e) => setUsefulLifeMonths(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#F1EFE9]">
            <div className="text-xs font-semibold text-slate-700">
              Calculated Monthly Depreciation:{' '}
              <span className="text-[#0F766E] font-bold">
                {formatIdr(
                  calculateMonthlyDepreciation({
                    acquisitionCost: Number(acquisitionCost || 0),
                    salvageValue: Number(salvageValue || 0),
                    usefulLifeMonths: Number(usefulLifeMonths || 1),
                    accumulatedDepreciation: 0,
                  }).monthlyRate
                )}{' '}
                / month
              </span>
            </div>
            <button
              type="submit"
              disabled={busy}
              className="px-4 py-2 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
            >
              {busy ? 'Saving...' : 'Save Asset'}
            </button>
          </div>
        </form>
      )}

      {/* Division Filter Bar */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setDivisionFilter('ALL')}
          className={cn(
            'px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors',
            divisionFilter === 'ALL'
              ? 'bg-slate-950 text-white'
              : 'bg-white border border-[#EBE9E2] text-slate-600 hover:text-slate-950'
          )}
        >
          All Divisions ({assets.length})
        </button>
        {ERP_DIVISIONS.map((d) => (
          <button
            key={d.code}
            type="button"
            onClick={() => setDivisionFilter(d.code)}
            className={cn(
              'px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors',
              divisionFilter === d.code
                ? 'bg-[#0F766E] text-white'
                : 'bg-white border border-[#EBE9E2] text-slate-600 hover:text-slate-950'
            )}
          >
            {d.code} {d.shortName} ({summary.byDivision[d.code].count})
          </button>
        ))}
      </div>

      {/* Asset Register Table */}
      <div className="bg-white border border-[#EBE9E2] rounded-2xl p-5">
        {filteredAssets.length === 0 ? (
          <div className="py-10 text-center space-y-2">
            <Building2 className="h-8 w-8 text-slate-300 mx-auto" />
            <p className="text-sm font-semibold text-slate-700">No fixed assets in this view</p>
            <p className="text-xs text-slate-500">
              Register boats, kitchen equipment, watersport units, or tour vehicles to automate monthly depreciation journals.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-[#F1EFE9]">
            <div className="grid grid-cols-12 pb-2 text-[11px] font-semibold text-slate-400">
              <div className="col-span-4">Asset &amp; Division</div>
              <div className="col-span-2 text-right">Cost / Salvage</div>
              <div className="col-span-2 text-right">Monthly Dep.</div>
              <div className="col-span-2 text-right">Accum. / NBV</div>
              <div className="col-span-2 text-right">Status</div>
            </div>
            {filteredAssets.map((a) => {
              const calc = calculateMonthlyDepreciation(a);
              const postedThisMonth = a.lastDepreciatedMonth === periodMonth;
              return (
                <div key={a.id} className="grid grid-cols-12 items-center py-3.5 gap-2">
                  <div className="col-span-4 min-w-0">
                    <div className="text-sm font-bold text-slate-950 truncate">{a.name}</div>
                    <div className="text-xs text-slate-500 truncate">
                      {a.assetCode} · Div {a.divisionCode} {DIVISION_MAP[a.divisionCode]?.shortName} ·{' '}
                      {a.usefulLifeMonths} mo · Acq {a.acquisitionDate}
                    </div>
                    <div className="mt-1.5 h-1.5 w-full max-w-[200px] rounded-full bg-[#F1EFE9] overflow-hidden">
                      <div
                        className="h-full bg-[#0F766E] rounded-full"
                        style={{ width: `${calc.percentDepreciated}%` }}
                      />
                    </div>
                  </div>
                  <div className="col-span-2 text-right">
                    <div className="text-xs font-bold text-slate-900">{formatIdr(a.acquisitionCost)}</div>
                    <div className="text-[11px] text-slate-500">Res: {formatIdr(a.salvageValue)}</div>
                  </div>
                  <div className="col-span-2 text-right">
                    <div className="text-xs font-bold text-slate-950">{formatIdr(calc.monthlyRate)}</div>
                    <div className="text-[11px] text-slate-500">{a.depExpenseAccountId}</div>
                  </div>
                  <div className="col-span-2 text-right">
                    <div className="text-xs font-semibold text-slate-600">
                      {formatIdr(a.accumulatedDepreciation)}
                    </div>
                    <div className="text-xs font-bold text-[#0F766E]">NBV {formatIdr(calc.netBookValue)}</div>
                  </div>
                  <div className="col-span-2 flex items-center justify-end gap-2">
                    <span
                      className={cn(
                        'text-xs font-semibold',
                        postedThisMonth ? 'text-emerald-700' : 'text-amber-700'
                      )}
                    >
                      {a.status === 'DISPOSED'
                        ? 'Disposed'
                        : postedThisMonth
                          ? `Posted ${periodMonth}`
                          : 'Pending'}
                    </span>
                    {canDirectDelete && (
                      <button
                        type="button"
                        onClick={() =>
                          a.status === 'ACTIVE'
                            ? updateDoc(doc(db, 'fixed_assets', a.id), {
                                status: 'DISPOSED',
                                updatedAt: serverTimestamp(),
                              })
                            : deleteDoc(doc(db, 'fixed_assets', a.id))
                        }
                        className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 cursor-pointer"
                        title={a.status === 'ACTIVE' ? 'Mark Disposed' : 'Delete Record'}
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
  );
};

export default FixedAssetsDepreciation;
