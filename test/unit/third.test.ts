import { expect, test } from 'vitest';
import { describeCounts, Session } from '../../src/session.ts';
import { database, gzip, noteBody, quoted } from '../support/content.ts';
import { type Item, makeBackup } from '../support/maker.ts';
import { asSource, bytesOf, make, makeRich, secret, sqlite3 } from './support.ts';

async function openedWith(items: Item[]): Promise<Session> {
  const db = await sqlite3();
  const session = new Session(db);
  const folder = await makeBackup(db, { password: secret, first: 10, second: 10, items });
  await session.inspect([...asSource(folder)]);
  await session.open(bytesOf(secret), () => undefined);
  return session;
}

async function openedRich(): Promise<Session> {
  const session = new Session(await sqlite3());
  await session.inspect([...asSource(await makeRich())]);
  await session.open(bytesOf(secret), () => undefined);
  return session;
}

async function chatsOf(session: Session) {
  const out = await session.chats();
  if (out.status !== 'ok') {
    throw new Error(`no chats: ${out.status}`);
  }
  return out.value;
}

async function textsOf(session: Session, chat: number): Promise<string[]> {
  const out = await session.messages(chat, 0, 100);
  if (out.status !== 'ok') {
    throw new Error(`no messages: ${out.status}`);
  }
  return out.value.messages.map((message) => message.text);
}

async function notesOf(session: Session) {
  const out = await session.notes();
  if (out.status !== 'ok') {
    throw new Error(`no notes: ${out.status}`);
  }
  return out.value;
}

const tables = [
  'create table handle (ROWID integer primary key, id text)',
  'create table chat (ROWID integer primary key, chat_identifier text, display_name text)',
  'create table message (ROWID integer primary key, text text, attributedBody blob, handle_id integer, date integer, is_from_me integer, cache_has_attachments integer, item_type integer, group_action_type integer, group_title text, other_handle integer, balloon_bundle_id text)',
  'create table chat_message_join (chat_id integer, message_id integer)',
  'create table chat_handle_join (chat_id integer, handle_id integer)',
  'create table attachment (ROWID integer primary key, filename text, transfer_name text)',
  'create table message_attachment_join (message_id integer, attachment_id integer)',
];

async function sms(statements: string[]): Promise<Item> {
  return {
    domain: 'HomeDomain',
    path: 'Library/SMS/sms.db',
    data: database(await sqlite3(), [...tables, ...statements]),
  };
}

async function addressBook(people: readonly (readonly [string, string])[]): Promise<Item> {
  return {
    domain: 'HomeDomain',
    path: 'Library/AddressBook/AddressBook.sqlitedb',
    data: database(await sqlite3(), [
      'create table ABPerson (ROWID integer primary key, First text, Last text, Middle text, Organization text)',
      'create table ABMultiValue (UID integer primary key, record_id integer, property integer, value text)',
      ...people.flatMap(([name, number], index) => [
        `insert into ABPerson (ROWID, First) values (${index + 1}, ${quoted(name)})`,
        `insert into ABMultiValue (record_id, property, value) values (${index + 1}, 3, ${quoted(number)})`,
      ]),
    ]),
  };
}

test('a name is given only for a number that matches in full and fits one contact', async () => {
  const contacts = await addressBook([
    ['Wrong Person', '555-1234'],
    ['Short National', '0555 1234'],
    ['Voicemail', '1008'],
    ['Other Area', '012345678'],
    ['Nora National', '06 12345678'],
    ['Ina Abroad', '+44 (0)7700 900123'],
    ['Zero Zero', '0031 6 2222 2222'],
    ['American', '(212) 555-9999'],
    ['Twin One', '+32 470 123456'],
    ['Twin Two', '0470 12 34 56'],
    ['Same Twice', '+31 6 33333333'],
    ['Same Twice', '06 33333333'],
    ['Home Number', '020 7654321'],
  ]);
  const expected: Record<string, string> = {
    '+12125551234': '+12125551234',
    '+4235551234': '+4235551234',
    '1008': '1008',
    '+49512345678': '+49512345678',
    '+31612345678': 'Nora National (+31612345678)',
    '+447700900123': 'Ina Abroad (+447700900123)',
    '07700900123': 'Ina Abroad (07700900123)',
    '+31622222222': 'Zero Zero (+31622222222)',
    '+12125559999': 'American (+12125559999)',
    '+32470123456': '+32470123456',
    '+31633333333': 'Same Twice (+31633333333)',
    '0207654321': 'Home Number (0207654321)',
    INFO0612345678: 'INFO0612345678',
  };
  const handles = Object.keys(expected);
  const session = await openedWith([
    contacts,
    await sms(
      handles.flatMap((handle, index) => [
        `insert into handle values (${index + 1}, ${quoted(handle)})`,
        `insert into chat values (${index + 1}, ${quoted(handle)}, null)`,
        `insert into chat_handle_join values (${index + 1}, ${index + 1})`,
        `insert into message (ROWID, text, handle_id, date) values (${index + 1}, 'hello', ${index + 1}, 0)`,
        `insert into chat_message_join values (${index + 1}, ${index + 1})`,
      ]),
    ),
  ]);
  const { chats } = await chatsOf(session);
  const titles = [...chats].sort((one, two) => one.id - two.id).map((chat) => chat.title);
  expect(titles).toEqual(Object.values(expected));
  session.close();
});

test('the report does not say that every file decrypts when one of them does not', async () => {
  const session = await openedRich();
  await session.check(() => undefined);
  const notes = session.report().notes;
  expect(notes).toContain(
    'The end of every other file decrypts. Damage in the middle of a file cannot be seen.',
  );
  expect(notes.join(' ')).not.toContain('every file decrypts');
  session.close();
  const whole = new Session(await sqlite3());
  await whole.inspect([...asSource(await make())]);
  await whole.open(bytesOf(secret), () => undefined);
  await whole.check(() => undefined);
  expect(whole.report().notes).toContain(
    'The end of every file decrypts. Damage in the middle of a file cannot be seen.',
  );
  whole.close();
});

test('what happened in a group is told as it happened', async () => {
  const events: readonly (readonly [number, number | null, number])[] = [
    [3, 0, 0],
    [3, 1, 0],
    [3, 2, 0],
    [1, 0, 1],
    [1, 1, 1],
    [1, 0, 0],
    [1, 1, 0],
    [1, 7, 1],
    [3, 7, 0],
    [3, null, 0],
  ];
  const session = await openedWith([
    await sms([
      "insert into handle values (1, '+31600000004')",
      "insert into chat values (1, 'chat1', 'Group')",
      ...events.flatMap(([type, action, other], index) => [
        `insert into message (ROWID, handle_id, date, item_type, group_action_type, other_handle) values (${index + 1}, 1, ${index + 1}, ${type}, ${action ?? 'null'}, ${other})`,
        `insert into chat_message_join values (1, ${index + 1})`,
      ]),
    ]),
  ]);
  expect(await textsOf(session, 1)).toEqual([
    'Left the group',
    'Changed the group photo',
    'Removed the group photo',
    'Added to the group: +31600000004',
    'Removed from the group: +31600000004',
    'Added somebody to the group',
    'Removed somebody from the group',
    'Group changed',
    'Group changed',
    'Group changed',
  ]);
  session.close();
});

test('a message of an app and a message without text say so and are counted', async () => {
  const session = await openedWith([
    await sms([
      "insert into chat values (1, 'chat1', 'Games')",
      "insert into message (ROWID, text, date, balloon_bundle_id) values (1, null, 1, 'com.example.game')",
      "insert into message (ROWID, text, date, balloon_bundle_id) values (2, char(65533), 2, 'com.example.pay')",
      'insert into message (ROWID, text, date) values (3, null, 3)',
      "insert into message (ROWID, text, date, cache_has_attachments) values (4, '', 4, 1)",
      'insert into message (ROWID, text, date, cache_has_attachments) values (5, char(65532), 5, 1)',
      "insert into message (ROWID, text, date, balloon_bundle_id) values (6, 'https://example.invalid', 6, 'com.example.link')",
      "insert into attachment values (1, '~/Library/SMS/Attachments/a/gone.jpg', 'gone.jpg')",
      'insert into message_attachment_join values (5, 1)',
      'insert into chat_message_join values (1, 1), (1, 2), (1, 3), (1, 4), (1, 5), (1, 6)',
    ]),
  ]);
  const { counts } = await chatsOf(session);
  expect(await textsOf(session, 1)).toEqual([
    'Message of an app, not shown',
    'Message of an app, not shown',
    'Message without text',
    'Message without text',
    '',
    'https://example.invalid',
  ]);
  expect(describeCounts(counts)).toBe(
    '2 shown, 4 in the backup but not readable, 1 attachment not in the backup',
  );
  expect(session.report().notes).toContain(
    '4 messages of apps or without text are not shown, and are marked as such.',
  );
  session.close();
});

test('one message of an app is counted in the singular, two lost attachments in the plural', async () => {
  const session = await openedWith([
    await sms([
      "insert into message (ROWID, text, date, balloon_bundle_id) values (1, null, 1, 'com.example.game')",
      "insert into attachment values (1, '~/Library/SMS/Attachments/a/one.jpg', 'one.jpg'), (2, '~/Library/SMS/Attachments/a/two.jpg', 'two.jpg')",
    ]),
  ]);
  const { counts } = await chatsOf(session);
  expect(describeCounts(counts)).toBe(
    '0 shown, 1 in the backup but not readable, 2 attachments not in the backup',
  );
  expect(session.report().notes).toContain(
    '1 message of an app or without text is not shown, and is marked as such.',
  );
  session.close();
});

test('notes that were thrown away are listed and marked, in both databases', async () => {
  const session = await openedRich();
  const listed = (await notesOf(session)).map((note) => [note.title, note.deleted]);
  expect(listed).toContainEqual(['In trash folder', true]);
  expect(listed).toContainEqual(['Live note', false]);
  expect(listed).toContainEqual(['Old note', false]);
  session.close();
  const db = await sqlite3();
  const old = await openedWith([
    {
      domain: 'HomeDomain',
      path: 'Library/Notes/notes.sqlite',
      data: database(db, [
        'create table ZNOTE (Z_PK integer primary key, ZTITLE text, ZSUMMARY text, ZMODIFICATIONDATE real, ZDELETEDFLAG integer)',
        "insert into ZNOTE values (1, 'Kept', null, 2, 0), (2, 'Removed', null, 1, 1)",
      ]),
    },
  ]);
  expect((await notesOf(old)).map((note) => [note.title, note.deleted])).toEqual([
    ['Kept', false],
    ['Removed', true],
  ]);
  old.close();
});

test('a picture is not counted both as shown and as not readable', async () => {
  const session = await openedRich();
  await session.check(() => undefined);
  expect(describeCounts(session.photoCounts())).toBe(
    '4 shown, 1 in the backup but not readable, 2 only in iCloud',
  );
  session.close();
});

test('a contact without a name is shown, and not counted as not readable', async () => {
  const session = await openedWith([await addressBook([['', '+31 6 00000001']])]);
  const out = await session.contacts();
  if (out.status !== 'ok') {
    throw new Error('no contacts');
  }
  expect(describeCounts(out.value.counts)).toBe('1 shown');
  session.close();
});

async function noteStore(titles: readonly string[]): Promise<Item> {
  const db = await sqlite3();
  const body = await gzip(noteBody('text'));
  const store = new db.oo1.DB(':memory:', 'c');
  try {
    store.exec(
      'create table ZICCLOUDSYNCINGOBJECT (Z_PK integer primary key, ZTITLE1 text, ZNOTEDATA integer)',
    );
    store.exec('create table ZICNOTEDATA (Z_PK integer primary key, ZDATA blob)');
    for (const [index, title] of titles.entries()) {
      store.exec({ sql: 'insert into ZICNOTEDATA values (?, ?)', bind: [index + 1, body] });
      store.exec(
        `insert into ZICCLOUDSYNCINGOBJECT values (${index + 1}, ${quoted(title)}, ${index + 1})`,
      );
    }
    return {
      domain: 'AppDomainGroup-group.com.apple.notes',
      path: 'NoteStore.sqlite',
      data: db.capi.sqlite3_js_db_export(store),
    };
  } finally {
    store.close();
  }
}

const brokenOld: Item = {
  domain: 'HomeDomain',
  path: 'Library/Notes/notes.sqlite',
  data: bytesOf('this is not a database at all, not even close to one'.repeat(100)),
};

test('a damaged old notes file leaves the notes of today, and is named', async () => {
  const session = await openedWith([await noteStore(['Today']), brokenOld]);
  expect((await notesOf(session)).map((note) => note.title)).toEqual(['Today']);
  await session.notes();
  expect(
    session.report().notes.filter((note) => note.includes('notes.sqlite cannot be read')),
  ).toHaveLength(1);
  session.close();
});

test('a damaged old notes file is never shown as a backup without notes', async () => {
  for (const items of [[brokenOld], [await noteStore([]), brokenOld]]) {
    const session = await openedWith(items);
    expect(await session.notes()).toMatchObject({ status: 'error' });
    session.close();
  }
});

test('old notes with other columns are still listed', async () => {
  const db = await sqlite3();
  const session = await openedWith([
    {
      domain: 'HomeDomain',
      path: 'Library/Notes/notes.sqlite',
      data: database(db, [
        'create table ZNOTE (Z_PK integer primary key, ZTITLE text)',
        "insert into ZNOTE values (1, 'Bare')",
      ]),
    },
  ]);
  expect((await notesOf(session)).map((note) => note.title)).toEqual(['Bare']);
  session.close();
});
