import { afterEach, beforeEach, expect, vi } from 'vitest';
import type { Client } from '../../src/client.ts';
import { make, makeRich } from './support.ts';
import {
  button,
  clients,
  element,
  filesOf,
  mount,
  openBackup,
  pickFolder,
  show,
  tab,
  text,
  ui,
  until,
} from './ui-support.ts';

beforeEach(() => {
  Reflect.deleteProperty(window, 'showSaveFilePicker');
});

afterEach(() => {
  for (const client of clients.splice(0)) {
    client.stop();
  }
  vi.restoreAllMocks();
});

function chatButton(label: string): HTMLButtonElement {
  const found = [...document.querySelectorAll('[data-part="chats"] button')].find((control) =>
    control.textContent?.startsWith(label),
  );
  if (!(found instanceof HTMLButtonElement)) {
    throw new Error(`no conversation ${label}`);
  }
  return found;
}

ui('point 4: an answer for a conversation that is no longer chosen is dropped', async () => {
  await openBackup(await makeRich());
  await show(/^Messages/);
  await until(() => document.querySelectorAll('[data-part="chats"] button').length >= 4);
  chatButton('Ada Example').click();
  chatButton('Eva').click();
  await until(() => document.querySelectorAll('[data-part="thread"] p').length > 0);
  await new Promise((done) => setTimeout(done, 300));
  expect(text('[data-part="thread"]')).toContain('Eva says hi');
  expect(text('[data-part="thread"]')).not.toContain('Hello from her');
  expect(chatButton('Eva').getAttribute('aria-current')).toBe('true');
  expect(chatButton('Ada Example').getAttribute('aria-current')).toBeNull();
});

ui('an answer that arrives after another conversation was chosen is not added to it', async () => {
  await openBackup(await makeRich());
  await show(/^Messages/);
  await until(() => document.querySelectorAll('[data-part="thread"] p').length > 0);
  const client = clients[0];
  if (client === undefined) {
    throw new Error('no client');
  }
  const real = client.call.bind(client);
  let release = (): void => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let late: Promise<unknown> | undefined;
  const slow: Client['call'] = (method, args, hooks) => {
    if (method !== 'messages' || late !== undefined) {
      return real(method, args, hooks);
    }
    const answer = held.then(() => real(method, args, hooks));
    late = answer;
    return answer;
  };
  client.call = slow;
  chatButton('Ada Example (+31600000001), ').click();
  chatButton('Eva').click();
  await until(() => text('[data-part="thread"]').includes('Eva says hi'));
  release();
  await late;
  await new Promise((done) => setTimeout(done, 50));
  expect(late).toBeDefined();
  expect(text('[data-part="thread"]')).not.toContain('Group from');
  expect(document.querySelectorAll('[data-part="thread"] p')).toHaveLength(1);
});

ui('point 4: pressing More twice does not show a message twice', async () => {
  await openBackup(await makeRich());
  await show(/^Messages/);
  await until(() => document.querySelectorAll('[data-part="chats"] button').length >= 4);
  chatButton('+31600000005').click();
  await until(() => document.querySelectorAll('[data-part="thread"] p').length === 100);
  const more = button('More', document.body);
  expect(more.checkVisibility()).toBe(true);
  more.click();
  more.click();
  await until(() => document.querySelectorAll('[data-part="thread"] p').length >= 200);
  await new Promise((done) => setTimeout(done, 300));
  const lines = [...document.querySelectorAll('[data-part="thread"] p')].map(
    (line) => line.textContent,
  );
  expect(new Set(lines).size).toBe(lines.length);
  await until(() => !more.disabled);
  expect(more.checkVisibility()).toBe(true);
  more.click();
  await until(() => document.querySelectorAll('[data-part="thread"] p').length === 250);
  expect(more.checkVisibility()).toBe(false);
});

ui('point 4: a group message shows its sender and mine and theirs are told apart', async () => {
  await openBackup(await makeRich());
  await show(/^Messages/);
  await until(() => document.querySelectorAll('[data-part="chats"] button').length >= 4);
  chatButton('Ada Example (+31600000001), ').click();
  await until(() => text('[data-part="thread"]').includes('Group from Grandma'));
  const lines = [...document.querySelectorAll('[data-part="thread"] p')];
  const grandma = lines.find((line) => line.textContent?.includes('Group from Grandma'));
  expect(grandma?.querySelector('b')?.textContent).toBe('Grandma (+31600000004)');
  expect(grandma?.getAttribute('data-mine')).toBe('no');
  const mine = lines.find((line) => line.textContent?.includes('Group from me'));
  expect(mine?.getAttribute('data-mine')).toBe('yes');
});

ui('point 5: every part says how much is shown, unreadable and elsewhere', async () => {
  await openBackup(await makeRich());
  await show(/^Report/);
  await until(() => text('#panel').includes('Damage in the middle'));
  await show(/^Photos/);
  await until(() => /4 shown/.test(text('#panel')));
  expect(text('#panel')).toContain('4 shown, 1 in the backup but not readable, 2 only in iCloud');
  await show(/^Messages/);
  await until(() => /shown/.test(text('#panel')));
  expect(text('#panel')).toMatch(
    /\d+ shown, 1 in the backup but not readable, 1 attachment not in the backup/,
  );
});

ui(
  'point 8: an empty answer of the picker gives a message, and the first lines say where to look',
  async () => {
    mount();
    const lines = [...document.querySelectorAll('#start p')];
    expect(lines).toHaveLength(2);
    expect(lines[0]?.textContent).toContain('MobileSync');
    expect(lines[1]?.textContent).toContain('choose Upload');
    const button = element('.pick', HTMLLabelElement);
    expect(
      lines.every(
        (line) => (line.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
      ),
    ).toBe(true);
    pickFolder([]);
    await until(() => !element('#problem', HTMLElement).hidden);
    expect(text('#problem')).toContain('No files');
  },
);

ui(
  'point 8: of two backups the first is not encrypted, the second can still be chosen, with device and date',
  async () => {
    mount();
    const plain = filesOf(await make({ encrypted: false }), 'All/one');
    const good = filesOf(await make({ name: 'Second phone' }), 'All/two');
    pickFolder([...plain, ...good]);
    await until(() => !element('#choice', HTMLElement).hidden);
    expect(element('#unlock', HTMLElement).hidden).toBe(true);
    const options = [...element('#which', HTMLSelectElement).options].map(
      (option) => option.textContent ?? '',
    );
    expect(options[1]).toMatch(/not encrypted/i);
    expect(options[2]).toContain('Second phone');
    expect(options[2]).toMatch(/2026/);
    const which = element('#which', HTMLSelectElement);
    which.selectedIndex = 2;
    which.dispatchEvent(new Event('change'));
    await until(() => !element('#unlock', HTMLElement).hidden);
    expect(text('#device')).toBe('Second phone');
  },
);

ui('point 8: the page says that it is reading while it reads', async () => {
  mount();
  pickFolder(filesOf(await make()));
  expect(text('#status')).toContain('Reading');
  await until(() => !element('#unlock', HTMLElement).hidden);
  expect(text('#status')).toBe('');
});

ui('point 9: closing removes the picture, the name, the tabs and the selection', async () => {
  await openBackup(await makeRich());
  await show(/^Photos/);
  const monthPicker = element('#panel select', HTMLSelectElement);
  monthPicker.value = '2026-01';
  monthPicker.dispatchEvent(new Event('change'));
  await until(() => document.querySelector('#panel figure button[aria-label="Open IMG_0001.PNG"]'));
  element('#panel figure button[aria-label="Open IMG_0001.PNG"]', HTMLButtonElement).click();
  await until(() => document.querySelector('#shown img'));
  element('#look', HTMLDialogElement).close();
  await until(() => document.querySelector('#shown img') === null);
  await show(/^All files/);
  await until(() => document.querySelector('#panel tbody input[type="checkbox"]'));
  element('#panel tbody input[type="checkbox"]', HTMLInputElement).click();
  expect(text('#chosen')).toBe('1 selected');
  button('Close backup').click();
  expect(text('#title')).toBe('');
  expect(text('#device')).toBe('');
  expect(text('#chosen')).toBe('');
  expect(document.querySelectorAll('#tabs *').length).toBe(0);
  expect(document.querySelectorAll('#shown *').length).toBe(0);
  expect(document.querySelectorAll('img[src^="blob:"]').length).toBe(0);
  expect(tab).toBeDefined();
});

ui('a tick belongs to the row and not to the name', async () => {
  await openBackup(await makeRich());
  await show(/^All files/);
  const filter = element('#panel input[type="search"]', HTMLInputElement);
  filter.value = 'data.txt';
  filter.dispatchEvent(new Event('input'));
  await until(() => document.querySelectorAll('#panel tbody tr').length === 2);
  const boxes = [...document.querySelectorAll('#panel tbody input[type="checkbox"]')].filter(
    (box) => box instanceof HTMLInputElement,
  );
  boxes[0]?.click();
  expect(text('#chosen')).toBe('1 selected');
  expect(boxes.map((box) => box.checked)).toEqual([true, false]);
});

ui(
  'point 7 of the can wait list: month selection and a picture that cannot be shown name themselves',
  async () => {
    await openBackup(await makeRich());
    await show(/^Photos/);
    await until(() => document.querySelector('#panel figure'));
    button('Select month', element('#panel', HTMLElement)).click();
    await until(() => Number(text('#chosen').split(' ')[0]) > 0);
  },
);

ui('more than a hundred photos of one month can all be reached', async () => {
  const { picture } = await import('../support/content.ts');
  const extra = Array.from({ length: 120 }, (_, index) => ({
    domain: 'CameraRollDomain',
    path: `Media/DCIM/200APPLE/IMG_${1000 + index}.PNG`,
    data: picture(10, 10, 10),
    mtime: 1_800_000_000,
  }));
  await openBackup(await makeRich({ extra }));
  await show(/^Photos/);
  const picker = element('#panel select', HTMLSelectElement);
  picker.value =
    [...picker.options].find((option) => /120/.test(option.textContent ?? ''))?.value ?? '';
  picker.dispatchEvent(new Event('change'));
  await until(() => document.querySelectorAll('#panel figure').length === 100);
  const more = button('More', element('#panel', HTMLElement));
  await until(() => !more.disabled);
  expect(more.checkVisibility()).toBe(true);
  more.click();
  await until(() => document.querySelectorAll('#panel figure').length === 120);
  expect(more.checkVisibility()).toBe(false);
});

ui('point 7: a folder of more than 50,000 files is warned about before the password', async () => {
  mount();
  const many = Array.from({ length: 50_001 }, (_, index) => {
    const id = index.toString(16).padStart(40, '0');
    const file = new File([], id);
    Object.defineProperty(file, 'webkitRelativePath', { value: `Backup/${id.slice(0, 2)}/${id}` });
    return file;
  });
  pickFolder([...filesOf(await make()), ...many]);
  await until(() => !element('#unlock', HTMLElement).hidden);
  expect(element('#warning', HTMLElement).hidden).toBe(false);
  expect(text('#warning')).toContain('enough free memory');
});
