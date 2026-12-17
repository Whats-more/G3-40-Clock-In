import { defineStore } from 'pinia';
import { computed, ref } from 'vue';

const STORAGE_KEY = 'attendance_local_hashes_v1';
const HASH_PATTERN = /^[0-9A-F]{6}$/;
const MAX_STORED_HASHES = 100;

function readHashesFromStorage(): string[] {
  if (!import.meta.client) return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return Array.from(
      new Set(
        parsed
          .filter((item): item is string => typeof item === 'string')
          .map((item) => item.trim().toUpperCase())
          .filter((item) => HASH_PATTERN.test(item)),
      ),
    ).slice(0, MAX_STORED_HASHES);
  } catch {
    return [];
  }
}

function writeHashesToStorage(hashes: string[]): void {
  if (!import.meta.client) return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(hashes));
  } catch {
    // Ignore storage quota / privacy mode failures
  }
}

export const useLocalSubmissionsStore = defineStore('localSubmissions', () => {
  const hashes = ref<string[]>([]);
  const hydrated = ref(false);

  const hasSubmissions = computed(() => hashes.value.length > 0);

  function hydrate(): void {
    if (!import.meta.client || hydrated.value) return;
    hashes.value = readHashesFromStorage();
    hydrated.value = true;
  }

  function addHash(hashCode: string): void {
    const normalized = hashCode.trim().toUpperCase();
    if (!HASH_PATTERN.test(normalized)) return;

    const current = hydrated.value ? hashes.value : readHashesFromStorage();
    const next = [normalized, ...current.filter((item) => item !== normalized)].slice(
      0,
      MAX_STORED_HASHES,
    );
    hashes.value = next;
    hydrated.value = true;
    writeHashesToStorage(next);
  }

  function removeHash(hashCode: string): void {
    const normalized = hashCode.trim().toUpperCase();
    const current = hydrated.value ? hashes.value : readHashesFromStorage();
    const next = current.filter((item) => item !== normalized);
    hashes.value = next;
    hydrated.value = true;
    writeHashesToStorage(next);
  }

  return {
    hashes,
    hydrated,
    hasSubmissions,
    hydrate,
    addHash,
    removeHash,
  };
});
