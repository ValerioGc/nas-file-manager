import fs from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('BaseModal usage', () => {
  it('names the windows that have no title of their own', () => {
    const settingsModal = fs.readFileSync(
      'src/components/desktop/settings/SettingsModal.vue',
      'utf8',
    );
    const explorerView = fs.readFileSync(
      'src/components/desktop/explorer/ExplorerView.vue',
      'utf8',
    );

    expect(settingsModal).toContain(':aria-label="t.settings"');
    expect(explorerView).toContain(':aria-label="t.details"');
  });
});
