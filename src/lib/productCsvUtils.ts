import {
  CATEGORY_MODULE_BY_KEY,
  CategoryModuleKey,
  CategoryPackageInclusion,
  computeProductCommission,
  CounterCategoryKey,
  ItemIconKey,
  resolveEntitlementCategoryKey,
  resolveItemIconKey,
} from './categoryModules';
import { NFC_COIN_VALUE_IDR } from '../components/Admin/nfcHubHelpers';
import { BUILTIN_REICON_PRESETS } from './reiconUtils';
import { idrToCoinsCanonical, toIntegerIDR } from './pricingEngine';

export interface ParsedProductCsvRow {
  rowNumber: number;
  categoryKey: CategoryModuleKey;
  sku: string;
  name: string;
  description: string;
  publishedPrice: number;
  netAgentPrice: number;
  commissionRatePct: number;
  pointPrice: number;
  unitLabel: string;
  scheduleSlot: string;
  capacity: number;
  redeemLabel: string;
  iconKey: ItemIconKey;
  reiconName: string;
  customIconSvg: string;
  isPackage: boolean;
  includedItems: CategoryPackageInclusion[];
  isActive: boolean;
}

export interface ProductCsvParseResult {
  rows: ParsedProductCsvRow[];
  hasCategoryColumn: boolean;
  errors: Array<{ rowNumber: number; message: string }>;
}

const STANDARD_HEADERS = [
  'sku',
  'name',
  'description',
  'published_price_idr',
  'net_agent_price_idr',
  'commission_pct',
  'point_price',
  'unit_label',
  'schedule_slot',
  'capacity',
  'band_label',
  'icon',
  'active',
];

const PACKAGE_HEADERS = [
  'sku',
  'name',
  'description',
  'published_price_idr',
  'net_agent_price_idr',
  'commission_pct',
  'point_price',
  'unit_label',
  'schedule_slot',
  'capacity',
  'band_label',
  'included_items',
  'active',
];

const MASTER_ALL_HEADERS = [
  'category',
  'sku',
  'name',
  'description',
  'published_price_idr',
  'net_agent_price_idr',
  'commission_pct',
  'point_price',
  'unit_label',
  'schedule_slot',
  'capacity',
  'band_label',
  'icon',
  'included_items',
  'active',
];

const CATEGORY_TEMPLATE_SAMPLES: Record<CategoryModuleKey, string[][]> = {
  package: [
    [
      'PKG-WEST01',
      'West Nusa Penida Day Package',
      'Return fastboat, West Penida land tour, and beachfront buffet lunch',
      '850000',
      '680000',
      '20',
      '850',
      'per package',
      '07:30 - 17:00',
      '40',
      'West Penida Package',
      'boat:Fastboat Bali - Nusa Penida | tour:West Penida Land Tour | fnb:Beachfront Buffet Lunch | boat:Fastboat Nusa Penida - Bali',
      'true',
    ],
    [
      'PKG-SNRK02',
      'Penida Snorkeling & Island Combo',
      'Return fastboat, 3-spot snorkeling session, and tropical lunch set',
      '950000',
      '760000',
      '20',
      '950',
      'per package',
      '07:30 - 16:30',
      '30',
      'Snorkel Combo',
      'boat:Fastboat Bali - Nusa Penida | watersport:3-Spot Snorkeling | fnb:Tropical Lunch Set | boat:Fastboat Nusa Penida - Bali',
      'true',
    ],
  ],
  tour: [
    [
      'TOUR-WEST1',
      'West Nusa Penida Land Tour',
      'Private AC car with driver to Kelingking, Broken Beach, and Angel Billabong',
      '550000',
      '440000',
      '20',
      '550',
      'per person',
      '08:30 - 16:00',
      '40',
      'West Penida Tour',
      'tour',
      'true',
    ],
    [
      'TOUR-EAST1',
      'East Nusa Penida Land Tour',
      'Private AC car with driver to Diamond Beach, Atuh Beach, and Tree House',
      '600000',
      '480000',
      '20',
      '600',
      'per person',
      '08:30 - 16:30',
      '30',
      'East Penida Tour',
      'car',
      'true',
    ],
  ],
  boat: [
    [
      'BOAT-RTN01',
      'Fastboat Sanur - Nusa Penida Return',
      'Round-trip express fastboat ticket including harbor boarding pass',
      '350000',
      '280000',
      '20',
      '350',
      'per trip',
      '07:30 / 16:30',
      '80',
      'Fastboat Return',
      'boat',
      'true',
    ],
    [
      'BOAT-ONE02',
      'Fastboat Sanur - Nusa Penida One Way',
      'Single-way express fastboat crossing from Sanur Harbor',
      '200000',
      '160000',
      '20',
      '200',
      'per trip',
      '08:00 / 10:30',
      '80',
      'Fastboat One Way',
      'boat',
      'true',
    ],
  ],
  watersport: [
    [
      'WSP-SNRK01',
      '3-Spot Snorkeling Adventure',
      'Boat & snorkel gear to Crystal Bay, Gamat Bay, and Wall Point',
      '350000',
      '280000',
      '20',
      '350',
      'per session',
      '09:00 - 15:00',
      '25',
      '3-Spot Snorkeling',
      'snorkel',
      'true',
    ],
    [
      'WSP-BANA02',
      'Banana Boat Ride 15 Minutes',
      'Guided 15-minute banana boat fun ride with life vest and safety boat',
      '200000',
      '160000',
      '20',
      '200',
      'per session',
      '09:00 - 16:00',
      '20',
      'Banana Boat 15 Min',
      'watersport',
      'true',
    ],
    [
      'WSP-JSKI03',
      'Jetski Ride 15 Minutes',
      'Guided 15-minute jetski session with life vest and safety briefing',
      '450000',
      '360000',
      '20',
      '450',
      'per session',
      '09:00 - 16:00',
      '15',
      'Jetski 15 Min',
      'jetski',
      'true',
    ],
  ],
  fnb: [
    [
      'FNB-LUNCH1',
      'Beachfront Indonesian Buffet Lunch',
      'All-you-can-eat Indonesian lunch buffet with mineral water and tropical fruit',
      '150000',
      '120000',
      '20',
      '150',
      'per serving',
      '11:30 - 15:00',
      '100',
      'Buffet Lunch',
      'food',
      'true',
    ],
    [
      'FNB-COCO02',
      'Fresh Young Coconut',
      'Chilled whole Bali young coconut served fresh at the beach club',
      '45000',
      '35000',
      '22.2',
      '45',
      'per serving',
      '08:00 - 18:00',
      '200',
      'Young Coconut',
      'drink',
      'true',
    ],
  ],
};

function escapeCsvCell(value: string): string {
  const s = String(value ?? '');
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function buildProductCsvTemplate(categoryKey: CategoryModuleKey): string {
  const headers = categoryKey === 'package' ? PACKAGE_HEADERS : STANDARD_HEADERS;
  const rows = CATEGORY_TEMPLATE_SAMPLES[categoryKey] || [];
  const lines = [
    headers.map(escapeCsvCell).join(','),
    ...rows.map((row) => row.map(escapeCsvCell).join(',')),
  ];
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

export function buildAllCategoriesProductCsvTemplate(): string {
  const orderedCategories: CategoryModuleKey[] = [
    'tour',
    'boat',
    'watersport',
    'fnb',
    'package',
  ];
  const rows: string[][] = [];
  for (const catKey of orderedCategories) {
    const samples = CATEGORY_TEMPLATE_SAMPLES[catKey] || [];
    for (const s of samples) {
      if (catKey === 'package') {
        // [sku,name,desc,pub,net,comm,pts,unit,slot,cap,band,included_items,active]
        rows.push([
          catKey,
          s[0],
          s[1],
          s[2],
          s[3],
          s[4],
          s[5],
          s[6],
          s[7],
          s[8],
          s[9],
          s[10],
          'package',
          s[11],
          s[12],
        ]);
      } else {
        // [sku,name,desc,pub,net,comm,pts,unit,slot,cap,band,icon,active]
        rows.push([
          catKey,
          s[0],
          s[1],
          s[2],
          s[3],
          s[4],
          s[5],
          s[6],
          s[7],
          s[8],
          s[9],
          s[10],
          s[11],
          '',
          s[12],
        ]);
      }
    }
  }
  const lines = [
    MASTER_ALL_HEADERS.map(escapeCsvCell).join(','),
    ...rows.map((row) => row.map(escapeCsvCell).join(',')),
  ];
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

export function downloadAllCategoriesProductCsvTemplate(): void {
  const csv = buildAllCategoriesProductCsvTemplate();
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'caspla-product-importer-template.csv';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadProductCsvTemplate(categoryKey: CategoryModuleKey): void {
  const csv = buildProductCsvTemplate(categoryKey);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `caspla-${categoryKey}-products-template.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** RFC-4180 compliant CSV parser supporting quoted commas, escaped quotes, and CRLF/LF */
function parseCsvMatrix(rawText: string): string[][] {
  const text = rawText.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(field.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      field = '';
      i += 1;
    } else if (ch === '\n' || ch === '\r') {
      row.push(field.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  row.push(field.trim());
  if (row.some((c) => c.length > 0)) rows.push(row);
  return rows;
}

function normalizeHeader(h: string): string {
  return String(h || '')
    .trim()
    .toLowerCase()
    .replace(/[\s\-/]+/g, '_')
    .replace(/[^a-z0-9_]/g, '');
}

function pickCell(record: Record<string, string>, aliases: string[]): string {
  for (const key of aliases) {
    if (record[key] !== undefined && record[key] !== '') {
      return record[key];
    }
  }
  return '';
}

function parseNumberCell(raw: string, fallback = 0): number {
  const cleaned = String(raw || '')
    .replace(/rp\.?/gi, '')
    .replace(/\s+/g, '')
    .replace(/,/g, '');
  if (!cleaned) return fallback;
  const num = Number(cleaned);
  return Number.isFinite(num) ? Math.max(0, num) : fallback;
}

function parseBoolCell(raw: string, fallback = true): boolean {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return fallback;
  if (['false', '0', 'no', 'inactive', 'off'].includes(s)) return false;
  if (['true', '1', 'yes', 'active', 'on'].includes(s)) return true;
  return fallback;
}

function getDefaultIconPreset(categoryKey: CategoryModuleKey) {
  const preset =
    BUILTIN_REICON_PRESETS.find((p) => p.category === categoryKey) || BUILTIN_REICON_PRESETS[0];
  return { reiconName: preset.name, svg: preset.svg };
}

function parsePackageInclusionsCell(raw: string): CategoryPackageInclusion[] {
  const parts = String(raw || '')
    .split(/[|;]+/)
    .map((p) => p.trim())
    .filter(Boolean);

  return parts.map((part) => {
    let explicitCat: CounterCategoryKey | null = null;
    let label = part;

    const colonIdx = part.indexOf(':');
    if (colonIdx > 0 && colonIdx < 16) {
      const prefix = part.slice(0, colonIdx).trim().toLowerCase();
      const rest = part.slice(colonIdx + 1).trim();
      if (rest) {
        if (prefix === 'boat' || prefix === 'fastboat' || prefix === 'transport') {
          explicitCat = 'boat';
          label = rest;
        } else if (prefix === 'watersport' || prefix === 'snorkel' || prefix === 'jetski') {
          explicitCat = 'watersport';
          label = rest;
        } else if (prefix === 'fnb' || prefix === 'meal' || prefix === 'food' || prefix === 'restaurant') {
          explicitCat = 'fnb';
          label = rest;
        } else if (prefix === 'tour' || prefix === 'excursion' || prefix === 'activity') {
          explicitCat = 'tour';
          label = rest;
        }
      }
    }

    const categoryKey: CounterCategoryKey =
      explicitCat || resolveEntitlementCategoryKey({ name: label });
    const catMeta = CATEGORY_MODULE_BY_KEY[categoryKey];
    const preset = getDefaultIconPreset(categoryKey);

    return {
      label,
      categoryKey,
      divisionCode: catMeta.divisionCode,
      allocatedRevenue: 0,
      iconKey: resolveItemIconKey(undefined, label, categoryKey),
      reiconName: preset.reiconName,
      iconWeight: 'Outline',
      customIconSvg: preset.svg,
    };
  });
}

function resolveCsvCategoryKey(
  raw: string,
  fallback: CategoryModuleKey
): CategoryModuleKey {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return fallback;
  if (s === 'package' || s === 'packages' || s === 'combo' || s === 'bundle' || s === 'pkg') {
    return 'package';
  }
  if (s === 'tour' || s === 'tours' || s === 'excursion' || s === 'activity') {
    return 'tour';
  }
  if (s === 'boat' || s === 'fastboat' || s === 'fast_boat' || s === 'ferry' || s === 'transport') {
    return 'boat';
  }
  if (
    s === 'watersport' ||
    s === 'watersports' ||
    s === 'water_sport' ||
    s === 'snorkel' ||
    s === 'snorkeling' ||
    s === 'jetski' ||
    s === 'banana' ||
    s === 'banana_boat'
  ) {
    return 'watersport';
  }
  if (
    s === 'fnb' ||
    s === 'f&b' ||
    s === 'food' ||
    s === 'meal' ||
    s === 'meals' ||
    s === 'drink' ||
    s === 'restaurant' ||
    s === 'beach_club'
  ) {
    return 'fnb';
  }
  return fallback;
}

export function parseProductCsv(
  csvText: string,
  defaultCategoryKey: CategoryModuleKey
): ProductCsvParseResult {
  const matrix = parseCsvMatrix(csvText);
  if (matrix.length < 2) {
    return {
      rows: [],
      hasCategoryColumn: false,
      errors: [{ rowNumber: 1, message: 'CSV must contain a header row and at least one product row.' }],
    };
  }

  const headers = matrix[0].map(normalizeHeader);
  const hasCategoryColumn = headers.some((h) =>
    ['category', 'category_key', 'division', 'module', 'type'].includes(h)
  );

  const rows: ParsedProductCsvRow[] = [];
  const errors: Array<{ rowNumber: number; message: string }> = [];

  for (let idx = 1; idx < matrix.length; idx += 1) {
    const rawCells = matrix[idx];
    const rowNumber = idx + 1;
    const record: Record<string, string> = {};
    headers.forEach((h, colIdx) => {
      if (h) record[h] = rawCells[colIdx] ?? '';
    });

    const sku = pickCell(record, ['sku', 'product_sku', 'code', 'product_code']).toUpperCase();
    const name = pickCell(record, ['name', 'product_name', 'title', 'package_name']);

    if (!sku && !name) continue;
    if (!sku || !name) {
      errors.push({
        rowNumber,
        message: `Row ${rowNumber}: Both "sku" and "name" are required.`,
      });
      continue;
    }

    const rowCatRaw = pickCell(record, ['category', 'category_key', 'division', 'module', 'type']);
    const categoryKey = rowCatRaw
      ? resolveCsvCategoryKey(rowCatRaw, defaultCategoryKey)
      : defaultCategoryKey;
    const meta = CATEGORY_MODULE_BY_KEY[categoryKey];
    const isPackage = categoryKey === 'package';
    const defaultPreset = getDefaultIconPreset(categoryKey);

    const description = pickCell(record, ['description', 'subtitle', 'details', 'notes']);
    const publishedPrice = toIntegerIDR(
      pickCell(record, ['published_price_idr', 'published_price', 'published_rate', 'price', 'rate'])
    );
    const rawNet = pickCell(record, [
      'net_agent_price_idr',
      'net_agent_price',
      'agent_price',
      'agent_rate',
      'net_price',
    ]);
    const rawComm = pickCell(record, ['commission_pct', 'commission', 'commission_rate_pct']);
    const parsedComm = rawComm ? Math.max(0, Math.min(100, parseNumberCell(rawComm, 0))) : null;

    const netAgentPrice = rawNet
      ? toIntegerIDR(parseNumberCell(rawNet, publishedPrice))
      : parsedComm !== null
      ? Math.round(publishedPrice * (1 - parsedComm / 100))
      : publishedPrice;

    const commissionRatePct =
      parsedComm !== null
        ? parsedComm
        : computeProductCommission(publishedPrice, netAgentPrice).pct;

    const rawPoints = pickCell(record, ['point_price', 'points', 'band_points']);
    const pointPrice = rawPoints
      ? Math.round(parseNumberCell(rawPoints, 0))
      : idrToCoinsCanonical(publishedPrice);

    const unitLabel =
      pickCell(record, ['unit_label', 'unit']) || meta.defaultUnit;
    const scheduleSlot = pickCell(record, ['schedule_slot', 'schedule', 'time_slot']);
    const capacity = Math.round(parseNumberCell(pickCell(record, ['capacity', 'max_capacity', 'quota']), 40));
    const redeemLabel =
      pickCell(record, ['band_label', 'redeem_label', 'wristband_label']) || name;
    const iconRaw = pickCell(record, ['icon', 'icon_key']);
    const iconKey = resolveItemIconKey(iconRaw, name, categoryKey);
    const isActive = parseBoolCell(pickCell(record, ['active', 'is_active', 'status']), true);

    const includedItemsRaw = pickCell(record, [
      'included_items',
      'inclusions',
      'package_items',
      'items',
    ]);
    const includedItems = isPackage ? parsePackageInclusionsCell(includedItemsRaw) : [];

    if (isPackage && includedItems.length === 0) {
      errors.push({
        rowNumber,
        message: `Row ${rowNumber} (${sku}): Package rows must include at least one item in "included_items" (separated by |).`,
      });
      continue;
    }

    rows.push({
      rowNumber,
      categoryKey,
      sku,
      name,
      description,
      publishedPrice,
      netAgentPrice,
      commissionRatePct,
      pointPrice,
      unitLabel,
      scheduleSlot,
      capacity,
      redeemLabel,
      iconKey,
      reiconName: defaultPreset.reiconName,
      customIconSvg: defaultPreset.svg,
      isPackage,
      includedItems,
      isActive,
    });
  }

  if (rows.length === 0 && errors.length === 0) {
    errors.push({ rowNumber: 2, message: 'No product rows found in the CSV file.' });
  }

  return { rows, hasCategoryColumn, errors };
}
