import React, { useEffect, useMemo, useState } from 'react';
import {
  addDoc,
  collection,
  doc,
  runTransaction,
  serverTimestamp,
  setDoc,
} from 'firebase/firestore';
import {
  ArrowRight,
  Banknote,
  Building2,
  CheckCircle2,
  Coins,
  CreditCard,
  QrCode,
  Radio,
  RefreshCw,
} from 'lucide-react';
import { auth, db } from '../../lib/firebase';
import { UserProfile } from '../../types';
import {
  executeAtomicNfcTap,
  todayLocalYmd,
} from '../../lib/erpBlueprintEngine';
import { physicalIdsMatch } from '../../lib/nfcEngine';
import {
  formatBandBookingCode,
  getBandCoinBalance,
  NFC_COIN_VALUE_IDR,
  playNfcBeep,
  StoredWristbandDoc,
} from './nfcHubHelpers';
import { useContinuousNfcScanner } from './useContinuousNfcScanner';

type TopUpPaymentMethod = 'Cash (IDR)' | 'QRIS' | 'Card / EDC' | 'Bank Transfer';

interface CounterTopUpPageProps {
  wristbands?: StoredWristbandDoc[];
  currentUserProfile?: UserProfile | null;
  initialBandId?: string;
  onGoToPosWithBand?: (bandId: string) => void;
}

const PRESET_POINTS = [50, 100, 250, 500, 1000];

const formatIDR = (val: number) =>
  `Rp ${Math.round(Number(val || 0)).toLocaleString('id-ID')}`;

function getBandCodeForDoc(w: StoredWristbandDoc): string {
  if (w.bandCode) return w.bandCode;
  return formatBandBookingCode(w.bookingId || 'CASPLA', w.bandSuffix || 'A1');
}

function getBandBookingIdForDoc(w: StoredWristbandDoc): string {
  return w.bandBookingId || `${w.bookingId || 'CASPLA'}-${w.bandSuffix || 'A1'}`;
}

export default function CounterTopUpPage({
  wristbands = [],
  currentUserProfile,
  initialBandId = '',
  onGoToPosWithBand,
}: CounterTopUpPageProps) {
  const [selectedBandId, setSelectedBandId] = useState(initialBandId);
  const [bandSearch, setBandSearch] = useState('');
  const [pointsInput, setPointsInput] = useState<string>('250');
  const [paymentMethod, setPaymentMethod] = useState<TopUpPaymentMethod>('Cash (IDR)');
  const [cashReceivedInput, setCashReceivedInput] = useState<string>('');
  const [receiptNote, setReceiptNote] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    title: string;
    detail?: string;
    bandId?: string;
  } | null>(null);

  useEffect(() => {
    if (initialBandId) {
      setSelectedBandId(initialBandId);
    }
  }, [initialBandId]);

  const activeWristbands = useMemo(
    () => (wristbands || []).filter((w) => w.status === 'active'),
    [wristbands]
  );

  const selectedBand = useMemo(
    () => activeWristbands.find((w) => w.id === selectedBandId) || null,
    [activeWristbands, selectedBandId]
  );

  const filteredWristbands = useMemo(() => {
    const q = bandSearch.trim().toLowerCase();
    if (!q) return activeWristbands.slice(0, 20);
    return activeWristbands
      .filter((w) => {
        const code = getBandCodeForDoc(w).toLowerCase();
        return (
          code.includes(q) ||
          (w.uid || '').toLowerCase().includes(q) ||
          (w.guestName || '').toLowerCase().includes(q)
        );
      })
      .slice(0, 20);
  }, [activeWristbands, bandSearch]);

  const scanner = useContinuousNfcScanner({
    enabled: true,
    onScan: (payload) => {
      const candidates = [payload.lookupKey, payload.uid, payload.bandBookingId, payload.raw]
        .filter(Boolean)
        .map((s) => String(s).trim());

      const matched = activeWristbands.find((w) => {
        const code = getBandCodeForDoc(w).replace(/^#/, '').toUpperCase();
        const bbi = (w.bandBookingId || '').replace(/^#/, '').toUpperCase();
        return candidates.some((c) => {
          const norm = c.replace(/^#/, '').toUpperCase();
          return (
            norm === code ||
            (bbi && norm === bbi) ||
            norm === (w.id || '').toUpperCase() ||
            physicalIdsMatch(c, w.uid) ||
            (w.chipUid ? physicalIdsMatch(c, w.chipUid) : false)
          );
        });
      });

      if (matched) {
        playNfcBeep('ok', true);
        setSelectedBandId(matched.id);
        setBandSearch('');
        setFeedback({
          type: 'success',
          title: `Band Ready: ${getBandCodeForDoc(matched)} · ${matched.guestName || 'Guest'}`,
          detail: `Current balance: ${getBandCoinBalance(matched).toLocaleString()} Pts`,
        });
      } else {
        playNfcBeep('err', true);
        setFeedback({
          type: 'error',
          title: 'Active wristband not found',
          detail: `Scanned ID (${payload.lookupKey || payload.uid}) is not assigned to an active guest.`,
        });
      }
    },
  });

  const parsedPoints = useMemo(() => {
    const n = parseInt(pointsInput.replace(/[^0-9]/g, ''), 10);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }, [pointsInput]);

  const amountIdr = parsedPoints * NFC_COIN_VALUE_IDR;
  const currentPoints = selectedBand ? getBandCoinBalance(selectedBand) : 0;
  const projectedPoints = currentPoints + parsedPoints;

  const parsedCashReceived = useMemo(() => {
    const n = parseInt(cashReceivedInput.replace(/[^0-9]/g, ''), 10);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }, [cashReceivedInput]);

  const changeDueIdr =
    paymentMethod === 'Cash (IDR)' && parsedCashReceived > 0
      ? Math.max(0, parsedCashReceived - amountIdr)
      : 0;

  const handleConfirmTopUp = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);

    if (!selectedBand) {
      setFeedback({
        type: 'error',
        title: 'Select or tap a guest wristband first.',
      });
      return;
    }
    if (parsedPoints <= 0) {
      setFeedback({
        type: 'error',
        title: 'Enter a valid point amount.',
      });
      return;
    }

    setSubmitting(true);
    const nowIso = new Date().toISOString();
    const todayStr = todayLocalYmd();
    const refCode = `TOP-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
    const staffEmail = auth.currentUser?.email || currentUserProfile?.email || 'counter-staff';
    const bandCode = getBandCodeForDoc(selectedBand);
    const bandBookingId = getBandBookingIdForDoc(selectedBand);

    try {
      const bandRef = doc(db, 'rfid_wristbands', selectedBand.id);
      let updatedPoints = 0;

      await runTransaction(db, async (tx) => {
        const snap = await tx.get(bandRef);
        if (!snap.exists()) throw new Error('Wristband record not found.');
        const data = snap.data() as any;
        const livePts = getBandCoinBalance({ id: snap.id, ...data });
        updatedPoints = livePts + parsedPoints;
        const updatedWalletIdr = updatedPoints * NFC_COIN_VALUE_IDR;

        const prevHistory = Array.isArray(data.bandHistory) ? data.bandHistory : [];
        const historyEntry = {
          id: `topup_${Date.now()}`,
          timestamp: nowIso,
          bandDocId: selectedBand.id,
          bandBookingId,
          bandSuffix: selectedBand.bandSuffix || 'A1',
          uid: selectedBand.uid,
          bookingId: selectedBand.bookingId || refCode,
          slotIndex: Number(selectedBand.slotIndex || 1),
          slotLabel: selectedBand.slotLabel || 'Guest #1',
          actionType: 'POINTS_TOPUP' as const,
          title: `Counter Top-Up (+${parsedPoints.toLocaleString()} Pts)`,
          details: `${paymentMethod} · ${formatIDR(amountIdr)}${receiptNote.trim() ? ` · ${receiptNote.trim()}` : ''}`,
          pointsDelta: parsedPoints,
          balanceAfter: updatedPoints,
          staffName: staffEmail,
        };

        tx.update(bandRef, {
          pointsBalance: updatedPoints,
          walletBalance: updatedWalletIdr,
          balance: updatedPoints,
          bandHistory: [historyEntry, ...prevHistory].slice(0, 60),
          lastActionAt: nowIso,
          lastActionSummary: `Top-Up: +${parsedPoints.toLocaleString()} Pts (${paymentMethod})`,
          updatedAt: serverTimestamp(),
        });
      });

      await addDoc(collection(db, 'nfc_transactions'), {
        refCode,
        type: 'TOP_UP',
        uid: selectedBand.uid || '',
        bandDocId: selectedBand.id,
        bandBookingId,
        bandCode,
        bookingId: selectedBand.bookingId || '',
        guestName: selectedBand.guestName || 'Guest',
        pointsDelta: parsedPoints,
        pointsBalanceAfter: updatedPoints,
        balanceAfter: updatedPoints,
        amountIdr,
        paymentMethod,
        receiptNote: receiptNote.trim() || undefined,
        createdAt: nowIso,
        serverCreatedAt: serverTimestamp(),
        operatorEmail: staffEmail,
      });

      await addDoc(collection(db, 'rfid_logs'), {
        uid: selectedBand.uid || '',
        bandDocId: selectedBand.id,
        bandBookingId,
        bandCode,
        bookingId: selectedBand.bookingId || refCode,
        guestName: selectedBand.guestName || 'Guest',
        action: `Counter Top-Up: +${parsedPoints.toLocaleString()} Pts via ${paymentMethod}`,
        location: 'Counter Top-Up',
        timestamp: nowIso,
        amount: amountIdr,
        points: parsedPoints,
        status: 'success',
        category: 'topup',
        operatorEmail: staffEmail,
      }).catch(() => {});

      await addDoc(collection(db, 'accounting_entries'), {
        date: todayStr,
        createdAt: nowIso,
        type: 'LIABILITY',
        category: 'NFC Wristband Deposit (Prepaid)',
        description: `Band Top-Up Deposit +${parsedPoints.toLocaleString()} Pts (${bandCode} - ${selectedBand.guestName || 'Guest'}) via ${paymentMethod}`,
        amount: amountIdr,
        paymentMethod,
        bookingId: selectedBand.bookingId || '',
        reference: refCode,
        status: 'POSTED',
      }).catch(() => {});

      try {
        await executeAtomicNfcTap({
          idempotencyKey: `topup_${selectedBand.id}_${refCode}`,
          nfcUid: selectedBand.uid || bandCode,
          bandDocId: selectedBand.id,
          bookingId: selectedBand.bookingId || refCode,
          divisionCode: '00',
          tapMode: 'TOPUP_POINT',
          itemName: `Counter Top-Up (${paymentMethod})`,
          qty: parsedPoints,
          amountIDR: amountIdr,
          deductBandBalanceInTransaction: false,
          staffName: staffEmail,
        });
      } catch {
        // Non-blocking ERP journal sync
      }

      try {
        const debitCode = paymentMethod === 'Cash (IDR)' ? '1-00-01' : '1-00-02';
        const debitName =
          paymentMethod === 'Cash (IDR)'
            ? 'Kas Operasional (Cash on Hand)'
            : 'Bank BCA Operasional / QRIS / EDC';
        await setDoc(doc(db, 'accounting_journals', `jv_topup_${refCode}`), {
          entryNo: `JV-${refCode}`,
          date: todayStr,
          reference: refCode,
          description: `Band Point Top-Up ${bandCode} (+${parsedPoints.toLocaleString()} Pts via ${paymentMethod})`,
          source: 'NFC_TOPUP',
          status: 'posted',
          totalDebit: amountIdr,
          totalCredit: amountIdr,
          lines: [
            {
              accountCode: debitCode,
              accountName: debitName,
              divisionCode: '00',
              debit: amountIdr,
              credit: 0,
              memo: `Top-Up ${bandCode} (${paymentMethod})`,
            },
            {
              accountCode: '2-00-02',
              accountName: 'Deposit Gelang NFC Tamu (Unearned Points)',
              divisionCode: '00',
              debit: 0,
              credit: amountIdr,
              memo: `Guest Deposit ${selectedBand.guestName || 'Guest'}`,
            },
          ],
          createdBy: staffEmail,
          createdAt: serverTimestamp(),
        });
      } catch {
        // Non-blocking enterprise journal sync
      }

      playNfcBeep('ok', true);
      setCashReceivedInput('');
      setReceiptNote('');
      setFeedback({
        type: 'success',
        title: `Added +${parsedPoints.toLocaleString()} Pts to ${bandCode} (${refCode})`,
        detail: `${selectedBand.guestName || 'Guest'} · ${formatIDR(amountIdr)} via ${paymentMethod} · New balance: ${updatedPoints.toLocaleString()} Pts (No chip rewrite needed).`,
        bandId: selectedBand.id,
      });
    } catch (err: any) {
      playNfcBeep('err', true);
      setFeedback({
        type: 'error',
        title: 'Top-up failed',
        detail: err?.message || 'Could not add points to wristband.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="max-w-3xl mx-auto space-y-5">
      <div>
        <p className="text-xs font-semibold uppercase tracking-wider text-[#0F766E]">
          Wristband Deposit · Zero Chip Rewrite
        </p>
        <h1 className="text-2xl font-bold text-slate-900 tracking-tight mt-0.5">
          Top Up Point
        </h1>
        <p className="text-sm text-slate-500 mt-0.5">
          Tap a guest wristband to add prepaid points (1 Pt = Rp 1.000). Recorded as Deposit until spent and redeemed.
        </p>
      </div>

      {feedback && (
        <div
          className={`rounded-2xl border px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          <div className="flex items-start gap-2.5">
            <CheckCircle2
              className={`w-5 h-5 shrink-0 mt-0.5 ${
                feedback.type === 'success' ? 'text-emerald-600' : 'text-red-600'
              }`}
            />
            <div>
              <p className="text-sm font-bold">{feedback.title}</p>
              {feedback.detail && <p className="text-xs opacity-90 mt-0.5">{feedback.detail}</p>}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {feedback.type === 'success' && feedback.bandId && onGoToPosWithBand && (
              <button
                type="button"
                onClick={() => onGoToPosWithBand(feedback.bandId!)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold transition-colors cursor-pointer"
              >
                <span>Open POS</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setFeedback(null)}
              className="text-xs font-semibold opacity-70 hover:opacity-100 cursor-pointer px-2 py-1"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      <form
        onSubmit={handleConfirmTopUp}
        className="bg-white border border-[#EBE9E2] rounded-2xl p-6 space-y-6"
      >
        {/* Step 1: Select / Tap Guest Wristband */}
        <div className="p-4 rounded-xl bg-[#F0FDFA] border border-[#99F6E4] space-y-2.5">
          <div className="flex items-center justify-between gap-2 text-xs font-bold uppercase tracking-wide text-[#0F766E]">
            <span className="flex items-center gap-1.5">
              <Radio className="w-4 h-4" />
              <span>1. Guest Wristband</span>
            </span>
            {scanner.status === 'tap_to_arm' ? (
              <button
                type="button"
                onClick={() => scanner.armScanner()}
                className="text-xs font-semibold underline text-[#0F766E] hover:text-[#115E59] cursor-pointer"
              >
                Enable NFC Tap
              </button>
            ) : (
              <span className="text-[11px] font-medium normal-case text-[#115E59]">
                {scanner.status === 'scanning' ? 'NFC Ready · Tap band' : 'Reader Ready · Tap band'}
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <input
              type="text"
              value={bandSearch}
              onChange={(e) => setBandSearch(e.target.value)}
              placeholder="Tap band or search #Code / guest..."
              className="w-full px-3 py-2 text-sm bg-white border border-[#99F6E4] rounded-xl focus:outline-none focus:ring-2 focus:ring-[#0F766E]/25"
            />
            <select
              value={selectedBandId}
              onChange={(e) => setSelectedBandId(e.target.value)}
              className="w-full px-3 py-2 text-sm bg-white border border-[#99F6E4] rounded-xl focus:outline-none font-medium cursor-pointer"
            >
              <option value="">-- Select Active Wristband --</option>
              {filteredWristbands.map((w) => {
                const pts = getBandCoinBalance(w);
                return (
                  <option key={w.id} value={w.id}>
                    {getBandCodeForDoc(w)} · {w.guestName || 'Guest'} ({pts.toLocaleString()} Pts)
                  </option>
                );
              })}
            </select>
          </div>

          {selectedBand && (
            <div className="pt-2 flex flex-wrap items-center justify-between gap-3 text-sm border-t border-[#99F6E4]/70">
              <div>
                <span className="font-bold text-slate-900">{selectedBand.guestName || 'Guest'}</span>
                <span className="text-xs text-[#115E59] ml-2 tabular-nums">
                  {getBandCodeForDoc(selectedBand)}
                </span>
              </div>
              <div className="tabular-nums text-xs text-[#115E59]">
                Current:{' '}
                <strong className="text-sm text-[#0F766E]">{currentPoints.toLocaleString()} Pts</strong>
                {parsedPoints > 0 && (
                  <>
                    {' '}→ After:{' '}
                    <strong className="text-sm text-emerald-700">{projectedPoints.toLocaleString()} Pts</strong>
                  </>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Step 2: Top-Up Amount */}
        <div className="space-y-3">
          <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            2. Point Amount (1 Pt = Rp 1.000)
          </div>
          <div className="grid grid-cols-3 sm:grid-cols-5 gap-2">
            {PRESET_POINTS.map((preset) => {
              const active = parsedPoints === preset;
              return (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setPointsInput(String(preset))}
                  className={`py-2.5 px-2 rounded-xl border text-center transition-colors cursor-pointer tabular-nums ${
                    active
                      ? 'bg-[#0F766E] border-[#0F766E] text-white'
                      : 'bg-white border-slate-200 text-slate-800 hover:bg-slate-50'
                  }`}
                >
                  <div className="text-sm font-bold">{preset.toLocaleString()} Pts</div>
                  <div className={`text-[11px] mt-0.5 ${active ? 'text-teal-100' : 'text-slate-500'}`}>
                    {formatIDR(preset * NFC_COIN_VALUE_IDR)}
                  </div>
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                Custom Points
              </label>
              <input
                type="number"
                min={1}
                step={1}
                value={pointsInput}
                onChange={(e) => setPointsInput(e.target.value)}
                placeholder="Enter points..."
                className="w-full px-3.5 py-2.5 text-sm font-semibold tabular-nums border border-slate-200 rounded-xl bg-slate-50 focus:bg-white focus:outline-none focus:border-[#0F766E]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                Amount to Collect (IDR)
              </label>
              <div className="w-full px-3.5 py-2.5 text-sm font-bold tabular-nums border border-slate-200 rounded-xl bg-slate-50 text-[#0F766E]">
                {formatIDR(amountIdr)}
              </div>
            </div>
          </div>
        </div>

        {/* Step 3: Payment Method */}
        <div className="space-y-3">
          <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            3. Payment Method
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {(
              [
                { id: 'Cash (IDR)', label: 'Cash', icon: Banknote },
                { id: 'QRIS', label: 'QRIS', icon: QrCode },
                { id: 'Card / EDC', label: 'Card / EDC', icon: CreditCard },
                { id: 'Bank Transfer', label: 'Transfer', icon: Building2 },
              ] as Array<{
                id: TopUpPaymentMethod;
                label: string;
                icon: React.ComponentType<{ className?: string }>;
              }>
            ).map((opt) => {
              const Icon = opt.icon;
              const active = paymentMethod === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setPaymentMethod(opt.id)}
                  className={`flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-xl border text-xs font-semibold transition-colors cursor-pointer ${
                    active
                      ? 'bg-[#0F766E] border-[#0F766E] text-white'
                      : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{opt.label}</span>
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {paymentMethod === 'Cash (IDR)' && (
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Cash Received (Optional · Change Calculator)
                </label>
                <input
                  type="number"
                  min={0}
                  step={1000}
                  value={cashReceivedInput}
                  onChange={(e) => setCashReceivedInput(e.target.value)}
                  placeholder="e.g. 500000"
                  className="w-full px-3.5 py-2 text-sm tabular-nums border border-slate-200 rounded-xl bg-slate-50 focus:bg-white focus:outline-none focus:border-[#0F766E]"
                />
                {parsedCashReceived > 0 && (
                  <p className="text-xs mt-1 tabular-nums text-slate-600">
                    Change due:{' '}
                    <strong className="text-[#0F766E]">{formatIDR(changeDueIdr)}</strong>
                  </p>
                )}
              </div>
            )}
            <div className={paymentMethod === 'Cash (IDR)' ? '' : 'sm:col-span-2'}>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                Receipt / Reference Note (Optional)
              </label>
              <input
                type="text"
                value={receiptNote}
                onChange={(e) => setReceiptNote(e.target.value)}
                placeholder="e.g. Lobby desk #1 or QRIS ref..."
                className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-xl bg-slate-50 focus:bg-white focus:outline-none focus:border-[#0F766E]"
              />
            </div>
          </div>
        </div>

        {/* Submit */}
        <div className="pt-4 border-t border-[#EBE9E2] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="tabular-nums">
            <div className="text-xs text-slate-500">Deposit Summary</div>
            <div className="text-lg font-bold text-slate-900">
              +{parsedPoints.toLocaleString()} Pts{' '}
              <span className="text-sm font-semibold text-[#0F766E]">({formatIDR(amountIdr)})</span>
            </div>
          </div>
          <button
            type="submit"
            disabled={submitting || !selectedBand || parsedPoints <= 0}
            className="px-6 py-3 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-sm font-bold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
          >
            {submitting ? (
              <>
                <RefreshCw className="w-4 h-4 animate-spin" />
                <span>Adding Points...</span>
              </>
            ) : (
              <>
                <Coins className="w-4 h-4" />
                <span>Confirm Top Up</span>
              </>
            )}
          </button>
        </div>
      </form>
    </div>
  );
}
