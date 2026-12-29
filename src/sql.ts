import type { Database, Sqlite3Static, SqlValue } from '@sqlite.org/sqlite-wasm';
import { largestDatabase } from './bytes.ts';
import { BackupError } from './problem.ts';
import { mergeWal } from './wal.ts';

export type { Database, Sqlite3Static, SqlValue };
export type Row = readonly SqlValue[];

const readOnlyFlags = 1 | 4;

export function rows(db: Database, sql: string, bind: readonly SqlValue[] = []): Row[] {
  return db.exec({ sql, bind, rowMode: 'array', returnValue: 'resultRows' });
}

export function run(db: Database, sql: string, bind: readonly SqlValue[] = []): void {
  db.exec({ sql, bind });
}

export function first(
  db: Database,
  sql: string,
  bind: readonly SqlValue[] = [],
): SqlValue | undefined {
  return rows(db, sql, bind)[0]?.[0];
}

function unreadable(error: unknown): never {
  throw new BackupError('damaged', 'A database in the backup cannot be read, so it is damaged.', {
    cause: error,
  });
}

function attach(sqlite3: Sqlite3Static, pointer: number, size: number): Database {
  const heap = sqlite3.wasm.heap8u();
  if (size > 19 && heap[pointer + 18] === 2 && heap[pointer + 19] === 2) {
    heap[pointer + 18] = 1;
    heap[pointer + 19] = 1;
  }
  const db = new sqlite3.oo1.DB(':memory:', 'c');
  try {
    const code = sqlite3.capi.sqlite3_deserialize(db, 'main', pointer, size, size, readOnlyFlags);
    if (code !== 0) {
      sqlite3.wasm.dealloc(pointer);
      db.close();
      return unreadable(new Error(`code ${code}`));
    }
    db.exec('pragma temp_store = memory');
    db.exec('pragma trusted_schema = off');
    return db;
  } catch (error) {
    db.close();
    return unreadable(error);
  }
}

/** Opens a database that is given as pieces, straight into the memory of SQLite, so it exists once. */
export async function openPieces(
  sqlite3: Sqlite3Static,
  pieces: AsyncIterable<Uint8Array>,
  size: number,
): Promise<Database> {
  if (size > largestDatabase) {
    throw new BackupError(
      'too-large',
      'A database in the backup is larger than 1 GB, which this page cannot hold in memory.',
    );
  }
  if (size === 0) {
    throw new BackupError('damaged', 'A database in the backup is empty.');
  }
  const pointer = sqlite3.wasm.alloc(size);
  let at = 0;
  for await (const piece of pieces) {
    sqlite3.wasm.heap8u().set(piece, pointer + at);
    at += piece.length;
  }
  if (at !== size) {
    sqlite3.wasm.dealloc(pointer);
    throw new BackupError('damaged', 'A database in the backup is shorter than it should be.');
  }
  return attach(sqlite3, pointer, size);
}

/** Opens a database with the changes that its write ahead log holds. A log that cannot be used is named, and the database opens without it. */
export function openImage(
  sqlite3: Sqlite3Static,
  image: Uint8Array,
  log: Uint8Array | undefined,
): { db: Database; frames: number; warning: string | undefined } {
  let merged: { image: Uint8Array; frames: number } = { image, frames: 0 };
  let warning: string | undefined;
  if (log !== undefined && log.length > 0) {
    try {
      merged = mergeWal(image, log);
    } catch (error) {
      if (error instanceof BackupError && error.reason === 'too-large') {
        throw error;
      }
      warning = 'The log of this database cannot be used, so its newest rows may be missing.';
    }
  }
  if (merged.image.length > largestDatabase) {
    throw new BackupError(
      'too-large',
      'A database in the backup is larger than 1 GB, which this page cannot hold in memory.',
    );
  }
  const pointer = sqlite3.wasm.allocFromTypedArray(merged.image);
  return { db: attach(sqlite3, pointer, merged.image.length), frames: merged.frames, warning };
}
