import React, { useState, useMemo } from 'react';
import * as Icons from 'lucide-react';
import {
  AccountingInvoice,
  AccountingCurrency,
  AccountingRevenueSummary,
  formatAccountingPrice,
} from './accountingTypes';

interface AccountingSalesProps {
  invoices: AccountingInvoice[];
  pendingInvoices?: AccountingInvoice[];
  revenueSummary?: AccountingRevenueSummary;
  currency: AccountingCurrency;
}

export default function AccountingSales({
  invoices,
  pendingInvoices = [],
  revenueSummary,
  currency,
}: AccountingSalesProps) {
  const [subview, setSubview] = useState<'invoices' | 'pending' | 'customers' | 'revenues'>('invoices');
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'paid' | 'open' | 'overdue'>('all');
  const [selectedInvoice, setSelectedInvoice] = useState<AccountingInvoice | null>(null);

  const activeBandRows = useMemo(
    () => (subview === 'pending' ? pendingInvoices : invoices),
    [subview, pendingInvoices, invoices]
  );

  const filteredInvoices = useMemo(() => {
    return activeBandRows.filter((inv) => {
      const q = searchTerm.toLowerCase();
      const matchesSearch =
        !q ||
        inv.invoiceNumber.toLowerCase().includes(q) ||
        (inv.bandCode || '').toLowerCase().includes(q) ||
        (inv.bandBookingId || '').toLowerCase().includes(q) ||
        (inv.slotLabel || '').toLowerCase().includes(q) ||
        (inv.customerId || '').toLowerCase().includes(q) ||
        inv.customerName.toLowerCase().includes(q) ||
        inv.customerEmail.toLowerCase().includes(q) ||
        inv.bookingSource.toLowerCase().includes(q);
      const matchesStatus = statusFilter === 'all' || inv.status === statusFilter;
      return matchesSearch && matchesStatus;
    });
  }, [activeBandRows, searchTerm, statusFilter]);

  // Aggregate customers by unified Customer ID (CUS-XXXXXX), normalized email, normalized phone, or name (Redeemed Bands)
  const customersList = useMemo(() => {
    const map = new Map<
      string,
      {
        customerId: string;
        name: string;
        email: string;
        phone: string;
        country: string;
        grossIDR: number;
        commissionIDR: number;
        netIDR: number;
        bandCount: number;
        lastDate: string;
      }
    >();
    const customerIdToKey = new Map<string, string>();
    const emailToKey = new Map<string, string>();
    const phoneToKey = new Map<string, string>();
    const nameToKey = new Map<string, string>();

    invoices.forEach((inv) => {
      const cleanCustomerId = String(inv.customerId || '').trim().toUpperCase();
      const validCustomerId =
        cleanCustomerId && cleanCustomerId !== '—' && cleanCustomerId !== '-' ? cleanCustomerId : '';
      const cleanEmail = String(inv.customerEmail || '').trim().toLowerCase();
      const validEmail = cleanEmail && cleanEmail !== '—' && cleanEmail.includes('@') ? cleanEmail : '';
      const cleanPhone = String(inv.phone || '').replace(/[^\d+]/g, '');
      const validPhone = cleanPhone.length >= 7 ? cleanPhone : '';
      const cleanName = String(inv.customerName || '').trim().toLowerCase();
      const isGenericWalkIn =
        !cleanName || cleanName === 'walk-in guest' || cleanName === 'guest' || cleanName === 'anonymous';

      let key =
        (validCustomerId && customerIdToKey.get(validCustomerId)) ||
        (validEmail && emailToKey.get(validEmail)) ||
        (validPhone && phoneToKey.get(validPhone)) ||
        (!isGenericWalkIn && nameToKey.get(cleanName)) ||
        '';

      if (!key) {
        key =
          (validCustomerId ? `cid:${validCustomerId}` : '') ||
          (validEmail ? `email:${validEmail}` : '') ||
          (validPhone ? `phone:${validPhone}` : '') ||
          (!isGenericWalkIn ? `name:${cleanName}` : `row:${inv.id}`);
      }

      if (validCustomerId) customerIdToKey.set(validCustomerId, key);
      if (validEmail) emailToKey.set(validEmail, key);
      if (validPhone) phoneToKey.set(validPhone, key);
      if (!isGenericWalkIn) nameToKey.set(cleanName, key);

      const existing = map.get(key) || {
        customerId: validCustomerId || '—',
        name: inv.customerName || 'Walk-In Guest',
        email: inv.customerEmail || '—',
        phone: inv.phone || '—',
        country: inv.country || '—',
        grossIDR: 0,
        commissionIDR: 0,
        netIDR: 0,
        bandCount: 0,
        lastDate: inv.date,
      };
      if (existing.customerId === '—' && validCustomerId) existing.customerId = validCustomerId;
      if ((existing.email === '—' || !existing.email) && validEmail) existing.email = inv.customerEmail;
      if ((existing.phone === '—' || !existing.phone) && validPhone) existing.phone = inv.phone || '—';
      if ((existing.country === '—' || !existing.country) && inv.country && inv.country !== '—') {
        existing.country = inv.country;
      }
      if (
        (existing.name === 'Walk-In Guest' || existing.name === 'Guest') &&
        inv.customerName &&
        inv.customerName !== 'Walk-In Guest'
      ) {
        existing.name = inv.customerName;
      }
      existing.grossIDR += inv.totalAmountIDR || 0;
      existing.commissionIDR += inv.commissionAmountIDR || 0;
      existing.netIDR += inv.netAmountIDR ?? inv.totalAmountIDR ?? 0;
      existing.bandCount += 1;
      if (inv.date > existing.lastDate) existing.lastDate = inv.date;
      map.set(key, existing);
    });
    return Array.from(map.values()).sort((a, b) => b.netIDR - a.netIDR);
  }, [invoices]);

  // Live redeemed band revenue breakdown by booking source / referring agent
  const revenueBySource = useMemo(() => {
    const map = new Map<string, { source: string; count: number; grossIDR: number; commIDR: number; netIDR: number }>();
    invoices.forEach((inv) => {
      const src = inv.bookingSource || 'Direct';
      const cur = map.get(src) || { source: src, count: 0, grossIDR: 0, commIDR: 0, netIDR: 0 };
      cur.count += 1;
      cur.grossIDR += inv.totalAmountIDR || 0;
      cur.commIDR += inv.commissionAmountIDR || 0;
      cur.netIDR += inv.netAmountIDR ?? inv.totalAmountIDR ?? 0;
      map.set(src, cur);
    });
    return Array.from(map.values()).sort((a, b) => b.netIDR - a.netIDR);
  }, [invoices]);

  const filteredCustomersList = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return customersList;
    return customersList.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.customerId.toLowerCase().includes(q) ||
        c.email.toLowerCase().includes(q) ||
        c.phone.toLowerCase().includes(q) ||
        c.country.toLowerCase().includes(q)
    );
  }, [customersList, searchTerm]);

  const filteredRevenueBySource = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return revenueBySource;
    return revenueBySource.filter((r) => r.source.toLowerCase().includes(q));
  }, [revenueBySource, searchTerm]);

  const totals = useMemo(() => {
    return filteredInvoices.reduce(
      (acc, inv) => {
        acc.gross += inv.totalAmountIDR || 0;
        acc.comm += inv.commissionAmountIDR || 0;
        acc.net += inv.netAmountIDR ?? inv.totalAmountIDR ?? 0;
        return acc;
      },
      { gross: 0, comm: 0, net: 0 }
    );
  }, [filteredInvoices]);

  const isPendingView = subview === 'pending';

  return (
    <div className="space-y-4">
      {/* Compact Revenue Status Strip */}
      {revenueSummary && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="bg-white border border-slate-200 rounded-xl px-4 py-3 flex items-center justify-between gap-2">
            <div>
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                Total Sales (Pipeline)
              </div>
              <div className="text-base font-bold text-slate-900 tabular-nums mt-0.5">
                {formatAccountingPrice(revenueSummary.totalSalesGrossIDR, currency)}
              </div>
              <div className="text-[11px] text-slate-500 tabular-nums">
                {revenueSummary.totalBookingsCount} bookings · {revenueSummary.totalBandsCount} bands
              </div>
            </div>
            <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-amber-50 text-amber-800 border border-amber-200 shrink-0">
              Pending Rev
            </span>
          </div>

          <div className="bg-white border border-amber-200 rounded-xl px-4 py-3 flex items-center justify-between gap-2">
            <div>
              <div className="text-[10px] font-bold uppercase tracking-wider text-amber-700">
                Pending Revenue &amp; Comm (Unredeemed / &lt;1d No-Show)
              </div>
              <div className="text-base font-bold text-amber-800 tabular-nums mt-0.5">
                {formatAccountingPrice(revenueSummary.pendingRevenueGrossIDR, currency)}
              </div>
              <div className="text-[11px] text-slate-500 tabular-nums">
                {revenueSummary.pendingBandsCount} pending bands
                {revenueSummary.noShowPendingBandsCount
                  ? ` (${revenueSummary.noShowPendingBandsCount} no-show waiting +1d)`
                  : ''}{' '}
                · Pending Comm:{' '}
                {formatAccountingPrice(revenueSummary.pendingCommissionIDR || 0, currency)}
              </div>
            </div>
            <Icons.Clock className="h-4 w-4 text-amber-600 shrink-0" />
          </div>

          <div className="bg-white border border-emerald-200 rounded-xl px-4 py-3 flex items-center justify-between gap-2">
            <div>
              <div className="text-[10px] font-bold uppercase tracking-wider text-emerald-700">
                Net Revenue (Redeemed &amp; No-Show +1d)
              </div>
              <div className="text-base font-bold text-emerald-700 tabular-nums mt-0.5">
                {formatAccountingPrice(revenueSummary.redeemedNetRevenueIDR, currency)}
              </div>
              <div className="text-[11px] text-slate-500 tabular-nums">
                {revenueSummary.redeemedBandsCount} recognized bands
                {revenueSummary.noShowRecognizedBandsCount
                  ? ` (${revenueSummary.noShowRecognizedBandsCount} no-show +1d)`
                  : ''}{' '}
                · net of earned commission
              </div>
            </div>
            <Icons.CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
          </div>
        </div>
      )}

      {/* Compact Sub-View Bar & Filters */}
      <div className="bg-white border border-slate-200 rounded-xl p-3 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 overflow-x-auto">
          {[
            {
              id: 'invoices',
              label: `Recognized Revenue (${invoices.length})`,
              icon: Icons.CheckCircle2,
            },
            { id: 'pending', label: `Pending Revenue (${pendingInvoices.length})`, icon: Icons.Clock },
            { id: 'customers', label: `Customers (${customersList.length})`, icon: Icons.Users },
            { id: 'revenues', label: 'Channel & Agent Revenue', icon: Icons.BarChart3 },
          ].map((tab) => {
            const Icon = tab.icon;
            const active = subview === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => setSubview(tab.id as any)}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  active
                    ? 'bg-primary text-white'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-full sm:w-64">
            <Icons.Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400" />
            <input
              type="text"
              placeholder={
                subview === 'customers'
                  ? 'Search customer name, CUS-ID, email, phone...'
                  : subview === 'revenues'
                  ? 'Search booking channel or agent...'
                  : 'Search band code, guest, CUS-ID, agent...'
              }
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-8 pr-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs outline-none focus:border-primary"
            />
          </div>

          {(subview === 'invoices' || subview === 'pending') && (
            <div className="flex items-center gap-1">
              {(['all', 'paid', 'open'] as const).map((st) => (
                <button
                  key={st}
                  onClick={() => setStatusFilter(st)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-semibold capitalize transition-colors cursor-pointer ${
                    statusFilter === st
                      ? 'bg-primary text-white'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  {st}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Subview 1 & 2: Per-Band Recognized Revenue & Pending Revenue Table */}
      {(subview === 'invoices' || subview === 'pending') && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-4 py-2.5 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-slate-600">
              {isPendingView
                ? 'Unredeemed guest wristbands & same-day no-shows are held in Pending Revenue & Pending Commission until redeemed or +1 day after no-show.'
                : 'Recognized per-band revenue & commission — posted when a band is Redeemed OR 1 full day after a No-Show.'}
            </span>
            <span className="text-[11px] font-mono font-bold text-slate-500 tabular-nums shrink-0">
              {filteredInvoices.length} {filteredInvoices.length === 1 ? 'band' : 'bands'}
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold uppercase tracking-wider text-[10px]">
                  <th className="py-2.5 px-3">Band / Invoice</th>
                  <th className="py-2.5 px-3">Guest Details</th>
                  <th className="py-2.5 px-3">Booked Products</th>
                  <th className="py-2.5 px-3">Agent / Source</th>
                  <th className="py-2.5 px-3">Date</th>
                  <th className="py-2.5 px-3 text-right">Band Value</th>
                  <th className="py-2.5 px-3 text-right">Agent Commission</th>
                  <th className="py-2.5 px-3 text-right">
                    {isPendingView ? 'Pending Net' : 'Net Revenue'}
                  </th>
                  <th className="py-2.5 px-3 text-center">Revenue Status</th>
                  <th className="py-2.5 px-3 text-center">View</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredInvoices.map((inv) => {
                  const hasComm = (inv.commissionAmountIDR || 0) > 0;
                  const netIDR = inv.netAmountIDR ?? inv.totalAmountIDR;
                  const isPending =
                    inv.revenueStatus === 'pending_revenue' ||
                    inv.revenueStatus === 'no_show_pending' ||
                    isPendingView;
                  const isNoShowRecognized = inv.revenueStatus === 'no_show_recognized';
                  const isNoShowPending = inv.revenueStatus === 'no_show_pending';
                  return (
                    <tr key={inv.id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="py-2.5 px-3">
                        <span className="font-mono font-bold text-slate-900 block">
                          {inv.bandCode || inv.invoiceNumber}
                        </span>
                        <div className="flex flex-wrap items-center gap-1 mt-0.5">
                          {inv.slotLabel && (
                            <span className="text-[10px] font-semibold text-slate-600 bg-slate-100 px-1.5 py-0.5 rounded">
                              {inv.slotLabel}
                            </span>
                          )}
                          {inv.customerId && (
                            <span className="font-mono text-[10px] font-semibold text-blue-700 bg-blue-50 px-1.5 py-0.5 rounded">
                              {inv.customerId}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-2.5 px-3">
                        <span className="font-semibold text-slate-900 block">{inv.customerName}</span>
                        <span className="text-[11px] text-slate-400 block truncate max-w-[160px]">
                          {inv.customerEmail || inv.phone || inv.country || '—'}
                        </span>
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="space-y-0.5 max-w-[220px]">
                          {inv.items.slice(0, 2).map((it, idx) => (
                            <div key={idx} className="text-[11px] text-slate-700 truncate">
                              <span className="font-mono font-bold text-slate-500">{it.quantity}x</span> {it.description}
                            </div>
                          ))}
                          {inv.items.length > 2 && (
                            <span className="text-[10px] font-semibold text-emerald-700">
                              +{inv.items.length - 2} more bundled items
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-2.5 px-3">
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-bold inline-block ${
                            inv.agentName
                              ? 'bg-amber-50 text-amber-800 border border-amber-200'
                              : inv.isWalkIn
                              ? 'bg-purple-50 text-purple-800 border border-purple-200'
                              : 'bg-slate-100 text-slate-700'
                          }`}
                        >
                          {inv.bookingSource}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 font-mono text-[11px] text-slate-600 tabular-nums whitespace-nowrap">
                        {inv.date}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                        <span className="font-semibold text-slate-900 block">
                          {formatAccountingPrice(inv.totalAmountIDR, currency)}
                        </span>
                        {inv.bookingTotalIDR && inv.totalBandsCount && inv.totalBandsCount > 1 && (
                          <span className="text-[10px] text-slate-400 block">
                            1/{inv.totalBandsCount} of {formatAccountingPrice(inv.bookingTotalIDR, currency)}
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                        {hasComm ? (
                          <div>
                            <span className="font-bold text-amber-700 block">
                              -{formatAccountingPrice(inv.commissionAmountIDR || 0, currency)}
                            </span>
                            <span className="text-[10px] text-amber-600 font-semibold">
                              ({inv.commissionPercent || 0}% · {isPending ? 'Pending' : 'Earned'})
                            </span>
                          </div>
                        ) : (
                          <span className="text-slate-400 text-[11px]">0%</span>
                        )}
                      </td>
                      <td
                        className={`py-2.5 px-3 text-right font-mono font-bold tabular-nums whitespace-nowrap ${
                          isPending ? 'text-amber-700' : 'text-emerald-700'
                        }`}
                      >
                        {formatAccountingPrice(netIDR, currency)}
                      </td>
                      <td className="py-2.5 px-3 text-center whitespace-nowrap">
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                            isNoShowRecognized
                              ? 'bg-blue-50 text-blue-800 border border-blue-200'
                              : isNoShowPending
                              ? 'bg-amber-50 text-amber-800 border border-amber-300'
                              : isPending
                              ? 'bg-amber-50 text-amber-800 border border-amber-200'
                              : 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                          }`}
                        >
                          {inv.recognitionLabel ||
                            (isNoShowRecognized
                              ? 'No-Show (+1d)'
                              : isNoShowPending
                              ? `No-Show (+1d: ${inv.unlockDate || ''})`
                              : isPending
                              ? 'Pending Revenue'
                              : 'Redeemed')}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-center">
                        <button
                          onClick={() => setSelectedInvoice(inv)}
                          className="p-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 transition-colors cursor-pointer"
                          title="Inspect / Print Band Settlement"
                        >
                          <Icons.Eye className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
                {filteredInvoices.length === 0 && (
                  <tr>
                    <td colSpan={10} className="py-8 text-center text-slate-400 text-xs">
                      {isPendingView
                        ? 'No unredeemed bands currently pending revenue.'
                        : 'No redeemed band revenue recorded yet.'}
                    </td>
                  </tr>
                )}
              </tbody>
              {filteredInvoices.length > 0 && (
                <tfoot>
                  <tr className="bg-slate-50 border-t border-slate-200 font-mono text-xs font-bold">
                    <td colSpan={5} className="py-2.5 px-3 text-right text-slate-600 uppercase text-[10px]">
                      Filtered Totals ({filteredInvoices.length} {filteredInvoices.length === 1 ? 'band' : 'bands'}):
                    </td>
                    <td className="py-2.5 px-3 text-right text-slate-900 tabular-nums">
                      {formatAccountingPrice(totals.gross, currency)}
                    </td>
                    <td className="py-2.5 px-3 text-right text-amber-700 tabular-nums">
                      -{formatAccountingPrice(totals.comm, currency)}
                    </td>
                    <td
                      className={`py-2.5 px-3 text-right tabular-nums ${
                        isPendingView ? 'text-amber-700' : 'text-emerald-700'
                      }`}
                    >
                      {formatAccountingPrice(totals.net, currency)}
                    </td>
                    <td colSpan={2} />
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </div>
      )}

      {/* Subview 3: Customers by Unified CUS-ID (Redeemed Bands) */}
      {subview === 'customers' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-4 py-2.5 border-b border-slate-200 bg-slate-50/70">
            <span className="text-[11px] font-semibold text-slate-600">
              Customer revenue totals reflect redeemed wristbands only.
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold uppercase tracking-wider text-[10px]">
                  <th className="py-2.5 px-4">Customer ID</th>
                  <th className="py-2.5 px-3">Customer Name</th>
                  <th className="py-2.5 px-3">Email & Phone</th>
                  <th className="py-2.5 px-3">Country</th>
                  <th className="py-2.5 px-3 text-center">Redeemed Bands</th>
                  <th className="py-2.5 px-3 text-right">Band Gross</th>
                  <th className="py-2.5 px-3 text-right">Agent Comm</th>
                  <th className="py-2.5 px-4 text-right">Net Revenue</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredCustomersList.map((cust) => (
                  <tr key={cust.customerId + cust.name} className="hover:bg-slate-50/80">
                    <td className="py-2.5 px-4 font-mono font-bold text-blue-700">{cust.customerId}</td>
                    <td className="py-2.5 px-3 font-semibold text-slate-900">{cust.name}</td>
                    <td className="py-2.5 px-3 font-mono text-[11px] text-slate-500">
                      <div>{cust.email}</div>
                      {cust.phone !== '—' && <div className="text-[10px]">{cust.phone}</div>}
                    </td>
                    <td className="py-2.5 px-3 text-slate-600">{cust.country}</td>
                    <td className="py-2.5 px-3 text-center font-mono font-bold text-slate-800">{cust.bandCount}</td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums font-medium text-slate-900">
                      {formatAccountingPrice(cust.grossIDR, currency)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-amber-700">
                      {cust.commissionIDR > 0 ? `-${formatAccountingPrice(cust.commissionIDR, currency)}` : '—'}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums font-bold text-emerald-700">
                      {formatAccountingPrice(cust.netIDR, currency)}
                    </td>
                  </tr>
                ))}
                {filteredCustomersList.length === 0 && (
                  <tr>
                    <td colSpan={8} className="py-8 text-center text-slate-400 text-xs">
                      No matching redeemed customer records found.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Subview 4: Live Redeemed Revenue by Source & Agent */}
      {subview === 'revenues' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
              Redeemed Band Revenue &amp; Net Settlement by Booking Channel / Referring Agent
            </h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold uppercase tracking-wider text-[10px]">
                  <th className="py-2.5 px-4">Booking Source / Referring Agent</th>
                  <th className="py-2.5 px-3 text-right">Redeemed Bands</th>
                  <th className="py-2.5 px-3 text-right">Redeemed Band Value</th>
                  <th className="py-2.5 px-3 text-right">Commission Deducted</th>
                  <th className="py-2.5 px-4 text-right">Net Retained Revenue</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredRevenueBySource.map((row) => (
                  <tr key={row.source} className="hover:bg-slate-50/80">
                    <td className="py-2.5 px-4 font-semibold text-slate-900">{row.source}</td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-600">{row.count}</td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-900">
                      {formatAccountingPrice(row.grossIDR, currency)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-amber-700">
                      {row.commIDR > 0 ? `-${formatAccountingPrice(row.commIDR, currency)}` : '—'}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums font-bold text-emerald-700">
                      {formatAccountingPrice(row.netIDR, currency)}
                    </td>
                  </tr>
                ))}
                {filteredRevenueBySource.length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-slate-400 text-xs">
                      No matching channel or agent revenue records found.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* In-App Printable Band Settlement Modal */}
      {selectedInvoice && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
          <div className="bg-white rounded-2xl max-w-xl w-full p-6 shadow-2xl border border-slate-200 space-y-4">
            <div className="flex items-start justify-between border-b border-slate-200 pb-3">
              <div>
                <span
                  className={`text-[10px] font-bold uppercase tracking-widest ${
                    selectedInvoice.revenueStatus === 'pending_revenue'
                      ? 'text-amber-700'
                      : 'text-emerald-700'
                  }`}
                >
                  {selectedInvoice.revenueStatus === 'pending_revenue'
                    ? 'Pending Revenue Band Statement'
                    : 'Redeemed Band Revenue Statement'}
                </span>
                <h3 className="text-lg font-bold text-slate-900 font-mono">
                  {selectedInvoice.bandCode || `#${selectedInvoice.invoiceNumber}`}
                </h3>
                {selectedInvoice.slotLabel && (
                  <p className="text-xs text-slate-500 mt-0.5">
                    {selectedInvoice.slotLabel} · Invoice #{selectedInvoice.invoiceNumber}
                  </p>
                )}
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => window.print()}
                  className="flex items-center gap-1.5 px-3 py-1.5 bg-primary hover:bg-primary-hover text-white rounded-lg text-xs font-semibold cursor-pointer transition-colors"
                >
                  <Icons.Printer className="h-3.5 w-3.5" />
                  <span>Print</span>
                </button>
                <button
                  onClick={() => setSelectedInvoice(null)}
                  className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer"
                >
                  <Icons.X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs bg-slate-50 p-3.5 rounded-xl border border-slate-200">
              <div className="space-y-1">
                <div className="text-[10px] font-bold uppercase text-slate-400">Customer</div>
                <div className="font-bold text-slate-900">{selectedInvoice.customerName}</div>
                <div className="font-mono text-[11px] text-blue-700">{selectedInvoice.customerId}</div>
                <div className="text-slate-500">{selectedInvoice.customerEmail || selectedInvoice.phone || '—'}</div>
              </div>
              <div className="space-y-1 text-right">
                <div className="text-[10px] font-bold uppercase text-slate-400">Attribution &amp; Status</div>
                <div className="font-bold text-slate-900">{selectedInvoice.bookingSource}</div>
                <div className="font-mono text-[11px] text-slate-600">Date: {selectedInvoice.date}</div>
                <div
                  className={`font-mono text-[11px] uppercase font-bold ${
                    selectedInvoice.revenueStatus === 'pending_revenue'
                      ? 'text-amber-700'
                      : 'text-emerald-700'
                  }`}
                >
                  {selectedInvoice.revenueStatus === 'pending_revenue' ? 'Pending Revenue' : 'Redeemed Band'}
                </div>
              </div>
            </div>

            <div className="border border-slate-200 rounded-xl overflow-hidden">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[10px] font-bold uppercase text-slate-500">
                    <th className="py-2 px-3">Booked Item (Band Share)</th>
                    <th className="py-2 px-2 text-center">Qty</th>
                    <th className="py-2 px-3 text-right">Unit Price</th>
                    <th className="py-2 px-3 text-right">Subtotal</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {selectedInvoice.items.map((it, idx) => (
                    <tr key={idx}>
                      <td className="py-2 px-3 font-medium text-slate-800">{it.description}</td>
                      <td className="py-2 px-2 text-center font-mono tabular-nums">{it.quantity}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums">
                        {formatAccountingPrice(it.unitPriceIDR, currency)}
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold">
                        {formatAccountingPrice(it.totalPriceIDR, currency)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="space-y-1.5 text-xs pt-2 border-t border-slate-200 font-mono tabular-nums">
              {selectedInvoice.bookingTotalIDR && selectedInvoice.totalBandsCount && selectedInvoice.totalBandsCount > 1 && (
                <div className="flex justify-between text-slate-500">
                  <span>Full Booking Total ({selectedInvoice.totalBandsCount} bands)</span>
                  <span>{formatAccountingPrice(selectedInvoice.bookingTotalIDR, currency)}</span>
                </div>
              )}
              <div className="flex justify-between text-slate-600">
                <span>Band Subtotal (Excl. Tax)</span>
                <span>{formatAccountingPrice(selectedInvoice.subtotalIDR, currency)}</span>
              </div>
              <div className="flex justify-between text-slate-600">
                <span>Included PPN Tax (11%)</span>
                <span>{formatAccountingPrice(selectedInvoice.taxAmountIDR, currency)}</span>
              </div>
              <div className="flex justify-between font-bold text-slate-900 pt-1 border-t border-slate-100">
                <span>Band Value (Gross)</span>
                <span>{formatAccountingPrice(selectedInvoice.totalAmountIDR, currency)}</span>
              </div>
              {(selectedInvoice.commissionAmountIDR || 0) > 0 && (
                <div className="flex justify-between font-bold text-amber-700">
                  <span>
                    Band Agent Commission ({selectedInvoice.agentName || 'Agent'} • {selectedInvoice.commissionPercent || 0}%)
                  </span>
                  <span>-{formatAccountingPrice(selectedInvoice.commissionAmountIDR || 0, currency)}</span>
                </div>
              )}
              <div
                className={`flex justify-between font-bold text-sm px-3 py-2 rounded-lg border ${
                  selectedInvoice.revenueStatus === 'pending_revenue'
                    ? 'text-amber-800 bg-amber-50 border-amber-200'
                    : 'text-emerald-800 bg-emerald-50 border-emerald-200'
                }`}
              >
                <span>
                  {selectedInvoice.revenueStatus === 'pending_revenue'
                    ? 'Pending Net Band Value'
                    : 'Recognized Net Band Revenue'}
                </span>
                <span>
                  {formatAccountingPrice(
                    selectedInvoice.netAmountIDR ?? selectedInvoice.totalAmountIDR,
                    currency
                  )}
                </span>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
