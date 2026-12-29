import type { Sqlite3Static } from '@sqlite.org/sqlite-wasm';
import { joined } from '../../src/bytes.ts';
import { Uid, type Value } from '../../src/plist.ts';
import { binaryPlist, xmlPlist } from './plist-write.ts';

type Flaw = 'damaged' | 'missing' | 'closed' | 'record';

export type Item = {
  readonly domain: string;
  readonly path: string;
  readonly data?: Uint8Array;
  readonly mtime?: number;
  readonly protection?: number;
  readonly flaw?: Flaw;
  readonly rawId?: string;
  readonly recordSize?: number;
};

export type Options = {
  readonly password: string;
  readonly first?: number | undefined;
  readonly second?: number | undefined;
  readonly name?: string;
  readonly system?: string;
  readonly date?: Date;
  readonly items: readonly Item[];
  readonly keybagVersion?: number;
  readonly manifestVersion?: string;
  readonly finished?: boolean;
  readonly encrypted?: boolean;
  readonly oldKeys?: boolean;
  readonly noInfo?: boolean;
  readonly noStatus?: boolean;
  readonly manifestClass?: number;
  readonly claimedFirst?: number;
  readonly claimedSecond?: number;
  readonly walMode?: boolean;
};

export type Folder = Map<string, Uint8Array>;

const classNumbers = [1, 2, 3, 4, 5, 6, 8, 9, 10, 11];
const zero = new Uint8Array(16);

function tlv(name: string, data: Uint8Array): Uint8Array {
  const head = new Uint8Array(8);
  head.set(new TextEncoder().encode(name));
  new DataView(head.buffer).setUint32(4, data.length);
  return joined([head, data]);
}

function number(value: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value);
  return out;
}

function random(length: number): Uint8Array<ArrayBuffer> {
  return crypto.getRandomValues(new Uint8Array(length));
}

async function pbkdf2(
  secret: Uint8Array<ArrayBuffer>,
  salt: Uint8Array,
  iterations: number,
  hash: string,
): Promise<Uint8Array<ArrayBuffer>> {
  const base = await crypto.subtle.importKey('raw', secret, 'PBKDF2', false, ['deriveBits']);
  const salted = Uint8Array.from(salt);
  return new Uint8Array(
    await crypto.subtle.deriveBits({ name: 'PBKDF2', hash, salt: salted, iterations }, base, 256),
  );
}

async function wrap(key: CryptoKey, wrapping: CryptoKey): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await crypto.subtle.wrapKey('raw', key, wrapping, 'AES-KW'));
}

async function aesKey(
  raw: Uint8Array<ArrayBuffer>,
  algorithm: 'AES-KW' | 'AES-CBC',
): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    raw,
    algorithm,
    true,
    algorithm === 'AES-KW' ? ['wrapKey', 'unwrapKey'] : ['encrypt', 'decrypt'],
  );
}

async function hex(text: string): Promise<string> {
  const digest = new Uint8Array(
    await crypto.subtle.digest('SHA-1', new TextEncoder().encode(text)),
  );
  return [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function record(item: Item, size: number, wrapped: Uint8Array, protection: number): Uint8Array {
  const root = new Map<string, Value>([
    ['$class', new Uid(4)],
    ['Birth', item.mtime ?? 1_700_000_000],
    ['Flags', 0],
    ['GroupID', 501],
    ['InodeNumber', 1000],
    ['LastModified', item.mtime ?? 1_700_000_000],
    ['LastStatusChange', item.mtime ?? 1_700_000_000],
    ['Mode', 33188],
    ['ProtectionClass', protection],
    ['RelativePath', new Uid(2)],
    ['Size', size],
    ['UserID', 501],
  ]);
  const objects: Value[] = [
    '$null',
    root,
    item.path,
    new Map<string, Value>(),
    new Map<string, Value>([
      ['$classname', 'MBFile'],
      ['$classes', ['MBFile', 'NSObject']],
    ]),
    new Map<string, Value>([
      ['$classname', 'NSMutableData'],
      ['$classes', ['NSMutableData', 'NSData', 'NSObject']],
    ]),
  ];
  if (wrapped.length > 0) {
    root.set('EncryptionKey', new Uid(3));
    objects[3] = new Map<string, Value>([
      ['NS.data', wrapped],
      ['$class', new Uid(5)],
    ]);
  }
  return binaryPlist(
    new Map<string, Value>([
      ['$archiver', 'NSKeyedArchiver'],
      ['$version', 100000],
      ['$top', new Map<string, Value>([['root', new Uid(1)]])],
      ['$objects', objects],
    ]),
  );
}

function manifestDb(
  sqlite3: Sqlite3Static,
  rows: readonly (readonly [string, string, string, number, Uint8Array | null])[],
): Uint8Array {
  const db = new sqlite3.oo1.DB(':memory:', 'c');
  try {
    db.exec(
      'create table Files (fileID text primary key, domain text, relativePath text, flags integer, file blob)',
    );
    db.exec('create table Properties (key text primary key, value blob)');
    db.exec('begin');
    const insert = db.prepare('insert into Files values (?, ?, ?, ?, ?)');
    for (const row of rows) {
      insert.bind([...row]).stepReset();
    }
    insert.finalize();
    db.exec('commit');
    return sqlite3.capi.sqlite3_js_db_export(db);
  } finally {
    db.close();
  }
}

/** Makes a backup of the iPhone kind from invented contents, with the same protection and layout as the real one. */
export async function makeBackup(sqlite3: Sqlite3Static, options: Options): Promise<Folder> {
  const first = options.first ?? 1000;
  const second = options.second ?? 1000;
  const firstSalt = random(20);
  const salt = random(20);
  const passwordBytes = new TextEncoder().encode(options.password);
  const round = options.oldKeys
    ? Uint8Array.from(passwordBytes)
    : await pbkdf2(Uint8Array.from(passwordBytes), firstSalt, first, 'SHA-256');
  const wrappingBytes = await pbkdf2(round, salt, second, 'SHA-1');
  const wrapping = await aesKey(wrappingBytes, 'AES-KW');
  const classes = new Map<number, CryptoKey>();
  const parts: Uint8Array[] = [
    tlv('VERS', number(options.keybagVersion ?? 4)),
    tlv('TYPE', number(1)),
    tlv('UUID', random(16)),
    tlv('HMCK', random(40)),
    tlv('WRAP', number(1)),
    tlv('SALT', salt),
    tlv('ITER', number(options.claimedSecond ?? second)),
    ...(options.oldKeys
      ? []
      : [
          tlv('DPWT', number(1)),
          tlv('DPIC', number(options.claimedFirst ?? first)),
          tlv('DPSL', firstSalt),
        ]),
  ];
  for (const klass of classNumbers) {
    const key = await aesKey(random(32), 'AES-KW');
    classes.set(klass, key);
    parts.push(
      tlv('UUID', random(16)),
      tlv('CLAS', number(klass)),
      tlv('WRAP', number(klass === 6 ? 1 : 3)),
      tlv('KTYP', number(0)),
      tlv('WPKY', await wrap(key, wrapping)),
    );
  }
  const manifestClass = options.manifestClass ?? 4;
  const folder: Folder = new Map();
  const entries: [string, string, string, number, Uint8Array | null][] = [];
  const cbc = (data: Uint8Array<ArrayBuffer>, key: CryptoKey): Promise<ArrayBuffer> =>
    crypto.subtle.encrypt({ name: 'AES-CBC', iv: zero }, key, data);
  const stranger = await aesKey(random(32), 'AES-KW');
  for (const item of options.items) {
    const id = item.rawId ?? (await hex(`${item.domain}-${item.path}`));
    if (item.data === undefined) {
      entries.push([id, item.domain, item.path, 2, record(item, 0, new Uint8Array(0), 0)]);
      continue;
    }
    const protection = item.flaw === 'closed' ? 99 : (item.protection ?? 3);
    const holder = item.flaw === 'closed' ? stranger : (classes.get(protection) ?? stranger);
    const fileKey = await aesKey(random(32), 'AES-CBC');
    const wrapped = joined([new Uint8Array(4), await wrap(fileKey, holder)]);
    new DataView(wrapped.buffer).setUint32(0, protection, true);
    let cipher = new Uint8Array(await cbc(Uint8Array.from(item.data), fileKey));
    if (item.flaw === 'damaged') {
      cipher = cipher.slice(0, cipher.length - 1);
    }
    if (item.flaw !== 'missing') {
      folder.set(`${id.slice(0, 2)}/${id}`, cipher);
    }
    entries.push([
      id,
      item.domain,
      item.path,
      1,
      item.flaw === 'record'
        ? new Uint8Array([1, 2, 3])
        : record(item, item.recordSize ?? item.data.length, wrapped, protection),
    ]);
  }
  const manifestKey = await aesKey(random(32), 'AES-CBC');
  const wrappedManifest = joined([
    new Uint8Array(4),
    await wrap(manifestKey, classes.get(manifestClass) ?? wrapping),
  ]);
  new DataView(wrappedManifest.buffer).setUint32(0, manifestClass, true);
  const database = manifestDb(sqlite3, entries);
  if (options.walMode) {
    database[18] = 2;
    database[19] = 2;
  }
  folder.set('Manifest.db', new Uint8Array(await cbc(Uint8Array.from(database), manifestKey)));
  const date = options.date ?? new Date('2026-12-12T10:00:00Z');
  folder.set(
    'Manifest.plist',
    binaryPlist(
      new Map<string, Value>([
        ['Applications', new Map<string, Value>()],
        ['BackupKeyBag', joined(parts)],
        ['Date', date],
        ['IsEncrypted', options.encrypted ?? true],
        [
          'Lockdown',
          new Map<string, Value>([
            ['BuildVersion', '23B85'],
            ['DeviceName', options.name ?? 'iPhone of A.'],
            ['ProductType', 'iPhone15,2'],
            ['ProductVersion', options.system ?? '26.1'],
            ['SerialNumber', 'INVENTED000'],
            ['UniqueDeviceID', '0000000000000000000000000000000000000000'],
          ]),
        ],
        ['ManifestKey', wrappedManifest],
        ['SystemDomainsVersion', '24.0'],
        ['Version', options.manifestVersion ?? '10.0'],
        ['WasPasscodeSet', true],
      ]),
    ),
  );
  if (!options.noInfo) {
    folder.set(
      'Info.plist',
      new TextEncoder().encode(
        xmlPlist(
          new Map<string, Value>([
            ['Device Name', options.name ?? 'iPhone of A.'],
            ['Last Backup Date', date],
            ['Product Type', 'iPhone15,2'],
            ['Product Version', options.system ?? '26.1'],
            ['Serial Number', 'INVENTED000'],
            ['Unique Identifier', '0000000000000000000000000000000000000000'],
          ]),
        ),
      ),
    );
  }
  if (!options.noStatus) {
    folder.set(
      'Status.plist',
      binaryPlist(
        new Map<string, Value>([
          ['BackupState', 'new'],
          ['Date', date],
          ['IsFullBackup', true],
          ['SnapshotState', options.finished === false ? 'uploading' : 'finished'],
          ['UUID', 'INVENTED'],
          ['Version', '3.3'],
        ]),
      ),
    );
  }
  return folder;
}
