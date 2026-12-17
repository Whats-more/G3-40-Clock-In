import { TRPCError } from '@trpc/server';
import { and, asc, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  finishCurrentAttendanceManually,
  generateUniqueHashCode,
  getAttendanceScheduleStatus,
  getTodayChinaStartIso,
  syncAutoProcessedRequests,
  type AppDb,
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
  verifyAdminPasscode,
} from '../../utils/auth';
import { timingSafeEqualHex } from '../../utils/crypto';
import { adminProcedure, publicProcedure, router } from '../init';

const MAX_NAME_LENGTH = 50;
const MAX_NOTE_LENGTH = 500;
const MAX_BATCH_NAMES = 200;
const D1_BATCH_CHUNK_SIZE = 50;

function escapeLikePattern(input: string): string {
  return input.replace(/[\\%_]/g, '\\$&');
}

async function listNameOptions(db: AppDb) {
  const rows = await db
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
}

export const appRouter = router({
  names: router({
    list: publicProcedure.query(async ({ ctx }) => {
      return listNameOptions(ctx.db);
    }),

    add: adminProcedure
      .input(
        z.object({
          names: z.array(z.string()).min(1).max(MAX_BATCH_NAMES),
        }),
      )
      .mutation(async ({ input, ctx }) => {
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

        const maxOrderRow = await ctx.db
          .select({ maxOrder: sql<number>`COALESCE(MAX(${nameOptions.sortOrder}), 0)` })
          .from(nameOptions)
          .get();

        let nextOrder = (maxOrderRow?.maxOrder ?? 0) + 1;
        const now = new Date().toISOString();
        let addedCount = 0;

        for (let offset = 0; offset < cleaned.length; offset += D1_BATCH_CHUNK_SIZE) {
          const chunk = cleaned.slice(offset, offset + D1_BATCH_CHUNK_SIZE);
          const queries = chunk.map((item) => {
            const order = nextOrder;
            nextOrder += 1;
            return ctx.db
              .insert(nameOptions)
              .values({ name: item, sortOrder: order, createdAt: now })
              .onConflictDoNothing({ target: nameOptions.name });
          });

          if (queries.length > 0) {
            const results = await ctx.db.batch(queries as [(typeof queries)[0], ...typeof queries]);
            for (const res of results) {
              if ((res.meta?.changes ?? 0) > 0) {
                addedCount += 1;
              }
            }
          }
        }

        const names = await listNameOptions(ctx.db);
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
      .mutation(async ({ input, ctx }) => {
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
        const maxOrderRow = await ctx.db
          .select({ maxOrder: sql<number>`COALESCE(MAX(${nameOptions.sortOrder}), 0)` })
          .from(nameOptions)
          .get();

        let nextOrder = (maxOrderRow?.maxOrder ?? 0) + 1;
        const now = new Date().toISOString();
        let addedCount = 0;

        for (let offset = 0; offset < uniqueItems.length; offset += D1_BATCH_CHUNK_SIZE) {
          const chunk = uniqueItems.slice(offset, offset + D1_BATCH_CHUNK_SIZE);
          const queries = chunk.map((item) => {
            const order = nextOrder;
            nextOrder += 1;
            return ctx.db
              .insert(nameOptions)
              .values({
                name: item.name,
                sortOrder: order,
                isPermanent: item.isPermanent ? 1 : 0,
                permanentAt: item.isPermanent ? now : null,
                createdAt: now,
              })
              .onConflictDoNothing({ target: nameOptions.name });
          });

          if (queries.length > 0) {
            const results = await ctx.db.batch(queries as [(typeof queries)[0], ...typeof queries]);
            for (const res of results) {
              if ((res.meta?.changes ?? 0) > 0) {
                addedCount += 1;
              }
            }
          }
        }

        const skippedCount = uniqueItems.length - addedCount;
        const names = await listNameOptions(ctx.db);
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
      .mutation(async ({ input, ctx }) => {
        const duplicate = await ctx.db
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

        const info = await ctx.db
          .update(nameOptions)
          .set({ name: input.name })
          .where(eq(nameOptions.id, input.id))
          .run();

        if ((info.meta?.changes ?? 0) === 0) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: '未找到该名单选项',
          });
        }

        const row = await ctx.db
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
      .mutation(async ({ input, ctx }) => {
        const permanentAt = input.isPermanent ? new Date().toISOString() : null;
        const info = await ctx.db
          .update(nameOptions)
          .set({
            isPermanent: input.isPermanent ? 1 : 0,
            permanentAt,
          })
          .where(eq(nameOptions.id, input.id))
          .run();

        if ((info.meta?.changes ?? 0) === 0) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: '未找到该名单选项',
          });
        }

        const row = await ctx.db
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
      .mutation(async ({ input, ctx }) => {
        const info = await ctx.db
          .delete(nameOptions)
          .where(eq(nameOptions.id, input.id))
          .run();

        if ((info.meta?.changes ?? 0) === 0) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: '未找到该名单选项',
          });
        }

        return { ok: true };
      }),
  }),

  requests: router({
    scheduleStatus: publicProcedure.query(async ({ ctx }) => {
      await syncAutoProcessedRequests(ctx.db);
      return getAttendanceScheduleStatus(ctx.db);
    }),

    finishToday: adminProcedure.mutation(async ({ ctx }) => {
      return finishCurrentAttendanceManually(ctx.db);
    }),

    checkPending: publicProcedure
      .input(z.object({ name: z.string() }))
      .query(async ({ input, ctx }) => {
        const trimmed = input.name.trim();
        if (!trimmed || trimmed.length > MAX_NAME_LENGTH) {
          return {
            hasPending: false,
            isPermanent: false,
            reason: null as 'permanent' | 'pending' | null,
          };
        }

        await syncAutoProcessedRequests(ctx.db);

        const permanentRow = await ctx.db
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

        const existingPending = await ctx.db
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
      .mutation(async ({ input, ctx }) => {
        await syncAutoProcessedRequests(ctx.db);

        const permanentRow = await ctx.db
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

        const existingPending = await ctx.db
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
        const ownerTokenHash = await hashToken(deviceToken);
        const createdAt = new Date().toISOString();

        // If this student has a withdrawn record in the current attendance cycle, overwrite it
        const existingWithdrawn = await ctx.db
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
          const updated = await ctx.db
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

        const hashCode = await generateUniqueHashCode(ctx.db);
        const inserted = await ctx.db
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
      .query(async ({ input, ctx }) => {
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

        await syncAutoProcessedRequests(ctx.db);

        const rows = await ctx.db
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
      .mutation(async ({ input, ctx }) => {
        if (!ctx.isCsrfSafe) {
          throw new TRPCError({
            code: 'FORBIDDEN',
            message: '非法请求来源，已拒绝撤回操作',
          });
        }

        await syncAutoProcessedRequests(ctx.db);

        const record = await ctx.db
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

        const info = await ctx.db
          .update(attendanceRequests)
          .set({ status: 'withdrawn' })
          .where(
            and(
              eq(attendanceRequests.id, record.id),
              eq(attendanceRequests.status, 'pending'),
            ),
          )
          .run();

        if ((info.meta?.changes ?? 0) === 0) {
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
      .query(async ({ input, ctx }) => {
        await syncAutoProcessedRequests(ctx.db);

        const trimmed = input.q.trim();
        const hashQuery = trimmed.replace(/^#/, '').toUpperCase();
        const whereCondition = trimmed
          ? (() => {
              const pattern = `%${escapeLikePattern(trimmed)}%`;
              const upperPattern = `%${escapeLikePattern(hashQuery)}%`;
              return sql`(${attendanceRequests.name} LIKE ${pattern} ESCAPE '\\' OR ${attendanceRequests.note} LIKE ${pattern} ESCAPE '\\' OR ${attendanceRequests.hashCode} LIKE ${upperPattern} ESCAPE '\\')`;
            })()
          : undefined;

        const permanentWhere = trimmed
          ? (() => {
              const pattern = `%${escapeLikePattern(trimmed)}%`;
              return and(
                eq(nameOptions.isPermanent, 1),
                sql`${nameOptions.name} LIKE ${pattern} ESCAPE '\\'`,
              );
            })()
          : eq(nameOptions.isPermanent, 1);

        const todayStart = getTodayChinaStartIso();

        const [requests, permanentMembers, statsRow, schedule] = await Promise.all([
          ctx.db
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
            .all(),
          ctx.db
            .select({
              id: nameOptions.id,
              name: nameOptions.name,
              permanentAt: nameOptions.permanentAt,
            })
            .from(nameOptions)
            .where(permanentWhere)
            .orderBy(desc(nameOptions.permanentAt), asc(nameOptions.sortOrder), asc(nameOptions.id))
            .all(),
          ctx.db
            .select({
              total: sql<number>`COUNT(*)`,
              today: sql<number>`COALESCE(SUM(CASE WHEN ${attendanceRequests.createdAt} >= ${todayStart} THEN 1 ELSE 0 END), 0)`,
            })
            .from(attendanceRequests)
            .get(),
          getAttendanceScheduleStatus(ctx.db),
        ]);

        return {
          permanentMembers,
          requests,
          stats: {
            total: statsRow?.total ?? 0,
            today: statsRow?.today ?? 0,
          },
          schedule,
        };
      }),

    delete: adminProcedure
      .input(z.object({ id: z.number().int().positive() }))
      .mutation(async ({ input, ctx }) => {
        const info = await ctx.db
          .delete(attendanceRequests)
          .where(eq(attendanceRequests.id, input.id))
          .run();

        if ((info.meta?.changes ?? 0) === 0) {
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
      .mutation(async ({ input, ctx }) => {
        if (isRateLimited(ctx.clientIp)) {
          throw new TRPCError({
            code: 'TOO_MANY_REQUESTS',
            message: '尝试次数过多，请稍后再试',
          });
        }

        const isValid = await verifyAdminPasscode(
          ctx.db,
          input.password,
          ctx.runtimeAdminPassword,
        );
        if (!isValid) {
          recordFailedAttempt(ctx.clientIp);
          throw new TRPCError({
            code: 'UNAUTHORIZED',
            message: '密码错误，请重试',
          });
        }

        clearAttempts(ctx.clientIp);
        return createAdminSession(ctx.db);
      }),

    session: adminProcedure.query(() => {
      return { authenticated: true };
    }),

    logout: adminProcedure.mutation(async ({ ctx }) => {
      await revokeAdminSession(ctx.db, ctx.token);
      return { ok: true };
    }),
  }),
});

export type AppRouter = typeof appRouter;
