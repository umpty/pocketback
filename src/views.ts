import type { Backup } from './backup.ts';
import { gunzip, noteText } from './notes.ts';
import { BackupError } from './problem.ts';
import { printable, readable } from './safe.ts';
import { first, rows, run, type SqlValue } from './sql.ts';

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
type Chat = {
  readonly id: number;
  readonly title: string;
  readonly count: number;
  readonly last: number | null;
};
export type Message = {
  readonly id: number;
  readonly mine: boolean;
  readonly when: number | null;
  readonly text: string;
  readonly attachments: number;
  readonly unread: boolean;
};
export type Person = {
  readonly id: number;
  readonly name: string;
  readonly phones: readonly string[];
  readonly emails: readonly string[];
};
export type Note = { readonly id: number; readonly title: string; readonly changed: number | null };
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
const viewable = ['png', 'jpg', 'jpeg', 'gif', 'webp'];
const media = [
  ...viewable,
  'heic',
  'heif',
  'mov',
  'mp4',
  'm4v',
  'dng',
  'tiff',
  'tif',
  'bmp',
  'avif',
  'jp2',
];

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
): Promise<{ count: number; fromFiles: boolean; reason: string | undefined }> {
  const db = backup.manifest;
  run(
    db,
    'create temp table photo(row integer primary key, name text, taken integer, size integer, ok integer)',
  );
  const dates = new Map<string, number>();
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
      "select rowid, path, size, mtime from entry where flags = 1 and domain = 'CameraRollDomain' and path like 'Media/DCIM/%'",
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
  return { count, fromFiles, reason };
}

export function months(backup: Backup): Month[] {
  return rows(
    backup.manifest,
    "select coalesce(strftime('%Y-%m', taken / 1000, 'unixepoch'), 'unknown') as month, count(*) from photo group by month order by month desc",
  ).map(([month, count]) => ({ month: str(month), count: num(count) ?? 0 }));
}

export function photos(backup: Backup, month: string, offset: number, limit: number): Photo[] {
  const clause =
    month === 'unknown' ? 'taken is null' : "strftime('%Y-%m', taken / 1000, 'unixepoch') = ?";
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

export type Conversations = { readonly chats: Chat[]; readonly unread: number };

export async function chats(backup: Backup): Promise<Section<Conversations>> {
  return section(async () => {
    const opened = await backup.database('HomeDomain', 'Library/SMS/sms.db');
    if (opened === undefined) {
      return { status: 'absent' };
    }
    const { db } = opened;
    try {
      const result = rows(
        db,
        `select c.ROWID, coalesce(nullif(c.display_name, ''), c.chat_identifier, 'Conversation'), count(m.ROWID), max(m.date)
         from chat c left join chat_message_join j on j.chat_id = c.ROWID left join message m on m.ROWID = j.message_id
         group by c.ROWID order by max(m.date) desc`,
      ).map(([id, title, count, last]) => ({
        id: num(id) ?? 0,
        title: printable(str(title)),
        count: num(count) ?? 0,
        last: messageDate(num(last)),
      }));
      const unread = Number(
        first(
          db,
          "select count(*) from message where (text is null or text = '') and attributedBody is not null",
        ) ?? 0,
      );
      return { status: 'ok', value: { chats: result, unread } };
    } finally {
      opened.release();
    }
  });
}

export async function messages(
  backup: Backup,
  chat: number,
  offset: number,
  limit: number,
): Promise<Section<Message[]>> {
  return section(async () => {
    const opened = await backup.database('HomeDomain', 'Library/SMS/sms.db');
    if (opened === undefined) {
      return { status: 'absent' };
    }
    try {
      const list = rows(
        opened.db,
        `select m.ROWID, m.is_from_me, m.date, m.text, m.attributedBody is not null, m.cache_has_attachments
         from message m join chat_message_join j on j.message_id = m.ROWID where j.chat_id = ? order by m.date, m.ROWID limit ? offset ?`,
        [chat, limit, offset],
      ).map(([id, mine, date, text, body, attached]) => {
        const plain = typeof text === 'string' && text !== '' ? readable(text) : '';
        return {
          id: num(id) ?? 0,
          mine: mine === 1,
          when: messageDate(num(date)),
          text: plain,
          attachments: num(attached) ?? 0,
          unread: plain === '' && body === 1,
        };
      });
      return { status: 'ok', value: list };
    } finally {
      opened.release();
    }
  });
}

export async function contacts(backup: Backup): Promise<Section<Person[]>> {
  return section(async () => {
    const opened = await backup.database('HomeDomain', 'Library/AddressBook/AddressBook.sqlitedb');
    if (opened === undefined) {
      return { status: 'absent' };
    }
    try {
      const list = rows(
        opened.db,
        'select ROWID, First, Middle, Last, Organization from ABPerson order by coalesce(Last, First, Organization), First',
      ).map(([id, given, middle, family, organization]) => {
        const number = num(id) ?? 0;
        const values = (property: number): string[] =>
          rows(
            opened.db,
            'select value from ABMultiValue where record_id = ? and property = ? order by UID',
            [number, property],
          ).map(([value]) => printable(str(value)));
        const name =
          [given, middle, family]
            .map(str)
            .filter((part) => part !== '')
            .join(' ') || str(organization);
        return { id: number, name: printable(name), phones: values(3), emails: values(4) };
      });
      return { status: 'ok', value: list };
    } finally {
      opened.release();
    }
  });
}

const noteDomain = 'AppDomainGroup-group.com.apple.notes';

export async function notes(backup: Backup): Promise<Section<Note[]>> {
  return section(async () => {
    const opened = await backup.database(noteDomain, 'NoteStore.sqlite');
    if (opened === undefined) {
      return { status: 'absent' };
    }
    try {
      const list = rows(
        opened.db,
        "select Z_PK, coalesce(ZTITLE1, ZSNIPPET, 'Note'), ZMODIFICATIONDATE1 from ZICCLOUDSYNCINGOBJECT where ZNOTEDATA is not null and coalesce(ZMARKEDFORDELETION, 0) = 0 order by ZMODIFICATIONDATE1 desc",
      ).map(([id, title, changed]) => ({
        id: num(id) ?? 0,
        title: printable(str(title)),
        changed: fromApple(num(changed)),
      }));
      return { status: 'ok', value: list };
    } finally {
      opened.release();
    }
  });
}

export async function noteBody(backup: Backup, id: number): Promise<Section<string>> {
  return section(async () => {
    const opened = await backup.database(noteDomain, 'NoteStore.sqlite');
    if (opened === undefined) {
      return { status: 'absent' };
    }
    try {
      const data = rows(
        opened.db,
        'select d.ZDATA from ZICNOTEDATA d join ZICCLOUDSYNCINGOBJECT o on o.ZNOTEDATA = d.Z_PK where o.Z_PK = ?',
        [id],
      )[0]?.[0];
      if (!(data instanceof Uint8Array)) {
        throw new BackupError('damaged', 'This note has no text in the backup.');
      }
      return { status: 'ok', value: readable(noteText(await gunzip(data))) };
    } finally {
      opened.release();
    }
  });
}

export function recordings(backup: Backup): Recording[] {
  return rows(
    backup.manifest,
    "select rowid, path, mtime, size from entry where flags = 1 and (path like 'Recordings/%' or path like 'Library/Recordings/%') order by mtime desc",
  )
    .filter(([, path]) => ['m4a', 'caf', 'amr', 'wav', 'aac', 'mp3'].includes(extension(str(path))))
    .map(([row, path, mtime, size]) => ({
      row: num(row) ?? 0,
      name: printable(str(path).slice(str(path).lastIndexOf('/') + 1)),
      taken: typeof mtime === 'number' ? mtime * 1000 : null,
      size: num(size) ?? 0,
    }));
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
    first(backup.manifest, `select count(*) from entry where ${where}`, [like]) ?? 0,
  );
  const entries = rows(
    backup.manifest,
    `select rowid, domain, path, size, mtime, state from entry where ${where} order by domain, path limit ? offset ?`,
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
    files: Number(first(backup.manifest, 'select count(*) from entry where flags = 1') ?? 0),
    folders: Number(first(backup.manifest, 'select count(*) from entry where flags <> 1') ?? 0),
  };
}
