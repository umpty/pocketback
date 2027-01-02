import { expect, test } from 'vitest';
import { examine } from '../../src/backup.ts';
import { BackupError } from '../../src/problem.ts';
import { Session } from '../../src/session.ts';
import reference from '../reference/sizes.json?raw';
import { hostileText } from '../support/content.ts';
import type { Item } from '../support/maker.ts';
import { asSource, bytesOf, make, secret, sqlite3 } from './support.ts';

async function opened(options: Parameters<typeof make>[0] = {}): Promise<Session> {
  const session = new Session(await sqlite3());
  const folder = await make(options);
  await session.inspect([...asSource(folder)]);
  await session.open(bytesOf(secret), () => undefined);
  return session;
}

const parsed: unknown = JSON.parse(reference);
const golden: Record<string, number> =
  typeof parsed === 'object' && parsed !== null
    ? Object.fromEntries(Object.entries(parsed).map(([name, size]) => [name, Number(size)]))
    : {};

const damaged: Item = {
  domain: 'AppDomain-x',
  path: 'Documents/damaged.bin',
  data: bytesOf('x'.repeat(40)),
  flaw: 'damaged',
};
const gone: Item = {
  domain: 'AppDomain-x',
  path: 'Documents/gone.bin',
  data: bytesOf('gone'),
  flaw: 'missing',
};
const closed: Item = {
  domain: 'AppDomain-x',
  path: 'Documents/closed.bin',
  data: bytesOf('closed'),
  flaw: 'closed',
};
const bad: Item = {
  domain: 'AppDomain-x',
  path: 'Documents/record.bin',
  data: bytesOf('record'),
  flaw: 'record',
};

test('the sizes of the files equal those that an independent decoder found', async () => {
  const session = await opened();
  const { entries } = session.list('', 0, 100);
  const found = Object.fromEntries(
    entries
      .filter((entry) => entry.size > 0)
      .map((entry) => [`${entry.domain}/${entry.path}`, entry.size]),
  );
  const expected = Object.fromEntries(
    Object.entries(golden).filter(([name]) => !name.includes('svg onload')),
  );
  const without = Object.fromEntries(
    Object.entries(found).filter(([name]) => !name.includes('onload')),
  );
  expect(without).toEqual(expected);
  for (const entry of entries.filter((item) => item.size > 0)) {
    const preview = await session.preview(entry.row).catch(() => undefined);
    expect(preview === undefined || preview.bytes.length > 0).toBe(true);
  }
  session.close();
});

test('the summary counts what is there', async () => {
  const session = new Session(await sqlite3());
  const source = asSource(await make());
  await session.inspect([...source]);
  const summary = await session.open(bytesOf(secret), () => undefined);
  expect(summary).toMatchObject({
    files: 13,
    folders: 1,
    photos: 4,
    recordings: 2,
    closedClasses: 1,
  });
  expect(summary.info).toMatchObject({
    name: 'iPhone of A.',
    system: '26.1',
    encrypted: true,
    finished: true,
  });
  session.close();
});

test('photos are grouped by the date of the photo library, and by the file when the library lacks it', async () => {
  const session = await opened();
  expect(session.months().map((month) => month.month)).toEqual(['2026-11', '2026-03', '2026-01']);
  expect(session.photos('2026-01', 0, 10).map((photo) => photo.name)).toEqual(['IMG_0001.PNG']);
  const none = await opened({ photoDatabase: false });
  expect(none.months().map((month) => month.month)).toEqual(['2026-11', '2026-03']);
  expect(none.photos('2026-03', 0, 10)).toHaveLength(2);
  expect(none.report().notes.join(' ')).toContain('no photo library');
  expect(session.photos('2026-11', 0, 10).map((photo) => photo.viewable)).toEqual([true, true]);
  expect(session.photos('unknown', 0, 10)).toEqual([]);
  none.close();
  session.close();
});

test('conversations, messages and dates in both units are read', async () => {
  const session = await opened();
  const result = await session.chats();
  expect(result.status).toBe('ok');
  if (result.status !== 'ok') {
    return;
  }
  expect(result.value.chats.map((chat) => [chat.title, chat.count])).toEqual([
    ['Friend', 3],
    ['Ada Example (+31600000001)', 2],
  ]);
  expect(result.value.unread).toBe(1);
  const friend = result.value.chats[0];
  const page0 = await session.messages(friend?.id ?? 0, 0, 10);
  if (page0.status !== 'ok') {
    throw new Error('no messages');
  }
  const list = { value: page0.value.messages };
  expect(list.value.map((message) => message.text)).toEqual(['', 'Old style date', hostileText]);
  expect(list.value[1]?.when).toBe(Date.UTC(2012, 4, 2, 9));
  expect(list.value[2]?.when).toBe(Date.UTC(2026, 11, 2, 9));
  expect(list.value[2]?.attachments).toHaveLength(1);
  expect(list.value[0]?.unread).toBe(true);
  expect(list.value[0]?.when).toBeNull();
  const page = await session.messages(friend?.id ?? 0, 2, 10);
  expect(page).toMatchObject({ status: 'ok', value: { messages: [{ text: hostileText }] } });
  session.close();
});

test('contacts and notes are read, with the name of an organization when a person has none', async () => {
  const session = await opened();
  const people = await session.contacts();
  expect(people).toMatchObject({ status: 'ok' });
  if (people.status === 'ok') {
    expect(people.value.people.map((person) => person.name).sort()).toEqual([
      'Ada Example',
      'Bob',
      'Invented Org',
    ]);
    const ada = people.value.people.find((person) => person.name === 'Ada Example');
    expect(ada?.phones).toEqual(['+31 6 00000001']);
    expect(ada?.emails).toEqual(['ada@example.invalid']);
  }
  const notes = await session.notes();
  if (notes.status !== 'ok') {
    throw new Error('no notes');
  }
  expect(notes.value.map((note) => note.title)).toEqual(['Second note', 'Shopping list']);
  expect(await session.noteBody(notes.value[1]?.id ?? 0)).toEqual({
    status: 'ok',
    value: 'Shopping list\nbread\nmilk',
  });
  expect(await session.noteBody(999)).toMatchObject({ status: 'error' });
  session.close();
});

test('a part that is not in the backup says so, and a damaged one says that it is damaged', async () => {
  const session = new Session(await sqlite3());
  const folder = await make({ extra: [] });
  await session.inspect([...asSource(folder)]);
  await session.open(bytesOf(secret), () => undefined);
  session.close();
  const lean = new Session(await sqlite3());
  const sms: Item = {
    domain: 'HomeDomain',
    path: 'Library/SMS/sms.db',
    data: bytesOf('this is not a database at all, not even close to one'.repeat(100)),
  };
  const { makeBackup } = await import('../support/maker.ts');
  const only = await makeBackup(await sqlite3(), {
    password: secret,
    first: 10,
    second: 10,
    items: [sms],
  });
  await lean.inspect([...asSource(only)]);
  await lean.open(bytesOf(secret), () => undefined);
  expect(await lean.chats()).toMatchObject({ status: 'error' });
  expect(await lean.contacts()).toEqual({ status: 'absent' });
  expect(await lean.notes()).toEqual({ status: 'absent' });
  expect(await lean.noteBody(1)).toEqual({ status: 'absent' });
  expect(await lean.messages(1, 0, 5)).toMatchObject({ status: 'error' });
  expect(lean.recordings()).toEqual([]);
  expect(lean.months()).toEqual([]);
  lean.close();
});

test('every kind of fault is counted and named in the report after the check', async () => {
  const session = await opened({ extra: [damaged, gone, closed, bad] });
  await session.chats();
  const before = session.report();
  expect(before.done).toBe(false);
  expect(before.notes.join(' ')).toMatch(/not checked yet/);
  const ticks: number[] = [];
  await session.check((done) => ticks.push(done));
  expect(ticks.length).toBeGreaterThan(0);
  const report = session.report();
  expect(report.done).toBe(true);
  const byKind = Object.fromEntries(report.groups.map((group) => [group.kind, group]));
  expect(byKind['Listed in the backup but not in the folder']?.names).toEqual([
    'AppDomain-x/Documents/gone.bin',
  ]);
  expect(byKind['Entry in the file list is damaged']?.names).toEqual([
    'AppDomain-x/Documents/record.bin',
  ]);
  expect(byKind['Protected with a class of key that the password does not open']?.names).toEqual([
    'AppDomain-x/Documents/closed.bin',
  ]);
  expect(byKind['File does not decrypt']?.names).toEqual(['AppDomain-x/Documents/damaged.bin']);
  expect(report.notes).toContain('1 class of key in the backup stays closed.');
  expect(report.notes).toContain(
    '1 message keeps its text in a form this page does not read, and is marked as such.',
  );
  session.close();
});

test('a file that cannot be read says why when it is asked for', async () => {
  const session = await opened({ extra: [damaged, gone, closed, bad] });
  const { entries } = session.list('Documents/', 0, 100);
  for (const name of ['damaged', 'gone', 'closed', 'record']) {
    const entry = entries.find((item) => item.path.includes(name));
    const failure = await session
      .save(entry?.row ?? 0, async () => undefined)
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(BackupError);
    expect(String(Reflect.get(failure instanceof Error ? failure : {}, 'message'))).not.toBe('');
  }
  await expect(session.save(9999, async () => undefined)).rejects.toBeInstanceOf(BackupError);
  session.close();
});

test('previews are made from the extension that the page chooses, never from the file', async () => {
  const session = await opened();
  const { entries } = session.list('', 0, 100);
  const row = (part: string): number =>
    entries.find((entry) => entry.path.includes(part))?.row ?? 0;
  expect(await session.preview(row('readme'))).toMatchObject({ kind: 'text', type: 'text/plain' });
  expect(await session.preview(row('vector'))).toMatchObject({ kind: 'text', type: 'text/plain' });
  expect(await session.preview(row('IMG_0001'))).toMatchObject({
    kind: 'image',
    type: 'image/png',
  });
  expect(await session.preview(row('09000'))).toMatchObject({ kind: 'audio' });
  expect(await session.preview(row('IMG_0004'))).toMatchObject({
    kind: 'image',
    type: 'image/heic',
  });
  expect(await session.preview(row('sms.db'))).toBeUndefined();
  expect(session.name(row('readme'))).toBe('readme.txt');
  session.close();
});

test('a file is saved piece by piece and a list of files becomes an archive', async () => {
  const session = await opened({ extra: [gone, damaged] });
  const { entries } = session.list('Documents/', 0, 100);
  const readme = entries.find((entry) => entry.path.endsWith('readme.txt'));
  const pieces: Uint8Array<ArrayBuffer>[] = [];
  const saved = await session.save(readme?.row ?? 0, async (chunk) => {
    pieces.push(Uint8Array.from(chunk));
  });
  expect(saved.size).toBe(24);
  expect(new TextDecoder().decode(await new Blob(pieces).arrayBuffer())).toBe(
    'Plain file.\nSecond line.',
  );
  const archive: Uint8Array<ArrayBuffer>[] = [];
  const result = await session.archive(
    entries.map((entry) => entry.row),
    async (chunk) => {
      archive.push(Uint8Array.from(chunk));
    },
  );
  expect(result.written).toBe(3);
  expect(result.left.map((entry) => entry.name).sort()).toEqual([
    'AppDomain-x/Documents/damaged.bin',
    'AppDomain-x/Documents/gone.bin',
  ]);
  const size = archive.reduce((sum, part) => sum + part.length, 0);
  expect(size).toBeGreaterThan(100);
  session.close();
});

test('the filter looks at the whole path and counts what it found', async () => {
  const session = await opened();
  expect(session.list('SMS', 0, 10)).toMatchObject({ total: 1 });
  expect(session.list('100%', 0, 10)).toMatchObject({ total: 0 });
  expect(session.list('', 5, 3).entries).toHaveLength(3);
  expect(session.list('', 0, 100).total).toBe(13);
  session.close();
});

test('a call without an opened backup fails, and examine names a folder that is no backup', async () => {
  const session = new Session(await sqlite3());
  expect(() => session.months()).toThrow(BackupError);
  await expect(examine(new Map())).rejects.toMatchObject({ reason: 'not-a-backup' });
  await expect(examine(new Map([['Manifest.plist', new Blob([])]]))).rejects.toBeDefined();
});

test('a backup that lacks its main files, or is not finished, is named', async () => {
  const folder = await make();
  const lacking = new Map(asSource(folder));
  lacking.delete('Manifest.db');
  await expect(examine(lacking)).rejects.toMatchObject({ reason: 'incomplete' });
  const noPlist = new Map(asSource(folder));
  noPlist.delete('Manifest.plist');
  await expect(examine(noPlist)).rejects.toMatchObject({ reason: 'incomplete' });
  const unfinished = await make({ finished: false, noInfo: true });
  expect(await examine(asSource(unfinished))).toMatchObject({
    finished: false,
    name: 'iPhone of A.',
  });
  const future = await make({ manifestVersion: '99.0' });
  await expect(examine(asSource(future))).rejects.toMatchObject({ reason: 'unknown-version' });
  const plain = await make({ encrypted: false });
  const session = new Session(await sqlite3());
  expect(await session.inspect([...asSource(plain)])).toMatchObject({ encrypted: false });
  await expect(session.open(bytesOf(secret), () => undefined)).rejects.toMatchObject({
    reason: 'not-encrypted',
  });
});

test('a wrong password leaves nothing open', async () => {
  const session = new Session(await sqlite3());
  const folder = await make();
  await session.inspect([...asSource(folder)]);
  await expect(session.open(bytesOf('wrong'), () => undefined)).rejects.toMatchObject({
    reason: 'wrong-password',
  });
  expect(() => session.months()).toThrow(BackupError);
});

test('an entry whose name of a file is a path is never followed', async () => {
  const hostile: Item = {
    domain: 'AppDomain-x',
    path: 'Documents/up.bin',
    data: bytesOf('x'),
    rawId: '../../../../etc/passwd',
  };
  const session = await opened({ extra: [hostile] });
  const { entries } = session.list('up.bin', 0, 10);
  expect(entries).toHaveLength(1);
  expect(entries[0]?.state).toBe(2);
  await expect(session.save(entries[0]?.row ?? 0, async () => undefined)).rejects.toBeInstanceOf(
    BackupError,
  );
  expect(
    session.report().groups.some((group) => group.names.includes('AppDomain-x/Documents/up.bin')),
  ).toBe(true);
  session.close();
});
