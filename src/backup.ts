import { isId, largestDatabase, view } from './bytes.ts';
import { classKeys, decrypted, fileKey, passwordKey, plainSize } from './cipher.ts';
import { type Keybag, readKeybag } from './keybag.ts';
import { dictionary, parsePlist, type Value } from './plist.ts';
import { BackupError } from './problem.ts';
import { readRecord } from './record.ts';
import {
  type Database,
  first,
  openImage,
  openPieces,
  rows,
  run,
  type Sqlite3Static,
} from './sql.ts';

/** Where the files of the backup come from: asked for one at a time, so that nothing holds more than is in use. */
export type Source = {
  has(path: string): boolean;
  get(path: string): Promise<Blob | undefined>;
};

export type Origin = Source | ReadonlyMap<string, Blob>;

function sourceOf(origin: Origin): Source {
  if ('size' in origin) {
    const map = origin;
    return { has: (path) => map.has(path), get: (path) => Promise.resolve(map.get(path)) };
  }
  return origin;
}

export type Info = {
  readonly name: string;
  readonly model: string;
  readonly system: string;
  readonly date: Date | undefined;
  readonly version: string;
  readonly encrypted: boolean;
  readonly finished: boolean | undefined;
  readonly firstRounds: number | undefined;
  readonly secondRounds: number | undefined;
};

export const states = {
  fine: 0,
  missing: 1,
  record: 2,
  closed: 3,
  key: 4,
  data: 5,
} as const;

const newestVersion = 10;
const manifestKeyLength = 44;

function text(map: ReadonlyMap<string, Value>, key: string): string {
  const value = map.get(key);
  return typeof value === 'string' ? value : '';
}

async function plistOf(
  source: Source,
  name: string,
): Promise<ReadonlyMap<string, Value> | undefined> {
  const blob = await source.get(name);
  if (blob === undefined) {
    return undefined;
  }
  return dictionary(parsePlist(new Uint8Array(await blob.arrayBuffer())));
}

function missing(what: string): never {
  throw new BackupError(
    'incomplete',
    `The backup is incomplete: ${what} is missing. Copy the whole folder of the backup and choose it again.`,
  );
}

function majorOf(version: string): number {
  return Number.parseInt(version, 10);
}

function ensureKnown(version: string): void {
  const major = majorOf(version);
  if (Number.isNaN(major) || major < 2 || major > newestVersion) {
    throw new BackupError(
      'unknown-version',
      `The backup has format version ${version || 'unknown'}, which this page does not know. Nothing was opened.`,
    );
  }
}

/** What can be read without the password. Fails on a folder that is no backup or that lacks its main files. */
export async function examine(origin: Origin): Promise<Info> {
  const source = sourceOf(origin);
  if (!source.has('Manifest.plist') && !source.has('Manifest.db') && !source.has('Info.plist')) {
    throw new BackupError(
      'not-a-backup',
      'This folder is not an iPhone backup. Choose the folder that holds Manifest.plist.',
    );
  }
  const manifest = (await plistOf(source, 'Manifest.plist')) ?? missing('Manifest.plist');
  if (!source.has('Manifest.db')) {
    missing('Manifest.db');
  }
  const device = await plistOf(source, 'Info.plist');
  const status = await plistOf(source, 'Status.plist');
  const version = text(manifest, 'Version');
  ensureKnown(version);
  const lockdown = manifest.get('Lockdown');
  const lock = lockdown instanceof Map ? lockdown : new Map<string, Value>();
  const when = device?.get('Last Backup Date') ?? manifest.get('Date');
  const state = status?.get('SnapshotState');
  const bag = manifest.get('BackupKeyBag');
  const keys =
    manifest.get('IsEncrypted') === true && bag instanceof Uint8Array ? readKeybag(bag) : undefined;
  return {
    name: text(device ?? new Map(), 'Device Name') || text(lock, 'DeviceName') || 'iPhone',
    model: text(device ?? new Map(), 'Product Type') || text(lock, 'ProductType'),
    system: text(device ?? new Map(), 'Product Version') || text(lock, 'ProductVersion'),
    date: when instanceof Date ? when : undefined,
    version,
    encrypted: manifest.get('IsEncrypted') === true,
    finished: typeof state === 'string' ? state === 'finished' : undefined,
    firstRounds: keys?.firstRounds,
    secondRounds: keys?.rounds,
  };
}

export type Lease = { readonly db: Database; readonly release: () => void };

export type Progress = (stage: 'key' | 'manifest' | 'index', done?: number, total?: number) => void;

export type Opened = {
  readonly id: number;
  readonly size: number;
  readonly recorded: number;
  readonly chunks: AsyncGenerator<Uint8Array<ArrayBuffer>>;
};

const indexSql =
  'create temp table entry(flags integer, size integer, mtime integer, class integer, state integer)';
const itemSql =
  'create temp view item as select f.rowid as rowid, f.fileID as id, f.domain as domain, f.relativePath as path, e.flags as flags, e.size as size, e.mtime as mtime, e.class as class, e.state as state from entry e join Files f on f.rowid = e.rowid';

/** An opened backup. It only reads: the files are blobs the browser hands out, and nothing is written back. */
export class Backup {
  readonly info: Info;
  readonly manifest: Database;
  readonly sqlite3: Sqlite3Static;
  readonly source: Source;
  readonly wrapping: ReadonlyMap<number, CryptoKey>;
  readonly locked: readonly number[];
  readonly drift = new Set<number>();
  readonly logs = new Map<string, number>();
  readonly warnings = new Set<string>();
  private readonly cache = new Map<string, Database>();

  private constructor(
    info: Info,
    manifest: Database,
    sqlite3: Sqlite3Static,
    source: Source,
    wrapping: ReadonlyMap<number, CryptoKey>,
    locked: readonly number[],
  ) {
    this.info = info;
    this.manifest = manifest;
    this.sqlite3 = sqlite3;
    this.source = source;
    this.wrapping = wrapping;
    this.locked = locked;
  }

  static async open(
    sqlite3: Sqlite3Static,
    origin: Origin,
    password: Uint8Array,
    progress: Progress,
  ): Promise<Backup> {
    const source = sourceOf(origin);
    const info = await examine(source);
    if (!info.encrypted) {
      throw new BackupError(
        'not-encrypted',
        'This backup is not encrypted. This page opens encrypted backups only.',
      );
    }
    const manifest = (await plistOf(source, 'Manifest.plist')) ?? missing('Manifest.plist');
    const bag = manifest.get('BackupKeyBag');
    const wrappedManifestKey = manifest.get('ManifestKey');
    if (
      !(bag instanceof Uint8Array) ||
      !(wrappedManifestKey instanceof Uint8Array) ||
      wrappedManifestKey.length !== manifestKeyLength
    ) {
      throw new BackupError('damaged', 'Manifest.plist has no usable key list.');
    }
    const keybag: Keybag = readKeybag(bag);
    progress('key');
    const wrapping = await passwordKey(password, keybag);
    const { keys, locked } = await classKeys(keybag, wrapping);
    const manifestClass = view(wrappedManifestKey).getUint32(0, true);
    const classKey = keys.get(manifestClass);
    if (classKey === undefined) {
      throw new BackupError(
        'damaged',
        'The key of the file list belongs to a protection class that stayed closed, so nothing can be listed.',
      );
    }
    const key = await fileKey(wrappedManifestKey.slice(4), classKey).catch((cause: unknown) => {
      throw new BackupError(
        'damaged',
        'The key of the file list does not open, so the backup is damaged.',
        { cause },
      );
    });
    progress('manifest');
    const blob = (await source.get('Manifest.db')) ?? missing('Manifest.db');
    const size = await plainSize(blob, key);
    const db = await openPieces(sqlite3, decrypted(blob, key, size), size);
    const backup = new Backup(info, db, sqlite3, source, keys, locked);
    backup.index(progress);
    return backup;
  }

  private index(progress: Progress): void {
    const db = this.manifest;
    try {
      run(db, indexSql);
      const total = Number(first(db, 'select count(*) from Files') ?? 0);
      const select = db.prepare('select rowid, fileID, flags, file from Files');
      const insert = db.prepare(
        'insert into entry(rowid, flags, size, mtime, class, state) values (?, ?, ?, ?, ?, ?)',
      );
      run(db, 'begin');
      let done = 0;
      try {
        while (select.step()) {
          const row = select.getInt(0) ?? 0;
          const id = select.getString(1) ?? '';
          const flags = select.getInt(2) ?? 0;
          const entry = this.entryOf(id, flags, select.getBlob(3));
          insert
            .bind([row, flags, entry.size, entry.mtime, entry.protection, entry.state])
            .stepReset();
          done += 1;
          if (done % 5000 === 0) {
            progress('index', done, total);
          }
        }
      } finally {
        select.finalize();
        insert.finalize();
      }
      run(db, 'commit');
      run(db, itemSql);
    } catch (error) {
      db.close();
      if (error instanceof BackupError) {
        throw error;
      }
      throw new BackupError(
        'damaged',
        'The file list of the backup cannot be read, so it is damaged.',
        { cause: error },
      );
    }
  }

  private entryOf(
    id: string,
    flags: number,
    blob: Uint8Array | null,
  ): { size: number; mtime: number | null; protection: number; state: number } {
    if (flags !== 1) {
      return { size: 0, mtime: null, protection: 0, state: states.fine };
    }
    if (blob === null || !isId(id)) {
      return { size: 0, mtime: null, protection: 0, state: states.record };
    }
    try {
      const record = readRecord(blob);
      const closed = record.wrappedKey !== undefined && !this.wrapping.has(record.protectionClass);
      const empty = record.wrappedKey === undefined && record.size > 0;
      const present = this.hasFile(id);
      const state = empty
        ? states.record
        : closed
          ? states.closed
          : present || (record.wrappedKey === undefined && record.size === 0)
            ? states.fine
            : states.missing;
      return {
        size: record.size,
        mtime: record.mtime ?? null,
        protection: record.protectionClass,
        state,
      };
    } catch {
      return { size: 0, mtime: null, protection: 0, state: states.record };
    }
  }

  private hasFile(id: string): boolean {
    return this.source.has(`${id.slice(0, 2)}/${id}`) || this.source.has(id);
  }

  private async fileOf(id: string): Promise<Blob | undefined> {
    return (await this.source.get(`${id.slice(0, 2)}/${id}`)) ?? this.source.get(id);
  }

  /** Starts reading one file. Fails with a message that names what is wrong when the file cannot be read. */
  async open(row: number): Promise<Opened> {
    const found = rows(
      this.manifest,
      'select id, size, state, class from item where rowid = ? and flags = 1',
      [row],
    )[0];
    if (found === undefined) {
      throw new BackupError('damaged', 'That entry is not a file.');
    }
    const [id, recorded, state, protection] = [
      String(found[0]),
      Number(found[1]),
      Number(found[2]),
      Number(found[3]),
    ];
    if (state !== states.fine) {
      throw new BackupError('damaged', this.explain(state));
    }
    const blob = await this.fileOf(id);
    const data = rows(this.manifest, 'select file from Files where fileID = ?', [id])[0]?.[0];
    const wrapped = data instanceof Uint8Array ? readRecord(data).wrappedKey : undefined;
    if (wrapped === undefined && recorded === 0) {
      return { id: row, size: 0, recorded, chunks: (async function* () {})() };
    }
    if (blob === undefined) {
      this.fail(row, states.missing);
      throw new BackupError('damaged', this.explain(states.missing));
    }
    const classKey = this.wrapping.get(protection);
    if (wrapped === undefined || classKey === undefined) {
      this.fail(row, states.key);
      throw new BackupError('damaged', this.explain(states.key));
    }
    try {
      const key = await fileKey(wrapped, classKey).catch((cause: unknown) => {
        throw new BackupError('damaged', this.explain(states.key), { cause });
      });
      const size = await plainSize(blob, key);
      if (size !== recorded) {
        this.drift.add(row);
      }
      return { id: row, size, recorded, chunks: decrypted(blob, key, size) };
    } catch (error) {
      const wrong = error instanceof BackupError && error.cause !== undefined;
      this.fail(row, wrong ? states.key : states.data);
      throw error instanceof BackupError
        ? error
        : new BackupError('damaged', this.explain(states.data), { cause: error });
    }
  }

  private fail(row: number, state: number): void {
    run(this.manifest, 'update entry set state = ? where rowid = ?', [state, row]);
  }

  explain(state: number): string {
    switch (state) {
      case states.missing:
        return 'This file is listed in the backup but is not in the folder.';
      case states.record:
        return 'The entry of this file in the backup is damaged.';
      case states.closed:
        return 'This file is protected with a class of key that the password does not open.';
      case states.key:
        return 'The key of this file does not open, so the file is damaged.';
      default:
        return 'This file does not decrypt, so it is damaged.';
    }
  }

  async bytes(
    row: number,
    most: number,
  ): Promise<{ bytes: Uint8Array<ArrayBuffer>; recorded: number }> {
    const opened = await this.open(row);
    if (opened.size > most) {
      throw new BackupError('too-large', 'This file is too large to show here. Save it instead.');
    }
    const out = new Uint8Array(opened.size);
    let at = 0;
    for await (const piece of opened.chunks) {
      out.set(piece, at);
      at += piece.length;
    }
    return { bytes: out, recorded: opened.recorded };
  }

  /** Opens a database of the backup with its log, or tells that the backup has no such file. */
  async database(domain: string, path: string, keep = true): Promise<Lease | undefined> {
    const name = `${domain}/${path}`;
    const held = this.cache.get(name);
    if (held !== undefined) {
      return { db: held, release: () => undefined };
    }
    const find = (file: string): number | undefined => {
      const value = rows(
        this.manifest,
        'select rowid from item where domain = ? and path = ? and flags = 1',
        [domain, file],
      )[0]?.[0];
      return typeof value === 'number' ? value : undefined;
    };
    const main = find(path);
    if (main === undefined) {
      return undefined;
    }
    const mainBytes = await this.bytes(main, largestDatabase);
    const walRow = find(`${path}-wal`);
    let log: Uint8Array | undefined;
    if (walRow !== undefined) {
      log = await this.bytes(walRow, largestDatabase).then(
        (found) => found.bytes,
        () => {
          this.warnings.add(
            `${name}: the log of this database cannot be read, so its newest rows may be missing.`,
          );
          return undefined;
        },
      );
    }
    if (find(`${path}-journal`) !== undefined) {
      this.warnings.add(
        `${name}: a rollback journal lies next to this database and was not applied, so rows of an unfinished change may show.`,
      );
    }
    const { db, frames, warning } = openImage(this.sqlite3, mainBytes.bytes, log);
    if (warning !== undefined) {
      this.warnings.add(`${name}: ${warning}`);
    }
    if (frames > 0) {
      this.logs.set(name, frames);
    }
    if (!keep) {
      return { db, release: () => db.close() };
    }
    this.cache.set(name, db);
    return { db, release: () => undefined };
  }

  /** Lets go of the databases that were opened, so the memory holds what is on the screen. */
  release(): void {
    for (const db of this.cache.values()) {
      db.close();
    }
    this.cache.clear();
  }

  close(): void {
    this.release();
    this.manifest.close();
  }
}
