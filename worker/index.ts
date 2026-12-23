import type { ExecutionContext, Fetcher } from '@cloudflare/workers-types';

export interface Env {
  ASSETS: Fetcher;

  // Convex Edge Connection (Required in production)
  CONVEX_SITE_URL?: string;
  CONVEX_URL?: string;
  VITE_CONVEX_URL?: string;
  CONVEX_WORKER_SECRET?: string;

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
}

interface VerifiedCaller {
  authenticated: boolean;
  uid: string | null;
  email: string | null;
  role: string;
  isBoss: boolean;
  isManagerOrBoss: boolean;
  isStaff: boolean;
}

const BOSS_EMAILS = new Set([
  'baliadventours@gmail.com',
  'admin@tripbone.com',
  'kuotabox@gmail.com',
]);

const BOSS_ROLES = new Set(['boss', 'admin', 'superadmin']);
const MANAGER_OR_BOSS_ROLES = new Set(['boss', 'admin', 'superadmin', 'manager']);
const STAFF_ROLES = new Set([
  'boss',
  'admin',
  'superadmin',
  'manager',
  'reservation',
  'ticketing_staff',
  'ticketing',
  'ticketing staff',
  'boat_staff',
  'watersport_staff',
  'fnb_staff',
  'tour_staff',
  'package_staff',
  'accounting',
  'counter',
  'field',
  'operator',
  'tour_operation',
  'band_admin',
]);

function json(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Powered-By': 'Caspla-Cloudflare-Worker',
      ...extraHeaders,
    },
  });
}

function corsHeaders(request: Request): Record<string, string> {
  const origin = request.headers.get('Origin') || '*';
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With',
  };
}

function getConvexCloudUrl(env: Env): string {
  return (env.CONVEX_URL || env.VITE_CONVEX_URL || '').trim().replace(/\/+$/, '');
}

function getConvexSiteUrl(env: Env): string {
  const raw = (env.CONVEX_SITE_URL || '').trim().replace(/\/+$/, '');
  if (raw) return raw;
  const cloudUrl = getConvexCloudUrl(env);
  if (cloudUrl.endsWith('.convex.cloud')) {
    return cloudUrl.replace(/\.convex\.cloud$/, '.convex.site');
  }
  return '';
}

async function callConvexQuery<T = any>(
  env: Env,
  payload: {
    action: 'list' | 'get' | 'exportAll';
    collection?: string;
    docId?: string;
    limit?: number;
    status?: string;
    chatId?: string;
    collections?: string[];
  }
): Promise<T | null> {
  const baseUrl = getConvexSiteUrl(env);
  if (!baseUrl || !env.CONVEX_WORKER_SECRET) return null;

  const res = await fetch(`${baseUrl}/api/worker/query`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Worker-Secret': env.CONVEX_WORKER_SECRET,
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Convex query error (${res.status}): ${errText}`);
  }
  const parsed = (await res.json()) as { data?: T } & T;
  return (payload.action === 'exportAll' ? parsed : parsed.data ?? null) as T | null;
}

async function callConvexMutate<T = any>(
  env: Env,
  payload: {
    action: 'upsert' | 'batchUpsert' | 'resetCollection';
    collection?: string;
    docId?: string;
    data?: any;
    merge?: boolean;
    documents?: Array<{ docId: string; data: any }>;
  }
): Promise<T | null> {
  const baseUrl = getConvexSiteUrl(env);
  if (!baseUrl || !env.CONVEX_WORKER_SECRET) return null;

  const res = await fetch(`${baseUrl}/api/worker/mutate`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Worker-Secret': env.CONVEX_WORKER_SECRET,
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Convex mutate error (${res.status}): ${errText}`);
  }
  return (await res.json()) as T;
}

function decodeJwtPayloadUnsafe(token: string): Record<string, any> | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const jsonStr = atob(padded);
    return JSON.parse(jsonStr);
  } catch {
    return null;
  }
}

async function verifyCallerToken(request: Request, env: Env): Promise<VerifiedCaller> {
  const authHeader = request.headers.get('Authorization') || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token || token === 'undefined' || token === 'null') {
    return {
      authenticated: false,
      uid: null,
      email: null,
      role: 'guest',
      isBoss: false,
      isManagerOrBoss: false,
      isStaff: false,
    };
  }

  // Primary: Verify native Convex session token (`caspla_sess_...`)
  const convexSite = getConvexSiteUrl(env);
  if (convexSite && env.CONVEX_WORKER_SECRET && !token.includes('.')) {
    try {
      const verifyRes = await fetch(`${convexSite}/api/auth/verify`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Worker-Secret': env.CONVEX_WORKER_SECRET,
        },
        body: JSON.stringify({ token }),
      });
      if (verifyRes.ok) {
        const result = (await verifyRes.json()) as {
          valid?: boolean;
          actor?: VerifiedCaller;
        };
        if (result.valid && result.actor) {
          return {
            authenticated: true,
            uid: result.actor.uid,
            email: result.actor.email,
            role: result.actor.role,
            isBoss: Boolean(result.actor.isBoss),
            isManagerOrBoss: Boolean(result.actor.isManagerOrBoss),
            isStaff: Boolean(result.actor.isStaff),
          };
        }
      }
    } catch {
      // fall through
    }
    return {
      authenticated: false,
      uid: null,
      email: null,
      role: 'guest',
      isBoss: false,
      isManagerOrBoss: false,
      isStaff: false,
    };
  }

  let claims: Record<string, any> | null = null;

  // Verify Google / Firebase OIDC tokens via Google tokeninfo endpoint or standard JWT expiry
  try {
    const verifyRes = await fetch(
      `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(token)}`
    );
    if (verifyRes.ok) {
      claims = (await verifyRes.json()) as Record<string, any>;
    }
  } catch {
    // fallback to structured JWT expiry inspection if OIDC provider is Clerk/custom
  }

  if (!claims) {
    const decoded = decodeJwtPayloadUnsafe(token);
    const nowSec = Math.floor(Date.now() / 1000);
    if (decoded && (!decoded.exp || Number(decoded.exp) > nowSec)) {
      claims = decoded;
    }
  }

  if (!claims) {
    return {
      authenticated: false,
      uid: null,
      email: null,
      role: 'guest',
      isBoss: false,
      isManagerOrBoss: false,
      isStaff: false,
    };
  }

  const uid = String(claims.user_id || claims.sub || '').trim() || null;
  const email = String(claims.email || '').trim().toLowerCase() || null;
  const configuredAdmin = (env.ADMIN_EMAIL || '').trim().toLowerCase();
  const isBossEmail =
    Boolean(email) && (BOSS_EMAILS.has(email!) || (Boolean(configuredAdmin) && email === configuredAdmin));

  let role = String(claims.role || 'customer').toLowerCase();
  if (uid) {
    try {
      const userDoc = await callConvexQuery<any>(env, {
        action: 'get',
        collection: 'users',
        docId: uid,
      });
      if (userDoc?.role) {
        role = String(userDoc.role).toLowerCase();
      }
    } catch {
      // preserve JWT role when Convex lookup is unavailable
    }
  }

  const isBoss = isBossEmail || BOSS_ROLES.has(role);
  const isManagerOrBoss = isBoss || MANAGER_OR_BOSS_ROLES.has(role);
  const isStaff = isManagerOrBoss || STAFF_ROLES.has(role);

  return {
    authenticated: true,
    uid,
    email,
    role,
    isBoss,
    isManagerOrBoss,
    isStaff,
  };
}

function isBlockedPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localhost')
  ) {
    return true;
  }

  // IPv4 private / loopback / link-local ranges
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const [, aStr, bStr] = ipv4Match;
    const a = Number(aStr);
    const b = Number(bStr);
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    ) {
      return true;
    }
  }

  // IPv6 ULA / link-local
  if (host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:')) {
    return true;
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
  try {
    const commSettings = await callConvexQuery<any>(env, {
      action: 'get',
      collection: 'communicationSettings',
      docId: 'global',
    });
    if (commSettings?.geminiApiKey) return String(commSettings.geminiApiKey).trim();
  } catch {
    // ignore missing settings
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
  try {
    const doc = await callConvexQuery<Record<string, any>>(env, {
      action: 'get',
      collection: 'communicationSettings',
      docId: 'global',
    });
    if (doc) settings = doc;
  } catch {
    // use env defaults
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
    const phoneId = params.wabaPhoneNumberId || comm.wabaPhoneNumberId;
    if (!token || !phoneId) {
      return { success: false, error: 'WABA credentials not configured.' };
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
    if (!res.ok) return { success: false, provider: 'waba', error: JSON.stringify(data) };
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
    if (!res.ok) return { success: false, provider: 'whapi', error: JSON.stringify(data) };
    return { success: true, provider: 'whapi', data };
  }

  // Default: OpenWA gateway
  const baseUrl = String(params.baseUrl || comm.openwaBaseUrl || '').replace(/\/+$/, '');
  const apiKey = params.token || comm.openwaApiKey;
  const session = params.sessionId || comm.openwaSessionId || 'baliadventours';
  if (!baseUrl) return { success: false, error: 'OpenWA base URL missing.' };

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
  if (!res.ok) return { success: false, provider: 'openwa', error: JSON.stringify(data) };
  return { success: true, provider: 'openwa', data };
}

export default {
  async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;

    if (request.method === 'OPTIONS' && pathname.startsWith('/api/')) {
      return new Response(null, { status: 204, headers: corsHeaders(request) });
    }

    try {
      // -----------------------------------------------------------------------
      // 1. Health Check
      // -----------------------------------------------------------------------
      if (pathname === '/api/health' && request.method === 'GET') {
        const convexUrl = getConvexSiteUrl(env);
        let convexStatus = convexUrl ? 'configured' : 'missing';
        if (convexUrl) {
          try {
            const ping = await fetch(`${convexUrl}/api/health`);
            convexStatus = ping.ok ? 'connected' : `http_${ping.status}`;
          } catch {
            convexStatus = 'unreachable';
          }
        }
        return json({
          status: 'ok',
          runtime: 'cloudflare-workers',
          database: 'convex',
          auth: 'convex',
          convexStatus,
          timestamp: new Date().toISOString(),
        });
      }

      // -----------------------------------------------------------------------
      // 1b. Convex Native Password Reset Email Dispatch (No Firebase Domain)
      // -----------------------------------------------------------------------
      if (pathname === '/api/auth/forgot-password' && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as { email?: string };
        const cleanEmail = String(body.email || '').trim().toLowerCase();
        if (!cleanEmail || !cleanEmail.includes('@')) {
          return json({ error: 'Please enter a valid email address.' }, 400);
        }

        const convexSite = getConvexSiteUrl(env);
        if (!convexSite || !env.CONVEX_WORKER_SECRET) {
          return json(
            {
              error:
                'CONVEX_WORKER_SECRET is required on Cloudflare Worker to send password reset links.',
            },
            503
          );
        }

        const resetRes = await fetch(`${convexSite}/api/auth/request-reset`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Worker-Secret': env.CONVEX_WORKER_SECRET,
          },
          body: JSON.stringify({ email: cleanEmail }),
        });

        if (!resetRes.ok) {
          return json({ error: 'Failed to initialize password reset in Convex.' }, 502);
        }

        const resetPayload = (await resetRes.json()) as {
          found?: boolean;
          token?: string;
          email?: string;
          displayName?: string;
        };

        if (resetPayload.found && resetPayload.token) {
          const baseOrigin = (env.APP_URL || url.origin).replace(/\/+$/, '');
          const resetLink = `${baseOrigin}/login?mode=reset&token=${encodeURIComponent(
            resetPayload.token
          )}`;
          const comm = await resolveCommSettings(env);
          const recipientName = resetPayload.displayName || cleanEmail.split('@')[0];

          await dispatchEmailHttp(comm, {
            to: [cleanEmail],
            subject: 'Reset your Caspla Bali Group password',
            html: `
              <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 560px; margin: 0 auto; padding: 32px 24px; color: #0F172A; background: #FFFFFF;">
                <h2 style="margin: 0 0 12px; font-size: 20px; color: #0F766E;">Reset your Caspla Bali Group password</h2>
                <p style="margin: 0 0 16px; font-size: 14px; line-height: 1.6; color: #334155;">
                  Hello ${recipientName},<br/><br/>
                  Follow the button below to set a new password for <strong>${cleanEmail}</strong>. This link expires in 1 hour.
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

        return json({ success: true });
      }

      // -----------------------------------------------------------------------
      // 2. Convex Storage Media Upload & Delivery
      // -----------------------------------------------------------------------
      if (pathname === '/api/upload' && request.method === 'POST') {
        const caller = await verifyCallerToken(request, env);
        if (!caller.authenticated) {
          return json({ error: 'Unauthorized: Sign in required to upload files.' }, 401);
        }
        const convexSite = getConvexSiteUrl(env);
        if (!convexSite || !env.CONVEX_WORKER_SECRET) {
          return json({ error: 'Convex storage backend not configured on Worker.' }, 503);
        }

        const formData = await request.formData();
        const fileEntry = formData.get('image') || formData.get('file');
        if (!fileEntry || typeof fileEntry === 'string') {
          return json({ error: 'No image file uploaded.' }, 400);
        }
        const file = fileEntry as File;
        const buffer = await file.arrayBuffer();

        const uploadRes = await fetch(`${convexSite}/api/upload`, {
          method: 'POST',
          headers: {
            'Content-Type': file.type || 'image/webp',
            'X-File-Name': file.name || 'upload.webp',
            'X-Worker-Secret': env.CONVEX_WORKER_SECRET,
          },
          body: buffer,
        });

        const result = (await uploadRes.json()) as any;
        return json(result, uploadRes.status);
      }

      if (pathname.startsWith('/api/uploads/') && request.method === 'GET') {
        const docId = pathname.slice('/api/uploads/'.length);
        const convexSite = getConvexSiteUrl(env);
        if (!convexSite) {
          return new Response('Convex storage unavailable', { status: 503 });
        }
        const upstream = await fetch(`${convexSite}/api/uploads/${encodeURIComponent(docId)}`);
        if (!upstream.ok) {
          return new Response('File not found', { status: 404 });
        }
        return new Response(upstream.body, {
          status: 200,
          headers: {
            'Content-Type': upstream.headers.get('Content-Type') || 'image/webp',
            'Cache-Control': 'public, max-age=31536000, immutable',
          },
        });
      }

      // -----------------------------------------------------------------------
      // 3. Hardened Image Proxy (SSRF-Protected)
      // -----------------------------------------------------------------------
      if (pathname === '/api/image-proxy' && request.method === 'GET') {
        const imageUrl = url.searchParams.get('url');
        if (!imageUrl) {
          return new Response('url query parameter is required', { status: 400 });
        }
        let parsed: URL;
        try {
          parsed = new URL(imageUrl);
        } catch {
          return new Response('Invalid URL', { status: 400 });
        }
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          return new Response('Forbidden protocol', { status: 403 });
        }
        if (isBlockedPrivateHost(parsed.hostname)) {
          return new Response('Forbidden host', { status: 403 });
        }

        const upstream = await fetch(parsed.toString(), {
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36',
            Referer: `${parsed.protocol}//${parsed.host}/`,
            Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
          },
        });
        if (!upstream.ok) {
          return new Response('Upstream image fetch failed', { status: upstream.status });
        }
        return new Response(upstream.body, {
          status: 200,
          headers: {
            'Content-Type': upstream.headers.get('Content-Type') || 'image/jpeg',
            'Cache-Control': 'public, max-age=2592000',
          },
        });
      }

      // -----------------------------------------------------------------------
      // 4. Email Sending & Diagnostics
      // -----------------------------------------------------------------------
      if (pathname === '/api/send-email' && request.method === 'POST') {
        const body = (await request.json()) as any;
        const caller = await verifyCallerToken(request, env);
        const { to, subject, html, type, booking } = body || {};

        const isSelf =
          caller.authenticated &&
          caller.email &&
          typeof to === 'string' &&
          caller.email === to.trim().toLowerCase();
        const isOwner = caller.authenticated && booking && caller.uid === booking.userId;
        const isAnonBooking = booking && booking.userId === 'anonymous';
        const guestTypes = new Set([
          'booking_pending',
          'booking_confirmed',
          'admin_new_booking',
          'booking_changed',
          'booking_status_updated',
          'tour_completed_review_request',
        ]);

        if (
          !caller.isStaff &&
          !isSelf &&
          !isOwner &&
          !(isAnonBooking && typeof type === 'string' && guestTypes.has(type))
        ) {
          return json({ error: 'Unauthorized: Not permitted to send this email.' }, 403);
        }

        const comm = await resolveCommSettings(env);
        const recipients = Array.isArray(to) ? to : [String(to || comm.adminNotificationEmail)];
        const result = await dispatchEmailHttp(comm, {
          to: recipients,
          subject: subject || `Caspla Bali Notification (${type || 'update'})`,
          html: html || `<p>${subject || 'Notification from Caspla Bali Group'}</p>`,
        });

        try {
          await callConvexMutate(env, {
            action: 'upsert',
            collection: 'email_logs',
            docId: `log_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            data: {
              to: recipients.join(', '),
              type: type || 'custom',
              bookingId: booking?.id || null,
              subject: subject || 'Notification',
              status: result.skipped ? 'skipped' : 'sent',
              provider: comm.emailProvider,
              createdAt: new Date().toISOString(),
            },
          });
        } catch {
          // non-fatal log error
        }

        return json(result);
      }

      if (pathname === '/api/admin/email-diagnostic' && request.method === 'GET') {
        const caller = await verifyCallerToken(request, env);
        if (!caller.isManagerOrBoss) {
          return json({ error: 'Unauthorized: Manager or Boss privileges required.' }, 403);
        }
        const comm = await resolveCommSettings(env);
        const recentLogs =
          (await callConvexQuery<any[]>(env, {
            action: 'list',
            collection: 'email_logs',
            limit: 30,
          })) || [];

        return json({
          success: true,
          runtime: 'cloudflare-workers',
          database: 'convex',
          resolvedConfiguration: {
            emailProvider: comm.emailProvider,
            senderEmail: comm.senderEmail,
            senderName: comm.senderName,
            adminNotificationEmail: comm.adminNotificationEmail,
            emailApiKey_masked: maskSecret(comm.emailApiKey),
          },
          recentLogs,
        });
      }

      // -----------------------------------------------------------------------
      // 5. Boss Backup & Restore (Proxied securely to Convex)
      // -----------------------------------------------------------------------
      if (pathname === '/api/admin/backup' && request.method === 'GET') {
        const caller = await verifyCallerToken(request, env);
        if (!caller.isBoss) {
          return json({ error: 'Unauthorized: Boss (Superadmin) access required.' }, 403);
        }
        const snapshot = await callConvexQuery(env, { action: 'exportAll' });
        if (!snapshot) {
          return json({ error: 'Convex backend is not configured on Worker.' }, 503);
        }
        return json(snapshot);
      }

      if (pathname === '/api/admin/restore' && request.method === 'POST') {
        const caller = await verifyCallerToken(request, env);
        if (!caller.isBoss) {
          return json({ error: 'Unauthorized: Boss (Superadmin) access required.' }, 403);
        }
        const body = (await request.json()) as {
          collection?: string;
          documents?: Array<{ docId?: string; id?: string; [k: string]: any }>;
        };
        if (!body.collection || !Array.isArray(body.documents)) {
          return json({ error: 'Invalid restore payload: collection and documents[] required.' }, 400);
        }
        const formatted = body.documents.map((d) => ({
          docId: String(d.docId || d.id || `restored_${Math.random().toString(36).slice(2, 9)}`),
          data: d,
        }));
        const result = await callConvexMutate(env, {
          action: 'batchUpsert',
          collection: body.collection,
          documents: formatted,
        });
        return json(result || { success: true });
      }

      // -----------------------------------------------------------------------
      // 6. Gemini AI & Chatbot Endpoints (Native Fetch — Edge Compatible)
      // -----------------------------------------------------------------------
      if (pathname === '/api/admin/generate-ai-hub' && request.method === 'POST') {
        const caller = await verifyCallerToken(request, env);
        if (!caller.isManagerOrBoss) {
          return json({ error: 'Unauthorized: Admin access required.' }, 403);
        }
        const { type, prompt, category, apiKey: bodyKey } = (await request.json()) as any;
        if (!type || !prompt || !category) {
          return json({ error: 'Missing required fields: type, prompt, category.' }, 400);
        }
        const apiKey = await resolveGeminiKey(bodyKey, env);
        if (!apiKey) return json({ error: 'Gemini API key is not configured.' }, 400);

        const aiPrompt =
          type === 'faq'
            ? `Create exactly 3 relevant Bali travel FAQs with detailed expert answers about "${prompt}" in category "${category}". Return a JSON array of {question, answer}.`
            : `Create 1 actionable Bali travel tip about "${prompt}" in category "${category}". Return a JSON object {title, content}.`;

        const out = await callGeminiRest(apiKey, {
          contents: aiPrompt,
          systemInstruction:
            'You are an expert Bali travel SEO content writer for Caspla Bali Group / Bali Adventours.',
          responseMimeType: 'application/json',
        });
        return json({ data: JSON.parse(stripJsonCodeFences(out.text)) });
      }

      if (pathname === '/api/gemini/ask-concierge' && request.method === 'POST') {
        const { query, apiKey: bodyKey } = (await request.json()) as any;
        if (!query || typeof query !== 'string') {
          return json({ error: 'Missing query parameter.' }, 400);
        }
        const apiKey = await resolveGeminiKey(bodyKey, env);
        if (!apiKey) return json({ error: 'Gemini API key is not configured.' }, 400);

        let fellBack = false;
        let out: { text: string; candidates?: any[] };
        try {
          out = await callGeminiRest(apiKey, {
            model: 'gemini-2.5-flash',
            contents: query,
            systemInstruction:
              'You are the AI Travel Concierge for Caspla Bali Group / Bali Adventours. Answer tourists warmly and quote IDR prices accurately.',
            tools: [{ googleSearch: {} }],
          });
        } catch {
          fellBack = true;
          out = await callGeminiRest(apiKey, {
            model: 'gemini-2.5-flash',
            contents: query,
            systemInstruction:
              'You are the AI Travel Concierge for Caspla Bali Group / Bali Adventours. Answer warmly and accurately.',
          });
        }

        const chunks = out.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
        const sources = chunks
          .filter((c: any) => c.web?.uri)
          .map((c: any) => ({ title: c.web.title || 'Source', url: c.web.uri }));
        return json({ answer: out.text, sources, fellBack });
      }

      if (pathname === '/api/gemini/generate-tour' && request.method === 'POST') {
        const { prompt, apiKey: bodyKey } = (await request.json()) as any;
        if (!prompt) return json({ error: 'Missing required field: prompt' }, 400);
        const apiKey = await resolveGeminiKey(bodyKey, env);
        if (!apiKey) return json({ error: 'Gemini API key not configured.' }, 400);

        const out = await callGeminiRest(apiKey, {
          contents: prompt,
          systemInstruction:
            'Design a professional Bali tour in JSON: { title, description, duration, highlights: string[], inclusions: string[], exclusions: string[], itinerary: [{day, title, description}], importantInfo }. First itinerary item must be hotel pickup and last item hotel return.',
          responseMimeType: 'application/json',
        });
        return json(JSON.parse(stripJsonCodeFences(out.text)));
      }

      if (pathname === '/api/gemini/generate-inventory' && request.method === 'POST') {
        const { prompt, category, title, apiKey: bodyKey } = (await request.json()) as any;
        if (!prompt && !title) return json({ error: 'Missing prompt or title.' }, 400);
        const apiKey = await resolveGeminiKey(bodyKey, env);
        if (!apiKey) return json({ error: 'Gemini API key not configured.' }, 400);

        const out = await callGeminiRest(apiKey, {
          contents: `Category: ${category || 'activity'}\nTitle: ${title || ''}\nPrompt: ${prompt || ''}`,
          systemInstruction:
            'Write conversion-focused copy in JSON: { title, description, duration, inclusions: string[] } for Caspla Bali Group.',
          responseMimeType: 'application/json',
        });
        return json(JSON.parse(stripJsonCodeFences(out.text)));
      }

      if (pathname === '/api/gemini/generate-blog' && request.method === 'POST') {
        const { prompt, apiKey: bodyKey } = (await request.json()) as any;
        if (!prompt) return json({ error: 'Missing prompt.' }, 400);
        const apiKey = await resolveGeminiKey(bodyKey, env);
        if (!apiKey) return json({ error: 'Gemini API key not configured.' }, 400);

        const out = await callGeminiRest(apiKey, {
          contents: prompt,
          systemInstruction:
            'Write an SEO-optimized Bali travel blog post (600-800 words HTML content) in JSON: { title, excerpt, content, category, tags: string[] }.',
          responseMimeType: 'application/json',
        });
        return json(JSON.parse(stripJsonCodeFences(out.text)));
      }

      if (pathname === '/api/gemini/generate-itinerary' && request.method === 'POST') {
        const { userData, apiKey: bodyKey } = (await request.json()) as any;
        if (!userData) return json({ error: 'Missing userData.' }, 400);
        const apiKey = await resolveGeminiKey(bodyKey, env);
        if (!apiKey) return json({ error: 'Gemini API key not configured.' }, 400);

        let tours: any[] = [];
        try {
          tours =
            (await callConvexQuery<any[]>(env, {
              action: 'list',
              collection: 'tours',
              status: 'active',
              limit: 20,
            })) || [];
        } catch {
          // proceed without catalog if unseeded
        }

        const out = await callGeminiRest(apiKey, {
          contents: `Create a personalized Bali itinerary for ${JSON.stringify(
            userData
          )} using available tours: ${JSON.stringify(
            tours.map((t) => ({ id: t.id, title: t.title, slug: t.slug }))
          )}`,
          systemInstruction:
            'You are Didi, AI Travel Planner for Bali Adventours. Return valid JSON matching { planTitle, summary, dailyPlans: [{ day, title, activities: [{ time, title, description, type }], accommodationRecommendation: { name, reason, estimatedPrice } }], recommendedTours: [{ tourId, title, reason, slug }], estimatedTotalBudget: { amount, breakdown }, travelTips: string[] }.',
          responseMimeType: 'application/json',
        });
        return json(JSON.parse(stripJsonCodeFences(out.text)));
      }

      if (pathname === '/api/gemini/extract-booking' && request.method === 'POST') {
        const { emailText, apiKey: bodyKey } = (await request.json()) as any;
        if (!emailText) return json({ error: 'Missing emailText.' }, 400);
        const apiKey = await resolveGeminiKey(bodyKey, env);
        if (!apiKey) return json({ error: 'Gemini API key not configured.' }, 400);

        const out = await callGeminiRest(apiKey, {
          contents: `Extract structured booking fields from:\n"""\n${emailText}\n"""`,
          systemInstruction:
            'Extract JSON { customerName, customerEmail, customerPhone, customerCountry, tourTitle, date, time, adults, children, totalAmount, currency, packageName, specialRequirements, bookingReference, source, agentName, agentAgencyName, isWalkIn, commissionPercent, commissionAmount, netAmount, items: [{ category, title, quantity, unitPrice }] }.',
          responseMimeType: 'application/json',
        });
        return json(JSON.parse(stripJsonCodeFences(out.text)));
      }

      if (pathname === '/api/chatbot' && request.method === 'POST') {
        const { messages } = (await request.json()) as any;
        const apiKey = await resolveGeminiKey(undefined, env);
        if (!apiKey) {
          return json({
            reply:
              'Halo! Our AI Travel Assistant is currently offline. Please reach us on WhatsApp for immediate assistance with your Bali trip.',
          });
        }

        let activeTours: any[] = [];
        try {
          activeTours =
            (await callConvexQuery<any[]>(env, {
              action: 'list',
              collection: 'tours',
              status: 'active',
              limit: 15,
            })) || [];
        } catch {
          // ignore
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
        return json({ reply: out.text });
      }

      // -----------------------------------------------------------------------
      // 7. WhatsApp Edge Gateway & Webhook Persistence in Convex
      // -----------------------------------------------------------------------
      if (pathname === '/api/send-whatsapp' && request.method === 'POST') {
        const caller = await verifyCallerToken(request, env);
        const body = (await request.json()) as any;
        const { type, booking, customMessage, message, receiver } = body || {};
        const finalMsg = customMessage || message || '';
        const isOwner = caller.authenticated && booking && caller.uid === booking.userId;
        const isAnon = booking && booking.userId === 'anonymous';

        if (!caller.isStaff && !isOwner && !isAnon) {
          return json({ error: 'Forbidden: Not authorized to send WhatsApp notification.' }, 403);
        }

        const comm = await resolveCommSettings(env);
        let textToSend = finalMsg;
        let targetPhone = receiver || booking?.customerData?.phone;

        if (!textToSend && type === 'booking_confirmation') {
          textToSend = formatBookingTemplate(
            comm.whatsappTemplates?.booking_confirmation?.message ||
              'Halo {{customerName}}, booking anda untuk {{tourTitle}} ({{date}}) dikonfirmasi. Booking ID: {{bookingId}}',
            booking
          );
        } else if (!textToSend && type === 'admin_notification') {
          textToSend = formatBookingTemplate(
            comm.whatsappTemplates?.admin_notification?.message ||
              'New Booking! {{customerName}} booked {{tourTitle}} ({{date}}). Total: {{totalAmount}}',
            booking
          );
          targetPhone = comm.adminNotificationPhone || targetPhone;
        } else if (!textToSend && type === 'booking_status_updated') {
          textToSend = formatBookingTemplate(
            comm.whatsappTemplates?.booking_status_updated?.message ||
              'Halo {{customerName}}, status booking {{bookingId}} diperbarui: {{status}}',
            booking
          );
        }

        if (!targetPhone) {
          return json({ success: false, error: 'No receiver phone number provided.' }, 400);
        }

        const result = await sendWhatsAppEdge(
          {
            ...body,
            number: targetPhone,
            message: textToSend,
          },
          comm
        );
        return json(result);
      }

      if (pathname === '/api/whatsapp/webhook' && request.method === 'GET') {
        const mode = url.searchParams.get('hub.mode');
        const token = url.searchParams.get('hub.verify_token');
        const challenge = url.searchParams.get('hub.challenge');
        const comm = await resolveCommSettings(env);
        if (mode === 'subscribe' && token && token === comm.wabaVerifyToken) {
          return new Response(challenge || '', { status: 200 });
        }
        return new Response('Forbidden', { status: 403 });
      }

      if (pathname === '/api/whatsapp/webhook' && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as any;
        const msg = body?.payload || body?.data || body;
        const chatId = msg?.chatId || msg?.from;
        if (chatId) {
          const msgId = msg.id || `wa_${Date.now()}`;
          const nowIso = new Date().toISOString();
          await callConvexMutate(env, {
            action: 'upsert',
            collection: 'whatsapp_messages',
            docId: msgId,
            data: {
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
          }).catch(() => {});

          await callConvexMutate(env, {
            action: 'upsert',
            collection: 'whatsapp_chats',
            docId: chatId,
            data: {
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
          }).catch(() => {});
        }
        return json({ received: true });
      }

      if (pathname === '/api/whatsapp-chats' && request.method === 'GET') {
        const caller = await verifyCallerToken(request, env);
        if (!caller.isStaff) return json({ error: 'Unauthorized' }, 403);
        const chats =
          (await callConvexQuery<any[]>(env, {
            action: 'list',
            collection: 'whatsapp_chats',
            limit: 100,
          })) || [];
        return json({ chats });
      }

      if (pathname === '/api/whatsapp-messages' && request.method === 'GET') {
        const caller = await verifyCallerToken(request, env);
        if (!caller.isStaff) return json({ error: 'Unauthorized' }, 403);
        const chatId = url.searchParams.get('chatId') || undefined;
        const messages =
          (await callConvexQuery<any[]>(env, {
            action: 'list',
            collection: 'whatsapp_messages',
            chatId,
            limit: 200,
          })) || [];
        return json({ messages });
      }

      if (pathname === '/api/whatsapp-status' && request.method === 'GET') {
        const caller = await verifyCallerToken(request, env);
        if (!caller.isStaff) return json({ error: 'Unauthorized' }, 403);
        const comm = await resolveCommSettings(env);
        const baseUrl = String(comm.openwaBaseUrl || '').replace(/\/+$/, '');
        if (!baseUrl) return json({ status: 'UNCONFIGURED' });
        const res = await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(comm.openwaSessionId)}`, {
          headers: comm.openwaApiKey ? { 'x-api-key': comm.openwaApiKey } : {},
        });
        const data = await res.json().catch(() => ({ status: 'UNKNOWN' }));
        return json(data, res.status);
      }

      if (pathname === '/api/whatsapp-send' && request.method === 'POST') {
        const caller = await verifyCallerToken(request, env);
        if (!caller.isStaff) return json({ error: 'Unauthorized' }, 403);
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
        return json(result);
      }

      if (pathname === '/api/whatsapp-start' && request.method === 'POST') {
        const caller = await verifyCallerToken(request, env);
        if (!caller.isManagerOrBoss) return json({ error: 'Unauthorized' }, 403);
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
        return json(await res.json().catch(() => ({ ok: res.ok })), res.status);
      }

      if (pathname === '/api/whatsapp-qr' && request.method === 'GET') {
        const caller = await verifyCallerToken(request, env);
        if (!caller.isManagerOrBoss) return json({ error: 'Unauthorized' }, 403);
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
        return json({ icons: [] });
      }

      if (pathname.startsWith('/api/reicons/icon/') && request.method === 'GET') {
        return json({ error: 'Dynamic icon SVG bundle handled client-side via reicon-react.' }, 404);
      }

      if (pathname === '/api/runtime-config' && request.method === 'GET') {
        return json({
          runtime: 'cloudflare-workers',
          database: 'convex',
          convexUrl: getConvexCloudUrl(env),
          convexSiteUrl: getConvexSiteUrl(env),
          adminEmail: env.ADMIN_EMAIL || '',
        });
      }

      if (pathname.startsWith('/api/')) {
        return json({ error: `API route not found: ${pathname}` }, 404);
      }

      // -----------------------------------------------------------------------
      // 8. Static Assets & Single Page Application Fallback
      // -----------------------------------------------------------------------
      const assetResponse = (await env.ASSETS.fetch(request as any)) as unknown as Response;
      const contentType = assetResponse.headers.get('content-type') || '';
      const runtimeConvexUrl = getConvexCloudUrl(env);

      if (runtimeConvexUrl && contentType.includes('text/html')) {
        const html = await assetResponse.text();
        const runtimePayload = JSON.stringify({
          convexUrl: runtimeConvexUrl,
          adminEmail: env.ADMIN_EMAIL || '',
        }).replace(/</g, '\\u003c');
        const injectedHtml = html.replace(
          '</head>',
          `<script>window.__CASPLA_RUNTIME__=${runtimePayload};</script></head>`
        );
        const headers = new Headers(assetResponse.headers);
        headers.delete('content-length');
        return new Response(injectedHtml, {
          status: assetResponse.status,
          statusText: assetResponse.statusText,
          headers,
        });
      }

      return assetResponse;
    } catch (error: any) {
      console.error('[Cloudflare Worker Error]:', error?.message || error);
      return json({ error: error?.message || 'Internal Worker Error' }, 500);
    }
  },
};
