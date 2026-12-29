import type {
  D1Database,
  ExecutionContext,
  Fetcher,
  R2Bucket,
} from '@cloudflare/workers-types';
import {
  D1AppError,
  d1AuthAdminProvisionUser,
  d1AuthConfirmPasswordReset,
  d1AuthCreateResetToken,
  d1AuthSignIn,
  d1AuthSignInWithGoogle,
  d1AuthSignOut,
  d1AuthSignUp,
  d1AuthUpdateProfile,
  d1CreatePublicBooking,
  d1DeductWristbandCoins,
  d1DeleteDocument,
  d1GetDocument,
  d1KioskLookupBand,
  d1ListCollection,
  d1MarkBookingPaidFromVerifiedPayment,
  d1PosAtomicCommit,
  d1ReserveInventory,
  d1UpsertDocument,
  ensureD1Schema,
  randomHex,
  rawBatchUpsertDocuments,
  rawExportAllCollections,
  rawGetDocument,
  rawListCollection,
  rawUpsertDocument,
  resolveActorFromToken,
  type D1ActorContext,
} from './d1Engine';

export interface Env {
  ASSETS: Fetcher;

  // Cloudflare D1 Primary Database (Required)
  DB?: D1Database;

  // Optional Cloudflare R2 Bucket for large media uploads (falls back to D1 BLOB if unbound)
  UPLOADS?: R2Bucket;

  // Governance & Auth
  ADMIN_EMAIL?: string;
  APP_URL?: string;

  // Gemini AI
  GEMINI_API_KEY?: string;

  // Email HTTP Providers (Workers cannot open raw SMTP TCP sockets)
  DEFAULT_EMAIL_PROVIDER?: string;
  SENDER_EMAIL?: string;
  SENDER_NAME?: string;
  RESEND_API_KEY?: string;
  SENDGRID_API_KEY?: string;
  BREVO_API_KEY?: string;
  MAILJET_API_KEY?: string;
  MAILJET_API_SECRET?: string;
  MJ_APIKEY_PUBLIC?: string;
  MJ_APIKEY_PRIVATE?: string;

  // WhatsApp Providers
  OPENWA_API_KEY?: string;
  OPENWA_BASE_URL?: string;
  OPENWA_SESSION_ID?: string;
  WHAPI_TOKEN?: string;
  WABA_ACCESS_TOKEN?: string;
  WABA_PHONE_NUMBER_ID?: string;
  WABA_VERIFY_TOKEN?: string;
  WABA_APP_SECRET?: string;
  GOOGLE_CLIENT_ID?: string;
  PAYPAL_MODE?: string;
  PAYPAL_CLIENT_ID?: string;
  PAYPAL_CLIENT_SECRET?: string;
  PAYPAL_SANDBOX_CLIENT_ID?: string;
  PAYPAL_SANDBOX_SECRET?: string;
}

const SESSION_COOKIE_NAME = 'caspla_session';
const SESSION_MAX_AGE_SEC = 30 * 24 * 60 * 60;

const BASE_SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'geolocation=(), microphone=()',
};

// Lightweight per-isolate sliding-window rate limiter for abuse-sensitive endpoints
const rateLimitBuckets = new Map<string, { count: number; resetAt: number }>();

function checkRateLimit(key: string, maxRequests: number, windowMs: number): boolean {
  const now = Date.now();
  const entry = rateLimitBuckets.get(key);
  if (!entry || entry.resetAt <= now) {
    if (rateLimitBuckets.size > 5000) {
      for (const [k, v] of rateLimitBuckets) {
        if (v.resetAt <= now) rateLimitBuckets.delete(k);
      }
    }
    rateLimitBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (entry.count >= maxRequests) {
    return false;
  }
  entry.count += 1;
  return true;
}

function getClientIp(request: Request): string {
  return (
    request.headers.get('CF-Connecting-IP') ||
    request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() ||
    'unknown'
  );
}

function detectImageMimeFromMagicBytes(bytes: Uint8Array): string | null {
  if (bytes.length < 12) return null;
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  // GIF: GIF87a / GIF89a
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    return 'image/gif';
  }
  // WebP: RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  // AVIF: ....ftypavif / ftypavis
  if (bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
    const brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
    if (brand === 'avif' || brand === 'avis' || brand === 'mif1') return 'image/avif';
  }
  return null;
}

async function verifyWebhookHmacSha256(
  rawBody: ArrayBuffer,
  signatureHeader: string | null,
  secret: string
): Promise<boolean> {
  if (!signatureHeader || !signatureHeader.startsWith('sha256=')) return false;
  const expectedHex = signatureHeader.slice(7).trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(expectedHex)) return false;
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, rawBody));
  const actualHex = Array.from(sig)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  let diff = 0;
  for (let i = 0; i < 64; i += 1) {
    diff |= actualHex.charCodeAt(i) ^ expectedHex.charCodeAt(i);
  }
  return diff === 0;
}

function logSecurityEvent(event: string, meta: Record<string, unknown>) {
  console.warn(JSON.stringify({ type: 'security_event', event, ts: new Date().toISOString(), ...meta }));
}

function json(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...BASE_SECURITY_HEADERS,
      ...extraHeaders,
    },
  });
}

function sameOriginCorsHeaders(request: Request, url: URL): Record<string, string> {
  const origin = request.headers.get('Origin');
  if (!origin) return {};
  if (origin === url.origin) {
    return {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Credentials': 'true',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With',
      Vary: 'Origin',
    };
  }
  return {};
}

function parseCookieValue(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    if (key === name) {
      const val = part.slice(eqIdx + 1).trim();
      return val ? decodeURIComponent(val) : null;
    }
  }
  return null;
}

function buildSessionCookieHeader(token: string, isSecure: boolean): string {
  const encoded = encodeURIComponent(token);
  if (isSecure) {
    return `${SESSION_COOKIE_NAME}=${encoded}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_MAX_AGE_SEC}`;
  }
  return `${SESSION_COOKIE_NAME}=${encoded}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_MAX_AGE_SEC}`;
}

function buildClearCookieHeader(isSecure: boolean): string {
  if (isSecure) {
    return `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
  }
  return `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

function extractCallerToken(request: Request): { token: string | null; viaCookie: boolean } {
  const authHeader = request.headers.get('Authorization') || '';
  if (authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer && bearer !== 'undefined' && bearer !== 'null') {
      return { token: bearer, viaCookie: false };
    }
  }
  const cookieToken = parseCookieValue(request.headers.get('Cookie'), SESSION_COOKIE_NAME);
  if (cookieToken) {
    return { token: cookieToken, viaCookie: true };
  }
  return { token: null, viaCookie: false };
}

function assertCsrfSafeForCookieMutation(request: Request, url: URL, viaCookie: boolean): void {
  if (!viaCookie) return;
  const method = request.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return;

  const customHeader = request.headers.get('X-Requested-With');
  if (customHeader === 'CasplaOps') return;

  const origin = request.headers.get('Origin');
  if (origin && origin === url.origin) return;

  throw new D1AppError(403, 'csrf-blocked', 'Forbidden: Cross-site request blocked.');
}

function requireD1(env: Env): D1Database {
  if (!env.DB) {
    throw new D1AppError(
      503,
      'd1-not-bound',
      'Cloudflare D1 database binding (DB) is not configured. Run `npx wrangler d1 create casplabali-db` and add the database_id to wrangler.toml.'
    );
  }
  return env.DB;
}

async function resolveCaller(request: Request, url: URL, env: Env): Promise<{
  actor: D1ActorContext;
  token: string | null;
  viaCookie: boolean;
}> {
  const db = requireD1(env);
  const { token, viaCookie } = extractCallerToken(request);
  assertCsrfSafeForCookieMutation(request, url, viaCookie);
  const actor = await resolveActorFromToken(db as any, token, env.ADMIN_EMAIL);
  return { actor, token, viaCookie };
}

function isBlockedPrivateHost(hostname: string): boolean {
  const host = String(hostname || '')
    .toLowerCase()
    .trim()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === '::' ||
    host === 'metadata.google.internal' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localhost') ||
    host.startsWith('::ffff:')
  ) {
    return true;
  }

  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const [, aStr, bStr] = ipv4Match;
    const a = Number(aStr);
    const b = Number(bStr);
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    ) {
      return true;
    }
  }

  if (host.includes(':')) {
    const firstHextet = host.split(':')[0] || '';
    if (/^fe[89ab][0-9a-f]?$/i.test(firstHextet) || host.startsWith('fe80:')) return true;
    if (/^f[cd][0-9a-f]{0,2}$/i.test(firstHextet)) return true;
  }

  return false;
}

function stripJsonCodeFences(raw: string): string {
  let text = (raw || '').trim();
  if (text.includes('```json')) {
    text = text.split('```json')[1].split('```')[0].trim();
  } else if (text.includes('```')) {
    text = text.split('```')[1].split('```')[0].trim();
  }
  return text;
}

async function resolveGeminiKey(bodyKey: string | undefined, env: Env): Promise<string> {
  if (bodyKey && bodyKey.trim().length > 10) return bodyKey.trim();
  if (env.GEMINI_API_KEY && env.GEMINI_API_KEY.trim().length > 10) {
    return env.GEMINI_API_KEY.trim();
  }
  if (env.DB) {
    try {
      const commSettings = await rawGetDocument(env.DB as any, 'communicationSettings', 'global');
      if (commSettings?.geminiApiKey) return String(commSettings.geminiApiKey).trim();
    } catch {
      // ignore missing settings
    }
  }
  return '';
}

async function callGeminiRest(
  apiKey: string,
  params: {
    model?: string;
    contents: string | any[];
    systemInstruction?: string;
    responseMimeType?: string;
    responseSchema?: Record<string, any>;
    tools?: any[];
  }
): Promise<{ text: string; candidates?: any[] }> {
  const models = [params.model || 'gemini-2.5-flash', 'gemini-2.0-flash'];
  let lastErr: Error | null = null;

  for (const model of models) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model
    )}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const payload: Record<string, any> = {
      contents: Array.isArray(params.contents)
        ? params.contents
        : [{ role: 'user', parts: [{ text: params.contents }] }],
    };

    if (params.systemInstruction) {
      payload.systemInstruction = {
        parts: [{ text: params.systemInstruction }],
      };
    }

    const generationConfig: Record<string, any> = {};
    if (params.responseMimeType) {
      generationConfig.responseMimeType = params.responseMimeType;
    }
    if (params.responseSchema) {
      generationConfig.responseSchema = params.responseSchema;
    }
    if (Object.keys(generationConfig).length > 0) {
      payload.generationConfig = generationConfig;
    }
    if (params.tools && params.tools.length > 0) {
      payload.tools = params.tools;
    }

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    if (res.ok) {
      const data = (await res.json()) as any;
      const candidate = data?.candidates?.[0];
      const parts = candidate?.content?.parts || [];
      const text = parts.map((p: any) => p.text || '').join('');
      return { text, candidates: data?.candidates };
    }

    const errBody = await res.text().catch(() => '');
    lastErr = new Error(`Gemini (${model}) HTTP ${res.status}: ${errBody.slice(0, 300)}`);
    if (res.status !== 404 && res.status !== 429 && res.status !== 503) {
      break;
    }
  }

  throw lastErr || new Error('Gemini generation failed.');
}

async function resolveCommSettings(env: Env): Promise<Record<string, any>> {
  let settings: Record<string, any> = {};
  if (env.DB) {
    try {
      const doc = await rawGetDocument(env.DB as any, 'communicationSettings', 'global');
      if (doc) settings = doc;
    } catch {
      // use env defaults
    }
  }

  return {
    emailProvider: (settings.emailProvider || env.DEFAULT_EMAIL_PROVIDER || 'resend').toLowerCase(),
    senderEmail: settings.senderEmail || env.SENDER_EMAIL || 'noreply@casplabaligroup.com',
    senderName: settings.senderName || env.SENDER_NAME || 'Caspla Bali Group',
    adminNotificationEmail:
      settings.adminNotificationEmail || env.ADMIN_EMAIL || 'baliadventours@gmail.com',
    emailApiKey:
      settings.emailApiKey ||
      env.RESEND_API_KEY ||
      env.SENDGRID_API_KEY ||
      env.BREVO_API_KEY ||
      (env.MAILJET_API_KEY && env.MAILJET_API_SECRET
        ? `${env.MAILJET_API_KEY}:${env.MAILJET_API_SECRET}`
        : env.MJ_APIKEY_PUBLIC && env.MJ_APIKEY_PRIVATE
        ? `${env.MJ_APIKEY_PUBLIC}:${env.MJ_APIKEY_PRIVATE}`
        : ''),
    whatsappEnabled: settings.whatsappEnabled !== false,
    whatsappProvider: settings.whatsappProvider || 'openwa',
    openwaApiKey: settings.openwaApiKey || env.OPENWA_API_KEY || '',
    openwaBaseUrl:
      settings.openwaBaseUrl ||
      env.OPENWA_BASE_URL ||
      'https://openwa-dashboard-production-b24e.up.railway.app',
    openwaSessionId: settings.openwaSessionId || env.OPENWA_SESSION_ID || 'baliadventours',
    whapiToken: settings.whapiToken || env.WHAPI_TOKEN || '',
    wabaAccessToken: settings.wabaAccessToken || env.WABA_ACCESS_TOKEN || '',
    wabaPhoneNumberId: settings.wabaPhoneNumberId || env.WABA_PHONE_NUMBER_ID || '',
    wabaVerifyToken: settings.wabaVerifyToken || env.WABA_VERIFY_TOKEN || 'baliadventours',
    whatsappTemplates: settings.whatsappTemplates || {},
    adminNotificationPhone: settings.adminNotificationPhone || '',
  };
}

function maskSecret(val: string): string {
  if (!val) return 'undefined/empty';
  const trimmed = val.trim();
  if (trimmed.length < 8) return `present (length: ${trimmed.length})`;
  return `${trimmed.slice(0, 4)}...${trimmed.slice(-4)} (length: ${trimmed.length})`;
}

async function dispatchEmailHttp(
  config: Record<string, any>,
  payload: { to: string[]; subject: string; html: string; attachment?: any }
) {
  const provider = config.emailProvider;
  if (provider === 'none') {
    return { success: true, skipped: true, reason: 'Provider set to none' };
  }

  if (provider === 'gmail' || provider === 'smtp') {
    throw new Error(
      'Gmail SMTP TCP sockets are unsupported on Cloudflare Workers. Please select Resend, SendGrid, Brevo, or Mailjet in Communication Settings.'
    );
  }

  if (!config.emailApiKey) {
    throw new Error(`API key missing for email provider: ${provider}`);
  }

  if (provider === 'resend') {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.emailApiKey}`,
      },
      body: JSON.stringify({
        from: `${config.senderName} <${config.senderEmail}>`,
        to: payload.to.length === 1 ? payload.to[0] : payload.to,
        subject: payload.subject,
        html: payload.html,
        attachments: payload.attachment
          ? [{ content: payload.attachment.content, filename: payload.attachment.filename }]
          : [],
      }),
    });
    const data = (await res.json()) as any;
    if (!res.ok) throw new Error(data.message || JSON.stringify(data));
    return { success: true, data };
  }

  if (provider === 'sendgrid') {
    const res = await fetch('https://api.sendgrid.com/v3/mail/send', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.emailApiKey}`,
      },
      body: JSON.stringify({
        personalizations: [{ to: payload.to.map((email) => ({ email })) }],
        from: { email: config.senderEmail, name: config.senderName },
        subject: payload.subject,
        content: [{ type: 'text/html', value: payload.html }],
      }),
    });
    if (!res.ok) throw new Error(await res.text());
    return { success: true };
  }

  if (provider === 'brevo') {
    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'api-key': config.emailApiKey,
      },
      body: JSON.stringify({
        sender: { name: config.senderName, email: config.senderEmail },
        to: payload.to.map((email) => ({ email })),
        subject: payload.subject,
        htmlContent: payload.html,
      }),
    });
    if (!res.ok) throw new Error(await res.text());
    return { success: true };
  }

  if (provider === 'mailjet') {
    const [key, secret] = String(config.emailApiKey).split(':').map((s) => s.trim());
    if (!key || !secret) {
      throw new Error('Mailjet API_KEY:API_SECRET format required.');
    }
    const auth = btoa(`${key}:${secret}`);
    const res = await fetch('https://api.mailjet.com/v3.1/send', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Basic ${auth}`,
      },
      body: JSON.stringify({
        Messages: [
          {
            From: { Email: config.senderEmail, Name: config.senderName },
            To: payload.to.map((email) => ({ Email: email.trim() })),
            Subject: payload.subject,
            HTMLPart: payload.html,
          },
        ],
      }),
    });
    const data = (await res.json()) as any;
    if (!res.ok) throw new Error(JSON.stringify(data));
    return { success: true, data };
  }

  throw new Error(`Unsupported email provider on Cloudflare Worker: ${provider}`);
}

function normalizeIndoPhoneDigits(phone: string): string {
  const raw = phone.split('@')[0].replace(/\D/g, '');
  if (raw.startsWith('620')) return `62${raw.slice(3)}`;
  if (raw.startsWith('0')) return `62${raw.slice(1)}`;
  if (raw.startsWith('8')) return `62${raw}`;
  return raw;
}

function formatBookingTemplate(template: string, booking: any): string {
  if (!booking) return template;
  const replacements: Record<string, string> = {
    '{{customerName}}': booking.customerData?.fullName || booking.customerName || 'Guest',
    '{{tourTitle}}': booking.tourTitle || 'Bali Experience',
    '{{date}}': booking.date || '',
    '{{time}}': booking.time || booking.timeSlot || '',
    '{{bookingId}}': booking.id || '',
    '{{status}}': booking.status || '',
    '{{totalAmount}}': String(booking.totalAmount || 0),
  };
  let output = template;
  for (const [k, v] of Object.entries(replacements)) {
    output = output.split(k).join(v);
  }
  return output;
}

async function sendWhatsAppEdge(
  params: {
    number: string;
    message: string;
    file?: string;
    filename?: string;
    provider?: string;
    baseUrl?: string;
    token?: string;
    sessionId?: string;
    wabaAccessToken?: string;
    wabaPhoneNumberId?: string;
    wabaTemplateName?: string;
    wabaLanguageCode?: string;
  },
  comm: Record<string, any>
) {
  const provider = params.provider || comm.whatsappProvider || 'openwa';
  const digits = normalizeIndoPhoneDigits(params.number);

  if (provider === 'waba') {
    const token = params.wabaAccessToken || comm.wabaAccessToken;
    const phoneId = String(params.wabaPhoneNumberId || comm.wabaPhoneNumberId || '').trim();
    if (!token || !phoneId) {
      return { success: false, error: 'WABA credentials not configured.' };
    }
    if (!/^\d{5,30}$/.test(phoneId)) {
      return { success: false, error: 'Invalid WABA phone number ID.' };
    }
    const body: any = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: digits,
    };
    if (params.wabaTemplateName) {
      body.type = 'template';
      body.template = {
        name: params.wabaTemplateName,
        language: { code: params.wabaLanguageCode || 'id' },
        components: [{ type: 'body', parameters: [{ type: 'text', text: params.message }] }],
      };
    } else {
      body.type = 'text';
      body.text = { preview_url: false, body: params.message };
    }
    const res = await fetch(`https://graph.facebook.com/v19.0/${phoneId}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok) return { success: false, provider: 'waba', error: 'WhatsApp provider rejected the request.' };
    return { success: true, provider: 'waba', data };
  }

  if (provider === 'whapi') {
    const token = params.token || comm.whapiToken;
    if (!token) return { success: false, error: 'Whapi token missing.' };
    const res = await fetch('https://gate.whapi.cloud/messages/text', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ to: `${digits}@s.whatsapp.net`, body: params.message }),
    });
    const data = await res.json();
    if (!res.ok) return { success: false, provider: 'whapi', error: 'WhatsApp provider rejected the request.' };
    return { success: true, provider: 'whapi', data };
  }

  const baseUrl = String(params.baseUrl || comm.openwaBaseUrl || '').replace(/\/+$/, '');
  const apiKey = params.token || comm.openwaApiKey;
  const session = String(params.sessionId || comm.openwaSessionId || 'baliadventours').trim();
  if (!baseUrl) return { success: false, error: 'OpenWA base URL missing.' };
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(session)) {
    return { success: false, error: 'Invalid WhatsApp session ID.' };
  }
  let parsedBase: URL;
  try {
    parsedBase = new URL(baseUrl);
  } catch {
    return { success: false, error: 'Invalid OpenWA base URL.' };
  }
  if (parsedBase.protocol !== 'https:' || isBlockedPrivateHost(parsedBase.hostname)) {
    return { success: false, error: 'OpenWA base URL must be a public HTTPS host.' };
  }

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (apiKey) headers['x-api-key'] = apiKey;

  const endpoint = params.file ? `${baseUrl}/api/sendFile` : `${baseUrl}/api/sendText`;
  const res = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      session,
      chatId: `${digits}@c.us`,
      text: params.message,
      message: params.message,
      file: params.file,
      filename: params.filename,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return { success: false, provider: 'openwa', error: 'WhatsApp provider rejected the request.' };
  return { success: true, provider: 'openwa', data };
}

function escapeHtml(val: string): string {
  return val
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const SAFE_UPLOAD_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
  'image/avif',
  'application/pdf',
]);

export default {
  async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;
    const isSecure = url.protocol === 'https:';
    const cors = sameOriginCorsHeaders(request, url);

    if (request.method === 'OPTIONS' && pathname.startsWith('/api/')) {
      return new Response(null, { status: 204, headers: cors });
    }

    try {
      // -----------------------------------------------------------------------
      // 1. Health & Runtime Config
      // -----------------------------------------------------------------------
      if (pathname === '/api/health' && request.method === 'GET') {
        let d1Status = env.DB ? 'configured' : 'missing';
        if (env.DB) {
          try {
            await ensureD1Schema(env.DB as any);
            await env.DB.prepare('SELECT 1 AS ok').first();
            d1Status = 'connected';
          } catch {
            d1Status = 'error';
          }
        }
        return json(
          {
            status: 'ok',
            runtime: 'cloudflare-workers',
            database: 'cloudflare-d1',
            auth: 'd1-native',
            d1Status,
            r2Uploads: Boolean(env.UPLOADS),
            timestamp: new Date().toISOString(),
          },
          200,
          cors
        );
      }

      if (pathname === '/api/runtime-config' && request.method === 'GET') {
        return json(
          {
            runtime: 'cloudflare-workers',
            database: 'd1',
          },
          200,
          cors
        );
      }

      if (pathname === '/api/kiosk/lookup' && request.method === 'GET') {
        if (!checkRateLimit(`kiosk:${getClientIp(request)}`, 30, 5 * 60 * 1000)) {
          return json({ error: 'Too many lookup requests. Please wait a moment.' }, 429, cors);
        }
        const db = requireD1(env);
        const code = url.searchParams.get('code') || url.searchParams.get('uid') || '';
        const lookup = await d1KioskLookupBand(db as any, code);
        return json(lookup, 200, {
          ...cors,
          'Cache-Control': 'no-store',
        });
      }

      // -----------------------------------------------------------------------
      // 2. Native Cloudflare D1 Authentication API
      // -----------------------------------------------------------------------
      if (pathname === '/api/auth/signup' && request.method === 'POST') {
        if (!checkRateLimit(`auth:${getClientIp(request)}`, 20, 10 * 60 * 1000)) {
          return json({ error: 'Too many authentication attempts. Please try again later.' }, 429, cors);
        }
        const db = requireD1(env);
        const body = (await request.json().catch(() => ({}))) as {
          email?: string;
          password?: string;
          displayName?: string;
        };
        const res = await d1AuthSignUp(
          db as any,
          {
            email: String(body.email || ''),
            password: String(body.password || ''),
            displayName: body.displayName,
          },
          env.ADMIN_EMAIL
        );
        return json(res, 200, {
          ...cors,
          'Set-Cookie': buildSessionCookieHeader(res.token, isSecure),
        });
      }

      if (pathname === '/api/auth/signin' && request.method === 'POST') {
        if (!checkRateLimit(`auth:${getClientIp(request)}`, 20, 10 * 60 * 1000)) {
          return json({ error: 'Too many login attempts. Please try again later.' }, 429, cors);
        }
        const db = requireD1(env);
        const body = (await request.json().catch(() => ({}))) as {
          email?: string;
          password?: string;
        };
        const res = await d1AuthSignIn(
          db as any,
          {
            email: String(body.email || ''),
            password: String(body.password || ''),
          },
          env.ADMIN_EMAIL
        );
        return json(res, 200, {
          ...cors,
          'Set-Cookie': buildSessionCookieHeader(res.token, isSecure),
        });
      }

      if (pathname === '/api/auth/session' && request.method === 'GET') {
        const { actor } = await resolveCaller(request, url, env);
        const noStoreHeaders = { ...cors, 'Cache-Control': 'no-store' };
        if (!actor.authenticated || !actor.uid) {
          return json({ user: null }, 200, noStoreHeaders);
        }
        return json(
          {
            user: {
              uid: actor.uid,
              email: actor.email,
              displayName: actor.displayName || actor.email?.split('@')[0] || '',
              photoURL: actor.photoURL,
              role: actor.role,
            },
          },
          200,
          noStoreHeaders
        );
      }

      if (pathname === '/api/auth/signout' && request.method === 'POST') {
        const db = requireD1(env);
        const { token, viaCookie } = extractCallerToken(request);
        assertCsrfSafeForCookieMutation(request, url, viaCookie);
        await d1AuthSignOut(db as any, token);
        return json(
          { signedOut: true },
          200,
          {
            ...cors,
            'Set-Cookie': buildClearCookieHeader(isSecure),
          }
        );
      }

      if (pathname === '/api/auth/profile' && request.method === 'POST') {
        const db = requireD1(env);
        const { token, viaCookie } = extractCallerToken(request);
        assertCsrfSafeForCookieMutation(request, url, viaCookie);
        if (!token) {
          return json({ error: 'Unauthorized: Please sign in again.', code: 'auth/unauthorized' }, 401, cors);
        }
        const body = (await request.json().catch(() => ({}))) as {
          displayName?: string;
          photoURL?: string;
          email?: string;
          newPassword?: string;
        };
        const updated = await d1AuthUpdateProfile(db as any, token, body, env.ADMIN_EMAIL);
        return json(updated, 200, cors);
      }

      if (pathname === '/api/auth/admin-provision' && request.method === 'POST') {
        const db = requireD1(env);
        const { token, viaCookie } = extractCallerToken(request);
        assertCsrfSafeForCookieMutation(request, url, viaCookie);
        if (!token) {
          return json({ error: 'Unauthorized: Super Admin or Manager sign in required.', code: 'auth/unauthorized' }, 401, cors);
        }
        const body = (await request.json().catch(() => ({}))) as {
          email?: string;
          password?: string;
          displayName?: string;
          role?: string;
        };
        const res = await d1AuthAdminProvisionUser(
          db as any,
          token,
          {
            email: String(body.email || ''),
            password: String(body.password || ''),
            displayName: String(body.displayName || ''),
            role: body.role,
          },
          env.ADMIN_EMAIL
        );
        return json(res, 200, cors);
      }

      if (pathname === '/api/auth/forgot-password' && request.method === 'POST') {
        if (!checkRateLimit(`reset:${getClientIp(request)}`, 8, 15 * 60 * 1000)) {
          return json({ error: 'Too many reset requests. Please try again later.' }, 429, cors);
        }
        const db = requireD1(env);
        const body = (await request.json().catch(() => ({}))) as { email?: string };
        const cleanEmail = String(body.email || '').trim().toLowerCase();
        if (!cleanEmail || !cleanEmail.includes('@')) {
          return json({ error: 'Please enter a valid email address.' }, 400, cors);
        }

        const isLocalDev = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
        const trustedOrigin = (env.APP_URL || (isLocalDev ? url.origin : '')).replace(/\/+$/, '');
        if (!trustedOrigin) {
          logSecurityEvent('missing_app_url_reset', { path: pathname });
          return json({ error: 'Password reset service is not configured.' }, 503, cors);
        }

        const resetPayload = await d1AuthCreateResetToken(db as any, cleanEmail, env.ADMIN_EMAIL);
        if (resetPayload.found && resetPayload.token) {
          const resetLink = `${trustedOrigin}/login?mode=reset&token=${encodeURIComponent(
            resetPayload.token
          )}`;
          const comm = await resolveCommSettings(env);
          const safeRecipientName = escapeHtml(resetPayload.displayName || cleanEmail.split('@')[0]);
          const safeEmail = escapeHtml(cleanEmail);

          await dispatchEmailHttp(comm, {
            to: [cleanEmail],
            subject: 'Reset your Caspla Bali Group password',
            html: `
              <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 560px; margin: 0 auto; padding: 32px 24px; color: #0F172A; background: #FFFFFF;">
                <h2 style="margin: 0 0 12px; font-size: 20px; color: #0F766E;">Reset your Caspla Bali Group password</h2>
                <p style="margin: 0 0 16px; font-size: 14px; line-height: 1.6; color: #334155;">
                  Hello ${safeRecipientName},<br/><br/>
                  Follow the button below to set a new password for <strong>${safeEmail}</strong>. This link expires in 1 hour.
                </p>
                <div style="margin: 24px 0;">
                  <a href="${resetLink}" style="display: inline-block; padding: 12px 22px; background: #0F766E; color: #FFFFFF; text-decoration: none; font-weight: 600; font-size: 14px; border-radius: 10px;">
                    Reset Password
                  </a>
                </div>
                <p style="margin: 0 0 12px; font-size: 12px; line-height: 1.5; color: #64748B; word-break: break-all;">
                  Or copy and paste this link into your browser:<br/>
                  <a href="${resetLink}" style="color: #0F766E;">${resetLink}</a>
                </p>
                <p style="margin: 24px 0 0; font-size: 12px; color: #94A3B8;">
                  If you didn't request this password reset, you can safely ignore this email.
                </p>
              </div>
            `,
          });
        }

        return json({ success: true }, 200, cors);
      }

      if (pathname === '/api/auth/confirm-reset' && request.method === 'POST') {
        const db = requireD1(env);
        const body = (await request.json().catch(() => ({}))) as {
          token?: string;
          newPassword?: string;
        };
        const res = await d1AuthConfirmPasswordReset(
          db as any,
          {
            token: String(body.token || ''),
            newPassword: String(body.newPassword || ''),
          },
          env.ADMIN_EMAIL
        );
        return json(res, 200, {
          ...cors,
          'Set-Cookie': buildSessionCookieHeader(res.token, isSecure),
        });
      }

      if (pathname === '/api/auth/google' && request.method === 'POST') {
        if (!checkRateLimit(`auth:${getClientIp(request)}`, 20, 10 * 60 * 1000)) {
          return json({ error: 'Too many authentication attempts. Please try again later.' }, 429, cors);
        }
        const db = requireD1(env);
        const body = (await request.json().catch(() => ({}))) as { idToken?: string };
        const res = await d1AuthSignInWithGoogle(
          db as any,
          String(body.idToken || ''),
          env.ADMIN_EMAIL,
          env.GOOGLE_CLIENT_ID
        );
        return json(res, 200, {
          ...cors,
          'Set-Cookie': buildSessionCookieHeader(res.token, isSecure),
        });
      }

      // -----------------------------------------------------------------------
      // 3. Cloudflare D1 Document CRUD & Transactional API (RBAC-Enforced)
      // -----------------------------------------------------------------------
      if (pathname === '/api/d1/list' && request.method === 'POST') {
        const db = requireD1(env);
        const { actor } = await resolveCaller(request, url, env);
        const body = (await request.json().catch(() => ({}))) as any;
        const rows = await d1ListCollection(db as any, actor, {
          collection: String(body.collection || ''),
          limit: body.limit,
          status: body.status,
          userId: body.userId,
          bookingId: body.bookingId,
          email: body.email,
          chatId: body.chatId,
        });
        return json({ data: rows }, 200, cors);
      }

      if (pathname === '/api/d1/get' && request.method === 'POST') {
        const db = requireD1(env);
        const { actor } = await resolveCaller(request, url, env);
        const body = (await request.json().catch(() => ({}))) as any;
        const doc = await d1GetDocument(
          db as any,
          actor,
          String(body.collection || ''),
          String(body.docId || '')
        );
        return json({ data: doc }, 200, cors);
      }

      if (pathname === '/api/d1/upsert' && request.method === 'POST') {
        const db = requireD1(env);
        const { actor } = await resolveCaller(request, url, env);
        const body = (await request.json().catch(() => ({}))) as any;
        const res = await d1UpsertDocument(db as any, actor, {
          collection: String(body.collection || ''),
          docId: String(body.docId || ''),
          data: body.data || {},
          merge: body.merge,
        });
        return json(res, 200, cors);
      }

      if (pathname === '/api/d1/delete' && request.method === 'POST') {
        const db = requireD1(env);
        const { actor } = await resolveCaller(request, url, env);
        const body = (await request.json().catch(() => ({}))) as any;
        const res = await d1DeleteDocument(
          db as any,
          actor,
          String(body.collection || ''),
          String(body.docId || '')
        );
        return json(res, 200, cors);
      }

      if (pathname === '/api/bookings/create' && request.method === 'POST') {
        if (!checkRateLimit(`booking:${getClientIp(request)}`, 15, 10 * 60 * 1000)) {
          return json({ error: 'Too many booking requests. Please wait a few minutes.' }, 429, cors);
        }
        const db = requireD1(env);
        const { actor } = await resolveCaller(request, url, env);
        const body = (await request.json().catch(() => ({}))) as any;
        const created = await d1CreatePublicBooking(db as any, actor, {
          tourId: String(body.tourId || ''),
          packageName: body.packageName,
          date: String(body.date || ''),
          time: body.time,
          adults: Number(body.adults || 0),
          children: Number(body.children || 0),
          selectedTransportId: body.selectedTransportId ?? body.selectedTransport?.id ?? null,
          selectedAddOns: Array.isArray(body.selectedAddOns) ? body.selectedAddOns : [],
          couponCode: body.couponCode,
          paymentMethod: body.paymentMethod,
          customerId: body.customerId,
          customerData: body.customerData || {},
        });
        return json(created, 201, cors);
      }

      if (pathname === '/api/coupons/validate' && request.method === 'POST') {
        if (!checkRateLimit(`coupon:${getClientIp(request)}`, 20, 5 * 60 * 1000)) {
          return json({ error: 'Too many coupon attempts. Please wait a moment.' }, 429, cors);
        }
        const db = requireD1(env);
        const body = (await request.json().catch(() => ({}))) as { code?: string; subtotal?: number };
        const code = String(body.code || '').trim().toUpperCase();
        if (!code || code.length > 64) {
          return json({ valid: false, error: 'Invalid coupon code.' }, 400, cors);
        }
        await ensureD1Schema(db as any);
        const row = await db
          .prepare('SELECT doc_id, data FROM documents WHERE collection = ? LIMIT 500')
          .bind('coupons')
          .all();
        const docs = Array.isArray((row as any)?.results) ? (row as any).results : [];
        let matched: any = null;
        for (const r of docs) {
          try {
            const parsed = JSON.parse(String(r.data || '{}'));
            if (parsed?.isActive && String(parsed?.code || '').trim().toUpperCase() === code) {
              matched = { id: r.doc_id, ...parsed };
              break;
            }
          } catch {
            // skip malformed doc
          }
        }
        if (!matched) {
          return json({ valid: false, error: 'Invalid or expired coupon code.' }, 404, cors);
        }
        const nowMs = Date.now();
        if (matched.expiryDate) {
          const exp = new Date(matched.expiryDate).getTime();
          if (Number.isFinite(exp) && exp < nowMs) {
            return json({ valid: false, error: 'This coupon has expired.' }, 400, cors);
          }
        }
        const subtotal = Number(body.subtotal || 0);
        const minValue = Number(matched.minBookingValue || 0);
        if (minValue > 0 && subtotal > 0 && subtotal < minValue) {
          return json({ valid: false, error: `Minimum booking value is Rp ${minValue.toLocaleString('id-ID')}.`, minBookingValue: minValue }, 400, cors);
        }
        return json(
          {
            valid: true,
            coupon: {
              id: matched.id,
              code: matched.code,
              discountType: matched.discountType,
              discountValue: matched.discountValue,
              minBookingValue: matched.minBookingValue || 0,
              maxDiscount: matched.maxDiscount || null,
              isActive: true,
            },
          },
          200,
          cors
        );
      }

      if (pathname === '/api/bookings/lookup' && request.method === 'POST') {
        if (!checkRateLimit(`lookup:${getClientIp(request)}`, 15, 5 * 60 * 1000)) {
          return json({ error: 'Too many lookup requests. Please wait a few minutes.' }, 429, cors);
        }
        const db = requireD1(env);
        const body = (await request.json().catch(() => ({}))) as { bookingId?: string; email?: string };
        const bookingRef = String(body.bookingId || '').trim();
        const email = String(body.email || '').trim().toLowerCase();
        if (!bookingRef || !email || !email.includes('@')) {
          return json({ error: 'Booking reference and email address are required.' }, 400, cors);
        }
        await ensureD1Schema(db as any);
        let found: any = await rawGetDocument(db as any, 'bookings', bookingRef);
        if (!found) {
          const refLower = bookingRef.toLowerCase();
          const candidates = await db
            .prepare('SELECT doc_id, data FROM documents WHERE collection = ? AND LOWER(email) = ? LIMIT 100')
            .bind('bookings', email)
            .all();
          const rows = Array.isArray((candidates as any)?.results) ? (candidates as any).results : [];
          for (const r of rows) {
            const id = String(r.doc_id || '');
            if (id.toLowerCase() === refLower || id.toLowerCase().endsWith(refLower)) {
              try {
                found = { id, ...JSON.parse(String(r.data || '{}')) };
                break;
              } catch {
                // ignore malformed
              }
            }
          }
        }
        const foundEmail = String(found?.customerData?.email || found?.email || '').trim().toLowerCase();
        if (!found || foundEmail !== email) {
          return json({ error: 'Booking not found or email does not match.' }, 404, cors);
        }
        return json(
          {
            booking: {
              id: found.id,
              tourTitle: found.tourTitle || '',
              packageName: found.packageName || '',
              date: found.date || '',
              time: found.time || '',
              participants: found.participants || { adults: 0, children: 0 },
              totalAmount: Number(found.totalAmount || 0),
              status: found.status || 'pending',
              paymentStatus: found.paymentStatus || 'pending',
              customerData: {
                fullName: found.customerData?.fullName || '',
                email: foundEmail,
                pickupAddress: found.customerData?.pickupAddress || '',
              },
            },
          },
          200,
          { ...cors, 'Cache-Control': 'no-store' }
        );
      }

      if (pathname === '/api/payments/paypal/verify' && request.method === 'POST') {
        if (!checkRateLimit(`pay:${getClientIp(request)}`, 20, 10 * 60 * 1000)) {
          return json({ error: 'Too many payment verification attempts.' }, 429, cors);
        }
        const db = requireD1(env);
        const { actor } = await resolveCaller(request, url, env);
        const body = (await request.json().catch(() => ({}))) as {
          bookingId?: string;
          orderId?: string;
        };
        const bookingId = String(body.bookingId || '').trim();
        const orderId = String(body.orderId || '').trim();
        if (!bookingId || !orderId || !/^[A-Za-z0-9_-]{4,80}$/.test(orderId)) {
          return json({ error: 'Valid bookingId and PayPal orderId are required.' }, 400, cors);
        }

        const paySettings = (await rawGetDocument(db as any, 'settings', 'payment')) || {};
        const mode = String(env.PAYPAL_MODE || paySettings.paypalMode || 'sandbox').toLowerCase();
        const isLive = mode === 'live';
        const clientId = String(
          isLive
            ? env.PAYPAL_CLIENT_ID || paySettings.paypalClientId || ''
            : env.PAYPAL_SANDBOX_CLIENT_ID || paySettings.paypalSandboxClientId || env.PAYPAL_CLIENT_ID || paySettings.paypalClientId || ''
        ).trim();
        const clientSecret = String(
          isLive
            ? env.PAYPAL_CLIENT_SECRET || paySettings.paypalSecret || ''
            : env.PAYPAL_SANDBOX_SECRET || paySettings.paypalSandboxSecret || env.PAYPAL_CLIENT_SECRET || paySettings.paypalSecret || ''
        ).trim();

        if (!clientId || !clientSecret) {
          logSecurityEvent('paypal_secret_missing', { bookingId });
          return json(
            { error: 'PayPal server verification is not configured. Booking remains pending manual verification.' },
            503,
            cors
          );
        }

        const ppBase = isLive ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com';
        const tokenRes = await fetch(`${ppBase}/v1/oauth2/token`, {
          method: 'POST',
          headers: {
            Authorization: `Basic ${btoa(`${clientId}:${clientSecret}`)}`,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: 'grant_type=client_credentials',
        });
        if (!tokenRes.ok) {
          logSecurityEvent('paypal_oauth_failed', { bookingId, status: tokenRes.status });
          return json({ error: 'Could not authenticate with PayPal verification API.' }, 502, cors);
        }
        const tokenData = (await tokenRes.json()) as { access_token?: string };
        const accessToken = tokenData.access_token;
        if (!accessToken) {
          return json({ error: 'Invalid PayPal token response.' }, 502, cors);
        }

        const orderRes = await fetch(`${ppBase}/v2/checkout/orders/${encodeURIComponent(orderId)}`, {
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        if (!orderRes.ok) {
          logSecurityEvent('paypal_order_lookup_failed', { bookingId, orderId, status: orderRes.status });
          return json({ error: 'PayPal order verification failed.' }, 400, cors);
        }
        const order = (await orderRes.json()) as any;
        if (String(order?.status || '').toUpperCase() !== 'COMPLETED') {
          return json(
            { error: `PayPal order status is ${String(order?.status || 'UNKNOWN')}, not COMPLETED.` },
            400,
            cors
          );
        }

        const purchaseUnit = Array.isArray(order?.purchase_units) ? order.purchase_units[0] : null;
        const expectedMerchantId = String(paySettings.paypalMerchantId || '').trim();
        const actualMerchantId = String(purchaseUnit?.payee?.merchant_id || '').trim();
        if (expectedMerchantId && actualMerchantId && expectedMerchantId !== actualMerchantId) {
          logSecurityEvent('paypal_payee_mismatch', { bookingId, orderId });
          return json({ error: 'PayPal payee does not match merchant account.' }, 400, cors);
        }

        const verifiedAmount = Number(purchaseUnit?.amount?.value ?? 0);
        const verifiedCurrency = String(purchaseUnit?.amount?.currency_code || '');
        const customId = purchaseUnit?.custom_id ? String(purchaseUnit.custom_id).trim() : undefined;
        if (!Number.isFinite(verifiedAmount) || verifiedAmount <= 0) {
          return json({ error: 'Verified PayPal payment amount is invalid.' }, 400, cors);
        }

        const updatedBooking = await d1MarkBookingPaidFromVerifiedPayment(db as any, bookingId, {
          paymentId: orderId,
          paymentMethod: 'paypal',
          verifiedAmount,
          verifiedCurrency,
          customId,
        });
        const isOwnerOrStaff =
          actor.isStaff ||
          (actor.authenticated && actor.uid && updatedBooking.userId && actor.uid === updatedBooking.userId);
        if (!isOwnerOrStaff) {
          return json(
            {
              verified: true,
              bookingId: updatedBooking.id,
              status: updatedBooking.status,
              paymentStatus: updatedBooking.paymentStatus,
            },
            200,
            cors
          );
        }
        return json({ verified: true, booking: updatedBooking }, 200, cors);
      }

      if (pathname === '/api/d1/reserve-inventory' && request.method === 'POST') {
        if (!checkRateLimit(`inv:${getClientIp(request)}`, 20, 5 * 60 * 1000)) {
          return json({ error: 'Too many inventory reservation requests.' }, 429, cors);
        }
        const db = requireD1(env);
        const { actor } = await resolveCaller(request, url, env);
        if (!actor.isStaff) {
          return json({ error: 'Forbidden: Staff authorization required to adjust inventory.' }, 403, cors);
        }
        const body = (await request.json().catch(() => ({}))) as any;
        const res = await d1ReserveInventory(db as any, {
          tourId: String(body.tourId || ''),
          date: String(body.date || ''),
          quantity: Number(body.quantity || 0),
        });
        return json(res, 200, cors);
      }

      if (pathname === '/api/d1/deduct-wristband' && request.method === 'POST') {
        const db = requireD1(env);
        const { actor } = await resolveCaller(request, url, env);
        const body = (await request.json().catch(() => ({}))) as any;
        const res = await d1DeductWristbandCoins(db as any, actor, {
          bandDocId: String(body.bandDocId || ''),
          amount: Number(body.amount || 0),
          idempotencyKey: String(body.idempotencyKey || ''),
          itemName: body.itemName,
          station: body.station,
          cashierId: body.cashierId,
        });
        return json(res, 200, cors);
      }

      if (pathname === '/api/pos/atomic-commit' && request.method === 'POST') {
        const db = requireD1(env);
        const { actor } = await resolveCaller(request, url, env);
        const body = (await request.json().catch(() => ({}))) as any;
        const res = await d1PosAtomicCommit(db as any, actor, body);
        return json(res, 200, cors);
      }

      // -----------------------------------------------------------------------
      // 4. Media Upload & Delivery (Cloudflare R2 or D1 BLOB)
      // -----------------------------------------------------------------------
      if (pathname === '/api/upload' && request.method === 'POST') {
        const db = requireD1(env);
        const { actor } = await resolveCaller(request, url, env);
        if (!actor.authenticated) {
          return json({ error: 'Unauthorized: Sign in required to upload files.' }, 401, cors);
        }

        const formData = await request.formData();
        const fileEntry = formData.get('image') || formData.get('file');
        if (!fileEntry || typeof fileEntry === 'string') {
          return json({ error: 'No image file uploaded.' }, 400, cors);
        }
        const file = fileEntry as File;
        const buffer = await file.arrayBuffer();
        const maxSize = env.UPLOADS ? 15 * 1024 * 1024 : 4 * 1024 * 1024;
        if (buffer.byteLength > maxSize) {
          return json(
            {
              error: env.UPLOADS
                ? 'File exceeds 15 MB limit.'
                : 'File exceeds 4 MB D1 upload limit. Compress the image or bind an R2 bucket.',
            },
            413,
            cors
          );
        }

        const declaredMime = (file.type || '').toLowerCase().split(';')[0].trim();
        const detectedMime = detectImageMimeFromMagicBytes(new Uint8Array(buffer));
        if (!detectedMime || (declaredMime && !SAFE_UPLOAD_MIME_TYPES.has(declaredMime))) {
          return json(
            { error: 'Unsupported or invalid image file. Only genuine JPEG, PNG, WebP, GIF, and AVIF images are allowed.' },
            415,
            cors
          );
        }
        const mime = detectedMime;
        const docId = `upl_${Date.now()}_${randomHex(6)}`;
        const safeName = (file.name || 'upload.webp').replace(/[^\w.-]/g, '_').slice(0, 120);
        const now = new Date().toISOString();

        await ensureD1Schema(db as any);

        let r2Key: string | null = null;
        if (env.UPLOADS) {
          r2Key = `uploads/${docId}_${safeName}`;
          await env.UPLOADS.put(r2Key, buffer, {
            httpMetadata: { contentType: mime },
          });
          await db
            .prepare(
              `INSERT INTO uploads (doc_id, name, mimetype, size, r2_key, blob_data, created_at)
               VALUES (?, ?, ?, ?, ?, NULL, ?)`
            )
            .bind(docId, safeName, mime, buffer.byteLength, r2Key, now)
            .run();
        } else {
          await db
            .prepare(
              `INSERT INTO uploads (doc_id, name, mimetype, size, r2_key, blob_data, created_at)
               VALUES (?, ?, ?, ?, NULL, ?, ?)`
            )
            .bind(docId, safeName, mime, buffer.byteLength, new Uint8Array(buffer), now)
            .run();
        }

        const publicUrl = `/api/uploads/${docId}`;
        await rawUpsertDocument(
          db as any,
          'uploads',
          docId,
          {
            id: docId,
            name: safeName,
            url: publicUrl,
            mimetype: mime,
            size: buffer.byteLength,
            storage: r2Key ? 'r2' : 'd1',
            createdAt: now,
          },
          false
        );

        return json(
          {
            success: true,
            id: docId,
            url: publicUrl,
            name: safeName,
            mimetype: mime,
            size: buffer.byteLength,
          },
          200,
          cors
        );
      }

      if (pathname.startsWith('/api/uploads/') && request.method === 'GET') {
        const db = requireD1(env);
        await ensureD1Schema(db as any);
        const docId = decodeURIComponent(pathname.slice('/api/uploads/'.length));
        const row: any = await db
          .prepare('SELECT mimetype, r2_key, blob_data FROM uploads WHERE doc_id = ? LIMIT 1')
          .bind(docId)
          .first();

        if (!row) {
          return new Response('File not found', { status: 404 });
        }

        const contentType = SAFE_UPLOAD_MIME_TYPES.has(String(row.mimetype || '').toLowerCase())
          ? String(row.mimetype)
          : 'application/octet-stream';

        if (row.r2_key && env.UPLOADS) {
          const obj = await env.UPLOADS.get(String(row.r2_key));
          if (!obj) return new Response('File not found', { status: 404 });
          return new Response(obj.body as any, {
            status: 200,
            headers: {
              'Content-Type': contentType,
              'X-Content-Type-Options': 'nosniff',
              'Cache-Control': 'public, max-age=31536000, immutable',
            },
          });
        }

        if (row.blob_data) {
          const bytes =
            row.blob_data instanceof Uint8Array
              ? row.blob_data
              : new Uint8Array(row.blob_data as ArrayBuffer | number[]);
          return new Response(bytes, {
            status: 200,
            headers: {
              'Content-Type': contentType,
              'X-Content-Type-Options': 'nosniff',
              'Cache-Control': 'public, max-age=31536000, immutable',
            },
          });
        }

        return new Response('File not found', { status: 404 });
      }

      // -----------------------------------------------------------------------
      // 5. Hardened Image Proxy (SSRF-Protected)
      // -----------------------------------------------------------------------
      if (pathname === '/api/image-proxy' && request.method === 'GET') {
        if (!checkRateLimit(`imgproxy:${getClientIp(request)}`, 60, 60 * 1000)) {
          return new Response('Too many requests', { status: 429 });
        }
        const imageUrl = url.searchParams.get('url');
        if (!imageUrl) {
          return new Response('url query parameter is required', { status: 400 });
        }
        let currentUrl: URL;
        try {
          currentUrl = new URL(imageUrl);
        } catch {
          return new Response('Invalid URL', { status: 400 });
        }
        if (currentUrl.protocol !== 'http:' && currentUrl.protocol !== 'https:') {
          return new Response('Forbidden protocol', { status: 403 });
        }
        if (currentUrl.username || currentUrl.password || isBlockedPrivateHost(currentUrl.hostname)) {
          return new Response('Forbidden host', { status: 403 });
        }

        const ALLOWED_RASTER = new Set([
          'image/jpeg',
          'image/png',
          'image/webp',
          'image/gif',
          'image/avif',
        ]);
        const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
        let upstream: Response | null = null;
        for (let hop = 0; hop <= 3; hop += 1) {
          upstream = await fetch(currentUrl.toString(), {
            redirect: 'manual',
            headers: {
              'User-Agent':
                'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36',
              Referer: `${currentUrl.protocol}//${currentUrl.host}/`,
              Accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif',
            },
          });
          if (upstream.status >= 300 && upstream.status < 400) {
            const loc = upstream.headers.get('Location');
            if (!loc || hop === 3) {
              return new Response('Too many or invalid redirects', { status: 400 });
            }
            let nextUrl: URL;
            try {
              nextUrl = new URL(loc, currentUrl);
            } catch {
              return new Response('Invalid redirect URL', { status: 400 });
            }
            if (
              (nextUrl.protocol !== 'http:' && nextUrl.protocol !== 'https:') ||
              nextUrl.username ||
              nextUrl.password ||
              isBlockedPrivateHost(nextUrl.hostname)
            ) {
              return new Response('Forbidden redirect target', { status: 403 });
            }
            currentUrl = nextUrl;
            continue;
          }
          break;
        }
        if (!upstream || !upstream.ok) {
          return new Response('Upstream image fetch failed', { status: upstream?.status || 502 });
        }
        const mime = (upstream.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
        if (!ALLOWED_RASTER.has(mime)) {
          return new Response('Unsupported media type', { status: 415 });
        }
        const contentLen = Number(upstream.headers.get('Content-Length') || '0');
        if (contentLen > MAX_IMAGE_BYTES) {
          return new Response('Image too large', { status: 413 });
        }
        const buf = await upstream.arrayBuffer();
        if (buf.byteLength > MAX_IMAGE_BYTES) {
          return new Response('Image too large', { status: 413 });
        }
        return new Response(buf, {
          status: 200,
          headers: {
            'Content-Type': mime,
            'Content-Security-Policy': "default-src 'none'; sandbox",
            'X-Content-Type-Options': 'nosniff',
            'X-Frame-Options': 'DENY',
            'Cache-Control': 'public, max-age=2592000',
          },
        });
      }

      // -----------------------------------------------------------------------
      // 6. Email Sending & Diagnostics
      // -----------------------------------------------------------------------
      if (pathname === '/api/send-email' && request.method === 'POST') {
        const db = requireD1(env);
        const body = (await request.json()) as any;
        const { actor: caller } = await resolveCaller(request, url, env);
        const { to, subject, html, type, booking } = body || {};

        if (!checkRateLimit(`email:${getClientIp(request)}`, 20, 10 * 60 * 1000)) {
          return json({ error: 'Too many email requests. Please wait a moment.' }, 429, cors);
        }

        const comm = await resolveCommSettings(env);
        let recipients: string[];
        let finalSubject: string;
        let finalHtml: string;

        if (caller.isStaff) {
          recipients = Array.isArray(to) ? to.map(String) : [String(to || comm.adminNotificationEmail)];
          finalSubject = String(subject || `Caspla Bali Notification (${type || 'update'})`);
          finalHtml =
            typeof html === 'string' && html.trim()
              ? html
              : `<p>${escapeHtml(String(subject || 'Notification from Caspla Bali Group'))}</p>`;
        } else if (type === 'trip_plan') {
          if (!caller.authenticated || !caller.email) {
            return json({ error: 'Authentication required to email a trip plan.' }, 401, cors);
          }
          recipients = [caller.email];
          finalSubject = String(subject || 'Your Caspla Bali Trip Plan').slice(0, 160);
          finalHtml = `<div style="font-family:sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#0F172A"><h2>Your Bali Trip Plan</h2><p>${escapeHtml(String(finalSubject))}</p></div>`;
        } else {
          const bookingId = String(booking?.id || '').trim();
          const persistedBooking = bookingId
            ? await rawGetDocument(db as any, 'bookings', bookingId)
            : null;
          if (!persistedBooking) {
            return json({ error: 'Unauthorized: Valid booking reference required.' }, 403, cors);
          }
          if (caller.authenticated && persistedBooking.userId && persistedBooking.userId !== caller.uid && persistedBooking.userId !== 'anonymous') {
            return json({ error: 'Forbidden: You do not own this booking.' }, 403, cors);
          }
          const guestTypes = new Set([
            'booking_pending',
            'booking_confirmed',
            'admin_new_booking',
            'booking_changed',
            'booking_status_updated',
            'tour_completed_review_request',
          ]);
          if (typeof type !== 'string' || !guestTypes.has(type)) {
            return json({ error: 'Forbidden: Not permitted to send this email type.' }, 403, cors);
          }
          const bookingEmail = String(persistedBooking.customerData?.email || '').trim().toLowerCase();
          recipients =
            type === 'admin_new_booking'
              ? [comm.adminNotificationEmail]
              : bookingEmail
              ? [bookingEmail]
              : [];
          if (recipients.length === 0) {
            return json({ error: 'No verified recipient found for booking.' }, 400, cors);
          }
          const safeRef = escapeHtml(bookingId.slice(-8).toUpperCase());
          const safeTour = escapeHtml(persistedBooking.tourTitle || 'Caspla Bali Experience');
          const safeDate = escapeHtml(persistedBooking.date || 'TBA');
          const safeStatus = escapeHtml(persistedBooking.status || 'pending');
          finalSubject = `Caspla Bali Booking Update (#${safeRef})`;
          finalHtml = `<div style="font-family:sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#0F172A"><h2>Booking Reference #${safeRef}</h2><p><strong>Experience:</strong> ${safeTour}</p><p><strong>Date:</strong> ${safeDate}</p><p><strong>Status:</strong> ${safeStatus}</p></div>`;
        }

        const result = await dispatchEmailHttp(comm, {
          to: recipients,
          subject: finalSubject,
          html: finalHtml,
        });

        try {
          await rawUpsertDocument(
            db as any,
            'email_logs',
            `log_${Date.now()}_${randomHex(4)}`,
            {
              to: recipients.join(', '),
              type: type || 'custom',
              bookingId: booking?.id || null,
              subject: subject || 'Notification',
              status: result.skipped ? 'skipped' : 'sent',
              provider: comm.emailProvider,
              createdAt: new Date().toISOString(),
            },
            false
          );
        } catch {
          // non-fatal log error
        }

        return json(result, 200, cors);
      }

      if (pathname === '/api/admin/email-diagnostic' && request.method === 'GET') {
        const db = requireD1(env);
        const { actor: caller } = await resolveCaller(request, url, env);
        if (!caller.isManagerOrBoss) {
          return json({ error: 'Unauthorized: Manager or Boss privileges required.' }, 403, cors);
        }
        const comm = await resolveCommSettings(env);
        const recentLogs = await rawListCollection(db as any, {
          collection: 'email_logs',
          limit: 30,
        });

        return json(
          {
            success: true,
            runtime: 'cloudflare-workers',
            database: 'cloudflare-d1',
            resolvedConfiguration: {
              emailProvider: comm.emailProvider,
              senderEmail: comm.senderEmail,
              senderName: comm.senderName,
              adminNotificationEmail: comm.adminNotificationEmail,
              emailApiKey_masked: maskSecret(comm.emailApiKey),
            },
            recentLogs,
          },
          200,
          cors
        );
      }

      // -----------------------------------------------------------------------
      // 7. Boss Backup & Restore (Directly in Cloudflare D1)
      // -----------------------------------------------------------------------
      if (pathname === '/api/admin/backup' && request.method === 'GET') {
        const db = requireD1(env);
        const { actor: caller } = await resolveCaller(request, url, env);
        if (!caller.isBoss) {
          return json({ error: 'Unauthorized: Boss (Superadmin) access required.' }, 403, cors);
        }
        const snapshot = await rawExportAllCollections(db as any);
        return json(snapshot, 200, cors);
      }

      if (pathname === '/api/admin/restore' && request.method === 'POST') {
        const db = requireD1(env);
        const { actor: caller } = await resolveCaller(request, url, env);
        if (!caller.isBoss) {
          return json({ error: 'Unauthorized: Boss (Superadmin) access required.' }, 403, cors);
        }
        const body = (await request.json()) as {
          collection?: string;
          documents?: Array<{ docId?: string; id?: string; [k: string]: any }>;
        };
        if (!body.collection || !Array.isArray(body.documents)) {
          return json(
            { error: 'Invalid restore payload: collection and documents[] required.' },
            400,
            cors
          );
        }
        const formatted = body.documents.map((d) => ({
          docId: String(d.docId || d.id || `restored_${randomHex(5)}`),
          data: d,
        }));
        const result = await rawBatchUpsertDocuments(db as any, body.collection, formatted);
        return json(result, 200, cors);
      }

      // -----------------------------------------------------------------------
      // 8. Gemini AI & Chatbot Endpoints (Native Fetch — Edge Compatible)
      // -----------------------------------------------------------------------
      if (pathname === '/api/admin/generate-ai-hub' && request.method === 'POST') {
        const { actor: caller } = await resolveCaller(request, url, env);
        if (!caller.isManagerOrBoss) {
          return json({ error: 'Unauthorized: Admin access required.' }, 403, cors);
        }
        const { type, prompt, category } = (await request.json()) as any;
        if (!type || !prompt || !category) {
          return json({ error: 'Missing required fields: type, prompt, category.' }, 400, cors);
        }
        const safePrompt = String(prompt).slice(0, 2000);
        const safeCategory = String(category).slice(0, 100);
        const apiKey = await resolveGeminiKey(undefined, env);
        if (!apiKey) return json({ error: 'Gemini API key is not configured.' }, 400, cors);

        const aiPrompt =
          type === 'faq'
            ? `Create exactly 3 relevant Bali travel FAQs with detailed expert answers about "${safePrompt}" in category "${safeCategory}". Return a JSON array of {question, answer}.`
            : `Create 1 actionable Bali travel tip about "${safePrompt}" in category "${safeCategory}". Return a JSON object {title, content}.`;

        const out = await callGeminiRest(apiKey, {
          contents: aiPrompt,
          systemInstruction:
            'You are an expert Bali travel SEO content writer for Caspla Bali Group / Bali Adventours.',
          responseMimeType: 'application/json',
        });
        return json({ data: JSON.parse(stripJsonCodeFences(out.text)) }, 200, cors);
      }

      if (pathname === '/api/gemini/ask-concierge' && request.method === 'POST') {
        if (!checkRateLimit(`ai_pub:${getClientIp(request)}`, 15, 10 * 60 * 1000)) {
          return json({ error: 'Too many concierge requests. Please wait a few minutes.' }, 429, cors);
        }
        const { query } = (await request.json()) as any;
        if (!query || typeof query !== 'string') {
          return json({ error: 'Missing query parameter.' }, 400, cors);
        }
        const safeQuery = query.trim().slice(0, 1000);
        const apiKey = await resolveGeminiKey(undefined, env);
        if (!apiKey) return json({ error: 'Gemini API key is not configured.' }, 400, cors);

        let fellBack = false;
        let out: { text: string; candidates?: any[] };
        try {
          out = await callGeminiRest(apiKey, {
            model: 'gemini-2.5-flash',
            contents: safeQuery,
            systemInstruction:
              'You are the AI Travel Concierge for Caspla Bali Group / Bali Adventours. Answer tourists warmly and quote IDR prices accurately.',
            tools: [{ googleSearch: {} }],
          });
        } catch {
          fellBack = true;
          out = await callGeminiRest(apiKey, {
            model: 'gemini-2.5-flash',
            contents: safeQuery,
            systemInstruction:
              'You are the AI Travel Concierge for Caspla Bali Group / Bali Adventours. Answer warmly and accurately.',
          });
        }

        const chunks = out.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
        const sources = chunks
          .filter((c: any) => c.web?.uri)
          .map((c: any) => ({ title: c.web.title || 'Source', url: c.web.uri }));
        return json({ answer: out.text, sources, fellBack }, 200, cors);
      }

      if (pathname === '/api/gemini/generate-tour' && request.method === 'POST') {
        const { actor: caller } = await resolveCaller(request, url, env);
        if (!caller.isStaff) return json({ error: 'Unauthorized: Staff access required.' }, 403, cors);
        const { prompt } = (await request.json()) as any;
        if (!prompt) return json({ error: 'Missing required field: prompt' }, 400, cors);
        const apiKey = await resolveGeminiKey(undefined, env);
        if (!apiKey) return json({ error: 'Gemini API key not configured.' }, 400, cors);

        const out = await callGeminiRest(apiKey, {
          contents: String(prompt).slice(0, 4000),
          systemInstruction:
            'Design a professional Bali tour in JSON: { title, description, duration, highlights: string[], inclusions: string[], exclusions: string[], itinerary: [{day, title, description}], importantInfo }. First itinerary item must be hotel pickup and last item hotel return.',
          responseMimeType: 'application/json',
        });
        return json(JSON.parse(stripJsonCodeFences(out.text)), 200, cors);
      }

      if (pathname === '/api/gemini/generate-inventory' && request.method === 'POST') {
        const { actor: caller } = await resolveCaller(request, url, env);
        if (!caller.isStaff) return json({ error: 'Unauthorized: Staff access required.' }, 403, cors);
        const { prompt, category, title } = (await request.json()) as any;
        if (!prompt && !title) return json({ error: 'Missing prompt or title.' }, 400, cors);
        const apiKey = await resolveGeminiKey(undefined, env);
        if (!apiKey) return json({ error: 'Gemini API key not configured.' }, 400, cors);

        const out = await callGeminiRest(apiKey, {
          contents: `Category: ${String(category || 'activity').slice(0, 80)}\nTitle: ${String(title || '').slice(0, 160)}\nPrompt: ${String(prompt || '').slice(0, 3000)}`,
          systemInstruction:
            'Write conversion-focused copy in JSON: { title, description, duration, inclusions: string[] } for Caspla Bali Group.',
          responseMimeType: 'application/json',
        });
        return json(JSON.parse(stripJsonCodeFences(out.text)), 200, cors);
      }

      if (pathname === '/api/gemini/generate-blog' && request.method === 'POST') {
        const { actor: caller } = await resolveCaller(request, url, env);
        if (!caller.isStaff) return json({ error: 'Unauthorized: Staff access required.' }, 403, cors);
        const { prompt } = (await request.json()) as any;
        if (!prompt) return json({ error: 'Missing prompt.' }, 400, cors);
        const apiKey = await resolveGeminiKey(undefined, env);
        if (!apiKey) return json({ error: 'Gemini API key not configured.' }, 400, cors);

        const out = await callGeminiRest(apiKey, {
          contents: String(prompt).slice(0, 4000),
          systemInstruction:
            'Write an SEO-optimized Bali travel blog post (600-800 words HTML content) in JSON: { title, excerpt, content, category, tags: string[] }.',
          responseMimeType: 'application/json',
        });
        return json(JSON.parse(stripJsonCodeFences(out.text)), 200, cors);
      }

      if (pathname === '/api/gemini/generate-itinerary' && request.method === 'POST') {
        if (!checkRateLimit(`ai_pub:${getClientIp(request)}`, 10, 10 * 60 * 1000)) {
          return json({ error: 'Too many itinerary requests. Please wait a few minutes.' }, 429, cors);
        }
        const { userData } = (await request.json()) as any;
        if (!userData) return json({ error: 'Missing userData.' }, 400, cors);
        const apiKey = await resolveGeminiKey(undefined, env);
        if (!apiKey) return json({ error: 'Gemini API key not configured.' }, 400, cors);

        let tours: any[] = [];
        if (env.DB) {
          try {
            tours = await rawListCollection(env.DB as any, {
              collection: 'tours',
              status: 'active',
              limit: 20,
            });
          } catch {
            // proceed without catalog
          }
        }

        const out = await callGeminiRest(apiKey, {
          contents: `Create a personalized Bali itinerary for ${JSON.stringify(
            userData
          ).slice(0, 2000)} using available tours: ${JSON.stringify(
            tours.map((t) => ({ id: t.id, title: t.title, slug: t.slug }))
          )}`,
          systemInstruction:
            'You are Didi, AI Travel Planner for Bali Adventours. Return valid JSON matching { planTitle, summary, dailyPlans: [{ day, title, activities: [{ time, title, description, type }], accommodationRecommendation: { name, reason, estimatedPrice } }], recommendedTours: [{ tourId, title, reason, slug }], estimatedTotalBudget: { amount, breakdown }, travelTips: string[] }.',
          responseMimeType: 'application/json',
        });
        return json(JSON.parse(stripJsonCodeFences(out.text)), 200, cors);
      }

      if (pathname === '/api/gemini/extract-booking' && request.method === 'POST') {
        const { actor: caller } = await resolveCaller(request, url, env);
        if (!caller.isStaff) return json({ error: 'Unauthorized: Staff access required.' }, 403, cors);
        const { emailText } = (await request.json()) as any;
        if (!emailText) return json({ error: 'Missing emailText.' }, 400, cors);
        const apiKey = await resolveGeminiKey(undefined, env);
        if (!apiKey) return json({ error: 'Gemini API key not configured.' }, 400, cors);

        const out = await callGeminiRest(apiKey, {
          contents: `Extract structured booking fields from:\n"""\n${String(emailText).slice(0, 8000)}\n"""`,
          systemInstruction:
            'Extract JSON { customerName, customerEmail, customerPhone, customerCountry, tourTitle, date, time, adults, children, totalAmount, currency, packageName, specialRequirements, bookingReference, source, agentName, agentAgencyName, isWalkIn, commissionPercent, commissionAmount, netAmount, items: [{ category, title, quantity, unitPrice }] }.',
          responseMimeType: 'application/json',
        });
        return json(JSON.parse(stripJsonCodeFences(out.text)), 200, cors);
      }

      if (pathname === '/api/chatbot' && request.method === 'POST') {
        if (!checkRateLimit(`ai_pub:${getClientIp(request)}`, 20, 10 * 60 * 1000)) {
          return json({ reply: 'You are sending messages too quickly. Please try again in a few minutes.' }, 429, cors);
        }
        const { messages } = (await request.json()) as any;
        const apiKey = await resolveGeminiKey(undefined, env);
        if (!apiKey) {
          return json(
            {
              reply:
                'Halo! Our AI Travel Assistant is currently offline. Please reach us on WhatsApp for immediate assistance with your Bali trip.',
            },
            200,
            cors
          );
        }

        let activeTours: any[] = [];
        if (env.DB) {
          try {
            activeTours = await rawListCollection(env.DB as any, {
              collection: 'tours',
              status: 'active',
              limit: 15,
            });
          } catch {
            // ignore
          }
        }

        const formattedHistory = Array.isArray(messages)
          ? messages.map((m: any) => ({
              role: m.role === 'assistant' || m.role === 'model' ? 'model' : 'user',
              parts: [{ text: String(m.content || m.text || '') }],
            }))
          : [{ role: 'user', parts: [{ text: 'Hello' }] }];

        const out = await callGeminiRest(apiKey, {
          contents: formattedHistory,
          systemInstruction: `You are Caspla Bali Group / Bali Adventours concierge assistant. Active tours: ${JSON.stringify(
            activeTours.map((t) => ({ id: t.id, title: t.title, price: t.regularPrice, slug: t.slug }))
          )}`,
        });
        return json({ reply: out.text }, 200, cors);
      }

      // -----------------------------------------------------------------------
      // 9. WhatsApp Edge Gateway & Webhook Persistence in D1
      // -----------------------------------------------------------------------
      if (pathname === '/api/send-whatsapp' && request.method === 'POST') {
        if (!checkRateLimit(`wa:${getClientIp(request)}`, 20, 10 * 60 * 1000)) {
          return json({ error: 'Too many WhatsApp requests. Please wait.' }, 429, cors);
        }
        const db = requireD1(env);
        const { actor: caller } = await resolveCaller(request, url, env);
        const body = (await request.json()) as any;
        const {
          type,
          booking,
          customMessage,
          message,
          receiver,
          file,
          filename,
          provider,
          baseUrl,
          token,
          sessionId,
          wabaAccessToken,
          wabaPhoneNumberId,
          wabaTemplateName,
          wabaLanguageCode,
        } = body || {};

        const comm = await resolveCommSettings(env);
        let textToSend = '';
        let targetPhone = '';
        let sendParams: Parameters<typeof sendWhatsAppEdge>[0];

        if (caller.isStaff) {
          textToSend = String(customMessage || message || '');
          targetPhone = String(receiver || booking?.customerData?.phone || '');
          if (!textToSend && booking && type) {
            if (type === 'booking_confirmation') {
              textToSend = formatBookingTemplate(
                comm.whatsappTemplates?.booking_confirmation?.message ||
                  'Halo {{customerName}}, booking anda untuk {{tourTitle}} ({{date}}) dikonfirmasi. Booking ID: {{bookingId}}',
                booking
              );
            } else if (type === 'admin_notification') {
              textToSend = formatBookingTemplate(
                comm.whatsappTemplates?.admin_notification?.message ||
                  'New Booking! {{customerName}} booked {{tourTitle}} ({{date}}). Total: {{totalAmount}}',
                booking
              );
              targetPhone = comm.adminNotificationPhone || targetPhone;
            } else if (type === 'booking_status_updated') {
              textToSend = formatBookingTemplate(
                comm.whatsappTemplates?.booking_status_updated?.message ||
                  'Halo {{customerName}}, status booking {{bookingId}} diperbarui: {{status}}',
                booking
              );
            }
          }
          if (!targetPhone) {
            return json({ success: false, error: 'No receiver phone number provided.' }, 400, cors);
          }
          // Only Boss/Manager can override gateway URLs or credentials, and never pair untrusted baseUrl with server secrets
          const allowOverrides = caller.isManagerOrBoss;
          const safeBaseUrl = allowOverrides && typeof baseUrl === 'string' && baseUrl.trim() ? baseUrl.trim() : undefined;
          sendParams = {
            number: targetPhone,
            message: textToSend,
            file: typeof file === 'string' ? file : undefined,
            filename: typeof filename === 'string' ? filename : undefined,
            provider: allowOverrides && typeof provider === 'string' ? provider : undefined,
            baseUrl: safeBaseUrl,
            token: allowOverrides && typeof token === 'string' ? token : undefined,
            sessionId: allowOverrides && typeof sessionId === 'string' ? sessionId : undefined,
            wabaAccessToken: allowOverrides && typeof wabaAccessToken === 'string' ? wabaAccessToken : undefined,
            wabaPhoneNumberId: allowOverrides && typeof wabaPhoneNumberId === 'string' ? wabaPhoneNumberId : undefined,
            wabaTemplateName: allowOverrides && typeof wabaTemplateName === 'string' ? wabaTemplateName : undefined,
            wabaLanguageCode: allowOverrides && typeof wabaLanguageCode === 'string' ? wabaLanguageCode : undefined,
          };
          if (safeBaseUrl && !sendParams.token) {
            return json({ error: 'Explicit token is required when overriding gateway base URL.' }, 400, cors);
          }
        } else {
          // Non-staff / guest: strictly require a valid booking in D1, reject custom messages/files/overrides
          if (customMessage || message || file || receiver || baseUrl || token || provider || sessionId || wabaAccessToken || wabaPhoneNumberId) {
            return json({ error: 'Forbidden: Custom WhatsApp messages and overrides require staff access.' }, 403, cors);
          }
          const allowedGuestTypes = new Set(['booking_confirmation', 'admin_notification', 'booking_status_updated']);
          if (typeof type !== 'string' || !allowedGuestTypes.has(type)) {
            return json({ error: 'Forbidden: Not authorized to send this WhatsApp notification.' }, 403, cors);
          }
          const bookingId = String(booking?.id || '').trim();
          const persistedBooking = bookingId
            ? await rawGetDocument(db as any, 'bookings', bookingId)
            : null;
          if (!persistedBooking) {
            return json({ error: 'Forbidden: Valid booking reference required.' }, 403, cors);
          }
          if (
            caller.authenticated &&
            persistedBooking.userId &&
            persistedBooking.userId !== 'anonymous' &&
            persistedBooking.userId !== caller.uid
          ) {
            return json({ error: 'Forbidden: You do not own this booking.' }, 403, cors);
          }
          if (type === 'booking_confirmation') {
            textToSend = formatBookingTemplate(
              comm.whatsappTemplates?.booking_confirmation?.message ||
                'Halo {{customerName}}, booking anda untuk {{tourTitle}} ({{date}}) dikonfirmasi. Booking ID: {{bookingId}}',
              persistedBooking
            );
            targetPhone = String(persistedBooking.customerData?.phone || '');
          } else if (type === 'admin_notification') {
            textToSend = formatBookingTemplate(
              comm.whatsappTemplates?.admin_notification?.message ||
                'New Booking! {{customerName}} booked {{tourTitle}} ({{date}}). Total: {{totalAmount}}',
              persistedBooking
            );
            targetPhone = String(comm.adminNotificationPhone || '');
          } else {
            textToSend = formatBookingTemplate(
              comm.whatsappTemplates?.booking_status_updated?.message ||
                'Halo {{customerName}}, status booking {{bookingId}} diperbarui: {{status}}',
              persistedBooking
            );
            targetPhone = String(persistedBooking.customerData?.phone || '');
          }
          if (!targetPhone) {
            return json({ success: false, error: 'No verified receiver phone number for this booking.' }, 400, cors);
          }
          sendParams = {
            number: targetPhone,
            message: textToSend,
          };
        }

        const result = await sendWhatsAppEdge(sendParams, comm);
        return json(result, 200, cors);
      }

      if (pathname === '/api/whatsapp/webhook' && request.method === 'GET') {
        const mode = url.searchParams.get('hub.mode');
        const token = url.searchParams.get('hub.verify_token');
        const challenge = url.searchParams.get('hub.challenge');
        const comm = await resolveCommSettings(env);
        const expected = String(env.WABA_VERIFY_TOKEN || comm.wabaVerifyToken || '').trim();
        if (!expected) {
          return new Response('Webhook verify token not configured', {
            status: 503,
            headers: { 'Content-Type': 'text/plain; charset=utf-8' },
          });
        }
        if (mode === 'subscribe' && token && token === expected) {
          return new Response(challenge || '', {
            status: 200,
            headers: { 'Content-Type': 'text/plain; charset=utf-8' },
          });
        }
        return new Response('Forbidden', {
          status: 403,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        });
      }

      if (pathname === '/api/whatsapp/webhook' && request.method === 'POST') {
        const rawBody = await request.arrayBuffer();
        if (!env.WABA_APP_SECRET) {
          return json({ error: 'Webhook signing secret not configured' }, 503, cors);
        }
        const sig = request.headers.get('X-Hub-Signature-256');
        const valid = await verifyWebhookHmacSha256(rawBody, sig, env.WABA_APP_SECRET);
        if (!valid) {
          logSecurityEvent('whatsapp_webhook_invalid_sig', { ip: getClientIp(request) });
          return json({ error: 'Invalid webhook signature' }, 401, cors);
        }
        const body = (() => {
          try {
            return JSON.parse(new TextDecoder().decode(rawBody)) as any;
          } catch {
            return {};
          }
        })();
        const msg = body?.payload || body?.data || body;
        const chatId = msg?.chatId || msg?.from;
        if (chatId && env.DB) {
          const msgId = msg.id || `wa_${Date.now()}`;
          const nowIso = new Date().toISOString();
          await rawUpsertDocument(
            env.DB as any,
            'whatsapp_messages',
            msgId,
            {
              id: msgId,
              chatId,
              from: msg.from || chatId,
              to: msg.to || 'system',
              body: msg.body || msg.text || '',
              direction: msg.fromMe ? 'outgoing' : 'incoming',
              fromMe: Boolean(msg.fromMe),
              timestamp: Math.floor(Date.now() / 1000),
              createdAt: nowIso,
            },
            true
          ).catch(() => {});

          await rawUpsertDocument(
            env.DB as any,
            'whatsapp_chats',
            chatId,
            {
              chatId,
              name: msg.pushName || msg.senderName || String(chatId).split('@')[0],
              updatedAt: nowIso,
              lastMessage: {
                id: msgId,
                body: msg.body || msg.text || '',
                fromMe: Boolean(msg.fromMe),
                timestamp: Math.floor(Date.now() / 1000),
                createdAt: nowIso,
              },
            },
            true
          ).catch(() => {});
        }
        return json({ received: true }, 200, cors);
      }

      if (pathname === '/api/whatsapp-chats' && request.method === 'GET') {
        const db = requireD1(env);
        const { actor: caller } = await resolveCaller(request, url, env);
        if (!caller.isStaff) return json({ error: 'Unauthorized' }, 403, cors);
        const chats = await rawListCollection(db as any, {
          collection: 'whatsapp_chats',
          limit: 100,
        });
        return json({ chats }, 200, cors);
      }

      if (pathname === '/api/whatsapp-messages' && request.method === 'GET') {
        const db = requireD1(env);
        const { actor: caller } = await resolveCaller(request, url, env);
        if (!caller.isStaff) return json({ error: 'Unauthorized' }, 403, cors);
        const chatId = url.searchParams.get('chatId') || undefined;
        const messages = await rawListCollection(db as any, {
          collection: 'whatsapp_messages',
          chatId,
          limit: 200,
        });
        return json({ messages }, 200, cors);
      }

      if (pathname === '/api/whatsapp-status' && request.method === 'GET') {
        const { actor: caller } = await resolveCaller(request, url, env);
        if (!caller.isStaff) return json({ error: 'Unauthorized' }, 403, cors);
        const comm = await resolveCommSettings(env);
        const baseUrl = String(comm.openwaBaseUrl || '').replace(/\/+$/, '');
        if (!baseUrl) return json({ status: 'UNCONFIGURED' }, 200, cors);
        const res = await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(comm.openwaSessionId)}`, {
          headers: comm.openwaApiKey ? { 'x-api-key': comm.openwaApiKey } : {},
        });
        const data = await res.json().catch(() => ({ status: 'UNKNOWN' }));
        return json(data, res.status, cors);
      }

      if (pathname === '/api/whatsapp-send' && request.method === 'POST') {
        const { actor: caller } = await resolveCaller(request, url, env);
        if (!caller.isStaff) return json({ error: 'Unauthorized' }, 403, cors);
        const body = (await request.json()) as any;
        const comm = await resolveCommSettings(env);
        const result = await sendWhatsAppEdge(
          {
            number: body.chatId || body.number || body.to,
            message: body.message || body.text || '',
            file: body.file,
            filename: body.filename,
          },
          comm
        );
        return json(result, 200, cors);
      }

      if (pathname === '/api/whatsapp-start' && request.method === 'POST') {
        const { actor: caller } = await resolveCaller(request, url, env);
        if (!caller.isManagerOrBoss) return json({ error: 'Unauthorized' }, 403, cors);
        const comm = await resolveCommSettings(env);
        const baseUrl = String(comm.openwaBaseUrl || '').replace(/\/+$/, '');
        const res = await fetch(`${baseUrl}/api/sessions/start`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(comm.openwaApiKey ? { 'x-api-key': comm.openwaApiKey } : {}),
          },
          body: JSON.stringify({ name: comm.openwaSessionId }),
        });
        return json(await res.json().catch(() => ({ ok: res.ok })), res.status, cors);
      }

      if (pathname === '/api/whatsapp-qr' && request.method === 'GET') {
        const { actor: caller } = await resolveCaller(request, url, env);
        if (!caller.isManagerOrBoss) return json({ error: 'Unauthorized' }, 403, cors);
        const comm = await resolveCommSettings(env);
        const baseUrl = String(comm.openwaBaseUrl || '').replace(/\/+$/, '');
        const res = await fetch(
          `${baseUrl}/api/${encodeURIComponent(comm.openwaSessionId)}/auth/qr`,
          {
            headers: comm.openwaApiKey ? { 'x-api-key': comm.openwaApiKey } : {},
          }
        );
        return new Response(res.body, {
          status: res.status,
          headers: {
            'Content-Type': res.headers.get('Content-Type') || 'application/json',
          },
        });
      }

      if (pathname === '/api/reicons' && request.method === 'GET') {
        return json({ icons: [] }, 200, cors);
      }

      if (pathname.startsWith('/api/reicons/icon/') && request.method === 'GET') {
        return json({ error: 'Dynamic icon SVG bundle handled client-side via reicon-react.' }, 404, cors);
      }

      if (pathname.startsWith('/api/')) {
        return json({ error: `API route not found: ${pathname}` }, 404, cors);
      }

      // -----------------------------------------------------------------------
      // 10. Static Assets & Single Page Application Fallback
      // -----------------------------------------------------------------------
      const isStaticAssetRequest =
        pathname.startsWith('/assets/') ||
        /\.(?:js|mjs|cjs|css|map|png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|eot|webmanifest|json|txt|xml)$/i.test(
          pathname
        );

      let assetResponse = (await env.ASSETS.fetch(request as any)) as unknown as Response;

      if (isStaticAssetRequest) {
        const assetContentType = (assetResponse.headers.get('content-type') || '').toLowerCase();
        // Never serve HTML as a JS/CSS/media module — prevents MIME errors & SW cache poisoning
        if (!assetResponse.ok || assetContentType.includes('text/html')) {
          return new Response('Not Found', {
            status: 404,
            headers: {
              'Content-Type': 'text/plain; charset=utf-8',
              'Cache-Control': 'no-store',
            },
          });
        }
        return assetResponse;
      }

      if (assetResponse.status === 404) {
        const spaUrl = new URL('/index.html', url.origin);
        assetResponse = (await env.ASSETS.fetch(
          new Request(spaUrl.toString(), { method: 'GET' }) as any
        )) as unknown as Response;
      }

      const contentType = assetResponse.headers.get('content-type') || '';

      if (contentType.includes('text/html')) {
        const html = await assetResponse.text();
        const runtimePayload = JSON.stringify({
          database: 'd1',
          adminEmail: env.ADMIN_EMAIL || '',
        }).replace(/</g, '\\u003c');
        const injectedHtml = html.replace(
          '</head>',
          `<script>window.__CASPLA_RUNTIME__=${runtimePayload};</script></head>`
        );
        const headers = new Headers(assetResponse.headers);
        headers.delete('content-length');
        headers.set('Cache-Control', 'no-cache, no-store, must-revalidate');
        for (const [k, v] of Object.entries(BASE_SECURITY_HEADERS)) {
          headers.set(k, v);
        }
        if (isSecure) {
          headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
        }
        return new Response(injectedHtml, {
          status: assetResponse.status === 404 ? 200 : assetResponse.status,
          statusText: assetResponse.status === 404 ? 'OK' : assetResponse.statusText,
          headers,
        });
      }

      return assetResponse;
    } catch (error: any) {
      if (error instanceof D1AppError) {
        return json({ error: error.message, code: error.code }, error.status, cors);
      }
      console.error('[Cloudflare Worker D1 Error]:', error?.message || error);
      return json({ error: error?.message || 'Internal Worker Error' }, 500, cors);
    }
  },
};
