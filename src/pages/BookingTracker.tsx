import React, { useState, useEffect } from 'react';
import { useSearchParams, Link } from 'react-router-dom';
import { db } from '../lib/firebase';
import { doc, getDoc, collection, query, where, getDocs } from 'firebase/firestore';
import { Booking } from '../types';
import { motion, AnimatePresence } from 'motion/react';
import * as Icons from 'lucide-react';
import { formatPrice } from '../lib/utils';
import { useSettings } from '../lib/SettingsContext';
import { d1Request, isD1BackendEnabled } from '../lib/d1Client';

export default function BookingTracker() {
  const { settings } = useSettings();
  const [searchParams] = useSearchParams();
  const [bookingId, setBookingId] = useState(searchParams.get('id') || '');
  const [email, setEmail] = useState('');
  const [booking, setBooking] = useState<Booking | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSearch = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!bookingId || !email) {
      setError('Please provide both Booking Reference and Email');
      return;
    }

    setLoading(true);
    setError(null);
    setBooking(null);

    try {
      const normalizedEmail = email.trim().toLowerCase();
      const rawEmail = email.trim();
      const normalizedId = bookingId.trim().toLowerCase();

      if (isD1BackendEnabled()) {
        try {
          const res = await d1Request<{ booking?: Booking }>('/api/bookings/lookup', {
            method: 'POST',
            body: { bookingId: bookingId.trim(), email: normalizedEmail },
          });
          if (res?.booking) {
            setBooking(res.booking);
          } else {
            setError('Booking not found or email does not match.');
          }
        } catch (lookupErr: any) {
          setError(lookupErr?.message || 'Booking not found or email does not match.');
        }
        return;
      }

      // We try fetching multiple casings to cover possible guest checkout variations
      const queries = [
        getDocs(query(collection(db, 'bookings'), where('customerData.email', '==', normalizedEmail)))
      ];

      if (rawEmail !== normalizedEmail) {
        queries.push(getDocs(query(collection(db, 'bookings'), where('customerData.email', '==', rawEmail))));
      }

      if (normalizedEmail.includes('@')) {
        const parts = normalizedEmail.split('@');
        const capitalized = parts[0].charAt(0).toUpperCase() + parts[0].slice(1) + '@' + parts[1];
        if (capitalized !== normalizedEmail && capitalized !== rawEmail) {
          queries.push(getDocs(query(collection(db, 'bookings'), where('customerData.email', '==', capitalized))));
        }
      }

      const snapshots = await Promise.all(queries);
      
      let foundBooking: Booking | null = null;
      const allDocs = snapshots.flatMap(snap => snap.docs);

      allDocs.forEach((docSnap) => {
        const id = docSnap.id.toLowerCase();
        // Support full ID or the last 8 characters
        if (id === normalizedId || id.endsWith(normalizedId)) {
          foundBooking = { id: docSnap.id, ...docSnap.data() } as Booking;
        }
      });

      if (foundBooking) {
        setBooking(foundBooking);
      } else {
        // If not found by direct email query, maybe the email in DB isn't lowercase?
        // Let's try a direct doc get as fallback (case-sensitive)
        const docRef = doc(db, 'bookings', bookingId.trim());
        const docSnap = await getDoc(docRef);

        if (docSnap.exists()) {
          const data = docSnap.data() as Booking;
          if (data.customerData.email.toLowerCase() === normalizedEmail) {
            setBooking({ id: docSnap.id, ...data });
            return;
          }
        }
        setError('Booking not found or email does not match.');
      }
    } catch (err) {
      console.error(err);
      setError('An error occurred while fetching the booking.');
    } finally {
      setLoading(false);
    }
  };

  // Auto-search if ID is in URL (we still need email though)
  useEffect(() => {
    if (searchParams.get('id')) {
      setBookingId(searchParams.get('id') || '');
    }
  }, [searchParams]);

  return (
    <div className="min-h-screen bg-slate-50 pt-32 pb-20 font-sans">
      <div className="max-w-4xl mx-auto px-6">
        <div className="text-center mb-10">
          <h1 className="text-3xl md:text-4xl font-bold text-slate-900 mb-3 tracking-tight">
            Booking <span className="text-primary">Tracker</span>
          </h1>
          <p className="text-slate-500 text-sm md:text-base font-medium">Track your adventure status without an account</p>
        </div>

        {/* Search Box */}
        <motion.div 
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          className="bg-white rounded-xl p-6 md:p-8 shadow-sm mb-10 max-w-2xl mx-auto border border-slate-200"
        >
          <form onSubmit={handleSearch} className="space-y-5">
            <div className="grid md:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Booking Ref</label>
                <div className="relative">
                  <Icons.Hash className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                  <input 
                    type="text"
                    value={bookingId}
                    onChange={(e) => setBookingId(e.target.value)}
                    placeholder="e.g. ABC123XYZ"
                    className="w-full h-11 bg-slate-50 border border-slate-200 rounded-lg pl-10 pr-4 text-sm font-semibold transition-colors focus:border-primary focus:bg-white focus:ring-2 focus:ring-primary/20 outline-none font-mono"
                  />
                </div>
              </div>
              <div className="space-y-1.5">
                <label className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Email Address</label>
                <div className="relative">
                  <Icons.Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                  <input 
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="your@email.com"
                    className="w-full h-11 bg-slate-50 border border-slate-200 rounded-lg pl-10 pr-4 text-sm font-semibold transition-colors focus:border-primary focus:bg-white focus:ring-2 focus:ring-primary/20 outline-none"
                  />
                </div>
              </div>
            </div>

            <button 
              type="submit"
              disabled={loading}
              className="w-full h-12 bg-primary text-white rounded-lg flex items-center justify-center gap-2 font-semibold text-xs uppercase tracking-wider hover:bg-primary-hover transition-colors disabled:opacity-50 cursor-pointer"
            >
              {loading ? (
                <div className="h-5 w-5 border-2 border-white border-t-transparent rounded-full animate-spin" />
              ) : (
                <>Track My Booking <Icons.ArrowRight className="h-4 w-4" /></>
              )}
            </button>

            <AnimatePresence>
              {error && (
                <motion.div 
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: 'auto' }}
                  exit={{ opacity: 0, height: 0 }}
                  className="p-3.5 bg-red-50 border border-red-200 text-red-700 rounded-lg text-xs font-semibold flex items-center gap-2.5"
                >
                  <Icons.AlertCircle className="h-4 w-4 shrink-0" />
                  {error}
                </motion.div>
              )}
            </AnimatePresence>
          </form>
        </motion.div>

        {/* Results Area */}
        <AnimatePresence>
          {booking && (
            <motion.div 
              initial={{ opacity: 0, scale: 0.98 }}
              animate={{ opacity: 1, scale: 1 }}
              className="max-w-3xl mx-auto"
            >
              <div className="bg-white rounded-xl shadow-sm overflow-hidden border border-slate-200">
                {/* Status Bar */}
                <div className={`p-4 text-center ${
                  booking.status === 'confirmed' ? 'bg-primary' : 
                  booking.status === 'pending' ? 'bg-brand-amber' : 
                  booking.status === 'review_required' ? 'bg-slate-700' : 'bg-slate-600'
                } text-white`}>
                  <div className="flex items-center justify-center gap-2">
                    {booking.status === 'confirmed' && <Icons.CheckCircle className="h-4 w-4" />}
                    {booking.status === 'pending' && <Icons.Clock className="h-4 w-4" />}
                    <span className="text-xs font-semibold uppercase tracking-wider">{booking.status.replace('_', ' ')}</span>
                  </div>
                </div>

                <div className="p-6 md:p-8">
                   <div className="flex flex-col md:flex-row justify-between gap-6 mb-8">
                      <div>
                        <h2 className="text-2xl font-bold text-slate-900 tracking-tight leading-tight mb-2">{booking.tourTitle}</h2>
                        <span className="px-3 py-1 bg-brand-soft text-primary-hover font-semibold text-xs rounded-md border border-brand-border">{booking.packageName}</span>
                      </div>
                      <div className="md:text-right">
                         <span className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider block mb-1">Total Payment</span>
                         <span className="text-2xl font-bold text-slate-900 tracking-tight tabular-nums">{formatPrice(booking.totalAmount)}</span>
                      </div>
                   </div>

                   <div className="grid grid-cols-2 md:grid-cols-4 gap-5 mb-8 p-5 bg-slate-50 rounded-xl border border-slate-200 tabular-nums">
                      <div className="space-y-1">
                        <span className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider block">Date</span>
                        <span className="text-sm font-bold text-slate-900">{booking.date}</span>
                      </div>
                      <div className="space-y-1 md:border-l md:border-slate-200 md:pl-5">
                        <span className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider block">Time</span>
                        <span className="text-sm font-bold text-slate-900">{booking.time || 'TBA'}</span>
                      </div>
                      <div className="space-y-1 md:border-l md:border-slate-200 md:pl-5">
                        <span className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider block">Adults</span>
                        <span className="text-sm font-bold text-slate-900">{booking.participants.adults}</span>
                      </div>
                      <div className="space-y-1 md:border-l md:border-slate-200 md:pl-5">
                        <span className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider block">Children</span>
                        <span className="text-sm font-bold text-slate-900">{booking.participants.children}</span>
                      </div>
                   </div>

                   <div className="space-y-4">
                      {booking.status === 'confirmed' ? (
                        <Link 
                          to={`/booking-success/${booking.id}`}
                          className="w-full h-12 bg-primary text-white rounded-lg flex items-center justify-center gap-2 font-semibold text-xs uppercase tracking-wider hover:bg-primary-hover transition-colors"
                        >
                          View Voucher <Icons.Ticket className="h-4 w-4" />
                        </Link>
                      ) : (
                        <div className="p-4 bg-brand-amber-soft rounded-xl border border-amber-200">
                          <p className="text-xs font-semibold text-amber-900 leading-relaxed text-center">
                            Your booking is still processing. Please check your email for payment instructions. Once paid, our team will verify and confirm your booking.
                          </p>
                        </div>
                      )}
                      
                      <div className="text-center pt-6">
                        <p className="text-slate-400 font-semibold text-[11px] uppercase tracking-wider mb-3">Need help with this booking?</p>
                        <div className="flex justify-center gap-3">
                           <a href={`mailto:${settings?.supportEmail || 'info@casplabaligroup.com'}`} className="h-10 px-5 bg-white border border-slate-200 text-slate-900 rounded-lg flex items-center gap-2 text-xs font-semibold hover:border-primary hover:text-primary transition-colors">
                             <Icons.Mail className="h-4 w-4" /> Email Us
                           </a>
                           <Link to="/contact" className="h-10 px-5 bg-white border border-slate-200 text-slate-900 rounded-lg flex items-center gap-2 text-xs font-semibold hover:border-primary hover:text-primary transition-colors">
                             <Icons.MessageCircle className="h-4 w-4" /> Contact Support
                           </Link>
                        </div>
                      </div>
                   </div>
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}
