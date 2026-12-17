import { initTRPC, TRPCError } from '@trpc/server';
import {
  buildDeviceTokenCookie,
  extractBearerToken,
  extractDeviceToken,
  hashToken,
  validateAdminSession,
  verifyCsrfRequest,
} from '../utils/auth';

export interface TRPCContext {
  clientIp: string;
  token: string | null;
  isAdmin: boolean;
  deviceToken: string | null;
  deviceTokenHash: string | null;
  isCsrfSafe: boolean;
  setDeviceTokenCookie: (deviceToken: string) => void;
}

export function createTRPCContext(
  req: Request,
  resHeaders: Headers,
  clientIp: string,
): TRPCContext {
  const token = extractBearerToken(req);
  const isAdmin = validateAdminSession(token);
  const deviceToken = extractDeviceToken(req);
  const deviceTokenHash = deviceToken ? hashToken(deviceToken) : null;
  const isCsrfSafe = verifyCsrfRequest(req);

  return {
    clientIp,
    token,
    isAdmin,
    deviceToken,
    deviceTokenHash,
    isCsrfSafe,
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
