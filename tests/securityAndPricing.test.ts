import { describe, it, expect, beforeEach } from 'vitest';
import { createRequire } from 'node:module';
import {
  escapeHtml,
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
} from '../src/lib/pricingEngine';
import {
  d1AuthSignUp,
  d1GetDocument,
  d1UpsertDocument,
  d1CreatePublicBooking,
  d1PosAtomicCommit,
  d1DeductWristbandCoins,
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
    expect(clean).toContain('<p>Hello <strong>Bali</strong></p>');
    expect(clean).toContain('href="https://casplabali.com"');
    expect(clean).not.toMatch(/<script/i);
    expect(clean).not.toMatch(/<iframe/i);
    expect(clean).not.toMatch(/<svg/i);
    expect(clean).not.toMatch(/onerror\s*=/i);
    expect(clean).not.toMatch(/onload\s*=/i);
    expect(clean).not.toMatch(/javascript:/i);
    expect(clean).not.toMatch(/data:text\/html/i);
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

  it('locks public booking creates to pending/unpaid and strips privilege fields', async () => {
    await d1UpsertDocument(db, PUBLIC_ACTOR, {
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
    });

    const stored = await rawGetDocument(db, 'bookings', 'BKTEST01');
    expect(stored?.status).toBe('pending');
    expect(stored?.paymentStatus).toBe('pending');
    expect(stored?.paidAmount).toBe(0);
    expect(stored?.payoutStatus).toBe('pending');
    expect(stored?.paymentVerifiedAt).toBeUndefined();
    expect(stored?.role).toBeUndefined();
    expect(stored?.isAdmin).toBeUndefined();
  });

  it('recalculates booking total strictly from D1 pricing, transport, add-ons, and coupons', async () => {
    await rawUpsertDocument(db, 'tours', 'tour_fastboat', {
      title: 'Fast Boat Nusa Penida',
      regularPrice: 300000,
      packages: [
        {
          name: 'Standard Return',
          pricingTiers: [{ minParticipants: 1, maxParticipants: 10, price: 250000 }],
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

    // 2 * 250,000 + 150,000 + 2 * 50,000 = 750,000; 10% off = 75,000 => 675,000
    expect(created.totalAmount).toBe(675000);
    expect(created.netAmount).toBe(675000);
    expect(created.booking.discountAmount).toBe(75000);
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
      d1PosAtomicCommit(db, BOAT_STAFF_ACTOR, {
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
});
