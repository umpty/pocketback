import type { Info } from './backup.ts';
import type { Reason } from './problem.ts';
import type { Api } from './worker.ts';
import Work from './worker.ts?worker&inline';

type Tick = { readonly stage?: string; readonly done?: number; readonly total?: number };
export type Hooks = {
  readonly progress?: (tick: Tick) => void;
  readonly chunk?: (chunk: Uint8Array) => Promise<void>;
};

type Tail<T extends readonly unknown[]> = T extends readonly [unknown, ...infer Rest]
  ? Rest
  : never;
type Pending = { resolve(value: unknown): void; reject(error: Error): void; readonly hooks: Hooks };

/** A failure the backup reports: the reason says which kind, the message says what to do. */
export class Failed extends Error {
  readonly reason: Reason;

  constructor(reason: Reason, message: string) {
    super(message);
    this.name = 'Failed';
    this.reason = reason;
  }
}

/** What waits for the worker when the page ends it. */
export class Stopped extends Error {
  constructor() {
    super('Closed.');
    this.name = 'Stopped';
  }
}

/** The page's side of the worker. All reading of the backup happens on the other side. */
export class Client {
  private readonly worker = new Work();
  private readonly pending = new Map<number, Pending>();
  private next = 1;
  private served: ReadonlyMap<string, Blob> = new Map();

  constructor() {
    this.worker.addEventListener('message', (event) => {
      const { id, value, failed, progress, chunk, want, token } = event.data;
      if (typeof want === 'string') {
        this.worker.postMessage({ file: token, blob: this.served.get(want) });
        return;
      }
      const entry = this.pending.get(id);
      if (entry === undefined) {
        return;
      }
      if (progress !== undefined) {
        entry.hooks.progress?.(progress);
      } else if (chunk !== undefined) {
        const send = entry.hooks.chunk;
        Promise.resolve(send?.(chunk)).then(
          () => this.worker.postMessage({ ack: id }),
          (error: unknown) =>
            this.fail(
              id,
              error instanceof Error ? error : new Error('The file could not be written.'),
            ),
        );
      } else {
        this.pending.delete(id);
        if (failed === undefined) {
          entry.resolve(value);
        } else {
          entry.reject(new Failed(failed.reason, failed.message));
        }
      }
    });
  }

  /** Tells the worker which files the folder holds. The files themselves are handed over when it asks for one. */
  inspect(entries: readonly (readonly [string, Blob])[]): Promise<Info> {
    this.served = new Map(entries);
    const eager = entries.filter(([path]) => !path.includes('/'));
    return this.call('inspect', [{ names: entries.map(([path]) => path), eager }]);
  }

  private fail(id: number, error: Error): void {
    const entry = this.pending.get(id);
    this.pending.delete(id);
    entry?.reject(error);
  }

  call<K extends keyof Api>(
    method: K,
    args: Tail<Parameters<Api[K]>>,
    hooks: Hooks = {},
  ): Promise<Awaited<ReturnType<Api[K]>>> {
    const id = this.next;
    this.next += 1;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, hooks });
      this.worker.postMessage({ id, method, args });
    });
  }

  /** Ends the worker, which frees everything it holds, the password and the keys included. */
  stop(): void {
    this.worker.terminate();
    for (const entry of this.pending.values()) {
      entry.reject(new Stopped());
    }
    this.pending.clear();
  }
}
