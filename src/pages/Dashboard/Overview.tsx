import React, { useState, useEffect } from 'react';
import { useOutletContext } from 'react-router-dom';
import { 
  Briefcase, 
  Calendar, 
  CheckCircle2, 
  TrendingUp, 
  ArrowRight,
  MapPin,
  Clock,
  DollarSign
} from 'lucide-react';
import { collection, query, where, getDocs, orderBy, limit } from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { Booking, UserProfile } from '../../types';
import { motion } from 'motion/react';
import { Link } from 'react-router-dom';
import { cn } from '../../lib/utils';

export default function Overview() {
  const { user, profile } = useOutletContext<{ user: any; profile: UserProfile }>();
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [stats, setStats] = useState({
    total: 0,
    upcoming: 0,
    completed: 0,
    totalSpent: 0
  });
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    async function fetchData() {
      if (!user) {
        setLoading(false);
        return;
      }
      
      try {
        setLoading(true);
        // 1. Fetch by userId (logged in account)
        const qUser = query(
          collection(db, 'bookings'),
          where('userId', '==', user.uid)
        );
        
        // 2. Fetch by email (guest bookings with same email)
        const normalizedEmail = user.email?.toLowerCase();
        const rawEmail = user.email;

        const queries = [
          getDocs(qUser),
          getDocs(query(collection(db, 'bookings'), where('customerData.email', '==', normalizedEmail)))
        ];

        if (rawEmail && rawEmail !== normalizedEmail) {
          queries.push(getDocs(query(collection(db, 'bookings'), where('customerData.email', '==', rawEmail))));
        }

        // Also try capitalized version (e.g. Kadek@gmail.com)
        if (normalizedEmail && normalizedEmail.includes('@')) {
          const parts = normalizedEmail.split('@');
          const capitalized = parts[0].charAt(0).toUpperCase() + parts[0].slice(1) + '@' + parts[1];
          if (capitalized !== normalizedEmail && capitalized !== rawEmail) {
            queries.push(getDocs(query(collection(db, 'bookings'), where('customerData.email', '==', capitalized))));
          }
        }

        const snapshots = await Promise.all(queries);
        
        let allBookings: Booking[] = [];
        snapshots.forEach(snap => {
          const docs = snap.docs.map(doc => ({ id: doc.id, ...doc.data() } as Booking));
          allBookings = [...allBookings, ...docs];
        });
        
        // Deduplicate by ID
        const combinedMap = new Map<string, Booking>();
        allBookings.forEach(b => {
          combinedMap.set(b.id, b);
        });
        const bookingData = Array.from(combinedMap.values());
        
        // Sort by createdAt desc
        bookingData.sort((a, b) => {
          const dateA = a.createdAt?.toDate ? a.createdAt.toDate().getTime() : (a.createdAt ? new Date(a.createdAt).getTime() : 0);
          const dateB = b.createdAt?.toDate ? b.createdAt.toDate().getTime() : (b.createdAt ? new Date(b.createdAt).getTime() : 0);
          return dateB - dateA;
        });

        setBookings(bookingData);

        const now = new Date();
        const statsObj = bookingData.reduce((acc, curr) => {
          acc.total++;
          if (curr.status === 'confirmed') {
            const bookingDate = new Date(curr.date);
            if (bookingDate >= now) acc.upcoming++;
            else acc.completed++;
          }
          acc.totalSpent += curr.totalAmount;
          return acc;
        }, { total: 0, upcoming: 0, completed: 0, totalSpent: 0 });

        setStats(statsObj);
      } catch (err) {
        console.error("Error fetching overview data:", err);
      } finally {
        setLoading(false);
      }
    }
    fetchData();
  }, [user]);

  const cards = [
    { label: 'Total Bookings', value: stats.total, delta: '↑ 12%', sub: 'All time reservations' },
    { label: 'Upcoming', value: stats.upcoming, delta: 'Active', sub: 'Confirmed departures' },
    { label: 'Completed', value: stats.completed, delta: '↑ 100%', sub: 'Past island experiences' },
    { label: 'Total Spent', value: `$${stats.totalSpent.toLocaleString()}`, delta: '↑ 8.4%', sub: 'Lifetime travel value' },
  ];

  const upcomingBookings = bookings
    .filter(b => b.status === 'confirmed' && new Date(b.date) >= new Date())
    .slice(0, 3);

  return (
    <div className="space-y-6 md:space-y-8 max-w-7xl animate-fade-in">
      <div className="flex flex-col gap-1">
        <div className="inline-flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200/70">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
            LIVE
          </span>
          <span>YOUR BOOKINGS ONLY · UPDATES CONTINUOUSLY</span>
        </div>
        <h1 className="text-2xl md:text-3xl font-bold text-slate-900 tracking-tight mt-1">
          Welcome back, <span className="text-primary">{profile?.displayName?.split(' ')[0] || 'Guest'}</span>
        </h1>
        <p className="text-xs md:text-sm text-slate-500 leading-normal font-medium">Ready for your next adventure? Check out your upcoming trips below.</p>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 md:gap-5">
        {cards.map((card, i) => (
          <motion.div
            key={card.label}
            initial={{ opacity: 0, y: 15 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: i * 0.05 }}
            className="bg-[#FAFBFD] p-5 rounded-2xl border border-[#EEF2F6] flex flex-col justify-between hover:border-brand-border transition-colors"
          >
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">{card.label}</p>
            <div className="flex items-baseline justify-between gap-2 mt-2">
              <p className="text-xl md:text-[26px] font-bold tabular-nums text-primary tracking-tight leading-none">{card.value}</p>
              <span className="text-xs font-semibold text-emerald-600 tabular-nums">{card.delta}</span>
            </div>
            <p className="text-xs text-slate-400 mt-3">{card.sub}</p>
          </motion.div>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 bg-[#FAFBFD] rounded-2xl border border-[#EEF2F6] overflow-hidden">
          <div className="p-6 border-b border-[#EEF2F6] bg-white flex items-center justify-between">
            <h2 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Upcoming Trips</h2>
            <Link to="/customer/bookings" className="text-xs font-semibold text-primary flex items-center gap-1.5 hover:text-primary-hover transition-colors">
              View all <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
          <div className="p-6">
            {loading ? (
              <div className="py-12 flex justify-center">
                <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
              </div>
            ) : upcomingBookings.length > 0 ? (
              <div className="space-y-4">
                {upcomingBookings.map((booking) => (
                  <div key={booking.id} className="flex items-center gap-4 p-4 bg-white rounded-2xl border border-[#EEF2F6] hover:border-brand-border transition-colors">
                    <div className="h-14 w-14 bg-brand-soft border border-brand-border rounded-xl flex items-center justify-center text-primary font-bold text-center leading-tight tabular-nums">
                      <div className="flex flex-col">
                        <span className="text-base">{new Date(booking.date).getDate()}</span>
                        <span className="text-[10px] uppercase">{new Date(booking.date).toLocaleString('default', { month: 'short' })}</span>
                      </div>
                    </div>
                    <div className="flex-1">
                      <h3 className="font-semibold text-slate-900">{booking.tourTitle}</h3>
                      <div className="flex items-center gap-4 mt-1">
                        <div className="flex items-center gap-1 text-xs text-slate-500 tabular-nums">
                          <Clock className="h-3 w-3" />
                          {booking.time || '08:00 AM'}
                        </div>
                        <div className="flex items-center gap-1 text-xs text-emerald-700 font-medium">
                          <CheckCircle2 className="h-3 w-3 text-emerald-600" />
                          Confirmed
                        </div>
                      </div>
                    </div>
                    <Link 
                      to={`/customer/bookings`}
                      className="p-2 text-slate-400 hover:text-primary transition-colors"
                    >
                      <ArrowRight className="h-5 w-5" />
                    </Link>
                  </div>
                ))}
              </div>
            ) : (
              <div className="py-16 text-center">
                <div className="w-16 h-16 bg-white border border-[#EEF2F6] rounded-full flex items-center justify-center mx-auto mb-4">
                  <Calendar className="h-8 w-8 text-slate-300" />
                </div>
                <h3 className="text-lg font-bold text-slate-900 mb-2">No Upcoming Trips</h3>
                <p className="text-sm text-slate-500 mb-6 max-w-xs mx-auto">Start planning your next adventure! Browse our tours to find your perfect experience.</p>
                <Link 
                  to="/tours" 
                  className="inline-flex items-center gap-2 px-6 py-2.5 bg-primary text-white rounded-xl font-semibold text-sm hover:bg-primary-hover transition-colors"
                >
                  Browse tours <ArrowRight className="h-4 w-4" />
                </Link>
              </div>
            )}
          </div>
        </div>

        <div className="bg-[#FAFBFD] rounded-2xl border border-[#EEF2F6] p-6 flex flex-col items-center justify-center text-center">
          <div className="w-32 h-32 relative mb-6">
            <svg className="w-full h-full transform -rotate-90">
              <circle
                cx="64"
                cy="64"
                r="58"
                stroke="currentColor"
                strokeWidth="12"
                fill="transparent"
                className="text-slate-100"
              />
              <circle
                cx="64"
                cy="64"
                r="58"
                stroke="currentColor"
                strokeWidth="12"
                fill="transparent"
                strokeDasharray={364}
                strokeDashoffset={364 - (364 * Math.min(stats.total, 10)) / 10}
                className="text-primary transition-all duration-1000"
              />
            </svg>
            <div className="absolute inset-0 flex flex-col items-center justify-center">
              <span className="text-3xl font-bold tabular-nums text-primary">{stats.total}</span>
              <span className="text-[11px] font-medium text-slate-500">Tours</span>
            </div>
          </div>
          <h3 className="text-lg font-bold text-slate-900 mb-2">Level: Explorer</h3>
          <p className="text-sm text-slate-500 mb-6">You've reached <span className="font-semibold text-slate-900">Explorer</span> status! Book {10 - Math.min(stats.total, 10)} more tours to unlock Pro rewards.</p>
          <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
            <div 
              className="h-full bg-primary rounded-full"
              style={{ width: `${(Math.min(stats.total, 10) / 10) * 100}%` }}
            ></div>
          </div>
        </div>
      </div>
    </div>
  );
}


