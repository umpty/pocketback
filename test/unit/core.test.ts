import { expect, test } from 'vitest';
import { Backup } from '../../src/backup.ts';
import { readKeybag } from '../../src/keybag.ts';
import { gunzip, noteText } from '../../src/notes.ts';
import { Uid, type Value } from '../../src/plist.ts';
import { readRecord } from '../../src/record.ts';
import { TooLarge, target } from '../../src/save.ts';
import { openImage, openPieces } from '../../src/sql.ts';
import { binaryPlist } from '../support/plist-write.ts';
import { asSource, bytesOf, make, secret, sqlite3 } from './support.ts';

async function* pieces(...parts: Uint8Array[]): AsyncGenerator<Uint8Array> {
  yield* parts;
}

test('a database is refused when it is empty, too large or shorter than it says', async () => {
  const db = await sqlite3();
  await expect(openPieces(db, pieces(), 0)).rejects.toMatchObject({ reason: 'damaged' });
  await expect(openPieces(db, pieces(), 2 * 1024 * 1024 * 1024)).rejects.toMatchObject({
    reason: 'too-large',
  });
  await expect(openPieces(db, pieces(new Uint8Array(10)), 20)).rejects.toMatchObject({
    reason: 'damaged',
  });
  const ok = await openPieces(db, pieces(new Uint8Array(100)), 100);
  expect(() => ok.exec('select * from nothing')).toThrow();
  ok.close();
  expect(() => openImage(db, new Uint8Array(0), undefined)).not.toThrow();
});

test('a note that unpacks to more than 20 MB is refused, and a damaged note is not read as empty', async () => {
  const big = new Blob([new Uint8Array(25 * 1024 * 1024)])
    .stream()
    .pipeThrough(new CompressionStream('gzip'));
  await expect(gunzip(new Uint8Array(await new Response(big).arrayBuffer()))).rejects.toMatchObject(
    { reason: 'too-large' },
  );
  await expect(gunzip(bytesOf('not gzip'))).rejects.toBeDefined();
  const broken: Uint8Array[] = [
    Uint8Array.of(0x92),
    Uint8Array.of(0x12, 0x09, 1, 2),
    Uint8Array.of(0x0b),
    Uint8Array.of(0x12, 0x00),
    Uint8Array.of(0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x01),
  ];
  for (const body of broken) {
    expect(() => noteText(body)).toThrow();
  }
  const skipped = Uint8Array.of(
    0x09,
    1,
    2,
    3,
    4,
    5,
    6,
    7,
    8,
    0x15,
    1,
    2,
    3,
    4,
    0x10,
    5,
    0x12,
    0x00,
  );
  expect(() => noteText(skipped)).toThrow();
});

test('a record that is not what the iPhone writes is refused', () => {
  const archive = (objects: Value[], top: Value = new Map([['root', new Uid(1)]])): Uint8Array =>
    binaryPlist(
      new Map<string, Value>([
        ['$top', top],
        ['$objects', objects],
      ]),
    );
  const root = (extra: [string, Value][]): Value =>
    new Map<string, Value>([['Size', 5], ['ProtectionClass', 3], ...extra]);
  expect(() => readRecord(archive(['$null']))).toThrow();
  expect(() => readRecord(archive(['$null', root([])], new Map([['root', 'x']])))).toThrow();
  expect(() =>
    readRecord(
      archive([
        '$null',
        new Map<string, Value>([
          ['Size', 'big'],
          ['ProtectionClass', 3],
        ]),
      ]),
    ),
  ).toThrow();
  expect(() =>
    readRecord(
      archive([
        '$null',
        root([['EncryptionKey', new Uid(2)]]),
        new Map<string, Value>([['NS.data', 'text']]),
      ]),
    ),
  ).toThrow();
  expect(() =>
    readRecord(
      archive([
        '$null',
        root([['EncryptionKey', new Uid(2)]]),
        new Map<string, Value>([['NS.data', new Uint8Array(10)]]),
      ]),
    ),
  ).toThrow();
  const ok = readRecord(
    archive([
      '$null',
      root([
        ['Target', new Uid(2)],
        ['LastModified', 7],
        ['Birth', 6],
      ]),
      'elsewhere',
    ]),
  );
  expect(ok).toMatchObject({
    size: 5,
    mtime: 7,
    birth: 6,
    target: 'elsewhere',
    wrappedKey: undefined,
  });
});

test('a key list that is cut or has no classes is refused', () => {
  const tag = (name: string, data: number[]): number[] => [
    ...bytesOf(name),
    0,
    0,
    0,
    data.length,
    ...data,
  ];
  expect(() => readKeybag(Uint8Array.of(...tag('VERS', [0, 0, 0, 4]), 1, 2))).toThrow();
  expect(() =>
    readKeybag(Uint8Array.of(...tag('VERS', [0, 0, 0, 4]), ...bytesOf('TYPE'), 0, 0, 0, 200)),
  ).toThrow();
  expect(() => readKeybag(Uint8Array.of(...tag('VERS', [1])))).toThrow();
  expect(() => readKeybag(Uint8Array.of(...tag('VERS', [0, 0, 0, 4])))).toThrow();
  const withoutNumber = Uint8Array.of(
    ...tag('VERS', [0, 0, 0, 4]),
    ...tag('TYPE', [0, 0, 0, 1]),
    ...tag('UUID', [1]),
    ...tag('UUID', [2]),
    ...tag('WRAP', [0, 0, 0, 3]),
  );
  expect(() => readKeybag(withoutNumber)).toThrow(/no number/);
  const notBackup = Uint8Array.of(...tag('VERS', [0, 0, 0, 4]), ...tag('TYPE', [0, 0, 0, 0]));
  expect(() => readKeybag(notBackup)).toThrow();
});

test('a backup whose file list cannot be opened says what is wrong', async () => {
  const db = await sqlite3();
  const closed = asSource(await make({ manifestClass: 6 }));
  await expect(Backup.open(db, closed, bytesOf(secret), () => undefined)).rejects.toMatchObject({
    reason: 'damaged',
    message: expect.stringContaining('stayed closed'),
  });
  const unknown = asSource(await make({ manifestClass: 77 }));
  await expect(Backup.open(db, unknown, bytesOf(secret), () => undefined)).rejects.toMatchObject({
    reason: 'damaged',
  });
  const folder = await make();
  const garbled = new Map(asSource(folder));
  garbled.set('Manifest.db', new Blob([new Uint8Array(32)]));
  await expect(Backup.open(db, garbled, bytesOf(secret), () => undefined)).rejects.toMatchObject({
    reason: 'damaged',
  });
  const noKeys = new Map(asSource(folder));
  noKeys.set(
    'Manifest.plist',
    new Blob([
      binaryPlist(
        new Map<string, Value>([
          ['IsEncrypted', true],
          ['Version', '10.0'],
        ]),
      ),
    ]),
  );
  await expect(Backup.open(db, noKeys, bytesOf(secret), () => undefined)).rejects.toMatchObject({
    reason: 'damaged',
  });
});

test('the browser without a file picker collects what is written and refuses past its limit', async () => {
  Reflect.deleteProperty(window, 'showSaveFilePicker');
  const outlet = await target('x.bin', 'application/octet-stream', 10);
  await outlet.write(new Uint8Array(6));
  await expect(outlet.write(new Uint8Array(6))).rejects.toBeInstanceOf(TooLarge);
  await outlet.abort();
});

test('the entry file starts the page on the markup it finds', async () => {
  const page = await import('../../index.html?raw');
  const parsed = new DOMParser().parseFromString(page.default, 'text/html');
  document.body.replaceChildren(...parsed.body.children);
  await import('../../src/main.ts');
  expect(document.querySelector('#folder')).not.toBeNull();
});
