import { DivisionCode } from './erpBlueprintEngine';
import { RedeemCheckpointCategory, UserRole } from '../types';

export type CategoryModuleKey = 'package' | 'tour' | 'boat' | 'watersport' | 'fnb';
export type CounterCategoryKey = 'tour' | 'boat' | 'watersport' | 'fnb';

export type CategoryMenuId =
  | 'module-package'
  | 'module-tour'
  | 'module-boat'
  | 'module-watersport'
  | 'module-fnb';

export type CategoryStaffRole =
  | 'tour_staff'
  | 'boat_staff'
  | 'watersport_staff'
  | 'fnb_staff';

export type ItemIconKey =
  | 'package'
  | 'tour'
  | 'car'
  | 'jetski'
  | 'snorkel'
  | 'watersport'
  | 'boat'
  | 'food'
  | 'drink';

export interface CategoryPackageInclusion {
  label: string;
  categoryKey: CounterCategoryKey;
  divisionCode: DivisionCode;
  allocatedRevenue: number;
  iconKey?: ItemIconKey;
  reiconName?: string;
  iconWeight?: 'Outline' | 'Filled';
  customIconSvg?: string;
  sourceProductId?: string;
}

export interface CategoryProductDoc {
  id: string;
  categoryKey: CategoryModuleKey;
  divisionCode: DivisionCode;
  sku: string;
  name: string;
  description?: string;
  subtitle?: string;
  unitLabel: string;
  publishedPrice: number;
  netAgentPrice: number;
  commissionRatePct?: number;
  pointPrice: number;
  capacity?: number;
  scheduleSlot?: string;
  redeemLabel: string;
  iconKey?: ItemIconKey;
  reiconName?: string;
  iconWeight?: 'Outline' | 'Filled';
  customIconSvg?: string;
  isPackage?: boolean;
  includedItems?: CategoryPackageInclusion[];
  isActive: boolean;
  createdAt?: any;
  updatedAt?: any;
}

export function computeProductCommission(
  publishedPrice: number,
  netAgentPrice: number,
  explicitPct?: number
): { pct: number; amountIdr: number } {
  const pub = Math.max(0, Number(publishedPrice || 0));
  const net = Math.max(0, Number(netAgentPrice || 0));
  if (typeof explicitPct === 'number' && Number.isFinite(explicitPct) && explicitPct >= 0) {
    const pct = Math.round(explicitPct * 10) / 10;
    const amountIdr = Math.round((pub * pct) / 100);
    return { pct, amountIdr };
  }
  const amountIdr = Math.max(0, pub - net);
  const pct = pub > 0 ? Math.round((amountIdr / pub) * 1000) / 10 : 0;
  return { pct, amountIdr };
}

export interface CategoryModuleDefinition {
  key: CategoryModuleKey;
  menuId: CategoryMenuId;
  role: CategoryStaffRole;
  roleLabel: string;
  label: string;
  fullTitle: string;
  counterLabel: string;
  divisionCode: DivisionCode;
  divisionLabel: string;
  checkpointCategory: RedeemCheckpointCategory;
  defaultIconKey: ItemIconKey;
  defaultReiconName: string;
  defaultUnit: string;
  description: string;
  entitlementKeywords: string[];
  accentBadgeClass: string;
}

export const CATEGORY_MODULES: CategoryModuleDefinition[] = [
  {
    key: 'package',
    menuId: 'module-package',
    role: 'tour_staff',
    roleLabel: 'Tour Staff',
    label: 'Package',
    fullTitle: 'Products · Package',
    counterLabel: 'Tour Counter',
    divisionCode: '04',
    divisionLabel: 'Div 04 · Multi-Category Packages',
    checkpointCategory: 'Activity',
    defaultIconKey: 'package',
    defaultReiconName: 'Box',
    defaultUnit: 'per package',
    description:
      'Build multi-category packages by picking products from Tour, Boat, Watersport & F&B or adding items manually.',
    entitlementKeywords: ['package', 'bundle', 'combo'],
    accentBadgeClass: 'bg-emerald-50 text-emerald-800 border border-emerald-200',
  },
  {
    key: 'tour',
    menuId: 'module-tour',
    role: 'tour_staff',
    roleLabel: 'Tour Staff',
    label: 'Tour',
    fullTitle: 'Products · Tour',
    counterLabel: 'Tour Counter',
    divisionCode: '04',
    divisionLabel: 'Div 04 · Tour & Excursions',
    checkpointCategory: 'Activity',
    defaultIconKey: 'tour',
    defaultReiconName: 'Compass',
    defaultUnit: 'per person',
    description: 'Create and manage island tours, land excursions, and private driver products.',
    entitlementKeywords: [
      'tour',
      'excursion',
      'kelingking',
      'east nusa penida',
      'west nusa penida',
      'east penida',
      'west penida',
      'diamond beach',
      'broken beach',
      'angel',
      'ubud',
      'sightseeing',
      'car',
      'driver',
      'guide',
    ],
    accentBadgeClass: 'bg-violet-50 text-violet-800 border border-violet-200',
  },
  {
    key: 'boat',
    menuId: 'module-boat',
    role: 'boat_staff',
    roleLabel: 'Boat Staff',
    label: 'Boat',
    fullTitle: 'Products · Boat',
    counterLabel: 'Boat Counter',
    divisionCode: '01',
    divisionLabel: 'Div 01 · Boat & Fastboat',
    checkpointCategory: 'Transport',
    defaultIconKey: 'boat',
    defaultReiconName: 'Ship',
    defaultUnit: 'per trip',
    description: 'Create and manage boat tickets, harbor transfers, and private charters.',
    entitlementKeywords: [
      'boat',
      'fastboat',
      'boarding',
      'ferry',
      'sanur',
      'harbor',
      'harbour',
      'charter',
      'transfer',
      'transport',
      'return boat',
    ],
    accentBadgeClass: 'bg-sky-50 text-sky-800 border border-sky-200',
  },
  {
    key: 'watersport',
    menuId: 'module-watersport',
    role: 'watersport_staff',
    roleLabel: 'Watersport Staff',
    label: 'Watersport',
    fullTitle: 'Products · Watersport',
    counterLabel: 'Watersport Counter',
    divisionCode: '03',
    divisionLabel: 'Div 03 · Watersport',
    checkpointCategory: 'Activity',
    defaultIconKey: 'jetski',
    defaultReiconName: 'Jetski',
    defaultUnit: 'per session',
    description: 'Create and manage Watersport activities (Jetski, Snorkeling, Banana Boat).',
    entitlementKeywords: [
      'jetski',
      'jet ski',
      'snorkel',
      'watersport',
      'water sport',
      'banana',
      'parasail',
      'diving',
      'dive',
      'kayak',
      'canoe',
      'seawalker',
      'donut',
      'doughnut',
      'rolling',
      'flyfish',
      'fly fish',
      'flying fish',
      'sofa boat',
      'tube boat',
      'glass bottom',
      'wakeboard',
      'equipment',
      'manta',
    ],
    accentBadgeClass: 'bg-teal-50 text-teal-800 border border-teal-200',
  },
  {
    key: 'fnb',
    menuId: 'module-fnb',
    role: 'fnb_staff',
    roleLabel: 'F&B Staff',
    label: 'F&B',
    fullTitle: 'Products · F&B',
    counterLabel: 'F&B Counter',
    divisionCode: '02',
    divisionLabel: 'Div 02 · Restaurant F&B',
    checkpointCategory: 'Meal',
    defaultIconKey: 'food',
    defaultReiconName: 'FoodTray',
    defaultUnit: 'per serving',
    description: 'Create and manage F&B buffet packages, lunch sets, and beverage menus.',
    entitlementKeywords: [
      'lunch',
      'buffet',
      'meal',
      'dinner',
      'breakfast',
      'food',
      'drink',
      'beverage',
      'resto',
      'restaurant',
      'f&b',
      'coffee',
      'coconut',
      'juice',
      'beer',
      'bar',
      'platter',
    ],
    accentBadgeClass: 'bg-amber-50 text-amber-800 border border-amber-200',
  },
];

/** The 4 physical operational divisions used for counter redemption & POS filtering */
export const COUNTER_CATEGORY_MODULES: CategoryModuleDefinition[] = CATEGORY_MODULES.filter(
  (m): m is CategoryModuleDefinition & { key: CounterCategoryKey } => m.key !== 'package'
);

export const CATEGORY_MODULE_BY_KEY: Record<CategoryModuleKey, CategoryModuleDefinition> = {
  package: CATEGORY_MODULES[0],
  tour: CATEGORY_MODULES[1],
  boat: CATEGORY_MODULES[2],
  watersport: CATEGORY_MODULES[3],
  fnb: CATEGORY_MODULES[4],
};

export const CATEGORY_MODULE_BY_MENU_ID: Record<CategoryMenuId, CategoryModuleDefinition> = {
  'module-package': CATEGORY_MODULES[0],
  'module-tour': CATEGORY_MODULES[1],
  'module-boat': CATEGORY_MODULES[2],
  'module-watersport': CATEGORY_MODULES[3],
  'module-fnb': CATEGORY_MODULES[4],
};

export const CATEGORY_MODULE_BY_ROLE: Partial<Record<UserRole, CategoryModuleDefinition>> = {
  tour_staff: CATEGORY_MODULES[1],
  boat_staff: CATEGORY_MODULES[2],
  watersport_staff: CATEGORY_MODULES[3],
  fnb_staff: CATEGORY_MODULES[4],
};

export function isCategoryMenuId(menuId: string): menuId is CategoryMenuId {
  return (
    menuId === 'module-package' ||
    menuId === 'module-tour' ||
    menuId === 'module-boat' ||
    menuId === 'module-watersport' ||
    menuId === 'module-fnb'
  );
}

export function resolveCategoryMenuKey(menuId: string): CategoryModuleKey | null {
  if (menuId === 'module-package') return 'package';
  if (menuId === 'module-tour') return 'tour';
  if (menuId === 'module-boat') return 'boat';
  if (menuId === 'module-watersport') return 'watersport';
  if (menuId === 'module-fnb') return 'fnb';
  return null;
}

export function isCategoryStaffRole(role?: string | null): boolean {
  return (
    role === 'tour_staff' ||
    role === 'watersport_staff' ||
    role === 'boat_staff' ||
    role === 'fnb_staff'
  );
}

/**
 * Infers the best domain icon key (package / boat / jetski / snorkel / food / drink / car / tour)
 * from an explicit iconKey, label text, or category.
 */
export function resolveItemIconKey(
  explicitIcon?: string | null,
  label?: string | null,
  categoryKey?: CategoryModuleKey | null
): ItemIconKey {
  const valid: ItemIconKey[] = [
    'package',
    'tour',
    'car',
    'jetski',
    'snorkel',
    'watersport',
    'boat',
    'food',
    'drink',
  ];
  if (explicitIcon && valid.includes(explicitIcon as ItemIconKey)) {
    return explicitIcon as ItemIconKey;
  }
  const lower = (label || '').toLowerCase();
  if (/jetski|jet ski|banana|donut|parasail/.test(lower)) return 'jetski';
  if (/snorkel|dive|diving|manta|seawalker/.test(lower)) return 'snorkel';
  if (/boat|fastboat|boarding|ferry|harbor|harbour|sanur/.test(lower)) return 'boat';
  if (/coconut|juice|coffee|beer|drink|beverage|bar|tea/.test(lower)) return 'drink';
  if (/lunch|buffet|meal|dinner|breakfast|food|platter|resto/.test(lower)) return 'food';
  if (/car|driver|shuttle|pickup|transfer/.test(lower)) return 'car';
  if (/package|bundle|combo/.test(lower) && categoryKey === 'package') return 'package';
  if (categoryKey) return CATEGORY_MODULE_BY_KEY[categoryKey].defaultIconKey;
  return 'tour';
}

/** Towable/watersport rides whose names contain "boat" (e.g., Banana Boat, Donut Boat). */
export const WATERSPORT_BOAT_PHRASE_RE =
  /banana\s*boat|donut\s*boat|doughnut\s*boat|rolling\s*donut|sofa\s*boat|tube\s*boat|fly\s*fish|flyfish|flying\s*fish|glass\s*bottom\s*boat|water\s*sport|watersport|jet\s*ski|jetski/i;

const EXPLICIT_BOAT_TRANSFER_RE =
  /fast\s*boat|fastboat|ferry|boarding|harbor|harbour|sanur|return\s*boat|depart(?:ure)?\s*boat|boat\s*transfer|charter|crossing/i;

export function isWatersportBoatPhrase(text?: string | null): boolean {
  return WATERSPORT_BOAT_PHRASE_RE.test(String(text || ''));
}

/**
 * Resolves which single counter category owns a wristband entitlement item.
 * Strict counter enforcement: every item belongs to exactly ONE physical counter (tour/boat/watersport/fnb).
 */
export function resolveEntitlementCategoryKey(item: {
  name?: string;
  category?: string;
  checkpointCategory?: string;
  categoryKey?: string;
}): CounterCategoryKey {
  const text = `${item.name || ''} ${item.checkpointCategory || ''} ${item.category || ''}`.toLowerCase();

  // Always override stale "boat" metadata for watersport rides containing "boat" (e.g., Banana Boat, Donut Boat)
  if (isWatersportBoatPhrase(text)) {
    return 'watersport';
  }

  if (
    item.categoryKey === 'tour' ||
    item.categoryKey === 'watersport' ||
    item.categoryKey === 'boat' ||
    item.categoryKey === 'fnb'
  ) {
    return item.categoryKey;
  }

  // Check explicit boat transfers before broad activity keywords (e.g., "Fastboat to Snorkel Trip")
  if (EXPLICIT_BOAT_TRANSFER_RE.test(text)) {
    return 'boat';
  }
  if (CATEGORY_MODULE_BY_KEY.fnb.entitlementKeywords.some((kw) => text.includes(kw))) {
    return 'fnb';
  }
  if (CATEGORY_MODULE_BY_KEY.watersport.entitlementKeywords.some((kw) => text.includes(kw))) {
    return 'watersport';
  }
  if (CATEGORY_MODULE_BY_KEY.boat.entitlementKeywords.some((kw) => text.includes(kw))) {
    return 'boat';
  }
  if (item.checkpointCategory === 'Transport' || item.category === 'Transport') return 'boat';
  if (item.checkpointCategory === 'Meal' || item.category === 'Meal') return 'fnb';
  if (item.checkpointCategory === 'Equipment') return 'watersport';

  return 'tour';
}

/**
 * Strict category match for Redeem module:
 * Each category counter ONLY displays and redeems items owned by that category.
 */
export function entitlementMatchesCategory(
  item: {
    name?: string;
    category?: string;
    checkpointCategory?: string;
    categoryKey?: string;
  },
  categoryKey: CategoryModuleKey
): boolean {
  const normalizedTarget: CounterCategoryKey =
    categoryKey === 'package' ? 'tour' : categoryKey;
  return resolveEntitlementCategoryKey(item) === normalizedTarget;
}
