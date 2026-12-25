import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CipherError,
  inspectFiles,
  openEncryptedFile,
  readCipherJob,
  readCipherStatus,
  startCipherJob,
} from '@/services/cipher';
import type { CipherReport } from '@/types/cipher';
import type { FileEntry } from '@/types/files';

vi.mock('@/services/cipher', async (original) => ({
  ...(await original<typeof import('@/services/cipher')>()),
  inspectFiles: vi.fn(),
  openEncryptedFile: vi.fn(),
  readCipherJob: vi.fn(),
  readCipherStatus: vi.fn(),
  startCipherJob: vi.fn(),
}));

type Cipher = typeof import('@/composables/useCipher');

const note: FileEntry = {
  name: 'note.txt',
  path: '/disk/note.txt',
  kind: 'file',
  size: 4,
  modified: 1,
};
const sealed: FileEntry = { ...note, name: 'note.txt.gpg', path: '/disk/note.txt.gpg' };
const folder: FileEntry = {
  name: 'Foto',
  path: '/disk/Foto',
  kind: 'folder',
  size: null,
  modified: 1,
};

function report(changes: Partial<CipherReport> = {}): CipherReport {
  return {
    id: 1,
    action: 'seal',
    state: 'done',
    files_total: 1,
    files_done: 1,
    bytes_total: 10,
    bytes_done: 10,
    skipped: 0,
    written: ['/disk/note.txt.gpg'],
    failures: [],
    ...changes,
  };
}

async function fresh(): Promise<Cipher> {
  vi.resetModules();
  return import('@/composables/useCipher');
}

async function ready(cipher: Cipher) {
  vi.mocked(readCipherStatus).mockResolvedValueOnce({
    installed: true,
    running: true,
    active: true,
  });
  await cipher.loadCipherStatus();
}

function actions(cipher: Cipher) {
  const options = { done: vi.fn(), failed: vi.fn(), changed: vi.fn(async () => undefined) };
  return { options, ...cipher.useCipherActions(options) };
}

describe('useCipher', () => {
  beforeEach(() => {
    vi.useRealTimers();
    vi.mocked(inspectFiles).mockReset();
    vi.mocked(openEncryptedFile).mockReset();
    vi.mocked(readCipherJob).mockReset();
    vi.mocked(readCipherStatus).mockReset();
    vi.mocked(startCipherJob).mockReset();
  });

  it('reads the locks of the files only while the engine is ready', async () => {
    const cipher = await fresh();
    await cipher.inspectEntries([note]);
    expect(inspectFiles).not.toHaveBeenCalled();

    vi.mocked(readCipherStatus).mockRejectedValueOnce(new Error('down'));
    await cipher.loadCipherStatus();
    expect(cipher.cipherReady.value).toBe(false);

    await ready(cipher);
    expect(cipher.cipherReady.value).toBe(true);
    vi.mocked(inspectFiles)
      .mockResolvedValueOnce([
        { path: sealed.path, state: 'encrypted', lock: { kind: 'password' } },
        { path: note.path, state: 'plain' },
      ])
      .mockRejectedValueOnce(new Error('unreachable'));
    await cipher.inspectEntries([sealed, note, folder]);
    expect(inspectFiles).toHaveBeenCalledWith([sealed.path, note.path]);
    const { isEncrypted, lockOf } = cipher.useCipher();
    expect(isEncrypted(sealed.path)).toBe(true);
    expect(lockOf(sealed.path)).toEqual({ kind: 'password' });
    expect(isEncrypted(note.path)).toBe(false);

    await cipher.inspectEntries([sealed]);
    expect(isEncrypted(sealed.path)).toBe(true);
    await cipher.inspectEntries([folder]);
    expect(inspectFiles).toHaveBeenCalledTimes(2);
  });

  it('keeps only the latest reading of the locks', async () => {
    const cipher = await fresh();
    await ready(cipher);
    let first: (value: Awaited<ReturnType<typeof inspectFiles>>) => void = () => undefined;
    vi.mocked(inspectFiles)
      .mockImplementationOnce(() => new Promise((resolve) => (first = resolve)))
      .mockResolvedValueOnce([{ path: note.path, state: 'plain' }]);
    const slow = cipher.inspectEntries([note]);
    await cipher.inspectEntries([note]);
    first([{ path: note.path, state: 'encrypted', lock: { kind: 'default' } }]);
    await slow;
    expect(cipher.useCipher().isEncrypted(note.path)).toBe(false);
  });

  it('names an opened file without its extension', async () => {
    const { plainName } = await fresh();
    expect(plainName('photo.jpg.gpg')).toBe('photo.jpg');
    expect(plainName('PHOTO.GPG')).toBe('PHOTO');
    expect(plainName('.gpg')).toBe('.gpg');
    expect(plainName('note.txt')).toBe('note.txt');
  });

  it('follows an operation until it ends and reports its progress', async () => {
    vi.useFakeTimers();
    const cipher = await fresh();
    vi.mocked(startCipherJob).mockResolvedValueOnce(report({ state: 'running', bytes_done: 0 }));
    vi.mocked(readCipherJob).mockResolvedValueOnce(report());
    const progress = vi.fn();
    const running = cipher.runCipherJob(
      { action: 'seal', paths: [note.path], lock: { kind: 'default' } },
      progress,
    );
    await vi.advanceTimersByTimeAsync(cipher.POLL_MS);
    expect((await running).state).toBe('done');
    expect(progress).toHaveBeenCalledTimes(2);
    expect(readCipherJob).toHaveBeenCalledWith(1);
  });

  it('encrypts with the default password or with a password of its own', async () => {
    const cipher = await fresh();
    const { options, prompt, encrypt, respond } = actions(cipher);
    vi.mocked(startCipherJob).mockResolvedValue(report());

    const first = encrypt([note]);
    expect(prompt.value).toEqual({ mode: 'seal', files: [note.path], lock: null, retry: false });
    respond({ useDefault: true, password: '', remember: false });
    await first;
    expect(startCipherJob).toHaveBeenLastCalledWith({
      action: 'seal',
      paths: [note.path],
      lock: { kind: 'default' },
    });
    expect(options.done).toHaveBeenCalledWith('Files encrypted (1)');
    expect(options.changed).toHaveBeenCalled();

    const second = encrypt([note]);
    respond({ useDefault: false, password: 'a long enough password', remember: false });
    await second;
    expect(startCipherJob).toHaveBeenLastCalledWith({
      action: 'seal',
      paths: [note.path],
      lock: { kind: 'password', password: 'a long enough password' },
    });

    const third = encrypt([note]);
    respond(null);
    await third;
    expect(startCipherJob).toHaveBeenCalledTimes(2);
  });

  it('splits a large selection in several operations with one outcome', async () => {
    const cipher = await fresh();
    const { options, encrypt, respond } = actions(cipher);
    const files = Array.from({ length: 300 }, (_, index) => ({
      ...note,
      path: `/disk/note ${index}.txt`,
    }));
    const failures = [{ path: '/disk/note 0.txt', error: 'target_exists' }];
    vi.mocked(startCipherJob).mockImplementation(async ({ paths }) =>
      report({
        files_total: paths.length,
        written: paths,
        failures: paths.includes('/disk/note 0.txt') ? failures : [],
      }),
    );
    const run = async () => {
      const running = encrypt(files);
      respond({ useDefault: true, password: '', remember: false });
      await running;
    };
    await run();
    const sent = vi.mocked(startCipherJob).mock.calls.map(([request]) => request.paths);
    expect(sent.length).toBeGreaterThan(1);
    expect(sent.flat()).toEqual(files.map((file) => file.path));
    expect(options.changed).toHaveBeenCalledTimes(1);
    expect(options.failed).toHaveBeenCalledExactlyOnceWith(
      '1 of 300 files not processed. A file with the same name already exists',
    );

    vi.mocked(startCipherJob)
      .mockClear()
      .mockResolvedValue(report({ state: 'cancelled' }));
    await run();
    expect(startCipherJob).toHaveBeenCalledTimes(1);
  });

  it('tells why an operation could not start, stopped or left files behind', async () => {
    const cipher = await fresh();
    const { options, encrypt, respond } = actions(cipher);
    vi.mocked(startCipherJob)
      .mockRejectedValueOnce(new CipherError('selection_too_large', 413))
      .mockResolvedValueOnce(report({ state: 'cancelled' }))
      .mockResolvedValueOnce(
        report({ files_total: 3, failures: [{ path: note.path, error: 'target_exists' }] }),
      )
      .mockRejectedValueOnce(new Error('offline'));

    for (let run = 0; run < 4; run += 1) {
      const running = encrypt([note]);
      respond({ useDefault: true, password: '', remember: false });
      await running;
    }

    expect(options.failed).toHaveBeenNthCalledWith(
      1,
      'Too many items selected for one operation. Their folder can be selected instead.',
    );
    expect(options.done).toHaveBeenCalledWith(
      'Operation stopped. The files done so far stay as they are.',
    );
    expect(options.failed).toHaveBeenNthCalledWith(
      2,
      '1 of 3 files not processed. A file with the same name already exists',
    );
    expect(options.failed).toHaveBeenNthCalledWith(3, 'The encryption engine is not reachable');
  });

  it('asks again for the files a password did not open, then remembers it', async () => {
    const cipher = await fresh();
    const { options, prompt, decrypt, respond } = actions(cipher);
    const locked = { path: sealed.path, error: 'wrong_password' };
    vi.mocked(startCipherJob)
      .mockResolvedValueOnce(
        report({ action: 'open', files_total: 2, written: [], failures: [locked] }),
      )
      .mockResolvedValueOnce(report({ action: 'open', written: [note.path] }))
      .mockResolvedValueOnce(report({ action: 'open', written: [note.path] }));

    const running = decrypt([folder]);
    expect(prompt.value).toEqual({ mode: 'open', files: [folder.path], lock: null, retry: false });
    respond({ useDefault: false, password: 'first', remember: true });
    await vi.waitFor(() => expect(prompt.value?.retry).toBe(true));
    expect(prompt.value?.files).toEqual([sealed.path]);
    respond({ useDefault: false, password: 'second', remember: true });
    await running;

    expect(startCipherJob).toHaveBeenNthCalledWith(2, {
      action: 'open',
      paths: [sealed.path],
      password: 'second',
      remember: true,
    });
    expect(options.done).toHaveBeenCalledWith('Files decrypted (1)');

    await decrypt([sealed]);
    expect(startCipherJob).toHaveBeenLastCalledWith({
      action: 'open',
      paths: [sealed.path],
      password: undefined,
      remember: false,
    });
  });

  it('stops asking when the dialog is closed or other failures remain', async () => {
    const cipher = await fresh();
    const { options, decrypt, respond } = actions(cipher);
    vi.mocked(startCipherJob)
      .mockResolvedValueOnce(
        report({
          action: 'open',
          files_total: 2,
          failures: [
            { path: sealed.path, error: 'wrong_password' },
            { path: note.path, error: 'damaged' },
          ],
        }),
      )
      .mockRejectedValueOnce(new CipherError('not_active', 409));

    const first = decrypt([sealed, note]);
    respond({ useDefault: false, password: 'secret', remember: false });
    await first;
    expect(options.failed).toHaveBeenCalledWith('2 of 2 files not processed. Wrong password');

    const second = decrypt([sealed]);
    respond({ useDefault: false, password: 'secret', remember: false });
    await second;
    expect(options.failed).toHaveBeenLastCalledWith('The encryption engine is not active');

    const third = decrypt([sealed]);
    respond(null);
    await third;
    expect(startCipherJob).toHaveBeenCalledTimes(2);
  });

  it('opens an encrypted file in memory, asking again after a wrong password', async () => {
    const cipher = await fresh();
    const { options, prompt, content, open, respond, closeContent } = actions(cipher);
    const blob = new Blob(['plain']);
    vi.mocked(openEncryptedFile)
      .mockRejectedValueOnce(new CipherError('wrong_password', 400))
      .mockResolvedValueOnce(blob)
      .mockRejectedValueOnce(new CipherError('too_large', 400));

    const running = open(sealed);
    expect(prompt.value?.lock).toBeNull();
    respond({ useDefault: false, password: 'wrong', remember: false });
    await vi.waitFor(() => expect(prompt.value?.retry).toBe(true));
    respond({ useDefault: false, password: 'right', remember: false });
    await running;
    expect(content.value).toEqual({ name: 'note.txt', blob });
    closeContent();
    expect(content.value).toBeNull();

    const failing = open(sealed);
    respond({ useDefault: false, password: 'right', remember: false });
    await failing;
    expect(options.failed).toHaveBeenCalledWith(
      'The file is larger than 100 MB and has to be decrypted before it can be opened.',
    );

    const closed = open(sealed);
    const replaced = open(sealed);
    await closed;
    respond(null);
    await replaced;
    expect(openEncryptedFile).toHaveBeenCalledTimes(3);
  });
});
