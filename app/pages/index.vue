<script setup lang="ts">
import { useMutation, useQuery, useQueryClient } from '@tanstack/vue-query';
import { AlertCircle, CheckCircle2, Loader2, RotateCcw } from 'lucide-vue-next';
import { computed, onMounted, ref, watch } from 'vue';
import { useLocalSubmissionsStore } from '~/stores/localSubmissions';
import { formatDateTime } from '~/utils/formatDate';
import { getTrpcErrorCode, getTrpcErrorMessage } from '~/utils/trpcError';

useHead({ title: '请求帮忙考勤' });

const MAX_NOTE_LENGTH = 500;
const trpc = useTrpc();
const queryClient = useQueryClient();
const localSubmissions = useLocalSubmissionsStore();

onMounted(() => {
  localSubmissions.hydrate();
});

const selectedName = ref('');
const note = ref('');
const formError = ref('');
const conflictMessage = ref('');

interface SubmittedRecord {
  id: number;
  hashCode: string;
  name: string;
  note: string;
  status: 'pending' | 'completed' | 'withdrawn' | 'withdrawn_expired';
  createdAt: string;
}

const submittedRecord = ref<SubmittedRecord | null>(null);

const {
  data: namesData,
  isPending: loadingNames,
  error: namesQueryError,
} = useQuery({
  queryKey: ['names', 'list'],
  queryFn: () => trpc.names.list.query(),
});

const nameOptions = computed(() => (namesData.value ?? []).map((item) => item.name));
const loadError = computed(() =>
  namesQueryError.value
    ? getTrpcErrorMessage(namesQueryError.value, '加载成员名单失败，可直接手动输入名字')
    : '',
);

const trimmedSelectedName = computed(() => selectedName.value.trim());

watch(trimmedSelectedName, () => {
  formError.value = '';
  conflictMessage.value = '';
});

const { data: pendingCheckData } = useQuery({
  queryKey: computed(() => ['requests', 'checkPending', trimmedSelectedName.value]),
  queryFn: () => trpc.requests.checkPending.query({ name: trimmedSelectedName.value }),
  enabled: computed(() => trimmedSelectedName.value.length > 0),
  staleTime: 0,
});

const { data: scheduleData } = useQuery({
  queryKey: ['requests', 'scheduleStatus'],
  queryFn: () => trpc.requests.scheduleStatus.query(),
  staleTime: 15_000,
});

const scheduleHintText = computed(() => {
  const s = scheduleData.value;
  if (!s) return '';
  if (s.manuallyFinished && s.manualFinishedTime) {
    return `本日考勤已于 ${s.manualFinishedTime} 结束，将为 ${s.targetMonth} 月 ${s.targetDay} 日申请考勤`;
  }
  return `将为 ${s.targetMonth} 月 ${s.targetDay} 日申请考勤`;
});

const submissionBlockMessage = computed(() => {
  if (conflictMessage.value) return conflictMessage.value;
  if (pendingCheckData.value?.isPermanent) return '该同学已申请常驻考勤';
  if (pendingCheckData.value?.hasPending) return '该同学今天已申请考勤';
  return '';
});

const isSubmissionBlocked = computed(() => Boolean(submissionBlockMessage.value));

const submitMutation = useMutation({
  mutationFn: (payload: { name: string; note: string }) =>
    trpc.requests.submit.mutate(payload),
  onSuccess: (data) => {
    submittedRecord.value = data.request;
    localSubmissions.addHash(data.request.hashCode);
    queryClient.invalidateQueries({ queryKey: ['requests'] });
  },
  onError: (error) => {
    if (getTrpcErrorCode(error) === 'CONFLICT') {
      conflictMessage.value = getTrpcErrorMessage(error, '该同学今天已申请考勤');
      queryClient.invalidateQueries({
        queryKey: ['requests', 'checkPending', trimmedSelectedName.value],
      });
      return;
    }
    formError.value = getTrpcErrorMessage(error, '提交失败，请检查网络连接后重试');
  },
});

function handleSubmit() {
  formError.value = '';
  const trimmedName = trimmedSelectedName.value;

  if (!trimmedName) {
    formError.value = '请先选择或输入你的名字';
    return;
  }

  if (isSubmissionBlocked.value) {
    return;
  }

  if (note.value.trim().length > MAX_NOTE_LENGTH) {
    formError.value = `备注内容不能超过 ${MAX_NOTE_LENGTH} 个字`;
    return;
  }

  submitMutation.mutate({ name: trimmedName, note: note.value.trim() });
}

function resetForm() {
  submittedRecord.value = null;
  selectedName.value = '';
  note.value = '';
  formError.value = '';
  conflictMessage.value = '';
}
</script>

<template>
  <div class="min-h-screen flex flex-col bg-slate-50 text-slate-900">
    <!-- Top Bar -->
    <header class="border-b border-slate-200 bg-white">
      <div class="mx-auto flex h-14 max-w-5xl items-center justify-between gap-8 px-4 sm:px-6">
        <NuxtLink
          to="/"
          class="text-[15px] font-semibold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
        >
          考勤协助
        </NuxtLink>

        <nav class="flex items-center gap-6">
          <NuxtLink
            v-if="localSubmissions.hasSubmissions"
            to="/records"
            class="text-sm font-medium text-slate-600 transition-colors hover:text-slate-900 hover:underline underline-offset-4 whitespace-nowrap shrink-0"
          >
            提交记录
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

    <!-- Main Form Workspace -->
    <main class="flex flex-1 items-start justify-center px-4 py-10 sm:px-6 sm:py-16">
      <section class="w-full max-w-[560px]">
        <div class="rounded-xl border border-slate-200 bg-white p-6 sm:p-10">
          <!-- Confirmation State -->
          <div v-if="submittedRecord" class="space-y-6">
            <div class="flex items-start gap-3.5">
              <CheckCircle2
                class="mt-0.5 h-6 w-6 shrink-0 text-emerald-600"
                aria-hidden="true"
              />
              <div class="space-y-1">
                <h1 class="text-2xl font-bold tracking-tight text-slate-900 text-balance">
                  请求已提交
                </h1>
                <p class="text-sm text-slate-500">
                  你的帮忙考勤请求已记录，管理员可在后台查看处理。
                </p>
              </div>
            </div>

            <dl class="divide-y divide-slate-100 border-y border-slate-200 text-sm">
              <div class="flex items-baseline justify-between gap-4 py-3.5">
                <dt class="text-slate-500 shrink-0">记录编号</dt>
                <dd class="font-mono text-xs font-medium tabular-nums text-slate-700 text-right">
                  #{{ submittedRecord.hashCode }}
                </dd>
              </div>
              <div class="flex items-baseline justify-between gap-4 py-3.5">
                <dt class="text-slate-500 shrink-0">你的名字</dt>
                <dd class="font-medium text-slate-900 text-right">{{ submittedRecord.name }}</dd>
              </div>
              <div class="flex items-baseline justify-between gap-4 py-3.5">
                <dt class="text-slate-500 shrink-0">备注说明</dt>
                <dd class="text-slate-800 text-right break-words max-w-[340px]">
                  {{ submittedRecord.note || '无备注' }}
                </dd>
              </div>
              <div class="flex items-baseline justify-between gap-4 py-3.5">
                <dt class="text-slate-500 shrink-0">提交时间</dt>
                <dd class="font-mono text-xs tabular-nums text-slate-600 text-right">
                  {{ formatDateTime(submittedRecord.createdAt) }}
                </dd>
              </div>
            </dl>

            <div class="flex flex-col sm:flex-row items-center gap-3 pt-1">
              <button
                type="button"
                class="inline-flex h-11 w-full sm:w-auto items-center justify-center gap-2 rounded-lg bg-blue-600 px-5 text-sm font-medium text-white transition-colors hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 whitespace-nowrap"
                @click="resetForm"
              >
                <RotateCcw class="h-4 w-4" aria-hidden="true" />
                <span>继续提交新请求</span>
              </button>
              <NuxtLink
                to="/records"
                class="inline-flex h-11 w-full sm:w-auto items-center justify-center rounded-lg border border-slate-200 bg-white px-5 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 hover:text-slate-900 whitespace-nowrap"
              >
                提交记录
              </NuxtLink>
            </div>
          </div>

          <!-- Submission Form -->
          <form v-else novalidate @submit.prevent="handleSubmit">
            <header class="border-b border-slate-100 pb-5 text-center">
              <h1 class="text-2xl sm:text-[28px] font-bold tracking-tight text-slate-900 text-balance">
                请求帮忙考勤
              </h1>
            </header>

            <div class="mt-6 space-y-5">
              <!-- Name Select Field -->
              <div class="space-y-2">
                <label
                  for="applicant-name"
                  class="block text-sm font-medium text-slate-800"
                >
                  你的名字
                </label>

                <SearchableSelect
                  v-model="selectedName"
                  input-id="applicant-name"
                  :options="nameOptions"
                  :loading="loadingNames"
                  :invalid="isSubmissionBlocked"
                  placeholder="选择..."
                  :allow-custom="true"
                />

                <p
                  v-if="submissionBlockMessage"
                  role="alert"
                  class="text-xs text-red-600"
                >
                  {{ submissionBlockMessage }}
                </p>

                <p v-else-if="loadError" class="text-xs text-amber-700">
                  {{ loadError }}
                </p>
              </div>

              <!-- Optional Note Field -->
              <div class="space-y-2">
                <label for="attendance-note" class="block text-sm font-medium text-slate-800">
                  备注
                  <span class="ml-1.5 text-xs font-normal text-slate-400">选填</span>
                </label>

                <textarea
                  id="attendance-note"
                  v-model="note"
                  rows="4"
                  :maxlength="MAX_NOTE_LENGTH"
                  class="block w-full resize-y rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-[15px] leading-relaxed text-slate-900 placeholder:text-slate-400 transition-colors duration-150 hover:border-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/15"
                />
              </div>
            </div>

            <!-- Inline Error Feedback -->
            <div
              v-if="formError"
              role="alert"
              class="mt-4 flex items-center gap-2.5 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700"
            >
              <AlertCircle class="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{{ formError }}</span>
            </div>

            <!-- Schedule Hint & Submit Button -->
            <div class="mt-3 space-y-2.5">
              <p
                v-if="scheduleHintText"
                class="text-left text-xs text-slate-500 tabular-nums"
              >
                {{ scheduleHintText }}
              </p>

              <button
                type="submit"
                :disabled="submitMutation.isPending.value || isSubmissionBlocked"
                class="inline-flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-6 text-[15px] font-medium text-white transition-colors duration-150 hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 disabled:opacity-50 whitespace-nowrap"
              >
                <Loader2
                  v-if="submitMutation.isPending.value"
                  class="h-4 w-4 animate-spin"
                  aria-hidden="true"
                />
                <span>{{ submitMutation.isPending.value ? '正在提交…' : '提交' }}</span>
              </button>
            </div>
          </form>
        </div>
      </section>
    </main>
  </div>
</template>
