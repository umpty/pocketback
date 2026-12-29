import type { Sqlite3Static } from '@sqlite.org/sqlite-wasm';
import { database, gzip, hostileText, noteBody, picture, quoted } from './content.ts';
import type { Item } from './maker.ts';

const encoder = new TextEncoder();
const appleEpoch = 978_307_200;

function nanos(iso: string): number {
  return (new Date(iso).getTime() / 1000 - appleEpoch) * 1_000_000_000;
}

function seconds(iso: string): number {
  return new Date(iso).getTime() / 1000 - appleEpoch;
}

/** The newer form of a message text: a typed stream that holds one string. */
export function typedStream(text: string, mark: 'short' | 'two' | 'four' = 'short'): Uint8Array {
  const body = encoder.encode(text);
  const length =
    mark === 'short'
      ? [body.length]
      : mark === 'two'
        ? [0x81, body.length & 255, body.length >> 8]
        : [
            0x82,
            body.length & 255,
            (body.length >> 8) & 255,
            (body.length >> 16) & 255,
            body.length >>> 24,
          ];
  const head = [
    4,
    11,
    ...encoder.encode('streamtyped'),
    0x81,
    0xe8,
    0x03,
    0x84,
    0x01,
    0x40,
    0x84,
    0x84,
    0x84,
    0x12,
    ...encoder.encode('NSAttributedString'),
    0,
    0x84,
    0x84,
    0x08,
    ...encoder.encode('NSObject'),
    0,
    0x85,
    0x92,
    0x84,
    0x84,
    0x84,
    0x08,
    ...encoder.encode('NSString'),
    1,
    0x94,
    0x84,
    0x01,
    0x2b,
    ...length,
  ];
  const out = new Uint8Array(head.length + body.length + 3);
  out.set(head);
  out.set(body, head.length);
  out.set([0x86, 0x84, 0x02], head.length + body.length);
  return out;
}

export const longText = `${'Very long message with a caf\u00e9. '.repeat(10)}end`;
export const hugeText = 'x'.repeat(70_000);
export const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}';
export const persian = '\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645';

function sms(sqlite3: Sqlite3Static): Uint8Array {
  const text = (
    id: number,
    chat: number | null,
    handle: number,
    mine: number,
    body: string | null,
    when: string,
    extra = '',
  ): string[] => [
    `insert into message (ROWID, guid, text, handle_id, date, is_from_me, service, cache_has_attachments, item_type, group_title, date_retracted, other_handle) values (${id}, 'g${id}', ${body === null ? 'null' : quoted(body)}, ${handle}, ${nanos(when)}, ${mine}, 'iMessage', 0, 0, null, 0, 0)`,
    ...(chat === null ? [] : [`insert into chat_message_join values (${chat}, ${id})`]),
    ...(extra === '' ? [] : [extra]),
  ];
  const statements = [
    'create table handle (ROWID integer primary key, id text, service text)',
    'create table chat (ROWID integer primary key, chat_identifier text, display_name text, service_name text, style integer)',
    'create table message (ROWID integer primary key, guid text, text text, attributedBody blob, handle_id integer, date integer, is_from_me integer, service text, cache_has_attachments integer, item_type integer, group_title text, date_retracted integer, other_handle integer)',
    'create table chat_message_join (chat_id integer, message_id integer)',
    'create table chat_handle_join (chat_id integer, handle_id integer)',
    'create table chat_recoverable_message_join (chat_id integer, message_id integer, delete_date integer)',
    'create table attachment (ROWID integer primary key, filename text, mime_type text, transfer_name text, total_bytes integer)',
    'create table message_attachment_join (message_id integer, attachment_id integer)',
    "insert into handle values (1, '+31600000001', 'iMessage'), (2, '+31600000002', 'iMessage'), (3, 'eva@example.invalid', 'iMessage'), (4, '+31600000004', 'iMessage')",
    "insert into chat values (1, '+31600000001', null, 'iMessage', 45), (2, 'chat831204958372615', null, 'iMessage', 43), (3, 'eva@example.invalid', null, 'iMessage', 45)",
    'insert into chat_handle_join values (1, 1), (2, 1), (2, 2), (2, 4), (3, 3)',
    ...text(1, 1, 1, 0, 'Hello from her', '2026-12-01T08:00:00Z'),
    ...text(2, 1, 0, 1, 'Reply from me', '2026-12-01T08:05:00Z'),
    ...text(3, 1, 1, 0, `${family} ${persian}`, '2026-12-01T08:10:00Z'),
    ...text(
      4,
      1,
      1,
      0,
      null,
      '2026-12-01T08:20:00Z',
      `update message set attributedBody = x'${hex(typedStream('Typed text'))}' where ROWID = 4`,
    ),
    ...text(
      5,
      1,
      1,
      0,
      null,
      '2026-12-01T08:30:00Z',
      `update message set attributedBody = x'${hex(typedStream(longText, 'two'))}' where ROWID = 5`,
    ),
    ...text(
      6,
      1,
      1,
      0,
      null,
      '2026-12-01T08:40:00Z',
      "update message set attributedBody = x'0102030405060708090a0b0c0d0e0f10' where ROWID = 6",
    ),
    ...text(
      7,
      1,
      1,
      0,
      null,
      '2026-12-01T08:50:00Z',
      `update message set date_retracted = ${nanos('2026-12-01T08:55:00Z')} where ROWID = 7`,
    ),
    ...text(
      8,
      1,
      1,
      0,
      null,
      '2026-12-01T09:00:00Z',
      'update message set cache_has_attachments = 1 where ROWID = 8',
    ),
    "insert into attachment values (1, '~/Library/SMS/Attachments/ab/01/beach.jpg', 'image/jpeg', 'beach.jpg', 268), (2, '~/Library/SMS/Attachments/cd/02/gone.jpg', 'image/jpeg', 'gone.jpg', 10)",
    'insert into message_attachment_join values (8, 1), (8, 2)',
    ...text(9, 1, 1, 0, hostileText, '2026-12-01T09:10:00Z'),
    ...text(10, 2, 1, 0, 'Group from Ada', '2026-12-02T10:00:00Z'),
    ...text(11, 2, 2, 0, 'Group from number two', '2026-12-02T10:01:00Z'),
    ...text(12, 2, 0, 1, 'Group from me', '2026-12-02T10:02:00Z'),
    ...text(13, 2, 4, 0, 'Group from Grandma', '2026-12-02T10:03:00Z'),
    ...text(
      14,
      2,
      0,
      0,
      null,
      '2026-12-02T10:04:00Z',
      "update message set item_type = 2, group_title = 'Pizza night' where ROWID = 14",
    ),
    ...text(
      15,
      2,
      0,
      0,
      null,
      '2026-12-02T10:05:00Z',
      'update message set item_type = 1, other_handle = 4 where ROWID = 15',
    ),
    ...text(16, 3, 3, 0, 'Eva says hi', '2026-12-03T10:00:00Z'),
    ...text(17, null, 1, 0, 'Loose message', '2026-12-04T10:00:00Z'),
    ...text(
      18,
      null,
      1,
      0,
      'Deleted message',
      '2026-12-05T10:00:00Z',
      `insert into chat_recoverable_message_join values (1, 18, ${nanos('2026-12-06T10:00:00Z')})`,
    ),
    "insert into handle values (5, '+31600000005', 'iMessage')",
    "insert into chat values (4, '+31600000005', null, 'iMessage', 45)",
    'insert into chat_handle_join values (4, 5)',
    ...Array.from({ length: 250 }, (_, index) =>
      text(100 + index, 4, 5, 0, `bulk ${index}`, '2026-11-01T10:00:00Z'),
    )
      .flat()
      .map((statement) => statement.replace('2026-11-01T10:00:00Z', '2026-11-01T10:00:00Z')),
    ...text(
      19,
      1,
      1,
      0,
      null,
      '2026-12-01T09:20:00Z',
      `update message set attributedBody = x'${hex(typedStream(hugeText, 'four'))}' where ROWID = 19`,
    ),
  ];
  return database(sqlite3, statements);
}

function hex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function contacts(sqlite3: Sqlite3Static): Uint8Array {
  return database(sqlite3, [
    'create table ABPerson (ROWID integer primary key, First text, Last text, Middle text, Organization text, Nickname text, Birthday real, Note text)',
    'create table ABMultiValue (UID integer primary key, record_id integer, property integer, label integer, value text)',
    'create table ABMultiValueLabel (ROWID integer primary key, value text)',
    'create table ABMultiValueEntryKey (ROWID integer primary key, value text)',
    'create table ABMultiValueEntry (parent_id integer, key integer, value text)',
    `insert into ABPerson values (1, 'Ada', 'Example', null, null, null, ${seconds('1980-05-06T00:00:00Z')}, 'Met at the fair'), (2, null, null, null, null, 'Grandma', null, null), (3, 'Eva', null, null, null, null, null, null)`,
    "insert into ABMultiValueLabel values (1, '_$!<Mobile>!$_')",
    "insert into ABMultiValue values (1, 1, 3, 1, '+31 6 00000001'), (2, 2, 3, 1, '+31 6 00000004'), (3, 3, 4, null, 'eva@example.invalid'), (4, 1, 22, null, 'https://example.invalid/ada'), (5, 1, 5, null, null)",
    "insert into ABMultiValueEntryKey values (1, 'Street'), (2, 'City')",
    "insert into ABMultiValueEntry values (5, 1, '1 Invented Road'), (5, 2, 'Exampleton')",
  ]);
}

async function notes(sqlite3: Sqlite3Static): Promise<Uint8Array> {
  const one = await gzip(noteBody('Live note\nfirst'));
  const gone = await gzip(noteBody('Deleted note\nsecret'));
  const db = new sqlite3.oo1.DB(':memory:', 'c');
  try {
    db.exec(
      'create table ZICCLOUDSYNCINGOBJECT (Z_PK integer primary key, ZTITLE1 text, ZSNIPPET text, ZMODIFICATIONDATE1 real, ZNOTEDATA integer, ZMARKEDFORDELETION integer, ZFOLDER integer, ZISPASSWORDPROTECTED integer, ZFOLDERTYPE integer)',
    );
    db.exec('create table ZICNOTEDATA (Z_PK integer primary key, ZNOTE integer, ZDATA blob)');
    db.exec({
      sql: 'insert into ZICNOTEDATA values (1, 1, ?), (2, 2, ?), (3, 3, ?), (4, 4, ?)',
      bind: [one, gone, one, one],
    });
    db.exec(
      `insert into ZICCLOUDSYNCINGOBJECT values (10, 'Recently deleted folder', null, null, null, 0, null, 0, 1)`,
    );
    db.exec(
      `insert into ZICCLOUDSYNCINGOBJECT values (1, 'Live note', 'first', ${seconds('2026-11-01T10:00:00Z')}, 1, 0, 11, 0, null)`,
    );
    db.exec(
      `insert into ZICCLOUDSYNCINGOBJECT values (2, 'Deleted note', 'secret', ${seconds('2026-11-02T10:00:00Z')}, 2, 1, 11, 0, null)`,
    );
    db.exec(
      `insert into ZICCLOUDSYNCINGOBJECT values (3, 'In trash folder', 'x', ${seconds('2026-11-03T10:00:00Z')}, 3, 0, 10, 0, null)`,
    );
    db.exec(
      `insert into ZICCLOUDSYNCINGOBJECT values (4, 'Locked note', 'x', ${seconds('2026-11-04T10:00:00Z')}, 4, 0, 11, 1, null)`,
    );
    return sqlite3.capi.sqlite3_js_db_export(db);
  } finally {
    db.close();
  }
}

/** Contents with every part that a real backup has and the first version left out. */
export async function rich(sqlite3: Sqlite3Static): Promise<Item[]> {
  const day = (iso: string): number => Math.floor(new Date(iso).getTime() / 1000);
  const library = database(sqlite3, [
    'create table ZASSET (Z_PK integer primary key, ZDIRECTORY text, ZFILENAME text, ZDATECREATED real)',
    `insert into ZASSET values (1, 'DCIM/100APPLE', 'IMG_0001.PNG', ${seconds('2026-01-15T10:00:00Z')}), (2, 'DCIM/100APPLE', 'IMG_0002.PNG', ${seconds('2026-03-20T10:00:00Z')}), (3, 'DCIM/100APPLE', 'IMG_0003.PNG', ${seconds('2026-11-02T10:00:00Z')})`,
    `insert into ZASSET values (4, 'DCIM/100APPLE', 'IMG_0004.PNG', ${seconds('2026-11-03T10:00:00Z')}), (5, 'DCIM/100APPLE', 'IMG_0005.PNG', ${seconds('2026-11-04T10:00:00Z')})`,
  ]);
  return [
    {
      domain: 'CameraRollDomain',
      path: 'Media/DCIM/100APPLE/IMG_0001.PNG',
      data: picture(200, 60, 40),
      mtime: day('2026-12-30T10:00:00Z'),
    },
    {
      domain: 'CameraRollDomain',
      path: 'Media/DCIM/100APPLE/IMG_0002.PNG',
      data: picture(40, 120, 200),
      mtime: day('2026-12-30T10:00:00Z'),
    },
    {
      domain: 'CameraRollDomain',
      path: 'Media/DCIM/100APPLE/IMG_0003.PNG',
      data: picture(60, 160, 80),
      flaw: 'damaged',
      mtime: day('2026-12-30T10:00:00Z'),
    },
    {
      domain: 'CameraRollDomain',
      path: 'Media/PhotoData/CPLAssets/group1/shared.PNG',
      data: picture(10, 10, 10),
      mtime: day('2026-10-01T10:00:00Z'),
    },
    {
      domain: 'CameraRollDomain',
      path: 'Media/PhotoData/Mutations/DCIM/100APPLE/IMG_0001/edit.PNG',
      data: picture(20, 20, 20),
      mtime: day('2026-10-02T10:00:00Z'),
    },
    { domain: 'CameraRollDomain', path: 'Media/PhotoData/Photos.sqlite', data: library },
    { domain: 'HomeDomain', path: 'Library/SMS/sms.db', data: sms(sqlite3) },
    {
      domain: 'MediaDomain',
      path: 'Library/SMS/Attachments/ab/01/beach.jpg',
      data: picture(240, 200, 100),
    },
    {
      domain: 'HomeDomain',
      path: 'Library/AddressBook/AddressBook.sqlitedb',
      data: contacts(sqlite3),
    },
    {
      domain: 'AppDomainGroup-group.com.apple.notes',
      path: 'NoteStore.sqlite',
      data: await notes(sqlite3),
    },
    {
      domain: 'HomeDomain',
      path: 'Library/Notes/notes.sqlite',
      data: database(sqlite3, [
        'create table ZNOTE (Z_PK integer primary key, ZTITLE text, ZSUMMARY text, ZMODIFICATIONDATE real, ZBODY integer)',
        'create table ZNOTEBODY (Z_PK integer primary key, ZOWNER integer, ZCONTENT text)',
        `insert into ZNOTE values (1, 'Old note', 'old', ${seconds('2012-01-02T10:00:00Z')}, 1)`,
        "insert into ZNOTEBODY values (1, 1, '<html><body>Old <b>note</b> text &amp; more<br>line two</body></html>')",
      ]),
    },
    {
      domain: 'AppDomainGroup-group.com.apple.VoiceMemos.shared',
      path: 'Recordings/20261201 090000.m4a',
      data: encoder.encode('audio'),
      mtime: day('2026-12-08T09:00:00Z'),
    },
    {
      domain: 'HomeDomain',
      path: 'Library/Recordings/memo.caf',
      data: encoder.encode('caf audio'),
      mtime: day('2011-02-01T09:00:00Z'),
    },
    {
      domain: 'HomeDomain',
      path: 'Media/Recordings/old.m4a',
      data: encoder.encode('old audio'),
      mtime: day('2011-01-01T09:00:00Z'),
    },
    {
      domain: 'AppDomain-com.example.one',
      path: 'Documents/data.txt',
      data: encoder.encode('one'),
      mtime: day('2026-06-01T10:00:00Z'),
    },
    {
      domain: 'AppDomain-com.example.two',
      path: 'Documents/data.txt',
      data: encoder.encode('two'),
      mtime: day('2026-06-02T10:00:00Z'),
    },
    {
      domain: 'AppDomain-com.example.one',
      path: 'Documents/stale.txt',
      data: encoder.encode('contents of a file that the list says is empty'),
      recordSize: 0,
    },
    {
      domain: 'AppDomain-com.example.one',
      path: 'Documents/absent.txt',
      data: encoder.encode('gone'),
      flaw: 'missing',
    },
    {
      domain: 'AppDomain-com.example.one',
      path: 'Documents/absent0.txt',
      data: encoder.encode('gone'),
      flaw: 'missing',
      recordSize: 0,
    },
    {
      domain: 'HomeDomain',
      path: 'Library/SMS/sms.db-journal',
      data: encoder.encode('a journal of an unfinished change'),
    },
  ];
}
