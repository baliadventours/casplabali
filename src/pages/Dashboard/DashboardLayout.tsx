import React, { useState, useEffect, useRef } from 'react';
import { NavLink, Outlet, useNavigate, Link } from 'react-router-dom';
import { 
  LayoutDashboard, 
  Briefcase, 
  Heart, 
  User, 
  LogOut,
  Sparkles,
  LifeBuoy,
  LineChart
} from 'lucide-react';
import { auth, db } from '../../lib/firebase';
import { onAuthStateChanged, signOut } from 'firebase/auth';
import { doc, getDoc } from 'firebase/firestore';
import { UserProfile } from '../../types';
import { cn } from '../../lib/utils';
import { motion, AnimatePresence } from 'motion/react';
import MobileNav from '../../components/MobileNav';
import { useSettings } from '../../lib/SettingsContext';

import Footer from '../../components/Footer';

export default function DashboardLayout() {
  const { settings } = useSettings();
  const [user, setUser] = useState<any>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [isSidebarOpen, setIsSidebarOpen] = useState(true);
  const [showNotifications, setShowNotifications] = useState(false);
  const notificationRef = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (notificationRef.current && !notificationRef.current.contains(event.target as Node)) {
        setShowNotifications(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (authUser) => {
      if (authUser) {
        setUser(authUser);
        const docRef = doc(db, 'users', authUser.uid);
        const docSnap = await getDoc(docRef);
        if (docSnap.exists()) {
          setProfile(docSnap.data() as UserProfile);
        }
      } else {
        navigate('/login', {
          state: { from: { pathname: window.location.pathname, search: window.location.search } },
          replace: true,
        });
      }
      setLoading(false);
    });
    return unsubscribe;
  }, [navigate]);

  const handleLogout = async () => {
    await signOut(auth);
    navigate('/');
  };

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-white">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
      </div>
    );
  }

  const menuItems = [
    { label: 'Dashboard', icon: LayoutDashboard, path: '/customer/dashboard' },
    { label: 'My Bookings', icon: Briefcase, path: '/customer/bookings' },
    { label: 'Wishlist', icon: Heart, path: '/customer/wishlist' },
    { label: 'My Plans', icon: Sparkles, path: '/customer/my-plans' },
    { label: 'Profile', icon: User, path: '/customer/profile' },
    { label: 'Tickets & Support', icon: LifeBuoy, path: '/customer/tickets' },
  ];

  return (
    <div className="min-h-screen bg-white flex pt-20 lg:pt-[116px]">
      {/* Sidebar */}
      <aside className="hidden lg:flex flex-col w-64 bg-[#F8FAFC] border-r border-[#EEF2F6] h-[calc(100vh-116px)] sticky top-[116px]">
        <div className="h-full flex flex-col p-5">
          <nav className="flex-1 space-y-1">
            {menuItems.map((item) => (
              <NavLink
                key={item.path}
                to={item.path}
                className={({ isActive }) => cn(
                  "flex items-center gap-3 px-4 py-2.5 rounded-xl text-sm transition-all group",
                  isActive 
                    ? "bg-brand-soft text-primary font-semibold" 
                    : "text-slate-500 font-medium hover:bg-slate-100/70 hover:text-slate-900"
                )}
              >
                <item.icon className="h-4 w-4" />
                {item.label}
              </NavLink>
            ))}
          </nav>

          <div className="pt-5 border-t border-[#EEF2F6]">
            <button
              onClick={handleLogout}
              className="flex items-center gap-3 px-4 py-2.5 w-full rounded-xl text-sm font-medium text-rose-600 hover:bg-rose-50 transition-all cursor-pointer"
            >
              <LogOut className="h-4 w-4" />
              Sign out
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden bg-white">
        {/* Mobile Dashboard Sub-Header & Navigation */}
        <div className="lg:hidden bg-white border-b border-[#EEF2F6] flex flex-col w-full z-20">
          {/* User mini badge banner */}
          <div className="flex items-center justify-between px-4 py-3 bg-[#FAFBFD]">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-full bg-brand-soft text-primary flex items-center justify-center font-bold text-sm border border-brand-border">
                {profile?.displayName?.charAt(0) || user?.email?.charAt(0).toUpperCase() || 'U'}
              </div>
              <div className="leading-tight">
                <span className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider block">Dashboard Space</span>
                <span className="text-xs font-bold text-slate-900 truncate max-w-[140px] block">
                  {profile?.displayName?.split(' ')[0] || user?.email?.split('@')[0] || 'Explorer'}
                </span>
              </div>
            </div>
            
            <div className="flex items-center gap-2">
              <div className="bg-brand-soft text-primary border border-brand-border px-2.5 py-1 rounded-xl text-[10px] font-bold uppercase tracking-wider flex items-center gap-1">
                <Sparkles className="h-3 w-3 text-primary" />
                Explorer Lvl 1
              </div>
              <button
                onClick={handleLogout}
                className="p-1.5 text-slate-400 hover:text-rose-600 rounded-lg"
                title="Sign out"
              >
                <LogOut className="h-4 w-4" />
              </button>
            </div>
          </div>

          {/* Sliding Tabs */}
          <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-none px-4 py-2.5 bg-white border-t border-[#EEF2F6]">
            {menuItems.map((item) => {
              const Icon = item.icon;
              return (
                <NavLink
                  key={item.path}
                  to={item.path}
                  className={({ isActive }) => cn(
                    "flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs transition-all shrink-0 whitespace-nowrap",
                    isActive 
                      ? "bg-brand-soft text-primary font-semibold" 
                      : "bg-[#FAFBFD] text-slate-500 font-medium border border-[#EEF2F6] hover:text-slate-900"
                  )}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{item.label}</span>
                </NavLink>
              );
            })}
          </div>
        </div>

        {/* Content */}
        <main className="flex-1 overflow-y-auto p-4 md:p-8 pb-32 md:pb-8">
          <Outlet context={{ user, profile }} />
          <div className="mt-20">
            <Footer />
          </div>
        </main>

        {/* Mobile Stick Menu */}
        <MobileNav />
      </div>
    </div>
  );
}
