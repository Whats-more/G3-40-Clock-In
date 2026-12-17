import { fetchRequestHandler } from '@trpc/server/adapters/fetch';
import { defineEventHandler, getRequestIP, toWebRequest } from 'h3';
import { createTRPCContext } from '../../trpc/init';
import { appRouter } from '../../trpc/routers';

interface CloudflareRuntimeEnv {
  DB?: D1Database;
  ADMIN_PASSWORD?: string;
}

export default defineEventHandler((event) => {
  const req = toWebRequest(event);
  const cfIp = req.headers.get('cf-connecting-ip');
  const clientIp = cfIp || getRequestIP(event, { xForwardedFor: true }) || 'unknown';
  const cloudflareEnv = (
    (event.context as { cloudflare?: { env?: CloudflareRuntimeEnv } }).cloudflare?.env ?? {}
  ) as CloudflareRuntimeEnv;

  return fetchRequestHandler({
    endpoint: '/api/trpc',
    req,
    router: appRouter,
    createContext: ({ resHeaders }) =>
      createTRPCContext({
        req,
        resHeaders,
        clientIp,
        d1Binding: cloudflareEnv.DB,
        runtimeAdminPassword: cloudflareEnv.ADMIN_PASSWORD,
      }),
  });
});
