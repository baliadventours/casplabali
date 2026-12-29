import type { Express, Request, Response } from 'express';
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
  rawGetDocument,
  resolveActorFromToken,
} from './d1Engine';
import { getLocalSqliteD1 } from './localSqliteD1';

const SESSION_COOKIE_NAME = 'caspla_session';
const SESSION_MAX_AGE_SEC = 30 * 24 * 60 * 60;

function isSecureRequest(req: Request): boolean {
  const xfProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  return req.secure || xfProto === 'https';
}

function parseCookieValue(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) {
      const raw = part.slice(eq + 1).trim();
      return raw ? decodeURIComponent(raw) : null;
    }
  }
  return null;
}

function setSessionCookie(res: Response, token: string, secure: boolean) {
  const encoded = encodeURIComponent(token);
  const cookie = secure
    ? `${SESSION_COOKIE_NAME}=${encoded}; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=${SESSION_MAX_AGE_SEC}`
    : `${SESSION_COOKIE_NAME}=${encoded}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_MAX_AGE_SEC}`;
  res.setHeader('Set-Cookie', cookie);
}

function clearSessionCookie(res: Response, secure: boolean) {
  const cookie = secure
    ? `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=0`
    : `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
  res.setHeader('Set-Cookie', cookie);
}

function extractToken(req: Request): { token: string | null; viaCookie: boolean } {
  const authHeader = String(req.headers.authorization || '');
  if (authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer && bearer !== 'undefined' && bearer !== 'null') {
      return { token: bearer, viaCookie: false };
    }
  }
  const cookieToken = parseCookieValue(req.headers.cookie, SESSION_COOKIE_NAME);
  if (cookieToken) {
    return { token: cookieToken, viaCookie: true };
  }
  return { token: null, viaCookie: false };
}

function assertCsrfSafe(req: Request, viaCookie: boolean) {
  if (!viaCookie) return;
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return;
  if (req.headers['x-requested-with'] === 'CasplaOps') return;
  const origin = req.headers.origin;
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '');
  if (origin && host) {
    try {
      if (new URL(origin).host === host) return;
    } catch {
      // ignore invalid origin
    }
  }
  throw new D1AppError(403, 'csrf-blocked', 'Forbidden: Cross-site request blocked.');
}

function handleError(res: Response, err: any) {
  if (err instanceof D1AppError) {
    return res.status(err.status).json({ error: err.message, code: err.code });
  }
  console.error('[Local D1 Express Error]:', err?.message || err);
  return res.status(500).json({ error: err?.message || 'Internal Server Error' });
}

export function registerLocalD1Routes(
  app: Express,
  opts?: {
    sendEmail?: (payload: { to: string[]; subject: string; html: string }) => Promise<any>;
  }
) {
  const db = getLocalSqliteD1();
  const adminEmail = process.env.ADMIN_EMAIL || 'baliadventours@gmail.com';
  void ensureD1Schema(db).catch((err) => {
    console.error('[Local SQLite D1] Schema init error:', err?.message || err);
  });

  app.get('/api/kiosk/lookup', async (req, res) => {
    try {
      const code = String(req.query?.code || req.query?.uid || '').trim();
      const result = await d1KioskLookupBand(db, code);
      res.setHeader('Cache-Control', 'no-store');
      return res.json(result);
    } catch (err) {
      return handleError(res, err);
    }
  });

  app.post('/api/auth/signup', async (req, res) => {
    try {
      const result = await d1AuthSignUp(
        db,
        {
          email: String(req.body?.email || ''),
          password: String(req.body?.password || ''),
          displayName: req.body?.displayName,
        },
        adminEmail
      );
      setSessionCookie(res, result.token, isSecureRequest(req));
      return res.json(result);
    } catch (err) {
      return handleError(res, err);
    }
  });

  app.post('/api/auth/signin', async (req, res) => {
    try {
      const result = await d1AuthSignIn(
        db,
        {
          email: String(req.body?.email || ''),
          password: String(req.body?.password || ''),
        },
        adminEmail
      );
      setSessionCookie(res, result.token, isSecureRequest(req));
      return res.json(result);
    } catch (err) {
      return handleError(res, err);
    }
  });

  app.get('/api/auth/session', async (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const { token } = extractToken(req);
      const actor = await resolveActorFromToken(db, token, adminEmail);
      if (!actor.authenticated || !actor.uid) {
        return res.json({ user: null });
      }
      return res.json({
        user: {
          uid: actor.uid,
          email: actor.email,
          displayName: actor.displayName || actor.email?.split('@')[0] || '',
          photoURL: actor.photoURL,
          role: actor.role,
        },
      });
    } catch (err) {
      return handleError(res, err);
    }
  });

  app.post('/api/auth/signout', async (req, res) => {
    try {
      const { token, viaCookie } = extractToken(req);
      assertCsrfSafe(req, viaCookie);
      await d1AuthSignOut(db, token);
      clearSessionCookie(res, isSecureRequest(req));
      return res.json({ signedOut: true });
    } catch (err) {
      return handleError(res, err);
    }
  });

  app.post('/api/auth/profile', async (req, res) => {
    try {
      const { token, viaCookie } = extractToken(req);
      assertCsrfSafe(req, viaCookie);
      if (!token) {
        return res.status(401).json({ error: 'Unauthorized: Please sign in again.', code: 'auth/unauthorized' });
      }
      const updated = await d1AuthUpdateProfile(db, token, req.body || {}, adminEmail);
      return res.json(updated);
    } catch (err) {
      return handleError(res, err);
    }
  });

  app.post('/api/auth/admin-provision', async (req, res) => {
    try {
      const { token, viaCookie } = extractToken(req);
      assertCsrfSafe(req, viaCookie);
      if (!token) {
        return res.status(401).json({ error: 'Unauthorized: Sign in required.', code: 'auth/unauthorized' });
      }
      const result = await d1AuthAdminProvisionUser(
        db,
        token,
        {
          email: String(req.body?.email || ''),
          password: String(req.body?.password || ''),
          displayName: String(req.body?.displayName || ''),
          role: req.body?.role,
        },
        adminEmail
      );
      return res.json(result);
    } catch (err) {
      return handleError(res, err);
    }
  });

  app.post('/api/auth/forgot-password', async (req, res) => {
    try {
      const cleanEmail = String(req.body?.email || '').trim().toLowerCase();
      if (!cleanEmail || !cleanEmail.includes('@')) {
        return res.status(400).json({ error: 'Please enter a valid email address.' });
      }
      const resetPayload = await d1AuthCreateResetToken(db, cleanEmail, adminEmail);
      if (resetPayload.found && resetPayload.token && opts?.sendEmail) {
        const isLocal = req.hostname === 'localhost' || req.hostname === '127.0.0.1';
        const origin = process.env.APP_URL || (isLocal ? `${req.protocol}://${req.get('host')}` : '');
        if (!origin) {
          return res.status(503).json({ error: 'Password reset service is not configured.' });
        }
        const resetLink = `${origin.replace(/\/+$/, '')}/login?mode=reset&token=${encodeURIComponent(
          resetPayload.token
        )}`;
        const safeName = String(resetPayload.displayName || cleanEmail.split('@')[0])
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;');
        await opts
          .sendEmail({
            to: [cleanEmail],
            subject: 'Reset your Caspla Bali Group password',
            html: `<p>Hello ${safeName},</p><p>Click to reset your password: <a href="${resetLink}">${resetLink}</a></p>`,
          })
          .catch(() => {});
      }
      return res.json({ success: true });
    } catch (err) {
      return handleError(res, err);
    }
  });

  app.post('/api/auth/confirm-reset', async (req, res) => {
    try {
      const result = await d1AuthConfirmPasswordReset(
        db,
        {
          token: String(req.body?.token || ''),
          newPassword: String(req.body?.newPassword || ''),
        },
        adminEmail
      );
      setSessionCookie(res, result.token, isSecureRequest(req));
      return res.json(result);
    } catch (err) {
      return handleError(res, err);
    }
  });

  app.post('/api/auth/google', async (req, res) => {
    try {
      const result = await d1AuthSignInWithGoogle(
        db,
        String(req.body?.idToken || ''),
        adminEmail,
        process.env.GOOGLE_CLIENT_ID
      );
      setSessionCookie(res, result.token, isSecureRequest(req));
      return res.json(result);
    } catch (err) {
      return handleError(res, err);
    }
  });

  app.post('/api/d1/list', async (req, res) => {
    try {
      const { token, viaCookie } = extractToken(req);
      assertCsrfSafe(req, viaCookie);
      const actor = await resolveActorFromToken(db, token, adminEmail);
      const rows = await d1ListCollection(db, actor, {
        collection: String(req.body?.collection || ''),
        limit: req.body?.limit,
        status: req.body?.status,
        userId: req.body?.userId,
        bookingId: req.body?.bookingId,
        email: req.body?.email,
        chatId: req.body?.chatId,
      });
      return res.json({ data: rows });
    } catch (err) {
      return handleError(res, err);
    }
  });

  app.post('/api/d1/get', async (req, res) => {
    try {
      const { token, viaCookie } = extractToken(req);
      assertCsrfSafe(req, viaCookie);
      const actor = await resolveActorFromToken(db, token, adminEmail);
      const doc = await d1GetDocument(
        db,
        actor,
        String(req.body?.collection || ''),
        String(req.body?.docId || '')
      );
      return res.json({ data: doc });
    } catch (err) {
      return handleError(res, err);
    }
  });

  app.post('/api/d1/upsert', async (req, res) => {
    try {
      const { token, viaCookie } = extractToken(req);
      assertCsrfSafe(req, viaCookie);
      const actor = await resolveActorFromToken(db, token, adminEmail);
      const result = await d1UpsertDocument(db, actor, {
        collection: String(req.body?.collection || ''),
        docId: String(req.body?.docId || ''),
        data: req.body?.data || {},
        merge: req.body?.merge,
      });
      return res.json(result);
    } catch (err) {
      return handleError(res, err);
    }
  });

  app.post('/api/d1/delete', async (req, res) => {
    try {
      const { token, viaCookie } = extractToken(req);
      assertCsrfSafe(req, viaCookie);
      const actor = await resolveActorFromToken(db, token, adminEmail);
      const result = await d1DeleteDocument(
        db,
        actor,
        String(req.body?.collection || ''),
        String(req.body?.docId || '')
      );
      return res.json(result);
    } catch (err) {
      return handleError(res, err);
    }
  });

  app.post('/api/bookings/create', async (req, res) => {
    try {
      const { token, viaCookie } = extractToken(req);
      assertCsrfSafe(req, viaCookie);
      const actor = await resolveActorFromToken(db, token, adminEmail);
      const created = await d1CreatePublicBooking(db, actor, {
        tourId: String(req.body?.tourId || ''),
        packageName: req.body?.packageName,
        date: String(req.body?.date || ''),
        time: req.body?.time,
        adults: Number(req.body?.adults || 0),
        children: Number(req.body?.children || 0),
        selectedTransportId: req.body?.selectedTransportId ?? req.body?.selectedTransport?.id ?? null,
        selectedAddOns: Array.isArray(req.body?.selectedAddOns) ? req.body.selectedAddOns : [],
        couponCode: req.body?.couponCode,
        paymentMethod: req.body?.paymentMethod,
        customerId: req.body?.customerId,
        customerData: req.body?.customerData || {},
      });
      return res.status(201).json(created);
    } catch (err) {
      return handleError(res, err);
    }
  });

  app.post('/api/coupons/validate', async (req, res) => {
    try {
      const code = String(req.body?.code || '').trim().toUpperCase();
      if (!code || code.length > 64) {
        return res.status(400).json({ valid: false, error: 'Invalid coupon code.' });
      }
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
          // ignore malformed doc
        }
      }
      if (!matched) {
        return res.status(404).json({ valid: false, error: 'Invalid or expired coupon code.' });
      }
      const subtotal = Number(req.body?.subtotal || 0);
      const minValue = Number(matched.minBookingValue || 0);
      if (minValue > 0 && subtotal > 0 && subtotal < minValue) {
        return res.status(400).json({ valid: false, error: `Minimum booking value is Rp ${minValue.toLocaleString('id-ID')}.`, minBookingValue: minValue });
      }
      return res.json({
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
      });
    } catch (err) {
      return handleError(res, err);
    }
  });

  app.post('/api/bookings/lookup', async (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const bookingRef = String(req.body?.bookingId || '').trim();
      const email = String(req.body?.email || '').trim().toLowerCase();
      if (!bookingRef || !email || !email.includes('@')) {
        return res.status(400).json({ error: 'Booking reference and email address are required.' });
      }
      let found: any = await rawGetDocument(db, 'bookings', bookingRef);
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
              // skip
            }
          }
        }
      }
      const foundEmail = String(found?.customerData?.email || found?.email || '').trim().toLowerCase();
      if (!found || foundEmail !== email) {
        return res.status(404).json({ error: 'Booking not found or email does not match.' });
      }
      return res.json({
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
      });
    } catch (err) {
      return handleError(res, err);
    }
  });

  app.post('/api/payments/paypal/verify', async (req, res) => {
    try {
      const { token } = extractToken(req);
      const actor = await resolveActorFromToken(db, token, adminEmail);
      const bookingId = String(req.body?.bookingId || '').trim();
      const orderId = String(req.body?.orderId || '').trim();
      if (!bookingId || !orderId || !/^[A-Za-z0-9_-]{4,80}$/.test(orderId)) {
        return res.status(400).json({ error: 'Valid bookingId and PayPal orderId are required.' });
      }
      const paySettings = (await rawGetDocument(db, 'settings', 'payment')) || {};
      const mode = String(process.env.PAYPAL_MODE || paySettings.paypalMode || 'sandbox').toLowerCase();
      const isLive = mode === 'live';
      const clientId = String(
        isLive
          ? process.env.PAYPAL_CLIENT_ID || paySettings.paypalClientId || ''
          : process.env.PAYPAL_SANDBOX_CLIENT_ID || paySettings.paypalSandboxClientId || process.env.PAYPAL_CLIENT_ID || paySettings.paypalClientId || ''
      ).trim();
      const clientSecret = String(
        isLive
          ? process.env.PAYPAL_CLIENT_SECRET || paySettings.paypalSecret || ''
          : process.env.PAYPAL_SANDBOX_SECRET || paySettings.paypalSandboxSecret || process.env.PAYPAL_CLIENT_SECRET || paySettings.paypalSecret || ''
      ).trim();
      if (!clientId || !clientSecret) {
        return res.status(503).json({
          error: 'PayPal server verification is not configured. Booking remains pending manual verification.',
        });
      }
      const ppBase = isLive ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com';
      const tokenRes = await fetch(`${ppBase}/v1/oauth2/token`, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: 'grant_type=client_credentials',
      });
      if (!tokenRes.ok) {
        return res.status(502).json({ error: 'Could not authenticate with PayPal verification API.' });
      }
      const tokenData = (await tokenRes.json()) as { access_token?: string };
      const orderRes = await fetch(`${ppBase}/v2/checkout/orders/${encodeURIComponent(orderId)}`, {
        headers: { Authorization: `Bearer ${tokenData.access_token || ''}` },
      });
      if (!orderRes.ok) {
        return res.status(400).json({ error: 'PayPal order verification failed.' });
      }
      const order = (await orderRes.json()) as any;
      if (String(order?.status || '').toUpperCase() !== 'COMPLETED') {
        return res.status(400).json({ error: `PayPal order status is ${String(order?.status || 'UNKNOWN')}, not COMPLETED.` });
      }
      const purchaseUnit = Array.isArray(order?.purchase_units) ? order.purchase_units[0] : null;
      const expectedMerchantId = String(paySettings.paypalMerchantId || '').trim();
      const actualMerchantId = String(purchaseUnit?.payee?.merchant_id || '').trim();
      if (expectedMerchantId && actualMerchantId && expectedMerchantId !== actualMerchantId) {
        return res.status(400).json({ error: 'PayPal payee does not match merchant account.' });
      }
      const verifiedAmount = Number(purchaseUnit?.amount?.value ?? 0);
      const verifiedCurrency = String(purchaseUnit?.amount?.currency_code || '');
      const customId = purchaseUnit?.custom_id ? String(purchaseUnit.custom_id).trim() : undefined;
      if (!Number.isFinite(verifiedAmount) || verifiedAmount <= 0) {
        return res.status(400).json({ error: 'Verified PayPal payment amount is invalid.' });
      }
      const updatedBooking = await d1MarkBookingPaidFromVerifiedPayment(db, bookingId, {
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
        return res.json({
          verified: true,
          bookingId: updatedBooking.id,
          status: updatedBooking.status,
          paymentStatus: updatedBooking.paymentStatus,
        });
      }
      return res.json({ verified: true, booking: updatedBooking });
    } catch (err) {
      return handleError(res, err);
    }
  });

  app.post('/api/d1/reserve-inventory', async (req, res) => {
    try {
      const { token, viaCookie } = extractToken(req);
      assertCsrfSafe(req, viaCookie);
      const actor = await resolveActorFromToken(db, token, adminEmail);
      if (!actor.isStaff) {
        return res.status(403).json({ error: 'Forbidden: Staff authorization required to adjust inventory.' });
      }
      const result = await d1ReserveInventory(db, {
        tourId: String(req.body?.tourId || ''),
        date: String(req.body?.date || ''),
        quantity: Number(req.body?.quantity || 0),
      });
      return res.json(result);
    } catch (err) {
      return handleError(res, err);
    }
  });

  app.post('/api/d1/deduct-wristband', async (req, res) => {
    try {
      const { token, viaCookie } = extractToken(req);
      assertCsrfSafe(req, viaCookie);
      const actor = await resolveActorFromToken(db, token, adminEmail);
      const result = await d1DeductWristbandCoins(db, actor, {
        bandDocId: String(req.body?.bandDocId || ''),
        amount: Number(req.body?.amount || 0),
        idempotencyKey: String(req.body?.idempotencyKey || ''),
        itemName: req.body?.itemName,
        station: req.body?.station,
        cashierId: req.body?.cashierId,
      });
      return res.json(result);
    } catch (err) {
      return handleError(res, err);
    }
  });

  app.post('/api/pos/atomic-commit', async (req, res) => {
    try {
      const { token, viaCookie } = extractToken(req);
      assertCsrfSafe(req, viaCookie);
      const actor = await resolveActorFromToken(db, token, adminEmail);
      const result = await d1PosAtomicCommit(db, actor, req.body || {});
      return res.json(result);
    } catch (err) {
      return handleError(res, err);
    }
  });
}
