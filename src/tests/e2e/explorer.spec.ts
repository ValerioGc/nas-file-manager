import { devices, expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

test('loads the fixture directory through the Axum API', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Documents', exact: true }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Media', exact: true }).first()).toBeVisible();

  const response = await page.request.get('/api/files?path=Documents');
  expect(response.ok()).toBe(true);
  expect(await response.json()).toEqual(
    expect.arrayContaining([expect.objectContaining({ name: 'report.txt' })]),
  );
});

test('requests the Explorer API through the launcher prefix inside its frame', async ({ page }) => {
  const apiPaths: string[] = [];
  await page.route('**/apps/nas-file-manager/**', async (route) => {
    const url = new URL(route.request().url());
    url.pathname = url.pathname.replace(/^\/apps\/nas-file-manager/, '');
    if (url.pathname.startsWith('/api/')) {
      apiPaths.push(new URL(route.request().url()).pathname);
    }
    await route.continue({ url: url.toString() });
  });

  await page.goto('/');
  await page.evaluate(() => {
    const frame = document.createElement('iframe');
    frame.id = 'launcher-explorer-test';
    frame.src = '/apps/nas-file-manager/';
    document.body.append(frame);
  });

  await expect(
    page.frameLocator('#launcher-explorer-test').getByRole('button', { name: 'Documents' }).first(),
  ).toBeVisible();
  await expect.poll(() => apiPaths).toContain('/apps/nas-file-manager/api/files');
  expect(apiPaths).toContain('/apps/nas-file-manager/api/volumes');
});

test('the packaged bundle keeps API requests under Explorer even when the page path is root', async ({
  page,
}) => {
  const dist = resolve('dist/axum');
  const html = readFileSync(resolve(dist, 'index.html'), 'utf8');
  const bundle = html.match(/src="\.\/assets\/([^"]+\.js)"/)?.[1];
  const stylesheet = html.match(/href="\.\/assets\/([^"]+\.css)"/)?.[1];
  if (!bundle || !stylesheet) {
    throw new Error('Packaged Explorer bundle or stylesheet is missing');
  }
  const apiPaths: string[] = [];
  const rootApiPaths: string[] = [];

  await page.route('**/bundle-page**', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<div id="app"></div><link rel="stylesheet" href="/apps/nas-file-manager/assets/${stylesheet}"><script type="module" src="/apps/nas-file-manager/assets/${bundle}"></script>`,
    }),
  );
  await page.route('**/api/**', (route) => {
    rootApiPaths.push(new URL(route.request().url()).pathname);
    return route.continue();
  });
  await page.route('**/apps/nas-file-manager/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.startsWith('/apps/nas-file-manager/api/')) {
      apiPaths.push(url.pathname);
      url.pathname = url.pathname.replace(/^\/apps\/nas-file-manager/, '');
      await route.continue({ url: url.toString() });
      return;
    }
    await route.fulfill({
      path: resolve(dist, url.pathname.replace('/apps/nas-file-manager/', '')),
    });
  });
  await page.route('**/api/documents/preferences', (route) =>
    route.request().method() === 'PUT'
      ? route.fulfill({ status: 204 })
      : route.fulfill({ json: { preferences: {}, themeMode: 'dark' } }),
  );

  await page.goto('/bundle-page?theme=dark');
  await expect(page.getByRole('button', { name: 'Documents', exact: true }).first()).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(
    await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue('--nas-background').trim(),
    ),
  ).toBe('#172027');
  expect(
    await page
      .locator('.navigation .nav_item')
      .first()
      .evaluate((button) => getComputedStyle(button).borderTopWidth),
  ).toBe('0px');
  expect(apiPaths).toContain('/apps/nas-file-manager/api/files');
  expect(apiPaths).toContain('/apps/nas-file-manager/api/volumes');
  expect(rootApiPaths).toEqual([]);

  await page.locator('.sidebar').getByRole('button', { name: 'Documents', exact: true }).click();
  const row = page.locator('.file_row').filter({ hasText: 'report.txt' });
  const treeItem = page.locator('.tree_item_button').first();
  await expect(row).toBeVisible();
  const normalRowHeight = (await row.boundingBox())!.height;
  const normalTreeHeight = (await treeItem.boundingBox())!.height;
  await row.click();
  const normalSelection = await row.evaluate(
    (element) => getComputedStyle(element).backgroundColor,
  );
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('tab', { name: 'File list' }).click();
  await page.getByTestId('settings_compact_list_switch').click();
  await page.getByTestId('settings_colored_navigation_switch').click();
  await page.locator('.settings_modal .modal_close').click();
  await expect(page.locator('.app_shell')).toHaveClass(/compact_list/);
  expect((await row.boundingBox())!.height).toBeLessThan(normalRowHeight - 10);
  expect((await treeItem.boundingBox())!.height).toBeLessThan(normalTreeHeight - 8);
  await expect
    .poll(() => row.evaluate((element) => getComputedStyle(element).backgroundColor))
    .not.toBe(normalSelection);
  expect(await row.evaluate((element) => getComputedStyle(element).boxShadow)).not.toBe('none');
  await page.screenshot({ path: '/tmp/nas-explorer-compact-accent.png', fullPage: true });
});

test('opens a desktop folder and returns through the breadcrumb', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('searchbox', { name: 'Search' })).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: 'Sort files' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'New folder', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'New file', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Documents', exact: true }).first().dblclick();
  await expect(page.locator('.file_row').filter({ hasText: 'report.txt' })).toBeVisible();
  await expect(page.getByRole('searchbox', { name: 'Search' })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Sort files' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'New folder', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'New file', exact: true })).toBeVisible();
  await page.locator('.breadcrumbs .breadcrumb').first().click();
  await expect(page.getByRole('button', { name: 'Media', exact: true }).first()).toBeVisible();
  await expect(page.getByRole('searchbox', { name: 'Search' })).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: 'Sort files' })).toHaveCount(0);
});

test.describe('on a phone', () => {
  const { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch } = devices['Pixel 5'];
  test.use({ viewport, userAgent, deviceScaleFactor, isMobile, hasTouch });

  test('opens a disk with a tap, acts on a file from its details and changes folder from the menu', async ({
    page,
  }) => {
    await page.goto('/');
    await page.locator('.computer_drive_card', { hasText: 'Documents' }).tap();
    const report = page.locator('.file_row', { hasText: 'report.txt' });
    await expect(report).toBeVisible();

    await report.locator('strong').tap();
    const details = page.locator('.file_details_modal');
    await expect(details.getByRole('button', { name: 'Rename' })).toBeVisible();
    await expect(details.getByRole('button', { name: 'Copy' })).toBeVisible();
    await page.keyboard.press('Escape');

    await page.getByRole('button', { name: 'Folders', exact: true }).tap();
    await page.locator('.sidebar').getByRole('button', { name: 'Media', exact: true }).tap();
    await expect(page.getByRole('heading', { level: 1, name: 'Media' })).toBeVisible();
    await expect(page.locator('.sidebar.open')).toHaveCount(0);
  });
});

test('opens a folder directly from the launcher location', async ({ page }) => {
  await page.goto('/?path=%2FDocuments');
  await expect(page.locator('.file_row').filter({ hasText: 'report.txt' })).toBeVisible();
});

test('provides a file selection from its NAS picker frame', async ({ page }) => {
  await page.route('**/apps/nas-file-manager/api/**', async (route) => {
    const response = await route.fetch({
      url: route.request().url().replace('/apps/nas-file-manager/', '/'),
    });
    await route.fulfill({ response });
  });
  await page.goto('/');
  await page.evaluate(() => {
    const replies: unknown[] = [];
    Object.assign(window, { pickerReplies: replies });
    window.addEventListener('message', (event) => replies.push(event.data));
    const frame = document.createElement('iframe');
    frame.id = 'file-picker-test';
    frame.src = '/apps/nas-file-manager/?nasPicker=test-token&extensions=.txt';
    Object.assign(frame.style, {
      width: '800px',
      height: '600px',
      position: 'fixed',
      inset: '0',
      zIndex: '1000',
    });
    document.body.append(frame);
  });
  const picker = page.frameLocator('#file-picker-test');
  await picker.getByRole('button', { name: 'Documents', exact: true }).click();
  await picker.getByRole('button', { name: 'report.txt', exact: true }).click();
  await page.screenshot({ path: '/tmp/explorer-picker.png' });
  await picker.getByRole('button', { name: 'Select', exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const replies = (window as typeof window & { pickerReplies: unknown[] }).pickerReplies;
        return replies.find(
          (reply) =>
            typeof reply === 'object' &&
            reply !== null &&
            'type' in reply &&
            reply.type === 'files-picked',
        );
      }),
    )
    .toEqual({
      nas: 1,
      type: 'files-picked',
      token: 'test-token',
      files: [
        {
          name: 'report.txt',
          path: '/Documents/report.txt',
          download: 'api/downloads?path=Documents%2Freport.txt',
        },
      ],
      cancelled: false,
    });
  const download = await page.request.get('/api/downloads?path=Documents%2Freport.txt');
  expect(download.ok()).toBe(true);
  expect(await download.text()).toBe('Release smoke test fixture.\n');
});

test('groups the volumes of the NAS by kind, on the home page and in the tree', async ({
  page,
}) => {
  const volumes = [
    { id: 'v-data', name: 'Data', kind: 'device' },
    { id: 'v-usb', name: 'Chiavetta', kind: 'external' },
    { id: 'v-share', name: 'Condivisa', kind: 'network' },
  ];
  await page.route('**/api/volumes', (route) => route.fulfill({ json: volumes }));
  await page.route('**/api/files?path=*', (route) => {
    const path = new URL(route.request().url()).searchParams.get('path') ?? '';
    if (path !== '' && path !== '/') {
      return route.continue();
    }
    return route.fulfill({
      json: volumes.map((volume) => ({
        name: volume.name,
        path: volume.id,
        kind: 'folder',
        size: null,
        modified: null,
      })),
    });
  });
  await page.goto('/');

  const groups = [
    ['drive_group_device', 'Disks', 'Data', 'Disk drive'],
    ['drive_group_external', 'External disks', 'Chiavetta', 'External disk'],
    ['drive_group_network', 'Network disks', 'Condivisa', 'Network disk'],
  ];
  for (const [id, title, name, label] of groups) {
    const group = page.getByTestId(id as string);
    await expect(group.getByRole('heading', { level: 2 })).toHaveText(title as string);
    await expect(group).toContainText(name as string);
    await expect(group).toContainText(label as string);
  }
  await expect(page.getByTestId('drive_group_device')).not.toContainText('Chiavetta');

  const tree = page.getByTestId('folder_tree');
  await expect(tree.getByRole('button', { name: 'USB', exact: true })).toBeVisible();
  await expect(tree.getByRole('button', { name: 'Network', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('NAS');
  await expect(tree.getByRole('button', { name: 'NAS', exact: true })).toBeVisible();

  await expect(page.getByRole('complementary', { name: 'Details' })).toHaveCount(0);
  const icons = await page
    .locator('.computer_drive_icon .app_icon')
    .evaluateAll((icons) => icons.map((icon) => getComputedStyle(icon).maskImage));
  expect(new Set(icons).size).toBe(3);
  await page
    .locator('.computer_drive_card')
    .first()
    .getByRole('button', { name: 'File actions' })
    .click();
  await expect(page.getByRole('menuitem')).toHaveText(['Open drive']);
  await expect(page.getByRole('searchbox', { name: 'Search' })).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: 'Sort files' })).toHaveCount(0);
});

test('restores what is chosen on a cloud disk to a folder of the NAS', async ({ page }) => {
  let asked: unknown;
  let opened: unknown;
  let polls = 0;
  const encrypted = ['Documents/photo.jpg.gpg'];
  const done = { running: false, stopped: false, total: 4, done: 4, restored: 1, failed: 0 };
  const entry = (id: string, name: string, folder: boolean) => ({
    id,
    name,
    folder,
    size: folder ? 0 : 2048,
    modified: Date.UTC(2026, 9, 10),
  });
  await page.route('**/api/cipher', (route) =>
    route.fulfill({ json: { installed: true, running: true, active: true } }),
  );
  await page.route('**/api/cipher/inspect', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/cipher/jobs', (route) => {
    opened = route.request().postDataJSON();
    const counts = { files_total: 1, files_done: 1, bytes_total: 4, bytes_done: 4, skipped: 0 };
    const written = ['Documents/photo.jpg'];
    return route.fulfill({
      json: { id: 1, action: 'open', state: 'done', ...counts, written, failures: [] },
    });
  });
  await page.route('**/api/cloud', (route) =>
    route.fulfill({ json: [{ id: 'c-1', name: 'Drive', connected: true }] }),
  );
  await page.route('**/api/cloud/c-1/files?*', (route) => {
    const inside = route.request().url().includes('folder=p');
    const files = inside
      ? [entry('a', 'photo.jpg.gpg', false)]
      : [entry('p', 'Photos', true), entry('k', 'nas-backup-key.asc', false)];
    return route.fulfill({ json: { files, next: null } });
  });
  await page.route('**/api/cloud/c-1/restore', (route) => {
    asked = route.request().postDataJSON();
    return route.fulfill({ status: 202 });
  });
  await page.route('**/api/cloud/restore', (route) => {
    polls += 1;
    const running = polls === 2;
    return route.fulfill({
      json: { ...done, running, done: running ? 1 : 4, failures: [], encrypted, error: null },
    });
  });
  await page.goto('/');
  await page.getByTestId('nav_cloud').click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Cloud disks');
  await expect(page.getByTestId('cloud_restore')).toBeDisabled();
  await page.getByRole('button', { name: 'Photos', exact: true }).click();
  await page.getByRole('checkbox', { name: 'photo.jpg.gpg' }).check();
  await page.getByTestId('cloud_restore').click();
  const dialog = page.getByRole('dialog', { name: 'Restore' });
  await expect(dialog.getByTestId('move_confirm')).toBeDisabled();
  await expect(dialog.getByTestId('cloud_decrypt')).toBeChecked();
  await dialog.getByRole('button', { name: 'Documents', exact: true }).click();
  await dialog.getByTestId('move_confirm').click();

  await expect(page.getByTestId('cloud_stop')).toBeVisible();
  await expect(page.locator('.transfer_progress')).toContainText('25%');
  await expect(page.locator('.toast')).toHaveText('Files restored (1).');
  expect(asked).toEqual({ folder: 'p', ids: ['a'], destination: 'Documents', decrypt: true });

  await page.getByTestId('cipher_password').fill('a password of the rule');
  await page.getByTestId('cipher_submit').click();
  await expect(page.locator('.toast')).toHaveText('Files decrypted (1)');
  expect(opened).toMatchObject({ action: 'open', paths: encrypted });
});

test('keeps a favorite on the backend, for every browser that opens the Explorer', async ({
  page,
  browser,
}) => {
  await page.goto('/?path=%2FDocuments');
  const row = page.locator('.file_row').filter({ hasText: 'report.txt' });
  await row.hover();
  const saved = page.waitForResponse(
    (response) =>
      response.request().method() === 'PUT' && response.url().endsWith('/api/documents/favorites'),
  );
  await row.getByTitle('Add to favorites').click();
  expect((await saved).ok()).toBe(true);
  const stored = await page.request.get('/api/documents/favorites');
  expect(await stored.json()).toEqual([expect.objectContaining({ name: 'report.txt' })]);

  const other = await browser.newPage();
  await other.goto('/');
  await other.locator('.navigation .nav_item').filter({ hasText: 'Favorites' }).click();
  const favorite = other.locator('.file_row').filter({ hasText: 'report.txt' });
  await expect(favorite).toBeVisible();
  await favorite.hover();
  const removed = other.waitForResponse(
    (response) =>
      response.request().method() === 'PUT' && response.url().endsWith('/api/documents/favorites'),
  );
  await favorite.getByTitle('Remove from favorites').click();
  expect((await removed).ok()).toBe(true);
  await other.close();
  expect(await (await page.request.get('/api/documents/favorites')).json()).toEqual([]);
});

test('disables view changes for empty search results and empty favorites', async ({ page }) => {
  await page.route('**/api/documents/favorites', (route) =>
    route.request().method() === 'PUT'
      ? route.fulfill({ status: 204 })
      : route.fulfill({ json: [] }),
  );
  await page.goto('/?path=%2FDocuments');
  const search = page.getByRole('searchbox', { name: 'Search' });
  const modes = page.locator('.view_switcher button');
  await expect(page.locator('.file_row').filter({ hasText: 'report.txt' })).toBeVisible();
  await expect(modes.first()).toBeEnabled();
  await expect(modes.last()).toBeEnabled();
  await search.fill('no-matching-file');
  await expect(page.locator('.file_row')).toHaveCount(0);
  await expect(modes.first()).toBeDisabled();
  await expect(modes.last()).toBeDisabled();
  await search.fill('');
  await expect(modes.first()).toBeEnabled();
  await expect(modes.last()).toBeEnabled();
  await modes.last().click();
  await expect(modes.last()).toHaveClass(/active/);
  await page.locator('.navigation .nav_item').filter({ hasText: 'Favorites' }).click();
  await expect(modes.first()).toBeDisabled();
  await expect(modes.last()).toBeDisabled();
  await page.getByRole('button', { name: 'Collapse sidebar', exact: true }).click();
  await page.getByRole('button', { name: 'Expand sidebar', exact: true }).click();
  await expect(
    page.locator('.navigation .nav_item').filter({ hasText: 'All files' }),
  ).toBeVisible();
  const toggle = page.getByRole('button', { name: 'Collapse sidebar', exact: true });
  await page
    .locator('.sidebar')
    .evaluate((element) => Promise.all(element.getAnimations().map((a) => a.finished)));
  expect(await toggle.evaluate((element) => getComputedStyle(element).position)).toBe('absolute');
  const aside = await page.locator('.sidebar').boundingBox();
  const navigation = await page.locator('.navigation').boundingBox();
  const control = await toggle.boundingBox();
  const space = navigation!.y - (control!.y + control!.height);
  expect(space).toBeGreaterThanOrEqual(6);
  expect(space).toBeLessThanOrEqual(12);
  const settings = await page.getByTestId('open_settings').boundingBox();
  expect(aside!.y + aside!.height - (settings!.y + settings!.height)).toBeLessThanOrEqual(12);
  await page.mouse.move(0, 0);
  const background = await toggle.evaluate((element) => getComputedStyle(element).backgroundColor);
  const color = await toggle.evaluate((element) => getComputedStyle(element).color);
  await toggle.hover();
  expect(await toggle.evaluate((element) => getComputedStyle(element).backgroundColor)).not.toBe(
    background,
  );
  expect(await toggle.evaluate((element) => getComputedStyle(element).color)).not.toBe(color);
  await page.screenshot({ path: '/tmp/explorer-floating-aside.png' });
});

test('goes back to the folder it left for the favorites, and shares nothing without Samba', async ({
  page,
}) => {
  await page.route('**/api/documents/favorites', (route) =>
    route.request().method() === 'PUT'
      ? route.fulfill({ status: 204 })
      : route.fulfill({ json: [] }),
  );
  await page.route('**/api/trash/disks', (route) =>
    route.fulfill({ json: [{ id: 'Documents', name: 'Documents', bytes: 1, items: 1 }] }),
  );
  await page.goto('/?path=%2FDocuments');
  const report = page.locator('.file_row').filter({ hasText: 'report.txt' });
  await expect(report).toBeVisible();
  const additions = page.locator('.file_actions button, #desktop-upload-input');
  await expect(additions).toHaveCount(4);

  await page.getByTestId('nav_favorites').click();
  await expect(page.getByTestId('file_browser_empty')).toContainText('No favorites');
  await expect(additions).toHaveCount(0);
  await page.getByTestId('nav_shared').click();
  await expect(page.getByTestId('file_browser_empty')).toContainText('No shared folder');
  await expect(additions).toHaveCount(0);
  await page.getByTestId('nav_trash').click();
  await expect(additions).toHaveCount(0);
  await page.getByTestId('nav_all-files').click();
  await expect(report).toBeVisible();
  await expect(additions).toHaveCount(4);

  await report.click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Cut' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Share on the network' })).toHaveCount(0);
});

test('cuts a file inside the NAS and pastes it in another folder', async ({ page }) => {
  const target = 'Documents/e2e-cut-target';
  await page.request.post('/api/directories', { data: { path: target } });
  await page.request.post('/api/files', { data: { path: 'Documents/e2e-cut.txt' } });
  try {
    await page.goto('/?path=%2FDocuments');
    await page.locator('.file_row').filter({ hasText: 'e2e-cut.txt' }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Cut' }).click();
    await page.locator('.file_row').filter({ hasText: 'e2e-cut-target' }).dblclick();
    await expect(page.getByTestId('file_browser_empty')).toContainText('Empty folder');

    await page.locator('.file_browser').click({ button: 'right', position: { x: 2, y: 2 } });
    await page.getByRole('menuitem', { name: 'Paste' }).click();
    await expect(page.locator('.file_row').filter({ hasText: 'e2e-cut.txt' })).toBeVisible();
    const left = await (await page.request.get('/api/files?path=Documents')).json();
    expect(left).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'e2e-cut.txt' })]),
    );
  } finally {
    await page.request.delete(`/api/files?path=${encodeURIComponent(target)}`);
    await page.request.delete('/api/files?path=Documents%2Fe2e-cut.txt');
  }
});

test('makes a small preview of a photo that the browser keeps, and shows its room', async ({
  page,
}) => {
  const pixel = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC',
    'base64',
  );
  await page.request.post('/api/uploads?path=Documents%2Fe2e-pixel.png', { data: pixel });
  try {
    const preview = await page.request.get(
      '/api/previews?path=Documents%2Fe2e-pixel.png&size=small&v=1-1',
    );
    expect(preview.ok()).toBe(true);
    expect(preview.headers()['content-type']).toBe('image/jpeg');
    expect(preview.headers()['cache-control']).toBe('private, max-age=31536000, immutable');

    await page.goto('/?path=%2FDocuments');
    await expect(
      page
        .locator('.file_row')
        .filter({ hasText: 'e2e-pixel' })
        .locator('img[src*="api/previews"]'),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByRole('tab', { name: 'Previews' }).click();
    await expect(page.getByTestId('settings_preview_cache_used')).toContainText('Saved previews');
    await expect(page.getByTestId('settings_preview_cache_limit')).toHaveValue(String(2 ** 31));
  } finally {
    await page.request.delete('/api/files?path=Documents%2Fe2e-pixel.png');
  }
});

test('a deleted file goes to the trash of its disk and comes back from there', async ({ page }) => {
  await page.request.post('/api/files', { data: { path: 'Documents/e2e-trashed.txt' } });
  try {
    await page.goto('/?path=%2FDocuments');
    await page
      .locator('.file_row')
      .filter({ hasText: 'e2e-trashed.txt' })
      .click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    await expect(page.getByRole('dialog')).toContainText('Move “e2e-trashed.txt” to the trash?');
    await page.getByRole('button', { name: 'Move to trash' }).click();
    await expect(page.locator('.file_row').filter({ hasText: 'e2e-trashed.txt' })).toHaveCount(0);

    await page.getByTestId('nav_trash').click();
    await expect(page.getByTestId('trash_view')).toContainText(
      'Files are kept in the trash for 30 days',
    );
    await expect(page.getByRole('navigation', { name: 'Current path' })).toHaveCount(0);
    await page.getByTestId('trash_entry_Documents').getByRole('button').first().click();
    await expect(page.getByTestId('trash_entry_Documents/e2e-trashed.txt')).toBeVisible();
    await page.screenshot({ path: '/tmp/nas-explorer-trash.png', fullPage: true });
    await page.getByTestId('trash_restore_Documents/e2e-trashed.txt').click();
    await expect(page.getByTestId('trash_entry_Documents/e2e-trashed.txt')).toHaveCount(0);

    await page.getByTestId('nav_all-files').click();
    await expect(page.getByRole('navigation', { name: 'Current path' })).toBeVisible();
    await page.goto('/?path=%2FDocuments');
    await expect(page.locator('.file_row').filter({ hasText: 'e2e-trashed.txt' })).toBeVisible();
  } finally {
    await page.request.delete('/api/files?path=Documents%2Fe2e-trashed.txt');
    await page.request.post('/api/trash/empty', { data: {} });
  }
});

test('hides from the menu, filters hidden files and unhides from details without changing content', async ({
  page,
}) => {
  let preferences: unknown = { preferences: { showHiddenFiles: false } };
  await page.route('**/api/documents/preferences', async (route) => {
    if (route.request().method() === 'PUT') {
      preferences = route.request().postDataJSON();
      return route.fulfill({ status: 204 });
    }
    return route.fulfill({ json: preferences });
  });
  const name = 'e2e-hidden-content.txt';
  const path = `Documents/${name}`;
  const hiddenPath = `Documents/.${name}`;
  const uploaded = await page.request.post(`/api/uploads?path=${encodeURIComponent(path)}`, {
    data: Buffer.from('content to preserve'),
  });
  expect(uploaded.ok()).toBe(true);
  try {
    await page.goto('/?path=%2FDocuments');
    const row = page.locator('.file_row').filter({ hasText: name });
    await row.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Hide', exact: true }).click();
    await expect(row).toHaveCount(0);
    const hidden = await page.request.get(`/api/downloads?path=${encodeURIComponent(hiddenPath)}`);
    expect(hidden.ok()).toBe(true);
    expect(await hidden.text()).toBe('content to preserve');
    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByRole('tab', { name: 'File list' }).click();
    await page.getByTestId('settings_show_hidden_files_switch').click();
    await page.locator('.settings_modal .modal_close').click();
    await expect(row).toBeVisible();
    await row.click();
    await page.getByRole('button', { name: 'Expand details panel', exact: true }).click();
    await page
      .locator('.details_panel')
      .getByRole('button', { name: 'Unhide', exact: true })
      .click();
    await expect(row.locator('strong')).toHaveText(name);
    const visible = await page.request.get(`/api/downloads?path=${encodeURIComponent(path)}`);
    expect(await visible.text()).toBe('content to preserve');
  } finally {
    for (const candidate of [path, hiddenPath]) {
      await page.request.delete(`/api/files?path=${encodeURIComponent(candidate)}`);
      await page.request.delete(`/api/trash?path=${encodeURIComponent(candidate)}`);
    }
  }
});

for (const width of [1280, 900]) {
  test(`opens an image in its application with a double click, ${width} pixels wide`, async ({
    page,
  }) => {
    const path = `Documents/e2e-image-${width}.png`;
    await page.setViewportSize({ width, height: 720 });
    await page.request.post(`/api/uploads?path=${encodeURIComponent(path)}`, {
      data: Buffer.from('image'),
    });
    try {
      await page.goto('/');
      await page.evaluate(() => {
        const opened: unknown[] = [];
        Object.assign(window, { opened });
        window.addEventListener('message', (event) => {
          if (event.data?.type === 'open') {
            opened.push(event.data);
          }
        });
        const frame = document.createElement('iframe');
        frame.id = 'launcher-image-test';
        frame.src = '/?path=%2FDocuments';
        frame.style.cssText = 'position:fixed;inset:0;z-index:9999;width:100%;height:100%;border:0';
        document.body.append(frame);
      });
      const frame = page.frameLocator('#launcher-image-test');
      const row = frame.locator('.file_row').filter({ hasText: `e2e-image-${width}` });
      await row.dblclick({ delay: 40 });
      await expect
        .poll(() => page.evaluate(() => (window as unknown as { opened: unknown[] }).opened))
        .toEqual([
          {
            nas: 1,
            type: 'open',
            app: 'nas-picture-manager',
            location: `?${new URLSearchParams({ path: `/${path}` })}`,
          },
        ]);
      if (width < 1100) {
        await row.click();
        await expect(frame.locator('.file_details_modal')).toBeVisible();
      }
    } finally {
      await page.request.delete(`/api/files?path=${encodeURIComponent(path)}`);
    }
  });
}

test('unlocks a protected archive and lists its files in place of the password', async ({
  page,
}) => {
  const path = 'Documents/e2e-locked.7z';
  const query = `path=${encodeURIComponent(path)}`;
  const data = readFileSync('backend/tests/fixtures/locked.7z');
  expect((await page.request.post(`/api/uploads?${query}`, { data })).ok()).toBe(true);
  try {
    await page.goto('/?path=%2FDocuments');
    await page.locator('.file_row').filter({ hasText: 'e2e-locked' }).dblclick();
    const dialog = page.locator('.archive_dialog');
    const password = dialog.locator('input[type="password"]');
    await expect(password).toBeFocused();
    await expect(dialog.getByRole('alert')).toHaveCount(0);
    await password.fill('wrong');
    await password.press('Enter');
    await expect(dialog.getByRole('alert')).toBeVisible();
    await password.fill('secret');
    await password.press('Enter');
    await expect(password).toHaveCount(0);
    await expect(dialog.locator('.archive_dialog_entry')).toHaveCount(2);
    await expect(dialog).toContainText('notes.txt');
  } finally {
    await page.request.delete(`/api/files?${query}`);
  }
});

test('keeps the column names above the rows while the list scrolls', async ({ page }) => {
  const files = Array.from({ length: 40 }, (_, index) => ({
    name: `photo-${index}.txt`,
    path: `/Documents/photo-${index}.txt`,
    kind: 'document',
    hidden: false,
    size: 10,
    modified: 1,
  }));
  await page.route('**/api/files?path=Documents', (route) => route.fulfill({ json: files }));
  await page.goto('/');
  await page.getByRole('button', { name: 'Documents', exact: true }).first().click();

  const header = page.locator('.list_header');
  const list = page.locator('.file_list');
  await expect(list.locator('.file_row')).toHaveCount(40);
  const before = await header.boundingBox();
  await list.hover();
  await page.mouse.wheel(0, 300);
  await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBeGreaterThan(200);

  const after = await header.boundingBox();
  const rows = await list.boundingBox();
  expect(after).toEqual(before);
  expect(rows!.y).toBeGreaterThanOrEqual(after!.y + after!.height);
  await list.locator('.file_row').last().scrollIntoViewIfNeeded();
  await expect(list.locator('.file_row').last()).toBeInViewport({ ratio: 1 });
});

test('opens an encrypted file in memory and encrypts another with the default password', async ({
  page,
}) => {
  const jobs: unknown[] = [];
  await page.route('**/api/cipher', (route) =>
    route.fulfill({ json: { installed: true, running: true, active: true } }),
  );
  await page.route('**/api/cipher/inspect', (route) => {
    const { paths } = route.request().postDataJSON() as { paths: string[] };
    return route.fulfill({
      json: paths.map((path) =>
        path === 'Documents/report.txt'
          ? { path, state: 'encrypted', lock: { kind: 'password' } }
          : { path, state: 'plain' },
      ),
    });
  });
  await page.route('**/api/cipher/preview', (route) => {
    const { password } = route.request().postDataJSON() as { password?: string };
    return password === 'the right password'
      ? route.fulfill({ contentType: 'application/octet-stream', body: 'Quarterly report' })
      : route.fulfill({ status: 400, json: { error: 'wrong_password' } });
  });
  await page.route('**/api/cipher/jobs', (route) => {
    jobs.push(route.request().postDataJSON());
    return route.fulfill({
      status: 202,
      json: {
        id: 1,
        action: 'seal',
        state: 'done',
        files_total: 1,
        files_done: 1,
        bytes_total: 4,
        bytes_done: 4,
        skipped: 0,
        written: ['Media/song.txt.gpg'],
        failures: [],
      },
    });
  });

  await page.goto('/?path=%2FDocuments');
  const report = page.locator('.file_row').filter({ hasText: 'report.txt' });
  await expect(report.getByTestId('encrypted_badge')).toBeVisible();
  await report.dblclick();
  await expect(page.getByTestId('cipher_dialog')).toContainText('The file has its own password.');
  await page.getByTestId('cipher_password').fill('a wrong password');
  await page.getByTestId('cipher_submit').click();
  await expect(page.getByTestId('cipher_dialog')).toContainText(
    'The password entered does not open these files.',
  );
  await page.getByTestId('cipher_password').fill('the right password');
  await page.getByTestId('cipher_submit').click();
  await expect(page.getByTestId('encrypted_preview_text')).toHaveText('Quarterly report');
  await page.keyboard.press('Escape');

  await report.click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Decrypt' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Encrypt' })).toHaveCount(0);
  await page.keyboard.press('Escape');

  await page.goto('/?path=%2FMedia');
  await page.locator('.file_row').filter({ hasText: 'song.txt' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Encrypt' }).click();
  await page.getByTestId('cipher_submit').click();
  await expect(page.getByText('Files encrypted (1)')).toBeVisible();
  expect(jobs).toEqual([{ action: 'seal', paths: ['Media/song.txt'], lock: { kind: 'default' } }]);
});

test('offers the encryption turned on while the app was open', async ({ page }) => {
  const engine = { installed: true, running: false, active: false };
  await page.route('**/api/cipher', (route) => route.fulfill({ json: engine }));
  await page.route('**/api/cipher/inspect', (route) => route.fulfill({ json: [] }));
  await page.goto('/?path=%2FMedia');
  const song = page.locator('.file_row').filter({ hasText: 'song.txt' });
  await song.click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Rename' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Encrypt' })).toHaveCount(0);

  Object.assign(engine, { running: true, active: true });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByRole('menuitem', { name: 'Encrypt' })).toBeVisible();
});

test('shows the folders of the open ones in the sidebar, and no empty menu', async ({ page }) => {
  const folders: Record<string, string[]> = {
    '': ['Archive', 'Movies'],
    Archive: ['2025', '2026'],
    'Archive/2026': ['Summer'],
  };
  await page.route('**/api/files?path=*', (route) => {
    const path = new URL(route.request().url()).searchParams.get('path') ?? '';
    const entries = (folders[path] ?? []).map((name) => ({
      name,
      path: path ? `${path}/${name}` : name,
      kind: 'folder',
      size: null,
      modified: null,
    }));
    return route.fulfill({ json: entries });
  });
  await page.goto('/');
  const tree = page.getByTestId('folder_tree');
  await page.locator('.computer_drive_card', { hasText: 'Archive' }).click();
  await expect(tree.getByRole('button', { name: '2025', exact: true })).toBeVisible();
  await page.locator('.file_row', { hasText: '2026' }).dblclick();
  await expect(tree.getByRole('button', { name: 'Summer', exact: true })).toBeVisible();
  await expect(tree.getByRole('button', { name: '2025', exact: true })).toBeVisible();
  await expect(tree.getByRole('button', { name: '2026', exact: true })).toHaveAttribute(
    'aria-current',
    'true',
  );

  const browser = page.locator('.file_browser');
  const bounds = (await browser.boundingBox())!;
  await browser.click({ button: 'right', position: { x: 200, y: bounds.height - 10 } });
  await expect(page.getByRole('menu')).toHaveCount(0);
});
