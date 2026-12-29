import { BackupError } from './problem.ts';
import { type Files, Session, type Sink } from './session.ts';
import { loadSqlite } from './sqlite.ts';

type Context = { readonly progress: (value: unknown) => void; readonly sink: Sink };

let current: Promise<Session> | undefined;

function session(): Promise<Session> {
  current ??= loadSqlite().then((sqlite3) => new Session(sqlite3));
  return current;
}

const api = {
  inspect: async (_: Context, files: Files) => (await session()).inspect(files),
  open: async (context: Context, password: Uint8Array) =>
    (await session()).open(password, (stage, done, total) =>
      context.progress({ stage, done, total }),
    ),
  months: async (_: Context) => (await session()).months(),
  photos: async (_: Context, month: string, offset: number, limit: number) =>
    (await session()).photos(month, offset, limit),
  chats: async (_: Context) => (await session()).chats(),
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

const handlers = new Map(Object.entries(api));

const waiting = new Map<number, () => void>();
const outstanding = new Map<number, number>();
const ahead = 2;

function send(message: unknown, transfer: Transferable[] = []): void {
  postMessage(message, { transfer });
}

addEventListener('message', (event) => {
  const { id, method, args, ack } = event.data;
  if (typeof ack === 'number') {
    outstanding.set(ack, (outstanding.get(ack) ?? 1) - 1);
    waiting.get(ack)?.();
    return;
  }
  const context: Context = {
    progress: (value) => send({ id, progress: value }),
    sink: async (chunk) => {
      const copy = chunk.slice();
      outstanding.set(id, (outstanding.get(id) ?? 0) + 1);
      send({ id, chunk: copy }, [copy.buffer]);
      while ((outstanding.get(id) ?? 0) >= ahead) {
        await new Promise<void>((resolve) => waiting.set(id, resolve));
      }
    },
  };
  const handler: unknown =
    typeof method === 'string' && Object.hasOwn(api, method) ? handlers.get(method) : undefined;
  if (typeof handler !== 'function') {
    send({ id, failed: { reason: 'damaged', message: 'The page asked for something unknown.' } });
    return;
  }
  Promise.resolve(Reflect.apply(handler, undefined, [context, ...args])).then(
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
