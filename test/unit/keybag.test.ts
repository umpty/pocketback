import { expect, test } from 'vitest';
import { classKeys, passwordKey } from '../../src/cipher.ts';
import { readKeybag } from '../../src/keybag.ts';
import { dictionary, parsePlist } from '../../src/plist.ts';
import { BackupError } from '../../src/problem.ts';
import { bytesOf, make, secret } from './support.ts';

async function bagOf(options: Parameters<typeof make>[0] = {}): Promise<Uint8Array> {
  const folder = await make(options);
  const plist = dictionary(parsePlist(folder.get('Manifest.plist') ?? new Uint8Array()));
  const bag = plist.get('BackupKeyBag');
  if (!(bag instanceof Uint8Array)) {
    throw new Error('no key list');
  }
  return bag;
}

function reason(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    return error instanceof BackupError ? error.reason : 'other';
  }
  return undefined;
}

test('the key list gives its rounds and its classes', async () => {
  const bag = readKeybag(await bagOf({ first: 1234, second: 56 }));
  expect(bag.firstRounds).toBe(1234);
  expect(bag.rounds).toBe(56);
  expect(bag.version).toBe(4);
  expect([...bag.classes.keys()]).toContain(3);
});

test('a count above 20 million is refused before any work is done', async () => {
  expect(reason(() => readKeybag(new Uint8Array()))).toBe('damaged');
  expect(reason(() => readKeybag(Uint8Array.of(1, 2, 3)))).toBe('damaged');
  expect(reason(() => readKeybag(new Uint8Array()))).toBe('damaged');
  const over = await bagOf({ claimedFirst: 20_000_001 });
  expect(reason(() => readKeybag(over))).toBe('unsafe');
  const zero = await bagOf({ claimedFirst: 0 });
  expect(reason(() => readKeybag(zero))).toBe('unsafe');
  const slow = await bagOf({ claimedSecond: 1_000_001 });
  expect(reason(() => readKeybag(slow))).toBe('unsafe');
  const edge = await bagOf({ claimedFirst: 20_000_000, claimedSecond: 1_000_000 });
  expect(reason(() => readKeybag(edge))).toBeUndefined();
});

test('an unknown version of the key list is named as such', async () => {
  expect(reason(() => readKeybag(new Uint8Array()))).toBe('damaged');
  const bag = await bagOf({ keybagVersion: 9 });
  expect(reason(() => readKeybag(bag))).toBe('unknown-version');
});

test('the right password opens the class keys and a wrong one opens none', async () => {
  const bag = readKeybag(await bagOf());
  const good = await classKeys(bag, await passwordKey(bytesOf(secret), bag));
  expect(good.keys.size).toBe(9);
  expect(good.locked).toEqual([6]);
  await expect(classKeys(bag, await passwordKey(bytesOf('wrong'), bag))).rejects.toMatchObject({
    reason: 'wrong-password',
  });
});

test('the password bytes are wiped after use', async () => {
  const bag = readKeybag(await bagOf());
  const password = bytesOf(secret);
  await passwordKey(password, bag);
  expect(password.every((byte) => byte === 0)).toBe(true);
});

test('a backup of an old iOS with one round of keys opens', async () => {
  const bag = readKeybag(await bagOf({ oldKeys: true }));
  expect(bag.firstRounds).toBeUndefined();
  const keys = await classKeys(bag, await passwordKey(bytesOf(secret), bag));
  expect(keys.keys.size).toBeGreaterThan(0);
});
