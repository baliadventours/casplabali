import React, { useState, useEffect } from 'react';
import {
  doc,
  getDoc,
  onSnapshot,
  updateDoc,
  serverTimestamp,
  addDoc,
  collection,
} from 'firebase/firestore';
import { db, auth } from '../../lib/firebase';
import { escapeHtml } from '../../lib/security';
import { Booking } from '../../types';
import {
  usePlugins,
  RfidEntitlementItem,
  issueRfidAndSyncBookingToLedger,
  resolveCustomerIdFromBooking,
  normalizeBookingSourceLabel,
  recordNfcLedgerEvent,
} from '../../plugins/PluginContext';
import { formatPrice } from '../../lib/utils';
import { toIDR } from './Accounting/accountingTypes';
import {
  getBandCoinBalance,
  getNfcDateKey,
  getNfcMonthKey,
  idrToNfcCoins,
  NFC_COIN_VALUE_IDR,
} from './nfcHubHelpers';
import * as Icons from 'lucide-react';
import QRCode from 'react-qr-code';
import RfidHardwareWriterModal from './RfidHardwareWriterModal';

interface RfidBookingDetailModalProps {
  booking: Booking | null;
  isOpen: boolean;
  onClose: () => void;
}

export default function RfidBookingDetailModal({
  booking,
  isOpen,
  onClose,
}: RfidBookingDetailModalProps) {
  const { isPluginEnabled, togglePlugin } = usePlugins();

  const [wristbandData, setWristbandData] = useState<any>(null);
  const [resolvedBandDocId, setResolvedBandDocId] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [savingActionId, setSavingActionId] = useState<string | null>(null);
  const [isTopUpOpen, setIsTopUpOpen] = useState(false);
  const [topUpAmount, setTopUpAmount] = useState<number>(25);
  const [isAddingExtra, setIsAddingExtra] = useState(false);
  const [newExtraName, setNewExtraName] = useState('');
  const [newExtraCategory, setNewExtraCategory] = useState<'Activity' | 'Add-On' | 'Extra' | 'Meal' | 'Transport'>('Extra');
  const [copyFeedback, setCopyFeedback] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [isHardwareWriterOpen, setIsHardwareWriterOpen] = useState(false);

  const rfidEnabled = isPluginEnabled('rfid');

  // Compute deterministic fallback IDs if not present on booking object
  const computedCustomerId = booking
    ? (booking as any).customerId || resolveCustomerIdFromBooking(booking)
    : 'CUST-0000';
  const computedRfidUid = booking
    ? (booking as any).rfidUid ||
      `RFID-${booking.id.slice(0, 4).toUpperCase()}-${computedCustomerId.slice(-4)}`
    : 'RFID-0000-0000';

  // Listen to canonical per-band Firestore wristband doc (`rfid_{id}-A1` or fallback `rfid_{id}`)
  useEffect(() => {
    if (!isOpen || !booking) {
      setWristbandData(null);
      setResolvedBandDocId('');
      setLoading(true);
      return;
    }

    setLoading(true);
    let cancelled = false;
    let unsubscribe: (() => void) | null = null;

    (async () => {
      const perBandDocId = `rfid_${booking.id}-A1`;
      const legacyDocId = `rfid_${booking.id}`;
      let targetDocId = legacyDocId;

      try {
        const perBandSnap = await getDoc(doc(db, 'rfid_wristbands', perBandDocId));
        if (perBandSnap.exists()) {
          targetDocId = perBandDocId;
        }
      } catch {
        // fallback to legacy doc ID
      }
      if (cancelled) return;
      setResolvedBandDocId(targetDocId);

      const bandRef = doc(db, 'rfid_wristbands', targetDocId);
      unsubscribe = onSnapshot(
        bandRef,
        async (snap) => {
          if (snap.exists()) {
            setWristbandData({ id: snap.id, ...snap.data() });
            setLoading(false);
          } else {
            // If document doesn't exist yet, automatically generate it
            try {
              const result = await issueRfidAndSyncBookingToLedger(booking);
              setWristbandData({
                id: targetDocId,
                uid: result.rfidUid,
                customerId: result.customerId,
                bookingId: booking.id,
                bookingSource: normalizeBookingSourceLabel(booking.bookingSource, booking.paymentMethod),
                guestName: booking.customerData.fullName,
                guestEmail: booking.customerData.email,
                guestPhone: booking.customerData.phone,
                tourTitle: booking.tourTitle,
                packageName: booking.packageName || 'Standard',
                bookingDate: booking.date,
                paxCount: (booking.participants.adults || 1) + (booking.participants.children || 0),
                pointsBalance: 0,
                walletBalance: 0,
                lockerNumber: `L-${101 + (Math.abs(booking.id.charCodeAt(0) * 7) % 88)}`,
                waiverSigned: true,
                status: 'active',
                entitlements: result.entitlements,
                photoCount: 0,
                issuedAt: new Date().toISOString(),
              });
            } catch (err) {
              console.error('Error auto-issuing RFID wristband:', err);
            } finally {
              setLoading(false);
            }
          }
        },
        (error) => {
          console.error('Error listening to RFID wristband document:', error);
          setLoading(false);
        }
      );
    })();

    return () => {
      cancelled = true;
      if (unsubscribe) unsubscribe();
    };
  }, [isOpen, booking?.id]);

  if (!isOpen || !booking) return null;

  const activeEntitlements = (wristbandData?.entitlements || []) as RfidEntitlementItem[];
  const remainingCount = activeEntitlements.filter((e) => e.active).length;
  const totalCount = activeEntitlements.length;

  // Copy to clipboard helper
  const handleCopy = (text: string, label: string) => {
    navigator.clipboard.writeText(text);
    setCopyFeedback(label);
    setTimeout(() => setCopyFeedback(null), 2000);
  };

  // 1-Click Staff Scan: Mark activity inactive
  const handleScanActivity = async (item: RfidEntitlementItem) => {
    setSavingActionId(item.id);
    setActionNotice(null);
    try {
      const bandDocId = resolvedBandDocId || wristbandData?.id || `rfid_${booking.id}`;
      const nowIso = new Date().toISOString();
      const staffName = auth.currentUser?.displayName || auth.currentUser?.email || 'Operations Staff';

      const updatedEntitlements = activeEntitlements.map((e) => {
        if (e.id === item.id) {
          return {
            ...e,
            active: false,
            status: 'inactive' as const,
            scannedAt: nowIso,
            scannedBy: staffName,
          };
        }
        return e;
      });

      await updateDoc(doc(db, 'rfid_wristbands', bandDocId), {
        entitlements: updatedEntitlements,
        updatedAt: serverTimestamp(),
      });

      // Write audit log to rfid_logs
      try {
        await addDoc(collection(db, 'rfid_logs'), {
          uid: wristbandData?.uid || computedRfidUid,
          customerId: wristbandData?.customerId || computedCustomerId,
          bookingId: booking.id,
          guestName: booking.customerData.fullName,
          checkpoint: 'Staff On-Site Scan Terminal',
          actionType: 'ACTIVITY_REDEEMED',
          entitlementName: item.name,
          category: item.category,
          amountDelta: 0,
          balanceAfter: wristbandData?.walletBalance || 0,
          result: 'MARKED_INACTIVE',
          timestamp: nowIso,
          scannedBy: staffName,
        });
      } catch (logErr) {
        console.warn('Could not write to rfid_logs:', logErr);
      }

      setActionNotice(`✅ Scanned! "${item.name}" marked INACTIVE (Activity Taken).`);
    } catch (err) {
      console.error('Failed to scan activity:', err);
      alert('Error updating activity status. Please check permissions.');
    } finally {
      setSavingActionId(null);
    }
  };

  // Re-activate activity (if scanned by mistake)
  const handleReactivateActivity = async (item: RfidEntitlementItem) => {
    setSavingActionId(item.id);
    setActionNotice(null);
    try {
      const bandDocId = resolvedBandDocId || wristbandData?.id || `rfid_${booking.id}`;
      const updatedEntitlements = activeEntitlements.map((e) => {
        if (e.id === item.id) {
          return {
            ...e,
            active: true,
            status: 'active' as const,
            scannedAt: undefined,
            scannedBy: undefined,
          };
        }
        return e;
      });

      await updateDoc(doc(db, 'rfid_wristbands', bandDocId), {
        entitlements: updatedEntitlements,
        updatedAt: serverTimestamp(),
      });

      setActionNotice(`🔄 Re-activated "${item.name}". Ready for staff scan.`);
    } catch (err) {
      console.error('Failed to reactivate activity:', err);
      alert('Error updating activity.');
    } finally {
      setSavingActionId(null);
    }
  };

  // Add extra entitlement on the spot
  const handleAddExtraEntitlement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newExtraName.trim()) return;

    try {
      const bandDocId = resolvedBandDocId || wristbandData?.id || `rfid_${booking.id}`;
      const newItem: RfidEntitlementItem = {
        id: `extra-manual-${Date.now()}`,
        name: newExtraName.trim(),
        category: newExtraCategory,
        quantity: 1,
        active: true,
        status: 'active',
      };

      const updated = [...activeEntitlements, newItem];
      await updateDoc(doc(db, 'rfid_wristbands', bandDocId), {
        entitlements: updated,
        updatedAt: serverTimestamp(),
      });

      setNewExtraName('');
      setIsAddingExtra(false);
      setActionNotice(`✅ Added entitlement: "${newItem.name}".`);
    } catch (err) {
      console.error('Failed to add extra entitlement:', err);
      alert('Failed to add entitlement.');
    }
  };

  // Cashless Coin / Wallet Top-Up (synced to canonical pointsBalance, nfc_transactions & Cashless Float)
  const handleTopUpWallet = async (amount: number) => {
    if (amount <= 0) return;
    try {
      const bandDocId = resolvedBandDocId || wristbandData?.id || `rfid_${booking.id}`;
      const amountIDR = toIDR(amount);
      const addedCoins = idrToNfcCoins(amountIDR);
      const currentCoins = getBandCoinBalance(wristbandData);
      const nextCoins = currentCoins + addedCoins;
      const nextWalletIDR = nextCoins * NFC_COIN_VALUE_IDR;
      const nowIso = new Date().toISOString();
      const staff = auth.currentUser?.displayName || auth.currentUser?.email || 'Admin Desk';
      const bandCode =
        wristbandData?.bandCode || `#${booking.id.slice(-6).toUpperCase()}-A1`;

      await updateDoc(doc(db, 'rfid_wristbands', bandDocId), {
        pointsBalance: nextCoins,
        walletBalance: nextWalletIDR,
        lastActionAt: nowIso,
        lastActionSummary: `Top-Up +${addedCoins} coins`,
        updatedAt: serverTimestamp(),
      });

      await addDoc(collection(db, 'nfc_transactions'), {
        dateTime: nowIso,
        dateKey: getNfcDateKey(nowIso),
        monthKey: getNfcMonthKey(nowIso),
        category: 'MANUAL_TOPUP',
        gtCode: wristbandData?.gtCode || (booking as any).gtCode || '',
        phone: booking.customerData.phone || '',
        nfcCardId: wristbandData?.uid || computedRfidUid,
        bandDocId,
        bandBookingId: wristbandData?.bandBookingId || `${booking.id}-A1`,
        bandCode,
        bookingId: booking.id,
        guestName: booking.customerData.fullName,
        merchant: 'Booking Detail Top-Up',
        points: addedCoins,
        pointsAfter: nextCoins,
        gtRefNumber: bandCode,
        status: 'SUCCESSFUL',
        remarks: `Top-up +${addedCoins.toLocaleString()} Coins (${formatPrice(amount)})`,
        staffName: staff,
      });

      await recordNfcLedgerEvent({
        id: `nfc_topup_${booking.id}_${Date.now()}`,
        bookingId: booking.id,
        bandCode,
        guestName: booking.customerData.fullName,
        kind: 'topup',
        amountIDR: addedCoins * NFC_COIN_VALUE_IDR,
        description: `NFC Coin Top-Up: ${booking.customerData.fullName} (+${addedCoins.toLocaleString()} Coins)`,
      });

      setIsTopUpOpen(false);
      setActionNotice(
        `Topped up +${addedCoins.toLocaleString()} Coins. New balance: ${nextCoins.toLocaleString()} Coins.`
      );
    } catch (err) {
      console.error('Failed to top up wallet:', err);
      setActionNotice('Error updating wristband coin balance.');
    }
  };

  // Fastboat Bali -> Nusa Penida Depart Redemption
  const handleToggleFastboatDepart = async () => {
    try {
      const bandDocId = resolvedBandDocId || wristbandData?.id || `rfid_${booking.id}`;
      const current = wristbandData?.fastboatDepartStatus || (booking as any).fastboatDepartStatus || 'valid';
      const nextStatus = current === 'redeemed' ? 'valid' : 'redeemed';
      const nowIso = new Date().toISOString();
      const staffName = auth.currentUser?.displayName || auth.currentUser?.email || 'Pier Gate Staff';
      const bandCode =
        wristbandData?.bandCode || `#${booking.id.slice(-6).toUpperCase()}-A1`;
      const currentCoins = getBandCoinBalance(wristbandData);

      const updatePayload: any = {
        fastboatDepartStatus: nextStatus,
        fastboatDepartRedeemedAt: nextStatus === 'redeemed' ? nowIso : null,
        updatedAt: serverTimestamp(),
      };

      await updateDoc(doc(db, 'rfid_wristbands', bandDocId), updatePayload);
      try {
        await updateDoc(doc(db, 'bookings', booking.id), updatePayload);
      } catch (bErr) {
        console.warn('Booking fastboat update notice:', bErr);
      }

      // Log gate transaction to canonical `nfc_transactions`
      try {
        await addDoc(collection(db, 'nfc_transactions'), {
          dateTime: nowIso,
          dateKey: getNfcDateKey(nowIso),
          monthKey: getNfcMonthKey(nowIso),
          category: 'FASTBOAT_DEPART',
          gtCode: wristbandData?.gtCode || (booking as any).gtCode || '',
          phone: booking.customerData.phone || '',
          nfcCardId: wristbandData?.uid || computedRfidUid,
          bandDocId,
          bandBookingId: wristbandData?.bandBookingId || `${booking.id}-A1`,
          bandCode,
          bookingId: booking.id,
          guestName: booking.customerData.fullName,
          merchant: 'Fastboat Pier Gate (Sanur -> Penida)',
          points: 0,
          pointsAfter: currentCoins,
          gtRefNumber: bandCode,
          status: nextStatus === 'redeemed' ? 'SUCCESSFUL' : 'RESET',
          remarks: `Fastboat Bali -> Nusa Penida (${nextStatus.toUpperCase()})`,
          staffName,
        });
      } catch (logErr) {
        console.warn('Fastboat gate log error:', logErr);
      }

      setActionNotice(
        nextStatus === 'redeemed'
          ? 'Fastboat Bali -> Penida marked REDEEMED! Boarding Pass Issued.'
          : 'Fastboat Bali -> Penida reset to VALID.'
      );
    } catch (err) {
      console.error('Failed to toggle Fastboat depart status:', err);
      setActionNotice('Error updating Fastboat departure status.');
    }
  };

  // Fastboat Nusa Penida -> Bali Return Redemption
  const handleToggleFastboatReturn = async () => {
    try {
      const bandDocId = resolvedBandDocId || wristbandData?.id || `rfid_${booking.id}`;
      const current = wristbandData?.fastboatReturnStatus || (booking as any).fastboatReturnStatus || 'valid';
      const nextStatus = current === 'redeemed' ? 'valid' : 'redeemed';
      const nowIso = new Date().toISOString();
      const staffName = auth.currentUser?.displayName || auth.currentUser?.email || 'Pier Gate Staff';
      const bandCode =
        wristbandData?.bandCode || `#${booking.id.slice(-6).toUpperCase()}-A1`;
      const currentCoins = getBandCoinBalance(wristbandData);

      const updatePayload: any = {
        fastboatReturnStatus: nextStatus,
        fastboatReturnRedeemedAt: nextStatus === 'redeemed' ? nowIso : null,
        updatedAt: serverTimestamp(),
      };

      await updateDoc(doc(db, 'rfid_wristbands', bandDocId), updatePayload);
      try {
        await updateDoc(doc(db, 'bookings', booking.id), updatePayload);
      } catch (bErr) {
        console.warn('Booking fastboat return update notice:', bErr);
      }

      // Log gate transaction to canonical `nfc_transactions`
      try {
        await addDoc(collection(db, 'nfc_transactions'), {
          dateTime: nowIso,
          dateKey: getNfcDateKey(nowIso),
          monthKey: getNfcMonthKey(nowIso),
          category: 'FASTBOAT_RETURN',
          gtCode: wristbandData?.gtCode || (booking as any).gtCode || '',
          phone: booking.customerData.phone || '',
          nfcCardId: wristbandData?.uid || computedRfidUid,
          bandDocId,
          bandBookingId: wristbandData?.bandBookingId || `${booking.id}-A1`,
          bandCode,
          bookingId: booking.id,
          guestName: booking.customerData.fullName,
          merchant: 'Fastboat Pier Gate (Penida -> Sanur)',
          points: 0,
          pointsAfter: currentCoins,
          gtRefNumber: bandCode,
          status: nextStatus === 'redeemed' ? 'SUCCESSFUL' : 'RESET',
          remarks: `Fastboat Nusa Penida -> Bali (${nextStatus.toUpperCase()})`,
          staffName,
        });
      } catch (logErr) {
        console.warn('Fastboat gate return log error:', logErr);
      }

      setActionNotice(
        nextStatus === 'redeemed'
          ? 'Fastboat Penida -> Bali marked REDEEMED! Return Boarding Pass Issued.'
          : 'Fastboat Penida -> Bali reset to VALID.'
      );
    } catch (err) {
      console.error('Failed to toggle Fastboat return status:', err);
      setActionNotice('Error updating Fastboat return status.');
    }
  };

  // Thermal print wristband pass
  const handlePrintWristbandPass = () => {
    const printWindow = window.open('', '_blank');
    if (!printWindow) return;

    const rfidCode = wristbandData?.uid || computedRfidUid;
    const custId = wristbandData?.customerId || computedCustomerId;
    const entitlementsHtml = activeEntitlements
      .map(
        (item) => `
        <div style="display:flex; justify-content:space-between; padding:4px 0; border-bottom:1px dashed #ccc; font-size:11px;">
          <span>${item.category === 'Meal' ? '🍽️' : item.category === 'Add-On' ? '✨' : '🎟️'} <strong>${escapeHtml(item.name)}</strong></span>
          <span style="font-weight:bold; color:${item.active ? '#16a34a' : '#94a3b8'};">${item.active ? 'VALID' : 'USED'}</span>
        </div>`
      )
      .join('');

    printWindow.document.write(`
      <html>
        <head>
          <title>RFID PASS - ${escapeHtml(rfidCode)}</title>
          <style>
            body { font-family: monospace; width: 300px; padding: 15px; margin: 0 auto; color: #111; }
            .header { text-align: center; border-bottom: 2px solid #000; padding-bottom: 8px; margin-bottom: 10px; }
            .rfid-box { background: #f1f5f9; padding: 8px; text-align: center; border-radius: 4px; font-weight: 900; font-size: 14px; margin: 8px 0; letter-spacing: 1px; }
            .qr-center { text-align: center; margin: 12px 0; }
            .meta { font-size: 11px; margin-bottom: 8px; }
          </style>
        </head>
        <body>
          <div class="header">
            <h2 style="margin:0; font-size:16px;">BALI ADVENTURE TOURS</h2>
            <p style="margin:2px 0; font-size:10px;">SMART RFID WRISTBAND PASS</p>
          </div>
          <div class="rfid-box">${escapeHtml(rfidCode)}</div>
          <div class="meta">
            <div><strong>Guest:</strong> ${escapeHtml(booking.customerData.fullName)}</div>
            <div><strong>Cust ID:</strong> ${escapeHtml(custId)}</div>
            <div><strong>Booking:</strong> #${escapeHtml(booking.id.slice(-8).toUpperCase())}</div>
            <div><strong>Date:</strong> ${escapeHtml(booking.date)}</div>
            <div><strong>Locker #:</strong> ${escapeHtml(wristbandData?.lockerNumber || 'L-101')}</div>
            <div><strong>Wallet Balance:</strong> ${escapeHtml(formatPrice(wristbandData?.walletBalance || 0))}</div>
          </div>
          <div style="margin-top:10px; font-weight:bold; font-size:11px; border-bottom:1px solid #000;">ACTIVITIES & ENTITLEMENTS:</div>
          ${entitlementsHtml}
          <div class="qr-center">
            <p style="font-size:9px; margin-top:10px;">SCAN FOR GATE ACCESS & ACTIVITY REDEMPTION</p>
          </div>
        </body>
      </html>
    `);
    printWindow.document.close();
  };

  const departRedeemed =
    (wristbandData?.fastboatDepartStatus || (booking as any).fastboatDepartStatus) === 'redeemed';
  const returnRedeemed =
    (wristbandData?.fastboatReturnStatus || (booking as any).fastboatReturnStatus) === 'redeemed';
  const rfidCode = wristbandData?.uid || computedRfidUid;
  const gtCode = wristbandData?.gtCode || (booking as any).gtCode || '';
  const lockerNo = wristbandData?.lockerNumber || 'L-101';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-slate-950/45 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="bg-white rounded-xl shadow-md max-w-2xl w-full max-h-[90vh] flex flex-col overflow-hidden border border-slate-200"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header — Clean Swiss Hierarchy */}
        <div className="px-6 py-4 border-b border-slate-200 bg-white flex items-start justify-between gap-4">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-[11px] font-semibold bg-slate-100 text-slate-800 border border-slate-200 tabular-nums">
                <Icons.Radio className="h-3 w-3 text-slate-700" />
                {rfidCode}
              </span>
              <span className="px-2 py-0.5 rounded text-[11px] font-medium bg-slate-50 text-slate-700 border border-slate-200 tabular-nums">
                Locker {lockerNo}
              </span>
              {gtCode && (
                <span className="px-2 py-0.5 rounded text-[11px] font-medium bg-slate-50 text-slate-700 border border-slate-200 tabular-nums">
                  GT: {gtCode}
                </span>
              )}
              <button
                type="button"
                onClick={() => handleCopy(rfidCode, 'RFID ID')}
                className="text-[11px] font-medium text-slate-600 hover:text-slate-950 inline-flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-slate-100 transition-colors cursor-pointer"
                title="Copy RFID ID"
              >
                <Icons.Copy className="h-3 w-3" />
                <span>{copyFeedback ? 'Copied' : 'Copy ID'}</span>
              </button>
            </div>

            <h2 className="text-lg sm:text-xl font-bold tracking-tight text-slate-900 truncate">
              {booking.customerData.fullName}
            </h2>

            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600 tabular-nums">
              <span className="font-medium text-slate-700 truncate max-w-[260px] sm:max-w-[360px]">
                {booking.tourTitle}
              </span>
              <span>·</span>
              <span>#{booking.id.slice(-8).toUpperCase()}</span>
              <span>·</span>
              <span>{booking.date}</span>
              <span>·</span>
              <span>
                {wristbandData?.bookingSource ||
                  normalizeBookingSourceLabel(booking.bookingSource, booking.paymentMethod)}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setIsHardwareWriterOpen(true)}
              className="px-3 py-1.5 rounded-md text-xs font-semibold bg-primary hover:bg-primary-hover text-white transition-colors flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              title="Pair or write physical RFID wristband"
            >
              <Icons.Cpu className="h-3.5 w-3.5" />
              <span>Pair RFID</span>
            </button>
            <button
              type="button"
              onClick={handlePrintWristbandPass}
              className="px-3 py-1.5 rounded-md text-xs font-medium bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 transition-colors flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              title="Print Thermal Wristband Pass"
            >
              <Icons.Printer className="h-3.5 w-3.5 text-slate-600" />
              <span className="hidden sm:inline">Print Pass</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close modal"
              className="p-1.5 rounded-md text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer"
            >
              <Icons.X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Modal Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {actionNotice && (
            <div
              role="status"
              aria-atomic="true"
              className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-xs font-medium text-slate-900 flex items-center justify-between"
            >
              <span className="flex items-center gap-2">
                <Icons.CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                <span>{actionNotice.replace(/^[^\w\s]+\s*/, '')}</span>
              </span>
              <button
                type="button"
                onClick={() => setActionNotice(null)}
                aria-label="Dismiss notice"
                className="text-slate-500 hover:text-slate-900 p-0.5 cursor-pointer"
              >
                <Icons.X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* Step 1: Pier Boarding & Wristband Wallet (3 Clean Swiss Grid Cards) */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {/* Fastboat Departure: Bali -> Penida */}
            <div className="bg-white border border-slate-200 rounded-lg p-3.5 flex flex-col justify-between gap-3">
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-900">
                    Fastboat: Bali → Penida
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded text-[11px] font-semibold ${
                      departRedeemed
                        ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                        : 'bg-slate-100 text-slate-700 border border-slate-200'
                    }`}
                  >
                    {departRedeemed ? 'Boarded' : 'Ready'}
                  </span>
                </div>
                <p className="text-xs text-slate-600">Sanur Pier departure gate</p>
              </div>

              <div className="pt-2 border-t border-slate-100 flex items-center justify-between gap-2">
                <span className="text-[11px] text-slate-600 tabular-nums">
                  {wristbandData?.fastboatDepartRedeemedAt
                    ? new Date(wristbandData.fastboatDepartRedeemedAt).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })
                    : 'Not checked in'}
                </span>
                <button
                  type="button"
                  onClick={handleToggleFastboatDepart}
                  className={`px-3 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                    departRedeemed
                      ? 'bg-white hover:bg-slate-50 text-slate-700 border border-slate-200'
                      : 'bg-primary hover:bg-primary-hover text-white'
                  }`}
                >
                  {departRedeemed ? 'Undo' : 'Check In'}
                </button>
              </div>
            </div>

            {/* Fastboat Return: Penida -> Bali */}
            <div className="bg-white border border-slate-200 rounded-lg p-3.5 flex flex-col justify-between gap-3">
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-900">
                    Fastboat: Penida → Bali
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded text-[11px] font-semibold ${
                      returnRedeemed
                        ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                        : 'bg-slate-100 text-slate-700 border border-slate-200'
                    }`}
                  >
                    {returnRedeemed ? 'Boarded' : 'Ready'}
                  </span>
                </div>
                <p className="text-xs text-slate-600">Penida return pier gate</p>
              </div>

              <div className="pt-2 border-t border-slate-100 flex items-center justify-between gap-2">
                <span className="text-[11px] text-slate-600 tabular-nums">
                  {wristbandData?.fastboatReturnRedeemedAt
                    ? new Date(wristbandData.fastboatReturnRedeemedAt).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })
                    : 'Not checked in'}
                </span>
                <button
                  type="button"
                  onClick={handleToggleFastboatReturn}
                  className={`px-3 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                    returnRedeemed
                      ? 'bg-white hover:bg-slate-50 text-slate-700 border border-slate-200'
                      : 'bg-primary hover:bg-primary-hover text-white'
                  }`}
                >
                  {returnRedeemed ? 'Undo' : 'Check In'}
                </button>
              </div>
            </div>

            {/* Cashless Wristband Wallet */}
            <div className="bg-white border border-slate-200 rounded-lg p-3.5 flex flex-col justify-between gap-3">
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-900">Wristband Wallet</span>
                  <span className="px-2 py-0.5 rounded text-[11px] font-medium bg-slate-100 text-slate-700 tabular-nums">
                    {wristbandData?.pointsBalance ?? (booking as any).pointsBalance ?? 0} pts
                  </span>
                </div>
                <div className="text-base font-bold text-slate-900 tabular-nums">
                  {formatPrice(wristbandData?.walletBalance || 0)}
                </div>
              </div>

              <div className="pt-2 border-t border-slate-100 flex items-center justify-between gap-2">
                <span className="text-[11px] text-slate-600">On-site balance</span>
                <button
                  type="button"
                  onClick={() => setIsTopUpOpen(!isTopUpOpen)}
                  className="px-2.5 py-1 rounded-md text-xs font-semibold bg-white hover:bg-slate-50 text-slate-800 border border-slate-200 transition-colors cursor-pointer whitespace-nowrap"
                >
                  {isTopUpOpen ? 'Cancel' : '+ Top Up'}
                </button>
              </div>
            </div>
          </div>

          {/* Inline Wallet Top-Up Bar */}
          {isTopUpOpen && (
            <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg flex flex-wrap items-center justify-between gap-3">
              <span className="text-xs font-semibold text-slate-900">
                Select amount to add to wristband wallet:
              </span>
              <div className="flex flex-wrap items-center gap-2 tabular-nums">
                {[10, 25, 50, 100].map((amt) => (
                  <button
                    key={amt}
                    type="button"
                    onClick={() => handleTopUpWallet(amt)}
                    className="px-3 py-1.5 rounded-md bg-white hover:bg-primary hover:text-white border border-slate-200 hover:border-primary text-xs font-semibold text-slate-900 transition-colors cursor-pointer"
                  >
                    +{formatPrice(amt)}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Step 2: Booked Activities & Station Check-In */}
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Included Activities & Items ({remainingCount} of {totalCount} remaining)
                </h3>
                <p className="text-xs text-slate-600">
                  Click Redeem when the guest arrives at the activity station.
                </p>
              </div>

              <button
                type="button"
                onClick={() => setIsAddingExtra(!isAddingExtra)}
                className="px-3 py-1.5 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 transition-colors flex items-center gap-1 cursor-pointer shrink-0"
              >
                <Icons.Plus className="h-3.5 w-3.5" />
                <span>{isAddingExtra ? 'Cancel' : 'Add Item'}</span>
              </button>
            </div>

            {/* Add Extra Item Form */}
            {isAddingExtra && (
              <form
                onSubmit={handleAddExtraEntitlement}
                className="p-3 bg-slate-50 border border-slate-200 rounded-lg flex flex-wrap items-center gap-2"
              >
                <input
                  type="text"
                  placeholder="Item name (e.g. Extra Towel, Locker, Lunch)..."
                  value={newExtraName}
                  onChange={(e) => setNewExtraName(e.target.value)}
                  className="flex-1 min-w-[200px] px-3 py-1.5 bg-white border border-slate-200 rounded-md text-xs text-slate-900 outline-none focus:border-primary"
                />
                <select
                  value={newExtraCategory}
                  onChange={(e) => setNewExtraCategory(e.target.value as any)}
                  className="px-2.5 py-1.5 bg-white border border-slate-200 rounded-md text-xs font-medium text-slate-800 outline-none focus:border-primary"
                >
                  <option value="Activity">Activity</option>
                  <option value="Meal">Meal</option>
                  <option value="Add-On">Add-On</option>
                  <option value="Transport">Transport</option>
                  <option value="Extra">Extra</option>
                </select>
                <button
                  type="submit"
                  className="px-3.5 py-1.5 bg-primary hover:bg-primary-hover text-white rounded-md text-xs font-semibold transition-colors cursor-pointer"
                >
                  Save Item
                </button>
              </form>
            )}

            {/* Activities List */}
            <div className="border border-slate-200 rounded-lg overflow-hidden divide-y divide-slate-200 bg-white">
              {activeEntitlements.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-600">
                  No activities listed on this wristband yet. Click "Add Item" above to add one.
                </div>
              ) : (
                activeEntitlements.map((item) => {
                  const isSaving = savingActionId === item.id;
                  return (
                    <div
                      key={item.id}
                      className={`p-3.5 flex items-center justify-between gap-4 transition-colors ${
                        item.active ? 'bg-white hover:bg-slate-50/70' : 'bg-slate-50/60'
                      }`}
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`text-xs font-semibold ${
                              item.active ? 'text-slate-900' : 'text-slate-500 line-through'
                            }`}
                          >
                            {item.name}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600 tabular-nums">
                          <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 text-[11px] font-medium">
                            {item.category}
                          </span>
                          <span>·</span>
                          <span>Qty: {item.quantity}</span>
                          <span>·</span>
                          {item.active ? (
                            <span className="text-emerald-700 font-medium inline-flex items-center gap-1.5">
                              <span className="w-1.5 h-1.5 rounded-full bg-emerald-600 inline-block" />
                              Ready
                            </span>
                          ) : (
                            <span className="text-slate-500 font-medium">
                              Redeemed
                              {item.scannedAt && (
                                <span className="ml-1">
                                  (
                                  {new Date(item.scannedAt).toLocaleTimeString([], {
                                    hour: '2-digit',
                                    minute: '2-digit',
                                  })}
                                  )
                                </span>
                              )}
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Uniform Single-Line Action Button */}
                      <div className="shrink-0">
                        {item.active ? (
                          <button
                            type="button"
                            onClick={() => handleScanActivity(item)}
                            disabled={isSaving}
                            className="px-3.5 py-1.5 rounded-md bg-primary hover:bg-primary-hover text-white text-xs font-semibold transition-colors flex items-center gap-1.5 cursor-pointer disabled:opacity-50 whitespace-nowrap"
                          >
                            {isSaving ? (
                              <Icons.Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Icons.Check className="h-3.5 w-3.5" />
                            )}
                            <span>Redeem</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleReactivateActivity(item)}
                            disabled={isSaving}
                            className="px-3 py-1.5 rounded-md bg-white hover:bg-slate-100 text-slate-700 text-xs font-medium border border-slate-200 transition-colors flex items-center gap-1.5 cursor-pointer disabled:opacity-50 whitespace-nowrap"
                            title="Undo redemption"
                          >
                            <Icons.RotateCcw className="h-3 w-3" />
                            <span>Undo</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>

        {/* Modal Footer */}
        <div className="px-6 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-between text-xs">
          <div className="flex items-center gap-1.5 text-slate-600">
            <Icons.CheckCircle2 className="h-4 w-4 text-emerald-600" />
            <span>Synced with Inventory &amp; Accounting</span>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 bg-primary hover:bg-primary-hover text-white rounded-md font-semibold transition-colors cursor-pointer"
          >
            Done
          </button>
        </div>
      </div>

      <RfidHardwareWriterModal
        booking={booking}
        isOpen={isHardwareWriterOpen}
        onClose={() => setIsHardwareWriterOpen(false)}
      />
    </div>
  );
}
