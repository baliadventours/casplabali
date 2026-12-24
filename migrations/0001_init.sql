-- ============================================================================
-- Caspla Bali Group — Cloudflare D1 (SQLite) Initial Schema
-- Run via:
--   npx wrangler d1 execute casplabali-db --remote --file=./migrations/0001_init.sql
-- ============================================================================

CREATE TABLE IF NOT EXISTS documents (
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
);

CREATE INDEX IF NOT EXISTS idx_docs_col_status ON documents (collection, status);
CREATE INDEX IF NOT EXISTS idx_docs_col_user_id ON documents (collection, user_id);
CREATE INDEX IF NOT EXISTS idx_docs_col_email ON documents (collection, email);
CREATE INDEX IF NOT EXISTS idx_docs_col_booking_id ON documents (collection, booking_id);
CREATE INDEX IF NOT EXISTS idx_docs_col_date ON documents (collection, date);
CREATE INDEX IF NOT EXISTS idx_docs_col_code ON documents (collection, code);
CREATE INDEX IF NOT EXISTS idx_docs_col_chat_id ON documents (collection, chat_id);
CREATE INDEX IF NOT EXISTS idx_docs_col_slug ON documents (collection, slug);
CREATE INDEX IF NOT EXISTS idx_docs_col_updated_at ON documents (collection, updated_at);

CREATE TABLE IF NOT EXISTS auth_accounts (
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
);

CREATE INDEX IF NOT EXISTS idx_auth_accounts_email ON auth_accounts (email);

CREATE TABLE IF NOT EXISTS auth_sessions (
  token_hash TEXT PRIMARY KEY,
  uid TEXT NOT NULL,
  email TEXT NOT NULL,
  display_name TEXT NOT NULL,
  photo_url TEXT,
  role TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_auth_sessions_uid ON auth_sessions (uid);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_expires ON auth_sessions (expires_at);

CREATE TABLE IF NOT EXISTS auth_reset_tokens (
  token_hash TEXT PRIMARY KEY,
  uid TEXT NOT NULL,
  email TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_auth_reset_email ON auth_reset_tokens (email);

CREATE TABLE IF NOT EXISTS uploads (
  doc_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  mimetype TEXT NOT NULL,
  size INTEGER NOT NULL,
  r2_key TEXT,
  blob_data BLOB,
  created_at TEXT NOT NULL
);
