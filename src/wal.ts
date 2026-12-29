import { largestDatabase, view } from './bytes.ts';
import { BackupError } from './problem.ts';

const headerSize = 32;
const frameHeader = 24;
const magicLittle = 0x377f0682;
const magicBig = 0x377f0683;

type Sums = { first: number; second: number };

function checksum(data: DataView, from: number, to: number, little: boolean, start: Sums): Sums {
  let { first, second } = start;
  for (let at = from; at + 8 <= to; at += 8) {
    first = (first + data.getUint32(at, little) + second) >>> 0;
    second = (second + data.getUint32(at + 4, little) + first) >>> 0;
  }
  return { first, second };
}

function pageSizeOf(image: Uint8Array): number {
  const raw = image.length < 18 ? 0 : view(image).getUint16(16);
  return raw === 1 ? 65536 : raw;
}

/** Applies the committed frames of a write ahead log to a copy of the database, the way SQLite reads them. */
export function mergeWal(
  image: Uint8Array,
  log: Uint8Array,
  largest = largestDatabase,
): { image: Uint8Array; frames: number } {
  const data = view(log);
  const magic = log.length >= headerSize ? data.getUint32(0) : 0;
  if (magic !== magicLittle && magic !== magicBig) {
    throw new BackupError(
      'damaged',
      'A database in the backup has a log that cannot be read, so its newest rows would be missing.',
    );
  }
  const little = magic === magicLittle;
  const pageSize = data.getUint32(8);
  if (pageSize !== pageSizeOf(image) || pageSize < 512) {
    throw new BackupError(
      'damaged',
      'A database in the backup has a log of another page size, so its newest rows would be missing.',
    );
  }
  const salts = [data.getUint32(16), data.getUint32(20)];
  let sums = checksum(data, 0, 24, little, { first: 0, second: 0 });
  if (sums.first !== data.getUint32(24) || sums.second !== data.getUint32(28)) {
    throw new BackupError(
      'damaged',
      'A database in the backup has a damaged log, so its newest rows would be missing.',
    );
  }
  const frameSize = frameHeader + pageSize;
  const pending = new Map<number, number>();
  const applied = new Map<number, number>();
  let pages = 0;
  let committed = 0;
  for (let at = headerSize; at + frameSize <= log.length; at += frameSize) {
    sums = checksum(data, at, at + 8, little, sums);
    sums = checksum(data, at + frameHeader, at + frameSize, little, sums);
    const valid =
      data.getUint32(at + 8) === salts[0] &&
      data.getUint32(at + 12) === salts[1] &&
      sums.first === data.getUint32(at + 16) &&
      sums.second === data.getUint32(at + 20);
    if (!valid) {
      break;
    }
    pending.set(data.getUint32(at), at + frameHeader);
    const size = data.getUint32(at + 4);
    if (size !== 0) {
      for (const [page, place] of pending) {
        applied.set(page, place);
      }
      pending.clear();
      pages = size;
      committed += 1;
    }
  }
  if (committed === 0) {
    return { image, frames: 0 };
  }
  if (pages * pageSize > largest) {
    throw new BackupError(
      'too-large',
      'A database in the backup is larger than 1 GB, which this page cannot hold in memory.',
    );
  }
  const merged = new Uint8Array(pages * pageSize);
  merged.set(image.subarray(0, Math.min(image.length, merged.length)));
  for (const [page, place] of applied) {
    if (page >= 1 && page <= pages) {
      merged.set(log.subarray(place, place + pageSize), (page - 1) * pageSize);
    }
  }
  merged[18] = 1;
  merged[19] = 1;
  return { image: merged, frames: applied.size };
}
