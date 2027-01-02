import { type Client, Failed, Stopped } from './client.ts';
import { find, make } from './dom.ts';
import { bytes, count, day, month, plural, when } from './format.ts';
import { isCancel, TooLarge, target } from './save.ts';
import { describeCounts, type Summary } from './session.ts';
import type { Entry, Message, Photo, Section } from './views.ts';

export type Context = {
  readonly client: Client;
  readonly summary: Summary;
  readonly say: (text: string) => void;
  readonly fail: (text: string) => void;
};

type Tab = {
  readonly id: string;
  label: string;
  readonly render: (panel: HTMLElement, context: Context) => Promise<void>;
};

const chosen = new Map<number, string>();
const pageSize = 100;
let selecting: (() => void) | undefined;
let urls: string[] = [];
let previewUrls: string[] = [];

/** At most a few pictures are read at once, so that a screen of large photos does not fill the memory. */
function limit(most: number): { wait: () => Promise<void>; free: () => void } {
  let running = 0;
  const waiting: (() => void)[] = [];
  return {
    wait: async () => {
      if (running < most) {
        running += 1;
        return;
      }
      await new Promise<void>((resolve) => waiting.push(resolve));
    },
    free: () => {
      const next = waiting.shift();
      if (next === undefined) {
        running -= 1;
      } else {
        next();
      }
    },
  };
}

/** The page was closed while a count was still on its way. */
function ignore(): void {}

/** Work that nobody waits for. A failure is shown, except when the page itself ended the worker. */
function guard(context: Context, work: Promise<unknown>): void {
  work.catch((error: unknown) => {
    if (!(error instanceof Stopped)) {
      context.fail(
        error instanceof Failed ? error.message : 'Something went wrong while reading the backup.',
      );
    }
  });
}

function forget(): void {
  for (const url of urls) {
    URL.revokeObjectURL(url);
  }
  urls = [];
}

function forgetPreview(): void {
  for (const url of previewUrls) {
    URL.revokeObjectURL(url);
  }
  previewUrls = [];
}

function blobUrl(
  data: Uint8Array<ArrayBuffer>,
  type: string,
  bucket: 'panel' | 'preview' = 'panel',
): string {
  const url = URL.createObjectURL(new Blob([data], { type }));
  (bucket === 'panel' ? urls : previewUrls).push(url);
  return url;
}

/** Removes everything of a backup from the page: pictures, selection, tabs. */
export function clearPanels(): void {
  forget();
  forgetPreview();
  chosen.clear();
  selecting = undefined;
  for (const id of ['#tabs', '#panel', '#shown']) {
    document.querySelector(id)?.replaceChildren();
  }
  find('#chosen', HTMLOutputElement).value = '';
  find('#selection', HTMLElement).hidden = true;
  const dialog = find('#look', HTMLDialogElement);
  if (dialog.open) {
    dialog.close();
  }
}

function note(text: string): HTMLElement {
  return make('p', { role: 'status', 'data-state': 'note' }, text);
}

function section<T>(result: Section<T>, panel: HTMLElement, show: (value: T) => void): void {
  if (result.status === 'ok') {
    show(result.value);
  } else if (result.status === 'absent') {
    panel.replaceChildren(note('Not in this backup'));
  } else {
    panel.replaceChildren(make('p', { role: 'alert', 'data-state': 'error' }, result.message));
  }
}

function reading(panel: HTMLElement): void {
  panel.replaceChildren(make('p', { role: 'status', 'data-state': 'loading' }, 'Reading'));
}

function updateSelection(): void {
  const bar = find('#selection', HTMLElement);
  bar.hidden = chosen.size === 0;
  find('#chosen', HTMLOutputElement).value = `${count(chosen.size)} selected`;
  selecting?.();
}

function pick(row: number, name: string, box: HTMLInputElement): void {
  if (box.checked) {
    chosen.set(row, name);
  } else {
    chosen.delete(row);
  }
  updateSelection();
}

function checkbox(row: number, name: string): HTMLInputElement {
  const box = make('input', {
    type: 'checkbox',
    'aria-label': `Select ${name}`,
    'data-row': String(row),
  });
  box.checked = chosen.has(row);
  box.addEventListener('change', () => pick(row, name, box));
  return box;
}

async function save(context: Context, row: number, name: string): Promise<void> {
  context.fail('');
  const outlet = await target(name, 'application/octet-stream').catch((error: unknown) => {
    if (!(error instanceof Error && isCancel(error))) {
      context.fail('The file could not be created.');
    }
    return undefined;
  });
  if (outlet === undefined) {
    return;
  }
  let written = 0;
  context.say('Saving');
  try {
    await context.client.call('save', [row], {
      chunk: async (chunk) => {
        written += chunk.length;
        await outlet.write(chunk);
        context.say(`Saving ${bytes(written)}`);
      },
    });
    await outlet.finish();
    context.say(`Saved ${bytes(written)}`);
  } catch (error) {
    await outlet.abort().catch(() => undefined);
    context.say('');
    context.fail(
      error instanceof Failed || error instanceof TooLarge
        ? error.message
        : 'The file could not be saved.',
    );
  }
}

async function saveArchive(context: Context): Promise<void> {
  const rows = [...chosen.keys()];
  context.fail('');
  const outlet = await target(`pocketback-${rows.length}-files.zip`, 'application/zip').catch(
    (error: unknown) => {
      if (!(error instanceof Error && isCancel(error))) {
        context.fail('The archive could not be created.');
      }
      return undefined;
    },
  );
  if (outlet === undefined) {
    return;
  }
  let written = 0;
  try {
    const result = await context.client.call('archive', [rows], {
      chunk: async (chunk) => {
        written += chunk.length;
        await outlet.write(chunk);
        context.say(`Saving ${bytes(written)}`);
      },
    });
    await outlet.finish();
    const left = result.left.length;
    context.say(
      left === 0
        ? `Saved ${count(result.written)} ${plural(result.written, 'file', 'files')}`
        : `Saved ${count(result.written)} ${plural(result.written, 'file', 'files')}, left out ${count(left)}`,
    );
    if (left > 0) {
      context.fail(
        `Left out of the archive: ${result.left
          .slice(0, 10)
          .map((entry) => `${entry.name} (${entry.why})`)
          .join('; ')}${left > 10 ? `; and ${count(left - 10)} more` : ''}`,
      );
    }
  } catch (error) {
    await outlet.abort().catch(() => undefined);
    context.say('');
    context.fail(
      error instanceof Failed || error instanceof TooLarge
        ? error.message
        : 'The archive could not be saved.',
    );
  }
}

async function look(context: Context, row: number, name: string): Promise<void> {
  const dialog = find('#look', HTMLDialogElement);
  const shown = find('#shown', HTMLElement);
  const saver = find('#saveshown', HTMLButtonElement);
  shown.replaceChildren(make('p', { role: 'status' }, 'Reading'));
  saver.onclick = () => guard(context, save(context, row, name));
  if (!dialog.open) {
    dialog.showModal();
  }
  try {
    const preview = await context.client.call('preview', [row]);
    if (preview === undefined) {
      shown.replaceChildren(
        make('p', { role: 'status' }, `${name} cannot be shown here. Save it to open it.`),
      );
    } else if (preview.kind === 'image') {
      const picture = make('img', {
        src: blobUrl(preview.bytes, preview.type, 'preview'),
        alt: name,
      });
      picture.addEventListener('error', () =>
        shown.replaceChildren(
          make(
            'p',
            { role: 'status' },
            `${name} cannot be shown by this browser. Save it to open it.`,
          ),
        ),
      );
      shown.replaceChildren(picture);
    } else if (preview.kind === 'audio') {
      shown.replaceChildren(
        make('audio', { controls: true, src: blobUrl(preview.bytes, preview.type, 'preview') }),
      );
    } else {
      shown.replaceChildren(make('pre', {}, new TextDecoder().decode(preview.bytes)));
    }
    if (preview?.note !== undefined) {
      shown.append(note(preview.note));
    }
  } catch (error) {
    shown.replaceChildren(
      make(
        'p',
        { role: 'alert', 'data-state': 'error' },
        error instanceof Failed ? error.message : 'This file cannot be shown.',
      ),
    );
  }
}

function button(label: string, run: () => void): HTMLButtonElement {
  const control = make('button', { type: 'button' }, label);
  control.addEventListener('click', run);
  return control;
}

async function photosPanel(panel: HTMLElement, context: Context): Promise<void> {
  const slot = limit(3);
  const months = await context.client.call('months', []);
  if (months.length === 0) {
    panel.replaceChildren(note('Not in this backup'));
    return;
  }
  const picker = make(
    'select',
    { 'aria-label': 'Month' },
    ...months.map((entry) =>
      make('option', { value: entry.month }, `${month(entry.month)} (${count(entry.count)})`),
    ),
  );
  const grid = make('div', { 'data-part': 'grid' });
  const more = button('More', () => guard(context, load()));
  let offset = 0;
  const watcher = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const picture = entry.target;
        if (
          entry.isIntersecting &&
          picture instanceof HTMLImageElement &&
          picture.dataset['row'] !== undefined
        ) {
          watcher.unobserve(picture);
          guard(context, thumb(picture, Number(picture.dataset['row'])));
        }
      }
    },
    { rootMargin: '200px' },
  );
  const thumb = async (picture: HTMLImageElement, row: number): Promise<void> => {
    await slot.wait();
    try {
      const preview = await context.client.call('preview', [row]);
      if (preview?.kind === 'image') {
        picture.src = blobUrl(preview.bytes, preview.type);
      }
    } catch (error) {
      if (error instanceof Stopped) {
        return;
      }
      picture.alt = 'Cannot be read';
      picture.dataset['state'] = 'error';
    } finally {
      slot.free();
    }
  };
  const tile = (photo: Photo): HTMLElement => {
    const picture = make('img', {
      alt: photo.name,
      width: '160',
      height: '160',
      'data-row': String(photo.row),
    });
    if (photo.viewable) {
      watcher.observe(picture);
    }
    const open = make('button', { type: 'button', 'aria-label': `Open ${photo.name}` }, picture);
    if (!photo.viewable) {
      open.replaceChildren(make('span', {}, photo.name));
    }
    open.addEventListener('click', () => guard(context, look(context, photo.row, photo.name)));
    return make(
      'figure',
      {},
      open,
      make('figcaption', {}, when(photo.taken)),
      checkbox(photo.row, photo.name),
    );
  };
  let asked = 0;
  const load = async (): Promise<void> => {
    const chosenMonth = picker.value;
    asked += 1;
    const mine = asked;
    more.disabled = true;
    const list = await context.client.call('photos', [chosenMonth, offset, pageSize]);
    if (mine !== asked) {
      return;
    }
    grid.append(...list.map(tile));
    offset += list.length;
    const total = months.find((entry) => entry.month === chosenMonth)?.count ?? 0;
    more.hidden = offset >= total;
    more.disabled = false;
  };
  picker.addEventListener('change', () => {
    forget();
    grid.replaceChildren();
    offset = 0;
    guard(context, load());
  });
  const everything = button('Select month', () =>
    guard(
      context,
      context.client.call('photoRows', [picker.value]).then((found) => {
        for (const entry of found) {
          chosen.set(entry.row, entry.name);
        }
        for (const box of grid.querySelectorAll('input[type="checkbox"]')) {
          if (box instanceof HTMLInputElement) {
            box.checked = chosen.has(Number(box.dataset['row']));
          }
        }
        updateSelection();
      }),
    ),
  );
  const counts = await context.client.call('photoCounts', []);
  const summary = note(describeCounts(counts));
  const settle = async (): Promise<void> => {
    const latest = await context.client.call('photoCounts', []);
    summary.textContent = describeCounts(latest);
    if (latest.unreadable === null) {
      later();
    }
  };
  const later = (): void => {
    setTimeout(() => {
      if (summary.isConnected) {
        guard(context, settle());
      }
    }, 1000);
  };
  if (counts.unreadable === null) {
    later();
  }
  panel.replaceChildren(
    summary,
    make('div', { 'data-part': 'bar' }, picker, everything),
    grid,
    more,
  );
  await load();
}

async function messagesPanel(panel: HTMLElement, context: Context): Promise<void> {
  const result = await context.client.call('chats', []);
  section(result, panel, (value) => {
    if (value.chats.length === 0) {
      panel.replaceChildren(note('No conversations'));
      return;
    }
    const list = make('ul', { 'data-part': 'chats' });
    const thread = make('div', { 'data-part': 'thread', tabindex: '0', 'aria-label': 'Messages' });
    const split = make('div', { 'data-part': 'split', 'data-view': 'list' });
    let offset = 0;
    let current: number | undefined;
    let asked = 0;
    const more = button('More', () => guard(context, load(current ?? 0)));
    more.hidden = true;
    const back = button('Conversations', () => split.setAttribute('data-view', 'list'));
    back.setAttribute('data-part', 'back');
    const entries = new Map<number, HTMLButtonElement>();
    const load = async (chat: number): Promise<void> => {
      if (chat !== current) {
        current = chat;
        offset = 0;
        thread.replaceChildren();
        more.hidden = true;
        for (const [id, control] of entries) {
          if (id === chat) {
            control.setAttribute('aria-current', 'true');
          } else {
            control.removeAttribute('aria-current');
          }
        }
      }
      asked += 1;
      const mine = asked;
      more.disabled = true;
      const page = await context.client.call('messages', [chat, offset, pageSize]);
      if (mine !== asked || chat !== current) {
        return;
      }
      section(page, thread, (shown) => {
        thread.append(
          ...shown.messages.map((message) =>
            line(message, context, value.chats.find((item) => item.id === chat)?.group === true),
          ),
        );
        offset += shown.messages.length;
        more.hidden = !shown.more;
        more.disabled = false;
      });
    };
    for (const chat of value.chats) {
      const entry = make(
        'button',
        { type: 'button' },
        make('span', {}, chat.title),
        make(
          'small',
          {},
          `${count(chat.count)} ${chat.count === 1 ? 'message' : 'messages'} ${chat.last === null ? '' : when(chat.last)}`.trim(),
        ),
      );
      entries.set(chat.id, entry);
      entry.addEventListener('click', () => {
        split.setAttribute('data-view', 'thread');
        guard(context, load(chat.id));
      });
      list.append(make('li', {}, entry));
    }
    split.append(list, make('div', {}, back, thread, more));
    panel.replaceChildren(note(describeCounts(value.counts)), split);
    const first = value.chats[0];
    if (first !== undefined) {
      entries.get(first.id)?.setAttribute('aria-current', 'true');
      current = first.id;
      guard(context, load(first.id));
    }
  });
}

function line(message: Message, context: Context, group: boolean): HTMLElement {
  const label =
    message.sender !== '' && (group || message.mine) && group
      ? [make('b', {}, message.sender)]
      : [];
  const attachments = message.attachments.map((item) =>
    item.row === null
      ? make('small', {}, `${item.name} is not in the backup`)
      : button(`Open ${item.name}`, () => guard(context, look(context, item.row ?? 0, item.name))),
  );
  const body =
    message.text === ''
      ? message.unread
        ? 'Text in a form this page does not read'
        : message.attachments.length > 0
          ? ''
          : ''
      : message.text;
  return make(
    'p',
    { 'data-mine': message.mine ? 'yes' : 'no' },
    make('time', {}, `${when(message.when)}${message.deleted ? ' deleted' : ''}`.trim()),
    ...label,
    body,
    ...attachments,
  );
}

async function contactsPanel(panel: HTMLElement, context: Context): Promise<void> {
  section(await context.client.call('contacts', []), panel, (value) => {
    if (value.people.length === 0) {
      panel.replaceChildren(note('No contacts'));
      return;
    }
    const more = (person: (typeof value.people)[number]): string =>
      [
        person.birthday === null ? '' : `Birthday ${day(person.birthday)}`,
        ...person.urls,
        ...person.addresses,
        person.note,
      ]
        .filter((part) => part !== '')
        .join('\n');
    panel.replaceChildren(
      note(describeCounts(value.counts)),
      make(
        'table',
        {},
        make(
          'thead',
          {},
          make(
            'tr',
            {},
            make('th', { scope: 'col' }, 'Name'),
            make('th', { scope: 'col' }, 'Phone'),
            make('th', { scope: 'col' }, 'Email'),
            make('th', { scope: 'col' }, 'More'),
          ),
        ),
        make(
          'tbody',
          {},
          ...value.people.map((person) =>
            make(
              'tr',
              {},
              make('th', { scope: 'row' }, person.name),
              make('td', {}, person.phones.join(', ')),
              make('td', {}, person.emails.join(', ')),
              make('td', { 'data-part': 'lines' }, more(person)),
            ),
          ),
        ),
      ),
    );
  });
}

async function notesPanel(panel: HTMLElement, context: Context): Promise<void> {
  section(await context.client.call('notes', []), panel, (notes) => {
    if (notes.length === 0) {
      panel.replaceChildren(note('No notes'));
      return;
    }
    const body = make('div', { 'data-part': 'note', tabindex: '0', 'aria-label': 'Note' });
    const list = make('ul', { 'data-part': 'chats' });
    for (const entry of notes) {
      const open = make(
        'button',
        { type: 'button' },
        make('span', {}, entry.title),
        make('small', {}, entry.locked ? 'Locked' : when(entry.changed)),
      );
      open.addEventListener('click', () => {
        guard(
          context,
          context.client
            .call('noteBody', [entry.id])
            .then((result) =>
              section(result, body, (text) => body.replaceChildren(make('pre', {}, text))),
            ),
        );
      });
      list.append(make('li', {}, open));
    }
    panel.replaceChildren(make('div', { 'data-part': 'split' }, list, body));
  });
}

async function voicePanel(panel: HTMLElement, context: Context): Promise<void> {
  const list = await context.client.call('recordings', []);
  if (list.length === 0) {
    panel.replaceChildren(note('Not in this backup'));
    return;
  }
  panel.replaceChildren(
    make(
      'table',
      {},
      make(
        'thead',
        {},
        make(
          'tr',
          {},
          make('th', { scope: 'col' }, 'Recording'),
          make('th', { scope: 'col' }, 'Date'),
          make('th', { scope: 'col' }, 'Size'),
          make('th', { scope: 'col' }, 'Actions'),
        ),
      ),
      make(
        'tbody',
        {},
        ...list.map((entry) =>
          make(
            'tr',
            {},
            make('th', { scope: 'row' }, entry.name),
            make('td', {}, when(entry.taken)),
            make('td', {}, bytes(entry.size)),
            make(
              'td',
              {},
              button('Play', () => guard(context, look(context, entry.row, entry.name))),
              button('Save', () => guard(context, save(context, entry.row, entry.name))),
            ),
          ),
        ),
      ),
    ),
  );
}

async function filesPanel(panel: HTMLElement, context: Context): Promise<void> {
  const filter = make('input', {
    type: 'search',
    'aria-label': 'Filter files',
    autocomplete: 'off',
    spellcheck: 'false',
    placeholder: 'Filter',
  });
  const body = make('tbody', {});
  const total = make('output', { role: 'status' });
  const previous = button('Previous', () => guard(context, go(-1)));
  const next = button('Next', () => guard(context, go(1)));
  let page = 0;
  let last = 0;
  const row = (entry: Entry): HTMLElement => {
    const ok = entry.state === 0;
    return make(
      'tr',
      { 'data-state': ok ? undefined : 'bad' },
      make('td', {}, ok ? checkbox(entry.row, entry.path) : ''),
      make('th', { scope: 'row' }, `${entry.domain}/${entry.path}`),
      make('td', {}, bytes(entry.size)),
      make('td', {}, when(entry.mtime)),
      make(
        'td',
        {},
        ...(ok
          ? [
              button('Open', () => guard(context, look(context, entry.row, entry.path))),
              button('Save', () =>
                guard(
                  context,
                  save(context, entry.row, entry.path.slice(entry.path.lastIndexOf('/') + 1)),
                ),
              ),
            ]
          : [make('span', {}, 'Cannot be read')]),
      ),
    );
  };
  let asked = 0;
  const load = async (): Promise<void> => {
    asked += 1;
    const mine = asked;
    const result = await context.client.call('list', [filter.value, page * pageSize, pageSize]);
    if (mine !== asked) {
      return;
    }
    body.replaceChildren(...result.entries.map(row));
    last = Math.max(0, Math.ceil(result.total / pageSize) - 1);
    total.value = `${count(result.total)} ${result.total === 1 ? 'file' : 'files'}`;
    previous.disabled = page === 0;
    next.disabled = page >= last;
  };
  const go = async (step: number): Promise<void> => {
    page = Math.min(last, Math.max(0, page + step));
    await load();
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  filter.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      page = 0;
      guard(context, load());
    }, 250);
  });
  selecting = () => {
    for (const box of body.querySelectorAll('input[type="checkbox"]')) {
      if (box instanceof HTMLInputElement) {
        box.checked = chosen.has(Number(box.dataset['row']));
      }
    }
  };
  panel.replaceChildren(
    filter,
    total,
    make(
      'table',
      {},
      make(
        'thead',
        {},
        make(
          'tr',
          {},
          make('th', { scope: 'col' }, 'Select'),
          make('th', { scope: 'col' }, 'Path'),
          make('th', { scope: 'col' }, 'Size'),
          make('th', { scope: 'col' }, 'Changed'),
          make('th', { scope: 'col' }, 'Actions'),
        ),
      ),
      body,
    ),
    make('div', { 'data-part': 'pager' }, previous, next),
  );
  await load();
}

async function reportPanel(panel: HTMLElement, context: Context): Promise<void> {
  const render = async (): Promise<void> => {
    const report = await context.client.call('report', []);
    const parts: Node[] = [
      make(
        'p',
        { role: 'status' },
        `${count(report.checked)} of ${count(report.total)} ${plural(report.total, 'file', 'files')} checked`,
      ),
    ];
    for (const group of report.groups) {
      parts.push(
        make('h2', {}, `${group.kind}: ${count(group.count)}`),
        make('ul', {}, ...group.names.map((name) => make('li', {}, name))),
      );
      if (group.count > group.names.length) {
        const more = group.count - group.names.length;
        parts.push(note(`${count(more)} more ${plural(more, 'is', 'are')} not listed`));
      }
    }
    if (report.notes.length > 0) {
      parts.push(
        make('h2', {}, 'Notes'),
        make('ul', {}, ...report.notes.map((text) => make('li', {}, text))),
      );
    }
    panel.replaceChildren(...parts);
    if (!report.done) {
      setTimeout(() => {
        if (panel.isConnected) {
          guard(context, render());
        }
      }, 1500);
    }
  };
  await render();
}

/** The screens, one tab each. A tab loads when it is first shown, so a large backup opens at once. */
export function panels(context: Context): void {
  clearPanels();
  const { summary } = context;
  find('#look', HTMLDialogElement).onclose = () => {
    find('#shown', HTMLElement).replaceChildren();
    forgetPreview();
  };
  const tabs: Tab[] = [
    { id: 'photos', label: `Photos ${count(summary.photos)}`, render: photosPanel },
    { id: 'messages', label: 'Messages', render: messagesPanel },
    { id: 'contacts', label: 'Contacts', render: contactsPanel },
    { id: 'notes', label: 'Notes', render: notesPanel },
    { id: 'voice', label: `Voice ${count(summary.recordings)}`, render: voicePanel },
    { id: 'files', label: `All files ${count(summary.files)}`, render: filesPanel },
    { id: 'report', label: 'Report', render: reportPanel },
  ];
  const list = find('#tabs', HTMLElement);
  const panel = find('#panel', HTMLElement);
  const buttons = tabs.map((tab) => {
    const control = make(
      'button',
      {
        type: 'button',
        role: 'tab',
        id: `tab-${tab.id}`,
        'aria-selected': 'false',
        'aria-controls': 'panel',
        tabindex: '-1',
      },
      tab.label,
    );
    control.addEventListener('click', () => guard(context, show(tab, control)));
    return control;
  });
  const show = async (tab: Tab, control: HTMLButtonElement): Promise<void> => {
    for (const other of buttons) {
      other.setAttribute('aria-selected', other === control ? 'true' : 'false');
      other.tabIndex = other === control ? 0 : -1;
    }
    panel.setAttribute('aria-labelledby', control.id);
    forget();
    const view = make('div', { 'data-part': 'view' });
    panel.replaceChildren(view);
    reading(view);
    try {
      await context.client.call('trim', []);
      await tab.render(view, context);
    } catch (error) {
      view.replaceChildren(
        make(
          'p',
          { role: 'alert', 'data-state': 'error' },
          error instanceof Failed ? error.message : 'This part cannot be read.',
        ),
      );
    }
  };
  list.addEventListener('keydown', (event) => {
    const active = document.activeElement;
    const at = active instanceof HTMLButtonElement ? buttons.indexOf(active) : -1;
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (event.key === 'Home' || event.key === 'End') {
      const edge = event.key === 'Home' ? buttons[0] : buttons[buttons.length - 1];
      edge?.focus();
      edge?.click();
    }
    if (step !== 0 && at >= 0) {
      const target = buttons[(at + step + buttons.length) % buttons.length];
      target?.focus();
      target?.click();
    }
  });
  list.replaceChildren(...buttons);
  find('#archive', HTMLButtonElement).onclick = () => guard(context, saveArchive(context));
  find('#clear', HTMLButtonElement).onclick = () => {
    chosen.clear();
    updateSelection();
    for (const box of panel.querySelectorAll('input[type="checkbox"]')) {
      if (box instanceof HTMLInputElement) {
        box.checked = false;
      }
    }
  };
  find('#closelook', HTMLButtonElement).onclick = () => {
    find('#look', HTMLDialogElement).close();
    find('#shown', HTMLElement).replaceChildren();
    forget();
  };
  updateSelection();
  const first = buttons[0];
  const tab = tabs[0];
  if (first !== undefined && tab !== undefined) {
    guard(context, show(tab, first));
  }
  void context.client.call('chats', []).then((result) => {
    const control = buttons[1];
    if (control !== undefined && result.status === 'ok') {
      control.textContent = `Messages ${count(result.value.chats.length)}`;
    }
  }, ignore);
  void context.client.call('contacts', []).then((result) => {
    const control = buttons[2];
    if (control !== undefined && result.status === 'ok') {
      control.textContent = `Contacts ${count(result.value.people.length)}`;
    }
  }, ignore);
  void context.client.call('notes', []).then((result) => {
    const control = buttons[3];
    if (control !== undefined && result.status === 'ok') {
      control.textContent = `Notes ${count(result.value.length)}`;
    }
  }, ignore);
  context.client.call('check', []).catch(ignore);
}
