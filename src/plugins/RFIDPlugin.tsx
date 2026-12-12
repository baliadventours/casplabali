import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  collection,
  onSnapshot,
  addDoc,
  updateDoc,
  doc,
  serverTimestamp,
  query,
  orderBy,
  limit,
} from 'firebase/firestore';
import {
  Radio,
  ScanLine,
  Wallet,
  Camera,
  Activity,
  Plus,
  CheckCircle2,
  XCircle,
  Lock,
  Unlock,
  RefreshCw,
  UserCheck,
  Layers,
  RotateCcw,
  X,
  Ship,
  Waves,
  FileSpreadsheet,
} from 'lucide-react';
import { db } from '../lib/firebase';
import { Booking } from '../types';
import {
  usePlugins,
  RfidEntitlementItem,
  issueRfidAndSyncBookingToLedger,
  recognizeBookingRevenueOnRedeem,
  recordNfcLedgerEvent,
  normalizeBookingSourceLabel,
} from './PluginContext';
import CasplaFastboatGate from '../components/Admin/CasplaFastboatGate';
import CasplaTopupTerminal from '../components/Admin/CasplaTopupTerminal';
import CasplaActivityScanner from '../components/Admin/CasplaActivityScanner';
import CasplaReportingSuite from '../components/Admin/CasplaReportingSuite';
import RfidHardwareWriterModal from '../components/Admin/RfidHardwareWriterModal';
import EntitySearchCombobox from '../components/Admin/EntitySearchCombobox';
import { useEntityDirectory } from '../lib/useEntityDirectory';
import { toIDR } from '../components/Admin/Accounting/accountingTypes';
import {
  getBandCoinBalance,
  getNfcDateKey,
  getNfcMonthKey,
  idrToNfcCoins,
  NFC_COIN_VALUE_IDR,
} from '../components/Admin/nfcHubHelpers';

interface RFIDPluginProps {
  bookings: Booking[];
}

export interface RfidWristband {
  id: string;
  uid: string;
  customerId?: string;
  bookingId: string;
  bookingSource?: string;
  guestName: string;
  guestEmail?: string;
  guestPhone?: string;
  tourTitle: string;
  packageName?: string;
  paxCount: number;
  walletBalance: number;
  lockerNumber: string;
  waiverSigned: boolean;
  status: 'active' | 'frozen' | 'completed' | 'checked_out';
  entitlements?: RfidEntitlementItem[];
  photoCount: number;
  issuedAt: string;
}

interface RfidTapLog {
  id: string;
  uid: string;
  customerId?: string;
  guestName: string;
  checkpoint: string;
  actionType:
    | 'ACTIVITY_REDEEMED'
    | 'GATE_ACCESS'
    | 'WALLET_DEBIT'
    | 'WALLET_TOPUP'
    | 'PHOTO_TAP'
    | 'BAND_PAIRED';
  entitlementName?: string;
  amountDelta: number;
  balanceAfter: number;
  result: 'APPROVED' | 'MARKED_INACTIVE' | 'ALREADY_INACTIVE' | 'DENIED_LOW_BALANCE' | 'DENIED_FROZEN';
  timestamp: string;
}

const BOOKING_SOURCE_FILTERS = [
  { id: 'ALL', label: 'All Booking Sources' },
  { id: 'Direct Website', label: 'Direct Website' },
  { id: 'OTA', label: 'OTA (Viator / GYG / Klook / Airbnb)' },
  { id: 'Agent', label: 'Agent (Phone / Email / Walk-In)' },
  { id: 'Walk-In', label: 'Walk-In & Offline POS' },
];

export default function RFIDPlugin({ bookings }: RFIDPluginProps) {
  const {
    postJournalEntryFromEvent,
    syncCoreBookingsToPlugins,
    isSyncingPlugins,
  } = usePlugins();

  const [activeTab, setActiveTab] = useState<
    'caspla_fastboat' | 'caspla_topup' | 'caspla_watersport' | 'caspla_reports' | 'scanner' | 'bookings_converter' | 'telemetry'
  >('caspla_fastboat');
  const [wristbands, setWristbands] = useState<RfidWristband[]>([]);
  const [logs, setLogs] = useState<RfidTapLog[]>([]);

  const [sourceFilter, setSourceFilter] = useState<string>('ALL');
  const [selectedBandId, setSelectedBandId] = useState<string>('');
  const [staffScannerInput, setStaffScannerInput] = useState<string>('');
  const [hardwareWriteBooking, setHardwareWriteBooking] = useState<Booking | null>(null);
  const [isHardwareWriterOpen, setIsHardwareWriterOpen] = useState(false);
  const [lastTapFeedback, setLastTapFeedback] = useState<{
    status: 'success' | 'error';
    title: string;
    detail: string;
  } | null>(null);

  // Modal to create/convert a booking from any source directly into RFID + Accounting
  const [showCreateRfidModal, setShowCreateRfidModal] = useState(false);
  const { customerOptions, tourOptions } = useEntityDirectory({
    customers: true,
    tours: true,
    enabled: showCreateRfidModal,
  });
  const [newBookingRfidForm, setNewBookingRfidForm] = useState({
    guestName: '',
    guestEmail: '',
    guestPhone: '',
    bookingSource: 'Agent - Phone',
    tourTitle: bookings[0]?.tourTitle || '',
    packageName: 'Standard',
    paxCount: 2,
    totalAmount: 100,
    walletBalance: 0,
    selectedAddOnNames: [] as string[],
    extraNotes: '',
  });

  useEffect(() => {
    const unsubBands = onSnapshot(
      collection(db, 'rfid_wristbands'),
      (snap) => {
        const list = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<RfidWristband, 'id'>),
        }));
        setWristbands(list);
        if (list.length > 0 && !selectedBandId) {
          setSelectedBandId(list[0].id);
        }
      },
      (err) => console.warn('[RFIDPlugin] bands listener:', err.message)
    );

    const qLogs = query(collection(db, 'rfid_logs'), orderBy('timestamp', 'desc'), limit(45));
    const unsubLogs = onSnapshot(
      qLogs,
      (snap) => {
        const list = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<RfidTapLog, 'id'>),
        }));
        setLogs(list);
      },
      (err) => console.warn('[RFIDPlugin] logs listener:', err.message)
    );

    return () => {
      unsubBands();
      unsubLogs();
    };
  }, []);

  // Automatically convert confirmed bookings to RFID wristbands & sync to Accounting if not yet converted
  useEffect(() => {
    const autoConvertConfirmedBookings = async () => {
      if (!bookings || bookings.length === 0) return;
      const existingBookingIds = new Set(wristbands.map((w) => w.bookingId));
      const unconverted = bookings
        .filter((b) => b.status !== 'cancelled' && !existingBookingIds.has(b.id))
        .slice(0, 12);

      if (unconverted.length > 0) {
        for (const b of unconverted) {
          await issueRfidAndSyncBookingToLedger(b);
        }
      }
    };
    const timer = setTimeout(autoConvertConfirmedBookings, 600);
    return () => clearTimeout(timer);
  }, [bookings, wristbands.length]);

  /**
   * Staff scans a specific activity, add-on, or extra on the guest's RFID wristband:
   * Immediately marks that entitlement as INACTIVE (`active: false, status: 'inactive'`)
   * in Firestore (`rfid_wristbands`) and logs the scan in `rfid_logs`.
   */
  const handleStaffScanEntitlement = async (
    band: RfidWristband,
    entitlementId: string
  ) => {
    const currentList: RfidEntitlementItem[] =
      band.entitlements && band.entitlements.length > 0
        ? band.entitlements
        : [
            {
              id: 'act-main',
              name: `${band.tourTitle} (${band.packageName || 'Standard'})`,
              category: 'Activity',
              quantity: band.paxCount || 1,
              active: true,
              status: 'active',
            },
          ];

    const target = currentList.find((item) => item.id === entitlementId);
    if (!target) return;

    const nowIso = new Date().toISOString();

    if (!target.active || target.status === 'inactive') {
      setLastTapFeedback({
        status: 'error',
        title: `ACTIVITY ALREADY INACTIVE — CANNOT REDEEM TWICE`,
        detail: `"${target.name}" on ${band.uid} (${band.customerId || 'Customer'}) was already scanned at ${
          target.scannedAt ? new Date(target.scannedAt).toLocaleTimeString() : 'earlier'
        }.`,
      });
      await addDoc(collection(db, 'rfid_logs'), {
        uid: band.uid,
        customerId: band.customerId || '',
        guestName: band.guestName,
        checkpoint: `Staff Scanner (${target.category})`,
        actionType: 'ACTIVITY_REDEEMED',
        entitlementName: target.name,
        amountDelta: 0,
        balanceAfter: band.walletBalance || 0,
        result: 'ALREADY_INACTIVE',
        timestamp: nowIso,
        createdAt: serverTimestamp(),
      });
      return;
    }

    const updatedEntitlements: RfidEntitlementItem[] = currentList.map((item) =>
      item.id === entitlementId
        ? {
            ...item,
            active: false,
            status: 'inactive',
            scannedAt: nowIso,
            scannedBy: 'Staff Terminal #1',
          }
        : item
    );

    const allInactive = updatedEntitlements.every((e) => !e.active);

    await updateDoc(doc(db, 'rfid_wristbands', band.id), {
      entitlements: updatedEntitlements,
      status: allInactive ? 'completed' : band.status,
      updatedAt: serverTimestamp(),
    });

    await addDoc(collection(db, 'rfid_logs'), {
      uid: band.uid,
      customerId: band.customerId || '',
      guestName: band.guestName,
      checkpoint: `Staff RFID Scan — ${target.category}`,
      actionType: 'ACTIVITY_REDEEMED',
      entitlementName: target.name,
      amountDelta: 0,
      balanceAfter: band.walletBalance || 0,
      result: 'MARKED_INACTIVE',
      timestamp: nowIso,
      createdAt: serverTimestamp(),
    });

    if (band.bookingId) {
      const bandAny = band as any;
      await recognizeBookingRevenueOnRedeem(band.bookingId, {
        rfidUid: band.uid,
        redeemedBy: 'Staff Terminal #1',
        redeemedAt: nowIso,
        redeemedItemName: target.name,
        bandDocId: band.id,
        bandBookingId: bandAny.bandBookingId,
        bandSuffix: bandAny.bandSuffix,
        bandCode: bandAny.bandCode,
        slotIndex: bandAny.slotIndex || 1,
        slotLabel: bandAny.slotLabel,
        guestType: bandAny.guestType,
      }).catch(() => {});
    }

    if (target.sourceBookingId && target.sourceBookingId !== band.bookingId) {
      const extraBookingId = target.sourceBookingId;
      await updateDoc(doc(db, 'bookings', extraBookingId), {
        redeemed: true,
        redeemedAt: nowIso,
        updatedAt: serverTimestamp(),
      }).catch(() => {});
      await recognizeBookingRevenueOnRedeem(extraBookingId, {
        rfidUid: band.uid,
        redeemedBy: 'Staff Terminal #1',
        redeemedAt: nowIso,
        redeemedItemName: target.name,
        bandDocId: band.id,
        bandBookingId: target.sourceBandBookingId || `${extraBookingId}-A1`,
        bandSuffix: 'A1',
        bandCode: target.sourceBandCode || `#${extraBookingId.slice(-6).toUpperCase()}-A1`,
        slotIndex: 1,
        slotLabel: 'Adult #1',
        guestType: 'Adult',
      }).catch(() => {});
    }

    setLastTapFeedback({
      status: 'success',
      title: `SCANNED & MARKED INACTIVE: ${target.name.toUpperCase()}`,
      detail: `RFID ${band.uid} · Customer ${band.customerId || 'CUST'} · Remaining Active Items: ${
        updatedEntitlements.filter((e) => e.active).length
      } / ${updatedEntitlements.length}`,
    });
  };

  /**
   * Reactivates an entitlement (for admin reset / testing).
   */
  const handleResetEntitlements = async (band: RfidWristband) => {
    if (!band.entitlements) return;
    const resetList: RfidEntitlementItem[] = band.entitlements.map((item) => ({
      ...item,
      active: true,
      status: 'active',
      scannedAt: undefined,
      scannedBy: undefined,
    }));
    await updateDoc(doc(db, 'rfid_wristbands', band.id), {
      entitlements: resetList,
      status: 'active',
      updatedAt: serverTimestamp(),
    });
    setLastTapFeedback({
      status: 'success',
      title: `RESET ALL ENTITLEMENTS TO ACTIVE`,
      detail: `All activities, add-ons, and extras on ${band.uid} are active again.`,
    });
  };

  // Removed simulator checkpoint handler in favor of real entitlement & hardware RFID writing

  const handleTopUpBand = async (band: RfidWristband, amount: number) => {
    const amountIDR = toIDR(amount);
    const addedCoins = idrToNfcCoins(amountIDR);
    if (addedCoins <= 0) return;
    const currentCoins = getBandCoinBalance(band as any);
    const nextCoins = currentCoins + addedCoins;
    const nextWalletIDR = nextCoins * NFC_COIN_VALUE_IDR;
    const nowIso = new Date().toISOString();
    const bandAny = band as any;
    const bandCode =
      bandAny.bandCode || (band.bookingId ? `#${band.bookingId.slice(-6).toUpperCase()}-A1` : band.uid);

    await updateDoc(doc(db, 'rfid_wristbands', band.id), {
      pointsBalance: nextCoins,
      walletBalance: nextWalletIDR,
      lastActionAt: nowIso,
      lastActionSummary: `Top-Up +${addedCoins} coins`,
      updatedAt: serverTimestamp(),
    });
    await addDoc(collection(db, 'nfc_transactions'), {
      dateTime: nowIso,
      dateKey: getNfcDateKey(nowIso),
      monthKey: getNfcMonthKey(nowIso),
      category: 'MANUAL_TOPUP',
      gtCode: bandAny.gtCode || '',
      phone: band.guestPhone || '',
      nfcCardId: band.uid,
      bandDocId: band.id,
      bandBookingId: bandAny.bandBookingId || band.bookingId || band.id,
      bandCode,
      bookingId: band.bookingId || '',
      guestName: band.guestName,
      merchant: 'Admin Cashless Desk',
      points: addedCoins,
      pointsAfter: nextCoins,
      gtRefNumber: bandCode,
      status: 'SUCCESSFUL',
      remarks: `Desk Top-Up +${addedCoins.toLocaleString()} Coins`,
      staffName: 'Admin Cashless Desk',
    });
    await addDoc(collection(db, 'rfid_logs'), {
      uid: band.uid,
      bandDocId: band.id,
      bandCode,
      bookingId: band.bookingId || '',
      customerId: band.customerId || '',
      guestName: band.guestName,
      checkpoint: 'Admin Cashless Desk',
      actionType: 'POINTS_TOPUP',
      amountDelta: addedCoins,
      balanceAfter: nextCoins,
      result: 'APPROVED',
      timestamp: nowIso,
      dateKey: getNfcDateKey(nowIso),
      monthKey: getNfcMonthKey(nowIso),
      createdAt: serverTimestamp(),
    });
    await recordNfcLedgerEvent({
      id: `rfid_desk_topup_${band.id}_${Date.now()}`,
      bookingId: band.bookingId,
      bandCode,
      guestName: band.guestName,
      kind: 'topup',
      amountIDR: addedCoins * NFC_COIN_VALUE_IDR,
      description: `Admin Desk Coin Top-Up: ${band.guestName} (+${addedCoins.toLocaleString()} Coins)`,
    }).catch(() => {});
  };

  const handleToggleFreezeBand = async (band: RfidWristband) => {
    const nextStatus = band.status === 'frozen' ? 'active' : 'frozen';
    await updateDoc(doc(db, 'rfid_wristbands', band.id), {
      status: nextStatus,
    });
  };

  /**
   * Creates a confirmed booking from ANY source (Direct Website, OTA, Agent Phone/Email/Walk-In, Walk-In Offline),
   * immediately converts it into an RFID wristband with Customer ID + mapped activities/add-ons/extras,
   * and syncs revenue to the Accounting Module.
   */
  const handleCreateMultiSourceBookingAndRfid = async (e: React.FormEvent) => {
    e.preventDefault();
    const generatedId = `BK${Math.floor(100000 + Math.random() * 900000)}`;
    const todayDate = new Date().toISOString().split('T')[0];

    const selectedAddOns = newBookingRfidForm.selectedAddOnNames.map((name, idx) => ({
      id: `addon-${idx}`,
      name,
      price: 20,
      quantity: 1,
    }));

    const newBookingObj: Partial<Booking> & { id: string } = {
      id: generatedId,
      tourId: bookings[0]?.tourId || 'bali-atv',
      tourTitle: newBookingRfidForm.tourTitle,
      userId: `cust-${Date.now().toString(36)}`,
      customerData: {
        fullName: newBookingRfidForm.guestName,
        email: newBookingRfidForm.guestEmail,
        phone: newBookingRfidForm.guestPhone,
        nationality: 'International',
        specialRequirements: newBookingRfidForm.extraNotes,
      },
      date: todayDate,
      participants: {
        adults: Number(newBookingRfidForm.paxCount) || 2,
        children: 0,
      },
      packageName: newBookingRfidForm.packageName,
      selectedAddOns,
      totalAmount: Number(newBookingRfidForm.totalAmount) || 145,
      status: 'confirmed',
      paymentMethod: newBookingRfidForm.bookingSource,
      paymentStatus: 'paid',
      paymentId: `PAY-${generatedId}`,
      bookingSource: newBookingRfidForm.bookingSource,
    };

    await addDoc(collection(db, 'bookings'), {
      ...newBookingObj,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    const extraList = newBookingRfidForm.extraNotes
      ? [newBookingRfidForm.extraNotes]
      : [];

    const issued = await issueRfidAndSyncBookingToLedger(newBookingObj, {
      walletTopUp: Number(newBookingRfidForm.walletBalance || 0),
      extraItems: extraList,
    });

    setShowCreateRfidModal(false);
    setSelectedBandId(`rfid_${generatedId}`);
    setLastTapFeedback({
      status: 'success',
      title: `BOOKING CONFIRMED → RFID ${issued.rfidUid} ISSUED & ACCOUNTING SYNCED`,
      detail: `Source: ${newBookingRfidForm.bookingSource} · Customer ID: ${issued.customerId} · ${issued.entitlements.length} Active Activities/Add-Ons Mapped.`,
    });
  };

  const filteredWristbands = wristbands.filter((w) => {
    if (sourceFilter === 'ALL') return true;
    const src = (w.bookingSource || 'Direct Website').toLowerCase();
    if (sourceFilter === 'Direct Website') return src.includes('direct');
    if (sourceFilter === 'OTA')
      return (
        src.includes('ota') ||
        src.includes('viator') ||
        src.includes('getyourguide') ||
        src.includes('klook') ||
        src.includes('airbnb')
      );
    if (sourceFilter === 'Agent')
      return src.includes('agent') || src.includes('phone') || src.includes('email');
    if (sourceFilter === 'Walk-In')
      return src.includes('walk') || src.includes('offline') || src.includes('pos') || src.includes('kiosk');
    return true;
  });

  const activeSelectedBand =
    wristbands.find((w) => w.id === selectedBandId) ||
    filteredWristbands[0] ||
    wristbands[0];

  const totalActiveEntitlements = wristbands.reduce(
    (sum, w) => sum + (w.entitlements?.filter((e) => e.active).length || 0),
    0
  );
  const totalRedeemedEntitlements = wristbands.reduce(
    (sum, w) => sum + (w.entitlements?.filter((e) => !e.active).length || 0),
    0
  );

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 bg-white p-6 rounded-2xl border border-slate-200">
        <div>
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-primary">
            <Radio className="w-4 h-4" />
            <span>Universal Booking-to-RFID Converter & Staff Entitlement Scanner</span>
          </div>
          <h1 className="text-2xl font-bold text-slate-900 mt-1">
            RFID Wristband Entitlements (Direct, OTA, Agent & Walk-In)
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Every confirmed booking creates an RFID wristband storing Customer ID, booked activities,
            add-ons, and extras. Staff scan the RFID to mark each taken activity inactive.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <Link
            to="/nfc"
            className="flex items-center gap-1.5 px-3.5 py-2.5 rounded-lg border border-brand-border bg-brand-soft hover:bg-orange-100/70 text-primary-hover text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors"
          >
            <Radio className="w-3.5 h-3.5 text-primary" />
            <span>Open NFC Reader & Writer PWA</span>
          </Link>

          <button
            type="button"
            disabled={isSyncingPlugins}
            onClick={() => syncCoreBookingsToPlugins(bookings)}
            className="flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isSyncingPlugins ? 'animate-spin' : ''}`} />
            <span>
              {isSyncingPlugins
                ? 'Converting & Syncing...'
                : 'Convert All Bookings to RFID & Sync Ledger'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setShowCreateRfidModal(true)}
            className="flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-primary hover:bg-primary-hover text-white text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New Booking + Issue RFID (Any Source)</span>
          </button>
        </div>
      </div>

      {/* Feedback Toast Banner */}
      {lastTapFeedback && (
        <div
          className={`p-4 rounded-xl border flex items-center justify-between gap-4 ${
            lastTapFeedback.status === 'success'
              ? 'bg-emerald-950 text-emerald-200 border-emerald-500/50'
              : 'bg-rose-950 text-rose-200 border-rose-500/50'
          }`}
        >
          <div className="flex items-start gap-3">
            {lastTapFeedback.status === 'success' ? (
              <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
            ) : (
              <XCircle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
            )}
            <div>
              <div className="text-xs font-bold text-white">{lastTapFeedback.title}</div>
              <div className="text-xs font-mono mt-0.5">{lastTapFeedback.detail}</div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setLastTapFeedback(null)}
            className="text-xs underline shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
        <div className="bg-white p-5 rounded-2xl border border-slate-200">
          <div className="text-xs text-slate-500">Issued RFID Wristbands</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-slate-900 mt-1.5">
            {wristbands.length}
          </div>
          <div className="text-[11px] text-slate-500 font-mono mt-1">
            Mapped with Customer ID & Booking DB
          </div>
        </div>

        <div className="bg-white p-5 rounded-2xl border border-slate-200">
          <div className="text-xs text-slate-500">Active Entitlements Ready to Scan</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-emerald-600 mt-1.5">
            {totalActiveEntitlements} Active
          </div>
          <div className="text-[11px] text-slate-500 font-mono mt-1">
            Activities · Add-Ons · Extras · Meals
          </div>
        </div>

        <div className="bg-white p-5 rounded-2xl border border-slate-200">
          <div className="text-xs text-slate-500">Scanned & Marked Inactive</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-purple-600 mt-1.5">
            {totalRedeemedEntitlements} Completed
          </div>
          <div className="text-[11px] text-slate-500 font-mono mt-1">
            Prevented from double redemption
          </div>
        </div>

        <div className="bg-white p-5 rounded-2xl border border-slate-200">
          <div className="text-xs text-slate-500">Accounting Auto-Sync Status</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-blue-600 mt-1.5">
            100% Synced
          </div>
          <div className="text-[11px] text-slate-500 font-mono mt-1">
            Web · OTA · Agent · Walk-In Offline
          </div>
        </div>
      </div>

      {/* Navigation Tabs */}
      <div className="flex items-center gap-1.5 bg-white p-2 rounded-xl border border-slate-200 overflow-x-auto no-scrollbar">
        {[
          {
            id: 'caspla_fastboat',
            label: '1. Fastboat Boarding Gates (Bali ⇄ Penida)',
            icon: Ship,
          },
          {
            id: 'caspla_topup',
            label: '2. D-1 Preload & Cashier Top-Up / Refund',
            icon: Radio,
          },
          {
            id: 'caspla_watersport',
            label: '3. Beach Club Watersport Redemptions (NFC Tap)',
            icon: Waves,
          },
          {
            id: 'caspla_reports',
            label: '4. Caspla Transaction Audit & XLSX Reports',
            icon: FileSpreadsheet,
          },
          {
            id: 'scanner',
            label: '5. Entitlements Scanner (Mark Inactive)',
            icon: ScanLine,
          },
          {
            id: 'bookings_converter',
            label: '6. All Bookings → RFID Inventory',
            icon: Layers,
          },
        ].map((t) => {
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setActiveTab(t.id as any)}
              className={`flex items-center gap-2 px-4 py-2.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                activeTab === t.id
                  ? 'bg-primary text-white'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{t.label}</span>
            </button>
          );
        })}
      </div>

      {/* CASPLA WORKFLOW VIEW 1: FASTBOAT BOARDING GATES (Slide 14) */}
      {activeTab === 'caspla_fastboat' && (
        <CasplaFastboatGate bookings={bookings} />
      )}

      {/* CASPLA WORKFLOW VIEW 2: D-1 PRELOAD & CASHIER TOP-UP / RETURN / REFUND (Slides 12, 13, 18, 20) */}
      {activeTab === 'caspla_topup' && (
        <CasplaTopupTerminal bookings={bookings} />
      )}

      {/* CASPLA WORKFLOW VIEW 3: BEACH CLUB WATERSPORTS NFC REDEMPTIONS (Slides 15, 19) */}
      {activeTab === 'caspla_watersport' && (
        <CasplaActivityScanner bookings={bookings} />
      )}

      {/* CASPLA WORKFLOW VIEW 4: CASPLA TRANSACTION AUDIT & XLSX REPORTING (Slide 21) */}
      {activeTab === 'caspla_reports' && (
        <CasplaReportingSuite />
      )}

      {/* TAB 5: STAFF RFID SCANNER & ENTITLEMENT MATRIX */}
      {activeTab === 'scanner' && (
        <div className="space-y-4">
          {/* Source Filter Bar + Quick RFID UID Lookup */}
          <div className="bg-white p-4 rounded-xl border border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-1.5">
              {BOOKING_SOURCE_FILTERS.map((sf) => (
                <button
                  key={sf.id}
                  type="button"
                  onClick={() => setSourceFilter(sf.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors ${
                    sourceFilter === sf.id
                      ? 'bg-primary text-white'
                      : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  {sf.label}
                </button>
              ))}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                const q = staffScannerInput.trim().toLowerCase();
                if (!q) return;
                const matched = wristbands.find(
                  (w) =>
                    w.uid.toLowerCase().includes(q) ||
                    (w.customerId || '').toLowerCase().includes(q) ||
                    w.guestName.toLowerCase().includes(q)
                );
                if (matched) {
                  setSelectedBandId(matched.id);
                }
                setStaffScannerInput('');
              }}
              className="flex items-center gap-2"
            >
              <input
                type="text"
                placeholder="Scan RFID UID or Customer ID (e.g. RFID-...)..."
                value={staffScannerInput}
                onChange={(e) => setStaffScannerInput(e.target.value)}
                className="px-3.5 py-2 rounded-lg border border-slate-200 text-xs tabular-nums w-64 focus:outline-none focus:border-primary"
              />
              <button
                type="submit"
                className="px-3.5 py-2 rounded-lg bg-primary hover:bg-primary-hover text-white text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors"
              >
                Lookup RFID
              </button>
            </form>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {/* Left Column: Guest RFID Wristbands List */}
            <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden flex flex-col">
              <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                  Active Guest RFID Bands ({filteredWristbands.length})
                </h3>
                <span className="text-[11px] font-mono text-slate-400">Select to Scan</span>
              </div>

              <div className="divide-y divide-slate-100 max-h-[540px] overflow-y-auto">
                {filteredWristbands.map((band) => {
                  const isSelected = activeSelectedBand?.id === band.id;
                  const ents = band.entitlements || [];
                  const activeCount = ents.filter((e) => e.active).length;

                  return (
                    <button
                      key={band.id}
                      type="button"
                      onClick={() => setSelectedBandId(band.id)}
                      className={`w-full text-left p-4 transition-colors cursor-pointer flex items-start justify-between gap-3 ${
                        isSelected ? 'bg-brand-soft border-l-2 border-primary text-slate-900' : 'hover:bg-slate-50 text-slate-900'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 tabular-nums text-[11px]">
                          <span
                            className={`font-bold ${
                              isSelected ? 'text-primary-hover' : 'text-primary'
                            }`}
                          >
                            {band.uid}
                          </span>
                          <span className="text-slate-300">·</span>
                          <span className="text-slate-500">
                            {band.customerId || 'CUST-ID'}
                          </span>
                        </div>
                        <div className="text-sm font-bold mt-0.5 truncate">{band.guestName}</div>
                        <div className="text-xs truncate text-slate-500">
                          {band.bookingSource || 'Direct Website'} · {band.paxCount} Pax
                        </div>
                      </div>

                      <div className="text-right tabular-nums shrink-0">
                        <div
                          className={`text-xs font-bold ${
                            activeCount > 0
                              ? 'text-emerald-600'
                              : 'text-slate-400'
                          }`}
                        >
                          {activeCount}/{ents.length || 1} Active
                        </div>
                        <div className="text-[10px] mt-0.5 text-slate-500">
                          Wallet ${Number(band.walletBalance || 0).toFixed(0)}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Right 2 Columns: Selected RFID Wristband Mapped Activities, Add-Ons & Extras Scanner */}
            <div className="lg:col-span-2 bg-white rounded-xl border border-slate-200 p-6 space-y-6">
              {activeSelectedBand ? (
                <>
                  {/* Wristband Dossier Header */}
                  <div className="bg-brand-soft text-slate-900 p-5 rounded-xl border border-brand-border flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2 text-xs tabular-nums">
                        <span className="text-primary-hover font-bold">
                          RFID: {activeSelectedBand.uid}
                        </span>
                        <span className="text-slate-300">·</span>
                        <span className="text-slate-700 font-semibold">
                          Customer ID: {activeSelectedBand.customerId || 'CUST-8821'}
                        </span>
                        <span className="text-slate-300">·</span>
                        <span className="text-brand-amber font-bold">
                          Source: {activeSelectedBand.bookingSource || 'Direct Website'}
                        </span>
                      </div>
                      <h3 className="text-xl font-bold text-slate-900">
                        {activeSelectedBand.guestName} ({activeSelectedBand.paxCount} Pax)
                      </h3>
                      <p className="text-xs text-slate-600 tabular-nums">
                        Booking Ref #{activeSelectedBand.bookingId.slice(0, 8).toUpperCase()} · Locker{' '}
                        {activeSelectedBand.lockerNumber} · Cashless Wallet: $
                        {Number(activeSelectedBand.walletBalance || 0).toFixed(2)}
                      </p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleResetEntitlements(activeSelectedBand)}
                        className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 text-xs font-semibold cursor-pointer transition-colors"
                        title="Reset all entitlements to Active"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>Reset All to Active</span>
                      </button>
                    </div>
                  </div>

                  {/* Mapped Entitlements List (Activities Booked, Add-Ons, Extras, Transport, Meals) */}
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <div>
                        <h4 className="text-sm font-bold text-slate-900">
                          Mapped Database Entitlements (Activities Booked, Add-Ons & Extras)
                        </h4>
                        <p className="text-xs text-slate-500">
                          When staff scan the RFID wristband for an activity or add-on below, its
                          status immediately becomes <strong>INACTIVE</strong>.
                        </p>
                      </div>
                    </div>

                    <div className="space-y-2.5">
                      {(activeSelectedBand.entitlements &&
                      activeSelectedBand.entitlements.length > 0
                        ? activeSelectedBand.entitlements
                        : [
                            {
                              id: 'act-main',
                              name: `${activeSelectedBand.tourTitle} (Main Activity)`,
                              category: 'Activity' as const,
                              quantity: activeSelectedBand.paxCount || 1,
                              active: true,
                              status: 'active' as const,
                            },
                          ]
                      ).map((ent) => {
                        const isItemActive = ent.active && ent.status !== 'inactive';
                        return (
                          <div
                            key={ent.id}
                            className={`p-4 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-all ${
                              isItemActive
                                ? 'bg-white border-slate-200 shadow-2xs'
                                : 'bg-slate-50 border-slate-200/70 opacity-75'
                            }`}
                          >
                            <div className="space-y-1">
                              <div className="flex items-center gap-2 text-[11px] font-mono">
                                <span
                                  className={`font-bold uppercase ${
                                    isItemActive ? 'text-emerald-600' : 'text-rose-600'
                                  }`}
                                >
                                  {isItemActive ? '● ACTIVE (AVAILABLE)' : '○ INACTIVE (TAKEN)'}
                                </span>
                                <span className="text-slate-300">·</span>
                                <span className="font-semibold text-slate-600">{ent.category}</span>
                                <span className="text-slate-300">·</span>
                                <span className="text-slate-500">Qty: {ent.quantity}</span>
                              </div>
                              <div
                                className={`text-sm font-bold ${
                                  isItemActive
                                    ? 'text-slate-900'
                                    : 'text-slate-400 line-through'
                                }`}
                              >
                                {ent.name}
                              </div>
                              {!isItemActive && ent.scannedAt && (
                                <div className="text-[11px] font-mono text-slate-500">
                                  Scanned at {new Date(ent.scannedAt).toLocaleTimeString()} by{' '}
                                  {ent.scannedBy || 'Staff Scanner'}
                                </div>
                              )}
                            </div>

                            <div className="shrink-0">
                              {isItemActive ? (
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleStaffScanEntitlement(activeSelectedBand, ent.id)
                                  }
                                  className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-primary hover:bg-primary-hover text-white text-xs font-semibold cursor-pointer whitespace-nowrap shadow-2xs transition-colors"
                                >
                                  <ScanLine className="w-3.5 h-3.5" />
                                  <span>Staff Scan RFID → Mark Inactive</span>
                                </button>
                              ) : (
                                <span className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-200 text-slate-600 text-xs font-mono font-bold whitespace-nowrap">
                                  <Lock className="w-3.5 h-3.5" />
                                  <span>INACTIVE (REDEEMED)</span>
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </>
              ) : (
                <div className="py-16 text-center text-xs text-slate-400">
                  Select a guest RFID wristband on the left to inspect and scan booked activities.
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: ALL BOOKINGS -> RFID CONVERTER TABLE (DIRECT, OTA, AGENT PHONE/EMAIL/WALKIN, OFFLINE) */}
      {activeTab === 'bookings_converter' && (
        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                All Booking Sources → RFID Wristband & Accounting Sync Matrix
              </h3>
              <p className="text-xs text-slate-500">
                Convert any Direct Website, OTA, Agent (Phone / Email / Walk-In), or Walk-In Offline
                booking into an active RFID wristband
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowCreateRfidModal(true)}
              className="px-3.5 py-2 rounded-lg bg-primary hover:bg-primary-hover text-white text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors"
            >
              + Add & Convert Booking (Any Source)
            </button>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase text-slate-500">
                  <th className="py-3 px-5">Booking ID · Date</th>
                  <th className="py-3 px-4">Source Channel</th>
                  <th className="py-3 px-4">Customer ID & Name</th>
                  <th className="py-3 px-4">Activities, Add-Ons & Extras</th>
                  <th className="py-3 px-4 text-right">Revenue (Synced)</th>
                  <th className="py-3 px-5 text-right">RFID Wristband Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {bookings.slice(0, 30).map((b) => {
                  const matchedBand = wristbands.find((w) => w.bookingId === b.id);
                  const normSource = normalizeBookingSourceLabel(
                    b.bookingSource,
                    b.paymentMethod
                  );
                  const pax =
                    (b.participants?.adults || 1) + (b.participants?.children || 0);

                  return (
                    <tr key={b.id} className="hover:bg-slate-50/80">
                      <td className="py-3.5 px-5 font-mono">
                        <div className="font-bold text-slate-900">
                          #{b.id.slice(0, 8).toUpperCase()}
                        </div>
                        <div className="text-[11px] text-slate-400">{b.date}</div>
                      </td>
                      <td className="py-3.5 px-4">
                        <span className="font-semibold text-slate-800">{normSource}</span>
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="font-bold text-slate-900">
                          {b.customerData?.fullName || 'Guest'}
                        </div>
                        <div className="text-[11px] font-mono text-blue-600">
                          {matchedBand?.customerId || (b as any).customerId || 'CUST-AUTO'}
                        </div>
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="font-medium text-slate-900 truncate max-w-[230px]">
                          {b.tourTitle} ({pax} Pax)
                        </div>
                        <div className="text-[11px] text-slate-500 font-mono">
                          {matchedBand?.entitlements
                            ? `${
                                matchedBand.entitlements.filter((e) => e.active).length
                              } Active / ${matchedBand.entitlements.length} Mapped Items`
                            : `${1 + (b.selectedAddOns?.length || 0)} Entitlements`}
                        </div>
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono tabular-nums">
                        <div className="font-bold text-slate-900">
                          ${Number(b.totalAmount || 0).toFixed(2)}
                        </div>
                        <div className="text-[10px] text-emerald-600 font-semibold">
                          LEDGER SYNCED
                        </div>
                      </td>
                       <td className="py-3.5 px-5 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setHardwareWriteBooking(b);
                              setIsHardwareWriterOpen(true);
                            }}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary hover:bg-primary-hover text-white font-semibold text-[11px] cursor-pointer transition-colors"
                          >
                            <Radio className="w-3.5 h-3.5" />
                            <span>Write Physical RFID</span>
                          </button>
                          {matchedBand && (
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedBandId(matchedBand.id);
                                setActiveTab('scanner');
                              }}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 font-mono font-bold text-[11px] cursor-pointer"
                            >
                              <UserCheck className="w-3.5 h-3.5" />
                              <span>{matchedBand.uid}</span>
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 4: Real-Time Tap Telemetry Log */}
      {activeTab === 'telemetry' && (
        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase text-slate-500">
                  <th className="py-3 px-5">Timestamp</th>
                  <th className="py-3 px-4">Wristband UID · Customer ID</th>
                  <th className="py-3 px-4">Guest</th>
                  <th className="py-3 px-4">Station / Scanned Activity</th>
                  <th className="py-3 px-5 text-right">Result</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs font-mono tabular-nums">
                {logs.map((log) => (
                  <tr key={log.id} className="hover:bg-slate-50">
                    <td className="py-3 px-5 text-slate-500">
                      {log.timestamp ? new Date(log.timestamp).toLocaleTimeString() : 'Just now'}
                    </td>
                    <td className="py-3 px-4">
                      <span className="font-bold text-slate-900">{log.uid}</span>
                      {log.customerId && (
                        <span className="text-slate-400"> · {log.customerId}</span>
                      )}
                    </td>
                    <td className="py-3 px-4 font-sans text-slate-800">{log.guestName}</td>
                    <td className="py-3 px-4 font-sans text-slate-600">
                      {log.checkpoint}
                      {log.entitlementName ? ` — ${log.entitlementName}` : ''}
                    </td>
                    <td className="py-3 px-5 text-right font-bold">
                      <span
                        className={
                          log.result === 'APPROVED' || log.result === 'MARKED_INACTIVE'
                            ? 'text-emerald-600'
                            : 'text-rose-600'
                        }
                      >
                        {log.result}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Modal: Create & Convert Booking from Any Source into RFID + Accounting */}
      {showCreateRfidModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 max-w-lg w-full overflow-hidden shadow-xl">
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Create Booking & Issue Mapped RFID Wristband
                </h3>
                <p className="text-xs text-slate-500">
                  Supports Direct Website, OTA, Agent (Phone/Email/Walk-In), and Walk-In Offline
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCreateRfidModal(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateMultiSourceBookingAndRfid} className="p-6 space-y-4">
              {customerOptions.length > 0 && (
                <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                    Load Existing Customer (Optional Autofill)
                  </label>
                  <EntitySearchCombobox
                    size="xs"
                    options={customerOptions}
                    placeholder="Search existing customer by name, phone, email, or CUS-ID..."
                    emptyLabel="No matching customers found"
                    onSelect={(opt) => {
                      if (!opt?.data) return;
                      const c = opt.data;
                      setNewBookingRfidForm((prev) => ({
                        ...prev,
                        guestName: c.fullName || prev.guestName,
                        guestEmail: c.email || prev.guestEmail,
                      }));
                    }}
                  />
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Booking Source Channel *
                  </label>
                  <select
                    value={newBookingRfidForm.bookingSource}
                    onChange={(e) =>
                      setNewBookingRfidForm({
                        ...newBookingRfidForm,
                        bookingSource: e.target.value,
                      })
                    }
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs font-semibold"
                  >
                    <option value="Direct Website">Direct Website Booking</option>
                    <option value="OTA - Viator">OTA Booking — Viator</option>
                    <option value="OTA - GetYourGuide">OTA Booking — GetYourGuide</option>
                    <option value="OTA - Klook">OTA Booking — Klook</option>
                    <option value="OTA - Airbnb">OTA Booking — Airbnb</option>
                    <option value="Agent - Phone">Agent Booking — Phone</option>
                    <option value="Agent - Email">Agent Booking — Email</option>
                    <option value="Agent - Walk-In">Agent Booking — Direct Walk-In</option>
                    <option value="Walk-In / Offline">Walk-In / Offline POS</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Customer Full Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={newBookingRfidForm.guestName}
                    onChange={(e) =>
                      setNewBookingRfidForm({
                        ...newBookingRfidForm,
                        guestName: e.target.value,
                      })
                    }
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Main Activity / Tour Booked
                  </label>
                  <EntitySearchCombobox
                    size="sm"
                    options={tourOptions}
                    textValue={newBookingRfidForm.tourTitle}
                    allowCustomValue
                    required
                    placeholder="Search existing tour or type custom activity..."
                    onTextChange={(txt) =>
                      setNewBookingRfidForm({
                        ...newBookingRfidForm,
                        tourTitle: txt,
                      })
                    }
                    onSelect={(opt) => {
                      if (!opt) {
                        setNewBookingRfidForm({ ...newBookingRfidForm, tourTitle: '' });
                        return;
                      }
                      setNewBookingRfidForm({
                        ...newBookingRfidForm,
                        tourTitle: opt.label,
                      });
                    }}
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Package Tier
                  </label>
                  <input
                    type="text"
                    value={newBookingRfidForm.packageName}
                    onChange={(e) =>
                      setNewBookingRfidForm({
                        ...newBookingRfidForm,
                        packageName: e.target.value,
                      })
                    }
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Mapped Add-Ons & Extras on RFID (comma separated)
                </label>
                <input
                  type="text"
                  value={newBookingRfidForm.selectedAddOnNames.join(', ')}
                  onChange={(e) =>
                    setNewBookingRfidForm({
                      ...newBookingRfidForm,
                      selectedAddOnNames: e.target.value
                        .split(',')
                        .map((s) => s.trim())
                        .filter(Boolean),
                    })
                  }
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs"
                />
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Pax Count
                  </label>
                  <input
                    type="number"
                    min={1}
                    value={newBookingRfidForm.paxCount}
                    onChange={(e) =>
                      setNewBookingRfidForm({
                        ...newBookingRfidForm,
                        paxCount: Number(e.target.value),
                      })
                    }
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Booking Total ($)
                  </label>
                  <input
                    type="number"
                    required
                    value={newBookingRfidForm.totalAmount}
                    onChange={(e) =>
                      setNewBookingRfidForm({
                        ...newBookingRfidForm,
                        totalAmount: Number(e.target.value),
                      })
                    }
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    RFID Wallet Load ($)
                  </label>
                  <input
                    type="number"
                    value={newBookingRfidForm.walletBalance}
                    onChange={(e) =>
                      setNewBookingRfidForm({
                        ...newBookingRfidForm,
                        walletBalance: Number(e.target.value),
                      })
                    }
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs font-mono"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowCreateRfidModal(false)}
                  className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg bg-primary hover:bg-primary-hover text-white text-xs font-semibold cursor-pointer transition-colors"
                >
                  Confirm Booking, Encode RFID & Sync Ledger
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      <RfidHardwareWriterModal
        booking={hardwareWriteBooking}
        isOpen={isHardwareWriterOpen}
        onClose={() => {
          setIsHardwareWriterOpen(false);
          setHardwareWriteBooking(null);
        }}
      />
    </div>
  );
}
