import { fetchRequestHandler } from '@trpc/server/adapters/fetch';
import { defineEventHandler, getRequestIP, toWebRequest } from 'h3';
import { createTRPCContext } from '../../trpc/init';
import { appRouter } from '../../trpc/routers';

export default defineEventHandler((event) => {
  const req = toWebRequest(event);
  const clientIp = getRequestIP(event, { xForwardedFor: true }) || 'unknown';

  return fetchRequestHandler({
    endpoint: '/api/trpc',
    req,
    router: appRouter,
    createContext: ({ resHeaders }) => createTRPCContext(req, resHeaders, clientIp),
  });
});
