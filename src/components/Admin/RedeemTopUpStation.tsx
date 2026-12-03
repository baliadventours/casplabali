import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  addDoc,
  collection,
  doc,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Coins,
  ExternalLink,
  Plus,
  Radio,
  RotateCcw,
  ScanLine,
  Ship,
  Ticket,
  Volume2,
  VolumeX,
  Wallet,
  X,
} from 'lucide-react';
import { auth, db } from '../../lib/firebase';
import { Booking } from '../../types';
import { cn, formatPrice } from '../../lib/utils';
import { logSystemEvent } from '../../lib/systemLogger';
import {
  buildEntitlementsFromBooking,
  recognizeBookingRevenueOnRedeem,
  recordNfcLedgerEvent,
  resolveCustomerIdFromBooking,
  RfidEntitlementItem,
} from '../../plugins/PluginContext';
import {
  detectDeviceNfcCapabilities,
  normalizeTagUid,
  parseNdefReadingEvent,
  parsePhysicalBandId,
  physicalIdsMatch,
} from '../../lib/nfcEngine';
import {
  BandActionHistoryEntry,
  BandPurchaseRecord,
  formatBandBookingCode,
  getBandBookingId,
  getBandCoinBalance,
  getBandDocId,
  getBookingNfcSummary,
  getNfcDateKey,
  getNfcMonthKey,
  lookupWristbandDirectInFirestore,
  NfcCatalogProduct,
  playNfcBeep,
  resolveBandFromInventory,
  resolveBandGuestTypeAndNumber,
  StoredWristbandDoc,
  useLiveNfcCatalog,
  useRegisteredBandInventory,
} from './nfcHubHelpers';
import BandRefillModal, { RefillStation } from './BandRefillModal';
import BandReturnCleanModal from './BandReturnCleanModal';

const POINT_VALUE_IDR = 1000;

const STATIONS: RefillStation[] = [
  'Beach Club Bar',
  'Watersport Pier',
  'Boat Crew',
  'Front Desk',
];

const QUICK_PAY_AMOUNTS = [25, 50, 100, 150, 250];

interface ScannedToken {
  raw: string;
  uid: string;
  bookingId?: string;
  bandBookingId?: string;
  bandDocId?: string;
  bandSuffix?: string;
  slotIndex?: number;
  transport: 'web_nfc' | 'usb_hid' | 'manual';
  scannedAt: string;
}

interface RedeemTopUpStationProps {
  bookings: Booking[];
  wristbands: StoredWristbandDoc[];
  standalone?: boolean;
  onNavigateToWrite?: (bookingId: string, uid?: string) => void;
}

export default function RedeemTopUpStation({
  bookings,
  wristbands,
  standalone = false,
  onNavigateToWrite,
}: RedeemTopUpStationProps) {
  const capabilities = useMemo(() => detectDeviceNfcCapabilities(), []);
  const { products: liveCatalog } = useLiveNfcCatalog();
  const { bands: bandInventory } = useRegisteredBandInventory();
  const bandInventoryRef = useRef(bandInventory);
  bandInventoryRef.current = bandInventory;

  // Station controls
  const [station, setStation] = useState<RefillStation>('Beach Club Bar');
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [requireTapToPay, setRequireTapToPay] = useState(false);

  // Scan state (strictly isolated to the single scanned NFC band)
  const [scanInput, setScanInput] = useState('');
  const [isScanningNfc, setIsScanningNfc] = useState(false);
  const [awaitingPayTap, setAwaitingPayTap] = useState(false);
  const [scannedToken, setScannedToken] = useState<ScannedToken | null>(null);
  const [remoteWristband, setRemoteWristband] = useState<StoredWristbandDoc | null>(null);
  const [isLookingUpRemote, setIsLookingUpRemote] = useState(false);

  // Scan & Pay form state
  const [payPointsInput, setPayPointsInput] = useState<string>('');
  const [payItemName, setPayItemName] = useState<string>('');
  const [selectedCatalogItem, setSelectedCatalogItem] = useState<NfcCatalogProduct | null>(null);
  const [isProcessing, setIsProcessing] = useState<string | null>(null);

  // Refill & Return/Clean modal state
  const [refillModal, setRefillModal] = useState<{
    open: boolean;
    initialAmount?: number;
    shortfallPoints?: number;
    pendingPay?: { points: number; itemName: string; catalogItem: NfcCatalogProduct | null } | null;
  }>({ open: false });
  const [returnModalOpen, setReturnModalOpen] = useState(false);

  // Inline feedback & payment receipt
  const [notice, setNotice] = useState<{
    type: 'success' | 'error' | 'warning' | 'info';
    title: string;
    message: string;
  } | null>(null);

  const [paymentReceipt, setPaymentReceipt] = useState<{
    refId: string;
    itemName: string;
    pointsDeducted: number;
    amountIdr: number;
    balanceAfter: number;
    timestamp: string;
  } | null>(null);

  const scanInputRef = useRef<HTMLInputElement | null>(null);
  const nfcAbortRef = useRef<AbortController | null>(null);
  const wedgeBufferRef = useRef('');
  const wedgeLastKeyRef = useRef(0);

  // Cleanup NFC reader on unmount
  useEffect(() => {
    return () => {
      nfcAbortRef.current?.abort();
    };
  }, []);

  // Parse raw identifier (band number, physical UID, NDEF URL, or #REF-A1)
  const parseRawIdentifier = (
    rawInput: string,
    transport: ScannedToken['transport']
  ): ScannedToken | null => {
    const trimmed = rawInput.trim();
    if (!trimmed) return null;

    let bookingId: string | undefined;
    let bandBookingId: string | undefined;
    let bandSuffix: string | undefined;
    let slotIndex: number | undefined;
    let uid = trimmed.toUpperCase();

    // Support scanned NDEF URLs like https://.../nfc?b=BOOKING&s=A1&g=1
    if (trimmed.includes('://') || trimmed.includes('?')) {
      try {
        const u = new URL(trimmed.startsWith('http') ? trimmed : `https://caspla.local/${trimmed.replace(/^\/+/, '')}`);
        const bParam = u.searchParams.get('b') || u.searchParams.get('bid');
        const sParam = u.searchParams.get('s') || u.searchParams.get('suffix');
        const gParam = u.searchParams.get('g') || u.searchParams.get('slot');
        const uParam = u.searchParams.get('uid');
        if (bParam) bookingId = bParam.trim();
        if (sParam) bandSuffix = sParam.trim().toUpperCase();
        if (gParam && Number.isFinite(Number(gParam))) slotIndex = Math.max(1, Math.floor(Number(gParam)));
        if (bookingId && bandSuffix) bandBookingId = getBandBookingId(bookingId, bandSuffix);
        if (uParam) uid = uParam.trim().toUpperCase();
        else if (bandBookingId) uid = bandBookingId;
      } catch {
        // treat as literal band ID
      }
    }

    // Support #FAO9F4-A1 or BOOKINGID-A1 syntax
    const cleaned = uid.replace(/^#/, '');
    const suffixMatch = cleaned.match(/^(.+)-(A\d+|C\d+)$/i);
    if (!bandSuffix && suffixMatch) {
      bandSuffix = suffixMatch[2].toUpperCase();
      bandBookingId = `${suffixMatch[1]}-${bandSuffix}`;
    }

    // Resolve registered physical band stock (e.g. typing 1001 -> 040A909A/1001)
    const stockHit = resolveBandFromInventory(uid, bandInventoryRef.current);
    if (stockHit) {
      uid = stockHit.bandId;
    } else {
      const parsedPhys = parsePhysicalBandId(uid);
      if (parsedPhys.canonical) uid = parsedPhys.canonical;
    }

    return {
      raw: trimmed,
      uid,
      bookingId,
      bandBookingId,
      bandDocId: bandBookingId ? `rfid_${bandBookingId}` : undefined,
      bandSuffix,
      slotIndex,
      transport,
      scannedAt: new Date().toISOString(),
    };
  };

  // Match scanned token STRICTLY to an attached wristband doc (never unrelated bookings)
  const localMatchedWristband = useMemo<StoredWristbandDoc | null>(() => {
    if (!scannedToken) return null;

    const activeBands = wristbands
      .filter((w) => w.status !== 'returned')
      .sort((a, b) => {
        const ta = new Date(a.issuedAt || a.lastActionAt || 0).getTime();
        const tb = new Date(b.issuedAt || b.lastActionAt || 0).getTime();
        return tb - ta;
      });

    // 1. Direct document ID / bandBookingId match
    if (scannedToken.bandDocId || scannedToken.bandBookingId) {
      const exact = activeBands.find(
        (w) =>
          (scannedToken.bandDocId && w.id === scannedToken.bandDocId) ||
          (scannedToken.bandBookingId &&
            (w.bandBookingId?.toUpperCase() === scannedToken.bandBookingId.toUpperCase() ||
              w.bandCode?.replace(/^#/, '').toUpperCase() ===
                scannedToken.bandBookingId.toUpperCase()))
      );
      if (exact) return exact;
    }

    // 2. Physical chip UID / band number / stock match
    const candidates = [scannedToken.uid, scannedToken.raw].filter(Boolean);
    const invHit = resolveBandFromInventory(scannedToken.uid, bandInventory);
    if (invHit) candidates.push(invHit.bandId, invHit.chipUid);
    const normKeys = candidates.map((c) => normalizeTagUid(c));

    for (const band of activeBands) {
      const bandFields = [
        band.id,
        band.bandBookingId,
        band.bandCode,
        band.uid,
        band.chipUid,
        band.chipColonHex,
        band.casplaSerial,
      ].filter(Boolean) as string[];

      const physicalHit = candidates.some((cand) => {
        const parsedCand = parsePhysicalBandId(cand);
        if (parsedCand.bandNumber && band.bandNumber && parsedCand.bandNumber !== band.bandNumber) {
          return false;
        }
        return bandFields.some((bf) => physicalIdsMatch(cand, bf));
      });
      if (physicalHit) return band;

      const fieldNorms = bandFields.map((bf) => normalizeTagUid(bf));
      const exactNorm = normKeys.some((k) =>
        fieldNorms.some(
          (fn) =>
            (k.clean && fn.clean === k.clean) ||
            (k.compact.length >= 4 && fn.compact === k.compact)
        )
      );
      if (exactNorm) return band;
    }

    // 3. Direct bookingId + suffix from NDEF URL
    if (scannedToken.bookingId) {
      const forBooking = activeBands.filter(
        (w) =>
          w.bookingId === scannedToken.bookingId ||
          w.bookingId.slice(-6).toUpperCase() === scannedToken.bookingId?.slice(-6).toUpperCase()
      );
      if (forBooking.length > 0) {
        return (
          (scannedToken.bandSuffix
            ? forBooking.find((w) => w.bandSuffix?.toUpperCase() === scannedToken.bandSuffix)
            : undefined) ||
          (scannedToken.slotIndex
            ? forBooking.find((w) => w.slotIndex === scannedToken.slotIndex)
            : undefined) ||
          forBooking[0]
        );
      }
    }

    return null;
  }, [scannedToken, wristbands, bandInventory]);

  // Direct Firestore fallback for bands outside live listener window
  useEffect(() => {
    let cancelled = false;
    if (!scannedToken || localMatchedWristband) {
      setRemoteWristband(null);
      setIsLookingUpRemote(false);
      return;
    }
    const lookupKey =
      scannedToken.bandBookingId || scannedToken.bandDocId || scannedToken.uid;
    if (!lookupKey) return;

    setIsLookingUpRemote(true);
    lookupWristbandDirectInFirestore(lookupKey)
      .then((found) => {
        if (!cancelled) {
          setRemoteWristband(found && found.status !== 'returned' ? found : null);
        }
      })
      .catch(() => {
        if (!cancelled) setRemoteWristband(null);
      })
      .finally(() => {
        if (!cancelled) setIsLookingUpRemote(false);
      });

    return () => {
      cancelled = true;
    };
  }, [scannedToken, localMatchedWristband]);

  const matchedWristband = localMatchedWristband || remoteWristband;

  // Match the attached booking ONLY via the matched wristband (or NDEF bookingId on scanned band)
  const matchedBooking = useMemo<Booking | null>(() => {
    if (!scannedToken) return null;
    const bid = matchedWristband?.bookingId || scannedToken.bookingId;
    if (bid) {
      const direct = bookings.find(
        (b) => b.id === bid || b.id.slice(-6).toUpperCase() === bid.slice(-6).toUpperCase()
      );
      if (direct) return direct;
    }
    // Fallback: booking explicitly has this exact physical UID written in booking.nfcBands
    const invHit = resolveBandFromInventory(scannedToken.uid, bandInventory);
    const uidCandidates = [scannedToken.uid, invHit?.bandId].filter(Boolean) as string[];
    return (
      bookings.find(
        (b) =>
          Array.isArray(b.nfcBands) &&
          b.nfcBands.some((nb) => {
            if (!nb.uid) return false;
            return uidCandidates.some((c) => physicalIdsMatch(c, nb.uid));
          })
      ) || null
    );
  }, [scannedToken, matchedWristband, bookings, bandInventory]);

  // Resolved Attached Band & Booking object
  const attachedBand = useMemo(() => {
    if (!scannedToken) return null;
    const w = matchedWristband;
    const b = matchedBooking;
    if (!w && !b) return null;

    const bookingId = w?.bookingId || b?.id || '';
    const nfcSummary = b ? getBookingNfcSummary(b, wristbands) : null;
    const adults = Number(b?.participants?.adults || 0);
    const children = Number(b?.participants?.children || 0);
    const slotIndex = Math.max(1, w?.slotIndex || scannedToken.slotIndex || 1);
    const computedSuffix = resolveBandGuestTypeAndNumber(slotIndex, adults, children).suffix;
    const suffix = (w?.bandSuffix || scannedToken.bandSuffix || computedSuffix).toUpperCase();
    const bandBookingId = w?.bandBookingId || getBandBookingId(bookingId, suffix);
    const bandCode = w?.bandCode || formatBandBookingCode(bookingId, suffix);
    const slotObj =
      nfcSummary?.slots.find((s) => s.suffix === suffix || s.slotIndex === slotIndex) ||
      nfcSummary?.slots[0] ||
      null;
    const bandDocId = w?.id || slotObj?.bandDocId || getBandDocId(bookingId, suffix);

    const entitlements: RfidEntitlementItem[] =
      w?.entitlements && w.entitlements.length > 0
        ? (w.entitlements as RfidEntitlementItem[])
        : b
        ? buildEntitlementsFromBooking(b, undefined, { perBand: true })
        : [];

    const pointsBalance = w ? getBandCoinBalance(w) : Number(slotObj?.pointsBalance ?? 0);
    const rawUidVal =
      w?.uid || slotObj?.uid || scannedToken.uid || `NFC-${bookingId.slice(-6).toUpperCase()}-${suffix}`;
    const stockBand = resolveBandFromInventory(rawUidVal, bandInventory);
    const displayUid = stockBand?.bandId || rawUidVal;
    const isWritten = Boolean(slotObj?.written || w?.physicallyWritten || (w && w.status === 'active'));
    const isCancelled = b?.status === 'cancelled';

    return {
      booking: b,
      wristband: w,
      bookingId,
      bandDocId,
      bandBookingId,
      bandCode,
      suffix,
      uid: displayUid,
      slotIndex,
      slotLabel: w?.slotLabel || slotObj?.label || `Band #${slotIndex}`,
      totalSlots: nfcSummary?.required || w?.totalSlots || 1,
      guestName: w?.guestName || b?.customerData?.fullName || 'Guest',
      phone: w?.guestPhone || b?.customerData?.phone || '',
      gtCode: w?.gtCode || b?.gtCode || '',
      customerId: w?.customerId || (b ? resolveCustomerIdFromBooking(b) : ''),
      tourTitle: w?.tourTitle || b?.tourTitle || 'Booked Tour',
      packageName: w?.packageName || b?.packageName || '',
      date: w?.bookingDate || b?.date || '',
      locker: w?.lockerNumber || b?.lockerNumber || '',
      pointsBalance,
      fastboatDepartStatus: w?.fastboatDepartStatus || 'valid',
      fastboatReturnStatus: w?.fastboatReturnStatus || 'valid',
      entitlements,
      isWritten,
      isCancelled,
    };
  }, [scannedToken, matchedWristband, matchedBooking, wristbands, bandInventory]);

  // Ref for confirming payment tap against the currently scanned band
  const awaitingPayTapRef = useRef(false);
  awaitingPayTapRef.current = awaitingPayTap;
  const attachedBandRef = useRef(attachedBand);
  attachedBandRef.current = attachedBand;

  const verifyTapMatchesAttachedBand = (tappedRaw: string): boolean => {
    const current = attachedBandRef.current;
    if (!current) return false;
    const parsed = parseRawIdentifier(tappedRaw, 'usb_hid');
    if (!parsed) return false;
    if (parsed.bandBookingId && parsed.bandBookingId.toUpperCase() === current.bandBookingId.toUpperCase()) {
      return true;
    }
    if (parsed.bookingId && parsed.bookingId === current.bookingId) {
      if (!parsed.bandSuffix || parsed.bandSuffix === current.suffix) return true;
    }
    return physicalIdsMatch(parsed.uid, current.uid) || physicalIdsMatch(tappedRaw, current.uid);
  };

  // Atomic Point Deduction after Payment
  const executePointDeduction = async (
    pointsToDeduct: number,
    itemLabel: string,
    catalogItem: NfcCatalogProduct | null
  ) => {
    const band = attachedBandRef.current;
    if (!band || !band.bookingId || band.isCancelled) return;
    const safePts = Math.max(0, Math.round(pointsToDeduct));
    if (safePts <= 0) {
      setNotice({
        type: 'warning',
        title: 'Enter Payment Points',
        message: 'Enter how many points to charge before confirming payment.',
      });
      return;
    }

    setIsProcessing('pay');
    setNotice(null);

    const nowIso = new Date().toISOString();
    const refId = `PAY-${Date.now().toString().slice(-6)}`;
    const staff = auth.currentUser?.displayName || auth.currentUser?.email || 'Station Staff';
    const cleanLabel = itemLabel.trim() || `Station Payment (${station})`;
    const amountIdr =
      catalogItem && catalogItem.priceIdr > 0 && catalogItem.pointsCost === safePts
        ? catalogItem.priceIdr
        : safePts * POINT_VALUE_IDR;

    try {
      // Atomic Firestore transaction to verify balance and prevent double-deduction
      const newBalance = await runTransaction(db, async (tx) => {
        const bandRef = doc(db, 'rfid_wristbands', band.bandDocId);
        const snap = await tx.get(bandRef);
        const existingData = snap.exists() ? (snap.data() as StoredWristbandDoc) : null;
        const serverBalance = existingData
          ? Number(existingData.pointsBalance ?? 0)
          : band.pointsBalance;

        if (serverBalance < safePts) {
          throw new Error(`INSUFFICIENT:${serverBalance}`);
        }

        const nextBalance = serverBalance - safePts;
        const purchaseRecord: BandPurchaseRecord = {
          id: `pur_${Date.now()}`,
          itemId: catalogItem?.itemId || refId,
          name: cleanLabel,
          category: catalogItem?.category || 'Extra',
          pointsCost: safePts,
          priceIdr: amountIdr,
          purchasedAt: nowIso,
          staffName: staff,
        };

        const historyEntry: BandActionHistoryEntry = {
          id: `bh_${Date.now()}`,
          timestamp: nowIso,
          bandDocId: band.bandDocId,
          bandBookingId: band.bandBookingId,
          bandSuffix: band.suffix,
          uid: band.uid,
          bookingId: band.bookingId,
          slotIndex: band.slotIndex,
          slotLabel: band.slotLabel,
          actionType: 'POINTS_PURCHASE',
          title: `Paid: ${cleanLabel}`,
          details: `${station} · ${formatPrice(amountIdr)}`,
          pointsDelta: -safePts,
          balanceAfter: nextBalance,
          staffName: staff,
        };

        const prevPurchases = Array.isArray(existingData?.purchases)
          ? existingData.purchases
          : Array.isArray(band.wristband?.purchases)
          ? band.wristband.purchases
          : [];
        const prevHistory = Array.isArray(existingData?.bandHistory)
          ? existingData.bandHistory
          : Array.isArray(band.wristband?.bandHistory)
          ? band.wristband.bandHistory
          : [];

        tx.set(
          bandRef,
          {
            uid: band.uid,
            bookingId: band.bookingId,
            bandBookingId: band.bandBookingId,
            bandSuffix: band.suffix,
            bandCode: band.bandCode,
            slotIndex: band.slotIndex,
            totalSlots: band.totalSlots,
            slotLabel: band.slotLabel,
            status:
              existingData?.status && existingData.status !== 'returned'
                ? existingData.status
                : 'active',
            guestName: band.guestName,
            guestPhone: band.phone,
            tourTitle: band.tourTitle,
            lockerNumber: band.locker,
            entitlements: existingData?.entitlements || band.entitlements,
            pointsBalance: nextBalance,
            walletBalance: nextBalance * POINT_VALUE_IDR,
            purchases: [purchaseRecord, ...prevPurchases].slice(0, 60),
            bandHistory: [historyEntry, ...prevHistory].slice(0, 60),
            lastActionAt: nowIso,
            lastActionSummary: `Paid ${cleanLabel} (-${safePts} pts)`,
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );

        return nextBalance;
      });

      await addDoc(collection(db, 'nfc_transactions'), {
        dateTime: nowIso,
        dateKey: getNfcDateKey(nowIso),
        monthKey: getNfcMonthKey(nowIso),
        category: 'DEDUCT',
        gtCode: band.gtCode,
        phone: band.phone,
        nfcCardId: band.uid,
        bandDocId: band.bandDocId,
        bandBookingId: band.bandBookingId,
        bandSuffix: band.suffix,
        bandCode: band.bandCode,
        bookingId: band.bookingId,
        slotIndex: band.slotIndex,
        slotLabel: band.slotLabel,
        guestName: band.guestName,
        merchant: station,
        station,
        refId,
        points: -safePts,
        pointsAfter: newBalance,
        gtRefNumber: band.bandCode,
        status: 'SUCCESSFUL',
        remarks: `Scan & Pay: ${cleanLabel} (-${safePts} pts) at ${station}`,
        staffName: staff,
      });

      await addDoc(collection(db, 'rfid_logs'), {
        bandDocId: band.bandDocId,
        bandBookingId: band.bandBookingId,
        bandSuffix: band.suffix,
        bandCode: band.bandCode,
        uid: band.uid,
        customerId: band.customerId,
        bookingId: band.bookingId,
        slotIndex: band.slotIndex,
        slotLabel: band.slotLabel,
        guestName: band.guestName,
        checkpoint: station,
        actionType: 'POINTS_PURCHASE',
        entitlementName: `${cleanLabel} (-${safePts} pts)`,
        amountDelta: -safePts,
        balanceAfter: newBalance,
        result: 'APPROVED',
        timestamp: nowIso,
        dateKey: getNfcDateKey(nowIso),
        monthKey: getNfcMonthKey(nowIso),
        scannedBy: staff,
      });

      logSystemEvent({
        category: 'nfc',
        action: 'Station Scan & Pay',
        summary: `Deducted -${safePts} pts (${cleanLabel}) from ${band.bandCode} (${band.guestName}) at ${station} -> Bal ${newBalance}`,
        targetCollection: 'rfid_wristbands',
        targetId: band.bandDocId,
        actorName: staff,
      });

      await recordNfcLedgerEvent({
        id: `station_pay_${band.bandBookingId}_${Date.now()}`,
        bookingId: band.bookingId,
        bandCode: band.bandCode,
        guestName: band.guestName,
        kind: 'purchase_revenue',
        amountIDR: amountIdr,
        description: `Station Pay (${station}): ${cleanLabel} (-${safePts} pts) — ${band.bandCode}`,
      });

      playNfcBeep('ok', soundEnabled);
      setPaymentReceipt({
        refId,
        itemName: cleanLabel,
        pointsDeducted: safePts,
        amountIdr,
        balanceAfter: newBalance,
        timestamp: nowIso,
      });
      setPayPointsInput('');
      setPayItemName('');
      setSelectedCatalogItem(null);
      setAwaitingPayTap(false);
    } catch (err: any) {
      playNfcBeep('err', soundEnabled);
      const msg = String(err?.message || '');
      if (msg.startsWith('INSUFFICIENT:')) {
        const liveBal = Number(msg.split(':')[1] || 0);
        const shortfall = Math.max(1, safePts - liveBal);
        setRefillModal({
          open: true,
          shortfallPoints: shortfall,
          pendingPay: { points: safePts, itemName: cleanLabel, catalogItem },
        });
        setNotice({
          type: 'warning',
          title: `Insufficient Points (Short ${shortfall} pts)`,
          message: `Band has ${liveBal.toLocaleString()} pts. Top up to complete this payment.`,
        });
      } else {
        setNotice({
          type: 'error',
          title: 'Payment Failed',
          message: msg || 'Could not deduct points. Please try again.',
        });
      }
    } finally {
      setIsProcessing(null);
      setAwaitingPayTap(false);
    }
  };

  // Ref for latest pay form values during USB/NFC tap-to-confirm
  const pendingPayFormRef = useRef<{
    points: number;
    itemName: string;
    catalogItem: NfcCatalogProduct | null;
  }>({ points: 0, itemName: '', catalogItem: null });
  pendingPayFormRef.current = {
    points: Math.max(0, Math.round(Number(payPointsInput) || 0)),
    itemName: payItemName,
    catalogItem: selectedCatalogItem,
  };

  // Handle a scanned identifier (either load band OR confirm pending Scan & Pay tap)
  const handleScanIdentifier = (raw: string, transport: ScannedToken['transport']) => {
    const trimmed = raw.trim();
    if (!trimmed) return;

    // If waiting for guest to tap wristband to confirm payment
    if (awaitingPayTapRef.current && attachedBandRef.current) {
      if (verifyTapMatchesAttachedBand(trimmed)) {
        const { points, itemName, catalogItem } = pendingPayFormRef.current;
        executePointDeduction(points, itemName, catalogItem);
      } else {
        playNfcBeep('err', soundEnabled);
        setNotice({
          type: 'error',
          title: 'Different Band Detected',
          message: `Tap ${attachedBandRef.current.guestName}'s wristband (${attachedBandRef.current.bandCode}) to confirm this payment.`,
        });
      }
      return;
    }

    const parsed = parseRawIdentifier(trimmed, transport);
    if (!parsed) return;
    playNfcBeep('ok', soundEnabled);
    setScannedToken(parsed);
    setScanInput('');
    setNotice(null);
    setPaymentReceipt(null);
    setPayPointsInput('');
    setPayItemName('');
    setSelectedCatalogItem(null);
    setAwaitingPayTap(false);
  };

  // Global USB / Bluetooth Keyboard Wedge Listener (always active on Station screen)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
      ) {
        return;
      }
      const now = Date.now();
      if (now - wedgeLastKeyRef.current > 120) {
        wedgeBufferRef.current = '';
      }
      wedgeLastKeyRef.current = now;

      if (e.key === 'Enter') {
        const payload = wedgeBufferRef.current.trim();
        wedgeBufferRef.current = '';
        if (payload.length >= 3) {
          e.preventDefault();
          handleScanIdentifier(payload, 'usb_hid');
        }
        return;
      }
      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        wedgeBufferRef.current += e.key;
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [soundEnabled]);

  // Android Web NFC Scan (for initial scan OR tap-to-pay confirmation)
  const startWebNfcListen = async (mode: 'lookup' | 'confirm_pay') => {
    if (isScanningNfc) {
      nfcAbortRef.current?.abort();
      nfcAbortRef.current = null;
      setIsScanningNfc(false);
      if (mode === 'confirm_pay') setAwaitingPayTap(false);
      return;
    }

    if (!capabilities.supportsWebNfc) {
      if (mode === 'confirm_pay') {
        // Desktop / iOS USB reader mode: stay in awaitingPayTap state for USB tap
        setAwaitingPayTap(true);
        setNotice({
          type: 'info',
          title: 'Tap Wristband on USB Reader to Confirm Payment',
          message: 'Or click Confirm Instantly below if no reader is attached.',
        });
        return;
      }
      setNotice({
        type: 'info',
        title: 'Use USB Reader or Band ID',
        message: 'Tap the wristband on your USB NFC reader or type the Band ID below and press Enter.',
      });
      scanInputRef.current?.focus();
      return;
    }

    try {
      const controller = new AbortController();
      nfcAbortRef.current = controller;
      const NDEFReaderClass = (window as any).NDEFReader;
      const ndef = new NDEFReaderClass();

      setIsScanningNfc(true);
      if (mode === 'confirm_pay') setAwaitingPayTap(true);
      setNotice({
        type: 'info',
        title:
          mode === 'confirm_pay'
            ? 'Hold Guest Wristband to Phone to Pay'
            : 'Ready — Hold Wristband to Phone Back',
        message: 'Waiting for NFC tap...',
      });

      ndef.onreading = (event: any) => {
        const parsed = parseNdefReadingEvent(event);
        controller.abort();
        nfcAbortRef.current = null;
        setIsScanningNfc(false);

        const rawCandidate =
          parsed.casplaMeta?.bandBookingId ||
          (parsed.casplaMeta?.bookingId && parsed.casplaMeta?.bandSuffix
            ? getBandBookingId(parsed.casplaMeta.bookingId, parsed.casplaMeta.bandSuffix)
            : '') ||
          parsed.uid;

        if (mode === 'confirm_pay') {
          if (verifyTapMatchesAttachedBand(rawCandidate) || verifyTapMatchesAttachedBand(parsed.uid)) {
            const { points, itemName, catalogItem } = pendingPayFormRef.current;
            executePointDeduction(points, itemName, catalogItem);
          } else {
            playNfcBeep('err', soundEnabled);
            setAwaitingPayTap(false);
            setNotice({
              type: 'error',
              title: 'Band Mismatch',
              message: 'The tapped wristband does not match the currently open guest.',
            });
          }
          return;
        }

        const token: ScannedToken = {
          raw: rawCandidate,
          uid: resolveBandFromInventory(parsed.uid, bandInventoryRef.current)?.bandId || parsed.uid,
          bookingId: parsed.casplaMeta?.bookingId,
          bandBookingId: parsed.casplaMeta?.bandBookingId,
          bandDocId: parsed.casplaMeta?.bandDocId,
          bandSuffix: parsed.casplaMeta?.bandSuffix,
          slotIndex: parsed.casplaMeta?.slotIndex,
          transport: 'web_nfc',
          scannedAt: new Date().toISOString(),
        };
        playNfcBeep('ok', soundEnabled);
        setScannedToken(token);
        setNotice(null);
        setPaymentReceipt(null);
      };

      ndef.onreadingerror = () => {
        playNfcBeep('err', soundEnabled);
        setNotice({
          type: 'error',
          title: 'Could Not Read Band',
          message: 'Hold the wristband flat against the back of the phone and try again.',
        });
      };

      await ndef.scan({ signal: controller.signal });
    } catch (err: any) {
      setIsScanningNfc(false);
      setAwaitingPayTap(false);
      if (err?.name !== 'AbortError') {
        setNotice({
          type: 'error',
          title: 'NFC Reader Unavailable',
          message: err?.message || 'Use USB reader or enter Band ID manually.',
        });
      }
    }
  };

  // Redeem a boat leg pass on this band
  const handleRedeemBoatPass = async (direction: 'depart' | 'return') => {
    if (!attachedBand || !attachedBand.bookingId || attachedBand.isCancelled) return;
    if (!attachedBand.isWritten) {
      playNfcBeep('err', soundEnabled);
      setNotice({
        type: 'warning',
        title: 'Band Not Written Yet',
        message: 'Write this wristband from the Booking List first before redeeming.',
      });
      return;
    }

    const field = direction === 'depart' ? 'fastboatDepartStatus' : 'fastboatReturnStatus';
    const timeField = direction === 'depart' ? 'fastboatDepartRedeemedAt' : 'fastboatReturnRedeemedAt';
    const label = direction === 'depart' ? 'Boat Departure (Bali → Penida)' : 'Boat Return (Penida → Bali)';
    const nowIso = new Date().toISOString();
    const staff = auth.currentUser?.displayName || auth.currentUser?.email || 'Station Staff';

    setIsProcessing(`boat-${direction}`);
    try {
      const historyEntry: BandActionHistoryEntry = {
        id: `bh_${Date.now()}`,
        timestamp: nowIso,
        bandDocId: attachedBand.bandDocId,
        bandBookingId: attachedBand.bandBookingId,
        bandSuffix: attachedBand.suffix,
        uid: attachedBand.uid,
        bookingId: attachedBand.bookingId,
        slotIndex: attachedBand.slotIndex,
        slotLabel: attachedBand.slotLabel,
        actionType: 'FASTBOAT_CHECKIN',
        title: `Redeemed: ${label}`,
        details: `${station} · ${attachedBand.bandCode}`,
        pointsDelta: 0,
        balanceAfter: attachedBand.pointsBalance,
        staffName: staff,
      };
      const prevHistory = Array.isArray(attachedBand.wristband?.bandHistory)
        ? attachedBand.wristband.bandHistory
        : [];

      await setDoc(
        doc(db, 'rfid_wristbands', attachedBand.bandDocId),
        {
          uid: attachedBand.uid,
          bookingId: attachedBand.bookingId,
          bandBookingId: attachedBand.bandBookingId,
          bandSuffix: attachedBand.suffix,
          bandCode: attachedBand.bandCode,
          slotIndex: attachedBand.slotIndex,
          totalSlots: attachedBand.totalSlots,
          slotLabel: attachedBand.slotLabel,
          status: 'active',
          guestName: attachedBand.guestName,
          guestPhone: attachedBand.phone,
          tourTitle: attachedBand.tourTitle,
          lockerNumber: attachedBand.locker,
          entitlements: attachedBand.entitlements,
          pointsBalance: attachedBand.pointsBalance,
          [field]: 'redeemed',
          [timeField]: nowIso,
          bandHistory: [historyEntry, ...prevHistory].slice(0, 60),
          lastActionAt: nowIso,
          lastActionSummary: `Redeemed: ${label}`,
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );

      await addDoc(collection(db, 'rfid_logs'), {
        bandDocId: attachedBand.bandDocId,
        bandBookingId: attachedBand.bandBookingId,
        bandSuffix: attachedBand.suffix,
        bandCode: attachedBand.bandCode,
        uid: attachedBand.uid,
        customerId: attachedBand.customerId,
        bookingId: attachedBand.bookingId,
        slotIndex: attachedBand.slotIndex,
        slotLabel: attachedBand.slotLabel,
        guestName: attachedBand.guestName,
        checkpoint: station,
        actionType: 'FASTBOAT_GATE',
        entitlementName: `${label} (${attachedBand.bandCode})`,
        amountDelta: 0,
        balanceAfter: attachedBand.pointsBalance,
        result: 'APPROVED',
        timestamp: nowIso,
        dateKey: getNfcDateKey(nowIso),
        monthKey: getNfcMonthKey(nowIso),
        scannedBy: staff,
      });

      await recognizeBookingRevenueOnRedeem(
        attachedBand.booking || attachedBand.bookingId,
        {
          rfidUid: attachedBand.uid,
          redeemedBy: staff,
          redeemedAt: nowIso,
          redeemedItemName: label,
          bandDocId: attachedBand.bandDocId,
          bandBookingId: attachedBand.bandBookingId,
          bandSuffix: attachedBand.suffix,
          bandCode: attachedBand.bandCode,
          slotIndex: attachedBand.slotIndex,
          slotLabel: attachedBand.slotLabel,
          guestType: attachedBand.suffix.startsWith('C') ? 'Child' : 'Adult',
        }
      );

      logSystemEvent({
        category: 'nfc',
        action: 'Station Boat Redeem',
        summary: `Redeemed ${label} for ${attachedBand.bandCode} (${attachedBand.guestName}) at ${station}`,
        targetCollection: 'rfid_wristbands',
        targetId: attachedBand.bandDocId,
        actorName: staff,
      });

      playNfcBeep('ok', soundEnabled);
      setNotice({
        type: 'success',
        title: `Redeemed: ${label}`,
        message: `${attachedBand.guestName} (${attachedBand.bandCode}) checked in.`,
      });
    } catch (err: any) {
      playNfcBeep('err', soundEnabled);
      setNotice({
        type: 'error',
        title: 'Redeem Failed',
        message: err?.message || 'Unable to redeem boat pass.',
      });
    } finally {
      setIsProcessing(null);
    }
  };

  // Redeem a booked tour/activity entitlement on this band
  const handleRedeemEntitlement = async (entitlementId: string) => {
    if (!attachedBand || !attachedBand.bookingId || attachedBand.isCancelled) return;
    if (!attachedBand.isWritten) {
      playNfcBeep('err', soundEnabled);
      setNotice({
        type: 'warning',
        title: 'Band Not Written Yet',
        message: 'Write this wristband from the Booking List first before redeeming.',
      });
      return;
    }

    const target = attachedBand.entitlements.find((e) => e.id === entitlementId);
    if (!target || !target.active) return;

    setIsProcessing(`redeem-${entitlementId}`);
    const nowIso = new Date().toISOString();
    const staff = auth.currentUser?.displayName || auth.currentUser?.email || 'Station Staff';

    const updatedEntitlements: RfidEntitlementItem[] = attachedBand.entitlements.map((e) =>
      e.id === entitlementId
        ? { ...e, active: false, status: 'inactive', scannedAt: nowIso, scannedBy: staff }
        : e
    );

    const historyEntry: BandActionHistoryEntry = {
      id: `bh_${Date.now()}`,
      timestamp: nowIso,
      bandDocId: attachedBand.bandDocId,
      bandBookingId: attachedBand.bandBookingId,
      bandSuffix: attachedBand.suffix,
      uid: attachedBand.uid,
      bookingId: attachedBand.bookingId,
      slotIndex: attachedBand.slotIndex,
      slotLabel: attachedBand.slotLabel,
      actionType: 'ACTIVITY_REDEEMED',
      title: `Redeemed: ${target.name}`,
      details: `${station} · ${target.category}`,
      pointsDelta: 0,
      balanceAfter: attachedBand.pointsBalance,
      staffName: staff,
    };
    const prevHistory = Array.isArray(attachedBand.wristband?.bandHistory)
      ? attachedBand.wristband.bandHistory
      : [];

    try {
      await setDoc(
        doc(db, 'rfid_wristbands', attachedBand.bandDocId),
        {
          uid: attachedBand.uid,
          bookingId: attachedBand.bookingId,
          bandBookingId: attachedBand.bandBookingId,
          bandSuffix: attachedBand.suffix,
          bandCode: attachedBand.bandCode,
          slotIndex: attachedBand.slotIndex,
          totalSlots: attachedBand.totalSlots,
          slotLabel: attachedBand.slotLabel,
          status: 'active',
          guestName: attachedBand.guestName,
          guestPhone: attachedBand.phone,
          tourTitle: attachedBand.tourTitle,
          lockerNumber: attachedBand.locker,
          entitlements: updatedEntitlements,
          pointsBalance: attachedBand.pointsBalance,
          bandHistory: [historyEntry, ...prevHistory].slice(0, 60),
          lastActionAt: nowIso,
          lastActionSummary: `Redeemed: ${target.name}`,
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );

      if (attachedBand.booking) {
        await updateDoc(doc(db, 'bookings', attachedBand.bookingId), {
          redeemed: true,
          redeemedAt: nowIso,
          updatedAt: serverTimestamp(),
        }).catch(() => {});
      }

      await addDoc(collection(db, 'rfid_logs'), {
        bandDocId: attachedBand.bandDocId,
        bandBookingId: attachedBand.bandBookingId,
        bandSuffix: attachedBand.suffix,
        bandCode: attachedBand.bandCode,
        uid: attachedBand.uid,
        customerId: attachedBand.customerId,
        bookingId: attachedBand.bookingId,
        slotIndex: attachedBand.slotIndex,
        slotLabel: attachedBand.slotLabel,
        guestName: attachedBand.guestName,
        checkpoint: station,
        actionType: 'REDEEM_ACTIVITY',
        entitlementName: `${target.name} (${attachedBand.bandCode})`,
        amountDelta: 0,
        balanceAfter: attachedBand.pointsBalance,
        result: 'APPROVED',
        timestamp: nowIso,
        dateKey: getNfcDateKey(nowIso),
        monthKey: getNfcMonthKey(nowIso),
        scannedBy: staff,
      });

      await recognizeBookingRevenueOnRedeem(
        attachedBand.booking || attachedBand.bookingId,
        {
          rfidUid: attachedBand.uid,
          redeemedBy: staff,
          redeemedAt: nowIso,
          redeemedItemName: target.name,
          bandDocId: attachedBand.bandDocId,
          bandBookingId: attachedBand.bandBookingId,
          bandSuffix: attachedBand.suffix,
          bandCode: attachedBand.bandCode,
          slotIndex: attachedBand.slotIndex,
          slotLabel: attachedBand.slotLabel,
          guestType: attachedBand.suffix.startsWith('C') ? 'Child' : 'Adult',
        }
      );

      logSystemEvent({
        category: 'nfc',
        action: 'Station Tour Redeem',
        summary: `Redeemed "${target.name}" for ${attachedBand.bandCode} (${attachedBand.guestName}) at ${station}`,
        targetCollection: 'rfid_wristbands',
        targetId: attachedBand.bandDocId,
        actorName: staff,
      });

      playNfcBeep('ok', soundEnabled);
      setNotice({
        type: 'success',
        title: `Redeemed: ${target.name}`,
        message: `${attachedBand.guestName} (${attachedBand.bandCode}) verified and logged.`,
      });
    } catch (err: any) {
      playNfcBeep('err', soundEnabled);
      setNotice({
        type: 'error',
        title: 'Redeem Failed',
        message: err?.message || 'Unable to redeem item.',
      });
    } finally {
      setIsProcessing(null);
    }
  };

  // Trigger Scan & Pay submission
  const handlePaySubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!attachedBand || attachedBand.isCancelled) return;
    const pts = Math.max(0, Math.round(Number(payPointsInput) || 0));
    if (pts <= 0) {
      setNotice({
        type: 'warning',
        title: 'Enter Amount',
        message: 'Enter the number of points to deduct for this payment.',
      });
      return;
    }

    if (attachedBand.pointsBalance < pts) {
      const shortfall = pts - attachedBand.pointsBalance;
      setRefillModal({
        open: true,
        shortfallPoints: shortfall,
        pendingPay: {
          points: pts,
          itemName: payItemName.trim() || `Station Payment (${station})`,
          catalogItem: selectedCatalogItem,
        },
      });
      return;
    }

    if (requireTapToPay) {
      startWebNfcListen('confirm_pay');
      return;
    }

    executePointDeduction(pts, payItemName, selectedCatalogItem);
  };

  const resetForNextBand = () => {
    nfcAbortRef.current?.abort();
    nfcAbortRef.current = null;
    setIsScanningNfc(false);
    setAwaitingPayTap(false);
    setScannedToken(null);
    setRemoteWristband(null);
    setScanInput('');
    setPayPointsInput('');
    setPayItemName('');
    setSelectedCatalogItem(null);
    setPaymentReceipt(null);
    setReturnModalOpen(false);
    setNotice(null);
    setTimeout(() => scanInputRef.current?.focus(), 60);
  };

  const chargePoints = Math.max(0, Math.round(Number(payPointsInput) || 0));
  const remainingAfterPay = attachedBand ? attachedBand.pointsBalance - chargePoints : 0;
  const isShortBalance = Boolean(attachedBand && chargePoints > attachedBand.pointsBalance);

  const pendingBoatPasses = attachedBand
    ? [
        {
          dir: 'depart' as const,
          label: 'Boat Departure (Bali → Penida)',
          status: attachedBand.fastboatDepartStatus,
        },
        {
          dir: 'return' as const,
          label: 'Boat Return (Penida → Bali)',
          status: attachedBand.fastboatReturnStatus,
        },
      ]
    : [];

  const quickCatalogItems = useMemo(() => liveCatalog.slice(0, 8), [liveCatalog]);

  return (
    <div className="max-w-2xl mx-auto space-y-5 tabular-nums">
      {/* Minimal Station Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-[#0F172A] tracking-tight">
            Redeem &amp; Top-Up Station
          </h1>
          <p className="text-xs text-[#64748B] mt-0.5">
            Scan a guest wristband to view their attached tour, redeem passes, top up, or scan &amp; pay.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <select
            value={station}
            onChange={(e) => setStation(e.target.value as RefillStation)}
            aria-label="Station location"
            className="rounded-xl border border-[#E2E8F0] bg-white px-3 py-2 text-xs font-semibold text-[#0F172A] outline-none focus:border-[#C2410C] cursor-pointer"
          >
            {STATIONS.map((st) => (
              <option key={st} value={st}>
                {st}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => setSoundEnabled((s) => !s)}
            title={soundEnabled ? 'Mute sound' : 'Unmute sound'}
            className="h-9 w-9 rounded-xl border border-[#E2E8F0] bg-white hover:bg-[#F8FAFC] text-[#475569] flex items-center justify-center cursor-pointer transition-colors"
          >
            {soundEnabled ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
          </button>

          {!standalone && (
            <a
              href="/station"
              target="_blank"
              rel="noreferrer"
              className="rounded-xl border border-[#E2E8F0] bg-white hover:bg-[#F8FAFC] px-3 py-2 text-xs font-semibold text-[#0F172A] inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors"
            >
              <span>Fullscreen</span>
              <ExternalLink className="h-3.5 w-3.5 text-[#64748B]" />
            </a>
          )}
        </div>
      </div>

      {/* Inline Feedback Notice */}
      {notice && (
        <div
          className={cn(
            'rounded-2xl border px-4 py-3 flex items-start justify-between gap-3 text-xs',
            notice.type === 'success' && 'bg-emerald-50 border-emerald-200 text-emerald-950',
            notice.type === 'error' && 'bg-rose-50 border-rose-200 text-rose-950',
            notice.type === 'warning' && 'bg-amber-50 border-amber-200 text-amber-950',
            notice.type === 'info' && 'bg-[#F8FAFC] border-[#E2E8F0] text-[#0F172A]'
          )}
        >
          <div className="flex items-start gap-2.5 min-w-0">
            {notice.type === 'success' && <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0 mt-0.5" />}
            {notice.type === 'error' && <AlertTriangle className="h-4 w-4 text-rose-600 shrink-0 mt-0.5" />}
            {notice.type === 'warning' && <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />}
            {notice.type === 'info' && <Radio className="h-4 w-4 text-[#C2410C] shrink-0 mt-0.5" />}
            <div className="min-w-0">
              <p className="font-bold">{notice.title}</p>
              <p className="opacity-85 mt-0.5">{notice.message}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="h-6 w-6 rounded-lg hover:bg-black/5 flex items-center justify-center shrink-0 cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* =====================================================================
          STATE 1: READY TO SCAN (SIMPLE FORM — NO UNATTACHED LISTS)
         ===================================================================== */}
      {!scannedToken && (
        <section className="bg-white rounded-2xl border border-[#EEF2F6] p-6 sm:p-8 space-y-6 shadow-2xs">
          <div className="text-center space-y-2">
            <div className="h-14 w-14 rounded-2xl bg-[#FDF4EF] text-[#C2410C] flex items-center justify-center mx-auto">
              <Radio className="h-7 w-7" />
            </div>
            <h2 className="text-lg font-bold text-[#0F172A]">Scan Guest Wristband</h2>
            <p className="text-xs text-[#64748B] max-w-sm mx-auto">
              Tap the wristband on the NFC reader or enter the Band ID below. Only the booking and points attached to that band will be shown.
            </p>
          </div>

          <div className="space-y-3 max-w-md mx-auto">
            <button
              type="button"
              onClick={() => startWebNfcListen('lookup')}
              className={cn(
                'w-full py-3.5 px-5 rounded-xl text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer',
                isScanningNfc
                  ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                  : 'bg-[#C2410C] hover:bg-[#9A3412] text-white'
              )}
            >
              <ScanLine className="h-4 w-4" />
              <span>{isScanningNfc ? 'Listening... Tap Band to Phone (Cancel)' : 'Tap NFC Band'}</span>
            </button>

            <div className="flex items-center gap-3 text-[11px] text-[#94A3B8]">
              <div className="h-px flex-1 bg-[#EEF2F6]" />
              <span>or USB reader / Band ID</span>
              <div className="h-px flex-1 bg-[#EEF2F6]" />
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleScanIdentifier(scanInput, 'manual');
              }}
              className="flex items-center gap-2"
            >
              <input
                ref={scanInputRef}
                type="text"
                autoFocus
                value={scanInput}
                onChange={(e) => setScanInput(e.target.value.toUpperCase())}
                placeholder="Band ID (e.g. 1001 or #REF-A1)"
                className="flex-1 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] focus:bg-white focus:border-[#C2410C] px-3.5 py-2.5 text-sm font-mono font-semibold text-[#0F172A] outline-none transition-colors"
              />
              <button
                type="submit"
                disabled={!scanInput.trim()}
                className="px-4 py-2.5 rounded-xl bg-[#0F172A] hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40 whitespace-nowrap transition-colors"
              >
                <span>Scan</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </form>
          </div>
        </section>
      )}

      {/* =====================================================================
          STATE 1B: SCANNED BAND HAS NO ATTACHED BOOKING
         ===================================================================== */}
      {scannedToken && !attachedBand && (
        <section className="bg-white rounded-2xl border border-[#EEF2F6] p-6 sm:p-8 text-center space-y-4 shadow-2xs">
          {isLookingUpRemote ? (
            <p className="text-sm font-semibold text-[#64748B]">Looking up band {scannedToken.uid}...</p>
          ) : (
            <>
              <div className="h-12 w-12 rounded-2xl bg-amber-50 text-amber-700 flex items-center justify-center mx-auto">
                <AlertTriangle className="h-6 w-6" />
              </div>
              <div className="space-y-1">
                <h2 className="text-base font-bold text-[#0F172A]">
                  No Booking Attached to This Band
                </h2>
                <p className="text-xs text-[#64748B]">
                  Scanned ID <span className="font-mono font-semibold text-[#0F172A]">{scannedToken.uid}</span> is not linked to an active guest booking yet.
                </p>
              </div>
              <button
                type="button"
                onClick={resetForNextBand}
                className="px-5 py-2.5 rounded-xl bg-[#0F172A] hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>Scan Another Band</span>
              </button>
            </>
          )}
        </section>
      )}

      {/* =====================================================================
          STATE 2: ATTACHED BOOKING & POINTS ONLY (REDEEM · TOP UP · SCAN & PAY)
         ===================================================================== */}
      {scannedToken && attachedBand && (
        <div className="bg-white rounded-2xl border border-[#EEF2F6] shadow-2xs divide-y divide-[#EEF2F6] overflow-hidden">
          {/* 1. Scanned Guest Identity + Scan Next */}
          <div className="p-5 flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2.5 flex-wrap">
                <h2 className="text-lg font-bold text-[#0F172A] truncate">
                  {attachedBand.guestName}
                </h2>
                <span
                  className={cn(
                    'text-xs font-semibold',
                    attachedBand.isCancelled ? 'text-rose-600' : 'text-emerald-700'
                  )}
                >
                  {attachedBand.isCancelled ? 'Cancelled' : 'Active Band'}
                </span>
              </div>
              <div className="text-xs text-[#64748B] mt-0.5 flex items-center gap-1.5 flex-wrap">
                <span className="font-mono font-semibold text-[#0F172A]">{attachedBand.bandCode}</span>
                <span aria-hidden="true">·</span>
                <span>{attachedBand.slotLabel}</span>
                {attachedBand.date && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{attachedBand.date}</span>
                  </>
                )}
              </div>
            </div>

            <button
              type="button"
              onClick={resetForNextBand}
              className="px-3.5 py-2 rounded-xl border border-[#E2E8F0] bg-white hover:bg-[#F8FAFC] text-xs font-semibold text-[#0F172A] inline-flex items-center gap-1.5 shrink-0 cursor-pointer transition-colors"
            >
              <RotateCcw className="h-3.5 w-3.5 text-[#64748B]" />
              <span>Scan Next</span>
            </button>
          </div>

          {/* 2. Attached Points Balance + Top Up Button + 1st-Station Coin Prompt */}
          <div className="p-5 bg-[#F8FAFC]/70 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <div className="text-xs text-[#64748B] flex items-center gap-2">
                  <span>Coins Balance</span>
                  {!attachedBand.isCancelled && attachedBand.pointsBalance <= 50 && (
                    <span className="text-amber-700 font-semibold">· Low balance</span>
                  )}
                </div>
                <div className="flex items-baseline gap-2.5 mt-0.5">
                  <span className="text-3xl font-bold text-[#0F172A] tracking-tight">
                    {attachedBand.pointsBalance.toLocaleString()} Coins
                  </span>
                  <span className="text-xs text-[#64748B]">
                    ({formatPrice(attachedBand.pointsBalance * POINT_VALUE_IDR)})
                  </span>
                </div>
              </div>

              {!attachedBand.isCancelled && (
                <button
                  type="button"
                  onClick={() =>
                    setRefillModal({
                      open: true,
                      initialAmount: 250,
                      shortfallPoints: 0,
                      pendingPay: null,
                    })
                  }
                  className="px-4 py-2.5 rounded-xl bg-[#C2410C] hover:bg-[#9A3412] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap shrink-0"
                >
                  <Plus className="h-4 w-4" />
                  <span>Add Coins</span>
                </button>
              )}
            </div>

            {/* Step 4: Optional 1st-Station Prompt so guest can spend cashlessly inside */}
            {!attachedBand.isCancelled && attachedBand.pointsBalance <= 50 && (
              <div className="rounded-xl border border-[#F5D0BE] bg-[#FDF4EF] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5 text-xs">
                <span className="text-[#9A3412] font-medium">
                  {attachedBand.pointsBalance === 0
                    ? '0 Coins loaded — ask guest if they want to add coins for cashless purchases inside.'
                    : 'Low balance — offer quick top-up before entering the next station.'}
                </span>
                <div className="flex items-center gap-1.5 shrink-0">
                  {[100, 250, 500].map((amt) => (
                    <button
                      key={amt}
                      type="button"
                      onClick={() =>
                        setRefillModal({
                          open: true,
                          initialAmount: amt,
                          shortfallPoints: 0,
                          pendingPay: null,
                        })
                      }
                      className="px-2.5 py-1 rounded-lg bg-white border border-[#F5D0BE] hover:border-[#C2410C] text-[#C2410C] font-semibold cursor-pointer transition-colors"
                    >
                      +{amt}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* 3. Attached Booked Tour & Redeem Passes */}
          <div className="p-5 space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <span className="text-xs text-[#64748B] block">Attached Booked Tour</span>
                <h3 className="text-sm font-bold text-[#0F172A] mt-0.5">
                  {attachedBand.tourTitle}
                  {attachedBand.packageName ? ` — ${attachedBand.packageName}` : ''}
                </h3>
              </div>
              <Ticket className="h-4 w-4 text-[#C2410C] shrink-0 mt-1" />
            </div>

            {!attachedBand.isWritten && !attachedBand.isCancelled && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs">
                <span className="text-amber-900 font-medium">
                  This wristband is not written yet. Write it before redeeming passes.
                </span>
                {onNavigateToWrite && (
                  <button
                    type="button"
                    onClick={() => onNavigateToWrite(attachedBand.bookingId, attachedBand.uid)}
                    className="px-3 py-1.5 rounded-lg bg-[#0F172A] text-white text-xs font-semibold shrink-0 cursor-pointer"
                  >
                    Write Band
                  </button>
                )}
              </div>
            )}

            <div className="divide-y divide-[#EEF2F6] border border-[#EEF2F6] rounded-xl overflow-hidden">
              {/* Boat Passes */}
              {pendingBoatPasses.map((leg) => {
                const isDone = leg.status === 'redeemed';
                return (
                  <div
                    key={leg.dir}
                    className="px-3.5 py-2.5 flex items-center justify-between gap-3 bg-white text-xs"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Ship className={cn('h-4 w-4 shrink-0', isDone ? 'text-emerald-600' : 'text-[#C2410C]')} />
                      <div className="min-w-0">
                        <p className={cn('font-semibold truncate', isDone ? 'text-[#64748B]' : 'text-[#0F172A]')}>
                          {leg.label}
                        </p>
                      </div>
                    </div>
                    {isDone ? (
                      <span className="text-xs font-semibold text-emerald-700 inline-flex items-center gap-1 shrink-0">
                        <Check className="h-3.5 w-3.5" />
                        Redeemed
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={
                          attachedBand.isCancelled ||
                          !attachedBand.isWritten ||
                          isProcessing === `boat-${leg.dir}`
                        }
                        onClick={() => handleRedeemBoatPass(leg.dir)}
                        className="px-3.5 py-1.5 rounded-lg bg-[#0F172A] hover:bg-slate-800 text-white text-xs font-semibold shrink-0 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                      >
                        {isProcessing === `boat-${leg.dir}` ? '...' : 'Redeem'}
                      </button>
                    )}
                  </div>
                );
              })}

              {/* Booked Activities / Meals */}
              {attachedBand.entitlements.map((item) => {
                const isDone = !item.active;
                return (
                  <div
                    key={item.id}
                    className="px-3.5 py-2.5 flex items-center justify-between gap-3 bg-white text-xs"
                  >
                    <div className="min-w-0">
                      <p className={cn('font-semibold truncate', isDone ? 'text-[#64748B]' : 'text-[#0F172A]')}>
                        {item.name}
                      </p>
                      <p className="text-[11px] text-[#64748B]">{item.category}</p>
                    </div>
                    {isDone ? (
                      <span className="text-xs font-semibold text-emerald-700 inline-flex items-center gap-1 shrink-0">
                        <Check className="h-3.5 w-3.5" />
                        Redeemed
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={
                          attachedBand.isCancelled ||
                          !attachedBand.isWritten ||
                          isProcessing === `redeem-${item.id}`
                        }
                        onClick={() => handleRedeemEntitlement(item.id)}
                        className="px-3.5 py-1.5 rounded-lg bg-[#0F172A] hover:bg-slate-800 text-white text-xs font-semibold shrink-0 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                      >
                        {isProcessing === `redeem-${item.id}` ? '...' : 'Redeem'}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* 4. Scan & Pay Form (Deduct Points After Payment) */}
          {!attachedBand.isCancelled && (
            <div className="p-5 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-[#0F172A]">Scan &amp; Pay (Deduct Points)</h3>
                  <p className="text-xs text-[#64748B]">
                    Enter amount or pick an item. Points deduct automatically upon confirmation.
                  </p>
                </div>
                <label className="inline-flex items-center gap-1.5 text-xs text-[#475569] cursor-pointer shrink-0">
                  <input
                    type="checkbox"
                    checked={requireTapToPay}
                    onChange={(e) => {
                      setRequireTapToPay(e.target.checked);
                      setAwaitingPayTap(false);
                    }}
                    className="rounded border-slate-300 text-[#C2410C] focus:ring-[#C2410C] cursor-pointer"
                  />
                  <span>Tap band to confirm</span>
                </label>
              </div>

              {/* Payment Approved Receipt */}
              {paymentReceipt ? (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-2.5">
                      <CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0 mt-0.5" />
                      <div>
                        <p className="text-xs font-semibold text-emerald-800">
                          Payment Approved · {paymentReceipt.refId}
                        </p>
                        <p className="text-sm font-bold text-[#0F172A] mt-0.5">
                          -{paymentReceipt.pointsDeducted.toLocaleString()} pts · {paymentReceipt.itemName}
                        </p>
                        <p className="text-xs text-[#475569] mt-0.5">
                          Remaining balance:{' '}
                          <strong className="text-[#0F172A]">
                            {paymentReceipt.balanceAfter.toLocaleString()} pts
                          </strong>{' '}
                          ({formatPrice(paymentReceipt.balanceAfter * POINT_VALUE_IDR)})
                        </p>
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setPaymentReceipt(null)}
                      className="px-3.5 py-2 rounded-lg bg-white border border-emerald-200 text-xs font-semibold text-[#0F172A] hover:bg-emerald-100/50 cursor-pointer transition-colors"
                    >
                      New Payment
                    </button>
                    <button
                      type="button"
                      onClick={resetForNextBand}
                      className="px-3.5 py-2 rounded-lg bg-[#0F172A] hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer transition-colors"
                    >
                      Scan Next Band
                    </button>
                  </div>
                </div>
              ) : (
                <form onSubmit={handlePaySubmit} className="space-y-3.5">
                  {/* Optional Quick Catalog Item Buttons */}
                  {quickCatalogItems.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {quickCatalogItems.map((item) => {
                        const selected = selectedCatalogItem?.id === item.id;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => {
                              setSelectedCatalogItem(item);
                              setPayItemName(item.name);
                              setPayPointsInput(String(item.pointsCost));
                              setAwaitingPayTap(false);
                            }}
                            className={cn(
                              'px-2.5 py-1.5 rounded-lg border text-xs font-medium transition-colors cursor-pointer',
                              selected
                                ? 'bg-[#FDF4EF] border-[#C2410C] text-[#C2410C] font-semibold'
                                : 'bg-white border-[#E2E8F0] text-[#334155] hover:bg-[#F8FAFC]'
                            )}
                          >
                            {item.name} · {item.pointsCost} pts
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {/* Simple 2-Field Form: Amount (Points) + Item/Note */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="text-xs font-medium text-[#475569] block mb-1">
                        Points to Charge (1 pt = Rp 1.000)
                      </label>
                      <div className="relative">
                        <Coins className="h-4 w-4 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="number"
                          min={1}
                          step={1}
                          value={payPointsInput}
                          onChange={(e) => {
                            setPayPointsInput(e.target.value);
                            setSelectedCatalogItem(null);
                            setAwaitingPayTap(false);
                          }}
                          placeholder="e.g. 50"
                          className="w-full pl-9 pr-12 py-2.5 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] focus:bg-white focus:border-[#C2410C] text-sm font-bold text-[#0F172A] outline-none transition-colors"
                        />
                        <span className="text-xs text-[#64748B] absolute right-3 top-1/2 -translate-y-1/2">
                          pts
                        </span>
                      </div>
                    </div>

                    <div>
                      <label className="text-xs font-medium text-[#475569] block mb-1">
                        Item / Description (Optional)
                      </label>
                      <input
                        type="text"
                        value={payItemName}
                        onChange={(e) => setPayItemName(e.target.value)}
                        placeholder="e.g. 2x Coconut, Fin Rental"
                        className="w-full px-3.5 py-2.5 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] focus:bg-white focus:border-[#C2410C] text-sm text-[#0F172A] outline-none transition-colors"
                      />
                    </div>
                  </div>

                  {/* Quick Amount Buttons */}
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {QUICK_PAY_AMOUNTS.map((amt) => (
                      <button
                        key={amt}
                        type="button"
                        onClick={() => {
                          setPayPointsInput(String(amt));
                          setSelectedCatalogItem(null);
                          setAwaitingPayTap(false);
                        }}
                        className={cn(
                          'px-3 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer transition-colors',
                          chargePoints === amt
                            ? 'bg-[#0F172A] text-white border-[#0F172A]'
                            : 'bg-white text-[#334155] border-[#E2E8F0] hover:bg-[#F8FAFC]'
                        )}
                      >
                        {amt} pts ({amt}k)
                      </button>
                    ))}
                  </div>

                  {/* Live Math Summary */}
                  {chargePoints > 0 && (
                    <div className="rounded-xl bg-[#F8FAFC] border border-[#EEF2F6] px-4 py-3 flex items-center justify-between gap-2 text-xs">
                      <span className="text-[#64748B]">
                        {attachedBand.pointsBalance.toLocaleString()} pts −{' '}
                        <strong className="text-[#0F172A]">{chargePoints.toLocaleString()} pts</strong>{' '}
                        ({formatPrice(chargePoints * POINT_VALUE_IDR)})
                      </span>
                      <span
                        className={cn(
                          'font-bold',
                          isShortBalance ? 'text-rose-600' : 'text-emerald-700'
                        )}
                      >
                        {isShortBalance
                          ? `Short ${(chargePoints - attachedBand.pointsBalance).toLocaleString()} pts`
                          : `Remaining: ${remainingAfterPay.toLocaleString()} pts`}
                      </span>
                    </div>
                  )}

                  {/* Waiting for Hardware Tap Banner */}
                  {awaitingPayTap && (
                    <div className="rounded-xl border border-[#F5D0BE] bg-[#FDF4EF] px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2 font-semibold text-[#C2410C]">
                        <ScanLine className="h-4 w-4" />
                        <span>Tap {attachedBand.bandCode} now to deduct {chargePoints} pts...</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            executePointDeduction(chargePoints, payItemName, selectedCatalogItem)
                          }
                          className="px-3 py-1.5 rounded-lg bg-[#C2410C] text-white font-semibold cursor-pointer"
                        >
                          Confirm Without Tap
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            nfcAbortRef.current?.abort();
                            setIsScanningNfc(false);
                            setAwaitingPayTap(false);
                          }}
                          className="px-2.5 py-1.5 rounded-lg bg-white border border-[#E2E8F0] text-[#475569] font-semibold cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Primary Action CTA */}
                  <button
                    type="submit"
                    disabled={isProcessing === 'pay' || chargePoints <= 0}
                    className={cn(
                      'w-full py-3.5 px-5 rounded-xl text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed',
                      isShortBalance
                        ? 'bg-amber-600 hover:bg-amber-700 text-white'
                        : 'bg-[#C2410C] hover:bg-[#9A3412] text-white'
                    )}
                  >
                    <Wallet className="h-4 w-4" />
                    <span>
                      {isProcessing === 'pay'
                        ? 'Deducting Points...'
                        : chargePoints <= 0
                        ? 'Enter Points to Pay'
                        : isShortBalance
                        ? `Insufficient Points · Top Up +${(
                            chargePoints - attachedBand.pointsBalance
                          ).toLocaleString()} pts & Pay`
                        : requireTapToPay
                        ? `Scan Band & Pay (-${chargePoints.toLocaleString()} pts)`
                        : `Pay & Deduct -${chargePoints.toLocaleString()} pts`}
                    </span>
                  </button>
                </form>
              )}
            </div>
          )}
          {/* 5. Steps 8-10: Trip Finish — Return Band, Reimburse Remaining Coins, Clean & Mark Ready */}
          <div className="p-4 sm:px-5 bg-[#F8FAFC] flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-bold text-[#0F172A]">Trip Finished? Return &amp; Clean Band</p>
              <p className="text-[11px] text-[#64748B]">
                {attachedBand.pointsBalance > 0
                  ? `Reimburse remaining ${attachedBand.pointsBalance.toLocaleString()} Coins (${formatPrice(
                      attachedBand.pointsBalance * POINT_VALUE_IDR
                    )}), clean NFC data, and mark band Ready in stock.`
                  : 'Clear NFC data and mark this wristband Ready for reuse in Band Stock.'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setReturnModalOpen(true)}
              className="px-3.5 py-2 rounded-xl border border-[#E2E8F0] bg-white hover:border-[#C2410C] hover:text-[#C2410C] text-[#0F172A] text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 cursor-pointer transition-colors"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Return, Reimburse &amp; Clean</span>
            </button>
          </div>
        </div>
      )}

      {/* Mid-Trip Top-Up Modal (wired to same band + auto-completes pending payment on shortfall) */}
      {attachedBand && (
        <BandRefillModal
          isOpen={refillModal.open}
          onClose={() => setRefillModal({ open: false })}
          guestName={attachedBand.guestName}
          bandCode={attachedBand.bandCode}
          bandDocId={attachedBand.bandDocId}
          bandBookingId={attachedBand.bandBookingId}
          bandSuffix={attachedBand.suffix}
          uid={attachedBand.uid}
          customerId={attachedBand.customerId}
          bookingId={attachedBand.bookingId}
          slotIndex={attachedBand.slotIndex}
          slotLabel={attachedBand.slotLabel}
          totalSlots={attachedBand.totalSlots}
          phone={attachedBand.phone}
          gtCode={attachedBand.gtCode}
          tourTitle={attachedBand.tourTitle}
          locker={attachedBand.locker}
          entitlements={attachedBand.entitlements}
          wristband={attachedBand.wristband}
          currentPoints={attachedBand.pointsBalance}
          initialAmount={refillModal.initialAmount}
          shortfallPoints={refillModal.shortfallPoints}
          pendingItem={
            refillModal.pendingPay
              ? {
                  id: refillModal.pendingPay.catalogItem?.id || 'station-pay',
                  itemId: refillModal.pendingPay.catalogItem?.itemId || 'station-pay',
                  sourceCollection:
                    refillModal.pendingPay.catalogItem?.sourceCollection || 'custom_menu',
                  category: refillModal.pendingPay.catalogItem?.category || 'Activity',
                  name: refillModal.pendingPay.itemName,
                  priceIdr: refillModal.pendingPay.points * POINT_VALUE_IDR,
                  pointsCost: refillModal.pendingPay.points,
                }
              : null
          }
          soundEnabled={soundEnabled}
          onRefillComplete={(newBal, meta) => {
            setNotice({
              type: 'success',
              title: `Added +${meta.addedPoints.toLocaleString()} Coins (${meta.paymentMethod})`,
              message: `${attachedBand.bandCode} balance is now ${newBal.toLocaleString()} Coins.`,
            });
            if (meta.completePendingPurchase && refillModal.pendingPay) {
              const target = refillModal.pendingPay;
              executePointDeduction(target.points, target.itemName, target.catalogItem);
            }
          }}
        />
      )}

      {/* Steps 8-10: End-of-Trip Return, Reimburse & Clean NFC Modal */}
      {attachedBand && (
        <BandReturnCleanModal
          isOpen={returnModalOpen}
          onClose={() => setReturnModalOpen(false)}
          wristband={
            attachedBand.wristband || {
              id: attachedBand.bandDocId,
              uid: attachedBand.uid,
              bookingId: attachedBand.bookingId,
              bandBookingId: attachedBand.bandBookingId,
              bandSuffix: attachedBand.suffix,
              bandCode: attachedBand.bandCode,
              slotIndex: attachedBand.slotIndex,
              totalSlots: attachedBand.totalSlots,
              slotLabel: attachedBand.slotLabel,
              guestName: attachedBand.guestName,
              guestPhone: attachedBand.phone,
              gtCode: attachedBand.gtCode,
              customerId: attachedBand.customerId,
              tourTitle: attachedBand.tourTitle,
              paxCount: 1,
              walletBalance: attachedBand.pointsBalance * POINT_VALUE_IDR,
              pointsBalance: attachedBand.pointsBalance,
              lockerNumber: attachedBand.locker,
              status: 'active',
            }
          }
          registeredBandId={attachedBand.uid}
          station={station}
          soundEnabled={soundEnabled}
          onCompleted={(res) => {
            resetForNextBand();
            setNotice({
              type: 'success',
              title: `Band ${res.bandId} Cleaned & Ready for Reuse`,
              message:
                res.refundedCoins > 0
                  ? `Reimbursed ${res.refundedCoins.toLocaleString()} Coins (${res.refundMethod}) and returned band to Available stock.`
                  : 'NFC data cleared and band marked Available in Band Stock.',
            });
          }}
        />
      )}
    </div>
  );
}
