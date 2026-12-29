import { expect, test } from 'vitest';
import { crc32, type ZipEntry, zip } from '../../src/zip.ts';
import { bytesOf } from './support.ts';

async function* entries(list: readonly ZipEntry[]): AsyncGenerator<ZipEntry> {
  yield* list;
}

async function build(list: readonly ZipEntry[]): Promise<Uint8Array> {
  const parts: Uint8Array<ArrayBuffer>[] = [];
  for await (const part of zip(entries(list))) {
    parts.push(Uint8Array.from(part));
  }
  return new Uint8Array(await new Blob(parts).arrayBuffer());
}

function one(name: string, text: string, mtime: number | null = 1_700_000_000): ZipEntry {
  const data = bytesOf(text);
  return {
    name,
    mtime,
    size: data.length,
    chunks: (async function* () {
      yield data.subarray(0, 2);
      yield data.subarray(2);
    })(),
  };
}

test('the checksum has its known value', () => {
  expect(crc32(bytesOf('123456789'))).toBe(0xcbf43926);
  expect(crc32(bytesOf('6789'), crc32(bytesOf('12345')))).toBe(0xcbf43926);
});

test('an archive lists each entry with its size and checksum', async () => {
  const data = await build([
    one('a/one.txt', 'hello'),
    one('two.txt', 'x'.repeat(1000), null),
    one('old.txt', 'y', 100),
  ]);
  const view = new DataView(data.buffer);
  const end = data.length - 22;
  expect(view.getUint32(end, true)).toBe(0x06054b50);
  expect(view.getUint16(end + 10, true)).toBe(3);
  let at = view.getUint32(end + 16, true);
  const seen: string[] = [];
  for (let index = 0; index < 3; index += 1) {
    const length = view.getUint16(at + 28, true);
    seen.push(new TextDecoder().decode(data.subarray(at + 46, at + 46 + length)));
    at += 46 + length;
  }
  expect(seen).toEqual(['a/one.txt', 'two.txt', 'old.txt']);
  expect(view.getUint32(view.getUint32(end + 16, true) + 16, true)).toBe(crc32(bytesOf('hello')));
});

test('an empty archive is valid', async () => {
  const data = await build([]);
  expect(data.length).toBe(22);
});

test('an archive of more than 65535 entries uses the large form', async () => {
  const list: ZipEntry[] = Array.from({ length: 70_000 }, (_, index) => ({
    name: `f${index}`,
    mtime: null,
    size: 0,
    chunks: (async function* () {})(),
  }));
  const data = await build(list);
  const view = new DataView(data.buffer);
  const end = data.length - 22;
  expect(view.getUint16(end + 10, true)).toBe(0xffff);
  expect(view.getUint32(end - 20, true)).toBe(0x07064b50);
  expect(Number(view.getBigUint64(end - 76 + 32, true))).toBe(70_000);
});

test('an entry of 4 GB or more gets the large form of its own', async () => {
  const entry: ZipEntry = {
    name: 'big',
    mtime: 0,
    size: 2 ** 32,
    chunks: (async function* () {
      yield bytesOf('x');
    })(),
  };
  const data = await build([entry]);
  const view = new DataView(data.buffer);
  expect(view.getUint16(4, true)).toBe(45);
  expect(view.getUint32(18, true)).toBe(0xffffffff);
});
