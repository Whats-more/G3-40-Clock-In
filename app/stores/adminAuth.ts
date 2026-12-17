import { defineStore } from 'pinia';
import { computed, ref } from 'vue';

/**
 * Holds the admin session Bearer token strictly in client-side JS memory
 * (never persisted in localStorage or sessionStorage).
 */
export const useAdminAuthStore = defineStore('adminAuth', () => {
  const token = ref<string | null>(null);
  const expiresAt = ref<number | null>(null);

  const isAuthenticated = computed(() => {
    if (!token.value) return false;
    if (expiresAt.value !== null && Date.now() >= expiresAt.value) {
      return false;
    }
    return true;
  });

  function setSession(nextToken: string, nextExpiresAt: number) {
    token.value = nextToken;
    expiresAt.value = nextExpiresAt;
  }

  function clearSession() {
    token.value = null;
    expiresAt.value = null;
  }

  return {
    token,
    expiresAt,
    isAuthenticated,
    setSession,
    clearSession,
  };
});
