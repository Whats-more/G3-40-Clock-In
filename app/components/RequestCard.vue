<script setup lang="ts">
import { Check, CheckCircle2, Clock, RotateCcw } from 'lucide-vue-next';
import { onUnmounted, ref } from 'vue';
import { formatDateTime } from '~/utils/formatDate';

export type AttendanceCardStatus =
  | 'pending'
  | 'completed'
  | 'withdrawn'
  | 'withdrawn_expired';

export interface AttendanceCardItem {
  id: number;
  hashCode: string;
  name: string;
  note: string;
  status: AttendanceCardStatus;
  createdAt: string;
}

const props = withDefaults(
  defineProps<{
    item: AttendanceCardItem;
    copyHashOnNameClick?: boolean;
  }>(),
  {
    copyHashOnNameClick: false,
  },
);

const copied = ref(false);
let copiedTimer: ReturnType<typeof setTimeout> | null = null;

onUnmounted(() => {
  if (copiedTimer) clearTimeout(copiedTimer);
});

async function handleCopyHash() {
  if (!props.copyHashOnNameClick || !import.meta.client) return;

  const text = props.item.hashCode;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.setAttribute('readonly', '');
      textarea.className = 'fixed opacity-0 pointer-events-none';
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      document.body.removeChild(textarea);
    }

    copied.value = true;
    if (copiedTimer) clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => {
      copied.value = false;
    }, 1800);
  } catch {
    // Clipboard access blocked by browser
  }
}
</script>

<template>
  <li
    class="rounded-xl border border-slate-200 bg-white px-5 py-4 transition-colors hover:border-slate-300"
  >
    <!-- Top Row: Name & Status (Top-Left) + Time & Optional Actions (Top-Right) -->
    <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
      <div class="flex flex-wrap items-center gap-x-5 gap-y-1 min-w-0">
        <button
          v-if="copyHashOnNameClick"
          type="button"
          title="点击复制哈希值"
          class="inline-flex items-center gap-1.5 text-left text-base font-semibold text-slate-900 transition-colors hover:text-blue-600 focus-visible:outline-none focus-visible:underline truncate"
          @click="handleCopyHash"
        >
          <span class="truncate">{{ item.name }}</span>
          <span
            v-if="copied"
            class="inline-flex items-center gap-0.5 text-xs font-medium text-emerald-700 whitespace-nowrap"
          >
            <Check class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>已复制</span>
          </span>
        </button>
        <span v-else class="text-base font-semibold text-slate-900 truncate">
          {{ item.name }}
        </span>

        <span
          v-if="item.status === 'pending'"
          class="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 whitespace-nowrap"
        >
          <Clock class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>生效中</span>
        </span>
        <span
          v-else-if="item.status === 'withdrawn'"
          class="inline-flex items-center gap-1 text-xs font-medium text-red-600 whitespace-nowrap"
        >
          <RotateCcw class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>已撤回</span>
        </span>
        <span
          v-else-if="item.status === 'withdrawn_expired'"
          class="inline-flex items-center gap-1 text-xs text-slate-400 whitespace-nowrap"
        >
          <RotateCcw class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>已撤回</span>
        </span>
        <span
          v-else
          class="inline-flex items-center gap-1 text-xs text-slate-400 whitespace-nowrap"
        >
          <CheckCircle2 class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>已生效</span>
        </span>
      </div>

      <div class="flex items-center gap-3.5 shrink-0">
        <time
          :datetime="item.createdAt"
          class="font-mono text-xs tabular-nums text-slate-500 whitespace-nowrap"
        >
          {{ formatDateTime(item.createdAt) }}
        </time>

        <slot name="actions" />
      </div>
    </div>

    <!-- Conditional Note Section -->
    <div v-if="item.note" class="mt-3 border-t border-slate-100 pt-3">
      <p class="text-xs font-medium text-slate-500">备注</p>
      <p
        class="mt-1 text-sm font-normal leading-relaxed text-slate-700 whitespace-pre-wrap break-words"
      >
        {{ item.note }}
      </p>
    </div>
  </li>
</template>
