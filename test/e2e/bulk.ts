import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import init from '@sqlite.org/sqlite-wasm';
import { sample } from '../support/content.ts';
import { type Item, makeBackup } from '../support/maker.ts';

export const bulkPassword = 'bulk';

/** Writes a backup of the given number of small files, and the usual contents, into a directory. */
export async function makeBulk(directory: string, count: number): Promise<void> {
  const sqlite3 = await init();
  const filler: Item[] = Array.from({ length: count }, (_, index) => ({
    domain: 'AppDomain-com.example.bulk',
    path: `Documents/file-${index}.txt`,
    data: new TextEncoder().encode(`file ${index}`),
  }));
  const items = [...(await sample(sqlite3)), ...filler];
  const folder = await makeBackup(sqlite3, {
    password: bulkPassword,
    first: 1000,
    second: 1000,
    items,
  });
  for (const [path, bytes] of folder) {
    const target = join(directory, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes);
  }
}
