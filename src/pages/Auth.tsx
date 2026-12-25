import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate, useLocation, useSearchParams, Link } from 'react-router-dom';
import {
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signInWithPopup,
  GoogleAuthProvider,
  sendPasswordResetEmail,
  signOut,
} from 'firebase/auth';
import { auth } from '../lib/firebase';
import { confirmD1PasswordReset } from '../lib/d1AuthAdapter';
import {
  Mail,
  Lock,
  User,
  ArrowRight,
  Chrome,
  Eye,
  EyeOff,
  Loader2,
  Smartphone,
  LogOut,
  CheckCircle2,
  AlertCircle,
  Briefcase,
  ShieldCheck,
  QrCode,
  Search,
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { useSettings } from '../lib/SettingsContext';
import { useAuth } from '../lib/AuthContext';
import { getRoleDisplayLabel, isStaffDashboardRole, normalizeRole } from '../lib/rbac';
import {
  canUseRedeemPosPwa,
  formatAuthErrorMessage,
  resolveRoleDestination,
  syncSignedInUserProfile,
} from '../lib/authRedirect';

type AuthMode = 'signin' | 'signup' | 'forgot' | 'reset';
type PortalIntent = 'agent' | 'staff';

function extractRequestedFrom(state: unknown): string | null {
  if (!state || typeof state !== 'object') return null;
  const rawFrom = (state as { from?: unknown }).from;
  if (typeof rawFrom === 'string') return rawFrom;
  if (rawFrom && typeof rawFrom === 'object') {
    const pathname = (rawFrom as { pathname?: unknown }).pathname;
    const search = (rawFrom as { search?: unknown }).search;
    if (typeof pathname === 'string') {
      return `${pathname}${typeof search === 'string' ? search : ''}`;
    }
  }
  return null;
}

export default function Auth() {
  const { settings } = useSettings();
  const { user: activeUser, profile: activeProfile, loading: authContextLoading } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const resetToken = searchParams.get('token') || '';
  const initialModeParam = searchParams.get('mode');
  const initialPortalParam = searchParams.get('portal');

  const [portalIntent, setPortalIntent] = useState<PortalIntent>(
    initialPortalParam === 'staff' ? 'staff' : 'agent'
  );
  const [mode, setMode] = useState<AuthMode>(
    initialModeParam === 'reset' && resetToken ? 'reset' : 'signin'
  );
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [resetSent, setResetSent] = useState(false);

  const navigate = useNavigate();
  const location = useLocation();
  const requestedFrom = useMemo(() => extractRequestedFrom(location.state), [location.state]);

  useEffect(() => {
    if (searchParams.get('mode') === 'reset' && searchParams.get('token')) {
      setMode('reset');
      setError(null);
    }
  }, [searchParams]);

  const brandParts = useMemo(() => {
    const safeName = String(settings?.siteName || 'Caspla Bali Group').trim() || 'Caspla Bali Group';
    const pieces = safeName.split(/\s+/);
    return {
      first: pieces[0] || 'Caspla',
      rest: pieces.slice(1).join(' ') || 'Bali Group',
      full: safeName,
    };
  }, [settings?.siteName]);

  const handleModeChange = (newMode: AuthMode) => {
    setMode(newMode);
    setError(null);
    setResetSent(false);
    if (newMode !== 'reset' && (searchParams.has('mode') || searchParams.has('token'))) {
      setSearchParams({}, { replace: true });
    }
  };

  const completeSignInRedirect = async (params: {
    uid: string;
    email?: string | null;
    displayName?: string | null;
    photoURL?: string | null;
    fallbackName?: string;
    isNewSignup?: boolean;
  }) => {
    const synced = await syncSignedInUserProfile(params);
    const destination = resolveRoleDestination({
      role: synced.role,
      email: params.email,
      origin: 'login',
      requestedFrom,
    });
    navigate(destination, { replace: true });
  };

  const handleGoogleLogin = async () => {
    setLoading(true);
    setError(null);
    try {
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });
      const result = await signInWithPopup(auth, provider);
      const signedInUser = result.user;
      await completeSignInRedirect({
        uid: signedInUser.uid,
        email: signedInUser.email,
        displayName: signedInUser.displayName,
        photoURL: signedInUser.photoURL,
      });
    } catch (err: any) {
      setError(formatAuthErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);

    const trimmedEmail = email.trim();

    try {
      if (mode === 'signin' || mode === 'signup') {
        const credential =
          mode === 'signin'
            ? await signInWithEmailAndPassword(auth, trimmedEmail, password)
            : await createUserWithEmailAndPassword(auth, trimmedEmail, password);

        const signedInUser = credential.user;
        await completeSignInRedirect({
          uid: signedInUser.uid,
          email: signedInUser.email || trimmedEmail,
          displayName: signedInUser.displayName,
          photoURL: signedInUser.photoURL,
          fallbackName: mode === 'signup' ? fullName : undefined,
          isNewSignup: mode === 'signup',
        });
      } else if (mode === 'forgot') {
        await sendPasswordResetEmail(auth, trimmedEmail);
        setResetSent(true);
      } else if (mode === 'reset') {
        if (password.length < 6) {
          throw new Error('Password must be at least 6 characters.');
        }
        if (password !== confirmPassword) {
          throw new Error('Passwords do not match.');
        }
        const credential = await confirmD1PasswordReset(resetToken, password);
        const signedInUser = credential.user;
        await completeSignInRedirect({
          uid: signedInUser.uid,
          email: signedInUser.email,
          displayName: signedInUser.displayName,
          photoURL: signedInUser.photoURL,
        });
      }
    } catch (err: any) {
      setError(formatAuthErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  const handleSwitchAccount = async () => {
    setLoading(true);
    setError(null);
    try {
      await signOut(auth);
    } catch (err: any) {
      setError(formatAuthErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  const activeDestination = useMemo(() => {
    if (!activeUser) return '/';
    return resolveRoleDestination({
      role: activeProfile?.role,
      email: activeUser.email,
      origin: 'login',
      requestedFrom,
    });
  }, [activeUser, activeProfile?.role, requestedFrom]);

  const activeNormRole = activeUser
    ? normalizeRole(activeProfile?.role, activeUser.email)
    : null;
  const activeRoleLabel = activeUser
    ? getRoleDisplayLabel(activeProfile?.role, activeUser.email)
    : '';
  const activeCanUseStation = activeUser
    ? canUseRedeemPosPwa(activeProfile?.role, activeUser.email)
    : false;
  const activeIsStaff = activeUser
    ? isStaffDashboardRole(activeProfile?.role, activeUser.email)
    : false;
  const activeIsAgent = activeNormRole === 'agent';

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-[#0F172A] flex flex-col">
      {/* Main Full-Viewport Split Grid */}
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 min-h-screen">
        {/* Left Brand & Partner Gateway Panel (Desktop) */}
        <aside className="hidden lg:flex lg:col-span-5 xl:col-span-5 bg-[#0F172A] text-white flex-col justify-between p-10 xl:p-14 relative overflow-hidden">
          <div className="relative z-10 space-y-12">
            {/* Brand Mark */}
            <div className="flex items-center gap-3">
              {settings?.logoURL ? (
                <img
                  src={settings.logoURL}
                  alt={brandParts.full}
                  referrerPolicy="no-referrer"
                  className="h-11 w-auto object-contain bg-white rounded-xl px-2.5 py-1.5"
                />
              ) : (
                <div className="text-xl font-bold tracking-tight text-white">
                  {brandParts.first}{' '}
                  <span className="text-[#14B8A6]">{brandParts.rest}</span>
                </div>
              )}
            </div>

            {/* Editorial Headline */}
            <div className="space-y-4 max-w-md">
              <p className="text-xs font-semibold text-[#5EEAD4] tracking-wide">
                Partner &amp; Operations Portal
              </p>
              <h1 className="text-3xl xl:text-4xl font-bold tracking-tight leading-tight text-white [text-wrap:balance]">
                One workspace for Travel Agents and Island Operations.
              </h1>
              <p className="text-sm text-slate-300 leading-relaxed">
                Book directly at your contracted net rate or commission terms, track guest wristband redemptions, download invoices, and submit payment confirmations in real time.
              </p>
            </div>

            {/* Concise 3-item Operational Overview */}
            <div className="space-y-5 pt-4 border-t border-white/10 max-w-md">
              <div className="space-y-1">
                <div className="text-sm font-semibold text-white">
                  01. Contract Rate &amp; Commission Booking
                </div>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Automatic net-rate or percentage commission calculation across Fastboat, Tours, Watersports, and Packages.
                </p>
              </div>
              <div className="space-y-1">
                <div className="text-sm font-semibold text-white">
                  02. Live Invoices &amp; Payment Confirmation
                </div>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Review open balances, download printable invoices, submit bank transfers, and track commission payouts.
                </p>
              </div>
              <div className="space-y-1">
                <div className="text-sm font-semibold text-white">
                  03. Unified Operations &amp; NFC Wristband Station
                </div>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Staff accounts automatically route to Reservations, Ticketing, Accounting, or the POS &amp; Redeem station.
                </p>
              </div>
            </div>
          </div>

          {/* Quiet Footer Links */}
          <div className="relative z-10 pt-8 border-t border-white/10 flex flex-wrap items-center justify-between gap-4 text-xs text-slate-400">
            <span>{brandParts.full} · Nusa Penida &amp; Sanur</span>
            <div className="flex items-center gap-4">
              <Link to="/kiosk" className="hover:text-white transition-colors">
                Guest Kiosk
              </Link>
              <Link to="/track-booking" className="hover:text-white transition-colors">
                Track Booking
              </Link>
            </div>
          </div>
        </aside>

        {/* Right Sign-In Column */}
        <section className="lg:col-span-7 xl:col-span-7 flex flex-col items-center justify-center px-4 sm:px-8 py-10">
          {/* Mobile Brand Header */}
          <div className="lg:hidden mb-6 text-center">
            {settings?.logoURL ? (
              <img
                src={settings.logoURL}
                alt={brandParts.full}
                referrerPolicy="no-referrer"
                className="h-12 w-auto object-contain mx-auto"
              />
            ) : (
              <div className="text-2xl font-bold tracking-tight text-[#0F172A]">
                {brandParts.first}{' '}
                <span className="text-[#0F766E]">{brandParts.rest}</span>
              </div>
            )}
          </div>

          <div className="w-full max-w-[440px] bg-white rounded-2xl border border-[#E2E8F0] shadow-xs p-6 sm:p-8">
            {!authContextLoading && activeUser ? (
              <div className="space-y-5 text-center">
                <div className="w-12 h-12 rounded-2xl bg-[#F0FDFA] border border-[#99F6E4] text-[#0F766E] flex items-center justify-center mx-auto">
                  <CheckCircle2 className="w-6 h-6" />
                </div>
                <div className="space-y-1">
                  <h2 className="text-xl font-bold text-[#0F172A]">Signed In</h2>
                  <p className="text-sm text-[#475569] font-medium">
                    {activeProfile?.displayName || activeUser.displayName || activeUser.email}
                  </p>
                  <p className="text-xs text-[#64748B]">
                    {activeUser.email} · <span className="font-semibold text-[#0F766E]">{activeRoleLabel}</span>
                  </p>
                </div>

                {error && (
                  <div className="p-3.5 bg-red-50 text-red-700 text-xs font-medium rounded-xl border border-red-200 flex items-start gap-2 text-left">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{error}</span>
                  </div>
                )}

                <div className="space-y-2.5 pt-1">
                  <button
                    type="button"
                    onClick={() => navigate(activeDestination, { replace: true })}
                    className="w-full min-h-[46px] rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white font-semibold text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer"
                  >
                    <span>
                      {activeIsAgent
                        ? 'Open Agent Partner Portal'
                        : activeIsStaff
                        ? 'Continue to Operations Workspace'
                        : 'Continue to Account'}
                    </span>
                    <ArrowRight className="w-4 h-4" />
                  </button>

                  {activeCanUseStation &&
                    activeDestination !== '/redeem' &&
                    !activeDestination.startsWith('/redeem?') && (
                      <Link
                        to="/redeem"
                        className="w-full min-h-[44px] rounded-xl bg-[#F0FDFA] hover:bg-[#CCFBF1] border border-[#99F6E4] text-[#0F766E] font-semibold text-sm flex items-center justify-center gap-2 transition-colors"
                      >
                        <Smartphone className="w-4 h-4" />
                        <span>Open POS, Top Up &amp; Redeem</span>
                      </Link>
                    )}

                  <button
                    type="button"
                    disabled={loading}
                    onClick={handleSwitchAccount}
                    className="w-full min-h-[44px] rounded-xl border border-[#E2E8F0] bg-white hover:bg-[#F8FAFC] text-[#475569] font-semibold text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <LogOut className="w-4 h-4" />
                    <span>Sign Out &amp; Switch Account</span>
                  </button>
                </div>
              </div>
            ) : (
              <AnimatePresence mode="wait">
                <motion.div
                  key={mode}
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{ duration: 0.16 }}
                >
                  {/* Segmented Role Context Selector */}
                  {mode === 'signin' && (
                    <div
                      role="tablist"
                      aria-label="Account type"
                      className="grid grid-cols-2 gap-1 p-1 bg-[#F1F5F9] rounded-xl mb-6"
                    >
                      <button
                        type="button"
                        role="tab"
                        aria-selected={portalIntent === 'agent'}
                        onClick={() => setPortalIntent('agent')}
                        className={`min-h-[40px] px-3 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                          portalIntent === 'agent'
                            ? 'bg-white text-[#0F172A] shadow-xs'
                            : 'text-[#64748B] hover:text-[#0F172A]'
                        }`}
                      >
                        <Briefcase className="w-3.5 h-3.5 text-[#0F766E]" />
                        <span>Travel Agent</span>
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={portalIntent === 'staff'}
                        onClick={() => setPortalIntent('staff')}
                        className={`min-h-[40px] px-3 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                          portalIntent === 'staff'
                            ? 'bg-white text-[#0F172A] shadow-xs'
                            : 'text-[#64748B] hover:text-[#0F172A]'
                        }`}
                      >
                        <ShieldCheck className="w-3.5 h-3.5 text-[#0F766E]" />
                        <span>Staff &amp; Ops</span>
                      </button>
                    </div>
                  )}

                  <div className="mb-6">
                    <h2 className="text-2xl font-bold text-[#0F172A] mb-1 tracking-tight">
                      {mode === 'signin'
                        ? portalIntent === 'agent'
                          ? 'Agent Partner Sign In'
                          : 'Staff & Operations Sign In'
                        : mode === 'signup'
                        ? 'Create Partner Account'
                        : mode === 'reset'
                        ? 'Set a New Password'
                        : 'Reset Password'}
                    </h2>
                    <p className="text-[#64748B] text-sm">
                      {mode === 'signin'
                        ? portalIntent === 'agent'
                          ? 'Manage bookings, contract rates, invoices, and commissions.'
                          : 'Sign in with your Caspla staff credentials.'
                        : mode === 'signup'
                        ? 'Register with your approved partner email address.'
                        : mode === 'reset'
                        ? 'Enter your new password below to restore access.'
                        : 'Enter your account email to receive a reset link.'}
                    </p>
                  </div>

                  {error && (
                    <div className="mb-5 p-3.5 bg-red-50 text-red-700 text-xs font-medium rounded-xl border border-red-200 flex items-start gap-2">
                      <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
                      <span>{error}</span>
                    </div>
                  )}

                  {resetSent ? (
                    <div className="text-center py-2">
                      <div className="w-12 h-12 bg-[#F0FDFA] border border-[#99F6E4] text-[#0F766E] rounded-2xl flex items-center justify-center mx-auto mb-4">
                        <Mail className="h-6 w-6" />
                      </div>
                      <h3 className="text-lg font-bold mb-1.5 text-[#0F172A]">Check your email</h3>
                      <p className="text-[#64748B] mb-6 text-sm">
                        We sent a password reset link to{' '}
                        <span className="font-semibold text-[#0F172A]">{email}</span>
                      </p>
                      <button
                        type="button"
                        onClick={() => handleModeChange('signin')}
                        className="text-[#0F766E] font-semibold text-sm hover:underline cursor-pointer"
                      >
                        Back to Sign In
                      </button>
                    </div>
                  ) : (
                    <form onSubmit={handleSubmit} className="space-y-4">
                      {mode === 'signup' && (
                        <div className="space-y-1.5">
                          <label className="text-xs font-semibold text-[#475569]">
                            Full name or Agency name
                          </label>
                          <div className="relative">
                            <User className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                            <input
                              type="text"
                              required
                              autoComplete="name"
                              value={fullName}
                              onChange={(e) => setFullName(e.target.value)}
                              className="w-full min-h-[44px] bg-[#F8FAFC] border border-[#E2E8F0] rounded-xl pl-10 pr-4 py-2.5 text-sm focus:bg-white focus:border-[#0F766E] focus:ring-2 focus:ring-[#0F766E]/20 outline-none transition-colors"
                              placeholder="Bali Horizon Travel"
                            />
                          </div>
                        </div>
                      )}

                      {mode !== 'reset' && (
                        <div className="space-y-1.5">
                          <label className="text-xs font-semibold text-[#475569]">Email address</label>
                          <div className="relative">
                            <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                            <input
                              type="email"
                              required
                              autoComplete="email"
                              value={email}
                              onChange={(e) => setEmail(e.target.value)}
                              className="w-full min-h-[44px] bg-[#F8FAFC] border border-[#E2E8F0] rounded-xl pl-10 pr-4 py-2.5 text-sm focus:bg-white focus:border-[#0F766E] focus:ring-2 focus:ring-[#0F766E]/20 outline-none transition-colors"
                              placeholder={
                                portalIntent === 'agent'
                                  ? 'reservations@youragency.com'
                                  : 'staff@casplabali.com'
                              }
                            />
                          </div>
                        </div>
                      )}

                      {mode !== 'forgot' && (
                        <div className="space-y-1.5">
                          <div className="flex justify-between items-center">
                            <label className="text-xs font-semibold text-[#475569]">
                              {mode === 'reset' ? 'New password' : 'Password'}
                            </label>
                            {mode === 'signin' && (
                              <button
                                type="button"
                                onClick={() => handleModeChange('forgot')}
                                className="text-xs font-semibold text-[#0F766E] hover:underline cursor-pointer"
                              >
                                Forgot password?
                              </button>
                            )}
                          </div>
                          <div className="relative">
                            <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                            <input
                              type={showPassword ? 'text' : 'password'}
                              required
                              autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
                              value={password}
                              onChange={(e) => setPassword(e.target.value)}
                              className="w-full min-h-[44px] bg-[#F8FAFC] border border-[#E2E8F0] rounded-xl pl-10 pr-11 py-2.5 text-sm focus:bg-white focus:border-[#0F766E] focus:ring-2 focus:ring-[#0F766E]/20 outline-none transition-colors"
                              placeholder="••••••••"
                            />
                            <button
                              type="button"
                              onClick={() => setShowPassword(!showPassword)}
                              aria-label={showPassword ? 'Hide password' : 'Show password'}
                              className="absolute right-2 top-1/2 -translate-y-1/2 min-w-[36px] min-h-[36px] flex items-center justify-center text-slate-400 hover:text-slate-600 cursor-pointer"
                            >
                              {showPassword ? (
                                <EyeOff className="h-4 w-4" />
                              ) : (
                                <Eye className="h-4 w-4" />
                              )}
                            </button>
                          </div>
                        </div>
                      )}

                      {mode === 'reset' && (
                        <div className="space-y-1.5">
                          <label className="text-xs font-semibold text-[#475569]">
                            Confirm new password
                          </label>
                          <div className="relative">
                            <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                            <input
                              type={showPassword ? 'text' : 'password'}
                              required
                              autoComplete="new-password"
                              value={confirmPassword}
                              onChange={(e) => setConfirmPassword(e.target.value)}
                              className="w-full min-h-[44px] bg-[#F8FAFC] border border-[#E2E8F0] rounded-xl pl-10 pr-4 py-2.5 text-sm focus:bg-white focus:border-[#0F766E] focus:ring-2 focus:ring-[#0F766E]/20 outline-none transition-colors"
                              placeholder="••••••••"
                            />
                          </div>
                        </div>
                      )}

                      <button
                        type="submit"
                        disabled={loading}
                        className="w-full min-h-[46px] bg-[#0F766E] hover:bg-[#115E59] text-white py-2.5 rounded-xl font-semibold text-sm flex items-center justify-center gap-2 transition-colors disabled:opacity-50 disabled:cursor-not-allowed mt-2 cursor-pointer"
                      >
                        {loading ? (
                          <Loader2 className="h-5 w-5 animate-spin" />
                        ) : (
                          <>
                            <span>
                              {mode === 'signin'
                                ? 'Sign In'
                                : mode === 'signup'
                                ? 'Create Account'
                                : mode === 'reset'
                                ? 'Save New Password'
                                : 'Send Reset Link'}
                            </span>
                            <ArrowRight className="h-4 w-4" />
                          </>
                        )}
                      </button>
                    </form>
                  )}

                  {mode !== 'forgot' && mode !== 'reset' && !resetSent && (
                    <>
                      <div className="relative my-5">
                        <div className="absolute inset-0 flex items-center">
                          <div className="w-full border-t border-[#E2E8F0]" />
                        </div>
                        <div className="relative flex justify-center text-xs font-medium">
                          <span className="bg-white px-3 text-slate-400">Or continue with</span>
                        </div>
                      </div>

                      <button
                        type="button"
                        disabled={loading}
                        onClick={handleGoogleLogin}
                        className="w-full min-h-[44px] flex items-center justify-center gap-2 py-2.5 bg-[#F8FAFC] rounded-xl border border-[#E2E8F0] text-sm font-semibold text-[#0F172A] hover:bg-slate-100 transition-colors cursor-pointer disabled:opacity-50"
                      >
                        <Chrome className="h-4 w-4 text-[#0F766E]" />
                        <span>Continue with Google</span>
                      </button>
                    </>
                  )}

                  <div className="mt-5 text-center space-y-2">
                    {mode !== 'reset' && (
                      <p className="text-[#64748B] text-xs">
                        {mode === 'signin' ? 'Need to activate your partner email?' : 'Already have an account?'}{' '}
                        <button
                          type="button"
                          onClick={() => handleModeChange(mode === 'signin' ? 'signup' : 'signin')}
                          className="text-[#0F766E] font-semibold hover:underline cursor-pointer"
                        >
                          {mode === 'signin' ? 'Create account' : 'Sign in'}
                        </button>
                      </p>
                    )}
                    {(mode === 'forgot' || mode === 'reset') && (
                      <button
                        type="button"
                        onClick={() => handleModeChange('signin')}
                        className="text-slate-500 text-xs font-medium hover:text-[#0F766E] cursor-pointer"
                      >
                        Back to Sign In
                      </button>
                    )}
                  </div>
                </motion.div>
              </AnimatePresence>
            )}

            {/* Quiet Operational Quick Access */}
            <div className="mt-6 pt-4 border-t border-[#EEF2F6] flex flex-wrap items-center justify-between gap-2 text-xs">
              <Link
                to="/redeem"
                className="inline-flex items-center gap-1.5 font-semibold text-[#0F766E] hover:text-[#115E59] transition-colors"
              >
                <Smartphone className="w-3.5 h-3.5" />
                <span>POS &amp; Redeem</span>
              </Link>
              <div className="flex items-center gap-3 text-[#64748B]">
                <Link
                  to="/kiosk"
                  className="inline-flex items-center gap-1 hover:text-[#0F172A] transition-colors"
                >
                  <QrCode className="w-3.5 h-3.5" />
                  <span>Kiosk</span>
                </Link>
                <span aria-hidden="true">·</span>
                <Link
                  to="/track-booking"
                  className="inline-flex items-center gap-1 hover:text-[#0F172A] transition-colors"
                >
                  <Search className="w-3.5 h-3.5" />
                  <span>Track</span>
                </Link>
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
