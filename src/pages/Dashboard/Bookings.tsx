import React, { useState, useEffect, useMemo } from 'react';
import { useOutletContext, Link, useNavigate } from 'react-router-dom';
import { 
  Search, 
  Calendar, 
  Users, 
  MapPin, 
  DollarSign, 
  ExternalLink,
  ChevronRight,
  MoreVertical,
  Filter,
  Clock,
  CheckCircle2,
  XCircle,
  AlertCircle,
  Eye,
  RefreshCw,
  Ban,
  Briefcase,
  Star,
  MessageSquare,
  X,
  Send,
  Loader2,
  QrCode,
  Car,
  Image as ImageIcon
} from 'lucide-react';
import { collection, query, where, getDocs, orderBy, doc, addDoc, updateDoc, serverTimestamp, documentId, Timestamp } from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { Booking, UserProfile, Tour, Review, AddOn } from '../../types';
import { motion, AnimatePresence } from 'motion/react';
import { cn } from '../../lib/utils';
import { sendBookingEmail } from '../../lib/emailService';

import { useSettings } from '../../lib/SettingsContext';
import { formatPrice } from '../../lib/utils';
import { generateTourVoucherPdf } from '../../lib/pdfGenerator';

type FilterType = 'All' | 'Upcoming' | 'Completed' | 'Cancelled';

export default function Bookings() {
  const { user, profile } = useOutletContext<{ user: any; profile: UserProfile }>();
  const { settings } = useSettings();
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [tours, setTours] = useState<Record<string, Tour>>({});
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<FilterType>('All');
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedBooking, setSelectedBooking] = useState<Booking | null>(null);
  const [editingBooking, setEditingBooking] = useState<Booking | null>(null);
  const [reviewingBooking, setReviewingBooking] = useState<Booking | null>(null);
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [currentMonth, setCurrentMonth] = useState(new Date());
  const navigate = useNavigate();

  // Edit Booking State
  const [editDate, setEditDate] = useState('');
  const [editAdults, setEditAdults] = useState(1);
  const [editChildren, setEditChildren] = useState(0);
  const [editSpecialReq, setEditSpecialReq] = useState('');
  const [editSelectedAddOns, setEditSelectedAddOns] = useState<{ id: string; name: string; price: number; quantity: number }[]>([]);
  const [editLoading, setEditLoading] = useState(false);
  const [allTourAddOns, setAllTourAddOns] = useState<AddOn[]>([]);

  // Review Form State
  const [reviewRating, setReviewRating] = useState(5);
  const [reviewTitle, setReviewTitle] = useState('');
  const [reviewComment, setReviewComment] = useState('');
  const [reviewSubmitting, setReviewSubmitting] = useState(false);

  useEffect(() => {
    async function fetchBookings() {
      if (!user) {
        setLoading(false);
        return;
      }
      
      try {
        setLoading(true);
        // 1. Fetch by userId (logged in account)
        const qUser = query(
          collection(db, 'bookings'),
          where('userId', '==', user.uid),
          orderBy('createdAt', 'desc')
        );
        
        // 2. Fetch by email / userId with individual fallbacks
        const normalizedEmail = user.email?.toLowerCase();
        const rawEmail = user.email;

        const allBookingsMap = new Map<string, Booking>();

        const fetchQuery = async (q: any) => {
          try {
            const snap = await getDocs(q);
            snap.docs.forEach(docSnap => {
              allBookingsMap.set(docSnap.id, { id: docSnap.id, ...(docSnap.data() as any) } as Booking);
            });
          } catch (qErr) {
            console.warn("Subquery fetch warning:", qErr);
          }
        };

        await Promise.all([
          fetchQuery(query(collection(db, 'bookings'), where('userId', '==', user.uid))),
          normalizedEmail ? fetchQuery(query(collection(db, 'bookings'), where('customerData.email', '==', normalizedEmail))) : Promise.resolve(),
          rawEmail && rawEmail !== normalizedEmail ? fetchQuery(query(collection(db, 'bookings'), where('customerData.email', '==', rawEmail))) : Promise.resolve(),
        ]);

        const combined = Array.from(allBookingsMap.values());
        
        // Sort by createdAt desc
        combined.sort((a, b) => {
          const dateA = a.createdAt?.toDate ? a.createdAt.toDate().getTime() : (a.createdAt ? new Date(a.createdAt).getTime() : 0);
          const dateB = b.createdAt?.toDate ? b.createdAt.toDate().getTime() : (b.createdAt ? new Date(b.createdAt).getTime() : 0);
          return dateB - dateA;
        });

        setBookings(combined);

        // Fetch tour details for slugs
        if (combined.length > 0) {
          const tourIds = Array.from(new Set(combined.map(b => b.tourId).filter(Boolean)));
          const tourMap: Record<string, Tour> = {};
          
          // Fetch in chunks of 10
          for (let i = 0; i < tourIds.length; i += 10) {
            const chunk = tourIds.slice(i, i + 10);
            try {
              const tourQ = query(collection(db, 'tours'), where(documentId(), 'in', chunk));
              const tourSnap = await getDocs(tourQ);
              tourSnap.docs.forEach(doc => {
                const data = doc.data() as Tour;
                tourMap[doc.id] = { id: doc.id, ...data };
              });
            } catch (tourErr) {
              console.error("Error fetching tour chunk:", tourErr);
            }
          }
          setTours(tourMap);
        }
      } catch (err) {
        console.error("Error fetching bookings:", err);
      } finally {
        setLoading(false);
      }
    }
    fetchBookings();
  }, [user]);

  const filteredBookings = bookings.filter(booking => {
    const title = (booking.tourTitle || '').toLowerCase();
    const idStr = (booking.id || '').toLowerCase();
    const matchesSearch = title.includes(searchTerm.toLowerCase()) || 
                          idStr.includes(searchTerm.toLowerCase());
    
    if (filter === 'All') return matchesSearch;
    
    const bookingDate = booking.date ? new Date(booking.date) : new Date();
    const now = new Date();
    
    if (filter === 'Upcoming') return matchesSearch && booking.status === 'confirmed' && bookingDate >= now;
    if (filter === 'Completed') return matchesSearch && booking.status === 'confirmed' && bookingDate < now;
    if (filter === 'Cancelled') return matchesSearch && booking.status === 'cancelled';
    
    return matchesSearch;
  });

  const getStatusStyles = (status: string, date: string) => {
    const bookingDate = date ? new Date(date) : new Date();
    const now = new Date();

    if (status === 'cancelled') return { label: 'Cancelled', icon: XCircle, className: 'bg-red-50 text-red-700 border border-red-200' };
    if (status === 'review_required') return { label: 'Review Required', icon: AlertCircle, className: 'bg-brand-amber-soft text-amber-800 border border-amber-200' };
    if (status === 'pending') return { label: 'Pending Approval', icon: Clock, className: 'bg-amber-50 text-amber-700 border border-amber-200' };
    if (bookingDate < now) return { label: 'Completed', icon: CheckCircle2, className: 'bg-slate-100 text-slate-700 border border-slate-200' };
    return { label: 'Confirmed', icon: CheckCircle2, className: 'bg-brand-soft text-primary-hover border border-brand-border' };
  };

  const handleReviewSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reviewingBooking || !user) return;
    setReviewSubmitting(true);

    try {
      const reviewData: Omit<Review, 'id'> = {
        tourId: reviewingBooking.tourId,
        tourTitle: reviewingBooking.tourTitle,
        userId: user.uid,
        userName: profile?.displayName || user.displayName || 'Guest',
        userPhoto: profile?.photoURL || user.photoURL,
        rating: reviewRating,
        title: reviewTitle,
        comment: reviewComment,
        status: 'pending',
        createdAt: serverTimestamp(),
      };

      await addDoc(collection(db, 'reviews'), reviewData);
      setReviewingBooking(null);
      setReviewRating(5);
      setReviewTitle('');
      setReviewComment('');
      // Optionally show success toast
    } catch (err) {
      console.error("Error submitting review:", err);
    } finally {
      setReviewSubmitting(false);
    }
  };

  const startEditing = async (booking: Booking) => {
    setEditingBooking(booking);
    setEditDate(booking.date);
    setEditAdults(booking.participants.adults);
    setEditChildren(booking.participants.children);
    setEditSpecialReq(booking.customerData.specialRequirements || '');
    setEditSelectedAddOns(booking.selectedAddOns);

    // Fetch all possible add-ons for this tour
    try {
      const tourDoc = await getDocs(query(collection(db, 'tours'), where(documentId(), '==', booking.tourId)));
      if (!tourDoc.empty) {
        const tourData = tourDoc.docs[0].data() as Tour;
        if (tourData.addOnIds && tourData.addOnIds.length > 0) {
          const addonsQ = query(collection(db, 'globalAddOns'), where(documentId(), 'in', tourData.addOnIds));
          const addonsSnap = await getDocs(addonsQ);
          setAllTourAddOns(addonsSnap.docs.map(doc => ({ id: doc.id, ...doc.data() } as AddOn)));
        } else {
          setAllTourAddOns([]);
        }
      }
    } catch (err) {
      console.error("Error fetching add-ons for edit:", err);
    }
  };

  const recalculatedSummary = useMemo(() => {
    if (!editingBooking) return null;
    const tour = tours[editingBooking.tourId];
    if (!tour) return { total: editingBooking.totalAmount, adultRate: 0, childRate: 0, packageTotal: 0, addonsTotal: 0 };

    const pkg = tour.packages.find(p => p.name === editingBooking.packageName);
    if (!pkg?.tiers) return { total: editingBooking.totalAmount, adultRate: 0, childRate: 0, packageTotal: 0, addonsTotal: 0 };

    const adultTier = pkg.tiers.find(t => editAdults >= t.minParticipants && editAdults <= t.maxParticipants) || 
                 (editAdults < pkg.tiers[0].minParticipants ? pkg.tiers[0] : pkg.tiers[pkg.tiers.length - 1]);
    
    const childTier = editChildren > 0 
      ? (pkg.tiers.find(t => editChildren >= t.minParticipants && editChildren <= t.maxParticipants) || 
         (editChildren < pkg.tiers[0].minParticipants ? pkg.tiers[0] : pkg.tiers[pkg.tiers.length - 1]))
      : adultTier;

    const adultRate = adultTier.adultPrice;
    const childRate = childTier.childPrice;
    const packageTotal = (adultRate * editAdults) + (childRate * editChildren);
    
    const addonsTotal = editSelectedAddOns.reduce((sum, a) => sum + (a.price * a.quantity), 0);
    
    let discount = 0;
    if (editingBooking.couponCode) {
      discount = editingBooking.discountAmount || 0;
    }

    return {
      adultRate,
      childRate,
      packageTotal,
      addonsTotal,
      total: Math.max(0, packageTotal + addonsTotal - discount)
    };
  }, [editingBooking, editAdults, editChildren, editSelectedAddOns, tours]);

  const handleEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingBooking || !recalculatedSummary) return;
    setEditLoading(true);

    try {
      const oldPrice = editingBooking.totalAmount;
      const newPrice = recalculatedSummary.total;
      
      const updateData: Partial<Booking> = {
        date: editDate,
        participants: {
          adults: editAdults,
          children: editChildren
        },
        selectedAddOns: editSelectedAddOns,
        customerData: {
          ...editingBooking.customerData,
          specialRequirements: editSpecialReq
        },
        totalAmount: newPrice,
        pricingBreakdown: {
          adultRate: recalculatedSummary.adultRate,
          childRate: recalculatedSummary.childRate,
          packageTotal: recalculatedSummary.packageTotal
        },
        updatedAt: serverTimestamp()
      };

      // For ANY change, we now move to "review_required" status
      // We'll store the changes in proposedUpdate if we want to show a diff, 
      // but for now let's just update the booking and set status to review_required
      // so the admin knows something changed and needs approval.
      
      const finalUpdateData = {
        ...updateData,
        status: 'review_required' as const,
        proposedUpdate: {
          oldDate: editingBooking.date,
          oldTotal: editingBooking.totalAmount,
          oldParticipants: editingBooking.participants,
          changeDate: serverTimestamp()
        }
      };

      // Check price difference
      if (newPrice > oldPrice) {
        // Redir to payment
        const confirmed = confirm(`The updated trip total is $${newPrice} ($${newPrice - oldPrice} more). You will be redirected to pay the difference. Once paid, the changes will be sent to admin for review.`);
        if (!confirmed) {
          setEditLoading(false);
          return;
        }
        
        await updateDoc(doc(db, 'bookings', editingBooking.id), {
          ...finalUpdateData,
          paymentStatus: 'pending'
        });
        
        // Send enhanced email notification
        const proposedBooking = { ...editingBooking, ...finalUpdateData } as Booking;
        const extraData = {
          priceChanged: true,
          difference: newPrice - oldPrice,
          direction: 'increase',
          needsReview: true
        };
        
        await Promise.all([
          sendBookingEmail('booking_change_request', proposedBooking, extraData),
          sendBookingEmail('admin_booking_change_request', proposedBooking, extraData),
          sendBookingEmail('supplier_booking_change_request', proposedBooking, extraData)
        ]).catch(err => console.error("Error sending booking change emails:", err));

        // Redirect to checkout with bookingId and tourId
        navigate(`/checkout/${editingBooking.tourId}?bookingId=${editingBooking.id}&upgrade=true`);
        return;
      }

      await updateDoc(doc(db, 'bookings', editingBooking.id), finalUpdateData);
      
      // Send enhanced email notification
      const proposedBooking = { ...editingBooking, ...finalUpdateData } as Booking;
      const extraData = {
        priceChanged: newPrice !== oldPrice,
        difference: Math.abs(oldPrice - newPrice),
        direction: newPrice < oldPrice ? 'decrease' : 'none',
        needsReview: true
      };
      
      await Promise.all([
        sendBookingEmail('booking_change_request', proposedBooking, extraData),
        sendBookingEmail('admin_booking_change_request', proposedBooking, extraData),
        sendBookingEmail('supplier_booking_change_request', proposedBooking, extraData)
      ]).catch(err => console.error("Error sending booking change emails:", err));

      // Update local state
      setBookings(prev => prev.map(b => b.id === editingBooking.id ? { ...b, ...finalUpdateData } as Booking : b));
      setEditingBooking(null);
      
      if (newPrice < oldPrice) {
        alert("Trip update proposed! Your status is now 'Review Required'. Since the new price is lower, an admin will review and process your refund of $" + (oldPrice - newPrice).toFixed(2));
      } else {
        alert("Trip update proposed! Your status is now 'Review Required'. An admin will review and approve your changes shortly.");
      }
    } catch (err: any) {
      console.error("Error updating booking:", err);
      alert("Failed to update booking: " + (err.message || "Unknown error"));
    } finally {
      setEditLoading(false);
    }
  };

  const handleCancelBooking = async (booking: Booking) => {
    if (!confirm("Are you sure you want to request a cancellation for this booking? This request will be sent to our staff for approval.")) return;
    try {
      const updateData = {
        status: 'review_required' as const,
        cancellationRequested: true
      };
      await updateDoc(doc(db, 'bookings', booking.id), updateData);
      
      const updatedBooking = { ...booking, ...updateData } as Booking;

      // Send cancellation emails to all roles
      await Promise.all([
        sendBookingEmail('booking_cancellation_request', updatedBooking),
        sendBookingEmail('admin_booking_cancellation_request', updatedBooking),
        sendBookingEmail('supplier_booking_cancellation_request', updatedBooking)
      ]).catch(err => console.error("Error sending cancellation request emails:", err));

      setBookings(prev => prev.map(b => b.id === booking.id ? { ...b, status: 'review_required', cancellationRequested: true } : b));
      alert("Cancellation request submitted successfully. Our administrative team will review and approve your cancellation request shortly.");
    } catch (err) {
      console.error("Error requesting cancellation:", err);
      alert("Failed to submit cancellation request.");
    }
  };

  const handlePrintVoucher = async (booking: Booking) => {
    const doc = await generateTourVoucherPdf(booking, settings);
    doc.save(`Voucher-${booking.id.toUpperCase()}.pdf`);
  };

  return (
    <div className="space-y-6 max-w-7xl">
      <div className="flex flex-col gap-1">
        <h1 className="text-3xl font-bold text-gray-900 leading-tight">My Bookings</h1>
        <p className="text-gray-500">View and manage all your tour bookings</p>
      </div>

      {/* Filters & Search */}
      <div className="bg-white p-4 rounded-xl border border-slate-200 flex flex-col md:flex-row gap-4 items-center">
        <div className="relative flex-1 w-full">
          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
          <input 
            type="text" 
            placeholder="Search by tour name, location, or booking ID..."
            className="w-full bg-slate-50 border border-slate-200 rounded-lg pl-10 pr-4 py-2.5 text-sm focus:bg-white focus:border-primary focus:ring-2 focus:ring-primary/20 outline-none transition-colors"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
          />
        </div>
        <div className="flex items-center gap-1.5 w-full md:w-auto overflow-x-auto pb-1 md:pb-0 bg-[#FAFBFD] border border-[#EEF2F6] p-1 rounded-xl">
          {(['All', 'Upcoming', 'Completed', 'Cancelled'] as FilterType[]).map((f) => (
            <button
              key={f}
              onClick={() => setFilter(f)}
              className={cn(
                "px-4 py-2 rounded-lg text-xs transition-colors whitespace-nowrap cursor-pointer",
                filter === f 
                  ? "bg-brand-soft text-primary font-semibold" 
                  : "text-slate-500 font-medium hover:text-slate-900"
              )}
            >
              {f}
            </button>
          ))}
        </div>
      </div>

      <div className="space-y-4">
        {loading ? (
          Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="h-40 bg-[#FAFBFD] rounded-2xl border border-[#EEF2F6]" />
          ))
        ) : filteredBookings.length > 0 ? (
          filteredBookings.map((booking) => {
            const status = getStatusStyles(booking.status, booking.date);
            const tour = tours[booking.tourId];
            const isCompleted = booking.date ? new Date(booking.date) < new Date() && booking.status === 'confirmed' : false;

            return (
              <motion.div
                key={booking.id || Math.random()}
                layout
                initial={{ opacity: 0, scale: 0.99 }}
                animate={{ opacity: 1, scale: 1 }}
                className="bg-[#FAFBFD] rounded-2xl border border-[#EEF2F6] overflow-hidden hover:border-brand-border transition-colors group"
              >
                <div className="flex flex-col md:flex-row">
                  <div className="w-full md:w-64 h-48 md:h-auto bg-slate-100 relative overflow-hidden shrink-0">
                    <img 
                      src={tour?.featuredImage || `https://images.unsplash.com/photo-1537996194471-e657df975ab4?auto=format&fit=crop&q=80&w=800`} 
                      alt={booking.tourTitle || 'Tour'}
                      className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                    />
                    <div className="absolute top-3 left-3">
                      <div className={cn("flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-semibold backdrop-blur-xs shadow-xs", status.className)}>
                        <status.icon className="h-3 w-3" />
                        {status.label}
                      </div>
                    </div>
                  </div>

                  <div className="flex-1 p-5 sm:p-6 flex flex-col">
                    <div className="flex justify-between items-start gap-4 mb-4">
                      <div>
                        <div className="flex items-center gap-2 mb-1">
                           <span className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider font-mono">Booking ID: {(booking.id || '').slice(0, 8)}</span>
                        </div>
                        {tour ? (
                          <Link to={`/tour/${tour.slug || tour.id}`} className="block group/title">
                            <h3 className="text-lg sm:text-xl font-bold text-slate-900 group-hover/title:text-primary transition-colors flex items-center gap-2">
                              {booking.tourTitle}
                              <ExternalLink className="h-4 w-4 opacity-0 group-hover/title:opacity-100 transition-opacity" />
                            </h3>
                          </Link>
                        ) : (
                          <h3 className="text-lg sm:text-xl font-bold text-slate-900">{booking.tourTitle}</h3>
                        )}
                      </div>
                      <div className={cn(
                        "px-2.5 py-1 rounded-md text-[11px] font-semibold uppercase tracking-wider border shrink-0",
                        booking.paymentStatus === 'paid'
                          ? "bg-brand-soft text-primary-hover border-brand-border"
                          : "bg-slate-50 text-slate-600 border-slate-200"
                      )}>
                        {booking.paymentStatus === 'paid' ? 'Paid' : 'Unpaid'}
                      </div>
                    </div>

                    <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
                      <div className="flex items-center gap-2">
                        <Calendar className="h-4 w-4 text-slate-400 shrink-0" />
                        <div>
                          <p className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider leading-none mb-1">Date</p>
                          <p className="text-sm font-semibold text-slate-900 tabular-nums">
                            {booking.date ? new Date(booking.date).toLocaleDateString('default', { month: 'short', day: 'numeric', year: 'numeric' }) : 'TBD'}
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <Users className="h-4 w-4 text-slate-400 shrink-0" />
                        <div>
                          <p className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider leading-none mb-1">Guests</p>
                          <p className="text-sm font-semibold text-slate-900 tabular-nums">
                            {(booking.participants?.adults || 1) + (booking.participants?.children || 0)} Persons
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <MapPin className="h-4 w-4 text-slate-400 shrink-0" />
                        <div>
                          <p className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider leading-none mb-1">Location</p>
                          <p className="text-sm font-semibold text-slate-900">{tour?.location || 'Bali, Indonesia'}</p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <DollarSign className="h-4 w-4 text-slate-400 shrink-0" />
                        <div>
                          <p className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider leading-none mb-1">Total</p>
                          <p className="text-sm font-bold text-slate-900 tabular-nums">${booking.totalAmount || 0}</p>
                        </div>
                      </div>
                    </div>

                    <div className="mt-auto pt-4 border-t border-slate-100 flex flex-wrap items-center gap-2.5">
                      <button 
                        onClick={() => setSelectedBooking(booking)}
                        className="flex items-center gap-2 px-4 py-2.5 bg-primary text-white rounded-lg text-xs font-semibold hover:bg-primary-hover transition-colors cursor-pointer"
                      >
                        <Eye className="h-4 w-4" />
                        Details
                      </button>

                      {booking.status === 'confirmed' && (
                        <button 
                          onClick={() => handlePrintVoucher(booking)}
                          className="flex items-center gap-2 px-4 py-2.5 bg-brand-soft border border-brand-border text-primary-hover rounded-lg text-xs font-semibold hover:bg-primary hover:text-white transition-colors cursor-pointer"
                        >
                          <QrCode className="h-4 w-4" />
                          Print Voucher
                        </button>
                      )}

                      {isCompleted ? (
                        <button 
                          onClick={() => setReviewingBooking(booking)}
                          className="flex items-center gap-2 px-4 py-2.5 bg-brand-amber text-white rounded-lg text-xs font-semibold hover:opacity-90 transition-opacity cursor-pointer"
                        >
                          <Star className="h-4 w-4" />
                          Review Trip
                        </button>
                      ) : null}
                      
                      {booking.status !== 'cancelled' && !isCompleted && (
                        <div className="flex gap-2 sm:ml-auto w-full sm:w-auto mt-2 sm:mt-0">
                          <button 
                            onClick={() => startEditing(booking)}
                            className="flex-1 sm:flex-none flex items-center justify-center gap-2 px-4 py-2.5 bg-white border border-slate-200 text-slate-700 rounded-lg text-xs font-semibold hover:bg-brand-soft hover:text-primary hover:border-brand-border transition-colors cursor-pointer"
                          >
                            <RefreshCw className="h-4 w-4" />
                            Edit Trip
                          </button>
                          <button 
                            onClick={() => handleCancelBooking(booking)}
                            className="flex-1 sm:flex-none flex items-center justify-center gap-2 px-4 py-2.5 bg-white border border-red-200 text-red-600 rounded-lg text-xs font-semibold hover:bg-red-50 transition-colors cursor-pointer"
                          >
                            <Ban className="h-4 w-4" />
                            Cancel
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </motion.div>
            );
          })
        ) : (
          <div className="py-16 text-center bg-white rounded-xl border border-slate-200">
            <div className="w-16 h-16 bg-slate-50 border border-slate-200 rounded-xl flex items-center justify-center mx-auto mb-4">
              <Briefcase className="h-8 w-8 text-slate-300" />
            </div>
            <h3 className="text-lg font-bold text-slate-900 mb-1">No bookings found</h3>
            <p className="text-sm text-slate-500">We couldn't find any bookings matching your criteria.</p>
          </div>
        )}
      </div>

      {/* Details Modal */}
      <AnimatePresence>
        {selectedBooking && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
            <motion.div 
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setSelectedBooking(null)}
              className="absolute inset-0 bg-slate-900/50 backdrop-blur-xs"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 12 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 12 }}
              className="relative w-full max-w-2xl bg-white rounded-xl border border-slate-200 shadow-xl overflow-hidden"
            >
                <div className="p-6 border-b border-slate-200 flex items-center justify-between">
                  <div>
                    <h2 className="text-xl font-bold text-slate-900">{selectedBooking.tourTitle}</h2>
                    <p className="text-xs text-slate-500 font-mono mt-0.5">Booking Reference: {selectedBooking.id}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    {selectedBooking.status === 'confirmed' && (
                      <button 
                        onClick={() => handlePrintVoucher(selectedBooking)}
                        className="flex items-center gap-1.5 px-3.5 py-2 bg-brand-soft border border-brand-border text-primary-hover rounded-lg text-xs font-semibold hover:bg-primary hover:text-white transition-colors cursor-pointer"
                      >
                        <QrCode className="h-4 w-4" />
                        Print Voucher
                      </button>
                    )}
                    <button onClick={() => setSelectedBooking(null)} className="p-2 hover:bg-slate-100 rounded-lg transition-colors text-slate-400 cursor-pointer">
                      <X className="h-5 w-5" />
                    </button>
                  </div>
                </div>
              
              <div className="p-6 overflow-y-auto max-h-[70vh]">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  <div className="space-y-5">
                    <div>
                      <h4 className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider mb-2">Traveler Details</h4>
                      <div className="space-y-1">
                        <p className="text-sm font-semibold text-slate-900">{selectedBooking.customerData?.fullName || 'Guest'}</p>
                        <p className="text-sm text-slate-500">{selectedBooking.customerData?.email || 'No email provided'}</p>
                        <p className="text-sm text-slate-500">{selectedBooking.customerData?.phone || 'No phone provided'}</p>
                      </div>
                    </div>
                    <div>
                      <h4 className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider mb-2">Selection</h4>
                      <p className="text-sm font-semibold text-slate-900">{selectedBooking.packageName || 'Standard Package'}</p>
                      <p className="text-sm text-slate-500 mt-0.5 tabular-nums">
                        {selectedBooking.participants?.adults || 1} Adults, {selectedBooking.participants?.children || 0} Children
                      </p>
                      {selectedBooking.selectedTransport && (
                        <div className="mt-3 p-3 bg-brand-soft rounded-lg border border-brand-border space-y-1">
                          <span className="text-[10px] font-semibold uppercase text-primary-hover block">Transportation Chosen</span>
                          <p className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
                            <Car className="h-4 w-4 text-primary" />
                            {selectedBooking.selectedTransport.name}
                          </p>
                          <p className="text-xs text-slate-600">
                            ({selectedBooking.selectedTransport.type === 'meet' ? 'Meet on location' : selectedBooking.selectedTransport.carType || selectedBooking.selectedTransport.type})
                          </p>
                          {selectedBooking.selectedTransport.price > 0 && (
                            <p className="text-xs text-slate-600 font-medium mt-1 tabular-nums">
                              Price: ${selectedBooking.selectedTransport.price} {selectedBooking.selectedTransport.priceType === 'per_person' ? 'per person' : 'flat rate'}
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="space-y-5">
                    <div>
                      <h4 className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider mb-2">Extras & Add-ons</h4>
                      {selectedBooking.selectedAddOns && selectedBooking.selectedAddOns.length > 0 ? (
                        <div className="space-y-2">
                          {selectedBooking.selectedAddOns.map(addon => (
                            <div key={addon.id} className="flex justify-between text-sm">
                              <span className="text-slate-600">{addon.name} (x{addon.quantity})</span>
                              <span className="font-semibold text-slate-900 tabular-nums">${addon.price * addon.quantity}</span>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <p className="text-sm text-slate-400">No add-ons selected</p>
                      )}
                    </div>
                  </div>
                </div>

                <div className="mt-6 pt-6 border-t border-slate-200">
                  <div className="flex items-center justify-between mb-3 text-sm">
                    <span className="text-slate-500">Subtotal</span>
                    <span className="font-semibold text-slate-900 tabular-nums">${selectedBooking.totalAmount + (selectedBooking.discountAmount || 0)}</span>
                  </div>
                  {selectedBooking.discountAmount && (
                    <div className="flex items-center justify-between mb-3 text-sm text-red-600">
                      <span>Discount ({selectedBooking.couponCode})</span>
                      <span className="tabular-nums">-${selectedBooking.discountAmount}</span>
                    </div>
                  )}
                  <div className="flex items-center justify-between pt-4 border-t border-slate-200">
                    <span className="text-base font-bold text-slate-900">Total Charged</span>
                    <span className="text-2xl font-bold text-primary tabular-nums">${selectedBooking.totalAmount}</span>
                  </div>
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Edit Modal */}
      <AnimatePresence>
        {editingBooking && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
            <motion.div 
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setEditingBooking(null)}
              className="absolute inset-0 bg-slate-900/50 backdrop-blur-xs"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 12 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 12 }}
              className="relative w-full max-w-2xl bg-white rounded-xl border border-slate-200 shadow-xl overflow-hidden"
            >
              <form onSubmit={handleEditSubmit}>
                <div className="p-6 border-b border-slate-200 flex items-center justify-between bg-white sticky top-0 z-10">
                  <div>
                    <h2 className="text-xl font-bold text-slate-900">Edit Booking</h2>
                    <p className="text-xs text-slate-500 mt-0.5">{editingBooking.tourTitle}</p>
                  </div>
                  <button type="button" onClick={() => setEditingBooking(null)} className="p-2 hover:bg-slate-100 rounded-lg transition-colors text-slate-400 cursor-pointer">
                    <X className="h-5 w-5" />
                  </button>
                </div>
                
                <div className="p-6 overflow-y-auto max-h-[60vh] space-y-6">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                    {/* Date Picker (Simplified for modal) */}
                    <div className="space-y-2">
                      <label className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Select New Date</label>
                      <input 
                        type="date"
                        required
                        min={new Date().toISOString().split('T')[0]} // Min today
                        value={editDate}
                        onChange={(e) => setEditDate(e.target.value)}
                        className="w-full bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2.5 text-sm focus:bg-white focus:border-primary focus:ring-2 focus:ring-primary/20 outline-none transition-colors font-semibold"
                      />
                    </div>

                    {/* Participants */}
                    <div className="space-y-2">
                      <label className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Participants</label>
                      <div className="grid grid-cols-2 gap-3">
                        <div className="space-y-1.5">
                           <p className="text-[11px] font-medium text-slate-500">Adults</p>
                           <div className="flex items-center gap-2 bg-slate-50 border border-slate-200 p-1.5 rounded-lg">
                             <button type="button" onClick={() => setEditAdults(Math.max(1, editAdults - 1))} className="h-8 w-8 bg-white border border-slate-200 rounded-md flex items-center justify-center font-semibold text-sm cursor-pointer">-</button>
                             <span className="flex-1 text-center font-bold text-sm tabular-nums">{editAdults}</span>
                             <button type="button" onClick={() => setEditAdults(editAdults + 1)} className="h-8 w-8 bg-white border border-slate-200 rounded-md flex items-center justify-center font-semibold text-sm cursor-pointer">+</button>
                           </div>
                        </div>
                        <div className="space-y-1.5">
                           <p className="text-[11px] font-medium text-slate-500">Children</p>
                           <div className="flex items-center gap-2 bg-slate-50 border border-slate-200 p-1.5 rounded-lg">
                             <button type="button" onClick={() => setEditChildren(Math.max(0, editChildren - 1))} className="h-8 w-8 bg-white border border-slate-200 rounded-md flex items-center justify-center font-semibold text-sm cursor-pointer">-</button>
                             <span className="flex-1 text-center font-bold text-sm tabular-nums">{editChildren}</span>
                             <button type="button" onClick={() => setEditChildren(editChildren + 1)} className="h-8 w-8 bg-white border border-slate-200 rounded-md flex items-center justify-center font-semibold text-sm cursor-pointer">+</button>
                           </div>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Add-ons Section */}
                  {allTourAddOns.length > 0 && (
                    <div className="space-y-3">
                      <label className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Optional Add-ons</label>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        {allTourAddOns.map(addon => {
                          const selected = editSelectedAddOns.find(a => a.id === addon.id);
                          return (
                            <div 
                              key={addon.id}
                              className={cn(
                                "p-4 rounded-xl border transition-colors cursor-pointer group",
                                selected ? "border-primary bg-brand-soft" : "border-slate-200 hover:border-slate-300 bg-white"
                              )}
                              onClick={() => {
                                if (selected) {
                                  setEditSelectedAddOns(prev => prev.filter(p => p.id !== addon.id));
                                } else {
                                  setEditSelectedAddOns(prev => [...prev, { id: addon.id, name: addon.name, price: addon.price, quantity: 1 }]);
                                }
                              }}
                            >
                              <div className="flex justify-between items-start mb-1">
                                <p className="font-semibold text-sm text-slate-900 group-hover:text-primary transition-colors">{addon.name}</p>
                                <p className="text-sm font-bold text-primary tabular-nums">${addon.price}</p>
                              </div>
                              <p className="text-xs text-slate-500">{addon.unit}</p>
                              
                              {selected && (
                                <div className="mt-3 pt-3 border-t border-brand-border flex items-center justify-between" onClick={e => e.stopPropagation()}>
                                  <p className="text-[11px] font-semibold text-primary-hover uppercase">Quantity</p>
                                  <div className="flex items-center gap-2.5">
                                    <button 
                                      type="button"
                                      onClick={() => {
                                        setEditSelectedAddOns(prev => prev.map(p => p.id === addon.id ? { ...p, quantity: Math.max(1, p.quantity - 1) } : p));
                                      }}
                                      className="w-6 h-6 bg-white border border-slate-200 rounded-md flex items-center justify-center text-xs font-semibold"
                                    >-</button>
                                    <span className="text-sm font-bold tabular-nums">{selected.quantity}</span>
                                    <button 
                                      type="button"
                                      onClick={() => {
                                        setEditSelectedAddOns(prev => prev.map(p => p.id === addon.id ? { ...p, quantity: p.quantity + 1 } : p));
                                      }}
                                      className="w-6 h-6 bg-white border border-slate-200 rounded-md flex items-center justify-center text-xs font-semibold"
                                    >+</button>
                                  </div>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <div className="space-y-2">
                    <label className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Special Requirements</label>
                    <textarea 
                      value={editSpecialReq}
                      onChange={(e) => setEditSpecialReq(e.target.value)}
                      placeholder="Any additional requests?"
                      className="w-full bg-slate-50 border border-slate-200 rounded-lg p-3.5 text-sm focus:bg-white focus:border-primary focus:ring-2 focus:ring-primary/20 outline-none transition-colors min-h-[96px]"
                    />
                  </div>

                  {recalculatedSummary && (
                    <div className="p-4 bg-brand-soft rounded-xl border border-brand-border flex items-center justify-between">
                       <div>
                         <p className="text-[11px] font-semibold text-primary-hover uppercase tracking-wider mb-1">Estimated Total</p>
                         <div className="flex items-baseline gap-2">
                            <span className="text-2xl font-bold text-slate-900 tabular-nums">${recalculatedSummary.total}</span>
                            {recalculatedSummary.total !== editingBooking.totalAmount && (
                              <div className="flex flex-col">
                                <span className={cn("text-[11px] font-semibold uppercase tabular-nums", recalculatedSummary.total > editingBooking.totalAmount ? "text-red-600" : "text-primary")}>
                                  {recalculatedSummary.total > editingBooking.totalAmount ? `+$${(recalculatedSummary.total - editingBooking.totalAmount).toFixed(2)} extra` : `-$${(editingBooking.totalAmount - recalculatedSummary.total).toFixed(2)} refund`}
                                </span>
                                <span className="text-xs font-medium text-slate-400 line-through tabular-nums">${editingBooking.totalAmount}</span>
                              </div>
                            )}
                         </div>
                       </div>
                       <div className="text-right tabular-nums">
                          <p className="text-[11px] font-semibold text-primary-hover uppercase tracking-wider leading-none mb-1">Rates</p>
                          <p className="text-xs text-slate-600 font-medium">${recalculatedSummary.adultRate}/adult, ${recalculatedSummary.childRate}/child</p>
                          <p className="text-xs text-primary-hover font-semibold mt-0.5">+${recalculatedSummary.addonsTotal} Add-ons</p>
                       </div>
                    </div>
                  )}
                </div>

                <div className="p-5 bg-slate-50 border-t border-slate-200 flex gap-3">
                  <button 
                    type="button" 
                    onClick={() => setEditingBooking(null)}
                    className="flex-1 py-2.5 bg-white border border-slate-200 rounded-lg font-semibold text-sm text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
                  >
                    Discard Changes
                  </button>
                  <button 
                    type="submit"
                    disabled={editLoading}
                    className="flex-[2] py-2.5 bg-primary text-white rounded-lg font-semibold text-sm hover:bg-primary-hover transition-colors disabled:opacity-50 flex items-center justify-center gap-2 cursor-pointer"
                  >
                    {editLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
                    Confirm Changes
                  </button>
                </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Review Modal */}
      <AnimatePresence>
        {reviewingBooking && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
            <motion.div 
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setReviewingBooking(null)}
              className="absolute inset-0 bg-slate-900/50 backdrop-blur-xs"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 12 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 12 }}
              className="relative w-full max-w-lg bg-white rounded-xl border border-slate-200 shadow-xl overflow-hidden"
            >
              <form onSubmit={handleReviewSubmit}>
                <div className="p-6 border-b border-slate-200 flex items-center justify-between">
                  <div>
                    <h2 className="text-xl font-bold text-slate-900">Write a Review</h2>
                    <p className="text-xs text-slate-500 mt-0.5">{reviewingBooking.tourTitle}</p>
                  </div>
                  <button type="button" onClick={() => setReviewingBooking(null)} className="p-2 hover:bg-slate-100 rounded-lg transition-colors text-slate-400 cursor-pointer">
                    <X className="h-5 w-5" />
                  </button>
                </div>
                
                <div className="p-6 space-y-5">
                  <div className="text-center">
                    <p className="text-sm font-semibold text-slate-900 mb-3">How was your experience?</p>
                    <div className="flex items-center justify-center gap-2">
                      {[1, 2, 3, 4, 5].map((star) => (
                        <button
                          key={star}
                          type="button"
                          onClick={() => setReviewRating(star)}
                          className="p-1 transition-transform active:scale-110 cursor-pointer"
                        >
                          <Star 
                            className={cn(
                              "h-9 w-9 transition-colors",
                              star <= reviewRating ? "fill-amber-400 text-amber-400" : "text-slate-200"
                            )} 
                          />
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Review Headline</label>
                    <input 
                      type="text"
                      required
                      value={reviewTitle}
                      onChange={(e) => setReviewTitle(e.target.value)}
                      placeholder="Catchy headline (e.g. Best trip ever!)"
                      className="w-full bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2.5 text-sm font-medium focus:bg-white focus:border-primary focus:ring-2 focus:ring-primary/20 outline-none transition-colors"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Your Detailed Experience</label>
                    <textarea 
                      required
                      value={reviewComment}
                      onChange={(e) => setReviewComment(e.target.value)}
                      placeholder="Share your thoughts about the tour..."
                      className="w-full bg-slate-50 border border-slate-200 rounded-lg p-3.5 text-sm focus:bg-white focus:border-primary focus:ring-2 focus:ring-primary/20 outline-none transition-colors min-h-[110px]"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Add Photos (Optional)</label>
                    <div className="flex items-center justify-center p-6 border-2 border-dashed border-slate-200 rounded-xl hover:border-primary transition-colors cursor-pointer group">
                      <div className="text-center">
                        <ImageIcon className="h-7 w-7 text-slate-300 mx-auto mb-1.5 group-hover:text-primary" />
                        <p className="text-xs font-medium text-slate-500">Click to upload images</p>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="p-5 bg-slate-50 border-t border-slate-200 flex gap-3">
                  <button 
                    type="button" 
                    onClick={() => setReviewingBooking(null)}
                    className="flex-1 py-2.5 bg-white border border-slate-200 rounded-lg font-semibold text-sm text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button 
                    type="submit"
                    disabled={reviewSubmitting || !reviewComment}
                    className="flex-[2] py-2.5 bg-primary text-white rounded-lg font-semibold text-sm hover:bg-primary-hover transition-colors disabled:opacity-50 flex items-center justify-center gap-2 cursor-pointer"
                  >
                    {reviewSubmitting ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Send className="h-4 w-4" />
                    )}
                    Submit Review
                  </button>
                </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}

