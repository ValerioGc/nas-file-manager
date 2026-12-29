<script setup lang="ts">

import { computed } from 'vue';
import menuIcon from '@/assets/icons/menu.svg?url';
import { useDesktopExplorerContext } from '@/composables/useDesktopExplorerContext';
import { useI18n } from '@/i18n';
import FolderBreadcrumb from './FolderBreadcrumb.vue';

const { t } = useI18n();
const { activeNavigation, isMobileSidebar, openSidebar, selectedFolderName } =
  useDesktopExplorerContext();

const hasPath = computed(() => !['cloud', 'trash'].includes(activeNavigation.value));

</script>

<template>
  <header class="header" :class="{ header_empty: !isMobileSidebar && !hasPath }">
    <h1 class="visually_hidden">{{ selectedFolderName }}</h1>
    <button
      v-if="isMobileSidebar"
      class="icon_button header_menu_button"
      :aria-label="t.folders"
      :title="t.folders"
      type="button"
      @click="openSidebar"
    >
      <img class="icon_asset" :src="menuIcon" alt="" aria-hidden="true" />
    </button>
    <FolderBreadcrumb v-if="hasPath" class="header_path" />
  </header>
</template>

<style scoped lang="scss">

.header {
  @extend %fx_row_center;
  gap: 8px;
  margin-bottom: 16px;

  &.header_empty {
    margin-bottom: 0;
  }
}

.header_path {
  flex: 1;
}

.header_menu_button {
  flex: 0 0 auto;
  color: var(--muted);

  .icon_asset {
    width: 22px;
    height: 22px;
  }
}

</style>
