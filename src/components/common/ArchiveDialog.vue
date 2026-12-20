<script setup lang="ts">

import { computed, nextTick, ref, useTemplateRef, watch } from 'vue';
import archiveIcon from '@/assets/icons/thumbnail-archive.svg?url';
import closeIcon from '@/assets/icons/close.svg?url';
import BaseModal from '@/components/common/BaseModal.vue';
import EmptyPlaceholder from '@/components/common/EmptyPlaceholder.vue';
import { useI18n } from '@/i18n';
import type { ArchiveFailure, FileEntry } from '@/types/files';
import { listArchive } from '@/services/filesystem';
import { fileIconOf } from '@/utils/fileIcons';
import formatSize from '@/utils/fileUtils';
import { messageOf } from '@/utils/errors';

type ArchiveState = 'loading' | 'locked' | 'listed' | 'failed';

// The dialog reads the archive itself. It is open while `archive` is set.
const props = defineProps<{
  archive: FileEntry | null;
}>();

const emit = defineEmits<{
  close: [];
}>();

const { t } = useI18n();
const input = useTemplateRef<HTMLInputElement>('input');
const password = ref('');
const entries = ref<FileEntry[]>([]);
const state = ref<ArchiveState>('loading');
const isLoading = ref(false);
const error = ref('');
let reading = 0;

const failures = computed<Record<ArchiveFailure, string>>(() => ({
  archive_password_required: '',
  archive_password_wrong: t.value.archivePasswordWrong,
  archive_unreadable: t.value.archiveUnreadable,
  archive_unsupported: t.value.archiveUnsupported,
}));

const rows = computed(() =>
  entries.value
    .map((entry) => {
      const path = entry.path.replace(/^\//, '');
      return { ...entry, path, parent: path.slice(0, -entry.name.length - 1) };
    })
    .sort((one, other) => one.path.localeCompare(other.path)),
);

const summary = computed(() =>
  rows.value.length === 1
    ? t.value.archiveItem
    : t.value.archiveItems.replace('{count}', String(rows.value.length)),
);

function refuse(reason: unknown) {
  const code = messageOf(reason, '');
  const failure = code in failures.value ? (code as ArchiveFailure) : 'archive_unreadable';
  error.value = failures.value[failure];
  state.value = failure.startsWith('archive_password') ? 'locked' : 'failed';
  if (state.value === 'locked') {
    void nextTick(() => {
      input.value?.focus();
      input.value?.select();
    });
  }
}

async function read(path: string, secret?: string) {
  const current = ++reading;
  error.value = '';
  isLoading.value = true;
  try {
    const listed = await listArchive(path, secret);
    if (current === reading) {
      entries.value = listed;
      password.value = '';
      state.value = 'listed';
    }
  } catch (reason) {
    if (current === reading) {
      refuse(reason);
    }
  } finally {
    if (current === reading) {
      isLoading.value = false;
    }
  }
}

watch(
  () => props.archive,
  (archive) => {
    password.value = '';
    entries.value = [];
    error.value = '';
    state.value = 'loading';
    if (archive) {
      void read(archive.path);
    } else {
      reading += 1;
      isLoading.value = false;
    }
  },
  { immediate: true },
);

function submit() {
  if (props.archive && password.value && !isLoading.value) {
    void read(props.archive.path, password.value);
  }
}

/** An archive being read stays open until it answers. */
function close() {
  if (!isLoading.value) {
    emit('close');
  }
}

</script>

<template>
  <BaseModal
    :open="Boolean(archive)"
    :aria-label="t.openArchive"
    content-class="archive_dialog"
    @close="close"
  >
    <header class="archive_dialog_header">
      <img class="archive_dialog_icon" :src="archiveIcon" alt="" aria-hidden="true" />
      <div class="archive_dialog_title">
        <h2 class="nas_selectable" :title="archive?.name">{{ archive?.name }}</h2>
        <p>{{ state === 'listed' && rows.length ? summary : t.archive }}</p>
      </div>
      <button
        class="icon_button archive_dialog_close"
        :aria-label="t.close"
        :title="t.close"
        type="button"
        @click="close"
      >
        <img class="icon_asset" :src="closeIcon" alt="" aria-hidden="true" />
      </button>
    </header>

    <EmptyPlaceholder
      v-if="state === 'loading'"
      class="archive_dialog_loading"
      :title="t.loadingArchive"
      loading
    />

    <form v-else-if="state === 'locked'" class="archive_dialog_unlock" @submit.prevent="submit">
      <p>{{ t.archiveProtected }}</p>
      <label for="archive-password">{{ t.archivePassword }}</label>
      <input
        id="archive-password"
        ref="input"
        v-model="password"
        class="archive_dialog_input"
        type="password"
        autocomplete="off"
        :aria-invalid="Boolean(error)"
        :aria-describedby="error ? 'archive-password-error' : undefined"
        @input="error = ''"
      />
      <p v-if="error" id="archive-password-error" class="archive_dialog_error" role="alert">
        {{ error }}
      </p>
      <div class="archive_dialog_actions">
        <button class="button secondary" type="button" :disabled="isLoading" @click="close">
          {{ t.cancel }}
        </button>
        <button class="button primary" type="submit" :disabled="isLoading || !password">
          {{ t.openArchive }}
        </button>
      </div>
    </form>

    <EmptyPlaceholder
      v-else-if="state === 'failed'"
      class="archive_dialog_failed"
      role="alert"
      :icon="archiveIcon"
      :title="error"
    />

    <div v-else-if="rows.length" class="archive_dialog_entries" tabindex="0">
      <table>
        <thead>
          <tr>
            <th scope="col">{{ t.name }}</th>
            <th scope="col">{{ t.size }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="entry in rows" :key="entry.path" class="archive_dialog_entry">
            <td>
              <span class="archive_dialog_name" :title="entry.path">
                <img :src="fileIconOf(entry)" alt="" aria-hidden="true" />
                <span class="nas_selectable">{{ entry.name }}</span>
                <small v-if="entry.parent">{{ entry.parent }}</small>
              </span>
            </td>
            <td>{{ formatSize(entry.size) }}</td>
          </tr>
        </tbody>
      </table>
    </div>

    <EmptyPlaceholder
      v-else
      class="archive_dialog_empty"
      :icon="archiveIcon"
      :title="t.archiveEmpty"
    />
  </BaseModal>
</template>

<style scoped lang="scss">

.modal_backdrop :deep(.archive_dialog) {
  width: min(640px, calc(100vw - 48px));
  box-sizing: border-box;
  padding: 22px;
}

.archive_dialog_header {
  @extend %fx_row_center;
  gap: 12px;
  margin-bottom: 20px;
}

.archive_dialog_icon {
  width: 32px;
  height: 32px;
  flex: 0 0 auto;
}

.archive_dialog_title {
  flex: 1;
  min-width: 0;

  h2,
  p {
    margin: 0;
  }

  h2 {
    @extend %text_ellipsis;
    font-size: 18px;
  }

  p {
    margin-top: 2px;
    color: var(--muted);
    font-size: 12px;
  }
}

.archive_dialog_close {
  flex: 0 0 auto;
  font-size: 22px;
}

.archive_dialog_unlock {
  p {
    margin: 0 0 16px;
    color: var(--muted);
    font-size: 13px;
    line-height: 1.5;
  }

  label {
    display: block;
    margin-bottom: 8px;
    color: var(--muted);
    font-size: 12px;
    font-weight: 650;
  }

  .archive_dialog_error {
    margin: 8px 0 0;
    color: #db5965;
    font-size: 12px;
  }
}

.archive_dialog_input {
  @extend %text_field;
  box-sizing: border-box;
}

.archive_dialog_actions {
  @extend %fx_between;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 24px;
}

.archive_dialog_entries {
  max-height: min(440px, 55vh);
  overflow-y: auto;
  border: 1px solid var(--border);
  border-radius: 12px;

  table {
    width: 100%;
    border-collapse: collapse;
    table-layout: fixed;
    font-size: 13px;
  }

  th,
  td {
    padding: 9px 14px;
    text-align: left;

    &:last-child {
      width: 110px;
      color: var(--muted);
      text-align: right;
      white-space: nowrap;
    }
  }

  th {
    position: sticky;
    z-index: 1;
    top: 0;
    color: var(--muted);
    background: var(--surface-soft);
    font-size: 11px;
    font-weight: 650;
  }

  td {
    border-top: 1px solid var(--border);
  }
}

.archive_dialog_name {
  @extend %fx_row_center;
  min-width: 0;
  gap: 10px;

  img {
    width: 18px;
    height: 18px;
    flex: 0 0 auto;
  }

  span,
  small {
    @extend %text_ellipsis;
  }

  span {
    flex: 0 1 auto;
  }

  small {
    flex: 1 1 0;
    color: var(--muted);
  }
}

</style>
