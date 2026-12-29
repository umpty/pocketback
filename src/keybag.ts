import { text, view } from './bytes.ts';
import { BackupError } from './problem.ts';

const maxFirstRounds = 20_000_000;
const maxSecondRounds = 1_000_000;
const knownVersions: readonly number[] = [3, 4];
const wrapsPassphrase = 2;

export type ClassEntry = { readonly wrap: number; readonly wrapped: Uint8Array | undefined };

export type Keybag = {
  readonly version: number;
  readonly type: number;
  readonly salt: Uint8Array;
  readonly rounds: number;
  readonly firstSalt: Uint8Array | undefined;
  readonly firstRounds: number | undefined;
  readonly classes: ReadonlyMap<number, ClassEntry>;
};

function damaged(what: string): never {
  throw new BackupError('damaged', `The key list of the backup is damaged: ${what}.`);
}

type Tag = { readonly name: string; readonly data: Uint8Array };

function tags(bytes: Uint8Array): Tag[] {
  const found: Tag[] = [];
  let at = 0;
  while (at < bytes.length) {
    if (at + 8 > bytes.length) {
      damaged('it ends in the middle of an entry');
    }
    const length = view(bytes).getUint32(at + 4);
    if (at + 8 + length > bytes.length) {
      damaged('an entry runs past the end');
    }
    found.push({
      name: text(bytes.subarray(at, at + 4)),
      data: bytes.slice(at + 8, at + 8 + length),
    });
    at += 8 + length;
  }
  return found;
}

function number(tag: Tag): number {
  return tag.data.length === 4
    ? view(tag.data).getUint32(0)
    : damaged(`${tag.name} is not a number`);
}

function limited(value: number, name: string, most: number): number {
  if (value < 1 || value > most) {
    throw new BackupError(
      'unsafe',
      `The backup asks for ${value.toLocaleString('en')} ${name} rounds, more than the ${most.toLocaleString('en')} allowed. It was not opened.`,
    );
  }
  return value;
}

/** Reads the key list from Manifest.plist. The numbers that decide how long opening takes are checked here. */
export function readKeybag(bytes: Uint8Array): Keybag {
  const attributes = new Map<string, Tag>();
  const classes = new Map<number, ClassEntry>();
  let current:
    | { wrap: number; wrapped: Uint8Array | undefined; number: number | undefined }
    | undefined;
  let uuids = 0;
  const finish = (): void => {
    if (current !== undefined) {
      if (current.number === undefined) {
        damaged('a protection class has no number');
      }
      classes.set(current.number, { wrap: current.wrap, wrapped: current.wrapped });
    }
  };
  for (const tag of tags(bytes)) {
    if (tag.name === 'UUID') {
      uuids += 1;
      if (uuids > 1) {
        finish();
        current = { wrap: 0, wrapped: undefined, number: undefined };
      } else {
        attributes.set(tag.name, tag);
      }
    } else if (current === undefined) {
      attributes.set(tag.name, tag);
    } else if (tag.name === 'CLAS') {
      current.number = number(tag);
    } else if (tag.name === 'WRAP') {
      current.wrap = number(tag);
    } else if (tag.name === 'WPKY') {
      current.wrapped = tag.data;
    }
  }
  finish();
  const need = (name: string): Tag => attributes.get(name) ?? damaged(`${name} is missing`);
  const version = number(need('VERS'));
  if (!knownVersions.includes(version)) {
    throw new BackupError(
      'unknown-version',
      `The key list of this backup has version ${version}, which this page does not know. Nothing was opened.`,
    );
  }
  const type = number(need('TYPE'));
  if (type !== 1) {
    damaged('it is not the key list of a backup');
  }
  const firstRounds = attributes.has('DPIC') ? number(need('DPIC')) : undefined;
  return {
    version,
    type,
    salt: need('SALT').data,
    rounds: limited(number(need('ITER')), 'second', maxSecondRounds),
    firstSalt: attributes.get('DPSL')?.data,
    firstRounds:
      firstRounds === undefined ? undefined : limited(firstRounds, 'first', maxFirstRounds),
    classes,
  };
}

export function usesPassphrase(entry: ClassEntry): boolean {
  return (entry.wrap & wrapsPassphrase) !== 0 && entry.wrapped !== undefined;
}
