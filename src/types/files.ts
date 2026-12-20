export type FileKind = 'folder' | 'image' | 'video' | 'document' | 'archive' | 'file';

export interface FileEntry {
  name: string;
  path: string;
  kind: FileKind;
  hidden?: boolean;
  /** A folder kept in sync with a computer. */
  synced?: boolean;
  size: number | null;
  modified: number | string | null;
}

export type FileSort = 'modified' | 'name' | 'size' | 'type';

export type FileNameValidationError =
  'nameRequired' | 'invalidName' | 'reservedName' | 'nameTooLong' | 'fileExtensionRequired';

export type ClipboardMode = 'copy' | 'cut';

export interface FileClipboard {
  files: FileEntry[];
  mode: ClipboardMode;
}

export interface CopyMoveRequest {
  destination: string;
  source: string;
}

export interface RenameRequest {
  name: string;
  path: string;
}

/** What the backend answers when an archive cannot be listed. */
export type ArchiveFailure =
  | 'archive_password_required'
  | 'archive_password_wrong'
  | 'archive_unreadable'
  | 'archive_unsupported';

export interface ArchiveRequest {
  path: string;
  password?: string | null;
}
