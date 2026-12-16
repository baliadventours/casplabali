import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Briefcase,
  CheckCircle2,
  Coins,
  LayoutGrid,
  List,
  Loader2,
  Minus,
  Plus,
  Receipt,
  ScanLine,
  Search,
  ShoppingBag,
  Trash2,
  UserPlus,
  Wallet,
  X,
} from 'lucide-react';
import {
  CATEGORY_MODULE_BY_KEY,
  CategoryModuleKey,
  CategoryProductDoc,
  COUNTER_CATEGORY_MODULES,
  ItemIconKey,
  resolveEntitlementCategoryKey,
  resolveItemIconKey,
} from '../../lib/categoryModules';
import { ItemDomainIcon } from '../Admin/CategoryModuleHub';
import {
  getBandCoinBalance,
  idrToNfcCoins,
  NfcCatalogProduct,
  playNfcBeep,
  StoredWristbandDoc,
} from '../Admin/nfcHubHelpers';
import {
  executePointsOnlyAddonCheckout,
  resolveAgentOnSiteCommissionPct,
  ResolvedBandAgent,
} from '../../lib/posAddonEngine';

export interface CashierCatalogItem {
  id: string;
  productId: string; // Displayable Product ID / SKU
  name: string;
  subtitle?: string;
  categoryKey: CategoryModuleKey;
  divisionCode: string;
  priceIdr: number;
  pointPrice: number;
  iconKey: ItemIconKey;
  reiconName?: string;
  customIconSvg?: string;
}

export interface CompletedReceipt {
  refCode: string;
  timestamp: string;
  guestName: string;
  paymentLabel: string;
  items: Array<{
    productId: string;
    name: string;
    qty: number;
    unitPrice: number;
    subtotal: number;
  }>;
  totalIdr: number;
  totalPoints: number;
  totalUnits: number;
  bandCode?: string;
  remainingPoints?: number;
  agentName?: string;
  totalCommissionIDR?: number;
}

interface RedeemPosCatalogViewProps {
  categoryProducts: CategoryProductDoc[];
  legacyProducts: NfcCatalogProduct[];
  lockedCategoryKey: CategoryModuleKey | null;
  attachedBand: StoredWristbandDoc | null;
  resolvedAgent?: ResolvedBandAgent | null;
  staffEmail: string;
  onRequestScanBand: () => void;
  onRequestTopUpShortfall?: (shortfallPoints: number) => void;
  onRequestIssueWalkInBand?: () => void;
  onCartSummaryChange?: (summary: { itemCount: number; totalIdr: number }) => void;
  onSaleCompleted?: (receipt: CompletedReceipt) => void;
}

const formatIDR = (val: number) =>
  `Rp ${Math.round(Number(val || 0)).toLocaleString('id-ID')}`;

function buildDisplayProductId(
  sku: string | undefined,
  id: string,
  categoryKey: CategoryModuleKey
): string {
  const cleanSku = (sku || '').trim();
  if (cleanSku) return cleanSku.toUpperCase();
  const prefix =
    categoryKey === 'watersport'
      ? 'WS'
      : categoryKey === 'boat'
      ? 'BT'
      : categoryKey === 'fnb'
      ? 'FNB'
      : categoryKey === 'package'
      ? 'PKG'
      : 'TR';
  const shortTail = id.replace(/[^a-zA-Z0-9]/g, '').slice(-5).toUpperCase() || '001';
  return `${prefix}-${shortTail}`;
}

export default function RedeemPosCatalogView({
  categoryProducts,
  legacyProducts,
  lockedCategoryKey,
  attachedBand,
  resolvedAgent,
  staffEmail,
  onRequestScanBand,
  onRequestTopUpShortfall,
  onRequestIssueWalkInBand,
  onCartSummaryChange,
  onSaleCompleted,
}: RedeemPosCatalogViewProps) {
  const [selectedCategory, setSelectedCategory] = useState<'all' | CategoryModuleKey>(
    lockedCategoryKey || 'all'
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [layoutMode, setLayoutMode] = useState<'grid' | 'list'>('grid');
  const [cart, setCart] = useState<Record<string, number>>({});
  const [showMobileCartSheet, setShowMobileCartSheet] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<CompletedReceipt | null>(null);

  // Merge active category_products + legacy NFC catalog with Published Rate & Point cost
  const catalogItems = useMemo<CashierCatalogItem[]>(() => {
    const out: CashierCatalogItem[] = [];
    const seen = new Set<string>();

    for (const cp of categoryProducts) {
      if (cp.isActive === false) continue;
      const key = (cp.name || '').trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);

      const priceIdr = Math.max(0, Math.round(Number(cp.publishedPrice || 0)));
      const pointPrice = Math.max(
        0,
        Math.round(Number(cp.pointPrice || idrToNfcCoins(priceIdr)))
      );
      out.push({
        id: cp.id,
        productId: buildDisplayProductId(cp.sku, cp.id, cp.categoryKey),
        name: cp.name,
        subtitle: cp.subtitle || cp.description,
        categoryKey: cp.categoryKey,
        divisionCode:
          cp.divisionCode || CATEGORY_MODULE_BY_KEY[cp.categoryKey]?.divisionCode || '04',
        priceIdr,
        pointPrice,
        iconKey: resolveItemIconKey(cp.iconKey, cp.name, cp.categoryKey),
        reiconName: cp.reiconName,
        customIconSvg: cp.customIconSvg,
      });
    }

    for (const lp of legacyProducts) {
      const key = (lp.name || '').trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);

      const cKey = resolveEntitlementCategoryKey({ name: lp.name, category: lp.category });
      const priceIdr = Math.max(0, Math.round(Number(lp.priceIdr || 0)));
      const pointPrice = Math.max(
        0,
        Math.round(Number(lp.pointsCost || idrToNfcCoins(priceIdr)))
      );
      out.push({
        id: lp.id,
        productId: buildDisplayProductId(undefined, lp.itemId || lp.id, cKey),
        name: lp.name,
        categoryKey: cKey,
        divisionCode: CATEGORY_MODULE_BY_KEY[cKey]?.divisionCode || '04',
        priceIdr,
        pointPrice,
        iconKey: resolveItemIconKey(undefined, lp.name, cKey),
      });
    }

    return out.sort(
      (a, b) => a.productId.localeCompare(b.productId) || a.name.localeCompare(b.name)
    );
  }, [categoryProducts, legacyProducts]);

  const effectiveCatFilter: 'all' | CategoryModuleKey = lockedCategoryKey || selectedCategory;

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return catalogItems.filter((item) => {
      if (effectiveCatFilter !== 'all' && item.categoryKey !== effectiveCatFilter) {
        return false;
      }
      if (!q) return true;
      return (
        item.productId.toLowerCase().includes(q) ||
        item.name.toLowerCase().includes(q) ||
        item.id.toLowerCase().includes(q) ||
        (item.subtitle || '').toLowerCase().includes(q)
      );
    });
  }, [catalogItems, effectiveCatFilter, searchQuery]);

  const cartLines = useMemo(() => {
    return Object.entries(cart)
      .filter(([, qty]) => qty > 0)
      .map(([id, qty]) => {
        const item = catalogItems.find((p) => p.id === id);
        return item ? { item, qty } : null;
      })
      .filter((x): x is { item: CashierCatalogItem; qty: number } => Boolean(x));
  }, [cart, catalogItems]);

  const totals = useMemo(() => {
    let itemCount = 0;
    let totalIdr = 0;
    let totalPoints = 0;
    let estimatedAgentCommIdr = 0;
    for (const line of cartLines) {
      itemCount += line.qty;
      totalIdr += line.item.priceIdr * line.qty;
      totalPoints += line.item.pointPrice * line.qty;
      if (resolvedAgent) {
        const pct = resolveAgentOnSiteCommissionPct(
          resolvedAgent,
          line.item.id,
          line.item.name
        );
        estimatedAgentCommIdr += Math.round((line.item.priceIdr * pct) / 100) * line.qty;
      }
    }
    return { itemCount, totalIdr, totalPoints, estimatedAgentCommIdr };
  }, [cartLines, resolvedAgent]);

  useEffect(() => {
    onCartSummaryChange?.({ itemCount: totals.itemCount, totalIdr: totals.totalIdr });
  }, [totals.itemCount, totals.totalIdr, onCartSummaryChange]);

  const bandBalance = attachedBand ? getBandCoinBalance(attachedBand) : 0;
  const shortfallPoints = Math.max(0, totals.totalPoints - bandBalance);
  const balanceAfterPurchase = Math.max(0, bandBalance - totals.totalPoints);
  const canSubmit =
    !submitting &&
    cartLines.length > 0 &&
    Boolean(attachedBand) &&
    bandBalance >= totals.totalPoints;

  const adjustQty = (itemId: string, delta: number) => {
    setCheckoutError(null);
    setCart((prev) => {
      const nextQty = Math.max(0, (prev[itemId] || 0) + delta);
      const next = { ...prev };
      if (nextQty === 0) {
        delete next[itemId];
      } else {
        next[itemId] = nextQty;
      }
      return next;
    });
    if (delta > 0 && typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(15);
    }
  };

  const clearCart = () => {
    setCart({});
    setCheckoutError(null);
  };

  const handleCheckout = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setCheckoutError(null);

    if (cartLines.length === 0) {
      setCheckoutError('Tap any product to add it to the order.');
      return;
    }

    if (!attachedBand) {
      setCheckoutError(
        'Scan a guest wristband (or issue a Walk-In Band) first. Products can only be purchased using Wristband Points.'
      );
      return;
    }

    if (bandBalance < totals.totalPoints) {
      setCheckoutError(
        `Insufficient points: needs ${totals.totalPoints.toLocaleString()} Pts, band has ${bandBalance.toLocaleString()} Pts. Top up +${shortfallPoints.toLocaleString()} Pts first.`
      );
      return;
    }

    setSubmitting(true);
    try {
      const result = await executePointsOnlyAddonCheckout({
        attachedBand,
        lines: cartLines.map(({ item, qty }) => ({
          productId: item.productId,
          docId: item.id,
          name: item.name,
          categoryKey: item.categoryKey,
          divisionCode: item.divisionCode,
          unitPriceIdr: item.priceIdr,
          unitPointPrice: item.pointPrice,
          qty,
          iconKey: item.iconKey,
          reiconName: item.reiconName,
          customIconSvg: item.customIconSvg,
        })),
        agent: resolvedAgent || null,
        staffEmail,
        stationLabel: 'Counter POS PWA',
      });

      playNfcBeep('ok', true);
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate([30, 40, 30]);
      }

      const completed: CompletedReceipt = {
        refCode: result.orderRef,
        timestamp: result.timestamp,
        guestName: result.guestName,
        paymentLabel: 'Band Points (Added to Band)',
        items: result.items.map((l) => ({
          productId: l.productId,
          name: l.name,
          qty: l.qty,
          unitPrice: l.unitPrice,
          subtotal: l.subtotal,
        })),
        totalIdr: result.totalAmountIdr,
        totalPoints: result.totalPoints,
        totalUnits: result.totalUnits,
        bandCode: result.bandCode,
        remainingPoints: result.remainingPoints,
        agentName: result.agentName,
        totalCommissionIDR: result.totalCommissionIDR,
      };

      setReceipt(completed);
      onSaleCompleted?.(completed);
      setCart({});
      setShowMobileCartSheet(false);
    } catch (err: any) {
      playNfcBeep('err', true);
      setCheckoutError(err?.message || 'Could not complete point purchase. Please retry.');
    } finally {
      setSubmitting(false);
    }
  };

  // Reusable Points-Only Cashier Register Panel
  const renderRegisterPanel = (isSheet: boolean) => (
    <form
      onSubmit={handleCheckout}
      className={
        isSheet
          ? 'flex flex-col max-h-[84vh]'
          : 'bg-white rounded-2xl border border-[#E2E8F0] shadow-xs flex flex-col lg:sticky lg:top-[72px] max-h-[calc(100vh-148px)]'
      }
    >
      {/* Register Header */}
      <div className="px-4 py-3.5 border-b border-[#EEF2F6] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2">
          <Receipt className="w-4 h-4 text-[#0F766E]" />
          <h2 className="text-sm font-bold text-[#0F172A]">
            Add-On Order{' '}
            {totals.itemCount > 0 && (
              <span className="text-[#0F766E] tabular-nums">({totals.itemCount})</span>
            )}
          </h2>
        </div>
        <div className="flex items-center gap-1.5">
          {totals.itemCount > 0 && (
            <button
              type="button"
              onClick={clearCart}
              className="min-h-[36px] px-2.5 rounded-lg text-xs font-semibold text-slate-500 hover:text-red-600 hover:bg-red-50 transition-colors cursor-pointer inline-flex items-center gap-1"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Clear</span>
            </button>
          )}
          {isSheet && (
            <button
              type="button"
              onClick={() => setShowMobileCartSheet(false)}
              aria-label="Close order drawer"
              className="min-w-[36px] min-h-[36px] rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Scrollable Cart + Wristband Points Card */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {/* Closed-Loop Points-Only Wristband Card */}
        <div className="p-3.5 rounded-xl bg-[#F0FDFA] border border-[#99F6E4] space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-[#0F766E] flex items-center gap-1.5">
              <Coins className="w-3.5 h-3.5" />
              <span>Wristband Points Only</span>
            </span>
            <span className="text-[10px] font-semibold text-[#115E59]">Published Rate</span>
          </div>

          {attachedBand ? (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-bold text-[#0F172A] truncate">
                  {attachedBand.guestName || 'Caspla Guest'}
                </span>
                <span className="font-bold text-[#0F766E] tabular-nums">
                  {bandBalance.toLocaleString()} Pts
                </span>
              </div>

              {resolvedAgent && (
                <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-white/80 border border-[#99F6E4] text-[11px]">
                  <span className="font-semibold text-[#0F172A] flex items-center gap-1.5 truncate">
                    <Briefcase className="w-3 h-3 text-[#0F766E] shrink-0" />
                    <span className="truncate">{resolvedAgent.agentName}</span>
                  </span>
                  <span className="font-bold text-[#0F766E] shrink-0">
                    Comm Only ({resolvedAgent.defaultOnSiteCommissionPct}%)
                  </span>
                </div>
              )}

              {totals.totalPoints > 0 && (
                <div className="pt-1.5 border-t border-[#99F6E4]/70 space-y-1 text-[11px] tabular-nums">
                  <div className="flex items-center justify-between text-[#115E59]">
                    <span>Order Cost</span>
                    <span className="font-bold">-{totals.totalPoints.toLocaleString()} Pts</span>
                  </div>
                  <div className="flex items-center justify-between text-[#0F172A] font-semibold">
                    <span>Balance After</span>
                    <span className={shortfallPoints > 0 ? 'text-red-600 font-bold' : 'text-[#059669] font-bold'}>
                      {shortfallPoints > 0
                        ? `Short ${shortfallPoints.toLocaleString()} Pts`
                        : `${balanceAfterPurchase.toLocaleString()} Pts`}
                    </span>
                  </div>
                </div>
              )}

              {shortfallPoints > 0 && (
                <div className="pt-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setShowMobileCartSheet(false);
                      onRequestTopUpShortfall?.(shortfallPoints);
                    }}
                    className="w-full min-h-[40px] px-3 rounded-lg bg-[#D97706] hover:bg-[#B45309] text-white text-xs font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <Wallet className="w-3.5 h-3.5" />
                    <span>Top Up +{shortfallPoints.toLocaleString()} Pts Now</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-2">
              <p className="text-xs text-[#115E59] leading-relaxed">
                Cash, QRIS, and Card are accepted for <strong>Point Top-Up</strong> only. Scan a guest wristband to buy add-ons with points.
              </p>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowMobileCartSheet(false);
                    onRequestScanBand();
                  }}
                  className="min-h-[40px] px-2.5 rounded-lg bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <ScanLine className="w-3.5 h-3.5" />
                  <span>Scan Band</span>
                </button>
                {onRequestIssueWalkInBand && (
                  <button
                    type="button"
                    onClick={() => {
                      setShowMobileCartSheet(false);
                      onRequestIssueWalkInBand();
                    }}
                    className="min-h-[40px] px-2.5 rounded-lg bg-white border border-[#0F766E] text-[#0F766E] hover:bg-[#F0FDFA] text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <UserPlus className="w-3.5 h-3.5" />
                    <span>Walk-In Band</span>
                  </button>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Cart Item Rows */}
        {cartLines.length === 0 ? (
          <div className="py-8 text-center space-y-2">
            <div className="w-11 h-11 rounded-2xl bg-[#F8FAFC] border border-[#E2E8F0] text-slate-400 flex items-center justify-center mx-auto">
              <ShoppingBag className="w-5 h-5" />
            </div>
            <p className="text-sm font-semibold text-[#0F172A]">Order is empty</p>
            <p className="text-xs text-[#64748B]">
              Tap any Tour, F&B, Water Sport, or Boat item to add to the guest&apos;s wristband.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-[#F1F5F9]">
            {cartLines.map(({ item, qty }) => (
              <div
                key={item.id}
                className="py-2.5 first:pt-0 flex items-center justify-between gap-2.5"
              >
                <div className="min-w-0 flex-1">
                  <div className="text-[11px] font-semibold text-[#64748B] tabular-nums">
                    {item.productId} · {CATEGORY_MODULE_BY_KEY[item.categoryKey]?.label}
                  </div>
                  <div className="text-xs font-bold text-[#0F172A] truncate">{item.name}</div>
                  <div className="text-xs text-[#0F766E] font-semibold tabular-nums mt-0.5">
                    {(item.pointPrice * qty).toLocaleString()} Pts{' '}
                    <span className="text-slate-400 font-normal">
                      ({formatIDR(item.priceIdr * qty)})
                    </span>
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => adjustQty(item.id, -1)}
                    aria-label={`Remove one ${item.name}`}
                    className="w-9 h-9 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] hover:bg-slate-100 text-slate-700 flex items-center justify-center cursor-pointer"
                  >
                    <Minus className="w-3.5 h-3.5" />
                  </button>
                  <span className="w-7 text-center text-xs font-bold text-[#0F172A] tabular-nums">
                    {qty}
                  </span>
                  <button
                    type="button"
                    onClick={() => adjustQty(item.id, 1)}
                    aria-label={`Add one ${item.name}`}
                    className="w-9 h-9 rounded-lg border border-[#0F766E]/30 bg-[#F0FDFA] hover:bg-[#CCFBF1] text-[#0F766E] flex items-center justify-center cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {checkoutError && (
          <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-medium flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
            <span>{checkoutError}</span>
          </div>
        )}
      </div>

      {/* Pinned Total & Confirm Points Deduction CTA */}
      <div className="p-4 border-t border-[#EEF2F6] bg-[#F8FAFC] rounded-b-2xl space-y-3 shrink-0">
        <div className="flex items-baseline justify-between">
          <div>
            <div className="text-xs font-semibold text-[#64748B]">Total Points to Deduct</div>
            <div className="text-[11px] font-medium text-[#64748B] tabular-nums">
              {formatIDR(totals.totalIdr)} · Added to Band DB
            </div>
          </div>
          <div className="text-xl font-bold text-[#0F766E] tabular-nums">
            {totals.totalPoints.toLocaleString()} <span className="text-xs font-semibold">Pts</span>
          </div>
        </div>

        <button
          type="submit"
          disabled={!canSubmit}
          className="w-full min-h-[48px] rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white font-bold text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed active:scale-[0.99]"
        >
          {submitting ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <>
              <CheckCircle2 className="w-4 h-4" />
              <span>
                Confirm &amp; Deduct {totals.totalPoints.toLocaleString()} Pts
              </span>
            </>
          )}
        </button>
      </div>
    </form>
  );

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[1fr_360px] gap-4 items-start">
      {/* LEFT / MAIN: Product Catalog Cashier Grid */}
      <div className="space-y-3">
        {/* Search + Layout Toggle */}
        <div className="flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search Product ID, SKU, or name..."
              className="w-full min-h-[44px] pl-10 pr-3.5 text-sm bg-white border border-[#E2E8F0] rounded-xl focus:border-[#0F766E] focus:ring-2 focus:ring-[#0F766E]/15 focus:outline-none"
            />
          </div>

          <div className="flex items-center bg-white border border-[#E2E8F0] rounded-xl p-1 shrink-0">
            <button
              type="button"
              onClick={() => setLayoutMode('grid')}
              aria-label="Grid view"
              className={`min-w-[38px] min-h-[36px] rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
                layoutMode === 'grid'
                  ? 'bg-[#0F766E] text-white'
                  : 'text-slate-500 hover:text-slate-900'
              }`}
            >
              <LayoutGrid className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setLayoutMode('list')}
              aria-label="List view"
              className={`min-w-[38px] min-h-[36px] rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
                layoutMode === 'list'
                  ? 'bg-[#0F766E] text-white'
                  : 'text-slate-500 hover:text-slate-900'
              }`}
            >
              <List className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Category Filter Strip */}
        {!lockedCategoryKey && (
          <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-hide pb-0.5">
            <button
              type="button"
              onClick={() => setSelectedCategory('all')}
              className={`min-h-[38px] px-3.5 rounded-xl text-xs font-bold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                selectedCategory === 'all'
                  ? 'bg-[#0F172A] text-white'
                  : 'bg-white border border-[#E2E8F0] text-[#475569] hover:border-slate-300'
              }`}
            >
              All ({catalogItems.length})
            </button>
            {COUNTER_CATEGORY_MODULES.map((mod) => {
              const count = catalogItems.filter((i) => i.categoryKey === mod.key).length;
              return (
                <button
                  key={mod.key}
                  type="button"
                  onClick={() => setSelectedCategory(mod.key)}
                  className={`min-h-[38px] px-3.5 rounded-xl text-xs font-bold whitespace-nowrap shrink-0 transition-colors cursor-pointer tabular-nums ${
                    selectedCategory === mod.key
                      ? 'bg-[#0F766E] text-white'
                      : 'bg-white border border-[#E2E8F0] text-[#475569] hover:border-slate-300'
                  }`}
                >
                  {mod.label} ({count})
                </button>
              );
            })}
          </div>
        )}

        {/* Product Grid or List — Product ID, Name, Published Price & Point Price */}
        {filteredItems.length === 0 ? (
          <div className="bg-white rounded-2xl border border-[#E2E8F0] p-10 text-center space-y-2">
            <p className="text-sm font-bold text-[#0F172A]">No matching products</p>
            <p className="text-xs text-[#64748B]">
              Try searching by another Product ID, SKU, or category.
            </p>
          </div>
        ) : layoutMode === 'grid' ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 sm:gap-3">
            {filteredItems.map((item) => {
              const qty = cart[item.id] || 0;
              return (
                <div
                  key={item.id}
                  onClick={() => adjustQty(item.id, 1)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      adjustQty(item.id, 1);
                    }
                  }}
                  className={`group relative bg-white rounded-2xl border p-3.5 flex flex-col justify-between gap-2.5 text-left transition-all cursor-pointer select-none active:scale-[0.98] ${
                    qty > 0
                      ? 'border-[#0F766E] ring-2 ring-[#0F766E]/15 bg-[#F0FDFA]/30'
                      : 'border-[#E2E8F0] hover:border-[#0F766E]/60 shadow-2xs'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-[11px] font-bold tracking-tight text-[#64748B] font-mono tabular-nums truncate">
                      {item.productId}
                    </span>
                    <div
                      className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                        qty > 0
                          ? 'bg-[#0F766E] text-white'
                          : 'bg-[#F1F5F9] text-[#0F766E]'
                      }`}
                    >
                      <ItemDomainIcon
                        iconKey={item.iconKey}
                        reiconName={item.reiconName}
                        customIconSvg={item.customIconSvg}
                        label={item.name}
                        categoryKey={item.categoryKey}
                        className="w-4 h-4"
                      />
                    </div>
                  </div>

                  <div className="min-h-[38px]">
                    <div className="text-sm font-bold text-[#0F172A] leading-snug line-clamp-2">
                      {item.name}
                    </div>
                  </div>

                  <div className="pt-2 border-t border-[#F1F5F9] space-y-2">
                    <div className="flex items-baseline justify-between gap-1">
                      <span className="text-sm sm:text-base font-bold text-[#0F766E] tabular-nums">
                        {item.pointPrice.toLocaleString()} Pts
                      </span>
                      <span className="text-[11px] font-medium text-[#64748B] tabular-nums shrink-0">
                        {formatIDR(item.priceIdr)}
                      </span>
                    </div>

                    {qty > 0 ? (
                      <div
                        className="flex items-center justify-between gap-1"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          onClick={() => adjustQty(item.id, -1)}
                          aria-label={`Decrease ${item.name}`}
                          className="min-w-[38px] min-h-[38px] rounded-lg bg-white border border-[#CBD5E1] hover:bg-slate-50 text-[#0F172A] flex items-center justify-center cursor-pointer"
                        >
                          <Minus className="w-3.5 h-3.5" />
                        </button>
                        <span className="text-sm font-bold text-[#0F766E] tabular-nums">
                          {qty}
                        </span>
                        <button
                          type="button"
                          onClick={() => adjustQty(item.id, 1)}
                          aria-label={`Increase ${item.name}`}
                          className="min-w-[38px] min-h-[38px] rounded-lg bg-[#0F766E] hover:bg-[#115E59] text-white flex items-center justify-center cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : (
                      <div className="w-full min-h-[36px] rounded-lg bg-[#F8FAFC] group-hover:bg-[#F0FDFA] border border-[#E2E8F0] group-hover:border-[#99F6E4] text-xs font-semibold text-[#334155] group-hover:text-[#0F766E] flex items-center justify-center gap-1 transition-colors">
                        <Plus className="w-3.5 h-3.5" />
                        <span>Add</span>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="bg-white rounded-2xl border border-[#E2E8F0] divide-y divide-[#F1F5F9] overflow-hidden">
            {filteredItems.map((item) => {
              const qty = cart[item.id] || 0;
              return (
                <div
                  key={item.id}
                  onClick={() => adjustQty(item.id, 1)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      adjustQty(item.id, 1);
                    }
                  }}
                  className={`px-3.5 py-3 flex items-center justify-between gap-3 cursor-pointer transition-colors ${
                    qty > 0 ? 'bg-[#F0FDFA]/50' : 'hover:bg-[#F8FAFC]'
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <div className="w-9 h-9 rounded-xl bg-[#F1F5F9] text-[#0F766E] flex items-center justify-center shrink-0">
                      <ItemDomainIcon
                        iconKey={item.iconKey}
                        reiconName={item.reiconName}
                        customIconSvg={item.customIconSvg}
                        label={item.name}
                        categoryKey={item.categoryKey}
                        className="w-4 h-4"
                      />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="text-[11px] font-bold text-[#64748B] font-mono tabular-nums">
                        {item.productId}
                      </div>
                      <div className="text-sm font-bold text-[#0F172A] truncate">{item.name}</div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2.5 shrink-0">
                    <div className="text-right tabular-nums">
                      <div className="text-sm font-bold text-[#0F766E]">
                        {item.pointPrice.toLocaleString()} Pts
                      </div>
                      <div className="text-[11px] text-[#64748B]">{formatIDR(item.priceIdr)}</div>
                    </div>

                    {qty > 0 ? (
                      <div
                        className="flex items-center gap-1"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          onClick={() => adjustQty(item.id, -1)}
                          aria-label={`Decrease ${item.name}`}
                          className="w-9 h-9 rounded-lg border border-[#CBD5E1] bg-white text-[#0F172A] flex items-center justify-center cursor-pointer"
                        >
                          <Minus className="w-3.5 h-3.5" />
                        </button>
                        <span className="w-6 text-center text-xs font-bold text-[#0F766E] tabular-nums">
                          {qty}
                        </span>
                        <button
                          type="button"
                          onClick={() => adjustQty(item.id, 1)}
                          aria-label={`Increase ${item.name}`}
                          className="w-9 h-9 rounded-lg bg-[#0F766E] text-white flex items-center justify-center cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          adjustQty(item.id, 1);
                        }}
                        aria-label={`Add ${item.name}`}
                        className="w-10 h-10 rounded-xl bg-[#F0FDFA] border border-[#99F6E4] text-[#0F766E] hover:bg-[#0F766E] hover:text-white flex items-center justify-center transition-colors cursor-pointer"
                      >
                        <Plus className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* DESKTOP RIGHT COLUMN: Live Points-Only Register */}
      <div className="hidden lg:block">{renderRegisterPanel(false)}</div>

      {/* MOBILE FLOATING CART BAR */}
      {totals.itemCount > 0 && (
        <div className="lg:hidden fixed bottom-[82px] left-3 right-3 z-30">
          <button
            type="button"
            onClick={() => setShowMobileCartSheet(true)}
            className="w-full min-h-[52px] px-4 rounded-2xl bg-[#0F766E] hover:bg-[#115E59] text-white shadow-lg shadow-[#0F766E]/25 flex items-center justify-between gap-3 cursor-pointer active:scale-[0.99] transition-transform"
          >
            <div className="flex items-center gap-2.5">
              <span className="min-w-[26px] h-[26px] px-1.5 rounded-lg bg-white/20 text-xs font-bold flex items-center justify-center tabular-nums">
                {totals.itemCount}
              </span>
              <span className="text-sm font-bold">Checkout with Points</span>
            </div>
            <span className="text-sm font-bold tabular-nums">
              {totals.totalPoints.toLocaleString()} Pts →
            </span>
          </button>
        </div>
      )}

      {/* MOBILE BOTTOM SHEET: Cashier Checkout */}
      {showMobileCartSheet && (
        <div
          className="lg:hidden fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-end justify-center"
          onClick={() => setShowMobileCartSheet(false)}
        >
          <div
            className="w-full max-w-lg bg-white rounded-t-3xl shadow-2xl overflow-hidden pb-[env(safe-area-inset-bottom)]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-10 h-1.5 bg-slate-300 rounded-full mx-auto mt-2.5 mb-1" />
            {renderRegisterPanel(true)}
          </div>
        </div>
      )}

      {/* DIGITAL CONFIRMATION RECEIPT MODAL */}
      {receipt && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/65 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setReceipt(null)}
        >
          <div
            className="w-full max-w-sm bg-white rounded-2xl border border-[#E2E8F0] shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="bg-[#0F766E] text-white px-5 py-4 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <CheckCircle2 className="w-5 h-5 shrink-0" />
                <div>
                  <div className="text-sm font-bold">Added to Guest Wristband</div>
                  <div className="text-[11px] text-white/85 font-mono tabular-nums">
                    {receipt.refCode} ·{' '}
                    {new Date(receipt.timestamp).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setReceipt(null)}
                aria-label="Close receipt"
                className="p-1.5 rounded-lg hover:bg-white/15 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              <div className="p-3 rounded-xl bg-[#F0FDFA] border border-[#99F6E4] text-xs text-[#115E59] leading-relaxed">
                <strong>{receipt.totalUnits} redeemable ticket{receipt.totalUnits > 1 ? 's' : ''}</strong>{' '}
                synced live to band <strong className="font-mono">{receipt.bandCode}</strong>. No chip re-write needed—field staff can redeem immediately.
              </div>

              <div className="flex items-center justify-between text-xs text-[#64748B]">
                <span>
                  Guest: <strong className="text-[#0F172A]">{receipt.guestName}</strong>
                </span>
                <span className="font-semibold text-[#0F766E]">Band Points</span>
              </div>

              <div className="border-y border-dashed border-[#CBD5E1] py-3 space-y-2">
                {receipt.items.map((line, idx) => (
                  <div
                    key={`${line.productId}-${idx}`}
                    className="flex items-start justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0">
                      <span className="font-mono text-[11px] text-[#64748B] mr-1.5">
                        {line.productId}
                      </span>
                      <span className="font-semibold text-[#0F172A]">{line.name}</span>
                      <span className="text-[#64748B] ml-1 tabular-nums">×{line.qty}</span>
                    </div>
                    <span className="font-bold text-[#0F172A] tabular-nums shrink-0">
                      {formatIDR(line.subtotal)}
                    </span>
                  </div>
                ))}
              </div>

              <div className="space-y-1.5 text-sm">
                <div className="flex items-center justify-between font-bold text-[#0F172A]">
                  <span>Points Deducted</span>
                  <span className="text-base text-[#0F766E] tabular-nums">
                    -{receipt.totalPoints.toLocaleString()} Pts
                  </span>
                </div>
                {receipt.remainingPoints !== undefined && (
                  <div className="flex items-center justify-between text-xs font-semibold text-[#0F766E] tabular-nums">
                    <span>Remaining Band Balance</span>
                    <span>{receipt.remainingPoints.toLocaleString()} Pts</span>
                  </div>
                )}
                {receipt.agentName && (
                  <div className="flex items-center justify-between text-xs text-[#64748B] pt-1 border-t border-[#F1F5F9]">
                    <span>Agent Commission (on Redeem)</span>
                    <span className="font-semibold text-[#0F172A] tabular-nums">
                      {receipt.agentName} · {formatIDR(receipt.totalCommissionIDR || 0)}
                    </span>
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={() => setReceipt(null)}
                className="w-full min-h-[46px] rounded-xl bg-[#0F172A] hover:bg-slate-800 text-white text-sm font-bold transition-colors cursor-pointer"
              >
                Done · Next Order
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
