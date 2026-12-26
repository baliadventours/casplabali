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
      <div className="min-h-screen flex items-center justify-center bg-[#F4F3EE]">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-[#00A88F]"></div>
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
    <div className="min-h-screen bg-[#F4F3EE] text-[#181816] flex pt-20 lg:pt-[116px]">
      {/* Sidebar */}
      <aside className="hidden lg:flex flex-col w-64 bg-white border-r border-[#E9E7E0] h-[calc(100vh-116px)] sticky top-[116px]">
        <div className="h-full flex flex-col p-5">
          <nav className="flex-1 space-y-1">
            {menuItems.map((item) => (
              <NavLink
                key={item.path}
                to={item.path}
                className={({ isActive }) => cn(
                  "flex items-center gap-3 px-4 py-2.5 rounded-full text-sm transition-all group",
                  isActive 
                    ? "bg-[#ECEAE3] text-[#181816] font-extrabold" 
                    : "text-[#57554E] font-semibold hover:bg-[#EFECE6] hover:text-[#181816]"
                )}
              >
                <item.icon className="h-4 w-4" />
                {item.label}
              </NavLink>
            ))}
          </nav>

          <div className="pt-5 border-t border-[#E9E7E0]">
            <button
              onClick={handleLogout}
              className="flex items-center gap-3 px-4 py-2.5 w-full rounded-full text-sm font-bold text-rose-600 hover:bg-rose-50 transition-all cursor-pointer"
            >
              <LogOut className="h-4 w-4" />
              Sign out
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden bg-[#F4F3EE]">
        {/* Mobile Dashboard Sub-Header & Navigation */}
        <div className="lg:hidden bg-white border-b border-[#E9E7E0] flex flex-col w-full z-20">
          {/* User mini badge banner */}
          <div className="flex items-center justify-between px-4 py-3.5 bg-[#F4F3EE]">
            <div className="flex items-center gap-2.5">
              <div className="w-10 h-10 rounded-full bg-[#E6F7F4] text-[#008C76] flex items-center justify-center font-extrabold text-sm border border-[#A8E4DA]">
                {profile?.displayName?.charAt(0) || user?.email?.charAt(0).toUpperCase() || 'U'}
              </div>
              <div className="leading-tight">
                <span className="text-[10.5px] font-bold text-[#6E6C64] uppercase tracking-wider block">Account Space</span>
                <span className="text-[15px] font-extrabold text-[#181816] truncate max-w-[160px] block">
                  {profile?.displayName?.split(' ')[0] || user?.email?.split('@')[0] || 'Explorer'}
                </span>
              </div>
            </div>
            
            <div className="flex items-center gap-2">
              <div className="bg-[#E6F7F4] text-[#008C76] border border-[#A8E4DA] px-2.5 py-1 rounded-full text-[10px] font-extrabold uppercase tracking-wider flex items-center gap-1">
                <Sparkles className="h-3 w-3 text-[#008C76]" />
                Explorer
              </div>
              <button
                onClick={handleLogout}
                className="w-9 h-9 rounded-full bg-white border border-[#E9E7E0] flex items-center justify-center text-[#57554E] hover:text-rose-600 cursor-pointer"
                title="Sign out"
                aria-label="Sign out"
              >
                <LogOut className="h-4 w-4" />
              </button>
            </div>
          </div>

          {/* Sliding Tabs */}
          <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-none px-4 py-2.5 bg-white border-t border-[#E9E7E0]">
            {menuItems.map((item) => {
              const Icon = item.icon;
              return (
                <NavLink
                  key={item.path}
                  to={item.path}
                  className={({ isActive }) => cn(
                    "flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs transition-all shrink-0 whitespace-nowrap",
                    isActive 
                      ? "bg-[#181816] text-white font-extrabold" 
                      : "bg-[#EFECE6] text-[#57554E] font-bold hover:text-[#181816]"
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
        <main className="flex-1 overflow-y-auto p-4 md:p-8 pb-[calc(6.5rem+env(safe-area-inset-bottom))] md:pb-8">
          <Outlet context={{ user, profile }} />
          <div className="mt-20">
            <Footer />
          </div>
        </main>

        {/* Mobile Floating Pill Dock */}
        <MobileNav />
      </div>
    </div>
  );
}
