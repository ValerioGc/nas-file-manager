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

export interface CipherStatus {
  installed: boolean;
  running: boolean;
  active: boolean;
}

export interface CipherFailure {
  path: string;
  error: string;
}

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

export interface CipherPrompt {
  mode: 'seal' | 'open';
  files: string[];
  /** Who can open the files, when they all share it. */
  lock: CipherLock['kind'] | null;
  /** Files a previous password did not open. */
  retry: boolean;
}

export interface CipherSecret {
  useDefault: boolean;
  password: string;
  remember: boolean;
}

export interface CipherContent {
  name: string;
  blob: Blob;
}
