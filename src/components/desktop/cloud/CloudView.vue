<script setup lang="ts">

import { computed, onMounted, ref, watch } from 'vue';
import cloudIcon from '@/assets/icons/cloud.svg?url';
import infoIcon from '@/assets/icons/info.svg?url';
import EmptyPlaceholder from '@/components/common/EmptyPlaceholder.vue';
import MoveDialog from '@/components/common/MoveDialog.vue';
import { cipherReady, ENCRYPTED_EXTENSION } from '@/composables/useCipher';
import { useCloud } from '@/composables/useCloud';
import { useDesktopExplorerContext } from '@/composables/useDesktopExplorerContext';
import { useI18n } from '@/i18n';
import { listCloudFolder, stopCloudRestore } from '@/services/cloud';
import type { CloudEntry, CloudFolder } from '@/types/cloud';
import { messageOf } from '@/utils/errors';
import { fileIconOf } from '@/utils/fileIcons';
import formatSize from '@/utils/fileUtils';

const { locale, t } = useI18n();
const { cloudRestored, folderNodes } = useDesktopExplorerContext();
const { disks, restore, reasonOf, start } = useCloud();

const diskId = ref(disks.value[0]?.id ?? '');
const disk = computed(() => disks.value.find((item) => item.id === diskId.value));
/** Folders opened below the one of the disk. */
const opened = ref<CloudFolder[]>([]);
const entries = ref<CloudEntry[]>([]);
const next = ref<string | null>(null);
const selected = ref<string[]>([]);
const loading = ref(false);
const error = ref('');
const choosing = ref(false);
const decrypting = ref(true);
let latest = 0;

const trail = computed<CloudFolder[]>(() => [
  { id: null, name: disk.value?.name ?? '' },
  ...opened.value,
]);
const folderId = computed(() => opened.value.at(-1)?.id ?? null);
const allSelected = computed(
  () => entries.value.length > 0 && selected.value.length === entries.value.length,
);
/** Folders may hold encrypted copies, which are known only once restored. */
const mayDecrypt = computed(
  () =>
    cipherReady.value &&
    entries.value.some(
      (entry) =>
        selected.value.includes(entry.id) &&
        (entry.folder || entry.name.toLowerCase().endsWith(ENCRYPTED_EXTENSION)),
    ),
);
const dates = computed(
  () => new Intl.DateTimeFormat(locale.value, { dateStyle: 'medium', timeStyle: 'short' }),
);

/** Reads the open folder, or the rest of it. Only the latest request may change the list. */
async function load(more = false) {
  const current = ++latest;
  if (!more) {
    entries.value = [];
    selected.value = [];
    next.value = null;
  }
  loading.value = true;
  error.value = '';
  try {
    const listing = await listCloudFolder(diskId.value, folderId.value, next.value);
    if (current === latest) {
      entries.value = [...entries.value, ...listing.files];
      next.value = listing.next;
    }
  } catch (cause) {
    if (current === latest) {
      error.value = reasonOf(messageOf(cause, ''));
    }
  } finally {
    if (current === latest) {
      loading.value = false;
    }
  }
}

function openFolder(entry: CloudEntry) {
  opened.value = [...opened.value, { id: entry.id, name: entry.name }];
  void load();
}

function returnTo(index: number) {
  opened.value = opened.value.slice(0, index);
  void load();
}

function toggleAll() {
  selected.value = allSelected.value ? [] : entries.value.map((entry) => entry.id);
}

function restoreTo(destination: string) {
  const ids = selected.value;
  const decrypt = mayDecrypt.value && decrypting.value;
  choosing.value = false;
  selected.value = [];
  void start(diskId.value, folderId.value, ids, destination, decrypt, cloudRestored);
}

watch(diskId, () => {
  opened.value = [];
  void load();
});
onMounted(() => load());

</script>

<template>
  <section class="cloud_view" :aria-label="t.cloud" data-testid="cloud_view">
    <p class="cloud_banner">
      <img class="icon_asset" :src="infoIcon" alt="" aria-hidden="true" />
      <span>{{ t.cloudNote }}</span>
    </p>

    <div class="cloud_toolbar">
      <select
        v-if="disks.length > 1"
        v-model="diskId"
        class="cloud_disk"
        name="cloud_disk"
        :aria-label="t.cloudDisk"
        data-testid="cloud_disk"
      >
        <option v-for="item in disks" :key="item.id" :value="item.id">{{ item.name }}</option>
      </select>
      <nav class="cloud_trail" :aria-label="t.cloudPath">
        <template v-for="(folder, index) in trail" :key="folder.id ?? ''">
          <span v-if="index > 0" aria-hidden="true">/</span>
          <button
            type="button"
            class="cloud_crumb"
            :disabled="index === trail.length - 1"
            :aria-current="index === trail.length - 1 ? 'page' : undefined"
            @click="returnTo(index)"
          >
            {{ folder.name }}
          </button>
        </template>
      </nav>
      <button
        v-if="restore?.running"
        type="button"
        class="button secondary"
        data-testid="cloud_stop"
        @click="stopCloudRestore"
      >
        {{ t.cloudStop }}
      </button>
      <button
        v-else
        type="button"
        class="button primary"
        :disabled="selected.length === 0"
        data-testid="cloud_restore"
        @click="choosing = true"
      >
        {{ t.cloudRestore }}
      </button>
    </div>

    <p v-if="error" class="cloud_error" role="alert">{{ error }}</p>
    <EmptyPlaceholder v-if="loading && entries.length === 0" :title="t.cloudReading" loading />
    <EmptyPlaceholder
      v-else-if="entries.length === 0 && !error"
      :title="t.empty"
      :icon="cloudIcon"
      testid="cloud_empty"
    />

    <div v-if="entries.length" class="cloud_list">
      <label class="cloud_row cloud_head">
        <input
          type="checkbox"
          name="cloud_all"
          :checked="allSelected"
          data-testid="cloud_all"
          @change="toggleAll"
        />
        <span class="cloud_all">{{ t.cloudSelectAll }}</span>
      </label>
      <ul class="cloud_rows">
        <li
          v-for="entry in entries"
          :key="entry.id"
          class="cloud_row"
          :data-testid="`cloud_entry_${entry.id}`"
        >
          <input
            v-model="selected"
            type="checkbox"
            name="cloud_entry"
            :value="entry.id"
            :aria-label="entry.name"
          />
          <img
            class="cloud_icon"
            :src="fileIconOf({ kind: entry.folder ? 'folder' : 'file', name: entry.name })"
            alt=""
            aria-hidden="true"
          />
          <button
            v-if="entry.folder"
            type="button"
            class="cloud_name cloud_folder"
            :title="entry.name"
            @click="openFolder(entry)"
          >
            {{ entry.name }}
          </button>
          <span v-else class="cloud_name nas_selectable" :title="entry.name">{{ entry.name }}</span>
          <span class="cloud_detail">{{ entry.folder ? '' : formatSize(entry.size) }}</span>
          <span class="cloud_detail">{{
            entry.modified === null ? '' : dates.format(entry.modified)
          }}</span>
        </li>
      </ul>
    </div>
    <button
      v-if="next"
      type="button"
      class="button secondary cloud_more"
      :disabled="loading"
      data-testid="cloud_more"
      @click="load(true)"
    >
      {{ t.cloudMore }}
    </button>

    <MoveDialog
      :open="choosing"
      action="restore"
      :count="selected.length"
      :folder-nodes="folderNodes"
      current-path="/"
      @close="choosing = false"
      @confirm="restoreTo"
    >
      <label v-if="mayDecrypt" class="cloud_decrypt">
        <input v-model="decrypting" type="checkbox" data-testid="cloud_decrypt" />
        <span>
          {{ t.cloudDecrypt }}
          <small>{{ t.cloudDecryptHint }}</small>
        </span>
      </label>
    </MoveDialog>
  </section>
</template>

<style scoped lang="scss">

.cloud_view {
  display: grid;
  align-content: start;
  gap: 16px;
  min-height: 0;
  overflow: auto;
}

.cloud_banner {
  @extend %info_banner;
}

.cloud_toolbar {
  @extend %fx_between;
  flex-wrap: wrap;
  gap: 12px;
}

.cloud_disk {
  @extend %text_field;
  width: auto;
  max-width: 240px;
}

.cloud_trail {
  display: flex;
  flex: 1;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
  color: var(--muted);
}

.cloud_crumb {
  max-width: 100%;
  padding: 4px 6px;
  overflow: hidden;
  border-radius: 6px;
  color: var(--accent);
  background: transparent;
  text-overflow: ellipsis;

  &:disabled {
    color: var(--text);
    font-weight: 650;
    cursor: default;
  }
}

.cloud_error {
  margin: 0;
  color: var(--danger, #b12838);
}

.cloud_list {
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--surface);
}

.cloud_rows {
  @extend %reset_list;
}

.cloud_row {
  display: grid;
  grid-template-columns: 20px 24px minmax(0, 1fr) 90px 170px;
  align-items: center;
  gap: 10px;
  min-height: 44px;
  padding: 4px 14px;

  &:hover {
    background: var(--surface-soft);
  }

  input {
    width: 20px;
    height: 20px;
  }
}

.cloud_head {
  border-bottom: 1px solid var(--border);
  color: var(--muted);
  font-size: 13px;
}

.cloud_all {
  grid-column: 2 / -1;
}

.cloud_icon {
  width: 24px;
  height: 24px;
}

.cloud_name {
  @extend %text_ellipsis;
}

.cloud_folder {
  padding: 6px 0;
  color: var(--text);
  background: transparent;
  text-align: left;
}

.cloud_detail {
  color: var(--muted);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.cloud_more {
  justify-self: center;
}

@media (max-width: 720px) {
  .cloud_row {
    grid-template-columns: 20px 24px minmax(0, 1fr);
  }

  .cloud_detail {
    display: none;
  }
}

.cloud_decrypt {
  @extend %fx_row_center;
  gap: 10px;
  margin: 14px 0;
  font-size: 13px;

  input {
    width: 20px;
    height: 20px;
    flex: 0 0 auto;
  }

  small {
    display: block;
    margin-top: 2px;
    color: var(--muted);
    font-size: 12px;
  }
}

</style>
