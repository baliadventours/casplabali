import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  addDoc,
  collection,
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Coins,
  Plus,
  Radio,
  Search,
  Ship,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { db, auth } from '../../lib/firebase';
import { BookedLineItem, Booking } from '../../types';
import { cn, formatPrice } from '../../lib/utils';
import {
  buildEntitlementsFromBooking,
  recognizeBookingRevenueOnRedeem,
  recordNfcLedgerEvent,
  resolveCustomerIdFromBooking,
  RfidEntitlementItem,
} from '../../plugins/PluginContext';
import {
  appendOfflineNfcQueue,
  detectDeviceNfcCapabilities,
  loadScanHistory,
  NfcScanLogEntry,
  normalizeTagUid,
  parseNdefReadingEvent,
  parsePhysicalBandId,
  physicalIdsMatch,
  saveScanHistory,
} from '../../lib/nfcEngine';
import {
  BandActionHistoryEntry,
  BandPurchaseRecord,
  formatBandBookingCode,
  getBandBookingId,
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
  useLiveBandActivity,
  useLiveNfcCatalog,
  useRegisteredBandInventory,
} from './nfcHubHelpers';
import { logSystemEvent } from '../../lib/systemLogger';
import BandRefillModal from './BandRefillModal';

interface NfcReadViewProps {
  bookings: Booking[];
  wristbands: StoredWristbandDoc[];
  initialBookingId?: string;
  initialUid?: string;
  initialCustomerId?: string;
  initialSlotIndex?: number;
  initialSuffix?: string;
  isOnline?: boolean;
  standalone?: boolean;
  soundEnabled?: boolean;
  onNavigateToWrite?: (bookingId?: string, uid?: string) => void;
  onOpenScanActivity?: () => void;
}

const POINT_VALUE_IDR = 1000;

export default function NfcReadView({
  bookings,
  wristbands,
  initialBookingId,
  initialUid,
  initialCustomerId,
  initialSlotIndex,
  initialSuffix,
  isOnline = true,
  soundEnabled = true,
  onNavigateToWrite,
  onOpenScanActivity,
}: NfcReadViewProps) {
  const capabilities = useMemo(() => detectDeviceNfcCapabilities(), []);
  const { products: liveCatalog, customMenuProducts, loading: catalogLoading } = useLiveNfcCatalog();
  const { liveLogs, latestAction } = useLiveBandActivity(45);
  const { bands: bandInventory } = useRegisteredBandInventory();
  const bandInventoryRef = useRef(bandInventory);
  bandInventoryRef.current = bandInventory;

  // Scanning states
  const [isScanning, setIsScanning] = useState(false);
  const scanAbortRef = useRef<AbortController | null>(null);
  const wedgeBufferRef = useRef('');
  const wedgeLastKeyRef = useRef(0);
  const [manualInput, setManualInput] = useState('');

  const lastSeenLogIdRef = useRef<string | null>(null);
  const initialLogBootstrappedRef = useRef(false);

  // Inspected band & form states
  const [activeScan, setActiveScan] = useState<NfcScanLogEntry | null>(null);
  const [customTopUpInput, setCustomTopUpInput] = useState<number>(100);
  const [withdrawPointsInput, setWithdrawPointsInput] = useState<number>(0);
  const [confirmingWithdraw, setConfirmingWithdraw] = useState(false);
  const [isProcessingAction, setIsProcessingAction] = useState<string | null>(null);
  const [historyFilter, setHistoryFilter] = useState<'all' | 'redeems' | 'purchases' | 'points'>('all');
  const [readerTab, setReaderTab] = useState<'redeem' | 'spend' | 'reimburse'>('redeem');
  const [spendMode, setSpendMode] = useState<'points' | 'cash'>('points');
  const [refillModalState, setRefillModalState] = useState<{
    open: boolean;
    initialAmount?: number;
    shortfallPoints?: number;
    pendingItem?: NfcCatalogProduct | null;
  }>({ open: false });

  // Book More Tour / Product filters
  const [storeSearch, setStoreSearch] = useState('');
  const [storeCategory, setStoreCategory] = useState<string>('ALL');
  const [showAddMenuForm, setShowAddMenuForm] = useState(false);
  const [newMenuForm, setNewMenuForm] = useState({
    name: '',
    category: 'Activity' as NfcCatalogProduct['category'],
    priceIdr: 0,
    points: 50,
  });

  // Camera QR modal
  const [showQrModal, setShowQrModal] = useState(false);
  const [qrScanError, setQrScanError] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const cameraStreamRef = useRef<MediaStream | null>(null);

  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error' | 'warning' | 'info';
    title: string;
    message: string;
  } | null>(null);

  // Sync URL params if launched via deep link / tap URL
  useEffect(() => {
    if (initialBookingId || initialUid || initialCustomerId || initialSuffix) {
      const cleanSuffix = initialSuffix ? initialSuffix.trim().toUpperCase() : undefined;
      const bandBookingId =
        initialBookingId && cleanSuffix
          ? getBandBookingId(initialBookingId, cleanSuffix)
          : undefined;
      const bandDocId = bandBookingId ? `rfid_${bandBookingId}` : undefined;
      const cleanId = (
        bandBookingId ||
        initialUid ||
        initialBookingId ||
        initialCustomerId ||
        ''
      ).toUpperCase();

      setActiveScan({
        id: `link_${Date.now()}`,
        timestamp: new Date().toISOString(),
        direction: 'read',
        transport: 'deep_link',
        uid: cleanId,
        os: capabilities.osLabel,
        recordCount: 1,
        totalBytes: 0,
        summary: bandBookingId
          ? `Band ${formatBandBookingCode(initialBookingId!, cleanSuffix!)} Opened`
          : `Tag Opened (#${cleanId.slice(-6)})`,
        records: [],
        casplaMeta: {
          uid: initialUid,
          bookingId: initialBookingId,
          bandBookingId,
          bandSuffix: cleanSuffix,
          bandDocId,
          customerId: initialCustomerId,
          slotIndex: initialSlotIndex || 1,
        },
        syncedToCloud: true,
      });
    }
  }, [
    initialBookingId,
    initialUid,
    initialCustomerId,
    initialSlotIndex,
    initialSuffix,
    capabilities.osLabel,
  ]);

  const focusTerminalOnAction = (log: {
    bandDocId?: string;
    bandBookingId?: string;
    bandSuffix?: string;
    uid?: string;
    bookingId?: string;
    slotIndex?: number;
    guestName?: string;
    title?: string;
  }) => {
    const cleanUid = (
      log.bandBookingId ||
      log.uid ||
      log.bandDocId ||
      log.bookingId ||
      ''
    ).toUpperCase();
    if (!cleanUid) return;
    setActiveScan({
      id: `live_${Date.now()}`,
      timestamp: new Date().toISOString(),
      direction: 'read',
      transport: 'manual',
      uid: cleanUid,
      os: capabilities.osLabel,
      recordCount: 1,
      totalBytes: 0,
      summary: log.title || `Last Action · ${log.guestName || cleanUid}`,
      records: [],
      casplaMeta: {
        uid: log.uid || undefined,
        bookingId: log.bookingId || undefined,
        bandBookingId: log.bandBookingId || undefined,
        bandSuffix: log.bandSuffix || undefined,
        bandDocId: log.bandDocId || undefined,
        slotIndex: log.slotIndex || 1,
        guestName: log.guestName || undefined,
      },
      syncedToCloud: true,
    });
  };

  useEffect(() => {
    if (!latestAction) return;

    if (!initialLogBootstrappedRef.current) {
      initialLogBootstrappedRef.current = true;
      lastSeenLogIdRef.current = latestAction.id;
      if (!activeScan && !initialBookingId && !initialUid && !initialCustomerId) {
        focusTerminalOnAction(latestAction);
      }
      return;
    }

    if (latestAction.id !== lastSeenLogIdRef.current) {
      lastSeenLogIdRef.current = latestAction.id;
      focusTerminalOnAction(latestAction);
    }
  }, [latestAction?.id]);

  const processIdentifier = (rawValue: string, transport: NfcScanLogEntry['transport']) => {
    const clean = rawValue.trim();
    if (!clean) return;
    playNfcBeep('ok', soundEnabled);

    let uid = clean.toUpperCase();
    let bookingIdParam: string | undefined;
    let bandSuffixParam: string | undefined;
    let bandBookingIdParam: string | undefined;
    let cidParam: string | undefined;
    let slotParam: number | undefined;

    if (clean.startsWith('http://') || clean.startsWith('https://')) {
      try {
        const u = new URL(clean);
        bookingIdParam = u.searchParams.get('b') || u.searchParams.get('bid') || undefined;
        bandSuffixParam =
          (u.searchParams.get('s') || u.searchParams.get('suffix') || '').toUpperCase() ||
          undefined;
        const bandParam = u.searchParams.get('band') || u.searchParams.get('bbid');
        if (bandParam) {
          bandBookingIdParam = bandParam.trim();
          const m = bandBookingIdParam.match(/^(.*)-(A\d+|C\d+)$/i);
          if (m) {
            bookingIdParam = bookingIdParam || m[1];
            bandSuffixParam = bandSuffixParam || m[2].toUpperCase();
          }
        }
        cidParam = u.searchParams.get('cid') || undefined;
        const pUid = u.searchParams.get('uid');
        const g = u.searchParams.get('g') || u.searchParams.get('slot');
        if (g) {
          const parsedG = parseInt(g, 10);
          if (Number.isFinite(parsedG) && parsedG > 0) slotParam = parsedG;
        }
        if (bookingIdParam && bandSuffixParam && !bandBookingIdParam) {
          bandBookingIdParam = `${bookingIdParam}-${bandSuffixParam}`;
        }
        uid = (pUid || bandBookingIdParam || bookingIdParam || cidParam || clean).toUpperCase();
      } catch {
        // ignore URL parse error
      }
    } else {
      const invMatch = resolveBandFromInventory(clean, bandInventoryRef.current);
      if (invMatch) {
        uid = invMatch.bandId;
      } else {
        const withoutPrefix = clean.replace(/^(#|rfid_)/i, '').trim();
        const suffixMatch = withoutPrefix.match(/^(.+)-(A\d+|C\d+)$/i);
        if (suffixMatch) {
          bookingIdParam = suffixMatch[1];
          bandSuffixParam = suffixMatch[2].toUpperCase();
          bandBookingIdParam = `${bookingIdParam}-${bandSuffixParam}`;
          uid = bandBookingIdParam.toUpperCase();
        } else {
          const phys = parsePhysicalBandId(clean);
          if (phys.bandNumber && phys.canonical) {
            uid = phys.canonical;
          }
        }
      }
    }

    const entry: NfcScanLogEntry = {
      id: `scan_${Date.now()}`,
      timestamp: new Date().toISOString(),
      direction: 'read',
      transport,
      uid,
      os: capabilities.osLabel,
      recordCount: 1,
      totalBytes: clean.length,
      summary: `${transport.toUpperCase()} Scan: ${uid}`,
      records: [
        {
          index: 0,
          recordType: 'text',
          decodedText: clean,
          byteLength: clean.length,
          hexPreview: clean.slice(0, 28),
        },
      ],
      casplaMeta: {
        uid,
        bookingId: bookingIdParam,
        bandBookingId: bandBookingIdParam,
        bandSuffix: bandSuffixParam,
        customerId: cidParam,
        slotIndex: slotParam,
      },
      syncedToCloud: true,
    };

    const prev = loadScanHistory();
    saveScanHistory([entry, ...prev].slice(0, 100));
    setActiveScan(entry);
    setConfirmingWithdraw(false);
    setWithdrawPointsInput(0);
    setFeedback(null);
  };

  // Global USB / Bluetooth Keyboard Wedge Listener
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
        if (payload.length >= 4) {
          e.preventDefault();
          processIdentifier(payload, 'usb_hid');
        }
        return;
      }
      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        wedgeBufferRef.current += e.key;
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [capabilities.osLabel, soundEnabled]);

  useEffect(() => {
    return () => {
      scanAbortRef.current?.abort();
      if (cameraStreamRef.current) {
        cameraStreamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

  // Android Web NFC Scan
  const handleStartWebNfcScan = async () => {
    if (isScanning) {
      scanAbortRef.current?.abort();
      scanAbortRef.current = null;
      setIsScanning(false);
      return;
    }

    if (!capabilities.supportsWebNfc) {
      setFeedback({
        type: 'warning',
        title: 'Phone NFC Read Requires Chrome/Edge on Android',
        message:
          capabilities.os === 'ios'
            ? 'On iPhone/iPad: tap the wristband on the top edge or use Scan QR / Band ID below.'
            : 'On Desktop: tap the wristband on your USB NFC reader or pick an active band below.',
      });
      return;
    }

    try {
      const controller = new AbortController();
      scanAbortRef.current = controller;
      const NDEFReaderClass = (window as any).NDEFReader;
      const ndef = new NDEFReaderClass();

      setIsScanning(true);
      setFeedback({
        type: 'info',
        title: 'Ready — Hold Wristband to Phone Back',
        message: 'Waiting for NFC wristband tap...',
      });

      ndef.onreading = (event: any) => {
        const parsed = parseNdefReadingEvent(event);
        playNfcBeep('ok', soundEnabled);

        const entry: NfcScanLogEntry = {
          id: `read_${Date.now()}`,
          timestamp: new Date().toISOString(),
          direction: 'read',
          transport: 'web_nfc',
          uid: parsed.uid,
          os: capabilities.osLabel,
          recordCount: parsed.records.length,
          totalBytes: parsed.totalBytes,
          summary: parsed.casplaMeta?.guestName
            ? `Pass Scanned · ${parsed.casplaMeta.guestName}`
            : `Scanned Wristband (${parsed.uid})`,
          records: parsed.records,
          casplaMeta: parsed.casplaMeta,
          syncedToCloud: true,
        };

        const prev = loadScanHistory();
        saveScanHistory([entry, ...prev].slice(0, 100));
        setActiveScan(entry);
        setConfirmingWithdraw(false);
        setWithdrawPointsInput(0);
        setFeedback(null);
        controller.abort();
        scanAbortRef.current = null;
        setIsScanning(false);
      };

      ndef.onreadingerror = () => {
        playNfcBeep('err', soundEnabled);
        setFeedback({
          type: 'error',
          title: 'Could Not Read Wristband',
          message: 'Hold wristband flat against phone NFC coil for 1–2 seconds and try again.',
        });
      };

      await ndef.scan({ signal: controller.signal });
    } catch (err: any) {
      setIsScanning(false);
      scanAbortRef.current = null;
      if (err?.name !== 'AbortError') {
        playNfcBeep('err', soundEnabled);
        setFeedback({
          type: 'error',
          title: 'NFC Scan Failed',
          message: err?.message || 'Permission denied or NFC is turned off.',
        });
      }
    }
  };

  // Strict Per-Band Lookup: keyed by bandBookingId / bandDocId / active physical UID
  const [remoteWristband, setRemoteWristband] = useState<StoredWristbandDoc | null>(null);

  const localMatchedWristband = useMemo(() => {
    if (!activeScan) return null;
    const isActiveBand = (w: StoredWristbandDoc) => w.status !== 'returned';

    const explicitBandDocId = activeScan.casplaMeta?.bandDocId;
    if (explicitBandDocId) {
      const byDoc = wristbands.find((w) => w.id === explicitBandDocId);
      if (byDoc) return byDoc;
    }

    const slotNum = activeScan.casplaMeta?.slotIndex;
    const bid = activeScan.casplaMeta?.bookingId;
    const suffix = activeScan.casplaMeta?.bandSuffix?.toUpperCase();
    const bbid = activeScan.casplaMeta?.bandBookingId;

    if (bbid || (bid && suffix)) {
      const targetBbid = bbid || getBandBookingId(bid!, suffix!);
      const exactSuffixDoc =
        wristbands.find((w) => w.id === `rfid_${targetBbid}`) ||
        wristbands.find((w) => w.bandBookingId === targetBbid) ||
        (bid && suffix
          ? wristbands.find(
              (w) =>
                (w.bandSuffix?.toUpperCase() === suffix ||
                  w.id.toUpperCase().endsWith(`-${suffix}`)) &&
                (w.bookingId.toUpperCase() === bid.toUpperCase() ||
                  w.bookingId.slice(-6).toUpperCase() === bid.slice(-6).toUpperCase())
            )
          : undefined);
      if (exactSuffixDoc) return exactSuffixDoc;
    }

    if (bid && slotNum) {
      const bookingMatch = bookings.find(
        (b) => b.id === bid || b.id.slice(-6).toUpperCase() === bid.slice(-6).toUpperCase()
      );
      const computedSuffix = bookingMatch
        ? resolveBandGuestTypeAndNumber(
            slotNum,
            Number(bookingMatch.participants?.adults || 0),
            Number(bookingMatch.participants?.children || 0)
          ).suffix
        : suffix;
      const targetDocId = computedSuffix ? getBandDocId(bookingMatch?.id || bid, computedSuffix) : '';
      const exactDoc =
        (targetDocId ? wristbands.find((w) => w.id === targetDocId) : undefined) ||
        wristbands.find(
          (w) => w.id === `rfid_${bookingMatch?.id || bid}_g${slotNum}` && isActiveBand(w)
        ) ||
        wristbands.find(
          (w) => w.bookingId === (bookingMatch?.id || bid) && w.slotIndex === slotNum && isActiveBand(w)
        );
      if (exactDoc) return exactDoc;
    }

    const activeBandsNewestFirst = wristbands
      .filter(isActiveBand)
      .slice()
      .sort((a, b) => {
        const ta = new Date(a.issuedAt || a.lastActionAt || 0).getTime();
        const tb = new Date(b.issuedAt || b.lastActionAt || 0).getTime();
        return tb - ta;
      });

    const rawCandidateStrings = [activeScan.uid, activeScan.casplaMeta?.uid].filter(Boolean) as string[];
    const expandedStrings = [...rawCandidateStrings];
    for (const s of rawCandidateStrings) {
      const inv = resolveBandFromInventory(s, bandInventory);
      if (inv) expandedStrings.push(inv.bandId, inv.chipUid);
    }
    const rawUidKeys = expandedStrings.map((v) => normalizeTagUid(String(v)));

    for (const band of activeBandsNewestFirst) {
      const bandValues = [
        band.id,
        band.bandBookingId,
        band.uid,
        band.chipUid,
        band.chipColonHex,
        band.casplaSerial,
      ].filter(Boolean) as string[];

      const physicalHit = expandedStrings.some((cand) => {
        const candParsed = parsePhysicalBandId(cand);
        if (candParsed.bandNumber && band.bandNumber && candParsed.bandNumber !== band.bandNumber) {
          return false;
        }
        return bandValues.some((bv) => physicalIdsMatch(cand, bv));
      });
      if (physicalHit) return band;

      const uniqueIds = bandValues.map((v) => normalizeTagUid(String(v)));
      const hit = rawUidKeys.some((k) =>
        uniqueIds.some(
          (c) =>
            (k.clean && c.clean === k.clean) ||
            (k.compact.length >= 4 && c.compact === k.compact)
        )
      );
      if (hit) return band;
    }

    const fallbackSlot = slotNum || 1;
    const fallbackKeys = [
      bid,
      activeScan.casplaMeta?.customerId,
      activeScan.casplaMeta?.gtCode,
      activeScan.uid,
    ]
      .filter(Boolean)
      .map((v) => normalizeTagUid(String(v)));

    const matchingBandsForQuery = activeBandsNewestFirst.filter((band) => {
      const candidates = [band.bookingId, band.customerId, band.gtCode]
        .filter(Boolean)
        .map((v) => normalizeTagUid(String(v)));
      return fallbackKeys.some((k) =>
        candidates.some(
          (c) =>
            (k.clean && c.clean === k.clean) ||
            (k.compact.length >= 4 && c.compact === k.compact) ||
            (k.compact.length >= 4 &&
              band.bookingId.slice(-6).toUpperCase() === k.clean.replace(/^#/, '').toUpperCase())
        )
      );
    });

    if (matchingBandsForQuery.length > 0) {
      return (
        (suffix
          ? matchingBandsForQuery.find((w) => w.bandSuffix?.toUpperCase() === suffix)
          : undefined) ||
        matchingBandsForQuery.find((w) => w.slotIndex === fallbackSlot) ||
        matchingBandsForQuery.find((w) => w.id === `rfid_${matchingBandsForQuery[0].bookingId}_g${fallbackSlot}`) ||
        matchingBandsForQuery[0]
      );
    }

    return null;
  }, [activeScan, wristbands, bookings, bandInventory]);

  // Direct Firestore lookup fallback for high-volume (>1,000 bands/day) operations beyond listener window
  useEffect(() => {
    let cancelled = false;
    if (!activeScan || localMatchedWristband) {
      setRemoteWristband(null);
      return;
    }
    const lookupKey =
      activeScan.casplaMeta?.bandBookingId ||
      activeScan.casplaMeta?.bandDocId ||
      activeScan.casplaMeta?.uid ||
      activeScan.uid;
    if (!lookupKey) return;

    lookupWristbandDirectInFirestore(lookupKey)
      .then((found) => {
        if (!cancelled && found) setRemoteWristband(found);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [activeScan, localMatchedWristband]);

  const matchedWristband = localMatchedWristband || remoteWristband;

  const matchedBooking = useMemo(() => {
    const candidateIds = [
      matchedWristband?.bookingId,
      activeScan?.casplaMeta?.bookingId,
    ].filter(Boolean) as string[];

    for (const id of candidateIds) {
      const found = bookings.find(
        (b) => b.id === id || b.id.slice(-6).toUpperCase() === id.slice(-6).toUpperCase()
      );
      if (found) return found;
    }

    if (activeScan) {
      const invMatch = resolveBandFromInventory(activeScan.uid, bandInventory);
      const scanLookupStrings = [activeScan.uid, invMatch?.bandId].filter(Boolean) as string[];
      const keyNorm = normalizeTagUid(invMatch?.bandId || activeScan.uid);
      const q = activeScan.uid.trim().toLowerCase();
      const suffixMatch = q.replace(/^#/, '').match(/^(.+)-(a\d+|c\d+)$/i);
      const baseQuery = suffixMatch ? suffixMatch[1] : q.replace(/^#/, '');

      return (
        bookings.find((b) => {
          const bandMatch =
            Array.isArray(b.nfcBands) &&
            b.nfcBands.some((nb) => {
              const linkedDoc = wristbands.find(
                (w) =>
                  (nb.bandBookingId && w.bandBookingId === nb.bandBookingId) ||
                  (w.bookingId === b.id && w.slotIndex === nb.slotIndex)
              );
              if (linkedDoc?.status === 'returned') return false;
              if (nb.bandBookingId && nb.bandBookingId.toLowerCase() === q.replace(/^#/, '')) {
                return true;
              }
              if (scanLookupStrings.some((s) => physicalIdsMatch(s, nb.uid))) {
                return true;
              }
              const normNb = normalizeTagUid(nb.uid);
              return (
                normNb.clean === keyNorm.clean ||
                (keyNorm.compact.length >= 4 && normNb.compact === keyNorm.compact)
              );
            });
          if (bandMatch) return true;

          const rawVals = [b.id, b.rfidUid, b.customerId, b.gtCode, b.casplaSerial].filter(Boolean) as string[];
          if (rawVals.some((rv) => scanLookupStrings.some((s) => physicalIdsMatch(s, rv)))) {
            return true;
          }
          const vals = rawVals.map((x) => normalizeTagUid(String(x)));
          if (
            vals.some(
              (v) =>
                v.clean === keyNorm.clean ||
                (keyNorm.compact.length >= 4 && v.compact === keyNorm.compact) ||
                b.id.toLowerCase() === baseQuery ||
                b.id.slice(-6).toLowerCase() === baseQuery
            )
          ) {
            return true;
          }
          return (
            q.length >= 3 &&
            (b.customerData.fullName.toLowerCase().includes(q) ||
              (b.customerData.phone || '').toLowerCase().includes(q))
          );
        }) || null
      );
    }

    return null;
  }, [matchedWristband, activeScan, bookings, wristbands, bandInventory]);

  const verifiedGuest = useMemo(() => {
    const b = matchedBooking;
    const w = matchedWristband;
    if (!b && !w) return null;

    const bookingId = w?.bookingId || b?.id || '';
    const nfcSummary = b ? getBookingNfcSummary(b, wristbands) : null;

    let slotIndex = w?.slotIndex || activeScan?.casplaMeta?.slotIndex;
    const requestedSuffix = (w?.bandSuffix || activeScan?.casplaMeta?.bandSuffix || '').toUpperCase();
    if (!slotIndex && requestedSuffix && nfcSummary) {
      const bySuffix = nfcSummary.slots.find((s) => s.suffix === requestedSuffix);
      if (bySuffix) slotIndex = bySuffix.slotIndex;
    }
    if (!slotIndex && b && Array.isArray(b.nfcBands) && activeScan?.uid) {
      const normKey = normalizeTagUid(activeScan.uid);
      const hitBand = b.nfcBands.find((nb) => {
        if (physicalIdsMatch(activeScan.uid, nb.uid)) return true;
        const normNb = normalizeTagUid(nb.uid);
        return (
          normNb.clean === normKey.clean ||
          (normKey.compact.length >= 4 && normNb.compact === normKey.compact)
        );
      });
      if (hitBand) slotIndex = hitBand.slotIndex;
    }
    slotIndex = Math.max(1, slotIndex || 1);

    const adults = Number(b?.participants?.adults || 0);
    const children = Number(b?.participants?.children || 0);
    const computedSuffix = resolveBandGuestTypeAndNumber(slotIndex, adults, children).suffix;
    const suffix = (w?.bandSuffix || activeScan?.casplaMeta?.bandSuffix || computedSuffix).toUpperCase();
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

    const pointsBalance = w ? Number(w.pointsBalance ?? 0) : Number(slotObj?.pointsBalance ?? 0);
    const isCancelled = b?.status === 'cancelled';
    const rawUidVal =
      w?.uid ||
      slotObj?.uid ||
      (slotIndex === 1 ? b?.rfidUid : undefined) ||
      `NFC-${bookingId.slice(-6).toUpperCase()}-${suffix}`;
    const matchedStockBand = resolveBandFromInventory(rawUidVal, bandInventory);
    const displayUid = matchedStockBand?.bandId || rawUidVal;

    const isRevenueRecognized = Boolean(
      b?.accountingRevenueRecognized ||
        b?.redeemed ||
        b?.status === 'completed' ||
        w?.fastboatDepartStatus === 'redeemed' ||
        w?.fastboatReturnStatus === 'redeemed' ||
        entitlements.some((e) => !e.active || e.status === 'inactive')
    );

    return {
      booking: b,
      wristband: w,
      bookingId,
      bandDocId,
      suffix,
      bandBookingId,
      bandCode,
      guestName: w?.guestName || b?.customerData?.fullName || 'Guest',
      phone: w?.guestPhone || b?.customerData?.phone || '',
      tourTitle: w?.tourTitle || b?.tourTitle || 'Tour Booking',
      packageName: w?.packageName || b?.packageName || '',
      date: w?.bookingDate || b?.date || '',
      adults,
      children,
      customerId: w?.customerId || (b ? resolveCustomerIdFromBooking(b) : ''),
      gtCode: w?.gtCode || b?.gtCode || '',
      uid: displayUid,
      locker: w?.lockerNumber || b?.lockerNumber || 'Unassigned',
      slotIndex,
      slotLabel: w?.slotLabel || slotObj?.label || `Band #${slotIndex}`,
      totalBands: nfcSummary?.required || w?.totalSlots || 1,
      bandsWritten: nfcSummary?.written ?? (w ? 1 : 0),
      isWritten: Boolean(slotObj?.written),
      slots: nfcSummary?.slots || [],
      bookingStatus: b?.status || 'confirmed',
      isCancelled,
      isRevenueRecognized,
      pointsBalance,
      fastboatDepartStatus: w?.fastboatDepartStatus || 'valid',
      fastboatReturnStatus: w?.fastboatReturnStatus || 'valid',
      entitlements,
    };
  }, [matchedBooking, matchedWristband, activeScan, wristbands, bandInventory]);

  // Isolated Per-Band Redeem, Purchase, Top-Up & Withdrawal History
  const activeBandHistory = useMemo<BandActionHistoryEntry[]>(() => {
    if (!verifiedGuest) return [];
    const targetDocId = verifiedGuest.bandDocId;
    const targetBandBookingId = verifiedGuest.bandBookingId;

    const embeddedHistory: BandActionHistoryEntry[] = Array.isArray(
      verifiedGuest.wristband?.bandHistory
    )
      ? [...verifiedGuest.wristband.bandHistory]
      : [];

    const liveForBand: BandActionHistoryEntry[] = liveLogs
      .filter((log) => {
        if (log.bandBookingId && log.bandBookingId === targetBandBookingId) return true;
        if (log.bandDocId && log.bandDocId === targetDocId) return true;
        if (
          log.bookingId === verifiedGuest.bookingId &&
          ((log.bandSuffix && log.bandSuffix.toUpperCase() === verifiedGuest.suffix) ||
            (!log.bandSuffix && log.slotIndex === verifiedGuest.slotIndex))
        ) {
          return true;
        }
        return false;
      })
      .map((log) => {
        let mappedType: BandActionHistoryEntry['actionType'] = 'ACTIVITY_REDEEMED';
        const actUpper = log.actionType.toUpperCase();
        if (actUpper.includes('WITHDRAW')) {
          mappedType = 'POINTS_WITHDRAWAL';
        } else if (actUpper.includes('PURCHASE') || actUpper.includes('DEDUCT')) {
          mappedType = 'POINTS_PURCHASE';
        } else if (actUpper.includes('TOPUP') || actUpper.includes('GT_CODE')) {
          mappedType = 'POINTS_TOPUP';
        } else if (actUpper.includes('GATE') || actUpper.includes('FASTBOAT')) {
          mappedType = 'FASTBOAT_CHECKIN';
        } else if (actUpper.includes('ENCODED')) {
          mappedType = 'WRISTBAND_ENCODED';
        } else if (actUpper.includes('PRODUCT')) {
          mappedType = 'PRODUCT_ADDED';
        }
        return {
          id: log.id,
          timestamp: log.timestamp,
          bandDocId: log.bandDocId || targetDocId,
          bandBookingId: log.bandBookingId || targetBandBookingId,
          bandSuffix: log.bandSuffix || verifiedGuest.suffix,
          uid: log.uid || verifiedGuest.uid,
          bookingId: log.bookingId || verifiedGuest.bookingId,
          slotIndex: log.slotIndex || verifiedGuest.slotIndex,
          slotLabel: log.slotLabel || verifiedGuest.slotLabel,
          actionType: mappedType,
          title: log.title,
          details: log.checkpoint,
          pointsDelta: log.pointsDelta,
          balanceAfter: log.balanceAfter ?? verifiedGuest.pointsBalance,
          staffName: log.staffName,
        };
      });

    const seen = new Set<string>();
    const combined: BandActionHistoryEntry[] = [];
    for (const item of [...embeddedHistory, ...liveForBand]) {
      const tsKey = item.timestamp ? item.timestamp.slice(0, 19) : '';
      const key = `${tsKey}::${item.actionType}::${item.title.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      combined.push(item);
    }

    return combined.sort(
      (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
    );
  }, [verifiedGuest, liveLogs]);

  const filteredBandHistory = useMemo(() => {
    if (historyFilter === 'all') return activeBandHistory;
    if (historyFilter === 'redeems') {
      return activeBandHistory.filter(
        (h) => h.actionType === 'ACTIVITY_REDEEMED' || h.actionType === 'FASTBOAT_CHECKIN'
      );
    }
    if (historyFilter === 'purchases') {
      return activeBandHistory.filter(
        (h) => h.actionType === 'POINTS_PURCHASE' || h.actionType === 'PRODUCT_ADDED'
      );
    }
    return activeBandHistory.filter(
      (h) =>
        h.actionType === 'POINTS_TOPUP' ||
        h.actionType === 'POINTS_WITHDRAWAL' ||
        h.actionType === 'WRISTBAND_ENCODED'
    );
  }, [activeBandHistory, historyFilter]);

  const selectBookingForScan = (b: Booking, slotIdx = 1) => {
    const sum = getBookingNfcSummary(b, wristbands);
    const slotObj = sum.slots.find((s) => s.slotIndex === slotIdx) || sum.slots[0];
    const bandDocId = slotObj?.bandDocId || getBandDocId(b.id, slotObj?.suffix || 'A1');
    const liveBand = wristbands.find(
      (w) => w.id === bandDocId || (slotObj?.bandBookingId && w.bandBookingId === slotObj.bandBookingId)
    );
    setActiveScan({
      id: `lookup_${Date.now()}`,
      timestamp: new Date().toISOString(),
      direction: 'read',
      transport: 'manual',
      uid: liveBand?.uid || slotObj?.bandCode || `#${b.id.slice(-6).toUpperCase()}`,
      os: capabilities.osLabel,
      recordCount: 1,
      totalBytes: 0,
      summary: `Verified ${slotObj?.bandCode || `#${slotIdx}`} · ${b.customerData.fullName}`,
      records: [],
      casplaMeta: {
        bookingId: b.id,
        bandBookingId: slotObj?.bandBookingId,
        bandSuffix: slotObj?.suffix,
        bandDocId: liveBand?.id || bandDocId,
        uid: liveBand?.uid,
        customerId: resolveCustomerIdFromBooking(b),
        slotIndex: slotIdx,
        guestName: b.customerData.fullName,
      },
      syncedToCloud: true,
    });
    setConfirmingWithdraw(false);
    setWithdrawPointsInput(0);
    setFeedback(null);
  };

  // Redeem Tour/Activity/Meal/Add-On -> marks inactive & automatically posts booking revenue to Accounting
  const handleRedeemEntitlement = async (entitlementId: string) => {
    if (!verifiedGuest || verifiedGuest.isCancelled) return;
    if (!verifiedGuest.isWritten) {
      playNfcBeep('err', soundEnabled);
      setFeedback({
        type: 'error',
        title: 'Write Wristband First',
        message: 'This trip cannot be redeemed until its NFC wristband has been written.',
      });
      return;
    }
    const target = verifiedGuest.entitlements.find((e) => e.id === entitlementId);
    if (!target || !target.active) return;

    setIsProcessingAction(`redeem-${entitlementId}`);
    const nowIso = new Date().toISOString();
    const staff = auth.currentUser?.displayName || auth.currentUser?.email || 'Counter Staff';

    const updatedEntitlements = verifiedGuest.entitlements.map((item) =>
      item.id === entitlementId
        ? {
            ...item,
            active: false,
            status: 'inactive' as const,
            scannedAt: nowIso,
            scannedBy: staff,
          }
        : item
    );

    const historyEntry: BandActionHistoryEntry = {
      id: `bh_${Date.now()}`,
      timestamp: nowIso,
      bandDocId: verifiedGuest.bandDocId,
      bandBookingId: verifiedGuest.bandBookingId,
      bandSuffix: verifiedGuest.suffix,
      uid: verifiedGuest.uid,
      bookingId: verifiedGuest.bookingId,
      slotIndex: verifiedGuest.slotIndex,
      slotLabel: verifiedGuest.slotLabel,
      actionType: 'ACTIVITY_REDEEMED',
      title: `Redeemed: ${target.name}`,
      details: 'Band Reader Terminal',
      pointsDelta: 0,
      balanceAfter: verifiedGuest.pointsBalance,
      staffName: staff,
    };

    const prevHistory = Array.isArray(verifiedGuest.wristband?.bandHistory)
      ? verifiedGuest.wristband.bandHistory
      : [];

    try {
      if (isOnline) {
        await setDoc(
          doc(db, 'rfid_wristbands', verifiedGuest.bandDocId),
          {
            uid: verifiedGuest.uid,
            bookingId: verifiedGuest.bookingId,
            bandBookingId: verifiedGuest.bandBookingId,
            bandSuffix: verifiedGuest.suffix,
            bandCode: verifiedGuest.bandCode,
            slotIndex: verifiedGuest.slotIndex,
            totalSlots: verifiedGuest.totalBands,
            slotLabel: verifiedGuest.slotLabel,
            status:
              verifiedGuest.wristband?.status && verifiedGuest.wristband.status !== 'returned'
                ? verifiedGuest.wristband.status
                : 'active',
            guestName: verifiedGuest.guestName,
            guestPhone: verifiedGuest.phone,
            tourTitle: verifiedGuest.tourTitle,
            packageName: verifiedGuest.packageName,
            bookingDate: verifiedGuest.date,
            lockerNumber: verifiedGuest.locker,
            pointsBalance: verifiedGuest.pointsBalance,
            fastboatDepartStatus: verifiedGuest.fastboatDepartStatus,
            fastboatReturnStatus: verifiedGuest.fastboatReturnStatus,
            entitlements: updatedEntitlements,
            bandHistory: [historyEntry, ...prevHistory].slice(0, 60),
            lastActionAt: nowIso,
            lastActionSummary: historyEntry.title,
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );

        await addDoc(collection(db, 'rfid_logs'), {
          bandDocId: verifiedGuest.bandDocId,
          bandBookingId: verifiedGuest.bandBookingId,
          bandSuffix: verifiedGuest.suffix,
          bandCode: verifiedGuest.bandCode,
          uid: verifiedGuest.uid,
          customerId: verifiedGuest.customerId,
          bookingId: verifiedGuest.bookingId,
          slotIndex: verifiedGuest.slotIndex,
          slotLabel: verifiedGuest.slotLabel,
          guestName: verifiedGuest.guestName,
          checkpoint: 'Band Reader Redeem',
          actionType: 'ACTIVITY_REDEEMED',
          entitlementName: `${target.name} (${verifiedGuest.bandCode})`,
          amountDelta: 0,
          balanceAfter: verifiedGuest.pointsBalance,
          result: 'MARKED_INACTIVE',
          timestamp: nowIso,
          dateKey: getNfcDateKey(nowIso),
          monthKey: getNfcMonthKey(nowIso),
          scannedBy: staff,
        });

        logSystemEvent({
          category: 'nfc',
          action: 'NFC Entitlement Redeemed',
          summary: `Redeemed "${target.name}" for ${verifiedGuest.guestName} (${verifiedGuest.bandCode})`,
          targetCollection: 'rfid_wristbands',
          targetId: verifiedGuest.bandDocId,
          actorName: staff,
        });

        await recognizeBookingRevenueOnRedeem(
          verifiedGuest.booking || verifiedGuest.bookingId,
          {
            rfidUid: verifiedGuest.uid,
            redeemedBy: staff,
            redeemedAt: nowIso,
            redeemedItemName: target.name,
            bandDocId: verifiedGuest.bandDocId,
            bandBookingId: verifiedGuest.bandBookingId,
            bandSuffix: verifiedGuest.suffix,
            bandCode: verifiedGuest.bandCode,
            slotIndex: verifiedGuest.slotIndex,
            slotLabel: verifiedGuest.slotLabel,
            guestType:
              verifiedGuest.wristband?.guestType ||
              (verifiedGuest.suffix.toUpperCase().startsWith('C') ? 'Child' : 'Adult'),
          }
        );
      } else {
        appendOfflineNfcQueue({
          id: `q_${Date.now()}`,
          createdAt: nowIso,
          action: 'redeem_activity',
          bookingId: verifiedGuest.bookingId,
          uid: verifiedGuest.uid,
          payload: {
            bandDocId: verifiedGuest.bandDocId,
            bandBookingId: verifiedGuest.bandBookingId,
            bandSuffix: verifiedGuest.suffix,
            bandCode: verifiedGuest.bandCode,
            updatedEntitlements,
            guestName: verifiedGuest.guestName,
            summary: `Redeemed ${target.name} (${verifiedGuest.bandCode})`,
          },
        });
      }

      playNfcBeep('ok', soundEnabled);
      setFeedback({
        type: 'success',
        title: `Redeemed: ${target.name}`,
        message: `${verifiedGuest.bandCode} updated and revenue synced to Accounting.`,
      });
    } catch (err: any) {
      playNfcBeep('err', soundEnabled);
      setFeedback({
        type: 'error',
        title: 'Redeem Error',
        message: err?.message || 'Unable to save redemption.',
      });
    } finally {
      setIsProcessingAction(null);
    }
  };

  // Redeem Fastboat Departure / Return -> automatically recognizes revenue in Accounting
  const handleToggleFastboatPass = async (direction: 'depart' | 'return') => {
    if (!verifiedGuest || !verifiedGuest.bookingId || verifiedGuest.isCancelled) return;
    if (!verifiedGuest.isWritten) {
      playNfcBeep('err', soundEnabled);
      setFeedback({
        type: 'error',
        title: 'Write Wristband First',
        message: 'Fastboat passes cannot be redeemed until the NFC wristband has been written.',
      });
      return;
    }
    const current =
      direction === 'depart'
        ? verifiedGuest.fastboatDepartStatus
        : verifiedGuest.fastboatReturnStatus;
    if (current === 'redeemed') return;

    setIsProcessingAction(`boat-${direction}`);
    const nowIso = new Date().toISOString();
    const field = direction === 'depart' ? 'fastboatDepartStatus' : 'fastboatReturnStatus';
    const timeField =
      direction === 'depart' ? 'fastboatDepartRedeemedAt' : 'fastboatReturnRedeemedAt';
    const staff = auth.currentUser?.displayName || auth.currentUser?.email || 'Pier Gate';
    const label = direction === 'depart' ? 'Fastboat Departure' : 'Fastboat Return';

    const historyEntry: BandActionHistoryEntry = {
      id: `bh_${Date.now()}`,
      timestamp: nowIso,
      bandDocId: verifiedGuest.bandDocId,
      bandBookingId: verifiedGuest.bandBookingId,
      bandSuffix: verifiedGuest.suffix,
      uid: verifiedGuest.uid,
      bookingId: verifiedGuest.bookingId,
      slotIndex: verifiedGuest.slotIndex,
      slotLabel: verifiedGuest.slotLabel,
      actionType: 'FASTBOAT_CHECKIN',
      title: `Redeemed: ${label}`,
      details: direction === 'depart' ? 'Bali -> Penida' : 'Penida -> Bali',
      pointsDelta: 0,
      balanceAfter: verifiedGuest.pointsBalance,
      staffName: staff,
    };

    const prevHistory = Array.isArray(verifiedGuest.wristband?.bandHistory)
      ? verifiedGuest.wristband.bandHistory
      : [];

    try {
      await setDoc(
        doc(db, 'rfid_wristbands', verifiedGuest.bandDocId),
        {
          uid: verifiedGuest.uid,
          bookingId: verifiedGuest.bookingId,
          bandBookingId: verifiedGuest.bandBookingId,
          bandSuffix: verifiedGuest.suffix,
          bandCode: verifiedGuest.bandCode,
          slotIndex: verifiedGuest.slotIndex,
          totalSlots: verifiedGuest.totalBands,
          slotLabel: verifiedGuest.slotLabel,
          status:
            verifiedGuest.wristband?.status && verifiedGuest.wristband.status !== 'returned'
              ? verifiedGuest.wristband.status
              : 'active',
          guestName: verifiedGuest.guestName,
          guestPhone: verifiedGuest.phone,
          tourTitle: verifiedGuest.tourTitle,
          lockerNumber: verifiedGuest.locker,
          pointsBalance: verifiedGuest.pointsBalance,
          entitlements: verifiedGuest.entitlements,
          [field]: 'redeemed',
          [timeField]: nowIso,
          bandHistory: [historyEntry, ...prevHistory].slice(0, 60),
          lastActionAt: nowIso,
          lastActionSummary: historyEntry.title,
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );

      await addDoc(collection(db, 'rfid_logs'), {
        bandDocId: verifiedGuest.bandDocId,
        bandBookingId: verifiedGuest.bandBookingId,
        bandSuffix: verifiedGuest.suffix,
        bandCode: verifiedGuest.bandCode,
        uid: verifiedGuest.uid,
        bookingId: verifiedGuest.bookingId,
        slotIndex: verifiedGuest.slotIndex,
        slotLabel: verifiedGuest.slotLabel,
        guestName: verifiedGuest.guestName,
        checkpoint:
          direction === 'depart'
            ? 'Boat Gate (Bali -> Penida)'
            : 'Boat Gate (Penida -> Bali)',
        actionType: 'GATE_ACCESS',
        entitlementName: `${label} (${verifiedGuest.bandCode})`,
        amountDelta: 0,
        balanceAfter: verifiedGuest.pointsBalance,
        result: 'APPROVED',
        timestamp: nowIso,
        dateKey: getNfcDateKey(nowIso),
        monthKey: getNfcMonthKey(nowIso),
        scannedBy: staff,
      });

      logSystemEvent({
        category: 'nfc',
        action: 'Fastboat Gate Check-In',
        summary: `${label} check-in for ${verifiedGuest.guestName} (${verifiedGuest.bandCode})`,
        targetCollection: 'rfid_wristbands',
        targetId: verifiedGuest.bandDocId,
        actorName: staff,
      });

      await recognizeBookingRevenueOnRedeem(
        verifiedGuest.booking || verifiedGuest.bookingId,
        {
          rfidUid: verifiedGuest.uid,
          redeemedBy: staff,
          redeemedAt: nowIso,
          redeemedItemName: label,
          bandDocId: verifiedGuest.bandDocId,
          bandBookingId: verifiedGuest.bandBookingId,
          bandSuffix: verifiedGuest.suffix,
          bandCode: verifiedGuest.bandCode,
          slotIndex: verifiedGuest.slotIndex,
          slotLabel: verifiedGuest.slotLabel,
          guestType:
            verifiedGuest.wristband?.guestType ||
            (verifiedGuest.suffix.toUpperCase().startsWith('C') ? 'Child' : 'Adult'),
        }
      );

      playNfcBeep('ok', soundEnabled);
      setFeedback({
        type: 'success',
        title: `Redeemed: ${label}`,
        message: `${verifiedGuest.bandCode} checked in and revenue added to Accounting.`,
      });
    } catch (err: any) {
      playNfcBeep('err', soundEnabled);
      setFeedback({
        type: 'error',
        title: 'Boat Check-In Failed',
        message: err?.message || 'Unable to update boarding status.',
      });
    } finally {
      setIsProcessingAction(null);
    }
  };

  // Add More Points to THIS Suffixed Band
  const handleTopUpPoints = async (ptsToAdd: number) => {
    if (!verifiedGuest || !verifiedGuest.bookingId || ptsToAdd <= 0 || verifiedGuest.isCancelled)
      return;

    setIsProcessingAction('topup');
    const newBal = verifiedGuest.pointsBalance + ptsToAdd;
    const nowIso = new Date().toISOString();
    const staff = auth.currentUser?.displayName || auth.currentUser?.email || 'Counter Staff';

    const historyEntry: BandActionHistoryEntry = {
      id: `bh_${Date.now()}`,
      timestamp: nowIso,
      bandDocId: verifiedGuest.bandDocId,
      bandBookingId: verifiedGuest.bandBookingId,
      bandSuffix: verifiedGuest.suffix,
      uid: verifiedGuest.uid,
      bookingId: verifiedGuest.bookingId,
      slotIndex: verifiedGuest.slotIndex,
      slotLabel: verifiedGuest.slotLabel,
      actionType: 'POINTS_TOPUP',
      title: `Added +${ptsToAdd} pts`,
      details: 'Band Reader Desk',
      pointsDelta: ptsToAdd,
      balanceAfter: newBal,
      staffName: staff,
    };

    const prevHistory = Array.isArray(verifiedGuest.wristband?.bandHistory)
      ? verifiedGuest.wristband.bandHistory
      : [];

    try {
      await setDoc(
        doc(db, 'rfid_wristbands', verifiedGuest.bandDocId),
        {
          uid: verifiedGuest.uid,
          bookingId: verifiedGuest.bookingId,
          bandBookingId: verifiedGuest.bandBookingId,
          bandSuffix: verifiedGuest.suffix,
          bandCode: verifiedGuest.bandCode,
          slotIndex: verifiedGuest.slotIndex,
          totalSlots: verifiedGuest.totalBands,
          slotLabel: verifiedGuest.slotLabel,
          status:
            verifiedGuest.wristband?.status && verifiedGuest.wristband.status !== 'returned'
              ? verifiedGuest.wristband.status
              : 'active',
          guestName: verifiedGuest.guestName,
          guestPhone: verifiedGuest.phone,
          tourTitle: verifiedGuest.tourTitle,
          lockerNumber: verifiedGuest.locker,
          entitlements: verifiedGuest.entitlements,
          pointsBalance: newBal,
          packagePoints: Math.max(Number(verifiedGuest.wristband?.packagePoints || 0), newBal),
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
        gtCode: verifiedGuest.gtCode || '',
        phone: verifiedGuest.phone || '',
        nfcCardId: verifiedGuest.uid,
        bandDocId: verifiedGuest.bandDocId,
        bandBookingId: verifiedGuest.bandBookingId,
        bandSuffix: verifiedGuest.suffix,
        bandCode: verifiedGuest.bandCode,
        bookingId: verifiedGuest.bookingId,
        slotIndex: verifiedGuest.slotIndex,
        slotLabel: verifiedGuest.slotLabel,
        guestName: verifiedGuest.guestName,
        merchant: 'Band Reader Desk',
        points: ptsToAdd,
        pointsAfter: newBal,
        gtRefNumber: verifiedGuest.bandCode,
        status: 'SUCCESSFUL',
        remarks: `Added +${ptsToAdd} pts (${verifiedGuest.bandCode})`,
        staffName: staff,
      });

      await addDoc(collection(db, 'rfid_logs'), {
        bandDocId: verifiedGuest.bandDocId,
        bandBookingId: verifiedGuest.bandBookingId,
        bandSuffix: verifiedGuest.suffix,
        bandCode: verifiedGuest.bandCode,
        uid: verifiedGuest.uid,
        customerId: verifiedGuest.customerId,
        bookingId: verifiedGuest.bookingId,
        slotIndex: verifiedGuest.slotIndex,
        slotLabel: verifiedGuest.slotLabel,
        guestName: verifiedGuest.guestName,
        checkpoint: 'Band Reader Desk',
        actionType: 'POINTS_TOPUP',
        entitlementName: `Added +${ptsToAdd} pts (${verifiedGuest.bandCode})`,
        amountDelta: ptsToAdd,
        balanceAfter: newBal,
        result: 'APPROVED',
        timestamp: nowIso,
        dateKey: getNfcDateKey(nowIso),
        monthKey: getNfcMonthKey(nowIso),
        scannedBy: staff,
      });

      logSystemEvent({
        category: 'nfc',
        action: 'NFC Points Top-Up',
        summary: `Added +${ptsToAdd} pts on ${verifiedGuest.bandCode} (${verifiedGuest.guestName}) -> Bal ${newBal}`,
        targetCollection: 'rfid_wristbands',
        targetId: verifiedGuest.bandDocId,
        actorName: staff,
      });

      await recordNfcLedgerEvent({
        id: `topup_${verifiedGuest.bandBookingId}_${Date.now()}`,
        bookingId: verifiedGuest.bookingId,
        bandCode: verifiedGuest.bandCode,
        guestName: verifiedGuest.guestName,
        kind: 'topup',
        amountIDR: ptsToAdd * POINT_VALUE_IDR,
        description: `Band Points Top-Up (+${ptsToAdd} pts) — ${verifiedGuest.bandCode} (${verifiedGuest.guestName})`,
      });

      playNfcBeep('ok', soundEnabled);
      setFeedback({
        type: 'success',
        title: `Added +${ptsToAdd} Points`,
        message: `${verifiedGuest.bandCode} balance is now ${newBal.toLocaleString()} pts.`,
      });
    } catch (err: any) {
      playNfcBeep('err', soundEnabled);
      setFeedback({
        type: 'error',
        title: 'Add Points Failed',
        message: err?.message || 'Could not update points.',
      });
    } finally {
      setIsProcessingAction(null);
    }
  };

  // Book More Tour/Product using Band Points (deducts points & logs revenue; triggers Mid-Trip Refill on shortfall)
  const handlePurchaseWithPoints = async (
    item: NfcCatalogProduct,
    overrideBalance?: number
  ) => {
    if (!verifiedGuest || !verifiedGuest.bookingId || verifiedGuest.isCancelled) return;
    const effectiveBalance =
      typeof overrideBalance === 'number' ? overrideBalance : verifiedGuest.pointsBalance;
    if (effectiveBalance < item.pointsCost) {
      const shortfall = item.pointsCost - effectiveBalance;
      playNfcBeep('err', soundEnabled);
      setRefillModalState({
        open: true,
        shortfallPoints: shortfall,
        pendingItem: item,
      });
      setFeedback({
        type: 'warning',
        title: `Short by ${shortfall.toLocaleString()} Coins`,
        message: `${item.name} requires ${item.pointsCost.toLocaleString()} coins. Opened Mid-Trip Band Refill so you can top up and complete the order.`,
      });
      return;
    }

    setIsProcessingAction(`buy-${item.id}`);
    const newBal = effectiveBalance - item.pointsCost;
    const nowIso = new Date().toISOString();
    const staff = auth.currentUser?.displayName || auth.currentUser?.email || 'Counter Staff';

    const purchaseRecord: BandPurchaseRecord = {
      id: `pur_${Date.now()}`,
      itemId: item.itemId || item.id,
      name: item.name,
      category: item.category,
      pointsCost: item.pointsCost,
      priceIdr: item.priceIdr,
      purchasedAt: nowIso,
      staffName: staff,
    };

    const entCategoryMap: Record<NfcCatalogProduct['category'], RfidEntitlementItem['category']> = {
      Activity: 'Activity',
      Meal: 'Meal',
      Rental: 'Add-On',
      Merchandise: 'Extra',
      Tour: 'Activity',
      'Add-On': 'Add-On',
    };

    const newEntitlement: RfidEntitlementItem = {
      id: `band-pur-${Date.now()}`,
      name: item.name,
      category: entCategoryMap[item.category] || 'Extra',
      quantity: 1,
      active: true,
      status: 'active',
    };

    const historyEntry: BandActionHistoryEntry = {
      id: `bh_${Date.now()}`,
      timestamp: nowIso,
      bandDocId: verifiedGuest.bandDocId,
      bandBookingId: verifiedGuest.bandBookingId,
      bandSuffix: verifiedGuest.suffix,
      uid: verifiedGuest.uid,
      bookingId: verifiedGuest.bookingId,
      slotIndex: verifiedGuest.slotIndex,
      slotLabel: verifiedGuest.slotLabel,
      actionType: 'POINTS_PURCHASE',
      title: `Booked w/ Points: ${item.name}`,
      details: `${item.category}${item.priceIdr > 0 ? ` · ${formatPrice(item.priceIdr)}` : ''}`,
      pointsDelta: -item.pointsCost,
      balanceAfter: newBal,
      staffName: staff,
    };

    const prevPurchases = Array.isArray(verifiedGuest.wristband?.purchases)
      ? verifiedGuest.wristband.purchases
      : [];
    const prevHistory = Array.isArray(verifiedGuest.wristband?.bandHistory)
      ? verifiedGuest.wristband.bandHistory
      : [];

    const nextEntitlements =
      item.category === 'Tour' || item.category === 'Activity' || item.category === 'Meal'
        ? [...verifiedGuest.entitlements, newEntitlement]
        : verifiedGuest.entitlements;

    try {
      if (isOnline) {
        await setDoc(
          doc(db, 'rfid_wristbands', verifiedGuest.bandDocId),
          {
            uid: verifiedGuest.uid,
            bookingId: verifiedGuest.bookingId,
            bandBookingId: verifiedGuest.bandBookingId,
            bandSuffix: verifiedGuest.suffix,
            bandCode: verifiedGuest.bandCode,
            slotIndex: verifiedGuest.slotIndex,
            totalSlots: verifiedGuest.totalBands,
            slotLabel: verifiedGuest.slotLabel,
            status:
              verifiedGuest.wristband?.status && verifiedGuest.wristband.status !== 'returned'
                ? verifiedGuest.wristband.status
                : 'active',
            guestName: verifiedGuest.guestName,
            guestPhone: verifiedGuest.phone,
            tourTitle: verifiedGuest.tourTitle,
            lockerNumber: verifiedGuest.locker,
            entitlements: nextEntitlements,
            pointsBalance: newBal,
            purchases: [purchaseRecord, ...prevPurchases].slice(0, 60),
            bandHistory: [historyEntry, ...prevHistory].slice(0, 60),
            lastActionAt: nowIso,
            lastActionSummary: `${historyEntry.title} (-${item.pointsCost} pts)`,
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );

        await addDoc(collection(db, 'nfc_transactions'), {
          dateTime: nowIso,
          dateKey: getNfcDateKey(nowIso),
          monthKey: getNfcMonthKey(nowIso),
          category: 'DEDUCT',
          gtCode: verifiedGuest.gtCode || '',
          phone: verifiedGuest.phone || '',
          nfcCardId: verifiedGuest.uid,
          bandDocId: verifiedGuest.bandDocId,
          bandBookingId: verifiedGuest.bandBookingId,
          bandSuffix: verifiedGuest.suffix,
          bandCode: verifiedGuest.bandCode,
          bookingId: verifiedGuest.bookingId,
          slotIndex: verifiedGuest.slotIndex,
          slotLabel: verifiedGuest.slotLabel,
          guestName: verifiedGuest.guestName,
          merchant: 'Band Reader Purchase',
          points: -item.pointsCost,
          pointsAfter: newBal,
          gtRefNumber: verifiedGuest.bandCode,
          status: 'SUCCESSFUL',
          remarks: `Booked: ${item.name} (${verifiedGuest.bandCode})`,
          staffName: staff,
        });

        await addDoc(collection(db, 'rfid_logs'), {
          bandDocId: verifiedGuest.bandDocId,
          bandBookingId: verifiedGuest.bandBookingId,
          bandSuffix: verifiedGuest.suffix,
          bandCode: verifiedGuest.bandCode,
          uid: verifiedGuest.uid,
          customerId: verifiedGuest.customerId,
          bookingId: verifiedGuest.bookingId,
          slotIndex: verifiedGuest.slotIndex,
          slotLabel: verifiedGuest.slotLabel,
          guestName: verifiedGuest.guestName,
          checkpoint: 'Band Reader Purchase',
          actionType: 'POINTS_PURCHASE',
          entitlementName: `${item.name} (-${item.pointsCost} pts)`,
          amountDelta: -item.pointsCost,
          balanceAfter: newBal,
          result: 'APPROVED',
          timestamp: nowIso,
          dateKey: getNfcDateKey(nowIso),
          monthKey: getNfcMonthKey(nowIso),
          scannedBy: staff,
        });

        logSystemEvent({
          category: 'nfc',
          action: 'NFC Points Purchase',
          summary: `Booked "${item.name}" (-${item.pointsCost} pts) on ${verifiedGuest.bandCode} (${verifiedGuest.guestName})`,
          targetCollection: 'rfid_wristbands',
          targetId: verifiedGuest.bandDocId,
          actorName: staff,
        });

        const saleIdr = item.priceIdr > 0 ? item.priceIdr : item.pointsCost * POINT_VALUE_IDR;
        await recordNfcLedgerEvent({
          id: `purchase_${verifiedGuest.bandBookingId}_${Date.now()}`,
          bookingId: verifiedGuest.bookingId,
          bandCode: verifiedGuest.bandCode,
          guestName: verifiedGuest.guestName,
          kind: 'purchase_revenue',
          amountIDR: saleIdr,
          description: `Band Purchase: ${item.name} (-${item.pointsCost} pts) — ${verifiedGuest.bandCode}`,
        });
      } else {
        appendOfflineNfcQueue({
          id: `q_${Date.now()}`,
          createdAt: nowIso,
          action: 'purchase_points',
          bookingId: verifiedGuest.bookingId,
          uid: verifiedGuest.uid,
          payload: {
            bandDocId: verifiedGuest.bandDocId,
            bandBookingId: verifiedGuest.bandBookingId,
            bandSuffix: verifiedGuest.suffix,
            bandCode: verifiedGuest.bandCode,
            slotIndex: verifiedGuest.slotIndex,
            slotLabel: verifiedGuest.slotLabel,
            itemName: item.name,
            pointsCost: item.pointsCost,
            newBalance: newBal,
            gtCode: verifiedGuest.gtCode,
            phone: verifiedGuest.phone,
            guestName: verifiedGuest.guestName,
            staffName: staff,
            summary: `Offline Purchase: ${item.name} (-${item.pointsCost} pts)`,
          },
        });
      }

      playNfcBeep('ok', soundEnabled);
      setFeedback({
        type: 'success',
        title: `Booked: ${item.name}`,
        message: `Used ${item.pointsCost} pts from ${verifiedGuest.bandCode}. Remaining: ${newBal.toLocaleString()} pts.`,
      });
    } catch (err: any) {
      playNfcBeep('err', soundEnabled);
      setFeedback({
        type: 'error',
        title: 'Purchase Failed',
        message: err?.message || 'Unable to process purchase.',
      });
    } finally {
      setIsProcessingAction(null);
    }
  };

  // Option to Book More Tour / Product directly onto the band/booking (cash or card at desk)
  const handleAddExtraToBand = async (item: NfcCatalogProduct) => {
    if (!verifiedGuest || !verifiedGuest.bookingId || verifiedGuest.isCancelled) return;

    setIsProcessingAction(`add-${item.id}`);
    const nowIso = new Date().toISOString();
    const staff = auth.currentUser?.displayName || auth.currentUser?.email || 'Counter Staff';

    const categoryMap: Record<NfcCatalogProduct['category'], BookedLineItem['category']> = {
      Activity: 'activity',
      Meal: 'meal',
      Rental: 'rental',
      Merchandise: 'merchandise',
      Tour: 'tour',
      'Add-On': 'activity',
    };
    const entCategoryMap: Record<NfcCatalogProduct['category'], RfidEntitlementItem['category']> = {
      Activity: 'Activity',
      Meal: 'Meal',
      Rental: 'Add-On',
      Merchandise: 'Extra',
      Tour: 'Activity',
      'Add-On': 'Add-On',
    };

    const newBookedItem: BookedLineItem = {
      id: `nfc-add-${Date.now()}`,
      itemId: item.itemId || item.id,
      category: categoryMap[item.category] || 'activity',
      title: item.name,
      quantity: 1,
      unitPrice: item.priceIdr,
      subtotal: item.priceIdr,
      date: verifiedGuest.date,
    };

    const newEntitlement: RfidEntitlementItem = {
      id: `band-extra-${Date.now()}`,
      name: item.name,
      category: entCategoryMap[item.category] || 'Extra',
      quantity: 1,
      active: true,
      status: 'active',
    };

    const prevBandItems: BookedLineItem[] = Array.isArray(verifiedGuest.wristband?.bookedItems)
      ? [...verifiedGuest.wristband.bookedItems]
      : [];
    const nextEntitlements = [...verifiedGuest.entitlements, newEntitlement];
    const prevHistory = Array.isArray(verifiedGuest.wristband?.bandHistory)
      ? verifiedGuest.wristband.bandHistory
      : [];

    const historyEntry: BandActionHistoryEntry = {
      id: `bh_${Date.now()}`,
      timestamp: nowIso,
      bandDocId: verifiedGuest.bandDocId,
      bandBookingId: verifiedGuest.bandBookingId,
      bandSuffix: verifiedGuest.suffix,
      uid: verifiedGuest.uid,
      bookingId: verifiedGuest.bookingId,
      slotIndex: verifiedGuest.slotIndex,
      slotLabel: verifiedGuest.slotLabel,
      actionType: 'PRODUCT_ADDED',
      title: `Booked Extra: ${item.name}`,
      details: item.priceIdr > 0 ? formatPrice(item.priceIdr) : item.category,
      pointsDelta: 0,
      balanceAfter: verifiedGuest.pointsBalance,
      staffName: staff,
    };

    try {
      await setDoc(
        doc(db, 'rfid_wristbands', verifiedGuest.bandDocId),
        {
          uid: verifiedGuest.uid,
          bookingId: verifiedGuest.bookingId,
          bandBookingId: verifiedGuest.bandBookingId,
          bandSuffix: verifiedGuest.suffix,
          bandCode: verifiedGuest.bandCode,
          slotIndex: verifiedGuest.slotIndex,
          totalSlots: verifiedGuest.totalBands,
          slotLabel: verifiedGuest.slotLabel,
          status:
            verifiedGuest.wristband?.status && verifiedGuest.wristband.status !== 'returned'
              ? verifiedGuest.wristband.status
              : 'active',
          guestName: verifiedGuest.guestName,
          guestPhone: verifiedGuest.phone,
          tourTitle: verifiedGuest.tourTitle,
          lockerNumber: verifiedGuest.locker,
          bookedItems: [...prevBandItems, newBookedItem],
          entitlements: nextEntitlements,
          bandHistory: [historyEntry, ...prevHistory].slice(0, 60),
          lastActionAt: nowIso,
          lastActionSummary: historyEntry.title,
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );

      await addDoc(collection(db, 'rfid_logs'), {
        bandDocId: verifiedGuest.bandDocId,
        bandBookingId: verifiedGuest.bandBookingId,
        bandSuffix: verifiedGuest.suffix,
        bandCode: verifiedGuest.bandCode,
        uid: verifiedGuest.uid,
        customerId: verifiedGuest.customerId,
        bookingId: verifiedGuest.bookingId,
        slotIndex: verifiedGuest.slotIndex,
        slotLabel: verifiedGuest.slotLabel,
        guestName: verifiedGuest.guestName,
        checkpoint: 'Band Reader Add-On',
        actionType: 'PRODUCT_ADDED',
        entitlementName: `${item.name} (${verifiedGuest.bandCode})`,
        amountDelta: 0,
        balanceAfter: verifiedGuest.pointsBalance,
        result: 'SUCCESS',
        timestamp: nowIso,
        dateKey: getNfcDateKey(nowIso),
        monthKey: getNfcMonthKey(nowIso),
        scannedBy: staff,
      });

      logSystemEvent({
        category: 'nfc',
        action: 'NFC Extra Booked',
        summary: `Booked extra "${item.name}" on ${verifiedGuest.bandCode} (${verifiedGuest.guestName})`,
        targetCollection: 'rfid_wristbands',
        targetId: verifiedGuest.bandDocId,
        actorName: staff,
      });

      try {
        const bRef = doc(db, 'bookings', verifiedGuest.bookingId);
        const bSnap = await getDoc(bRef);
        if (bSnap.exists()) {
          const bData = bSnap.data() as any;
          const existingBookingItems = Array.isArray(bData?.bookedItems)
            ? [...bData.bookedItems]
            : [];
          const nextItems = [
            ...existingBookingItems,
            { ...newBookedItem, subtitle: `${verifiedGuest.bandCode} (${verifiedGuest.slotLabel})` },
          ];
          const nextTotalAmount = Number(bData?.totalAmount || 0) + item.priceIdr;
          const hasReferringAgent = Boolean(bData?.agentId || bData?.agentName) && !bData?.isWalkIn;
          let commissionPatch: Record<string, any> = {};

          if (hasReferringAgent) {
            const commType = bData?.commissionType || 'percentage';
            const commPct = Number(bData?.agentCommissionPercent || 0);
            const fixedPerProd = Number(bData?.commissionFixedPerProductIDR || 0);
            let nextCommAmt = Number(bData?.agentCommissionAmount || 0);
            if (commType === 'fixed_per_product' && fixedPerProd > 0) {
              nextCommAmt = Math.min(nextTotalAmount, nextCommAmt + fixedPerProd);
            } else if (commPct > 0) {
              nextCommAmt = Number(((nextTotalAmount * commPct) / 100).toFixed(2));
            }
            const nextEffectivePct =
              nextTotalAmount > 0 ? Number(((nextCommAmt / nextTotalAmount) * 100).toFixed(2)) : commPct;
            const nextNetAmt = Math.max(0, Number((nextTotalAmount - nextCommAmt).toFixed(2)));
            commissionPatch = {
              agentReferralLocked: true,
              agentCommissionAmount: nextCommAmt,
              agentCommissionPercent: commType === 'percentage' ? commPct : nextEffectivePct,
              netAmount: nextNetAmt,
              merchantFee: nextCommAmt,
              supplierEarnings: nextNetAmt,
            };
          }

          await updateDoc(bRef, {
            bookedItems: nextItems,
            totalAmount: nextTotalAmount,
            ...commissionPatch,
            updatedAt: serverTimestamp(),
          });
        }
      } catch {
        // ignore if virtual POS booking
      }

      if (verifiedGuest.isRevenueRecognized) {
        await recognizeBookingRevenueOnRedeem(verifiedGuest.bookingId, {
          rfidUid: verifiedGuest.uid,
          redeemedBy: staff,
          redeemedAt: nowIso,
          redeemedItemName: item.name,
          bandDocId: verifiedGuest.bandDocId,
          bandBookingId: verifiedGuest.bandBookingId,
          bandSuffix: verifiedGuest.suffix,
          bandCode: verifiedGuest.bandCode,
          slotIndex: verifiedGuest.slotIndex,
          slotLabel: verifiedGuest.slotLabel,
          guestType:
            verifiedGuest.wristband?.guestType ||
            (verifiedGuest.suffix.toUpperCase().startsWith('C') ? 'Child' : 'Adult'),
        });
      }

      playNfcBeep('ok', soundEnabled);
      setFeedback({
        type: 'success',
        title: `Added to ${verifiedGuest.bandCode}: ${item.name}`,
        message: 'Ready to redeem in the Tour / Activity list above.',
      });
    } catch (err: any) {
      playNfcBeep('err', soundEnabled);
      setFeedback({
        type: 'error',
        title: 'Could Not Add Item',
        message: err?.message || 'Unable to book extra item.',
      });
    } finally {
      setIsProcessingAction(null);
    }
  };

  // Withdrawal Point Balance
  const handleWithdrawPoints = async () => {
    if (!verifiedGuest || !verifiedGuest.bookingId || verifiedGuest.isCancelled) return;
    const amt = Math.round(withdrawPointsInput);
    if (amt <= 0 || amt > verifiedGuest.pointsBalance) {
      setFeedback({
        type: 'warning',
        title: 'Invalid Withdrawal Amount',
        message: `Enter an amount between 1 and ${verifiedGuest.pointsBalance.toLocaleString()} pts.`,
      });
      return;
    }

    setIsProcessingAction('withdraw');
    const newBal = verifiedGuest.pointsBalance - amt;
    const payoutIdr = amt * POINT_VALUE_IDR;
    const nowIso = new Date().toISOString();
    const staff = auth.currentUser?.displayName || auth.currentUser?.email || 'Counter Staff';

    const historyEntry: BandActionHistoryEntry = {
      id: `bh_${Date.now()}`,
      timestamp: nowIso,
      bandDocId: verifiedGuest.bandDocId,
      bandBookingId: verifiedGuest.bandBookingId,
      bandSuffix: verifiedGuest.suffix,
      uid: verifiedGuest.uid,
      bookingId: verifiedGuest.bookingId,
      slotIndex: verifiedGuest.slotIndex,
      slotLabel: verifiedGuest.slotLabel,
      actionType: 'POINTS_WITHDRAWAL',
      title: `Withdrawal: -${amt.toLocaleString()} pts (${formatPrice(payoutIdr)})`,
      details: 'Cash / Desk Balance Withdrawal',
      pointsDelta: -amt,
      balanceAfter: newBal,
      staffName: staff,
    };

    const prevHistory = Array.isArray(verifiedGuest.wristband?.bandHistory)
      ? verifiedGuest.wristband.bandHistory
      : [];

    try {
      await setDoc(
        doc(db, 'rfid_wristbands', verifiedGuest.bandDocId),
        {
          uid: verifiedGuest.uid,
          bookingId: verifiedGuest.bookingId,
          bandBookingId: verifiedGuest.bandBookingId,
          bandSuffix: verifiedGuest.suffix,
          bandCode: verifiedGuest.bandCode,
          slotIndex: verifiedGuest.slotIndex,
          totalSlots: verifiedGuest.totalBands,
          slotLabel: verifiedGuest.slotLabel,
          status:
            verifiedGuest.wristband?.status && verifiedGuest.wristband.status !== 'returned'
              ? verifiedGuest.wristband.status
              : 'active',
          guestName: verifiedGuest.guestName,
          guestPhone: verifiedGuest.phone,
          tourTitle: verifiedGuest.tourTitle,
          lockerNumber: verifiedGuest.locker,
          entitlements: verifiedGuest.entitlements,
          pointsBalance: newBal,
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
        category: 'WITHDRAWAL',
        gtCode: verifiedGuest.gtCode || '',
        phone: verifiedGuest.phone || '',
        nfcCardId: verifiedGuest.uid,
        bandDocId: verifiedGuest.bandDocId,
        bandBookingId: verifiedGuest.bandBookingId,
        bandSuffix: verifiedGuest.suffix,
        bandCode: verifiedGuest.bandCode,
        bookingId: verifiedGuest.bookingId,
        slotIndex: verifiedGuest.slotIndex,
        slotLabel: verifiedGuest.slotLabel,
        guestName: verifiedGuest.guestName,
        merchant: 'Band Point Withdrawal',
        points: -amt,
        pointsAfter: newBal,
        gtRefNumber: verifiedGuest.bandCode,
        status: 'SUCCESSFUL',
        remarks: `Withdrawn ${amt} pts (${formatPrice(payoutIdr)}) from ${verifiedGuest.bandCode}`,
        staffName: staff,
      });

      await addDoc(collection(db, 'rfid_logs'), {
        bandDocId: verifiedGuest.bandDocId,
        bandBookingId: verifiedGuest.bandBookingId,
        bandSuffix: verifiedGuest.suffix,
        bandCode: verifiedGuest.bandCode,
        uid: verifiedGuest.uid,
        customerId: verifiedGuest.customerId,
        bookingId: verifiedGuest.bookingId,
        slotIndex: verifiedGuest.slotIndex,
        slotLabel: verifiedGuest.slotLabel,
        guestName: verifiedGuest.guestName,
        checkpoint: 'Band Balance Withdrawal',
        actionType: 'POINTS_WITHDRAWAL',
        entitlementName: `Withdrawn -${amt} pts (${formatPrice(payoutIdr)})`,
        amountDelta: -amt,
        balanceAfter: newBal,
        result: 'APPROVED',
        timestamp: nowIso,
        dateKey: getNfcDateKey(nowIso),
        monthKey: getNfcMonthKey(nowIso),
        scannedBy: staff,
      });

      logSystemEvent({
        category: 'nfc',
        action: 'NFC Points Withdrawal',
        summary: `Withdrawn -${amt} pts (${formatPrice(payoutIdr)}) from ${verifiedGuest.bandCode} (${verifiedGuest.guestName})`,
        targetCollection: 'rfid_wristbands',
        targetId: verifiedGuest.bandDocId,
        actorName: staff,
      });

      await recordNfcLedgerEvent({
        id: `withdraw_${verifiedGuest.bandBookingId}_${Date.now()}`,
        bookingId: verifiedGuest.bookingId,
        bandCode: verifiedGuest.bandCode,
        guestName: verifiedGuest.guestName,
        kind: 'withdrawal',
        amountIDR: payoutIdr,
        description: `Band Points Withdrawal (-${amt} pts / ${formatPrice(payoutIdr)}) — ${verifiedGuest.bandCode} (${verifiedGuest.guestName})`,
      });

      playNfcBeep('ok', soundEnabled);
      setWithdrawPointsInput(0);
      setConfirmingWithdraw(false);
      setFeedback({
        type: 'success',
        title: `Withdrawn ${amt.toLocaleString()} pts (${formatPrice(payoutIdr)})`,
        message: `${verifiedGuest.bandCode} remaining balance: ${newBal.toLocaleString()} pts.`,
      });
    } catch (err: any) {
      playNfcBeep('err', soundEnabled);
      setFeedback({
        type: 'error',
        title: 'Withdrawal Failed',
        message: err?.message || 'Unable to process point balance withdrawal.',
      });
    } finally {
      setIsProcessingAction(null);
    }
  };

  // Save Custom Menu Item to Firestore
  const handleAddCustomMenuItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newMenuForm.name.trim()) return;

    const existingItems = customMenuProducts.map((p) => ({
      id: p.id,
      name: p.name,
      category: p.category,
      onlinePriceIdr: p.priceIdr,
      points: p.pointsCost,
    }));

    const newItem = {
      id: `menu-${Date.now()}`,
      name: newMenuForm.name.trim(),
      category: newMenuForm.category,
      onlinePriceIdr: Math.max(0, Number(newMenuForm.priceIdr) || 0),
      points: Math.max(1, Number(newMenuForm.points) || 50),
    };

    try {
      await setDoc(
        doc(db, 'settings', 'caspla_band_menu'),
        { items: [newItem, ...existingItems], updatedAt: serverTimestamp() },
        { merge: true }
      );
      setNewMenuForm({ name: '', category: 'Activity', priceIdr: 0, points: 50 });
      setShowAddMenuForm(false);
      setFeedback({
        type: 'success',
        title: 'Menu Item Saved',
        message: `"${newItem.name}" added to Firestore menu.`,
      });
    } catch (err: any) {
      setFeedback({
        type: 'error',
        title: 'Save Failed',
        message: err?.message || 'Admin permission required to edit menu.',
      });
    }
  };

  const handleDeleteCustomMenuItem = async (id: string) => {
    const remaining = customMenuProducts
      .filter((p) => p.id !== id)
      .map((p) => ({
        id: p.id,
        name: p.name,
        category: p.category,
        onlinePriceIdr: p.priceIdr,
        points: p.pointsCost,
      }));
    try {
      await setDoc(
        doc(db, 'settings', 'caspla_band_menu'),
        { items: remaining, updatedAt: serverTimestamp() },
        { merge: true }
      );
    } catch {
      // ignore if unauthorized
    }
  };

  // Camera QR Scanner
  const openCameraQrScanner = async () => {
    setShowQrModal(true);
    setQrScanError(null);
    if (!capabilities.supportsCameraQr) {
      setQrScanError('Camera access is not available on this device.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment' },
      });
      cameraStreamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      if ('BarcodeDetector' in window) {
        const Detector = (window as any).BarcodeDetector;
        const detector = new Detector({ formats: ['qr_code', 'code_128'] });
        let cancelled = false;
        const tick = async () => {
          if (cancelled || !videoRef.current || !cameraStreamRef.current) return;
          try {
            const barcodes = await detector.detect(videoRef.current);
            if (barcodes.length > 0 && barcodes[0].rawValue) {
              cancelled = true;
              closeCameraQrScanner();
              processIdentifier(barcodes[0].rawValue, 'qr_camera');
              return;
            }
          } catch {
            // frame skip
          }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      } else {
        setQrScanError('Live camera ready. On iPhone Safari, point your Camera app at the QR code.');
      }
    } catch (err: any) {
      setQrScanError(err?.message || 'Camera permission denied.');
    }
  };

  const closeCameraQrScanner = () => {
    if (cameraStreamRef.current) {
      cameraStreamRef.current.getTracks().forEach((t) => t.stop());
      cameraStreamRef.current = null;
    }
    setShowQrModal(false);
  };

  const filteredCatalog = useMemo(() => {
    const q = storeSearch.trim().toLowerCase();
    return liveCatalog.filter((item) => {
      const catOk = storeCategory === 'ALL' || item.category === storeCategory;
      const qOk = !q || item.name.toLowerCase().includes(q) || item.category.toLowerCase().includes(q);
      return catOk && qOk;
    });
  }, [liveCatalog, storeSearch, storeCategory]);

  const activeIssuedBands = useMemo(
    () => wristbands.filter((w) => w.status !== 'returned'),
    [wristbands]
  );

  const pendingRedeemCount = useMemo(() => {
    if (!verifiedGuest) return 0;
    const boatPending =
      (verifiedGuest.fastboatDepartStatus !== 'redeemed' ? 1 : 0) +
      (verifiedGuest.fastboatReturnStatus !== 'redeemed' ? 1 : 0);
    const itemsPending = verifiedGuest.entitlements.filter((e) => e.active).length;
    return boatPending + itemsPending;
  }, [verifiedGuest]);

  return (
    <div className="max-w-xl mx-auto space-y-4 tabular-nums">
      {/* Inline Feedback Banner */}
      {feedback && (
        <div
          className={cn(
            'rounded-[20px] border p-3.5 flex items-start justify-between gap-3 text-xs',
            feedback.type === 'success' && 'bg-emerald-50 border-emerald-200 text-emerald-950',
            feedback.type === 'error' && 'bg-rose-50 border-rose-200 text-rose-950',
            feedback.type === 'warning' && 'bg-amber-50 border-amber-200 text-amber-950',
            feedback.type === 'info' && 'bg-white border-slate-200/80 text-slate-900 shadow-2xs'
          )}
        >
          <div className="flex items-start gap-2.5 min-w-0 flex-1">
            {feedback.type === 'success' && <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0 mt-0.5" />}
            {feedback.type === 'error' && <XCircle className="h-4 w-4 text-rose-600 shrink-0 mt-0.5" />}
            {feedback.type === 'warning' && <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />}
            {feedback.type === 'info' && <Radio className="h-4 w-4 text-primary shrink-0 mt-0.5" />}
            <div>
              <p className="font-bold">{feedback.title}</p>
              <p className="opacity-85 mt-0.5">{feedback.message}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="h-7 w-7 rounded-full hover:bg-black/5 flex items-center justify-center cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* ==================== 1. NO BAND OPEN: DISTRACTION-FREE SCAN SCREEN ==================== */}
      {!verifiedGuest ? (
        <>
          <section className="bg-white rounded-[24px] border border-slate-200/70 p-5 space-y-4 shadow-2xs">
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-0.5">
                <h2 className="text-base font-bold text-slate-900">Scan Wristband</h2>
                <p className="text-xs text-slate-500">
                  Tap a guest wristband, scan QR, or type a Band ID to begin.
                </p>
              </div>
              {onOpenScanActivity && (
                <button
                  type="button"
                  onClick={onOpenScanActivity}
                  className="shrink-0 px-3 py-1.5 rounded-full bg-[#F4F5F7] hover:bg-slate-200/70 text-slate-700 text-[11px] font-semibold cursor-pointer transition-colors"
                >
                  Day / Month Scans
                </button>
              )}
            </div>

            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={handleStartWebNfcScan}
                className={cn(
                  'flex-1 rounded-full py-3 px-4 text-xs font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer',
                  isScanning
                    ? 'bg-emerald-600 text-white'
                    : 'bg-primary hover:bg-primary-hover text-white'
                )}
              >
                <Radio className="h-4 w-4" />
                <span>{isScanning ? 'Hold Band to Phone...' : 'Tap Wristband'}</span>
              </button>

              <button
                type="button"
                onClick={openCameraQrScanner}
                className="rounded-full py-3 px-4 bg-[#F4F5F7] hover:bg-slate-200/70 text-slate-800 text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer shrink-0"
              >
                <Camera className="h-4 w-4" />
                <span>QR</span>
              </button>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!manualInput.trim()) return;
                processIdentifier(manualInput, 'usb_hid');
                setManualInput('');
              }}
              className="flex gap-2"
            >
              <div className="relative flex-1">
                <Search className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={manualInput}
                  onChange={(e) => setManualInput(e.target.value)}
                  placeholder="Band ID or guest name..."
                  className="w-full bg-[#F4F5F7] rounded-full pl-10 pr-3.5 py-2.5 text-xs text-slate-900 outline-none focus:ring-2 focus:ring-primary/20"
                />
              </div>
              <button
                type="submit"
                className="px-4 py-2.5 rounded-full bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer shrink-0"
              >
                Open
              </button>
            </form>

            {activeIssuedBands.length > 0 && (
              <div>
                <select
                  value=""
                  onChange={(e) => {
                    if (e.target.value) processIdentifier(e.target.value, 'manual');
                  }}
                  className="w-full bg-[#F4F5F7] rounded-[16px] px-3.5 py-2.5 text-xs font-medium text-slate-700 outline-none focus:ring-2 focus:ring-primary/20"
                >
                  <option value="">Active Bands ({activeIssuedBands.length})...</option>
                  {activeIssuedBands.slice(0, 40).map((w) => (
                    <option key={w.id} value={w.bandBookingId || w.uid}>
                      {w.bandCode || `#${w.bookingId.slice(-6).toUpperCase()}`} · {w.guestName} (
                      {Number(w.pointsBalance || 0)} pts)
                    </option>
                  ))}
                </select>
              </div>
            )}
          </section>

          {activeScan ? (
            <section className="bg-white rounded-[24px] border border-slate-200/70 p-5 space-y-3 shadow-2xs">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <span className="px-2.5 py-1 rounded-full bg-amber-100 text-amber-800 text-xs font-semibold">
                    Unpaired Wristband
                  </span>
                  <h3 className="text-base font-bold font-mono text-slate-900 mt-2">
                    {activeScan.uid}
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Not paired with any active booking yet.
                  </p>
                </div>
                {onNavigateToWrite && (
                  <button
                    type="button"
                    onClick={() => onNavigateToWrite(undefined, activeScan.uid)}
                    className="px-4 py-2 rounded-full bg-primary hover:bg-primary-hover text-white text-xs font-semibold cursor-pointer"
                  >
                    Pair in Writer
                  </button>
                )}
              </div>
            </section>
          ) : (
            bookings.filter((b) => b.status !== 'cancelled').length > 0 && (
              <section className="bg-white rounded-[24px] border border-slate-200/70 p-4 sm:p-5 space-y-3 shadow-2xs">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-bold text-slate-900">Recent Guests</h3>
                  <span className="text-xs text-slate-400">Tap to open</span>
                </div>
                <div className="space-y-2">
                  {bookings
                    .filter((b) => b.status !== 'cancelled')
                    .slice(0, 6)
                    .map((b) => {
                      const sum = getBookingNfcSummary(b, wristbands);
                      return (
                        <button
                          key={b.id}
                          type="button"
                          onClick={() => selectBookingForScan(b, 1)}
                          className="w-full p-3.5 rounded-[18px] bg-[#F4F5F7] hover:bg-slate-200/70 flex items-center justify-between gap-3 text-left cursor-pointer transition-colors"
                        >
                          <div className="min-w-0">
                            <p className="text-xs font-bold text-slate-900 truncate">
                              {b.customerData.fullName}
                            </p>
                            <p className="text-[11px] text-slate-500 truncate mt-0.5">
                              {b.tourTitle} · {sum.written}/{sum.required} paired
                            </p>
                          </div>
                          <span className="font-mono text-[11px] font-semibold text-primary shrink-0">
                            #{b.id.slice(-6).toUpperCase()}
                          </span>
                        </button>
                      );
                    })}
                </div>
              </section>
            )
          )}
        </>
      ) : (
        /* ==================== 2. GUEST BAND OPEN: CALM TABBED WORKSPACE ==================== */
        <div className="space-y-4">
          {/* Quiet Top Bar */}
          <div className="flex items-center justify-between gap-2 px-1">
            <button
              type="button"
              onClick={() => {
                setActiveScan(null);
                setFeedback(null);
                setConfirmingWithdraw(false);
                setReaderTab('redeem');
              }}
              className="rounded-full bg-white border border-slate-200/80 px-3.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              ← Switch Band
            </button>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleStartWebNfcScan}
                className={cn(
                  'rounded-full px-3.5 py-1.5 text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors',
                  isScanning
                    ? 'bg-emerald-600 text-white'
                    : 'bg-white border border-slate-200/80 text-slate-700 hover:bg-slate-50'
                )}
              >
                <Radio className="h-3.5 w-3.5" />
                <span>{isScanning ? 'Tap Band...' : 'Rescan'}</span>
              </button>
              <button
                type="button"
                onClick={openCameraQrScanner}
                className="rounded-full bg-white border border-slate-200/80 p-1.5 text-slate-600 hover:text-slate-900 cursor-pointer"
                title="Scan QR Pass"
              >
                <Camera className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {/* Summary Bento Card */}
          <section className="bg-white rounded-[24px] border border-slate-200/70 p-4 sm:p-5 space-y-4 shadow-2xs">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h3 className="text-lg font-bold text-slate-900 truncate">
                    {verifiedGuest.guestName}
                  </h3>
                  <span
                    className={cn(
                      'px-2.5 py-0.5 rounded-full text-[11px] font-semibold shrink-0',
                      verifiedGuest.isCancelled
                        ? 'bg-rose-100 text-rose-700'
                        : 'bg-emerald-100 text-emerald-800'
                    )}
                  >
                    {verifiedGuest.isCancelled ? 'Cancelled' : 'Active'}
                  </span>
                </div>
                <p className="text-xs text-slate-500 truncate mt-0.5">
                  {verifiedGuest.tourTitle} · {verifiedGuest.date}
                </p>
              </div>
              <span className="rounded-full bg-[#F4F5F7] px-3 py-1 text-xs font-mono font-bold text-slate-900 shrink-0">
                {verifiedGuest.bandCode}
              </span>
            </div>

            {/* 2 Calm Bento Numbers */}
            <div className="grid grid-cols-2 gap-3">
              <div className="bg-[#F4F5F7] rounded-[18px] p-4 flex flex-col justify-between gap-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs text-slate-500">Coins Balance</span>
                      {!verifiedGuest.isCancelled && verifiedGuest.pointsBalance <= 50 && (
                        <span className="px-1.5 py-0.5 rounded-md bg-amber-100 text-amber-800 text-[10px] font-semibold">
                          Low
                        </span>
                      )}
                    </div>
                    <div className="text-2xl sm:text-3xl font-bold text-slate-900 mt-0.5 tabular-nums">
                      {verifiedGuest.pointsBalance.toLocaleString()}
                    </div>
                    <span className="text-xs text-slate-500 block tabular-nums">
                      {formatPrice(verifiedGuest.pointsBalance * POINT_VALUE_IDR)}
                    </span>
                  </div>
                  {!verifiedGuest.isCancelled && (
                    <button
                      type="button"
                      onClick={() =>
                        setRefillModalState({
                          open: true,
                          initialAmount: 250,
                          shortfallPoints: 0,
                          pendingItem: null,
                        })
                      }
                      className="px-3 py-1.5 rounded-full bg-[#C2410C] hover:bg-[#9A3412] text-white text-xs font-semibold inline-flex items-center gap-1 shrink-0 cursor-pointer transition-colors shadow-2xs"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>Refill</span>
                    </button>
                  )}
                </div>
              </div>

              <div className="bg-[#F4F5F7] rounded-[18px] p-4 space-y-0.5">
                <span className="text-xs text-slate-500 block">To Redeem</span>
                <div className="text-2xl sm:text-3xl font-bold text-slate-900">
                  {pendingRedeemCount === 0 ? 'All Done' : `${pendingRedeemCount} left`}
                </div>
                <span className="text-xs text-slate-500 truncate block">
                  {verifiedGuest.slotLabel}
                  {verifiedGuest.isRevenueRecognized ? ' · Synced' : ''}
                </span>
              </div>
            </div>

            {/* Party Slot Switcher (only when >1 guest) */}
            {verifiedGuest.totalBands > 1 && (
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                {verifiedGuest.slots.map((slot) => (
                  <button
                    key={slot.slotIndex}
                    type="button"
                    onClick={() =>
                      verifiedGuest.booking &&
                      selectBookingForScan(verifiedGuest.booking, slot.slotIndex)
                    }
                    className={cn(
                      'px-3 py-1.5 rounded-full text-xs font-semibold cursor-pointer transition-colors',
                      verifiedGuest.slotIndex === slot.slotIndex
                        ? 'bg-slate-900 text-white'
                        : 'bg-[#F4F5F7] text-slate-700 hover:bg-slate-200/70'
                    )}
                  >
                    {slot.label}
                  </button>
                ))}
              </div>
            )}
          </section>

          {/* Single Focused Task Card with 3 Clean Underline Tabs */}
          {!verifiedGuest.isCancelled && (
            <section className="bg-white rounded-[24px] border border-slate-200/70 p-4 sm:p-5 space-y-4 shadow-2xs">
              {/* Tripbone Underline Navigation */}
              <div className="flex items-center gap-6 border-b border-slate-100 text-xs overflow-x-auto">
                {[
                  {
                    id: 'redeem' as const,
                    label:
                      pendingRedeemCount > 0 ? `Redeem (${pendingRedeemCount})` : 'Redeem ✓',
                  },
                  { id: 'spend' as const, label: 'Points & Extras' },
                  { id: 'reimburse' as const, label: 'Reimburse & Log' },
                ].map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setReaderTab(tab.id)}
                    className={cn(
                      'pb-2.5 -mb-px whitespace-nowrap transition-colors cursor-pointer',
                      readerTab === tab.id
                        ? 'border-b-2 border-slate-900 text-slate-900 font-bold'
                        : 'text-slate-400 font-medium hover:text-slate-700'
                    )}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {/* ---------------- TAB 1: REDEEM ---------------- */}
              {readerTab === 'redeem' && (
                <div className="space-y-2.5">
                  {!verifiedGuest.isWritten && (
                    <div className="rounded-[16px] border border-amber-200 bg-amber-50 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs">
                      <div className="space-y-0.5">
                        <p className="font-semibold text-amber-900">
                          NFC Wristband Not Written Yet
                        </p>
                        <p className="text-[11px] text-amber-800">
                          Trip items cannot be redeemed before this wristband is written. Write the band first to enable redemption.
                        </p>
                      </div>
                      {onNavigateToWrite && (
                        <button
                          type="button"
                          onClick={() => onNavigateToWrite(verifiedGuest.bookingId, verifiedGuest.uid)}
                          className="px-3.5 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold shrink-0 cursor-pointer"
                        >
                          Write Band First
                        </button>
                      )}
                    </div>
                  )}

                  {/* Pending Boat Passes */}
                  {[
                    {
                      dir: 'depart' as const,
                      label: 'Boat Departure (Bali → Penida)',
                      status: verifiedGuest.fastboatDepartStatus,
                    },
                    {
                      dir: 'return' as const,
                      label: 'Boat Return (Penida → Bali)',
                      status: verifiedGuest.fastboatReturnStatus,
                    },
                  ]
                    .filter((leg) => leg.status !== 'redeemed')
                    .map((leg) => (
                      <div
                        key={leg.dir}
                        className="bg-[#F4F5F7] rounded-[16px] px-4 py-3 flex items-center justify-between gap-3 text-xs"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <Ship className="h-4 w-4 text-primary shrink-0" />
                          <div className="min-w-0">
                            <p className="font-semibold text-slate-900 truncate">{leg.label}</p>
                            <p className="text-[11px] text-slate-500">Boat Pass</p>
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={!verifiedGuest.isWritten || isProcessingAction === `boat-${leg.dir}`}
                          title={
                            !verifiedGuest.isWritten
                              ? 'Write NFC wristband first before redeeming'
                              : `Redeem ${leg.label}`
                          }
                          onClick={() => handleToggleFastboatPass(leg.dir)}
                          className={cn(
                            'px-4 py-2 rounded-full text-xs font-semibold shrink-0 transition-colors',
                            verifiedGuest.isWritten
                              ? 'bg-primary hover:bg-primary-hover text-white cursor-pointer disabled:opacity-50'
                              : 'bg-slate-200 text-slate-400 cursor-not-allowed'
                          )}
                        >
                          {isProcessingAction === `boat-${leg.dir}` ? '...' : 'Redeem'}
                        </button>
                      </div>
                    ))}

                  {/* Pending Tours / Activities / Meals */}
                  {verifiedGuest.entitlements
                    .filter((e) => e.active)
                    .map((item) => (
                      <div
                        key={item.id}
                        className="bg-[#F4F5F7] rounded-[16px] px-4 py-3 flex items-center justify-between gap-3 text-xs"
                      >
                        <div className="min-w-0">
                          <p className="font-semibold text-slate-900 truncate">{item.name}</p>
                          <p className="text-[11px] text-slate-500">{item.category}</p>
                        </div>
                        <button
                          type="button"
                          disabled={!verifiedGuest.isWritten || isProcessingAction === `redeem-${item.id}`}
                          title={
                            !verifiedGuest.isWritten
                              ? 'Write NFC wristband first before redeeming'
                              : `Redeem ${item.name}`
                          }
                          onClick={() => handleRedeemEntitlement(item.id)}
                          className={cn(
                            'px-4 py-2 rounded-full text-xs font-semibold shrink-0 transition-colors',
                            verifiedGuest.isWritten
                              ? 'bg-primary hover:bg-primary-hover text-white cursor-pointer disabled:opacity-50'
                              : 'bg-slate-200 text-slate-400 cursor-not-allowed'
                          )}
                        >
                          {isProcessingAction === `redeem-${item.id}` ? '...' : 'Redeem'}
                        </button>
                      </div>
                    ))}

                  {pendingRedeemCount === 0 && (
                    <div className="bg-[#F4F5F7] rounded-[18px] py-6 px-4 text-center space-y-1">
                      <p className="text-xs font-bold text-slate-900">Everything Redeemed</p>
                      <p className="text-[11px] text-slate-500">
                        Use Points &amp; Extras to add a drink, rental, or extra activity.
                      </p>
                    </div>
                  )}

                  {/* Already Redeemed Items (Muted Below) */}
                  {(verifiedGuest.fastboatDepartStatus === 'redeemed' ||
                    verifiedGuest.fastboatReturnStatus === 'redeemed' ||
                    verifiedGuest.entitlements.some((e) => !e.active)) && (
                    <div className="pt-2 space-y-1.5">
                      <span className="text-[11px] font-medium text-slate-400 block px-1">
                        Completed
                      </span>
                      {verifiedGuest.fastboatDepartStatus === 'redeemed' && (
                        <div className="rounded-[14px] border border-slate-100 px-3.5 py-2.5 flex items-center justify-between text-xs text-slate-400">
                          <span className="truncate">Boat Departure (Bali → Penida)</span>
                          <span className="font-semibold shrink-0">Done ✓</span>
                        </div>
                      )}
                      {verifiedGuest.fastboatReturnStatus === 'redeemed' && (
                        <div className="rounded-[14px] border border-slate-100 px-3.5 py-2.5 flex items-center justify-between text-xs text-slate-400">
                          <span className="truncate">Boat Return (Penida → Bali)</span>
                          <span className="font-semibold shrink-0">Done ✓</span>
                        </div>
                      )}
                      {verifiedGuest.entitlements
                        .filter((e) => !e.active)
                        .map((item) => (
                          <div
                            key={item.id}
                            className="rounded-[14px] border border-slate-100 px-3.5 py-2.5 flex items-center justify-between text-xs text-slate-400"
                          >
                            <span className="truncate">{item.name}</span>
                            <span className="font-semibold shrink-0">Done ✓</span>
                          </div>
                        ))}
                    </div>
                  )}
                </div>
              )}

              {/* ---------------- TAB 2: POINTS & EXTRAS ---------------- */}
              {readerTab === 'spend' && (
                <div className="space-y-4">
                  {/* Mid-Trip Refill Launch Card (Captures Payment Method + Station + Confirmation) */}
                  <div className="bg-[#F8FAFC] border border-[#EEF2F6] rounded-[18px] p-4 space-y-3">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <div className="min-w-0">
                        <span className="font-bold text-[#0F172A] flex items-center gap-1.5">
                          <Coins className="h-4 w-4 text-[#C2410C]" />
                          Mid-Trip Band Refill
                        </span>
                        <p className="text-[11px] text-[#64748B] mt-0.5">
                          Select a top-up pack to capture Cash, QRIS, Card, or Charge to Booking.
                        </p>
                      </div>
                      <span className="text-[11px] font-medium text-[#64748B] shrink-0">
                        1 Coin = Rp 1.000
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {[100, 250, 500, 1000].map((amt) => (
                        <button
                          key={amt}
                          type="button"
                          onClick={() =>
                            setRefillModalState({
                              open: true,
                              initialAmount: amt,
                              shortfallPoints: 0,
                              pendingItem: null,
                            })
                          }
                          className="px-3 py-1.5 rounded-full bg-white border border-[#E2E8F0] hover:border-[#C2410C] hover:text-[#C2410C] text-xs font-semibold text-[#0F172A] cursor-pointer transition-colors"
                        >
                          +{amt} ({amt >= 1000 ? '1M' : `${amt}k`})
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() =>
                          setRefillModalState({
                            open: true,
                            initialAmount: customTopUpInput > 0 ? customTopUpInput : 250,
                            shortfallPoints: 0,
                            pendingItem: null,
                          })
                        }
                        className="px-3.5 py-1.5 rounded-full bg-[#C2410C] hover:bg-[#9A3412] text-white text-xs font-semibold cursor-pointer transition-colors"
                      >
                        Custom Refill...
                      </button>
                    </div>
                  </div>

                  {/* Clear Mode Switch: Use Points vs Add to Booking */}
                  <div className="flex items-center justify-between gap-2">
                    <div className="bg-[#F4F5F7] rounded-full p-1 inline-flex items-center">
                      <button
                        type="button"
                        onClick={() => setSpendMode('points')}
                        className={cn(
                          'px-3.5 py-1.5 rounded-full text-xs font-semibold cursor-pointer transition-colors',
                          spendMode === 'points'
                            ? 'bg-slate-900 text-white'
                            : 'text-slate-600 hover:text-slate-900'
                        )}
                      >
                        Pay with Points
                      </button>
                      <button
                        type="button"
                        onClick={() => setSpendMode('cash')}
                        className={cn(
                          'px-3.5 py-1.5 rounded-full text-xs font-semibold cursor-pointer transition-colors',
                          spendMode === 'cash'
                            ? 'bg-slate-900 text-white'
                            : 'text-slate-600 hover:text-slate-900'
                        )}
                      >
                        Add to Booking
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={() => setShowAddMenuForm(!showAddMenuForm)}
                      className="rounded-full bg-[#F4F5F7] hover:bg-slate-200/70 px-3 py-1.5 text-xs font-semibold text-slate-800 flex items-center gap-1 cursor-pointer shrink-0"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>Custom</span>
                    </button>
                  </div>

                  {showAddMenuForm && (
                    <form
                      onSubmit={handleAddCustomMenuItem}
                      className="bg-[#F4F5F7] rounded-[18px] p-3.5 grid grid-cols-2 sm:grid-cols-6 gap-2 items-end"
                    >
                      <div className="col-span-2">
                        <label className="text-[11px] font-medium text-slate-500 block mb-1">
                          Name
                        </label>
                        <input
                          type="text"
                          required
                          value={newMenuForm.name}
                          onChange={(e) => setNewMenuForm((p) => ({ ...p, name: e.target.value }))}
                          placeholder="Item name"
                          className="w-full bg-white rounded-xl px-2.5 py-1.5 text-xs outline-none"
                        />
                      </div>
                      <div>
                        <label className="text-[11px] font-medium text-slate-500 block mb-1">
                          Type
                        </label>
                        <select
                          value={newMenuForm.category}
                          onChange={(e) =>
                            setNewMenuForm((p) => ({ ...p, category: e.target.value as any }))
                          }
                          className="w-full bg-white rounded-xl px-2 py-1.5 text-xs outline-none"
                        >
                          <option value="Activity">Activity</option>
                          <option value="Tour">Tour</option>
                          <option value="Meal">Meal</option>
                          <option value="Rental">Rental</option>
                          <option value="Merchandise">Merch</option>
                        </select>
                      </div>
                      <div>
                        <label className="text-[11px] font-medium text-slate-500 block mb-1">
                          Points
                        </label>
                        <input
                          type="number"
                          min={1}
                          required
                          value={newMenuForm.points}
                          onChange={(e) =>
                            setNewMenuForm((p) => ({ ...p, points: Number(e.target.value) || 1 }))
                          }
                          className="w-full bg-white rounded-xl px-2 py-1.5 text-xs font-mono outline-none"
                        />
                      </div>
                      <div>
                        <label className="text-[11px] font-medium text-slate-500 block mb-1">
                          Price IDR
                        </label>
                        <input
                          type="number"
                          min={0}
                          value={newMenuForm.priceIdr}
                          onChange={(e) =>
                            setNewMenuForm((p) => ({
                              ...p,
                              priceIdr: Number(e.target.value) || 0,
                            }))
                          }
                          className="w-full bg-white rounded-xl px-2 py-1.5 text-xs font-mono outline-none"
                        />
                      </div>
                      <button
                        type="submit"
                        className="px-3 py-1.5 rounded-full bg-slate-900 text-white text-xs font-semibold cursor-pointer h-[32px]"
                      >
                        Save
                      </button>
                    </form>
                  )}

                  {/* Search & Category Filter */}
                  <div className="space-y-2.5">
                    <div className="relative">
                      <Search className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={storeSearch}
                        onChange={(e) => setStoreSearch(e.target.value)}
                        placeholder="Search tour, activity, meal..."
                        className="w-full bg-[#F4F5F7] rounded-full pl-10 pr-3 py-2 text-xs outline-none"
                      />
                    </div>
                    <div className="flex items-center gap-4 border-b border-slate-100 text-xs overflow-x-auto">
                      {['ALL', 'Tour', 'Activity', 'Meal', 'Rental', 'Merchandise'].map((cat) => (
                        <button
                          key={cat}
                          type="button"
                          onClick={() => setStoreCategory(cat)}
                          className={cn(
                            'pb-2 -mb-px whitespace-nowrap transition-colors cursor-pointer',
                            storeCategory === cat
                              ? 'border-b-2 border-slate-900 text-slate-900 font-bold'
                              : 'text-slate-400 font-medium hover:text-slate-700'
                          )}
                        >
                          {cat === 'ALL' ? 'All' : cat === 'Merchandise' ? 'Merch' : cat}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Single-Action Product Rows */}
                  {catalogLoading && filteredCatalog.length === 0 ? (
                    <p className="text-xs text-slate-400 py-6 text-center">Loading catalog...</p>
                  ) : filteredCatalog.length === 0 ? (
                    <div className="bg-[#F4F5F7] rounded-[18px] p-6 text-center text-xs text-slate-500">
                      No matching items found.
                    </div>
                  ) : (
                    <div className="space-y-2 max-h-72 overflow-y-auto pr-0.5">
                      {filteredCatalog.map((item) => {
                        const canAfford = verifiedGuest.pointsBalance >= item.pointsCost;
                        return (
                          <div
                            key={item.id}
                            className="bg-[#F4F5F7] rounded-[16px] px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <span className="font-bold text-slate-900 truncate">{item.name}</span>
                                {item.isCustom && (
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteCustomMenuItem(item.id)}
                                    className="text-slate-400 hover:text-rose-600 cursor-pointer shrink-0"
                                  >
                                    <Trash2 className="h-3 w-3" />
                                  </button>
                                )}
                              </div>
                              <p className="text-[11px] text-slate-500">
                                {item.category} ·{' '}
                                {spendMode === 'points'
                                  ? `${item.pointsCost} pts`
                                  : item.priceIdr > 0
                                  ? formatPrice(item.priceIdr)
                                  : `${item.pointsCost} pts`}
                              </p>
                            </div>

                            {spendMode === 'points' ? (
                              <button
                                type="button"
                                disabled={!canAfford || isProcessingAction === `buy-${item.id}`}
                                onClick={() => handlePurchaseWithPoints(item)}
                                className={cn(
                                  'px-3.5 py-1.5 rounded-full text-xs font-semibold cursor-pointer shrink-0',
                                  canAfford
                                    ? 'bg-primary hover:bg-primary-hover text-white'
                                    : 'bg-slate-200 text-slate-400 cursor-not-allowed'
                                )}
                              >
                                {isProcessingAction === `buy-${item.id}`
                                  ? '...'
                                  : `Buy ${item.pointsCost}p`}
                              </button>
                            ) : (
                              <button
                                type="button"
                                disabled={isProcessingAction === `add-${item.id}`}
                                onClick={() => handleAddExtraToBand(item)}
                                className="px-3.5 py-1.5 rounded-full bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer shrink-0"
                              >
                                {isProcessingAction === `add-${item.id}` ? '...' : '+ Add'}
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* ---------------- TAB 3: REIMBURSE & LOG ---------------- */}
              {readerTab === 'reimburse' && (
                <div className="space-y-4">
                  {/* Clean Reimbursement Card */}
                  <div className="bg-[#F4F5F7] rounded-[18px] p-4 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <h4 className="text-xs font-bold text-slate-900">
                          Point Balance Reimbursement
                        </h4>
                        <p className="text-[11px] text-slate-500">
                          1 pt = Rp 1.000 · Available: {verifiedGuest.pointsBalance.toLocaleString()} pts
                        </p>
                      </div>
                      <span className="text-sm font-bold text-slate-900">
                        {formatPrice(verifiedGuest.pointsBalance * POINT_VALUE_IDR)}
                      </span>
                    </div>

                    {verifiedGuest.pointsBalance <= 0 ? (
                      <p className="text-xs text-slate-500">No point balance to reimburse.</p>
                    ) : confirmingWithdraw ? (
                      <div className="bg-white rounded-[14px] p-3 flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-900">
                          Refund {withdrawPointsInput.toLocaleString()} pts (
                          {formatPrice(withdrawPointsInput * POINT_VALUE_IDR)})?
                        </span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setConfirmingWithdraw(false)}
                            className="px-3 py-1.5 rounded-full bg-[#F4F5F7] text-xs font-semibold text-slate-700 cursor-pointer"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={isProcessingAction === 'withdraw'}
                            onClick={handleWithdrawPoints}
                            className="px-4 py-1.5 rounded-full bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold cursor-pointer"
                          >
                            {isProcessingAction === 'withdraw' ? '...' : 'Confirm Refund'}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-2.5">
                        <button
                          type="button"
                          onClick={() => {
                            setWithdrawPointsInput(verifiedGuest.pointsBalance);
                            setConfirmingWithdraw(true);
                          }}
                          className="w-full py-2.5 px-4 rounded-full bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer"
                        >
                          Reimburse Full Balance (
                          {formatPrice(verifiedGuest.pointsBalance * POINT_VALUE_IDR)})
                        </button>

                        <div className="flex items-center gap-2">
                          <input
                            type="number"
                            min={0}
                            max={verifiedGuest.pointsBalance}
                            value={withdrawPointsInput || ''}
                            onChange={(e) => {
                              const val = Math.max(
                                0,
                                Math.min(verifiedGuest.pointsBalance, Number(e.target.value) || 0)
                              );
                              setWithdrawPointsInput(val);
                            }}
                            placeholder="Or custom pts..."
                            className="flex-1 bg-white rounded-full px-3.5 py-2 text-xs font-mono outline-none"
                          />
                          <button
                            type="button"
                            disabled={withdrawPointsInput <= 0}
                            onClick={() => setConfirmingWithdraw(true)}
                            className="px-4 py-2 rounded-full bg-white hover:bg-slate-100 text-slate-900 text-xs font-semibold cursor-pointer disabled:opacity-40 shrink-0"
                          >
                            Refund Custom
                          </button>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Band Activity History */}
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-bold text-slate-900">Band Log</span>
                      <div className="flex items-center gap-3 text-[11px]">
                        {[
                          { id: 'all', label: 'All' },
                          { id: 'redeems', label: 'Redeems' },
                          { id: 'purchases', label: 'Spend' },
                          { id: 'points', label: 'Points' },
                        ].map((tab) => (
                          <button
                            key={tab.id}
                            type="button"
                            onClick={() => setHistoryFilter(tab.id as any)}
                            className={cn(
                              'cursor-pointer',
                              historyFilter === tab.id
                                ? 'font-bold text-slate-900 underline underline-offset-4'
                                : 'text-slate-400 hover:text-slate-700'
                            )}
                          >
                            {tab.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {filteredBandHistory.length === 0 ? (
                      <div className="bg-[#F4F5F7] rounded-[16px] py-6 px-4 text-center text-xs text-slate-500">
                        No activity recorded for {verifiedGuest.bandCode} yet.
                      </div>
                    ) : (
                      <div className="space-y-2 max-h-60 overflow-y-auto pr-0.5">
                        {filteredBandHistory.map((ev) => (
                          <div
                            key={ev.id}
                            className="bg-[#F4F5F7] rounded-[14px] px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs"
                          >
                            <div className="min-w-0 flex-1">
                              <p className="font-semibold text-slate-900 truncate">{ev.title}</p>
                              <p className="text-[11px] text-slate-500 mt-0.5">
                                {new Date(ev.timestamp).toLocaleTimeString([], {
                                  hour: '2-digit',
                                  minute: '2-digit',
                                })}
                                {ev.staffName ? ` · ${ev.staffName}` : ''}
                              </p>
                            </div>
                            <span className="text-[11px] font-mono font-semibold text-slate-600 bg-white px-2.5 py-1 rounded-full shrink-0">
                              {Number(ev.balanceAfter ?? 0).toLocaleString()}p
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </section>
          )}
        </div>
      )}

      {/* Camera QR Modal */}
      {showQrModal && (
        <div
          className="fixed inset-0 z-[220] bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={closeCameraQrScanner}
        >
          <div
            className="bg-white rounded-[24px] border border-slate-200 max-w-md w-full overflow-hidden shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">Scan QR Pass</h3>
              <button
                type="button"
                onClick={closeCameraQrScanner}
                className="h-8 w-8 rounded-full bg-[#F4F5F7] text-slate-500 hover:text-slate-900 flex items-center justify-center cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-4 space-y-3">
              <div className="aspect-square w-full bg-slate-900 rounded-[18px] overflow-hidden relative">
                <video
                  ref={videoRef}
                  playsInline
                  muted
                  className="w-full h-full object-cover"
                />
                <div className="absolute inset-8 border-2 border-primary/80 rounded-2xl pointer-events-none" />
              </div>
              {qrScanError && (
                <p className="text-xs text-slate-600 bg-[#F4F5F7] rounded-xl p-3">
                  {qrScanError}
                </p>
              )}
            </div>
          </div>
        </div>
      )}
      {/* Mid-Trip Band Refill Modal */}
      {verifiedGuest && (
        <BandRefillModal
          isOpen={refillModalState.open}
          onClose={() => setRefillModalState({ open: false })}
          guestName={verifiedGuest.guestName}
          bandCode={verifiedGuest.bandCode}
          bandDocId={verifiedGuest.bandDocId}
          bandBookingId={verifiedGuest.bandBookingId}
          bandSuffix={verifiedGuest.suffix}
          uid={verifiedGuest.uid}
          customerId={verifiedGuest.customerId}
          bookingId={verifiedGuest.bookingId}
          slotIndex={verifiedGuest.slotIndex}
          slotLabel={verifiedGuest.slotLabel}
          totalSlots={verifiedGuest.totalBands}
          phone={verifiedGuest.phone}
          gtCode={verifiedGuest.gtCode}
          tourTitle={verifiedGuest.tourTitle}
          locker={verifiedGuest.locker}
          entitlements={verifiedGuest.entitlements}
          wristband={verifiedGuest.wristband}
          currentPoints={verifiedGuest.pointsBalance}
          initialAmount={refillModalState.initialAmount}
          shortfallPoints={refillModalState.shortfallPoints}
          pendingItem={refillModalState.pendingItem || null}
          soundEnabled={soundEnabled}
          onRefillComplete={(newBal, meta) => {
            setFeedback({
              type: 'success',
              title: `Refilled +${meta.addedPoints.toLocaleString()} Coins (${meta.paymentMethod})`,
              message: `${verifiedGuest.bandCode} balance is now ${newBal.toLocaleString()} coins (${meta.station}).`,
            });
            if (meta.completePendingPurchase && refillModalState.pendingItem) {
              const targetItem = refillModalState.pendingItem;
              handlePurchaseWithPoints(targetItem, newBal);
            }
          }}
        />
      )}
    </div>
  );
}
