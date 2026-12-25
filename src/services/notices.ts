import { notifyNasShell } from '@/services/nasShell';

/** Without the launcher the page shows it only with `show`. */
export function reportSuccess(message: string, show: (message: string) => void) {
  if (!notifyNasShell(message, '', 'success')) {
    show(message);
  }
}
