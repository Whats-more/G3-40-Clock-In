import { defineStore } from 'pinia';
import { ref } from 'vue';

export type AdminTab = 'requests' | 'names';

export const useAdminUiStore = defineStore('adminUi', () => {
  const activeTab = ref<AdminTab>('requests');
  const requestSearch = ref('');
  const namesSearch = ref('');

  function resetFilters() {
    requestSearch.value = '';
    namesSearch.value = '';
  }

  return {
    activeTab,
    requestSearch,
    namesSearch,
    resetFilters,
  };
});
