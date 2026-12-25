import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  GoogleAuthProvider,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
} from 'firebase/auth';
import {
  collection,
  limit,
  onSnapshot,
  orderBy,
  query,
} from 'firebase/firestore';
import {
  Chrome,
  Eye,
  EyeOff,
  LayoutDashboard,
  Loader2,
  Lock,
  LogOut,
  Mail,
  Maximize2,
  Menu,
  Minimize2,
  Share2,
  X,
} from 'lucide-react';
import { auth, db } from '../lib/firebase';
import { useAuth } from '../lib/AuthContext';
import { useSettings } from '../lib/SettingsContext';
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
  formatAuthErrorMessage,
  resolveRoleDestination,
  syncSignedInUserProfile,
} from '../lib/authRedirect';
import {
  CategoryModuleKey,
  COUNTER_CATEGORY_MODULES,
} from '../lib/categoryModules';
import { StoredWristbandDoc } from '../components/Admin/nfcHubHelpers';
import { PWAInstallButton } from '../components/PWAInstallButton';
import UnifiedCounterStation, { StationTab } from '../components/Admin/UnifiedCounterStation';

function parseTabParam(param: string | null): StationTab | null {
  if (
    param === 'pos' ||
    param === 'topup' ||
    param === 'redeem' ||
    param === 'transactions' ||
    param === 'report'
  ) {
    return param;
  }
  return null;
}

export default function MobileBandReader() {
  const { user, profile, loading } = useAuth();
  const { settings } = useSettings();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  // Auth form state
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [redirectingNotice, setRedirectingNotice] = useState<string | null>(null);

  // Active station tab (POS | Top Up | Redeem | Transaction | Report)
  const urlTab = parseTabParam(searchParams.get('tab'));
  const [activeTab, setActiveTab] = useState<StationTab>(urlTab || 'pos');
  const [managerCategoryFilter, setManagerCategoryFilter] = useState<'ALL' | CategoryModuleKey>('ALL');
  const [showAccountSheet, setShowAccountSheet] = useState(false);
  const [shareToast, setShareToast] = useState<string | null>(null);
  const [isFullScreen, setIsFullScreen] = useState(false);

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

  const effectiveRole: NormalizedRole = normalizeRole(profile?.role, user?.email);
  const isRedeemOnly = isRedeemOnlyStaffRole(effectiveRole, user?.email);
  const canUseTopUp = !isRedeemOnly && effectiveRole !== 'fnb_staff';
  const isStationAuthorized = Boolean(user && canUseRedeemPosPwa(profile?.role, user.email));
  const canSwitchCounter = !isRedeemOnly && isManagerOrBoss(effectiveRole, user?.email);

  // Swap manifest for standalone /redeem PWA installability
  useEffect(() => {
    const prevTitle = document.title;
    document.title = 'Caspla Redeem & POS';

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
    if (appleTitle) appleTitle.setAttribute('content', 'Caspla POS');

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
  }, []);

  // Redirect non-station accounts to their workspace
  useEffect(() => {
    if (loading || !user || authBusy) return;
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
  }, [loading, user, profile, isStationAuthorized, authBusy, navigate]);

  // Enforce role-safe tab
  useEffect(() => {
    if (!isStationAuthorized) return;
    if (isRedeemOnly && (activeTab === 'pos' || activeTab === 'topup')) {
      setActiveTab('redeem');
    } else if (!canUseTopUp && activeTab === 'topup') {
      setActiveTab('pos');
    }
  }, [isStationAuthorized, isRedeemOnly, canUseTopUp, activeTab]);

  const handleSelectTab = useCallback(
    (tab: StationTab) => {
      const safeTab: StationTab =
        isRedeemOnly && (tab === 'pos' || tab === 'topup')
          ? 'redeem'
          : !canUseTopUp && tab === 'topup'
          ? 'pos'
          : tab;
      setActiveTab(safeTab);
      const next = new URLSearchParams(searchParams);
      next.set('tab', safeTab);
      setSearchParams(next, { replace: true });
    },
    [isRedeemOnly, canUseTopUp, searchParams, setSearchParams]
  );

  // Live Firestore subscriptions
  useEffect(() => {
    if (!isStationAuthorized) return;

    const unsubBands = onSnapshot(
      query(collection(db, 'rfid_wristbands'), orderBy('updatedAt', 'desc'), limit(1200)),
      (snap) => {
        setWristbands(
          snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as StoredWristbandDoc))
        );
      },
      () => {
        onSnapshot(
          query(collection(db, 'rfid_wristbands'), limit(1200)),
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
      query(collection(db, 'bookings'), orderBy('createdAt', 'desc'), limit(600)),
      (snap) => {
        setBookings(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as Booking)));
      },
      () => {
        onSnapshot(
          query(collection(db, 'bookings'), limit(600)),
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
          title: 'Caspla Redeem & POS',
          text: 'Open or install the Caspla POS, Top Up & Redeem station:',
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

  const finishRedeemAuth = async (params: {
    uid: string;
    email?: string | null;
    displayName?: string | null;
    photoURL?: string | null;
  }) => {
    const synced = await syncSignedInUserProfile(params);
    const dest = resolveRoleDestination({
      role: synced.role,
      email: params.email,
      origin: 'redeem',
    });
    if (!canUseRedeemPosPwa(synced.role, params.email)) {
      const roleLabel = getRoleDisplayLabel(synced.role, params.email);
      setRedirectingNotice(`Signed in as ${roleLabel}. Redirecting...`);
      navigate(dest, { replace: true });
    }
  };

  const handleEmailSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthBusy(true);
    setAuthError(null);
    try {
      const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
      await finishRedeemAuth({
        uid: cred.user.uid,
        email: cred.user.email,
        displayName: cred.user.displayName,
        photoURL: cred.user.photoURL,
      });
    } catch (err: any) {
      setAuthError(formatAuthErrorMessage(err));
    } finally {
      setAuthBusy(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setAuthBusy(true);
    setAuthError(null);
    try {
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });
      const cred = await signInWithPopup(auth, provider);
      await finishRedeemAuth({
        uid: cred.user.uid,
        email: cred.user.email,
        displayName: cred.user.displayName,
        photoURL: cred.user.photoURL,
      });
    } catch (err: any) {
      setAuthError(formatAuthErrorMessage(err));
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSignOut = async () => {
    setShowAccountSheet(false);
    setRedirectingNotice(null);
    await signOut(auth);
  };

  // Loading / Redirecting State
  if (loading || redirectingNotice) {
    return (
      <div className="min-h-screen bg-[#F7F6F2] flex items-center justify-center p-6">
        <div className="bg-white rounded-2xl border border-[#EBE9E2] p-8 max-w-sm w-full text-center space-y-3">
          <Loader2 className="w-7 h-7 animate-spin text-[#0F766E] mx-auto" />
          <p className="text-sm font-semibold text-slate-800">
            {redirectingNotice || 'Loading station...'}
          </p>
        </div>
      </div>
    );
  }

  // Staff Sign-In Screen
  if (!user || !isStationAuthorized) {
    return (
      <div className="min-h-screen bg-[#F7F6F2] flex items-center justify-center p-4">
        <div className="w-full max-w-sm bg-white border border-[#EBE9E2] rounded-3xl p-7 shadow-xs space-y-5">
          <div className="text-center space-y-1.5">
            <div className="w-12 h-12 rounded-2xl bg-[#0F766E] text-white flex items-center justify-center mx-auto">
              <Lock className="w-5 h-5" />
            </div>
            <h1 className="text-lg font-bold text-slate-900">
              {settings?.siteName || 'Caspla Bali'} · POS &amp; Redeem
            </h1>
            <p className="text-xs text-slate-500">
              Sign in with your staff account to access POS, Top Up, and Redeem.
            </p>
          </div>

          {authError && (
            <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 font-medium">
              {authError}
            </div>
          )}

          <form onSubmit={handleEmailSignIn} className="space-y-3">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Email</label>
              <div className="relative">
                <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="staff@casplabali.com"
                  className="w-full pl-9 pr-3 py-2.5 text-sm border border-slate-200 rounded-xl bg-slate-50 focus:bg-white focus:outline-none focus:border-[#0F766E]"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Password</label>
              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full pl-3 pr-10 py-2.5 text-sm border border-slate-200 rounded-xl bg-slate-50 focus:bg-white focus:outline-none focus:border-[#0F766E]"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((s) => !s)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                  aria-label="Toggle password visibility"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={authBusy}
              className="w-full py-3 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-sm font-bold transition-colors cursor-pointer disabled:opacity-50"
            >
              {authBusy ? 'Signing in...' : 'Sign In'}
            </button>
          </form>

          <button
            type="button"
            disabled={authBusy}
            onClick={handleGoogleSignIn}
            className="w-full py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700 inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
          >
            <Chrome className="w-4 h-4 text-[#0F766E]" />
            <span>Continue with Google</span>
          </button>
        </div>
      </div>
    );
  }

  const safeActiveTab: StationTab =
    isRedeemOnly && (activeTab === 'pos' || activeTab === 'topup') ? 'redeem' : activeTab;

  return (
    <div className="h-screen flex flex-col overflow-hidden bg-[#F8FAFC] text-slate-900">
      {/* Compact Brand Header */}
      <header className="shrink-0 z-30 bg-[#0F766E] text-white px-3.5 sm:px-4 h-12 flex items-center justify-between gap-3 shadow-xs">
        <div className="min-w-0 flex items-center gap-2.5">
          <div className="text-sm font-bold leading-tight truncate">Caspla POS &amp; Redeem</div>
          <span className="hidden sm:inline text-[11px] text-teal-100/90 leading-tight truncate">
            · {getRoleDisplayLabel(effectiveRole, user.email)}
            {profile?.displayName ? ` · ${profile.displayName}` : ''}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={handleToggleFullScreen}
            title={isFullScreen ? 'Exit Full Screen' : 'Full Screen'}
            aria-label={isFullScreen ? 'Exit Full Screen' : 'Enter Full Screen'}
            className="p-2 rounded-lg bg-white/10 hover:bg-white/20 transition-colors cursor-pointer"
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
            className="px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <Share2 className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Share</span>
          </button>
          <button
            type="button"
            onClick={() => setShowAccountSheet(true)}
            aria-label="Open station menu"
            className="p-2 rounded-lg bg-white/10 hover:bg-white/20 transition-colors cursor-pointer"
          >
            <Menu className="w-4 h-4" />
          </button>
        </div>
      </header>

      {shareToast && (
        <div className="fixed top-14 right-4 z-50 bg-slate-900 text-white text-xs font-semibold px-3.5 py-2 rounded-xl shadow-lg">
          {shareToast}
        </div>
      )}

      {/* Full-Screen 3-Column POS | Top Up | Redeem | Transaction | Report Workspace */}
      <main className="flex-1 min-h-0 w-full flex flex-col overflow-hidden">
        <UnifiedCounterStation
          effectiveRole={effectiveRole}
          wristbands={wristbands}
          bookings={bookings}
          currentUserProfile={profile}
          initialView={safeActiveTab}
          controlledTab={safeActiveTab}
          onTabChange={handleSelectTab}
          mobileBottomDock
          fullScreenShell
          isFullScreen={isFullScreen}
          onToggleFullScreen={handleToggleFullScreen}
          divisionFilter={managerCategoryFilter}
        />
      </main>

      {/* Account, Division Filter & Sign Out Sheet */}
      {showAccountSheet && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setShowAccountSheet(false)}
        >
          <div
            className="w-full sm:max-w-sm bg-white rounded-t-3xl sm:rounded-2xl shadow-2xl border border-[#E2E8F0] overflow-hidden pb-[env(safe-area-inset-bottom)]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-10 h-1.5 bg-slate-300 rounded-full mx-auto mt-2.5 sm:hidden" />

            <div className="px-5 py-4 border-b border-[#F1F5F9] flex items-center justify-between">
              <div className="min-w-0">
                <div className="text-sm font-bold text-[#0F172A] truncate">
                  {profile?.displayName || user.displayName || user.email}
                </div>
                <div className="text-xs text-[#0F766E] font-semibold">
                  {getRoleDisplayLabel(effectiveRole, user.email)}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowAccountSheet(false)}
                aria-label="Close station menu"
                className="min-w-[36px] min-h-[36px] rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              {canSwitchCounter && (
                <div className="space-y-2">
                  <div className="text-xs font-bold text-[#475569]">
                    Division Scope
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => setManagerCategoryFilter('ALL')}
                      className={`min-h-[36px] px-3 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                        managerCategoryFilter === 'ALL'
                          ? 'bg-[#0F766E] text-white'
                          : 'bg-[#F1F5F9] text-[#334155] hover:bg-slate-200'
                      }`}
                    >
                      All
                    </button>
                    {COUNTER_CATEGORY_MODULES.map((mod) => (
                      <button
                        key={mod.key}
                        type="button"
                        onClick={() => setManagerCategoryFilter(mod.key)}
                        className={`min-h-[36px] px-3 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                          managerCategoryFilter === mod.key
                            ? 'bg-[#0F766E] text-white'
                            : 'bg-[#F1F5F9] text-[#334155] hover:bg-slate-200'
                        }`}
                      >
                        {mod.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="space-y-2">
                <PWAInstallButton
                  showGuideFallback
                  appName="Caspla Redeem & POS"
                  className="w-full min-h-[44px] justify-center rounded-xl"
                />

                {canSwitchCounter && (
                  <Link
                    to="/admin"
                    onClick={() => setShowAccountSheet(false)}
                    className="w-full min-h-[44px] px-4 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] hover:bg-slate-100 text-[#0F172A] font-bold text-xs flex items-center justify-center gap-2 transition-colors"
                  >
                    <LayoutDashboard className="w-4 h-4 text-[#0F766E]" />
                    <span>Open Admin Console</span>
                  </Link>
                )}

                <button
                  type="button"
                  onClick={handleSignOut}
                  className="w-full min-h-[44px] px-4 rounded-xl border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 font-bold text-xs flex items-center justify-center gap-2 transition-colors cursor-pointer"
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
