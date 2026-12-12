import { useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import * as LucideIcons from 'lucide-react';
import { cn, resolvePackagePricing } from '../../lib/utils';
import { Booking, Tour, BookingLog } from '../../types';
import { COUNTRIES } from '../../constants';
import { normalizeBookingSourceLabel, resolveCustomerIdFromBooking } from '../../plugins/PluginContext';
import { canDirectDelete, canRedeemBand, normalizeRole, NormalizedRole } from '../../lib/rbac';
import NfcWriteView from './NfcWriteView';
import NfcReadView from './NfcReadView';
import { getBookingNfcSummary, StoredWristbandDoc } from './nfcHubHelpers';
import { evaluateBookingCommissionAndRevenueState } from '../../lib/commissionEngine';

interface BookingDetailModalProps {
  isOpen: boolean;
  onClose: () => void;
  booking: Booking | null;
  setBooking: (booking: Booking | null) => void;
  isEditingTrip: boolean;
  setIsEditingTrip: (val: boolean) => void;
  tours: Tour[];
  bookings?: Booking[];
  wristbands?: StoredWristbandDoc[];
  newNote: string;
  setNewNote: (val: string) => void;
  handleAddInternalNote: () => void;
  handleSaveBookingChange: (e: React.FormEvent) => Promise<void>;
  handlePrintManifest: (booking: Booking) => void;
  handleDeleteBooking: (id: string) => Promise<void>;
  sendBookingEmail: (type: string, booking: Booking) => Promise<any>;
  updateBookingStatus: (id: string, status: any) => Promise<void>;
  formatPrice: (price: number) => string;
  userRole?: string;
  effectiveRole?: NormalizedRole;
  loadingStates?: any;
  onAssignGuide?: (booking: Booking) => void;
}

const BookingDetailModal = ({
  isOpen,
  onClose,
  booking,
  setBooking,
  tours,
  bookings = [],
  wristbands = [],
  newNote,
  setNewNote,
  handleAddInternalNote,
  handleSaveBookingChange,
  handlePrintManifest,
  handleDeleteBooking,
  updateBookingStatus,
  formatPrice,
  userRole,
  effectiveRole,
  loadingStates = {},
  onAssignGuide
}: BookingDetailModalProps) => {
  const [nfcWriteSlot, setNfcWriteSlot] = useState<number | null>(null);
  const [nfcRedeemTarget, setNfcRedeemTarget] = useState<{
    slotIndex: number;
    suffix?: string;
    uid?: string;
  } | null>(null);

  if (!booking) return null;

  const resolvedRole: NormalizedRole = effectiveRole || normalizeRole(userRole);
  const canManageBooking =
    resolvedRole === 'boss' || resolvedRole === 'manager' || resolvedRole === 'reservation';
  const canWriteBands = canManageBooking;
  const canRedeemBands = canRedeemBand(resolvedRole);
  const allowDirectDelete = canDirectDelete(resolvedRole);
  const isAdmin = canManageBooking;
  const customerId = booking.customerId || resolveCustomerIdFromBooking(booking);
  const nfcSummary = getBookingNfcSummary(booking, wristbands);
  const isCancelled = booking.status === 'cancelled';
  const canWriteBooking = canWriteBands && !isCancelled && !nfcSummary.allWritten;
  const canRedeemBooking = canRedeemBands && !isCancelled && nfcSummary.slots.some((s) => s.written && !s.redeemed);
  const firstUnwrittenSlot = nfcSummary.slots.find((s) => !s.written) || nfcSummary.slots[0];
  const firstUnredeemedSlot =
    nfcSummary.slots.find((s) => s.written && !s.redeemed) || null;
  const allBookingsForNfc = bookings.some((b) => b.id === booking.id)
    ? bookings
    : [booking, ...bookings];
  const normSource = normalizeBookingSourceLabel(booking.bookingSource, booking.paymentMethod);
  const isWalkIn = booking.isWalkIn || normSource.includes('Walk-In') || normSource.includes('Offline');
  const channelLabel = isWalkIn
    ? 'Walk-In / POS'
    : booking.agentName
    ? `Agent: ${booking.agentName}`
    : normSource;

  const totalPassengers = (booking.participants?.adults || 0) + (booking.participants?.children || 0);
  const grossAmt = Number(booking.totalAmount || 0);
  const commPct = Number(booking.agentCommissionPercent ?? 0);
  const commAmt = Number(booking.agentCommissionAmount ?? booking.merchantFee ?? 0);
  const netAmt = Number(booking.netAmount ?? booking.supplierEarnings ?? Math.max(0, grossAmt - commAmt));

  // Deduplicate booked items and resolve Adult + Child pricing
  const uniqueBookedItems = (() => {
    const seen = new Set<string>();
    const list: Array<{
      id?: string;
      title: string;
      packageName?: string;
      category: string;
      quantity: number;
      adultQty?: number;
      childQty?: number;
      unitPrice: number;
      adultPrice?: number;
      childPrice?: number;
      subtotal: number;
    }> = [];
    const bAdults = Math.max(1, Number(booking.participants?.adults || 1));
    const bChildren = Math.max(0, Number(booking.participants?.children || 0));

    if (Array.isArray(booking.bookedItems) && booking.bookedItems.length > 0) {
      for (const bi of booking.bookedItems) {
        const key = `${(bi.category || 'item').toLowerCase()}::${(bi.title || '').trim().toLowerCase()}::${(bi.packageName || '').trim().toLowerCase()}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const qty = Math.max(1, Number(bi.quantity || 1));
        const unit = Number(bi.unitPrice || 0);
        const isPax =
          bi.category === 'tour' || bi.category === 'activity' || bi.category === 'meal';
        const aQty = bi.adultQty ?? (isPax ? bAdults : qty);
        const cQty = bi.childQty ?? (isPax ? bChildren : 0);
        const aPrice = Number(bi.adultPrice ?? booking.pricingBreakdown?.adultRate ?? unit);
        const cPrice = Number(
          bi.childPrice ?? booking.pricingBreakdown?.childRate ?? (cQty > 0 ? aPrice : 0)
        );
        list.push({
          id: bi.id,
          title: bi.title,
          packageName: bi.packageName,
          category: bi.category || 'tour',
          quantity: qty,
          adultQty: aQty,
          childQty: cQty,
          unitPrice: unit,
          adultPrice: aPrice,
          childPrice: cPrice,
          subtotal: Number(bi.subtotal || (isPax && cQty > 0 ? aQty * aPrice + cQty * cPrice : unit * qty)),
        });
      }
    } else if (booking.tourTitle) {
      const aPrice = Number(
        booking.pricingBreakdown?.adultRate ||
          (totalPassengers > 0 ? Math.round(grossAmt / totalPassengers) : grossAmt)
      );
      const cPrice = Number(booking.pricingBreakdown?.childRate ?? aPrice);
      list.push({
        title: booking.tourTitle,
        packageName: booking.packageName,
        category: 'tour',
        quantity: Math.max(1, totalPassengers),
        adultQty: bAdults,
        childQty: bChildren,
        unitPrice: aPrice,
        adultPrice: aPrice,
        childPrice: cPrice,
        subtotal: grossAmt,
      });
    }
    return list;
  })();

  const handleParticipantsChange = (nextAdultsRaw: number, nextChildrenRaw: number) => {
    const nextAdults = Math.max(1, Number(nextAdultsRaw) || 1);
    const nextChildren = Math.max(0, Number(nextChildrenRaw) || 0);
    const nextTotalPax = nextAdults + nextChildren;

    const matchedTour = tours.find(
      (t) =>
        t.id === booking.tourId ||
        t.title.trim().toLowerCase() === (booking.tourTitle || '').trim().toLowerCase()
    );

    let updatedBookedItems = booking.bookedItems;
    let nextGross = booking.totalAmount;
    let nextAdultRate = booking.pricingBreakdown?.adultRate ?? 0;
    let nextChildRate = booking.pricingBreakdown?.childRate ?? 0;

    if (Array.isArray(booking.bookedItems) && booking.bookedItems.length > 0) {
      updatedBookedItems = booking.bookedItems.map((bi) => {
        if (bi.category !== 'tour' && bi.category !== 'activity' && bi.category !== 'meal') {
          return bi;
        }
        const tourSrc =
          bi.category === 'tour'
            ? tours.find(
                (t) =>
                  t.id === bi.itemId ||
                  t.title.trim().toLowerCase() === bi.title.trim().toLowerCase()
              ) || matchedTour
            : undefined;
        const pkg =
          tourSrc?.packages?.find((p) => p.name === (bi.packageName || booking.packageName)) ||
          tourSrc?.packages?.[0];

        const resolved = pkg
          ? resolvePackagePricing(
              pkg,
              nextTotalPax,
              bi.adultPrice ?? bi.unitPrice,
              nextAdults,
              nextChildren
            )
          : {
              adultPrice: Number(bi.adultPrice ?? booking.pricingBreakdown?.adultRate ?? bi.unitPrice ?? 0),
              childPrice: Number(bi.childPrice ?? booking.pricingBreakdown?.childRate ?? bi.unitPrice ?? 0),
            };

        const aRate = Number(resolved.adultPrice || 0);
        const cRate = Number(resolved.childPrice ?? aRate);
        const sub = Number((nextAdults * aRate + nextChildren * cRate).toFixed(2));

        if (bi.category === 'tour') {
          nextAdultRate = aRate;
          nextChildRate = cRate;
        }

        return {
          ...bi,
          quantity: nextTotalPax,
          adultQty: nextAdults,
          childQty: nextChildren,
          unitPrice: aRate,
          adultPrice: aRate,
          childPrice: cRate,
          subtotal: sub,
        };
      });

      nextGross = updatedBookedItems.reduce((sum, item) => sum + Number(item.subtotal || 0), 0);
    } else if (matchedTour) {
      const pkg =
        matchedTour.packages?.find((p) => p.name === booking.packageName) ||
        matchedTour.packages?.[0];
      if (pkg) {
        const resolved = resolvePackagePricing(
          pkg,
          nextTotalPax,
          matchedTour.discountPrice || matchedTour.regularPrice,
          nextAdults,
          nextChildren
        );
        nextAdultRate = resolved.adultPrice;
        nextChildRate = resolved.childPrice;
        nextGross = Number((nextAdults * nextAdultRate + nextChildren * nextChildRate).toFixed(2));
      }
    }

    const pct = Number(booking.agentCommissionPercent || 0);
    const nextComm = pct > 0 ? Math.round((nextGross * pct) / 100) : Number(booking.agentCommissionAmount || 0);
    const nextNet = Math.max(0, nextGross - nextComm);

    setBooking({
      ...booking,
      participants: { adults: nextAdults, children: nextChildren },
      ...(updatedBookedItems ? { bookedItems: updatedBookedItems } : {}),
      totalAmount: nextGross,
      agentCommissionAmount: nextComm,
      netAmount: nextNet,
      ...(nextAdultRate > 0
        ? {
            pricingBreakdown: {
              ...booking.pricingBreakdown,
              adultRate: nextAdultRate,
              childRate: nextChildRate,
              packageTotal: nextGross,
            },
          }
        : {}),
    });
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <div className="fixed inset-0 z-[190] flex items-center justify-end font-sans">
          {/* Backdrop */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="absolute inset-0 bg-slate-950/40 backdrop-blur-xs"
          />

          {/* Slide-Over Details Panel */}
          <motion.div
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={{ type: 'spring', damping: 28, stiffness: 260 }}
            className="relative h-full w-full max-w-xl bg-white shadow-2xl flex flex-col z-10 border-l border-slate-200"
          >
            {/* Header with Reference, Metadata & Quick RFID/Print Actions */}
            <div className="px-4 sm:px-6 py-4 border-b border-slate-200 bg-white sticky top-0 z-10 space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2 text-xs text-slate-500">
                    <span>Booking #{booking.id.slice(-6).toUpperCase()}</span>
                    <span>·</span>
                    <span>{customerId}</span>
                    <span>·</span>
                    <span className="font-medium text-slate-700">{channelLabel}</span>
                  </div>
                  <h2 className="text-lg font-bold text-slate-900 mt-0.5">
                    {booking.customerData.fullName}
                  </h2>
                </div>
                <button
                  onClick={onClose}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
                >
                  <LucideIcons.X className="h-5 w-5" />
                </button>
              </div>

              {/* Quick Operations Bar inside Details */}
              <div className="flex flex-wrap items-center gap-2 pt-1">
                {(canWriteBands || canRedeemBands) && (
                  <div className="inline-flex items-center gap-1.5 bg-slate-50 border border-slate-200 rounded-xl p-1">
                    {canWriteBands && (
                      <button
                        type="button"
                        disabled={!canWriteBooking}
                        onClick={() => canWriteBooking && setNfcWriteSlot(firstUnwrittenSlot?.slotIndex || 1)}
                        title={
                          canWriteBooking
                            ? `Write NFC bands (${nfcSummary.written}/${nfcSummary.required})`
                            : 'All bands written'
                        }
                        className={cn(
                          "px-3 py-1 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors tabular-nums",
                          canWriteBooking
                            ? "bg-primary text-white hover:bg-primary-hover cursor-pointer"
                            : "bg-slate-100 text-slate-400 cursor-not-allowed"
                        )}
                      >
                        <LucideIcons.PenTool className="h-3.5 w-3.5" />
                        <span>Write ({nfcSummary.written}/{nfcSummary.required})</span>
                      </button>
                    )}

                    {canWriteBands && canRedeemBands && (
                      <span className="text-slate-300 text-xs select-none">|</span>
                    )}

                    {canRedeemBands && (
                      <button
                        type="button"
                        disabled={!canRedeemBooking}
                        onClick={() =>
                          canRedeemBooking &&
                          setNfcRedeemTarget({
                            slotIndex: firstUnredeemedSlot?.slotIndex || 1,
                            suffix: firstUnredeemedSlot?.suffix,
                            uid: firstUnredeemedSlot?.uid,
                          })
                        }
                        title={
                          canRedeemBooking
                            ? `Redeem written NFC bands (${nfcSummary.redeemed}/${nfcSummary.written} written)`
                            : nfcSummary.written === 0
                            ? 'Front desk must pair NFC wristband first before redeeming'
                            : nfcSummary.allRedeemed
                            ? 'All bands redeemed'
                            : 'All written bands already redeemed'
                        }
                        className={cn(
                          "px-3 py-1 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors tabular-nums",
                          canRedeemBooking
                            ? "bg-emerald-600 text-white hover:bg-emerald-700 cursor-pointer"
                            : "bg-slate-100 text-slate-400 cursor-not-allowed"
                        )}
                      >
                        <LucideIcons.CheckCircle2 className="h-3.5 w-3.5" />
                        <span>Redeem ({nfcSummary.redeemed}/{nfcSummary.required})</span>
                      </button>
                    )}
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => handlePrintManifest(booking)}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <LucideIcons.Printer className="h-3.5 w-3.5 text-slate-500" />
                  <span>Print Manifest</span>
                </button>

                {booking.customerData.phone && (
                  <a
                    href={`https://wa.me/${booking.customerData.phone.replace(/[^0-9]/g, '')}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-emerald-50 hover:border-emerald-200 text-slate-700 hover:text-emerald-700 text-xs font-medium flex items-center gap-1.5 transition-colors"
                  >
                    <LucideIcons.MessageCircle className="h-3.5 w-3.5 text-emerald-600" />
                    <span>WhatsApp</span>
                  </a>
                )}
              </div>
            </div>

            {/* Scrollable Body */}
            <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-6">
              <form id="global-booking-edit-form" onSubmit={handleSaveBookingChange} className="space-y-6">

                {/* 1. Status, Payment & Guide Assignment */}
                <div className="bg-slate-50 p-4 rounded-xl border border-slate-200 space-y-3">
                  <span className="text-xs font-semibold text-slate-700 block">Status & Dispatch</span>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="space-y-1">
                      <label className="text-xs font-medium text-slate-500">Booking Status</label>
                      <select
                        disabled={!isAdmin}
                        value={booking.status}
                        onChange={e => {
                          const nextStatus = e.target.value as any;
                          setBooking({ ...booking, status: nextStatus });
                          if (updateBookingStatus) {
                            updateBookingStatus(booking.id, nextStatus);
                          }
                        }}
                        className="w-full bg-white border border-slate-200 rounded-lg px-2.5 py-2 text-xs font-semibold text-slate-800 outline-none disabled:bg-slate-100 disabled:text-slate-500 disabled:cursor-not-allowed"
                      >
                        <option value="pending">Pending</option>
                        <option value="confirmed">Confirmed</option>
                        <option value="completed">Completed</option>
                        <option value="cancelled">Cancelled</option>
                      </select>
                    </div>

                    <div className="space-y-1">
                      <label className="text-xs font-medium text-slate-500">Payment Status</label>
                      <select
                        disabled={!isAdmin}
                        value={booking.paymentStatus || 'pending'}
                        onChange={e => setBooking({ ...booking, paymentStatus: e.target.value as any })}
                        className="w-full bg-white border border-slate-200 rounded-lg px-2.5 py-2 text-xs font-semibold text-slate-800 outline-none disabled:bg-slate-100 disabled:text-slate-500 disabled:cursor-not-allowed"
                      >
                        <option value="pending">Pending</option>
                        <option value="paid">Paid</option>
                        <option value="failed">Failed</option>
                      </select>
                    </div>

                    <div className="space-y-1">
                      <label className="text-xs font-medium text-slate-500">Assigned Guide</label>
                      <div className="flex items-center justify-between bg-white border border-slate-200 rounded-lg px-2.5 py-1.5">
                        <span className="text-xs font-semibold text-slate-800 truncate">
                          {booking.assignedGuideName || 'Unassigned'}
                        </span>
                        {isAdmin && onAssignGuide && (
                          <button
                            type="button"
                            onClick={() => onAssignGuide(booking)}
                            className="text-xs font-semibold text-primary hover:text-primary-hover underline ml-2 shrink-0 cursor-pointer"
                          >
                            {booking.assignedGuideId ? 'Change' : 'Assign'}
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                </div>

                {/* 1B. NFC Wristbands (Write | Redeem per guest band) */}
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-700">
                      NFC Wristbands ({nfcSummary.written}/{nfcSummary.required} written · {nfcSummary.redeemed}/{nfcSummary.required} redeemed)
                    </span>
                  </div>
                  <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100 overflow-hidden tabular-nums">
                    {nfcSummary.slots.map((slot) => {
                      const slotCanWrite = canWriteBands && !isCancelled && !slot.written;
                      const slotCanRedeem = canRedeemBands && !isCancelled && slot.written && !slot.redeemed;
                      return (
                        <div
                          key={slot.bandBookingId}
                          className="px-3.5 py-2.5 flex items-center justify-between gap-3"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="text-xs font-semibold text-slate-900">
                                {slot.label}
                              </span>
                              <span className="text-[11px] font-medium text-slate-500">
                                {slot.bandCode}
                              </span>
                            </div>
                            <div className="text-[11px] text-slate-500 mt-0.5 truncate">
                              {slot.written
                                ? `Written${slot.uid ? ` · ${slot.uid}` : ''}`
                                : canWriteBands
                                ? 'Not written yet — write band to enable redeem'
                                : 'Not written yet — reservation pairing required'}
                              {' · '}
                              {slot.redeemed
                                ? 'Redeemed'
                                : slot.totalRedeemable > 0
                                ? `${slot.redeemedCount}/${slot.totalRedeemable} items redeemed`
                                : 'Not redeemed'}
                            </div>
                          </div>

                          <div className="inline-flex items-center gap-1.5 shrink-0">
                            {canWriteBands && (
                              <button
                                type="button"
                                disabled={!slotCanWrite}
                                onClick={() => slotCanWrite && setNfcWriteSlot(slot.slotIndex)}
                                className={cn(
                                  "px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors",
                                  slotCanWrite
                                    ? "bg-primary hover:bg-primary-hover text-white cursor-pointer"
                                    : "bg-slate-100 text-slate-400 border border-slate-200/70 cursor-not-allowed"
                                )}
                              >
                                Write
                              </button>
                            )}
                            {canWriteBands && canRedeemBands && (
                              <span className="text-slate-300 text-xs select-none">|</span>
                            )}
                            {canRedeemBands && (
                              <button
                                type="button"
                                disabled={!slotCanRedeem}
                                title={
                                  !slot.written
                                    ? 'Reservation desk must pair NFC wristband first'
                                    : slot.redeemed
                                    ? 'Band already redeemed'
                                    : `Redeem ${slot.label}`
                                }
                                onClick={() =>
                                  slotCanRedeem &&
                                  setNfcRedeemTarget({
                                    slotIndex: slot.slotIndex,
                                    suffix: slot.suffix,
                                    uid: slot.uid,
                                  })
                                }
                                className={cn(
                                  "px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors",
                                  slotCanRedeem
                                    ? "bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer"
                                    : "bg-slate-100 text-slate-400 border border-slate-200/70 cursor-not-allowed"
                                )}
                              >
                                Redeem
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* 2. Booked Items & Schedule */}
                <div className="space-y-3">
                  <span className="text-xs font-semibold text-slate-700 block">
                    Booked Items ({uniqueBookedItems.length})
                  </span>
                  <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-4">
                    <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg overflow-hidden tabular-nums">
                      {uniqueBookedItems.map((bi, idx) => (
                        <div key={bi.id || idx} className="px-3.5 py-2.5 flex items-center justify-between text-xs bg-slate-50/40">
                          <div className="min-w-0 pr-3">
                            <span className="font-semibold text-slate-900 block truncate">
                              {bi.title}
                              {bi.packageName ? ` (${bi.packageName})` : ''}
                            </span>
                            <span className="text-xs text-slate-500 capitalize">
                              {bi.category} ·{' '}
                              {bi.childQty && bi.childQty > 0 ? (
                                <span className="normal-case">
                                  {bi.adultQty || 1} Adult × {formatPrice(bi.adultPrice ?? bi.unitPrice)} + {bi.childQty} Child × {formatPrice(bi.childPrice ?? 0)}
                                </span>
                              ) : (
                                <span className="normal-case">
                                  Qty {bi.quantity} × {formatPrice(bi.unitPrice)}
                                </span>
                              )}
                            </span>
                          </div>
                          <span className="font-semibold text-slate-900 shrink-0">
                            {formatPrice(bi.subtotal)}
                          </span>
                        </div>
                      ))}
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                      <div className="col-span-2 sm:col-span-1 space-y-1 min-w-0">
                        <label className="text-xs font-medium text-slate-500">Date</label>
                        <input
                          type="date"
                          disabled={!isAdmin}
                          value={booking.date}
                          onChange={e => setBooking({ ...booking, date: e.target.value })}
                          className="w-full min-w-0 max-w-full appearance-none block bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-2 text-xs font-medium text-slate-800"
                        />
                      </div>
                      <div className="col-span-2 sm:col-span-1 space-y-1 min-w-0">
                        <label className="text-xs font-medium text-slate-500">Time</label>
                        <input
                          type="text"
                          disabled={!isAdmin}
                          value={booking.time || ''}
                          onChange={e => setBooking({ ...booking, time: e.target.value })}
                          className="w-full min-w-0 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-2 text-xs font-medium text-slate-800"
                          placeholder="08:30"
                        />
                      </div>
                      <div className="col-span-1 space-y-1 min-w-0">
                        <label className="text-xs font-medium text-slate-500">Adults</label>
                        <input
                          type="number"
                          disabled={!isAdmin}
                          min={1}
                          value={booking.participants.adults}
                          onChange={e => handleParticipantsChange(Number(e.target.value), booking.participants.children)}
                          className="w-full min-w-0 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-2 text-xs font-medium text-slate-800"
                        />
                      </div>
                      <div className="col-span-1 space-y-1 min-w-0">
                        <label className="text-xs font-medium text-slate-500">Children</label>
                        <input
                          type="number"
                          disabled={!isAdmin}
                          min={0}
                          value={booking.participants.children}
                          onChange={e => handleParticipantsChange(booking.participants.adults, Number(e.target.value))}
                          className="w-full min-w-0 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-2 text-xs font-medium text-slate-800"
                        />
                      </div>
                    </div>

                    <div className="space-y-1">
                      <label className="text-xs font-medium text-slate-500">Pickup / Hotel Note</label>
                      <input
                        type="text"
                        disabled={!isAdmin}
                        value={booking.customerData.pickupAddress || ''}
                        onChange={e => setBooking({ ...booking, customerData: { ...booking.customerData, pickupAddress: e.target.value } })}
                        placeholder="Hotel name, room number, or meeting point..."
                        className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2 text-xs font-medium text-slate-800"
                      />
                    </div>
                  </div>
                </div>

                {/* 3. Guest & Contact Details */}
                <div className="space-y-3">
                  <span className="text-xs font-semibold text-slate-700 block">Guest Information</span>
                  <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <label className="text-xs font-medium text-slate-500">Full Name</label>
                        <input
                          type="text"
                          disabled={!isAdmin}
                          value={booking.customerData.fullName}
                          onChange={e => setBooking({ ...booking, customerData: { ...booking.customerData, fullName: e.target.value } })}
                          className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2 text-xs font-medium text-slate-800"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-xs font-medium text-slate-500">Country</label>
                        <select
                          disabled={!isAdmin}
                          value={booking.customerData.nationality || booking.customerData.country || ''}
                          onChange={e => setBooking({ ...booking, customerData: { ...booking.customerData, nationality: e.target.value, country: e.target.value } })}
                          className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2 text-xs font-medium text-slate-800 outline-none"
                        >
                          <option value="">(Select Country)</option>
                          {COUNTRIES.map(c => <option key={c} value={c}>{c}</option>)}
                        </select>
                      </div>
                      <div className="space-y-1">
                        <label className="text-xs font-medium text-slate-500">Phone / WhatsApp</label>
                        <input
                          type="tel"
                          disabled={!isAdmin}
                          value={booking.customerData.phone}
                          onChange={e => setBooking({ ...booking, customerData: { ...booking.customerData, phone: e.target.value } })}
                          className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2 text-xs font-medium text-slate-800"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-xs font-medium text-slate-500">Email Address</label>
                        <input
                          type="email"
                          disabled={!isAdmin}
                          value={booking.customerData.email}
                          onChange={e => setBooking({ ...booking, customerData: { ...booking.customerData, email: e.target.value } })}
                          className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2 text-xs font-medium text-slate-800"
                        />
                      </div>
                    </div>
                  </div>
                </div>

                {/* 4. Financial & Commission Summary */}
                <div className="space-y-3">
                  <span className="text-xs font-semibold text-slate-700 block">Financial & Commission Summary</span>
                  <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3 tabular-nums">
                    <div className="grid grid-cols-3 gap-2 bg-slate-50 p-3 rounded-lg border border-slate-200/80 text-xs">
                      <div>
                        <span className="text-slate-500 block">Gross Total</span>
                        <span className="font-bold text-slate-900 text-sm">{formatPrice(grossAmt)}</span>
                      </div>
                      <div>
                        <span className="text-slate-500 block">Commission {commPct > 0 ? `(${commPct}%)` : ''}</span>
                        <span className="font-semibold text-amber-700 text-sm">-{formatPrice(commAmt)}</span>
                      </div>
                      <div className="text-right">
                        <span className="text-slate-500 block">Net Settlement</span>
                        <span className="font-bold text-emerald-700 text-sm">{formatPrice(netAmt)}</span>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div className="space-y-1">
                        <label className="text-xs font-medium text-slate-500">Gross Amount</label>
                        <input
                          type="number"
                          disabled={!isAdmin}
                          value={booking.totalAmount}
                          onChange={e => {
                            const newGross = Number(e.target.value);
                            const pct = Number(booking.agentCommissionPercent || 0);
                            const newComm = pct > 0 ? Math.round((newGross * pct) / 100) : Number(booking.agentCommissionAmount || 0);
                            setBooking({
                              ...booking,
                              totalAmount: newGross,
                              agentCommissionAmount: newComm,
                              netAmount: Math.max(0, newGross - newComm),
                            });
                          }}
                          className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2 text-xs font-semibold text-slate-900"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-xs font-medium text-slate-500 flex items-center gap-1">
                          <span>Channel / Agent</span>
                          {Boolean(booking.agentId || booking.agentName) && !isWalkIn && (
                            <span
                              title="Agent referral is locked and cannot be changed or removed"
                              className="inline-flex items-center gap-0.5 text-[10px] font-semibold text-slate-700 bg-slate-200/80 px-1.5 py-0.5 rounded"
                            >
                              <LucideIcons.Lock className="h-2.5 w-2.5" />
                              Locked
                            </span>
                          )}
                        </label>
                        <p className="bg-slate-50 p-2 border border-slate-200 rounded-lg text-xs font-medium text-slate-700 truncate">
                          {channelLabel}
                          {booking.commissionTierName ? ` · ${booking.commissionTierName}` : ''}
                        </p>
                      </div>
                      <div className="space-y-1">
                        <label className="text-xs font-medium text-slate-500">Payment Method</label>
                        <p className="bg-slate-50 p-2 border border-slate-200 rounded-lg text-xs font-medium capitalize text-slate-700">
                          {booking.paymentMethod || 'manual'}
                          {booking.commissionType ? ` · ${booking.commissionType.replace(/_/g, ' ')}` : ''}
                        </p>
                      </div>
                    </div>
                  </div>
                </div>

                {/* 5. Internal Staff Notes */}
                <div className="space-y-3">
                  <span className="text-xs font-semibold text-slate-700 block">Staff Notes</span>
                  <div className="space-y-2 max-h-36 overflow-y-auto pr-1">
                    {booking.logs && booking.logs.length > 0 ? (
                      [...(booking.logs || [])].reverse().map((log: BookingLog, lIdx) => (
                        <div key={lIdx} className="bg-slate-50 border border-slate-200/80 rounded-lg p-2.5 text-xs text-slate-700">
                          <div className="flex justify-between text-xs text-slate-400 font-medium mb-1">
                            <span>{log.userName || 'Admin'}</span>
                            <span>{new Date(log.timestamp).toLocaleDateString()}</span>
                          </div>
                          <p className="text-slate-800">{log.message}</p>
                        </div>
                      ))
                    ) : (
                      <p className="text-xs text-slate-400 py-2">No internal notes recorded.</p>
                    )}
                  </div>

                  <div className="flex gap-2">
                    <input
                      type="text"
                      placeholder="Add a staff note..."
                      value={newNote}
                      onChange={e => setNewNote(e.target.value)}
                      className="flex-1 bg-white border border-slate-200 rounded-lg px-3 py-2 text-xs outline-none focus:border-primary"
                    />
                    <button
                      type="button"
                      onClick={handleAddInternalNote}
                      disabled={!newNote.trim() || loadingStates.addingNote}
                      className="px-3 py-2 bg-primary text-white rounded-lg text-xs font-semibold hover:bg-primary-hover transition-colors disabled:opacity-40 cursor-pointer"
                    >
                      Add Note
                    </button>
                  </div>
                </div>
              </form>
            </div>

            {/* Footer Actions */}
            <div className="px-4 sm:px-6 py-4 border-t border-slate-200 bg-slate-50 flex items-center justify-between gap-3 shrink-0">
              {isAdmin ? (
                <button
                  type="button"
                  onClick={() => handleDeleteBooking(booking.id)}
                  disabled={loadingStates.deletingBooking}
                  className="px-3 py-2 text-xs font-medium text-rose-600 hover:bg-rose-50 rounded-lg transition-colors flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                >
                  <LucideIcons.Trash2 className="h-3.5 w-3.5" />
                  <span>{allowDirectDelete ? 'Delete' : 'Request Delete'}</span>
                </button>
              ) : <div />}

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
                >
                  Close
                </button>
                {isAdmin && (
                  <button
                    form="global-booking-edit-form"
                    type="submit"
                    disabled={loadingStates.updatingBooking}
                    className="px-5 py-2 bg-primary text-white rounded-lg text-xs font-semibold hover:bg-primary-hover transition-colors disabled:opacity-50 flex items-center gap-1.5 cursor-pointer"
                  >
                    {loadingStates.updatingBooking ? (
                      <>
                        <LucideIcons.Loader2 className="h-3.5 w-3.5 animate-spin" />
                        <span>Saving...</span>
                      </>
                    ) : (
                      <span>Save Changes</span>
                    )}
                  </button>
                )}
              </div>
            </div>
          </motion.div>

          {/* Clean NFC Write Modal triggered directly from Booking Details */}
          {canWriteBands && nfcWriteSlot !== null && (
            <div
              className="fixed inset-0 z-[220] bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5 overflow-y-auto"
              onClick={() => setNfcWriteSlot(null)}
            >
              <div
                className="w-full max-w-xl bg-[#F4F6F8] rounded-[28px] p-4 sm:p-5 shadow-2xl max-h-[92vh] overflow-y-auto space-y-3"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="flex items-center justify-between px-1">
                  <h2 className="text-sm font-bold text-slate-900">Write NFC Bands</h2>
                  <button
                    type="button"
                    onClick={() => setNfcWriteSlot(null)}
                    className="h-8 w-8 rounded-full bg-white text-slate-500 hover:text-slate-900 flex items-center justify-center shadow-2xs cursor-pointer"
                  >
                    <LucideIcons.X className="h-4 w-4" />
                  </button>
                </div>
                <NfcWriteView
                  bookings={allBookingsForNfc}
                  wristbands={wristbands}
                  effectiveRole={resolvedRole}
                  initialBookingId={booking.id}
                  initialSlotIndex={nfcWriteSlot}
                  focusedBookingOnly
                  onClose={() => setNfcWriteSlot(null)}
                />
              </div>
            </div>
          )}

          {/* Clean NFC Redeem / Read Modal triggered directly from Booking Details */}
          {canRedeemBands && nfcRedeemTarget !== null && (
            <div
              className="fixed inset-0 z-[220] bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5 overflow-y-auto"
              onClick={() => setNfcRedeemTarget(null)}
            >
              <div
                className="w-full max-w-2xl bg-[#F4F6F8] rounded-[28px] p-4 sm:p-5 shadow-2xl max-h-[92vh] overflow-y-auto space-y-3"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="flex items-center justify-between px-1">
                  <div>
                    <h2 className="text-sm font-bold text-slate-900">
                      Redeem NFC Band · {booking.customerData.fullName}
                    </h2>
                    <p className="text-xs text-slate-500">
                      #{booking.id.slice(-6).toUpperCase()} · {booking.date}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setNfcRedeemTarget(null)}
                    className="h-8 w-8 rounded-full bg-white text-slate-500 hover:text-slate-900 flex items-center justify-center shadow-2xs cursor-pointer"
                  >
                    <LucideIcons.X className="h-4 w-4" />
                  </button>
                </div>
                <NfcReadView
                  bookings={allBookingsForNfc}
                  wristbands={wristbands}
                  effectiveRole={resolvedRole}
                  initialBookingId={booking.id}
                  initialSlotIndex={nfcRedeemTarget.slotIndex}
                  initialSuffix={nfcRedeemTarget.suffix}
                  initialUid={nfcRedeemTarget.uid}
                  onNavigateToWrite={
                    canWriteBands
                      ? () => {
                          const slot = nfcRedeemTarget.slotIndex;
                          setNfcRedeemTarget(null);
                          setNfcWriteSlot(slot);
                        }
                      : undefined
                  }
                />
              </div>
            </div>
          )}
        </div>
      )}
    </AnimatePresence>
  );
};

export default BookingDetailModal;
