import React, { useEffect, useMemo, useState } from 'react';
import {
  BarChart3,
  BookOpen,
  Boxes,
  Briefcase,
  Building2,
  CalendarCheck,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  Compass,
  FileBarChart2,
  FileSpreadsheet,
  FileText,
  HandCoins,
  Landmark,
  Layers,
  LayoutDashboard,
  LogOut,
  Package,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Radio,
  Receipt,
  ScanLine,
  Settings,
  ShieldCheck,
  Ship,
  ShoppingCart,
  SlidersHorizontal,
  Truck,
  Users,
  UtensilsCrossed,
  Wallet,
  WalletCards,
  Waves,
  X,
} from 'lucide-react';
import { cn } from '../../lib/utils';
import {
  canAccessMenu,
  getRoleDisplayLabel,
  NormalizedRole,
  normalizeRole,
} from '../../lib/rbac';
import { isAccountingSectionId } from './EnterpriseAccounting/accountingSchema';

export interface SidebarMenuChild {
  id: string;
  label: string;
  hidden?: boolean;
  count?: number;
}

export interface SidebarMenuItem {
  id: string;
  label: string;
  section?: 'operational' | 'system';
  icon?: React.ComponentType<{ className?: string }>;
  hidden?: boolean;
  count?: number;
  children?: SidebarMenuChild[];
}

interface FlatNavItem {
  id: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  count?: number;
  matchIds?: string[];
}

interface AdminSidebarProps {
  menuItems: SidebarMenuItem[];
  activeMenu: string;
  expandedMenu: string | null;
  setExpandedMenu: (id: string | null) => void;
  isSidebarOpen: boolean;
  setIsSidebarOpen: (open: boolean) => void;
  onSelectMenu: (menuId: string, parentGroupId?: string | null) => void;
  onLogout: () => void;
  userRole?: string;
  effectiveRole?: NormalizedRole;
  realRole?: NormalizedRole;
  availableRoleViews?: Array<{ id: NormalizedRole; label: string }>;
  onSelectRoleView?: (role: NormalizedRole) => void;
  userName?: string | null;
  userEmail?: string | null;
  userPhotoUrl?: string | null;
  pendingBookingsCount?: number;
  pendingAgentPaymentsCount?: number;
  pendingApprovalsCount?: number;
  newInquiriesCount?: number;
}

function getInitials(name?: string | null, email?: string | null): string {
  const source = (name || email || 'CB').trim();
  const parts = source.split(/[\s@._-]+/).filter(Boolean);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

const ACCOUNTING_ITEMS: FlatNavItem[] = [
  { id: 'acc-dashboard', label: 'Dashboard', icon: LayoutDashboard, matchIds: ['acc-dashboard', 'plugin-accounting'] },
  { id: 'acc-gl', label: 'General Ledger', icon: BookOpen },
  { id: 'acc-cashbank', label: 'Cash & Bank', icon: Landmark },
  { id: 'acc-sales-ar', label: 'Sales & AR', icon: Receipt },
  { id: 'acc-purchases-ap', label: 'Purchases & AP', icon: Truck },
  { id: 'acc-inventory', label: 'Inventory', icon: Boxes },
  { id: 'acc-fixed-assets', label: 'Fixed Assets', icon: Building2, matchIds: ['acc-fixed-assets', 'fixed-assets'] },
  { id: 'acc-tax', label: 'Indonesian Taxation', icon: FileSpreadsheet },
  { id: 'acc-reports', label: 'Reports', icon: FileBarChart2, matchIds: ['acc-reports', 'reports'] },
  { id: 'acc-settings', label: 'Settings & Utilities', icon: SlidersHorizontal },
];

export default function AdminSidebar({
  activeMenu,
  isSidebarOpen,
  setIsSidebarOpen,
  onSelectMenu,
  onLogout,
  userRole,
  effectiveRole: propEffectiveRole,
  realRole: propRealRole,
  availableRoleViews = [],
  onSelectRoleView,
  userName,
  userEmail,
  userPhotoUrl,
  pendingBookingsCount = 0,
  pendingAgentPaymentsCount = 0,
}: AdminSidebarProps) {
  const resolvedRealRole: NormalizedRole =
    propRealRole || normalizeRole(userRole, userEmail);
  const resolvedEffectiveRole: NormalizedRole =
    propEffectiveRole || resolvedRealRole;

  const [avatarFailed, setAvatarFailed] = useState(false);
  const [operationExpanded, setOperationExpanded] = useState<boolean>(true);
  const [productsExpanded, setProductsExpanded] = useState<boolean>(true);
  const [accountingExpanded, setAccountingExpanded] = useState<boolean>(
    () =>
      isAccountingSectionId(activeMenu) ||
      activeMenu === 'plugin-accounting' ||
      resolvedEffectiveRole === 'accounting'
  );
  const [userMgmtExpanded, setUserMgmtExpanded] = useState<boolean>(true);

  useEffect(() => {
    if (
      [
        'bookings',
        'import-bookings',
        'schedule',
        'live-inventory',
        'invoices',
        'agent-payments',
        'transactions',
        'nfc-bands',
        'nfc-write',
        'nfc-activity',
        'plugin-rfid',
        'plugin-pos',
        'nfc-station',
        'nfc-read',
        'agents',
        'payouts',
      ].includes(activeMenu)
    ) {
      setOperationExpanded(true);
    }
    if (
      [
        'module-package',
        'module-tour',
        'all-tours',
        'tours',
        'module-boat',
        'module-watersport',
        'inventory-activities',
        'inventory-rentals',
        'module-fnb',
        'restaurant-fnb',
        'inventory-meals',
      ].includes(activeMenu)
    ) {
      setProductsExpanded(true);
    }
    if (
      isAccountingSectionId(activeMenu) ||
      activeMenu === 'plugin-accounting' ||
      resolvedEffectiveRole === 'accounting'
    ) {
      setAccountingExpanded(true);
    }
    if (
      [
        'users',
        'users-admins',
        'users-customers',
        'users-agents',
        'users-suppliers',
        'access-roles',
      ].includes(activeMenu)
    ) {
      setUserMgmtExpanded(true);
    }
  }, [activeMenu, resolvedEffectiveRole]);

  const isPreviewingRole = resolvedEffectiveRole !== resolvedRealRole;
  const emailForRoleCheck = isPreviewingRole ? undefined : userEmail;
  const roleLabel = getRoleDisplayLabel(resolvedEffectiveRole, emailForRoleCheck);
  const displayName = userName?.trim() || userEmail?.split('@')[0] || 'Caspla Staff';
  const initials = getInitials(userName, userEmail);

  // Build exact reformatted navigation hierarchy:
  // Overview | Operation (Booking, Wristband, Agent) | Products (Tour/Package, Watersport, Boat, F&B) |
  // Accounting (10 modules) | Point of Sales | Band Scanner | Setting
  const sections = useMemo(() => {
    const role = resolvedEffectiveRole;
    const allow = (id: string) => canAccessMenu(id, role, emailForRoleCheck);

    const isCategoryStaff =
      role === 'tour_staff' ||
      role === 'watersport_staff' ||
      role === 'boat_staff' ||
      role === 'fnb_staff';

    // 1. Overview (Advanced business summary)
    const overviewItem: FlatNavItem | null =
      !isCategoryStaff && role !== 'counter' && allow('dashboard')
        ? {
            id: 'dashboard',
            label: 'Overview',
            icon: BarChart3,
            matchIds: ['dashboard', 'analytics', 'google-analytics'],
          }
        : null;

    // 2. Operation: Booking, Wristband, Agent / Payouts
    const operationItems: FlatNavItem[] = [];
    if (allow('bookings')) {
      operationItems.push({
        id: 'bookings',
        label: role === 'agent' ? 'My Bookings' : 'Booking',
        icon: CalendarCheck,
        count: pendingBookingsCount > 0 ? pendingBookingsCount : undefined,
        matchIds: ['bookings', 'import-bookings', 'schedule', 'live-inventory'],
      });
    }
    if (allow('invoices')) {
      operationItems.push({
        id: 'invoices',
        label: 'Invoice',
        icon: FileText,
        matchIds: ['invoices'],
      });
    }
    if (allow('agent-payments')) {
      operationItems.push({
        id: 'agent-payments',
        label: 'Agent Payments',
        icon: WalletCards,
        count: pendingAgentPaymentsCount > 0 ? pendingAgentPaymentsCount : undefined,
        matchIds: ['agent-payments'],
      });
    }
    if (allow('transactions')) {
      operationItems.push({
        id: 'transactions',
        label: 'Transactions',
        icon: Receipt,
        matchIds: ['transactions'],
      });
    }
    if (allow('nfc-bands')) {
      operationItems.push({
        id: role === 'ticketing_staff' && allow('nfc-write') ? 'nfc-write' : 'nfc-bands',
        label: role === 'band_inventory_staff' ? 'Band Inventory' : 'Wristband',
        icon: Radio,
        matchIds: ['nfc-bands', 'nfc-write', 'nfc-activity', 'plugin-rfid'],
      });
    } else if (allow('nfc-write')) {
      operationItems.push({
        id: 'nfc-write',
        label: 'Write Band',
        icon: Radio,
        matchIds: ['nfc-write'],
      });
    }
    if (allow('plugin-pos') && role !== 'accounting') {
      operationItems.push({
        id: 'plugin-pos',
        label: role === 'fnb_staff' ? 'Restaurant POS' : 'Point of Sales',
        icon: ShoppingCart,
        matchIds: ['plugin-pos'],
      });
    }
    // Only show Scan & Redeem inside Operation for dedicated field/counter roles;
    // Super Admin, Manager & Wristband staff already have the header "Scan & Redeem" action.
    if (
      allow('nfc-station') &&
      (role === 'counter' ||
        role === 'boat_staff' ||
        role === 'watersport_staff' ||
        role === 'tour_staff' ||
        role === 'fnb_staff')
    ) {
      operationItems.push({
        id: 'nfc-station',
        label: 'Scan & Redeem',
        icon: ScanLine,
        matchIds: ['nfc-station', 'nfc-read'],
      });
    }
    if ((allow('agents') || allow('payouts')) && role !== 'agent') {
      operationItems.push({
        id: 'agents',
        label: 'Agent',
        icon: HandCoins,
        matchIds: ['agents', 'payouts', 'users-agents'],
      });
    } else if (role === 'agent' && allow('payouts')) {
      operationItems.push({
        id: 'payouts',
        label: 'Payouts',
        icon: HandCoins,
        matchIds: ['payouts'],
      });
    }

    // 3. Products: Tour, Boat, Watersport, F&B (+ Restaurant Order hub for F&B)
    const allProductItems: FlatNavItem[] = [
      {
        id: 'module-package',
        label: 'Package',
        icon: Package,
        matchIds: ['module-package'],
      },
      {
        id: 'module-tour',
        label: 'Tour',
        icon: Compass,
        matchIds: ['module-tour', 'all-tours', 'tours'],
      },
      {
        id: 'module-boat',
        label: 'Boat',
        icon: Ship,
        matchIds: ['module-boat'],
      },
      {
        id: 'module-watersport',
        label: 'Watersport',
        icon: Waves,
        matchIds: ['module-watersport', 'inventory-activities', 'inventory-rentals'],
      },
      {
        id: 'module-fnb',
        label: 'F&B',
        icon: UtensilsCrossed,
        matchIds: ['module-fnb', 'restaurant-fnb', 'inventory-meals'],
      },
    ];
    const productItems = allProductItems.filter((item) => allow(item.id));
    if (role === 'fnb_staff' && allow('restaurant-fnb')) {
      productItems.push({
        id: 'restaurant-fnb',
        label: 'Restaurant F&B',
        icon: UtensilsCrossed,
        matchIds: ['restaurant-fnb'],
      });
    }

    // 4. Accounting (filtered by role — remove duplicate Dashboard, Inventory & Settings for Accounting role)
    const showAccounting = allow('acc-dashboard') || allow('plugin-accounting');
    const visibleAccountingItems = ACCOUNTING_ITEMS.filter((item) => {
      if (role === 'accounting') {
        if (item.id === 'acc-dashboard' || item.id === 'acc-inventory' || item.id === 'acc-settings') {
          return false;
        }
      }
      return allow(item.id);
    });

    // 5. Fallback target flags (Point of Sales & Scan & Redeem now live in Operation / Top bar)
    const canOpenPos = allow('plugin-pos') && role !== 'accounting';
    const canOpenScanner = allow('nfc-station') && role !== 'accounting';

    // 6. User Management (User List with filter + Role Management)
    const userManagementItems: FlatNavItem[] = [];
    if (allow('users-admins')) {
      userManagementItems.push({
        id: 'users-admins',
        label: 'User List',
        icon: Users,
        matchIds: ['users', 'users-admins', 'users-customers', 'users-agents', 'users-suppliers'],
      });
    }
    if (allow('access-roles')) {
      userManagementItems.push({
        id: 'access-roles',
        label: 'Role Management',
        icon: ShieldCheck,
        matchIds: ['access-roles'],
      });
    }

    // 7. Setting (consolidated workspace for Super Admin / Manager)
    const settingItem: FlatNavItem | null = allow('general-settings')
      ? {
          id: 'general-settings',
          label: 'Setting',
          icon: Settings,
          matchIds: [
            'general-settings',
            'ota-settings',
            'payment-settings',
            'communication',
            'plugin-marketplace',
            'enterprise-plugins',
            'backup',
            'system-logs',
            'blog',
            'pages',
            'popups-manager',
            'reviews',
            'users-customers',
          ],
        }
      : null;

    return {
      overviewItem,
      operationItems,
      productItems,
      showAccounting,
      visibleAccountingItems,
      canOpenPos,
      canOpenScanner,
      userManagementItems,
      settingItem,
    };
  }, [resolvedEffectiveRole, emailForRoleCheck, pendingBookingsCount, pendingAgentPaymentsCount]);

  const isNavItemActive = (item: FlatNavItem): boolean => {
    if (activeMenu === item.id) return true;
    if (item.matchIds && item.matchIds.includes(activeMenu)) return true;
    return false;
  };

  const activeRoleIndex = Math.max(
    1,
    availableRoleViews.findIndex((r) => r.id === resolvedEffectiveRole) + 1
  );

  const renderNavItem = (item: FlatNavItem, compact = false) => {
    const Icon = item.icon;
    const isActive = isNavItemActive(item);

    if (!isSidebarOpen) {
      return (
        <div key={item.id} className="flex justify-center">
          <button
            type="button"
            onClick={() => onSelectMenu(item.id, null)}
            title={item.label}
            aria-label={item.label}
            className={cn(
              'h-10 w-10 rounded-xl flex items-center justify-center transition-colors cursor-pointer relative',
              isActive
                ? 'bg-[#EAE8E1] text-slate-950 font-semibold'
                : 'text-slate-600 hover:bg-[#EFECE6] hover:text-slate-950'
            )}
          >
            <Icon className="h-[18px] w-[18px] shrink-0" />
            {item.count !== undefined && item.count > 0 && (
              <span className="absolute -top-1 -right-1 min-w-[16px] h-[16px] px-1 rounded-full bg-slate-900 text-white text-[10px] font-bold flex items-center justify-center tabular-nums">
                {item.count > 99 ? '99+' : item.count}
              </span>
            )}
          </button>
        </div>
      );
    }

    return (
      <button
        key={item.id}
        type="button"
        onClick={() => onSelectMenu(item.id, null)}
        className={cn(
          'w-full flex items-center gap-2.5 rounded-xl transition-colors cursor-pointer text-left',
          compact ? 'min-h-[34px] px-3 py-1.5 text-[13px]' : 'min-h-[38px] px-3 py-2 text-[14px]',
          isActive
            ? 'bg-[#EAE8E1] text-slate-950 font-semibold'
            : 'text-slate-700 font-medium hover:bg-[#EFECE6]/80 hover:text-slate-950'
        )}
      >
        <Icon
          className={cn(
            compact ? 'h-[15px] w-[15px]' : 'h-[17px] w-[17px]',
            'shrink-0',
            isActive ? 'text-[#0F766E]' : 'text-slate-500'
          )}
        />
        <span className="truncate flex-1">{item.label}</span>
        {item.count !== undefined && item.count > 0 && (
          <span
            className={cn(
              'text-xs font-semibold tabular-nums shrink-0',
              isActive ? 'text-slate-900' : 'text-slate-500'
            )}
          >
            {item.count}
          </span>
        )}
      </button>
    );
  };

  const renderDivider = () =>
    isSidebarOpen ? (
      <div className="my-2.5 border-t border-[#E8E6E1]" />
    ) : (
      <div className="my-2 mx-2 border-t border-[#E8E6E1]" />
    );

  const isAnyAccountingActive =
    isAccountingSectionId(activeMenu) || activeMenu === 'plugin-accounting';

  return (
    <>
      {/* Mobile Backdrop */}
      {isSidebarOpen && (
        <div
          onClick={() => setIsSidebarOpen(false)}
          className="md:hidden fixed inset-0 bg-slate-950/30 z-45 transition-opacity backdrop-blur-xs"
          aria-hidden="true"
        />
      )}

      <aside
        className={cn(
          'fixed inset-y-0 left-0 z-50 bg-[#F7F6F2] border-r border-[#E8E6E1] transition-all duration-200 ease-out flex flex-col select-none',
          isSidebarOpen
            ? 'w-[264px] md:w-[252px] translate-x-0 shadow-xl md:shadow-none'
            : 'w-[72px] -translate-x-full md:translate-x-0'
        )}
      >
        {/* Top Brand Row */}
        <div
          className={cn(
            'pt-4 pb-2 shrink-0 flex items-center',
            isSidebarOpen ? 'px-4 justify-between gap-2' : 'px-2 justify-center'
          )}
        >
          {isSidebarOpen ? (
            <>
              <button
                type="button"
                onClick={() =>
                  onSelectMenu(
                    sections.overviewItem
                      ? 'dashboard'
                      : sections.canOpenPos
                      ? 'plugin-pos'
                      : sections.canOpenScanner
                      ? 'nfc-station'
                      : sections.showAccounting
                      ? 'acc-dashboard'
                      : 'bookings',
                    null
                  )
                }
                className="flex items-center gap-2 min-w-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-slate-900 rounded-lg py-0.5"
                title="Caspla Bali Operations"
              >
                <span className="text-[19px] font-bold text-slate-950 tracking-tight truncate">
                  caspla
                </span>
              </button>

              <div className="flex items-center gap-1 shrink-0">
                {sections.operationItems.some((item) => item.id === 'bookings') &&
                  resolvedEffectiveRole !== 'accounting' && (
                    <button
                      type="button"
                      onClick={() => onSelectMenu('bookings', null)}
                      title="New Booking"
                      aria-label="New Booking"
                      className="h-8 w-8 flex items-center justify-center rounded-lg text-slate-600 hover:text-slate-950 hover:bg-[#EAE8E1] transition-colors cursor-pointer"
                    >
                      <Plus className="h-4 w-4" />
                    </button>
                  )}
                <button
                  type="button"
                  onClick={() => setIsSidebarOpen(false)}
                  aria-label="Collapse sidebar"
                  title="Collapse sidebar"
                  className="hidden md:flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:text-slate-950 hover:bg-[#EAE8E1] transition-colors cursor-pointer"
                >
                  <PanelLeftClose className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setIsSidebarOpen(false)}
                  aria-label="Close navigation"
                  className="md:hidden h-8 w-8 flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-950 hover:bg-[#EAE8E1] transition-colors cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </>
          ) : (
            <button
              type="button"
              onClick={() => setIsSidebarOpen(true)}
              aria-label="Expand sidebar"
              title="Expand sidebar"
              className="h-10 w-10 rounded-xl border border-[#E6E4DD] bg-white text-slate-700 hover:bg-slate-950 hover:text-white transition-colors flex items-center justify-center cursor-pointer shadow-2xs"
            >
              <PanelLeftOpen className="h-4 w-4" />
            </button>
          )}
        </div>

        {/* Workspace / Role Selector */}
        {isSidebarOpen && (
          <div className="px-3 pb-2">
            {availableRoleViews.length > 1 && onSelectRoleView ? (
              <div className="relative">
                <div className="w-full bg-white border border-[#E6E4DD] rounded-xl px-3 py-2 shadow-2xs flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="h-2.5 w-2.5 rounded-full bg-emerald-500 shrink-0" />
                    <span className="text-[13px] font-semibold text-slate-900 truncate">
                      {roleLabel}
                    </span>
                  </div>
                  <div className="flex items-center gap-1 text-[11px] font-semibold text-slate-400 tabular-nums shrink-0">
                    <span>
                      {activeRoleIndex}/{availableRoleViews.length}
                    </span>
                    <ChevronsUpDown className="h-3.5 w-3.5 text-slate-400" />
                  </div>
                </div>
                <select
                  aria-label="Switch workspace role view"
                  value={resolvedEffectiveRole}
                  onChange={(e) => onSelectRoleView(e.target.value as NormalizedRole)}
                  className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                >
                  {availableRoleViews.map((rv) => (
                    <option key={rv.id} value={rv.id}>
                      Role View: {rv.label}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <div className="w-full bg-white border border-[#E6E4DD] rounded-xl px-3 py-2 shadow-2xs flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="h-2.5 w-2.5 rounded-full bg-emerald-500 shrink-0" />
                  <span className="text-[13px] font-semibold text-slate-900 truncate">
                    CasplaBali.com
                  </span>
                </div>
                <span className="text-[11px] font-semibold text-slate-400 truncate">
                  {roleLabel}
                </span>
              </div>
            )}
          </div>
        )}

        {/* Navigation Menu */}
        <nav
          aria-label="Main navigation"
          className={cn(
            'flex-1 overflow-y-auto scrollbar-hide',
            isSidebarOpen ? 'px-3 py-2' : 'px-2 py-3 space-y-1.5'
          )}
        >
          {/* 1. OVERVIEW */}
          {sections.overviewItem && (
            <div className="space-y-0.5">
              {renderNavItem(sections.overviewItem)}
            </div>
          )}

          {/* 2. OPERATION (Collapsible) */}
          {sections.operationItems.length > 0 && (
            <>
              {sections.overviewItem && renderDivider()}
              <div className="space-y-0.5">
                {isSidebarOpen ? (
                  <>
                    <button
                      type="button"
                      onClick={() => setOperationExpanded((prev) => !prev)}
                      aria-expanded={operationExpanded}
                      className={cn(
                        'w-full min-h-[36px] flex items-center justify-between px-3 py-1.5 rounded-xl text-[13px] font-bold uppercase tracking-wider transition-colors cursor-pointer',
                        sections.operationItems.some((item) => isNavItemActive(item))
                          ? 'text-[#0F766E]'
                          : 'text-slate-500 hover:text-slate-900 hover:bg-[#EFECE6]/70'
                      )}
                    >
                      <span className="flex items-center gap-2">
                        <Briefcase className="h-4 w-4" />
                        <span>{resolvedEffectiveRole === 'accounting' ? 'Billing' : 'Operation'}</span>
                      </span>
                      {operationExpanded ? (
                        <ChevronDown className="h-4 w-4" />
                      ) : (
                        <ChevronRight className="h-4 w-4" />
                      )}
                    </button>

                    {operationExpanded && (
                      <div className="pl-2 space-y-0.5 pt-0.5">
                        {sections.operationItems.map((item) => renderNavItem(item, true))}
                      </div>
                    )}
                  </>
                ) : (
                  sections.operationItems.map((item) => renderNavItem(item))
                )}
              </div>
            </>
          )}

          {/* 3. PRODUCTS (Collapsible) */}
          {sections.productItems.length > 0 && (
            <>
              {(sections.overviewItem || sections.operationItems.length > 0) && renderDivider()}
              <div className="space-y-0.5">
                {isSidebarOpen ? (
                  <>
                    <button
                      type="button"
                      onClick={() => setProductsExpanded((prev) => !prev)}
                      aria-expanded={productsExpanded}
                      className={cn(
                        'w-full min-h-[36px] flex items-center justify-between px-3 py-1.5 rounded-xl text-[13px] font-bold uppercase tracking-wider transition-colors cursor-pointer',
                        sections.productItems.some((item) => isNavItemActive(item))
                          ? 'text-[#0F766E]'
                          : 'text-slate-500 hover:text-slate-900 hover:bg-[#EFECE6]/70'
                      )}
                    >
                      <span className="flex items-center gap-2">
                        <Layers className="h-4 w-4" />
                        <span>Products</span>
                      </span>
                      {productsExpanded ? (
                        <ChevronDown className="h-4 w-4" />
                      ) : (
                        <ChevronRight className="h-4 w-4" />
                      )}
                    </button>

                    {productsExpanded && (
                      <div className="pl-2 space-y-0.5 pt-0.5">
                        {sections.productItems.map((item) => renderNavItem(item, true))}
                      </div>
                    )}
                  </>
                ) : (
                  sections.productItems.map((item) => renderNavItem(item))
                )}
              </div>
            </>
          )}

          {/* 4. ACCOUNTING (10-Module Indonesian Suite) */}
          {sections.showAccounting && (
            <>
              {renderDivider()}
              <div className="space-y-0.5">
                {isSidebarOpen ? (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        const defaultAccTarget =
                          sections.visibleAccountingItems[0]?.id || 'acc-gl';
                        if (!accountingExpanded) {
                          setAccountingExpanded(true);
                          if (!isAnyAccountingActive) onSelectMenu(defaultAccTarget, null);
                        } else {
                          setAccountingExpanded(false);
                        }
                      }}
                      className={cn(
                        'w-full min-h-[36px] flex items-center justify-between px-3 py-1.5 rounded-xl text-[13px] font-bold uppercase tracking-wider transition-colors cursor-pointer',
                        isAnyAccountingActive
                          ? 'text-[#0F766E]'
                          : 'text-slate-500 hover:text-slate-900 hover:bg-[#EFECE6]/70'
                      )}
                    >
                      <span className="flex items-center gap-2">
                        <Wallet className="h-4 w-4" />
                        <span>Accounting</span>
                      </span>
                      {accountingExpanded ? (
                        <ChevronDown className="h-4 w-4" />
                      ) : (
                        <ChevronRight className="h-4 w-4" />
                      )}
                    </button>

                    {accountingExpanded && (
                      <div className="pl-2 space-y-0.5 pt-0.5">
                        {sections.visibleAccountingItems.map((item) => renderNavItem(item, true))}
                      </div>
                    )}
                  </>
                ) : (
                  <div className="flex justify-center">
                    <button
                      type="button"
                      onClick={() =>
                        onSelectMenu(sections.visibleAccountingItems[0]?.id || 'acc-gl', null)
                      }
                      title="Accounting"
                      aria-label="Accounting"
                      className={cn(
                        'h-10 w-10 rounded-xl flex items-center justify-center transition-colors cursor-pointer',
                        isAnyAccountingActive
                          ? 'bg-[#EAE8E1] text-[#0F766E] font-semibold'
                          : 'text-slate-600 hover:bg-[#EFECE6] hover:text-slate-950'
                      )}
                    >
                      <Wallet className="h-[18px] w-[18px]" />
                    </button>
                  </div>
                )}
              </div>
            </>
          )}

          {/* 7. USER MANAGEMENT (User List + Role Management) */}
          {sections.userManagementItems.length > 0 && (
            <>
              {renderDivider()}
              <div className="space-y-0.5">
                {isSidebarOpen ? (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        if (!userMgmtExpanded) {
                          setUserMgmtExpanded(true);
                          if (!sections.userManagementItems.some((item) => isNavItemActive(item))) {
                            onSelectMenu(sections.userManagementItems[0].id, null);
                          }
                        } else {
                          setUserMgmtExpanded(false);
                        }
                      }}
                      className={cn(
                        'w-full min-h-[36px] flex items-center justify-between px-3 py-1.5 rounded-xl text-[13px] font-bold uppercase tracking-wider transition-colors cursor-pointer',
                        sections.userManagementItems.some((item) => isNavItemActive(item))
                          ? 'text-[#0F766E]'
                          : 'text-slate-500 hover:text-slate-900 hover:bg-[#EFECE6]/70'
                      )}
                    >
                      <span className="flex items-center gap-2">
                        <Users className="h-4 w-4" />
                        <span>User Management</span>
                      </span>
                      {userMgmtExpanded ? (
                        <ChevronDown className="h-4 w-4" />
                      ) : (
                        <ChevronRight className="h-4 w-4" />
                      )}
                    </button>

                    {userMgmtExpanded && (
                      <div className="pl-2 space-y-0.5 pt-0.5">
                        {sections.userManagementItems.map((item) => renderNavItem(item, true))}
                      </div>
                    )}
                  </>
                ) : (
                  sections.userManagementItems.map((item) => renderNavItem(item))
                )}
              </div>
            </>
          )}

          {/* 8. SETTING */}
          {sections.settingItem && (
            <>
              {renderDivider()}
              <div className="space-y-0.5">
                {renderNavItem(sections.settingItem)}
              </div>
            </>
          )}
        </nav>

        {/* Bottom Account Strip */}
        <div
          className={cn(
            'shrink-0 border-t border-[#E8E6E1] bg-[#F7F6F2]',
            isSidebarOpen ? 'p-3' : 'p-2 flex flex-col items-center gap-2'
          )}
        >
          {isSidebarOpen ? (
            <div className="flex items-center gap-2.5 px-1.5 py-1 rounded-xl">
              <div className="h-8 w-8 rounded-full bg-slate-900 text-white flex items-center justify-center text-xs font-bold shrink-0 overflow-hidden">
                {userPhotoUrl && !avatarFailed ? (
                  <img
                    src={userPhotoUrl}
                    alt={displayName}
                    referrerPolicy="no-referrer"
                    onError={() => setAvatarFailed(true)}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <span>{initials}</span>
                )}
              </div>

              <div className="min-w-0 flex-1 text-left">
                <p className="text-[13px] font-semibold text-slate-900 truncate leading-tight">
                  {displayName}
                </p>
                <p className="text-[11px] text-slate-500 truncate mt-0.5 leading-tight">
                  {roleLabel}
                </p>
              </div>

              <button
                type="button"
                onClick={onLogout}
                aria-label="Sign out"
                title="Sign out"
                className="h-8 w-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-900 hover:bg-[#EAE8E1] transition-colors cursor-pointer shrink-0"
              >
                <LogOut className="h-4 w-4" />
              </button>
            </div>
          ) : (
            <>
              <div
                title={`${displayName} · ${roleLabel}`}
                className="h-8 w-8 rounded-full bg-slate-900 text-white flex items-center justify-center text-xs font-bold overflow-hidden shrink-0"
              >
                {userPhotoUrl && !avatarFailed ? (
                  <img
                    src={userPhotoUrl}
                    alt={displayName}
                    referrerPolicy="no-referrer"
                    onError={() => setAvatarFailed(true)}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <span>{initials}</span>
                )}
              </div>
              <button
                type="button"
                onClick={onLogout}
                aria-label="Sign out"
                title="Sign out"
                className="h-8 w-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-900 hover:bg-[#EAE8E1] transition-colors cursor-pointer"
              >
                <LogOut className="h-4 w-4" />
              </button>
            </>
          )}
        </div>
      </aside>
    </>
  );
}
