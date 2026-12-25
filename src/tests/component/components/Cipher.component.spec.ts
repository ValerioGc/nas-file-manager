import { beforeAll, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import CipherDialog from '@/components/common/CipherDialog.vue';
import ContextMenu from '@/components/common/ContextMenu.vue';
import EncryptedPreview from '@/components/common/EncryptedPreview.vue';
import FileThumbnail from '@/components/common/FileThumbnail.vue';
import FileBrowser from '@/components/desktop/explorer/FileBrowser.vue';
import { inspectEntries, loadCipherStatus } from '@/composables/useCipher';
import { desktopExplorerContextKey } from '@/composables/useDesktopExplorerContext';
import { inspectFiles, readCipherStatus } from '@/services/cipher';
import type { CipherPrompt } from '@/types/cipher';
import type { FileEntry } from '@/types/files';
import { desktopContext } from '../../helpers/desktopContext';
import { file, folder } from '../../helpers/fixtures';

vi.mock('@/services/cipher', async (original) => ({
  ...(await original<typeof import('@/services/cipher')>()),
  inspectFiles: vi.fn(),
  readCipherStatus: vi.fn(),
}));

const sealed: FileEntry = { ...file, name: 'secret.txt.gpg', path: '/disk/secret.txt.gpg' };

function seal(files = [file.path]): CipherPrompt {
  return { mode: 'seal', files, lock: null, retry: false };
}

function opening(changes: Partial<CipherPrompt> = {}): CipherPrompt {
  return { mode: 'open', files: [sealed.path], lock: 'default', retry: false, ...changes };
}

beforeAll(async () => {
  vi.mocked(readCipherStatus).mockResolvedValue({ installed: true, running: true, active: true });
  vi.mocked(inspectFiles).mockResolvedValue([
    { path: sealed.path, state: 'encrypted', lock: { kind: 'default' } },
  ]);
  await loadCipherStatus();
  await inspectEntries([sealed]);
});

it('encrypts with the default password unless a long enough one is confirmed', async () => {
  const wrapper = mount(CipherDialog, { props: { prompt: null } });
  await wrapper.setProps({ prompt: seal([file.path, folder.path]) });
  expect(wrapper.text()).toContain('2 items selected');
  expect(wrapper.text()).toContain('Default password of the NAS');
  await wrapper.get('[data-testid="cipher_dialog"]').trigger('submit');
  expect(wrapper.emitted('submit')?.at(-1)).toEqual([
    { useDefault: true, password: '', remember: false },
  ]);

  await wrapper.get('[data-testid="cipher_use_default"]').setValue(false);
  await wrapper.get('[data-testid="cipher_password"]').setValue('short');
  await wrapper.get('[data-testid="cipher_confirmation"]').trigger('blur');
  expect(wrapper.get('[role="alert"]').text()).toBe('The password needs at least 14 characters');
  expect(wrapper.get('[data-testid="cipher_submit"]').attributes('disabled')).toBeDefined();
  await wrapper.get('[data-testid="cipher_password"]').setValue('a long enough password');
  await wrapper.get('[data-testid="cipher_confirmation"]').setValue('another password');
  expect(wrapper.get('[role="alert"]').text()).toBe('The passwords do not match');
  await wrapper.get('[data-testid="cipher_dialog"]').trigger('submit');
  expect(wrapper.emitted('submit')).toHaveLength(1);
  await wrapper.get('[data-testid="cipher_confirmation"]').setValue('a long enough password');
  await wrapper.get('[data-testid="cipher_dialog"]').trigger('submit');
  expect(wrapper.emitted('submit')?.at(-1)).toEqual([
    { useDefault: false, password: 'a long enough password', remember: false },
  ]);
});

it('asks the password of encrypted files and says who can open them', async () => {
  const wrapper = mount(CipherDialog, { props: { prompt: null } });
  await wrapper.setProps({ prompt: opening() });
  expect(wrapper.text()).toContain('secret.txt.gpg');
  expect(wrapper.text()).toContain('The file uses the default password.');
  expect(wrapper.find('[data-testid="cipher_use_default"]').exists()).toBe(false);
  expect(wrapper.get('[data-testid="cipher_submit"]').attributes('disabled')).toBeDefined();
  await wrapper.get('[data-testid="cipher_password"]').setValue('secret');
  await wrapper.get('[data-testid="cipher_remember"]').setValue(true);
  await wrapper.get('[data-testid="cipher_dialog"]').trigger('submit');
  expect(wrapper.emitted('submit')?.at(-1)).toEqual([
    { useDefault: false, password: 'secret', remember: true },
  ]);

  for (const [lock, text] of [
    ['rule', 'The file uses the password of a backup rule.'],
    ['password', 'The file has its own password.'],
    ['recovery', 'The file opens only with the recovery key.'],
    ['other', 'The file is encrypted with keys not present on this NAS.'],
  ] as const) {
    await wrapper.setProps({ prompt: opening({ lock }) });
    expect(wrapper.text()).toContain(text);
  }
  await wrapper.setProps({
    prompt: opening({ files: [sealed.path, file.path], lock: null, retry: true }),
  });
  expect(wrapper.text()).toContain('The password entered does not open these files.');
  expect(wrapper.text()).toContain('may use different passwords');
  await wrapper.setProps({ prompt: opening({ lock: null }) });
  expect(wrapper.find('.cipher_dialog_hint').exists()).toBe(false);
  await wrapper.get('.icon_button').trigger('click');
  await wrapper.get('.button.secondary').trigger('click');
  expect(wrapper.emitted('close')).toHaveLength(2);
});

it('shows images and text opened in memory, and says when a file cannot be shown', async () => {
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:shown') }));
  URL.revokeObjectURL = vi.fn();
  const wrapper = mount(EncryptedPreview, { props: { content: null } });
  await wrapper.setProps({ content: { name: 'photo.jpg', blob: new Blob(['jpg']) } });
  expect(wrapper.get('[data-testid="encrypted_preview_image"]').attributes('src')).toBe(
    'blob:shown',
  );
  expect(wrapper.text()).toContain('Opened in memory only');
  await wrapper.setProps({ content: { name: 'icon.svg', blob: new Blob(['<svg/>']) } });
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:shown');
  await wrapper.setProps({ content: { name: 'note.txt', blob: new Blob(['plain text']) } });
  await flushPromises();
  expect(wrapper.get('[data-testid="encrypted_preview_text"]').text()).toBe('plain text');
  await wrapper.setProps({ content: { name: 'movie.mkv', blob: new Blob(['x']) } });
  expect(wrapper.text()).toContain('Preview not available for this file type.');
  await wrapper.get('.icon_button').trigger('click');
  expect(wrapper.emitted('close')).toHaveLength(1);
  wrapper.unmount();
});

it('offers encryption and decryption for what each selection holds', () => {
  const labels = (files: FileEntry[]) =>
    mount(ContextMenu, { props: { file: files[0], files, x: 0, y: 0 } })
      .findAll('[role="menuitem"]')
      .map((item) => item.text());
  expect(labels([file])).toContain('Encrypt');
  expect(labels([file])).not.toContain('Decrypt');
  expect(labels([sealed])).toContain('Decrypt');
  expect(labels([sealed])).not.toContain('Encrypt');
  expect(labels([folder])).toEqual(expect.arrayContaining(['Encrypt', 'Decrypt']));
});

it('marks encrypted files with a lock', () => {
  const thumbnail = mount(FileThumbnail, { props: { file: sealed } });
  expect(thumbnail.get('[data-testid="encrypted_badge"]').attributes('aria-label')).toBe(
    'Encrypted',
  );
  expect(
    mount(FileThumbnail, { props: { file } }).find('[data-testid="encrypted_badge"]').exists(),
  ).toBe(false);
});

it('opens encrypted files in memory and passes the selection to encryption', async () => {
  const state = desktopContext();
  state.entries.value = [file, sealed];
  const wrapper = mount(FileBrowser, {
    props: { selectedFiles: [] },
    global: {
      provide: { [desktopExplorerContextKey as symbol]: state.context },
      stubs: { FileThumbnail: true },
    },
  });
  const rows = wrapper.findAll('.file_row');
  await rows[1].trigger('dblclick');
  expect(state.context.openEncrypted).toHaveBeenCalledWith(sealed);

  await rows[0].trigger('contextmenu');
  const encrypt = wrapper.findAll('[role="menuitem"]').find((item) => item.text() === 'Encrypt')!;
  await encrypt.trigger('click');
  await flushPromises();
  expect(state.context.encryptFiles).toHaveBeenCalledWith([file]);

  await rows[1].trigger('contextmenu');
  const decrypt = wrapper.findAll('[role="menuitem"]').find((item) => item.text() === 'Decrypt')!;
  await decrypt.trigger('click');
  await flushPromises();
  expect(state.context.decryptFiles).toHaveBeenCalledWith([sealed]);
});
