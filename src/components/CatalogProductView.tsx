import React, { useState, useEffect, useMemo } from 'react';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { useNavigate } from 'react-router-dom';
import { db } from '../lib/firebase';
import { ProductPackage, ImportantInfoSection } from '../types';
import {
  Clock,
  Users,
  MapPin,
  ArrowRight,
  Loader2,
  X,
  Check,
  Info,
  Image as ImageIcon,
  Calendar,
  Tag,
  ChevronRight,
} from 'lucide-react';
import { formatPrice, resolvePackagePricing, cn } from '../lib/utils';

interface CatalogProductViewProps {
  collectionName: 'activities' | 'meals' | 'rentals' | 'merchandise';
  checkoutPrefix: 'activity' | 'meal' | 'rental' | 'merch';
  eyebrow: string;
  heading: string;
  subheading: string;
  emptyTitle: string;
  ctaLabel: string;
  icon: any;
}

export default function CatalogProductView({
  collectionName,
  checkoutPrefix,
  eyebrow,
  heading,
  subheading,
  emptyTitle,
  ctaLabel,
  icon: CategoryIcon,
}: CatalogProductViewProps) {
  const navigate = useNavigate();
  const [items, setItems] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedItem, setSelectedItem] = useState<any | null>(null);
  const [activeImageIdx, setActiveImageIdx] = useState(0);

  // Booking drawer state
  const [selectedPkgIdx, setSelectedPkgIdx] = useState(0);
  const [selectedDate, setSelectedDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [selectedTimeSlot, setSelectedTimeSlot] = useState('');
  const [adults, setAdults] = useState(2);
  const [children, setChildren] = useState(0);
  const [currencyTick, setCurrencyTick] = useState(0);

  useEffect(() => {
    const handleCurr = () => setCurrencyTick((t) => t + 1);
    window.addEventListener('site-currency-changed', handleCurr);
    return () => window.removeEventListener('site-currency-changed', handleCurr);
  }, []);

  useEffect(() => {
    const q = query(collection(db, collectionName), where('status', '==', 'published'));
    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        const list = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));
        setItems(list);
        setLoading(false);
      },
      (error) => {
        console.error(`Error fetching ${collectionName}:`, error);
        setLoading(false);
      }
    );
    return unsubscribe;
  }, [collectionName]);

  const openItemDrawer = (item: any) => {
    setSelectedItem(item);
    setActiveImageIdx(0);
    setSelectedPkgIdx(0);
    const slots: string[] = item.timeSlots || item.diningTimes || [];
    setSelectedTimeSlot(slots[0] || '09:00');
    setAdults(collectionName === 'rentals' || collectionName === 'merchandise' ? 1 : 2);
    setChildren(0);
  };

  const activePackages = useMemo<ProductPackage[]>(() => {
    if (!selectedItem) return [];
    const basePrice = Number(selectedItem.price ?? selectedItem.dailyRate ?? 0);
    if (Array.isArray(selectedItem.packages) && selectedItem.packages.length > 0) {
      return selectedItem.packages;
    }
    return [
      {
        name: 'Standard Option',
        details: selectedItem.subtitle || '',
        pricingMode: 'flat',
        flatAdultPrice: basePrice,
        flatChildPrice: basePrice,
        inclusions: selectedItem.inclusions || [],
        tiers: [{ minParticipants: 1, maxParticipants: 99, adultPrice: basePrice, childPrice: basePrice }],
      },
    ];
  }, [selectedItem]);

  const currentPkg = activePackages[selectedPkgIdx] || activePackages[0];

  const livePricing = useMemo(() => {
    if (!selectedItem) return { adultPrice: 0, childPrice: 0, total: 0, pricingMode: 'flat' as const };
    const basePrice = Number(selectedItem.price ?? selectedItem.dailyRate ?? 0);
    const totalQty = Math.max(1, adults + children);
    const resolved = resolvePackagePricing(currentPkg, totalQty, basePrice);
    const total = resolved.adultPrice * adults + resolved.childPrice * children;
    return {
      ...resolved,
      total,
    };
  }, [selectedItem, currentPkg, adults, children, currencyTick]);

  const handleProceedToCheckout = () => {
    if (!selectedItem) return;
    const params = new URLSearchParams({
      date: selectedDate,
      adults: String(adults),
      children: String(children),
      time: selectedTimeSlot || '09:00',
    });
    navigate(`/checkout/${checkoutPrefix}_${selectedItem.id}?${params.toString()}`);
  };

  return (
    <div className="min-h-screen bg-white py-12 px-4 sm:px-6 lg:px-8">
      <div className="max-w-7xl mx-auto space-y-10">
        {/* Clean Minimalist Header */}
        <div className="max-w-2xl space-y-2">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-primary">{eyebrow}</div>
          <h1 className="text-3xl sm:text-4xl font-bold text-slate-900 tracking-tight">{heading}</h1>
          <p className="text-sm text-slate-500 leading-relaxed">{subheading}</p>
        </div>

        {loading ? (
          <div className="flex justify-center items-center py-20">
            <Loader2 className="h-6 w-6 text-slate-400 animate-spin" />
          </div>
        ) : items.length === 0 ? (
          <div className="bg-[#FAFBFD] rounded-2xl p-12 text-center border border-[#EEF2F6] max-w-lg mx-auto space-y-3">
            <CategoryIcon className="h-8 w-8 text-primary mx-auto" />
            <h3 className="text-base font-semibold text-slate-900">{emptyTitle}</h3>
            <p className="text-xs text-slate-500">
              Add and publish items via the Admin Catalog & Inventory studio.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {items.map((item) => {
              const displayPrice = Number(item.price ?? item.dailyRate ?? 0);
              const pkgs: ProductPackage[] = Array.isArray(item.packages) ? item.packages : [];
              const hasTiered = pkgs.some(
                (p) => p.pricingMode === 'tiered' || (Array.isArray(p.tiers) && p.tiers.length > 1)
              );
              const slots: string[] = item.timeSlots || item.diningTimes || [];
              const galleryCount = Array.isArray(item.gallery) ? item.gallery.length : item.featuredImage ? 1 : 0;

              return (
                <div
                  key={item.id}
                  onClick={() => openItemDrawer(item)}
                  className="bg-[#FAFBFD] rounded-2xl border border-[#EEF2F6] overflow-hidden flex flex-col group hover:border-brand-border transition-all cursor-pointer"
                >
                  <div className="relative h-56 overflow-hidden bg-slate-100">
                    {item.featuredImage || item.gallery?.[0] ? (
                      <img
                        src={item.featuredImage || item.gallery?.[0]}
                        alt={item.title}
                        className="w-full h-full object-cover group-hover:scale-103 transition-transform duration-500"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-slate-300">
                        <CategoryIcon className="h-10 w-10" />
                      </div>
                    )}

                    <div className="absolute top-3 left-3 flex flex-wrap gap-1.5">
                      {pkgs.length > 0 && (
                        <span className="bg-brand-soft text-primary border border-brand-border px-2.5 py-1 rounded-lg text-[11px] font-semibold">
                          {pkgs.length} {pkgs.length === 1 ? 'Package' : 'Packages'}
                          {hasTiered ? ' · Tiered' : ''}
                        </span>
                      )}
                      {galleryCount > 1 && (
                        <span className="bg-white/95 backdrop-blur-xs text-slate-800 px-2 py-1 rounded-lg text-[11px] font-medium flex items-center gap-1 border border-[#EEF2F6]">
                          <ImageIcon className="h-3 w-3" /> {galleryCount}
                        </span>
                      )}
                    </div>

                    <div className="absolute bottom-3 right-3 bg-white/95 backdrop-blur-xs px-3 py-1 rounded-xl border border-[#EEF2F6] text-xs font-mono font-bold tabular-nums text-primary">
                      From {formatPrice(displayPrice)}
                    </div>
                  </div>

                  <div className="p-5 flex-1 flex flex-col justify-between space-y-4">
                    <div className="space-y-2">
                      {/* Category Meta */}
                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                        {(item.location || item.venueZone) && (
                          <span className="inline-flex items-center gap-1">
                            <MapPin className="h-3 w-3 text-slate-400" />
                            {item.location || item.venueZone}
                          </span>
                        )}
                        {item.duration && (
                          <span className="inline-flex items-center gap-1">
                            <Clock className="h-3 w-3 text-slate-400" />
                            {item.duration}
                          </span>
                        )}
                        {item.rentalType && (
                          <span className="px-2 py-0.5 rounded-lg bg-white border border-[#EEF2F6] text-slate-700 font-medium">
                            {item.rentalType}
                          </span>
                        )}
                        {item.mealType && (
                          <span className="px-2 py-0.5 rounded-lg bg-white border border-[#EEF2F6] text-slate-700 font-medium">
                            {item.mealType}
                          </span>
                        )}
                      </div>

                      <h3 className="text-base font-semibold text-slate-900 group-hover:text-primary transition-colors">
                        {item.title}
                      </h3>

                      <p className="text-xs text-slate-500 line-clamp-2 leading-relaxed">
                        {item.subtitle || item.description}
                      </p>

                      {/* Time Slots Preview */}
                      {slots.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1 pt-1">
                          <Clock className="h-3 w-3 text-slate-400 mr-0.5" />
                          {slots.slice(0, 4).map((slot: string, idx: number) => (
                            <span
                              key={idx}
                              className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 font-mono text-[10px]"
                            >
                              {slot}
                            </span>
                          ))}
                          {slots.length > 4 && (
                            <span className="text-[10px] text-slate-400 font-mono">+{slots.length - 4}</span>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="pt-3 border-t border-slate-100 flex items-center justify-between">
                      <span className="text-xs font-medium text-slate-500">
                        {pkgs.length > 1 ? `${pkgs.length} package options` : 'Instant confirmation'}
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          openItemDrawer(item);
                        }}
                        className="px-3.5 py-2 bg-primary text-white rounded-md font-medium text-xs flex items-center gap-1.5 hover:bg-primary-hover transition-colors cursor-pointer"
                      >
                        <span>{ctaLabel}</span>
                        <ArrowRight className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Product Detail, Gallery, Package Tier Calculator & Booking Modal */}
      {selectedItem && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto"
          onClick={() => setSelectedItem(null)}
        >
          <div
            className="bg-white border border-slate-200 rounded-xl shadow-2xl w-full max-w-4xl max-h-[90vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Sticky Header */}
            <div className="sticky top-0 z-10 bg-white/95 backdrop-blur-xs border-b border-slate-200 px-6 py-4 flex items-center justify-between">
              <div>
                <h2 className="text-lg font-semibold text-slate-900">{selectedItem.title}</h2>
                {selectedItem.subtitle && (
                  <p className="text-xs text-slate-500">{selectedItem.subtitle}</p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setSelectedItem(null)}
                className="p-2 rounded-md text-slate-400 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-6 grid grid-cols-1 lg:grid-cols-12 gap-6">
              {/* Left 7 Cols: Gallery, Description, Inclusions & Important Info */}
              <div className="lg:col-span-7 space-y-6">
                {/* Gallery */}
                {(() => {
                  const images: string[] =
                    Array.isArray(selectedItem.gallery) && selectedItem.gallery.length > 0
                      ? selectedItem.gallery
                      : selectedItem.featuredImage
                      ? [selectedItem.featuredImage]
                      : [];
                  if (images.length === 0) return null;
                  return (
                    <div className="space-y-2">
                      <div className="aspect-[16/10] rounded-lg overflow-hidden bg-slate-100 border border-slate-200">
                        <img
                          src={images[activeImageIdx] || images[0]}
                          alt={selectedItem.title}
                          className="w-full h-full object-cover"
                        />
                      </div>
                      {images.length > 1 && (
                        <div className="flex gap-2 overflow-x-auto pb-1">
                          {images.map((img, i) => (
                            <button
                              key={i}
                              type="button"
                              onClick={() => setActiveImageIdx(i)}
                              className={cn(
                                'h-14 w-20 rounded overflow-hidden border shrink-0 cursor-pointer',
                                activeImageIdx === i ? 'border-primary ring-2 ring-primary/15' : 'border-slate-200 opacity-70'
                              )}
                            >
                              <img src={img} alt="" className="w-full h-full object-cover" />
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })()}

                {/* Description */}
                {selectedItem.description && (
                  <div className="space-y-1.5">
                    <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500">Overview</h4>
                    <p className="text-xs sm:text-sm text-slate-700 leading-relaxed whitespace-pre-line">
                      {selectedItem.description}
                    </p>
                  </div>
                )}

                {/* Highlights & Inclusions */}
                {((selectedItem.highlights && selectedItem.highlights.length > 0) ||
                  (selectedItem.inclusions && selectedItem.inclusions.length > 0)) && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-3 border-t border-slate-100">
                    {selectedItem.highlights?.length > 0 && (
                      <div className="space-y-1.5">
                        <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500">Highlights</h4>
                        <ul className="space-y-1 text-xs text-slate-700">
                          {selectedItem.highlights.map((h: string, i: number) => (
                            <li key={i} className="flex items-start gap-1.5">
                              <span className="text-slate-400">•</span>
                              <span>{h}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {selectedItem.inclusions?.length > 0 && (
                      <div className="space-y-1.5">
                        <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500">Included</h4>
                        <ul className="space-y-1 text-xs text-slate-700">
                          {selectedItem.inclusions.map((inc: string, i: number) => (
                            <li key={i} className="flex items-start gap-1.5">
                              <Check className="h-3.5 w-3.5 text-emerald-600 shrink-0 mt-0.5" />
                              <span>{inc}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                )}

                {/* Important Info Sections */}
                {Array.isArray(selectedItem.infoSections) && selectedItem.infoSections.length > 0 && (
                  <div className="pt-3 border-t border-slate-100 space-y-3">
                    <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                      <Info className="h-3.5 w-3.5" /> Important Information
                    </h4>
                    <div className="space-y-2">
                      {selectedItem.infoSections.map((sec: ImportantInfoSection, idx: number) => (
                        <div key={idx} className="p-3 rounded-lg border border-slate-200 bg-slate-50/50 space-y-1">
                          <div className="text-xs font-semibold text-slate-900">{sec.title}</div>
                          <ul className="space-y-0.5 text-xs text-slate-600">
                            {(sec.content || []).map((b, bi) => (
                              <li key={bi}>• {b}</li>
                            ))}
                          </ul>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Right 5 Cols: Package Selector, Time Slot, Tiered Pricing & Checkout */}
              <div className="lg:col-span-5">
                <div className="border border-slate-200 rounded-xl p-5 bg-slate-50/40 space-y-4 lg:sticky lg:top-20">
                  <div className="pb-3 border-b border-slate-200 flex items-baseline justify-between">
                    <span className="text-xs font-medium text-slate-500">Selected Rate</span>
                    <div className="text-right">
                      <div className="text-lg font-bold font-mono tabular-nums text-slate-900">
                        {formatPrice(livePricing.adultPrice)}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {currentPkg?.unitLabel || 'per person'}
                        {livePricing.matchedTierLabel ? ` (${livePricing.matchedTierLabel})` : ''}
                      </div>
                    </div>
                  </div>

                  {/* Package / Type Selector */}
                  <div className="space-y-2">
                    <label className="text-xs font-semibold text-slate-800 block">
                      1. Select Package / Type
                    </label>
                    <div className="space-y-2">
                      {activePackages.map((pkg, idx) => {
                        const isSelected = selectedPkgIdx === idx;
                        const pkgPricing = resolvePackagePricing(
                          pkg,
                          Math.max(1, adults + children),
                          Number(selectedItem.price ?? selectedItem.dailyRate ?? 0)
                        );
                        return (
                          <button
                            key={pkg.id || idx}
                            type="button"
                            onClick={() => setSelectedPkgIdx(idx)}
                            className={cn(
                              'w-full p-3 rounded-lg border text-left transition-all cursor-pointer',
                              isSelected
                                ? 'bg-brand-soft/40 border-primary ring-1 ring-primary'
                                : 'bg-white border-slate-200 hover:border-slate-300'
                            )}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-semibold text-slate-900">{pkg.name}</span>
                              <span className="text-xs font-mono font-semibold tabular-nums text-slate-900">
                                {formatPrice(pkgPricing.adultPrice)}
                              </span>
                            </div>
                            {pkg.details && (
                              <p className="text-[11px] text-slate-500 mt-0.5">{pkg.details}</p>
                            )}
                            {/* Show Tiered Brackets if applicable */}
                            {(pkg.pricingMode === 'tiered' || (pkg.tiers && pkg.tiers.length > 1)) && (
                              <div className="mt-2 pt-2 border-t border-slate-100 flex flex-wrap gap-1.5">
                                {pkg.tiers.map((t, ti) => (
                                  <span
                                    key={ti}
                                    className="px-1.5 py-0.5 rounded bg-slate-100 text-[10px] font-mono text-slate-700"
                                  >
                                    {t.minParticipants}–{t.maxParticipants}: {formatPrice(t.adultPrice)}
                                  </span>
                                ))}
                              </div>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Date & Time Availability */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="text-xs font-semibold text-slate-800 block">2. Date</label>
                      <input
                        type="date"
                        value={selectedDate}
                        onChange={(e) => setSelectedDate(e.target.value)}
                        className="w-full h-9 px-2.5 rounded-md border border-slate-200 bg-white text-xs font-mono text-slate-900"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-semibold text-slate-800 block">3. Time Slot</label>
                      <select
                        value={selectedTimeSlot}
                        onChange={(e) => setSelectedTimeSlot(e.target.value)}
                        className="w-full h-9 px-2.5 rounded-md border border-slate-200 bg-white text-xs font-mono text-slate-900"
                      >
                        {((selectedItem.timeSlots || selectedItem.diningTimes || ['09:00', '14:00']) as string[]).map(
                          (slot, sIdx) => (
                            <option key={sIdx} value={slot}>
                              {slot}
                            </option>
                          )
                        )}
                      </select>
                    </div>
                  </div>

                  {/* Quantity / Participants */}
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="text-xs font-semibold text-slate-800 block">
                        {collectionName === 'rentals' || collectionName === 'merchandise' ? 'Quantity / Units' : 'Adults'}
                      </label>
                      <div className="flex items-center border border-slate-200 rounded-md bg-white h-9">
                        <button
                          type="button"
                          onClick={() => setAdults(Math.max(1, adults - 1))}
                          className="w-8 h-full text-slate-600 hover:bg-slate-50 font-mono"
                        >
                          -
                        </button>
                        <span className="flex-1 text-center text-xs font-mono font-semibold">{adults}</span>
                        <button
                          type="button"
                          onClick={() => setAdults(adults + 1)}
                          className="w-8 h-full text-slate-600 hover:bg-slate-50 font-mono"
                        >
                          +
                        </button>
                      </div>
                    </div>

                    {collectionName !== 'rentals' && collectionName !== 'merchandise' && (
                      <div className="space-y-1">
                        <label className="text-xs font-semibold text-slate-800 block">Children</label>
                        <div className="flex items-center border border-slate-200 rounded-md bg-white h-9">
                          <button
                            type="button"
                            onClick={() => setChildren(Math.max(0, children - 1))}
                            className="w-8 h-full text-slate-600 hover:bg-slate-50 font-mono"
                          >
                            -
                          </button>
                          <span className="flex-1 text-center text-xs font-mono font-semibold">{children}</span>
                          <button
                            type="button"
                            onClick={() => setChildren(children + 1)}
                            className="w-8 h-full text-slate-600 hover:bg-slate-50 font-mono"
                          >
                            +
                          </button>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Total & Checkout CTA */}
                  <div className="pt-3 border-t border-slate-200 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-slate-600">Total Estimated</span>
                      <span className="text-base font-bold font-mono tabular-nums text-slate-900">
                        {formatPrice(livePricing.total)}
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={handleProceedToCheckout}
                      className="w-full h-10 rounded-md bg-primary text-white text-xs font-semibold hover:bg-primary-hover flex items-center justify-center gap-2 transition-colors cursor-pointer"
                    >
                      <span>Continue to Booking</span>
                      <ChevronRight className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
