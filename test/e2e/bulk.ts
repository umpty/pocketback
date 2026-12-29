import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import init from '@sqlite.org/sqlite-wasm';
import { sample } from '../support/content.ts';
import { type Item, makeBackup } from '../support/maker.ts';

const [directory, count] = process.argv.slice(2);
if (directory === undefined || count === undefined) {
  throw new Error('usage: bulk.ts <directory> <number of files>');
}

const sqlite3 = await init();
const filler: Item[] = Array.from({ length: Number(count) }, (_, index) => ({
  domain: 'AppDomain-com.example.bulk',
  path: `Documents/file-${index}.txt`,
  data: new TextEncoder().encode(`file ${index}`),
}));
const folder = await makeBackup(sqlite3, {
  password: 'bulk',
  first: 1000,
  second: 1000,
  items: [...(await sample(sqlite3)), ...filler],
});
for (const [path, bytes] of folder) {
  const target = join(directory, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, bytes);
}
