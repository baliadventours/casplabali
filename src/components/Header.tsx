import { useState, useEffect, useRef } from 'react';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import { auth, db } from '../lib/firebase';
import { onAuthStateChanged, signOut } from 'firebase/auth';
import { doc, getDoc, setDoc, serverTimestamp, query, collection, where, orderBy, limit, onSnapshot } from 'firebase/firestore';
import { User, Shield, Leaf, Search, Instagram, Facebook, Twitter, Phone, Mail, HelpCircle, ArrowLeft, MoreHorizontal, Bell, CheckCircle2, Music2, Calendar, UserCircle, Settings, LogOut, ChevronDown, Globe, Sparkles, BookOpen, LayoutGrid, Zap } from 'lucide-react';
import { UserProfile } from '../types';
import { useSettings } from '../lib/SettingsContext';
import CurrencySwitcher from './CurrencySwitcher';
import { cn, getSafeImageUrl } from '../lib/utils';
import { motion, AnimatePresence } from 'motion/react';
import { isStaffDashboardRole, getRoleDisplayLabel } from '../lib/rbac';

export default function Header() {
  const { settings } = useSettings();
  const [user, setUser] = useState<any>(null);
  const [showSearch, setShowSearch] = useState(false);
  const [searchKeyword, setSearchKeyword] = useState('');
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [showNotifications, setShowNotifications] = useState(false);
  const [showUserMenu, setShowUserMenu] = useState(false);
  const notificationRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLDivElement>(null);
  const userMenuRef = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const location = useLocation();

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (notificationRef.current && !notificationRef.current.contains(event.target as Node)) {
        setShowNotifications(false);
      }
      if (searchRef.current && !searchRef.current.contains(event.target as Node)) {
        setShowSearch(false);
      }
      if (userMenuRef.current && !userMenuRef.current.contains(event.target as Node)) {
        setShowUserMenu(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    if (!searchKeyword.trim()) return;
    const params = new URLSearchParams();
    params.append('search', searchKeyword.trim());
    navigate(`/tours?${params.toString()}`);
    setShowSearch(false);
    setSearchKeyword('');
  };

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (authUser) => {
      setUser(authUser);
      if (authUser) {
        const docRef = doc(db, 'users', authUser.uid);
        const docSnap = await getDoc(docRef);
        if (docSnap.exists()) {
          setProfile(docSnap.data() as UserProfile);
        } else {
          // New user registration
          const newProfile: Partial<UserProfile> = {
            uid: authUser.uid,
            email: authUser.email || '',
            displayName: authUser.displayName || '',
            photoURL: authUser.photoURL || '',
            role: 'customer',
            createdAt: serverTimestamp(),
          };
          await setDoc(docRef, newProfile);
          setProfile(newProfile as UserProfile);
        }
      } else {
        setProfile(null);
      }
    });
    return unsubscribe;
  }, []);

  const [notifications, setNotifications] = useState<any[]>([]);

  useEffect(() => {
    if (!user) {
      setNotifications([]);
      return;
    }

    // Listen for recent bookings to show as notifications
    const q = query(
      collection(db, 'bookings'),
      where('userId', '==', user.uid),
      orderBy('createdAt', 'desc'),
      limit(5)
    );

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const bookingNotifications = snapshot.docs.map(doc => {
        const data = doc.data();
        return {
          id: doc.id,
          type: 'booking',
          title: `Booking ${data.status.charAt(0).toUpperCase() + data.status.slice(1)}`,
          message: `Your booking for ${data.tourTitle} is now ${data.status}.`,
          time: data.createdAt,
          tourId: data.tourId
        };
      });
      
      // Merge with a welcome notification if it's a new session
      const welcome = {
        id: 'welcome',
        type: 'info',
        title: 'Welcome back!',
        message: 'Ready for your next adventure?',
        time: { seconds: Date.now() / 1000 },
      };

      setNotifications([welcome, ...bookingNotifications]);
    }, (error) => {
      console.warn("[Header Notifications Snapshot Error]:", error);
    });

    return unsubscribe;
  }, [user]);

  const handleLogout = async () => {
    await signOut(auth);
    navigate('/');
  };

  const isTourDetail = location.pathname.startsWith('/tour/');
  const isCheckout = location.pathname.startsWith('/checkout');

  // Theme Logic
  const themeMode = settings?.themeMode || 'default';
  const topNavStyle = themeMode === 'custom' ? settings?.sectionStyles?.topNav : 'default';
  const mainNavStyle = themeMode === 'custom' ? settings?.sectionStyles?.mainNav : 'default';

  const renderTopNav = () => {
    switch (topNavStyle) {
      case 'airbnb-classic':
      case 'airbnb-fluid':
        return (
          <div className="bg-white border-b border-gray-100 py-2 hidden md:block">
            <div className="container mx-auto px-4 lg:px-8 flex items-center justify-between text-[11px] font-bold text-gray-500">
              <div className="flex items-center gap-4">
                 <span>Welcome to {settings?.siteName}</span>
                 <span className="h-3 w-px bg-gray-200" />
                 <a href={`https://wa.me/${settings?.whatsappNumber?.replace(/\D/g, '')}`} className="hover:text-gray-900 transition-colors">WhatsApp Assistance</a>
              </div>
              <div className="flex items-center gap-5">
                 <CurrencySwitcher variant="minimal" />
                 <Link to="/about" className="hover:text-gray-900 transition-colors">Our Story</Link>
                 <Link to="/contact" className="hover:text-gray-900 transition-colors">Help Center</Link>
              </div>
            </div>
          </div>
        );

      case 'modern-dark':
      case 'modern-glass':
        return (
          <div className={cn(
            "py-2 hidden md:block backdrop-blur-md",
            topNavStyle === 'modern-dark' ? "bg-gray-950 text-orange-400" : "bg-orange-950/95 text-orange-100"
          )}>
            <div className="container mx-auto px-4 lg:px-8 flex items-center justify-between text-[10px] font-black tracking-widest uppercase">
              <div className="flex items-center gap-6">
                 <span className="flex items-center gap-1.5"><Globe className="h-3 w-3" /> Adventure Intelligence v2.4</span>
                 <span className="flex items-center gap-1.5 text-white/50 hover:text-white transition-colors cursor-pointer"><Settings className="h-3 w-3" /> System Status</span>
              </div>
              <div className="flex items-center gap-8 opacity-80">
                 <CurrencySwitcher variant="minimal" />
                 <Link to="/planner" className="px-3 py-1 bg-white/10 rounded-full hover:bg-primary hover:text-white transition-all">Smart Planner</Link>
              </div>
            </div>
          </div>
        );

      case 'minimal-grid':
      case 'minimal-type':
        return (
          <div className="bg-white py-4 border-b border-gray-100 hidden md:block">
            <div className="container mx-auto px-4 lg:px-8 flex items-center justify-between font-mono text-[10px] uppercase tracking-tighter text-gray-400">
               <div className="flex gap-4">
                 <span>T: {settings?.supportPhone}</span>
                 <span>E: {settings?.supportEmail}</span>
               </div>
               <div className="flex gap-4">
                 <span className="text-gray-900 font-bold tracking-[0.2em]">{settings?.siteName?.toUpperCase()}</span>
                 <CurrencySwitcher variant="minimal" />
               </div>
            </div>
          </div>
        );

      case 'premium-serif':
      case 'premium-full':
        return (
          <div className={cn(
            "py-3 border-b hidden md:block",
            topNavStyle === 'premium-full' ? "bg-slate-950 border-slate-800 text-slate-300" : "bg-slate-50 border-slate-200 text-slate-600"
          )}>
            <div className="container mx-auto px-4 lg:px-8 flex items-center justify-between text-[11px] tracking-wide">
               <div className="flex items-center gap-6">
                  <span>Concierge Service Active</span>
               </div>
               <div className="flex items-center gap-8 uppercase font-sans text-[10px] tracking-[.2em] font-semibold">
                  <Link to="/contact" className="hover:text-primary transition-colors">Inquire</Link>
                  <CurrencySwitcher variant="minimal" />
                  <Link to="/login" className="hover:text-primary transition-colors">Portal</Link>
               </div>
            </div>
          </div>
        );

      case 'saas-clean':
      case 'saas-dash':
        return (
          <div className="bg-slate-50 py-1.5 border-b border-slate-200 hidden md:block">
            <div className="container mx-auto px-4 lg:px-8 flex items-center justify-between text-[11px] font-medium text-slate-600">
               <div className="flex items-center gap-4">
                  <span className="bg-slate-200/70 text-slate-900 px-2 py-0.5 rounded text-[10px] font-semibold">Build v2024.1</span>
                  <span className="text-slate-600">Environment: Production</span>
               </div>
               <div className="flex items-center gap-6">
                  <a href="#" className="hover:text-slate-900 transition-colors flex items-center gap-1.5"><BookOpen className="h-3 w-3" /> Resources</a>
                  <CurrencySwitcher variant="minimal" />
                  <Link to="/contact" className="hover:text-slate-900 transition-colors">Developer Support</Link>
               </div>
            </div>
          </div>
        );

      default:
        return (
          <div className="bg-slate-950 py-2 border-b border-slate-800 hidden md:block">
            <div className="container mx-auto px-4 lg:px-8 flex items-center justify-between">
              <div className="flex items-center gap-6">
                <div className="flex items-center gap-4 border-r border-slate-800 pr-6">
                  {settings?.instagramUrl && (
                    <a href={settings.instagramUrl} target="_blank" rel="noopener noreferrer" className="text-slate-300 hover:text-white transition-colors" aria-label="Instagram">
                      <Instagram className="h-3.5 w-3.5" />
                    </a>
                  )}
                  {settings?.facebookUrl && (
                    <a href={settings.facebookUrl} target="_blank" rel="noopener noreferrer" className="text-slate-300 hover:text-white transition-colors" aria-label="Facebook">
                      <Facebook className="h-3.5 w-3.5" />
                    </a>
                  )}
                  {settings?.twitterUrl && (
                    <a href={settings.twitterUrl} target="_blank" rel="noopener noreferrer" className="text-slate-300 hover:text-white transition-colors" aria-label="Twitter">
                      <Twitter className="h-3.5 w-3.5" />
                    </a>
                  )}
                  {settings?.tiktokUrl && (
                    <a href={settings.tiktokUrl} target="_blank" rel="noopener noreferrer" className="text-slate-300 hover:text-white transition-colors" aria-label="TikTok">
                      <Music2 className="h-3.5 w-3.5" />
                    </a>
                  )}
                </div>
                <div className="hidden md:flex items-center gap-6">
                  <a href={`tel:${settings?.supportPhone}`} className="flex items-center gap-2 text-[11px] font-medium text-slate-300 hover:text-white transition-colors tabular-nums">
                    <Phone className="h-3 w-3 text-primary" /> {settings?.supportPhone || '+62 812 3456 7890'}
                  </a>
                  <a href={`mailto:${settings?.supportEmail}`} className="flex items-center gap-2 text-[11px] font-medium text-slate-300 hover:text-white transition-colors">
                    <Mail className="h-3 w-3 text-primary" /> {settings?.supportEmail || 'info@gorillaatvadventure.com'}
                  </a>
                </div>
              </div>
              <div className="flex items-center gap-6">
                <CurrencySwitcher variant="minimal" />
                <Link to="/contact" className="flex items-center gap-1.5 text-[11px] font-medium text-slate-300 hover:text-white transition-colors">
                  <HelpCircle className="h-3 w-3" /> Support
                </Link>
                {user ? (
                   <button onClick={handleLogout} className="text-[11px] font-medium text-slate-300 hover:text-rose-400 transition-colors flex items-center gap-1.5 cursor-pointer">
                     Logout
                   </button>
                ) : (
                  <div className="flex items-center gap-4">
                    <Link to="/login" className="text-[11px] font-medium text-slate-300 hover:text-white transition-colors flex items-center gap-1.5">
                      <User className="h-3 w-3" /> Login / Register
                    </Link>
                  </div>
                )}
              </div>
            </div>
          </div>
        );
    }
  };

  const renderMainNav = () => {
    const headerClass = cn(
      "container mx-auto h-16 md:h-20 items-center justify-between px-4 lg:px-8",
      (isTourDetail || isCheckout) ? "hidden md:flex" : "flex"
    );

    switch (mainNavStyle) {
      case 'airbnb-classic':
      case 'airbnb-fluid':
        return (
          <div className={cn(headerClass, "h-20 md:h-24")}>
             <Link to="/" className="flex items-center">
                <img src={getSafeImageUrl(settings?.logoURL) || '/logo.png'} className="h-12 md:h-16 w-auto object-contain" alt={settings?.siteName} width="240" height="60" referrerPolicy="no-referrer" />
             </Link>
             
             <div className="hidden md:flex items-center bg-white border border-slate-200 rounded-lg py-2 px-5 shadow-xs hover:border-slate-300 transition-colors cursor-pointer group">
                <span className="text-xs font-semibold text-slate-900 px-3 border-r border-slate-200">Where next?</span>
                <span className="text-xs font-semibold text-slate-900 px-3 border-r border-slate-200">Dates</span>
                <span className="text-xs font-medium text-slate-600 px-3">Group size</span>
                <div className="p-2 bg-primary rounded-md text-white ml-2 transition-colors group-hover:bg-primary-hover">
                   <Search className="h-3.5 w-3.5" />
                </div>
             </div>
  
             <div className="flex items-center gap-4">
                <Link to="/tours" className="hidden lg:block text-sm font-medium text-slate-700 hover:text-slate-900 px-3 py-2 rounded-md transition-colors">Experiences</Link>
                <button className="hidden lg:block text-slate-700 hover:bg-slate-100 p-2.5 rounded-md transition-colors cursor-pointer" aria-label="Language and currency selection"><Globe className="h-4 w-4" /></button>
                {renderActionArea(true)}
             </div>
          </div>
        );

      case 'modern-dark':
      case 'modern-glass':
        const isGlass = mainNavStyle === 'modern-glass';
        return (
          <div className={cn(
             "container mx-auto px-4 lg:px-8 flex items-center justify-between h-20 transition-colors", 
             isGlass && "bg-white/90 backdrop-blur-md border border-slate-200 rounded-xl mt-3 mx-4 w-auto h-16 shadow-sm"
          )}>
             <Link to="/" className="flex items-center gap-3">
                <div className="h-9 w-9 bg-primary text-white font-bold text-base flex items-center justify-center rounded-md">C</div>
                <span className="text-lg font-bold tracking-tight text-slate-900 hidden sm:block">CASPLA.</span>
             </Link>
  
             <nav className="hidden lg:flex items-center gap-1 p-1 rounded-lg border bg-slate-50 border-slate-200">
                <Link to="/" className="px-4 py-1.5 text-xs font-medium rounded-md transition-colors text-slate-600 hover:text-slate-900">Index</Link>
                <Link to="/tours" className="px-4 py-1.5 text-xs font-semibold rounded-md transition-colors bg-white text-slate-900 shadow-xs border border-slate-200">Expeditions</Link>
                <Link to="/planner" className="px-4 py-1.5 text-xs font-medium rounded-md transition-colors text-slate-600 hover:text-slate-900">Planner</Link>
                <Link to="/blog" className="px-4 py-1.5 text-xs font-medium rounded-md transition-colors text-slate-600 hover:text-slate-900">News</Link>
             </nav>
  
             <div className="flex items-center gap-3">
                <button className="p-2.5 rounded-md transition-colors bg-primary text-white hover:bg-primary-hover cursor-pointer" aria-label="Search"><Search className="h-4 w-4" /></button>
                {renderActionArea(true)}
             </div>
          </div>
        );

      case 'minimal-grid':
      case 'minimal-type':
        return (
          <div className={cn(headerClass, "border-b border-slate-200 h-20")}>
            <Link to="/" className="text-2xl font-bold text-slate-900 uppercase tracking-tight transition-colors">
              {settings?.siteName || 'BALI'}
            </Link>
            
            <nav className="hidden lg:flex items-center gap-10 text-xs uppercase tracking-widest text-slate-600 font-medium">
               <Link to="/" className="hover:text-slate-900 transition-colors">Vol 1.0</Link>
               <Link to="/tours" className="text-slate-900 font-semibold border-b-2 border-slate-900 pb-0.5">Archive</Link>
               <Link to="/planner" className="hover:text-slate-900 transition-colors">Tools</Link>
               <Link to="/contact" className="hover:text-slate-900 transition-colors">Inquire</Link>
            </nav>
  
            <div className="flex items-center gap-6">
               <button className="text-slate-700 hover:text-slate-900 transition-colors cursor-pointer" aria-label="Search"><Search className="h-4 w-4" /></button>
               {renderActionArea()}
            </div>
          </div>
        );

      case 'premium-serif':
      case 'premium-full':
        const isDark = mainNavStyle === 'premium-full';
        return (
          <div className={cn(headerClass, "h-24", isDark && "text-white")}>
            <div className="flex items-center gap-10">
               <button className={cn("hidden lg:block transition-colors cursor-pointer", isDark ? "text-slate-400 hover:text-white" : "text-slate-600 hover:text-slate-900")} aria-label="Menu grid"><LayoutGrid className="h-5 w-5" /></button>
               <nav className={cn("hidden lg:flex items-center gap-8 text-xs tracking-widest uppercase font-medium", isDark ? "text-slate-300" : "text-slate-600")}>
                  <Link to="/tours" className="hover:text-primary transition-colors">Collections</Link>
                  <Link to="/about" className="hover:text-primary transition-colors">Ethos</Link>
               </nav>
            </div>
  
            <Link to="/" className="absolute left-1/2 -translate-x-1/2 text-center group">
               <span className={cn("block text-2xl font-bold leading-none", isDark ? "text-white" : "text-slate-900")}>{settings?.siteName || 'Bali'}</span>
               <span className="block text-[10px] font-semibold tracking-widest uppercase text-amber-600 mt-1.5">Private Expeditions</span>
            </Link>
  
            <div className="flex items-center gap-10">
               <nav className={cn("hidden lg:flex items-center gap-8 text-xs tracking-widest uppercase font-medium", isDark ? "text-slate-300" : "text-slate-600")}>
                  <Link to="/blog" className="hover:text-primary transition-colors">Narratives</Link>
                  <Link to="/contact" className="hover:text-primary transition-colors">Concierge</Link>
               </nav>
               {renderActionArea()}
            </div>
          </div>
        );

      case 'saas-clean':
      case 'saas-dash':
        return (
          <div className={cn(headerClass, "h-16")}>
            <div className="flex items-center gap-10">
               <Link to="/" className="flex items-center gap-2.5 group">
                  <div className="h-8 w-8 bg-primary rounded-md flex items-center justify-center text-white"><Zap className="h-4 w-4" /></div>
                  <span className="font-bold text-lg tracking-tight text-slate-900">Caspla Bali</span>
               </Link>
               <nav className="hidden lg:flex items-center gap-8 text-xs font-semibold uppercase tracking-wider text-slate-600">
                  <Link to="/tours" className="hover:text-slate-900 transition-colors">Cloud</Link>
                  <Link to="/price-list" className="hover:text-slate-900 transition-colors">Subscription</Link>
                  <Link to="/about" className="hover:text-slate-900 transition-colors">Infrastructure</Link>
               </nav>
            </div>
  
            <div className="flex items-center gap-3">
               {user ? (
                 <Link to="/customer/dashboard" className="px-4 py-2 bg-primary text-white rounded-md text-xs font-semibold hover:bg-primary-hover transition-colors">Console</Link>
               ) : (
                 <>
                   <Link to="/login" className="hidden sm:block text-xs font-semibold text-slate-600 hover:text-slate-900 px-3 py-2">Sign in</Link>
                   <Link to="/login" className="px-4 py-2 bg-primary text-white rounded-md text-xs font-semibold hover:bg-primary-hover transition-colors">Register</Link>
                 </>
               )}
            </div>
          </div>
        );

      default:
        return (
          <div className={headerClass}>
            <Link to="/" className="flex items-center gap-2.5 group">
              {settings?.logoURL ? (
                <img 
                  src={getSafeImageUrl(settings.logoURL)} 
                  alt={settings?.siteName} 
                  className="h-12 md:h-16 w-auto object-contain transition-opacity group-hover:opacity-90" 
                  loading="eager"
                  width="220"
                  height="64"
                  referrerPolicy="no-referrer"
                />
              ) : (
                <>
                  <div className="relative">
                    <Leaf className="h-8 w-8 text-primary" />
                  </div>
                  <div className="flex flex-col -space-y-0.5">
                    <span className="text-lg font-bold text-slate-900 leading-tight tracking-tight">
                      {settings?.siteName?.split(' ')[0] || 'Gorilla'}
                    </span>
                    <span className="text-sm font-semibold text-primary leading-tight tracking-tight">
                      {settings?.siteName?.split(' ')?.slice(1)?.join(' ') || 'ATV Adventure'}
                    </span>
                  </div>
                </>
              )}
            </Link>
  
            {/* Desktop Menu — Swiss Monochrome Navigation */}
            <nav className="hidden md:flex items-center gap-1" aria-label="Main navigation">
              {[
                { to: '/', label: 'Home', exact: true },
                { to: '/tours', label: 'Tours' },
                { to: '/activities', label: 'Activities' },
                { to: '/meals', label: 'Meals' },
                { to: '/rentals', label: 'Rentals' },
                { to: '/merchandise', label: 'Merchandise' },
              ].map((link) => {
                const isActive = link.exact
                  ? location.pathname === '/'
                  : location.pathname.startsWith(link.to);
                return (
                  <Link
                    key={link.to}
                    to={link.to}
                    className={cn(
                      "px-3 py-1.5 rounded-lg text-sm transition-colors",
                      isActive
                        ? "bg-slate-100 text-slate-950 font-semibold"
                        : "text-slate-600 font-medium hover:text-slate-950 hover:bg-slate-100/70"
                    )}
                  >
                    {link.label}
                  </Link>
                );
              })}
              <Link
                to="/planner"
                className={cn(
                  "px-3 py-1.5 rounded-lg text-sm transition-colors flex items-center gap-1.5",
                  location.pathname.startsWith('/planner')
                    ? "bg-slate-900 text-white font-semibold"
                    : "text-slate-900 font-semibold hover:bg-slate-100"
                )}
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span>Plan Your Trip</span>
              </Link>
              <Link
                to="/blog"
                className={cn(
                  "px-3 py-1.5 rounded-lg text-sm transition-colors",
                  location.pathname.startsWith('/blog')
                    ? "bg-slate-100 text-slate-950 font-semibold"
                    : "text-slate-600 font-medium hover:text-slate-950 hover:bg-slate-100/70"
                )}
              >
                Blog
              </Link>
              <Link
                to="/contact"
                className={cn(
                  "px-3 py-1.5 rounded-lg text-sm transition-colors",
                  location.pathname.startsWith('/contact')
                    ? "bg-slate-100 text-slate-950 font-semibold"
                    : "text-slate-600 font-medium hover:text-slate-950 hover:bg-slate-100/70"
                )}
              >
                Contact
              </Link>
            </nav>
  
            {/* Action Area */}
            {renderActionArea()}
          </div>
        );
    }
  };

  const renderActionArea = (pills = false) => (
    <div className="flex items-center gap-4">
      <div className="relative" ref={searchRef}>
        <button 
          onClick={() => setShowSearch(!showSearch)}
          aria-label="Toggle search bar"
          className={cn(
            "p-2 rounded-md transition-colors cursor-pointer",
            showSearch ? "bg-primary text-white" : "text-slate-700 hover:bg-slate-100 hover:text-slate-950",
            pills && "bg-white border border-slate-200 shadow-xs"
          )}
        >
          <Search className="h-4 w-4" />
        </button>

        <AnimatePresence>
          {showSearch && (
            <motion.div 
              initial={{ opacity: 0, y: 8, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 8, scale: 0.98 }}
              transition={{ duration: 0.15 }}
              className="absolute right-0 mt-2 w-[280px] md:w-[380px] bg-white rounded-lg shadow-md border border-slate-200 overflow-hidden z-[110] p-3"
            >
              <form onSubmit={handleSearch} className="flex items-center gap-2">
                <div className="flex-1 relative">
                   <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-500" />
                   <input 
                     autoFocus
                     type="text"
                     placeholder="Search tours, activities, destinations..."
                     value={searchKeyword}
                     onChange={(e) => setSearchKeyword(e.target.value)}
                     className="w-full bg-slate-50 border border-slate-200 pl-9 pr-3 py-2 rounded-md text-xs font-medium text-slate-900 placeholder:text-slate-500 focus:border-primary focus:bg-white outline-none transition-colors"
                   />
                </div>
                <button 
                  type="submit"
                  className="bg-primary text-white px-4 py-2 rounded-md font-semibold text-xs hover:bg-primary-hover transition-colors cursor-pointer"
                >
                  Search
                </button>
              </form>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
      
      {user && (
        <div className="relative" ref={notificationRef}>
          <button 
            onClick={() => setShowNotifications(!showNotifications)}
            aria-label="Toggle notifications"
            className={cn(
              "relative p-2 text-slate-700 hover:bg-slate-100 hover:text-slate-950 rounded-md transition-colors cursor-pointer",
              pills && "bg-white border border-slate-200 shadow-xs"
            )}
          >
            <Bell className="h-4 w-4" />
            <span className="absolute top-2 right-2 w-1.5 h-1.5 bg-rose-600 rounded-full border border-white"></span>
          </button>

          <AnimatePresence>
            {showNotifications && (
              <motion.div 
                initial={{ opacity: 0, y: 8, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 8, scale: 0.98 }}
                transition={{ duration: 0.15 }}
                className="absolute right-0 mt-2 w-80 bg-white rounded-lg shadow-md border border-slate-200 overflow-hidden z-[100]"
              >
                <div className="p-3.5 border-b border-slate-200 flex items-center justify-between bg-slate-50/60">
                  <h4 className="text-xs font-semibold text-slate-900 uppercase tracking-wider">Notifications</h4>
                  {notifications.length > 0 && (
                    <span className="text-[11px] font-semibold text-slate-700 bg-slate-200/70 px-2 py-0.5 rounded tabular-nums">
                      {notifications.length} New
                    </span>
                  )}
                </div>
                <div className="max-h-[320px] overflow-y-auto divide-y divide-slate-100">
                  {notifications.length === 0 ? (
                    <div className="p-8 text-center">
                      <Bell className="h-6 w-6 text-slate-400 mx-auto mb-2" />
                      <p className="text-xs font-medium text-slate-600">No new notifications</p>
                    </div>
                  ) : (
                    notifications.map((notif) => (
                      <div 
                        key={notif.id}
                        className="p-3.5 hover:bg-slate-50 transition-colors flex gap-3 cursor-pointer"
                        onClick={() => {
                          if (notif.type === 'booking') navigate('/customer/bookings');
                          setShowNotifications(false);
                        }}
                      >
                        <div className={cn(
                          "h-8 w-8 rounded-md flex items-center justify-center shrink-0 border",
                          notif.type === 'booking' ? "bg-slate-100 border-slate-200 text-slate-800" : "bg-orange-50 border-orange-200 text-primary"
                        )}>
                          {notif.type === 'booking' ? <Calendar className="h-4 w-4" /> : <CheckCircle2 className="h-4 w-4" />}
                        </div>
                        <div>
                          <p className="text-xs font-semibold text-slate-900 leading-tight">{notif.title}</p>
                          <p className="text-xs text-slate-600 mt-1">{notif.message}</p>
                          <p className="text-[11px] text-slate-500 font-medium mt-1.5 tabular-nums">
                            {notif.time?.seconds ? new Date(notif.time.seconds * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'Just now'}
                          </p>
                        </div>
                      </div>
                    ))
                  )}
                </div>
                <Link to="/customer/dashboard" onClick={() => setShowNotifications(false)} className="block p-3 text-center text-xs font-semibold text-slate-700 hover:text-slate-950 bg-slate-50 border-t border-slate-200 transition-colors">
                  View all activities
                </Link>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      )}

      {isStaffDashboardRole(profile?.role, user?.email) && (
        <Link to="/admin" aria-label="Admin Console" className={cn("p-2 text-slate-700 hover:text-slate-950 hover:bg-slate-100 rounded-md transition-colors", pills && "bg-white border border-slate-200 shadow-xs")}>
          <Shield className="h-4 w-4" />
        </Link>
      )}

      {user ? (
        <div className="relative" ref={userMenuRef}>
          <button 
            onClick={() => setShowUserMenu(!showUserMenu)}
            className={cn("flex items-center gap-2.5 group/user cursor-pointer rounded-md p-1 transition-colors hover:bg-slate-50", pills && "bg-white border border-slate-200 shadow-xs px-2.5 py-1")}
          >
            <div className="text-right hidden lg:block">
              <p className="text-xs font-semibold text-slate-900 leading-none mb-1 group-hover/user:text-primary transition-colors">
                {profile?.displayName?.split(' ')[0] || user?.displayName?.split(' ')[0] || 'User'}
              </p>
              <p className="text-[10px] text-slate-600 font-medium leading-none uppercase tracking-wider">
                {getRoleDisplayLabel(profile?.role, user?.email)}
              </p>
            </div>
            <div className="relative">
              <img src={profile?.photoURL || user?.photoURL || `https://ui-avatars.com/api/?name=${profile?.displayName || user?.email}&background=0F172A&color=fff`} alt={user?.displayName || 'User avatar'} className="h-8 w-8 rounded-full border border-slate-200 object-cover" width="32" height="32" />
              <div className="absolute -bottom-0.5 -right-0.5 bg-white rounded-full p-0.5 border border-slate-200 hidden md:block">
                <ChevronDown className={cn("h-2.5 w-2.5 text-slate-600 transition-transform", showUserMenu && "rotate-180")} />
              </div>
            </div>
          </button>

          <AnimatePresence>
            {showUserMenu && (
              <motion.div 
                initial={{ opacity: 0, y: 8, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 8, scale: 0.98 }}
                transition={{ duration: 0.15 }}
                className="absolute right-0 mt-2 w-56 bg-white rounded-lg shadow-md border border-slate-200 overflow-hidden z-[120]"
              >
                <div className="p-3.5 border-b border-slate-200 bg-slate-50/70">
                  <p className="text-xs font-semibold text-slate-900 truncate">{profile?.displayName || user?.displayName || 'User'}</p>
                  <p className="text-[11px] text-slate-600 truncate mt-0.5">{user?.email}</p>
                </div>
                
                <div className="p-1.5 space-y-0.5">
                  <Link 
                    to={
                      profile?.role === 'supplier'
                        ? '/supplier'
                        : profile?.role === 'agent'
                        ? '/agent'
                        : isStaffDashboardRole(profile?.role, user?.email)
                        ? '/admin'
                        : '/customer/dashboard'
                    } 
                    onClick={() => setShowUserMenu(false)}
                    className="flex items-center gap-2.5 px-3 py-2 rounded-md text-xs font-medium text-slate-700 hover:bg-slate-100 hover:text-slate-950 transition-colors"
                  >
                    <Shield className="h-4 w-4 text-slate-500" />
                    Dashboard
                  </Link>
                  <Link 
                    to="/customer/profile" 
                    state={{ tab: 'personal' }}
                    onClick={() => setShowUserMenu(false)}
                    className="flex items-center gap-2.5 px-3 py-2 rounded-md text-xs font-medium text-slate-700 hover:bg-slate-100 hover:text-slate-950 transition-colors"
                  >
                    <UserCircle className="h-4 w-4 text-slate-500" />
                    Profile
                  </Link>
                  <button 
                    onClick={() => {
                      setShowUserMenu(false);
                      handleLogout();
                    }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 rounded-md text-xs font-semibold text-rose-600 hover:bg-rose-50 transition-colors text-left cursor-pointer"
                  >
                    <LogOut className="h-4 w-4" />
                    Log Out
                  </button>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      ) : (
        <Link to="/login" className="flex items-center gap-2.5 group/user rounded-md px-2 py-1 hover:bg-slate-50 transition-colors">
          <div className="text-right hidden lg:block">
            <p className="text-xs font-semibold text-slate-900 leading-none mb-1 group-hover/user:text-primary transition-colors">Guest User</p>
            <p className="text-[10px] text-slate-600 font-medium leading-none uppercase tracking-wider">Sign In</p>
          </div>
          <div className="h-8 w-8 rounded-full border border-slate-200 bg-slate-50 flex items-center justify-center text-slate-700 group-hover/user:text-slate-950 transition-colors">
            <User className="h-4 w-4" />
          </div>
        </Link>
      )}
    </div>
  );

  return (
    <header className={cn(
      "fixed top-0 z-50 w-full transition-colors border-b border-slate-200",
      isCheckout ? "hidden md:block" : "",
      (topNavStyle === 'default' || !topNavStyle) ? "bg-white" : "bg-transparent"
    )}>
      {/* Conditionally Render Top Nav */}
      {renderTopNav()}

      {/* Conditionally Render Main Nav */}
      <div className={cn(
         "w-full transition-colors",
         (mainNavStyle === 'default' || !mainNavStyle) ? "bg-white" : "bg-transparent"
      )}>
        {renderMainNav()}
      </div>

      {/* Mobile-Only Specialized Header (Tour) */}
      {(isTourDetail && !isCheckout) && (
        <div className="md:hidden flex flex-col bg-white px-4 py-3 border-b border-slate-200">
          <div className="flex items-center justify-between">
            <button 
              onClick={() => navigate(-1)}
              aria-label="Go back"
              className="p-2 -ml-2 text-slate-700 active:bg-slate-100 rounded-md transition-colors cursor-pointer"
            >
              <ArrowLeft className="h-5 w-5" />
            </button>
            <h1 className="text-sm font-semibold text-slate-900 tracking-tight text-center flex-1 mx-2">
              {location.pathname.startsWith('/tour/') ? 'Tour Details' : (settings?.siteName || 'Gorilla ATV Adventure')}
            </h1>
            <button aria-label="More options" className="p-2 -mr-2 text-slate-700 active:bg-slate-100 rounded-md transition-colors cursor-pointer">
              <MoreHorizontal className="h-5 w-5" />
            </button>
          </div>
        </div>
      )}
    </header>
  );
}
