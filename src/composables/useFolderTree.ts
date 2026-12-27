import { ref, watch, type Ref } from 'vue';
import { usePreferences } from '@/composables/usePreferences';
import { useI18n } from '@/i18n';
import { listDirectory, listVolumes } from '@/services/filesystem';
import type { FileEntry } from '@/types/files';
import type { FolderNode } from '@/types/folders';
import type { VolumeInfo, VolumeKind } from '@/types/storage';
import { filterHiddenEntries } from '@/utils/fileDisplay';
import { buildFolderTree } from '@/utils/folderTree';

const byName = new Intl.Collator(undefined, { numeric: true });

async function foldersIn(path?: string): Promise<FileEntry[]> {
  const listed = await listDirectory(path);
  return listed
    .filter((entry) => entry.kind === 'folder')
    .sort((left, right) => byName.compare(left.name, right.name));
}

/**
 * Folder tree with the NAS disks first, then USB drives and network shares in groups of their own.
 * The content of a folder is read when it is opened. Follows the hidden files setting.
 */
export function useFolderTree(rootName: Ref<string>) {
  const { t } = useI18n();
  const { preferences } = usePreferences();
  const folderNodes = ref<FolderNode[]>([]);
  const volumes = ref<VolumeInfo[]>([]);
  const opened = new Map<string, FileEntry[]>();
  const reading = new Map<string, Promise<void>>();
  let disks: FileEntry[] = [];
  let latest = 0;

  function buildTree() {
    const visible = filterHiddenEntries(
      [...disks, ...[...opened.values()].flat()],
      preferences.value.showHiddenFiles,
    );
    const idsOf = (kind: VolumeKind) =>
      new Set(volumes.value.filter((volume) => volume.kind === kind).map((volume) => volume.id));
    const belongsTo = (folder: FileEntry, ids: Set<string>) =>
      ids.has(folder.path.split('/').find(Boolean) ?? '');
    const externalIds = idsOf('external');
    const networkIds = idsOf('network');
    const isRead = (path: string) => opened.has(path);
    // The tree always has its root, empty when the NAS has no disks of its own.
    const [internalRoot] = buildFolderTree(
      visible.filter((folder) => !belongsTo(folder, externalIds) && !belongsTo(folder, networkIds)),
      rootName.value,
      isRead,
    );
    const groupRoot = (ids: Set<string>, name: string, path: string) => {
      const root = buildFolderTree(
        visible.filter((folder) => belongsTo(folder, ids)),
        name,
        isRead,
      )[0];
      if (!root?.children?.length) {
        return [];
      }
      root.path = path;
      root.selectable = false;
      return [root];
    };
    folderNodes.value = [
      internalRoot,
      ...groupRoot(externalIds, t.value.usbRoot, '@external'),
      ...groupRoot(networkIds, t.value.networkRoot, '@network'),
    ];
  }

  /** A folder that cannot be read any more leaves the tree with all it holds. */
  async function readFolder(path: string) {
    try {
      opened.set(path, await foldersIn(path));
    } catch {
      for (const known of [...opened.keys()]) {
        if (known === path || known.startsWith(`${path}/`)) {
          opened.delete(known);
        }
      }
    }
  }

  /** Reads the folders in a folder of the tree, also when it was already open. */
  function readSubfolders(path: string): Promise<void> {
    const pending = reading.get(path);
    if (pending) {
      return pending;
    }
    const request = readFolder(path)
      .then(() => {
        if (folderNodes.value.length > 0) {
          buildTree();
        }
      })
      .finally(() => reading.delete(path));
    reading.set(path, request);
    return request;
  }

  async function loadFolderTree() {
    latest += 1;
    const current = latest;
    try {
      const [folders, discoveredVolumes] = await Promise.all([
        foldersIn(),
        listVolumes(),
        ...[...opened.keys()].map(readFolder),
      ]);
      if (current !== latest) {
        return;
      }
      disks = folders;
      volumes.value = discoveredVolumes;
      buildTree();
    } catch {
      if (current === latest) {
        folderNodes.value = [];
      }
    }
  }

  watch(
    () => preferences.value.showHiddenFiles,
    () => {
      void loadFolderTree();
    },
  );

  return { folderNodes, volumes, loadFolderTree, readSubfolders };
}
