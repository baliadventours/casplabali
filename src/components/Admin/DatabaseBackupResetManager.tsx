import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  BookOpen,
  Briefcase,
  Calendar,
  Car,
  Check,
  CheckCircle2,
  Compass,
  CreditCard,
  Database,
  Download,
  FileCode,
  FileSpreadsheet,
  FileText,
  FolderArchive,
  HardDrive,
  Info,
  KeyRound,
  Layers,
  LayoutGrid,
  Loader2,
  Lock,
  Mail,
  MapPin,
  MessageSquare,
  Monitor,
  Package,
  PlusCircle,
  Radio,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  Shield,
  ShieldAlert,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Star,
  Tag,
  Ticket,
  Trash2,
  Upload,
  UserCheck,
  Users,
  Utensils,
  Wallet,
  Waves,
  X,
  Zap,
} from 'lucide-react';
import {
  Timestamp,
  collection,
  deleteDoc,
  doc,
  getCountFromServer,
  getDocs,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import { auth, db } from '../../lib/firebase';
import { isBossRole, normalizeRole } from '../../lib/rbac';
import { logSystemEvent } from '../../lib/systemLogger';
import { isSimulatedBookingRecord } from '../../plugins/AccountingPlugin';
import { UserProfile } from '../../types';
import { generateSoftwareProposalPdf } from '../../lib/proposalPdfGenerator';

// ---------------------------------------------------------------------------
// Types & Authoritative Collection Registry
// ---------------------------------------------------------------------------

type CollectionDomain =
  | 'operations'
  | 'nfc_pos'
  | 'finance'
  | 'crm'
  | 'catalog'
  | 'settings'
  | 'governance';

interface CollectionDefinition {
  id: string;
  name: string;
  desc: string;
  domain: CollectionDomain;
  icon: React.ComponentType<{ className?: string }>;
  /** True for `users`, where Boss/Superadmin accounts are always protected from deletion */
  protectsBossAccounts?: boolean;
}

const DOMAIN_META: Record<
  CollectionDomain,
  { label: string; shortLabel: string; accent: string }
> = {
  operations: {
    label: 'Operations & Bookings',
    shortLabel: 'Operations',
    accent: 'text-sky-700 bg-sky-50 border-sky-200',
  },
  nfc_pos: {
    label: 'NFC & POS',
    shortLabel: 'NFC & POS',
    accent: 'text-indigo-700 bg-indigo-50 border-indigo-200',
  },
  finance: {
    label: 'Accounting & Payouts',
    shortLabel: 'Finance',
    accent: 'text-emerald-700 bg-emerald-50 border-emerald-200',
  },
  crm: {
    label: 'CRM, Agents & Comms',
    shortLabel: 'CRM & Comms',
    accent: 'text-violet-700 bg-violet-50 border-violet-200',
  },
  catalog: {
    label: 'Catalog & Products',
    shortLabel: 'Catalog',
    accent: 'text-amber-700 bg-amber-50 border-amber-200',
  },
  settings: {
    label: 'Content & Settings',
    shortLabel: 'Settings & CMS',
    accent: 'text-slate-700 bg-slate-100 border-slate-200',
  },
  governance: {
    label: 'Users & Governance',
    shortLabel: 'Users',
    accent: 'text-rose-700 bg-rose-50 border-rose-200',
  },
};

export const DATABASE_COLLECTIONS: CollectionDefinition[] = [
  // Operations & Bookings
  { id: 'bookings', name: 'Bookings', desc: 'Guest reservations, items, redemption & referral data', domain: 'operations', icon: Briefcase },
  { id: 'inventory', name: 'Live Slot Inventory', desc: 'Daily departure capacities & price overrides', domain: 'operations', icon: Calendar },
  { id: 'inquiries', name: 'Customer Inquiries', desc: 'Inbound web & WhatsApp lead inquiries', domain: 'operations', icon: Mail },
  { id: 'supportTickets', name: 'Support Tickets', desc: 'Customer support threads & resolutions', domain: 'operations', icon: Ticket },
  { id: 'reviews', name: 'Guest Reviews', desc: 'Verified ratings & testimonials', domain: 'operations', icon: Star },
  { id: 'waivers', name: 'Digital Waivers', desc: 'Signed guest liability & activity waivers', domain: 'operations', icon: FileText },
  { id: 'saved_itineraries', name: 'Saved Itineraries', desc: 'Customer saved trip plans', domain: 'operations', icon: Compass },

  // NFC & POS
  { id: 'rfid_wristbands', name: 'NFC Wristbands', desc: 'Active encoded wristbands, points & redeemed passes', domain: 'nfc_pos', icon: Radio },
  { id: 'rfid_band_inventory', name: 'NFC Band Stock', desc: 'Physical wristband inventory pool & status', domain: 'nfc_pos', icon: Layers },
  { id: 'rfid_logs', name: 'NFC Activity Logs', desc: 'Tap, write, top-up & redemption audit events', domain: 'nfc_pos', icon: Zap },
  { id: 'caspla_nfc_transactions', name: 'Caspla NFC Ledger', desc: 'Cashless venue & boat point transactions', domain: 'nfc_pos', icon: CreditCard },
  { id: 'nfc_transactions', name: 'NFC Point Transactions', desc: 'Legacy & secondary NFC point settlement entries', domain: 'nfc_pos', icon: CreditCard },
  { id: 'nfc_tap_logs', name: 'Atomic NFC Tap Logs', desc: 'Atomic NFC tap redemption & deduction logs', domain: 'nfc_pos', icon: Zap },
  { id: 'pos_items', name: 'POS Menu Items', desc: 'Point-of-sale food, beverage & retail catalog', domain: 'nfc_pos', icon: ShoppingBag },
  { id: 'pos_orders', name: 'POS Orders', desc: 'Completed & open walk-in POS receipts', domain: 'nfc_pos', icon: Package },

  // Enterprise Accounting & Finance
  { id: 'accounting_coa', name: 'Enterprise Chart of Accounts', desc: 'PSAK CoA accounts & opening balances', domain: 'finance', icon: LayoutGrid },
  { id: 'accounting_journals', name: 'Enterprise Journal Vouchers', desc: 'Posted double-entry journals & POS/invoice entries', domain: 'finance', icon: BookOpen },
  { id: 'accounting_vouchers', name: 'Cash & Bank Vouchers', desc: 'Cash receipts, payments & bank transfers', domain: 'finance', icon: Wallet },
  { id: 'accounting_docs', name: 'Sales Invoices & Vendor Bills', desc: 'AR sales invoices & AP supplier bills', domain: 'finance', icon: FileText },
  { id: 'accounting_budgets', name: 'Enterprise Budgets', desc: 'Annual & monthly budget allocations', domain: 'finance', icon: HardDrive },
  { id: 'accounting_currencies', name: 'Accounting Currencies', desc: 'Multi-currency exchange rates & settings', domain: 'finance', icon: CreditCard },
  { id: 'accounting_inventory_items', name: 'Accounting Inventory Items', desc: 'Stock valuation SKUs & weighted-average costs', domain: 'finance', icon: Package },
  { id: 'accounting_inventory_moves', name: 'Inventory Movements', desc: 'Stock in/out & COGS valuation moves', domain: 'finance', icon: Layers },
  { id: 'accounting_tax_records', name: 'Tax Filing & PPN/PPh Records', desc: 'VAT (PPN), PPh 21/23 & tax period filings', domain: 'finance', icon: FileText },
  { id: 'accounting_settings', name: 'Accounting Settings & Reset Lock', desc: 'Company NPWP, fiscal settings & reset cutoff timestamp', domain: 'finance', icon: Settings },
  { id: 'accounting_entries', name: 'Legacy Journal Entries', desc: 'Legacy double-entry accounting journal records', domain: 'finance', icon: BookOpen },
  { id: 'erp_journals', name: 'Departmental ERP Journals', desc: 'Automated 5-division double-entry ledger journals', domain: 'finance', icon: BookOpen },
  { id: 'accounting_bills', name: 'Vendor & Commission Bills', desc: 'Payables & agent commission accruals', domain: 'finance', icon: FileText },
  { id: 'accounting_transactions', name: 'Ledger Transactions', desc: 'Income, expense & settlement ledger rows', domain: 'finance', icon: Wallet },
  { id: 'accounting_accounts', name: 'Legacy Chart of Accounts', desc: 'Legacy asset, liability, revenue & expense accounts', domain: 'finance', icon: LayoutGrid },
  { id: 'erp_accounts', name: 'Departmental CoA Accounts', desc: '5-division CoA schema accounts (00-04)', domain: 'finance', icon: LayoutGrid },
  { id: 'fixed_assets', name: 'Fixed Assets', desc: 'Depreciable assets per division & depreciation schedules', domain: 'finance', icon: HardDrive },
  { id: 'accounting_items', name: 'Accounting Items', desc: 'Accountable line-item templates', domain: 'finance', icon: Tag },
  { id: 'budgets', name: 'Legacy Budgets', desc: 'Departmental & monthly budget targets', domain: 'finance', icon: HardDrive },
  { id: 'payouts', name: 'Agent & Supplier Payouts', desc: 'Commission settlements & disbursement receipts', domain: 'finance', icon: Wallet },
  { id: 'coupons', name: 'Promo Coupons', desc: 'Discount codes & usage limits', domain: 'finance', icon: Tag },

  // CRM, Agents & Comms
  { id: 'crm_contacts', name: 'CRM Contacts', desc: 'Guest directory with locked agent attribution', domain: 'crm', icon: Users },
  { id: 'agents', name: 'Travel Agents', desc: 'Partner agents, tiers & commission rules', domain: 'crm', icon: UserCheck },
  { id: 'crm_deals', name: 'CRM Deals', desc: 'Group & corporate sales pipeline records', domain: 'crm', icon: Briefcase },
  { id: 'crm_automations', name: 'CRM Automations', desc: 'Automated follow-up rules & workflows', domain: 'crm', icon: Zap },
  { id: 'whatsapp_chats', name: 'WhatsApp Chats', desc: 'Active customer WhatsApp conversations', domain: 'crm', icon: MessageSquare },
  { id: 'whatsapp_messages', name: 'WhatsApp Messages', desc: 'Inbound & outbound WhatsApp message history', domain: 'crm', icon: MessageSquare },
  { id: 'ota_channels', name: 'OTA Channels', desc: 'Connected Viator, GetYourGuide & Klook feeds', domain: 'crm', icon: Layers },
  { id: 'ota_sync_logs', name: 'OTA Sync Logs', desc: 'Channel synchronization event history', domain: 'crm', icon: RefreshCw },
  { id: 'email_logs', name: 'Email Logs', desc: 'Transactional confirmation & receipt dispatch logs', domain: 'crm', icon: Mail },

  // Catalog & Products
  { id: 'category_products', name: 'Category Module Products', desc: 'Tour/Package, Watersport, Boat & F&B module products', domain: 'catalog', icon: Package },
  { id: 'product_bundles', name: 'Product Revenue Bundles', desc: 'Multi-division package revenue split allocations', domain: 'catalog', icon: Layers },
  { id: 'restaurant_menus', name: 'Restaurant F&B Menus', desc: 'Buffet & A la Carte menus with BOM recipes', domain: 'catalog', icon: Utensils },
  { id: 'ingredients', name: 'Kitchen Ingredients', desc: 'F&B raw stock & HPP costing ingredients', domain: 'catalog', icon: Utensils },
  { id: 'tours', name: 'Tours & Packages', desc: 'Core tour packages, schedules & tiered pricing', domain: 'catalog', icon: Compass },
  { id: 'activities', name: 'Watersport Activities', desc: 'Snorkeling, diving & beach club activities', domain: 'catalog', icon: Waves },
  { id: 'meals', name: 'Meals & Dining', desc: 'Buffet, lunch sets & dining add-ons', domain: 'catalog', icon: Utensils },
  { id: 'rentals', name: 'Equipment Rentals', desc: 'Scooter, gear & boat equipment rentals', domain: 'catalog', icon: Car },
  { id: 'merchandise', name: 'Merchandise', desc: 'Retail apparel & souvenir inventory', domain: 'catalog', icon: ShoppingBag },
  { id: 'guides', name: 'Tour Guides', desc: 'Licensed guides & WhatsApp dispatch directory', domain: 'catalog', icon: UserCheck },
  { id: 'globalAddOns', name: 'Global Add-ons', desc: 'Reusable booking upsells & extras', domain: 'catalog', icon: PlusCircle },
  { id: 'globalTransports', name: 'Global Transports', desc: 'Hotel pickup zones & fast boat transfers', domain: 'catalog', icon: Car },
  { id: 'categories', name: 'Categories', desc: 'Storefront tour & product groupings', domain: 'catalog', icon: LayoutGrid },
  { id: 'locationMeta', name: 'Locations', desc: 'Destinations & regional metadata', domain: 'catalog', icon: MapPin },
  { id: 'tourTypes', name: 'Tour Types', desc: 'Experience tags & classifications', domain: 'catalog', icon: Layers },
  { id: 'tourLabels', name: 'Tour Labels', desc: 'Highlight badges such as Best Seller', domain: 'catalog', icon: Tag },
  { id: 'urgencyPoints', name: 'Urgency Badges', desc: 'Scarcity & booking prompt callouts', domain: 'catalog', icon: Zap },

  // Content & Settings
  { id: 'settings', name: 'Platform Settings', desc: 'General, currency, payment & module configuration', domain: 'settings', icon: Settings },
  { id: 'communicationSettings', name: 'Comms Templates', desc: 'Email & WhatsApp notification templates', domain: 'settings', icon: MessageSquare },
  { id: 'pages', name: 'CMS Pages', desc: 'Policies, About & custom landing pages', domain: 'settings', icon: FileCode },
  { id: 'posts', name: 'Blog Posts', desc: 'Editorial guides & SEO articles', domain: 'settings', icon: BookOpen },
  { id: 'popups', name: 'Website Popups', desc: 'Promotional modals & announcements', domain: 'settings', icon: Monitor },
  { id: 'aiFaqs', name: 'AI FAQs', desc: 'Published guest Q&A knowledge base', domain: 'settings', icon: Sparkles },
  { id: 'aiTips', name: 'AI Travel Tips', desc: 'Curated Bali & Nusa Penida tips', domain: 'settings', icon: Sparkles },
  { id: 'analytics_pageviews', name: 'Analytics Pageviews', desc: 'Storefront traffic & pageview telemetry', domain: 'settings', icon: Monitor },
  { id: 'uploads', name: 'Uploaded Media', desc: 'Stored file & image metadata records', domain: 'settings', icon: FolderArchive },

  // Users & Governance
  {
    id: 'users',
    name: 'Users & Staff Profiles',
    desc: 'Staff, suppliers, agents & customers (Boss accounts protected)',
    domain: 'governance',
    icon: Users,
    protectsBossAccounts: true,
  },
  { id: 'delete_requests', name: 'Delete Approval Queue', desc: 'Staff deletion requests awaiting manager review', domain: 'governance', icon: ShieldAlert },
];

const COLLECTION_MAP = new Map(DATABASE_COLLECTIONS.map((c) => [c.id, c]));

// Map legacy v2 backup collection names cleanly to current Firestore collections
const LEGACY_COLLECTION_ALIAS: Record<string, string> = {
  generalSettings: 'settings',
  partnerSettings: 'settings',
};

interface ResetPreset {
  id: string;
  title: string;
  subtitle: string;
  severity: 'amber' | 'rose';
  collections: string[];
  preservesNote: string;
}

const RESET_PRESETS: ResetPreset[] = [
  {
    id: 'operational',
    title: 'Transactions & Operations Reset',
    subtitle: 'Wipes bookings, NFC activity, POS orders, accounting ledger, payouts, CRM leads & logs',
    severity: 'amber',
    collections: [
      'bookings',
      'inventory',
      'inquiries',
      'supportTickets',
      'reviews',
      'waivers',
      'saved_itineraries',
      'rfid_wristbands',
      'rfid_band_inventory',
      'rfid_logs',
      'caspla_nfc_transactions',
      'nfc_transactions',
      'nfc_tap_logs',
      'pos_orders',
      'accounting_journals',
      'accounting_vouchers',
      'accounting_docs',
      'accounting_inventory_moves',
      'accounting_tax_records',
      'accounting_entries',
      'erp_journals',
      'accounting_bills',
      'accounting_transactions',
      'payouts',
      'crm_contacts',
      'crm_deals',
      'whatsapp_chats',
      'whatsapp_messages',
      'ota_sync_logs',
      'email_logs',
      'analytics_pageviews',
      'delete_requests',
    ],
    preservesNote: 'Preserves Tours, Products, Guides, Agents, Settings, CMS & User accounts',
  },
  {
    id: 'financial',
    title: 'Accounting & Financial Reset (to Rp 0)',
    subtitle: 'Clears all enterprise & legacy journals, invoices, bills, CoA balances, inventory valuations, assets, budgets & payouts to Rp 0',
    severity: 'amber',
    collections: [
      'accounting_coa',
      'accounting_journals',
      'accounting_vouchers',
      'accounting_docs',
      'accounting_budgets',
      'accounting_inventory_items',
      'accounting_inventory_moves',
      'accounting_tax_records',
      'accounting_accounts',
      'accounting_items',
      'accounting_entries',
      'erp_journals',
      'accounting_bills',
      'accounting_transactions',
      'payouts',
      'budgets',
      'fixed_assets',
      'pos_orders',
      'caspla_nfc_transactions',
      'nfc_transactions',
      'nfc_tap_logs',
    ],
    preservesNote: 'Preserves Bookings, Catalog, CRM, Users & Platform Settings (older bookings excluded from ledger totals)',
  },
  {
    id: 'catalog',
    title: 'Catalog & Products Reset',
    subtitle: 'Clears tours, category products, F&B menus, ingredients, bundles, activities, meals & rentals',
    severity: 'amber',
    collections: [
      'category_products',
      'product_bundles',
      'restaurant_menus',
      'ingredients',
      'tours',
      'activities',
      'meals',
      'rentals',
      'merchandise',
      'inventory',
      'pos_items',
      'globalAddOns',
      'globalTransports',
      'categories',
      'locationMeta',
      'tourTypes',
      'tourLabels',
      'urgencyPoints',
    ],
    preservesNote: 'Preserves Bookings, Accounting, Users, Agents, Guides & Settings',
  },
  {
    id: 'factory',
    title: 'Full Factory Reset',
    subtitle: `Wipes ALL ${DATABASE_COLLECTIONS.length} operational, financial, catalog, CMS & non-Boss user collections`,
    severity: 'rose',
    collections: DATABASE_COLLECTIONS.map((c) => c.id),
    preservesNote: 'Always protects Boss (Superadmin) user accounts & immutable System Audit Logs',
  },
];

// ---------------------------------------------------------------------------
// Serialization, Sanitization & Firestore Batch Helpers
// ---------------------------------------------------------------------------

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_BATCH_OPS = 400;
const MAX_BACKUP_FILE_BYTES = 50 * 1024 * 1024; // 50 MB

function isSafeDocId(id: unknown): id is string {
  return (
    typeof id === 'string' &&
    id.length >= 1 &&
    id.length <= 200 &&
    !id.includes('/') &&
    id !== '.' &&
    id !== '..' &&
    !/[\x00-\x1f\x7f]/.test(id)
  );
}

function serializeFirestoreValue(val: unknown): unknown {
  if (val === null || val === undefined) return null;
  if (val instanceof Timestamp) {
    return {
      __fsType: 'timestamp',
      seconds: val.seconds,
      nanoseconds: val.nanoseconds,
    };
  }
  if (val instanceof Date) {
    const ms = val.getTime();
    return Number.isNaN(ms)
      ? null
      : {
          __fsType: 'timestamp',
          seconds: Math.floor(ms / 1000),
          nanoseconds: (ms % 1000) * 1_000_000,
        };
  }
  if (Array.isArray(val)) {
    return val.map((item) => serializeFirestoreValue(item));
  }
  if (typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    // Detect Firestore Timestamp-like objects
    if (
      typeof obj.seconds === 'number' &&
      typeof obj.nanoseconds === 'number' &&
      typeof obj.toDate === 'function'
    ) {
      return {
        __fsType: 'timestamp',
        seconds: obj.seconds,
        nanoseconds: obj.nanoseconds,
      };
    }
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (DANGEROUS_KEYS.has(k) || v === undefined) continue;
      clean[k] = serializeFirestoreValue(v);
    }
    return clean;
  }
  return val;
}

function deserializeFirestoreValue(val: unknown): unknown {
  if (val === null || val === undefined) return null;
  if (Array.isArray(val)) {
    return val.map((item) => deserializeFirestoreValue(item));
  }
  if (typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    if (
      obj.__fsType === 'timestamp' &&
      typeof obj.seconds === 'number' &&
      typeof obj.nanoseconds === 'number'
    ) {
      return new Timestamp(obj.seconds, obj.nanoseconds);
    }
    // Support legacy firebase-admin serialized timestamps ({ _seconds, _nanoseconds })
    if (
      typeof obj._seconds === 'number' &&
      typeof obj._nanoseconds === 'number' &&
      Object.keys(obj).length <= 2
    ) {
      return new Timestamp(obj._seconds, obj._nanoseconds);
    }
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (DANGEROUS_KEYS.has(k) || v === undefined) continue;
      clean[k] = deserializeFirestoreValue(v);
    }
    return clean;
  }
  return val;
}

function isProtectedBossUserDoc(
  docId: string,
  data: Record<string, unknown>,
  currentUid?: string | null
): boolean {
  if (currentUid && docId === currentUid) return true;
  if (currentUid && data.uid === currentUid) return true;
  const email = typeof data.email === 'string' ? data.email : null;
  const role = typeof data.role === 'string' ? data.role : null;
  return normalizeRole(role, email) === 'boss';
}

function escapeCsvCell(value: unknown): string {
  let str = String(value ?? '').replace(/\r?\n/g, ' ');
  // Neutralize CSV formula injection in spreadsheet clients
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  return `"${str.replace(/"/g, '""')}"`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

interface DatabaseBackupResetManagerProps {
  currentUserProfile: UserProfile | null;
}

type ActiveTab = 'backup' | 'restore' | 'reset';

interface ParsedBackupPayload {
  metadata: {
    version: string;
    timestamp: string;
    source: string;
    exportedBy?: string;
    totalDocuments: number;
    isPartial?: boolean;
  };
  /** Map of canonical allowlisted collectionId -> array of raw doc objects */
  collections: Record<string, Array<{ id: string; [key: string]: unknown }>>;
  ignoredCollections: string[];
}

interface OperationProgress {
  label: string;
  current: number;
  total: number;
  sublabel?: string;
}

interface OperationReport {
  type: 'backup' | 'restore' | 'reset';
  status: 'success' | 'partial' | 'error';
  headline: string;
  summary: string;
  details: Array<{
    collectionId: string;
    name: string;
    processed: number;
    protectedCount?: number;
    skipped?: number;
    error?: string;
  }>;
  timestamp: string;
}

export const DatabaseBackupResetManager: React.FC<DatabaseBackupResetManagerProps> = ({
  currentUserProfile,
}) => {
  const activeEmail = currentUserProfile?.email || auth.currentUser?.email || null;
  const isBoss = isBossRole(currentUserProfile?.role, activeEmail);

  const [activeTab, setActiveTab] = useState<ActiveTab>('backup');

  // Live DB document counts per collection
  const [collectionCounts, setCollectionCounts] = useState<Record<string, number | null>>({});
  const [isScanningCounts, setIsScanningCounts] = useState(false);
  const [lastScannedAt, setLastScannedAt] = useState<string | null>(null);

  // Shared operation status
  const [isBusy, setIsBusy] = useState(false);
  const [progress, setProgress] = useState<OperationProgress | null>(null);
  const [report, setReport] = useState<OperationReport | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);

  // Backup tab state
  const [backupMode, setBackupMode] = useState<'full' | 'selective'>('full');
  const [backupSelected, setBackupSelected] = useState<string[]>(() =>
    DATABASE_COLLECTIONS.map((c) => c.id)
  );
  const [backupSearch, setBackupSearch] = useState('');
  const [backupDomain, setBackupDomain] = useState<CollectionDomain | 'all'>('all');
  const [lastBackupSavedAt, setLastBackupSavedAt] = useState<string | null>(null);
  const [isExportingCsv, setIsExportingCsv] = useState(false);

  // Restore tab state
  const [restoreFile, setRestoreFile] = useState<File | null>(null);
  const [parsedBackup, setParsedBackup] = useState<ParsedBackupPayload | null>(null);
  const [restoreSelected, setRestoreSelected] = useState<string[]>([]);
  const [restoreStrategy, setRestoreStrategy] = useState<'merge' | 'replace'>('merge');
  const [isDragging, setIsDragging] = useState(false);
  const [showRestoreConfirm, setShowRestoreConfirm] = useState(false);
  const [restoreConfirmInput, setRestoreConfirmInput] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Reset tab state
  const [activePresetId, setActivePresetId] = useState<string>('operational');
  const [resetSelected, setResetSelected] = useState<string[]>(
    () => RESET_PRESETS[0].collections
  );
  const [resetSearch, setResetSearch] = useState('');
  const [resetDomain, setResetDomain] = useState<CollectionDomain | 'all'>('all');
  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const [resetConfirmInput, setResetConfirmInput] = useState('');

  // -------------------------------------------------------------------------
  // Live Collection Count Scanner
  // -------------------------------------------------------------------------
  const scanCollectionCounts = useCallback(async () => {
    if (!isBoss) return;
    setIsScanningCounts(true);
    try {
      const nextCounts: Record<string, number | null> = {};
      const chunkSize = 8;
      for (let i = 0; i < DATABASE_COLLECTIONS.length; i += chunkSize) {
        const chunk = DATABASE_COLLECTIONS.slice(i, i + chunkSize);
        await Promise.all(
          chunk.map(async (col) => {
            try {
              const snap = await getCountFromServer(collection(db, col.id));
              nextCounts[col.id] = snap.data().count;
            } catch {
              try {
                const fallbackSnap = await getDocs(collection(db, col.id));
                nextCounts[col.id] = fallbackSnap.size;
              } catch {
                nextCounts[col.id] = null;
              }
            }
          })
        );
      }
      setCollectionCounts(nextCounts);
      setLastScannedAt(
        new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
      );
    } finally {
      setIsScanningCounts(false);
    }
  }, [isBoss]);

  useEffect(() => {
    if (isBoss) {
      void scanCollectionCounts();
    }
  }, [isBoss, scanCollectionCounts]);

  const totalLiveDocuments = useMemo(() => {
    return Object.values(collectionCounts).reduce<number>(
      (acc, count) => acc + (typeof count === 'number' ? count : 0),
      0
    );
  }, [collectionCounts]);

  const nonEmptyCollectionCount = useMemo(() => {
    return Object.values(collectionCounts).filter((c) => typeof c === 'number' && c > 0).length;
  }, [collectionCounts]);

  // -------------------------------------------------------------------------
  // Filtered Collections (Backup & Reset)
  // -------------------------------------------------------------------------
  const filteredBackupCollections = useMemo(() => {
    const q = backupSearch.trim().toLowerCase();
    return DATABASE_COLLECTIONS.filter((c) => {
      const matchesDomain = backupDomain === 'all' || c.domain === backupDomain;
      const matchesSearch =
        !q ||
        c.name.toLowerCase().includes(q) ||
        c.id.toLowerCase().includes(q) ||
        c.desc.toLowerCase().includes(q);
      return matchesDomain && matchesSearch;
    });
  }, [backupSearch, backupDomain]);

  const filteredResetCollections = useMemo(() => {
    const q = resetSearch.trim().toLowerCase();
    return DATABASE_COLLECTIONS.filter((c) => {
      const matchesDomain = resetDomain === 'all' || c.domain === resetDomain;
      const matchesSearch =
        !q ||
        c.name.toLowerCase().includes(q) ||
        c.id.toLowerCase().includes(q) ||
        c.desc.toLowerCase().includes(q);
      return matchesDomain && matchesSearch;
    });
  }, [resetSearch, resetDomain]);

  const estimatedResetDocs = useMemo(() => {
    return resetSelected.reduce((acc, colId) => {
      const cnt = collectionCounts[colId];
      return acc + (typeof cnt === 'number' ? cnt : 0);
    }, 0);
  }, [resetSelected, collectionCounts]);

  const estimatedBackupDocs = useMemo(() => {
    const cols =
      backupMode === 'full' ? DATABASE_COLLECTIONS.map((c) => c.id) : backupSelected;
    return cols.reduce((acc, colId) => {
      const cnt = collectionCounts[colId];
      return acc + (typeof cnt === 'number' ? cnt : 0);
    }, 0);
  }, [backupMode, backupSelected, collectionCounts]);

  // -------------------------------------------------------------------------
  // Action 1: Run Direct-Firestore Backup (Full or Selective)
  // -------------------------------------------------------------------------
  const runBackupExport = async (overrideCols?: string[], labelPrefix?: string) => {
    if (!isBoss) {
      setBannerError('Boss (Superadmin) clearance is required to export database backups.');
      return;
    }

    const targetCols =
      overrideCols ||
      (backupMode === 'full' ? DATABASE_COLLECTIONS.map((c) => c.id) : backupSelected);

    if (targetCols.length === 0) {
      setBannerError('Select at least one collection to back up.');
      return;
    }

    setIsBusy(true);
    setBannerError(null);
    setReport(null);
    setProgress({
      label: labelPrefix || 'Creating Firestore snapshot...',
      current: 0,
      total: targetCols.length,
    });

    const data: Record<string, Array<Record<string, unknown>>> = {};
    const counts: Record<string, number> = {};
    const details: OperationReport['details'] = [];
    let totalDocs = 0;
    let errorCount = 0;

    try {
      for (let i = 0; i < targetCols.length; i++) {
        const colId = targetCols[i];
        const colMeta = COLLECTION_MAP.get(colId);
        setProgress({
          label: labelPrefix || 'Exporting database snapshot...',
          current: i + 1,
          total: targetCols.length,
          sublabel: `${colMeta?.name || colId} (${i + 1}/${targetCols.length})`,
        });

        try {
          const snap = await getDocs(collection(db, colId));
          const docs = snap.docs.map((d) => ({
            id: d.id,
            ...(serializeFirestoreValue(d.data()) as Record<string, unknown>),
          }));
          data[colId] = docs;
          counts[colId] = docs.length;
          totalDocs += docs.length;
          details.push({
            collectionId: colId,
            name: colMeta?.name || colId,
            processed: docs.length,
          });
        } catch (err: any) {
          errorCount++;
          data[colId] = [];
          counts[colId] = 0;
          details.push({
            collectionId: colId,
            name: colMeta?.name || colId,
            processed: 0,
            error: err?.message || 'Permission or read error',
          });
        }
      }

      const now = new Date();
      const timestamp = now.toISOString();
      const payload = {
        metadata: {
          version: '3.0',
          timestamp,
          source: 'Caspla Bali Operations',
          exportedBy: activeEmail || 'boss',
          totalCollections: targetCols.length,
          totalDocuments: totalDocs,
          isPartial: targetCols.length < DATABASE_COLLECTIONS.length,
          counts,
        },
        data,
      };

      const jsonText = JSON.stringify(payload, null, 2);
      const blob = new Blob([jsonText], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
        now.getDate()
      ).padStart(2, '0')}_${String(now.getHours()).padStart(2, '0')}${String(
        now.getMinutes()
      ).padStart(2, '0')}`;
      const filename = `caspla_bali_${
        targetCols.length < DATABASE_COLLECTIONS.length ? 'partial' : 'full'
      }_backup_${stamp}.json`;

      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      URL.revokeObjectURL(url);

      const timeLabel = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      setLastBackupSavedAt(timeLabel);

      await logSystemEvent({
        category: 'system',
        action: 'DATABASE_BACKUP_EXPORTED',
        targetCollection: 'database',
        targetLabel: filename,
        details: `Exported ${totalDocs.toLocaleString()} documents across ${targetCols.length} collections (${formatBytes(
          blob.size
        )}).`,
        severity: 'info',
        actorProfile: currentUserProfile,
      });

      setReport({
        type: 'backup',
        status: errorCount > 0 ? 'partial' : 'success',
        headline:
          errorCount > 0
            ? `Snapshot downloaded with ${errorCount} warning(s)`
            : 'Database snapshot downloaded successfully',
        summary: `Saved ${filename} (${formatBytes(blob.size)}) containing ${totalDocs.toLocaleString()} documents across ${targetCols.length} collections.`,
        details: details.filter((d) => d.processed > 0 || d.error),
        timestamp: timeLabel,
      });
    } catch (err: any) {
      setBannerError(err?.message || 'Failed to generate database backup.');
    } finally {
      setIsBusy(false);
      setProgress(null);
    }
  };

  // -------------------------------------------------------------------------
  // Action 2: Export Bookings CSV (Direct from Firestore, RFC 4180 + Safe)
  // -------------------------------------------------------------------------
  const handleExportBookingsCSV = async () => {
    if (!isBoss) return;
    setIsExportingCsv(true);
    setBannerError(null);
    try {
      const snap = await getDocs(collection(db, 'bookings'));
      const rows: Array<Record<string, any>> = snap.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Record<string, any>),
      }));

      const headers = [
        'Booking Ref',
        'Tour / Product',
        'Date',
        'Guest Name',
        'Email',
        'Phone',
        'Adults',
        'Children',
        'Total Price',
        'Redeemed Value',
        'Currency',
        'Status',
        'Payment Status',
        'Agent Name',
        'Agent Commission',
        'Commission Status',
        'Created At',
      ];

      const lines = [
        headers.map(escapeCsvCell).join(','),
        ...rows.map((b) => {
          const created =
            b.createdAt instanceof Timestamp
              ? b.createdAt.toDate().toISOString()
              : typeof b.createdAt === 'string'
              ? b.createdAt
              : '';
          return [
            b.bookingRef || b.id,
            b.tourTitle || b.packageName || 'N/A',
            b.date || '',
            b.customerData?.fullName || b.guestName || '',
            b.customerData?.email || '',
            b.customerData?.phone || '',
            b.participants?.adults ?? 0,
            b.participants?.children ?? 0,
            b.totalPrice ?? 0,
            b.redeemedValue ?? 0,
            b.currency || 'IDR',
            b.status || '',
            b.paymentStatus || '',
            b.agentName || '',
            b.agentCommission ?? b.commissionAmount ?? 0,
            b.commissionStatus || '',
            created,
          ]
            .map(escapeCsvCell)
            .join(',');
        }),
      ];

      const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const filename = `caspla_bookings_export_${new Date().toISOString().split('T')[0]}.csv`;
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);

      await logSystemEvent({
        category: 'system',
        action: 'BOOKINGS_CSV_EXPORTED',
        targetCollection: 'bookings',
        targetLabel: filename,
        details: `Exported ${rows.length.toLocaleString()} bookings to CSV.`,
        severity: 'info',
        actorProfile: currentUserProfile,
      });
    } catch (err: any) {
      setBannerError(err?.message || 'Failed to export bookings CSV.');
    } finally {
      setIsExportingCsv(false);
    }
  };

  // -------------------------------------------------------------------------
  // Action 3: Parse & Validate Uploaded Backup File
  // -------------------------------------------------------------------------
  const processRestoreFile = (file: File) => {
    setBannerError(null);
    setReport(null);

    if (!file.name.toLowerCase().endsWith('.json')) {
      setBannerError('Please select a valid .json backup snapshot file.');
      return;
    }
    if (file.size > MAX_BACKUP_FILE_BYTES) {
      setBannerError(
        `Backup file exceeds the ${formatBytes(MAX_BACKUP_FILE_BYTES)} safety limit.`
      );
      return;
    }

    setRestoreFile(file);
    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const raw = JSON.parse(String(event.target?.result || ''));
        if (!raw || typeof raw !== 'object' || !raw.data || typeof raw.data !== 'object') {
          throw new Error('Missing top-level "data" object. Is this a valid backup JSON file?');
        }

        const collections: ParsedBackupPayload['collections'] = {};
        const ignoredCollections: string[] = [];
        let totalValidDocs = 0;

        for (const [rawColId, rawDocs] of Object.entries(raw.data as Record<string, unknown>)) {
          const canonicalId = LEGACY_COLLECTION_ALIAS[rawColId] || rawColId;
          if (!COLLECTION_MAP.has(canonicalId)) {
            ignoredCollections.push(rawColId);
            continue;
          }
          if (!Array.isArray(rawDocs)) continue;

          const validDocs = rawDocs.filter(
            (item): item is { id: string; [key: string]: unknown } =>
              Boolean(item && typeof item === 'object' && isSafeDocId((item as any).id))
          );

          if (collections[canonicalId]) {
            // Merge if legacy alias maps into an existing collection (e.g., generalSettings -> settings)
            collections[canonicalId] = [...collections[canonicalId], ...validDocs];
          } else {
            collections[canonicalId] = validDocs;
          }
          totalValidDocs += validDocs.length;
        }

        const matchedColIds = Object.keys(collections);
        if (matchedColIds.length === 0) {
          throw new Error('No recognized Caspla Bali collections were found in this backup file.');
        }

        setParsedBackup({
          metadata: {
            version: String(raw.metadata?.version || '1.0'),
            timestamp: String(raw.metadata?.timestamp || 'Unknown date'),
            source: String(raw.metadata?.source || 'Caspla Bali Backup'),
            exportedBy: raw.metadata?.exportedBy ? String(raw.metadata.exportedBy) : undefined,
            totalDocuments: totalValidDocs,
            isPartial: Boolean(raw.metadata?.isPartial),
          },
          collections,
          ignoredCollections,
        });
        setRestoreSelected(matchedColIds.filter((id) => collections[id].length > 0));
      } catch (err: any) {
        setRestoreFile(null);
        setParsedBackup(null);
        setRestoreSelected([]);
        setBannerError(`Invalid backup file: ${err?.message || 'Could not parse JSON'}`);
      }
    };
    reader.readAsText(file);
  };

  // -------------------------------------------------------------------------
  // Helper: Wipe a Single Collection (Chunked Batch, Boss-Safe)
  // -------------------------------------------------------------------------
  const wipeSingleCollection = async (
    colId: string,
    currentUid?: string | null
  ): Promise<{ deleted: number; protectedCount: number; failed: number }> => {
    const snap = await getDocs(collection(db, colId));
    let deleted = 0;
    let protectedCount = 0;
    let failed = 0;

    // Immutable audit/ERP ledger rules forbid deletes on erp_journals; void active POSTED rows instead.
    if (colId === 'erp_journals') {
      for (const d of snap.docs) {
        const data = d.data() as Record<string, any>;
        if (data.status === 'POSTED') {
          try {
            await updateDoc(d.ref, {
              status: 'VOID',
              reversedByJournalId: 'DATABASE_RESET',
            });
            deleted++;
          } catch {
            failed++;
          }
        }
      }
      return { deleted, protectedCount, failed };
    }

    const deletableRefs = snap.docs
      .filter((d) => {
        if (colId === 'users' && isProtectedBossUserDoc(d.id, d.data(), currentUid)) {
          protectedCount++;
          return false;
        }
        return true;
      })
      .map((d) => d.ref);

    for (let i = 0; i < deletableRefs.length; i += MAX_BATCH_OPS) {
      const chunk = deletableRefs.slice(i, i + MAX_BATCH_OPS);
      try {
        const batch = writeBatch(db);
        for (const ref of chunk) {
          batch.delete(ref);
        }
        await batch.commit();
        deleted += chunk.length;
      } catch {
        // Fallback to per-document delete so a single blocked doc doesn't abort the chunk
        for (const ref of chunk) {
          try {
            await deleteDoc(ref);
            deleted++;
          } catch {
            failed++;
          }
        }
      }
    }

    return { deleted, protectedCount, failed };
  };

  // -------------------------------------------------------------------------
  // Action 4: Execute Restore Snapshot (Merge or Clean Replace)
  // -------------------------------------------------------------------------
  const executeRestore = async () => {
    if (!isBoss || !parsedBackup || restoreSelected.length === 0) return;

    setShowRestoreConfirm(false);
    setRestoreConfirmInput('');
    setIsBusy(true);
    setBannerError(null);
    setReport(null);

    const currentUid = auth.currentUser?.uid || currentUserProfile?.uid || null;
    const details: OperationReport['details'] = [];
    let totalRestored = 0;
    let totalSkipped = 0;
    let errorCount = 0;

    try {
      for (let idx = 0; idx < restoreSelected.length; idx++) {
        const colId = restoreSelected[idx];
        const colMeta = COLLECTION_MAP.get(colId);
        const docs = parsedBackup.collections[colId] || [];

        setProgress({
          label:
            restoreStrategy === 'replace'
              ? 'Clearing & restoring collections...'
              : 'Merging snapshot documents...',
          current: idx + 1,
          total: restoreSelected.length,
          sublabel: `${colMeta?.name || colId} (${docs.length.toLocaleString()} docs)`,
        });

        let restoredInCol = 0;
        let skippedInCol = 0;
        let protectedInCol = 0;
        let colErr: string | undefined;

        try {
          if (restoreStrategy === 'replace') {
            const wipeRes = await wipeSingleCollection(colId, currentUid);
            protectedInCol = wipeRes.protectedCount;
          }

          // Filter out overwriting the active Boss user's own role downgrade
          const preparedDocs = docs
            .filter((rawDoc) => {
              if (!isSafeDocId(rawDoc.id)) {
                skippedInCol++;
                return false;
              }
              return true;
            })
            .map((rawDoc) => {
              const { id, ...rest } = rawDoc;
              const hydrated = deserializeFirestoreValue(rest) as Record<string, unknown>;
              // Never downgrade the currently signed-in Boss account during restore
              if (colId === 'users' && currentUid && id === currentUid) {
                hydrated.role = 'boss';
              }
              // Keep updatedAt fresh for collections whose schemas track it
              if (colId === 'tours' || colId === 'supportTickets') {
                if (!hydrated.createdAt) hydrated.createdAt = serverTimestamp();
                hydrated.updatedAt = serverTimestamp();
              }
              return { id, data: hydrated };
            });

          for (let i = 0; i < preparedDocs.length; i += MAX_BATCH_OPS) {
            const chunk = preparedDocs.slice(i, i + MAX_BATCH_OPS);
            try {
              const batch = writeBatch(db);
              for (const item of chunk) {
                const ref = doc(db, colId, item.id);
                if (restoreStrategy === 'merge') {
                  batch.set(ref, item.data, { merge: true });
                } else {
                  batch.set(ref, item.data);
                }
              }
              await batch.commit();
              restoredInCol += chunk.length;
            } catch {
              // Fallback per-doc so a locked referral doc or single validation issue won't abort batch
              for (const item of chunk) {
                try {
                  const ref = doc(db, colId, item.id);
                  if (restoreStrategy === 'merge') {
                    await setDoc(ref, item.data, { merge: true });
                  } else {
                    await setDoc(ref, item.data);
                  }
                  restoredInCol++;
                } catch {
                  skippedInCol++;
                }
              }
            }
          }
        } catch (err: any) {
          errorCount++;
          colErr = err?.message || 'Restore failed';
        }

        totalRestored += restoredInCol;
        totalSkipped += skippedInCol;
        details.push({
          collectionId: colId,
          name: colMeta?.name || colId,
          processed: restoredInCol,
          protectedCount: protectedInCol,
          skipped: skippedInCol,
          error: colErr,
        });
      }

      await logSystemEvent({
        category: 'system',
        action: 'DATABASE_RESTORE_EXECUTED',
        targetCollection: 'database',
        targetLabel: restoreFile?.name || 'snapshot.json',
        details: `Mode: ${restoreStrategy.toUpperCase()}. Restored ${totalRestored.toLocaleString()} docs across ${restoreSelected.length} collections (${totalSkipped} skipped).`,
        severity: 'critical',
        actorProfile: currentUserProfile,
      });

      setReport({
        type: 'restore',
        status: errorCount > 0 || totalSkipped > 0 ? 'partial' : 'success',
        headline:
          errorCount > 0
            ? 'Restore finished with errors'
            : totalSkipped > 0
            ? `Restore completed (${totalSkipped} protected/skipped)`
            : 'Database restore completed successfully',
        summary: `Restored ${totalRestored.toLocaleString()} documents across ${restoreSelected.length} collections using ${
          restoreStrategy === 'replace' ? 'Clean Replace' : 'Merge / Upsert'
        } mode.`,
        details,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      });

      await scanCollectionCounts();
    } catch (err: any) {
      setBannerError(err?.message || 'Restore failed unexpectedly.');
    } finally {
      setIsBusy(false);
      setProgress(null);
    }
  };

  // -------------------------------------------------------------------------
  // Action 5: Execute Boss-Only Database Reset
  // -------------------------------------------------------------------------
  const executeDatabaseReset = async () => {
    if (!isBoss || resetSelected.length === 0) return;
    if (resetConfirmInput.trim() !== 'RESET DATABASE') return;

    setShowResetConfirm(false);
    setResetConfirmInput('');
    setIsBusy(true);
    setBannerError(null);
    setReport(null);

    const currentUid = auth.currentUser?.uid || currentUserProfile?.uid || null;
    const details: OperationReport['details'] = [];
    let totalDeleted = 0;
    let totalProtected = 0;
    let totalFailed = 0;

    try {
      for (let i = 0; i < resetSelected.length; i++) {
        const colId = resetSelected[i];
        const colMeta = COLLECTION_MAP.get(colId);
        setProgress({
          label: 'Resetting selected database collections...',
          current: i + 1,
          total: resetSelected.length,
          sublabel: `${colMeta?.name || colId} (${i + 1}/${resetSelected.length})`,
        });

        try {
          const res = await wipeSingleCollection(colId, currentUid);
          totalDeleted += res.deleted;
          totalProtected += res.protectedCount;
          totalFailed += res.failed;
          details.push({
            collectionId: colId,
            name: colMeta?.name || colId,
            processed: res.deleted,
            protectedCount: res.protectedCount,
            skipped: res.failed,
          });
        } catch (err: any) {
          totalFailed++;
          details.push({
            collectionId: colId,
            name: colMeta?.name || colId,
            processed: 0,
            error: err?.message || 'Delete blocked by security rules',
          });
        }
      }

      // Stamp ledgerResetAt cutoff when accounting records are wiped so historical bookings/bands stay excluded from KPI totals.
      if (
        resetSelected.includes('accounting_journals') ||
        resetSelected.includes('accounting_coa') ||
        resetSelected.includes('accounting_settings')
      ) {
        await setDoc(
          doc(db, 'accounting_settings', 'primary'),
          {
            ledgerResetAt: new Date().toISOString(),
            lockedThroughPeriod: '',
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );
      }

      const presetName =
        RESET_PRESETS.find((p) => p.id === activePresetId)?.title || 'Custom Selective Reset';

      await logSystemEvent({
        category: 'system',
        action: 'DATABASE_RESET_EXECUTED',
        targetCollection: 'database',
        targetLabel: presetName,
        details: `Deleted ${totalDeleted.toLocaleString()} documents across ${resetSelected.length} collections (${totalProtected} Boss account(s) protected, ${totalFailed} failed).`,
        severity: 'critical',
        actorProfile: currentUserProfile,
      });

      setReport({
        type: 'reset',
        status: totalFailed > 0 ? 'partial' : 'success',
        headline:
          totalFailed > 0
            ? `Database reset completed with ${totalFailed} item(s) skipped`
            : 'Database reset completed',
        summary: `Permanently removed ${totalDeleted.toLocaleString()} documents across ${resetSelected.length} collections.${
          totalProtected > 0
            ? ` ${totalProtected} Boss (Superadmin) user account(s) were preserved.`
            : ''
        } Immutable System Audit Logs remain intact.`,
        details: details.filter((d) => d.processed > 0 || d.protectedCount || d.error || d.skipped),
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      });

      await scanCollectionCounts();
    } catch (err: any) {
      setBannerError(err?.message || 'Database reset failed unexpectedly.');
    } finally {
      setIsBusy(false);
      setProgress(null);
    }
  };

  // -------------------------------------------------------------------------
  // Action 6: Purge Known Starter, Sample & Simulated Records (Non-Destructive to Live Data)
  // -------------------------------------------------------------------------
  const executePurgeDemoData = async () => {
    if (!isBoss || isBusy) return;
    setIsBusy(true);
    setBannerError(null);
    setReport(null);

    const STARTER_CATEGORY_PROD_IDS = new Set([
      'catprod_tour_pkg_east_jetski',
      'catprod_tour_pkg_d1_snorkel',
      'catprod_tour_tour_east_np',
      'catprod_tour_tour_west_np',
      'catprod_watersport_ws_jetski_15',
      'catprod_watersport_ws_snorkel_3pt',
      'catprod_watersport_ws_banana_15',
      'catprod_boat_boat_rt_san_np',
      'catprod_boat_boat_ow_san_np',
      'catprod_boat_boat_ow_np_san',
      'catprod_fnb_fnb_buffet_lunch',
      'catprod_fnb_fnb_coconut',
      'catprod_fnb_fnb_grill_platter',
    ]);
    const STARTER_INGREDIENT_IDS = new Set([
      'ing_rice',
      'ing_chicken',
      'ing_tuna',
      'ing_veggie',
      'ing_spice',
      'ing_coconut',
    ]);
    const STARTER_MENU_IDS = new Set([
      'menu_buffet_lunch',
      'menu_grilled_tuna',
      'menu_fresh_coconut',
    ]);
    const STARTER_ASSET_IDS = new Set([
      'ast_boat_01',
      'ast_resto_01',
      'ast_ws_01',
      'ast_tour_01',
    ]);
    const STARTER_BUNDLE_IDS = new Set(['bnd_penida_d1', 'bnd_ws_combo']);
    const SIM_GUEST_RE = /lucas dubois|oliver bennett|hannah m[uü]ller|mia anderson|alex rivera/i;

    const checks: Array<{
      colId: string;
      name: string;
      shouldDelete: (id: string, data: Record<string, any>) => boolean;
    }> = [
      {
        colId: 'category_products',
        name: 'Starter Category Products',
        shouldDelete: (id) => STARTER_CATEGORY_PROD_IDS.has(id) || id.startsWith('catprod_'),
      },
      {
        colId: 'ingredients',
        name: 'Starter Kitchen Ingredients',
        shouldDelete: (id) => STARTER_INGREDIENT_IDS.has(id),
      },
      {
        colId: 'restaurant_menus',
        name: 'Starter F&B Menus',
        shouldDelete: (id) => STARTER_MENU_IDS.has(id),
      },
      {
        colId: 'fixed_assets',
        name: 'Starter Fixed Assets',
        shouldDelete: (id) => STARTER_ASSET_IDS.has(id),
      },
      {
        colId: 'product_bundles',
        name: 'Starter Package Bundles',
        shouldDelete: (id) => STARTER_BUNDLE_IDS.has(id),
      },
      {
        colId: 'bookings',
        name: 'Simulated Bookings',
        shouldDelete: (id, data) => isSimulatedBookingRecord({ id, ...data }),
      },
      {
        colId: 'rfid_wristbands',
        name: 'Simulated Wristbands',
        shouldDelete: (id, data) =>
          SIM_GUEST_RE.test(String(data.guestName || '')) ||
          String(id).toLowerCase().includes('8rti3w'),
      },
      {
        colId: 'rfid_logs',
        name: 'Simulated NFC Logs',
        shouldDelete: (_id, data) => SIM_GUEST_RE.test(String(data.guestName || '')),
      },
      {
        colId: 'ota_sync_logs',
        name: 'Simulated OTA Logs',
        shouldDelete: (_id, data) => SIM_GUEST_RE.test(String(data.guestName || '')),
      },
      {
        colId: 'accounting_entries',
        name: 'Simulated Journal Entries',
        shouldDelete: (_id, data) =>
          SIM_GUEST_RE.test(String(data.description || '')) ||
          String(data.referenceId || '').toLowerCase().includes('8rti3w'),
      },
    ];

    const details: OperationReport['details'] = [];
    let totalRemoved = 0;

    try {
      for (let i = 0; i < checks.length; i++) {
        const chk = checks[i];
        setProgress({
          label: 'Scanning & removing demo/starter records...',
          current: i + 1,
          total: checks.length,
          sublabel: chk.name,
        });

        try {
          const snap = await getDocs(collection(db, chk.colId));
          const toDelete = snap.docs.filter((d) =>
            chk.shouldDelete(d.id, d.data() as Record<string, any>)
          );
          let deleted = 0;
          for (let j = 0; j < toDelete.length; j += MAX_BATCH_OPS) {
            const chunk = toDelete.slice(j, j + MAX_BATCH_OPS);
            const batch = writeBatch(db);
            chunk.forEach((d) => batch.delete(d.ref));
            await batch.commit();
            deleted += chunk.length;
          }
          totalRemoved += deleted;
          if (deleted > 0) {
            details.push({
              collectionId: chk.colId,
              name: chk.name,
              processed: deleted,
            });
          }
        } catch (err: any) {
          details.push({
            collectionId: chk.colId,
            name: chk.name,
            processed: 0,
            error: err?.message || 'Permission error',
          });
        }
      }

      await logSystemEvent({
        category: 'system',
        action: 'DEMO_DATA_PURGED',
        targetCollection: 'database',
        targetLabel: 'Starter & Demo Records',
        details: `Removed ${totalRemoved.toLocaleString()} starter/demo/simulated records while preserving live operations.`,
        severity: 'warning',
        actorProfile: currentUserProfile,
      });

      setReport({
        type: 'reset',
        status: 'success',
        headline:
          totalRemoved > 0
            ? `Cleaned up ${totalRemoved.toLocaleString()} demo & starter record(s)`
            : 'Database is already clean — no demo or starter records found',
        summary:
          totalRemoved > 0
            ? 'All starter sample items and simulated guest records were removed while preserving live bookings, custom products, and accounting.'
            : 'Scanned catalog, F&B, assets, bundles, bookings, wristbands, and logs.',
        details,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      });

      await scanCollectionCounts();
    } catch (err: any) {
      setBannerError(err?.message || 'Demo data cleanup failed.');
    } finally {
      setIsBusy(false);
      setProgress(null);
    }
  };

  const totalSelectedRestoreDocs = useMemo(() => {
    if (!parsedBackup) return 0;
    return restoreSelected.reduce(
      (acc, id) => acc + (parsedBackup.collections[id]?.length || 0),
      0
    );
  }, [parsedBackup, restoreSelected]);

  // -------------------------------------------------------------------------
  // Boss-Only Access Gate
  // -------------------------------------------------------------------------
  if (!isBoss) {
    return (
      <div className="max-w-3xl mx-auto my-10 bg-white border border-slate-200 rounded-2xl p-8 shadow-xs">
        <div className="flex items-start gap-4">
          <div className="h-12 w-12 rounded-xl bg-rose-50 border border-rose-200 flex items-center justify-center text-rose-600 shrink-0">
            <Lock className="h-6 w-6" />
          </div>
          <div className="space-y-2">
            <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-rose-50 text-rose-700 text-[11px] font-semibold uppercase tracking-wider border border-rose-200">
              Boss Clearance Required
            </div>
            <h2 className="text-xl font-bold text-slate-900">
              Backup, Restore & Database Reset is restricted to Boss (Superadmin)
            </h2>
            <p className="text-sm text-slate-600 leading-relaxed">
              Your current role does not have permission to export full Firestore snapshots, restore
              database archives, or execute a database reset. Please contact a Boss (Superadmin)
              account if you need a scheduled backup or environment reset.
            </p>
          </div>
        </div>
      </div>
    );
  }

  // -------------------------------------------------------------------------
  // Render Helpers
  // -------------------------------------------------------------------------
  const applyResetPreset = (preset: ResetPreset) => {
    setActivePresetId(preset.id);
    setResetSelected([...preset.collections]);
  };

  const toggleBackupCol = (id: string) => {
    setBackupSelected((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const toggleResetCol = (id: string) => {
    setActivePresetId('custom');
    setResetSelected((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const toggleRestoreCol = (id: string) => {
    setRestoreSelected((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  return (
    <div className="space-y-6 pb-16">
      {/* Header Banner */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-slate-900 text-white text-[11px] font-semibold uppercase tracking-wider">
                <ShieldCheck className="h-3.5 w-3.5 text-amber-400" />
                Boss Only
              </span>
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200 text-[11px] font-semibold">
                Direct Firestore Engine v3.0
              </span>
              {lastBackupSavedAt && (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-sky-50 text-sky-700 border border-sky-200 text-[11px] font-semibold">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Safety backup saved at {lastBackupSavedAt}
                </span>
              )}
            </div>
            <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
              Database Backup, Restore & Reset
            </h1>
            <p className="text-sm text-slate-600 max-w-2xl">
              Export full or selective Firestore JSON snapshots, restore archives with schema
              validation, or safely reset operational datasets. Every action is recorded in the
              immutable System Audit Log.
            </p>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => generateSoftwareProposalPdf()}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl border border-teal-200 bg-teal-50 text-teal-900 text-xs font-semibold hover:bg-teal-100 transition-colors cursor-pointer"
            >
              <FileText className="h-3.5 w-3.5 text-teal-700" />
              <span>Download Proposal PDF</span>
            </button>
            <button
              type="button"
              onClick={() => void scanCollectionCounts()}
              disabled={isScanningCounts || isBusy}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl border border-slate-200 bg-white text-slate-700 text-xs font-semibold hover:bg-slate-50 transition-colors cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isScanningCounts ? 'animate-spin' : ''}`} />
              {isScanningCounts ? 'Scanning...' : 'Refresh Counts'}
            </button>
            <button
              type="button"
              onClick={() => void runBackupExport(DATABASE_COLLECTIONS.map((c) => c.id), 'Downloading full safety backup...')}
              disabled={isBusy}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 transition-colors cursor-pointer disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              Quick Full Backup
            </button>
          </div>
        </div>

        {/* Live Telemetry KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mt-6 pt-5 border-t border-slate-100">
          <div className="rounded-xl bg-slate-50 border border-slate-200/70 px-4 py-3">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Live Database Records
            </div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-xl font-bold text-slate-900 tabular-nums">
                {isScanningCounts && totalLiveDocuments === 0
                  ? '—'
                  : totalLiveDocuments.toLocaleString()}
              </span>
              <span className="text-[11px] text-slate-500">docs</span>
            </div>
          </div>
          <div className="rounded-xl bg-slate-50 border border-slate-200/70 px-4 py-3">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Active Collections
            </div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-xl font-bold text-slate-900 tabular-nums">
                {nonEmptyCollectionCount}
              </span>
              <span className="text-[11px] text-slate-500">
                of {DATABASE_COLLECTIONS.length} tracked
              </span>
            </div>
          </div>
          <div className="rounded-xl bg-slate-50 border border-slate-200/70 px-4 py-3">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Protected Governance
            </div>
            <div className="mt-1 flex items-center gap-1.5 text-xs font-semibold text-emerald-700">
              <Shield className="h-4 w-4 shrink-0" />
              Boss Users + Audit Logs
            </div>
          </div>
          <div className="rounded-xl bg-slate-50 border border-slate-200/70 px-4 py-3">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Last Count Scan
            </div>
            <div className="mt-1 text-sm font-semibold text-slate-800 tabular-nums">
              {lastScannedAt || (isScanningCounts ? 'Scanning...' : 'Not scanned')}
            </div>
          </div>
        </div>
      </div>

      {/* Navigation Tabs */}
      <div className="bg-white border border-slate-200 rounded-2xl p-1.5 flex flex-wrap gap-1.5 shadow-xs">
        <button
          type="button"
          onClick={() => setActiveTab('backup')}
          className={`flex-1 min-w-[160px] flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold transition-all cursor-pointer ${
            activeTab === 'backup'
              ? 'bg-slate-900 text-white shadow-xs'
              : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
          }`}
        >
          <Archive className="h-4 w-4" />
          Backup & Export
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('restore')}
          className={`flex-1 min-w-[160px] flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold transition-all cursor-pointer ${
            activeTab === 'restore'
              ? 'bg-slate-900 text-white shadow-xs'
              : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
          }`}
        >
          <RotateCcw className="h-4 w-4" />
          Restore Snapshot
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('reset')}
          className={`flex-1 min-w-[160px] flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold transition-all cursor-pointer ${
            activeTab === 'reset'
              ? 'bg-rose-600 text-white shadow-xs'
              : 'text-rose-700 hover:bg-rose-50'
          }`}
        >
          <Trash2 className="h-4 w-4" />
          Database Reset (Boss Only)
        </button>
      </div>

      {/* Live Progress Bar */}
      {progress && (
        <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs space-y-3">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-2.5">
              <Loader2 className="h-4 w-4 animate-spin text-slate-900" />
              <div>
                <div className="text-sm font-semibold text-slate-900">{progress.label}</div>
                {progress.sublabel && (
                  <div className="text-xs text-slate-500">{progress.sublabel}</div>
                )}
              </div>
            </div>
            <div className="text-xs font-bold text-slate-700 tabular-nums">
              {progress.total > 0 ? Math.round((progress.current / progress.total) * 100) : 0}%
            </div>
          </div>
          <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
            <div
              className={`h-full transition-all duration-200 ${
                activeTab === 'reset' ? 'bg-rose-600' : 'bg-slate-900'
              }`}
              style={{
                width: `${
                  progress.total > 0
                    ? Math.min(100, Math.round((progress.current / progress.total) * 100))
                    : 0
                }%`,
              }}
            />
          </div>
        </div>
      )}

      {/* Error Banner */}
      {bannerError && (
        <div className="bg-rose-50 border border-rose-200 rounded-2xl p-4 flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="h-4 w-4 text-rose-600 shrink-0 mt-0.5" />
            <p className="text-sm font-medium text-rose-800">{bannerError}</p>
          </div>
          <button
            type="button"
            onClick={() => setBannerError(null)}
            className="text-rose-500 hover:text-rose-700 cursor-pointer"
            aria-label="Dismiss error"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Operation Completion Report */}
      {report && (
        <div
          className={`rounded-2xl border p-5 space-y-4 ${
            report.status === 'success'
              ? 'bg-emerald-50/70 border-emerald-200'
              : report.status === 'partial'
              ? 'bg-amber-50/80 border-amber-200'
              : 'bg-rose-50 border-rose-200'
          }`}
        >
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-start gap-3">
              {report.status === 'success' ? (
                <CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0 mt-0.5" />
              ) : (
                <AlertTriangle className="h-5 w-5 text-amber-600 shrink-0 mt-0.5" />
              )}
              <div className="space-y-1">
                <div className="text-sm font-bold text-slate-900">{report.headline}</div>
                <p className="text-xs text-slate-700">{report.summary}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setReport(null)}
              className="text-slate-400 hover:text-slate-600 cursor-pointer"
              aria-label="Dismiss report"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {report.details.length > 0 && (
            <div className="bg-white/90 rounded-xl border border-slate-200/80 max-h-48 overflow-y-auto divide-y divide-slate-100">
              {report.details.map((row) => (
                <div
                  key={row.collectionId}
                  className="px-3.5 py-2 flex items-center justify-between text-xs gap-2"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="font-semibold text-slate-800 truncate">{row.name}</span>
                    <span className="text-[11px] text-slate-400 font-mono">{row.collectionId}</span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0 tabular-nums">
                    <span className="font-semibold text-slate-700">
                      {row.processed.toLocaleString()}{' '}
                      {report.type === 'reset'
                        ? 'deleted'
                        : report.type === 'restore'
                        ? 'restored'
                        : 'exported'}
                    </span>
                    {row.protectedCount ? (
                      <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-semibold">
                        {row.protectedCount} Boss kept
                      </span>
                    ) : null}
                    {row.skipped ? (
                      <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200 text-[10px] font-semibold">
                        {row.skipped} skipped
                      </span>
                    ) : null}
                    {row.error ? (
                      <span className="px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200 text-[10px] font-semibold">
                        Error
                      </span>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ===================================================================
          TAB 1: BACKUP & EXPORT
      =================================================================== */}
      {activeTab === 'backup' && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
            {/* Primary JSON Backup Card */}
            <div className="lg:col-span-2 bg-white border border-slate-200 rounded-2xl p-6 shadow-xs space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    Firestore JSON Snapshot
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Preserves exact document IDs, nested arrays, and Firestore Timestamps for
                    lossless restoration.
                  </p>
                </div>

                {/* Mode Switcher */}
                <div className="inline-flex bg-slate-100 p-1 rounded-xl border border-slate-200/70 self-start">
                  <button
                    type="button"
                    onClick={() => setBackupMode('full')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                      backupMode === 'full'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Full ({DATABASE_COLLECTIONS.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setBackupMode('selective')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                      backupMode === 'selective'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Selective ({backupSelected.length})
                  </button>
                </div>
              </div>

              {backupMode === 'full' ? (
                <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-4 space-y-3">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-800">
                      All {DATABASE_COLLECTIONS.length} operational, financial, NFC, catalog &amp;
                      settings collections included
                    </span>
                    <span className="font-bold text-slate-900 tabular-nums">
                      ~{estimatedBackupDocs.toLocaleString()} docs
                    </span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2">
                    {(Object.keys(DOMAIN_META) as CollectionDomain[]).map((domain) => {
                      const domainCols = DATABASE_COLLECTIONS.filter((c) => c.domain === domain);
                      const domainDocs = domainCols.reduce(
                        (sum, c) => sum + (collectionCounts[c.id] || 0),
                        0
                      );
                      return (
                        <div
                          key={domain}
                          className="bg-white rounded-lg border border-slate-200/80 px-3 py-2"
                        >
                          <div className="text-[11px] font-semibold text-slate-700 truncate">
                            {DOMAIN_META[domain].shortLabel}
                          </div>
                          <div className="text-xs font-bold text-slate-900 tabular-nums mt-0.5">
                            {domainDocs.toLocaleString()} docs
                          </div>
                          <div className="text-[10px] text-slate-400">
                            {domainCols.length} collections
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  {/* Filter bar */}
                  <div className="flex flex-col sm:flex-row gap-2.5">
                    <div className="relative flex-1">
                      <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={backupSearch}
                        onChange={(e) => setBackupSearch(e.target.value)}
                        placeholder="Search collections by name or ID..."
                        className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-200 text-xs focus:outline-none focus:ring-2 focus:ring-slate-900/10 focus:border-slate-400"
                      />
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          setBackupSelected(DATABASE_COLLECTIONS.map((c) => c.id))
                        }
                        className="px-3 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                      >
                        Select All
                      </button>
                      <button
                        type="button"
                        onClick={() => setBackupSelected([])}
                        className="px-3 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                      >
                        Clear
                      </button>
                    </div>
                  </div>

                  {/* Domain pills */}
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => setBackupDomain('all')}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border cursor-pointer transition-colors ${
                        backupDomain === 'all'
                          ? 'bg-slate-900 text-white border-slate-900'
                          : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      All Domains
                    </button>
                    {(Object.keys(DOMAIN_META) as CollectionDomain[]).map((d) => (
                      <button
                        key={d}
                        type="button"
                        onClick={() => setBackupDomain(d)}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border cursor-pointer transition-colors ${
                          backupDomain === d
                            ? 'bg-slate-900 text-white border-slate-900'
                            : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                        }`}
                      >
                        {DOMAIN_META[d].shortLabel}
                      </button>
                    ))}
                  </div>

                  {/* Collection checklist */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-[340px] overflow-y-auto pr-1">
                    {filteredBackupCollections.map((col) => {
                      const Icon = col.icon;
                      const selected = backupSelected.includes(col.id);
                      const count = collectionCounts[col.id];
                      return (
                        <button
                          key={col.id}
                          type="button"
                          onClick={() => toggleBackupCol(col.id)}
                          className={`text-left p-3 rounded-xl border transition-all flex items-start gap-3 cursor-pointer ${
                            selected
                              ? 'border-slate-900 bg-slate-50/90'
                              : 'border-slate-200 bg-white hover:border-slate-300'
                          }`}
                        >
                          <div
                            className={`mt-0.5 h-4 w-4 rounded flex items-center justify-center border shrink-0 ${
                              selected
                                ? 'bg-slate-900 border-slate-900 text-white'
                                : 'border-slate-300 bg-white'
                            }`}
                          >
                            {selected && <Check className="h-3 w-3" />}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-semibold text-slate-900 truncate flex items-center gap-1.5">
                                <Icon className="h-3.5 w-3.5 text-slate-500 shrink-0" />
                                {col.name}
                              </span>
                              <span className="text-[11px] font-semibold text-slate-600 tabular-nums shrink-0">
                                {typeof count === 'number' ? count.toLocaleString() : '—'}
                              </span>
                            </div>
                            <p className="text-[11px] text-slate-500 truncate mt-0.5">{col.desc}</p>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="pt-2 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div className="text-xs text-slate-600 tabular-nums">
                  Ready to export{' '}
                  <span className="font-bold text-slate-900">
                    {backupMode === 'full' ? DATABASE_COLLECTIONS.length : backupSelected.length}
                  </span>{' '}
                  collections (~{estimatedBackupDocs.toLocaleString()} documents)
                </div>
                <button
                  type="button"
                  onClick={() => void runBackupExport()}
                  disabled={isBusy || (backupMode === 'selective' && backupSelected.length === 0)}
                  className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 transition-colors cursor-pointer disabled:opacity-50"
                >
                  {isBusy ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Download className="h-4 w-4" />
                  )}
                  {backupMode === 'full' ? 'Download Full Backup (.json)' : 'Download Selected (.json)'}
                </button>
              </div>
            </div>

            {/* Side Card: Bookings CSV & Snapshot Standards */}
            <div className="space-y-5">
              <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs space-y-4">
                <div className="flex items-center gap-3">
                  <div className="h-10 w-10 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 flex items-center justify-center shrink-0">
                    <FileSpreadsheet className="h-5 w-5" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">Bookings Spreadsheet</h3>
                    <p className="text-xs text-slate-500">
                      Direct CSV export for Excel &amp; Google Sheets
                    </p>
                  </div>
                </div>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Exports all reservations including guest details, redeemed value, referral agent,
                  commission amounts, and payment statuses with formula-safe escaping.
                </p>
                <button
                  type="button"
                  onClick={() => void handleExportBookingsCSV()}
                  disabled={isExportingCsv || isBusy}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border border-slate-200 bg-white text-slate-800 text-xs font-semibold hover:bg-slate-50 transition-colors cursor-pointer disabled:opacity-50"
                >
                  {isExportingCsv ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Download className="h-3.5 w-3.5" />
                  )}
                  Export Bookings CSV ({(collectionCounts.bookings ?? 0).toLocaleString()})
                </button>
              </div>

              <div className="bg-slate-50 border border-slate-200/80 rounded-2xl p-5 space-y-3">
                <div className="flex items-center gap-2 text-xs font-bold text-slate-800">
                  <Info className="h-4 w-4 text-slate-500" />
                  Snapshot Integrity Guarantees
                </div>
                <ul className="space-y-2 text-xs text-slate-600">
                  <li className="flex items-start gap-2">
                    <Check className="h-3.5 w-3.5 text-emerald-600 shrink-0 mt-0.5" />
                    <span>Timestamps are preserved using lossless seconds/nanoseconds encoding.</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <Check className="h-3.5 w-3.5 text-emerald-600 shrink-0 mt-0.5" />
                    <span>Reads directly from live Firestore using your Boss session credentials.</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <Check className="h-3.5 w-3.5 text-emerald-600 shrink-0 mt-0.5" />
                    <span>Audit trail (<span className="font-mono text-[11px]">system_logs</span>) stays immutable.</span>
                  </li>
                </ul>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================
          TAB 2: RESTORE SNAPSHOT
      =================================================================== */}
      {activeTab === 'restore' && (
        <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-slate-900">Restore from Backup Snapshot</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Upload a Caspla Bali JSON backup file to inspect its collections and commit a
                selective or full restore.
              </p>
            </div>
            {parsedBackup && (
              <button
                type="button"
                onClick={() => {
                  setRestoreFile(null);
                  setParsedBackup(null);
                  setRestoreSelected([]);
                  if (fileInputRef.current) fileInputRef.current.value = '';
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer self-start"
              >
                <X className="h-3.5 w-3.5" />
                Change File
              </button>
            )}
          </div>

          {!parsedBackup ? (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragging(false);
                const dropped = e.dataTransfer.files?.[0];
                if (dropped) processRestoreFile(dropped);
              }}
              onClick={() => fileInputRef.current?.click()}
              className={`border-2 border-dashed rounded-2xl p-10 text-center transition-colors cursor-pointer ${
                isDragging
                  ? 'border-slate-900 bg-slate-50'
                  : 'border-slate-300 bg-slate-50/40 hover:border-slate-400 hover:bg-slate-50'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                className="hidden"
                onChange={(e) => {
                  const chosen = e.target.files?.[0];
                  if (chosen) processRestoreFile(chosen);
                }}
              />
              <div className="mx-auto h-12 w-12 rounded-2xl bg-white border border-slate-200 flex items-center justify-center text-slate-700 mb-3 shadow-xs">
                <Upload className="h-5 w-5" />
              </div>
              <div className="text-sm font-bold text-slate-900">
                Drop a backup JSON file here, or click to browse
              </div>
              <p className="text-xs text-slate-500 mt-1">
                Supports v2 &amp; v3 JSON snapshots up to 50 MB. Only allowlisted Firestore
                collections are accepted.
              </p>
            </div>
          ) : (
            <div className="space-y-5">
              {/* Parsed Snapshot Summary */}
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    Snapshot File
                  </div>
                  <div className="text-xs font-bold text-slate-900 truncate mt-0.5">
                    {restoreFile?.name}
                  </div>
                  <div className="text-[11px] text-slate-500">
                    {restoreFile ? formatBytes(restoreFile.size) : ''} · v{parsedBackup.metadata.version}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    Created At
                  </div>
                  <div className="text-xs font-bold text-slate-900 mt-0.5 tabular-nums">
                    {parsedBackup.metadata.timestamp !== 'Unknown date'
                      ? new Date(parsedBackup.metadata.timestamp).toLocaleString()
                      : 'Unknown'}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    Valid Records
                  </div>
                  <div className="text-xs font-bold text-slate-900 mt-0.5 tabular-nums">
                    {parsedBackup.metadata.totalDocuments.toLocaleString()} docs
                  </div>
                  <div className="text-[11px] text-slate-500">
                    {Object.keys(parsedBackup.collections).length} recognized collections
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    Source
                  </div>
                  <div className="text-xs font-bold text-slate-900 truncate mt-0.5">
                    {parsedBackup.metadata.source}
                  </div>
                  {parsedBackup.ignoredCollections.length > 0 && (
                    <div className="text-[11px] text-amber-700">
                      {parsedBackup.ignoredCollections.length} unrecognized skipped
                    </div>
                  )}
                </div>
              </div>

              {/* Restore Mode Selector */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => setRestoreStrategy('merge')}
                  className={`text-left p-4 rounded-xl border transition-all cursor-pointer ${
                    restoreStrategy === 'merge'
                      ? 'border-slate-900 bg-slate-50 ring-1 ring-slate-900'
                      : 'border-slate-200 bg-white hover:border-slate-300'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-900">
                      Merge / Upsert (Recommended)
                    </span>
                    <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-semibold">
                      Non-Destructive
                    </span>
                  </div>
                  <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                    Restores missing records and updates matching document IDs while preserving
                    newer documents not present in this snapshot.
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setRestoreStrategy('replace')}
                  className={`text-left p-4 rounded-xl border transition-all cursor-pointer ${
                    restoreStrategy === 'replace'
                      ? 'border-rose-600 bg-rose-50/60 ring-1 ring-rose-600'
                      : 'border-slate-200 bg-white hover:border-rose-300'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-900">
                      Clean Replace (Wipe &amp; Restore)
                    </span>
                    <span className="px-2 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200 text-[10px] font-semibold">
                      Destructive
                    </span>
                  </div>
                  <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                    Clears each selected target collection first (protecting Boss user accounts),
                    then writes the exact snapshot state.
                  </p>
                </button>
              </div>

              {/* Snapshot Collections Checklist */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-800">
                    Select collections to restore ({restoreSelected.length} of{' '}
                    {Object.keys(parsedBackup.collections).length})
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setRestoreSelected(Object.keys(parsedBackup.collections))}
                      className="text-xs font-semibold text-slate-700 hover:text-slate-900 cursor-pointer"
                    >
                      Select All
                    </button>
                    <span className="text-slate-300">|</span>
                    <button
                      type="button"
                      onClick={() => setRestoreSelected([])}
                      className="text-xs font-semibold text-slate-500 hover:text-slate-800 cursor-pointer"
                    >
                      Clear
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 max-h-[320px] overflow-y-auto pr-1">
                  {Object.entries(parsedBackup.collections).map(([colId, docs]) => {
                    const colMeta = COLLECTION_MAP.get(colId);
                    const selected = restoreSelected.includes(colId);
                    const liveCount = collectionCounts[colId];
                    return (
                      <button
                        key={colId}
                        type="button"
                        onClick={() => toggleRestoreCol(colId)}
                        className={`text-left p-3 rounded-xl border transition-all flex items-start gap-2.5 cursor-pointer ${
                          selected
                            ? 'border-slate-900 bg-slate-50'
                            : 'border-slate-200 bg-white hover:border-slate-300'
                        }`}
                      >
                        <div
                          className={`mt-0.5 h-4 w-4 rounded flex items-center justify-center border shrink-0 ${
                            selected
                              ? 'bg-slate-900 border-slate-900 text-white'
                              : 'border-slate-300 bg-white'
                          }`}
                        >
                          {selected && <Check className="h-3 w-3" />}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-semibold text-slate-900 truncate">
                            {colMeta?.name || colId}
                          </div>
                          <div className="flex items-center gap-2 mt-1 text-[11px] tabular-nums">
                            <span className="font-semibold text-slate-800">
                              {docs.length.toLocaleString()} in file
                            </span>
                            <span className="text-slate-300">·</span>
                            <span className="text-slate-500">
                              {typeof liveCount === 'number' ? liveCount.toLocaleString() : '—'} live
                            </span>
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="pt-4 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div className="text-xs text-slate-600 tabular-nums">
                  Will write{' '}
                  <span className="font-bold text-slate-900">
                    {totalSelectedRestoreDocs.toLocaleString()}
                  </span>{' '}
                  documents across{' '}
                  <span className="font-bold text-slate-900">{restoreSelected.length}</span>{' '}
                  collections ({restoreStrategy === 'replace' ? 'Clean Replace' : 'Merge'})
                </div>
                <button
                  type="button"
                  disabled={isBusy || restoreSelected.length === 0}
                  onClick={() => {
                    setRestoreConfirmInput('');
                    setShowRestoreConfirm(true);
                  }}
                  className={`inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50 ${
                    restoreStrategy === 'replace'
                      ? 'bg-rose-600 hover:bg-rose-700'
                      : 'bg-slate-900 hover:bg-slate-800'
                  }`}
                >
                  <RotateCcw className="h-4 w-4" />
                  Review &amp; Commit Restore
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ===================================================================
          TAB 3: DATABASE RESET (BOSS ONLY)
      =================================================================== */}
      {activeTab === 'reset' && (
        <div className="space-y-5">
          {/* Danger Zone Notice + Pre-Reset Safety Backup */}
          <div className="bg-rose-50/70 border border-rose-200 rounded-2xl p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
            <div className="flex items-start gap-3.5">
              <div className="h-10 w-10 rounded-xl bg-rose-100 border border-rose-200 text-rose-700 flex items-center justify-center shrink-0">
                <ShieldAlert className="h-5 w-5" />
              </div>
              <div className="space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="text-sm font-bold text-rose-950">
                    Boss-Only Database Reset Control
                  </h2>
                  <span className="px-2 py-0.5 rounded bg-rose-600 text-white text-[10px] font-bold uppercase tracking-wider">
                    Permanent Action
                  </span>
                </div>
                <p className="text-xs text-rose-900/80 leading-relaxed max-w-2xl">
                  Wiping collections permanently removes documents from live Firestore. Your Boss
                  (Superadmin) accounts in <span className="font-mono">users</span> and all{' '}
                  <span className="font-mono">system_logs</span> audit records are always protected
                  and cannot be erased.
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() =>
                void runBackupExport(
                  DATABASE_COLLECTIONS.map((c) => c.id),
                  'Saving pre-reset safety backup...'
                )
              }
              disabled={isBusy}
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-white border border-rose-300 text-rose-800 text-xs font-semibold hover:bg-rose-100/60 transition-colors cursor-pointer shrink-0 disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              {lastBackupSavedAt
                ? `Safety Backup Saved (${lastBackupSavedAt})`
                : 'Download Safety Backup First'}
            </button>
          </div>

          {/* Targeted Demo / Starter Data Purge */}
          <div className="bg-white border border-slate-200 rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 shadow-xs">
            <div className="space-y-1">
              <h3 className="text-sm font-bold text-slate-900">
                Clean Up Existing Demo &amp; Starter Data
              </h3>
              <p className="text-xs text-slate-500 leading-relaxed max-w-2xl">
                Removes previously seeded starter products, starter F&amp;B menus, starter assets,
                starter bundles, and simulated guest records from Firestore while keeping your real
                bookings and custom catalog intact.
              </p>
            </div>
            <button
              type="button"
              disabled={isBusy}
              onClick={() => void executePurgeDemoData()}
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold transition-colors cursor-pointer shrink-0 disabled:opacity-50"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Purge Demo &amp; Starter Data
            </button>
          </div>

          {/* Reset Presets */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            {RESET_PRESETS.map((preset) => {
              const isSelected = activePresetId === preset.id;
              const presetDocCount = preset.collections.reduce(
                (acc, id) => acc + (collectionCounts[id] || 0),
                0
              );
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => applyResetPreset(preset)}
                  className={`text-left p-5 rounded-2xl border transition-all cursor-pointer ${
                    isSelected
                      ? preset.severity === 'rose'
                        ? 'border-rose-600 bg-rose-50/60 ring-1 ring-rose-600'
                        : 'border-slate-900 bg-slate-50 ring-1 ring-slate-900'
                      : 'border-slate-200 bg-white hover:border-slate-300'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="text-sm font-bold text-slate-900">{preset.title}</div>
                    <span
                      className={`px-2 py-0.5 rounded-md text-[11px] font-bold tabular-nums shrink-0 ${
                        preset.severity === 'rose'
                          ? 'bg-rose-100 text-rose-700'
                          : 'bg-slate-100 text-slate-700'
                      }`}
                    >
                      {preset.collections.length} cols · {presetDocCount.toLocaleString()} docs
                    </span>
                  </div>
                  <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">{preset.subtitle}</p>
                  <div className="mt-3 pt-2.5 border-t border-slate-200/70 flex items-center gap-1.5 text-[11px] font-medium text-emerald-700">
                    <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                    <span>{preset.preservesNote}</span>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Granular Collection Scope Selector */}
          <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  Target Collections to Wipe ({resetSelected.length} selected)
                </h3>
                <p className="text-xs text-slate-500">
                  Fine-tune the preset selection below before opening the reset confirmation.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setActivePresetId('factory');
                    setResetSelected(DATABASE_COLLECTIONS.map((c) => c.id));
                  }}
                  className="px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Select All
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setActivePresetId('custom');
                    setResetSelected([]);
                  }}
                  className="px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Clear All
                </button>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row gap-2.5">
              <div className="relative flex-1">
                <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={resetSearch}
                  onChange={(e) => setResetSearch(e.target.value)}
                  placeholder="Filter collections..."
                  className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-200 text-xs focus:outline-none focus:ring-2 focus:ring-rose-500/15 focus:border-rose-400"
                />
              </div>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => setResetDomain('all')}
                  className={`px-2.5 py-1.5 rounded-xl text-[11px] font-semibold border cursor-pointer ${
                    resetDomain === 'all'
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  All
                </button>
                {(Object.keys(DOMAIN_META) as CollectionDomain[]).map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setResetDomain(d)}
                    className={`px-2.5 py-1.5 rounded-xl text-[11px] font-semibold border cursor-pointer ${
                      resetDomain === d
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    {DOMAIN_META[d].shortLabel}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 max-h-[340px] overflow-y-auto pr-1">
              {filteredResetCollections.map((col) => {
                const selected = resetSelected.includes(col.id);
                const count = collectionCounts[col.id];
                return (
                  <button
                    key={col.id}
                    type="button"
                    onClick={() => toggleResetCol(col.id)}
                    className={`text-left p-3 rounded-xl border transition-all flex items-start gap-2.5 cursor-pointer ${
                      selected
                        ? 'border-rose-500 bg-rose-50/50'
                        : 'border-slate-200 bg-white hover:border-slate-300'
                    }`}
                  >
                    <div
                      className={`mt-0.5 h-4 w-4 rounded flex items-center justify-center border shrink-0 ${
                        selected
                          ? 'bg-rose-600 border-rose-600 text-white'
                          : 'border-slate-300 bg-white'
                      }`}
                    >
                      {selected && <Check className="h-3 w-3" />}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-900 truncate">
                          {col.name}
                        </span>
                        <span
                          className={`text-[11px] font-bold tabular-nums shrink-0 ${
                            selected && count && count > 0 ? 'text-rose-700' : 'text-slate-500'
                          }`}
                        >
                          {typeof count === 'number' ? count.toLocaleString() : '—'}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5 mt-0.5">
                        <span className="text-[10px] font-mono text-slate-400 truncate">
                          {col.id}
                        </span>
                        {col.protectsBossAccounts && (
                          <span className="px-1.5 py-0.2 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[9px] font-bold shrink-0">
                            Boss Safe
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Footer Execute Bar */}
            <div className="pt-4 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div className="space-y-0.5">
                <div className="text-xs font-semibold text-slate-900 tabular-nums">
                  Selected for permanent deletion:{' '}
                  <span className="text-rose-600 font-bold">
                    {estimatedResetDocs.toLocaleString()} documents
                  </span>{' '}
                  across {resetSelected.length} collections
                </div>
                <div className="text-[11px] text-slate-500">
                  Requires typing <span className="font-mono font-semibold">RESET DATABASE</span> in
                  the confirmation dialog.
                </div>
              </div>

              <button
                type="button"
                disabled={isBusy || resetSelected.length === 0}
                onClick={() => {
                  setResetConfirmInput('');
                  setShowResetConfirm(true);
                }}
                className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-rose-600 text-white text-xs font-semibold hover:bg-rose-700 transition-colors cursor-pointer disabled:opacity-50"
              >
                <Trash2 className="h-4 w-4" />
                Reset Selected Collections...
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================
          MODAL 1: RESTORE CONFIRMATION
      =================================================================== */}
      {showRestoreConfirm && parsedBackup && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[2px] flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 max-w-lg w-full p-6 shadow-xl space-y-5">
            <div className="flex items-start gap-3">
              <div
                className={`h-10 w-10 rounded-xl flex items-center justify-center shrink-0 ${
                  restoreStrategy === 'replace'
                    ? 'bg-rose-50 text-rose-600 border border-rose-200'
                    : 'bg-slate-100 text-slate-800 border border-slate-200'
                }`}
              >
                <RotateCcw className="h-5 w-5" />
              </div>
              <div className="space-y-1">
                <h3 className="text-base font-bold text-slate-900">
                  Confirm Database Restore ({restoreStrategy === 'replace' ? 'Clean Replace' : 'Merge'})
                </h3>
                <p className="text-xs text-slate-600 leading-relaxed">
                  You are about to restore{' '}
                  <span className="font-bold text-slate-900 tabular-nums">
                    {totalSelectedRestoreDocs.toLocaleString()}
                  </span>{' '}
                  documents into{' '}
                  <span className="font-bold text-slate-900">{restoreSelected.length}</span>{' '}
                  Firestore collections from <span className="font-mono">{restoreFile?.name}</span>.
                </p>
              </div>
            </div>

            {restoreStrategy === 'replace' && (
              <div className="rounded-xl bg-rose-50 border border-rose-200 p-3.5 space-y-2.5">
                <p className="text-xs font-semibold text-rose-800">
                  Clean Replace will erase existing documents in the selected collections before
                  writing snapshot data (Boss accounts in <span className="font-mono">users</span>{' '}
                  are preserved).
                </p>
                <div>
                  <label className="block text-[11px] font-semibold text-rose-900 mb-1">
                    Type <span className="font-mono font-bold">RESTORE REPLACE</span> to confirm:
                  </label>
                  <input
                    type="text"
                    value={restoreConfirmInput}
                    onChange={(e) => setRestoreConfirmInput(e.target.value)}
                    placeholder="RESTORE REPLACE"
                    className="w-full px-3 py-2 rounded-lg border border-rose-300 bg-white text-xs font-mono focus:outline-none focus:ring-2 focus:ring-rose-500/20"
                  />
                </div>
              </div>
            )}

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setShowRestoreConfirm(false)}
                className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={
                  restoreStrategy === 'replace' && restoreConfirmInput.trim() !== 'RESTORE REPLACE'
                }
                onClick={() => void executeRestore()}
                className={`px-4 py-2 rounded-xl text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-40 ${
                  restoreStrategy === 'replace'
                    ? 'bg-rose-600 hover:bg-rose-700'
                    : 'bg-slate-900 hover:bg-slate-800'
                }`}
              >
                Execute Restore
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================
          MODAL 2: BOSS-ONLY DATABASE RESET CONFIRMATION
      =================================================================== */}
      {showResetConfirm && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-[2px] flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-rose-200 max-w-lg w-full p-6 shadow-xl space-y-5">
            <div className="flex items-start gap-3">
              <div className="h-11 w-11 rounded-xl bg-rose-100 border border-rose-200 text-rose-700 flex items-center justify-center shrink-0">
                <AlertTriangle className="h-5 w-5" />
              </div>
              <div className="space-y-1">
                <div className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-rose-700">
                  <KeyRound className="h-3 w-3" />
                  Boss-Level Irreversible Action
                </div>
                <h3 className="text-base font-bold text-slate-900">
                  Permanently Wipe {resetSelected.length} Collections?
                </h3>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Approximately{' '}
                  <span className="font-bold text-rose-700 tabular-nums">
                    {estimatedResetDocs.toLocaleString()}
                  </span>{' '}
                  documents will be permanently deleted from Firestore. This cannot be undone unless
                  you have a backup JSON file.
                </p>
              </div>
            </div>

            {/* Quick backup reminder inside modal */}
            {!lastBackupSavedAt ? (
              <div className="rounded-xl bg-amber-50 border border-amber-200 p-3.5 flex items-center justify-between gap-3">
                <span className="text-xs font-medium text-amber-900">
                  No safety backup downloaded in this session yet.
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setShowResetConfirm(false);
                    void runBackupExport(
                      DATABASE_COLLECTIONS.map((c) => c.id),
                      'Saving pre-reset safety backup...'
                    );
                  }}
                  className="px-3 py-1.5 rounded-lg bg-white border border-amber-300 text-amber-900 text-xs font-semibold hover:bg-amber-100 cursor-pointer shrink-0"
                >
                  Backup Now
                </button>
              </div>
            ) : (
              <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-3.5 py-2.5 flex items-center gap-2 text-xs font-semibold text-emerald-800">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                Safety backup saved at {lastBackupSavedAt}
              </div>
            )}

            {/* Affected collections preview */}
            <div className="max-h-36 overflow-y-auto rounded-xl border border-slate-200 divide-y divide-slate-100 bg-slate-50/50">
              {resetSelected.map((colId) => {
                const col = COLLECTION_MAP.get(colId);
                const cnt = collectionCounts[colId];
                return (
                  <div
                    key={colId}
                    className="px-3 py-1.5 flex items-center justify-between text-xs"
                  >
                    <span className="font-medium text-slate-800">
                      {col?.name || colId}
                      {col?.protectsBossAccounts && (
                        <span className="ml-1.5 text-[10px] text-emerald-700 font-semibold">
                          (Boss kept)
                        </span>
                      )}
                    </span>
                    <span className="font-semibold text-rose-700 tabular-nums">
                      {typeof cnt === 'number' ? cnt.toLocaleString() : '—'}
                    </span>
                  </div>
                );
              })}
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-800 mb-1.5">
                Type <span className="font-mono font-bold text-rose-700">RESET DATABASE</span> to
                unlock permanent deletion:
              </label>
              <input
                type="text"
                value={resetConfirmInput}
                onChange={(e) => setResetConfirmInput(e.target.value)}
                placeholder="RESET DATABASE"
                autoComplete="off"
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500"
              />
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => setShowResetConfirm(false)}
                className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={resetConfirmInput.trim() !== 'RESET DATABASE'}
                onClick={() => void executeDatabaseReset()}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-rose-600 text-white text-xs font-semibold hover:bg-rose-700 transition-colors cursor-pointer disabled:opacity-40"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Permanently Wipe Data
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default DatabaseBackupResetManager;
