import { dictionary, parsePlist, Uid, type Value } from './plist.ts';
import { BackupError } from './problem.ts';

export type FileRecord = {
  readonly size: number;
  readonly mode: number;
  readonly mtime: number | undefined;
  readonly birth: number | undefined;
  readonly protectionClass: number;
  readonly wrappedKey: Uint8Array | undefined;
  readonly target: string | undefined;
};

const keyPrefix = 4;
const wrappedLength = 40;

function damaged(what: string): never {
  throw new BackupError('damaged', `A file record is damaged: ${what}.`);
}

function whole(value: Value | undefined, name: string): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : damaged(name);
}

function resolve(objects: readonly Value[], value: Value | undefined): Value | undefined {
  return value instanceof Uid ? objects[value.index] : value;
}

/** Reads the archived property list that Manifest.db keeps for each file. */
export function readRecord(bytes: Uint8Array): FileRecord {
  const top = dictionary(parsePlist(bytes));
  const objects = top.get('$objects');
  const root = dictionary(top.get('$top')).get('root');
  if (!Array.isArray(objects) || !(root instanceof Uid)) {
    return damaged('it is not an archive');
  }
  const body = dictionary(objects[root.index]);
  const keyHolder = resolve(objects, body.get('EncryptionKey'));
  const key = keyHolder === undefined ? undefined : dictionary(keyHolder).get('NS.data');
  if (key !== undefined && !(key instanceof Uint8Array)) {
    return damaged('its key is not data');
  }
  if (key !== undefined && key.length !== keyPrefix + wrappedLength) {
    return damaged('its key has the wrong length');
  }
  const target = resolve(objects, body.get('Target'));
  const mtime = body.get('LastModified');
  const birth = body.get('Birth');
  return {
    size: whole(body.get('Size'), 'its size is missing'),
    mode: whole(body.get('Mode') ?? 0, 'its mode is not a number'),
    mtime: typeof mtime === 'number' ? mtime : undefined,
    birth: typeof birth === 'number' ? birth : undefined,
    protectionClass: whole(body.get('ProtectionClass'), 'its protection class is missing'),
    wrappedKey: key?.slice(keyPrefix),
    target: typeof target === 'string' ? target : undefined,
  };
}
