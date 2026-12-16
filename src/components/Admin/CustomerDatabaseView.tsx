import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowUpRight,
  Briefcase,
  Building2,
  Calendar,
  Coins,
  Download,
  ExternalLink,
  Globe,
  Lock,
  Mail,
  Phone,
  Search,
  ShoppingBag,
  Sparkles,
  Store,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { collection, onSnapshot } from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { Booking, UserProfile } from '../../types';
import {
  calculateBandRevenueShare,
  normalizeBookingSourceLabel,
  resolveCustomerIdFromBooking,
} from '../../plugins/PluginContext';
import { isSimulatedBookingRecord } from '../../plugins/AccountingPlugin';
import {
  buildGuestWristbandSlots,
  StoredWristbandDoc,
} from './nfcHubHelpers';
import {
  formatAccountingPrice,
  getDefaultAccountingCurrency,
} from './Accounting/accountingTypes';
import { evaluateBandRecognition } from '../../lib/commissionEngine';
import { cn } from '../../lib/utils';

export type CustomerChannelType = 'website' | 'ota' | 'walkin' | 'agent';

export function classifyBookingChannel(booking: Partial<Booking>): CustomerChannelType {
  const norm = normalizeBookingSourceLabel(booking.bookingSource, booking.paymentMethod);
  const rawSource = String(booking.bookingSource || '').toLowerCase();
  const rawPay = String(booking.paymentMethod || '').toLowerCase();
  const hasExplicitAgent = Boolean(
    booking.agentId ||
      (booking.agentName && !/^ota\s*-/i.test(String(booking.agentName).trim())) ||
      norm.startsWith('Agent') ||
      norm.includes('Agent Referred') ||
      /agent/i.test(rawSource)
  );
  if (hasExplicitAgent) return 'agent';
  if (
    norm.startsWith('OTA') ||
    /viator|getyourguide|gyg|klook|airbnb|expedia|tripadvisor|ota/i.test(rawSource)
  ) {
    return 'ota';
  }
  if (
    booking.isWalkIn ||
    norm.includes('Walk-In') ||
    norm.includes('Offline') ||
    /pos|walkin|walk-in|counter/i.test(rawSource) ||
    /pos|counter|cash/i.test(rawPay)
  ) {
    return 'walkin';
  }
  return 'website';
}

interface CrmContactDoc {
  id: string;
  customerId?: string;
  name?: string;
  fullName?: string;
  email?: string;
  phone?: string;
  nationality?: string;
  country?: string;
  source?: string;
  lockedAgentId?: string;
  lockedAgentName?: string;
  agentId?: string;
  agentName?: string;
  notes?: string;
  tags?: string[];
}

export interface CustomerDirectoryRecord {
  key: string;
  customerId?: string;
  name: string;
  email: string;
  phone: string;
  nationality?: string;
  hasAccount: boolean;
  uid?: string;
  // Referral & Channel
  primaryChannel: CustomerChannelType;
  referredByAgentName?: string;
  referredByAgentId?: string;
  isReferralLocked: boolean;
  channelsUsed: CustomerChannelType[];
  // Purchase summary
  bookingsCount: number;
  totalPax: number;
  grossSpendIDR: number;
  confirmedRedeemedIDR: number;
  pendingRevenueIDR: number;
  totalCommissionIDR: number;
  pointsBalance: number;
  firstPurchaseDate: string;
  lastPurchaseDate: string;
  bookings: Booking[];
  notes?: string;
}

interface CustomerDatabaseViewProps {
  bookings: Booking[];
  users: UserProfile[];
  wristbands?: StoredWristbandDoc[];
  onOpenBooking?: (booking: Booking) => void;
  activeBookingsOnly?: boolean;
}

function normalizeEmail(email?: string | null): string {
  return (email || '').trim().toLowerCase();
}

function normalizePhone(phone?: string | null): string {
  return (phone || '').replace(/[^\d+]/g, '').trim();
}

function escapeCsvCell(value: unknown): string {
  let str = String(value ?? '').replace(/\r?\n/g, ' ');
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  return `"${str.replace(/"/g, '""')}"`;
}

const CHANNEL_BADGE: Record<
  CustomerChannelType,
  { label: string; className: string; icon: React.ComponentType<{ className?: string }> }
> = {
  agent: {
    label: 'Agent Referral',
    className: 'bg-blue-50 text-blue-700 border-blue-200',
    icon: UserCheck,
  },
  website: {
    label: 'Website',
    className: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    icon: Globe,
  },
  ota: {
    label: 'OTA Partner',
    className: 'bg-violet-50 text-violet-700 border-violet-200',
    icon: Building2,
  },
  walkin: {
    label: 'Walk-In / POS',
    className: 'bg-amber-50 text-amber-800 border-amber-200',
    icon: Store,
  },
};

export const CustomerDatabaseView: React.FC<CustomerDatabaseViewProps> = ({
  bookings,
  users,
  wristbands = [],
  onOpenBooking,
  activeBookingsOnly = false,
}) => {
  const [crmContacts, setCrmContacts] = useState<CrmContactDoc[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [channelFilter, setChannelFilter] = useState<'all' | CustomerChannelType>('all');
  const [repeatFilter, setRepeatFilter] = useState<'all' | 'repeat' | 'has_purchases'>('all');
  const [sortBy, setSortBy] = useState<'spend_desc' | 'bookings_desc' | 'recent' | 'name_asc'>(
    'spend_desc'
  );
  const [selectedCustomer, setSelectedCustomer] = useState<CustomerDirectoryRecord | null>(null);

  const currency = getDefaultAccountingCurrency();

  useEffect(() => {
    const unsub = onSnapshot(
      collection(db, 'crm_contacts'),
      (snap) => {
        setCrmContacts(
          snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<CrmContactDoc, 'id'>) }))
        );
      },
      (err) => {
        console.warn('[CustomerDatabase] crm_contacts listener error:', err);
      }
    );
    return () => unsub();
  }, []);

  const customers = useMemo<CustomerDirectoryRecord[]>(() => {
    const map = new Map<string, CustomerDirectoryRecord>();
    const customerIdToKey = new Map<string, string>();
    const emailToKey = new Map<string, string>();
    const phoneToKey = new Map<string, string>();

    const normalizeCustomerId = (cid?: string | null) => {
      const cleaned = String(cid || '').trim().toUpperCase();
      return cleaned && cleaned !== '—' && cleaned !== '-' ? cleaned : '';
    };

    const resolveKey = (
      customerId?: string | null,
      email?: string | null,
      phone?: string | null,
      fallbackId?: string,
      name?: string
    ): string => {
      const cleanCid = normalizeCustomerId(customerId);
      const cleanEmail = normalizeEmail(email);
      const cleanPhone = normalizePhone(phone);
      if (cleanCid && customerIdToKey.has(cleanCid)) return customerIdToKey.get(cleanCid)!;
      if (cleanEmail && emailToKey.has(cleanEmail)) return emailToKey.get(cleanEmail)!;
      if (cleanPhone && cleanPhone.length >= 7 && phoneToKey.has(cleanPhone)) {
        return phoneToKey.get(cleanPhone)!;
      }
      const key =
        (cleanCid ? `cid:${cleanCid}` : '') ||
        (cleanEmail ? `email:${cleanEmail}` : '') ||
        (cleanPhone && cleanPhone.length >= 7 ? `phone:${cleanPhone}` : '') ||
        (fallbackId ? `id:${fallbackId}` : `name:${(name || 'guest').trim().toLowerCase()}`);
      if (cleanCid) customerIdToKey.set(cleanCid, key);
      if (cleanEmail) emailToKey.set(cleanEmail, key);
      if (cleanPhone && cleanPhone.length >= 7) phoneToKey.set(cleanPhone, key);
      return key;
    };

    const ensureRecord = (params: {
      customerId?: string | null;
      email?: string | null;
      phone?: string | null;
      name?: string;
      fallbackId?: string;
      nationality?: string;
      uid?: string;
      hasAccount?: boolean;
      notes?: string;
    }): CustomerDirectoryRecord => {
      const cleanCid = normalizeCustomerId(params.customerId);
      const key = resolveKey(cleanCid, params.email, params.phone, params.fallbackId, params.name);
      if (cleanCid) customerIdToKey.set(cleanCid, key);
      const existing = map.get(key);
      if (existing) {
        if (!existing.customerId && cleanCid) {
          existing.customerId = cleanCid;
        }
        if ((!existing.name || existing.name === 'Guest' || existing.name === 'Walk-In Guest') && params.name) {
          existing.name = params.name.trim();
        }
        if (!existing.email && params.email) {
          existing.email = params.email.trim();
          emailToKey.set(normalizeEmail(params.email), key);
        }
        if (!existing.phone && params.phone) {
          existing.phone = params.phone.trim();
          const cp = normalizePhone(params.phone);
          if (cp.length >= 7) phoneToKey.set(cp, key);
        }
        if (!existing.nationality && params.nationality) existing.nationality = params.nationality;
        if (params.hasAccount) existing.hasAccount = true;
        if (params.uid && !existing.uid) existing.uid = params.uid;
        if (params.notes && !existing.notes) existing.notes = params.notes;
        return existing;
      }

      const fresh: CustomerDirectoryRecord = {
        key,
        customerId: cleanCid || undefined,
        name: (params.name || 'Guest').trim(),
        email: (params.email || '').trim(),
        phone: (params.phone || '').trim(),
        nationality: params.nationality,
        hasAccount: Boolean(params.hasAccount),
        uid: params.uid,
        primaryChannel: 'website',
        isReferralLocked: false,
        channelsUsed: [],
        bookingsCount: 0,
        totalPax: 0,
        grossSpendIDR: 0,
        confirmedRedeemedIDR: 0,
        pendingRevenueIDR: 0,
        totalCommissionIDR: 0,
        pointsBalance: 0,
        firstPurchaseDate: '',
        lastPurchaseDate: '',
        bookings: [],
        notes: params.notes,
      };
      map.set(key, fresh);
      return fresh;
    };

    if (!activeBookingsOnly) {
      // 1. Seed registered customer accounts from `users`
      for (const u of users) {
        if ((u.role || 'customer') !== 'customer') continue;
        ensureRecord({
          email: u.email,
          phone: (u as any).phone || (u as any).whatsapp,
          name: u.displayName || u.email?.split('@')[0] || 'Customer',
          fallbackId: u.uid,
          uid: u.uid,
          hasAccount: true,
        });
      }

      // 2. Merge CRM contacts (carries locked referring agent & nationality)
      for (const c of crmContacts) {
        const rec = ensureRecord({
          customerId: c.customerId,
          email: c.email,
          phone: c.phone,
          name: c.fullName || c.name || 'Guest',
          fallbackId: c.id,
          nationality: c.nationality || c.country,
          notes: c.notes,
        });
        const agentName = (c.lockedAgentName || c.agentName || '').trim();
        const agentId = (c.lockedAgentId || c.agentId || '').trim();
        if (agentName || agentId) {
          rec.referredByAgentName = agentName || rec.referredByAgentName;
          rec.referredByAgentId = agentId || rec.referredByAgentId;
          rec.isReferralLocked = Boolean(c.lockedAgentId || c.lockedAgentName || rec.isReferralLocked);
          rec.primaryChannel = 'agent';
        }
      }
    }

    // 3. Aggregate real bookings (when activeBookingsOnly, include only active bookings)
    const validBookings = bookings.filter((b) => {
      if (isSimulatedBookingRecord(b)) return false;
      if (activeBookingsOnly) {
        return b.status !== 'cancelled' && b.status !== 'completed' && b.status !== 'no_show';
      }
      return b.status !== 'cancelled';
    });

    for (const b of validBookings) {
      const rec = ensureRecord({
        customerId: resolveCustomerIdFromBooking(b),
        email: b.customerData?.email,
        phone: b.customerData?.phone,
        name: b.customerData?.fullName || 'Walk-In Guest',
        fallbackId: b.userId && b.userId !== 'anonymous' ? b.userId : b.id,
        nationality: (b.customerData as any)?.nationality || (b.customerData as any)?.country,
      });

      rec.bookings.push(b);
      rec.bookingsCount += 1;
      const pax = Math.max(
        1,
        Number(b.participants?.adults || 0) + Number(b.participants?.children || 0)
      );
      rec.totalPax += pax;

      const ch = classifyBookingChannel(b);
      if (!rec.channelsUsed.includes(ch)) {
        rec.channelsUsed.push(ch);
      }

      // Preserve agent referral attribution
      const bookingAgentName = (b.agentName || '').trim();
      const isRealAgentName =
        Boolean(bookingAgentName) && !/^ota\s*-/i.test(bookingAgentName);
      if (ch === 'agent' || b.agentId || isRealAgentName) {
        if (!rec.referredByAgentName && isRealAgentName) {
          rec.referredByAgentName = bookingAgentName;
        }
        if (!rec.referredByAgentId && b.agentId) {
          rec.referredByAgentId = b.agentId;
        }
        if (b.agentReferralLocked || b.agentId || isRealAgentName) {
          rec.isReferralLocked = true;
        }
        rec.primaryChannel = 'agent';
      } else if (!rec.referredByAgentName && rec.bookingsCount === 1) {
        rec.primaryChannel = ch;
      }

      // Compute band-level gross, confirmed redeemed, pending, and points
      const slots = buildGuestWristbandSlots(b, wristbands);
      for (const slot of slots) {
        const share = calculateBandRevenueShare(b, {
          bandBookingId: slot.bandBookingId,
          bandSuffix: slot.suffix,
          slotIndex: slot.slotIndex,
          slotLabel: slot.label,
          guestType: slot.guestType,
        });
        const recognition = evaluateBandRecognition(b, slot);
        rec.grossSpendIDR += share.bandGrossIDR;
        if (recognition.isRecognized) {
          rec.confirmedRedeemedIDR += share.bandNetIDR;
        } else {
          rec.pendingRevenueIDR += share.bandGrossIDR;
        }
        rec.totalCommissionIDR += share.bandCommIDR;
        rec.pointsBalance += Number(slot.pointsBalance || 0);
      }

      const bDate = (b.date || '').slice(0, 10);
      if (bDate) {
        if (!rec.firstPurchaseDate || bDate < rec.firstPurchaseDate) {
          rec.firstPurchaseDate = bDate;
        }
        if (!rec.lastPurchaseDate || bDate > rec.lastPurchaseDate) {
          rec.lastPurchaseDate = bDate;
        }
      }
    }

    // Sort each customer's bookings newest first
    const list = Array.from(map.values());
    for (const c of list) {
      c.bookings.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    }

    return list;
  }, [bookings, users, crmContacts, wristbands, activeBookingsOnly]);

  const summaryMetrics = useMemo(() => {
    let repeatCount = 0;
    let agentReferredCount = 0;
    let totalGross = 0;
    let totalConfirmed = 0;
    for (const c of customers) {
      if (c.bookingsCount >= 2) repeatCount++;
      if (c.primaryChannel === 'agent' || c.referredByAgentName) agentReferredCount++;
      totalGross += c.grossSpendIDR;
      totalConfirmed += c.confirmedRedeemedIDR;
    }
    return {
      totalCustomers: customers.length,
      repeatCount,
      agentReferredCount,
      totalGross,
      totalConfirmed,
    };
  }, [customers]);

  const filteredCustomers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = customers.filter((c) => {
      if (channelFilter !== 'all') {
        if (channelFilter === 'agent') {
          if (c.primaryChannel !== 'agent' && !c.referredByAgentName) return false;
        } else if (c.primaryChannel !== channelFilter && !c.channelsUsed.includes(channelFilter)) {
          return false;
        }
      }
      if (repeatFilter === 'repeat' && c.bookingsCount < 2) return false;
      if (repeatFilter === 'has_purchases' && c.bookingsCount < 1) return false;
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        c.email.toLowerCase().includes(q) ||
        c.phone.toLowerCase().includes(q) ||
        (c.referredByAgentName || '').toLowerCase().includes(q) ||
        c.bookings.some(
          (b) =>
            b.id.toLowerCase().includes(q) ||
            (b.tourTitle || '').toLowerCase().includes(q)
        )
      );
    });

    return [...list].sort((a, b) => {
      if (sortBy === 'spend_desc') return b.grossSpendIDR - a.grossSpendIDR;
      if (sortBy === 'bookings_desc') return b.bookingsCount - a.bookingsCount;
      if (sortBy === 'recent') return (b.lastPurchaseDate || '').localeCompare(a.lastPurchaseDate || '');
      return String(a.name || '').localeCompare(String(b.name || ''));
    });
  }, [customers, searchQuery, channelFilter, repeatFilter, sortBy]);

  const handleExportCsv = () => {
    const headers = [
      'Customer Name',
      'Email',
      'Phone',
      'Primary Channel',
      'Referred By Agent',
      'Referral Locked',
      'Total Bookings',
      'Total Pax',
      'Gross Spend (IDR)',
      'Confirmed Revenue (IDR)',
      'Pending Revenue (IDR)',
      'Active Band Points',
      'Last Purchase Date',
    ];
    const rows = filteredCustomers.map((c) => [
      c.name,
      c.email,
      c.phone,
      CHANNEL_BADGE[c.primaryChannel].label,
      c.referredByAgentName || '',
      c.isReferralLocked ? 'Yes' : 'No',
      c.bookingsCount,
      c.totalPax,
      Math.round(c.grossSpendIDR),
      Math.round(c.confirmedRedeemedIDR),
      Math.round(c.pendingRevenueIDR),
      c.pointsBalance,
      c.lastPurchaseDate,
    ]);
    const csv = [
      headers.map(escapeCsvCell).join(','),
      ...rows.map((r) => r.map(escapeCsvCell).join(',')),
    ].join('\n');

    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `caspla_customer_database_${new Date().toISOString().split('T')[0]}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-5 tabular-nums text-left">
      {/* Header */}
      <div className="bg-white rounded-2xl border border-[#EEF2F6] p-5 sm:p-6 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-[#F0FDFA] text-[#0F766E] text-[11px] font-semibold border border-[#99F6E4]">
              <Users className="h-3.5 w-3.5" />
              {activeBookingsOnly ? 'Active Bookings' : 'User Management'}
            </span>
            <span className="text-xs text-slate-400">
              {summaryMetrics.totalCustomers.toLocaleString()}{' '}
              {activeBookingsOnly ? 'guests with active booking' : 'unified guest profiles'}
            </span>
          </div>
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight mt-1.5">
            {activeBookingsOnly ? 'Guest List' : 'Customer Database'}
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
            {activeBookingsOnly
              ? 'Guests who currently have an active booking (pending, confirmed, or under review).'
              : 'Unified guest directory with lifetime purchase summaries, redeemed revenue, and locked agent referral attribution.'}
          </p>
        </div>

        <button
          type="button"
          onClick={handleExportCsv}
          disabled={filteredCustomers.length === 0}
          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50 shrink-0"
        >
          <Download className="h-3.5 w-3.5" />
          Export CSV ({filteredCustomers.length})
        </button>
      </div>

      {/* KPI Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white rounded-2xl border border-[#EEF2F6] p-4 sm:p-5 shadow-xs">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Total Customers
          </span>
          <div className="text-2xl font-bold text-slate-900 mt-1.5">
            {summaryMetrics.totalCustomers.toLocaleString()}
          </div>
          <p className="text-xs text-slate-500 mt-1">
            {summaryMetrics.repeatCount} repeat guest{summaryMetrics.repeatCount === 1 ? '' : 's'} (2+ trips)
          </p>
        </div>

        <div className="bg-white rounded-2xl border border-[#EEF2F6] p-4 sm:p-5 shadow-xs">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Agent Referred
          </span>
          <div className="text-2xl font-bold text-blue-700 mt-1.5">
            {summaryMetrics.agentReferredCount.toLocaleString()}
          </div>
          <p className="text-xs text-slate-500 mt-1">
            {summaryMetrics.totalCustomers > 0
              ? `${Math.round(
                  (summaryMetrics.agentReferredCount / summaryMetrics.totalCustomers) * 100
                )}% of customer base`
              : '0% of customer base'}
          </p>
        </div>

        <div className="bg-white rounded-2xl border border-[#EEF2F6] p-4 sm:p-5 shadow-xs">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Lifetime Gross Purchases
          </span>
          <div className="text-2xl font-bold text-[#0F766E] mt-1.5 truncate">
            {formatAccountingPrice(summaryMetrics.totalGross, currency)}
          </div>
          <p className="text-xs text-slate-500 mt-1">All active &amp; historical bookings</p>
        </div>

        <div className="bg-white rounded-2xl border border-[#EEF2F6] p-4 sm:p-5 shadow-xs">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Confirmed Net Revenue
          </span>
          <div className="text-2xl font-bold text-emerald-700 mt-1.5 truncate">
            {formatAccountingPrice(summaryMetrics.totalConfirmed, currency)}
          </div>
          <p className="text-xs text-slate-500 mt-1">Recognized from redeemed bands</p>
        </div>
      </div>

      {/* Filters & Search Toolbar */}
      <div className="bg-white rounded-2xl border border-[#EEF2F6] p-4 shadow-xs space-y-3">
        <div className="flex flex-col md:flex-row gap-3">
          <div className="relative flex-1">
            <Search className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search customer name, email, phone, referring agent, or booking ID..."
              className="w-full pl-10 pr-9 py-2.5 rounded-xl border border-slate-200 text-xs sm:text-sm focus:outline-none focus:border-slate-400"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={repeatFilter}
              onChange={(e) => setRepeatFilter(e.target.value as any)}
              className="px-3 py-2.5 rounded-xl border border-slate-200 bg-white text-xs font-medium text-slate-700 focus:outline-none cursor-pointer"
            >
              <option value="all">All Profiles</option>
              <option value="has_purchases">With Purchases</option>
              <option value="repeat">Repeat Customers (2+)</option>
            </select>

            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as any)}
              className="px-3 py-2.5 rounded-xl border border-slate-200 bg-white text-xs font-medium text-slate-700 focus:outline-none cursor-pointer"
            >
              <option value="spend_desc">Sort: Highest Spend</option>
              <option value="bookings_desc">Sort: Most Bookings</option>
              <option value="recent">Sort: Latest Purchase</option>
              <option value="name_asc">Sort: Name A–Z</option>
            </select>
          </div>
        </div>

        {/* Channel Filter Tabs */}
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          {[
            { id: 'all' as const, label: `All (${customers.length})` },
            {
              id: 'agent' as const,
              label: `Agent Referred (${customers.filter((c) => c.primaryChannel === 'agent' || c.referredByAgentName).length})`,
            },
            {
              id: 'website' as const,
              label: `Website (${customers.filter((c) => c.primaryChannel === 'website').length})`,
            },
            {
              id: 'ota' as const,
              label: `OTA (${customers.filter((c) => c.primaryChannel === 'ota').length})`,
            },
            {
              id: 'walkin' as const,
              label: `Walk-In (${customers.filter((c) => c.primaryChannel === 'walkin').length})`,
            },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setChannelFilter(tab.id)}
              className={cn(
                'px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer',
                channelFilter === tab.id
                  ? 'bg-[#F0FDFA] text-[#0F766E] border-[#99F6E4]'
                  : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Zero-Horizontal-Scroll Customer Database Table */}
      <div className="bg-white rounded-2xl border border-[#EEF2F6] shadow-xs overflow-hidden">
        {filteredCustomers.length === 0 ? (
          <div className="py-16 px-6 text-center space-y-2">
            <Users className="h-9 w-9 text-slate-300 mx-auto" />
            <p className="text-sm font-semibold text-slate-800">No customers match your filters</p>
            <p className="text-xs text-slate-500">
              Try clearing your search or switching the referral channel filter.
            </p>
          </div>
        ) : (
          <table className="w-full table-fixed border-collapse">
            <thead>
              <tr className="bg-[#FAFBFD] border-b border-[#EEF2F6] text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                <th className="py-3 px-4 text-left w-[32%] sm:w-[28%]">Customer</th>
                <th className="py-3 px-3 text-left w-[26%] sm:w-[22%]">Referral / Source</th>
                <th className="py-3 px-3 text-left hidden md:table-cell w-[20%]">
                  Purchase Summary
                </th>
                <th className="py-3 px-3 text-right w-[24%] sm:w-[18%]">Total Spend</th>
                <th className="py-3 px-4 text-right w-[18%] sm:w-[12%]">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EEF2F6]">
              {filteredCustomers.map((c) => {
                const badge = CHANNEL_BADGE[c.primaryChannel];
                const ChannelIcon = badge.icon;
                return (
                  <tr
                    key={c.key}
                    onClick={() => setSelectedCustomer(c)}
                    className="hover:bg-slate-50/80 transition-colors cursor-pointer"
                  >
                    <td className="py-3.5 px-4 align-middle">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="h-8 w-8 rounded-full bg-slate-100 border border-slate-200 text-slate-700 font-bold text-xs flex items-center justify-center shrink-0">
                          {c.name.slice(0, 2).toUpperCase()}
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="text-xs sm:text-sm font-semibold text-slate-900 truncate">
                              {c.name}
                            </span>
                            {c.bookingsCount >= 2 && (
                              <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200 text-[10px] font-bold shrink-0">
                                Repeat
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] text-slate-500 truncate mt-0.5">
                            {c.email || c.phone || 'No contact info'}
                          </p>
                        </div>
                      </div>
                    </td>

                    <td className="py-3.5 px-3 align-middle">
                      <div className="space-y-1 min-w-0">
                        <span
                          className={cn(
                            'inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-semibold max-w-full truncate',
                            badge.className
                          )}
                        >
                          <ChannelIcon className="h-3 w-3 shrink-0" />
                          <span className="truncate">
                            {c.referredByAgentName || badge.label}
                          </span>
                          {c.isReferralLocked && (
                            <Lock className="h-2.5 w-2.5 shrink-0 opacity-75" />
                          )}
                        </span>
                        {c.referredByAgentName && (
                          <div className="text-[10px] text-slate-400 truncate">
                            Locked Agent Referral
                          </div>
                        )}
                      </div>
                    </td>

                    <td className="py-3.5 px-3 align-middle hidden md:table-cell">
                      <div className="text-xs font-semibold text-slate-800">
                        {c.bookingsCount} {c.bookingsCount === 1 ? 'booking' : 'bookings'} ·{' '}
                        {c.totalPax} pax
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        {c.lastPurchaseDate ? `Last: ${c.lastPurchaseDate}` : 'Account only'}
                      </div>
                    </td>

                    <td className="py-3.5 px-3 align-middle text-right">
                      <div className="text-xs sm:text-sm font-bold text-slate-900 truncate">
                        {formatAccountingPrice(c.grossSpendIDR, currency)}
                      </div>
                      <div className="text-[11px] text-emerald-700 truncate mt-0.5">
                        {formatAccountingPrice(c.confirmedRedeemedIDR, currency)} conf.
                      </div>
                    </td>

                    <td className="py-3.5 px-4 align-middle text-right">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedCustomer(c);
                        }}
                        className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-900 hover:text-white hover:border-slate-900 text-slate-700 text-xs font-semibold transition-colors cursor-pointer"
                      >
                        Details
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* Customer Details Slide-Over Drawer */}
      {selectedCustomer && (
        <div
          className="fixed inset-0 z-[220] bg-slate-950/45 backdrop-blur-[2px] flex justify-end"
          onClick={() => setSelectedCustomer(null)}
        >
          <div
            className="w-full max-w-xl bg-white h-full shadow-2xl border-l border-slate-200 flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Drawer Header */}
            <div className="px-6 py-5 border-b border-slate-100 flex items-start justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="h-11 w-11 rounded-2xl bg-[#F0FDFA] border border-[#99F6E4] text-[#0F766E] font-bold text-sm flex items-center justify-center shrink-0">
                  {selectedCustomer.name.slice(0, 2).toUpperCase()}
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h2 className="text-lg font-bold text-slate-900 truncate">
                      {selectedCustomer.name}
                    </h2>
                    {selectedCustomer.bookingsCount >= 2 && (
                      <span className="px-2 py-0.5 rounded-md bg-amber-50 text-amber-700 border border-amber-200 text-[10px] font-bold shrink-0">
                        Repeat Guest
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500 mt-0.5">
                    {selectedCustomer.email && (
                      <span className="inline-flex items-center gap-1 truncate">
                        <Mail className="h-3 w-3" />
                        {selectedCustomer.email}
                      </span>
                    )}
                    {selectedCustomer.phone && (
                      <span className="inline-flex items-center gap-1">
                        <Phone className="h-3 w-3" />
                        {selectedCustomer.phone}
                      </span>
                    )}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedCustomer(null)}
                className="h-8 w-8 rounded-lg border border-slate-200 text-slate-500 hover:text-slate-900 flex items-center justify-center cursor-pointer shrink-0"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Drawer Body */}
            <div className="flex-1 overflow-y-auto p-6 space-y-5">
              {/* Referral Attribution Card */}
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Referral &amp; Channel Attribution
                  </span>
                  {selectedCustomer.isReferralLocked && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200 text-[10px] font-semibold">
                      <Lock className="h-3 w-3" />
                      Agent Referral Locked
                    </span>
                  )}
                </div>
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="text-sm font-bold text-slate-900">
                      {selectedCustomer.referredByAgentName
                        ? `Referred by ${selectedCustomer.referredByAgentName}`
                        : CHANNEL_BADGE[selectedCustomer.primaryChannel].label}
                    </p>
                    <p className="text-xs text-slate-500 mt-0.5">
                      {selectedCustomer.referredByAgentName
                        ? 'Extra on-location bookings automatically stay credited to this referring agent.'
                        : `Channels used: ${
                            selectedCustomer.channelsUsed
                              .map((ch) => CHANNEL_BADGE[ch].label)
                              .join(', ') || CHANNEL_BADGE[selectedCustomer.primaryChannel].label
                          }`}
                    </p>
                  </div>
                  {selectedCustomer.totalCommissionIDR > 0 && (
                    <div className="text-right shrink-0">
                      <span className="text-[10px] uppercase text-slate-400 block">
                        Agent Comm.
                      </span>
                      <span className="text-xs font-bold text-blue-700">
                        {formatAccountingPrice(selectedCustomer.totalCommissionIDR, currency)}
                      </span>
                    </div>
                  )}
                </div>
              </div>

              {/* Purchase Summary KPI Grid */}
              <div className="grid grid-cols-2 gap-3">
                <div className="rounded-xl border border-[#EEF2F6] bg-white p-3.5">
                  <span className="text-[11px] font-semibold text-slate-400 uppercase">
                    Gross Purchases
                  </span>
                  <div className="text-lg font-bold text-slate-900 mt-1">
                    {formatAccountingPrice(selectedCustomer.grossSpendIDR, currency)}
                  </div>
                  <span className="text-[11px] text-slate-500">
                    {selectedCustomer.bookingsCount} bookings · {selectedCustomer.totalPax} pax
                  </span>
                </div>

                <div className="rounded-xl border border-[#EEF2F6] bg-white p-3.5">
                  <span className="text-[11px] font-semibold text-slate-400 uppercase">
                    Confirmed Revenue
                  </span>
                  <div className="text-lg font-bold text-emerald-700 mt-1">
                    {formatAccountingPrice(selectedCustomer.confirmedRedeemedIDR, currency)}
                  </div>
                  <span className="text-[11px] text-amber-700">
                    Pending: {formatAccountingPrice(selectedCustomer.pendingRevenueIDR, currency)}
                  </span>
                </div>

                <div className="rounded-xl border border-[#EEF2F6] bg-white p-3.5">
                  <span className="text-[11px] font-semibold text-slate-400 uppercase">
                    Band Coins Balance
                  </span>
                  <div className="text-lg font-bold text-[#0F766E] mt-1 flex items-center gap-1.5">
                    <Coins className="h-4 w-4" />
                    {selectedCustomer.pointsBalance.toLocaleString()} pts
                  </div>
                  <span className="text-[11px] text-slate-500">Across active wristbands</span>
                </div>

                <div className="rounded-xl border border-[#EEF2F6] bg-white p-3.5">
                  <span className="text-[11px] font-semibold text-slate-400 uppercase">
                    Activity Window
                  </span>
                  <div className="text-sm font-bold text-slate-900 mt-1.5">
                    {selectedCustomer.lastPurchaseDate || '—'}
                  </div>
                  <span className="text-[11px] text-slate-500">
                    First: {selectedCustomer.firstPurchaseDate || '—'}
                  </span>
                </div>
              </div>

              {/* Purchase History List */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                    Purchase History ({selectedCustomer.bookings.length})
                  </h3>
                </div>

                {selectedCustomer.bookings.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-200 p-6 text-center text-xs text-slate-500">
                    No completed or active bookings recorded yet.
                  </div>
                ) : (
                  <div className="divide-y divide-[#EEF2F6] border border-[#EEF2F6] rounded-xl overflow-hidden">
                    {selectedCustomer.bookings.map((b) => {
                      const ch = classifyBookingChannel(b);
                      const pax =
                        Number(b.participants?.adults || 0) +
                        Number(b.participants?.children || 0);
                      return (
                        <div
                          key={b.id}
                          className="p-3.5 bg-white hover:bg-slate-50/70 flex items-center justify-between gap-3"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="text-xs font-bold text-slate-900 truncate">
                                {b.tourTitle || b.packageName || 'Tour Booking'}
                              </span>
                              <span className="font-mono text-[10px] text-slate-400 shrink-0">
                                #{b.id.slice(-6).toUpperCase()}
                              </span>
                            </div>
                            <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500 mt-0.5">
                              <span className="inline-flex items-center gap-1">
                                <Calendar className="h-3 w-3" />
                                {b.date || 'No date'}
                              </span>
                              <span>· {pax || 1} pax</span>
                              <span>· {b.agentName || CHANNEL_BADGE[ch].label}</span>
                            </div>
                          </div>

                          <div className="flex items-center gap-2.5 shrink-0">
                            <div className="text-right">
                              <div className="text-xs font-bold text-slate-900">
                                {formatAccountingPrice(Number(b.totalAmount || 0), currency)}
                              </div>
                              <span className="text-[10px] font-semibold capitalize text-slate-500">
                                {b.status}
                              </span>
                            </div>
                            {onOpenBooking && (
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedCustomer(null);
                                  onOpenBooking(b);
                                }}
                                className="h-7 w-7 rounded-lg border border-slate-200 hover:bg-slate-900 hover:text-white text-slate-600 flex items-center justify-center cursor-pointer transition-colors"
                                title="Open booking details"
                              >
                                <ExternalLink className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default CustomerDatabaseView;
