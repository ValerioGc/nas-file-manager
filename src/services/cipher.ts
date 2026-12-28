import { appApiUrl } from '@/services/apiUrl';
import type {
  CipherInspection,
  CipherJobRequest,
  CipherPreviewRequest,
  CipherReport,
  CipherStatus,
} from '@/types/cipher';
import { toBackendPath, toUiPath } from '@/utils/paths';
import { reach } from '@/services/reach';

/** A refusal of the engine or of the launcher, with its code. */
export class CipherError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
  ) {
    super(code);
  }
}

async function send(url: string, init?: RequestInit): Promise<Response> {
  const response = await reach(appApiUrl(url), {
    ...init,
    headers: { 'Content-Type': 'application/json', ...init?.headers },
  });
  if (!response.ok) {
    const failure = (await response.json().catch(() => null)) as { error?: unknown } | null;
    const code = typeof failure?.error === 'string' ? failure.error : 'unavailable';
    throw new CipherError(code, response.status);
  }
  return response;
}

function post(url: string, body: unknown) {
  return send(url, { method: 'POST', body: JSON.stringify(body) });
}

function toUiReport(report: CipherReport): CipherReport {
  return {
    ...report,
    written: report.written.map(toUiPath),
    failures: report.failures.map((failure) => ({ ...failure, path: toUiPath(failure.path) })),
  };
}

export async function readCipherStatus(): Promise<CipherStatus> {
  return (await send('api/cipher')).json() as Promise<CipherStatus>;
}

export async function inspectFiles(paths: string[]): Promise<CipherInspection[]> {
  const response = await post('api/cipher/inspect', { paths: paths.map(toBackendPath) });
  const inspected = (await response.json()) as CipherInspection[];
  return inspected.map((item) => ({ ...item, path: toUiPath(item.path) }));
}

export async function startCipherJob(request: CipherJobRequest): Promise<CipherReport> {
  const response = await post('api/cipher/jobs', {
    ...request,
    paths: request.paths.map(toBackendPath),
  });
  return toUiReport((await response.json()) as CipherReport);
}

export async function readCipherJob(id: number): Promise<CipherReport> {
  return toUiReport((await (await send(`api/cipher/jobs/${id}`)).json()) as CipherReport);
}

export async function stopCipherJob(id: number): Promise<void> {
  await send(`api/cipher/jobs/${id}`, { method: 'DELETE' });
}

/** The content of an encrypted file, opened in memory by the engine. */
export async function openEncryptedFile(request: CipherPreviewRequest): Promise<Blob> {
  const response = await post('api/cipher/preview', {
    ...request,
    path: toBackendPath(request.path),
  });
  return response.blob();
}
