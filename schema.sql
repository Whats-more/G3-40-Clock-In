-- Cloudflare D1 initialization schema for attendance-app
-- Run remotely: npx wrangler d1 execute attendance-db --remote --file=./schema.sql
-- Run locally:  npx wrangler d1 execute attendance-db --local --file=./schema.sql

CREATE TABLE IF NOT EXISTS attendance_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  hash_code TEXT NOT NULL UNIQUE,
  owner_token_hash TEXT,
  name TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed', 'withdrawn', 'withdrawn_expired')),
  created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_requests_hash_code
  ON attendance_requests (hash_code);

CREATE INDEX IF NOT EXISTS idx_requests_created_at
  ON attendance_requests (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_requests_name
  ON attendance_requests (name);

CREATE TABLE IF NOT EXISTS name_options (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_permanent INTEGER NOT NULL DEFAULT 0,
  permanent_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS admin_sessions (
  token_hash TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_expires
  ON admin_sessions (expires_at);

CREATE TABLE IF NOT EXISTS app_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
