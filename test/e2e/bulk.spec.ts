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

/** The memory of this test process and everything it started, which holds the browser, and its largest members. */
function resident(started: number): { total: number; top: string[] } {
  const list = execFileSync('ps', ['-axo', 'pid=,ppid=,rss=,args='], { encoding: 'utf8' })
    .trim()
    .split('\n')
    .map((line) => {
      const [pid = '0', parent = '0', rss = '0', ...args] = line.trim().split(/\s+/);
      return {
        pid: Number(pid),
        parent: Number(parent),
        bytes: Number(rss) * 1024,
        name: args
          .join(' ')
          .replace(/\/[^ ]*\//g, '')
          .slice(0, 70),
      };
    });
  const mine = new Set([process.pid]);
  const lately = list.filter(
    (entry) => entry.pid > started && /com\.apple\.WebKit/.test(entry.name),
  );
  for (const entry of lately) {
    mine.add(entry.pid);
  }
  for (let again = 0; again < 8; again += 1) {
    for (const entry of list) {
      if (mine.has(entry.parent)) {
        mine.add(entry.pid);
      }
    }
  }
  const own = list.filter((entry) => entry.pid !== process.pid && mine.has(entry.pid));
  const top = own
    .sort((one, two) => two.bytes - one.bytes)
    .slice(0, 4)
    .map((entry) => `${Math.round(entry.bytes / 1e6)} MB ${entry.name}`);
  return { total: own.reduce((sum, entry) => sum + entry.bytes, 0), top };
}

test(`a backup of ${count} files and ${messages} messages opens and answers`, async ({
  page,
  browserName,
}) => {
  test.setTimeout(900_000);
  const root = mkdtempSync(join('/tmp/umpty-pocketback-bulk', 'bulk-'));
  const firstPid = Math.max(
    ...execFileSync('ps', ['-axo', 'pid='], { encoding: 'utf8' }).trim().split(/\s+/).map(Number),
  );
  let peak = 0;
  let stage = 'start';
  const byStage: Record<string, number> = {};
  let largest: string[] = [];
  const sampler = setInterval(() => {
    const now = resident(firstPid);
    byStage[stage] = Math.max(byStage[stage] ?? 0, Math.round(now.total / 1e6));
    if (now.total > peak) {
      peak = now.total;
      largest = now.top;
    }
  }, 500);
  try {
    mkdirSync(join(root, 'backup'));
    await makeBulk(join(root, 'backup'), count, messages);
    await page.goto('./');
    const started = Date.now();
    await page.locator('#folder').setInputFiles(join(root, 'backup'));
    await expect(page.locator('#facts')).toContainText('Encrypted', { timeout: 600_000 });
    stage = 'device shown';
    const picked = Date.now();
    await page.getByLabel('Password').fill(bulkPassword);
    await page.getByRole('button', { name: 'Open' }).click();
    await expect(page.getByRole('tab', { name: /^All files/ })).toBeVisible({ timeout: 600_000 });
    const opened = Date.now() - picked;
    stage = 'opened';
    if (messages > 0) {
      stage = 'messages';
      await page.getByRole('tab', { name: /^Messages/ }).click();
      await expect(page.locator('[data-part="thread"] p').first()).toBeVisible({
        timeout: 300_000,
      });
    }
    stage = 'files';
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
        byStage,
        largest,
      }),
    );
  } finally {
    clearInterval(sampler);
    rmSync(root, { recursive: true, force: true });
  }
});
