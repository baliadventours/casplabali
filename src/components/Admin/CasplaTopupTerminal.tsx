import React, { useState, useEffect } from 'react';
import {
  collection,
  onSnapshot,
  query,
  orderBy,
  limit,
  doc,
  updateDoc,
  serverTimestamp,
  addDoc,
} from 'firebase/firestore';
import { db, auth } from '../../lib/firebase';
import { Booking, CasplaNfcTransaction } from '../../types';
import {
  resolveCasplaPoints,
  generateCasplaSerial,
  generateGTCode,
} from '../../lib/casplaConfig';
import { recordNfcLedgerEvent } from '../../plugins/PluginContext';
import { NFC_COIN_VALUE_IDR } from './nfcHubHelpers';
import { formatPrice } from '../../lib/utils';
import * as Icons from 'lucide-react';

interface CasplaTopupTerminalProps {
  bookings: Booking[];
  selectedBooking?: Booking | null;
  onClose?: () => void;
}

export default function CasplaTopupTerminal({
  bookings,
  selectedBooking: initialSelectedBooking,
  onClose,
}: CasplaTopupTerminalProps) {

  // Mode: Top-up Mode (D-1 Pier Staff or Walk-In Cashier) vs Reset/Refund
  const [activeScreen, setActiveScreen] = useState<'main' | 'gt_topup' | 'manual_topup' | 'reset_confirm' | 'refund_confirm' | 'success' | 'history'>('main');
  const [selectedBooking, setSelectedBooking] = useState<Booking | null>(initialSelectedBooking || null);
  const [gtCodeInput, setGtCodeInput] = useState<string>(initialSelectedBooking?.gtCode || '');
  const [manualPoints, setManualPoints] = useState<number>(0);
  const [manualRemarks, setManualRemarks] = useState<string>('');
  const [nfcSerial, setNfcSerial] = useState<string>(
    initialSelectedBooking?.casplaSerial || initialSelectedBooking?.rfidUid || (initialSelectedBooking as any)?.nfcWristbandUid || ''
  );
  const [currentBalance, setCurrentBalance] = useState<number>(
    initialSelectedBooking?.pointsBalance !== undefined ? initialSelectedBooking.pointsBalance : 0
  );

  const [transactions, setTransactions] = useState<CasplaNfcTransaction[]>([]);
  const [searchFilter, setSearchFilter] = useState('');
  const [isProcessing, setIsProcessing] = useState(false);
  const [successDetails, setSuccessDetails] = useState<{ title: string; subtitle: string; newBalance: number } | null>(null);

  // Sync state when selected booking changes
  useEffect(() => {
    if (initialSelectedBooking) {
      setSelectedBooking(initialSelectedBooking);
      setGtCodeInput(initialSelectedBooking.gtCode || '');
      setNfcSerial(initialSelectedBooking.casplaSerial || initialSelectedBooking.rfidUid || (initialSelectedBooking as any)?.nfcWristbandUid || '');
      setCurrentBalance(initialSelectedBooking.pointsBalance !== undefined ? initialSelectedBooking.pointsBalance : 0);
    }
  }, [initialSelectedBooking]);

  // Real-time listener for Caspla NFC transactions
  useEffect(() => {
    const q = query(collection(db, 'nfc_transactions'), orderBy('dateTime', 'desc'), limit(50));
    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        const list: CasplaNfcTransaction[] = [];
        snapshot.forEach((d) => {
          list.push({ id: d.id, ...d.data() } as CasplaNfcTransaction);
        });
        setTransactions(list);
      },
      (error) => console.warn('Error reading nfc_transactions:', error)
    );
    return () => unsubscribe();
  }, []);

  // Handler: Select a booking from list or search
  const handleSelectBooking = (b: Booking) => {
    setSelectedBooking(b);
    setGtCodeInput(b.gtCode || '');
    setNfcSerial(b.casplaSerial || (b as any)?.nfcWristbandUid || generateCasplaSerial());
    setCurrentBalance(b.pointsBalance !== undefined ? b.pointsBalance : (b.packagePoints || resolveCasplaPoints(b.packageName, b.tourTitle)));
  };

  // Handler: Execute GT Code Top-up (Slide 12-13)
  const handleExecuteGtTopup = async () => {
    setIsProcessing(true);
    try {
      const code = gtCodeInput.trim().toUpperCase() || (selectedBooking?.gtCode || generateGTCode());
      const pointsToAdd = selectedBooking?.packagePoints || resolveCasplaPoints(selectedBooking?.packageName, selectedBooking?.tourTitle);
      const newBal = currentBalance + pointsToAdd;
      const nowIso = new Date().toISOString();
      const staff = auth.currentUser?.displayName || 'Bali Pier Staff (UAT)';

      // 1. Update Booking record in Firestore
      if (selectedBooking) {
        await updateDoc(doc(db, 'bookings', selectedBooking.id), {
          gtCode: code,
          casplaSerial: nfcSerial,
          pointsBalance: newBal,
          packagePoints: pointsToAdd,
          wristbandStatus: 'preloaded',
          updatedAt: serverTimestamp(),
        });
      }

      // 2. Update per-band wristband document (A1 + legacy fallback) with synced Coins & IDR walletBalance
      if (selectedBooking) {
        const wbPatch = {
          gtCode: code,
          casplaSerial: nfcSerial,
          pointsBalance: newBal,
          walletBalance: newBal * NFC_COIN_VALUE_IDR,
          packagePoints: pointsToAdd,
          updatedAt: serverTimestamp(),
        };
        await updateDoc(doc(db, 'rfid_wristbands', `rfid_${selectedBooking.id}-A1`), wbPatch).catch(() => {});
        await updateDoc(doc(db, 'rfid_wristbands', `rfid_${selectedBooking.id}`), wbPatch).catch(() => {});
      }

      // 3. Log Caspla NFC transaction
      const trxData: Omit<CasplaNfcTransaction, 'id'> = {
        dateTime: nowIso,
        category: 'GT_CODE_TOPUP',
        gtCode: code,
        phone: selectedBooking?.customerData?.phone || '',
        nfcCardId: nfcSerial,
        merchant: 'Caspla Bali Pier Office',
        points: pointsToAdd,
        pointsAfter: newBal,
        gtRefNumber: selectedBooking ? `#${selectedBooking.id.slice(-8).toUpperCase()}` : 'POS-TOPUP',
        status: 'SUCCESSFUL',
        remarks: `Topup ${selectedBooking?.packageName || selectedBooking?.tourTitle || 'Booking'} x 1 (${pointsToAdd} PTS)`,
        staffName: staff,
      };
      await addDoc(collection(db, 'nfc_transactions'), trxData);

      setCurrentBalance(newBal);
      setSuccessDetails({
        title: 'Top-up Successful!',
        subtitle: `${pointsToAdd} Points Added`,
        newBalance: newBal,
      });
      setActiveScreen('success');
    } catch (err) {
      console.error('Failed to execute GT Code topup:', err);
      alert('Error during GT Code topup.');
    } finally {
      setIsProcessing(false);
    }
  };

  // Handler: Execute Manual Top-up (Slide 18)
  const handleExecuteManualTopup = async () => {
    if (manualPoints <= 0) return;
    setIsProcessing(true);
    try {
      const nowIso = new Date().toISOString();
      const newBal = currentBalance + manualPoints;
      const staff = auth.currentUser?.displayName || 'Beach Club Cashier';
      const posRef = `POS${Date.now().toString().slice(-10)}`;

      if (selectedBooking) {
        await updateDoc(doc(db, 'bookings', selectedBooking.id), {
          pointsBalance: newBal,
          updatedAt: serverTimestamp(),
        });
        const wbPatch = {
          pointsBalance: newBal,
          walletBalance: newBal * NFC_COIN_VALUE_IDR,
          updatedAt: serverTimestamp(),
        };
        await updateDoc(doc(db, 'rfid_wristbands', `rfid_${selectedBooking.id}-A1`), wbPatch).catch(() => {});
        await updateDoc(doc(db, 'rfid_wristbands', `rfid_${selectedBooking.id}`), wbPatch).catch(() => {});
      }

      // Record transaction
      const trxData: Omit<CasplaNfcTransaction, 'id'> = {
        dateTime: nowIso,
        category: 'MANUAL_TOPUP',
        gtCode: selectedBooking?.gtCode || posRef,
        phone: selectedBooking?.customerData?.phone || '',
        nfcCardId: nfcSerial,
        merchant: 'Caspla Beach Club Cashier',
        points: manualPoints,
        pointsAfter: newBal,
        gtRefNumber: posRef,
        status: 'SUCCESSFUL',
        remarks: `Manual Topup${manualRemarks ? `: ${manualRemarks}` : ''} (${formatPrice(manualPoints * 1000 / 15500)})`,
        staffName: staff,
      };
      await addDoc(collection(db, 'nfc_transactions'), trxData);

      // Post prepaid coin deposit into RFID Wristband Cashless Float (zero revenue double-counting)
      await recordNfcLedgerEvent({
        id: `caspla_topup_${posRef}`,
        bookingId: selectedBooking?.id,
        bandCode: selectedBooking ? `#${selectedBooking.id.slice(-6).toUpperCase()}-A1` : posRef,
        guestName: selectedBooking?.customerData?.fullName || 'Guest',
        kind: 'topup',
        amountIDR: manualPoints * NFC_COIN_VALUE_IDR,
        description: `Cashier Coin Top-Up (+${manualPoints} Coins) — ${posRef}`,
      });

      setCurrentBalance(newBal);
      setSuccessDetails({
        title: 'Manual Top-up Successful!',
        subtitle: `${manualPoints} Points Added`,
        newBalance: newBal,
      });
      setActiveScreen('success');
    } catch (err) {
      console.error('Manual topup error:', err);
      alert('Error executing manual topup.');
    } finally {
      setIsProcessing(false);
    }
  };

  // Handler: Reset Points (Slide 16, 20)
  const handleExecuteResetPoints = async () => {
    setIsProcessing(true);
    try {
      const nowIso = new Date().toISOString();
      const clearedPoints = currentBalance;
      const staff = auth.currentUser?.displayName || 'Penida Cashier Staff';

      if (selectedBooking) {
        await updateDoc(doc(db, 'bookings', selectedBooking.id), {
          pointsBalance: 0,
          wristbandStatus: 'returned',
          updatedAt: serverTimestamp(),
        });
        const zeroPatch = {
          pointsBalance: 0,
          walletBalance: 0,
          status: 'returned',
          updatedAt: serverTimestamp(),
        };
        await updateDoc(doc(db, 'rfid_wristbands', `rfid_${selectedBooking.id}-A1`), zeroPatch).catch(() => {});
        await updateDoc(doc(db, 'rfid_wristbands', `rfid_${selectedBooking.id}`), zeroPatch).catch(() => {});
        if (clearedPoints > 0) {
          await recordNfcLedgerEvent({
            id: `caspla_refund_${selectedBooking.id}_${Date.now()}`,
            bookingId: selectedBooking.id,
            bandCode: `#${selectedBooking.id.slice(-6).toUpperCase()}-A1`,
            guestName: selectedBooking.customerData?.fullName || 'Guest',
            kind: 'withdrawal',
            amountIDR: clearedPoints * NFC_COIN_VALUE_IDR,
            description: `Band Return Reimbursement (-${clearedPoints} Coins)`,
          }).catch(() => {});
        }
      }

      const trxData: Omit<CasplaNfcTransaction, 'id'> = {
        dateTime: nowIso,
        category: 'RESET',
        gtCode: selectedBooking?.gtCode || 'RESET-CODE',
        phone: selectedBooking?.customerData?.phone || '',
        nfcCardId: nfcSerial,
        merchant: 'Caspla Penida Beach Club',
        points: -clearedPoints,
        pointsAfter: 0,
        status: 'SUCCESSFUL',
        remarks: 'Points Reset (Wristband Returned)',
        staffName: staff,
      };
      await addDoc(collection(db, 'nfc_transactions'), trxData);

      setCurrentBalance(0);
      setSuccessDetails({
        title: 'Points Reset Successfully!',
        subtitle: `${clearedPoints} Points Cleared (Wristband Returned)`,
        newBalance: 0,
      });
      setActiveScreen('success');
    } catch (err) {
      console.error('Reset points error:', err);
      alert('Error resetting wristband points.');
    } finally {
      setIsProcessing(false);
    }
  };

  // Handler: Refund as Transaction
  const handleExecuteRefund = async () => {
    if (currentBalance <= 0) return;
    setIsProcessing(true);
    try {
      const nowIso = new Date().toISOString();
      const refundPoints = currentBalance;
      const refundAmountIdr = refundPoints * 1000;
      const refundAmountUsd = Number((refundAmountIdr / 15500).toFixed(2));
      const staff = auth.currentUser?.displayName || 'Penida Cashier Staff';

      if (selectedBooking) {
        await updateDoc(doc(db, 'bookings', selectedBooking.id), {
          pointsBalance: 0,
          wristbandStatus: 'refunded',
          updatedAt: serverTimestamp(),
        });
        const zeroPatch = {
          pointsBalance: 0,
          walletBalance: 0,
          status: 'returned',
          updatedAt: serverTimestamp(),
        };
        await updateDoc(doc(db, 'rfid_wristbands', `rfid_${selectedBooking.id}-A1`), zeroPatch).catch(() => {});
        await updateDoc(doc(db, 'rfid_wristbands', `rfid_${selectedBooking.id}`), zeroPatch).catch(() => {});
      }

      const trxData: Omit<CasplaNfcTransaction, 'id'> = {
        dateTime: nowIso,
        category: 'REFUND',
        gtCode: selectedBooking?.gtCode || 'REFUND-TRX',
        phone: selectedBooking?.customerData?.phone || '',
        nfcCardId: nfcSerial,
        merchant: 'Caspla Beach Club Cashier',
        points: -refundPoints,
        pointsAfter: 0,
        status: 'SUCCESSFUL',
        remarks: `Cash Refund: Rp ${refundAmountIdr.toLocaleString('id-ID')} ($${refundAmountUsd})`,
        staffName: staff,
      };
      await addDoc(collection(db, 'nfc_transactions'), trxData);

      // Debit Guest Prepaid Float on unused Coin reimbursement
      await recordNfcLedgerEvent({
        id: `caspla_refund_tx_${Date.now()}`,
        bookingId: selectedBooking?.id,
        bandCode: selectedBooking ? `#${selectedBooking.id.slice(-6).toUpperCase()}-A1` : `REF-${Date.now().toString().slice(-6)}`,
        guestName: selectedBooking?.customerData?.fullName || 'Guest',
        kind: 'withdrawal',
        amountIDR: refundAmountIdr,
        description: `Unused Coins Refund (-${refundPoints} Coins) — ${selectedBooking?.customerData?.fullName || 'Guest'}`,
      });

      setCurrentBalance(0);
      setSuccessDetails({
        title: 'Refund Processed!',
        subtitle: `Rp ${refundAmountIdr.toLocaleString('id-ID')} (${refundPoints} pts refunded)`,
        newBalance: 0,
      });
      setActiveScreen('success');
    } catch (err) {
      console.error('Refund error:', err);
      alert('Error processing refund transaction.');
    } finally {
      setIsProcessing(false);
    }
  };

  return (
    <div className="flex flex-col xl:flex-row gap-6">
      {/* LEFT: Handheld Terminal UI (Faithful replica of Caspla Device in Slides 12, 13, 18, 20) */}
      <div className="w-full xl:w-[380px] shrink-0 mx-auto">
        {/* Realistic Mobile Device Frame */}
        <div className="bg-slate-900 rounded-[38px] p-3 shadow-2xl border-4 border-slate-700 max-w-[340px] mx-auto overflow-hidden">
          {/* Hardware Speaker & Camera Notch */}
          <div className="w-28 h-4 bg-slate-800 rounded-b-xl mx-auto flex items-center justify-center gap-2 mb-2">
            <div className="w-2 h-2 rounded-full bg-slate-700" />
            <div className="w-8 h-1 rounded-full bg-slate-700" />
          </div>

          {/* Screen Content */}
          <div className="bg-slate-100 rounded-[28px] overflow-hidden min-h-[580px] flex flex-col font-sans text-slate-800 shadow-inner">
            {/* Mobile Status Bar */}
            <div className="bg-slate-900 text-white px-4 py-1.5 flex items-center justify-between text-[11px] font-mono">
              <span>11:32 PM</span>
              <div className="flex items-center gap-2 text-[10px]">
                <span className="flex items-center gap-0.5"><Icons.Wifi className="h-3 w-3" /> 4G</span>
                <span>72%</span>
              </div>
            </div>

            {/* Mobile Header */}
            <div className="bg-slate-900 text-white px-4 py-2.5 flex items-center justify-between border-b border-slate-800">
              <span className="text-xs font-bold tracking-tight">Top-up Mode</span>
              <button className="text-slate-400 hover:text-white">
                <Icons.Settings className="h-4 w-4" />
              </button>
            </div>

            {/* SCREEN 1: MAIN TOP-UP DASHBOARD (Slide 13, 18, 20) */}
            {activeScreen === 'main' && (
              <div className="flex-1 p-4 flex flex-col justify-between space-y-4">
                {/* Balance Card */}
                <div className="bg-gradient-to-br from-slate-900 via-blue-950 to-slate-900 text-white p-5 rounded-2xl shadow-md space-y-1">
                  <div className="flex items-center justify-between text-slate-400 text-xs font-mono">
                    <span>{nfcSerial}</span>
                    <span className="flex items-center gap-1 text-emerald-400 text-[10px] font-bold">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                      NFC Active
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-300 font-medium">Current balance</div>
                  <div className="flex items-baseline gap-1 pt-1">
                    <span className="text-2xl font-bold font-mono tracking-tight text-white">
                      {currentBalance}
                    </span>
                    <span className="text-sm font-bold text-blue-300">pts</span>
                  </div>
                </div>

                {/* Status & History Bar */}
                <div className="flex items-center justify-between px-1 text-xs">
                  <span className="flex items-center gap-1.5 font-bold text-emerald-700 bg-emerald-100 px-2 py-0.5 rounded-md text-[11px]">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-600" />
                    Online
                  </span>
                  <button
                    onClick={() => setActiveScreen('history')}
                    className="flex items-center gap-1 text-slate-600 hover:text-slate-900 font-bold text-[11px] cursor-pointer"
                  >
                    <Icons.FileText className="h-3.5 w-3.5 text-blue-600" />
                    <span>Transaction History</span>
                  </button>
                </div>

                {/* Primary Action Buttons (Matching Caspla Device layout) */}
                <div className="space-y-2.5 pt-2">
                  <button
                    onClick={() => setActiveScreen('gt_topup')}
                    className="w-full py-3.5 px-4 bg-primary hover:bg-primary-hover active:scale-98 text-white rounded-xl text-xs font-semibold transition-all flex items-center justify-center gap-2 cursor-pointer shadow-md"
                  >
                    <Icons.QrCode className="h-4 w-4" />
                    <span>GT Code Top-up</span>
                  </button>

                  <button
                    onClick={() => setActiveScreen('manual_topup')}
                    className="w-full py-3 px-4 bg-slate-800 hover:bg-slate-700 active:scale-98 text-white rounded-xl text-xs font-semibold transition-all flex items-center justify-center gap-2 cursor-pointer shadow-xs"
                  >
                    <Icons.PlusCircle className="h-4 w-4" />
                    <span>Manual Top-up</span>
                  </button>

                  <button
                    onClick={() => setActiveScreen('reset_confirm')}
                    className="w-full py-3 px-4 bg-white hover:bg-rose-50 border border-rose-200 text-rose-700 rounded-xl text-xs font-semibold transition-all flex items-center justify-center gap-2 cursor-pointer shadow-xs"
                  >
                    <Icons.RotateCcw className="h-4 w-4" />
                    <span>Reset Points</span>
                  </button>

                  {currentBalance > 0 && (
                    <button
                      onClick={() => setActiveScreen('refund_confirm')}
                      className="w-full py-2.5 px-4 bg-brand-amber hover:bg-amber-700 text-white rounded-xl text-xs font-semibold transition-all flex items-center justify-center gap-1.5 cursor-pointer shadow-xs"
                    >
                      <Icons.DollarSign className="h-4 w-4" />
                      <span>Refund as Transaction</span>
                    </button>
                  )}
                </div>

                <button
                  onClick={() => onClose && onClose()}
                  className="w-full py-2.5 text-center text-xs font-bold text-slate-500 hover:text-slate-800"
                >
                  Done
                </button>
              </div>
            )}

            {/* SCREEN 2: CONFIRM GT CODE TOP-UP (Slide 13) */}
            {activeScreen === 'gt_topup' && (
              <div className="flex-1 p-5 flex flex-col justify-between">
                <div className="space-y-4">
                  <div className="text-center space-y-1">
                    <h3 className="text-sm font-black text-slate-900">Confirm Top-up</h3>
                    <p className="text-[11px] text-slate-500">Scan or match GlobalTix E-Voucher code</p>
                  </div>

                  <div className="bg-white p-3 rounded-xl border border-slate-200 space-y-2">
                    <label className="text-[10px] font-bold text-slate-500 uppercase">GT Confirmation Code</label>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        placeholder="Enter booking / voucher code"
                        value={gtCodeInput}
                        onChange={(e) => setGtCodeInput(e.target.value.toUpperCase())}
                        className="w-full font-mono font-black text-sm px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg outline-none uppercase"
                      />
                    </div>
                  </div>

                  <div className="bg-white p-3.5 rounded-xl border border-slate-200 space-y-2 text-xs">
                    <div className="flex justify-between text-slate-500">
                      <span>Points to add</span>
                      <strong className="text-slate-900 font-mono text-sm">
                        {selectedBooking?.packagePoints || resolveCasplaPoints(selectedBooking?.packageName, selectedBooking?.tourTitle)} pts
                      </strong>
                    </div>
                    <div className="flex justify-between text-slate-500">
                      <span>Phone Number</span>
                      <span className="font-mono font-medium">{selectedBooking?.customerData?.phone || '—'}</span>
                    </div>
                    <div className="flex justify-between text-slate-500">
                      <span>Wristband NFC</span>
                      <span className="font-mono font-bold text-purple-700">{nfcSerial || 'Unpaired'}</span>
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 pt-4">
                  <button
                    onClick={() => setActiveScreen('main')}
                    className="py-3 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-xs font-black transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={handleExecuteGtTopup}
                    disabled={isProcessing}
                    className="py-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-black transition-colors disabled:opacity-50 flex items-center justify-center gap-1"
                  >
                    {isProcessing ? <Icons.Loader2 className="h-4 w-4 animate-spin" /> : 'Confirm'}
                  </button>
                </div>
              </div>
            )}

            {/* SCREEN 3: MANUAL TOP-UP (Slide 18) */}
            {activeScreen === 'manual_topup' && (
              <div className="flex-1 p-5 flex flex-col justify-between">
                <div className="space-y-4">
                  <div className="text-center space-y-1">
                    <h3 className="text-sm font-black text-slate-900">Manual Top-up</h3>
                    <p className="text-[11px] text-slate-500">Beach club walk-in points loader</p>
                  </div>

                  <div className="bg-white p-3.5 rounded-xl border border-slate-200 space-y-2">
                    <label className="text-[10px] font-bold text-slate-500 uppercase">Top-up points</label>
                    <input
                      type="number"
                      step="50"
                      value={manualPoints}
                      onChange={(e) => setManualPoints(Number(e.target.value))}
                      className="w-full font-mono font-black text-base px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg outline-none"
                    />
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {[100, 200, 350, 1000, 1500].map((pt) => (
                        <button
                          key={pt}
                          onClick={() => setManualPoints(pt)}
                          className="px-2 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-[10px] font-bold text-slate-700 font-mono"
                        >
                          +{pt}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="bg-white p-3 rounded-xl border border-slate-200 space-y-1.5">
                    <label className="text-[10px] font-bold text-slate-500 uppercase">Remarks / POS Ref</label>
                    <input
                      type="text"
                      value={manualRemarks}
                      onChange={(e) => setManualRemarks(e.target.value)}
                      className="w-full text-xs px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg outline-none"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 pt-4">
                  <button
                    onClick={() => setActiveScreen('main')}
                    className="py-3 bg-slate-300 hover:bg-slate-400 text-slate-800 rounded-xl text-xs font-black"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={handleExecuteManualTopup}
                    disabled={isProcessing}
                    className="py-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-black flex items-center justify-center gap-1"
                  >
                    {isProcessing ? <Icons.Loader2 className="h-4 w-4 animate-spin" /> : 'Confirm'}
                  </button>
                </div>
              </div>
            )}

            {/* SCREEN 4: RESET POINTS CONFIRMATION (Slide 20) */}
            {activeScreen === 'reset_confirm' && (
              <div className="flex-1 p-5 flex flex-col justify-between text-center">
                <div className="space-y-4">
                  <div className="w-14 h-14 bg-rose-100 text-rose-600 rounded-full flex items-center justify-center mx-auto">
                    <Icons.AlertTriangle className="h-7 w-7" />
                  </div>
                  <div>
                    <span className="text-2xl font-bold font-mono text-slate-900 block">{currentBalance}</span>
                    <span className="text-xs font-bold text-slate-500 uppercase tracking-wider">Remaining Points</span>
                  </div>

                  <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 font-medium">
                    Are you sure you want to reset and clear the remaining points?
                    <p className="text-[10px] text-rose-600 mt-1 font-normal">
                      NOTE: This will zero out the existing remaining points from this Card/Account.
                    </p>
                  </div>
                </div>

                <div className="space-y-2 pt-4">
                  <button
                    onClick={handleExecuteResetPoints}
                    disabled={isProcessing}
                    className="w-full py-3 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-xs font-black transition-colors"
                  >
                    {isProcessing ? 'Resetting...' : 'Confirm Reset'}
                  </button>
                  <button
                    onClick={() => setActiveScreen('main')}
                    className="w-full py-2.5 text-xs font-bold text-slate-500"
                  >
                    Back
                  </button>
                </div>
              </div>
            )}

            {/* SCREEN 5: REFUND AS TRANSACTION (Slide 22) */}
            {activeScreen === 'refund_confirm' && (
              <div className="flex-1 p-5 flex flex-col justify-between text-center">
                <div className="space-y-3">
                  <div className="w-12 h-12 bg-red-100 text-red-600 rounded-full flex items-center justify-center mx-auto">
                    <Icons.DollarSign className="h-6 w-6" />
                  </div>
                  <h3 className="text-sm font-black text-slate-900">Process Cash Refund</h3>
                  <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-xs text-red-700 space-y-1">
                    <div className="text-base font-bold font-mono text-red-800">
                      Rp {(currentBalance * 1000).toLocaleString('id-ID')}
                    </div>
                    <div className="text-[10px] text-red-600 font-bold">
                      ({currentBalance} points refunded @ Rp 1,000/pt)
                    </div>
                  </div>
                  <p className="text-[11px] text-slate-500">
                    Refund will be credited in cash to guest and synchronized to Double-Entry Accounting Ledger.
                  </p>
                </div>

                <div className="space-y-2 pt-4">
                  <button
                    onClick={handleExecuteRefund}
                    disabled={isProcessing}
                    className="w-full py-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-black"
                  >
                    {isProcessing ? 'Processing Refund...' : 'Pay Cash & Zero Band'}
                  </button>
                  <button
                    onClick={() => setActiveScreen('main')}
                    className="w-full py-2 text-xs font-bold text-slate-500"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {/* SCREEN 6: GREEN SUCCESS SCREEN (Slide 13, 18, 20) */}
            {activeScreen === 'success' && (
              <div className="flex-1 p-6 bg-emerald-600 text-white flex flex-col justify-between items-center text-center animate-in fade-in">
                <div className="my-auto space-y-4">
                  <div className="w-20 h-20 bg-white/20 rounded-full flex items-center justify-center mx-auto border-2 border-white/40">
                    <Icons.Check className="h-10 w-10 text-white" />
                  </div>
                  <div>
                    <h3 className="text-xl font-black">{successDetails?.title}</h3>
                    <p className="text-xs text-emerald-100 mt-1">{successDetails?.subtitle}</p>
                  </div>
                  <div className="bg-white/10 px-4 py-2 rounded-xl text-xs font-mono font-bold">
                    New Balance: {successDetails?.newBalance} points
                  </div>
                </div>

                <button
                  onClick={() => setActiveScreen('main')}
                  className="w-full py-3 bg-white hover:bg-emerald-50 text-emerald-800 rounded-xl text-xs font-black shadow-md cursor-pointer"
                >
                  Done
                </button>
              </div>
            )}

            {/* SCREEN 7: TRANSACTION HISTORY (Slide 16, 20) */}
            {activeScreen === 'history' && (
              <div className="flex-1 p-4 flex flex-col justify-between overflow-hidden">
                <div className="flex items-center justify-between pb-2 border-b border-slate-200">
                  <h4 className="text-xs font-black text-slate-800">Transaction History</h4>
                  <button onClick={() => setActiveScreen('main')} className="text-xs font-bold text-blue-600">
                    Close
                  </button>
                </div>

                <div className="flex-1 overflow-y-auto space-y-2 py-2 pr-1 no-scrollbar">
                  {transactions.slice(0, 10).map((t) => (
                    <div key={t.id} className="bg-white p-2.5 rounded-xl border border-slate-200 text-[11px] space-y-1">
                      <div className="flex items-center justify-between font-mono">
                        <span className="font-bold text-slate-800">{t.category}</span>
                        <span className={t.points > 0 ? 'text-emerald-600 font-black' : 'text-rose-600 font-black'}>
                          {t.points > 0 ? `+${t.points}` : t.points} pts
                        </span>
                      </div>
                      <div className="text-[10px] text-slate-500 truncate">{t.remarks}</div>
                      <div className="flex items-center justify-between text-[9px] text-slate-400 font-mono">
                        <span>{new Date(t.dateTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                        <span>Bal: {t.pointsAfter}</span>
                      </div>
                    </div>
                  ))}
                </div>

                <button
                  onClick={() => setActiveScreen('main')}
                  className="w-full py-2.5 bg-primary hover:bg-primary-hover text-white rounded-xl text-xs font-semibold cursor-pointer transition-colors"
                >
                  Back to Terminal
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* RIGHT: Booking Selector & Quick Lookup Helper */}
      <div className="flex-1 bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-200 pb-4">
          <div>
            <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Icons.Compass className="h-5 w-5 text-primary" />
              Caspla Pier Office &amp; Beach Club Cashier Dispatch
            </h3>
            <p className="text-xs text-slate-500">
              Select a reservation from tomorrow's manifest or today's arrivals to pair and preload NFC wristbands.
            </p>
          </div>

          <div className="relative w-full sm:w-60">
            <Icons.Search className="h-3.5 w-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              placeholder="Search guest, GT code, ref..."
              value={searchFilter}
              onChange={(e) => setSearchFilter(e.target.value)}
              className="w-full pl-8 pr-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs font-medium outline-none focus:border-primary"
            />
          </div>
        </div>

        {/* Bookings Manifest Table */}
        <div className="overflow-x-auto border border-slate-200 rounded-xl max-h-[480px]">
          <table className="w-full text-left text-xs border-collapse tabular-nums">
            <thead className="bg-slate-50 text-slate-500 font-semibold text-[11px] uppercase tracking-wider sticky top-0 border-b border-slate-200 z-10">
              <tr>
                <th className="p-3 pl-4">GT Code / Ref</th>
                <th className="p-3">Lead Guest</th>
                <th className="p-3">Package / Tour</th>
                <th className="p-3 text-center">Package Pts</th>
                <th className="p-3 text-center">NFC Serial</th>
                <th className="p-3 text-center">Balance</th>
                <th className="p-3 text-right pr-4">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {bookings
                .filter((b) => {
                  if (!searchFilter.trim()) return true;
                  const q = searchFilter.toLowerCase();
                  return (
                    b.id.toLowerCase().includes(q) ||
                    (b.gtCode || '').toLowerCase().includes(q) ||
                    b.customerData.fullName.toLowerCase().includes(q) ||
                    (b.casplaSerial || '').toLowerCase().includes(q) ||
                    b.tourTitle.toLowerCase().includes(q)
                  );
                })
                .map((b) => {
                  const pts = b.packagePoints || resolveCasplaPoints(b.packageName, b.tourTitle);
                  const isSelected = selectedBooking?.id === b.id;
                  const gtCode = b.gtCode || `#${b.id.slice(-8).toUpperCase()}`;

                  return (
                    <tr
                      key={b.id}
                      className={`hover:bg-slate-50/80 transition-colors cursor-pointer ${
                        isSelected ? 'bg-brand-soft/60 border-l-4 border-l-primary' : ''
                      }`}
                      onClick={() => handleSelectBooking(b)}
                    >
                      <td className="p-3 pl-4">
                        <span className="font-mono font-bold text-slate-900 block">{gtCode}</span>
                        <span className="text-[11px] text-slate-400 font-mono">#{b.id.slice(-8).toUpperCase()}</span>
                      </td>
                      <td className="p-3">
                        <span className="font-semibold text-slate-900 block leading-tight">{b.customerData.fullName}</span>
                        <span className="text-[11px] text-slate-400 font-mono">{b.customerData.phone}</span>
                      </td>
                      <td className="p-3">
                        <span className="font-medium text-slate-800 block truncate max-w-[200px]">
                          {b.tourTitle}
                        </span>
                        <span className="text-[11px] font-semibold text-primary block">
                          {b.packageName || 'Standard Pass'}
                        </span>
                      </td>
                      <td className="p-3 text-center font-mono font-bold text-slate-900">
                        {pts} pts
                      </td>
                      <td className="p-3 text-center font-mono text-slate-700 font-medium text-[11px]">
                        {b.casplaSerial || b.rfidUid || (b as any).nfcWristbandUid || 'Not Paired'}
                      </td>
                      <td className="p-3 text-center">
                        <span className={`inline-flex px-2 py-0.5 rounded font-mono text-[11px] font-semibold ${
                          (b.pointsBalance || 0) > 0 ? 'bg-emerald-50 text-emerald-800 border border-emerald-200' : 'bg-slate-100 text-slate-600'
                        }`}>
                          {b.pointsBalance !== undefined ? b.pointsBalance : pts} pts
                        </span>
                      </td>
                      <td className="p-3 text-right pr-4">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            handleSelectBooking(b);
                            setActiveScreen('gt_topup');
                          }}
                          className="px-3 py-1.5 bg-primary hover:bg-primary-hover text-white rounded-lg text-xs font-semibold transition-colors cursor-pointer shadow-2xs"
                        >
                          Top-up
                        </button>
                      </td>
                    </tr>
                  );
                })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
