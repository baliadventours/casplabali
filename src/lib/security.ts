/**
 * Core Security Utilities (Domain / Pure Core Layer)
 * Safe for both browser and Node/Express runtimes.
 */
import DOMPurify from 'dompurify';

export const SAFE_IMAGE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
]);

/**
 * Validates file/document storage identifiers to block path traversal and injection.
 */
export function isSafeStorageId(rawId: string): boolean {
  return typeof rawId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(rawId);
}

/**
 * Checks whether an IPv4 address belongs to loopback, private RFC1918,
 * link-local (cloud metadata 169.254.169.254), or unspecified ranges.
 */
function isPrivateOrReservedIpv4(host: string): boolean {
  const parts = host.split('.');
  if (parts.length !== 4) return false;
  const nums = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : -1));
  if (nums.some((n) => n < 0 || n > 255)) return false;

  const [a, b] = nums;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true; // link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a >= 224) return true; // multicast / reserved
  return false;
}

export function isBlockedIpOrHostname(rawHostname: string): boolean {
  const hostname = String(rawHostname || '')
    .toLowerCase()
    .trim()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '');
  if (!hostname) return true;

  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname === 'metadata.google.internal' ||
    hostname === '::1' ||
    hostname === '::' ||
    hostname === '0.0.0.0' ||
    hostname.startsWith('::ffff:') ||
    isPrivateOrReservedIpv4(hostname)
  ) {
    return true;
  }

  // Scope IPv6 ULA/link-local prefix checks strictly to IPv6 literals
  if (hostname.includes(':')) {
    const firstHextet = hostname.split(':')[0] || '';
    if (/^fe[89ab][0-9a-f]?$/i.test(firstHextet) || hostname.startsWith('fe80:')) return true;
    if (/^f[cd][0-9a-f]{0,2}$/i.test(firstHextet)) return true;
  }

  return false;
}

/**
 * Validates external URLs for server-side proxy requests to prevent SSRF.
 */
export function isSafeExternalHttpUrl(rawUrl: string): {
  safe: boolean;
  parsed?: URL;
  reason?: string;
} {
  if (typeof rawUrl !== 'string' || !rawUrl.trim() || rawUrl.length > 2048) {
    return { safe: false, reason: 'Invalid URL' };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { safe: false, reason: 'Malformed URL' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { safe: false, reason: 'Only http and https URLs are permitted' };
  }

  if (parsed.username || parsed.password) {
    return { safe: false, reason: 'URLs with embedded credentials are not permitted' };
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (!hostname) {
    return { safe: false, reason: 'Missing hostname' };
  }

  if (isBlockedIpOrHostname(hostname)) {
    return { safe: false, reason: 'Private or internal network addresses are blocked' };
  }

  return { safe: true, parsed };
}

/**
 * Convenience boolean wrapper around isSafeExternalHttpUrl to avoid truthy-object bugs.
 */
export function isSafeHttpUrl(rawUrl?: string | null): boolean {
  if (!rawUrl) return false;
  return isSafeExternalHttpUrl(String(rawUrl)).safe;
}

/**
 * Safely serializes JSON for embedding inside an HTML <script type="application/json"> tag
 * so untrusted strings cannot break out with </script> or HTML entities.
 */
export function escapeJsonForHtmlScript(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/**
 * Sanitizes rich HTML content (e.g. blog articles) before rendering, stripping
 * executable tags, inline event handlers, and dangerous URL protocols while
 * preserving standard editorial markup.
 */
export function sanitizeRichHtml(rawHtml: string): string {
  if (!rawHtml || typeof rawHtml !== 'string') return '';

  // Browser runtime: use battle-tested DOMPurify parser-based sanitizer
  if (typeof window !== 'undefined' && typeof DOMPurify?.sanitize === 'function') {
    return DOMPurify.sanitize(rawHtml, {
      ALLOWED_TAGS: [
        'p', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
        'strong', 'b', 'em', 'i', 'u', 's', 'del', 'mark', 'small', 'sub', 'sup',
        'ul', 'ol', 'li', 'blockquote', 'pre', 'code',
        'a', 'img', 'figure', 'figcaption',
        'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td',
        'div', 'span',
      ],
      ALLOWED_ATTR: [
        'href', 'title', 'target', 'rel',
        'src', 'alt', 'width', 'height', 'loading',
        'class', 'colspan', 'rowspan',
      ],
      FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'svg', 'math', 'form', 'input', 'button', 'meta', 'link', 'base'],
      FORBID_ATTR: ['onerror', 'onload', 'onclick', 'onmouseover', 'onfocus', 'onblur', 'srcdoc', 'formaction'],
      ALLOW_DATA_ATTR: false,
      ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|tel):|\/(?!\/)|#)/i,
    });
  }

  // Non-DOM (Node/SSR) fallback: fail closed by escaping all HTML markup
  return escapeHtml(rawHtml);
}

/**
 * Escapes untrusted text for safe insertion into HTML element text or quoted attributes.
 */
export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Neutralizes spreadsheet formula injection (CWE-1236) and formats a CSV cell safely.
 */
export function escapeCsvCell(value: unknown): string {
  const raw = String(value ?? '');
  const trimmedLeading = raw.replace(/^\s+/, '');
  const isPlainNumber =
    (typeof value === 'number' && Number.isFinite(value)) ||
    /^[-+]?\d+(?:\.\d+)?$/.test(raw.trim());
  const needsPrefix =
    !isPlainNumber &&
    (/^[=+\-@\t\r]/.test(raw) || /^[=+\-@]/.test(trimmedLeading));
  const safe = needsPrefix ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

