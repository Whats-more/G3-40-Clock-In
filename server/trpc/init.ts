import { initTRPC, TRPCError } from '@trpc/server';
import { resolveAppDb, type AppDb } from '../db';
import {
  buildDeviceTokenCookie,
  extractBearerToken,
  extractDeviceToken,
  hashToken,
  validateAdminSession,
  verifyCsrfRequest,
} from '../utils/auth';

export interface TRPCContext {
  db: AppDb;
  clientIp: string;
  token: string | null;
  isAdmin: boolean;
  deviceToken: string | null;
  deviceTokenHash: string | null;
  isCsrfSafe: boolean;
  runtimeAdminPassword?: string;
  setDeviceTokenCookie: (deviceToken: string) => void;
}

export async function createTRPCContext(options: {
  req: Request;
  resHeaders: Headers;
  clientIp: string;
  d1Binding?: D1Database;
  runtimeAdminPassword?: string;
}): Promise<TRPCContext> {
  const { req, resHeaders, clientIp, d1Binding, runtimeAdminPassword } = options;
  const db = await resolveAppDb(d1Binding);
  const token = extractBearerToken(req);
  const deviceToken = extractDeviceToken(req);
  const [isAdmin, deviceTokenHash] = await Promise.all([
    validateAdminSession(db, token),
    deviceToken ? hashToken(deviceToken) : Promise.resolve(null),
  ]);
  const isCsrfSafe = verifyCsrfRequest(req);

  return {
    db,
    clientIp,
    token,
    isAdmin,
    deviceToken,
    deviceTokenHash,
    isCsrfSafe,
    runtimeAdminPassword,
    setDeviceTokenCookie(nextToken: string) {
      resHeaders.append('Set-Cookie', buildDeviceTokenCookie(nextToken));
    },
  };
}

const t = initTRPC.context<TRPCContext>().create();

export const router = t.router;
export const publicProcedure = t.procedure;

export const adminProcedure = t.procedure.use(({ ctx, next }) => {
  if (!ctx.isAdmin) {
    throw new TRPCError({
      code: 'UNAUTHORIZED',
      message: '需要管理员权限，请先输入密码登录',
    });
  }
  return next({ ctx });
});
