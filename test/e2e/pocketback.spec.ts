import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { makeAll, password, remove } from './folder.ts';
import { test as base, expect } from './site.ts';

type Made = Awaited<ReturnType<typeof makeAll>>;

const test = base.extend<object, { made: Made }>({
  made: [
    async ({ browserName: _ }, use) => {
      const made = await makeAll();
      await use(made);
      remove(made.root);
    },
    { scope: 'worker' },
  ],
});

function digest(directory: string): string {
  const hash = createHash('sha256');
  for (const name of readdirSync(directory, { recursive: true }).map(String).sort()) {
    const path = join(directory, name);
    hash.update(name);
    hash.update(statSync(path).isFile() ? readFileSync(path) : '');
    hash.update(String(statSync(path).mtimeMs));
  }
  return hash.digest('hex');
}

function chat(page: Page, title: string) {
  return page
    .locator('[data-part="chats"] button')
    .filter({ has: page.getByText(title, { exact: true }) });
}

async function choose(page: Page, folder: string | undefined): Promise<void> {
  if (page.url() === 'about:blank') {
    await page.goto('./');
  }
  await page.locator('#folder').setInputFiles(folder ?? []);
}

async function unlock(page: Page, folder: string, secret = password): Promise<void> {
  await choose(page, folder);
  await page.getByLabel('Password').fill(secret);
  await page.getByRole('button', { name: 'Open' }).click();
}

async function opened(page: Page, folder: string): Promise<void> {
  await unlock(page, folder);
  await expect(page.getByRole('tab', { name: /^Photos/ })).toBeVisible();
}

test('shows the device before the password and opens with it', async ({ page, made }) => {
  await choose(page, made.folders['good']);
  await expect(page.getByRole('heading', { name: 'iPhone of A.' })).toBeVisible();
  await expect(page.locator('#facts')).toContainText('iOS 26.1');
  await expect(page.locator('#facts')).toContainText('Encrypted');
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Open' }).click();
  await expect(page.getByRole('tab', { name: 'Photos 4' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Messages 2' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Contacts 3' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Notes 2' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Voice 2' })).toBeVisible();
  await expect(page.getByLabel('Password')).toBeHidden();
  await expect(page.locator('#start')).toBeHidden();
  await expect(page.locator('#unlock')).toBeHidden();
});

test('a wrong password says so and shows no empty lists', async ({ page, made }) => {
  await unlock(page, made.folders['good'] ?? '', 'not it');
  await expect(page.getByRole('alert')).toContainText('does not open');
  await expect(page.getByRole('tab')).toHaveCount(0);
  await expect(page.getByLabel('Password')).toHaveValue('');
});

for (const [name, text] of [
  ['plain', 'not encrypted'],
  ['future', 'does not know'],
  ['keybag', 'does not know'],
  ['heavy', 'more than the 20,000,000 allowed'],
  ['cut', 'incomplete'],
] as const) {
  test(`a backup that is ${name} is refused with a message`, async ({ page, made }) => {
    await choose(page, made.folders[name]);
    await expect(page.getByRole('alert')).toContainText(text);
    await expect(page.getByRole('tab')).toHaveCount(0);
  });
}

test('the page makes no request after it has loaded, and the folder stays as it was', async ({
  page,
  made,
}) => {
  const before = digest(made.folders['good'] ?? '');
  await page.goto('./');
  await page.waitForLoadState('networkidle');
  const seen: string[] = [];
  page.context().on('request', (request) => {
    if (!/^(blob|data):/.test(request.url())) {
      seen.push(request.url());
    }
  });
  await opened(page, made.folders['good'] ?? '');
  for (const name of [
    /^Messages/,
    /^Contacts/,
    /^Notes/,
    /^Voice/,
    /^All files/,
    /^Report/,
    /^Photos/,
  ]) {
    await page.getByRole('tab', { name }).click();
    await expect(page.locator('#panel [data-state="loading"]')).toHaveCount(0);
  }
  await page.getByRole('tab', { name: /^Photos/ }).click();
  await page.locator('#panel figure button').first().click();
  await expect(page.locator('#shown img')).toBeVisible();
  await page.getByRole('button', { name: 'Close preview' }).click();
  expect(seen).toEqual([]);
  expect(digest(made.folders['good'] ?? '')).toBe(before);
});

test('the policy stops a connection from the page and from a worker it starts', async ({
  page,
  origin,
}) => {
  const listener = createServer((_, response) => response.end('x'));
  await new Promise<void>((done) => listener.listen(0, '127.0.0.1', done));
  const address = listener.address();
  const hits: string[] = [];
  listener.on('request', (request) => hits.push(request.url ?? ''));
  const other = await page.context().newPage();
  await other.goto(`${origin}/pocketback/`);
  const port = address !== null && typeof address !== 'string' ? address.port : 0;
  const probe = await other.evaluate(async (target) => {
    const attempt = async (run: () => Promise<unknown>): Promise<string> =>
      run().then(
        () => 'allowed',
        () => 'blocked',
      );
    const inPage = await attempt(() => fetch(target, { mode: 'no-cors' }));
    const code = `fetch(${JSON.stringify(target)}, { mode: 'no-cors' }).then(() => postMessage('allowed'), () => postMessage('blocked'))`;
    const worker = new Worker(URL.createObjectURL(new Blob([code])));
    const inWorker = await new Promise<string>((done) => {
      worker.onmessage = (event) => done(String(event.data));
      worker.onerror = () => done('blocked');
    });
    return { inPage, inWorker };
  }, `http://127.0.0.1:${port}/probe`);
  await other.close();
  listener.close();
  expect(probe).toEqual({ inPage: 'blocked', inWorker: 'blocked' });
  expect(hits).toEqual([]);
});

test('messages are shown as text and nothing in the backup runs', async ({ page, made }) => {
  await opened(page, made.folders['good'] ?? '');
  await page.getByRole('tab', { name: /^Messages/ }).click();
  await page.getByRole('button', { name: /Friend/ }).click();
  await expect(page.locator('[data-part="thread"]')).toContainText(
    '<script>window.pwned=2</script>',
  );
  await expect(page.locator('[data-part="thread"]')).toContainText('Old style date');
  await expect(page.locator('[data-part="thread"] img, [data-part="thread"] script')).toHaveCount(
    0,
  );
  await expect(page.locator('[data-part="thread"]')).toContainText(
    'Text in a form this page does not read',
  );
  await page.getByRole('tab', { name: /^All files/ }).click();
  await page
    .getByRole('row', { name: /vector\.svg/ })
    .getByRole('button', { name: 'Open' })
    .click();
  await expect(page.locator('#shown pre')).toContainText('onload');
  await expect(page.locator('#shown svg, #shown img')).toHaveCount(0);
  await page.getByRole('button', { name: 'Close preview' }).click();
  await page.getByRole('tab', { name: /^Notes/ }).click();
  await page.getByRole('button', { name: /Second note/ }).click();
  await expect(page.locator('[data-part="note"]')).toContainText('<img src=x');
  expect(await page.evaluate(() => Reflect.get(window, 'pwned'))).toBeUndefined();
});

test('contacts, notes and photo months show what is in the backup', async ({ page, made }) => {
  await opened(page, made.folders['good'] ?? '');
  await page.getByRole('tab', { name: /^Contacts/ }).click();
  await expect(page.getByRole('row', { name: /Ada Example/ })).toContainText('+31 6 00000001');
  await expect(page.getByRole('row', { name: /Ada Example/ })).toContainText('ada@example.invalid');
  await page.getByRole('tab', { name: /^Notes/ }).click();
  await page.getByRole('button', { name: /Shopping list/ }).click();
  await expect(page.locator('[data-part="note"]')).toContainText('bread');
  await page.getByRole('tab', { name: /^Photos/ }).click();
  await expect(page.getByRole('combobox', { name: 'Month' })).toContainText('January 2026');
  await expect(page.getByRole('combobox', { name: 'Month' })).toContainText('March 2026');
});

test('every damaged, missing and closed file is named and counted', async ({ page, made }) => {
  await opened(page, made.folders['flawed'] ?? '');
  await page.getByRole('tab', { name: /^Report/ }).click();
  await expect(page.locator('#panel')).toContainText(
    'Listed in the backup but not in the folder: 1',
  );
  await expect(page.locator('#panel')).toContainText('Documents/gone.bin');
  await expect(page.locator('#panel')).toContainText(
    'Protected with a class of key that the password does not open: 1',
  );
  await expect(page.locator('#panel')).toContainText('Documents/closed.bin');
  await expect(page.locator('#panel')).toContainText('Entry in the file list is damaged: 1');
  await expect(page.locator('#panel')).toContainText('Documents/record.bin');
  await expect(async () => {
    await page.getByRole('tab', { name: /^Photos/ }).click();
    await page.getByRole('tab', { name: /^Report/ }).click();
    await expect(page.locator('#panel')).toContainText('File does not decrypt: 1');
  }).toPass();
  await expect(page.locator('#panel')).toContainText('Documents/damaged.bin');
  await page.getByRole('tab', { name: /^All files/ }).click();
  await page.getByLabel('Filter files').fill('damaged.bin');
  await expect(page.getByRole('row', { name: /damaged\.bin/ })).toContainText('Cannot be read');
});

test('a file is saved with the content it has in the backup', async ({ page, made }) => {
  await page.addInitScript(() => Reflect.deleteProperty(window, 'showSaveFilePicker'));
  await opened(page, made.folders['good'] ?? '');
  await page.getByRole('tab', { name: /^All files/ }).click();
  await page.getByLabel('Filter files').fill('readme');
  const download = page.waitForEvent('download');
  await page
    .getByRole('row', { name: /readme\.txt/ })
    .getByRole('button', { name: 'Save' })
    .click();
  const saved = await download;
  expect(saved.suggestedFilename()).toBe('readme.txt');
  expect(readFileSync(await saved.path(), 'utf8')).toBe('Plain file.\nSecond line.');
});

test('a selection is saved as an archive that holds every file', async ({ page, made }) => {
  await page.addInitScript(() => Reflect.deleteProperty(window, 'showSaveFilePicker'));
  await opened(page, made.folders['good'] ?? '');
  await page.getByRole('tab', { name: /^All files/ }).click();
  await page.getByLabel('Filter files').fill('Documents/');
  await expect(page.getByRole('row', { name: /readme\.txt/ })).toBeVisible();
  await page
    .getByRole('row', { name: /readme\.txt/ })
    .getByRole('checkbox')
    .check();
  await page
    .getByRole('row', { name: /vector\.svg/ })
    .getByRole('checkbox')
    .check();
  await expect(page.locator('#chosen')).toHaveText('2 selected');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save as archive' }).click();
  const saved = await download;
  const entries = listZip(readFileSync(await saved.path()));
  expect(entries.map((entry) => entry.name).sort()).toEqual([
    'AppDomain-com.example.app/Documents/readme.txt',
    'AppDomain-com.example.app/Documents/vector.svg',
  ]);
  expect(entries.every((entry) => entry.ok)).toBe(true);
  expect(entries.find((entry) => entry.name.endsWith('readme.txt'))?.text).toBe(
    'Plain file.\nSecond line.',
  );
});

test('messages: sent and received are told apart, a group names its senders, a quick switch shows the chosen conversation', async ({
  page,
  made,
}) => {
  await opened(page, made.folders['rich'] ?? '');
  await page.getByRole('tab', { name: /^Messages/ }).click();
  await chat(page, 'Ada Example (+31600000001)').click();
  const mine = page.locator('[data-part="thread"] p[data-mine="yes"]');
  await expect(mine.filter({ hasText: 'Reply from me' })).toHaveCount(1);
  await expect(
    page.locator('[data-part="thread"] p[data-mine="no"]').filter({ hasText: 'Hello from her' }),
  ).toHaveCount(1);
  await expect(page.locator('[data-part="thread"]')).toContainText('Typed text');
  await chat(page, 'Ada Example (+31600000001), +31600000002, Grandma (+31600000004)').click();
  const grandma = page.locator('[data-part="thread"] p').filter({ hasText: 'Group from Grandma' });
  await expect(grandma.locator('b')).toHaveText('Grandma (+31600000004)');
  await chat(page, 'Ada Example (+31600000001)').click();
  await chat(page, 'Eva').click();
  await expect(page.locator('[data-part="thread"]')).toContainText('Eva says hi');
  await expect(page.locator('[data-part="thread"]')).not.toContainText('Hello from her');
});

test('closing the backup removes it from the page', async ({ page, made }) => {
  await opened(page, made.folders['good'] ?? '');
  await page.getByRole('button', { name: 'Close backup' }).click();
  await expect(page.getByRole('tab')).toHaveCount(0);
  await expect(page.getByText('Choose backup folder')).toBeVisible();
  await expect(page.locator('#panel')).toBeEmpty();
});

function listZip(data: Buffer): { name: string; ok: boolean; text: string }[] {
  const end = data.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = data.readUInt16LE(end + 10);
  let at = data.readUInt32LE(end + 16);
  const found: { name: string; ok: boolean; text: string }[] = [];
  for (let index = 0; index < count; index += 1) {
    const crc = data.readUInt32LE(at + 16);
    const size = data.readUInt32LE(at + 24);
    const nameLength = data.readUInt16LE(at + 28);
    const extraLength = data.readUInt16LE(at + 30);
    const commentLength = data.readUInt16LE(at + 32);
    const offset = data.readUInt32LE(at + 42);
    const name = data.toString('utf8', at + 46, at + 46 + nameLength);
    const start = offset + 30 + data.readUInt16LE(offset + 26) + data.readUInt16LE(offset + 28);
    const body = data.subarray(start, start + size);
    found.push({
      name,
      ok: body.length === size && crcOf(body) === crc,
      text: body.toString('utf8'),
    });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return found;
}

function crcOf(body: Buffer): number {
  let value = 0xffffffff;
  for (const byte of body) {
    value ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value >>> 1) ^ (0xedb88320 & -(value & 1));
    }
  }
  return (value ^ 0xffffffff) >>> 0;
}

test('the password field is not one the browser offers to keep, and shows no characters', async ({
  page,
}) => {
  await page.goto('./');
  const field = page.locator('#password');
  await expect(field).toHaveAttribute('type', 'text');
  await expect(field).toHaveAttribute('autocomplete', 'off');
  await expect(field).toHaveAttribute('spellcheck', 'false');
  await expect(field).toHaveCSS('-webkit-text-security', 'disc');
});

test('the photo count settles by itself once every file has been checked', async ({
  page,
  made,
}) => {
  await opened(page, made.folders['rich'] ?? '');
  await expect(page.locator('#panel')).toContainText('1 in the backup but not readable', {
    timeout: 20_000,
  });
});
