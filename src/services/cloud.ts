import { appApiUrl } from '@/services/apiUrl';
import type { CloudDisk, CloudListing, CloudRestore } from '@/types/cloud';
import { toBackendPath } from '@/utils/paths';
import { reach } from '@/services/reach';

/** A refusal of the launcher or of the backend, with its code as message. */
async function call(path: string, method = 'GET', body?: unknown): Promise<unknown> {
  const response = await reach(appApiUrl(path), {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const answer: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const code = (answer as { error?: unknown } | null)?.error;
    throw new Error(typeof code === 'string' ? code : 'unavailable');
  }
  return answer;
}

export const listCloudDisks = () => call('api/cloud') as Promise<CloudDisk[]>;

export function listCloudFolder(disk: string, folder: string | null, page: string | null) {
  const query = new URLSearchParams();
  if (folder) {
    query.set('folder', folder);
  }
  if (page) {
    query.set('page', page);
  }
  return call(`api/cloud/${encodeURIComponent(disk)}/files?${query}`) as Promise<CloudListing>;
}

export async function startCloudRestore(
  disk: string,
  folder: string | null,
  ids: string[],
  destination: string,
  decrypt: boolean,
): Promise<void> {
  const body = { folder, ids, destination: toBackendPath(destination), decrypt };
  await call(`api/cloud/${encodeURIComponent(disk)}/restore`, 'POST', body);
}

export const readCloudRestore = () => call('api/cloud/restore') as Promise<CloudRestore>;

export async function stopCloudRestore(): Promise<void> {
  await call('api/cloud/restore', 'DELETE');
}
