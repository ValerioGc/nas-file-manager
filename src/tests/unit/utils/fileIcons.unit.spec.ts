import { describe, expect, it } from 'vitest';
import archiveIcon from '@/assets/icons/thumbnail-archive.svg?url';
import documentIcon from '@/assets/icons/thumbnail-document.svg?url';
import fileIcon from '@/assets/icons/thumbnail-file.svg?url';
import folderIcon from '@/assets/icons/thumbnail-folder.svg?url';
import textIcon from '@/assets/icons/thumbnail-text.svg?url';
import { fileIconOf } from '@/utils/fileIcons';

describe('fileIconOf', () => {
  it.each([
    ['notes.txt', 'document', textIcon],
    ['README.MD', 'document', textIcon],
    ['nas.log', 'file', textIcon],
    ['manual.pdf', 'document', documentIcon],
    ['backup.zip', 'archive', archiveIcon],
    ['firmware.bin', 'file', fileIcon],
    ['txt', 'file', fileIcon],
    ['notes.txt', 'folder', folderIcon],
  ] as const)('gives %s, a %s, its icon', (name, kind, icon) => {
    expect(fileIconOf({ name, kind })).toBe(icon);
  });
});
