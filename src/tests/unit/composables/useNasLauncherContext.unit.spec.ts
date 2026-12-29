import { expect, it, vi } from 'vitest';
import { h } from 'vue';
import {
  useNasLauncherContext,
  nasContextActive,
  nasName,
} from '@/composables/useNasLauncherContext';
import { locale, setLocale } from '@/i18n';
import { withSetup } from '../../helpers/withSetup';

it('applies URL and launcher context and unregisters the listener', async () => {
  window.history.replaceState({}, '', '/?lang=it&theme=dark');
  vi.stubGlobal('CSS', { supports: vi.fn((_: string, value: string) => value === 'red') });
  const originalParent = Object.getOwnPropertyDescriptor(window, 'parent');
  const parent = { postMessage: vi.fn() };
  Object.defineProperty(window, 'parent', { configurable: true, value: parent });
  const arrive = (context: Record<string, unknown>) => {
    const event = new MessageEvent('message', {
      origin: window.location.origin,
      data: { nas: 1, type: 'context', context: { app: 'nas-file-manager', ...context } },
    });
    Object.defineProperty(event, 'source', { value: parent });
    window.dispatchEvent(event);
  };
  const { wrapper } = withSetup(useNasLauncherContext, (context) =>
    h('p', context.t.value.appName),
  );
  expect(locale.value).toBe('it');
  expect(document.documentElement.dataset.theme).toBe('dark');
  expect(parent.postMessage).toHaveBeenCalledWith(
    { nas: 1, type: 'ready' },
    window.location.origin,
  );
  arrive({ nasName: ' My NAS ', theme: 'light', accent: 'red', locale: 'en' });
  expect(nasName.value).toBe('My NAS');
  expect(nasContextActive.value).toBe(true);
  expect(document.documentElement.style.getPropertyValue('--accent')).toBe('red');
  expect(locale.value).toBe('en');
  setLocale('it');
  expect(locale.value).toBe('en');
  arrive({ nasName: ' ', theme: 'dark', accent: 'invalid', locale: 'fr' });
  expect(nasName.value).toBe('nas');
  arrive({ nasName: 'Home', theme: 'dark', accent: 'invalid', locale: 'fr' });
  arrive({ theme: 'dark', accent: 'invalid', locale: 'fr' });
  expect(nasName.value).toBe('nas');
  expect(document.documentElement.style.getPropertyValue('--accent')).toBe('');
  wrapper.unmount();
  expect(nasContextActive.value).toBe(false);
  arrive({ nasName: 'Other', theme: 'dark', accent: 'red', locale: 'en' });
  expect(nasName.value).toBe('nas');
  if (originalParent) {
    Object.defineProperty(window, 'parent', originalParent);
  }
  window.history.replaceState({}, '', '/');
  withSetup(useNasLauncherContext);
  expect(document.documentElement.dataset.theme).toBe('light');
  vi.unstubAllGlobals();
});
