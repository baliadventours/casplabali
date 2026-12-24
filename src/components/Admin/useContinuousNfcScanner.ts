import { useCallback, useEffect, useRef, useState } from 'react';
import {
  attachHidKeyboardScanner,
  detectDeviceNfcCapabilities,
  parseNdefReadingEvent,
  parsePhysicalBandId,
} from '../../lib/nfcEngine';

export interface ContinuousNfcScanPayload {
  /** Normalized hardware chip UID (e.g. "040A909A") or raw scanned barcode/HID string */
  uid: string;
  /** Best identifier for lookup (bandBookingId from NDEF if present, else chip UID) */
  lookupKey: string;
  /** Raw serialNumber from Web NFC or HID string */
  raw: string;
  transport: 'web_nfc' | 'usb_hid';
  bandBookingId?: string;
  bookingId?: string;
}

export type ContinuousScannerStatus = 'scanning' | 'tap_to_arm' | 'usb_ready' | 'paused' | 'error';

export interface UseContinuousNfcScannerOptions {
  /** Whether the scanner should be active */
  enabled?: boolean;
  /** Temporarily pause Web NFC reading (e.g. during an explicit NDEF write) */
  paused?: boolean;
  /** Suppress rapid duplicate reads of the exact same UID within this window (ms) */
  cooldownMs?: number;
  /** Called automatically whenever a band touches the Android NFC antenna or USB HID reader */
  onScan: (payload: ContinuousNfcScanPayload) => void;
  /** Optional callback when a read error occurs on Android Web NFC */
  onReadError?: (message: string) => void;
}

export interface ContinuousNfcScannerState {
  status: ContinuousScannerStatus;
  supportsWebNfc: boolean;
  lastScannedUid: string | null;
  lastScannedAt: number | null;
  errorMessage: string | null;
  /** Manually arm/re-arm Android Web NFC (only needed once if Chrome requires an initial gesture) */
  armScanner: () => Promise<boolean>;
}

/**
 * Always-on barcode-scanner-style NFC reader hook.
 *
 * - On Android Chrome (Web NFC): automatically starts a continuous `NDEFReader.scan()`
 *   session on mount (and if Chrome requires a one-time user gesture to grant NFC permission,
 *   transparently arms on the very first tap anywhere on the page). Once active, every band
 *   tapped against the phone triggers `onScan` automatically — zero "Read Chip UID" clicks.
 * - On Desktop / Android OTG / Bluetooth HID readers: simultaneously listens to rapid
 *   keyboard-wedge RFID/NFC scanner bursts terminated by Enter.
 */
export function useContinuousNfcScanner({
  enabled = true,
  paused = false,
  cooldownMs = 1800,
  onScan,
  onReadError,
}: UseContinuousNfcScannerOptions): ContinuousNfcScannerState {
  const caps = detectDeviceNfcCapabilities();
  const supportsWebNfc =
    caps.supportsWebNfc && typeof window !== 'undefined' && 'NDEFReader' in window;

  const [status, setStatus] = useState<ContinuousScannerStatus>(() => {
    if (!enabled || paused) return 'paused';
    return supportsWebNfc ? 'tap_to_arm' : 'usb_ready';
  });
  const [lastScannedUid, setLastScannedUid] = useState<string | null>(null);
  const [lastScannedAt, setLastScannedAt] = useState<number | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const onScanRef = useRef(onScan);
  const onReadErrorRef = useRef(onReadError);
  const abortRef = useRef<AbortController | null>(null);
  const startingRef = useRef(false);
  const activeRef = useRef(false);
  const lastReadRef = useRef<{ key: string; ts: number }>({ key: '', ts: 0 });

  useEffect(() => {
    onScanRef.current = onScan;
  }, [onScan]);

  useEffect(() => {
    onReadErrorRef.current = onReadError;
  }, [onReadError]);

  const emitScan = useCallback(
    (payload: ContinuousNfcScanPayload) => {
      const dedupeKey = (payload.uid || payload.lookupKey || payload.raw).trim().toUpperCase();
      if (!dedupeKey) return;
      const now = Date.now();
      if (
        dedupeKey === lastReadRef.current.key &&
        now - lastReadRef.current.ts < cooldownMs
      ) {
        return;
      }
      lastReadRef.current = { key: dedupeKey, ts: now };
      setLastScannedUid(payload.uid || dedupeKey);
      setLastScannedAt(now);
      setErrorMessage(null);
      try {
        if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
          navigator.vibrate(35);
        }
      } catch {
        // ignore vibration unsupported
      }
      onScanRef.current(payload);
    },
    [cooldownMs]
  );

  const stopWebNfc = useCallback(() => {
    activeRef.current = false;
    startingRef.current = false;
    if (abortRef.current) {
      try {
        abortRef.current.abort();
      } catch {
        // ignore abort errors
      }
      abortRef.current = null;
    }
  }, []);

  const startWebNfc = useCallback(async (): Promise<boolean> => {
    if (!supportsWebNfc || !enabled || paused) {
      setStatus(!enabled || paused ? 'paused' : 'usb_ready');
      return false;
    }
    if (activeRef.current || startingRef.current) return true;

    startingRef.current = true;
    try {
      const controller = new AbortController();
      abortRef.current = controller;
      const NDEFReaderCtor = (window as any).NDEFReader;
      const reader = new NDEFReaderCtor();

      reader.onreading = (event: any) => {
        const rawSerial = String(event?.serialNumber || '').trim().toUpperCase();
        const parsedEvent = parseNdefReadingEvent(event);
        const parsedPhysical = parsePhysicalBandId(rawSerial || parsedEvent.uid || '');
        const cleanUid = parsedPhysical.chipUid || parsedPhysical.canonical || rawSerial || parsedEvent.uid || '';
        const lookupKey =
          parsedEvent.casplaMeta?.bandBookingId ||
          rawSerial ||
          parsedEvent.casplaMeta?.uid ||
          cleanUid;

        if (cleanUid || lookupKey) {
          emitScan({
            uid: cleanUid || lookupKey,
            lookupKey: lookupKey || cleanUid,
            raw: rawSerial || parsedEvent.uid || lookupKey,
            transport: 'web_nfc',
            bandBookingId: parsedEvent.casplaMeta?.bandBookingId,
            bookingId: parsedEvent.casplaMeta?.bookingId,
          });
        }
      };

      reader.onreadingerror = () => {
        const msg = 'Could not read wristband. Hold steady against back of phone.';
        setErrorMessage(msg);
        onReadErrorRef.current?.(msg);
      };

      await reader.scan({ signal: controller.signal });
      if (controller.signal.aborted) {
        startingRef.current = false;
        return false;
      }

      activeRef.current = true;
      startingRef.current = false;
      setStatus('scanning');
      setErrorMessage(null);
      return true;
    } catch (err: any) {
      startingRef.current = false;
      activeRef.current = false;
      if (abortRef.current) {
        abortRef.current = null;
      }
      const name = String(err?.name || '');
      const msg = String(err?.message || '');

      if (name === 'AbortError') {
        return false;
      }
      if (
        name === 'NotAllowedError' ||
        name === 'SecurityError' ||
        msg.toLowerCase().includes('gesture') ||
        msg.toLowerCase().includes('permission')
      ) {
        // Chrome requires a single user gesture on first visit to arm Web NFC
        setStatus('tap_to_arm');
        return false;
      }
      if (name === 'NotSupportedError' || msg.toLowerCase().includes('adapter')) {
        setStatus('error');
        setErrorMessage('Turn on NFC in Android settings to auto-scan wristbands.');
        return false;
      }

      setStatus('tap_to_arm');
      return false;
    }
  }, [supportsWebNfc, enabled, paused, emitScan]);

  // Manage Android Web NFC continuous lifecycle + transparent first-tap auto-arm
  useEffect(() => {
    if (!enabled || paused) {
      stopWebNfc();
      setStatus('paused');
      return;
    }

    if (!supportsWebNfc) {
      setStatus('usb_ready');
      return;
    }

    let cancelled = false;

    const tryAutoStart = async () => {
      if (cancelled) return;
      // Attempt immediate start (succeeds automatically once NFC permission is granted)
      await startWebNfc();
    };

    void tryAutoStart();

    // If Chrome needed a one-time user gesture to start NDEFReader.scan(), arm silently on the first tap/click anywhere
    const handleFirstGesture = () => {
      if (cancelled || activeRef.current || startingRef.current) return;
      void startWebNfc();
    };

    const handleVisibilityChange = () => {
      if (cancelled) return;
      if (document.visibilityState === 'visible' && !activeRef.current) {
        void startWebNfc();
      }
    };

    window.addEventListener('pointerdown', handleFirstGesture, { passive: true });
    window.addEventListener('keydown', handleFirstGesture, { passive: true });
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      cancelled = true;
      window.removeEventListener('pointerdown', handleFirstGesture);
      window.removeEventListener('keydown', handleFirstGesture);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      stopWebNfc();
    };
  }, [enabled, paused, supportsWebNfc, startWebNfc, stopWebNfc]);

  // Always listen for USB / Bluetooth HID RFID keyboard-wedge scanners in parallel
  useEffect(() => {
    if (!enabled || paused) return;
    return attachHidKeyboardScanner({
      onScan: (rawCode) => {
        const clean = rawCode.trim();
        if (!clean) return;
        const parsed = parsePhysicalBandId(clean);
        emitScan({
          uid: parsed.canonical || parsed.chipUid || clean.toUpperCase(),
          lookupKey: clean,
          raw: clean,
          transport: 'usb_hid',
        });
      },
    });
  }, [enabled, paused, emitScan]);

  return {
    status,
    supportsWebNfc,
    lastScannedUid,
    lastScannedAt,
    errorMessage,
    armScanner: startWebNfc,
  };
}
