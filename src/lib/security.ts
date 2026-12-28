/**
 * Core Security Utilities (Domain / Pure Core Layer)
 * Zero external dependencies — safe for both browser and Node/Express runtimes.
 */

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

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!hostname) {
    return { safe: false, reason: 'Missing hostname' };
  }

  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname === 'metadata.google.internal' ||
    hostname === '::1' ||
    hostname === '::' ||
    hostname.startsWith('fe80:') ||
    hostname.startsWith('fc') ||
    hostname.startsWith('fd') ||
    hostname.startsWith('::ffff:') ||
    isPrivateOrReservedIpv4(hostname)
  ) {
    return { safe: false, reason: 'Private or internal network addresses are blocked' };
  }

  return { safe: true, parsed };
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

  let clean = rawHtml;

  // 1. Strip dangerous paired tags and their inner content
  clean = clean.replace(
    /<\s*(script|iframe|object|embed|applet|style|form|textarea|select)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi,
    ''
  );

  // 2. Strip dangerous standalone/self-closing tags
  clean = clean.replace(
    /<\s*\/?\s*(script|iframe|object|embed|applet|style|form|input|button|meta|link|base)\b[^>]*>/gi,
    ''
  );

  // 3. Remove inline event handler attributes (onload=, onclick=, onerror=, etc.)
  clean = clean.replace(
    /\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi,
    ''
  );

  // 4. Neutralize javascript:, vbscript:, and data:text/html URLs in href/src/action attributes
  clean = clean.replace(
    /\b(href|src|xlink:href|action|formaction)\s*=\s*(["'])\s*(?:javascript|vbscript|data\s*:\s*text\/html)[\s\S]*?\2/gi,
    '$1="#"'
  );
  clean = clean.replace(
    /\b(href|src|xlink:href|action|formaction)\s*=\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^\s>]*/gi,
    '$1="#"'
  );

  return clean;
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

