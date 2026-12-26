import React, { useEffect, useMemo, useState } from 'react';
import { collection, limit, onSnapshot, query } from 'firebase/firestore';
import {
  ArrowUpRight,
  CalendarCheck,
  Check,
  Coins,
  Copy,
  Download,
  ExternalLink,
  ReceiptText,
  RefreshCw,
  Search,
  ShoppingCart,
  Wallet,
  X,
} from 'lucide-react';
import { db } from '../../lib/firebase';
import { Booking, UserProfile } from '../../types';
import { NormalizedRole } from '../../lib/rbac';
import {
  computePosOrderRedeemSnapshot,
  reconcilePosOrderFromBand,
} from '../../lib/posAddonEngine';

type TxKind = 'booking' | 'pos' | 'topup' | 'refund';
type TypeFilter = 'all' | TxKind;
type DatePreset = 'all' | 'today' | '7d' | 'month' | 'custom';
type AccountingClass = 'revenue' | 'unearned' | 'deposit' | 'refund' | 'excluded';

interface PosOrderLineItem {
  name: string;
  categoryKey?: string;
  qty: number;
  unitPrice: number;
  unitPoints?: number;
  subtotal: number;
}

interface UnifiedTransaction {
  id: string;
  sourceId: string;
  kind: TxKind;
  accountingClass: AccountingClass;
  reference: string;
  guestName: string;
  guestEmail?: string;
  guestPhone?: string;
  summary: string;
  bandCode?: string;
  paymentMethod: string;
  statusLabel: string;
  statusTone: 'success' | 'warning' | 'neutral' | 'danger';
  amountIdr: number;
  pointsDelta?: number;
  balanceAfter?: number;
  dateIso: string; // YYYY-MM-DD for filtering
  timestampMs: number;
  displayDateTime: string;
  operatorOrAgent?: string;
  stationLabel?: string;
  // Booking-specific details
  bookingObj?: Booking;
  scheduledDate?: string;
  paxLabel?: string;
  bundledInclusions?: string[];
  // POS-specific details
  posOrderObj?: any;
  linkedBandObj?: any;
  posItems?: PosOrderLineItem[];
  totalUnits?: number;
  redeemedUnits?: number;
  recognizedRevenueIdr?: number;
  pendingRevenueIdr?: number;
  syncMismatch?: boolean;
  storedRedeemedUnits?: number;
  storedStatusLabel?: string;
  // Top-up / Refund details
  receiptNote?: string;
}

interface TransactionsHubProps {
  bookings: Booking[];
  effectiveRole: NormalizedRole;
  currentUserProfile?: UserProfile | null;
  onOpenBooking?: (booking: Booking) => void;
  onNavigateMenu?: (menuId: string) => void;
  canAccessPos?: boolean;
  canAccessBookings?: boolean;
}

const formatIDR = (val: number) =>
  `Rp ${Math.round(Number(val || 0)).toLocaleString('id-ID')}`;

function toDateMs(raw: any): number {
  if (!raw) return 0;
  if (typeof raw === 'number') return raw;
  if (typeof raw === 'string') {
    const parsed = Date.parse(raw);
    return Number.isNaN(parsed) ? 0 : parsed;
  }
  if (typeof raw?.toDate === 'function') {
    return raw.toDate().getTime();
  }
  if (typeof raw?.seconds === 'number') {
    return raw.seconds * 1000;
  }
  return 0;
}

function formatDateTime(ms: number, fallbackDate?: string): { dateIso: string; display: string } {
  if (!ms && fallbackDate) {
    return { dateIso: fallbackDate.slice(0, 10), display: fallbackDate.slice(0, 10) };
  }
  const d = new Date(ms || Date.now());
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const dateIso = `${y}-${m}-${day}`;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const display = `${day} ${months[d.getMonth()]} ${y}, ${hh}:${mm}`;
  return { dateIso, display };
}

function getTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function isTopUpRecord(raw: any): boolean {
  const typeStr = String(raw?.type || '').toUpperCase();
  const catStr = String(raw?.category || '').toUpperCase();
  const actionStr = String(raw?.action || raw?.description || '').toUpperCase();
  if (
    typeStr.includes('REFUND') ||
    catStr.includes('REFUND') ||
    catStr === 'WITHDRAWAL' ||
    typeStr.includes('WITHDRAW') ||
    typeStr.includes('DEDUCT') ||
    typeStr.includes('REDEEM') ||
    typeStr.includes('PURCHASE')
  ) {
    return false;
  }
  return (
    typeStr === 'TOPUP' ||
    typeStr === 'TOP_UP' ||
    typeStr === 'POINTS_TOPUP' ||
    catStr === 'MANUAL_TOPUP' ||
    catStr === 'GT_CODE_TOPUP' ||
    catStr === 'TOPUP' ||
    actionStr.includes('TOP-UP') ||
    actionStr.includes('TOPUP')
  );
}

function isRefundRecord(raw: any): boolean {
  const typeStr = String(raw?.type || '').toUpperCase();
  const catStr = String(raw?.category || '').toUpperCase();
  const remarksStr = String(raw?.remarks || raw?.action || raw?.description || '').toUpperCase();
  if (typeStr.includes('PURCHASE') || typeStr.includes('REDEEM') || catStr.includes('TOPUP')) {
    return false;
  }
  return (
    catStr === 'WITHDRAWAL' ||
    typeStr.includes('REFUND') ||
    typeStr.includes('WITHDRAW') ||
    catStr.includes('REFUND') ||
    remarksStr.includes('REIMBURSEMENT') ||
    remarksStr.includes('REFUND')
  );
}

export default function TransactionsHub({
  bookings,
  effectiveRole,
  currentUserProfile,
  onOpenBooking,
  onNavigateMenu,
  canAccessPos = false,
  canAccessBookings = false,
}: TransactionsHubProps) {
  const isAgent = effectiveRole === 'agent';

  const [posOrdersRaw, setPosOrdersRaw] = useState<any[]>([]);
  const [wristbandsRaw, setWristbandsRaw] = useState<any[]>([]);
  const [topUpsRaw, setTopUpsRaw] = useState<any[]>([]);
  const [refundsRaw, setRefundsRaw] = useState<any[]>([]);
  const [loadingPos, setLoadingPos] = useState(true);
  const [loadingTopUps, setLoadingTopUps] = useState(!isAgent);
  const [syncingKey, setSyncingKey] = useState<string | null>(null);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);

  const [typeFilter, setTypeFilter] = useState<TypeFilter>('all');
  const [datePreset, setDatePreset] = useState<DatePreset>('all');
  const [customDate, setCustomDate] = useState<string>(getTodayIso());
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedTx, setSelectedTx] = useState<UnifiedTransaction | null>(null);
  const [copiedRef, setCopiedRef] = useState<string | null>(null);

  // Subscribe to POS Orders
  useEffect(() => {
    const q = query(collection(db, 'pos_orders'), limit(350));
    const unsub = onSnapshot(
      q,
      (snap) => {
        const rows = snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }));
        setPosOrdersRaw(rows);
        setLoadingPos(false);
      },
      () => {
        setLoadingPos(false);
      }
    );
    return () => unsub();
  }, []);

  // Subscribe to Wristbands so Transactions can live-reconcile POS Add-On redemptions
  useEffect(() => {
    if (isAgent) {
      setWristbandsRaw([]);
      return;
    }
    const q = query(collection(db, 'rfid_wristbands'), limit(500));
    const unsub = onSnapshot(
      q,
      (snap) => {
        setWristbandsRaw(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) })));
      },
      () => {}
    );
    return () => unsub();
  }, [isAgent]);

  // Subscribe to NFC Top-Up Deposits & Band Return Refunds (hidden for Agent role)
  useEffect(() => {
    if (isAgent) {
      setTopUpsRaw([]);
      setRefundsRaw([]);
      setLoadingTopUps(false);
      return;
    }
    const q = query(collection(db, 'nfc_transactions'), limit(400));
    const unsub = onSnapshot(
      q,
      (snap) => {
        const allRows = snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }));
        setTopUpsRaw(allRows.filter(isTopUpRecord));
        setRefundsRaw(allRows.filter(isRefundRecord));
        setLoadingTopUps(false);
      },
      () => {
        setLoadingTopUps(false);
      }
    );
    return () => unsub();
  }, [isAgent]);

  // Close drawer on Escape
  useEffect(() => {
    if (!selectedTx) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelectedTx(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedTx]);

  // Normalize all records into one unified, sorted list
  const allTransactions = useMemo<UnifiedTransaction[]>(() => {
    const unified: UnifiedTransaction[] = [];

    // 1. Bookings
    for (const b of bookings) {
      const bAny = b as any;
      const ms = toDateMs(bAny.createdAt) || toDateMs(b.date);
      const { dateIso, display } = formatDateTime(ms, b.date);
      const statusRaw = String(b.status || 'pending').toLowerCase();
      const payStatusRaw = String(bAny.paymentStatus || '').toLowerCase();
      const isCancelled = statusRaw === 'cancelled' || statusRaw === 'canceled' || statusRaw === 'refunded';

      let statusLabel = 'Pending';
      let statusTone: UnifiedTransaction['statusTone'] = 'warning';
      if (isCancelled) {
        statusLabel = statusRaw === 'refunded' ? 'Refunded' : 'Cancelled';
        statusTone = 'danger';
      } else if (statusRaw === 'completed' || payStatusRaw === 'paid') {
        statusLabel = payStatusRaw === 'paid' ? 'Paid' : 'Completed';
        statusTone = 'success';
      } else if (statusRaw === 'confirmed') {
        statusLabel = 'Confirmed';
        statusTone = 'success';
      } else if (payStatusRaw === 'partial') {
        statusLabel = 'Partial Paid';
        statusTone = 'warning';
      }

      const adults = Number(b.participants?.adults || 0);
      const children = Number(b.participants?.children || 0);
      const paxLabel = `${adults} Adult${adults === 1 ? '' : 's'}${children > 0 ? `, ${children} Child` : ''}`;

      const inclusions: string[] = Array.isArray(bAny.redeemableItems)
        ? bAny.redeemableItems
            .map((item: any) => String(item?.name || item?.title || '').trim())
            .filter(Boolean)
        : [];

      const refCode =
        String(bAny.bookingRef || bAny.reference || '').trim() ||
        `BK-${String(b.id || '').slice(-8).toUpperCase()}`;

      unified.push({
        id: `booking:${b.id}`,
        sourceId: b.id,
        kind: 'booking',
        accountingClass: isCancelled ? 'excluded' : 'revenue',
        reference: refCode,
        guestName: b.customerData?.fullName || bAny.customerName || 'Guest',
        guestEmail: b.customerData?.email,
        guestPhone: b.customerData?.phone,
        summary: b.tourTitle || bAny.packageName || 'Tour / Package Booking',
        bandCode: bAny.bandCode || bAny.rfidTag || undefined,
        paymentMethod: bAny.paymentMethod || (bAny.agentName ? 'Agent Invoice' : 'Direct Booking'),
        statusLabel,
        statusTone,
        amountIdr: Number(b.totalAmount || 0),
        dateIso,
        timestampMs: ms,
        displayDateTime: display,
        operatorOrAgent: bAny.agentName || bAny.createdByEmail || undefined,
        bookingObj: b,
        scheduledDate: b.date,
        paxLabel,
        bundledInclusions: inclusions,
      });
    }

    // 2. POS Purchases
    const agentUid = currentUserProfile?.uid;
    const agentEmail = (currentUserProfile?.email || '').toLowerCase();

    const bandsById = new Map<string, any>();
    const bandsByCode = new Map<string, any>();
    for (const wb of wristbandsRaw) {
      if (wb?.id) bandsById.set(String(wb.id), wb);
      if (wb?.bandCode) bandsByCode.set(String(wb.bandCode).trim().toUpperCase(), wb);
      if (wb?.bandBookingId) bandsByCode.set(String(wb.bandBookingId).trim().toUpperCase(), wb);
    }

    for (const o of posOrdersRaw) {
      if (isAgent) {
        const matchesAgent =
          (agentUid && o.agentId === agentUid) ||
          (agentEmail && String(o.agentEmail || '').toLowerCase() === agentEmail);
        if (!matchesAgent) continue;
      }

      const ms = toDateMs(o.createdAt) || toDateMs(o.serverCreatedAt);
      const { dateIso, display } = formatDateTime(ms);
      const items: PosOrderLineItem[] = Array.isArray(o.items)
        ? o.items.map((it: any) => ({
            name: String(it.name || 'Item'),
            categoryKey: it.categoryKey,
            qty: Number(it.qty || 1),
            unitPrice: Number(it.unitPrice || 0),
            unitPoints: Number(it.unitPoints || 0),
            subtotal: Number(it.subtotal || Number(it.unitPrice || 0) * Number(it.qty || 1)),
          }))
        : [];

      const storedTotalUnits = Number(o.totalUnits || o.totalItems || items.reduce((s, i) => s + i.qty, 0));
      const storedRedeemedUnits = Number(o.redeemedUnits || 0);
      const isCancelled = String(o.status || '').toLowerCase() === 'cancelled' || String(o.status || '').toLowerCase() === 'void';
      const totalOrderAmount = Number(o.totalAmount || 0);

      // Reconcile against live wristband entitlements so missed/unsynced add-on redeems are immediately visible
      const linkedBand =
        (o.bandDocId ? bandsById.get(String(o.bandDocId)) : null) ||
        (o.bandCode ? bandsByCode.get(String(o.bandCode).trim().toUpperCase()) : null) ||
        (o.bandBookingId ? bandsByCode.get(String(o.bandBookingId).trim().toUpperCase()) : null) ||
        null;
      const liveSnapshot = !isCancelled ? computePosOrderRedeemSnapshot(o, linkedBand) : null;

      const totalUnits = liveSnapshot ? liveSnapshot.totalUnits : storedTotalUnits;
      const redeemedUnits = liveSnapshot ? liveSnapshot.redeemedUnits : storedRedeemedUnits;
      const revStatusRaw = liveSnapshot
        ? liveSnapshot.revenueStatus
        : String(o.revenueStatus || '').toLowerCase();
      const isFullyRedeemed =
        revStatusRaw === 'earned' ||
        revStatusRaw === 'redeemed' ||
        (!liveSnapshot && String(o.status || '').toLowerCase() === 'completed') ||
        (totalUnits > 0 && redeemedUnits >= totalUnits);

      const storedRecognized = Number(o.recognizedRevenueIDR || 0);
      const recognizedRev = isCancelled
        ? 0
        : liveSnapshot
        ? liveSnapshot.recognizedRevenueIDR
        : isFullyRedeemed
        ? totalOrderAmount
        : Math.min(totalOrderAmount, Math.max(0, storedRecognized));
      const pendingRev = isCancelled ? 0 : Math.max(0, totalOrderAmount - recognizedRev);

      const syncMismatch = Boolean(
        liveSnapshot &&
          !isCancelled &&
          (liveSnapshot.redeemedUnits !== storedRedeemedUnits ||
            liveSnapshot.recognizedRevenueIDR !== storedRecognized ||
            liveSnapshot.revenueStatus !== String(o.revenueStatus || ''))
      );

      let statusLabel = 'Unredeemed';
      let statusTone: UnifiedTransaction['statusTone'] = 'warning';
      if (isCancelled) {
        statusLabel = 'Voided';
        statusTone = 'danger';
      } else if (isFullyRedeemed) {
        statusLabel = 'Redeemed';
        statusTone = 'success';
      } else if (redeemedUnits > 0) {
        statusLabel = `Redeemed ${redeemedUnits}/${totalUnits}`;
        statusTone = 'warning';
      }

      const summary =
        items.length > 0
          ? items.map((i) => (i.qty > 1 ? `${i.qty}x ${i.name}` : i.name)).join(', ')
          : o.stationLabel || 'Add-On Purchase';

      unified.push({
        id: `pos:${o.id}`,
        sourceId: o.id,
        kind: 'pos',
        accountingClass: isCancelled
          ? 'excluded'
          : isFullyRedeemed
          ? 'revenue'
          : 'unearned',
        reference: String(o.orderRef || `POS-${String(o.id).slice(-6).toUpperCase()}`),
        guestName: String(o.customerName || 'Walk-In Guest'),
        summary,
        bandCode: o.bandCode || undefined,
        paymentMethod: String(o.paymentMethod || 'Band Points'),
        statusLabel,
        statusTone,
        amountIdr: totalOrderAmount,
        pointsDelta: o.totalPoints ? -Math.abs(Number(o.totalPoints)) : undefined,
        dateIso,
        timestampMs: ms,
        displayDateTime: display,
        operatorOrAgent: o.agentName || o.cashierEmail || undefined,
        stationLabel: o.stationLabel || 'Point of Sales',
        posOrderObj: o,
        linkedBandObj: linkedBand,
        posItems: items,
        totalUnits,
        redeemedUnits: isFullyRedeemed && totalUnits > 0 ? totalUnits : redeemedUnits,
        recognizedRevenueIdr: recognizedRev,
        pendingRevenueIdr: pendingRev,
        syncMismatch,
        storedRedeemedUnits,
        storedStatusLabel: String(o.revenueStatus || o.status || 'unearned'),
      });
    }

    // 3. Wristband Top-Ups (Strictly Prepaid Deposit / Liability — NOT Revenue)
    if (!isAgent) {
      for (const t of topUpsRaw) {
        const ms = toDateMs(t.createdAt) || toDateMs(t.dateTime) || toDateMs(t.serverCreatedAt);
        const { dateIso, display } = formatDateTime(ms);
        const pts = Math.abs(Number(t.pointsDelta ?? t.points ?? t.amountPoints ?? 0));
        const amountIdr = Math.abs(
          Number(t.amountIdr ?? t.amountIDR ?? t.amount ?? (pts > 0 ? pts * 1000 : 0))
        );
        if (amountIdr <= 0 && pts <= 0) continue;

        const refCode =
          String(t.refCode || t.gtRefNumber || '').trim() ||
          `TOP-${String(t.id).slice(-6).toUpperCase()}`;

        unified.push({
          id: `topup:${t.id}`,
          sourceId: t.id,
          kind: 'topup',
          accountingClass: 'deposit',
          reference: refCode,
          guestName: String(t.guestName || t.customerName || 'Wristband Guest'),
          summary: `Point Top-Up${pts > 0 ? ` (+${pts.toLocaleString('id-ID')} Pts)` : ''}`,
          bandCode: t.bandCode || t.bandBookingId || undefined,
          paymentMethod: String(t.paymentMethod || 'Cash (IDR)'),
          statusLabel: 'Deposit In',
          statusTone: 'neutral',
          amountIdr,
          pointsDelta: pts,
          balanceAfter:
            typeof t.pointsBalanceAfter === 'number'
              ? t.pointsBalanceAfter
              : typeof t.balanceAfter === 'number'
              ? t.balanceAfter
              : undefined,
          dateIso,
          timestampMs: ms,
          displayDateTime: display,
          operatorOrAgent: t.operatorEmail || t.staffName || undefined,
          receiptNote: t.receiptNote || t.note || undefined,
        });
      }

      // 4. Band Return Point Refunds (Deposit Liability Out — reduces Net Deposit)
      for (const r of refundsRaw) {
        const ms = toDateMs(r.dateTime) || toDateMs(r.createdAt) || toDateMs(r.serverCreatedAt);
        const { dateIso, display } = formatDateTime(ms);
        const pts = Math.abs(Number(r.points ?? r.pointsDelta ?? r.amountPoints ?? 0));
        const methodStr = String(r.paymentMethod || 'Cash Refund');
        const remarksStr = String(r.remarks || r.note || '');
        const isForfeit =
          methodStr.toLowerCase().includes('no refund') ||
          methodStr.toLowerCase().includes('forfeit') ||
          remarksStr.toLowerCase().includes('no refund');
        const amountIdr = isForfeit
          ? 0
          : Math.abs(Number(r.amountIdr ?? r.amountIDR ?? r.amount ?? (pts > 0 ? pts * 1000 : 0)));
        if (pts <= 0 && amountIdr <= 0) continue;

        const refCode =
          String(r.refId || r.refCode || '').trim() ||
          `REF-${String(r.id).slice(-6).toUpperCase()}`;

        unified.push({
          id: `refund:${r.id}`,
          sourceId: r.id,
          kind: 'refund',
          accountingClass: isForfeit ? 'excluded' : 'refund',
          reference: refCode,
          guestName: String(r.guestName || r.customerName || 'Wristband Guest'),
          summary: isForfeit
            ? `Balance Cleared · No Refund (${pts.toLocaleString('id-ID')} Pts)`
            : `Band Point Refund (-${pts.toLocaleString('id-ID')} Pts)`,
          bandCode: r.bandCode || r.bandBookingId || r.gtRefNumber || undefined,
          paymentMethod: methodStr,
          statusLabel: isForfeit ? 'Forfeited' : 'Refunded',
          statusTone: isForfeit ? 'neutral' : 'danger',
          amountIdr,
          pointsDelta: -pts,
          balanceAfter: typeof r.pointsAfter === 'number' ? r.pointsAfter : 0,
          dateIso,
          timestampMs: ms,
          displayDateTime: display,
          operatorOrAgent: r.staffName || r.operatorEmail || undefined,
          receiptNote: remarksStr || undefined,
        });
      }
    }

    return unified.sort((a, b) => b.timestampMs - a.timestampMs);
  }, [bookings, posOrdersRaw, wristbandsRaw, topUpsRaw, refundsRaw, isAgent, currentUserProfile?.uid, currentUserProfile?.email]);

  const outOfSyncPosTxs = useMemo(
    () => allTransactions.filter((tx) => tx.kind === 'pos' && tx.syncMismatch),
    [allTransactions]
  );

  const handleSyncPosRedeem = async (tx: UnifiedTransaction) => {
    if (!tx.posOrderObj || syncingKey) return;
    setSyncingKey(tx.id);
    setSyncNotice(null);
    try {
      const res = await reconcilePosOrderFromBand({
        posOrderId: tx.sourceId,
        posOrderRef: tx.reference,
        bandDocId: tx.posOrderObj.bandDocId || tx.linkedBandObj?.id,
        bandSnapshot: tx.linkedBandObj || undefined,
        orderSnapshot: tx.posOrderObj,
        staffEmail: currentUserProfile?.email || 'admin-sync',
        alsoPostMissingRevenueJournals: true,
      });
      if (res.snapshot) {
        setSyncNotice(
          `Synced ${tx.reference}: ${res.snapshot.redeemedUnits}/${res.snapshot.totalUnits} redeemed (${formatIDR(
            res.snapshot.recognizedRevenueIDR
          )} earned).`
        );
        if (selectedTx?.id === tx.id) {
          setSelectedTx({
            ...selectedTx,
            syncMismatch: false,
            storedRedeemedUnits: res.snapshot.redeemedUnits,
            redeemedUnits: res.snapshot.redeemedUnits,
            recognizedRevenueIdr: res.snapshot.recognizedRevenueIDR,
            pendingRevenueIdr: res.snapshot.pendingRevenueIDR,
          });
        }
      }
    } catch (err: any) {
      setSyncNotice(`Sync failed for ${tx.reference}: ${err?.message || 'Unknown error'}`);
    } finally {
      setSyncingKey(null);
    }
  };

  const handleSyncAllMismatched = async () => {
    if (outOfSyncPosTxs.length === 0 || syncingKey) return;
    setSyncingKey('__all__');
    setSyncNotice(null);
    let syncedCount = 0;
    try {
      for (const tx of outOfSyncPosTxs) {
        const res = await reconcilePosOrderFromBand({
          posOrderId: tx.sourceId,
          posOrderRef: tx.reference,
          bandDocId: tx.posOrderObj?.bandDocId || tx.linkedBandObj?.id,
          bandSnapshot: tx.linkedBandObj || undefined,
          orderSnapshot: tx.posOrderObj,
          staffEmail: currentUserProfile?.email || 'admin-sync',
          alsoPostMissingRevenueJournals: true,
        });
        if (res.updated || res.snapshot) syncedCount += 1;
      }
      setSyncNotice(`Synced ${syncedCount} add-on order${syncedCount === 1 ? '' : 's'} with wristband redemptions.`);
    } catch (err: any) {
      setSyncNotice(`Sync interrupted: ${err?.message || 'Try again.'}`);
    } finally {
      setSyncingKey(null);
    }
  };

  // Apply date preset + search + status filters first (so KPI cards reflect date/search period)
  const periodFiltered = useMemo(() => {
    const todayIso = getTodayIso();
    const nowMs = Date.now();
    const sevenDaysAgoMs = nowMs - 7 * 24 * 60 * 60 * 1000;
    const thisMonthPrefix = todayIso.slice(0, 7);
    const q = searchQuery.trim().toLowerCase();

    return allTransactions.filter((tx) => {
      if (datePreset === 'today' && tx.dateIso !== todayIso) return false;
      if (datePreset === '7d' && tx.timestampMs < sevenDaysAgoMs) return false;
      if (datePreset === 'month' && !tx.dateIso.startsWith(thisMonthPrefix)) return false;
      if (datePreset === 'custom' && customDate && tx.dateIso !== customDate) return false;

      if (statusFilter !== 'all') {
        const s = tx.statusLabel.toLowerCase();
        if (statusFilter === 'paid_confirmed' && tx.statusTone !== 'success') return false;
        if (statusFilter === 'pending' && tx.statusTone !== 'warning') return false;
        if (
          statusFilter === 'deposit' &&
          tx.accountingClass !== 'deposit' &&
          tx.accountingClass !== 'refund'
        ) {
          return false;
        }
        if (
          statusFilter === 'cancelled' &&
          tx.accountingClass !== 'excluded' &&
          !s.includes('cancel') &&
          !s.includes('void')
        ) {
          return false;
        }
      }

      if (q) {
        const haystack = [
          tx.reference,
          tx.guestName,
          tx.summary,
          tx.bandCode || '',
          tx.paymentMethod,
          tx.operatorOrAgent || '',
          tx.statusLabel,
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }

      return true;
    });
  }, [allTransactions, datePreset, customDate, statusFilter, searchQuery]);

  // Final list after Type tab filter
  const visibleTransactions = useMemo(() => {
    if (typeFilter === 'all') return periodFiltered;
    return periodFiltered.filter((tx) => tx.kind === typeFilter);
  }, [periodFiltered, typeFilter]);

  // KPI Totals — strictly separating Earned Revenue, Pending Redeem Add-Ons, and Net Point Deposits
  const metrics = useMemo(() => {
    let bookingRevenue = 0;
    let bookingCount = 0;
    let bookingPaidCount = 0;

    let posTotalSales = 0;
    let posEarnedRevenue = 0;
    let posPendingRedeem = 0;
    let posCount = 0;
    let posRedeemedCount = 0;

    let topUpDeposit = 0;
    let topUpCount = 0;

    let refundOut = 0;
    let refundCount = 0;

    for (const tx of periodFiltered) {
      if (tx.kind === 'booking') {
        bookingCount += 1;
        if (tx.accountingClass === 'revenue') {
          bookingRevenue += tx.amountIdr;
          if (tx.statusTone === 'success') bookingPaidCount += 1;
        }
      } else if (tx.kind === 'pos') {
        posCount += 1;
        if (tx.accountingClass !== 'excluded') {
          posTotalSales += tx.amountIdr;
          posEarnedRevenue += Number(tx.recognizedRevenueIdr || 0);
          posPendingRedeem += Number(tx.pendingRevenueIdr || 0);
          if (tx.accountingClass === 'revenue') posRedeemedCount += 1;
        }
      } else if (tx.kind === 'topup') {
        topUpCount += 1;
        topUpDeposit += tx.amountIdr;
      } else if (tx.kind === 'refund') {
        refundCount += 1;
        if (tx.accountingClass === 'refund') {
          refundOut += tx.amountIdr;
        }
      }
    }

    return {
      earnedRevenue: bookingRevenue + posEarnedRevenue,
      bookingRevenue,
      bookingCount,
      bookingPaidCount,
      posTotalSales,
      posEarnedRevenue,
      posPendingRedeem,
      posCount,
      posRedeemedCount,
      topUpDeposit,
      topUpCount,
      refundOut,
      refundCount,
      netPointDeposit: Math.max(0, topUpDeposit - refundOut),
      totalRecords: periodFiltered.length,
    };
  }, [periodFiltered]);

  const handleCopyRef = (ref: string) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(ref).catch(() => {});
    }
    setCopiedRef(ref);
    setTimeout(() => setCopiedRef(null), 1600);
  };

  const handleExportCsv = () => {
    const headers = [
      'Reference',
      'Date',
      'Type',
      'Accounting Classification',
      'Guest',
      'Band Code',
      'Description',
      'Payment Method',
      'Status',
      'Amount (IDR)',
      'Earned Revenue (IDR)',
      'Operator / Agent',
    ];
    const escape = (v: any) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = visibleTransactions.map((tx) => [
      tx.reference,
      tx.displayDateTime,
      tx.kind === 'booking'
        ? 'Booking'
        : tx.kind === 'pos'
        ? 'Add-On Sale'
        : tx.kind === 'topup'
        ? 'Point Top-Up'
        : 'Band Point Refund',
      tx.accountingClass === 'revenue'
        ? 'Earned Revenue'
        : tx.accountingClass === 'unearned'
        ? 'Unearned (Pending Field Redeem)'
        : tx.accountingClass === 'deposit'
        ? 'Prepaid Deposit In (Liability - Not Revenue)'
        : tx.accountingClass === 'refund'
        ? 'Deposit Refund Out (Liability Settled)'
        : 'Excluded (Cancelled/Void/Forfeit)',
      tx.guestName,
      tx.bandCode || '',
      tx.summary,
      tx.paymentMethod,
      tx.statusLabel,
      tx.accountingClass === 'refund' ? -Math.round(tx.amountIdr) : Math.round(tx.amountIdr),
      tx.kind === 'booking'
        ? tx.accountingClass === 'revenue'
          ? Math.round(tx.amountIdr)
          : 0
        : tx.kind === 'pos'
        ? Math.round(tx.recognizedRevenueIdr || 0)
        : 0,
      tx.operatorOrAgent || '',
    ]);
    const csv = [headers.map(escape).join(','), ...rows.map((r) => r.map(escape).join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `caspla-transactions-${getTodayIso()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const isLoading = loadingPos || loadingTopUps;

  const statusTextClass = (tone: UnifiedTransaction['statusTone']) => {
    if (tone === 'success') return 'text-emerald-700';
    if (tone === 'warning') return 'text-amber-700';
    if (tone === 'danger') return 'text-rose-700';
    return 'text-slate-600';
  };

  const typeLabel = (kind: TxKind) => {
    if (kind === 'booking') return 'Booking';
    if (kind === 'pos') return 'Add-On Sale';
    if (kind === 'refund') return 'Point Refund';
    return 'Top-Up · Deposit';
  };

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Transactions
          </h1>
          <p className="text-sm text-slate-500 mt-0.5">
            {isAgent
              ? 'All your bookings and attributed POS add-on purchases in one ledger.'
              : 'Unified sales ledger for bookings and POS purchases, with wristband deposits tracked separately.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {!isAgent && outOfSyncPosTxs.length > 0 && (
            <button
              type="button"
              onClick={handleSyncAllMismatched}
              disabled={Boolean(syncingKey)}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-amber-300 bg-amber-50 text-sm font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-60 transition-colors cursor-pointer whitespace-nowrap"
            >
              <RefreshCw className={`w-4 h-4 ${syncingKey === '__all__' ? 'animate-spin' : ''}`} />
              Sync {outOfSyncPosTxs.length} Out-of-Sync
            </button>
          )}
          {canAccessPos && onNavigateMenu && (
            <button
              type="button"
              onClick={() => onNavigateMenu('plugin-pos')}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-slate-200 bg-white text-sm font-medium text-slate-700 hover:bg-slate-50 hover:border-slate-300 transition-colors cursor-pointer whitespace-nowrap focus-visible:outline-2 focus-visible:outline-teal-700"
            >
              <ShoppingCart className="w-4 h-4 text-slate-500" />
              Open POS
            </button>
          )}
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={visibleTransactions.length === 0}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-teal-700 text-white text-sm font-semibold hover:bg-teal-800 disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap focus-visible:outline-2 focus-visible:outline-teal-700"
          >
            <Download className="w-4 h-4" />
            Export CSV
          </button>
        </div>
      </div>

      {syncNotice && (
        <div className="px-4 py-2.5 rounded-xl border border-teal-200 bg-teal-50 text-xs font-medium text-teal-900 flex items-center justify-between gap-2">
          <span>{syncNotice}</span>
          <button
            type="button"
            onClick={() => setSyncNotice(null)}
            className="text-teal-700 hover:text-teal-900 cursor-pointer"
            aria-label="Dismiss sync notice"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* KPI Summary Strip — Strict Separation Between Earned Revenue, Pending Redeem, and Point Deposits */}
      <div className={`grid grid-cols-1 sm:grid-cols-2 ${isAgent ? 'xl:grid-cols-3' : 'xl:grid-cols-4'} gap-4`}>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-500">Earned Revenue</span>
            <ReceiptText className="w-4 h-4 text-teal-700" />
          </div>
          <div className="mt-2 text-2xl font-bold tracking-tight text-teal-700 tabular-nums">
            {formatIDR(metrics.earnedRevenue)}
          </div>
          <p className="mt-1.5 text-xs text-slate-500">
            Bookings + redeemed add-ons · Excludes deposits
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-500">Add-On Sales (POS)</span>
            <ShoppingCart className="w-4 h-4 text-slate-500" />
          </div>
          <div className="mt-2 text-2xl font-bold tracking-tight text-slate-900 tabular-nums">
            {formatIDR(metrics.posTotalSales)}
          </div>
          <p className="mt-1.5 text-xs text-slate-500 tabular-nums">
            {formatIDR(metrics.posEarnedRevenue)} earned · {formatIDR(metrics.posPendingRedeem)} pending redeem
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-500">Booking Sales</span>
            <CalendarCheck className="w-4 h-4 text-slate-500" />
          </div>
          <div className="mt-2 text-2xl font-bold tracking-tight text-slate-900 tabular-nums">
            {formatIDR(metrics.bookingRevenue)}
          </div>
          <p className="mt-1.5 text-xs text-slate-500 tabular-nums">
            {metrics.bookingCount} bookings · {metrics.bookingPaidCount} confirmed/paid
          </p>
        </div>

        {!isAgent && (
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-slate-600">Net Point Deposits</span>
              <Wallet className="w-4 h-4 text-slate-500" />
            </div>
            <div className="mt-2 text-2xl font-bold tracking-tight text-slate-800 tabular-nums">
              {formatIDR(metrics.netPointDeposit)}
            </div>
            <p className="mt-1.5 text-xs text-slate-500 tabular-nums">
              Top-Ups {formatIDR(metrics.topUpDeposit)} · Refunds {formatIDR(metrics.refundOut)}
            </p>
          </div>
        )}
      </div>

      {/* Main Ledger Surface */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {/* Filter Bar */}
        <div className="p-4 border-b border-slate-200 space-y-3">
          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
            {/* Segmented Type Filter Tabs */}
            <div
              role="tablist"
              aria-label="Transaction type filter"
              className="inline-flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg self-start"
            >
              {(
                [
                  { id: 'all', label: 'All', count: metrics.totalRecords },
                  { id: 'booking', label: 'Bookings', count: metrics.bookingCount },
                  { id: 'pos', label: 'Add-On Sales', count: metrics.posCount },
                  ...(!isAgent
                    ? [
                        { id: 'topup', label: 'Top-Ups (Deposit)', count: metrics.topUpCount },
                        { id: 'refund', label: 'Refunds', count: metrics.refundCount },
                      ]
                    : []),
                ] as Array<{ id: TypeFilter; label: string; count: number }>
              ).map((tab) => {
                const active = typeFilter === tab.id;
                return (
                  <button
                    key={tab.id}
                    role="tab"
                    aria-selected={active}
                    type="button"
                    onClick={() => setTypeFilter(tab.id)}
                    className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 tabular-nums focus-visible:outline-2 focus-visible:outline-teal-700 ${
                      active
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {tab.label} ({tab.count})
                  </button>
                );
              })}
            </div>

            {/* Search + Date + Status Controls */}
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative flex-1 sm:flex-initial sm:w-64">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search ref, guest, band, item..."
                  className="w-full pl-9 pr-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-teal-700 focus:outline-none transition-colors"
                />
              </div>

              <select
                aria-label="Date range filter"
                value={datePreset}
                onChange={(e) => setDatePreset(e.target.value as DatePreset)}
                className="px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-700 focus:bg-white focus:border-teal-700 focus:outline-none cursor-pointer"
              >
                <option value="all">All Dates</option>
                <option value="today">Today</option>
                <option value="7d">Last 7 Days</option>
                <option value="month">This Month</option>
                <option value="custom">Specific Date</option>
              </select>

              {datePreset === 'custom' && (
                <input
                  type="date"
                  aria-label="Choose date"
                  value={customDate}
                  onChange={(e) => setCustomDate(e.target.value)}
                  className="px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg text-slate-700 tabular-nums focus:border-teal-700 focus:outline-none"
                />
              )}

              <select
                aria-label="Status filter"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-700 focus:bg-white focus:border-teal-700 focus:outline-none cursor-pointer"
              >
                <option value="all">All Status</option>
                <option value="paid_confirmed">Paid / Redeemed</option>
                <option value="pending">Pending / Unredeemed</option>
                {!isAgent && <option value="deposit">Deposits &amp; Refunds</option>}
                <option value="cancelled">Cancelled / Void</option>
              </select>
            </div>
          </div>
        </div>

        {/* Zero-Horizontal-Scroll Table */}
        <div className="w-full">
          {isLoading ? (
            <div className="divide-y divide-slate-100">
              {Array.from({ length: 6 }).map((_, idx) => (
                <div
                  key={idx}
                  className="px-5 py-4 flex items-center justify-between gap-4 animate-pulse"
                >
                  <div className="space-y-2 w-1/4">
                    <div className="h-3.5 bg-slate-200 rounded w-24" />
                    <div className="h-3 bg-slate-100 rounded w-32" />
                  </div>
                  <div className="space-y-2 w-1/3">
                    <div className="h-3.5 bg-slate-200 rounded w-40" />
                    <div className="h-3 bg-slate-100 rounded w-48" />
                  </div>
                  <div className="h-4 bg-slate-200 rounded w-24" />
                </div>
              ))}
            </div>
          ) : visibleTransactions.length === 0 ? (
            <div className="py-16 px-6 text-center">
              <ReceiptText className="w-9 h-9 text-slate-300 mx-auto" />
              <h3 className="mt-3 text-base font-semibold text-slate-900">
                No transactions match your filters
              </h3>
              <p className="mt-1 text-sm text-slate-500 max-w-md mx-auto">
                Bookings, POS add-on purchases, and wristband top-ups appear here automatically as
                soon as they are created.
              </p>
              <div className="mt-5 flex items-center justify-center gap-2.5">
                {(searchQuery || typeFilter !== 'all' || datePreset !== 'all' || statusFilter !== 'all') && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery('');
                      setTypeFilter('all');
                      setDatePreset('all');
                      setStatusFilter('all');
                    }}
                    className="px-4 py-2 rounded-lg border border-slate-200 text-sm font-medium text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer"
                  >
                    Reset Filters
                  </button>
                )}
                {canAccessBookings && onNavigateMenu && (
                  <button
                    type="button"
                    onClick={() => onNavigateMenu('bookings')}
                    className="px-4 py-2 rounded-lg bg-teal-700 text-white text-sm font-semibold hover:bg-teal-800 transition-colors cursor-pointer"
                  >
                    Go to Bookings
                  </button>
                )}
              </div>
            </div>
          ) : (
            <table className="w-full table-fixed border-collapse text-left">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-semibold text-slate-500">
                  <th className="py-3 pl-5 pr-3 w-[22%] sm:w-[20%]">Reference</th>
                  <th className="py-3 px-3 w-[18%] hidden md:table-cell">Type</th>
                  <th className="py-3 px-3 w-[38%] sm:w-[34%]">Guest &amp; Summary</th>
                  <th className="py-3 px-3 w-[16%] hidden sm:table-cell">Status</th>
                  <th className="py-3 pl-3 pr-5 w-[24%] sm:w-[20%] text-right">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {visibleTransactions.map((tx) => (
                  <tr
                    key={tx.id}
                    onClick={() => setSelectedTx(tx)}
                    className="hover:bg-slate-50/80 transition-colors cursor-pointer group"
                  >
                    {/* Reference & Date */}
                    <td className="py-3.5 pl-5 pr-3 align-top">
                      <div className="font-semibold text-slate-900 tabular-nums truncate group-hover:text-teal-700 transition-colors">
                        {tx.reference}
                      </div>
                      <div className="text-xs text-slate-500 tabular-nums mt-0.5 truncate">
                        {tx.displayDateTime}
                      </div>
                    </td>

                    {/* Type & Payment */}
                    <td className="py-3.5 px-3 align-top hidden md:table-cell">
                      <div
                        className={`text-xs font-semibold ${
                          tx.kind === 'topup'
                            ? 'text-slate-600'
                            : tx.kind === 'refund'
                            ? 'text-rose-700'
                            : tx.kind === 'pos'
                            ? 'text-teal-700'
                            : 'text-slate-900'
                        }`}
                      >
                        {typeLabel(tx.kind)}
                      </div>
                      <div className="text-xs text-slate-500 mt-0.5 truncate">
                        {tx.paymentMethod}
                      </div>
                    </td>

                    {/* Guest & Summary */}
                    <td className="py-3.5 px-3 align-top">
                      <div className="font-medium text-slate-900 truncate">
                        {tx.guestName}
                        {tx.bandCode && (
                          <span className="text-xs font-normal text-slate-500 tabular-nums">
                            {' '}
                            · {tx.bandCode}
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-500 mt-0.5 truncate">
                        {tx.summary}
                      </div>
                      <div className="text-xs text-slate-400 mt-0.5 md:hidden truncate">
                        {typeLabel(tx.kind)} · {tx.statusLabel}
                      </div>
                    </td>

                    {/* Status */}
                    <td className="py-3.5 px-3 align-top hidden sm:table-cell">
                      <span className={`text-xs font-semibold ${statusTextClass(tx.statusTone)}`}>
                        {tx.statusLabel}
                      </span>
                      {tx.operatorOrAgent && (
                        <div className="text-xs text-slate-400 mt-0.5 truncate">
                          {tx.operatorOrAgent}
                        </div>
                      )}
                    </td>

                    {/* Amount & Accounting Classification */}
                    <td className="py-3.5 pl-3 pr-5 align-top text-right">
                      <div
                        className={`font-semibold tabular-nums ${
                          tx.accountingClass === 'excluded'
                            ? 'text-slate-400 line-through'
                            : tx.accountingClass === 'refund'
                            ? 'text-rose-700'
                            : tx.accountingClass === 'deposit'
                            ? 'text-slate-700'
                            : 'text-slate-900'
                        }`}
                      >
                        {tx.accountingClass === 'refund' ? `-${formatIDR(tx.amountIdr)}` : formatIDR(tx.amountIdr)}
                      </div>
                      <div
                        className={`text-xs mt-0.5 ${
                          tx.accountingClass === 'unearned' ? 'text-amber-700 font-medium' : 'text-slate-500'
                        }`}
                      >
                        {tx.accountingClass === 'deposit'
                          ? 'Deposit In'
                          : tx.accountingClass === 'refund'
                          ? 'Refund Out'
                          : tx.accountingClass === 'unearned'
                          ? 'Pending Redeem'
                          : tx.accountingClass === 'excluded'
                          ? 'Excluded'
                          : 'Earned Revenue'}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        {/* Footer Count */}
        {!isLoading && visibleTransactions.length > 0 && (
          <div className="px-5 py-3 border-t border-slate-100 bg-slate-50/50 flex items-center justify-between text-xs text-slate-500 tabular-nums">
            <span>
              Showing {visibleTransactions.length} transaction
              {visibleTransactions.length === 1 ? '' : 's'}
            </span>
            <span>Click any row to inspect receipt &amp; accounting details</span>
          </div>
        )}
      </div>

      {/* Progressive Disclosure Details Drawer */}
      {selectedTx && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-slate-900/40 backdrop-blur-[1px]"
          onClick={() => setSelectedTx(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Transaction details ${selectedTx.reference}`}
            className="w-full max-w-lg bg-white h-full border-l border-slate-200 shadow-xl flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Drawer Header */}
            <div className="px-6 py-5 border-b border-slate-200 flex items-start justify-between gap-4">
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-xs text-slate-500">
                  <span>{typeLabel(selectedTx.kind)}</span>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">{selectedTx.displayDateTime}</span>
                </div>
                <div className="mt-1 flex items-center gap-2">
                  <h2 className="text-lg font-bold text-slate-900 tabular-nums truncate">
                    {selectedTx.reference}
                  </h2>
                  <button
                    type="button"
                    onClick={() => handleCopyRef(selectedTx.reference)}
                    title="Copy reference"
                    className="p-1.5 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
                  >
                    {copiedRef === selectedTx.reference ? (
                      <Check className="w-3.5 h-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedTx(null)}
                aria-label="Close details drawer"
                className="p-2 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Drawer Body */}
            <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6">
              {/* Amount & Accounting Classification Summary */}
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="text-xs font-medium text-slate-500">Total Amount</span>
                  <span className={`text-xs font-semibold ${statusTextClass(selectedTx.statusTone)}`}>
                    {selectedTx.statusLabel}
                  </span>
                </div>
                <div className="mt-1 text-2xl font-bold text-slate-900 tabular-nums">
                  {selectedTx.accountingClass === 'refund'
                    ? `-${formatIDR(selectedTx.amountIdr)}`
                    : formatIDR(selectedTx.amountIdr)}
                </div>
                <div className="mt-2 pt-2 border-t border-slate-200/80 text-xs text-slate-600">
                  {selectedTx.accountingClass === 'deposit' ? (
                    <span>
                      <strong className="text-slate-900">Accounting treatment:</strong> Recorded as
                      Guest Wristband Deposit (Liability 2-00-02). Not counted as Revenue until
                      points are spent and redeemed.
                    </span>
                  ) : selectedTx.accountingClass === 'refund' ? (
                    <span>
                      <strong className="text-slate-900">Accounting treatment:</strong> Settles
                      remaining Guest Wristband Deposit (Liability 2-00-02) upon band return.
                      Reduces Net Point Deposits — does not reduce Earned Revenue.
                    </span>
                  ) : selectedTx.accountingClass === 'excluded' ? (
                    <span>
                      <strong className="text-slate-900">Accounting treatment:</strong> Excluded
                      from Revenue and Cash Refund totals (cancelled, voided, or forfeited).
                    </span>
                  ) : selectedTx.kind === 'booking' ? (
                    <span>
                      <strong className="text-slate-900">Accounting treatment:</strong> Recorded as
                      single bundled Booking / Package Revenue.
                    </span>
                  ) : selectedTx.accountingClass === 'unearned' ? (
                    <span>
                      <strong className="text-slate-900">Accounting treatment:</strong> Unearned
                      Add-On Sale (2-00-05) awaiting field redemption. Earned so far:{' '}
                      <strong className="text-slate-900 tabular-nums">
                        {formatIDR(selectedTx.recognizedRevenueIdr || 0)}
                      </strong>{' '}
                      · Pending:{' '}
                      <strong className="text-amber-700 tabular-nums">
                        {formatIDR(selectedTx.pendingRevenueIdr || 0)}
                      </strong>
                      .
                    </span>
                  ) : (
                    <span>
                      <strong className="text-slate-900">Accounting treatment:</strong> Redeemed
                      Add-On Sale — fully recognized as Division Revenue.
                    </span>
                  )}
                </div>
              </div>

              {selectedTx.kind === 'pos' && selectedTx.syncMismatch && !isAgent && (
                <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 flex items-center justify-between gap-3">
                  <div className="text-xs text-amber-900">
                    <div className="font-semibold">Wristband redemption out of sync</div>
                    <div className="mt-0.5 text-amber-800 tabular-nums">
                      Order record shows {selectedTx.storedRedeemedUnits || 0} redeemed, but
                      wristband shows {selectedTx.redeemedUnits || 0} of {selectedTx.totalUnits || 1}.
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleSyncPosRedeem(selectedTx)}
                    disabled={Boolean(syncingKey)}
                    className="px-3 py-1.5 rounded-lg bg-amber-700 hover:bg-amber-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-60"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${syncingKey === selectedTx.id ? 'animate-spin' : ''}`} />
                    Sync
                  </button>
                </div>
              )}

              {/* Key Metadata Grid */}
              <div className="grid grid-cols-2 gap-4 text-sm">
                <div>
                  <div className="text-xs text-slate-500">Guest</div>
                  <div className="font-medium text-slate-900 mt-0.5">{selectedTx.guestName}</div>
                  {selectedTx.guestPhone && (
                    <div className="text-xs text-slate-500 tabular-nums mt-0.5">
                      {selectedTx.guestPhone}
                    </div>
                  )}
                </div>
                <div>
                  <div className="text-xs text-slate-500">Payment Method</div>
                  <div className="font-medium text-slate-900 mt-0.5">{selectedTx.paymentMethod}</div>
                </div>
                {selectedTx.bandCode && (
                  <div>
                    <div className="text-xs text-slate-500">Wristband</div>
                    <div className="font-medium text-slate-900 tabular-nums mt-0.5">
                      {selectedTx.bandCode}
                    </div>
                  </div>
                )}
                {selectedTx.operatorOrAgent && (
                  <div>
                    <div className="text-xs text-slate-500">
                      {selectedTx.kind === 'booking' ? 'Agent / Source' : 'Staff / Operator'}
                    </div>
                    <div className="font-medium text-slate-900 mt-0.5 truncate">
                      {selectedTx.operatorOrAgent}
                    </div>
                  </div>
                )}
                {selectedTx.scheduledDate && (
                  <div>
                    <div className="text-xs text-slate-500">Scheduled Date</div>
                    <div className="font-medium text-slate-900 tabular-nums mt-0.5">
                      {selectedTx.scheduledDate}
                    </div>
                  </div>
                )}
                {selectedTx.paxLabel && (
                  <div>
                    <div className="text-xs text-slate-500">Participants</div>
                    <div className="font-medium text-slate-900 tabular-nums mt-0.5">
                      {selectedTx.paxLabel}
                    </div>
                  </div>
                )}
                {(selectedTx.kind === 'topup' || selectedTx.kind === 'refund') &&
                  selectedTx.pointsDelta !== undefined && (
                    <div>
                      <div className="text-xs text-slate-500">
                        {selectedTx.kind === 'refund' ? 'Points Settled' : 'Points Added'}
                      </div>
                      <div
                        className={`font-semibold tabular-nums mt-0.5 inline-flex items-center gap-1 ${
                          selectedTx.kind === 'refund' ? 'text-rose-700' : 'text-teal-700'
                        }`}
                      >
                        <Coins className="w-3.5 h-3.5" />
                        {selectedTx.pointsDelta > 0 ? '+' : ''}
                        {selectedTx.pointsDelta.toLocaleString('id-ID')} Pts
                      </div>
                    </div>
                  )}
                {(selectedTx.kind === 'topup' || selectedTx.kind === 'refund') &&
                  selectedTx.balanceAfter !== undefined && (
                    <div>
                      <div className="text-xs text-slate-500">
                        {selectedTx.kind === 'refund' ? 'Balance After Return' : 'Balance After Top-Up'}
                      </div>
                      <div className="font-medium text-slate-900 tabular-nums mt-0.5">
                        {selectedTx.balanceAfter.toLocaleString('id-ID')} Pts
                      </div>
                    </div>
                  )}
              </div>

              {/* Booking Details & Bundled Inclusions (No per-item prices for bundled packages) */}
              {selectedTx.kind === 'booking' && (
                <div className="space-y-2.5 pt-2 border-t border-slate-100">
                  <h3 className="text-xs font-semibold text-slate-500">Package / Tour</h3>
                  <div className="text-sm font-semibold text-slate-900">{selectedTx.summary}</div>
                  {selectedTx.bundledInclusions && selectedTx.bundledInclusions.length > 0 && (
                    <div className="pt-2">
                      <div className="text-xs text-slate-500 mb-1.5">
                        Included in package bundle (single package rate)
                      </div>
                      <ul className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
                        {selectedTx.bundledInclusions.map((inc, i) => (
                          <li
                            key={i}
                            className="px-3.5 py-2 text-sm text-slate-700 flex items-center justify-between"
                          >
                            <span>{inc}</span>
                            <span className="text-xs text-slate-400">Included</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}

              {/* POS Line Items Breakdown */}
              {selectedTx.kind === 'pos' && (
                <div className="space-y-2.5 pt-2 border-t border-slate-100">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-semibold text-slate-500">Purchased Items</h3>
                    {typeof selectedTx.totalUnits === 'number' && selectedTx.totalUnits > 0 && (
                      <span className="text-xs text-slate-500 tabular-nums">
                        Redeemed {selectedTx.redeemedUnits || 0} of {selectedTx.totalUnits} units
                      </span>
                    )}
                  </div>
                  {selectedTx.posItems && selectedTx.posItems.length > 0 ? (
                    <div className="border border-slate-200 rounded-lg divide-y divide-slate-100">
                      {selectedTx.posItems.map((item, idx) => (
                        <div
                          key={idx}
                          className="px-3.5 py-2.5 flex items-center justify-between gap-3 text-sm"
                        >
                          <div className="min-w-0">
                            <div className="font-medium text-slate-900 truncate">{item.name}</div>
                            <div className="text-xs text-slate-500 tabular-nums">
                              {item.qty} x {formatIDR(item.unitPrice)}
                              {item.categoryKey ? ` · ${item.categoryKey}` : ''}
                            </div>
                          </div>
                          <div className="font-semibold text-slate-900 tabular-nums shrink-0">
                            {formatIDR(item.subtotal)}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-sm text-slate-500">{selectedTx.summary}</p>
                  )}
                </div>
              )}

              {/* Top-Up / Refund Receipt Note */}
              {(selectedTx.kind === 'topup' || selectedTx.kind === 'refund') && selectedTx.receiptNote && (
                <div className="pt-2 border-t border-slate-100">
                  <div className="text-xs text-slate-500">Counter Note</div>
                  <p className="text-sm text-slate-700 mt-1">{selectedTx.receiptNote}</p>
                </div>
              )}
            </div>

            {/* Drawer Footer Actions */}
            <div className="px-6 py-4 border-t border-slate-200 bg-slate-50/60 flex items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => setSelectedTx(null)}
                className="px-4 py-2 rounded-lg border border-slate-200 bg-white text-sm font-medium text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer"
              >
                Close
              </button>

              {selectedTx.kind === 'booking' && selectedTx.bookingObj && onOpenBooking && (
                <button
                  type="button"
                  onClick={() => {
                    const b = selectedTx.bookingObj!;
                    setSelectedTx(null);
                    onOpenBooking(b);
                  }}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-teal-700 text-white text-sm font-semibold hover:bg-teal-800 transition-colors cursor-pointer"
                >
                  Open Booking Record
                  <ArrowUpRight className="w-4 h-4" />
                </button>
              )}

              {selectedTx.kind === 'pos' && canAccessPos && onNavigateMenu && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedTx(null);
                    onNavigateMenu('plugin-pos');
                  }}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-teal-700 text-white text-sm font-semibold hover:bg-teal-800 transition-colors cursor-pointer"
                >
                  Go to Point of Sales
                  <ExternalLink className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
