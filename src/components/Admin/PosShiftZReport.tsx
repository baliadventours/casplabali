import React, { useEffect, useMemo, useState } from 'react';
import { collection, doc, limit, onSnapshot, query, setDoc } from 'firebase/firestore';
import {
  AlertCircle,
  Banknote,
  CheckCircle2,
  Clock,
  Download,
  FileSpreadsheet,
  Lock,
  PlayCircle,
  ShieldCheck,
  Wallet,
} from 'lucide-react';
import { db } from '../../lib/firebase';
import {
  exportStaffReportToExcel,
  exportStaffReportToPdf,
  ShiftReconciliationSummary,
  StaffLedgerEntry,
  StaffReportSummary,
} from '../../lib/posStaffReportExport';

export interface PosShiftDoc {
  id: string;
  status: 'open' | 'closed';
  stationName: string;
  staffEmail: string;
  staffName: string;
  openedAt: string;
  closedAt?: string;
  openingFloatIdr: number;
  cashCollectedIdr?: number;
  qrisCollectedIdr?: number;
  cardCollectedIdr?: number;
  transferCollectedIdr?: number;
  bandWalletSpentIdr?: number;
  expectedCashIdr?: number;
  actualCashCountedIdr?: number;
  varianceIdr?: number;
  posOrderCount?: number;
  topUpCount?: number;
  redeemCount?: number;
  totalPosSalesIdr?: number;
  totalTopUpIdr?: number;
  handoverNote?: string;
}

interface PosShiftZReportProps {
  staffEmail: string;
  staffDisplayName?: string;
  companyName?: string;
  stationDefaultLabel?: string;
  canViewAllStaff?: boolean;
  allEntries: StaffLedgerEntry[];
}

const FLOAT_PRESETS = [0, 300000, 500000, 1000000];
const formatIDR = (val: number) => `Rp ${Math.round(Number(val || 0)).toLocaleString('id-ID')}`;

function classifyTender(method: string): 'cash' | 'qris' | 'card' | 'transfer' | 'points' {
  const m = String(method || '').toLowerCase();
  if (m.includes('point') || m.includes('band')) return 'points';
  if (m.includes('qris')) return 'qris';
  if (m.includes('card') || m.includes('edc')) return 'card';
  if (m.includes('transfer') || m.includes('bank')) return 'transfer';
  return 'cash';
}

function buildShiftSummaryFromEntries(
  shift: PosShiftDoc,
  entries: StaffLedgerEntry[],
  companyName: string,
  actualCashOverride?: number,
  noteOverride?: string
): { summary: StaffReportSummary; shiftEntries: StaffLedgerEntry[]; recon: ShiftReconciliationSummary } {
  const shiftEmail = (shift.staffEmail || '').trim().toLowerCase();
  const openedAt = shift.openedAt || '';
  const closedAt = shift.closedAt || '';

  const shiftEntries = entries.filter((e) => {
    const ts = e.timestamp || `${e.dateYmd}T00:00:00.000Z`;
    if (openedAt && ts < openedAt) return false;
    if (closedAt && ts > closedAt) return false;
    const op = (e.operatorEmail || '').trim().toLowerCase();
    if (shiftEmail && op && op !== shiftEmail) return false;
    return true;
  });

  let cashCollectedIdr = 0;
  let qrisCollectedIdr = 0;
  let cardCollectedIdr = 0;
  let transferCollectedIdr = 0;
  let bandWalletSpentIdr = 0;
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

  shiftEntries.forEach((e) => {
    if (e.type === 'POS_SALE') {
      posOrderCount += 1;
      totalPosSalesIdr += e.amountIdr;
      const kind = classifyTender(e.paymentMethod);
      if (kind === 'points') {
        bandWalletSpentIdr += e.amountIdr;
        totalPosPointsUsed += Math.abs(e.pointsDelta || Math.round(e.amountIdr / 1000));
      } else {
        totalCashInIdr += e.amountIdr;
        if (kind === 'cash') cashCollectedIdr += e.amountIdr;
        else if (kind === 'qris') qrisCollectedIdr += e.amountIdr;
        else if (kind === 'card') cardCollectedIdr += e.amountIdr;
        else transferCollectedIdr += e.amountIdr;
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
      const kind = classifyTender(e.paymentMethod);
      if (kind === 'cash') cashCollectedIdr += e.amountIdr;
      else if (kind === 'qris') qrisCollectedIdr += e.amountIdr;
      else if (kind === 'card') cardCollectedIdr += e.amountIdr;
      else transferCollectedIdr += e.amountIdr;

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

  // For closed shifts, prefer frozen snapshot values if entries scrolled out of query window
  if (shift.status === 'closed' && shift.expectedCashIdr !== undefined) {
    cashCollectedIdr = Number(shift.cashCollectedIdr ?? cashCollectedIdr);
    qrisCollectedIdr = Number(shift.qrisCollectedIdr ?? qrisCollectedIdr);
    cardCollectedIdr = Number(shift.cardCollectedIdr ?? cardCollectedIdr);
    transferCollectedIdr = Number(shift.transferCollectedIdr ?? transferCollectedIdr);
    bandWalletSpentIdr = Number(shift.bandWalletSpentIdr ?? bandWalletSpentIdr);
    posOrderCount = Number(shift.posOrderCount ?? posOrderCount);
    topUpCount = Number(shift.topUpCount ?? topUpCount);
    redeemCount = Number(shift.redeemCount ?? redeemCount);
    totalPosSalesIdr = Number(shift.totalPosSalesIdr ?? totalPosSalesIdr);
    totalTopUpIdr = Number(shift.totalTopUpIdr ?? totalTopUpIdr);
    totalCashInIdr = cashCollectedIdr + qrisCollectedIdr + cardCollectedIdr + transferCollectedIdr;
  }

  const openingFloatIdr = Number(shift.openingFloatIdr || 0);
  const expectedCashIdr = openingFloatIdr + cashCollectedIdr;
  const actualCashCountedIdr =
    actualCashOverride !== undefined
      ? actualCashOverride
      : shift.actualCashCountedIdr !== undefined
      ? Number(shift.actualCashCountedIdr)
      : undefined;
  const varianceIdr =
    actualCashCountedIdr !== undefined ? actualCashCountedIdr - expectedCashIdr : undefined;

  const recon: ShiftReconciliationSummary = {
    shiftId: shift.id,
    status: shift.status,
    stationName: shift.stationName || 'Counter POS',
    staffName: shift.staffName || shift.staffEmail,
    staffEmail: shift.staffEmail,
    openedAt: shift.openedAt,
    closedAt: shift.closedAt,
    openingFloatIdr,
    cashCollectedIdr,
    qrisCollectedIdr,
    cardCollectedIdr,
    transferCollectedIdr,
    bandWalletSpentIdr,
    expectedCashIdr,
    actualCashCountedIdr,
    varianceIdr,
    handoverNote: noteOverride !== undefined ? noteOverride : shift.handoverNote,
  };

  const openDateStr = shift.openedAt ? shift.openedAt.slice(0, 10) : new Date().toISOString().slice(0, 10);
  const summary: StaffReportSummary = {
    companyName,
    staffLabel: `${shift.staffName || shift.staffEmail} · ${shift.stationName || 'Counter'}`,
    dateRangeLabel: `Shift_${openDateStr}_${shift.id.slice(-5).toUpperCase()}`,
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
    shiftReconciliation: recon,
  };

  return { summary, shiftEntries, recon };
}

export default function PosShiftZReport({
  staffEmail,
  staffDisplayName,
  companyName = 'Caspla Bali Group',
  stationDefaultLabel = 'Main Counter POS',
  canViewAllStaff = false,
  allEntries,
}: PosShiftZReportProps) {
  const [shifts, setShifts] = useState<PosShiftDoc[]>([]);
  const [loading, setLoading] = useState(true);
  const [openingFloatInput, setOpeningFloatInput] = useState('500000');
  const [stationNameInput, setStationNameInput] = useState(stationDefaultLabel);
  const [actualCashInput, setActualCashInput] = useState('');
  const [handoverNote, setHandoverNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [selectedOpenShiftId, setSelectedOpenShiftId] = useState<string>('');

  const myEmail = staffEmail.trim().toLowerCase();

  useEffect(() => {
    const unsub = onSnapshot(
      query(collection(db, 'pos_shifts'), limit(60)),
      (snap) => {
        const rows = snap.docs
          .map((d) => ({ id: d.id, ...(d.data() as any) } as PosShiftDoc))
          .sort((a, b) => String(b.openedAt || '').localeCompare(String(a.openedAt || '')));
        setShifts(rows);
        setLoading(false);
      },
      () => setLoading(false)
    );
    return () => unsub();
  }, []);

  const openShifts = useMemo(
    () =>
      shifts.filter((s) => {
        if (s.status !== 'open') return false;
        if (canViewAllStaff) return true;
        return (s.staffEmail || '').trim().toLowerCase() === myEmail;
      }),
    [shifts, canViewAllStaff, myEmail]
  );

  const myOpenShift = useMemo(
    () =>
      openShifts.find((s) => (s.staffEmail || '').trim().toLowerCase() === myEmail) ||
      (selectedOpenShiftId ? openShifts.find((s) => s.id === selectedOpenShiftId) : null) ||
      (canViewAllStaff ? openShifts[0] || null : null),
    [openShifts, myEmail, selectedOpenShiftId, canViewAllStaff]
  );

  const closedShifts = useMemo(
    () =>
      shifts
        .filter((s) => {
          if (s.status !== 'closed') return false;
          if (canViewAllStaff) return true;
          return (s.staffEmail || '').trim().toLowerCase() === myEmail;
        })
        .slice(0, 25),
    [shifts, canViewAllStaff, myEmail]
  );

  const liveActiveCalc = useMemo(() => {
    if (!myOpenShift) return null;
    const parsedActual =
      actualCashInput.trim() !== '' ? Math.max(0, Number(actualCashInput.replace(/[^\d]/g, '')) || 0) : undefined;
    return buildShiftSummaryFromEntries(
      myOpenShift,
      allEntries,
      companyName,
      parsedActual,
      handoverNote
    );
  }, [myOpenShift, allEntries, companyName, actualCashInput, handoverNote]);

  const handleOpenShift = async (e: React.FormEvent) => {
    e.preventDefault();
    setNotice(null);
    const openingFloatIdr = Math.max(0, Number(openingFloatInput.replace(/[^\d]/g, '')) || 0);
    const shiftId = `shift_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const nowIso = new Date().toISOString();
    setSubmitting(true);
    try {
      const payload: PosShiftDoc = {
        id: shiftId,
        status: 'open',
        stationName: stationNameInput.trim() || stationDefaultLabel,
        staffEmail: staffEmail || 'staff@caspla.web.id',
        staffName: staffDisplayName || staffEmail || 'Counter Staff',
        openedAt: nowIso,
        openingFloatIdr,
      };
      await setDoc(doc(db, 'pos_shifts', shiftId), payload);
      setSelectedOpenShiftId(shiftId);
      setActualCashInput('');
      setHandoverNote('');
      setNotice({
        type: 'ok',
        text: `Shift opened with ${formatIDR(openingFloatIdr)} opening float.`,
      });
    } catch (err: any) {
      setNotice({ type: 'err', text: err?.message || 'Failed to open shift.' });
    } finally {
      setSubmitting(false);
    }
  };

  const handleCloseShift = async (exportMode: 'pdf' | 'excel') => {
    if (!myOpenShift || !liveActiveCalc) return;
    setNotice(null);
    const actualCounted =
      actualCashInput.trim() !== ''
        ? Math.max(0, Number(actualCashInput.replace(/[^\d]/g, '')) || 0)
        : liveActiveCalc.recon.expectedCashIdr;
    const variance = actualCounted - liveActiveCalc.recon.expectedCashIdr;
    const closedAt = new Date().toISOString();

    setSubmitting(true);
    try {
      const closedDoc: PosShiftDoc = {
        ...myOpenShift,
        status: 'closed',
        closedAt,
        cashCollectedIdr: liveActiveCalc.recon.cashCollectedIdr,
        qrisCollectedIdr: liveActiveCalc.recon.qrisCollectedIdr,
        cardCollectedIdr: liveActiveCalc.recon.cardCollectedIdr,
        transferCollectedIdr: liveActiveCalc.recon.transferCollectedIdr,
        bandWalletSpentIdr: liveActiveCalc.recon.bandWalletSpentIdr,
        expectedCashIdr: liveActiveCalc.recon.expectedCashIdr,
        actualCashCountedIdr: actualCounted,
        varianceIdr: variance,
        posOrderCount: liveActiveCalc.summary.posOrderCount,
        topUpCount: liveActiveCalc.summary.topUpCount,
        redeemCount: liveActiveCalc.summary.redeemCount,
        totalPosSalesIdr: liveActiveCalc.summary.totalPosSalesIdr,
        totalTopUpIdr: liveActiveCalc.summary.totalTopUpIdr,
        handoverNote: handoverNote.trim(),
      };
      await setDoc(doc(db, 'pos_shifts', myOpenShift.id), closedDoc, { merge: true });

      const finalReport = buildShiftSummaryFromEntries(
        closedDoc,
        allEntries,
        companyName,
        actualCounted,
        handoverNote.trim()
      );
      if (exportMode === 'pdf') {
        exportStaffReportToPdf(finalReport.summary, finalReport.shiftEntries);
      } else {
        exportStaffReportToExcel(finalReport.summary, finalReport.shiftEntries);
      }

      setActualCashInput('');
      setHandoverNote('');
      setSelectedOpenShiftId('');
      setNotice({
        type: 'ok',
        text: `Shift closed & Z-Report (${exportMode.toUpperCase()}) downloaded.`,
      });
    } catch (err: any) {
      setNotice({ type: 'err', text: err?.message || 'Failed to close shift.' });
    } finally {
      setSubmitting(false);
    }
  };

  const handleDownloadClosedShift = (shift: PosShiftDoc, fmt: 'pdf' | 'excel') => {
    const built = buildShiftSummaryFromEntries(shift, allEntries, companyName);
    if (fmt === 'pdf') exportStaffReportToPdf(built.summary, built.shiftEntries);
    else exportStaffReportToExcel(built.summary, built.shiftEntries);
    setNotice({
      type: 'ok',
      text: `Z-Report (${fmt.toUpperCase()}) downloaded for ${shift.staffName}.`,
    });
  };

  if (loading) {
    return (
      <div className="bg-white border border-[#E2E8F0] rounded-2xl p-8 text-center text-xs text-[#64748B]">
        Loading shift drawer...
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {notice && (
        <div
          className={`px-4 py-2.5 rounded-xl border text-xs font-semibold flex items-center gap-2 ${
            notice.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-red-50 border-red-200 text-red-700'
          }`}
        >
          {notice.type === 'ok' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 shrink-0" />
          )}
          <span>{notice.text}</span>
        </div>
      )}

      {/* Manager switcher if multiple staff shifts are currently open */}
      {canViewAllStaff && openShifts.length > 1 && (
        <div className="flex flex-wrap items-center gap-2 bg-white border border-[#E2E8F0] rounded-2xl px-4 py-3">
          <span className="text-[11px] font-bold uppercase tracking-wider text-[#64748B]">
            Open Shifts ({openShifts.length}):
          </span>
          {openShifts.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => setSelectedOpenShiftId(s.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                myOpenShift?.id === s.id
                  ? 'bg-[#0F766E] text-white'
                  : 'bg-[#F1F5F9] text-[#475569] hover:bg-slate-200'
              }`}
            >
              {s.staffName} · {s.stationName}
            </button>
          ))}
        </div>
      )}

      {/* OPEN SHIFT CARD OR ACTIVE SHIFT LIVE DRAWER */}
      {!myOpenShift ? (
        <form
          onSubmit={handleOpenShift}
          className="bg-white border border-[#E2E8F0] rounded-2xl p-5 space-y-4"
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[#0F766E]">
                <PlayCircle className="w-3.5 h-3.5" />
                <span>Start of Shift</span>
              </div>
              <h3 className="text-base font-bold text-[#0F172A] mt-1">
                Open Cash Drawer &amp; Shift
              </h3>
              <p className="text-xs text-[#64748B] mt-0.5">
                Enter your starting cash float so your end-of-shift Z-Report automatically calculates
                expected cash handover.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wider text-[#64748B] mb-1.5">
                Station / Counter Name
              </label>
              <input
                type="text"
                value={stationNameInput}
                onChange={(e) => setStationNameInput(e.target.value)}
                placeholder="e.g. Sanur Counter, Beach Club Bar"
                className="w-full px-3.5 py-2.5 text-sm font-medium border border-[#CBD5E1] rounded-xl bg-[#F8FAFC] focus:bg-white focus:outline-none focus:border-[#0F766E]"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wider text-[#64748B] mb-1.5">
                Opening Cash Float (IDR)
              </label>
              <input
                type="number"
                min={0}
                step={10000}
                value={openingFloatInput}
                onChange={(e) => setOpeningFloatInput(e.target.value)}
                className="w-full px-3.5 py-2.5 text-sm font-bold tabular-nums border border-[#CBD5E1] rounded-xl bg-[#F8FAFC] focus:bg-white focus:outline-none focus:border-[#0F766E]"
              />
              <div className="flex flex-wrap gap-1.5 mt-2">
                {FLOAT_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setOpeningFloatInput(String(preset))}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold tabular-nums cursor-pointer transition-colors ${
                      Number(openingFloatInput) === preset
                        ? 'bg-[#0F766E] text-white'
                        : 'bg-[#F1F5F9] text-[#475569] hover:bg-slate-200'
                    }`}
                  >
                    {formatIDR(preset)}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="flex items-center justify-end pt-2 border-t border-[#F1F5F9]">
            <button
              type="submit"
              disabled={submitting}
              className="px-5 py-2.5 rounded-xl bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-50 text-white text-sm font-bold inline-flex items-center gap-2 transition-colors cursor-pointer"
            >
              <PlayCircle className="w-4 h-4" />
              <span>{submitting ? 'Opening Shift...' : 'Open Shift & Start Drawer'}</span>
            </button>
          </div>
        </form>
      ) : (
        liveActiveCalc && (
          <div className="bg-white border border-[#E2E8F0] rounded-2xl overflow-hidden">
            {/* Active Shift Header */}
            <div className="px-5 py-4 bg-[#F0FDFA] border-b border-[#CCFBF1] flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                  <span className="text-[11px] font-bold uppercase tracking-wider text-[#0F766E]">
                    Active Open Shift · {myOpenShift.stationName}
                  </span>
                </div>
                <div className="text-sm font-bold text-[#0F172A] mt-0.5">
                  {myOpenShift.staffName}
                </div>
                <div className="text-[11px] text-[#64748B] inline-flex items-center gap-1 mt-0.5">
                  <Clock className="w-3 h-3" />
                  <span>
                    Opened {new Date(myOpenShift.openedAt).toLocaleString('en-GB')} ·{' '}
                    {liveActiveCalc.summary.posOrderCount} POS · {liveActiveCalc.summary.topUpCount}{' '}
                    Top-Ups · {liveActiveCalc.summary.redeemCount} Redeems
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    exportStaffReportToExcel(liveActiveCalc.summary, liveActiveCalc.shiftEntries)
                  }
                  className="px-3 py-1.5 rounded-lg border border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] text-[#0F172A] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5 text-[#0F766E]" />
                  <span>Live Excel</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    exportStaffReportToPdf(liveActiveCalc.summary, liveActiveCalc.shiftEntries)
                  }
                  className="px-3 py-1.5 rounded-lg border border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] text-[#0F172A] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5 text-[#0F766E]" />
                  <span>Live PDF</span>
                </button>
              </div>
            </div>

            {/* Live Cash & Tender Breakdown */}
            <div className="p-5 space-y-5">
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5">
                  <div className="text-[11px] font-semibold text-[#64748B]">Opening Float</div>
                  <div className="text-lg font-bold text-[#0F172A] mt-1 tabular-nums">
                    {formatIDR(liveActiveCalc.recon.openingFloatIdr)}
                  </div>
                </div>

                <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5">
                  <div className="text-[11px] font-semibold text-[#64748B]">
                    Cash Sales &amp; Top-Ups
                  </div>
                  <div className="text-lg font-bold text-emerald-700 mt-1 tabular-nums">
                    +{formatIDR(liveActiveCalc.recon.cashCollectedIdr)}
                  </div>
                </div>

                <div className="rounded-xl border-2 border-[#0F766E] bg-[#F0FDFA] p-3.5">
                  <div className="text-[11px] font-bold text-[#0F766E] flex items-center gap-1">
                    <Banknote className="w-3.5 h-3.5" />
                    <span>Expected Cash in Drawer</span>
                  </div>
                  <div className="text-lg font-bold text-[#0F172A] mt-1 tabular-nums">
                    {formatIDR(liveActiveCalc.recon.expectedCashIdr)}
                  </div>
                </div>

                <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5">
                  <div className="text-[11px] font-semibold text-[#64748B] flex items-center gap-1">
                    <Wallet className="w-3.5 h-3.5 text-[#0F766E]" />
                    <span>Non-Cash &amp; Band Wallet</span>
                  </div>
                  <div className="text-xs font-semibold text-[#0F172A] mt-1.5 space-y-0.5 tabular-nums">
                    <div className="flex justify-between">
                      <span className="text-[#64748B]">QRIS:</span>
                      <span>{formatIDR(liveActiveCalc.recon.qrisCollectedIdr)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[#64748B]">Card/Bank:</span>
                      <span>
                        {formatIDR(
                          liveActiveCalc.recon.cardCollectedIdr +
                            liveActiveCalc.recon.transferCollectedIdr
                        )}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[#64748B]">Band Wallet:</span>
                      <span className="text-[#0F766E]">
                        {formatIDR(liveActiveCalc.recon.bandWalletSpentIdr)}
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Close Shift & Count Cash Drawer */}
              <div className="rounded-2xl border border-[#E2E8F0] bg-[#F8FAFC] p-4 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-[#0F766E]" />
                    <h4 className="text-xs font-bold uppercase tracking-wider text-[#0F172A]">
                      End-of-Shift Cash Count &amp; Close (Z-Report)
                    </h4>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActualCashInput(String(liveActiveCalc.recon.expectedCashIdr))}
                    className="text-xs font-bold text-[#0F766E] hover:underline cursor-pointer"
                  >
                    Fill Expected ({formatIDR(liveActiveCalc.recon.expectedCashIdr)})
                  </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold text-[#475569] mb-1">
                      Actual Physical Cash Counted (IDR)
                    </label>
                    <input
                      type="number"
                      min={0}
                      step={1000}
                      value={actualCashInput}
                      onChange={(e) => setActualCashInput(e.target.value)}
                      placeholder={String(liveActiveCalc.recon.expectedCashIdr)}
                      className="w-full px-3.5 py-2.5 text-sm font-bold tabular-nums border border-[#CBD5E1] rounded-xl bg-white focus:outline-none focus:border-[#0F766E]"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-[#475569] mb-1">
                      Handover Note (Optional)
                    </label>
                    <input
                      type="text"
                      value={handoverNote}
                      onChange={(e) => setHandoverNote(e.target.value)}
                      placeholder="e.g. Cash handed to Supervisor / Finance"
                      className="w-full px-3.5 py-2.5 text-sm border border-[#CBD5E1] rounded-xl bg-white focus:outline-none focus:border-[#0F766E]"
                    />
                  </div>
                </div>

                {/* Live Variance Readout */}
                {actualCashInput.trim() !== '' && liveActiveCalc.recon.varianceIdr !== undefined && (
                  <div
                    className={`px-3.5 py-2.5 rounded-xl border text-xs font-bold flex items-center justify-between tabular-nums ${
                      liveActiveCalc.recon.varianceIdr === 0
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                        : liveActiveCalc.recon.varianceIdr > 0
                        ? 'bg-[#F0FDFA] border-[#99F6E4] text-[#0F766E]'
                        : 'bg-red-50 border-red-200 text-red-700'
                    }`}
                  >
                    <span>
                      {liveActiveCalc.recon.varianceIdr === 0
                        ? 'Drawer Balanced — Exact Match'
                        : liveActiveCalc.recon.varianceIdr > 0
                        ? 'Cash Drawer Over (Surplus)'
                        : 'Cash Drawer Short (Missing Cash)'}
                    </span>
                    <span>
                      {liveActiveCalc.recon.varianceIdr > 0 ? '+' : ''}
                      {formatIDR(liveActiveCalc.recon.varianceIdr)}
                    </span>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => handleCloseShift('excel')}
                    className="px-4 py-2.5 rounded-xl border border-[#CBD5E1] bg-white hover:bg-slate-50 disabled:opacity-50 text-[#0F172A] text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <FileSpreadsheet className="w-4 h-4 text-[#0F766E]" />
                    <span>Close Shift &amp; Export Excel</span>
                  </button>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => handleCloseShift('pdf')}
                    className="px-4 py-2.5 rounded-xl bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <Lock className="w-4 h-4" />
                    <span>
                      {submitting ? 'Closing Shift...' : 'Close Shift & Download Z-Report PDF'}
                    </span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        )
      )}

      {/* RECENT CLOSED SHIFTS HISTORY */}
      <div className="bg-white border border-[#E2E8F0] rounded-2xl overflow-hidden">
        <div className="px-4 py-3 border-b border-[#F1F5F9] flex items-center justify-between">
          <h3 className="text-xs font-bold text-[#0F172A] uppercase tracking-wider">
            Recent Closed Shifts (Z-Reports) ({closedShifts.length})
          </h3>
        </div>

        {closedShifts.length === 0 ? (
          <div className="p-8 text-center text-xs text-[#64748B]">
            No closed shift Z-Reports yet. Open and close your first shift above.
          </div>
        ) : (
          <table className="w-full text-left text-xs tabular-nums">
            <thead className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
              <tr>
                <th className="py-2.5 px-4">Shift &amp; Staff</th>
                <th className="py-2.5 px-3 text-right">Expected Cash</th>
                <th className="py-2.5 px-3 text-right hidden sm:table-cell">Counted</th>
                <th className="py-2.5 px-3 text-right">Variance</th>
                <th className="py-2.5 px-4 text-right">Z-Report</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F1F5F9]">
              {closedShifts.map((s) => {
                const variance = Number(s.varianceIdr ?? 0);
                return (
                  <tr key={s.id} className="hover:bg-[#F8FAFC]">
                    <td className="py-3 px-4">
                      <div className="font-bold text-[#0F172A]">{s.staffName}</div>
                      <div className="text-[11px] text-[#64748B]">
                        {s.stationName} ·{' '}
                        {s.closedAt
                          ? new Date(s.closedAt).toLocaleString('en-GB', {
                              day: '2-digit',
                              month: 'short',
                              hour: '2-digit',
                              minute: '2-digit',
                            })
                          : s.openedAt.slice(0, 10)}
                      </div>
                    </td>
                    <td className="py-3 px-3 text-right font-semibold text-[#0F172A] whitespace-nowrap">
                      {formatIDR(s.expectedCashIdr || 0)}
                    </td>
                    <td className="py-3 px-3 text-right font-semibold text-[#475569] hidden sm:table-cell whitespace-nowrap">
                      {formatIDR(s.actualCashCountedIdr || 0)}
                    </td>
                    <td className="py-3 px-3 text-right font-bold whitespace-nowrap">
                      <span
                        className={
                          variance === 0
                            ? 'text-emerald-700'
                            : variance > 0
                            ? 'text-[#0F766E]'
                            : 'text-red-600'
                        }
                      >
                        {variance > 0 ? '+' : ''}
                        {formatIDR(variance)}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleDownloadClosedShift(s, 'pdf')}
                          className="px-2.5 py-1 rounded-lg bg-[#0F766E] hover:bg-[#115E59] text-white text-[11px] font-bold cursor-pointer"
                        >
                          PDF
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDownloadClosedShift(s, 'excel')}
                          className="px-2.5 py-1 rounded-lg border border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] text-[#0F172A] text-[11px] font-bold cursor-pointer"
                        >
                          Excel
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
