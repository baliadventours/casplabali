import { describe, it, expect, beforeEach } from 'vitest';
import { createRequire } from 'node:module';
import {
  escapeHtml,
  escapeJsonForHtmlScript,
  escapeCsvCell,
  isSafeStorageId,
  isSafeExternalHttpUrl,
  sanitizeRichHtml,
} from '../src/lib/security';
import {
  toIntegerIDR,
  idrToCoinsCanonical,
  coinsToIdrCanonical,
  computeCommissionAmountIDR,
  computeBlendedCommissionPct,
  findAgentProductContractStrict,
  getBaliTodayYmd,
} from '../src/lib/pricingEngine';
import { validateDoubleEntryLines } from '../src/lib/erpBlueprintEngine';
import {
  PUBLIC_READ_COLLECTIONS,
  PUBLIC_SETTINGS_DOC_ALLOWLIST,
  SENSITIVE_SETTINGS_KEYS,
} from '../worker/collections';
import {
  d1AuthSignUp,
  d1AuthSignIn,
  d1AuthAdminProvisionUser,
  resolveActorFromToken,
  d1GetDocument,
  d1UpsertDocument,
  d1DeleteDocument,
  d1ListCollection,
  d1CreatePublicBooking,
  d1PosAtomicCommit,
  d1DeductWristbandCoins,
  d1MarkBookingPaidFromVerifiedPayment,
  rawUpsertDocument,
  rawGetDocument,
  type D1ActorContext,
  type D1LikeDatabase,
  type D1LikePreparedStatement,
} from '../worker/d1Engine';

const nodeRequire = createRequire(import.meta.url);

function normalizeParam(val: unknown): any {
  if (val === undefined || val === null) return null;
  if (typeof val === 'boolean') return val ? 1 : 0;
  if (val instanceof Uint8Array) return val;
  if (typeof val === 'number' || typeof val === 'string' || typeof val === 'bigint') {
    return val;
  }
  return JSON.stringify(val);
}

function createInMemoryD1(): D1LikeDatabase {
  const { DatabaseSync } = nodeRequire('node:sqlite') as {
    DatabaseSync: new (location: string) => any;
  };
  const rawDb = new DatabaseSync(':memory:');

  const makeStmt = (sql: string): D1LikePreparedStatement => {
    let params: any[] = [];
    const stmt: D1LikePreparedStatement = {
      bind(...values: unknown[]) {
        params = values.map(normalizeParam);
        return stmt;
      },
      async first<T = Record<string, any>>() {
        const row = rawDb.prepare(sql).get(...params);
        return (row ?? null) as T | null;
      },
      async all<T = Record<string, any>>() {
        const rows = rawDb.prepare(sql).all(...params);
        return { results: (rows || []) as T[] };
      },
      async run() {
        return rawDb.prepare(sql).run(...params);
      },
    };
    return stmt;
  };

  return {
    prepare: makeStmt,
    async batch<T = unknown>(statements: D1LikePreparedStatement[]): Promise<T[]> {
      const results: T[] = [];
      for (const s of statements) {
        results.push((await s.run()) as T);
      }
      return results;
    },
  };
}

const PUBLIC_ACTOR: D1ActorContext = {
  authenticated: false,
  uid: null,
  email: null,
  role: 'guest',
  isBoss: false,
  isManagerOrBoss: false,
  isStaff: false,
};

const BOAT_STAFF_ACTOR: D1ActorContext = {
  authenticated: true,
  uid: 'usr_boat_1',
  email: 'boat@casplabali.com',
  role: 'boat_staff',
  isBoss: false,
  isManagerOrBoss: false,
  isStaff: true,
};

const BOSS_ACTOR: D1ActorContext = {
  authenticated: true,
  uid: 'usr_boss_1',
  email: 'baliadventours@gmail.com',
  role: 'boss',
  isBoss: true,
  isManagerOrBoss: true,
  isStaff: true,
};

describe('security utilities', () => {
  it('escapes HTML special characters', () => {
    expect(escapeHtml('<script>"alert(\'x\')&</script>')).toBe(
      '&lt;script&gt;&quot;alert(&#39;x&#39;)&amp;&lt;/script&gt;'
    );
    expect(escapeHtml(null)).toBe('');
  });

  it('validates safe storage IDs and blocks path traversal', () => {
    expect(isSafeStorageId('img_1234-ABCD')).toBe(true);
    expect(isSafeStorageId('../etc/passwd')).toBe(false);
    expect(isSafeStorageId('a/b')).toBe(false);
    expect(isSafeStorageId('')).toBe(false);
    expect(isSafeStorageId('a'.repeat(129))).toBe(false);
  });

  it('blocks SSRF targets while allowing public http/https URLs', () => {
    expect(isSafeExternalHttpUrl('https://casplabali.com/photo.jpg').safe).toBe(true);
    expect(isSafeExternalHttpUrl('http://localhost:3000/api').safe).toBe(false);
    expect(isSafeExternalHttpUrl('http://169.254.169.254/latest/meta-data/').safe).toBe(false);
    expect(isSafeExternalHttpUrl('http://10.0.0.1/admin').safe).toBe(false);
    expect(isSafeExternalHttpUrl('http://192.168.1.1/').safe).toBe(false);
    expect(isSafeExternalHttpUrl('http://[::1]/').safe).toBe(false);
    expect(isSafeExternalHttpUrl('javascript:alert(1)').safe).toBe(false);
    expect(isSafeExternalHttpUrl('https://user:pass@example.com/').safe).toBe(false);
  });

  it('sanitizes dangerous HTML tags, event handlers, and unsafe URLs', () => {
    const dirty =
      '<p>Hello <strong>Bali</strong></p>' +
      '<script>alert(1)</script>' +
      '<iframe src="https://evil.test"></iframe>' +
      '<svg onload="alert(2)"><circle/></svg>' +
      '<img src="https://example.com/a.png" onerror="alert(3)">' +
      '<a href="javascript:alert(4)">bad</a>' +
      '<a href="data:text/html,<script>alert(5)</script>">data</a>' +
      '<a href="https://casplabali.com">good</a>';

    const clean = sanitizeRichHtml(dirty);
    // In non-DOM runtimes (Node/SSR), sanitizeRichHtml fails closed by HTML-escaping everything
    expect(clean).not.toMatch(/<script/i);
    expect(clean).not.toMatch(/<iframe/i);
    expect(clean).not.toMatch(/<svg/i);
    expect(clean).not.toMatch(/<img/i);
    expect(clean).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('blocks advanced SSRF bypass vectors (trailing dots, CGNAT, IPv4-mapped IPv6, link-local, ULA)', () => {
    expect(isSafeExternalHttpUrl('http://localhost./api').safe).toBe(false);
    expect(isSafeExternalHttpUrl('http://metadata.google.internal./').safe).toBe(false);
    expect(isSafeExternalHttpUrl('http://100.64.0.1/internal').safe).toBe(false);
    expect(isSafeExternalHttpUrl('http://[::ffff:127.0.0.1]/').safe).toBe(false);
    expect(isSafeExternalHttpUrl('http://[fe80::1]/').safe).toBe(false);
    expect(isSafeExternalHttpUrl('http://[febf::1]/').safe).toBe(false);
    expect(isSafeExternalHttpUrl('http://[fd00::1]/').safe).toBe(false);
    expect(isSafeExternalHttpUrl('http://[::]/').safe).toBe(false);
    expect(isSafeExternalHttpUrl('http://0.0.0.0/').safe).toBe(false);
  });

  it('neutralizes </script> breakout in escapeJsonForHtmlScript', () => {
    const out = escapeJsonForHtmlScript({ title: '</script><script>alert(1)</script>' });
    expect(out).not.toContain('</script>');
    expect(out).toContain('\\u003c/script\\u003e');
  });

  it('neutralizes CSV formula injection including leading whitespace', () => {
    expect(escapeCsvCell('=SUM(A1:A2)')).toBe(`"'=SUM(A1:A2)"`);
    expect(escapeCsvCell('  +1+1')).toBe(`"'  +1+1"`);
    expect(escapeCsvCell('-2+3')).toBe(`"'-2+3"`);
    expect(escapeCsvCell('@cmd|calc')).toBe(`"'@cmd|calc"`);
    expect(escapeCsvCell('\tfoo')).toBe(`"'\tfoo"`);
    expect(escapeCsvCell(-25000)).toBe('"-25000"');
    expect(escapeCsvCell('Hello "Bali"')).toBe('"Hello ""Bali"""');
  });

  it('fails closed in non-DOM sanitizeRichHtml by escaping HTML', () => {
    const savedDoc = (globalThis as any).document;
    const savedWin = (globalThis as any).window;
    try {
      delete (globalThis as any).document;
      delete (globalThis as any).window;
      const out = sanitizeRichHtml('<img src=x onerror=alert(1)>');
      expect(out).toBe('&lt;img src=x onerror=alert(1)&gt;');
    } finally {
      if (savedDoc !== undefined) (globalThis as any).document = savedDoc;
      if (savedWin !== undefined) (globalThis as any).window = savedWin;
    }
  });

  it('rejects NaN, Infinity, negative, and unbalanced double-entry journal lines', () => {
    expect(
      validateDoubleEntryLines([
        { accountId: '101', accountName: 'Cash', divisionCode: '01', debit: Number.NaN, credit: 0 },
        { accountId: '401', accountName: 'Rev', divisionCode: '01', debit: 0, credit: 100 },
      ]).valid
    ).toBe(false);
    expect(
      validateDoubleEntryLines([
        { accountId: '101', accountName: 'Cash', divisionCode: '01', debit: Number.POSITIVE_INFINITY, credit: 0 },
        { accountId: '401', accountName: 'Rev', divisionCode: '01', debit: 0, credit: 100 },
      ]).valid
    ).toBe(false);
    expect(
      validateDoubleEntryLines([
        { accountId: '101', accountName: 'Cash', divisionCode: '01', debit: 100, credit: 0 },
        { accountId: '401', accountName: 'Rev', divisionCode: '01', debit: 0, credit: 90 },
      ]).valid
    ).toBe(false);
    expect(
      validateDoubleEntryLines([
        { accountId: '101', accountName: 'Cash', divisionCode: '01', debit: 1000, credit: 0 },
        { accountId: '401', accountName: 'Rev', divisionCode: '01', debit: 0, credit: 1000 },
      ]).valid
    ).toBe(true);
  });

  it('keeps sensitive collections out of public read sets and redacts secret keys', () => {
    expect(PUBLIC_READ_COLLECTIONS.has('communicationSettings')).toBe(false);
    expect(PUBLIC_READ_COLLECTIONS.has('coupons')).toBe(false);
    expect(PUBLIC_READ_COLLECTIONS.has('guides')).toBe(false);
    expect(PUBLIC_SETTINGS_DOC_ALLOWLIST.has('communication')).toBe(false);
    expect(SENSITIVE_SETTINGS_KEYS.has('emailApiKey')).toBe(true);
    expect(SENSITIVE_SETTINGS_KEYS.has('gmailAppPassword')).toBe(true);
    expect(SENSITIVE_SETTINGS_KEYS.has('smtpUser')).toBe(true);
    expect(SENSITIVE_SETTINGS_KEYS.has('adminNotificationPhone')).toBe(true);
  });
});

describe('pricingEngine IDR canonical math', () => {
  it('enforces integer IDR and 1 Coin = Rp 1,000', () => {
    expect(toIntegerIDR(125499.6)).toBe(125500);
    expect(toIntegerIDR(-5000)).toBe(0);
    expect(idrToCoinsCanonical(25000)).toBe(25);
    expect(idrToCoinsCanonical(25499)).toBe(25);
    expect(idrToCoinsCanonical(25500)).toBe(26);
    expect(coinsToIdrCanonical(25)).toBe(25000);
    expect(coinsToIdrCanonical(-3)).toBe(0);
  });

  it('computes integer IDR commission and blended percentage accurately', () => {
    expect(computeCommissionAmountIDR(350000, 15)).toBe(52500);
    expect(computeCommissionAmountIDR(333333, 10)).toBe(33333);
    expect(computeBlendedCommissionPct(52500, 350000)).toBe(15);
    expect(computeBlendedCommissionPct(999999, 100000)).toBe(100);
    expect(computeBlendedCommissionPct(10000, 0)).toBe(0);
  });

  it('matches agent product contracts strictly by ID/docId/SKU only', () => {
    const agent = {
      productContracts: {
        tour_penida: { productId: 'tour_penida', sku: 'NP-01', productName: 'Nusa Penida', netRate: 300000 },
      },
    };
    expect(findAgentProductContractStrict(agent, { id: 'tour_penida' })?.netRate).toBe(300000);
    expect(findAgentProductContractStrict(agent, { sku: 'np-01' })?.netRate).toBe(300000);
    // Fuzzy/name-only item without matching ID or SKU must NOT match
    expect(findAgentProductContractStrict(agent, { id: 'other_id', sku: 'OTHER' })).toBeNull();
  });
});

describe('D1 engine security, RBAC, pricing & POS guarantees', () => {
  let db: D1LikeDatabase;

  beforeEach(() => {
    db = createInMemoryD1();
  });

  it('enforces signup password length, blocks duplicate & passwordless ATO, and does not grant boss to first user', async () => {
    await expect(
      d1AuthSignUp(db, { email: 'first@example.com', password: 'short' })
    ).rejects.toMatchObject({ status: 400, code: 'auth/weak-password' });

    const first = await d1AuthSignUp(db, {
      email: 'first@example.com',
      password: 'StrongPassword123!',
      displayName: 'First User',
    });
    expect(first.user.role).toBe('customer');

    await expect(
      d1AuthSignUp(db, {
        email: 'first@example.com',
        password: 'AnotherStrongPassword1!',
      })
    ).rejects.toMatchObject({ status: 409, code: 'auth/email-already-in-use' });

    // Pre-existing passwordless profile in users collection must block signup takeover
    await rawUpsertDocument(db, 'users', 'legacy_uid', {
      uid: 'legacy_uid',
      email: 'vip@example.com',
      role: 'boss',
      displayName: 'VIP Owner',
    });
    await expect(
      d1AuthSignUp(db, {
        email: 'vip@example.com',
        password: 'AttackerPassword123!',
      })
    ).rejects.toMatchObject({ status: 409, code: 'auth/email-already-in-use' });
  });

  it('redacts sensitive gateway/email secrets from settings for public callers', async () => {
    await rawUpsertDocument(db, 'settings', 'siteConfig', {
      siteName: 'Caspla Bali',
      logoURL: 'https://casplabali.com/logo.png',
      paypalSecret: 'super-secret-paypal',
      smtpPass: 'super-secret-smtp',
      openwaApiKey: 'super-secret-openwa',
      wabaAccessToken: 'super-secret-waba',
    });

    const pub = await d1GetDocument(db, PUBLIC_ACTOR, 'settings', 'siteConfig');
    expect(pub?.siteName).toBe('Caspla Bali');
    expect(pub?.logoURL).toBe('https://casplabali.com/logo.png');
    expect(pub?.paypalSecret).toBeUndefined();
    expect(pub?.smtpPass).toBeUndefined();
    expect(pub?.openwaApiKey).toBeUndefined();
    expect(pub?.wabaAccessToken).toBeUndefined();

    const boss = await d1GetDocument(db, BOSS_ACTOR, 'settings', 'siteConfig');
    expect(boss?.paypalSecret).toBe('super-secret-paypal');
  });

  it('blocks direct unauthenticated booking writes via d1UpsertDocument', async () => {
    await expect(
      d1UpsertDocument(db, PUBLIC_ACTOR, {
        collection: 'bookings',
        docId: 'BKTEST01',
        data: {
          status: 'confirmed',
          paymentStatus: 'paid',
          paidAmount: 9999999,
          payoutStatus: 'paid',
          paymentVerifiedAt: '2026-01-01T00:00:00.000Z',
          role: 'boss',
          isAdmin: true,
          customerData: { fullName: 'Guest', email: 'guest@example.com' },
        },
      })
    ).rejects.toMatchObject({ status: 403 });

    const stored = await rawGetDocument(db, 'bookings', 'BKTEST01');
    expect(stored).toBeNull();
  });

  it('recalculates booking total strictly from D1 pricing, transport, add-ons, and coupons', async () => {
    await rawUpsertDocument(db, 'tours', 'tour_fastboat', {
      title: 'Fast Boat Nusa Penida',
      regularPrice: 300000,
      packages: [
        {
          name: 'Standard Return',
          tiers: [{ minParticipants: 1, maxParticipants: 10, adultPrice: 250000, childPrice: 175000 }],
        },
      ],
    });
    await rawUpsertDocument(db, 'globalTransports', 'tr_ubud', {
      name: 'Ubud Pickup',
      price: 150000,
    });
    await rawUpsertDocument(db, 'globalAddOns', 'addon_snorkel', {
      name: 'Snorkel Gear',
      price: 50000,
    });
    await rawUpsertDocument(db, 'coupons', 'cpn_10', {
      code: 'SAVE10',
      active: true,
      discountType: 'percentage',
      discountValue: 10,
    });

    // Attempt to tamper with price/total/status via extra fields
    const created = await d1CreatePublicBooking(db, PUBLIC_ACTOR, {
      tourId: 'tour_fastboat',
      packageName: 'Standard Return',
      date: '2027-02-15',
      adults: 2,
      selectedTransportId: 'tr_ubud',
      selectedAddOns: [{ id: 'addon_snorkel', quantity: 2 }],
      couponCode: 'SAVE10',
      customerData: { fullName: 'Jane Doe', email: 'jane@example.com' },
      ...({ totalPrice: 1, paymentStatus: 'paid', status: 'confirmed' } as any),
    });

    // Package = 2 * 250,000 = 500,000; 10% coupon off packageTotal = 50,000
    // Transport = 150,000; Add-ons = 2 * 50,000 = 100,000 => 750,000 - 50,000 = 700,000
    expect(created.totalAmount).toBe(700000);
    expect(created.netAmount).toBe(700000);
    expect(created.booking.discountAmount).toBe(50000);
    expect(created.booking.paymentStatus).toBe('pending');
    expect(created.booking.status).toBe('pending');
    expect(created.booking.serverPriced).toBe(true);
  });

  it('guards POS atomic commits against non-staff, negative balances, negative top-ups, and unauthorized extraWrites', async () => {
    await rawUpsertDocument(db, 'rfid_wristbands', 'BAND_01', {
      id: 'BAND_01',
      code: 'BAND_01',
      pointsBalance: 50,
    });

    await expect(
      d1PosAtomicCommit(db, PUBLIC_ACTOR, {
        mode: 'checkout',
        bandDocId: 'BAND_01',
        pointsDelta: -10,
      })
    ).rejects.toMatchObject({ status: 403 });

    await expect(
      d1PosAtomicCommit(db, BOAT_STAFF_ACTOR, {
        mode: 'checkout',
        bandDocId: 'BAND_01',
        pointsDelta: -60,
      })
    ).rejects.toMatchObject({ status: 409, code: 'INSUFFICIENT_POINTS' });

    await expect(
      d1PosAtomicCommit(db, BOSS_ACTOR, {
        mode: 'topup',
        bandDocId: 'BAND_01',
        pointsDelta: -20,
      })
    ).rejects.toMatchObject({ status: 400 });

    const res = await d1PosAtomicCommit(db, BOAT_STAFF_ACTOR, {
      mode: 'checkout',
      bandDocId: 'BAND_01',
      pointsDelta: -10,
      extraWrites: [
        { collection: 'payouts', docId: 'p1', data: { amount: 999999 } },
        { collection: 'bookings', docId: 'b1', data: { status: 'confirmed' } },
      ],
    });
    expect(res.writtenCollections).not.toContain('payouts');
    expect(res.writtenCollections).not.toContain('bookings');
    expect(await rawGetDocument(db, 'payouts', 'p1')).toBeNull();
    expect(await rawGetDocument(db, 'bookings', 'b1')).toBeNull();
  });

  it('blocks insufficient wristband deductions and detects stale concurrent updates', async () => {
    await rawUpsertDocument(db, 'rfid_wristbands', 'BAND_02', {
      id: 'BAND_02',
      code: 'BAND_02',
      balance: 20,
      coins: 20,
    });

    const insufficient = await d1DeductWristbandCoins(db, BOAT_STAFF_ACTOR, {
      bandDocId: 'BAND_02',
      amount: 25,
      idempotencyKey: 'tap_too_much',
    });
    expect(insufficient.success).toBe(false);

    // Simulate a concurrent tap modifying updated_at between read and UPDATE
    const originalPrepare = db.prepare.bind(db);
    let intercepted = false;
    const racyDb: D1LikeDatabase = {
      ...db,
      prepare(query: string) {
        const stmt = originalPrepare(query);
        if (query.startsWith('UPDATE documents SET data = ?, updated_at = ?') && !intercepted) {
          intercepted = true;
          const origRun = stmt.run.bind(stmt);
          stmt.run = async () => {
            await originalPrepare(
              `UPDATE documents SET updated_at = '2099-01-01T00:00:00.000Z'
               WHERE collection = 'rfid_wristbands' AND doc_id = 'BAND_02'`
            ).run();
            return origRun();
          };
        }
        return stmt;
      },
    };

    await expect(
      d1DeductWristbandCoins(racyDb, BOAT_STAFF_ACTOR, {
        bandDocId: 'BAND_02',
        amount: 10,
        idempotencyKey: 'tap_race_1',
      })
    ).rejects.toMatchObject({ status: 409, code: 'conflict' });
  });

  it('enforces payment verification invariants and replay protection on booking payment marks', async () => {
    await rawUpsertDocument(db, 'bookings', 'BK_PAY_1', {
      id: 'BK_PAY_1',
      totalAmount: 500000,
      paymentStatus: 'pending',
      status: 'pending',
    });
    await rawUpsertDocument(db, 'bookings', 'BK_PAY_2', {
      id: 'BK_PAY_2',
      totalAmount: 500000,
      paymentStatus: 'pending',
      status: 'pending',
    });

    await expect(
      d1MarkBookingPaidFromVerifiedPayment(db, 'BK_PAY_1', {
        paymentId: '',
        paymentMethod: 'paypal',
      })
    ).rejects.toMatchObject({ status: 400 });

    await expect(
      d1MarkBookingPaidFromVerifiedPayment(db, 'BK_PAY_1', {
        paymentId: 'CAP_BAD_REF',
        paymentMethod: 'paypal',
        customId: 'OTHER_BOOKING',
        verifiedAmount: 500000,
        verifiedCurrency: 'IDR',
      })
    ).rejects.toMatchObject({ status: 400, code: 'payment-mismatch' });

    await expect(
      d1MarkBookingPaidFromVerifiedPayment(db, 'BK_PAY_1', {
        paymentId: 'CAP_SHORT',
        paymentMethod: 'paypal',
        customId: 'BK_PAY_1',
        verifiedAmount: 100000,
        verifiedCurrency: 'IDR',
      })
    ).rejects.toMatchObject({ status: 400, code: 'amount-mismatch' });

    const paid = await d1MarkBookingPaidFromVerifiedPayment(db, 'BK_PAY_1', {
      paymentId: 'CAP_OK_1',
      paymentMethod: 'paypal',
      customId: 'BK_PAY_1',
      verifiedAmount: 500000,
      verifiedCurrency: 'IDR',
    });
    expect(paid?.paymentStatus).toBe('paid');

    // Replay against the same booking must fail (409)
    await expect(
      d1MarkBookingPaidFromVerifiedPayment(db, 'BK_PAY_1', {
        paymentId: 'CAP_OK_2',
        paymentMethod: 'paypal',
        customId: 'BK_PAY_1',
        verifiedAmount: 500000,
        verifiedCurrency: 'IDR',
      })
    ).rejects.toMatchObject({ status: 409 });

    // Replaying the same paymentId against a second booking must fail (409)
    await expect(
      d1MarkBookingPaidFromVerifiedPayment(db, 'BK_PAY_2', {
        paymentId: 'CAP_OK_1',
        paymentMethod: 'paypal',
        customId: 'BK_PAY_2',
        verifiedAmount: 500000,
        verifiedCurrency: 'IDR',
      })
    ).rejects.toMatchObject({ status: 409 });
  });

  it('rejects non-counter topup and detects concurrent updated_at conflicts in d1PosAtomicCommit', async () => {
    await rawUpsertDocument(db, 'rfid_wristbands', 'BAND_03', {
      id: 'BAND_03',
      code: 'BAND_03',
      pointsBalance: 40,
    });

    await expect(
      d1PosAtomicCommit(db, BOAT_STAFF_ACTOR, {
        mode: 'topup',
        bandDocId: 'BAND_03',
        pointsDelta: 10,
      })
    ).rejects.toMatchObject({ status: 403 });

    const originalPrepare = db.prepare.bind(db);
    let raced = false;
    const racyDb: D1LikeDatabase = {
      ...db,
      prepare(query: string) {
        const stmt = originalPrepare(query);
        if (query.startsWith('UPDATE documents SET data = ?, updated_at = ?') && !raced) {
          raced = true;
          const origRun = stmt.run.bind(stmt);
          stmt.run = async () => {
            await originalPrepare(
              `UPDATE documents SET updated_at = '2099-01-01T00:00:00.000Z'
               WHERE collection = 'rfid_wristbands' AND doc_id = 'BAND_03'`
            ).run();
            return origRun();
          };
        }
        return stmt;
      },
    };

    await expect(
      d1PosAtomicCommit(racyDb, BOAT_STAFF_ACTOR, {
        mode: 'checkout',
        bandDocId: 'BAND_03',
        pointsDelta: -5,
      })
    ).rejects.toMatchObject({ status: 409 });
  });

  it('revokes sessions for suspended users and blocks managers from provisioning boss accounts', async () => {
    const signup = await d1AuthSignUp(db, {
      email: 'mgr@casplabali.com',
      password: 'ManagerPassword123!',
      displayName: 'Manager',
    });
    await rawUpsertDocument(db, 'users', signup.user.uid, {
      uid: signup.user.uid,
      email: 'mgr@casplabali.com',
      role: 'manager',
      status: 'active',
    });

    await expect(
      d1AuthAdminProvisionUser(
        db,
        signup.token,
        {
          email: 'evilboss@casplabali.com',
          password: 'BossPassword123!',
          displayName: 'Evil Boss',
          role: 'boss',
        },
        'baliadventours@gmail.com'
      )
    ).rejects.toMatchObject({ status: 403 });

    // Suspend the user and verify session + sign-in are rejected
    await rawUpsertDocument(db, 'users', signup.user.uid, {
      uid: signup.user.uid,
      email: 'mgr@casplabali.com',
      role: 'manager',
      status: 'suspended',
    });
    const actor = await resolveActorFromToken(db, signup.token, 'baliadventours@gmail.com');
    expect(actor.authenticated).toBe(false);

    await expect(
      d1AuthSignIn(
        db,
        { email: 'mgr@casplabali.com', password: 'ManagerPassword123!' },
        'baliadventours@gmail.com'
      )
    ).rejects.toMatchObject({ status: 403 });
  });

  it('never auto-promotes unverified owner-email signups to boss', async () => {
    const signup = await d1AuthSignUp(
      db,
      {
        email: 'baliadventours@gmail.com',
        password: 'StrongPassword123!',
        displayName: 'Unverified Claimant',
      },
      'baliadventours@gmail.com'
    );
    expect(signup.user.role).toBe('customer');

    const actor = await resolveActorFromToken(db, signup.token, 'baliadventours@gmail.com');
    expect(actor.isBoss).toBe(false);
    expect(actor.isManagerOrBoss).toBe(false);
    expect(actor.role).toBe('customer');
  });

  it('enforces explicit public settings allowlist and allows analytics doc for guests', async () => {
    await rawUpsertDocument(db, 'settings', 'siteConfig', {
      siteName: 'Caspla Bali',
      unexpectedInternalField: 'should-not-leak',
      openwaApiKey: 'secret-openwa',
    });
    const siteCfg = await d1GetDocument(db, PUBLIC_ACTOR, 'settings', 'siteConfig');
    expect(siteCfg?.siteName).toBe('Caspla Bali');
    expect(siteCfg?.unexpectedInternalField).toBeUndefined();
    expect(siteCfg?.openwaApiKey).toBeUndefined();

    await rawUpsertDocument(db, 'settings', 'analytics', {
      measurementId: 'G-TEST123456',
      internalSecret: 'hidden',
    });
    const ga = await d1GetDocument(db, PUBLIC_ACTOR, 'settings', 'analytics');
    expect(ga?.measurementId).toBe('G-TEST123456');
    expect(ga?.internalSecret).toBeUndefined();
  });

  it('blocks low-privilege staff from accounting/payout reads, other users, and rfid_logs deletion', async () => {
    await rawUpsertDocument(db, 'accounting_journals', 'jrn_1', { memo: 'Secret ledger' });
    await rawUpsertDocument(db, 'payouts', 'pay_1', { amount: 500000 });
    await rawUpsertDocument(db, 'users', 'usr_other', { uid: 'usr_other', email: 'other@example.com' });
    await rawUpsertDocument(db, 'rfid_logs', 'log_1', { uid: 'BAND_X', result: 'APPROVED' });

    await expect(d1ListCollection(db, BOAT_STAFF_ACTOR, { collection: 'accounting_journals' })).rejects.toMatchObject({ status: 403 });
    await expect(d1GetDocument(db, BOAT_STAFF_ACTOR, 'payouts', 'pay_1')).rejects.toMatchObject({ status: 403 });
    await expect(d1GetDocument(db, BOAT_STAFF_ACTOR, 'users', 'usr_other')).rejects.toMatchObject({ status: 403 });
    await expect(d1DeleteDocument(db, BOSS_ACTOR, 'rfid_logs', 'log_1')).rejects.toMatchObject({ status: 403 });
  });

  it('keeps JSON updatedAt and SQL updated_at in sync across sequential POS + deduct taps (R-6) and blocks non-manager entitlement edits', async () => {
    await rawUpsertDocument(db, 'rfid_wristbands', 'BAND_SEQ', {
      id: 'BAND_SEQ',
      code: 'BAND_SEQ',
      pointsBalance: 100,
      coins: 100,
      balance: 100,
      entitlements: [{ id: 'e1', name: 'Boat Ride', active: true }],
    });

    const posRes = await d1PosAtomicCommit(db, BOAT_STAFF_ACTOR, {
      mode: 'checkout',
      bandDocId: 'BAND_SEQ',
      pointsDelta: -20,
      bandPatch: {
        entitlements: [{ id: 'e_fake', name: 'Free VIP Yacht', active: true }],
      },
    });
    expect(posRes.pointsBalanceAfter).toBe(80);

    const storedAfterPos = await rawGetDocument(db, 'rfid_wristbands', 'BAND_SEQ');
    expect(storedAfterPos?.entitlements?.[0]?.id).toBe('e1');

    const deductRes = await d1DeductWristbandCoins(db, BOAT_STAFF_ACTOR, {
      bandDocId: 'BAND_SEQ',
      amount: 10,
      idempotencyKey: 'seq_deduct_1',
    });
    expect(deductRes.success).toBe(true);
    expect(deductRes.balanceAfter).toBe(70);
  });

  it('enforces server-side inventory reservation (R-1) and coupon minBookingValue / maxDiscount (R-8)', async () => {
    await rawUpsertDocument(db, 'tours', 'tour_cap', {
      title: 'Limited Boat',
      regularPrice: 200000,
      maxCapacity: 3,
      packages: [{ name: 'Seat', pricingTiers: [{ minParticipants: 1, maxParticipants: 10, price: 200000 }] }],
    });
    await rawUpsertDocument(db, 'coupons', 'cpn_cap', {
      code: 'BIGDISC',
      active: true,
      discountType: 'percentage',
      discountValue: 50,
      minBookingValue: 500000,
      maxDiscount: 50000,
    });

    // Under minBookingValue -> no discount applied
    const first = await d1CreatePublicBooking(db, PUBLIC_ACTOR, {
      tourId: 'tour_cap',
      packageName: 'Seat',
      date: '2027-03-01',
      adults: 2,
      couponCode: 'BIGDISC',
      customerData: { fullName: 'A', email: 'a@example.com' },
    });
    expect(first.booking.discountAmount).toBe(0);
    expect(first.totalAmount).toBe(400000);

    // Over remaining capacity (only 1 slot left) -> 409 Conflict
    await expect(
      d1CreatePublicBooking(db, PUBLIC_ACTOR, {
        tourId: 'tour_cap',
        packageName: 'Seat',
        date: '2027-03-01',
        adults: 2,
        customerData: { fullName: 'B', email: 'b@example.com' },
      })
    ).rejects.toMatchObject({ status: 409 });

    // Eligible booking with capped discount (maxDiscount = 50,000)
    await rawUpsertDocument(db, 'tours', 'tour_big', {
      title: 'VIP Charter',
      regularPrice: 1000000,
      packages: [{ name: 'Charter', pricingTiers: [{ minParticipants: 1, maxParticipants: 10, price: 1000000 }] }],
    });
    const capped = await d1CreatePublicBooking(db, PUBLIC_ACTOR, {
      tourId: 'tour_big',
      packageName: 'Charter',
      date: '2027-03-02',
      adults: 1,
      couponCode: 'BIGDISC',
      customerData: { fullName: 'C', email: 'c@example.com' },
    });
    expect(capped.booking.discountAmount).toBe(50000);
    expect(capped.totalAmount).toBe(950000);
  });

  it('rejects missing customId and non-IDR currency in d1MarkBookingPaidFromVerifiedPayment', async () => {
    await rawUpsertDocument(db, 'bookings', 'BK_STRICT_1', {
      id: 'BK_STRICT_1',
      totalAmount: 500000,
      paymentStatus: 'pending',
      status: 'pending',
    });

    await expect(
      d1MarkBookingPaidFromVerifiedPayment(db, 'BK_STRICT_1', {
        paymentId: 'CAP_NO_CUSTOM',
        paymentMethod: 'bank_transfer',
        verifiedAmount: 500000,
        verifiedCurrency: 'IDR',
      })
    ).rejects.toMatchObject({ status: 400, code: 'payment-mismatch' });

    await expect(
      d1MarkBookingPaidFromVerifiedPayment(db, 'BK_STRICT_1', {
        paymentId: 'CAP_USD',
        paymentMethod: 'bank_transfer',
        customId: 'BK_STRICT_1',
        verifiedAmount: 1,
        verifiedCurrency: 'USD',
      })
    ).rejects.toMatchObject({ status: 400, code: 'unsupported-currency' });
  });

  it('syncs separate adult/child tier pricing, meet transport, and non-stacking agent discount with Checkout', async () => {
    await rawUpsertDocument(db, 'tours', 'tour_tiers', {
      title: 'Island Hop',
      regularPrice: 999000,
      packages: [
        {
          name: 'Family Pack',
          tiers: [
            { minParticipants: 1, maxParticipants: 1, adultPrice: 500000, childPrice: 300000 },
            { minParticipants: 2, maxParticipants: 5, adultPrice: 400000, childPrice: 250000 },
          ],
        },
      ],
    });
    await rawUpsertDocument(db, 'globalTransports', 'tr_meet', {
      name: 'Meet at Harbor',
      type: 'meet',
      price: 200000,
    });
    await rawUpsertDocument(db, 'coupons', 'cpn_stack', {
      code: 'STACK20',
      isActive: true,
      discountType: 'percentage',
      discountValue: 20,
    });
    await rawUpsertDocument(db, 'agents', 'agent_sync_1', {
      id: 'agent_sync_1',
      email: 'partner@sync.test',
      discountRate: 15,
    });

    const agentActor: D1ActorContext = {
      authenticated: true,
      uid: 'agent_sync_1',
      email: 'partner@sync.test',
      displayName: 'Sync Partner',
      role: 'agent',
      isStaff: false,
      isManagerOrBoss: false,
      isBoss: false,
    };

    // 2 adults -> adult tier 2-5 = 400k each (800k)
    // 1 child  -> child tier 1-1 = 300k each (300k)
    // packageTotal = 1,100,000; meet transport = 0
    // Agent 15% applies to packageTotal = 165,000; coupon STACK20 must NOT stack
    const res = await d1CreatePublicBooking(db, agentActor, {
      tourId: 'tour_tiers',
      packageName: 'Family Pack',
      date: '2027-04-10',
      adults: 2,
      children: 1,
      selectedTransportId: 'tr_meet',
      couponCode: 'STACK20',
      customerData: { fullName: 'Family Guest', email: 'family@example.com' },
    });

    expect(res.booking.pricingBreakdown.adultRate).toBe(400000);
    expect(res.booking.pricingBreakdown.childRate).toBe(300000);
    expect(res.booking.pricingBreakdown.packageTotal).toBe(1100000);
    expect(res.booking.transportTotal).toBe(0);
    expect(res.booking.agentDiscount).toBe(165000);
    expect(res.booking.discountAmount).toBe(0);
    expect(res.totalAmount).toBe(935000);
  });

  it('enforces Bali WITA Today/Tomorrow wristband write lock on the server', async () => {
    const todayYmd = getBaliTodayYmd();
    const [y, m, d] = todayYmd.split('-').map(Number);
    const tomorrowYmd = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
    const dayAfterTomorrowYmd = new Date(Date.UTC(y, m - 1, d + 2)).toISOString().slice(0, 10);

    await rawUpsertDocument(db, 'bookings', 'BK_BAND_TODAY', { id: 'BK_BAND_TODAY', date: todayYmd });
    await rawUpsertDocument(db, 'bookings', 'BK_BAND_TMR', { id: 'BK_BAND_TMR', date: tomorrowYmd });
    await rawUpsertDocument(db, 'bookings', 'BK_BAND_FUTURE', { id: 'BK_BAND_FUTURE', date: dayAfterTomorrowYmd });

    // Today & Tomorrow writes allowed
    await expect(
      d1UpsertDocument(db, BOAT_STAFF_ACTOR, {
        collection: 'rfid_wristbands',
        docId: 'WB_TODAY_1',
        data: { bookingId: 'BK_BAND_TODAY', status: 'issued', uid: '04AA11' },
      })
    ).resolves.toBeTruthy();

    await expect(
      d1UpsertDocument(db, BOAT_STAFF_ACTOR, {
        collection: 'rfid_wristbands',
        docId: 'WB_TMR_1',
        data: { bookingId: 'BK_BAND_TMR', status: 'issued', uid: '04AA22' },
      })
    ).resolves.toBeTruthy();

    // Day after tomorrow rejected server-side
    await expect(
      d1UpsertDocument(db, BOAT_STAFF_ACTOR, {
        collection: 'rfid_wristbands',
        docId: 'WB_FUTURE_1',
        data: { bookingId: 'BK_BAND_FUTURE', status: 'issued', uid: '04AA33' },
      })
    ).rejects.toMatchObject({ status: 400, code: 'band-date-locked' });

    // Non-write lifecycle record (unassigned stock) still allowed
    await expect(
      d1UpsertDocument(db, BOAT_STAFF_ACTOR, {
        collection: 'rfid_wristbands',
        docId: 'WB_STOCK_1',
        data: { bookingId: 'BK_BAND_FUTURE', status: 'ready_unassigned', uid: '04AA44' },
      })
    ).resolves.toBeTruthy();
  });
});
