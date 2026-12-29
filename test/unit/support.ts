import type { Source } from '../../src/backup.ts';
import type { Sqlite3Static } from '../../src/sql.ts';
import { loadSqlite } from '../../src/sqlite.ts';
import { sample } from '../support/content.ts';
import { type Folder, type Item, makeBackup, type Options } from '../support/maker.ts';
import { rich } from '../support/rich.ts';

export const secret = 'correct horse battery';

let sqlite: Promise<Sqlite3Static> | undefined;

export function sqlite3(): Promise<Sqlite3Static> {
  sqlite ??= loadSqlite();
  return sqlite;
}

export function bytesOf(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

export function asSource(folder: Folder): Source {
  return new Map([...folder].map(([path, data]) => [path, new Blob([Uint8Array.from(data)])]));
}

export async function make(
  options: Partial<Options> & { photoDatabase?: boolean; extra?: Item[] } = {},
): Promise<Folder> {
  const db = await sqlite3();
  const { photoDatabase, extra, ...rest } = options;
  const items = [...(await sample(db, { photoDatabase: photoDatabase ?? true })), ...(extra ?? [])];
  return makeBackup(db, { password: secret, first: 1000, second: 1000, items, ...rest });
}

export async function makeRich(
  options: Partial<Options> & { extra?: Item[] } = {},
): Promise<Folder> {
  const db = await sqlite3();
  const { extra, ...rest } = options;
  const items = [...(await rich(db)), ...(extra ?? [])];
  return makeBackup(db, { password: secret, first: 1000, second: 1000, items, ...rest });
}
