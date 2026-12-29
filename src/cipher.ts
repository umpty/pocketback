import { plain } from './bytes.ts';
import { type Keybag, usesPassphrase } from './keybag.ts';
import { BackupError } from './problem.ts';

const block = 16;
export const pieceSize = 4 * 1024 * 1024;
const zero = new Uint8Array(block);

export type ClassKeys = {
  readonly keys: ReadonlyMap<number, CryptoKey>;
  readonly locked: readonly number[];
};

async function derive(
  secret: Uint8Array,
  salt: Uint8Array,
  rounds: number,
  hash: 'SHA-1' | 'SHA-256',
): Promise<Uint8Array<ArrayBuffer>> {
  const copy = plain(secret);
  try {
    const base = await crypto.subtle.importKey('raw', copy, 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', hash, salt: plain(salt), iterations: rounds },
      base,
      256,
    );
    return new Uint8Array(bits);
  } finally {
    copy.fill(0);
  }
}

/** Turns the password into the key that wraps the class keys. The password bytes are wiped when it is done. */
export async function passwordKey(password: Uint8Array, bag: Keybag): Promise<CryptoKey> {
  let first: Uint8Array<ArrayBuffer> | undefined;
  let second: Uint8Array<ArrayBuffer> | undefined;
  try {
    const start =
      bag.firstRounds !== undefined && bag.firstSalt !== undefined
        ? await derive(password, bag.firstSalt, bag.firstRounds, 'SHA-256')
        : plain(password);
    first = start;
    second = await derive(start, bag.salt, bag.rounds, 'SHA-1');
    return await crypto.subtle.importKey('raw', second, 'AES-KW', false, ['unwrapKey']);
  } finally {
    password.fill(0);
    first?.fill(0);
    second?.fill(0);
  }
}

/** Opens the class keys with the password key. A password that is wrong opens none of them. */
export async function classKeys(bag: Keybag, wrapping: CryptoKey): Promise<ClassKeys> {
  const keys = new Map<number, CryptoKey>();
  const locked: number[] = [];
  for (const [number, entry] of bag.classes) {
    if (!usesPassphrase(entry) || entry.wrapped === undefined) {
      locked.push(number);
      continue;
    }
    try {
      keys.set(
        number,
        await crypto.subtle.unwrapKey(
          'raw',
          plain(entry.wrapped),
          wrapping,
          'AES-KW',
          'AES-KW',
          false,
          ['unwrapKey'],
        ),
      );
    } catch {
      locked.push(number);
    }
  }
  if (keys.size === 0) {
    throw new BackupError('wrong-password', 'The password does not open this backup.');
  }
  return { keys, locked };
}

/** Opens the key of one file. It fails when the key was wrapped for a class that stayed closed or was damaged. */
export async function fileKey(wrapped: Uint8Array, wrapping: CryptoKey): Promise<CryptoKey> {
  return crypto.subtle.unwrapKey('raw', plain(wrapped), wrapping, 'AES-KW', 'AES-CBC', false, [
    'encrypt',
    'decrypt',
  ]);
}

function damaged(what: string): never {
  throw new BackupError('damaged', what);
}

async function read(file: Blob, from: number, to: number): Promise<Uint8Array<ArrayBuffer>> {
  const bytes = new Uint8Array(await file.slice(from, to).arrayBuffer());
  if (bytes.length !== to - from) {
    damaged('The file changed while it was read.');
  }
  return bytes;
}

/** WebCrypto always removes padding, so each piece gets one more block that is valid padding behind it. */
async function pieceOf(
  cipher: Uint8Array<ArrayBuffer>,
  iv: Uint8Array<ArrayBuffer>,
  key: CryptoKey,
): Promise<Uint8Array<ArrayBuffer>> {
  const last = cipher.slice(cipher.length - block);
  const padding = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-CBC', iv: last }, key, new Uint8Array(0)),
  );
  const joined = new Uint8Array(cipher.length + block);
  joined.set(cipher);
  joined.set(padding, cipher.length);
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, key, joined));
}

/** The number of bytes the file holds once its padding is gone. Checks the padding before anything is read out. */
export async function plainSize(file: Blob, key: CryptoKey): Promise<number> {
  if (file.size === 0) {
    return 0;
  }
  if (file.size % block !== 0) {
    damaged('The file has a size that no encrypted file has.');
  }
  const tail = await read(file, Math.max(0, file.size - 2 * block), file.size);
  const iv = tail.length > block ? tail.slice(0, block) : zero.slice();
  const last = await pieceOf(tail.slice(tail.length - block), iv, key);
  const padding = last[block - 1] ?? 0;
  const ok =
    padding >= 1 &&
    padding <= block &&
    last.subarray(block - padding).every((byte) => byte === padding);
  return ok
    ? file.size - padding
    : damaged('The end of the file does not decrypt, so the key or the file is wrong.');
}

/** Decrypts a file piece by piece, so memory stays the size of one piece however large the file is. */
export async function* decrypted(
  file: Blob,
  key: CryptoKey,
  size: number,
): AsyncGenerator<Uint8Array<ArrayBuffer>> {
  let iv = zero.slice();
  let sent = 0;
  for (let offset = 0; offset < file.size && sent < size; offset += pieceSize) {
    const cipher = await read(file, offset, Math.min(offset + pieceSize, file.size));
    const piece = await pieceOf(cipher, iv, key);
    iv = cipher.slice(cipher.length - block);
    const part = piece.subarray(0, Math.min(piece.length, size - sent));
    sent += part.length;
    yield part.length === piece.length ? piece : part.slice();
  }
}

export async function wholeFile(
  file: Blob,
  key: CryptoKey,
  size: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const out = new Uint8Array(size);
  let at = 0;
  for await (const piece of decrypted(file, key, size)) {
    out.set(piece, at);
    at += piece.length;
  }
  return out;
}
