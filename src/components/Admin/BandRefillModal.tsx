import React, { useEffect, useState } from 'react';
import { addDoc, collection, doc, serverTimestamp, setDoc } from 'firebase/firestore';
import {
  AlertTriangle,
  Banknote,
  CheckCircle2,
  Coins,
  CreditCard,
  MapPin,
  QrCode,
  Receipt,
  Sparkles,
  Wallet,
  X,
} from 'lucide-react';
import { auth, db } from '../../lib/firebase';
import { cn, formatPrice } from '../../lib/utils';
import { logSystemEvent } from '../../lib/systemLogger';
import {
  recordNfcLedgerEvent,
  RfidEntitlementItem,
} from '../../plugins/PluginContext';
import {
  BandActionHistoryEntry,
  getNfcDateKey,
  getNfcMonthKey,
  NfcCatalogProduct,
  playNfcBeep,
  StoredWristbandDoc,
} from './nfcHubHelpers';

export type RefillPaymentMethod = 'Cash' | 'QRIS' | 'Card' | 'Charge to Booking';

export type RefillStation =
  | 'Beach Club Bar'
  | 'Watersport Pier'
  | 'Boat Crew'
  | 'Front Desk';

const POINT_VALUE_IDR = 1000;

const PAYMENT_OPTIONS: Array<{
  id: RefillPaymentMethod;
  label: string;
  ledgerAccount: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'Cash', label: 'Cash (IDR)', ledgerAccount: 'Cash on Hand / Counter Desk', icon: Banknote },
  { id: 'QRIS', label: 'QRIS', ledgerAccount: 'QRIS Digital Wallet', icon: QrCode },
  { id: 'Card', label: 'EDC / Card', ledgerAccount: 'EDC Card Terminal', icon: CreditCard },
  {
    id: 'Charge to Booking',
    label: 'Charge Booking',
    ledgerAccount: 'Guest Receivable / Room Charge',
    icon: Receipt,
  },
];

const STATIONS: RefillStation[] = [
  'Beach Club Bar',
  'Watersport Pier',
  'Boat Crew',
  'Front Desk',
];

const QUICK_AMOUNTS = [50, 100, 250, 500, 1000];

export interface BandRefillModalProps {
  isOpen: boolean;
  onClose: () => void;
  guestName: string;
  bandCode: string;
  bandDocId: string;
  bandBookingId: string;
  bandSuffix: string;
  uid: string;
  customerId?: string;
  bookingId: string;
  slotIndex: number;
  slotLabel: string;
  totalSlots: number;
  phone?: string;
  gtCode?: string;
  tourTitle?: string;
  locker?: string;
  entitlements?: RfidEntitlementItem[];
  wristband?: StoredWristbandDoc | null;
  currentPoints: number;
  initialAmount?: number;
  shortfallPoints?: number;
  pendingItem?: NfcCatalogProduct | null;
  soundEnabled?: boolean;
  onRefillComplete?: (
    newBalance: number,
    meta: {
      addedPoints: number;
      paymentMethod: RefillPaymentMethod;
      station: RefillStation;
      completePendingPurchase?: boolean;
    }
  ) => void;
}

export default function BandRefillModal({
  isOpen,
  onClose,
  guestName,
  bandCode,
  bandDocId,
  bandBookingId,
  bandSuffix,
  uid,
  customerId,
  bookingId,
  slotIndex,
  slotLabel,
  totalSlots,
  phone = '',
  gtCode = '',
  tourTitle = '',
  locker = '',
  entitlements = [],
  wristband,
  currentPoints,
  initialAmount,
  shortfallPoints = 0,
  pendingItem = null,
  soundEnabled = true,
  onRefillComplete,
}: BandRefillModalProps) {
  const defaultSuggestedAmount =
    shortfallPoints > 0
      ? Math.max(shortfallPoints, Math.ceil(shortfallPoints / 50) * 50)
      : initialAmount && initialAmount > 0
      ? initialAmount
      : 250;

  const [amount, setAmount] = useState<number>(defaultSuggestedAmount);
  const [paymentMethod, setPaymentMethod] = useState<RefillPaymentMethod>('Cash');
  const [station, setStation] = useState<RefillStation>('Beach Club Bar');
  const [note, setNote] = useState('');
  const [autoCompletePurchase, setAutoCompletePurchase] = useState<boolean>(
    Boolean(pendingItem && shortfallPoints > 0)
  );
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<{
    refId: string;
    addedPoints: number;
    amountIdr: number;
    newBalance: number;
    paymentMethod: RefillPaymentMethod;
    station: RefillStation;
    timestamp: string;
  } | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const nextSuggested =
      shortfallPoints > 0
        ? Math.max(shortfallPoints, Math.ceil(shortfallPoints / 50) * 50)
        : initialAmount && initialAmount > 0
        ? initialAmount
        : 250;
    setAmount(nextSuggested);
    setAutoCompletePurchase(Boolean(pendingItem && shortfallPoints > 0));
    setNote('');
    setErrorMsg(null);
    setReceipt(null);
  }, [isOpen, shortfallPoints, initialAmount, pendingItem, bandDocId]);

  if (!isOpen) return null;

  const safeAmount = Math.max(0, Math.round(Number(amount) || 0));
  const amountIdr = safeAmount * POINT_VALUE_IDR;
  const projectedBalance = currentPoints + safeAmount;
  const stillShortForItem =
    pendingItem && shortfallPoints > 0 && projectedBalance < pendingItem.pointsCost;
  const shortfallWithBuffer =
    shortfallPoints > 0 ? Math.ceil((shortfallPoints + 100) / 50) * 50 : 0;

  const handleConfirmRefill = async () => {
    if (safeAmount <= 0 || !bookingId || !bandDocId) {
      setErrorMsg('Enter a valid refill amount greater than 0 coins.');
      return;
    }

    setIsSubmitting(true);
    setErrorMsg(null);

    const nowIso = new Date().toISOString();
    const refId = `RFL-${Date.now().toString().slice(-6)}`;
    const newBal = currentPoints + safeAmount;
    const staff = auth.currentUser?.displayName || auth.currentUser?.email || 'Counter Staff';
    const paymentMeta =
      PAYMENT_OPTIONS.find((p) => p.id === paymentMethod) || PAYMENT_OPTIONS[0];
    const cleanNote = note.trim();
    const detailsText = `${station} · ${paymentMethod}${cleanNote ? ` · ${cleanNote}` : ''}`;

    const historyEntry: BandActionHistoryEntry = {
      id: `bh_${Date.now()}`,
      timestamp: nowIso,
      bandDocId,
      bandBookingId,
      bandSuffix,
      uid,
      bookingId,
      slotIndex,
      slotLabel,
      actionType: 'POINTS_TOPUP',
      title: `Refilled +${safeAmount} coins (${paymentMethod})`,
      details: detailsText,
      pointsDelta: safeAmount,
      balanceAfter: newBal,
      staffName: staff,
    };

    const prevHistory = Array.isArray(wristband?.bandHistory) ? wristband.bandHistory : [];

    try {
      await setDoc(
        doc(db, 'rfid_wristbands', bandDocId),
        {
          uid,
          bookingId,
          bandBookingId,
          bandSuffix,
          bandCode,
          slotIndex,
          totalSlots,
          slotLabel,
          status:
            wristband?.status && wristband.status !== 'returned' ? wristband.status : 'active',
          guestName,
          guestPhone: phone,
          tourTitle,
          lockerNumber: locker,
          entitlements,
          pointsBalance: newBal,
          walletBalance: newBal * POINT_VALUE_IDR,
          packagePoints: Math.max(Number(wristband?.packagePoints || 0), newBal),
          bandHistory: [historyEntry, ...prevHistory].slice(0, 60),
          lastActionAt: nowIso,
          lastActionSummary: historyEntry.title,
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );

      await addDoc(collection(db, 'nfc_transactions'), {
        dateTime: nowIso,
        dateKey: getNfcDateKey(nowIso),
        monthKey: getNfcMonthKey(nowIso),
        category: 'MANUAL_TOPUP',
        gtCode,
        phone,
        nfcCardId: uid,
        bandDocId,
        bandBookingId,
        bandSuffix,
        bandCode,
        bookingId,
        slotIndex,
        slotLabel,
        guestName,
        merchant: station,
        paymentMethod,
        station,
        refId,
        points: safeAmount,
        pointsAfter: newBal,
        gtRefNumber: bandCode,
        status: 'SUCCESSFUL',
        remarks: `Mid-Trip Refill +${safeAmount} coins via ${paymentMethod} at ${station}${
          cleanNote ? ` (${cleanNote})` : ''
        }`,
        staffName: staff,
      });

      await addDoc(collection(db, 'rfid_logs'), {
        bandDocId,
        bandBookingId,
        bandSuffix,
        bandCode,
        uid,
        customerId: customerId || '',
        bookingId,
        slotIndex,
        slotLabel,
        guestName,
        checkpoint: station,
        actionType: 'POINTS_TOPUP',
        entitlementName: `Mid-Trip Refill +${safeAmount} coins (${paymentMethod})`,
        amountDelta: safeAmount,
        balanceAfter: newBal,
        result: 'APPROVED',
        timestamp: nowIso,
        dateKey: getNfcDateKey(nowIso),
        monthKey: getNfcMonthKey(nowIso),
        scannedBy: staff,
      });

      logSystemEvent({
        category: 'nfc',
        action: 'Mid-Trip Band Refill',
        summary: `Refilled +${safeAmount} coins (${formatPrice(amountIdr)}, ${paymentMethod}) on ${bandCode} (${guestName}) at ${station} -> Bal ${newBal}`,
        targetCollection: 'rfid_wristbands',
        targetId: bandDocId,
        actorName: staff,
      });

      await recordNfcLedgerEvent({
        id: `refill_${bandBookingId}_${Date.now()}`,
        bookingId,
        bandCode,
        guestName,
        kind: 'topup',
        amountIDR: amountIdr,
        account: paymentMeta.ledgerAccount,
        description: `Mid-Trip Band Refill (+${safeAmount} coins · ${paymentMethod} · ${station}) — ${bandCode} (${guestName})`,
      });

      playNfcBeep('ok', soundEnabled);

      const shouldAutoBuy = Boolean(
        pendingItem && autoCompletePurchase && newBal >= pendingItem.pointsCost
      );

      if (shouldAutoBuy) {
        onRefillComplete?.(newBal, {
          addedPoints: safeAmount,
          paymentMethod,
          station,
          completePendingPurchase: true,
        });
        onClose();
        return;
      }

      setReceipt({
        refId,
        addedPoints: safeAmount,
        amountIdr,
        newBalance: newBal,
        paymentMethod,
        station,
        timestamp: nowIso,
      });

      onRefillComplete?.(newBal, {
        addedPoints: safeAmount,
        paymentMethod,
        station,
        completePendingPurchase: false,
      });
    } catch (err: any) {
      playNfcBeep('err', soundEnabled);
      setErrorMsg(err?.message || 'Unable to process band refill. Please retry.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[260] bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto tabular-nums"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg bg-white rounded-[24px] border border-[#EEF2F6] shadow-2xl overflow-hidden my-auto"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-[#EEF2F6] flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-10 w-10 rounded-xl bg-[#FDF4EF] text-[#C2410C] flex items-center justify-center shrink-0">
              <Coins className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h3 className="text-base font-bold text-[#0F172A] truncate">
                Mid-Trip Band Refill
              </h3>
              <p className="text-xs text-[#64748B] truncate">
                {guestName} · <span className="font-mono font-semibold text-[#0F172A]">{bandCode}</span> · {slotLabel}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="h-8 w-8 rounded-full bg-[#F8FAFC] hover:bg-slate-100 text-[#64748B] hover:text-[#0F172A] flex items-center justify-center shrink-0 cursor-pointer transition-colors"
            aria-label="Close refill modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Receipt View after successful standalone refill */}
        {receipt ? (
          <div className="p-5 sm:p-6 space-y-5">
            <div className="rounded-2xl bg-emerald-50 border border-emerald-200/80 p-5 text-center space-y-2">
              <div className="h-11 w-11 rounded-full bg-emerald-600 text-white flex items-center justify-center mx-auto">
                <CheckCircle2 className="h-6 w-6" />
              </div>
              <p className="text-xs font-semibold text-emerald-700 uppercase tracking-wider">
                Refill Confirmed · {receipt.refId}
              </p>
              <div className="text-2xl font-bold text-[#0F172A]">
                +{receipt.addedPoints.toLocaleString()} Coins Added
              </div>
              <p className="text-xs text-[#64748B]">
                {formatPrice(receipt.amountIdr)} collected via{' '}
                <span className="font-semibold text-[#0F172A]">{receipt.paymentMethod}</span> at{' '}
                {receipt.station}
              </p>
            </div>

            <div className="rounded-2xl bg-[#F8FAFC] border border-[#EEF2F6] p-4 grid grid-cols-2 gap-3 text-xs">
              <div>
                <span className="text-[#64748B] block">New Band Balance</span>
                <span className="text-lg font-bold text-[#0F172A] mt-0.5 block">
                  {receipt.newBalance.toLocaleString()} Coins
                </span>
                <span className="text-[11px] text-[#64748B]">
                  {formatPrice(receipt.newBalance * POINT_VALUE_IDR)}
                </span>
              </div>
              <div>
                <span className="text-[#64748B] block">Accounting Sync</span>
                <span className="text-xs font-semibold text-emerald-700 mt-1 block">
                  Recorded in Ledger
                </span>
                <span className="text-[11px] text-[#64748B] block mt-0.5">
                  {new Date(receipt.timestamp).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setReceipt(null)}
                className="px-4 py-2.5 rounded-xl border border-[#E2E8F0] text-xs font-semibold text-[#0F172A] hover:bg-[#F8FAFC] cursor-pointer"
              >
                Refill More
              </button>
              <button
                type="button"
                onClick={onClose}
                className="px-5 py-2.5 rounded-xl bg-[#C2410C] hover:bg-[#9A3412] text-white text-xs font-semibold cursor-pointer"
              >
                Done
              </button>
            </div>
          </div>
        ) : (
          <div className="p-5 space-y-4">
            {/* Shortfall Recovery Callout when triggered mid-purchase */}
            {pendingItem && shortfallPoints > 0 && (
              <div className="rounded-2xl border border-amber-200 bg-amber-50/90 p-3.5 space-y-2.5">
                <div className="flex items-start gap-2.5">
                  <AlertTriangle className="h-4 w-4 text-amber-700 shrink-0 mt-0.5" />
                  <div className="text-xs space-y-0.5 min-w-0">
                    <p className="font-bold text-amber-950">
                      Short by {shortfallPoints.toLocaleString()} Coins for {pendingItem.name}
                    </p>
                    <p className="text-amber-800">
                      Item costs {pendingItem.pointsCost.toLocaleString()} coins; band currently has{' '}
                      {currentPoints.toLocaleString()} coins.
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setAmount(shortfallPoints)}
                    className={cn(
                      'px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer',
                      safeAmount === shortfallPoints
                        ? 'bg-[#0F172A] text-white border-[#0F172A]'
                        : 'bg-white text-amber-950 border-amber-200 hover:bg-amber-100/60'
                    )}
                  >
                    Exact Shortfall (+{shortfallPoints})
                  </button>
                  <button
                    type="button"
                    onClick={() => setAmount(shortfallWithBuffer)}
                    className={cn(
                      'px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer',
                      safeAmount === shortfallWithBuffer
                        ? 'bg-[#0F172A] text-white border-[#0F172A]'
                        : 'bg-white text-amber-950 border-amber-200 hover:bg-amber-100/60'
                    )}
                  >
                    Shortfall + Buffer (+{shortfallWithBuffer})
                  </button>
                </div>
              </div>
            )}

            {/* Current Balance → Refill → New Balance Strip */}
            <div className="rounded-2xl bg-[#F8FAFC] border border-[#EEF2F6] p-3.5 grid grid-cols-3 gap-2 text-center">
              <div>
                <span className="text-[11px] text-[#64748B] block">Current</span>
                <span className="text-sm font-bold text-[#0F172A] block mt-0.5">
                  {currentPoints.toLocaleString()}
                </span>
                <span className="text-[10px] text-[#64748B]">
                  {currentPoints <= 50 ? 'Low balance' : 'coins'}
                </span>
              </div>
              <div className="border-x border-[#E2E8F0]">
                <span className="text-[11px] text-[#C2410C] font-semibold block">Refill</span>
                <span className="text-sm font-bold text-[#C2410C] block mt-0.5">
                  +{safeAmount.toLocaleString()}
                </span>
                <span className="text-[10px] text-[#64748B]">{formatPrice(amountIdr)}</span>
              </div>
              <div>
                <span className="text-[11px] text-emerald-700 font-semibold block">New Total</span>
                <span className="text-sm font-bold text-emerald-700 block mt-0.5">
                  {projectedBalance.toLocaleString()}
                </span>
                <span className="text-[10px] text-[#64748B]">
                  {formatPrice(projectedBalance * POINT_VALUE_IDR)}
                </span>
              </div>
            </div>

            {/* Quick Coin Packages + Custom Amount */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-[#0F172A]">Select Refill Amount</span>
                <span className="text-[11px] text-[#64748B]">1 Coin = Rp 1.000</span>
              </div>
              <div className="grid grid-cols-5 gap-1.5">
                {QUICK_AMOUNTS.map((val) => {
                  const selected = safeAmount === val;
                  return (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setAmount(val)}
                      className={cn(
                        'py-2 px-1 rounded-xl border text-center transition-colors cursor-pointer',
                        selected
                          ? 'bg-[#0F172A] text-white border-[#0F172A]'
                          : 'bg-white text-[#0F172A] border-[#E2E8F0] hover:border-slate-300 hover:bg-[#F8FAFC]'
                      )}
                    >
                      <span className="text-xs font-bold block">+{val}</span>
                      <span
                        className={cn(
                          'text-[10px] block',
                          selected ? 'text-slate-300' : 'text-[#64748B]'
                        )}
                      >
                        {val >= 1000 ? '1M' : `${val}k`}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center gap-2 pt-1">
                <div className="relative flex-1">
                  <Wallet className="h-3.5 w-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="number"
                    min={1}
                    step={10}
                    value={amount || ''}
                    onChange={(e) => setAmount(Math.max(0, Number(e.target.value) || 0))}
                    placeholder="Custom coins"
                    className="w-full pl-8 pr-16 py-2 rounded-xl border border-[#E2E8F0] bg-white text-xs font-semibold text-[#0F172A] outline-none focus:border-[#C2410C]"
                  />
                  <span className="text-[11px] text-[#64748B] absolute right-3 top-1/2 -translate-y-1/2">
                    coins
                  </span>
                </div>
                <div className="px-3 py-2 rounded-xl bg-[#F8FAFC] border border-[#EEF2F6] text-xs font-bold text-[#0F172A] whitespace-nowrap">
                  {formatPrice(amountIdr)}
                </div>
              </div>
            </div>

            {/* Payment Method */}
            <div className="space-y-2">
              <span className="text-xs font-semibold text-[#0F172A] block">Payment Collected</span>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                {PAYMENT_OPTIONS.map((opt) => {
                  const Icon = opt.icon;
                  const active = paymentMethod === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setPaymentMethod(opt.id)}
                      className={cn(
                        'px-2.5 py-2 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer',
                        active
                          ? 'bg-[#FDF4EF] text-[#C2410C] border-[#C2410C]'
                          : 'bg-white text-[#475569] border-[#E2E8F0] hover:bg-[#F8FAFC]'
                      )}
                    >
                      <Icon className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">{opt.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* On-Location Station & Optional Note */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label className="text-[11px] font-semibold text-[#64748B] mb-1 flex items-center gap-1">
                  <MapPin className="h-3 w-3" />
                  Location / Station
                </label>
                <select
                  value={station}
                  onChange={(e) => setStation(e.target.value as RefillStation)}
                  className="w-full rounded-xl border border-[#E2E8F0] bg-white px-3 py-2 text-xs font-medium text-[#0F172A] outline-none focus:border-[#C2410C]"
                >
                  {STATIONS.map((st) => (
                    <option key={st} value={st}>
                      {st}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-[11px] font-semibold text-[#64748B] mb-1 block">
                  Note (Optional)
                </label>
                <input
                  type="text"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="e.g. Pool bar cash top-up"
                  className="w-full rounded-xl border border-[#E2E8F0] bg-white px-3 py-2 text-xs text-[#0F172A] outline-none focus:border-[#C2410C]"
                />
              </div>
            </div>

            {/* Auto-complete pending mid-trip purchase checkbox */}
            {pendingItem && shortfallPoints > 0 && (
              <label className="flex items-start gap-2.5 p-3 rounded-xl bg-[#F8FAFC] border border-[#EEF2F6] cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoCompletePurchase}
                  disabled={Boolean(stillShortForItem)}
                  onChange={(e) => setAutoCompletePurchase(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300 text-[#C2410C] focus:ring-[#C2410C] cursor-pointer"
                />
                <div className="text-xs">
                  <span className="font-semibold text-[#0F172A] block">
                    Refill &amp; immediately complete "{pendingItem.name}" (-{pendingItem.pointsCost} coins)
                  </span>
                  <span className="text-[11px] text-[#64748B]">
                    {stillShortForItem
                      ? `Add at least ${shortfallPoints} coins to complete this purchase automatically.`
                      : `Remaining balance after purchase: ${(
                          projectedBalance - pendingItem.pointsCost
                        ).toLocaleString()} coins.`}
                  </span>
                </div>
              </label>
            )}

            {errorMsg && (
              <div className="rounded-xl bg-rose-50 border border-rose-200 px-3.5 py-2.5 text-xs text-rose-800">
                {errorMsg}
              </div>
            )}

            {/* Primary Action Footer */}
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={onClose}
                disabled={isSubmitting}
                className="px-4 py-2.5 rounded-xl border border-[#E2E8F0] text-xs font-semibold text-[#475569] hover:bg-[#F8FAFC] cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isSubmitting || safeAmount <= 0}
                onClick={handleConfirmRefill}
                className="px-5 py-2.5 rounded-xl bg-[#C2410C] hover:bg-[#9A3412] text-white text-xs font-semibold inline-flex items-center gap-2 cursor-pointer transition-colors disabled:opacity-50"
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span>
                  {isSubmitting
                    ? 'Processing Refill...'
                    : pendingItem && autoCompletePurchase && !stillShortForItem
                    ? `Refill +${safeAmount} & Pay ${pendingItem.name}`
                    : `Confirm Refill (+${safeAmount} · ${paymentMethod})`}
                </span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
