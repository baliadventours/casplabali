import React, { useEffect, useState } from 'react';
import {
  collection,
  doc,
  updateDoc,
  serverTimestamp,
  addDoc,
} from 'firebase/firestore';
import { db, auth } from '../../lib/firebase';
import { Booking, CasplaNfcTransaction } from '../../types';
import { NfcCatalogProduct, NFC_COIN_VALUE_IDR, useLiveNfcCatalog } from './nfcHubHelpers';
import { recordNfcLedgerEvent } from '../../plugins/PluginContext';
import * as Icons from 'lucide-react';

interface CasplaActivityScannerProps {
  bookings: Booking[];
  onClose?: () => void;
}

export default function CasplaActivityScanner({
  bookings,
  onClose,
}: CasplaActivityScannerProps) {
  const { products: liveStations, loading: catalogLoading } = useLiveNfcCatalog();
  const [selectedStation, setSelectedStation] = useState<NfcCatalogProduct | null>(null);

  useEffect(() => {
    if (!selectedStation && liveStations.length > 0) {
      setSelectedStation(liveStations[0]);
    } else if (
      selectedStation &&
      liveStations.length > 0 &&
      !liveStations.some((s) => s.id === selectedStation.id)
    ) {
      setSelectedStation(liveStations[0]);
    }
  }, [liveStations, selectedStation]);

  // Active terminal screen
  const [scannerState, setScannerState] = useState<'idle' | 'confirm' | 'approved' | 'denied'>('idle');
  const [targetBooking, setTargetBooking] = useState<Booking | null>(bookings[0] || null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [approvedDetails, setApprovedDetails] = useState<{
    stationName: string;
    pointsDeducted: number;
    newBalance: number;
    guestName: string;
    serial: string;
  } | null>(null);

  // Trigger NFC Tap on Device
  const handleInitiateTap = (bookingToTap?: Booking) => {
    const b = bookingToTap || targetBooking;
    if (!b) {
      alert('Please select a traveler or tap an NFC wristband first.');
      return;
    }
    if (!selectedStation) {
      alert('No live activity products loaded yet.');
      return;
    }
    setTargetBooking(b);
    setScannerState('confirm');
  };

  // Confirm Point Deduction
  const handleConfirmDeduction = async () => {
    if (!targetBooking || !selectedStation) return;
    setIsProcessing(true);

    try {
      const currentPts =
        targetBooking.pointsBalance !== undefined
          ? targetBooking.pointsBalance
          : targetBooking.packagePoints || 0;
      const ptsToDeduct = selectedStation.pointsCost;

      // Check for sufficient points
      if (currentPts < ptsToDeduct) {
        setScannerState('denied');
        setIsProcessing(false);
        return;
      }

      const newBal = currentPts - ptsToDeduct;
      const nowIso = new Date().toISOString();
      const staff = auth.currentUser?.displayName || `${selectedStation.name} Operator`;
      const serial =
        targetBooking.casplaSerial ||
        targetBooking.rfidUid ||
        (targetBooking as any).nfcWristbandUid ||
        targetBooking.id.slice(-8).toUpperCase();
      const gt = targetBooking.gtCode || targetBooking.id.slice(-8).toUpperCase();

      // 1. Update Booking points in Firestore
      await updateDoc(doc(db, 'bookings', targetBooking.id), {
        pointsBalance: newBal,
        updatedAt: serverTimestamp(),
      });

      // 2. Update linked per-band wristband document (A1 + legacy fallback) with synced Coins & IDR walletBalance
      const wbPatch = {
        pointsBalance: newBal,
        walletBalance: newBal * NFC_COIN_VALUE_IDR,
        updatedAt: serverTimestamp(),
      };
      await updateDoc(doc(db, 'rfid_wristbands', `rfid_${targetBooking.id}-A1`), wbPatch).catch(() => {});
      await updateDoc(doc(db, 'rfid_wristbands', `rfid_${targetBooking.id}`), wbPatch).catch(() => {});

      // 3. Log Caspla DEDUCT transaction
      const trxData: Omit<CasplaNfcTransaction, 'id'> = {
        dateTime: nowIso,
        category: 'DEDUCT',
        gtCode: gt,
        phone: targetBooking.customerData?.phone || '',
        nfcCardId: serial,
        merchant: 'Caspla Beach Club Watersports',
        points: -ptsToDeduct,
        pointsAfter: newBal,
        gtRefNumber: `#${targetBooking.id.slice(-8).toUpperCase()}`,
        status: 'SUCCESSFUL',
        remarks: `Redemption: ${selectedStation.name}`,
        staffName: staff,
      };
      await addDoc(collection(db, 'nfc_transactions'), trxData);

      // 4. Settle Float -> Earned Cashless Revenue in Accounting (zero double-counting)
      await recordNfcLedgerEvent({
        id: `caspla_act_${targetBooking.id}_${Date.now()}`,
        bookingId: targetBooking.id,
        bandCode: `#${targetBooking.id.slice(-6).toUpperCase()}-A1`,
        guestName: targetBooking.customerData?.fullName || 'Guest',
        kind: 'purchase_revenue',
        amountIDR: ptsToDeduct * NFC_COIN_VALUE_IDR,
        description: `Activity Scanner: ${selectedStation.name} (-${ptsToDeduct} Coins)`,
      }).catch(() => {});

      setApprovedDetails({
        stationName: selectedStation.name,
        pointsDeducted: ptsToDeduct,
        newBalance: newBal,
        guestName: targetBooking.customerData.fullName,
        serial,
      });

      setScannerState('approved');
    } catch (err) {
      console.error('Error redeeming activity points:', err);
      alert('Failed to deduct points. Check network or permissions.');
    } finally {
      setIsProcessing(false);
    }
  };

  return (
    <div className="flex flex-col xl:flex-row gap-6">
      {/* LEFT: Handheld NFC Redemption Device (Faithful to Slide 15 & 19) */}
      <div className="w-full xl:w-[380px] shrink-0 mx-auto">
        <div className="bg-slate-900 rounded-[38px] p-3 shadow-2xl border-4 border-slate-700 max-w-[340px] mx-auto overflow-hidden">
          {/* Top Notch */}
          <div className="w-28 h-4 bg-slate-800 rounded-b-xl mx-auto flex items-center justify-center gap-2 mb-2">
            <div className="w-2 h-2 rounded-full bg-slate-700" />
            <div className="w-8 h-1 rounded-full bg-slate-700" />
          </div>

          <div className="bg-slate-950 rounded-[28px] overflow-hidden min-h-[580px] flex flex-col font-sans text-white shadow-inner">
            {/* Status Bar */}
            <div className="px-4 py-1.5 flex items-center justify-between text-[11px] font-mono text-slate-400">
              <span>7:18 PM</span>
              <div className="flex items-center gap-2 text-[10px]">
                <span className="flex items-center gap-0.5"><Icons.Wifi className="h-3 w-3" /> Online</span>
                <span>100%</span>
              </div>
            </div>

            {/* Header: Redemption Mode */}
            <div className="px-4 py-2 bg-slate-900 border-b border-slate-800 flex items-center justify-between text-xs font-bold text-slate-200">
              <span className="flex items-center gap-1.5">
                <Icons.Radio className="h-4 w-4 text-emerald-400 animate-pulse" />
                Redemption Mode
              </span>
              <button className="text-slate-400 hover:text-white">
                <Icons.Settings className="h-4 w-4" />
              </button>
            </div>

            {/* SCREEN 1: IDLE WAITING FOR TAP */}
            {scannerState === 'idle' && (
              <div className="flex-1 p-6 flex flex-col justify-between items-center text-center">
                <div className="space-y-4 my-auto w-full">
                  <div className="text-sm font-semibold text-slate-300">
                    Welcome to
                  </div>
                  <h2 className="text-2xl font-black text-white tracking-tight uppercase">
                    {selectedStation?.name || (catalogLoading ? 'Loading Catalog...' : 'No Station Selected')}
                  </h2>

                  {/* Big Required Points Box */}
                  <div className="py-4">
                    <span className="text-6xl font-black font-mono text-white block leading-none">
                      {selectedStation?.pointsCost ?? 0}
                    </span>
                    <span className="text-sm font-bold text-slate-400 block mt-1">
                      pts to enter
                    </span>
                  </div>

                  <div className="inline-flex items-center gap-1.5 bg-emerald-950 text-emerald-400 border border-emerald-800 px-3 py-1 rounded-full text-xs font-mono font-bold">
                    <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                    Online · Ready to Tap
                  </div>
                </div>

                <div className="w-full space-y-3">
                  {/* Big Tap to Enter NFC wave button */}
                  <button
                    onClick={() => handleInitiateTap()}
                    disabled={!selectedStation}
                    className="w-full py-4 bg-primary hover:bg-primary-hover active:scale-95 text-white rounded-2xl text-sm font-bold transition-all flex items-center justify-center gap-2 cursor-pointer shadow-lg disabled:opacity-40"
                  >
                    <Icons.Radio className="h-5 w-5" />
                    <span>Tap to Enter</span>
                  </button>

                  <div className="text-[10px] text-slate-500 font-mono">
                    Hold NFC wristband against rear reader
                  </div>
                </div>
              </div>
            )}

            {/* SCREEN 2: CONFIRM POINT REDEMPTION MODAL */}
            {scannerState === 'confirm' && selectedStation && (
              <div className="flex-1 p-5 bg-slate-900/90 flex flex-col justify-end">
                <div className="bg-white rounded-2xl p-5 text-slate-900 text-center space-y-4 shadow-2xl animate-in slide-in-from-bottom duration-200">
                  <div className="space-y-1">
                    <div className="text-xs font-semibold text-slate-500">Welcome to</div>
                    <h3 className="text-lg font-black text-slate-900 uppercase">
                      {selectedStation.name}
                    </h3>
                  </div>

                  <div className="p-3 bg-slate-100 rounded-xl space-y-1">
                    <p className="text-xs text-slate-600 font-medium">You are about to redeem</p>
                    <h4 className="text-base font-black text-slate-900 uppercase">
                      {selectedStation.name}
                    </h4>
                    <p className="text-xs font-bold text-rose-600">
                      This will deduct {selectedStation.pointsCost} points
                    </p>
                  </div>

                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <button
                      onClick={() => setScannerState('idle')}
                      className="py-2.5 rounded-xl border border-slate-300 text-slate-700 font-bold text-xs hover:bg-slate-50"
                    >
                      Cancel
                    </button>
                    <button
                      onClick={handleConfirmDeduction}
                      disabled={isProcessing}
                      className="py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-black text-xs shadow-md disabled:opacity-50 flex items-center justify-center gap-1"
                    >
                      {isProcessing ? <Icons.Loader2 className="h-4 w-4 animate-spin" /> : 'Confirm'}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* SCREEN 3: GREEN ENTRY APPROVED SCREEN (Slide 15, 19) */}
            {scannerState === 'approved' && approvedDetails && (
              <div className="flex-1 bg-emerald-600 text-white p-6 flex flex-col justify-between items-center text-center animate-in zoom-in-95 duration-200">
                <div className="space-y-4 my-auto w-full">
                  <div className="w-20 h-20 bg-white/20 rounded-full flex items-center justify-center mx-auto border-2 border-white/40">
                    <Icons.Check className="h-10 w-10 text-white" />
                  </div>

                  <h2 className="text-2xl font-black uppercase tracking-tight">
                    Entry Approved!
                  </h2>

                  <div className="space-y-0.5">
                    <div className="text-xs font-medium text-emerald-100">Welcome to</div>
                    <div className="text-lg font-bold text-white uppercase">{approvedDetails.stationName}</div>
                  </div>

                  <div className="bg-white/10 p-3 rounded-xl space-y-1 text-xs">
                    <div className="text-emerald-100">{approvedDetails.pointsDeducted} pts deducted</div>
                    <div className="font-bold text-sm font-mono text-white">
                      Current Balance : {approvedDetails.newBalance} pts
                    </div>
                  </div>

                  <div className="text-[10px] font-mono text-emerald-200">
                    Guest: {approvedDetails.guestName} ({approvedDetails.serial})
                  </div>
                </div>

                <button
                  onClick={() => setScannerState('idle')}
                  className="w-full py-3 bg-white hover:bg-emerald-50 text-emerald-800 rounded-xl text-xs font-black shadow-md cursor-pointer"
                >
                  Done
                </button>
              </div>
            )}

            {/* SCREEN 4: DENIED INSUFFICIENT POINTS */}
            {scannerState === 'denied' && (
              <div className="flex-1 bg-rose-700 text-white p-6 flex flex-col justify-between items-center text-center animate-in zoom-in-95 duration-200">
                <div className="space-y-4 my-auto w-full">
                  <div className="w-20 h-20 bg-white/20 rounded-full flex items-center justify-center mx-auto border-2 border-white/40">
                    <Icons.X className="h-10 w-10 text-white" />
                  </div>

                  <h2 className="text-2xl font-black uppercase tracking-tight">
                    Entry Denied!
                  </h2>

                  <div className="p-3 bg-white/10 rounded-xl space-y-1 text-xs">
                    <div>Insufficient Points for {selectedStation?.name || 'selected item'}</div>
                    <div className="font-bold font-mono text-sm">
                      Requires {selectedStation?.pointsCost ?? 0} pts
                    </div>
                  </div>

                  <p className="text-xs text-rose-100">
                    Guest should top up wristband at the Beach Club Cashier.
                  </p>
                </div>

                <button
                  onClick={() => setScannerState('idle')}
                  className="w-full py-3 bg-white hover:bg-rose-50 text-rose-800 rounded-xl text-xs font-black shadow-md cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* RIGHT: Station Selector & Passenger Tap Simulator */}
      <div className="flex-1 bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-5">
        <div>
          <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <Icons.Waves className="h-5 w-5 text-primary" />
            Nusa Penida Beach Club Activity Checkpoints
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Switch the scanner terminal to any station or tap on any arriving guest to test live deduction.
          </p>
        </div>

        {/* Station Selectors Grid */}
        <div className="space-y-2">
          <label className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider block">
            Select Active Activity Station
          </label>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2">
            {liveStations.length === 0 ? (
              <div className="col-span-full py-6 text-center text-xs text-slate-400 border border-dashed border-slate-200 rounded-xl">
                {catalogLoading
                  ? 'Loading live activities & menu items from database...'
                  : 'No live catalog items found. Add items in Products or NFC Hub → Read / Scan NFC.'}
              </div>
            ) : (
              liveStations.map((station) => {
                const isSelected = selectedStation?.id === station.id;
                return (
                  <button
                    key={station.id}
                    onClick={() => {
                      setSelectedStation(station);
                      setScannerState('idle');
                    }}
                    className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer tabular-nums ${
                      isSelected
                        ? 'border-primary bg-brand-soft shadow-2xs'
                        : 'border-slate-200 hover:border-slate-300 bg-white'
                    }`}
                  >
                    <span className="text-xs font-bold text-slate-900 block truncate">
                      {station.name}
                    </span>
                    <div className="flex items-center justify-between text-[11px] font-mono mt-1">
                      <span className="font-bold text-primary">{station.pointsCost} pts</span>
                      <span className="text-slate-400">
                        {station.priceIdr > 0
                          ? `Rp ${(station.priceIdr / 1000).toLocaleString()}k`
                          : station.category}
                      </span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Arrived Travelers at Beach Club Table */}
        <div className="space-y-2 pt-2 border-t border-slate-100">
          <label className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider block">
            Active Wristbands on Site (Tap to test deduction)
          </label>

          <div className="overflow-x-auto border border-slate-200 rounded-xl max-h-[360px]">
            <table className="w-full text-left text-xs border-collapse tabular-nums">
              <thead className="bg-slate-50 text-slate-500 font-semibold text-[11px] uppercase tracking-wider sticky top-0 border-b border-slate-200 z-10">
                <tr>
                  <th className="p-3 pl-4">Guest</th>
                  <th className="p-3">NFC Serial</th>
                  <th className="p-3">Booking Ref</th>
                  <th className="p-3 text-center">Current Balance</th>
                  <th className="p-3 text-right pr-4">NFC Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {bookings.map((b) => {
                  const pts = b.pointsBalance !== undefined ? b.pointsBalance : (b.packagePoints || 0);
                  const isTarget = targetBooking?.id === b.id;

                  return (
                    <tr
                      key={b.id}
                      className={`hover:bg-slate-50/80 transition-colors ${
                        isTarget ? 'bg-brand-soft/40' : ''
                      }`}
                    >
                      <td className="p-3 pl-4">
                        <span className="font-semibold text-slate-900 block">{b.customerData.fullName}</span>
                        <span className="text-[11px] text-slate-400 font-mono">{b.tourTitle}</span>
                      </td>
                      <td className="p-3 font-mono font-medium text-slate-700 text-[11px]">
                        {b.casplaSerial || b.rfidUid || (b as any).nfcWristbandUid || 'Not Paired'}
                      </td>
                      <td className="p-3 font-mono text-slate-700 font-bold">
                        {b.gtCode || `#${b.id.slice(-8).toUpperCase()}`}
                      </td>
                      <td className="p-3 text-center">
                        <span className="inline-flex px-2 py-0.5 rounded font-mono text-[11px] font-semibold bg-emerald-50 text-emerald-800 border border-emerald-200">
                          {pts} pts
                        </span>
                      </td>
                      <td className="p-3 text-right pr-4">
                        <button
                          onClick={() => handleInitiateTap(b)}
                          disabled={!selectedStation}
                          className="px-3 py-1.5 bg-primary hover:bg-primary-hover text-white rounded-lg text-xs font-semibold transition-colors cursor-pointer shadow-2xs disabled:opacity-40"
                        >
                          {selectedStation ? `Tap at ${selectedStation.name}` : 'Select Item'}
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
    </div>
  );
}
