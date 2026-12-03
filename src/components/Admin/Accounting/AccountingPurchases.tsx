import React, { useState, useMemo } from 'react';
import * as Icons from 'lucide-react';
import {
  AccountingBill,
  AccountingCurrency,
  formatAccountingPrice,
} from './accountingTypes';
import { AgentProfile } from '../../../types';
import EntitySearchCombobox, { EntitySearchOption } from '../EntitySearchCombobox';
import { useEntityDirectory } from '../../../lib/useEntityDirectory';

interface AccountingPurchasesProps {
  bills: AccountingBill[];
  agents: AgentProfile[];
  currency: AccountingCurrency;
  onAddBill: (bill: Omit<AccountingBill, 'id' | 'paidAmountIDR'>) => Promise<void>;
  onPayBill: (bill: AccountingBill) => Promise<void>;
}

export default function AccountingPurchases({
  bills,
  agents,
  currency,
  onAddBill,
  onPayBill,
}: AccountingPurchasesProps) {
  const [subview, setSubview] = useState<'bills' | 'vendors'>('bills');
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'open' | 'paid'>('all');
  const [showAddModal, setShowAddModal] = useState(false);
  const [payingBillId, setPayingBillId] = useState<string | null>(null);

  // Form states for new bill
  const [vendorName, setVendorName] = useState('');
  const [selectedPayeeId, setSelectedPayeeId] = useState('');
  const [selectedAgentId, setSelectedAgentId] = useState<string | undefined>(undefined);
  const [vendorCategory, setVendorCategory] = useState<AccountingBill['vendorCategory']>('Supplier & Operator');
  const [amount, setAmount] = useState<string>('');
  const [description, setDescription] = useState('');

  const { supplierOptions, agentOptions, guideOptions } = useEntityDirectory({
    suppliers: true,
    agents: true,
    guides: true,
    enabled: showAddModal,
  });

  const payeeLookupOptions = useMemo<EntitySearchOption[]>(() => {
    const merged: EntitySearchOption[] = [];
    const seen = new Set<string>();
    const pushUnique = (opt: EntitySearchOption) => {
      const k = `${opt.category || ''}::${opt.label.trim().toLowerCase()}`;
      if (seen.has(k)) return;
      seen.add(k);
      merged.push(opt);
    };
    supplierOptions.forEach((o) =>
      pushUnique({ ...o, id: `sup:${o.id}`, data: { ...o.data, entityType: 'supplier' } })
    );
    agentOptions.forEach((o) =>
      pushUnique({ ...o, id: `agt:${o.id}`, data: { ...o.data, entityType: 'agent' } })
    );
    guideOptions.forEach((o) =>
      pushUnique({ ...o, id: `gd:${o.id}`, data: { ...o.data, entityType: 'guide' } })
    );
    return merged;
  }, [supplierOptions, agentOptions, guideOptions]);

  const filteredBills = useMemo(() => {
    return bills.filter((b) => {
      const q = searchTerm.toLowerCase();
      const matchesSearch =
        (b.billNumber || '').toLowerCase().includes(q) ||
        (b.vendorName || '').toLowerCase().includes(q) ||
        (b.description || '').toLowerCase().includes(q) ||
        (b.bookingId || '').toLowerCase().includes(q);
      const matchesStatus = statusFilter === 'all' || b.status === statusFilter;
      return matchesSearch && matchesStatus;
    });
  }, [bills, searchTerm, statusFilter]);

  // Live Agents & Vendors Summary derived from real agents collection + bills
  const vendorsAndAgentsSummary = useMemo(() => {
    const map = new Map<
      string,
      {
        id: string;
        name: string;
        type: 'Referring Agent' | 'Vendor / Supplier';
        category: string;
        defaultRatePercent?: number;
        contact: string;
        billsCount: number;
        totalBilledIDR: number;
        paidIDR: number;
        openBalanceIDR: number;
      }
    >();

    // First register all saved agents from Firestore `agents` collection
    agents.forEach((ag) => {
      const key = ag.name.trim().toLowerCase();
      map.set(key, {
        id: ag.id,
        name: ag.name,
        type: 'Referring Agent',
        category: ag.agencyName || 'Partner Travel Agent',
        defaultRatePercent: ag.commissionRate ?? 0,
        contact: ag.phone || ag.email || '—',
        billsCount: 0,
        totalBilledIDR: 0,
        paidIDR: 0,
        openBalanceIDR: 0,
      });
    });

    // Aggregate all bills (Agent Commissions + Vendor Bills)
    bills.forEach((b) => {
      const key = (b.vendorName || 'Vendor').trim().toLowerCase();
      const isAgent = b.vendorCategory === 'Agent Commission' || Boolean(b.agentId);
      const existing = map.get(key) || {
        id: b.agentId || b.id,
        name: b.vendorName || 'Vendor',
        type: isAgent ? 'Referring Agent' : 'Vendor / Supplier',
        category: b.vendorCategory || 'Supplier & Operator',
        defaultRatePercent: b.commissionPercent,
        contact: '—',
        billsCount: 0,
        totalBilledIDR: 0,
        paidIDR: 0,
        openBalanceIDR: 0,
      };

      const amt = Number(b.amountIDR || 0);
      const paid = b.status === 'paid' ? amt : Number(b.paidAmountIDR || 0);
      existing.billsCount += 1;
      existing.totalBilledIDR += amt;
      existing.paidIDR += paid;
      existing.openBalanceIDR += Math.max(0, amt - paid);
      if (b.commissionPercent && !existing.defaultRatePercent) {
        existing.defaultRatePercent = b.commissionPercent;
      }
      map.set(key, existing);
    });

    return Array.from(map.values()).sort((a, b) => b.totalBilledIDR - a.totalBilledIDR);
  }, [agents, bills]);

  const filteredVendorsAndAgents = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return vendorsAndAgentsSummary;
    return vendorsAndAgentsSummary.filter(
      (v) =>
        v.name.toLowerCase().includes(q) ||
        v.category.toLowerCase().includes(q) ||
        v.type.toLowerCase().includes(q) ||
        v.contact.toLowerCase().includes(q)
    );
  }, [vendorsAndAgentsSummary, searchTerm]);

  const handleCreateBill = async (e: React.FormEvent) => {
    e.preventDefault();
    const numericAmount = Number(amount);
    if (!vendorName.trim() || !numericAmount || numericAmount <= 0) return;

    try {
      const now = new Date();
      const dueDate = new Date();
      dueDate.setDate(now.getDate() + 14);

      await onAddBill({
        billNumber: `BILL-${Date.now().toString().slice(-6)}`,
        vendorName: vendorName.trim(),
        vendorCategory,
        date: now.toISOString().split('T')[0],
        dueDate: dueDate.toISOString().split('T')[0],
        status: 'open',
        description: description.trim() || `${vendorCategory} — ${vendorName.trim()}`,
        amountIDR: numericAmount,
        ...(selectedAgentId ? { agentId: selectedAgentId } : {}),
      });

      setShowAddModal(false);
      setVendorName('');
      setSelectedPayeeId('');
      setSelectedAgentId(undefined);
      setAmount('');
      setDescription('');
    } catch (err) {
      console.error(err);
    }
  };

  const handleSettleBill = async (bill: AccountingBill) => {
    setPayingBillId(bill.id);
    try {
      await onPayBill(bill);
    } finally {
      setPayingBillId(null);
    }
  };

  return (
    <div className="space-y-4">
      {/* Compact Sub-View Bar & Controls */}
      <div className="bg-white border border-slate-200 rounded-xl p-3 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 overflow-x-auto">
          <button
            onClick={() => setSubview('bills')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
              subview === 'bills'
                ? 'bg-primary text-white'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            <Icons.Receipt className="h-3.5 w-3.5" />
            <span>Commission &amp; Vendor Bills ({bills.length})</span>
          </button>

          <button
            onClick={() => setSubview('vendors')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
              subview === 'vendors'
                ? 'bg-primary text-white'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            <Icons.Users className="h-3.5 w-3.5" />
            <span>Agents &amp; Suppliers ({vendorsAndAgentsSummary.length})</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-full sm:w-60">
            <Icons.Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400" />
            <input
              type="text"
              placeholder={
                subview === 'vendors'
                  ? 'Search existing agent, supplier, contact...'
                  : 'Search agent, vendor, bill #...'
              }
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-8 pr-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs outline-none focus:border-primary"
            />
          </div>

          {subview === 'bills' && (
            <div className="flex items-center gap-1">
              {(['all', 'open', 'paid'] as const).map((st) => (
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

          <button
            onClick={() => setShowAddModal(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-primary hover:bg-primary-hover text-white rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors"
          >
            <Icons.Plus className="h-3.5 w-3.5" />
            <span>New Payable Bill</span>
          </button>
        </div>
      </div>

      {/* Subview 1: Commission & Vendor Bills */}
      {subview === 'bills' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold uppercase tracking-wider text-[10px]">
                  <th className="py-2.5 px-3">Bill #</th>
                  <th className="py-2.5 px-3">Agent / Vendor</th>
                  <th className="py-2.5 px-3">Category</th>
                  <th className="py-2.5 px-3">Description / Booking Ref</th>
                  <th className="py-2.5 px-3">Date</th>
                  <th className="py-2.5 px-3 text-right">Amount Payable</th>
                  <th className="py-2.5 px-3 text-center">Status</th>
                  <th className="py-2.5 px-3 text-right">Settlement</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredBills.map((bill) => {
                  const isPaid = bill.status === 'paid';
                  const isCommission = bill.vendorCategory === 'Agent Commission' || Boolean(bill.agentId);
                  return (
                    <tr key={bill.id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="py-2.5 px-3 font-mono font-bold text-slate-900">{bill.billNumber}</td>
                      <td className="py-2.5 px-3">
                        <span className="font-semibold text-slate-900 block">{bill.vendorName}</span>
                        {bill.commissionPercent ? (
                          <span className="text-[10px] font-mono text-amber-700">
                            Commission Rate: {bill.commissionPercent}%
                          </span>
                        ) : null}
                      </td>
                      <td className="py-2.5 px-3">
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                            isCommission
                              ? 'bg-amber-50 text-amber-800 border border-amber-200'
                              : 'bg-slate-100 text-slate-700'
                          }`}
                        >
                          {bill.vendorCategory}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-slate-600 max-w-xs truncate">{bill.description}</td>
                      <td className="py-2.5 px-3 font-mono text-[11px] text-slate-600 tabular-nums whitespace-nowrap">
                        {bill.date}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono font-bold text-rose-700 tabular-nums whitespace-nowrap">
                        {formatAccountingPrice(bill.amountIDR, currency)}
                      </td>
                      <td className="py-2.5 px-3 text-center">
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                            isPaid
                              ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                              : 'bg-amber-50 text-amber-800 border border-amber-200'
                          }`}
                        >
                          {bill.status}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-right">
                        {!isPaid ? (
                          <button
                            onClick={() => handleSettleBill(bill)}
                            disabled={payingBillId === bill.id}
                            className="inline-flex items-center gap-1 px-2.5 py-1 bg-primary hover:bg-primary-hover text-white rounded-lg text-[11px] font-semibold cursor-pointer disabled:opacity-50 transition-colors"
                          >
                            <Icons.Check className="h-3 w-3" />
                            <span>{payingBillId === bill.id ? 'Paying...' : 'Mark Paid'}</span>
                          </button>
                        ) : (
                          <span className="text-[11px] font-mono text-emerald-700 font-semibold">Settled</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {filteredBills.length === 0 && (
                  <tr>
                    <td colSpan={8} className="py-8 text-center text-slate-400 text-xs">
                      No commission or vendor bills found. Agent-referred bookings automatically generate commission bills.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Subview 2: Live Agents & Vendors Summary */}
      {subview === 'vendors' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold uppercase tracking-wider text-[10px]">
                  <th className="py-2.5 px-4">Agent / Vendor Name</th>
                  <th className="py-2.5 px-3">Role / Category</th>
                  <th className="py-2.5 px-3">Default Comm %</th>
                  <th className="py-2.5 px-3 text-center">Bills / Bookings</th>
                  <th className="py-2.5 px-3 text-right">Total Billed</th>
                  <th className="py-2.5 px-3 text-right">Settled / Paid</th>
                  <th className="py-2.5 px-4 text-right">Unpaid Balance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredVendorsAndAgents.map((v) => (
                  <tr key={v.id + v.name} className="hover:bg-slate-50/80">
                    <td className="py-2.5 px-4">
                      <span className="font-semibold text-slate-900 block">{v.name}</span>
                      {v.contact !== '—' && <span className="text-[10px] text-slate-400">{v.contact}</span>}
                    </td>
                    <td className="py-2.5 px-3">
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                          v.type === 'Referring Agent'
                            ? 'bg-amber-50 text-amber-800 border border-amber-200'
                            : 'bg-slate-100 text-slate-700'
                        }`}
                      >
                        {v.type} • {v.category}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 font-mono tabular-nums text-slate-700">
                      {v.defaultRatePercent !== undefined && v.defaultRatePercent > 0
                        ? `${v.defaultRatePercent}%`
                        : '—'}
                    </td>
                    <td className="py-2.5 px-3 text-center font-mono tabular-nums font-bold text-slate-700">
                      {v.billsCount}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums font-medium text-slate-900">
                      {formatAccountingPrice(v.totalBilledIDR, currency)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-emerald-700">
                      {formatAccountingPrice(v.paidIDR, currency)}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums font-bold text-rose-700">
                      {formatAccountingPrice(v.openBalanceIDR, currency)}
                    </td>
                  </tr>
                ))}
                {filteredVendorsAndAgents.length === 0 && (
                  <tr>
                    <td colSpan={7} className="py-8 text-center text-slate-400 text-xs">
                      No matching agents or suppliers found.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* New Bill Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
          <div className="bg-white rounded-2xl max-w-md w-full p-5 shadow-2xl border border-slate-200 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-sm font-bold text-slate-900">Record New Payable / Vendor Bill</h3>
              <button onClick={() => setShowAddModal(false)} className="text-slate-400 hover:text-slate-600">
                <Icons.X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleCreateBill} className="space-y-3 text-xs">
              <div>
                <label className="font-bold text-slate-700 block mb-1">
                  Search Existing Supplier, Agent, or Guide (or Type New)
                </label>
                <EntitySearchCombobox
                  options={payeeLookupOptions}
                  value={selectedPayeeId}
                  textValue={vendorName}
                  allowCustomValue
                  required
                  placeholder="Search supplier, agent, guide, or enter vendor name..."
                  onTextChange={(txt) => {
                    setVendorName(txt);
                    setSelectedPayeeId('');
                    setSelectedAgentId(undefined);
                  }}
                  onSelect={(opt) => {
                    if (!opt) {
                      setVendorName('');
                      setSelectedPayeeId('');
                      setSelectedAgentId(undefined);
                      return;
                    }
                    setSelectedPayeeId(opt.id);
                    setVendorName(opt.label);
                    if (opt.data?.entityType === 'agent') {
                      setVendorCategory('Agent Commission');
                      setSelectedAgentId(opt.data.id);
                    } else if (opt.data?.entityType === 'guide') {
                      setVendorCategory('Fleet & Transport');
                      setSelectedAgentId(undefined);
                    } else {
                      setVendorCategory('Supplier & Operator');
                      setSelectedAgentId(undefined);
                    }
                  }}
                />
              </div>

              <div>
                <label className="font-bold text-slate-700 block mb-1">Expense Category</label>
                <select
                  value={vendorCategory}
                  onChange={(e) => setVendorCategory(e.target.value as any)}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg outline-none"
                >
                  <option value="Agent Commission">Agent Commission</option>
                  <option value="Supplier & Operator">Supplier & Operator</option>
                  <option value="Fleet & Transport">Fleet & Transport</option>
                  <option value="Food & Beverage Cost">Food & Beverage Cost</option>
                  <option value="Equipment & Maintenance">Equipment & Maintenance</option>
                  <option value="General & Administrative">General & Administrative</option>
                </select>
              </div>

              <div>
                <label className="font-bold text-slate-700 block mb-1">Amount (IDR)</label>
                <input
                  type="number"
                  placeholder="e.g. 500000"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg outline-none font-mono"
                  required
                />
              </div>

              <div>
                <label className="font-bold text-slate-700 block mb-1">Description / Reference</label>
                <textarea
                  rows={2}
                  placeholder="Invoice reference or operational note..."
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg outline-none"
                />
              </div>

              <div className="pt-2 flex justify-end gap-2 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="px-3.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg font-bold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-3.5 py-1.5 bg-primary hover:bg-primary-hover text-white rounded-lg font-semibold cursor-pointer transition-colors"
                >
                  Save Payable
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
