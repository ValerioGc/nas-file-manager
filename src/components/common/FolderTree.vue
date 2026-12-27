<script setup lang="ts">

import { ref, watch } from 'vue';
import FolderTreeItem from '@/components/common/FolderTreeItem.vue';
import type { FileEntry } from '@/types/files';
import type { FolderNode } from '@/types/folders';

const props = withDefaults(
  defineProps<{
    nodes: FolderNode[];
    selectedPath: string;
    expandAll?: boolean;
    enableDrop?: boolean;
  }>(),
  { expandAll: false, enableDrop: false },
);

const emit = defineEmits<{
  select: [node: FolderNode];
  /** A folder is open and its content has to be read. */
  expand: [path: string];
  'drop-files': [files: FileEntry[], destination: FolderNode];
}>();

const expandedPaths = ref(new Set(['/']));

/** The folders above the selected one and itself, with the group of its disk. */
function selectedTrail(): string[] {
  const segments = props.selectedPath.split('/').filter(Boolean);
  const [disk] = segments;
  const group = props.nodes.find((node) => node.children?.some(({ path }) => path === `/${disk}`));
  return [
    ...(group ? [group.path] : []),
    ...segments.map((_, index) => `/${segments.slice(0, index + 1).join('/')}`),
  ];
}

function expand(paths: string[]) {
  const closed = paths.filter((path) => !expandedPaths.value.has(path));
  expandedPaths.value = new Set([...expandedPaths.value, ...closed]);
  for (const path of closed.filter((path) => path !== '/' && path.startsWith('/'))) {
    emit('expand', path);
  }
}

watch(
  [() => props.nodes, () => props.expandAll],
  ([nodes, expandAll], [, wasExpanded]) => {
    if (expandAll) {
      expandedPaths.value = collectPaths(nodes);
    } else if (wasExpanded) {
      expandedPaths.value = new Set(['/', ...selectedTrail()]);
    }
  },
  { immediate: true },
);

watch([() => props.selectedPath, () => props.nodes.length], () => expand(selectedTrail()), {
  immediate: true,
});

function toggleFolder(path: string) {
  if (expandedPaths.value.has(path)) {
    expandedPaths.value = new Set([...expandedPaths.value].filter((open) => open !== path));
  } else {
    expand([path]);
  }
}

function collectPaths(nodes: FolderNode[]) {
  const paths = new Set<string>();
  for (const node of nodes) {
    if (node.children?.length) {
      paths.add(node.path);
      for (const path of collectPaths(node.children)) {
        paths.add(path);
      }
    }
  }
  return paths;
}

function handleDrop(files: FileEntry[], destination: FolderNode) {
  emit('drop-files', files, destination);
}

</script>

<template>
  <ul class="folder_tree" data-testid="folder_tree">
    <FolderTreeItem
      v-for="node in nodes"
      :key="node.path"
      v-memo="[node, selectedPath, expandedPaths, enableDrop]"
      :node="node"
      :expanded-paths="expandedPaths"
      :selected-path="selectedPath"
      :enable-drop="enableDrop"
      @toggle="toggleFolder"
      @select="emit('select', $event)"
      @drop-files="handleDrop"
    />
  </ul>
</template>

<style scoped lang="scss">

.folder_tree {
  @extend %reset_list;
}

</style>
