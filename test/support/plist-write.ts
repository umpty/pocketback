import { joined } from '../../src/bytes.ts';
import { Uid, type Value } from '../../src/plist.ts';

const appleEpoch = Date.UTC(2001, 0, 1);

function integer(value: number): Uint8Array {
  const size = value < 256 ? 1 : value < 65536 ? 2 : value < 2 ** 32 ? 4 : 8;
  const out = new Uint8Array(1 + size);
  out[0] = 0x10 | Math.log2(size);
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setBigUint64(0, BigInt(value));
  out.set(bytes.subarray(8 - size), 1);
  return out;
}

function header(kind: number, length: number): Uint8Array {
  return length < 15
    ? Uint8Array.of((kind << 4) | length)
    : joined([Uint8Array.of((kind << 4) | 0xf), integer(length)]);
}

/** Writes a binary property list, the way the iPhone writes the records of its backups. */
export function binaryPlist(top: Value): Uint8Array<ArrayBuffer> {
  const objects: Value[] = [];
  const bodies: Uint8Array[] = [];
  const refs = new Map<Value, number>();
  const place = (value: Value): number => {
    const found = refs.get(value);
    if (found !== undefined && typeof value === 'object') {
      return found;
    }
    const index = objects.length;
    objects.push(value);
    bodies.push(new Uint8Array(0));
    if (typeof value === 'object') {
      refs.set(value, index);
    }
    return index;
  };
  const pending: number[] = [place(top)];
  const children = new Map<number, number[]>();
  while (pending.length > 0) {
    const index = pending.pop() ?? 0;
    const value = objects[index];
    if (Array.isArray(value)) {
      const list = value.map(place);
      children.set(index, list);
      pending.push(...list);
    } else if (value instanceof Map) {
      const keys = [...value.keys()].map(place);
      const values = [...value.values()].map(place);
      children.set(index, [...keys, ...values]);
      pending.push(...keys, ...values);
    }
  }
  const size = objects.length < 256 ? 1 : objects.length < 65536 ? 2 : 4;
  const ref = (index: number): Uint8Array => {
    const out = new Uint8Array(size);
    for (let at = 0; at < size; at += 1) {
      out[size - 1 - at] = (index >> (8 * at)) & 0xff;
    }
    return out;
  };
  objects.forEach((value, index) => {
    if (value === null) {
      bodies[index] = Uint8Array.of(0);
    } else if (typeof value === 'boolean') {
      bodies[index] = Uint8Array.of(value ? 9 : 8);
    } else if (typeof value === 'number') {
      bodies[index] = integer(value);
    } else if (typeof value === 'string') {
      const ascii = [...value].every((character) => character.charCodeAt(0) < 128);
      const data = ascii ? new TextEncoder().encode(value) : utf16(value);
      bodies[index] = joined([header(ascii ? 5 : 6, ascii ? data.length : data.length / 2), data]);
    } else if (value instanceof Uint8Array) {
      bodies[index] = joined([header(4, value.length), value]);
    } else if (value instanceof Date) {
      const out = new Uint8Array(9);
      out[0] = 0x33;
      new DataView(out.buffer).setFloat64(1, (value.getTime() - appleEpoch) / 1000);
      bodies[index] = out;
    } else if (value instanceof Uid) {
      bodies[index] = Uint8Array.of(0x80, value.index);
    } else if (Array.isArray(value)) {
      bodies[index] = joined([header(0xa, value.length), ...(children.get(index) ?? []).map(ref)]);
    } else if (value instanceof Map) {
      bodies[index] = joined([header(0xd, value.size), ...(children.get(index) ?? []).map(ref)]);
    }
  });
  const offsets: number[] = [];
  let at = 8;
  for (const body of bodies) {
    offsets.push(at);
    at += body.length;
  }
  const table = new Uint8Array(offsets.length * 4);
  offsets.forEach((offset, index) => {
    new DataView(table.buffer).setUint32(index * 4, offset);
  });
  const trailer = new Uint8Array(32);
  const view = new DataView(trailer.buffer);
  trailer[6] = 4;
  trailer[7] = size;
  view.setBigUint64(8, BigInt(objects.length));
  view.setBigUint64(16, 0n);
  view.setBigUint64(24, BigInt(at));
  return joined([new TextEncoder().encode('bplist00'), ...bodies, table, trailer]);
}

function utf16(value: string): Uint8Array {
  const out = new Uint8Array(value.length * 2);
  const view = new DataView(out.buffer);
  for (let index = 0; index < value.length; index += 1) {
    view.setUint16(index * 2, value.charCodeAt(index));
  }
  return out;
}

function escaped(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Writes the XML form that Info.plist has. */
export function xmlPlist(value: Value): string {
  const part = (item: Value): string => {
    if (typeof item === 'string') {
      return `<string>${escaped(item)}</string>`;
    }
    if (typeof item === 'number') {
      return Number.isInteger(item) ? `<integer>${item}</integer>` : `<real>${item}</real>`;
    }
    if (typeof item === 'boolean') {
      return item ? '<true/>' : '<false/>';
    }
    if (item instanceof Date) {
      return `<date>${item.toISOString().replace('.000Z', 'Z')}</date>`;
    }
    if (item instanceof Uint8Array) {
      return `<data>${btoa(String.fromCharCode(...item))}</data>`;
    }
    if (Array.isArray(item)) {
      return `<array>${item.map(part).join('')}</array>`;
    }
    if (item instanceof Map) {
      return `<dict>${[...item].map(([key, entry]) => `<key>${escaped(key)}</key>${part(entry)}`).join('')}</dict>`;
    }
    return '<string></string>';
  };
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n${part(value)}\n</plist>\n`;
}
