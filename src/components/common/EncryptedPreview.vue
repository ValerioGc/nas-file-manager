<script setup lang="ts">

import { computed, onBeforeUnmount, ref, watch } from 'vue';
import closeIcon from '@/assets/icons/close.svg?url';
import unlockIcon from '@/assets/icons/unlock.svg?url';
import BaseModal from '@/components/common/BaseModal.vue';
import { useI18n } from '@/i18n';
import type { CipherContent } from '@/types/cipher';
import { isTextFile } from '@/utils/fileIcons';

/** Images every browser draws. */
const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'ico', 'svg']);
/** Text shown at most, so a large log does not freeze the page. */
const MAX_TEXT = 1024 * 1024;

const props = defineProps<{
  content: CipherContent | null;
}>();

const emit = defineEmits<{ close: [] }>();

const { t } = useI18n();
const imageSrc = ref('');
const text = ref<string | null>(null);

const extension = computed(
  () => props.content?.name.split('.').slice(1).at(-1)?.toLowerCase() ?? '',
);
const isImage = computed(() => IMAGE_EXTENSIONS.has(extension.value));
const isText = computed(() =>
  Boolean(props.content && isTextFile({ kind: 'file', name: props.content.name })),
);

function release() {
  if (imageSrc.value) {
    URL.revokeObjectURL(imageSrc.value);
  }
  imageSrc.value = '';
  text.value = null;
}

watch(
  () => props.content,
  async (content) => {
    release();
    if (!content) {
      return;
    }
    if (isImage.value) {
      const type = extension.value === 'svg' ? 'image/svg+xml' : '';
      imageSrc.value = URL.createObjectURL(
        type ? new Blob([content.blob], { type }) : content.blob,
      );
    } else if (isText.value) {
      const shown = await content.blob.slice(0, MAX_TEXT).text();
      if (props.content === content) {
        text.value = shown;
      }
    }
  },
  { immediate: true },
);

onBeforeUnmount(release);

</script>

<template>
  <BaseModal
    :open="Boolean(content)"
    :aria-label="content?.name ?? ''"
    content-class="encrypted_preview"
    @close="emit('close')"
  >
    <header class="encrypted_preview_header">
      <img class="encrypted_preview_icon" :src="unlockIcon" alt="" aria-hidden="true" />
      <div class="encrypted_preview_title">
        <h2 class="nas_selectable" :title="content?.name">{{ content?.name }}</h2>
        <p>{{ t.cipherInMemory }}</p>
      </div>
      <button
        class="icon_button"
        :aria-label="t.close"
        :title="t.close"
        type="button"
        @click="emit('close')"
      >
        <img class="icon_asset" :src="closeIcon" alt="" aria-hidden="true" />
      </button>
    </header>

    <img
      v-if="imageSrc"
      class="encrypted_preview_image"
      :src="imageSrc"
      :alt="content?.name ?? ''"
      data-testid="encrypted_preview_image"
    />
    <pre
      v-else-if="text !== null"
      class="encrypted_preview_text nas_selectable"
      tabindex="0"
      data-testid="encrypted_preview_text"
      >{{ text }}</pre>
    <p v-else-if="!isImage && !isText" class="encrypted_preview_none">{{ t.cipherNoPreview }}</p>
  </BaseModal>
</template>

<style scoped lang="scss">

.modal_backdrop :deep(.encrypted_preview) {
  width: min(860px, calc(100vw - 48px));
  box-sizing: border-box;
  padding: 22px;
}

.encrypted_preview_header {
  @extend %fx_row_center;
  gap: 12px;
  margin-bottom: 18px;
}

.encrypted_preview_icon {
  width: 32px;
  height: 32px;
  flex: 0 0 auto;
}

.encrypted_preview_title {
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

.encrypted_preview_image {
  display: block;
  max-width: 100%;
  max-height: min(600px, 70vh);
  margin: 0 auto;
  border-radius: 12px;
  object-fit: contain;
}

.encrypted_preview_text {
  max-height: min(600px, 70vh);
  margin: 0;
  padding: 14px;
  overflow: auto;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--surface-soft);
  font-size: 12px;
  line-height: 1.5;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.encrypted_preview_none {
  margin: 0;
  color: var(--muted);
  font-size: 13px;
  line-height: 1.5;
}

</style>
