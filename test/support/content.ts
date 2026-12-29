import type { Sqlite3Static } from '@sqlite.org/sqlite-wasm';
import type { Item } from './maker.ts';

const encoder = new TextEncoder();
const appleEpoch = 978_307_200;

export const hostileText = '<img src=x onerror="window.pwned=1"><script>window.pwned=2</script>';
const hostileName = '"><svg onload="window.pwned=3">.txt';
const hostileSvg =
  '<svg xmlns="http://www.w3.org/2000/svg" onload="window.pwned=4"><script>window.pwned=5</script></svg>';

export function database(sqlite3: Sqlite3Static, statements: readonly string[]): Uint8Array {
  const db = new sqlite3.oo1.DB(':memory:', 'c');
  try {
    for (const statement of statements) {
      db.exec(statement);
    }
    return sqlite3.capi.sqlite3_js_db_export(db);
  } finally {
    db.close();
  }
}

export function quoted(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function crc(bytes: Uint8Array): number {
  let value = 0xffffffff;
  for (const byte of bytes) {
    value ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value >>> 1) ^ (0xedb88320 & -(value & 1));
    }
  }
  return (value ^ 0xffffffff) >>> 0;
}

/** A small picture without compression, so that a browser can draw it. */
export function picture(red: number, green: number, blue: number): Uint8Array {
  const width = 8;
  const raw = new Uint8Array((width * 3 + 1) * width);
  for (let row = 0; row < width; row += 1) {
    for (let column = 0; column < width; column += 1) {
      raw.set([red, green, blue], row * (width * 3 + 1) + 1 + column * 3);
    }
  }
  const stored = new Uint8Array(raw.length + 5 + 6);
  stored.set([
    0x78,
    0x01,
    1,
    raw.length & 0xff,
    raw.length >> 8,
    ~raw.length & 0xff,
    (~raw.length >> 8) & 0xff,
  ]);
  stored.set(raw, 7);
  let low = 1;
  let high = 0;
  for (const byte of raw) {
    low = (low + byte) % 65521;
    high = (high + low) % 65521;
  }
  new DataView(stored.buffer).setUint32(7 + raw.length, ((high << 16) | low) >>> 0);
  const chunk = (name: string, data: Uint8Array): Uint8Array => {
    const out = new Uint8Array(12 + data.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.length);
    out.set(encoder.encode(name), 4);
    out.set(data, 8);
    view.setUint32(8 + data.length, crc(out.subarray(4, 8 + data.length)));
    return out;
  };
  const header = new Uint8Array(13);
  new DataView(header.buffer).setUint32(0, width);
  new DataView(header.buffer).setUint32(4, width);
  header.set([8, 2, 0, 0, 0], 8);
  const parts = [
    Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10),
    chunk('IHDR', header),
    chunk('IDAT', stored.subarray(0, 7 + raw.length + 4)),
    chunk('IEND', new Uint8Array(0)),
  ];
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

export async function gzip(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([Uint8Array.from(bytes)])
    .stream()
    .pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function varint(value: number): number[] {
  const out: number[] = [];
  let rest = value;
  while (rest > 127) {
    out.push((rest & 127) | 128);
    rest = Math.floor(rest / 128);
  }
  out.push(rest);
  return out;
}

function field(number: number, data: Uint8Array): number[] {
  return [(number << 3) | 2, ...varint(data.length), ...data];
}

/** The body of a note: a document that holds a note that holds the text. */
export function noteBody(text: string): Uint8Array {
  const note = Uint8Array.from(field(2, encoder.encode(text)));
  const document = Uint8Array.from([(2 << 3) | 0, 0, ...field(3, note)]);
  return Uint8Array.from(field(2, document));
}

/** Invented contents for every part of the page: pictures, messages, contacts, notes, voice and plain files. */
export async function sample(
  sqlite3: Sqlite3Static,
  options: { readonly photoDatabase?: boolean } = {},
): Promise<Item[]> {
  const day = (iso: string): number => Math.floor(new Date(iso).getTime() / 1000);
  const photos: Item[] = [
    {
      domain: 'CameraRollDomain',
      path: 'Media/DCIM/100APPLE/IMG_0001.PNG',
      data: picture(200, 60, 40),
      mtime: day('2026-03-05T10:00:00Z'),
    },
    {
      domain: 'CameraRollDomain',
      path: 'Media/DCIM/100APPLE/IMG_0002.PNG',
      data: picture(40, 120, 200),
      mtime: day('2026-03-20T10:00:00Z'),
    },
    {
      domain: 'CameraRollDomain',
      path: 'Media/DCIM/101APPLE/IMG_0003.PNG',
      data: picture(60, 160, 80),
      mtime: day('2026-11-02T10:00:00Z'),
    },
    {
      domain: 'CameraRollDomain',
      path: 'Media/DCIM/101APPLE/IMG_0004.HEIC',
      data: encoder.encode('not really an image'),
      mtime: day('2026-11-03T10:00:00Z'),
    },
  ];
  const items: Item[] = [...photos];
  if (options.photoDatabase) {
    const created = (iso: string): number => day(iso) - appleEpoch;
    items.push({
      domain: 'CameraRollDomain',
      path: 'Media/PhotoData/Photos.sqlite',
      data: database(sqlite3, [
        'create table ZASSET (Z_PK integer primary key, ZDIRECTORY text, ZFILENAME text, ZDATECREATED real)',
        `insert into ZASSET values (1, 'DCIM/100APPLE', 'IMG_0001.PNG', ${created('2026-01-15T10:00:00Z')})`,
        `insert into ZASSET values (2, 'DCIM/100APPLE', 'IMG_0002.PNG', ${created('2026-03-20T10:00:00Z')})`,
      ]),
    });
  }
  items.push(
    {
      domain: 'HomeDomain',
      path: 'Library/SMS/sms.db',
      data: database(sqlite3, [
        'create table handle (ROWID integer primary key, id text, service text)',
        'create table chat (ROWID integer primary key, chat_identifier text, display_name text, service_name text)',
        'create table message (ROWID integer primary key, guid text, text text, attributedBody blob, handle_id integer, date integer, is_from_me integer, service text, cache_has_attachments integer)',
        'create table chat_message_join (chat_id integer, message_id integer)',
        'create table chat_handle_join (chat_id integer, handle_id integer)',
        'create table attachment (ROWID integer primary key, filename text, mime_type text, transfer_name text, total_bytes integer)',
        'create table message_attachment_join (message_id integer, attachment_id integer)',
        "insert into handle values (1, '+31600000001', 'iMessage'), (2, 'friend@example.invalid', 'iMessage')",
        "insert into chat values (1, '+31600000001', null, 'iMessage'), (2, 'friend@example.invalid', 'Friend', 'iMessage')",
        'insert into chat_handle_join values (1, 1), (2, 2)',
        `insert into message values (1, 'g1', 'Good morning', null, 1, ${new Date('2026-12-01T08:00:00Z').getTime() / 1000 - appleEpoch}000000000, 0, 'iMessage', 0)`,
        `insert into message values (2, 'g2', 'Hello back', null, 1, ${new Date('2026-12-01T08:05:00Z').getTime() / 1000 - appleEpoch}000000000, 1, 'iMessage', 0)`,
        `insert into message values (3, 'g3', ${quoted(hostileText)}, null, 2, ${new Date('2026-12-02T09:00:00Z').getTime() / 1000 - appleEpoch}000000000, 0, 'iMessage', 1)`,
        `insert into message values (4, 'g4', 'Old style date', null, 2, ${new Date('2012-05-02T09:00:00Z').getTime() / 1000 - appleEpoch}, 0, 'SMS', 0)`,
        "insert into message values (5, 'g5', null, x'0102', 2, 0, 0, 'iMessage', 0)",
        'insert into chat_message_join values (1, 1), (1, 2), (2, 3), (2, 4), (2, 5)',
        "insert into attachment values (1, '~/Library/SMS/Attachments/aa/10/pic.png', 'image/png', 'pic.png', 100)",
        'insert into message_attachment_join values (3, 1)',
      ]),
    },
    {
      domain: 'HomeDomain',
      path: 'Library/AddressBook/AddressBook.sqlitedb',
      data: database(sqlite3, [
        'create table ABPerson (ROWID integer primary key, First text, Last text, Middle text, Organization text)',
        'create table ABMultiValue (UID integer primary key, record_id integer, property integer, label integer, value text)',
        'create table ABMultiValueLabel (ROWID integer primary key, value text)',
        "insert into ABPerson values (1, 'Ada', 'Example', null, null), (2, null, null, null, 'Invented Org'), (3, 'Bob', null, null, null)",
        "insert into ABMultiValueLabel values (1, '_$!<Mobile>!$_'), (2, '_$!<Home>!$_')",
        "insert into ABMultiValue values (1, 1, 3, 1, '+31 6 00000001'), (2, 1, 4, 2, 'ada@example.invalid'), (3, 2, 3, null, '+31 20 0000000')",
      ]),
    },
    {
      domain: 'AppDomainGroup-group.com.apple.notes',
      path: 'NoteStore.sqlite',
      data: await notesDatabase(sqlite3),
    },
    {
      domain: 'AppDomainGroup-group.com.apple.VoiceMemos.shared',
      path: 'Recordings/20261201 090000.m4a',
      data: encoder.encode('invented audio'),
      mtime: day('2026-12-01T09:00:00Z'),
    },
    {
      domain: 'AppDomainGroup-group.com.apple.VoiceMemos.shared',
      path: 'Recordings/20261203 101500.m4a',
      data: encoder.encode('more invented audio'),
      mtime: day('2026-12-03T10:15:00Z'),
    },
    {
      domain: 'AppDomain-com.example.app',
      path: 'Documents/readme.txt',
      data: encoder.encode('Plain file.\nSecond line.'),
      mtime: day('2026-06-01T10:00:00Z'),
    },
    {
      domain: 'AppDomain-com.example.app',
      path: 'Documents/vector.svg',
      data: encoder.encode(hostileSvg),
      mtime: day('2026-06-02T10:00:00Z'),
    },
    {
      domain: 'AppDomain-com.example.app',
      path: `Documents/${hostileName}`,
      data: encoder.encode('named hostile'),
      mtime: day('2026-06-03T10:00:00Z'),
    },
    { domain: 'AppDomain-com.example.app', path: 'Documents', mtime: day('2026-06-01T10:00:00Z') },
  );
  return items;
}

async function notesDatabase(sqlite3: Sqlite3Static): Promise<Uint8Array> {
  const first = await gzip(noteBody('Shopping list\nbread\nmilk'));
  const second = await gzip(noteBody(`Second note\n${hostileText}`));
  const db = new sqlite3.oo1.DB(':memory:', 'c');
  try {
    db.exec(
      'create table ZICCLOUDSYNCINGOBJECT (Z_PK integer primary key, ZTITLE1 text, ZSNIPPET text, ZMODIFICATIONDATE1 real, ZNOTEDATA integer, ZMARKEDFORDELETION integer)',
    );
    db.exec('create table ZICNOTEDATA (Z_PK integer primary key, ZNOTE integer, ZDATA blob)');
    db.exec({ sql: 'insert into ZICNOTEDATA values (1, 1, ?), (2, 2, ?)', bind: [first, second] });
    db.exec(
      `insert into ZICCLOUDSYNCINGOBJECT values (1, 'Shopping list', 'bread milk', ${new Date('2026-11-01T10:00:00Z').getTime() / 1000 - appleEpoch}, 1, 0)`,
    );
    db.exec(
      `insert into ZICCLOUDSYNCINGOBJECT values (2, 'Second note', 'x', ${new Date('2026-11-05T10:00:00Z').getTime() / 1000 - appleEpoch}, 2, 0)`,
    );
    return sqlite3.capi.sqlite3_js_db_export(db);
  } finally {
    db.close();
  }
}
