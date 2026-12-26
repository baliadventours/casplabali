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

const SLIDESHOW_IMAGES = [
  {
    src: '/assets/aistudio/caspla-beach-club_e424053a.webp',
    alt: 'Caspla Beach Club Nusa Penida',
  },
  {
    src: '/assets/aistudio/images_90c8f071.jpeg',
    alt: 'Caspla Bali 5 Cruise Fastboat',
  },
  {
    src: '/assets/aistudio/images__1__7511db7a.jpeg',
    alt: 'Caspla Bali Fastboat Crossing',
  },
];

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

  const [mode, setMode] = useState<AuthMode>(
    initialModeParam === 'reset' && resetToken
      ? 'reset'
      : initialModeParam === 'signup'
      ? 'signup'
      : 'signin'
  );
  const [slideIndex, setSlideIndex] = useState(0);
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
    const timer = window.setInterval(() => {
      setSlideIndex((prev) => (prev + 1) % SLIDESHOW_IMAGES.length);
    }, 4500);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (searchParams.get('mode') === 'reset' && searchParams.get('token')) {
      setMode('reset');
      setError(null);
    }
  }, [searchParams]);

  const brandName = useMemo(() => {
    return String(settings?.siteName || 'Caspla Bali Group').trim() || 'Caspla Bali Group';
  }, [settings?.siteName]);

  const handleModeChange = (newMode: AuthMode) => {
    setMode(newMode);
    setError(null);
    setResetSent(false);
    if (newMode !== 'reset' && (searchParams.has('mode') || searchParams.has('token') || searchParams.has('portal'))) {
      const next = new URLSearchParams(searchParams);
      next.delete('mode');
      next.delete('token');
      next.delete('portal');
      setSearchParams(next, { replace: true });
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
    <div className="min-h-screen bg-[#F4F3EE] text-[#181816] flex flex-col">
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 min-h-screen">
        {/* Left Full-Bleed Image Slideshow (Desktop) */}
        <aside className="hidden lg:block lg:col-span-6 relative overflow-hidden bg-[#181816]">
          {SLIDESHOW_IMAGES.map((slide, idx) => (
            <img
              key={slide.src}
              src={slide.src}
              alt={slide.alt}
              className={`absolute inset-0 w-full h-full object-cover transition-opacity duration-1000 ease-in-out ${
                idx === slideIndex ? 'opacity-100 scale-100' : 'opacity-0 scale-[1.02]'
              }`}
            />
          ))}

          <div className="absolute bottom-6 inset-x-0 flex items-center justify-center gap-2 z-10">
            {SLIDESHOW_IMAGES.map((slide, idx) => (
              <button
                key={slide.src}
                type="button"
                aria-label={`Slide ${idx + 1}`}
                onClick={() => setSlideIndex(idx)}
                className={`h-2 rounded-full transition-all cursor-pointer ${
                  idx === slideIndex
                    ? 'w-7 bg-[#00A88F] shadow-xs'
                    : 'w-2 bg-white/60 hover:bg-white/90'
                }`}
              />
            ))}
          </div>
        </aside>

        {/* Right Unified Sign-In Column */}
        <section className="lg:col-span-6 flex flex-col items-center justify-center px-4 sm:px-8 py-10">
          {/* Brand Logo */}
          <div className="mb-7 text-center">
            <img
              src="/assets/aistudio/caspla-website-logo_cf2bd520.png"
              alt={brandName}
              className="h-12 sm:h-14 w-auto max-w-[280px] object-contain mx-auto"
            />
          </div>

          <div className="w-full max-w-[430px] bg-white rounded-[28px] border border-[#E9E7E0] shadow-[0_4px_24px_rgba(24,24,22,0.05)] p-6 sm:p-8">
            {!authContextLoading && activeUser ? (
              <div className="space-y-5 text-center">
                <div className="w-14 h-14 rounded-2xl bg-[#E6F7F4] border border-[#A8E4DA] text-[#008C76] flex items-center justify-center mx-auto">
                  <CheckCircle2 className="w-7 h-7" />
                </div>
                <div className="space-y-1.5">
                  <h2 className="text-2xl font-extrabold text-[#181816] tracking-tight">
                    Welcome back
                  </h2>
                  <p className="text-[15px] text-[#3A3934] font-bold">
                    {activeProfile?.displayName || activeUser.displayName || activeUser.email}
                  </p>
                  <p className="text-xs text-[#6E6C64]">
                    {activeUser.email} ·{' '}
                    <span className="font-bold text-[#008C76]">{activeRoleLabel}</span>
                  </p>
                </div>

                {error && (
                  <div className="p-3.5 bg-red-50 text-red-700 text-xs font-semibold rounded-2xl border border-red-200 flex items-start gap-2 text-left">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{error}</span>
                  </div>
                )}

                <div className="space-y-2.5 pt-1">
                  <button
                    type="button"
                    onClick={() => navigate(activeDestination, { replace: true })}
                    className="w-full min-h-[52px] rounded-full bg-[#181816] hover:bg-[#2A2A27] text-white font-bold text-[15px] flex items-center justify-center gap-2 transition-colors cursor-pointer"
                  >
                    <span>
                      {activeIsAgent
                        ? 'Open Agent Portal'
                        : activeIsStaff
                        ? 'Open Workspace'
                        : 'Open Account'}
                    </span>
                    <ArrowRight className="w-4 h-4 text-[#00A88F]" />
                  </button>

                  {activeCanUseStation &&
                    activeDestination !== '/redeem' &&
                    !activeDestination.startsWith('/redeem?') && (
                      <Link
                        to="/redeem"
                        className="w-full min-h-[48px] rounded-full bg-[#E6F7F4] hover:bg-[#D1F2EC] border border-[#A8E4DA] text-[#008C76] font-bold text-sm flex items-center justify-center gap-2 transition-colors"
                      >
                        <Smartphone className="w-4 h-4" />
                        <span>Open POS &amp; Redeem Station</span>
                      </Link>
                    )}

                  <button
                    type="button"
                    disabled={loading}
                    onClick={handleSwitchAccount}
                    className="w-full min-h-[48px] rounded-full border border-[#E9E7E0] bg-white hover:bg-[#EFECE6] text-[#57554E] font-bold text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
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
                  <div className="mb-6">
                    <h1 className="text-[26px] font-extrabold text-[#181816] mb-1 tracking-tight leading-tight">
                      {mode === 'signin'
                        ? 'Sign In'
                        : mode === 'signup'
                        ? 'Create Account'
                        : mode === 'reset'
                        ? 'Set a New Password'
                        : 'Reset Password'}
                    </h1>
                    <p className="text-[#6E6C64] text-[14px] font-medium">
                      {mode === 'signin'
                        ? 'One login for all roles. You’ll be routed to your assigned workspace.'
                        : mode === 'signup'
                        ? 'Activate your account or approved partner email.'
                        : mode === 'reset'
                        ? 'Enter your new password below to restore access.'
                        : 'Enter your account email to receive a reset link.'}
                    </p>
                  </div>

                  {error && (
                    <div className="mb-5 p-3.5 bg-red-50 text-red-700 text-xs font-semibold rounded-2xl border border-red-200 flex items-start gap-2">
                      <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
                      <span>{error}</span>
                    </div>
                  )}

                  {resetSent ? (
                    <div className="text-center py-2">
                      <div className="w-14 h-14 bg-[#E6F7F4] border border-[#A8E4DA] text-[#008C76] rounded-2xl flex items-center justify-center mx-auto mb-4">
                        <Mail className="h-6 w-6" />
                      </div>
                      <h3 className="text-xl font-extrabold mb-1.5 text-[#181816]">Check your email</h3>
                      <p className="text-[#6E6C64] mb-6 text-sm">
                        We sent a password reset link to{' '}
                        <span className="font-bold text-[#181816]">{email}</span>
                      </p>
                      <button
                        type="button"
                        onClick={() => handleModeChange('signin')}
                        className="text-[#008C76] font-bold text-sm hover:underline cursor-pointer"
                      >
                        Back to Sign In
                      </button>
                    </div>
                  ) : (
                    <form onSubmit={handleSubmit} className="space-y-4">
                      {mode === 'signup' && (
                        <div className="space-y-1.5">
                          <label className="text-xs font-bold text-[#3A3934]">
                            Full name or Agency name
                          </label>
                          <div className="relative">
                            <User className="absolute left-4 top-1/2 -translate-y-1/2 h-4 w-4 text-[#929086]" />
                            <input
                              type="text"
                              required
                              autoComplete="name"
                              value={fullName}
                              onChange={(e) => setFullName(e.target.value)}
                              className="w-full min-h-[48px] bg-[#F4F3EE] border border-[#E9E7E0] rounded-2xl pl-11 pr-4 py-2.5 text-[15px] font-medium text-[#181816] focus:bg-white focus:border-[#181816] outline-none transition-colors"
                              placeholder="Your name or agency"
                            />
                          </div>
                        </div>
                      )}

                      {mode !== 'reset' && (
                        <div className="space-y-1.5">
                          <label className="text-xs font-bold text-[#3A3934]">Email address</label>
                          <div className="relative">
                            <Mail className="absolute left-4 top-1/2 -translate-y-1/2 h-4 w-4 text-[#929086]" />
                            <input
                              type="email"
                              required
                              autoComplete="email"
                              value={email}
                              onChange={(e) => setEmail(e.target.value)}
                              className="w-full min-h-[48px] bg-[#F4F3EE] border border-[#E9E7E0] rounded-2xl pl-11 pr-4 py-2.5 text-[15px] font-medium text-[#181816] focus:bg-white focus:border-[#181816] outline-none transition-colors"
                              placeholder="you@domain.com"
                            />
                          </div>
                        </div>
                      )}

                      {mode !== 'forgot' && (
                        <div className="space-y-1.5">
                          <div className="flex justify-between items-center">
                            <label className="text-xs font-bold text-[#3A3934]">
                              {mode === 'reset' ? 'New password' : 'Password'}
                            </label>
                            {mode === 'signin' && (
                              <button
                                type="button"
                                onClick={() => handleModeChange('forgot')}
                                className="text-xs font-bold text-[#008C76] hover:underline cursor-pointer"
                              >
                                Forgot password?
                              </button>
                            )}
                          </div>
                          <div className="relative">
                            <Lock className="absolute left-4 top-1/2 -translate-y-1/2 h-4 w-4 text-[#929086]" />
                            <input
                              type={showPassword ? 'text' : 'password'}
                              required
                              autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
                              value={password}
                              onChange={(e) => setPassword(e.target.value)}
                              className="w-full min-h-[48px] bg-[#F4F3EE] border border-[#E9E7E0] rounded-2xl pl-11 pr-11 py-2.5 text-[15px] font-medium text-[#181816] focus:bg-white focus:border-[#181816] outline-none transition-colors"
                              placeholder="••••••••"
                            />
                            <button
                              type="button"
                              onClick={() => setShowPassword(!showPassword)}
                              aria-label={showPassword ? 'Hide password' : 'Show password'}
                              className="absolute right-2 top-1/2 -translate-y-1/2 min-w-[36px] min-h-[36px] flex items-center justify-center text-[#6E6C64] hover:text-[#181816] cursor-pointer"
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
                          <label className="text-xs font-bold text-[#3A3934]">
                            Confirm new password
                          </label>
                          <div className="relative">
                            <Lock className="absolute left-4 top-1/2 -translate-y-1/2 h-4 w-4 text-[#929086]" />
                            <input
                              type={showPassword ? 'text' : 'password'}
                              required
                              autoComplete="new-password"
                              value={confirmPassword}
                              onChange={(e) => setConfirmPassword(e.target.value)}
                              className="w-full min-h-[48px] bg-[#F4F3EE] border border-[#E9E7E0] rounded-2xl pl-11 pr-4 py-2.5 text-[15px] font-medium text-[#181816] focus:bg-white focus:border-[#181816] outline-none transition-colors"
                              placeholder="••••••••"
                            />
                          </div>
                        </div>
                      )}

                      <button
                        type="submit"
                        disabled={loading}
                        className="w-full min-h-[54px] bg-[#181816] hover:bg-[#2A2A27] text-white py-2.5 rounded-full font-bold text-[15px] flex items-center justify-center gap-2 transition-colors disabled:opacity-50 disabled:cursor-not-allowed mt-2 cursor-pointer"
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
                            <ArrowRight className="h-4 w-4 text-[#00A88F]" />
                          </>
                        )}
                      </button>
                    </form>
                  )}

                  {mode !== 'forgot' && mode !== 'reset' && !resetSent && (
                    <>
                      <div className="relative my-5">
                        <div className="absolute inset-0 flex items-center">
                          <div className="w-full border-t border-[#EAE8E1]" />
                        </div>
                        <div className="relative flex justify-center text-xs font-semibold">
                          <span className="bg-white px-3 text-[#929086]">Or continue with</span>
                        </div>
                      </div>

                      <button
                        type="button"
                        disabled={loading}
                        onClick={handleGoogleLogin}
                        className="w-full min-h-[50px] flex items-center justify-center gap-2.5 py-2.5 bg-[#F4F3EE] rounded-full border border-[#E9E7E0] text-[15px] font-bold text-[#181816] hover:bg-[#ECEAE3] transition-colors cursor-pointer disabled:opacity-50"
                      >
                        <Chrome className="h-4 w-4 text-[#008C76]" />
                        <span>Continue with Google</span>
                      </button>
                    </>
                  )}

                  <div className="mt-5 text-center space-y-2">
                    {mode !== 'reset' && mode !== 'forgot' && (
                      <p className="text-[#6E6C64] text-xs font-medium">
                        {mode === 'signin'
                          ? 'New guest or travel partner?'
                          : 'Already have an account?'}{' '}
                        <button
                          type="button"
                          onClick={() => handleModeChange(mode === 'signin' ? 'signup' : 'signin')}
                          className="text-[#008C76] font-bold hover:underline cursor-pointer"
                        >
                          {mode === 'signin' ? 'Create account' : 'Sign in'}
                        </button>
                      </p>
                    )}

                    {(mode === 'forgot' || mode === 'reset') && (
                      <button
                        type="button"
                        onClick={() => handleModeChange('signin')}
                        className="text-[#6E6C64] text-xs font-bold hover:text-[#008C76] cursor-pointer"
                      >
                        Back to Sign In
                      </button>
                    )}
                  </div>
                </motion.div>
              </AnimatePresence>
            )}

            {/* Quiet Operational Quick Access */}
            <div className="mt-6 pt-4 border-t border-[#EAE8E1] flex flex-wrap items-center justify-between gap-2 text-xs">
              <Link
                to="/redeem"
                className="inline-flex items-center gap-1.5 font-bold text-[#008C76] hover:text-[#00705E] transition-colors"
              >
                <Smartphone className="w-3.5 h-3.5" />
                <span>POS &amp; Redeem</span>
              </Link>
              <div className="flex items-center gap-3 text-[#6E6C64] font-semibold">
                <Link
                  to="/kiosk"
                  className="inline-flex items-center gap-1 hover:text-[#181816] transition-colors"
                >
                  <QrCode className="w-3.5 h-3.5" />
                  <span>Kiosk</span>
                </Link>
                <span aria-hidden="true">·</span>
                <Link
                  to="/track-booking"
                  className="inline-flex items-center gap-1 hover:text-[#181816] transition-colors"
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
