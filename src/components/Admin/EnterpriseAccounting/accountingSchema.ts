export type AccountingSectionId =
  | 'acc-dashboard'
  | 'acc-gl'
  | 'acc-cashbank'
  | 'acc-sales-ar'
  | 'acc-purchases-ap'
  | 'acc-inventory'
  | 'acc-fixed-assets'
  | 'acc-tax'
  | 'acc-reports'
  | 'acc-settings';

export const ACCOUNTING_SECTION_IDS: AccountingSectionId[] = [
  'acc-dashboard',
  'acc-gl',
  'acc-cashbank',
  'acc-sales-ar',
  'acc-purchases-ap',
  'acc-inventory',
  'acc-fixed-assets',
  'acc-tax',
  'acc-reports',
  'acc-settings',
];

export function isAccountingSectionId(id: string): id is AccountingSectionId {
  return (ACCOUNTING_SECTION_IDS as string[]).includes(id);
}

export interface AccountingNavSectionMeta {
  id: AccountingSectionId;
  number: string;
  label: string;
  shortLabel: string;
  subtitle: string;
}

export const ACCOUNTING_NAV_SECTIONS: AccountingNavSectionMeta[] = [
  {
    id: 'acc-dashboard',
    number: '1',
    label: 'Dashboard',
    shortLabel: 'Dashboard',
    subtitle: 'Financial Summary, Reminders & Quick Financial Ratios',
  },
  {
    id: 'acc-gl',
    number: '2',
    label: 'General Ledger',
    shortLabel: 'General Ledger',
    subtitle: 'Chart of Accounts, Journal Vouchers, Currencies, Budgeting & Period End',
  },
  {
    id: 'acc-cashbank',
    number: '3',
    label: 'Cash & Bank',
    shortLabel: 'Cash & Bank',
    subtitle: 'Other Deposit, Other Payment, Inter-Account Transfer & Bank Reconciliation',
  },
  {
    id: 'acc-sales-ar',
    number: '4',
    label: 'Sales & AR',
    shortLabel: 'Sales & AR',
    subtitle: 'Customers, Quotations, Orders, Delivery, Sales Invoices, Receipts & Credit Memos',
  },
  {
    id: 'acc-purchases-ap',
    number: '5',
    label: 'Purchases & AP',
    shortLabel: 'Purchases & AP',
    subtitle: 'Vendors, Requisitions, POs, Receiving, Purchase Invoices, Payments & Debit Memos',
  },
  {
    id: 'acc-inventory',
    number: '6',
    label: 'Inventory',
    shortLabel: 'Inventory',
    subtitle: 'Stock Items, Adjustments, Warehouse Transfers & Job Costing / Assembly',
  },
  {
    id: 'acc-fixed-assets',
    number: '7',
    label: 'Fixed Assets',
    shortLabel: 'Fixed Assets',
    subtitle: 'Asset Register, Fiscal Tax Categories, Depreciation Schedule & Disposal',
  },
  {
    id: 'acc-tax',
    number: '8',
    label: 'Indonesian Taxation',
    shortLabel: 'Indonesian Tax',
    subtitle: 'e-Faktur PPN 11%, Income Tax Withholding (PPh 21/23/4(2)) & SPT Masa',
  },
  {
    id: 'acc-reports',
    number: '9',
    label: 'Reports',
    shortLabel: 'Reports',
    subtitle: 'Core Financial Statements, General Ledger Reports & Operational Analytics',
  },
  {
    id: 'acc-settings',
    number: '10',
    label: 'Settings & Utilities',
    shortLabel: 'Acc. Settings',
    subtitle: 'Company Profile, Roles & Permissions, Default Accounts & Audit Trail',
  },
];

export type CoaAccountCategory =
  | 'ASSET'
  | 'LIABILITY'
  | 'EQUITY'
  | 'REVENUE'
  | 'COGS'
  | 'EXPENSE';

export interface CoaAccountDoc {
  id: string;
  code: string;
  name: string;
  category: CoaAccountCategory;
  subCategory: string;
  divisionCode: '00' | '01' | '02' | '03' | '04';
  openingBalanceIDR: number;
  isSystem?: boolean;
  isActive: boolean;
}

export interface JournalLineItem {
  accountCode: string;
  accountName: string;
  divisionCode: string;
  debit: number;
  credit: number;
  memo?: string;
}

export interface JournalVoucherDoc {
  id: string;
  voucherNo: string;
  date: string;
  reference: string;
  description: string;
  sourceModule: string;
  lines: JournalLineItem[];
  totalDebit: number;
  totalCredit: number;
  status: 'POSTED' | 'DRAFT';
  createdBy?: string;
  createdAt?: any;
}

export interface CurrencyRateDoc {
  id: string;
  code: string;
  name: string;
  symbol: string;
  rateToIDR: number;
  isBase?: boolean;
  updatedAt?: string;
}

export interface BudgetLineDoc {
  id: string;
  period: string; // e.g. '2026-12'
  accountCode: string;
  accountName: string;
  divisionCode: string;
  budgetAmountIDR: number;
  notes?: string;
}

export type AccountingBudgetDoc = BudgetLineDoc;

export interface CashBankVoucherDoc {
  id: string;
  voucherNo: string;
  voucherType: 'OTHER_DEPOSIT' | 'OTHER_PAYMENT' | 'TRANSFER';
  date: string;
  fromAccountCode: string;
  fromAccountName: string;
  toAccountCode: string;
  toAccountName: string;
  counterparty: string;
  amountIDR: number;
  paymentRef: string;
  memo: string;
  reconciled: boolean;
  reconciledDate?: string;
  createdBy?: string;
}

export type TradeDocType =
  | 'SALES_QUOTATION'
  | 'SALES_ORDER'
  | 'DELIVERY_ORDER'
  | 'SALES_INVOICE'
  | 'CUSTOMER_RECEIPT'
  | 'SALES_RETURN'
  | 'PURCHASE_REQUISITION'
  | 'PURCHASE_ORDER'
  | 'RECEIVE_ITEMS'
  | 'PURCHASE_INVOICE'
  | 'VENDOR_PAYMENT'
  | 'PURCHASE_RETURN';

export interface TradeDocumentDoc {
  id: string;
  docNumber: string;
  docType: TradeDocType;
  side: 'AR' | 'AP';
  date: string;
  dueDate?: string;
  partyName: string;
  partyEmail?: string;
  partyNpwp?: string;
  divisionCode: '00' | '01' | '02' | '03' | '04';
  referenceDocNo?: string;
  itemSummary: string;
  subtotalIDR: number;
  taxPct: number;
  taxAmountIDR: number;
  pphPct?: number;
  pphAmountIDR?: number;
  totalIDR: number;
  paidAmountIDR: number;
  status: 'DRAFT' | 'OPEN' | 'PARTIAL' | 'PAID' | 'CLOSED' | 'CANCELLED';
  notes?: string;
  createdBy?: string;
}

export interface InventoryItemDoc {
  id: string;
  sku: string;
  name: string;
  category: 'F&B Ingredients' | 'Watersport Gear' | 'Boat Spares' | 'Merchandise' | 'Consumables';
  warehouse: 'Sanur Harbor' | 'Nusa Penida Beach Club' | 'Boat Workshop' | 'Main Kitchen';
  unit: string;
  stockQty: number;
  reorderLevel: number;
  unitCostIDR: number;
  sellPriceIDR: number;
  isAssembly?: boolean;
  assemblyNotes?: string;
}

export interface InventoryMoveDoc {
  id: string;
  moveNo: string;
  moveType: 'ADJUSTMENT' | 'TRANSFER' | 'ASSEMBLY';
  date: string;
  itemId: string;
  itemName: string;
  qtyDelta: number;
  unitCostIDR: number;
  totalCostIDR: number;
  fromWarehouse?: string;
  toWarehouse?: string;
  reason: string;
  createdBy?: string;
}

export interface TaxRecordDoc {
  id: string;
  taxType: 'E_FAKTUR' | 'PPH_21' | 'PPH_23' | 'PPH_4_2' | 'SPT_MASA';
  taxPeriod: string; // YYYY-MM
  docNo: string; // NSFP or Bukti Potong or NTPN
  direction?: 'KELUARAN' | 'MASUKAN' | 'WITHHOLDING' | 'FILING';
  counterpartyName: string;
  counterpartyNpwp: string;
  taxBaseIDR: number;
  taxRatePct: number;
  taxAmountIDR: number;
  billingCode?: string;
  ntpn?: string;
  status: 'DRAFT' | 'APPROVED' | 'REPORTED' | 'PAID';
  notes?: string;
}

export interface AccountingSettingsDoc {
  companyName: string;
  npwp: string;
  isPkp: boolean;
  pkpNumber: string;
  fiscalYearStartMonth: number;
  baseCurrency: string;
  address: string;
  lockedThroughPeriod: string; // YYYY-MM
  ledgerResetAt?: string; // ISO timestamp of last accounting clean/reset to 0
  defaultAccounts: {
    cashAccount: string;
    bankAccount: string;
    arAccount: string;
    apAccount: string;
    salesBoatAccount: string;
    salesFnbAccount: string;
    salesWatersportAccount: string;
    salesTourAccount: string;
    cogsAccount: string;
    inventoryAccount: string;
    ppnKeluaranAccount: string;
    ppnMasukanAccount: string;
    pphPayableAccount: string;
    retainedEarningsAccount: string;
  };
}

export const DEFAULT_ACCOUNTING_SETTINGS: AccountingSettingsDoc = {
  companyName: 'PT Caspla Bali Wisata',
  npwp: '09.482.115.6-904.000',
  isPkp: true,
  pkpNumber: 'S-1284PKP/WPJ.17/KP.0403/2025',
  fiscalYearStartMonth: 1,
  baseCurrency: 'IDR',
  address: 'Jl. Hang Tuah No. 46, Sanur, Denpasar Selatan, Bali 80227',
  lockedThroughPeriod: '',
  ledgerResetAt: '',
  defaultAccounts: {
    cashAccount: '1-00-01',
    bankAccount: '1-00-02',
    arAccount: '1-00-04',
    apAccount: '2-00-01',
    salesBoatAccount: '4-01-01',
    salesFnbAccount: '4-02-01',
    salesWatersportAccount: '4-03-01',
    salesTourAccount: '4-04-01',
    cogsAccount: '5-02-01',
    inventoryAccount: '1-02-01',
    ppnKeluaranAccount: '2-00-03',
    ppnMasukanAccount: '1-00-06',
    pphPayableAccount: '2-00-04',
    retainedEarningsAccount: '3-00-02',
  },
};

export const DEFAULT_INDONESIAN_COA: CoaAccountDoc[] = [
  { id: 'coa_1_00_01', code: '1-00-01', name: 'Kas Operasional (Cash on Hand)', category: 'ASSET', subCategory: 'Cash & Bank', divisionCode: '00', openingBalanceIDR: 0, isSystem: true, isActive: true },
  { id: 'coa_1_00_02', code: '1-00-02', name: 'Bank BCA Operasional', category: 'ASSET', subCategory: 'Cash & Bank', divisionCode: '00', openingBalanceIDR: 0, isSystem: true, isActive: true },
  { id: 'coa_1_00_03', code: '1-00-03', name: 'Bank Mandiri Settlement OTA', category: 'ASSET', subCategory: 'Cash & Bank', divisionCode: '00', openingBalanceIDR: 0, isSystem: true, isActive: true },
  { id: 'coa_1_00_04', code: '1-00-04', name: 'Piutang Usaha & Agent (Accounts Receivable)', category: 'ASSET', subCategory: 'Accounts Receivable', divisionCode: '00', openingBalanceIDR: 0, isSystem: true, isActive: true },
  { id: 'coa_1_00_06', code: '1-00-06', name: 'PPN Masukan (Input VAT 11%)', category: 'ASSET', subCategory: 'Prepaid Tax', divisionCode: '00', openingBalanceIDR: 0, isSystem: true, isActive: true },
  { id: 'coa_1_02_01', code: '1-02-01', name: 'Persediaan F&B, Gear & Sparepart', category: 'ASSET', subCategory: 'Inventory', divisionCode: '02', openingBalanceIDR: 0, isSystem: true, isActive: true },
  { id: 'coa_1_01_10', code: '1-01-10', name: 'Aset Tetap — Armada Kapal & Watersport', category: 'ASSET', subCategory: 'Fixed Assets', divisionCode: '01', openingBalanceIDR: 0, isSystem: true, isActive: true },
  { id: 'coa_1_01_11', code: '1-01-11', name: 'Akumulasi Penyusutan Aset Tetap', category: 'ASSET', subCategory: 'Accumulated Depreciation', divisionCode: '00', openingBalanceIDR: 0, isSystem: true, isActive: true },
  { id: 'coa_2_00_01', code: '2-00-01', name: 'Utang Usaha & Vendor (Accounts Payable)', category: 'LIABILITY', subCategory: 'Accounts Payable', divisionCode: '00', openingBalanceIDR: 0, isSystem: true, isActive: true },
  { id: 'coa_2_00_02', code: '2-00-02', name: 'Deposit Gelang NFC Tamu (Unearned Points)', category: 'LIABILITY', subCategory: 'Customer Deposit', divisionCode: '00', openingBalanceIDR: 0, isSystem: true, isActive: true },
  { id: 'coa_2_00_03', code: '2-00-03', name: 'PPN Keluaran (Output VAT 11%)', category: 'LIABILITY', subCategory: 'Tax Payable', divisionCode: '00', openingBalanceIDR: 0, isSystem: true, isActive: true },
  { id: 'coa_2_00_04', code: '2-00-04', name: 'Utang PPh 21 / 23 / 4(2)', category: 'LIABILITY', subCategory: 'Tax Payable', divisionCode: '00', openingBalanceIDR: 0, isSystem: true, isActive: true },
  { id: 'coa_2_00_05', code: '2-00-05', name: 'Pendapatan Diterima di Muka (Unearned Package & POS)', category: 'LIABILITY', subCategory: 'Unearned Revenue', divisionCode: '00', openingBalanceIDR: 0, isSystem: true, isActive: true },
  { id: 'coa_2_00_06', code: '2-00-06', name: 'Utang Komisi Agent (Commission Payable)', category: 'LIABILITY', subCategory: 'Agent Commission Payable', divisionCode: '00', openingBalanceIDR: 0, isSystem: true, isActive: true },
  { id: 'coa_3_00_01', code: '3-00-01', name: 'Modal Disetor (Paid-In Capital)', category: 'EQUITY', subCategory: 'Capital', divisionCode: '00', openingBalanceIDR: 0, isSystem: true, isActive: true },
  { id: 'coa_3_00_02', code: '3-00-02', name: 'Laba Ditahan (Retained Earnings)', category: 'EQUITY', subCategory: 'Retained Earnings', divisionCode: '00', openingBalanceIDR: 0, isSystem: true, isActive: true },
  { id: 'coa_4_01_01', code: '4-01-01', name: 'Pendapatan Divisi Boat & Fastboat', category: 'REVENUE', subCategory: 'Operating Revenue', divisionCode: '01', openingBalanceIDR: 0, isSystem: true, isActive: true },
  { id: 'coa_4_02_01', code: '4-02-01', name: 'Pendapatan Divisi F&B / Restoran', category: 'REVENUE', subCategory: 'Operating Revenue', divisionCode: '02', openingBalanceIDR: 0, isSystem: true, isActive: true },
  { id: 'coa_4_03_01', code: '4-03-01', name: 'Pendapatan Divisi Watersport', category: 'REVENUE', subCategory: 'Operating Revenue', divisionCode: '03', openingBalanceIDR: 0, isSystem: true, isActive: true },
  { id: 'coa_4_04_01', code: '4-04-01', name: 'Pendapatan Divisi Tour & Package', category: 'REVENUE', subCategory: 'Operating Revenue', divisionCode: '04', openingBalanceIDR: 0, isSystem: true, isActive: true },
  { id: 'coa_5_01_01', code: '5-01-01', name: 'HPP BBM Kapal & Retribusi Pelabuhan', category: 'COGS', subCategory: 'Direct Cost', divisionCode: '01', openingBalanceIDR: 0, isSystem: true, isActive: true },
  { id: 'coa_5_02_01', code: '5-02-01', name: 'HPP Bahan Baku F&B & Buffet', category: 'COGS', subCategory: 'Direct Cost', divisionCode: '02', openingBalanceIDR: 0, isSystem: true, isActive: true },
  { id: 'coa_5_03_01', code: '5-03-01', name: 'HPP Operasional Watersport & Instruktur', category: 'COGS', subCategory: 'Direct Cost', divisionCode: '03', openingBalanceIDR: 0, isSystem: true, isActive: true },
  { id: 'coa_5_04_01', code: '5-04-01', name: 'Komisi Agent & Biaya Transport Tour', category: 'COGS', subCategory: 'Direct Cost', divisionCode: '04', openingBalanceIDR: 0, isSystem: true, isActive: true },
  { id: 'coa_6_00_01', code: '6-00-01', name: 'Beban Gaji & Tunjangan Karyawan', category: 'EXPENSE', subCategory: 'Operating Expense', divisionCode: '00', openingBalanceIDR: 0, isSystem: true, isActive: true },
  { id: 'coa_6_00_02', code: '6-00-02', name: 'Beban Pemeliharaan Armada & Peralatan', category: 'EXPENSE', subCategory: 'Operating Expense', divisionCode: '01', openingBalanceIDR: 0, isSystem: true, isActive: true },
  { id: 'coa_6_00_03', code: '6-00-03', name: 'Beban Penyusutan Aset Tetap', category: 'EXPENSE', subCategory: 'Depreciation Expense', divisionCode: '00', openingBalanceIDR: 0, isSystem: true, isActive: true },
  { id: 'coa_6_00_04', code: '6-00-04', name: 'Beban Pemasaran, OTA & Administrasi', category: 'EXPENSE', subCategory: 'Operating Expense', divisionCode: '00', openingBalanceIDR: 0, isSystem: true, isActive: true },
];

export const DEFAULT_CURRENCIES: CurrencyRateDoc[] = [
  { id: 'cur_idr', code: 'IDR', name: 'Indonesian Rupiah', symbol: 'Rp', rateToIDR: 1, isBase: true, updatedAt: 'Base' },
  { id: 'cur_usd', code: 'USD', name: 'US Dollar', symbol: '$', rateToIDR: 15850, updatedAt: 'BI Kurs Tengah' },
  { id: 'cur_aud', code: 'AUD', name: 'Australian Dollar', symbol: 'A$', rateToIDR: 10350, updatedAt: 'BI Kurs Tengah' },
  { id: 'cur_eur', code: 'EUR', name: 'Euro', symbol: '€', rateToIDR: 16900, updatedAt: 'BI Kurs Tengah' },
  { id: 'cur_sgd', code: 'SGD', name: 'Singapore Dollar', symbol: 'S$', rateToIDR: 11850, updatedAt: 'BI Kurs Tengah' },
];

export const INDONESIAN_ASSET_TAX_CATEGORIES = [
  {
    group: 'Kelompok 1 (Non-Bangunan)',
    usefulLifeYears: 4,
    straightLineRatePct: 25,
    decliningBalanceRatePct: 50,
    examples: 'Snorkel gear, life jackets, computers, POS tablets, handheld NFC readers, kitchen smallware',
  },
  {
    group: 'Kelompok 2 (Non-Bangunan)',
    usefulLifeYears: 8,
    straightLineRatePct: 12.5,
    decliningBalanceRatePct: 25,
    examples: 'Jetskis, Yamaha outboard engines, tour vans/minibuses, banana boats, commercial kitchen ovens',
  },
  {
    group: 'Kelompok 3 (Non-Bangunan)',
    usefulLifeYears: 16,
    straightLineRatePct: 6.25,
    decliningBalanceRatePct: 12.5,
    examples: 'Fastboat hull & marine vessels, harbor pontoon structures, heavy marine generators',
  },
  {
    group: 'Kelompok 4 (Non-Bangunan)',
    usefulLifeYears: 20,
    straightLineRatePct: 5,
    decliningBalanceRatePct: 10,
    examples: 'Large passenger ferries and heavy marine dock cranes',
  },
  {
    group: 'Bangunan Permanen',
    usefulLifeYears: 20,
    straightLineRatePct: 5,
    decliningBalanceRatePct: 0,
    examples: 'Nusa Penida Beach Club restaurant building, Sanur check-in office, warehouse structures',
  },
];

export function formatIdr(value: number): string {
  const num = Math.round(Number(value || 0));
  const abs = Math.abs(num).toLocaleString('id-ID');
  return num < 0 ? `-Rp ${abs}` : `Rp ${abs}`;
}

export function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

export function currentMonthKey(): string {
  return new Date().toISOString().slice(0, 7);
}
