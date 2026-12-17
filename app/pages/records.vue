<script setup lang="ts">
import { useMutation, useQuery, useQueryClient } from '@tanstack/vue-query';
import { AlertCircle, RefreshCw } from 'lucide-vue-next';
import { computed, onMounted, ref } from 'vue';
import { useLocalSubmissionsStore } from '~/stores/localSubmissions';
import { getTrpcErrorMessage } from '~/utils/trpcError';

useHead({ title: '提交记录 请求帮忙考勤' });

const trpc = useTrpc();
const queryClient = useQueryClient();
const localSubmissions = useLocalSubmissionsStore();

const confirmWithdrawHash = ref<string | null>(null);
const withdrawError = ref('');

onMounted(() => {
  localSubmissions.hydrate();
});

const hashesKey = computed(() => localSubmissions.hashes.join(','));

const {
  data: recordsData,
  isPending: loadingRecords,
  isFetching: fetchingRecords,
  error: recordsQueryError,
  refetch: refetchRecords,
} = useQuery({
  queryKey: computed(() => ['requests', 'byHashes', hashesKey.value]),
  queryFn: () => trpc.requests.byHashes.query({ hashes: localSubmissions.hashes }),
  enabled: computed(() => localSubmissions.hydrated && localSubmissions.hashes.length > 0),
});

const withdrawMutation = useMutation({
  mutationFn: (hashCode: string) => trpc.requests.withdraw.mutate({ hashCode }),
  onSuccess: () => {
    confirmWithdrawHash.value = null;
    withdrawError.value = '';
    queryClient.invalidateQueries({ queryKey: ['requests'] });
  },
  onError: (error) => {
    confirmWithdrawHash.value = null;
    withdrawError.value = getTrpcErrorMessage(error, '撤回失败，请稍后重试');
  },
});

const records = computed(() => recordsData.value?.requests ?? []);
const loadError = computed(() =>
  recordsQueryError.value
    ? getTrpcErrorMessage(recordsQueryError.value, '加载本机提交记录失败，请重试')
    : '',
);
const isLoading = computed(
  () =>
    !localSubmissions.hydrated ||
    (localSubmissions.hashes.length > 0 && loadingRecords.value && records.value.length === 0),
);
</script>

<template>
  <div class="min-h-screen flex flex-col bg-slate-50 text-slate-900">
    <!-- Top Bar -->
    <header class="border-b border-slate-200 bg-white">
      <div class="mx-auto flex h-14 max-w-6xl items-center justify-between gap-8 px-4 sm:px-6">
        <NuxtLink
          to="/"
          class="text-[15px] font-semibold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
        >
          考勤协助
        </NuxtLink>

        <nav class="flex items-center gap-6">
          <NuxtLink
            to="/"
            class="text-sm font-medium text-slate-600 transition-colors hover:text-slate-900 hover:underline underline-offset-4 whitespace-nowrap shrink-0"
          >
            返回表单
          </NuxtLink>
          <NuxtLink
            to="/admin"
            class="text-sm font-medium text-slate-600 transition-colors hover:text-slate-900 hover:underline underline-offset-4 whitespace-nowrap shrink-0"
          >
            管理后台
          </NuxtLink>
        </nav>
      </div>
    </header>

    <!-- Local Submission Records Workspace -->
    <main class="mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:px-6 sm:py-10 space-y-6">
      <!-- Page Title & Refresh -->
      <div class="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div class="space-y-1">
          <h1 class="text-2xl font-bold tracking-tight text-slate-900">
            本机提交记录
          </h1>
          <div class="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-slate-500 tabular-nums">
            <span>共 {{ records.length }} 条记录</span>
            <span>点击名字可复制哈希值</span>
            <span>每晚 21:30 自动标记为已生效</span>
          </div>
        </div>

        <button
          v-if="localSubmissions.hasSubmissions"
          type="button"
          :disabled="fetchingRecords"
          class="inline-flex h-10 self-start sm:self-auto items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 hover:text-slate-900 disabled:opacity-50 whitespace-nowrap"
          @click="() => refetchRecords()"
        >
          <RefreshCw
            class="h-3.5 w-3.5"
            :class="fetchingRecords ? 'animate-spin' : ''"
            aria-hidden="true"
          />
          <span>刷新</span>
        </button>
      </div>

      <!-- Error State -->
      <div
        v-if="loadError || withdrawError"
        role="alert"
        class="flex items-center justify-between gap-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
      >
        <div class="flex items-center gap-2">
          <AlertCircle class="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{{ withdrawError || loadError }}</span>
        </div>
        <button
          v-if="loadError"
          type="button"
          class="text-xs font-medium underline underline-offset-4 hover:text-red-900 whitespace-nowrap"
          @click="() => refetchRecords()"
        >
          重试
        </button>
        <button
          v-else
          type="button"
          class="text-xs font-medium underline underline-offset-4 hover:text-red-900 whitespace-nowrap"
          @click="withdrawError = ''"
        >
          关闭
        </button>
      </div>

      <!-- Loading Skeleton -->
      <div v-if="isLoading" class="space-y-3">
        <div
          v-for="n in 3"
          :key="n"
          class="rounded-xl border border-slate-200 bg-white px-5 py-4"
        >
          <div class="flex items-center justify-between gap-4">
            <div class="h-5 w-24 animate-pulse rounded bg-slate-100" />
            <div class="h-4 w-36 animate-pulse rounded bg-slate-100" />
          </div>
        </div>
      </div>

      <!-- Empty State -->
      <div
        v-else-if="records.length === 0"
        class="rounded-xl border border-slate-200 bg-white px-6 py-16 text-center"
      >
        <p class="text-sm font-medium text-slate-700">
          暂无本机提交记录
        </p>
        <p class="mt-1 text-xs text-slate-400">
          在当前浏览器提交考勤帮忙表单后，对应记录会显示在这里。
        </p>
        <div class="mt-4">
          <NuxtLink
            to="/"
            class="inline-flex h-9 items-center rounded-lg bg-blue-600 px-4 text-xs font-medium text-white hover:bg-blue-700"
          >
            前往提交考勤请求
          </NuxtLink>
        </div>
      </div>

      <!-- Card List (Identical styling to Admin Requests List) -->
      <ul v-else class="space-y-3">
        <RequestCard
          v-for="item in records"
          :key="item.id"
          :item="item"
          :copy-hash-on-name-click="true"
        >
          <template v-if="item.status === 'pending' && item.canWithdraw" #actions>
            <template v-if="confirmWithdrawHash === item.hashCode">
              <button
                type="button"
                :disabled="withdrawMutation.isPending.value"
                class="text-xs font-medium text-red-600 hover:text-red-800 hover:underline underline-offset-4 whitespace-nowrap"
                @click="withdrawMutation.mutate(item.hashCode)"
              >
                确认撤回
              </button>
              <button
                type="button"
                class="text-xs text-slate-400 hover:text-slate-700 whitespace-nowrap"
                @click="confirmWithdrawHash = null"
              >
                取消
              </button>
            </template>
            <button
              v-else
              type="button"
              :disabled="withdrawMutation.isPending.value"
              class="text-xs text-slate-400 transition-colors hover:text-red-600 whitespace-nowrap"
              @click="
                withdrawError = '';
                confirmWithdrawHash = item.hashCode;
              "
            >
              撤回
            </button>
          </template>
        </RequestCard>
      </ul>
    </main>
  </div>
</template>
