import { beforeEach, expect, it, vi } from 'vitest';
import { ref } from 'vue';

const service = vi.hoisted(() => ({ listDirectory: vi.fn(), listVolumes: vi.fn() }));
vi.mock('@/services/filesystem', () => service);

import { useFolderTree } from '@/composables/useFolderTree';
import { usePreferences } from '@/composables/usePreferences';
import type { FileEntry } from '@/types/files';

const folder = (path: string, name = path.split('/').at(-1) ?? ''): FileEntry => ({
  name,
  path,
  kind: 'folder',
  size: null,
  modified: null,
});

beforeEach(() => {
  vi.clearAllMocks();
  usePreferences().preferences.value.showHiddenFiles = false;
});

it('groups the disks of the NAS, the USB drives and the network shares', async () => {
  service.listDirectory.mockResolvedValue([
    folder('/disk', 'Data'),
    folder('/usb', 'Stick'),
    folder('/share', 'Office'),
    folder('/disk/.hidden'),
  ]);
  service.listVolumes.mockResolvedValue([
    { id: 'disk', name: 'Data', kind: 'device' },
    { id: 'usb', name: 'Stick', kind: 'external' },
    { id: 'share', name: 'Office', kind: 'network' },
  ]);
  const { folderNodes, volumes, loadFolderTree } = useFolderTree(ref('Home'));

  await loadFolderTree();

  expect(volumes.value.map((volume) => volume.id)).toEqual(['disk', 'usb', 'share']);
  expect(
    folderNodes.value.map((node) => [node.name, node.path, node.selectable, node.children?.length]),
  ).toEqual([
    ['Home', '/', undefined, 1],
    ['USB', '@external', false, 1],
    ['Network', '@network', false, 1],
  ]);
});

it('keeps an empty root, leaves out empty groups and empties the tree on errors', async () => {
  service.listDirectory.mockResolvedValue([folder('/', '')]);
  service.listVolumes.mockResolvedValue([]);
  const { folderNodes, loadFolderTree } = useFolderTree(ref('Home'));

  await loadFolderTree();
  expect(folderNodes.value.map((node) => node.path)).toEqual(['/']);

  service.listVolumes.mockRejectedValueOnce(new Error('offline'));
  await loadFolderTree();
  expect(folderNodes.value).toEqual([]);
});

it('reads the folders in an open folder and keeps them when the tree is read again', async () => {
  const listings: Record<string, FileEntry[]> = {
    '/': [folder('/disk', 'Data')],
    '/disk': [
      folder('/disk/b10'),
      folder('/disk/b2'),
      { ...folder('/disk/a.txt'), kind: 'file' },
      folder('/disk/.git'),
    ],
    '/disk/b2': [folder('/disk/b2/inner')],
  };
  service.listDirectory.mockImplementation(async (path = '/') => {
    const listed = listings[path];
    if (!listed) {
      throw new Error('missing');
    }
    return listed;
  });
  service.listVolumes.mockResolvedValue([{ id: 'disk', name: 'Data', kind: 'device' }]);
  const { folderNodes, loadFolderTree, readSubfolders } = useFolderTree(ref('Home'));
  const disk = () => folderNodes.value[0].children![0];

  await loadFolderTree();
  expect(disk()).toMatchObject({ name: 'Data', unread: true, children: [] });

  await Promise.all([readSubfolders('/disk'), readSubfolders('/disk')]);
  expect(service.listDirectory).toHaveBeenCalledTimes(2);
  expect(disk().unread).toBeUndefined();
  expect(disk().children!.map((node) => [node.name, node.unread])).toEqual([
    ['b2', true],
    ['b10', true],
  ]);

  await readSubfolders('/disk/b2');
  await loadFolderTree();
  expect(disk().children![0].children!.map((node) => node.path)).toEqual(['/disk/b2/inner']);

  delete listings['/disk/b2'];
  listings['/disk'] = [folder('/disk/b10')];
  await loadFolderTree();
  expect(disk().children!.map((node) => node.path)).toEqual(['/disk/b10']);
});
