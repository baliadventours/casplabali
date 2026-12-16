import React, { useEffect, useMemo, useState } from 'react';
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
  where,
} from 'firebase/firestore';
import {
  AlertCircle,
  Car,
  CheckCircle2,
  Coffee,
  Compass,
  Edit2,
  Loader2,
  Package,
  Plus,
  Search,
  Ship,
  Trash2,
  UtensilsCrossed,
  Waves,
  X,
} from 'lucide-react';
import { db } from '../../lib/firebase';
import { Booking, Tour, UserProfile } from '../../types';
import { cn } from '../../lib/utils';
import {
  CATEGORY_MODULE_BY_KEY,
  CategoryModuleKey,
  CategoryPackageInclusion,
  CategoryProductDoc,
  computeProductCommission,
  COUNTER_CATEGORY_MODULES,
  CounterCategoryKey,
  ItemIconKey,
  resolveItemIconKey,
} from '../../lib/categoryModules';
import { NFC_COIN_VALUE_IDR, StoredWristbandDoc } from './nfcHubHelpers';
import { canDirectDelete as checkCanDirectDelete, NormalizedRole } from '../../lib/rbac';
import { BUILTIN_REICON_PRESETS } from '../../lib/reiconUtils';
import ReiconPicker, { SafeSvgIcon } from './ReiconPicker';
import {
  buildProductBundleFromCategoryPackage,
  hydratePackageInclusionsWithCatalogPrices,
  normalizeRevenueDivision,
  REVENUE_ACCOUNT_BY_DIVISION,
  scaleAmountsToTarget,
} from '../../lib/packageAccounting';

interface CategoryModuleHubProps {
  categoryKey: CategoryModuleKey;
  bookings?: Booking[];
  wristbands?: StoredWristbandDoc[];
  tours?: Tour[];
  effectiveRole: NormalizedRole;
  currentUserProfile?: UserProfile | null;
  onNavigateMenu?: (menuId: string) => void;
}

/** Crisp minimalist Jetski inline SVG matching 1.8px stroke geometry */
function JetskiIcon({ className = 'h-4 w-4' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.85}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M14 7l2.5 3H21l-1.8 4.2a2 2 0 0 1-1.85 1.2H5.5L3 12.5h5.5l2.5-3.5H14z" />
      <path d="M12.5 5.5h3" />
      <path d="M2 19c1.5-1 3-1 4.5 0s3 1 4.5 0 3-1 4.5 0 3 1 4.5 0" />
    </svg>
  );
}

/** Renders saved Reicon SVG or domain icon (package / boat / jetski / snorkel / food / drink / car / tour) */
export function ItemDomainIcon({
  iconKey,
  reiconName,
  customIconSvg,
  label,
  categoryKey,
  className = 'h-4 w-4',
}: {
  iconKey?: string | null;
  reiconName?: string | null;
  customIconSvg?: string | null;
  label?: string | null;
  categoryKey?: CategoryModuleKey | null;
  className?: string;
}) {
  if (customIconSvg) {
    return <SafeSvgIcon svgMarkup={customIconSvg} className={className} />;
  }
  if (reiconName) {
    const preset = BUILTIN_REICON_PRESETS.find(
      (p) => p.name.toLowerCase() === reiconName.trim().toLowerCase()
    );
    if (preset) {
      return <SafeSvgIcon svgMarkup={preset.svg} className={className} />;
    }
  }
  const resolved = resolveItemIconKey(iconKey, label, categoryKey);
  switch (resolved) {
    case 'package':
      return <Package className={className} />;
    case 'boat':
      return <Ship className={className} />;
    case 'jetski':
      return <JetskiIcon className={className} />;
    case 'snorkel':
    case 'watersport':
      return <Waves className={className} />;
    case 'food':
      return <UtensilsCrossed className={className} />;
    case 'drink':
      return <Coffee className={className} />;
    case 'car':
      return <Car className={className} />;
    case 'tour':
    default:
      return <Compass className={className} />;
  }
}

const CATEGORY_ICON_SURFACE: Record<CategoryModuleKey, string> = {
  package: 'bg-emerald-50 border-emerald-200 text-emerald-700',
  tour: 'bg-violet-50 border-violet-200 text-violet-700',
  boat: 'bg-sky-50 border-sky-200 text-sky-700',
  watersport: 'bg-teal-50 border-teal-200 text-teal-700',
  fnb: 'bg-amber-50 border-amber-200 text-amber-700',
};

function formatIdr(value: number): string {
  return `Rp ${Math.round(Number(value || 0)).toLocaleString('id-ID')}`;
}

function getDefaultSvgForCategory(cat: CategoryModuleKey): {
  reiconName: string;
  svg: string;
} {
  const preset =
    BUILTIN_REICON_PRESETS.find((p) => p.category === cat) || BUILTIN_REICON_PRESETS[0];
  return { reiconName: preset.name, svg: preset.svg };
}

export default function CategoryModuleHub({
  categoryKey,
  effectiveRole,
  currentUserProfile,
}: CategoryModuleHubProps) {
  const meta = CATEGORY_MODULE_BY_KEY[categoryKey];
  const isPackageModule = categoryKey === 'package';
  const allowDirectDelete = checkCanDirectDelete(effectiveRole, currentUserProfile?.email);

  const [products, setProducts] = useState<CategoryProductDoc[]>([]);
  const [allCatalogProducts, setAllCatalogProducts] = useState<CategoryProductDoc[]>([]);
  const [loadingProducts, setLoadingProducts] = useState(true);
  const [productSearch, setProductSearch] = useState('');
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Add / Edit Product or Package Modal State (Exact 12 fields + Package items)
  const [showProductModal, setShowProductModal] = useState(false);
  const [editingProduct, setEditingProduct] = useState<CategoryProductDoc | null>(null);
  const [savingProduct, setSavingProduct] = useState(false);

  const [prodSku, setProdSku] = useState('');
  const [prodIconKey, setProdIconKey] = useState<ItemIconKey>(meta.defaultIconKey);
  const [prodReiconName, setProdReiconName] = useState(meta.defaultReiconName);
  const [prodIconWeight, setProdIconWeight] = useState<'Outline' | 'Filled'>('Outline');
  const [prodCustomIconSvg, setProdCustomIconSvg] = useState('');
  const [prodName, setProdName] = useState('');
  const [prodDescription, setProdDescription] = useState('');
  const [prodPublishedPrice, setProdPublishedPrice] = useState('250000');
  const [prodNetPrice, setProdNetPrice] = useState('200000');
  const [prodCommissionPct, setProdCommissionPct] = useState('20');
  const [prodPointPrice, setProdPointPrice] = useState('250');
  const [prodUnit, setProdUnit] = useState(meta.defaultUnit);
  const [prodSchedule, setProdSchedule] = useState('08:00 – 16:30');
  const [prodCapacity, setProdCapacity] = useState('40');
  const [prodBandLabel, setProdBandLabel] = useState('');

  // Package-only item picker & manual builder
  const [prodInclusions, setProdInclusions] = useState<CategoryPackageInclusion[]>([]);
  const [pickerCategoryFilter, setPickerCategoryFilter] = useState<'all' | CounterCategoryKey>('all');
  const [activeInclusionIconIdx, setActiveInclusionIconIdx] = useState<number | null>(null);

  useEffect(() => {
    setBanner(null);
    setProductSearch('');
    setShowProductModal(false);
    setActiveInclusionIconIdx(null);
  }, [categoryKey]);

  // Subscribe to category_products
  useEffect(() => {
    setLoadingProducts(true);

    if (categoryKey === 'package' || categoryKey === 'tour') {
      const qAll = query(collection(db, 'category_products'), limit(250));
      const unsub = onSnapshot(
        qAll,
        (snap) => {
          const allList: CategoryProductDoc[] = snap.docs
            .map((d) => {
              const raw = d.data() as any;
              const isLegacyPackage =
                raw.categoryKey === 'package' ||
                raw.isPackage === true ||
                (Array.isArray(raw.includedItems) && raw.includedItems.length > 0);
              const normalizedCat: CategoryModuleKey = isLegacyPackage
                ? 'package'
                : raw.categoryKey === 'watersport' ||
                    raw.categoryKey === 'boat' ||
                    raw.categoryKey === 'fnb'
                  ? raw.categoryKey
                  : 'tour';
              return {
                id: d.id,
                ...raw,
                categoryKey: normalizedCat,
                description: raw.description ?? raw.subtitle ?? '',
                isPackage: isLegacyPackage,
              } as CategoryProductDoc;
            })
            .sort((a, b) => (a.name || '').localeCompare(b.name || ''));

          setAllCatalogProducts(allList);
          setProducts(
            categoryKey === 'package'
              ? allList.filter((p) => p.categoryKey === 'package' || p.isPackage)
              : allList.filter((p) => p.categoryKey === 'tour' && !p.isPackage)
          );
          setLoadingProducts(false);
        },
        () => {
          setLoadingProducts(false);
        }
      );
      return () => unsub();
    }

    const qCat = query(
      collection(db, 'category_products'),
      where('categoryKey', '==', categoryKey),
      limit(150)
    );
    const unsub = onSnapshot(
      qCat,
      (snap) => {
        const list: CategoryProductDoc[] = snap.docs
          .map((d) => {
            const raw = d.data() as any;
            return {
              id: d.id,
              ...raw,
              description: raw.description ?? raw.subtitle ?? '',
            } as CategoryProductDoc;
          })
          .sort((a, b) => (a.name || '').localeCompare(b.name || ''));
        setProducts(list);
        setAllCatalogProducts(list);
        setLoadingProducts(false);
      },
      () => {
        setLoadingProducts(false);
      }
    );
    return () => unsub();
  }, [categoryKey]);

  const showToast = (type: 'success' | 'error', text: string) => {
    setBanner({ type, text });
    window.setTimeout(() => {
      setBanner((prev) => (prev?.text === text ? null : prev));
    }, 5000);
  };

  const filteredProducts = useMemo(() => {
    const q = productSearch.trim().toLowerCase();
    if (!q) return products;
    return products.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.sku.toLowerCase().includes(q) ||
        (p.description || p.subtitle || '').toLowerCase().includes(q) ||
        (p.redeemLabel || '').toLowerCase().includes(q) ||
        (p.includedItems || []).some((inc) => inc.label.toLowerCase().includes(q))
    );
  }, [products, productSearch]);

  // Products available to pick from Tour, Boat, Watersport & F&B inside Package form
  const pickableCatalogProducts = useMemo(() => {
    return allCatalogProducts
      .filter((p) => p.isActive !== false)
      .filter(
        (p) =>
          !p.isPackage &&
          (p.categoryKey === 'tour' ||
            p.categoryKey === 'boat' ||
            p.categoryKey === 'watersport' ||
            p.categoryKey === 'fnb')
      )
      .filter((p) =>
        pickerCategoryFilter === 'all' ? true : p.categoryKey === pickerCategoryFilter
      );
  }, [allCatalogProducts, pickerCategoryFilter]);

  const openCreateModal = () => {
    setEditingProduct(null);
    const prefix = isPackageModule ? 'PKG' : categoryKey.toUpperCase().slice(0, 4);
    const rnd = Math.random().toString(36).slice(2, 5).toUpperCase();
    const defaultIcon = getDefaultSvgForCategory(categoryKey);

    setProdSku(`${prefix}-${rnd}`);
    setProdIconKey(meta.defaultIconKey);
    setProdReiconName(defaultIcon.reiconName);
    setProdIconWeight('Outline');
    setProdCustomIconSvg(defaultIcon.svg);
    setProdName('');
    setProdDescription('');
    setProdPublishedPrice(isPackageModule ? '0' : '250000');
    setProdNetPrice(isPackageModule ? '0' : '200000');
    setProdCommissionPct('20');
    setProdPointPrice(isPackageModule ? '0' : '250');
    setProdUnit(meta.defaultUnit);
    setProdSchedule('08:00 – 16:30');
    setProdCapacity('40');
    setProdBandLabel('');
    setProdInclusions([]);
    setPickerCategoryFilter('all');
    setActiveInclusionIconIdx(null);
    setShowProductModal(true);
  };

  const syncPackageTotalsFromInclusions = (
    nextInclusions: CategoryPackageInclusion[],
    forceUpdate = false,
    prevInclusions?: CategoryPackageInclusion[]
  ) => {
    if (!isPackageModule) return;
    const prevSum = (prevInclusions || prodInclusions).reduce(
      (s, inc) => s + Math.max(0, Number(inc.allocatedRevenue || 0)),
      0
    );
    const currentPub = Math.max(0, Number(prodPublishedPrice) || 0);
    // Auto-sync package totals if forced, or if package rate was 0, or if it previously tracked the sum of items
    const shouldAutoSync = forceUpdate || currentPub === 0 || Math.abs(currentPub - prevSum) <= 1;
    if (!shouldAutoSync) return;

    const nextPubSum = nextInclusions.reduce(
      (s, inc) => s + Math.max(0, Math.round(Number(inc.allocatedRevenue || 0))),
      0
    );
    const pct = Math.max(0, Math.min(100, Number(prodCommissionPct) || 0));
    const nextNetSum = nextInclusions.reduce((s, inc) => {
      const alloc = Math.max(0, Math.round(Number(inc.allocatedRevenue || 0)));
      const unitNet =
        typeof inc.unitNetPrice === 'number' && inc.unitNetPrice > 0
          ? Math.min(alloc, Math.round(inc.unitNetPrice * Math.max(1, Number(inc.qty || 1))))
          : Math.round(alloc * (1 - pct / 100));
      return s + unitNet;
    }, 0);

    setProdPublishedPrice(String(nextPubSum));
    setProdNetPrice(String(nextNetSum));
    if (nextPubSum > 0) {
      const nextPct = Math.max(0, Math.round(((nextPubSum - nextNetSum) / nextPubSum) * 1000) / 10);
      setProdCommissionPct(String(nextPct));
    }
    setProdPointPrice(String(Math.round(nextPubSum / NFC_COIN_VALUE_IDR)));
  };

  const openEditModal = (p: CategoryProductDoc) => {
    const fallbackIcon = getDefaultSvgForCategory(categoryKey);
    const hydratedInclusions =
      Array.isArray(p.includedItems) && p.includedItems.length > 0
        ? hydratePackageInclusionsWithCatalogPrices(p.includedItems, allCatalogProducts)
        : [];
    setEditingProduct(p);
    setProdSku(p.sku || '');
    setProdIconKey(resolveItemIconKey(p.iconKey, p.name, categoryKey));
    setProdReiconName(p.reiconName || meta.defaultReiconName);
    setProdIconWeight(p.iconWeight === 'Filled' ? 'Filled' : 'Outline');
    setProdCustomIconSvg(p.customIconSvg || fallbackIcon.svg);
    setProdName(p.name || '');
    setProdDescription(p.description || p.subtitle || '');
    setProdPublishedPrice(String(p.publishedPrice || 0));
    setProdNetPrice(String(p.netAgentPrice || 0));
    const comm = computeProductCommission(p.publishedPrice, p.netAgentPrice, p.commissionRatePct);
    setProdCommissionPct(String(comm.pct));
    setProdPointPrice(
      String(p.pointPrice ?? Math.round((p.publishedPrice || 0) / NFC_COIN_VALUE_IDR))
    );
    setProdUnit(p.unitLabel || meta.defaultUnit);
    setProdSchedule(p.scheduleSlot || '');
    setProdCapacity(String(p.capacity ?? 0));
    setProdBandLabel(p.redeemLabel || '');
    setProdInclusions(hydratedInclusions);
    setPickerCategoryFilter('all');
    setActiveInclusionIconIdx(null);
    setShowProductModal(true);
  };

  const handlePickProductIntoPackage = (sourceProd: CategoryProductDoc) => {
    const targetCat: CounterCategoryKey =
      sourceProd.categoryKey === 'boat' ||
      sourceProd.categoryKey === 'watersport' ||
      sourceProd.categoryKey === 'fnb'
        ? sourceProd.categoryKey
        : 'tour';
    const itemPubPrice = Math.max(0, Math.round(Number(sourceProd.publishedPrice || 0)));
    const itemNetPrice = Math.max(
      0,
      Math.round(Number(sourceProd.netAgentPrice || itemPubPrice))
    );
    const newInc: CategoryPackageInclusion = {
      label: sourceProd.redeemLabel || sourceProd.name,
      categoryKey: targetCat,
      divisionCode: normalizeRevenueDivision(
        sourceProd.divisionCode,
        targetCat,
        sourceProd.name
      ),
      allocatedRevenue: itemPubPrice,
      unitPublishedPrice: itemPubPrice,
      unitNetPrice: itemNetPrice,
      qty: 1,
      iconKey: resolveItemIconKey(sourceProd.iconKey, sourceProd.name, targetCat),
      reiconName: sourceProd.reiconName,
      iconWeight: sourceProd.iconWeight,
      customIconSvg: sourceProd.customIconSvg,
      sourceProductId: sourceProd.id,
    };
    const nextList = [...prodInclusions, newInc];
    setProdInclusions(nextList);
    syncPackageTotalsFromInclusions(nextList, false, prodInclusions);
  };

  const handleDistributePackageRateToItems = () => {
    const targetPub = Math.max(0, Math.round(Number(prodPublishedPrice) || 0));
    if (prodInclusions.length === 0 || targetPub <= 0) return;
    const weights = prodInclusions.map((inc) =>
      Math.max(0, Number(inc.allocatedRevenue || inc.unitPublishedPrice || 0))
    );
    const distributed = scaleAmountsToTarget(weights, targetPub);
    setProdInclusions((prev) =>
      prev.map((inc, idx) => ({
        ...inc,
        allocatedRevenue: distributed[idx] || 0,
      }))
    );
  };

  const packageItemsSummary = useMemo(() => {
    const totalItemsIDR = prodInclusions.reduce(
      (s, inc) => s + Math.max(0, Math.round(Number(inc.allocatedRevenue || 0))),
      0
    );
    const byDivision: Record<'01' | '02' | '03' | '04', number> = {
      '01': 0,
      '02': 0,
      '03': 0,
      '04': 0,
    };
    prodInclusions.forEach((inc) => {
      const div = normalizeRevenueDivision(inc.divisionCode, inc.categoryKey, inc.label);
      byDivision[div] += Math.max(0, Math.round(Number(inc.allocatedRevenue || 0)));
    });
    return { totalItemsIDR, byDivision };
  }, [prodInclusions]);

  const handleSaveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = prodName.trim();
    const cleanSku = prodSku.trim().toUpperCase();
    if (!cleanName || !cleanSku) {
      showToast('error', 'SKU and Product Name are required.');
      return;
    }

    const cleanInclusions: CategoryPackageInclusion[] = prodInclusions
      .filter((inc) => inc.label.trim().length > 0)
      .map((inc) => {
        const div = normalizeRevenueDivision(inc.divisionCode, inc.categoryKey, inc.label);
        const alloc = Math.max(0, Math.round(Number(inc.allocatedRevenue || 0)));
        return {
          label: inc.label.trim(),
          categoryKey: inc.categoryKey,
          divisionCode: div,
          allocatedRevenue: alloc,
          ...(typeof inc.unitPublishedPrice === 'number' && inc.unitPublishedPrice > 0
            ? { unitPublishedPrice: Math.round(inc.unitPublishedPrice) }
            : alloc > 0
            ? { unitPublishedPrice: alloc }
            : {}),
          ...(typeof inc.unitNetPrice === 'number' && inc.unitNetPrice > 0
            ? { unitNetPrice: Math.round(inc.unitNetPrice) }
            : {}),
          qty: Math.max(1, Number(inc.qty || 1)),
          ...(inc.iconKey ? { iconKey: inc.iconKey } : {}),
          ...(inc.reiconName ? { reiconName: inc.reiconName } : {}),
          ...(inc.iconWeight ? { iconWeight: inc.iconWeight } : {}),
          ...(inc.customIconSvg ? { customIconSvg: inc.customIconSvg } : {}),
          ...(inc.sourceProductId ? { sourceProductId: inc.sourceProductId } : {}),
        };
      });

    if (isPackageModule && cleanInclusions.length === 0) {
      showToast('error', 'Add at least one item to the package (pick from products or add manually).');
      return;
    }

    const itemsSum = cleanInclusions.reduce((s, inc) => s + inc.allocatedRevenue, 0);
    const rawPublished = Math.max(0, Math.round(Number(prodPublishedPrice) || 0));
    const publishedNum = isPackageModule && rawPublished === 0 && itemsSum > 0 ? itemsSum : rawPublished;
    const pctNum = Math.max(0, Math.min(100, Number(prodCommissionPct) || 0));
    const rawNet = Math.max(0, Math.round(Number(prodNetPrice) || 0));
    const netNum =
      isPackageModule && rawNet === 0 && publishedNum > 0
        ? Math.round(publishedNum * (1 - pctNum / 100))
        : rawNet;
    const pointNum = Math.max(
      0,
      Number(prodPointPrice) || Math.round(publishedNum / NFC_COIN_VALUE_IDR)
    );
    const capacityNum = Math.max(0, Number(prodCapacity) || 0);
    const cleanDesc = prodDescription.trim();
    const cleanBandLabel = prodBandLabel.trim() || cleanName;

    setSavingProduct(true);
    try {
      const docId =
        editingProduct?.id ||
        `catprod_${categoryKey}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

      const isActiveFlag = editingProduct ? editingProduct.isActive !== false : true;
      const payload: Record<string, any> = {
        categoryKey,
        divisionCode: meta.divisionCode,
        sku: cleanSku,
        name: cleanName,
        description: cleanDesc,
        subtitle: cleanDesc,
        unitLabel: prodUnit.trim() || meta.defaultUnit,
        publishedPrice: publishedNum,
        netAgentPrice: netNum,
        commissionRatePct: Math.max(
          0,
          Math.min(
            100,
            Number(prodCommissionPct) || computeProductCommission(publishedNum, netNum).pct
          )
        ),
        pointPrice: pointNum,
        capacity: capacityNum,
        scheduleSlot: prodSchedule.trim(),
        redeemLabel: cleanBandLabel,
        iconKey: prodIconKey,
        reiconName: prodReiconName,
        iconWeight: prodIconWeight,
        customIconSvg: prodCustomIconSvg,
        isPackage: isPackageModule,
        includedItems: isPackageModule ? cleanInclusions : [],
        isActive: isActiveFlag,
        updatedAt: serverTimestamp(),
        ...(editingProduct ? {} : { createdAt: serverTimestamp() }),
      };

      await setDoc(doc(db, 'category_products', docId), payload, { merge: true });

      // Keep Departmental Accounting's product_bundles collection synchronized with package item splits
      if (isPackageModule && cleanInclusions.length > 0) {
        const bundlePayload = buildProductBundleFromCategoryPackage({
          packageDocId: docId,
          sku: cleanSku,
          name: cleanName,
          publishedPrice: publishedNum,
          netAgentPrice: netNum,
          inclusions: cleanInclusions,
          isActive: isActiveFlag,
        });
        await setDoc(
          doc(db, 'product_bundles', `bundle_${docId}`),
          {
            ...bundlePayload,
            sourcePackageId: docId,
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        ).catch(() => {});
      }

      setShowProductModal(false);
      showToast(
        'success',
        editingProduct
          ? `Updated "${cleanName}".`
          : `Created ${meta.label.toLowerCase()} "${cleanName}".`
      );
    } catch (err: any) {
      showToast('error', err?.message || 'Failed to save product.');
    } finally {
      setSavingProduct(false);
    }
  };

  const handleToggleProductActive = async (p: CategoryProductDoc) => {
    try {
      await updateDoc(doc(db, 'category_products', p.id), {
        isActive: !p.isActive,
        updatedAt: serverTimestamp(),
      });
    } catch (err: any) {
      showToast('error', err?.message || 'Unable to update product status.');
    }
  };

  const handleDeleteProduct = async (p: CategoryProductDoc) => {
    if (!allowDirectDelete) {
      showToast('error', 'Only Manager or Boss can delete products directly.');
      return;
    }
    try {
      await deleteDoc(doc(db, 'category_products', p.id));
      if (p.isPackage || p.categoryKey === 'package') {
        deleteDoc(doc(db, 'product_bundles', `bundle_${p.id}`)).catch(() => {});
      }
      showToast('success', `Deleted "${p.name}".`);
    } catch (err: any) {
      showToast('error', err?.message || 'Unable to delete product.');
    }
  };

  return (
    <div className="space-y-4">
      {/* Inline Toast Banner */}
      {banner && (
        <div
          className={cn(
            'rounded-xl px-4 py-3 border text-xs font-semibold flex items-center justify-between gap-3',
            banner.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-red-50 border-red-200 text-red-700'
          )}
        >
          <div className="flex items-center gap-2">
            {banner.type === 'success' ? (
              <CheckCircle2 className="h-4 w-4 shrink-0" />
            ) : (
              <AlertCircle className="h-4 w-4 shrink-0" />
            )}
            <span>{banner.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="p-1 rounded-md hover:bg-black/5 cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Clean Product / Package Builder List */}
      <div className="bg-white border border-[#EBE9E2] rounded-2xl overflow-hidden">
        <div className="p-4 border-b border-[#EBE9E2] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="relative flex-1 max-w-sm">
            <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={productSearch}
              onChange={(e) => setProductSearch(e.target.value)}
              placeholder={`Search ${meta.label.toLowerCase()} by name, SKU, or band label...`}
              className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:border-[#0F766E] text-sm outline-none transition-colors"
            />
          </div>

          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
          >
            {isPackageModule ? <Package className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
            <span>{isPackageModule ? 'Create Package' : `Add ${meta.label}`}</span>
          </button>
        </div>

        {loadingProducts ? (
          <div className="p-10 flex items-center justify-center gap-2 text-sm text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin text-[#0F766E]" />
            <span>Loading {meta.label.toLowerCase()} list...</span>
          </div>
        ) : filteredProducts.length === 0 ? (
          <div className="p-10 text-center space-y-3">
            <p className="text-sm font-semibold text-slate-900">
              No {meta.label.toLowerCase()} items yet
            </p>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              {isPackageModule
                ? 'Create a package by picking products from Tour, Boat, Watersport & F&B or adding items manually.'
                : `Add your first ${meta.label.toLowerCase()} product with SKU, icon, rates, schedule, and band label.`}
            </p>
            <div className="pt-1">
              <button
                type="button"
                onClick={openCreateModal}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#0F766E] text-white text-xs font-semibold hover:bg-[#115E59] cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>{isPackageModule ? 'Create Package' : `Add ${meta.label}`}</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="divide-y divide-[#F0EFE9]">
            <div className="hidden md:grid md:grid-cols-12 gap-3 px-4 py-2.5 bg-[#FAF9F6] text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              <div className="col-span-5">
                {isPackageModule ? 'Package & Included Items' : 'Product'}
              </div>
              <div className="col-span-2 text-right">Published Rate</div>
              <div className="col-span-2 text-right">Agent Rate</div>
              <div className="col-span-1 text-right">Comm.</div>
              <div className="col-span-2 text-right">Actions</div>
            </div>

            {filteredProducts.map((p) => {
              const comm = computeProductCommission(
                p.publishedPrice,
                p.netAgentPrice,
                p.commissionRatePct
              );
              const descText = (p.description || p.subtitle || '').trim();
              return (
                <div
                  key={p.id}
                  className={cn(
                    'grid grid-cols-1 md:grid-cols-12 gap-3 px-4 py-3.5 items-center hover:bg-slate-50/70 transition-colors',
                    !p.isActive && 'opacity-60'
                  )}
                >
                  <div className="md:col-span-5 min-w-0 flex items-start gap-3">
                    <div
                      className={cn(
                        'h-10 w-10 rounded-xl border flex items-center justify-center shrink-0 mt-0.5',
                        CATEGORY_ICON_SURFACE[p.categoryKey]
                      )}
                    >
                      <ItemDomainIcon
                        iconKey={p.iconKey}
                        reiconName={p.reiconName}
                        customIconSvg={p.customIconSvg}
                        label={p.name}
                        categoryKey={p.categoryKey}
                        className="h-5 w-5"
                      />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold text-slate-950 truncate">{p.name}</p>
                      {descText && (
                        <p className="text-xs text-slate-600 line-clamp-1 mt-0.5">{descText}</p>
                      )}
                      <p className="text-[11px] text-slate-500 truncate mt-0.5 tabular-nums">
                        {p.sku} · {Number(p.pointPrice || 0).toLocaleString()} Pts
                        {p.unitLabel ? ` · ${p.unitLabel}` : ''}
                        {p.scheduleSlot ? ` · ${p.scheduleSlot}` : ''}
                        {p.capacity ? ` · Cap ${p.capacity}` : ''}
                        {p.redeemLabel && p.redeemLabel !== p.name ? ` · Band: ${p.redeemLabel}` : ''}
                      </p>

                      {Array.isArray(p.includedItems) && p.includedItems.length > 0 && (
                        <div className="mt-2 space-y-1 border-t border-slate-100 pt-1.5">
                          {hydratePackageInclusionsWithCatalogPrices(
                            p.includedItems,
                            allCatalogProducts
                          ).map((inc, idx) => {
                            const incMeta = CATEGORY_MODULE_BY_KEY[inc.categoryKey] || meta;
                            const divMeta =
                              REVENUE_ACCOUNT_BY_DIVISION[
                                normalizeRevenueDivision(inc.divisionCode, inc.categoryKey, inc.label)
                              ];
                            return (
                              <div
                                key={idx}
                                className="flex items-center justify-between gap-2 text-xs text-slate-700"
                              >
                                <div className="flex items-center gap-2 min-w-0">
                                  <span
                                    className={cn(
                                      'h-5 w-5 rounded-md border flex items-center justify-center shrink-0',
                                      CATEGORY_ICON_SURFACE[inc.categoryKey]
                                    )}
                                  >
                                    <ItemDomainIcon
                                      iconKey={inc.iconKey}
                                      reiconName={inc.reiconName}
                                      customIconSvg={inc.customIconSvg}
                                      label={inc.label}
                                      categoryKey={inc.categoryKey}
                                      className="h-3 w-3"
                                    />
                                  </span>
                                  <span className="truncate font-medium">{inc.label}</span>
                                  <span className="text-[11px] text-slate-400 shrink-0">
                                    ({incMeta.label} · {divMeta.accountCode})
                                  </span>
                                </div>
                                <span className="text-[11px] font-semibold text-slate-900 tabular-nums shrink-0">
                                  {formatIdr(inc.allocatedRevenue)}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="md:col-span-2 md:text-right flex justify-between md:block">
                    <span className="text-xs text-slate-400 md:hidden">Published Rate</span>
                    <span className="text-sm font-bold text-slate-950 tabular-nums">
                      {formatIdr(p.publishedPrice)}
                    </span>
                  </div>

                  <div className="md:col-span-2 md:text-right flex justify-between md:block">
                    <span className="text-xs text-slate-400 md:hidden">Agent Rate</span>
                    <span className="text-sm font-semibold text-slate-700 tabular-nums">
                      {formatIdr(p.netAgentPrice)}
                    </span>
                  </div>

                  <div className="md:col-span-1 md:text-right flex justify-between md:block">
                    <span className="text-xs text-slate-400 md:hidden">Commission</span>
                    <span className="text-sm font-bold text-[#0F766E] tabular-nums">
                      {comm.pct}%
                    </span>
                  </div>

                  <div className="md:col-span-2 flex items-center md:justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleToggleProductActive(p)}
                      className={cn(
                        'px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer',
                        p.isActive
                          ? 'bg-emerald-50 border-emerald-200 text-emerald-700 hover:bg-emerald-100'
                          : 'bg-slate-100 border-slate-200 text-slate-500 hover:bg-slate-200'
                      )}
                    >
                      {p.isActive ? 'Active' : 'Paused'}
                    </button>
                    <button
                      type="button"
                      onClick={() => openEditModal(p)}
                      title={`Edit ${p.name}`}
                      className="p-1.5 rounded-lg border border-slate-200 text-slate-600 hover:text-slate-950 hover:bg-slate-100 cursor-pointer"
                    >
                      <Edit2 className="h-3.5 w-3.5" />
                    </button>
                    {allowDirectDelete && (
                      <button
                        type="button"
                        onClick={() => handleDeleteProduct(p)}
                        title={`Delete ${p.name}`}
                        className="p-1.5 rounded-lg border border-red-200 text-red-600 hover:bg-red-50 cursor-pointer"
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

      {/* =====================================================================
          MODERNIZED CREATE / EDIT MODAL
          ===================================================================== */}
      {showProductModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/40 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-xl max-h-[90vh] flex flex-col overflow-hidden shadow-lg">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between gap-3">
              <h3 className="text-base font-bold text-slate-950 tracking-tight">
                {editingProduct
                  ? `Edit ${isPackageModule ? 'Package' : meta.label}`
                  : isPackageModule
                    ? 'New Package'
                    : `New ${meta.label}`}
              </h3>
              <button
                type="button"
                onClick={() => setShowProductModal(false)}
                aria-label="Close modal"
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSaveProduct} className="px-6 py-5 space-y-5 overflow-y-auto flex-1">
              {/* Identity & Icon */}
              <div className="space-y-3.5">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="sm:col-span-2 space-y-1">
                    <label className="text-xs font-medium text-slate-700 block">
                      Product Name *
                    </label>
                    <input
                      required
                      type="text"
                      value={prodName}
                      onChange={(e) => setProdName(e.target.value)}
                      placeholder={
                        isPackageModule
                          ? 'e.g. East Nusa Penida Tour + Jetski'
                          : `e.g. ${meta.label} service name`
                      }
                      className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 outline-none focus:border-[#0F766E] focus:ring-2 focus:ring-[#0F766E]/10 transition-colors"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-slate-700 block">SKU *</label>
                    <input
                      required
                      type="text"
                      value={prodSku}
                      onChange={(e) => setProdSku(e.target.value)}
                      placeholder="TOUR-A01"
                      className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-mono uppercase text-slate-900 placeholder:text-slate-400 outline-none focus:border-[#0F766E] focus:ring-2 focus:ring-[#0F766E]/10 transition-colors"
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-medium text-slate-700 block">Icon</label>
                  <ReiconPicker
                    categoryKey={categoryKey}
                    iconKey={prodIconKey}
                    reiconName={prodReiconName}
                    iconWeight={prodIconWeight}
                    customIconSvg={prodCustomIconSvg}
                    onChange={(next) => {
                      setProdIconKey(next.iconKey);
                      setProdReiconName(next.reiconName);
                      setProdIconWeight(next.iconWeight);
                      setProdCustomIconSvg(next.customIconSvg);
                    }}
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-medium text-slate-700 block">Description</label>
                  <textarea
                    rows={2}
                    value={prodDescription}
                    onChange={(e) => setProdDescription(e.target.value)}
                    placeholder="Short description, route, or highlights..."
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 outline-none focus:border-[#0F766E] focus:ring-2 focus:ring-[#0F766E]/10 transition-colors resize-none"
                  />
                </div>
              </div>

              {/* Pricing & Points */}
              <div className="pt-4 border-t border-slate-100 space-y-3">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  Pricing &amp; Points
                </p>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-slate-700 block">
                      Published Rate (IDR)
                    </label>
                    <input
                      type="number"
                      min={0}
                      value={prodPublishedPrice}
                      onChange={(e) => {
                        const val = e.target.value;
                        setProdPublishedPrice(val);
                        const pub = Math.max(0, Number(val) || 0);
                        const pct = Math.max(0, Math.min(100, Number(prodCommissionPct) || 0));
                        setProdNetPrice(String(Math.round(pub * (1 - pct / 100))));
                        setProdPointPrice(String(Math.round(pub / NFC_COIN_VALUE_IDR)));
                      }}
                      className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-900 tabular-nums outline-none focus:border-[#0F766E] focus:ring-2 focus:ring-[#0F766E]/10 transition-colors"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-slate-700 block">
                      Agent Rate (IDR)
                    </label>
                    <input
                      type="number"
                      min={0}
                      value={prodNetPrice}
                      onChange={(e) => {
                        const val = e.target.value;
                        setProdNetPrice(val);
                        const pub = Math.max(0, Number(prodPublishedPrice) || 0);
                        const net = Math.max(0, Number(val) || 0);
                        if (pub > 0) {
                          const pct = Math.max(0, Math.round(((pub - net) / pub) * 1000) / 10);
                          setProdCommissionPct(String(pct));
                        }
                      }}
                      className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 tabular-nums outline-none focus:border-[#0F766E] focus:ring-2 focus:ring-[#0F766E]/10 transition-colors"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-slate-700 block">
                      Commission (%)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      step="0.5"
                      value={prodCommissionPct}
                      onChange={(e) => {
                        const val = e.target.value;
                        setProdCommissionPct(val);
                        const pub = Math.max(0, Number(prodPublishedPrice) || 0);
                        const pct = Math.max(0, Math.min(100, Number(val) || 0));
                        setProdNetPrice(String(Math.round(pub * (1 - pct / 100))));
                      }}
                      className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-[#0F766E] tabular-nums outline-none focus:border-[#0F766E] focus:ring-2 focus:ring-[#0F766E]/10 transition-colors"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-slate-700 block">
                      Point Cost (Pts)
                    </label>
                    <input
                      type="number"
                      min={0}
                      value={prodPointPrice}
                      onChange={(e) => setProdPointPrice(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-900 tabular-nums outline-none focus:border-[#0F766E] focus:ring-2 focus:ring-[#0F766E]/10 transition-colors"
                    />
                  </div>
                </div>
              </div>

              {/* Operations & Wristband */}
              <div className="pt-4 border-t border-slate-100 space-y-3">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  Operations &amp; Wristband
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-slate-700 block">Units</label>
                    <input
                      type="text"
                      value={prodUnit}
                      onChange={(e) => setProdUnit(e.target.value)}
                      placeholder={meta.defaultUnit}
                      className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 outline-none focus:border-[#0F766E] focus:ring-2 focus:ring-[#0F766E]/10 transition-colors"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-slate-700 block">Schedule</label>
                    <input
                      type="text"
                      value={prodSchedule}
                      onChange={(e) => setProdSchedule(e.target.value)}
                      placeholder="08:00 – 16:30"
                      className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 outline-none focus:border-[#0F766E] focus:ring-2 focus:ring-[#0F766E]/10 transition-colors"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-slate-700 block">
                      Daily Capacity
                    </label>
                    <input
                      type="number"
                      min={0}
                      value={prodCapacity}
                      onChange={(e) => setProdCapacity(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 tabular-nums outline-none focus:border-[#0F766E] focus:ring-2 focus:ring-[#0F766E]/10 transition-colors"
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-medium text-slate-700 block">Band Label</label>
                  <input
                    type="text"
                    value={prodBandLabel}
                    onChange={(e) => setProdBandLabel(e.target.value)}
                    placeholder="Label displayed on guest wristband & counter scanner"
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 outline-none focus:border-[#0F766E] focus:ring-2 focus:ring-[#0F766E]/10 transition-colors"
                  />
                </div>
              </div>

              {/* Package Items Builder */}
              {isPackageModule && (
                <div className="pt-4 border-t border-slate-100 space-y-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                      Package Items
                    </p>
                    <div className="inline-flex items-center gap-0.5 p-0.5 bg-slate-100 rounded-lg">
                      {(
                        [
                          { id: 'all' as const, label: 'All' },
                          { id: 'tour' as const, label: 'Tour' },
                          { id: 'boat' as const, label: 'Boat' },
                          { id: 'watersport' as const, label: 'Watersport' },
                          { id: 'fnb' as const, label: 'F&B' },
                        ] as const
                      ).map((tab) => (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={() => setPickerCategoryFilter(tab.id)}
                          className={cn(
                            'px-2.5 py-1 rounded-md text-[11px] font-medium cursor-pointer transition-colors whitespace-nowrap',
                            pickerCategoryFilter === tab.id
                              ? 'bg-white text-slate-950 shadow-2xs'
                              : 'text-slate-600 hover:text-slate-900'
                          )}
                        >
                          {tab.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {pickableCatalogProducts.length === 0 ? (
                    <p className="text-xs text-slate-500 py-2">
                      No products in this category yet. Use Add Manual below.
                    </p>
                  ) : (
                    <div className="max-h-40 overflow-y-auto rounded-lg border border-slate-200 divide-y divide-slate-100">
                      {pickableCatalogProducts.map((cp) => {
                        const cpMeta = CATEGORY_MODULE_BY_KEY[cp.categoryKey];
                        return (
                          <button
                            key={cp.id}
                            type="button"
                            onClick={() => handlePickProductIntoPackage(cp)}
                            className="w-full px-3 py-2 bg-white hover:bg-[#F0FDFA] text-left flex items-center justify-between gap-2.5 transition-colors cursor-pointer"
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <span
                                className={cn(
                                  'h-7 w-7 rounded-md border flex items-center justify-center shrink-0',
                                  CATEGORY_ICON_SURFACE[cp.categoryKey]
                                )}
                              >
                                <ItemDomainIcon
                                  iconKey={cp.iconKey}
                                  reiconName={cp.reiconName}
                                  customIconSvg={cp.customIconSvg}
                                  label={cp.name}
                                  categoryKey={cp.categoryKey}
                                  className="h-3.5 w-3.5"
                                />
                              </span>
                              <div className="min-w-0">
                                <p className="text-xs font-medium text-slate-900 truncate">
                                  {cp.name}
                                </p>
                                <p className="text-[11px] text-slate-400 truncate">
                                  {cpMeta.label}
                                  {cp.sku ? ` · ${cp.sku}` : ''}
                                </p>
                              </div>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              <div className="text-right tabular-nums">
                                <p className="text-xs font-semibold text-slate-900">
                                  {formatIdr(cp.publishedPrice)}
                                </p>
                                {cp.netAgentPrice > 0 && cp.netAgentPrice !== cp.publishedPrice && (
                                  <p className="text-[10px] text-slate-400">
                                    Agent {formatIdr(cp.netAgentPrice)}
                                  </p>
                                )}
                              </div>
                              <Plus className="h-3.5 w-3.5 text-[#0F766E] shrink-0" />
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-slate-700">
                        Included ({prodInclusions.length}) · Itemized Revenue Split
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setProdInclusions((prev) => [
                            ...prev,
                            {
                              label: '',
                              categoryKey: 'tour',
                              divisionCode: '04',
                              allocatedRevenue: 0,
                              qty: 1,
                              iconKey: 'tour',
                              reiconName: 'Compass',
                              customIconSvg: getDefaultSvgForCategory('tour').svg,
                            },
                          ])
                        }
                        className="inline-flex items-center gap-1 text-xs font-semibold text-[#0F766E] hover:text-[#115E59] cursor-pointer"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        <span>Add Manual</span>
                      </button>
                    </div>

                    {prodInclusions.length === 0 ? (
                      <p className="text-xs text-slate-400 py-3 text-center border border-dashed border-slate-200 rounded-lg">
                        Pick items above or click Add Manual. Item prices automatically populate &amp; feed Accounting revenue split.
                      </p>
                    ) : (
                      <div className="rounded-lg border border-slate-200 divide-y divide-slate-100">
                        {prodInclusions.map((inc, idx) => {
                          const divMeta =
                            REVENUE_ACCOUNT_BY_DIVISION[
                              normalizeRevenueDivision(inc.divisionCode, inc.categoryKey, inc.label)
                            ];
                          return (
                            <div key={idx} className="p-2.5 space-y-2 bg-white">
                              <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                                <button
                                  type="button"
                                  title="Change or upload icon"
                                  onClick={() =>
                                    setActiveInclusionIconIdx((cur) => (cur === idx ? null : idx))
                                  }
                                  className={cn(
                                    'h-8 w-8 rounded-lg border flex items-center justify-center shrink-0 cursor-pointer transition-colors hover:border-[#0F766E]',
                                    CATEGORY_ICON_SURFACE[inc.categoryKey]
                                  )}
                                >
                                  <ItemDomainIcon
                                    iconKey={inc.iconKey}
                                    reiconName={inc.reiconName}
                                    customIconSvg={inc.customIconSvg}
                                    label={inc.label}
                                    categoryKey={inc.categoryKey}
                                    className="h-4 w-4"
                                  />
                                </button>

                                <input
                                  type="text"
                                  value={inc.label}
                                  onChange={(e) =>
                                    setProdInclusions((prev) =>
                                      prev.map((row, i) =>
                                        i === idx ? { ...row, label: e.target.value } : row
                                      )
                                    )
                                  }
                                  placeholder="Item name (e.g. Return Boat)"
                                  className="flex-1 min-w-[120px] rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 outline-none focus:border-[#0F766E]"
                                />

                                <select
                                  value={inc.categoryKey}
                                  onChange={(e) => {
                                    const nextKey = e.target.value as CounterCategoryKey;
                                    const nextMeta = CATEGORY_MODULE_BY_KEY[nextKey];
                                    setProdInclusions((prev) =>
                                      prev.map((row, i) =>
                                        i === idx
                                          ? {
                                              ...row,
                                              categoryKey: nextKey,
                                              divisionCode: nextMeta.divisionCode,
                                              iconKey: nextMeta.defaultIconKey,
                                              reiconName: nextMeta.defaultReiconName,
                                            }
                                          : row
                                      )
                                    );
                                  }}
                                  className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs text-slate-700 outline-none focus:border-[#0F766E] cursor-pointer shrink-0"
                                >
                                  {COUNTER_CATEGORY_MODULES.map((m) => (
                                    <option key={m.key} value={m.key}>
                                      {m.label}
                                    </option>
                                  ))}
                                </select>

                                <div className="relative w-32 shrink-0">
                                  <span className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-[10px] font-semibold text-slate-400">
                                    Rp
                                  </span>
                                  <input
                                    type="number"
                                    min={0}
                                    value={inc.allocatedRevenue}
                                    onChange={(e) => {
                                      const nextVal = Math.max(0, Math.round(Number(e.target.value) || 0));
                                      const nextList = prodInclusions.map((row, i) =>
                                        i === idx ? { ...row, allocatedRevenue: nextVal } : row
                                      );
                                      setProdInclusions(nextList);
                                      syncPackageTotalsFromInclusions(nextList, false, prodInclusions);
                                    }}
                                    title={`Allocated item price for ${divMeta.accountCode} (${divMeta.shortLabel})`}
                                    placeholder="Item Price"
                                    className="w-full rounded-lg border border-slate-200 bg-white pl-7 pr-2 py-1.5 text-xs font-semibold text-slate-900 text-right tabular-nums outline-none focus:border-[#0F766E]"
                                  />
                                </div>

                                <button
                                  type="button"
                                  title="Remove item"
                                  onClick={() => {
                                    const nextList = prodInclusions.filter((_, i) => i !== idx);
                                    setProdInclusions(nextList);
                                    syncPackageTotalsFromInclusions(nextList, false, prodInclusions);
                                    setActiveInclusionIconIdx(null);
                                  }}
                                  className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 cursor-pointer shrink-0"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>

                              <div className="flex items-center justify-between text-[10px] text-slate-400 pl-10 tabular-nums">
                                <span>
                                  Accounting COA: <strong className="text-slate-600 font-mono">{divMeta.accountCode}</strong> · {divMeta.accountName}
                                </span>
                                {typeof inc.unitPublishedPrice === 'number' &&
                                  inc.unitPublishedPrice > 0 &&
                                  inc.unitPublishedPrice !== inc.allocatedRevenue && (
                                    <span>Catalog: {formatIdr(inc.unitPublishedPrice)}</span>
                                  )}
                              </div>

                              {activeInclusionIconIdx === idx && (
                                <div className="pt-1">
                                  <ReiconPicker
                                    compact
                                    categoryKey={inc.categoryKey}
                                    iconKey={
                                      inc.iconKey ||
                                      CATEGORY_MODULE_BY_KEY[inc.categoryKey]?.defaultIconKey ||
                                      'tour'
                                    }
                                    reiconName={inc.reiconName}
                                    iconWeight={inc.iconWeight}
                                    customIconSvg={inc.customIconSvg}
                                    onChange={(next) => {
                                      setProdInclusions((prev) =>
                                        prev.map((row, i) =>
                                          i === idx
                                            ? {
                                                ...row,
                                                iconKey: next.iconKey,
                                                reiconName: next.reiconName,
                                                iconWeight: next.iconWeight,
                                                customIconSvg: next.customIconSvg,
                                              }
                                            : row
                                        )
                                      );
                                    }}
                                  />
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {/* Live Item Pricing vs Package Rate Reconciliation Bar */}
                    {prodInclusions.length > 0 && (
                      <div className="rounded-xl border border-slate-200 bg-[#FAF9F6] p-3 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div className="tabular-nums">
                            <span className="text-slate-500">Items Sum: </span>
                            <span
                              className={cn(
                                'font-bold',
                                Math.abs(
                                  packageItemsSummary.totalItemsIDR -
                                    Math.max(0, Math.round(Number(prodPublishedPrice) || 0))
                                ) <= 1
                                  ? 'text-emerald-700'
                                  : 'text-amber-700'
                              )}
                            >
                              {formatIdr(packageItemsSummary.totalItemsIDR)}
                            </span>
                            <span className="text-slate-400 mx-1.5">vs</span>
                            <span className="text-slate-500">Package Rate: </span>
                            <span className="font-bold text-slate-900">
                              {formatIdr(Math.max(0, Math.round(Number(prodPublishedPrice) || 0)))}
                            </span>
                          </div>
                          {Math.abs(
                            packageItemsSummary.totalItemsIDR -
                              Math.max(0, Math.round(Number(prodPublishedPrice) || 0))
                          ) > 1 && (
                            <div className="flex flex-wrap items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => syncPackageTotalsFromInclusions(prodInclusions, true)}
                                className="px-2 py-1 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-[11px] font-semibold text-slate-700 cursor-pointer"
                              >
                                Set Package = Items Sum
                              </button>
                              {Math.max(0, Math.round(Number(prodPublishedPrice) || 0)) > 0 && (
                                <button
                                  type="button"
                                  onClick={handleDistributePackageRateToItems}
                                  className="px-2 py-1 rounded-md border border-[#0F766E]/30 bg-[#F0FDFA] hover:bg-[#CCFBF1] text-[11px] font-semibold text-[#0F766E] cursor-pointer"
                                >
                                  Split Package Rate to Items
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1.5 border-t border-slate-200/70">
                          {(['01', '02', '03', '04'] as const).map((div) => {
                            const revMeta = REVENUE_ACCOUNT_BY_DIVISION[div];
                            const amt = packageItemsSummary.byDivision[div] || 0;
                            return (
                              <div key={div} className="text-[11px] tabular-nums">
                                <p className="text-slate-400 truncate">
                                  {revMeta.accountCode} · {revMeta.shortLabel}
                                </p>
                                <p
                                  className={cn(
                                    'font-semibold',
                                    amt > 0 ? 'text-slate-900' : 'text-slate-300'
                                  )}
                                >
                                  {formatIdr(amt)}
                                </p>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}

              <div className="flex items-center justify-end gap-2.5 pt-4 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowProductModal(false)}
                  className="px-4 py-2 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingProduct}
                  className="inline-flex items-center gap-1.5 px-5 py-2 rounded-lg bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-60"
                >
                  {savingProduct && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  <span>
                    {editingProduct
                      ? 'Save Changes'
                      : isPackageModule
                        ? 'Create Package'
                        : `Create ${meta.label}`}
                  </span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
