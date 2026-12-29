import { joined } from './bytes.ts';
import { BackupError } from './problem.ts';

const largestNote = 20 * 1024 * 1024;

export async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([Uint8Array.from(bytes)])
    .stream()
    .pipeThrough(new DecompressionStream('gzip'));
  const reader = stream.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    total += value.length;
    if (total > largestNote) {
      await reader.cancel();
      throw new BackupError('too-large', 'A note is larger than 20 MB when unpacked.');
    }
    parts.push(value);
  }
  return joined(parts);
}

type Field = { readonly number: number; readonly data: Uint8Array | undefined };

function* fields(bytes: Uint8Array): Generator<Field> {
  let at = 0;
  const varint = (): number => {
    let value = 0;
    for (let shift = 0; shift < 49; shift += 7) {
      const byte = bytes[at];
      at += 1;
      if (byte === undefined) {
        throw new BackupError('damaged', 'A note is damaged.');
      }
      value += (byte & 127) * 2 ** shift;
      if ((byte & 128) === 0) {
        return value;
      }
    }
    throw new BackupError('damaged', 'A note is damaged.');
  };
  while (at < bytes.length) {
    const key = varint();
    const kind = key & 7;
    if (kind === 0) {
      varint();
      yield { number: Math.floor(key / 8), data: undefined };
    } else if (kind === 2) {
      const length = varint();
      if (at + length > bytes.length) {
        throw new BackupError('damaged', 'A note is damaged.');
      }
      yield { number: Math.floor(key / 8), data: bytes.subarray(at, at + length) };
      at += length;
    } else if (kind === 1) {
      at += 8;
    } else if (kind === 5) {
      at += 4;
    } else {
      throw new BackupError('damaged', 'A note is damaged.');
    }
  }
}

function inner(bytes: Uint8Array, number: number): Uint8Array | undefined {
  for (const field of fields(bytes)) {
    if (field.number === number && field.data !== undefined) {
      return field.data;
    }
  }
  return undefined;
}

/** The text of a note: the document holds the note, and the note holds the text. */
export function noteText(body: Uint8Array): string {
  const document = inner(body, 2);
  const note = document === undefined ? undefined : inner(document, 3);
  const content = note === undefined ? undefined : inner(note, 2);
  if (content === undefined) {
    throw new BackupError('damaged', 'A note has a form that this page does not read.');
  }
  return new TextDecoder().decode(content);
}
