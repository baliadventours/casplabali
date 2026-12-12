import React, { useState } from 'react';
import { useNavigate, useLocation, Link } from 'react-router-dom';
import { 
  signInWithEmailAndPassword, 
  createUserWithEmailAndPassword, 
  signInWithPopup, 
  GoogleAuthProvider,
  sendPasswordResetEmail
} from 'firebase/auth';
import { auth, db } from '../lib/firebase';
import { doc, getDoc, setDoc, serverTimestamp, updateDoc, query, collection, where, getDocs, deleteDoc } from 'firebase/firestore';
import { Mail, Lock, User, ArrowRight, Github, Chrome, Apple, Eye, EyeOff, Loader2 } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { cn } from '../lib/utils';
import { useSettings } from '../lib/SettingsContext';
import { isStaffDashboardRole, normalizeRole } from '../lib/rbac';

type AuthMode = 'signin' | 'signup' | 'forgot';

export default function Auth() {
  const { settings } = useSettings();
  const [mode, setMode] = useState<AuthMode>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [resetSent, setResetSent] = useState(false);

  const navigate = useNavigate();
  const location = useLocation();
  const from = (location.state as any)?.from?.pathname || '/';

  const handleModeChange = (newMode: AuthMode) => {
    setMode(newMode);
    setError(null);
    setResetSent(false);
  };

  const handleSocialLogin = async (provider: 'google' | 'apple') => {
    setLoading(true);
    setError(null);
    try {
      if (provider === 'google') {
        const result = await signInWithPopup(auth, new GoogleAuthProvider());
        const user = result.user;
        
        // Ensure profile exists & merge any pre-assigned email profile
        const profileRef = doc(db, 'users', user.uid);
        const profileSnap = await getDoc(profileRef);
        const currentRole = profileSnap.exists() ? (profileSnap.data() as any)?.role : undefined;

        if (!profileSnap.exists() || currentRole === 'customer') {
          try {
            const cleanEmail = (user.email || '').trim().toLowerCase();
            const q = query(collection(db, 'users'), where('email', '==', cleanEmail));
            const existingProfiles = await getDocs(q);
            const preAssignedDoc = existingProfiles.docs.find(d => d.id !== user.uid);

            let migratedData: any = {};
            if (preAssignedDoc) {
              console.log("[Auth] Merging pre-assigned profile with Auth profile:", preAssignedDoc.id);
              migratedData = preAssignedDoc.data();

              try {
                const toursQuery = query(collection(db, 'tours'), where('supplierId', '==', preAssignedDoc.id));
                const tourSnaps = await getDocs(toursQuery);
                for (const tourDoc of tourSnaps.docs) {
                  await updateDoc(doc(db, 'tours', tourDoc.id), { supplierId: user.uid });
                }

                const bookingsQuery = query(collection(db, 'bookings'), where('supplierId', '==', preAssignedDoc.id));
                const bookingSnaps = await getDocs(bookingsQuery);
                for (const bookingDoc of bookingSnaps.docs) {
                  await updateDoc(doc(db, 'bookings', bookingDoc.id), { supplierId: user.uid });
                }

                const userBookingsQuery = query(collection(db, 'bookings'), where('userId', '==', preAssignedDoc.id));
                const userBookingSnaps = await getDocs(userBookingsQuery);
                for (const bookingDoc of userBookingSnaps.docs) {
                  await updateDoc(doc(db, 'bookings', bookingDoc.id), { userId: user.uid });
                }
              } catch (dataMigError) {
                console.warn("[Auth] Failed to migrate related data (tours/bookings):", dataMigError);
              }

              try {
                await deleteDoc(doc(db, 'users', preAssignedDoc.id));
              } catch (delError) {
                console.warn("[Auth] Could not delete old temporary profile during social login migration:", delError);
              }
            }

            if (!profileSnap.exists() || migratedData?.role) {
              const nextData = { ...migratedData };
              delete nextData.preAssigned;
              await setDoc(
                profileRef,
                {
                  ...nextData,
                  uid: user.uid,
                  email: cleanEmail || user.email,
                  displayName: user.displayName || nextData?.displayName || 'Traveler',
                  photoURL:
                    user.photoURL ||
                    nextData?.photoURL ||
                    `https://ui-avatars.com/api/?name=${encodeURIComponent(user.displayName || 'T')}&background=random`,
                  role: nextData?.role || currentRole || 'customer',
                  createdAt: profileSnap.exists()
                    ? (profileSnap.data() as any)?.createdAt || serverTimestamp()
                    : serverTimestamp(),
                  updatedAt: serverTimestamp(),
                },
                { merge: true }
              );
            }
          } catch (mergeError) {
            console.error("[Auth] Social login merge failed:", mergeError);
            if (!profileSnap.exists()) {
              await setDoc(profileRef, {
                uid: user.uid,
                email: (user.email || '').trim().toLowerCase(),
                displayName: user.displayName || 'Traveler',
                photoURL:
                  user.photoURL ||
                  `https://ui-avatars.com/api/?name=${encodeURIComponent(user.displayName || 'T')}&background=random`,
                role: 'customer',
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
              });
            }
          }
        }

        // Refresh snap for role check
        const finalSnap = await getDoc(profileRef);
        const userRole = (finalSnap.data() as any)?.role || 'customer';

        const normRole = normalizeRole(userRole, user.email);
        if (from === '/' || from === '/login') {
          if (normRole === 'supplier') navigate('/supplier', { replace: true });
          else if (normRole === 'agent') navigate('/agent', { replace: true });
          else if (normRole === 'field' || normRole === 'operator') navigate('/admin?menu=nfc-station', { replace: true });
          else if (isStaffDashboardRole(userRole, user.email)) navigate('/admin', { replace: true });
          else navigate('/customer/dashboard', { replace: true });
        } else {
          navigate(from, { replace: true });
        }
      } else {
        setError('Apple login is not configured yet. Please use Google or Email.');
      }
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);

    try {
      if (mode === 'signin' || mode === 'signup') {
        const user = (await (mode === 'signin' 
          ? signInWithEmailAndPassword(auth, email, password)
          : createUserWithEmailAndPassword(auth, email, password))).user;

        const profileRef = doc(db, 'users', user.uid);
        const existingOwnSnap = await getDoc(profileRef);
        const currentOwnRole = existingOwnSnap.exists() ? (existingOwnSnap.data() as any)?.role : undefined;

        if (mode === 'signup' || !existingOwnSnap.exists() || currentOwnRole === 'customer') {
          try {
            const cleanEmail = (user.email || email || '').trim().toLowerCase();
            const q = query(collection(db, 'users'), where('email', '==', cleanEmail));
            const existingProfiles = await getDocs(q);
            const preAssignedDoc = existingProfiles.docs.find(d => d.id !== user.uid);

            let migratedData: any = {};
            if (preAssignedDoc) {
              console.log("[Auth] Merging existing pre-assigned profile entry:", preAssignedDoc.id);
              migratedData = preAssignedDoc.data();

              try {
                const toursQuery = query(collection(db, 'tours'), where('supplierId', '==', preAssignedDoc.id));
                const tourSnaps = await getDocs(toursQuery);
                for (const tourDoc of tourSnaps.docs) {
                  await updateDoc(doc(db, 'tours', tourDoc.id), { supplierId: user.uid });
                }

                const bookingsQuery = query(collection(db, 'bookings'), where('supplierId', '==', preAssignedDoc.id));
                const bookingSnaps = await getDocs(bookingsQuery);
                for (const bookingDoc of bookingSnaps.docs) {
                  await updateDoc(doc(db, 'bookings', bookingDoc.id), { supplierId: user.uid });
                }

                const userBookingsQuery = query(collection(db, 'bookings'), where('userId', '==', preAssignedDoc.id));
                const userBookingSnaps = await getDocs(userBookingsQuery);
                for (const bookingDoc of userBookingSnaps.docs) {
                  await updateDoc(doc(db, 'bookings', bookingDoc.id), { userId: user.uid });
                }
              } catch (dataMigError) {
                console.warn("[Auth] Failed to migrate related data (tours/bookings):", dataMigError);
              }

              try {
                await deleteDoc(doc(db, 'users', preAssignedDoc.id));
              } catch (delError) {
                console.warn("[Auth] Could not delete temporary profile, continuing...", delError);
              }
            }

            if (!existingOwnSnap.exists() || migratedData?.role) {
              const nextData = { ...migratedData };
              delete nextData.preAssigned;
              await setDoc(
                profileRef,
                {
                  ...nextData,
                  uid: user.uid,
                  email: cleanEmail || user.email,
                  displayName: fullName || nextData?.displayName || (existingOwnSnap.data() as any)?.displayName || 'Traveler',
                  photoURL:
                    (existingOwnSnap.data() as any)?.photoURL ||
                    `https://ui-avatars.com/api/?name=${encodeURIComponent(fullName || nextData?.displayName || 'T')}&background=random`,
                  role: nextData?.role || currentOwnRole || 'customer',
                  createdAt: existingOwnSnap.exists()
                    ? (existingOwnSnap.data() as any)?.createdAt || serverTimestamp()
                    : serverTimestamp(),
                  updatedAt: serverTimestamp(),
                },
                { merge: true }
              );
            }
          } catch (mergeError) {
            console.error("[Auth] Merging failed, falling back to clean profile:", mergeError);
            if (!existingOwnSnap.exists()) {
              await setDoc(profileRef, {
                uid: user.uid,
                email: (user.email || email || '').trim().toLowerCase(),
                displayName: fullName || 'Traveler',
                photoURL: `https://ui-avatars.com/api/?name=${encodeURIComponent(fullName || 'T')}&background=random`,
                role: 'customer',
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
              });
            }
          }
        }

        const profileSnap = await getDoc(profileRef);
        const userRole = (profileSnap.data() as any)?.role || 'customer';

        const normRole = normalizeRole(userRole, user.email);
        if (from === '/' || from === '/login') {
          if (normRole === 'supplier') navigate('/supplier', { replace: true });
          else if (normRole === 'agent') navigate('/agent', { replace: true });
          else if (normRole === 'field' || normRole === 'operator') navigate('/admin?menu=nfc-station', { replace: true });
          else if (isStaffDashboardRole(userRole, user.email)) navigate('/admin', { replace: true });
          else navigate('/customer/dashboard', { replace: true });
        } else {
          navigate(from, { replace: true });
        }
      } else if (mode === 'forgot') {
        await sendPasswordResetEmail(auth, email);
        setResetSent(true);
      }
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-gray-50 flex flex-col items-center justify-center p-4">
      <Link to="/" className="flex items-center gap-2 group mb-8">
        {settings?.logoURL ? (
          <img src={settings.logoURL} alt={settings.siteName} className="h-16 md:h-24 w-auto object-contain transition-transform group-hover:scale-105" />
        ) : (
          <div className="flex flex-col -space-y-1 items-center">
            <span className="text-2xl font-bold text-slate-900 leading-tight">{settings?.siteName.split(' ')[0] || 'Caspla'}</span>
            <span className="text-2xl font-bold text-primary leading-tight">{settings?.siteName.split(' ').slice(1).join(' ') || 'Bali Group'}</span>
          </div>
        )}
      </Link>

      <div className="w-full max-w-md bg-white rounded-xl shadow-sm border border-slate-200 p-8">
        <AnimatePresence mode="wait">
          <motion.div
            key={mode}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            transition={{ duration: 0.2 }}
          >
            <div className="text-center mb-8">
              <h1 className="text-2xl font-bold text-slate-900 mb-2">
                {mode === 'signin' ? 'Welcome back!' : mode === 'signup' ? 'Create an account' : 'Reset password'}
              </h1>
              <p className="text-slate-500 text-sm">
                {mode === 'signin' ? 'Please sign in to your account' : mode === 'signup' ? 'Start your adventure with us' : "Enter your email to receive a reset link"}
              </p>
            </div>

            {error && (
              <div className="mb-6 p-4 bg-red-50 text-red-600 text-sm rounded-lg border border-red-200">
                {error}
              </div>
            )}

            {resetSent ? (
              <div className="text-center">
                <div className="w-16 h-16 bg-brand-soft border border-brand-border text-primary rounded-full flex items-center justify-center mx-auto mb-4">
                  <Mail className="h-8 w-8" />
                </div>
                <h3 className="text-lg font-bold mb-2 text-slate-900">Check your email</h3>
                <p className="text-slate-500 mb-6 text-sm">We've sent a password reset link to <span className="font-semibold text-slate-900">{email}</span></p>
                <button 
                  onClick={() => setMode('signin')}
                  className="text-primary font-semibold text-sm hover:underline cursor-pointer"
                >
                  Back to Sign In
                </button>
              </div>
            ) : (
              <form onSubmit={handleSubmit} className="space-y-4">
                {mode === 'signup' && (
                  <div className="space-y-1.5">
                    <label className="text-xs font-semibold text-slate-500">Full name</label>
                    <div className="relative">
                      <User className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                      <input 
                        type="text"
                        required
                        value={fullName}
                        onChange={(e) => setFullName(e.target.value)}
                        className="w-full bg-slate-50 border border-slate-200 rounded-lg pl-10 pr-4 py-2.5 text-sm focus:bg-white focus:border-primary focus:ring-2 focus:ring-primary/20 outline-none transition-colors"
                        placeholder="John Doe"
                      />
                    </div>
                  </div>
                )}

                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-slate-500">Email address</label>
                  <div className="relative">
                    <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                    <input 
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      className="w-full bg-slate-50 border border-slate-200 rounded-lg pl-10 pr-4 py-2.5 text-sm focus:bg-white focus:border-primary focus:ring-2 focus:ring-primary/20 outline-none transition-colors"
                      placeholder="john@example.com"
                    />
                  </div>
                </div>

                {mode !== 'forgot' && (
                  <div className="space-y-1.5">
                    <div className="flex justify-between items-center">
                      <label className="text-xs font-semibold text-slate-500">Password</label>
                      {mode === 'signin' && (
                        <button 
                          type="button"
                          onClick={() => setMode('forgot')}
                          className="text-xs font-semibold text-primary hover:underline cursor-pointer"
                        >
                          Forgot password?
                        </button>
                      )}
                    </div>
                    <div className="relative">
                      <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                      <input 
                        type={showPassword ? "text" : "password"}
                        required
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        className="w-full bg-slate-50 border border-slate-200 rounded-lg pl-10 pr-10 py-2.5 text-sm focus:bg-white focus:border-primary focus:ring-2 focus:ring-primary/20 outline-none transition-colors"
                        placeholder="••••••••"
                      />
                      <button 
                        type="button"
                        onClick={() => setShowPassword(!showPassword)}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                      >
                        {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                  </div>
                )}

                <button 
                  type="submit"
                  disabled={loading}
                  className="w-full bg-primary text-white py-2.5 rounded-lg font-semibold text-sm flex items-center justify-center gap-2 hover:bg-primary-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed mt-4 cursor-pointer"
                >
                  {loading ? <Loader2 className="h-5 w-5 animate-spin" /> : (
                    <>
                      {mode === 'signin' ? 'Sign in' : mode === 'signup' ? 'Create account' : 'Send reset link'}
                      <ArrowRight className="h-4 w-4" />
                    </>
                  )}
                </button>
              </form>
            )}

            {mode !== 'forgot' && !resetSent && (
              <>
                <div className="relative my-6">
                  <div className="absolute inset-0 flex items-center">
                    <div className="w-full border-t border-slate-200"></div>
                  </div>
                  <div className="relative flex justify-center text-xs font-semibold">
                    <span className="bg-white px-4 text-slate-400">Or continue with</span>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <button 
                    onClick={() => handleSocialLogin('google')}
                    className="flex items-center justify-center gap-2 py-2.5 bg-slate-50 rounded-lg border border-slate-200 text-sm font-semibold text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
                  >
                    <Chrome className="h-4 w-4 text-primary" />
                    Google
                  </button>
                  <button 
                    onClick={() => handleSocialLogin('apple')}
                    className="flex items-center justify-center gap-2 py-2.5 bg-slate-50 rounded-lg border border-slate-200 text-sm font-semibold text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
                  >
                    <Apple className="h-4 w-4" />
                    Apple
                  </button>
                </div>
              </>
            )}

            <div className="mt-6 text-center">
              <p className="text-slate-500 text-sm">
                {mode === 'signin' ? "Don't have an account?" : "Already have an account?"}{' '}
                <button 
                  onClick={() => handleModeChange(mode === 'signin' ? 'signup' : 'signin')}
                  className="text-primary font-semibold hover:underline cursor-pointer"
                >
                  {mode === 'signin' ? 'Sign up' : 'Sign in'}
                </button>
              </p>
              {mode === 'forgot' && (
                <button 
                  onClick={() => setMode('signin')}
                  className="mt-2 text-slate-400 text-sm font-medium hover:text-primary cursor-pointer"
                >
                  Back to Sign In
                </button>
              )}
            </div>
          </motion.div>
        </AnimatePresence>
      </div>

      <Link to="/" className="mt-8 text-gray-400 text-sm font-medium hover:text-gray-600 transition-colors">
        ← Back to home
      </Link>

      <div className="mt-12 text-center max-w-sm">
        <p className="text-xs text-gray-400 leading-relaxed">
          "Just browsing? You can still book tours as a guest without creating an account."
        </p>
      </div>
    </div>
  );
}
