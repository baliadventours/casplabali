import React, { useState, useMemo } from 'react';
import * as Icons from 'lucide-react';
import {
  AccountingTransaction,
  AccountingBankAccount,
  AccountingJournalEntry,
  AccountingCurrency,
  formatAccountingPrice,
} from './accountingTypes';
import EntitySearchCombobox, { EntitySearchOption } from '../EntitySearchCombobox';
import { useEntityDirectory } from '../../../lib/useEntityDirectory';
import { escapeCsvCell } from '../../../lib/security';

interface AccountingBankingProps {
  transactions: AccountingTransaction[];
  accounts: AccountingBankAccount[];
  journalEntries: AccountingJournalEntry[];
  currency: AccountingCurrency;
  onAddTransaction: (tx: Omit<AccountingTransaction, 'id'>) => Promise<void>;
  onDeleteTransaction?: (id: string) => Promise<void>;
}

export default function AccountingBanking({
  transactions,
  accounts,
  journalEntries,
  currency,
  onAddTransaction,
  onDeleteTransaction,
}: AccountingBankingProps) {
  const [subview, setSubview] = useState<'transactions' | 'accounts' | 'journals'>('transactions');
  const [searchTerm, setSearchTerm] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | 'incoming' | 'outgoing'>('all');
  const [showAddModal, setShowAddModal] = useState(false);

  // Add transaction form
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState('Booking Settlement');
  const [selectedAccount, setSelectedAccount] = useState(accounts[0]?.name || 'Bank Operating Account');
  const [txType, setTxType] = useState<'incoming' | 'outgoing'>('incoming');
  const [amount, setAmount] = useState<string>('');
  const [linkedEntityId, setLinkedEntityId] = useState('');
  const [linkedCustomerId, setLinkedCustomerId] = useState<string | undefined>(undefined);
  const [linkedAgentId, setLinkedAgentId] = useState<string | undefined>(undefined);
  const [linkedAgentName, setLinkedAgentName] = useState<string | undefined>(undefined);

  const { customerOptions, agentOptions, supplierOptions, guideOptions } = useEntityDirectory({
    customers: true,
    agents: true,
    suppliers: true,
    guides: true,
    enabled: showAddModal,
  });

  const entityLookupOptions = useMemo<EntitySearchOption[]>(() => {
    return [
      ...customerOptions.map((o) => ({
        ...o,
        id: `cus:${o.id}`,
        category: 'Customer',
        data: { ...o.data, entityType: 'customer' },
      })),
      ...agentOptions.map((o) => ({
        ...o,
        id: `agt:${o.id}`,
        category: o.category || 'Agent',
        data: { ...o.data, entityType: 'agent' },
      })),
      ...supplierOptions.map((o) => ({
        ...o,
        id: `sup:${o.id}`,
        category: 'Supplier',
        data: { ...o.data, entityType: 'supplier' },
      })),
      ...guideOptions.map((o) => ({
        ...o,
        id: `gd:${o.id}`,
        category: 'Guide / Driver',
        data: { ...o.data, entityType: 'guide' },
      })),
    ];
  }, [customerOptions, agentOptions, supplierOptions, guideOptions]);

  const filteredTransactions = useMemo(() => {
    return transactions.filter((t) => {
      const q = searchTerm.toLowerCase();
      const matchesSearch =
        (t.description || '').toLowerCase().includes(q) ||
        (t.reference || '').toLowerCase().includes(q) ||
        (t.category || '').toLowerCase().includes(q) ||
        (t.customerId || '').toLowerCase().includes(q) ||
        (t.agentName || '').toLowerCase().includes(q);
      const matchesType = typeFilter === 'all' || t.type === typeFilter;
      return matchesSearch && matchesType;
    });
  }, [transactions, searchTerm, typeFilter]);

  const filteredJournals = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return journalEntries;
    return journalEntries.filter(
      (je) =>
        (je.id || '').toLowerCase().includes(q) ||
        (je.description || '').toLowerCase().includes(q) ||
        (je.customerId || '').toLowerCase().includes(q) ||
        (je.agentName || '').toLowerCase().includes(q) ||
        (je.date || '').toLowerCase().includes(q)
    );
  }, [journalEntries, searchTerm]);

  const handleCreateTransaction = async (e: React.FormEvent) => {
    e.preventDefault();
    const numericAmount = Number(amount);
    if (!description.trim() || !numericAmount || numericAmount <= 0) return;

    try {
      await onAddTransaction({
        date: new Date().toISOString().split('T')[0],
        account: selectedAccount,
        category,
        description: description.trim(),
        reference: `MAN-${Date.now().toString().slice(-6)}`,
        type: txType,
        amountIDR: numericAmount,
        status: 'reconciled',
        sourceModule: 'Manual_Bill',
        ...(linkedCustomerId ? { customerId: linkedCustomerId } : {}),
        ...(linkedAgentId ? { agentId: linkedAgentId } : {}),
        ...(linkedAgentName ? { agentName: linkedAgentName } : {}),
      });

      setShowAddModal(false);
      setDescription('');
      setAmount('');
      setLinkedEntityId('');
      setLinkedCustomerId(undefined);
      setLinkedAgentId(undefined);
      setLinkedAgentName(undefined);
    } catch (err) {
      console.error(err);
    }
  };

  const exportCSV = () => {
    const headers = ['Date', 'Reference', 'Account', 'Category', 'Description', 'Type', 'Amount (IDR)', 'Status'];
    const rows = filteredTransactions.map((t) => [
      t.date,
      t.reference,
      t.account,
      t.category,
      t.description || '',
      t.type,
      t.amountIDR,
      t.status,
    ]);
    const csvContent = [
      headers.map(escapeCsvCell).join(','),
      ...rows.map((e) => e.map(escapeCsvCell).join(',')),
    ].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', `Ledger_Transactions_${new Date().toISOString().split('T')[0]}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4">
      {/* Compact Sub-View Bar & Controls */}
      <div className="bg-white border border-slate-200 rounded-xl p-3 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 overflow-x-auto">
          {[
            { id: 'transactions', label: `Transactions (${transactions.length})`, icon: Icons.ArrowLeftRight },
            { id: 'accounts', label: `Bank & Cash Accounts (${accounts.length})`, icon: Icons.Landmark },
            { id: 'journals', label: `Double-Entry Journal (${journalEntries.length})`, icon: Icons.BookOpen },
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
          {(subview === 'transactions' || subview === 'journals') && (
            <div className="relative w-full sm:w-60">
              <Icons.Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400" />
              <input
                type="text"
                placeholder={
                  subview === 'journals'
                    ? 'Search journal #, CUS-ID, agent, note...'
                    : 'Search reference, CUS-ID, agent...'
                }
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="w-full pl-8 pr-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs outline-none focus:border-primary"
              />
            </div>
          )}

          {subview === 'transactions' && (
            <>
              <div className="flex items-center gap-1">
                {(['all', 'incoming', 'outgoing'] as const).map((tp) => (
                  <button
                    key={tp}
                    onClick={() => setTypeFilter(tp)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-semibold capitalize transition-colors cursor-pointer ${
                      typeFilter === tp
                        ? 'bg-primary text-white'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    }`}
                  >
                    {tp}
                  </button>
                ))}
              </div>

              <button
                onClick={exportCSV}
                className="flex items-center gap-1 px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Icons.Download className="h-3.5 w-3.5" />
                <span>CSV</span>
              </button>
            </>
          )}

          <button
            onClick={() => setShowAddModal(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-primary hover:bg-primary-hover text-white rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors"
          >
            <Icons.Plus className="h-3.5 w-3.5" />
            <span>Record Entry</span>
          </button>
        </div>
      </div>

      {/* Subview 1: Transactions Ledger */}
      {subview === 'transactions' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold uppercase tracking-wider text-[10px]">
                  <th className="py-2.5 px-3">Date</th>
                  <th className="py-2.5 px-3">Ref / Cust ID</th>
                  <th className="py-2.5 px-3">Account</th>
                  <th className="py-2.5 px-3">Category</th>
                  <th className="py-2.5 px-3">Description</th>
                  <th className="py-2.5 px-3 text-right">Inflow (+)</th>
                  <th className="py-2.5 px-3 text-right">Outflow (-)</th>
                  <th className="py-2.5 px-3 text-center">Status</th>
                  {onDeleteTransaction && <th className="py-2.5 px-2 text-center w-10"></th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredTransactions.map((tx) => (
                  <tr key={tx.id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="py-2.5 px-3 font-mono text-[11px] text-slate-600 tabular-nums whitespace-nowrap">
                      {tx.date}
                    </td>
                    <td className="py-2.5 px-3">
                      <span className="font-mono text-[11px] font-bold text-slate-800 block">{tx.reference}</span>
                      {tx.customerId && (
                        <span className="font-mono text-[10px] text-blue-700">{tx.customerId}</span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-slate-700 font-medium whitespace-nowrap">{tx.account}</td>
                    <td className="py-2.5 px-3">
                      <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-slate-100 text-slate-700 whitespace-nowrap">
                        {tx.category}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-slate-900 font-medium max-w-xs truncate">{tx.description}</td>
                    <td className="py-2.5 px-3 text-right font-mono font-bold text-emerald-700 tabular-nums whitespace-nowrap">
                      {tx.type === 'incoming' ? formatAccountingPrice(tx.amountIDR, currency) : '—'}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono font-bold text-rose-700 tabular-nums whitespace-nowrap">
                      {tx.type === 'outgoing' ? formatAccountingPrice(tx.amountIDR, currency) : '—'}
                    </td>
                    <td className="py-2.5 px-3 text-center">
                      <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">
                        {tx.status || 'reconciled'}
                      </span>
                    </td>
                    {onDeleteTransaction && (
                      <td className="py-2.5 px-2 text-center">
                        <button
                          type="button"
                          onClick={() => onDeleteTransaction(tx.id)}
                          title="Delete ledger entry"
                          className="p-1 text-slate-400 hover:text-rose-600 rounded transition-colors cursor-pointer"
                        >
                          <Icons.Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
                {filteredTransactions.length === 0 && (
                  <tr>
                    <td colSpan={onDeleteTransaction ? 9 : 8} className="py-8 text-center text-slate-400 text-xs">
                      No transactions recorded yet. Click "Sync All Data" in the top bar to post active bookings.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Subview 2: Bank & Clearing Accounts */}
      {subview === 'accounts' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold uppercase tracking-wider text-[10px]">
                  <th className="py-2.5 px-4">Account Name</th>
                  <th className="py-2.5 px-3">Account Code</th>
                  <th className="py-2.5 px-3">Type</th>
                  <th className="py-2.5 px-3 text-center">Entries</th>
                  <th className="py-2.5 px-3 text-right">Total Inflows</th>
                  <th className="py-2.5 px-3 text-right">Total Outflows</th>
                  <th className="py-2.5 px-4 text-right">Current Balance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {accounts.map((acc) => (
                  <tr key={acc.id} className="hover:bg-slate-50/80">
                    <td className="py-2.5 px-4 font-semibold text-slate-900">{acc.name}</td>
                    <td className="py-2.5 px-3 font-mono text-[11px] text-slate-500">{acc.accountNumber}</td>
                    <td className="py-2.5 px-3">
                      <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-slate-100 text-slate-700">
                        {acc.type}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-center font-mono tabular-nums text-slate-700">{acc.txCount}</td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-emerald-700">
                      {formatAccountingPrice(acc.incomingIDR, currency)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-rose-700">
                      {formatAccountingPrice(acc.outgoingIDR, currency)}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums font-bold text-slate-900">
                      {formatAccountingPrice(acc.balanceIDR, currency)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Subview 3: Live Double-Entry Journal (`accounting_entries`) */}
      {subview === 'journals' && (
        <div className="space-y-3">
          {filteredJournals.map((je) => (
            <div key={je.id} className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2">
                  <span className="font-mono font-bold text-slate-900">{je.id.toUpperCase()}</span>
                  {je.customerId && (
                    <span className="font-mono text-[10px] font-bold text-blue-700 bg-blue-50 px-1.5 py-0.5 rounded">
                      {je.customerId}
                    </span>
                  )}
                  <span className="font-semibold text-slate-700">{je.description}</span>
                </div>
                <div className="flex items-center gap-3 font-mono text-[11px] text-slate-500 tabular-nums">
                  {je.agentName && (
                    <span className="text-amber-700 font-semibold">
                      Agent: {je.agentName} ({je.commissionPercent || 0}%)
                    </span>
                  )}
                  <span>{je.date}</span>
                </div>
              </div>

              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-100 text-[10px] font-bold uppercase text-slate-400">
                    <th className="py-2 px-4">Account Code & Title</th>
                    <th className="py-2 px-3 text-right">Debit (DR)</th>
                    <th className="py-2 px-4 text-right">Credit (CR)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-mono text-[11px] tabular-nums">
                  {Array.isArray(je.lines) && je.lines.length > 0 ? (
                    je.lines.map((line, idx) => (
                      <tr key={idx}>
                        <td className="py-2 px-4 font-sans text-slate-800">
                          <span className="font-mono font-bold text-slate-500 mr-2">{line.accountCode}</span>
                          {line.accountName}
                        </td>
                        <td className="py-2 px-3 text-right text-emerald-700 font-semibold">
                          {line.debitIDR > 0 ? formatAccountingPrice(line.debitIDR, currency) : '—'}
                        </td>
                        <td className="py-2 px-4 text-right text-indigo-700 font-semibold">
                          {line.creditIDR > 0 ? formatAccountingPrice(line.creditIDR, currency) : '—'}
                        </td>
                      </tr>
                    ))
                  ) : (
                    <>
                      <tr>
                        <td className="py-2 px-4 font-sans text-slate-800">
                          <span className="font-mono font-bold text-slate-500 mr-2">1010</span>
                          Cash / Bank Settlement (Net Receivable)
                        </td>
                        <td className="py-2 px-3 text-right text-emerald-700 font-semibold">
                          {formatAccountingPrice(je.netAmountIDR, currency)}
                        </td>
                        <td className="py-2 px-4 text-right">—</td>
                      </tr>
                      {(je.commissionAmountIDR || 0) > 0 && (
                        <tr>
                          <td className="py-2 px-4 font-sans text-slate-800">
                            <span className="font-mono font-bold text-slate-500 mr-2">5020</span>
                            Agent Commission Expense ({je.agentName || 'Agent'})
                          </td>
                          <td className="py-2 px-3 text-right text-amber-700 font-semibold">
                            {formatAccountingPrice(je.commissionAmountIDR || 0, currency)}
                          </td>
                          <td className="py-2 px-4 text-right">—</td>
                        </tr>
                      )}
                      <tr>
                        <td className="py-2 px-4 font-sans text-slate-800">
                          <span className="font-mono font-bold text-slate-500 mr-2">4010</span>
                          Gross Tour & Activity Sales Revenue
                        </td>
                        <td className="py-2 px-3 text-right">—</td>
                        <td className="py-2 px-4 text-right text-indigo-700 font-semibold">
                          {formatAccountingPrice(je.grossAmountIDR, currency)}
                        </td>
                      </tr>
                    </>
                  )}
                </tbody>
              </table>
            </div>
          ))}

          {filteredJournals.length === 0 && (
            <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-slate-400 text-xs">
              {searchTerm.trim()
                ? 'No matching double-entry journal records found.'
                : 'No double-entry journal records yet. Click "Sync All Data" to generate balanced journal entries for all bookings.'}
            </div>
          )}
        </div>
      )}

      {/* Add Transaction Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
          <div className="bg-white rounded-2xl max-w-md w-full p-5 shadow-2xl border border-slate-200 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-sm font-bold text-slate-900">Record Ledger Transaction</h3>
              <button onClick={() => setShowAddModal(false)} className="text-slate-400 hover:text-slate-600">
                <Icons.X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleCreateTransaction} className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setTxType('incoming')}
                  className={`py-2 rounded-lg font-bold transition-colors cursor-pointer ${
                    txType === 'incoming'
                      ? 'bg-emerald-600 text-white'
                      : 'bg-slate-100 text-slate-600'
                  }`}
                >
                  Incoming (+)
                </button>
                <button
                  type="button"
                  onClick={() => setTxType('outgoing')}
                  className={`py-2 rounded-lg font-bold transition-colors cursor-pointer ${
                    txType === 'outgoing'
                      ? 'bg-rose-600 text-white'
                      : 'bg-slate-100 text-slate-600'
                  }`}
                >
                  Outgoing (-)
                </button>
              </div>

              <div>
                <label className="font-bold text-slate-700 block mb-1">
                  Link Existing Customer, Agent, Supplier, or Guide (Optional)
                </label>
                <EntitySearchCombobox
                  options={entityLookupOptions}
                  value={linkedEntityId}
                  placeholder="Search existing customer, agent, supplier, or guide..."
                  emptyLabel="No matching directory records"
                  onSelect={(opt) => {
                    if (!opt) {
                      setLinkedEntityId('');
                      setLinkedCustomerId(undefined);
                      setLinkedAgentId(undefined);
                      setLinkedAgentName(undefined);
                      return;
                    }
                    setLinkedEntityId(opt.id);
                    const et = opt.data?.entityType;
                    if (et === 'customer') {
                      setLinkedCustomerId(opt.data.customerId || opt.data.id);
                      setLinkedAgentId(undefined);
                      setLinkedAgentName(undefined);
                      if (!description.trim()) setDescription(`Payment — ${opt.label}`);
                    } else if (et === 'agent') {
                      setLinkedAgentId(opt.data.id);
                      setLinkedAgentName(opt.label);
                      setLinkedCustomerId(undefined);
                      if (txType === 'outgoing') setCategory('Agent Commission Payout');
                      if (!description.trim()) setDescription(`Agent Settlement — ${opt.label}`);
                    } else if (et === 'supplier') {
                      setLinkedCustomerId(undefined);
                      setLinkedAgentId(undefined);
                      setLinkedAgentName(undefined);
                      if (txType === 'outgoing') setCategory('Supplier & Operator');
                      if (!description.trim()) setDescription(`Supplier Payment — ${opt.label}`);
                    } else if (et === 'guide') {
                      setLinkedCustomerId(undefined);
                      setLinkedAgentId(undefined);
                      setLinkedAgentName(undefined);
                      if (txType === 'outgoing') setCategory('Guide / Driver Allowance');
                      if (!description.trim()) setDescription(`Guide Allowance — ${opt.label}`);
                    }
                  }}
                />
              </div>

              <div>
                <label className="font-bold text-slate-700 block mb-1">Bank / Cash Account</label>
                <select
                  value={selectedAccount}
                  onChange={(e) => setSelectedAccount(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg outline-none"
                >
                  {accounts.map((a) => (
                    <option key={a.id} value={a.name}>
                      {a.name} ({a.type})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="font-bold text-slate-700 block mb-1">Category</label>
                <input
                  type="text"
                  placeholder="e.g. Booking Settlement"
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg outline-none"
                  required
                />
              </div>

              <div>
                <label className="font-bold text-slate-700 block mb-1">Description</label>
                <input
                  type="text"
                  placeholder="Enter transaction description..."
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg outline-none"
                  required
                />
              </div>

              <div>
                <label className="font-bold text-slate-700 block mb-1">Amount (IDR)</label>
                <input
                  type="number"
                  placeholder="e.g. 750000"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg font-mono outline-none"
                  required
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
                  Save Entry
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
