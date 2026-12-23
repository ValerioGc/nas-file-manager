import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CipherError,
  inspectFiles,
  openEncryptedFile,
  readCipherJob,
  readCipherStatus,
  startCipherJob,
  stopCipherJob,
} from '@/services/cipher';

function answer(body: unknown, status = 200) {
  return new Response(body === undefined ? null : JSON.stringify(body), { status });
}

function sent(call: number) {
  return JSON.parse(String(vi.mocked(fetch).mock.calls[call]?.[1]?.body)) as unknown;
}

const report = {
  id: 3,
  action: 'seal',
  state: 'running',
  files_total: 2,
  files_done: 1,
  bytes_total: 10,
  bytes_done: 5,
  skipped: 0,
  written: ['disk/Foto/a.jpg.gpg'],
  failures: [{ path: 'disk/Foto/b.jpg', error: 'io' }],
};

describe('cipher service', () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    window.history.replaceState({}, '', '/');
    vi.stubGlobal('fetch', vi.fn());
  });

  it('reads the state of the engine and inspects with the paths of the backend', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(answer({ installed: true, running: true, active: true }))
      .mockResolvedValueOnce(
        answer([{ path: 'disk/a.txt.gpg', state: 'encrypted', lock: { kind: 'default' } }]),
      );

    expect(await readCipherStatus()).toEqual({ installed: true, running: true, active: true });
    const inspected = await inspectFiles(['/disk/a.txt.gpg']);

    expect(fetch).toHaveBeenCalledWith('api/cipher', expect.anything());
    expect(sent(1)).toEqual({ paths: ['disk/a.txt.gpg'] });
    expect(inspected).toEqual([
      { path: '/disk/a.txt.gpg', state: 'encrypted', lock: { kind: 'default' } },
    ]);
  });

  it('starts, follows and stops operations with the paths of the interface', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(answer(report, 202))
      .mockResolvedValueOnce(answer({ ...report, state: 'done' }))
      .mockResolvedValueOnce(answer(undefined, 204));

    const started = await startCipherJob({
      action: 'seal',
      paths: ['/disk/Foto'],
      lock: { kind: 'default' },
    });
    const followed = await readCipherJob(3);
    await stopCipherJob(3);

    expect(sent(0)).toEqual({ action: 'seal', paths: ['disk/Foto'], lock: { kind: 'default' } });
    expect(started.written).toEqual(['/disk/Foto/a.jpg.gpg']);
    expect(started.failures).toEqual([{ path: '/disk/Foto/b.jpg', error: 'io' }]);
    expect(followed.state).toBe('done');
    expect(fetch).toHaveBeenLastCalledWith(
      'api/cipher/jobs/3',
      expect.objectContaining({ method: 'DELETE' }),
    );
  });

  it('opens a file in memory and carries the code of a refusal', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response('plain content', { status: 200 }))
      .mockResolvedValueOnce(answer({ error: 'wrong_password' }, 400))
      .mockResolvedValueOnce(new Response('not json', { status: 502 }));

    const blob = await openEncryptedFile({
      path: '/disk/a.txt.gpg',
      password: 'x',
      remember: true,
    });
    expect(await blob.text()).toBe('plain content');
    expect(sent(0)).toEqual({ path: 'disk/a.txt.gpg', password: 'x', remember: true });

    const refused = await openEncryptedFile({ path: '/disk/a.txt.gpg', remember: false }).catch(
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(CipherError);
    expect(refused).toMatchObject({ code: 'wrong_password', status: 400 });
    await expect(readCipherStatus()).rejects.toMatchObject({ code: 'unavailable', status: 502 });
  });
});
