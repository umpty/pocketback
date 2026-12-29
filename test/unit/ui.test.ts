import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import page from '../../index.html?raw';
import { run } from '../../src/app.ts';
import { Client } from '../../src/client.ts';
import type { Folder } from '../support/maker.ts';
import { make, secret } from './support.ts';

const clients: Client[] = [];

function ui(name: string, body: () => Promise<void>): void {
  test(name, body, 90_000);
}

function mount(): void {
  const parsed = new DOMParser().parseFromString(page, 'text/html');
  document.body.replaceChildren(...parsed.body.children);
  run(() => {
    const client = new Client();
    clients.push(client);
    return client;
  });
}

function element<T extends Element>(selector: string, type: new () => T): T {
  const found = document.querySelector(selector);
  if (!(found instanceof type)) {
    throw new Error(`no ${selector}`);
  }
  return found;
}

function filesOf(folder: Folder, root = 'Backup'): File[] {
  return [...folder].map(([path, data]) => {
    const file = new File([Uint8Array.from(data)], path.slice(path.lastIndexOf('/') + 1));
    Object.defineProperty(file, 'webkitRelativePath', { value: `${root}/${path}` });
    return file;
  });
}

function pickFolder(files: File[]): void {
  const input = element('#folder', HTMLInputElement);
  Object.defineProperty(input, 'files', { value: files, configurable: true });
  input.dispatchEvent(new Event('change'));
}

async function until(check: () => unknown): Promise<void> {
  await vi.waitFor(() => expect(check()).toBeTruthy(), { timeout: 15_000, interval: 25 });
}

function text(selector: string): string {
  return document.querySelector(selector)?.textContent ?? '';
}

async function openBackup(folder?: Folder): Promise<void> {
  mount();
  pickFolder(filesOf(folder ?? (await make())));
  await until(() => !element('#unlock', HTMLElement).hidden);
  element('#password', HTMLInputElement).value = secret;
  element('#form', HTMLFormElement).requestSubmit();
  await until(() => !element('#view', HTMLElement).hidden);
}

function tab(name: RegExp): HTMLButtonElement {
  const found = [...document.querySelectorAll('[role="tab"]')].find((control) =>
    name.test(control.textContent ?? ''),
  );
  if (!(found instanceof HTMLButtonElement)) {
    throw new Error(`no tab ${name}`);
  }
  return found;
}

async function show(name: RegExp): Promise<void> {
  tab(name).click();
  await until(() => !document.querySelector('#panel [data-state="loading"]'));
}

function button(label: string, root: ParentNode = document): HTMLButtonElement {
  const found = [...root.querySelectorAll('button')].find(
    (control) => control.textContent === label,
  );
  if (found === undefined) {
    throw new Error(`no button ${label}`);
  }
  return found;
}

beforeEach(() => {
  Reflect.deleteProperty(window, 'showSaveFilePicker');
});

afterEach(() => {
  for (const client of clients.splice(0)) {
    client.stop();
  }
  vi.restoreAllMocks();
});

ui('a folder without a backup is named, and so is a wrong password', async () => {
  mount();
  pickFolder([]);
  expect(element('#problem', HTMLElement).hidden).toBe(true);
  pickFolder(filesOf(new Map([['notes.txt', new Uint8Array(1)]])));
  await until(() => !element('#problem', HTMLElement).hidden);
  expect(text('#problem')).toContain('not an iPhone backup');
  pickFolder(filesOf(await make()));
  await until(() => !element('#unlock', HTMLElement).hidden);
  expect(text('#device')).toBe('iPhone of A.');
  expect(text('#facts')).toContain('iOS 26.1');
  element('#password', HTMLInputElement).value = 'wrong';
  element('#form', HTMLFormElement).requestSubmit();
  await until(() => !element('#problem', HTMLElement).hidden);
  expect(text('#problem')).toContain('does not open');
  expect(element('#password', HTMLInputElement).value).toBe('');
  expect(element('#view', HTMLElement).hidden).toBe(true);
  element('#form', HTMLFormElement).requestSubmit();
  button('Close backup').click();
  expect(element('#start', HTMLElement).hidden).toBe(false);
});

ui('a folder with two backups lets the user choose one', async () => {
  mount();
  const one = filesOf(await make(), 'All/one');
  const two = filesOf(await make({ name: 'Second phone' }), 'All/two');
  pickFolder([...one, ...two]);
  await until(() => !element('#unlock', HTMLElement).hidden);
  expect(element('#choice', HTMLElement).hidden).toBe(false);
  const which = element('#which', HTMLSelectElement);
  which.selectedIndex = 1;
  which.dispatchEvent(new Event('change'));
  await until(() => text('#device') === 'Second phone');
});

ui('the tabs show counts, photos by month, and a photo opens in a preview', async () => {
  await openBackup();
  await until(() => /Messages 2/.test(tab(/^Messages/).textContent ?? ''));
  await until(() => tab(/^Contacts/).textContent === 'Contacts 3');
  await until(() => tab(/^Notes/).textContent === 'Notes 2');
  await until(() => document.querySelectorAll('#panel figure').length > 0);
  const months = element('#panel select', HTMLSelectElement);
  expect(months.options).toHaveLength(3);
  months.selectedIndex = 2;
  months.dispatchEvent(new Event('change'));
  await until(() => document.querySelectorAll('#panel figure').length === 1);
  await until(() => element('#panel figure img', HTMLImageElement).src.startsWith('blob:'));
  element('#panel figure button', HTMLButtonElement).click();
  await until(() => document.querySelector('#shown img'));
  expect(element('#look', HTMLDialogElement).open).toBe(true);
  element('#closelook', HTMLButtonElement).click();
  expect(element('#look', HTMLDialogElement).open).toBe(false);
  months.selectedIndex = 0;
  months.dispatchEvent(new Event('change'));
  await until(() => document.querySelectorAll('#panel figure').length === 2);
  const heic = [...document.querySelectorAll('#panel figure button')].find(
    (control) => control.textContent === 'IMG_0004.HEIC',
  );
  if (heic instanceof HTMLButtonElement) {
    heic.click();
    await until(() => /cannot be shown/.test(text('#shown')));
  }
  element('#closelook', HTMLButtonElement).click();
});

ui('conversations load their messages as text and page on', async () => {
  await openBackup();
  await show(/^Messages/);
  await until(() => document.querySelectorAll('[data-part="thread"] p').length > 0);
  const chats = [...document.querySelectorAll('[data-part="chats"] button')];
  expect(chats).toHaveLength(2);
  const friend = chats.find((control) => control.textContent?.startsWith('Friend'));
  if (friend instanceof HTMLButtonElement) {
    friend.click();
  }
  await until(() => document.querySelectorAll('[data-part="thread"] p').length === 3);
  expect(text('[data-part="thread"]')).toContain('<script>window.pwned=2</script>');
  expect(
    document.querySelector('[data-part="thread"] script, [data-part="thread"] img'),
  ).toBeNull();
  expect(Reflect.get(window, 'pwned')).toBeUndefined();
  expect(text('[data-part="thread"]')).toContain('Text in a form this page does not read');
});

ui('contacts, notes and voice recordings are listed', async () => {
  await openBackup();
  await show(/^Contacts/);
  expect(text('#panel')).toContain('Ada Example');
  await show(/^Notes/);
  const open = [...document.querySelectorAll('[data-part="chats"] button')];
  expect(open).toHaveLength(2);
  const shopping = open.find((control) => control.textContent?.startsWith('Shopping'));
  if (shopping instanceof HTMLButtonElement) {
    shopping.click();
  }
  await until(() => text('[data-part="note"]').includes('bread'));
  await show(/^Voice/);
  expect(document.querySelectorAll('#panel tbody tr')).toHaveLength(2);
  button('Play', element('#panel tbody', HTMLElement)).click();
  await until(() => document.querySelector('#shown audio'));
  element('#closelook', HTMLButtonElement).click();
});

ui('the file list filters, pages, opens, and saves through the picker of the browser', async () => {
  await openBackup();
  const written: Uint8Array[] = [];
  const names: string[] = [];
  window.showSaveFilePicker = async (options) => {
    names.push(options.suggestedName);
    return {
      createWritable: async () => ({
        write: async (chunk: Uint8Array<ArrayBuffer>) => {
          written.push(chunk);
        },
        close: async () => undefined,
        abort: async () => undefined,
      }),
    };
  };
  await show(/^All files/);
  const filter = element('#panel input[type="search"]', HTMLInputElement);
  filter.value = 'readme';
  filter.dispatchEvent(new Event('input'));
  await until(() => document.querySelectorAll('#panel tbody tr').length === 1);
  expect(text('#panel output')).toBe('1 files');
  button('Save', element('#panel tbody', HTMLElement)).click();
  await until(() => written.length > 0);
  expect(names).toEqual(['readme.txt']);
  await until(() => /Saved/.test(text('#status')));
  button('Open', element('#panel tbody', HTMLElement)).click();
  await until(() => /Plain file/.test(text('#shown pre')));
  button('Save', element('#actions', HTMLElement)).click();
  await until(() => written.length > 1);
  element('#closelook', HTMLButtonElement).click();
  filter.value = '';
  filter.dispatchEvent(new Event('input'));
  await until(() => document.querySelectorAll('#panel tbody tr').length === 13);
  const next = button('Next', element('#panel', HTMLElement));
  expect(next.disabled).toBe(true);
});

ui(
  'a selection becomes an archive, through a download when the browser cannot write to a file',
  async () => {
    await openBackup();
    await show(/^All files/);
    const filter = element('#panel input[type="search"]', HTMLInputElement);
    filter.value = 'Documents/';
    filter.dispatchEvent(new Event('input'));
    await until(() => document.querySelectorAll('#panel tbody tr').length === 3);
    for (const box of document.querySelectorAll('#panel tbody input[type="checkbox"]')) {
      if (box instanceof HTMLInputElement) {
        box.click();
      }
    }
    expect(text('#chosen')).toBe('3 selected');
    expect(element('#selection', HTMLElement).hidden).toBe(false);
    const links: HTMLAnchorElement[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      links.push(this);
    });
    element('#archive', HTMLButtonElement).click();
    await until(() => links.length === 1);
    expect(links[0]?.download).toBe('pocketback-3-files.zip');
    await until(() => /Saved 3 files/.test(text('#status')));
    element('#clear', HTMLButtonElement).click();
    expect(element('#selection', HTMLElement).hidden).toBe(true);
  },
);

ui('the report names what is wrong and the keyboard moves between tabs', async () => {
  const folder = await make({
    extra: [
      {
        domain: 'AppDomain-x',
        path: 'Documents/gone.bin',
        data: new Uint8Array(4),
        flaw: 'missing',
      },
      {
        domain: 'AppDomain-x',
        path: 'Documents/damaged.bin',
        data: new Uint8Array(40),
        flaw: 'damaged',
      },
    ],
  });
  await openBackup(folder);
  tab(/^Photos/).focus();
  element('#tabs', HTMLElement).dispatchEvent(
    new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
  );
  await until(() => tab(/^Messages/).getAttribute('aria-selected') === 'true');
  await vi.waitFor(
    async () => {
      await show(/^Report/);
      expect(text('#panel')).toContain('File does not decrypt: 1');
    },
    { timeout: 15_000 },
  );
  expect(text('#panel')).toContain('Listed in the backup but not in the folder: 1');
  expect(text('#panel')).toContain('AppDomain-x/Documents/gone.bin');
});

ui('a save that fails says so and a refused picker leaves no message', async () => {
  await openBackup();
  await show(/^All files/);
  const filter = element('#panel input[type="search"]', HTMLInputElement);
  filter.value = 'readme';
  filter.dispatchEvent(new Event('input'));
  await until(() => document.querySelectorAll('#panel tbody tr').length === 1);
  window.showSaveFilePicker = async () => {
    throw new DOMException('closed', 'AbortError');
  };
  button('Save', element('#panel tbody', HTMLElement)).click();
  await new Promise((done) => setTimeout(done, 100));
  expect(element('#problem', HTMLElement).hidden).toBe(true);
  window.showSaveFilePicker = async () => ({
    createWritable: async () => ({
      write: async () => {
        throw new Error('disk full');
      },
      close: async () => undefined,
      abort: async () => undefined,
    }),
  });
  button('Save', element('#panel tbody', HTMLElement)).click();
  await until(() => !element('#problem', HTMLElement).hidden);
  expect(text('#problem')).toContain('could not be saved');
});

ui(
  'parts that are not in the backup say so, and a part that is damaged says that instead',
  async () => {
    const { makeBackup } = await import('../support/maker.ts');
    const { sqlite3 } = await import('./support.ts');
    const folder = await makeBackup(await sqlite3(), {
      password: secret,
      first: 10,
      second: 10,
      items: [
        { domain: 'AppDomain-x', path: 'readme.txt', data: new TextEncoder().encode('x') },
        {
          domain: 'HomeDomain',
          path: 'Library/SMS/sms.db',
          data: new TextEncoder().encode('not a database '.repeat(300)),
        },
      ],
    });
    await openBackup(folder);
    await until(() => /Not in this backup/.test(text('#panel')));
    for (const name of [/^Contacts/, /^Notes/, /^Voice/]) {
      await show(name);
      expect(text('#panel')).toBe('Not in this backup');
    }
    await show(/^Messages/);
    expect(document.querySelector('#panel [data-state="error"]')).not.toBeNull();
    await show(/^Report/);
    expect(text('#panel')).toContain('files checked');
    await show(/^All files/);
    const filter = element('#panel input[type="search"]', HTMLInputElement);
    filter.value = 'nothing like this';
    filter.dispatchEvent(new Event('input'));
    await until(() => text('#panel output') === '0 files');
    expect(button('Previous', element('#panel', HTMLElement)).disabled).toBe(true);
    button('Close backup').click();
    expect(element('#view', HTMLElement).hidden).toBe(true);
  },
);

ui('a backup that is not finished is shown as such before the password', async () => {
  mount();
  pickFolder(filesOf(await make({ finished: false })));
  await until(() => !element('#unlock', HTMLElement).hidden);
  expect(text('#facts')).toContain('Not finished');
});
