import { BackupError } from './problem.ts';
import { type Files, type Listing, Session, type Sink } from './session.ts';
import { loadSqlite } from './sqlite.ts';

type Context = { readonly progress: (value: unknown) => void; readonly sink: Sink };

let current: Promise<Session> | undefined;

const answers = new EventTarget();
let tokens = 0;

/** Asks the page for one file of the folder, so that the worker never holds a handle on all of them. */
function fetchFile(path: string): Promise<Blob | undefined> {
  tokens += 1;
  const token = tokens;
  return new Promise((resolve) => {
    const listen = (event: Event): void => {
      if (event instanceof CustomEvent && event.detail.token === token) {
        answers.removeEventListener('file', listen);
        resolve(event.detail.blob);
      }
    };
    answers.addEventListener('file', listen);
    send({ want: path, token });
  });
}

function session(): Promise<Session> {
  current ??= loadSqlite().then((sqlite3) => new Session(sqlite3, fetchFile));
  return current;
}

const api = {
  inspect: async (_: Context, files: Files | Listing) => (await session()).inspect(files),
  open: async (context: Context, password: Uint8Array) =>
    (await session()).open(password, (stage, done, total) =>
      context.progress({ stage, done, total }),
    ),
  months: async (_: Context) => (await session()).months(),
  photos: async (_: Context, month: string, offset: number, limit: number) =>
    (await session()).photos(month, offset, limit),
  chats: async (_: Context) => (await session()).chats(),
  photoCounts: async (_: Context) => (await session()).photoCounts(),
  photoRows: async (_: Context, month: string) => (await session()).photoRows(month),
  trim: async (_: Context) => (await session()).trim(),
  messages: async (_: Context, chat: number, offset: number, limit: number) =>
    (await session()).messages(chat, offset, limit),
  contacts: async (_: Context) => (await session()).contacts(),
  notes: async (_: Context) => (await session()).notes(),
  noteBody: async (_: Context, id: number) => (await session()).noteBody(id),
  recordings: async (_: Context) => (await session()).recordings(),
  list: async (_: Context, filter: string, offset: number, limit: number) =>
    (await session()).list(filter, offset, limit),
  preview: async (_: Context, row: number) => (await session()).preview(row),
  save: async (context: Context, row: number) => (await session()).save(row, context.sink),
  archive: async (context: Context, rows: readonly number[]) =>
    (await session()).archive(rows, context.sink),
  check: async (context: Context) =>
    (await session()).check((done, total) => context.progress({ done, total })),
  report: async (_: Context) => (await session()).report(),
  close: async (_: Context) => (await session()).close(),
};

export type Api = typeof api;

const acknowledged = new EventTarget();
const outstanding = new Map<number, number>();
const ahead = 2;

function send(message: unknown, transfer: Transferable[] = []): void {
  postMessage(message, { transfer });
}

addEventListener('message', (event) => {
  const { id, method, args, ack, file, blob } = event.data;
  if (typeof file === 'number') {
    answers.dispatchEvent(
      new CustomEvent('file', {
        detail: { token: file, blob: blob instanceof Blob ? blob : undefined },
      }),
    );
    return;
  }
  if (typeof ack === 'number') {
    outstanding.set(ack, (outstanding.get(ack) ?? 1) - 1);
    acknowledged.dispatchEvent(new Event('ack'));
    return;
  }
  const context: Context = {
    progress: (value) => send({ id, progress: value }),
    sink: async (chunk) => {
      const copy = chunk.slice();
      outstanding.set(id, (outstanding.get(id) ?? 0) + 1);
      send({ id, chunk: copy }, [copy.buffer]);
      while ((outstanding.get(id) ?? 0) >= ahead) {
        await new Promise<void>((resolve) =>
          acknowledged.addEventListener('ack', () => resolve(), { once: true }),
        );
      }
    },
  };
  /** Each call the page may make is named here, so that nothing else can be reached by a message. */
  const call = (): Promise<unknown> | undefined => {
    switch (method) {
      case 'inspect':
        return api.inspect(context, args[0]);
      case 'open':
        return api.open(context, args[0]);
      case 'months':
        return api.months(context);
      case 'photos':
        return api.photos(context, args[0], args[1], args[2]);
      case 'photoCounts':
        return api.photoCounts(context);
      case 'photoRows':
        return api.photoRows(context, args[0]);
      case 'trim':
        return api.trim(context);
      case 'chats':
        return api.chats(context);
      case 'messages':
        return api.messages(context, args[0], args[1], args[2]);
      case 'contacts':
        return api.contacts(context);
      case 'notes':
        return api.notes(context);
      case 'noteBody':
        return api.noteBody(context, args[0]);
      case 'recordings':
        return api.recordings(context);
      case 'list':
        return api.list(context, args[0], args[1], args[2]);
      case 'preview':
        return api.preview(context, args[0]);
      case 'save':
        return api.save(context, args[0]);
      case 'archive':
        return api.archive(context, args[0]);
      case 'check':
        return api.check(context);
      case 'report':
        return api.report(context);
      case 'close':
        return api.close(context);
      default:
        return undefined;
    }
  };
  const work = call();
  if (work === undefined) {
    send({ id, failed: { reason: 'damaged', message: 'The page asked for something unknown.' } });
    return;
  }
  work.then(
    (value) => send({ id, value }),
    (error: unknown) => {
      const known = error instanceof BackupError;
      send({
        id,
        failed: {
          reason: known ? error.reason : 'damaged',
          message: known ? error.message : 'Something went wrong while reading the backup.',
        },
      });
    },
  );
});
