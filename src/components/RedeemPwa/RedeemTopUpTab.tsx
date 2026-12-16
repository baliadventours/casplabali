import React, { useEffect, useState } from 'react';
import {
  addDoc,
  collection,
  doc,
  runTransaction,
  serverTimestamp,
  setDoc,
} from 'firebase/firestore';
import {
  AlertTriangle,
  ArrowRight,
  Banknote,
  Briefcase,
  CheckCircle2,
  Coins,
  CreditCard,
  Loader2,
  QrCode,
  ScanLine,
  UserPlus,
  Wallet,
} from 'lucide-react';
import { auth, db } from '../../lib/firebase';
import {
  formatBandBookingCode,
  getBandCoinBalance,
  NFC_COIN_VALUE_IDR,
  playNfcBeep,
  StoredWristbandDoc,
} from '../Admin/nfcHubHelpers';
import { postDoubleEntryJournal, todayLocalYmd } from '../../lib/erpBlueprintEngine';
import {
  AgentDirectoryEntry,
  issueWalkInBandWithTopUp,
} from '../../lib/posAddonEngine';

interface RedeemTopUpTabProps {
  attachedBand: StoredWristbandDoc | null;
  staffEmail: string;
  prefillPoints?: number | null;
  agents?: AgentDirectoryEntry[];
  readyBandIds?: string[];
  onRequestScanBand: () => void;
  onClearPrefillPoints?: () => void;
  onReturnToPos?: () => void;
  onWalkInBandIssued?: (bandDocId: string) => void;
}

type TopUpTender = 'Cash (IDR)' | 'QRIS' | 'Card / EDC' | 'Bank Transfer';

const QUICK_TOPUP_POINTS = [100, 250, 500, 1000, 1500];

const formatIDR = (val: number) =>
  `Rp ${Math.round(Number(val || 0)).toLocaleString('id-ID')}`;

export default function RedeemTopUpTab({
  attachedBand,
  staffEmail,
  prefillPoints,
  agents = [],
  readyBandIds = [],
  onRequestScanBand,
  onClearPrefillPoints,
  onReturnToPos,
  onWalkInBandIssued,
}: RedeemTopUpTabProps) {
  const [pointsInput, setPointsInput] = useState('250');
  const [tender, setTender] = useState<TopUpTender>('Cash (IDR)');
  const [cashReceived, setCashReceived] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    title: string;
    detail?: string;
  } | null>(null);

  // Walk-In Band Issuance state (for guests without an existing pre-booked band)
  const [showWalkInForm, setShowWalkInForm] = useState(false);
  const [walkInUid, setWalkInUid] = useState('');
  const [walkInGuestName, setWalkInGuestName] = useState('');
  const [walkInGuestPhone, setWalkInGuestPhone] = useState('');
  const [walkInAgentId, setWalkInAgentId] = useState('');
  const [walkInPoints, setWalkInPoints] = useState('500');
  const [walkInTender, setWalkInTender] = useState<TopUpTender>('Cash (IDR)');
  const [walkInBusy, setWalkInBusy] = useState(false);

  useEffect(() => {
    if (prefillPoints && prefillPoints > 0) {
      setPointsInput(String(prefillPoints));
    }
  }, [prefillPoints]);

  const pointsToAdd = Math.max(0, Math.round(Number(pointsInput || 0)));
  const amountIdr = pointsToAdd * NFC_COIN_VALUE_IDR;
  const currentBalance = attachedBand ? getBandCoinBalance(attachedBand) : 0;
  const cashNum = Math.max(0, Number(cashReceived.replace(/[^0-9]/g, '') || 0));
  const changeDue = cashNum >= amountIdr ? cashNum - amountIdr : 0;

  const handleIssueWalkInBand = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    const chosenUid = walkInUid.trim() || readyBandIds[0] || '';
    if (!chosenUid) {
      setFeedback({
        type: 'error',
        title: 'Enter or select a physical wristband ID to pair for this walk-in guest.',
      });
      return;
    }

    setWalkInBusy(true);
    try {
      const selectedAg = agents.find((a) => a.id === walkInAgentId) || null;
      const issued = await issueWalkInBandWithTopUp({
        physicalUid: chosenUid,
        guestName: walkInGuestName.trim() || 'Walk-In Guest',
        guestPhone: walkInGuestPhone.trim(),
        initialPoints: Math.max(0, Math.round(Number(walkInPoints || 0))),
        tender: walkInTender,
        agent: selectedAg ? { id: selectedAg.id, name: selectedAg.name } : null,
        staffEmail,
      });

      playNfcBeep('ok', true);
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate([30, 30]);
      }

      setShowWalkInForm(false);
      setWalkInUid('');
      setWalkInGuestName('');
      setWalkInGuestPhone('');
      setWalkInAgentId('');
      setFeedback({
        type: 'success',
        title: `Walk-In Band ${issued.bandCode} Issued (+${issued.pointsBalance.toLocaleString()} Pts)`,
        detail: `${walkInGuestName.trim() || 'Walk-In Guest'} is now attached and ready to purchase add-ons at POS.`,
      });
      onWalkInBandIssued?.(issued.bandDocId);
    } catch (err: any) {
      playNfcBeep('err', true);
      setFeedback({
        type: 'error',
        title: 'Could not issue Walk-In Band',
        detail: err?.message || 'Please check band ID and retry.',
      });
    } finally {
      setWalkInBusy(false);
    }
  };

  if (!attachedBand || showWalkInForm) {
    return (
      <div className="max-w-lg mx-auto space-y-4">
        {feedback && (
          <div
            className={`p-3.5 rounded-2xl border flex items-start gap-2.5 text-xs ${
              feedback.type === 'error'
                ? 'bg-red-50 border-red-200 text-red-700'
                : 'bg-emerald-50 border-emerald-200 text-emerald-800'
            }`}
          >
            {feedback.type === 'error' ? (
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
            ) : (
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" />
            )}
            <div>
              <div className="font-bold">{feedback.title}</div>
              {feedback.detail && <div className="mt-0.5 opacity-90">{feedback.detail}</div>}
            </div>
          </div>
        )}

        {!showWalkInForm && !attachedBand ? (
          <div className="bg-white rounded-2xl border border-[#E2E8F0] p-7 text-center space-y-4">
            <div className="w-14 h-14 rounded-2xl bg-[#F0FDFA] border border-[#99F6E4] text-[#0F766E] flex items-center justify-center mx-auto">
              <Wallet className="w-6 h-6" />
            </div>
            <div className="space-y-1">
              <h2 className="text-lg font-bold text-[#0F172A]">Top Up Wristband Points</h2>
              <p className="text-xs text-[#64748B] leading-relaxed">
                Scan a guest&apos;s existing wristband to add points via Cash, QRIS, Card, or Bank Transfer—or issue a new Walk-In Band for spot guests.
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
              <button
                type="button"
                onClick={onRequestScanBand}
                className="min-h-[46px] px-4 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-sm font-bold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                <ScanLine className="w-4 h-4" />
                <span>Scan Guest Band</span>
              </button>
              <button
                type="button"
                onClick={() => setShowWalkInForm(true)}
                className="min-h-[46px] px-4 rounded-xl bg-white border border-[#0F766E] text-[#0F766E] hover:bg-[#F0FDFA] text-sm font-bold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                <UserPlus className="w-4 h-4" />
                <span>Issue Walk-In Band</span>
              </button>
            </div>
          </div>
        ) : (
          <form
            onSubmit={handleIssueWalkInBand}
            className="bg-white rounded-2xl border border-[#E2E8F0] p-5 space-y-4"
          >
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#EEF2F6]">
              <div>
                <h2 className="text-base font-bold text-[#0F172A]">
                  Issue Walk-In Band + Initial Points
                </h2>
                <p className="text-xs text-[#64748B]">
                  Pairs a strap once in database &amp; loads starting points for POS add-ons.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowWalkInForm(false)}
                className="text-xs font-semibold text-slate-500 hover:text-slate-800 cursor-pointer"
              >
                Cancel
              </button>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-[#475569]">
                Physical Band ID / Chip UID
              </label>
              <input
                type="text"
                value={walkInUid}
                onChange={(e) => setWalkInUid(e.target.value)}
                placeholder="Scan or type Band UID (e.g. 040A909A/1001)"
                className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-sm font-mono font-bold text-[#0F172A] focus:bg-white focus:border-[#0F766E] focus:outline-none"
                required
              />
              {readyBandIds.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {readyBandIds.slice(0, 6).map((rid) => (
                    <button
                      key={rid}
                      type="button"
                      onClick={() => setWalkInUid(rid)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-mono font-semibold border cursor-pointer ${
                        walkInUid === rid
                          ? 'bg-[#0F766E] text-white border-[#0F766E]'
                          : 'bg-[#F8FAFC] text-[#334155] border-[#E2E8F0] hover:border-[#0F766E]'
                      }`}
                    >
                      {rid}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-semibold text-[#475569]">Guest Name</label>
                <input
                  type="text"
                  value={walkInGuestName}
                  onChange={(e) => setWalkInGuestName(e.target.value)}
                  placeholder="Guest full name"
                  className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-sm text-[#0F172A] focus:bg-white focus:border-[#0F766E] focus:outline-none"
                  required
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-semibold text-[#475569]">
                  WhatsApp / Phone (optional)
                </label>
                <input
                  type="text"
                  value={walkInGuestPhone}
                  onChange={(e) => setWalkInGuestPhone(e.target.value)}
                  placeholder="+62..."
                  className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-sm text-[#0F172A] focus:bg-white focus:border-[#0F766E] focus:outline-none"
                />
              </div>
            </div>

            {agents.length > 0 && (
              <div className="space-y-1">
                <label className="text-xs font-semibold text-[#475569] flex items-center gap-1.5">
                  <Briefcase className="w-3.5 h-3.5 text-[#0F766E]" />
                  <span>Referred by Travel Agent (optional — Commission Only on POS)</span>
                </label>
                <select
                  value={walkInAgentId}
                  onChange={(e) => setWalkInAgentId(e.target.value)}
                  className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-sm text-[#0F172A] focus:bg-white focus:border-[#0F766E] focus:outline-none"
                >
                  <option value="">Direct Walk-In Guest (No Travel Agent)</option>
                  {agents.map((ag) => (
                    <option key={ag.id} value={ag.id}>
                      {ag.name} ({ag.onSiteCommissionRatePct ?? ag.commissionRatePct ?? ag.commissionRate ?? 10}% POS Comm)
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-semibold text-[#475569]">Starting Points</label>
                <input
                  type="number"
                  inputMode="numeric"
                  min={0}
                  value={walkInPoints}
                  onChange={(e) => setWalkInPoints(e.target.value)}
                  className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-sm font-bold text-[#0F172A] tabular-nums focus:bg-white focus:border-[#0F766E] focus:outline-none"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-semibold text-[#475569]">Amount to Collect</label>
                <div className="min-h-[44px] px-3.5 rounded-xl bg-[#F0FDFA] border border-[#99F6E4] flex items-center text-sm font-bold text-[#0F766E] tabular-nums">
                  {formatIDR(Math.max(0, Number(walkInPoints || 0)) * NFC_COIN_VALUE_IDR)}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  { id: 'Cash (IDR)', label: 'Cash', icon: Banknote },
                  { id: 'QRIS', label: 'QRIS', icon: QrCode },
                  { id: 'Card / EDC', label: 'Card / EDC', icon: CreditCard },
                  { id: 'Bank Transfer', label: 'Transfer', icon: Coins },
                ] as const
              ).map((opt) => {
                const Icon = opt.icon;
                const active = walkInTender === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setWalkInTender(opt.id)}
                    className={`min-h-[42px] px-3 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                      active
                        ? 'bg-[#0F172A] border-[#0F172A] text-white'
                        : 'bg-[#F8FAFC] border-[#E2E8F0] text-[#334155] hover:bg-slate-100'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    <span>{opt.label}</span>
                  </button>
                );
              })}
            </div>

            <button
              type="submit"
              disabled={walkInBusy}
              className="w-full min-h-[48px] rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-sm font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
            >
              {walkInBusy ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <>
                  <UserPlus className="w-4 h-4" />
                  <span>Activate Band &amp; Load Points</span>
                </>
              )}
            </button>
          </form>
        )}
      </div>
    );
  }

  const bandCode =
    attachedBand.bandCode ||
    formatBandBookingCode(attachedBand.bookingId || 'CASPLA', attachedBand.bandSuffix || 'A1');

  const handleSubmitTopUp = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    if (pointsToAdd <= 0) {
      setFeedback({ type: 'error', title: 'Enter a valid point amount above 0.' });
      return;
    }

    setBusy(true);
    try {
      const nowIso = new Date().toISOString();
      const todayStr = todayLocalYmd();
      const refCode = `TOP-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
      const operatorEmail = auth.currentUser?.email || staffEmail || 'counter-staff';

      let updatedBalance = currentBalance + pointsToAdd;

      const bandRef = doc(db, 'rfid_wristbands', attachedBand.id);
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(bandRef);
        if (!snap.exists()) throw new Error('Wristband record not found.');
        const data = snap.data() as any;
        const liveCoins = getBandCoinBalance({ id: snap.id, ...data });
        updatedBalance = liveCoins + pointsToAdd;

        const prevHistory = Array.isArray(data.bandHistory) ? data.bandHistory : [];
        const historyEntry = {
          id: `topup_${Date.now()}`,
          timestamp: nowIso,
          bandDocId: attachedBand.id,
          bandBookingId:
            attachedBand.bandBookingId ||
            `${attachedBand.bookingId || 'CASPLA'}-${attachedBand.bandSuffix || 'A1'}`,
          bandSuffix: attachedBand.bandSuffix || 'A1',
          uid: attachedBand.uid,
          bookingId: attachedBand.bookingId || '',
          slotIndex: Number(attachedBand.slotIndex || 1),
          slotLabel: attachedBand.slotLabel || 'Guest #1',
          actionType: 'POINTS_TOPUP',
          title: `Top-Up +${pointsToAdd.toLocaleString()} Pts`,
          details: `${tender} (${refCode})`,
          pointsDelta: pointsToAdd,
          balanceAfter: updatedBalance,
          staffName: operatorEmail,
        };

        tx.update(bandRef, {
          pointsBalance: updatedBalance,
          walletBalance: updatedBalance * NFC_COIN_VALUE_IDR,
          balance: updatedBalance,
          bandHistory: [historyEntry, ...prevHistory].slice(0, 60),
          lastActionAt: nowIso,
          lastActionSummary: `Counter Top-Up +${pointsToAdd} Pts (${tender})`,
          updatedAt: serverTimestamp(),
        });
      });

      await addDoc(collection(db, 'rfid_logs'), {
        uid: attachedBand.uid,
        bandDocId: attachedBand.id,
        bandCode,
        bookingId: attachedBand.bookingId || refCode,
        guestName: attachedBand.guestName || 'Guest',
        action: `Top-Up +${pointsToAdd.toLocaleString()} Pts (${tender})`,
        location: 'Counter Top-Up',
        timestamp: nowIso,
        amount: pointsToAdd,
        amountIdr,
        status: 'success',
        category: 'topup',
        operatorEmail,
      }).catch(() => {});

      await addDoc(collection(db, 'nfc_transactions'), {
        refCode,
        type: 'TOPUP',
        uid: attachedBand.uid,
        bandDocId: attachedBand.id,
        bandCode,
        bookingId: attachedBand.bookingId || '',
        guestName: attachedBand.guestName || 'Guest',
        pointsDelta: pointsToAdd,
        amountIdr,
        balanceAfter: updatedBalance,
        paymentMethod: tender,
        operatorEmail,
        createdAt: nowIso,
        serverCreatedAt: serverTimestamp(),
      }).catch(() => {});

      // Stage 1 Top-Up Journals: Dr Cash/Bank | Cr NFC Point Deposit Liability (Revenue = Rp 0)
      try {
        await postDoubleEntryJournal({
          journalId: `jrn_topup_${refCode}`,
          journalDate: todayStr,
          sourceType: 'NFC_TAP',
          sourceId: refCode,
          description: `Band Top-Up ${bandCode} (+${pointsToAdd} Pts via ${tender})`,
          lines: [
            {
              accountId: '1-00-01',
              accountName: 'Kas & Bank Operasional',
              divisionCode: '00',
              debit: amountIdr,
              credit: 0,
              memo: `Top-Up ${bandCode} (${tender})`,
            },
            {
              accountId: '2-00-02',
              accountName: 'Liabilitas Point Gelang NFC',
              divisionCode: '00',
              debit: 0,
              credit: amountIdr,
              memo: `Guest Deposit ${attachedBand.guestName || bandCode}`,
            },
          ],
        });
      } catch {
        // Non-blocking ERP sync
      }

      try {
        const debitAcct =
          tender === 'Cash (IDR)'
            ? { code: '1-00-01', name: 'Kas Operasional (Cash on Hand)' }
            : { code: '1-00-02', name: 'Bank BCA Operasional / QRIS / EDC' };
        await setDoc(doc(db, 'accounting_journals', `jv_topup_${refCode}`), {
          entryNo: `JV-${refCode}`,
          date: todayStr,
          reference: refCode,
          description: `Band Top-Up ${bandCode} (+${pointsToAdd} Pts via ${tender})`,
          source: 'NFC_TOPUP',
          status: 'posted',
          totalDebit: amountIdr,
          totalCredit: amountIdr,
          lines: [
            {
              accountCode: debitAcct.code,
              accountName: debitAcct.name,
              divisionCode: '00',
              debit: amountIdr,
              credit: 0,
              memo: `Top-Up ${bandCode} (${tender})`,
            },
            {
              accountCode: '2-00-02',
              accountName: 'Deposit Gelang NFC Tamu (Unearned Points)',
              divisionCode: '00',
              debit: 0,
              credit: amountIdr,
              memo: `Guest Deposit ${attachedBand.guestName || bandCode}`,
            },
          ],
          createdBy: operatorEmail,
          createdAt: serverTimestamp(),
        });
      } catch {
        // Non-blocking enterprise journal sync
      }

      playNfcBeep('ok', true);
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(40);
      }

      onClearPrefillPoints?.();
      setCashReceived('');
      setFeedback({
        type: 'success',
        title: `Added +${pointsToAdd.toLocaleString()} Pts (${formatIDR(amountIdr)})`,
        detail: `${attachedBand.guestName || 'Guest'} (${bandCode}) · New balance: ${updatedBalance.toLocaleString()} Pts`,
      });
    } catch (err: any) {
      playNfcBeep('err', true);
      setFeedback({
        type: 'error',
        title: 'Top-Up Failed',
        detail: err?.message || 'Could not update wristband balance.',
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="max-w-lg mx-auto space-y-4">
      {/* Live Balance Card */}
      <div className="bg-white rounded-2xl border border-[#E2E8F0] p-5 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#0F766E]">
            Attached Wristband
          </div>
          <div className="text-base font-bold text-[#0F172A] truncate mt-0.5">
            {attachedBand.guestName || 'Caspla Guest'}
          </div>
          <div className="text-xs text-[#64748B] font-mono tabular-nums">{bandCode}</div>
          {attachedBand.agentName && (
            <div className="text-[11px] font-semibold text-[#0F766E] mt-0.5 flex items-center gap-1">
              <Briefcase className="w-3 h-3" />
              <span>Agent: {attachedBand.agentName}</span>
            </div>
          )}
        </div>
        <div className="text-right shrink-0">
          <div className="text-[11px] font-semibold text-[#64748B]">Current Balance</div>
          <div className="text-2xl font-bold text-[#0F766E] tabular-nums">
            {currentBalance.toLocaleString()} <span className="text-xs font-semibold">Pts</span>
          </div>
          <div className="text-[11px] text-[#64748B] tabular-nums">
            {formatIDR(currentBalance * NFC_COIN_VALUE_IDR)}
          </div>
        </div>
      </div>

      {feedback && (
        <div
          className={`p-3.5 rounded-2xl border space-y-2.5 text-xs ${
            feedback.type === 'error'
              ? 'bg-red-50 border-red-200 text-red-700'
              : 'bg-emerald-50 border-emerald-200 text-emerald-800'
          }`}
        >
          <div className="flex items-start gap-2.5">
            {feedback.type === 'error' ? (
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
            ) : (
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" />
            )}
            <div>
              <div className="font-bold">{feedback.title}</div>
              {feedback.detail && <div className="mt-0.5 opacity-90">{feedback.detail}</div>}
            </div>
          </div>
          {feedback.type === 'success' && onReturnToPos && (
            <button
              type="button"
              onClick={onReturnToPos}
              className="w-full min-h-[40px] rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <span>Continue to Add-On POS</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      {/* Top-Up Form */}
      <form
        onSubmit={handleSubmitTopUp}
        className="bg-white rounded-2xl border border-[#E2E8F0] p-5 space-y-4"
      >
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <label className="text-xs font-bold text-[#0F172A]">Select Quick Top-Up</label>
            <button
              type="button"
              onClick={() => setShowWalkInForm(true)}
              className="text-[11px] font-semibold text-[#0F766E] hover:underline cursor-pointer inline-flex items-center gap-1"
            >
              <UserPlus className="w-3 h-3" />
              <span>Issue Walk-In Band</span>
            </button>
          </div>
          <div className="grid grid-cols-3 sm:grid-cols-5 gap-2">
            {QUICK_TOPUP_POINTS.map((pts) => {
              const selected = pointsToAdd === pts;
              return (
                <button
                  key={pts}
                  type="button"
                  onClick={() => setPointsInput(String(pts))}
                  className={`min-h-[54px] rounded-xl border p-2 text-center transition-colors cursor-pointer tabular-nums ${
                    selected
                      ? 'bg-[#0F766E] border-[#0F766E] text-white'
                      : 'bg-[#F8FAFC] border-[#E2E8F0] text-[#0F172A] hover:border-[#0F766E]'
                  }`}
                >
                  <div className="text-xs font-bold">+{pts} Pts</div>
                  <div
                    className={`text-[10px] mt-0.5 ${
                      selected ? 'text-white/85' : 'text-[#64748B]'
                    }`}
                  >
                    {formatIDR(pts * NFC_COIN_VALUE_IDR)}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label className="text-xs font-semibold text-[#64748B]">Custom Points</label>
            <input
              type="number"
              inputMode="numeric"
              min={1}
              value={pointsInput}
              onChange={(e) => setPointsInput(e.target.value)}
              className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-sm font-bold text-[#0F172A] tabular-nums focus:bg-white focus:border-[#0F766E] focus:outline-none"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-semibold text-[#64748B]">Amount to Collect</label>
            <div className="min-h-[44px] px-3.5 rounded-xl bg-[#F0FDFA] border border-[#99F6E4] flex items-center text-sm font-bold text-[#0F766E] tabular-nums">
              {formatIDR(amountIdr)}
            </div>
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="text-xs font-semibold text-[#64748B]">
            Payment Tender (Top-Up Points Only)
          </label>
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                { id: 'Cash (IDR)', label: 'Cash', icon: Banknote },
                { id: 'QRIS', label: 'QRIS', icon: QrCode },
                { id: 'Card / EDC', label: 'Card / EDC', icon: CreditCard },
                { id: 'Bank Transfer', label: 'Transfer', icon: Coins },
              ] as const
            ).map((opt) => {
              const Icon = opt.icon;
              const active = tender === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setTender(opt.id)}
                  className={`min-h-[44px] px-3 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                    active
                      ? 'bg-[#0F172A] border-[#0F172A] text-white'
                      : 'bg-[#F8FAFC] border-[#E2E8F0] text-[#334155] hover:bg-slate-100'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{opt.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {tender === 'Cash (IDR)' && (
          <div className="p-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-[#64748B]">Cash Received</span>
              {cashNum > 0 && (
                <span
                  className={`font-bold tabular-nums ${
                    cashNum < amountIdr ? 'text-red-600' : 'text-[#059669]'
                  }`}
                >
                  {cashNum < amountIdr
                    ? `Short ${formatIDR(amountIdr - cashNum)}`
                    : `Change: ${formatIDR(changeDue)}`}
                </span>
              )}
            </div>
            <input
              type="number"
              inputMode="numeric"
              value={cashReceived}
              onChange={(e) => setCashReceived(e.target.value)}
              placeholder={String(amountIdr)}
              className="w-full min-h-[42px] px-3 rounded-lg bg-white border border-[#E2E8F0] text-sm font-bold text-[#0F172A] tabular-nums focus:border-[#0F766E] focus:outline-none"
            />
          </div>
        )}

        <button
          type="submit"
          disabled={busy || pointsToAdd <= 0}
          className="w-full min-h-[48px] rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-sm font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
        >
          {busy ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <>
              <Coins className="w-4 h-4" />
              <span>
                Confirm Top-Up +{pointsToAdd.toLocaleString()} Pts ({formatIDR(amountIdr)})
              </span>
            </>
          )}
        </button>
      </form>
    </div>
  );
}
