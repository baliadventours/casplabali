import React, { useMemo } from 'react';
import * as Icons from 'lucide-react';
import {
  AccountingCurrency,
  formatAccountingPrice,
  AccountingTransaction,
  AccountingInvoice,
  AccountingBill,
  AccountingBankAccount,
  AccountingItem,
  AccountingRevenueSummary,
} from './accountingTypes';
import { Booking } from '../../../types';

interface AccountingDashboardProps {
  bookings: Booking[];
  transactions: AccountingTransaction[];
  invoices: AccountingInvoice[];
  pendingInvoices?: AccountingInvoice[];
  revenueSummary?: AccountingRevenueSummary;
  bills: AccountingBill[];
  accounts: AccountingBankAccount[];
  items: AccountingItem[];
  currency: AccountingCurrency;
  onNavigateTab: (tab: 'dashboard' | 'sales' | 'purchases' | 'items' | 'banking' | 'reports') => void;
}

export default function AccountingDashboard({
  bookings,
  transactions,
  invoices,
  pendingInvoices = [],
  revenueSummary,
  bills,
  accounts,
  items,
  currency,
  onNavigateTab,
}: AccountingDashboardProps) {
  // 1. Live Sales (Pending Revenue) vs Redeemed Band Net Revenue
  const metrics = useMemo(() => {
    const redeemedGrossIDR =
      revenueSummary?.redeemedGrossIDR ??
      invoices.reduce((sum, inv) => sum + (inv.totalAmountIDR || 0), 0);
    const totalCommissionIDR =
      revenueSummary?.redeemedCommissionIDR ??
      invoices.reduce((sum, inv) => sum + (inv.commissionAmountIDR || 0), 0);
    const netRevenueIDR =
      revenueSummary?.redeemedNetRevenueIDR ??
      invoices.reduce(
        (sum, inv) => sum + (inv.netAmountIDR ?? inv.totalAmountIDR ?? 0),
        0
      );

    const totalSalesGrossIDR =
      revenueSummary?.totalSalesGrossIDR ??
      redeemedGrossIDR + pendingInvoices.reduce((sum, inv) => sum + (inv.totalAmountIDR || 0), 0);
    const pendingRevenueGrossIDR =
      revenueSummary?.pendingRevenueGrossIDR ??
      pendingInvoices.reduce((sum, inv) => sum + (inv.totalAmountIDR || 0), 0);
    const totalBandsCount =
      revenueSummary?.totalBandsCount ?? invoices.length + pendingInvoices.length;
    const redeemedBandsCount = revenueSummary?.redeemedBandsCount ?? invoices.length;
    const pendingBandsCount = revenueSummary?.pendingBandsCount ?? pendingInvoices.length;

    const paidInvoices = invoices.filter((i) => i.status === 'paid');
    const unpaidInvoices = invoices.filter((i) => i.status !== 'paid');

    const unpaidBills = bills.filter((b) => b.status !== 'paid');
    const payablesIDR = unpaidBills.reduce(
      (sum, b) => sum + Math.max(0, (b.amountIDR || 0) - (b.paidAmountIDR || 0)),
      0
    );

    const incomingCashIDR = transactions
      .filter((t) => t.type === 'incoming')
      .reduce((sum, t) => sum + (t.amountIDR || 0), 0);
    const outgoingCashIDR = transactions
      .filter((t) => t.type === 'outgoing')
      .reduce((sum, t) => sum + (t.amountIDR || 0), 0);
    const netLedgerCashIDR = incomingCashIDR - outgoingCashIDR;

    const agentBookingsCount = invoices.filter((i) => Boolean(i.agentName) || (i.commissionAmountIDR || 0) > 0).length;
    const walkInCount = invoices.filter((i) => i.isWalkIn).length;

    const totalCogsIDR = invoices.reduce((sum, inv) => sum + Number(inv.cogsAmountIDR || 0), 0);
    const grossProfitIDR = netRevenueIDR - totalCogsIDR;
    const grossMarginPct =
      netRevenueIDR > 0 ? Math.round((grossProfitIDR / netRevenueIDR) * 1000) / 10 : 0;

    const floatAccount = accounts.find((a) => a.type === 'Prepaid Float');
    const cashlessFloatIDR = floatAccount?.balanceIDR || 0;
    const cashlessInflowsIDR = floatAccount?.incomingIDR || 0;
    const cashlessOutflowsIDR = floatAccount?.outgoingIDR || 0;

    return {
      totalSalesGrossIDR,
      pendingRevenueGrossIDR,
      totalBandsCount,
      redeemedBandsCount,
      pendingBandsCount,
      grossRevenueIDR: redeemedGrossIDR,
      totalCommissionIDR,
      netRevenueIDR,
      totalCogsIDR,
      grossProfitIDR,
      grossMarginPct,
      cashlessFloatIDR,
      cashlessInflowsIDR,
      cashlessOutflowsIDR,
      payablesIDR,
      incomingCashIDR,
      outgoingCashIDR,
      netLedgerCashIDR,
      paidCount: paidInvoices.length,
      unpaidCount: unpaidInvoices.length,
      unpaidBillsCount: unpaidBills.length,
      agentBookingsCount,
      walkInCount,
    };
  }, [invoices, pendingInvoices, revenueSummary, bills, transactions, accounts]);

  // 2. Live Revenue Breakdown by Product Category (from invoice line items & catalog)
  const categoryRevenue = useMemo(() => {
    const map = new Map<string, { category: string; count: number; revenueIDR: number }>();
    invoices.forEach((inv) => {
      inv.items.forEach((line) => {
        const cat = line.category || 'Tour Package';
        const prev = map.get(cat) || { category: cat, count: 0, revenueIDR: 0 };
        prev.count += Number(line.quantity || 1);
        prev.revenueIDR += Number(line.totalPriceIDR || 0);
        map.set(cat, prev);
      });
    });
    return Array.from(map.values()).sort((a, b) => b.revenueIDR - a.revenueIDR);
  }, [invoices]);

  // 3. Live Attribution Breakdown (Agent Referral vs Walk-In vs Direct/OTA)
  const attributionBreakdown = useMemo(() => {
    const groups = {
      agent: { label: 'Agent Referred Bookings', count: 0, grossIDR: 0, commIDR: 0, netIDR: 0 },
      walkIn: { label: 'Walk-In Guests (No Agent)', count: 0, grossIDR: 0, commIDR: 0, netIDR: 0 },
      direct: { label: 'Direct / Website / OTA', count: 0, grossIDR: 0, commIDR: 0, netIDR: 0 },
    };

    invoices.forEach((inv) => {
      const target = inv.isWalkIn
        ? groups.walkIn
        : inv.agentName || (inv.commissionAmountIDR || 0) > 0
        ? groups.agent
        : groups.direct;
      target.count += 1;
      target.grossIDR += inv.totalAmountIDR || 0;
      target.commIDR += inv.commissionAmountIDR || 0;
      target.netIDR += inv.netAmountIDR ?? inv.totalAmountIDR ?? 0;
    });

    return Object.values(groups);
  }, [invoices]);

  return (
    <div className="space-y-5">
      {/* Crisp 6-Card Swiss-Monochrome KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3.5">
        <div
          onClick={() => onNavigateTab('sales')}
          className="bg-white border border-slate-200 rounded-xl p-4 cursor-pointer hover:border-slate-400 transition-colors"
        >
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-xs font-medium text-slate-500">Total Sales</span>
            <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200/70 text-[10px] font-medium">
              Pending
            </span>
          </div>
          <div className="mt-2 text-lg font-bold text-slate-900 tabular-nums whitespace-nowrap truncate">
            {formatAccountingPrice(metrics.totalSalesGrossIDR, currency)}
          </div>
          <div className="mt-1.5 text-xs text-slate-500 tabular-nums">
            {bookings.length} {bookings.length === 1 ? 'booking' : 'bookings'} · {metrics.totalBandsCount} bands
          </div>
        </div>

        <div
          onClick={() => onNavigateTab('sales')}
          className="bg-white border border-slate-200 rounded-xl p-4 cursor-pointer hover:border-slate-400 transition-colors"
        >
          <div className="text-xs font-medium text-slate-500">Pending Revenue</div>
          <div className="mt-2 text-lg font-bold text-amber-700 tabular-nums whitespace-nowrap truncate">
            {formatAccountingPrice(metrics.pendingRevenueGrossIDR, currency)}
          </div>
          <div className="mt-1.5 text-xs text-slate-500 tabular-nums">
            {metrics.pendingBandsCount} unredeemed / &lt;1d no-show
          </div>
        </div>

        <div
          onClick={() => onNavigateTab('sales')}
          className="bg-white border border-slate-900 rounded-xl p-4 cursor-pointer hover:bg-slate-50/60 transition-colors"
        >
          <div className="text-xs font-medium text-slate-600">Net Revenue</div>
          <div className="mt-2 text-lg font-bold text-emerald-700 tabular-nums whitespace-nowrap truncate">
            {formatAccountingPrice(metrics.netRevenueIDR, currency)}
          </div>
          <div className="mt-1.5 text-xs text-slate-500 tabular-nums">
            {metrics.redeemedBandsCount}/{metrics.totalBandsCount} redeemed or +1d no-show
          </div>
        </div>

        <div
          onClick={() => onNavigateTab('purchases')}
          className="bg-white border border-slate-200 rounded-xl p-4 cursor-pointer hover:border-slate-400 transition-colors"
        >
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-xs font-medium text-slate-500">Agent Commissions</span>
            {Number(revenueSummary?.pendingCommissionIDR || 0) > 0 && (
              <span
                className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200/70 text-[10px] font-medium"
                title="Pending commission held until band is redeemed or +1 day after no-show"
              >
                +{formatAccountingPrice(revenueSummary?.pendingCommissionIDR || 0, currency)} pending
              </span>
            )}
          </div>
          <div className="mt-2 text-lg font-bold text-slate-900 tabular-nums whitespace-nowrap truncate">
            {formatAccountingPrice(metrics.totalCommissionIDR, currency)}
          </div>
          <div className="mt-1.5 text-xs text-slate-500 tabular-nums">
            {metrics.agentBookingsCount} earned (redeemed / +1d no-show)
          </div>
        </div>

        <div
          onClick={() => onNavigateTab('purchases')}
          className="bg-white border border-slate-200 rounded-xl p-4 cursor-pointer hover:border-slate-400 transition-colors"
        >
          <div className="text-xs font-medium text-slate-500">Payables &amp; Bills</div>
          <div className="mt-2 text-lg font-bold text-slate-900 tabular-nums whitespace-nowrap truncate">
            {formatAccountingPrice(metrics.payablesIDR, currency)}
          </div>
          <div className="mt-1.5 text-xs text-slate-500 tabular-nums">
            {metrics.unpaidBillsCount} open {metrics.unpaidBillsCount === 1 ? 'payable' : 'payables'}
          </div>
        </div>

        <div
          onClick={() => onNavigateTab('banking')}
          className="bg-white border border-slate-200 rounded-xl p-4 cursor-pointer hover:border-slate-400 transition-colors"
        >
          <div className="text-xs font-medium text-slate-500">Ledger Net Cash</div>
          <div className="mt-2 text-lg font-bold text-slate-900 tabular-nums whitespace-nowrap truncate">
            {formatAccountingPrice(metrics.netLedgerCashIDR, currency)}
          </div>
          <div className="mt-1.5 text-xs text-slate-500 tabular-nums">
            {transactions.length} reconciled {transactions.length === 1 ? 'entry' : 'entries'}
          </div>
        </div>
      </div>

      {/* Executive Margin & Cashless Float Reconciliation Strip */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
        <div
          onClick={() => onNavigateTab('reports')}
          className="bg-white border border-slate-200 rounded-xl px-4 py-3.5 flex items-center justify-between gap-4 cursor-pointer hover:border-slate-400 transition-colors"
        >
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-xs font-medium text-slate-600">Gross Profit (after COGS)</span>
              <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200/70 text-[10px] font-semibold tabular-nums">
                {metrics.grossMarginPct.toFixed(1)}% margin
              </span>
            </div>
            <div className="mt-1 text-lg font-bold text-slate-900 tabular-nums whitespace-nowrap">
              {formatAccountingPrice(metrics.grossProfitIDR, currency)}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500 tabular-nums">
              Net Revenue {formatAccountingPrice(metrics.netRevenueIDR, currency)} − COGS{' '}
              {formatAccountingPrice(metrics.totalCogsIDR, currency)}
            </div>
          </div>
          <span className="text-xs font-medium text-slate-600 shrink-0">P&amp;L &amp; Margins →</span>
        </div>

        <div
          onClick={() => onNavigateTab('banking')}
          className="bg-white border border-slate-200 rounded-xl px-4 py-3.5 flex items-center justify-between gap-4 cursor-pointer hover:border-slate-400 transition-colors"
        >
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-xs font-medium text-slate-600">Guest Cashless Float Liability</span>
              <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200/80 text-[10px] font-medium">
                Unspent NFC Coins
              </span>
            </div>
            <div className="mt-1 text-lg font-bold text-slate-900 tabular-nums whitespace-nowrap">
              {formatAccountingPrice(metrics.cashlessFloatIDR, currency)}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500 tabular-nums">
              Top-Ups {formatAccountingPrice(metrics.cashlessInflowsIDR, currency)} · Spent/Refunded{' '}
              {formatAccountingPrice(metrics.cashlessOutflowsIDR, currency)}
            </div>
          </div>
          <span className="text-xs font-medium text-slate-600 shrink-0">Float Ledger →</span>
        </div>
      </div>

      {/* Middle Row: Attribution & Commission Summary + Product Category Performance */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Channel & Agent Attribution Table */}
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
            <div>
              <h2 className="text-xs font-semibold text-slate-900">
                Booking Source &amp; Commission Split
              </h2>
              <p className="text-[11px] text-slate-500">
                Redeemed band net revenue by channel
              </p>
            </div>
            <button
              onClick={() => onNavigateTab('sales')}
              className="text-xs font-medium text-slate-700 hover:text-slate-950 cursor-pointer"
            >
              All Invoices →
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs tabular-nums">
              <thead>
                <tr className="bg-slate-50/80 border-b border-slate-200 text-[11px] font-medium text-slate-500">
                  <th className="py-2.5 px-4">Channel</th>
                  <th className="py-2.5 px-3 text-right">Bands</th>
                  <th className="py-2.5 px-3 text-right">Gross</th>
                  <th className="py-2.5 px-3 text-right">Commission</th>
                  <th className="py-2.5 px-4 text-right">Net Revenue</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {attributionBreakdown.map((row) => (
                  <tr key={row.label} className="hover:bg-slate-50/70">
                    <td className="py-2.5 px-4 font-medium text-slate-800">{row.label}</td>
                    <td className="py-2.5 px-3 text-right text-slate-600">{row.count}</td>
                    <td className="py-2.5 px-3 text-right text-slate-900 whitespace-nowrap">
                      {formatAccountingPrice(row.grossIDR, currency)}
                    </td>
                    <td className="py-2.5 px-3 text-right text-slate-500 whitespace-nowrap">
                      {row.commIDR > 0 ? `-${formatAccountingPrice(row.commIDR, currency)}` : '—'}
                    </td>
                    <td className="py-2.5 px-4 text-right font-semibold text-slate-900 whitespace-nowrap">
                      {formatAccountingPrice(row.netIDR, currency)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Revenue by Product Category */}
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
            <div>
              <h2 className="text-xs font-semibold text-slate-900">
                Revenue by Product Category
              </h2>
              <p className="text-[11px] text-slate-500">
                Tours, Activities, Meals, Rentals & Merchandise ({items.length} items)
              </p>
            </div>
            <button
              onClick={() => onNavigateTab('items')}
              className="text-xs font-semibold text-primary hover:text-primary-hover cursor-pointer"
            >
              Catalog →
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs tabular-nums">
              <thead>
                <tr className="bg-slate-50/80 border-b border-slate-200 text-[11px] font-medium uppercase tracking-wider text-slate-500">
                  <th className="py-2.5 px-4">Category</th>
                  <th className="py-2.5 px-3 text-right">Units Sold</th>
                  <th className="py-2.5 px-4 text-right">Gross Revenue</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {categoryRevenue.length > 0 ? (
                  categoryRevenue.map((cat) => (
                    <tr key={cat.category} className="hover:bg-slate-50/70">
                      <td className="py-2.5 px-4 font-medium text-slate-800">{cat.category}</td>
                      <td className="py-2.5 px-3 text-right font-mono text-slate-600">{cat.count}</td>
                      <td className="py-2.5 px-4 text-right font-mono font-semibold text-slate-900 whitespace-nowrap">
                        {formatAccountingPrice(cat.revenueIDR, currency)}
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={3} className="py-6 text-center text-slate-400 text-xs">
                      No booked product lines yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Bottom Row: Recent Invoices & Bank Accounts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Recent Redeemed Band Settlements */}
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
            <h2 className="text-xs font-semibold text-slate-900">
              Latest Redeemed Band Revenue
            </h2>
            <button
              onClick={() => onNavigateTab('sales')}
              className="text-xs font-semibold text-primary hover:text-primary-hover cursor-pointer"
            >
              View All ({invoices.length})
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs tabular-nums">
              <thead>
                <tr className="bg-slate-50/80 border-b border-slate-200 text-[11px] font-medium uppercase tracking-wider text-slate-500">
                  <th className="py-2.5 px-3">Guest &amp; Band</th>
                  <th className="py-2.5 px-3">Source</th>
                  <th className="py-2.5 px-3 text-right">Band Value</th>
                  <th className="py-2.5 px-3 text-right">Comm</th>
                  <th className="py-2.5 px-3 text-right">Net</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {invoices.slice(0, 6).map((inv) => (
                  <tr key={inv.id} className="hover:bg-slate-50/70">
                    <td className="py-2.5 px-3">
                      <span className="font-medium text-slate-900 block truncate max-w-[150px]">
                        {inv.customerName}
                      </span>
                      <span className="font-mono text-[10px] text-slate-500">
                        {inv.bandCode || inv.invoiceNumber}{inv.slotLabel ? ` · ${inv.slotLabel}` : ''}
                      </span>
                    </td>
                    <td className="py-2.5 px-3">
                      <span className="text-[11px] text-slate-600 truncate block max-w-[125px]">
                        {inv.bookingSource}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono text-slate-700 whitespace-nowrap">
                      {formatAccountingPrice(inv.totalAmountIDR, currency)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono text-slate-500 whitespace-nowrap">
                      {(inv.commissionAmountIDR || 0) > 0
                        ? `-${formatAccountingPrice(inv.commissionAmountIDR || 0, currency)}`
                        : '—'}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono font-semibold text-emerald-700 whitespace-nowrap">
                      {formatAccountingPrice(inv.netAmountIDR ?? inv.totalAmountIDR, currency)}
                    </td>
                  </tr>
                ))}
                {invoices.length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-6 text-center text-slate-400 text-xs">
                      No redeemed bands yet — active sales remain in Pending Revenue.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Account Balances */}
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
            <h2 className="text-xs font-semibold text-slate-900">
              Bank & Clearing Accounts
            </h2>
            <button
              onClick={() => onNavigateTab('banking')}
              className="text-xs font-semibold text-primary hover:text-primary-hover cursor-pointer"
            >
              Ledger & Journals →
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs tabular-nums">
              <thead>
                <tr className="bg-slate-50/80 border-b border-slate-200 text-[11px] font-medium uppercase tracking-wider text-slate-500">
                  <th className="py-2.5 px-4">Account Name</th>
                  <th className="py-2.5 px-3">Type</th>
                  <th className="py-2.5 px-3 text-right">Inflows</th>
                  <th className="py-2.5 px-3 text-right">Outflows</th>
                  <th className="py-2.5 px-4 text-right">Net Balance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {accounts.map((acc) => (
                  <tr key={acc.id} className="hover:bg-slate-50/70">
                    <td className="py-2.5 px-4">
                      <span className="font-medium text-slate-900 block">{acc.name}</span>
                      <span className="font-mono text-[10px] text-slate-400">{acc.accountNumber}</span>
                    </td>
                    <td className="py-2.5 px-3 text-[11px] text-slate-500">{acc.type}</td>
                    <td className="py-2.5 px-3 text-right font-mono text-emerald-700 whitespace-nowrap">
                      {formatAccountingPrice(acc.incomingIDR, currency)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono text-rose-700 whitespace-nowrap">
                      {formatAccountingPrice(acc.outgoingIDR, currency)}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono font-semibold text-slate-900 whitespace-nowrap">
                      {formatAccountingPrice(acc.balanceIDR, currency)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
