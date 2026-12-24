import React, { useEffect, useMemo, useState } from 'react';
import {
  collection,
  limit,
  onSnapshot,
  query,
} from 'firebase/firestore';
import {
  Banknote,
  Briefcase,
  CheckCircle2,
  Coins,
  CreditCard,
  Minus,
  Plus,
  QrCode,
  Radio,
  Receipt,
  RefreshCw,
  Search,
  ShoppingCart,
  Trash2,
  Zap,
} from 'lucide-react';
import { db, auth } from '../../lib/firebase';
import {
  CATEGORY_MODULE_BY_KEY,
  CATEGORY_MODULE_BY_ROLE,
  CategoryModuleKey,
  CategoryProductDoc,
  COUNTER_CATEGORY_MODULES,
  resolveItemIconKey,
} from '../../lib/categoryModules';
import { ItemDomainIcon } from './CategoryModuleHub';
import { NormalizedRole } from '../../lib/rbac';
import { Booking, UserProfile } from '../../types';
import {
  formatBandBookingCode,
  getBandCoinBalance,
  idrToNfcCoins,
  playNfcBeep,
  StoredWristbandDoc,
} from './nfcHubHelpers';
import {
  AgentDirectoryEntry,
  executePointsOnlyAddonCheckout,
  POS_PAYMENT_TENDER_LABELS,
  PosPaymentTender,
  resolveBandAgentAttribution,
} from '../../lib/posAddonEngine';
import { physicalIdsMatch } from '../../lib/nfcEngine';
import { useContinuousNfcScanner } from './useContinuousNfcScanner';

function getBandCodeForDoc(w: StoredWristbandDoc): string {
  if (w.bandCode) return w.bandCode;
  return formatBandBookingCode(w.bookingId || 'CASPLA', w.bandSuffix || 'A1');
}

interface RoleScopedPOSProps {
  effectiveRole: NormalizedRole;
  wristbands?: StoredWristbandDoc[];
  currentUserProfile?: UserProfile | null;
  initialBandId?: string;
}

interface CartEntry {
  product: CategoryProductDoc;
  qty: number;
}

const formatIDR = (val: number) =>
  `Rp ${Math.round(Number(val || 0)).toLocaleString('id-ID')}`;

const CATEGORY_ICON_BG: Record<CategoryModuleKey, string> = {
  package: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  tour: 'bg-violet-50 text-violet-700 border-violet-200',
  watersport: 'bg-teal-50 text-teal-700 border-teal-200',
  boat: 'bg-sky-50 text-sky-700 border-sky-200',
  fnb: 'bg-amber-50 text-amber-700 border-amber-200',
};

export default function RoleScopedPOS({
  effectiveRole,
  wristbands = [],
  currentUserProfile,
  initialBandId = '',
}: RoleScopedPOSProps) {
  const lockedRoleModule = CATEGORY_MODULE_BY_ROLE[effectiveRole] || null;

  const [products, setProducts] = useState<CategoryProductDoc[]>([]);
  const [agents, setAgents] = useState<AgentDirectoryEntry[]>([]);
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [loading, setLoading] = useState(true);

  const [selectedCategory, setSelectedCategory] = useState<'all' | CategoryModuleKey>(
    lockedRoleModule ? lockedRoleModule.key : 'all'
  );
  const [searchTerm, setSearchTerm] = useState('');
  const [cart, setCart] = useState<Record<string, number>>({});

  // Checkout state: Band Points (default) or direct Cash / QRIS / Card + optional Instant Redeem
  const [selectedBandId, setSelectedBandId] = useState(initialBandId);
  const [bandSearch, setBandSearch] = useState('');
  const [paymentTender, setPaymentTender] = useState<PosPaymentTender>('band_points');
  const [instantRedeem, setInstantRedeem] = useState<boolean>(effectiveRole === 'fnb_staff');
  const [instantRedeemManual, setInstantRedeemManual] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    title: string;
    detail?: string;
    bookingRef?: string;
  } | null>(null);

  useEffect(() => {
    if (initialBandId) {
      setSelectedBandId(initialBandId);
    }
  }, [initialBandId]);

  useEffect(() => {
    if (lockedRoleModule) {
      setSelectedCategory(lockedRoleModule.key);
    }
    if (effectiveRole === 'fnb_staff') {
      setInstantRedeem(true);
      setInstantRedeemManual(false);
    }
  }, [lockedRoleModule, effectiveRole]);

  useEffect(() => {
    const unsubProds = onSnapshot(
      query(collection(db, 'category_products'), limit(250)),
      (snap) => {
        const list: CategoryProductDoc[] = snap.docs
          .map((d) => {
            const raw = d.data() as any;
            const normCat: CategoryModuleKey =
              raw.categoryKey === 'package'
                ? 'tour'
                : raw.categoryKey === 'watersport' ||
                  raw.categoryKey === 'boat' ||
                  raw.categoryKey === 'fnb'
                ? raw.categoryKey
                : 'tour';
            return {
              id: d.id,
              ...raw,
              categoryKey: normCat,
            } as CategoryProductDoc;
          })
          .filter((p) => p.isActive !== false);
        setProducts(list);
        setLoading(false);
      },
      () => setLoading(false)
    );

    const unsubAgents = onSnapshot(
      query(collection(db, 'agents'), limit(200)),
      (snap) => {
        setAgents(
          snap.docs.map((d) => {
            const raw = d.data() as any;
            return {
              id: d.id,
              name: raw.name || raw.agencyName || raw.displayName || 'Travel Agent',
              contractMode: raw.contractMode === 'net_rate' ? 'net_rate' : 'commission',
              commissionRatePct: Number(raw.commissionRatePct ?? raw.commissionRate ?? 15),
              commissionRate: Number(raw.commissionRate ?? raw.commissionRatePct ?? 15),
              onSiteCommissionRatePct:
                raw.onSiteCommissionRatePct !== undefined
                  ? Number(raw.onSiteCommissionRatePct)
                  : Number(raw.commissionRatePct ?? raw.commissionRate ?? 15),
              productContracts: raw.productContracts,
            } as AgentDirectoryEntry;
          })
        );
      },
      () => {}
    );

    const unsubBookings = onSnapshot(
      query(collection(db, 'bookings'), limit(400)),
      (snap) => {
        setBookings(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as Booking)));
      },
      () => {}
    );

    return () => {
      unsubProds();
      unsubAgents();
      unsubBookings();
    };
  }, []);

  const activeWristbands = useMemo(
    () => (wristbands || []).filter((w) => w.status === 'active'),
    [wristbands]
  );

  const selectedBand = useMemo(
    () => activeWristbands.find((w) => w.id === selectedBandId) || null,
    [activeWristbands, selectedBandId]
  );

  const linkedBooking = useMemo(() => {
    if (!selectedBand?.bookingId) return null;
    return bookings.find((b) => b.id === selectedBand.bookingId) || null;
  }, [selectedBand, bookings]);

  const resolvedAgent = useMemo(
    () => resolveBandAgentAttribution(selectedBand, linkedBooking, agents),
    [selectedBand, linkedBooking, agents]
  );

  const filteredWristbands = useMemo(() => {
    const q = bandSearch.trim().toLowerCase();
    if (!q) return activeWristbands.slice(0, 15);
    return activeWristbands
      .filter((w) => {
        const code = getBandCodeForDoc(w).toLowerCase();
        return (
          code.includes(q) ||
          (w.uid || '').toLowerCase().includes(q) ||
          (w.guestName || '').toLowerCase().includes(q)
        );
      })
      .slice(0, 15);
  }, [activeWristbands, bandSearch]);

  const effectiveCategoryFilter: 'all' | CategoryModuleKey = lockedRoleModule
    ? lockedRoleModule.key
    : selectedCategory;

  const visibleProducts = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return products
      .filter((p) =>
        effectiveCategoryFilter === 'all' ? true : p.categoryKey === effectiveCategoryFilter
      )
      .filter((p) => {
        if (!q) return true;
        return (
          (p.name || '').toLowerCase().includes(q) ||
          (p.sku || '').toLowerCase().includes(q) ||
          (p.description || p.subtitle || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => a.categoryKey.localeCompare(b.categoryKey) || a.name.localeCompare(b.name));
  }, [products, effectiveCategoryFilter, searchTerm]);

  const cartLines = useMemo<CartEntry[]>(() => {
    return Object.entries(cart)
      .filter(([, qty]) => qty > 0)
      .map(([id, qty]) => {
        const product = products.find((p) => p.id === id);
        return product ? { product, qty } : null;
      })
      .filter((x): x is CartEntry => Boolean(x));
  }, [cart, products]);

  const totals = useMemo(() => {
    let totalItems = 0;
    let totalIdr = 0;
    let totalPoints = 0;
    for (const line of cartLines) {
      totalItems += line.qty;
      // On-site POS is strictly Published Rate (no Net Rate allowed)
      const unitIdr = Number(line.product.publishedPrice || 0);
      const unitPts = Number(line.product.pointPrice || idrToNfcCoins(unitIdr));
      totalIdr += unitIdr * line.qty;
      totalPoints += unitPts * line.qty;
    }
    return { totalItems, totalIdr, totalPoints };
  }, [cartLines]);

  // Auto-scan guest wristband (Android Web NFC + USB HID reader)
  const scanner = useContinuousNfcScanner({
    enabled: true,
    onScan: (payload) => {
      const candidates = [payload.lookupKey, payload.uid, payload.bandBookingId, payload.raw]
        .filter(Boolean)
        .map((s) => String(s).trim());

      const matched = activeWristbands.find((w) => {
        const code = getBandCodeForDoc(w).replace(/^#/, '').toUpperCase();
        const bbi = (w.bandBookingId || '').replace(/^#/, '').toUpperCase();
        return candidates.some((c) => {
          const norm = c.replace(/^#/, '').toUpperCase();
          return (
            norm === code ||
            (bbi && norm === bbi) ||
            norm === (w.id || '').toUpperCase() ||
            physicalIdsMatch(c, w.uid) ||
            (w.chipUid ? physicalIdsMatch(c, w.chipUid) : false)
          );
        });
      });

      if (matched) {
        playNfcBeep('ok', true);
        setSelectedBandId(matched.id);
        setBandSearch('');
        setFeedback({
          type: 'success',
          title: `Band Ready: ${getBandCodeForDoc(matched)} · ${matched.guestName || 'Guest'}`,
          detail: `Live balance: ${getBandCoinBalance(matched).toLocaleString()} Pts — No band rewrite needed after checkout.`,
        });
      } else {
        playNfcBeep('err', true);
        setFeedback({
          type: 'error',
          title: 'Active wristband not found',
          detail: `Scanned ID (${payload.lookupKey || payload.uid}) is not attached to an active guest booking yet.`,
        });
      }
    },
  });

  // Auto-suggest Instant Redeem when cart contains strictly F&B items (unless user manually toggled it)
  useEffect(() => {
    if (instantRedeemManual || effectiveRole === 'fnb_staff') return;
    if (cartLines.length === 0) {
      setInstantRedeem(false);
      return;
    }
    const allFnb = cartLines.every((line) => line.product.categoryKey === 'fnb');
    setInstantRedeem(allFnb);
  }, [cartLines, instantRedeemManual, effectiveRole]);

  const isBandPoints = paymentTender === 'band_points';
  const bandPointsBalance = selectedBand ? getBandCoinBalance(selectedBand) : 0;
  const hasEnoughBandPoints =
    Boolean(selectedBand) && (!isBandPoints || bandPointsBalance >= totals.totalPoints);

  const adjustQty = (productId: string, delta: number) => {
    setCart((prev) => {
      const nextQty = Math.max(0, (prev[productId] || 0) + delta);
      const next = { ...prev };
      if (nextQty === 0) {
        delete next[productId];
      } else {
        next[productId] = nextQty;
      }
      return next;
    });
  };

  const handleCompleteSale = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    if (cartLines.length === 0) {
      setFeedback({ type: 'error', title: 'Add at least one product to checkout.' });
      return;
    }
    if (!selectedBand) {
      setFeedback({
        type: 'error',
        title: 'Scan or select an active guest wristband first.',
        detail: 'Every add-on attaches directly to the guest band profile in the database — zero chip rewrite needed.',
      });
      return;
    }
    if (isBandPoints && bandPointsBalance < totals.totalPoints) {
      setFeedback({
        type: 'error',
        title: 'Insufficient wristband points',
        detail: `Needs ${totals.totalPoints.toLocaleString()} Pts, band only has ${bandPointsBalance.toLocaleString()} Pts. Top up points first, or switch payment to Cash / QRIS / Card.`,
      });
      return;
    }

    setSubmitting(true);
    try {
      const staffEmail = auth.currentUser?.email || currentUserProfile?.email || 'pos-staff';
      const result = await executePointsOnlyAddonCheckout({
        attachedBand: selectedBand,
        lines: cartLines.map(({ product, qty }) => ({
          productId: product.sku || product.id,
          docId: product.id,
          name: product.name,
          categoryKey: product.categoryKey,
          divisionCode: product.divisionCode,
          unitPriceIdr: Number(product.publishedPrice || 0),
          unitPointPrice: Number(
            product.pointPrice || idrToNfcCoins(Number(product.publishedPrice || 0))
          ),
          qty,
          iconKey: resolveItemIconKey(product.iconKey, product.name, product.categoryKey),
          reiconName: product.reiconName,
          customIconSvg: product.customIconSvg,
        })),
        agent: resolvedAgent,
        staffEmail,
        stationLabel: lockedRoleModule ? lockedRoleModule.counterLabel : 'Counter POS',
        paymentTender,
        instantRedeem,
      });

      setCart({});
      setInstantRedeemManual(false);
      playNfcBeep('ok', true);

      const tenderSummary =
        result.paymentTender === 'band_points'
          ? `-${result.totalPoints.toLocaleString()} Pts (Remaining: ${result.remainingPoints.toLocaleString()} Pts)`
          : `Paid via ${result.paymentMethod} (${formatIDR(result.totalAmountIdr)})`;

      const statusSummary = result.instantRedeemed
        ? 'Delivered & redeemed immediately — revenue posted.'
        : 'Added to band live (no chip rewrite needed) — ready for field staff redemption.';

      const agentNote = result.agentName
        ? ` Agent ${result.agentName} commission (${formatIDR(result.totalCommissionIDR)}) ${
            result.instantRedeemed ? 'matured to payable.' : 'queued pending redemption.'
          }`
        : '';

      setFeedback({
        type: 'success',
        title: result.instantRedeemed
          ? `Delivered & Redeemed ${result.totalUnits} Item${result.totalUnits > 1 ? 's' : ''} (${result.orderRef})`
          : `Added ${result.totalUnits} Ticket${result.totalUnits > 1 ? 's' : ''} to Band ${result.bandCode} (${result.orderRef})`,
        detail: `${result.guestName} · ${tenderSummary} · ${statusSummary}${agentNote}`,
        bookingRef: result.orderRef,
      });
    } catch (err: any) {
      playNfcBeep('err', true);
      setFeedback({
        type: 'error',
        title: 'Checkout failed',
        detail: err?.message || 'Could not complete add-on purchase.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-[#0F766E]">
            {lockedRoleModule
              ? `${lockedRoleModule.label} Counter · Live Band POS`
              : 'On-Site Add-On Sales · Zero Band Rewrite'}
          </p>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight mt-0.5">
            {effectiveRole === 'fnb_staff'
              ? 'Restaurant Order / POS'
              : 'Point of Sales (Add-Ons)'}
          </h1>
          <p className="text-sm text-slate-500 mt-0.5">
            {effectiveRole === 'fnb_staff'
              ? 'Tap guest wristband to charge Band Points or Cash/QRIS/Card and redeem food & drink orders in one step.'
              : 'Tap a guest band and sell extra Tours, Watersports, Boat tickets, or F&B via Band Points or direct Cash/QRIS/Card. Updates sync live — never rewrite the band.'}
          </p>
        </div>

        <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-[#F0FDFA] border border-[#99F6E4] text-xs font-semibold text-[#0F766E] self-start sm:self-auto">
          <Radio className="w-3.5 h-3.5" />
          <span>No Chip Rewrite · Live Sync to Field Scanners</span>
        </div>
      </div>

      {/* Feedback Toast */}
      {feedback && (
        <div
          className={`rounded-2xl border px-4 py-3 flex items-start justify-between gap-3 ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          <div className="flex items-start gap-2.5">
            <CheckCircle2
              className={`w-5 h-5 shrink-0 mt-0.5 ${
                feedback.type === 'success' ? 'text-emerald-600' : 'text-red-600'
              }`}
            />
            <div>
              <p className="text-sm font-bold">{feedback.title}</p>
              {feedback.detail && <p className="text-xs opacity-90 mt-0.5">{feedback.detail}</p>}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-xs font-semibold opacity-70 hover:opacity-100 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Main 2-Column POS Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* LEFT: Product Catalog (8 cols) */}
        <div className="lg:col-span-8 space-y-4">
          <div className="bg-white border border-[#EBE9E2] rounded-2xl p-3.5 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder={
                    lockedRoleModule
                      ? `Search ${lockedRoleModule.label} products or SKU...`
                      : 'Search products, packages, or SKU...'
                  }
                  className="w-full pl-9 pr-3 py-2 text-sm border border-[#E5E3DC] rounded-xl bg-[#FAF9F6] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#0F766E]/25 focus:border-[#0F766E]"
                />
              </div>

              {!lockedRoleModule ? (
                <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
                  <button
                    type="button"
                    onClick={() => setSelectedCategory('all')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold shrink-0 transition-colors cursor-pointer ${
                      selectedCategory === 'all'
                        ? 'bg-[#0F766E] text-white'
                        : 'bg-[#F3F2EE] text-slate-700 hover:bg-[#EAE8E1]'
                    }`}
                  >
                    All
                  </button>
                  {COUNTER_CATEGORY_MODULES.map((mod) => (
                    <button
                      key={mod.key}
                      type="button"
                      onClick={() => setSelectedCategory(mod.key)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold shrink-0 transition-colors cursor-pointer ${
                        selectedCategory === mod.key
                          ? 'bg-[#0F766E] text-white'
                          : 'bg-[#F3F2EE] text-slate-700 hover:bg-[#EAE8E1]'
                      }`}
                    >
                      {mod.label}
                    </button>
                  ))}
                </div>
              ) : (
                <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[#F3F2EE] text-xs font-semibold text-slate-700 shrink-0">
                  <ItemDomainIcon
                    iconKey={lockedRoleModule.defaultIconKey}
                    className="w-4 h-4 text-[#0F766E]"
                  />
                  <span>{lockedRoleModule.label} Only</span>
                </div>
              )}
            </div>
          </div>

          {/* Product Grid */}
          {loading ? (
            <div className="bg-white border border-[#EBE9E2] rounded-2xl p-10 text-center text-sm text-slate-500">
              Loading products...
            </div>
          ) : visibleProducts.length === 0 ? (
            <div className="bg-white border border-[#EBE9E2] rounded-2xl p-10 text-center space-y-2">
              <p className="text-sm font-semibold text-slate-800">
                No products available in this category yet.
              </p>
              <p className="text-xs text-slate-500">
                Add products from the Products menu to sell them as wristband add-ons.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {visibleProducts.map((prod) => {
                const qty = cart[prod.id] || 0;
                const iconKey = resolveItemIconKey(prod.iconKey, prod.name, prod.categoryKey);
                const publishedPrice = Number(prod.publishedPrice || 0);
                const pts = Number(prod.pointPrice || idrToNfcCoins(publishedPrice));
                const modMeta = CATEGORY_MODULE_BY_KEY[prod.categoryKey];

                return (
                  <div
                    key={prod.id}
                    className={`bg-white rounded-2xl border p-4 flex flex-col justify-between gap-3 transition-all ${
                      qty > 0
                        ? 'border-[#0F766E] ring-1 ring-[#0F766E]/20'
                        : 'border-[#EBE9E2] hover:border-slate-300'
                    }`}
                  >
                    <div className="flex items-start gap-3">
                      <div
                        className={`w-11 h-11 rounded-xl border flex items-center justify-center shrink-0 ${CATEGORY_ICON_BG[prod.categoryKey]}`}
                      >
                        <ItemDomainIcon
                          iconKey={iconKey}
                          reiconName={prod.reiconName}
                          customIconSvg={prod.customIconSvg}
                          className="w-5 h-5"
                        />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-semibold text-slate-400 uppercase tracking-wide truncate font-mono">
                            {modMeta.label} · {prod.sku}
                          </span>
                        </div>
                        <h3 className="text-sm font-bold text-slate-900 leading-snug mt-0.5">
                          {prod.name}
                        </h3>
                        {(prod.description || prod.subtitle) && (
                          <p className="text-xs text-slate-500 line-clamp-2 mt-0.5">
                            {prod.description || prod.subtitle}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="pt-2.5 border-t border-[#F1EFEA] flex items-end justify-between gap-2">
                      <div className="tabular-nums">
                        <div className="text-base font-bold text-[#0F766E]">
                          {pts.toLocaleString()} Pts
                        </div>
                        <div className="text-[11px] text-slate-500 mt-0.5">
                          {formatIDR(publishedPrice)}/{prod.unitLabel || 'pax'}
                        </div>
                      </div>

                      {qty === 0 ? (
                        <button
                          type="button"
                          onClick={() => adjustQty(prod.id, 1)}
                          className="inline-flex items-center gap-1 px-3.5 py-2 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold transition-colors cursor-pointer shrink-0"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>Add</span>
                        </button>
                      ) : (
                        <div className="inline-flex items-center gap-1.5 bg-[#F3F2EE] rounded-xl p-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => adjustQty(prod.id, -1)}
                            className="w-7 h-7 rounded-lg bg-white border border-[#E5E3DC] flex items-center justify-center text-slate-700 hover:bg-slate-50 cursor-pointer"
                            aria-label="Decrease quantity"
                          >
                            <Minus className="w-3.5 h-3.5" />
                          </button>
                          <span className="w-6 text-center text-xs font-bold text-slate-900 tabular-nums">
                            {qty}
                          </span>
                          <button
                            type="button"
                            onClick={() => adjustQty(prod.id, 1)}
                            className="w-7 h-7 rounded-lg bg-[#0F766E] text-white flex items-center justify-center hover:bg-[#115E59] cursor-pointer"
                            aria-label="Increase quantity"
                          >
                            <Plus className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* RIGHT: Wristband Points-Only Checkout (4 cols) */}
        <form
          onSubmit={handleCompleteSale}
          className="lg:col-span-4 bg-white border border-[#EBE9E2] rounded-2xl p-5 space-y-4 lg:sticky lg:top-4"
        >
          <div className="flex items-center justify-between border-b border-[#F1EFEA] pb-3">
            <div className="flex items-center gap-2">
              <ShoppingCart className="w-4 h-4 text-[#0F766E]" />
              <h2 className="text-sm font-bold text-slate-900">
                Add-On Order ({totals.totalItems})
              </h2>
            </div>
            {cartLines.length > 0 && (
              <button
                type="button"
                onClick={() => setCart({})}
                className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-red-600 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Clear
              </button>
            )}
          </div>

          {/* Active Guest Wristband Selector with Always-On Tap Scan */}
          <div className="p-3 rounded-xl bg-[#F0FDFA] border border-[#99F6E4] space-y-2">
            <div className="flex items-center justify-between gap-2 text-[11px] font-bold uppercase tracking-wide text-[#0F766E]">
              <span className="flex items-center gap-1.5">
                <Radio className="w-3.5 h-3.5" />
                <span>Guest Wristband</span>
              </span>
              {scanner.status === 'tap_to_arm' ? (
                <button
                  type="button"
                  onClick={() => scanner.armScanner()}
                  className="text-[11px] font-semibold underline text-[#0F766E] hover:text-[#115E59] cursor-pointer"
                >
                  Enable NFC Tap
                </button>
              ) : (
                <span className="text-[10px] font-medium normal-case text-[#115E59]">
                  {scanner.status === 'scanning' ? 'NFC Ready · Tap band' : 'Reader Ready · Tap band'}
                </span>
              )}
            </div>
            <input
              type="text"
              value={bandSearch}
              onChange={(e) => setBandSearch(e.target.value)}
              placeholder="Tap band or search #Code / guest..."
              className="w-full px-2.5 py-1.5 text-xs bg-white border border-[#99F6E4] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0F766E]/25"
            />
            <select
              value={selectedBandId}
              onChange={(e) => setSelectedBandId(e.target.value)}
              className="w-full px-2.5 py-2 text-xs bg-white border border-[#99F6E4] rounded-lg focus:outline-none font-medium cursor-pointer"
            >
              <option value="">-- Select Active Wristband --</option>
              {filteredWristbands.map((w) => {
                const pts = getBandCoinBalance(w);
                return (
                  <option key={w.id} value={w.id}>
                    {getBandCodeForDoc(w)} · {w.guestName || 'Guest'} ({pts.toLocaleString()} Pts)
                  </option>
                );
              })}
            </select>
            {selectedBand && (
              <div className="space-y-1.5 pt-1">
                <div className="flex items-center justify-between text-xs tabular-nums">
                  <span className="text-[#115E59]">Current Points:</span>
                  <span
                    className={`font-bold ${
                      !isBandPoints || hasEnoughBandPoints ? 'text-[#059669]' : 'text-red-600'
                    }`}
                  >
                    {bandPointsBalance.toLocaleString()} Pts
                  </span>
                </div>
                {isBandPoints && totals.totalPoints > 0 && bandPointsBalance < totals.totalPoints && (
                  <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2 py-1">
                    Short by {(totals.totalPoints - bandPointsBalance).toLocaleString()} Pts — Top up at counter, or switch tender below to Cash / QRIS / Card.
                  </p>
                )}
                {resolvedAgent && (
                  <div className="flex items-center justify-between text-[11px] px-2.5 py-1.5 rounded-lg bg-white border border-[#99F6E4]">
                    <span className="font-semibold text-[#0F172A] flex items-center gap-1 truncate">
                      <Briefcase className="w-3 h-3 text-[#0F766E] shrink-0" />
                      <span className="truncate">{resolvedAgent.agentName}</span>
                    </span>
                    <span className="font-bold text-[#0F766E] shrink-0">
                      Comm Only ({resolvedAgent.defaultOnSiteCommissionPct}%)
                    </span>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Payment Tender Selector */}
          <div className="space-y-1.5">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              Payment Method
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {(
                [
                  { id: 'band_points', label: 'Band Points', icon: Coins },
                  { id: 'cash', label: 'Cash', icon: Banknote },
                  { id: 'qris', label: 'QRIS', icon: QrCode },
                  { id: 'card', label: 'Card / EDC', icon: CreditCard },
                ] as Array<{
                  id: PosPaymentTender;
                  label: string;
                  icon: React.ComponentType<{ className?: string }>;
                }>
              ).map((opt) => {
                const Icon = opt.icon;
                const active = paymentTender === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setPaymentTender(opt.id)}
                    className={`flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-lg border text-xs font-semibold transition-colors cursor-pointer ${
                      active
                        ? 'bg-[#0F766E] border-[#0F766E] text-white'
                        : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5 shrink-0" />
                    <span>{opt.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Cart Items */}
          {cartLines.length === 0 ? (
            <div className="py-5 text-center text-xs text-slate-400">
              Select products from the left to attach onto the guest&apos;s wristband.
            </div>
          ) : (
            <div className="space-y-2.5 max-h-52 overflow-y-auto pr-1">
              {cartLines.map(({ product, qty }) => {
                const unitPrice = Number(product.publishedPrice || 0);
                const unitPts = Number(product.pointPrice || idrToNfcCoins(unitPrice));
                return (
                  <div
                    key={product.id}
                    className="flex items-center justify-between gap-2 text-xs pb-2 border-b border-[#F5F4F0] last:border-0"
                  >
                    <div className="min-w-0">
                      <p className="font-semibold text-slate-900 truncate">{product.name}</p>
                      <p className="text-slate-500 tabular-nums">
                        {qty} × {isBandPoints ? `${unitPts.toLocaleString()} Pts` : formatIDR(unitPrice)}
                      </p>
                    </div>
                    <span className="font-bold text-[#0F766E] tabular-nums shrink-0">
                      {isBandPoints
                        ? `${(unitPts * qty).toLocaleString()} Pts`
                        : formatIDR(unitPrice * qty)}
                    </span>
                  </div>
                );
              })}
            </div>
          )}

          {/* Deliver & Redeem Immediately Toggle (ideal for F&B / Restaurant) */}
          <label className="flex items-start gap-2.5 p-3 rounded-xl border border-slate-200 bg-slate-50/70 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={instantRedeem}
              onChange={(e) => {
                setInstantRedeem(e.target.checked);
                setInstantRedeemManual(true);
              }}
              className="mt-0.5 w-4 h-4 accent-[#0F766E] rounded cursor-pointer"
            />
            <div className="min-w-0 flex-1">
              <div className="text-xs font-semibold text-slate-900 flex items-center gap-1.5">
                <Zap className="w-3.5 h-3.5 text-[#0F766E]" />
                <span>Deliver &amp; Redeem Immediately</span>
              </div>
              <p className="text-[11px] text-slate-500 mt-0.5 leading-snug">
                {instantRedeem
                  ? 'Best for Restaurant / Bar: marks items redeemed now and recognizes revenue immediately.'
                  : 'Best for Watersport / Tour / Boat: adds tickets live to band (no chip rewrite) for field staff to redeem on spot.'}
              </p>
            </div>
          </label>

          {/* Total & Submit */}
          <div className="pt-3 border-t border-[#EBE9E2] space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-500">
                {isBandPoints ? 'Total Points' : `Total (${POS_PAYMENT_TENDER_LABELS[paymentTender]})`}
              </span>
              <div className="text-right tabular-nums">
                {isBandPoints ? (
                  <>
                    <div className="text-lg font-bold text-[#0F766E] flex items-center justify-end gap-1">
                      <Coins className="w-4 h-4" />
                      <span>{totals.totalPoints.toLocaleString()} Pts</span>
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {formatIDR(totals.totalIdr)} · {instantRedeem ? 'Recognized Now' : 'Earned on Redeem'}
                    </div>
                  </>
                ) : (
                  <>
                    <div className="text-lg font-bold text-[#0F766E]">
                      {formatIDR(totals.totalIdr)}
                    </div>
                    <div className="text-[11px] text-slate-500">
                      Direct {POS_PAYMENT_TENDER_LABELS[paymentTender]} · {instantRedeem ? 'Recognized Now' : 'Earned on Redeem'}
                    </div>
                  </>
                )}
              </div>
            </div>

            <button
              type="submit"
              disabled={submitting || cartLines.length === 0 || !selectedBand || !hasEnoughBandPoints}
              className="w-full py-3 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-sm font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
            >
              {submitting ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  <span>Processing...</span>
                </>
              ) : instantRedeem ? (
                <>
                  <Zap className="w-4 h-4" />
                  <span>
                    {isBandPoints
                      ? 'Deduct Points & Redeem Now'
                      : `Charge ${POS_PAYMENT_TENDER_LABELS[paymentTender]} & Redeem Now`}
                  </span>
                </>
              ) : (
                <>
                  <Receipt className="w-4 h-4" />
                  <span>
                    {isBandPoints
                      ? 'Deduct Points & Add to Band'
                      : `Charge ${POS_PAYMENT_TENDER_LABELS[paymentTender]} & Add to Band`}
                  </span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
