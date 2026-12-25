/** A cloud disk connected to the NAS. */
export interface CloudDisk {
  id: string;
  name: string;
  /** False once the account no longer lets the NAS in. */
  connected: boolean;
}

export interface CloudEntry {
  id: string;
  name: string;
  folder: boolean;
  size: number;
  /** Unix milliseconds. */
  modified: number | null;
}

export interface CloudListing {
  files: CloudEntry[];
  /** Asks for the rest of a long folder. */
  next: string | null;
}

/** A folder of the path shown, without `id` for the one of the disk. */
export interface CloudFolder {
  id: string | null;
  name: string;
}

/** The restore under way or the last one, with sizes in bytes. */
export interface CloudRestore {
  running: boolean;
  stopped: boolean;
  total: number;
  done: number;
  restored: number;
  failed: number;
  failures: { name: string; reason: string }[];
  /** Restored paths with encrypted copies to decrypt, none unless it was asked for. */
  encrypted: string[];
  error: string | null;
}
