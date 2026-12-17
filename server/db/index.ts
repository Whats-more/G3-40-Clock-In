import { and, eq, lte } from 'drizzle-orm';
import { drizzle, type DrizzleD1Database } from 'drizzle-orm/d1';
import { hashPassword, randomHex } from '../utils/crypto';
import * as schema from './schema';

export type AppDb = DrizzleD1Database<typeof schema>;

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

function getChinaDatePartsFromUtcDay(
  utcYear: number,
  utcMonthZero: number,
  utcDay: number,
): ChinaDateParts {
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

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS attendance_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    hash_code TEXT NOT NULL UNIQUE,
    owner_token_hash TEXT,
    name TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed', 'withdrawn', 'withdrawn_expired')),
    created_at TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_requests_hash_code ON attendance_requests (hash_code)`,
  `CREATE INDEX IF NOT EXISTS idx_requests_created_at ON attendance_requests (created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_requests_name ON attendance_requests (name)`,
  `CREATE TABLE IF NOT EXISTS name_options (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    sort_order INTEGER NOT NULL DEFAULT 0,
    is_permanent INTEGER NOT NULL DEFAULT 0,
    permanent_at TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS admin_sessions (
    token_hash TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_expires ON admin_sessions (expires_at)`,
  `CREATE TABLE IF NOT EXISTS app_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
];

const initializedD1Instances = new WeakMap<object, Promise<void>>();

async function ensureD1Ready(d1: D1Database): Promise<void> {
  const existing = initializedD1Instances.get(d1 as unknown as object);
  if (existing) {
    return existing;
  }

  const initPromise = (async () => {
    await d1.batch(SCHEMA_STATEMENTS.map((stmt) => d1.prepare(stmt)));

    const existingPasswordRow = await d1
      .prepare(`SELECT value FROM app_meta WHERE key = ? LIMIT 1`)
      .bind('admin_password_hash')
      .first<{ value: string }>();

    if (!existingPasswordRow) {
      const initialPasscode = ['1', '2', '3', '4', '5', '6'].join('');
      const hashed = await hashPassword(initialPasscode);
      await d1
        .prepare(`INSERT OR IGNORE INTO app_meta (key, value) VALUES (?, ?)`)
        .bind('admin_password_hash', hashed)
        .run();
    }
  })().catch((err) => {
    initializedD1Instances.delete(d1 as unknown as object);
    throw err;
  });

  initializedD1Instances.set(d1 as unknown as object, initPromise);
  return initPromise;
}

interface BetterSqliteStatementLike {
  reader: boolean;
  all: (...params: unknown[]) => unknown[];
  get: (...params: unknown[]) => unknown;
  run: (...params: unknown[]) => { changes: number; lastInsertRowid: number | bigint };
  raw: (toggle?: boolean) => BetterSqliteStatementLike;
  columns: () => Array<{ name: string }>;
}

interface BetterSqliteDbLike {
  pragma: (sql: string) => unknown;
  exec: (sql: string) => unknown;
  prepare: (sql: string) => BetterSqliteStatementLike;
  transaction: <T>(fn: () => T) => () => T;
}

const globalForLocalD1 = globalThis as unknown as {
  __attendanceLocalD1Promise?: Promise<D1Database>;
};

async function createLocalNodeD1Shim(): Promise<D1Database> {
  const fsModName = ['node', 'fs'].join(':');
  const pathModName = ['node', 'path'].join(':');
  const sqliteModName = ['better', 'sqlite3'].join('-');

  const [fsMod, pathMod, sqliteMod] = await Promise.all([
    import(/* @vite-ignore */ fsModName) as Promise<{
      mkdirSync: (dir: string, opts?: { recursive?: boolean }) => void;
    }>,
    import(/* @vite-ignore */ pathModName) as Promise<{
      resolve: (...segments: string[]) => string;
      join: (...segments: string[]) => string;
    }>,
    import(/* @vite-ignore */ sqliteModName) as Promise<{
      default: new (filename: string) => BetterSqliteDbLike;
    }>,
  ]);

  const dataDir = pathMod.resolve(process.cwd(), 'data');
  fsMod.mkdirSync(dataDir, { recursive: true });
  const dbPath = pathMod.join(dataDir, 'attendance.db');

  const sqlite = new sqliteMod.default(dbPath);
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('foreign_keys = ON');

  interface InternalBoundStatement {
    query: string;
    params: unknown[];
    executeForBatch: () => D1Result<Record<string, unknown>>;
  }

  function makeMeta(changes: number, lastRowId: number, rowsRead: number): D1Result['meta'] {
    return {
      duration: 0,
      size_after: 0,
      rows_read: rowsRead,
      rows_written: changes,
      last_row_id: lastRowId,
      changed_db: changes > 0,
      changes,
    };
  }

  function normalizeParam(value: unknown): unknown {
    if (value === undefined) return null;
    if (typeof value === 'boolean') return value ? 1 : 0;
    return value;
  }

  function createPrepared(query: string, boundParams: unknown[] = []): D1PreparedStatement {
    const execAll = (): D1Result<Record<string, unknown>> => {
      const stmt = sqlite.prepare(query);
      if (stmt.reader) {
        const rows = stmt.all(...boundParams) as Record<string, unknown>[];
        return {
          success: true,
          results: rows,
          meta: makeMeta(0, 0, rows.length),
        };
      }
      const info = stmt.run(...boundParams);
      return {
        success: true,
        results: [],
        meta: makeMeta(info.changes, Number(info.lastInsertRowid), 0),
      };
    };

    const prepared: D1PreparedStatement & Partial<InternalBoundStatement> = {
      query,
      params: boundParams,
      executeForBatch: execAll,
      bind(...values: unknown[]) {
        return createPrepared(query, values.map(normalizeParam));
      },
      async first<T = unknown>(colName?: string): Promise<T | null> {
        const stmt = sqlite.prepare(query);
        const row = (stmt.get(...boundParams) as Record<string, unknown> | undefined) ?? null;
        if (row === null) return null;
        if (colName !== undefined) {
          return ((row[colName] as T | undefined) ?? null) as T | null;
        }
        return row as T;
      },
      async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
        const stmt = sqlite.prepare(query);
        if (stmt.reader) {
          const rows = stmt.all(...boundParams) as T[];
          return {
            success: true,
            results: rows,
            meta: makeMeta(0, 0, rows.length),
          };
        }
        const info = stmt.run(...boundParams);
        return {
          success: true,
          results: [] as T[],
          meta: makeMeta(info.changes, Number(info.lastInsertRowid), 0),
        };
      },
      async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
        return execAll() as D1Result<T>;
      },
      raw: (async (options?: { columnNames?: boolean }) => {
        const stmt = sqlite.prepare(query);
        if (!stmt.reader) {
          stmt.run(...boundParams);
          return [];
        }
        const rows = stmt.raw(true).all(...boundParams) as unknown[][];
        if (options?.columnNames) {
          const colNames = stmt.columns().map((c) => c.name);
          return [colNames, ...rows];
        }
        return rows;
      }) as D1PreparedStatement['raw'],
    };

    return prepared;
  }

  const d1Shim = {
    prepare(query: string): D1PreparedStatement {
      return createPrepared(query);
    },
    async batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
      const runTx = sqlite.transaction(() => {
        return statements.map((stmt) => {
          const internal = stmt as unknown as InternalBoundStatement;
          return internal.executeForBatch() as D1Result<T>;
        });
      });
      return runTx();
    },
    async exec(query: string): Promise<D1ExecResult> {
      sqlite.exec(query);
      return { count: 1, duration: 0 };
    },
    async dump(): Promise<ArrayBuffer> {
      return new ArrayBuffer(0);
    },
    withSession() {
      return d1Shim;
    },
  } as unknown as D1Database;

  return d1Shim;
}

async function getLocalNodeD1(): Promise<D1Database> {
  if (!globalForLocalD1.__attendanceLocalD1Promise) {
    globalForLocalD1.__attendanceLocalD1Promise = createLocalNodeD1Shim().catch((err) => {
      globalForLocalD1.__attendanceLocalD1Promise = undefined;
      throw err;
    });
  }
  return globalForLocalD1.__attendanceLocalD1Promise;
}

export async function resolveAppDb(d1Binding?: D1Database): Promise<AppDb> {
  let targetD1 = d1Binding;

  if (!targetD1) {
    const isCloudflareRuntime =
      typeof navigator !== 'undefined' && navigator.userAgent === 'Cloudflare-Workers';
    if (isCloudflareRuntime) {
      throw new Error(
        'Cloudflare D1 binding "DB" is missing. Please configure [[d1_databases]] binding = "DB" in wrangler.toml or Cloudflare Pages settings.',
      );
    }
    targetD1 = await getLocalNodeD1();
  }

  await ensureD1Ready(targetD1);
  return drizzle(targetD1, { schema });
}

export async function generateUniqueHashCode(db: AppDb): Promise<string> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const candidate = randomHex(3).toUpperCase();
    const existing = await db
      .select({ id: schema.attendanceRequests.id })
      .from(schema.attendanceRequests)
      .where(eq(schema.attendanceRequests.hashCode, candidate))
      .get();
    if (!existing) {
      return candidate;
    }
  }
  throw new Error('Failed to generate unique 6-character hash code');
}

export async function getManualFinishIsoForCycle(
  db: AppDb,
  cycleDateKey: string,
): Promise<string | null> {
  const row = await db
    .select({ value: schema.appMeta.value })
    .from(schema.appMeta)
    .where(eq(schema.appMeta.key, `${MANUAL_FINISH_KEY_PREFIX}${cycleDateKey}`))
    .get();
  return row?.value ?? null;
}

export async function getAttendanceScheduleStatus(
  db: AppDb,
  nowMs = Date.now(),
): Promise<AttendanceScheduleStatus> {
  const { cycleDate, nextCycleDate, cycle1845Ms } = getAttendanceCycleParts(nowMs);
  const manualFinishedAt = await getManualFinishIsoForCycle(db, cycleDate.dateKey);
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

export async function finishCurrentAttendanceManually(
  db: AppDb,
  nowMs = Date.now(),
): Promise<{
  alreadyFinished: boolean;
  updatedCount: number;
  schedule: AttendanceScheduleStatus;
}> {
  await syncAutoProcessedRequests(db, nowMs);

  const { cycleDate } = getAttendanceCycleParts(nowMs);
  const metaKey = `${MANUAL_FINISH_KEY_PREFIX}${cycleDate.dateKey}`;
  const existing = await getManualFinishIsoForCycle(db, cycleDate.dateKey);

  if (existing) {
    return {
      alreadyFinished: true,
      updatedCount: 0,
      schedule: await getAttendanceScheduleStatus(db, nowMs),
    };
  }

  const nowIso = new Date(nowMs).toISOString();

  const [, completedRes] = await db.batch([
    db
      .insert(schema.appMeta)
      .values({ key: metaKey, value: nowIso })
      .onConflictDoNothing({ target: schema.appMeta.key }),
    db
      .update(schema.attendanceRequests)
      .set({ status: 'completed' })
      .where(
        and(
          eq(schema.attendanceRequests.status, 'pending'),
          lte(schema.attendanceRequests.createdAt, nowIso),
        ),
      ),
    db
      .update(schema.attendanceRequests)
      .set({ status: 'withdrawn_expired' })
      .where(
        and(
          eq(schema.attendanceRequests.status, 'withdrawn'),
          lte(schema.attendanceRequests.createdAt, nowIso),
        ),
      ),
  ]);

  const updatedCount = completedRes?.meta?.changes ?? 0;

  return {
    alreadyFinished: false,
    updatedCount,
    schedule: await getAttendanceScheduleStatus(db, nowMs),
  };
}

export async function syncAutoProcessedRequests(db: AppDb, nowMs = Date.now()): Promise<void> {
  const { cycleDate, prevCycleDate, prevCycle2130Iso } = getAttendanceCycleParts(nowMs);
  const [currentManualIso, prevManualIso] = await Promise.all([
    getManualFinishIsoForCycle(db, cycleDate.dateKey),
    getManualFinishIsoForCycle(db, prevCycleDate.dateKey),
  ]);

  const effectiveCutoffIso = currentManualIso ?? prevManualIso ?? prevCycle2130Iso;

  await db.batch([
    db
      .update(schema.attendanceRequests)
      .set({ status: 'completed' })
      .where(
        and(
          eq(schema.attendanceRequests.status, 'pending'),
          lte(schema.attendanceRequests.createdAt, effectiveCutoffIso),
        ),
      ),
    db
      .update(schema.attendanceRequests)
      .set({ status: 'withdrawn_expired' })
      .where(
        and(
          eq(schema.attendanceRequests.status, 'withdrawn'),
          lte(schema.attendanceRequests.createdAt, effectiveCutoffIso),
        ),
      ),
  ]);
}
