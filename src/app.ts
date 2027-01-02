import type { Info } from './backup.ts';
import { type Client, Failed } from './client.ts';
import { find, make } from './dom.ts';
import { backupsIn, type Found, sizeWarning, whereLine } from './folder.ts';
import { day } from './format.ts';
import { type Context, clearPanels, panels } from './panels.ts';

const stages: Readonly<Record<string, string>> = {
  key: 'Making the key',
  manifest: 'Reading the file list',
  index: 'Indexing files',
};

function describeFailure(error: unknown): string {
  if (error instanceof Failed) {
    return error.message;
  }
  return 'Something went wrong. Close the page and try again.';
}

/** Connects the page to the worker. Everything from the backup goes in as text, never as markup. */
export function run(connect: () => Client): void {
  const input = find('#folder', HTMLInputElement);
  const start = find('#start', HTMLElement);
  const unlock = find('#unlock', HTMLElement);
  const view = find('#view', HTMLElement);
  const problem = find('#problem', HTMLElement);
  const status = find('#status', HTMLOutputElement);
  const close = find('#close', HTMLButtonElement);
  const form = find('#form', HTMLFormElement);
  const password = find('#password', HTMLInputElement);
  const opener = find('#open', HTMLButtonElement);
  const working = find('#working', HTMLProgressElement);
  const device = find('#device', HTMLElement);
  const facts = find('#facts', HTMLElement);
  const choice = find('#choice', HTMLElement);
  const which = find('#which', HTMLSelectElement);
  const title = find('#title', HTMLElement);
  const warning = find('#warning', HTMLElement);
  find('#where', HTMLElement).textContent = whereLine(navigator.platform);
  if (!CSS.supports('-webkit-text-security', 'disc')) {
    password.type = 'password';
  }
  let client: Client | undefined;
  let found: Found[] = [];

  const say = (text: string): void => {
    status.value = text;
  };
  const clearProblem = (): void => {
    problem.hidden = true;
    problem.textContent = '';
  };
  const fail = (text: string): void => {
    if (text === '') {
      clearProblem();
      return;
    }
    problem.textContent = text;
    problem.hidden = false;
  };
  const reset = (): void => {
    client?.stop();
    client = undefined;
    password.value = '';
    unlock.hidden = true;
    view.hidden = true;
    close.hidden = true;
    start.hidden = false;
    working.hidden = true;
    opener.disabled = false;
    input.value = '';
    found = [];
    say('');
    choice.hidden = true;
    which.replaceChildren();
    for (const element of [title, device, facts]) {
      element.replaceChildren();
    }
    clearPanels();
    clearProblem();
    warning.textContent = '';
    warning.hidden = true;
  };

  const showFacts = (info: Info): void => {
    const rows: [string, string][] = [
      ['System', info.system === '' ? 'iOS' : `iOS ${info.system}`],
      ['Made', info.date === undefined ? '' : day(info.date)],
      ['Protection', info.encrypted ? 'Encrypted' : 'Not encrypted'],
      ...(info.finished === false
        ? ([['State', 'Not finished']] satisfies [string, string][])
        : []),
    ];
    facts.replaceChildren(
      ...rows
        .filter(([, value]) => value !== '')
        .flatMap(([name, value]) => [make('dt', {}, name), make('dd', {}, value)]),
    );
    device.textContent = info.name;
  };

  const inspect = async (index: number): Promise<void> => {
    clearProblem();
    const chosen = found[index];
    if (chosen === undefined || client === undefined) {
      return;
    }
    const session = client;
    say('Reading the folder');
    try {
      const info = await session.inspect(chosen.files);
      say('');
      if (!info.encrypted) {
        unlock.hidden = true;
        fail('This backup is not encrypted. This page opens encrypted backups only.');
        return;
      }
      showFacts(info);
      warning.textContent = sizeWarning(chosen.files.length);
      warning.hidden = warning.textContent === '';
      start.hidden = true;
      unlock.hidden = false;
      close.hidden = false;
      password.focus();
    } catch (error) {
      say('');
      unlock.hidden = true;
      fail(describeFailure(error));
    }
  };

  const label = async (session: Client, backup: Found): Promise<string> => {
    try {
      const info = await session.inspect(backup.files);
      const date = info.date === undefined ? '' : `, ${day(info.date)}`;
      return `${info.name}${date}${info.encrypted ? '' : ', not encrypted'}`;
    } catch (error) {
      return `${backup.name}: ${describeFailure(error)}`;
    }
  };

  const begin = async (): Promise<void> => {
    client?.stop();
    const session = connect();
    client = session;
    say('Reading the folder');
    if (found.length === 1) {
      await inspect(0);
      return;
    }
    const names = [];
    for (const backup of found) {
      names.push(await label(session, backup));
    }
    say('');
    which.replaceChildren(
      make('option', { value: '-1' }, 'Choose a backup'),
      ...names.map((name, index) => make('option', { value: String(index) }, name)),
    );
    choice.hidden = false;
    close.hidden = false;
    start.hidden = true;
  };

  input.addEventListener('change', () => {
    clearProblem();
    if (input.files === null || input.files.length === 0) {
      fail(
        'No files were chosen. If the browser refused the folder, copy it somewhere else and choose the copy.',
      );
      return;
    }
    found = backupsIn(input.files);
    guarded(begin());
  });

  const guarded = (work: Promise<void>): void => {
    work.catch((error: unknown) => {
      say('');
      fail(describeFailure(error));
    });
  };

  which.addEventListener('change', () => {
    const index = Number(which.value);
    if (index >= 0) {
      guarded(inspect(index));
    }
  });
  close.addEventListener('click', reset);

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const session = client;
    if (session === undefined || password.value === '') {
      return;
    }
    const secret = new TextEncoder().encode(password.value);
    password.value = '';
    opener.disabled = true;
    working.hidden = false;
    clearProblem();
    const finished = (): void => {
      working.hidden = true;
      opener.disabled = false;
    };
    const opening = session.call('open', [secret], {
      progress: (tick) => say(stages[tick.stage ?? ''] ?? ''),
    });
    secret.fill(0);
    opening.then(
      (summary) => {
        finished();
        say('');
        found = [];
        input.value = '';
        unlock.hidden = true;
        view.hidden = false;
        title.textContent = summary.info.name;
        const context: Context = { client: session, summary, say, fail };
        panels(context);
      },
      (error: unknown) => {
        finished();
        say('');
        fail(describeFailure(error));
        password.focus();
      },
    );
  });
}
