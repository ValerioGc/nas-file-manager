/** Who can open an encrypted file. */
export type CipherLock =
  | { kind: 'default' }
  | { kind: 'rule'; id: string }
  | { kind: 'password' }
  | { kind: 'recovery' }
  | { kind: 'other' };

export interface CipherInspection {
  path: string;
  state: 'plain' | 'encrypted' | 'damaged' | 'unreadable';
  lock?: CipherLock;
  error?: string;
}

/** What the launcher tells of the encryption engine. */
export interface CipherStatus {
  installed: boolean;
  running: boolean;
  active: boolean;
}

export interface CipherFailure {
  path: string;
  error: string;
}

/** Progress and outcome of an operation of the engine. */
export interface CipherReport {
  id: number;
  action: 'seal' | 'open';
  state: 'running' | 'done' | 'cancelled';
  files_total: number;
  files_done: number;
  bytes_total: number;
  bytes_done: number;
  skipped: number;
  written: string[];
  failures: CipherFailure[];
}

export type CipherJobRequest =
  | {
      action: 'seal';
      paths: string[];
      lock: { kind: 'default' } | { kind: 'password'; password: string };
    }
  | { action: 'open'; paths: string[]; password?: string; remember: boolean };

export interface CipherPreviewRequest {
  path: string;
  password?: string;
  remember: boolean;
}

/** A question of the password dialog. */
export interface CipherPrompt {
  mode: 'seal' | 'open';
  files: string[];
  /** Who can open the files, when they all share it. */
  lock: CipherLock['kind'] | null;
  /** Files a previous password did not open. */
  retry: boolean;
}

/** The answer of the password dialog. */
export interface CipherSecret {
  useDefault: boolean;
  password: string;
  remember: boolean;
}

/** The content of an encrypted file opened in memory. */
export interface CipherContent {
  name: string;
  blob: Blob;
}
