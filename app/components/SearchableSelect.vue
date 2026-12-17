<script setup lang="ts">
import { Check, Plus, Search, X } from 'lucide-vue-next';
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { filterAndSortNames } from '~/utils/pinyinMatch';

interface Props {
  modelValue: string;
  options: string[];
  loading?: boolean;
  placeholder?: string;
  inputId?: string;
  allowCustom?: boolean;
  invalid?: boolean;
}

const props = withDefaults(defineProps<Props>(), {
  loading: false,
  placeholder: '选择...',
  inputId: 'name-select',
  allowCustom: true,
  invalid: false,
});

const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void;
}>();

const containerRef = ref<HTMLElement | null>(null);
const inputRef = ref<HTMLInputElement | null>(null);
const listRef = ref<HTMLElement | null>(null);

const isOpen = ref(false);
const searchQuery = ref(props.modelValue);
const highlightedIndex = ref(0);

watch(
  () => props.modelValue,
  (nextValue) => {
    if (!isOpen.value) {
      searchQuery.value = nextValue;
    }
  },
);

const trimmedQuery = computed(() => searchQuery.value.trim());

const filteredOptions = computed(() => {
  if (!trimmedQuery.value) return [];
  return filterAndSortNames(props.options, trimmedQuery.value);
});

const hasExactMatch = computed(() => {
  const query = trimmedQuery.value.toLowerCase();
  if (!query) return true;
  return props.options.some((option) => option.toLowerCase() === query);
});

const showCustomOption = computed(
  () => props.allowCustom && trimmedQuery.value.length > 0 && !hasExactMatch.value,
);

const shouldShowDropdown = computed(
  () => isOpen.value && trimmedQuery.value.length > 0,
);

const totalItems = computed(
  () => filteredOptions.value.length + (showCustomOption.value ? 1 : 0),
);

watch([filteredOptions, showCustomOption], () => {
  highlightedIndex.value = 0;
});

function closeDropdown(commitTypedValue = false) {
  if (!isOpen.value) return;
  isOpen.value = false;
  if (commitTypedValue) {
    const typed = trimmedQuery.value;
    if (!typed) {
      emit('update:modelValue', '');
      searchQuery.value = '';
      return;
    }
    const exactOption = props.options.find(
      (option) => option.toLowerCase() === typed.toLowerCase(),
    );
    if (exactOption) {
      emit('update:modelValue', exactOption);
      searchQuery.value = exactOption;
    } else if (props.allowCustom && filteredOptions.value.length === 0) {
      emit('update:modelValue', typed);
      searchQuery.value = typed;
    } else {
      searchQuery.value = props.modelValue;
    }
  } else {
    searchQuery.value = props.modelValue;
  }
}

function selectOption(value: string) {
  emit('update:modelValue', value);
  searchQuery.value = value;
  isOpen.value = false;
}

function clearSelection() {
  emit('update:modelValue', '');
  searchQuery.value = '';
  isOpen.value = false;
  nextTick(() => {
    inputRef.value?.focus();
  });
}

function onInput(event: Event) {
  const value = (event.target as HTMLInputElement).value;
  searchQuery.value = value;
  const trimmed = value.trim();
  isOpen.value = trimmed.length > 0;
  if (!trimmed) {
    emit('update:modelValue', '');
    return;
  }
  const exactOption = props.options.find(
    (option) => option.toLowerCase() === trimmed.toLowerCase(),
  );
  if (exactOption) {
    emit('update:modelValue', exactOption);
  } else if (props.modelValue) {
    emit('update:modelValue', '');
  }
}

function scrollHighlightedIntoView() {
  nextTick(() => {
    if (!listRef.value) return;
    const item = listRef.value.querySelector<HTMLElement>(
      `[data-option-index="${highlightedIndex.value}"]`,
    );
    item?.scrollIntoView({ block: 'nearest' });
  });
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'ArrowDown') {
    if (!trimmedQuery.value) return;
    event.preventDefault();
    if (!isOpen.value) {
      isOpen.value = true;
      return;
    }
    if (totalItems.value > 0) {
      highlightedIndex.value = (highlightedIndex.value + 1) % totalItems.value;
      scrollHighlightedIntoView();
    }
  } else if (event.key === 'ArrowUp') {
    if (!trimmedQuery.value) return;
    event.preventDefault();
    if (!isOpen.value) {
      isOpen.value = true;
      return;
    }
    if (totalItems.value > 0) {
      highlightedIndex.value =
        (highlightedIndex.value - 1 + totalItems.value) % totalItems.value;
      scrollHighlightedIntoView();
    }
  } else if (event.key === 'Enter') {
    if (!shouldShowDropdown.value) return;
    event.preventDefault();
    if (highlightedIndex.value < filteredOptions.value.length) {
      const picked = filteredOptions.value[highlightedIndex.value];
      if (picked !== undefined) selectOption(picked);
    } else if (showCustomOption.value) {
      selectOption(trimmedQuery.value);
    }
  } else if (event.key === 'Escape') {
    if (!isOpen.value) return;
    event.preventDefault();
    closeDropdown(false);
    inputRef.value?.blur();
  } else if (event.key === 'Tab') {
    closeDropdown(true);
  }
}

function handleOutsideClick(event: MouseEvent) {
  if (!containerRef.value) return;
  if (!containerRef.value.contains(event.target as Node)) {
    closeDropdown(true);
  }
}

onMounted(() => {
  document.addEventListener('mousedown', handleOutsideClick);
});

onUnmounted(() => {
  document.removeEventListener('mousedown', handleOutsideClick);
});
</script>

<template>
  <div ref="containerRef" class="relative w-full">
    <div class="relative flex items-center">
      <Search
        class="pointer-events-none absolute left-3.5 h-4 w-4 text-slate-400"
        aria-hidden="true"
      />
      <input
        :id="inputId"
        ref="inputRef"
        type="text"
        role="combobox"
        autocomplete="off"
        :aria-expanded="shouldShowDropdown"
        aria-autocomplete="list"
        :aria-controls="`${inputId}-listbox`"
        :value="searchQuery"
        :placeholder="placeholder"
        :aria-invalid="invalid"
        class="h-11 w-full rounded-lg border bg-white pl-10 pr-10 text-[15px] text-slate-900 placeholder:text-slate-400 transition-colors duration-150 focus:outline-none focus:ring-2"
        :class="
          invalid
            ? 'border-red-400 hover:border-red-500 focus:border-red-500 focus:ring-red-500/15'
            : 'border-slate-300 hover:border-slate-400 focus:border-blue-600 focus:ring-blue-600/15'
        "
        @input="onInput"
        @keydown="onKeydown"
      />

      <button
        v-if="searchQuery"
        type="button"
        class="absolute right-2 flex h-7 w-7 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
        aria-label="清空已选名字"
        @mousedown.prevent
        @click="clearSelection"
      >
        <X class="h-4 w-4" />
      </button>
    </div>

    <div
      v-if="shouldShowDropdown"
      :id="`${inputId}-listbox`"
      role="listbox"
      class="absolute z-30 mt-1.5 w-full overflow-hidden rounded-lg border border-slate-200 bg-white shadow-lg shadow-slate-900/5"
    >
      <div
        v-if="loading"
        class="border-b border-slate-100 bg-slate-50/70 px-3.5 py-2 text-xs text-slate-500"
      >
        正在加载名单…
      </div>

      <ul ref="listRef" class="max-h-64 overflow-y-auto py-1">
        <li
          v-for="(option, index) in filteredOptions"
          :key="option"
          :data-option-index="index"
          role="option"
          :aria-selected="option === modelValue"
          class="flex cursor-pointer items-center justify-between px-3.5 py-2.5 text-[15px] transition-colors"
          :class="[
            index === highlightedIndex ? 'bg-blue-50 text-blue-900' : 'text-slate-800 hover:bg-slate-50',
            option === modelValue ? 'font-medium text-blue-700' : '',
          ]"
          @mouseenter="highlightedIndex = index"
          @mousedown.prevent="selectOption(option)"
        >
          <span class="truncate">{{ option }}</span>
          <Check
            v-if="option === modelValue"
            class="h-4 w-4 shrink-0 text-blue-600"
            aria-hidden="true"
          />
        </li>

        <li
          v-if="showCustomOption"
          :data-option-index="filteredOptions.length"
          role="option"
          :aria-selected="trimmedQuery === modelValue"
          class="flex cursor-pointer items-center gap-2 px-3.5 py-2.5 text-[15px] text-blue-700 transition-colors"
          :class="[
            filteredOptions.length > 0 ? 'border-t border-slate-100' : '',
            highlightedIndex === filteredOptions.length
              ? 'bg-blue-50'
              : 'hover:bg-slate-50',
          ]"
          @mouseenter="highlightedIndex = filteredOptions.length"
          @mousedown.prevent="selectOption(trimmedQuery)"
        >
          <Plus class="h-4 w-4 shrink-0" aria-hidden="true" />
          <span class="truncate">使用自定义名字「{{ trimmedQuery }}」</span>
        </li>

        <li
          v-if="!loading && filteredOptions.length === 0 && !showCustomOption"
          class="px-3.5 py-6 text-center text-sm text-slate-400"
        >
          未找到匹配的成员
        </li>
      </ul>
    </div>
  </div>
</template>
