import { joined } from './bytes.ts';

export type ZipEntry = {
  readonly name: string;
  readonly mtime: number | null;
  readonly size: number;
  readonly chunks: AsyncIterable<Uint8Array>;
};

const limit32 = 0xffffffff;
const limit16 = 0xffff;
const table = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) {
    value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
  }
  return value >>> 0;
});

export function crc32(bytes: Uint8Array, start = 0): number {
  let value = ~start;
  for (const byte of bytes) {
    value = (value >>> 8) ^ (table[(value ^ byte) & 0xff] ?? 0);
  }
  return ~value >>> 0;
}

function dosTime(seconds: number | null): { date: number; time: number } {
  const moment = new Date((seconds ?? 315_532_800) * 1000);
  const year = Math.min(2107, Math.max(1980, moment.getUTCFullYear()));
  return {
    date: ((year - 1980) << 9) | ((moment.getUTCMonth() + 1) << 5) | moment.getUTCDate(),
    time:
      (moment.getUTCHours() << 11) | (moment.getUTCMinutes() << 5) | (moment.getUTCSeconds() >> 1),
  };
}

class Writer {
  readonly parts: number[] = [];

  u8(value: number): this {
    this.parts.push(value & 0xff);
    return this;
  }

  u16(value: number): this {
    return this.u8(value).u8(value >>> 8);
  }

  u32(value: number): this {
    return this.u16(value & 0xffff).u16(Math.floor(value / 65536) & 0xffff);
  }

  u64(value: number): this {
    return this.u32(value % 2 ** 32).u32(Math.floor(value / 2 ** 32));
  }

  bytes(): Uint8Array {
    return Uint8Array.from(this.parts);
  }
}

type Done = {
  readonly name: Uint8Array;
  readonly crc: number;
  readonly size: number;
  readonly offset: number;
  readonly big: boolean;
  readonly stamp: { date: number; time: number };
};

/** Writes a zip archive without compression, entry by entry, so memory stays the size of one piece. */
export async function* zip(entries: AsyncIterable<ZipEntry>): AsyncGenerator<Uint8Array> {
  const encoder = new TextEncoder();
  const done: Done[] = [];
  let offset = 0;
  for await (const entry of entries) {
    const name = encoder.encode(entry.name);
    const big = entry.size >= limit32 || offset >= limit32;
    const stamp = dosTime(entry.mtime);
    const head = new Writer()
      .u32(0x04034b50)
      .u16(big ? 45 : 20)
      .u16(0x0808)
      .u16(0)
      .u16(stamp.time)
      .u16(stamp.date)
      .u32(0);
    head
      .u32(big ? limit32 : 0)
      .u32(big ? limit32 : 0)
      .u16(name.length)
      .u16(big ? 20 : 0);
    const local = joined([
      head.bytes(),
      name,
      big ? new Writer().u16(1).u16(16).u64(0).u64(0).bytes() : new Uint8Array(0),
    ]);
    yield local;
    offset += local.length;
    let crc = 0;
    let size = 0;
    for await (const chunk of entry.chunks) {
      crc = crc32(chunk, crc);
      size += chunk.length;
      yield chunk;
    }
    const tail = big
      ? new Writer().u32(0x08074b50).u32(crc).u64(size).u64(size).bytes()
      : new Writer().u32(0x08074b50).u32(crc).u32(size).u32(size).bytes();
    yield tail;
    done.push({ name, crc, size, offset: offset - local.length, big, stamp });
    offset += size + tail.length;
  }
  const directory: Uint8Array[] = [];
  for (const item of done) {
    const sizes = item.big;
    const placed = item.offset >= limit32;
    const extra = new Writer();
    if (sizes || placed) {
      extra.u16(1).u16((sizes ? 16 : 0) + (placed ? 8 : 0));
      if (sizes) {
        extra.u64(item.size).u64(item.size);
      }
      if (placed) {
        extra.u64(item.offset);
      }
    }
    const extraBytes = extra.bytes();
    const head = new Writer()
      .u32(0x02014b50)
      .u16(45)
      .u16(sizes || placed ? 45 : 20)
      .u16(0x0808)
      .u16(0)
      .u16(item.stamp.time)
      .u16(item.stamp.date)
      .u32(item.crc);
    head
      .u32(sizes ? limit32 : item.size)
      .u32(sizes ? limit32 : item.size)
      .u16(item.name.length)
      .u16(extraBytes.length)
      .u16(0)
      .u16(0)
      .u16(0)
      .u32(0);
    head.u32(placed ? limit32 : item.offset);
    directory.push(head.bytes(), item.name, extraBytes);
  }
  const listing = joined(directory);
  yield listing;
  const many = done.length >= limit16 || offset >= limit32 || listing.length >= limit32;
  if (many) {
    const end = offset + listing.length;
    yield new Writer()
      .u32(0x06064b50)
      .u64(44)
      .u16(45)
      .u16(45)
      .u32(0)
      .u32(0)
      .u64(done.length)
      .u64(done.length)
      .u64(listing.length)
      .u64(offset)
      .bytes();
    yield new Writer().u32(0x07064b50).u32(0).u64(end).u32(1).bytes();
  }
  yield new Writer()
    .u32(0x06054b50)
    .u16(0)
    .u16(0)
    .u16(many ? limit16 : done.length)
    .u16(many ? limit16 : done.length)
    .u32(many ? limit32 : listing.length)
    .u32(many ? limit32 : offset)
    .u16(0)
    .bytes();
}
