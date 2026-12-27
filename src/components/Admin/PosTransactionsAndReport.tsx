import React, { useEffect, useMemo, useState } from 'react';
import { collection, limit, onSnapshot, query } from 'firebase/firestore';
import {
  AlertCircle,
  Banknote,
  BarChart3,
  Calendar,
  Check,
  CheckCircle2,
  Coins,
  Compass,
  Download,
  FileSpreadsheet,
  FileText,
  Receipt,
  ScanLine,
  Search,
  Ship,
  Store,
  User,
  Users,
  Utensils,
  Wallet,
  Waves,
} from 'lucide-react';
import { db } from '../../lib/firebase';
import { CategoryModuleKey, CATEGORY_MODULE_BY_KEY } from '../../lib/categoryModules';
import {
  exportStaffReportToExcel,
  exportStaffReportToPdf,
  RedeemTrackerExportRow,
  StaffLedgerEntry,
  StaffLedgerEntryType,
  StaffReportSummary,
  UnredeemedBandExportRow,
} from '../../lib/posStaffReportExport';
import { todayLocalYmd } from '../../lib/erpBlueprintEngine';
import {
  BandRedeemTrackerRecord,
  NOT_REDEEMED_REASONS,
  NotRedeemedReason,
} from './nfcHubHelpers';
import PosShiftZReport from './PosShiftZReport';

interface PosTransactionsAndReportProps {
  mode: 'stats' | 'transactions' | 'report';
  staffEmail: string;
  staffDisplayName?: string;
  companyName?: string;
  stationDefaultLabel?: string;
  canViewAllStaff?: boolean;
  enableCashDrawer?: boolean;
  categoryFilter?: CategoryModuleKey | null;
  roleLabel?: string;
  bandRedeemRecords?: BandRedeemTrackerRecord[];
  onSaveNotRedeemedReason?: (
    bandDocId: string,
    itemId: string,
    reason: NotRedeemedReason | '',
    note?: string
  ) => Promise<void>;
  onSelectBandCode?: (bandCode: string) => void;
}

type DatePreset = 'today' | 'yesterday' | '7d' | 'month' | 'all' | 'custom';
type TypeFilter = 'ALL' | StaffLedgerEntryType;

const formatIDR = (val: number) => `Rp ${Math.round(Number(val || 0)).toLocaleString('id-ID')}`;

function toLocalYmd(input: any): string {
  if (!input) return todayLocalYmd();
  if (typeof input === 'string') {
    if (/^\d{4}-\d{2}-\d{2}/.test(input)) return input.slice(0, 10);
    const d = new Date(input);
    if (!Number.isNaN(d.getTime())) {
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
        d.getDate()
      ).padStart(2, '0')}`;
    }
  }
  if (typeof input?.toDate === 'function') {
    const d: Date = input.toDate();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
      d.getDate()
    ).padStart(2, '0')}`;
  }
  return todayLocalYmd();
}

function toIsoStringSafe(input: any): string {
  if (!input) return '';
  if (typeof input === 'string') return input;
  if (typeof input?.toDate === 'function') {
    try {
      return input.toDate().toISOString();
    } catch {
      return '';
    }
  }
  return '';
}

function getOffsetYmd(daysAgo: number): string {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}`;
}

export default function PosTransactionsAndReport({
  mode,
  staffEmail,
  staffDisplayName,
  companyName = 'Caspla Bali Group',
  stationDefaultLabel = 'Main Counter POS',
  canViewAllStaff = false,
  enableCashDrawer = true,
  categoryFilter = null,
  roleLabel,
  bandRedeemRecords = [],
  onSaveNotRedeemedReason,
  onSelectBandCode,
}: PosTransactionsAndReportProps) {
  const [posOrders, setPosOrders] = useState<any[]>([]);
  const [nfcTxs, setNfcTxs] = useState<any[]>([]);
  const [rfidLogs, setRfidLogs] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [reportSubTab, setReportSubTab] = useState<'shift' | 'period'>(
    enableCashDrawer ? 'shift' : 'period'
  );

  const [datePreset, setDatePreset] = useState<DatePreset>('today');
  const [customFrom, setCustomFrom] = useState(todayLocalYmd());
  const [customTo, setCustomTo] = useState(todayLocalYmd());
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('ALL');
  const [searchTerm, setSearchTerm] = useState('');
  const [staffScope, setStaffScope] = useState<'mine' | 'all'>(canViewAllStaff ? 'all' : 'mine');
  const [divisionOnly, setDivisionOnly] = useState<boolean>(Boolean(categoryFilter));
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const [unredeemedFilter, setUnredeemedFilter] = useState<'all' | 'missing' | 'tagged'>('all');
  const [savingReasonKey, setSavingReasonKey] = useState<string | null>(null);
  const [savedReasonKey, setSavedReasonKey] = useState<string | null>(null);
  const [draftNotes, setDraftNotes] = useState<Record<string, string>>({});

  useEffect(() => {
    setDivisionOnly(Boolean(categoryFilter));
  }, [categoryFilter]);

  useEffect(() => {
    if (!enableCashDrawer && reportSubTab === 'shift') {
      setReportSubTab('period');
    }
  }, [enableCashDrawer, reportSubTab]);

  useEffect(() => {
    let loaded = 0;
    const markLoaded = () => {
      loaded += 1;
      if (loaded >= 2) setLoading(false);
    };

    const unsubPos = onSnapshot(
      query(collection(db, 'pos_orders'), limit(400)),
      (snap) => {
        setPosOrders(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) })));
        markLoaded();
      },
      () => markLoaded()
    );

    const unsubNfc = onSnapshot(
      query(collection(db, 'nfc_transactions'), limit(400)),
      (snap) => {
        setNfcTxs(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) })));
        markLoaded();
      },
      () => markLoaded()
    );

    const unsubLogs = onSnapshot(
      query(collection(db, 'rfid_logs'), limit(400)),
      (snap) => {
        setRfidLogs(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) })));
        markLoaded();
      },
      () => markLoaded()
    );

    return () => {
      unsubPos();
      unsubNfc();
      unsubLogs();
    };
  }, []);

  // Merge POS orders, Top-Ups, and Redemptions into a unified chronological ledger
  const allEntries = useMemo<StaffLedgerEntry[]>(() => {
    const list: StaffLedgerEntry[] = [];

    posOrders.forEach((o) => {
      const ts = toIsoStringSafe(o.createdAt || o.timestamp);
      const itemsArr = Array.isArray(o.items) ? o.items : [];
      const summary =
        itemsArr.length > 0
          ? itemsArr
              .map((it: any) => `${it.qty || it.quantity || 1}× ${it.name || it.title || 'Item'}`)
              .join(', ')
          : o.summary || 'POS Order';
      const firstCat =
        itemsArr[0]?.categoryKey || itemsArr[0]?.category || o.stationLabel || 'POS';
      const tender =
        o.paymentMethod ||
        (o.paymentTender === 'band_points'
          ? 'Band Points'
          : o.paymentTender === 'cash'
          ? 'Cash (IDR)'
          : o.paymentTender === 'qris'
          ? 'QRIS'
          : o.paymentTender === 'card'
          ? 'Card / EDC'
          : 'POS');
      const totalIdr = Number(o.totalAmountIdr ?? o.totalAmount ?? o.total ?? 0);
      const totalPts = Number(o.totalPoints ?? 0);

      list.push({
        id: `pos_${o.id}`,
        timestamp: ts,
        dateYmd: toLocalYmd(o.date || ts),
        type: 'POS_SALE',
        refCode: o.orderRef || o.refCode || `POS-${String(o.id).slice(-5).toUpperCase()}`,
        guestName: o.guestName || o.customerName || 'Guest',
        bandCode: o.bandCode || o.rfidUid || '',
        summary,
        category: String(firstCat).toUpperCase(),
        paymentMethod: tender,
        amountIdr: totalIdr,
        pointsDelta: tender === 'Band Points' ? -Math.abs(totalPts) : 0,
        operatorEmail: o.staffEmail || o.operatorEmail || o.createdBy || '',
        stationLabel: o.stationLabel || 'Counter POS',
        status: o.status || 'completed',
      });
    });

    nfcTxs
      .filter((t) => {
        const type = String(t.type || '').toUpperCase();
        return type === 'TOP_UP' || type === 'TOPUP' || type === 'POINTS_TOPUP';
      })
      .forEach((t) => {
        const ts = toIsoStringSafe(t.createdAt || t.serverCreatedAt || t.timestamp);
        const pts = Number(t.pointsDelta ?? t.points ?? 0);
        const idr = Number(t.amountIdr ?? t.amount ?? pts * 1000);
        list.push({
          id: `top_${t.id}`,
          timestamp: ts,
          dateYmd: toLocalYmd(ts),
          type: 'TOP_UP',
          refCode: t.refCode || `TOP-${String(t.id).slice(-5).toUpperCase()}`,
          guestName: t.guestName || 'Guest',
          bandCode: t.bandCode || t.uid || '',
          summary: `Top Up +${pts.toLocaleString()} Pts${t.receiptNote ? ` (${t.receiptNote})` : ''}`,
          category: 'TOP UP',
          paymentMethod: t.paymentMethod || 'Cash (IDR)',
          amountIdr: idr,
          pointsDelta: Math.abs(pts),
          operatorEmail: t.operatorEmail || t.staffEmail || '',
          stationLabel: 'Counter Top-Up',
          status: 'posted',
        });
      });

    rfidLogs
      .filter((l) => {
        const cat = String(l.category || '').toLowerCase();
        const act = String(l.action || '').toLowerCase();
        return cat !== 'topup' && (act.includes('redeem') || l.source === 'package' || l.source === 'pos_addon');
      })
      .forEach((l) => {
        const ts = toIsoStringSafe(l.timestamp || l.createdAt);
        list.push({
          id: `red_${l.id}`,
          timestamp: ts,
          dateYmd: toLocalYmd(ts),
          type: 'REDEEM',
          refCode: l.bandCode || `RED-${String(l.id).slice(-5).toUpperCase()}`,
          guestName: l.guestName || 'Guest',
          bandCode: l.bandCode || l.uid || '',
          summary: String(l.action || 'Item Redeemed').replace(/^Redeemed\s*(\([^)]*\))?:\s*/i, ''),
          category: String(l.category || 'REDEEM').toUpperCase(),
          paymentMethod: l.source === 'pos_addon' ? 'Add-On Ticket' : 'Package Included',
          amountIdr: Number(l.amount || 0),
          pointsDelta: 0,
          operatorEmail: l.operatorEmail || l.staffEmail || '',
          stationLabel: l.location || 'Redeem Station',
          status: l.status || 'success',
        });
      });

    return list.sort((a, b) => (b.timestamp || b.dateYmd).localeCompare(a.timestamp || a.dateYmd));
  }, [posOrders, nfcTxs, rfidLogs]);

  const dateBounds = useMemo(() => {
    const today = todayLocalYmd();
    if (datePreset === 'today') return { from: today, to: today, label: `Today (${today})` };
    if (datePreset === 'yesterday') {
      const y = getOffsetYmd(1);
      return { from: y, to: y, label: `Yesterday (${y})` };
    }
    if (datePreset === '7d') {
      const f = getOffsetYmd(6);
      return { from: f, to: today, label: `${f} to ${today}` };
    }
    if (datePreset === 'month') {
      const f = `${today.slice(0, 7)}-01`;
      return { from: f, to: today, label: `${f} to ${today}` };
    }
    if (datePreset === 'custom') {
      return {
        from: customFrom || today,
        to: customTo || today,
        label: `${customFrom || today} to ${customTo || today}`,
      };
    }
    return { from: '', to: '', label: 'All Recorded Dates' };
  }, [datePreset, customFrom, customTo]);

  const filteredEntries = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    const myEmail = staffEmail.trim().toLowerCase();
    const activeCatUpper = divisionOnly && categoryFilter ? categoryFilter.toUpperCase() : null;

    return allEntries.filter((e) => {
      if (dateBounds.from && e.dateYmd < dateBounds.from) return false;
      if (dateBounds.to && e.dateYmd > dateBounds.to) return false;
      if (staffScope === 'mine' && myEmail && mode !== 'stats') {
        const op = (e.operatorEmail || '').trim().toLowerCase();
        if (op && op !== myEmail) return false;
      }
      if (activeCatUpper) {
        const eCat = String(e.category || '').toUpperCase();
        const eSum = String(e.summary || '').toLowerCase();
        const eLoc = String(e.stationLabel || '').toLowerCase();
        const isWatersportBoat =
          /banana|donut|doughnut|flyfish|fly\s*fish|flying\s*fish|sofa\s*boat|tube\s*boat|glass\s*bottom|jetski|jet\s*ski|snorkel|kayak|canoe|diving|parasail|seawalker/.test(eSum) ||
          eLoc.includes('watersport');
        const matchesCat =
          (activeCatUpper === 'BOAT' &&
            !isWatersportBoat &&
            (eCat === 'BOAT' || eSum.includes('boat') || eSum.includes('penida') || eLoc.includes('boat'))) ||
          (activeCatUpper === 'FNB' &&
            (eCat === 'FNB' || eCat === 'MEAL' || eLoc.includes('f&b') || eSum.includes('lunch') || eSum.includes('buffet'))) ||
          (activeCatUpper === 'WATERSPORT' &&
            (eCat === 'WATERSPORT' || isWatersportBoat)) ||
          (activeCatUpper === 'TOUR' &&
            (eCat === 'TOUR' || eCat === 'PACKAGE' || eLoc.includes('tour') || /tour|island|kelingking|diamond|broken|angel/.test(eSum)));
        if (!matchesCat) return false;
      }
      if ((mode === 'stats' || !enableCashDrawer) && e.type !== 'REDEEM') return false;
      if (mode === 'transactions' && typeFilter !== 'ALL' && e.type !== typeFilter) return false;
      if (q) {
        return (
          e.refCode.toLowerCase().includes(q) ||
          e.guestName.toLowerCase().includes(q) ||
          e.bandCode.toLowerCase().includes(q) ||
          e.summary.toLowerCase().includes(q) ||
          e.paymentMethod.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [allEntries, dateBounds, staffScope, staffEmail, divisionOnly, categoryFilter, enableCashDrawer, mode, typeFilter, searchTerm]);

  const redeemStats = useMemo(() => {
    const redeemEntries = filteredEntries.filter((e) => e.type === 'REDEEM');
    let departBoatCount = 0;
    let returnBoatCount = 0;
    let watersportCount = 0;
    let tourCount = 0;
    let fnbCount = 0;
    let addonRedeemCount = 0;
    const uniqueBands = new Set<string>();
    const itemCounts = new Map<string, { label: string; category: string; count: number }>();
    const divCounts = new Map<string, number>();

    redeemEntries.forEach((e) => {
      if (e.bandCode) uniqueBands.add(e.bandCode);
      const cat = String(e.category || 'OTHER').toUpperCase();
      const lower = String(e.summary || '').toLowerCase();
      if (e.paymentMethod === 'Add-On Ticket') addonRedeemCount += 1;

      if (
        cat === 'BOAT' ||
        lower.includes('bali - nusa penida') ||
        lower.includes('nusa penida - bali') ||
        lower.includes('depart') ||
        lower.includes('return boat')
      ) {
        if (lower.includes('return') || lower.includes('nusa penida - bali') || lower.includes('penida → bali')) {
          returnBoatCount += 1;
        } else {
          departBoatCount += 1;
        }
        divCounts.set('BOAT', (divCounts.get('BOAT') || 0) + 1);
      } else if (cat === 'WATERSPORT') {
        watersportCount += 1;
        divCounts.set('WATERSPORT', (divCounts.get('WATERSPORT') || 0) + 1);
      } else if (cat === 'FNB' || cat === 'MEAL') {
        fnbCount += 1;
        divCounts.set('F&B', (divCounts.get('F&B') || 0) + 1);
      } else if (cat === 'TOUR' || cat === 'PACKAGE') {
        tourCount += 1;
        divCounts.set('TOUR', (divCounts.get('TOUR') || 0) + 1);
      } else {
        divCounts.set(cat, (divCounts.get(cat) || 0) + 1);
      }

      const cleanLabel = e.summary.trim() || 'Redeemed Item';
      const cur = itemCounts.get(cleanLabel) || { label: cleanLabel, category: cat, count: 0 };
      cur.count += 1;
      itemCounts.set(cleanLabel, cur);
    });

    const totalRedeems = redeemEntries.length;
    const topItems = Array.from(itemCounts.values()).sort((a, b) => b.count - a.count);
    const divisions = Array.from(divCounts.entries())
      .map(([division, count]) => ({
        division,
        count,
        pct: totalRedeems > 0 ? Math.round((count / totalRedeems) * 100) : 0,
      }))
      .sort((a, b) => b.count - a.count);

    return {
      totalRedeems,
      uniqueGuests: uniqueBands.size,
      departBoatCount,
      returnBoatCount,
      boatTotal: departBoatCount + returnBoatCount,
      watersportCount,
      tourCount,
      fnbCount,
      addonRedeemCount,
      topItems,
      divisions,
    };
  }, [filteredEntries]);

  // Filter bandRedeemRecords by selected period and division for Redeem Tracker & Unredeemed Bands
  const filteredBandRecords = useMemo(() => {
    const activeCatKey = divisionOnly && categoryFilter ? categoryFilter : null;
    return bandRedeemRecords.filter((rec) => {
      if (activeCatKey && rec.categoryKey !== activeCatKey) return false;
      const redeemedYmd = rec.isRedeemed && rec.redeemedAt ? toLocalYmd(rec.redeemedAt) : '';
      const inRange = (ymd: string) => {
        if (!ymd) return false;
        if (dateBounds.from && ymd < dateBounds.from) return false;
        if (dateBounds.to && ymd > dateBounds.to) return false;
        return true;
      };
      if (!dateBounds.from && !dateBounds.to) return true;
      return inRange(rec.serviceDateYmd) || (redeemedYmd ? inRange(redeemedYmd) : false);
    });
  }, [bandRedeemRecords, divisionOnly, categoryFilter, dateBounds]);

  const redeemTrackerRows = useMemo<RedeemTrackerExportRow[]>(() => {
    const map = new Map<string, RedeemTrackerExportRow>();
    filteredBandRecords.forEach((rec) => {
      const existing = map.get(rec.itemLabel) || {
        itemLabel: rec.itemLabel,
        category: rec.categoryLabel,
        toRedeem: 0,
        redeemed: 0,
        remaining: 0,
      };
      existing.toRedeem += 1;
      if (rec.isRedeemed) existing.redeemed += 1;
      else existing.remaining += 1;
      map.set(rec.itemLabel, existing);
    });
    return Array.from(map.values()).sort(
      (a, b) => b.toRedeem - a.toRedeem || a.itemLabel.localeCompare(b.itemLabel)
    );
  }, [filteredBandRecords]);

  const trackerTotals = useMemo(() => {
    const toRedeem = redeemTrackerRows.reduce((s, r) => s + r.toRedeem, 0);
    const redeemed = redeemTrackerRows.reduce((s, r) => s + r.redeemed, 0);
    const remaining = redeemTrackerRows.reduce((s, r) => s + r.remaining, 0);
    return { toRedeem, redeemed, remaining };
  }, [redeemTrackerRows]);

  const unredeemedBandRecords = useMemo(() => {
    return filteredBandRecords
      .filter((r) => !r.isRedeemed)
      .sort(
        (a, b) =>
          b.serviceDateYmd.localeCompare(a.serviceDateYmd) ||
          a.itemLabel.localeCompare(b.itemLabel) ||
          a.guestName.localeCompare(b.guestName)
      );
  }, [filteredBandRecords]);

  const visibleUnredeemedRecords = useMemo(() => {
    if (unredeemedFilter === 'missing') {
      return unredeemedBandRecords.filter((r) => !r.notRedeemedReason?.reason);
    }
    if (unredeemedFilter === 'tagged') {
      return unredeemedBandRecords.filter((r) => Boolean(r.notRedeemedReason?.reason));
    }
    return unredeemedBandRecords;
  }, [unredeemedBandRecords, unredeemedFilter]);

  const unredeemedReasonStats = useMemo(() => {
    const tagged = unredeemedBandRecords.filter((r) => Boolean(r.notRedeemedReason?.reason)).length;
    const missing = unredeemedBandRecords.length - tagged;
    return { total: unredeemedBandRecords.length, tagged, missing };
  }, [unredeemedBandRecords]);

  const handleReasonChange = async (
    rec: BandRedeemTrackerRecord,
    nextReason: NotRedeemedReason | '',
    explicitNote?: string
  ) => {
    if (!onSaveNotRedeemedReason) return;
    setSavingReasonKey(rec.key);
    try {
      const noteToSave =
        explicitNote !== undefined
          ? explicitNote
          : draftNotes[rec.key] ?? rec.notRedeemedReason?.note ?? '';
      await onSaveNotRedeemedReason(
        rec.bandDocId,
        rec.itemId,
        nextReason,
        nextReason ? noteToSave : ''
      );
      setSavedReasonKey(rec.key);
      window.setTimeout(() => {
        setSavedReasonKey((cur) => (cur === rec.key ? null : cur));
      }, 1800);
    } finally {
      setSavingReasonKey((cur) => (cur === rec.key ? null : cur));
    }
  };

  const reportSummary = useMemo<StaffReportSummary>(() => {
    let totalCashInIdr = 0;
    let totalPosSalesIdr = 0;
    let totalPosPointsUsed = 0;
    let totalTopUpIdr = 0;
    let totalTopUpPoints = 0;
    let posOrderCount = 0;
    let topUpCount = 0;
    let redeemCount = 0;

    const tenderMap = new Map<string, { count: number; amountIdr: number }>();
    const catMap = new Map<string, { count: number; amountIdr: number }>();

    filteredEntries.forEach((e) => {
      if (e.type === 'POS_SALE') {
        posOrderCount += 1;
        totalPosSalesIdr += e.amountIdr;
        const isPts = e.paymentMethod.toLowerCase().includes('point');
        if (isPts) {
          totalPosPointsUsed += Math.abs(e.pointsDelta || Math.round(e.amountIdr / 1000));
        } else {
          totalCashInIdr += e.amountIdr;
        }
        const tCur = tenderMap.get(e.paymentMethod) || { count: 0, amountIdr: 0 };
        tCur.count += 1;
        tCur.amountIdr += e.amountIdr;
        tenderMap.set(e.paymentMethod, tCur);

        const cCur = catMap.get(e.category || 'POS') || { count: 0, amountIdr: 0 };
        cCur.count += 1;
        cCur.amountIdr += e.amountIdr;
        catMap.set(e.category || 'POS', cCur);
      } else if (e.type === 'TOP_UP') {
        topUpCount += 1;
        totalTopUpIdr += e.amountIdr;
        totalCashInIdr += e.amountIdr;
        totalTopUpPoints += Math.abs(e.pointsDelta);

        const tCur = tenderMap.get(e.paymentMethod) || { count: 0, amountIdr: 0 };
        tCur.count += 1;
        tCur.amountIdr += e.amountIdr;
        tenderMap.set(e.paymentMethod, tCur);

        const cCur = catMap.get('TOP UP DEPOSIT') || { count: 0, amountIdr: 0 };
        cCur.count += 1;
        cCur.amountIdr += e.amountIdr;
        catMap.set('TOP UP DEPOSIT', cCur);
      } else {
        redeemCount += 1;
      }
    });

    const unredeemedBands: UnredeemedBandExportRow[] = unredeemedBandRecords.map((r) => ({
      serviceDateYmd: r.serviceDateYmd,
      bandCode: r.bandCode,
      guestName: r.guestName,
      itemLabel: r.itemLabel,
      category: r.categoryLabel,
      reason: r.notRedeemedReason?.reason || '',
      note: r.notRedeemedReason?.note || '',
      updatedBy: r.notRedeemedReason?.updatedBy || '',
    }));

    return {
      companyName,
      staffLabel:
        staffScope === 'all'
          ? roleLabel
            ? `${roleLabel} — All Station Staff`
            : 'All Counter & Station Staff'
          : `${staffDisplayName || staffEmail || 'Current Staff'} (${staffEmail})`,
      dateRangeLabel: dateBounds.label,
      generatedAtLabel: new Date().toLocaleString('en-GB'),
      isRedeemOnlyStation: !enableCashDrawer,
      totalCashInIdr,
      totalPosSalesIdr,
      totalPosPointsUsed,
      totalTopUpIdr,
      totalTopUpPoints,
      posOrderCount,
      topUpCount,
      redeemCount,
      tenderBreakdown: Array.from(tenderMap.entries())
        .map(([method, v]) => ({ method, ...v }))
        .sort((a, b) => b.amountIdr - a.amountIdr),
      categoryBreakdown: Array.from(catMap.entries())
        .map(([category, v]) => ({ category, ...v }))
        .sort((a, b) => b.amountIdr - a.amountIdr),
      redeemTracker: redeemTrackerRows,
      unredeemedBands,
    };
  }, [
    filteredEntries,
    companyName,
    staffScope,
    staffDisplayName,
    staffEmail,
    dateBounds.label,
    roleLabel,
    enableCashDrawer,
    redeemTrackerRows,
    unredeemedBandRecords,
  ]);

  const handleExportPdf = () => {
    exportStaffReportToPdf(reportSummary, filteredEntries);
    setExportNotice('PDF Staff Report downloaded.');
    window.setTimeout(() => setExportNotice(null), 2600);
  };

  const handleExportExcel = () => {
    exportStaffReportToExcel(reportSummary, filteredEntries);
    setExportNotice('Excel Staff Report (.xls) downloaded.');
    window.setTimeout(() => setExportNotice(null), 2600);
  };

  return (
    <div className="space-y-4">
      {/* Report Mode Sub-Navigation: Shift Open/Close Z-Report (Counter & F&B only) */}
      {mode === 'report' && enableCashDrawer && (
        <div className="inline-flex items-center p-1 rounded-xl bg-white border border-[#E2E8F0]">
          <button
            type="button"
            onClick={() => setReportSubTab('shift')}
            className={`px-3.5 py-2 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
              reportSubTab === 'shift'
                ? 'bg-[#0F766E] text-white'
                : 'text-[#475569] hover:text-[#0F172A]'
            }`}
          >
            Shift Open / Close (Z-Report)
          </button>
          <button
            type="button"
            onClick={() => setReportSubTab('period')}
            className={`px-3.5 py-2 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
              reportSubTab === 'period'
                ? 'bg-[#0F766E] text-white'
                : 'text-[#475569] hover:text-[#0F172A]'
            }`}
          >
            Redeem Tracker &amp; Period Report
          </button>
        </div>
      )}

      {mode === 'report' && enableCashDrawer && reportSubTab === 'shift' ? (
        <PosShiftZReport
          staffEmail={staffEmail}
          staffDisplayName={staffDisplayName}
          companyName={companyName}
          stationDefaultLabel={stationDefaultLabel}
          canViewAllStaff={canViewAllStaff}
          allEntries={allEntries}
        />
      ) : (
        <>
          {/* Top Toolbar */}
          <div className="bg-white border border-[#E2E8F0] rounded-2xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-[#0F172A] tracking-tight">
              {mode === 'stats'
                ? `Redeem Stats${roleLabel ? ` · ${roleLabel}` : ''}`
                : mode === 'report'
                ? enableCashDrawer
                  ? 'Staff Shift Report'
                  : `${roleLabel || 'Station'} Report`
                : `History${roleLabel ? ` · ${roleLabel}` : ''}`}
            </h2>
            <p className="text-xs text-[#64748B]">
              {mode === 'stats'
                ? `${redeemStats.totalRedeems.toLocaleString()} item${
                    redeemStats.totalRedeems === 1 ? '' : 's'
                  } redeemed · ${redeemStats.uniqueGuests.toLocaleString()} guest band${
                    redeemStats.uniqueGuests === 1 ? '' : 's'
                  } · ${dateBounds.label}`
                : mode === 'report'
                ? enableCashDrawer
                  ? `Cash handover, POS sales, top-ups & redemptions · ${dateBounds.label}`
                  : `Redemption summary & exportable log · ${dateBounds.label}`
                : `${filteredEntries.length} recorded event${
                    filteredEntries.length === 1 ? '' : 's'
                  } · ${dateBounds.label}`}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {categoryFilter && (
              <div className="inline-flex items-center p-0.5 rounded-xl bg-[#F1F5F9] border border-[#E2E8F0]">
                <button
                  type="button"
                  onClick={() => setDivisionOnly(true)}
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                    divisionOnly
                      ? 'bg-white text-[#0F766E] shadow-2xs'
                      : 'text-[#64748B] hover:text-[#0F172A]'
                  }`}
                >
                  {CATEGORY_MODULE_BY_KEY[categoryFilter]?.label || 'My Station'} Only
                </button>
                <button
                  type="button"
                  onClick={() => setDivisionOnly(false)}
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                    !divisionOnly
                      ? 'bg-white text-[#0F172A] shadow-2xs'
                      : 'text-[#64748B] hover:text-[#0F172A]'
                  }`}
                >
                  All Divisions
                </button>
              </div>
            )}

            {canViewAllStaff && mode !== 'stats' && (
              <div className="inline-flex items-center p-0.5 rounded-xl bg-[#F1F5F9] border border-[#E2E8F0]">
                <button
                  type="button"
                  onClick={() => setStaffScope('mine')}
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1 cursor-pointer transition-colors ${
                    staffScope === 'mine'
                      ? 'bg-white text-[#0F172A] shadow-2xs'
                      : 'text-[#64748B] hover:text-[#0F172A]'
                  }`}
                >
                  <User className="w-3.5 h-3.5" />
                  <span>My Shift</span>
                </button>
                <button
                  type="button"
                  onClick={() => setStaffScope('all')}
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1 cursor-pointer transition-colors ${
                    staffScope === 'all'
                      ? 'bg-white text-[#0F172A] shadow-2xs'
                      : 'text-[#64748B] hover:text-[#0F172A]'
                  }`}
                >
                  <Users className="w-3.5 h-3.5" />
                  <span>All Staff</span>
                </button>
              </div>
            )}

            {mode === 'report' && (
              <>
                <button
                  type="button"
                  onClick={handleExportExcel}
                  className="px-3.5 py-2 rounded-xl border border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] text-[#0F172A] text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <FileSpreadsheet className="w-4 h-4 text-[#0F766E]" />
                  <span>Export Excel</span>
                </button>
                <button
                  type="button"
                  onClick={handleExportPdf}
                  className="px-3.5 py-2 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <Download className="w-4 h-4" />
                  <span>Export PDF</span>
                </button>
              </>
            )}
          </div>
        </div>

        {/* Date Filter & Search Row */}
        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[#F1F5F9]">
          <div className="flex items-center gap-1 flex-wrap">
            {(
              [
                { id: 'today', label: 'Today' },
                { id: 'yesterday', label: 'Yesterday' },
                { id: '7d', label: '7 Days' },
                { id: 'month', label: 'This Month' },
                { id: 'custom', label: 'Custom' },
                { id: 'all', label: 'All' },
              ] as Array<{ id: DatePreset; label: string }>
            ).map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setDatePreset(p.id)}
                className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                  datePreset === p.id
                    ? 'bg-[#0F766E] text-white'
                    : 'bg-[#F1F5F9] text-[#475569] hover:bg-slate-200'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>

          {datePreset === 'custom' && (
            <div className="flex items-center gap-1.5 text-xs">
              <Calendar className="w-3.5 h-3.5 text-slate-400" />
              <input
                type="date"
                value={customFrom}
                onChange={(e) => setCustomFrom(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] text-xs font-medium"
              />
              <span className="text-slate-400">–</span>
              <input
                type="date"
                value={customTo}
                onChange={(e) => setCustomTo(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] text-xs font-medium"
              />
            </div>
          )}

          {mode === 'transactions' && (
            <div className="flex-1 min-w-[200px] flex items-center gap-2 ml-auto">
              <div className="relative flex-1">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="Search ref, guest, #BandCode, item..."
                  className="w-full pl-8 pr-3 py-1.5 text-xs border border-[#E2E8F0] rounded-xl bg-[#F8FAFC] focus:bg-white focus:outline-none focus:border-[#0F766E]"
                />
              </div>
              <div className="hidden sm:flex items-center gap-1">
                {(
                  [
                    { id: 'ALL', label: 'All' },
                    { id: 'POS_SALE', label: 'POS' },
                    { id: 'TOP_UP', label: 'Top Up' },
                    { id: 'REDEEM', label: 'Redeem' },
                  ] as Array<{ id: TypeFilter; label: string }>
                ).map((tf) => (
                  <button
                    key={tf.id}
                    type="button"
                    onClick={() => setTypeFilter(tf.id)}
                    className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                      typeFilter === tf.id
                        ? 'bg-[#0F172A] text-white'
                        : 'bg-[#F1F5F9] text-[#475569] hover:bg-slate-200'
                    }`}
                  >
                    {tf.label}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {exportNotice && (
          <div className="px-3 py-2 rounded-xl bg-emerald-50 border border-emerald-200 text-xs font-semibold text-emerald-800">
            {exportNotice}
          </div>
        )}
      </div>

      {/* REDEEM STATS KPIs & ITEM BREAKDOWNS */}
      {mode === 'stats' && (
        <>
          <div className="grid grid-cols-2 xl:grid-cols-4 gap-3">
            <div className="bg-white border border-[#E2E8F0] rounded-2xl p-4">
              <div className="flex items-center justify-between text-xs font-semibold text-[#64748B]">
                <span>Total Redeemed</span>
                <CheckCircle2 className="w-4 h-4 text-[#0F766E]" />
              </div>
              <div className="text-2xl font-bold text-[#0F766E] mt-2 tabular-nums">
                {redeemStats.totalRedeems.toLocaleString()}
              </div>
              <div className="text-[11px] text-[#64748B] mt-0.5 tabular-nums">
                {redeemStats.uniqueGuests.toLocaleString()} unique guest band
                {redeemStats.uniqueGuests === 1 ? '' : 's'}
              </div>
            </div>

            <div className="bg-white border border-[#E2E8F0] rounded-2xl p-4">
              <div className="flex items-center justify-between text-xs font-semibold text-[#64748B]">
                <span>Boat Boarding</span>
                <Ship className="w-4 h-4 text-sky-600" />
              </div>
              <div className="text-2xl font-bold text-[#0F172A] mt-2 tabular-nums">
                {redeemStats.boatTotal.toLocaleString()}
              </div>
              <div className="text-[11px] text-[#64748B] mt-0.5 tabular-nums">
                Depart {redeemStats.departBoatCount} · Return {redeemStats.returnBoatCount}
              </div>
            </div>

            <div className="bg-white border border-[#E2E8F0] rounded-2xl p-4">
              <div className="flex items-center justify-between text-xs font-semibold text-[#64748B]">
                <span>Watersport &amp; Tour</span>
                <Waves className="w-4 h-4 text-teal-600" />
              </div>
              <div className="text-2xl font-bold text-[#0F172A] mt-2 tabular-nums">
                {(redeemStats.watersportCount + redeemStats.tourCount).toLocaleString()}
              </div>
              <div className="text-[11px] text-[#64748B] mt-0.5 tabular-nums">
                Watersport {redeemStats.watersportCount} · Tour {redeemStats.tourCount}
              </div>
            </div>

            <div className="bg-white border border-[#E2E8F0] rounded-2xl p-4">
              <div className="flex items-center justify-between text-xs font-semibold text-[#64748B]">
                <span>F&amp;B Meals &amp; Add-Ons</span>
                <Utensils className="w-4 h-4 text-amber-600" />
              </div>
              <div className="text-2xl font-bold text-[#0F172A] mt-2 tabular-nums">
                {redeemStats.fnbCount.toLocaleString()}
              </div>
              <div className="text-[11px] text-[#64748B] mt-0.5 tabular-nums">
                {redeemStats.addonRedeemCount} paid add-on redeem
                {redeemStats.addonRedeemCount === 1 ? '' : 's'}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Ranked Item Breakdown */}
            <div className="bg-white border border-[#E2E8F0] rounded-2xl overflow-hidden">
              <div className="px-4 py-3 border-b border-[#F1F5F9] flex items-center justify-between">
                <h3 className="text-xs font-bold text-[#0F172A] uppercase tracking-wider">
                  Redeemed by Item
                </h3>
                <BarChart3 className="w-4 h-4 text-[#0F766E]" />
              </div>
              {redeemStats.topItems.length === 0 ? (
                <div className="p-6 text-center text-xs text-[#64748B]">
                  No redemptions recorded in this period.
                </div>
              ) : (
                <div className="divide-y divide-[#F1F5F9]">
                  {redeemStats.topItems.slice(0, 15).map((item) => {
                    const maxCount = redeemStats.topItems[0]?.count || 1;
                    const barPct = Math.max(8, Math.round((item.count / maxCount) * 100));
                    return (
                      <div key={item.label} className="px-4 py-3 space-y-1.5 text-xs tabular-nums">
                        <div className="flex items-center justify-between gap-3">
                          <span className="font-bold text-[#0F172A] truncate">{item.label}</span>
                          <span className="font-bold text-[#0F766E] shrink-0">
                            {item.count.toLocaleString()}×
                          </span>
                        </div>
                        <div className="w-full h-1.5 rounded-full bg-[#F1F5F9] overflow-hidden">
                          <div
                            className="h-full rounded-full bg-[#0F766E]"
                            style={{ width: `${barPct}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Division Breakdown */}
            <div className="bg-white border border-[#E2E8F0] rounded-2xl overflow-hidden">
              <div className="px-4 py-3 border-b border-[#F1F5F9] flex items-center justify-between">
                <h3 className="text-xs font-bold text-[#0F172A] uppercase tracking-wider">
                  Redeemed by Division
                </h3>
                <Compass className="w-4 h-4 text-[#0F766E]" />
              </div>
              {redeemStats.divisions.length === 0 ? (
                <div className="p-6 text-center text-xs text-[#64748B]">
                  No division activity in this period.
                </div>
              ) : (
                <div className="divide-y divide-[#F1F5F9]">
                  {redeemStats.divisions.map((div) => (
                    <div
                      key={div.division}
                      className="px-4 py-3 flex items-center justify-between gap-3 text-xs tabular-nums"
                    >
                      <div>
                        <div className="font-bold text-[#0F172A]">{div.division}</div>
                        <div className="text-[11px] text-[#64748B]">{div.pct}% of scans</div>
                      </div>
                      <div className="text-sm font-bold text-[#0F766E]">
                        {div.count.toLocaleString()}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </>
      )}

      {/* REPORT KPIs & BREAKDOWNS (Monetary cards only on Counter & F&B) */}
      {mode === 'report' && enableCashDrawer && (
        <>
          <div className="grid grid-cols-2 xl:grid-cols-4 gap-3">
            <div className="bg-white border border-[#E2E8F0] rounded-2xl p-4">
              <div className="flex items-center justify-between text-xs font-semibold text-[#64748B]">
                <span>Cash / QRIS / Card In</span>
                <Banknote className="w-4 h-4 text-[#0F766E]" />
              </div>
              <div className="text-xl font-bold text-[#0F172A] mt-2 tabular-nums">
                {formatIDR(reportSummary.totalCashInIdr)}
              </div>
              <div className="text-[11px] text-[#64748B] mt-0.5">
                Actual money collected at desk
              </div>
            </div>

            <div className="bg-white border border-[#E2E8F0] rounded-2xl p-4">
              <div className="flex items-center justify-between text-xs font-semibold text-[#64748B]">
                <span>POS Add-On Sales</span>
                <Store className="w-4 h-4 text-[#0F766E]" />
              </div>
              <div className="text-xl font-bold text-[#0F766E] mt-2 tabular-nums">
                {formatIDR(reportSummary.totalPosSalesIdr)}
              </div>
              <div className="text-[11px] text-[#64748B] mt-0.5 tabular-nums">
                {reportSummary.posOrderCount} orders · {reportSummary.totalPosPointsUsed.toLocaleString()} Pts used
              </div>
            </div>

            <div className="bg-white border border-[#E2E8F0] rounded-2xl p-4">
              <div className="flex items-center justify-between text-xs font-semibold text-[#64748B]">
                <span>Top-Up Deposits</span>
                <Wallet className="w-4 h-4 text-amber-600" />
              </div>
              <div className="text-xl font-bold text-[#0F172A] mt-2 tabular-nums">
                {formatIDR(reportSummary.totalTopUpIdr)}
              </div>
              <div className="text-[11px] text-[#64748B] mt-0.5 tabular-nums">
                {reportSummary.topUpCount} top-ups · +{reportSummary.totalTopUpPoints.toLocaleString()} Pts
              </div>
            </div>

            <div className="bg-white border border-[#E2E8F0] rounded-2xl p-4">
              <div className="flex items-center justify-between text-xs font-semibold text-[#64748B]">
                <span>Items Redeemed</span>
                <ScanLine className="w-4 h-4 text-emerald-600" />
              </div>
              <div className="text-xl font-bold text-[#0F172A] mt-2 tabular-nums">
                {reportSummary.redeemCount.toLocaleString()}
              </div>
              <div className="text-[11px] text-[#64748B] mt-0.5">
                Package &amp; add-on scans completed
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Payment Tender Handover Breakdown */}
            <div className="bg-white border border-[#E2E8F0] rounded-2xl overflow-hidden">
              <div className="px-4 py-3 border-b border-[#F1F5F9] flex items-center justify-between">
                <h3 className="text-xs font-bold text-[#0F172A] uppercase tracking-wider">
                  Payment Tender Summary
                </h3>
                <Coins className="w-4 h-4 text-[#0F766E]" />
              </div>
              {reportSummary.tenderBreakdown.length === 0 ? (
                <div className="p-6 text-center text-xs text-[#64748B]">
                  No monetary transactions in this period.
                </div>
              ) : (
                <div className="divide-y divide-[#F1F5F9]">
                  {reportSummary.tenderBreakdown.map((row) => (
                    <div
                      key={row.method}
                      className="px-4 py-3 flex items-center justify-between gap-3 text-xs tabular-nums"
                    >
                      <div>
                        <div className="font-bold text-[#0F172A]">{row.method}</div>
                        <div className="text-[11px] text-[#64748B]">
                          {row.count} transaction{row.count === 1 ? '' : 's'}
                        </div>
                      </div>
                      <div className="font-bold text-[#0F766E]">{formatIDR(row.amountIdr)}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Category Breakdown */}
            <div className="bg-white border border-[#E2E8F0] rounded-2xl overflow-hidden">
              <div className="px-4 py-3 border-b border-[#F1F5F9] flex items-center justify-between">
                <h3 className="text-xs font-bold text-[#0F172A] uppercase tracking-wider">
                  Sales &amp; Deposit Breakdown
                </h3>
                <FileText className="w-4 h-4 text-[#0F766E]" />
              </div>
              {reportSummary.categoryBreakdown.length === 0 ? (
                <div className="p-6 text-center text-xs text-[#64748B]">
                  No sales or top-ups in this period.
                </div>
              ) : (
                <div className="divide-y divide-[#F1F5F9]">
                  {reportSummary.categoryBreakdown.map((row) => (
                    <div
                      key={row.category}
                      className="px-4 py-3 flex items-center justify-between gap-3 text-xs tabular-nums"
                    >
                      <div>
                        <div className="font-bold text-[#0F172A]">{row.category}</div>
                        <div className="text-[11px] text-[#64748B]">{row.count} entries</div>
                      </div>
                      <div className="font-bold text-[#0F172A]">{formatIDR(row.amountIdr)}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </>
      )}

      {/* REDEEM-ONLY STATION REPORT SUMMARY (Water Sport / Tour / Boat — no cash drawer) */}
      {mode === 'report' && !enableCashDrawer && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="bg-white border border-[#E2E8F0] rounded-2xl p-4">
            <div className="flex items-center justify-between text-xs font-semibold text-[#64748B]">
              <span>To Redeem</span>
              <BarChart3 className="w-4 h-4 text-[#0F766E]" />
            </div>
            <div className="text-2xl font-bold text-[#0F172A] mt-2 tabular-nums">
              {trackerTotals.toRedeem.toLocaleString()}
            </div>
            <div className="text-[11px] text-[#64748B] mt-0.5">
              Scheduled items on guest bands
            </div>
          </div>

          <div className="bg-white border border-[#E2E8F0] rounded-2xl p-4">
            <div className="flex items-center justify-between text-xs font-semibold text-[#64748B]">
              <span>Redeemed</span>
              <CheckCircle2 className="w-4 h-4 text-[#0F766E]" />
            </div>
            <div className="text-2xl font-bold text-[#0F766E] mt-2 tabular-nums">
              {trackerTotals.redeemed.toLocaleString()}
            </div>
            <div className="text-[11px] text-[#64748B] mt-0.5 tabular-nums">
              {redeemStats.uniqueGuests.toLocaleString()} unique wristbands scanned
            </div>
          </div>

          <div className="bg-white border border-[#E2E8F0] rounded-2xl p-4">
            <div className="flex items-center justify-between text-xs font-semibold text-[#64748B]">
              <span>Not Redeemed</span>
              <AlertCircle className="w-4 h-4 text-amber-600" />
            </div>
            <div className="text-2xl font-bold text-amber-700 mt-2 tabular-nums">
              {trackerTotals.remaining.toLocaleString()}
            </div>
            <div className="text-[11px] text-[#64748B] mt-0.5 tabular-nums">
              {unredeemedReasonStats.tagged} tagged · {unredeemedReasonStats.missing} missing reason
            </div>
          </div>
        </div>
      )}

      {/* REDEEM TRACKER SECTION (Shown on Report & Stats — included in PDF / Excel exports) */}
      {(mode === 'report' || mode === 'stats') && (
        <div className="bg-white border border-[#E2E8F0] rounded-2xl overflow-hidden">
          <div className="px-4 py-3 border-b border-[#F1F5F9] flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <BarChart3 className="w-4 h-4 text-[#0F766E]" />
              <h3 className="text-xs font-bold text-[#0F172A] uppercase tracking-wider">
                Redeem Tracker{roleLabel ? ` · ${roleLabel}` : ''}
              </h3>
            </div>
            <div className="text-[11px] font-semibold text-[#64748B] tabular-nums">
              To Redeem: <span className="text-[#0F172A] font-bold">{trackerTotals.toRedeem}</span>{' '}
              · Redeemed:{' '}
              <span className="text-[#0F766E] font-bold">{trackerTotals.redeemed}</span> · Not
              Redeemed:{' '}
              <span className="text-amber-700 font-bold">{trackerTotals.remaining}</span>
            </div>
          </div>

          {redeemTrackerRows.length === 0 ? (
            <div className="p-6 text-center text-xs text-[#64748B]">
              No scheduled wristband items found for this period and division.
            </div>
          ) : (
            <div className="p-4 grid grid-cols-1 md:grid-cols-2 gap-4 tabular-nums">
              {/* Left: To Redeem */}
              <div className="rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] p-3.5 space-y-2.5">
                <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-2">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-[#475569]">
                    To Redeem ({datePreset === 'today' ? 'Today' : 'Period'})
                  </span>
                  <span className="text-xs font-bold text-[#0F172A]">
                    {trackerTotals.toRedeem.toLocaleString()}
                  </span>
                </div>
                <div className="space-y-2">
                  {redeemTrackerRows.map((row) => (
                    <div
                      key={`rep-to-${row.itemLabel}`}
                      className="flex items-center justify-between gap-3 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="font-semibold text-[#0F172A] truncate">{row.itemLabel}</div>
                        {!divisionOnly && (
                          <div className="text-[10px] text-[#64748B]">{row.category}</div>
                        )}
                      </div>
                      <div className="font-bold text-[#0F172A] shrink-0">
                        {row.toRedeem.toLocaleString()}
                        {row.remaining > 0 && (
                          <span className="ml-1.5 text-[10px] font-semibold text-amber-700">
                            ({row.remaining} not redeemed)
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Right: Redeemed */}
              <div className="rounded-xl bg-[#F0FDFA] border border-[#99F6E4] p-3.5 space-y-2.5">
                <div className="flex items-center justify-between border-b border-[#99F6E4] pb-2">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-[#0F766E]">
                    Redeemed ({datePreset === 'today' ? 'Today' : 'Period'})
                  </span>
                  <span className="text-xs font-bold text-[#0F766E]">
                    {trackerTotals.redeemed.toLocaleString()}
                  </span>
                </div>
                <div className="space-y-2">
                  {redeemTrackerRows.map((row) => {
                    const pct =
                      row.toRedeem > 0
                        ? Math.min(100, Math.round((row.redeemed / row.toRedeem) * 100))
                        : 0;
                    return (
                      <div key={`rep-red-${row.itemLabel}`} className="space-y-1">
                        <div className="flex items-center justify-between gap-3 text-xs">
                          <span className="font-semibold text-[#0F172A] truncate">
                            {row.itemLabel}
                          </span>
                          <span className="font-bold text-[#0F766E] shrink-0">
                            {row.redeemed.toLocaleString()}
                            <span className="ml-1 text-[10px] font-medium text-[#64748B]">
                              ({pct}%)
                            </span>
                          </span>
                        </div>
                        <div className="w-full h-1.5 rounded-full bg-white/80 overflow-hidden">
                          <div
                            className="h-full rounded-full bg-[#0F766E] transition-all"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* UNREDEEMED BANDS & EXTRA INFORMATION REASON PICKER (Report Mode) */}
      {mode === 'report' && (
        <div className="bg-white border border-[#E2E8F0] rounded-2xl overflow-hidden">
          <div className="px-4 py-3 border-b border-[#F1F5F9] flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-amber-600" />
              <div>
                <h3 className="text-xs font-bold text-[#0F172A] uppercase tracking-wider">
                  Unredeemed Bands · Extra Information ({unredeemedReasonStats.total})
                </h3>
                <p className="text-[11px] text-[#64748B] tabular-nums">
                  {unredeemedReasonStats.tagged} tagged · {unredeemedReasonStats.missing} awaiting
                  reason · Saved automatically &amp; included in PDF/Excel
                </p>
              </div>
            </div>

            {unredeemedReasonStats.total > 0 && (
              <div className="inline-flex items-center p-0.5 rounded-xl bg-[#F1F5F9] border border-[#E2E8F0]">
                {(
                  [
                    { id: 'all', label: `All (${unredeemedReasonStats.total})` },
                    { id: 'missing', label: `Missing (${unredeemedReasonStats.missing})` },
                    { id: 'tagged', label: `Tagged (${unredeemedReasonStats.tagged})` },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setUnredeemedFilter(opt.id)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer ${
                      unredeemedFilter === opt.id
                        ? 'bg-white text-[#0F172A] shadow-2xs'
                        : 'text-[#64748B] hover:text-[#0F172A]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            )}
          </div>

          {visibleUnredeemedRecords.length === 0 ? (
            <div className="p-6 text-center text-xs text-[#64748B]">
              {unredeemedReasonStats.total === 0
                ? 'All scheduled items for this period have been redeemed.'
                : 'No unredeemed bands match this filter.'}
            </div>
          ) : (
            <table className="w-full text-left text-xs tabular-nums">
              <thead className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
                <tr>
                  <th className="py-2.5 px-4">Band &amp; Guest</th>
                  <th className="py-2.5 px-3">Unredeemed Item</th>
                  <th className="py-2.5 px-4">Extra Information / Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F1F5F9]">
                {visibleUnredeemedRecords.slice(0, 150).map((rec) => {
                  const currentReason = rec.notRedeemedReason?.reason || '';
                  const currentNote =
                    draftNotes[rec.key] !== undefined
                      ? draftNotes[rec.key]
                      : rec.notRedeemedReason?.note || '';
                  const isSaving = savingReasonKey === rec.key;
                  const isSaved = savedReasonKey === rec.key;
                  const showNoteInput = currentReason === 'Others' || Boolean(currentNote);

                  return (
                    <tr key={rec.key} className="hover:bg-[#F8FAFC] transition-colors align-top">
                      <td className="py-3 px-4">
                        <div className="font-semibold text-[#0F172A] truncate max-w-[170px]">
                          {rec.guestName}
                        </div>
                        <div className="flex items-center gap-1.5 mt-0.5">
                          {rec.bandCode && (
                            <button
                              type="button"
                              onClick={() => onSelectBandCode?.(rec.bandCode)}
                              className="font-mono text-[11px] font-bold text-[#0F766E] hover:underline cursor-pointer"
                            >
                              {rec.bandCode}
                            </button>
                          )}
                          <span className="text-[11px] text-[#94A3B8]">
                            · {rec.serviceDateYmd.slice(5)}
                          </span>
                        </div>
                      </td>

                      <td className="py-3 px-3">
                        <div className="font-semibold text-[#0F172A]">{rec.itemLabel}</div>
                        <div className="text-[11px] text-[#64748B]">
                          {rec.categoryLabel} · {rec.source === 'pos_addon' ? 'Add-On' : 'Package'}
                        </div>
                      </td>

                      <td className="py-3 px-4">
                        <div className="flex flex-col gap-1.5 max-w-[300px]">
                          <div className="flex items-center gap-2">
                            <select
                              value={currentReason}
                              disabled={!onSaveNotRedeemedReason || isSaving}
                              onChange={(e) =>
                                handleReasonChange(
                                  rec,
                                  (e.target.value || '') as NotRedeemedReason | ''
                                )
                              }
                              className={`w-full px-2.5 py-1.5 rounded-lg border text-xs font-medium bg-white focus:outline-none focus:border-[#0F766E] cursor-pointer disabled:opacity-60 ${
                                currentReason
                                  ? 'border-[#0F766E]/40 text-[#0F172A] bg-[#F0FDFA]/50'
                                  : 'border-[#CBD5E1] text-[#64748B]'
                              }`}
                            >
                              <option value="">— Select reason —</option>
                              {NOT_REDEEMED_REASONS.map((reasonOpt) => (
                                <option key={reasonOpt} value={reasonOpt}>
                                  {reasonOpt}
                                </option>
                              ))}
                            </select>

                            {isSaving && (
                              <span className="text-[10px] font-semibold text-[#64748B] shrink-0">
                                Saving...
                              </span>
                            )}
                            {!isSaving && isSaved && (
                              <span className="inline-flex items-center gap-0.5 text-[10px] font-bold text-emerald-700 shrink-0">
                                <Check className="w-3 h-3" />
                                Saved
                              </span>
                            )}
                          </div>

                          {showNoteInput && currentReason && (
                            <div className="flex items-center gap-1.5">
                              <input
                                type="text"
                                value={currentNote}
                                onChange={(e) =>
                                  setDraftNotes((prev) => ({
                                    ...prev,
                                    [rec.key]: e.target.value,
                                  }))
                                }
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    handleReasonChange(rec, currentReason, currentNote);
                                  }
                                }}
                                onBlur={() => {
                                  if (currentNote !== (rec.notRedeemedReason?.note || '')) {
                                    handleReasonChange(rec, currentReason, currentNote);
                                  }
                                }}
                                placeholder="Add extra details..."
                                className="flex-1 px-2.5 py-1 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] focus:bg-white focus:border-[#0F766E] focus:outline-none text-[11px] text-[#0F172A]"
                              />
                              <button
                                type="button"
                                disabled={isSaving}
                                onClick={() => handleReasonChange(rec, currentReason, currentNote)}
                                className="px-2.5 py-1 rounded-lg bg-[#0F766E] hover:bg-[#115E59] text-white text-[11px] font-bold cursor-pointer disabled:opacity-50"
                              >
                                Save
                              </button>
                            </div>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      )}

      {/* UNIFIED LEDGER TABLE */}
      <div className="bg-white border border-[#E2E8F0] rounded-2xl overflow-hidden">
        <div className="px-4 py-3 border-b border-[#F1F5F9] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Receipt className="w-4 h-4 text-[#0F766E]" />
            <h3 className="text-xs font-bold text-[#0F172A] uppercase tracking-wider">
              {mode === 'stats'
                ? 'Recent Redemptions'
                : mode === 'report'
                ? 'Shift Log Details'
                : 'Live Activity Feed'}{' '}
              ({filteredEntries.length})
            </h3>
          </div>
        </div>

        {loading ? (
          <div className="p-10 text-center text-xs text-[#64748B]">Loading transactions...</div>
        ) : filteredEntries.length === 0 ? (
          <div className="p-10 text-center text-xs text-[#64748B]">
            No transactions match the selected filter.
          </div>
        ) : (
          <table className="w-full text-left text-xs tabular-nums">
            <thead className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
              <tr>
                <th className="py-2.5 px-4">Time &amp; Type</th>
                <th className="py-2.5 px-3">Guest / Band</th>
                <th className="py-2.5 px-3">Details</th>
                <th className="py-2.5 px-3 hidden md:table-cell">Method</th>
                <th className="py-2.5 px-4 text-right">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F1F5F9]">
              {filteredEntries.slice(0, 120).map((entry) => {
                const timeStr = entry.timestamp
                  ? new Date(entry.timestamp).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    })
                  : entry.dateYmd;
                const typeColor =
                  entry.type === 'POS_SALE'
                    ? 'text-[#0F766E]'
                    : entry.type === 'TOP_UP'
                    ? 'text-amber-700'
                    : 'text-emerald-700';
                const typeLabel =
                  entry.type === 'POS_SALE'
                    ? 'POS Sale'
                    : entry.type === 'TOP_UP'
                    ? 'Top Up'
                    : 'Redeem';

                return (
                  <tr key={entry.id} className="hover:bg-[#F8FAFC] transition-colors">
                    <td className="py-3 px-4 whitespace-nowrap">
                      <div className={`font-bold ${typeColor}`}>{typeLabel}</div>
                      <div className="text-[11px] text-[#64748B]">
                        {entry.dateYmd.slice(5)} · {timeStr}
                      </div>
                    </td>
                    <td className="py-3 px-3">
                      <div className="font-semibold text-[#0F172A] truncate max-w-[160px]">
                        {entry.guestName}
                      </div>
                      {entry.bandCode && (
                        <button
                          type="button"
                          onClick={() => onSelectBandCode?.(entry.bandCode)}
                          className="font-mono text-[11px] font-bold text-[#0F766E] hover:underline cursor-pointer"
                        >
                          {entry.bandCode}
                        </button>
                      )}
                    </td>
                    <td className="py-3 px-3">
                      <div className="text-[#0F172A] font-medium line-clamp-1 max-w-[260px]">
                        {entry.summary}
                      </div>
                      <div className="text-[11px] text-[#64748B] font-mono">{entry.refCode}</div>
                    </td>
                    <td className="py-3 px-3 hidden md:table-cell text-[#475569] whitespace-nowrap">
                      {entry.paymentMethod}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <div className="font-bold text-[#0F172A]">
                        {entry.amountIdr > 0 ? formatIDR(entry.amountIdr) : '—'}
                      </div>
                      {entry.pointsDelta !== 0 && (
                        <div
                          className={`text-[11px] font-semibold ${
                            entry.pointsDelta > 0 ? 'text-emerald-700' : 'text-[#0F766E]'
                          }`}
                        >
                          {entry.pointsDelta > 0 ? '+' : ''}
                          {entry.pointsDelta.toLocaleString()} Pts
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
        </>
      )}
    </div>
  );
}
