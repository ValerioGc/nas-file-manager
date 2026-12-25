import { computed, ref } from 'vue';
import { useI18n } from '@/i18n';
import type { en } from '@/i18n/locales/en';
import { listCloudDisks, readCloudRestore, startCloudRestore } from '@/services/cloud';
import type { CloudDisk, CloudRestore } from '@/types/cloud';
import type { TransferState } from '@/types/transfers';
import { messageOf } from '@/utils/errors';

const POLL = 1000;

/** Text of each code of the launcher and of the backend. */
const REASONS: ReadonlyMap<string, keyof typeof en> = new Map([
  ['cloud_unauthorized', 'cloudExpired'],
  ['cloud_offline', 'cloudOffline'],
  ['cloud_limit', 'cloudLimited'],
  ['cloud_missing', 'cloudGone'],
  ['cloud_unknown_disk', 'cloudRemoved'],
  ['nas_full', 'cloudNasFull'],
  ['restore_running', 'cloudBusy'],
]);

const disks = ref<CloudDisk[]>([]);
const restore = ref<CloudRestore | null>(null);
let following = false;

/** The disks of the navigation, none while the launcher cannot tell or the feature is off. */
export async function loadCloudDisks() {
  try {
    const found = await listCloudDisks();
    disks.value = Array.isArray(found) ? found : [];
  } catch {
    disks.value = [];
  }
}

/** Tells how a restore ended, with the paths left to decrypt. */
type Ended = (message: string, encrypted: string[]) => void;

export function useCloud() {
  const { t } = useI18n();

  /** The text of a code, the general one for a code without a text. */
  function reasonOf(code: string): string {
    return t.value[REASONS.get(code) ?? 'cloudUnavailable'];
  }

  const progress = computed<TransferState | null>(() => {
    const now = restore.value;
    if (!now?.running) {
      return null;
    }
    return {
      kind: 'download',
      label: t.value.cloudRestoring,
      progress: now.total > 0 ? Math.min(100, Math.round((now.done / now.total) * 100)) : 0,
    };
  });

  /** What a finished restore did, in one sentence for each part. */
  function outcome(ended: CloudRestore): string {
    const parts = [t.value.cloudRestored.replace('{count}', String(ended.restored))];
    if (ended.stopped) {
      parts.push(t.value.cloudStopped);
    }
    if (ended.error) {
      parts.push(reasonOf(ended.error));
    }
    if (ended.failed > 0) {
      const names = ended.failures.map((failure) => failure.name).join(', ');
      parts.push(
        t.value.cloudFailed
          .replace('{count}', String(ended.failed))
          .replace('{names}', () => names),
      );
    }
    return parts.join(' ');
  }

  /** Follows a restore until it ends, also one started before the page was opened. */
  async function follow(ended: Ended) {
    if (following) {
      return;
    }
    following = true;
    try {
      for (;;) {
        const now = await readCloudRestore();
        restore.value = now;
        if (!now.running) {
          ended(outcome(now), now.stopped ? [] : now.encrypted);
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, POLL));
      }
    } catch (error) {
      restore.value = null;
      ended(reasonOf(messageOf(error, '')), []);
    } finally {
      following = false;
    }
  }

  /** Goes on showing a restore found under way. Silent when there is none. */
  async function resume(ended: Ended) {
    try {
      if ((await readCloudRestore()).running) {
        await follow(ended);
      }
    } catch {
      restore.value = null;
    }
  }

  async function start(
    disk: string,
    folder: string | null,
    ids: string[],
    destination: string,
    decrypt: boolean,
    ended: Ended,
  ) {
    try {
      await startCloudRestore(disk, folder, ids, destination, decrypt);
    } catch (error) {
      ended(reasonOf(messageOf(error, '')), []);
      return;
    }
    await follow(ended);
  }

  return { disks, restore, progress, reasonOf, resume, start };
}
