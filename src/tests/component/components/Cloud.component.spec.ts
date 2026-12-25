import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import CloudView from '@/components/desktop/cloud/CloudView.vue';
import MainView from '@/components/desktop/layout/MainView.vue';
import MoveDialog from '@/components/common/MoveDialog.vue';
import AsideMenu from '@/components/desktop/navigation/AsideMenu.vue';
import { desktopExplorerContextKey } from '@/composables/useDesktopExplorerContext';
import { loadCipherStatus } from '@/composables/useCipher';
import { loadCloudDisks, useCloud } from '@/composables/useCloud';
import { messages, setLocale } from '@/i18n';
import type { CloudRestore } from '@/types/cloud';
import { desktopContext } from '../../helpers/desktopContext';

const entry = (id: string, name: string, folder = false) => ({
  id,
  name,
  folder,
  size: 2048,
  modified: folder ? null : Date.UTC(2026, 9, 10),
});
const finished: CloudRestore = {
  running: false,
  stopped: false,
  total: 4,
  done: 4,
  restored: 2,
  failed: 0,
  failures: [],
  encrypted: [],
  error: null,
};

/** Answers of the backend for the start of each address, by method. Tests replace them. */
let answers: Record<string, () => Response>;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const refused = (code: string, status = 503) => json({ error: code }, status);
const asked = () =>
  vi
    .mocked(fetch)
    .mock.calls.map(([path, init]) => `${init?.method ?? 'GET'} ${String(path)}`)
    .filter((line) => line.includes('/c-'));

beforeEach(async () => {
  setLocale('en');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  answers = {
    'GET api/cloud/restore': () => json(finished),
    'POST api/cloud/c-1/restore': () => new Response(null, { status: 202 }),
    'DELETE api/cloud/restore': () => new Response(null, { status: 204 }),
    'GET api/cloud/c-1/files?folder=p': () => json({ files: [entry('a', 'in.txt')], next: null }),
    'GET api/cloud/c-1/files?page=2': () => json({ files: [entry('z', 'last.txt')], next: null }),
    'GET api/cloud/c-1/files': () =>
      json({ files: [entry('p', 'Photos', true), entry('k', 'key.asc')], next: '2' }),
    'GET api/cloud/c-2/files': () => json({ files: [], next: null }),
    'GET api/cloud': () =>
      json([
        { id: 'c-1', name: 'Drive', connected: true },
        { id: 'c-2', name: 'Work', connected: true },
      ]),
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init?: RequestInit) => {
      const line = `${init?.method ?? 'GET'} ${path}`;
      const known = Object.keys(answers).find((start) => line.startsWith(start));
      return known ? answers[known]!() : refused('cloud_off');
    }),
  );
  await loadCloudDisks();
});

afterEach(() => {
  document.body.innerHTML = '';
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function view() {
  const { context } = desktopContext();
  const wrapper = mount(CloudView, {
    attachTo: document.body,
    global: { provide: { [desktopExplorerContextKey as symbol]: context } },
  });
  await flushPromises();
  return { wrapper, context };
}

it('walks the folders of a disk and reads the rest of a long one', async () => {
  const { wrapper } = await view();
  const names = () => wrapper.findAll('.cloud_name').map((name) => name.text());
  expect(names()).toEqual(['Photos', 'key.asc']);
  await wrapper.get('[data-testid="cloud_more"]').trigger('click');
  await flushPromises();
  expect(names()).toEqual(['Photos', 'key.asc', 'last.txt']);
  expect(wrapper.find('[data-testid="cloud_more"]').exists()).toBe(false);

  await wrapper.get('.cloud_folder').trigger('click');
  await flushPromises();
  expect(names()).toEqual(['in.txt']);
  expect(wrapper.findAll('.cloud_crumb').map((crumb) => crumb.text())).toEqual(['Drive', 'Photos']);
  await wrapper.get('.cloud_crumb').trigger('click');
  await flushPromises();
  expect(names()).toEqual(['Photos', 'key.asc']);

  await wrapper.get('[data-testid="cloud_disk"]').setValue('c-2');
  await flushPromises();
  expect(wrapper.find('[data-testid="cloud_empty"]').exists()).toBe(true);
});

it('says why a disk cannot be read, in general terms for an unknown reason', async () => {
  answers['GET api/cloud/c-1/files'] = () => refused('cloud_unauthorized', 401);
  const { wrapper } = await view();
  expect(wrapper.get('[role="alert"]').text()).toBe(messages.en.cloudExpired);
  answers['GET api/cloud/c-2/files'] = () => new Response('gateway', { status: 502 });
  await wrapper.get('[data-testid="cloud_disk"]').setValue('c-2');
  await flushPromises();
  expect(wrapper.get('[role="alert"]').text()).toBe(messages.en.cloudUnavailable);
});

it('restores the selection to a folder, shows how far it is and how it ended', async () => {
  const { wrapper, context } = await view();
  const { progress } = useCloud();
  const restoreButton = () => wrapper.get('[data-testid="cloud_restore"]');
  expect(restoreButton().attributes('disabled')).toBeDefined();
  await wrapper.get('[data-testid="cloud_all"]').setValue(true);
  await restoreButton().trigger('click');
  const dialog = wrapper.getComponent(MoveDialog);
  expect(dialog.props()).toMatchObject({ open: true, count: 2, action: 'restore' });
  expect(document.querySelector<HTMLButtonElement>('[data-testid="move_confirm"]')!.disabled).toBe(
    true,
  );

  answers['GET api/cloud/restore'] = () => json({ ...finished, running: true, done: 1 });
  dialog.vm.$emit('confirm', '/vol/Back');
  await flushPromises();
  expect(asked()).toContain('POST api/cloud/c-1/restore');
  const [, init] = vi.mocked(fetch).mock.calls.find(([path]) => path === 'api/cloud/c-1/restore')!;
  expect(JSON.parse(String(init?.body))).toEqual({
    folder: null,
    ids: ['p', 'k'],
    destination: 'vol/Back',
    decrypt: false,
  });
  expect(progress.value).toMatchObject({ progress: 25, label: messages.en.cloudRestoring });
  await wrapper.get('[data-testid="cloud_stop"]').trigger('click');
  expect(fetch).toHaveBeenCalledWith(
    'api/cloud/restore',
    expect.objectContaining({ method: 'DELETE' }),
  );

  const failures = [{ name: 'a$&.txt', reason: 'cloud_missing' }];
  answers['GET api/cloud/restore'] = () =>
    json({
      ...finished,
      stopped: true,
      failed: 1,
      failures,
      encrypted: ['vol/a.gpg'],
      error: 'nas_full',
    });
  await vi.advanceTimersByTimeAsync(1000);
  await flushPromises();
  expect(context.cloudRestored).toHaveBeenCalledWith(
    'Files restored (2). Restore stopped. The disk of the NAS is full. Files not restored (1). a$&.txt',
    [],
  );
  expect(progress.value).toBeNull();
  expect(wrapper.find('[data-testid="cloud_stop"]').exists()).toBe(false);
});

it('offers to decrypt what may be encrypted, and gives what to decrypt at the end', async () => {
  answers['GET api/cloud/c-1/files'] = () =>
    json({ files: [entry('k', 'key.asc'), entry('g', 'a.txt.gpg')], next: null });
  answers['GET api/cipher'] = () => json({ installed: true, running: true, active: true });
  answers['GET api/cloud/restore'] = () => json({ ...finished, encrypted: ['vol/a.txt.gpg'] });
  const { wrapper, context } = await view();
  const box = () => document.querySelector<HTMLInputElement>('[data-testid="cloud_decrypt"]');
  const boxes = wrapper.findAll('input[name="cloud_entry"]');
  await boxes[0]!.setValue(true);
  await wrapper.get('[data-testid="cloud_restore"]').trigger('click');
  expect(box()).toBeNull();
  await boxes[1]!.setValue(true);
  expect(box()).toBeNull();

  await loadCipherStatus();
  await flushPromises();
  expect(box()!.checked).toBe(true);
  const choose = async () => {
    wrapper.getComponent(MoveDialog).vm.$emit('confirm', '/vol');
    await flushPromises();
    const last = vi.mocked(fetch).mock.calls.findLast(([, init]) => init?.method === 'POST')!;
    return (JSON.parse(String(last[1]?.body)) as { decrypt: boolean }).decrypt;
  };
  expect(await choose()).toBe(true);
  expect(context.cloudRestored).toHaveBeenCalledWith('Files restored (2).', ['vol/a.txt.gpg']);

  await boxes[1]!.setValue(true);
  await wrapper.get('[data-testid="cloud_restore"]').trigger('click');
  box()!.click();
  await flushPromises();
  expect(await choose()).toBe(false);
  answers['GET api/cipher'] = () => refused('off');
  await loadCipherStatus();
});

it('says why a restore did not start, and follows one found under way', async () => {
  const { start, resume, progress } = useCloud();
  const ended = vi.fn();
  answers['POST api/cloud/c-1/restore'] = () => refused('restore_running', 409);
  await start('c-1', null, ['a'], '/vol', false, ended);
  expect(ended).toHaveBeenLastCalledWith(messages.en.cloudBusy, []);

  ended.mockClear();
  await resume(ended);
  expect(ended).not.toHaveBeenCalled();

  answers['GET api/cloud/restore'] = () => json({ ...finished, running: true, total: 0 });
  const following = resume(ended);
  await flushPromises();
  expect(progress.value?.progress).toBe(0);
  await resume(ended);
  answers['GET api/cloud/restore'] = () => new Response('', { status: 502 });
  await vi.advanceTimersByTimeAsync(1000);
  await following;
  expect(ended).toHaveBeenCalledExactlyOnceWith(messages.en.cloudUnavailable, []);
  await resume(ended);
  expect(ended).toHaveBeenCalledTimes(1);
});

it('is in the navigation only while there is a cloud disk', async () => {
  const { context } = desktopContext();
  const wrapper = mount(AsideMenu, {
    props: {
      folderNodes: [],
      isCollapsed: false,
      isOpen: false,
      selectedFolderPath: '/',
      activeNavigation: 'all-files',
    },
    global: { provide: { [desktopExplorerContextKey as symbol]: context } },
  });
  await wrapper.get('[data-testid="nav_cloud"]').trigger('click');
  expect(wrapper.emitted('select-navigation')).toEqual([['cloud']]);
  answers['GET api/cloud'] = () => refused('cloud_off');
  await loadCloudDisks();
  await flushPromises();
  expect(wrapper.find('[data-testid="nav_cloud"]').exists()).toBe(false);
  wrapper.unmount();
});

it('takes the place of the folders of the NAS, without their path', async () => {
  const { context } = desktopContext();
  context.activeNavigation.value = 'cloud';
  const wrapper = mount(MainView, {
    global: { provide: { [desktopExplorerContextKey as symbol]: context } },
  });
  await flushPromises();
  expect(wrapper.find('[data-testid="cloud_view"]').exists()).toBe(true);
  expect(wrapper.find('.location_bar').exists()).toBe(false);
  wrapper.unmount();
});
