import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  addDoc,
  collection,
  doc,
  runTransaction,
  serverTimestamp,
  updateDoc,
} from 'firebase/firestore';
import {
  AlertTriangle,
  Banknote,
  CheckCircle2,
  Coins,
  Copy,
  Eraser,
  Landmark,
  Printer,
  Radio,
  RotateCcw,
  ScanLine,
  ShieldCheck,
  Sparkles,
  Usb,
  X,
  XCircle,
} from 'lucide-react';
import { auth, db } from '../../lib/firebase';
import { cn, formatPrice } from '../../lib/utils';
import { logSystemEvent } from '../../lib/systemLogger';
import {
  attachHidKeyboardScanner,
  detectDeviceNfcCapabilities,
  physicalIdsMatch,
} from '../../lib/nfcEngine';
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
  initialScanVerified?: boolean;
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
  initialScanVerified = false,
  onCompleted,
}: BandReturnCleanModalProps) {
  const capabilities = useMemo(() => detectDeviceNfcCapabilities(), []);
  const [refundMethod, setRefundMethod] = useState<ReimbursementMethod>('Cash Refund');
  const [sendToWarehouseCleaning, setSendToWarehouseCleaning] = useState(true);
  const [note, setNote] = useState('');
  const [isBandScanVerified, setIsBandScanVerified] = useState(Boolean(initialScanVerified));
  const [scanInput, setScanInput] = useState('');
  const [scanErrorMsg, setScanErrorMsg] = useState<string | null>(null);
  const [isScanningVerify, setIsScanningVerify] = useState(false);
  const [isWipingChip, setIsWipingChip] = useState(false);
  const [chipWiped, setChipWiped] = useState(false);
  const [wipeStatusMsg, setWipeStatusMsg] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [receiptCopied, setReceiptCopied] = useState(false);
  const [doneSummary, setDoneSummary] = useState<{
    bandId: string;
    guestName: string;
    refundedCoins: number;
    refundedIdr: number;
    refundMethod: ReimbursementMethod | 'None';
    chipWiped: boolean;
    sentToWarehouse: boolean;
  } | null>(null);

  const wipeAbortRef = useRef<AbortController | null>(null);
  const scanVerifyInputRef = useRef<HTMLInputElement | null>(null);

  const physicalBandId =
    registeredBandId || wristband?.uid || wristband?.bandCode || wristband?.id || '';
  const bandCode =
    wristband?.bandCode ||
    (wristband?.bookingId ? `#${wristband.bookingId.slice(-6).toUpperCase()}` : wristband?.id || '');

  const checkScanMatchesBand = (rawInput: string): boolean => {
    if (!wristband) return false;
    const raw = rawInput.trim();
    if (!raw) return false;
    const norm = raw.replace(/^#/, '').toUpperCase();
    const normCode = bandCode.replace(/^#/, '').toUpperCase();
    const normBandBooking = (wristband.bandBookingId || '').replace(/^#/, '').toUpperCase();
    const normDocId = (wristband.id || '').toUpperCase();
    const normPhys = physicalBandId.replace(/^#/, '').toUpperCase();

    if (
      norm === normCode ||
      norm === normBandBooking ||
      norm === normDocId ||
      norm === normPhys ||
      physicalIdsMatch(raw, physicalBandId) ||
      physicalIdsMatch(raw, wristband.uid) ||
      (wristband.chipUid ? physicalIdsMatch(raw, wristband.chipUid) : false)
    ) {
      return true;
    }
    return false;
  };

  const handleVerifyScannedBand = (rawInput: string) => {
    const cleaned = rawInput.trim();
    if (!cleaned || !wristband) return;

    if (checkScanMatchesBand(cleaned)) {
      playNfcBeep('ok', soundEnabled);
      setIsBandScanVerified(true);
      setScanErrorMsg(null);
      setScanInput('');
    } else {
      playNfcBeep('err', soundEnabled);
      setIsBandScanVerified(false);
      setScanErrorMsg(
        `Wrong band scanned (${cleaned.toUpperCase()})! Expected ${bandCode} (${physicalBandId}) for ${wristband.guestName}.`
      );
    }
  };

  useEffect(() => {
    if (!isOpen) {
      wipeAbortRef.current?.abort();
      wipeAbortRef.current = null;
      return;
    }
    setRefundMethod('Cash Refund');
    setSendToWarehouseCleaning(true);
    setNote('');
    setIsBandScanVerified(Boolean(initialScanVerified));
    setScanInput('');
    setScanErrorMsg(null);
    setIsScanningVerify(false);
    setIsWipingChip(false);
    setChipWiped(false);
    setWipeStatusMsg(null);
    setErrorMsg(null);
    setDoneSummary(null);
    if (!initialScanVerified) {
      setTimeout(() => scanVerifyInputRef.current?.focus(), 60);
    }
  }, [isOpen, wristband?.id, initialScanVerified]);

  useEffect(() => {
    if (!isOpen || doneSummary || !wristband) return;
    const detach = attachHidKeyboardScanner({
      onScan: (uid) => {
        handleVerifyScannedBand(uid);
      },
    });
    return () => detach();
  }, [isOpen, doneSummary, wristband?.id, physicalBandId, bandCode]);

  useEffect(() => {
    return () => {
      wipeAbortRef.current?.abort();
    };
  }, []);

  if (!isOpen || !wristband) return null;

  const remainingCoins = getBandCoinBalance(wristband);
  const remainingIdr = remainingCoins * NFC_COIN_VALUE_IDR;

  const handleWebNfcVerifyScan = async () => {
    if (!capabilities.supportsWebNfc) {
      scanVerifyInputRef.current?.focus();
      return;
    }
    if (isScanningVerify) {
      wipeAbortRef.current?.abort();
      wipeAbortRef.current = null;
      setIsScanningVerify(false);
      return;
    }

    try {
      const controller = new AbortController();
      wipeAbortRef.current = controller;
      const NDEFReaderClass = (window as any).NDEFReader;
      const ndef = new NDEFReaderClass();
      setIsScanningVerify(true);
      setScanErrorMsg(null);

      const serial = await new Promise<string>((resolve, reject) => {
        const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
        controller.signal.addEventListener('abort', onAbort, { once: true });
        ndef.onreading = (ev: any) => {
          controller.signal.removeEventListener('abort', onAbort);
          const s = (ev?.serialNumber || '').toUpperCase();
          if (s) resolve(s);
          else reject(new Error('Could not read wristband serial.'));
        };
        ndef.onreadingerror = () => {
          controller.signal.removeEventListener('abort', onAbort);
          reject(new Error('Failed to read wristband. Hold steady and try again.'));
        };
        ndef.scan({ signal: controller.signal }).catch((e: any) => {
          controller.signal.removeEventListener('abort', onAbort);
          reject(e);
        });
      });

      controller.abort();
      handleVerifyScannedBand(serial);
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        playNfcBeep('err', soundEnabled);
        setScanErrorMsg(err?.message || 'Could not scan wristband via NFC.');
      }
    } finally {
      wipeAbortRef.current = null;
      setIsScanningVerify(false);
    }
  };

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
      setIsBandScanVerified(true);
      setScanErrorMsg(null);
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
    if (!isBandScanVerified) {
      playNfcBeep('err', soundEnabled);
      setScanErrorMsg(
        `Scan Required: Please scan or tap wristband ${bandCode} (${physicalBandId}) first to confirm you are clearing the right band.`
      );
      scanVerifyInputRef.current?.focus();
      return;
    }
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
          title: sendToWarehouseCleaning
            ? 'Guest checked out & band deactivated (Sent to Warehouse Cleaning)'
            : chipWiped
            ? 'Guest checked out, NFC chip wiped & marked ready'
            : 'Guest checked out, band cleaned & marked ready',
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
            deactivatedAt: nowIso,
            cleanedAt: sendToWarehouseCleaning ? null : nowIso,
            cleanedBy: sendToWarehouseCleaning ? null : staff,
            reassignedAt: nowIso,
            reimbursedPoints:
              serverCoins > 0 && refundMethod !== 'No Refund (Forfeit)' ? serverCoins : 0,
            reimbursementMethod: serverCoins > 0 ? refundMethod : 'None',
            bandHistory: [...newEntries, ...prevHistory].slice(0, 60),
            lastActionAt: nowIso,
            lastActionSummary: sendToWarehouseCleaning
              ? 'Checked out · Deactivated · Sent to Warehouse Cleaning'
              : 'Checked out · Cleaned & ready for next guest',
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

      // Step 5: Mark guest booking check-out recorded
      if (wristband.bookingId) {
        await updateDoc(doc(db, 'bookings', wristband.bookingId), {
          checkedOutAt: nowIso,
          checkedOutBy: staff,
          status: 'completed',
          updatedAt: serverTimestamp(),
        }).catch(() => {});
      }

      // Step 6: Send physical band to Warehouse Sanitation queue OR mark Ready immediately
      if (physicalBandId) {
        await updateRegisteredBandItem(physicalBandId, {
          condition: sendToWarehouseCleaning ? 'pending_sanitation' : 'active',
          retired: false,
          conditionUpdatedAt: nowIso,
          ...(sendToWarehouseCleaning
            ? {}
            : { sanitizedAt: nowIso, sanitizedBy: staff }),
        }).catch(() => {});
      }

      logSystemEvent({
        category: 'nfc',
        action: sendToWarehouseCleaning
          ? 'Check-Out & Band Sent to Warehouse Cleaning'
          : 'Check-Out & Band Cleaned Ready',
        summary: `Checked out & deactivated ${physicalBandId} (${bandCode} · ${wristband.guestName})${
          refundedCoins > 0
            ? ` · Settled ${refundedCoins} coins (${formatPrice(refundedIdr)} via ${refundMethod})`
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
        sentToWarehouse: sendToWarehouseCleaning,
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
            <div className="h-10 w-10 rounded-xl bg-[#F0FDFA] text-[#0F766E] flex items-center justify-center shrink-0">
              <RotateCcw className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h3 className="text-base font-bold text-[#0F172A] truncate">
                Check-Out &amp; Return Band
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
              <p className="text-xs font-semibold text-emerald-700">
                {doneSummary.sentToWarehouse
                  ? 'Check-Out Done · Band Deactivated'
                  : 'Check-Out Done · Ready for Next Guest'}
              </p>
              <div className="text-lg font-bold text-[#0F172A] font-mono">
                {doneSummary.bandId}
              </div>
              <p className="text-xs text-[#475569]">
                {doneSummary.refundedCoins > 0
                  ? `Settled ${doneSummary.refundedCoins.toLocaleString()} coins (${formatPrice(
                      doneSummary.refundedIdr
                    )}) via ${doneSummary.refundMethod}.`
                  : 'No remaining coin refund needed.'}
              </p>
            </div>

            <div className="rounded-2xl bg-[#F8FAFC] border border-[#EEF2F6] p-4 space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-[#64748B]">Guest Status</span>
                <span className="font-bold text-emerald-700">Checked Out (Completed)</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[#64748B]">Band Status</span>
                <span className="font-bold text-[#0F172A]">Deactivated · 0 Coins</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[#64748B]">Next Step in Band Stock</span>
                <span
                  className={cn(
                    'font-semibold',
                    doneSummary.sentToWarehouse ? 'text-amber-700' : 'text-emerald-700'
                  )}
                >
                  {doneSummary.sentToWarehouse
                    ? 'Needs Cleaning & Reset (Warehouse)'
                    : 'Available / Ready for Next Guest'}
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const text = [
                      'CASPLA BALI GROUP — FINAL CHECK-OUT RECEIPT',
                      `Guest: ${doneSummary.guestName}`,
                      `Band ID: ${doneSummary.bandId} (Deactivated)`,
                      doneSummary.refundedCoins > 0
                        ? `Deposit Refunded: ${doneSummary.refundedCoins.toLocaleString()} Coins (${formatPrice(doneSummary.refundedIdr)}) via ${doneSummary.refundMethod}`
                        : 'Deposit Refund: Rp 0 (Balance Cleared)',
                      `Checked Out: ${new Date().toLocaleString()}`,
                    ].join('\n');
                    navigator.clipboard?.writeText(text).catch(() => {});
                    setReceiptCopied(true);
                    setTimeout(() => setReceiptCopied(false), 2500);
                  }}
                  className="min-h-[44px] px-3.5 py-2 rounded-xl border border-[#E2E8F0] bg-white hover:bg-[#F8FAFC] text-xs font-semibold text-[#0F172A] inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Copy className="h-3.5 w-3.5 text-slate-500" />
                  <span>{receiptCopied ? 'Copied!' : 'Copy Final Receipt'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="min-h-[44px] px-3.5 py-2 rounded-xl border border-[#E2E8F0] bg-white hover:bg-[#F8FAFC] text-xs font-semibold text-[#0F172A] inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Printer className="h-3.5 w-3.5 text-slate-500" />
                  <span>Print</span>
                </button>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="min-h-[44px] px-5 py-2.5 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold cursor-pointer transition-colors"
              >
                Done
              </button>
            </div>
          </div>
        ) : (
          <div className="p-5 space-y-4">
            {/* Step 0: Mandatory Physical Band Scan Verification */}
            {isBandScanVerified ? (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0" />
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-emerald-900">
                      Physical Band Verified · Right Band Confirmed
                    </div>
                    <div className="text-[11px] font-mono text-emerald-800 truncate">
                      {bandCode} · {physicalBandId} ({wristband.guestName})
                    </div>
                  </div>
                </div>
                <span className="px-2 py-0.5 rounded bg-emerald-600 text-white text-[10px] font-bold uppercase tracking-wider shrink-0">
                  Scanned
                </span>
              </div>
            ) : (
              <div className="rounded-xl border border-red-200 bg-red-50 p-4 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="h-4 w-4 text-red-600 shrink-0 mt-0.5" />
                    <div>
                      <div className="text-xs font-bold text-red-800">
                        Scan Required to Collect &amp; Return Band
                      </div>
                      <p className="text-xs text-red-700 mt-0.5">
                        Scan or tap physical band{' '}
                        <span className="font-mono font-bold">{bandCode}</span> (
                        <span className="font-mono font-bold">{physicalBandId}</span>) to make sure
                        you are clearing the right band for{' '}
                        <span className="font-bold">{wristband.guestName}</span>.
                      </p>
                    </div>
                  </div>
                </div>

                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                  <div className="relative flex-1">
                    <Usb className="h-4 w-4 text-red-500 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      ref={scanVerifyInputRef}
                      type="text"
                      value={scanInput}
                      onChange={(e) => setScanInput(e.target.value.toUpperCase())}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && scanInput.trim()) {
                          e.preventDefault();
                          handleVerifyScannedBand(scanInput);
                        }
                      }}
                      placeholder={`Tap on USB reader or scan ${bandCode} / ${physicalBandId}...`}
                      className="w-full min-h-[40px] pl-9 pr-3 py-1.5 rounded-lg bg-white border border-red-300 text-xs font-mono font-bold text-slate-950 placeholder:text-slate-400 focus:border-red-600 outline-none"
                    />
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={!scanInput.trim()}
                      onClick={() => handleVerifyScannedBand(scanInput)}
                      className="min-h-[40px] px-3.5 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
                    >
                      <ScanLine className="h-3.5 w-3.5" />
                      <span>Verify Scan</span>
                    </button>
                    {capabilities.supportsWebNfc && (
                      <button
                        type="button"
                        onClick={handleWebNfcVerifyScan}
                        className="min-h-[40px] px-3 py-1.5 rounded-lg bg-white border border-red-300 hover:bg-red-100 text-red-800 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <Radio className="h-3.5 w-3.5" />
                        <span>{isScanningVerify ? 'Tap Band...' : 'Tap NFC'}</span>
                      </button>
                    )}
                  </div>
                </div>

                {scanErrorMsg && (
                  <div className="rounded-lg bg-red-100/90 border border-red-300 px-3 py-2 text-xs font-bold text-red-900">
                    {scanErrorMsg}
                  </div>
                )}
              </div>
            )}

            {/* Step 8: Remaining Coin Reimbursement */}
            <div className="rounded-2xl border border-[#EEF2F6] bg-[#F8FAFC] p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Coins className="h-4 w-4 text-[#0F766E]" />
                  <span className="text-xs font-bold text-[#0F172A]">
                    1. Reimburse Remaining Coins
                  </span>
                </div>
                <span
                  className={cn(
                    'text-xs font-bold',
                    remainingCoins > 0 ? 'text-[#0F766E]' : 'text-emerald-700'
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
                              ? 'bg-[#F0FDFA] text-[#0F766E] border-[#0F766E]'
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

            {/* Step 5 -> Step 6: Deactivate Band & Route to Warehouse Cleaning or Ready */}
            <div className="rounded-2xl border border-[#EEF2F6] bg-white p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Eraser className="h-4 w-4 text-[#0F172A]" />
                  <span className="text-xs font-bold text-[#0F172A]">
                    2. Deactivate Band &amp; Warehouse Hand-Off
                  </span>
                </div>
                {chipWiped && (
                  <span className="text-[11px] font-semibold text-emerald-700 inline-flex items-center gap-1">
                    <ShieldCheck className="h-3.5 w-3.5" />
                    Chip Wiped
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setSendToWarehouseCleaning(true)}
                  className={cn(
                    'text-left p-3 rounded-xl border transition-colors cursor-pointer',
                    sendToWarehouseCleaning
                      ? 'bg-[#F0FDFA] border-[#0F766E] text-slate-900'
                      : 'bg-[#F8FAFC] border-[#EEF2F6] text-slate-600 hover:bg-slate-100'
                  )}
                >
                  <div className="text-xs font-bold text-slate-900">
                    Send to Warehouse Cleaning
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    Drop box → sanitize, inspect &amp; reset in Band Stock
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => setSendToWarehouseCleaning(false)}
                  className={cn(
                    'text-left p-3 rounded-xl border transition-colors cursor-pointer',
                    !sendToWarehouseCleaning
                      ? 'bg-emerald-50 border-emerald-600 text-slate-900'
                      : 'bg-[#F8FAFC] border-[#EEF2F6] text-slate-600 hover:bg-slate-100'
                  )}
                >
                  <div className="text-xs font-bold text-slate-900">
                    Cleaned Here · Ready Now
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    Already sanitized &amp; checked — ready for next guest
                  </div>
                </button>
              </div>

              {capabilities.supportsWebNfc && (
                <button
                  type="button"
                  onClick={handleWipePhysicalChip}
                  className={cn(
                    'w-full min-h-[42px] py-2 px-3.5 rounded-xl border text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer',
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
                placeholder="Optional check-out note (e.g. Drop box at pier)"
                className="w-full min-h-[42px] rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] focus:bg-white focus:border-[#0F766E] px-3 py-2 text-xs text-[#0F172A] outline-none transition-colors"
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
                className="min-h-[44px] px-4 py-2.5 rounded-xl border border-[#E2E8F0] text-xs font-semibold text-[#475569] hover:bg-[#F8FAFC] cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isSubmitting || !isBandScanVerified}
                onClick={handleReturnAndClean}
                className="min-h-[44px] px-5 py-2.5 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold inline-flex items-center gap-2 cursor-pointer transition-colors disabled:opacity-45"
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span>
                  {isSubmitting
                    ? 'Saving...'
                    : !isBandScanVerified
                    ? 'Scan Band Above to Unlock Return'
                    : sendToWarehouseCleaning
                    ? 'Check-Out & Deactivate Band'
                    : 'Check-Out & Mark Ready'}
                </span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
