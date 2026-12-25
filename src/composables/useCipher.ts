import { computed, ref } from 'vue';
import { useI18n } from '@/i18n';
import {
  CipherError,
  inspectFiles,
  openEncryptedFile,
  readCipherJob,
  readCipherStatus,
  startCipherJob,
} from '@/services/cipher';
import type {
  CipherContent,
  CipherJobRequest,
  CipherLock,
  CipherPrompt,
  CipherReport,
  CipherSecret,
  CipherStatus,
} from '@/types/cipher';
import type { FileEntry } from '@/types/files';
import type { en } from '@/i18n/locales/en';
import type { TransferState } from '@/types/transfers';

/** How long the engine keeps a password the user asked it to remember. */
export const REMEMBERED_MS = 5 * 60 * 1000;
export const POLL_MS = 1000;
export const ENCRYPTED_EXTENSION = '.gpg';
/** Room for the paths of one request, whose body the launcher limits, and for the disk of each. */
const ROOM_PER_REQUEST = 24 * 1024;
const ROOM_PER_PATH = 128;
const PASSWORD_CODES = new Set(['password_required', 'wrong_password']);

/** The text of each refusal of the engine, by its code. */
const REASONS: Record<string, keyof typeof en> = {
  wrong_password: 'cipherWrongPassword',
  password_required: 'cipherPasswordRequired',
  weak_password: 'cipherWeakPassword',
  damaged: 'cipherDamaged',
  target_exists: 'cipherTargetExists',
  too_large: 'cipherTooLarge',
  not_active: 'cipherNotActive',
  key_not_found: 'cipherNoKey',
  no_matching_key: 'cipherNoKey',
  invalid_path: 'cipherInvalidPath',
  not_a_file: 'cipherInvalidPath',
  too_many_files: 'cipherTooManyFiles',
  selection_too_large: 'cipherSelectionTooLarge',
  io: 'cipherDiskError',
  cancelled: 'cipherStopped',
};

const status = ref<CipherStatus | null>(null);
const locks = ref<Record<string, CipherLock>>({});
let rememberedUntil = 0;
let inspection = 0;

/** True when the engine is installed, running and has its keys. */
export const cipherReady = computed(
  () => status.value?.running === true && status.value.active === true,
);

export async function loadCipherStatus() {
  try {
    status.value = await readCipherStatus();
  } catch {
    status.value = null;
  }
}

/** Reads which of the files are encrypted, for their icon. Folders are not read. */
export async function inspectEntries(entries: FileEntry[]) {
  const current = ++inspection;
  const paths = entries.filter((entry) => entry.kind !== 'folder').map((entry) => entry.path);
  if (!cipherReady.value || paths.length === 0) {
    return;
  }
  try {
    const inspected = await inspectFiles(paths);
    if (current !== inspection) {
      return;
    }
    const next = { ...locks.value };
    for (const item of inspected) {
      if (item.state === 'encrypted' && item.lock) {
        next[item.path] = item.lock;
      } else {
        delete next[item.path];
      }
    }
    locks.value = next;
  } catch {
    // The icons stay as they were until the next reading.
  }
}

export function useCipher() {
  function lockOf(path: string): CipherLock | null {
    return locks.value[path] ?? null;
  }

  function isEncrypted(path: string) {
    return lockOf(path) !== null;
  }

  return { ready: cipherReady, lockOf, isEncrypted };
}

/** Name of the file once opened, the encrypted name without its extension. */
export function plainName(name: string) {
  return name.toLowerCase().endsWith(ENCRYPTED_EXTENSION) &&
    name.length > ENCRYPTED_EXTENSION.length
    ? name.slice(0, -ENCRYPTED_EXTENSION.length)
    : name;
}

function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Splits a selection in groups that fit in one request to the engine. */
function grouped(paths: string[]): string[][] {
  const groups: string[][] = [];
  let room = 0;
  for (const path of paths) {
    const size = encodeURIComponent(path).length + ROOM_PER_PATH;
    if (groups.length === 0 || size > room) {
      groups.push([]);
      room = ROOM_PER_REQUEST;
    }
    groups.at(-1)?.push(path);
    room -= size;
  }
  return groups;
}

/** Runs an operation group after group, and gives a single report of them all. */
async function runInGroups(request: CipherJobRequest, progress: (percentage: number) => void) {
  const groups = grouped(request.paths);
  let whole: CipherReport | null = null;
  for (const [index, paths] of groups.entries()) {
    const report: CipherReport = await runCipherJob({ ...request, paths }, (now) =>
      progress(Math.round((index * 100 + percent(now)) / groups.length)),
    );
    whole = whole
      ? {
          ...report,
          files_total: whole.files_total + report.files_total,
          written: [...whole.written, ...report.written],
          failures: [...whole.failures, ...report.failures],
        }
      : report;
    if (report.state !== 'done') {
      break;
    }
  }
  return whole;
}

/** Starts an operation and follows it until it ends. */
export async function runCipherJob(
  request: CipherJobRequest,
  progress: (report: CipherReport) => void,
): Promise<CipherReport> {
  let report = await startCipherJob(request);
  progress(report);
  while (report.state === 'running') {
    await wait(POLL_MS);
    report = await readCipherJob(report.id);
    progress(report);
  }
  return report;
}

function percent(report: CipherReport) {
  return report.bytes_total > 0
    ? Math.min(100, Math.round((report.bytes_done * 100) / report.bytes_total))
    : 0;
}

interface CipherActionOptions {
  done: (message: string) => void;
  failed: (message: string) => void;
  changed: () => Promise<void>;
}

/** Encrypting, decrypting and opening files, with the password dialog they need. */
export function useCipherActions(options: CipherActionOptions) {
  const { t } = useI18n();
  const { lockOf } = useCipher();
  const prompt = ref<CipherPrompt | null>(null);
  const content = ref<CipherContent | null>(null);
  const progress = ref<TransferState | null>(null);
  const isBusy = ref(false);
  let answer: ((secret: CipherSecret | null) => void) | null = null;

  function ask(next: CipherPrompt) {
    answer?.(null);
    prompt.value = next;
    return new Promise<CipherSecret | null>((resolve) => {
      answer = resolve;
    });
  }

  function respond(secret: CipherSecret | null) {
    const resolve = answer;
    answer = null;
    prompt.value = null;
    resolve?.(secret);
  }

  /** A remembered password lets the engine open files without asking again. */
  function remembered(): CipherSecret | null {
    return Date.now() < rememberedUntil
      ? { useDefault: false, password: '', remember: false }
      : null;
  }

  function keep(secret: CipherSecret) {
    if (secret.remember) {
      rememberedUntil = Date.now() + REMEMBERED_MS;
    }
  }

  function sharedLock(paths: string[]) {
    const kinds = new Set(paths.map((path) => lockOf(path)?.kind ?? null));
    return kinds.size === 1 ? [...kinds][0] : null;
  }

  function reason(code: string) {
    return t.value[REASONS[code] ?? 'cipherUnavailable'];
  }

  function codeOf(error: unknown) {
    return error instanceof CipherError ? error.code : 'unavailable';
  }

  async function track(request: CipherJobRequest): Promise<CipherReport | null> {
    const seal = request.action === 'seal';
    const label = seal ? t.value.cipherEncrypting : t.value.cipherDecrypting;
    isBusy.value = true;
    progress.value = { kind: seal ? 'encrypt' : 'decrypt', label, progress: 0 };
    try {
      return await runInGroups(request, (percentage) => {
        progress.value = { kind: seal ? 'encrypt' : 'decrypt', label, progress: percentage };
      });
    } catch (error) {
      options.failed(reason(codeOf(error)));
      return null;
    } finally {
      progress.value = null;
      isBusy.value = false;
      await options.changed();
    }
  }

  function summarize(report: CipherReport) {
    const texts = t.value;
    if (report.state === 'cancelled') {
      options.done(texts.cipherStopped);
      return;
    }
    const first = report.failures[0];
    if (!first) {
      const count = String(report.written.length);
      const message = report.action === 'seal' ? texts.cipherEncrypted : texts.cipherDecrypted;
      options.done(message.replace('{count}', count));
      return;
    }
    options.failed(
      texts.cipherPartial
        .replace('{failed}', String(report.failures.length))
        .replace('{total}', String(report.files_total))
        .replace('{reason}', reason(first.error)),
    );
  }

  async function encrypt(files: FileEntry[]) {
    const paths = files.map((file) => file.path);
    const secret = await ask({ mode: 'seal', files: paths, lock: null, retry: false });
    if (!secret) {
      return;
    }
    const lock = secret.useDefault
      ? ({ kind: 'default' } as const)
      : ({ kind: 'password', password: secret.password } as const);
    const report = await track({ action: 'seal', paths, lock });
    if (report) {
      summarize(report);
    }
  }

  /** Decrypts the files, asking again for those the password given did not open. */
  async function decrypt(files: Pick<FileEntry, 'path'>[]) {
    let paths = files.map((file) => file.path);
    let secret = remembered();
    let retry = false;
    for (;;) {
      secret ??= await ask({ mode: 'open', files: paths, lock: sharedLock(paths), retry });
      if (!secret) {
        return;
      }
      const report = await track({
        action: 'open',
        paths,
        password: secret.password || undefined,
        remember: secret.remember,
      });
      if (!report) {
        return;
      }
      const locked = report.failures.filter((failure) => PASSWORD_CODES.has(failure.error));
      if (locked.length < report.files_total) {
        keep(secret);
      }
      if (
        locked.length === 0 ||
        locked.length < report.failures.length ||
        report.state !== 'done'
      ) {
        summarize(report);
        return;
      }
      paths = locked.map((failure) => failure.path);
      retry = secret.password !== '';
      secret = null;
    }
  }

  /** Opens an encrypted file in memory and shows it, without writing it in clear. */
  async function open(file: FileEntry) {
    let secret = remembered();
    let retry = false;
    for (;;) {
      secret ??= await ask({
        mode: 'open',
        files: [file.path],
        lock: lockOf(file.path)?.kind ?? null,
        retry,
      });
      if (!secret) {
        return;
      }
      isBusy.value = true;
      try {
        const blob = await openEncryptedFile({
          path: file.path,
          password: secret.password || undefined,
          remember: secret.remember,
        });
        keep(secret);
        content.value = { name: plainName(file.name), blob };
        return;
      } catch (error) {
        const code = codeOf(error);
        if (!PASSWORD_CODES.has(code)) {
          options.failed(reason(code));
          return;
        }
        retry = secret.password !== '';
        secret = null;
      } finally {
        isBusy.value = false;
      }
    }
  }

  function closeContent() {
    content.value = null;
  }

  return { prompt, content, progress, isBusy, respond, encrypt, decrypt, open, closeContent };
}
