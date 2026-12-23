<script setup lang="ts">

import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue';
import { locale, useI18n } from '@/i18n';
import { useCipher } from '@/composables/useCipher';
import { usePreferences } from '@/composables/usePreferences';
import { useShares } from '@/composables/useShares';
import { downloadUrl, getVideoFramePreview, previewUrl } from '@/services/filesystem';
import type { FileEntry } from '@/types/files';
import { fileIconOf, isTextFile } from '@/utils/fileIcons';

import lockIcon from '@/assets/icons/lock.svg?url';
import shareIcon from '@/assets/icons/share.svg?url';
import syncIcon from '@/assets/icons/sync.svg?url';
import silentTrack from '@/assets/media/silent-preview.vtt?url';

const props = defineProps<{ file: FileEntry }>();
const { preferences } = usePreferences();
const { isShared } = useShares();
const { isEncrypted } = useCipher();
const { t } = useI18n();
const hasPreview = computed(() => props.file.kind === 'image' || props.file.kind === 'video');
const badges = computed(() => {
  if (props.file.kind !== 'folder') {
    return isEncrypted(props.file.path)
      ? [{ id: 'encrypted', icon: lockIcon, label: t.value.encryptedBadge }]
      : [];
  }
  return [
    { id: 'shared', icon: shareIcon, label: t.value.sharedBadge, shown: isShared(props.file.path) },
    { id: 'synced', icon: syncIcon, label: t.value.syncedBadge, shown: props.file.synced === true },
  ].filter((badge) => badge.shown);
});
const previewSrc = ref<string | null>(null);
const animatedSrc = ref<string | null>(null);
const isPreviewLoading = ref(false);

const visible = ref(typeof IntersectionObserver === 'undefined');
const element = useTemplateRef<HTMLElement>('thumbnail');
let observer: IntersectionObserver | undefined;

onMounted(() => {
  if (visible.value || !element.value) {
    return;
  }
  observer = new IntersectionObserver(
    (entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        visible.value = true;
        observer?.disconnect();
      }
    },
    { rootMargin: '200px' },
  );
  observer.observe(element.value);
});

let requestId = 0;
watch(
  () =>
    [
      props.file.path,
      props.file.modified,
      props.file.size,
      preferences.value.generatePreviews,
      visible.value,
    ] as const,
  async () => {
    const request = ++requestId;
    previewSrc.value = null;
    stopAnimatedPreview();
    isPreviewLoading.value = false;
    if (!hasPreview.value || !preferences.value.generatePreviews || !visible.value) {
      return;
    }

    isPreviewLoading.value = true;
    if (props.file.kind !== 'video') {
      previewSrc.value = previewUrl(props.file, 'small');
      return;
    }
    try {
      const preview = await getVideoFramePreview(props.file);
      if (request === requestId) {
        previewSrc.value = preview.src;
      }
    } catch {
      if (request === requestId) {
        isPreviewLoading.value = false;
      }
    }
  },
  { immediate: true },
);

function previewLoaded() {
  isPreviewLoading.value = false;
}

function previewFailed() {
  previewSrc.value = null;
  isPreviewLoading.value = false;
}

/** Plays the video streamed from the NAS, so only what is shown gets downloaded. */
function startAnimatedPreview() {
  if (
    props.file.kind !== 'video' ||
    !preferences.value.generatePreviews ||
    !preferences.value.animatedPreviews ||
    animatedSrc.value
  ) {
    return;
  }
  animatedSrc.value = downloadUrl(props.file.path);
}

/** Removing the video stops its download. */
function stopAnimatedPreview() {
  animatedSrc.value = null;
}

function handleAnimatedError() {
  stopAnimatedPreview();
}

onBeforeUnmount(() => {
  observer?.disconnect();
  stopAnimatedPreview();
});

</script>

<template>
  <span
    ref="thumbnail"
    class="file_thumbnail"
    :class="isTextFile(file) ? 'document' : file.kind"
    @mouseenter="startAnimatedPreview"
    @mouseleave="stopAnimatedPreview"
    @focusin="startAnimatedPreview"
    @focusout="stopAnimatedPreview"
  >
    <span v-if="isPreviewLoading" class="file_thumbnail_loading" aria-hidden="true"></span>
    <video
      v-if="animatedSrc"
      :src="animatedSrc"
      autoplay
      loop
      muted
      playsinline
      @error="handleAnimatedError"
    >
      <track kind="captions" :src="silentTrack" :srclang="locale" />
      <track kind="descriptions" :src="silentTrack" :srclang="locale" />
    </video>
    <img
      v-else-if="previewSrc"
      v-show="!isPreviewLoading"
      :src="previewSrc"
      alt=""
      decoding="async"
      @load="previewLoaded"
      @error="previewFailed"
    />
    <img
      v-else-if="!isPreviewLoading"
      class="file_thumbnail_icon"
      :src="fileIconOf(file)"
      alt=""
      loading="lazy"
    />
    <span v-if="badges.length" class="file_thumbnail_badges">
      <svg
        v-for="badge in badges"
        :key="badge.id"
        class="file_thumbnail_badge"
        :class="badge.id"
        viewBox="0 0 100 100"
        :aria-label="badge.label"
        :data-testid="`${badge.id}_badge`"
      >
        <title>{{ badge.label }}</title>
        <rect
          x="18%"
          y="18%"
          width="64%"
          height="64%"
          :style="{ '--badge-icon': `url(${JSON.stringify(badge.icon)})` }"
        />
      </svg>
    </span>
  </span>
</template>

<style scoped lang="scss">

.file_thumbnail {
  @extend %grid_center;
  position: relative;
  overflow: hidden;
  place-items: center;
  background: var(--accent-soft);

  &.folder {
    background: #fff5dc;
  }

  &.archive {
    background: color-mix(in srgb, #e5a23b 18%, transparent);
  }

  &.document {
    background: color-mix(in srgb, #4c7df0 16%, transparent);
  }

  &.file {
    background: var(--surface-soft);
  }

  img,
  video {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }

  .file_thumbnail_icon {
    width: 78%;
    height: 78%;
    object-fit: contain;
  }

  // Corner badges with their symbol masked in the surface colour.
  &_badges {
    position: absolute;
    right: 6%;
    bottom: 6%;
    display: flex;
    justify-content: flex-end;
    width: 88%;
  }

  &_badge {
    width: 48%;
    max-width: 24px;
    min-width: 12px;
    aspect-ratio: 1;
    border: 2px solid var(--surface);
    border-radius: 50%;
    background: var(--accent);

    rect {
      fill: var(--surface);
      mask: var(--badge-icon) center / contain no-repeat;
    }

    &.synced {
      background: #4c7df0;

      rect {
        fill: #fff;
      }
    }
  }

  &_loading {
    width: 72%;
    height: 72%;
    border-radius: 10px;
    background: linear-gradient(
      110deg,
      var(--surface-soft) 8%,
      var(--border) 18%,
      var(--surface-soft) 33%
    );
    background-size: 200% 100%;
    animation: thumbnail_loading 1.2s linear infinite;
  }
}

@keyframes thumbnail_loading {
  to {
    background-position-x: -200%;
  }
}

</style>
