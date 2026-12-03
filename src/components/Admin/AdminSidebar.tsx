import React from 'react';
import {
  ChevronDown,
  LogOut,
  PanelLeftClose,
  PanelLeftOpen,
  X,
} from 'lucide-react';
import { cn } from '../../lib/utils';
import { getRoleDisplayLabel } from '../../lib/rbac';

export interface SidebarMenuChild {
  id: string;
  label: string;
  hidden?: boolean;
  count?: number;
}

export interface SidebarMenuItem {
  id: string;
  label: string;
  icon?: React.ComponentType<{ className?: string }>;
  hidden?: boolean;
  count?: number;
  children?: SidebarMenuChild[];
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
  userName?: string | null;
  userEmail?: string | null;
  userPhotoUrl?: string | null;
}

const SECTION_BUCKETS: Array<{ title: string; ids: string[] }> = [
  { title: 'Workspace', ids: ['overview', 'operations', 'nfc-hub'] },
  { title: 'Catalog', ids: ['tours-group', 'products-group'] },
  {
    title: 'Management',
    ids: ['finance', 'support-crm', 'website-content', 'user-management', 'system-logs', 'settings-group'],
  },
];

function getInitials(name?: string | null, email?: string | null): string {
  const source = (name || email || 'CB').trim();
  const parts = source.split(/[\s@._-]+/).filter(Boolean);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

export default function AdminSidebar({
  menuItems,
  activeMenu,
  expandedMenu,
  setExpandedMenu,
  isSidebarOpen,
  setIsSidebarOpen,
  onSelectMenu,
  onLogout,
  userRole,
  userName,
  userEmail,
  userPhotoUrl,
}: AdminSidebarProps) {
  const [avatarFailed, setAvatarFailed] = React.useState(false);

  const groupedSections = React.useMemo(() => {
    const usedIds = new Set<string>();
    const sections = SECTION_BUCKETS.map((bucket) => {
      const items = bucket.ids
        .map((id) => menuItems.find((m) => m.id === id))
        .filter((m): m is SidebarMenuItem => Boolean(m));
      items.forEach((m) => usedIds.add(m.id));
      return { title: bucket.title, items };
    }).filter((sec) => sec.items.length > 0);

    const remaining = menuItems.filter((m) => !usedIds.has(m.id));
    if (remaining.length > 0) {
      sections.push({ title: 'Other', items: remaining });
    }
    return sections;
  }, [menuItems]);

  const roleLabel = getRoleDisplayLabel(userRole, userEmail);

  const displayName = userName?.trim() || userEmail?.split('@')[0] || 'Caspla Staff';
  const initials = getInitials(userName, userEmail);

  return (
    <>
      {/* Mobile Backdrop */}
      {isSidebarOpen && (
        <div
          onClick={() => setIsSidebarOpen(false)}
          className="md:hidden fixed inset-0 bg-slate-950/35 z-45 transition-opacity backdrop-blur-xs"
          aria-hidden="true"
        />
      )}

      <aside
        className={cn(
          'fixed inset-y-0 left-0 z-50 bg-[#F8FAFC] border-r border-slate-200/80 transition-all duration-200 ease-out flex flex-col select-none',
          isSidebarOpen
            ? 'w-[268px] md:w-[256px] translate-x-0 shadow-xl md:shadow-none'
            : 'w-[72px] -translate-x-full md:translate-x-0'
        )}
      >
        {/* Brand Header */}
        <div
          className={cn(
            'h-16 shrink-0 border-b border-slate-200/70 bg-white flex items-center',
            isSidebarOpen ? 'px-4 justify-between gap-2' : 'px-2 justify-center'
          )}
        >
          {isSidebarOpen ? (
            <>
              <button
                type="button"
                onClick={() => onSelectMenu('dashboard', 'overview')}
                className="flex items-center gap-2.5 min-w-0 cursor-pointer focus-visible:outline-slate-900 rounded-lg py-1"
                title="Go to Dashboard"
              >
                <div className="h-8 w-8 rounded-lg bg-white border border-slate-200 flex items-center justify-center p-1 shrink-0">
                  <img
                    src="/assets/aistudio/IMG_6607_382aab8b.png"
                    alt="Caspla Bali Group"
                    className="h-full w-full object-contain"
                  />
                </div>
                <div className="min-w-0 text-left">
                  <p className="text-[13px] font-semibold text-slate-900 truncate leading-tight">
                    Caspla Bali
                  </p>
                  <p className="text-[11px] text-slate-500 truncate leading-tight mt-0.5">
                    {roleLabel}
                  </p>
                </div>
              </button>

              {/* Desktop Collapse Toggle */}
              <button
                type="button"
                onClick={() => setIsSidebarOpen(false)}
                aria-label="Collapse sidebar"
                title="Collapse sidebar"
                className="hidden md:flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:text-slate-800 hover:bg-slate-100 transition-colors cursor-pointer shrink-0"
              >
                <PanelLeftClose className="h-4 w-4" />
              </button>

              {/* Mobile Close Drawer Button */}
              <button
                type="button"
                onClick={() => setIsSidebarOpen(false)}
                aria-label="Close navigation"
                className="md:hidden h-8 w-8 flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer shrink-0"
              >
                <X className="h-4 w-4" />
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => setIsSidebarOpen(true)}
              aria-label="Expand sidebar"
              title="Expand sidebar"
              className="h-9 w-9 rounded-lg bg-slate-100 text-slate-700 hover:bg-slate-900 hover:text-white transition-colors flex items-center justify-center cursor-pointer"
            >
              <PanelLeftOpen className="h-4 w-4" />
            </button>
          )}
        </div>

        {/* Navigation Groups */}
        <nav
          aria-label="Admin sidebar navigation"
          className={cn(
            'flex-1 overflow-y-auto scrollbar-hide',
            isSidebarOpen ? 'px-3 py-4 space-y-5' : 'px-2 py-4 space-y-3'
          )}
        >
          {groupedSections.map((section, sectionIdx) => (
            <div key={section.title}>
              {isSidebarOpen ? (
                <p className="px-2.5 mb-1.5 text-[11px] font-medium text-slate-400 tracking-wide">
                  {section.title}
                </p>
              ) : sectionIdx > 0 ? (
                <div className="h-px bg-slate-200/80 mx-2.5 mb-2.5" />
              ) : null}

              <div className="space-y-0.5">
                {section.items.map((item) => {
                  const Icon = item.icon;
                  const isActive = activeMenu === item.id;
                  const isChildActive = Boolean(
                    item.children?.some((c) => activeMenu === c.id)
                  );
                  const isExpanded = expandedMenu === item.id;
                  const isGroupHighlighted = isActive || isChildActive;

                  if (!isSidebarOpen) {
                    return (
                      <div key={item.id} className="relative flex justify-center">
                        <button
                          type="button"
                          onClick={() => {
                            if (item.children) {
                              setIsSidebarOpen(true);
                              setExpandedMenu(item.id);
                            } else {
                              onSelectMenu(item.id, null);
                            }
                          }}
                          title={item.label}
                          aria-label={item.label}
                          className={cn(
                            'h-10 w-10 rounded-lg flex items-center justify-center transition-colors cursor-pointer relative',
                            isGroupHighlighted
                              ? 'bg-white border border-slate-200 text-slate-900 shadow-2xs'
                              : 'text-slate-500 hover:bg-slate-200/60 hover:text-slate-900'
                          )}
                        >
                          {Icon && <Icon className="h-[17px] w-[17px] shrink-0" />}
                          {item.count !== undefined && item.count > 0 && (
                            <span className="absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-rose-500" />
                          )}
                        </button>
                      </div>
                    );
                  }

                  return (
                    <div key={item.id} className="space-y-0.5">
                      <button
                        type="button"
                        onClick={() => {
                          if (item.children) {
                            setExpandedMenu(isExpanded ? null : item.id);
                          } else {
                            onSelectMenu(item.id, null);
                          }
                        }}
                        aria-expanded={item.children ? isExpanded : undefined}
                        className={cn(
                          'w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[13px] transition-colors group cursor-pointer text-left',
                          isActive && !item.children
                            ? 'bg-white border border-slate-200/90 text-slate-950 font-semibold shadow-2xs'
                            : isChildActive
                            ? 'bg-white border border-slate-200/90 text-slate-950 font-semibold shadow-2xs'
                            : isExpanded
                            ? 'bg-slate-100/80 text-slate-900 font-medium'
                            : 'text-slate-600 font-medium hover:bg-slate-100/80 hover:text-slate-900 border border-transparent'
                        )}
                      >
                        {Icon && (
                          <Icon
                            className={cn(
                              'h-[16px] w-[16px] shrink-0 transition-colors',
                              isGroupHighlighted
                                ? 'text-slate-900'
                                : isExpanded
                                ? 'text-slate-700'
                                : 'text-slate-400 group-hover:text-slate-700'
                            )}
                          />
                        )}
                        <span className="truncate flex-1">{item.label}</span>

                        {item.count !== undefined && item.count > 0 && (
                          <span className="text-[11px] font-semibold tabular-nums text-slate-700 bg-slate-200/70 px-1.5 py-0.5 rounded-md">
                            {item.count}
                          </span>
                        )}

                        {item.children && (
                          <ChevronDown
                            className={cn(
                              'h-3.5 w-3.5 text-slate-400 transition-transform duration-200 shrink-0',
                              isExpanded && 'rotate-180 text-slate-600'
                            )}
                          />
                        )}
                      </button>

                      {/* Clean Tree-Lined Sub-Menu */}
                      {isExpanded && item.children && (
                        <div className="ml-4 pl-3 border-l border-slate-200/90 space-y-0.5 py-1">
                          {item.children.map((child) => {
                            const childActive = activeMenu === child.id;
                            return (
                              <button
                                key={child.id}
                                type="button"
                                onClick={() => onSelectMenu(child.id, item.id)}
                                className={cn(
                                  'w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-[13px] transition-colors cursor-pointer text-left',
                                  childActive
                                    ? 'bg-slate-200/70 text-slate-950 font-semibold'
                                    : 'text-slate-600 font-normal hover:text-slate-900 hover:bg-slate-100/80'
                                )}
                              >
                                <span className="truncate">{child.label}</span>
                                {child.count !== undefined && child.count > 0 && (
                                  <span
                                    className={cn(
                                      'text-[11px] font-semibold tabular-nums shrink-0',
                                      childActive ? 'text-slate-900' : 'text-slate-500'
                                    )}
                                  >
                                    {child.count}
                                  </span>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>

        {/* Bottom Account & Logout Strip */}
        <div
          className={cn(
            'shrink-0 border-t border-slate-200/80 bg-white',
            isSidebarOpen ? 'p-3' : 'p-2 flex flex-col items-center gap-2'
          )}
        >
          {isSidebarOpen ? (
            <div className="flex items-center gap-2.5 px-1.5 py-1 rounded-lg">
              <div className="h-8 w-8 rounded-full bg-slate-900 text-white flex items-center justify-center text-xs font-semibold shrink-0 overflow-hidden">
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
                className="h-8 w-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer shrink-0"
              >
                <LogOut className="h-4 w-4" />
              </button>
            </div>
          ) : (
            <>
              <div
                title={`${displayName} · ${roleLabel}`}
                className="h-8 w-8 rounded-full bg-slate-900 text-white flex items-center justify-center text-xs font-semibold overflow-hidden shrink-0"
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
                className="h-8 w-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer"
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
