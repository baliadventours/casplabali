import React, { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { collection, limit, onSnapshot, orderBy, query } from 'firebase/firestore';
import {
  ArrowLeft,
  BarChart3,
  Compass,
  FileSpreadsheet,
  History,
  Lock,
  Maximize2,
  Menu,
  Minimize2,
  ScanLine,
  Ship,
  Store,
  Utensils,
  Waves,
  X,
} from 'lucide-react';
import { db } from '../lib/firebase';
import { useAuth } from '../lib/AuthContext';
import {
  isManagerOrBoss,
  isRedeemOnlyStaffRole,
  isStaffDashboardRole,
  NormalizedRole,
  normalizeRole,
} from '../lib/rbac';
import { Booking } from '../types';
import { StoredWristbandDoc } from '../components/Admin/nfcHubHelpers';
import UnifiedCounterStation, { StationTab } from '../components/Admin/UnifiedCounterStation';

type StationRoleSlug = 'boat' | 'watersport' | 'fnb' | 'tour' | 'counter';

const ROLE_STATIONS: Array<{
  slug: StationRoleSlug;
  role: NormalizedRole;
  label: string;
  subtitle: string;
  defaultTab: StationTab;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { slug: 'boat', role: 'boat_staff', label: 'Boat', subtitle: 'Boarding', defaultTab: 'redeem', icon: Ship },
  { slug: 'watersport', role: 'watersport_staff', label: 'Watersport', subtitle: 'Watersport Items', defaultTab: 'redeem', icon: Waves },
  { slug: 'fnb', role: 'fnb_staff', label: 'F&B', subtitle: 'Restaurant POS', defaultTab: 'pos', icon: Utensils },
  { slug: 'tour', role: 'tour_staff', label: 'Tour', subtitle: 'Tour Items', defaultTab: 'redeem', icon: Compass },
  { slug: 'counter', role: 'counter', label: 'Counter', subtitle: 'Add-On & Top-Up', defaultTab: 'pos', icon: Store },
];

export default function RedeemStationPage() {
  const { user, profile, loading } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [wristbands, setWristbands] = useState<StoredWristbandDoc[]>([]);
  const [isFullScreen, setIsFullScreen] = useState(false);
  const [showMenu, setShowMenu] = useState(false);

  const rawRoleParam = searchParams.get('role') as StationRoleSlug | null;
  const [adminRoleSlug, setAdminRoleSlug] = useState<StationRoleSlug>(
    rawRoleParam && ROLE_STATIONS.some((r) => r.slug === rawRoleParam) ? rawRoleParam : 'counter'
  );
  const [activeTab, setActiveTab] = useState<StationTab>('pos');

  const isStaff = Boolean(user && isStaffDashboardRole(profile?.role, user.email));
  const accountRole = normalizeRole(profile?.role, user?.email);
  const isAdminAccount = isManagerOrBoss(accountRole, user?.email);

  const activeStationRole: NormalizedRole = isAdminAccount
    ? ROLE_STATIONS.find((s) => s.slug === adminRoleSlug)?.role || 'counter'
    : accountRole;

  const activeMeta =
    ROLE_STATIONS.find((s) => s.role === activeStationRole) || ROLE_STATIONS[ROLE_STATIONS.length - 1];
  const isRedeemOnly = isRedeemOnlyStaffRole(activeStationRole, null);
  const stationHomeTab: StationTab = isRedeemOnly ? 'redeem' : 'pos';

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
      // Graceful CSS fixed inset-0 fallback
    }
  }, [isFullScreen]);

  const handleSwitchRole = (slug: StationRoleSlug) => {
    const meta = ROLE_STATIONS.find((r) => r.slug === slug);
    if (!meta) return;
    setAdminRoleSlug(slug);
    setActiveTab(meta.defaultTab);
    setShowMenu(false);
    const next = new URLSearchParams(searchParams);
    next.set('role', slug);
    setSearchParams(next, { replace: true });
  };

  useEffect(() => {
    if (!isStaff) return;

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
  }, [isStaff]);

  const safeActiveTab: StationTab =
    isRedeemOnly && (activeTab === 'pos' || activeTab === 'topup') ? 'redeem' : activeTab;

  return (
    <div className="h-screen flex flex-col overflow-hidden bg-[#F8FAFC] text-[#0F172A]">
      <header className="shrink-0 bg-[#0F766E] text-white px-4 h-12 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <activeMeta.icon className="w-4 h-4 text-teal-100 shrink-0" />
          <span className="text-sm font-bold tracking-tight truncate">
            {activeMeta.label} · {activeMeta.subtitle}
          </span>
        </div>

        {isAdminAccount && (
          <div className="hidden lg:flex items-center gap-1 bg-white/10 p-0.5 rounded-xl shrink-0">
            {ROLE_STATIONS.map((st) => {
              const Icon = st.icon;
              const isSelected = adminRoleSlug === st.slug;
              return (
                <button
                  key={st.slug}
                  type="button"
                  onClick={() => handleSwitchRole(st.slug)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                    isSelected ? 'bg-white text-[#0F766E]' : 'text-teal-50 hover:bg-white/15'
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
            className="p-2 rounded-lg bg-white/10 hover:bg-white/20 text-white transition-colors cursor-pointer"
          >
            {isFullScreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
          </button>
          <Link
            to="/admin?menu=plugin-pos"
            className="hidden sm:inline-flex text-xs font-semibold text-teal-50 hover:text-white items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/20"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Admin</span>
          </Link>
          <button
            type="button"
            onClick={() => setShowMenu(true)}
            aria-label="Open menu"
            className="p-2 rounded-lg bg-white/15 hover:bg-white/25 text-white transition-colors cursor-pointer"
          >
            <Menu className="h-4 w-4" />
          </button>
        </div>
      </header>

      <main className="flex-1 min-h-0 w-full flex flex-col overflow-hidden">
        {loading ? (
          <div className="flex-1 flex items-center justify-center p-6">
            <div className="max-w-md w-full bg-white rounded-2xl border border-[#E2E8F0] p-8 text-center text-xs text-[#64748B]">
              Loading station...
            </div>
          </div>
        ) : !isStaff ? (
          <div className="flex-1 flex items-center justify-center p-6">
            <div className="max-w-md w-full bg-white rounded-2xl border border-[#E2E8F0] p-8 text-center space-y-4">
              <div className="h-12 w-12 rounded-2xl bg-[#F0FDFA] text-[#0F766E] flex items-center justify-center mx-auto">
                <Lock className="h-5 w-5" />
              </div>
              <div className="space-y-1">
                <h1 className="text-base font-bold text-[#0F172A]">Staff Sign-In Required</h1>
                <p className="text-xs text-[#64748B]">
                  Sign in with an authorized Caspla Bali staff account to operate this station.
                </p>
              </div>
              <Link
                to="/login"
                className="inline-flex items-center justify-center px-5 py-2.5 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold transition-colors"
              >
                Sign In
              </Link>
            </div>
          </div>
        ) : (
          <UnifiedCounterStation
            bookings={bookings}
            wristbands={wristbands}
            effectiveRole={activeStationRole}
            currentUserProfile={profile}
            initialView={safeActiveTab}
            controlledTab={safeActiveTab}
            onTabChange={(t) => {
              setActiveTab(t);
              setShowMenu(false);
            }}
            mobileBottomDock
            fullScreenShell
            hideSidebar
            isFullScreen={isFullScreen}
            onToggleFullScreen={handleToggleFullScreen}
          />
        )}
      </main>

      {showMenu && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex justify-end"
          onClick={() => setShowMenu(false)}
        >
          <div
            className="w-full max-w-xs bg-white h-full shadow-2xl border-l border-[#E2E8F0] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-[#F1F5F9] flex items-center justify-between">
              <span className="text-sm font-bold text-[#0F172A]">Station Menu</span>
              <button
                type="button"
                onClick={() => setShowMenu(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-4 space-y-4">
              <div className="space-y-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setActiveTab(stationHomeTab);
                    setShowMenu(false);
                  }}
                  className={`w-full px-3.5 py-2.5 rounded-xl text-xs font-bold flex items-center gap-2.5 cursor-pointer ${
                    safeActiveTab === 'pos' || safeActiveTab === 'topup' || safeActiveTab === 'redeem'
                      ? 'bg-[#0F766E] text-white'
                      : 'text-[#0F172A] hover:bg-[#F1F5F9]'
                  }`}
                >
                  <ScanLine className="w-4 h-4" />
                  <span>{activeMeta.label} · {activeMeta.subtitle}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setActiveTab('stats');
                    setShowMenu(false);
                  }}
                  className={`w-full px-3.5 py-2.5 rounded-xl text-xs font-bold flex items-center gap-2.5 cursor-pointer ${
                    safeActiveTab === 'stats' ? 'bg-[#0F766E] text-white' : 'text-[#0F172A] hover:bg-[#F1F5F9]'
                  }`}
                >
                  <BarChart3 className="w-4 h-4" />
                  <span>Redeem Stats</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setActiveTab('transactions');
                    setShowMenu(false);
                  }}
                  className={`w-full px-3.5 py-2.5 rounded-xl text-xs font-bold flex items-center gap-2.5 cursor-pointer ${
                    safeActiveTab === 'transactions'
                      ? 'bg-[#0F766E] text-white'
                      : 'text-[#0F172A] hover:bg-[#F1F5F9]'
                  }`}
                >
                  <History className="w-4 h-4" />
                  <span>History</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setActiveTab('report');
                    setShowMenu(false);
                  }}
                  className={`w-full px-3.5 py-2.5 rounded-xl text-xs font-bold flex items-center gap-2.5 cursor-pointer ${
                    safeActiveTab === 'report' ? 'bg-[#0F766E] text-white' : 'text-[#0F172A] hover:bg-[#F1F5F9]'
                  }`}
                >
                  <FileSpreadsheet className="w-4 h-4" />
                  <span>Report (PDF / Excel)</span>
                </button>
              </div>

              {isAdminAccount && (
                <div className="space-y-1.5 pt-3 border-t border-[#F1F5F9]">
                  <div className="px-2 text-[11px] font-bold uppercase tracking-wider text-[#64748B]">
                    Switch Station Role
                  </div>
                  {ROLE_STATIONS.map((st) => {
                    const Icon = st.icon;
                    const isSelected = adminRoleSlug === st.slug;
                    return (
                      <button
                        key={st.slug}
                        type="button"
                        onClick={() => handleSwitchRole(st.slug)}
                        className={`w-full px-3.5 py-2.5 rounded-xl border text-left flex items-center gap-2.5 cursor-pointer ${
                          isSelected
                            ? 'bg-[#F0FDFA] border-[#0F766E] text-[#0F766E]'
                            : 'bg-white border-[#E2E8F0] text-[#334155] hover:bg-[#F8FAFC]'
                        }`}
                      >
                        <Icon className="w-4 h-4 shrink-0" />
                        <div className="min-w-0">
                          <div className="text-xs font-bold leading-tight">{st.label}</div>
                          <div className="text-[11px] opacity-75">{st.subtitle}</div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
