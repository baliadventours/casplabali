import React, { useState, useEffect } from 'react';
import { useOutletContext } from 'react-router-dom';
import { 
  Heart, 
  MapPin, 
  Clock, 
  Star, 
  ArrowRight,
  ChevronRight,
  TrendingUp,
  X
} from 'lucide-react';
import { collection, query, where, getDocs, doc, updateDoc, arrayRemove } from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { Tour, UserProfile } from '../../types';
import { motion, AnimatePresence } from 'motion/react';
import { Link } from 'react-router-dom';
import { cn } from '../../lib/utils';

export default function Wishlist() {
  const { user, profile } = useOutletContext<{ user: any; profile: UserProfile }>();
  const [tours, setTours] = useState<Tour[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    async function fetchTours() {
      if (!profile?.wishlist || profile.wishlist.length === 0) {
        setLoading(false);
        return;
      }

      // Firestore "in" query limits to 10 items. For simple app, it's okay.
      const q = query(
        collection(db, 'tours'),
        where('id', 'in', profile.wishlist.slice(0, 10))
      );

      const snap = await getDocs(q);
      setTours(snap.docs.map(doc => ({ id: doc.id, ...doc.data() } as Tour)));
      setLoading(false);
    }
    fetchTours();
  }, [profile]);

  const removeFromWishlist = async (tourId: string) => {
    if (!user) return;
    try {
      const userRef = doc(db, 'users', user.uid);
      await updateDoc(userRef, {
        wishlist: arrayRemove(tourId)
      });
      setTours(tours.filter(t => t.id !== tourId));
    } catch (err) {
      console.error(err);
    }
  };

  return (
    <div className="space-y-6 max-w-7xl">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl md:text-3xl font-bold text-slate-900 leading-tight tracking-tight">My Wishlist</h1>
        <p className="text-sm text-slate-500">Save your favorite experiences for later</p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {loading ? (
          Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="h-80 bg-white rounded-xl border border-slate-200 animate-pulse" />
          ))
        ) : tours.length > 0 ? (
          tours.map((tour, i) => (
            <motion.div
              key={tour.id}
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ delay: i * 0.1 }}
              className="bg-white rounded-xl border border-slate-200 overflow-hidden hover:border-brand-border transition-colors group flex flex-col"
            >
              <div className="relative h-52 overflow-hidden">
                <img 
                  src={tour.featuredImage || 'https://images.unsplash.com/photo-1537996194471-e657df975ab4?auto=format&fit=crop&q=80&w=800'} 
                  alt={tour.title}
                  className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                />
                <div className="absolute top-3 right-3">
                  <button 
                    onClick={() => removeFromWishlist(tour.id)}
                    className="p-2 bg-white border border-slate-200 rounded-lg text-rose-600 shadow-xs hover:bg-rose-50 transition-colors cursor-pointer"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
                {tour.isPopular && (
                  <div className="absolute top-3 left-3">
                    <div className="flex items-center gap-1.5 px-2.5 py-1 bg-white/95 backdrop-blur-sm rounded text-[11px] font-semibold text-primary shadow-xs">
                      <TrendingUp className="h-3 w-3" />
                      Popular
                    </div>
                  </div>
                )}
              </div>

              <div className="p-5 flex flex-col flex-1">
                <div className="flex items-center justify-between mb-2">
                  <div className="flex items-center gap-1 text-xs font-medium text-slate-500">
                    <MapPin className="h-3.5 w-3.5" />
                    {tour.location}
                  </div>
                  <div className="flex items-center gap-1 tabular-nums">
                    <Star className="h-3.5 w-3.5 text-brand-amber fill-brand-amber" />
                    <span className="text-xs font-bold text-slate-900">{tour.rating || '4.9'}</span>
                  </div>
                </div>

                <h3 className="text-base font-bold text-slate-900 mb-3 group-hover:text-primary transition-colors line-clamp-1">{tour.title}</h3>

                <div className="flex items-center gap-4 mb-5">
                  <div className="flex items-center gap-1.5 text-xs text-slate-500 font-medium">
                    <Clock className="h-3.5 w-3.5" />
                    {tour.duration}
                  </div>
                  <div className="flex items-center gap-1.5 text-xs text-slate-600 font-medium">
                    <TrendingUp className="h-3.5 w-3.5 text-primary" />
                    Best Price
                  </div>
                </div>

                <div className="mt-auto pt-4 border-t border-slate-100 flex items-center justify-between">
                  <div>
                    <p className="text-[11px] font-medium text-slate-500 leading-none mb-1">From</p>
                    <p className="text-lg font-bold tabular-nums text-slate-900 leading-none">${tour.regularPrice}</p>
                  </div>
                  <Link 
                    to={`/tour/${tour.slug}`}
                    className="flex items-center gap-1.5 px-4 py-2 bg-primary text-white rounded-lg text-xs font-semibold hover:bg-primary-hover transition-colors"
                  >
                    View tour
                    <ChevronRight className="h-4 w-4" />
                  </Link>
                </div>
              </div>
            </motion.div>
          ))
        ) : (
          <div className="col-span-full py-16 text-center bg-white rounded-xl border border-slate-200">
            <div className="w-16 h-16 bg-slate-50 border border-slate-200 rounded-full flex items-center justify-center mx-auto mb-4">
              <Heart className="h-8 w-8 text-slate-300" />
            </div>
            <h3 className="text-lg font-bold text-slate-900 mb-2">Your wishlist is empty</h3>
            <p className="text-sm text-slate-500 mb-6 max-w-xs mx-auto">Explore our tours and click the heart icon to save the experiences you love most.</p>
            <Link 
              to="/tours" 
              className="inline-flex items-center gap-2 px-6 py-2.5 bg-primary text-white rounded-lg font-semibold text-sm hover:bg-primary-hover transition-colors shadow-xs"
            >
              Explore tours <ArrowRight className="h-4 w-4" />
            </Link>
          </div>
        )}
      </div>
    </div>
  );
}
