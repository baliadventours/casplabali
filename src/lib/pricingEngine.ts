/**
 * Single Source of Truth for Caspla Bali Ops IDR Pricing, Agent Rates,
 * Commission Math, Points Conversion, and Bali (WITA) Date Helpers.
 *
 * Rules enforced across Products, Agent Portal, Manual Booking, Checkout,
 * POS / Wristband, Accounting, and Reports:
 *  - IDR is the canonical integer base currency (zero FX conversion, zero float drift).
 *  - 1 NFC Coin / Point = Rp 1,000 (consistent Math.round everywhere).
 *  - Agent product contracts match strictly by ID / docId / SKU (no fuzzy title matching).
 *  - net_rate agents resolve identically everywhere:
 *      (1) explicit contract netRate (> 0)
 *      (2) product default netAgentPrice (> 0 && < publishedPrice)
 *      (3) publishedPrice * (1 - effectivePct / 100)
 *  - commission agents ALWAYS book at publishedPrice with commission computed in integer IDR.
 */

export const BASE_CURRENCY = 'IDR' as const;
export const CANONICAL_COIN_VALUE_IDR = 1000;
export const BALI_UTC_OFFSET_MS = 8 * 60 * 60 * 1000; // Asia/Makassar (WITA, UTC+8)

export interface CanonicalAgentProductContract {
  productId?: string;
  sku?: string;
  productName?: string;
  netRate?: number;
  netRateIdr?: number;
  commissionPct?: number;
}

export interface CanonicalAgentContractHolder {
  contractMode?: 'commission' | 'net_rate' | string | null;
  pricingMode?: 'PUBLISHED' | 'NET' | 'NET_RATE' | string | null;
  commissionRatePct?: number | null;
  commissionRate?: number | null;
  discountRate?: number | null;
  onSiteCommissionRatePct?: number | null;
  productContracts?: Record<string, CanonicalAgentProductContract> | null;
}

export function toIntegerIDR(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.round(num);
}

export function clampPct(value: unknown, fallback = 0): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return Math.max(0, Math.min(100, fallback));
  return Math.max(0, Math.min(100, num));
}

export function idrToCoinsCanonical(amountIdr: number): number {
  const safe = toIntegerIDR(amountIdr);
  if (safe <= 0) return 0;
  return Math.round(safe / CANONICAL_COIN_VALUE_IDR);
}

export function coinsToIdrCanonical(coins: number): number {
  const safe = Number(coins);
  if (!Number.isFinite(safe) || safe <= 0) return 0;
  return Math.round(safe) * CANONICAL_COIN_VALUE_IDR;
}

export function computeBlendedCommissionPct(commissionIdr: number, grossIdr: number): number {
  const gross = toIntegerIDR(grossIdr);
  const comm = Math.min(gross, toIntegerIDR(commissionIdr));
  if (gross <= 0) return 0;
  return Number(((comm / gross) * 100).toFixed(2));
}

export function computeCommissionAmountIDR(grossIdr: number, pct: number): number {
  const gross = toIntegerIDR(grossIdr);
  const safePct = clampPct(pct, 0);
  return Math.round((gross * safePct) / 100);
}

export function resolveCanonicalContractMode(
  agent?: CanonicalAgentContractHolder | null
): 'commission' | 'net_rate' {
  if (!agent) return 'commission';
  if (
    agent.contractMode === 'net_rate' ||
    agent.pricingMode === 'NET' ||
    agent.pricingMode === 'NET_RATE'
  ) {
    return 'net_rate';
  }
  return 'commission';
}

export function resolveCanonicalDefaultCommissionPct(
  agent?: CanonicalAgentContractHolder | null,
  fallback = 0
): number {
  if (!agent) return clampPct(fallback, 0);
  const raw =
    agent.commissionRatePct ?? agent.commissionRate ?? agent.discountRate ?? fallback;
  return clampPct(raw, fallback);
}

/**
 * Strict Agent Product Contract lookup by ID / docId / SKU ONLY.
 * Intentionally avoids fuzzy product-name matching so duplicate or renamed
 * product titles can never cross-wire rates or commissions.
 */
export function findAgentProductContractStrict<T extends CanonicalAgentProductContract>(
  agent: { productContracts?: Record<string, T> | null } | null | undefined,
  item: { id?: string; itemId?: string; docId?: string; productId?: string; sku?: string }
): T | null {
  const contracts = agent?.productContracts;
  if (!contracts || typeof contracts !== 'object') return null;

  const idCandidates = [item.docId, item.itemId, item.productId, item.id]
    .map((v) => String(v || '').trim())
    .filter(Boolean);

  for (const id of idCandidates) {
    if (contracts[id]) return contracts[id];
  }

  for (const contract of Object.values(contracts)) {
    if (!contract) continue;
    const contractProductId = String(contract.productId || '').trim();
    if (contractProductId && idCandidates.includes(contractProductId)) {
      return contract;
    }
  }

  const skuLower = String(item.sku || '').trim().toLowerCase();
  if (skuLower) {
    for (const contract of Object.values(contracts)) {
      if (contract?.sku && String(contract.sku).trim().toLowerCase() === skuLower) {
        return contract;
      }
    }
  }

  return null;
}

export interface ResolvedAgentUnitPricing {
  pricingBasis: 'commission' | 'net_rate';
  publishedUnitIDR: number;
  unitPayableIDR: number;
  commissionPct: number;
  commissionUnitIDR: number;
  agencyMarginUnitIDR: number;
  hasCustomOverride: boolean;
}

/**
 * Canonical per-unit Agent pricing formula shared identically between
 * Manual Booking Modal, Agent Portal, and Accounting projections.
 */
export function resolveCanonicalAgentUnitPricing(params: {
  agent?: CanonicalAgentContractHolder | null;
  item: { id?: string; itemId?: string; docId?: string; productId?: string; sku?: string };
  publishedPriceIDR: number;
  baseNetPriceIDR?: number;
  tierCommissionPctFallback?: number;
}): ResolvedAgentUnitPricing {
  const pub = toIntegerIDR(params.publishedPriceIDR);
  const baseNet = toIntegerIDR(params.baseNetPriceIDR);
  const agent = params.agent || null;
  const pricingBasis = resolveCanonicalContractMode(agent);
  const contract = findAgentProductContractStrict(agent, params.item);

  const defaultPct = resolveCanonicalDefaultCommissionPct(
    agent,
    params.tierCommissionPctFallback ?? 0
  );
  const effectivePct =
    contract &&
    typeof contract.commissionPct === 'number' &&
    Number.isFinite(contract.commissionPct)
      ? clampPct(contract.commissionPct, defaultPct)
      : defaultPct;

  if (pricingBasis === 'net_rate') {
    const overrideNet = toIntegerIDR(contract?.netRate ?? contract?.netRateIdr);
    const netUnit =
      overrideNet > 0
        ? overrideNet
        : baseNet > 0 && baseNet < pub
        ? baseNet
        : Math.round(pub * (1 - effectivePct / 100));
    const safeNet = Math.max(0, netUnit);
    return {
      pricingBasis: 'net_rate',
      publishedUnitIDR: pub,
      unitPayableIDR: safeNet,
      commissionPct: 0,
      commissionUnitIDR: 0,
      agencyMarginUnitIDR: Math.max(0, pub - safeNet),
      hasCustomOverride: Boolean(contract),
    };
  }

  const commUnit = computeCommissionAmountIDR(pub, effectivePct);
  return {
    pricingBasis: 'commission',
    publishedUnitIDR: pub,
    unitPayableIDR: Math.max(0, pub - commUnit),
    commissionPct: effectivePct,
    commissionUnitIDR: commUnit,
    agencyMarginUnitIDR: commUnit,
    hasCustomOverride: Boolean(contract),
  };
}

/**
 * Returns today's calendar date (YYYY-MM-DD) in Bali timezone (Asia/Makassar, UTC+8)
 * so No-Show +1 day maturity and accounting dates never drift across staff device timezones.
 */
export function getBaliTodayYmd(now: Date = new Date()): string {
  const baliMs = now.getTime() + BALI_UTC_OFFSET_MS;
  return new Date(baliMs).toISOString().slice(0, 10);
}

export function parseYmdToBaliDayMs(dateStr?: string): number | null {
  const clean = String(dateStr || '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return null;
  const [y, m, d] = clean.split('-').map(Number);
  if (!y || !m || !d) return null;
  return Date.UTC(y, m - 1, d);
}

/**
 * Formats an integer IDR amount cleanly without any FX conversion.
 */
export function formatIDRStrict(amount: number): string {
  const safe = Math.round(Number(amount) || 0);
  return `Rp\u00A0${new Intl.NumberFormat('id-ID', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(safe)}`;
}

/**
 * Parses a legacy or current wristband balance field into canonical integer Points (1 Pt = Rp 1,000).
 * Keeps client and D1 server 100% consistent.
 */
export function parseBandPointsCanonical(band?: Record<string, any> | null): number {
  if (!band) return 0;
  if (
    band.pointsBalance !== undefined &&
    band.pointsBalance !== null &&
    !Number.isNaN(Number(band.pointsBalance))
  ) {
    return Math.max(0, Math.round(Number(band.pointsBalance)));
  }
  if (
    band.walletBalance !== undefined &&
    band.walletBalance !== null &&
    Number(band.walletBalance) > 0
  ) {
    return Math.max(0, Math.round(Number(band.walletBalance) / CANONICAL_COIN_VALUE_IDR));
  }
  if (band.coins !== undefined && band.coins !== null && Number(band.coins) > 0) {
    return Math.max(0, Math.round(Number(band.coins)));
  }
  const legacyBal = band.balance;
  if (legacyBal !== undefined && legacyBal !== null && Number(legacyBal) > 0) {
    const num = Number(legacyBal);
    return num >= CANONICAL_COIN_VALUE_IDR
      ? Math.round(num / CANONICAL_COIN_VALUE_IDR)
      : Math.round(num);
  }
  return 0;
}
