import React, { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  addDoc,
  collection,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import {
  ArrowLeft,
  Calendar,
  CheckCircle2,
  History,
  PenTool,
  Radio,
  RefreshCw,
  ScanLine,
  Tag,
  Trash2,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { auth, db } from '../lib/firebase';
import { useAuth } from '../lib/AuthContext';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { PWAInstallButton } from '../components/PWAInstallButton';
import { OfflineIndicator } from '../components/OfflineIndicator';
import { Booking } from '../types';
import { issueRfidAndSyncBookingToLedger } from '../plugins/PluginContext';
import { cn } from '../lib/utils';
import {
  detectDeviceNfcCapabilities,
  loadOfflineNfcQueue,
  loadScanHistory,
  NfcScanLogEntry,
  OfflineNfcQueueItem,
  saveOfflineNfcQueue,
  saveScanHistory,
} from '../lib/nfcEngine';
import NfcWriteView from '../components/Admin/NfcWriteView';
import NfcReadView from '../components/Admin/NfcReadView';
import NfcBandInventoryView from '../components/Admin/NfcBandInventoryView';
import NfcScanActivityView from '../components/Admin/NfcScanActivityView';
import DeleteRequestModal, { DeleteRequestTarget } from '../components/Admin/DeleteRequestModal';
import {
  StoredWristbandDoc,
  getNfcDateKey,
  getNfcMonthKey,
} from '../components/Admin/nfcHubHelpers';
import { isStaffDashboardRole, normalizeRole } from '../lib/rbac';

type StudioTab = 'read' | 'write' | 'bands' | 'activity' | 'history';

export default function NfcStudio() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { user, profile } = useAuth();
  const effectiveRole = normalizeRole(profile?.role, user?.email);
  const isOnline = useOnlineStatus();
  const capabilities = useMemo(() => detectDeviceNfcCapabilities(), []);
  const [pendingDeleteTarget, setPendingDeleteTarget] = useState<DeleteRequestTarget | null>(null);

  const [activeTab, setActiveTab] = useState<StudioTab>(() => {
    if (typeof window !== 'undefined') {
      const t = new URLSearchParams(window.location.search).get('tab');
      if (t === 'write' || t === 'history' || t === 'read' || t === 'bands' || t === 'activity') return t;
    }
    return 'read';
  });

  const [bookings, setBookings] = useState<Booking[]>([]);
  const [wristbands, setWristbands] = useState<StoredWristbandDoc[]>([]);
  const [soundEnabled, setSoundEnabled] = useState(true);

  const [history, setHistory] = useState<NfcScanLogEntry[]>(() => loadScanHistory());
  const [offlineQueue, setOfflineQueue] = useState<OfflineNfcQueueItem[]>(() =>
    loadOfflineNfcQueue()
  );
  const [historySearch, setHistorySearch] = useState('');
  const [isSyncingQueue, setIsSyncingQueue] = useState(false);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);

  const initialBandParam =
    searchParams.get('band') || searchParams.get('bbid') || undefined;
  const parsedBandParam = useMemo(() => {
    if (!initialBandParam) return null;
    const m = initialBandParam.match(/^(.*)-(A\d+|C\d+)$/i);
    return m ? { bookingId: m[1], suffix: m[2].toUpperCase(), bandBookingId: initialBandParam } : null;
  }, [initialBandParam]);

  const initialBookingId =
    searchParams.get('bid') || searchParams.get('b') || parsedBandParam?.bookingId || undefined;
  const initialSuffix =
    (searchParams.get('s') || searchParams.get('suffix') || parsedBandParam?.suffix || '')
      .toUpperCase() || undefined;
  const initialUid = searchParams.get('uid') || undefined;
  const initialCustomerId = searchParams.get('cid') || undefined;
  const initialSlotIndex = useMemo(() => {
    const raw = Number(searchParams.get('g') || searchParams.get('slot') || '1');
    return Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : 1;
  }, [searchParams]);

  const [writeBookingId, setWriteBookingId] = useState<string | undefined>(
    initialBookingId
  );
  const [writePhysicalBandId, setWritePhysicalBandId] = useState<string | undefined>(undefined);
  const [readUidOverride, setReadUidOverride] = useState<string | undefined>(initialUid);

  useEffect(() => {
    const tabParam = searchParams.get('tab');
    if (tabParam === 'write' || tabParam === 'history' || tabParam === 'read' || tabParam === 'bands' || tabParam === 'activity') {
      setActiveTab(tabParam);
    }
    if (initialBookingId) {
      setWriteBookingId(initialBookingId);
    }
    if (initialUid) {
      setReadUidOverride(initialUid);
    }
  }, [searchParams, initialBookingId, initialUid]);

  // Live Firestore subscriptions (1,000+ scans/day scale, synced with Admin across all roles)
  useEffect(() => {
    const unsubBands = onSnapshot(
      query(collection(db, 'rfid_wristbands'), limit(1500)),
      (snap) => {
        setWristbands(
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<StoredWristbandDoc, 'id'>),
          }))
        );
      },
      (err) => console.warn('[NfcStudio] rfid_wristbands notice:', err.message)
    );

    const unsubBookings = onSnapshot(
      query(collection(db, 'bookings'), limit(1000)),
      (snap) => {
        const list = snap.docs.map((d) => ({
          ...(d.data() as Omit<Booking, 'id'>),
          id: d.id,
        }));
        list.sort((a, b) => {
          const ta = a.createdAt?.seconds
            ? a.createdAt.seconds * 1000
            : new Date(a.createdAt || a.date || 0).getTime();
          const tb = b.createdAt?.seconds
            ? b.createdAt.seconds * 1000
            : new Date(b.createdAt || b.date || 0).getTime();
          return tb - ta;
        });
        setBookings(list);
      },
      (err) => console.warn('[NfcStudio] bookings notice:', err.message)
    );

    return () => {
      unsubBands();
      unsubBookings();
    };
  }, [profile?.uid, profile?.role]);

  const refreshLocalLogs = () => {
    setHistory(loadScanHistory());
    setOfflineQueue(loadOfflineNfcQueue());
  };

  // Sync offline NFC operations back to Firestore
  const handleSyncOfflineQueue = async () => {
    const currentQueue = loadOfflineNfcQueue();
    if (!isOnline || currentQueue.length === 0 || isSyncingQueue) return;

    setIsSyncingQueue(true);
    const remaining: OfflineNfcQueueItem[] = [];
    let syncedCount = 0;

    for (const item of currentQueue) {
      try {
        if (item.action === 'pair_wristband' && item.payload.bookingSnapshot) {
          await issueRfidAndSyncBookingToLedger(item.payload.bookingSnapshot, {
            customRfidUid: item.uid,
            lockerNumber: item.payload.lockerNumber,
            pointsToAdd: Number(item.payload.pointsToAdd || 0),
            slotIndex: item.payload.slotIndex,
            slotLabel: item.payload.slotLabel,
            guestType: item.payload.guestType,
            bandSuffix: item.payload.bandSuffix,
            bandBookingId: item.payload.bandBookingId,
            totalSlots: item.payload.totalSlots,
            rfidWriteMethod: item.payload.method || 'web_nfc',
            markBandWritten: true,
          });
        } else if (item.action === 'redeem_activity' && item.payload.bandDocId) {
          await setDoc(
            doc(db, 'rfid_wristbands', item.payload.bandDocId),
            {
              entitlements: item.payload.updatedEntitlements,
              lastActionAt: item.createdAt,
              lastActionSummary: item.payload.summary || 'Activity Redeemed',
              updatedAt: serverTimestamp(),
            },
            { merge: true }
          );
        } else if (item.action === 'purchase_points' && item.bookingId) {
          const targetBandDocId =
            item.payload.bandDocId ||
            `rfid_${item.bookingId}-${item.payload.bandSuffix || 'A1'}`;
          await setDoc(
            doc(db, 'rfid_wristbands', targetBandDocId),
            {
              uid: item.uid,
              bookingId: item.bookingId,
              bandBookingId: item.payload.bandBookingId || `${item.bookingId}-${item.payload.bandSuffix || 'A1'}`,
              bandSuffix: item.payload.bandSuffix || 'A1',
              pointsBalance: item.payload.newBalance,
              lastActionAt: item.createdAt,
              lastActionSummary: `Purchased ${item.payload.itemName}`,
              updatedAt: serverTimestamp(),
            },
            { merge: true }
          );
          await addDoc(collection(db, 'nfc_transactions'), {
            dateTime: item.createdAt,
            dateKey: getNfcDateKey(item.createdAt),
            monthKey: getNfcMonthKey(item.createdAt),
            category: 'DEDUCT',
            gtCode: item.payload.gtCode || '',
            phone: item.payload.phone || '',
            nfcCardId: item.uid,
            bandDocId: targetBandDocId,
            bandBookingId: item.payload.bandBookingId || `${item.bookingId}-${item.payload.bandSuffix || 'A1'}`,
            bandSuffix: item.payload.bandSuffix || 'A1',
            bookingId: item.bookingId,
            slotIndex: Number(item.payload.slotIndex || 1),
            slotLabel: item.payload.slotLabel || '',
            guestName: item.payload.guestName || 'Guest',
            merchant: 'Caspla NFC Redeem & POS (Synced)',
            points: -Number(item.payload.pointsCost || 0),
            pointsAfter: item.payload.newBalance,
            gtRefNumber: `#${item.bookingId.slice(-8).toUpperCase()}`,
            status: 'SUCCESSFUL',
            remarks: `Menu Purchase: ${item.payload.itemName}`,
            staffName: item.payload.staffName || 'PWA Operator',
          });
        }

        await addDoc(collection(db, 'rfid_logs'), {
          uid: item.uid,
          bandDocId: item.payload.bandDocId || '',
          bandBookingId: item.payload.bandBookingId || '',
          bandSuffix: item.payload.bandSuffix || '',
          bookingId: item.bookingId || '',
          guestName: item.payload.guestName || 'Guest',
          checkpoint: 'Caspla NFC PWA (Synced)',
          actionType:
            item.action === 'pair_wristband'
              ? 'WRISTBAND_ENCODED'
              : item.action === 'purchase_points'
              ? 'POINTS_PURCHASE'
              : 'ACTIVITY_REDEEMED',
          entitlementName: item.payload.summary || 'Offline NFC Operation',
          amountDelta: item.payload.pointsCost ? -Number(item.payload.pointsCost) : 0,
          balanceAfter: item.payload.newBalance ?? 0,
          result: 'SUCCESS',
          timestamp: item.createdAt,
          dateKey: getNfcDateKey(item.createdAt),
          monthKey: getNfcMonthKey(item.createdAt),
          scannedBy: auth.currentUser?.email || 'PWA Operator',
        });
        syncedCount++;
      } catch (err) {
        console.warn('[NfcStudio] Queue item sync deferred:', err);
        remaining.push(item);
      }
    }

    setOfflineQueue(remaining);
    saveOfflineNfcQueue(remaining);
    setIsSyncingQueue(false);
    setSyncNotice(
      syncedCount > 0
        ? `Synced ${syncedCount} offline operation(s) to Firestore.`
        : null
    );
  };

  useEffect(() => {
    if (isOnline && offlineQueue.length > 0) {
      handleSyncOfflineQueue();
    }
  }, [isOnline]);

  const filteredHistory = useMemo(() => {
    const q = historySearch.trim().toLowerCase();
    if (!q) return history;
    return history.filter(
      (h) =>
        h.uid.toLowerCase().includes(q) ||
        h.summary.toLowerCase().includes(q) ||
        (h.casplaMeta?.bookingId || '').toLowerCase().includes(q)
    );
  }, [history, historySearch]);

  const switchTab = (next: StudioTab) => {
    setActiveTab(next);
    refreshLocalLogs();
    const nextParams = new URLSearchParams(searchParams);
    nextParams.set('tab', next);
    setSearchParams(nextParams, { replace: true });
  };

  return (
    <div className="min-h-screen bg-[#F4F6F8] text-slate-900 font-sans pb-16">
      <OfflineIndicator />

      {/* Top Navigation Bar — Tripbone Mobile Header Style */}
      <header className="sticky top-0 z-30 bg-[#F4F6F8]/95 backdrop-blur-sm border-b border-slate-200/70 px-4 sm:px-6 pt-3 pb-0">
        <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-3 pb-2.5">
          <div className="flex items-center gap-3">
            <Link
              to={isStaffDashboardRole(profile?.role, profile?.email) ? '/admin' : '/'}
              className="h-9 w-9 rounded-full border border-slate-200/80 bg-white hover:bg-slate-50 text-slate-800 shadow-2xs flex items-center justify-center transition-colors"
              title="Back to Admin"
            >
              <ArrowLeft className="h-4 w-4" />
            </Link>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-base font-bold text-slate-900 tracking-tight">
                  Caspla NFC Hub
                </h1>
              </div>
              <p className="text-[11px] text-slate-500">
                {capabilities.osLabel} ·{' '}
                {capabilities.supportsWebNfc
                  ? 'Web NFC Ready'
                  : 'QR / USB / Manual Mode'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {offlineQueue.length > 0 && (
              <button
                type="button"
                onClick={handleSyncOfflineQueue}
                disabled={!isOnline || isSyncingQueue}
                className="px-3 py-1.5 rounded-full bg-amber-50 border border-amber-200 text-amber-800 text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50 tabular-nums"
              >
                <RefreshCw
                  className={cn('h-3.5 w-3.5', isSyncingQueue && 'animate-spin')}
                />
                <span>Sync ({offlineQueue.length})</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setSoundEnabled((s) => !s)}
              className="h-9 w-9 rounded-full border border-slate-200/80 bg-white hover:bg-slate-50 text-slate-700 shadow-2xs flex items-center justify-center cursor-pointer"
              title={soundEnabled ? 'Mute scan beep' : 'Enable scan beep'}
            >
              {soundEnabled ? (
                <Volume2 className="h-4 w-4 text-emerald-700" />
              ) : (
                <VolumeX className="h-4 w-4 text-slate-400" />
              )}
            </button>

            <button
              type="button"
              onClick={() => switchTab('write')}
              className={cn(
                'inline-flex items-center gap-1 rounded-full px-3.5 py-1.5 text-xs font-semibold border shadow-2xs transition-colors cursor-pointer',
                activeTab === 'write'
                  ? 'bg-emerald-700 text-white border-emerald-700'
                  : 'bg-white text-slate-900 border-slate-200/80 hover:bg-slate-50'
              )}
            >
              <PenTool className="h-3 w-3" />
              <span>+ Write</span>
            </button>

            <span
              className={cn(
                'inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-full text-xs font-semibold border bg-white shadow-2xs',
                isOnline
                  ? 'text-emerald-700 border-slate-200/80'
                  : 'text-rose-700 border-rose-200'
              )}
            >
              {isOnline ? (
                <Wifi className="h-3.5 w-3.5" />
              ) : (
                <WifiOff className="h-3.5 w-3.5" />
              )}
              <span className="hidden sm:inline">{isOnline ? 'Online' : 'Offline'}</span>
            </span>

            <PWAInstallButton />
          </div>
        </div>

        {/* Sub-Navigation — Clean Underline Tabs */}
        <div className="max-w-7xl mx-auto flex items-center gap-5 border-t border-slate-200/60 overflow-x-auto">
          <button
            type="button"
            onClick={() => switchTab('read')}
            className={cn(
              'py-2.5 text-xs font-semibold inline-flex items-center gap-1.5 border-b-2 -mb-px transition-colors cursor-pointer whitespace-nowrap',
              activeTab === 'read'
                ? 'border-slate-900 text-slate-900'
                : 'border-transparent text-slate-400 hover:text-slate-700'
            )}
          >
            <ScanLine className="h-3.5 w-3.5" />
            <span>Read / Scan</span>
          </button>

          <button
            type="button"
            onClick={() => switchTab('write')}
            className={cn(
              'py-2.5 text-xs font-semibold inline-flex items-center gap-1.5 border-b-2 -mb-px transition-colors cursor-pointer whitespace-nowrap',
              activeTab === 'write'
                ? 'border-slate-900 text-slate-900'
                : 'border-transparent text-slate-400 hover:text-slate-700'
            )}
          >
            <PenTool className="h-3.5 w-3.5" />
            <span>Write Band</span>
          </button>

          <button
            type="button"
            onClick={() => switchTab('bands')}
            className={cn(
              'py-2.5 text-xs font-semibold inline-flex items-center gap-1.5 border-b-2 -mb-px transition-colors cursor-pointer whitespace-nowrap',
              activeTab === 'bands'
                ? 'border-slate-900 text-slate-900'
                : 'border-transparent text-slate-400 hover:text-slate-700'
            )}
          >
            <Tag className="h-3.5 w-3.5" />
            <span>Band Stock</span>
          </button>

          <button
            type="button"
            onClick={() => switchTab('activity')}
            className={cn(
              'py-2.5 text-xs font-semibold inline-flex items-center gap-1.5 border-b-2 -mb-px transition-colors cursor-pointer whitespace-nowrap',
              activeTab === 'activity'
                ? 'border-slate-900 text-slate-900'
                : 'border-transparent text-slate-400 hover:text-slate-700'
            )}
          >
            <Calendar className="h-3.5 w-3.5" />
            <span>Day / Month</span>
          </button>

          <button
            type="button"
            onClick={() => switchTab('history')}
            className={cn(
              'py-2.5 text-xs font-semibold inline-flex items-center gap-1.5 border-b-2 -mb-px transition-colors cursor-pointer whitespace-nowrap tabular-nums',
              activeTab === 'history'
                ? 'border-slate-900 text-slate-900'
                : 'border-transparent text-slate-400 hover:text-slate-700'
            )}
          >
            <History className="h-3.5 w-3.5" />
            <span>Device ({history.length})</span>
          </button>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-5">
        {syncNotice && (
          <div className="mb-4 p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs flex items-center justify-between gap-2">
            <span className="flex items-center gap-2 font-medium">
              <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
              {syncNotice}
            </span>
            <button
              type="button"
              onClick={() => setSyncNotice(null)}
              className="text-emerald-700 hover:underline font-semibold cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        )}

        {activeTab === 'read' && (
          <NfcReadView
            standalone
            effectiveRole={effectiveRole}
            bookings={bookings}
            wristbands={wristbands}
            initialBookingId={initialBookingId}
            initialSuffix={initialSuffix}
            initialUid={readUidOverride}
            initialCustomerId={initialCustomerId}
            initialSlotIndex={initialSlotIndex}
            isOnline={isOnline}
            soundEnabled={soundEnabled}
            onNavigateToWrite={(bookingId, uid) => {
              if (bookingId) setWriteBookingId(bookingId);
              if (uid) setWritePhysicalBandId(uid);
              switchTab('write');
            }}
            onOpenScanActivity={() => switchTab('activity')}
          />
        )}

        {activeTab === 'write' && (
          <NfcWriteView
            standalone
            bookings={bookings}
            wristbands={wristbands}
            initialBookingId={writeBookingId || initialBookingId}
            initialSlotIndex={initialSlotIndex}
            initialPhysicalBandId={writePhysicalBandId}
            isOnline={isOnline}
            soundEnabled={soundEnabled}
            onWriteRecorded={() => {
              setWritePhysicalBandId(undefined);
              refreshLocalLogs();
            }}
            onNavigateToRead={(bookingId, uid) => {
              if (uid || bookingId) setReadUidOverride(uid || bookingId);
              switchTab('read');
            }}
          />
        )}

        {activeTab === 'bands' && (
          <NfcBandInventoryView
            bookings={bookings}
            wristbands={wristbands}
            soundEnabled={soundEnabled}
            currentUserProfile={profile}
            onRequestDelete={(target) => setPendingDeleteTarget(target)}
            onAssignBandToWrite={(bandId) => {
              setWritePhysicalBandId(bandId);
              switchTab('write');
            }}
            onOpenBandInReader={(bandBookingIdOrUid) => {
              setReadUidOverride(bandBookingIdOrUid);
              switchTab('read');
            }}
          />
        )}

        {activeTab === 'activity' && (
          <NfcScanActivityView
            onOpenBandInReader={(uidOrBandBookingId) => {
              setReadUidOverride(uidOrBandBookingId);
              switchTab('read');
            }}
          />
        )}

        {activeTab === 'history' && (
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-200 pb-3">
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  Local Scan &amp; Write Logs
                </h2>
                <p className="text-xs text-slate-500">
                  Device activity history &amp; queued offline writes waiting for cloud sync.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={historySearch}
                  onChange={(e) => setHistorySearch(e.target.value)}
                  placeholder="Filter UID, booking, or action..."
                  className="bg-slate-50 border border-slate-200 rounded-lg px-3 py-1.5 text-xs outline-none focus:border-primary"
                />
                {history.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setHistory([]);
                      saveScanHistory([]);
                    }}
                    className="px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-rose-50 hover:text-rose-700 text-slate-600 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>Clear</span>
                  </button>
                )}
              </div>
            </div>

            {filteredHistory.length === 0 ? (
              <div className="py-10 text-center text-xs text-slate-400">
                No local NFC scan or write logs recorded on this device yet.
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {filteredHistory.map((item) => (
                  <div
                    key={item.id}
                    className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs tabular-nums"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span
                          className={cn(
                            'px-2 py-0.5 rounded font-semibold uppercase text-[10px] border',
                            item.direction === 'write'
                              ? 'bg-brand-soft text-primary-hover border-brand-border'
                              : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                          )}
                        >
                          {item.direction}
                        </span>
                        <span className="font-semibold text-slate-900 truncate">
                          {item.summary}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500 font-mono mt-0.5 truncate">
                        UID: {item.uid} · {item.transport} ·{' '}
                        {new Date(item.timestamp).toLocaleString()}
                      </div>
                    </div>
                    <span
                      className={cn(
                        'text-[11px] font-semibold shrink-0',
                        item.syncedToCloud ? 'text-emerald-600' : 'text-amber-600'
                      )}
                    >
                      {item.syncedToCloud ? 'Synced' : 'Queued'}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </main>

      <DeleteRequestModal
        target={pendingDeleteTarget}
        actorProfile={profile}
        onClose={() => setPendingDeleteTarget(null)}
      />
    </div>
  );
}
