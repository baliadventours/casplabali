import { UserProfile, UserRole } from '../types';

export type NormalizedRole =
  | 'boss'
  | 'manager'
  | 'reservation'
  | 'field'
  | 'accounting'
  | 'tour_operation'
  | 'supplier'
  | 'agent'
  | 'customer';

const MASTER_ADMIN_EMAILS = new Set([
  'baliadventours@gmail.com',
  'admin@tripbone.com',
  'kuotabox@gmail.com',
]);

export function normalizeRole(
  role?: string | null,
  email?: string | null
): NormalizedRole {
  const cleanEmail = (email || '').trim().toLowerCase();
  const envAdmin = (import.meta.env.VITE_ADMIN_EMAIL || 'baliadventours@gmail.com')
    .trim()
    .toLowerCase();
  if (cleanEmail && (MASTER_ADMIN_EMAILS.has(cleanEmail) || cleanEmail === envAdmin)) {
    return 'boss';
  }
  switch ((role || '').toLowerCase()) {
    case 'admin':
    case 'boss':
      return 'boss';
    case 'manager':
      return 'manager';
    case 'reservation':
      return 'reservation';
    case 'field':
      return 'field';
    case 'accounting':
      return 'accounting';
    case 'tour_operation':
      return 'tour_operation';
    case 'supplier':
      return 'supplier';
    case 'agent':
      return 'agent';
    default:
      return 'customer';
  }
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

export function canDirectDelete(role?: string | null, email?: string | null): boolean {
  return isManagerOrBoss(role, email);
}

export function isStaffDashboardRole(
  role?: string | null,
  email?: string | null
): boolean {
  return normalizeRole(role, email) !== 'customer';
}

export function canViewSystemLogs(role?: string | null, email?: string | null): boolean {
  return isManagerOrBoss(role, email);
}

export interface RoleDefinitionMeta {
  value: UserRole;
  label: string;
  shortLabel: string;
  description: string;
  badgeClass: string;
  permissions: string[];
  landingMenu: string;
}

export const STAFF_ROLES_META: RoleDefinitionMeta[] = [
  {
    value: 'boss',
    label: 'Boss (Superadmin)',
    shortLabel: 'Boss',
    description: 'Executive business summary, revenue intelligence & full governance',
    badgeClass: 'bg-[#FDF4EF] text-[#9A3412]',
    landingMenu: 'dashboard',
    permissions: [
      'Executive business operation & financial summary',
      'Full access to all modules, settings & backup',
      'Direct delete & Manager Delete Approval authority',
      'Full access to User & System Audit Logs',
      'Manage staff accounts & access roles',
    ],
  },
  {
    value: 'manager',
    label: 'Manager',
    shortLabel: 'Manager',
    description: 'Operational command view across bookings, NFC, catalog & staff',
    badgeClass: 'bg-slate-900 text-white',
    landingMenu: 'dashboard',
    permissions: [
      'Operational mode dashboard overview & daily queues',
      'Approve or reject staff delete requests across modules',
      'Read & audit User and System Activity Logs',
      'Full operational control of Bookings, NFC, Tours & CRM',
      'Direct delete authority across operational records',
    ],
  },
  {
    value: 'reservation',
    label: 'Reservation',
    shortLabel: 'Reservation',
    description: 'Check reservations, dispatch departures & write NFC wristbands',
    badgeClass: 'bg-sky-50 text-sky-700',
    landingMenu: 'dashboard',
    permissions: [
      'View & update reservations, schedules & OTA imports',
      'Write NFC wristbands one-by-one from Today Tasks',
      'Manage wristband stock & guide dispatch',
      'Delete requests routed for Manager approval',
    ],
  },
  {
    value: 'field',
    label: 'Field Role',
    shortLabel: 'Field',
    description: 'Pier & venue NFC reader, check-in, redeem & points terminal',
    badgeClass: 'bg-emerald-50 text-emerald-700',
    landingMenu: 'nfc-read',
    permissions: [
      'Scan & read guest NFC wristbands at gates/venues',
      'Redeem boat passes, tours, activities & meals',
      'Top up points, add extras & process point balance',
      'View daily arrival manifest & NFC activity timeline',
    ],
  },
  {
    value: 'accounting',
    label: 'Accounting',
    shortLabel: 'Accounting',
    description: 'Accounting ledger, payouts, reports (Manager approval for deletes)',
    badgeClass: 'bg-amber-50 text-amber-800',
    landingMenu: 'plugin-accounting',
    permissions: [
      'Access Double-Entry Accounting, Sales & Commissions',
      'Manage Vendor Bills, Agent Payouts & Financial Reports',
      'Inspect NFC cashless settlements & promo coupons',
      'Delete operations automatically submit Manager approval requests',
    ],
  },
  {
    value: 'tour_operation',
    label: 'Tour Operation',
    shortLabel: 'Tour Ops',
    description: 'Add & edit tour packages, activities, meals, rentals & capacity',
    badgeClass: 'bg-violet-50 text-violet-700',
    landingMenu: 'all-tours',
    permissions: [
      'Create & edit Tours, Packages, Timeslots & Transports',
      'Manage Watersport Activities, Meals, Rentals & Merch',
      'Update live boat & venue slot capacities',
      'Delete operations require Manager approval',
    ],
  },
];

export const ALL_ROLE_BADGE_MAP: Record<string, { label: string; badgeClass: string }> = {
  boss: { label: 'Boss (Superadmin)', badgeClass: 'bg-[#FDF4EF] text-[#9A3412]' },
  admin: { label: 'Boss (Superadmin)', badgeClass: 'bg-[#FDF4EF] text-[#9A3412]' },
  manager: { label: 'Manager', badgeClass: 'bg-slate-900 text-white' },
  reservation: { label: 'Reservation', badgeClass: 'bg-sky-50 text-sky-700' },
  field: { label: 'Field Role', badgeClass: 'bg-emerald-50 text-emerald-700' },
  accounting: { label: 'Accounting', badgeClass: 'bg-amber-50 text-amber-800' },
  tour_operation: { label: 'Tour Operation', badgeClass: 'bg-violet-50 text-violet-700' },
  supplier: { label: 'Supplier', badgeClass: 'bg-purple-50 text-purple-700' },
  agent: { label: 'Travel Agent', badgeClass: 'bg-blue-50 text-blue-700' },
  customer: { label: 'Customer', badgeClass: 'bg-slate-100 text-slate-600' },
};

export function getRoleDisplayLabel(role?: string | null, email?: string | null): string {
  const norm = normalizeRole(role, email);
  return ALL_ROLE_BADGE_MAP[norm]?.label || 'Operations';
}

const ROLE_MENU_ALLOWLIST: Record<Exclude<NormalizedRole, 'boss' | 'customer'>, Set<string>> = {
  manager: new Set([
    'dashboard',
    'analytics',
    'google-analytics',
    'bookings',
    'schedule',
    'plugin-pos',
    'plugin-kiosk',
    'import-bookings',
    'plugin-ota',
    'nfc-station',
    'nfc-write',
    'nfc-read',
    'nfc-bands',
    'nfc-activity',
    'plugin-rfid',
    'all-tours',
    'tours',
    'live-inventory',
    'timeslots',
    'categories',
    'locations',
    'labels',
    'transports',
    'inventory-manager',
    'inventory-activities',
    'inventory-meals',
    'inventory-rentals',
    'inventory-merchandise',
    'addons',
    'urgency-points',
    'plugin-accounting',
    'payouts',
    'reports',
    'coupons',
    'plugin-crm',
    'inquiries',
    'tickets',
    'reviews',
    'blog',
    'pages',
    'popups-manager',
    'ai-hub',
    'users',
    'users-admins',
    'users-suppliers',
    'users-agents',
    'users-customers',
    'guides',
    'access-roles',
    'system-logs',
  ]),
  reservation: new Set([
    'dashboard',
    'bookings',
    'schedule',
    'import-bookings',
    'inquiries',
    'guides',
    'nfc-station',
    'nfc-write',
    'nfc-bands',
    'nfc-activity',
    'live-inventory',
    'users-customers',
  ]),
  field: new Set([
    'dashboard',
    'nfc-station',
    'nfc-read',
    'nfc-activity',
    'schedule',
    'plugin-rfid',
  ]),
  accounting: new Set([
    'dashboard',
    'plugin-accounting',
    'payouts',
    'reports',
    'coupons',
    'bookings',
    'nfc-station',
    'nfc-activity',
    'users-customers',
  ]),
  tour_operation: new Set([
    'dashboard',
    'all-tours',
    'tours',
    'live-inventory',
    'timeslots',
    'categories',
    'locations',
    'labels',
    'transports',
    'addons',
    'urgency-points',
    'inventory-manager',
    'inventory-activities',
    'inventory-meals',
    'inventory-rentals',
    'inventory-merchandise',
  ]),
  supplier: new Set([
    'dashboard',
    'bookings',
    'schedule',
    'all-tours',
    'tours',
    'live-inventory',
    'inventory-manager',
    'inventory-activities',
    'inventory-meals',
    'inventory-rentals',
    'inventory-merchandise',
    'payouts',
    'reports',
    'guides',
    'company-profile',
  ]),
  agent: new Set([
    'dashboard',
    'bookings',
    'payouts',
    'reports',
    'company-profile',
  ]),
};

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
  return ROLE_MENU_ALLOWLIST[norm].has(menuId);
}

export function getDefaultMenuForRole(
  role?: string | null,
  email?: string | null
): string {
  const norm = normalizeRole(role, email);
  if (norm === 'field') return 'nfc-read';
  if (norm === 'accounting') return 'dashboard';
  if (norm === 'tour_operation') return 'dashboard';
  if (norm === 'reservation') return 'dashboard';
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
      return norm === 'field' ? 'nfc-read' : 'nfc-bands';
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
