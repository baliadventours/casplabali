import { UserProfile, UserRole } from '../types';

export type NormalizedRole =
  | 'boss'
  | 'manager'
  | 'reservation'
  | 'ticketing_staff'
  | 'band_inventory_staff'
  | 'boat_staff'
  | 'watersport_staff'
  | 'fnb_staff'
  | 'tour_staff'
  | 'accounting'
  | 'counter'
  | 'agent'
  | 'customer';

const PRIMARY_OWNER_EMAIL = (
  import.meta.env.VITE_ADMIN_EMAIL || 'baliadventours@gmail.com'
)
  .trim()
  .toLowerCase();

const FALLBACK_SUPERADMIN_EMAILS = new Set([
  PRIMARY_OWNER_EMAIL,
  'baliadventours@gmail.com',
  'admin@tripbone.com',
  'kuotabox@gmail.com',
]);

const VALID_ROLES = new Set<NormalizedRole>([
  'boss',
  'manager',
  'reservation',
  'ticketing_staff',
  'band_inventory_staff',
  'boat_staff',
  'watersport_staff',
  'fnb_staff',
  'tour_staff',
  'accounting',
  'counter',
  'agent',
  'customer',
]);

/**
 * Resolves a user's normalized role into one of the 11 canonical roles.
 * Legacy roles from earlier versions are mapped cleanly onto their consolidated equivalents.
 */
export function normalizeRole(
  role?: string | null,
  email?: string | null
): NormalizedRole {
  const cleanEmail = (email || '').trim().toLowerCase();
  const rawRole = (role || '').trim().toLowerCase();

  // Primary owner failsafe so the owner can never lock themselves out
  if (
    cleanEmail &&
    cleanEmail === PRIMARY_OWNER_EMAIL &&
    (!rawRole || rawRole === 'boss' || rawRole === 'admin' || rawRole === 'superadmin' || rawRole === 'customer')
  ) {
    return 'boss';
  }

  if (rawRole === 'admin' || rawRole === 'boss' || rawRole === 'superadmin') {
    return 'boss';
  }

  // Legacy role consolidation mapping
  if (rawRole === 'package_staff') return 'tour_staff';
  if (rawRole === 'band_admin') return 'reservation';
  if (rawRole === 'ticketing' || rawRole === 'ticketing staff') return 'ticketing_staff';
  if (
    rawRole === 'band_inventory' ||
    rawRole === 'band inventory' ||
    rawRole === 'band inventory staff' ||
    rawRole === 'band_stock' ||
    rawRole === 'inventory_staff'
  ) {
    return 'band_inventory_staff';
  }
  if (rawRole === 'tour_operation') return 'manager';
  if (rawRole === 'field' || rawRole === 'operator') return 'counter';
  if (rawRole === 'supplier') return 'agent';

  if (VALID_ROLES.has(rawRole as NormalizedRole) && rawRole !== 'customer') {
    return rawRole as NormalizedRole;
  }

  // Fallback superadmin emails without an explicit operational role default to boss
  if (cleanEmail && FALLBACK_SUPERADMIN_EMAILS.has(cleanEmail)) {
    return 'boss';
  }

  if (rawRole === 'customer') {
    return 'customer';
  }

  return 'customer';
}

export interface RoleDefinitionMeta {
  value: NormalizedRole;
  label: string;
  shortLabel: string;
  category: 'staff' | 'partner' | 'guest';
  description: string;
  badgeClass: string;
  permissions: string[];
  landingMenu: string;
}

export const STAFF_ROLES_META: RoleDefinitionMeta[] = [
  {
    value: 'boss',
    label: 'Super Admin',
    shortLabel: 'Super Admin',
    category: 'staff',
    description: 'Full role across all operations, accounting, user management, backup, reset & delete database',
    badgeClass: 'bg-[#F0FDFA] text-[#115E59] border border-[#99F6E4]',
    landingMenu: 'dashboard',
    permissions: [
      'Unrestricted access to every operational, POS, accounting, and system module',
      'Exclusive database backup, restore, reset & delete database authority',
      'Reset accounting ledger & delete any system records directly',
      'Create users, assign Super Admin role & manage RBAC matrix',
    ],
  },
  {
    value: 'manager',
    label: 'Manager',
    shortLabel: 'Manager',
    category: 'staff',
    description: 'Operational & financial supervisor across all departments (cannot edit Super Admin/Managers, RBAC matrix, or reset DB)',
    badgeClass: 'bg-slate-900 text-white',
    landingMenu: 'dashboard',
    permissions: [
      'Full oversight of Bookings, Wristbands, Products, Invoices, Accounting, Agents & Settings',
      'Manage operational staff & agent accounts (cannot edit or delete Super Admin or other Managers)',
      'Approve delete requests and view System Audit Logs',
      'Restricted from editing Role Matrix (RBAC), Database Reset/Backup, and Accounting Reset to Rp 0',
    ],
  },
  {
    value: 'reservation',
    label: 'Reservation',
    shortLabel: 'Reservation',
    category: 'staff',
    description: 'Create & edit bookings, view band written status & read-only invoices, manage agents & schedules',
    badgeClass: 'bg-sky-50 text-sky-700 border border-sky-200',
    landingMenu: 'bookings',
    permissions: [
      'Create, edit, reschedule bookings, import OTA bookings & assign guides',
      'View wristband written/unwritten status on bookings (read-only)',
      'View & print booking invoices (read-only) and manage Agent contracts & schedules',
      'Cannot write wristbands, manage Band Stock, process/confirm payments, or settle payouts',
    ],
  },
  {
    value: 'ticketing_staff',
    label: 'Ticketing Staff',
    shortLabel: 'Ticketing',
    category: 'staff',
    description: 'Wristband issuance desk: view all bookings (read-only), write & mass-write wristbands, manage Band Stock',
    badgeClass: 'bg-emerald-50 text-emerald-800 border border-emerald-200',
    landingMenu: 'nfc-write',
    permissions: [
      'View all bookings with wristband status (Written / Unwritten / Partial) — read-only',
      'Encode single wristbands and run batch Mass Write with auto-scan & auto-advance',
      'Manage Band Stock (scan-add new bands, remove ready stock, return used bands)',
      'Cannot create, edit, reschedule, or delete bookings, or process payments/invoices',
    ],
  },
  {
    value: 'band_inventory_staff',
    label: 'Band Inventory Staff',
    shortLabel: 'Band Stock',
    category: 'staff',
    description: 'Manage physical wristband inventory: scan-add new bands, remove ready stock, return & clean/wipe used bands',
    badgeClass: 'bg-cyan-50 text-cyan-800 border border-cyan-200',
    landingMenu: 'nfc-bands',
    permissions: [
      'Scan-add new physical NFC wristbands into Band Stock and remove unused ready bands',
      'Process wristband returns, clean/wipe chips, and reset returned bands back to Ready',
      'Inspect Band Stock status and Wristband activity logs',
      'Cannot write bookings to bands, edit bookings, redeem items, or process payments',
    ],
  },
  {
    value: 'boat_staff',
    label: 'Boat',
    shortLabel: 'Boat',
    category: 'staff',
    description: 'Redeem Boat & Boarding items strictly at the Boat station (/redeem)',
    badgeClass: 'bg-sky-50 text-sky-800 border border-sky-200',
    landingMenu: 'nfc-station',
    permissions: [
      'Auto-redirects to /redeem immediately on sign-in',
      'Displays ONLY Boat Redeem screen — no POS, Top-Up, or Admin modules',
      'Scans guest wristbands to redeem Boat & Fastboat package or add-on items only',
      'Triggers Boat Revenue recognition upon redemption',
    ],
  },
  {
    value: 'watersport_staff',
    label: 'Watersport',
    shortLabel: 'Watersport',
    category: 'staff',
    description: 'Redeem Watersport activities strictly at the Watersport station (/redeem)',
    badgeClass: 'bg-teal-50 text-teal-800 border border-teal-200',
    landingMenu: 'nfc-station',
    permissions: [
      'Auto-redirects to /redeem immediately on sign-in',
      'Displays ONLY Watersport Redeem screen — no POS, Top-Up, or Admin modules',
      'Scans guest wristbands to redeem Watersport package or add-on items only',
      'Triggers Watersport Revenue recognition upon redemption',
    ],
  },
  {
    value: 'fnb_staff',
    label: 'F&B',
    shortLabel: 'F&B',
    category: 'staff',
    description: 'Redeem F&B entitlements and take Restaurant orders / POS strictly for Restaurant',
    badgeClass: 'bg-amber-50 text-amber-800 border border-amber-200',
    landingMenu: 'restaurant-fnb',
    permissions: [
      'Redeem F&B & meal items included on guest wristbands',
      'Operate Restaurant Order & Point of Sales strictly scoped to Restaurant / F&B menu items',
      'View Restaurant F&B hub & today F&B order activity',
      'No Top-Up, booking edits, accounting, or non-restaurant product sales',
    ],
  },
  {
    value: 'tour_staff',
    label: 'Tour',
    shortLabel: 'Tour',
    category: 'staff',
    description: 'Redeem Tour & Package excursions strictly at the Tour station (/redeem)',
    badgeClass: 'bg-violet-50 text-violet-800 border border-violet-200',
    landingMenu: 'nfc-station',
    permissions: [
      'Auto-redirects to /redeem immediately on sign-in',
      'Displays ONLY Tour Redeem screen — no POS, Top-Up, or Admin modules',
      'Scans guest wristbands to redeem Tour & Excursion items only',
      'Triggers Tour Revenue recognition upon redemption',
    ],
  },
  {
    value: 'accounting',
    label: 'Accounting',
    shortLabel: 'Accounting',
    category: 'staff',
    description: 'Accounting Overview, GL, Cash & Bank, AR/Invoices, AP, Fixed Assets, Tax, Reports & Agent Payouts',
    badgeClass: 'bg-amber-50 text-amber-800 border border-amber-200',
    landingMenu: 'dashboard',
    permissions: [
      'Real-time Accounting Overview with drill-down card details',
      'Indonesian Accounting Suite (General Ledger, Cash & Bank, Sales & AR, Purchases & AP, Fixed Assets, Taxation & Reports)',
      'View Bookings, settle Booking Invoices, inspect Transactions & manage Agent Payouts',
      'Cannot edit/delete bookings, access Warehouse Inventory/Settings, reset accounting to Rp 0, or write wristbands',
    ],
  },
  {
    value: 'counter',
    label: 'Counter',
    shortLabel: 'Counter',
    category: 'staff',
    description: 'Cashier POS, top up wristband points, inspect band status/details & process purchases',
    badgeClass: 'bg-teal-50 text-teal-800 border border-teal-200',
    landingMenu: 'plugin-pos',
    permissions: [
      'Operate Point of Sales (POS) & sell add-on purchases via Band Points',
      'Top up guest wristband points via Cash, QRIS, Card & Bank Transfer (and walk-in bands)',
      'Check wristband status, point balance, entitlements & activity details',
      'Cannot register warehouse stock, delete bookings, or access Accounting/Settings',
    ],
  },
];

export const ALL_ASSIGNABLE_ROLES: RoleDefinitionMeta[] = [
  ...STAFF_ROLES_META,
  {
    value: 'agent',
    label: 'Agents',
    shortLabel: 'Agents',
    category: 'partner',
    description: 'Partner portal: view & manage own bookings, invoices and payouts',
    badgeClass: 'bg-blue-50 text-blue-700 border border-blue-200',
    landingMenu: 'dashboard',
    permissions: [
      'View and track own referred bookings',
      'View and download own booking invoices',
      'Track own commission earnings and payout statements',
    ],
  },
  {
    value: 'customer',
    label: 'Customer',
    shortLabel: 'Customer',
    category: 'guest',
    description: 'Guest account: view own bookings, tickets and profile details',
    badgeClass: 'bg-slate-100 text-slate-600 border border-slate-200',
    landingMenu: 'dashboard',
    permissions: [
      'Book tours on CasplaBali.com and view own bookings',
      'View booking details, wishlists, itineraries & profile',
      'No access to internal Operations or System console',
    ],
  },
];

export const ALL_ROLE_BADGE_MAP: Record<string, { label: string; badgeClass: string }> = {
  boss: { label: 'Super Admin', badgeClass: 'bg-[#F0FDFA] text-[#115E59] border border-[#99F6E4]' },
  admin: { label: 'Super Admin', badgeClass: 'bg-[#F0FDFA] text-[#115E59] border border-[#99F6E4]' },
  superadmin: { label: 'Super Admin', badgeClass: 'bg-[#F0FDFA] text-[#115E59] border border-[#99F6E4]' },
  manager: { label: 'Manager', badgeClass: 'bg-slate-900 text-white' },
  reservation: { label: 'Reservation', badgeClass: 'bg-sky-50 text-sky-700 border border-sky-200' },
  ticketing_staff: { label: 'Ticketing Staff', badgeClass: 'bg-emerald-50 text-emerald-800 border border-emerald-200' },
  band_inventory_staff: { label: 'Band Inventory Staff', badgeClass: 'bg-cyan-50 text-cyan-800 border border-cyan-200' },
  boat_staff: { label: 'Boat', badgeClass: 'bg-sky-50 text-sky-800 border border-sky-200' },
  watersport_staff: { label: 'Watersport', badgeClass: 'bg-teal-50 text-teal-800 border border-teal-200' },
  fnb_staff: { label: 'F&B', badgeClass: 'bg-amber-50 text-amber-800 border border-amber-200' },
  tour_staff: { label: 'Tour', badgeClass: 'bg-violet-50 text-violet-800 border border-violet-200' },
  accounting: { label: 'Accounting', badgeClass: 'bg-amber-50 text-amber-800 border border-amber-200' },
  counter: { label: 'Counter', badgeClass: 'bg-teal-50 text-teal-800 border border-teal-200' },
  agent: { label: 'Agents', badgeClass: 'bg-blue-50 text-blue-700 border border-blue-200' },
  customer: { label: 'Customer', badgeClass: 'bg-slate-100 text-slate-600 border border-slate-200' },
};

export function getRoleDisplayLabel(role?: string | null, email?: string | null): string {
  const norm = normalizeRole(role, email);
  return ALL_ROLE_BADGE_MAP[norm]?.label || 'Operations';
}

// ============================================================================
// CONFIGURABLE RBAC MODULES & CAPABILITIES
// ============================================================================

export interface RbacMenuModuleDef {
  id: string;
  label: string;
  section: 'operational' | 'system';
  description: string;
  includedMenuIds: string[];
}

export const RBAC_MENU_MODULES: RbacMenuModuleDef[] = [
  // OPERATIONAL SECTION
  {
    id: 'dashboard',
    label: 'Overview (Operational Home)',
    section: 'operational',
    description: 'Daily operational workspace, queue, bookings, revenue & band summary',
    includedMenuIds: ['dashboard'],
  },
  {
    id: 'bookings',
    label: 'Bookings',
    section: 'operational',
    description: 'Booking list, create/edit/reschedule reservations, OTA imports & read-only band status',
    includedMenuIds: ['bookings', 'import-bookings', 'plugin-kiosk', 'plugin-ota'],
  },
  {
    id: 'invoices',
    label: 'Invoices',
    section: 'operational',
    description: 'All booking & partner sales invoices with Active, Paid, Overdue, Agent & Amount tracking',
    includedMenuIds: ['invoices'],
  },
  {
    id: 'agent-payments',
    label: 'Agent Payments',
    section: 'operational',
    description: 'Track incoming payments, balances, overdue invoices, and settlements from travel agents & OTAs',
    includedMenuIds: ['agent-payments'],
  },
  {
    id: 'transactions',
    label: 'Transactions',
    section: 'operational',
    description: 'Unified ledger for Bookings, POS Purchases & Wristband Top-Up Deposits',
    includedMenuIds: ['transactions'],
  },
  {
    id: 'nfc-station',
    label: 'POS & Band Scanner',
    section: 'operational',
    description: 'Scan wristband to Redeem, Purchase add-ons, Top Up points, Point of Sales & Restaurant F&B',
    includedMenuIds: ['nfc-station', 'nfc-read', 'plugin-pos', 'field-addons', 'restaurant-fnb'],
  },
  {
    id: 'nfc-write',
    label: 'Wristband Writer (Ticketing)',
    section: 'operational',
    description: 'List all bookings and write NFC wristbands sequentially with auto-next band selection',
    includedMenuIds: ['nfc-write'],
  },
  {
    id: 'nfc-bands',
    label: 'Band Inventory & Return',
    section: 'operational',
    description: 'Manage Band Stock, scan-add/remove physical bands, collect/return & clean/wipe chips, and view logs',
    includedMenuIds: ['nfc-bands', 'nfc-activity', 'plugin-rfid'],
  },
  {
    id: 'schedule',
    label: 'Calendar',
    section: 'operational',
    description: 'Daily & monthly departure schedule and manifest view',
    includedMenuIds: ['schedule'],
  },
  {
    id: 'live-inventory',
    label: 'Live Capacity',
    section: 'operational',
    description: 'Real-time boat, activity & time-slot capacity management',
    includedMenuIds: ['live-inventory'],
  },
  {
    id: 'module-package',
    label: 'Package Module',
    section: 'operational',
    description: 'Multi-category packages built from Tour, Boat, Watersport & F&B items',
    includedMenuIds: ['module-package'],
  },
  {
    id: 'module-tour',
    label: 'Tour Module',
    section: 'operational',
    description: 'Single tour & excursion products (Div 04)',
    includedMenuIds: ['module-tour'],
  },
  {
    id: 'module-boat',
    label: 'Boat Module',
    section: 'operational',
    description: 'Boat tickets & charters (Div 01)',
    includedMenuIds: ['module-boat'],
  },
  {
    id: 'module-watersport',
    label: 'Watersport Module',
    section: 'operational',
    description: 'Watersport activities (Jetski, Snorkeling) (Div 03)',
    includedMenuIds: ['module-watersport'],
  },
  {
    id: 'module-fnb',
    label: 'F&B Module',
    section: 'operational',
    description: 'Restaurant F&B menus, buffet & beverages (Div 02)',
    includedMenuIds: ['module-fnb', 'restaurant-fnb'],
  },
  {
    id: 'users-customers',
    label: 'Guests & Inbox',
    section: 'operational',
    description: 'Unified guest database, trip inquiries, support tickets & CRM',
    includedMenuIds: ['users-customers', 'inquiries', 'tickets', 'plugin-crm'],
  },
  // SYSTEM SECTION
  {
    id: 'analytics',
    label: 'Performance Analytics',
    section: 'system',
    description: 'Executive financial summary, channel analytics & traffic charts',
    includedMenuIds: ['analytics', 'google-analytics'],
  },
  {
    id: 'all-tours',
    label: 'Tours & Catalog',
    section: 'system',
    description: 'Tours, packages, redeemable inclusions, categories, locations & transports',
    includedMenuIds: [
      'all-tours',
      'tours',
      'inventory-manager',
      'inventory-activities',
      'inventory-meals',
      'inventory-rentals',
      'inventory-merchandise',
      'categories',
      'tour-types',
      'locations',
      'labels',
      'addons',
      'transports',
      'timeslots',
      'urgency-points',
    ],
  },
  {
    id: 'plugin-accounting',
    label: 'Accounting & Budgets',
    section: 'system',
    description: '10-module Accounting Suite: Dashboard, GL, Cash & Bank, AR/Invoices, AP, Inventory, Fixed Assets, Tax, Budgets & Reports',
    includedMenuIds: [
      'plugin-accounting',
      'acc-dashboard',
      'acc-gl',
      'acc-cashbank',
      'acc-sales-ar',
      'acc-purchases-ap',
      'acc-inventory',
      'acc-fixed-assets',
      'acc-tax',
      'acc-reports',
      'acc-settings',
      'fixed-assets',
      'reports',
      'coupons',
    ],
  },
  {
    id: 'agents',
    label: 'Agent Directory',
    section: 'system',
    description: 'Create & manage travel agents, partner rates & credit terms',
    includedMenuIds: ['agents', 'users-agents'],
  },
  {
    id: 'payouts',
    label: 'Payouts & Settlements',
    section: 'system',
    description: 'Agent commission payout queue & bank settlements',
    includedMenuIds: ['payouts'],
  },
  {
    id: 'blog',
    label: 'Website & CMS',
    section: 'system',
    description: 'Blog articles, static pages, promo popups, guest reviews & FAQ hub',
    includedMenuIds: ['blog', 'pages', 'popups-manager', 'reviews', 'ai-hub'],
  },
  {
    id: 'users-admins',
    label: 'User Management',
    section: 'system',
    description: 'User List with role/status filters, Guides & Role Management (RBAC)',
    includedMenuIds: [
      'users',
      'users-admins',
      'users-customers',
      'users-agents',
      'guides',
      'access-roles',
      'company-profile',
    ],
  },
  {
    id: 'system-logs',
    label: 'Audit & Approvals',
    section: 'system',
    description: 'System activity audit trail & Manager delete approval requests',
    includedMenuIds: ['system-logs'],
  },
  {
    id: 'general-settings',
    label: 'Settings',
    section: 'system',
    description: 'General currency, payment gateways, email/WhatsApp & module controller',
    includedMenuIds: [
      'general-settings',
      'ota-settings',
      'payment-settings',
      'communication',
      'plugin-marketplace',
      'enterprise-plugins',
    ],
  },
];

export type RbacCapabilityKey =
  | 'canCreateEditBooking'
  | 'canProcessPayments'
  | 'canWriteBand'
  | 'canRedeemBand'
  | 'requiresPhysicalScanToRedeem'
  | 'canRegisterPhysicalBand'
  | 'canManageBandLifecycle'
  | 'canManageUsers'
  | 'canDirectDelete'
  | 'canViewSystemLogs';

export interface RbacCapabilityDef {
  key: RbacCapabilityKey;
  label: string;
  description: string;
}

export const RBAC_CAPABILITIES: RbacCapabilityDef[] = [
  {
    key: 'canCreateEditBooking',
    label: 'Can Create & Edit Bookings',
    description: 'Create, edit, reschedule bookings, import OTA orders & assign guides (Reservation / Manager / Boss)',
  },
  {
    key: 'canProcessPayments',
    label: 'Can Process Payments & Settle Invoices',
    description: 'Mark invoices sent/paid, record booking payments, set Paid status & settle agent payouts (Accounting / Manager / Boss)',
  },
  {
    key: 'canWriteBand',
    label: 'Can Write & Mass-Write Wristbands',
    description: 'Encode guest bookings onto NFC wristbands and run batch Mass Write (Ticketing / Manager / Boss)',
  },
  {
    key: 'canRedeemBand',
    label: 'Can Redeem Wristband Checkpoints',
    description: 'Allow redeeming guest activities and deducting points at field stations',
  },
  {
    key: 'requiresPhysicalScanToRedeem',
    label: 'Require Physical Scan to Redeem',
    description: 'Enforce Web NFC, USB RFID, or QR scan before any checkpoint redemption',
  },
  {
    key: 'canRegisterPhysicalBand',
    label: 'Can Add / Remove Band Stock',
    description: 'Allow adding new physical NFC wristbands into stock and removing unused ready bands',
  },
  {
    key: 'canManageBandLifecycle',
    label: 'Can Return & Clear Wristbands',
    description: 'Allow returning active wristbands, wiping chips, and resetting bands back to Ready',
  },
  {
    key: 'canManageUsers',
    label: 'Can Manage Operational Staff Accounts',
    description: 'Assign operational roles & manage non-admin user profiles (Super Admin manages all; Manager cannot edit Boss/Manager)',
  },
  {
    key: 'canDirectDelete',
    label: 'Direct Delete & Approval Authority',
    description: 'Delete records directly without queuing a Manager delete approval request',
  },
  {
    key: 'canViewSystemLogs',
    label: 'Can View System Audit Logs',
    description: 'Read system-wide activity logs and review delete requests',
  },
];

export type ConfigurableRole = Exclude<NormalizedRole, 'boss' | 'customer'>;

export interface RolePolicyConfig {
  modules: string[]; // IDs from RBAC_MENU_MODULES (e.g. 'dashboard', 'bookings', 'nfc-station')
  capabilities: Record<RbacCapabilityKey, boolean>;
}

export type RbacMatrixConfig = Record<ConfigurableRole, RolePolicyConfig>;

export const DEFAULT_RBAC_MATRIX: RbacMatrixConfig = {
  manager: {
    modules: [
      'dashboard',
      'bookings',
      'invoices',
      'agent-payments',
      'transactions',
      'module-package',
      'module-tour',
      'module-boat',
      'module-watersport',
      'module-fnb',
      'nfc-station',
      'nfc-write',
      'nfc-bands',
      'schedule',
      'live-inventory',
      'users-customers',
      'analytics',
      'all-tours',
      'plugin-accounting',
      'agents',
      'payouts',
      'blog',
      'users-admins',
      'system-logs',
      'general-settings',
    ],
    capabilities: {
      canCreateEditBooking: true,
      canProcessPayments: true,
      canWriteBand: true,
      canRedeemBand: true,
      requiresPhysicalScanToRedeem: false,
      canRegisterPhysicalBand: true,
      canManageBandLifecycle: true,
      canManageUsers: true,
      canDirectDelete: true,
      canViewSystemLogs: true,
    },
  },
  reservation: {
    modules: [
      'dashboard',
      'bookings',
      'invoices',
      'agents',
      'schedule',
      'live-inventory',
      'users-customers',
    ],
    capabilities: {
      canCreateEditBooking: true,
      canProcessPayments: false,
      canWriteBand: false,
      canRedeemBand: false,
      requiresPhysicalScanToRedeem: true,
      canRegisterPhysicalBand: false,
      canManageBandLifecycle: false,
      canManageUsers: false,
      canDirectDelete: false,
      canViewSystemLogs: false,
    },
  },
  ticketing_staff: {
    modules: ['bookings', 'nfc-write', 'nfc-bands'],
    capabilities: {
      canCreateEditBooking: false,
      canProcessPayments: false,
      canWriteBand: true,
      canRedeemBand: false,
      requiresPhysicalScanToRedeem: true,
      canRegisterPhysicalBand: true,
      canManageBandLifecycle: true,
      canManageUsers: false,
      canDirectDelete: false,
      canViewSystemLogs: false,
    },
  },
  band_inventory_staff: {
    modules: ['nfc-bands'],
    capabilities: {
      canCreateEditBooking: false,
      canProcessPayments: false,
      canWriteBand: false,
      canRedeemBand: false,
      requiresPhysicalScanToRedeem: true,
      canRegisterPhysicalBand: true,
      canManageBandLifecycle: true,
      canManageUsers: false,
      canDirectDelete: false,
      canViewSystemLogs: false,
    },
  },
  boat_staff: {
    modules: [],
    capabilities: {
      canCreateEditBooking: false,
      canProcessPayments: false,
      canWriteBand: false,
      canRedeemBand: true,
      requiresPhysicalScanToRedeem: true,
      canRegisterPhysicalBand: false,
      canManageBandLifecycle: false,
      canManageUsers: false,
      canDirectDelete: false,
      canViewSystemLogs: false,
    },
  },
  watersport_staff: {
    modules: [],
    capabilities: {
      canCreateEditBooking: false,
      canProcessPayments: false,
      canWriteBand: false,
      canRedeemBand: true,
      requiresPhysicalScanToRedeem: true,
      canRegisterPhysicalBand: false,
      canManageBandLifecycle: false,
      canManageUsers: false,
      canDirectDelete: false,
      canViewSystemLogs: false,
    },
  },
  fnb_staff: {
    modules: ['transactions', 'nfc-station'],
    capabilities: {
      canCreateEditBooking: false,
      canProcessPayments: false,
      canWriteBand: false,
      canRedeemBand: true,
      requiresPhysicalScanToRedeem: true,
      canRegisterPhysicalBand: false,
      canManageBandLifecycle: false,
      canManageUsers: false,
      canDirectDelete: false,
      canViewSystemLogs: false,
    },
  },
  tour_staff: {
    modules: [],
    capabilities: {
      canCreateEditBooking: false,
      canProcessPayments: false,
      canWriteBand: false,
      canRedeemBand: true,
      requiresPhysicalScanToRedeem: true,
      canRegisterPhysicalBand: false,
      canManageBandLifecycle: false,
      canManageUsers: false,
      canDirectDelete: false,
      canViewSystemLogs: false,
    },
  },
  accounting: {
    modules: [
      'dashboard',
      'bookings',
      'invoices',
      'agent-payments',
      'transactions',
      'analytics',
      'plugin-accounting',
      'agents',
      'payouts',
    ],
    capabilities: {
      canCreateEditBooking: false,
      canProcessPayments: true,
      canWriteBand: false,
      canRedeemBand: false,
      requiresPhysicalScanToRedeem: true,
      canRegisterPhysicalBand: false,
      canManageBandLifecycle: false,
      canManageUsers: false,
      canDirectDelete: false,
      canViewSystemLogs: false,
    },
  },
  counter: {
    modules: ['transactions', 'nfc-station'],
    capabilities: {
      canCreateEditBooking: false,
      canProcessPayments: false,
      canWriteBand: false,
      canRedeemBand: true,
      requiresPhysicalScanToRedeem: true,
      canRegisterPhysicalBand: false,
      canManageBandLifecycle: false,
      canManageUsers: false,
      canDirectDelete: false,
      canViewSystemLogs: false,
    },
  },
  agent: {
    modules: ['dashboard', 'bookings', 'invoices', 'transactions', 'payouts'],
    capabilities: {
      canCreateEditBooking: false,
      canProcessPayments: false,
      canWriteBand: false,
      canRedeemBand: false,
      requiresPhysicalScanToRedeem: true,
      canRegisterPhysicalBand: false,
      canManageBandLifecycle: false,
      canManageUsers: false,
      canDirectDelete: false,
      canViewSystemLogs: false,
    },
  },
};

const RBAC_STORAGE_KEY = 'caspla_rbac_matrix_v13';

let activeRbacMatrix: RbacMatrixConfig = loadCachedRbacMatrix();

function loadCachedRbacMatrix(): RbacMatrixConfig {
  if (typeof window === 'undefined') return DEFAULT_RBAC_MATRIX;
  try {
    const raw = window.localStorage.getItem(RBAC_STORAGE_KEY);
    if (!raw) return DEFAULT_RBAC_MATRIX;
    const parsed = JSON.parse(raw);
    return mergeWithDefaultRbacMatrix(parsed);
  } catch {
    return DEFAULT_RBAC_MATRIX;
  }
}

export function mergeWithDefaultRbacMatrix(partial?: Partial<RbacMatrixConfig> | null): RbacMatrixConfig {
  if (!partial || typeof partial !== 'object') return DEFAULT_RBAC_MATRIX;
  // Detect legacy pre-v12 saved matrices that lacked granular payment/booking/band separation.
  // For legacy configs, adopt the hardened v12 DEFAULT_RBAC_MATRIX directly so old permission leaks
  // (e.g., Reservation writing bands or processing payments) are never re-applied from stale DB docs.
  const hasV12Schema = Object.values(partial).some(
    (entry: any) =>
      entry &&
      typeof entry === 'object' &&
      entry.capabilities &&
      typeof entry.capabilities.canProcessPayments === 'boolean' &&
      typeof entry.capabilities.canCreateEditBooking === 'boolean' &&
      typeof entry.capabilities.canWriteBand === 'boolean'
  );
  if (!hasV12Schema) {
    return { ...DEFAULT_RBAC_MATRIX };
  }

  const out: RbacMatrixConfig = { ...DEFAULT_RBAC_MATRIX };
  (Object.keys(DEFAULT_RBAC_MATRIX) as ConfigurableRole[]).forEach((role) => {
    const incoming = (partial as any)[role];
    if (incoming && typeof incoming === 'object') {
      let cleanedModules = Array.isArray(incoming.modules)
        ? incoming.modules.filter((m: string) => m !== 'backup')
        : [...DEFAULT_RBAC_MATRIX[role].modules];
      const mergedCaps: Record<RbacCapabilityKey, boolean> = {
        ...DEFAULT_RBAC_MATRIX[role].capabilities,
        ...(incoming.capabilities || {}),
      };

      // Non-negotiable separation-of-duties guardrails:
      if (role !== 'manager') {
        mergedCaps.canManageUsers = false;
        mergedCaps.canDirectDelete = false;
        cleanedModules = cleanedModules.filter(
          (m: string) => m !== 'users-admins' && m !== 'system-logs' && m !== 'general-settings'
        );
      }

      out[role] = {
        modules: cleanedModules,
        capabilities: mergedCaps,
      };
    }
  });
  return out;
}

export function getActiveRbacMatrix(): RbacMatrixConfig {
  return activeRbacMatrix;
}

export function setActiveRbacMatrix(next?: Partial<RbacMatrixConfig> | null): RbacMatrixConfig {
  activeRbacMatrix = mergeWithDefaultRbacMatrix(next);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(RBAC_STORAGE_KEY, JSON.stringify(activeRbacMatrix));
      window.dispatchEvent(new CustomEvent('caspla-rbac-updated'));
    } catch {
      // ignore storage errors
    }
  }
  return activeRbacMatrix;
}

function expandModuleIdsToMenuSet(moduleIds: string[]): Set<string> {
  const allowed = new Set<string>();
  for (const modId of moduleIds) {
    if (modId === 'backup') continue;
    allowed.add(modId);
    const found = RBAC_MENU_MODULES.find((m) => m.id === modId);
    if (found) {
      found.includedMenuIds.forEach((id) => {
        if (id !== 'backup') allowed.add(id);
      });
    }
  }
  // Always ensure agents can edit their company profile
  if (allowed.has('dashboard')) {
    allowed.add('company-profile');
  }
  return allowed;
}

export function isBossRole(role?: string | null, email?: string | null): boolean {
  return normalizeRole(role, email) === 'boss';
}

export function isManagerRole(role?: string | null, email?: string | null): boolean {
  return normalizeRole(role, email) === 'manager';
}

export function isManagerOrBoss(role?: string | null, email?: string | null): boolean {
  const norm = normalizeRole(role, email);
  return norm === 'boss' || norm === 'manager';
}

export const REDEEM_ONLY_STAFF_ROLES = new Set<NormalizedRole>([
  'boat_staff',
  'watersport_staff',
  'tour_staff',
]);

export function isRedeemOnlyStaffRole(
  role?: string | null,
  email?: string | null
): boolean {
  return REDEEM_ONLY_STAFF_ROLES.has(normalizeRole(role, email));
}

export function isStaffDashboardRole(
  role?: string | null,
  email?: string | null
): boolean {
  const norm = normalizeRole(role, email);
  return norm !== 'customer' && !REDEEM_ONLY_STAFF_ROLES.has(norm);
}

function checkRoleCapability(
  capability: RbacCapabilityKey,
  role?: string | null,
  email?: string | null
): boolean {
  const norm = normalizeRole(role, email);
  if (norm === 'boss') {
    return capability === 'requiresPhysicalScanToRedeem' ? false : true;
  }
  if (norm === 'customer') {
    return capability === 'requiresPhysicalScanToRedeem' ? true : false;
  }
  const policy = activeRbacMatrix[norm] || DEFAULT_RBAC_MATRIX[norm];
  return Boolean(policy?.capabilities?.[capability]);
}

export function canCreateEditBooking(role?: string | null, email?: string | null): boolean {
  return checkRoleCapability('canCreateEditBooking', role, email);
}

export function canProcessPayments(role?: string | null, email?: string | null): boolean {
  return checkRoleCapability('canProcessPayments', role, email);
}

export function canWriteBand(role?: string | null, email?: string | null): boolean {
  return checkRoleCapability('canWriteBand', role, email);
}

export function canManageUsers(role?: string | null, email?: string | null): boolean {
  return checkRoleCapability('canManageUsers', role, email);
}

export function canEditRbacMatrix(role?: string | null, email?: string | null): boolean {
  return normalizeRole(role, email) === 'boss';
}

export function isProtectedOwnerEmail(email?: string | null): boolean {
  const clean = (email || '').trim().toLowerCase();
  return Boolean(clean && clean === PRIMARY_OWNER_EMAIL);
}

/**
 * Strict role hierarchy guard for editing/deleting user accounts:
 * - Super Admin (boss): can manage all non-owner accounts (cannot delete primary owner).
 * - Manager: can manage ONLY operational staff, agents, and customers (cannot edit/demote/delete Boss or other Managers).
 * - All other roles: cannot edit or delete any user accounts.
 */
export function canManageTargetUser(
  actorRole?: string | null,
  actorEmail?: string | null,
  targetRole?: string | null,
  targetEmail?: string | null,
  actorUid?: string | null,
  targetUid?: string | null
): boolean {
  const actor = normalizeRole(actorRole, actorEmail);
  const target = normalizeRole(targetRole, targetEmail);
  if (isProtectedOwnerEmail(targetEmail)) {
    return false;
  }
  if (actorUid && targetUid && actorUid === targetUid) {
    return false; // Prevent self-role tampering / self-deletion in User Management
  }
  if (actor === 'boss') return true;
  if (actor === 'manager') {
    return target !== 'boss' && target !== 'manager';
  }
  return false;
}

/**
 * Strict role assignment guard:
 * - Super Admin (boss): can assign any role.
 * - Manager: can assign operational roles, agent, and customer — NEVER boss or manager.
 * - All other roles: cannot assign roles.
 */
export function canAssignTargetRole(
  actorRole?: string | null,
  actorEmail?: string | null,
  nextRole?: string | null
): boolean {
  const actor = normalizeRole(actorRole, actorEmail);
  const target = normalizeRole(nextRole);
  if (actor === 'boss') return true;
  if (actor === 'manager') {
    return target !== 'boss' && target !== 'manager';
  }
  return false;
}

export function canDirectDelete(role?: string | null, email?: string | null): boolean {
  return checkRoleCapability('canDirectDelete', role, email);
}

export function canViewSystemLogs(role?: string | null, email?: string | null): boolean {
  return checkRoleCapability('canViewSystemLogs', role, email);
}

export function canRedeemBand(role?: string | null, email?: string | null): boolean {
  return checkRoleCapability('canRedeemBand', role, email);
}

export function canRegisterPhysicalBand(role?: string | null, email?: string | null): boolean {
  return checkRoleCapability('canRegisterPhysicalBand', role, email);
}

export function canManageBandLifecycle(role?: string | null, email?: string | null): boolean {
  return checkRoleCapability('canManageBandLifecycle', role, email);
}

export function requiresPhysicalScanToRedeem(
  role?: string | null,
  email?: string | null
): boolean {
  return checkRoleCapability('requiresPhysicalScanToRedeem', role, email);
}

export function canAccessMenu(
  menuId: string,
  profileOrRole?: UserProfile | string | null,
  email?: string | null
): boolean {
  const roleStr: string | null | undefined = !profileOrRole
    ? null
    : typeof profileOrRole === 'string'
    ? profileOrRole
    : profileOrRole.role;
  const emailStr =
    email ||
    (typeof profileOrRole === 'object' && profileOrRole ? profileOrRole.email : null);

  const norm = normalizeRole(roleStr, emailStr);
  if (norm === 'boss') return true;
  if (norm === 'customer') return false;

  // Database backup, restore, and reset is strictly Super Admin only
  if (menuId === 'backup') return false;

  // F&B role has POS & Restaurant strictly scoped to F&B (no topup / non-F&B admin pages)
  if (norm === 'fnb_staff') {
    const fnbAllowed = new Set(['plugin-pos', 'nfc-station', 'nfc-read', 'restaurant-fnb']);
    return fnbAllowed.has(menuId);
  }

  // Agent Payment Tracker: strictly Super Admin, Manager & Accounting
  if (menuId === 'agent-payments') {
    return norm === 'accounting' || norm === 'manager';
  }

  // Accounting role: hide unnecessary warehouse inventory, system accounting settings, and wristband/POS tools
  if (norm === 'accounting') {
    if (
      menuId === 'acc-inventory' ||
      menuId === 'acc-settings' ||
      menuId === 'nfc-bands' ||
      menuId === 'nfc-write' ||
      menuId === 'nfc-station' ||
      menuId === 'nfc-read' ||
      menuId === 'nfc-activity' ||
      menuId === 'plugin-pos'
    ) {
      return false;
    }
  }

  // Check if user has per-user custom module overrides
  if (
    typeof profileOrRole === 'object' &&
    profileOrRole &&
    profileOrRole.useCustomPermissions &&
    Array.isArray(profileOrRole.customPermissions) &&
    profileOrRole.customPermissions.length > 0
  ) {
    const customSet = expandModuleIdsToMenuSet(profileOrRole.customPermissions);
    return customSet.has(menuId);
  }

  const policy = activeRbacMatrix[norm] || DEFAULT_RBAC_MATRIX[norm];
  const allowedSet = expandModuleIdsToMenuSet(policy?.modules || []);
  return allowedSet.has(menuId);
}

export function getDefaultMenuForRole(
  role?: string | null,
  email?: string | null
): string {
  const norm = normalizeRole(role, email);
  if (norm === 'reservation') return 'bookings';
  if (norm === 'ticketing_staff') return 'nfc-write';
  if (norm === 'band_inventory_staff') return 'nfc-bands';
  if (norm === 'boat_staff') return 'nfc-station';
  if (norm === 'watersport_staff') return 'nfc-station';
  if (norm === 'tour_staff') return 'nfc-station';
  if (norm === 'fnb_staff') return 'restaurant-fnb';
  if (norm === 'counter') return 'plugin-pos';
  if (norm === 'accounting') return 'dashboard';
  if (norm === 'agent') return 'dashboard';
  if (norm === 'customer') return 'dashboard';
  return 'dashboard';
}

export function getOperationalToolTarget(
  toolId:
    | 'booking'
    | 'tours'
    | 'products'
    | 'nfc'
    | 'accounting'
    | 'crm'
    | 'users'
    | 'settings',
  role?: string | null,
  email?: string | null
): string {
  const norm = normalizeRole(role, email);
  switch (toolId) {
    case 'booking':
      return 'bookings';
    case 'tours':
      return 'all-tours';
    case 'products':
      return 'inventory-activities';
    case 'nfc':
      return norm === 'counter' ? 'nfc-station' : norm === 'ticketing_staff' ? 'nfc-write' : 'nfc-bands';
    case 'accounting':
      return 'plugin-accounting';
    case 'crm':
      return 'plugin-crm';
    case 'users':
      return 'users-admins';
    case 'settings':
      return 'general-settings';
  }
}
