<script setup lang="ts">
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/vue-query';
import {
  AlertCircle,
  Eye,
  EyeOff,
  ListPlus,
  Loader2,
  Lock,
  LogOut,
  Pin,
  Plus,
  RefreshCw,
  Search,
  Users,
  X,
} from 'lucide-vue-next';
import { computed, nextTick, onUnmounted, ref, watch } from 'vue';
import { useAdminAuthStore } from '~/stores/adminAuth';
import { useAdminUiStore } from '~/stores/adminUi';
import { formatDateTime } from '~/utils/formatDate';
import { compareNamesByPinyin, scoreNameMatch } from '~/utils/pinyinMatch';
import { getTrpcErrorCode, getTrpcErrorMessage } from '~/utils/trpcError';

useHead({ title: '管理后台 请求帮忙考勤' });

const trpc = useTrpc();
const queryClient = useQueryClient();
const authStore = useAdminAuthStore();
const uiStore = useAdminUiStore();

const isAuthenticated = computed(() => authStore.isAuthenticated);

// Login state
const passwordInput = ref('');
const showPassword = ref(false);
const loginError = ref('');

// Debounced search query for requests list
const debouncedRequestSearch = ref(uiStore.requestSearch);
let searchTimer: ReturnType<typeof setTimeout> | null = null;

watch(
  () => uiStore.requestSearch,
  (nextValue) => {
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      debouncedRequestSearch.value = nextValue;
    }, 180);
  },
);

onUnmounted(() => {
  if (searchTimer) clearTimeout(searchTimer);
});

// Delete & inline-edit UI states
const confirmDeleteRequestId = ref<number | null>(null);
const confirmDeleteNameId = ref<number | null>(null);

const isCreatingName = ref(false);
const newNamesInput = ref('');
const newNameInputRef = ref<HTMLInputElement | null>(null);
const namesFeedback = ref<{ type: 'success' | 'error'; text: string } | null>(null);

const isBulkImporting = ref(false);
const bulkImportText = ref('');
const bulkImportFeedback = ref<{ type: 'success' | 'error'; text: string } | null>(null);

const editingNameId = ref<number | null>(null);
const editingNameValue = ref('');
const editingNameError = ref('');

function handleUnauthorizedIfNeeded(error: unknown) {
  if (getTrpcErrorCode(error) === 'UNAUTHORIZED') {
    authStore.clearSession();
    loginError.value = getTrpcErrorMessage(error, '登录已过期或无效，请重新输入密码');
    queryClient.removeQueries({ queryKey: ['requests', 'list'] });
  }
}

// TanStack Query: Requests List
const {
  data: requestsData,
  isPending: loadingRequests,
  isFetching: fetchingRequests,
  error: requestsQueryError,
  refetch: refetchRequests,
} = useQuery({
  queryKey: computed(() => ['requests', 'list', debouncedRequestSearch.value]),
  queryFn: async () => {
    try {
      return await trpc.requests.list.query({ q: debouncedRequestSearch.value });
    } catch (error) {
      handleUnauthorizedIfNeeded(error);
      throw error;
    }
  },
  enabled: isAuthenticated,
  placeholderData: keepPreviousData,
});

const permanentMembers = computed(() => requestsData.value?.permanentMembers ?? []);
const requests = computed(() => requestsData.value?.requests ?? []);
const stats = computed(() => requestsData.value?.stats ?? { total: 0, today: 0 });
const schedule = computed(() => requestsData.value?.schedule ?? null);
const isManuallyFinished = computed(() => Boolean(schedule.value?.manuallyFinished));
const showEarlyFinishModal = ref(false);
const finishTodayError = ref('');
const requestsError = computed(() =>
  requestsQueryError.value
    ? getTrpcErrorMessage(requestsQueryError.value, '加载考勤请求列表失败，请重试')
    : '',
);

// TanStack Query: Names List
const {
  data: namesData,
  isPending: loadingNames,
} = useQuery({
  queryKey: ['names', 'list'],
  queryFn: () => trpc.names.list.query(),
  enabled: isAuthenticated,
});

const nameOptions = computed(() =>
  [...(namesData.value ?? [])].sort((a, b) => compareNamesByPinyin(a.name, b.name)),
);

const filteredNameOptions = computed(() => {
  const q = uiStore.namesSearch.trim();
  if (!q) return nameOptions.value;
  return nameOptions.value.filter((item) => scoreNameMatch(item.name, q) >= 0);
});

// Mutations
const loginMutation = useMutation({
  mutationFn: (password: string) => trpc.admin.login.mutate({ password }),
  onSuccess: (session) => {
    authStore.setSession(session.token, session.expiresAt);
    passwordInput.value = '';
    loginError.value = '';
    queryClient.invalidateQueries({ queryKey: ['requests'] });
    queryClient.invalidateQueries({ queryKey: ['names'] });
  },
  onError: (error) => {
    loginError.value = getTrpcErrorMessage(error, '登录失败，请稍后重试');
  },
});

const logoutMutation = useMutation({
  mutationFn: () => trpc.admin.logout.mutate(),
  onSettled: () => {
    authStore.clearSession();
    uiStore.resetFilters();
    confirmDeleteRequestId.value = null;
    confirmDeleteNameId.value = null;
    queryClient.removeQueries({ queryKey: ['requests', 'list'] });
  },
});

const deleteRequestMutation = useMutation({
  mutationFn: (id: number) => trpc.requests.delete.mutate({ id }),
  onSuccess: () => {
    confirmDeleteRequestId.value = null;
    queryClient.invalidateQueries({ queryKey: ['requests'] });
  },
  onError: (error) => {
    handleUnauthorizedIfNeeded(error);
  },
});

const finishTodayMutation = useMutation({
  mutationFn: () => trpc.requests.finishToday.mutate(),
  onSuccess: () => {
    showEarlyFinishModal.value = false;
    finishTodayError.value = '';
    queryClient.invalidateQueries({ queryKey: ['requests'] });
  },
  onError: (error) => {
    showEarlyFinishModal.value = false;
    handleUnauthorizedIfNeeded(error);
    finishTodayError.value = getTrpcErrorMessage(error, '结束今日考勤失败，请重试');
  },
});

function isCurrentlyBefore1845China(): boolean {
  const cnNow = new Date(Date.now() + 8 * 60 * 60 * 1000);
  const minutes = cnNow.getUTCHours() * 60 + cnNow.getUTCMinutes();
  // Before 18:45 today, or at/after 21:30 (already in tomorrow's cycle before tomorrow 18:45)
  return minutes < 18 * 60 + 45 || minutes >= 21 * 60 + 30;
}

function handleFinishTodayClick() {
  if (isManuallyFinished.value || finishTodayMutation.isPending.value) return;
  finishTodayError.value = '';
  if (isCurrentlyBefore1845China()) {
    showEarlyFinishModal.value = true;
    return;
  }
  finishTodayMutation.mutate();
}

function confirmEarlyFinish() {
  if (finishTodayMutation.isPending.value) return;
  finishTodayMutation.mutate();
}

const addNamesMutation = useMutation({
  mutationFn: (names: string[]) => trpc.names.add.mutate({ names }),
  onSuccess: (result) => {
    queryClient.setQueryData(['names', 'list'], result.names);
    newNamesInput.value = '';
    if (result.addedCount > 0) {
      isCreatingName.value = false;
      namesFeedback.value = null;
    } else {
      namesFeedback.value = { type: 'error', text: '该名字已存在，未重复添加' };
    }
  },
  onError: (error) => {
    handleUnauthorizedIfNeeded(error);
    namesFeedback.value = {
      type: 'error',
      text: getTrpcErrorMessage(error, '添加失败，请重试'),
    };
  },
});

const renameMutation = useMutation({
  mutationFn: (payload: { id: number; name: string }) =>
    trpc.names.rename.mutate(payload),
  onSuccess: () => {
    cancelEditName();
    queryClient.invalidateQueries({ queryKey: ['names', 'list'] });
  },
  onError: (error) => {
    handleUnauthorizedIfNeeded(error);
    editingNameError.value = getTrpcErrorMessage(error, '更改失败，请重试');
  },
});

const deleteNameMutation = useMutation({
  mutationFn: (id: number) => trpc.names.delete.mutate({ id }),
  onSuccess: (_data, deletedId) => {
    if (confirmDeleteNameId.value === deletedId) {
      confirmDeleteNameId.value = null;
    }
    if (editingNameId.value === deletedId) {
      cancelEditName();
    }
    queryClient.invalidateQueries({ queryKey: ['names', 'list'] });
    queryClient.invalidateQueries({ queryKey: ['requests'] });
  },
  onError: (error) => {
    handleUnauthorizedIfNeeded(error);
    namesFeedback.value = {
      type: 'error',
      text: getTrpcErrorMessage(error, '删除名单选项失败'),
    };
  },
});

const setPermanentMutation = useMutation({
  mutationFn: (payload: { id: number; isPermanent: boolean }) =>
    trpc.names.setPermanent.mutate(payload),
  onSuccess: () => {
    namesFeedback.value = null;
    queryClient.invalidateQueries({ queryKey: ['names', 'list'] });
    queryClient.invalidateQueries({ queryKey: ['requests'] });
  },
  onError: (error) => {
    handleUnauthorizedIfNeeded(error);
    namesFeedback.value = {
      type: 'error',
      text: getTrpcErrorMessage(error, '更新常驻考勤状态失败，请重试'),
    };
  },
});

const bulkImportMutation = useMutation({
  mutationFn: (items: Array<{ name: string; isPermanent?: boolean }>) =>
    trpc.names.importJson.mutate({ items }),
  onSuccess: (result) => {
    queryClient.setQueryData(['names', 'list'], result.names);
    queryClient.invalidateQueries({ queryKey: ['requests'] });
    if (result.addedCount > 0) {
      bulkImportText.value = '';
      const skipSuffix = result.skippedCount > 0 ? `，已跳过 ${result.skippedCount} 个重复名字` : '';
      bulkImportFeedback.value = {
        type: 'success',
        text: `成功导入 ${result.addedCount} 个新成员${skipSuffix}`,
      };
    } else {
      bulkImportFeedback.value = {
        type: 'error',
        text: '导入的成员均已存在，未新增记录',
      };
    }
  },
  onError: (error) => {
    handleUnauthorizedIfNeeded(error);
    bulkImportFeedback.value = {
      type: 'error',
      text: getTrpcErrorMessage(error, '批量导入失败，请重试'),
    };
  },
});

const MAX_IMPORT_BATCH = 200;

function extractMembersFromJsonValue(
  parsed: unknown,
): Array<{ name: string; isPermanent: boolean }> | null {
  let sourceList: unknown[] | null = null;

  if (typeof parsed === 'string') {
    sourceList = [parsed];
  } else if (Array.isArray(parsed)) {
    sourceList = parsed;
  } else if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    for (const key of ['names', 'members', 'data', 'list']) {
      if (Array.isArray(obj[key])) {
        sourceList = obj[key] as unknown[];
        break;
      }
    }
    if (!sourceList && typeof obj.name === 'string') {
      sourceList = [obj];
    }
  }

  if (!sourceList) return null;

  const items: Array<{ name: string; isPermanent: boolean }> = [];
  for (const entry of sourceList) {
    if (typeof entry === 'string') {
      const name = entry.trim();
      if (name.length > 0 && name.length <= 50) {
        items.push({ name, isPermanent: false });
      }
    } else if (entry && typeof entry === 'object') {
      const record = entry as Record<string, unknown>;
      if (typeof record.name === 'string') {
        const name = record.name.trim();
        const isPermanent = Boolean(record.isPermanent ?? record.is_permanent);
        if (name.length > 0 && name.length <= 50) {
          items.push({ name, isPermanent });
        }
      }
    }
  }

  return items;
}

function dedupeImportItems(
  rawItems: Array<{ name: string; isPermanent: boolean }>,
): Array<{ name: string; isPermanent: boolean }> {
  const map = new Map<string, { name: string; isPermanent: boolean }>();
  for (const entry of rawItems) {
    const existing = map.get(entry.name);
    if (!existing) {
      map.set(entry.name, { name: entry.name, isPermanent: entry.isPermanent });
    } else if (entry.isPermanent && !existing.isPermanent) {
      existing.isPermanent = true;
    }
  }
  return Array.from(map.values());
}

function parseBulkMembers(
  rawText: string,
): { items: Array<{ name: string; isPermanent: boolean }> } | { error: string } {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { error: '请输入要导入的成员名单' };
  }

  let parsedItems: Array<{ name: string; isPermanent: boolean }> | null = null;
  const looksLikeJsonStructure =
    (trimmed.startsWith('[') && trimmed.endsWith(']')) ||
    (trimmed.startsWith('{') && trimmed.endsWith('}'));

  try {
    const parsed = JSON.parse(trimmed);
    const extracted = extractMembersFromJsonValue(parsed);
    if (extracted !== null) {
      parsedItems = extracted;
    } else if (looksLikeJsonStructure) {
      return { error: '未解析到有效的成员名字（名字需为 1~50 个字符）' };
    }
  } catch {
    if (looksLikeJsonStructure) {
      try {
        const relaxed = trimmed.replace(/,\s*([\]}])/g, '$1');
        const parsed = JSON.parse(relaxed);
        const extracted = extractMembersFromJsonValue(parsed);
        if (extracted !== null) {
          parsedItems = extracted;
        }
      } catch {
        return { error: '输入格式有误，请检查括号、引号或逗号是否正确' };
      }
    }
  }

  if (parsedItems === null) {
    const tokens = trimmed
      .split(/[\s,，、;；\u3000]+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0 && s.length <= 50);

    parsedItems = tokens.map((name) => ({ name, isPermanent: false }));
  }

  const uniqueItems = dedupeImportItems(parsedItems);

  if (uniqueItems.length === 0) {
    return { error: '未解析到有效的成员名字（名字需为 1~50 个字符）' };
  }

  if (uniqueItems.length > MAX_IMPORT_BATCH) {
    return { error: `单次最多导入 ${MAX_IMPORT_BATCH} 个成员，当前为 ${uniqueItems.length} 个` };
  }

  return { items: uniqueItems };
}

function toggleBulkImport() {
  isBulkImporting.value = !isBulkImporting.value;
  bulkImportFeedback.value = null;
  if (isBulkImporting.value) {
    isCreatingName.value = false;
  }
}

function handleBulkImportSubmit() {
  bulkImportFeedback.value = null;
  const result = parseBulkMembers(bulkImportText.value);
  if ('error' in result) {
    bulkImportFeedback.value = { type: 'error', text: result.error };
    return;
  }
  bulkImportMutation.mutate(result.items);
}

function handleLogin() {
  loginError.value = '';
  if (!passwordInput.value) {
    loginError.value = '请输入管理密码';
    return;
  }
  loginMutation.mutate(passwordInput.value);
}

function handleLogout() {
  logoutMutation.mutate();
}

function clearSearch() {
  uiStore.requestSearch = '';
  debouncedRequestSearch.value = '';
}

function startCreateName() {
  isCreatingName.value = true;
  namesFeedback.value = null;
  editingNameId.value = null;
  confirmDeleteNameId.value = null;
  nextTick(() => {
    newNameInputRef.value?.focus();
  });
}

function cancelCreateName() {
  isCreatingName.value = false;
  newNamesInput.value = '';
  namesFeedback.value = null;
}

function handleAddNames() {
  namesFeedback.value = null;
  const parsed = newNamesInput.value
    .split(/[\n,，、;；]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  if (parsed.length === 0) {
    namesFeedback.value = { type: 'error', text: '请输入名字' };
    return;
  }

  addNamesMutation.mutate(parsed);
}

function startEditName(option: { id: number; name: string }) {
  editingNameId.value = option.id;
  editingNameValue.value = option.name;
  editingNameError.value = '';
  confirmDeleteNameId.value = null;
  isCreatingName.value = false;
}

function cancelEditName() {
  editingNameId.value = null;
  editingNameValue.value = '';
  editingNameError.value = '';
}

function handleSaveEditName(option: { id: number; name: string }) {
  const trimmed = editingNameValue.value.trim();
  editingNameError.value = '';

  if (!trimmed) {
    editingNameError.value = '名字不能为空';
    return;
  }

  if (trimmed === option.name) {
    cancelEditName();
    return;
  }

  renameMutation.mutate({ id: option.id, name: trimmed });
}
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

        <div class="flex items-center gap-6 shrink-0">
          <NuxtLink
            to="/"
            class="text-sm font-medium text-slate-600 transition-colors hover:text-slate-900 hover:underline underline-offset-4 whitespace-nowrap shrink-0"
          >
            返回表单
          </NuxtLink>
          <button
            v-if="isAuthenticated"
            type="button"
            class="inline-flex items-center gap-1.5 text-sm font-medium text-slate-500 transition-colors hover:text-slate-900 whitespace-nowrap shrink-0"
            @click="handleLogout"
          >
            <LogOut class="h-4 w-4" aria-hidden="true" />
            <span>退出登录</span>
          </button>
        </div>
      </div>
    </header>

    <!-- Password Gate -->
    <main
      v-if="!isAuthenticated"
      class="flex flex-1 items-start justify-center px-4 py-14 sm:px-6 sm:py-24"
    >
      <section class="w-full max-w-[420px] rounded-xl border border-slate-200 bg-white p-7 sm:p-9">
        <div class="mb-6 flex items-center gap-3">
          <div
            class="flex h-10 w-10 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-slate-700"
          >
            <Lock class="h-5 w-5" aria-hidden="true" />
          </div>
          <div>
            <h1 class="text-xl font-bold tracking-tight text-slate-900">管理员验证</h1>
            <p class="text-xs text-slate-500">请输入访问密码以进入后台</p>
          </div>
        </div>

        <form class="space-y-4" novalidate @submit.prevent="handleLogin">
          <div class="space-y-1.5">
            <label for="admin-password" class="block text-sm font-medium text-slate-800">
              访问密码
            </label>
            <div class="relative flex items-center">
              <input
                id="admin-password"
                v-model="passwordInput"
                :type="showPassword ? 'text' : 'password'"
                autocomplete="current-password"
                autofocus
                placeholder="请输入管理密码"
                class="h-11 w-full rounded-lg border border-slate-300 bg-white pl-3.5 pr-11 text-[15px] text-slate-900 placeholder:text-slate-400 transition-colors hover:border-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/15"
              />
              <button
                type="button"
                class="absolute right-2 flex h-8 w-8 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
                :aria-label="showPassword ? '隐藏密码' : '显示密码'"
                @click="showPassword = !showPassword"
              >
                <EyeOff v-if="showPassword" class="h-4 w-4" />
                <Eye v-else class="h-4 w-4" />
              </button>
            </div>
          </div>

          <div
            v-if="loginError"
            role="alert"
            class="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"
          >
            <AlertCircle class="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{{ loginError }}</span>
          </div>

          <button
            type="submit"
            :disabled="loginMutation.isPending.value"
            class="inline-flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-5 text-sm font-medium text-white transition-colors hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 disabled:opacity-60 whitespace-nowrap"
          >
            <Loader2
              v-if="loginMutation.isPending.value"
              class="h-4 w-4 animate-spin"
              aria-hidden="true"
            />
            <span>{{ loginMutation.isPending.value ? '验证中…' : '进入管理后台' }}</span>
          </button>
        </form>
      </section>
    </main>

    <!-- Authenticated Admin Workspace -->
    <main v-else class="mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:px-6 sm:py-10 space-y-6">
      <!-- Page Title & Section Switcher -->
      <div class="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div class="space-y-1">
          <h1 class="text-2xl font-bold tracking-tight text-slate-900">
            {{ uiStore.activeTab === 'requests' ? '考勤帮忙请求列表' : '下拉名单管理' }}
          </h1>
          <div class="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-slate-500 tabular-nums">
            <template v-if="uiStore.activeTab === 'requests'">
              <span>共 {{ stats.total }} 条记录</span>
              <span>今日新增 {{ stats.today }} 条</span>
              <span v-if="isManuallyFinished && schedule?.manualFinishedTime">
                今日考勤已于 {{ schedule.manualFinishedTime }} 手动结束
              </span>
              <span v-else>每晚 21:30 自动标记为已生效</span>
            </template>
            <template v-else>
              <span>当前共 {{ nameOptions.length }} 个可选成员</span>
              <span>修改后立即同步至首页搜索下拉框</span>
            </template>
          </div>
        </div>

        <div class="inline-flex items-center gap-1 self-start rounded-lg bg-slate-200/70 p-1">
          <button
            type="button"
            class="rounded-md px-3.5 py-1.5 text-sm font-medium transition-colors whitespace-nowrap"
            :class="
              uiStore.activeTab === 'requests'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            "
            @click="uiStore.activeTab = 'requests'"
          >
            请求列表
          </button>
          <button
            type="button"
            class="inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 text-sm font-medium transition-colors whitespace-nowrap"
            :class="
              uiStore.activeTab === 'names'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            "
            @click="uiStore.activeTab = 'names'"
          >
            <Users class="h-3.5 w-3.5" aria-hidden="true" />
            <span>名单管理</span>
          </button>
        </div>
      </div>

      <!-- TAB 1: Requests Card List -->
      <template v-if="uiStore.activeTab === 'requests'">
        <!-- Summary Metrics Row -->
        <div
          class="grid grid-cols-2 divide-x divide-slate-200 rounded-xl border border-slate-200 bg-white"
        >
          <div class="px-5 py-4">
            <p class="text-xs text-slate-500">总请求数</p>
            <p class="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900">
              {{ stats.total }}
            </p>
          </div>
          <div class="px-5 py-4">
            <p class="text-xs text-slate-500">今日新增</p>
            <p class="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900">
              {{ stats.today }}
            </p>
          </div>
        </div>

        <!-- Manual Finish Today Attendance Button -->
        <div class="space-y-2">
          <button
            type="button"
            :disabled="isManuallyFinished || finishTodayMutation.isPending.value"
            class="inline-flex h-12 w-full items-center justify-center gap-2 rounded-xl px-6 text-[15px] font-semibold transition-colors whitespace-nowrap"
            :class="
              isManuallyFinished
                ? 'border border-slate-200 bg-slate-100 text-slate-400 cursor-not-allowed'
                : 'bg-blue-600 text-white hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 disabled:opacity-60'
            "
            @click="handleFinishTodayClick"
          >
            <Loader2
              v-if="finishTodayMutation.isPending.value"
              class="h-4 w-4 animate-spin"
              aria-hidden="true"
            />
            <span>{{ isManuallyFinished ? '今日考勤已结束' : '结束今日考勤' }}</span>
          </button>

          <p v-if="finishTodayError" role="alert" class="text-xs text-red-600">
            {{ finishTodayError }}
          </p>
        </div>

        <!-- Search & Refresh Toolbar -->
        <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div class="relative flex-1 sm:max-w-md">
            <Search
              class="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
              aria-hidden="true"
            />
            <input
              v-model="uiStore.requestSearch"
              type="text"
              placeholder="按姓名或备注搜索…"
              aria-label="按姓名或备注搜索"
              class="h-10 w-full rounded-lg border border-slate-300 bg-white pl-10 pr-9 text-sm text-slate-900 placeholder:text-slate-400 transition-colors hover:border-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/15"
            />
            <button
              v-if="uiStore.requestSearch"
              type="button"
              class="absolute right-2 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              aria-label="清空搜索词"
              @click="clearSearch"
            >
              <X class="h-4 w-4" />
            </button>
          </div>

          <button
            type="button"
            :disabled="fetchingRequests"
            class="inline-flex h-10 self-start sm:self-auto items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 hover:text-slate-900 disabled:opacity-50 whitespace-nowrap"
            @click="() => refetchRequests()"
          >
            <RefreshCw
              class="h-3.5 w-3.5"
              :class="fetchingRequests ? 'animate-spin' : ''"
              aria-hidden="true"
            />
            <span>刷新</span>
          </button>
        </div>

        <!-- Error State -->
        <div
          v-if="requestsError"
          role="alert"
          class="flex items-center justify-between gap-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
        >
          <div class="flex items-center gap-2">
            <AlertCircle class="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{{ requestsError }}</span>
          </div>
          <button
            type="button"
            class="text-xs font-medium underline underline-offset-4 hover:text-red-900 whitespace-nowrap"
            @click="() => refetchRequests()"
          >
            重试
          </button>
        </div>

        <!-- Loading Skeleton -->
        <div
          v-if="loadingRequests && requests.length === 0 && permanentMembers.length === 0"
          class="space-y-3"
        >
          <div
            v-for="n in 4"
            :key="n"
            class="rounded-xl border border-slate-200 bg-white px-5 py-4"
          >
            <div class="flex items-center justify-between gap-4">
              <div class="h-5 w-20 animate-pulse rounded bg-slate-100" />
              <div class="h-4 w-36 animate-pulse rounded bg-slate-100" />
            </div>
          </div>
        </div>

        <!-- Empty State -->
        <div
          v-else-if="requests.length === 0 && permanentMembers.length === 0"
          class="rounded-xl border border-slate-200 bg-white px-6 py-16 text-center"
        >
          <p class="text-sm font-medium text-slate-700">
            {{
              uiStore.requestSearch.trim()
                ? '没有符合当前搜索条件的请求'
                : '暂时还没有收到考勤帮忙请求'
            }}
          </p>
          <p class="mt-1 text-xs text-slate-400">
            {{
              uiStore.requestSearch.trim()
                ? '尝试更换关键词查看全部记录。'
                : '当有成员在首页提交表单后，记录会立即显示在这里。'
            }}
          </p>
          <div v-if="uiStore.requestSearch.trim()" class="mt-4">
            <button
              type="button"
              class="inline-flex h-9 items-center rounded-lg border border-slate-200 bg-white px-4 text-xs font-medium text-slate-700 hover:bg-slate-50"
              @click="clearSearch"
            >
              清空搜索
            </button>
          </div>
        </div>

        <!-- Populated Card List (Permanent Attendance at Top, then Pending > Withdrawn > Completed / Expired Withdrawn) -->
        <ul v-else class="space-y-3">
          <li
            v-for="member in permanentMembers"
            :key="`permanent-${member.id}`"
            class="rounded-xl border border-amber-200/80 bg-white px-5 py-4 transition-colors hover:border-amber-300"
          >
            <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
              <div class="flex flex-wrap items-center gap-x-5 gap-y-1 min-w-0">
                <span class="text-base font-semibold text-slate-900 truncate">
                  {{ member.name }}
                </span>
                <span
                  class="inline-flex items-center gap-1 text-xs font-medium text-amber-600 whitespace-nowrap"
                >
                  <Pin class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>常驻考勤</span>
                </span>
              </div>

              <div class="flex items-center gap-3.5 shrink-0">
                <time
                  v-if="member.permanentAt"
                  :datetime="member.permanentAt"
                  class="font-mono text-xs tabular-nums text-slate-500 whitespace-nowrap"
                >
                  {{ formatDateTime(member.permanentAt) }}
                </time>
                <button
                  type="button"
                  :disabled="setPermanentMutation.isPending.value"
                  class="text-xs text-slate-400 transition-colors hover:text-amber-700 disabled:opacity-50 whitespace-nowrap"
                  @click="setPermanentMutation.mutate({ id: member.id, isPermanent: false })"
                >
                  移出常驻
                </button>
              </div>
            </div>
          </li>

          <RequestCard v-for="item in requests" :key="item.id" :item="item">
            <template #actions>
              <template v-if="confirmDeleteRequestId === item.id">
                <button
                  type="button"
                  :disabled="deleteRequestMutation.isPending.value"
                  class="text-xs font-medium text-red-600 hover:text-red-800 hover:underline underline-offset-4 whitespace-nowrap"
                  @click="deleteRequestMutation.mutate(item.id)"
                >
                  确认删除
                </button>
                <button
                  type="button"
                  class="text-xs text-slate-400 hover:text-slate-700 whitespace-nowrap"
                  @click="confirmDeleteRequestId = null"
                >
                  取消
                </button>
              </template>
              <button
                v-else
                type="button"
                :disabled="deleteRequestMutation.isPending.value"
                class="text-xs text-slate-400 transition-colors hover:text-red-600 whitespace-nowrap"
                @click="confirmDeleteRequestId = item.id"
              >
                删除
              </button>
            </template>
          </RequestCard>
        </ul>
      </template>

      <!-- TAB 2: Customizable Name Options Card List -->
      <template v-else>
        <!-- Search Toolbar -->
        <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div class="relative flex-1 sm:max-w-md">
            <Search
              class="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
              aria-hidden="true"
            />
            <input
              v-model="uiStore.namesSearch"
              type="text"
              placeholder="按姓名或拼音搜索名单…"
              aria-label="按姓名或拼音搜索名单"
              class="h-10 w-full rounded-lg border border-slate-300 bg-white pl-10 pr-9 text-sm text-slate-900 placeholder:text-slate-400 transition-colors hover:border-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/15"
            />
            <button
              v-if="uiStore.namesSearch"
              type="button"
              class="absolute right-2 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              aria-label="清空搜索"
              @click="uiStore.namesSearch = ''"
            >
              <X class="h-4 w-4" />
            </button>
          </div>

          <div class="flex items-center gap-4 shrink-0">
            <span class="font-mono text-xs tabular-nums text-slate-500">
              显示 {{ filteredNameOptions.length }} / {{ nameOptions.length }}
            </span>

            <button
              type="button"
              class="inline-flex h-10 items-center gap-1.5 rounded-lg border px-3.5 text-sm font-medium transition-colors whitespace-nowrap"
              :class="
                isBulkImporting
                  ? 'border-blue-600 bg-blue-50 text-blue-700'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 hover:text-slate-900'
              "
              @click="toggleBulkImport"
            >
              <ListPlus class="h-3.5 w-3.5" aria-hidden="true" />
              <span>批量导入</span>
            </button>
          </div>
        </div>

        <!-- Collapsible Bulk Import Panel -->
        <div
          v-if="isBulkImporting"
          class="rounded-xl border border-slate-200 bg-white p-5 space-y-3.5"
        >
          <h2 class="text-sm font-semibold text-slate-900">批量导入成员</h2>

          <textarea
            v-model="bulkImportText"
            rows="4"
            placeholder="输入要导入的成员名单…"
            aria-label="批量导入成员名单"
            class="block w-full resize-y rounded-lg border border-slate-300 bg-slate-50/50 px-3.5 py-2.5 text-sm leading-relaxed text-slate-900 placeholder:text-slate-400 transition-colors focus:border-blue-600 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-600/15"
          />

          <div class="flex flex-wrap items-center justify-between gap-3">
            <p
              v-if="bulkImportFeedback"
              role="alert"
              class="text-xs"
              :class="bulkImportFeedback.type === 'error' ? 'text-red-600' : 'text-emerald-700'"
            >
              {{ bulkImportFeedback.text }}
            </p>
            <span v-else class="text-xs text-slate-400">重复名字会自动跳过</span>

            <div class="flex items-center gap-2.5 shrink-0">
              <button
                type="button"
                class="inline-flex h-9 items-center justify-center rounded-lg border border-slate-200 bg-white px-3.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-50 whitespace-nowrap"
                @click="toggleBulkImport"
              >
                取消
              </button>
              <button
                type="button"
                :disabled="bulkImportMutation.isPending.value"
                class="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-4 text-xs font-medium text-white transition-colors hover:bg-blue-700 disabled:opacity-60 whitespace-nowrap"
                @click="handleBulkImportSubmit"
              >
                <Loader2
                  v-if="bulkImportMutation.isPending.value"
                  class="h-3.5 w-3.5 animate-spin"
                  aria-hidden="true"
                />
                <span>{{ bulkImportMutation.isPending.value ? '导入中…' : '导入成员' }}</span>
              </button>
            </div>
          </div>
        </div>

        <!-- Loading Skeleton -->
        <div v-if="loadingNames" class="space-y-2.5">
          <div
            v-for="n in 4"
            :key="n"
            class="rounded-xl border border-slate-200 bg-white px-5 py-3.5"
          >
            <div class="flex items-center justify-between gap-4">
              <div class="h-5 w-20 animate-pulse rounded bg-slate-100" />
              <div class="h-4 w-20 animate-pulse rounded bg-slate-100" />
            </div>
          </div>
        </div>

        <!-- Names Card List + Bottom Create Card -->
        <div v-else class="space-y-2.5">
          <div
            v-if="filteredNameOptions.length === 0 && uiStore.namesSearch.trim()"
            class="rounded-xl border border-slate-200 bg-white px-6 py-10 text-center text-sm text-slate-400"
          >
            没有匹配的成员名字
          </div>

          <ul v-else-if="filteredNameOptions.length > 0" class="space-y-2.5">
            <li
              v-for="option in filteredNameOptions"
              :key="option.id"
              class="rounded-xl border border-slate-200 bg-white px-5 py-3.5 transition-colors hover:border-slate-300"
            >
              <!-- Inline Edit Mode -->
              <div v-if="editingNameId === option.id" class="space-y-2">
                <form
                  class="flex items-center justify-between gap-3"
                  @submit.prevent="handleSaveEditName(option)"
                >
                  <input
                    v-model="editingNameValue"
                    type="text"
                    autofocus
                    maxlength="50"
                    class="h-9 flex-1 max-w-sm rounded-lg border border-blue-500 bg-white px-3 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/15"
                    @keydown.escape="cancelEditName"
                  />
                  <div class="flex items-center gap-3 shrink-0">
                    <button
                      type="submit"
                      :disabled="renameMutation.isPending.value"
                      class="text-xs font-medium text-blue-600 hover:text-blue-800 hover:underline underline-offset-4 disabled:opacity-50 whitespace-nowrap"
                    >
                      {{ renameMutation.isPending.value ? '保存中…' : '保存' }}
                    </button>
                    <button
                      type="button"
                      class="text-xs text-slate-400 hover:text-slate-700 whitespace-nowrap"
                      @click="cancelEditName"
                    >
                      取消
                    </button>
                  </div>
                </form>
                <p v-if="editingNameError" role="alert" class="text-xs text-red-600">
                  {{ editingNameError }}
                </p>
              </div>

              <!-- Default Display Mode -->
              <div v-else class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                <div class="flex items-center gap-4 min-w-0">
                  <span class="text-[15px] font-medium text-slate-900 truncate">
                    {{ option.name }}
                  </span>
                  <span
                    v-if="option.isPermanent"
                    class="inline-flex items-center gap-1 text-xs font-medium text-amber-600 whitespace-nowrap"
                  >
                    <Pin class="h-3 w-3 shrink-0" aria-hidden="true" />
                    <span>常驻考勤</span>
                  </span>
                </div>

                <div class="flex items-center gap-4 shrink-0">
                  <button
                    type="button"
                    :disabled="setPermanentMutation.isPending.value"
                    class="text-xs font-medium transition-colors hover:underline underline-offset-4 disabled:opacity-50 whitespace-nowrap"
                    :class="
                      option.isPermanent
                        ? 'text-slate-400 hover:text-amber-700'
                        : 'text-amber-600 hover:text-amber-800'
                    "
                    @click="
                      setPermanentMutation.mutate({
                        id: option.id,
                        isPermanent: !option.isPermanent,
                      })
                    "
                  >
                    {{ option.isPermanent ? '移出常驻考勤' : '加入常驻考勤' }}
                  </button>

                  <button
                    type="button"
                    class="text-xs font-medium text-blue-600 transition-colors hover:text-blue-800 hover:underline underline-offset-4 whitespace-nowrap"
                    @click="startEditName(option)"
                  >
                    更改
                  </button>

                  <template v-if="confirmDeleteNameId === option.id">
                    <button
                      type="button"
                      :disabled="deleteNameMutation.isPending.value"
                      class="text-xs font-medium text-red-600 hover:text-red-800 hover:underline underline-offset-4 whitespace-nowrap"
                      @click="deleteNameMutation.mutate(option.id)"
                    >
                      确认删除
                    </button>
                    <button
                      type="button"
                      class="text-xs text-slate-400 hover:text-slate-700 whitespace-nowrap"
                      @click="confirmDeleteNameId = null"
                    >
                      取消
                    </button>
                  </template>
                  <button
                    v-else
                    type="button"
                    :disabled="deleteNameMutation.isPending.value"
                    class="text-xs text-slate-400 transition-colors hover:text-red-600 whitespace-nowrap"
                    @click="confirmDeleteNameId = option.id"
                  >
                    删除
                  </button>
                </div>
              </div>
            </li>
          </ul>

          <!-- Bottom Create Card -->
          <div
            class="rounded-xl border border-dashed transition-colors"
            :class="
              isCreatingName
                ? 'border-blue-400 bg-white px-5 py-4'
                : 'border-slate-300 bg-white/70 hover:border-blue-400 hover:bg-white'
            "
          >
            <div v-if="isCreatingName" class="space-y-2.5">
              <form
                class="flex flex-col sm:flex-row sm:items-center gap-3"
                @submit.prevent="handleAddNames"
              >
                <input
                  ref="newNameInputRef"
                  v-model="newNamesInput"
                  type="text"
                  placeholder="输入成员名字（多个名字可用逗号分隔）"
                  class="h-12 w-full sm:flex-1 rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-[15px] text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/15"
                  @keydown.escape="cancelCreateName"
                />
                <div class="flex items-center gap-2.5 shrink-0">
                  <button
                    type="submit"
                    :disabled="addNamesMutation.isPending.value"
                    class="inline-flex h-11 items-center justify-center rounded-lg bg-blue-600 px-4 text-sm font-medium text-white transition-colors hover:bg-blue-700 disabled:opacity-60 whitespace-nowrap"
                  >
                    {{ addNamesMutation.isPending.value ? '保存中…' : '保存' }}
                  </button>
                  <button
                    type="button"
                    class="inline-flex h-11 items-center justify-center rounded-lg border border-slate-200 bg-white px-3.5 text-sm font-medium text-slate-600 transition-colors hover:bg-slate-50 whitespace-nowrap"
                    @click="cancelCreateName"
                  >
                    取消
                  </button>
                </div>
              </form>

              <p
                v-if="namesFeedback"
                role="alert"
                class="text-xs"
                :class="namesFeedback.type === 'error' ? 'text-red-600' : 'text-emerald-700'"
              >
                {{ namesFeedback.text }}
              </p>
            </div>

            <button
              v-else
              type="button"
              class="flex w-full items-center justify-center gap-2 px-5 py-4 text-sm font-medium text-slate-500 transition-colors hover:text-blue-600"
              @click="startCreateName"
            >
              <Plus class="h-4 w-4" aria-hidden="true" />
              <span>新建成员</span>
            </button>
          </div>
        </div>
      </template>
    </main>

    <!-- Early Finish Confirmation Modal (Before 18:45) -->
    <div
      v-if="showEarlyFinishModal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="early-finish-dialog-title"
      class="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 px-4"
      @click.self="showEarlyFinishModal = false"
      @keydown.escape="showEarlyFinishModal = false"
    >
      <div class="w-full max-w-sm rounded-xl border border-slate-200 bg-white p-6 shadow-lg space-y-5">
        <p
          id="early-finish-dialog-title"
          class="text-[15px] font-medium leading-relaxed text-slate-900"
        >
          确定在 18:45 以前结束考勤吗？
        </p>

        <div class="flex items-center justify-end gap-2.5">
          <button
            type="button"
            :disabled="finishTodayMutation.isPending.value"
            class="inline-flex h-9 items-center justify-center rounded-lg border border-slate-200 bg-white px-4 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
            @click="showEarlyFinishModal = false"
          >
            取消
          </button>
          <button
            type="button"
            :disabled="finishTodayMutation.isPending.value"
            class="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-4 text-sm font-medium text-white transition-colors hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 disabled:opacity-60 whitespace-nowrap"
            @click="confirmEarlyFinish"
          >
            <Loader2
              v-if="finishTodayMutation.isPending.value"
              class="h-3.5 w-3.5 animate-spin"
              aria-hidden="true"
            />
            <span>确定</span>
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
