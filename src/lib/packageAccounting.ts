import { Booking, BookedLineItem, ProductInclusionItem } from '../types';
import {
  CategoryPackageInclusion,
  CategoryProductDoc,
  CounterCategoryKey,
} from './categoryModules';
import {
  DivisionCode,
  ProductBundleAllocation,
  ProductBundleDoc,
} from './erpBlueprintEngine';

export type RevenueDivisionCode = '01' | '02' | '03' | '04';

export interface RevenueAccountMeta {
  divisionCode: RevenueDivisionCode;
  accountCode: string;
  accountName: string;
  shortLabel: string;
  categoryKey: CounterCategoryKey;
}

export const REVENUE_ACCOUNT_BY_DIVISION: Record<RevenueDivisionCode, RevenueAccountMeta> = {
  '01': {
    divisionCode: '01',
    accountCode: '4-01-01',
    accountName: 'Pendapatan Fastboat & Charter',
    shortLabel: 'Boat',
    categoryKey: 'boat',
  },
  '02': {
    divisionCode: '02',
    accountCode: '4-02-01',
    accountName: 'Pendapatan Restoran & F&B',
    shortLabel: 'F&B / Restaurant',
    categoryKey: 'fnb',
  },
  '03': {
    divisionCode: '03',
    accountCode: '4-03-01',
    accountName: 'Pendapatan Watersport & Aktivitas',
    shortLabel: 'Watersport',
    categoryKey: 'watersport',
  },
  '04': {
    divisionCode: '04',
    accountCode: '4-04-01',
    accountName: 'Pendapatan Tour & Paket Wisata',
    shortLabel: 'Tour',
    categoryKey: 'tour',
  },
};

export interface PackageRevenueItemAllocation {
  label: string;
  divisionCode: RevenueDivisionCode;
  categoryKey: CounterCategoryKey;
  accountCode: string;
  accountName: string;
  baseItemPriceIDR: number;
  allocatedIDR: number;
  sourceProductId?: string;
  quantity: number;
  fromPackageName?: string;
}

export interface DivisionRevenueSplitLine {
  divisionCode: RevenueDivisionCode;
  accountCode: string;
  accountName: string;
  shortLabel: string;
  amountIDR: number;
  itemCount: number;
  itemLabels: string[];
}

export interface BookingRevenueSplitResult {
  totalIDR: number;
  isPackageSplit: boolean;
  items: PackageRevenueItemAllocation[];
  byDivision: DivisionRevenueSplitLine[];
}

export function normalizeRevenueDivision(
  div?: string | null,
  category?: string | null,
  label?: string | null
): RevenueDivisionCode {
  if (div === '01' || div === '02' || div === '03' || div === '04') {
    return div;
  }
  const cat = String(category || '').toLowerCase().trim();
  if (cat === 'boat' || cat === 'transport' || cat === 'fastboat') return '01';
  if (cat === 'fnb' || cat === 'meal' || cat === 'food' || cat === 'drink' || cat === 'buffet' || cat === 'restaurant') {
    return '02';
  }
  if (cat === 'watersport' || cat === 'activity' || cat === 'rental') return '03';
  if (cat === 'tour') return '04';

  const text = String(label || '').toLowerCase();
  if (
    text.includes('boat') ||
    text.includes('fastboat') ||
    text.includes('ferry') ||
    text.includes('harbor') ||
    text.includes('sanur')
  ) {
    return '01';
  }
  if (
    text.includes('lunch') ||
    text.includes('dinner') ||
    text.includes('breakfast') ||
    text.includes('buffet') ||
    text.includes('meal') ||
    text.includes('f&b') ||
    text.includes('food') ||
    text.includes('drink') ||
    text.includes('restaurant') ||
    text.includes('beach club')
  ) {
    return '02';
  }
  if (
    text.includes('jetski') ||
    text.includes('jet ski') ||
    text.includes('snorkel') ||
    text.includes('banana') ||
    text.includes('watersport') ||
    text.includes('water sport') ||
    text.includes('kayak') ||
    text.includes('canoe') ||
    text.includes('diving') ||
    text.includes('seawalker') ||
    text.includes('parasail') ||
    text.includes('donut') ||
    text.includes('flyboard')
  ) {
    return '03';
  }
  return '04';
}

export function divisionToCounterCategory(div: RevenueDivisionCode): CounterCategoryKey {
  return REVENUE_ACCOUNT_BY_DIVISION[div].categoryKey;
}

/**
 * Largest-remainder proportional integer allocation.
 * Guarantees SUM(output) === Math.round(targetTotalIDR) with zero rounding drift.
 */
export function scaleAmountsToTarget(weights: number[], targetTotalIDR: number): number[] {
  const target = Math.max(0, Math.round(Number(targetTotalIDR) || 0));
  if (weights.length === 0) return [];
  if (target === 0) return weights.map(() => 0);

  const cleanWeights = weights.map((w) => Math.max(0, Number(w) || 0));
  const weightSum = cleanWeights.reduce((s, w) => s + w, 0);
  const effectiveWeights = weightSum > 0 ? cleanWeights : weights.map(() => 1);
  const effSum = effectiveWeights.reduce((s, w) => s + w, 0);

  const exact = effectiveWeights.map((w) => (w / effSum) * target);
  const floored = exact.map((v) => Math.floor(v));
  let remainder = target - floored.reduce((s, v) => s + v, 0);

  const order = exact
    .map((v, idx) => ({ idx, frac: v - floored[idx] }))
    .sort((a, b) => b.frac - a.frac);

  for (let i = 0; i < order.length && remainder > 0; i++) {
    floored[order[i].idx] += 1;
    remainder -= 1;
  }

  return floored;
}

/**
 * Hydrates package inclusions with live catalog item prices if any legacy inclusion
 * was saved with allocatedRevenue === 0.
 */
export function hydratePackageInclusionsWithCatalogPrices(
  inclusions: CategoryPackageInclusion[],
  catalogProducts: CategoryProductDoc[]
): CategoryPackageInclusion[] {
  if (!Array.isArray(inclusions) || inclusions.length === 0) return [];
  const byId = new Map<string, CategoryProductDoc>();
  const byName = new Map<string, CategoryProductDoc>();

  catalogProducts.forEach((cp) => {
    if (cp.id) byId.set(cp.id, cp);
    const n1 = (cp.name || '').trim().toLowerCase();
    const n2 = (cp.redeemLabel || '').trim().toLowerCase();
    if (n1 && !byName.has(n1)) byName.set(n1, cp);
    if (n2 && !byName.has(n2)) byName.set(n2, cp);
  });

  return inclusions.map((inc) => {
    const qty = Math.max(1, Number(inc.qty || 1));
    const matched =
      (inc.sourceProductId ? byId.get(inc.sourceProductId) : undefined) ||
      byName.get((inc.label || '').trim().toLowerCase());

    const catalogPub = matched ? Math.max(0, Number(matched.publishedPrice || 0)) : 0;
    const catalogNet = matched
      ? Math.max(0, Number(matched.netAgentPrice || catalogPub))
      : 0;
    const existingAlloc = Math.max(0, Number(inc.allocatedRevenue || 0));
    const resolvedAlloc = existingAlloc > 0 ? existingAlloc : catalogPub * qty;

    return {
      ...inc,
      qty,
      divisionCode: normalizeRevenueDivision(inc.divisionCode, inc.categoryKey, inc.label),
      allocatedRevenue: resolvedAlloc,
      unitPublishedPrice:
        typeof inc.unitPublishedPrice === 'number' && inc.unitPublishedPrice > 0
          ? inc.unitPublishedPrice
          : catalogPub || Math.round(resolvedAlloc / qty),
      unitNetPrice:
        typeof inc.unitNetPrice === 'number' && inc.unitNetPrice > 0
          ? inc.unitNetPrice
          : catalogNet || Math.round(resolvedAlloc / qty),
      ...(matched && !inc.sourceProductId ? { sourceProductId: matched.id } : {}),
    };
  });
}

function findMatchingCatalogProduct(
  catalogProducts: CategoryProductDoc[],
  candidates: Array<string | undefined | null>
): CategoryProductDoc | undefined {
  if (!catalogProducts.length) return undefined;
  const cleaned = candidates
    .map((c) => String(c || '').trim())
    .filter(Boolean);
  if (!cleaned.length) return undefined;

  // 1. Direct ID or SKU match
  for (const cand of cleaned) {
    const lower = cand.toLowerCase();
    const exact = catalogProducts.find(
      (cp) =>
        cp.id === cand ||
        (cp.sku && cp.sku.trim().toLowerCase() === lower)
    );
    if (exact) return exact;
  }

  // 2. Exact name / redeemLabel match (prefer packages with includedItems)
  for (const cand of cleaned) {
    const lower = cand.toLowerCase();
    const exactPkg = catalogProducts.find(
      (cp) =>
        Array.isArray(cp.includedItems) &&
        cp.includedItems.length > 0 &&
        (cp.name.trim().toLowerCase() === lower ||
          (cp.redeemLabel || '').trim().toLowerCase() === lower)
    );
    if (exactPkg) return exactPkg;
  }

  for (const cand of cleaned) {
    const lower = cand.toLowerCase();
    const exactAny = catalogProducts.find(
      (cp) =>
        cp.name.trim().toLowerCase() === lower ||
        (cp.redeemLabel || '').trim().toLowerCase() === lower
    );
    if (exactAny) return exactAny;
  }

  // 3. Substring match on packages (for bookings like "Package Name (Published Rate)")
  for (const cand of cleaned) {
    const lower = cand.toLowerCase();
    const partialPkg = catalogProducts.find(
      (cp) =>
        Array.isArray(cp.includedItems) &&
        cp.includedItems.length > 0 &&
        cp.name.trim().length >= 4 &&
        (lower.includes(cp.name.trim().toLowerCase()) ||
          cp.name.trim().toLowerCase().includes(lower))
    );
    if (partialPkg) return partialPkg;
  }

  return undefined;
}

function findMatchingProductBundle(
  productBundles: ProductBundleDoc[],
  candidates: Array<string | undefined | null>
): ProductBundleDoc | undefined {
  if (!productBundles.length) return undefined;
  const cleaned = candidates
    .map((c) => String(c || '').trim().toLowerCase())
    .filter(Boolean);
  if (!cleaned.length) return undefined;

  for (const cand of cleaned) {
    const match = productBundles.find(
      (b) =>
        b.id.toLowerCase() === cand ||
        b.id.toLowerCase() === `bundle_${cand}` ||
        (b.sku && b.sku.trim().toLowerCase() === cand) ||
        b.name.trim().toLowerCase() === cand
    );
    if (match) return match;
  }
  return undefined;
}

function resolveRedeemableItemBasePrice(
  ri: ProductInclusionItem,
  idx: number,
  hydratedPackageInclusions: CategoryPackageInclusion[],
  catalogProducts: CategoryProductDoc[]
): number {
  const direct = Math.max(0, Number(ri.allocatedRevenue || 0));
  if (direct > 0) return direct;

  const riLabel = String(ri.label || ri.name || ri.title || '').trim().toLowerCase();
  if (hydratedPackageInclusions.length > 0) {
    const byLabel = hydratedPackageInclusions.find(
      (inc) => inc.label.trim().toLowerCase() === riLabel
    );
    if (byLabel && byLabel.allocatedRevenue > 0) return byLabel.allocatedRevenue;
    if (hydratedPackageInclusions[idx] && hydratedPackageInclusions[idx].allocatedRevenue > 0) {
      return hydratedPackageInclusions[idx].allocatedRevenue;
    }
  }

  if (riLabel && catalogProducts.length > 0) {
    const matchedProd = catalogProducts.find(
      (cp) =>
        cp.name.trim().toLowerCase() === riLabel ||
        (cp.redeemLabel || '').trim().toLowerCase() === riLabel
    );
    if (matchedProd && matchedProd.publishedPrice > 0) {
      return Number(matchedProd.publishedPrice);
    }
  }

  return 0;
}

/**
 * Resolves a booking's revenue into itemized + per-division allocations
 * (`4-01-01` Boat, `4-02-01` Restoran/F&B, `4-03-01` Watersport, `4-04-01` Tour)
 * using each included item's real price, scaled accurately to `targetAmountIDR`.
 */
export function resolveBookingRevenueSplit(
  booking: Partial<Booking>,
  targetAmountIDR: number,
  catalogProducts: CategoryProductDoc[] = [],
  productBundles: ProductBundleDoc[] = []
): BookingRevenueSplitResult {
  const target = Math.max(0, Math.round(Number(targetAmountIDR) || 0));

  interface RawAllocEntry {
    label: string;
    divisionCode: RevenueDivisionCode;
    categoryKey: CounterCategoryKey;
    baseItemPriceIDR: number;
    weight: number;
    sourceProductId?: string;
    quantity: number;
    fromPackageName?: string;
  }

  const rawEntries: RawAllocEntry[] = [];
  let isPackageSplit = false;

  const bookedItems: BookedLineItem[] = Array.isArray(booking.bookedItems)
    ? booking.bookedItems
    : [];

  if (bookedItems.length > 0) {
    bookedItems.forEach((bi) => {
      const qty = Math.max(1, Number(bi.quantity || 1));
      const lineSubtotal = Math.max(
        0,
        Number(bi.subtotal || Number(bi.unitPrice || 0) * qty || 0)
      );

      const matchedCatalog = findMatchingCatalogProduct(catalogProducts, [
        bi.itemId,
        bi.title,
        bi.packageName,
      ]);
      const hydratedCatalogIncs =
        matchedCatalog?.includedItems && matchedCatalog.includedItems.length > 0
          ? hydratePackageInclusionsWithCatalogPrices(matchedCatalog.includedItems, catalogProducts)
          : [];

      const redeemables = Array.isArray(bi.redeemableItems) ? bi.redeemableItems : [];
      const shouldUseRedeemables =
        redeemables.length > 1 ||
        (redeemables.length === 1 &&
          (matchedCatalog?.isPackage || hydratedCatalogIncs.length > 0));

      if (shouldUseRedeemables) {
        isPackageSplit = isPackageSplit || redeemables.length > 1 || Boolean(matchedCatalog?.isPackage);
        const subWeights = redeemables.map((ri, idx) =>
          resolveRedeemableItemBasePrice(ri, idx, hydratedCatalogIncs, catalogProducts)
        );
        const scaledLine =
          lineSubtotal > 0
            ? scaleAmountsToTarget(subWeights, lineSubtotal)
            : subWeights.map((w) => w * qty);

        redeemables.forEach((ri, idx) => {
          const label = String(ri.label || ri.name || ri.title || bi.title || 'Package Item').trim();
          const div = normalizeRevenueDivision(
            ri.divisionCode,
            ri.categoryKey || ri.category,
            label
          );
          const baseUnit = subWeights[idx] || Math.round((scaledLine[idx] || 0) / qty);
          rawEntries.push({
            label,
            divisionCode: div,
            categoryKey: divisionToCounterCategory(div),
            baseItemPriceIDR: baseUnit,
            weight: scaledLine[idx] > 0 ? scaledLine[idx] : Math.max(1, baseUnit * qty),
            quantity: qty,
            fromPackageName: bi.title || matchedCatalog?.name,
          });
        });
      } else if (hydratedCatalogIncs.length > 0) {
        isPackageSplit = isPackageSplit || hydratedCatalogIncs.length > 1 || Boolean(matchedCatalog?.isPackage);
        const subWeights = hydratedCatalogIncs.map((inc) =>
          Math.max(0, Number(inc.allocatedRevenue || 0))
        );
        const scaledLine =
          lineSubtotal > 0
            ? scaleAmountsToTarget(subWeights, lineSubtotal)
            : subWeights.map((w) => w * qty);

        hydratedCatalogIncs.forEach((inc, idx) => {
          const div = normalizeRevenueDivision(inc.divisionCode, inc.categoryKey, inc.label);
          rawEntries.push({
            label: inc.label,
            divisionCode: div,
            categoryKey: divisionToCounterCategory(div),
            baseItemPriceIDR: inc.allocatedRevenue,
            weight: scaledLine[idx] > 0 ? scaledLine[idx] : Math.max(1, inc.allocatedRevenue * qty),
            sourceProductId: inc.sourceProductId,
            quantity: qty * Math.max(1, Number(inc.qty || 1)),
            fromPackageName: bi.title || matchedCatalog?.name,
          });
        });
      } else {
        const div = normalizeRevenueDivision(
          matchedCatalog?.divisionCode,
          matchedCatalog?.categoryKey || bi.category,
          bi.title
        );
        rawEntries.push({
          label: bi.title || 'Booked Service',
          divisionCode: div,
          categoryKey: divisionToCounterCategory(div),
          baseItemPriceIDR: Number(bi.unitPrice || matchedCatalog?.publishedPrice || lineSubtotal),
          weight: lineSubtotal > 0 ? lineSubtotal : Math.max(1, Number(bi.unitPrice || 1) * qty),
          sourceProductId: matchedCatalog?.id || bi.itemId,
          quantity: qty,
        });
      }
    });
  } else {
    // Fallback: match top-level booking tourId / packageName / tourTitle against packages or bundles
    const pax = Math.max(
      1,
      Number(booking.participants?.adults || 0) + Number(booking.participants?.children || 0)
    );
    const matchedCatalog = findMatchingCatalogProduct(catalogProducts, [
      booking.tourId,
      booking.packageName,
      booking.tourTitle,
    ]);
    if (matchedCatalog?.includedItems && matchedCatalog.includedItems.length > 0) {
      const hydrated = hydratePackageInclusionsWithCatalogPrices(
        matchedCatalog.includedItems,
        catalogProducts
      );
      isPackageSplit = hydrated.length > 1 || Boolean(matchedCatalog.isPackage);
      hydrated.forEach((inc) => {
        const div = normalizeRevenueDivision(inc.divisionCode, inc.categoryKey, inc.label);
        rawEntries.push({
          label: inc.label,
          divisionCode: div,
          categoryKey: divisionToCounterCategory(div),
          baseItemPriceIDR: inc.allocatedRevenue,
          weight: Math.max(0, inc.allocatedRevenue),
          sourceProductId: inc.sourceProductId,
          quantity: pax * Math.max(1, Number(inc.qty || 1)),
          fromPackageName: matchedCatalog.name,
        });
      });
    } else {
      const matchedBundle = findMatchingProductBundle(productBundles, [
        booking.tourId,
        booking.packageName,
        booking.tourTitle,
      ]);
      if (matchedBundle && Array.isArray(matchedBundle.allocations) && matchedBundle.allocations.length > 0) {
        isPackageSplit = matchedBundle.allocations.length > 1;
        matchedBundle.allocations.forEach((alloc) => {
          const div = normalizeRevenueDivision(alloc.divisionCode, alloc.entitlementType, alloc.label);
          rawEntries.push({
            label: alloc.label,
            divisionCode: div,
            categoryKey: divisionToCounterCategory(div),
            baseItemPriceIDR: Math.max(0, Number(alloc.allocatedRevenue || 0)),
            weight: Math.max(0, Number(alloc.allocatedRevenue || 0)),
            quantity: pax * Math.max(1, Number(alloc.entitlementQty || 1)),
            fromPackageName: matchedBundle.name,
          });
        });
      } else {
        const fallbackLabel = booking.tourTitle || booking.packageName || 'Tour Booking';
        const div = normalizeRevenueDivision(
          matchedCatalog?.divisionCode,
          matchedCatalog?.categoryKey,
          fallbackLabel
        );
        rawEntries.push({
          label: fallbackLabel,
          divisionCode: div,
          categoryKey: divisionToCounterCategory(div),
          baseItemPriceIDR: target,
          weight: Math.max(1, target),
          sourceProductId: matchedCatalog?.id || booking.tourId,
          quantity: pax,
        });
      }
    }
  }

  const finalAllocations = scaleAmountsToTarget(
    rawEntries.map((r) => r.weight),
    target
  );

  const items: PackageRevenueItemAllocation[] = rawEntries.map((r, idx) => {
    const meta = REVENUE_ACCOUNT_BY_DIVISION[r.divisionCode];
    return {
      label: r.label,
      divisionCode: r.divisionCode,
      categoryKey: r.categoryKey,
      accountCode: meta.accountCode,
      accountName: meta.accountName,
      baseItemPriceIDR: r.baseItemPriceIDR,
      allocatedIDR: finalAllocations[idx] || 0,
      ...(r.sourceProductId ? { sourceProductId: r.sourceProductId } : {}),
      quantity: r.quantity,
      ...(r.fromPackageName ? { fromPackageName: r.fromPackageName } : {}),
    };
  });

  const divMap = new Map<RevenueDivisionCode, DivisionRevenueSplitLine>();
  items.forEach((it) => {
    const meta = REVENUE_ACCOUNT_BY_DIVISION[it.divisionCode];
    const existing = divMap.get(it.divisionCode);
    if (existing) {
      existing.amountIDR += it.allocatedIDR;
      existing.itemCount += 1;
      if (!existing.itemLabels.includes(it.label)) {
        existing.itemLabels.push(it.label);
      }
    } else {
      divMap.set(it.divisionCode, {
        divisionCode: it.divisionCode,
        accountCode: meta.accountCode,
        accountName: meta.accountName,
        shortLabel: meta.shortLabel,
        amountIDR: it.allocatedIDR,
        itemCount: 1,
        itemLabels: [it.label],
      });
    }
  });

  const byDivision = Array.from(divMap.values()).sort((a, b) =>
    a.divisionCode.localeCompare(b.divisionCode)
  );

  return {
    totalIDR: target,
    isPackageSplit: isPackageSplit || byDivision.length > 1 || items.length > 1,
    items,
    byDivision,
  };
}

/**
 * Builds a synchronized `product_bundles` document payload from a Package saved in `category_products`.
 */
export function buildProductBundleFromCategoryPackage(params: {
  packageDocId: string;
  sku: string;
  name: string;
  publishedPrice: number;
  netAgentPrice: number;
  inclusions: CategoryPackageInclusion[];
  isActive: boolean;
}): Omit<ProductBundleDoc, 'id'> {
  const entitlementTypeForCategory = (
    cat: CounterCategoryKey
  ): ProductBundleAllocation['entitlementType'] => {
    if (cat === 'boat') return 'BOAT';
    if (cat === 'fnb') return 'BUFFET';
    if (cat === 'watersport') return 'WATERSPORT';
    return 'TOUR';
  };

  const allocations: ProductBundleAllocation[] = params.inclusions.map((inc, idx) => {
    const div: DivisionCode = normalizeRevenueDivision(
      inc.divisionCode,
      inc.categoryKey,
      inc.label
    );
    return {
      id: `${params.packageDocId}_alloc_${idx + 1}`,
      label: inc.label,
      divisionCode: div,
      entitlementType: entitlementTypeForCategory(inc.categoryKey),
      entitlementQty: Math.max(1, Number(inc.qty || 1)),
      allocatedRevenue: Math.max(0, Math.round(Number(inc.allocatedRevenue || 0))),
    };
  });

  return {
    sku: params.sku,
    name: params.name,
    publishedPrice: Math.max(0, Math.round(Number(params.publishedPrice || 0))),
    netAgentPrice: Math.max(0, Math.round(Number(params.netAgentPrice || 0))),
    allocations,
    isActive: params.isActive,
  };
}
