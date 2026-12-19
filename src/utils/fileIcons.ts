import type { FileKind } from '@/types/files';

import archiveIcon from '@/assets/icons/thumbnail-archive.svg?url';
import documentIcon from '@/assets/icons/thumbnail-document.svg?url';
import fileIcon from '@/assets/icons/thumbnail-file.svg?url';
import folderIcon from '@/assets/icons/thumbnail-folder.svg?url';
import imageIcon from '@/assets/icons/thumbnail-image.svg?url';
import videoIcon from '@/assets/icons/thumbnail-video.svg?url';

export const fileIcons: Record<FileKind, string> = {
  archive: archiveIcon,
  document: documentIcon,
  file: fileIcon,
  folder: folderIcon,
  image: imageIcon,
  video: videoIcon,
};
