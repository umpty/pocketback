import { view } from '../../src/bytes.ts';

function sums(data: DataView, from: number, to: number, start: [number, number]): [number, number] {
  let [first, second] = start;
  for (let at = from; at + 8 <= to; at += 8) {
    first = (first + data.getUint32(at, true) + second) >>> 0;
    second = (second + data.getUint32(at + 4, true) + first) >>> 0;
  }
  return [first, second];
}

/** A write ahead log that turns `older` into `newer`, with one transaction that holds every changed page. */
export function makeWal(older: Uint8Array, newer: Uint8Array): Uint8Array {
  const raw = view(newer).getUint16(16);
  const pageSize = raw === 1 ? 65536 : raw;
  const pages = newer.length / pageSize;
  const changed: number[] = [];
  for (let page = 0; page < pages; page += 1) {
    const from = page * pageSize;
    const same =
      from + pageSize <= older.length &&
      newer.subarray(from, from + pageSize).every((byte, at) => byte === older[from + at]);
    if (!same) {
      changed.push(page);
    }
  }
  const out = new Uint8Array(32 + changed.length * (24 + pageSize));
  const data = new DataView(out.buffer);
  data.setUint32(0, 0x377f0682);
  data.setUint32(4, 3007000);
  data.setUint32(8, pageSize);
  data.setUint32(16, 0x11223344);
  data.setUint32(20, 0x55667788);
  let running = sums(data, 0, 24, [0, 0]);
  data.setUint32(24, running[0]);
  data.setUint32(28, running[1]);
  changed.forEach((page, index) => {
    const at = 32 + index * (24 + pageSize);
    data.setUint32(at, page + 1);
    data.setUint32(at + 4, index === changed.length - 1 ? pages : 0);
    data.setUint32(at + 8, 0x11223344);
    data.setUint32(at + 12, 0x55667788);
    out.set(newer.subarray(page * pageSize, (page + 1) * pageSize), at + 24);
    running = sums(data, at, at + 8, running);
    running = sums(data, at + 24, at + 24 + pageSize, running);
    data.setUint32(at + 16, running[0]);
    data.setUint32(at + 20, running[1]);
  });
  return out;
}
