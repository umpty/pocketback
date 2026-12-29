import { expect, test } from 'vitest';
import { decrypted, fileKey, pieceSize, plainSize, wholeFile } from '../../src/cipher.ts';

async function keys(): Promise<{ key: CryptoKey; wrapped: CryptoKey }> {
  const key = await crypto.subtle.generateKey({ name: 'AES-CBC', length: 256 }, true, [
    'encrypt',
    'decrypt',
  ]);
  return { key, wrapped: key };
}

async function encrypt(key: CryptoKey, data: Uint8Array<ArrayBuffer>): Promise<Blob> {
  return new Blob([
    await crypto.subtle.encrypt({ name: 'AES-CBC', iv: new Uint8Array(16) }, key, data),
  ]);
}

function random(length: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(length);
  for (let at = 0; at < length; at += 65536) {
    crypto.getRandomValues(out.subarray(at, Math.min(length, at + 65536)));
  }
  return out;
}

test.each([
  0,
  1,
  15,
  16,
  17,
  31,
  32,
  1000,
  pieceSize - 1,
  pieceSize,
  pieceSize + 1,
  2 * pieceSize + 5,
])('a file of %d bytes comes out as it went in, piece by piece', async (length) => {
  const { key } = await keys();
  const data = random(length);
  const blob = await encrypt(key, data);
  const size = await plainSize(blob, key);
  expect(size).toBe(length);
  const out = await wholeFile(blob, key, size);
  expect(out).toEqual(data);
  let largest = 0;
  for await (const piece of decrypted(blob, key, size)) {
    largest = Math.max(largest, piece.length);
  }
  expect(largest).toBeLessThanOrEqual(pieceSize);
});

test('a file that was cut is refused', async () => {
  const { key } = await keys();
  const blob = await encrypt(key, random(100));
  await expect(plainSize(blob.slice(0, blob.size - 1), key)).rejects.toMatchObject({
    reason: 'damaged',
  });
  await expect(plainSize(blob.slice(0, 16), key)).rejects.toMatchObject({ reason: 'damaged' });
});

test('a wrong key is noticed at the end of the file', async () => {
  const { key } = await keys();
  const blob = await encrypt(key, random(100));
  let noticed = 0;
  for (let again = 0; again < 40; again += 1) {
    const other = await crypto.subtle.generateKey({ name: 'AES-CBC', length: 256 }, true, [
      'encrypt',
      'decrypt',
    ]);
    await plainSize(blob, other).then(
      () => undefined,
      () => {
        noticed += 1;
      },
    );
  }
  expect(noticed).toBeGreaterThanOrEqual(38);
});

test('a file that changes while it is read is refused', async () => {
  const { key } = await keys();
  const blob = await encrypt(key, random(40));
  class Shrinking extends Blob {
    override slice(): Blob {
      return new Blob([]);
    }
  }
  const shrinking = new Shrinking([await blob.arrayBuffer()]);
  await expect(plainSize(shrinking, key)).rejects.toMatchObject({ reason: 'damaged' });
});

test('a key that does not open is refused', async () => {
  const wrapping = await crypto.subtle.generateKey({ name: 'AES-KW', length: 256 }, true, [
    'wrapKey',
    'unwrapKey',
  ]);
  await expect(fileKey(random(40), wrapping)).rejects.toBeDefined();
});
