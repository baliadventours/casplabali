import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ChefHat,
  CheckCircle2,
  Coins,
  Layers,
  Plus,
  ScanLine,
  Sparkles,
  Trash2,
  UtensilsCrossed,
  Warehouse,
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
  calculateMenuHppPerServing,
  executeAtomicNfcTap,
  IngredientDoc,
  MenuRecipeLine,
  postDoubleEntryJournal,
  RestaurantMenuDoc,
  roundMoney,
  seedStarterRestaurantCatalog,
} from '../../lib/erpBlueprintEngine';
import {
  getBandCoinBalance,
  NFC_COIN_VALUE_IDR,
  StoredWristbandDoc,
} from './nfcHubHelpers';

export interface RestaurantFnbHubProps {
  wristbands: StoredWristbandDoc[];
  canDirectDelete?: boolean;
}

type FnbTab = 'menus' | 'ingredients' | 'tap';

function formatIdr(amount: number): string {
  return `Rp ${Math.round(Number(amount || 0)).toLocaleString('id-ID')}`;
}

export const RestaurantFnbHub: React.FC<RestaurantFnbHubProps> = ({
  wristbands,
  canDirectDelete = false,
}) => {
  const [activeTab, setActiveTab] = useState<FnbTab>('menus');
  const [menus, setMenus] = useState<RestaurantMenuDoc[]>([]);
  const [ingredients, setIngredients] = useState<IngredientDoc[]>([]);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  // New Menu Form
  const [showMenuForm, setShowMenuForm] = useState(false);
  const [editingMenuId, setEditingMenuId] = useState<string | null>(null);
  const [menuCode, setMenuCode] = useState('');
  const [menuName, setMenuName] = useState('');
  const [menuType, setMenuType] = useState<'ALA_CARTE' | 'BUFFET'>('ALA_CARTE');
  const [menuPrice, setMenuPrice] = useState('120000');
  const [menuTaxPct, setMenuTaxPct] = useState('10');
  const [menuServicePct, setMenuServicePct] = useState('5');
  const [menuRecipes, setMenuRecipes] = useState<MenuRecipeLine[]>([]);

  // New Ingredient Form
  const [showIngForm, setShowIngForm] = useState(false);
  const [ingSku, setIngSku] = useState('');
  const [ingName, setIngName] = useState('');
  const [ingUnit, setIngUnit] = useState<IngredientDoc['unit']>('gram');
  const [ingStock, setIngStock] = useState('5000');
  const [ingMinStock, setIngMinStock] = useState('1000');
  const [ingCost, setIngCost] = useState('50');

  // Stock Adjustment / Waste Modal Inline
  const [stockAdjustId, setStockAdjustId] = useState<string | null>(null);
  const [stockAdjustMode, setStockAdjustMode] = useState<'restock' | 'waste'>('restock');
  const [stockAdjustQty, setStockAdjustQty] = useState('');

  // Quick Resto NFC Tap Terminal state
  const [tapUidInput, setTapUidInput] = useState('');
  const [selectedBandId, setSelectedBandId] = useState('');
  const [selectedMenuId, setSelectedMenuId] = useState('');
  const [tapQty, setTapQty] = useState(1);

  useEffect(() => {
    const unsubMenus = onSnapshot(
      query(collection(db, 'restaurant_menus'), limit(120)),
      (snap) => {
        const list = snap.docs.map(
          (d) => ({ id: d.id, ...(d.data() as any) }) as RestaurantMenuDoc
        );
        list.sort((a, b) => (a.code || '').localeCompare(b.code || ''));
        setMenus(list);
      },
      () => {}
    );

    const unsubIngs = onSnapshot(
      query(collection(db, 'ingredients'), limit(200)),
      (snap) => {
        const list = snap.docs.map(
          (d) => ({ id: d.id, ...(d.data() as any) }) as IngredientDoc
        );
        list.sort((a, b) => (a.sku || '').localeCompare(b.sku || ''));
        setIngredients(list);
      },
      () => {}
    );

    return () => {
      unsubMenus();
      unsubIngs();
    };
  }, []);

  const ingredientsMap = useMemo(() => {
    const m = new Map<string, IngredientDoc>();
    ingredients.forEach((i) => m.set(i.id, i));
    return m;
  }, [ingredients]);

  const activeBands = useMemo(
    () =>
      wristbands.filter(
        (w) => w.status !== 'returned' && w.status !== 'lost' && (w.status as string) !== 'damaged'
      ),
    [wristbands]
  );

  const selectedBand = useMemo(() => {
    if (selectedBandId) return activeBands.find((b) => b.id === selectedBandId) || null;
    const q = tapUidInput.trim().toLowerCase();
    if (!q) return null;
    return (
      activeBands.find(
        (b) =>
          (b.uid || '').toLowerCase() === q ||
          (b.bandCode || '').toLowerCase() === q ||
          (b.guestName || '').toLowerCase().includes(q)
      ) || null
    );
  }, [activeBands, selectedBandId, tapUidInput]);

  const selectedMenu = useMemo(
    () => menus.find((m) => m.id === selectedMenuId) || menus[0] || null,
    [menus, selectedMenuId]
  );

  const kpis = useMemo(() => {
    const totalInventoryVal = ingredients.reduce(
      (s, i) => s + Number(i.stockQty || 0) * Number(i.avgUnitCost || 0),
      0
    );
    const lowStockCount = ingredients.filter(
      (i) => Number(i.stockQty || 0) <= Number(i.minStockQty ?? 1000)
    ).length;
    const buffetCount = menus.filter((m) => m.menuType === 'BUFFET').length;
    const alaCarteCount = menus.filter((m) => m.menuType === 'ALA_CARTE').length;
    const avgMarginPct =
      menus.length > 0
        ? menus.reduce((s, m) => {
            const { hppPerServing } = calculateMenuHppPerServing(m, ingredientsMap);
            const margin = m.price > 0 ? ((m.price - hppPerServing) / m.price) * 100 : 0;
            return s + margin;
          }, 0) / menus.length
        : 0;
    return {
      totalInventoryVal,
      lowStockCount,
      buffetCount,
      alaCarteCount,
      avgMarginPct,
    };
  }, [ingredients, menus, ingredientsMap]);

  const handleSeedStarter = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await seedStarterRestaurantCatalog();
      setNotice({
        type: 'success',
        text: `Loaded ${res.ingredients} starter kitchen ingredients and ${res.menus} menus with BOM recipes.`,
      });
    } catch (err: any) {
      setNotice({ type: 'error', text: err?.message || 'Failed to seed starter F&B data.' });
    } finally {
      setBusy(false);
    }
  };

  const openEditMenu = (m: RestaurantMenuDoc) => {
    setEditingMenuId(m.id);
    setMenuCode(m.code);
    setMenuName(m.name);
    setMenuType(m.menuType);
    setMenuPrice(String(m.price));
    setMenuTaxPct(String(m.taxRatePct ?? 10));
    setMenuServicePct(String(m.serviceChargePct ?? 5));
    setMenuRecipes(Array.isArray(m.recipes) ? m.recipes : []);
    setShowMenuForm(true);
  };

  const resetMenuForm = () => {
    setEditingMenuId(null);
    setMenuCode('');
    setMenuName('');
    setMenuType('ALA_CARTE');
    setMenuPrice('120000');
    setMenuTaxPct('10');
    setMenuServicePct('5');
    setMenuRecipes([]);
    setShowMenuForm(false);
  };

  const handleSaveMenu = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!menuName.trim()) return;
    setBusy(true);
    setNotice(null);
    try {
      const id = editingMenuId || `menu_${Date.now().toString(36)}`;
      const cleanRecipes = menuRecipes
        .filter((r) => r.ingredientId && Number(r.qtyPerServing) > 0)
        .map((r) => {
          const ing = ingredientsMap.get(r.ingredientId);
          return {
            ingredientId: r.ingredientId,
            ingredientName: ing?.name || r.ingredientName || r.ingredientId,
            unit: ing?.unit || r.unit || 'gram',
            qtyPerServing: roundMoney(Number(r.qtyPerServing)),
          };
        });

      await setDoc(doc(db, 'restaurant_menus', id), {
        id,
        code: (menuCode.trim() || `RES-${Date.now().toString().slice(-4)}`).toUpperCase(),
        name: menuName.trim(),
        menuType,
        price: roundMoney(Number(menuPrice || 0)),
        taxRatePct: menuType === 'BUFFET' ? 0 : roundMoney(Number(menuTaxPct || 0)),
        serviceChargePct: menuType === 'BUFFET' ? 0 : roundMoney(Number(menuServicePct || 0)),
        revenueAccountId: '4-02-01',
        taxAccountId: '2-02-01',
        cogsAccountId: '5-02-01',
        recipes: cleanRecipes,
        isActive: true,
        updatedAt: serverTimestamp(),
      });
      setNotice({ type: 'success', text: `Saved restaurant menu "${menuName.trim()}" with BOM recipe.` });
      resetMenuForm();
    } catch (err: any) {
      setNotice({ type: 'error', text: err?.message || 'Failed to save menu.' });
    } finally {
      setBusy(false);
    }
  };

  const handleSaveIngredient = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ingName.trim()) return;
    setBusy(true);
    setNotice(null);
    try {
      const id = `ing_${Date.now().toString(36)}`;
      await setDoc(doc(db, 'ingredients', id), {
        id,
        sku: (ingSku.trim() || `ING-${Date.now().toString().slice(-4)}`).toUpperCase(),
        name: ingName.trim(),
        unit: ingUnit,
        stockQty: roundMoney(Number(ingStock || 0)),
        minStockQty: roundMoney(Number(ingMinStock || 0)),
        avgUnitCost: roundMoney(Number(ingCost || 0)),
        inventoryAccountId: '1-02-01',
        updatedAt: serverTimestamp(),
      });
      setNotice({ type: 'success', text: `Added kitchen ingredient "${ingName.trim()}".` });
      setIngSku('');
      setIngName('');
      setShowIngForm(false);
    } catch (err: any) {
      setNotice({ type: 'error', text: err?.message || 'Failed to save ingredient.' });
    } finally {
      setBusy(false);
    }
  };

  const handleStockAdjustment = async (ing: IngredientDoc) => {
    const qty = roundMoney(Number(stockAdjustQty || 0));
    if (qty <= 0) return;
    setBusy(true);
    setNotice(null);
    try {
      const nextQty =
        stockAdjustMode === 'restock'
          ? roundMoney(ing.stockQty + qty)
          : Math.max(0, roundMoney(ing.stockQty - qty));
      await updateDoc(doc(db, 'ingredients', ing.id), {
        stockQty: nextQty,
        updatedAt: serverTimestamp(),
      });

      const costValue = roundMoney(qty * Number(ing.avgUnitCost || 0));
      if (costValue > 0) {
        if (stockAdjustMode === 'restock') {
          await postDoubleEntryJournal({
            sourceType: 'EXPENSE',
            sourceId: `restock_${ing.id}_${Date.now()}`,
            description: `Restock Bahan Baku Restoran: ${ing.name} (+${qty} ${ing.unit})`,
            lines: [
              { accountId: '1-02-01', divisionCode: '02', debit: costValue, credit: 0, memo: `Pembelian ${ing.name}` },
              { accountId: '1-00-01', divisionCode: '00', debit: 0, credit: costValue, memo: `Kas keluar stok dapur` },
            ],
          });
        } else {
          await postDoubleEntryJournal({
            sourceType: 'FNB_HPP',
            sourceId: `waste_${ing.id}_${Date.now()}`,
            description: `Waste / Spoilage Bahan Dapur: ${ing.name} (-${qty} ${ing.unit})`,
            lines: [
              { accountId: '6-02-02', divisionCode: '02', debit: costValue, credit: 0, memo: `Waste ${ing.name}` },
              { accountId: '1-02-01', divisionCode: '02', debit: 0, credit: costValue, memo: `Pengurangan stok waste` },
            ],
          });
        }
      }

      setNotice({
        type: 'success',
        text:
          stockAdjustMode === 'restock'
            ? `Restocked ${ing.name} (+${qty} ${ing.unit}) and posted inventory journal.`
            : `Recorded waste for ${ing.name} (-${qty} ${ing.unit}) and posted waste journal.`,
      });
      setStockAdjustId(null);
      setStockAdjustQty('');
    } catch (err: any) {
      setNotice({ type: 'error', text: err?.message || 'Stock adjustment failed.' });
    } finally {
      setBusy(false);
    }
  };

  const handleExecuteRestoTap = async () => {
    if (!selectedBand || !selectedMenu) {
      setNotice({ type: 'error', text: 'Select an active guest wristband and a menu item first.' });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const tapMode = selectedMenu.menuType === 'BUFFET' ? 'REDEEM_ITEM' : 'DEDUCT_POINT';
      const subtotal = roundMoney(selectedMenu.price * tapQty);
      const idempKey = `resto_${selectedBand.uid || selectedBand.id}_${selectedMenu.id}_${Date.now()}`;

      const res = await executeAtomicNfcTap({
        idempotencyKey: idempKey,
        nfcUid: selectedBand.uid || selectedBand.bandCode || selectedBand.id,
        bandDocId: selectedBand.id,
        bookingId: selectedBand.bookingId,
        divisionCode: '02',
        tapMode,
        itemName: selectedMenu.name,
        qty: tapQty,
        amountIDR: subtotal,
        restaurantMenu: selectedMenu,
        deductBandBalanceInTransaction: tapMode === 'DEDUCT_POINT',
        coinValueIDR: NFC_COIN_VALUE_IDR,
      });

      setNotice({
        type: 'success',
        text:
          tapMode === 'REDEEM_ITEM'
            ? `Buffet redeemed for ${selectedBand.guestName || selectedBand.uid}. Auto-posted Revenue (${formatIdr(
                res.totalChargedIDR
              )}) & Kitchen HPP (${formatIdr(res.hppIDR)}) and deducted ingredient stock.`
            : `A la Carte charged ${formatIdr(res.totalChargedIDR)} (incl. PB1 ${formatIdr(
                res.taxIDR
              )} & Service ${formatIdr(res.serviceChargeIDR)}) to ${
                selectedBand.guestName || selectedBand.uid
              }. Auto-posted Revenue + PB1 & Kitchen HPP (${formatIdr(res.hppIDR)}).`,
      });
    } catch (err: any) {
      setNotice({ type: 'error', text: err?.message || 'Restaurant NFC tap failed.' });
    } finally {
      setBusy(false);
    }
  };

  const previewTapTotals = useMemo(() => {
    if (!selectedMenu) return { subtotal: 0, service: 0, tax: 0, total: 0, hpp: 0 };
    const subtotal = roundMoney(selectedMenu.price * tapQty);
    const service =
      selectedMenu.menuType === 'ALA_CARTE'
        ? roundMoney((subtotal * Number(selectedMenu.serviceChargePct || 0)) / 100)
        : 0;
    const tax =
      selectedMenu.menuType === 'ALA_CARTE'
        ? roundMoney(((subtotal + service) * Number(selectedMenu.taxRatePct || 0)) / 100)
        : 0;
    const { hppPerServing } = calculateMenuHppPerServing(selectedMenu, ingredientsMap);
    return {
      subtotal,
      service,
      tax,
      total: roundMoney(subtotal + service + tax),
      hpp: roundMoney(hppPerServing * tapQty),
    };
  }, [selectedMenu, tapQty, ingredientsMap]);

  return (
    <div className="max-w-7xl mx-auto space-y-5 tabular-nums">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold text-slate-500">
            Division 02 · Restoran (F&amp;B) · Recipe BOM &amp; Automatic HPP
          </p>
          <h1 className="text-2xl font-bold tracking-tight text-slate-950 mt-0.5">
            Restaurant F&amp;B, Recipes &amp; HPP
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {menus.length === 0 && ingredients.length === 0 && (
            <button
              type="button"
              disabled={busy}
              onClick={handleSeedStarter}
              className="px-3.5 py-2 rounded-xl bg-white border border-[#E2E0D8] hover:border-slate-300 text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Sparkles className="h-3.5 w-3.5 text-[#0F766E]" />
              <span>Load Starter F&amp;B Catalog</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setActiveTab('menus');
              resetMenuForm();
              setShowMenuForm(true);
            }}
            className="px-3.5 py-2 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Add Menu &amp; Recipe</span>
          </button>
        </div>
      </div>

      {/* Notice Banner */}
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
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="underline cursor-pointer shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-[#EBE9E2] rounded-2xl p-4">
          <div className="text-xs font-semibold text-slate-500">Active Menus</div>
          <div className="text-2xl font-bold text-slate-950 mt-1">{menus.length}</div>
          <div className="text-xs text-slate-500 mt-0.5">
            {kpis.alaCarteCount} A la Carte · {kpis.buffetCount} Buffet
          </div>
        </div>
        <div className="bg-white border border-[#EBE9E2] rounded-2xl p-4">
          <div className="text-xs font-semibold text-slate-500">Avg. Gross Margin</div>
          <div className="text-2xl font-bold text-emerald-700 mt-1">
            {kpis.avgMarginPct.toFixed(1)}%
          </div>
          <div className="text-xs text-slate-500 mt-0.5">Computed live from BOM recipes</div>
        </div>
        <div className="bg-white border border-[#EBE9E2] rounded-2xl p-4">
          <div className="text-xs font-semibold text-slate-500">Kitchen Inventory Value</div>
          <div className="text-2xl font-bold text-slate-950 mt-1 truncate">
            {formatIdr(kpis.totalInventoryVal)}
          </div>
          <div className="text-xs text-slate-500 mt-0.5">{ingredients.length} raw ingredients</div>
        </div>
        <div
          className={cn(
            'rounded-2xl p-4 border',
            kpis.lowStockCount > 0
              ? 'bg-red-50 border-red-200'
              : 'bg-white border-[#EBE9E2]'
          )}
        >
          <div
            className={cn(
              'text-xs font-semibold',
              kpis.lowStockCount > 0 ? 'text-red-700' : 'text-slate-500'
            )}
          >
            Low Stock Alerts
          </div>
          <div
            className={cn(
              'text-2xl font-bold mt-1',
              kpis.lowStockCount > 0 ? 'text-red-700' : 'text-slate-950'
            )}
          >
            {kpis.lowStockCount}
          </div>
          <div
            className={cn(
              'text-xs mt-0.5',
              kpis.lowStockCount > 0 ? 'text-red-600 font-medium' : 'text-slate-500'
            )}
          >
            {kpis.lowStockCount > 0 ? 'Requires kitchen restock' : 'All stock above threshold'}
          </div>
        </div>
      </div>

      {/* Navigation Tabs */}
      <div className="inline-flex flex-wrap items-center bg-[#EEEDE8] p-1 rounded-xl border border-[#E2E0D8]">
        {[
          { id: 'menus' as const, label: 'Menus, Recipes & HPP', icon: UtensilsCrossed },
          { id: 'ingredients' as const, label: 'Raw Ingredients & Stock', icon: Warehouse },
          { id: 'tap' as const, label: 'Resto NFC Tap (Buffet / A la Carte)', icon: ScanLine },
        ].map((tab) => {
          const Icon = tab.icon;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={cn(
                'px-3.5 py-2 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer',
                activeTab === tab.id
                  ? 'bg-white text-slate-950 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-950'
              )}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* TAB 1: MENUS & RECIPES (BOM) */}
      {activeTab === 'menus' && (
        <div className="space-y-4">
          {showMenuForm && (
            <form
              onSubmit={handleSaveMenu}
              className="bg-white border border-[#EBE9E2] rounded-2xl p-5 space-y-4"
            >
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-slate-950">
                  {editingMenuId ? 'Edit Restaurant Menu & BOM Recipe' : 'New Restaurant Menu & BOM Recipe'}
                </h2>
                <button
                  type="button"
                  onClick={resetMenuForm}
                  className="text-xs font-semibold text-slate-500 hover:text-slate-900 cursor-pointer"
                >
                  Cancel
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Code</label>
                  <input
                    value={menuCode}
                    onChange={(e) => setMenuCode(e.target.value)}
                    placeholder="RES-ALC-03"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs"
                  />
                </div>
                <div className="lg:col-span-2">
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Menu Name *</label>
                  <input
                    required
                    value={menuName}
                    onChange={(e) => setMenuName(e.target.value)}
                    placeholder="Nasi Goreng Seafood Penida"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Type</label>
                  <select
                    value={menuType}
                    onChange={(e) => setMenuType(e.target.value as 'ALA_CARTE' | 'BUFFET')}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs bg-white"
                  >
                    <option value="ALA_CARTE">A la Carte (Point Cut + PB1)</option>
                    <option value="BUFFET">Buffet (Package Redeem)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Price (IDR)</label>
                  <input
                    type="number"
                    min="0"
                    value={menuPrice}
                    onChange={(e) => setMenuPrice(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">PB1 % / Svc %</label>
                  <div className="grid grid-cols-2 gap-1.5">
                    <input
                      type="number"
                      min="0"
                      max="30"
                      disabled={menuType === 'BUFFET'}
                      value={menuTaxPct}
                      onChange={(e) => setMenuTaxPct(e.target.value)}
                      className="w-full px-2 py-2 rounded-xl border border-slate-200 text-xs disabled:bg-slate-50"
                      title="PB1 Tax %"
                    />
                    <input
                      type="number"
                      min="0"
                      max="25"
                      disabled={menuType === 'BUFFET'}
                      value={menuServicePct}
                      onChange={(e) => setMenuServicePct(e.target.value)}
                      className="w-full px-2 py-2 rounded-xl border border-slate-200 text-xs disabled:bg-slate-50"
                      title="Service Charge %"
                    />
                  </div>
                </div>
              </div>

              {/* Recipe BOM Builder */}
              <div className="pt-3 border-t border-[#F1EFE9] space-y-2.5">
                <div className="flex items-center justify-between">
                  <div className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                    <ChefHat className="h-3.5 w-3.5 text-[#0F766E]" />
                    <span>Bill of Materials (Recipe per Serving)</span>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setMenuRecipes((prev) => [
                        ...prev,
                        {
                          ingredientId: ingredients[0]?.id || '',
                          qtyPerServing: 100,
                        },
                      ])
                    }
                    className="text-xs font-semibold text-[#0F766E] hover:text-[#115E59] cursor-pointer"
                  >
                    + Add Ingredient Line
                  </button>
                </div>

                {menuRecipes.length === 0 ? (
                  <p className="text-xs text-slate-500">
                    No recipe ingredients added yet. Link raw materials to auto-calculate HPP &amp; deduct stock on NFC tap.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {menuRecipes.map((line, idx) => {
                      const matchedIng = ingredientsMap.get(line.ingredientId);
                      const lineCost =
                        Number(line.qtyPerServing || 0) * Number(matchedIng?.avgUnitCost || 0);
                      return (
                        <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                          <select
                            value={line.ingredientId}
                            onChange={(e) => {
                              const nextId = e.target.value;
                              setMenuRecipes((prev) =>
                                prev.map((r, i) => (i === idx ? { ...r, ingredientId: nextId } : r))
                              );
                            }}
                            className="col-span-6 px-3 py-2 rounded-xl border border-slate-200 text-xs bg-white"
                          >
                            <option value="">Select ingredient...</option>
                            {ingredients.map((ing) => (
                              <option key={ing.id} value={ing.id}>
                                {ing.name} ({formatIdr(ing.avgUnitCost)} / {ing.unit})
                              </option>
                            ))}
                          </select>
                          <input
                            type="number"
                            min="0"
                            step="any"
                            value={line.qtyPerServing}
                            onChange={(e) => {
                              const val = Number(e.target.value);
                              setMenuRecipes((prev) =>
                                prev.map((r, i) => (i === idx ? { ...r, qtyPerServing: val } : r))
                              );
                            }}
                            className="col-span-3 px-3 py-2 rounded-xl border border-slate-200 text-xs"
                            placeholder="Qty"
                          />
                          <div className="col-span-2 text-right text-xs font-semibold text-slate-700">
                            {formatIdr(lineCost)}
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              setMenuRecipes((prev) => prev.filter((_, i) => i !== idx))
                            }
                            className="col-span-1 flex justify-end text-slate-400 hover:text-red-600 cursor-pointer"
                            aria-label="Remove ingredient"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}

                <div className="flex items-center justify-between pt-2">
                  <div className="text-xs font-semibold text-slate-700">
                    Calculated HPP / Serving:{' '}
                    <span className="text-[#0F766E] font-bold">
                      {formatIdr(
                        calculateMenuHppPerServing({ recipes: menuRecipes }, ingredientsMap)
                          .hppPerServing
                      )}
                    </span>
                  </div>
                  <button
                    type="submit"
                    disabled={busy}
                    className="px-4 py-2 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                  >
                    {busy ? 'Saving...' : 'Save Menu & BOM'}
                  </button>
                </div>
              </div>
            </form>
          )}

          {/* Menu Table */}
          <div className="bg-white border border-[#EBE9E2] rounded-2xl p-5">
            {menus.length === 0 ? (
              <div className="py-10 text-center space-y-2">
                <p className="text-sm font-semibold text-slate-700">No restaurant menus configured yet</p>
                <p className="text-xs text-slate-500">
                  Add Buffet or A la Carte menus with BOM recipes to automate HPP and kitchen stock deduction.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-[#F1EFE9]">
                <div className="grid grid-cols-12 pb-2 text-[11px] font-semibold text-slate-400">
                  <div className="col-span-4">Menu &amp; Recipe BOM</div>
                  <div className="col-span-2">Type &amp; Tax</div>
                  <div className="col-span-2 text-right">Selling Price</div>
                  <div className="col-span-2 text-right">HPP / Margin</div>
                  <div className="col-span-2 text-right">Action</div>
                </div>
                {menus.map((m) => {
                  const { hppPerServing } = calculateMenuHppPerServing(m, ingredientsMap);
                  const marginPct = m.price > 0 ? ((m.price - hppPerServing) / m.price) * 100 : 0;
                  return (
                    <div key={m.id} className="grid grid-cols-12 items-center py-3 gap-2">
                      <div className="col-span-4 min-w-0">
                        <div className="text-sm font-bold text-slate-950 truncate">{m.name}</div>
                        <div className="text-xs text-slate-500 truncate">
                          {m.code} · {m.recipes?.length || 0} ingredients linked
                        </div>
                      </div>
                      <div className="col-span-2 text-xs">
                        <div className="font-semibold text-slate-800">
                          {m.menuType === 'BUFFET' ? 'Buffet' : 'A la Carte'}
                        </div>
                        <div className="text-slate-500">
                          {m.menuType === 'ALA_CARTE'
                            ? `PB1 ${m.taxRatePct}% · Svc ${m.serviceChargePct}%`
                            : 'Package Entitlement'}
                        </div>
                      </div>
                      <div className="col-span-2 text-right text-sm font-bold text-slate-950">
                        {formatIdr(m.price)}
                      </div>
                      <div className="col-span-2 text-right">
                        <div className="text-sm font-semibold text-slate-800">
                          {formatIdr(hppPerServing)}
                        </div>
                        <div
                          className={cn(
                            'text-[11px] font-semibold',
                            marginPct >= 50 ? 'text-emerald-700' : 'text-amber-700'
                          )}
                        >
                          {marginPct.toFixed(1)}% margin
                        </div>
                      </div>
                      <div className="col-span-2 flex items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => openEditMenu(m)}
                          className="px-2.5 py-1.5 rounded-lg bg-[#F3F2EE] hover:bg-[#E7E5DF] text-xs font-semibold text-slate-800 cursor-pointer"
                        >
                          Edit BOM
                        </button>
                        {canDirectDelete && (
                          <button
                            type="button"
                            onClick={() => deleteDoc(doc(db, 'restaurant_menus', m.id))}
                            className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 cursor-pointer"
                            aria-label="Delete menu"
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

      {/* TAB 2: INGREDIENTS & STOCK */}
      {activeTab === 'ingredients' && (
        <div className="space-y-4">
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => setShowIngForm((v) => !v)}
              className="px-3.5 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Add Raw Ingredient</span>
            </button>
          </div>

          {showIngForm && (
            <form
              onSubmit={handleSaveIngredient}
              className="bg-white border border-[#EBE9E2] rounded-2xl p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end"
            >
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">SKU</label>
                <input
                  value={ingSku}
                  onChange={(e) => setIngSku(e.target.value)}
                  placeholder="ING-007"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs"
                />
              </div>
              <div className="lg:col-span-2">
                <label className="block text-xs font-semibold text-slate-600 mb-1">Ingredient Name *</label>
                <input
                  required
                  value={ingName}
                  onChange={(e) => setIngName(e.target.value)}
                  placeholder="Udang Windu Segar"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Unit</label>
                <select
                  value={ingUnit}
                  onChange={(e) => setIngUnit(e.target.value as IngredientDoc['unit'])}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs bg-white"
                >
                  <option value="gram">gram</option>
                  <option value="ml">ml</option>
                  <option value="pcs">pcs</option>
                  <option value="kg">kg</option>
                  <option value="liter">liter</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Stock / Min</label>
                <div className="grid grid-cols-2 gap-1.5">
                  <input
                    type="number"
                    min="0"
                    value={ingStock}
                    onChange={(e) => setIngStock(e.target.value)}
                    className="w-full px-2 py-2 rounded-xl border border-slate-200 text-xs"
                  />
                  <input
                    type="number"
                    min="0"
                    value={ingMinStock}
                    onChange={(e) => setIngMinStock(e.target.value)}
                    className="w-full px-2 py-2 rounded-xl border border-slate-200 text-xs"
                  />
                </div>
              </div>
              <div className="flex gap-2">
                <div className="flex-1">
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Avg Cost (IDR)</label>
                  <input
                    type="number"
                    min="0"
                    value={ingCost}
                    onChange={(e) => setIngCost(e.target.value)}
                    className="w-full px-2.5 py-2 rounded-xl border border-slate-200 text-xs"
                  />
                </div>
                <button
                  type="submit"
                  disabled={busy}
                  className="px-3.5 py-2 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold self-end cursor-pointer"
                >
                  Save
                </button>
              </div>
            </form>
          )}

          <div className="bg-white border border-[#EBE9E2] rounded-2xl p-5">
            {ingredients.length === 0 ? (
              <div className="py-10 text-center text-xs text-slate-500">
                No ingredients recorded yet. Add raw ingredients or click &ldquo;Load Starter F&amp;B Catalog&rdquo;.
              </div>
            ) : (
              <div className="divide-y divide-[#F1EFE9]">
                <div className="grid grid-cols-12 pb-2 text-[11px] font-semibold text-slate-400">
                  <div className="col-span-4">Ingredient</div>
                  <div className="col-span-2 text-right">Stock On Hand</div>
                  <div className="col-span-2 text-right">Avg Unit Cost</div>
                  <div className="col-span-2 text-right">Inventory Value</div>
                  <div className="col-span-2 text-right">Stock / Waste</div>
                </div>
                {ingredients.map((ing) => {
                  const isLow = ing.stockQty <= (ing.minStockQty ?? 1000);
                  const val = roundMoney(ing.stockQty * ing.avgUnitCost);
                  return (
                    <div key={ing.id} className="py-3 space-y-2">
                      <div className="grid grid-cols-12 items-center gap-2">
                        <div className="col-span-4 min-w-0">
                          <div className="text-sm font-bold text-slate-950 truncate">{ing.name}</div>
                          <div className="text-xs text-slate-500">
                            {ing.sku} · Acct {ing.inventoryAccountId || '1-02-01'}
                          </div>
                        </div>
                        <div className="col-span-2 text-right">
                          <div
                            className={cn(
                              'text-sm font-bold',
                              isLow ? 'text-red-600' : 'text-slate-950'
                            )}
                          >
                            {ing.stockQty.toLocaleString('id-ID')} {ing.unit}
                          </div>
                          {isLow && (
                            <div className="text-[11px] font-semibold text-red-600">Low stock</div>
                          )}
                        </div>
                        <div className="col-span-2 text-right text-xs font-semibold text-slate-700">
                          {formatIdr(ing.avgUnitCost)} / {ing.unit}
                        </div>
                        <div className="col-span-2 text-right text-sm font-bold text-slate-950">
                          {formatIdr(val)}
                        </div>
                        <div className="col-span-2 flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setStockAdjustId(ing.id);
                              setStockAdjustMode('restock');
                              setStockAdjustQty('');
                            }}
                            className="px-2 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 text-xs font-semibold cursor-pointer"
                          >
                            + In
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setStockAdjustId(ing.id);
                              setStockAdjustMode('waste');
                              setStockAdjustQty('');
                            }}
                            className="px-2 py-1 rounded-lg bg-red-50 hover:bg-red-100 text-red-700 text-xs font-semibold cursor-pointer"
                          >
                            Waste
                          </button>
                        </div>
                      </div>

                      {stockAdjustId === ing.id && (
                        <div className="flex flex-wrap items-center justify-end gap-2 bg-[#F7F6F2] rounded-xl px-3 py-2">
                          <span className="text-xs font-semibold text-slate-700">
                            {stockAdjustMode === 'restock' ? 'Restock' : 'Record Waste'} ({ing.unit}):
                          </span>
                          <input
                            type="number"
                            min="1"
                            value={stockAdjustQty}
                            onChange={(e) => setStockAdjustQty(e.target.value)}
                            placeholder={`Qty in ${ing.unit}`}
                            className="w-32 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs"
                          />
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleStockAdjustment(ing)}
                            className={cn(
                              'px-3 py-1.5 rounded-lg text-white text-xs font-semibold cursor-pointer',
                              stockAdjustMode === 'restock'
                                ? 'bg-[#0F766E] hover:bg-[#115E59]'
                                : 'bg-red-600 hover:bg-red-700'
                            )}
                          >
                            Post &amp; Journal
                          </button>
                          <button
                            type="button"
                            onClick={() => setStockAdjustId(null)}
                            className="text-xs font-semibold text-slate-500 cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: RESTO NFC TAP TERMINAL (BUFFET REDEEM / A LA CARTE POINT CUT) */}
      {activeTab === 'tap' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-7 bg-white border border-[#EBE9E2] rounded-2xl p-5 space-y-4">
            <div>
              <h2 className="text-base font-bold text-slate-950">
                Restaurant NFC Tap Terminal (Divisi 02)
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Tap guest wristband UID to redeem Buffet entitlement or charge A la Carte (auto-deducts points, calculates PB1 &amp; service charge, deducts kitchen BOM stock, and posts balanced double-entry journals).
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  Tap / Scan Wristband UID
                </label>
                <input
                  value={tapUidInput}
                  onChange={(e) => {
                    setTapUidInput(e.target.value);
                    setSelectedBandId('');
                  }}
                  placeholder="Tap RFID reader or type UID / guest name..."
                  className="w-full px-3 py-2.5 rounded-xl border border-slate-200 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  Or Pick Active Wristband ({activeBands.length})
                </label>
                <select
                  value={selectedBand?.id || ''}
                  onChange={(e) => setSelectedBandId(e.target.value)}
                  className="w-full px-3 py-2.5 rounded-xl border border-slate-200 text-xs bg-white"
                >
                  <option value="">Select active guest band...</option>
                  {activeBands.slice(0, 40).map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.guestName || 'Guest'} · {b.bandCode || b.uid} ({getBandCoinBalance(b)} pts)
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  Select Restaurant Menu
                </label>
                <select
                  value={selectedMenu?.id || ''}
                  onChange={(e) => setSelectedMenuId(e.target.value)}
                  className="w-full px-3 py-2.5 rounded-xl border border-slate-200 text-xs bg-white"
                >
                  {menus.map((m) => (
                    <option key={m.id} value={m.id}>
                      [{m.menuType === 'BUFFET' ? 'BUFFET' : 'A LA CARTE'}] {m.name} —{' '}
                      {formatIdr(m.price)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Servings (Qty)</label>
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={tapQty}
                  onChange={(e) => setTapQty(Math.max(1, Number(e.target.value || 1)))}
                  className="w-full px-3 py-2.5 rounded-xl border border-slate-200 text-xs"
                />
              </div>
            </div>

            <button
              type="button"
              disabled={busy || !selectedBand || !selectedMenu}
              onClick={handleExecuteRestoTap}
              className="w-full py-3 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-sm font-bold inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
            >
              <ScanLine className="h-4 w-4" />
              <span>
                {busy
                  ? 'Posting Atomic Tap & Auto-Journal...'
                  : selectedMenu?.menuType === 'BUFFET'
                    ? `Tap Buffet Redeem (${formatIdr(previewTapTotals.total)} Revenue · ${formatIdr(previewTapTotals.hpp)} HPP)`
                    : `Tap A la Carte & Cut Points (${formatIdr(previewTapTotals.total)})`}
              </span>
            </button>
          </div>

          {/* Live Journal & BOM Preview Panel */}
          <div className="lg:col-span-5 bg-white border border-[#EBE9E2] rounded-2xl p-5 space-y-4">
            <h3 className="text-sm font-bold text-slate-950 flex items-center gap-1.5">
              <Layers className="h-4 w-4 text-[#0F766E]" />
              <span>Atomic Accounting &amp; BOM Preview</span>
            </h3>

            {selectedBand ? (
              <div className="rounded-xl bg-[#F7F6F2] p-3.5 text-xs space-y-1">
                <div className="font-bold text-slate-950">
                  {selectedBand.guestName || 'Guest'} · {selectedBand.bandCode || selectedBand.uid}
                </div>
                <div className="flex items-center gap-1.5 text-[#0F766E] font-semibold">
                  <Coins className="h-3.5 w-3.5" />
                  <span>
                    Point Balance: {getBandCoinBalance(selectedBand).toLocaleString()} pts (
                    {formatIdr(getBandCoinBalance(selectedBand) * NFC_COIN_VALUE_IDR)})
                  </span>
                </div>
              </div>
            ) : (
              <div className="rounded-xl bg-[#F7F6F2] p-3.5 text-xs text-slate-500">
                Select or tap an active wristband on the left to preview live balance &amp; auto-journal entries.
              </div>
            )}

            <div className="space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-slate-500">Menu Subtotal ({tapQty}x)</span>
                <span className="font-semibold text-slate-900">{formatIdr(previewTapTotals.subtotal)}</span>
              </div>
              {selectedMenu?.menuType === 'ALA_CARTE' && (
                <>
                  <div className="flex justify-between">
                    <span className="text-slate-500">
                      Service Charge ({selectedMenu.serviceChargePct}%) → Acct 2-02-02
                    </span>
                    <span className="font-semibold text-slate-900">
                      {formatIdr(previewTapTotals.service)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">
                      Resto Tax PB1 ({selectedMenu.taxRatePct}%) → Acct 2-02-01
                    </span>
                    <span className="font-semibold text-slate-900">
                      {formatIdr(previewTapTotals.tax)}
                    </span>
                  </div>
                </>
              )}
              <div className="flex justify-between pt-2 border-t border-[#F1EFE9] text-sm font-bold">
                <span className="text-slate-950">Total Journal Value</span>
                <span className="text-[#0F766E]">{formatIdr(previewTapTotals.total)}</span>
              </div>
              <div className="flex justify-between text-xs pt-1">
                <span className="text-slate-500">Auto Kitchen HPP (5-02-01 / 1-02-01)</span>
                <span className="font-bold text-slate-900">{formatIdr(previewTapTotals.hpp)}</span>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default RestaurantFnbHub;
