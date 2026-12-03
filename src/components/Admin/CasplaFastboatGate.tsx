import React, { useState } from 'react';
import {
  collection,
  doc,
  updateDoc,
  serverTimestamp,
  addDoc,
} from 'firebase/firestore';
import { db, auth } from '../../lib/firebase';
import { Booking } from '../../types';
import * as Icons from 'lucide-react';
import QRCode from 'react-qr-code';
import { recognizeBookingRevenueOnRedeem } from '../../plugins/PluginContext';
import { getBookingNfcSummary } from './nfcHubHelpers';

interface CasplaFastboatGateProps {
  bookings: Booking[];
  onClose?: () => void;
}

export default function CasplaFastboatGate({
  bookings,
  onClose,
}: CasplaFastboatGateProps) {
  const [gateDirection, setGateDirection] = useState<'bali_to_penida' | 'penida_to_bali'>('bali_to_penida');
  const [inputCode, setInputCode] = useState('');
  const [scannedResult, setScannedResult] = useState<{
    booking: Booking;
    gtCode: string;
    redeemedTime: string;
    guestName: string;
    paxCount: number;
    wristbandSerial: string;
  } | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);

  const handleScanCode = async (codeToRedeem?: string) => {
    const raw = (codeToRedeem || inputCode).trim().toUpperCase();
    if (!raw) return;

    setErrorMessage(null);
    setIsProcessing(true);

    try {
      // Find matching booking by GT Code or Booking Ref
      const matched = bookings.find(
        (b) =>
          (b.gtCode && b.gtCode.toUpperCase() === raw) ||
          b.id.toUpperCase().includes(raw) ||
          (b.casplaSerial && b.casplaSerial.toUpperCase().includes(raw))
      );

      if (!matched) {
        setErrorMessage(`Voucher not found for code "${raw}". Please verify ticket.`);
        setIsProcessing(false);
        return;
      }

      const nfcSummary = getBookingNfcSummary(matched);
      if (nfcSummary.written <= 0) {
        setErrorMessage(
          `Cannot redeem "${matched.customerData?.fullName || raw}" before the NFC wristband is written. Write the band first.`
        );
        setIsProcessing(false);
        return;
      }

      const nowIso = new Date().toISOString();
      const staff = auth.currentUser?.displayName || 'Boat Crew Lead';
      const pax = (matched.participants?.adults || 1) + (matched.participants?.children || 0);
      const gtCode = matched.gtCode || raw;
      const serial = matched.casplaSerial || matched.rfidUid || (matched as any).nfcWristbandUid || matched.id.slice(-8).toUpperCase();

      // Update departure or return fastboat status in Firestore
      const updatePayload =
        gateDirection === 'bali_to_penida'
          ? {
              fastboatDepartStatus: 'redeemed',
              fastboatDepartRedeemedAt: nowIso,
              wristbandStatus: 'issued',
              updatedAt: serverTimestamp(),
            }
          : {
              fastboatReturnStatus: 'redeemed',
              fastboatReturnRedeemedAt: nowIso,
              wristbandStatus: 'returned',
              updatedAt: serverTimestamp(),
            };

      await updateDoc(doc(db, 'bookings', matched.id), updatePayload);

      // Record boarding redemption log
      await addDoc(collection(db, 'nfc_transactions'), {
        dateTime: nowIso,
        category: 'DEDUCT',
        gtCode,
        phone: matched.customerData?.phone || '',
        nfcCardId: serial,
        merchant: gateDirection === 'bali_to_penida' ? 'Fastboat Bali to Penida Pier' : 'Fastboat Penida to Bali Pier',
        points: 0,
        pointsAfter: matched.pointsBalance !== undefined ? matched.pointsBalance : matched.packagePoints || 0,
        status: 'SUCCESSFUL',
        remarks: `Fastboat Boarding Gate (${gateDirection === 'bali_to_penida' ? 'Bali → Penida' : 'Penida → Bali'}) - ${pax} PAX`,
        staffName: staff,
      });

      const matchedBandSlot = Array.isArray(matched.nfcBands)
        ? matched.nfcBands.find((nb) => nb.uid?.toUpperCase() === serial.toUpperCase()) ||
          matched.nfcBands[0]
        : undefined;

      await recognizeBookingRevenueOnRedeem(matched, {
        rfidUid: serial,
        redeemedBy: staff,
        redeemedAt: nowIso,
        redeemedItemName:
          gateDirection === 'bali_to_penida' ? 'Fastboat Departure' : 'Fastboat Return',
        bandBookingId: matchedBandSlot?.bandBookingId,
        bandSuffix: matchedBandSlot?.suffix,
        slotIndex: matchedBandSlot?.slotIndex || 1,
        slotLabel: matchedBandSlot?.label,
        guestType: matchedBandSlot?.guestType,
      }).catch(() => {});

      setScannedResult({
        booking: matched,
        gtCode,
        redeemedTime: new Date().toLocaleDateString('en-GB', {
          day: '2-digit',
          month: 'short',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        }),
        guestName: matched.customerData.fullName,
        paxCount: pax,
        wristbandSerial: serial,
      });
      setInputCode('');
    } catch (err) {
      console.error('Fastboat redemption failed:', err);
      setErrorMessage('Failed to redeem boarding ticket. Please check permissions.');
    } finally {
      setIsProcessing(false);
    }
  };

  return (
    <div className="flex flex-col xl:flex-row gap-6">
      {/* LEFT: Fastboat Mobile Scanning Terminal (Faithful to Slide 14) */}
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
              <span>7:02 PM</span>
              <div className="flex items-center gap-2 text-[10px]">
                <Icons.Wifi className="h-3 w-3" />
                <span>100%</span>
              </div>
            </div>

            {/* Header: Gate Direction Route */}
            <div className="px-4 py-2 bg-slate-900 border-b border-slate-800 flex items-center justify-between text-xs font-bold text-slate-200">
              <span className="flex items-center gap-1.5 truncate">
                <Icons.Ship className="h-4 w-4 text-primary" />
                {gateDirection === 'bali_to_penida' ? 'Fastboat from Bali to Penida' : 'Fastboat from Penida to Bali'}
              </span>
              <span className="text-[10px] bg-primary/20 text-primary px-2 py-0.5 rounded-full font-mono">
                GATE
              </span>
            </div>

            {/* VIEW 1: GREEN SUCCESS WELCOME SCREEN (Slide 14) */}
            {scannedResult ? (
              <div className="flex-1 bg-emerald-600 p-6 flex flex-col justify-between items-center text-center animate-in zoom-in-95 duration-200">
                <div className="space-y-4 my-auto w-full">
                  <div className="text-xs font-semibold text-emerald-100">
                    {gateDirection === 'bali_to_penida' ? 'Fastboat from Bali to Penida' : 'Fastboat from Penida to Bali'}
                  </div>
                  <div className="text-sm font-bold font-mono text-white">
                    {scannedResult.redeemedTime}
                  </div>

                  {/* GT Code Badge */}
                  <div className="bg-slate-950 text-white font-mono font-black text-sm px-4 py-1.5 rounded-lg inline-block shadow-sm">
                    {scannedResult.gtCode}
                  </div>

                  {/* Big Welcome Message */}
                  <div className="py-4">
                    <h2 className="text-3xl font-black tracking-tight text-white uppercase leading-none">
                      WELCOME
                    </h2>
                    <div className="text-6xl font-black font-mono text-white my-1">
                      {scannedResult.paxCount}
                    </div>
                    <span className="text-lg font-bold tracking-wider text-emerald-100 uppercase">
                      {scannedResult.paxCount === 1 ? 'GUEST' : 'GUESTS'}
                    </span>
                  </div>

                  <div className="bg-white/10 p-3 rounded-xl text-xs space-y-1 text-emerald-50 text-left">
                    <div><strong>Lead:</strong> {scannedResult.guestName}</div>
                    <div><strong>NFC Band:</strong> <span className="font-mono text-white">{scannedResult.wristbandSerial}</span></div>
                    <div><strong>Lanyard:</strong> Issue Boarding Pass & Wristband</div>
                  </div>
                </div>

                <div className="w-full space-y-2 pt-4">
                  <button
                    onClick={() => setScannedResult(null)}
                    className="w-full py-3 bg-emerald-700 hover:bg-emerald-800 text-white rounded-xl text-xs font-black shadow-md transition-colors cursor-pointer"
                  >
                    &lt;&lt; Scan Again
                  </button>
                  <button
                    onClick={() => {
                      setScannedResult(null);
                      if (onClose) onClose();
                    }}
                    className="w-full py-2.5 bg-slate-900 hover:bg-slate-950 text-slate-300 rounded-xl text-xs font-bold transition-colors cursor-pointer"
                  >
                    Back To Home
                  </button>
                </div>
              </div>
            ) : (
              /* VIEW 2: CAMERA QUICK SCANNER MODE (Slide 14) */
              <div className="flex-1 p-5 flex flex-col justify-between items-center text-center">
                <div className="w-full space-y-4">
                  <div className="bg-amber-500 text-slate-950 py-1 px-4 text-xs font-black uppercase tracking-wider rounded-md">
                    QUICK SCAN
                  </div>

                  {/* Viewfinder Target */}
                  <div className="relative w-48 h-48 mx-auto my-6 border-2 border-dashed border-slate-600 rounded-2xl flex flex-col items-center justify-center p-4 bg-slate-900/50">
                    <Icons.ScanLine className="h-16 w-16 text-primary" />
                    <span className="text-xs font-bold text-slate-400 mt-2">Tap to Scan QR</span>
                    <span className="text-[10px] text-slate-500 font-mono mt-0.5">GlobalTix Code</span>
                  </div>

                  {errorMessage && (
                    <div className="p-2.5 bg-rose-950 border border-rose-800 text-rose-200 text-xs rounded-xl font-bold">
                      {errorMessage}
                    </div>
                  )}

                  {/* Quick Code Entry input */}
                  <div className="space-y-1 text-left">
                    <label className="text-[10px] font-bold text-slate-400 uppercase">Or Enter Confirmation Code</label>
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        placeholder="Enter Booking ID or Code"
                        value={inputCode}
                        onChange={(e) => setInputCode(e.target.value.toUpperCase())}
                        onKeyDown={(e) => e.key === 'Enter' && handleScanCode()}
                        className="flex-1 bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs font-mono font-bold text-white uppercase outline-none focus:border-primary"
                      />
                      <button
                        onClick={() => handleScanCode()}
                        disabled={isProcessing}
                        className="px-3.5 py-2 bg-primary hover:bg-primary-hover text-white rounded-xl text-xs font-semibold transition-colors cursor-pointer"
                      >
                        {isProcessing ? <Icons.Loader2 className="h-4 w-4 animate-spin" /> : 'Redeem'}
                      </button>
                    </div>
                  </div>
                </div>

                {/* Bottom Terminal Nav */}
                <div className="w-full pt-4 border-t border-slate-800 flex items-center justify-around text-slate-500 text-[10px]">
                  <button className="flex flex-col items-center gap-1 text-primary">
                    <Icons.QrCode className="h-4 w-4" />
                    <span>Scan</span>
                  </button>
                  <button
                    onClick={() =>
                      setGateDirection(
                        gateDirection === 'bali_to_penida' ? 'penida_to_bali' : 'bali_to_penida'
                      )
                    }
                    className="flex flex-col items-center gap-1 hover:text-white transition-colors"
                  >
                    <Icons.ArrowLeftRight className="h-4 w-4" />
                    <span>Switch Route</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* RIGHT: Departure Manifest & Gate Dispatch Table */}
      <div className="flex-1 bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-200 pb-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="p-1.5 bg-brand-soft text-primary border border-brand-border rounded-lg">
                <Icons.Anchor className="h-5 w-5" />
              </span>
              <h3 className="text-base font-bold text-slate-900">
                Fastboat Pier Passenger Manifest &amp; Gate Validation
              </h3>
            </div>
            <p className="text-xs text-slate-500 mt-1">
              Select passenger for fastboat boarding QR redemption and NFC wristband pairing.
            </p>
          </div>

          <div className="flex items-center gap-1.5 bg-slate-100 p-1 rounded-lg border border-slate-200">
            <button
              onClick={() => setGateDirection('bali_to_penida')}
              className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-all cursor-pointer ${
                gateDirection === 'bali_to_penida' ? 'bg-primary text-white shadow-2xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Bali → Penida
            </button>
            <button
              onClick={() => setGateDirection('penida_to_bali')}
              className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-all cursor-pointer ${
                gateDirection === 'penida_to_bali' ? 'bg-primary text-white shadow-2xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Penida → Bali
            </button>
          </div>
        </div>

        {/* Passenger List */}
        <div className="overflow-x-auto border border-slate-200 rounded-xl max-h-[480px]">
          <table className="w-full text-left text-xs border-collapse tabular-nums">
            <thead className="bg-slate-50 text-slate-500 font-semibold text-[11px] uppercase tracking-wider sticky top-0 border-b border-slate-200 z-10">
              <tr>
                <th className="p-3 pl-4">GT Code</th>
                <th className="p-3">Guest Name</th>
                <th className="p-3">Date / Tour</th>
                <th className="p-3 text-center">Fastboat Depart</th>
                <th className="p-3 text-center">Fastboat Return</th>
                <th className="p-3 text-right pr-4">Gate Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {bookings.map((b) => {
                const gt = b.gtCode || `#${b.id.slice(-8).toUpperCase()}`;
                const departRedeemed = b.fastboatDepartStatus === 'redeemed';
                const returnRedeemed = b.fastboatReturnStatus === 'redeemed';

                return (
                  <tr key={b.id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="p-3 pl-4">
                      <span className="font-mono font-bold text-slate-900 block">{gt}</span>
                      <span className="text-[11px] text-slate-400 font-mono">#{b.id.slice(-8).toUpperCase()}</span>
                    </td>
                    <td className="p-3">
                      <span className="font-semibold text-slate-900 block">{b.customerData.fullName}</span>
                      <span className="text-[11px] text-slate-400 font-mono">{b.customerData.phone}</span>
                    </td>
                    <td className="p-3">
                      <span className="font-medium text-slate-800 block truncate max-w-[200px]">
                        {b.tourTitle}
                      </span>
                      <span className="text-[11px] text-slate-500 font-mono">{b.date}</span>
                    </td>
                    <td className="p-3 text-center">
                      <span
                        className={`inline-flex px-2 py-0.5 rounded text-[11px] font-semibold uppercase ${
                          departRedeemed ? 'bg-slate-100 text-slate-500' : 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                        }`}
                      >
                        {departRedeemed ? 'Redeemed' : 'Valid'}
                      </span>
                    </td>
                    <td className="p-3 text-center">
                      <span
                        className={`inline-flex px-2 py-0.5 rounded text-[11px] font-semibold uppercase ${
                          returnRedeemed ? 'bg-slate-100 text-slate-500' : 'bg-brand-soft text-primary-hover border border-brand-border'
                        }`}
                      >
                        {returnRedeemed ? 'Redeemed' : 'Valid'}
                      </span>
                    </td>
                    <td className="p-3 text-right pr-4">
                      <button
                        onClick={() => handleScanCode(gt)}
                        className="px-3 py-1.5 bg-primary hover:bg-primary-hover text-white rounded-lg text-xs font-semibold transition-colors cursor-pointer shadow-2xs"
                      >
                        Simulate Gate Scan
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
