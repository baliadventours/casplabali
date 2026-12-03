import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  addDoc,
  collection,
  doc,
  runTransaction,
  serverTimestamp,
} from 'firebase/firestore';
import {
  Banknote,
  CheckCircle2,
  Coins,
  Eraser,
  Landmark,
  Radio,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  X,
  XCircle,
} from 'lucide-react';
import { auth, db } from '../../lib/firebase';
import { cn, formatPrice } from '../../lib/utils';
import { logSystemEvent } from '../../lib/systemLogger';
import { detectDeviceNfcCapabilities } from '../../lib/nfcEngine';
import { recordNfcLedgerEvent } from '../../plugins/PluginContext';
import {
  BandActionHistoryEntry,
  getBandCoinBalance,
  getNfcDateKey,
  getNfcMonthKey,
  NFC_COIN_VALUE_IDR,
  playNfcBeep,
  StoredWristbandDoc,
  updateRegisteredBandItem,
} from './nfcHubHelpers';

export type ReimbursementMethod = 'Cash Refund' | 'Bank / QRIS Transfer' | 'No Refund (Forfeit)';

export interface BandReturnCleanModalProps {
  isOpen: boolean;
  onClose: () => void;
  wristband: StoredWristbandDoc | null;
  registeredBandId?: string;
  station?: string;
  soundEnabled?: boolean;
  onCompleted?: (result: {
    bandDocId: string;
    bandId: string;
    refundedCoins: number;
    refundMethod: ReimbursementMethod | 'None';
    chipWiped: boolean;
  }) => void;
}

const REFUND_OPTIONS: Array<{
  id: ReimbursementMethod;
  label: string;
  ledgerAccount: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  {
    id: 'Cash Refund',
    label: 'Cash Refund',
    ledgerAccount: 'Cash on Hand / Counter Desk',
    icon: Banknote,
  },
  {
    id: 'Bank / QRIS Transfer',
    label: 'Transfer / QRIS',
    ledgerAccount: 'Bank / QRIS Transfer',
    icon: Landmark,
  },
  {
    id: 'No Refund (Forfeit)',
    label: 'No Refund',
    ledgerAccount: '',
    icon: XCircle,
  },
];

export default function BandReturnCleanModal({
  isOpen,
  onClose,
  wristband,
  registeredBandId,
  station = 'Front Desk',
  soundEnabled = true,
  onCompleted,
}: BandReturnCleanModalProps) {
  const capabilities = useMemo(() => detectDeviceNfcCapabilities(), []);
  const [refundMethod, setRefundMethod] = useState<ReimbursementMethod>('Cash Refund');
  const [note, setNote] = useState('');
  const [isWipingChip, setIsWipingChip] = useState(false);
  const [chipWiped, setChipWiped] = useState(false);
  const [wipeStatusMsg, setWipeStatusMsg] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [doneSummary, setDoneSummary] = useState<{
    bandId: string;
    guestName: string;
    refundedCoins: number;
    refundedIdr: number;
    refundMethod: ReimbursementMethod | 'None';
    chipWiped: boolean;
  } | null>(null);

  const wipeAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!isOpen) {
      wipeAbortRef.current?.abort();
      wipeAbortRef.current = null;
      return;
    }
    setRefundMethod('Cash Refund');
    setNote('');
    setIsWipingChip(false);
    setChipWiped(false);
    setWipeStatusMsg(null);
    setErrorMsg(null);
    setDoneSummary(null);
  }, [isOpen, wristband?.id]);

  useEffect(() => {
    return () => {
      wipeAbortRef.current?.abort();
    };
  }, []);

  if (!isOpen || !wristband) return null;

  const remainingCoins = getBandCoinBalance(wristband);
  const remainingIdr = remainingCoins * NFC_COIN_VALUE_IDR;
  const physicalBandId = registeredBandId || wristband.uid || wristband.bandCode || wristband.id;
  const bandCode =
    wristband.bandCode ||
    (wristband.bookingId ? `#${wristband.bookingId.slice(-6).toUpperCase()}` : wristband.id);

  // Optional physical Web NFC chip erase (Step 9)
  const handleWipePhysicalChip = async () => {
    if (isWipingChip) {
      wipeAbortRef.current?.abort();
      wipeAbortRef.current = null;
      setIsWipingChip(false);
      setWipeStatusMsg(null);
      return;
    }

    if (!capabilities.supportsWebNfc) {
      setWipeStatusMsg('Web NFC is only available on Android Chrome. Software clean will still unlink this band.');
      return;
    }

    try {
      const controller = new AbortController();
      wipeAbortRef.current = controller;
      const NDEFReaderClass = (window as any).NDEFReader;
      const ndef = new NDEFReaderClass();
      setIsWipingChip(true);
      setWipeStatusMsg('Hold wristband flat against phone back to erase NFC data...');

      await ndef.write(
        {
          records: [{ recordType: 'text', data: 'CASPLA-READY' }],
        },
        { signal: controller.signal }
      );

      playNfcBeep('ok', soundEnabled);
      setChipWiped(true);
      setWipeStatusMsg('NFC chip erased and reset to CASPLA-READY.');
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        playNfcBeep('err', soundEnabled);
        setWipeStatusMsg(
          err?.message || 'Could not erase NFC chip. You can still complete software clean below.'
        );
      }
    } finally {
      wipeAbortRef.current = null;
      setIsWipingChip(false);
    }
  };

  // Steps 8, 9, 10 atomically: Reimburse -> Clean & Unlink -> Mark Ready in Band Stock
  const handleReturnAndClean = async () => {
    setIsSubmitting(true);
    setErrorMsg(null);

    const nowIso = new Date().toISOString();
    const staff = auth.currentUser?.displayName || auth.currentUser?.email || 'Station Staff';
    const cleanNote = note.trim();
    const refId = `RET-${Date.now().toString().slice(-6)}`;

    try {
      // Atomic Firestore transaction to read live remaining coins, zero balance, and mark returned/cleaned
      const liveCoinsAtReturn = await runTransaction(db, async (tx) => {
        const bandRef = doc(db, 'rfid_wristbands', wristband.id);
        const snap = await tx.get(bandRef);
        const currentData = snap.exists() ? (snap.data() as StoredWristbandDoc) : wristband;
        const serverCoins = getBandCoinBalance(currentData);

        const prevHistory = Array.isArray(currentData.bandHistory)
          ? currentData.bandHistory
          : [];
        const newEntries: BandActionHistoryEntry[] = [];

        if (serverCoins > 0) {
          newEntries.push({
            id: `bh_ref_${Date.now()}`,
            timestamp: nowIso,
            bandDocId: wristband.id,
            bandBookingId: wristband.bandBookingId || wristband.bookingId,
            bandSuffix: wristband.bandSuffix,
            uid: physicalBandId,
            bookingId: wristband.bookingId,
            slotIndex: wristband.slotIndex || 1,
            slotLabel: wristband.slotLabel || 'Guest Band',
            actionType: 'POINTS_WITHDRAWAL',
            title:
              refundMethod === 'No Refund (Forfeit)'
                ? `Cleared remaining ${serverCoins} coins (No refund)`
                : `Reimbursed ${serverCoins} coins (${refundMethod})`,
            details: `${station} · ${formatPrice(serverCoins * NFC_COIN_VALUE_IDR)}${
              cleanNote ? ` · ${cleanNote}` : ''
            }`,
            pointsDelta: -serverCoins,
            balanceAfter: 0,
            staffName: staff,
          });
        }

        newEntries.push({
          id: `bh_cln_${Date.now() + 1}`,
          timestamp: nowIso,
          bandDocId: wristband.id,
          bandBookingId: wristband.bandBookingId || wristband.bookingId,
          bandSuffix: wristband.bandSuffix,
          uid: physicalBandId,
          bookingId: wristband.bookingId,
          slotIndex: wristband.slotIndex || 1,
          slotLabel: wristband.slotLabel || 'Guest Band',
          actionType: 'BAND_RETURNED_CLEANED',
          title: chipWiped
            ? 'Band returned, NFC chip wiped & marked ready'
            : 'Band returned, cleaned & marked ready',
          details: `${station}${cleanNote ? ` · ${cleanNote}` : ''}`,
          pointsDelta: 0,
          balanceAfter: 0,
          staffName: staff,
        });

        tx.set(
          bandRef,
          {
            status: 'returned',
            pointsBalance: 0,
            walletBalance: 0,
            returnedAt: nowIso,
            cleanedAt: nowIso,
            cleanedBy: staff,
            reassignedAt: nowIso,
            reimbursedPoints:
              serverCoins > 0 && refundMethod !== 'No Refund (Forfeit)' ? serverCoins : 0,
            reimbursementMethod: serverCoins > 0 ? refundMethod : 'None',
            bandHistory: [...newEntries, ...prevHistory].slice(0, 60),
            lastActionAt: nowIso,
            lastActionSummary: 'Returned, cleaned & ready for reuse',
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );

        return serverCoins;
      });

      const refundedCoins =
        liveCoinsAtReturn > 0 && refundMethod !== 'No Refund (Forfeit)' ? liveCoinsAtReturn : 0;
      const refundedIdr = refundedCoins * NFC_COIN_VALUE_IDR;
      const selectedRefundOpt =
        REFUND_OPTIONS.find((r) => r.id === refundMethod) || REFUND_OPTIONS[0];

      // Step 8 accounting & transaction audit logs if guest had remaining coins
      if (liveCoinsAtReturn > 0) {
        await addDoc(collection(db, 'nfc_transactions'), {
          dateTime: nowIso,
          dateKey: getNfcDateKey(nowIso),
          monthKey: getNfcMonthKey(nowIso),
          category: 'WITHDRAWAL',
          gtCode: wristband.gtCode || '',
          phone: wristband.guestPhone || '',
          nfcCardId: physicalBandId,
          bandDocId: wristband.id,
          bandBookingId: wristband.bandBookingId || wristband.bookingId,
          bandSuffix: wristband.bandSuffix || '',
          bandCode,
          bookingId: wristband.bookingId,
          slotIndex: wristband.slotIndex || 1,
          slotLabel: wristband.slotLabel || 'Guest Band',
          guestName: wristband.guestName,
          merchant: station,
          paymentMethod: refundMethod,
          refId,
          points: -liveCoinsAtReturn,
          pointsAfter: 0,
          gtRefNumber: bandCode,
          status: 'SUCCESSFUL',
          remarks:
            refundedCoins > 0
              ? `Trip Finish Reimbursement: ${refundedCoins} coins (${formatPrice(refundedIdr)}) via ${refundMethod}`
              : `Trip Finish Balance Cleared (${liveCoinsAtReturn} coins · No Refund)`,
          staffName: staff,
        });

        await addDoc(collection(db, 'rfid_logs'), {
          bandDocId: wristband.id,
          bandBookingId: wristband.bandBookingId || wristband.bookingId,
          bandSuffix: wristband.bandSuffix || '',
          bandCode,
          uid: physicalBandId,
          customerId: wristband.customerId || '',
          bookingId: wristband.bookingId,
          slotIndex: wristband.slotIndex || 1,
          slotLabel: wristband.slotLabel || 'Guest Band',
          guestName: wristband.guestName,
          checkpoint: station,
          actionType: 'POINTS_WITHDRAWAL',
          entitlementName:
            refundedCoins > 0
              ? `Reimbursed ${refundedCoins} coins (${refundMethod})`
              : `Cleared ${liveCoinsAtReturn} coins (Forfeit)`,
          amountDelta: -liveCoinsAtReturn,
          balanceAfter: 0,
          result: 'APPROVED',
          timestamp: nowIso,
          dateKey: getNfcDateKey(nowIso),
          monthKey: getNfcMonthKey(nowIso),
          scannedBy: staff,
        });

        if (refundedCoins > 0 && refundedIdr > 0) {
          await recordNfcLedgerEvent({
            id: `reimburse_${wristband.bandBookingId || wristband.id}_${Date.now()}`,
            bookingId: wristband.bookingId,
            bandCode,
            guestName: wristband.guestName,
            kind: 'withdrawal',
            amountIDR: refundedIdr,
            account: selectedRefundOpt.ledgerAccount,
            description: `Band Return Reimbursement (${refundedCoins} coins · ${refundMethod}) — ${bandCode} (${wristband.guestName})`,
          });
        }
      }

      // Step 9 log: cleaned & returned
      await addDoc(collection(db, 'rfid_logs'), {
        bandDocId: wristband.id,
        bandBookingId: wristband.bandBookingId || wristband.bookingId,
        bandSuffix: wristband.bandSuffix || '',
        bandCode,
        uid: physicalBandId,
        customerId: wristband.customerId || '',
        bookingId: wristband.bookingId,
        slotIndex: wristband.slotIndex || 1,
        slotLabel: wristband.slotLabel || 'Guest Band',
        guestName: wristband.guestName,
        checkpoint: station,
        actionType: 'BAND_RETURNED_CLEANED',
        entitlementName: chipWiped
          ? `Band Returned & Chip Wiped (${physicalBandId})`
          : `Band Returned & Cleaned (${physicalBandId})`,
        amountDelta: 0,
        balanceAfter: 0,
        result: 'APPROVED',
        timestamp: nowIso,
        dateKey: getNfcDateKey(nowIso),
        monthKey: getNfcMonthKey(nowIso),
        scannedBy: staff,
      });

      // Step 10: Mark physical band as Available / Ready in Band Stock
      if (physicalBandId) {
        await updateRegisteredBandItem(physicalBandId, {
          condition: 'active',
          retired: false,
          conditionUpdatedAt: nowIso,
        }).catch(() => {});
      }

      logSystemEvent({
        category: 'nfc',
        action: 'Band Returned, Cleaned & Ready',
        summary: `Returned & cleaned ${physicalBandId} (${bandCode} · ${wristband.guestName})${
          refundedCoins > 0
            ? ` · Reimbursed ${refundedCoins} coins (${formatPrice(refundedIdr)} via ${refundMethod})`
            : ''
        }`,
        targetCollection: 'rfid_wristbands',
        targetId: wristband.id,
        actorName: staff,
      });

      playNfcBeep('ok', soundEnabled);

      const finalMethod: ReimbursementMethod | 'None' =
        liveCoinsAtReturn > 0 ? refundMethod : 'None';

      setDoneSummary({
        bandId: physicalBandId,
        guestName: wristband.guestName,
        refundedCoins,
        refundedIdr,
        refundMethod: finalMethod,
        chipWiped,
      });

      onCompleted?.({
        bandDocId: wristband.id,
        bandId: physicalBandId,
        refundedCoins,
        refundMethod: finalMethod,
        chipWiped,
      });
    } catch (err: any) {
      playNfcBeep('err', soundEnabled);
      setErrorMsg(err?.message || 'Unable to return and clean this wristband. Please retry.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[270] bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto tabular-nums"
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
              <RotateCcw className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h3 className="text-base font-bold text-[#0F172A] truncate">
                Return, Reimburse &amp; Clean Band
              </h3>
              <p className="text-xs text-[#64748B] truncate">
                {wristband.guestName} ·{' '}
                <span className="font-mono font-semibold text-[#0F172A]">{bandCode}</span> ·{' '}
                <span className="font-mono">{physicalBandId}</span>
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="h-8 w-8 rounded-full bg-[#F8FAFC] hover:bg-slate-100 text-[#64748B] hover:text-[#0F172A] flex items-center justify-center shrink-0 cursor-pointer transition-colors"
            aria-label="Close return modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Done Summary Screen */}
        {doneSummary ? (
          <div className="p-5 sm:p-6 space-y-5">
            <div className="rounded-2xl bg-emerald-50 border border-emerald-200/80 p-5 text-center space-y-2">
              <div className="h-11 w-11 rounded-full bg-emerald-600 text-white flex items-center justify-center mx-auto">
                <CheckCircle2 className="h-6 w-6" />
              </div>
              <p className="text-xs font-semibold text-emerald-700 uppercase tracking-wider">
                Band Ready for Reuse
              </p>
              <div className="text-lg font-bold text-[#0F172A] font-mono">
                {doneSummary.bandId}
              </div>
              <p className="text-xs text-[#475569]">
                {doneSummary.refundedCoins > 0
                  ? `Reimbursed ${doneSummary.refundedCoins.toLocaleString()} coins (${formatPrice(
                      doneSummary.refundedIdr
                    )}) via ${doneSummary.refundMethod}.`
                  : 'No remaining coin reimbursement required.'}
              </p>
            </div>

            <div className="rounded-2xl bg-[#F8FAFC] border border-[#EEF2F6] p-4 space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-[#64748B]">Band Balance</span>
                <span className="font-bold text-[#0F172A]">0 Coins (Cleared)</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[#64748B]">NFC Data Clean</span>
                <span className="font-semibold text-emerald-700">
                  {doneSummary.chipWiped ? 'Chip Wiped + Software Unlinked' : 'Software Unlinked'}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[#64748B]">Band Stock Status</span>
                <span className="font-semibold text-emerald-700">Available / Ready</span>
              </div>
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                onClick={onClose}
                className="px-5 py-2.5 rounded-xl bg-[#C2410C] hover:bg-[#9A3412] text-white text-xs font-semibold cursor-pointer transition-colors"
              >
                Done
              </button>
            </div>
          </div>
        ) : (
          <div className="p-5 space-y-4">
            {/* Step 8: Remaining Coin Reimbursement */}
            <div className="rounded-2xl border border-[#EEF2F6] bg-[#F8FAFC] p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Coins className="h-4 w-4 text-[#C2410C]" />
                  <span className="text-xs font-bold text-[#0F172A]">
                    1. Reimburse Remaining Coins
                  </span>
                </div>
                <span
                  className={cn(
                    'text-xs font-bold',
                    remainingCoins > 0 ? 'text-[#C2410C]' : 'text-emerald-700'
                  )}
                >
                  {remainingCoins > 0
                    ? `${remainingCoins.toLocaleString()} Coins (${formatPrice(remainingIdr)})`
                    : '0 Coins'}
                </span>
              </div>

              {remainingCoins > 0 ? (
                <>
                  <p className="text-xs text-[#64748B]">
                    Return remaining cashless balance to {wristband.guestName} before clearing the wristband.
                  </p>
                  <div className="grid grid-cols-3 gap-1.5">
                    {REFUND_OPTIONS.map((opt) => {
                      const Icon = opt.icon;
                      const active = refundMethod === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setRefundMethod(opt.id)}
                          className={cn(
                            'px-2.5 py-2 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer',
                            active
                              ? 'bg-[#FDF4EF] text-[#C2410C] border-[#C2410C]'
                              : 'bg-white text-[#475569] border-[#E2E8F0] hover:bg-slate-50'
                          )}
                        >
                          <Icon className="h-3.5 w-3.5 shrink-0" />
                          <span className="truncate">{opt.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </>
              ) : (
                <p className="text-xs text-emerald-700 font-medium">
                  Guest balance is 0 coins — ready to clean and return to stock immediately.
                </p>
              )}
            </div>

            {/* Step 9: Clean NFC Chip Data */}
            <div className="rounded-2xl border border-[#EEF2F6] bg-white p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Eraser className="h-4 w-4 text-[#0F172A]" />
                  <span className="text-xs font-bold text-[#0F172A]">
                    2. Clean NFC Data &amp; Mark Ready
                  </span>
                </div>
                {chipWiped && (
                  <span className="text-[11px] font-semibold text-emerald-700 inline-flex items-center gap-1">
                    <ShieldCheck className="h-3.5 w-3.5" />
                    Chip Wiped
                  </span>
                )}
              </div>

              <p className="text-xs text-[#64748B]">
                Unlinks {wristband.guestName}&apos;s booking (preserving full audit history), resets balance to 0, and sets{' '}
                <span className="font-mono font-semibold text-[#0F172A]">{physicalBandId}</span> as{' '}
                <strong className="text-emerald-700">Available / Ready</strong> in Band Stock.
              </p>

              {capabilities.supportsWebNfc && (
                <button
                  type="button"
                  onClick={handleWipePhysicalChip}
                  className={cn(
                    'w-full py-2.5 px-3.5 rounded-xl border text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer',
                    isWipingChip
                      ? 'bg-emerald-600 text-white border-emerald-600'
                      : chipWiped
                      ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                      : 'bg-[#F8FAFC] hover:bg-slate-100 text-[#0F172A] border-[#E2E8F0]'
                  )}
                >
                  <Radio className="h-3.5 w-3.5" />
                  <span>
                    {isWipingChip
                      ? 'Listening... Tap Band to Wipe (Cancel)'
                      : chipWiped
                      ? 'NFC Chip Erased (Tap Again if Needed)'
                      : 'Optional: Tap Band to Wipe Physical NFC Chip'}
                  </span>
                </button>
              )}

              {wipeStatusMsg && (
                <p className="text-[11px] text-[#475569] bg-[#F8FAFC] border border-[#EEF2F6] rounded-lg px-3 py-2">
                  {wipeStatusMsg}
                </p>
              )}

              <input
                type="text"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Optional return note (e.g. Verified strap intact)"
                className="w-full rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] focus:bg-white focus:border-[#C2410C] px-3 py-2 text-xs text-[#0F172A] outline-none transition-colors"
              />
            </div>

            {errorMsg && (
              <div className="rounded-xl bg-rose-50 border border-rose-200 px-3.5 py-2.5 text-xs text-rose-800">
                {errorMsg}
              </div>
            )}

            {/* Footer Actions */}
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
                disabled={isSubmitting}
                onClick={handleReturnAndClean}
                className="px-5 py-2.5 rounded-xl bg-[#C2410C] hover:bg-[#9A3412] text-white text-xs font-semibold inline-flex items-center gap-2 cursor-pointer transition-colors disabled:opacity-50"
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span>
                  {isSubmitting
                    ? 'Processing...'
                    : remainingCoins > 0 && refundMethod !== 'No Refund (Forfeit)'
                    ? `Reimburse ${formatPrice(remainingIdr)}, Clean & Mark Ready`
                    : 'Clean Band & Mark Ready'}
                </span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
