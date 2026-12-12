import {
  collection,
  doc,
  getDocs,
  limit,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { auth, db } from './firebase';

// ============================================================================
// 1. DIVISIONS / PROFIT CENTERS (00 - 04)
// ============================================================================

export type DivisionCode = '00' | '01' | '02' | '03' | '04';

export interface ErpDivision {
  code: DivisionCode;
  name: string;
  shortName: string;
  description: string;
}

export const ERP_DIVISIONS: ErpDivision[] = [
  {
    code: '01',
    name: 'Boat & Fastboat',
    shortName: 'Boat',
    description: 'Fastboat Bali–Nusa Penida crossings & marine transport',
  },
  {
    code: '02',
    name: 'Restoran (F&B)',
    shortName: 'Restoran',
    description: 'Beach club buffet, a la carte dining, kitchen recipes & HPP',
  },
  {
    code: '03',
    name: 'Watersport',
    shortName: 'Watersport',
    description: 'Snorkeling, banana boat, jet ski, diving & extra activities',
  },
  {
    code: '04',
    name: 'Tour & Land Trip',
    shortName: 'Tour',
    description: 'Nusa Penida island tours, land transport & guided trips',
  },
  {
    code: '00',
    name: 'Kantor Pusat (Umum)',
    shortName: 'HQ / Umum',
    description: 'Head office shared overhead, cash pool, taxes & liabilities',
  },
];

export const DIVISION_MAP: Record<DivisionCode, ErpDivision> = ERP_DIVISIONS.reduce(
  (acc, d) => {
    acc[d.code] = d;
    return acc;
  },
  {} as Record<DivisionCode, ErpDivision>
);

export function resolveDivisionFromCategory(categoryOrLabel?: string): DivisionCode {
  const s = String(categoryOrLabel || '').toLowerCase();
  if (/boat|fastboat|ferry|boarding|crossing|harbor|port|transport/.test(s)) return '01';
  if (/meal|buffet|lunch|dinner|breakfast|drink|resto|restoran|f&b|food|beverage|cafe|bar/.test(s))
    return '02';
  if (/watersport|snorkel|dive|diving|banana|jetski|jet ski|paddle|kayak|activity|equipment|rental/.test(s))
    return '03';
  if (/tour|trip|penida|island|excursion|guide|package|sightseeing/.test(s)) return '04';
  return '00';
}

// ============================================================================
// 2. CHART OF ACCOUNTS (X-YY-ZZ)
// ============================================================================

export type ErpAccountCategory =
  | 'ASSET'
  | 'LIABILITY'
  | 'EQUITY'
  | 'REVENUE'
  | 'COGS'
  | 'EXPENSE';

export interface ErpAccount {
  id: string;
  code: string; // X-YY-ZZ
  name: string;
  category: ErpAccountCategory;
  normalBalance: 'DEBIT' | 'CREDIT';
  defaultDivision: DivisionCode;
  isActive: boolean;
}

export const DEFAULT_ERP_ACCOUNTS: ErpAccount[] = [
  // ASSETS (1-YY-ZZ)
  { id: '1-00-01', code: '1-00-01', name: 'Kas & Bank Operasional', category: 'ASSET', normalBalance: 'DEBIT', defaultDivision: '00', isActive: true },
  { id: '1-00-02', code: '1-00-02', name: 'Piutang Agent & OTA', category: 'ASSET', normalBalance: 'DEBIT', defaultDivision: '00', isActive: true },
  { id: '1-02-01', code: '1-02-01', name: 'Persediaan Bahan Baku F&B', category: 'ASSET', normalBalance: 'DEBIT', defaultDivision: '02', isActive: true },
  { id: '1-00-10', code: '1-00-10', name: 'Aset Tetap — Kantor Pusat', category: 'ASSET', normalBalance: 'DEBIT', defaultDivision: '00', isActive: true },
  { id: '1-00-19', code: '1-00-19', name: 'Akumulasi Penyusutan — Kantor Pusat', category: 'ASSET', normalBalance: 'CREDIT', defaultDivision: '00', isActive: true },
  { id: '1-01-10', code: '1-01-10', name: 'Aset Tetap — Armada Boat', category: 'ASSET', normalBalance: 'DEBIT', defaultDivision: '01', isActive: true },
  { id: '1-01-19', code: '1-01-19', name: 'Akumulasi Penyusutan — Boat', category: 'ASSET', normalBalance: 'CREDIT', defaultDivision: '01', isActive: true },
  { id: '1-02-10', code: '1-02-10', name: 'Aset Tetap — Peralatan Restoran', category: 'ASSET', normalBalance: 'DEBIT', defaultDivision: '02', isActive: true },
  { id: '1-02-19', code: '1-02-19', name: 'Akumulasi Penyusutan — Restoran', category: 'ASSET', normalBalance: 'CREDIT', defaultDivision: '02', isActive: true },
  { id: '1-03-10', code: '1-03-10', name: 'Aset Tetap — Peralatan Watersport', category: 'ASSET', normalBalance: 'DEBIT', defaultDivision: '03', isActive: true },
  { id: '1-03-19', code: '1-03-19', name: 'Akumulasi Penyusutan — Watersport', category: 'ASSET', normalBalance: 'CREDIT', defaultDivision: '03', isActive: true },
  { id: '1-04-10', code: '1-04-10', name: 'Aset Tetap — Kendaraan & Tour', category: 'ASSET', normalBalance: 'DEBIT', defaultDivision: '04', isActive: true },
  { id: '1-04-19', code: '1-04-19', name: 'Akumulasi Penyusutan — Tour', category: 'ASSET', normalBalance: 'CREDIT', defaultDivision: '04', isActive: true },

  // LIABILITIES (2-YY-ZZ)
  { id: '2-00-01', code: '2-00-01', name: 'Pendapatan Diterima di Muka (Unearned)', category: 'LIABILITY', normalBalance: 'CREDIT', defaultDivision: '00', isActive: true },
  { id: '2-00-02', code: '2-00-02', name: 'Liabilitas Point Gelang NFC', category: 'LIABILITY', normalBalance: 'CREDIT', defaultDivision: '00', isActive: true },
  { id: '2-00-03', code: '2-00-03', name: 'Deposit Mitra Agent', category: 'LIABILITY', normalBalance: 'CREDIT', defaultDivision: '00', isActive: true },
  { id: '2-02-01', code: '2-02-01', name: 'Utang Pajak Restoran (PB1 10%)', category: 'LIABILITY', normalBalance: 'CREDIT', defaultDivision: '02', isActive: true },
  { id: '2-02-02', code: '2-02-02', name: 'Utang Service Charge Restoran', category: 'LIABILITY', normalBalance: 'CREDIT', defaultDivision: '02', isActive: true },

  // EQUITY (3-YY-ZZ)
  { id: '3-00-01', code: '3-00-01', name: 'Modal Disetor & Laba Ditahan', category: 'EQUITY', normalBalance: 'CREDIT', defaultDivision: '00', isActive: true },

  // REVENUE (4-YY-ZZ)
  { id: '4-01-01', code: '4-01-01', name: 'Pendapatan Fastboat & Transport Laut', category: 'REVENUE', normalBalance: 'CREDIT', defaultDivision: '01', isActive: true },
  { id: '4-02-01', code: '4-02-01', name: 'Pendapatan Restoran (Buffet & A la Carte)', category: 'REVENUE', normalBalance: 'CREDIT', defaultDivision: '02', isActive: true },
  { id: '4-03-01', code: '4-03-01', name: 'Pendapatan Watersport & Aktivitas', category: 'REVENUE', normalBalance: 'CREDIT', defaultDivision: '03', isActive: true },
  { id: '4-04-01', code: '4-04-01', name: 'Pendapatan Tour & Paket Wisata', category: 'REVENUE', normalBalance: 'CREDIT', defaultDivision: '04', isActive: true },

  // COGS / HPP (5-YY-ZZ)
  { id: '5-01-01', code: '5-01-01', name: 'HPP Operasional & BBM Boat', category: 'COGS', normalBalance: 'DEBIT', defaultDivision: '01', isActive: true },
  { id: '5-02-01', code: '5-02-01', name: 'HPP Bahan Baku F&B Restoran', category: 'COGS', normalBalance: 'DEBIT', defaultDivision: '02', isActive: true },
  { id: '5-03-01', code: '5-03-01', name: 'HPP Operasional Watersport', category: 'COGS', normalBalance: 'DEBIT', defaultDivision: '03', isActive: true },
  { id: '5-04-01', code: '5-04-01', name: 'HPP Operasional Tour & Guide', category: 'COGS', normalBalance: 'DEBIT', defaultDivision: '04', isActive: true },

  // OPERATING & DEPRECIATION EXPENSES (6-YY-ZZ)
  { id: '6-00-01', code: '6-00-01', name: 'Beban Operasional & Penyusutan HQ', category: 'EXPENSE', normalBalance: 'DEBIT', defaultDivision: '00', isActive: true },
  { id: '6-01-01', code: '6-01-01', name: 'Beban Penyusutan Divisi Boat', category: 'EXPENSE', normalBalance: 'DEBIT', defaultDivision: '01', isActive: true },
  { id: '6-02-01', code: '6-02-01', name: 'Beban Penyusutan Divisi Restoran', category: 'EXPENSE', normalBalance: 'DEBIT', defaultDivision: '02', isActive: true },
  { id: '6-03-01', code: '6-03-01', name: 'Beban Penyusutan Divisi Watersport', category: 'EXPENSE', normalBalance: 'DEBIT', defaultDivision: '03', isActive: true },
  { id: '6-04-01', code: '6-04-01', name: 'Beban Penyusutan Divisi Tour', category: 'EXPENSE', normalBalance: 'DEBIT', defaultDivision: '04', isActive: true },
  { id: '6-02-02', code: '6-02-02', name: 'Beban Waste / Spoilage Bahan Dapur', category: 'EXPENSE', normalBalance: 'DEBIT', defaultDivision: '02', isActive: true },
];

export function getDivisionRevenueAccount(divisionCode: DivisionCode): string {
  switch (divisionCode) {
    case '01':
      return '4-01-01';
    case '02':
      return '4-02-01';
    case '03':
      return '4-03-01';
    case '04':
      return '4-04-01';
    default:
      return '4-04-01';
  }
}

export function getDivisionAssetAccounts(divisionCode: DivisionCode): {
  assetAccountId: string;
  accumDepAccountId: string;
  depExpenseAccountId: string;
} {
  switch (divisionCode) {
    case '01':
      return { assetAccountId: '1-01-10', accumDepAccountId: '1-01-19', depExpenseAccountId: '6-01-01' };
    case '02':
      return { assetAccountId: '1-02-10', accumDepAccountId: '1-02-19', depExpenseAccountId: '6-02-01' };
    case '03':
      return { assetAccountId: '1-03-10', accumDepAccountId: '1-03-19', depExpenseAccountId: '6-03-01' };
    case '04':
      return { assetAccountId: '1-04-10', accumDepAccountId: '1-04-19', depExpenseAccountId: '6-04-01' };
    default:
      return { assetAccountId: '1-00-10', accumDepAccountId: '1-00-19', depExpenseAccountId: '6-00-01' };
  }
}

// ============================================================================
// 3. CORE ERP ENTITY INTERFACES
// ============================================================================

export type ErpJournalSourceType =
  | 'BOOKING'
  | 'NFC_TAP'
  | 'FNB_HPP'
  | 'DEPRECIATION'
  | 'EXPENSE'
  | 'MANUAL'
  | 'REVERSAL';

export interface ErpJournalLine {
  accountId: string;
  accountName?: string;
  divisionCode: DivisionCode;
  debit: number;
  credit: number;
  memo?: string;
}

export interface ErpJournalDoc {
  id: string;
  journalNumber: string;
  journalDate: string; // YYYY-MM-DD
  sourceType: ErpJournalSourceType;
  sourceId: string;
  description: string;
  status: 'POSTED' | 'VOID';
  reversedByJournalId?: string;
  reversesJournalId?: string;
  totalDebit: number;
  totalCredit: number;
  lines: ErpJournalLine[];
  createdBy?: string;
  createdAt?: any;
}

export interface IngredientDoc {
  id: string;
  sku: string;
  name: string;
  unit: 'gram' | 'ml' | 'pcs' | 'kg' | 'liter';
  stockQty: number;
  minStockQty?: number;
  avgUnitCost: number; // IDR per unit
  inventoryAccountId: string; // default 1-02-01
  updatedAt?: any;
}

export interface MenuRecipeLine {
  ingredientId: string;
  ingredientName?: string;
  unit?: string;
  qtyPerServing: number;
}

export interface RestaurantMenuDoc {
  id: string;
  code: string;
  name: string;
  menuType: 'ALA_CARTE' | 'BUFFET';
  price: number; // Published selling price (or internal buffet allocation rate)
  taxRatePct: number; // e.g., 10 for PB1
  serviceChargePct: number; // e.g., 5
  revenueAccountId: string; // 4-02-01
  taxAccountId: string; // 2-02-01
  cogsAccountId: string; // 5-02-01
  recipes: MenuRecipeLine[];
  isActive: boolean;
  updatedAt?: any;
}

export interface FixedAssetDoc {
  id: string;
  assetCode: string;
  name: string;
  divisionCode: DivisionCode;
  acquisitionDate: string; // YYYY-MM-DD
  acquisitionCost: number;
  salvageValue: number;
  usefulLifeMonths: number;
  accumulatedDepreciation: number;
  lastDepreciatedMonth?: string; // YYYY-MM
  assetAccountId: string;
  accumDepAccountId: string;
  depExpenseAccountId: string;
  status: 'ACTIVE' | 'DISPOSED';
  notes?: string;
  createdAt?: any;
  updatedAt?: any;
}

export interface ProductBundleAllocation {
  id: string;
  label: string;
  divisionCode: DivisionCode;
  entitlementType: 'BOAT' | 'WATERSPORT' | 'TOUR' | 'BUFFET' | 'PRODUCT';
  entitlementQty: number;
  allocatedRevenue: number;
  restaurantMenuId?: string;
}

export interface ProductBundleDoc {
  id: string;
  sku: string;
  name: string;
  tourId?: string;
  publishedPrice: number;
  netAgentPrice: number;
  allocations: ProductBundleAllocation[];
  isActive: boolean;
  updatedAt?: any;
}

export type NfcTapMode = 'REDEEM_ITEM' | 'DEDUCT_POINT' | 'TOPUP_POINT' | 'REFUND_POINT';

export interface NfcTapLogDoc {
  id: string;
  idempotencyKey: string;
  nfcUid: string;
  bookingId?: string;
  divisionCode: DivisionCode;
  tapMode: NfcTapMode;
  itemName?: string;
  amountOrQty: number;
  taxAmount?: number;
  serviceChargeAmount?: number;
  hppAmount?: number;
  journalId?: string;
  hppJournalId?: string;
  staffName?: string;
  tappedAt: string;
}

// ============================================================================
// 4. PURE CALCULATION HELPERS
// ============================================================================

export function roundMoney(val: number): number {
  return Math.round(Number(val || 0) * 100) / 100;
}

export function validateDoubleEntryLines(lines: ErpJournalLine[]): {
  valid: boolean;
  totalDebit: number;
  totalCredit: number;
  error?: string;
} {
  if (!Array.isArray(lines) || lines.length < 2) {
    return {
      valid: false,
      totalDebit: 0,
      totalCredit: 0,
      error: 'A journal entry requires at least 2 lines (Debit and Credit).',
    };
  }
  let totalDebit = 0;
  let totalCredit = 0;
  for (const line of lines) {
    const d = roundMoney(line.debit);
    const c = roundMoney(line.credit);
    if (d < 0 || c < 0) {
      return { valid: false, totalDebit, totalCredit, error: 'Debit and Credit cannot be negative.' };
    }
    if (d === 0 && c === 0) {
      return { valid: false, totalDebit, totalCredit, error: 'Each journal line must have a non-zero Debit or Credit.' };
    }
    totalDebit = roundMoney(totalDebit + d);
    totalCredit = roundMoney(totalCredit + c);
  }
  if (totalDebit <= 0 || Math.abs(totalDebit - totalCredit) >= 0.01) {
    return {
      valid: false,
      totalDebit,
      totalCredit,
      error: `Unbalanced journal: Debit (${totalDebit.toLocaleString()}) != Credit (${totalCredit.toLocaleString()})`,
    };
  }
  return { valid: true, totalDebit, totalCredit };
}

export function calculateMenuHppPerServing(
  menu: Pick<RestaurantMenuDoc, 'recipes'>,
  ingredientsById: Map<string, IngredientDoc>
): { hppPerServing: number; missingIngredients: string[] } {
  let total = 0;
  const missing: string[] = [];
  for (const line of menu.recipes || []) {
    const ing = ingredientsById.get(line.ingredientId);
    if (!ing) {
      missing.push(line.ingredientName || line.ingredientId);
      continue;
    }
    total += Number(line.qtyPerServing || 0) * Number(ing.avgUnitCost || 0);
  }
  return { hppPerServing: roundMoney(total), missingIngredients: missing };
}

export function calculateMonthlyDepreciation(asset: Pick<
  FixedAssetDoc,
  'acquisitionCost' | 'salvageValue' | 'usefulLifeMonths' | 'accumulatedDepreciation'
>): {
  depreciableBase: number;
  monthlyRate: number;
  remainingDepreciable: number;
  nextMonthlyCharge: number;
  netBookValue: number;
  percentDepreciated: number;
} {
  const cost = Math.max(0, Number(asset.acquisitionCost || 0));
  const salvage = Math.max(0, Math.min(cost, Number(asset.salvageValue || 0)));
  const months = Math.max(1, Math.round(Number(asset.usefulLifeMonths || 1)));
  const accum = Math.max(0, Number(asset.accumulatedDepreciation || 0));

  const depreciableBase = roundMoney(cost - salvage);
  const monthlyRate = roundMoney(depreciableBase / months);
  const remainingDepreciable = Math.max(0, roundMoney(depreciableBase - accum));
  const nextMonthlyCharge = Math.min(monthlyRate, remainingDepreciable);
  const netBookValue = Math.max(salvage, roundMoney(cost - accum));
  const percentDepreciated =
    depreciableBase > 0 ? Math.min(100, (accum / depreciableBase) * 100) : 100;

  return {
    depreciableBase,
    monthlyRate,
    remainingDepreciable,
    nextMonthlyCharge,
    netBookValue,
    percentDepreciated,
  };
}

export function generateJournalNumber(prefix = 'JRN'): string {
  const now = new Date();
  const ym = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}`;
  const rnd = Math.random().toString(36).slice(2, 7).toUpperCase();
  return `${prefix}-${ym}-${rnd}`;
}

export function todayLocalYmd(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}`;
}

function getAccountNameMap(): Record<string, string> {
  const out: Record<string, string> = {};
  DEFAULT_ERP_ACCOUNTS.forEach((a) => {
    out[a.code] = a.name;
  });
  return out;
}

const ACCOUNT_NAME_MAP = getAccountNameMap();

// ============================================================================
// 5. FIRESTORE ATOMIC JOURNAL ENGINE
// ============================================================================

export async function postDoubleEntryJournal(params: {
  journalId?: string;
  journalDate?: string;
  sourceType: ErpJournalSourceType;
  sourceId: string;
  description: string;
  lines: ErpJournalLine[];
  reversesJournalId?: string;
}): Promise<{ id: string; journalNumber: string; totalDebit: number; totalCredit: number }> {
  const validation = validateDoubleEntryLines(params.lines);
  if (!validation.valid) {
    throw new Error(validation.error || 'Journal entry is not balanced.');
  }

  const journalId =
    params.journalId ||
    `jrn_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const journalNumber = generateJournalNumber(
    params.sourceType === 'DEPRECIATION'
      ? 'DEP'
      : params.sourceType === 'FNB_HPP'
        ? 'HPP'
        : params.sourceType === 'NFC_TAP'
          ? 'NFC'
          : params.sourceType === 'REVERSAL'
            ? 'REV'
            : 'JRN'
  );

  const normalizedLines: ErpJournalLine[] = params.lines.map((l) => ({
    accountId: l.accountId,
    accountName: l.accountName || ACCOUNT_NAME_MAP[l.accountId] || l.accountId,
    divisionCode: l.divisionCode || '00',
    debit: roundMoney(l.debit),
    credit: roundMoney(l.credit),
    memo: l.memo || '',
  }));

  const payload: Omit<ErpJournalDoc, 'id'> = {
    journalNumber,
    journalDate: params.journalDate || todayLocalYmd(),
    sourceType: params.sourceType,
    sourceId: params.sourceId,
    description: params.description.slice(0, 300),
    status: 'POSTED',
    ...(params.reversesJournalId ? { reversesJournalId: params.reversesJournalId } : {}),
    totalDebit: validation.totalDebit,
    totalCredit: validation.totalCredit,
    lines: normalizedLines,
    createdBy: auth.currentUser?.displayName || auth.currentUser?.email || 'System',
    createdAt: serverTimestamp(),
  };

  await setDoc(doc(db, 'erp_journals', journalId), payload);
  return {
    id: journalId,
    journalNumber,
    totalDebit: validation.totalDebit,
    totalCredit: validation.totalCredit,
  };
}

export async function reverseJournalEntry(
  original: ErpJournalDoc,
  reason = 'Manual Reversal'
): Promise<{ reversalId: string; reversalNumber: string }> {
  if (original.status === 'VOID') {
    throw new Error('Journal entry is already voided.');
  }

  const reversalId = `rev_${original.id}_${Date.now().toString(36)}`;
  const reversalNumber = generateJournalNumber('REV');
  const reversedLines: ErpJournalLine[] = original.lines.map((l) => ({
    accountId: l.accountId,
    accountName: l.accountName || ACCOUNT_NAME_MAP[l.accountId] || l.accountId,
    divisionCode: l.divisionCode,
    debit: roundMoney(l.credit),
    credit: roundMoney(l.debit),
    memo: `Reversal: ${l.memo || original.journalNumber}`,
  }));

  const validation = validateDoubleEntryLines(reversedLines);
  if (!validation.valid) {
    throw new Error(validation.error || 'Reversal entry failed balance check.');
  }

  await runTransaction(db, async (tx) => {
    const origRef = doc(db, 'erp_journals', original.id);
    const origSnap = await tx.get(origRef);
    if (!origSnap.exists()) throw new Error('Original journal not found.');
    if ((origSnap.data() as any)?.status === 'VOID') {
      throw new Error('Journal has already been reversed.');
    }

    const revRef = doc(db, 'erp_journals', reversalId);
    tx.set(revRef, {
      journalNumber: reversalNumber,
      journalDate: todayLocalYmd(),
      sourceType: 'REVERSAL',
      sourceId: original.id,
      description: `REVERSAL ${original.journalNumber}: ${reason}`,
      status: 'POSTED',
      reversesJournalId: original.id,
      totalDebit: validation.totalDebit,
      totalCredit: validation.totalCredit,
      lines: reversedLines,
      createdBy: auth.currentUser?.displayName || auth.currentUser?.email || 'System',
      createdAt: serverTimestamp(),
    });

    tx.update(origRef, {
      status: 'VOID',
      reversedByJournalId: reversalId,
    });
  });

  return { reversalId, reversalNumber };
}

// ============================================================================
// 6. ATOMIC NFC TAP ENGINE (REDEEM_ITEM | DEDUCT_POINT | TOPUP_POINT | REFUND_POINT)
// ============================================================================

export interface AtomicNfcTapRequest {
  idempotencyKey: string;
  nfcUid: string;
  bandDocId?: string;
  bookingId?: string;
  divisionCode: DivisionCode;
  tapMode: NfcTapMode;
  itemName: string;
  qty?: number;
  amountIDR: number; // Base subtotal (or allocated revenue for REDEEM_ITEM, or top-up/refund nominal)
  restaurantMenu?: RestaurantMenuDoc | null;
  deductBandBalanceInTransaction?: boolean; // Set true when caller delegates wristband balance update here
  coinValueIDR?: number; // Default 1000 IDR per point/coin in existing Caspla wristband schema
  staffName?: string;
}

export interface AtomicNfcTapResult {
  alreadyProcessed: boolean;
  tapLogId: string;
  journalId?: string;
  hppJournalId?: string;
  totalChargedIDR: number;
  taxIDR: number;
  serviceChargeIDR: number;
  hppIDR: number;
}

/**
 * Executes an idempotent, atomic NFC Tap event (equivalent to POST /api/nfc/tap):
 * - Checks nfc_tap_logs/{idempotencyKey} to prevent duplicate charges/journals
 * - Optionally validates & updates wristband point balance
 * - For F&B menus (Buffet or A la Carte), deducts ingredient stock & posts HPP journal
 * - Posts balanced double-entry departmental revenue / liability journal
 */
export async function executeAtomicNfcTap(
  req: AtomicNfcTapRequest
): Promise<AtomicNfcTapResult> {
  const safeKey = req.idempotencyKey.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 110);
  const tapLogRef = doc(db, 'nfc_tap_logs', safeKey);
  const qty = Math.max(1, Number(req.qty || 1));
  const baseSubtotal = roundMoney(Math.max(0, Number(req.amountIDR || 0)));
  const coinValueIDR = Math.max(1, Number(req.coinValueIDR || 1000));

  let taxIDR = 0;
  let serviceChargeIDR = 0;
  if (req.tapMode === 'DEDUCT_POINT' && req.restaurantMenu) {
    serviceChargeIDR = roundMoney(
      (baseSubtotal * Math.max(0, Number(req.restaurantMenu.serviceChargePct || 0))) / 100
    );
    taxIDR = roundMoney(
      ((baseSubtotal + serviceChargeIDR) *
        Math.max(0, Number(req.restaurantMenu.taxRatePct || 0))) /
        100
    );
  }
  const totalChargedIDR = roundMoney(baseSubtotal + serviceChargeIDR + taxIDR);

  const recipeLines = req.restaurantMenu?.recipes || [];
  const staffName =
    req.staffName || auth.currentUser?.displayName || auth.currentUser?.email || 'Field Staff';
  const today = todayLocalYmd();

  return await runTransaction(db, async (tx) => {
    // 1. Idempotency Guard
    const existingLogSnap = await tx.get(tapLogRef);
    if (existingLogSnap.exists()) {
      const prev = existingLogSnap.data() as NfcTapLogDoc;
      return {
        alreadyProcessed: true,
        tapLogId: safeKey,
        journalId: prev.journalId,
        hppJournalId: prev.hppJournalId,
        totalChargedIDR: prev.amountOrQty,
        taxIDR: prev.taxAmount || 0,
        serviceChargeIDR: prev.serviceChargeAmount || 0,
        hppIDR: prev.hppAmount || 0,
      };
    }

    // 2. Read wristband doc if balance mutation is delegated to this transaction
    let bandSnap: any = null;
    const bandRef = req.bandDocId ? doc(db, 'rfid_wristbands', req.bandDocId) : null;
    if (bandRef && req.deductBandBalanceInTransaction) {
      bandSnap = await tx.get(bandRef);
      if (!bandSnap.exists()) {
        throw new Error('Wristband not found in active registry.');
      }
    }

    // 3. Read all recipe ingredients upfront (Firestore transaction rule: reads before writes)
    const ingredientReads: Array<{
      ref: ReturnType<typeof doc>;
      data: IngredientDoc;
      neededQty: number;
    }> = [];
    for (const rLine of recipeLines) {
      if (!rLine.ingredientId || Number(rLine.qtyPerServing || 0) <= 0) continue;
      const ingRef = doc(db, 'ingredients', rLine.ingredientId);
      const ingSnap = await tx.get(ingRef);
      if (ingSnap.exists()) {
        ingredientReads.push({
          ref: ingRef,
          data: { id: ingSnap.id, ...(ingSnap.data() as any) } as IngredientDoc,
          neededQty: roundMoney(Number(rLine.qtyPerServing) * qty),
        });
      }
    }

    // 4. Validate & update band balance if requested
    if (bandRef && bandSnap && req.deductBandBalanceInTransaction) {
      const bData = bandSnap.data() as any;
      const currentCoins = Number(bData.coinBalance ?? bData.pointsBalance ?? 0);
      const currentBalanceIDR = currentCoins * coinValueIDR;

      if (req.tapMode === 'DEDUCT_POINT') {
        if (currentBalanceIDR < totalChargedIDR) {
          throw new Error(
            `Saldo point gelang tidak cukup (Saldo: Rp ${currentBalanceIDR.toLocaleString('id-ID')}, Tagihan: Rp ${totalChargedIDR.toLocaleString('id-ID')}).`
          );
        }
        const deductCoins = Math.ceil(totalChargedIDR / coinValueIDR);
        const nextCoins = Math.max(0, currentCoins - deductCoins);
        tx.update(bandRef, {
          coinBalance: nextCoins,
          pointsBalance: nextCoins,
          lastActionAt: new Date().toISOString(),
        });
      } else if (req.tapMode === 'TOPUP_POINT') {
        const addCoins = Math.round(totalChargedIDR / coinValueIDR);
        const nextCoins = currentCoins + addCoins;
        tx.update(bandRef, {
          coinBalance: nextCoins,
          pointsBalance: nextCoins,
          lastActionAt: new Date().toISOString(),
        });
      } else if (req.tapMode === 'REFUND_POINT') {
        tx.update(bandRef, {
          coinBalance: 0,
          pointsBalance: 0,
          lastActionAt: new Date().toISOString(),
        });
      }
    }

    // 5. Build & post primary Double-Entry Journal (if monetary amount > 0)
    let primaryJournalId: string | undefined;
    if (totalChargedIDR > 0) {
      const lines: ErpJournalLine[] = [];
      const revAcc =
        req.restaurantMenu?.revenueAccountId || getDivisionRevenueAccount(req.divisionCode);

      if (req.tapMode === 'REDEEM_ITEM') {
        // Shift Unearned Revenue -> Departmental Revenue
        lines.push({
          accountId: '2-00-01',
          accountName: ACCOUNT_NAME_MAP['2-00-01'],
          divisionCode: '00',
          debit: totalChargedIDR,
          credit: 0,
          memo: `Redeem ${req.itemName} (UID ${req.nfcUid})`,
        });
        lines.push({
          accountId: revAcc,
          accountName: ACCOUNT_NAME_MAP[revAcc] || revAcc,
          divisionCode: req.divisionCode,
          debit: 0,
          credit: totalChargedIDR,
          memo: `Pengakuan pendapatan Divisi ${req.divisionCode}: ${req.itemName}`,
        });
      } else if (req.tapMode === 'DEDUCT_POINT') {
        // Debit NFC Point Liability -> Credit Departmental Revenue (+ PB1 + Service Charge)
        lines.push({
          accountId: '2-00-02',
          accountName: ACCOUNT_NAME_MAP['2-00-02'],
          divisionCode: '00',
          debit: totalChargedIDR,
          credit: 0,
          memo: `Potong point gelang ${req.nfcUid}: ${req.itemName}`,
        });
        lines.push({
          accountId: revAcc,
          accountName: ACCOUNT_NAME_MAP[revAcc] || revAcc,
          divisionCode: req.divisionCode,
          debit: 0,
          credit: baseSubtotal,
          memo: `Penjualan Divisi ${req.divisionCode}: ${req.itemName} x${qty}`,
        });
        if (serviceChargeIDR > 0) {
          lines.push({
            accountId: '2-02-02',
            accountName: ACCOUNT_NAME_MAP['2-02-02'],
            divisionCode: '02',
            debit: 0,
            credit: serviceChargeIDR,
            memo: `Service charge Restoran: ${req.itemName}`,
          });
        }
        if (taxIDR > 0) {
          const taxAcc = req.restaurantMenu?.taxAccountId || '2-02-01';
          lines.push({
            accountId: taxAcc,
            accountName: ACCOUNT_NAME_MAP[taxAcc] || 'Utang Pajak PB1',
            divisionCode: '02',
            debit: 0,
            credit: taxIDR,
            memo: `PB1 ${req.restaurantMenu?.taxRatePct || 10}%: ${req.itemName}`,
          });
        }
      } else if (req.tapMode === 'TOPUP_POINT') {
        lines.push({
          accountId: '1-00-01',
          accountName: ACCOUNT_NAME_MAP['1-00-01'],
          divisionCode: '00',
          debit: totalChargedIDR,
          credit: 0,
          memo: `Top-up point gelang ${req.nfcUid}`,
        });
        lines.push({
          accountId: '2-00-02',
          accountName: ACCOUNT_NAME_MAP['2-00-02'],
          divisionCode: '00',
          debit: 0,
          credit: totalChargedIDR,
          memo: `Liabilitas point gelang ${req.nfcUid}`,
        });
      } else if (req.tapMode === 'REFUND_POINT') {
        lines.push({
          accountId: '2-00-02',
          accountName: ACCOUNT_NAME_MAP['2-00-02'],
          divisionCode: '00',
          debit: totalChargedIDR,
          credit: 0,
          memo: `Refund sisa point gelang ${req.nfcUid}`,
        });
        lines.push({
          accountId: '1-00-01',
          accountName: ACCOUNT_NAME_MAP['1-00-01'],
          divisionCode: '00',
          debit: 0,
          credit: totalChargedIDR,
          memo: `Pengembalian kas refund gelang ${req.nfcUid}`,
        });
      }

      const check = validateDoubleEntryLines(lines);
      if (!check.valid) {
        throw new Error(check.error || 'Auto-journal failed double-entry validation.');
      }

      primaryJournalId = `jrn_nfc_${safeKey}`;
      tx.set(doc(db, 'erp_journals', primaryJournalId), {
        journalNumber: generateJournalNumber('NFC'),
        journalDate: today,
        sourceType: 'NFC_TAP',
        sourceId: safeKey,
        description: `[${req.tapMode}] ${req.itemName} · UID ${req.nfcUid}`,
        status: 'POSTED',
        totalDebit: check.totalDebit,
        totalCredit: check.totalCredit,
        lines,
        createdBy: staffName,
        createdAt: serverTimestamp(),
      });
    }

    // 6. Deduct F&B Ingredient Stock & Post Automatic HPP Journal (for Buffet / A la Carte)
    let hppIDR = 0;
    let hppJournalId: string | undefined;
    if (ingredientReads.length > 0) {
      for (const item of ingredientReads) {
        const nextStock = Math.max(0, roundMoney(Number(item.data.stockQty || 0) - item.neededQty));
        hppIDR = roundMoney(hppIDR + item.neededQty * Number(item.data.avgUnitCost || 0));
        tx.update(item.ref, {
          stockQty: nextStock,
          updatedAt: serverTimestamp(),
        });
      }

      if (hppIDR > 0) {
        const cogsAcc = req.restaurantMenu?.cogsAccountId || '5-02-01';
        const hppLines: ErpJournalLine[] = [
          {
            accountId: cogsAcc,
            accountName: ACCOUNT_NAME_MAP[cogsAcc] || 'HPP Bahan Baku F&B',
            divisionCode: '02',
            debit: hppIDR,
            credit: 0,
            memo: `HPP BOM ${req.itemName} x${qty}`,
          },
          {
            accountId: '1-02-01',
            accountName: ACCOUNT_NAME_MAP['1-02-01'],
            divisionCode: '02',
            debit: 0,
            credit: hppIDR,
            memo: `Pemakaian bahan dapur: ${req.itemName} x${qty}`,
          },
        ];
        hppJournalId = `jrn_hpp_${safeKey}`;
        tx.set(doc(db, 'erp_journals', hppJournalId), {
          journalNumber: generateJournalNumber('HPP'),
          journalDate: today,
          sourceType: 'FNB_HPP',
          sourceId: safeKey,
          description: `Auto HPP Restoran: ${req.itemName} x${qty} (UID ${req.nfcUid})`,
          status: 'POSTED',
          totalDebit: hppIDR,
          totalCredit: hppIDR,
          lines: hppLines,
          createdBy: staffName,
          createdAt: serverTimestamp(),
        });
      }
    }

    // 7. Record Idempotent NFC Tap Log
    const logPayload: Omit<NfcTapLogDoc, 'id'> = {
      idempotencyKey: safeKey,
      nfcUid: req.nfcUid,
      ...(req.bookingId ? { bookingId: req.bookingId } : {}),
      divisionCode: req.divisionCode,
      tapMode: req.tapMode,
      itemName: req.itemName,
      amountOrQty: totalChargedIDR > 0 ? totalChargedIDR : qty,
      taxAmount: taxIDR,
      serviceChargeAmount: serviceChargeIDR,
      hppAmount: hppIDR,
      ...(primaryJournalId ? { journalId: primaryJournalId } : {}),
      ...(hppJournalId ? { hppJournalId } : {}),
      staffName,
      tappedAt: new Date().toISOString(),
    };
    tx.set(tapLogRef, logPayload);

    return {
      alreadyProcessed: false,
      tapLogId: safeKey,
      journalId: primaryJournalId,
      hppJournalId,
      totalChargedIDR,
      taxIDR,
      serviceChargeIDR,
      hppIDR,
    };
  });
}

// ============================================================================
// 7. MONTHLY FIXED ASSET DEPRECIATION BATCH (STRAIGHT-LINE)
// ============================================================================

export async function runMonthlyDepreciationBatch(
  assets: FixedAssetDoc[],
  periodMonth: string // YYYY-MM
): Promise<{ processedCount: number; skippedCount: number; totalDepreciationIDR: number }> {
  const activeAssets = assets.filter((a) => a.status === 'ACTIVE');
  let processedCount = 0;
  let skippedCount = 0;
  let totalDepreciationIDR = 0;

  const staffName = auth.currentUser?.displayName || auth.currentUser?.email || 'Accounting';
  const journalDate = `${periodMonth}-28`;

  for (const asset of activeAssets) {
    if (asset.lastDepreciatedMonth === periodMonth) {
      skippedCount += 1;
      continue;
    }

    const calc = calculateMonthlyDepreciation(asset);
    if (calc.nextMonthlyCharge <= 0) {
      skippedCount += 1;
      continue;
    }

    const jrnId = `dep_${asset.id}_${periodMonth.replace(/[^0-9]/g, '')}`;
    const accounts = getDivisionAssetAccounts(asset.divisionCode);
    const depExpAcc = asset.depExpenseAccountId || accounts.depExpenseAccountId;
    const accumAcc = asset.accumDepAccountId || accounts.accumDepAccountId;

    const charge = calc.nextMonthlyCharge;
    const lines: ErpJournalLine[] = [
      {
        accountId: depExpAcc,
        accountName: ACCOUNT_NAME_MAP[depExpAcc] || `Beban Penyusutan Divisi ${asset.divisionCode}`,
        divisionCode: asset.divisionCode,
        debit: charge,
        credit: 0,
        memo: `Penyusutan ${periodMonth}: ${asset.name} (${asset.assetCode})`,
      },
      {
        accountId: accumAcc,
        accountName: ACCOUNT_NAME_MAP[accumAcc] || `Akumulasi Penyusutan Divisi ${asset.divisionCode}`,
        divisionCode: asset.divisionCode,
        debit: 0,
        credit: charge,
        memo: `Akumulasi penyusutan ${periodMonth}: ${asset.name}`,
      },
    ];

    const ran = await runTransaction(db, async (tx) => {
      const assetRef = doc(db, 'fixed_assets', asset.id);
      const jrnRef = doc(db, 'erp_journals', jrnId);
      const [assetSnap, jrnSnap] = await Promise.all([tx.get(assetRef), tx.get(jrnRef)]);
      if (!assetSnap.exists() || jrnSnap.exists()) return false;

      const latest = assetSnap.data() as FixedAssetDoc;
      if (latest.lastDepreciatedMonth === periodMonth) return false;
      const freshCalc = calculateMonthlyDepreciation(latest);
      if (freshCalc.nextMonthlyCharge <= 0) return false;

      const nextAccum = roundMoney(
        Number(latest.accumulatedDepreciation || 0) + freshCalc.nextMonthlyCharge
      );

      tx.set(jrnRef, {
        journalNumber: generateJournalNumber('DEP'),
        journalDate,
        sourceType: 'DEPRECIATION',
        sourceId: asset.id,
        description: `Penyusutan Bulanan (${periodMonth}) — ${latest.name} [Div ${latest.divisionCode}]`,
        status: 'POSTED',
        totalDebit: freshCalc.nextMonthlyCharge,
        totalCredit: freshCalc.nextMonthlyCharge,
        lines,
        createdBy: staffName,
        createdAt: serverTimestamp(),
      });

      tx.update(assetRef, {
        accumulatedDepreciation: nextAccum,
        lastDepreciatedMonth: periodMonth,
        updatedAt: serverTimestamp(),
      });

      return freshCalc.nextMonthlyCharge;
    });

    if (typeof ran === 'number' && ran > 0) {
      processedCount += 1;
      totalDepreciationIDR = roundMoney(totalDepreciationIDR + ran);
    } else {
      skippedCount += 1;
    }
  }

  return { processedCount, skippedCount, totalDepreciationIDR };
}

// ============================================================================
// 8. GUARDED STARTER DATA SEEDERS (EXPLICIT USER ACTION ONLY, <= 10 DOCS EACH)
// ============================================================================

export async function seedDefaultErpChartOfAccounts(): Promise<number> {
  const existing = await getDocs(query(collection(db, 'erp_accounts'), limit(5)));
  if (!existing.empty) return 0;
  const batch = writeBatch(db);
  for (const acc of DEFAULT_ERP_ACCOUNTS) {
    batch.set(doc(db, 'erp_accounts', acc.id), {
      ...acc,
      updatedAt: serverTimestamp(),
    });
  }
  await batch.commit();
  return DEFAULT_ERP_ACCOUNTS.length;
}

export async function seedStarterRestaurantCatalog(): Promise<{ ingredients: number; menus: number }> {
  const [ingSnap, menuSnap] = await Promise.all([
    getDocs(query(collection(db, 'ingredients'), limit(3))),
    getDocs(query(collection(db, 'restaurant_menus'), limit(3))),
  ]);

  let ingAdded = 0;
  let menuAdded = 0;
  const batch = writeBatch(db);

  if (ingSnap.empty) {
    const starterIngredients: Omit<IngredientDoc, 'updatedAt'>[] = [
      { id: 'ing_rice', sku: 'ING-001', name: 'Beras Putih Premium', unit: 'gram', stockQty: 25000, minStockQty: 5000, avgUnitCost: 16, inventoryAccountId: '1-02-01' },
      { id: 'ing_chicken', sku: 'ING-002', name: 'Ayam Fillet Dada', unit: 'gram', stockQty: 15000, minStockQty: 3000, avgUnitCost: 65, inventoryAccountId: '1-02-01' },
      { id: 'ing_tuna', sku: 'ING-003', name: 'Ikan Tuna Segar Penida', unit: 'gram', stockQty: 12000, minStockQty: 2500, avgUnitCost: 95, inventoryAccountId: '1-02-01' },
      { id: 'ing_veggie', sku: 'ING-004', name: 'Sayuran Segar & Lalapan', unit: 'gram', stockQty: 10000, minStockQty: 2000, avgUnitCost: 22, inventoryAccountId: '1-02-01' },
      { id: 'ing_spice', sku: 'ING-005', name: 'Bumbu Bali & Minyak Goreng', unit: 'ml', stockQty: 8000, minStockQty: 1500, avgUnitCost: 35, inventoryAccountId: '1-02-01' },
      { id: 'ing_coconut', sku: 'ING-006', name: 'Kelapa Muda Utuh', unit: 'pcs', stockQty: 120, minStockQty: 25, avgUnitCost: 12000, inventoryAccountId: '1-02-01' },
    ];
    for (const ing of starterIngredients) {
      batch.set(doc(db, 'ingredients', ing.id), { ...ing, updatedAt: serverTimestamp() });
      ingAdded += 1;
    }
  }

  if (menuSnap.empty) {
    const starterMenus: Omit<RestaurantMenuDoc, 'updatedAt'>[] = [
      {
        id: 'menu_buffet_lunch',
        code: 'RES-BUF-01',
        name: 'Caspla Beach Club Buffet Lunch',
        menuType: 'BUFFET',
        price: 125000,
        taxRatePct: 0,
        serviceChargePct: 0,
        revenueAccountId: '4-02-01',
        taxAccountId: '2-02-01',
        cogsAccountId: '5-02-01',
        isActive: true,
        recipes: [
          { ingredientId: 'ing_rice', ingredientName: 'Beras Putih Premium', unit: 'gram', qtyPerServing: 200 },
          { ingredientId: 'ing_chicken', ingredientName: 'Ayam Fillet Dada', unit: 'gram', qtyPerServing: 180 },
          { ingredientId: 'ing_veggie', ingredientName: 'Sayuran Segar & Lalapan', unit: 'gram', qtyPerServing: 120 },
          { ingredientId: 'ing_spice', ingredientName: 'Bumbu Bali & Minyak Goreng', unit: 'ml', qtyPerServing: 60 },
        ],
      },
      {
        id: 'menu_grilled_tuna',
        code: 'RES-ALC-01',
        name: 'Grilled Penida Tuna Steak (A la Carte)',
        menuType: 'ALA_CARTE',
        price: 145000,
        taxRatePct: 10,
        serviceChargePct: 5,
        revenueAccountId: '4-02-01',
        taxAccountId: '2-02-01',
        cogsAccountId: '5-02-01',
        isActive: true,
        recipes: [
          { ingredientId: 'ing_tuna', ingredientName: 'Ikan Tuna Segar Penida', unit: 'gram', qtyPerServing: 250 },
          { ingredientId: 'ing_rice', ingredientName: 'Beras Putih Premium', unit: 'gram', qtyPerServing: 180 },
          { ingredientId: 'ing_veggie', ingredientName: 'Sayuran Segar & Lalapan', unit: 'gram', qtyPerServing: 100 },
          { ingredientId: 'ing_spice', ingredientName: 'Bumbu Bali & Minyak Goreng', unit: 'ml', qtyPerServing: 50 },
        ],
      },
      {
        id: 'menu_fresh_coconut',
        code: 'RES-ALC-02',
        name: 'Fresh Young Coconut (A la Carte)',
        menuType: 'ALA_CARTE',
        price: 45000,
        taxRatePct: 10,
        serviceChargePct: 5,
        revenueAccountId: '4-02-01',
        taxAccountId: '2-02-01',
        cogsAccountId: '5-02-01',
        isActive: true,
        recipes: [
          { ingredientId: 'ing_coconut', ingredientName: 'Kelapa Muda Utuh', unit: 'pcs', qtyPerServing: 1 },
        ],
      },
    ];
    for (const m of starterMenus) {
      batch.set(doc(db, 'restaurant_menus', m.id), { ...m, updatedAt: serverTimestamp() });
      menuAdded += 1;
    }
  }

  if (ingAdded > 0 || menuAdded > 0) {
    await batch.commit();
  }
  return { ingredients: ingAdded, menus: menuAdded };
}

export async function seedStarterFixedAssets(): Promise<number> {
  const snap = await getDocs(query(collection(db, 'fixed_assets'), limit(3)));
  if (!snap.empty) return 0;

  const starter: Omit<FixedAssetDoc, 'createdAt' | 'updatedAt'>[] = [
    {
      id: 'ast_boat_01',
      assetCode: 'AST-01-001',
      name: 'Fastboat Caspla 01 (Engine & Hull)',
      divisionCode: '01',
      acquisitionDate: '2025-01-15',
      acquisitionCost: 1800000000,
      salvageValue: 300000000,
      usefulLifeMonths: 120,
      accumulatedDepreciation: 0,
      assetAccountId: '1-01-10',
      accumDepAccountId: '1-01-19',
      depExpenseAccountId: '6-01-01',
      status: 'ACTIVE',
      notes: 'Armada utama rute Sanur – Nusa Penida',
    },
    {
      id: 'ast_resto_01',
      assetCode: 'AST-02-001',
      name: 'Kitchen Combi Oven & Chiller Set',
      divisionCode: '02',
      acquisitionDate: '2025-03-01',
      acquisitionCost: 180000000,
      salvageValue: 18000000,
      usefulLifeMonths: 60,
      accumulatedDepreciation: 0,
      assetAccountId: '1-02-10',
      accumDepAccountId: '1-02-19',
      depExpenseAccountId: '6-02-01',
      status: 'ACTIVE',
      notes: 'Peralatan dapur utama Beach Club Restoran',
    },
    {
      id: 'ast_ws_01',
      assetCode: 'AST-03-001',
      name: 'Jet Ski Yamaha VX & Snorkel Fleet (30 Set)',
      divisionCode: '03',
      acquisitionDate: '2025-04-10',
      acquisitionCost: 320000000,
      salvageValue: 40000000,
      usefulLifeMonths: 48,
      accumulatedDepreciation: 0,
      assetAccountId: '1-03-10',
      accumDepAccountId: '1-03-19',
      depExpenseAccountId: '6-03-01',
      status: 'ACTIVE',
      notes: 'Unit watersport & perlengkapan snorkeling',
    },
    {
      id: 'ast_tour_01',
      assetCode: 'AST-04-001',
      name: 'Toyota HiAce Commuter Nusa Penida',
      divisionCode: '04',
      acquisitionDate: '2025-02-01',
      acquisitionCost: 560000000,
      salvageValue: 120000000,
      usefulLifeMonths: 72,
      accumulatedDepreciation: 0,
      assetAccountId: '1-04-10',
      accumDepAccountId: '1-04-19',
      depExpenseAccountId: '6-04-01',
      status: 'ACTIVE',
      notes: 'Armada darat paket tour Nusa Penida',
    },
  ];

  const batch = writeBatch(db);
  for (const a of starter) {
    batch.set(doc(db, 'fixed_assets', a.id), {
      ...a,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }
  await batch.commit();
  return starter.length;
}

export async function seedStarterProductBundles(): Promise<number> {
  const snap = await getDocs(query(collection(db, 'product_bundles'), limit(3)));
  if (!snap.empty) return 0;

  const starter: Omit<ProductBundleDoc, 'updatedAt'>[] = [
    {
      id: 'bnd_penida_d1',
      sku: 'PKG-D1',
      name: 'Package D1: Nusa Penida Snorkeling + Buffet Lunch',
      publishedPrice: 950000,
      netAgentPrice: 760000,
      isActive: true,
      allocations: [
        { id: 'alloc_boat_go', label: 'Boarding Pass Bali – Nusa Penida', divisionCode: '01', entitlementType: 'BOAT', entitlementQty: 1, allocatedRevenue: 200000 },
        { id: 'alloc_boat_ret', label: 'Boarding Pass Nusa Penida – Bali', divisionCode: '01', entitlementType: 'BOAT', entitlementQty: 1, allocatedRevenue: 200000 },
        { id: 'alloc_buffet', label: 'Buffet Lunch Beach Club', divisionCode: '02', entitlementType: 'BUFFET', entitlementQty: 1, allocatedRevenue: 150000, restaurantMenuId: 'menu_buffet_lunch' },
        { id: 'alloc_snorkel', label: 'Snorkeling with Equipment', divisionCode: '03', entitlementType: 'WATERSPORT', entitlementQty: 1, allocatedRevenue: 250000 },
        { id: 'alloc_tour', label: 'West Penida Land Tour Transfer', divisionCode: '04', entitlementType: 'TOUR', entitlementQty: 1, allocatedRevenue: 150000 },
      ],
    },
    {
      id: 'bnd_ws_combo',
      sku: 'PKG-WS2',
      name: 'Watersport Explorer + Beach Club Lunch',
      publishedPrice: 680000,
      netAgentPrice: 540000,
      isActive: true,
      allocations: [
        { id: 'alloc_ws_1', label: 'Banana Boat + Snorkeling Session', divisionCode: '03', entitlementType: 'WATERSPORT', entitlementQty: 1, allocatedRevenue: 530000 },
        { id: 'alloc_ws_buffet', label: 'Buffet Lunch Beach Club', divisionCode: '02', entitlementType: 'BUFFET', entitlementQty: 1, allocatedRevenue: 150000, restaurantMenuId: 'menu_buffet_lunch' },
      ],
    },
  ];

  const batch = writeBatch(db);
  for (const b of starter) {
    batch.set(doc(db, 'product_bundles', b.id), { ...b, updatedAt: serverTimestamp() });
  }
  await batch.commit();
  return starter.length;
}

// Re-export query helper for external modules
export { where };
