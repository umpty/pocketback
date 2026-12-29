import { text, view } from './bytes.ts';
import { BackupError } from './problem.ts';

export class Uid {
  readonly index: number;

  constructor(index: number) {
    this.index = index;
  }
}

export type Value =
  | null
  | boolean
  | number
  | string
  | Uint8Array
  | Date
  | Uid
  | readonly Value[]
  | ReadonlyMap<string, Value>;

const maxDepth = 64;
const appleEpoch = Date.UTC(2001, 0, 1);
const trailerSize = 32;

function bad(what: string): never {
  throw new BackupError('damaged', `A property list is damaged: ${what}.`);
}

function unsigned(bytes: Uint8Array, at: number, size: number): number {
  if (at < 0 || at + size > bytes.length) {
    bad('it ends too early');
  }
  const data = view(bytes);
  if (size === 1) {
    return data.getUint8(at);
  }
  if (size === 2) {
    return data.getUint16(at);
  }
  if (size === 4) {
    return data.getUint32(at);
  }
  const high = data.getUint32(at + size - 8);
  const low = data.getUint32(at + size - 4);
  if (
    high > 0x1fffff ||
    (size > 8 && bytes.subarray(at, at + size - 8).some((byte) => byte !== 0))
  ) {
    bad('a number is too large');
  }
  return high * 2 ** 32 + low;
}

type Reader = { visits: number };

class Binary {
  readonly bytes: Uint8Array;
  readonly refSize: number;
  readonly offsets: readonly number[];
  readonly limit: Reader = { visits: 0 };

  constructor(bytes: Uint8Array, refSize: number, offsets: readonly number[]) {
    this.bytes = bytes;
    this.refSize = refSize;
    this.offsets = offsets;
  }

  length(at: number, nibble: number): { count: number; start: number } {
    if (nibble !== 0xf) {
      return { count: nibble, start: at + 1 };
    }
    const marker = this.bytes[at + 1];
    if (marker === undefined || marker >> 4 !== 1) {
      bad('a length is not a number');
    }
    const size = 2 ** (marker & 0xf);
    if (size > 8) {
      bad('a length is too large');
    }
    return { count: unsigned(this.bytes, at + 2, size), start: at + 2 + size };
  }

  object(index: number, depth: number): Value {
    this.limit.visits += 1;
    if (depth > maxDepth || this.limit.visits > this.bytes.length + 16) {
      bad('it is nested too deeply or too large');
    }
    const at = this.offsets[index];
    const marker = at === undefined ? undefined : this.bytes[at];
    if (at === undefined || marker === undefined) {
      bad('an object lies outside the file');
    }
    const kind = marker >> 4;
    const nibble = marker & 0xf;
    const data = view(this.bytes);
    switch (kind) {
      case 0:
        return nibble === 8 ? false : nibble === 9 ? true : null;
      case 1: {
        const size = 2 ** nibble;
        if (size > 16) {
          bad('a number is too large');
        }
        if (size === 8 && at + 9 <= this.bytes.length) {
          const value = data.getBigInt64(at + 1);
          if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER)) {
            bad('a number is too large');
          }
          return Number(value);
        }
        return unsigned(this.bytes, at + 1, size);
      }
      case 2:
        if (at + 1 + 2 ** nibble > this.bytes.length) {
          bad('it ends too early');
        }
        return nibble === 2
          ? data.getFloat32(at + 1)
          : nibble === 3
            ? data.getFloat64(at + 1)
            : bad('a number has an unknown size');
      case 3:
        if (at + 9 > this.bytes.length) {
          bad('it ends too early');
        }
        return new Date(appleEpoch + data.getFloat64(at + 1) * 1000);
      case 4:
      case 5:
      case 6: {
        const { count, start } = this.length(at, nibble);
        const size = kind === 6 ? count * 2 : count;
        if (start + size > this.bytes.length) {
          bad('a value runs past the end');
        }
        const raw = this.bytes.slice(start, start + size);
        if (kind === 4) {
          return raw;
        }
        if (kind === 5) {
          return String.fromCharCode(...raw);
        }
        return new TextDecoder('utf-16be').decode(raw);
      }
      case 8:
        return new Uid(unsigned(this.bytes, at + 1, nibble + 1));
      case 0xa:
      case 0xc: {
        const { count, start } = this.length(at, nibble);
        if (start + count * this.refSize > this.bytes.length) {
          bad('a list runs past the end');
        }
        return Array.from({ length: count }, (_, position) =>
          this.object(
            unsigned(this.bytes, start + position * this.refSize, this.refSize),
            depth + 1,
          ),
        );
      }
      case 0xd: {
        const { count, start } = this.length(at, nibble);
        if (start + count * this.refSize * 2 > this.bytes.length) {
          bad('a dictionary runs past the end');
        }
        const map = new Map<string, Value>();
        for (let position = 0; position < count; position += 1) {
          const key = this.object(
            unsigned(this.bytes, start + position * this.refSize, this.refSize),
            depth + 1,
          );
          const entry = unsigned(
            this.bytes,
            start + (count + position) * this.refSize,
            this.refSize,
          );
          if (typeof key !== 'string') {
            bad('a key is not text');
          }
          map.set(key, this.object(entry, depth + 1));
        }
        return map;
      }
      default:
        return bad('an object has an unknown type');
    }
  }
}

function parseBinary(bytes: Uint8Array): Value {
  if (bytes.length < 8 + trailerSize) {
    bad('it is too short');
  }
  const trailer = bytes.length - trailerSize;
  const offsetSize = bytes[trailer + 6] ?? 0;
  const refSize = bytes[trailer + 7] ?? 0;
  if (offsetSize < 1 || offsetSize > 8 || refSize < 1 || refSize > 8) {
    bad('its sizes are not valid');
  }
  const count = unsigned(bytes, trailer + 8, 8);
  const top = unsigned(bytes, trailer + 16, 8);
  const table = unsigned(bytes, trailer + 24, 8);
  if (count < 1 || count > bytes.length || top >= count || table + count * offsetSize > trailer) {
    bad('its table does not fit');
  }
  const offsets = Array.from({ length: count }, (_, index) =>
    unsigned(bytes, table + index * offsetSize, offsetSize),
  );
  return new Binary(bytes, refSize, offsets).object(top, 0);
}

const entities: Readonly<Record<string, string>> = {
  lt: '<',
  gt: '>',
  amp: '&',
  quot: '"',
  apos: "'",
};

function unescaped(raw: string): string {
  return raw.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-z]+);/g, (whole, name: string) => {
    if (name.startsWith('#')) {
      const code =
        name[1] === 'x' ? Number.parseInt(name.slice(2), 16) : Number.parseInt(name.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return entities[name] ?? whole;
  });
}

type Token = { readonly name: string; readonly close: boolean; readonly empty: boolean };

class Xml {
  readonly source: string;
  at = 0;
  visits = 0;

  constructor(source: string) {
    this.source = source;
  }

  tag(): Token | undefined {
    for (;;) {
      const open = this.source.indexOf('<', this.at);
      if (open < 0) {
        return undefined;
      }
      const skip = ['<?', '<!--', '<!'].find((start) => this.source.startsWith(start, open));
      const end = skip === '<!--' ? '-->' : skip === '<!' ? '>' : skip === '<?' ? '?>' : '>';
      const close = this.source.indexOf(end, open + 1);
      if (close < 0) {
        bad('a tag is not closed');
      }
      const inner = this.source.slice(open + 1, close);
      this.at = close + end.length;
      if (skip === undefined) {
        const name = /^\/?\s*([A-Za-z]+)/.exec(inner)?.[1] ?? bad('a tag has no name');
        return { name, close: inner.startsWith('/'), empty: inner.endsWith('/') };
      }
    }
  }

  content(name: string): string {
    const close = this.source.indexOf(`</${name}>`, this.at);
    if (close < 0) {
      bad(`a ${name} is not closed`);
    }
    const raw = this.source.slice(this.at, close);
    this.at = close + name.length + 3;
    return raw;
  }

  value(token: Token, depth: number): Value {
    this.visits += 1;
    if (depth > maxDepth || this.visits > this.source.length + 16) {
      bad('it is nested too deeply or too large');
    }
    const { name } = token;
    if (token.close) {
      bad('a value is missing');
    }
    switch (name) {
      case 'true':
        return true;
      case 'false':
        return false;
      case 'string':
        return token.empty ? '' : unescaped(this.content(name));
      case 'integer': {
        const number = Number(unescaped(this.content(name)).trim());
        return Number.isSafeInteger(number) ? number : bad('a number is not valid');
      }
      case 'real': {
        const number = Number(unescaped(this.content(name)).trim());
        return Number.isNaN(number) ? bad('a number is not valid') : number;
      }
      case 'date': {
        const date = new Date(unescaped(this.content(name)).trim());
        return Number.isNaN(date.getTime()) ? bad('a date is not valid') : date;
      }
      case 'data': {
        try {
          return Uint8Array.from(atob(this.content(name).replace(/\s+/g, '')), (char) =>
            char.charCodeAt(0),
          );
        } catch (error) {
          throw new BackupError('damaged', 'A property list is damaged: data is not valid.', {
            cause: error,
          });
        }
      }
      case 'array': {
        const list: Value[] = [];
        for (;;) {
          const next = token.empty ? undefined : this.tag();
          if (next === undefined || next.close) {
            return list;
          }
          list.push(this.value(next, depth + 1));
        }
      }
      case 'dict': {
        const map = new Map<string, Value>();
        for (;;) {
          const next = token.empty ? undefined : this.tag();
          if (next === undefined || next.close) {
            return map;
          }
          if (next.name !== 'key') {
            bad('a key is missing');
          }
          const key = unescaped(this.content('key'));
          const entry = this.tag() ?? bad('a value is missing');
          map.set(key, this.value(entry, depth + 1));
        }
      }
      default:
        return bad(`it has an unknown element ${name}`);
    }
  }
}

function parseXml(source: string): Value {
  const reader = new Xml(source);
  const first = reader.tag();
  if (first?.name !== 'plist') {
    bad('it is not a property list');
  }
  const inner = reader.tag() ?? bad('it is empty');
  return reader.value(inner, 0);
}

/** Reads a binary or an XML property list. A file that is neither is reported as damaged. */
export function parsePlist(bytes: Uint8Array): Value {
  const signature = text(bytes.subarray(0, 8));
  if (signature === 'bplist00') {
    return parseBinary(bytes);
  }
  return parseXml(text(bytes));
}

export function dictionary(value: Value | undefined): ReadonlyMap<string, Value> {
  return value instanceof Map ? value : bad('a dictionary was expected');
}
