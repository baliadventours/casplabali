export type DeviceOS = 'android' | 'ios' | 'windows' | 'macos' | 'linux' | 'chromeos' | 'other';
export type DeviceBrowser = 'chrome' | 'edge' | 'safari' | 'samsung' | 'firefox' | 'opera' | 'other';

export interface DeviceNfcCapabilities {
  os: DeviceOS;
  osLabel: string;
  browser: DeviceBrowser;
  browserLabel: string;
  isSecureContext: boolean;
  isStandalone: boolean;
  supportsWebNfc: boolean;
  supportsWebHid: boolean;
  supportsWebSerial: boolean;
  supportsWebUsb: boolean;
  supportsCameraQr: boolean;
  supportsBarcodeDetector: boolean;
  supportsKeyboardWedge: boolean;
  supportsIosUniversalLink: boolean;
  recommendedTransport: 'web_nfc' | 'ios_hybrid' | 'usb_hid_bridge';
  summaryLabel: string;
}

export interface ParsedNdefRecordItem {
  index: number;
  recordType: string;
  mediaType?: string;
  lang?: string;
  id?: string;
  decodedText: string;
  byteLength: number;
  hexPreview: string;
  isJson?: boolean;
  parsedJson?: Record<string, any> | null;
}

export interface CasplaTagMetadata {
  uid?: string;
  customerId?: string;
  bookingId?: string;
  bandBookingId?: string;
  bandSuffix?: string;
  bandDocId?: string;
  slotIndex?: number;
  gtCode?: string;
  guestName?: string;
  source?: string;
  date?: string;
  rawText?: string;
}

export interface NfcScanLogEntry {
  id: string;
  timestamp: string;
  direction: 'read' | 'write';
  transport: 'web_nfc' | 'usb_hid' | 'web_hid' | 'web_serial' | 'deep_link' | 'qr_camera' | 'manual';
  uid: string;
  os: string;
  recordCount: number;
  totalBytes: number;
  summary: string;
  records: ParsedNdefRecordItem[];
  casplaMeta?: CasplaTagMetadata | null;
  syncedToCloud: boolean;
}

export interface OfflineNfcQueueItem {
  id: string;
  createdAt: string;
  action: 'pair_wristband' | 'log_tap' | 'redeem_gate' | 'redeem_activity' | 'purchase_points';
  bookingId?: string;
  uid: string;
  payload: Record<string, any>;
}

export type NfcWriteFormat = 'caspla_band' | 'url' | 'text' | 'wifi' | 'vcard' | 'mime_json';

export interface NfcOutboundRecord {
  recordType: 'url' | 'text' | 'mime';
  mediaType?: string;
  lang?: string;
  data: string | Uint8Array;
  previewLabel: string;
}

const HISTORY_STORAGE_KEY = 'caspla_nfc_history_v1';
const QUEUE_STORAGE_KEY = 'caspla_nfc_sync_queue_v1';

export function detectDeviceNfcCapabilities(): DeviceNfcCapabilities {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return {
      os: 'other',
      osLabel: 'Unknown OS',
      browser: 'other',
      browserLabel: 'Unknown Browser',
      isSecureContext: false,
      isStandalone: false,
      supportsWebNfc: false,
      supportsWebHid: false,
      supportsWebSerial: false,
      supportsWebUsb: false,
      supportsCameraQr: false,
      supportsBarcodeDetector: false,
      supportsKeyboardWedge: true,
      supportsIosUniversalLink: false,
      recommendedTransport: 'usb_hid_bridge',
      summaryLabel: 'USB / Manual Reader',
    };
  }

  const ua = navigator.userAgent.toLowerCase();
  const isIPadDesktop = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;

  let os: DeviceOS = 'other';
  let osLabel = 'Desktop OS';
  if (/iphone|ipad|ipod/.test(ua) || isIPadDesktop) {
    os = 'ios';
    osLabel = /ipad/.test(ua) || isIPadDesktop ? 'iPadOS' : 'iOS (iPhone)';
  } else if (/android/.test(ua)) {
    os = 'android';
    osLabel = 'Android';
  } else if (/cros/.test(ua)) {
    os = 'chromeos';
    osLabel = 'ChromeOS';
  } else if (/windows/.test(ua)) {
    os = 'windows';
    osLabel = 'Windows';
  } else if (/mac os x|macintosh/.test(ua)) {
    os = 'macos';
    osLabel = 'macOS';
  } else if (/linux/.test(ua)) {
    os = 'linux';
    osLabel = 'Linux';
  }

  let browser: DeviceBrowser = 'other';
  let browserLabel = 'Browser';
  if (/samsungbrowser/.test(ua)) {
    browser = 'samsung';
    browserLabel = 'Samsung Internet';
  } else if (/edg|edga|edgios/.test(ua)) {
    browser = 'edge';
    browserLabel = 'Microsoft Edge';
  } else if (/opr|opera/.test(ua)) {
    browser = 'opera';
    browserLabel = 'Opera';
  } else if (/firefox|fxios/.test(ua)) {
    browser = 'firefox';
    browserLabel = 'Firefox';
  } else if (/chrome|crios/.test(ua)) {
    browser = 'chrome';
    browserLabel = 'Chrome';
  } else if (/safari/.test(ua)) {
    browser = 'safari';
    browserLabel = 'Safari';
  }

  const isSecureContext = Boolean(window.isSecureContext);
  const isStandalone =
    window.matchMedia('(display-mode: standalone)').matches ||
    Boolean((navigator as unknown as { standalone?: boolean }).standalone);

  const supportsWebNfc = 'NDEFReader' in window && isSecureContext;
  const supportsWebHid = 'hid' in navigator && isSecureContext;
  const supportsWebSerial = 'serial' in navigator && isSecureContext;
  const supportsWebUsb = 'usb' in navigator && isSecureContext;
  const supportsCameraQr = Boolean(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  const supportsBarcodeDetector = 'BarcodeDetector' in window;
  const supportsKeyboardWedge = true;
  const supportsIosUniversalLink = os === 'ios';

  let recommendedTransport: DeviceNfcCapabilities['recommendedTransport'] = 'usb_hid_bridge';
  let summaryLabel = `${osLabel} · USB / Bluetooth HID`;

  if (supportsWebNfc) {
    recommendedTransport = 'web_nfc';
    summaryLabel = `${osLabel} · Native Web NFC Ready`;
  } else if (os === 'ios') {
    recommendedTransport = 'ios_hybrid';
    summaryLabel = `${osLabel} · Tap Link + BT/USB-C Reader`;
  } else if (supportsWebHid || supportsWebSerial || supportsWebUsb) {
    recommendedTransport = 'usb_hid_bridge';
    summaryLabel = `${osLabel} · USB HID / Serial / WebUSB`;
  }

  return {
    os,
    osLabel,
    browser,
    browserLabel,
    isSecureContext,
    isStandalone,
    supportsWebNfc,
    supportsWebHid,
    supportsWebSerial,
    supportsWebUsb,
    supportsCameraQr,
    supportsBarcodeDetector,
    supportsKeyboardWedge,
    supportsIosUniversalLink,
    recommendedTransport,
    summaryLabel,
  };
}

export interface ParsedPhysicalBandId {
  canonical: string;
  chipUid: string;
  chipColonHex: string;
  chipCompact: string;
  chipReversedCompact: string;
  chipDecBE: string;
  chipDecLE: string;
  bandNumber?: string;
  fullCompact: string;
}

function reverseHexBytes(hex: string): string {
  if (!hex || hex.length < 4 || hex.length % 2 !== 0 || !/^[0-9A-F]+$/.test(hex)) {
    return '';
  }
  const pairs = hex.match(/.{1,2}/g);
  return pairs ? pairs.slice().reverse().join('') : '';
}

function hexToDecString(hex: string): string {
  if (!hex || hex.length < 4 || hex.length > 14 || !/^[0-9A-F]+$/.test(hex)) return '';
  try {
    const val = BigInt(`0x${hex}`);
    return val.toString(10);
  } catch {
    return '';
  }
}

export function parsePhysicalBandId(raw: string): ParsedPhysicalBandId {
  const trimmed = (raw || '').trim().toUpperCase().replace(/\s+/g, '');
  if (!trimmed) {
    return {
      canonical: '',
      chipUid: '',
      chipColonHex: '',
      chipCompact: '',
      chipReversedCompact: '',
      chipDecBE: '',
      chipDecLE: '',
      bandNumber: undefined,
      fullCompact: '',
    };
  }

  // Handle formats like "040A909A/1001", "04:0A:90:9A/1001", or single chip UID "04:0A:90:9A"
  const slashIdx = trimmed.indexOf('/');
  const leftPart = slashIdx >= 0 ? trimmed.slice(0, slashIdx).trim() : trimmed;
  const rightPart = slashIdx >= 0 ? trimmed.slice(slashIdx + 1).trim() : '';

  const chipCompact = leftPart.replace(/[^A-Z0-9]/g, '');
  const chipHexOnly = leftPart.replace(/^(NFC-|RFID-|USB-)/i, '').replace(/[^0-9A-F]/g, '');
  const chipColonHex =
    chipHexOnly.length >= 4 && chipHexOnly.length % 2 === 0
      ? chipHexOnly.match(/.{1,2}/g)?.join(':') || leftPart
      : leftPart;

  const chipReversedCompact =
    chipHexOnly.length >= 4 && chipHexOnly.length <= 16 ? reverseHexBytes(chipHexOnly) : '';
  const chipDecBE = chipHexOnly.length === 8 ? hexToDecString(chipHexOnly) : '';
  const chipDecLE =
    chipReversedCompact && chipReversedCompact.length === 8
      ? hexToDecString(chipReversedCompact)
      : '';

  const canonicalLeft = chipCompact || leftPart;
  const canonical = rightPart ? `${canonicalLeft}/${rightPart}` : trimmed;
  const fullCompact = `${chipCompact}${rightPart.replace(/[^A-Z0-9]/g, '')}`;

  return {
    canonical,
    chipUid: canonicalLeft,
    chipColonHex,
    chipCompact,
    chipReversedCompact,
    chipDecBE,
    chipDecLE,
    bandNumber: rightPart || undefined,
    fullCompact,
  };
}

export function physicalIdsMatch(aRaw?: string | null, bRaw?: string | null): boolean {
  if (!aRaw || !bRaw) return false;
  const a = parsePhysicalBandId(aRaw);
  const b = parsePhysicalBandId(bRaw);
  if (!a.canonical || !b.canonical) return false;

  // Exact canonical match (e.g. "040A909A/1001" === "040A909A/1001")
  if (a.canonical === b.canonical) return true;
  if (a.fullCompact.length >= 4 && a.fullCompact === b.fullCompact) return true;

  // If BOTH include a slash band number (e.g. /1001 vs /1002), require both chip and band number to match
  if (a.bandNumber && b.bandNumber && a.bandNumber !== b.bandNumber) {
    return false;
  }

  // Match hardware chip UID (handles 040A909A/1001 vs 04:0A:90:9A vs 040A909A vs reversed 9A900A04)
  if (a.chipCompact.length >= 6 && b.chipCompact.length >= 6) {
    if (a.chipCompact === b.chipCompact) return true;
    if (a.chipReversedCompact && a.chipReversedCompact === b.chipCompact) return true;
    if (b.chipReversedCompact && b.chipReversedCompact === a.chipCompact) return true;
  }

  // Match 10-digit USB keyboard-wedge decimal reads (e.g. 0067766682 or 2593131012)
  const aTrimNum = a.chipCompact.replace(/^0+/, '');
  const bTrimNum = b.chipCompact.replace(/^0+/, '');
  if (aTrimNum.length >= 6 && /^\d+$/.test(aTrimNum)) {
    if (b.chipDecBE && aTrimNum === b.chipDecBE) return true;
    if (b.chipDecLE && aTrimNum === b.chipDecLE) return true;
  }
  if (bTrimNum.length >= 6 && /^\d+$/.test(bTrimNum)) {
    if (a.chipDecBE && bTrimNum === a.chipDecBE) return true;
    if (a.chipDecLE && bTrimNum === a.chipDecLE) return true;
  }

  return false;
}

export function normalizeTagUid(raw: string): {
  clean: string;
  colonHex: string;
  compact: string;
} {
  const parsed = parsePhysicalBandId(raw);
  return {
    clean: parsed.canonical || (raw || '').trim().toUpperCase(),
    colonHex: parsed.chipColonHex || (raw || '').trim().toUpperCase(),
    compact: parsed.fullCompact || (raw || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, ''),
  };
}

export function bufferToHex(dataViewOrBytes: ArrayBuffer | ArrayBufferView | Uint8Array | null | undefined, maxBytes = 48): {
  hex: string;
  byteLength: number;
} {
  if (!dataViewOrBytes) return { hex: '', byteLength: 0 };
  let bytes: Uint8Array;
  if (dataViewOrBytes instanceof Uint8Array) {
    bytes = dataViewOrBytes;
  } else if (ArrayBuffer.isView(dataViewOrBytes)) {
    bytes = new Uint8Array(dataViewOrBytes.buffer, dataViewOrBytes.byteOffset, dataViewOrBytes.byteLength);
  } else {
    bytes = new Uint8Array(dataViewOrBytes);
  }

  const slice = bytes.slice(0, maxBytes);
  const hex = Array.from(slice)
    .map((b) => b.toString(16).padStart(2, '0').toUpperCase())
    .join(' ');
  return {
    hex: bytes.length > maxBytes ? `${hex} … (+${bytes.length - maxBytes}B)` : hex,
    byteLength: bytes.length,
  };
}

export function extractCasplaMetadata(records: ParsedNdefRecordItem[], rawUid?: string): CasplaTagMetadata | null {
  const meta: CasplaTagMetadata = {};
  if (rawUid) meta.uid = rawUid;

  for (const rec of records) {
    if (rec.parsedJson && typeof rec.parsedJson === 'object') {
      const j = rec.parsedJson;
      if (j.cid || j.bid || j.gt || j.guest) {
        meta.customerId = meta.customerId || String(j.cid || '');
        meta.bookingId = meta.bookingId || String(j.bid || '');
        meta.gtCode = meta.gtCode || String(j.gt || '');
        meta.guestName = meta.guestName || String(j.guest || '');
        meta.source = meta.source || String(j.source || '');
        meta.date = meta.date || String(j.date || '');
      }
    }

    const txt = rec.decodedText || '';
    if (txt.startsWith('CASPLA|')) {
      meta.rawText = txt;
      const parts = txt.split('|');
      for (const p of parts) {
        if (p.startsWith('CUS-')) meta.customerId = meta.customerId || p;
        else if (p.startsWith('BK:')) meta.bookingId = meta.bookingId || p.slice(3);
      }
      if (parts.length >= 4) {
        meta.guestName = meta.guestName || parts[3];
      }
    }

    if (
      txt.includes('uid=') ||
      txt.includes('bid=') ||
      txt.includes('cid=') ||
      txt.includes('b=') ||
      txt.includes('g=') ||
      txt.includes('s=') ||
      txt.includes('band=')
    ) {
      try {
        const parsed = new URL(txt.startsWith('http') ? txt : `https://caspla.local/?${txt}`);
        const uidParam = parsed.searchParams.get('uid');
        const bidParam = parsed.searchParams.get('bid') || parsed.searchParams.get('b');
        const cidParam = parsed.searchParams.get('cid');
        const slotParam = parsed.searchParams.get('g') || parsed.searchParams.get('slot');
        const suffixParam = parsed.searchParams.get('s') || parsed.searchParams.get('suffix');
        const bandParam = parsed.searchParams.get('band') || parsed.searchParams.get('bbid');
        if (uidParam) meta.uid = meta.uid || uidParam;
        if (bidParam) meta.bookingId = meta.bookingId || bidParam;
        if (cidParam) meta.customerId = meta.customerId || cidParam;
        if (suffixParam) meta.bandSuffix = meta.bandSuffix || suffixParam.toUpperCase();
        if (bandParam) {
          meta.bandBookingId = meta.bandBookingId || bandParam;
          const m = bandParam.match(/^(.*)-(A\d+|C\d+)$/i);
          if (m) {
            meta.bookingId = meta.bookingId || m[1];
            meta.bandSuffix = meta.bandSuffix || m[2].toUpperCase();
          }
        } else if (bidParam && suffixParam) {
          meta.bandBookingId = meta.bandBookingId || `${bidParam}-${suffixParam.toUpperCase()}`;
        }
        if (slotParam) {
          const parsedSlot = parseInt(slotParam, 10);
          if (Number.isFinite(parsedSlot) && parsedSlot > 0) meta.slotIndex = parsedSlot;
        }
      } catch {
        // ignore URL parse error
      }
    }
  }

  return meta.customerId ||
    meta.bookingId ||
    meta.bandBookingId ||
    meta.guestName ||
    meta.gtCode ||
    meta.uid
    ? meta
    : null;
}

export function parseNdefReadingEvent(event: {
  serialNumber?: string;
  message?: { records?: ReadonlyArray<any> };
}): {
  uid: string;
  records: ParsedNdefRecordItem[];
  totalBytes: number;
  casplaMeta: CasplaTagMetadata | null;
} {
  const rawSerial = event?.serialNumber ? event.serialNumber.toUpperCase() : '';
  const rawRecords = event?.message?.records ? Array.from(event.message.records) : [];
  const decoder = new TextDecoder();

  const records: ParsedNdefRecordItem[] = rawRecords.map((rec: any, index: number) => {
    const recordType = String(rec.recordType || 'unknown');
    const mediaType = rec.mediaType ? String(rec.mediaType) : undefined;
    const lang = rec.lang ? String(rec.lang) : undefined;
    const id = rec.id ? String(rec.id) : undefined;
    const { hex, byteLength } = bufferToHex(rec.data);

    let decodedText = '';
    try {
      if (rec.data) {
        decodedText = decoder.decode(rec.data);
      }
    } catch {
      decodedText = hex;
    }

    let isJson = false;
    let parsedJson: Record<string, any> | null = null;
    if (
      (mediaType && mediaType.includes('json')) ||
      (decodedText.trim().startsWith('{') && decodedText.trim().endsWith('}'))
    ) {
      try {
        parsedJson = JSON.parse(decodedText);
        isJson = Boolean(parsedJson && typeof parsedJson === 'object');
      } catch {
        parsedJson = null;
      }
    }

    return {
      index,
      recordType,
      mediaType,
      lang,
      id,
      decodedText,
      byteLength,
      hexPreview: hex,
      isJson,
      parsedJson,
    };
  });

  const totalBytes = records.reduce((sum, r) => sum + r.byteLength + 7, 0);
  const casplaMeta = extractCasplaMetadata(records, rawSerial || undefined);

  return {
    uid: rawSerial || (casplaMeta?.uid ? casplaMeta.uid : 'NDEF-TAG'),
    records,
    totalBytes,
    casplaMeta,
  };
}

export function estimateNdefBytes(records: NfcOutboundRecord[]): number {
  const encoder = new TextEncoder();
  const payloadSum = records.reduce((sum, r) => {
    const rawStr = typeof r.data === 'string' ? r.data : '';
    let payloadLen =
      typeof r.data === 'string' ? encoder.encode(rawStr).length : r.data.byteLength;

    if (r.recordType === 'url') {
      // NDEF Well-Known URI compresses https:// (8 bytes) or http:// (7 bytes) into 1 prefix byte
      if (rawStr.startsWith('https://www.')) payloadLen = Math.max(1, payloadLen - 11);
      else if (rawStr.startsWith('https://')) payloadLen = Math.max(1, payloadLen - 7);
      else if (rawStr.startsWith('http://www.')) payloadLen = Math.max(1, payloadLen - 10);
      else if (rawStr.startsWith('http://')) payloadLen = Math.max(1, payloadLen - 6);
      return sum + payloadLen + 5; // header (4B) + URI id code (1B)
    }

    if (r.recordType === 'mime') {
      const mediaLen = r.mediaType?.length || 16;
      const headerSize = payloadLen < 256 ? 3 + mediaLen : 6 + mediaLen;
      return sum + payloadLen + headerSize;
    }

    // Well-known text record: status byte + lang (e.g. 'en' = 2B) + header
    const langLen = (r.lang || 'en').length;
    const textHeader = payloadLen + langLen + 1 < 256 ? 4 + langLen + 1 : 7 + langLen + 1;
    return sum + payloadLen + textHeader;
  }, 0);

  // Add NDEF TLV wrapper (T + L + ... + Terminator 0xFE)
  const tlvWrapper = payloadSum >= 255 ? 5 : 3;
  return payloadSum + tlvWrapper;
}

export function toWebNdefWritePayload(records: NfcOutboundRecord[]) {
  return {
    records: records
      .map((r) => {
        if (r.recordType === 'url') {
          const rawUrl = String(r.data || '').trim();
          const safeUrl =
            /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
          return { recordType: 'url' as const, data: safeUrl };
        }
        if (r.recordType === 'mime') {
          const bytes =
            typeof r.data === 'string'
              ? new TextEncoder().encode(r.data || '{}')
              : new Uint8Array(r.data);
          return {
            recordType: 'mime' as const,
            mediaType: (r.mediaType || 'application/json').trim(),
            data: bytes,
          };
        }
        return {
          recordType: 'text' as const,
          lang: (r.lang || 'en').trim() || 'en',
          data: String(r.data ?? ''),
        };
      })
      .filter((r) =>
        typeof r.data === 'string' ? r.data.length > 0 : r.data.byteLength > 0
      ),
  };
}

export interface WebNfcErrorDiagnosis {
  title: string;
  message: string;
  suggestion: 'retry_compact' | 'switch_to_uid_bind' | 'check_permission' | 'retry';
}

export function classifyWebNfcError(err: any, outboundBytes?: number): WebNfcErrorDiagnosis {
  const rawMsg = String(err?.message || err || '');
  const lower = rawMsg.toLowerCase();
  const name = String(err?.name || '');

  if (name === 'AbortError') {
    return {
      title: 'NFC Write Cancelled',
      message: 'Write operation was cancelled.',
      suggestion: 'retry',
    };
  }

  if (name === 'NotAllowedError' || lower.includes('permission')) {
    return {
      title: 'NFC Permission Blocked',
      message: 'Allow NFC permission in your browser site settings and ensure NFC is enabled in phone settings.',
      suggestion: 'check_permission',
    };
  }

  if (name === 'NotSupportedError' || lower.includes('not supported') || lower.includes('adapter')) {
    return {
      title: 'NFC Hardware Disabled or Unsupported',
      message: 'Turn on NFC in Android Quick Settings and make sure no other NFC app is intercepting the tag.',
      suggestion: 'check_permission',
    };
  }

  if (
    lower.includes('io error') ||
    name === 'NotReadableError' ||
    name === 'NetworkError' ||
    lower.includes('tag')
  ) {
    const oversizedHint =
      typeof outboundBytes === 'number' && outboundBytes > 130
        ? ` Current payload (${outboundBytes}B) may exceed NTAG213 (137B) or Ultralight (48B) limits.`
        : '';
    return {
      title: 'Wristband Could Not Complete NDEF Write',
      message: `The phone lost or could not write NDEF sectors ("${rawMsg || 'IO error'}"). Common causes: (1) Wristband shifted off the phone's NFC sweet spot during write — hold flat for 2 full seconds; (2) Wristband is MIFARE Classic 1K / F08 or factory-blank non-NDEF — use "Tap to Read & Bind UID" instead; (3)${oversizedHint || ' Payload exceeded tag memory or tag is read-only.'}`,
      suggestion:
        typeof outboundBytes === 'number' && outboundBytes > 125
          ? 'retry_compact'
          : 'switch_to_uid_bind',
    };
  }

  return {
    title: 'NFC Write Failed',
    message: rawMsg || 'Unable to write to tag. Try Compact NTAG213 mode or Bind Hardware UID.',
    suggestion: 'switch_to_uid_bind',
  };
}

export function loadScanHistory(): NfcScanLogEntry[] {
  try {
    const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveScanHistory(entries: NfcScanLogEntry[]) {
  try {
    localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(entries.slice(0, 100)));
  } catch {
    // ignore quota errors
  }
}

export function loadOfflineNfcQueue(): OfflineNfcQueueItem[] {
  try {
    const raw = localStorage.getItem(QUEUE_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveOfflineNfcQueue(items: OfflineNfcQueueItem[]) {
  try {
    localStorage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(items));
  } catch {
    // ignore quota errors
  }
}

export function appendOfflineNfcQueue(item: OfflineNfcQueueItem): OfflineNfcQueueItem[] {
  const existing = loadOfflineNfcQueue();
  const updated = [item, ...existing];
  saveOfflineNfcQueue(updated);
  return updated;
}

export function buildVCardString(fields: {
  fullName: string;
  org?: string;
  phone?: string;
  email?: string;
  url?: string;
}): string {
  const lines = [
    'BEGIN:VCARD',
    'VERSION:3.0',
    `FN:${fields.fullName.trim()}`,
    `N:${fields.fullName.trim()};;;;`,
  ];
  if (fields.org?.trim()) lines.push(`ORG:${fields.org.trim()}`);
  if (fields.phone?.trim()) lines.push(`TEL;TYPE=CELL:${fields.phone.trim()}`);
  if (fields.email?.trim()) lines.push(`EMAIL:${fields.email.trim()}`);
  if (fields.url?.trim()) lines.push(`URL:${fields.url.trim()}`);
  lines.push('END:VCARD');
  return lines.join('\n');
}

export function buildWifiString(fields: {
  ssid: string;
  password: string;
  auth: 'WPA' | 'WEP' | 'nopass';
  hidden?: boolean;
}): string {
  const escape = (v: string) => v.replace(/([\\;,:""])/g, '\\$1');
  return `WIFI:T:${fields.auth};S:${escape(fields.ssid)};P:${
    fields.auth === 'nopass' ? '' : escape(fields.password)
  };H:${fields.hidden ? 'true' : 'false'};;`;
}

export function attachHidKeyboardScanner(options: {
  onScan: (scannedCode: string) => void;
  minLength?: number;
  maxIntervalMs?: number;
}): () => void {
  if (typeof window === 'undefined') return () => {};
  const minLen = options.minLength ?? 4;
  const maxInterval = options.maxIntervalMs ?? 150;
  let buffer = '';
  let lastKeyTime = 0;

  const onKeyDown = (ev: KeyboardEvent) => {
    const target = ev.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable)
    ) {
      return;
    }

    const now = Date.now();
    if (ev.key === 'Enter' || ev.key === 'Tab') {
      if (buffer.length >= minLen && now - lastKeyTime <= maxInterval * 4) {
        const finalCode = buffer.trim();
        buffer = '';
        if (finalCode) {
          ev.preventDefault();
          options.onScan(finalCode);
        }
      } else {
        buffer = '';
      }
      return;
    }

    if (ev.key.length === 1 && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
      if (now - lastKeyTime > maxInterval) {
        buffer = '';
      }
      buffer += ev.key;
      lastKeyTime = now;
    }
  };

  window.addEventListener('keydown', onKeyDown);
  return () => {
    window.removeEventListener('keydown', onKeyDown);
  };
}

