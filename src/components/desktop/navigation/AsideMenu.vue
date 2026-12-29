<script setup lang="ts">

import { computed, onMounted, onBeforeUnmount, toRefs } from 'vue';
import { refreshTrashUsage, useTrash } from '@/composables/useTrash';
import cloudIcon from '@/assets/icons/cloud.svg?url';
import deleteIcon from '@/assets/icons/delete.svg?url';
import gridIcon from '@/assets/icons/grid.svg?url';
import settingsIcon from '@/assets/icons/settings.svg?url';
import shareIcon from '@/assets/icons/share.svg?url';
import starIcon from '@/assets/icons/star.svg?url';
import FolderTree from '@/components/common/FolderTree.vue';
import { useCloud } from '@/composables/useCloud';
import { useDesktopExplorerContext } from '@/composables/useDesktopExplorerContext';
import { usePreferences } from '@/composables/usePreferences';
import { useI18n } from '@/i18n';
import type { FileEntry } from '@/types/files';
import type { FolderNode } from '@/types/folders';
import type { DesktopNavigation, NavigationItem } from '@/types/navigation';

const props = defineProps<{
  folderNodes: FolderNode[];
  isCollapsed: boolean;
  isOpen: boolean;
  selectedFolderPath: string;
  activeNavigation: DesktopNavigation;
}>();

const { folderNodes, isCollapsed, isOpen, selectedFolderPath, activeNavigation } = toRefs(props);

const emit = defineEmits<{
  close: [];
  'select-folder': [folder: FolderNode];
  'expand-folder': [path: string];
  'select-navigation': [navigation: DesktopNavigation];
  toggle: [];
}>();

const { t } = useI18n();
const { preferences } = usePreferences();
const { items: trashItems } = useTrash();
const { disks: cloudDisks } = useCloud();
let usageTimer: ReturnType<typeof setInterval> | undefined;

// The size is measured on the disks, so a hidden page stops asking. Focus brings it up to date on
// return.
function followTrashUsage() {
  clearInterval(usageTimer);
  usageTimer = undefined;
  if (document.visibilityState !== 'hidden') {
    usageTimer = setInterval(() => void refreshTrashUsage(), 60_000);
  }
}

onMounted(() => {
  void refreshTrashUsage();
  followTrashUsage();
  document.addEventListener('visibilitychange', followTrashUsage);
  window.addEventListener('focus', refreshTrashUsage);
});
onBeforeUnmount(() => {
  clearInterval(usageTimer);
  document.removeEventListener('visibilitychange', followTrashUsage);
  window.removeEventListener('focus', refreshTrashUsage);
});
const { moveFilesToDestination, openSettings } = useDesktopExplorerContext();

const sidebarControlLabel = computed(() => {
  if (isOpen.value) {
    return t.value.close;
  }
  if (isCollapsed.value) {
    return t.value.expandSidebar;
  }
  return t.value.collapseSidebar;
});

function handleSidebarControl() {
  if (isOpen.value) {
    emit('close');
    return;
  }
  emit('toggle');
}

const navigationItems = computed<NavigationItem[]>(() => {
  const items: Omit<NavigationItem, 'active'>[] = [
    { id: 'all-files', label: t.value.allFiles, icon: gridIcon },
    { id: 'favorites', label: t.value.favorites, icon: starIcon },
    { id: 'shared', label: t.value.shared, icon: shareIcon },
    { id: 'cloud', label: t.value.cloud, icon: cloudIcon },
    { id: 'trash', label: t.value.trash, icon: deleteIcon },
  ];
  return items
    .filter((item) => item.id !== 'trash' || trashItems.value > 0)
    .filter((item) => item.id !== 'cloud' || cloudDisks.value.length > 0)
    .map((item) => ({ ...item, active: activeNavigation.value === item.id }));
});

function handleNavigationClick(item: NavigationItem) {
  emit('select-navigation', item.id);
}

function showSettings() {
  openSettings();
  if (isOpen.value) {
    emit('close');
  }
}

function handleFolderDrop(files: FileEntry[], destination: FolderNode) {
  void moveFilesToDestination(files, destination.path);
}

</script>

<template>
  <aside
    class="sidebar"
    :class="{
      collapsed: isCollapsed,
      open: isOpen,
      colored_navigation: preferences.coloredNavigation,
    }"
  >
    <button
      class="icon_button sidebar_toggle"
      :aria-label="sidebarControlLabel"
      :title="sidebarControlLabel"
      type="button"
      @click="handleSidebarControl"
    >
      <svg
        class="sidebar_toggle_icon"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.8"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <rect x="3" y="4" width="18" height="16" rx="2"></rect>
        <path d="M9 4v16"></path>
        <path v-if="isOpen || !isCollapsed" d="M19 12h-5M17 9l-3 3 3 3"></path>
        <path v-else d="M14 12h5M16 9l3 3-3 3"></path>
      </svg>
    </button>

    <div class="sidebar_scroll_area">
      <nav class="navigation" :aria-label="t.menu">
        <button
          v-for="item in navigationItems"
          :key="item.id"
          class="nav_item"
          :class="{ active: item.active }"
          type="button"
          :data-testid="`nav_${item.id}`"
          @click="handleNavigationClick(item)"
        >
          <img class="icon_asset nav_icon" :src="item.icon" alt="" aria-hidden="true" />
          <span class="sidebar_label">{{ item.label }}</span>
        </button>
      </nav>

      <section class="folder_tree_section" :aria-label="t.folders">
        <div class="sidebar_section_heading">
          <span class="sidebar_label">{{ t.folders }}</span>
          <span class="sidebar_section_line"></span>
        </div>

        <FolderTree
          :nodes="folderNodes"
          :selected-path="activeNavigation === 'all-files' ? selectedFolderPath : ''"
          :enable-drop="true"
          @expand="emit('expand-folder', $event)"
          @select="emit('select-folder', $event)"
          @drop-files="handleFolderDrop"
        />
      </section>
    </div>

    <div class="sidebar_footer">
      <button
        class="nav_item"
        type="button"
        :aria-label="t.settings"
        :title="isCollapsed ? t.settings : undefined"
        data-testid="open_settings"
        @click="showSettings"
      >
        <img class="icon_asset nav_icon" :src="settingsIcon" alt="" aria-hidden="true" />
        <span class="sidebar_label">{{ t.settings }}</span>
      </button>
    </div>
  </aside>
</template>

<style scoped lang="scss">

@use '@/styles/partials/tokens' as *;

.sidebar {
  @extend %fx_column;
  position: relative;
  z-index: 11;
  width: clamp($desktop-sidebar-min, 20vw, $desktop-sidebar-max);
  min-width: $desktop-sidebar-min;
  max-width: $desktop-sidebar-max;
  flex: 0 0 clamp($desktop-sidebar-min, 20vw, $desktop-sidebar-max);
  flex-direction: column;
  overflow: hidden;
  border-right: 1px solid var(--border);
  background: var(--surface);
  transition:
    width 0.2s ease,
    flex-basis 0.2s ease,
    transform 0.2s ease;

  &.colored_navigation {
    border-color: color-mix(in srgb, var(--accent) 45%, var(--border));
  }

  &.collapsed {
    width: $desktop-sidebar-collapsed;
    flex-basis: $desktop-sidebar-collapsed;

    .sidebar_scroll_area,
    .sidebar_footer {
      padding-right: 8px;
      padding-left: 8px;
    }

    .sidebar_label,
    .folder_tree_section {
      display: none;
    }

    .nav_item {
      justify-content: center;
      padding-right: 8px;
      padding-left: 8px;
    }

    .sidebar_toggle {
      right: auto;
      left: 50%;
      width: 26px;
      transform: translateX(-50%);
    }

    .navigation {
      width: 100%;
    }
  }

  @media (max-width: $mobile-breakpoint) {
    position: fixed;
    z-index: 25;
    inset: 0 auto 0 0;
    width: min(300px, 84vw);
    min-width: 0;
    max-width: none;
    flex-basis: auto;
    transform: translateX(-100%);
    box-shadow: var(--shadow);

    &.open {
      transform: translateX(0);
    }

    &.collapsed {
      width: 248px;
      flex-basis: 248px;

      .sidebar_scroll_area {
        padding: $sidebar_top_padding 0.65rem $sidebar_content_padding;
      }

      .sidebar_footer {
        padding: 8px 0.65rem;
      }

      .sidebar_label,
      .folder_tree_section {
        display: block;
      }

      .sidebar_toggle {
        right: 0.65rem;
        left: auto;
        width: 34px;
        transform: none;
      }

      .nav_item {
        justify-content: initial;
        padding-right: initial;
        padding-left: initial;
      }
    }
  }

  &_scroll_area {
    min-height: 0;
    flex: 1;
    overflow-x: hidden;
    overflow-y: auto;
    padding: $sidebar_top_padding 0.65rem $sidebar_content_padding;
    scrollbar-width: thin;
  }
}

.sidebar_toggle {
  position: absolute;
  z-index: 1;
  top: 8px;
  right: 0.65rem;
  color: var(--muted);

  &:hover,
  &:focus-visible {
    color: var(--accent);
    background: var(--accent-soft);
  }
}

.sidebar_toggle_icon {
  display: block;
  width: 20px;
  height: 20px;
  color: currentColor;
}

.navigation {
  display: grid;
  gap: 2px;
}

.sidebar_footer {
  flex: 0 0 auto;
  padding: 8px 0.65rem;
  border-top: 1px solid var(--border);
}

.navigation,
.sidebar_footer {
  .nav_item {
    @extend %fx_row_center;
    gap: 13px;
    width: 100%;
    padding: 10px 14px;
    border-radius: 10px;
    color: var(--muted);
    background: transparent;
    text-align: left;
  }

  .nav_item.active {
    color: var(--accent);
    background: var(--navigation-selected, var(--accent-soft));
    box-shadow: var(--navigation-marker, none);
    font-weight: 650;
  }

  .nav_item:hover {
    background: var(--navigation-hover, var(--surface-soft));
  }

  .nav_item:focus-visible {
    outline: var(--navigation-focus, none);
    outline-offset: -2px;
  }

  .nav_icon {
    width: 18px;
    font-size: 18px;
    text-align: center;
  }
}

.folder_tree_section {
  min-height: 0;
  margin-top: 1rem;

  .sidebar_section_heading {
    @extend %fx_row_center;
    gap: 10px;
    margin: 0 12px 9px;
    color: var(--muted);
    font-size: 10px;
    font-weight: 750;
    letter-spacing: 0.12em;
    text-transform: uppercase;
  }

  .sidebar_section_line {
    height: 1px;
    flex: 1;
    background: var(--border);
  }
}

</style>
