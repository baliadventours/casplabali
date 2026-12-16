import { UserProfile, UserRole } from '../types';

export type NormalizedRole =
  | 'boss'
  | 'manager'
  | 'reservation'
  | 'boat_staff'
  | 'tour_staff'
  | 'watersport_staff'
  | 'fnb_staff'
  | 'package_staff'
  | 'field'
  | 'operator'
  | 'counter'
  | 'band_admin'
  | 'accounting'
  | 'tour_operation'
  | 'supplier'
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
  'boat_staff',
  'tour_staff',
  'watersport_staff',
  'fnb_staff',
  'package_staff',
  'field',
  'operator',
  'counter',
  'band_admin',
  'accounting',
  'tour_operation',
  'supplier',
  'agent',
  'customer',
]);

/**
 * Resolves a user's normalized role.
 * - Primary owner (`baliadventours@gmail.com`) is always `boss` as a failsafe against lockout.
 * - If an explicit role has been assigned in Firestore (`role`), that assigned role is respected.
 * - If no role is set yet (or `'customer'` default before assignment) on a fallback admin email, it defaults to `'boss'`.
 */
export function normalizeRole(
  role?: string | null,
  email?: string | null
): NormalizedRole {
  const cleanEmail = (email || '').trim().toLowerCase();
  const rawRole = (role || '').trim().toLowerCase();

  // Primary owner failsafe so the owner can never lock themselves out
  if (cleanEmail && cleanEmail === PRIMARY_OWNER_EMAIL && (!rawRole || rawRole === 'boss' || rawRole === 'admin' || rawRole === 'superadmin' || rawRole === 'customer')) {
    return 'boss';
  }

  if (rawRole === 'admin' || rawRole === 'boss' || rawRole === 'superadmin') {
    return 'boss';
  }

  // If a specific non-customer role is explicitly assigned to this user, honor it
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
  value: UserRole;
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
    label: 'Superadmin',
    shortLabel: 'Superadmin',
    category: 'staff',
    description: 'Full access across all roles, modules, user creation, backup & governance',
    badgeClass: 'bg-[#F0FDFA] text-[#115E59] border border-[#99F6E4]',
    landingMenu: 'dashboard',
    permissions: [
      'Unrestricted access to every operational, accounting, and POS role',
      'Full access to all modules, settings, backup & reset',
      'Direct delete & Manager Delete Approval authority',
      'Full access to User & System Audit Logs',
      'Create & manage all staff accounts including Superadmin',
    ],
  },
  {
    value: 'manager',
    label: 'Manager',
    shortLabel: 'Manager',
    category: 'staff',
    description: 'Administrative role: operational oversight, team & settings administration, and delete approvals',
    badgeClass: 'bg-slate-900 text-white',
    landingMenu: 'dashboard',
    permissions: [
      'Administrative oversight of Bookings, Products, Accounting, Agents & Settings',
      'Direct delete & Manager Delete Approval authority',
      'Read & audit User and System Activity Logs',
      'Supervise guest check-in, wristband lifecycle & daily queues',
      'Assign staff roles and customize operational permissions',
    ],
  },
  {
    value: 'reservation',
    label: 'Reservation',
    shortLabel: 'Reservation',
    category: 'staff',
    description: 'Booking CRUD, guest check-in & NFC band pairing (delete requires Manager approval)',
    badgeClass: 'bg-sky-50 text-sky-700 border border-sky-200',
    landingMenu: 'dashboard',
    permissions: [
      'Create, read, update & reschedule bookings and assign guides',
      'Pair & write NFC wristbands and manage Active Guest List / Calendar',
      'Delete requests submit automatically for Manager authorization',
      'Cannot redeem bands or access Accounting / Settings',
    ],
  },
  {
    value: 'tour_staff',
    label: 'Tour Staff (Redeem)',
    shortLabel: 'Tour',
    category: 'staff',
    description: 'Redeem-only station staff for Tour items (Div 04). Automatically locked to /redeem.',
    badgeClass: 'bg-violet-50 text-violet-800 border border-violet-200',
    landingMenu: 'nfc-station',
    permissions: [
      'Auto-redirects to /redeem immediately on sign-in',
      'Displays ONLY the Redeem screen — no POS, Top-Up, or Admin modules',
      'Scans guest wristbands to redeem Tour package & Counter add-on items only',
      'Triggers Final Tour Revenue recognition upon redemption',
    ],
  },
  {
    value: 'watersport_staff',
    label: 'Water Sport Staff (Redeem)',
    shortLabel: 'Water Sport',
    category: 'staff',
    description: 'Redeem-only station staff for Water Sport items (Div 03). Automatically locked to /redeem.',
    badgeClass: 'bg-teal-50 text-teal-800 border border-teal-200',
    landingMenu: 'nfc-station',
    permissions: [
      'Auto-redirects to /redeem immediately on sign-in',
      'Displays ONLY the Redeem screen — no POS, Top-Up, or Admin modules',
      'Scans guest wristbands to redeem Water Sport package & Counter add-on items only',
      'Triggers Final Water Sport Revenue recognition upon redemption',
    ],
  },
  {
    value: 'boat_staff',
    label: 'Boat / Gate / Boarding Staff (Redeem)',
    shortLabel: 'Boat / Gate',
    category: 'staff',
    description: 'Redeem-only station staff for Boat & Gate Boarding (Div 01). Automatically locked to /redeem.',
    badgeClass: 'bg-sky-50 text-sky-800 border border-sky-200',
    landingMenu: 'nfc-station',
    permissions: [
      'Auto-redirects to /redeem immediately on sign-in',
      'Displays ONLY the Redeem screen — no POS, Top-Up, or Admin modules',
      'Scans guest wristbands to redeem Boat & Boarding package & Counter add-on items only',
      'Triggers Final Boat Revenue recognition upon redemption',
    ],
  },
  {
    value: 'fnb_staff',
    label: 'F&B Staff (Redeem)',
    shortLabel: 'F&B',
    category: 'staff',
    description: 'Redeem-only station staff for Restaurant & F&B items (Div 02). Automatically locked to /redeem.',
    badgeClass: 'bg-amber-50 text-amber-800 border border-amber-200',
    landingMenu: 'nfc-station',
    permissions: [
      'Auto-redirects to /redeem immediately on sign-in',
      'Displays ONLY the Redeem screen — no POS, Top-Up, or Admin modules',
      'Scans guest wristbands to redeem F&B package & Counter add-on items only',
      'Triggers Final F&B Revenue recognition upon redemption',
    ],
  },
  {
    value: 'field',
    label: 'Field Role',
    shortLabel: 'Field',
    category: 'staff',
    description: 'Band Reader (Redeem, Purchase & Top Up), spot bookings & field check-ins',
    badgeClass: 'bg-emerald-50 text-emerald-700 border border-emerald-200',
    landingMenu: 'nfc-station',
    permissions: [
      'Band Reader: Redeem bundled items, Purchase with points & Top Up on counter',
      'Physical wristband scan required before any redemption or purchase',
      'View Booking List & Departure Schedule',
    ],
  },
  {
    value: 'operator',
    label: 'Operator',
    shortLabel: 'Operator',
    category: 'staff',
    description: 'Station & gate operator: Band Reader (Redeem, Purchase & Top Up)',
    badgeClass: 'bg-indigo-50 text-indigo-700 border border-indigo-200',
    landingMenu: 'nfc-station',
    permissions: [
      'Band Reader: Redeem bundled items, Purchase with points & Top Up on counter',
      'Physical wristband scan required before any redemption or purchase',
      'View Booking List & Departure Schedule',
    ],
  },
  {
    value: 'counter',
    label: 'Counter (POS)',
    shortLabel: 'Counter',
    category: 'staff',
    description: 'Band Point Top-Up (Cash, QRIS, Card, Transfer) & Points-Only Add-On POS across all divisions',
    badgeClass: 'bg-teal-50 text-teal-800 border border-teal-200',
    landingMenu: 'plugin-pos',
    permissions: [
      'Top up guest wristband points via Cash, QRIS, Card & Bank Transfer (plus Walk-In Band issue)',
      'Sell extra Tour, Boat, Watersport & F&B add-ons strictly via Wristband Points (Published Rate)',
      'Append purchased add-ons onto guest wristbands automatically for division redemption',
      'Cannot delete bookings or access back-office accounting / settings',
    ],
  },
  {
    value: 'band_admin',
    label: 'Band Admin',
    shortLabel: 'Band Admin',
    category: 'staff',
    description: 'Add physical bands, clear/wipe chips, collect returned bands & manage band stock lifecycle',
    badgeClass: 'bg-cyan-50 text-cyan-800 border border-cyan-200',
    landingMenu: 'dashboard',
    permissions: [
      'Register single & bulk physical NFC wristbands into stock',
      'Collect returned bands, settle/refund coins & clear NFC chips',
      'Sanitize, inspect & reset straps back to Ready status',
      'Flag lost or damaged straps and restore repaired stock',
    ],
  },
  {
    value: 'accounting',
    label: 'Accounting',
    shortLabel: 'Accounting',
    category: 'staff',
    description: 'Accounting CRUD (deletes require Manager approval) + Booking List & Invoices',
    badgeClass: 'bg-amber-50 text-amber-800 border border-amber-200',
    landingMenu: 'acc-dashboard',
    permissions: [
      'Create & update Accounting records across all 10 modules (GL, Cash & Bank, AR/AP, Inventory, Fixed Assets, Tax, Reports)',
      'View Booking List & generate, send, or settle Booking Invoices & Agent Payouts',
      'All delete operations automatically submit a Manager approval request',
      'Cannot edit/delete bookings or write NFC wristbands',
    ],
  },
  {
    value: 'tour_operation',
    label: 'Tour Operation',
    shortLabel: 'Tour Ops',
    category: 'staff',
    description: 'Add & edit tour packages, activities, meals, rentals & capacity',
    badgeClass: 'bg-violet-50 text-violet-700 border border-violet-200',
    landingMenu: 'all-tours',
    permissions: [
      'Create & edit Tours, Packages, Timeslots & Transports',
      'Manage Watersport Activities, Meals, Rentals & Merch',
      'Update live boat & venue slot capacities',
      'Delete operations require Manager approval',
    ],
  },
];

export const ALL_ASSIGNABLE_ROLES: RoleDefinitionMeta[] = [
  ...STAFF_ROLES_META,
  {
    value: 'supplier',
    label: 'Supplier (Vendor)',
    shortLabel: 'Supplier',
    category: 'partner',
    description: 'External activity or boat operator managing owned tours, guides & payouts',
    badgeClass: 'bg-purple-50 text-purple-700 border border-purple-200',
    landingMenu: 'dashboard',
    permissions: [
      'Manage owned tours, availability & assigned bookings',
      'Manage supplier guides & company profile',
      'Track supplier earnings & settlement payouts',
    ],
  },
  {
    value: 'agent',
    label: 'Travel Agent (Partner)',
    shortLabel: 'Agent',
    category: 'partner',
    description: 'Wholesale or B2B travel partner booking tours with commission / discount rates',
    badgeClass: 'bg-blue-50 text-blue-700 border border-blue-200',
    landingMenu: 'dashboard',
    permissions: [
      'Book tours & packages with wholesale agent rates',
      'View referred guest bookings & commission statements',
      'Manage agency profile & payout details',
    ],
  },
  {
    value: 'customer',
    label: 'Customer (Guest)',
    shortLabel: 'Customer',
    category: 'guest',
    description: 'Standard website guest account (no Admin console access until assigned a staff/partner role)',
    badgeClass: 'bg-slate-100 text-slate-600 border border-slate-200',
    landingMenu: 'dashboard',
    permissions: [
      'Book tours on CasplaBali.com and view own bookings',
      'Save wishlists, itineraries & support tickets',
      'No access to internal Operations or System console',
    ],
  },
];

export const ALL_ROLE_BADGE_MAP: Record<string, { label: string; badgeClass: string }> = {
  boss: { label: 'Superadmin', badgeClass: 'bg-[#F0FDFA] text-[#115E59] border border-[#99F6E4]' },
  admin: { label: 'Superadmin', badgeClass: 'bg-[#F0FDFA] text-[#115E59] border border-[#99F6E4]' },
  superadmin: { label: 'Superadmin', badgeClass: 'bg-[#F0FDFA] text-[#115E59] border border-[#99F6E4]' },
  manager: { label: 'Manager', badgeClass: 'bg-slate-900 text-white' },
  reservation: { label: 'Reservation', badgeClass: 'bg-sky-50 text-sky-700 border border-sky-200' },
  counter: { label: 'Counter (POS)', badgeClass: 'bg-teal-50 text-teal-800 border border-teal-200' },
  boat_staff: { label: 'Boat / Gate Staff', badgeClass: 'bg-sky-50 text-sky-800 border border-sky-200' },
  tour_staff: { label: 'Tour Staff', badgeClass: 'bg-violet-50 text-violet-800 border border-violet-200' },
  watersport_staff: { label: 'Water Sport Staff', badgeClass: 'bg-teal-50 text-teal-800 border border-teal-200' },
  fnb_staff: { label: 'F&B Staff', badgeClass: 'bg-amber-50 text-amber-800 border border-amber-200' },
  package_staff: { label: 'Tour Staff', badgeClass: 'bg-violet-50 text-violet-800 border border-violet-200' },
  field: { label: 'Field Role', badgeClass: 'bg-emerald-50 text-emerald-700 border border-emerald-200' },
  operator: { label: 'Operator', badgeClass: 'bg-indigo-50 text-indigo-700 border border-indigo-200' },
  band_admin: { label: 'Band Admin', badgeClass: 'bg-cyan-50 text-cyan-800 border border-cyan-200' },
  accounting: { label: 'Accounting', badgeClass: 'bg-amber-50 text-amber-800 border border-amber-200' },
  tour_operation: { label: 'Tour Operation', badgeClass: 'bg-violet-50 text-violet-700 border border-violet-200' },
  supplier: { label: 'Supplier', badgeClass: 'bg-purple-50 text-purple-700 border border-purple-200' },
  agent: { label: 'Travel Agent', badgeClass: 'bg-blue-50 text-blue-700 border border-blue-200' },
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
    label: 'Today (Operational Dashboard)',
    section: 'operational',
    description: 'Daily operational workspace, queue, bookings, revenue & band summary',
    includedMenuIds: ['dashboard'],
  },
  {
    id: 'bookings',
    label: 'Booking & Pair',
    section: 'operational',
    description: 'Reservations list, guest check-in, NFC wristband pairing & write',
    includedMenuIds: ['bookings', 'nfc-write', 'import-bookings', 'plugin-kiosk', 'plugin-ota'],
  },
  {
    id: 'nfc-station',
    label: 'Band Scanner & POS',
    section: 'operational',
    description: 'Scan wristband to Redeem package items, Purchase products, Top Up points & Point of Sales',
    includedMenuIds: ['nfc-station', 'nfc-read', 'plugin-pos', 'field-addons', 'restaurant-fnb'],
  },
  {
    id: 'nfc-bands',
    label: 'Band Stock',
    section: 'operational',
    description: 'Register physical bands, collect/return, wipe chips & view scan logs',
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
    description: 'Multi-category packages built from Tour, Boat, Watersport & F&B or manual items',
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
    label: 'System Overview',
    section: 'system',
    description: 'Executive financial summary, channel analytics & traffic charts',
    includedMenuIds: ['analytics', 'google-analytics'],
  },
  {
    id: 'all-tours',
    label: 'Tours & Products',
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
    label: 'Accounting',
    section: 'system',
    description: '10-module Indonesian Accounting Suite: Dashboard, GL, Cash & Bank, AR/AP, Inventory, Fixed Assets, Tax, Reports & Settings',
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
    id: 'payouts',
    label: 'Agent & Payouts',
    section: 'system',
    description: 'Agent directory, payout bank details & commission settlements',
    includedMenuIds: ['payouts', 'agents'],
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
    label: 'Team & Roles',
    section: 'system',
    description: 'Staff accounts, guides, suppliers, agents, RBAC & company profile',
    includedMenuIds: [
      'users',
      'users-admins',
      'users-suppliers',
      'users-agents',
      'suppliers',
      'agents',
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
    description: 'General currency, payment gateways, email/WhatsApp, modules & backup',
    includedMenuIds: [
      'general-settings',
      'ota-settings',
      'payment-settings',
      'communication',
      'plugin-marketplace',
      'enterprise-plugins',
      'backup',
    ],
  },
];

export type RbacCapabilityKey =
  | 'canRedeemBand'
  | 'requiresPhysicalScanToRedeem'
  | 'canRegisterPhysicalBand'
  | 'canManageBandLifecycle'
  | 'canDirectDelete'
  | 'canViewSystemLogs';

export interface RbacCapabilityDef {
  key: RbacCapabilityKey;
  label: string;
  description: string;
}

export const RBAC_CAPABILITIES: RbacCapabilityDef[] = [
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
    label: 'Can Register New Physical Bands',
    description: 'Allow adding new physical NFC wristbands into warehouse stock',
  },
  {
    key: 'canManageBandLifecycle',
    label: 'Can Clear & Reset Returned Bands',
    description: 'Allow wiping chips, sanitizing straps, and resetting returned bands to Ready',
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
      'module-package',
      'module-tour',
      'module-boat',
      'module-watersport',
      'module-fnb',
      'nfc-station',
      'nfc-bands',
      'schedule',
      'live-inventory',
      'users-customers',
      'analytics',
      'all-tours',
      'plugin-accounting',
      'payouts',
      'blog',
      'users-admins',
      'system-logs',
      'general-settings',
    ],
    capabilities: {
      canRedeemBand: true,
      requiresPhysicalScanToRedeem: false,
      canRegisterPhysicalBand: true,
      canManageBandLifecycle: true,
      canDirectDelete: true,
      canViewSystemLogs: true,
    },
  },
  reservation: {
    modules: [
      'dashboard',
      'bookings',
      'schedule',
      'live-inventory',
      'users-customers',
    ],
    capabilities: {
      canRedeemBand: false,
      requiresPhysicalScanToRedeem: true,
      canRegisterPhysicalBand: false,
      canManageBandLifecycle: false,
      canDirectDelete: false,
      canViewSystemLogs: false,
    },
  },
  boat_staff: {
    modules: [],
    capabilities: {
      canRedeemBand: true,
      requiresPhysicalScanToRedeem: true,
      canRegisterPhysicalBand: false,
      canManageBandLifecycle: false,
      canDirectDelete: false,
      canViewSystemLogs: false,
    },
  },
  tour_staff: {
    modules: [],
    capabilities: {
      canRedeemBand: true,
      requiresPhysicalScanToRedeem: true,
      canRegisterPhysicalBand: false,
      canManageBandLifecycle: false,
      canDirectDelete: false,
      canViewSystemLogs: false,
    },
  },
  watersport_staff: {
    modules: [],
    capabilities: {
      canRedeemBand: true,
      requiresPhysicalScanToRedeem: true,
      canRegisterPhysicalBand: false,
      canManageBandLifecycle: false,
      canDirectDelete: false,
      canViewSystemLogs: false,
    },
  },
  fnb_staff: {
    modules: [],
    capabilities: {
      canRedeemBand: true,
      requiresPhysicalScanToRedeem: true,
      canRegisterPhysicalBand: false,
      canManageBandLifecycle: false,
      canDirectDelete: false,
      canViewSystemLogs: false,
    },
  },
  package_staff: {
    modules: [],
    capabilities: {
      canRedeemBand: true,
      requiresPhysicalScanToRedeem: true,
      canRegisterPhysicalBand: false,
      canManageBandLifecycle: false,
      canDirectDelete: false,
      canViewSystemLogs: false,
    },
  },
  field: {
    modules: [
      'nfc-station',
      'bookings',
      'schedule',
    ],
    capabilities: {
      canRedeemBand: true,
      requiresPhysicalScanToRedeem: true,
      canRegisterPhysicalBand: false,
      canManageBandLifecycle: false,
      canDirectDelete: false,
      canViewSystemLogs: false,
    },
  },
  operator: {
    modules: [
      'nfc-station',
      'bookings',
      'schedule',
    ],
    capabilities: {
      canRedeemBand: true,
      requiresPhysicalScanToRedeem: true,
      canRegisterPhysicalBand: false,
      canManageBandLifecycle: false,
      canDirectDelete: false,
      canViewSystemLogs: false,
    },
  },
  counter: {
    modules: [
      'nfc-station',
    ],
    capabilities: {
      canRedeemBand: true,
      requiresPhysicalScanToRedeem: true,
      canRegisterPhysicalBand: false,
      canManageBandLifecycle: false,
      canDirectDelete: false,
      canViewSystemLogs: false,
    },
  },
  band_admin: {
    modules: [
      'dashboard',
      'nfc-bands',
      'bookings',
    ],
    capabilities: {
      canRedeemBand: false,
      requiresPhysicalScanToRedeem: true,
      canRegisterPhysicalBand: true,
      canManageBandLifecycle: true,
      canDirectDelete: false,
      canViewSystemLogs: false,
    },
  },
  accounting: {
    modules: [
      'dashboard',
      'bookings',
      'analytics',
      'plugin-accounting',
      'payouts',
    ],
    capabilities: {
      canRedeemBand: false,
      requiresPhysicalScanToRedeem: true,
      canRegisterPhysicalBand: false,
      canManageBandLifecycle: false,
      canDirectDelete: false,
      canViewSystemLogs: false,
    },
  },
  tour_operation: {
    modules: [
      'dashboard',
      'module-package',
      'module-tour',
      'module-boat',
      'module-watersport',
      'module-fnb',
      'schedule',
      'live-inventory',
      'all-tours',
    ],
    capabilities: {
      canRedeemBand: false,
      requiresPhysicalScanToRedeem: true,
      canRegisterPhysicalBand: false,
      canManageBandLifecycle: false,
      canDirectDelete: false,
      canViewSystemLogs: false,
    },
  },
  supplier: {
    modules: [
      'dashboard',
      'bookings',
      'schedule',
      'live-inventory',
      'all-tours',
      'payouts',
    ],
    capabilities: {
      canRedeemBand: false,
      requiresPhysicalScanToRedeem: true,
      canRegisterPhysicalBand: false,
      canManageBandLifecycle: false,
      canDirectDelete: false,
      canViewSystemLogs: false,
    },
  },
  agent: {
    modules: [
      'dashboard',
      'bookings',
      'payouts',
    ],
    capabilities: {
      canRedeemBand: false,
      requiresPhysicalScanToRedeem: true,
      canRegisterPhysicalBand: false,
      canManageBandLifecycle: false,
      canDirectDelete: false,
      canViewSystemLogs: false,
    },
  },
};

const RBAC_STORAGE_KEY = 'caspla_rbac_matrix_v9';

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
  const out: RbacMatrixConfig = { ...DEFAULT_RBAC_MATRIX };
  (Object.keys(DEFAULT_RBAC_MATRIX) as ConfigurableRole[]).forEach((role) => {
    const incoming = (partial as any)[role];
    if (incoming && typeof incoming === 'object') {
      out[role] = {
        modules: Array.isArray(incoming.modules)
          ? incoming.modules
          : DEFAULT_RBAC_MATRIX[role].modules,
        capabilities: {
          ...DEFAULT_RBAC_MATRIX[role].capabilities,
          ...(incoming.capabilities || {}),
        },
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
    allowed.add(modId);
    const found = RBAC_MENU_MODULES.find((m) => m.id === modId);
    if (found) {
      found.includedMenuIds.forEach((id) => allowed.add(id));
    }
  }
  // Always ensure supplier/agent can edit their company profile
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
  'watersport_staff',
  'boat_staff',
  'fnb_staff',
  'tour_staff',
  'package_staff',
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
  if (norm === 'package_staff') return 'module-package';
  if (norm === 'tour_staff') return 'module-tour';
  if (norm === 'watersport_staff') return 'module-watersport';
  if (norm === 'boat_staff') return 'module-boat';
  if (norm === 'fnb_staff') return 'module-fnb';
  if (norm === 'field' || norm === 'operator') return 'nfc-station';
  if (norm === 'counter') return 'plugin-pos';
  if (norm === 'accounting') return 'acc-dashboard';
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
      return norm === 'field' || norm === 'operator' ? 'nfc-station' : 'nfc-bands';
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
