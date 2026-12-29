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
  ShieldCheck,
  Briefcase,
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { useSettings } from '../lib/SettingsContext';
import { useAuth } from '../lib/AuthContext';
import {
  getRoleDisplayLabel,
  isManagerOrBoss,
  isStaffDashboardRole,
  normalizeRole,
} from '../lib/rbac';
import {
  canUseRedeemPosPwa,
  formatAuthErrorMessage,
  resolveRoleDestination,
  syncSignedInUserProfile,
} from '../lib/authRedirect';

type AuthMode = 'signin' | 'signup' | 'forgot' | 'reset';
export type AuthPortal = 'admin' | 'agent';

interface AuthProps {
  portal?: AuthPortal;
}

const ADMIN_SLIDESHOW_IMAGES = [
  {
    src: '/assets/aistudio/Gemini_Generated_Image_ce5adce62ba7ae5b_3bf3a968.jpeg',
    alt: 'Caspla Beach Club Pier and Fastboat Fleet',
  },
  {
    src: '/assets/aistudio/Gemini_Generated_Image_9a367ee0d3ce7a94_91729eff.jpeg',
    alt: 'Caspla Bali Yellow Fastboat Crossing',
  },
  {
    src: '/assets/aistudio/Gemini_Generated_Image_1b0611c5.jpeg',
    alt: 'Caspla Bali Jet Ski Adventure',
  },
];

const AGENT_SLIDESHOW_IMAGES = [
  {
    src: '/assets/aistudio/Gemini_Generated_Image_9a367ee0d3ce7a94_91729eff.jpeg',
    alt: 'Caspla Bali Fastboat Partner Routes',
  },
  {
    src: '/assets/aistudio/Gemini_Generated_Image_ce5adce62ba7ae5b_3bf3a968.jpeg',
    alt: 'Caspla Beach Club Partner Experiences',
  },
  {
    src: '/assets/aistudio/Gemini_Generated_Image_1b0611c5.jpeg',
    alt: 'Caspla Bali Jet Ski Experiences',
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

export default function Auth({ portal }: AuthProps) {
  const { settings } = useSettings();
  const { user: activeUser, profile: activeProfile, loading: authContextLoading } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();

  const effectivePortal: AuthPortal = useMemo(() => {
    if (portal) return portal;
    if (
      location.pathname.startsWith('/agent/login') ||
      location.pathname.startsWith('/supplier/login') ||
      searchParams.get('portal') === 'agent'
    ) {
      return 'agent';
    }
    return 'admin';
  }, [portal, location.pathname, searchParams]);

  const isAgentPortal = effectivePortal === 'agent';
  const slides = isAgentPortal ? AGENT_SLIDESHOW_IMAGES : ADMIN_SLIDESHOW_IMAGES;

  const resetToken = searchParams.get('token') || '';
  const initialModeParam = searchParams.get('mode');

  const [mode, setMode] = useState<AuthMode>(
    initialModeParam === 'reset' && resetToken
      ? 'reset'
      : !isAgentPortal && initialModeParam === 'signup'
      ? 'signup'
      : 'signin'
  );
  const [slideState, setSlideState] = useState({ index: 0, prev: 0 });
  const slideIndex = slideState.index;
  const prevSlideIndex = slideState.prev;
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [portalMismatchLink, setPortalMismatchLink] = useState<{
    to: string;
    label: string;
  } | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [resetSent, setResetSent] = useState(false);

  const requestedFrom = useMemo(() => extractRequestedFrom(location.state), [location.state]);

  useEffect(() => {
    setError(null);
    setPortalMismatchLink(null);
    setResetSent(false);
    if (isAgentPortal) {
      setMode((prev) => (prev === 'signup' ? 'signin' : prev));
    }
  }, [effectivePortal, isAgentPortal]);

  const goToSlide = (nextIdx: number) => {
    setSlideState((s) => (s.index === nextIdx ? s : { index: nextIdx, prev: s.index }));
  };

  useEffect(() => {
    const timer = window.setInterval(() => {
      setSlideState((s) => ({
        index: (s.index + 1) % slides.length,
        prev: s.index,
      }));
    }, 5500);
    return () => window.clearInterval(timer);
  }, [slides.length]);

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
    setPortalMismatchLink(null);
    setResetSent(false);
    if (
      newMode !== 'reset' &&
      (searchParams.has('mode') || searchParams.has('token') || searchParams.has('portal'))
    ) {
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
    const norm = normalizeRole(synced.role, params.email);

    // Enforce clean separation between Admin & Agent login portals
    if (isAgentPortal) {
      const allowedAgent = norm === 'agent' || isManagerOrBoss(norm, params.email);
      if (!allowedAgent) {
        await signOut(auth).catch(() => {});
        setPortalMismatchLink({ to: '/admin/login', label: 'Go to Admin & Staff Login' });
        setError(
          'This login is for registered Travel Agents and Partners only. Please use the Admin & Staff Login instead.'
        );
        return;
      }
      navigate('/agent', { replace: true });
      return;
    }

    // Admin / Staff portal: block agent accounts and direct them to /agent/login
    if (norm === 'agent') {
      await signOut(auth).catch(() => {});
      setPortalMismatchLink({ to: '/agent/login', label: 'Go to Agent Partner Login' });
      setError(
        'This login is for Admin & Staff accounts only. Travel Agents should sign in at the Agent Partner Portal.'
      );
      return;
    }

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
    setPortalMismatchLink(null);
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
    setPortalMismatchLink(null);

    const trimmedEmail = email.trim();

    try {
      if (mode === 'signin' || mode === 'signup') {
        if (isAgentPortal && mode === 'signup') {
          throw new Error('Agent accounts are created by Caspla Operations.');
        }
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
    setPortalMismatchLink(null);
    try {
      await signOut(auth);
    } catch (err: any) {
      setError(formatAuthErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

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

  const activeDestination = useMemo(() => {
    if (!activeUser) return '/';
    if (isAgentPortal && (activeIsAgent || isManagerOrBoss(activeNormRole, activeUser.email))) {
      return '/agent';
    }
    return resolveRoleDestination({
      role: activeProfile?.role,
      email: activeUser.email,
      origin: 'login',
      requestedFrom,
    });
  }, [activeUser, activeProfile?.role, activeIsAgent, activeNormRole, isAgentPortal, requestedFrom]);

  return (
    <div
      className={
        isAgentPortal
          ? 'min-h-screen bg-[#EEF7F5] text-[#0F172A] flex flex-col'
          : 'min-h-screen bg-[#F4F3EE] text-[#181816] flex flex-col'
      }
    >
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 min-h-screen">
        {/* Left Full-Bleed Image Slideshow (Desktop) */}
        <aside className="hidden lg:block lg:col-span-6 relative overflow-hidden bg-[#181816]">
          {slides.map((slide, idx) => {
            const isActive = idx === slideIndex;
            const isPrevious = idx === prevSlideIndex && prevSlideIndex !== slideIndex;
            return (
              <motion.img
                key={slide.src}
                src={slide.src}
                alt={slide.alt}
                initial={false}
                animate={{
                  opacity: isActive || isPrevious ? 1 : 0,
                  scale: isActive ? 1.06 : isPrevious ? 1.06 : 1,
                }}
                transition={{
                  opacity: isActive
                    ? { duration: 1.4, ease: [0.4, 0, 0.2, 1] }
                    : isPrevious
                    ? { duration: 0, delay: 0 }
                    : { duration: 0.4 },
                  scale: isActive
                    ? { duration: 6.5, ease: 'easeOut' }
                    : { duration: 0 },
                }}
                className="absolute inset-0 w-full h-full object-cover will-change-[opacity,transform]"
                style={{ zIndex: isActive ? 2 : isPrevious ? 1 : 0 }}
              />
            );
          })}

          <div
            className={
              isAgentPortal
                ? 'absolute inset-0 z-[3] bg-gradient-to-t from-[#0B3D38]/85 via-[#0F766E]/25 to-transparent'
                : 'absolute inset-0 z-[3] bg-gradient-to-t from-[#181816]/80 via-[#181816]/15 to-transparent'
            }
          />

          <div className="absolute inset-x-10 bottom-14 z-10 text-white space-y-2 max-w-md">
            <div className="inline-flex items-center gap-2 text-xs font-bold uppercase tracking-widest text-white/90">
              {isAgentPortal ? (
                <>
                  <Briefcase className="h-4 w-4 text-[#5EEAD4]" />
                  <span>B2B Partner Portal</span>
                </>
              ) : (
                <>
                  <ShieldCheck className="h-4 w-4 text-[#5EEAD4]" />
                  <span>Internal Operations</span>
                </>
              )}
            </div>
            <h2 className="text-2xl font-extrabold tracking-tight leading-tight">
              {isAgentPortal
                ? 'Manage bookings, contract rates, and commission payouts.'
                : 'Central workspace for reservations, counters, and field redemption.'}
            </h2>
          </div>

          <div className="absolute bottom-6 inset-x-0 flex items-center justify-center gap-2 z-10">
            {slides.map((slide, idx) => (
              <button
                key={slide.src}
                type="button"
                aria-label={`Slide ${idx + 1}`}
                onClick={() => goToSlide(idx)}
                className={`h-2 rounded-full transition-all duration-500 ease-out cursor-pointer ${
                  idx === slideIndex
                    ? 'w-7 bg-[#00A88F] shadow-xs'
                    : 'w-2 bg-white/60 hover:bg-white/90'
                }`}
              />
            ))}
          </div>
        </aside>

        {/* Right Sign-In Column */}
        <section className="lg:col-span-6 flex flex-col items-center justify-center px-4 sm:px-8 py-10">
          {/* Brand Logo */}
          <div className="mb-6 text-center space-y-2">
            <img
              src="/images/brand/caspla-website-logo_cf2bd520.png"
              alt={brandName}
              className="h-12 sm:h-14 w-auto max-w-[280px] object-contain mx-auto"
            />
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold uppercase tracking-wider border border-transparent">
              {isAgentPortal ? (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#CCFBF1] text-[#115E59] border border-[#99F6E4]">
                  <Briefcase className="w-3.5 h-3.5" />
                  Agent Partner Login
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#181816] text-white">
                  <ShieldCheck className="w-3.5 h-3.5 text-[#5EEAD4]" />
                  Admin &amp; Staff Login
                </span>
              )}
            </div>
          </div>

          <div
            className={
              isAgentPortal
                ? 'w-full max-w-[430px] bg-white rounded-[28px] border border-[#B8DFD8] shadow-[0_6px_28px_rgba(15,118,110,0.08)] p-6 sm:p-8'
                : 'w-full max-w-[430px] bg-white rounded-[28px] border border-[#E9E7E0] shadow-[0_4px_24px_rgba(24,24,22,0.05)] p-6 sm:p-8'
            }
          >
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
                    <span className="font-bold text-[#0F766E]">{activeRoleLabel}</span>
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
                    className={
                      isAgentPortal
                        ? 'w-full min-h-[52px] rounded-full bg-[#0F766E] hover:bg-[#115E59] text-white font-bold text-[15px] flex items-center justify-center gap-2 transition-colors cursor-pointer'
                        : 'w-full min-h-[52px] rounded-full bg-[#181816] hover:bg-[#2A2A27] text-white font-bold text-[15px] flex items-center justify-center gap-2 transition-colors cursor-pointer'
                    }
                  >
                    <span>
                      {isAgentPortal && (activeIsAgent || isManagerOrBoss(activeNormRole, activeUser.email))
                        ? 'Open Agent Portal'
                        : activeIsAgent
                        ? 'Open Agent Portal'
                        : activeIsStaff
                        ? 'Open Admin Workspace'
                        : 'Open Account'}
                    </span>
                    <ArrowRight className="w-4 h-4 text-[#5EEAD4]" />
                  </button>

                  {!isAgentPortal &&
                    activeCanUseStation &&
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
                  key={`${effectivePortal}-${mode}`}
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{ duration: 0.16 }}
                >
                  <div className="mb-6">
                    <h1 className="text-[25px] font-extrabold text-[#181816] mb-1 tracking-tight leading-tight">
                      {mode === 'reset'
                        ? 'Set a New Password'
                        : mode === 'forgot'
                        ? 'Reset Password'
                        : mode === 'signup'
                        ? 'Create Account'
                        : isAgentPortal
                        ? 'Agent Partner Sign In'
                        : 'Admin & Staff Sign In'}
                    </h1>
                    <p className="text-[#6E6C64] text-[13.5px] font-medium">
                      {mode === 'reset'
                        ? 'Enter your new password below to restore access.'
                        : mode === 'forgot'
                        ? 'Enter your account email to receive a reset link.'
                        : mode === 'signup'
                        ? 'Activate your customer account.'
                        : isAgentPortal
                        ? 'Use the email and temporary password issued by Caspla Operations.'
                        : 'Authorized access for Superadmin, Manager, Counter, and Field Staff.'}
                    </p>
                  </div>

                  {error && (
                    <div className="mb-5 p-3.5 bg-red-50 text-red-700 text-xs font-semibold rounded-2xl border border-red-200 space-y-2">
                      <div className="flex items-start gap-2">
                        <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
                        <span>{error}</span>
                      </div>
                      {portalMismatchLink && (
                        <Link
                          to={portalMismatchLink.to}
                          className="inline-flex items-center gap-1.5 text-[#0F766E] font-bold hover:underline pl-6"
                        >
                          <span>{portalMismatchLink.label}</span>
                          <ArrowRight className="w-3.5 h-3.5" />
                        </Link>
                      )}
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
                        className="text-[#0F766E] font-bold text-sm hover:underline cursor-pointer"
                      >
                        Back to Sign In
                      </button>
                    </div>
                  ) : (
                    <form onSubmit={handleSubmit} className="space-y-4">
                      {mode === 'signup' && !isAgentPortal && (
                        <div className="space-y-1.5">
                          <label className="text-xs font-bold text-[#3A3934]">Full name</label>
                          <div className="relative">
                            <User className="absolute left-4 top-1/2 -translate-y-1/2 h-4 w-4 text-[#929086]" />
                            <input
                              type="text"
                              required
                              autoComplete="name"
                              value={fullName}
                              onChange={(e) => setFullName(e.target.value)}
                              className="w-full min-h-[48px] bg-[#F4F3EE] border border-[#E9E7E0] rounded-2xl pl-11 pr-4 py-2.5 text-[15px] font-medium text-[#181816] focus:bg-white focus:border-[#0F766E] outline-none transition-colors"
                              placeholder="Your full name"
                            />
                          </div>
                        </div>
                      )}

                      {mode !== 'reset' && (
                        <div className="space-y-1.5">
                          <label className="text-xs font-bold text-[#3A3934]">
                            {isAgentPortal ? 'Agent email address' : 'Staff / Admin email'}
                          </label>
                          <div className="relative">
                            <Mail className="absolute left-4 top-1/2 -translate-y-1/2 h-4 w-4 text-[#929086]" />
                            <input
                              type="email"
                              required
                              autoComplete="email"
                              value={email}
                              onChange={(e) => setEmail(e.target.value)}
                              className={
                                isAgentPortal
                                  ? 'w-full min-h-[48px] bg-[#F0FDFA]/70 border border-[#B8DFD8] rounded-2xl pl-11 pr-4 py-2.5 text-[15px] font-medium text-[#0F172A] focus:bg-white focus:border-[#0F766E] outline-none transition-colors'
                                  : 'w-full min-h-[48px] bg-[#F4F3EE] border border-[#E9E7E0] rounded-2xl pl-11 pr-4 py-2.5 text-[15px] font-medium text-[#181816] focus:bg-white focus:border-[#181816] outline-none transition-colors'
                              }
                              placeholder={
                                isAgentPortal ? 'partner@agency.com' : 'staff@casplabali.com'
                              }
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
                                className="text-xs font-bold text-[#0F766E] hover:underline cursor-pointer"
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
                              className={
                                isAgentPortal
                                  ? 'w-full min-h-[48px] bg-[#F0FDFA]/70 border border-[#B8DFD8] rounded-2xl pl-11 pr-11 py-2.5 text-[15px] font-medium text-[#0F172A] focus:bg-white focus:border-[#0F766E] outline-none transition-colors'
                                  : 'w-full min-h-[48px] bg-[#F4F3EE] border border-[#E9E7E0] rounded-2xl pl-11 pr-11 py-2.5 text-[15px] font-medium text-[#181816] focus:bg-white focus:border-[#181816] outline-none transition-colors'
                              }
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
                        className={
                          isAgentPortal
                            ? 'w-full min-h-[54px] bg-[#0F766E] hover:bg-[#115E59] text-white py-2.5 rounded-full font-bold text-[15px] flex items-center justify-center gap-2 transition-colors disabled:opacity-50 disabled:cursor-not-allowed mt-2 cursor-pointer'
                            : 'w-full min-h-[54px] bg-[#181816] hover:bg-[#2A2A27] text-white py-2.5 rounded-full font-bold text-[15px] flex items-center justify-center gap-2 transition-colors disabled:opacity-50 disabled:cursor-not-allowed mt-2 cursor-pointer'
                        }
                      >
                        {loading ? (
                          <Loader2 className="h-5 w-5 animate-spin" />
                        ) : (
                          <>
                            <span>
                              {mode === 'reset'
                                ? 'Save New Password'
                                : mode === 'forgot'
                                ? 'Send Reset Link'
                                : mode === 'signup'
                                ? 'Create Account'
                                : isAgentPortal
                                ? 'Sign In to Agent Portal'
                                : 'Sign In to Admin'}
                            </span>
                            <ArrowRight className="h-4 w-4 text-[#5EEAD4]" />
                          </>
                        )}
                      </button>
                    </form>
                  )}

                  {mode !== 'forgot' && mode !== 'reset' && !resetSent && !isAgentPortal && (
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
                        <Chrome className="h-4 w-4 text-[#0F766E]" />
                        <span>Continue with Google</span>
                      </button>
                    </>
                  )}

                  <div className="mt-5 text-center space-y-2">
                    {isAgentPortal && mode === 'signin' && (
                      <p className="text-[#6E6C64] text-[11.5px] font-medium">
                        Need partner access? Ask Caspla Operations to register your agency and issue your login password.
                      </p>
                    )}

                    {(mode === 'forgot' || mode === 'reset') && (
                      <button
                        type="button"
                        onClick={() => handleModeChange('signin')}
                        className="text-[#6E6C64] text-xs font-bold hover:text-[#0F766E] cursor-pointer"
                      >
                        Back to Sign In
                      </button>
                    )}
                  </div>
                </motion.div>
              </AnimatePresence>
            )}

            {/* Dedicated Portal Switcher */}
            <div className="mt-6 pt-4 border-t border-[#EAE8E1] space-y-3">
              {isAgentPortal ? (
                <Link
                  to="/admin/login"
                  className="w-full min-h-[42px] rounded-2xl border border-[#E9E7E0] bg-[#FAF9F6] hover:bg-[#EFECE6] px-4 flex items-center justify-between text-xs font-bold text-[#3A3934] transition-colors"
                >
                  <span className="inline-flex items-center gap-2">
                    <ShieldCheck className="w-3.5 h-3.5 text-[#181816]" />
                    <span>Caspla Admin / Staff? Sign In Here</span>
                  </span>
                  <ArrowRight className="w-3.5 h-3.5 text-[#6E6C64]" />
                </Link>
              ) : (
                <Link
                  to="/agent/login"
                  className="w-full min-h-[42px] rounded-2xl border border-[#99F6E4] bg-[#F0FDFA] hover:bg-[#CCFBF1]/60 px-4 flex items-center justify-between text-xs font-bold text-[#115E59] transition-colors"
                >
                  <span className="inline-flex items-center gap-2">
                    <Briefcase className="w-3.5 h-3.5 text-[#0F766E]" />
                    <span>Travel Agent / Partner? Agent Login</span>
                  </span>
                  <ArrowRight className="w-3.5 h-3.5 text-[#0F766E]" />
                </Link>
              )}

              {!isAgentPortal && (
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs px-1">
                  <Link
                    to="/redeem"
                    className="inline-flex items-center gap-1.5 font-bold text-[#0F766E] hover:text-[#115E59] transition-colors"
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
              )}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
