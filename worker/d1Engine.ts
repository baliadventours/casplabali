import {
  ACCOUNTING_OR_ABOVE_READ_COLLECTIONS,
  ACCOUNTING_OR_ABOVE_ROLES,
  ACCOUNTING_STRICT_WRITE_COLLECTIONS,
  APP_COLLECTIONS,
  APP_COLLECTION_SET,
  BAND_INVENTORY_OR_ABOVE_ROLES,
  BOSS_EMAILS,
  BOSS_ONLY_READ_COLLECTIONS,
  BOSS_ROLES,
  COUNTER_OR_FIELD_ROLES,
  MANAGER_OR_BOSS_DELETE_COLLECTIONS,
  MANAGER_OR_BOSS_ROLES,
  PUBLIC_CREATE_COLLECTIONS,
  PUBLIC_READ_COLLECTIONS,
  PUBLIC_SETTINGS_ALLOWED_FIELDS,
  PUBLIC_SETTINGS_DOC_ALLOWLIST,
  RESERVATION_OR_ABOVE_ROLES,
  SENSITIVE_SETTINGS_COLLECTIONS,
  SENSITIVE_SETTINGS_KEYS,
  STAFF_ROLES,
  TICKETING_OR_ABOVE_ROLES,
} from './collections';

function stripSensitiveKeys(value: unknown): any {
  if (Array.isArray(value)) {
    return value.map((item) => stripSensitiveKeys(item));
  }
  if (!value || typeof value !== 'object') {
    return value;
  }
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(value as Record<string, any>)) {
    if (SENSITIVE_SETTINGS_KEYS.has(k)) continue;
    out[k] = stripSensitiveKeys(v);
  }
  return out;
}

function redactForActor(
  collection: string,
  doc: Record<string, any>,
  actor: D1ActorContext
): Record<string, any> {
  if (collection === 'settings' && !actor.isManagerOrBoss) {
    const docId = String(doc.id || '');
    const allowed = PUBLIC_SETTINGS_ALLOWED_FIELDS[docId];
    if (!allowed) {
      return { id: docId };
    }
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(doc)) {
      if (allowed.has(k) && !SENSITIVE_SETTINGS_KEYS.has(k)) {
        out[k] = stripSensitiveKeys(v);
      }
    }
    return out;
  }
  if (SENSITIVE_SETTINGS_COLLECTIONS.has(collection) && !actor.isManagerOrBoss) {
    return stripSensitiveKeys(doc);
  }
  if (collection === 'users') {
    const clean = { ...doc };
    delete clean.password_hash;
    delete clean.password_salt;
    return clean;
  }
  return doc;
}

function maskGuestName(rawName: string): string {
  const parts = String(rawName || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'Guest';
  if (parts.length === 1) {
    return parts[0].length <= 2 ? parts[0] : `${parts[0].slice(0, 2)}${'*'.repeat(Math.min(4, parts[0].length - 2))}`;
  }
  return `${parts[0]} ${parts[parts.length - 1].charAt(0).toUpperCase()}.`;
}

export interface D1LikePreparedStatement {
  bind(...values: unknown[]): D1LikePreparedStatement;
  first<T = Record<string, any>>(): Promise<T | null>;
  all<T = Record<string, any>>(): Promise<{ results: T[] }>;
  run(): Promise<any>;
}

export interface D1LikeDatabase {
  prepare(query: string): D1LikePreparedStatement;
  batch?<T = unknown>(statements: D1LikePreparedStatement[]): Promise<T[]>;
}

export interface D1ActorContext {
  authenticated: boolean;
  uid: string | null;
  email: string | null;
  displayName?: string;
  photoURL?: string;
  role: string;
  isBoss: boolean;
  isManagerOrBoss: boolean;
  isStaff: boolean;
}

export class D1AppError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'D1AppError';
    this.status = status;
    this.code = code;
  }
}

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const RESET_TTL_MS = 60 * 60 * 1000; // 1 hour

const initializedDbs = new WeakSet<object>();

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS documents (
    collection TEXT NOT NULL,
    doc_id TEXT NOT NULL,
    status TEXT,
    email TEXT,
    uid TEXT,
    user_id TEXT,
    booking_id TEXT,
    tour_id TEXT,
    date TEXT,
    code TEXT,
    chat_id TEXT,
    slug TEXT,
    category TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    data TEXT NOT NULL,
    PRIMARY KEY (collection, doc_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_docs_col_status ON documents (collection, status)`,
  `CREATE INDEX IF NOT EXISTS idx_docs_col_user_id ON documents (collection, user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_docs_col_email ON documents (collection, email)`,
  `CREATE INDEX IF NOT EXISTS idx_docs_col_booking_id ON documents (collection, booking_id)`,
  `CREATE INDEX IF NOT EXISTS idx_docs_col_date ON documents (collection, date)`,
  `CREATE INDEX IF NOT EXISTS idx_docs_col_code ON documents (collection, code)`,
  `CREATE INDEX IF NOT EXISTS idx_docs_col_chat_id ON documents (collection, chat_id)`,
  `CREATE INDEX IF NOT EXISTS idx_docs_col_slug ON documents (collection, slug)`,
  `CREATE INDEX IF NOT EXISTS idx_docs_col_updated_at ON documents (collection, updated_at)`,
  `CREATE TABLE IF NOT EXISTS auth_accounts (
    uid TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    photo_url TEXT,
    password_hash TEXT,
    password_salt TEXT,
    provider TEXT NOT NULL DEFAULT 'password',
    role TEXT NOT NULL DEFAULT 'customer',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_auth_accounts_email ON auth_accounts (email)`,
  `CREATE TABLE IF NOT EXISTS auth_sessions (
    token_hash TEXT PRIMARY KEY,
    uid TEXT NOT NULL,
    email TEXT NOT NULL,
    display_name TEXT NOT NULL,
    photo_url TEXT,
    role TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_auth_sessions_uid ON auth_sessions (uid)`,
  `CREATE INDEX IF NOT EXISTS idx_auth_sessions_expires ON auth_sessions (expires_at)`,
  `CREATE TABLE IF NOT EXISTS auth_reset_tokens (
    token_hash TEXT PRIMARY KEY,
    uid TEXT NOT NULL,
    email TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    used_at TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_auth_reset_email ON auth_reset_tokens (email)`,
  `CREATE TABLE IF NOT EXISTS uploads (
    doc_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    mimetype TEXT NOT NULL,
    size INTEGER NOT NULL,
    r2_key TEXT,
    blob_data BLOB,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS consumed_payments (
    payment_id TEXT PRIMARY KEY,
    booking_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    amount REAL NOT NULL,
    currency TEXT NOT NULL,
    consumed_at TEXT NOT NULL
  )`,
];

export async function ensureD1Schema(db: D1LikeDatabase): Promise<void> {
  if (initializedDbs.has(db as object)) return;
  for (const sql of SCHEMA_STATEMENTS) {
    await db.prepare(sql).run();
  }
  initializedDbs.add(db as object);
}

// =============================================================================
// Crypto Helpers (Web Crypto — works in Cloudflare Workers & Node 22+)
// =============================================================================

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  const out = new Uint8Array(Math.floor(clean.length / 2));
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function randomHex(byteLength = 24): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

function timingSafeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) {
    mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return mismatch === 0;
}

export async function sha256Hex(value: string): Promise<string> {
  const encoded = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  return bytesToHex(new Uint8Array(digest));
}

async function hashPassword(password: string, saltHex: string): Promise<string> {
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );
  const saltBytes = hexToBytes(saltHex);
  const derived = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: saltBytes.buffer as ArrayBuffer,
      iterations: 100_000,
      hash: 'SHA-256',
    },
    keyMaterial,
    256
  );
  return bytesToHex(new Uint8Array(derived));
}

// =============================================================================
// Helpers & Field Extraction
// =============================================================================

function isBossEmail(email: string, adminEmail?: string): boolean {
  const clean = email.trim().toLowerCase();
  const extra = (adminEmail || '').trim().toLowerCase();
  return BOSS_EMAILS.includes(clean) || (Boolean(extra) && clean === extra);
}

function assertValidCollection(collection: string): void {
  if (!APP_COLLECTION_SET.has(collection)) {
    throw new D1AppError(400, 'invalid-collection', `Invalid or unsupported collection: ${collection}`);
  }
}

function parseDocRow(row: any): Record<string, any> | null {
  if (!row) return null;
  try {
    const parsed = typeof row.data === 'string' ? JSON.parse(row.data) : row.data || {};
    return {
      ...parsed,
      id: row.doc_id || parsed.id,
    };
  } catch {
    return { id: row.doc_id };
  }
}

function extractIndexedColumns(docId: string, payload: Record<string, any>) {
  const now = new Date().toISOString();
  const str = (val: unknown): string | null =>
    typeof val === 'string' && val.trim().length > 0 ? val.trim() : null;

  const dataWithId = { ...payload, id: payload.id || docId };
  return {
    doc_id: docId,
    status: str(payload.status),
    email:
      str(payload.email)?.toLowerCase() ||
      str(payload.customerData?.email)?.toLowerCase() ||
      str(payload.customerEmail)?.toLowerCase() ||
      null,
    uid: str(payload.uid),
    user_id: str(payload.userId),
    booking_id: str(payload.bookingId),
    tour_id: str(payload.tourId),
    date: str(payload.date) || str(payload.entryDate),
    code: str(payload.code) || str(payload.rfidCode) || str(payload.couponCode),
    chat_id: str(payload.chatId),
    slug: str(payload.slug),
    category: str(payload.category),
    created_at: str(payload.createdAt) || now,
    updated_at: str(payload.updatedAt) || now,
    data: JSON.stringify(dataWithId),
  };
}

function hasLockedBookingAgent(data: Record<string, any> | null | undefined): boolean {
  if (!data) return false;
  if (data.agentReferralLocked === true) return true;
  if (typeof data.agentId === 'string' && data.agentId.trim().length > 0) return true;
  if (
    typeof data.agentName === 'string' &&
    data.agentName.trim().length > 0 &&
    !/^OTA\s*-/i.test(data.agentName)
  ) {
    return true;
  }
  return false;
}

function preserveLockedAgentReferral(
  existingData: Record<string, any> | null | undefined,
  incomingData: Record<string, any>
): Record<string, any> {
  if (!existingData || !hasLockedBookingAgent(existingData)) {
    return incomingData;
  }
  const merged = { ...incomingData };
  if (existingData.agentId) merged.agentId = existingData.agentId;
  if (existingData.agentName && !/^OTA\s*-/i.test(existingData.agentName)) {
    merged.agentName = existingData.agentName;
  }
  if (existingData.agentReferralLocked === true) {
    merged.agentReferralLocked = true;
  }
  if (existingData.isWalkIn !== true && merged.isWalkIn === true) {
    merged.isWalkIn = existingData.isWalkIn ?? false;
  }
  return merged;
}

// =============================================================================
// Auth & Session Primitives
// =============================================================================

async function resolveUserDocRole(
  db: D1LikeDatabase,
  uid: string,
  email: string,
  fallbackRole = 'customer',
  _adminEmail?: string
): Promise<string> {
  let userRow: any = await db
    .prepare('SELECT data FROM documents WHERE collection = ? AND doc_id = ? LIMIT 1')
    .bind('users', uid)
    .first();

  if (!userRow && email) {
    userRow = await db
      .prepare('SELECT data FROM documents WHERE collection = ? AND email = ? LIMIT 1')
      .bind('users', email)
      .first();
  }

  const parsed = parseDocRow(userRow);
  const resolved = String(parsed?.role || fallbackRole || 'customer')
    .trim()
    .toLowerCase();
  if (resolved === 'admin' || resolved === 'superadmin') return 'boss';
  return resolved || 'customer';
}

async function ensureUsersProfileDoc(
  db: D1LikeDatabase,
  params: {
    uid: string;
    email: string;
    displayName: string;
    photoURL?: string;
    role: string;
    adminEmail?: string;
  }
): Promise<string> {
  const now = new Date().toISOString();
  const existingRow: any = await db
    .prepare('SELECT doc_id, data FROM documents WHERE collection = ? AND doc_id = ? LIMIT 1')
    .bind('users', params.uid)
    .first();

  let preAssignedRow: any = null;
  if (!existingRow && params.email) {
    preAssignedRow = await db
      .prepare('SELECT doc_id, data FROM documents WHERE collection = ? AND email = ? LIMIT 1')
      .bind('users', params.email)
      .first();
  }

  const existingData = parseDocRow(existingRow);
  const preAssignedData = parseDocRow(preAssignedRow);

  // Never auto-promote based on email alone; respect persisted DB role or explicit caller role.
  const resolvedRole = String(
    existingData?.role || preAssignedData?.role || params.role || 'customer'
  ).toLowerCase();

  const mergedData: Record<string, any> = {
    ...(preAssignedData || {}),
    ...(existingData || {}),
    id: params.uid,
    uid: params.uid,
    email: params.email,
    displayName:
      existingData?.displayName ||
      preAssignedData?.displayName ||
      params.displayName ||
      params.email.split('@')[0],
    ...(params.photoURL ? { photoURL: params.photoURL } : {}),
    role: resolvedRole,
    status: existingData?.status || preAssignedData?.status || 'active',
    updatedAt: now,
    createdAt: existingData?.createdAt || preAssignedData?.createdAt || now,
  };

  await rawUpsertDocument(db, 'users', params.uid, mergedData, false);

  if (preAssignedRow && preAssignedRow.doc_id && preAssignedRow.doc_id !== params.uid) {
    await db
      .prepare('DELETE FROM documents WHERE collection = ? AND doc_id = ?')
      .bind('users', preAssignedRow.doc_id)
      .run();
  }

  return resolvedRole;
}

async function issueSession(
  db: D1LikeDatabase,
  user: {
    uid: string;
    email: string;
    displayName: string;
    photoURL?: string;
    role: string;
  }
) {
  const token = `caspla_sess_${randomHex(32)}`;
  const tokenHash = await sha256Hex(token);
  const nowIso = new Date().toISOString();
  const expiresAt = Date.now() + SESSION_TTL_MS;

  await db
    .prepare(
      `INSERT INTO auth_sessions (token_hash, uid, email, display_name, photo_url, role, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      tokenHash,
      user.uid,
      user.email,
      user.displayName,
      user.photoURL || null,
      user.role,
      expiresAt,
      nowIso
    )
    .run();

  return { token, user };
}

export async function resolveActorFromToken(
  db: D1LikeDatabase,
  token?: string | null,
  adminEmail?: string
): Promise<D1ActorContext> {
  await ensureD1Schema(db);
  const clean = (token || '').trim();
  if (!clean || clean === 'undefined' || clean === 'null') {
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

  const tokenHash = await sha256Hex(clean);
  const session: any = await db
    .prepare(
      `SELECT uid, email, display_name, photo_url, role, expires_at
       FROM auth_sessions WHERE token_hash = ? LIMIT 1`
    )
    .bind(tokenHash)
    .first();

  if (!session || Number(session.expires_at) <= Date.now()) {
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

  const email = String(session.email || '').trim().toLowerCase();
  const uid = String(session.uid || '');

  // Check if user profile is suspended/inactive
  const userDocRow = await rawGetDocument(db, 'users', uid);
  if (userDocRow && String(userDocRow.status || 'active').toLowerCase() !== 'active') {
    await db.prepare('DELETE FROM auth_sessions WHERE uid = ?').bind(uid).run();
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

  const role = await resolveUserDocRole(
    db,
    uid,
    email,
    String(session.role || 'customer'),
    adminEmail
  );
  const isBoss = BOSS_ROLES.has(role);
  const isManagerOrBoss = isBoss || MANAGER_OR_BOSS_ROLES.has(role);
  const isStaff = isManagerOrBoss || STAFF_ROLES.has(role);

  return {
    authenticated: true,
    uid,
    email,
    displayName: String(session.display_name || ''),
    photoURL: typeof session.photo_url === 'string' && session.photo_url ? session.photo_url : undefined,
    role,
    isBoss,
    isManagerOrBoss,
    isStaff,
  };
}

// =============================================================================
// Auth Operations
// =============================================================================

export async function d1AuthSignUp(
  db: D1LikeDatabase,
  args: { email: string; password: string; displayName?: string },
  adminEmail?: string
) {
  await ensureD1Schema(db);
  const email = String(args.email || '').trim().toLowerCase();
  if (!email || !email.includes('@')) {
    throw new D1AppError(400, 'auth/invalid-email', 'Please enter a valid email address.');
  }
  if (!args.password || args.password.length < 10) {
    throw new D1AppError(400, 'auth/weak-password', 'Password must be at least 10 characters.');
  }

  const existingAccount: any = await db
    .prepare('SELECT uid FROM auth_accounts WHERE email = ? LIMIT 1')
    .bind(email)
    .first();

  if (existingAccount) {
    throw new D1AppError(
      409,
      'auth/email-already-in-use',
      'An account with this email already exists. Please sign in or reset your password.'
    );
  }

  const existingUserRow: any = await db
    .prepare('SELECT doc_id, data FROM documents WHERE collection = ? AND email = ? LIMIT 1')
    .bind('users', email)
    .first();

  if (existingUserRow) {
    throw new D1AppError(
      409,
      'auth/email-already-in-use',
      'An account with this email already exists. Please use password reset or contact an administrator.'
    );
  }

  if (String(args.password || '').length > 128) {
    throw new D1AppError(400, 'auth/weak-password', 'Password must not exceed 128 characters.');
  }
  const uid = `usr_${randomHex(12)}`;
  const salt = randomHex(16);
  const passwordHash = await hashPassword(args.password, salt);
  const now = new Date().toISOString();
  const cleanName = args.displayName?.trim() || email.split('@')[0];

  // Never auto-promote unverified password sign-ups to boss
  const initialRole = 'customer';

  const finalRole = await ensureUsersProfileDoc(db, {
    uid,
    email,
    displayName: cleanName,
    photoURL: undefined,
    role: initialRole,
    adminEmail,
  });

  await db
    .prepare(
      `INSERT INTO auth_accounts (uid, email, display_name, photo_url, password_hash, password_salt, provider, role, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'password', ?, ?, ?)`
    )
    .bind(uid, email, cleanName, null, passwordHash, salt, finalRole, now, now)
    .run();

  return await issueSession(db, {
    uid,
    email,
    displayName: cleanName,
    photoURL: undefined,
    role: finalRole,
  });
}

export async function d1AuthSignIn(
  db: D1LikeDatabase,
  args: { email: string; password: string },
  adminEmail?: string
) {
  await ensureD1Schema(db);
  const email = String(args.email || '').trim().toLowerCase();
  if (!email || !args.password) {
    throw new D1AppError(400, 'auth/invalid-credential', 'Email and password are required.');
  }

  const account: any = await db
    .prepare('SELECT * FROM auth_accounts WHERE email = ? LIMIT 1')
    .bind(email)
    .first();

  if (!account) {
    const migratedUser = await db
      .prepare('SELECT doc_id FROM documents WHERE collection = ? AND email = ? LIMIT 1')
      .bind('users', email)
      .first();
    if (migratedUser) {
      throw new D1AppError(
        401,
        'auth/password-setup-required',
        'This account does not have a password set yet. Click "Sign up" or "Forgot password?" to set your password.'
      );
    }
    throw new D1AppError(401, 'auth/invalid-credential', 'Invalid email or password.');
  }

  if (!account.password_hash || !account.password_salt) {
    throw new D1AppError(
      401,
      'auth/password-setup-required',
      'This account uses Google Sign-In or needs a password. Use Google Sign-In, "Sign up", or "Forgot password?".'
    );
  }

  const computed = await hashPassword(args.password, account.password_salt);
  if (!timingSafeEqual(computed, account.password_hash)) {
    throw new D1AppError(401, 'auth/invalid-credential', 'Invalid email or password.');
  }

  const userDoc = await rawGetDocument(db, 'users', account.uid);
  if (userDoc && userDoc.status && String(userDoc.status).toLowerCase() !== 'active') {
    throw new D1AppError(403, 'auth/user-disabled', 'This account has been suspended. Please contact an administrator.');
  }

  const finalRole = await ensureUsersProfileDoc(db, {
    uid: account.uid,
    email,
    displayName: account.display_name,
    photoURL: account.photo_url || undefined,
    role: account.role,
    adminEmail,
  });

  if (finalRole !== account.role) {
    await db
      .prepare('UPDATE auth_accounts SET role = ?, updated_at = ? WHERE uid = ?')
      .bind(finalRole, new Date().toISOString(), account.uid)
      .run();
  }

  return await issueSession(db, {
    uid: String(account.uid),
    email,
    displayName: String(account.display_name || email.split('@')[0]),
    photoURL: account.photo_url || undefined,
    role: finalRole,
  });
}

export async function d1AuthSignOut(db: D1LikeDatabase, token?: string | null) {
  await ensureD1Schema(db);
  const clean = (token || '').trim();
  if (!clean) return { signedOut: true };
  const tokenHash = await sha256Hex(clean);
  await db.prepare('DELETE FROM auth_sessions WHERE token_hash = ?').bind(tokenHash).run();
  return { signedOut: true };
}

export async function d1AuthUpdateProfile(
  db: D1LikeDatabase,
  token: string,
  args: {
    displayName?: string;
    photoURL?: string;
    email?: string;
    currentPassword?: string;
    newPassword?: string;
  },
  adminEmail?: string
) {
  await ensureD1Schema(db);
  const actor = await resolveActorFromToken(db, token, adminEmail);
  if (!actor.authenticated || !actor.uid) {
    throw new D1AppError(401, 'auth/unauthorized', 'Unauthorized: Please sign in again.');
  }

  const account: any = await db
    .prepare('SELECT * FROM auth_accounts WHERE uid = ? LIMIT 1')
    .bind(actor.uid)
    .first();

  if (!account) {
    throw new D1AppError(404, 'auth/user-not-found', 'Account not found.');
  }

  const now = new Date().toISOString();
  let nextDisplayName = String(account.display_name || '');
  let nextPhotoURL: string | null = account.photo_url ?? null;
  let nextEmail = String(account.email || '');
  let nextPasswordHash: string | null = account.password_hash ?? null;
  let nextPasswordSalt: string | null = account.password_salt ?? null;
  let passwordChanged = false;

  if (args.displayName !== undefined) {
    nextDisplayName = args.displayName.trim() || nextDisplayName;
  }
  if (args.photoURL !== undefined) {
    nextPhotoURL = args.photoURL.trim();
  }
  if (args.email !== undefined) {
    const cleanEmail = args.email.trim().toLowerCase();
    if (cleanEmail && cleanEmail !== nextEmail) {
      throw new D1AppError(
        403,
        'auth/email-change-requires-verification',
        'Email changes require administrator or out-of-band verification.'
      );
    }
  }
  if (args.newPassword !== undefined) {
    if (args.newPassword.length < 10 || args.newPassword.length > 128) {
      throw new D1AppError(400, 'auth/weak-password', 'New password must be between 10 and 128 characters.');
    }
    if (account.password_hash && account.password_salt) {
      if (!args.currentPassword) {
        throw new D1AppError(400, 'auth/requires-recent-login', 'Current password is required to change your password.');
      }
      const curHash = await hashPassword(args.currentPassword, String(account.password_salt));
      if (!timingSafeEqual(curHash, String(account.password_hash))) {
        throw new D1AppError(403, 'auth/wrong-password', 'Current password is incorrect.');
      }
    }
    nextPasswordSalt = randomHex(16);
    nextPasswordHash = await hashPassword(args.newPassword, nextPasswordSalt);
    passwordChanged = true;
  }

  await db
    .prepare(
      `UPDATE auth_accounts
       SET display_name = ?, photo_url = ?, email = ?, password_hash = ?, password_salt = ?, updated_at = ?
       WHERE uid = ?`
    )
    .bind(nextDisplayName, nextPhotoURL, nextEmail, nextPasswordHash, nextPasswordSalt, now, actor.uid)
    .run();

  if (passwordChanged) {
    const curTokenHash = await sha256Hex(token.trim());
    await db
      .prepare('DELETE FROM auth_sessions WHERE uid = ? AND token_hash != ?')
      .bind(actor.uid, curTokenHash)
      .run();
  }

  const tokenHash = await sha256Hex(token.trim());
  await db
    .prepare(
      `UPDATE auth_sessions SET display_name = ?, photo_url = ?, email = ? WHERE token_hash = ?`
    )
    .bind(nextDisplayName, nextPhotoURL, nextEmail, tokenHash)
    .run();

  const userRow: any = await db
    .prepare('SELECT doc_id, data FROM documents WHERE collection = ? AND doc_id = ? LIMIT 1')
    .bind('users', actor.uid)
    .first();
  if (userRow) {
    const existingData = parseDocRow(userRow) || {};
    await rawUpsertDocument(
      db,
      'users',
      actor.uid,
      {
        ...existingData,
        displayName: nextDisplayName,
        photoURL: nextPhotoURL || '',
        email: nextEmail,
        updatedAt: now,
      },
      false
    );
  }

  return {
    uid: actor.uid,
    email: nextEmail,
    displayName: nextDisplayName,
    photoURL: nextPhotoURL || undefined,
  };
}

export async function d1AuthAdminProvisionUser(
  db: D1LikeDatabase,
  token: string,
  args: { email: string; password: string; displayName: string; role?: string },
  adminEmail?: string
) {
  await ensureD1Schema(db);
  const actor = await resolveActorFromToken(db, token, adminEmail);
  if (!actor.authenticated || !actor.isManagerOrBoss) {
    throw new D1AppError(
      403,
      'auth/permission-denied',
      'Unauthorized: Super Admin or Manager privileges required to provision accounts.'
    );
  }

  const email = String(args.email || '').trim().toLowerCase();
  const displayName = String(args.displayName || '').trim() || email.split('@')[0];
  if (!email || !email.includes('@')) {
    throw new D1AppError(400, 'auth/invalid-email', 'Valid email is required.');
  }
  if (!args.password || args.password.length < 10 || args.password.length > 128) {
    throw new D1AppError(400, 'auth/weak-password', 'Temporary password must be between 10 and 128 characters.');
  }

  const existing: any = await db
    .prepare('SELECT * FROM auth_accounts WHERE email = ? LIMIT 1')
    .bind(email)
    .first();

  if (existing) {
    throw new D1AppError(409, 'auth/email-already-in-use', 'An account with this email already exists.');
  }

  const existingUserRow: any = await db
    .prepare('SELECT doc_id, data FROM documents WHERE collection = ? AND email = ? LIMIT 1')
    .bind('users', email)
    .first();
  const existingUserDoc = existingUserRow ? parseDocRow(existingUserRow) : null;
  const existingUserRole = String(existingUserDoc?.role || '').trim().toLowerCase();

  const uid = existingUserRow?.doc_id || `usr_${randomHex(12)}`;
  const salt = randomHex(16);
  const passwordHash = await hashPassword(args.password, salt);
  const now = new Date().toISOString();

  const requestedRole = String(args.role || 'customer').trim().toLowerCase();
  if (!actor.isBoss) {
    if (
      MANAGER_OR_BOSS_ROLES.has(requestedRole) ||
      MANAGER_OR_BOSS_ROLES.has(existingUserRole) ||
      isBossEmail(email, adminEmail)
    ) {
      throw new D1AppError(
        403,
        'auth/permission-denied',
        'Forbidden: Managers cannot provision or overwrite Manager or Super Admin accounts.'
      );
    }
  }

  const finalRole = await ensureUsersProfileDoc(db, {
    uid,
    email,
    displayName,
    role: requestedRole,
    adminEmail,
  });

  if (existing) {
    await db
      .prepare(
        `UPDATE auth_accounts
         SET uid = ?, display_name = ?, password_hash = ?, password_salt = ?, provider = 'password', role = ?, updated_at = ?
         WHERE email = ?`
      )
      .bind(uid, displayName, passwordHash, salt, finalRole, now, email)
      .run();
  } else {
    await db
      .prepare(
        `INSERT INTO auth_accounts (uid, email, display_name, password_hash, password_salt, provider, role, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'password', ?, ?, ?)`
      )
      .bind(uid, email, displayName, passwordHash, salt, finalRole, now, now)
      .run();
  }

  return { uid, email, displayName, role: finalRole };
}

export async function d1AuthCreateResetToken(
  db: D1LikeDatabase,
  emailInput: string,
  adminEmail?: string
) {
  await ensureD1Schema(db);
  const email = String(emailInput || '').trim().toLowerCase();
  if (!email) return { found: false as const };

  const account: any = await db
    .prepare('SELECT uid, display_name FROM auth_accounts WHERE email = ? LIMIT 1')
    .bind(email)
    .first();
  const userRow: any = await db
    .prepare('SELECT doc_id, data FROM documents WHERE collection = ? AND email = ? LIMIT 1')
    .bind('users', email)
    .first();
  const userDoc = parseDocRow(userRow);

  if (!account && !userRow && !isBossEmail(email, adminEmail)) {
    return { found: false as const };
  }

  const uid = account?.uid || userRow?.doc_id || `usr_${randomHex(12)}`;
  const displayName = account?.display_name || userDoc?.displayName || email.split('@')[0];
  const rawToken = `rst_${randomHex(24)}`;
  const tokenHash = await sha256Hex(rawToken);
  const now = new Date().toISOString();

  await db
    .prepare(
      `INSERT INTO auth_reset_tokens (token_hash, uid, email, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?)`
    )
    .bind(tokenHash, uid, email, Date.now() + RESET_TTL_MS, now)
    .run();

  return {
    found: true as const,
    token: rawToken,
    email,
    displayName,
  };
}

export async function d1AuthConfirmPasswordReset(
  db: D1LikeDatabase,
  args: { token: string; newPassword: string },
  adminEmail?: string
) {
  await ensureD1Schema(db);
  const cleanToken = String(args.token || '').trim();
  if (!cleanToken) {
    throw new D1AppError(400, 'auth/invalid-reset-token', 'Reset token is missing.');
  }
  if (!args.newPassword || args.newPassword.length < 10) {
    throw new D1AppError(400, 'auth/weak-password', 'New password must be at least 10 characters.');
  }

  const tokenHash = await sha256Hex(cleanToken);
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const resetRow: any = await db
    .prepare('SELECT * FROM auth_reset_tokens WHERE token_hash = ? LIMIT 1')
    .bind(tokenHash)
    .first();

  if (!resetRow || resetRow.used_at || Number(resetRow.expires_at) <= nowMs) {
    throw new D1AppError(
      400,
      'auth/invalid-reset-token',
      'Password reset link is invalid or has expired. Please request a new one.'
    );
  }

  // Atomically claim the reset token so concurrent replays cannot reuse it
  const claimRes = await db
    .prepare(
      'UPDATE auth_reset_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?'
    )
    .bind(now, tokenHash, nowMs)
    .run();
  if (Number(claimRes?.meta?.changes ?? claimRes?.changes ?? 1) === 0) {
    throw new D1AppError(
      400,
      'auth/invalid-reset-token',
      'Password reset link has already been used or expired. Please request a new one.'
    );
  }

  const salt = randomHex(16);
  const passwordHash = await hashPassword(args.newPassword, salt);

  const account: any = await db
    .prepare('SELECT * FROM auth_accounts WHERE email = ? LIMIT 1')
    .bind(resetRow.email)
    .first();

  let uid = String(resetRow.uid);
  let displayName = String(resetRow.email).split('@')[0];
  let photoURL: string | undefined;

  if (account) {
    uid = account.uid;
    displayName = account.display_name;
    photoURL = account.photo_url || undefined;
    await db
      .prepare(
        `UPDATE auth_accounts SET password_hash = ?, password_salt = ?, provider = 'password', updated_at = ? WHERE uid = ?`
      )
      .bind(passwordHash, salt, now, uid)
      .run();
  } else {
    await db
      .prepare(
        `INSERT INTO auth_accounts (uid, email, display_name, password_hash, password_salt, provider, role, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'password', ?, ?, ?)`
      )
      .bind(
        uid,
        resetRow.email,
        displayName,
        passwordHash,
        salt,
        'customer',
        now,
        now
      )
      .run();
  }

  // Revoke all previously issued sessions for this account after password reset
  await db.prepare('DELETE FROM auth_sessions WHERE uid = ?').bind(uid).run();

  const finalRole = await ensureUsersProfileDoc(db, {
    uid,
    email: resetRow.email,
    displayName,
    photoURL,
    role: 'customer',
    adminEmail,
  });

  return await issueSession(db, {
    uid,
    email: resetRow.email,
    displayName,
    photoURL,
    role: finalRole,
  });
}

export async function d1AuthSignInWithGoogle(
  db: D1LikeDatabase,
  idToken: string,
  adminEmail?: string,
  expectedAudience?: string
) {
  await ensureD1Schema(db);
  const cleanToken = String(idToken || '').trim();
  if (!cleanToken) {
    throw new D1AppError(400, 'auth/invalid-credential', 'Missing Google credential.');
  }

  if (!expectedAudience) {
    throw new D1AppError(503, 'auth/google-not-configured', 'Google Sign-In is not configured on this server.');
  }

  const res = await fetch(
    `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(cleanToken)}`
  );
  if (!res.ok) {
    throw new D1AppError(401, 'auth/invalid-credential', 'Google sign-in token verification failed.');
  }
  const payload = (await res.json()) as {
    aud?: string;
    iss?: string;
    email?: string;
    email_verified?: string | boolean;
    name?: string;
    picture?: string;
    sub?: string;
  };

  if (payload.iss !== 'https://accounts.google.com' && payload.iss !== 'accounts.google.com') {
    throw new D1AppError(401, 'auth/invalid-issuer', 'Invalid Google token issuer.');
  }

  if (payload.aud !== expectedAudience) {
    throw new D1AppError(401, 'auth/invalid-audience', 'Google token audience does not match this application.');
  }

  const verified = payload.email_verified === true || payload.email_verified === 'true';
  if (!payload.email || !verified || !payload.sub) {
    throw new D1AppError(401, 'auth/invalid-email', 'Google account email is missing or not verified.');
  }

  const email = payload.email.trim().toLowerCase();
  const existing: any = await db
    .prepare('SELECT * FROM auth_accounts WHERE email = ? LIMIT 1')
    .bind(email)
    .first();
  const existingUserRow: any = await db
    .prepare('SELECT doc_id FROM documents WHERE collection = ? AND email = ? LIMIT 1')
    .bind('users', email)
    .first();

  const uid = existing?.uid || existingUserRow?.doc_id || `usr_${randomHex(12)}`;
  const now = new Date().toISOString();
  const displayName = payload.name || existing?.display_name || email.split('@')[0];
  const photoURL = payload.picture || existing?.photo_url || undefined;

  const finalRole = await ensureUsersProfileDoc(db, {
    uid,
    email,
    displayName,
    photoURL,
    role: String(existing?.role || 'customer'),
    adminEmail,
  });

  if (existing) {
    await db
      .prepare('UPDATE auth_accounts SET display_name = ?, photo_url = ?, role = ?, updated_at = ? WHERE uid = ?')
      .bind(displayName, photoURL || null, finalRole, now, uid)
      .run();
  } else {
    await db
      .prepare(
        `INSERT INTO auth_accounts (uid, email, display_name, photo_url, provider, role, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'google', ?, ?, ?)`
      )
      .bind(uid, email, displayName, photoURL || null, finalRole, now, now)
      .run();
  }

  return await issueSession(db, {
    uid,
    email,
    displayName,
    photoURL,
    role: finalRole,
  });
}

// =============================================================================
// Raw Internal Document Helpers (Trusted Server/Worker Calls)
// =============================================================================

export async function rawListCollection(
  db: D1LikeDatabase,
  args: {
    collection: string;
    limit?: number;
    status?: string;
    userId?: string;
    bookingId?: string;
    email?: string;
    chatId?: string;
  }
): Promise<Record<string, any>[]> {
  await ensureD1Schema(db);
  assertValidCollection(args.collection);
  const limit = Math.min(Math.max(Number(args.limit) || 500, 1), 5000);

  let stmt: D1LikePreparedStatement;
  if (args.bookingId) {
    stmt = db
      .prepare('SELECT doc_id, user_id, email, data FROM documents WHERE collection = ? AND booking_id = ? LIMIT ?')
      .bind(args.collection, args.bookingId, limit);
  } else if (args.chatId) {
    stmt = db
      .prepare('SELECT doc_id, user_id, email, data FROM documents WHERE collection = ? AND chat_id = ? LIMIT ?')
      .bind(args.collection, args.chatId, limit);
  } else if (args.userId) {
    stmt = db
      .prepare('SELECT doc_id, user_id, email, data FROM documents WHERE collection = ? AND user_id = ? LIMIT ?')
      .bind(args.collection, args.userId, limit);
  } else if (args.status) {
    stmt = db
      .prepare('SELECT doc_id, user_id, email, data FROM documents WHERE collection = ? AND status = ? LIMIT ?')
      .bind(args.collection, args.status, limit);
  } else if (args.email) {
    stmt = db
      .prepare('SELECT doc_id, user_id, email, data FROM documents WHERE collection = ? AND email = ? LIMIT ?')
      .bind(args.collection, args.email.trim().toLowerCase(), limit);
  } else {
    stmt = db
      .prepare('SELECT doc_id, user_id, email, data FROM documents WHERE collection = ? LIMIT ?')
      .bind(args.collection, limit);
  }

  const { results } = await stmt.all();
  return (results || []).map((row) => parseDocRow(row)!).filter(Boolean);
}

export async function rawGetDocument(
  db: D1LikeDatabase,
  collection: string,
  docId: string
): Promise<Record<string, any> | null> {
  await ensureD1Schema(db);
  assertValidCollection(collection);
  const row = await db
    .prepare('SELECT doc_id, user_id, email, data FROM documents WHERE collection = ? AND doc_id = ? LIMIT 1')
    .bind(collection, docId)
    .first();
  return parseDocRow(row);
}

export async function rawUpsertDocument(
  db: D1LikeDatabase,
  collection: string,
  docId: string,
  data: Record<string, any>,
  merge = true
): Promise<{ id: string; created: boolean }> {
  await ensureD1Schema(db);
  assertValidCollection(collection);
  const existingRow = await db
    .prepare('SELECT doc_id, data FROM documents WHERE collection = ? AND doc_id = ? LIMIT 1')
    .bind(collection, docId)
    .first();
  const existingData = parseDocRow(existingRow);

  let nextData: Record<string, any> =
    merge && existingData ? { ...existingData, ...(data || {}) } : { ...(data || {}) };

  if (collection === 'bookings') {
    nextData = preserveLockedAgentReferral(existingData, nextData);
  }

  const cols = extractIndexedColumns(docId, nextData);

  await db
    .prepare(
      `INSERT INTO documents (
        collection, doc_id, status, email, uid, user_id, booking_id, tour_id,
        date, code, chat_id, slug, category, created_at, updated_at, data
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(collection, doc_id) DO UPDATE SET
        status = excluded.status,
        email = excluded.email,
        uid = excluded.uid,
        user_id = excluded.user_id,
        booking_id = excluded.booking_id,
        tour_id = excluded.tour_id,
        date = excluded.date,
        code = excluded.code,
        chat_id = excluded.chat_id,
        slug = excluded.slug,
        category = excluded.category,
        updated_at = excluded.updated_at,
        data = excluded.data`
    )
    .bind(
      collection,
      cols.doc_id,
      cols.status,
      cols.email,
      cols.uid,
      cols.user_id,
      cols.booking_id,
      cols.tour_id,
      cols.date,
      cols.code,
      cols.chat_id,
      cols.slug,
      cols.category,
      cols.created_at,
      cols.updated_at,
      cols.data
    )
    .run();

  return { id: docId, created: !existingRow };
}

export async function rawExportAllCollections(
  db: D1LikeDatabase,
  collections?: string[]
) {
  await ensureD1Schema(db);
  const targetCollections = collections?.length
    ? collections.filter((c) => APP_COLLECTION_SET.has(c))
    : [...APP_COLLECTIONS];

  const snapshot: Record<string, any[]> = {};
  for (const col of targetCollections) {
    snapshot[col] = await rawListCollection(db, { collection: col, limit: 5000 });
  }
  return {
    exportedAt: new Date().toISOString(),
    collectionCount: targetCollections.length,
    data: snapshot,
  };
}

export async function rawBatchUpsertDocuments(
  db: D1LikeDatabase,
  collection: string,
  documents: Array<{ docId: string; data: Record<string, any> }>
) {
  await ensureD1Schema(db);
  assertValidCollection(collection);
  let inserted = 0;
  let updated = 0;
  for (const item of documents) {
    const res = await rawUpsertDocument(db, collection, item.docId, item.data || {}, false);
    if (res.created) inserted++;
    else updated++;
  }
  return { success: true, collection, inserted, updated };
}

// =============================================================================
// RBAC-Enforced Document Operations (Client-Facing API)
// =============================================================================

function isAgentActor(actor: D1ActorContext): boolean {
  return actor.authenticated && (actor.role === 'agent' || actor.role === 'supplier');
}

async function resolveAgentScope(db: D1LikeDatabase, actor: D1ActorContext) {
  const agentIds = new Set<string>();
  const agentNames = new Set<string>();
  const cleanEmail = (actor.email || '').trim().toLowerCase();
  if (actor.uid) agentIds.add(actor.uid);

  let agentDoc: Record<string, any> | null = null;
  if (actor.uid) {
    agentDoc = await rawGetDocument(db, 'agents', actor.uid);
  }
  if (!agentDoc && cleanEmail) {
    const byEmail = await rawListCollection(db, {
      collection: 'agents',
      email: cleanEmail,
      limit: 10,
    });
    agentDoc = byEmail[0] || null;
  }

  if (agentDoc) {
    if (agentDoc.id) agentIds.add(String(agentDoc.id));
    if (agentDoc.code) agentIds.add(String(agentDoc.code));
    if (agentDoc.name) agentNames.add(String(agentDoc.name).trim().toLowerCase());
    if (agentDoc.companyName) agentNames.add(String(agentDoc.companyName).trim().toLowerCase());
    if (agentDoc.agencyName) agentNames.add(String(agentDoc.agencyName).trim().toLowerCase());
  }
  if (actor.displayName) {
    agentNames.add(actor.displayName.trim().toLowerCase());
  }

  return { agentDoc, agentIds, agentNames, cleanEmail };
}

function recordMatchesAgent(
  d: Record<string, any>,
  scope: { agentIds: Set<string>; agentNames: Set<string>; cleanEmail: string },
  uid: string | null,
  ownedBookingIds?: Set<string>
): boolean {
  const docEmail = String(d.email || d.agentEmail || d.partyEmail || '').trim().toLowerCase();
  const bookedByEmail = String(d.bookedBy?.email || '').trim().toLowerCase();
  const docAgentId = String(d.agentId || d.supplierId || '').trim();
  const docBookingId = String(d.bookingId || '').trim();

  if (uid && (d.id === uid || d.uid === uid || d.userId === uid || d.submittedByUid === uid || d.bookedBy?.uid === uid)) {
    return true;
  }
  if (docAgentId && scope.agentIds.has(docAgentId)) {
    return true;
  }
  if (!docAgentId && scope.cleanEmail && (docEmail === scope.cleanEmail || bookedByEmail === scope.cleanEmail)) {
    return true;
  }
  if (ownedBookingIds && docBookingId && ownedBookingIds.has(docBookingId)) {
    return true;
  }
  return false;
}

export async function d1ListCollection(
  db: D1LikeDatabase,
  actor: D1ActorContext,
  args: {
    collection: string;
    limit?: number;
    status?: string;
    userId?: string;
    bookingId?: string;
    email?: string;
    chatId?: string;
  }
): Promise<Record<string, any>[]> {
  await ensureD1Schema(db);
  assertValidCollection(args.collection);

  if (BOSS_ONLY_READ_COLLECTIONS.has(args.collection) && !actor.isManagerOrBoss) {
    throw new D1AppError(
      403,
      'permission-denied',
      `Unauthorized: Manager or Boss privileges required for ${args.collection}.`
    );
  }

  const isPublic = PUBLIC_READ_COLLECTIONS.has(args.collection);
  const agentMode = isAgentActor(actor);

  if (!isPublic && !actor.isStaff) {
    const customerScoped = new Set([
      'bookings',
      'waivers',
      'supportTickets',
      'saved_itineraries',
      'users',
    ]);
    const agentScoped = new Set([
      'agents',
      'bookings',
      'payouts',
      'accounting_docs',
      'nfc_transactions',
      'rfid_wristbands',
      'agent_payment_submissions',
      'users',
      'supportTickets',
    ]);
    const allowedSet = agentMode ? agentScoped : customerScoped;
    if (!actor.authenticated || !allowedSet.has(args.collection)) {
      throw new D1AppError(
        403,
        'permission-denied',
        `Unauthorized: Staff authentication required to list ${args.collection}.`
      );
    }
  }

  if (
    ACCOUNTING_OR_ABOVE_READ_COLLECTIONS.has(args.collection) &&
    !actor.isManagerOrBoss &&
    !ACCOUNTING_OR_ABOVE_ROLES.has(actor.role) &&
    !(agentMode && (args.collection === 'payouts' || args.collection === 'accounting_docs'))
  ) {
    throw new D1AppError(
      403,
      'permission-denied',
      `Unauthorized: Accounting, Manager, or Boss privileges required to list ${args.collection}.`
    );
  }
  if (
    args.collection === 'users' &&
    actor.isStaff &&
    !actor.isManagerOrBoss &&
    !ACCOUNTING_OR_ABOVE_ROLES.has(actor.role)
  ) {
    // Low-privilege staff can only list their own user profile record
    const selfRows = await rawListCollection(db, { ...args, limit: 200 });
    return selfRows
      .filter((d) => d.id === actor.uid || d.uid === actor.uid)
      .map((d) => redactForActor('users', d, actor));
  }

  let rows = await rawListCollection(db, {
    ...args,
    limit: Math.min(Math.max(Number(args.limit) || 500, 1), 2000),
  });

  if (args.collection === 'settings' && !actor.isStaff) {
    rows = rows.filter((d) => PUBLIC_SETTINGS_DOC_ALLOWLIST.has(String(d.id || '')));
  }

  if (!isPublic && !actor.isStaff) {
    if (agentMode) {
      const scope = await resolveAgentScope(db, actor);
      if (args.collection === 'users') {
        rows = rows.filter((d) => d.id === actor.uid || d.uid === actor.uid);
      } else if (args.collection === 'agents') {
        rows = rows.filter(
          (d) =>
            (actor.uid && d.id === actor.uid) ||
            (scope.cleanEmail && String(d.email || '').trim().toLowerCase() === scope.cleanEmail) ||
            scope.agentIds.has(String(d.id || ''))
        );
      } else {
        let ownedBookingIds: Set<string> | undefined;
        if (
          args.collection === 'accounting_docs' ||
          args.collection === 'nfc_transactions' ||
          args.collection === 'rfid_wristbands'
        ) {
          const allBookings = await rawListCollection(db, { collection: 'bookings', limit: 1500 });
          ownedBookingIds = new Set(
            allBookings
              .filter((b) => recordMatchesAgent(b, scope, actor.uid))
              .map((b) => String(b.id || ''))
              .filter(Boolean)
          );
        }
        rows = rows.filter((d) => recordMatchesAgent(d, scope, actor.uid, ownedBookingIds));
      }
    } else {
      // Match strictly by verified UID ownership (never unverified email)
      rows = rows.filter((d) =>
        Boolean(actor.uid && (d.userId === actor.uid || d.id === actor.uid || d.uid === actor.uid))
      );
    }
  }

  return rows.map((d) => redactForActor(args.collection, d, actor));
}

export async function d1GetDocument(
  db: D1LikeDatabase,
  actor: D1ActorContext,
  collection: string,
  docId: string
): Promise<Record<string, any> | null> {
  await ensureD1Schema(db);
  assertValidCollection(collection);

  if (BOSS_ONLY_READ_COLLECTIONS.has(collection) && !actor.isManagerOrBoss) {
    throw new D1AppError(
      403,
      'permission-denied',
      `Unauthorized: Manager or Boss privileges required for ${collection}.`
    );
  }

  if (collection === 'settings' && !actor.isStaff && !PUBLIC_SETTINGS_DOC_ALLOWLIST.has(docId)) {
    throw new D1AppError(
      403,
      'permission-denied',
      `Unauthorized: Staff access required to read settings/${docId}.`
    );
  }

  const agentMode = isAgentActor(actor);
  if (
    ACCOUNTING_OR_ABOVE_READ_COLLECTIONS.has(collection) &&
    !actor.isManagerOrBoss &&
    !ACCOUNTING_OR_ABOVE_ROLES.has(actor.role) &&
    !(agentMode && (collection === 'payouts' || collection === 'accounting_docs'))
  ) {
    throw new D1AppError(
      403,
      'permission-denied',
      `Unauthorized: Accounting, Manager, or Boss privileges required to read ${collection}.`
    );
  }

  if (
    collection === 'users' &&
    actor.isStaff &&
    !actor.isManagerOrBoss &&
    !ACCOUNTING_OR_ABOVE_ROLES.has(actor.role) &&
    docId !== actor.uid
  ) {
    throw new D1AppError(403, 'permission-denied', 'Unauthorized: Cannot read other user profiles.');
  }

  const docData = await rawGetDocument(db, collection, docId);
  if (!docData) return null;

  if (!PUBLIC_READ_COLLECTIONS.has(collection) && !actor.isStaff) {
    const customerScoped = new Set([
      'bookings',
      'waivers',
      'supportTickets',
      'saved_itineraries',
      'users',
    ]);
    const agentScoped = new Set([
      'agents',
      'bookings',
      'payouts',
      'accounting_docs',
      'nfc_transactions',
      'rfid_wristbands',
      'agent_payment_submissions',
      'users',
      'supportTickets',
    ]);
    const allowedSet = agentMode ? agentScoped : customerScoped;
    if (!actor.authenticated || !allowedSet.has(collection)) {
      throw new D1AppError(
        403,
        'permission-denied',
        `Unauthorized: Staff authentication required to read ${collection}/${docId}.`
      );
    }
    if (agentMode) {
      const scope = await resolveAgentScope(db, actor);
      const isAgentAllowedDoc =
        collection === 'users'
          ? docId === actor.uid || docData.uid === actor.uid
          : collection === 'agents'
          ? docId === actor.uid ||
            scope.agentIds.has(docId) ||
            (scope.cleanEmail && String(docData.email || '').trim().toLowerCase() === scope.cleanEmail)
          : recordMatchesAgent(docData, scope, actor.uid);

      if (!isAgentAllowedDoc) {
        throw new D1AppError(
          403,
          'permission-denied',
          `Unauthorized: Cannot read ${collection}/${docId}.`
        );
      }
      return redactForActor(collection, docData, actor);
    }

    const isOwner = Boolean(
      actor.authenticated &&
        actor.uid &&
        (docData.userId === actor.uid || docId === actor.uid || docData.uid === actor.uid)
    );

    if (!isOwner) {
      throw new D1AppError(
        403,
        'permission-denied',
        `Unauthorized: Cannot read ${collection}/${docId}.`
      );
    }
  }

  return redactForActor(collection, docData, actor);
}

export async function d1UpsertDocument(
  db: D1LikeDatabase,
  actor: D1ActorContext,
  args: {
    collection: string;
    docId: string;
    data: Record<string, any>;
    merge?: boolean;
  }
) {
  await ensureD1Schema(db);
  assertValidCollection(args.collection);

  const existingData = await rawGetDocument(db, args.collection, args.docId);
  const isPublicCreate = !existingData && PUBLIC_CREATE_COLLECTIONS.has(args.collection);
  const isSelfProfile =
    args.collection === 'users' && actor.authenticated && actor.uid === args.docId;
  const agentMode = isAgentActor(actor);

  let isAllowedAgentWrite = false;
  if (agentMode && !actor.isStaff) {
    const scope = await resolveAgentScope(db, actor);
    if (args.collection === 'agent_payment_submissions' && !existingData) {
      isAllowedAgentWrite = true;
    } else if (args.collection === 'accounting_docs' && !existingData) {
      isAllowedAgentWrite = true;
    } else if (args.collection === 'agents' && existingData) {
      const ownsAgent =
        args.docId === actor.uid ||
        scope.agentIds.has(args.docId) ||
        (scope.cleanEmail &&
          String(existingData.email || '').trim().toLowerCase() === scope.cleanEmail);
      const safeAgentFields = new Set([
        'bankName',
        'bankAccountNumber',
        'bankAccountHolder',
        'payoutDetails',
        'contactPerson',
        'phone',
        'whatsapp',
        'updatedAt',
      ]);
      const touched = Object.keys(args.data || {});
      if (ownsAgent && touched.length > 0 && touched.every((k) => safeAgentFields.has(k))) {
        isAllowedAgentWrite = true;
      }
    } else if (args.collection === 'bookings' && existingData) {
      const ownsBooking = recordMatchesAgent(existingData, scope, actor.uid);
      const safeBookingAgentFields = new Set([
        'logs',
        'invoiceId',
        'invoiceNumber',
        'invoiceDate',
        'invoiceDueDate',
        'paymentTermType',
        'lastPaymentSubmissionId',
        'lastPaymentSubmittedAt',
        'updatedAt',
      ]);
      const touched = Object.keys(args.data || {});
      if (ownsBooking && touched.length > 0 && touched.every((k) => safeBookingAgentFields.has(k))) {
        isAllowedAgentWrite = true;
      }
    }
  }

  if (!actor.isStaff && !isPublicCreate && !isSelfProfile && !isAllowedAgentWrite) {
    throw new D1AppError(
      403,
      'permission-denied',
      `Unauthorized: Staff authentication required to write ${args.collection}.`
    );
  }

  if (args.collection === 'system_logs' && existingData) {
    throw new D1AppError(403, 'permission-denied', 'Forbidden: system_logs entries are append-only.');
  }

  // 1. Settings & high-trust config collections: Manager/Boss only (rbac_config strictly Super Admin)
  const MANAGER_GOVERNED_COLLECTIONS = new Set([
    'communicationSettings',
    'coupons',
    'tours',
    'pos_items',
    'crm_automations',
    'ota_channels',
  ]);
  if (MANAGER_GOVERNED_COLLECTIONS.has(args.collection) && !actor.isManagerOrBoss) {
    throw new D1AppError(
      403,
      'permission-denied',
      `Forbidden: Only Manager or Super Admin can modify ${args.collection}.`
    );
  }
  if (args.collection === 'rfid_logs' && existingData) {
    throw new D1AppError(403, 'permission-denied', 'Forbidden: rfid_logs entries are append-only.');
  }
  if (args.collection === 'settings') {
    if (args.docId === 'rbac_config' && !actor.isBoss) {
      throw new D1AppError(
        403,
        'permission-denied',
        'Forbidden: Only Super Admin can modify RBAC configuration.'
      );
    }
    if (!actor.isManagerOrBoss) {
      throw new D1AppError(
        403,
        'permission-denied',
        'Forbidden: Only Manager or Super Admin can modify settings.'
      );
    }
  }

  // 2. Users: strict role hierarchy (no self-escalation, Manager cannot edit/assign Boss or Manager)
  if (args.collection === 'users' && !actor.isBoss) {
    const targetExistingRole = String(existingData?.role || 'customer').toLowerCase();
    const requestedRole = String(args.data?.role ?? targetExistingRole).toLowerCase();
    if (isSelfProfile) {
      if (
        requestedRole !== targetExistingRole ||
        args.data?.useCustomPermissions !== undefined ||
        args.data?.customPermissions !== undefined ||
        (args.data?.status !== undefined && args.data?.status !== existingData?.status)
      ) {
        throw new D1AppError(
          403,
          'permission-denied',
          'Forbidden: Users cannot change their own role, status, or custom permissions.'
        );
      }
    } else if (actor.isManagerOrBoss) {
      if (MANAGER_OR_BOSS_ROLES.has(targetExistingRole) || MANAGER_OR_BOSS_ROLES.has(requestedRole)) {
        throw new D1AppError(
          403,
          'permission-denied',
          'Forbidden: Managers cannot edit or assign Manager or Super Admin accounts.'
        );
      }
    } else {
      throw new D1AppError(
        403,
        'permission-denied',
        'Forbidden: Only Super Admin or Manager can modify other user accounts.'
      );
    }
  }

  // 3. Accounting & Payouts: Accounting / Manager / Boss only
  if (
    ACCOUNTING_STRICT_WRITE_COLLECTIONS.has(args.collection) &&
    !ACCOUNTING_OR_ABOVE_ROLES.has(actor.role) &&
    !actor.isBoss
  ) {
    throw new D1AppError(
      403,
      'permission-denied',
      `Forbidden: Accounting, Manager, or Super Admin role required to write ${args.collection}.`
    );
  }
  if (
    args.collection === 'accounting_docs' &&
    existingData &&
    !ACCOUNTING_OR_ABOVE_ROLES.has(actor.role) &&
    !actor.isBoss
  ) {
    throw new D1AppError(
      403,
      'permission-denied',
      'Forbidden: Only Accounting, Manager, or Super Admin can update or settle invoices.'
    );
  }

  // 4. Wristband Stock & Issued Bands
  if (
    args.collection === 'rfid_band_inventory' &&
    !BAND_INVENTORY_OR_ABOVE_ROLES.has(actor.role) &&
    !actor.isBoss
  ) {
    throw new D1AppError(
      403,
      'permission-denied',
      'Forbidden: Band Inventory Staff, Ticketing Staff, Manager, or Super Admin role required for Band Stock.'
    );
  }
  if (
    args.collection === 'rfid_wristbands' &&
    !BAND_INVENTORY_OR_ABOVE_ROLES.has(actor.role) &&
    !TICKETING_OR_ABOVE_ROLES.has(actor.role) &&
    !COUNTER_OR_FIELD_ROLES.has(actor.role) &&
    !actor.isBoss
  ) {
    throw new D1AppError(
      403,
      'permission-denied',
      'Forbidden: Band Inventory, Ticketing, Counter, or Field Staff role required to modify wristbands.'
    );
  }

  // Server-side Bali WITA Today/Tomorrow wristband write lock (blocks writing new bands for day after tomorrow+)
  if (args.collection === 'rfid_wristbands' && !existingData) {
    const incomingData = args.data || {};
    const incomingStatus = String(incomingData.status || incomingData.wristbandStatus || '').toLowerCase();
    const targetBookingId = String(incomingData.bookingId || incomingData.parentBookingId || '').trim();
    const isNonWriteLifecycle =
      incomingStatus === 'ready_unassigned' ||
      incomingStatus === 'returned' ||
      incomingStatus === 'pending_sanitation' ||
      incomingStatus === 'damaged' ||
      incomingStatus === 'lost';
    if (targetBookingId && !isNonWriteLifecycle) {
      const targetBooking = await rawGetDocument(db, 'bookings', targetBookingId);
      const bookingDate = String(targetBooking?.date || '').trim().slice(0, 10);
      if (/^\d{4}-\d{2}-\d{2}$/.test(bookingDate)) {
        const parts = new Intl.DateTimeFormat('en-CA', {
          timeZone: 'Asia/Makassar',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        }).formatToParts(new Date());
        const todayYmd = `${parts.find((p) => p.type === 'year')?.value}-${parts.find((p) => p.type === 'month')?.value}-${parts.find((p) => p.type === 'day')?.value}`;
        const [ty, tm, td] = todayYmd.split('-').map(Number);
        const tomorrowYmd = new Date(Date.UTC(ty, tm - 1, td + 1)).toISOString().slice(0, 10);
        if (bookingDate > tomorrowYmd) {
          const [by, bm, bd] = bookingDate.split('-').map(Number);
          const writableFromYmd = new Date(Date.UTC(by, bm - 1, bd - 1)).toISOString().slice(0, 10);
          throw new D1AppError(
            400,
            'band-date-locked',
            `Only Today (${todayYmd}) and Tomorrow (${tomorrowYmd}) can be written today. Available from ${writableFromYmd}.`
          );
        }
      }
    }
  }

  let nextData: Record<string, any> =
    args.merge !== false && existingData
      ? { ...existingData, ...(args.data || {}) }
      : { ...(args.data || {}) };

  // Bind agent-created payment submissions & accounting docs strictly to the calling agent
  if (
    agentMode &&
    !actor.isStaff &&
    !existingData &&
    (args.collection === 'agent_payment_submissions' || args.collection === 'accounting_docs')
  ) {
    const scope = await resolveAgentScope(db, actor);
    const firstId = Array.from(scope.agentIds)[0];
    nextData.submittedByUid = actor.uid;
    nextData.agentEmail = actor.email || nextData.agentEmail;
    // Unconditionally bind to the caller's resolved agent scope (never trust client-supplied agentId)
    nextData.agentId = firstId || actor.uid;
    if (args.collection === 'agent_payment_submissions') {
      nextData.status = 'pending';
      delete nextData.approvedBy;
      delete nextData.approvedAt;
    } else if (args.collection === 'accounting_docs') {
      nextData.docType = 'SALES_INVOICE';
      nextData.status = 'OPEN';
      delete nextData.paidAt;
      delete nextData.paidAmount;
      delete nextData.approvedBy;
    }
  }

  // Strip privilege-escalation keys on public creates and force unpaid/pending booking status
  if (isPublicCreate && !actor.isStaff) {
    delete nextData.isAdmin;
    delete nextData.role;
    delete nextData.customPermissions;
    delete nextData.useCustomPermissions;
    if (args.collection === 'bookings') {
      nextData.status = 'pending';
      nextData.paymentStatus = 'pending';
      nextData.paidAmount = 0;
      nextData.payoutStatus = 'pending';
      delete nextData.paymentVerifiedAt;
    }
  }

  // 5. Bookings: enforce Reservation vs Ticketing / Band Inventory vs Accounting boundaries
  if (args.collection === 'bookings' && actor.authenticated && !actor.isManagerOrBoss) {
    const existingPay = String(existingData?.paymentStatus || 'pending').toLowerCase();
    const nextPay = String(nextData.paymentStatus || existingPay).toLowerCase();
    if (
      !ACCOUNTING_OR_ABOVE_ROLES.has(actor.role) &&
      (
        (!existingData && (nextPay === 'paid' || nextPay === 'partially_paid' || Number(nextData.paidAmount || 0) > 0 || String(nextData.payoutStatus || '').toLowerCase() === 'paid')) ||
        (existingData && args.merge === false) ||
        (existingData && (
          (args.data?.paidAmount !== undefined && Number(args.data.paidAmount) !== Number(existingData.paidAmount ?? 0)) ||
          (args.data?.payoutStatus !== undefined && String(args.data.payoutStatus).toLowerCase() !== String(existingData.payoutStatus || 'pending').toLowerCase()) ||
          (args.data?.totalAmount !== undefined && Number(args.data.totalAmount) !== Number(existingData.totalAmount ?? 0)) ||
          (args.data?.paymentStatus !== undefined && nextPay !== existingPay && (nextPay === 'paid' || nextPay === 'partially_paid' || existingPay === 'paid'))
        ))
      )
    ) {
      throw new D1AppError(
        403,
        'permission-denied',
        'Forbidden: Only Accounting, Manager, or Super Admin can modify payment status, paid amounts, totals, or payout status.'
      );
    }
    if (
      actor.role === 'reservation' &&
      nextPay !== existingPay &&
      (nextPay === 'paid' || nextPay === 'partially_paid')
    ) {
      throw new D1AppError(
        403,
        'permission-denied',
        'Forbidden: Only Accounting, Manager, or Super Admin can mark bookings Paid.'
      );
    }
    if (
      (TICKETING_OR_ABOVE_ROLES.has(actor.role) || BAND_INVENTORY_OR_ABOVE_ROLES.has(actor.role)) &&
      !RESERVATION_OR_ABOVE_ROLES.has(actor.role)
    ) {
      const allowedWristbandFields = new Set([
        'rfidUid',
        'wristbandStatus',
        'rfidConverted',
        'nfcBandsWritten',
        'nfcBands',
        'rfidWriteMethod',
        'rfidWrittenAt',
        'bandWritten',
        'bandUids',
        'wristbandUids',
        'bandStatus',
        'rfidStatus',
        'customerId',
        'gtCode',
        'bandCode',
        'bandBookingId',
        'pointsBalance',
        'logs',
        'updatedAt',
      ]);
      const touchedKeys = Object.keys(args.data || {});
      if (touchedKeys.some((k) => !allowedWristbandFields.has(k))) {
        throw new D1AppError(
          403,
          'permission-denied',
          'Forbidden: Wristband staff can only update wristband status fields on bookings.'
        );
      }
    }
  }

  // 6. Agents: enforce unique email and phone/WhatsApp so no agent can duplicate or replace another
  if (args.collection === 'agents') {
    const normEmail = (raw: unknown): string => String(raw || '').trim().toLowerCase();
    const normPhone = (raw: unknown): string => {
      let digits = String(raw || '').replace(/\D/g, '');
      if (!digits) return '';
      if (digits.startsWith('00')) digits = digits.slice(2);
      if (digits.startsWith('0') && digits.length >= 9) digits = `62${digits.slice(1)}`;
      return digits;
    };

    const nextEmails = [normEmail(nextData.email), normEmail(nextData.loginEmail)].filter(Boolean);
    const nextPhones = [normPhone(nextData.phone), normPhone(nextData.whatsapp)].filter(
      (p) => p.length >= 7
    );

    const existingEmails = existingData
      ? new Set([normEmail(existingData.email), normEmail(existingData.loginEmail)].filter(Boolean))
      : new Set<string>();
    const existingPhones = existingData
      ? new Set([normPhone(existingData.phone), normPhone(existingData.whatsapp)].filter(Boolean))
      : new Set<string>();

    const shouldCheckEmail =
      !existingData
        ? nextEmails.length > 0
        : nextEmails.some((e) => !existingEmails.has(e));
    const shouldCheckPhone =
      !existingData
        ? nextPhones.length > 0
        : nextPhones.some((p) => !existingPhones.has(p));

    if (shouldCheckEmail || shouldCheckPhone) {
      const allAgents = await rawListCollection(db, { collection: 'agents', limit: 2000 });
      for (const other of allAgents) {
        if (String(other.id || '') === args.docId) continue;
        const otherName = String(
          other.name || other.companyName || other.agencyName || other.code || 'existing agent'
        ).trim();

        if (shouldCheckEmail) {
          const otherEmails = new Set(
            [normEmail(other.email), normEmail(other.loginEmail)].filter(Boolean)
          );
          const dupEmail = nextEmails.find((e) => otherEmails.has(e));
          if (dupEmail) {
            throw new D1AppError(
              409,
              'already-exists',
              `Duplicate email: "${dupEmail}" is already used by agent "${otherName}".`
            );
          }
        }

        if (shouldCheckPhone) {
          const otherPhones = new Set(
            [normPhone(other.phone), normPhone(other.whatsapp)].filter((p) => p.length >= 7)
          );
          const dupPhone = nextPhones.find((p) => otherPhones.has(p));
          if (dupPhone) {
            throw new D1AppError(
              409,
              'already-exists',
              `Duplicate phone: "${String(nextData.phone || nextData.whatsapp || dupPhone).trim()}" is already used by agent "${otherName}".`
            );
          }
        }
      }

      const allUsers = await rawListCollection(db, { collection: 'users', limit: 2000 });
      for (const usr of allUsers) {
        if (String(usr.id || '') === args.docId || String(usr.agentId || '') === args.docId) continue;
        const usrName = String(usr.displayName || usr.companyName || usr.email || 'existing account').trim();
        const usrRole = String(usr.role || '').trim().toLowerCase();
        if (shouldCheckEmail) {
          const usrEmail = normEmail(usr.email);
          const dupEmail = nextEmails.find((e) => e === usrEmail);
          if (dupEmail) {
            throw new D1AppError(
              409,
              'already-exists',
              `Duplicate email: "${dupEmail}" is already registered to account "${usrName}".`
            );
          }
        }
        if (shouldCheckPhone && usrRole === 'agent') {
          const usrPhones = new Set(
            [normPhone(usr.phoneNumber), normPhone(usr.phone), normPhone(usr.whatsapp)].filter(
              (p) => p.length >= 7
            )
          );
          const dupPhone = nextPhones.find((p) => usrPhones.has(p));
          if (dupPhone) {
            throw new D1AppError(
              409,
              'already-exists',
              `Duplicate phone: "${String(nextData.phone || nextData.whatsapp || dupPhone).trim()}" is already used by agent account "${usrName}".`
            );
          }
        }
      }
    }
  }

  return await rawUpsertDocument(db, args.collection, args.docId, nextData, false);
}

export async function d1DeleteDocument(
  db: D1LikeDatabase,
  actor: D1ActorContext,
  collection: string,
  docId: string
) {
  await ensureD1Schema(db);
  assertValidCollection(collection);

  if (collection === 'system_logs' || collection === 'rfid_logs') {
    throw new D1AppError(403, 'permission-denied', `Forbidden: ${collection} records are immutable.`);
  }

  if (collection === 'rfid_band_inventory') {
    if (!BAND_INVENTORY_OR_ABOVE_ROLES.has(actor.role) && !actor.isBoss) {
      throw new D1AppError(
        403,
        'permission-denied',
        'Unauthorized: Band Inventory, Ticketing, Manager, or Super Admin required to remove band stock.'
      );
    }
  } else if (MANAGER_OR_BOSS_DELETE_COLLECTIONS.has(collection)) {
    if (!actor.isManagerOrBoss) {
      throw new D1AppError(
        403,
        'permission-denied',
        `Unauthorized: Manager or Boss approval required to delete from ${collection}.`
      );
    }
  } else if (!actor.isManagerOrBoss) {
    throw new D1AppError(
      403,
      'permission-denied',
      `Unauthorized: Manager or Boss access required to delete from ${collection}.`
    );
  }

  const existing = await rawGetDocument(db, collection, docId);
  if (!existing) {
    return { deleted: false, reason: 'not_found' };
  }

  if (collection === 'users') {
    const role = String(existing.role || '').toLowerCase();
    const email = String(existing.email || '').toLowerCase();
    if (BOSS_ROLES.has(role) || BOSS_EMAILS.includes(email)) {
      throw new D1AppError(
        403,
        'permission-denied',
        'Forbidden: Superadmin / Boss accounts cannot be deleted.'
      );
    }
    if (!actor.isBoss && MANAGER_OR_BOSS_ROLES.has(role)) {
      throw new D1AppError(
        403,
        'permission-denied',
        'Forbidden: Managers cannot delete other Manager accounts.'
      );
    }
    if (actor.uid && docId === actor.uid) {
      throw new D1AppError(
        403,
        'permission-denied',
        'Forbidden: Users cannot delete their own account.'
      );
    }
  }

  await db
    .prepare('DELETE FROM documents WHERE collection = ? AND doc_id = ?')
    .bind(collection, docId)
    .run();

  if (collection === 'users') {
    await db.prepare('DELETE FROM auth_sessions WHERE uid = ?').bind(docId).run();
    await db.prepare('DELETE FROM auth_accounts WHERE uid = ?').bind(docId).run();
    if (existing.email) {
      await db
        .prepare('DELETE FROM auth_reset_tokens WHERE LOWER(email) = ?')
        .bind(String(existing.email).trim().toLowerCase())
        .run()
        .catch(() => {});
    }
  }

  return { deleted: true, id: docId };
}

export async function d1ReserveInventory(
  db: D1LikeDatabase,
  args: { tourId: string; date: string; quantity: number; defaultMaxCapacity?: number }
) {
  await ensureD1Schema(db);
  const tourId = String(args.tourId || '').trim();
  const date = String(args.date || '').trim();
  const qty = Math.floor(Number(args.quantity || 0));
  if (!tourId || tourId.length > 120 || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new D1AppError(400, 'invalid-argument', 'Valid tourId and YYYY-MM-DD date are required.');
  }
  if (!Number.isFinite(qty) || qty <= 0 || qty > 100) {
    throw new D1AppError(400, 'invalid-argument', 'Quantity must be between 1 and 100.');
  }
  const inventoryId = `${tourId}_${date}_daily`;
  const existing = await rawGetDocument(db, 'inventory', inventoryId);
  const maxCapacity = Math.min(Math.max(Number(existing?.maxCapacity ?? args.defaultMaxCapacity ?? 20), 1), 10000);
  const bookedCount = Math.max(0, Number(existing?.bookedCount ?? 0));

  if (bookedCount + qty > maxCapacity) {
    return {
      success: false,
      error: 'Insufficient remaining capacity for selected date.',
      remainingSlots: Math.max(0, maxCapacity - bookedCount),
    };
  }

  const nowIso = new Date().toISOString();
  await rawUpsertDocument(
    db,
    'inventory',
    inventoryId,
    {
      ...(existing || {}),
      tourId,
      date,
      maxCapacity,
      bookedCount: bookedCount + qty,
      updatedAt: nowIso,
    },
    false
  );

  return {
    success: true,
    remainingSlots: maxCapacity - (bookedCount + qty),
    bookedCount: bookedCount + qty,
  };
}

export async function d1DeductWristbandCoins(
  db: D1LikeDatabase,
  actor: D1ActorContext,
  args: {
    bandDocId: string;
    amount: number;
    idempotencyKey: string;
    itemName?: string;
    station?: string;
    cashierId?: string;
  }
) {
  await ensureD1Schema(db);
  if (!actor.isStaff) {
    throw new D1AppError(
      403,
      'permission-denied',
      'Unauthorized: Staff role required for wristband redemption.'
    );
  }
  if (!args.amount || args.amount <= 0) {
    throw new D1AppError(400, 'invalid-argument', 'Deduction amount must be greater than zero.');
  }

  const existingTap = await rawGetDocument(db, 'nfc_tap_logs', args.idempotencyKey);
  if (existingTap) {
    return {
      success: true,
      deduplicated: true,
      balanceAfter: existingTap.balanceAfter ?? 0,
    };
  }

  const bandSqlRow: any = await db
    .prepare('SELECT data, updated_at FROM documents WHERE collection = ? AND doc_id = ? LIMIT 1')
    .bind('rfid_wristbands', args.bandDocId)
    .first();
  if (!bandSqlRow) {
    throw new D1AppError(404, 'not-found', `Wristband ${args.bandDocId} not found.`);
  }
  const band = parseDocRow(bandSqlRow);
  if (!band) {
    throw new D1AppError(404, 'not-found', `Wristband ${args.bandDocId} not found.`);
  }

  const prevUpdatedAt = String(bandSqlRow.updated_at ?? '');
  const currentCoins = Number(band.balance ?? band.coins ?? 0);
  if (!Number.isFinite(args.amount) || currentCoins < args.amount) {
    return {
      success: false,
      error: 'Insufficient wristband coin balance.',
      currentBalance: currentCoins,
    };
  }

  const newBalance = currentCoins - args.amount;
  const now = new Date().toISOString();
  const nextBand = {
    ...band,
    id: args.bandDocId,
    balance: newBalance,
    coins: newBalance,
    totalSpent: Number(band.totalSpent || 0) + args.amount,
    lastTapAt: now,
    updatedAt: now,
  };

  // Atomic optimistic lock: fails if another concurrent tap modified the wristband first
  const updateRes = await db
    .prepare(
      `UPDATE documents SET data = ?, updated_at = ?
       WHERE collection = 'rfid_wristbands' AND doc_id = ? AND COALESCE(updated_at, '') = ?`
    )
    .bind(JSON.stringify(nextBand), now, args.bandDocId, prevUpdatedAt)
    .run();

  if (Number(updateRes?.meta?.changes ?? updateRes?.changes ?? 1) === 0) {
    throw new D1AppError(
      409,
      'conflict',
      'Wristband balance changed concurrently. Please scan again.'
    );
  }

  await rawUpsertDocument(
    db,
    'nfc_tap_logs',
    args.idempotencyKey,
    {
      id: args.idempotencyKey,
      bandId: args.bandDocId,
      code: band.code || args.bandDocId,
      amount: args.amount,
      balanceBefore: currentCoins,
      balanceAfter: newBalance,
      itemName: args.itemName || 'POS Redemption',
      station: args.station || 'Redeem Station',
      cashierId: args.cashierId || actor.uid || 'staff',
      createdAt: now,
    },
    false
  );

  return {
    success: true,
    deduplicated: false,
    balanceAfter: newBalance,
  };
}

const POS_ATOMIC_ALLOWED_COLLECTIONS = new Set<string>([
  'pos_orders',
  'pos_shifts',
  'rfid_logs',
  'nfc_transactions',
  'nfc_tap_logs',
  'accounting_entries',
  'accounting_journals',
  'erp_journals',
  'bookings',
  'payouts',
]);

/**
 * Single-call atomic server-side POS / Top-Up / Redeem commit for Cloudflare D1.
 * Verifies live wristband point balance server-side, blocks negative balances with 409 INSUFFICIENT_POINTS,
 * and writes wristband + order + logs + journals in ONE atomic D1 batch (~40ms).
 */
export async function d1PosAtomicCommit(
  db: D1LikeDatabase,
  actor: D1ActorContext,
  args: {
    mode: 'checkout' | 'topup' | 'redeem';
    bandDocId: string;
    pointsDelta?: number;
    bandPatch?: Record<string, any>;
    appendEntitlements?: any[];
    prependHistory?: Record<string, any> | null;
    prependPurchases?: any[];
    redeemedEntitlementId?: string;
    redeemPatch?: {
      entitlementId: string;
      scannedAt: string;
      scannedBy: string;
      itemLabel?: string;
      redeemLocation?: string;
    };
    posOrderRedeemSync?: {
      posOrderId?: string;
      posOrderRef?: string;
      lastRedeemedAt: string;
      lastRedeemedBy: string;
    };
    extraWrites?: Array<{
      collection: string;
      docId: string;
      data: Record<string, any>;
    }>;
  }
) {
  await ensureD1Schema(db);
  if (!actor.isStaff) {
    throw new D1AppError(
      403,
      'permission-denied',
      'Unauthorized: Staff role required for POS / Counter operations.'
    );
  }
  const bandDocId = String(args.bandDocId || '').trim();
  if (!bandDocId) {
    throw new D1AppError(400, 'invalid-argument', 'Missing bandDocId.');
  }

  // Read updated_at at the start of the operation so optimistic lock covers the entire read-compute-write window
  const bandRowInitial: any = await db
    .prepare('SELECT data, updated_at FROM documents WHERE collection = ? AND doc_id = ? LIMIT 1')
    .bind('rfid_wristbands', bandDocId)
    .first();
  if (!bandRowInitial) {
    throw new D1AppError(404, 'not-found', 'Wristband record not found.');
  }
  const prevUpdatedAt = String(bandRowInitial.updated_at ?? '');
  let band: any = null;
  try {
    band = JSON.parse(String(bandRowInitial.data || '{}'));
  } catch {
    throw new D1AppError(500, 'internal', 'Corrupt wristband record.');
  }

  const livePoints = (() => {
    if (
      band.pointsBalance !== undefined &&
      band.pointsBalance !== null &&
      !Number.isNaN(Number(band.pointsBalance))
    ) {
      return Math.max(0, Math.round(Number(band.pointsBalance)));
    }
    if (
      band.walletBalance !== undefined &&
      band.walletBalance !== null &&
      Number(band.walletBalance) > 0
    ) {
      return Math.max(0, Math.round(Number(band.walletBalance) / 1000));
    }
    if (band.coins !== undefined && band.coins !== null && Number(band.coins) > 0) {
      return Math.max(0, Math.round(Number(band.coins)));
    }
    const legacyBal = band.balance;
    if (legacyBal !== undefined && legacyBal !== null && Number(legacyBal) > 0) {
      const num = Number(legacyBal);
      return num >= 1000 ? Math.round(num / 1000) : Math.round(num);
    }
    return 0;
  })();

  const rawDelta = Number(args.pointsDelta || 0);
  if (!Number.isFinite(rawDelta)) {
    throw new D1AppError(400, 'invalid-argument', 'Invalid pointsDelta value.');
  }
  const delta = Math.round(rawDelta);

  if (args.mode === 'topup') {
    if (
      !actor.isManagerOrBoss &&
      !ACCOUNTING_OR_ABOVE_ROLES.has(actor.role) &&
      !TICKETING_OR_ABOVE_ROLES.has(actor.role) &&
      actor.role !== 'counter'
    ) {
      throw new D1AppError(403, 'permission-denied', 'Forbidden: Counter, Ticketing, Accounting, Manager, or Super Admin role required for wristband top-ups.');
    }
    if (delta < 0) {
      throw new D1AppError(400, 'invalid-argument', 'Top-up pointsDelta cannot be negative.');
    }
    if (delta > 100000 && !actor.isManagerOrBoss) {
      throw new D1AppError(
        403,
        'permission-denied',
        'Single top-up over 100,000 Pts requires Manager or Super Admin approval.'
      );
    }
  }
  if ((args.mode === 'checkout' || args.mode === 'redeem') && delta > 0) {
    throw new D1AppError(400, 'invalid-argument', 'Checkout/redeem pointsDelta cannot be positive.');
  }

  // Server-side integrity check: when checking out with band points, deduction must cover entitlement pointsPaid
  if (args.mode === 'checkout' && Array.isArray(args.appendEntitlements) && args.appendEntitlements.length > 0) {
    const requiredPtsFromEnts = args.appendEntitlements.reduce(
      (sum, ent) => sum + Math.max(0, Math.round(Number(ent?.pointsPaid || 0))),
      0
    );
    if (requiredPtsFromEnts > 0 && delta > -requiredPtsFromEnts) {
      throw new D1AppError(
        400,
        'POINTS_MISMATCH',
        `POINTS_MISMATCH: Deduction (${Math.abs(delta)} Pts) does not cover item total (${requiredPtsFromEnts} Pts).`
      );
    }
  }

  if (delta < 0 && livePoints < Math.abs(delta)) {
    throw new D1AppError(
      409,
      'INSUFFICIENT_POINTS',
      `INSUFFICIENT_POINTS: Needs ${Math.abs(delta).toLocaleString()} Pts, band has ${livePoints.toLocaleString()} Pts.`
    );
  }

  const nextPoints = Math.max(0, livePoints + delta);
  const nextWalletIdr = nextPoints * 1000;
  const nowIso = new Date().toISOString();

  const existingEnts = Array.isArray(band.entitlements) ? [...band.entitlements] : [];
  let nextEntitlements: any[];
  if (args.redeemPatch?.entitlementId && existingEnts.length > 0) {
    const targetId = String(args.redeemPatch.entitlementId);
    let patched = false;
    nextEntitlements = existingEnts.map((e: any) => {
      if (String(e?.id || '') === targetId) {
        patched = true;
        return {
          ...e,
          active: false,
          status: 'inactive',
          scannedAt: args.redeemPatch!.scannedAt || nowIso,
          scannedBy: args.redeemPatch!.scannedBy || actor.email || 'staff',
          redeemedAt: args.redeemPatch!.scannedAt || nowIso,
          redeemedBy: args.redeemPatch!.scannedBy || actor.email || 'staff',
          ...(args.redeemPatch!.redeemLocation
            ? { redeemLocation: args.redeemPatch!.redeemLocation }
            : {}),
        };
      }
      return e;
    });
    if (!patched && actor.isManagerOrBoss && Array.isArray(args.bandPatch?.entitlements)) {
      nextEntitlements = args.bandPatch!.entitlements;
    }
  } else if (actor.isManagerOrBoss && Array.isArray(args.bandPatch?.entitlements)) {
    nextEntitlements = args.bandPatch!.entitlements;
  } else if (Array.isArray(args.appendEntitlements) && args.appendEntitlements.length > 0) {
    nextEntitlements = [...existingEnts, ...args.appendEntitlements];
  } else {
    nextEntitlements = existingEnts;
  }

  const existingHistory = Array.isArray(band.bandHistory) ? band.bandHistory : [];
  const nextHistory = args.prependHistory
    ? [{ ...args.prependHistory, balanceAfter: nextPoints }, ...existingHistory].slice(0, 60)
    : existingHistory;

  const existingPurchases = Array.isArray(band.purchases) ? band.purchases : [];
  const nextPurchases =
    Array.isArray(args.prependPurchases) && args.prependPurchases.length > 0
      ? [...args.prependPurchases, ...existingPurchases].slice(0, 60)
      : existingPurchases;

  const existingRedeemedIds = Array.isArray(band.redeemedEntitlements)
    ? [...band.redeemedEntitlements]
    : [];
  if (
    args.redeemedEntitlementId &&
    !existingRedeemedIds.includes(args.redeemedEntitlementId)
  ) {
    existingRedeemedIds.push(args.redeemedEntitlementId);
  }
  const redeemedIdSet = new Set(existingRedeemedIds.map((id) => String(id || '')));

  const allEntsRedeemed =
    args.mode === 'redeem'
      ? nextEntitlements.length > 0 &&
        nextEntitlements.every(
          (e: any) =>
            !e?.active ||
            e?.status === 'inactive' ||
            e?.status === 'redeemed' ||
            redeemedIdSet.has(String(e?.id || ''))
        )
      : args.bandPatch?.redeemed;

  const safeBandPatch: Record<string, any> = { ...(args.bandPatch || {}) };
  if (!actor.isManagerOrBoss) {
    delete safeBandPatch.id;
    delete safeBandPatch.uid;
    delete safeBandPatch.bookingId;
    delete safeBandPatch.bookingCode;
    delete safeBandPatch.createdAt;
    delete safeBandPatch.entitlements;
  }

  const nextBand: Record<string, any> = {
    ...band,
    ...safeBandPatch,
    id: bandDocId,
    pointsBalance: nextPoints,
    walletBalance: nextWalletIdr,
    balance: nextPoints,
    entitlements: nextEntitlements,
    bandHistory: nextHistory,
    purchases: nextPurchases,
    ...(args.redeemedEntitlementId ? { redeemedEntitlements: existingRedeemedIds } : {}),
    ...(args.mode === 'redeem' ? { hasAnyRedemption: true, redeemed: Boolean(allEntsRedeemed) } : {}),
    updatedAt: nowIso,
  };

  const upsertSql = `INSERT INTO documents (
    collection, doc_id, status, email, uid, user_id, booking_id, tour_id,
    date, code, chat_id, slug, category, created_at, updated_at, data
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(collection, doc_id) DO UPDATE SET
    status = excluded.status,
    email = excluded.email,
    uid = excluded.uid,
    user_id = excluded.user_id,
    booking_id = excluded.booking_id,
    tour_id = excluded.tour_id,
    date = excluded.date,
    code = excluded.code,
    chat_id = excluded.chat_id,
    slug = excluded.slug,
    category = excluded.category,
    updated_at = excluded.updated_at,
    data = excluded.data`;

  const makeStmt = (colName: string, docId: string, docData: Record<string, any>) => {
    const cleanData = { ...docData, id: docData.id || docId };
    const cols = extractIndexedColumns(docId, cleanData);
    return db
      .prepare(upsertSql)
      .bind(
        colName,
        cols.doc_id,
        cols.status,
        cols.email,
        cols.uid,
        cols.user_id,
        cols.booking_id,
        cols.tour_id,
        cols.date,
        cols.code,
        cols.chat_id,
        cols.slug,
        cols.category,
        cols.created_at,
        cols.updated_at,
        JSON.stringify(cleanData)
      );
  };

  const statements: D1LikePreparedStatement[] = [makeStmt('rfid_wristbands', bandDocId, nextBand)];
  const writtenCollections = new Set<string>(['rfid_wristbands']);

  // Atomically recompute and update the linked pos_orders document from the fresh band entitlements
  if (args.posOrderRedeemSync?.posOrderId || args.posOrderRedeemSync?.posOrderRef) {
    let targetOrderId = String(args.posOrderRedeemSync.posOrderId || '').trim();
    let targetOrder: Record<string, any> | null = targetOrderId
      ? await rawGetDocument(db, 'pos_orders', targetOrderId)
      : null;

    if (!targetOrder && args.posOrderRedeemSync.posOrderRef) {
      const refUpper = String(args.posOrderRedeemSync.posOrderRef).trim().toUpperCase();
      const recentOrders = await rawListCollection(db, { collection: 'pos_orders', limit: 600 });
      const found = recentOrders.find(
        (o: any) => String(o?.orderRef || o?.refCode || '').trim().toUpperCase() === refUpper
      );
      if (found) {
        targetOrder = found;
        targetOrderId = String(found.id || '');
      }
    }

    if (targetOrder && targetOrderId) {
      const orderRefUpper = String(targetOrder.orderRef || targetOrder.refCode || '').trim().toUpperCase();
      const entIdSet = new Set<string>(
        Array.isArray(targetOrder.entitlementIds)
          ? targetOrder.entitlementIds.map((id: any) => String(id || '').trim()).filter(Boolean)
          : []
      );
      const matchingEnts = nextEntitlements.filter((e: any) => {
        if (!e) return false;
        const eid = String(e.id || '').trim();
        if (eid && entIdSet.has(eid)) return true;
        if (targetOrderId && String(e.posOrderId || '').trim() === targetOrderId) return true;
        if (orderRefUpper && String(e.posOrderRef || '').trim().toUpperCase() === orderRefUpper) return true;
        return false;
      });

      const isEntDone = (e: any) =>
        e?.active === false ||
        String(e?.status || '').toLowerCase() === 'inactive' ||
        String(e?.status || '').toLowerCase() === 'redeemed' ||
        redeemedIdSet.has(String(e?.id || ''));

      const totalUnits = Math.max(
        1,
        Number(targetOrder.totalUnits || targetOrder.totalItems || matchingEnts.length || 1)
      );
      const totalAmt = Math.max(0, Number(targetOrder.totalAmount || 0));
      const totalComm = Math.max(0, Number(targetOrder.totalCommissionIDR || 0));
      const redeemedEnts = matchingEnts.filter(isEntDone);
      const nextRedeemed = Math.min(totalUnits, redeemedEnts.length);
      const sumRev = redeemedEnts.reduce(
        (s: number, e: any) => s + Math.max(0, Math.round(Number(e?.allocatedRevenue || 0))),
        0
      );
      const sumComm = redeemedEnts.reduce(
        (s: number, e: any) => s + Math.max(0, Math.round(Number(e?.allocatedCommissionIDR || 0))),
        0
      );
      const allDone = nextRedeemed >= totalUnits;
      const nextRecognizedRev = allDone
        ? totalAmt
        : Math.min(totalAmt, sumRev > 0 ? sumRev : Math.round((totalAmt * nextRedeemed) / totalUnits));
      const nextRecognizedComm = allDone
        ? totalComm
        : Math.min(totalComm, sumComm);

      const updatedOrder = {
        ...targetOrder,
        redeemedUnits: nextRedeemed,
        recognizedRevenueIDR: nextRecognizedRev,
        revenueStatus: allDone ? 'redeemed' : nextRedeemed > 0 ? 'partial_redeemed' : 'unearned',
        status: allDone ? 'completed' : nextRedeemed > 0 ? 'partial_redeemed' : 'pending_redeem',
        recognizedCommissionIDR: nextRecognizedComm,
        commissionStatus:
          totalComm <= 0
            ? 'none'
            : allDone
            ? 'payable'
            : nextRedeemed > 0
            ? 'partial_payable'
            : 'pending_redeem',
        lastRedeemedAt: args.posOrderRedeemSync.lastRedeemedAt || nowIso,
        lastRedeemedBy: args.posOrderRedeemSync.lastRedeemedBy || actor.email || 'staff',
        updatedAt: nowIso,
      };
      statements.push(makeStmt('pos_orders', targetOrderId, updatedOrder));
      writtenCollections.add('pos_orders');
    }
  }

  if (Array.isArray(args.extraWrites)) {
    const journalExtras = new Set(['accounting_journals', 'erp_journals']);
    for (const w of args.extraWrites.slice(0, 20)) {
      const col = String(w?.collection || '').trim();
      const id = String(w?.docId || '').trim();
      if (!col || !id || !POS_ATOMIC_ALLOWED_COLLECTIONS.has(col)) continue;
      if (col === 'payouts' && !ACCOUNTING_OR_ABOVE_ROLES.has(actor.role) && !actor.isBoss) {
        continue;
      }
      if (
        journalExtras.has(col) &&
        !ACCOUNTING_OR_ABOVE_ROLES.has(actor.role) &&
        actor.role !== 'counter' &&
        !actor.isBoss
      ) {
        continue;
      }
      if (
        col === 'bookings' &&
        !RESERVATION_OR_ABOVE_ROLES.has(actor.role) &&
        !ACCOUNTING_OR_ABOVE_ROLES.has(actor.role) &&
        !actor.isBoss
      ) {
        continue;
      }
      const payload = { ...(w.data || {}) };
      if (col === 'nfc_transactions') {
        payload.balanceAfter = nextPoints;
        if (args.mode === 'topup') payload.pointsBalanceAfter = nextPoints;
      }
      statements.push(makeStmt(col, id, payload));
      writtenCollections.add(col);
    }
  }

  // Optimistic concurrency guard using the exact same nowIso for JSON updatedAt and SQL updated_at
  const lockRes = await db
    .prepare(
      `UPDATE documents SET data = ?, updated_at = ?
       WHERE collection = 'rfid_wristbands' AND doc_id = ? AND COALESCE(updated_at, '') = ?`
    )
    .bind(JSON.stringify(nextBand), nowIso, bandDocId, prevUpdatedAt)
    .run();
  if ((lockRes as any)?.meta?.changes === 0 || (lockRes as any)?.changes === 0) {
    throw new D1AppError(409, 'conflict', 'Wristband balance changed concurrently. Please tap again.');
  }

  const extraStatements = statements.slice(1);
  if (extraStatements.length > 0) {
    if (typeof db.batch === 'function') {
      await db.batch(extraStatements);
    } else {
      for (const stmt of extraStatements) {
        await stmt.run();
      }
    }
  }

  return {
    success: true,
    bandDocId,
    livePointsBefore: livePoints,
    pointsBalanceAfter: nextPoints,
    walletBalanceAfter: nextWalletIdr,
    writtenCollections: Array.from(writtenCollections),
  };
}

// =============================================================================
// Public Sanitized Guest Kiosk Band Lookup (Single Band Only — Zero PII Leak)
// =============================================================================

function normalizeScanToken(raw: string): string {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[:\-\s]/g, '');
}

function kioskTokensMatch(candidate: unknown, targetRaw: string, targetNorm: string): boolean {
  if (!candidate) return false;
  const s = String(candidate).trim().toUpperCase();
  if (!s) return false;
  if (s === targetRaw) return true;
  const norm = normalizeScanToken(s);
  return Boolean(norm && targetNorm && norm === targetNorm);
}

export async function d1KioskLookupBand(db: D1LikeDatabase, rawQuery: string) {
  await ensureD1Schema(db);
  const cleanRaw = String(rawQuery || '').trim().toUpperCase();
  const cleanNorm = normalizeScanToken(cleanRaw);
  if (!cleanRaw || cleanRaw.length < 2) {
    return { found: false, reason: 'empty_query' };
  }

  const allBands = await rawListCollection(db, { collection: 'rfid_wristbands', limit: 800 });
  // Prefer active/written bands over historical returned records if the same physical UID was reused
  const sortedBands = [...allBands].sort((a: any, b: any) => {
    const aActive = String(a?.status || '').toLowerCase() === 'active' ? 1 : 0;
    const bActive = String(b?.status || '').toLowerCase() === 'active' ? 1 : 0;
    if (aActive !== bActive) return bActive - aActive;
    return String(b?.updatedAt || b?.createdAt || '').localeCompare(
      String(a?.updatedAt || a?.createdAt || '')
    );
  });

  let matchedBand: Record<string, any> | null =
    sortedBands.find((b: any) => {
      const candidates = [
        b.id,
        b.uid,
        b.rfidUid,
        b.physicalUid,
        b.chipUid,
        b.code,
        b.bandCode,
        b.bandBookingId,
        b.gtCode,
        b.bandNumber,
        b.bookingId,
        b.bookingCode,
      ];
      return candidates.some((c) => kioskTokensMatch(c, cleanRaw, cleanNorm));
    }) || null;

  // Check registered Band Stock inventory (settings/nfc_band_inventory) to map bandNumber <-> chipUid
  let registeredBand: Record<string, any> | null = null;
  const invDoc = await rawGetDocument(db, 'settings', 'nfc_band_inventory');
  const invBands: any[] = Array.isArray(invDoc?.bands) ? invDoc.bands : [];
  if (invBands.length > 0) {
    registeredBand =
      invBands.find((rb: any) =>
        [rb.id, rb.uid, rb.chipUid, rb.physicalUid, rb.bandNumber, rb.label, rb.code].some((c) =>
          kioskTokensMatch(c, cleanRaw, cleanNorm)
        )
      ) || null;

    if (!matchedBand && registeredBand) {
      const regKeys = [
        registeredBand.uid,
        registeredBand.chipUid,
        registeredBand.physicalUid,
        registeredBand.id,
        registeredBand.bandNumber,
      ].filter(Boolean);
      matchedBand =
        sortedBands.find((b: any) => {
          const candidates = [b.id, b.uid, b.rfidUid, b.physicalUid, b.chipUid, b.code, b.bandNumber];
          return regKeys.some((rk) => {
            const rkRaw = String(rk).trim().toUpperCase();
            const rkNorm = normalizeScanToken(rkRaw);
            return candidates.some((c) => kioskTokensMatch(c, rkRaw, rkNorm));
          });
        }) || null;
    }
  }

  let matchedBooking: Record<string, any> | null = null;
  if (matchedBand?.bookingId) {
    matchedBooking = await rawGetDocument(db, 'bookings', String(matchedBand.bookingId));
  }

  // Fallback: match directly by booking code/ID or booking's assigned rfidUid
  if (!matchedBooking) {
    const bookings = await rawListCollection(db, { collection: 'bookings', limit: 600 });
    matchedBooking =
      bookings.find((bk: any) => {
        const directFields = [
          bk.id,
          bk.bookingCode,
          bk.code,
          bk.rfidUid,
          bk.bandCode,
          bk.bandBookingId,
          bk.gtCode,
        ];
        if (directFields.some((c) => kioskTokensMatch(c, cleanRaw, cleanNorm))) return true;
        const arrFields = [
          ...(Array.isArray(bk.bandUids) ? bk.bandUids : []),
          ...(Array.isArray(bk.wristbandUids) ? bk.wristbandUids : []),
        ];
        if (arrFields.some((c) => kioskTokensMatch(c, cleanRaw, cleanNorm))) return true;
        if (Array.isArray(bk.nfcBands)) {
          return bk.nfcBands.some((nb: any) =>
            [nb?.uid, nb?.physicalUid, nb?.bandBookingId, nb?.code].some((c) =>
              kioskTokensMatch(c, cleanRaw, cleanNorm)
            )
          );
        }
        return false;
      }) || null;

    if (matchedBooking && !matchedBand) {
      matchedBand =
        sortedBands.find(
          (b: any) =>
            b.bookingId === matchedBooking!.id ||
            (matchedBooking!.bookingCode && b.bookingCode === matchedBooking!.bookingCode)
        ) || null;
    }
  }

  if (!matchedBand && !matchedBooking) {
    if (registeredBand) {
      return {
        found: true,
        bandStatus: 'ready_unassigned',
        bandNumber: registeredBand.bandNumber || registeredBand.label || '',
        guestName: 'Unassigned Wristband',
        bookingCode: '',
        tourTitle: 'No active booking linked to this wristband yet',
        date: '',
        pointsBalance: 0,
        pointsValueIdr: 0,
        items: [],
      };
    }
    return { found: false, reason: 'not_found' };
  }

  // Build clean guest-facing entitlements list (redeemed vs unredeemed)
  const rawEntitlements: any[] = Array.isArray(matchedBand?.entitlements)
    ? matchedBand.entitlements
    : [];

  const items: Array<{
    id: string;
    label: string;
    category: string;
    categoryKey: string;
    isRedeemed: boolean;
    redeemedAt?: string;
    source: 'package' | 'pos_addon';
  }> = [];

  for (const e of rawEntitlements) {
    const name = String(e?.name || e?.label || '').trim();
    if (!name) continue;
    const lower = name.toLowerCase();
    const isPosAddon = e?.source === 'pos_addon';
    const isDepart =
      !isPosAddon &&
      (lower.includes('bali - nusa penida') ||
        lower.includes('bali-nusa penida') ||
        lower.includes('bali → penida') ||
        lower.includes('gate check in sanur'));
    const isReturn =
      !isPosAddon &&
      (lower.includes('nusa penida - bali') ||
        lower.includes('nusa penida-bali') ||
        lower.includes('penida → bali') ||
        lower.includes('gate check out'));

    const entRedeemed = e?.active === false || String(e?.status || '').toLowerCase() === 'inactive' || String(e?.status || '').toLowerCase() === 'redeemed';
    const isRedeemed = isDepart
      ? entRedeemed || matchedBand?.fastboatDepartStatus === 'redeemed'
      : isReturn
      ? entRedeemed || matchedBand?.fastboatReturnStatus === 'redeemed'
      : entRedeemed;

    const qty = Number(e?.quantity || 1);
    items.push({
      id: String(e?.id || `${name}_${items.length}`),
      label: qty > 1 ? `${name} (×${qty})` : name,
      category: String(e?.category || (isDepart || isReturn ? 'Transport' : 'Activity')),
      categoryKey: String(
        e?.categoryKey ||
          (isDepart || isReturn
            ? 'boat'
            : lower.includes('lunch') || lower.includes('meal') || lower.includes('food') || lower.includes('drink') || lower.includes('buffet')
            ? 'fnb'
            : lower.includes('snorkel') || lower.includes('jetski') || lower.includes('banana') || lower.includes('dive')
            ? 'watersport'
            : 'tour')
      ),
      isRedeemed,
      redeemedAt:
        e?.scannedAt ||
        e?.redeemedAt ||
        (isDepart
          ? matchedBand?.fastboatDepartRedeemedAt
          : isReturn
          ? matchedBand?.fastboatReturnRedeemedAt
          : undefined),
      source: isPosAddon ? 'pos_addon' : 'package',
    });
  }

  // If no entitlements array existed on the band, check category_products matching the tour
  if (items.length === 0) {
    const tourTitle = String(matchedBand?.tourTitle || matchedBooking?.tourTitle || '').trim();
    const tourId = String(matchedBand?.tourId || matchedBooking?.tourId || '').trim();
    if (tourId || tourTitle) {
      const catProds = await rawListCollection(db, { collection: 'category_products', limit: 200 });
      const prod = catProds.find(
        (cp: any) =>
          (tourId && cp.id === tourId) ||
          (tourTitle && String(cp.name || '').trim().toLowerCase() === tourTitle.toLowerCase())
      );
      if (prod && Array.isArray(prod.includedItems) && prod.includedItems.length > 0) {
        prod.includedItems.forEach((inc: any, idx: number) => {
          items.push({
            id: `${prod.id}_inc_${idx}`,
            label: String(inc.label || ''),
            category: String(inc.categoryKey || 'Activity'),
            categoryKey: String(inc.categoryKey || 'tour'),
            isRedeemed: false,
            source: 'package',
          });
        });
      }
    }
  }

  const pointsBalance = Math.max(
    0,
    Number(
      matchedBand?.coins ??
        matchedBand?.balance ??
        matchedBand?.pointsBalance ??
        matchedBooking?.pointsBalance ??
        0
    ) || 0
  );

  const guestName = String(
    matchedBand?.guestName ||
      matchedBand?.customerName ||
      matchedBooking?.customerName ||
      matchedBooking?.guestName ||
      'Guest'
  ).trim();

  const bookingCode = String(
    matchedBand?.bandBookingId ||
      matchedBand?.bookingCode ||
      matchedBooking?.bookingCode ||
      matchedBooking?.id ||
      matchedBand?.bookingId ||
      ''
  ).trim();

  const tourTitle = String(
    matchedBand?.tourTitle ||
      matchedBooking?.tourTitle ||
      matchedBooking?.packageName ||
      'Caspla Bali Experience'
  ).trim();

  const date = String(
    matchedBand?.tourDate ||
      matchedBand?.date ||
      matchedBooking?.date ||
      matchedBooking?.tourDate ||
      ''
  ).trim();

  const bandStatus = String(
    matchedBand?.status || (matchedBooking ? 'active' : 'ready_unassigned')
  ).toLowerCase();

  return {
    found: true,
    bandStatus,
    bandNumber: String(matchedBand?.bandNumber || registeredBand?.bandNumber || ''),
    guestName: maskGuestName(guestName),
    bookingCode: bookingCode ? bookingCode.slice(-8).toUpperCase() : '',
    tourTitle,
    date,
    guestsCount: Number(matchedBooking?.guests || matchedBooking?.adults || 1) || 1,
    pointsBalance,
    pointsValueIdr: Math.round(pointsBalance * 1000),
    items,
  };
}

// =============================================================================
// Server-Authoritative Booking Creation & PayPal Payment Confirmation
// =============================================================================

function generateSecureBookingId(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let id = '';
  for (let i = 0; i < 8; i += 1) {
    id += chars[bytes[i] % chars.length];
  }
  return id;
}

function toIntIdr(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.round(num);
}

export async function d1CreatePublicBooking(
  db: D1LikeDatabase,
  actor: D1ActorContext,
  args: {
    tourId: string;
    packageName?: string;
    date: string;
    time?: string;
    adults: number;
    children?: number;
    selectedTransportId?: string | null;
    selectedAddOns?: Array<{ id?: string; name?: string; quantity?: number }>;
    couponCode?: string;
    paymentMethod?: string;
    bookingSource?: string;
    customerId?: string;
    customerData: Record<string, any>;
    bookedItems?: any[];
  }
) {
  await ensureD1Schema(db);
  const tourId = String(args.tourId || '').trim();
  const date = String(args.date || '').trim();
  const adults = Math.floor(Number(args.adults || 0));
  const children = Math.max(0, Math.floor(Number(args.children || 0)));
  const totalPax = adults + children;

  if (!tourId || tourId.length > 128) {
    throw new D1AppError(400, 'invalid-argument', 'Valid tourId is required.');
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new D1AppError(400, 'invalid-argument', 'Valid trip date (YYYY-MM-DD) is required.');
  }
  if (!Number.isFinite(adults) || adults < 1 || totalPax > 100) {
    throw new D1AppError(400, 'invalid-argument', 'Participant count must be between 1 and 100.');
  }

  const email = String(args.customerData?.email || '').trim().toLowerCase();
  const fullName = String(args.customerData?.fullName || '').trim().slice(0, 120);
  if (!fullName || !email || !email.includes('@')) {
    throw new D1AppError(400, 'invalid-argument', 'Guest full name and valid email are required.');
  }

  const tour = await rawGetDocument(db, 'tours', tourId);
  if (!tour) {
    throw new D1AppError(404, 'not-found', 'Selected tour or product was not found.');
  }

  const packages: any[] = Array.isArray(tour.packages) ? tour.packages : [];
  const requestedPkgName = String(args.packageName || '').trim();
  const selectedPkg =
    packages.find(
      (p: any) => String(p?.name || '').trim().toLowerCase() === requestedPkgName.toLowerCase()
    ) ||
    packages[0] ||
    null;

  let unitAdultPrice = toIntIdr(tour.regularPrice ?? tour.price ?? 0);
  let unitChildPrice = toIntIdr(tour.childPrice ?? unitAdultPrice);
  let applicableTier: any = null;
  if (selectedPkg) {
    const tiers: any[] =
      Array.isArray(selectedPkg.tiers) && selectedPkg.tiers.length > 0
        ? selectedPkg.tiers
        : Array.isArray(selectedPkg.pricingTiers)
        ? selectedPkg.pricingTiers
        : [];

    const findTierForCount = (count: number) => {
      if (tiers.length === 0) return null;
      const match = tiers.find((t: any) => {
        const min = Number(t?.minParticipants ?? t?.minPax ?? 1);
        const max = Number(t?.maxParticipants ?? t?.maxPax ?? 999);
        return count >= min && count <= max;
      });
      if (match) return match;
      const firstMin = Number(tiers[0]?.minParticipants ?? tiers[0]?.minPax ?? 0);
      return count < firstMin ? tiers[0] : tiers[tiers.length - 1];
    };

    const adultTier = findTierForCount(adults);
    const childTier = children > 0 ? findTierForCount(children) : adultTier;
    applicableTier = adultTier;

    if (adultTier) {
      unitAdultPrice = toIntIdr(adultTier.adultPrice ?? adultTier.price ?? unitAdultPrice);
      const rawChildPrice =
        childTier?.childPrice ??
        adultTier.childPrice ??
        childTier?.adultPrice ??
        childTier?.price;
      unitChildPrice = rawChildPrice !== undefined ? toIntIdr(rawChildPrice) : unitAdultPrice;
    } else if (selectedPkg.flatAdultPrice || selectedPkg.price) {
      unitAdultPrice = toIntIdr(selectedPkg.flatAdultPrice ?? selectedPkg.price);
      unitChildPrice = toIntIdr(
        selectedPkg.flatChildPrice ?? selectedPkg.childPrice ?? unitAdultPrice
      );
    }
  }

  // Canonical single-IDR base pricing matching Checkout.tsx (separate adult & child rates)
  const packageTotal = Math.round(unitAdultPrice * adults + unitChildPrice * children);

  // Authoritative transport lookup
  let selectedTransport: Record<string, any> | null = null;
  let transportTotal = 0;
  const transportId = String(args.selectedTransportId || '').trim();
  if (transportId) {
    const tourTransports: any[] = Array.isArray(tour.transportOptions) ? tour.transportOptions : [];
    let tDoc = tourTransports.find((t: any) => String(t?.id || '') === transportId) || null;
    if (!tDoc) {
      tDoc = await rawGetDocument(db, 'globalTransports', transportId);
    }
    if (tDoc) {
      const tType = String(tDoc.type || 'pickup');
      const tPriceType = String(tDoc.priceType || 'flat');
      const tPrice = tType === 'meet' ? 0 : toIntIdr(tDoc.price ?? tDoc.priceIdr ?? 0);
      transportTotal = tType === 'meet' ? 0 : tPriceType === 'per_person' ? tPrice * totalPax : tPrice;
      selectedTransport = {
        id: String(tDoc.id || transportId),
        name: String(tDoc.name || '').slice(0, 120),
        type: tType,
        price: tPrice,
        priceType: tPriceType,
        carType: String(tDoc.carType || '').slice(0, 80),
      };
    }
  }

  // Authoritative add-on lookup
  const tourAddOns: any[] = Array.isArray(tour.addOns) ? tour.addOns : [];
  const requestedAddOns = Array.isArray(args.selectedAddOns) ? args.selectedAddOns.slice(0, 20) : [];
  const normalizedAddOns: Array<{ id: string; name: string; price: number; quantity: number }> = [];
  let addOnsTotal = 0;
  for (const reqAo of requestedAddOns) {
    const aoId = String(reqAo?.id || '').trim();
    const qty = Math.floor(Number(reqAo?.quantity || 0));
    if (!aoId || qty <= 0 || qty > 50) continue;
    let aoDoc = tourAddOns.find((a: any) => String(a?.id || '') === aoId) || null;
    if (!aoDoc) {
      aoDoc =
        (await rawGetDocument(db, 'globalAddOns', aoId)) ||
        (await rawGetDocument(db, 'merchandise', aoId));
    }
    if (!aoDoc) continue;
    const price = toIntIdr(aoDoc.price ?? aoDoc.priceIdr ?? aoDoc.regularPrice ?? 0);
    normalizedAddOns.push({
      id: String(aoDoc.id || aoId),
      name: String(aoDoc.name || aoDoc.title || 'Add-On').slice(0, 120),
      price,
      quantity: qty,
    });
    addOnsTotal += price * qty;
  }

  const grossBeforeDiscount = packageTotal + transportTotal + addOnsTotal;

  // Authoritative agent discount vs coupon (matches Checkout.tsx: apply to packageTotal, do not stack)
  let agentDiscount = 0;
  let appliedCouponCode = '';
  let couponDiscount = 0;

  if (isAgentActor(actor)) {
    const scope = await resolveAgentScope(db, actor);
    const agentDocs = await rawListCollection(db, { collection: 'agents', limit: 300 });
    const matchedAgent = agentDocs.find(
      (a: any) =>
        a.id === actor.uid ||
        scope.agentIds.has(String(a.id || '')) ||
        (scope.cleanEmail && String(a.email || '').trim().toLowerCase() === scope.cleanEmail)
    );
    const ratePct = Math.max(
      0,
      Math.min(100, Number(matchedAgent?.commissionRatePct ?? matchedAgent?.discountRate ?? 0))
    );
    if (ratePct > 0) {
      agentDiscount = Math.round((packageTotal * ratePct) / 100);
    }
  }

  const rawCoupon = String(args.couponCode || '').trim().toUpperCase();
  if (agentDiscount === 0 && rawCoupon) {
    const coupons = await rawListCollection(db, { collection: 'coupons', limit: 300 });
    const match = coupons.find(
      (c: any) =>
        String(c?.code || '').trim().toUpperCase() === rawCoupon &&
        c?.isActive !== false &&
        String(c?.status || 'active').toLowerCase() !== 'inactive'
    );
    if (match) {
      const expiresAt = match.expiryDate || match.expiresAt;
      const notExpired = !expiresAt || new Date(String(expiresAt)).getTime() >= Date.now() - 86400000;
      const minSpend = toIntIdr(match.minBookingValue || match.minSpend || match.minAmount || 0);
      if (notExpired && packageTotal >= minSpend) {
        const dType = String(match.discountType || match.type || 'percentage').toLowerCase();
        const dVal = Number(match.discountValue ?? match.value ?? match.discount ?? 0);
        if (dVal > 0) {
          let computed =
            dType === 'fixed' || dType === 'amount'
              ? Math.min(packageTotal, Math.round(dVal))
              : Math.min(packageTotal, Math.round((packageTotal * Math.min(dVal, 100)) / 100));
          const maxCap = toIntIdr(match.maxDiscount ?? match.maxDiscountIDR ?? 0);
          if (maxCap > 0) {
            computed = Math.min(computed, maxCap);
          }
          couponDiscount = computed;
          appliedCouponCode = rawCoupon;
        }
      }
    }
  }

  const grandTotal = Math.max(0, grossBeforeDiscount - couponDiscount - agentDiscount);
  const nowIso = new Date().toISOString();
  const bookingId = generateSecureBookingId();
  const allowedMethods = new Set(['bank_transfer', 'pay_on_arrival', 'agent_invoice', 'card', 'qris']);
  const paymentMethod = allowedMethods.has(String(args.paymentMethod || ''))
    ? String(args.paymentMethod)
    : 'bank_transfer';

  const cleanCustomerData = {
    fullName,
    email,
    phone: String(args.customerData?.phone || '').trim().slice(0, 40),
    nationality: String(args.customerData?.nationality || args.customerData?.country || '').trim().slice(0, 80),
    country: String(args.customerData?.country || args.customerData?.nationality || '').trim().slice(0, 80),
    pickupAddress: String(args.customerData?.pickupAddress || '').trim().slice(0, 300),
    specialRequirements: String(args.customerData?.specialRequirements || '').trim().slice(0, 600),
  };

  const cleanItemId = tourId.replace(/^(activity_|meal_|rental_|merch_|merchandise_)/, '');
  const resolvedPkgName = String(selectedPkg?.name || requestedPkgName || 'Standard').slice(0, 120);
  const primaryLineItem = {
    id: `tour_${cleanItemId}`,
    itemId: cleanItemId,
    category: 'tour',
    title: String(tour.title || 'Booked Experience'),
    packageName: resolvedPkgName,
    quantity: Math.max(1, totalPax),
    unitPrice: unitAdultPrice,
    subtotal: packageTotal,
    cogsIDR: Math.max(0, Number(tour.cogsIDR || 0)),
    date,
    timeSlot: String(args.time || '').slice(0, 40),
  };

  const addOnLineItems = normalizedAddOns.map((ao) => ({
    id: `merchandise_${ao.id}`,
    itemId: ao.id,
    category: 'merchandise',
    title: ao.name,
    quantity: ao.quantity,
    unitPrice: ao.price,
    subtotal: ao.price * ao.quantity,
    date,
    timeSlot: String(args.time || '').slice(0, 40),
  }));

  const bookingDoc: Record<string, any> = {
    id: bookingId,
    customerId: String(args.customerId || '').slice(0, 80) || undefined,
    tourId,
    tourTitle: String(tour.title || 'Booked Experience'),
    userId: actor.authenticated && actor.uid ? actor.uid : 'anonymous',
    supplierId: tour.supplierId || null,
    supplierName: String(tour.supplierName || tour.vendor || tour.businessName || ''),
    supplierEmail: String(tour.supplierEmail || tour.vendorEmail || ''),
    customerData: cleanCustomerData,
    date,
    participants: { adults, children },
    time: String(args.time || '').slice(0, 40),
    timeSlot: String(args.time || '').slice(0, 40),
    packageName: resolvedPkgName,
    bookedItems: [primaryLineItem, ...addOnLineItems],
    selectedTransport,
    transportTotal,
    selectedAddOns: normalizedAddOns,
    totalAmount: grandTotal,
    netAmount: grandTotal,
    paidAmount: 0,
    couponCode: appliedCouponCode,
    discountAmount: couponDiscount,
    agentDiscount,
    bookedBy:
      actor.authenticated && actor.uid
        ? {
            uid: actor.uid,
            name: actor.displayName || fullName,
            email: actor.email || email,
            role: actor.role,
          }
        : {
            uid: 'anonymous',
            name: fullName,
            email,
            role: 'customer',
          },
    status: 'pending',
    bookingSource: isAgentActor(actor) ? 'Agent - Direct' : 'Direct Website',
    paymentId: null,
    paymentMethod,
    paymentStatus: 'pending',
    payoutStatus: 'pending',
    serverPriced: true,
    pricingBreakdown: {
      adultRate: unitAdultPrice,
      childRate: unitChildPrice,
      packageTotal,
      transportTotal,
      addOnsTotal,
    },
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  // Reserve slot capacity server-side so public guest checkout succeeds without client inventory writes (R-1)
  const tourMaxCap = Math.max(0, Math.floor(Number(tour.maxCapacity ?? tour.slotCapacity ?? 0)));
  if (tourMaxCap > 0) {
    const reserveRes = await d1ReserveInventory(db, {
      tourId,
      date,
      quantity: totalPax,
      defaultMaxCapacity: tourMaxCap,
    });
    if (!reserveRes.success) {
      throw new D1AppError(
        409,
        'insufficient-capacity',
        reserveRes.error || `Only ${reserveRes.remainingSlots ?? 0} spots remaining for this date.`
      );
    }
  }

  await rawUpsertDocument(db, 'bookings', bookingId, bookingDoc, false);

  return {
    id: bookingId,
    booking: bookingDoc,
    totalAmount: grandTotal,
    netAmount: grandTotal,
  };
}

export async function d1MarkBookingPaidFromVerifiedPayment(
  db: D1LikeDatabase,
  bookingId: string,
  paymentMeta: {
    paymentId: string;
    paymentMethod: string;
    verifiedAmount?: number;
    verifiedCurrency?: string;
    customId?: string;
  }
) {
  await ensureD1Schema(db);
  const cleanPaymentId = String(paymentMeta.paymentId || '').trim();
  if (!cleanPaymentId) {
    throw new D1AppError(400, 'invalid-argument', 'Missing verified paymentId.');
  }

  const existing = await rawGetDocument(db, 'bookings', bookingId);
  if (!existing) {
    throw new D1AppError(404, 'not-found', 'Booking not found.');
  }
  if (String(existing.paymentStatus || '').toLowerCase() === 'paid') {
    throw new D1AppError(409, 'conflict', 'This booking is already marked as paid.');
  }
  if (!paymentMeta.customId || String(paymentMeta.customId).trim() !== bookingId) {
    throw new D1AppError(400, 'payment-mismatch', 'Payment reference must match this booking.');
  }

  const expectedAmount = Number(existing.totalAmount || 0);
  if (paymentMeta.verifiedAmount === undefined || !Number.isFinite(paymentMeta.verifiedAmount) || paymentMeta.verifiedAmount <= 0) {
    throw new D1AppError(400, 'amount-mismatch', 'Verified payment amount must be positive.');
  }
  const currency = String(paymentMeta.verifiedCurrency || 'IDR').toUpperCase();
  if (currency !== 'IDR') {
    throw new D1AppError(400, 'unsupported-currency', 'Only IDR-denominated payments can settle bookings automatically.');
  }
  if (Math.abs(paymentMeta.verifiedAmount - expectedAmount) > 1) {
    throw new D1AppError(400, 'amount-mismatch', 'Verified payment amount does not match booking total.');
  }

  const nowIso = new Date().toISOString();
  // Enforce single-use paymentId consumption via PRIMARY KEY constraint
  try {
    await db
      .prepare(
        `INSERT INTO consumed_payments (payment_id, booking_id, provider, amount, currency, consumed_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .bind(
        cleanPaymentId,
        bookingId,
        String(paymentMeta.paymentMethod || 'paypal'),
        Number(paymentMeta.verifiedAmount ?? expectedAmount),
        String(paymentMeta.verifiedCurrency || 'IDR').toUpperCase(),
        nowIso
      )
      .run();
  } catch {
    throw new D1AppError(409, 'payment-replayed', 'This payment order has already been applied to a booking.');
  }

  const updated = {
    ...existing,
    id: bookingId,
    userId: (existing as any).userId as string | undefined,
    status: 'confirmed',
    paymentStatus: 'paid',
    paymentMethod: paymentMeta.paymentMethod,
    paymentId: cleanPaymentId,
    paidAmount: expectedAmount,
    paymentVerifiedAt: nowIso,
    paymentVerifiedMeta: {
      verifiedAmount: paymentMeta.verifiedAmount ?? null,
      verifiedCurrency: paymentMeta.verifiedCurrency ?? null,
    },
    updatedAt: nowIso,
  };
  await rawUpsertDocument(db, 'bookings', bookingId, updated, false);
  return updated;
}


