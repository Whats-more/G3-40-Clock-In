import Database from 'better-sqlite3';
import crypto from 'crypto';
import { and, eq, lte } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import fs from 'fs';
import path from 'path';
import * as schema from './schema';

const CHINA_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const MANUAL_FINISH_KEY_PREFIX = 'manual_finish:';

export interface ChinaDateParts {
  year: number;
  month: number;
  day: number;
  dateKey: string;
}

export interface AttendanceScheduleStatus {
  cycleDateKey: string;
  targetMonth: number;
  targetDay: number;
  manuallyFinished: boolean;
  manualFinishedAt: string | null;
  manualFinishedTime: string | null;
  isBefore1845: boolean;
}

function getChinaDatePartsFromUtcDay(utcYear: number, utcMonthZero: number, utcDay: number): ChinaDateParts {
  const normalized = new Date(Date.UTC(utcYear, utcMonthZero, utcDay));
  const year = normalized.getUTCFullYear();
  const month = normalized.getUTCMonth() + 1;
  const day = normalized.getUTCDate();
  const dateKey = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return { year, month, day, dateKey };
}

function chinaDateTimeToMs(parts: ChinaDateParts, hour: number, minute: number): number {
  return Date.UTC(parts.year, parts.month - 1, parts.day, hour, minute, 0, 0) - CHINA_OFFSET_MS;
}

export function formatChinaHHMM(isoString: string): string {
  const ms = Date.parse(isoString);
  if (Number.isNaN(ms)) return '--:--';
  const cn = new Date(ms + CHINA_OFFSET_MS);
  const hh = String(cn.getUTCHours()).padStart(2, '0');
  const mm = String(cn.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function getAttendanceCycleParts(nowMs = Date.now()): {
  cycleDate: ChinaDateParts;
  prevCycleDate: ChinaDateParts;
  nextCycleDate: ChinaDateParts;
  cycle1845Ms: number;
  prevCycle2130Iso: string;
} {
  const cnNow = new Date(nowMs + CHINA_OFFSET_MS);
  const y = cnNow.getUTCFullYear();
  const m = cnNow.getUTCMonth();
  const d = cnNow.getUTCDate();

  const today = getChinaDatePartsFromUtcDay(y, m, d);
  const today2130Ms = chinaDateTimeToMs(today, 21, 30);

  const dayOffset = nowMs >= today2130Ms ? 1 : 0;
  const cycleDate = getChinaDatePartsFromUtcDay(y, m, d + dayOffset);
  const prevCycleDate = getChinaDatePartsFromUtcDay(y, m, d + dayOffset - 1);
  const nextCycleDate = getChinaDatePartsFromUtcDay(y, m, d + dayOffset + 1);

  return {
    cycleDate,
    prevCycleDate,
    nextCycleDate,
    cycle1845Ms: chinaDateTimeToMs(cycleDate, 18, 45),
    prevCycle2130Iso: new Date(chinaDateTimeToMs(prevCycleDate, 21, 30)).toISOString(),
  };
}

export function getTodayChinaStartIso(nowMs = Date.now()): string {
  const cnNow = new Date(nowMs + CHINA_OFFSET_MS);
  const cnMidnightAsUtc = Date.UTC(
    cnNow.getUTCFullYear(),
    cnNow.getUTCMonth(),
    cnNow.getUTCDate(),
    0,
    0,
    0,
    0,
  );
  return new Date(cnMidnightAsUtc - CHINA_OFFSET_MS).toISOString();
}

export function getLatestChina2130CutoffIso(nowMs = Date.now()): string {
  const cnNow = new Date(nowMs + CHINA_OFFSET_MS);
  const today2130AsUtc = Date.UTC(
    cnNow.getUTCFullYear(),
    cnNow.getUTCMonth(),
    cnNow.getUTCDate(),
    21,
    30,
    0,
    0,
  );
  const today2130Ms = today2130AsUtc - CHINA_OFFSET_MS;
  if (nowMs >= today2130Ms) {
    return new Date(today2130Ms).toISOString();
  }
  return new Date(today2130Ms - DAY_MS).toISOString();
}

function hashInitialPasscode(passcode: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(passcode, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

interface DbSingleton {
  sqlite: Database.Database;
  db: ReturnType<typeof drizzle<typeof schema>>;
  timerStarted: boolean;
}

const globalForDb = globalThis as unknown as { __attendanceDb?: DbSingleton };

export function generateUniqueHashCode(sqliteConn: Database.Database = sqlite): string {
  const existsStmt = sqliteConn.prepare(
    `SELECT 1 FROM attendance_requests WHERE hash_code = ? LIMIT 1`,
  );
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const candidate = crypto.randomBytes(3).toString('hex').toUpperCase();
    if (!existsStmt.get(candidate)) {
      return candidate;
    }
  }
  throw new Error('Failed to generate unique 6-character hash code');
}

function createDbSingleton(): DbSingleton {
  const dataDir = path.resolve(process.cwd(), 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const dbPath = path.join(dataDir, 'attendance.db');

  const sqlite = new Database(dbPath);
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('foreign_keys = ON');

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS attendance_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      hash_code TEXT NOT NULL UNIQUE,
      owner_token_hash TEXT,
      name TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed', 'withdrawn', 'withdrawn_expired')),
      created_at TEXT NOT NULL
    );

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
  `);

  // Safely migrate pre-existing attendance_requests tables that predate hash_code / owner_token_hash / withdrawn statuses
  const tableColumns = sqlite
    .prepare(`PRAGMA table_info(attendance_requests)`)
    .all() as Array<{ name: string }>;

  if (!tableColumns.some((col) => col.name === 'hash_code')) {
    sqlite.exec(`ALTER TABLE attendance_requests ADD COLUMN hash_code TEXT`);
  }

  if (!tableColumns.some((col) => col.name === 'owner_token_hash')) {
    sqlite.exec(`ALTER TABLE attendance_requests ADD COLUMN owner_token_hash TEXT`);
  }

  const rowsMissingHash = sqlite
    .prepare(`SELECT id FROM attendance_requests WHERE hash_code IS NULL OR hash_code = ''`)
    .all() as Array<{ id: number }>;

  if (rowsMissingHash.length > 0) {
    const updateHashStmt = sqlite.prepare(
      `UPDATE attendance_requests SET hash_code = ? WHERE id = ?`,
    );
    const backfillTx = sqlite.transaction((rows: Array<{ id: number }>) => {
      for (const row of rows) {
        const code = generateUniqueHashCode(sqlite);
        updateHashStmt.run(code, row.id);
      }
    });
    backfillTx(rowsMissingHash);
  }

  // Rebuild attendance_requests if existing CHECK constraint does not allow withdrawn/withdrawn_expired
  const tableDdlRow = sqlite
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'attendance_requests'`)
    .get() as { sql?: string } | undefined;

  if (tableDdlRow?.sql && !tableDdlRow.sql.includes('withdrawn_expired')) {
    const rebuildTx = sqlite.transaction(() => {
      sqlite.exec(`
        CREATE TABLE attendance_requests_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          hash_code TEXT NOT NULL UNIQUE,
          owner_token_hash TEXT,
          name TEXT NOT NULL,
          note TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed', 'withdrawn', 'withdrawn_expired')),
          created_at TEXT NOT NULL
        );

        INSERT INTO attendance_requests_new (id, hash_code, owner_token_hash, name, note, status, created_at)
        SELECT id, hash_code, owner_token_hash, name, note, status, created_at
        FROM attendance_requests;

        DROP TABLE attendance_requests;
        ALTER TABLE attendance_requests_new RENAME TO attendance_requests;
      `);
    });
    rebuildTx();
  }

  sqlite.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_requests_hash_code
      ON attendance_requests (hash_code);

    CREATE INDEX IF NOT EXISTS idx_requests_created_at
      ON attendance_requests (created_at DESC);

    CREATE INDEX IF NOT EXISTS idx_requests_name
      ON attendance_requests (name);
  `);

  // Safely migrate pre-existing name_options tables for permanent attendance columns
  const nameOptionColumns = sqlite
    .prepare(`PRAGMA table_info(name_options)`)
    .all() as Array<{ name: string }>;

  if (!nameOptionColumns.some((col) => col.name === 'is_permanent')) {
    sqlite.exec(`ALTER TABLE name_options ADD COLUMN is_permanent INTEGER NOT NULL DEFAULT 0`);
  }

  if (!nameOptionColumns.some((col) => col.name === 'permanent_at')) {
    sqlite.exec(`ALTER TABLE name_options ADD COLUMN permanent_at TEXT`);
  }

  const existingPasswordRow = sqlite
    .prepare(`SELECT value FROM app_meta WHERE key = ?`)
    .get('admin_password_hash') as { value: string } | undefined;

  if (!existingPasswordRow) {
    const initialPasscode = ['1', '2', '3', '4', '5', '6'].join('');
    sqlite
      .prepare(`INSERT INTO app_meta (key, value) VALUES (?, ?)`)
      .run('admin_password_hash', hashInitialPasscode(initialPasscode));
  }

  const db = drizzle(sqlite, { schema });

  const singleton: DbSingleton = { sqlite, db, timerStarted: false };
  return singleton;
}

const instance = globalForDb.__attendanceDb ?? createDbSingleton();
globalForDb.__attendanceDb = instance;

export const sqlite = instance.sqlite;
export const db = instance.db;

export function getManualFinishIsoForCycle(cycleDateKey: string): string | null {
  const row = db
    .select({ value: schema.appMeta.value })
    .from(schema.appMeta)
    .where(eq(schema.appMeta.key, `${MANUAL_FINISH_KEY_PREFIX}${cycleDateKey}`))
    .get();
  return row?.value ?? null;
}

export function getAttendanceScheduleStatus(nowMs = Date.now()): AttendanceScheduleStatus {
  const { cycleDate, nextCycleDate, cycle1845Ms } = getAttendanceCycleParts(nowMs);
  const manualFinishedAt = getManualFinishIsoForCycle(cycleDate.dateKey);
  const manuallyFinished = Boolean(manualFinishedAt);
  const target = manuallyFinished ? nextCycleDate : cycleDate;

  return {
    cycleDateKey: cycleDate.dateKey,
    targetMonth: target.month,
    targetDay: target.day,
    manuallyFinished,
    manualFinishedAt,
    manualFinishedTime: manualFinishedAt ? formatChinaHHMM(manualFinishedAt) : null,
    isBefore1845: nowMs < cycle1845Ms,
  };
}

export function finishCurrentAttendanceManually(nowMs = Date.now()): {
  alreadyFinished: boolean;
  updatedCount: number;
  schedule: AttendanceScheduleStatus;
} {
  syncAutoProcessedRequests(nowMs);

  const { cycleDate } = getAttendanceCycleParts(nowMs);
  const metaKey = `${MANUAL_FINISH_KEY_PREFIX}${cycleDate.dateKey}`;
  const existing = getManualFinishIsoForCycle(cycleDate.dateKey);

  if (existing) {
    return {
      alreadyFinished: true,
      updatedCount: 0,
      schedule: getAttendanceScheduleStatus(nowMs),
    };
  }

  const nowIso = new Date(nowMs).toISOString();
  let updatedCount = 0;

  db.transaction((tx) => {
    tx.insert(schema.appMeta)
      .values({ key: metaKey, value: nowIso })
      .onConflictDoNothing({ target: schema.appMeta.key })
      .run();

    const completedRes = tx
      .update(schema.attendanceRequests)
      .set({ status: 'completed' })
      .where(
        and(
          eq(schema.attendanceRequests.status, 'pending'),
          lte(schema.attendanceRequests.createdAt, nowIso),
        ),
      )
      .run();

    tx.update(schema.attendanceRequests)
      .set({ status: 'withdrawn_expired' })
      .where(
        and(
          eq(schema.attendanceRequests.status, 'withdrawn'),
          lte(schema.attendanceRequests.createdAt, nowIso),
        ),
      )
      .run();

    updatedCount = completedRes.changes;
  });

  return {
    alreadyFinished: false,
    updatedCount,
    schedule: getAttendanceScheduleStatus(nowMs),
  };
}

export function syncAutoProcessedRequests(nowMs = Date.now()): void {
  const { cycleDate, prevCycleDate, prevCycle2130Iso } = getAttendanceCycleParts(nowMs);
  const currentManualIso = getManualFinishIsoForCycle(cycleDate.dateKey);
  const prevManualIso = getManualFinishIsoForCycle(prevCycleDate.dateKey);

  // If the current cycle was already manually closed, keep its manual close timestamp
  // so no later requests (which belong to the next day) are auto-completed at 21:30.
  // Otherwise, only auto-complete up to the previous cycle's effective close (either
  // its manual finish time if manually closed, or its 21:30 auto-cutoff).
  const effectiveCutoffIso = currentManualIso ?? prevManualIso ?? prevCycle2130Iso;

  db.update(schema.attendanceRequests)
    .set({ status: 'completed' })
    .where(
      and(
        eq(schema.attendanceRequests.status, 'pending'),
        lte(schema.attendanceRequests.createdAt, effectiveCutoffIso),
      ),
    )
    .run();

  db.update(schema.attendanceRequests)
    .set({ status: 'withdrawn_expired' })
    .where(
      and(
        eq(schema.attendanceRequests.status, 'withdrawn'),
        lte(schema.attendanceRequests.createdAt, effectiveCutoffIso),
      ),
    )
    .run();
}

if (!instance.timerStarted) {
  instance.timerStarted = true;
  syncAutoProcessedRequests();
  const timer = setInterval(() => {
    try {
      syncAutoProcessedRequests();
    } catch (error) {
      console.error('Auto-process sync failed:', error);
    }
  }, 60 * 1000);
  timer.unref();
}
