export type AccountingProductCategory =
  | 'Tour Package'
  | 'Activity'
  | 'Meal'
  | 'Rental'
  | 'Merchandise'
  | 'Add-On / Custom';

export interface AccountingItem {
  id: string;
  code: string;
  name: string;
  category: AccountingProductCategory;
  salePriceIDR: number;
  salePriceUSD: number;
  purchasePriceIDR: number; // Cost of sales / COGS
  taxRatePercent: number;
  salesCount: number;
  totalRevenueIDR?: number;
  isActive: boolean;
  description?: string;
  sourceId?: string;
  sourceCollection?: 'tours' | 'activities' | 'meals' | 'rentals' | 'merchandise' | 'globalAddOns' | 'accounting_items';
  stockCount?: number;
}

export interface AccountingInvoice {
  id: string;
  invoiceNumber: string;
  bookingId?: string;
  bandBookingId?: string;
  bandCode?: string;
  slotLabel?: string;
  revenueStatus?: 'redeemed' | 'no_show_recognized' | 'no_show_pending' | 'pending_revenue';
  recognitionLabel?: string;
  unlockDate?: string;
  bookingTotalIDR?: number;
  redeemedBandsCount?: number;
  totalBandsCount?: number;
  customerId?: string;
  customerName: string;
  customerEmail: string;
  phone?: string;
  country?: string;
  date: string;
  dueDate: string;
  status: 'paid' | 'open' | 'overdue';
  items: {
    itemId: string;
    category?: string;
    description: string;
    quantity: number;
    unitPriceIDR: number;
    totalPriceIDR: number;
  }[];
  subtotalIDR: number;
  taxAmountIDR: number;
  totalAmountIDR: number;
  isWalkIn?: boolean;
  agentId?: string | null;
  agentName?: string | null;
  commissionPercent?: number;
  commissionAmountIDR?: number;
  cogsAmountIDR?: number;
  netAmountIDR?: number;
  paymentMethod: string;
  bookingSource: string;
}

export interface AccountingRevenueSummary {
  totalSalesGrossIDR: number;
  totalSalesCommissionIDR: number;
  totalSalesNetIDR: number;
  totalBookingsCount: number;
  totalBandsCount: number;
  redeemedGrossIDR: number;
  redeemedCommissionIDR: number;
  redeemedNetRevenueIDR: number;
  redeemedBandsCount: number;
  noShowRecognizedBandsCount?: number;
  noShowPendingBandsCount?: number;
  pendingRevenueGrossIDR: number;
  pendingCommissionIDR?: number;
  pendingRevenueNetIDR: number;
  pendingBandsCount: number;
}

export interface AccountingBill {
  id: string;
  billNumber: string;
  vendorName: string;
  vendorCategory:
    | 'Agent Commission'
    | 'Supplier & Operator'
    | 'Fleet & Transport'
    | 'Food & Beverage Cost'
    | 'Equipment & Maintenance'
    | 'General & Administrative';
  date: string;
  dueDate: string;
  status: 'paid' | 'open' | 'overdue';
  description: string;
  amountIDR: number;
  paidAmountIDR: number;
  bookingId?: string;
  customerId?: string;
  agentId?: string | null;
  commissionPercent?: number;
  grossBookingIDR?: number;
}

export interface AccountingTransaction {
  id: string;
  date: string;
  account: string;
  category: string;
  description: string;
  reference: string;
  type: 'incoming' | 'outgoing';
  amountIDR: number;
  grossAmountIDR?: number;
  commissionPercent?: number;
  commissionAmountIDR?: number;
  bookingId?: string;
  customerId?: string;
  agentId?: string | null;
  agentName?: string | null;
  status: 'reconciled' | 'pending';
  sourceModule?: 'Booking' | 'RFID_Wallet' | 'Manual_Bill' | 'POS' | 'Commission_Settlement';
}

export interface AccountingJournalLine {
  accountCode: string;
  accountName: string;
  debitIDR: number;
  creditIDR: number;
}

export interface AccountingJournalEntry {
  id: string;
  bookingId?: string;
  customerId?: string;
  customerName?: string;
  date: string;
  description: string;
  type?: string;
  grossAmount?: number;
  grossAmountIDR: number;
  commissionPercent?: number;
  commissionAmountIDR?: number;
  netAmountIDR: number;
  agentId?: string | null;
  agentName?: string | null;
  isWalkIn?: boolean;
  paymentMethod?: string;
  status: string;
  lines?: AccountingJournalLine[];
}

export interface AccountingBankAccount {
  id: string;
  name: string;
  bankName: string;
  accountNumber: string;
  type: 'Bank' | 'Cash' | 'Prepaid Float' | 'Clearing';
  balanceIDR: number;
  incomingIDR: number;
  outgoingIDR: number;
  txCount: number;
  currency: 'IDR' | 'USD';
}

export type AccountingCurrency = 'IDR' | 'USD' | 'EUR' | 'AUD' | 'GBP' | 'SGD' | string;

export function getDefaultAccountingCurrency(): string {
  if (typeof window === 'undefined') return 'IDR';
  return (
    localStorage.getItem('site_default_currency') ||
    localStorage.getItem('preferred_currency') ||
    'IDR'
  ).toUpperCase();
}

export function toIDR(amount: number): number {
  const num = Number(amount || 0);
  if (num === 0) return 0;
  const activeCurr = getDefaultAccountingCurrency();
  // If the system currency is already IDR, keep exact values as entered
  if (activeCurr === 'IDR') {
    return Math.round(num);
  }
  return Math.round(num);
}

const ACCOUNTING_SYMBOLS: Record<string, string> = {
  IDR: 'Rp',
  USD: '$',
  EUR: '€',
  GBP: '£',
  AUD: 'A$',
  SGD: 'S$',
  CAD: 'C$',
  JPY: '¥',
};

export function formatAccountingPrice(amount: number, currency?: AccountingCurrency): string {
  const safeAmount = Number(amount || 0);
  const code = (currency || getDefaultAccountingCurrency() || 'IDR').toUpperCase();
  const siteBase = getDefaultAccountingCurrency();

  let displayValue = safeAmount;
  if (code !== siteBase) {
    if (siteBase === 'IDR' && code === 'USD') {
      displayValue = safeAmount / 15500;
    } else if (siteBase === 'USD' && code === 'IDR') {
      displayValue = safeAmount * 15500;
    }
  }

  if (code === 'IDR') {
    return `Rp\u00A0${new Intl.NumberFormat('id-ID', {
      minimumFractionDigits: 0,
      maximumFractionDigits: 0,
    }).format(Math.round(displayValue))}`;
  }

  const symbol = ACCOUNTING_SYMBOLS[code] || '$';
  return `${symbol}${new Intl.NumberFormat('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(displayValue)}`;
}

export function formatAccountingPriceWithCents(amount: number, currency?: AccountingCurrency): string {
  return formatAccountingPrice(amount, currency);
}
