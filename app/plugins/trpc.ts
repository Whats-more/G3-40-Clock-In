import { createTRPCClient, httpBatchLink } from '@trpc/client';
import type { Pinia } from 'pinia';
import type { AppRouter } from '../../server/trpc/routers';
import { useAdminAuthStore } from '../stores/adminAuth';

export default defineNuxtPlugin((nuxtApp) => {
  const url = import.meta.server
    ? `${useRequestURL().origin}/api/trpc`
    : '/api/trpc';

  const trpc = createTRPCClient<AppRouter>({
    links: [
      httpBatchLink({
        url,
        fetch(input, options) {
          return globalThis.fetch(input, {
            ...options,
            credentials: 'include',
          });
        },
        headers() {
          const authStore = useAdminAuthStore(nuxtApp.$pinia as Pinia);
          const baseHeaders: Record<string, string> = {
            'X-Requested-With': 'XMLHttpRequest',
          };
          if (authStore.token) {
            baseHeaders.Authorization = `Bearer ${authStore.token}`;
          }
          return baseHeaders;
        },
      }),
    ],
  });

  return {
    provide: {
      trpc,
    },
  };
});
