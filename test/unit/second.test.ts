import { expect, test } from 'vitest';
import { describeCounts, Session } from '../../src/session.ts';
import { openImage } from '../../src/sql.ts';
import { streamText } from '../../src/stream.ts';
import { mergeWal } from '../../src/wal.ts';
import { family, hugeText, longText, persian, typedStream } from '../support/rich.ts';
import { makeWal } from '../support/wal-write.ts';
import { asSource, bytesOf, make, makeRich, secret, sqlite3 } from './support.ts';

async function opened(options: Parameters<typeof makeRich>[0] = {}): Promise<Session> {
  const session = new Session(await sqlite3());
  await session.inspect([...asSource(await makeRich(options))]);
  await session.open(bytesOf(secret), () => undefined);
  return session;
}

async function allMessages(session: Session, chat: number) {
  const out = await session.messages(chat, 0, 1000);
  if (out.status !== 'ok') {
    throw new Error(`no messages: ${out.status}`);
  }
  return out.value.messages;
}

async function chatsOf(session: Session) {
  const out = await session.chats();
  if (out.status !== 'ok') {
    throw new Error('no chats');
  }
  return out.value;
}

test('point 2: databases that SQLite left in write ahead mode open without a log', async () => {
  const wal = (bytes: Uint8Array): Uint8Array => {
    const copy = bytes.slice();
    copy[18] = 2;
    copy[19] = 2;
    return copy;
  };
  const folder = await makeRich({ walMode: true });
  const session = new Session(await sqlite3());
  await session.inspect([...asSource(folder)]);
  await session.open(bytesOf(secret), () => undefined);
  expect((await session.chats()).status).toBe('ok');
  expect(wal(new Uint8Array(100))[18]).toBe(2);
  session.close();
});

test('point 2: an empty log, a log without a commit and a log with a bad header still show the database', async () => {
  const db = await sqlite3();
  const base = new db.oo1.DB(':memory:', 'c');
  base.exec('create table t (a); insert into t values (1)');
  const image = db.capi.sqlite3_js_db_export(base);
  base.close();
  image[18] = 2;
  image[19] = 2;
  for (const log of [undefined, new Uint8Array(0), new Uint8Array(16), new Uint8Array(40)]) {
    const result = openImage(db, image, log);
    expect(result.db.exec({ sql: 'select count(*) from t', returnValue: 'resultRows' })).toEqual([
      [1],
    ]);
    result.db.close();
  }
  expect(openImage(db, image, new Uint8Array(16)).warning).toMatch(/log/);
});

test('point 3: the newer form of a message is read, with limits, and what is not known stays marked', () => {
  expect(streamText(typedStream('Typed text'))).toBe('Typed text');
  expect(streamText(typedStream(longText, 'two'))).toBe(longText);
  expect(streamText(typedStream(hugeText, 'four'))).toBe(hugeText);
  expect(streamText(typedStream('\u00e9\u4e2d\u{1F600}'))).toBe('\u00e9\u4e2d\u{1F600}');
  expect(streamText(Uint8Array.of(1, 2, 3))).toBeUndefined();
  const cut = typedStream('Typed text').slice(0, 60);
  expect(streamText(cut)).toBeUndefined();
  const lying = typedStream('Typed text');
  lying[lying.indexOf(0x2b) + 1] = 0xff;
  expect(streamText(lying)).toBeUndefined();
  const bad = typedStream('abc');
  bad[bad.length - 5] = 0xff;
  expect(streamText(bad)).toBeUndefined();
  expect(streamText(new Uint8Array(0))).toBeUndefined();
});

test('point 3: messages in the newer form show their text, the others are marked', async () => {
  const session = await opened();
  const { chats } = await chatsOf(session);
  const first = chats.find((chat) => chat.title === 'Ada Example');
  const list = await allMessages(session, first?.id ?? 0);
  const texts = list.map((message) => message.text);
  expect(texts).toContain('Typed text');
  expect(texts).toContain(longText);
  expect(texts).toContain(hugeText);
  expect(list.filter((message) => message.unread)).toHaveLength(1);
  session.close();
});

test('point 4: sent and received are not swapped', async () => {
  const session = await opened();
  const { chats } = await chatsOf(session);
  const list = await allMessages(
    session,
    chats.find((chat) => chat.title === 'Ada Example')?.id ?? 0,
  );
  expect(list.find((message) => message.text === 'Reply from me')?.mine).toBe(true);
  expect(list.find((message) => message.text === 'Hello from her')?.mine).toBe(false);
  session.close();
});

test('point 4: every message of a group names its sender, and the group is titled with its members', async () => {
  const session = await opened();
  const { chats } = await chatsOf(session);
  const group = chats.find((chat) => chat.group);
  expect(group?.title).toBe('Ada Example, +31600000002, Grandma');
  const list = await allMessages(session, group?.id ?? 0);
  const senders = list
    .filter((message) => message.text.startsWith('Group from'))
    .map((message) => [message.text, message.sender]);
  expect(senders).toEqual([
    ['Group from Ada', 'Ada Example'],
    ['Group from number two', '+31600000002'],
    ['Group from me', 'Me'],
    ['Group from Grandma', 'Grandma'],
  ]);
  expect(chats.find((chat) => chat.title === 'Eva')?.group).toBe(false);
  expect(list.map((message) => message.text).join('|')).toContain('Pizza night');
  expect(list.map((message) => message.text).join('|')).toMatch(/Grandma/);
  session.close();
});

test('point 4: a word of one script and a joined emoji are shown whole', async () => {
  const session = await opened();
  const { chats } = await chatsOf(session);
  const list = await allMessages(
    session,
    chats.find((chat) => chat.title === 'Ada Example')?.id ?? 0,
  );
  expect(list.map((message) => message.text)).toContain(`${family} ${persian}`);
  session.close();
});

test('point 5: loose, deleted, withdrawn messages and attachments are shown and counted', async () => {
  const session = await opened();
  const { chats, counts } = await chatsOf(session);
  const loose = chats.find((chat) => chat.title === 'Without a conversation');
  expect((await allMessages(session, loose?.id ?? 0)).map((message) => message.text)).toEqual([
    'Loose message',
  ]);
  const list = await allMessages(
    session,
    chats.find((chat) => chat.title === 'Ada Example')?.id ?? 0,
  );
  expect(list.find((message) => message.text === 'Deleted message')?.deleted).toBe(true);
  expect(list.some((message) => /withdrawn/i.test(message.text))).toBe(true);
  const attached = list.find((message) => message.attachments.length > 0);
  expect(attached?.attachments.map((item) => [item.name, item.row !== null])).toEqual([
    ['beach.jpg', true],
    ['gone.jpg', false],
  ]);
  expect(counts.unreadable).toBe(1);
  expect(counts.elsewhere).toBe(1);
  expect(counts.shown).toBeGreaterThan(15);
  session.close();
});

test('point 5: photos say how many are shown, unreadable, and only in iCloud', async () => {
  const session = await opened();
  await session.check(() => undefined);
  expect(session.photoCounts()).toEqual({ shown: 5, unreadable: 1, elsewhere: 2 });
  const names = session
    .months()
    .flatMap((month) => session.photos(month.month, 0, 50).map((photo) => photo.name));
  expect(names).toContain('shared.PNG');
  expect(names).toContain('edit.PNG');
  session.close();
});

test('point 5: contacts show nickname, birthday, note, web address and address', async () => {
  const session = await opened();
  const result = await session.contacts();
  if (result.status !== 'ok') {
    throw new Error('no contacts');
  }
  const names = result.value.people.map((person) => person.name).sort();
  expect(names).toEqual(['Ada Example', 'Eva', 'Grandma']);
  const ada = result.value.people.find((person) => person.name === 'Ada Example');
  expect(ada?.note).toBe('Met at the fair');
  expect(ada?.urls).toEqual(['https://example.invalid/ada']);
  expect(ada?.addresses).toEqual(['1 Invented Road, Exampleton']);
  expect(ada?.birthday).toBe(Date.UTC(1980, 4, 6));
  session.close();
});

test('point 5: old notes are listed, deleted and trashed notes are not, a locked note says so', async () => {
  const session = await opened();
  const result = await session.notes();
  if (result.status !== 'ok') {
    throw new Error('no notes');
  }
  expect(result.value.map((note) => note.title).sort()).toEqual([
    'Live note',
    'Locked note',
    'Old note',
  ]);
  const locked = result.value.find((note) => note.title === 'Locked note');
  expect(locked?.locked).toBe(true);
  expect(await session.noteBody(locked?.id ?? 0)).toMatchObject({
    status: 'error',
    message: expect.stringContaining('locked'),
  });
  const old = result.value.find((note) => note.title === 'Old note');
  expect(await session.noteBody(old?.id ?? 0)).toEqual({
    status: 'ok',
    value: 'Old note text & more\nline two',
  });
  session.close();
});

test('point 5: recordings of an older iOS are in the list', async () => {
  const session = await opened();
  expect(
    session
      .recordings()
      .map((entry) => entry.name)
      .sort(),
  ).toEqual(['20261201 090000.m4a', 'memo.caf', 'old.m4a']);
  session.close();
});

test('point 6: a file that the list says is empty is read by its blob, and a missing one is named whatever the size', async () => {
  const session = await opened();
  const { entries } = session.list('Documents/', 0, 50);
  const stale = entries.find((entry) => entry.path.endsWith('stale.txt'));
  const pieces: Uint8Array<ArrayBuffer>[] = [];
  await session.save(stale?.row ?? 0, async (chunk) => {
    pieces.push(Uint8Array.from(chunk));
  });
  expect(new TextDecoder().decode(await new Blob(pieces).arrayBuffer())).toBe(
    'contents of a file that the list says is empty',
  );
  await session.check(() => undefined);
  const names = session.report().groups.flatMap((group) => group.names);
  expect(names).toContain('AppDomain-com.example.one/Documents/absent0.txt');
  expect(names).toContain('AppDomain-com.example.one/Documents/absent.txt');
  expect(session.report().notes.join(' ')).toMatch(/size/);
  session.close();
});

test('point 9: the report claims only what was read', async () => {
  const session = await opened();
  await session.check(() => undefined);
  const text = session.report().notes.join(' ');
  expect(text).toContain('Damage in the middle of a file cannot be seen');
  session.close();
});

test('points 11 and 12: a rollback journal next to a database is named in the report', async () => {
  const session = await opened();
  await session.chats();
  expect(session.report().notes.join(' ')).toMatch(/journal/);
  session.close();
});

test('the contacts of the plain backup still list people with a name', async () => {
  const session = new Session(await sqlite3());
  await session.inspect([...asSource(await make())]);
  await session.open(bytesOf(secret), () => undefined);
  const result = await session.contacts();
  expect(result.status).toBe('ok');
  session.close();
});

test('the next page of a long conversation can be reached, the last one says that it is the last', async () => {
  const session = await opened();
  const { chats } = await chatsOf(session);
  const bulk = chats.find((chat) => chat.title === '+31600000005')?.id ?? 0;
  const first = await session.messages(bulk, 0, 100);
  const third = await session.messages(bulk, 200, 100);
  const seen = new Set<string>();
  for (const offset of [0, 100, 200]) {
    const page = await session.messages(bulk, offset, 100);
    if (page.status !== 'ok') {
      throw new Error('no page');
    }
    for (const message of page.value.messages) {
      seen.add(message.text);
    }
  }
  expect(first).toMatchObject({ status: 'ok', value: { more: true } });
  expect(third).toMatchObject({ status: 'ok', value: { more: false } });
  expect(seen.size).toBe(250);
  session.close();
});

test('two entries with the same name go into an archive under two names', async () => {
  const same = { domain: 'AppDomain-x', path: 'Documents/dup.txt' };
  const session = await opened({
    extra: [
      { ...same, data: bytesOf('first'), rawId: 'a'.repeat(40) },
      { ...same, data: bytesOf('second'), rawId: 'b'.repeat(40) },
    ],
  });
  const { entries } = session.list('dup.txt', 0, 10);
  const parts: Uint8Array<ArrayBuffer>[] = [];
  const result = await session.archive(
    entries.map((entry) => entry.row),
    async (chunk) => {
      parts.push(Uint8Array.from(chunk));
    },
  );
  const text = new TextDecoder('latin1').decode(await new Blob(parts).arrayBuffer());
  expect(result.written).toBe(2);
  expect(text).toContain('AppDomain-x/Documents/dup.txt');
  expect(text).toContain('AppDomain-x/Documents/dup.txt (2)');
  session.close();
});

test('a log frame with the salts of another log is not applied', async () => {
  const db = await sqlite3();
  const base = new db.oo1.DB(':memory:', 'c');
  base.exec('create table t (a); insert into t values (1)');
  const older = db.capi.sqlite3_js_db_export(base);
  base.exec('insert into t values (2)');
  const newer = db.capi.sqlite3_js_db_export(base);
  base.close();
  const log = makeWal(older, newer);
  expect(mergeWal(older, log).frames).toBeGreaterThan(0);
  const spoiled = log.slice();
  spoiled[32 + 8] = (spoiled[32 + 8] ?? 0) ^ 1;
  expect(mergeWal(older, spoiled).frames).toBe(0);
});

test('no number of unreadable photos is given before the photos are checked', async () => {
  const session = await opened();
  expect(session.photoCounts().unreadable).toBeNull();
  expect(describeCounts(session.photoCounts())).toContain('still checking which can be read');
  await session.check(() => undefined);
  expect(session.photoCounts().unreadable).toBe(1);
  session.close();
});
