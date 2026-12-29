import { expect, test } from 'vitest';
import { first, openImage, rows } from '../../src/sql.ts';
import { mergeWal } from '../../src/wal.ts';
import { makeWal } from '../support/wal-write.ts';
import { sqlite3 } from './support.ts';

async function images(): Promise<{ older: Uint8Array; newer: Uint8Array }> {
  const db = new (await sqlite3()).oo1.DB(':memory:', 'c');
  db.exec("create table t (a integer, b text); insert into t values (1, 'one')");
  const older = (await sqlite3()).capi.sqlite3_js_db_export(db);
  for (let at = 2; at < 400; at += 1) {
    db.exec({ sql: 'insert into t values (?, ?)', bind: [at, 'row'.repeat(30)] });
  }
  const newer = (await sqlite3()).capi.sqlite3_js_db_export(db);
  db.close();
  return { older, newer };
}

test('rows that only the log holds are in the opened database', async () => {
  const { older, newer } = await images();
  const without = openImage(await sqlite3(), older, undefined);
  expect(first(without.db, 'select count(*) from t')).toBe(1);
  without.db.close();
  const log = makeWal(older, newer);
  const merged = openImage(await sqlite3(), older, log);
  expect(first(merged.db, 'select count(*) from t')).toBe(399);
  expect(merged.frames).toBeGreaterThan(0);
  expect(rows(merged.db, 'select a from t order by a desc limit 1')).toEqual([[399]]);
  merged.db.close();
});

test('a log that does not belong is refused rather than ignored', async () => {
  const { older, newer } = await images();
  const log = makeWal(older, newer);
  const broken = log.slice();
  broken[3] = 0;
  expect(() => mergeWal(older, broken)).toThrow(/log/);
  const sums = log.slice();
  sums[24] = (sums[24] ?? 0) ^ 1;
  expect(() => mergeWal(older, sums)).toThrow(/log/);
  const paged = log.slice();
  paged[11] = 0;
  paged[10] = 0x7f;
  expect(() => mergeWal(older, paged)).toThrow(/page size/);
});

test('frames after the last commit and frames with a bad checksum are not applied', async () => {
  const { older, newer } = await images();
  const log = makeWal(older, newer);
  const cut = log.slice(0, log.length - 100);
  expect(mergeWal(older, cut).frames).toBe(0);
  const spoiled = log.slice();
  spoiled[spoiled.length - 5] = (spoiled[spoiled.length - 5] ?? 0) ^ 255;
  expect(mergeWal(older, spoiled).frames).toBe(0);
  expect(mergeWal(older, log.slice(0, 32)).frames).toBe(0);
});

test('a log that asks for more than the memory allows is refused', async () => {
  const { older, newer } = await images();
  expect(() => mergeWal(older, makeWal(older, newer), 4096)).toThrow(/larger than 1 GB/);
});
