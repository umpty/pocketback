import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { bulkPassword, makeBulk } from './bulk.ts';
import { expect, test } from './site.ts';

const count = Number(process.env['POCKETBACK_BULK'] ?? 0);
const messages = Number(process.env['POCKETBACK_MESSAGES'] ?? 0);

test.skip(
  count === 0,
  'a large backup is measured on request, with POCKETBACK_BULK=<number of files>',
);

/** The memory of this test process and everything it started, which holds the browser. */
function resident(): number {
  const list = execFileSync('ps', ['-axo', 'pid=,ppid=,rss='], { encoding: 'utf8' })
    .trim()
    .split('\n')
    .map((line) => line.trim().split(/\s+/).map(Number));
  const mine = new Set([process.pid]);
  for (let again = 0; again < 8; again += 1) {
    for (const [pid = 0, parent = 0] of list) {
      if (mine.has(parent)) {
        mine.add(pid);
      }
    }
  }
  return (
    list
      .filter(([pid = 0]) => pid !== process.pid && mine.has(pid))
      .reduce((sum, [, , rss = 0]) => sum + rss, 0) * 1024
  );
}

test(`a backup of ${count} files and ${messages} messages opens and answers`, async ({
  page,
  browserName,
}) => {
  test.setTimeout(900_000);
  const root = mkdtempSync(join('/tmp/umpty-pocketback-bulk', 'bulk-'));
  let peak = 0;
  const sampler = setInterval(() => {
    peak = Math.max(peak, resident());
  }, 500);
  try {
    mkdirSync(join(root, 'backup'));
    await makeBulk(join(root, 'backup'), count, messages);
    await page.goto('./');
    const started = Date.now();
    await page.locator('#folder').setInputFiles(join(root, 'backup'));
    await expect(page.locator('#facts')).toContainText('Encrypted', { timeout: 600_000 });
    const picked = Date.now();
    await page.getByLabel('Password').fill(bulkPassword);
    await page.getByRole('button', { name: 'Open' }).click();
    await expect(page.getByRole('tab', { name: /^All files/ })).toBeVisible({ timeout: 600_000 });
    const opened = Date.now() - picked;
    if (messages > 0) {
      await page.getByRole('tab', { name: /^Messages/ }).click();
      await expect(page.locator('[data-part="thread"] p').first()).toBeVisible({
        timeout: 300_000,
      });
    }
    await page.getByRole('tab', { name: /^All files/ }).click();
    await page.getByLabel('Filter files').fill('file-77');
    await expect(page.locator('#panel output')).toContainText('file');
    await page.waitForTimeout(3000);
    console.log(
      JSON.stringify({
        browser: browserName,
        files: count,
        messages,
        pickedMs: picked - started,
        openedMs: opened,
        peakMB: Math.round(peak / 1e6),
      }),
    );
  } finally {
    clearInterval(sampler);
    rmSync(root, { recursive: true, force: true });
  }
});
