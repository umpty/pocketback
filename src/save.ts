import type { Failed } from './client.ts';

type Picker = (options: {
  suggestedName: string;
  types?: { description: string; accept: Record<string, string[]> }[];
}) => Promise<{
  createWritable(): Promise<{
    write(chunk: Uint8Array<ArrayBuffer>): Promise<void>;
    close(): Promise<void>;
    abort(): Promise<void>;
  }>;
}>;

declare global {
  interface Window {
    showSaveFilePicker?: Picker;
  }
}

const collectLimit = 1024 * 1024 * 1024;

export class TooLarge extends Error {
  constructor() {
    super(
      'This file is too large for this browser to save. Use a Chromium browser, which saves it piece by piece.',
    );
    this.name = 'TooLarge';
  }
}

export type Target = {
  readonly write: (chunk: Uint8Array) => Promise<void>;
  readonly finish: () => Promise<void>;
  readonly abort: () => Promise<void>;
};

function download(name: string, parts: readonly Uint8Array<ArrayBuffer>[], type: string): void {
  const url = URL.createObjectURL(new Blob([...parts], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Asks where to save. Must run straight from a click. Browsers that can write to a file do so piece by piece. */
export async function target(name: string, type: string, limit = collectLimit): Promise<Target> {
  const picker = window.showSaveFilePicker;
  if (picker !== undefined) {
    const handle = await picker.call(window, { suggestedName: name });
    const writable = await handle.createWritable();
    return {
      write: (chunk) => writable.write(Uint8Array.from(chunk)),
      finish: () => writable.close(),
      abort: () => writable.abort(),
    };
  }
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let held = 0;
  return {
    write: async (chunk) => {
      held += chunk.length;
      if (held > limit) {
        throw new TooLarge();
      }
      parts.push(Uint8Array.from(chunk));
    },
    finish: async () => download(name, parts, type),
    abort: async () => {
      parts.length = 0;
    },
  };
}

export function isCancel(error: Error | Failed): boolean {
  return error.name === 'AbortError';
}
