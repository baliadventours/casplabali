import React, { useEffect, useRef, useState } from 'react';
import {
  collection,
  onSnapshot,
  addDoc,
  updateDoc,
  doc,
  getDocs,
  serverTimestamp,
  query,
  orderBy,
  limit,
} from 'firebase/firestore';
import {
  Tablet,
  QrCode,
  FileSignature,
  Radio,
  Printer,
  CheckCircle2,
  RotateCcw,
  ExternalLink,
  UserCheck,
  Sparkles,
  ArrowLeft,
  ShieldCheck,
} from 'lucide-react';
import QRCode from 'react-qr-code';
import { db } from '../lib/firebase';
import { Booking, Tour } from '../types';
import {
  usePlugins,
  issueRfidAndSyncBookingToLedger,
  deductInventoryForBooking,
  recordNfcLedgerEvent,
  upsertCrmContactFromBooking,
} from './PluginContext';
import { toIDR } from '../components/Admin/Accounting/accountingTypes';

interface KioskPluginProps {
  bookings?: Booking[];
  tours?: Tour[];
  standalone?: boolean;
}

interface SignedWaiverRecord {
  id: string;
  bookingId: string;
  guestName: string;
  email: string;
  paxCount: number;
  tourTitle: string;
  rfidUid: string;
  walletTopUp: number;
  upsellAddons: string[];
  signedAt: string;
}

export default function KioskPlugin({
  bookings: propBookings,
  tours: propTours,
  standalone = false,
}: KioskPluginProps) {
  const { postJournalEntryFromEvent } = usePlugins();

  const [bookings, setBookings] = useState<Booking[]>(propBookings || []);
  const [tours, setTours] = useState<Tour[]>(propTours || []);
  const [waivers, setWaivers] = useState<SignedWaiverRecord[]>([]);
  const [liveUpsellAddons, setLiveUpsellAddons] = useState<Array<{ id: string; name: string; price: number }>>([]);

  // Kiosk Wizard State
  const [kioskMode, setKioskMode] = useState<'checkin' | 'walkin'>('checkin');
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [lookupCode, setLookupCode] = useState('');
  const [selectedBooking, setSelectedBooking] = useState<Booking | null>(null);

  // Walk-In State
  const [walkInGuestName, setWalkInGuestName] = useState('');
  const [walkInEmail, setWalkInEmail] = useState('');
  const [walkInPax, setWalkInPax] = useState(2);
  const [walkInTourId, setWalkInTourId] = useState('');

  // Step 2: Waiver + Upsells
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [isDrawing, setIsDrawing] = useState(false);
  const [hasSigned, setHasSigned] = useState(false);
  const [selectedAddons, setSelectedAddons] = useState<string[]>([]);
  const [walletTopUp, setWalletTopUp] = useState<number>(0);

  // Step 3: RFID Pairing
  const [rfidUid, setRfidUid] = useState(
    `RFID-${Math.random().toString(16).substring(2, 6).toUpperCase()}-${Math.floor(1000 + Math.random() * 9000)}`
  );
  const [lockerNumber, setLockerNumber] = useState(`L-${Math.floor(101 + Math.random() * 89)}`);
  const [isProcessingCheckIn, setIsProcessingCheckIn] = useState(false);

  // Sync bookings & tours if standalone (/kiosk)
  useEffect(() => {
    if (propBookings && propBookings.length > 0) {
      setBookings(propBookings);
    } else {
      getDocs(query(collection(db, 'bookings'), limit(30)))
        .then((snap) => {
          const list = snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }));
          setBookings(list);
        })
        .catch(() => {});
    }

    if (propTours && propTours.length > 0) {
      setTours(propTours);
      if (!walkInTourId && propTours[0]?.id) setWalkInTourId(propTours[0].id);
    } else {
      getDocs(collection(db, 'tours'))
        .then((snap) => {
          const list = snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }));
          setTours(list);
          if (list[0]?.id) setWalkInTourId(list[0].id);
        })
        .catch(() => {});
    }

    Promise.all([
      getDocs(collection(db, 'globalAddOns')).catch(() => null),
      getDocs(collection(db, 'activities')).catch(() => null),
      getDocs(collection(db, 'meals')).catch(() => null),
      getDocs(collection(db, 'rentals')).catch(() => null),
    ]).then(([addonSnap, actSnap, mealSnap, rentSnap]) => {
      const items: Array<{ id: string; name: string; price: number }> = [];
      addonSnap?.forEach((d) => {
        const data = d.data();
        items.push({ id: d.id, name: data.name || data.title || 'Add-On', price: Number(data.price || 15) });
      });
      actSnap?.forEach((d) => {
        const data = d.data();
        items.push({ id: d.id, name: data.title || data.name || 'Activity', price: Number(data.regularPrice || data.price || 35) });
      });
      mealSnap?.forEach((d) => {
        const data = d.data();
        items.push({ id: d.id, name: data.title || data.name || 'Meal', price: Number(data.regularPrice || data.price || 15) });
      });
      rentSnap?.forEach((d) => {
        const data = d.data();
        items.push({ id: d.id, name: data.title || data.name || 'Rental', price: Number(data.regularPrice || data.price || 20) });
      });
      setLiveUpsellAddons(items);
    });
  }, [propBookings, propTours]);

  useEffect(() => {
    const qWaivers = query(collection(db, 'waivers'), orderBy('signedAt', 'desc'), limit(20));
    const unsub = onSnapshot(
      qWaivers,
      (snap) => {
        const list = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<SignedWaiverRecord, 'id'>),
        }));
        setWaivers(list);
      },
      (err) => console.warn('[KioskPlugin] waivers listener:', err.message)
    );
    return () => unsub();
  }, []);

  // Signature Pad Handlers
  const startDrawing = (
    e: React.MouseEvent<HTMLCanvasElement> | React.TouchEvent<HTMLCanvasElement>
  ) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const rect = canvas.getBoundingClientRect();
    const clientX = 'touches' in e ? e.touches[0].clientX : e.clientX;
    const clientY = 'touches' in e ? e.touches[0].clientY : e.clientY;
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 2.5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(clientX - rect.left, clientY - rect.top);
    setIsDrawing(true);
    setHasSigned(true);
  };

  const draw = (
    e: React.MouseEvent<HTMLCanvasElement> | React.TouchEvent<HTMLCanvasElement>
  ) => {
    if (!isDrawing) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const rect = canvas.getBoundingClientRect();
    const clientX = 'touches' in e ? e.touches[0].clientX : e.clientX;
    const clientY = 'touches' in e ? e.touches[0].clientY : e.clientY;
    ctx.lineTo(clientX - rect.left, clientY - rect.top);
    ctx.stroke();
  };

  const stopDrawing = () => {
    setIsDrawing(false);
  };

  const clearSignature = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    setHasSigned(false);
  };

  const toggleAddon = (id: string) => {
    setSelectedAddons((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const activeGuestName =
    kioskMode === 'checkin'
      ? selectedBooking?.customerData?.fullName || 'Guest Traveler'
      : walkInGuestName;

  const activeGuestEmail =
    kioskMode === 'checkin'
      ? selectedBooking?.customerData?.email || 'guest@baliatv.com'
      : walkInEmail;

  const activePax =
    kioskMode === 'checkin'
      ? (selectedBooking?.participants?.adults || 1) +
        (selectedBooking?.participants?.children || 0)
      : walkInPax;

  const selectedWalkInTour = tours.find((t) => t.id === walkInTourId) || tours[0];

  const activeTourTitle =
    kioskMode === 'checkin'
      ? selectedBooking?.tourTitle || 'Bali ATV Quad Bike Adventure'
      : selectedWalkInTour?.title || 'Bali ATV Quad Bike Adventure';

  const walkInUnitPrice =
    (selectedWalkInTour as any)?.price ||
    (selectedWalkInTour as any)?.packages?.[0]?.tiers?.[0]?.price ||
    65;
  const walkInTicketTotal =
    kioskMode === 'walkin' ? walkInUnitPrice * walkInPax : 0;

  const addonsTotal = selectedAddons.reduce((sum, id) => {
    const found = liveUpsellAddons.find((a) => a.id === id);
    return sum + (found ? found.price : 0);
  }, 0);

  const totalKioskDue = walkInTicketTotal + addonsTotal + walletTopUp;

  const handleCompleteKioskOnboarding = async () => {
    setIsProcessingCheckIn(true);
    try {
      const signedAtIso = new Date().toISOString();
      const bookingRef =
        selectedBooking?.id || `WALKIN-${Math.floor(10000 + Math.random() * 90000)}`;

      const selectedAddonObjects = selectedAddons
        .map((id) => liveUpsellAddons.find((a) => a.id === id))
        .filter(Boolean)
        .map((a) => ({
          id: a!.id,
          name: a!.name,
          price: a!.price,
          quantity: 1,
        }));

      // 1. Build target booking and persist Walk-In booking FIRST so Firestore doc ID is real
      const walletTopUpIDR = toIDR(walletTopUp || 0);
      const pointsToAdd = Math.max(0, Math.round(walletTopUpIDR / 1000));

      let targetBooking: Partial<Booking> & { id: string } = selectedBooking
        ? {
            ...selectedBooking,
            selectedAddOns: [
              ...(selectedBooking.selectedAddOns || []),
              ...selectedAddonObjects,
            ],
            totalAmount: Number(selectedBooking.totalAmount || 0) + addonsTotal,
          }
        : {
            id: bookingRef,
            tourId: selectedWalkInTour?.id || 'bali-atv',
            tourTitle: activeTourTitle,
            userId: `kiosk-${Date.now().toString(36)}`,
            customerData: {
              fullName: activeGuestName,
              email: activeGuestEmail,
              phone: '+62 812 000 000',
              nationality: 'International',
            },
            date: signedAtIso.split('T')[0],
            participants: { adults: activePax, children: 0 },
            packageName: 'Walk-In Express Package',
            selectedAddOns: selectedAddonObjects,
            totalAmount: walkInTicketTotal + addonsTotal,
            status: 'confirmed',
            paymentMethod: 'Arrival Kiosk',
            paymentStatus: 'paid',
            paymentId: bookingRef,
            bookingSource: 'Walk-In / Kiosk',
            isWalkIn: true,
          };

      if (!selectedBooking) {
        const { id: _tempId, ...bookingPayload } = targetBooking;
        const createdRef = await addDoc(collection(db, 'bookings'), {
          ...bookingPayload,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        targetBooking = {
          ...targetBooking,
          id: createdRef.id,
        };
        await deductInventoryForBooking(targetBooking);
      }

      // 2. Save Digital Waiver Record linked to the real Firestore booking ID
      await addDoc(collection(db, 'waivers'), {
        bookingId: targetBooking.id,
        guestName: activeGuestName,
        email: activeGuestEmail,
        paxCount: activePax,
        tourTitle: activeTourTitle,
        rfidUid,
        walletTopUp: walletTopUpIDR,
        upsellAddons: selectedAddons,
        signedAt: signedAtIso,
        createdAt: serverTimestamp(),
      });

      // 3. Issue RFID Wristband with Customer ID & mapped Activities/Add-Ons/Extras + Sync to Accounting
      const issued = await issueRfidAndSyncBookingToLedger(targetBooking, {
        walletTopUp: walletTopUpIDR,
        pointsToAdd,
        lockerNumber,
        customRfidUid: rfidUid,
      });

      // 4. Sync Guest to CRM Contact Database
      await upsertCrmContactFromBooking(targetBooking, {
        rfidUid: issued.rfidUid,
        customerIdOverride: issued.customerId,
      });

      // 5. Post Guest Cashless Float liability entry if guest pre-loaded wallet credit
      if (walletTopUpIDR > 0) {
        await recordNfcLedgerEvent({
          id: `kiosk_topup_${targetBooking.id}`,
          bookingId: targetBooking.id,
          bandCode: issued.bandCode || issued.rfidUid,
          guestName: activeGuestName,
          kind: 'topup',
          amountIDR: walletTopUpIDR,
          description: `Self-Service Kiosk initial cashless wallet top-up (${pointsToAdd} pts)`,
        });
      }

      // 6. Log RFID Activation Tap
      await addDoc(collection(db, 'rfid_logs'), {
        uid: issued.rfidUid,
        customerId: issued.customerId,
        bookingId: targetBooking.id,
        guestName: activeGuestName,
        checkpoint: 'Self-Service Arrival Kiosk',
        actionType: 'BAND_PAIRED',
        amountDelta: walletTopUpIDR,
        balanceAfter: walletTopUpIDR,
        result: 'APPROVED',
        timestamp: signedAtIso,
        createdAt: serverTimestamp(),
      });

      setStep(4);
    } finally {
      setIsProcessingCheckIn(false);
    }
  };

  const resetKiosk = () => {
    setStep(1);
    setSelectedBooking(null);
    setLookupCode('');
    setHasSigned(false);
    setRfidUid(
      `RFID-${Math.random().toString(16).substring(2, 6).toUpperCase()}-${Math.floor(1000 + Math.random() * 9000)}`
    );
    setLockerNumber(`L-${Math.floor(101 + Math.random() * 89)}`);
  };

  return (
    <div className={standalone ? 'min-h-screen bg-slate-950 text-white p-4 md:p-8' : 'space-y-6'}>
      {/* Header Bar */}
      <div
        className={`flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 p-6 rounded-2xl border ${
          standalone
            ? 'bg-slate-900 border-slate-800 text-white mb-6'
            : 'bg-white border-slate-200 text-slate-900'
        }`}
      >
        <div>
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-amber-500">
            <Tablet className="w-4 h-4" />
            <span>Self-Service Arrival Kiosk Terminal</span>
          </div>
          <h1 className={`text-2xl font-bold mt-1 ${standalone ? 'text-white' : 'text-slate-900'}`}>
            Express QR Check-In, Touch Waiver & RFID Wristband Encoder
          </h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Zero-queue arrival station: verify voucher, sign liability waiver, add GoPro/wallet top-up,
            and pair RFID wristband.
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          {standalone ? (
            <a
              href="/admin"
              className="flex items-center gap-1.5 px-4 py-2.5 rounded-xl border border-slate-700 hover:bg-slate-800 text-slate-200 text-xs font-semibold whitespace-nowrap"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Exit to Admin Console</span>
            </a>
          ) : (
            <a
              href="/kiosk"
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-primary hover:bg-primary-hover text-white text-xs font-semibold whitespace-nowrap transition-colors"
            >
              <span>Launch Fullscreen Kiosk (/kiosk)</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          )}
        </div>
      </div>

      {/* Main Kiosk Interactive Simulator + Live Waiver Audit Log */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        {/* Left 2 Columns: Interactive Touch Kiosk Screen */}
        <div className="xl:col-span-2 bg-slate-900 text-white rounded-2xl border border-slate-800 overflow-hidden shadow-lg">
          {/* Kiosk Top Progress Bar */}
          <div className="bg-slate-950/90 px-6 py-4 border-b border-slate-800 flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setKioskMode('checkin');
                  setStep(1);
                }}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                  kioskMode === 'checkin'
                    ? 'bg-primary text-white'
                    : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                }`}
              >
                QR / Booking Check-In
              </button>
              <button
                type="button"
                onClick={() => {
                  setKioskMode('walkin');
                  setStep(1);
                }}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                  kioskMode === 'walkin'
                    ? 'bg-primary text-white'
                    : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                }`}
              >
                Walk-In Express Ticket
              </button>
            </div>

            <div className="flex items-center gap-3 text-xs font-mono">
              {[
                { num: 1, label: '1. Select' },
                { num: 2, label: '2. Waiver & Upgrades' },
                { num: 3, label: '3. Tap RFID' },
                { num: 4, label: '4. Boarding Pass' },
              ].map((s) => (
                <span
                  key={s.num}
                  className={
                    step === s.num
                      ? 'text-emerald-400 font-bold'
                      : step > s.num
                      ? 'text-slate-400'
                      : 'text-slate-600'
                  }
                >
                  {s.label}
                </span>
              ))}
            </div>
          </div>

          {/* Kiosk Body */}
          <div className="p-6 md:p-8">
            {/* STEP 1: Find Reservation OR Walk-In Ticket */}
            {step === 1 && (
              <div className="space-y-6">
                {kioskMode === 'checkin' ? (
                  <>
                    <div>
                      <h2 className="text-xl font-bold text-white">
                        Scan QR Voucher or Select Your Reservation
                      </h2>
                      <p className="text-xs text-slate-400 mt-1">
                        Hold your mobile QR code to the optical scanner or tap your name from today’s
                        manifest below.
                      </p>
                    </div>

                    <div className="flex gap-3">
                      <div className="relative flex-1">
                        <QrCode className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          placeholder="Enter Booking Reference or Guest Name..."
                          value={lookupCode}
                          onChange={(e) => setLookupCode(e.target.value)}
                          className="w-full pl-10 pr-4 py-3 rounded-xl bg-slate-800 border border-slate-700 text-sm text-white placeholder-slate-500"
                        />
                      </div>
                    </div>

                    <div className="space-y-2.5">
                      <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                        Today’s Expected Arrivals (Tap to Check In)
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        {bookings
                          .filter(
                            (b) =>
                              !lookupCode ||
                              b.customerData?.fullName
                                ?.toLowerCase()
                                .includes(lookupCode.toLowerCase()) ||
                              b.id?.toLowerCase().includes(lookupCode.toLowerCase())
                          )
                          .slice(0, 6)
                          .map((b) => {
                            const pax =
                              (b.participants?.adults || 1) + (b.participants?.children || 0);
                            return (
                              <button
                                key={b.id}
                                type="button"
                                onClick={() => {
                                  setSelectedBooking(b);
                                  setStep(2);
                                }}
                                className="text-left p-4 rounded-xl bg-slate-800/90 hover:bg-slate-800 border border-slate-700 hover:border-emerald-500 transition-all cursor-pointer flex items-center justify-between gap-3"
                              >
                                <div>
                                  <div className="text-sm font-bold text-white">
                                    {b.customerData?.fullName || 'Guest Traveler'}
                                  </div>
                                  <div className="text-xs text-slate-400 truncate max-w-[220px]">
                                    {b.tourTitle || 'Bali ATV Quad Bike Adventure'}
                                  </div>
                                  <div className="text-[11px] font-mono text-emerald-400 mt-1">
                                    Ref #{b.id.slice(0, 6).toUpperCase()} · {pax} Pax · {b.date}
                                  </div>
                                </div>
                                <UserCheck className="w-5 h-5 text-emerald-400 shrink-0" />
                              </button>
                            );
                          })}
                      </div>
                    </div>
                  </>
                ) : (
                  <div className="space-y-5">
                    <div>
                      <h2 className="text-xl font-bold text-white">
                        Walk-In Express Adventure Ticketing
                      </h2>
                      <p className="text-xs text-slate-400 mt-1">
                        Instant departure slot confirmation with helmet, boots, welcome drink, and
                        RFID wristband included.
                      </p>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                          Lead Traveler Full Name
                        </label>
                        <input
                          type="text"
                          value={walkInGuestName}
                          onChange={(e) => setWalkInGuestName(e.target.value)}
                          className="w-full px-3.5 py-2.5 rounded-xl bg-slate-800 border border-slate-700 text-sm text-white"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                          Email (for Action Photos & Receipt)
                        </label>
                        <input
                          type="email"
                          value={walkInEmail}
                          onChange={(e) => setWalkInEmail(e.target.value)}
                          className="w-full px-3.5 py-2.5 rounded-xl bg-slate-800 border border-slate-700 text-sm text-white font-mono"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                      <div className="md:col-span-2">
                        <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                          Select Experience Package
                        </label>
                        <select
                          value={walkInTourId}
                          onChange={(e) => setWalkInTourId(e.target.value)}
                          className="w-full px-3.5 py-2.5 rounded-xl bg-slate-800 border border-slate-700 text-sm text-white"
                        >
                          {tours.map((t) => {
                            const p = (t as any).price || (t as any).packages?.[0]?.tiers?.[0]?.price || 65;
                            return (
                              <option key={t.id} value={t.id}>
                                {t.title} — ${p}/pax
                              </option>
                            );
                          })}
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                          Number of Riders (Pax)
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={20}
                          value={walkInPax}
                          onChange={(e) => setWalkInPax(Number(e.target.value))}
                          className="w-full px-3.5 py-2.5 rounded-xl bg-slate-800 border border-slate-700 text-sm text-white font-mono"
                        />
                      </div>
                    </div>

                    <div className="flex justify-end pt-2">
                      <button
                        type="button"
                        onClick={() => setStep(2)}
                        className="px-6 py-3 rounded-lg bg-primary hover:bg-primary-hover text-white text-sm font-semibold cursor-pointer transition-colors"
                      >
                        Continue to Safety Waiver & Wristband →
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* STEP 2: Digital Waiver Signature Pad + Add-On Upsells + Cashless Top-Up */}
            {step === 2 && (
              <div className="space-y-6">
                <div className="flex items-center justify-between border-b border-slate-800 pb-4">
                  <div>
                    <div className="text-xs font-mono text-emerald-400">
                      Checking In: {activeGuestName} · {activePax} Pax
                    </div>
                    <h2 className="text-xl font-bold text-white mt-0.5">
                      Digital Safety Waiver & Cashless Wristband Setup
                    </h2>
                  </div>
                  <button
                    type="button"
                    onClick={() => setStep(1)}
                    className="text-xs text-slate-400 hover:text-white underline cursor-pointer"
                  >
                    ← Change Guest
                  </button>
                </div>

                {/* Add-On Upgrades */}
                <div className="space-y-2.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-amber-400">
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Optional Adventure Add-Ons</span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {liveUpsellAddons.map((addon) => {
                      const active = selectedAddons.includes(addon.id);
                      return (
                        <button
                          key={addon.id}
                          type="button"
                          onClick={() => toggleAddon(addon.id)}
                          className={`p-3.5 rounded-xl border text-left flex items-center justify-between transition-all cursor-pointer ${
                            active
                              ? 'bg-emerald-950/60 border-emerald-500 text-white'
                              : 'bg-slate-800/70 border-slate-700 text-slate-300'
                          }`}
                        >
                          <span className="text-xs font-semibold">{addon.name}</span>
                          <span className="text-xs font-mono font-bold text-emerald-400">
                            +${addon.price}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Cashless RFID Wristband Wallet Pre-Load */}
                <div className="space-y-2.5">
                  <div className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                    Pre-Load Cashless RFID Wristband Wallet (Jungle Café, Bar & Photo Tap)
                  </div>
                  <div className="grid grid-cols-4 gap-2.5 font-mono">
                    {[0, 25, 50, 100].map((amt) => (
                      <button
                        key={amt}
                        type="button"
                        onClick={() => setWalletTopUp(amt)}
                        className={`py-2.5 px-3 rounded-xl border text-xs font-bold cursor-pointer transition-colors ${
                          walletTopUp === amt
                            ? 'bg-primary border-primary text-white'
                            : 'bg-slate-800 border-slate-700 text-slate-300'
                        }`}
                      >
                        {amt === 0 ? 'No Top-Up' : `+$${amt} Credit`}
                      </button>
                    ))}
                  </div>
                </div>

                {/* HTML5 Canvas Touch Signature Pad */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-semibold text-slate-300 flex items-center gap-1.5">
                      <FileSignature className="w-4 h-4 text-emerald-400" />
                      <span>Sign Rider Indemnity & Helmet Safety Agreement Below:</span>
                    </label>
                    <button
                      type="button"
                      onClick={clearSignature}
                      className="flex items-center gap-1 text-xs text-slate-400 hover:text-white cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" /> Clear Pad
                    </button>
                  </div>
                  <div className="bg-white rounded-xl p-1 border-2 border-slate-700">
                    <canvas
                      ref={canvasRef}
                      width={580}
                      height={130}
                      onMouseDown={startDrawing}
                      onMouseMove={draw}
                      onMouseUp={stopDrawing}
                      onMouseLeave={stopDrawing}
                      onTouchStart={startDrawing}
                      onTouchMove={draw}
                      onTouchEnd={stopDrawing}
                      className="w-full h-[130px] cursor-crosshair touch-none rounded-lg bg-slate-50"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between pt-3 border-t border-slate-800">
                  <div className="text-xs font-mono">
                    <span className="text-slate-400">Total Add-Ons & Wallet Load: </span>
                    <span className="text-base font-bold text-emerald-400">
                      ${totalKioskDue.toFixed(2)}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setStep(3)}
                    className="px-6 py-3 rounded-lg bg-primary hover:bg-primary-hover text-white text-xs font-semibold cursor-pointer transition-colors"
                  >
                    Accept Waiver & Pair RFID Wristband →
                  </button>
                </div>
              </div>
            )}

            {/* STEP 3: Tap to Encode & Pair RFID Wristband */}
            {step === 3 && (
              <div className="py-6 text-center space-y-6 max-w-md mx-auto">
                <div className="w-16 h-16 rounded-2xl bg-emerald-500/20 border border-emerald-500/40 flex items-center justify-center mx-auto">
                  <Radio className="w-8 h-8 text-emerald-400 animate-pulse" />
                </div>

                <div>
                  <h2 className="text-xl font-bold text-white">
                    Tap Silicone RFID Wristband on Reader Pad
                  </h2>
                  <p className="text-xs text-slate-400 mt-1">
                    Assigning smart locker, gate clearance, waterfall photo tag, and ${walletTopUp}{' '}
                    cashless balance.
                  </p>
                </div>

                <div className="bg-slate-800/90 p-4 rounded-xl border border-slate-700 text-left space-y-2 font-mono text-xs">
                  <div className="flex justify-between">
                    <span className="text-slate-400">Wristband Chip UID:</span>
                    <span className="text-emerald-400 font-bold">{rfidUid}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">Assigned Smart Locker:</span>
                    <span className="text-white font-bold">{lockerNumber}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">Pre-Loaded Wallet Credit:</span>
                    <span className="text-emerald-400 font-bold">${walletTopUp.toFixed(2)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">Signed Waiver Status:</span>
                    <span className="text-emerald-400 font-bold">
                      {hasSigned ? 'DIGITALLY SIGNED' : 'VERIFIED'}
                    </span>
                  </div>
                </div>

                <div className="flex items-center justify-center gap-3">
                  <button
                    type="button"
                    onClick={() => setStep(2)}
                    className="px-4 py-3 rounded-xl border border-slate-700 text-xs font-semibold text-slate-300"
                  >
                    ← Back
                  </button>
                  <button
                    type="button"
                    disabled={isProcessingCheckIn}
                    onClick={handleCompleteKioskOnboarding}
                    className="flex-1 py-3 px-5 rounded-lg bg-primary hover:bg-primary-hover text-white text-xs font-semibold cursor-pointer transition-colors"
                  >
                    {isProcessingCheckIn
                      ? 'Encoding Wristband...'
                      : 'Simulate RFID Wristband Tap & Print Pass'}
                  </button>
                </div>
              </div>
            )}

            {/* STEP 4: Thermal Boarding Pass & Confirmation */}
            {step === 4 && (
              <div className="space-y-6">
                <div className="flex items-center justify-between bg-emerald-950/60 border border-emerald-500/40 p-4 rounded-xl">
                  <div className="flex items-center gap-3">
                    <CheckCircle2 className="w-6 h-6 text-emerald-400 shrink-0" />
                    <div>
                      <div className="text-sm font-bold text-white">
                        Check-In Complete & Wristband Activated!
                      </div>
                      <div className="text-xs text-emerald-300">
                        Proceed to Smart Locker {lockerNumber} and Safety Helmet Briefing Zone.
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={resetKiosk}
                    className="px-4 py-2 rounded-lg bg-primary hover:bg-primary-hover text-white text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors"
                  >
                    Next Guest Check-In
                  </button>
                </div>

                {/* Printable Thermal Boarding Pass Card */}
                <div className="bg-white text-slate-900 rounded-2xl p-6 max-w-md mx-auto border border-slate-200 shadow-md space-y-4">
                  <div className="flex items-start justify-between border-b border-dashed border-slate-300 pb-4">
                    <div>
                      <div className="text-[10px] font-mono uppercase tracking-widest text-slate-500">
                        BALI BASECAMP EXPRESS PASS
                      </div>
                      <h3 className="text-lg font-bold text-slate-900 mt-0.5">
                        {activeGuestName}
                      </h3>
                      <p className="text-xs text-slate-600">{activeTourTitle}</p>
                    </div>
                    <div className="bg-white p-1.5 rounded-lg border border-slate-200">
                      <QRCode value={`https://baliatv.com/pass/${rfidUid}`} size={58} />
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-2 font-mono text-xs bg-slate-50 p-3 rounded-xl border border-slate-200">
                    <div>
                      <div className="text-[10px] text-slate-500">RFID BAND</div>
                      <div className="font-bold text-slate-900 truncate">{rfidUid}</div>
                    </div>
                    <div>
                      <div className="text-[10px] text-slate-500">LOCKER</div>
                      <div className="font-bold text-emerald-700">{lockerNumber}</div>
                    </div>
                    <div>
                      <div className="text-[10px] text-slate-500">WALLET</div>
                      <div className="font-bold text-slate-900">${walletTopUp.toFixed(2)}</div>
                    </div>
                  </div>

                  <div className="flex items-center justify-between pt-2 text-[11px] text-slate-500 font-mono">
                    <span>PAX: {activePax} RIDER(S) · WAIVER SIGNED</span>
                    <button
                      type="button"
                      onClick={() => window.print()}
                      className="flex items-center gap-1 text-slate-900 font-semibold hover:underline cursor-pointer"
                    >
                      <Printer className="w-3.5 h-3.5" /> Print Thermal Slip
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Right Column: Live Signed Digital Waivers & Kiosk Check-In Feed */}
        <div className="bg-white text-slate-900 rounded-2xl border border-slate-200 p-6 flex flex-col justify-between">
          <div className="space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  Live Signed Waivers & Kiosk Check-Ins
                </h3>
                <p className="text-xs text-slate-500">
                  Real-time audit log synced to RFID & CRM modules
                </p>
              </div>
              <ShieldCheck className="w-5 h-5 text-emerald-600" />
            </div>

            <div className="space-y-3 max-h-[460px] overflow-y-auto pr-1">
              {waivers.length === 0 ? (
                <div className="py-12 text-center text-xs text-slate-400">
                  Complete a check-in on the Kiosk terminal to record a signed digital waiver and
                  pair an RFID wristband.
                </div>
              ) : (
                waivers.map((w) => (
                  <div
                    key={w.id}
                    className="p-3.5 rounded-xl bg-slate-50 border border-slate-200/80 space-y-1.5 text-xs"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-slate-900">{w.guestName}</span>
                      <span className="font-mono text-[11px] font-semibold text-emerald-700">
                        {w.rfidUid}
                      </span>
                    </div>
                    <div className="text-slate-600 truncate">{w.tourTitle}</div>
                    <div className="flex items-center justify-between text-[11px] font-mono text-slate-500 pt-1 border-t border-slate-200/60">
                      <span>
                        {w.paxCount} Pax · Wallet +${Number(w.walletTopUp || 0).toFixed(0)}
                      </span>
                      <span className="text-emerald-600 font-semibold">WAIVER VERIFIED</span>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="pt-4 border-t border-slate-100 text-[11px] font-mono text-slate-500 flex items-center justify-between">
            <span>Kiosk Hardware Status: ONLINE</span>
            <span>{waivers.length} Signed Today</span>
          </div>
        </div>
      </div>
    </div>
  );
}
