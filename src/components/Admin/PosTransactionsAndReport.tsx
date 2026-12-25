import React, { useEffect, useMemo, useState } from 'react';
import { collection, limit, onSnapshot, query } from 'firebase/firestore';
import {
  Banknote,
  BarChart3,
  Calendar,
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
  StaffLedgerEntry,
  StaffLedgerEntryType,
  StaffReportSummary,
} from '../../lib/posStaffReportExport';
import { todayLocalYmd } from '../../lib/erpBlueprintEngine';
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
      .filter((t) => String(t.type || '').toUpperCase() === 'TOP_UP')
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
        const matchesCat =
          eCat === activeCatUpper ||
          eCat.includes(activeCatUpper) ||
          (activeCatUpper === 'BOAT' && (eSum.includes('boat') || eSum.includes('penida') || eLoc.includes('boat'))) ||
          (activeCatUpper === 'FNB' && (eCat === 'MEAL' || eLoc.includes('f&b') || eSum.includes('lunch') || eSum.includes('buffet'))) ||
          (activeCatUpper === 'WATERSPORT' && (eLoc.includes('watersport') || /banana|jetski|snorkel|donut|kayak|canoe|diving/.test(eSum))) ||
          (activeCatUpper === 'TOUR' && (eCat === 'PACKAGE' || eLoc.includes('tour') || /tour|island|kelingking|diamond|broken|angel/.test(eSum)));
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

    return {
      companyName,
      staffLabel:
        staffScope === 'all'
          ? 'All Counter & Station Staff'
          : `${staffDisplayName || staffEmail || 'Current Staff'} (${staffEmail})`,
      dateRangeLabel: dateBounds.label,
      generatedAtLabel: new Date().toLocaleString('en-GB'),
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
    };
  }, [filteredEntries, companyName, staffScope, staffDisplayName, staffEmail, dateBounds.label]);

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
            Period Summary &amp; Ledger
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
              <span>Total Redeemed</span>
              <ScanLine className="w-4 h-4 text-[#0F766E]" />
            </div>
            <div className="text-2xl font-bold text-[#0F766E] mt-2 tabular-nums">
              {reportSummary.redeemCount.toLocaleString()}
            </div>
            <div className="text-[11px] text-[#64748B] mt-0.5">
              Completed scans in selected period
            </div>
          </div>

          <div className="bg-white border border-[#E2E8F0] rounded-2xl p-4">
            <div className="flex items-center justify-between text-xs font-semibold text-[#64748B]">
              <span>Unique Guests</span>
              <Users className="w-4 h-4 text-[#0F766E]" />
            </div>
            <div className="text-2xl font-bold text-[#0F172A] mt-2 tabular-nums">
              {redeemStats.uniqueGuests.toLocaleString()}
            </div>
            <div className="text-[11px] text-[#64748B] mt-0.5">
              Distinct wristbands served
            </div>
          </div>

          <div className="bg-white border border-[#E2E8F0] rounded-2xl p-4">
            <div className="flex items-center justify-between text-xs font-semibold text-[#64748B]">
              <span>Top Activity / Leg</span>
              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
            </div>
            <div className="text-base font-bold text-[#0F172A] mt-2 truncate">
              {redeemStats.topItems[0]?.label || '—'}
            </div>
            <div className="text-[11px] text-[#64748B] mt-0.5 tabular-nums">
              {redeemStats.topItems[0]
                ? `${redeemStats.topItems[0].count.toLocaleString()} scans`
                : 'No activity yet'}
            </div>
          </div>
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
