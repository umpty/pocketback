import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import init from '@sqlite.org/sqlite-wasm';
import { sample } from '../support/content.ts';
import { makeBackup } from '../support/maker.ts';
import { expect, test } from './site.ts';

const rounds = Number(process.env['POCKETBACK_ROUNDS'] ?? 0);

test.skip(
  rounds === 0,
  'the time to make the key is measured on request, with POCKETBACK_ROUNDS=<first rounds>',
);

test(`a backup with ${rounds} first rounds opens`, async ({ page, browserName }) => {
  test.setTimeout(300_000);
  const root = mkdtempSync(join('/tmp/umpty-pocketback', 'rounds-'));
  try {
    const sqlite3 = await init();
    const folder = await makeBackup(sqlite3, {
      password: 'rounds',
      first: rounds,
      second: 10_000,
      items: await sample(sqlite3),
    });
    for (const [path, bytes] of folder) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), bytes);
    }
    await page.goto('./');
    await page.locator('#folder').setInputFiles(root);
    await page.getByLabel('Password').fill('rounds');
    const started = Date.now();
    await page.getByRole('button', { name: 'Open' }).click();
    await expect(page.getByRole('tab', { name: /^Photos/ })).toBeVisible({ timeout: 280_000 });
    console.log(JSON.stringify({ browser: browserName, rounds, openedMs: Date.now() - started }));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
