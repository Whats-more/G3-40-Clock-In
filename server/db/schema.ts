import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

export const ATTENDANCE_STATUSES = [
  'pending',
  'completed',
  'withdrawn',
  'withdrawn_expired',
] as const;

export type AttendanceStatus = (typeof ATTENDANCE_STATUSES)[number];

export const attendanceRequests = sqliteTable(
  'attendance_requests',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    hashCode: text('hash_code').notNull(),
    ownerTokenHash: text('owner_token_hash'),
    name: text('name').notNull(),
    note: text('note').notNull().default(''),
    status: text('status', { enum: ATTENDANCE_STATUSES })
      .notNull()
      .default('pending'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('idx_requests_hash_code').on(table.hashCode),
    index('idx_requests_created_at').on(table.createdAt),
    index('idx_requests_name').on(table.name),
  ],
);

export const nameOptions = sqliteTable('name_options', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull().unique(),
  sortOrder: integer('sort_order').notNull().default(0),
  isPermanent: integer('is_permanent').notNull().default(0),
  permanentAt: text('permanent_at'),
  createdAt: text('created_at').notNull(),
});

export const adminSessions = sqliteTable(
  'admin_sessions',
  {
    tokenHash: text('token_hash').primaryKey(),
    createdAt: integer('created_at').notNull(),
    expiresAt: integer('expires_at').notNull(),
  },
  (table) => [index('idx_sessions_expires').on(table.expiresAt)],
);

export const appMeta = sqliteTable('app_meta', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
});

export type AttendanceRequestRow = typeof attendanceRequests.$inferSelect;
export type NameOptionRow = typeof nameOptions.$inferSelect;
