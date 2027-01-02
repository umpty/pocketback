import type { Backup } from './backup.ts';
import { gunzip, noteText } from './notes.ts';
import { phoneBook } from './phone.ts';
import { BackupError } from './problem.ts';
import { printable, readable } from './safe.ts';
import { type Database, first, rows, run, type SqlValue } from './sql.ts';
import { streamText } from './stream.ts';

export type Section<T> =
  | { readonly status: 'ok'; readonly value: T }
  | { readonly status: 'absent' }
  | { readonly status: 'error'; readonly message: string };

export type Photo = {
  readonly row: number;
  readonly name: string;
  readonly taken: number | null;
  readonly size: number;
  readonly viewable: boolean;
};
export type Month = { readonly month: string; readonly count: number };
/** What a part says about itself. A number that a part cannot know is left out. */
export type Counts = {
  readonly shown: number;
  readonly unreadable?: number | null;
  readonly elsewhere?: number;
  readonly lost?: number;
};
type Chat = {
  readonly id: number;
  readonly title: string;
  readonly count: number;
  readonly last: number | null;
  readonly group: boolean;
};
type Attachment = { readonly name: string; readonly row: number | null };
export type Message = {
  readonly id: number;
  readonly mine: boolean;
  readonly sender: string;
  readonly when: number | null;
  readonly text: string;
  readonly attachments: readonly Attachment[];
  readonly unread: boolean;
  readonly deleted: boolean;
};
type Person = {
  readonly id: number;
  readonly name: string;
  readonly phones: readonly string[];
  readonly emails: readonly string[];
  readonly urls: readonly string[];
  readonly addresses: readonly string[];
  readonly note: string;
  readonly birthday: number | null;
};
export type Note = {
  readonly id: number;
  readonly title: string;
  readonly changed: number | null;
  readonly locked: boolean;
  readonly deleted: boolean;
};
export type Recording = {
  readonly row: number;
  readonly name: string;
  readonly taken: number | null;
  readonly size: number;
};
export type Entry = {
  readonly row: number;
  readonly domain: string;
  readonly path: string;
  readonly size: number;
  readonly mtime: number | null;
  readonly state: number;
};

const appleEpoch = 978_307_200;
const viewable = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'heif'];
const media = [...viewable, 'mov', 'mp4', 'm4v', 'dng', 'tiff', 'tif', 'bmp', 'avif', 'jp2'];

export function extension(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot < 0 ? '' : name.slice(dot + 1).toLowerCase();
}

function num(value: SqlValue | undefined): number | null {
  return typeof value === 'number' ? value : typeof value === 'bigint' ? Number(value) : null;
}

function str(value: SqlValue | undefined): string {
  return typeof value === 'string' ? value : '';
}

function failure(error: unknown): Section<never> {
  return {
    status: 'error',
    message:
      error instanceof BackupError ? error.message : 'This part of the backup cannot be read.',
  };
}

/** Seconds since 2001 as milliseconds since 1970. */
function fromApple(seconds: number | null): number | null {
  return seconds === null || !Number.isFinite(seconds) ? null : (seconds + appleEpoch) * 1000;
}

/** Newer iOS counts messages in nanoseconds, older in seconds. */
function messageDate(value: number | null): number | null {
  if (value === null || value === 0) {
    return null;
  }
  return fromApple(value > 1e11 ? value / 1e9 : value);
}

async function section<T>(work: () => Promise<Section<T>>): Promise<Section<T>> {
  try {
    return await work();
  } catch (error) {
    return failure(error);
  }
}

/** Builds the list of photos with the dates of the photo library, and says where the dates came from. */
export async function indexPhotos(
  backup: Backup,
): Promise<{ count: number; fromFiles: boolean; reason: string | undefined; elsewhere: number }> {
  const db = backup.manifest;
  run(
    db,
    'create temp table photo(row integer primary key, name text, taken integer, size integer, ok integer)',
  );
  const dates = new Map<string, number>();
  const assets: string[] = [];
  let reason: string | undefined;
  try {
    const library = await backup.database(
      'CameraRollDomain',
      'Media/PhotoData/Photos.sqlite',
      false,
    );
    if (library === undefined) {
      reason = 'The backup has no photo library, so dates are those of the files.';
    } else {
      try {
        for (const [directory, name, created] of rows(
          library.db,
          'select ZDIRECTORY, ZFILENAME, ZDATECREATED from ZASSET',
        )) {
          const when = fromApple(num(created));
          if (typeof directory === 'string' && typeof name === 'string' && when !== null) {
            dates.set(`Media/${directory}/${name}`, when);
          }
          if (typeof directory === 'string' && typeof name === 'string') {
            assets.push(`Media/${directory}/${name}`);
          }
        }
      } finally {
        library.release();
      }
    }
  } catch (error) {
    reason =
      error instanceof BackupError
        ? `The photo library cannot be read (${error.message}) so dates are those of the files.`
        : 'The photo library cannot be read, so dates are those of the files.';
  }
  const insert = db.prepare('insert into photo values (?, ?, ?, ?, ?)');
  let count = 0;
  let fromFiles = false;
  run(db, 'begin');
  try {
    for (const [row, path, size, mtime] of rows(
      db,
      "select rowid, path, size, mtime from item where flags = 1 and domain = 'CameraRollDomain' and (path like 'Media/DCIM/%' or path like 'Media/PhotoData/CPLAssets/%' or path like 'Media/PhotoData/Mutations/%')",
    )) {
      const extra = extension(str(path));
      if (!media.includes(extra)) {
        continue;
      }
      const library = dates.get(str(path));
      const when = library ?? (typeof mtime === 'number' ? mtime * 1000 : null);
      fromFiles ||= library === undefined;
      insert
        .bind([row ?? 0, str(path), when, size ?? 0, viewable.includes(extra) ? 1 : 0])
        .stepReset();
      count += 1;
    }
  } finally {
    insert.finalize();
    run(db, 'commit');
  }
  const present = new Set(rows(db, 'select name from photo').map(([path]) => str(path)));
  const elsewhere = assets.filter((path) => !present.has(path)).length;
  return { count, fromFiles, reason, elsewhere };
}

export function months(backup: Backup): Month[] {
  return rows(
    backup.manifest,
    "select coalesce(strftime('%Y-%m', taken / 1000, 'unixepoch', 'localtime'), 'unknown') as month, count(*) from photo group by month order by month desc",
  ).map(([month, count]) => ({ month: str(month), count: num(count) ?? 0 }));
}

export function photos(backup: Backup, month: string, offset: number, limit: number): Photo[] {
  const clause =
    month === 'unknown'
      ? 'taken is null'
      : "strftime('%Y-%m', taken / 1000, 'unixepoch', 'localtime') = ?";
  return rows(
    backup.manifest,
    `select row, name, taken, size, ok from photo where ${clause} order by taken, name limit ? offset ?`,
    [...(month === 'unknown' ? [] : [month]), limit, offset],
  ).map(([row, name, taken, size, ok]) => ({
    row: num(row) ?? 0,
    name: printable(str(name).slice(str(name).lastIndexOf('/') + 1)),
    taken: num(taken),
    size: num(size) ?? 0,
    viewable: ok === 1,
  }));
}

export type Conversations = {
  readonly chats: Chat[];
  readonly unread: number;
  readonly blank: number;
  readonly counts: Counts;
};

function hasTable(db: Database, name: string): boolean {
  return (
    Number(
      first(db, "select count(*) from sqlite_master where type in ('table', 'view') and name = ?", [
        name,
      ]) ?? 0,
    ) > 0
  );
}

function columnsOf(db: Database, table: string): Set<string> {
  return new Set(rows(db, `pragma table_info(${table})`).map((row) => str(row[1])));
}

type Names = (handle: string) => string;

const identity: Names = (handle) => printable(handle);
const nameCache = new WeakMap<Backup, Names>();

/**
 * Looks a number or an address up in the contacts. A name is given only when one contact fits, and a
 * number stands beside its name, so that a wrong entry in the contacts can be seen.
 */
async function namesOf(backup: Backup): Promise<Names> {
  const known = nameCache.get(backup);
  if (known !== undefined) {
    return known;
  }
  const numbers: [string, string][] = [];
  const addresses = new Map<string, Set<string>>();
  try {
    const opened = await backup.database('HomeDomain', 'Library/AddressBook/AddressBook.sqlitedb');
    if (opened !== undefined) {
      const people = personNames(opened.db);
      for (const [record, property, value] of rows(
        opened.db,
        'select record_id, property, value from ABMultiValue where property in (3, 4)',
      )) {
        const name = people.get(num(record) ?? 0) ?? '';
        const text = str(value);
        if (name !== '' && text !== '') {
          if (num(property) === 3) {
            numbers.push([text, name]);
          } else {
            const key = text.toLowerCase();
            addresses.set(key, (addresses.get(key) ?? new Set()).add(name));
          }
        }
      }
    }
  } catch {
    // The names are a help. Without them the numbers stand as they are.
  }
  const byNumber = phoneBook(numbers);
  const lookup: Names = (handle) => {
    const address = [...(addresses.get(handle.toLowerCase()) ?? [])];
    if (address.length === 1) {
      return address[0] ?? '';
    }
    const [name, second] = byNumber(handle);
    return name !== undefined && second === undefined
      ? `${name} (${identity(handle)})`
      : identity(handle);
  };
  nameCache.set(backup, lookup);
  return lookup;
}

function personNames(db: Database): Map<number, string> {
  const columns = columnsOf(db, 'ABPerson');
  const nick = columns.has('Nickname') ? 'Nickname' : 'null';
  const out = new Map<number, string>();
  for (const [id, given, middle, family, organization, nickname] of rows(
    db,
    `select ROWID, First, Middle, Last, Organization, ${nick} from ABPerson`,
  )) {
    const full = [given, middle, family]
      .map(str)
      .filter((part) => part !== '')
      .join(' ');
    out.set(num(id) ?? 0, printable(full || str(organization) || str(nickname)));
  }
  return out;
}

/** Marks that stand in a text where a picture or a part of an app belongs. */
const placeholders = /[\uFFFC\uFFFD]/g;

type Words = { readonly text: string; readonly gap?: 'unread' | 'blank' };

type Told = {
  readonly text: SqlValue | undefined;
  readonly body: SqlValue | undefined;
  readonly kind: SqlValue | undefined;
  readonly action: SqlValue | undefined;
  readonly title: SqlValue | undefined;
  readonly retracted: SqlValue | undefined;
  readonly app: SqlValue | undefined;
  readonly attached: boolean;
};

/** What happened in a group. Type 1 is about a member, type 3 about the sender or the photo. */
function groupEvent(type: number, action: number | null, who: string): string {
  if (type === 1 && action === 0) {
    return who === '' ? 'Added somebody to the group' : `Added to the group: ${who}`;
  }
  if (type === 1 && action === 1) {
    return who === '' ? 'Removed somebody from the group' : `Removed from the group: ${who}`;
  }
  const own = ['Left the group', 'Changed the group photo', 'Removed the group photo'];
  return (type === 3 && action !== null ? own[action] : undefined) ?? 'Group changed';
}

/** The words of a message, or what it is when it has none. Nothing is left as an empty block. */
function words(message: Told, who: () => string): Words {
  const typed = message.body instanceof Uint8Array ? streamText(message.body) : undefined;
  const written = str(message.text) || (typed ?? '');
  if (written.replace(placeholders, '') !== '') {
    return { text: readable(written) };
  }
  const type = num(message.kind) ?? 0;
  if (type === 1 || type === 3) {
    return { text: groupEvent(type, num(message.action), who()) };
  }
  if (type === 2) {
    return { text: `Renamed the group to \u201C${readable(str(message.title))}\u201D` };
  }
  if ((num(message.retracted) ?? 0) > 0) {
    return { text: 'Message withdrawn' };
  }
  if (str(message.app) !== '') {
    return { text: 'Message of an app, not shown', gap: 'blank' };
  }
  if (message.attached) {
    return { text: '' };
  }
  return message.body instanceof Uint8Array && typed === undefined
    ? { text: '', gap: 'unread' }
    : { text: 'Message without text', gap: 'blank' };
}

const loose = -1;
const looseTitle = 'Without a conversation';

export async function chats(backup: Backup): Promise<Section<Conversations>> {
  return section(async () => {
    const opened = await backup.database('HomeDomain', 'Library/SMS/sms.db');
    if (opened === undefined) {
      return { status: 'absent' };
    }
    const { db } = opened;
    const name = await namesOf(backup);
    const recoverable = hasTable(db, 'chat_recoverable_message_join');
    const members = new Map<number, string[]>();
    for (const [chat, handle] of rows(
      db,
      'select j.chat_id, h.id from chat_handle_join j join handle h on h.ROWID = j.handle_id order by j.chat_id, h.ROWID',
    )) {
      const list = members.get(num(chat) ?? 0) ?? [];
      list.push(name(str(handle)));
      members.set(num(chat) ?? 0, list);
    }
    const style = columnsOf(db, 'chat').has('style') ? 'c.style' : 'null';
    const joins = recoverable
      ? 'select chat_id, message_id from chat_message_join union all select chat_id, message_id from chat_recoverable_message_join'
      : 'select chat_id, message_id from chat_message_join';
    const result: Chat[] = rows(
      db,
      `select c.ROWID, c.chat_identifier, c.display_name, ${style}, count(m.ROWID), max(m.date)
       from chat c left join (${joins}) j on j.chat_id = c.ROWID left join message m on m.ROWID = j.message_id
       group by c.ROWID order by max(m.date) desc`,
    ).map(([id, identifier, display, kind, count, last]) => {
      const list = members.get(num(id) ?? 0) ?? [];
      const group = num(kind) === 43 || list.length > 1;
      const named = str(display);
      const title =
        named !== ''
          ? named
          : group && list.length > 0
            ? list.join(', ')
            : (list[0] ?? str(identifier) ?? 'Conversation');
      return {
        id: num(id) ?? 0,
        title: printable(title === '' ? 'Conversation' : title),
        count: num(count) ?? 0,
        last: messageDate(num(last)),
        group,
      };
    });
    const strays = Number(
      first(
        db,
        `select count(*) from message where ROWID not in (select message_id from chat_message_join)${recoverable ? ' and ROWID not in (select message_id from chat_recoverable_message_join)' : ''}`,
      ) ?? 0,
    );
    if (strays > 0) {
      result.push({ id: loose, title: looseTitle, count: strays, last: null, group: false });
    }
    const columns = columnsOf(db, 'message');
    const pick = (column: string): string => (columns.has(column) ? `m.${column}` : 'null');
    const gaps = { unread: 0, blank: 0 };
    for (const [text, body, kind, retracted, app, attached] of rows(
      db,
      `select m.text, m.attributedBody, ${pick('item_type')}, ${pick('date_retracted')}, ${pick('balloon_bundle_id')},
         exists(select 1 from message_attachment_join j where j.message_id = m.ROWID)
       from message m where replace(replace(coalesce(m.text, ''), char(65532), ''), char(65533), '') = ''`,
    )) {
      const { gap } = words(
        {
          text,
          body,
          kind,
          action: null,
          title: null,
          retracted,
          app,
          attached: attached === 1,
        },
        () => '',
      );
      if (gap !== undefined) {
        gaps[gap] += 1;
      }
    }
    const unreadable = gaps.unread + gaps.blank;
    const shown = Number(first(db, 'select count(*) from message') ?? 0) - unreadable;
    const paths = await attachmentRows(backup);
    let lost = 0;
    for (const [filename] of rows(
      db,
      'select filename from attachment where filename is not null',
    )) {
      if (!paths.has(attachmentPath(str(filename)))) {
        lost += 1;
      }
    }
    return {
      status: 'ok',
      value: { chats: result, ...gaps, counts: { shown, unreadable, lost } },
    };
  });
}

function attachmentPath(filename: string): string {
  return filename.replace(/^~\//, '');
}

const attachmentCache = new WeakMap<Backup, Map<string, number>>();

function attachmentRows(backup: Backup): Promise<Map<string, number>> {
  let found = attachmentCache.get(backup);
  if (found === undefined) {
    found = new Map(
      rows(
        backup.manifest,
        "select path, rowid from item where flags = 1 and path like 'Library/SMS/Attachments/%'",
      ).map(([path, row]) => [str(path), num(row) ?? 0]),
    );
    attachmentCache.set(backup, found);
  }
  return Promise.resolve(found);
}

export type Page = { readonly messages: Message[]; readonly more: boolean };

export async function messages(
  backup: Backup,
  chat: number,
  offset: number,
  limit: number,
): Promise<Section<Page>> {
  return section(async () => {
    const opened = await backup.database('HomeDomain', 'Library/SMS/sms.db');
    if (opened === undefined) {
      return { status: 'absent' };
    }
    const { db } = opened;
    const name = await namesOf(backup);
    const columns = columnsOf(db, 'message');
    const pick = (column: string): string => (columns.has(column) ? `m.${column}` : 'null');
    const recoverable = hasTable(db, 'chat_recoverable_message_join');
    const source =
      chat === loose
        ? `select m.ROWID as id, 0 as deleted from message m where m.ROWID not in (select message_id from chat_message_join)${recoverable ? ' and m.ROWID not in (select message_id from chat_recoverable_message_join)' : ''}`
        : `select message_id as id, 0 as deleted from chat_message_join where chat_id = ?1${recoverable ? ' union all select message_id, 1 from chat_recoverable_message_join where chat_id = ?1' : ''}`;
    const bind = chat === loose ? [limit + 1, offset] : [chat, limit + 1, offset];
    const placeholders = chat === loose ? '?1 offset ?2' : '?2 offset ?3';
    const list = rows(
      db,
      `select m.ROWID, m.is_from_me, m.date, m.text, m.attributedBody, ${pick('balloon_bundle_id')}, ${pick('handle_id')}, ${pick('item_type')}, ${pick('group_title')}, ${pick('date_retracted')}, ${pick('other_handle')}, ${pick('group_action_type')}, j.deleted
       from (${source}) j join message m on m.ROWID = j.id order by m.date, m.ROWID limit ${placeholders}`,
      bind,
    );
    const handles = new Map(
      rows(db, 'select ROWID, id from handle').map(([id, handle]) => [num(id) ?? 0, str(handle)]),
    );
    const paths = await attachmentRows(backup);
    const attachments = new Map<number, Attachment[]>();
    const ids = list.slice(0, limit).map((row) => num(row[0]) ?? 0);
    if (ids.length > 0) {
      for (const [message, transfer, filename] of rows(
        db,
        `select j.message_id, a.transfer_name, a.filename from message_attachment_join j join attachment a on a.ROWID = j.attachment_id where j.message_id in (${ids.join(',')}) order by j.message_id, a.ROWID`,
      )) {
        const path = attachmentPath(str(filename));
        const row = paths.get(path);
        const label = str(transfer) || path.slice(path.lastIndexOf('/') + 1) || 'Attachment';
        const found = attachments.get(num(message) ?? 0) ?? [];
        found.push({ name: printable(label), row: row ?? null });
        attachments.set(num(message) ?? 0, found);
      }
    }
    const person = (id: number | null): string => {
      const handle = id === null ? undefined : handles.get(id);
      return handle === undefined ? '' : name(handle);
    };
    const page = list.slice(0, limit).map((row) => {
      const [id, mine, date, text, body, app, handle, kind, title, retracted, other, action, gone] =
        row;
      const found = attachments.get(num(id) ?? 0) ?? [];
      const told = words(
        { text, body, kind, action, title, retracted, app, attached: found.length > 0 },
        () => person(num(other)),
      );
      const sentByMe = mine === 1;
      return {
        id: num(id) ?? 0,
        mine: sentByMe,
        sender: sentByMe ? 'Me' : person(num(handle)),
        when: messageDate(num(date)),
        text: told.text,
        attachments: found,
        unread: told.gap === 'unread',
        deleted: num(gone) === 1,
      };
    });
    return { status: 'ok', value: { messages: page, more: list.length > limit } };
  });
}

export type People = { readonly people: Person[]; readonly counts: Counts };

export async function contacts(backup: Backup): Promise<Section<People>> {
  return section(async () => {
    const opened = await backup.database('HomeDomain', 'Library/AddressBook/AddressBook.sqlitedb');
    if (opened === undefined) {
      return { status: 'absent' };
    }
    const { db } = opened;
    const columns = columnsOf(db, 'ABPerson');
    const pick = (column: string): string => (columns.has(column) ? column : 'null');
    const names = personNames(db);
    const entries = hasTable(db, 'ABMultiValueEntry') && hasTable(db, 'ABMultiValueEntryKey');
    const list = rows(db, `select ROWID, ${pick('Note')}, ${pick('Birthday')} from ABPerson`).map(
      ([id, note, birthday]) => {
        const number = num(id) ?? 0;
        const values = (property: number): string[] =>
          rows(
            db,
            'select value from ABMultiValue where record_id = ? and property = ? and value is not null order by UID',
            [number, property],
          ).map(([value]) => printable(str(value)));
        const addresses = entries
          ? rows(
              db,
              'select UID from ABMultiValue where record_id = ? and property = 5 order by UID',
              [number],
            ).map(([uid]) =>
              rows(
                db,
                'select e.value from ABMultiValueEntry e join ABMultiValueEntryKey k on k.ROWID = e.key where e.parent_id = ? order by k.ROWID',
                [num(uid) ?? 0],
              )
                .map(([value]) => printable(str(value)))
                .filter((part) => part !== '')
                .join(', '),
            )
          : [];
        return {
          id: number,
          name: names.get(number) ?? '',
          phones: values(3),
          emails: values(4),
          urls: values(22),
          addresses: addresses.filter((line) => line !== ''),
          note: readable(str(note)),
          birthday: fromApple(num(birthday)),
        };
      },
    );
    const sorted = list.sort((one, two) => one.name.localeCompare(two.name));
    return {
      status: 'ok',
      value: {
        people: sorted.map((person) => ({
          ...person,
          name: person.name === '' ? 'No name' : person.name,
        })),
        counts: { shown: sorted.length },
      },
    };
  });
}

const noteDomain = 'AppDomainGroup-group.com.apple.notes';
const oldNotes = 'Library/Notes/notes.sqlite';

/** The columns of a table by name, with null for one that this version of the database lacks. */
function picker(db: Database, table: string, prefix = ''): (column: string) => string {
  const columns = columnsOf(db, table);
  return (column) => (columns.has(column) ? `${prefix}${column}` : 'null');
}

/** The notes of today. Those in Recently Deleted are listed with a mark, those that were purged are not. */
async function currentNotes(backup: Backup): Promise<Note[] | undefined> {
  const opened = await backup.database(noteDomain, 'NoteStore.sqlite');
  if (opened === undefined) {
    return undefined;
  }
  const { db } = opened;
  const pick = picker(db, 'ZICCLOUDSYNCINGOBJECT', 'o.');
  const folder = columnsOf(db, 'ZICCLOUDSYNCINGOBJECT').has('ZFOLDERTYPE')
    ? `(select f.ZFOLDERTYPE from ZICCLOUDSYNCINGOBJECT f where f.Z_PK = ${pick('ZFOLDER')})`
    : 'null';
  return rows(
    db,
    `select o.Z_PK, coalesce(${pick('ZTITLE1')}, ${pick('ZSNIPPET')}, 'Note'), ${pick('ZMODIFICATIONDATE1')}, ${pick('ZISPASSWORDPROTECTED')}, ${folder}
     from ZICCLOUDSYNCINGOBJECT o where o.ZNOTEDATA is not null and coalesce(${pick('ZMARKEDFORDELETION')}, 0) = 0 order by 3 desc`,
  ).map(([id, title, changed, lock, kind]) => ({
    id: num(id) ?? 0,
    title: printable(str(title)),
    changed: fromApple(num(changed)),
    locked: num(lock) === 1,
    deleted: num(kind) === 1,
  }));
}

/** The notes of an older iOS. Their ids are negative, which keeps the two apart. */
async function earlierNotes(backup: Backup): Promise<Note[] | undefined> {
  const opened = await backup.database('HomeDomain', oldNotes);
  if (opened === undefined) {
    return undefined;
  }
  const pick = picker(opened.db, 'ZNOTE');
  return rows(
    opened.db,
    `select Z_PK, coalesce(${pick('ZTITLE')}, ${pick('ZSUMMARY')}, 'Note'), ${pick('ZMODIFICATIONDATE')}, ${pick('ZDELETEDFLAG')} from ZNOTE order by 3 desc`,
  ).map(([id, title, changed, gone]) => ({
    id: -(num(id) ?? 0),
    title: printable(str(title)),
    changed: fromApple(num(changed)),
    locked: false,
    deleted: num(gone) === 1,
  }));
}

export async function notes(backup: Backup): Promise<Section<Note[]>> {
  return section(async () => {
    const current = await currentNotes(backup);
    let earlier: Note[] | undefined;
    try {
      earlier = await earlierNotes(backup);
    } catch (error) {
      // Without anything else to list, an empty list would say that there were no notes.
      if (current === undefined || current.length === 0) {
        throw error;
      }
      backup.warnings.add('Old notes: notes.sqlite cannot be read, so its notes are not listed.');
    }
    return current === undefined && earlier === undefined
      ? { status: 'absent' }
      : { status: 'ok', value: [...(current ?? []), ...(earlier ?? [])] };
  });
}

function plainHtml(html: string): string {
  const entities: Readonly<Record<string, string>> = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: ' ',
  };
  let text = html.replace(/<(br|\/p|\/div|\/li)\s*\/?>/gi, '\n');
  for (let before = ''; before !== text; ) {
    before = text;
    text = text.replace(/<[^<>]*>/g, '');
  }
  return text
    .replace(/&(#39|[a-z]+);/gi, (whole, name: string) =>
      name === '#39' ? "'" : (entities[name.toLowerCase()] ?? whole),
    )
    .trim();
}

export async function noteBody(backup: Backup, id: number): Promise<Section<string>> {
  return section(async () => {
    if (id < 0) {
      const old = await backup.database('HomeDomain', oldNotes);
      const html =
        old === undefined
          ? undefined
          : rows(
              old.db,
              'select b.ZCONTENT from ZNOTE n join ZNOTEBODY b on b.Z_PK = n.ZBODY where n.Z_PK = ?',
              [-id],
            )[0]?.[0];
      if (typeof html !== 'string') {
        throw new BackupError('damaged', 'This note has no text in the backup.');
      }
      return { status: 'ok', value: readable(plainHtml(html)) };
    }
    const opened = await backup.database(noteDomain, 'NoteStore.sqlite');
    if (opened === undefined) {
      return { status: 'absent' };
    }
    const columns = columnsOf(opened.db, 'ZICCLOUDSYNCINGOBJECT');
    if (
      columns.has('ZISPASSWORDPROTECTED') &&
      num(
        first(opened.db, 'select ZISPASSWORDPROTECTED from ZICCLOUDSYNCINGOBJECT where Z_PK = ?', [
          id,
        ]),
      ) === 1
    ) {
      throw new BackupError(
        'damaged',
        'This note is locked with a password, and its text is not readable here.',
      );
    }
    const data = rows(
      opened.db,
      'select d.ZDATA from ZICNOTEDATA d join ZICCLOUDSYNCINGOBJECT o on o.ZNOTEDATA = d.Z_PK where o.Z_PK = ?',
      [id],
    )[0]?.[0];
    if (!(data instanceof Uint8Array)) {
      throw new BackupError('damaged', 'This note has no text in the backup.');
    }
    return { status: 'ok', value: readable(noteText(await gunzip(data))) };
  });
}

export function recordings(backup: Backup): Recording[] {
  return rows(
    backup.manifest,
    "select rowid, path, mtime, size from item where flags = 1 and (path like 'Recordings/%' or path like 'Library/Recordings/%' or path like 'Media/Recordings/%') order by mtime desc",
  )
    .filter(([, path]) => ['m4a', 'caf', 'amr', 'wav', 'aac', 'mp3'].includes(extension(str(path))))
    .map(([row, path, mtime, size]) => ({
      row: num(row) ?? 0,
      name: printable(str(path).slice(str(path).lastIndexOf('/') + 1)),
      taken: typeof mtime === 'number' ? mtime * 1000 : null,
      size: num(size) ?? 0,
    }));
}

/** The rows of every photo in a month, for choosing them all at once. */
export function photoRows(backup: Backup, month: string): { row: number; name: string }[] {
  const clause =
    month === 'unknown'
      ? 'taken is null'
      : "strftime('%Y-%m', taken / 1000, 'unixepoch', 'localtime') = ?";
  return rows(
    backup.manifest,
    `select row, name from photo where ${clause}`,
    month === 'unknown' ? [] : [month],
  ).map(([row, name]) => ({
    row: num(row) ?? 0,
    name: printable(str(name).slice(str(name).lastIndexOf('/') + 1)),
  }));
}

export function photoCounts(backup: Backup, elsewhere: number): Counts {
  const unreadable = Number(
    first(
      backup.manifest,
      'select count(*) from photo p join entry e on e.rowid = p.row where e.state <> 0',
    ) ?? 0,
  );
  const listed = Number(first(backup.manifest, 'select count(*) from photo') ?? 0);
  return { shown: listed - unreadable, unreadable, elsewhere };
}

function escaped(text: string): string {
  return text.replace(/[\\%_]/g, (character) => `\\${character}`);
}

export function files(
  backup: Backup,
  filter: string,
  offset: number,
  limit: number,
): { entries: Entry[]; total: number } {
  const like = `%${escaped(filter.toLowerCase())}%`;
  const where = "flags = 1 and lower(domain || '/' || path) like ? escape '\\'";
  const total = Number(
    first(backup.manifest, `select count(*) from item where ${where}`, [like]) ?? 0,
  );
  const entries = rows(
    backup.manifest,
    `select rowid, domain, path, size, mtime, state from item where ${where} order by domain, path limit ? offset ?`,
    [like, limit, offset],
  ).map(([row, domain, path, size, mtime, state]) => ({
    row: num(row) ?? 0,
    domain: printable(str(domain)),
    path: printable(str(path)),
    size: num(size) ?? 0,
    mtime: typeof mtime === 'number' ? mtime * 1000 : null,
    state: num(state) ?? 0,
  }));
  return { entries, total };
}

export function counts(backup: Backup): { files: number; folders: number } {
  return {
    files: Number(first(backup.manifest, 'select count(*) from item where flags = 1') ?? 0),
    folders: Number(first(backup.manifest, 'select count(*) from item where flags <> 1') ?? 0),
  };
}
