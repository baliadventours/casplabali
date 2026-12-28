import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { signOut } from 'firebase/auth';
import {
  collection,
  limit,
  onSnapshot,
  orderBy,
  query,
} from 'firebase/firestore';
import {
  BarChart3,
  Compass,
  FileSpreadsheet,
  History,
  LayoutDashboard,
  Loader2,
  LogOut,
  Maximize2,
  Menu,
  Minimize2,
  ScanLine,
  Share2,
  Ship,
  Store,
  Utensils,
  Waves,
  X,
} from 'lucide-react';
import { auth, db } from '../lib/firebase';
import { useAuth } from '../lib/AuthContext';
import { Booking } from '../types';
import {
  getRoleDisplayLabel,
  isManagerOrBoss,
  isRedeemOnlyStaffRole,
  NormalizedRole,
  normalizeRole,
} from '../lib/rbac';
import {
  canUseRedeemPosPwa,
  resolveRoleDestination,
} from '../lib/authRedirect';
import { StoredWristbandDoc } from '../components/Admin/nfcHubHelpers';
import { PWAInstallButton } from '../components/PWAInstallButton';
import UnifiedCounterStation, { StationTab } from '../components/Admin/UnifiedCounterStation';

type StationRoleSlug = 'boat' | 'watersport' | 'fnb' | 'tour' | 'counter';

const ADMIN_ROLE_STATIONS: Array<{
  slug: StationRoleSlug;
  role: NormalizedRole;
  label: string;
  subtitle: string;
  defaultTab: StationTab;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  {
    slug: 'boat',
    role: 'boat_staff',
    label: 'Boat',
    subtitle: 'Boarding',
    defaultTab: 'redeem',
    icon: Ship,
  },
  {
    slug: 'watersport',
    role: 'watersport_staff',
    label: 'Watersport',
    subtitle: 'Watersport Items',
    defaultTab: 'redeem',
    icon: Waves,
  },
  {
    slug: 'fnb',
    role: 'fnb_staff',
    label: 'F&B',
    subtitle: 'Restaurant POS',
    defaultTab: 'pos',
    icon: Utensils,
  },
  {
    slug: 'tour',
    role: 'tour_staff',
    label: 'Tour',
    subtitle: 'Tour Items',
    defaultTab: 'redeem',
    icon: Compass,
  },
  {
    slug: 'counter',
    role: 'counter',
    label: 'Counter',
    subtitle: 'Add-On & Top-Up',
    defaultTab: 'pos',
    icon: Store,
  },
];

function parseTabParam(param: string | null): StationTab | null {
  if (
    param === 'pos' ||
    param === 'topup' ||
    param === 'redeem' ||
    param === 'stats' ||
    param === 'transactions' ||
    param === 'report'
  ) {
    return param;
  }
  return null;
}

function parseRoleSlug(param: string | null): StationRoleSlug | null {
  if (
    param === 'boat' ||
    param === 'watersport' ||
    param === 'fnb' ||
    param === 'tour' ||
    param === 'counter'
  ) {
    return param;
  }
  return null;
}

function getStationMetaForRole(role: NormalizedRole) {
  return (
    ADMIN_ROLE_STATIONS.find((s) => s.role === role) ||
    ADMIN_ROLE_STATIONS[ADMIN_ROLE_STATIONS.length - 1]
  );
}

export default function MobileBandReader() {
  const { user, profile, loading } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const [redirectingNotice, setRedirectingNotice] = useState<string | null>(null);

  // URL-synced role (for Admin/Manager switcher) & tab
  const urlTab = parseTabParam(searchParams.get('tab'));
  const urlRoleSlug = parseRoleSlug(searchParams.get('role'));
  const [adminRoleSlug, setAdminRoleSlug] = useState<StationRoleSlug>(urlRoleSlug || 'counter');
  const [activeTab, setActiveTab] = useState<StationTab>(urlTab || 'pos');
  const [showMenuDrawer, setShowMenuDrawer] = useState(false);
  const [shareToast, setShareToast] = useState<string | null>(null);
  const [isFullScreen, setIsFullScreen] = useState(false);

  useEffect(() => {
    if (urlRoleSlug && urlRoleSlug !== adminRoleSlug) {
      setAdminRoleSlug(urlRoleSlug);
    }
  }, [urlRoleSlug, adminRoleSlug]);

  useEffect(() => {
    const onFsChange = () => {
      if (!document.fullscreenElement) {
        setIsFullScreen(false);
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const handleToggleFullScreen = useCallback(async () => {
    const next = !isFullScreen;
    setIsFullScreen(next);
    try {
      if (next && !document.fullscreenElement && document.documentElement.requestFullscreen) {
        await document.documentElement.requestFullscreen();
      } else if (!next && document.fullscreenElement && document.exitFullscreen) {
        await document.exitFullscreen();
      }
    } catch {
      // Graceful fallback: CSS fixed inset-0 full-screen mode activates inside iframes
    }
  }, [isFullScreen]);

  // Live collections
  const [wristbands, setWristbands] = useState<StoredWristbandDoc[]>([]);
  const [bookings, setBookings] = useState<Booking[]>([]);

  const accountRole: NormalizedRole = normalizeRole(profile?.role, user?.email);
  const isAdminAccount = isManagerOrBoss(accountRole, user?.email);
  const isStationAuthorized = Boolean(user && canUseRedeemPosPwa(profile?.role, user.email));

  // Admin/Manager can assume any of the 5 role stations; staff accounts are locked strictly to their own role
  const activeStationRole: NormalizedRole = isAdminAccount
    ? ADMIN_ROLE_STATIONS.find((s) => s.slug === adminRoleSlug)?.role || 'counter'
    : accountRole;

  const activeStationMeta = getStationMetaForRole(activeStationRole);
  const isRedeemOnlyStation = isRedeemOnlyStaffRole(activeStationRole, null);
  const canUseTopUp = !isRedeemOnlyStation && activeStationRole !== 'fnb_staff';
  const stationHomeTab: StationTab = isRedeemOnlyStation ? 'redeem' : 'pos';

  // Swap manifest for standalone /redeem PWA installability
  useEffect(() => {
    const prevTitle = document.title;
    document.title = `Caspla · ${activeStationMeta.label}`;

    let manifestLink = document.querySelector('link[rel="manifest"]') as HTMLLinkElement | null;
    const prevHref = manifestLink?.getAttribute('href') || null;
    let createdLink = false;

    if (!manifestLink) {
      manifestLink = document.createElement('link');
      manifestLink.rel = 'manifest';
      document.head.appendChild(manifestLink);
      createdLink = true;
    }
    manifestLink.href = '/redeem-manifest.webmanifest';

    const appleTitle = document.querySelector('meta[name="apple-mobile-web-app-title"]');
    const prevAppleTitle = appleTitle?.getAttribute('content') || null;
    if (appleTitle) appleTitle.setAttribute('content', 'Caspla Station');

    return () => {
      document.title = prevTitle;
      if (createdLink && manifestLink?.parentNode) {
        manifestLink.parentNode.removeChild(manifestLink);
      } else if (manifestLink && prevHref) {
        manifestLink.setAttribute('href', prevHref);
      }
      if (appleTitle && prevAppleTitle) {
        appleTitle.setAttribute('content', prevAppleTitle);
      }
    };
  }, [activeStationMeta.label]);

  // Redirect unauthenticated users to the unified /login page and non-station accounts to their workspace
  useEffect(() => {
    if (loading) return;
    if (!user) {
      navigate('/admin/login', {
        replace: true,
        state: {
          from: {
            pathname: '/redeem',
            search: window.location.search,
          },
        },
      });
      return;
    }
    if (isStationAuthorized) {
      setRedirectingNotice(null);
      return;
    }
    const dest = resolveRoleDestination({
      role: profile?.role || 'customer',
      email: user.email,
      origin: 'redeem',
    });
    const roleLabel = getRoleDisplayLabel(profile?.role, user.email);
    setRedirectingNotice(`Signed in as ${roleLabel}. Opening your workspace...`);
    const timer = setTimeout(() => {
      navigate(dest, { replace: true });
    }, 600);
    return () => clearTimeout(timer);
  }, [loading, user, profile, isStationAuthorized, navigate]);

  // Enforce role-safe tab
  useEffect(() => {
    if (!isStationAuthorized) return;
    if (isRedeemOnlyStation && (activeTab === 'pos' || activeTab === 'topup')) {
      setActiveTab('redeem');
    } else if (!canUseTopUp && activeTab === 'topup') {
      setActiveTab('pos');
    }
  }, [isStationAuthorized, isRedeemOnlyStation, canUseTopUp, activeTab]);

  const handleSelectTab = useCallback(
    (tab: StationTab) => {
      const safeTab: StationTab =
        isRedeemOnlyStation && (tab === 'pos' || tab === 'topup')
          ? 'redeem'
          : !canUseTopUp && tab === 'topup'
          ? 'pos'
          : tab;
      setActiveTab(safeTab);
      setShowMenuDrawer(false);
      const next = new URLSearchParams(searchParams);
      next.set('tab', safeTab);
      setSearchParams(next, { replace: true });
    },
    [isRedeemOnlyStation, canUseTopUp, searchParams, setSearchParams]
  );

  const handleAdminSwitchRole = useCallback(
    (slug: StationRoleSlug) => {
      const meta = ADMIN_ROLE_STATIONS.find((s) => s.slug === slug);
      if (!meta) return;
      setAdminRoleSlug(slug);
      setActiveTab(meta.defaultTab);
      setShowMenuDrawer(false);
      const next = new URLSearchParams(searchParams);
      next.set('role', slug);
      next.set('tab', meta.defaultTab);
      setSearchParams(next, { replace: true });
    },
    [searchParams, setSearchParams]
  );

  // Live Firestore subscriptions
  useEffect(() => {
    if (!isStationAuthorized) return;

    const unsubBands = onSnapshot(
      query(collection(db, 'rfid_wristbands'), orderBy('updatedAt', 'desc'), limit(350)),
      (snap) => {
        setWristbands(
          snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as StoredWristbandDoc))
        );
      },
      () => {
        onSnapshot(
          query(collection(db, 'rfid_wristbands'), limit(350)),
          (snap) => {
            setWristbands(
              snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as StoredWristbandDoc))
            );
          },
          () => {}
        );
      }
    );

    const unsubBookings = onSnapshot(
      query(collection(db, 'bookings'), orderBy('createdAt', 'desc'), limit(250)),
      (snap) => {
        setBookings(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as Booking)));
      },
      () => {
        onSnapshot(
          query(collection(db, 'bookings'), limit(250)),
          (snap) => {
            setBookings(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as Booking)));
          },
          () => {}
        );
      }
    );

    return () => {
      unsubBands();
      unsubBookings();
    };
  }, [isStationAuthorized]);

  const handleShareRedeemPwa = async () => {
    const shareUrl = `${window.location.origin}/redeem`;
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
        await navigator.share({
          title: 'Caspla Station',
          text: 'Open or install the Caspla Staff Station:',
          url: shareUrl,
        });
        setShareToast('Shared /redeem link');
      } else if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(shareUrl);
        setShareToast('Copied /redeem link');
      }
    } catch {
      try {
        await navigator.clipboard?.writeText(shareUrl);
        setShareToast('Copied /redeem link');
      } catch {
        setShareToast('/redeem');
      }
    }
    setTimeout(() => setShareToast(null), 2600);
  };

  const handleSignOut = async () => {
    setShowMenuDrawer(false);
    setRedirectingNotice(null);
    await signOut(auth);
    navigate('/admin/login', { replace: true });
  };

  // Loading / Redirecting State (unauthenticated users redirect to unified /login)
  if (loading || !user || redirectingNotice || !isStationAuthorized) {
    return (
      <div className="min-h-screen bg-[#F4F3EE] flex items-center justify-center p-6">
        <div className="bg-white rounded-[24px] border border-[#E9E7E0] p-8 max-w-sm w-full text-center space-y-3 shadow-[0_8px_28px_rgba(24,24,22,0.06)]">
          <Loader2 className="w-7 h-7 animate-spin text-[#00A88F] mx-auto" />
          <p className="text-sm font-extrabold text-[#181816]">
            {redirectingNotice || (!user && !loading ? 'Redirecting to sign in...' : 'Loading station...')}
          </p>
          {!loading && !user && (
            <Link
              to="/admin/login"
              className="inline-flex items-center justify-center px-4 py-2 rounded-full bg-[#181816] text-white text-xs font-bold"
            >
              Go to Sign In
            </Link>
          )}
        </div>
      </div>
    );
  }

  const safeActiveTab: StationTab =
    isRedeemOnlyStation && (activeTab === 'pos' || activeTab === 'topup')
      ? 'redeem'
      : !canUseTopUp && activeTab === 'topup'
      ? 'pos'
      : activeTab;

  const ActiveRoleIcon = activeStationMeta.icon;

  return (
    <div className="h-screen flex flex-col overflow-hidden bg-[#F4F3EE] text-[#181816]">
      {/* Warm-Stone Brand Header */}
      <header className="shrink-0 z-30 bg-[#F4F3EE]/95 backdrop-blur-md border-b border-[#E9E7E0] text-[#181816] px-3.5 sm:px-4 h-14 flex items-center justify-between gap-2">
        <div className="min-w-0 flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-full bg-[#E6F7F4] border border-[#A8E4DA] flex items-center justify-center shrink-0">
            <ActiveRoleIcon className="w-4 h-4 text-[#008C76]" />
          </div>
          <div className="min-w-0">
            <div className="text-[16px] font-extrabold leading-tight tracking-tight truncate">
              {activeStationMeta.label}
            </div>
            <div className="text-[11px] font-semibold text-[#6E6C64] leading-tight truncate">
              {activeStationMeta.subtitle}
              {!isAdminAccount && profile?.displayName ? ` · ${profile.displayName}` : ''}
            </div>
          </div>
        </div>

        {/* Desktop 5-Role Station Switcher (Admin / Manager only) */}
        {isAdminAccount && (
          <div className="hidden lg:flex items-center gap-1 bg-white border border-[#E9E7E0] p-1 rounded-full shrink-0">
            {ADMIN_ROLE_STATIONS.map((st) => {
              const Icon = st.icon;
              const isSelected = adminRoleSlug === st.slug;
              return (
                <button
                  key={st.slug}
                  type="button"
                  onClick={() => handleAdminSwitchRole(st.slug)}
                  className={`px-3 py-1 rounded-full text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-[#181816] text-white'
                      : 'text-[#57554E] hover:bg-[#ECEAE3] hover:text-[#181816]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{st.label}</span>
                </button>
              );
            })}
          </div>
        )}

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={handleToggleFullScreen}
            title={isFullScreen ? 'Exit Full Screen' : 'Full Screen'}
            aria-label={isFullScreen ? 'Exit Full Screen' : 'Enter Full Screen'}
            className="w-9 h-9 rounded-full bg-white border border-[#E9E7E0] hover:bg-[#ECEAE3] text-[#181816] flex items-center justify-center transition-colors cursor-pointer"
          >
            {isFullScreen ? (
              <Minimize2 className="w-4 h-4" />
            ) : (
              <Maximize2 className="w-4 h-4" />
            )}
          </button>
          <button
            type="button"
            onClick={handleShareRedeemPwa}
            className="hidden sm:inline-flex px-3 h-9 rounded-full bg-white border border-[#E9E7E0] hover:bg-[#ECEAE3] text-xs font-bold text-[#181816] items-center gap-1.5 transition-colors cursor-pointer"
          >
            <Share2 className="w-3.5 h-3.5 text-[#008C76]" />
            <span>Share</span>
          </button>
          <button
            type="button"
            onClick={() => setShowMenuDrawer(true)}
            aria-label="Open menu"
            className="w-9 h-9 rounded-full bg-white border border-[#E9E7E0] hover:bg-[#ECEAE3] text-[#181816] flex items-center justify-center transition-colors cursor-pointer"
          >
            <Menu className="w-4 h-4" />
          </button>
        </div>
      </header>

      {shareToast && (
        <div className="fixed top-16 right-4 z-50 bg-[#181816] text-white text-xs font-bold px-3.5 py-2 rounded-full shadow-lg">
          {shareToast}
        </div>
      )}

      {/* Focused Role Workspace */}
      <main className="flex-1 min-h-0 w-full flex flex-col overflow-hidden">
        <UnifiedCounterStation
          effectiveRole={activeStationRole}
          wristbands={wristbands}
          bookings={bookings}
          currentUserProfile={profile}
          initialView={safeActiveTab}
          controlledTab={safeActiveTab}
          onTabChange={handleSelectTab}
          mobileBottomDock
          fullScreenShell
          hideSidebar
          isFullScreen={isFullScreen}
          onToggleFullScreen={handleToggleFullScreen}
        />
      </main>

      {/* Hamburger Menu Drawer: Redeem Stats, History, Report + Admin 5-Role Switcher */}
      {showMenuDrawer && (
        <div
          className="fixed inset-0 z-50 bg-[#181816]/45 backdrop-blur-xs flex justify-end"
          onClick={() => setShowMenuDrawer(false)}
        >
          <div
            className="w-full max-w-xs bg-[#F4F3EE] h-full shadow-2xl border-l border-[#E9E7E0] flex flex-col overflow-hidden pb-[env(safe-area-inset-bottom)]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 bg-white border-b border-[#E9E7E0] flex items-center justify-between shrink-0">
              <div className="min-w-0">
                <div className="text-[15px] font-extrabold text-[#181816] truncate">
                  {profile?.displayName || user.displayName || user.email}
                </div>
                <div className="text-xs text-[#008C76] font-bold truncate">
                  {isAdminAccount
                    ? `${getRoleDisplayLabel(accountRole, user.email)} · ${activeStationMeta.label}`
                    : `${activeStationMeta.label} (${activeStationMeta.subtitle})`}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowMenuDrawer(false)}
                aria-label="Close menu"
                className="w-9 h-9 rounded-full bg-[#EFECE6] flex items-center justify-center text-[#57554E] hover:text-[#181816] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-5">
              {/* Primary Navigation: Workspace + Redeem Stats + History + Report */}
              <div className="space-y-1.5">
                <div className="px-2 text-[11px] font-extrabold uppercase tracking-wider text-[#6E6C64]">
                  Menu
                </div>

                <button
                  type="button"
                  onClick={() => handleSelectTab(stationHomeTab)}
                  className={`w-full px-4 py-3 rounded-2xl text-xs font-extrabold flex items-center gap-2.5 transition-colors cursor-pointer ${
                    safeActiveTab === 'pos' || safeActiveTab === 'topup' || safeActiveTab === 'redeem'
                      ? 'bg-[#181816] text-white'
                      : 'bg-white border border-[#E9E7E0] text-[#181816] hover:bg-[#ECEAE3]'
                  }`}
                >
                  <ScanLine className="w-4 h-4 shrink-0" />
                  <span>
                    {activeStationMeta.label} · {activeStationMeta.subtitle}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => handleSelectTab('stats')}
                  className={`w-full px-4 py-3 rounded-2xl text-xs font-extrabold flex items-center gap-2.5 transition-colors cursor-pointer ${
                    safeActiveTab === 'stats'
                      ? 'bg-[#181816] text-white'
                      : 'bg-white border border-[#E9E7E0] text-[#181816] hover:bg-[#ECEAE3]'
                  }`}
                >
                  <BarChart3 className="w-4 h-4 shrink-0" />
                  <span>Redeem Stats</span>
                </button>

                <button
                  type="button"
                  onClick={() => handleSelectTab('transactions')}
                  className={`w-full px-4 py-3 rounded-2xl text-xs font-extrabold flex items-center gap-2.5 transition-colors cursor-pointer ${
                    safeActiveTab === 'transactions'
                      ? 'bg-[#181816] text-white'
                      : 'bg-white border border-[#E9E7E0] text-[#181816] hover:bg-[#ECEAE3]'
                  }`}
                >
                  <History className="w-4 h-4 shrink-0" />
                  <span>History</span>
                </button>

                <button
                  type="button"
                  onClick={() => handleSelectTab('report')}
                  className={`w-full px-4 py-3 rounded-2xl text-xs font-extrabold flex items-center gap-2.5 transition-colors cursor-pointer ${
                    safeActiveTab === 'report'
                      ? 'bg-[#181816] text-white'
                      : 'bg-white border border-[#E9E7E0] text-[#181816] hover:bg-[#ECEAE3]'
                  }`}
                >
                  <FileSpreadsheet className="w-4 h-4 shrink-0" />
                  <span>Report (PDF / Excel)</span>
                </button>
              </div>

              {/* Admin / Manager 5-Role Station Switcher */}
              {isAdminAccount && (
                <div className="space-y-2 pt-3 border-t border-[#E9E7E0]">
                  <div className="px-2 text-[11px] font-extrabold uppercase tracking-wider text-[#6E6C64]">
                    Switch Station Role
                  </div>
                  <div className="space-y-1.5">
                    {ADMIN_ROLE_STATIONS.map((st) => {
                      const Icon = st.icon;
                      const isSelected = adminRoleSlug === st.slug;
                      return (
                        <button
                          key={st.slug}
                          type="button"
                          onClick={() => handleAdminSwitchRole(st.slug)}
                          className={`w-full px-3.5 py-2.5 rounded-2xl border text-left flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                            isSelected
                              ? 'bg-[#E6F7F4] border-[#00A88F] text-[#008C76]'
                              : 'bg-white border-[#E9E7E0] text-[#181816] hover:bg-[#ECEAE3]'
                          }`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <Icon className="w-4 h-4 shrink-0" />
                            <div className="min-w-0">
                              <div className="text-xs font-extrabold leading-tight truncate">
                                {st.label}
                              </div>
                              <div className="text-[11px] font-semibold opacity-75 truncate">{st.subtitle}</div>
                            </div>
                          </div>
                          {isSelected && (
                            <span className="text-[10px] font-extrabold uppercase tracking-wide shrink-0">
                              Active
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* App & Account Actions */}
              <div className="space-y-2 pt-3 border-t border-[#E9E7E0]">
                <PWAInstallButton
                  showGuideFallback
                  appName="Caspla Station"
                  className="w-full min-h-[44px] justify-center rounded-full"
                />

                {isAdminAccount && (
                  <Link
                    to="/admin"
                    onClick={() => setShowMenuDrawer(false)}
                    className="w-full min-h-[44px] px-4 rounded-full border border-[#E9E7E0] bg-white hover:bg-[#ECEAE3] text-[#181816] font-extrabold text-xs flex items-center justify-center gap-2 transition-colors"
                  >
                    <LayoutDashboard className="w-4 h-4 text-[#008C76]" />
                    <span>Open Admin Console</span>
                  </Link>
                )}

                <button
                  type="button"
                  onClick={handleSignOut}
                  className="w-full min-h-[44px] px-4 rounded-full border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 font-extrabold text-xs flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  <LogOut className="w-4 h-4" />
                  <span>Sign Out</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
