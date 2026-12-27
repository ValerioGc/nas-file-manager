export interface FolderNode {
  name: string;
  path: string;
  children?: FolderNode[];
  selectable?: boolean;
  /** Its folders are not read yet, so it may have some. */
  unread?: boolean;
}
