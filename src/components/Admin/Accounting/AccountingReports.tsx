import React, { useState, useMemo } from 'react';
import * as Icons from 'lucide-react';
import {
  AccountingCurrency,
  AccountingInvoice,
  AccountingBill,
  AccountingTransaction,
  AccountingItem,
  AccountingRevenueSummary,
  formatAccountingPrice,
} from './accountingTypes';
import { escapeCsvCell } from '../../../lib/security';

interface AccountingReportsProps {
  invoices: AccountingInvoice[];
  revenueSummary?: AccountingRevenueSummary;
  bills: AccountingBill[];
  transactions: AccountingTransaction[];
  items: AccountingItem[];
  currency: AccountingCurrency;
}

export default function AccountingReports({
  invoices,
  revenueSummary,
  bills,
  transactions,
  items,
  currency,
}: AccountingReportsProps) {
  const [reportType, setReportType] = useState<'pnl' | 'commissions' | 'products' | 'tax'>('pnl');

  // 1. Live Profit & Loss Computation
  const pnl = useMemo(() => {
    const grossBookingRevenueIDR = invoices.reduce((s, i) => s + (i.totalAmountIDR || 0), 0);
    const agentCommissionIDR = invoices.reduce((s, i) => s + (i.commissionAmountIDR || 0), 0);
    const netBookingRevenueIDR = invoices.reduce(
      (s, i) => s + (i.netAmountIDR ?? i.totalAmountIDR ?? 0),
      0
    );

    // Group non-commission vendor bills by category
    const expenseByCat = new Map<string, number>();
    let totalVendorExpensesIDR = 0;

    bills.forEach((b) => {
      if (b.vendorCategory === 'Agent Commission' || b.agentId) return; // already counted in agentCommissionIDR
      const cat = b.vendorCategory || 'General & Administrative';
      const amt = Number(b.amountIDR || 0);
      expenseByCat.set(cat, (expenseByCat.get(cat) || 0) + amt);
      totalVendorExpensesIDR += amt;
    });

    // Also include manual outgoing transactions not tied to a booking commission
    transactions.forEach((tx) => {
      if (tx.type === 'outgoing' && !tx.bookingId && !tx.category.toLowerCase().includes('commission')) {
        const cat = tx.category || 'Operating Expense';
        const amt = Number(tx.amountIDR || 0);
        expenseByCat.set(cat, (expenseByCat.get(cat) || 0) + amt);
        totalVendorExpensesIDR += amt;
      }
    });

    const totalCogsIDR = invoices.reduce((s, i) => s + Number(i.cogsAmountIDR || 0), 0);
    const grossProfitIDR = netBookingRevenueIDR - totalCogsIDR;
    const netOperatingProfitIDR = grossProfitIDR - totalVendorExpensesIDR;

    // Tax calculation from real invoices & bills
    const outputTaxIDR = invoices.reduce((s, i) => s + (i.taxAmountIDR || 0), 0);
    const inputTaxIDR = Math.round(totalVendorExpensesIDR * (11 / 111));
    const netTaxPayableIDR = Math.max(0, outputTaxIDR - inputTaxIDR);

    return {
      grossBookingRevenueIDR,
      agentCommissionIDR,
      netBookingRevenueIDR,
      totalCogsIDR,
      grossProfitIDR,
      expenseCategories: Array.from(expenseByCat.entries()).map(([name, amountIDR]) => ({ name, amountIDR })),
      totalVendorExpensesIDR,
      netOperatingProfitIDR,
      outputTaxIDR,
      inputTaxIDR,
      netTaxPayableIDR,
    };
  }, [invoices, bills, transactions]);

  // 2. Live Agent Commission Statement
  const agentCommissionRows = useMemo(() => {
    const map = new Map<
      string,
      {
        agentName: string;
        bookingsCount: number;
        avgRate: number;
        grossIDR: number;
        commissionIDR: number;
        netIDR: number;
      }
    >();

    invoices.forEach((inv) => {
      if (!inv.agentName && !(inv.commissionAmountIDR && inv.commissionAmountIDR > 0)) return;
      const name = inv.agentName || inv.bookingSource || 'Referring Agent';
      const cur = map.get(name) || {
        agentName: name,
        bookingsCount: 0,
        avgRate: inv.commissionPercent || 0,
        grossIDR: 0,
        commissionIDR: 0,
        netIDR: 0,
      };
      cur.bookingsCount += 1;
      cur.grossIDR += inv.totalAmountIDR || 0;
      cur.commissionIDR += inv.commissionAmountIDR || 0;
      cur.netIDR += inv.netAmountIDR ?? inv.totalAmountIDR ?? 0;
      map.set(name, cur);
    });

    return Array.from(map.values()).sort((a, b) => b.commissionIDR - a.commissionIDR);
  }, [invoices]);

  // 3. Export CSV
  const handleExportCSV = () => {
    let rows: (string | number)[][] = [];
    if (reportType === 'pnl') {
      rows = [
        ['Line Item', 'Amount (IDR)'],
        ['Total Sales (Status: Pending Revenue)', revenueSummary?.totalSalesGrossIDR ?? pnl.grossBookingRevenueIDR],
        ['Less: Unredeemed Bands (Pending Revenue)', -(revenueSummary?.pendingRevenueGrossIDR ?? 0)],
        ['Recognized Gross Revenue (Redeemed Bands)', pnl.grossBookingRevenueIDR],
        ['Less: Agent & Partner Commissions (Redeemed Bands)', -pnl.agentCommissionIDR],
        ['Net Revenue (Redeemed Bands Only)', pnl.netBookingRevenueIDR],
        ['Less: Cost of Goods Sold (COGS)', -pnl.totalCogsIDR],
        ['Gross Profit (After Commissions & COGS)', pnl.grossProfitIDR],
        ...pnl.expenseCategories.map((c) => [c.name, -c.amountIDR]),
        ['Total Operating Expenses', -pnl.totalVendorExpensesIDR],
        ['Net Operating Profit', pnl.netOperatingProfitIDR],
      ];
    } else if (reportType === 'commissions') {
      rows = [
        ['Agent Name', 'Bookings', 'Comm Rate %', 'Gross Sales (IDR)', 'Commission (IDR)', 'Net Settlement (IDR)'],
        ...agentCommissionRows.map((r) => [
          r.agentName,
          r.bookingsCount,
          r.avgRate,
          r.grossIDR,
          r.commissionIDR,
          r.netIDR,
        ]),
      ];
    } else {
      rows = [
        ['Code', 'Product Name', 'Category', 'Units Booked', 'Unit Price (IDR)', 'Unit COGS (IDR)', 'Booked Revenue (IDR)', 'Total COGS (IDR)', 'Gross Profit (IDR)'],
        ...items.map((it) => {
          const rev = it.totalRevenueIDR ?? it.salePriceIDR * (it.salesCount || 0);
          const totalCogs = (it.purchasePriceIDR || 0) * (it.salesCount || 0);
          return [
            it.code,
            it.name,
            it.category,
            it.salesCount || 0,
            it.salePriceIDR,
            it.purchasePriceIDR || 0,
            rev,
            totalCogs,
            rev - totalCogs,
          ];
        }),
      ];
    }

    const csv = rows.map((r) => r.map(escapeCsvCell).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', `Accounting_${reportType.toUpperCase()}_${new Date().toISOString().split('T')[0]}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4">
      {/* Compact Report Selector Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 overflow-x-auto">
          {[
            { id: 'pnl', label: 'Profit & Loss (P&L)' },
            { id: 'commissions', label: `Agent Commissions (${agentCommissionRows.length})` },
            { id: 'products', label: `Product Revenue (${items.length})` },
            { id: 'tax', label: 'Tax Summary (PPN 11%)' },
          ].map((t) => (
            <button
              key={t.id}
              onClick={() => setReportType(t.id as any)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                reportType === t.id
                  ? 'bg-primary text-white'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <button
          onClick={handleExportCSV}
          className="flex items-center gap-1.5 px-3 py-1.5 bg-primary hover:bg-primary-hover text-white rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors"
        >
          <Icons.Download className="h-3.5 w-3.5" />
          <span>Export CSV</span>
        </button>
      </div>

      {/* 1. Profit & Loss Statement */}
      {reportType === 'pnl' && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 max-w-3xl space-y-4">
          <div className="border-b border-slate-200 pb-3 flex items-center justify-between">
            <div>
              <h3 className="text-sm font-bold text-slate-900">Income & Profit Statement (Live Ledger)</h3>
              <p className="text-[11px] text-slate-500">
                Computed strictly from {invoices.length} redeemed band{invoices.length === 1 ? '' : 's'} ({revenueSummary?.pendingBandsCount ?? 0} unredeemed bands held in Pending Revenue)
              </p>
            </div>
            <span className="font-mono text-xs font-bold text-slate-500">{currency}</span>
          </div>

          <div className="space-y-3 text-xs font-mono tabular-nums">
            {revenueSummary && (
              <div className="space-y-1.5 bg-amber-50/60 border border-amber-200/70 rounded-xl p-3">
                <div className="font-sans font-bold text-amber-800 uppercase text-[10px] tracking-wider">
                  Sales Pipeline (Pending Revenue Status)
                </div>
                <div className="flex justify-between py-0.5">
                  <span className="font-sans text-slate-700">
                    Total Sales ({revenueSummary.totalBookingsCount} bookings · {revenueSummary.totalBandsCount} bands) — Pending Revenue
                  </span>
                  <span className="font-semibold text-slate-900">
                    {formatAccountingPrice(revenueSummary.totalSalesGrossIDR, currency)}
                  </span>
                </div>
                <div className="flex justify-between py-0.5 text-amber-700">
                  <span className="font-sans">
                    Pending / Unredeemed Bands ({revenueSummary.pendingBandsCount} bands remaining)
                  </span>
                  <span className="font-semibold">
                    {formatAccountingPrice(revenueSummary.pendingRevenueGrossIDR, currency)}
                  </span>
                </div>
              </div>
            )}

            <div className="space-y-1.5">
              <div className="font-sans font-bold text-slate-700 uppercase text-[10px] tracking-wider border-b border-slate-100 pb-1">
                1. Recognized Revenue (Redeemed Bands Only)
              </div>
              <div className="flex justify-between py-1">
                <span className="font-sans text-slate-700">
                  Redeemed Band Value ({invoices.length} {invoices.length === 1 ? 'band' : 'bands'})
                </span>
                <span className="font-semibold text-slate-900">
                  {formatAccountingPrice(pnl.grossBookingRevenueIDR, currency)}
                </span>
              </div>
              <div className="flex justify-between py-1 text-amber-700">
                <span className="font-sans">Less: Agent &amp; Referral Commissions (Redeemed Bands)</span>
                <span>-{formatAccountingPrice(pnl.agentCommissionIDR, currency)}</span>
              </div>
              <div className="flex justify-between py-2 px-3 bg-emerald-50 border border-emerald-200 rounded-lg font-bold text-emerald-900">
                <span className="font-sans">NET REVENUE (REDEEMED BANDS)</span>
                <span>{formatAccountingPrice(pnl.netBookingRevenueIDR, currency)}</span>
              </div>
              <div className="flex justify-between py-1 text-rose-700">
                <span className="font-sans">Less: Cost of Goods Sold (COGS — Direct Product &amp; Tour Cost)</span>
                <span>-{formatAccountingPrice(pnl.totalCogsIDR, currency)}</span>
              </div>
              <div className="flex justify-between py-2 px-3 bg-slate-100 border border-slate-200 rounded-lg font-bold text-slate-900">
                <span className="font-sans">GROSS PROFIT (AFTER COMMISSIONS &amp; COGS)</span>
                <span>{formatAccountingPrice(pnl.grossProfitIDR, currency)}</span>
              </div>
            </div>

            <div className="space-y-1.5 pt-2">
              <div className="font-sans font-bold text-slate-700 uppercase text-[10px] tracking-wider border-b border-slate-100 pb-1">
                2. Recorded Operational & Vendor Expenses
              </div>
              {pnl.expenseCategories.length > 0 ? (
                pnl.expenseCategories.map((cat) => (
                  <div key={cat.name} className="flex justify-between py-1">
                    <span className="font-sans text-slate-700">{cat.name}</span>
                    <span className="text-rose-700">-{formatAccountingPrice(cat.amountIDR, currency)}</span>
                  </div>
                ))
              ) : (
                <div className="py-1 font-sans text-slate-400">No separate vendor bills recorded yet.</div>
              )}
              <div className="flex justify-between py-2 px-3 bg-rose-50 border border-rose-200 rounded-lg font-bold text-rose-900">
                <span className="font-sans">TOTAL OPERATING EXPENSES</span>
                <span>-{formatAccountingPrice(pnl.totalVendorExpensesIDR, currency)}</span>
              </div>
            </div>

            <div className="flex justify-between py-3 px-4 bg-brand-soft text-primary-hover border border-brand-border rounded-xl font-bold text-sm">
              <span className="font-sans">NET OPERATING PROFIT</span>
              <span>{formatAccountingPrice(pnl.netOperatingProfitIDR, currency)}</span>
            </div>
          </div>
        </div>
      )}

      {/* 2. Agent Commission Statement */}
      {reportType === 'commissions' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold uppercase tracking-wider text-[10px]">
                  <th className="py-2.5 px-4">Referring Agent</th>
                  <th className="py-2.5 px-3 text-center">Referred Bookings</th>
                  <th className="py-2.5 px-3 text-center">Commission %</th>
                  <th className="py-2.5 px-3 text-right">Gross Booking Sales</th>
                  <th className="py-2.5 px-3 text-right">Commission Payable</th>
                  <th className="py-2.5 px-4 text-right">Net Retained Revenue</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {agentCommissionRows.map((row) => (
                  <tr key={row.agentName} className="hover:bg-slate-50/80">
                    <td className="py-2.5 px-4 font-semibold text-slate-900">{row.agentName}</td>
                    <td className="py-2.5 px-3 text-center font-mono tabular-nums font-bold text-slate-700">
                      {row.bookingsCount}
                    </td>
                    <td className="py-2.5 px-3 text-center font-mono tabular-nums text-amber-700 font-semibold">
                      {row.avgRate}%
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-900">
                      {formatAccountingPrice(row.grossIDR, currency)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums font-bold text-amber-700">
                      {formatAccountingPrice(row.commissionIDR, currency)}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums font-bold text-emerald-700">
                      {formatAccountingPrice(row.netIDR, currency)}
                    </td>
                  </tr>
                ))}
                {agentCommissionRows.length === 0 && (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-slate-400 text-xs">
                      No agent-referred bookings recorded yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 3. Product Revenue & Unit Economics */}
      {reportType === 'products' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold uppercase tracking-wider text-[10px]">
                  <th className="py-2.5 px-4">Product / Package</th>
                  <th className="py-2.5 px-3">Category</th>
                  <th className="py-2.5 px-3 text-center">Units Booked</th>
                  <th className="py-2.5 px-3 text-right">Unit Price</th>
                  <th className="py-2.5 px-3 text-right">Total COGS</th>
                  <th className="py-2.5 px-3 text-right">Booked Revenue</th>
                  <th className="py-2.5 px-4 text-right">Gross Profit</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {items.map((item) => {
                  const rev = item.totalRevenueIDR ?? item.salePriceIDR * (item.salesCount || 0);
                  const totalCogs = (item.purchasePriceIDR || 0) * (item.salesCount || 0);
                  const grossProfit = rev - totalCogs;
                  const marginPct = rev > 0 ? Math.round((grossProfit / rev) * 100) : null;
                  return (
                    <tr key={item.id} className="hover:bg-slate-50/80">
                      <td className="py-2.5 px-4 font-semibold text-slate-900">{item.name}</td>
                      <td className="py-2.5 px-3 text-slate-600">{item.category}</td>
                      <td className="py-2.5 px-3 text-center font-mono tabular-nums font-bold text-slate-800">
                        {item.salesCount || 0}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700">
                        {formatAccountingPrice(item.salePriceIDR, currency)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-rose-700">
                        {formatAccountingPrice(totalCogs, currency)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-slate-900">
                        {formatAccountingPrice(rev, currency)}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums font-bold text-emerald-700 whitespace-nowrap">
                        {formatAccountingPrice(grossProfit, currency)}
                        {marginPct !== null && (
                          <span className="ml-1.5 text-[10px] font-sans font-semibold text-emerald-600">
                            ({marginPct}%)
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 4. Tax Summary */}
      {reportType === 'tax' && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 max-w-2xl space-y-3 text-xs font-mono tabular-nums">
          <h3 className="font-sans text-sm font-bold text-slate-900 border-b border-slate-200 pb-2">
            Value Added Tax (PPN 11%) Summary
          </h3>
          <div className="flex justify-between py-2 border-b border-slate-100">
            <span className="font-sans text-slate-700">PPN Output Tax (Included in Customer Invoices)</span>
            <span className="font-bold text-emerald-700">{formatAccountingPrice(pnl.outputTaxIDR, currency)}</span>
          </div>
          <div className="flex justify-between py-2 border-b border-slate-100">
            <span className="font-sans text-slate-700">Credited Input Tax (Recorded Vendor Bills)</span>
            <span className="font-bold text-rose-700">-{formatAccountingPrice(pnl.inputTaxIDR, currency)}</span>
          </div>
          <div className="flex justify-between py-2.5 px-3 bg-amber-50 border border-amber-200 rounded-lg font-bold text-amber-900">
            <span className="font-sans">NET PPN TAX PAYABLE</span>
            <span>{formatAccountingPrice(pnl.netTaxPayableIDR, currency)}</span>
          </div>
        </div>
      )}
    </div>
  );
}
