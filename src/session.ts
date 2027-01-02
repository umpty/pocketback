import { Backup, examine, type Info, type Origin, type Progress, states } from './backup.ts';
import { plural } from './format.ts';
import { BackupError } from './problem.ts';
import { archivePath, fileName, printable } from './safe.ts';
import { first, rows, type Sqlite3Static } from './sql.ts';
import * as views from './views.ts';
import { type ZipEntry, zip } from './zip.ts';

export type Files = readonly (readonly [string, Blob])[];

/** What the page tells the worker about the folder: every name, and the few small files that are needed at once. */
export type Listing = { readonly names: readonly string[]; readonly eager: Files };

export type Fetch = (path: string) => Promise<Blob | undefined>;
export type Sink = (chunk: Uint8Array) => Promise<void>;

export type Summary = {
  readonly info: Info;
  readonly files: number;
  readonly folders: number;
  readonly photos: number;
  readonly recordings: number;
  readonly closedClasses: number;
};

type Group = {
  readonly kind: string;
  readonly count: number;
  readonly names: readonly string[];
};
export type Report = {
  readonly total: number;
  readonly checked: number;
  readonly done: boolean;
  readonly groups: readonly Group[];
  readonly notes: readonly string[];
};

export type Preview = {
  readonly kind: 'image' | 'audio' | 'text';
  readonly type: string;
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly note: string | undefined;
};

const types: Readonly<Record<string, readonly ['image' | 'audio' | 'text', string]>> = {
  png: ['image', 'image/png'],
  jpg: ['image', 'image/jpeg'],
  jpeg: ['image', 'image/jpeg'],
  gif: ['image', 'image/gif'],
  webp: ['image', 'image/webp'],
  heic: ['image', 'image/heic'],
  heif: ['image', 'image/heif'],
  m4a: ['audio', 'audio/mp4'],
  mp3: ['audio', 'audio/mpeg'],
  wav: ['audio', 'audio/wav'],
  aac: ['audio', 'audio/aac'],
  txt: ['text', 'text/plain'],
  md: ['text', 'text/plain'],
  csv: ['text', 'text/plain'],
  json: ['text', 'text/plain'],
  log: ['text', 'text/plain'],
  xml: ['text', 'text/plain'],
  plist: ['text', 'text/plain'],
  svg: ['text', 'text/plain'],
  html: ['text', 'text/plain'],
  js: ['text', 'text/plain'],
};

const previewLimit = 48 * 1024 * 1024;
const textLimit = 2 * 1024 * 1024;
const batch = 200;
const examples = 50;

/** One line for a part: what is shown, what is in the backup but cannot be read, and what is not in it. */
export function describeCounts(counts: views.Counts): string {
  const { shown, unreadable, elsewhere, lost } = counts;
  const parts = [`${shown} shown`];
  if (unreadable !== undefined) {
    parts.push(
      unreadable === null
        ? 'still checking which can be read'
        : `${unreadable} in the backup but not readable`,
    );
  }
  if (elsewhere !== undefined) {
    parts.push(`${elsewhere} only in iCloud`);
  }
  if (lost !== undefined) {
    parts.push(`${lost} ${plural(lost, 'attachment', 'attachments')} not in the backup`);
  }
  return parts.join(', ');
}

function need(backup: Backup | undefined): Backup {
  if (backup === undefined) {
    throw new BackupError('damaged', 'No backup is open.');
  }
  return backup;
}

/** Everything the page can ask of an opened backup. It lives in a worker, so the page never waits on it. */
export class Session {
  private backup: Backup | undefined;
  private readonly sqlite3: Sqlite3Static;
  private origin: Origin = new Map();
  private readonly fetch: Fetch | undefined;
  private checked = 0;
  private done = false;
  private chatNotes = { unread: 0, blank: 0 };
  private photoNote: string | undefined;
  private photoElsewhere = 0;
  private readonly parts = new Map<string, views.Counts>();

  constructor(sqlite3: Sqlite3Static, fetch?: Fetch) {
    this.sqlite3 = sqlite3;
    this.fetch = fetch;
  }

  private fromListing(listing: Listing): Origin {
    const names = new Set(listing.names);
    const eager = new Map(listing.eager);
    const fetch = this.fetch;
    return {
      has: (path) => names.has(path),
      get: async (path) => eager.get(path) ?? (fetch === undefined ? undefined : fetch(path)),
    };
  }

  async inspect(files: Files | Listing): Promise<Info> {
    this.origin = 'names' in files ? this.fromListing(files) : new Map(files);
    return examine(this.origin);
  }

  async open(password: Uint8Array, progress: Progress): Promise<Summary> {
    this.close();
    const backup = await Backup.open(this.sqlite3, this.origin, password, progress);
    this.backup = backup;
    const index = await views.indexPhotos(backup);
    this.photoElsewhere = index.elsewhere;
    this.photoNote =
      index.reason ??
      (index.fromFiles
        ? 'Some photos have no date in the photo library, so the date of the file is used.'
        : undefined);
    const { files, folders } = views.counts(backup);
    return {
      info: backup.info,
      files,
      folders,
      photos: index.count,
      recordings: views.recordings(backup).length,
      closedClasses: backup.locked.length,
    };
  }

  months(): views.Month[] {
    return views.months(need(this.backup));
  }

  photos(month: string, offset: number, limit: number): views.Photo[] {
    return views.photos(need(this.backup), month, offset, limit);
  }

  photoCounts(): views.Counts {
    const found = views.photoCounts(need(this.backup), this.photoElsewhere);
    // A photo shows as unreadable only after it was read, so before the check there is no number yet.
    const counts = this.done ? found : { ...found, unreadable: null };
    this.parts.set('Photos', counts);
    return counts;
  }

  photoRows(month: string): { row: number; name: string }[] {
    return views.photoRows(need(this.backup), month);
  }

  async chats(): Promise<views.Section<views.Conversations>> {
    const result = await views.chats(need(this.backup));
    if (result.status === 'ok') {
      this.chatNotes = { unread: result.value.unread, blank: result.value.blank };
      this.parts.set('Messages', result.value.counts);
    }
    return result;
  }

  messages(chat: number, offset: number, limit: number): Promise<views.Section<views.Page>> {
    return views.messages(need(this.backup), chat, offset, limit);
  }

  async contacts(): Promise<views.Section<views.People>> {
    const result = await views.contacts(need(this.backup));
    if (result.status === 'ok') {
      this.parts.set('Contacts', result.value.counts);
    }
    return result;
  }

  /** Lets go of the databases that were opened, so that only what is on the screen is held. */
  trim(): void {
    this.backup?.release();
  }

  notes(): Promise<views.Section<views.Note[]>> {
    return views.notes(need(this.backup));
  }

  noteBody(id: number): Promise<views.Section<string>> {
    return views.noteBody(need(this.backup), id);
  }

  recordings(): views.Recording[] {
    return views.recordings(need(this.backup));
  }

  list(filter: string, offset: number, limit: number): { entries: views.Entry[]; total: number } {
    return views.files(need(this.backup), filter, offset, limit);
  }

  async preview(row: number): Promise<Preview | undefined> {
    const backup = need(this.backup);
    const path = String(
      first(backup.manifest, 'select path from item where rowid = ?', [row]) ?? '',
    );
    const known = types[views.extension(path)];
    if (known === undefined) {
      return undefined;
    }
    const { bytes, recorded } = await backup.bytes(row, previewLimit);
    const note =
      recorded === bytes.length
        ? undefined
        : 'The size in the backup list differs from the real size.';
    if (known[0] === 'text') {
      const cut = bytes.length > textLimit;
      return {
        kind: 'text',
        type: known[1],
        bytes: bytes.slice(0, textLimit),
        note: cut ? 'Only the start is shown.' : note,
      };
    }
    return { kind: known[0], type: known[1], bytes, note };
  }

  async save(row: number, sink: Sink): Promise<{ size: number; note: string | undefined }> {
    const backup = need(this.backup);
    const opened = await backup.open(row);
    for await (const piece of opened.chunks) {
      await sink(piece);
    }
    return {
      size: opened.size,
      note:
        opened.size === opened.recorded
          ? undefined
          : 'The size in the backup list differs from the real size.',
    };
  }

  async archive(
    selection: readonly number[],
    sink: Sink,
  ): Promise<{ written: number; left: { name: string; why: string }[] }> {
    const backup = need(this.backup);
    const left: { name: string; why: string }[] = [];
    const names = new Set<string>();
    let written = 0;
    const entries = async function* (): AsyncGenerator<ZipEntry> {
      for (const row of selection) {
        const found = rows(
          backup.manifest,
          'select domain, path, mtime from item where rowid = ? and flags = 1',
          [row],
        )[0];
        if (found === undefined) {
          continue;
        }
        const label = printable(`${String(found[0])}/${String(found[1])}`);
        try {
          const opened = await backup.open(row);
          let name = archivePath(String(found[0]), String(found[1]));
          for (let again = 2; names.has(name); again += 1) {
            name = `${archivePath(String(found[0]), String(found[1]))} (${again})`;
          }
          names.add(name);
          written += 1;
          yield {
            name,
            mtime: typeof found[2] === 'number' ? found[2] : null,
            size: opened.size,
            chunks: opened.chunks,
          };
        } catch (error) {
          left.push({
            name: label,
            why: error instanceof BackupError ? error.message : 'It could not be read.',
          });
        }
      }
    };
    for await (const chunk of zip(entries())) {
      await sink(chunk);
    }
    return { written, left };
  }

  /** Reads the end of every file once, which is where damage and a wrong key show. It runs in small steps. */
  async check(progress: (done: number, total: number) => void): Promise<void> {
    const backup = need(this.backup);
    const total = Number(
      first(backup.manifest, 'select count(*) from item where flags = 1 and state = 0') ?? 0,
    );
    this.checked = 0;
    this.done = false;
    for (let from = 0; ; ) {
      const list = rows(
        backup.manifest,
        'select rowid from item where flags = 1 and state = 0 and rowid > ? order by rowid limit ?',
        [from, batch],
      );
      if (list.length === 0) {
        break;
      }
      for (const [row] of list) {
        from = Number(row);
        try {
          await backup.open(from);
        } catch {
          // the entry now carries the state that tells what is wrong
        }
        this.checked += 1;
      }
      progress(this.checked, total);
    }
    this.done = true;
  }

  report(): Report {
    const backup = need(this.backup);
    const total = Number(first(backup.manifest, 'select count(*) from item where flags = 1') ?? 0);
    const kinds: readonly [number, string][] = [
      [states.missing, 'Listed in the backup but not in the folder'],
      [states.record, 'Entry in the file list is damaged'],
      [states.closed, 'Protected with a class of key that the password does not open'],
      [states.key, 'Key of the file does not open'],
      [states.data, 'File does not decrypt'],
    ];
    const groups: Group[] = [];
    for (const [state, kind] of kinds) {
      const count = Number(
        first(backup.manifest, 'select count(*) from item where flags = 1 and state = ?', [
          state,
        ]) ?? 0,
      );
      if (count > 0) {
        const names = rows(
          backup.manifest,
          'select domain, path from item where flags = 1 and state = ? order by domain, path limit ?',
          [state, examples],
        ).map(([domain, path]) => printable(`${String(domain)}/${String(path)}`));
        groups.push({ kind, count, names });
      }
    }
    const notes: string[] = [];
    if (backup.locked.length > 0) {
      const closed = backup.locked.length;
      notes.push(
        `${closed} ${plural(closed, 'class of key in the backup stays', 'classes of key in the backup stay')} closed.`,
      );
    }
    if (backup.drift.size > 0) {
      notes.push(
        `${backup.drift.size} ${plural(backup.drift.size, 'file has', 'files have')} another size than the file list says, which is usual for databases.`,
      );
    }
    if (this.chatNotes.unread > 0) {
      notes.push(
        `${this.chatNotes.unread} ${plural(this.chatNotes.unread, 'message keeps its text in a form this page does not read, and is', 'messages keep their text in a form this page does not read, and are')} marked as such.`,
      );
    }
    const { blank } = this.chatNotes;
    if (blank > 0) {
      notes.push(
        `${blank} ${plural(blank, 'message of an app or without text is not shown, and is', 'messages of apps or without text are not shown, and are')} marked as such.`,
      );
    }
    if (this.photoNote !== undefined) {
      notes.push(this.photoNote);
    }
    this.photoCounts();
    for (const [part, counts] of this.parts) {
      notes.push(`${part}: ${describeCounts(counts)}.`);
    }
    for (const [name, frames] of backup.logs) {
      notes.push(
        `${printable(name)}: ${frames} ${plural(frames, 'page from its log was', 'pages from its log were')} applied.`,
      );
    }
    for (const warning of backup.warnings) {
      notes.push(printable(warning));
    }
    if (this.done) {
      const every = groups.length === 0 ? 'every file' : 'every other file';
      notes.push(`The end of ${every} decrypts. Damage in the middle of a file cannot be seen.`);
    } else {
      const open = total - this.checked;
      notes.push(`${open} ${plural(open, 'file is', 'files are')} not checked yet.`);
    }
    return { total, checked: this.checked, done: this.done, groups, notes };
  }

  close(): void {
    this.backup?.close();
    this.backup = undefined;
  }

  name(row: number): string {
    return fileName(
      String(
        first(need(this.backup).manifest, 'select path from item where rowid = ?', [row]) ?? '',
      ),
    );
  }
}
