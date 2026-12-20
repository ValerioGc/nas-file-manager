import { createNasShell, type NotificationTone, type PickerFile } from '@valeriogc/nas-base-app';
import { messageOf } from '@/utils/errors';

/** Single bridge to the launcher, including its context. */
export const shell = createNasShell();

/** Returns false when no launcher is available to show the notification. */
export function notifyNasShell(
  title: string,
  message = '',
  tone: NotificationTone = 'info',
): boolean {
  return shell.notify(title, message, tone);
}

const IMAGE_VIEWER = 'nas-picture-manager';
const TEXT_EDITOR = 'nas-text-editor';

/** The formats the image application opens. */
const IMAGE_EXTENSIONS = new Set([
  'png',
  'jpg',
  'jpeg',
  'webp',
  'gif',
  'bmp',
  'tif',
  'tiff',
  'ico',
]);

export function isViewableImage(name: string): boolean {
  const extension = name.split('.').slice(1).at(-1) ?? '';
  return IMAGE_EXTENSIONS.has(extension.toLowerCase());
}

function openIn(app: string, path: string): boolean {
  try {
    return shell.openApp(app, `?${new URLSearchParams({ path })}`);
  } catch {
    return false;
  }
}

/** Opens an image in its application. Returns false when the launcher cannot be asked to. */
export function openImage(path: string): boolean {
  return openIn(IMAGE_VIEWER, path);
}

/** Opens a text in its application. Returns false when the launcher cannot be asked to. */
export function openText(path: string): boolean {
  return openIn(TEXT_EDITOR, path);
}

/** Asks the launcher for a desktop shortcut to a folder. */
export async function requestFolderShortcut(
  path: string,
  name: string,
): Promise<{ success: boolean; error?: string }> {
  try {
    await shell.requestFolderShortcut(path, name);
    return { success: true };
  } catch (error) {
    return { success: false, error: messageOf(error, String(error)) };
  }
}

export function sendPickedFiles(
  token: string,
  files: { name: string; path: string; download?: string }[],
  cancelled = false,
): void {
  shell.sendPickedFiles(token, files as PickerFile[], cancelled);
}
