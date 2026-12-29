import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './site.ts';

const count = Number(process.env['POCKETBACK_BULK'] ?? 0);

test.skip(
  count === 0,
  'a large backup is measured on request, with POCKETBACK_BULK=<number of files>',
);

test(`a backup of ${count} files opens and answers`, async ({ page }) => {
  test.setTimeout(600_000);
  const root = mkdtempSync(join('/tmp/umpty-pocketback', 'bulk-'));
  try {
    mkdirSync(join(root, 'backup'));
    execFileSync('node', ['test/e2e/bulk.ts', join(root, 'backup'), String(count)], {
      stdio: 'inherit',
    });
    await page.goto('./');
    await page.locator('#folder').setInputFiles(join(root, 'backup'));
    const picked = Date.now();
    await page.getByLabel('Password').fill('bulk');
    await page.getByRole('button', { name: 'Open' }).click();
    await expect(page.getByRole('tab', { name: /^All files/ })).toBeVisible({ timeout: 300_000 });
    const opened = Date.now() - picked;
    await page.getByRole('tab', { name: /^All files/ }).click();
    await page.getByLabel('Filter files').fill('file-77');
    await expect(page.locator('#panel output')).toContainText('files');
    const heap = await page.evaluate(() => Reflect.get(performance, 'memory')?.usedJSHeapSize ?? 0);
    console.log(JSON.stringify({ files: count, openedMs: opened, heapBytes: heap }));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
