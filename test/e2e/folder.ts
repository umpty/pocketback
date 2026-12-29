import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import init from '@sqlite.org/sqlite-wasm';
import { sample } from '../support/content.ts';
import { type Folder, type Item, makeBackup, type Options } from '../support/maker.ts';
import { rich } from '../support/rich.ts';

const home = '/tmp/umpty-pocketback';

function makeRoot(): string {
  mkdirSync(home, { recursive: true });
  return mkdtempSync(join(home, 'fixture-'));
}

export const password = 'correct horse battery';

export type Made = { readonly root: string; readonly folders: Readonly<Record<string, string>> };

function write(folder: Folder, directory: string): void {
  for (const [path, bytes] of folder) {
    const target = join(directory, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes);
  }
}

const base = { password, first: 1000, second: 1000 };

/** Makes the test backups in a new directory. Everything in them is invented. */
export async function makeAll(only?: readonly string[]): Promise<Made> {
  const sqlite3 = await init();
  const root = makeRoot();
  const items = await sample(sqlite3, { photoDatabase: true });
  const flawed: Item[] = [
    ...items,
    {
      domain: 'AppDomain-com.example.app',
      path: 'Documents/damaged.bin',
      data: new TextEncoder().encode('x'.repeat(40)),
      flaw: 'damaged',
    },
    {
      domain: 'AppDomain-com.example.app',
      path: 'Documents/gone.bin',
      data: new TextEncoder().encode('gone'),
      flaw: 'missing',
    },
    {
      domain: 'AppDomain-com.example.app',
      path: 'Documents/closed.bin',
      data: new TextEncoder().encode('closed'),
      flaw: 'closed',
    },
    {
      domain: 'AppDomain-com.example.app',
      path: 'Documents/record.bin',
      data: new TextEncoder().encode('record'),
      flaw: 'record',
    },
  ];
  const variants: Record<string, Options> = {
    good: { ...base, items },
    rich: { ...base, items: await rich(sqlite3) },
    flawed: { ...base, items: flawed },
    old: { ...base, oldKeys: true, items, system: '9.3' },
    plain: { ...base, encrypted: false, items },
    future: { ...base, manifestVersion: '99.0', items },
    keybag: { ...base, keybagVersion: 9, items },
    heavy: { ...base, claimedFirst: 30_000_000, items },
    unfinished: { ...base, finished: false, items },
  };
  const folders: Record<string, string> = {};
  for (const [name, options] of Object.entries(variants)) {
    if (only === undefined || only.includes(name)) {
      folders[name] = join(root, name);
      write(await makeBackup(sqlite3, options), folders[name]);
    }
  }
  if (only === undefined || only.includes('cut')) {
    const folder = await makeBackup(sqlite3, { ...base, items });
    folder.delete('Manifest.db');
    folders['cut'] = join(root, 'cut');
    write(folder, folders['cut']);
  }
  return { root, folders };
}

export function remove(root: string): void {
  rmSync(root, { recursive: true, force: true });
}
