import { TRPCError } from '@trpc/server';
import { and, asc, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  db,
  finishCurrentAttendanceManually,
  generateUniqueHashCode,
  getAttendanceScheduleStatus,
  getTodayChinaStartIso,
  syncAutoProcessedRequests,
} from '../../db';
import { attendanceRequests, nameOptions } from '../../db/schema';
import {
  clearAttempts,
  createAdminSession,
  generateDeviceToken,
  hashToken,
  isHashLookupRateLimited,
  isRateLimited,
  recordFailedAttempt,
  revokeAdminSession,
  timingSafeEqualHex,
  verifyAdminPasscode,
} from '../../utils/auth';
import { adminProcedure, publicProcedure, router } from '../init';

const MAX_NAME_LENGTH = 50;
const MAX_NOTE_LENGTH = 500;
const MAX_BATCH_NAMES = 200;

function escapeLikePattern(input: string): string {
  return input.replace(/[\\%_]/g, '\\$&');
}

export const appRouter = router({
  names: router({
    list: publicProcedure.query(() => {
      const rows = db
        .select({
          id: nameOptions.id,
          name: nameOptions.name,
          sortOrder: nameOptions.sortOrder,
          isPermanent: nameOptions.isPermanent,
          permanentAt: nameOptions.permanentAt,
        })
        .from(nameOptions)
        .orderBy(asc(nameOptions.sortOrder), asc(nameOptions.id))
        .all();

      return rows.map((row) => ({
        id: row.id,
        name: row.name,
        sortOrder: row.sortOrder,
        isPermanent: Boolean(row.isPermanent),
        permanentAt: row.permanentAt,
      }));
    }),

    add: adminProcedure
      .input(
        z.object({
          names: z.array(z.string()).min(1).max(MAX_BATCH_NAMES),
        }),
      )
      .mutation(({ input }) => {
        const cleaned = Array.from(
          new Set(
            input.names
              .map((item) => item.trim())
              .filter((item) => item.length > 0 && item.length <= MAX_NAME_LENGTH),
          ),
        );

        if (cleaned.length === 0) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: `请输入有效的名字（1~${MAX_NAME_LENGTH}个字符）`,
          });
        }

        const maxOrderRow = db
          .select({ maxOrder: sql<number>`COALESCE(MAX(${nameOptions.sortOrder}), 0)` })
          .from(nameOptions)
          .get();

        let nextOrder = (maxOrderRow?.maxOrder ?? 0) + 1;
        const now = new Date().toISOString();
        let addedCount = 0;

        db.transaction((tx) => {
          for (const item of cleaned) {
            const res = tx
              .insert(nameOptions)
              .values({ name: item, sortOrder: nextOrder, createdAt: now })
              .onConflictDoNothing({ target: nameOptions.name })
              .run();
            if (res.changes > 0) {
              addedCount += 1;
              nextOrder += 1;
            }
          }
        });

        const rows = db
          .select({
            id: nameOptions.id,
            name: nameOptions.name,
            sortOrder: nameOptions.sortOrder,
            isPermanent: nameOptions.isPermanent,
            permanentAt: nameOptions.permanentAt,
          })
          .from(nameOptions)
          .orderBy(asc(nameOptions.sortOrder), asc(nameOptions.id))
          .all();

        const names = rows.map((row) => ({
          id: row.id,
          name: row.name,
          sortOrder: row.sortOrder,
          isPermanent: Boolean(row.isPermanent),
          permanentAt: row.permanentAt,
        }));

        return { addedCount, names };
      }),

    importJson: adminProcedure
      .input(
        z.object({
          items: z
            .array(
              z.object({
                name: z
                  .string()
                  .trim()
                  .min(1, '名字不能为空')
                  .max(MAX_NAME_LENGTH, `名字长度不能超过 ${MAX_NAME_LENGTH} 个字符`),
                isPermanent: z.boolean().optional().default(false),
              }),
            )
            .min(1, '请至少提供 1 个有效成员')
            .max(MAX_BATCH_NAMES, `单次最多导入 ${MAX_BATCH_NAMES} 个成员`),
        }),
      )
      .mutation(({ input }) => {
        const deduped = new Map<string, { name: string; isPermanent: boolean }>();
        for (const entry of input.items) {
          const existing = deduped.get(entry.name);
          if (!existing) {
            deduped.set(entry.name, { name: entry.name, isPermanent: entry.isPermanent });
          } else if (entry.isPermanent && !existing.isPermanent) {
            existing.isPermanent = true;
          }
        }

        const uniqueItems = Array.from(deduped.values());
        const maxOrderRow = db
          .select({ maxOrder: sql<number>`COALESCE(MAX(${nameOptions.sortOrder}), 0)` })
          .from(nameOptions)
          .get();

        let nextOrder = (maxOrderRow?.maxOrder ?? 0) + 1;
        const now = new Date().toISOString();
        let addedCount = 0;

        db.transaction((tx) => {
          for (const item of uniqueItems) {
            const res = tx
              .insert(nameOptions)
              .values({
                name: item.name,
                sortOrder: nextOrder,
                isPermanent: item.isPermanent ? 1 : 0,
                permanentAt: item.isPermanent ? now : null,
                createdAt: now,
              })
              .onConflictDoNothing({ target: nameOptions.name })
              .run();
            if (res.changes > 0) {
              addedCount += 1;
              nextOrder += 1;
            }
          }
        });

        const skippedCount = uniqueItems.length - addedCount;

        const rows = db
          .select({
            id: nameOptions.id,
            name: nameOptions.name,
            sortOrder: nameOptions.sortOrder,
            isPermanent: nameOptions.isPermanent,
            permanentAt: nameOptions.permanentAt,
          })
          .from(nameOptions)
          .orderBy(asc(nameOptions.sortOrder), asc(nameOptions.id))
          .all();

        const names = rows.map((row) => ({
          id: row.id,
          name: row.name,
          sortOrder: row.sortOrder,
          isPermanent: Boolean(row.isPermanent),
          permanentAt: row.permanentAt,
        }));

        return { addedCount, skippedCount, names };
      }),

    rename: adminProcedure
      .input(
        z.object({
          id: z.number().int().positive(),
          name: z
            .string()
            .trim()
            .min(1, '名字不能为空')
            .max(MAX_NAME_LENGTH, `名字长度不能超过 ${MAX_NAME_LENGTH} 个字符`),
        }),
      )
      .mutation(({ input }) => {
        const duplicate = db
          .select({ id: nameOptions.id })
          .from(nameOptions)
          .where(and(eq(nameOptions.name, input.name), ne(nameOptions.id, input.id)))
          .get();

        if (duplicate) {
          throw new TRPCError({
            code: 'CONFLICT',
            message: '该名字已存在',
          });
        }

        const info = db
          .update(nameOptions)
          .set({ name: input.name })
          .where(eq(nameOptions.id, input.id))
          .run();

        if (info.changes === 0) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: '未找到该名单选项',
          });
        }

        const row = db
          .select({
            id: nameOptions.id,
            name: nameOptions.name,
            sortOrder: nameOptions.sortOrder,
            isPermanent: nameOptions.isPermanent,
            permanentAt: nameOptions.permanentAt,
          })
          .from(nameOptions)
          .where(eq(nameOptions.id, input.id))
          .get();

        if (!row) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: '未找到该名单选项',
          });
        }

        return {
          option: {
            id: row.id,
            name: row.name,
            sortOrder: row.sortOrder,
            isPermanent: Boolean(row.isPermanent),
            permanentAt: row.permanentAt,
          },
        };
      }),

    setPermanent: adminProcedure
      .input(
        z.object({
          id: z.number().int().positive(),
          isPermanent: z.boolean(),
        }),
      )
      .mutation(({ input }) => {
        const permanentAt = input.isPermanent ? new Date().toISOString() : null;
        const info = db
          .update(nameOptions)
          .set({
            isPermanent: input.isPermanent ? 1 : 0,
            permanentAt,
          })
          .where(eq(nameOptions.id, input.id))
          .run();

        if (info.changes === 0) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: '未找到该名单选项',
          });
        }

        const row = db
          .select({
            id: nameOptions.id,
            name: nameOptions.name,
            sortOrder: nameOptions.sortOrder,
            isPermanent: nameOptions.isPermanent,
            permanentAt: nameOptions.permanentAt,
          })
          .from(nameOptions)
          .where(eq(nameOptions.id, input.id))
          .get();

        if (!row) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: '未找到该名单选项',
          });
        }

        return {
          option: {
            id: row.id,
            name: row.name,
            sortOrder: row.sortOrder,
            isPermanent: Boolean(row.isPermanent),
            permanentAt: row.permanentAt,
          },
        };
      }),

    delete: adminProcedure
      .input(z.object({ id: z.number().int().positive() }))
      .mutation(({ input }) => {
        const info = db
          .delete(nameOptions)
          .where(eq(nameOptions.id, input.id))
          .run();

        if (info.changes === 0) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: '未找到该名单选项',
          });
        }

        return { ok: true };
      }),
  }),

  requests: router({
    scheduleStatus: publicProcedure.query(() => {
      syncAutoProcessedRequests();
      return getAttendanceScheduleStatus();
    }),

    finishToday: adminProcedure.mutation(() => {
      const result = finishCurrentAttendanceManually();
      return result;
    }),

    checkPending: publicProcedure
      .input(z.object({ name: z.string() }))
      .query(({ input }) => {
        const trimmed = input.name.trim();
        if (!trimmed || trimmed.length > MAX_NAME_LENGTH) {
          return { hasPending: false, isPermanent: false, reason: null as 'permanent' | 'pending' | null };
        }

        syncAutoProcessedRequests();

        const permanentRow = db
          .select({ id: nameOptions.id })
          .from(nameOptions)
          .where(and(eq(nameOptions.name, trimmed), eq(nameOptions.isPermanent, 1)))
          .get();

        if (permanentRow) {
          return {
            hasPending: false,
            isPermanent: true,
            reason: 'permanent' as 'permanent' | 'pending' | null,
          };
        }

        const existingPending = db
          .select({ id: attendanceRequests.id })
          .from(attendanceRequests)
          .where(
            and(
              eq(attendanceRequests.name, trimmed),
              eq(attendanceRequests.status, 'pending'),
            ),
          )
          .get();

        const hasPending = Boolean(existingPending);
        return {
          hasPending,
          isPermanent: false,
          reason: (hasPending ? 'pending' : null) as 'permanent' | 'pending' | null,
        };
      }),

    submit: publicProcedure
      .input(
        z.object({
          name: z
            .string()
            .trim()
            .min(1, '请先选择或输入你的名字')
            .max(MAX_NAME_LENGTH, `名字长度不能超过 ${MAX_NAME_LENGTH} 个字符`),
          note: z
            .string()
            .trim()
            .max(MAX_NOTE_LENGTH, `备注长度不能超过 ${MAX_NOTE_LENGTH} 个字符`)
            .optional()
            .default(''),
        }),
      )
      .mutation(({ input, ctx }) => {
        syncAutoProcessedRequests();

        const permanentRow = db
          .select({ id: nameOptions.id })
          .from(nameOptions)
          .where(and(eq(nameOptions.name, input.name), eq(nameOptions.isPermanent, 1)))
          .get();

        if (permanentRow) {
          throw new TRPCError({
            code: 'CONFLICT',
            message: '该同学已申请常驻考勤',
          });
        }

        const existingPending = db
          .select({ id: attendanceRequests.id })
          .from(attendanceRequests)
          .where(
            and(
              eq(attendanceRequests.name, input.name),
              eq(attendanceRequests.status, 'pending'),
            ),
          )
          .get();

        if (existingPending) {
          throw new TRPCError({
            code: 'CONFLICT',
            message: '该同学今天已申请考勤',
          });
        }

        let deviceToken = ctx.deviceToken;
        if (!deviceToken) {
          deviceToken = generateDeviceToken();
          ctx.setDeviceTokenCookie(deviceToken);
        }
        const ownerTokenHash = hashToken(deviceToken);
        const createdAt = new Date().toISOString();

        // If this student has a withdrawn record in the current attendance cycle, overwrite it
        const existingWithdrawn = db
          .select({ id: attendanceRequests.id })
          .from(attendanceRequests)
          .where(
            and(
              eq(attendanceRequests.name, input.name),
              eq(attendanceRequests.status, 'withdrawn'),
            ),
          )
          .orderBy(desc(attendanceRequests.createdAt), desc(attendanceRequests.id))
          .get();

        if (existingWithdrawn) {
          const updated = db
            .update(attendanceRequests)
            .set({
              ownerTokenHash,
              note: input.note,
              status: 'pending',
              createdAt,
            })
            .where(eq(attendanceRequests.id, existingWithdrawn.id))
            .returning({
              id: attendanceRequests.id,
              hashCode: attendanceRequests.hashCode,
              name: attendanceRequests.name,
              note: attendanceRequests.note,
              status: attendanceRequests.status,
              createdAt: attendanceRequests.createdAt,
            })
            .get();

          return { request: updated };
        }

        const hashCode = generateUniqueHashCode();
        const inserted = db
          .insert(attendanceRequests)
          .values({
            hashCode,
            ownerTokenHash,
            name: input.name,
            note: input.note,
            status: 'pending',
            createdAt,
          })
          .returning({
            id: attendanceRequests.id,
            hashCode: attendanceRequests.hashCode,
            name: attendanceRequests.name,
            note: attendanceRequests.note,
            status: attendanceRequests.status,
            createdAt: attendanceRequests.createdAt,
          })
          .get();

        return { request: inserted };
      }),

    byHashes: publicProcedure
      .input(
        z.object({
          hashes: z
            .array(
              z
                .string()
                .trim()
                .transform((value) => value.toUpperCase())
                .refine((value) => /^[0-9A-F]{6}$/.test(value), '无效的记录码'),
            )
            .max(100),
        }),
      )
      .query(({ input, ctx }) => {
        if (isHashLookupRateLimited(ctx.clientIp)) {
          throw new TRPCError({
            code: 'TOO_MANY_REQUESTS',
            message: '查询过于频繁，请稍后再试',
          });
        }

        const uniqueHashes = Array.from(new Set(input.hashes));
        if (uniqueHashes.length === 0) {
          return { requests: [] };
        }

        syncAutoProcessedRequests();

        const rows = db
          .select({
            id: attendanceRequests.id,
            hashCode: attendanceRequests.hashCode,
            ownerTokenHash: attendanceRequests.ownerTokenHash,
            name: attendanceRequests.name,
            note: attendanceRequests.note,
            status: attendanceRequests.status,
            createdAt: attendanceRequests.createdAt,
          })
          .from(attendanceRequests)
          .where(inArray(attendanceRequests.hashCode, uniqueHashes))
          .orderBy(desc(attendanceRequests.createdAt), desc(attendanceRequests.id))
          .all();

        const requests = rows.map((row) => ({
          id: row.id,
          hashCode: row.hashCode,
          name: row.name,
          note: row.note,
          status: row.status,
          createdAt: row.createdAt,
          canWithdraw:
            row.status === 'pending' &&
            (ctx.isAdmin ||
              Boolean(
                ctx.deviceTokenHash &&
                  row.ownerTokenHash &&
                  timingSafeEqualHex(ctx.deviceTokenHash, row.ownerTokenHash),
              )),
        }));

        return { requests };
      }),

    withdraw: publicProcedure
      .input(
        z.object({
          hashCode: z
            .string()
            .trim()
            .transform((value) => value.replace(/^#/, '').toUpperCase())
            .refine((value) => /^[0-9A-F]{6}$/.test(value), '无效的记录码'),
        }),
      )
      .mutation(({ input, ctx }) => {
        if (!ctx.isCsrfSafe) {
          throw new TRPCError({
            code: 'FORBIDDEN',
            message: '非法请求来源，已拒绝撤回操作',
          });
        }

        syncAutoProcessedRequests();

        const record = db
          .select({
            id: attendanceRequests.id,
            hashCode: attendanceRequests.hashCode,
            status: attendanceRequests.status,
            ownerTokenHash: attendanceRequests.ownerTokenHash,
          })
          .from(attendanceRequests)
          .where(eq(attendanceRequests.hashCode, input.hashCode))
          .get();

        if (!record) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: '未找到该考勤记录',
          });
        }

        const isOwner = Boolean(
          ctx.deviceTokenHash &&
            record.ownerTokenHash &&
            timingSafeEqualHex(ctx.deviceTokenHash, record.ownerTokenHash),
        );

        if (!ctx.isAdmin && !isOwner) {
          throw new TRPCError({
            code: 'UNAUTHORIZED',
            message: '鉴权失败，仅允许提交该记录的设备或管理员撤回',
          });
        }

        if (record.status === 'completed') {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: '该考勤申请已生效，无法撤回',
          });
        }

        if (record.status !== 'pending') {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: '该考勤申请已撤回',
          });
        }

        const info = db
          .update(attendanceRequests)
          .set({ status: 'withdrawn' })
          .where(
            and(
              eq(attendanceRequests.id, record.id),
              eq(attendanceRequests.status, 'pending'),
            ),
          )
          .run();

        if (info.changes === 0) {
          throw new TRPCError({
            code: 'CONFLICT',
            message: '该记录状态已变更，请刷新后重试',
          });
        }

        return { ok: true, hashCode: record.hashCode };
      }),

    list: adminProcedure
      .input(
        z
          .object({
            q: z.string().max(100).optional().default(''),
          })
          .optional()
          .default({ q: '' }),
      )
      .query(({ input }) => {
        syncAutoProcessedRequests();

        const trimmed = input.q.trim();
        const hashQuery = trimmed.replace(/^#/, '').toUpperCase();
        const whereCondition = trimmed
          ? (() => {
              const pattern = `%${escapeLikePattern(trimmed)}%`;
              const upperPattern = `%${escapeLikePattern(hashQuery)}%`;
              return sql`(${attendanceRequests.name} LIKE ${pattern} ESCAPE '\\' OR ${attendanceRequests.note} LIKE ${pattern} ESCAPE '\\' OR ${attendanceRequests.hashCode} LIKE ${upperPattern} ESCAPE '\\')`;
            })()
          : undefined;

        const requests = db
          .select({
            id: attendanceRequests.id,
            hashCode: attendanceRequests.hashCode,
            name: attendanceRequests.name,
            note: attendanceRequests.note,
            status: attendanceRequests.status,
            createdAt: attendanceRequests.createdAt,
          })
          .from(attendanceRequests)
          .where(whereCondition)
          .orderBy(
            sql`CASE ${attendanceRequests.status} WHEN 'pending' THEN 1 WHEN 'withdrawn' THEN 2 ELSE 3 END ASC`,
            desc(attendanceRequests.createdAt),
            desc(attendanceRequests.id),
          )
          .all();

        const permanentWhere = trimmed
          ? (() => {
              const pattern = `%${escapeLikePattern(trimmed)}%`;
              return and(
                eq(nameOptions.isPermanent, 1),
                sql`${nameOptions.name} LIKE ${pattern} ESCAPE '\\'`,
              );
            })()
          : eq(nameOptions.isPermanent, 1);

        const permanentMembers = db
          .select({
            id: nameOptions.id,
            name: nameOptions.name,
            permanentAt: nameOptions.permanentAt,
          })
          .from(nameOptions)
          .where(permanentWhere)
          .orderBy(desc(nameOptions.permanentAt), asc(nameOptions.sortOrder), asc(nameOptions.id))
          .all();

        const todayStart = getTodayChinaStartIso();
        const statsRow = db
          .select({
            total: sql<number>`COUNT(*)`,
            today: sql<number>`COALESCE(SUM(CASE WHEN ${attendanceRequests.createdAt} >= ${todayStart} THEN 1 ELSE 0 END), 0)`,
          })
          .from(attendanceRequests)
          .get();

        return {
          permanentMembers,
          requests,
          stats: {
            total: statsRow?.total ?? 0,
            today: statsRow?.today ?? 0,
          },
          schedule: getAttendanceScheduleStatus(),
        };
      }),

    delete: adminProcedure
      .input(z.object({ id: z.number().int().positive() }))
      .mutation(({ input }) => {
        const info = db
          .delete(attendanceRequests)
          .where(eq(attendanceRequests.id, input.id))
          .run();

        if (info.changes === 0) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: '未找到该考勤请求',
          });
        }

        return { ok: true };
      }),
  }),

  admin: router({
    login: publicProcedure
      .input(
        z.object({
          password: z.string().min(1, '请输入管理密码').max(128),
        }),
      )
      .mutation(({ input, ctx }) => {
        if (isRateLimited(ctx.clientIp)) {
          throw new TRPCError({
            code: 'TOO_MANY_REQUESTS',
            message: '尝试次数过多，请稍后再试',
          });
        }

        if (!verifyAdminPasscode(input.password)) {
          recordFailedAttempt(ctx.clientIp);
          throw new TRPCError({
            code: 'UNAUTHORIZED',
            message: '密码错误，请重试',
          });
        }

        clearAttempts(ctx.clientIp);
        return createAdminSession();
      }),

    session: adminProcedure.query(() => {
      return { authenticated: true };
    }),

    logout: adminProcedure.mutation(({ ctx }) => {
      revokeAdminSession(ctx.token);
      return { ok: true };
    }),
  }),
});

export type AppRouter = typeof appRouter;
