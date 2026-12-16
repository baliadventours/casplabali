import React, { useState, useEffect, useMemo } from 'react';
import { db } from '../../lib/firebase';
import {
  collection,
  query,
  onSnapshot,
  doc,
  setDoc,
  updateDoc,
  addDoc,
  serverTimestamp,
  orderBy,
  limit,
} from 'firebase/firestore';
import { Booking, UserProfile, AgentProfile, CommissionType } from '../../types';
import {
  Wallet,
  Building2,
  CheckCircle2,
  Clock,
  ArrowUpRight,
  Search,
  Users,
  Save,
  X,
  Check,
  Receipt,
  CreditCard,
} from 'lucide-react';
import { cn } from '../../lib/utils';
import {
  AccountingCurrency,
  formatAccountingPrice,
  getDefaultAccountingCurrency,
} from './Accounting/accountingTypes';
import { isSimulatedBookingRecord } from '../../plugins/AccountingPlugin';
import { calculateBandRevenueShare } from '../../plugins/PluginContext';
import { buildGuestWristbandSlots, StoredWristbandDoc } from './nfcHubHelpers';
import { isManagerOrBoss, normalizeRole } from '../../lib/rbac';
import { logSystemEvent } from '../../lib/systemLogger';
import {
  BandRecognitionStatus,
  COMMISSION_TYPE_LABELS,
  computeAgentPerformance,
  evaluateBandRecognition,
  isAgentReferredBooking,
  resolveAgentTier,
  useCommissionTiers,
} from '../../lib/commissionEngine';

interface PayoutManagerProps {
  currentUserProfile: UserProfile | null;
  bookingsProp?: Booking[];
  wristbandsProp?: StoredWristbandDoc[];
}

interface AgentPayoutRecord {
  id: string;
  agentId: string;
  agentName: string;
  amountIDR: number;
  amount?: number;
  currency: string;
  status: 'paid' | 'pending' | 'processing';
  paymentMethod: string;
  referenceNote?: string;
  bookingIds: string[];
  bandBookingIds?: string[];
  bandsCount?: number;
  createdAt?: any;
  processedAt?: any;
  processedBy?: string;
  payoutDetails?: {
    bankName?: string;
    accountNumber?: string;
    accountHolder?: string;
    paypalEmail?: string;
  };
}

interface AgentCommissionLine {
  booking: Booking;
  bandBookingId: string;
  bandCode: string;
  slotLabel: string;
  bookingDate: string;
  effectiveDate: string;
  unlockDate: string;
  customerName: string;
  bandGrossIDR: number;
  commissionPercent: number;
  commissionIDR: number;
  isRedeemed: boolean;
  isNoShowMatured: boolean;
  isNoShowPending: boolean;
  isRecognized: boolean;
  recognitionStatus: BandRecognitionStatus;
  recognitionLabel: string;
  isPaid: boolean;
}

interface AgentBalanceSummary {
  agentKey: string;
  agentId: string;
  agentName: string;
  agencyName?: string;
  email?: string;
  phone?: string;
  defaultRate: number;
  commissionType?: CommissionType;
  tierName?: string;
  tierMode?: 'auto' | 'manual';
  payoutDetails?: {
    bankName?: string;
    accountNumber?: string;
    accountHolder?: string;
    paypalEmail?: string;
  };
  readyLines: AgentCommissionLine[];
  pendingLines: AgentCommissionLine[];
  paidLines: AgentCommissionLine[];
  readyCommissionIDR: number;
  pendingCommissionIDR: number;
  paidCommissionIDR: number;
  totalGrossSalesIDR: number;
}

export default function PayoutManager({
  currentUserProfile,
  bookingsProp,
  wristbandsProp,
}: PayoutManagerProps) {
  const [localBookings, setLocalBookings] = useState<Booking[]>([]);
  const [localWristbands, setLocalWristbands] = useState<StoredWristbandDoc[]>([]);
  const [agentProfiles, setAgentProfiles] = useState<AgentProfile[]>([]);
  const [agentUsers, setAgentUsers] = useState<UserProfile[]>([]);
  const [payoutHistory, setPayoutHistory] = useState<AgentPayoutRecord[]>([]);
  const [paidBillIds, setPaidBillIds] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const { tiers: commissionTiers } = useCommissionTiers();

  const [currency, setCurrency] = useState<AccountingCurrency>(() => getDefaultAccountingCurrency());
  const [activeTab, setActiveTab] = useState<'queue' | 'history' | 'settings'>('queue');
  const [searchQuery, setSearchQuery] = useState('');
  const [statusBanner, setStatusBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Inline settlement modal state (never uses window.confirm / window.alert)
  const [settlingAgent, setSettlingAgent] = useState<AgentBalanceSummary | null>(null);
  const [settlementMethod, setSettlementMethod] = useState<'Bank Transfer' | 'Cash Desk' | 'Wise / PayPal'>('Bank Transfer');
  const [settlementRef, setSettlementRef] = useState('');
  const [isProcessing, setIsProcessing] = useState(false);

  // Agent bank details form state
  const [editingBankAgent, setEditingBankAgent] = useState<AgentBalanceSummary | null>(null);
  const [bankForm, setBankForm] = useState({
    bankName: '',
    accountNumber: '',
    accountHolder: '',
    paypalEmail: '',
  });
  const [isSavingBank, setIsSavingBank] = useState(false);

  const normRole = normalizeRole(currentUserProfile?.role, currentUserProfile?.email);
  const canManagePayouts =
    isManagerOrBoss(currentUserProfile?.role, currentUserProfile?.email) ||
    normRole === 'accounting';
  const isAgentRole = currentUserProfile?.role === 'agent';

  useEffect(() => {
    const onCurrChange = () => setCurrency(getDefaultAccountingCurrency());
    window.addEventListener('site-currency-changed', onCurrChange);
    return () => window.removeEventListener('site-currency-changed', onCurrChange);
  }, []);

  useEffect(() => {
    if (isAgentRole && currentUserProfile?.payoutDetails) {
      setBankForm({
        bankName: currentUserProfile.payoutDetails.bankName || '',
        accountNumber: currentUserProfile.payoutDetails.accountNumber || '',
        accountHolder: currentUserProfile.payoutDetails.accountHolder || '',
        paypalEmail: currentUserProfile.payoutDetails.paypalEmail || '',
      });
    }
  }, [isAgentRole, currentUserProfile]);

  useEffect(() => {
    const unsubs: Array<() => void> = [];

    if (!bookingsProp) {
      unsubs.push(
        onSnapshot(collection(db, 'bookings'), (snap) => {
          setLocalBookings(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as Booking)));
        })
      );
    }

    if (!wristbandsProp) {
      unsubs.push(
        onSnapshot(query(collection(db, 'rfid_wristbands'), limit(1500)), (snap) => {
          setLocalWristbands(
            snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<StoredWristbandDoc, 'id'>) }))
          );
        })
      );
    }

    unsubs.push(
      onSnapshot(
        collection(db, 'agents'),
        (snap) => {
          setAgentProfiles(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as AgentProfile)));
        },
        () => {}
      )
    );

    unsubs.push(
      onSnapshot(
        collection(db, 'users'),
        (snap) => {
          const ags = snap.docs
            .map((d) => ({ uid: d.id, ...(d.data() as any) } as UserProfile))
            .filter((u) => u.role === 'agent');
          setAgentUsers(ags);
        },
        () => {}
      )
    );

    unsubs.push(
      onSnapshot(
        collection(db, 'accounting_bills'),
        (snap) => {
          const paidSet = new Set<string>();
          snap.docs.forEach((d) => {
            const data = d.data() as any;
            // Only count a commission bill as settled if it has an actual payoutId or paidAt timestamp
            if (
              data.status === 'paid' &&
              (!d.id.startsWith('bill_comm_') || Boolean(data.payoutId || data.paidAt))
            ) {
              paidSet.add(d.id);
            }
          });
          setPaidBillIds(paidSet);
        },
        () => {}
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'payouts'), orderBy('createdAt', 'desc'), limit(200)),
        (snap) => {
          const list = snap.docs
            .map((d) => {
              const data = d.data() as any;
              return {
                id: d.id,
                agentId: data.agentId || data.supplierId || '',
                agentName: data.agentName || data.supplierName || 'Travel Agent',
                amountIDR: Number(data.amountIDR ?? data.amount ?? 0),
                amount: Number(data.amountIDR ?? data.amount ?? 0),
                currency: data.currency || 'IDR',
                status: data.status || 'paid',
                paymentMethod: data.paymentMethod || 'Bank Transfer',
                referenceNote: data.referenceNote || '',
                bookingIds: Array.isArray(data.bookingIds) ? data.bookingIds : [],
                bandBookingIds: Array.isArray(data.bandBookingIds) ? data.bandBookingIds : [],
                bandsCount: data.bandsCount || (Array.isArray(data.bandBookingIds) ? data.bandBookingIds.length : 0),
                createdAt: data.createdAt,
                processedAt: data.processedAt,
                processedBy: data.processedBy,
                payoutDetails: data.payoutDetails,
              } as AgentPayoutRecord;
            })
            .filter((p) => {
              if (!isAgentRole) return true;
              return (
                p.agentId === currentUserProfile?.uid ||
                (Boolean(currentUserProfile?.displayName) &&
                  p.agentName.toLowerCase() === currentUserProfile.displayName.toLowerCase())
              );
            });
          setPayoutHistory(list);
          setLoading(false);
        },
        () => setLoading(false)
      )
    );

    return () => unsubs.forEach((u) => u());
  }, [bookingsProp, wristbandsProp, isAgentRole, currentUserProfile]);

  const bookings = bookingsProp ?? localBookings;
  const wristbands = wristbandsProp ?? localWristbands;

  // Track all bandBookingIds already settled via payouts collection
  const paidBandsFromPayouts = useMemo(() => {
    const s = new Set<string>();
    payoutHistory.forEach((p) => {
      if (p.status === 'paid' && Array.isArray(p.bandBookingIds)) {
        p.bandBookingIds.forEach((bbid) => s.add(bbid));
      }
    });
    return s;
  }, [payoutHistory]);

  // Build per-agent payout summary synced 100% with Accounting per-band commissions
  const agentSummaries = useMemo<AgentBalanceSummary[]>(() => {
    const map = new Map<string, AgentBalanceSummary>();

    const normalizeKey = (id?: string | null, name?: string | null) => {
      if (name && name.trim()) return name.trim().toLowerCase();
      if (id && id.trim()) return id.trim().toLowerCase();
      return '';
    };

    // 1. Register known agents from `agents` collection
    agentProfiles.forEach((ag) => {
      const key = normalizeKey(ag.id, ag.name);
      if (!key) return;
      const perf = computeAgentPerformance({ id: ag.id, name: ag.name }, bookings, wristbands);
      const tier = resolveAgentTier(ag, perf, commissionTiers);
      map.set(key, {
        agentKey: key,
        agentId: ag.id,
        agentName: ag.name,
        agencyName: ag.agencyName,
        email: ag.email,
        phone: ag.phone,
        defaultRate: Number(ag.commissionRate || tier.percentageRate || 0),
        commissionType: ag.commissionType || 'percentage',
        tierName: tier.name,
        tierMode: ag.tierMode || 'auto',
        payoutDetails: (ag as any).payoutDetails,
        readyLines: [],
        pendingLines: [],
        paidLines: [],
        readyCommissionIDR: 0,
        pendingCommissionIDR: 0,
        paidCommissionIDR: 0,
        totalGrossSalesIDR: 0,
      });
    });

    // 2. Merge registered agent user accounts (`users` with role === 'agent')
    agentUsers.forEach((u) => {
      const displayName = u.displayName || u.email || 'Partner Agent';
      const key = normalizeKey(u.uid, displayName);
      if (!key) return;
      const existing = map.get(key);
      if (existing) {
        existing.agentId = existing.agentId || u.uid;
        existing.email = existing.email || u.email;
        existing.defaultRate = existing.defaultRate || Number(u.discountRate || 0);
        existing.payoutDetails = existing.payoutDetails || u.payoutDetails;
      } else {
        map.set(key, {
          agentKey: key,
          agentId: u.uid,
          agentName: displayName,
          email: u.email,
          defaultRate: Number(u.discountRate || 0),
          payoutDetails: u.payoutDetails,
          readyLines: [],
          pendingLines: [],
          paidLines: [],
          readyCommissionIDR: 0,
          pendingCommissionIDR: 0,
          paidCommissionIDR: 0,
          totalGrossSalesIDR: 0,
        });
      }
    });

    // 3. Process all non-cancelled, non-simulated agent bookings using exact per-band shares
    (bookings || []).forEach((b) => {
      const referredByAgent = isAgentReferredBooking(b);
      if (b.status === 'cancelled' || isSimulatedBookingRecord(b)) return;
      if (b.isWalkIn && !referredByAgent) return;
      const hasAgent = referredByAgent || (b.agentCommissionAmount || 0) > 0;
      if (!hasAgent) return;

      const agentName = (b.agentName || '').trim() ||
        agentUsers.find((u) => u.uid === b.agentId)?.displayName ||
        agentProfiles.find((a) => a.id === b.agentId)?.name ||
        'Referring Agent';
      const key = normalizeKey(b.agentId, agentName);
      if (!key) return;

      if (!map.has(key)) {
        const perf = computeAgentPerformance(
          { id: b.agentId || key, name: agentName },
          bookings,
          wristbands
        );
        const tier = resolveAgentTier(null, perf, commissionTiers);
        map.set(key, {
          agentKey: key,
          agentId: b.agentId || `agent_${key.replace(/[^a-z0-9]/g, '_')}`,
          agentName,
          defaultRate: Number(b.agentCommissionPercent || tier.percentageRate || 0),
          commissionType: b.commissionType || 'percentage',
          tierName: b.commissionTierName || tier.name,
          tierMode: 'auto',
          readyLines: [],
          pendingLines: [],
          paidLines: [],
          readyCommissionIDR: 0,
          pendingCommissionIDR: 0,
          paidCommissionIDR: 0,
          totalGrossSalesIDR: 0,
        });
      }

      const summary = map.get(key)!;
      const slots = buildGuestWristbandSlots(b, wristbands);
      const paidBandsOnBooking = new Set<string>(
        Array.isArray((b as any).paidCommissionBands) ? (b as any).paidCommissionBands : []
      );
      const bookingFullyPaid =
        (b as any).agentPayoutStatus === 'paid' || b.payoutStatus === 'paid';

      if (
        b.agentContractMode === 'net_rate' ||
        b.agentCommissionStatus === 'none' ||
        b.agentCommissionStatus === 'deducted_on_invoice'
      ) {
        return;
      }

      slots.forEach((slot) => {
        const share = calculateBandRevenueShare(b, {
          slotIndex: slot.slotIndex,
          guestType: slot.guestType,
          bandSuffix: slot.suffix,
          bandBookingId: slot.bandBookingId,
          bandCode: slot.bandCode,
          slotLabel: slot.label,
        });

        const commIDR = share.bandCommIDR;
        if (commIDR <= 0) return;

        const rec = evaluateBandRecognition(b, slot);
        const billKey = `bill_comm_${share.bandBookingId}`;
        const isPaid =
          bookingFullyPaid ||
          paidBandsOnBooking.has(share.bandBookingId) ||
          paidBandsFromPayouts.has(share.bandBookingId) ||
          paidBillIds.has(billKey);

        const line: AgentCommissionLine = {
          booking: b,
          bandBookingId: share.bandBookingId,
          bandCode: share.bandCode,
          slotLabel: share.slotLabel,
          bookingDate: (b.date || '').slice(0, 10) || '—',
          effectiveDate: rec.effectiveRecognitionDate,
          unlockDate: rec.unlockDate,
          customerName: b.customerData?.fullName || 'Guest Customer',
          bandGrossIDR: share.bandGrossIDR,
          commissionPercent: share.commissionPercent,
          commissionIDR: commIDR,
          isRedeemed: rec.isRedeemed,
          isNoShowMatured: rec.isNoShowMatured,
          isNoShowPending: rec.isNoShowPending,
          isRecognized: rec.isRecognized,
          recognitionStatus: rec.status,
          recognitionLabel: rec.badgeLabel,
          isPaid,
        };

        summary.totalGrossSalesIDR += share.bandGrossIDR;
        if (isPaid) {
          summary.paidLines.push(line);
          summary.paidCommissionIDR += commIDR;
        } else if (rec.isRecognized) {
          summary.readyLines.push(line);
          summary.readyCommissionIDR += commIDR;
        } else {
          summary.pendingLines.push(line);
          summary.pendingCommissionIDR += commIDR;
        }
      });
    });

    let result = Array.from(map.values());
    if (isAgentRole && currentUserProfile) {
      result = result.filter(
        (a) =>
          a.agentId === currentUserProfile.uid ||
          (Boolean(currentUserProfile.displayName) &&
            a.agentName.toLowerCase() === currentUserProfile.displayName.toLowerCase()) ||
          (Boolean(currentUserProfile.email) &&
            (a.email || '').toLowerCase() === currentUserProfile.email.toLowerCase())
      );
    }

    return result.sort((a, b) => b.readyCommissionIDR - a.readyCommissionIDR || b.pendingCommissionIDR - a.pendingCommissionIDR);
  }, [agentProfiles, agentUsers, bookings, wristbands, paidBillIds, paidBandsFromPayouts, isAgentRole, currentUserProfile, commissionTiers]);

  const filteredAgents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return agentSummaries;
    return agentSummaries.filter((a) =>
      `${a.agentName} ${a.agencyName || ''} ${a.email || ''}`.toLowerCase().includes(q)
    );
  }, [agentSummaries, searchQuery]);

  const kpis = useMemo(() => {
    const readyTotalIDR = agentSummaries.reduce((s, a) => s + a.readyCommissionIDR, 0);
    const pendingTotalIDR = agentSummaries.reduce((s, a) => s + a.pendingCommissionIDR, 0);
    const paidFromHistoryIDR = payoutHistory.reduce((s, p) => s + (p.amountIDR || 0), 0);
    const paidFromLinesIDR = agentSummaries.reduce((s, a) => s + a.paidCommissionIDR, 0);
    const totalPaidIDR = Math.max(paidFromHistoryIDR, paidFromLinesIDR);
    const agentsWithBalance = agentSummaries.filter((a) => a.readyCommissionIDR > 0).length;
    return {
      readyTotalIDR,
      pendingTotalIDR,
      totalPaidIDR,
      agentsWithBalance,
      totalAgents: agentSummaries.length,
    };
  }, [agentSummaries, payoutHistory]);

  const openBankEditor = (agent: AgentBalanceSummary) => {
    setEditingBankAgent(agent);
    setBankForm({
      bankName: agent.payoutDetails?.bankName || '',
      accountNumber: agent.payoutDetails?.accountNumber || '',
      accountHolder: agent.payoutDetails?.accountHolder || agent.agentName,
      paypalEmail: agent.payoutDetails?.paypalEmail || agent.email || '',
    });
  };

  const handleSaveBankDetails = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetId = editingBankAgent?.agentId || currentUserProfile?.uid;
    if (!targetId) return;
    setIsSavingBank(true);
    setStatusBanner(null);
    try {
      // Save to agents doc if exists in agents collection, and/or users doc
      const matchingAgentDoc = agentProfiles.find(
        (a) => a.id === targetId || a.name.toLowerCase() === (editingBankAgent?.agentName || '').toLowerCase()
      );
      if (matchingAgentDoc) {
        await setDoc(
          doc(db, 'agents', matchingAgentDoc.id),
          { payoutDetails: bankForm, updatedAt: serverTimestamp() },
          { merge: true }
        );
      }
      const matchingUser = agentUsers.find((u) => u.uid === targetId) || (isAgentRole ? currentUserProfile : null);
      if (matchingUser?.uid) {
        await setDoc(
          doc(db, 'users', matchingUser.uid),
          { payoutDetails: bankForm, updatedAt: serverTimestamp() },
          { merge: true }
        );
      }
      setEditingBankAgent(null);
      setStatusBanner({ type: 'success', text: 'Agent payout bank details saved.' });
      setTimeout(() => setStatusBanner(null), 4000);
    } catch (err) {
      console.error('Error saving payout details:', err);
      setStatusBanner({ type: 'error', text: 'Unable to save bank details. Please check permissions.' });
    } finally {
      setIsSavingBank(false);
    }
  };

  const handleConfirmSettlement = async () => {
    if (!settlingAgent || settlingAgent.readyLines.length === 0) return;
    setIsProcessing(true);
    setStatusBanner(null);

    try {
      const nowDate = new Date().toISOString().split('T')[0];
      const bookingIds = Array.from(new Set(settlingAgent.readyLines.map((l) => l.booking.id)));
      const bandBookingIds = settlingAgent.readyLines.map((l) => l.bandBookingId);
      const payoutAmountIDR = settlingAgent.readyCommissionIDR;

      // 1. Create canonical Agent Payout record in `payouts`
      const payoutRef = await addDoc(collection(db, 'payouts'), {
        payoutType: 'agent_commission',
        agentId: settlingAgent.agentId,
        agentName: settlingAgent.agentName,
        amountIDR: payoutAmountIDR,
        amount: payoutAmountIDR,
        currency: 'IDR',
        status: 'paid',
        paymentMethod: settlementMethod,
        referenceNote: settlementRef.trim() || `AGENT-PAY-${Date.now().toString().slice(-6)}`,
        bookingIds,
        bandBookingIds,
        bandsCount: bandBookingIds.length,
        payoutDetails: settlingAgent.payoutDetails || null,
        processedBy: currentUserProfile?.displayName || currentUserProfile?.email || 'Finance Admin',
        createdAt: serverTimestamp(),
        processedAt: serverTimestamp(),
      });

      // 2. Mark settled commission bands on each booking + mark accounting_bills paid
      const bandsByBooking = new Map<string, AgentCommissionLine[]>();
      settlingAgent.readyLines.forEach((line) => {
        const arr = bandsByBooking.get(line.booking.id) || [];
        arr.push(line);
        bandsByBooking.set(line.booking.id, arr);
      });

      for (const [bookingId, lines] of bandsByBooking.entries()) {
        const bookingObj = lines[0].booking;
        const prevPaid = Array.isArray((bookingObj as any).paidCommissionBands)
          ? (bookingObj as any).paidCommissionBands
          : [];
        const nextPaid = Array.from(new Set([...prevPaid, ...lines.map((l) => l.bandBookingId)]));
        const totalSlots = buildGuestWristbandSlots(bookingObj, wristbands).length;
        const allPaid = nextPaid.length >= totalSlots;

        await updateDoc(doc(db, 'bookings', bookingId), {
          paidCommissionBands: nextPaid,
          ...(allPaid
            ? {
                agentPayoutStatus: 'paid',
                payoutStatus: 'paid',
                agentCommissionStatus: 'paid',
              }
            : {}),
          lastPayoutId: payoutRef.id,
          updatedAt: serverTimestamp(),
        }).catch(() => {});

        for (const line of lines) {
          const billId = `bill_comm_${line.bandBookingId}`;
          const tagLabel = line.isNoShowMatured ? 'No-Show (+1 Day) Band' : 'Redeemed Band';
          await setDoc(
            doc(db, 'accounting_bills', billId),
            {
              billNumber: `COM-${line.bandCode.replace(/^#/, '')}`,
              vendorName: settlingAgent.agentName,
              vendorCategory: 'Agent Commission',
              date: line.effectiveDate || line.bookingDate,
              dueDate: line.effectiveDate || line.bookingDate,
              status: 'paid',
              description: `Agent Commission (${line.commissionPercent}%) on ${tagLabel} ${line.bandCode} (${line.slotLabel}) — ${line.customerName}`,
              amountIDR: line.commissionIDR,
              paidAmountIDR: line.commissionIDR,
              bookingId,
              bandBookingId: line.bandBookingId,
              agentId: settlingAgent.agentId,
              commissionPercent: line.commissionPercent,
              payoutId: payoutRef.id,
              paidAt: serverTimestamp(),
            },
            { merge: true }
          ).catch(() => {});
        }
      }

      // 3. Post single reconciled outgoing Commission Settlement transaction in Accounting Ledger
      await setDoc(
        doc(db, 'accounting_transactions', `tx_pay_agent_${payoutRef.id}`),
        {
          date: nowDate,
          account:
            settlementMethod === 'Cash Desk'
              ? 'Cash on Hand / Counter Desk'
              : 'Agent & OTA Settlement Clearing',
          category: 'Agent Commission Payout',
          description: `Agent Payout to ${settlingAgent.agentName} (${bandBookingIds.length} recognized ${bandBookingIds.length === 1 ? 'band' : 'bands'})`,
          reference: settlementRef.trim() || `PAY-${payoutRef.id.slice(-6).toUpperCase()}`,
          type: 'outgoing',
          amountIDR: payoutAmountIDR,
          agentId: settlingAgent.agentId,
          agentName: settlingAgent.agentName,
          payoutId: payoutRef.id,
          status: 'reconciled',
          sourceModule: 'Commission_Settlement',
          isUserCreated: true,
          createdAt: serverTimestamp(),
        },
        { merge: true }
      );

      logSystemEvent({
        category: 'accounting',
        action: 'Agent Commission Payout Settled',
        summary: `Paid ${formatAccountingPrice(payoutAmountIDR, 'IDR')} to agent ${settlingAgent.agentName} (${bandBookingIds.length} recognized bands via ${settlementMethod})`,
        targetCollection: 'payouts',
        targetId: payoutRef.id,
        actorProfile: currentUserProfile,
      });

      setStatusBanner({
        type: 'success',
        text: `Settled ${formatAccountingPrice(payoutAmountIDR, currency)} to ${settlingAgent.agentName} and synced with Accounting Ledger.`,
      });
      setSettlingAgent(null);
      setSettlementRef('');
      setTimeout(() => setStatusBanner(null), 5000);
    } catch (err) {
      console.error('Error settling agent payout:', err);
      setStatusBanner({
        type: 'error',
        text: 'Failed to record agent payout. Please verify permissions and try again.',
      });
    } finally {
      setIsProcessing(false);
    }
  };

  if (loading) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-12 flex flex-col items-center justify-center gap-3">
        <div className="h-6 w-6 rounded-full border-2 border-slate-200 border-t-slate-900 animate-spin" />
        <p className="text-xs font-medium text-slate-500">Loading agent commission ledger...</p>
      </div>
    );
  }

  return (
    <div className="space-y-5 font-sans text-slate-900">
      {/* Header Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900 tracking-tight">
            {isAgentRole ? 'My Commission Payouts' : 'Agent Payout Management'}
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Agent commissions stay Pending until each guest band is Redeemed or 1 full day after a No-Show
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex bg-slate-100 p-0.5 rounded-lg border border-slate-200/80">
            <button
              type="button"
              onClick={() => setActiveTab('queue')}
              className={cn(
                'px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer',
                activeTab === 'queue'
                  ? 'bg-white text-slate-900 font-semibold shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              )}
            >
              Agent Payout Queue
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('history')}
              className={cn(
                'px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer',
                activeTab === 'history'
                  ? 'bg-white text-slate-900 font-semibold shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              )}
            >
              Settlement History ({payoutHistory.length})
            </button>
            {isAgentRole && (
              <button
                type="button"
                onClick={() => setActiveTab('settings')}
                className={cn(
                  'px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer',
                  activeTab === 'settings'
                    ? 'bg-white text-slate-900 font-semibold shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                )}
              >
                Payout Bank Setup
              </button>
            )}
          </div>

          <div className="inline-flex bg-slate-100 p-0.5 rounded-lg border border-slate-200/80">
            {(['IDR', 'USD'] as const).map((curr) => (
              <button
                key={curr}
                type="button"
                onClick={() => setCurrency(curr)}
                className={cn(
                  'px-2.5 py-1.5 rounded-md text-xs font-medium tabular-nums transition-colors cursor-pointer',
                  currency === curr
                    ? 'bg-white text-slate-900 font-semibold shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                )}
              >
                {curr}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Inline Status Banner */}
      {statusBanner && (
        <div
          className={cn(
            'px-4 py-2.5 rounded-xl border text-xs font-medium flex items-center justify-between gap-2',
            statusBanner.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-rose-50 border-rose-200 text-rose-900'
          )}
        >
          <span>{statusBanner.text}</span>
          <button
            type="button"
            onClick={() => setStatusBanner(null)}
            className="opacity-70 hover:opacity-100 cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* 4 Reconciled Agent Commission KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="bg-white border border-slate-900 rounded-xl p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-600">Ready for Payout</span>
            <Wallet className="h-4 w-4 text-slate-900" />
          </div>
          <p className="mt-2 text-xl font-bold text-slate-900 tabular-nums">
            {formatAccountingPrice(kpis.readyTotalIDR, currency)}
          </p>
          <p className="mt-1 text-xs text-slate-500 tabular-nums">
            Redeemed &amp; No-Show (+1d) · {kpis.agentsWithBalance} {kpis.agentsWithBalance === 1 ? 'agent' : 'agents'} owed
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-500">Pending (Unredeemed / &lt;1d No-Show)</span>
            <Clock className="h-4 w-4 text-amber-600" />
          </div>
          <p className="mt-2 text-xl font-bold text-amber-700 tabular-nums">
            {formatAccountingPrice(kpis.pendingTotalIDR, currency)}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Unlocks when band is redeemed or +1 day after no-show
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-500">Total Settled to Agents</span>
            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
          </div>
          <p className="mt-2 text-xl font-bold text-emerald-700 tabular-nums">
            {formatAccountingPrice(kpis.totalPaidIDR, currency)}
          </p>
          <p className="mt-1 text-xs text-slate-500 tabular-nums">
            {payoutHistory.length} completed {payoutHistory.length === 1 ? 'disbursement' : 'disbursements'}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-500">Partner Travel Agents</span>
            <Users className="h-4 w-4 text-slate-400" />
          </div>
          <p className="mt-2 text-xl font-bold text-slate-900 tabular-nums">{kpis.totalAgents}</p>
          <p className="mt-1 text-xs text-slate-500">Synced with Bookings &amp; Accounting</p>
        </div>
      </div>

      {/* TAB 1: AGENT PAYOUT QUEUE */}
      {activeTab === 'queue' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-xs font-semibold text-slate-900">Agent Commission Balances</h3>
              <p className="text-[11px] text-slate-500">
                Commissions stay Pending until band is Redeemed or No-Show (+1 Day elapsed)
              </p>
            </div>
            <div className="relative w-full sm:w-64">
              <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search agent or agency..."
                className="w-full pl-8 pr-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-slate-900 outline-none"
              />
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs tabular-nums">
              <thead>
                <tr className="bg-slate-50/80 border-b border-slate-200 text-[11px] font-medium text-slate-500">
                  <th className="py-2.5 px-4">Travel Agent</th>
                  <th className="py-2.5 px-3">Bank / Transfer Info</th>
                  <th className="py-2.5 px-3 text-right">Referred Sales</th>
                  <th className="py-2.5 px-3 text-right">Pending (Unredeemed / &lt;1d)</th>
                  <th className="py-2.5 px-3 text-right">Ready to Pay (Redeemed / +1d)</th>
                  <th className="py-2.5 px-3 text-right">Paid Out</th>
                  {canManagePayouts && <th className="py-2.5 px-4 text-right">Action</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredAgents.length === 0 ? (
                  <tr>
                    <td colSpan={canManagePayouts ? 7 : 6} className="py-12 text-center text-slate-400 text-xs">
                      No travel agent commissions recorded yet. Bookings attributed to an agent appear here automatically.
                    </td>
                  </tr>
                ) : (
                  filteredAgents.map((agent) => {
                    const readyRedeemedCount = agent.readyLines.filter((l) => l.isRedeemed).length;
                    const readyNoShowCount = agent.readyLines.filter((l) => l.isNoShowMatured).length;
                    const pendingNoShowCount = agent.pendingLines.filter((l) => l.isNoShowPending).length;
                    return (
                    <tr key={agent.agentKey} className="hover:bg-slate-50/70 transition-colors">
                      <td className="py-3 px-4">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <p className="font-semibold text-slate-900">{agent.agentName}</p>
                          {agent.tierName && (
                            <span className="px-1.5 py-0.5 rounded bg-slate-900 text-white text-[10px] font-semibold">
                              {agent.tierName}
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-slate-500 mt-0.5">
                          {agent.agencyName || agent.email || 'Partner Travel Agent'}
                          {agent.commissionType
                            ? ` · ${COMMISSION_TYPE_LABELS[agent.commissionType]}`
                            : ''}
                          {(!agent.commissionType || agent.commissionType === 'percentage') && agent.defaultRate > 0
                            ? ` (${agent.defaultRate}%)`
                            : ''}
                        </p>
                      </td>
                      <td className="py-3 px-3">
                        {agent.payoutDetails?.bankName || agent.payoutDetails?.accountNumber ? (
                          <div className="text-[11px]">
                            <p className="font-medium text-slate-800">{agent.payoutDetails.bankName || 'Bank Account'}</p>
                            <p className="text-slate-500">{agent.payoutDetails.accountNumber}</p>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => openBankEditor(agent)}
                            className="text-[11px] font-medium text-slate-500 hover:text-slate-900 underline cursor-pointer"
                          >
                            + Add bank details
                          </button>
                        )}
                      </td>
                      <td className="py-3 px-3 text-right text-slate-700 whitespace-nowrap">
                        {formatAccountingPrice(agent.totalGrossSalesIDR, currency)}
                      </td>
                      <td className="py-3 px-3 text-right whitespace-nowrap">
                        {agent.pendingCommissionIDR > 0 ? (
                          <div>
                            <span className="font-medium text-amber-700 block">
                              {formatAccountingPrice(agent.pendingCommissionIDR, currency)}
                            </span>
                            <span className="text-[10px] text-slate-400">
                              {agent.pendingLines.length} pending
                              {pendingNoShowCount > 0 ? ` (${pendingNoShowCount} no-show <1d)` : ''}
                            </span>
                          </div>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                      <td className="py-3 px-3 text-right whitespace-nowrap">
                        {agent.readyCommissionIDR > 0 ? (
                          <div>
                            <span className="font-bold text-slate-900 block">
                              {formatAccountingPrice(agent.readyCommissionIDR, currency)}
                            </span>
                            <span className="text-[10px] text-emerald-700 font-medium">
                              {readyRedeemedCount > 0 ? `${readyRedeemedCount} redeemed` : ''}
                              {readyRedeemedCount > 0 && readyNoShowCount > 0 ? ' + ' : ''}
                              {readyNoShowCount > 0 ? `${readyNoShowCount} no-show (+1d)` : ''}
                            </span>
                          </div>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                      <td className="py-3 px-3 text-right text-emerald-700 font-medium whitespace-nowrap">
                        {agent.paidCommissionIDR > 0
                          ? formatAccountingPrice(agent.paidCommissionIDR, currency)
                          : '—'}
                      </td>
                      {canManagePayouts && (
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => openBankEditor(agent)}
                              className="px-2 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-medium cursor-pointer"
                              title="Edit Bank Account"
                            >
                              <Building2 className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={agent.readyCommissionIDR <= 0}
                              onClick={() => {
                                setSettlingAgent(agent);
                                setSettlementMethod('Bank Transfer');
                                setSettlementRef('');
                              }}
                              className={cn(
                                'inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors',
                                agent.readyCommissionIDR > 0
                                  ? 'bg-slate-900 hover:bg-slate-800 text-white cursor-pointer'
                                  : 'bg-slate-100 text-slate-400 cursor-not-allowed'
                              )}
                            >
                              <span>Settle</span>
                              <ArrowUpRight className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </td>
                      )}
                    </tr>
                  );
                })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 2: SETTLEMENT HISTORY */}
      {activeTab === 'history' && (() => {
        const q = searchQuery.trim().toLowerCase();
        const filteredHistory = !q
          ? payoutHistory
          : payoutHistory.filter(
              (p) =>
                (p.agentName || '').toLowerCase().includes(q) ||
                (p.paymentMethod || '').toLowerCase().includes(q) ||
                (p.referenceNote || '').toLowerCase().includes(q) ||
                (p.processedBy || '').toLowerCase().includes(q)
            );
        return (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-xs font-semibold text-slate-900">Agent Payout History</h3>
              <p className="text-[11px] text-slate-500">
                Completed agent commission transfers synced directly with Accounting Ledger
              </p>
            </div>
            <div className="flex items-center gap-3">
              <div className="relative w-full sm:w-64">
                <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search agent, method, ref..."
                  className="w-full pl-8 pr-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-slate-900 outline-none"
                />
              </div>
              <span className="text-xs text-slate-500 tabular-nums whitespace-nowrap">{filteredHistory.length} records</span>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs tabular-nums">
              <thead>
                <tr className="bg-slate-50/80 border-b border-slate-200 text-[11px] font-medium text-slate-500">
                  <th className="py-2.5 px-4">Date</th>
                  <th className="py-2.5 px-3">Travel Agent</th>
                  <th className="py-2.5 px-3">Method &amp; Ref</th>
                  <th className="py-2.5 px-3 text-center">Bands / Bookings</th>
                  <th className="py-2.5 px-3 text-right">Amount Paid</th>
                  <th className="py-2.5 px-4 text-center">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredHistory.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-12 text-center text-slate-400 text-xs">
                      {q
                        ? 'No matching payout records found.'
                        : 'No agent commission payouts have been processed yet.'}
                    </td>
                  </tr>
                ) : (
                  filteredHistory.map((p) => (
                    <tr key={p.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-4 text-slate-600 whitespace-nowrap">
                        {p.createdAt?.seconds
                          ? new Date(p.createdAt.seconds * 1000).toLocaleDateString('en-GB', {
                              day: '2-digit',
                              month: 'short',
                              year: 'numeric',
                            })
                          : 'Just now'}
                      </td>
                      <td className="py-3 px-3">
                        <p className="font-semibold text-slate-900">{p.agentName}</p>
                        {p.processedBy && (
                          <p className="text-[11px] text-slate-500">By {p.processedBy}</p>
                        )}
                      </td>
                      <td className="py-3 px-3">
                        <span className="font-medium text-slate-800 block">{p.paymentMethod}</span>
                        {p.referenceNote && (
                          <span className="text-[11px] text-slate-500">{p.referenceNote}</span>
                        )}
                      </td>
                      <td className="py-3 px-3 text-center text-slate-600">
                        {p.bandsCount || p.bookingIds.length}{' '}
                        {(p.bandsCount || p.bookingIds.length) === 1 ? 'band' : 'bands'}
                      </td>
                      <td className="py-3 px-3 text-right font-semibold text-slate-900 whitespace-nowrap">
                        {formatAccountingPrice(p.amountIDR, currency)}
                      </td>
                      <td className="py-3 px-4 text-center">
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200 text-[11px] font-medium">
                          <Check className="h-3 w-3" />
                          Paid
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
        );
      })()}

      {/* TAB 3: AGENT SELF-SERVICE BANK DETAILS */}
      {activeTab === 'settings' && isAgentRole && (
        <div className="bg-white border border-slate-200 rounded-xl p-6 max-w-xl">
          <div className="flex items-center gap-3 pb-4 border-b border-slate-200">
            <div className="h-9 w-9 rounded-lg bg-slate-900 text-white flex items-center justify-center">
              <Building2 className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-slate-900">Agent Payout Bank Details</h3>
              <p className="text-xs text-slate-500">Where Caspla Bali transfers your redeemed booking commissions</p>
            </div>
          </div>

          <form onSubmit={handleSaveBankDetails} className="mt-5 space-y-4 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label className="block font-medium text-slate-700 mb-1">Bank Name</label>
                <input
                  type="text"
                  required
                  value={bankForm.bankName}
                  onChange={(e) => setBankForm({ ...bankForm, bankName: e.target.value })}
                  placeholder="e.g. BCA / Mandiri / BNI"
                  className="w-full px-3 py-2 bg-white border border-slate-200 rounded-lg focus:border-slate-900 outline-none"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Account Number</label>
                <input
                  type="text"
                  required
                  value={bankForm.accountNumber}
                  onChange={(e) => setBankForm({ ...bankForm, accountNumber: e.target.value })}
                  placeholder="Account number"
                  className="w-full px-3 py-2 bg-white border border-slate-200 rounded-lg focus:border-slate-900 outline-none tabular-nums"
                />
              </div>
            </div>

            <div>
              <label className="block font-medium text-slate-700 mb-1">Account Holder Name</label>
              <input
                type="text"
                required
                value={bankForm.accountHolder}
                onChange={(e) => setBankForm({ ...bankForm, accountHolder: e.target.value })}
                placeholder="Full legal name or agency PT"
                className="w-full px-3 py-2 bg-white border border-slate-200 rounded-lg focus:border-slate-900 outline-none"
              />
            </div>

            <div>
              <label className="block font-medium text-slate-700 mb-1">PayPal / Wise Email (Optional)</label>
              <input
                type="email"
                value={bankForm.paypalEmail}
                onChange={(e) => setBankForm({ ...bankForm, paypalEmail: e.target.value })}
                placeholder="finance@agency.com"
                className="w-full px-3 py-2 bg-white border border-slate-200 rounded-lg focus:border-slate-900 outline-none"
              />
            </div>

            <div className="pt-2">
              <button
                type="submit"
                disabled={isSavingBank}
                className="inline-flex items-center gap-1.5 px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-medium cursor-pointer disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" />
                <span>{isSavingBank ? 'Saving...' : 'Save Bank Details'}</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* INLINE SETTLEMENT CONFIRMATION MODAL */}
      {settlingAgent && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/40 backdrop-blur-xs">
          <div className="bg-white border border-slate-200 rounded-xl max-w-lg w-full shadow-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">Settle Agent Commission Payout</h3>
                <p className="text-xs text-slate-500 mt-0.5">{settlingAgent.agentName}</p>
              </div>
              <button
                type="button"
                onClick={() => setSettlingAgent(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs">
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 flex items-center justify-between">
                <div>
                  <span className="text-slate-500 block">Total Payout Due (Redeemed &amp; No-Show +1d)</span>
                  <span className="text-[11px] text-slate-500 tabular-nums">
                    {settlingAgent.readyLines.length}{' '}
                    {settlingAgent.readyLines.length === 1 ? 'recognized band' : 'recognized bands'}
                  </span>
                </div>
                <span className="text-lg font-bold text-slate-900 tabular-nums">
                  {formatAccountingPrice(settlingAgent.readyCommissionIDR, currency)}
                </span>
              </div>

              {settlingAgent.payoutDetails?.bankName && (
                <div className="border border-slate-200 rounded-lg p-3 flex items-center gap-3">
                  <Building2 className="h-4 w-4 text-slate-500 shrink-0" />
                  <div>
                    <p className="font-medium text-slate-900">
                      {settlingAgent.payoutDetails.bankName} · {settlingAgent.payoutDetails.accountNumber}
                    </p>
                    <p className="text-[11px] text-slate-500">
                      Account Holder: {settlingAgent.payoutDetails.accountHolder || settlingAgent.agentName}
                    </p>
                  </div>
                </div>
              )}

              <div>
                <label className="block font-medium text-slate-700 mb-1.5">Disbursement Method</label>
                <div className="grid grid-cols-3 gap-2">
                  {(['Bank Transfer', 'Cash Desk', 'Wise / PayPal'] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setSettlementMethod(m)}
                      className={cn(
                        'px-3 py-2 rounded-lg text-xs font-medium border transition-colors cursor-pointer',
                        settlementMethod === m
                          ? 'border-[1.5px] border-slate-900 bg-slate-50 text-slate-900 font-semibold'
                          : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300'
                      )}
                    >
                      {m}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block font-medium text-slate-700 mb-1">Transfer Reference / Note (Optional)</label>
                <input
                  type="text"
                  value={settlementRef}
                  onChange={(e) => setSettlementRef(e.target.value)}
                  placeholder="e.g. BCA-TRF-20261202"
                  className="w-full px-3 py-2 bg-white border border-slate-200 rounded-lg focus:border-slate-900 outline-none"
                />
              </div>

              <div className="max-h-36 overflow-y-auto border border-slate-200 rounded-lg divide-y divide-slate-100">
                {settlingAgent.readyLines.map((line) => (
                  <div key={line.bandBookingId} className="px-3 py-2 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <p className="font-medium text-slate-900 truncate">
                          {line.customerName} · {line.bandCode}
                        </p>
                        <span
                          className={cn(
                            'px-1.5 py-0.5 rounded text-[9px] font-bold uppercase shrink-0',
                            line.isNoShowMatured
                              ? 'bg-blue-50 text-blue-800 border border-blue-200'
                              : 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                          )}
                        >
                          {line.isNoShowMatured ? 'No-Show (+1d)' : 'Redeemed'}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500">
                        Trip: {line.bookingDate}
                        {line.isNoShowMatured ? ` · Calc: ${line.effectiveDate}` : ''} · {line.commissionPercent}%
                      </p>
                    </div>
                    <span className="font-semibold text-slate-900 tabular-nums shrink-0">
                      {formatAccountingPrice(line.commissionIDR, currency)}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setSettlingAgent(null)}
                className="px-3.5 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-xs font-medium cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isProcessing}
                onClick={handleConfirmSettlement}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium cursor-pointer disabled:opacity-50"
              >
                <Receipt className="h-3.5 w-3.5" />
                <span>{isProcessing ? 'Settling...' : 'Confirm & Record Payout'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ADMIN EDIT AGENT BANK MODAL */}
      {editingBankAgent && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/40 backdrop-blur-xs">
          <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full shadow-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">Agent Bank Details</h3>
                <p className="text-xs text-slate-500">{editingBankAgent.agentName}</p>
              </div>
              <button
                type="button"
                onClick={() => setEditingBankAgent(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-900 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSaveBankDetails} className="p-5 space-y-3.5 text-xs">
              <div>
                <label className="block font-medium text-slate-700 mb-1">Bank Name</label>
                <input
                  type="text"
                  required
                  value={bankForm.bankName}
                  onChange={(e) => setBankForm({ ...bankForm, bankName: e.target.value })}
                  placeholder="e.g. BCA / Bank Mandiri"
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg focus:border-slate-900 outline-none"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Account Number</label>
                <input
                  type="text"
                  required
                  value={bankForm.accountNumber}
                  onChange={(e) => setBankForm({ ...bankForm, accountNumber: e.target.value })}
                  placeholder="Account number"
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg focus:border-slate-900 outline-none tabular-nums"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Account Holder</label>
                <input
                  type="text"
                  required
                  value={bankForm.accountHolder}
                  onChange={(e) => setBankForm({ ...bankForm, accountHolder: e.target.value })}
                  placeholder="Full name or agency name"
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg focus:border-slate-900 outline-none"
                />
              </div>
              <div className="pt-2 flex items-center justify-end gap-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setEditingBankAgent(null)}
                  className="px-3.5 py-2 rounded-lg border border-slate-200 bg-white text-slate-700 font-medium cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSavingBank}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white font-medium cursor-pointer disabled:opacity-50"
                >
                  <CreditCard className="h-3.5 w-3.5" />
                  <span>{isSavingBank ? 'Saving...' : 'Save Bank Info'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
