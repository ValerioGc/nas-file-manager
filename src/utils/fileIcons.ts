import type { FileEntry, FileKind } from '@/types/files';

import archiveIcon from '@/assets/icons/thumbnail-archive.svg?url';
import documentIcon from '@/assets/icons/thumbnail-document.svg?url';
import fileIcon from '@/assets/icons/thumbnail-file.svg?url';
import folderIcon from '@/assets/icons/thumbnail-folder.svg?url';
import imageIcon from '@/assets/icons/thumbnail-image.svg?url';
import textIcon from '@/assets/icons/thumbnail-text.svg?url';
import videoIcon from '@/assets/icons/thumbnail-video.svg?url';

const kindIcons: Record<FileKind, string> = {
  archive: archiveIcon,
  document: documentIcon,
  file: fileIcon,
  folder: folderIcon,
  image: imageIcon,
  video: videoIcon,
};

const TEXT_EXTENSIONS = new Set(
  (
    'txt md log csv tsv json xml yml yaml toml ini conf cfg env properties srt vtt ' +
    'html css scss js mjs ts vue py rs sh bat ps1 sql c h cpp java php go rb'
  ).split(' '),
);

/** Files read as plain text. The backend calls some of them documents and the others just files. */
export function isTextFile({ kind, name }: Pick<FileEntry, 'kind' | 'name'>) {
  const dot = name.lastIndexOf('.');
  return (
    (kind === 'document' || kind === 'file') &&
    dot >= 0 &&
    TEXT_EXTENSIONS.has(name.slice(dot + 1).toLowerCase())
  );
}

export function fileIconOf(file: Pick<FileEntry, 'kind' | 'name'>) {
  return isTextFile(file) ? textIcon : kindIcons[file.kind];
}
