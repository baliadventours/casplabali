import { useEffect, useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import * as LucideIcons from 'lucide-react';
import { cn, resolvePackagePricing } from '../../lib/utils';
import { Booking, Tour, BookingLog, ProductInclusionItem } from '../../types';
import { COUNTRIES } from '../../constants';
import {
  detectBookingBandItemMismatch,
  normalizeBookingSourceLabel,
  resolveCustomerIdFromBooking,
  syncBookingWristbandsFromBookedItems,
} from '../../plugins/PluginContext';
import {
  canCreateEditBooking,
  canDirectDelete,
  canProcessPayments,
  canRedeemBand,
  canWriteBand,
  normalizeRole,
  NormalizedRole,
} from '../../lib/rbac';
import NfcWriteView from './NfcWriteView';
import NfcReadView from './NfcReadView';
import { getBandWriteEligibility, getBookingNfcSummary, StoredWristbandDoc, useLiveNfcCatalog } from './nfcHubHelpers';
import { ItemDomainIcon } from './CategoryModuleHub';
import {
  buildBookingInvoiceSummary,
  ensureBookingInvoice,
  getPaymentStatusMeta,
  isInvoicePaymentMethod,
  isOtaSettlementPaymentMethod,
  markBookingInvoiceSent,
  PAYMENT_STATUS_OPTIONS,
  recordBookingInvoicePayment,
} from '../../lib/bookingPayment';
import { DEFAULT_ACCOUNTING_SETTINGS } from './EnterpriseAccounting/accountingSchema';

interface BookingDetailModalProps {
  isOpen: boolean;
  onClose: () => void;
  booking: Booking | null;
  setBooking: (booking: Booking | null) => void;
  originalBooking?: Booking | null;
  isEditingTrip: boolean;
  setIsEditingTrip: (val: boolean) => void;
  focusField?: 'date' | null;
  onClearFocusField?: () => void;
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
  originalBooking,
  isEditingTrip,
  setIsEditingTrip,
  focusField,
  onClearFocusField,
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
  onAssignGuide,
}: BookingDetailModalProps) => {
  const [nfcWriteSlot, setNfcWriteSlot] = useState<number | null>(null);
  const [nfcRedeemTarget, setNfcRedeemTarget] = useState<{
    slotIndex: number;
    suffix?: string;
    uid?: string;
  } | null>(null);
  const [isInvoicePreviewOpen, setIsInvoicePreviewOpen] = useState(false);
  const [isGeneratingInvoice, setIsGeneratingInvoice] = useState(false);
  const [isRecordingPayment, setIsRecordingPayment] = useState(false);
  const [showRecordPaymentForm, setShowRecordPaymentForm] = useState(false);
  const [paymentEntryAmount, setPaymentEntryAmount] = useState<string>('');
  const [paymentEntryMethod, setPaymentEntryMethod] = useState<string>('Bank Transfer (BCA)');
  const [paymentEntryRef, setPaymentEntryRef] = useState<string>('');
  const [invoiceActionNotice, setInvoiceActionNotice] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [isSyncingBands, setIsSyncingBands] = useState(false);
  const [bandSyncNotice, setBandSyncNotice] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const { products: catalogProducts } = useLiveNfcCatalog();
  const dateInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setShowRecordPaymentForm(false);
    setInvoiceActionNotice(null);
    setBandSyncNotice(null);
    setIsInvoicePreviewOpen(false);
    if (booking) {
      const invSummary = buildBookingInvoiceSummary(booking);
      setPaymentEntryAmount(String(invSummary.balanceDue || invSummary.billableTotal || 0));
      setPaymentEntryMethod(
        isOtaSettlementPaymentMethod(booking.paymentMethod) ||
          String(booking.bookingSource || '').toLowerCase().startsWith('ota')
          ? 'OTA Payout / Bank Transfer'
          : 'Bank Transfer (BCA)'
      );
      setPaymentEntryRef('');
    }
  }, [booking?.id, isOpen]);

  useEffect(() => {
    if (isOpen && isEditingTrip && focusField === 'date') {
      const timer = window.setTimeout(() => {
        dateInputRef.current?.focus();
        dateInputRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
        onClearFocusField?.();
      }, 180);
      return () => window.clearTimeout(timer);
    }
  }, [isOpen, isEditingTrip, focusField, onClearFocusField]);

  const bookingBands = useMemo(() => {
    if (!booking) return [];
    return wristbands.filter(
      (w) => w.bookingId === booking.id && w.status !== 'returned' && w.status !== 'lost'
    );
  }, [booking, wristbands]);

  const redeemableChecklist = useMemo(() => {
    if (!booking) return [];
    const itemsMap = new Map<
      string,
      {
        id: string;
        label: string;
        categoryLabel: string;
        categoryKey?: Parameters<typeof ItemDomainIcon>[0]['categoryKey'];
        iconKey?: string;
        reiconName?: string;
        customIconSvg?: string;
        redeemedCount: number;
        totalSlots: number;
      }
    >();

    const bookingTotalSlots = Math.max(
      1,
      Number(booking.participants?.adults || 0) + Number(booking.participants?.children || 0)
    );

    const addItemQty = (
      raw: ProductInclusionItem,
      qtyToAdd: number,
      fallbackCategory?: string
    ) => {
      const label = (raw.label || raw.title || raw.name || '').trim();
      if (!label) return;
      if (raw.redeemable === false) return;
      const key = label.toLowerCase();
      const safeQty = Math.max(1, Number(qtyToAdd || 1));
      const existing = itemsMap.get(key);
      if (existing) {
        existing.totalSlots += safeQty;
        if (!existing.iconKey && raw.iconKey) existing.iconKey = raw.iconKey;
        if (!existing.reiconName && raw.reiconName) existing.reiconName = raw.reiconName;
        if (!existing.customIconSvg && raw.customIconSvg) existing.customIconSvg = raw.customIconSvg;
        if (!existing.categoryKey && raw.categoryKey) existing.categoryKey = raw.categoryKey;
        return;
      }
      itemsMap.set(key, {
        id: raw.id || key,
        label,
        categoryLabel: raw.category || fallbackCategory || raw.categoryKey || 'Included',
        categoryKey: raw.categoryKey,
        iconKey: raw.iconKey,
        reiconName: raw.reiconName,
        customIconSvg: raw.customIconSvg,
        redeemedCount: 0,
        totalSlots: safeQty,
      });
    };

    if (Array.isArray(booking.bookedItems) && booking.bookedItems.length > 0) {
      for (const bi of booking.bookedItems) {
        const biQty = Math.max(1, Number(bi.quantity || 1));
        if (Array.isArray(bi.redeemableItems) && bi.redeemableItems.length > 0) {
          bi.redeemableItems.forEach((ri) => addItemQty(ri, biQty, bi.category));
        } else {
          const normBiTitle = (bi.title || '').trim().toLowerCase();
          const matchedCatalog = catalogProducts.find(
            (cp) =>
              cp.itemId === bi.itemId ||
              cp.id === bi.itemId ||
              cp.name.trim().toLowerCase() === normBiTitle
          );
          const matchedTour = tours.find(
            (t) =>
              t.id === bi.itemId ||
              t.title.trim().toLowerCase() === normBiTitle
          );
          const pkg =
            matchedTour?.packages?.find((p) => p.name === bi.packageName) ||
            matchedTour?.packages?.[0];
          const fromSource =
            matchedCatalog?.redeemableItems?.length
              ? matchedCatalog.redeemableItems
              : pkg?.redeemableItems?.length
              ? pkg.redeemableItems
              : matchedTour?.redeemableItems;

          if (Array.isArray(fromSource) && fromSource.length > 0) {
            fromSource.forEach((ri) => addItemQty(ri, biQty, bi.category));
          } else if (bi.title && bi.title.trim()) {
            const catLower = String(bi.category || '').toLowerCase();
            const inferredKey =
              catLower === 'meal'
                ? 'fnb'
                : catLower === 'activity'
                ? 'watersport'
                : catLower === 'tour'
                ? 'tour'
                : undefined;
            addItemQty(
              {
                id: `item-${bi.category}-${bi.itemId || normBiTitle}`,
                label: bi.title.trim(),
                redeemable: true,
                category: catLower === 'meal' ? 'Meal' : 'Activity',
                categoryKey: inferredKey as any,
              },
              biQty,
              bi.subtitle || bi.category
            );
          }
        }
      }
    }

    if (itemsMap.size === 0 && booking.tourId) {
      const matchedTour = tours.find((t) => t.id === booking.tourId);
      const pkg =
        matchedTour?.packages?.find((p) => p.name === booking.packageName) ||
        matchedTour?.packages?.[0];
      const fromTour = pkg?.redeemableItems?.length
        ? pkg.redeemableItems
        : matchedTour?.redeemableItems;
      if (Array.isArray(fromTour)) {
        fromTour.forEach((ri) => addItemQty(ri, bookingTotalSlots, 'Tour'));
      }
    }

    // Merge live entitlement status from issued wristbands
    bookingBands.forEach((wb) => {
      (wb.entitlements || []).forEach((ent) => {
        const label = (ent.name || '').trim();
        if (!label) return;
        const key = label.toLowerCase();
        const match =
          itemsMap.get(key) ||
          Array.from(itemsMap.values()).find((item) => item.id === ent.id);
        const isRedeemed = ent.active === false || ent.status === 'inactive';
        if (match) {
          if (isRedeemed) match.redeemedCount += 1;
        } else if ((ent as any).source === 'pos_addon' || itemsMap.size === 0) {
          const existingExtra = itemsMap.get(key);
          if (existingExtra) {
            existingExtra.totalSlots += 1;
            if (isRedeemed) existingExtra.redeemedCount += 1;
          } else {
            itemsMap.set(key, {
              id: ent.id || key,
              label,
              categoryLabel:
                (ent as any).source === 'pos_addon'
                  ? 'POS Add-On'
                  : ent.checkpointCategory || ent.category || 'Item',
              redeemedCount: isRedeemed ? 1 : 0,
              totalSlots: 1,
            });
          }
        }
      });
    });

    return Array.from(itemsMap.values());
  }, [booking, tours, catalogProducts, bookingBands]);

  const hasBandMismatch = useMemo(() => {
    if (!booking) return false;
    return detectBookingBandItemMismatch(booking, bookingBands, catalogProducts);
  }, [booking, bookingBands, catalogProducts]);

  const handleSyncBandItems = async () => {
    if (!booking || isSyncingBands) return;
    setIsSyncingBands(true);
    setBandSyncNotice(null);
    try {
      const { updatedCount } = await syncBookingWristbandsFromBookedItems(
        booking,
        bookingBands,
        catalogProducts
      );
      setBandSyncNotice({
        type: 'success',
        text: `Synced ${updatedCount} wristband${updatedCount === 1 ? '' : 's'} to match the booked items.`,
      });
    } catch (err: any) {
      setBandSyncNotice({
        type: 'error',
        text: err?.message || 'Failed to sync wristband items.',
      });
    } finally {
      setIsSyncingBands(false);
    }
  };

  if (!booking) return null;

  const resolvedRole: NormalizedRole = effectiveRole || normalizeRole(userRole);
  const canManageBooking = canCreateEditBooking(resolvedRole);
  const canWriteBands = canWriteBand(resolvedRole);
  const canRedeemBands = canRedeemBand(resolvedRole);
  const allowDirectDelete = canDirectDelete(resolvedRole);
  const isAdmin = canManageBooking;
  const customerId = booking.customerId || resolveCustomerIdFromBooking(booking);
  const nfcSummary = getBookingNfcSummary(booking, wristbands);
  const isCancelled = booking.status === 'cancelled';
  const writeWindow = getBandWriteEligibility(booking.date);
  const canWriteBooking =
    canWriteBands && !isCancelled && !nfcSummary.allWritten && writeWindow.allowed;
  const canRedeemBooking =
    canRedeemBands && !isCancelled && nfcSummary.slots.some((s) => s.written && !s.redeemed);
  const firstUnwrittenSlot = nfcSummary.slots.find((s) => !s.written) || nfcSummary.slots[0];
  const firstUnredeemedSlot =
    nfcSummary.slots.find((s) => s.written && !s.redeemed) || null;
  const allBookingsForNfc = bookings.some((b) => b.id === booking.id)
    ? bookings
    : [booking, ...bookings];

  const normSource = normalizeBookingSourceLabel(booking.bookingSource, booking.paymentMethod);
  const isWalkIn =
    booking.isWalkIn || normSource.includes('Walk-In') || normSource.includes('Offline');
  const agentLabel = isWalkIn
    ? 'Walk-In / POS'
    : booking.agentName
    ? booking.agentAgencyName
      ? `${booking.agentName} (${booking.agentAgencyName})`
      : booking.agentName
    : normSource;

  const totalPassengers =
    (booking.participants?.adults || 0) + (booking.participants?.children || 0);
  const grossAmt = Number(booking.totalAmount || 0);
  const commPct = Number(booking.agentCommissionPercent ?? 0);
  const commAmt = Number(booking.agentCommissionAmount ?? booking.merchantFee ?? 0);
  const netAmt = Number(
    booking.netAmount ?? booking.supplierEarnings ?? Math.max(0, grossAmt - commAmt)
  );

  const hasPartialRedeem = nfcSummary.slots.some((s) => s.redeemedCount > 0 && !s.redeemed);
  const overallStatusLabel = (() => {
    if (booking.status === 'cancelled') return 'Cancelled';
    if (booking.status === 'no_show') return 'No Show';
    if (booking.status === 'completed') return 'Completed';
    if (nfcSummary.written === 0) return 'Unwritten';
    if (nfcSummary.redeemed >= nfcSummary.required && nfcSummary.required > 0) return 'Redeemed';
    if (nfcSummary.redeemedAnyCount > 0 || hasPartialRedeem) return 'Partially Redeemed';
    return 'Written';
  })();

  const canManageInvoice = canProcessPayments(resolvedRole);
  const paymentStatusMeta = getPaymentStatusMeta(booking.paymentStatus);
  const paymentStatusLabel = paymentStatusMeta.label;
  const invoiceSummary = buildBookingInvoiceSummary(booking);
  const hasInvoiceContext = Boolean(
    booking.invoiceNumber ||
      booking.invoiceId ||
      isInvoicePaymentMethod(booking.paymentMethod) ||
      isOtaSettlementPaymentMethod(booking.paymentMethod) ||
      booking.paymentStatus === 'invoiced' ||
      booking.paymentStatus === 'partially_paid' ||
      booking.paymentStatus === 'pending_ota_payout'
  );

  const handleGenerateOrEnsureInvoice = async () => {
    setIsGeneratingInvoice(true);
    setInvoiceActionNotice(null);
    try {
      const res = await ensureBookingInvoice(booking, {
        postArJournal:
          booking.paymentStatus === 'invoiced' || booking.paymentStatus === 'pending_ota_payout',
      });
      setBooking({
        ...booking,
        invoiceId: res.invoiceId,
        invoiceNumber: res.invoiceNumber,
        invoiceDate: res.invoiceDate,
        invoiceDueDate: res.invoiceDueDate,
        invoiceStatus: booking.paymentStatus === 'paid' ? 'paid' : 'open',
      });
      setInvoiceActionNotice({
        type: 'success',
        text: `Invoice ${res.invoiceNumber} saved and linked to Accounting AR.`,
      });
    } catch (err: any) {
      setInvoiceActionNotice({
        type: 'error',
        text: err?.message || 'Unable to generate invoice.',
      });
    } finally {
      setIsGeneratingInvoice(false);
    }
  };

  const handleMarkSent = async () => {
    setIsGeneratingInvoice(true);
    setInvoiceActionNotice(null);
    try {
      const res = await markBookingInvoiceSent(booking);
      setBooking({
        ...booking,
        paymentStatus: 'invoiced',
        invoiceNumber: res.invoiceNumber,
        invoiceStatus: 'sent',
        invoiceSentAt: res.invoiceSentAt,
      });
      setInvoiceActionNotice({
        type: 'success',
        text: `Invoice ${res.invoiceNumber} marked Invoiced and posted to Accounts Receivable.`,
      });
    } catch (err: any) {
      setInvoiceActionNotice({
        type: 'error',
        text: err?.message || 'Unable to mark invoice sent.',
      });
    } finally {
      setIsGeneratingInvoice(false);
    }
  };

  const handleSubmitInvoicePayment = async () => {
    const amt = Math.max(0, Number(paymentEntryAmount) || 0);
    if (amt <= 0) {
      setInvoiceActionNotice({ type: 'error', text: 'Enter a positive payment amount.' });
      return;
    }
    setIsRecordingPayment(true);
    setInvoiceActionNotice(null);
    try {
      const res = await recordBookingInvoicePayment(booking, {
        amountIDR: amt,
        paymentMethod: paymentEntryMethod,
        reference: paymentEntryRef.trim() || undefined,
      });
      setBooking({
        ...booking,
        paymentStatus: res.nextPaymentStatus,
        paymentMethod: paymentEntryMethod,
        paidAmount: res.nextPaidAmount,
        invoiceNumber: res.invoiceNumber,
        invoiceStatus: res.nextPaymentStatus === 'paid' ? 'paid' : 'partial',
      });
      const nextRemaining = Math.max(0, invoiceSummary.billableTotal - res.nextPaidAmount);
      setPaymentEntryAmount(String(nextRemaining));
      setPaymentEntryRef('');
      setShowRecordPaymentForm(false);
      setInvoiceActionNotice({
        type: 'success',
        text: `Recorded ${formatPrice(amt)} (${res.receiptNumber}) · Status: ${getPaymentStatusMeta(res.nextPaymentStatus).label}.`,
      });
    } catch (err: any) {
      setInvoiceActionNotice({
        type: 'error',
        text: err?.message || 'Failed to record payment.',
      });
    } finally {
      setIsRecordingPayment(false);
    }
  };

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
          subtotal: Number(
            bi.subtotal || (isPax && cQty > 0 ? aQty * aPrice + cQty * cPrice : unit * qty)
          ),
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

        const isContractNetRate =
          booking.agentContractMode === 'net_rate' ||
          bi.packageName === 'Contract Net Rate' ||
          booking.packageName === 'Contract Net Rate';

        const resolved =
          pkg && !isContractNetRate
            ? resolvePackagePricing(
                pkg,
                nextTotalPax,
                bi.adultPrice ?? bi.unitPrice,
                nextAdults,
                nextChildren
              )
            : {
                adultPrice: Number(
                  bi.adultPrice ?? booking.pricingBreakdown?.adultRate ?? bi.unitPrice ?? 0
                ),
                childPrice: Number(
                  bi.childPrice ??
                    booking.pricingBreakdown?.childRate ??
                    bi.adultPrice ??
                    bi.unitPrice ??
                    0
                ),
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
    const nextComm =
      pct > 0 ? Math.round((nextGross * pct) / 100) : Number(booking.agentCommissionAmount || 0);
    const nextNet = Math.max(0, nextGross - nextComm);

    setBooking({
      ...booking,
      participants: { adults: nextAdults, children: nextChildren },
      nfcBandsRequired: nextTotalPax,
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

  const handleCancelEdit = () => {
    if (originalBooking && originalBooking.id === booking.id) {
      setBooking(originalBooking);
    }
    setIsEditingTrip(false);
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <div className="fixed inset-0 z-[190] flex items-center justify-end font-sans">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="absolute inset-0 bg-slate-950/40 backdrop-blur-xs"
          />

          <motion.div
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={{ type: 'spring', damping: 28, stiffness: 260 }}
            className="relative h-full w-full max-w-2xl bg-white shadow-2xl flex flex-col z-10 border-l border-slate-200"
          >
            {/* Header: Booking ID, Status, Guest Name & Edit Booking Button */}
            <div className="px-4 sm:px-6 py-4 border-b border-slate-200 bg-white sticky top-0 z-10 space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 tabular-nums">
                    <span className="font-mono font-bold text-slate-800">
                      #{booking.id.slice(-6).toUpperCase()}
                    </span>
                    <span>·</span>
                    <span>{customerId}</span>
                    <span>·</span>
                    <span className="font-semibold text-slate-900">{overallStatusLabel}</span>
                    <span>·</span>
                    <span className="font-medium text-slate-700">{paymentStatusLabel}</span>
                  </div>
                  <h2 className="text-lg font-bold text-slate-950 mt-0.5 truncate">
                    {booking.customerData?.fullName || 'Guest'}
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Close booking details"
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer shrink-0"
                >
                  <LucideIcons.X className="h-5 w-5" />
                </button>
              </div>

              {/* Action Bar: Edit Booking, Write NFC, Redeem, Print, WhatsApp */}
              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                {isAdmin && (
                  <button
                    type="button"
                    onClick={() => (isEditingTrip ? handleCancelEdit() : setIsEditingTrip(true))}
                    className={cn(
                      'px-3.5 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer',
                      isEditingTrip
                        ? 'bg-slate-900 text-white hover:bg-slate-800'
                        : 'border border-slate-300 bg-white text-slate-900 hover:bg-slate-50'
                    )}
                  >
                    <LucideIcons.Pencil className="h-3.5 w-3.5" />
                    <span>{isEditingTrip ? 'Cancel Edit' : 'Edit Booking'}</span>
                  </button>
                )}

                {canWriteBands && (
                  <button
                    type="button"
                    disabled={!canWriteBooking}
                    onClick={() => canWriteBooking && setNfcWriteSlot(firstUnwrittenSlot?.slotIndex || 1)}
                    className={cn(
                      'px-3.5 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-colors tabular-nums',
                      canWriteBooking
                        ? 'bg-[#0F766E] text-white hover:bg-[#115E59] cursor-pointer'
                        : 'bg-slate-100 text-slate-400 cursor-not-allowed'
                    )}
                  >
                    <LucideIcons.Radio className="h-3.5 w-3.5" />
                    <span>Write NFC ({nfcSummary.written}/{nfcSummary.required})</span>
                  </button>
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
                    className={cn(
                      'px-3.5 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-colors tabular-nums',
                      canRedeemBooking
                        ? 'bg-emerald-600 text-white hover:bg-emerald-700 cursor-pointer'
                        : 'bg-slate-100 text-slate-400 cursor-not-allowed'
                    )}
                  >
                    <LucideIcons.CheckCircle2 className="h-3.5 w-3.5" />
                    <span>Redeem ({nfcSummary.redeemed}/{nfcSummary.required})</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => handlePrintManifest(booking)}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <LucideIcons.Printer className="h-3.5 w-3.5 text-slate-500" />
                  <span>Print</span>
                </button>

                {booking.customerData.phone && (
                  <a
                    href={`https://wa.me/${booking.customerData.phone.replace(/[^0-9]/g, '')}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-emerald-50 hover:border-emerald-200 text-slate-700 hover:text-emerald-700 text-xs font-semibold flex items-center gap-1.5 transition-colors"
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
                {/* 1. Booking ID, Status & Dispatch */}
                <section className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                      Booking Status &amp; Dispatch
                    </h3>
                    <span className="text-xs font-mono text-slate-500">ID: {booking.id}</span>
                  </div>

                  {isEditingTrip && isAdmin ? (
                    <div className="bg-slate-50 p-4 rounded-xl border border-slate-200 grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div className="space-y-1">
                        <label className="text-xs font-medium text-slate-500">Booking Status</label>
                        <select
                          value={booking.status}
                          onChange={(e) => {
                            const nextStatus = e.target.value as any;
                            setBooking({ ...booking, status: nextStatus });
                            updateBookingStatus?.(booking.id, nextStatus);
                          }}
                          className="w-full bg-white border border-slate-200 rounded-lg px-2.5 py-2 text-xs font-semibold text-slate-800 outline-none focus:border-slate-900"
                        >
                          <option value="pending">Pending</option>
                          <option value="confirmed">Confirmed</option>
                          <option value="completed">Completed</option>
                          <option value="no_show">No Show</option>
                          <option value="cancelled">Cancelled</option>
                        </select>
                      </div>

                      <div className="space-y-1">
                        <label className="text-xs font-medium text-slate-500">Payment Status</label>
                        {canManageInvoice ? (
                          <select
                            value={booking.paymentStatus || 'pending'}
                            onChange={(e) =>
                              setBooking({ ...booking, paymentStatus: e.target.value as any })
                            }
                            className="w-full bg-white border border-slate-200 rounded-lg px-2.5 py-2 text-xs font-semibold text-slate-800 outline-none focus:border-slate-900"
                          >
                            {PAYMENT_STATUS_OPTIONS.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <div className="w-full bg-slate-100 border border-slate-200 rounded-lg px-2.5 py-2 text-xs font-semibold text-slate-600 flex items-center justify-between gap-2">
                            <span>{paymentStatusLabel}</span>
                            <span className="text-[10px] font-medium text-slate-400">Accounting only</span>
                          </div>
                        )}
                      </div>

                      <div className="space-y-1">
                        <label className="text-xs font-medium text-slate-500">Assigned Guide</label>
                        <div className="flex items-center justify-between bg-white border border-slate-200 rounded-lg px-2.5 py-2">
                          <span className="text-xs font-semibold text-slate-800 truncate">
                            {booking.assignedGuideName || 'Unassigned'}
                          </span>
                          {onAssignGuide && (
                            <button
                              type="button"
                              onClick={() => onAssignGuide(booking)}
                              className="text-xs font-bold text-[#0F766E] hover:underline ml-2 shrink-0 cursor-pointer"
                            >
                              {booking.assignedGuideId ? 'Change' : 'Assign'}
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs tabular-nums">
                      <div>
                        <span className="text-slate-500 block">Band Lifecycle</span>
                        <span className="font-bold text-slate-900 mt-0.5 block">
                          {overallStatusLabel}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500 block">Booking State</span>
                        <span className="font-bold text-slate-900 capitalize mt-0.5 block">
                          {booking.status.replace('_', ' ')}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500 block">Payment</span>
                        <span className="font-bold text-slate-900 mt-0.5 block">
                          {paymentStatusLabel}
                        </span>
                      </div>
                      <div className="min-w-0">
                        <span className="text-slate-500 block">Assigned Guide</span>
                        <div className="flex items-center justify-between gap-1 mt-0.5">
                          <span className="font-bold text-slate-900 truncate">
                            {booking.assignedGuideName || 'Unassigned'}
                          </span>
                          {isAdmin && onAssignGuide && (
                            <button
                              type="button"
                              onClick={() => onAssignGuide(booking)}
                              className="text-[11px] font-bold text-[#0F766E] hover:underline shrink-0 cursor-pointer"
                            >
                              {booking.assignedGuideId ? 'Change' : 'Assign'}
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  )}
                </section>

                {/* 2. Guest Details */}
                <section className="space-y-2.5">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                    Guest Details
                  </h3>
                  {isEditingTrip && isAdmin ? (
                    <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div className="space-y-1">
                          <label className="text-xs font-medium text-slate-500">Full Name</label>
                          <input
                            type="text"
                            value={booking.customerData?.fullName || ''}
                            onChange={(e) =>
                              setBooking({
                                ...booking,
                                customerData: { ...(booking.customerData || {} as any), fullName: e.target.value },
                              })
                            }
                            className="w-full bg-white border border-slate-200 focus:border-slate-900 rounded-lg p-2 text-xs font-medium text-slate-900 outline-none"
                          />
                        </div>
                        <div className="space-y-1">
                          <label className="text-xs font-medium text-slate-500">Country</label>
                          <select
                            value={
                              booking.customerData?.nationality || booking.customerData?.country || ''
                            }
                            onChange={(e) =>
                              setBooking({
                                ...booking,
                                customerData: {
                                  ...(booking.customerData || {} as any),
                                  nationality: e.target.value,
                                  country: e.target.value,
                                },
                              })
                            }
                            className="w-full bg-white border border-slate-200 focus:border-slate-900 rounded-lg p-2 text-xs font-medium text-slate-900 outline-none"
                          >
                            <option value="">(Select Country)</option>
                            {COUNTRIES.map((c) => (
                              <option key={c} value={c}>
                                {c}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div className="space-y-1">
                          <label className="text-xs font-medium text-slate-500">
                            Phone / WhatsApp
                          </label>
                          <input
                            type="tel"
                            value={booking.customerData?.phone || ''}
                            onChange={(e) =>
                              setBooking({
                                ...booking,
                                customerData: { ...(booking.customerData || {} as any), phone: e.target.value },
                              })
                            }
                            className="w-full bg-white border border-slate-200 focus:border-slate-900 rounded-lg p-2 text-xs font-medium text-slate-900 outline-none"
                          />
                        </div>
                        <div className="space-y-1">
                          <label className="text-xs font-medium text-slate-500">Email Address</label>
                          <input
                            type="email"
                            value={booking.customerData?.email || ''}
                            onChange={(e) =>
                              setBooking({
                                ...booking,
                                customerData: { ...(booking.customerData || {} as any), email: e.target.value },
                              })
                            }
                            className="w-full bg-white border border-slate-200 focus:border-slate-900 rounded-lg p-2 text-xs font-medium text-slate-900 outline-none"
                          />
                        </div>
                      </div>
                      <div className="space-y-2">
                        <div className="flex items-center justify-between gap-3">
                          <label className="text-xs font-medium text-slate-500">
                            Pick up
                          </label>
                          <div className="inline-flex items-center bg-slate-100 p-0.5 rounded-lg border border-slate-200">
                            {[
                              { val: false, label: 'No' },
                              { val: true, label: 'Yes' },
                            ].map((opt) => {
                              const currentYes =
                                typeof booking.customerData?.needsPickup === 'boolean'
                                  ? booking.customerData.needsPickup
                                  : Boolean(
                                      booking.customerData?.pickupAddress &&
                                        !/meet at pier|no pickup|none|n\/a/i.test(
                                          booking.customerData.pickupAddress
                                        )
                                    );
                              return (
                                <button
                                  key={String(opt.val)}
                                  type="button"
                                  onClick={() =>
                                    setBooking({
                                      ...booking,
                                      customerData: {
                                        ...(booking.customerData || {} as any),
                                        needsPickup: opt.val,
                                        pickupAddress: opt.val
                                          ? booking.customerData?.pickupAddress &&
                                            !/meet at pier/i.test(booking.customerData.pickupAddress)
                                            ? booking.customerData.pickupAddress
                                            : ''
                                          : 'Meet at Pier / Beach Club',
                                      },
                                    })
                                  }
                                  className={cn(
                                    'px-3 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer',
                                    currentYes === opt.val
                                      ? opt.val
                                        ? 'bg-[#0F766E] text-white'
                                        : 'bg-white text-slate-900 shadow-2xs'
                                      : 'text-slate-600 hover:text-slate-900'
                                  )}
                                >
                                  {opt.label}
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        {(typeof booking.customerData?.needsPickup === 'boolean'
                          ? booking.customerData.needsPickup
                          : Boolean(
                              booking.customerData?.pickupAddress &&
                                !/meet at pier|no pickup|none|n\/a/i.test(
                                  booking.customerData.pickupAddress
                                )
                            )) && (
                          <div className="space-y-1">
                            <label className="text-xs font-medium text-slate-500">
                              Pick up address
                            </label>
                            <input
                              type="text"
                              value={booking.customerData?.pickupAddress || ''}
                              onChange={(e) =>
                                setBooking({
                                  ...booking,
                                  customerData: {
                                    ...(booking.customerData || {} as any),
                                    needsPickup: true,
                                    pickupAddress: e.target.value,
                                  },
                                })
                              }
                              placeholder="Hotel name, villa, or Bali pick up address..."
                              className="w-full bg-white border border-slate-200 focus:border-slate-900 rounded-lg p-2 text-xs font-medium text-slate-900 outline-none"
                            />
                          </div>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="bg-white border border-slate-200 rounded-xl p-4 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                      <div>
                        <span className="text-slate-500 block">Guest Name</span>
                        <span className="font-semibold text-slate-900 mt-0.5 block">
                          {booking.customerData?.fullName || 'Guest'}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500 block">Country</span>
                        <span className="font-semibold text-slate-900 mt-0.5 block">
                          {booking.customerData?.nationality ||
                            booking.customerData?.country ||
                            'Not provided'}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500 block">Phone / WhatsApp</span>
                        <span className="font-semibold text-slate-900 mt-0.5 block tabular-nums">
                          {booking.customerData?.phone || 'Not provided'}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500 block">Email</span>
                        <span className="font-semibold text-slate-900 mt-0.5 block break-all">
                          {booking.customerData?.email || 'Not provided'}
                        </span>
                      </div>
                      {(() => {
                        const hasPickup =
                          typeof booking.customerData?.needsPickup === 'boolean'
                            ? booking.customerData.needsPickup
                            : Boolean(
                                booking.customerData?.pickupAddress &&
                                  !/meet at pier|no pickup|none|n\/a/i.test(
                                    booking.customerData.pickupAddress
                                  )
                              );
                        return (
                          <div className="sm:col-span-2 pt-2 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-3 gap-3">
                            <div>
                              <span className="text-slate-500 block">Pick up</span>
                              <span
                                className={cn(
                                  'font-semibold mt-0.5 block',
                                  hasPickup ? 'text-[#0F766E]' : 'text-slate-600'
                                )}
                              >
                                {hasPickup ? 'Yes' : 'No (Self-Arrival)'}
                              </span>
                            </div>
                            <div className="sm:col-span-2">
                              <span className="text-slate-500 block">Pick up address</span>
                              <span className="font-semibold text-slate-900 mt-0.5 block">
                                {booking.customerData.pickupAddress || 'Meet at Pier / Beach Club'}
                              </span>
                            </div>
                          </div>
                        );
                      })()}
                    </div>
                  )}
                </section>

                {/* 3. Trip Booked & Reschedule */}
                <section className="space-y-2.5">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                    Trip Booked ({uniqueBookedItems.length})
                  </h3>
                  <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-4">
                    <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg overflow-hidden tabular-nums">
                      {uniqueBookedItems.map((bi, idx) => (
                        <div
                          key={bi.id || idx}
                          className="px-3.5 py-2.5 flex items-center justify-between text-xs bg-slate-50/40"
                        >
                          <div className="min-w-0 pr-3">
                            <span className="font-semibold text-slate-900 block truncate">
                              {bi.title}
                              {bi.packageName ? ` (${bi.packageName})` : ''}
                            </span>
                            <span className="text-xs text-slate-500 capitalize">
                              {bi.category} ·{' '}
                              {bi.childQty && bi.childQty > 0 ? (
                                <span className="normal-case">
                                  {bi.adultQty || 1} Adult × {formatPrice(bi.adultPrice ?? bi.unitPrice)} +{' '}
                                  {bi.childQty} Child × {formatPrice(bi.childPrice ?? 0)}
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

                    {isEditingTrip && isAdmin ? (
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                        <div className="col-span-2 sm:col-span-1 space-y-1 min-w-0">
                          <label className="text-xs font-medium text-slate-500">
                            Trip Date (Reschedule)
                          </label>
                          <input
                            ref={dateInputRef}
                            type="date"
                            value={booking.date}
                            onChange={(e) => setBooking({ ...booking, date: e.target.value })}
                            className="w-full min-w-0 max-w-full appearance-none block bg-white border border-slate-300 focus:border-slate-900 rounded-lg px-2.5 py-2 text-xs font-semibold text-slate-900 outline-none"
                          />
                        </div>
                        <div className="col-span-2 sm:col-span-1 space-y-1 min-w-0">
                          <label className="text-xs font-medium text-slate-500">Time</label>
                          <input
                            type="text"
                            value={booking.time || booking.timeSlot || ''}
                            onChange={(e) =>
                              setBooking({
                                ...booking,
                                time: e.target.value,
                                timeSlot: e.target.value,
                              })
                            }
                            className="w-full min-w-0 bg-white border border-slate-200 focus:border-slate-900 rounded-lg px-2.5 py-2 text-xs font-medium text-slate-900 outline-none"
                            placeholder="08:30"
                          />
                        </div>
                        <div className="col-span-1 space-y-1 min-w-0">
                          <label className="text-xs font-medium text-slate-500">Adults</label>
                          <input
                            type="number"
                            min={1}
                            value={booking.participants.adults}
                            onChange={(e) =>
                              handleParticipantsChange(
                                Number(e.target.value),
                                booking.participants.children
                              )
                            }
                            className="w-full min-w-0 bg-white border border-slate-200 focus:border-slate-900 rounded-lg px-2.5 py-2 text-xs font-medium text-slate-900 outline-none"
                          />
                        </div>
                        <div className="col-span-1 space-y-1 min-w-0">
                          <label className="text-xs font-medium text-slate-500">Children</label>
                          <input
                            type="number"
                            min={0}
                            value={booking.participants.children}
                            onChange={(e) =>
                              handleParticipantsChange(
                                booking.participants.adults,
                                Number(e.target.value)
                              )
                            }
                            className="w-full min-w-0 bg-white border border-slate-200 focus:border-slate-900 rounded-lg px-2.5 py-2 text-xs font-medium text-slate-900 outline-none"
                          />
                        </div>
                      </div>
                    ) : (
                      <div className="grid grid-cols-3 gap-3 text-xs tabular-nums">
                        <div>
                          <span className="text-slate-500 block">Trip Date</span>
                          <span className="font-semibold text-slate-900 mt-0.5 block">
                            {booking.date || 'Unscheduled'}
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-500 block">Departure Time</span>
                          <span className="font-semibold text-slate-900 mt-0.5 block">
                            {booking.time || booking.timeSlot || 'Standard'}
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-500 block">Participants</span>
                          <span className="font-semibold text-slate-900 mt-0.5 block">
                            {booking.participants?.adults || 0} Adults
                            {(booking.participants?.children || 0) > 0
                              ? `, ${booking.participants.children} Children`
                              : ''}{' '}
                            ({totalPassengers} Pax)
                          </span>
                        </div>
                      </div>
                    )}
                  </div>
                </section>

                {/* 4. Redeemable Items */}
                <section className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                      Redeemable Items ({redeemableChecklist.length})
                    </h3>
                  </div>

                  {redeemableChecklist.length > 0 ? (
                    <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100 overflow-hidden tabular-nums">
                      {redeemableChecklist.map((item) => {
                        const isFullyRedeemed =
                          item.totalSlots > 0 && item.redeemedCount >= item.totalSlots;
                        const isPartial =
                          item.redeemedCount > 0 && item.redeemedCount < item.totalSlots;
                        return (
                          <div
                            key={item.id}
                            className="px-3.5 py-2.5 flex items-center justify-between gap-3"
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <div className="h-8 w-8 rounded-lg bg-slate-100 text-slate-700 flex items-center justify-center shrink-0">
                                <ItemDomainIcon
                                  iconKey={item.iconKey}
                                  reiconName={item.reiconName}
                                  customIconSvg={item.customIconSvg}
                                  label={item.label}
                                  categoryKey={item.categoryKey}
                                  className="h-4 w-4"
                                />
                              </div>
                              <div className="min-w-0">
                                <div className="text-xs font-semibold text-slate-900 truncate">
                                  {item.label}
                                </div>
                                <div className="text-[11px] text-slate-500 capitalize">
                                  {item.categoryLabel}
                                </div>
                              </div>
                            </div>
                            <span
                              className={cn(
                                'text-xs font-semibold shrink-0',
                                isFullyRedeemed
                                  ? 'text-emerald-700'
                                  : isPartial
                                  ? 'text-amber-700'
                                  : 'text-slate-600'
                              )}
                            >
                              {isFullyRedeemed
                                ? `${item.redeemedCount}/${item.totalSlots} Redeemed`
                                : isPartial
                                ? `${item.redeemedCount}/${item.totalSlots} Redeemed`
                                : nfcSummary.written > 0
                                ? `0/${item.totalSlots} Ready`
                                : `${item.totalSlots} Awaiting Band`}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="bg-slate-50 border border-slate-200 rounded-xl px-4 py-3 text-xs text-slate-500">
                      No per-counter redeemable sub-items configured for this booking.
                    </div>
                  )}
                </section>

                {/* 5. NFC Band & Write NFC */}
                <section className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 tabular-nums">
                      NFC Band ({nfcSummary.written}/{nfcSummary.required} written ·{' '}
                      {nfcSummary.redeemed}/{nfcSummary.required} redeemed)
                    </h3>
                    <div className="inline-flex items-center gap-2">
                      {canWriteBands && !isCancelled && bookingBands.length > 0 && (
                        <button
                          type="button"
                          disabled={isSyncingBands}
                          onClick={handleSyncBandItems}
                          className={cn(
                            'px-2.5 py-1 rounded-lg text-[11px] font-bold inline-flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-50',
                            hasBandMismatch
                              ? 'bg-amber-600 hover:bg-amber-700 text-white'
                              : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
                          )}
                        >
                          <LucideIcons.RefreshCw
                            className={cn('h-3 w-3', isSyncingBands && 'animate-spin')}
                          />
                          <span>{isSyncingBands ? 'Syncing...' : 'Sync Band Items'}</span>
                        </button>
                      )}
                      {canWriteBooking && (
                        <button
                          type="button"
                          onClick={() => setNfcWriteSlot(firstUnwrittenSlot?.slotIndex || 1)}
                          className="text-xs font-bold text-[#0F766E] hover:underline cursor-pointer"
                        >
                          + Write NFC
                        </button>
                      )}
                    </div>
                  </div>

                  {hasBandMismatch && (
                    <div className="rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-2.5 flex items-center justify-between gap-3">
                      <div className="text-xs text-amber-900">
                        <span className="font-bold">Band items out of sync.</span> Written wristbands
                        do not match this booking&apos;s per-guest items yet. Click{' '}
                        <span className="font-bold">Sync Band Items</span> to align them.
                      </div>
                    </div>
                  )}

                  {bandSyncNotice && (
                    <div
                      className={cn(
                        'rounded-xl border px-3.5 py-2 text-xs font-medium',
                        bandSyncNotice.type === 'success'
                          ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                          : 'bg-rose-50 border-rose-200 text-rose-800'
                      )}
                    >
                      {bandSyncNotice.text}
                    </div>
                  )}

                  {canWriteBands && !isCancelled && !nfcSummary.allWritten && !writeWindow.allowed && (
                    <div className="rounded-xl bg-slate-50 border border-slate-200 px-3.5 py-2.5 flex items-center gap-2 text-xs text-slate-600">
                      <LucideIcons.Lock className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                      <span>
                        {writeWindow.reason || 'Only Today and Tomorrow bookings can be written today.'}
                      </span>
                    </div>
                  )}

                  <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100 overflow-hidden tabular-nums">
                    {nfcSummary.slots.map((slot) => {
                      const slotCanWrite =
                        canWriteBands && !isCancelled && !slot.written && writeWindow.allowed;
                      const slotCanRedeem =
                        canRedeemBands && !isCancelled && slot.written && !slot.redeemed;
                      return (
                        <div
                          key={slot.bandBookingId}
                          className="px-3.5 py-2.5 flex items-center justify-between gap-3"
                        >
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                              <span className="text-xs font-semibold text-slate-900">
                                {slot.label}
                              </span>
                              <span className="text-[11px] font-mono text-slate-500">
                                {slot.bandCode}
                              </span>
                              {slot.assignedItemTitle && (
                                <span className="text-[11px] font-semibold text-[#0F766E] truncate max-w-[220px]">
                                  · {slot.assignedItemTitle}
                                </span>
                              )}
                              {slot.pointsBalance > 0 && (
                                <span className="text-[11px] font-semibold text-slate-700">
                                  · {slot.pointsBalance.toLocaleString()} pts
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-slate-500 mt-0.5 truncate">
                              {slot.written
                                ? `Written${slot.uid ? ` · UID ${slot.uid}` : ''}`
                                : 'Not written yet'}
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
                                  'px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors',
                                  slotCanWrite
                                    ? 'bg-[#0F766E] hover:bg-[#115E59] text-white cursor-pointer'
                                    : 'bg-slate-100 text-slate-400 cursor-not-allowed'
                                )}
                              >
                                Write NFC
                              </button>
                            )}
                            {canRedeemBands && (
                              <button
                                type="button"
                                disabled={!slotCanRedeem}
                                onClick={() =>
                                  slotCanRedeem &&
                                  setNfcRedeemTarget({
                                    slotIndex: slot.slotIndex,
                                    suffix: slot.suffix,
                                    uid: slot.uid,
                                  })
                                }
                                className={cn(
                                  'px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors',
                                  slotCanRedeem
                                    ? 'bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer'
                                    : 'bg-slate-100 text-slate-400 cursor-not-allowed'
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
                </section>

                {/* 6. Agent Info, Amount & Commission */}
                <section className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                      Agent Info, Amount &amp; Commission
                    </h3>
                    {booking.agentContractMode && (
                      <span className="px-2 py-0.5 rounded-[6px] border border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-700">
                        {booking.agentContractMode === 'net_rate'
                          ? 'Contract: Net Rate (0% Comm)'
                          : 'Contract: Published − Comm'}
                      </span>
                    )}
                  </div>
                  <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-4 tabular-nums">
                    <div className="grid grid-cols-3 gap-2 bg-slate-50 p-3 rounded-lg border border-slate-200/80 text-xs">
                      <div>
                        <span className="text-slate-500 block">
                          {booking.agentContractMode === 'net_rate' ? 'Net Rate Total' : 'Published Amount'}
                        </span>
                        <span className="font-bold text-slate-950 text-sm">
                          {formatPrice(grossAmt)}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500 block">
                          Commission {commPct > 0 ? `(${commPct}%)` : ''}
                        </span>
                        <span className="font-semibold text-amber-700 text-sm">
                          {booking.agentContractMode === 'net_rate' || commAmt <= 0
                            ? 'Rp 0 (None)'
                            : `-${formatPrice(commAmt)}`}
                        </span>
                      </div>
                      <div className="text-right">
                        <span className="text-slate-500 block">Invoice / Net Due</span>
                        <span className="font-bold text-emerald-700 text-sm">
                          {formatPrice(netAmt)}
                        </span>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                      <div>
                        <span className="text-slate-500 font-medium block mb-1">
                          Agent / Channel
                        </span>
                        <p className="font-semibold text-slate-900 truncate">
                          {agentLabel}
                          {booking.commissionTierName ? ` · ${booking.commissionTierName}` : ''}
                        </p>
                      </div>

                      <div>
                        <span className="text-slate-500 font-medium block mb-1">
                          Payment Method
                        </span>
                        {isEditingTrip && isAdmin ? (
                          <select
                            value={booking.paymentMethod || 'Invoiced (Credit)'}
                            onChange={(e) =>
                              setBooking({ ...booking, paymentMethod: e.target.value })
                            }
                            className="w-full bg-white border border-slate-200 focus:border-slate-900 rounded-lg p-2 text-xs font-semibold text-slate-900 outline-none"
                          >
                            <option value="Cash">Cash</option>
                            <option value="QRIS / E-Wallet">QRIS / E-Wallet</option>
                            <option value="Credit / Debit Card">Credit / Debit Card</option>
                            <option value="Bank Transfer (BCA)">Bank Transfer (BCA)</option>
                            <option value="Invoiced (Credit)">Invoiced (Credit)</option>
                            <option value="OTA Settlement">OTA Settlement</option>
                            <option value="OTA Payout / Bank Transfer">OTA Payout / Bank Transfer</option>
                            {booking.paymentMethod &&
                              ![
                                'Cash',
                                'QRIS / E-Wallet',
                                'Credit / Debit Card',
                                'Bank Transfer (BCA)',
                                'Invoiced (Credit)',
                                'OTA Settlement',
                                'OTA Payout / Bank Transfer',
                              ].includes(booking.paymentMethod) && (
                                <option value={booking.paymentMethod}>
                                  {booking.paymentMethod}
                                </option>
                              )}
                          </select>
                        ) : (
                          <p className="font-semibold text-slate-900">
                            {booking.paymentMethod || 'manual'}
                            {booking.commissionType
                              ? ` · ${booking.commissionType.replace(/_/g, ' ')}`
                              : ''}
                          </p>
                        )}
                      </div>

                      {isEditingTrip && isAdmin ? (
                        <div className="space-y-1">
                          <label className="text-xs font-medium text-slate-500">
                            Gross Amount (IDR)
                          </label>
                          <input
                            type="number"
                            value={booking.totalAmount}
                            onChange={(e) => {
                              const newGross = Number(e.target.value);
                              const isNetMode = booking.agentContractMode === 'net_rate';
                              const pct = Number(booking.agentCommissionPercent || 0);
                              const newComm = isNetMode
                                ? 0
                                : pct > 0
                                ? Math.round((newGross * pct) / 100)
                                : Number(booking.agentCommissionAmount || 0);
                              setBooking({
                                ...booking,
                                totalAmount: newGross,
                                agentCommissionAmount: newComm,
                                netAmount: Math.max(0, newGross - newComm),
                              });
                            }}
                            className="w-full bg-white border border-slate-200 focus:border-slate-900 rounded-lg p-2 text-xs font-semibold text-slate-900 outline-none"
                          />
                        </div>
                      ) : (
                        <div>
                          <span className="text-slate-500 font-medium block mb-1">
                            Commission Status
                          </span>
                          <p className="font-semibold text-slate-900 capitalize">
                            {booking.agentCommissionStatus || (commAmt > 0 ? 'pending' : 'none')}
                          </p>
                        </div>
                      )}
                    </div>
                  </div>
                </section>

                {/* 6b. Invoice & Payment Settlement (Auto-generated for Invoice bookings & AR workflow) */}
                <section className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                      Invoice &amp; Payment Settlement
                    </h3>
                    <span
                      className={cn(
                        'px-2.5 py-0.5 rounded-[6px] border text-[11px] font-semibold',
                        paymentStatusMeta.badgeClass
                      )}
                    >
                      {paymentStatusMeta.label}
                    </span>
                  </div>

                  <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3.5 tabular-nums">
                    {invoiceActionNotice && (
                      <div
                        className={cn(
                          'rounded-lg px-3 py-2 text-xs font-medium border flex items-center justify-between gap-2',
                          invoiceActionNotice.type === 'success'
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                            : 'bg-rose-50 border-rose-200 text-rose-800'
                        )}
                      >
                        <span>{invoiceActionNotice.text}</span>
                        <button
                          type="button"
                          onClick={() => setInvoiceActionNotice(null)}
                          className="text-xs font-bold cursor-pointer"
                        >
                          ×
                        </button>
                      </div>
                    )}

                    {hasInvoiceContext ? (
                      <>
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="space-y-0.5">
                            <div className="flex items-center gap-2">
                              <span className="font-mono text-sm font-bold text-[#0F766E]">
                                {invoiceSummary.invoiceNumber}
                              </span>
                              <span className="text-xs text-slate-400">·</span>
                              <span className="text-xs font-semibold text-slate-700">
                                Bill To: {invoiceSummary.partyName}
                              </span>
                            </div>
                            <p className="text-xs text-slate-500">
                              Issued {invoiceSummary.invoiceDate} · Due {invoiceSummary.invoiceDueDate}
                            </p>
                            <p className="text-[11px] font-medium text-slate-500">
                              {paymentStatusMeta.accountingImpact}
                            </p>
                          </div>

                          <div className="text-right">
                            <span className="text-[11px] text-slate-500 block">Balance Due</span>
                            <span className="text-base font-bold text-slate-950">
                              {formatPrice(invoiceSummary.balanceDue)}
                            </span>
                            {invoiceSummary.paidAmount > 0 && (
                              <span className="text-[11px] font-medium text-emerald-700 block">
                                Paid: {formatPrice(invoiceSummary.paidAmount)} /{' '}
                                {formatPrice(invoiceSummary.billableTotal)}
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100">
                          <button
                            type="button"
                            onClick={() => setIsInvoicePreviewOpen(true)}
                            className="h-8 px-3 rounded-[6px] border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <LucideIcons.FileText className="h-3.5 w-3.5 text-[#0F766E]" />
                            <span>View / Print Invoice</span>
                          </button>

                          {canManageInvoice && booking.paymentStatus === 'pending' && (
                            <button
                              type="button"
                              disabled={isGeneratingInvoice}
                              onClick={handleMarkSent}
                              className="h-8 px-3 rounded-[6px] border border-blue-200 bg-blue-50 hover:bg-blue-100 text-xs font-semibold text-blue-800 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                            >
                              <LucideIcons.Send className="h-3.5 w-3.5" />
                              <span>Mark Invoice Sent</span>
                            </button>
                          )}

                          {canManageInvoice &&
                            booking.paymentStatus !== 'paid' &&
                            invoiceSummary.balanceDue > 0 && (
                              <button
                                type="button"
                                onClick={() => setShowRecordPaymentForm((v) => !v)}
                                className="h-8 px-3 rounded-[6px] bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                              >
                                <LucideIcons.Banknote className="h-3.5 w-3.5" />
                                <span>Record Payment</span>
                              </button>
                            )}
                        </div>
                      </>
                    ) : (
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="space-y-0.5">
                          <p className="text-xs font-semibold text-slate-800">
                            {booking.paymentMethod || 'Direct Payment'} · {paymentStatusMeta.label}
                          </p>
                          <p className="text-[11px] text-slate-500">
                            {paymentStatusMeta.accountingImpact}
                          </p>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setIsInvoicePreviewOpen(true)}
                            className="h-8 px-3 rounded-[6px] border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <LucideIcons.FileText className="h-3.5 w-3.5 text-slate-600" />
                            <span>Receipt / Invoice</span>
                          </button>
                          {canManageInvoice && (
                            <button
                              type="button"
                              disabled={isGeneratingInvoice}
                              onClick={handleGenerateOrEnsureInvoice}
                              className="h-8 px-3 rounded-[6px] bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                            >
                              <LucideIcons.Plus className="h-3.5 w-3.5" />
                              <span>{isGeneratingInvoice ? 'Generating...' : 'Generate Invoice'}</span>
                            </button>
                          )}
                        </div>
                      </div>
                    )}

                    {/* Inline Partial / Full Bank Transfer Settlement Form */}
                    {canManageInvoice && showRecordPaymentForm && (
                      <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-2.5">
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                          <div className="space-y-1">
                            <label className="text-[11px] font-semibold text-slate-600 block">
                              Amount Received (IDR)
                            </label>
                            <input
                              type="number"
                              min={1}
                              value={paymentEntryAmount}
                              onChange={(e) => setPaymentEntryAmount(e.target.value)}
                              className="w-full h-9 bg-white border border-slate-200 rounded-[6px] px-2.5 text-xs font-bold text-slate-900 outline-none focus:border-[#0F766E]"
                            />
                          </div>
                          <div className="space-y-1">
                            <label className="text-[11px] font-semibold text-slate-600 block">
                              Payment Method
                            </label>
                            <select
                              value={paymentEntryMethod}
                              onChange={(e) => setPaymentEntryMethod(e.target.value)}
                              className="w-full h-9 bg-white border border-slate-200 rounded-[6px] px-2 text-xs font-semibold text-slate-900 outline-none focus:border-[#0F766E]"
                            >
                              <option value="Bank Transfer (BCA)">Bank Transfer</option>
                              <option value="OTA Payout / Bank Transfer">OTA Payout / Bank Transfer</option>
                              <option value="Cash">Cash</option>
                              <option value="QRIS / E-Wallet">QRIS / E-Wallet</option>
                              <option value="Credit / Debit Card">Credit / Debit Card</option>
                            </select>
                          </div>
                          <div className="space-y-1">
                            <label className="text-[11px] font-semibold text-slate-600 block">
                              Bank / Batch Ref (Optional)
                            </label>
                            <input
                              type="text"
                              placeholder="e.g. BCA-TRF-1213"
                              value={paymentEntryRef}
                              onChange={(e) => setPaymentEntryRef(e.target.value)}
                              className="w-full h-9 bg-white border border-slate-200 rounded-[6px] px-2.5 text-xs text-slate-900 outline-none focus:border-[#0F766E]"
                            />
                          </div>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] text-slate-500">
                            {(Number(paymentEntryAmount) || 0) > 0 &&
                            (Number(paymentEntryAmount) || 0) < invoiceSummary.balanceDue
                              ? 'Will mark as Partially Paid and keep remainder in AR.'
                              : 'Will mark as Paid and post a Customer Receipt clearing AR.'}
                          </span>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => setShowRecordPaymentForm(false)}
                              className="h-8 px-2.5 rounded-[6px] border border-slate-200 bg-white text-xs font-medium text-slate-600 cursor-pointer"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              disabled={isRecordingPayment}
                              onClick={handleSubmitInvoicePayment}
                              className="h-8 px-3 rounded-[6px] bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                            >
                              {isRecordingPayment ? 'Saving...' : 'Confirm Receipt'}
                            </button>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                </section>

                {/* 7. Staff Notes */}
                <section className="space-y-2.5">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                    Staff Notes
                  </h3>
                  <div className="space-y-2 max-h-36 overflow-y-auto pr-1">
                    {booking.logs && booking.logs.length > 0 ? (
                      [...(booking.logs || [])].reverse().map((log: BookingLog, lIdx) => (
                        <div
                          key={lIdx}
                          className="bg-slate-50 border border-slate-200/80 rounded-lg p-2.5 text-xs text-slate-700"
                        >
                          <div className="flex justify-between text-xs text-slate-400 font-medium mb-1">
                            <span>{log.userName || 'Admin'}</span>
                            <span>{new Date(log.timestamp).toLocaleDateString()}</span>
                          </div>
                          <p className="text-slate-800">{log.message}</p>
                        </div>
                      ))
                    ) : (
                      <p className="text-xs text-slate-400 py-1">No internal notes recorded.</p>
                    )}
                  </div>

                  <div className="flex gap-2">
                    <input
                      type="text"
                      placeholder="Add a staff note..."
                      value={newNote}
                      onChange={(e) => setNewNote(e.target.value)}
                      className="flex-1 bg-white border border-slate-200 rounded-lg px-3 py-2 text-xs outline-none focus:border-slate-900"
                    />
                    <button
                      type="button"
                      onClick={handleAddInternalNote}
                      disabled={!newNote.trim() || loadingStates.addingNote}
                      className="px-3 py-2 bg-slate-900 text-white rounded-lg text-xs font-semibold hover:bg-slate-800 transition-colors disabled:opacity-40 cursor-pointer"
                    >
                      Add Note
                    </button>
                  </div>
                </section>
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
              ) : (
                <div />
              )}

              <div className="flex items-center gap-2">
                {isEditingTrip ? (
                  <>
                    <button
                      type="button"
                      onClick={handleCancelEdit}
                      className="px-4 py-2 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
                    >
                      Cancel
                    </button>
                    {isAdmin && (
                      <button
                        form="global-booking-edit-form"
                        type="submit"
                        disabled={loadingStates.updatingBooking}
                        className="px-5 py-2 bg-[#0F766E] text-white rounded-lg text-xs font-bold hover:bg-[#115E59] transition-colors disabled:opacity-50 flex items-center gap-1.5 cursor-pointer"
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
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={onClose}
                      className="px-4 py-2 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
                    >
                      Close
                    </button>
                    {isAdmin && (
                      <button
                        type="button"
                        onClick={() => setIsEditingTrip(true)}
                        className="px-5 py-2 bg-slate-950 text-white rounded-lg text-xs font-bold hover:bg-slate-800 transition-colors flex items-center gap-1.5 cursor-pointer"
                      >
                        <LucideIcons.Pencil className="h-3.5 w-3.5" />
                        <span>Edit Booking</span>
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
          </motion.div>

          {/* Clean NFC Write Modal triggered directly from Booking Details */}
          {canWriteBands && writeWindow.allowed && nfcWriteSlot !== null && (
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
                      Redeem NFC Band · {booking.customerData?.fullName || 'Guest'}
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

          {/* In-App Printable Invoice Preview Modal */}
          {isInvoicePreviewOpen && (
            <div
              className="fixed inset-0 z-[230] bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-6 overflow-y-auto"
              onClick={() => setIsInvoicePreviewOpen(false)}
            >
              <div
                className="w-full max-w-2xl bg-white rounded-xl border border-slate-200 shadow-2xl overflow-hidden my-auto"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-3 bg-slate-50/70">
                  <div>
                    <p className="text-[11px] font-bold uppercase tracking-wider text-[#0F766E]">
                      Accounts Receivable Invoice
                    </p>
                    <h3 className="text-lg font-bold text-slate-950 font-mono">
                      {invoiceSummary.invoiceNumber}
                    </h3>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => window.print()}
                      className="h-8 px-3 rounded-[6px] bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <LucideIcons.Printer className="h-3.5 w-3.5" />
                      <span>Print / PDF</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setIsInvoicePreviewOpen(false)}
                      className="h-8 w-8 rounded-[6px] border border-slate-200 bg-white text-slate-500 hover:text-slate-900 flex items-center justify-center cursor-pointer"
                    >
                      <LucideIcons.X className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                <div className="p-6 space-y-5 text-xs tabular-nums">
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 border-b border-slate-200 pb-4">
                    <div>
                      <p className="text-base font-bold text-slate-950">
                        {DEFAULT_ACCOUNTING_SETTINGS.companyName}
                      </p>
                      <p className="text-slate-500 mt-0.5">{DEFAULT_ACCOUNTING_SETTINGS.address}</p>
                      <p className="text-slate-500 font-mono">
                        NPWP: {DEFAULT_ACCOUNTING_SETTINGS.npwp}
                      </p>
                    </div>
                    <div className="sm:text-right space-y-0.5">
                      <span
                        className={cn(
                          'inline-block px-2.5 py-0.5 rounded-[6px] border text-[11px] font-semibold',
                          paymentStatusMeta.badgeClass
                        )}
                      >
                        {paymentStatusMeta.label}
                      </span>
                      <p className="text-slate-600 pt-1">
                        Invoice Date: <strong className="text-slate-900">{invoiceSummary.invoiceDate}</strong>
                      </p>
                      <p className="text-slate-600">
                        Due Date: <strong className="text-slate-900">{invoiceSummary.invoiceDueDate}</strong>
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="bg-slate-50 border border-slate-200/80 rounded-lg p-3 space-y-0.5">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                        Bill To
                      </span>
                      <p className="text-sm font-bold text-slate-950">{invoiceSummary.partyName}</p>
                      <p className="text-slate-600">
                        Lead Guest: {booking.customerData?.fullName || 'Guest'} ({invoiceSummary.totalPax} Pax)
                      </p>
                      {booking.customerData?.email && (
                        <p className="text-slate-500">{booking.customerData.email}</p>
                      )}
                    </div>
                    <div className="bg-slate-50 border border-slate-200/80 rounded-lg p-3 space-y-0.5">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                        Booking Reference
                      </span>
                      <p className="font-mono font-bold text-slate-900">
                        #{booking.id.slice(-6).toUpperCase()} · {booking.date}
                      </p>
                      <p className="text-slate-600">
                        Payment Term: <strong className="text-slate-900">{booking.paymentMethod}</strong>
                      </p>
                      <p className="text-slate-500">{paymentStatusMeta.accountingImpact}</p>
                    </div>
                  </div>

                  <table className="w-full border-collapse text-left">
                    <thead>
                      <tr className="border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                        <th className="py-2">Item / Service</th>
                        <th className="py-2 text-center">Qty / Pax</th>
                        <th className="py-2 text-right">Amount</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {uniqueBookedItems.map((bi, idx) => (
                        <tr key={`${bi.title}-${idx}`}>
                          <td className="py-2.5 pr-3">
                            <p className="font-semibold text-slate-900">{bi.title}</p>
                            {bi.packageName && (
                              <p className="text-[11px] text-slate-500">{bi.packageName}</p>
                            )}
                          </td>
                          <td className="py-2.5 px-2 text-center text-slate-700">{bi.quantity}</td>
                          <td className="py-2.5 pl-3 text-right font-semibold text-slate-900">
                            {formatPrice(bi.subtotal)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>

                  <div className="border-t border-slate-200 pt-3 ml-auto max-w-xs space-y-1.5">
                    <div className="flex justify-between text-slate-600">
                      <span>
                        {invoiceSummary.agentContractMode === 'net_rate'
                          ? 'Contract Net Rate Total'
                          : 'Total Published Rate'}
                      </span>
                      <span>{formatPrice(invoiceSummary.gross)}</span>
                    </div>
                    {invoiceSummary.comm > 0 && invoiceSummary.agentContractMode !== 'net_rate' && (
                      <div className="flex justify-between text-amber-700">
                        <span>− Agent / Channel Commission</span>
                        <span>−{formatPrice(invoiceSummary.comm)}</span>
                      </div>
                    )}
                    <div className="flex justify-between font-semibold text-slate-900">
                      <span>Net Receivable</span>
                      <span>{formatPrice(invoiceSummary.billableTotal)}</span>
                    </div>
                    <div className="flex justify-between text-emerald-700">
                      <span>Paid to Date</span>
                      <span>{formatPrice(invoiceSummary.paidAmount)}</span>
                    </div>
                    <div className="flex justify-between border-t border-slate-900 pt-2 text-sm font-bold text-slate-950">
                      <span>Balance Due</span>
                      <span className="text-[#0F766E]">{formatPrice(invoiceSummary.balanceDue)}</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </AnimatePresence>
  );
};

export default BookingDetailModal;
