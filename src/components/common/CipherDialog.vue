<script setup lang="ts">

import { computed, nextTick, ref, useTemplateRef, watch } from 'vue';
import closeIcon from '@/assets/icons/close.svg?url';
import lockIcon from '@/assets/icons/lock.svg?url';
import BaseModal from '@/components/common/BaseModal.vue';
import { useI18n } from '@/i18n';
import type { CipherPrompt, CipherSecret } from '@/types/cipher';

const MIN_PASSWORD = 14;

// Open while `prompt` is set. Seal asks who opens the files, open asks the password.
const props = defineProps<{
  prompt: CipherPrompt | null;
}>();

const emit = defineEmits<{
  submit: [secret: CipherSecret];
  close: [];
}>();

const { t } = useI18n();
const input = useTemplateRef<HTMLInputElement>('input');
const useDefault = ref(true);
const password = ref('');
const confirmation = ref('');
const remember = ref(false);
const touched = ref(false);

const sealing = computed(() => props.prompt?.mode === 'seal');
const asksPassword = computed(() => !sealing.value || !useDefault.value);
const title = computed(() => (sealing.value ? t.value.cipherSealTitle : t.value.cipherOpenTitle));
const subject = computed(() => {
  const files = props.prompt?.files ?? [];
  return files.length === 1
    ? (files[0].split('/').findLast(Boolean) ?? '')
    : t.value.selectedItems.replace('{count}', String(files.length));
});

const lockText = computed(() => {
  const texts = t.value;
  const prompt = props.prompt;
  if (!prompt || sealing.value) {
    return '';
  }
  if (prompt.files.length > 1 && !prompt.lock) {
    return texts.cipherLockMixed;
  }
  const kinds = {
    default: texts.cipherLockDefault,
    rule: texts.cipherLockRule,
    password: texts.cipherLockPassword,
    recovery: texts.cipherLockRecovery,
    other: texts.cipherLockOther,
  };
  return prompt.lock ? kinds[prompt.lock] : '';
});

const problem = computed(() => {
  if (!sealing.value || useDefault.value || !touched.value) {
    return '';
  }
  if (password.value.length < MIN_PASSWORD) {
    return t.value.cipherWeakPassword;
  }
  return password.value === confirmation.value ? '' : t.value.cipherMismatch;
});

const canSubmit = computed(() => {
  if (!sealing.value) {
    return password.value.length > 0;
  }
  return (
    useDefault.value ||
    (password.value.length >= MIN_PASSWORD && password.value === confirmation.value)
  );
});

watch(
  () => props.prompt,
  (prompt) => {
    useDefault.value = true;
    password.value = '';
    confirmation.value = '';
    remember.value = false;
    touched.value = false;
    if (prompt && prompt.mode === 'open') {
      void nextTick(() => input.value?.focus());
    }
  },
);

watch(useDefault, (value) => {
  if (!value) {
    void nextTick(() => input.value?.focus());
  }
});

function submit() {
  touched.value = true;
  if (!canSubmit.value) {
    return;
  }
  emit('submit', {
    useDefault: sealing.value && useDefault.value,
    password: asksPassword.value ? password.value : '',
    remember: !sealing.value && remember.value,
  });
}

</script>

<template>
  <BaseModal
    :open="Boolean(prompt)"
    :aria-label="title"
    content-class="cipher_dialog"
    @close="emit('close')"
  >
    <header class="cipher_dialog_header">
      <img class="cipher_dialog_icon" :src="lockIcon" alt="" aria-hidden="true" />
      <div class="cipher_dialog_title">
        <h2>{{ title }}</h2>
        <p class="nas_selectable" :title="subject">{{ subject }}</p>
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

    <form class="cipher_dialog_form" data-testid="cipher_dialog" @submit.prevent="submit">
      <template v-if="sealing">
        <label class="cipher_dialog_check">
          <input v-model="useDefault" type="checkbox" data-testid="cipher_use_default" />
          <span>{{ t.cipherUseDefault }}</span>
        </label>
        <p class="cipher_dialog_hint">
          {{ useDefault ? t.cipherUseDefaultHint : t.cipherOwnHint }}
        </p>
      </template>
      <template v-else>
        <p v-if="prompt?.retry" class="cipher_dialog_error" role="alert">{{ t.cipherRetry }}</p>
        <p v-if="lockText" class="cipher_dialog_hint">{{ lockText }}</p>
      </template>

      <template v-if="asksPassword">
        <label for="cipher-password">{{ t.cipherPassword }}</label>
        <input
          id="cipher-password"
          ref="input"
          v-model="password"
          class="cipher_dialog_input"
          type="password"
          autocomplete="new-password"
          data-testid="cipher_password"
          :aria-invalid="Boolean(problem)"
        />
        <template v-if="sealing">
          <label for="cipher-confirmation">{{ t.cipherConfirm }}</label>
          <input
            id="cipher-confirmation"
            v-model="confirmation"
            class="cipher_dialog_input"
            type="password"
            autocomplete="new-password"
            data-testid="cipher_confirmation"
            :aria-invalid="Boolean(problem)"
            @blur="touched = true"
          />
        </template>
        <p v-if="problem" class="cipher_dialog_error" role="alert">{{ problem }}</p>
      </template>

      <label v-if="!sealing" class="cipher_dialog_check">
        <input v-model="remember" type="checkbox" data-testid="cipher_remember" />
        <span>{{ t.cipherRemember }}</span>
      </label>

      <div class="cipher_dialog_actions">
        <button class="button secondary" type="button" @click="emit('close')">
          {{ t.cancel }}
        </button>
        <button
          class="button primary"
          type="submit"
          :disabled="!canSubmit"
          data-testid="cipher_submit"
        >
          {{ sealing ? t.encrypt : t.decrypt }}
        </button>
      </div>
    </form>
  </BaseModal>
</template>

<style scoped lang="scss">

.modal_backdrop :deep(.cipher_dialog) {
  width: min(460px, calc(100vw - 48px));
  box-sizing: border-box;
  padding: 28px;
}

.cipher_dialog_header {
  @extend %fx_row_center;
  gap: 16px;
  margin-bottom: 24px;
}

.cipher_dialog_icon {
  width: 32px;
  height: 32px;
  flex: 0 0 auto;
}

.cipher_dialog_title {
  display: grid;
  flex: 1;
  gap: 6px;
  min-width: 0;

  h2,
  p {
    margin: 0;
  }

  h2 {
    font-size: 18px;
  }

  p {
    @extend %text_ellipsis;
    color: var(--muted);
    font-size: 12px;
  }
}

.cipher_dialog_form {
  label:not(.cipher_dialog_check) {
    display: block;
    margin: 20px 0 10px;
    color: var(--muted);
    font-size: 12px;
    font-weight: 650;
  }
}

.cipher_dialog_check {
  @extend %fx_row_center;
  gap: 10px;
  margin-top: 20px;
  font-size: 13px;
}

.cipher_dialog_hint {
  margin: 14px 0 0;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.5;
}

.cipher_dialog_error {
  margin: 12px 0 0;
  color: #db5965;
  font-size: 12px;
}

.cipher_dialog_input {
  @extend %text_field;
  box-sizing: border-box;
}

.cipher_dialog_actions {
  @extend %fx_between;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 32px;
}

</style>
