import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  arrayUnion,
  collection,
  doc,
  getDocs,
  limit,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import {
  AlertTriangle,
  ArrowRight,
  Ban,
  BarChart3,
  Calendar,
  CalendarCheck,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Coins,
  Gift,
  HandCoins,
  Lock,
  LogOut as CheckoutIcon,
  Package,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  ScanLine,
  Search,
  Sparkles,
  Tag,
  Ticket,
  Usb,
  Users,
  Wallet,
  WifiOff,
  X,
} from 'lucide-react';
import { auth, db } from '../../lib/firebase';
import { Booking, DeletePermissionRequest, Tour, UserProfile } from '../../types';
import { cn } from '../../lib/utils';
import { NormalizedRole, requiresPhysicalScanToRedeem } from '../../lib/rbac';
import { logSystemEvent } from '../../lib/systemLogger';
import { getBaliTodayYmd } from '../../lib/pricingEngine';
import {
  BandActionHistoryEntry,
  buildGuestWristbandSlots,
  getBandCoinBalance,
  getBookingNfcSummary,
  getNfcDateKey,
  getNfcMonthKey,
  NFC_COIN_VALUE_IDR,
  NfcCatalogProduct,
  playNfcBeep,
  RegisteredBandItem,
  StoredWristbandDoc,
  updateRegisteredBandItem,
  useLiveNfcCatalog,
  useRegisteredBandInventory,
} from './nfcHubHelpers';
import BandReturnCleanModal from './BandReturnCleanModal';
import SuperadminBusinessDashboard from './SuperadminBusinessDashboard';
import {
  calculateBandRevenueShare,
  recognizeBookingRevenueOnRedeem,
  recordNfcLedgerEvent,
} from '../../plugins/PluginContext';
import { isSimulatedBookingRecord } from '../../plugins/AccountingPlugin';
import { evaluateBandRecognition } from '../../lib/commissionEngine';
import {
  formatAccountingPrice,
  getDefaultAccountingCurrency,
} from './Accounting/accountingTypes';
import { classifyBookingChannel, CustomerChannelType } from './CustomerDatabaseView';
import {
  attachHidKeyboardScanner,
  detectDeviceNfcCapabilities,
  normalizeTagUid,
  parseNdefReadingEvent,
  physicalIdsMatch,
} from '../../lib/nfcEngine';
import {
  enqueueOfflineOp,
  generateOfflineOpId,
  loadCachedWristbands,
  projectWristbandWithOfflineOps,
  useOfflineOpsSync,
} from '../../lib/offlineOpsQueue';

export interface RoleHomeWorkspacesProps {
  effectiveRole: NormalizedRole;
  realRole: NormalizedRole;
  fieldSection?: 'redeem' | 'addons';
  bookings: Booking[];
  tours: Tour[];
  users: UserProfile[];
  wristbands: StoredWristbandDoc[];
  pendingDeleteRequests: DeletePermissionRequest[];
  currentUserProfile?: UserProfile | null;
  onNavigate: (menuId: string, options?: { bookingId?: string; bandId?: string }) => void;
  onOpenClassicSummary?: () => void;
}

function toLocalYmd(d: Date = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function resolveBookingCreatedYmd(b: Booking): string {
  const raw: any = (b as any).createdAt;
  if (raw) {
    if (typeof raw?.toDate === 'function') return toLocalYmd(raw.toDate());
    if (typeof raw === 'object' && typeof raw.seconds === 'number') {
      return toLocalYmd(new Date(raw.seconds * 1000));
    }
    if (typeof raw === 'string') {
      const d = new Date(raw);
      if (!Number.isNaN(d.getTime())) return toLocalYmd(d);
    }
  }
  return (b.date || '').slice(0, 10);
}

function extractLocalHour(isoOrDate?: string): number | null {
  if (!isoOrDate) return null;
  const d = new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return null;
  return d.getHours();
}

const CHANNEL_LABELS: Record<CustomerChannelType, string> = {
  website: 'Web & Mobile',
  ota: 'OTA Partners',
  walkin: 'WhatsApp / Walk-In',
  agent: 'Travel Agents',
};

const QUICK_COIN_PRESETS = [50, 100, 250, 500];
const QUICK_POINT_CUT_PRESETS = [
  { points: 10, label: 'Snack / Drink' },
  { points: 25, label: 'Small Reward' },
  { points: 50, label: 'Voucher Claim' },
  { points: 100, label: 'VIP Bonus' },
];
const QUICK_FIELD_ADDONS = [
  { id: 'snorkel_gear', name: 'Snorkel Gear Rental', category: 'Add-On' as const, pointsCost: 35 },
  { id: 'towel_rental', name: 'Beach Towel', category: 'Add-On' as const, pointsCost: 20 },
  { id: 'locker_rental', name: 'Locker Access', category: 'Add-On' as const, pointsCost: 25 },
  { id: 'photo_pack', name: 'Underwater Photo Pack', category: 'Extra' as const, pointsCost: 100 },
];

const AREA_CAPACITY = 150;

// Warm-stone KPI stat box tuned for clean 2-column mobile grids
function KpiCard({
  label,
  value,
  subtext,
  tone = 'default',
  onDetails,
  detailsLabel = 'Details',
}: {
  label: string;
  value: string;
  subtext: string;
  tone?: 'default' | 'accent' | 'good' | 'warn';
  onDetails?: () => void;
  detailsLabel?: string;
}) {
  return (
    <div
      onClick={onDetails}
      role={onDetails ? 'button' : undefined}
      tabIndex={onDetails ? 0 : undefined}
      onKeyDown={
        onDetails
          ? (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onDetails();
              }
            }
          : undefined
      }
      className={cn(
        'bg-white border border-[#E9E7E0] rounded-[20px] p-3.5 sm:p-5 flex flex-col justify-between min-w-0 shadow-[0_2px_10px_rgba(24,24,22,0.03)]',
        onDetails && 'cursor-pointer hover:border-[#00A88F]/60 transition-colors'
      )}
    >
      <div className="min-w-0">
        <div className="flex items-start justify-between gap-1.5">
          <div className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-[#6E6C64] leading-snug line-clamp-2">
            {label}
          </div>
          {onDetails && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onDetails();
              }}
              aria-label={`${detailsLabel} for ${label}`}
              className="px-1.5 sm:px-2 py-0.5 rounded-full bg-[#EFECE6] hover:bg-[#008C76] text-[#57554E] hover:text-white text-[10px] sm:text-[11px] font-bold inline-flex items-center gap-0.5 transition-colors cursor-pointer shrink-0 whitespace-nowrap"
            >
              <span className="hidden sm:inline">{detailsLabel}</span>
              <ChevronRight className="h-3 w-3" />
            </button>
          )}
        </div>
        <div
          className={cn(
            'text-[15px] sm:text-xl font-extrabold tracking-tight tabular-nums mt-1.5 leading-tight whitespace-nowrap truncate',
            tone === 'accent' && 'text-[#008C76]',
            tone === 'good' && 'text-[#008C76]',
            tone === 'warn' && 'text-rose-600',
            tone === 'default' && 'text-[#181816]'
          )}
        >
          {value}
        </div>
      </div>
      <div className="text-[10.5px] sm:text-xs font-medium text-[#6E6C64] mt-1.5 tabular-nums line-clamp-2 leading-snug">
        {subtext}
      </div>
    </div>
  );
}

// Stage 6 Quick Check-Out Picker Modal (Scan-first or pick active guest band to verify, refund, deactivate & send to Warehouse Cleaning)
function QuickCheckOutPickerModal({
  isOpen,
  onClose,
  activeBands,
  currency,
  onSelectBand,
}: {
  isOpen: boolean;
  onClose: () => void;
  activeBands: StoredWristbandDoc[];
  currency: ReturnType<typeof getDefaultAccountingCurrency>;
  onSelectBand: (band: StoredWristbandDoc, scanVerified?: boolean) => void;
}) {
  const capabilities = useMemo(() => detectDeviceNfcCapabilities(), []);
  const [searchText, setSearchText] = useState('');
  const [scanCodeInput, setScanCodeInput] = useState('');
  const [scanErrorMsg, setScanErrorMsg] = useState<string | null>(null);
  const [isScanningNfc, setIsScanningNfc] = useState(false);
  const scanInputRef = useRef<HTMLInputElement | null>(null);
  const nfcAbortRef = useRef<AbortController | null>(null);

  const matchScannedBand = (rawInput: string): StoredWristbandDoc | null => {
    const raw = rawInput.trim();
    if (!raw) return null;
    const norm = raw.replace(/^#/, '').toUpperCase();
    return (
      activeBands.find((b) => {
        const code = String((b as any).bandCode || '').replace(/^#/, '').toUpperCase();
        const bBooking = String(b.bandBookingId || '').replace(/^#/, '').toUpperCase();
        const docId = String(b.id || '').toUpperCase();
        const uid = String(b.uid || '').replace(/^#/, '').toUpperCase();
        return (
          norm === code ||
          norm === bBooking ||
          norm === docId ||
          norm === uid ||
          physicalIdsMatch(raw, b.uid) ||
          (b.chipUid ? physicalIdsMatch(raw, b.chipUid) : false)
        );
      }) || null
    );
  };

  const handleScanLookup = (rawInput: string) => {
    const cleaned = rawInput.trim();
    if (!cleaned) return;
    const matched = matchScannedBand(cleaned);
    if (matched) {
      playNfcBeep('ok');
      setScanErrorMsg(null);
      setScanCodeInput('');
      onSelectBand(matched, true);
    } else {
      playNfcBeep('err');
      setScanErrorMsg(
        `Scanned band "${cleaned.toUpperCase()}" does not match any active wristband currently out with a guest.`
      );
    }
  };

  useEffect(() => {
    if (!isOpen) {
      nfcAbortRef.current?.abort();
      nfcAbortRef.current = null;
      return;
    }
    setSearchText('');
    setScanCodeInput('');
    setScanErrorMsg(null);
    setIsScanningNfc(false);
    setTimeout(() => scanInputRef.current?.focus(), 60);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const detach = attachHidKeyboardScanner({
      onScan: (uid) => {
        handleScanLookup(uid);
      },
    });
    return () => detach();
  }, [isOpen, activeBands]);

  const handleWebNfcTap = async () => {
    if (!capabilities.supportsWebNfc) {
      scanInputRef.current?.focus();
      return;
    }
    if (isScanningNfc) {
      nfcAbortRef.current?.abort();
      nfcAbortRef.current = null;
      setIsScanningNfc(false);
      return;
    }
    try {
      const controller = new AbortController();
      nfcAbortRef.current = controller;
      const NDEFReaderClass = (window as any).NDEFReader;
      const ndef = new NDEFReaderClass();
      setIsScanningNfc(true);
      setScanErrorMsg(null);

      const serial = await new Promise<string>((resolve, reject) => {
        const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
        controller.signal.addEventListener('abort', onAbort, { once: true });
        ndef.onreading = (ev: any) => {
          controller.signal.removeEventListener('abort', onAbort);
          const s = (ev?.serialNumber || '').toUpperCase();
          if (s) resolve(s);
          else reject(new Error('Could not read wristband serial.'));
        };
        ndef.onreadingerror = () => {
          controller.signal.removeEventListener('abort', onAbort);
          reject(new Error('Failed to read wristband. Hold steady and try again.'));
        };
        ndef.scan({ signal: controller.signal }).catch((e: any) => {
          controller.signal.removeEventListener('abort', onAbort);
          reject(e);
        });
      });

      controller.abort();
      handleScanLookup(serial);
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        playNfcBeep('err');
        setScanErrorMsg(err?.message || 'NFC scan failed.');
      }
    } finally {
      nfcAbortRef.current = null;
      setIsScanningNfc(false);
    }
  };

  const filtered = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    if (!q) return activeBands;
    return activeBands.filter((b) => {
      const code = String((b as any).bandCode || '').toLowerCase();
      return (
        String(b.guestName || '').toLowerCase().includes(q) ||
        String(b.uid || '').toLowerCase().includes(q) ||
        code.includes(q) ||
        String(b.tourTitle || '').toLowerCase().includes(q)
      );
    });
  }, [activeBands, searchText]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="bg-white border border-slate-200 rounded-xl max-w-xl w-full max-h-[85vh] flex flex-col overflow-hidden shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-bold text-slate-950 tracking-tight">
              Scan to Collect &amp; Return Band
            </h3>
            <p className="text-xs font-medium text-slate-500 mt-0.5">
              Scan the guest wristband to verify you are collecting, refunding, and clearing the right band
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close check-out picker"
            className="h-9 w-9 rounded-lg border border-slate-200 flex items-center justify-center text-slate-500 hover:text-slate-950 hover:bg-slate-50 cursor-pointer shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Primary Scan-to-Collect Bar */}
        <div className="p-4 bg-[#F0FDFA] border-b border-[#99F6E4] space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-bold text-[#0F766E] flex items-center gap-1.5">
              <ScanLine className="h-4 w-4" />
              <span>1. Tap or Scan Physical Band to Collect &amp; Return</span>
            </span>
            <span className="text-[11px] font-semibold text-[#0F766E]">
              Auto-matches exact band &amp; guest slot
            </span>
          </div>
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
            <div className="relative flex-1">
              <Usb className="h-4 w-4 text-[#0F766E] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                ref={scanInputRef}
                type="text"
                value={scanCodeInput}
                onChange={(e) => setScanCodeInput(e.target.value.toUpperCase())}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && scanCodeInput.trim()) {
                    e.preventDefault();
                    handleScanLookup(scanCodeInput);
                  }
                }}
                placeholder="Tap band on USB reader or scan Band ID / #Code (e.g. #LKFXBM-A1)..."
                className="w-full min-h-[42px] pl-9 pr-3 py-2 rounded-lg bg-white border border-[#99F6E4] text-xs font-mono font-bold text-slate-950 placeholder:text-slate-400 focus:border-[#0F766E] focus:outline-none"
              />
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                disabled={!scanCodeInput.trim()}
                onClick={() => handleScanLookup(scanCodeInput)}
                className="min-h-[42px] px-4 py-2 rounded-lg bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
              >
                <ScanLine className="h-3.5 w-3.5" />
                <span>Scan &amp; Open</span>
              </button>
              {capabilities.supportsWebNfc && (
                <button
                  type="button"
                  onClick={handleWebNfcTap}
                  className="min-h-[42px] px-3 py-2 rounded-lg bg-white border border-[#99F6E4] hover:bg-teal-50 text-[#0F766E] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Radio className="h-3.5 w-3.5" />
                  <span>{isScanningNfc ? 'Tap Band...' : 'Tap NFC'}</span>
                </button>
              )}
            </div>
          </div>

          {scanErrorMsg && (
            <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs font-bold text-red-700 flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-red-600 shrink-0" />
              <span>{scanErrorMsg}</span>
            </div>
          )}
        </div>

        {/* Search Filter for Active Bands List */}
        <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
          <div className="relative flex-1">
            <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="Filter active bands by guest name, band code, or UID..."
              className="w-full min-h-[36px] pl-8 pr-3 py-1 rounded-lg bg-white border border-slate-200 text-xs font-medium text-slate-950 focus:border-slate-950 focus:outline-none"
            />
          </div>
          <span className="text-[11px] font-semibold text-slate-500 shrink-0 tabular-nums">
            {filtered.length} active
          </span>
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-slate-200">
          {filtered.length === 0 ? (
            <div className="py-12 px-6 text-center space-y-1.5">
              <CheckCircle2 className="h-8 w-8 text-emerald-600 mx-auto" />
              <p className="text-sm font-bold text-slate-950">No active bands to check out</p>
              <p className="text-xs font-medium text-slate-500">
                All paired bands have either been returned or none match your search.
              </p>
            </div>
          ) : (
            filtered.map((band) => {
              const coins = getBandCoinBalance(band);
              const codeLabel = (band as any).bandCode || band.bandBookingId || band.id;
              return (
                <div
                  key={band.id}
                  className="px-5 py-3.5 flex items-center justify-between gap-3 hover:bg-slate-50 transition-colors"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-bold text-slate-950 truncate">
                        {band.guestName || 'Guest'}
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-800 font-mono text-[11px] font-bold shrink-0">
                        {codeLabel}
                      </span>
                      {band.uid && band.uid !== codeLabel && (
                        <span className="font-mono text-[11px] font-semibold text-[#0F766E] shrink-0">
                          UID {band.uid}
                        </span>
                      )}
                    </div>
                    <div className="text-xs font-medium text-slate-500 truncate mt-0.5 tabular-nums">
                      {band.slotLabel ? `${band.slotLabel} · ` : ''}
                      {band.tourTitle || 'Tour Guest'}
                    </div>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    <div className="text-right tabular-nums">
                      <div className="text-xs font-bold text-[#0F766E]">{coins} Coins</div>
                      <div className="text-[11px] font-medium text-slate-500">
                        {formatAccountingPrice(coins * NFC_COIN_VALUE_IDR, currency)}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onSelectBand(band, false)}
                      className="min-h-[38px] px-3 py-1.5 rounded-lg border border-[#0F766E] bg-white hover:bg-[#F0FDFA] text-[#0F766E] text-xs font-bold cursor-pointer whitespace-nowrap inline-flex items-center gap-1.5"
                    >
                      <ScanLine className="h-3.5 w-3.5" />
                      <span>Scan to Return</span>
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}

export default function RoleHomeWorkspaces({
  effectiveRole,
  fieldSection = 'redeem',
  bookings,
  tours = [],
  users = [],
  wristbands,
  pendingDeleteRequests = [],
  currentUserProfile,
  onNavigate,
  onOpenClassicSummary,
}: RoleHomeWorkspacesProps) {
  const todayYmd = getBaliTodayYmd();
  const [currency, setCurrency] = useState(getDefaultAccountingCurrency());
  const staffName =
    currentUserProfile?.displayName ||
    auth.currentUser?.displayName ||
    auth.currentUser?.email ||
    'Staff';

  const { isOnline, queue, pendingCount, isSyncing, syncNow } = useOfflineOpsSync(bookings);
  const { bands: physicalBandInventory } = useRegisteredBandInventory();
  const { products: liveCatalogProducts } = useLiveNfcCatalog();

  // Band Warehouse Breakdown (Stage 7)
  const warehouseStats = useMemo(() => {
    let ready = 0;
    let cleaning = 0;
    let damagedOrLost = 0;
    for (const b of physicalBandInventory) {
      if (b.condition === 'pending_sanitation') cleaning += 1;
      else if (b.condition === 'damaged' || b.condition === 'lost' || b.retired) damagedOrLost += 1;
      else ready += 1;
    }
    return {
      total: physicalBandInventory.length,
      ready,
      cleaning,
      damagedOrLost,
    };
  }, [physicalBandInventory]);

  const pendingSanitationBands = useMemo(
    () => physicalBandInventory.filter((b) => b.condition === 'pending_sanitation'),
    [physicalBandInventory]
  );

  // Band Admin local controls
  const [bandAdminTab, setBandAdminTab] = useState<'needs_clear' | 'active_out'>('needs_clear');
  const [bandAdminQuery, setBandAdminQuery] = useState('');
  const [bandAdminBusyId, setBandAdminBusyId] = useState<string | null>(null);
  const [bandAdminScanInput, setBandAdminScanInput] = useState('');
  const [bandAdminScanError, setBandAdminScanError] = useState<string | null>(null);
  const [bandAdminVerifyClearTarget, setBandAdminVerifyClearTarget] =
    useState<RegisteredBandItem | null>(null);
  const bandAdminScanInputRef = useRef<HTMLInputElement | null>(null);

  // Keep currency synced with global setting
  useEffect(() => {
    const onCurrChange = () => setCurrency(getDefaultAccountingCurrency());
    window.addEventListener('site-currency-changed', onCurrChange);
    return () => window.removeEventListener('site-currency-changed', onCurrChange);
  }, []);

  // Bounded one-shot operational reads (Quota-efficient: runs once per role/date)
  const [lowStockItems, setLowStockItems] = useState<
    Array<{ id: string; name: string; stock: number; collectionName: string }>
  >([]);
  const [todayTopUpIDR, setTodayTopUpIDR] = useState(0);
  const [todayPosIDR, setTodayPosIDR] = useState(0);
  const [todayAddOnIDR, setTodayAddOnIDR] = useState(0);
  const [accountingFeed, setAccountingFeed] = useState<{
    totalPosIDR: number;
    totalTopUpIDR: number;
    totalExpensesIDR: number;
    posOrderCount: number;
    expenseEntries: Array<{ id: string; date: string; label: string; category: string; amountIDR: number }>;
  }>({
    totalPosIDR: 0,
    totalTopUpIDR: 0,
    totalExpensesIDR: 0,
    posOrderCount: 0,
    expenseEntries: [],
  });
  const [accountingDetailTab, setAccountingDetailTab] = useState<
    'collected' | 'receivables' | 'revenue' | 'commissions' | 'pos' | 'expenses' | 'deposits' | null
  >(null);
  const [loyaltyStats, setLoyaltyStats] = useState({
    pointsIssued: 0,
    pointsRedeemed: 0,
    redemptionCount: 0,
  });
  const [hourlyTraffic, setHourlyTraffic] = useState<Record<number, number>>({});

  useEffect(() => {
    let cancelled = false;
    const loadLightOps = async () => {
      try {
        if (effectiveRole === 'boss' || effectiveRole === 'manager' || effectiveRole === 'accounting') {
          const [mealsSnap, rentalsSnap, merchSnap] = await Promise.all([
            getDocs(query(collection(db, 'meals'), limit(80))).catch(() => null),
            getDocs(query(collection(db, 'rentals'), limit(80))).catch(() => null),
            getDocs(query(collection(db, 'merchandise'), limit(80))).catch(() => null),
          ]);
          const lows: Array<{ id: string; name: string; stock: number; collectionName: string }> = [];
          const scanSnap = (snap: any, colName: string) => {
            if (!snap) return;
            snap.docs.forEach((d: any) => {
              const data = d.data() || {};
              const track = Boolean(data.trackStock ?? data.stockCount !== undefined);
              const stock = Number(data.stockCount ?? data.stock ?? 999);
              if (track && Number.isFinite(stock) && stock <= 5) {
                lows.push({
                  id: d.id,
                  name: String(data.name || data.title || d.id),
                  stock: Math.max(0, stock),
                  collectionName: colName,
                });
              }
            });
          };
          scanSnap(mealsSnap, 'meals');
          scanSnap(rentalsSnap, 'rentals');
          scanSnap(merchSnap, 'merchandise');
          if (!cancelled) setLowStockItems(lows.slice(0, 8));
        }

        if (effectiveRole === 'boss' || effectiveRole === 'manager' || effectiveRole === 'accounting') {
          const [nfcTxSnap, posSnap] = await Promise.all([
            getDocs(query(collection(db, 'nfc_transactions'), limit(180))).catch(() => null),
            getDocs(query(collection(db, 'pos_orders'), limit(150))).catch(() => null),
          ]);
          let topupSum = 0;
          let addonSum = 0;
          let ptsIssued = 0;
          let ptsRedeemed = 0;
          let redeemCount = 0;
          const hourBuckets: Record<number, number> = {};

          if (nfcTxSnap) {
            nfcTxSnap.docs.forEach((d) => {
              const data = d.data() as any;
              const dateKey = String(data.dateKey || data.dateTime || '').slice(0, 10);
              const pts = Number(data.points || 0);
              const amount = Number(data.amountIDR ?? Math.abs(pts) * NFC_COIN_VALUE_IDR);
              if (data.category === 'MANUAL_TOPUP' || data.category === 'TOPUP') {
                ptsIssued += Math.max(0, pts);
                if (dateKey === todayYmd) topupSum += amount;
              } else if (data.category === 'PURCHASE' || pts < 0) {
                ptsRedeemed += Math.abs(pts);
                redeemCount += 1;
                if (dateKey === todayYmd && String(data.merchant || '').toLowerCase().includes('field')) {
                  addonSum += amount;
                }
              }
              if (dateKey === todayYmd) {
                const hr = extractLocalHour(data.dateTime);
                if (hr !== null) hourBuckets[hr] = (hourBuckets[hr] || 0) + 1;
              }
            });
          }

          let posSum = 0;
          if (posSnap) {
            posSnap.docs.forEach((d) => {
              const data = d.data() as any;
              const rawDt = String(
                data.lastRedeemedAt || data.createdAt || data.timestamp || data.date || ''
              );
              const dt = rawDt.slice(0, 10);
              if (dt === todayYmd) {
                const recognized = data.revenueStatus
                  ? Number(data.recognizedRevenueIDR || 0)
                  : Number(data.totalIDR ?? data.totalAmount ?? 0);
                if (recognized > 0) {
                  posSum += recognized;
                }
                const hr = extractLocalHour(rawDt);
                if (hr !== null) hourBuckets[hr] = (hourBuckets[hr] || 0) + 1;
              }
            });
          }

          if (effectiveRole === 'accounting') {
            const [billsSnap, accTxSnap, accJrnSnap] = await Promise.all([
              getDocs(query(collection(db, 'accounting_bills'), limit(250))).catch(() => null),
              getDocs(query(collection(db, 'accounting_transactions'), limit(250))).catch(() => null),
              getDocs(query(collection(db, 'accounting_journals'), limit(200))).catch(() => null),
            ]);

            let allPosSum = 0;
            let posOrderCount = 0;
            if (posSnap) {
              posSnap.docs.forEach((d) => {
                const data = d.data() as any;
                const status = String(data.status || '').toLowerCase();
                if (['cancelled', 'canceled', 'void', 'voided', 'refunded'].includes(status)) return;
                if (data.isDemo === true || data.isSimulated === true) return;
                const amt = data.revenueStatus
                  ? Number(data.recognizedRevenueIDR || 0)
                  : Number(data.totalIDR ?? data.totalAmount ?? 0);
                if (amt > 0) {
                  allPosSum += amt;
                  posOrderCount += 1;
                }
              });
            }

            let allTopUpSum = 0;
            if (nfcTxSnap) {
              nfcTxSnap.docs.forEach((d) => {
                const data = d.data() as any;
                if (data.isDemo === true || data.isSimulated === true) return;
                const status = String(data.status || '').toUpperCase();
                if (['CANCELLED', 'FAILED', 'VOID', 'REVERSED'].includes(status)) return;
                const pts = Number(data.points || 0);
                const amount = Number(data.amountIDR ?? Math.abs(pts) * NFC_COIN_VALUE_IDR);
                if (amount > 0 && (data.category === 'MANUAL_TOPUP' || data.category === 'TOPUP')) {
                  allTopUpSum += amount;
                }
              });
            }

            let totalExpensesIDR = 0;
            const expenseEntries: Array<{
              id: string;
              date: string;
              label: string;
              category: string;
              amountIDR: number;
            }> = [];
            const billedIds = new Set<string>();

            if (billsSnap) {
              billsSnap.docs.forEach((d) => {
                const data = d.data() as any;
                if (data.isDemo === true || data.isSimulated === true) return;
                const status = String(data.status || '').toLowerCase();
                if (['void', 'voided', 'cancelled', 'canceled', 'draft'].includes(status)) return;
                const amount = Number(data.amountIDR ?? data.totalAmount ?? 0);
                if (amount <= 0) return;
                totalExpensesIDR += amount;
                billedIds.add(d.id);
                expenseEntries.push({
                  id: d.id,
                  date: String(data.date || data.billDate || data.dueDate || '').slice(0, 10),
                  label: String(data.vendorName || data.description || data.billNumber || 'Vendor Bill'),
                  category: 'Vendor Bill',
                  amountIDR: amount,
                });
              });
            }

            if (accTxSnap) {
              accTxSnap.docs.forEach((d) => {
                const data = d.data() as any;
                if (data.isDemo === true || data.isSimulated === true) return;
                if (data.type !== 'outgoing') return;
                if (d.id.startsWith('tx_pay_') && billedIds.has(d.id.replace(/^tx_pay_/, ''))) return;
                if (data.billId && billedIds.has(String(data.billId))) return;
                const amount = Number(data.amountIDR || 0);
                if (amount <= 0) return;
                totalExpensesIDR += amount;
                expenseEntries.push({
                  id: d.id,
                  date: String(data.date || '').slice(0, 10),
                  label: String(data.description || data.party || data.category || 'Outgoing Cash'),
                  category: String(data.category || 'Cash Out'),
                  amountIDR: amount,
                });
              });
            }

            if (accJrnSnap) {
              accJrnSnap.docs.forEach((d) => {
                const data = d.data() as any;
                if (data.isDemo === true || data.isSimulated === true) return;
                const status = String(data.status || '').toLowerCase();
                if (['void', 'voided', 'cancelled', 'reversed', 'draft'].includes(status)) return;
                const src = String(data.sourceType || data.sourceModule || '').toLowerCase();
                if (src.includes('booking') || src.includes('bill') || src.includes('commission')) return;
                const lines: any[] = Array.isArray(data.lines) ? data.lines : [];
                let jrnExp = 0;
                lines.forEach((ln) => {
                  const code = String(ln?.accountCode || ln?.code || '').trim();
                  if (code.startsWith('5') || code.startsWith('6') || code.startsWith('7') || code.startsWith('8')) {
                    const diff = Number(ln?.debit || 0) - Number(ln?.credit || 0);
                    if (diff > 0) jrnExp += diff;
                  }
                });
                if (jrnExp > 0) {
                  totalExpensesIDR += jrnExp;
                  expenseEntries.push({
                    id: d.id,
                    date: String(data.date || data.journalDate || '').slice(0, 10),
                    label: String(data.description || data.reference || 'Expense Journal'),
                    category: 'Journal Entry',
                    amountIDR: jrnExp,
                  });
                }
              });
            }

            expenseEntries.sort((a, b) => b.date.localeCompare(a.date));

            if (!cancelled) {
              setAccountingFeed({
                totalPosIDR: Math.max(allPosSum, posSum),
                totalTopUpIDR: Math.max(allTopUpSum, topupSum),
                totalExpensesIDR,
                posOrderCount,
                expenseEntries: expenseEntries.slice(0, 25),
              });
            }
          }

          if (!cancelled) {
            setTodayTopUpIDR(topupSum);
            setTodayPosIDR(posSum);
            setTodayAddOnIDR(addonSum);
            setLoyaltyStats({
              pointsIssued: ptsIssued,
              pointsRedeemed: ptsRedeemed,
              redemptionCount: redeemCount,
            });
            setHourlyTraffic(hourBuckets);
          }
        }
      } catch {
        // Non-blocking light summary read
      }
    };
    loadLightOps();
    return () => {
      cancelled = true;
    };
  }, [effectiveRole, todayYmd]);

  // Merge live wristbands with offline cache + project pending offline ops
  const projectedActiveBands = useMemo(() => {
    const base = wristbands.length > 0 ? wristbands : loadCachedWristbands();
    return base
      .filter((w) => w.status !== 'returned' && w.status !== 'lost' && (w.status as string) !== 'damaged')
      .map((w) => projectWristbandWithOfflineOps(w, queue));
  }, [wristbands, queue]);

  // Core daily operational metrics computed directly from live bookings & wristbands
  const ops = useMemo(() => {
    const realBookings = bookings.filter(
      (b) => b.status !== 'cancelled' && !isSimulatedBookingRecord(b)
    );

    let todayGuests = 0;
    let totalPaxCount = 0;
    let confirmedBookingsCount = 0;
    let pendingBookingsCount = 0;
    let earnedRevenueIDR = 0;
    let pendingRevenueIDR = 0;
    let todayGrossRevenueIDR = 0;
    let todayEarnedRevenueIDR = 0;
    let earnedCommissionIDR = 0;
    let todayNeedBandCount = 0;
    let todayTotalBands = 0;
    let todayRedeemedBands = 0;
    let unredeemedBookingsCount = 0;

    const channelTotals: Record<CustomerChannelType, { count: number; revenueIDR: number }> = {
      website: { count: 0, revenueIDR: 0 },
      ota: { count: 0, revenueIDR: 0 },
      walkin: { count: 0, revenueIDR: 0 },
      agent: { count: 0, revenueIDR: 0 },
    };

    const todayArrivals: Array<{
      booking: Booking;
      written: number;
      required: number;
      needsBand: boolean;
      pax: number;
    }> = [];

    for (const b of realBookings) {
      const slots = buildGuestWristbandSlots(b, wristbands);
      const isTodayArrival = (b.date || '').slice(0, 10) === todayYmd;
      const isCreatedToday = resolveBookingCreatedYmd(b) === todayYmd;
      const ch = classifyBookingChannel(b);
      channelTotals[ch].count += 1;

      if (b.status === 'confirmed' || b.status === 'completed') {
        confirmedBookingsCount += 1;
      } else {
        pendingBookingsCount += 1;
      }

      const pax = Math.max(
        1,
        Number(b.participants?.adults || 0) + Number(b.participants?.children || 0)
      );
      totalPaxCount += pax;

      let bookingGrossIDR = 0;
      let bookingEarnedIDR = 0;
      let hasAnyRedeemed = false;

      for (const slot of slots) {
        const share = calculateBandRevenueShare(b, {
          slotIndex: slot.slotIndex,
          guestType: slot.guestType,
          bandSuffix: slot.suffix,
          bandBookingId: slot.bandBookingId,
        });
        const rec = evaluateBandRecognition(b, slot);
        bookingGrossIDR += share.bandGrossIDR;
        if (rec.isRecognized) {
          hasAnyRedeemed = true;
          bookingEarnedIDR += share.bandGrossIDR;
          earnedRevenueIDR += share.bandGrossIDR;
          earnedCommissionIDR += share.bandCommission;
        } else {
          pendingRevenueIDR += share.bandGrossIDR;
        }
      }

      if (!hasAnyRedeemed) unredeemedBookingsCount += 1;
      channelTotals[ch].revenueIDR += bookingGrossIDR;

      if (isTodayArrival || isCreatedToday) {
        const summary = getBookingNfcSummary(b, wristbands);
        if (isTodayArrival) {
          todayGuests += pax;
          todayTotalBands += summary.required;
          todayRedeemedBands += slots.filter((s) => s.redeemed).length;
          todayGrossRevenueIDR += bookingGrossIDR;
          todayEarnedRevenueIDR += bookingEarnedIDR;
        } else if (isCreatedToday) {
          todayGrossRevenueIDR += bookingGrossIDR;
        }
        const needsBand = summary.state !== 'complete';
        if (needsBand && isTodayArrival) {
          todayNeedBandCount += Math.max(1, summary.required - summary.written);
        }
        if (isTodayArrival) {
          todayArrivals.push({
            booking: b,
            written: summary.written,
            required: summary.required,
            needsBand,
            pax,
          });
        }
      }
    }

    todayArrivals.sort((a, b) => Number(b.needsBand) - Number(a.needsBand));

    const activeCoinLiabilityIDR = projectedActiveBands.reduce(
      (sum, w) => sum + getBandCoinBalance(w) * NFC_COIN_VALUE_IDR,
      0
    );
    const activeCoinsTotal = projectedActiveBands.reduce(
      (sum, w) => sum + getBandCoinBalance(w),
      0
    );
    const totalGrossRevenueIDR = earnedRevenueIDR + pendingRevenueIDR;

    return {
      totalBookingsCount: realBookings.length,
      confirmedBookingsCount,
      pendingBookingsCount,
      totalPaxCount,
      todayGuests,
      totalGrossRevenueIDR,
      todayGrossRevenueIDR,
      todayEarnedRevenueIDR,
      earnedRevenueIDR,
      pendingRevenueIDR,
      earnedCommissionIDR,
      todayNeedBandCount,
      todayTotalBands,
      todayRedeemedBands,
      unredeemedBookingsCount,
      activeCoinLiabilityIDR,
      activeCoinsTotal,
      channelTotals,
      todayArrivals,
      allPendingBands: realBookings
        .map((b) => {
          const summary = getBookingNfcSummary(b, wristbands);
          return {
            booking: b,
            written: summary.written,
            required: summary.required,
            needsBand: summary.state !== 'complete',
            pax: Math.max(
              1,
              Number(b.participants?.adults || 0) + Number(b.participants?.children || 0)
            ),
          };
        })
        .filter((x) => x.needsBand)
        .slice(0, 10),
    };
  }, [bookings, wristbands, projectedActiveBands, todayYmd]);

  // Peak Hour Traffic (08:00–18:00 combined from today's wristband check-ins + POS + NFC scans)
  const peakHours = useMemo(() => {
    const counts: Record<number, number> = { ...hourlyTraffic };
    projectedActiveBands.forEach((w) => {
      const ts = w.lastActionAt || w.issuedAt;
      if (ts && ts.slice(0, 10) === todayYmd) {
        const hr = extractLocalHour(ts);
        if (hr !== null) counts[hr] = (counts[hr] || 0) + 1;
      }
    });
    const hours = [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18];
    const bars = hours.map((h) => ({
      hour: h,
      label: `${String(h).padStart(2, '0')}:00`,
      count: counts[h] || 0,
    }));
    const maxCount = Math.max(1, ...bars.map((b) => b.count));
    const peak = bars.reduce((best, cur) => (cur.count > best.count ? cur : best), bars[0]);
    return { bars, maxCount, peak };
  }, [hourlyTraffic, projectedActiveBands, todayYmd]);

  // Shared Check-Out state across roles
  const [showCheckoutPicker, setShowCheckoutPicker] = useState(false);
  const [checkoutModalBand, setCheckoutModalBand] = useState<StoredWristbandDoc | null>(null);
  const [checkoutModalScanVerified, setCheckoutModalScanVerified] = useState(false);
  const [globalNotice, setGlobalNotice] = useState<string | null>(null);

  // Front Desk (Reservation) 2-tab Guest Desk
  const [deskTab, setDeskTab] = useState<'arrivals' | 'active'>('arrivals');

  // =========================================================================
  // FIELD OPERATION: TAP BAND + ACTIVE BAND DROPDOWN + REDEEM / ADD-ONS / TOP-UP
  // =========================================================================
  const capabilities = useMemo(() => detectDeviceNfcCapabilities(), []);
  const fieldScanInputRef = useRef<HTMLInputElement | null>(null);
  const nfcAbortRef = useRef<AbortController | null>(null);
  const wedgeBufferRef = useRef('');
  const wedgeLastKeyRef = useRef(0);
  const inputBurstTimesRef = useRef<number[]>([]);
  const fieldVideoRef = useRef<HTMLVideoElement | null>(null);
  const fieldCameraStreamRef = useRef<MediaStream | null>(null);

  const mustScanToRedeem = requiresPhysicalScanToRedeem(effectiveRole);

  const [fieldScanQuery, setFieldScanQuery] = useState('');
  const [fieldDropdownOpen, setFieldDropdownOpen] = useState(false);
  const [selectedBandId, setSelectedBandId] = useState<string>('');
  const [scannedProof, setScannedProof] = useState<{
    bandId: string;
    transport: 'web_nfc' | 'qr_camera' | 'usb_hid';
    uid: string;
    scannedAt: string;
  } | null>(null);
  const [showFieldQrModal, setShowFieldQrModal] = useState(false);
  const [fieldQrError, setFieldQrError] = useState<string | null>(null);
  const [fieldMode, setFieldMode] = useState<'redeem' | 'addons' | 'topup' | 'cut_points'>(
    fieldSection === 'addons' ? 'addons' : 'redeem'
  );
  const [fieldTopUpMethod, setFieldTopUpMethod] = useState<'Cash' | 'Card / EDC' | 'QRIS'>('Cash');
  const [customCutPoints, setCustomCutPoints] = useState('');
  const [customCutReason, setCustomCutReason] = useState('');
  const [customAddOnName, setCustomAddOnName] = useState('');
  const [customAddOnPoints, setCustomAddOnPoints] = useState('30');
  const [catalogAddOnSearch, setCatalogAddOnSearch] = useState('');
  const [addOnPaymentMode, setAddOnPaymentMode] = useState<'coins' | 'cash_spot' | 'record'>('coins');
  const addOnPayWithCoins = addOnPaymentMode === 'coins';
  const [isScanningWebNfc, setIsScanningWebNfc] = useState(false);
  const [fieldBusy, setFieldBusy] = useState<string | null>(null);
  const [fieldNotice, setFieldNotice] = useState<{
    type: 'success' | 'warning' | 'error';
    text: string;
  } | null>(null);

  useEffect(() => {
    setFieldMode(fieldSection === 'addons' ? 'addons' : 'redeem');
  }, [fieldSection]);

  useEffect(() => {
    return () => {
      nfcAbortRef.current?.abort();
      if (fieldCameraStreamRef.current) {
        fieldCameraStreamRef.current.getTracks().forEach((t) => t.stop());
        fieldCameraStreamRef.current = null;
      }
    };
  }, []);

  const activeFieldBand = useMemo(() => {
    if (!selectedBandId) return null;
    return projectedActiveBands.find((w) => w.id === selectedBandId) || null;
  }, [projectedActiveBands, selectedBandId]);

  const isCurrentBandScanned = useMemo(() => {
    if (!activeFieldBand) return false;
    if (!mustScanToRedeem) return true;
    return Boolean(scannedProof && scannedProof.bandId === activeFieldBand.id);
  }, [activeFieldBand, mustScanToRedeem, scannedProof]);

  const siblingBandsForActive = useMemo(() => {
    if (!activeFieldBand?.bookingId) return [];
    return projectedActiveBands
      .filter((w) => w.bookingId === activeFieldBand.bookingId)
      .sort((a, b) => Number(a.slotIndex || 1) - Number(b.slotIndex || 1));
  }, [projectedActiveBands, activeFieldBand]);

  // Filtered active bands for the Field Band Search Dropdown
  const filteredActiveBandsForDropdown = useMemo(() => {
    const q = fieldScanQuery.trim().toLowerCase();
    if (!q) return projectedActiveBands;
    const norm = normalizeTagUid(q);
    return projectedActiveBands.filter((b) => {
      const uidNorm = normalizeTagUid(b.uid || '');
      const bCode = String((b as any).bandCode || '').toLowerCase();
      const bBookId = String((b as any).bandBookingId || b.bookingId || '').toLowerCase();
      return (
        (norm.compact && uidNorm.compact.includes(norm.compact)) ||
        bCode.includes(q) ||
        bBookId.includes(q) ||
        String(b.guestName || '').toLowerCase().includes(q) ||
        String(b.tourTitle || '').toLowerCase().includes(q)
      );
    });
  }, [projectedActiveBands, fieldScanQuery]);

  const selectFieldBand = (
    band: StoredWristbandDoc,
    transport: 'web_nfc' | 'qr_camera' | 'usb_hid' | 'manual' = 'manual'
  ) => {
    setSelectedBandId(band.id);
    if (transport !== 'manual') {
      setScannedProof({
        bandId: band.id,
        transport,
        uid: band.uid || band.id,
        scannedAt: new Date().toISOString(),
      });
    } else {
      setScannedProof((prev) => (prev && prev.bandId === band.id ? prev : null));
    }
    setFieldMode(fieldSection === 'addons' ? 'addons' : 'redeem');
    setFieldScanQuery('');
    inputBurstTimesRef.current = [];
    setFieldDropdownOpen(false);
    setFieldNotice(null);
    playNfcBeep('ok');
  };

  const resolveAndSelectBand = (
    rawInput: string,
    transport: 'web_nfc' | 'qr_camera' | 'usb_hid' | 'manual' = 'manual'
  ) => {
    let clean = rawInput.trim();
    if (!clean) return;

    // Parse NDEF / QR URL payloads if present
    let urlBookingId = '';
    let urlBandBookingId = '';
    let urlSuffix = '';
    let urlUid = '';
    if (clean.startsWith('http://') || clean.startsWith('https://')) {
      try {
        const u = new URL(clean);
        urlBookingId = (u.searchParams.get('b') || u.searchParams.get('bid') || '').trim();
        urlSuffix = (u.searchParams.get('s') || u.searchParams.get('suffix') || '').trim().toUpperCase();
        const bandParam = (u.searchParams.get('band') || u.searchParams.get('bbid') || '').trim();
        if (bandParam) urlBandBookingId = bandParam;
        else if (urlBookingId && urlSuffix) urlBandBookingId = `${urlBookingId}-${urlSuffix}`;
        urlUid = (u.searchParams.get('uid') || '').trim();
        clean = urlBandBookingId || urlUid || urlBookingId || clean;
      } catch {
        // fallback to raw token
      }
    }

    const norm = normalizeTagUid(clean);
    const lower = clean.toLowerCase();

    const matched = projectedActiveBands.find((b) => {
      const uidNorm = normalizeTagUid(b.uid || '');
      const chipNorm = normalizeTagUid((b as any).chipUid || '');
      const bCode = String((b as any).bandCode || '').toLowerCase();
      const bBookId = String((b as any).bandBookingId || '').toLowerCase();
      const idMatches =
        (norm.compact && (uidNorm.compact === norm.compact || chipNorm.compact === norm.compact)) ||
        (urlBandBookingId && bBookId === urlBandBookingId.toLowerCase()) ||
        bCode === lower ||
        bCode.replace(/^#/, '') === lower.replace(/^#/, '') ||
        bBookId === lower ||
        b.id.toLowerCase() === lower ||
        b.id.toLowerCase() === `rfid_${lower}`;
      if (idMatches) return true;
      // Only allow fuzzy guest-name matching for manual lookup (never for physical scan verification)
      if (transport === 'manual') {
        return String(b.guestName || '').toLowerCase().includes(lower);
      }
      return false;
    });

    if (matched) {
      selectFieldBand(matched, transport);
    } else {
      playNfcBeep('err');
      setFieldNotice({
        type: 'warning',
        text: `No active wristband found for "${clean}".${
          transport === 'manual' ? ' Select an active band from the dropdown below or tap the band.' : ''
        }`,
      });
    }
  };

  const resolveRef = useRef(resolveAndSelectBand);
  resolveRef.current = resolveAndSelectBand;

  // Global USB / Bluetooth RFID Keyboard Wedge Listener on Station / Counter Home
  useEffect(() => {
    if (
      effectiveRole !== 'counter' &&
      effectiveRole !== 'fnb_staff' &&
      effectiveRole !== 'boat_staff' &&
      effectiveRole !== 'watersport_staff' &&
      effectiveRole !== 'tour_staff'
    ) {
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
      ) {
        return;
      }
      const now = Date.now();
      if (now - wedgeLastKeyRef.current > 120) {
        wedgeBufferRef.current = '';
      }
      wedgeLastKeyRef.current = now;

      if (e.key === 'Enter') {
        const payload = wedgeBufferRef.current.trim();
        wedgeBufferRef.current = '';
        if (payload.length >= 4) {
          e.preventDefault();
          resolveRef.current(payload, 'usb_hid');
        }
        return;
      }
      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        wedgeBufferRef.current += e.key;
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [effectiveRole]);

  const closeFieldCameraQrScanner = () => {
    if (fieldCameraStreamRef.current) {
      fieldCameraStreamRef.current.getTracks().forEach((t) => t.stop());
      fieldCameraStreamRef.current = null;
    }
    setShowFieldQrModal(false);
  };

  const openFieldCameraQrScanner = async () => {
    setShowFieldQrModal(true);
    setFieldQrError(null);
    if (!capabilities.supportsCameraQr) {
      setFieldQrError('Camera access is not available on this device.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment' },
      });
      fieldCameraStreamRef.current = stream;
      if (fieldVideoRef.current) {
        fieldVideoRef.current.srcObject = stream;
        await fieldVideoRef.current.play();
      }
      if ('BarcodeDetector' in window) {
        const Detector = (window as any).BarcodeDetector;
        const detector = new Detector({ formats: ['qr_code', 'code_128'] });
        let cancelled = false;
        const tick = async () => {
          if (cancelled || !fieldVideoRef.current || !fieldCameraStreamRef.current) return;
          try {
            const barcodes = await detector.detect(fieldVideoRef.current);
            if (barcodes.length > 0 && barcodes[0].rawValue) {
              cancelled = true;
              closeFieldCameraQrScanner();
              resolveRef.current(barcodes[0].rawValue, 'qr_camera');
              return;
            }
          } catch {
            // frame skip
          }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      } else {
        setFieldQrError('Live camera ready. On iPhone Safari, point your Camera app at the QR code.');
      }
    } catch (err: any) {
      setFieldQrError(err?.message || 'Camera permission denied.');
    }
  };

  const handleStartWebNfcScan = async () => {
    if (!capabilities.supportsWebNfc) {
      fieldScanInputRef.current?.focus();
      setFieldNotice({
        type: 'warning',
        text: 'Tap the wristband on your USB NFC reader or scan the QR pass to verify for redeem.',
      });
      return;
    }
    try {
      nfcAbortRef.current?.abort();
      const controller = new AbortController();
      nfcAbortRef.current = controller;
      setIsScanningWebNfc(true);
      setFieldNotice(null);
      const NDEFReaderCtor = (window as any).NDEFReader;
      const reader = new NDEFReaderCtor();
      await reader.scan({ signal: controller.signal });
      reader.addEventListener('reading', (event: any) => {
        const parsed = parseNdefReadingEvent(event);
        const token =
          parsed.casplaMeta?.bandBookingId ||
          parsed.casplaMeta?.bookingId ||
          parsed.uid ||
          event.serialNumber ||
          '';
        if (token) resolveRef.current(token, 'web_nfc');
        setIsScanningWebNfc(false);
        controller.abort();
      });
    } catch {
      setIsScanningWebNfc(false);
      fieldScanInputRef.current?.focus();
    }
  };

  const handleFieldQuickRedeem = async (entitlementId: string, entitlementTitle: string) => {
    if (!activeFieldBand) return;
    if (mustScanToRedeem && (!scannedProof || scannedProof.bandId !== activeFieldBand.id)) {
      playNfcBeep('err');
      setFieldNotice({
        type: 'warning',
        text: 'Physical scan required: Tap NFC wristband, scan QR, or use RFID reader before redeeming.',
      });
      return;
    }
    setFieldBusy(`redeem:${entitlementId}`);
    setFieldNotice(null);

    const bandBookingId = String(
      (activeFieldBand as any).bandBookingId || activeFieldBand.bookingId || activeFieldBand.id
    );
    const nowIso = new Date().toISOString();

    try {
      if (!isOnline) {
        enqueueOfflineOp({
          opId: generateOfflineOpId('off_redeem'),
          type: 'OFFLINE_REDEEM',
          createdAt: nowIso,
          status: 'queued',
          bandDocId: activeFieldBand.id,
          bandUid: activeFieldBand.uid,
          bandCode: (activeFieldBand as any).bandCode,
          bookingId: activeFieldBand.bookingId || '',
          bandBookingId,
          guestName: activeFieldBand.guestName || 'Guest',
          entitlementId,
          entitlementTitle,
          station: 'Field Station',
          staffName,
        });
        playNfcBeep('ok');
        setFieldNotice({
          type: 'success',
          text: `Done! "${entitlementTitle}" saved offline — will sync automatically.`,
        });
        return;
      }

      const bandRef = doc(db, 'rfid_wristbands', activeFieldBand.id);
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(bandRef);
        if (!snap.exists()) throw new Error('Wristband record not found.');
        const data = snap.data() as any;
        const entitlements = Array.isArray(data.entitlements)
          ? data.entitlements.map((e: any) =>
              e.id === entitlementId || e.name === entitlementTitle || e.title === entitlementTitle
                ? { ...e, active: false, status: 'inactive', scannedAt: nowIso, scannedBy: staffName }
                : e
            )
          : [];
        const redeemedIds = Array.from(
          new Set([
            ...(Array.isArray(data.redeemedEntitlements) ? data.redeemedEntitlements : []),
            entitlementId,
          ])
        );
        const allRedeemed =
          entitlements.length > 0 &&
          entitlements.every(
            (e: any) => e.active === false || e.status === 'inactive' || e.status === 'redeemed'
          );
        const history: BandActionHistoryEntry[] = Array.isArray(data.bandHistory)
          ? data.bandHistory
          : [];
        const currentBalance = getBandCoinBalance({ id: snap.id, ...data });
        const entry: BandActionHistoryEntry = {
          id: `redeem_${Date.now()}`,
          timestamp: nowIso,
          bandDocId: activeFieldBand.id,
          bandBookingId,
          bandSuffix: activeFieldBand.bandSuffix,
          uid: activeFieldBand.uid,
          bookingId: activeFieldBand.bookingId || '',
          slotIndex: Number(activeFieldBand.slotIndex || 1),
          slotLabel: activeFieldBand.slotLabel || 'Guest #1',
          actionType: 'ACTIVITY_REDEEMED',
          title: `Redeemed: ${entitlementTitle}`,
          details: 'Field Access Control (FACS)',
          pointsDelta: 0,
          balanceAfter: currentBalance,
          staffName,
        };
        tx.update(bandRef, {
          entitlements,
          redeemedEntitlements: redeemedIds,
          hasAnyRedemption: true,
          redeemed: allRedeemed,
          bandHistory: [entry, ...history].slice(0, 60),
          lastActionAt: nowIso,
          lastActionSummary: `Redeemed: ${entitlementTitle}`,
          updatedAt: serverTimestamp(),
        });
      });

      if (activeFieldBand.bookingId) {
        await updateDoc(doc(db, 'bookings', activeFieldBand.bookingId), {
          redeemedBands: arrayUnion(bandBookingId),
          redeemedAt: nowIso,
          redeemedBy: staffName,
          updatedAt: serverTimestamp(),
        }).catch(() => {});

        const matchedBooking = bookings.find((b) => b.id === activeFieldBand.bookingId);
        if (matchedBooking) {
          await recognizeBookingRevenueOnRedeem(matchedBooking, {
            bandBookingId,
            redeemedBy: staffName,
          }).catch(() => {});
        }
      }

      playNfcBeep('ok');
      const nextSiblingWithActivity = siblingBandsForActive.find((sib) => {
        if (sib.id === activeFieldBand.id) return false;
        const sibEnts = Array.isArray((sib as any).entitlements) ? (sib as any).entitlements : [];
        return sibEnts.some(
          (e: any) =>
            (e.id === entitlementId || e.name === entitlementTitle || e.title === entitlementTitle) &&
            e.active !== false &&
            e.status !== 'inactive' &&
            e.status !== 'redeemed'
        );
      });

      if (nextSiblingWithActivity) {
        if (mustScanToRedeem) {
          setFieldNotice({
            type: 'success',
            text: `Redeemed "${entitlementTitle}"! Scan ${
              nextSiblingWithActivity.slotLabel || nextSiblingWithActivity.guestName || 'next band'
            } physically to redeem next.`,
          });
          window.setTimeout(() => {
            setScannedProof(null);
            setSelectedBandId('');
          }, 500);
        } else {
          setFieldNotice({
            type: 'success',
            text: `Redeemed "${entitlementTitle}"! Moving to ${
              nextSiblingWithActivity.slotLabel || nextSiblingWithActivity.guestName || 'next band'
            }...`,
          });
          window.setTimeout(() => {
            setSelectedBandId(nextSiblingWithActivity.id);
          }, 500);
        }
        const remainingOnThisBand = (
          Array.isArray((activeFieldBand as any).entitlements)
            ? (activeFieldBand as any).entitlements
            : []
        ).filter(
          (e: any) =>
            e.id !== entitlementId &&
            e.name !== entitlementTitle &&
            e.title !== entitlementTitle &&
            e.active !== false &&
            e.status !== 'inactive' &&
            e.status !== 'redeemed'
        );
        if (remainingOnThisBand.length === 0) {
          setFieldNotice({
            type: 'success',
            text: `Final activity "${entitlementTitle}" redeemed! Collect & return the guest wristband below.`,
          });
        } else {
          setFieldNotice({
            type: 'success',
            text: `Redeemed "${entitlementTitle}"! ${remainingOnThisBand.length} checkpoint(s) remaining on this band.`,
          });
        }
      }
    } catch (err: any) {
      playNfcBeep('err');
      setFieldNotice({
        type: 'error',
        text: err?.message || 'Could not redeem. Please try again.',
      });
    } finally {
      setFieldBusy(null);
    }
  };

  const handleFieldQuickTopUp = async (coins: number) => {
    if (!activeFieldBand || coins <= 0) return;
    setFieldBusy(`topup:${coins}`);
    setFieldNotice(null);

    const amountIDR = coins * NFC_COIN_VALUE_IDR;
    const nowIso = new Date().toISOString();

    try {
      if (!isOnline) {
        enqueueOfflineOp({
          opId: generateOfflineOpId('off_topup'),
          type: 'OFFLINE_TOPUP',
          createdAt: nowIso,
          status: 'queued',
          bandDocId: activeFieldBand.id,
          bandUid: activeFieldBand.uid,
          bandCode: (activeFieldBand as any).bandCode,
          bookingId: activeFieldBand.bookingId,
          guestName: activeFieldBand.guestName || 'Guest',
          coinsAdded: coins,
          amountIDR,
          paymentMethod: fieldTopUpMethod,
          station: 'Field Station',
          staffName,
        });
        playNfcBeep('ok');
        setFieldNotice({
          type: 'success',
          text: `Added +${coins} coins (${fieldTopUpMethod}) offline — will sync automatically.`,
        });
        return;
      }

      const opId = `topup_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const bandRef = doc(db, 'rfid_wristbands', activeFieldBand.id);
      const dateKey = getNfcDateKey(new Date(nowIso));
      const monthKey = getNfcMonthKey(new Date(nowIso));
      let balanceAfter = coins;

      await runTransaction(db, async (tx) => {
        const snap = await tx.get(bandRef);
        if (!snap.exists()) throw new Error('Wristband not found.');
        const data = snap.data() as any;
        const prevCoins = getBandCoinBalance({ id: snap.id, ...data });
        balanceAfter = prevCoins + coins;
        const history: BandActionHistoryEntry[] = Array.isArray(data.bandHistory)
          ? data.bandHistory
          : [];
        const entry: BandActionHistoryEntry = {
          id: opId,
          timestamp: nowIso,
          bandDocId: activeFieldBand.id,
          bandBookingId: String(
            (activeFieldBand as any).bandBookingId || activeFieldBand.bookingId || activeFieldBand.id
          ),
          bandSuffix: activeFieldBand.bandSuffix,
          uid: activeFieldBand.uid,
          bookingId: activeFieldBand.bookingId || '',
          slotIndex: Number(activeFieldBand.slotIndex || 1),
          slotLabel: activeFieldBand.slotLabel || 'Guest #1',
          actionType: 'POINTS_TOPUP',
          title: `Top-Up +${coins} Coins (${fieldTopUpMethod})`,
          details: `Field Station · ${formatAccountingPrice(amountIDR, currency)}`,
          pointsDelta: coins,
          balanceAfter,
          staffName,
        };
        tx.update(bandRef, {
          pointsBalance: balanceAfter,
          walletBalance: balanceAfter * NFC_COIN_VALUE_IDR,
          bandHistory: [entry, ...history].slice(0, 60),
          lastActionAt: nowIso,
          lastActionSummary: `Top-Up +${coins} coins (${fieldTopUpMethod})`,
          updatedAt: serverTimestamp(),
        });
      });

      await setDoc(doc(db, 'nfc_transactions', opId), {
        dateTime: nowIso,
        dateKey,
        monthKey,
        category: 'MANUAL_TOPUP',
        nfcCardId: activeFieldBand.uid,
        bookingId: activeFieldBand.bookingId || null,
        merchant: 'Field Station',
        points: coins,
        pointsAfter: balanceAfter,
        amountIDR,
        status: 'SUCCESSFUL',
        remarks: `Field quick top-up (${fieldTopUpMethod})`,
        staffName,
        createdAt: serverTimestamp(),
      });

      await recordNfcLedgerEvent({
        id: `nfc_topup_${opId}`,
        bookingId: activeFieldBand.bookingId,
        bandCode: (activeFieldBand as any).bandCode || activeFieldBand.uid,
        guestName: activeFieldBand.guestName || 'Guest',
        kind: 'topup',
        amountIDR,
        description: `Field Quick Coin Top-Up (+${coins} coins · ${fieldTopUpMethod})`,
      });

      playNfcBeep('ok');
      setFieldNotice({
        type: 'success',
        text: `Added +${coins} coins (${fieldTopUpMethod}). Balance is now ${balanceAfter} coins.`,
      });
    } catch (err: any) {
      playNfcBeep('err');
      setFieldNotice({
        type: 'error',
        text: err?.message || 'Top-up failed. Please try again.',
      });
    } finally {
      setFieldBusy(null);
    }
  };

  // Stage 3: Field Add-On / Extra Spot Activity directly onto guest's NFC wristband
  const handleFieldAddOn = async (
    addOnName: string,
    pointsCost: number,
    category: 'Add-On' | 'Extra' = 'Add-On',
    catalogProduct?: NfcCatalogProduct | null
  ) => {
    const cleanName = addOnName.trim();
    if (!activeFieldBand || !cleanName) return;
    const cost = Math.max(0, Math.round(Number(pointsCost || 0)));
    const liveCoins = getBandCoinBalance(activeFieldBand);

    if (addOnPaymentMode === 'coins' && cost > 0 && liveCoins < cost) {
      playNfcBeep('err');
      setFieldNotice({
        type: 'warning',
        text: `Guest only has ${liveCoins} coins (needs ${cost}). Switch to Cash/QRIS on Spot or Top-Up Points first.`,
      });
      return;
    }

    setFieldBusy(`addon:${cleanName}`);
    setFieldNotice(null);
    const nowIso = new Date().toISOString();
    const addOnId = `addon_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;

    const expandedRedeemables = (catalogProduct?.redeemableItems || [])
      .filter((ri) => ri.redeemable !== false)
      .slice()
      .sort((a, b) => Number(a.order || 0) - Number(b.order || 0));

    try {
      if (!isOnline) {
        enqueueOfflineOp({
          opId: generateOfflineOpId('off_addon'),
          type: 'OFFLINE_ADDON',
          createdAt: nowIso,
          status: 'queued',
          bandDocId: activeFieldBand.id,
          bandUid: activeFieldBand.uid,
          bandCode: (activeFieldBand as any).bandCode,
          bookingId: activeFieldBand.bookingId,
          guestName: activeFieldBand.guestName || 'Guest',
          addOnId,
          addOnName: cleanName,
          addOnCategory: category,
          pointsCost: cost,
          payWithCoins: addOnPaymentMode === 'coins',
          station: 'Field Station',
          staffName,
        });
        setCustomAddOnName('');
        playNfcBeep('ok');
        setFieldNotice({
          type: 'success',
          text: `Add-On "${cleanName}" saved to band offline — will sync automatically.`,
        });
        return;
      }

      const bandRef = doc(db, 'rfid_wristbands', activeFieldBand.id);
      let balanceAfter = liveCoins;
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(bandRef);
        if (!snap.exists()) throw new Error('Wristband not found.');
        const data = snap.data() as any;
        const prevCoins = getBandCoinBalance({ id: snap.id, ...data });
        const deduct = addOnPaymentMode === 'coins' && cost > 0 ? cost : 0;
        if (deduct > prevCoins) throw new Error(`Not enough coins on band (${prevCoins} left).`);
        balanceAfter = prevCoins - deduct;
        const entitlements = Array.isArray(data.entitlements) ? [...data.entitlements] : [];
        const maxSeq = entitlements.reduce((m: number, e: any) => Math.max(m, Number(e.sequence || 0)), entitlements.length);

        if (expandedRedeemables.length > 0) {
          expandedRedeemables.forEach((ri, idx) => {
            entitlements.push({
              id: `${addOnId}_cp_${idx}`,
              name: `${cleanName}: ${ri.label || ri.name || ri.title || 'Checkpoint'}`,
              category: ri.category || category,
              checkpointCategory: ri.category || category,
              sequence: maxSeq + idx + 1,
              quantity: 1,
              active: true,
              status: 'active',
            });
          });
        } else {
          entitlements.push({
            id: addOnId,
            name: cleanName,
            category,
            checkpointCategory: category,
            sequence: maxSeq + 1,
            quantity: 1,
            active: true,
            status: 'active',
          });
        }
        const history: BandActionHistoryEntry[] = Array.isArray(data.bandHistory)
          ? data.bandHistory
          : [];
        const entry: BandActionHistoryEntry = {
          id: addOnId,
          timestamp: nowIso,
          bandDocId: activeFieldBand.id,
          bandBookingId: String(
            (activeFieldBand as any).bandBookingId || activeFieldBand.bookingId || activeFieldBand.id
          ),
          bandSuffix: activeFieldBand.bandSuffix,
          uid: activeFieldBand.uid,
          bookingId: activeFieldBand.bookingId || '',
          slotIndex: Number(activeFieldBand.slotIndex || 1),
          slotLabel: activeFieldBand.slotLabel || 'Guest #1',
          actionType: 'PRODUCT_ADDED',
          title: `Add-On Added: ${cleanName}`,
          details:
            deduct > 0
              ? `Field Station · Paid -${deduct} coins`
              : addOnPaymentMode === 'cash_spot' && cost > 0
              ? `Field Station · Paid Cash/QRIS/Card (${formatAccountingPrice(cost * NFC_COIN_VALUE_IDR, currency)})`
              : 'Field Station · Recorded on NFC band',
          pointsDelta: -deduct,
          balanceAfter,
          staffName,
        };
        tx.update(bandRef, {
          pointsBalance: balanceAfter,
          walletBalance: balanceAfter * NFC_COIN_VALUE_IDR,
          entitlements,
          redeemed: false,
          bandHistory: [entry, ...history].slice(0, 60),
          lastActionAt: nowIso,
          lastActionSummary: `Add-On: ${cleanName}`,
          updatedAt: serverTimestamp(),
        });
      });

      if ((addOnPaymentMode === 'coins' || addOnPaymentMode === 'cash_spot') && cost > 0) {
        const amountIDR = cost * NFC_COIN_VALUE_IDR;
        const dateKey = getNfcDateKey(new Date(nowIso));
        const monthKey = getNfcMonthKey(new Date(nowIso));
        const isCoinPayment = addOnPaymentMode === 'coins';
        await setDoc(doc(db, 'nfc_transactions', addOnId), {
          dateTime: nowIso,
          dateKey,
          monthKey,
          category: 'PURCHASE',
          nfcCardId: activeFieldBand.uid,
          bookingId: activeFieldBand.bookingId || null,
          merchant: isCoinPayment ? 'Field Rental / Add-On' : 'Field Spot Cash / QRIS',
          points: isCoinPayment ? -cost : 0,
          pointsAfter: balanceAfter,
          amountIDR,
          status: 'SUCCESSFUL',
          remarks: `Field Add-On (${isCoinPayment ? 'Coins' : 'Cash/QRIS/Card'}): ${cleanName}`,
          staffName,
          createdAt: serverTimestamp(),
        }).catch(() => {});

        await recordNfcLedgerEvent({
          id: `nfc_addon_${addOnId}`,
          bookingId: activeFieldBand.bookingId,
          bandCode: (activeFieldBand as any).bandCode || activeFieldBand.uid,
          guestName: activeFieldBand.guestName || 'Guest',
          kind: 'purchase_revenue',
          amountIDR,
          description: isCoinPayment
            ? `Field Add-On (${cleanName} · -${cost} coins)`
            : `Field Spot Add-On (${cleanName} · Cash/QRIS/Card on Spot)`,
        });
      }

      setCustomAddOnName('');
      playNfcBeep('ok');
      setFieldNotice({
        type: 'success',
        text:
          addOnPaymentMode === 'coins' && cost > 0
            ? `Added "${cleanName}" to band (-${cost} coins). Switch to Redeem tab when guest uses it.`
            : addOnPaymentMode === 'cash_spot' && cost > 0
            ? `Added "${cleanName}" (Cash/QRIS/Card recorded) — ready to scan & redeem on band!`
            : `Recorded "${cleanName}" on guest's NFC band (ready to redeem).`,
      });
    } catch (err: any) {
      playNfcBeep('err');
      setFieldNotice({
        type: 'error',
        text: err?.message || 'Could not add this item to the band.',
      });
    } finally {
      setFieldBusy(null);
    }
  };

  // Stage 5: Redeem Points / Cut Redeem (-Points for vouchers, rewards, bonus services)
  const handleFieldCutPoints = async (pointsToCut: number, rewardLabel: string) => {
    if (!activeFieldBand) return;
    if (mustScanToRedeem && (!scannedProof || scannedProof.bandId !== activeFieldBand.id)) {
      playNfcBeep('err');
      setFieldNotice({
        type: 'warning',
        text: 'Physical scan required: Tap NFC wristband, scan QR, or use RFID reader before cutting points.',
      });
      return;
    }
    const pts = Math.max(0, Math.round(Number(pointsToCut || 0)));
    if (pts <= 0) return;

    const liveCoins = getBandCoinBalance(activeFieldBand);
    if (liveCoins < pts) {
      playNfcBeep('err');
      setFieldNotice({
        type: 'warning',
        text: `Not enough points on band (${liveCoins} left, needs ${pts}). Tap Add Coins first.`,
      });
      return;
    }

    const cleanLabel = rewardLabel.trim() || 'Point Redeem';
    setFieldBusy(`cut:${pts}`);
    setFieldNotice(null);
    const nowIso = new Date().toISOString();
    const amountIDR = pts * NFC_COIN_VALUE_IDR;

    try {
      if (!isOnline) {
        enqueueOfflineOp({
          opId: generateOfflineOpId('off_cut'),
          type: 'OFFLINE_POINTS_CUT',
          createdAt: nowIso,
          status: 'queued',
          bandDocId: activeFieldBand.id,
          bandUid: activeFieldBand.uid,
          bandCode: (activeFieldBand as any).bandCode,
          bookingId: activeFieldBand.bookingId,
          guestName: activeFieldBand.guestName || 'Guest',
          pointsDeducted: pts,
          rewardName: cleanLabel,
          station: 'Redeem Counter',
          staffName,
        });
        setCustomCutPoints('');
        setCustomCutReason('');
        playNfcBeep('ok');
        setFieldNotice({
          type: 'success',
          text: `Cut -${pts} points (${cleanLabel}) offline — will sync automatically.`,
        });
        return;
      }

      const opId = `cut_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const bandRef = doc(db, 'rfid_wristbands', activeFieldBand.id);
      const dateKey = getNfcDateKey(new Date(nowIso));
      const monthKey = getNfcMonthKey(new Date(nowIso));
      let balanceAfter = Math.max(0, liveCoins - pts);

      await runTransaction(db, async (tx) => {
        const snap = await tx.get(bandRef);
        if (!snap.exists()) throw new Error('Wristband not found.');
        const data = snap.data() as any;
        const prevCoins = getBandCoinBalance({ id: snap.id, ...data });
        if (prevCoins < pts) throw new Error(`Not enough points (${prevCoins} left).`);
        balanceAfter = prevCoins - pts;
        const history: BandActionHistoryEntry[] = Array.isArray(data.bandHistory)
          ? data.bandHistory
          : [];
        const entry: BandActionHistoryEntry = {
          id: opId,
          timestamp: nowIso,
          bandDocId: activeFieldBand.id,
          bandBookingId: String(
            (activeFieldBand as any).bandBookingId || activeFieldBand.bookingId || activeFieldBand.id
          ),
          bandSuffix: activeFieldBand.bandSuffix,
          uid: activeFieldBand.uid,
          bookingId: activeFieldBand.bookingId || '',
          slotIndex: Number(activeFieldBand.slotIndex || 1),
          slotLabel: activeFieldBand.slotLabel || 'Guest #1',
          actionType: 'POINTS_PURCHASE',
          title: `Redeemed: ${cleanLabel} (-${pts} pts)`,
          details: `Loyalty & Redeem Station · ${formatAccountingPrice(amountIDR, currency)}`,
          pointsDelta: -pts,
          balanceAfter,
          staffName,
        };
        tx.update(bandRef, {
          pointsBalance: balanceAfter,
          walletBalance: balanceAfter * NFC_COIN_VALUE_IDR,
          bandHistory: [entry, ...history].slice(0, 60),
          lastActionAt: nowIso,
          lastActionSummary: `Cut -${pts} pts (${cleanLabel})`,
          updatedAt: serverTimestamp(),
        });
      });

      await setDoc(doc(db, 'nfc_transactions', opId), {
        dateTime: nowIso,
        dateKey,
        monthKey,
        category: 'PURCHASE',
        nfcCardId: activeFieldBand.uid,
        bookingId: activeFieldBand.bookingId || null,
        merchant: 'Redeem Counter',
        points: -pts,
        pointsAfter: balanceAfter,
        amountIDR,
        status: 'SUCCESSFUL',
        remarks: `Points cut / reward claim: ${cleanLabel}`,
        staffName,
        createdAt: serverTimestamp(),
      });

      await recordNfcLedgerEvent({
        id: `nfc_cut_${opId}`,
        bookingId: activeFieldBand.bookingId,
        bandCode: (activeFieldBand as any).bandCode || activeFieldBand.uid,
        guestName: activeFieldBand.guestName || 'Guest',
        kind: 'purchase_revenue',
        amountIDR,
        description: `Points Redeem (${cleanLabel} · -${pts} pts)`,
      });

      setCustomCutPoints('');
      setCustomCutReason('');
      playNfcBeep('ok');
      setFieldNotice({
        type: 'success',
        text: `Done! Cut -${pts} points for "${cleanLabel}". Remaining: ${balanceAfter} points.`,
      });
    } catch (err: any) {
      playNfcBeep('err');
      setFieldNotice({
        type: 'error',
        text: err?.message || 'Could not deduct points. Please try again.',
      });
    } finally {
      setFieldBusy(null);
    }
  };

  // Shared Offline + Global Notice banners
  const sharedBanners = (
    <>
      {(!isOnline || pendingCount > 0) && (
        <div
          className={cn(
            'rounded-2xl border px-4 py-3 flex flex-wrap items-center justify-between gap-3',
            !isOnline
              ? 'bg-red-50 border-red-200 text-red-700'
              : 'bg-white border-slate-200 text-slate-900'
          )}
        >
          <div className="flex items-center gap-2.5 text-sm font-medium">
            {!isOnline ? (
              <WifiOff className="h-4 w-4 text-red-600 shrink-0" />
            ) : (
              <RefreshCw
                className={cn('h-4 w-4 text-[#0F766E] shrink-0', isSyncing && 'animate-spin')}
              />
            )}
            <span className="tabular-nums">
              {!isOnline
                ? pendingCount > 0
                  ? `Offline · ${pendingCount} saved locally (auto-syncs when online)`
                  : 'Offline · Tap Band, Redeem, Add-Ons, Point Cuts & POS keep working'
                : `${pendingCount} offline ${pendingCount === 1 ? 'action' : 'actions'} ready to sync`}
            </span>
          </div>
          {isOnline && pendingCount > 0 && (
            <button
              type="button"
              onClick={() => syncNow()}
              disabled={isSyncing}
              className="min-h-[38px] px-4 py-1.5 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
            >
              {isSyncing ? 'Syncing...' : 'Sync Now'}
            </button>
          )}
        </div>
      )}

      {globalNotice && (
        <div className="rounded-2xl border border-emerald-200 bg-emerald-50 text-emerald-950 px-4 py-3 flex items-center justify-between gap-3 text-sm font-medium">
          <span>{globalNotice}</span>
          <button
            type="button"
            onClick={() => setGlobalNotice(null)}
            aria-label="Dismiss notice"
            className="p-1.5 rounded-lg hover:bg-black/5 cursor-pointer shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}
    </>
  );

  // Shared Stage 6 Modals (Picker + Settlement/Return)
  const sharedCheckoutModals = (
    <>
      <QuickCheckOutPickerModal
        isOpen={showCheckoutPicker}
        onClose={() => setShowCheckoutPicker(false)}
        activeBands={projectedActiveBands}
        currency={currency}
        onSelectBand={(band, scanVerified = false) => {
          setShowCheckoutPicker(false);
          setCheckoutModalScanVerified(Boolean(scanVerified));
          setCheckoutModalBand(band);
        }}
      />
      <BandReturnCleanModal
        isOpen={Boolean(checkoutModalBand)}
        onClose={() => {
          setCheckoutModalBand(null);
          setCheckoutModalScanVerified(false);
        }}
        wristband={checkoutModalBand}
        initialScanVerified={checkoutModalScanVerified}
        station="Front Office / Check-Out"
        onCompleted={() => {
          setSelectedBandId('');
          setCheckoutModalScanVerified(false);
          setGlobalNotice(
            'Check-Out completed: band deactivated and routed to Band Stock (Stage 7) for sanitization & reset.'
          );
        }}
      />
    </>
  );

  // =========================================================================
  // 1. STATION / COUNTER HOME (REDEEM · RESTAURANT POS · PURCHASE · TOP-UP)
  // =========================================================================
  if (
    effectiveRole === 'counter' ||
    effectiveRole === 'fnb_staff' ||
    effectiveRole === 'boat_staff' ||
    effectiveRole === 'watersport_staff' ||
    effectiveRole === 'tour_staff'
  ) {
    const isRedeemOnlyDivision =
      effectiveRole === 'boat_staff' ||
      effectiveRole === 'watersport_staff' ||
      effectiveRole === 'tour_staff';
    const canUseHomeAddons = !isRedeemOnlyDivision;
    const canUseHomeTopUp = effectiveRole === 'counter';
    const bandCoins = activeFieldBand ? getBandCoinBalance(activeFieldBand) : 0;
    const bandIdr = bandCoins * NFC_COIN_VALUE_IDR;
    const bandEntitlements = Array.isArray(activeFieldBand?.entitlements)
      ? activeFieldBand.entitlements
      : [];
    const remainingActivitiesCount = bandEntitlements.filter(
      (e: any) => !(e.active === false || e.status === 'inactive' || e.status === 'redeemed')
    ).length;

    const isAddOnsFocus = canUseHomeAddons && fieldSection === 'addons';
    const activeInsideCount = projectedActiveBands.length;

    return (
      <div className="max-w-5xl mx-auto space-y-5">
        {sharedBanners}

        {/* Clean Summary Header & 3 Metrics */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
          <KpiCard
            label="Active Bands Inside"
            value={`${activeInsideCount}`}
            subtext={`${ops.todayGuests} guests scheduled today`}
            tone="good"
          />
          <KpiCard
            label="Redeemed Today"
            value={`${ops.todayRedeemedBands}`}
            subtext="Verified at field stations"
            tone="accent"
          />
          <KpiCard
            label="Points Cut Today"
            value={`${loyaltyStats.pointsRedeemed.toLocaleString()} pts`}
            subtext={`${loyaltyStats.redemptionCount} redemptions`}
          />
        </div>

        {fieldNotice && (
          <div
            className={cn(
              'rounded-xl border px-5 py-3.5 flex items-center justify-between gap-3 text-sm font-bold',
              fieldNotice.type === 'success' && 'bg-emerald-50 border-emerald-200 text-emerald-950',
              fieldNotice.type === 'warning' && 'bg-red-50 border-red-200 text-red-700',
              fieldNotice.type === 'error' && 'bg-red-50 border-red-200 text-red-700'
            )}
          >
            <span>{fieldNotice.text}</span>
            <button
              type="button"
              onClick={() => setFieldNotice(null)}
              aria-label="Close message"
              className="p-1.5 rounded-lg hover:bg-black/5 cursor-pointer shrink-0"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {!activeFieldBand ? (
          <div className="bg-white border border-slate-200 rounded-xl p-6 sm:p-8 space-y-5">
            <div className="text-center space-y-1">
              <h1 className="text-lg sm:text-xl font-bold text-slate-950 tracking-tight">
                {isAddOnsFocus ? 'On-Site Add-Ons & Top-Up' : 'Redeem & Field Service'}
              </h1>
              <p className="text-sm font-medium text-slate-500">
                {isAddOnsFocus
                  ? 'Tap a guest wristband or pick an active band below to add gear, extras, or top-up points.'
                  : 'Tap a guest wristband or pick an active band below to redeem activities, top-up points, or add extras.'}
              </p>
            </div>

            {/* Hero Tap Band + Scan QR Controls */}
            <div className="max-w-xl mx-auto flex flex-col sm:flex-row gap-3">
              <button
                type="button"
                onClick={handleStartWebNfcScan}
                className={cn(
                  'flex-1 rounded-xl p-6 border-2 transition-colors cursor-pointer flex flex-col items-center justify-center gap-2.5 focus-visible:outline-2 focus-visible:outline-[#0F766E]',
                  isScanningWebNfc
                    ? 'bg-[#F0FDFA] border-[#0F766E] text-[#0F766E]'
                    : 'bg-[#0F766E] border-[#0F766E] text-white hover:bg-[#115E59]'
                )}
              >
                <div
                  className={cn(
                    'h-12 w-12 rounded-xl flex items-center justify-center',
                    isScanningWebNfc ? 'bg-[#0F766E] text-white' : 'bg-white/15 text-white'
                  )}
                >
                  <ScanLine className="h-6 w-6" />
                </div>
                <div className="text-lg sm:text-xl font-bold tracking-tight">
                  {isScanningWebNfc ? 'Hold Wristband Near Phone...' : 'Tap Band Here'}
                </div>
                <p
                  className={cn(
                    'text-sm font-medium',
                    isScanningWebNfc ? 'text-[#115E59]' : 'text-white/90'
                  )}
                >
                  {capabilities.supportsWebNfc
                    ? 'Tap this button, then touch the guest NFC wristband'
                    : 'Tap band on USB reader or scan QR pass'}
                </p>
              </button>

              <button
                type="button"
                onClick={openFieldCameraQrScanner}
                className="sm:w-44 rounded-xl p-5 border-2 border-slate-200 bg-white hover:border-slate-950 text-slate-950 transition-colors cursor-pointer flex flex-col items-center justify-center gap-2 shrink-0"
              >
                <div className="h-11 w-11 rounded-xl bg-slate-100 text-slate-900 flex items-center justify-center">
                  <Camera className="h-5 w-5" />
                </div>
                <div className="text-sm font-bold tracking-tight">Scan QR Pass</div>
                <p className="text-xs font-medium text-slate-500 text-center">
                  Verify band via camera
                </p>
              </button>
            </div>

            {/* Band Search with Active Bands Dropdown directly below Tap Band Here */}
            <div className="max-w-xl mx-auto space-y-2 relative">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const times = inputBurstTimesRef.current;
                  let isHardwareBurst = false;
                  if (times.length >= 4) {
                    const gaps: number[] = [];
                    for (let i = 1; i < times.length; i++) gaps.push(times[i] - times[i - 1]);
                    const avgGap = gaps.reduce((s, g) => s + g, 0) / gaps.length;
                    const maxGap = Math.max(...gaps);
                    if (avgGap <= 45 && maxGap <= 120) {
                      isHardwareBurst = true;
                    }
                  }
                  inputBurstTimesRef.current = [];
                  resolveAndSelectBand(fieldScanQuery, isHardwareBurst ? 'usb_hid' : 'manual');
                }}
                className="flex items-center gap-2"
              >
                <div className="relative flex-1">
                  <Search className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    ref={fieldScanInputRef}
                    type="text"
                    value={fieldScanQuery}
                    onFocus={() => setFieldDropdownOpen(true)}
                    onKeyDown={(e) => {
                      if (e.key.length === 1) {
                        inputBurstTimesRef.current.push(Date.now());
                      } else if (e.key === 'Backspace' || e.key === 'Delete') {
                        inputBurstTimesRef.current = [];
                      }
                    }}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (!val) inputBurstTimesRef.current = [];
                      setFieldScanQuery(val);
                      setFieldDropdownOpen(true);
                    }}
                    placeholder={`Search active band for add-ons / top-up (${projectedActiveBands.length} active)...`}
                    className="w-full min-h-[48px] pl-10 pr-10 py-2 rounded-lg bg-white border border-slate-300 text-sm font-semibold text-slate-950 focus:border-slate-950 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setFieldDropdownOpen((v) => !v)}
                    aria-label="Toggle active bands list"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 h-8 w-8 rounded-md hover:bg-slate-100 flex items-center justify-center text-slate-600 cursor-pointer"
                  >
                    <ChevronDown
                      className={cn(
                        'h-4 w-4 transition-transform',
                        fieldDropdownOpen && 'rotate-180'
                      )}
                    />
                  </button>
                </div>
                <button
                  type="submit"
                  className="min-h-[48px] px-5 rounded-lg bg-slate-950 hover:bg-slate-800 text-white text-sm font-bold cursor-pointer shrink-0"
                >
                  Open
                </button>
              </form>

              {/* Active Bands Dropdown List */}
              {fieldDropdownOpen && (
                <div className="bg-white border border-slate-200 rounded-xl shadow-lg overflow-hidden">
                  <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-xs font-bold uppercase tracking-wider text-slate-600 tabular-nums">
                    <span>
                      Active Bands ({filteredActiveBandsForDropdown.length} of {projectedActiveBands.length})
                    </span>
                    <button
                      type="button"
                      onClick={() => setFieldDropdownOpen(false)}
                      className="text-slate-500 hover:text-slate-950 cursor-pointer"
                    >
                      Close
                    </button>
                  </div>

                  {filteredActiveBandsForDropdown.length === 0 ? (
                    <div className="py-8 px-4 text-center text-sm font-medium text-slate-500">
                      {projectedActiveBands.length === 0
                        ? 'No active wristbands paired yet.'
                        : 'No active band matches your search.'}
                    </div>
                  ) : (
                    <div className="max-h-72 overflow-y-auto divide-y divide-slate-200">
                      {filteredActiveBandsForDropdown.map((band) => {
                        const coins = getBandCoinBalance(band);
                        const bandCode = String((band as any).bandCode || band.uid || '').trim();
                        return (
                          <button
                            key={band.id}
                            type="button"
                            onClick={() => selectFieldBand(band)}
                            className="w-full px-4 py-3 text-left hover:bg-[#F0FDFA] transition-colors cursor-pointer flex items-center justify-between gap-3"
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="text-sm font-bold text-slate-950 truncate">
                                  {band.guestName || 'Guest'}
                                </span>
                                <span className="text-xs font-mono font-bold text-[#0F766E] shrink-0">
                                  {bandCode}
                                </span>
                              </div>
                              <div className="text-xs font-medium text-slate-500 truncate mt-0.5">
                                {band.tourTitle || 'Active Wristband'}
                                {band.slotLabel ? ` · ${band.slotLabel}` : ''}
                              </div>
                            </div>
                            <div className="text-right shrink-0 tabular-nums">
                              <div className="text-sm font-bold text-slate-950">
                                {coins.toLocaleString()} pts
                              </div>
                              <div className="text-[11px] font-bold text-emerald-700">
                                Active
                              </div>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              <div className="pt-2 flex items-center justify-between text-xs font-semibold text-slate-500">
                <span>Need to search by booking?</span>
                <button
                  type="button"
                  onClick={() => onNavigate('bookings')}
                  className="text-[#0F766E] font-bold hover:underline cursor-pointer inline-flex items-center gap-1"
                >
                  <span>Open Booking List</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            {/* Selected Guest Band Header */}
            <div className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="text-xs font-bold uppercase tracking-wider text-slate-500 tabular-nums">
                    <span className="font-mono text-slate-900">
                      {(activeFieldBand as any).bandCode || activeFieldBand.uid}
                    </span>
                    {activeFieldBand.slotLabel && (
                      <>
                        <span aria-hidden="true"> · </span>
                        <span>{activeFieldBand.slotLabel}</span>
                      </>
                    )}
                  </div>
                  <h1 className="text-xl sm:text-2xl font-bold text-slate-950 tracking-tight truncate mt-0.5">
                    {activeFieldBand.guestName || 'Guest'}
                  </h1>
                  <p className="text-sm font-medium text-slate-600 truncate mt-0.5">
                    {activeFieldBand.tourTitle || 'Cashless Wristband Guest'}
                  </p>
                </div>

                <div className="sm:text-right shrink-0">
                  <div className="text-xs font-bold uppercase tracking-wider text-slate-500">
                    Point Balance
                  </div>
                  <div className="text-2xl font-bold text-[#0F766E] tracking-tight tabular-nums leading-tight mt-0.5">
                    {bandCoins.toLocaleString()} pts
                  </div>
                  <div className="text-sm font-semibold text-slate-500 tabular-nums mt-0.5">
                    {formatAccountingPrice(bandIdr, currency)}
                  </div>
                </div>
              </div>

              {siblingBandsForActive.length > 1 && (
                <div className="pt-3 border-t border-slate-200 flex flex-wrap items-center gap-2">
                  <span className="text-xs font-bold uppercase tracking-wider text-slate-500 mr-1">
                    Group Bands:
                  </span>
                  {siblingBandsForActive.map((sib) => {
                    const sibScanned = !mustScanToRedeem || scannedProof?.bandId === sib.id;
                    return (
                      <button
                        key={sib.id}
                        type="button"
                        onClick={() => setSelectedBandId(sib.id)}
                        className={cn(
                          'min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer tabular-nums border inline-flex items-center gap-1.5',
                          sib.id === activeFieldBand.id
                            ? 'bg-slate-950 border-slate-950 text-white'
                            : 'bg-white border-slate-200 text-slate-800 hover:bg-slate-50'
                        )}
                      >
                        {!sibScanned && <Lock className="h-3 w-3 opacity-70" />}
                        <span>
                          {sib.slotLabel || (sib as any).bandCode || 'Band'} · {getBandCoinBalance(sib)} pts
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              {mustScanToRedeem && !isCurrentBandScanned && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-start gap-2.5 min-w-0">
                    <Lock className="h-4 w-4 text-red-600 shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-red-700">
                        Scan Physical Band Required to Redeem
                      </p>
                      <p className="text-xs text-red-600 mt-0.5">
                        You can top up points or add extras, but redeeming passes or cutting points requires tapping the physical wristband.
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={handleStartWebNfcScan}
                      className="min-h-[36px] px-3.5 py-1.5 rounded-lg bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-bold cursor-pointer inline-flex items-center gap-1.5"
                    >
                      <ScanLine className="h-3.5 w-3.5" />
                      <span>{isScanningWebNfc ? 'Hold Band...' : 'Tap NFC Band'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={openFieldCameraQrScanner}
                      className="min-h-[36px] px-3.5 py-1.5 rounded-lg bg-white border border-red-200 hover:bg-red-100 text-red-700 text-xs font-bold cursor-pointer inline-flex items-center gap-1.5"
                    >
                      <Camera className="h-3.5 w-3.5" />
                      <span>Scan QR</span>
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Clean Field Action Switcher scoped to role permissions */}
            <div
              className={cn(
                'grid gap-3',
                isRedeemOnlyDivision
                  ? 'grid-cols-1'
                  : canUseHomeTopUp
                  ? 'grid-cols-2 lg:grid-cols-4'
                  : 'grid-cols-1 sm:grid-cols-3'
              )}
            >
              <button
                type="button"
                onClick={() => setFieldMode('redeem')}
                className={cn(
                  'min-h-[78px] p-4 rounded-xl border text-left transition-colors cursor-pointer flex flex-col justify-between gap-2',
                  fieldMode === 'redeem'
                    ? 'bg-[#0F766E] border-[#0F766E] text-white'
                    : 'bg-white border-slate-200 text-slate-950 hover:border-slate-400'
                )}
              >
                <Ticket className="h-5 w-5 shrink-0" />
                <div>
                  <div className="text-sm font-bold">
                    {effectiveRole === 'counter' ? 'Band Status & Redeem' : 'Redeem Band'}
                  </div>
                  <div
                    className={cn(
                      'text-xs font-medium mt-0.5',
                      fieldMode === 'redeem' ? 'text-white/85' : 'text-slate-500'
                    )}
                  >
                    {remainingActivitiesCount} checkpoints ready
                  </div>
                </div>
              </button>

              {canUseHomeAddons && (
                <button
                  type="button"
                  onClick={() => setFieldMode('addons')}
                  className={cn(
                    'min-h-[78px] p-4 rounded-xl border text-left transition-colors cursor-pointer flex flex-col justify-between gap-2',
                    fieldMode === 'addons'
                      ? 'bg-[#0F766E] border-[#0F766E] text-white'
                      : 'bg-white border-slate-200 text-slate-950 hover:border-slate-400'
                  )}
                >
                  <Sparkles className="h-5 w-5 shrink-0" />
                  <div>
                    <div className="text-sm font-bold">
                      {effectiveRole === 'fnb_staff' ? 'Restaurant Order / POS' : 'Add Ons & Purchase'}
                    </div>
                    <div
                      className={cn(
                        'text-xs font-medium mt-0.5',
                        fieldMode === 'addons' ? 'text-white/85' : 'text-slate-500'
                      )}
                    >
                      {effectiveRole === 'fnb_staff' ? 'F&B menu & points order' : 'Spot catalog & extras'}
                    </div>
                  </div>
                </button>
              )}

              {canUseHomeTopUp && (
                <button
                  type="button"
                  onClick={() => setFieldMode('topup')}
                  className={cn(
                    'min-h-[78px] p-4 rounded-xl border text-left transition-colors cursor-pointer flex flex-col justify-between gap-2',
                    fieldMode === 'topup'
                      ? 'bg-[#0F766E] border-[#0F766E] text-white'
                      : 'bg-white border-slate-200 text-slate-950 hover:border-slate-400'
                  )}
                >
                  <Coins className="h-5 w-5 shrink-0" />
                  <div>
                    <div className="text-sm font-bold">Top-Up Points</div>
                    <div
                      className={cn(
                        'text-xs font-medium mt-0.5',
                        fieldMode === 'topup' ? 'text-white/85' : 'text-slate-500'
                      )}
                    >
                      +50 · +100 · +250
                    </div>
                  </div>
                </button>
              )}

              {canUseHomeAddons && (
                <button
                  type="button"
                  onClick={() => setFieldMode('cut_points')}
                  className={cn(
                    'min-h-[78px] p-4 rounded-xl border text-left transition-colors cursor-pointer flex flex-col justify-between gap-2',
                    fieldMode === 'cut_points'
                      ? 'bg-[#0F766E] border-[#0F766E] text-white'
                      : 'bg-white border-slate-200 text-slate-950 hover:border-slate-400'
                  )}
                >
                  <Gift className="h-5 w-5 shrink-0" />
                  <div>
                    <div className="text-sm font-bold">Cut Points</div>
                    <div
                      className={cn(
                        'text-xs font-medium mt-0.5',
                        fieldMode === 'cut_points' ? 'text-white/85' : 'text-slate-500'
                      )}
                    >
                      Deduct reward points
                    </div>
                  </div>
                </button>
              )}
            </div>

            {fieldMode === 'redeem' || isRedeemOnlyDivision ? (
              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-200 bg-slate-50 flex items-center justify-between gap-3">
                  <h2 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                    Redeemable Activities &amp; Checkpoints
                  </h2>
                  {bandEntitlements.length > 0 && (
                    <span className="text-xs font-bold text-slate-500 tabular-nums">
                      {bandEntitlements.length - remainingActivitiesCount} / {bandEntitlements.length} Completed
                    </span>
                  )}
                </div>

                {bandEntitlements.length > 0 && remainingActivitiesCount === 0 && (
                  <div className="m-4 rounded-xl border border-[#99F6E4] bg-[#F0FDFA] p-4 flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-sm font-bold text-slate-950 flex items-center gap-2">
                        <CheckCircle2 className="h-4 w-4 text-[#0F766E] shrink-0" />
                        <span>All Activities Completed · Collect &amp; Return Band</span>
                      </div>
                      <p className="text-xs font-medium text-[#115E59] mt-0.5 tabular-nums">
                        Collect physical wristband from {activeFieldBand.guestName || 'Guest'}, refund{' '}
                        {bandCoins.toLocaleString()} coins ({formatAccountingPrice(bandIdr, currency)}), and clear strap.
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => setCheckoutModalBand(activeFieldBand)}
                        className="min-h-[40px] px-4 py-2 rounded-lg bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-bold cursor-pointer inline-flex items-center gap-1.5 transition-colors"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        <span>Collect &amp; Return Band</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedBandId('');
                          setScannedProof(null);
                          setFieldNotice(null);
                        }}
                        className="min-h-[40px] px-3.5 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold cursor-pointer"
                      >
                        Next Guest
                      </button>
                    </div>
                  </div>
                )}

                {bandEntitlements.length === 0 ? (
                  <p className="text-sm font-medium text-slate-500 py-8 px-5 text-center">
                    No booked activities attached yet — switch to Add Ons to attach extra services on location.
                  </p>
                ) : (
                  <div className="divide-y divide-slate-200">
                    {[...bandEntitlements]
                      .sort((a: any, b: any) => Number(a.sequence ?? 999) - Number(b.sequence ?? 999))
                      .map((ent: any, idx: number) => {
                        const entId = ent.id || `ent_${idx}`;
                        const entTitle = ent.name || ent.title || 'Booked Activity';
                        const isRedeemed =
                          ent.active === false ||
                          ent.status === 'inactive' ||
                          ent.status === 'redeemed';
                        const isBusy = fieldBusy === `redeem:${entId}`;
                        const seqNum = ent.sequence || idx + 1;

                        return (
                          <div
                            key={entId}
                            className="px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                          >
                            <div className="flex items-center gap-3 min-w-0">
                              <span
                                className={cn(
                                  'h-7 w-7 rounded-lg text-xs font-bold flex items-center justify-center shrink-0 border tabular-nums',
                                  isRedeemed
                                    ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                                    : 'bg-[#F0FDFA] border-[#99F6E4] text-[#0F766E]'
                                )}
                              >
                                {isRedeemed ? <Check className="h-4 w-4" /> : seqNum}
                              </span>
                              <div className="min-w-0">
                                <div className="text-[15px] font-bold text-slate-950 truncate">{entTitle}</div>
                                <div className="text-xs font-medium text-slate-500 mt-0.5">
                                  {ent.checkpointCategory || ent.category || 'Activity'} ·{' '}
                                  {isRedeemed ? 'Completed' : 'Ready to redeem'}
                                </div>
                              </div>
                            </div>
                            {isRedeemed ? (
                              <div className="inline-flex items-center gap-1.5 text-sm font-bold text-emerald-700 shrink-0">
                                <CheckCircle2 className="h-5 w-5" />
                                <span>Done</span>
                              </div>
                            ) : (
                              <button
                                type="button"
                                disabled={Boolean(fieldBusy) || !isCurrentBandScanned}
                                onClick={() => handleFieldQuickRedeem(entId, entTitle)}
                                className={cn(
                                  'min-h-[42px] px-5 py-2 rounded-lg text-sm font-bold transition-colors shrink-0 inline-flex items-center justify-center gap-2',
                                  isCurrentBandScanned
                                    ? 'bg-[#0F766E] hover:bg-[#115E59] text-white cursor-pointer disabled:opacity-50'
                                    : 'bg-slate-100 text-slate-400 cursor-not-allowed'
                                )}
                              >
                                {isCurrentBandScanned ? (
                                  <Check className="h-4 w-4" />
                                ) : (
                                  <Lock className="h-4 w-4" />
                                )}
                                <span>
                                  {isBusy
                                    ? 'Saving...'
                                    : isCurrentBandScanned
                                    ? 'Tap to Redeem'
                                    : 'Scan Band to Redeem'}
                                </span>
                              </button>
                            )}
                          </div>
                        );
                      })}
                  </div>
                )}
              </div>
            ) : fieldMode === 'addons' ? (
              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-base font-bold text-slate-950">
                      Book Extra &amp; On-Location Add-Ons
                    </h2>
                    <p className="text-xs font-medium text-slate-500 mt-0.5">
                      Pick from live catalog or add custom extra onto {activeFieldBand.guestName}&apos;s wristband
                    </p>
                  </div>
                  <div className="inline-flex bg-slate-100 p-0.5 rounded-lg border border-slate-200">
                    {(
                      [
                        { id: 'coins', label: 'Band Coins' },
                        { id: 'cash_spot', label: 'Cash / QRIS Spot' },
                        { id: 'record', label: 'Record Only' },
                      ] as const
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setAddOnPaymentMode(m.id)}
                        className={cn(
                          'min-h-[34px] px-3 py-1 rounded-md text-xs font-bold transition-colors cursor-pointer whitespace-nowrap',
                          addOnPaymentMode === m.id
                            ? 'bg-slate-950 text-white'
                            : 'text-slate-600 hover:text-slate-950'
                        )}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Live Catalog Product Picker */}
                {liveCatalogProducts.length > 0 && (
                  <div className="space-y-2.5">
                    <div className="relative">
                      <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        value={catalogAddOnSearch}
                        onChange={(e) => setCatalogAddOnSearch(e.target.value)}
                        placeholder={`Search live products (${liveCatalogProducts.length} available)...`}
                        className="w-full min-h-[40px] pl-9 pr-3 py-1.5 rounded-lg bg-slate-50 border border-slate-200 text-xs font-medium text-slate-950 focus:bg-white focus:border-[#0F766E] focus:outline-none"
                      />
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                      {liveCatalogProducts
                        .filter((p) => {
                          const q = catalogAddOnSearch.trim().toLowerCase();
                          if (!q) return true;
                          return (
                            p.name.toLowerCase().includes(q) ||
                            p.category.toLowerCase().includes(q)
                          );
                        })
                        .slice(0, 6)
                        .map((item) => {
                          const isBusy = fieldBusy === `addon:${item.name}`;
                          const cpCount = (item.redeemableItems || []).filter(
                            (ri) => ri.redeemable !== false
                          ).length;
                          return (
                            <button
                              key={item.id}
                              type="button"
                              disabled={Boolean(fieldBusy)}
                              onClick={() =>
                                handleFieldAddOn(
                                  item.name,
                                  item.pointsCost,
                                  item.category === 'Activity' || item.category === 'Tour'
                                    ? 'Extra'
                                    : 'Add-On',
                                  item
                                )
                              }
                              className="min-h-[72px] p-3 rounded-lg border border-slate-200 hover:border-[#0F766E] bg-white hover:bg-[#F0FDFA] text-left transition-colors cursor-pointer disabled:opacity-50"
                            >
                              <div className="flex items-start justify-between gap-2">
                                <span className="text-xs font-bold text-slate-950 leading-snug line-clamp-2">
                                  {isBusy ? 'Adding...' : `+ ${item.name}`}
                                </span>
                                <span className="text-[11px] font-bold text-[#0F766E] shrink-0 tabular-nums">
                                  {addOnPaymentMode === 'record' ? item.category : `${item.pointsCost} pts`}
                                </span>
                              </div>
                              <div className="text-[11px] font-medium text-slate-500 mt-1 tabular-nums">
                                {item.category}
                                {cpCount > 0 ? ` · ${cpCount} redeem steps` : ''}
                              </div>
                            </button>
                          );
                        })}
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {QUICK_FIELD_ADDONS.map((addon) => {
                    const isBusy = fieldBusy === `addon:${addon.name}`;
                    return (
                      <button
                        key={addon.id}
                        type="button"
                        disabled={Boolean(fieldBusy)}
                        onClick={() =>
                          handleFieldAddOn(addon.name, addon.pointsCost, addon.category)
                        }
                        className="min-h-[68px] p-3.5 rounded-lg border border-slate-200 hover:border-[#0F766E] bg-white hover:bg-[#F0FDFA] text-left transition-colors cursor-pointer disabled:opacity-50"
                      >
                        <div className="text-xs font-bold text-slate-950 leading-snug">
                          {isBusy ? 'Adding...' : `+ ${addon.name}`}
                        </div>
                        <div className="text-xs font-semibold text-slate-500 tabular-nums mt-1">
                          {addOnPayWithCoins
                            ? `-${addon.pointsCost} pts`
                            : addOnPaymentMode === 'cash_spot'
                            ? `${formatAccountingPrice(addon.pointsCost * NFC_COIN_VALUE_IDR, currency)} Spot`
                            : 'Add to Band'}
                        </div>
                      </button>
                    );
                  })}
                </div>

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    handleFieldAddOn(customAddOnName, Number(customAddOnPoints || 0), 'Add-On');
                  }}
                  className="flex flex-wrap items-center gap-2 pt-1"
                >
                  <input
                    type="text"
                    value={customAddOnName}
                    onChange={(e) => setCustomAddOnName(e.target.value)}
                    placeholder="Custom add-on (e.g. Banana Boat, Fin Rental)..."
                    className="flex-1 min-w-[180px] min-h-[42px] px-3.5 py-2 rounded-lg bg-white border border-slate-200 text-xs font-medium text-slate-950 focus:border-slate-950 focus:outline-none"
                  />
                  {addOnPaymentMode !== 'record' && (
                    <input
                      type="number"
                      min={0}
                      value={customAddOnPoints}
                      onChange={(e) => setCustomAddOnPoints(e.target.value)}
                      placeholder="Points"
                      className="w-24 min-h-[42px] px-3 py-2 rounded-lg bg-white border border-slate-200 text-xs font-bold tabular-nums text-slate-950 focus:border-slate-950 focus:outline-none"
                    />
                  )}
                  <button
                    type="submit"
                    disabled={Boolean(fieldBusy) || !customAddOnName.trim()}
                    className="min-h-[42px] px-4 rounded-lg bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-bold cursor-pointer disabled:opacity-45 shrink-0 inline-flex items-center gap-1.5"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>Add to Band</span>
                  </button>
                </form>
              </div>
            ) : fieldMode === 'cut_points' ? (
              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <div>
                  <h2 className="text-base font-bold text-slate-950">
                    Cut Points / Claim Reward
                  </h2>
                  <p className="text-xs font-semibold text-slate-500 mt-0.5 tabular-nums">
                    Available on band: {bandCoins.toLocaleString()} pts ({formatAccountingPrice(bandIdr, currency)})
                  </p>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  {QUICK_POINT_CUT_PRESETS.map((preset) => {
                    const isBusy = fieldBusy === `cut:${preset.points}`;
                    const canAfford = bandCoins >= preset.points;
                    return (
                      <button
                        key={preset.points}
                        type="button"
                        disabled={Boolean(fieldBusy) || !canAfford || !isCurrentBandScanned}
                        onClick={() => handleFieldCutPoints(preset.points, preset.label)}
                        className="min-h-[78px] p-4 rounded-lg border border-slate-200 hover:border-[#0F766E] bg-white hover:bg-[#F0FDFA] transition-colors cursor-pointer text-center disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        <div className="text-xl font-bold text-[#0F766E] tabular-nums">
                          {isBusy ? '...' : `-${preset.points} pts`}
                        </div>
                        <div className="text-xs font-semibold text-slate-600 mt-0.5">{preset.label}</div>
                      </button>
                    );
                  })}
                </div>

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    handleFieldCutPoints(
                      Number(customCutPoints || 0),
                      customCutReason || 'Reward / Service Redeem'
                    );
                  }}
                  className="flex flex-wrap items-center gap-2 pt-1"
                >
                  <input
                    type="number"
                    min={1}
                    max={bandCoins}
                    value={customCutPoints}
                    onChange={(e) => setCustomCutPoints(e.target.value)}
                    disabled={!isCurrentBandScanned}
                    placeholder="Points to cut"
                    className="w-36 min-h-[44px] px-3.5 py-2 rounded-lg bg-white border border-slate-200 text-sm font-bold tabular-nums text-slate-950 focus:border-slate-950 focus:outline-none disabled:opacity-50"
                  />
                  <input
                    type="text"
                    value={customCutReason}
                    onChange={(e) => setCustomCutReason(e.target.value)}
                    disabled={!isCurrentBandScanned}
                    placeholder="Reward / voucher / bonus service name..."
                    className="flex-1 min-w-[180px] min-h-[44px] px-3.5 py-2 rounded-lg bg-white border border-slate-200 text-sm font-medium text-slate-950 focus:border-slate-950 focus:outline-none disabled:opacity-50"
                  />
                  <button
                    type="submit"
                    disabled={
                      Boolean(fieldBusy) ||
                      Number(customCutPoints || 0) <= 0 ||
                      !isCurrentBandScanned
                    }
                    className="min-h-[44px] px-5 rounded-lg bg-[#0F766E] hover:bg-[#115E59] text-white text-sm font-bold cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed shrink-0"
                  >
                    {isCurrentBandScanned ? 'Cut Points' : 'Scan Band First'}
                  </button>
                </form>
              </div>
            ) : (
              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base font-bold text-slate-950">Top-Up Guest Band Points</h2>
                    <p className="text-xs font-semibold text-slate-500 mt-0.5">1 Point = Rp 1,000</p>
                  </div>
                  <div className="inline-flex bg-slate-100 p-0.5 rounded-lg border border-slate-200">
                    {(['Cash', 'Card / EDC', 'QRIS'] as const).map((method) => (
                      <button
                        key={method}
                        type="button"
                        onClick={() => setFieldTopUpMethod(method)}
                        className={cn(
                          'min-h-[36px] px-3.5 py-1.5 rounded-md text-xs font-bold transition-colors cursor-pointer',
                          fieldTopUpMethod === method
                            ? 'bg-slate-950 text-white'
                            : 'text-slate-600 hover:text-slate-950'
                        )}
                      >
                        {method}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  {QUICK_COIN_PRESETS.map((coins) => {
                    const isBusy = fieldBusy === `topup:${coins}`;
                    return (
                      <button
                        key={coins}
                        type="button"
                        disabled={Boolean(fieldBusy)}
                        onClick={() => handleFieldQuickTopUp(coins)}
                        className="min-h-[78px] p-4 rounded-lg border border-slate-200 hover:border-[#0F766E] bg-white hover:bg-[#F0FDFA] transition-colors cursor-pointer text-center disabled:opacity-50"
                      >
                        <div className="text-xl font-bold text-slate-950 tabular-nums">
                          {isBusy ? '...' : `+${coins}`}
                        </div>
                        <div className="text-xs font-semibold text-slate-500 tabular-nums mt-0.5">
                          {formatAccountingPrice(coins * NFC_COIN_VALUE_IDR, currency)}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <button
              type="button"
              onClick={() => {
                setSelectedBandId('');
                setScannedProof(null);
                setFieldNotice(null);
              }}
              className="w-full min-h-[48px] rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-950 text-sm font-bold transition-colors cursor-pointer inline-flex items-center justify-center gap-2"
            >
              <RotateCcw className="h-4 w-4" />
              <span>Scan Next Guest Band</span>
            </button>
          </div>
        )}
        {showFieldQrModal && (
          <div
            className="fixed inset-0 z-[220] bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
            onClick={closeFieldCameraQrScanner}
          >
            <div
              className="bg-white rounded-2xl border border-slate-200 max-w-md w-full overflow-hidden shadow-xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
                <h3 className="text-sm font-bold text-slate-900">Scan Wristband QR Pass</h3>
                <button
                  type="button"
                  onClick={closeFieldCameraQrScanner}
                  aria-label="Close QR scanner"
                  className="h-8 w-8 rounded-lg bg-slate-100 text-slate-500 hover:text-slate-900 flex items-center justify-center cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="p-4 space-y-3">
                <div className="aspect-square w-full bg-slate-900 rounded-xl overflow-hidden relative">
                  <video
                    ref={fieldVideoRef}
                    playsInline
                    muted
                    className="w-full h-full object-cover"
                  />
                  <div className="absolute inset-8 border-2 border-[#0F766E]/80 rounded-xl pointer-events-none" />
                </div>
                {fieldQrError && (
                  <p className="text-xs text-slate-600 bg-slate-100 rounded-lg p-3">
                    {fieldQrError}
                  </p>
                )}
              </div>
            </div>
          </div>
        )}
        {sharedCheckoutModals}
      </div>
    );
  }

  // =========================================================================
  // 1B. LEGACY BAND ADMIN FALLBACK (now handled by Reservation)
  // =========================================================================
  if ((effectiveRole as string) === 'band_admin') {
    const q = bandAdminQuery.trim().toLowerCase();
    const filteredCleaning = pendingSanitationBands.filter((b) => {
      if (!q) return true;
      return (
        b.bandId.toLowerCase().includes(q) ||
        b.chipUid.toLowerCase().includes(q) ||
        (b.lastGuestName || '').toLowerCase().includes(q) ||
        (b.label || '').toLowerCase().includes(q)
      );
    });
    const filteredActiveOut = projectedActiveBands.filter((b) => {
      if (!q) return true;
      return (
        String((b as any).bandCode || '').toLowerCase().includes(q) ||
        String(b.uid || '').toLowerCase().includes(q) ||
        String(b.guestName || '').toLowerCase().includes(q) ||
        String(b.tourTitle || '').toLowerCase().includes(q)
      );
    });

    const handleBandAdminMarkClean = async (band: RegisteredBandItem) => {
      setBandAdminBusyId(band.id);
      try {
        const nowIso = new Date().toISOString();
        await updateRegisteredBandItem(band.id, {
          condition: 'active',
          retired: false,
          conditionUpdatedAt: nowIso,
          sanitizedAt: nowIso,
          sanitizedBy: staffName,
        });
        logSystemEvent({
          category: 'nfc',
          action: 'Band Sanitized & Reset Ready',
          summary: `Band Admin scanned, cleared & reset ${band.bandId} to Available stock`,
          targetCollection: 'rfid_band_inventory',
          targetId: band.id,
          actorName: staffName,
        });
        playNfcBeep('ok');
        setBandAdminVerifyClearTarget(null);
        setBandAdminScanError(null);
        setBandAdminScanInput('');
        setGlobalNotice(
          `Verified & Cleared: ${band.bandId} wiped, inspected, and marked Ready for Next Guest.`
        );
      } catch (err: any) {
        playNfcBeep('err');
        setGlobalNotice(err?.message || 'Could not reset band.');
      } finally {
        setBandAdminBusyId(null);
      }
    };

    const handleBandAdminScan = (rawInput: string) => {
      const cleaned = rawInput.trim();
      if (!cleaned) return;
      const norm = cleaned.replace(/^#/, '').toUpperCase();

      // If a specific band is awaiting scan verification for Clear & Mark Ready:
      if (bandAdminVerifyClearTarget) {
        const target = bandAdminVerifyClearTarget;
        const matchesTarget =
          norm === target.bandId.toUpperCase() ||
          norm === (target.chipUid || '').toUpperCase() ||
          physicalIdsMatch(cleaned, target.bandId) ||
          (target.chipUid ? physicalIdsMatch(cleaned, target.chipUid) : false);

        if (matchesTarget) {
          handleBandAdminMarkClean(target);
        } else {
          playNfcBeep('err');
          setBandAdminScanError(
            `Wrong band scanned (${norm})! Expected ${target.bandId} (${target.chipColonHex || target.chipUid}) to clear & reset.`
          );
        }
        return;
      }

      // 1. Check if scanned band is in Needs Clear & Reset queue
      const matchedCleaning = pendingSanitationBands.find(
        (b) =>
          norm === b.bandId.toUpperCase() ||
          norm === (b.chipUid || '').toUpperCase() ||
          physicalIdsMatch(cleaned, b.bandId) ||
          (b.chipUid ? physicalIdsMatch(cleaned, b.chipUid) : false)
      );
      if (matchedCleaning) {
        handleBandAdminMarkClean(matchedCleaning);
        return;
      }

      // 2. Check if scanned band is an Active Band Out with a guest
      const matchedActive = projectedActiveBands.find((b) => {
        const code = String((b as any).bandCode || '').replace(/^#/, '').toUpperCase();
        const bBooking = String(b.bandBookingId || '').replace(/^#/, '').toUpperCase();
        return (
          norm === code ||
          norm === bBooking ||
          physicalIdsMatch(cleaned, b.uid) ||
          (b.chipUid ? physicalIdsMatch(cleaned, b.chipUid) : false)
        );
      });
      if (matchedActive) {
        playNfcBeep('ok');
        setBandAdminScanError(null);
        setBandAdminScanInput('');
        setCheckoutModalScanVerified(true);
        setCheckoutModalBand(matchedActive);
        return;
      }

      playNfcBeep('err');
      setBandAdminScanError(
        `Scanned band "${norm}" is not in Needs Clear & Reset or Active Bands Out.`
      );
    };

    const handleBandAdminMarkDamaged = async (band: RegisteredBandItem) => {
      setBandAdminBusyId(band.id);
      try {
        const nowIso = new Date().toISOString();
        await updateRegisteredBandItem(band.id, {
          condition: 'damaged',
          retired: true,
          conditionUpdatedAt: nowIso,
        });
        logSystemEvent({
          category: 'nfc',
          action: 'Band Flagged Damaged',
          summary: `Band Admin flagged ${band.bandId} as Damaged`,
          targetCollection: 'rfid_band_inventory',
          targetId: band.id,
          actorName: staffName,
        });
        playNfcBeep('ok');
        setGlobalNotice(`${band.bandId} flagged as Damaged and pulled from circulation.`);
      } catch (err: any) {
        playNfcBeep('err');
        setGlobalNotice(err?.message || 'Failed to update band condition.');
      } finally {
        setBandAdminBusyId(null);
      }
    };

    return (
      <div className="max-w-6xl mx-auto space-y-5">
        {sharedBanners}

        {/* Clean 4-Metric Band Inventory Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
          <KpiCard
            label="Total Stock"
            value={`${warehouseStats.total}`}
            subtext={`${warehouseStats.damagedOrLost} flagged lost or damaged`}
          />
          <KpiCard
            label="Ready to Issue"
            value={`${Math.max(0, warehouseStats.ready - projectedActiveBands.length)}`}
            subtext="Sanitized & clean for pairing"
            tone="good"
          />
          <KpiCard
            label="Active Bands Out"
            value={`${projectedActiveBands.length}`}
            subtext={`${ops.activeCoinsTotal.toLocaleString()} coins refundable`}
            tone="accent"
          />
          <KpiCard
            label="Needs Clear / Reset"
            value={`${warehouseStats.cleaning}`}
            subtext="Returned straps waiting reset"
            tone={warehouseStats.cleaning > 0 ? 'warn' : 'default'}
          />
        </div>

        {/* Band Admin Primary Action Strip */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
          <button
            type="button"
            onClick={() => onNavigate('nfc-bands')}
            className="min-h-[88px] p-5 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-left transition-colors cursor-pointer flex items-center justify-between gap-3"
          >
            <div className="flex items-center gap-3.5 min-w-0">
              <div className="h-11 w-11 rounded-lg bg-white/15 flex items-center justify-center shrink-0">
                <Tag className="h-6 w-6" />
              </div>
              <div className="min-w-0">
                <div className="text-base font-bold tracking-tight truncate">Add / Manage Bands</div>
                <div className="text-xs text-white/90 truncate mt-0.5">
                  Register UID, bulk import &amp; stock control
                </div>
              </div>
            </div>
            <ArrowRight className="h-5 w-5 text-white/80 shrink-0" />
          </button>

          <button
            type="button"
            onClick={() => setShowCheckoutPicker(true)}
            className="min-h-[88px] p-5 rounded-xl bg-white border border-slate-200 hover:border-[#0F766E] text-slate-950 text-left transition-colors cursor-pointer flex items-center justify-between gap-3"
          >
            <div className="flex items-center gap-3.5 min-w-0">
              <div className="h-11 w-11 rounded-lg bg-[#F0FDFA] border border-[#99F6E4] text-[#0F766E] flex items-center justify-center shrink-0">
                <RotateCcw className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <div className="text-base font-bold tracking-tight truncate">Scan to Collect &amp; Return</div>
                <div className="text-xs font-medium text-slate-500 truncate mt-0.5">
                  Scan band, refund coins &amp; clear ({projectedActiveBands.length} out)
                </div>
              </div>
            </div>
            <ArrowRight className="h-5 w-5 text-slate-400 shrink-0" />
          </button>

          <button
            type="button"
            onClick={() => onNavigate('nfc-activity')}
            className="min-h-[88px] p-5 rounded-xl bg-white border border-slate-200 hover:border-slate-400 text-slate-950 text-left transition-colors cursor-pointer flex items-center justify-between gap-3"
          >
            <div className="flex items-center gap-3.5 min-w-0">
              <div className="h-11 w-11 rounded-lg bg-slate-100 text-slate-700 flex items-center justify-center shrink-0">
                <Radio className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <div className="text-base font-bold tracking-tight truncate">Lifecycle Logs</div>
                <div className="text-xs font-medium text-slate-500 truncate mt-0.5">
                  Audit taps, returns, clears &amp; refunds
                </div>
              </div>
            </div>
            <ArrowRight className="h-5 w-5 text-slate-400 shrink-0" />
          </button>
        </div>

        {/* Band Lifecycle Queue Card */}
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          {/* Live Scan Bar for Collecting, Returning & Clearing the Right Band */}
          <div className="p-4 bg-[#F0FDFA] border-b border-[#99F6E4] space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-bold text-[#0F766E] flex items-center gap-1.5">
                <ScanLine className="h-4 w-4" />
                <span>
                  {bandAdminVerifyClearTarget
                    ? `Scan Required: Tap or Scan Band ${bandAdminVerifyClearTarget.bandId} to Clear & Mark Ready`
                    : 'Scan Physical Band to Collect, Return, or Clear & Reset'}
                </span>
              </span>
              {bandAdminVerifyClearTarget ? (
                <button
                  type="button"
                  onClick={() => {
                    setBandAdminVerifyClearTarget(null);
                    setBandAdminScanError(null);
                  }}
                  className="text-xs font-bold text-red-600 hover:underline cursor-pointer"
                >
                  Cancel Target ({bandAdminVerifyClearTarget.bandId})
                </button>
              ) : (
                <span className="text-[11px] font-medium text-[#0F766E]">
                  Ensures you never clear or refund the wrong band
                </span>
              )}
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
              <div className="relative flex-1">
                <Usb className="h-4 w-4 text-[#0F766E] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  ref={bandAdminScanInputRef}
                  type="text"
                  value={bandAdminScanInput}
                  onChange={(e) => setBandAdminScanInput(e.target.value.toUpperCase())}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && bandAdminScanInput.trim()) {
                      e.preventDefault();
                      handleBandAdminScan(bandAdminScanInput);
                    }
                  }}
                  placeholder={
                    bandAdminVerifyClearTarget
                      ? `Scan ${bandAdminVerifyClearTarget.bandId} (${bandAdminVerifyClearTarget.chipColonHex || bandAdminVerifyClearTarget.chipUid}) to confirm clear...`
                      : 'Tap wristband on USB reader or scan Band ID / #Code...'
                  }
                  className="w-full min-h-[40px] pl-9 pr-3 py-1.5 rounded-lg bg-white border border-[#99F6E4] text-xs font-mono font-bold text-slate-950 placeholder:text-slate-400 focus:border-[#0F766E] focus:outline-none"
                />
              </div>
              <button
                type="button"
                disabled={!bandAdminScanInput.trim()}
                onClick={() => handleBandAdminScan(bandAdminScanInput)}
                className="min-h-[40px] px-4 py-1.5 rounded-lg bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-45 shrink-0"
              >
                <ScanLine className="h-3.5 w-3.5" />
                <span>
                  {bandAdminVerifyClearTarget ? 'Verify & Clear Band' : 'Scan to Collect / Clear'}
                </span>
              </button>
            </div>

            {bandAdminScanError && (
              <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs font-bold text-red-700 flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 text-red-600 shrink-0" />
                <span>{bandAdminScanError}</span>
              </div>
            )}
          </div>

          <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex bg-slate-100 p-0.5 rounded-lg border border-slate-200">
              <button
                type="button"
                onClick={() => setBandAdminTab('needs_clear')}
                className={cn(
                  'min-h-[38px] px-4 py-1.5 rounded-md text-sm font-bold transition-colors cursor-pointer whitespace-nowrap tabular-nums',
                  bandAdminTab === 'needs_clear'
                    ? 'bg-slate-950 text-white'
                    : 'text-slate-600 hover:text-slate-950'
                )}
              >
                Needs Clear &amp; Reset ({pendingSanitationBands.length})
              </button>
              <button
                type="button"
                onClick={() => setBandAdminTab('active_out')}
                className={cn(
                  'min-h-[38px] px-4 py-1.5 rounded-md text-sm font-bold transition-colors cursor-pointer whitespace-nowrap tabular-nums',
                  bandAdminTab === 'active_out'
                    ? 'bg-slate-950 text-white'
                    : 'text-slate-600 hover:text-slate-950'
                )}
              >
                Active Bands Out ({projectedActiveBands.length})
              </button>
            </div>

            <div className="relative w-full sm:w-64">
              <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={bandAdminQuery}
                onChange={(e) => setBandAdminQuery(e.target.value)}
                placeholder="Search band ID, UID, or guest..."
                className="w-full min-h-[40px] pl-9 pr-3 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold text-slate-950 focus:border-[#0F766E] focus:outline-none"
              />
            </div>
          </div>

          {bandAdminTab === 'needs_clear' ? (
            filteredCleaning.length === 0 ? (
              <div className="py-12 text-center space-y-2">
                <CheckCircle2 className="h-10 w-10 text-emerald-600 mx-auto" />
                <p className="text-base font-bold text-slate-950">No bands waiting to clear</p>
                <p className="text-sm text-slate-500">
                  Returned straps appear here for sanitation, chip inspection &amp; reset.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-200">
                {filteredCleaning.map((band) => {
                  const isBusy = bandAdminBusyId === band.id;
                  const isAwaitingScan = bandAdminVerifyClearTarget?.id === band.id;
                  return (
                    <div
                      key={band.id}
                      className={cn(
                        'px-5 py-4 flex flex-wrap items-center justify-between gap-3 transition-colors',
                        isAwaitingScan ? 'bg-red-50/70' : 'hover:bg-slate-50'
                      )}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="text-base font-mono font-bold text-[#0F766E]">
                            {band.bandId}
                          </span>
                          {band.label && (
                            <span className="text-xs font-semibold text-slate-500">· {band.label}</span>
                          )}
                          {isAwaitingScan && (
                            <span className="px-2 py-0.5 rounded bg-red-100 text-red-700 text-[11px] font-bold">
                              Scan band above to confirm clear
                            </span>
                          )}
                        </div>
                        <p className="text-xs font-medium text-slate-500 mt-0.5 tabular-nums">
                          Chip: {band.chipColonHex || band.chipUid}
                          {band.lastGuestName ? ` · Last guest: ${band.lastGuestName}` : ''}
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => {
                            setBandAdminVerifyClearTarget(band);
                            setBandAdminScanError(null);
                            setTimeout(() => bandAdminScanInputRef.current?.focus(), 40);
                          }}
                          className="min-h-[40px] px-4 py-2 rounded-lg bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
                        >
                          <ScanLine className="h-3.5 w-3.5" />
                          <span>
                            {isBusy
                              ? 'Clearing...'
                              : isAwaitingScan
                              ? 'Waiting for Scan...'
                              : 'Scan to Clear & Ready'}
                          </span>
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleBandAdminMarkDamaged(band)}
                          className="min-h-[40px] px-3 py-2 rounded-lg border border-rose-200 bg-white hover:bg-rose-50 text-rose-700 text-xs font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-45"
                        >
                          <Ban className="h-3.5 w-3.5" />
                          <span>Damaged</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )
          ) : filteredActiveOut.length === 0 ? (
            <div className="py-12 text-center space-y-1.5">
              <p className="text-base font-bold text-slate-950">No active bands currently with guests</p>
              <p className="text-sm text-slate-500">
                Paired guest bands appear here for collection, coin refund &amp; NFC wipe.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-200">
              {filteredActiveOut.slice(0, 15).map((band) => {
                const coins = getBandCoinBalance(band);
                const codeLabel = (band as any).bandCode || band.bandBookingId || band.uid;
                return (
                  <div
                    key={band.id}
                    className="px-5 py-4 flex flex-wrap items-center justify-between gap-3 hover:bg-slate-50 transition-colors"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-base font-bold text-slate-950 truncate">
                          {band.guestName || 'Guest'}
                        </span>
                        <span className="text-xs font-mono font-bold text-[#0F766E] shrink-0">
                          {codeLabel}
                        </span>
                        {band.uid && band.uid !== codeLabel && (
                          <span className="text-xs font-mono font-semibold text-slate-500 shrink-0">
                            · UID {band.uid}
                          </span>
                        )}
                      </div>
                      <div className="text-xs font-medium text-slate-500 truncate mt-0.5 tabular-nums">
                        {band.tourTitle || 'Tour Guest'}
                        {band.slotLabel ? ` · ${band.slotLabel}` : ''}
                      </div>
                    </div>
                    <div className="flex items-center gap-3 shrink-0 tabular-nums">
                      <div className="text-right">
                        <div className="text-sm font-bold text-[#0F766E]">{coins} Coins</div>
                        <div className="text-xs font-medium text-slate-500">
                          {formatAccountingPrice(coins * NFC_COIN_VALUE_IDR, currency)}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setCheckoutModalScanVerified(false);
                          setCheckoutModalBand(band);
                        }}
                        className="min-h-[40px] px-4 py-2 rounded-lg bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-bold cursor-pointer whitespace-nowrap transition-colors inline-flex items-center gap-1.5"
                      >
                        <ScanLine className="h-3.5 w-3.5" />
                        <span>Scan to Collect &amp; Clear</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
        {sharedCheckoutModals}
      </div>
    );
  }

  // =========================================================================
  // 2. RESERVATION / FRONT OFFICE SUMMARY HOME (UNIFIED BOOKING & PAIR)
  // =========================================================================
  if (effectiveRole === 'reservation') {
    const deskList = ops.todayArrivals.length > 0 ? ops.todayArrivals : ops.allPendingBands;

    return (
      <div className="max-w-6xl mx-auto space-y-5">
        {sharedBanners}

        {/* Clean 3-KPI Summary Strip */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
          <KpiCard
            label="Guests Today"
            value={`${ops.todayGuests}`}
            subtext={`${ops.todayArrivals.length} active bookings scheduled today`}
          />
          <KpiCard
            label="Needs Wristband"
            value={`${ops.todayNeedBandCount}`}
            subtext={`${ops.todayArrivals.filter((a) => a.needsBand).length} unwritten booking · ${ops.todayNeedBandCount} bands waiting`}
            tone={ops.todayNeedBandCount > 0 ? 'accent' : 'good'}
          />
          <KpiCard
            label="Active Bands Inside"
            value={`${projectedActiveBands.length}`}
            subtext={`${ops.activeCoinsTotal.toLocaleString()} pts currently loaded`}
            tone="good"
          />
        </div>

        {/* 2 Primary Front-Desk Actions */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
          <button
            type="button"
            onClick={() => onNavigate('bookings')}
            className="min-h-[96px] p-5 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-left transition-colors cursor-pointer flex items-center justify-between gap-3"
          >
            <div className="flex items-center gap-3.5 min-w-0">
              <div className="h-11 w-11 rounded-lg bg-white/15 flex items-center justify-center shrink-0">
                <Radio className="h-6 w-6" />
              </div>
              <div className="min-w-0">
                <div className="text-lg font-bold tracking-tight truncate">Booking &amp; Pair</div>
                <div className="text-sm text-white/90 truncate mt-0.5 tabular-nums">
                  Create booking, pair NFC wristbands &amp; add extra points ({ops.todayNeedBandCount} waiting)
                </div>
              </div>
            </div>
            <ArrowRight className="h-5 w-5 text-white/80 shrink-0" />
          </button>

          <button
            type="button"
            onClick={() => setShowCheckoutPicker(true)}
            className="min-h-[96px] p-5 rounded-xl bg-white border border-slate-200 hover:border-slate-400 text-slate-950 text-left transition-colors cursor-pointer flex items-center justify-between gap-3"
          >
            <div className="flex items-center gap-3.5 min-w-0">
              <div className="h-11 w-11 rounded-lg bg-red-50 border border-red-200 text-red-600 flex items-center justify-center shrink-0">
                <CheckoutIcon className="h-6 w-6" />
              </div>
              <div className="min-w-0">
                <div className="text-lg font-bold tracking-tight truncate">Check-Out &amp; Return</div>
                <div className="text-sm font-medium text-slate-600 truncate mt-0.5 tabular-nums">
                  {projectedActiveBands.length} active bands · refund remaining deposit &amp; return
                </div>
              </div>
            </div>
            <ArrowRight className="h-5 w-5 text-slate-400 shrink-0" />
          </button>
        </div>

        {/* Clean Desk Queue */}
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex bg-slate-100 p-0.5 rounded-lg border border-slate-200">
              <button
                type="button"
                onClick={() => setDeskTab('arrivals')}
                className={cn(
                  'min-h-[38px] px-4 py-1.5 rounded-md text-sm font-bold transition-colors cursor-pointer whitespace-nowrap tabular-nums',
                  deskTab === 'arrivals'
                    ? 'bg-slate-950 text-white'
                    : 'text-slate-600 hover:text-slate-950'
                )}
              >
                Check-In Queue ({deskList.length})
              </button>
              <button
                type="button"
                onClick={() => setDeskTab('active')}
                className={cn(
                  'min-h-[38px] px-4 py-1.5 rounded-md text-sm font-bold transition-colors cursor-pointer whitespace-nowrap tabular-nums',
                  deskTab === 'active'
                    ? 'bg-slate-950 text-white'
                    : 'text-slate-600 hover:text-slate-950'
                )}
              >
                Active Bands · Return ({projectedActiveBands.length})
              </button>
            </div>

            <button
              type="button"
              onClick={() => onNavigate('bookings')}
              className="min-h-[40px] px-3.5 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-sm font-bold text-slate-900 cursor-pointer whitespace-nowrap"
            >
              Open Booking &amp; Pair
            </button>
          </div>

          {deskTab === 'arrivals' ? (
            deskList.length === 0 ? (
              <div className="py-12 text-center space-y-2">
                <CheckCircle2 className="h-10 w-10 text-emerald-600 mx-auto" />
                <p className="text-base font-bold text-slate-950">All guests are checked in and paired</p>
                <p className="text-sm text-slate-500">Click Booking &amp; Pair above when the next guest arrives.</p>
              </div>
            ) : (
              <div className="divide-y divide-slate-200">
                {deskList.slice(0, 10).map((item) => (
                  <div
                    key={item.booking.id}
                    className="px-5 py-4 flex flex-wrap items-center justify-between gap-3 hover:bg-slate-50 transition-colors"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-base font-bold text-slate-950 truncate">
                          {item.booking.customerData?.fullName || 'Guest'}
                        </span>
                        <span className="text-xs font-mono font-bold text-slate-500 shrink-0">
                          #{item.booking.id.slice(-6).toUpperCase()}
                        </span>
                      </div>
                      <p className="text-sm font-medium text-slate-600 truncate mt-0.5 tabular-nums">
                        {item.booking.tourTitle || 'Tour'} · {item.pax}{' '}
                        {item.pax === 1 ? 'guest' : 'guests'} · {item.booking.date}
                      </p>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      <span
                        className={cn(
                          'px-3 py-1.5 rounded-lg text-xs font-bold uppercase tracking-wider tabular-nums border',
                          item.needsBand
                            ? 'bg-[#F0FDFA] border-[#99F6E4] text-[#0F766E]'
                            : 'bg-emerald-50 border-emerald-200 text-emerald-800'
                        )}
                      >
                        {item.needsBand
                          ? `Unwritten · Needs ${Math.max(1, item.required - item.written)}`
                          : `Active ${item.written}/${item.required}`}
                      </span>
                      <button
                        type="button"
                        onClick={() => onNavigate('bookings', { bookingId: item.booking.id })}
                        className={cn(
                          'min-h-[42px] px-4 py-2 rounded-lg text-sm font-bold cursor-pointer inline-flex items-center gap-2 whitespace-nowrap transition-colors',
                          item.needsBand
                            ? 'bg-[#0F766E] hover:bg-[#115E59] text-white'
                            : 'bg-white border border-slate-200 text-slate-900 hover:bg-slate-100'
                        )}
                      >
                        <Radio className="h-4 w-4" />
                        <span>{item.needsBand ? 'Pair Band' : 'Add Pts / Manage'}</span>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )
          ) : projectedActiveBands.length === 0 ? (
            <div className="py-12 text-center space-y-1.5">
              <p className="text-base font-bold text-slate-950">No active wristbands inside right now</p>
              <p className="text-sm text-slate-500">Paired guest bands appear here until checked out and returned.</p>
            </div>
          ) : (
            <div className="divide-y divide-slate-200">
              {projectedActiveBands.slice(0, 10).map((band) => {
                const coins = getBandCoinBalance(band);
                return (
                  <div
                    key={band.id}
                    className="px-5 py-4 flex flex-wrap items-center justify-between gap-3 hover:bg-slate-50 transition-colors"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-base font-bold text-slate-950 truncate">
                        {band.guestName || 'Guest'}
                      </div>
                      <div className="text-sm font-medium text-slate-600 truncate mt-0.5 tabular-nums">
                        {(band as any).bandCode || band.uid} · {band.tourTitle || 'Tour Guest'}
                      </div>
                    </div>
                    <div className="flex items-center gap-3 shrink-0 tabular-nums">
                      <div className="text-right">
                        <div className="text-sm font-bold text-[#0F766E]">{coins} pts</div>
                        <div className="text-xs font-medium text-slate-500">
                          {formatAccountingPrice(coins * NFC_COIN_VALUE_IDR, currency)}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setCheckoutModalBand(band)}
                        className="min-h-[42px] px-4 py-2 rounded-lg bg-slate-950 hover:bg-slate-800 text-white text-sm font-bold cursor-pointer whitespace-nowrap transition-colors"
                      >
                        Check-Out
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
        {sharedCheckoutModals}
      </div>
    );
  }

  // =========================================================================
  // 3. ACCOUNTING SUMMARY HOME (MATCHED TO REAL LIVE DATA + CARD DETAILS)
  // =========================================================================
  if (effectiveRole === 'accounting') {
    const userLabelById = new Map<string, string>();
    users.forEach((u) => {
      const label = u.companyName || (u as { agencyName?: string }).agencyName || u.displayName || '';
      if (u.uid && label) userLabelById.set(u.uid, label);
    });

    const activeAccountingBookings = bookings
      .filter((b) => b.status !== 'cancelled' && b.status !== 'no_show' && !isSimulatedBookingRecord(b))
      .map((b) => {
        const slots = buildGuestWristbandSlots(b, wristbands);
        let slotGrossSum = 0;
        let redeemedIDR = 0;
        let slotCommissionSum = 0;
        for (const slot of slots) {
          const share = calculateBandRevenueShare(b, {
            slotIndex: slot.slotIndex,
            guestType: slot.guestType,
            bandSuffix: slot.suffix,
            bandBookingId: slot.bandBookingId,
          });
          slotGrossSum += share.bandGrossIDR;
          slotCommissionSum += share.bandCommission;
          const rec = evaluateBandRecognition(b, slot);
          if (rec.isRecognized) {
            redeemedIDR += share.bandGrossIDR;
          }
        }
        const grossIDR = slotGrossSum > 0 ? slotGrossSum : Math.max(0, Number(b.totalAmount || 0));
        const payStatus = b.paymentStatus || 'pending';
        const paidIDR =
          payStatus === 'paid'
            ? grossIDR
            : payStatus === 'partially_paid'
            ? Math.min(grossIDR, Math.max(0, Number(b.paidAmount || 0)))
            : 0;
        const outstandingIDR = Math.max(0, grossIDR - paidIDR);
        const deferredIDR = Math.max(0, grossIDR - redeemedIDR);
        const pax = Math.max(1, Number(b.participants?.adults || 0) + Number(b.participants?.children || 0));
        const rawAgentName =
          (b.agentName || '').trim() ||
          (b.agentId ? userLabelById.get(b.agentId) || '' : '');
        const isAgentBooking = Boolean(rawAgentName) || classifyBookingChannel(b) === 'agent';
        const commissionIDR = Math.max(0, Number(b.agentCommissionAmount || slotCommissionSum || 0));

        return {
          booking: b,
          grossIDR,
          paidIDR,
          outstandingIDR,
          redeemedIDR,
          deferredIDR,
          payStatus,
          pax,
          agentName: rawAgentName || (isAgentBooking ? 'Partner Agent' : ''),
          isAgentBooking,
          commissionIDR,
          isToday: (b.date || '').slice(0, 10) === todayYmd,
        };
      })
      .sort((a, b) => (b.booking.date || '').localeCompare(a.booking.date || ''));

    const totalBookingGrossIDR = activeAccountingBookings.reduce((s, r) => s + r.grossIDR, 0);
    const paidBookingsList = activeAccountingBookings.filter((r) => r.paidIDR > 0);
    const unpaidBookingsList = activeAccountingBookings.filter((r) => r.outstandingIDR > 0);
    const paidBookingsIDR = activeAccountingBookings.reduce((s, r) => s + r.paidIDR, 0);
    const receivablesIDR = activeAccountingBookings.reduce((s, r) => s + r.outstandingIDR, 0);
    const totalRecognizedIDR = activeAccountingBookings.reduce((s, r) => s + r.redeemedIDR, 0);
    const totalDeferredIDR = Math.max(0, totalBookingGrossIDR - totalRecognizedIDR);
    const todayBookedIDR = activeAccountingBookings
      .filter((r) => r.isToday)
      .reduce((s, r) => s + r.grossIDR, 0);
    const todayPaidBookingIDR = activeAccountingBookings
      .filter((r) => r.isToday)
      .reduce((s, r) => s + r.paidIDR, 0);

    const totalPosAllIDR = Math.max(accountingFeed.totalPosIDR, todayPosIDR);
    const totalTopUpAllIDR = Math.max(accountingFeed.totalTopUpIDR, todayTopUpIDR);
    const totalExpensesIDR = accountingFeed.totalExpensesIDR;
    const totalCollectedIDR = paidBookingsIDR + totalPosAllIDR + totalTopUpAllIDR;
    const totalRevenueIDR = totalBookingGrossIDR + totalPosAllIDR;
    const netPositionIDR = totalRevenueIDR - totalExpensesIDR;

    // Group agent partner bookings & commissions
    const agentMap = new Map<
      string,
      {
        name: string;
        bookingsCount: number;
        pax: number;
        grossIDR: number;
        paidIDR: number;
        unpaidIDR: number;
        commissionIDR: number;
      }
    >();
    let agentBookingCount = 0;
    let totalCommissionIDR = 0;
    for (const row of activeAccountingBookings) {
      if (!row.isAgentBooking) continue;
      agentBookingCount += 1;
      totalCommissionIDR += row.commissionIDR;
      const key = row.agentName.toLowerCase();
      const cur = agentMap.get(key) || {
        name: row.agentName,
        bookingsCount: 0,
        pax: 0,
        grossIDR: 0,
        paidIDR: 0,
        unpaidIDR: 0,
        commissionIDR: 0,
      };
      cur.bookingsCount += 1;
      cur.pax += row.pax;
      cur.grossIDR += row.grossIDR;
      cur.paidIDR += row.paidIDR;
      cur.unpaidIDR += row.outstandingIDR;
      cur.commissionIDR += row.commissionIDR;
      agentMap.set(key, cur);
    }
    const agentSummaries = Array.from(agentMap.values()).sort(
      (a, b) => b.grossIDR - a.grossIDR || b.bookingsCount - a.bookingsCount
    );

    const todayDisplay = new Date().toLocaleDateString('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
    });

    const detailModalMeta: Record<
      NonNullable<typeof accountingDetailTab>,
      { title: string; subtitle: string; ctaLabel: string; ctaTarget: string }
    > = {
      collected: {
        title: 'Collected Payments & Cash In',
        subtitle: `Paid bookings, POS sales & wristband deposits (${formatAccountingPrice(totalCollectedIDR, currency)})`,
        ctaLabel: 'Open Cash & Bank',
        ctaTarget: 'acc-cashbank',
      },
      receivables: {
        title: 'Accounts Receivable (Unpaid / Invoiced)',
        subtitle: `${unpaidBookingsList.length} booking${unpaidBookingsList.length === 1 ? '' : 's'} totaling ${formatAccountingPrice(receivablesIDR, currency)} awaiting settlement`,
        ctaLabel: 'Open Invoices',
        ctaTarget: 'invoices',
      },
      revenue: {
        title: 'Total Booking Revenue Breakdown',
        subtitle: `${activeAccountingBookings.length} active bookings · Recognized ${formatAccountingPrice(totalRecognizedIDR, currency)} · Deferred ${formatAccountingPrice(totalDeferredIDR, currency)}`,
        ctaLabel: 'Open All Bookings',
        ctaTarget: 'bookings',
      },
      commissions: {
        title: 'Agent Partners & Commissions',
        subtitle: `${agentBookingCount} agent booking${agentBookingCount === 1 ? '' : 's'} across ${agentSummaries.length} partner${agentSummaries.length === 1 ? '' : 's'}`,
        ctaLabel: 'Open Agents & Payouts',
        ctaTarget: 'agents',
      },
      pos: {
        title: 'POS & Field Add-Ons',
        subtitle: `Total POS ${formatAccountingPrice(totalPosAllIDR, currency)} · Today POS ${formatAccountingPrice(todayPosIDR, currency)} · Add-Ons ${formatAccountingPrice(todayAddOnIDR, currency)}`,
        ctaLabel: 'Open Transactions',
        ctaTarget: 'transactions',
      },
      expenses: {
        title: 'Global Expenses Breakdown',
        subtitle: `Bills, outgoing cash & expense journals (${formatAccountingPrice(totalExpensesIDR, currency)})`,
        ctaLabel: 'Open Purchases & AP',
        ctaTarget: 'acc-purchases-ap',
      },
      deposits: {
        title: 'Unspent Band Deposit Liability',
        subtitle: `${projectedActiveBands.length} active band${projectedActiveBands.length === 1 ? '' : 's'} holding ${formatAccountingPrice(ops.activeCoinLiabilityIDR, currency)} refundable balance`,
        ctaLabel: 'Open General Ledger',
        ctaTarget: 'acc-gl',
      },
    };

    return (
      <div className="max-w-6xl mx-auto space-y-4 sm:space-y-5 tabular-nums">
        {sharedBanners}

        {/* Accounting Header */}
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2.5 sm:gap-3">
          <div>
            <div className="text-[11px] font-bold text-[#6E6C64]">
              Accounting Financial Summary · {todayDisplay}
            </div>
            <h1 className="text-xl sm:text-2xl font-extrabold tracking-tight text-[#181816] mt-0.5">
              Accounting Overview
            </h1>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => onNavigate('acc-reports')}
              className="px-3.5 py-2 rounded-full bg-white border border-[#E9E7E0] hover:bg-[#ECEAE3] text-xs font-bold text-[#181816] inline-flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap"
            >
              <BarChart3 className="h-3.5 w-3.5 text-[#008C76]" />
              <span>Financial Reports</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('invoices')}
              className="px-3.5 py-2 rounded-full bg-[#181816] hover:bg-[#2A2A27] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap"
            >
              <Wallet className="h-3.5 w-3.5 text-[#00A88F]" />
              <span>Invoices &amp; AR</span>
            </button>
          </div>
        </div>

        {/* Top 4 Real-Data Financial KPIs (2 columns on mobile, 4 on desktop) */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3.5">
          <KpiCard
            label="Collected"
            value={formatAccountingPrice(totalCollectedIDR, currency)}
            subtext={`${paidBookingsList.length} paid · POS ${formatAccountingPrice(totalPosAllIDR, currency)}`}
            tone="accent"
            onDetails={() => setAccountingDetailTab('collected')}
          />
          <KpiCard
            label="Receivables"
            value={formatAccountingPrice(receivablesIDR, currency)}
            subtext={`${unpaidBookingsList.length} unpaid booking${unpaidBookingsList.length === 1 ? '' : 's'}`}
            tone={receivablesIDR > 0 ? 'warn' : 'good'}
            onDetails={() => setAccountingDetailTab('receivables')}
          />
          <KpiCard
            label="Booking Value"
            value={formatAccountingPrice(totalBookingGrossIDR, currency)}
            subtext={`${activeAccountingBookings.length} active · Rec. ${formatAccountingPrice(totalRecognizedIDR, currency)}`}
            tone="good"
            onDetails={() => setAccountingDetailTab('revenue')}
          />
          <KpiCard
            label="Commissions"
            value={formatAccountingPrice(totalCommissionIDR, currency)}
            subtext={`${agentBookingCount} booking${agentBookingCount === 1 ? '' : 's'} · ${agentSummaries.length} partner${agentSummaries.length === 1 ? '' : 's'}`}
            onDetails={() => setAccountingDetailTab('commissions')}
          />
        </div>

        {/* Revenue, Expenses & Deposit Summary (2 columns on mobile, 4 on desktop) */}
        <div className="bg-white border border-[#E9E7E0] rounded-[24px] overflow-hidden shadow-[0_2px_12px_rgba(24,24,22,0.03)]">
          <div className="px-4 sm:px-5 py-3.5 sm:py-4 border-b border-[#E9E7E0] flex flex-wrap items-center justify-between gap-2.5">
            <div className="min-w-0">
              <h2 className="text-[15px] sm:text-lg font-extrabold tracking-tight text-[#181816]">
                Revenue, Expenses &amp; Deposit
              </h2>
              <p className="text-[11px] sm:text-xs font-medium text-[#6E6C64] mt-0.5">
                Live totals across Bookings, POS, Expenses &amp; Band Deposits
              </p>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={() => onNavigate('acc-gl')}
                className="min-h-[34px] px-3 py-1.5 rounded-full bg-[#008C76] hover:bg-[#00705E] text-white text-[11px] sm:text-xs font-bold cursor-pointer whitespace-nowrap inline-flex items-center gap-1.5 transition-colors"
              >
                <Wallet className="h-3.5 w-3.5" />
                <span>General Ledger</span>
              </button>
              <button
                type="button"
                onClick={() => onNavigate('agents')}
                className="min-h-[34px] px-3 py-1.5 rounded-full border border-[#E9E7E0] bg-white hover:bg-[#ECEAE3] text-[11px] sm:text-xs font-bold text-[#181816] cursor-pointer whitespace-nowrap inline-flex items-center gap-1.5 transition-colors"
              >
                <HandCoins className="h-3.5 w-3.5 text-[#008C76]" />
                <span>Agent Payouts</span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 md:grid-cols-4 tabular-nums">
            <div className="p-3.5 sm:p-5 flex flex-col justify-between gap-1.5 min-w-0 border-b border-r border-[#E9E7E0] md:border-b-0">
              <div className="flex items-start justify-between gap-1">
                <div className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-[#6E6C64] truncate">Paid Bookings</div>
                <button
                  type="button"
                  onClick={() => setAccountingDetailTab('collected')}
                  className="text-[10px] sm:text-[11px] font-bold text-[#008C76] hover:underline inline-flex items-center cursor-pointer shrink-0"
                  aria-label="Paid Bookings details"
                >
                  <span className="hidden sm:inline">Details</span>
                  <ChevronRight className="h-3 w-3" />
                </button>
              </div>
              <div className="text-[15px] sm:text-xl font-extrabold tracking-tight text-[#181816] whitespace-nowrap truncate">
                {formatAccountingPrice(paidBookingsIDR, currency)}
              </div>
              <div className="text-[10.5px] sm:text-xs font-medium text-[#6E6C64] line-clamp-2 leading-snug">
                Today paid {formatAccountingPrice(todayPaidBookingIDR, currency)}
              </div>
            </div>

            <div className="p-3.5 sm:p-5 flex flex-col justify-between gap-1.5 min-w-0 border-b md:border-b-0 md:border-r border-[#E9E7E0]">
              <div className="flex items-start justify-between gap-1">
                <div className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-[#6E6C64] truncate">POS &amp; Add-Ons</div>
                <button
                  type="button"
                  onClick={() => setAccountingDetailTab('pos')}
                  className="text-[10px] sm:text-[11px] font-bold text-[#008C76] hover:underline inline-flex items-center cursor-pointer shrink-0"
                  aria-label="POS and Add-Ons details"
                >
                  <span className="hidden sm:inline">Details</span>
                  <ChevronRight className="h-3 w-3" />
                </button>
              </div>
              <div className="text-[15px] sm:text-xl font-extrabold tracking-tight text-[#008C76] whitespace-nowrap truncate">
                {formatAccountingPrice(totalPosAllIDR + todayAddOnIDR, currency)}
              </div>
              <div className="text-[10.5px] sm:text-xs font-medium text-[#6E6C64] line-clamp-2 leading-snug">
                Today POS {formatAccountingPrice(todayPosIDR, currency)}
              </div>
            </div>

            <div className="p-3.5 sm:p-5 flex flex-col justify-between gap-1.5 min-w-0 border-r border-[#E9E7E0]">
              <div className="flex items-start justify-between gap-1">
                <div className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-[#6E6C64] truncate">Expenses</div>
                <button
                  type="button"
                  onClick={() => setAccountingDetailTab('expenses')}
                  className="text-[10px] sm:text-[11px] font-bold text-[#008C76] hover:underline inline-flex items-center cursor-pointer shrink-0"
                  aria-label="Expenses details"
                >
                  <span className="hidden sm:inline">Details</span>
                  <ChevronRight className="h-3 w-3" />
                </button>
              </div>
              <div className="text-[15px] sm:text-xl font-extrabold tracking-tight text-rose-600 whitespace-nowrap truncate">
                {formatAccountingPrice(totalExpensesIDR, currency)}
              </div>
              <div className="text-[10.5px] sm:text-xs font-medium text-[#6E6C64] line-clamp-2 leading-snug">
                Net {netPositionIDR >= 0 ? '+' : ''}{formatAccountingPrice(netPositionIDR, currency)}
              </div>
            </div>

            <div className="p-3.5 sm:p-5 flex flex-col justify-between gap-1.5 min-w-0">
              <div className="flex items-start justify-between gap-1">
                <div className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-[#6E6C64] truncate">Band Deposits</div>
                <button
                  type="button"
                  onClick={() => setAccountingDetailTab('deposits')}
                  className="text-[10px] sm:text-[11px] font-bold text-[#008C76] hover:underline inline-flex items-center cursor-pointer shrink-0"
                  aria-label="Band Deposits details"
                >
                  <span className="hidden sm:inline">Details</span>
                  <ChevronRight className="h-3 w-3" />
                </button>
              </div>
              <div className="text-[15px] sm:text-xl font-extrabold tracking-tight text-[#008C76] whitespace-nowrap truncate">
                {formatAccountingPrice(ops.activeCoinLiabilityIDR, currency)}
              </div>
              <div className="text-[10.5px] sm:text-xs font-medium text-[#6E6C64] line-clamp-2 leading-snug">
                {ops.activeCoinsTotal.toLocaleString()} pts · {projectedActiveBands.length} active
              </div>
            </div>
          </div>
        </div>

        {/* Daily Accounting Checklist (Finance-Focused) */}
        <div className="bg-white border border-[#E9E7E0] rounded-[24px] overflow-hidden shadow-[0_2px_12px_rgba(24,24,22,0.03)]">
          <div className="px-4 sm:px-5 py-3.5 sm:py-4 border-b border-[#E9E7E0]">
            <h2 className="text-[15px] sm:text-base font-extrabold tracking-tight text-[#181816]">Daily Accounting Checklist</h2>
          </div>
          <div className="divide-y divide-[#E9E7E0]">
            {[
              {
                id: 'receivables',
                label: 'Unpaid & Invoiced Bookings (AR)',
                detail:
                  unpaidBookingsList.length > 0
                    ? `${unpaidBookingsList.length} booking${unpaidBookingsList.length === 1 ? '' : 's'} totaling ${formatAccountingPrice(receivablesIDR, currency)} awaiting payment settlement`
                    : 'All active bookings are fully paid',
                action: 'Open Invoices',
                onClick: () => onNavigate('invoices'),
              },
              {
                id: 'agent-payments',
                label: 'Agent Payment Tracker',
                detail: 'Track incoming transfers, credit balances, overdue invoices & receipts from travel agents and OTAs',
                action: 'Track Payments',
                onClick: () => onNavigate('agent-payments'),
              },
              {
                id: 'deferred',
                label: 'Deferred Unredeemed Bookings',
                detail: `${ops.unredeemedBookingsCount} booking${ops.unredeemedBookingsCount === 1 ? '' : 's'} (${formatAccountingPrice(totalDeferredIDR, currency)}) awaiting field service redemption`,
                action: 'Check Bookings',
                onClick: () => onNavigate('bookings'),
              },
              {
                id: 'reports',
                label: 'Profit & Loss and Tax Reporting',
                detail: `Total revenue ${formatAccountingPrice(totalRevenueIDR, currency)} · Expenses ${formatAccountingPrice(totalExpensesIDR, currency)} · Net ${netPositionIDR >= 0 ? '+' : ''}${formatAccountingPrice(netPositionIDR, currency)}`,
                action: 'Open Reports',
                onClick: () => onNavigate('acc-reports'),
              },
            ].map((row) => (
              <div
                key={row.id}
                className="px-4 sm:px-5 py-3.5 flex flex-wrap items-center justify-between gap-2.5 hover:bg-[#F4F3EE]/60 transition-colors"
              >
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-extrabold text-[#181816]">{row.label}</div>
                  <div className="text-xs font-medium text-[#6E6C64] mt-0.5 tabular-nums">{row.detail}</div>
                </div>
                <button
                  type="button"
                  onClick={row.onClick}
                  className="min-h-[34px] px-3.5 py-1.5 rounded-full border border-[#E9E7E0] bg-white hover:bg-[#ECEAE3] text-xs font-bold text-[#181816] cursor-pointer whitespace-nowrap transition-colors shrink-0"
                >
                  {row.action}
                </button>
              </div>
            ))}
          </div>
        </div>

        {/* Accounting Card Details Slide-Over Drawer */}
        {accountingDetailTab && (() => {
          const meta = detailModalMeta[accountingDetailTab];
          const bookingRows =
            accountingDetailTab === 'collected'
              ? paidBookingsList
              : accountingDetailTab === 'receivables'
              ? unpaidBookingsList
              : activeAccountingBookings;

          return (
            <div
              className="fixed inset-0 z-50 bg-slate-950/40 backdrop-blur-[2px] flex justify-end"
              onClick={() => setAccountingDetailTab(null)}
            >
              <div
                className="bg-white w-full max-w-2xl h-full flex flex-col shadow-xl border-l border-slate-200 tabular-nums"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="px-6 py-4 border-b border-slate-200 flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-[11px] font-semibold text-[#0F766E]">
                      Accounting Overview Details
                    </div>
                    <h3 className="text-lg font-bold text-slate-950 tracking-tight mt-0.5">
                      {meta.title}
                    </h3>
                    <p className="text-xs text-slate-500 mt-0.5">{meta.subtitle}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setAccountingDetailTab(null)}
                    aria-label="Close accounting details"
                    className="h-9 w-9 rounded-lg border border-slate-200 hover:bg-slate-50 flex items-center justify-center text-slate-500 hover:text-slate-950 cursor-pointer shrink-0"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>

                {/* Quick Drawer Section Switcher */}
                <div className="px-6 py-2.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center gap-1.5">
                  {(
                    [
                      { id: 'collected', label: 'Collected' },
                      { id: 'receivables', label: 'Receivables' },
                      { id: 'revenue', label: 'All Revenue' },
                      { id: 'commissions', label: 'Agents' },
                      { id: 'pos', label: 'POS' },
                      { id: 'expenses', label: 'Expenses' },
                      { id: 'deposits', label: 'Band Deposits' },
                    ] as const
                  ).map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setAccountingDetailTab(t.id)}
                      className={cn(
                        'px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap',
                        accountingDetailTab === t.id
                          ? 'bg-[#0F766E] text-white'
                          : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-100'
                      )}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>

                <div className="flex-1 overflow-y-auto p-6 space-y-4">
                  {(accountingDetailTab === 'collected' ||
                    accountingDetailTab === 'receivables' ||
                    accountingDetailTab === 'revenue') && (
                    <>
                      {bookingRows.length === 0 ? (
                        <div className="rounded-xl border border-slate-200 bg-slate-50 py-10 px-4 text-center">
                          <CheckCircle2 className="h-7 w-7 text-emerald-600 mx-auto mb-2" />
                          <p className="text-sm font-semibold text-slate-700">
                            No matching bookings in this category
                          </p>
                        </div>
                      ) : (
                        <div className="rounded-xl border border-slate-200 divide-y divide-slate-100 overflow-hidden">
                          {bookingRows.map((row) => {
                            const b = row.booking;
                            const isPaid = row.payStatus === 'paid';
                            const isInvoiced = row.payStatus === 'invoiced';
                            return (
                              <div
                                key={b.id}
                                className="p-3.5 hover:bg-slate-50 flex flex-wrap items-center justify-between gap-3 transition-colors"
                              >
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center gap-2">
                                    <span className="text-sm font-bold text-slate-950 truncate">
                                      {b.customerData?.fullName || 'Guest'}
                                    </span>
                                    <span className="text-xs font-mono text-slate-400 shrink-0">
                                      #{b.id.slice(-6).toUpperCase()}
                                    </span>
                                  </div>
                                  <div className="text-xs text-slate-500 truncate mt-0.5">
                                    {b.tourTitle || 'Tour Package'} · {b.date} · {row.pax} pax
                                    {row.agentName ? ` · Agent: ${row.agentName}` : ''}
                                  </div>
                                  <div className="text-[11px] font-semibold mt-1">
                                    <span
                                      className={
                                        isPaid
                                          ? 'text-emerald-700'
                                          : isInvoiced
                                          ? 'text-sky-700'
                                          : 'text-rose-600'
                                      }
                                    >
                                      {isPaid
                                        ? 'Paid'
                                        : isInvoiced
                                        ? 'Invoiced'
                                        : row.payStatus === 'partially_paid'
                                        ? 'Partially Paid'
                                        : 'Unpaid'}
                                    </span>
                                    <span className="text-slate-300"> · </span>
                                    <span className="text-slate-500">
                                      {row.redeemedIDR > 0
                                        ? `Recognized ${formatAccountingPrice(row.redeemedIDR, currency)}`
                                        : 'Deferred (not yet redeemed)'}
                                    </span>
                                  </div>
                                </div>
                                <div className="flex items-center gap-3 shrink-0">
                                  <div className="text-right">
                                    <div className="text-sm font-bold text-slate-950">
                                      {formatAccountingPrice(
                                        accountingDetailTab === 'receivables'
                                          ? row.outstandingIDR
                                          : accountingDetailTab === 'collected'
                                          ? row.paidIDR
                                          : row.grossIDR,
                                        currency
                                      )}
                                    </div>
                                    {accountingDetailTab === 'receivables' && row.paidIDR > 0 && (
                                      <div className="text-[11px] text-emerald-700">
                                        Paid {formatAccountingPrice(row.paidIDR, currency)}
                                      </div>
                                    )}
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setAccountingDetailTab(null);
                                      onNavigate('bookings', { bookingId: b.id });
                                    }}
                                    className="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-[#0F766E] text-slate-800 hover:text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
                                  >
                                    View
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </>
                  )}

                  {accountingDetailTab === 'commissions' && (
                    agentSummaries.length === 0 ? (
                      <div className="rounded-xl border border-slate-200 bg-slate-50 py-10 px-4 text-center">
                        <p className="text-sm font-semibold text-slate-700">No agent partner bookings recorded yet</p>
                      </div>
                    ) : (
                      <div className="rounded-xl border border-slate-200 divide-y divide-slate-100 overflow-hidden">
                        {agentSummaries.map((ag) => (
                          <div
                            key={ag.name}
                            className="p-4 flex flex-wrap items-center justify-between gap-3"
                          >
                            <div className="min-w-0">
                              <div className="text-sm font-bold text-slate-950">{ag.name}</div>
                              <div className="text-xs text-slate-500 mt-0.5">
                                {ag.bookingsCount} booking{ag.bookingsCount === 1 ? '' : 's'} · {ag.pax} pax · Paid {formatAccountingPrice(ag.paidIDR, currency)} · Unpaid {formatAccountingPrice(ag.unpaidIDR, currency)}
                              </div>
                            </div>
                            <div className="text-right shrink-0">
                              <div className="text-sm font-bold text-slate-950">
                                {formatAccountingPrice(ag.grossIDR, currency)}
                              </div>
                              <div className="text-[11px] font-semibold text-[#0F766E]">
                                Comm: {formatAccountingPrice(ag.commissionIDR, currency)}
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    )
                  )}

                  {accountingDetailTab === 'pos' && (
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div className="rounded-xl border border-slate-200 p-4">
                        <div className="text-xs font-semibold text-slate-500">All POS Sales</div>
                        <div className="text-lg font-bold text-emerald-700 mt-1">
                          {formatAccountingPrice(totalPosAllIDR, currency)}
                        </div>
                        <div className="text-xs text-slate-500 mt-1">{accountingFeed.posOrderCount} order(s)</div>
                      </div>
                      <div className="rounded-xl border border-slate-200 p-4">
                        <div className="text-xs font-semibold text-slate-500">Today POS</div>
                        <div className="text-lg font-bold text-slate-950 mt-1">
                          {formatAccountingPrice(todayPosIDR, currency)}
                        </div>
                        <div className="text-xs text-slate-500 mt-1">F&amp;B &amp; Counter</div>
                      </div>
                      <div className="rounded-xl border border-slate-200 p-4">
                        <div className="text-xs font-semibold text-slate-500">Today Field Add-Ons</div>
                        <div className="text-lg font-bold text-slate-950 mt-1">
                          {formatAccountingPrice(todayAddOnIDR, currency)}
                        </div>
                        <div className="text-xs text-slate-500 mt-1">Added on location</div>
                      </div>
                    </div>
                  )}

                  {accountingDetailTab === 'expenses' && (
                    accountingFeed.expenseEntries.length === 0 ? (
                      <div className="rounded-xl border border-slate-200 bg-slate-50 py-10 px-4 text-center">
                        <p className="text-sm font-semibold text-slate-700">No global expenses recorded yet</p>
                        <p className="text-xs text-slate-500 mt-1">
                          Vendor bills, outgoing cash vouchers, and expense journals will appear here automatically.
                        </p>
                      </div>
                    ) : (
                      <div className="rounded-xl border border-slate-200 divide-y divide-slate-100 overflow-hidden">
                        {accountingFeed.expenseEntries.map((exp) => (
                          <div key={exp.id} className="p-3.5 flex items-center justify-between gap-3">
                            <div className="min-w-0">
                              <div className="text-sm font-bold text-slate-950 truncate">{exp.label}</div>
                              <div className="text-xs text-slate-500 mt-0.5">
                                {exp.category} {exp.date ? `· ${exp.date}` : ''}
                              </div>
                            </div>
                            <div className="text-sm font-bold text-rose-600 shrink-0">
                              {formatAccountingPrice(exp.amountIDR, currency)}
                            </div>
                          </div>
                        ))}
                      </div>
                    )
                  )}

                  {accountingDetailTab === 'deposits' && (
                    projectedActiveBands.length === 0 ? (
                      <div className="rounded-xl border border-slate-200 bg-slate-50 py-10 px-4 text-center">
                        <p className="text-sm font-semibold text-slate-700">No active bands holding deposit balances</p>
                        <p className="text-xs text-slate-500 mt-1">
                          Unspent refundable wristband balances appear here while guests are active on site.
                        </p>
                      </div>
                    ) : (
                      <div className="rounded-xl border border-slate-200 divide-y divide-slate-100 overflow-hidden">
                        {projectedActiveBands.map((band) => {
                          const pts = getBandCoinBalance(band);
                          return (
                            <div key={band.id} className="p-3.5 flex items-center justify-between gap-3">
                              <div className="min-w-0">
                                <div className="text-sm font-bold text-slate-950 truncate">
                                  {band.guestName || 'Guest'}
                                </div>
                                <div className="text-xs text-slate-500 mt-0.5">
                                  {(band as any).bandCode || band.uid} · {band.tourTitle || 'Tour Guest'}
                                </div>
                              </div>
                              <div className="text-right shrink-0">
                                <div className="text-sm font-bold text-[#0F766E]">
                                  {formatAccountingPrice(pts * NFC_COIN_VALUE_IDR, currency)}
                                </div>
                                <div className="text-[11px] text-slate-500">{pts.toLocaleString()} pts</div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )
                  )}
                </div>

                <div className="px-6 py-4 border-t border-slate-200 bg-slate-50 flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setAccountingDetailTab(null)}
                    className="px-3.5 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-800 cursor-pointer"
                  >
                    Close
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const target = meta.ctaTarget;
                      setAccountingDetailTab(null);
                      onNavigate(target);
                    }}
                    className="px-4 py-2 rounded-lg bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                  >
                    <span>{meta.ctaLabel}</span>
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </div>
          );
        })()}
      </div>
    );
  }

  // =========================================================================
  // 4. SUPERADMIN (BOSS) EXECUTIVE BUSINESS SUMMARY DASHBOARD
  // =========================================================================
  if (effectiveRole === 'boss') {
    return (
      <>
        {sharedBanners}
        <SuperadminBusinessDashboard
          bookings={bookings}
          tours={tours}
          users={users}
          wristbands={wristbands}
          projectedActiveBands={projectedActiveBands}
          pendingDeleteRequests={pendingDeleteRequests}
          ops={ops}
          currency={currency}
          todayPosIDR={todayPosIDR}
          todayTopUpIDR={todayTopUpIDR}
          todayAddOnIDR={todayAddOnIDR}
          warehouseStats={warehouseStats}
          lowStockItems={lowStockItems}
          onNavigate={onNavigate}
          onOpenClassicSummary={onOpenClassicSummary}
          onOpenCheckoutPicker={() => setShowCheckoutPicker(true)}
        />
        {sharedCheckoutModals}
      </>
    );
  }

  // =========================================================================
  // 5. OPERATIONAL DASHBOARD (MANAGER · SLEEK BENTO · WORKSPACE · SCHEDULED)
  // =========================================================================
  const tomorrowDateObj = new Date();
  tomorrowDateObj.setDate(tomorrowDateObj.getDate() + 1);
  const tomorrowYmdStr = toLocalYmd(tomorrowDateObj);
  const tomorrowBookingsCount = bookings.filter(
    (b) =>
      b.status !== 'cancelled' &&
      !isSimulatedBookingRecord(b) &&
      (b.date || '').slice(0, 10) === tomorrowYmdStr
  ).length;

  const todayShortLabel = new Date().toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
  });
  const startSparkDateObj = new Date();
  startSparkDateObj.setDate(startSparkDateObj.getDate() - 6);
  const startSparkLabel = startSparkDateObj.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
  });
  const endSparkDateObj = new Date();
  endSparkDateObj.setDate(endSparkDateObj.getDate() + 6);
  const endSparkLabel = endSparkDateObj.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
  });

  const inQueueCount = ops.allPendingBands.length;
  const scheduledList =
    ops.todayArrivals.length > 0 ? ops.todayArrivals : ops.allPendingBands;

  const workspaceItems = [
    {
      id: 'bookings',
      label: 'Booking & Pair',
      icon: CalendarCheck,
      onClick: () => onNavigate('bookings'),
    },
    {
      id: 'write',
      label: 'Write Band',
      icon: Sparkles,
      onClick: () => onNavigate('nfc-write'),
    },
    {
      id: 'redeem',
      label: 'Redeem & Scan',
      icon: ScanLine,
      onClick: () => onNavigate('nfc-station'),
    },
    {
      id: 'calendar',
      label: 'Calendar',
      icon: Calendar,
      onClick: () => onNavigate('schedule'),
    },
    {
      id: 'tours',
      label: 'Tours & Products',
      icon: Package,
      onClick: () => onNavigate('all-tours'),
    },
    {
      id: 'bands',
      label: 'Band Stock',
      icon: Radio,
      onClick: () => onNavigate('nfc-bands'),
    },
    {
      id: 'collect',
      label: 'Collect & Return',
      icon: RotateCcw,
      onClick: () => setShowCheckoutPicker(true),
    },
    {
      id: 'system',
      label: 'System Stats',
      icon: BarChart3,
      onClick: () => onNavigate('analytics'),
    },
  ];

  return (
    <div className="max-w-5xl mx-auto space-y-5 tabular-nums">
      {sharedBanners}

      {/* CARD 1: Today · CasplaBali.com (Socmatix Hero Bento Card: Booking Summary, Revenue Summary & Band Summary) */}
      <section className="bg-white border border-[#EBE9E2] rounded-[24px] p-6 sm:p-7 shadow-2xs space-y-5">
        <div className="flex items-center justify-between gap-3">
          <h1 className="text-[22px] sm:text-2xl font-bold tracking-tight text-slate-950">
            <span className="text-slate-400 font-semibold">Today · </span>
            CasplaBali.com
          </h1>
          <button
            type="button"
            onClick={() => onNavigate('schedule')}
            className="text-xs font-semibold text-slate-600 hover:text-slate-950 inline-flex items-center gap-1 cursor-pointer transition-colors"
          >
            <span>{todayShortLabel}</span>
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Hero Bento Grid: Booking Summary (Left) + Revenue Summary (Middle) + Band Summary (Right) */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* 1. Booking Summary & Queue + Sparkline */}
          <div
            onClick={() => onNavigate('bookings')}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') onNavigate('bookings');
            }}
            className="lg:col-span-5 bg-[#EEEDE8] hover:bg-[#E7E5DF] transition-colors rounded-[20px] p-6 flex flex-col justify-between min-h-[248px] cursor-pointer text-left"
          >
            <div>
              <div className="flex items-center justify-between gap-2">
                <p className="text-[13px] font-semibold text-slate-600">Booking summary</p>
                <span className="text-xs font-semibold text-[#0F766E]">
                  {ops.todayArrivals.length} today · {tomorrowBookingsCount} tomorrow
                </span>
              </div>
              <div className="text-4xl font-bold text-slate-950 tracking-tight mt-1.5">
                {ops.totalBookingsCount}
              </div>
              <p className="text-xs font-medium text-slate-600 mt-1">
                {ops.confirmedBookingsCount} confirmed · {ops.pendingBookingsCount} pending ·{' '}
                {ops.totalPaxCount} total guests ({ops.todayGuests} today)
              </p>
              <p className="text-xs font-semibold text-slate-500 mt-1">
                {inQueueCount} unwritten in queue · {ops.unredeemedBookingsCount} awaiting field redeem
              </p>
            </div>

            {/* Clean Teal Step/Area Sparkline with Start & End Date Labels */}
            <div className="pt-5 space-y-1">
              <div className="w-full h-14 flex items-end justify-center px-3">
                <svg
                  viewBox="0 0 220 52"
                  className="w-full h-full overflow-visible"
                  aria-hidden="true"
                >
                  <defs>
                    <linearGradient id="casplaQueueFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#0F766E" stopOpacity="0.22" />
                      <stop offset="100%" stopColor="#0F766E" stopOpacity="0.0" />
                    </linearGradient>
                  </defs>
                  <path
                    d="M 10 26 L 35 18 L 65 24 L 85 24 L 110 34 L 135 34 L 160 40 L 210 40 L 210 50 L 10 50 Z"
                    fill="url(#casplaQueueFill)"
                  />
                  <path
                    d="M 10 26 L 35 18 L 65 24 L 85 24 L 110 34 L 135 34 L 160 40 L 210 40"
                    fill="none"
                    stroke="#0F766E"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </div>
              <div className="flex items-center justify-between text-[11px] font-medium text-slate-500 pt-1">
                <span>{startSparkLabel}</span>
                <span>{endSparkLabel}</span>
              </div>
            </div>
          </div>

          {/* 2. Revenue Summary Bento Card */}
          <div
            onClick={() => onNavigate('plugin-accounting')}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') onNavigate('plugin-accounting');
            }}
            className="lg:col-span-4 bg-[#EEEDE8] hover:bg-[#E7E5DF] transition-colors rounded-[20px] p-6 flex flex-col justify-between min-h-[248px] cursor-pointer text-left"
          >
            <div>
              <div className="flex items-center justify-between gap-2">
                <p className="text-[13px] font-semibold text-slate-600">Revenue summary</p>
                <span className="text-xs font-semibold text-emerald-700">Live Ledger</span>
              </div>
              <div className="text-2xl sm:text-3xl font-bold text-slate-950 tracking-tight mt-1.5 truncate">
                {formatAccountingPrice(ops.totalGrossRevenueIDR, currency)}
              </div>
              <p className="text-xs font-medium text-slate-500 mt-1">
                Today: {formatAccountingPrice(ops.todayGrossRevenueIDR + todayPosIDR + todayAddOnIDR, currency)}
              </p>
            </div>

            <div className="pt-4 mt-3 border-t border-[#DFDDD5] space-y-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-slate-600">Earned (Redeemed)</span>
                <span className="font-bold text-emerald-700">
                  {formatAccountingPrice(ops.earnedRevenueIDR, currency)}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-slate-600">Pending Scan</span>
                <span className="font-bold text-slate-900">
                  {formatAccountingPrice(ops.pendingRevenueIDR, currency)}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-slate-600">On-Site POS &amp; Top-Up</span>
                <span className="font-bold text-[#0F766E]">
                  {formatAccountingPrice(todayPosIDR + todayTopUpIDR + todayAddOnIDR, currency)}
                </span>
              </div>
            </div>
          </div>

          {/* 3. Right Stacked Bento Tiles: Active Bands & Due Today */}
          <div className="lg:col-span-3 flex flex-col gap-4">
            <div
              onClick={() => onNavigate('nfc-bands')}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') onNavigate('nfc-bands');
              }}
              className="bg-[#EEEDE8] hover:bg-[#E7E5DF] transition-colors rounded-[20px] p-5 flex-1 flex flex-col justify-center cursor-pointer text-left min-h-[116px]"
            >
              <p className="text-[13px] font-semibold text-slate-600">Band summary</p>
              <div className="text-3xl font-bold text-slate-950 tracking-tight mt-1">
                {projectedActiveBands.length}
              </div>
              <p className="text-xs font-medium text-slate-500 mt-1">
                {ops.todayRedeemedBands} redeemed · {warehouseStats.cleaning} needs clear
              </p>
              <p className="text-[11px] font-semibold text-[#0F766E] mt-0.5 truncate">
                {ops.activeCoinsTotal.toLocaleString()} coins ({formatAccountingPrice(ops.activeCoinLiabilityIDR, currency)})
              </p>
            </div>

            <div
              onClick={() => onNavigate('schedule')}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') onNavigate('schedule');
              }}
              className="bg-[#EEEDE8] hover:bg-[#E7E5DF] transition-colors rounded-[20px] p-5 flex-1 flex flex-col justify-center cursor-pointer text-left min-h-[116px]"
            >
              <p className="text-[13px] font-semibold text-slate-600">Due today</p>
              <div className="text-3xl font-bold text-slate-950 tracking-tight mt-1">
                {ops.todayArrivals.length}
              </div>
              <p className="text-xs font-medium text-slate-500 mt-1">
                {ops.todayGuests} guests today · {tomorrowBookingsCount} tomorrow
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* CARD 2: Workspace (Socmatix 4x2 Minimal Icon Grid) */}
      <section className="bg-white border border-[#EBE9E2] rounded-[24px] p-6 sm:p-7 shadow-2xs space-y-6">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-[17px] font-bold text-slate-950 tracking-tight">
            Workspace
          </h2>
          <button
            type="button"
            onClick={() =>
              onOpenClassicSummary ? onOpenClassicSummary() : onNavigate('analytics')
            }
            className="text-xs font-semibold text-slate-600 hover:text-slate-950 inline-flex items-center gap-1 cursor-pointer transition-colors"
          >
            <span>System Overview</span>
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-y-6 gap-x-4 py-1">
          {workspaceItems.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={item.onClick}
                className="group flex flex-col items-center justify-center gap-2 py-2.5 px-3 rounded-2xl hover:bg-[#F3F2EE] transition-colors cursor-pointer"
              >
                <div className="h-10 w-10 rounded-xl flex items-center justify-center text-slate-800 group-hover:text-slate-950 transition-colors">
                  <Icon className="h-[22px] w-[22px] stroke-[1.8]" />
                </div>
                <span className="text-[13px] font-semibold text-slate-800 group-hover:text-slate-950 text-center">
                  {item.label}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      {/* CARD 3: Scheduled (Clean Departure & Unwritten Band Queue) */}
      <section className="bg-white border border-[#EBE9E2] rounded-[24px] p-6 sm:p-7 shadow-2xs space-y-4">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-[17px] font-bold text-slate-950 tracking-tight">
            Scheduled
          </h2>
          <button
            type="button"
            onClick={() => onNavigate('schedule')}
            className="text-xs font-semibold text-slate-600 hover:text-slate-950 inline-flex items-center gap-1 cursor-pointer transition-colors"
          >
            <span>Calendar</span>
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>

        {scheduledList.length === 0 ? (
          <div className="rounded-2xl bg-[#F3F2EE] px-5 py-8 text-center">
            <p className="text-sm font-semibold text-slate-700">
              All scheduled bookings are paired and ready.
            </p>
            <p className="text-xs text-slate-500 mt-1">
              New bookings and unwritten wristbands will appear here automatically.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-[#EBE9E2]">
            {scheduledList.slice(0, 6).map((item) => (
              <div
                key={item.booking.id}
                className="py-3.5 first:pt-1 last:pb-1 flex flex-wrap items-center justify-between gap-3"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-bold text-slate-950 truncate">
                      {item.booking.customerData?.fullName || 'Guest'}
                    </span>
                    <span className="text-xs font-mono font-semibold text-slate-400 shrink-0">
                      #{item.booking.id.slice(-6).toUpperCase()}
                    </span>
                  </div>
                  <div className="text-xs font-medium text-slate-500 truncate mt-0.5">
                    {item.booking.tourTitle || 'Tour'} · {item.booking.date} · {item.pax}{' '}
                    {item.pax === 1 ? 'guest' : 'guests'}
                  </div>
                </div>

                <div className="flex items-center gap-3 shrink-0">
                  <span
                    className={cn(
                      'inline-flex items-center gap-1.5 text-xs font-semibold',
                      item.needsBand ? 'text-red-600' : 'text-emerald-700'
                    )}
                  >
                    <span
                      className={cn(
                        'h-1.5 w-1.5 rounded-full',
                        item.needsBand ? 'bg-red-500' : 'bg-emerald-500'
                      )}
                    />
                    <span>
                      {item.needsBand
                        ? `Unwritten (${item.written}/${item.required})`
                        : `Written (${item.written}/${item.required})`}
                    </span>
                  </span>

                  <button
                    type="button"
                    onClick={() => onNavigate('bookings', { bookingId: item.booking.id })}
                    className={cn(
                      'px-3.5 py-1.5 rounded-full text-xs font-semibold cursor-pointer transition-colors',
                      item.needsBand
                        ? 'bg-slate-950 hover:bg-slate-800 text-white'
                        : 'bg-[#F3F2EE] hover:bg-[#EAE8E1] text-slate-800'
                    )}
                  >
                    {item.needsBand ? '+ Write Band' : 'Manage'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {sharedCheckoutModals}
    </div>
  );
}
