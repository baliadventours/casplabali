import React, { useMemo, useState } from 'react';
import {
  BarChart3,
  BookOpen,
  Building2,
  Calendar,
  CalendarCheck,
  ChevronsUpDown,
  Database,
  Globe,
  HandCoins,
  Home,
  LogOut,
  Package,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Radio,
  ScanLine,
  Settings,
  ShieldAlert,
  Sparkles,
  Users,
  UtensilsCrossed,
  Wallet,
  X,
} from 'lucide-react';
import { cn } from '../../lib/utils';
import {
  canAccessMenu,
  getRoleDisplayLabel,
  NormalizedRole,
  normalizeRole,
} from '../../lib/rbac';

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
  section: 'operational' | 'system';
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
  pendingApprovalsCount = 0,
  newInquiriesCount = 0,
}: AdminSidebarProps) {
  const resolvedRealRole: NormalizedRole =
    propRealRole || normalizeRole(userRole, userEmail);
  const resolvedEffectiveRole: NormalizedRole =
    propEffectiveRole || resolvedRealRole;

  const [avatarFailed, setAvatarFailed] = useState(false);

  const roleLabel = getRoleDisplayLabel(resolvedEffectiveRole, userEmail);
  const displayName = userName?.trim() || userEmail?.split('@')[0] || 'Caspla Staff';
  const initials = getInitials(userName, userEmail);

  // Build deduplicated, ordered Operational & System navigation for the active role
  const { operationalItems, systemItems } = useMemo(() => {
    const role = resolvedEffectiveRole;
    const allow = (id: string) => canAccessMenu(id, role, userEmail);

    // Role-tailored flat operational & system items (zero duplicated menus)
    if (role === 'field' || role === 'operator') {
      const items: FlatNavItem[] = [
        {
          id: 'nfc-station',
          label: 'Band Reader',
          section: 'operational' as const,
          icon: ScanLine,
          matchIds: ['nfc-station', 'nfc-read'],
        },
        {
          id: 'bookings',
          label: 'Booking List',
          section: 'operational' as const,
          icon: CalendarCheck,
        },
        {
          id: 'schedule',
          label: 'Calendar',
          section: 'operational' as const,
          icon: Calendar,
        },
      ].filter((item) =>
        item.matchIds ? item.matchIds.some((id) => allow(id)) : allow(item.id)
      );
      return {
        operationalItems: items,
        systemItems: [] as FlatNavItem[],
      };
    }

    if (role === 'band_admin') {
      return {
        operationalItems: [
          {
            id: 'dashboard',
            label: 'Today · Band Desk',
            section: 'operational' as const,
            icon: Home,
          },
          {
            id: 'nfc-bands',
            label: 'Band Stock & Clear',
            section: 'operational' as const,
            icon: Radio,
          },
          {
            id: 'nfc-activity',
            label: 'Scan Activity Logs',
            section: 'operational' as const,
            icon: BookOpen,
          },
        ],
        systemItems: [] as FlatNavItem[],
      };
    }

    const allOperational: FlatNavItem[] = [
      {
        id: 'dashboard',
        label: 'Today',
        section: 'operational',
        icon: Home,
      },
      {
        id: 'bookings',
        label: role === 'agent' ? 'My Bookings' : 'Booking & Pair',
        section: 'operational',
        icon: CalendarCheck,
        count: pendingBookingsCount > 0 ? pendingBookingsCount : undefined,
        matchIds: ['bookings', 'import-bookings', 'nfc-write'],
      },
      {
        id: 'nfc-station',
        label: 'Redeem & Scan',
        section: 'operational',
        icon: ScanLine,
        matchIds: ['nfc-station', 'nfc-read', 'plugin-pos', 'plugin-kiosk'],
      },
      {
        id: 'restaurant-fnb',
        label: 'Restaurant F&B',
        section: 'operational',
        icon: UtensilsCrossed,
        matchIds: ['restaurant-fnb'],
      },
      {
        id: 'nfc-bands',
        label: 'Band Stock',
        section: 'operational',
        icon: Radio,
        matchIds: ['nfc-bands', 'nfc-activity', 'plugin-rfid'],
      },
      {
        id: 'schedule',
        label: 'Calendar',
        section: 'operational',
        icon: Calendar,
        matchIds: ['schedule'],
      },
      {
        id: 'live-inventory',
        label: 'Live Capacity',
        section: 'operational',
        icon: Database,
        matchIds: ['live-inventory'],
      },
      {
        id: 'users-customers',
        label: 'Guests & Inbox',
        section: 'operational',
        icon: Users,
        count: newInquiriesCount > 0 ? newInquiriesCount : undefined,
        matchIds: ['users-customers', 'inquiries', 'tickets', 'plugin-crm'],
      },
    ];

    const allSystem: FlatNavItem[] = [
      {
        id: 'analytics',
        label: 'System Overview',
        section: 'system',
        icon: BarChart3,
        matchIds: ['analytics', 'google-analytics'],
      },
      {
        id: 'all-tours',
        label: 'Tours & Products',
        section: 'system',
        icon: Package,
        matchIds: [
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
          'transports',
          'addons',
          'timeslots',
          'urgency-points',
        ],
      },
      {
        id: 'plugin-accounting',
        label: 'Accounting',
        section: 'system',
        icon: Wallet,
        matchIds: ['plugin-accounting', 'reports', 'coupons'],
      },
      {
        id: 'fixed-assets',
        label: 'Fixed Assets',
        section: 'system',
        icon: Building2,
        matchIds: ['fixed-assets'],
      },
      {
        id: 'payouts',
        label: 'Agent Payouts',
        section: 'system',
        icon: HandCoins,
        matchIds: ['payouts'],
      },
      {
        id: 'blog',
        label: 'Website & CMS',
        section: 'system',
        icon: Globe,
        matchIds: ['blog', 'pages', 'popups-manager', 'reviews', 'ai-hub'],
      },
      {
        id: 'users-admins',
        label: 'Team & Roles',
        section: 'system',
        icon: Users,
        matchIds: [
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
        icon: ShieldAlert,
        count: pendingApprovalsCount > 0 ? pendingApprovalsCount : undefined,
        matchIds: ['system-logs'],
      },
      {
        id: 'general-settings',
        label: 'Settings',
        section: 'system',
        icon: Settings,
        matchIds: [
          'general-settings',
          'payment-settings',
          'communication',
          'plugin-marketplace',
          'enterprise-plugins',
          'backup',
        ],
      },
    ];

    const filteredOps = allOperational.filter((item) =>
      item.matchIds ? item.matchIds.some((id) => allow(id)) : allow(item.id)
    );

    const filteredSys = allSystem.filter((item) => {
      if (item.id === 'users-admins' && (role === 'supplier' || role === 'agent')) {
        return allow('company-profile');
      }
      return item.matchIds ? item.matchIds.some((id) => allow(id)) : allow(item.id);
    }).map((item) => {
      if (item.id === 'users-admins' && (role === 'supplier' || role === 'agent')) {
        return { ...item, id: 'company-profile', label: 'Company Profile' };
      }
      if (item.id === 'plugin-accounting' && (role === 'supplier' || role === 'agent')) {
        return { ...item, id: 'reports', label: 'Settlement Reports' };
      }
      return item;
    });

    return {
      operationalItems: filteredOps,
      systemItems: filteredSys,
    };
  }, [
    resolvedEffectiveRole,
    userEmail,
    pendingBookingsCount,
    pendingApprovalsCount,
    newInquiriesCount,
  ]);

  const isNavItemActive = (item: FlatNavItem): boolean => {
    if (activeMenu === item.id) return true;
    if (item.matchIds && item.matchIds.includes(activeMenu)) return true;
    return false;
  };

  const activeRoleIndex = Math.max(
    1,
    availableRoleViews.findIndex((r) => r.id === resolvedEffectiveRole) + 1
  );

  const renderNavItem = (item: FlatNavItem) => {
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
          'w-full min-h-[38px] flex items-center gap-3 px-3 py-2 rounded-xl text-[14px] transition-colors cursor-pointer text-left',
          isActive
            ? 'bg-[#EAE8E1] text-slate-950 font-semibold'
            : 'text-slate-700 font-medium hover:bg-[#EFECE6]/80 hover:text-slate-950'
        )}
      >
        <Icon
          className={cn(
            'h-[17px] w-[17px] shrink-0',
            isActive ? 'text-slate-950' : 'text-slate-500'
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
            ? 'w-[260px] md:w-[244px] translate-x-0 shadow-xl md:shadow-none'
            : 'w-[72px] -translate-x-full md:translate-x-0'
        )}
      >
        {/* Top Brand Row (Socmatix style: wordmark left + quick action right) */}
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
                onClick={() => onSelectMenu('dashboard', null)}
                className="flex items-center gap-2 min-w-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-slate-900 rounded-lg py-0.5"
                title="Go to Today"
              >
                <span className="text-[19px] font-bold text-slate-950 tracking-tight truncate">
                  caspla
                </span>
              </button>

              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => onSelectMenu('bookings', null)}
                  title="Quick Booking & Pair"
                  aria-label="Quick Booking & Pair"
                  className="h-8 w-8 flex items-center justify-center rounded-lg text-slate-600 hover:text-slate-950 hover:bg-[#EAE8E1] transition-colors cursor-pointer"
                >
                  <Plus className="h-4 w-4" />
                </button>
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

        {/* Workspace / Role Pill Selector (Socmatix style white pill with green dot) */}
        {isSidebarOpen && (
          <div className="px-3 pb-2">
            {availableRoleViews.length > 1 && onSelectRoleView ? (
              <div className="relative">
                <div className="w-full bg-white border border-[#E6E4DD] rounded-xl px-3 py-2 shadow-2xs flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="h-2.5 w-2.5 rounded-full bg-emerald-500 shrink-0" />
                    <span className="text-[13px] font-semibold text-slate-900 truncate">
                      CasplaBali.com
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
                      Workspace: {rv.label}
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

        {/* Split OPERATIONAL & SYSTEM Menus — Flat, Reordered, Zero Duplicated Menus */}
        <nav
          aria-label="Main navigation"
          className={cn(
            'flex-1 overflow-y-auto scrollbar-hide',
            isSidebarOpen ? 'px-3 py-2 space-y-5' : 'px-2 py-3 space-y-2'
          )}
        >
          {/* 1. OPERATIONAL DASHBOARD & DAILY WORKFLOW */}
          {operationalItems.length > 0 && (
            <div className="space-y-0.5">
              {isSidebarOpen && (
                <p className="px-3 pb-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-400">
                  Operational
                </p>
              )}
              {operationalItems.map(renderNavItem)}
            </div>
          )}

          {/* 2. SYSTEM DASHBOARD & ADMINISTRATION */}
          {systemItems.length > 0 && (
            <div className="space-y-0.5">
              {isSidebarOpen && (
                <p className="px-3 pb-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-400">
                  System
                </p>
              )}
              {systemItems.map(renderNavItem)}
            </div>
          )}
        </nav>

        {/* Bottom Connected & Account Strip (Socmatix style) */}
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
