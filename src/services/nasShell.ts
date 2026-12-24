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
const MUSIC_LIBRARY = 'nas-music-library';
const DOCS_READER = 'nas-docs-reader';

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

/** The formats the music application plays. */
const AUDIO_EXTENSIONS = new Set(['mp3', 'flac', 'm4a', 'ogg', 'wav']);

const extensionOf = (name: string) => (name.split('.').slice(1).at(-1) ?? '').toLowerCase();

export function isViewableImage(name: string): boolean {
  return IMAGE_EXTENSIONS.has(extensionOf(name));
}

export function isPlayableAudio(name: string): boolean {
  return AUDIO_EXTENSIONS.has(extensionOf(name));
}

export function isPdf(name: string): boolean {
  return extensionOf(name) === 'pdf';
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

/** Plays an audio file in its application. Returns false when the launcher cannot be asked to. */
export function openAudio(path: string): boolean {
  return openIn(MUSIC_LIBRARY, path);
}

/** Opens a PDF in its application. Returns false when the launcher cannot be asked to. */
export function openPdf(path: string): boolean {
  return openIn(DOCS_READER, path);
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
