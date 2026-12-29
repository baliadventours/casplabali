import React, { useState, useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import {
  collection,
  addDoc,
} from 'firebase/firestore';
import { db, auth } from '../../lib/firebase';
import { Booking } from '../../types';
import {
  buildEntitlementsFromBooking,
  issueRfidAndSyncBookingToLedger,
  resolveCustomerIdFromBooking,
  RfidEntitlementItem,
} from '../../plugins/PluginContext';
import { formatPrice } from '../../lib/utils';
import { classifyWebNfcError, normalizeTagUid, toWebNdefWritePayload } from '../../lib/nfcEngine';
import { getBandWriteEligibility, useLiveNfcCatalog } from './nfcHubHelpers';
import * as Icons from 'lucide-react';

interface RfidHardwareWriterModalProps {
  booking: Booking | null;
  bookings?: Booking[];
  isOpen: boolean;
  onClose: () => void;
  onSuccess?: (rfidUid: string, customerId: string) => void;
}

export default function RfidHardwareWriterModal({
  booking: initialBooking,
  bookings = [],
  isOpen,
  onClose,
  onSuccess,
}: RfidHardwareWriterModalProps) {
  const [selectedBooking, setSelectedBooking] = useState<Booking | null>(initialBooking);
  const [writeMode, setWriteMode] = useState<'usb_hid' | 'web_nfc'>('usb_hid');
  const [tagUidInput, setTagUidInput] = useState('');
  const [lockerInput, setLockerInput] = useState('');
  const [walletTopUp, setWalletTopUp] = useState<number>(0);
  const [isWriting, setIsWriting] = useState(false);
  const [nfcListenStatus, setNfcListenStatus] = useState<'idle' | 'waiting_tap' | 'written' | 'error'>('idle');
  const [statusMessage, setStatusMessage] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);
  const usbInputRef = useRef<HTMLInputElement>(null);
  const nfcAbortRef = useRef<AbortController | null>(null);
  const { products: catalogProducts } = useLiveNfcCatalog();

  const isWebNfcSupported = typeof window !== 'undefined' && 'NDEFReader' in window && window.isSecureContext;

  useEffect(() => {
    setSelectedBooking(initialBooking);
    if (initialBooking) {
      setTagUidInput(initialBooking.rfidUid || initialBooking.rfidHardwareSerial || '');
      setLockerInput(
        initialBooking.lockerNumber ||
          `L-${101 + (Math.abs(initialBooking.id.charCodeAt(0) * 7 + initialBooking.id.length * 13) % 88)}`
      );
    }
    setNfcListenStatus('idle');
    setStatusMessage(null);
  }, [initialBooking, isOpen]);

  useEffect(() => {
    if (isOpen && writeMode === 'usb_hid') {
      const timer = setTimeout(() => {
        usbInputRef.current?.focus();
      }, 120);
      return () => clearTimeout(timer);
    }
  }, [isOpen, writeMode, selectedBooking]);

  if (!isOpen) return null;

  const customerId = selectedBooking ? resolveCustomerIdFromBooking(selectedBooking) : 'CUS-000000';
  const writeEligibility = getBandWriteEligibility(selectedBooking?.date);
  const entitlements: RfidEntitlementItem[] = selectedBooking
    ? buildEntitlementsFromBooking(selectedBooking, undefined, {
        perBand: true,
        slotIndex: 1,
        totalSlots: Math.max(
          1,
          Number(selectedBooking.participants?.adults || 0) +
            Number(selectedBooking.participants?.children || 0) ||
            Number(selectedBooking.nfcBandsRequired || 1)
        ),
        catalogProducts,
      })
    : [];

  // Build compact JSON payload written to NDEF / RFID record
  const ndefPayload = selectedBooking
    ? {
        v: 1,
        cid: customerId,
        bid: selectedBooking.id,
        gt: selectedBooking.gtCode || '',
        guest: selectedBooking.customerData.fullName,
        country: selectedBooking.customerData.country || selectedBooking.customerData.nationality || '',
        source: selectedBooking.isWalkIn
          ? 'Walk-In'
          : selectedBooking.agentName
          ? `Agent:${selectedBooking.agentName}`
          : selectedBooking.bookingSource || 'Direct',
        date: selectedBooking.date,
        items: entitlements.map((e) => ({
          id: e.id,
          n: e.name,
          c: e.category,
          q: e.quantity,
        })),
      }
    : null;

  // Execute Firestore Pairing & Accounting Sync after USB scan or Web NFC write
  const commitWristbandEncoding = async (
    finalUid: string,
    method: 'usb_hid' | 'web_nfc'
  ) => {
    if (!selectedBooking) return;
    if (!writeEligibility.allowed) {
      setNfcListenStatus('error');
      setStatusMessage({
        type: 'error',
        text: writeEligibility.reason || 'Only Today and Tomorrow bookings can be written today.',
      });
      return;
    }
    setIsWriting(true);
    setStatusMessage(null);

    const cleanUid = finalUid.trim().toUpperCase();
    try {
      // Prevent rewriting an active wristband before it is returned
      const { getDocs, query, where } = await import('firebase/firestore');
      const existingSnap = await getDocs(
        query(collection(db, 'rfid_wristbands'), where('uid', '==', cleanUid))
      );
      const activeMatch = existingSnap.docs
        .map((d) => d.data() as any)
        .find((d) => d.status && d.status !== 'returned' && d.status !== 'lost');

      if (activeMatch) {
        setNfcListenStatus('error');
        setStatusMessage({
          type: 'error',
          text: `Band ${cleanUid} is currently active on ${activeMatch.guestName || 'a guest'} and cannot be rewritten before it is returned.`,
        });
        setIsWriting(false);
        return;
      }

      const result = await issueRfidAndSyncBookingToLedger(selectedBooking, {
        customRfidUid: cleanUid,
        lockerNumber: lockerInput.trim() || undefined,
        walletTopUp: walletTopUp > 0 ? walletTopUp : undefined,
        rfidWriteMethod: method,
        catalogProducts,
      });

      const staffName = auth.currentUser?.displayName || auth.currentUser?.email || 'Admin Encoder';
      await addDoc(collection(db, 'rfid_logs'), {
        uid: result.rfidUid,
        customerId: result.customerId,
        bookingId: selectedBooking.id,
        guestName: selectedBooking.customerData.fullName,
        checkpoint: method === 'web_nfc' ? 'Admin Web NFC Writer' : 'Admin USB HID Reader/Writer',
        actionType: 'WRISTBAND_ENCODED',
        entitlementName: `${entitlements.length} Bundled Entitlements Encoded`,
        category: 'System',
        amountDelta: walletTopUp,
        balanceAfter: walletTopUp,
        result: 'SUCCESS',
        timestamp: new Date().toISOString(),
        scannedBy: staffName,
      });

      setNfcListenStatus('written');
      setStatusMessage({
        type: 'success',
        text: `Paired wristband ${result.rfidUid} to ${selectedBooking.customerData.fullName}. Closing...`,
      });

      if (onSuccess) {
        onSuccess(result.rfidUid, result.customerId);
      }

      setTimeout(() => {
        onClose();
      }, 650);
    } catch (err: any) {
      console.error('RFID encoding error:', err);
      setNfcListenStatus('error');
      setStatusMessage({
        type: 'error',
        text: err?.message || 'Failed to pair RFID wristband.',
      });
    } finally {
      setIsWriting(false);
    }
  };

  // Handler for USB HID Keyboard Reader Input
  const handleUsbFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedBooking) return;
    const uidToUse =
      tagUidInput.trim().toUpperCase() ||
      `RFID-${selectedBooking.id.slice(0, 4).toUpperCase()}-${customerId.slice(-4)}`;
    setTagUidInput(uidToUse);
    await commitWristbandEncoding(uidToUse, 'usb_hid');
  };

  // Handler for Web NFC API Hardware Write (compact NTAG213-safe payload, no scan collision)
  const handleWebNfcWrite = async () => {
    if (!selectedBooking || !ndefPayload) return;
    if (!writeEligibility.allowed) {
      setNfcListenStatus('error');
      setStatusMessage({
        type: 'error',
        text: writeEligibility.reason || 'Only Today and Tomorrow bookings can be written today.',
      });
      return;
    }

    if (!isWebNfcSupported) {
      setStatusMessage({
        type: 'error',
        text: 'Mobile NFC requires Chrome/Edge on Android over HTTPS. Use USB Reader mode or NFC Studio PWA.',
      });
      return;
    }

    nfcAbortRef.current?.abort();

    try {
      setIsWriting(true);
      setNfcListenStatus('waiting_tap');
      setStatusMessage({
        type: 'info',
        text: 'Hold NFC wristband steady against the back NFC coil for 2 full seconds...',
      });

      await new Promise((r) => setTimeout(r, 120));
      const controller = new AbortController();
      nfcAbortRef.current = controller;
      const NDEFReaderClass = (window as any).NDEFReader;
      const ndef = new NDEFReaderClass();

      const origin = typeof window !== 'undefined' ? window.location.origin : 'https://casplabaligroup.com';
      const compactPayload = toWebNdefWritePayload([
        {
          recordType: 'url',
          data: `${origin}/nfc?b=${encodeURIComponent(selectedBooking.id)}`,
          previewLabel: 'Caspla Universal URL',
        },
      ]);

      await ndef.write(compactPayload, { signal: controller.signal });

      const existingOrGeneratedUid =
        tagUidInput.trim().toUpperCase() ||
        `NFC-${selectedBooking.id.slice(0, 4).toUpperCase()}-${customerId.slice(-4)}`;
      setTagUidInput(existingOrGeneratedUid);
      await commitWristbandEncoding(existingOrGeneratedUid, 'web_nfc');
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        setNfcListenStatus('idle');
        setStatusMessage({ type: 'info', text: 'NFC write cancelled.' });
      } else {
        console.error('Web NFC write error:', err);
        setNfcListenStatus('error');
        const diag = classifyWebNfcError(err, 90);
        setStatusMessage({
          type: 'error',
          text: `${diag.title}: ${diag.message}`,
        });
      }
      setIsWriting(false);
    } finally {
      nfcAbortRef.current = null;
    }
  };

  // Fallback for MIFARE Classic 1K / F08 or read-only wristbands: Read hardware UID & bind to booking
  const handleReadUidAndBind = async () => {
    if (!selectedBooking) return;
    if (!writeEligibility.allowed) {
      setNfcListenStatus('error');
      setStatusMessage({
        type: 'error',
        text: writeEligibility.reason || 'Only Today and Tomorrow bookings can be written today.',
      });
      return;
    }
    if (!isWebNfcSupported) {
      setStatusMessage({
        type: 'error',
        text: 'Mobile NFC requires Chrome/Edge on Android over HTTPS.',
      });
      return;
    }

    nfcAbortRef.current?.abort();

    try {
      setIsWriting(true);
      setNfcListenStatus('waiting_tap');
      setStatusMessage({
        type: 'info',
        text: 'Tap wristband to read factory hardware UID and bind to booking...',
      });

      await new Promise((r) => setTimeout(r, 120));
      const controller = new AbortController();
      nfcAbortRef.current = controller;
      const NDEFReaderClass = (window as any).NDEFReader;
      const ndef = new NDEFReaderClass();

      const capturedSerial = await new Promise<string>((resolve, reject) => {
        const onAbort = () => reject(new DOMException('Cancelled', 'AbortError'));
        controller.signal.addEventListener('abort', onAbort, { once: true });
        ndef.onreading = (ev: any) => {
          controller.signal.removeEventListener('abort', onAbort);
          const serial = ev?.serialNumber ? normalizeTagUid(ev.serialNumber).colonHex : '';
          resolve(
            serial ||
              `NFC-${selectedBooking.id.slice(0, 4).toUpperCase()}-${customerId.slice(-4)}`
          );
        };
        ndef.onreadingerror = (ev: any) => {
          const serial = ev?.serialNumber ? normalizeTagUid(ev.serialNumber).colonHex : '';
          controller.signal.removeEventListener('abort', onAbort);
          if (serial) resolve(serial);
          else reject(new Error('Could not read non-NDEF UID on phone. Use USB Reader mode.'));
        };
        ndef.scan({ signal: controller.signal }).catch((e: any) => {
          controller.signal.removeEventListener('abort', onAbort);
          reject(e);
        });
      });

      controller.abort();
      setTagUidInput(capturedSerial);
      await commitWristbandEncoding(capturedSerial, 'web_nfc');
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        setNfcListenStatus('error');
        setStatusMessage({
          type: 'error',
          text: err?.message || 'Unable to read tag UID.',
        });
      }
      setIsWriting(false);
    } finally {
      nfcAbortRef.current = null;
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-slate-950/50 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="bg-white rounded-xl shadow-md max-w-xl w-full max-h-[90vh] flex flex-col overflow-hidden border border-slate-200"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Clean Swiss Header */}
        <div className="px-6 py-4 bg-white border-b border-slate-200 flex items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-900">Pair Physical RFID Wristband</h2>
            <p className="text-xs text-slate-600 mt-0.5">
              Scan wristband on USB reader or tap mobile NFC to link guest entitlements.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <Link
              to="/nfc"
              className="px-2.5 py-1.5 rounded-md border border-brand-border bg-brand-soft text-primary-hover text-[11px] font-semibold hover:bg-orange-100/70 transition-colors"
            >
              Open NFC PWA
            </Link>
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

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5 text-xs">
          {/* Booking Selector if opened without a pre-selected booking */}
          {!initialBooking && bookings.length > 0 && (
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-800 block">
                Select Booking
              </label>
              <select
                value={selectedBooking?.id || ''}
                onChange={(e) => {
                  const found = bookings.find((b) => b.id === e.target.value) || null;
                  setSelectedBooking(found);
                  if (found) {
                    setTagUidInput(found.rfidUid || '');
                  }
                }}
                className="w-full px-3 py-2 bg-white border border-slate-200 rounded-md text-xs font-medium text-slate-900 outline-none focus:border-slate-900"
              >
                <option value="">-- Choose a Booking --</option>
                {bookings.map((b) => {
                  const cid = resolveCustomerIdFromBooking(b);
                  return (
                    <option key={b.id} value={b.id}>
                      [{cid}] {b.customerData.fullName} — {b.tourTitle} ({b.date})
                    </option>
                  );
                })}
              </select>
            </div>
          )}

          {!selectedBooking ? (
            <div className="p-8 text-center text-slate-600 border border-dashed border-slate-200 rounded-lg">
              Select a booking above to pair an RFID wristband.
            </div>
          ) : (
            <>
              {/* Guest Summary Row */}
              <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-slate-900 text-sm">
                      {selectedBooking.customerData.fullName}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-700 font-mono text-[11px] tabular-nums">
                      {customerId}
                    </span>
                  </div>
                  <div className="text-xs text-slate-600 tabular-nums">
                    #{selectedBooking.id.slice(-8).toUpperCase()} · {selectedBooking.date} ·{' '}
                    {selectedBooking.isWalkIn
                      ? 'Walk-In'
                      : selectedBooking.agentName
                      ? `Agent: ${selectedBooking.agentName}`
                      : selectedBooking.bookingSource || 'Direct'}
                  </div>
                </div>

                <div className="text-right">
                  <span className="text-[11px] text-slate-600 block">Current Wristband</span>
                  {selectedBooking.rfidUid ? (
                    <span className="font-mono font-semibold text-slate-900 tabular-nums">
                      {selectedBooking.rfidUid}
                    </span>
                  ) : (
                    <span className="text-slate-600 font-medium">Not paired</span>
                  )}
                </div>
              </div>

              {/* Reader Mode Switcher */}
              <div className="grid grid-cols-2 gap-1.5 p-1 bg-slate-100 rounded-lg border border-slate-200">
                <button
                  type="button"
                  onClick={() => setWriteMode('usb_hid')}
                  className={`py-2 px-3 rounded-md font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer ${
                    writeMode === 'usb_hid'
                      ? 'bg-white text-slate-900 shadow-xs border border-slate-200'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Icons.Usb className="h-3.5 w-3.5" />
                  <span>USB Reader</span>
                </button>
                <button
                  type="button"
                  onClick={() => setWriteMode('web_nfc')}
                  className={`py-2 px-3 rounded-md font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer ${
                    writeMode === 'web_nfc'
                      ? 'bg-white text-slate-900 shadow-xs border border-slate-200'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Icons.SmartphoneNfc className="h-3.5 w-3.5" />
                  <span>Mobile NFC</span>
                </button>
              </div>

              {/* Status Banner */}
              {statusMessage && (
                <div
                  role="status"
                  aria-atomic="true"
                  className={`p-3 rounded-lg border font-medium flex items-center justify-between gap-2 ${
                    statusMessage.type === 'success'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                      : statusMessage.type === 'error'
                      ? 'bg-rose-50 border-rose-200 text-rose-900'
                      : 'bg-slate-50 border-slate-200 text-slate-900'
                  }`}
                >
                  <span className="flex items-center gap-2">
                    {statusMessage.type === 'success' ? (
                      <Icons.CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                    ) : statusMessage.type === 'error' ? (
                      <Icons.AlertCircle className="h-4 w-4 text-rose-600 shrink-0" />
                    ) : (
                      <Icons.Radio className="h-4 w-4 text-slate-700 shrink-0" />
                    )}
                    <span>{statusMessage.text}</span>
                  </span>
                </div>
              )}

              {!writeEligibility.allowed && (
                <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-xs font-medium flex items-start gap-2">
                  <Icons.Lock className="h-4 w-4 shrink-0 mt-0.5 text-amber-700" />
                  <span>{writeEligibility.reason}</span>
                </div>
              )}

              {/* MODE 1: USB Reader */}
              {writeMode === 'usb_hid' && (
                <form
                  onSubmit={handleUsbFormSubmit}
                  className="p-4 bg-white border border-slate-200 rounded-lg space-y-4"
                >
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="sm:col-span-2">
                      <label className="text-xs font-medium text-slate-700 block mb-1">
                        Wristband ID (Tap USB reader or auto-generate)
                      </label>
                      <div className="flex gap-1.5">
                        <input
                          ref={usbInputRef}
                          type="text"
                          value={tagUidInput}
                          onChange={(e) => setTagUidInput(e.target.value.toUpperCase())}
                          placeholder="Tap wristband on reader..."
                          className="flex-1 px-3 py-2 bg-white border border-slate-300 focus:border-slate-900 rounded-md font-mono font-semibold text-xs text-slate-900 outline-none tabular-nums"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setTagUidInput(
                              `RFID-${selectedBooking.id.slice(0, 4).toUpperCase()}-${Math.floor(1000 + Math.random() * 9000)}`
                            )
                          }
                          className="px-2.5 py-2 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-md text-xs font-medium cursor-pointer shrink-0"
                        >
                          Auto ID
                        </button>
                      </div>
                    </div>

                    <div>
                      <label className="text-xs font-medium text-slate-700 block mb-1">
                        Locker Number
                      </label>
                      <input
                        type="text"
                        value={lockerInput}
                        onChange={(e) => setLockerInput(e.target.value.toUpperCase())}
                        placeholder="e.g. L-105"
                        className="w-full px-3 py-2 bg-white border border-slate-300 focus:border-primary rounded-md font-mono font-semibold text-xs text-slate-900 outline-none tabular-nums"
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
                    <div className="flex flex-wrap items-center gap-1.5 tabular-nums">
                      <span className="text-xs font-medium text-slate-600 mr-1">Optional Top-Up:</span>
                      {[0, 25, 50, 100].map((amt) => (
                        <button
                          key={amt}
                          type="button"
                          onClick={() => setWalletTopUp(amt)}
                          className={`px-2.5 py-1 rounded-md text-xs font-semibold cursor-pointer border transition-colors ${
                            walletTopUp === amt
                              ? 'bg-primary text-white border-primary'
                              : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                          }`}
                        >
                          {amt === 0 ? 'None' : `+${formatPrice(amt)}`}
                        </button>
                      ))}
                    </div>

                    <button
                      type="submit"
                      disabled={isWriting || !writeEligibility.allowed}
                      className="px-4 py-2 bg-primary hover:bg-primary-hover text-white rounded-md font-semibold text-xs transition-colors flex items-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {isWriting ? (
                        <Icons.Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Icons.Check className="h-3.5 w-3.5" />
                      )}
                      <span>Save &amp; Pair Wristband</span>
                    </button>
                  </div>
                </form>
              )}

              {/* MODE 2: Mobile NFC */}
              {writeMode === 'web_nfc' && (
                <div className="p-4 bg-white border border-slate-200 rounded-lg space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-slate-900">Mobile NFC Tap Writer</span>
                    <span className="text-[11px] font-medium px-2 py-0.5 rounded bg-slate-100 text-slate-700">
                      {isWebNfcSupported ? 'NFC Ready' : 'Requires Android Chrome'}
                    </span>
                  </div>

                  <p className="text-xs text-slate-600">
                    Hold the physical NFC wristband against the back of the device to encode guest details and {entitlements.length} activities.
                  </p>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
                    <span className="font-mono text-xs text-slate-600 tabular-nums">
                      ID: <strong className="text-slate-900">{tagUidInput || 'Auto-detect'}</strong>
                    </span>
                    <div className="flex items-center gap-2">
                      {isWriting ? (
                        <button
                          type="button"
                          onClick={() => {
                            nfcAbortRef.current?.abort();
                            nfcAbortRef.current = null;
                            setIsWriting(false);
                            setNfcListenStatus('idle');
                          }}
                          className="px-3.5 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-md font-semibold text-xs transition-colors flex items-center gap-1.5 cursor-pointer"
                        >
                          <Icons.X className="h-3.5 w-3.5" />
                          <span>Cancel</span>
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            disabled={!writeEligibility.allowed}
                            onClick={handleReadUidAndBind}
                            className="px-3 py-2 bg-brand-soft hover:bg-orange-100/70 text-primary-hover border border-brand-border rounded-md font-semibold text-xs transition-colors flex items-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                          >
                            <Icons.ScanLine className="h-3.5 w-3.5" />
                            <span>Read UID &amp; Bind</span>
                          </button>
                          <button
                            type="button"
                            disabled={!writeEligibility.allowed}
                            onClick={handleWebNfcWrite}
                            className="px-4 py-2 bg-primary hover:bg-primary-hover text-white rounded-md font-semibold text-xs transition-colors flex items-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                          >
                            <Icons.Wifi className="h-3.5 w-3.5" />
                            <span>Write via NFC</span>
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* Included Items Preview */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-900">
                    Included Activities ({entitlements.length})
                  </span>
                </div>

                <div className="border border-slate-200 rounded-lg divide-y divide-slate-200 max-h-40 overflow-y-auto bg-white">
                  {entitlements.map((item, idx) => (
                    <div key={item.id} className="px-3.5 py-2.5 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="h-5 w-5 rounded bg-brand-soft border border-brand-border text-primary font-mono text-[10px] font-bold flex items-center justify-center shrink-0">
                          {item.sequence ?? idx + 1}
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 text-[11px] font-medium shrink-0">
                          {item.checkpointCategory || item.category}
                        </span>
                        <span className="font-medium text-slate-900 truncate">{item.name}</span>
                      </div>
                      <span className="font-mono font-medium text-slate-600 text-xs shrink-0 tabular-nums">
                        Qty: {item.quantity}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-between text-xs">
          <span className="text-slate-600 flex items-center gap-1.5">
            <Icons.CheckCircle2 className="h-4 w-4 text-emerald-600" />
            <span>Synced with Inventory &amp; Accounting</span>
          </span>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 bg-primary hover:bg-primary-hover text-white rounded-md font-semibold cursor-pointer"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
