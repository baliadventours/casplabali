import React, { useEffect, useMemo, useState } from 'react';
import {
  collection,
  deleteDoc,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import {
  Building2,
  CheckCircle2,
  ChevronRight,
  Eye,
  EyeOff,
  HandCoins,
  KeyRound,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { db } from '../../lib/firebase';
import { Booking, UserProfile } from '../../types';
import { cn } from '../../lib/utils';
import { canAccessMenu, canDirectDelete, canProcessPayments, NormalizedRole } from '../../lib/rbac';
import { resolveInvoiceAmounts } from '../../lib/bookingPayment';
import {
  deriveAgentLoginEmail,
  findDuplicateAgent,
  GeneratedAgentCredentials,
  generateSecureAgentPassword,
  normalizeAgentEmail,
  normalizeAgentPhone,
  provisionAgentLoginAccount,
} from '../../lib/agentAccountProvisioning';
import PayoutManager from './PayoutManager';
import AgentCredentialsModal from './AgentCredentialsModal';
import AgentDetailDrawer, {
  AgentDirectoryRecord,
  AgentPayoutDoc,
  AgentStatsSummary,
} from './AgentDetailDrawer';

interface AgentManagementHubProps {
  bookings: Booking[];
  users: UserProfile[];
  effectiveRole: NormalizedRole;
  currentUserProfile?: UserProfile | null;
}

function formatIdr(val: number): string {
  return `Rp ${Math.round(Number(val || 0)).toLocaleString('id-ID')}`;
}

function normalizeMatchKey(raw?: string | null): string {
  return String(raw || '').trim().toLowerCase();
}

export default function AgentManagementHub({
  bookings,
  users,
  effectiveRole,
  currentUserProfile,
}: AgentManagementHubProps) {
  const allowDirectDelete = canDirectDelete(effectiveRole, currentUserProfile?.email);
  const canDeleteAgents = allowDirectDelete;
  const canSettlePayments = canProcessPayments(effectiveRole, currentUserProfile?.email);
  const canManagePayouts = canAccessMenu('payouts', effectiveRole, currentUserProfile?.email);

  const [viewMode, setViewMode] = useState<'directory' | 'payouts'>('directory');
  const [search, setSearch] = useState('');
  const [channelFilter, setChannelFilter] = useState<string>('ALL');
  const [firestoreAgents, setFirestoreAgents] = useState<any[]>([]);
  const [payoutDocs, setPayoutDocs] = useState<AgentPayoutDoc[]>([]);
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Selected agent for Details Drawer
  const [detailAgentId, setDetailAgentId] = useState<string | null>(null);

  // Add / Edit Agent Modal State
  const [modalOpen, setModalOpen] = useState(false);
  const [editingAgent, setEditingAgent] = useState<AgentDirectoryRecord | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [formCode, setFormCode] = useState('');
  const [formName, setFormName] = useState('');
  const [formCompany, setFormCompany] = useState('');
  const [formContactPerson, setFormContactPerson] = useState('');
  const [formEmail, setFormEmail] = useState('');
  const [formPhone, setFormPhone] = useState('');
  const [formChannel, setFormChannel] = useState<'AGENT' | 'OTA' | 'CORPORATE' | 'HOTEL'>('AGENT');
  const [formContractMode, setFormContractMode] = useState<'commission' | 'net_rate'>('commission');
  const [formPayment, setFormPayment] = useState<'PREPAID' | 'DEPOSIT' | 'CREDIT_INVOICE'>('CREDIT_INVOICE');
  const [formCommissionPct, setFormCommissionPct] = useState('15');
  const [formOnSiteCommissionPct, setFormOnSiteCommissionPct] = useState('15');
  const [formCreditLimit, setFormCreditLimit] = useState('25000000');
  const [formBankName, setFormBankName] = useState('Bank Central Asia (BCA)');
  const [formBankAccount, setFormBankAccount] = useState('');
  const [formBankHolder, setFormBankHolder] = useState('');
  const [formNotes, setFormNotes] = useState('');
  const [formCreateLogin, setFormCreateLogin] = useState(true);
  const [formGeneratedPassword, setFormGeneratedPassword] = useState('');
  const [formShowPassword, setFormShowPassword] = useState(true);
  const [createdCredentials, setCreatedCredentials] = useState<GeneratedAgentCredentials | null>(null);

  const showToast = (type: 'success' | 'error', text: string) => {
    setToast({ type, text });
    window.setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, 4500);
  };

  useEffect(() => {
    const qAgents = query(collection(db, 'agents'), limit(200));
    const unsubAgents = onSnapshot(
      qAgents,
      (snap) => {
        setFirestoreAgents(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
        setLoading(false);
      },
      () => {
        setLoading(false);
      }
    );

    const qPayouts = query(collection(db, 'payouts'), orderBy('createdAt', 'desc'), limit(200));
    const unsubPayouts = onSnapshot(
      qPayouts,
      (snap) => {
        setPayoutDocs(
          snap.docs.map((d) => {
            const raw = d.data() as any;
            return {
              id: d.id,
              agentId: String(raw.agentId || raw.supplierId || ''),
              agentName: String(raw.agentName || raw.supplierName || ''),
              amountIDR: Number(raw.amountIDR ?? raw.amount ?? 0),
              status: String(raw.status || 'paid'),
              source: raw.source ? String(raw.source) : undefined,
              posOrderRef: raw.posOrderRef ? String(raw.posOrderRef) : undefined,
              itemLabel: raw.itemLabel ? String(raw.itemLabel) : undefined,
              guestName: raw.guestName ? String(raw.guestName) : undefined,
              paymentMethod: String(raw.paymentMethod || 'Bank Transfer'),
              referenceNote: raw.referenceNote || '',
              bookingIds: Array.isArray(raw.bookingIds) ? raw.bookingIds : [],
              bandBookingIds: Array.isArray(raw.bandBookingIds) ? raw.bandBookingIds : [],
              createdAt: raw.createdAt,
              processedBy: raw.processedBy,
            } as AgentPayoutDoc;
          })
        );
      },
      () => {}
    );

    return () => {
      unsubAgents();
      unsubPayouts();
    };
  }, []);

  // Merge `agents` collection + `users` with role === 'agent' without replacing any `agents` doc
  const allAgents = useMemo<AgentDirectoryRecord[]>(() => {
    const byId = new Map<string, AgentDirectoryRecord>();
    const representedEmails = new Set<string>();
    const representedUids = new Set<string>();

    firestoreAgents.forEach((raw) => {
      const emailNorm = normalizeAgentEmail(raw.email || raw.loginEmail);
      if (emailNorm) representedEmails.add(emailNorm);
      if (raw.loginUid) representedUids.add(String(raw.loginUid));
      representedUids.add(String(raw.id));

      const pricingMode: 'PUBLISHED' | 'NET_RATE' =
        raw.contractMode === 'net_rate' || raw.pricingMode === 'NET_RATE'
          ? 'NET_RATE'
          : 'PUBLISHED';
      const contractMode: 'commission' | 'net_rate' =
        raw.contractMode === 'commission' || raw.contractMode === 'net_rate'
          ? raw.contractMode
          : pricingMode === 'NET_RATE'
          ? 'net_rate'
          : 'commission';

      byId.set(String(raw.id), {
        id: raw.id,
        source: 'agents',
        code: raw.code || `AGT-${String(raw.id).slice(0, 5).toUpperCase()}`,
        name: raw.name || raw.displayName || raw.companyName || 'Travel Partner',
        companyName: raw.companyName || raw.agencyName || raw.name || 'Independent Agent',
        contactPerson: raw.contactPerson || raw.name || '',
        email: raw.email || '',
        phone: raw.phone || raw.whatsapp || '',
        channelType: (raw.channelType || 'AGENT') as AgentDirectoryRecord['channelType'],
        pricingMode,
        contractMode,
        paymentMode: (raw.paymentMode || 'CREDIT_INVOICE') as AgentDirectoryRecord['paymentMode'],
        commissionRatePct: Number(raw.commissionRatePct ?? raw.commissionRate ?? 15),
        onSiteCommissionRatePct: Number(
          raw.onSiteCommissionRatePct ?? raw.commissionRatePct ?? raw.commissionRate ?? 15
        ),
        creditLimitIDR: Number(raw.creditLimitIDR ?? raw.creditLimit ?? 0),
        bankName: raw.bankName || raw.payoutDetails?.bankName || '',
        bankAccountNumber: raw.bankAccountNumber || raw.payoutDetails?.accountNumber || '',
        bankAccountHolder: raw.bankAccountHolder || raw.payoutDetails?.accountHolder || '',
        status: raw.status === 'paused' || raw.status === 'inactive' ? 'paused' : 'active',
        notes: raw.notes || '',
        productContracts:
          raw.productContracts && typeof raw.productContracts === 'object'
            ? raw.productContracts
            : {},
        excludedCategories: Array.isArray(raw.excludedCategories) ? raw.excludedCategories : [],
        excludedProductIds: Array.isArray(raw.excludedProductIds) ? raw.excludedProductIds : [],
      });
    });

    users
      .filter((u) => u.role === 'agent')
      .forEach((u) => {
        const emailNorm = normalizeAgentEmail(u.email);
        if (
          representedUids.has(String(u.uid)) ||
          (emailNorm && representedEmails.has(emailNorm))
        ) {
          return;
        }
        const basePct = Number(u.discountRate ?? u.commissionRate ?? 15);
        byId.set(`usr_${u.uid}`, {
          id: u.uid,
          source: 'users',
          code: `USR-${String(u.uid).slice(0, 5).toUpperCase()}`,
          name: u.displayName || u.email?.split('@')[0] || 'Agent Partner',
          companyName: u.companyName || u.displayName || 'Registered Agent',
          contactPerson: u.displayName || '',
          email: u.email || '',
          phone: u.phoneNumber || (u as any).phone || '',
          channelType: 'AGENT',
          pricingMode: 'PUBLISHED',
          contractMode: 'commission',
          paymentMode: 'CREDIT_INVOICE',
          commissionRatePct: basePct,
          onSiteCommissionRatePct: basePct,
          creditLimitIDR: 0,
          bankName: u.payoutDetails?.bankName || (u as any).bankName || '',
          bankAccountNumber: u.payoutDetails?.accountNumber || (u as any).bankAccountNumber || '',
          bankAccountHolder: u.payoutDetails?.accountHolder || (u as any).bankAccountHolder || '',
          status: 'active',
          productContracts: {},
          excludedCategories: [],
          excludedProductIds: [],
        });
      });

    return Array.from(byId.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [firestoreAgents, users]);

  // Track paid bookingIds & settled amounts from `payouts`
  const settledBookingIdsFromPayouts = useMemo(() => {
    const set = new Set<string>();
    payoutDocs.forEach((p) => {
      if (p.status === 'paid') {
        p.bookingIds.forEach((id) => set.add(id));
      }
    });
    return set;
  }, [payoutDocs]);

  // Group payouts per agent
  const payoutsByAgentMap = useMemo(() => {
    const map: Record<string, AgentPayoutDoc[]> = {};
    allAgents.forEach((ag) => {
      const idMatch = ag.id;
      const nameLower = normalizeMatchKey(ag.name);
      map[ag.id] = payoutDocs.filter(
        (p) =>
          (idMatch && p.agentId === idMatch) ||
          (nameLower && normalizeMatchKey(p.agentName) === nameLower)
      );
    });
    return map;
  }, [allAgents, payoutDocs]);

  // Compute Booking Total, Pending Payout, Settled Payout & Pending Payment AR per agent
  const agentStatsMap = useMemo(() => {
    const map: Record<string, AgentStatsSummary> = {};

    allAgents.forEach((ag) => {
      const emailLower = normalizeMatchKey(ag.email);
      const nameLower = normalizeMatchKey(ag.name);
      const compLower = normalizeMatchKey(ag.companyName);

      // Keep ALL bookings matched to this agent (including cancelled for detail history)
      const allMatchedBookings = bookings.filter((b) => {
        const bAgentId = String(b.agentId || '').trim();
        const bAgentName = normalizeMatchKey(b.agentName);
        const bAgentEmail = normalizeMatchKey((b as any).agentEmail);
        const bSource = normalizeMatchKey((b as any).source || b.bookingSource);

        if (bAgentId && (bAgentId === ag.id || bAgentId === `agent_${ag.id}`)) return true;
        if (emailLower && bAgentEmail === emailLower) return true;
        if (nameLower && (bAgentName === nameLower || bSource.includes(nameLower))) return true;
        if (
          compLower &&
          compLower !== 'independent agent' &&
          compLower !== 'registered agent' &&
          (bAgentName === compLower || bSource.includes(compLower))
        ) {
          return true;
        }
        return false;
      });

      const activeNonCancelled = allMatchedBookings.filter((b) => b.status !== 'cancelled');

      const grossIDR = activeNonCancelled.reduce(
        (s, b) => s + Number(b.totalAmount || (b as any).totalPrice || 0),
        0
      );

      let commissionIDR = 0;
      let pendingPayoutIDR = 0;
      let pendingPaymentIDR = 0;
      const pendingCommissionBookings: Booking[] = [];

      activeNonCancelled.forEach((b) => {
        const explicitComm = Number(
          b.agentCommissionAmount ?? (b as any).commissionAmount ?? (b as any).agentCommissionIDR ?? 0
        );
        const grossAmt = Number(b.totalAmount || (b as any).totalPrice || 0);
        const isNetRateBooking = b.agentContractMode === 'net_rate';

        // Determine commission earned on booking (0 for Net Rate bookings)
        const bookingComm = isNetRateBooking
          ? 0
          : explicitComm > 0
          ? explicitComm
          : ag.contractMode === 'commission'
          ? Math.round((grossAmt * ag.commissionRatePct) / 100)
          : 0;

        commissionIDR += bookingComm;

        const isPayoutPaidOrDeducted =
          isNetRateBooking ||
          b.agentCommissionStatus === 'none' ||
          b.agentCommissionStatus === 'deducted_on_invoice' ||
          (b as any).agentPayoutStatus === 'paid' ||
          b.payoutStatus === 'paid' ||
          b.agentCommissionStatus === 'paid' ||
          settledBookingIdsFromPayouts.has(b.id);

        if (!isPayoutPaidOrDeducted && bookingComm > 0) {
          pendingPayoutIDR += bookingComm;
          pendingCommissionBookings.push(b);
        }

        // Pending Payment = unpaid AR / invoiced balance owed by agent to Caspla
        if (b.paymentStatus !== 'paid' && b.paymentStatus !== 'failed') {
          const { balanceDue } = resolveInvoiceAmounts(b);
          pendingPaymentIDR += balanceDue;
        }
      });

      const agentPayoutHistory = payoutsByAgentMap[ag.id] || [];
      const pendingDocPayouts = agentPayoutHistory.filter(
        (p) => p.status !== 'paid' && p.status !== 'cancelled' && Number(p.amountIDR || 0) > 0
      );
      const pendingDocPayoutIDR = pendingDocPayouts.reduce(
        (s, p) => s + Number(p.amountIDR || 0),
        0
      );
      commissionIDR += pendingDocPayoutIDR;
      pendingPayoutIDR += pendingDocPayoutIDR;

      const settledFromHistory = agentPayoutHistory
        .filter((p) => p.status === 'paid')
        .reduce((s, p) => s + p.amountIDR, 0);
      const settledFromBookings = Math.max(0, commissionIDR - pendingPayoutIDR);
      const settledPayoutIDR = Math.max(settledFromHistory, settledFromBookings);

      map[ag.id] = {
        bookingCount: activeNonCancelled.length,
        grossIDR,
        commissionIDR,
        pendingPayoutIDR,
        settledPayoutIDR,
        pendingPaymentIDR,
        pendingPosPayoutCount: pendingDocPayouts.length,
        matchedBookings: allMatchedBookings,
        pendingCommissionBookings,
      };
    });

    return map;
  }, [allAgents, bookings, settledBookingIdsFromPayouts, payoutsByAgentMap]);

  const filteredAgents = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allAgents.filter((ag) => {
      if (channelFilter !== 'ALL' && ag.channelType !== channelFilter) return false;
      if (!q) return true;
      return (
        ag.name.toLowerCase().includes(q) ||
        ag.companyName.toLowerCase().includes(q) ||
        ag.code.toLowerCase().includes(q) ||
        ag.email.toLowerCase().includes(q) ||
        ag.phone.toLowerCase().includes(q)
      );
    });
  }, [allAgents, search, channelFilter]);

  const summaryTotals = useMemo(() => {
    const activeCount = allAgents.filter((a) => a.status === 'active').length;
    const vals = Object.values(agentStatsMap);
    const totalGross = vals.reduce((s, v) => s + v.grossIDR, 0);
    const totalPendingPayout = vals.reduce((s, v) => s + v.pendingPayoutIDR, 0);
    const totalPendingPayment = vals.reduce((s, v) => s + v.pendingPaymentIDR, 0);
    return { activeCount, totalGross, totalPendingPayout, totalPendingPayment };
  }, [allAgents, agentStatsMap]);

  const detailAgent = useMemo(
    () => (detailAgentId ? allAgents.find((a) => a.id === detailAgentId) || null : null),
    [detailAgentId, allAgents]
  );

  const openAgentPage = (agentId: string) => {
    setDetailAgentId(agentId);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const closeAgentPage = () => {
    setDetailAgentId(null);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const openCreateModal = () => {
    setEditingAgent(null);
    const rnd = Math.random().toString(36).slice(2, 6).toUpperCase();
    setFormCode(`AGT-${rnd}`);
    setFormName('');
    setFormCompany('');
    setFormContactPerson('');
    setFormEmail('');
    setFormPhone('');
    setFormChannel('AGENT');
    setFormContractMode('commission');
    setFormPayment('CREDIT_INVOICE');
    setFormCommissionPct('15');
    setFormOnSiteCommissionPct('15');
    setFormCreditLimit('25000000');
    setFormBankName('Bank Central Asia (BCA)');
    setFormBankAccount('');
    setFormBankHolder('');
    setFormNotes('');
    setFormError(null);
    setFormCreateLogin(true);
    setFormGeneratedPassword(generateSecureAgentPassword(12));
    setFormShowPassword(true);
    setModalOpen(true);
  };

  const openEditModal = (ag: AgentDirectoryRecord) => {
    setEditingAgent(ag);
    setFormCode(ag.code);
    setFormName(ag.name);
    setFormCompany(ag.companyName);
    setFormContactPerson(ag.contactPerson);
    setFormEmail(ag.email);
    setFormPhone(ag.phone);
    setFormChannel(ag.channelType);
    setFormContractMode(ag.contractMode);
    setFormPayment(ag.paymentMode);
    setFormCommissionPct(String(ag.commissionRatePct));
    setFormOnSiteCommissionPct(String(ag.onSiteCommissionRatePct ?? ag.commissionRatePct));
    setFormCreditLimit(String(ag.creditLimitIDR));
    setFormBankName(ag.bankName || 'Bank Central Asia (BCA)');
    setFormBankAccount(ag.bankAccountNumber);
    setFormBankHolder(ag.bankAccountHolder);
    setFormNotes(ag.notes || '');
    setFormError(null);
    setModalOpen(true);
  };

  const handleSaveAgent = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const cleanName = formName.trim();
    if (!cleanName) {
      setFormError('Agent name is required.');
      return;
    }
    setSaving(true);
    try {
      const docId =
        editingAgent?.id ||
        `agent_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;

      const pricingMode = formContractMode === 'net_rate' ? 'NET_RATE' : 'PUBLISHED';
      const commPct = Math.max(0, Math.min(100, Number(formCommissionPct) || 0));
      const onSiteCommPct = Math.max(0, Math.min(100, Number(formOnSiteCommissionPct) || 0));

      const finalCode = formCode.trim().toUpperCase() || `AGT-${docId.slice(-4).toUpperCase()}`;
      const cleanEmailInput = normalizeAgentEmail(formEmail);
      const cleanPhoneInput = formPhone.trim();
      const loginEmailToUse =
        !editingAgent && formCreateLogin
          ? cleanEmailInput || deriveAgentLoginEmail(finalCode, cleanName)
          : cleanEmailInput;

      // Fast local check against currently loaded agents first
      const excludeAgentId = editingAgent?.source === 'agents' ? editingAgent.id : null;
      const excludeUid = editingAgent?.source === 'users' ? editingAgent.id : null;
      const localPhoneNorm = normalizeAgentPhone(cleanPhoneInput);

      const localDup = allAgents.find((ag) => {
        if (excludeAgentId && ag.source === 'agents' && ag.id === excludeAgentId) return false;
        if (excludeUid && ag.source === 'users' && ag.id === excludeUid) return false;
        const agEmail = normalizeAgentEmail(ag.email);
        const agPhone = normalizeAgentPhone(ag.phone);
        if (loginEmailToUse && agEmail === loginEmailToUse) return true;
        if (localPhoneNorm && localPhoneNorm.length >= 7 && agPhone === localPhoneNorm) return true;
        return false;
      });
      if (localDup) {
        const reason =
          loginEmailToUse && normalizeAgentEmail(localDup.email) === loginEmailToUse
            ? `An agent with email "${loginEmailToUse}" already exists (${localDup.name}). Please use a different email or edit the existing agent.`
            : `An agent with phone number "${cleanPhoneInput}" already exists (${localDup.name}). Please use a different phone number or edit the existing agent.`;
        setFormError(reason);
        setSaving(false);
        return;
      }

      // Authoritative live check against both `agents` and `users` collections
      const dupMatch = await findDuplicateAgent({
        email: loginEmailToUse,
        phone: cleanPhoneInput,
        excludeAgentId,
        excludeUid,
      });
      if (dupMatch) {
        setFormError(dupMatch.message);
        setSaving(false);
        return;
      }

      await setDoc(
        doc(db, 'agents', docId),
        {
          code: finalCode,
          name: cleanName,
          companyName: formCompany.trim() || cleanName,
          contactPerson: formContactPerson.trim() || cleanName,
          email: loginEmailToUse,
          phone: cleanPhoneInput,
          channelType: formChannel,
          contractMode: formContractMode,
          pricingMode,
          paymentMode: formPayment,
          commissionRatePct: commPct,
          commissionRate: commPct,
          onSiteCommissionRatePct: onSiteCommPct,
          creditLimitIDR: Math.max(0, Number(formCreditLimit) || 0),
          bankName: formBankName.trim(),
          bankAccountNumber: formBankAccount.trim(),
          bankAccountHolder: formBankHolder.trim(),
          payoutDetails: {
            bankName: formBankName.trim(),
            accountNumber: formBankAccount.trim(),
            accountHolder: formBankHolder.trim(),
          },
          status: editingAgent?.status || 'active',
          notes: formNotes.trim(),
          updatedAt: serverTimestamp(),
          ...(editingAgent ? {} : { createdAt: serverTimestamp() }),
        },
        { merge: true }
      );

      let credentialsResult: GeneratedAgentCredentials | null = null;
      if (!editingAgent && formCreateLogin) {
        const tempPassword = formGeneratedPassword.trim() || generateSecureAgentPassword(12);
        credentialsResult = await provisionAgentLoginAccount({
          agentId: docId,
          agentCode: finalCode,
          agentName: cleanName,
          companyName: formCompany.trim() || cleanName,
          contactPerson: formContactPerson.trim() || cleanName,
          email: loginEmailToUse,
          phone: cleanPhoneInput,
          password: tempPassword,
          commissionRatePct: commPct,
          onSiteCommissionRatePct: onSiteCommPct,
        });
      }

      setModalOpen(false);
      if (credentialsResult) {
        setCreatedCredentials(credentialsResult);
        if (credentialsResult.status === 'created') {
          showToast('success', `Added agent "${cleanName}" and generated portal login.`);
        } else {
          showToast('error', credentialsResult.message || `Added "${cleanName}", but login creation failed.`);
        }
      } else {
        showToast('success', editingAgent ? `Updated ${cleanName}.` : `Added new agent "${cleanName}".`);
      }
    } catch (err: any) {
      const msg = err?.message || 'Unable to save agent profile.';
      setFormError(msg);
      showToast('error', msg);
    } finally {
      setSaving(false);
    }
  };

  const handleToggleStatus = async (ag: AgentDirectoryRecord) => {
    if (ag.source !== 'agents') return;
    try {
      await updateDoc(doc(db, 'agents', ag.id), {
        status: ag.status === 'active' ? 'paused' : 'active',
        updatedAt: serverTimestamp(),
      });
    } catch (err: any) {
      showToast('error', err?.message || 'Unable to update status.');
    }
  };

  const handleDeleteAgent = async (ag: AgentDirectoryRecord) => {
    if (!canDeleteAgents || ag.source !== 'agents') return;
    try {
      await deleteDoc(doc(db, 'agents', ag.id));
      if (detailAgentId === ag.id) setDetailAgentId(null);
      showToast('success', `Removed agent "${ag.name}".`);
    } catch (err: any) {
      showToast('error', err?.message || 'Unable to delete agent.');
    }
  };

  return (
    <div className="space-y-6">
      {toast && (
        <div
          className={cn(
            'rounded-xl px-4 py-3 border text-xs font-semibold flex items-center justify-between gap-3',
            toast.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-red-50 border-red-200 text-red-700'
          )}
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{toast.text}</span>
          </div>
          <button type="button" onClick={() => setToast(null)} className="cursor-pointer">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {detailAgent ? (
        <AgentDetailDrawer
          isOpen
          agent={detailAgent}
          stats={agentStatsMap[detailAgent.id] || null}
          payoutRecords={payoutsByAgentMap[detailAgent.id] || []}
          onClose={closeAgentPage}
          onEditProfile={(ag) => openEditModal(ag)}
          onToggleStatus={handleToggleStatus}
          onDeleteAgent={handleDeleteAgent}
          canDeleteAgent={canDeleteAgents}
          canProcessPayments={canSettlePayments}
          onToast={showToast}
        />
      ) : (
        <>
          {/* Top KPI Cards Row (No extra header clutter above) */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-[#EBE9E2] rounded-xl p-4">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            Active Partners
          </p>
          <p className="text-2xl font-bold text-slate-950 tabular-nums mt-1">
            {summaryTotals.activeCount}
          </p>
          <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
            {allAgents.length} total registered agents
          </p>
        </div>
        <div className="bg-white border border-[#EBE9E2] rounded-xl p-4">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            Booking Total
          </p>
          <p className="text-2xl font-bold text-slate-950 tabular-nums mt-1">
            {formatIdr(summaryTotals.totalGross)}
          </p>
          <p className="text-xs text-slate-500 mt-0.5">Confirmed agent channel volume</p>
        </div>
        <div className="bg-white border border-[#EBE9E2] rounded-xl p-4">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            Pending Payout
          </p>
          <p className="text-2xl font-bold text-[#0F766E] tabular-nums mt-1">
            {formatIdr(summaryTotals.totalPendingPayout)}
          </p>
          <p className="text-xs text-slate-500 mt-0.5">Unsettled commissions owed</p>
        </div>
        <div className="bg-white border border-[#EBE9E2] rounded-xl p-4">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            Pending Payment
          </p>
          <p className="text-2xl font-bold text-amber-700 tabular-nums mt-1">
            {formatIdr(summaryTotals.totalPendingPayment)}
          </p>
          <p className="text-xs text-slate-500 mt-0.5">Unpaid AR &amp; invoiced balances</p>
        </div>
      </div>

      {/* Main Agent Card */}
      <div className="bg-white border border-[#EBE9E2] rounded-2xl overflow-hidden">
        {/* Card Toolbar */}
        <div className="p-4 border-b border-[#EBE9E2] flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5 flex-1">
            <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-xl">
              <button
                type="button"
                onClick={() => setViewMode('directory')}
                className={cn(
                  'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap',
                  viewMode === 'directory'
                    ? 'bg-white text-slate-950 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-950'
                )}
              >
                <Users className="h-3.5 w-3.5" />
                <span>Agents ({allAgents.length})</span>
              </button>
              {canManagePayouts && (
                <button
                  type="button"
                  onClick={() => setViewMode('payouts')}
                  className={cn(
                    'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap',
                    viewMode === 'payouts'
                      ? 'bg-white text-slate-950 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-950'
                  )}
                >
                  <HandCoins className="h-3.5 w-3.5" />
                  <span>Payout Queue</span>
                </button>
              )}
            </div>

            {viewMode === 'directory' && (
              <div className="relative flex-1 min-w-[200px] max-w-xs">
                <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search agent, ID, email..."
                  className="w-full pl-9 pr-3 py-1.5 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:border-[#0F766E] text-xs outline-none"
                />
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {viewMode === 'directory' && (
              <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-xl">
                {(['ALL', 'AGENT', 'OTA', 'HOTEL', 'CORPORATE'] as const).map((ch) => (
                  <button
                    key={ch}
                    type="button"
                    onClick={() => setChannelFilter(ch)}
                    className={cn(
                      'px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap',
                      channelFilter === ch
                        ? 'bg-white text-slate-950 shadow-2xs'
                        : 'text-slate-600 hover:text-slate-950'
                    )}
                  >
                    {ch === 'ALL' ? 'All' : ch}
                  </button>
                ))}
              </div>
            )}

            <button
              type="button"
              onClick={openCreateModal}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Add Agent</span>
            </button>
          </div>
        </div>

        {canManagePayouts && viewMode === 'payouts' ? (
          <div className="p-4">
            <PayoutManager
              currentUserProfile={currentUserProfile || null}
              bookingsProp={bookings}
            />
          </div>
        ) : loading ? (
          <div className="p-10 flex items-center justify-center gap-2 text-sm text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin text-[#0F766E]" />
            <span>Loading agents...</span>
          </div>
        ) : filteredAgents.length === 0 ? (
          <div className="p-10 text-center space-y-3">
            <p className="text-sm font-semibold text-slate-900">No agents found</p>
            <p className="text-xs text-slate-500">
              Add a travel agent, hotel concierge, or OTA partner to track commissions, contract rates, and payouts.
            </p>
            <button
              type="button"
              onClick={openCreateModal}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#0F766E] text-white text-xs font-semibold hover:bg-[#115E59] cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Add First Agent</span>
            </button>
          </div>
        ) : (
          <table className="w-full text-left text-xs tabular-nums">
            <thead>
              <tr className="bg-[#FAF9F6] border-b border-[#EBE9E2] text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                <th className="py-3 px-4">Agent</th>
                <th className="py-3 px-3">Commission</th>
                <th className="py-3 px-3 text-right">Booking Total</th>
                <th className="py-3 px-3 text-right">Pending Payout</th>
                <th className="py-3 px-3 text-right">Pending Payment</th>
                <th className="py-3 px-3 text-center">Status</th>
                <th className="py-3 px-4 text-right">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F0EFE9]">
              {filteredAgents.map((ag) => {
                const st = agentStatsMap[ag.id];
                const customRatesCount = Object.keys(ag.productContracts || {}).length;
                return (
                  <tr
                    key={ag.id}
                    className={cn(
                      'hover:bg-slate-50/80 transition-colors',
                      ag.status === 'paused' && 'opacity-65'
                    )}
                  >
                    {/* Agent */}
                    <td className="py-3.5 px-4 min-w-[180px] max-w-[240px]">
                      <button
                        type="button"
                        onClick={() => openAgentPage(ag.id)}
                        className="text-left group cursor-pointer block w-full focus-visible:outline-2 focus-visible:outline-[#0F766E] rounded"
                      >
                        <p className="text-sm font-semibold text-slate-950 group-hover:text-[#0F766E] transition-colors truncate">
                          {ag.name}
                        </p>
                        <p className="text-[11px] text-slate-500 truncate mt-0.5">
                          <span className="font-mono">{ag.code}</span> · {ag.companyName}
                        </p>
                      </button>
                    </td>

                    {/* Commission / Contract Mode */}
                    <td className="py-3.5 px-3 whitespace-nowrap">
                      {ag.contractMode === 'net_rate' ? (
                        <div>
                          <p className="font-semibold text-slate-900">Net Rate</p>
                          <p className="text-[11px] text-[#0F766E] font-medium">
                            POS Comm {ag.onSiteCommissionRatePct}%
                            {customRatesCount > 0 ? ` · ${customRatesCount} rates` : ''}
                          </p>
                        </div>
                      ) : (
                        <div>
                          <p className="font-semibold text-[#0F766E]">{ag.commissionRatePct}% Comm</p>
                          <p className="text-[11px] text-slate-500">
                            POS {ag.onSiteCommissionRatePct}%
                            {customRatesCount > 0 ? ` · ${customRatesCount} custom` : ''}
                          </p>
                        </div>
                      )}
                    </td>

                    {/* Booking Total */}
                    <td className="py-3.5 px-3 text-right whitespace-nowrap">
                      <p className="font-semibold text-slate-950">
                        {formatIdr(st?.grossIDR || 0)}
                      </p>
                      <p className="text-[11px] text-slate-500">
                        {st?.bookingCount || 0} {st?.bookingCount === 1 ? 'booking' : 'bookings'}
                      </p>
                    </td>

                    {/* Pending Payout */}
                    <td className="py-3.5 px-3 text-right whitespace-nowrap">
                      {st && st.pendingPayoutIDR > 0 ? (
                        <div>
                          <p className="font-bold text-[#0F766E]">
                            {formatIdr(st.pendingPayoutIDR)}
                          </p>
                          <p className="text-[11px] text-slate-500">
                            {st.pendingCommissionBookings.length + (st.pendingPosPayoutCount || 0)} unsettled
                          </p>
                        </div>
                      ) : (
                        <span className="text-slate-400">Rp 0</span>
                      )}
                    </td>

                    {/* Pending Payment */}
                    <td className="py-3.5 px-3 text-right whitespace-nowrap">
                      {st && st.pendingPaymentIDR > 0 ? (
                        <div>
                          <p className="font-bold text-amber-700">
                            {formatIdr(st.pendingPaymentIDR)}
                          </p>
                          <p className="text-[11px] text-slate-500">Invoice / AR due</p>
                        </div>
                      ) : (
                        <span className="text-slate-400">Rp 0</span>
                      )}
                    </td>

                    {/* Status */}
                    <td className="py-3.5 px-3 text-center whitespace-nowrap">
                      {ag.source === 'agents' ? (
                        <button
                          type="button"
                          onClick={() => handleToggleStatus(ag)}
                          className={cn(
                            'px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer',
                            ag.status === 'active'
                              ? 'bg-emerald-50 border-emerald-200 text-emerald-700 hover:bg-emerald-100'
                              : 'bg-slate-100 border-slate-200 text-slate-600 hover:bg-slate-200'
                          )}
                        >
                          {ag.status === 'active' ? 'Active' : 'Paused'}
                        </button>
                      ) : (
                        <span className="px-2.5 py-1 rounded-lg text-[11px] font-semibold border bg-emerald-50 border-emerald-200 text-emerald-700">
                          Active
                        </span>
                      )}
                    </td>

                    {/* Details */}
                    <td className="py-3.5 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => openAgentPage(ag.id)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 hover:border-[#0F766E] text-xs font-semibold text-slate-800 transition-colors cursor-pointer"
                        >
                          <span>Details</span>
                          <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
                        </button>
                        {canDeleteAgents && ag.source === 'agents' && (
                          <button
                            type="button"
                            onClick={() => handleDeleteAgent(ag)}
                            title="Delete agent"
                            className="p-1.5 rounded-lg border border-red-200 text-red-600 hover:bg-red-50 cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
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
        </>
      )}

      {/* Add / Edit Agent Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-[60] bg-slate-950/45 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-2xl max-h-[90vh] flex flex-col shadow-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="h-9 w-9 rounded-xl bg-[#F0FDFA] border border-[#99F6E4] text-[#0F766E] flex items-center justify-center">
                  <Building2 className="h-4 w-4" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-950">
                    {editingAgent ? 'Edit Agent Profile' : 'Add New Agent Partner'}
                  </h3>
                  <p className="text-xs text-slate-500">
                    Set contact details, contract mode, payment terms, and payout bank account.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-800 hover:bg-slate-100 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSaveAgent} className="p-6 overflow-y-auto space-y-4">
              {formError && (
                <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-semibold text-red-700 flex items-start gap-2">
                  <X className="h-4 w-4 shrink-0 mt-0.5 text-red-600" />
                  <span>{formError}</span>
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="space-y-1">
                  <label className="text-xs font-semibold text-slate-700 block">Agent ID / Code</label>
                  <input
                    type="text"
                    value={formCode}
                    onChange={(e) => setFormCode(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-mono outline-none focus:border-[#0F766E] focus:bg-white"
                  />
                </div>
                <div className="sm:col-span-2 space-y-1">
                  <label className="text-xs font-semibold text-slate-700 block">
                    Agent Name *
                  </label>
                  <input
                    required
                    type="text"
                    value={formName}
                    onChange={(e) => setFormName(e.target.value)}
                    placeholder="e.g. Bali Tropic Tours"
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm outline-none focus:border-[#0F766E] focus:bg-white"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-xs font-semibold text-slate-700 block">Company / Agency</label>
                  <input
                    type="text"
                    value={formCompany}
                    onChange={(e) => setFormCompany(e.target.value)}
                    placeholder="PT Bali Wisata..."
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm outline-none focus:border-[#0F766E] focus:bg-white"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-semibold text-slate-700 block">Contact Person (PIC)</label>
                  <input
                    type="text"
                    value={formContactPerson}
                    onChange={(e) => setFormContactPerson(e.target.value)}
                    placeholder="e.g. Made Putra"
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm outline-none focus:border-[#0F766E] focus:bg-white"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-xs font-semibold text-slate-700 block">Email</label>
                  <input
                    type="email"
                    value={formEmail}
                    onChange={(e) => setFormEmail(e.target.value)}
                    placeholder="reservations@agency.com"
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm outline-none focus:border-[#0F766E] focus:bg-white"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-semibold text-slate-700 block">Phone / WhatsApp</label>
                  <input
                    type="text"
                    value={formPhone}
                    onChange={(e) => setFormPhone(e.target.value)}
                    placeholder="+62 812..."
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm tabular-nums outline-none focus:border-[#0F766E] focus:bg-white"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                <div className="space-y-1">
                  <label className="text-xs font-semibold text-slate-700 block">Channel</label>
                  <select
                    value={formChannel}
                    onChange={(e) => setFormChannel(e.target.value as any)}
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm outline-none focus:border-[#0F766E] cursor-pointer"
                  >
                    <option value="AGENT">Travel Agent</option>
                    <option value="OTA">OTA Partner</option>
                    <option value="HOTEL">Hotel Concierge</option>
                    <option value="CORPORATE">Corporate</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-semibold text-slate-700 block">Pre-Booking Contract</label>
                  <select
                    value={formContractMode}
                    onChange={(e) => setFormContractMode(e.target.value as 'commission' | 'net_rate')}
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm outline-none focus:border-[#0F766E] cursor-pointer"
                  >
                    <option value="commission">Commission (%)</option>
                    <option value="net_rate">Net Rate</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-semibold text-slate-700 block">
                    {formContractMode === 'net_rate' ? 'Base Margin (%)' : 'Pre-Book Comm (%)'}
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    step="0.5"
                    value={formCommissionPct}
                    onChange={(e) => setFormCommissionPct(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-bold text-[#0F766E] tabular-nums outline-none focus:border-[#0F766E] focus:bg-white"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-semibold text-[#0F766E] block">
                    On-Site POS Comm (%) *
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    step="0.5"
                    value={formOnSiteCommissionPct}
                    onChange={(e) => setFormOnSiteCommissionPct(e.target.value)}
                    className="w-full rounded-xl border border-[#99F6E4] bg-[#F0FDFA] px-3 py-2 text-sm font-bold text-[#0F766E] tabular-nums outline-none focus:border-[#0F766E] focus:bg-white"
                  />
                </div>
                <div className="sm:col-span-2 space-y-1">
                  <label className="text-xs font-semibold text-slate-700 block">Credit Limit (IDR)</label>
                  <input
                    type="number"
                    min={0}
                    value={formCreditLimit}
                    onChange={(e) => setFormCreditLimit(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm tabular-nums outline-none focus:border-[#0F766E] focus:bg-white"
                  />
                </div>
              </div>

              <div className="rounded-xl bg-[#F0FDFA] border border-[#99F6E4] px-3.5 py-2.5 text-[11px] text-[#115E59]">
                <strong>On-Site POS Policy:</strong> Even if Pre-Booking Contract is set to <strong>Net Rate</strong>, all on-site POS add-on purchases by this agent&apos;s guests are charged at <strong>Published Rate (Points Only)</strong> and earn <strong>On-Site POS Commission (%)</strong> upon redemption.
              </div>

              <div className="pt-3 border-t border-slate-200 space-y-3">
                <p className="text-xs font-bold text-slate-900">Banking Details</p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="space-y-1">
                    <label className="text-xs font-semibold text-slate-700 block">Bank Name</label>
                    <input
                      type="text"
                      value={formBankName}
                      onChange={(e) => setFormBankName(e.target.value)}
                      placeholder="BCA / Mandiri / BNI"
                      className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm outline-none focus:border-[#0F766E] focus:bg-white"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-semibold text-slate-700 block">Account Number</label>
                    <input
                      type="text"
                      value={formBankAccount}
                      onChange={(e) => setFormBankAccount(e.target.value)}
                      placeholder="e.g. 7720194821"
                      className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-mono tabular-nums outline-none focus:border-[#0F766E] focus:bg-white"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-semibold text-slate-700 block">Account Holder</label>
                    <input
                      type="text"
                      value={formBankHolder}
                      onChange={(e) => setFormBankHolder(e.target.value)}
                      placeholder="PT Bali Tropic..."
                      className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm outline-none focus:border-[#0F766E] focus:bg-white"
                    />
                  </div>
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-700 block">Payment Terms &amp; Notes</label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <select
                    value={formPayment}
                    onChange={(e) => setFormPayment(e.target.value as any)}
                    className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm outline-none focus:border-[#0F766E] cursor-pointer"
                  >
                    <option value="CREDIT_INVOICE">Credit Invoice (NET 14/30)</option>
                    <option value="DEPOSIT">Prepaid Deposit</option>
                    <option value="PREPAID">Pay per Booking</option>
                  </select>
                  <input
                    type="text"
                    value={formNotes}
                    onChange={(e) => setFormNotes(e.target.value)}
                    placeholder="Contract note or settlement cycle..."
                    className="sm:col-span-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm outline-none focus:border-[#0F766E] focus:bg-white"
                  />
                </div>
              </div>

              {!editingAgent && (
                <div className="rounded-xl border border-[#99F6E4] bg-[#F0FDFA]/70 p-4 space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <label className="flex items-start gap-2.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={formCreateLogin}
                        onChange={(e) => setFormCreateLogin(e.target.checked)}
                        className="mt-0.5 rounded border-slate-300 text-[#0F766E] focus:ring-[#0F766E]"
                      />
                      <div>
                        <span className="text-xs font-bold text-slate-950 flex items-center gap-1.5">
                          <KeyRound className="h-3.5 w-3.5 text-[#0F766E]" />
                          Auto-create Agent Portal Login Account
                        </span>
                        <span className="text-[11px] text-slate-600 block mt-0.5">
                          Creates an agent user with a secure generated password for <code className="font-mono">/agent/login</code> without logging you out.
                        </span>
                      </div>
                    </label>
                  </div>

                  {formCreateLogin && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                      <div className="space-y-1">
                        <label className="text-[11px] font-semibold text-slate-700 block">
                          Login Email (auto-generated if blank)
                        </label>
                        <input
                          type="text"
                          readOnly
                          value={
                            formEmail.trim().toLowerCase() ||
                            deriveAgentLoginEmail(
                              formCode.trim().toUpperCase() || 'AGT',
                              formName.trim() || 'agent'
                            )
                          }
                          className="w-full rounded-xl border border-[#CCFBF1] bg-white px-3 py-2 text-xs font-mono text-slate-800 outline-none"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-[11px] font-semibold text-slate-700 block">
                          Generated Temporary Password
                        </label>
                        <div className="flex items-center gap-1.5">
                          <div className="relative flex-1">
                            <input
                              type={formShowPassword ? 'text' : 'password'}
                              value={formGeneratedPassword}
                              onChange={(e) => setFormGeneratedPassword(e.target.value)}
                              minLength={8}
                              className="w-full rounded-xl border border-[#CCFBF1] bg-white pl-3 pr-9 py-2 text-xs font-mono font-bold text-slate-950 outline-none focus:border-[#0F766E]"
                            />
                            <button
                              type="button"
                              onClick={() => setFormShowPassword((prev) => !prev)}
                              aria-label={formShowPassword ? 'Hide password' : 'Show password'}
                              className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                            >
                              {formShowPassword ? (
                                <EyeOff className="h-3.5 w-3.5" />
                              ) : (
                                <Eye className="h-3.5 w-3.5" />
                              )}
                            </button>
                          </div>
                          <button
                            type="button"
                            onClick={() => setFormGeneratedPassword(generateSecureAgentPassword(12))}
                            title="Generate new password"
                            className="p-2 rounded-xl border border-[#99F6E4] bg-white hover:bg-[#CCFBF1]/40 text-[#0F766E] cursor-pointer shrink-0"
                          >
                            <RefreshCw className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}

              <div className="pt-4 border-t border-slate-200 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-5 py-2 rounded-xl bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-50 text-white text-xs font-semibold cursor-pointer inline-flex items-center gap-2"
                >
                  {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  <span>{editingAgent ? 'Save Changes' : 'Create Agent'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <AgentCredentialsModal
        credentials={createdCredentials}
        onClose={() => setCreatedCredentials(null)}
      />
    </div>
  );
}
