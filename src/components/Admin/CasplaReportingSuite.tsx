import React, { useState, useEffect, useMemo } from 'react';
import {
  collection,
  onSnapshot,
  query,
  orderBy,
  limit,
} from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { CasplaNfcTransaction } from '../../types';
import * as Icons from 'lucide-react';
import { escapeCsvCell } from '../../lib/security';

export default function CasplaReportingSuite() {
  const [transactions, setTransactions] = useState<CasplaNfcTransaction[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [quickDate, setQuickDate] = useState<'today' | 'yesterday' | 'last7' | 'last30' | 'month' | 'all'>('all');

  // Real-time listener on nfc_transactions
  useEffect(() => {
    const q = query(collection(db, 'nfc_transactions'), orderBy('dateTime', 'desc'), limit(150));
    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        const list: CasplaNfcTransaction[] = [];
        snapshot.forEach((d) => {
          list.push({ id: d.id, ...d.data() } as CasplaNfcTransaction);
        });
        setTransactions(list);
      },
      (error) => console.warn('Reporting listener warning:', error)
    );
    return () => unsubscribe();
  }, []);

  // Filter transactions
  const filteredList = useMemo(() => {
    return transactions.filter((t) => {
      if (categoryFilter !== 'ALL' && t.category !== categoryFilter) return false;
      if (!searchQuery.trim()) return true;
      const q = searchQuery.toLowerCase();
      return (
        t.id.toLowerCase().includes(q) ||
        (t.gtCode || '').toLowerCase().includes(q) ||
        (t.phone || '').toLowerCase().includes(q) ||
        (t.nfcCardId || '').toLowerCase().includes(q) ||
        (t.remarks || '').toLowerCase().includes(q) ||
        (t.merchant || '').toLowerCase().includes(q)
      );
    });
  }, [transactions, categoryFilter, searchQuery]);

  // Pivot Summary for Category: DEDUCT (matching Slide 21)
  const deductSummary = useMemo(() => {
    const deducts = filteredList.filter((t) => t.category === 'DEDUCT');
    const counts: Record<string, number> = {};

    deducts.forEach((t) => {
      const remark = t.remarks || 'General Activity';
      counts[remark] = (counts[remark] || 0) + 1;
    });

    const entries = Object.entries(counts).sort((a, b) => b[1] - a[1]);
    const total = deducts.length;

    return { entries, total };
  }, [filteredList]);

  // Export CSV format (Slide 21 Export XLSX)
  const handleExportCsv = () => {
    if (!filteredList.length) {
      alert('No transactions to export.');
      return;
    }

    const headers = [
      'ID',
      'Date & Time',
      'Category',
      'GT Code',
      'Phone Number',
      'NFC Card ID',
      'Merchant',
      'Points',
      'Points After',
      'GT Ref Number',
      'Status',
      'Remarks',
      'Staff',
    ];

    const rows = filteredList.map((t) => [
      t.id,
      t.dateTime,
      t.category,
      t.gtCode || '',
      t.phone || '',
      t.nfcCardId || '',
      t.merchant || '',
      t.points,
      t.pointsAfter,
      t.gtRefNumber || '',
      t.status || 'SUCCESSFUL',
      (t.remarks || '').replace(/,/g, ' '),
      t.staffName || '',
    ]);

    const csvContent = [
      headers.map(escapeCsvCell).join(','),
      ...rows.map((r) => r.map(escapeCsvCell).join(',')),
    ].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', `caspla_gt_transactions_${new Date().toISOString().split('T')[0]}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      {/* Header Bar */}
      <div className="bg-[#FAFBFD] border border-[#EEF2F6] rounded-2xl p-5 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <span className="p-1.5 bg-brand-soft text-primary rounded-xl">
                <Icons.FileSpreadsheet className="h-5 w-5" />
              </span>
              <h2 className="text-lg font-bold text-slate-900 tracking-tight">
                Transactions / All Transactions Audit
              </h2>
            </div>
            <p className="text-xs text-slate-500 mt-1">
              All point movements across attractions, filter, search, and export reconciliation reports.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={handleExportCsv}
              className="px-4 py-2 bg-primary hover:bg-primary-hover text-white rounded-xl text-xs font-semibold transition-colors flex items-center gap-1.5 cursor-pointer"
            >
              <Icons.Download className="h-4 w-4" />
              <span>Export XLSX / CSV</span>
            </button>
          </div>
        </div>

        {/* Filters Strip (Slide 21) */}
        <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-[#EEF2F6]">
          {/* Quick Timeline buttons */}
          <div className="flex items-center gap-1 bg-white border border-[#EEF2F6] p-1 rounded-xl text-xs text-slate-600">
            {[
              { id: 'all', label: 'All' },
              { id: 'today', label: 'Today' },
              { id: 'yesterday', label: 'Yesterday' },
              { id: 'last7', label: 'Last 7 days' },
              { id: 'last30', label: 'Last 30 days' },
              { id: 'month', label: 'This month' },
            ].map((d) => (
              <button
                key={d.id}
                onClick={() => setQuickDate(d.id as any)}
                className={`px-3 py-1 rounded-lg transition-colors cursor-pointer ${
                  quickDate === d.id ? 'bg-brand-soft text-primary font-semibold' : 'font-medium text-slate-500 hover:text-slate-900'
                }`}
              >
                {d.label}
              </button>
            ))}
          </div>

          {/* Search Box */}
          <div className="relative flex-1 min-w-[240px]">
            <Icons.Search className="h-3.5 w-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              placeholder="Search by phone, GT code, NFC card, net, remarks..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-8 pr-3 py-1.5 bg-white border border-[#EEF2F6] rounded-xl text-xs font-medium outline-none focus:border-primary"
            />
          </div>

          {/* Category Dropdown */}
          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className="bg-white border border-[#EEF2F6] rounded-xl px-3 py-1.5 text-xs font-semibold outline-none cursor-pointer focus:border-primary"
          >
            <option value="ALL">Category: ALL</option>
            <option value="DEDUCT">DEDUCT (Redemptions)</option>
            <option value="GT_CODE_TOPUP">GT_CODE_TOPUP</option>
            <option value="MANUAL_TOPUP">MANUAL_TOPUP</option>
            <option value="REFUND">REFUND</option>
            <option value="RESET">RESET</option>
          </select>
        </div>
      </div>

      {/* Main Grid: Transactions Table + Pivot Summary Box */}
      <div className="grid grid-cols-1 lg:grid-cols-4 gap-6">
        {/* Left: Detailed Audit Table (3 Cols) */}
        <div className="lg:col-span-3 bg-white border border-[#EEF2F6] rounded-2xl overflow-hidden tabular-nums">
          <div className="p-4 border-b border-[#EEF2F6] flex items-center justify-between">
            <span className="text-xs font-bold text-slate-900">
              Transactions ({filteredList.length} rows)
            </span>
            <span className="text-[11px] text-slate-400 font-mono">
              Live Firestore Audit
            </span>
          </div>

          <div className="overflow-x-auto max-h-[560px]">
            <table className="w-full text-left text-xs border-collapse min-w-[900px]">
              <thead className="bg-slate-50 text-slate-500 font-semibold text-[11px] uppercase tracking-wider sticky top-0 border-b border-slate-200 z-10">
                <tr>
                  <th className="p-3 pl-4">ID</th>
                  <th className="p-3">Date &amp; Time</th>
                  <th className="p-3">Category</th>
                  <th className="p-3">GT Code</th>
                  <th className="p-3">Phone</th>
                  <th className="p-3">NFC Card ID</th>
                  <th className="p-3 text-right">Points</th>
                  <th className="p-3 text-right">Points After</th>
                  <th className="p-3">Remarks</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-mono text-[11px]">
                {filteredList.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="p-12 text-center text-slate-400 font-sans">
                      No matching Caspla GT transactions found.
                    </td>
                  </tr>
                ) : (
                  filteredList.map((t, idx) => (
                    <tr key={t.id || idx} className="hover:bg-slate-50/80 transition-colors">
                      <td className="p-3 pl-4 font-bold text-slate-800">
                        #{t.id ? t.id.slice(-6).toUpperCase() : `13${idx}`}
                      </td>
                      <td className="p-3 text-slate-600">
                        {new Date(t.dateTime).toLocaleDateString('en-CA')}{' '}
                        {new Date(t.dateTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                      </td>
                      <td className="p-3">
                        <span
                          className={`inline-flex px-2 py-0.5 rounded text-[10px] font-semibold uppercase ${
                            t.category === 'DEDUCT'
                              ? 'bg-rose-50 text-rose-700 border border-rose-200'
                              : t.category === 'REFUND'
                              ? 'bg-amber-50 text-amber-700 border border-amber-200'
                              : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                          }`}
                        >
                          {t.category}
                        </span>
                      </td>
                      <td className="p-3 font-bold text-slate-900">{t.gtCode || '—'}</td>
                      <td className="p-3 text-slate-600">{t.phone || '—'}</td>
                      <td className="p-3 text-slate-700 font-semibold">{t.nfcCardId || '—'}</td>
                      <td className={`p-3 text-right font-bold ${t.points > 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                        {t.points > 0 ? `+${t.points}` : t.points}
                      </td>
                      <td className="p-3 text-right font-bold text-slate-900">{t.pointsAfter}</td>
                      <td className="p-3 font-sans text-slate-700 truncate max-w-[200px]">
                        {t.remarks}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Right: Pivot Summary Box (Matching Slide 21) */}
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4 shadow-2xs h-fit tabular-nums">
          <div className="border-b border-slate-200 pb-3">
            <span className="text-[11px] font-mono text-primary uppercase font-bold tracking-wider block">
              Category: DEDUCT
            </span>
            <h3 className="text-sm font-bold text-slate-900">
              Redemption Summary
            </h3>
          </div>

          <div className="border border-slate-200 rounded-2xl overflow-hidden font-mono text-xs">
            <div className="bg-slate-50 p-2.5 font-bold text-slate-600 border-b border-slate-200 flex justify-between">
              <span>Row Labels</span>
              <span>Count of Remarks</span>
            </div>
            <div className="divide-y divide-slate-100">
              {deductSummary.entries.length === 0 ? (
                <div className="p-4 text-center text-slate-400 font-sans text-[11px]">
                  No redemptions logged yet.
                </div>
              ) : (
                deductSummary.entries.map(([remark, count]) => (
                  <div key={remark} className="p-2.5 flex justify-between hover:bg-slate-50">
                    <span className="font-sans text-slate-800 truncate pr-2">{remark}</span>
                    <span className="font-bold text-slate-900">{count}</span>
                  </div>
                ))
              )}
              <div className="p-2.5 bg-slate-100 font-bold text-slate-900 flex justify-between border-t border-slate-300">
                <span>Grand Total</span>
                <span>{deductSummary.total}</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
