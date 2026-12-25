import { expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import BaseModal from '@/components/common/BaseModal.vue';
import ConfirmDialog from '@/components/common/ConfirmDialog.vue';
import ConflictDialog from '@/components/common/ConflictDialog.vue';
import FileNameModal from '@/components/common/FileNameModal.vue';
import MoveDialog from '@/components/common/MoveDialog.vue';
import ArchiveDialog from '@/components/common/ArchiveDialog.vue';
import FolderTree from '@/components/common/FolderTree.vue';
import { listArchive } from '@/services/filesystem';
import type { FileEntry } from '@/types/files';
import { file, folder, archive, deferred } from '../../helpers/fixtures';

vi.mock('@/services/filesystem', async (original) => ({
  ...(await original<typeof import('@/services/filesystem')>()),
  listArchive: vi.fn(async () => []),
}));

it('closes a modal only on the backdrop or Escape, and renders slots', async () => {
  const wrapper = mount(BaseModal, {
    props: { open: false, 'aria-label': 'Dialog' },
    slots: { default: '<button>Inside</button>', header: 'Heading', footer: 'Footer' },
  });
  expect(wrapper.find('dialog').exists()).toBe(false);
  await wrapper.setProps({ open: true });
  expect(wrapper.text()).toContain('Heading');
  expect(wrapper.get('dialog').attributes('aria-label')).toBe('Dialog');
  await wrapper.get('button').trigger('click');
  expect(wrapper.emitted('close')).toBeUndefined();
  await wrapper.get('dialog').trigger('keydown', { key: 'Escape' });
  await wrapper.get('.modal_backdrop').trigger('click');
  expect(wrapper.emitted('close')).toHaveLength(2);
});

it('emits confirmation and all cancellation paths', async () => {
  const wrapper = mount(ConfirmDialog, {
    props: {
      open: true,
      title: 'Delete',
      message: 'Really?',
      confirmLabel: 'Yes',
      cancelLabel: 'No',
    },
  });
  expect(wrapper.text()).toContain('Really?');
  await wrapper.get('.primary').trigger('click');
  await wrapper.get('.secondary').trigger('click');
  await wrapper.get('.confirm_dialog_close').trigger('click');
  wrapper.getComponent(BaseModal).vm.$emit('close');
  expect(wrapper.emitted('confirm')).toHaveLength(1);
  expect(wrapper.emitted('close')).toHaveLength(3);
});

it('validates names, clears server errors, resets on reopen and submits a valid name', async () => {
  const wrapper = mount(FileNameModal, {
    props: { open: false, title: 'New file', submitLabel: 'Create', requireExtension: true },
  });
  await wrapper.setProps({ open: true, initialName: 'bad/name' });
  await wrapper.get('form').trigger('submit');
  expect(wrapper.get('input').attributes('aria-invalid')).toBe('true');
  expect(wrapper.emitted('submit')).toBeUndefined();
  await wrapper.get('input').setValue('report.txt');
  expect(wrapper.emitted('clear-error')).toHaveLength(1);
  await wrapper.get('form').trigger('submit');
  expect(wrapper.emitted('submit')?.[0]).toEqual(['report.txt']);
  await wrapper.setProps({ error: 'Already exists', hint: 'Use an extension', isSubmitting: true });
  expect(wrapper.text()).toContain('Already exists');
  expect(wrapper.get('.primary').attributes('disabled')).toBeDefined();
  await wrapper.get('.secondary').trigger('click');
  await wrapper.get('.file_name_modal_close').trigger('click');
  wrapper.getComponent(BaseModal).vm.$emit('close');
  expect(wrapper.emitted('close')).toHaveLength(3);
  await wrapper.setProps({ open: false });
  await wrapper.setProps({ open: true, initialName: 'fresh.txt', error: '' });
  expect(wrapper.get<HTMLInputElement>('input').element.value).toBe('fresh.txt');
});

it('validates rename conflicts and preserves skip/overwrite decisions', async () => {
  const conflicts = [file, folder].map((entry) => ({
    file: entry,
    existing: entry,
    destination: '/target',
  }));
  const wrapper = mount(ConflictDialog, { props: { open: false, conflicts } });
  await wrapper.setProps({ open: true });
  await wrapper.findAll('select')[0].setValue('rename');
  expect(wrapper.get<HTMLInputElement>('input').element.value).toBe('report (copy).txt');
  await wrapper.get('input').setValue('bad/name');
  await wrapper.get('.primary').trigger('click');
  expect(wrapper.find('.conflict_item_error').exists()).toBe(true);
  expect(wrapper.emitted('confirm')).toBeUndefined();
  await wrapper.get('input').setValue('copy.txt');
  await wrapper.findAll('select')[1].setValue('overwrite');
  await wrapper.get('.primary').trigger('click');
  expect(wrapper.emitted('confirm')?.[0]).toEqual([
    [
      { sourcePath: file.path, action: 'rename', name: 'copy.txt' },
      { sourcePath: folder.path, action: 'overwrite', name: 'docs (copy)' },
    ],
  ]);
  await wrapper.get('.secondary').trigger('click');
  await wrapper.get('.conflict_dialog_close').trigger('click');
  wrapper.getComponent(BaseModal).vm.$emit('close');
  expect(wrapper.emitted('close')).toHaveLength(3);
});

it('filters nested move destinations and confirms the selected folder', async () => {
  const child = { name: 'Pictures', path: '/docs/pictures' };
  const nodes = [
    {
      name: 'NAS',
      path: '/',
      children: [
        { name: 'Docs', path: '/docs', children: [child] },
        { name: 'Other', path: '/other' },
      ],
    },
  ];
  const wrapper = mount(MoveDialog, {
    props: { open: false, count: 1, folderNodes: nodes, currentPath: '/docs' },
  });
  await wrapper.setProps({ open: true });
  await wrapper.get('input').setValue('pictures');
  expect(wrapper.getComponent(FolderTree).props('nodes')).toEqual([
    {
      ...nodes[0],
      children: [{ ...nodes[0].children[0], children: [{ ...child, children: [] }] }],
    },
  ]);
  wrapper.getComponent(FolderTree).vm.$emit('select', child);
  await wrapper.get('.primary').trigger('click');
  expect(wrapper.emitted('confirm')?.[0]).toEqual(['/docs/pictures']);
  await wrapper.get('input').setValue('missing');
  expect(wrapper.find('.move_dialog_empty').exists()).toBe(true);
  await wrapper.get('.secondary').trigger('click');
  await wrapper.get('.move_dialog_close').trigger('click');
  wrapper.getComponent(BaseModal).vm.$emit('close');
  expect(wrapper.emitted('close')).toHaveLength(3);
});

it('lists an archive, staying open while it is being read', async () => {
  const pending = deferred<FileEntry[]>();
  vi.mocked(listArchive).mockReturnValueOnce(pending.promise);
  const wrapper = mount(ArchiveDialog, { props: { archive: null } });
  expect(wrapper.find('dialog').exists()).toBe(false);
  expect(listArchive).not.toHaveBeenCalled();

  await wrapper.setProps({ archive });
  expect(listArchive).toHaveBeenCalledWith(archive.path, undefined);
  expect(wrapper.find('.archive_dialog_loading').exists()).toBe(true);
  await wrapper.get('.archive_dialog_close').trigger('click');
  expect(wrapper.emitted('close')).toBeUndefined();

  const nested = { ...file, name: 'notes.txt', path: '/docs/notes.txt', size: 2048 };
  pending.resolve([nested, { ...folder, name: 'docs', path: '/docs' }]);
  await flushPromises();
  expect(wrapper.find('form').exists()).toBe(false);
  expect(wrapper.get('.archive_dialog_title').text()).toContain('2 items');
  expect(
    wrapper.findAll('.archive_dialog_entry').map((row) => row.findAll('td').map((c) => c.text())),
  ).toEqual([
    ['docs', '-'],
    ['notes.txtdocs', '2 KB'],
  ]);

  await wrapper.get('.archive_dialog_close').trigger('click');
  wrapper.getComponent(BaseModal).vm.$emit('close');
  expect(wrapper.emitted('close')).toHaveLength(2);
});

it('asks for the password of a protected archive only until it opens', async () => {
  vi.mocked(listArchive).mockRejectedValueOnce(new Error('archive_password_required'));
  const wrapper = mount(ArchiveDialog, { props: { archive }, attachTo: document.body });
  await flushPromises();
  const input = () => wrapper.get<HTMLInputElement>('input');
  expect(document.activeElement).toBe(input().element);
  expect(wrapper.find('[role="alert"]').exists()).toBe(false);
  expect(wrapper.get('[type="submit"]').attributes('disabled')).toBeDefined();
  vi.mocked(listArchive).mockClear();
  await wrapper.get('form').trigger('submit');
  expect(listArchive).not.toHaveBeenCalled();

  vi.mocked(listArchive).mockRejectedValueOnce(new Error('archive_password_wrong'));
  await input().setValue('wrong');
  await wrapper.get('form').trigger('submit');
  await flushPromises();
  expect(listArchive).toHaveBeenLastCalledWith(archive.path, 'wrong');
  expect(wrapper.get('[role="alert"]').text()).toBe('Wrong password');
  await input().setValue('secret');
  expect(wrapper.find('[role="alert"]').exists()).toBe(false);

  vi.mocked(listArchive).mockResolvedValueOnce([file]);
  await wrapper.get('form').trigger('submit');
  await flushPromises();
  expect(wrapper.find('form').exists()).toBe(false);
  expect(wrapper.get('.archive_dialog_title').text()).toContain('1 item');

  vi.mocked(listArchive).mockRejectedValueOnce(new Error('archive_password_required'));
  await wrapper.setProps({ archive: null });
  await wrapper.setProps({ archive });
  await flushPromises();
  expect(input().element.value).toBe('');
  wrapper.unmount();
});

it('explains an archive that cannot be listed and one without items', async () => {
  for (const [reason, text] of [
    [new Error('archive_unsupported'), 'Archive format not supported'],
    [new Error('archive_unreadable'), 'The archive cannot be read'],
    [new Error('Request failed: 500'), 'The archive cannot be read'],
    [null, 'The archive cannot be read'],
  ] as const) {
    vi.mocked(listArchive).mockRejectedValueOnce(reason);
    const wrapper = mount(ArchiveDialog, { props: { archive } });
    await flushPromises();
    expect(wrapper.get('[role="alert"]').text()).toBe(text);
    expect(wrapper.find('form').exists()).toBe(false);
  }
  vi.mocked(listArchive).mockResolvedValueOnce([]);
  const empty = mount(ArchiveDialog, { props: { archive } });
  await flushPromises();
  expect(empty.find('.archive_dialog_empty').exists()).toBe(true);
});
