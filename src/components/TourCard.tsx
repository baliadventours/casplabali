import React from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Heart, Star, Clock, Globe, CheckCircle2, ArrowRight } from 'lucide-react';
import { cn } from '../lib/utils';
import FormattedPrice from './FormattedPrice';
import { Tour } from '../types';
import { motion } from 'motion/react';
import { db } from '../lib/firebase';
import { doc, updateDoc, arrayUnion, arrayRemove } from 'firebase/firestore';
import { useSettings } from '../lib/SettingsContext';
import { useAuth } from '../lib/AuthContext';

import SmartImage from './SmartImage';

interface TourCardProps {
  tour: Tour;
  index?: number;
  viewMode?: 'grid' | 'list';
  variant?: 'default' | 'minimal' | 'modern' | 'premium';
}

export default function TourCard({ tour, index = 0, viewMode = 'grid', variant = 'default' }: TourCardProps) {
  const { labels } = useSettings();
  const { user, profile, wishlist } = useAuth();
  const navigate = useNavigate();
  
  const isWishlisted = wishlist.includes(tour.id);
  const agentDiscount = profile?.role === 'agent' ? (profile.discountRate || 0) : 0;

  const basePrice = tour.discountPrice || tour.regularPrice;
  const agentPrice = agentDiscount > 0 ? basePrice * (1 - agentDiscount / 100) : null;

  const hasDiscount = tour.regularPrice && tour.discountPrice && (tour.regularPrice > tour.discountPrice);
  const discountPercent = hasDiscount ? Math.round(((tour.regularPrice - tour.discountPrice || 0) / (tour.regularPrice || 1)) * 105) : 0;

  // Filter labels for this tour
  const imageLabel = labels.find(l => l.id === tour.imageLabelId);
  const belowTitleLabel = labels.find(l => l.id === tour.belowTitleLabelId);
  const priceLabel = labels.find(l => l.id === tour.priceLabelId);

  const toggleWishlist = async (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();

    if (!user) {
      navigate('/login');
      return;
    }

    const userRef = doc(db, 'users', user.uid);
    try {
      if (isWishlisted) {
        await updateDoc(userRef, {
          wishlist: arrayRemove(tour.id)
        });
      } else {
        await updateDoc(userRef, {
          wishlist: arrayUnion(tour.id)
        });
      }
    } catch (err) {
      console.error("Error updating wishlist:", err);
    }
  };

  if (variant === 'minimal') {
    return (
      <motion.div
        initial={{ opacity: 0, scale: 0.99 }}
        whileInView={{ opacity: 1, scale: 1 }}
        viewport={{ once: true }}
        className="group"
      >
        <Link to={`/tour/${tour.slug || tour.id}`} className="block rounded-lg">
          <div className="relative aspect-square overflow-hidden rounded-lg mb-3 border border-slate-200 bg-slate-100">
             <SmartImage 
               src={tour.featuredImage || tour.gallery?.[0]} 
               alt={tour.title}
               className="group-hover:scale-105 transition-transform duration-500"
               aspectRatio="square"
             />
             <button onClick={toggleWishlist} aria-label="Toggle wishlist" className="absolute top-3 right-3 p-1.5 rounded-md bg-white/90 text-slate-700 hover:text-rose-600 transition-colors cursor-pointer">
                <Heart className={cn("h-4 w-4", isWishlisted && "fill-rose-500 text-rose-500")} />
             </button>
          </div>
          <div className="flex justify-between items-start gap-2">
             <div className="min-w-0">
                <h4 className="font-semibold text-slate-900 group-hover:underline line-clamp-1 text-sm">{tour.title}</h4>
                <p className="text-xs text-slate-600 mt-0.5">{tour.duration}</p>
             </div>
             <p className="font-semibold text-slate-900 text-sm tabular-nums shrink-0"><FormattedPrice amount={tour.discountPrice || tour.regularPrice} /></p>
          </div>
        </Link>
      </motion.div>
    );
  }

  if (variant === 'modern') {
     return (
       <motion.div
         initial={{ opacity: 0, y: 16 }}
         whileInView={{ opacity: 1, y: 0 }}
         viewport={{ once: true }}
         className="group relative bg-white rounded-lg p-3 shadow-xs hover:border-slate-300 transition-colors border border-slate-200"
       >
          <Link to={`/tour/${tour.slug || tour.id}`} className="block">
             <div className="relative aspect-[4/3] rounded-md overflow-hidden mb-3.5 bg-slate-100">
                <SmartImage 
                  src={tour.featuredImage || tour.gallery?.[0]} 
                  alt={tour.title}
                  className="group-hover:scale-105 transition-transform duration-300"
                />
                <div className="absolute top-2.5 left-2.5 bg-white/95 backdrop-blur-xs px-2 py-1 rounded text-[11px] font-semibold uppercase text-slate-900 flex items-center gap-1 border border-slate-200">
                   <Clock className="h-3 w-3" /> {tour.duration}
                </div>
                <div className="absolute bottom-2.5 right-2.5 bg-slate-950 text-white px-2.5 py-1 rounded font-semibold text-xs tabular-nums">
                   <FormattedPrice amount={tour.discountPrice || tour.regularPrice} />
                </div>
             </div>
             <div className="px-1 pb-1">
                <h4 className="text-base font-semibold text-slate-900 line-clamp-1 group-hover:text-primary transition-colors">{tour.title}</h4>
                <div className="flex items-center gap-1 text-amber-500 mt-1">
                   {[1,2,3,4,5].map(s => <Star key={s} className="h-3 w-3 fill-current" />)}
                   <span className="text-xs font-medium text-slate-600 ml-1 tabular-nums">4.9 (120 reviews)</span>
                </div>
             </div>
          </Link>
       </motion.div>
     );
  }

  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, margin: "50px" }}
      transition={{ duration: 0.3, delay: Math.min(index * 0.04, 0.2), ease: "easeOut" }}
    >
      <div className="group relative bg-white border border-slate-200 hover:border-slate-400 rounded-xl p-3.5 transition-colors">
        <Link 
          to={`/tour/${tour.slug || tour.id}`}
          className={cn(
            "block",
            viewMode === 'list' && "flex flex-col md:flex-row gap-6 md:items-center"
          )}
        >
          {/* Image Container */}
          <div className={cn(
            "relative overflow-hidden rounded-xl bg-slate-100",
            viewMode === 'grid' ? "mb-3.5" : "md:w-72 shrink-0"
          )}>
            <SmartImage 
              src={tour.featuredImage || tour.gallery?.[0] || "https://picsum.photos/seed/placeholder/800/600"} 
              alt={tour.title} 
              className="group-hover:scale-105"
              aspectRatio={viewMode === 'grid' ? "standard" : "video"}
              containerClassName="rounded-xl"
              width={viewMode === 'grid' ? 600 : 400}
              priority={index < 4}
            />
            
            {/* Top Right Wishlist Button */}
            <button 
              onClick={toggleWishlist}
              aria-label="Toggle wishlist"
              className={cn(
                "absolute top-2.5 right-2.5 p-2 rounded-xl backdrop-blur-sm transition-colors z-10 cursor-pointer border",
                isWishlisted 
                  ? "bg-white border-[#EEF2F6] text-rose-600 shadow-2xs" 
                  : "bg-white/90 border-[#EEF2F6] text-slate-700 hover:bg-white hover:text-rose-600"
              )}
            >
              <Heart className={cn("h-4 w-4", isWishlisted && "fill-current")} />
            </button>

            {/* Smart Overlay Badges: top-left corner */}
            <div className="absolute top-2.5 left-2.5 flex flex-col items-start gap-1.5 z-10 pointer-events-none">
              {imageLabel ? (
                <div 
                  className="rounded-lg px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-white shadow-2xs"
                  style={{ 
                    backgroundColor: `${imageLabel.color}` || '#059669',
                  }}
                >
                  {imageLabel.name}
                </div>
              ) : tour.isPopular && (
                <div className="rounded-lg bg-primary px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-white shadow-2xs">
                  Best Seller
                </div>
              )}
              {priceLabel && (
                <div 
                  className="rounded-lg px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-white shadow-2xs"
                  style={{ 
                    backgroundColor: `${priceLabel.color}` || '#0F172A',
                  }}
                >
                  {priceLabel.name}
                </div>
              )}
            </div>
          </div>

          {/* Content Area */}
          <div className={cn(
            "space-y-2.5 flex-1",
            viewMode === 'list' && "py-1"
          )}>
            <div className="w-full space-y-1">
              <h3 className={cn(
                "font-semibold text-slate-900 leading-snug group-hover:text-primary transition-colors",
                viewMode === 'grid' ? "text-base line-clamp-2" : "text-lg line-clamp-1"
              )}>
                {tour.title}
              </h3>
              {belowTitleLabel && (
                <div 
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border text-[11px] font-semibold uppercase tracking-wider"
                  style={{ 
                    color: belowTitleLabel.color || '#059669',
                    backgroundColor: `${belowTitleLabel.color}12`,
                    borderColor: `${belowTitleLabel.color}30`
                  }}
                >
                  <span>{belowTitleLabel.name}</span>
                </div>
              )}
            </div>

            {viewMode === 'list' && tour.description && (
              <p className="text-slate-600 text-xs font-normal line-clamp-2 pr-8">{tour.description}</p>
            )}
            
            {/* Meta Info Icons */}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500 font-medium">
              <div className="flex items-center gap-1.5">
                <Clock className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                <span>{tour.duration}</span>
              </div>
              <div className="flex items-center gap-1.5">
                <Globe className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                <span>English</span>
              </div>
            </div>
            
            {/* Pricing and Sub-Action Column */}
            <div className={cn(
              "flex items-center justify-between gap-2 pt-3 border-t border-[#EEF2F6]",
              viewMode === 'list' ? "pt-3.5" : "pt-3"
            )}>
              <div className="flex flex-col min-w-0">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 leading-none mb-1">From</span>
                <div className="flex items-baseline gap-1 flex-wrap tabular-nums">
                  <span className={cn(
                    "font-bold tracking-tight shrink-0 text-primary",
                    viewMode === 'list' ? "text-xl" : "text-base sm:text-lg"
                  )}>
                    <FormattedPrice amount={agentPrice || basePrice} />
                  </span>
                  <span className="text-xs font-medium text-slate-500 shrink-0">/person</span>
                </div>
                {agentPrice ? (
                   <div className="flex items-center gap-1.5 flex-wrap mt-0.5 min-w-0 tabular-nums">
                      <span className="text-[11px] font-semibold text-primary bg-brand-soft border border-brand-border px-1.5 py-0.5 rounded uppercase truncate">Agent</span>
                      <span className="text-xs font-medium text-slate-400 line-through truncate">
                        <FormattedPrice amount={basePrice} />
                      </span>
                   </div>
                ) : tour.regularPrice && tour.discountPrice && (tour.regularPrice > tour.discountPrice) ? (
                  <div className="flex items-center gap-1.5 flex-wrap mt-0.5 min-w-0 tabular-nums">
                    <span className="text-xs font-medium text-slate-400 line-through truncate">
                      <FormattedPrice amount={tour.regularPrice} />
                    </span>
                    <span className="text-[11px] font-semibold text-rose-700 bg-rose-50 border border-rose-200 px-1.5 py-0.5 rounded shrink-0 select-none">
                      Save {discountPercent}%
                    </span>
                  </div>
                ) : null}
              </div>

              {/* Star Rating and Review Count */}
              <div className="flex items-center gap-1 bg-white border border-[#EEF2F6] px-2.5 py-1 rounded-lg text-xs select-none shrink-0 tabular-nums">
                <Star className="h-3.5 w-3.5 text-amber-500 fill-amber-500 shrink-0" />
                <span className="font-semibold text-slate-900 text-xs leading-none">{tour.rating ? tour.rating.toFixed(1) : '4.9'}</span>
                <span className="text-xs font-medium text-slate-500 leading-none">({tour.reviewsCount || 120})</span>
              </div>
            </div>
          </div>
        </Link>
      </div>
    </motion.div>
  );
}

