import type { Info } from './backup.ts';
import { type Client, Failed } from './client.ts';
import { find, make } from './dom.ts';
import { backupsIn, type Found } from './folder.ts';
import { day } from './format.ts';
import { type Context, panels } from './panels.ts';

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
    view.querySelector('#panel')?.replaceChildren();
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

  const inspect = async (): Promise<void> => {
    clearProblem();
    const chosen = found[which.selectedIndex] ?? found[0];
    if (chosen === undefined) {
      return;
    }
    client?.stop();
    client = connect();
    try {
      const info = await client.call('inspect', [chosen.files]);
      showFacts(info);
      start.hidden = true;
      unlock.hidden = false;
      close.hidden = false;
      password.focus();
    } catch (error) {
      client.stop();
      client = undefined;
      fail(describeFailure(error));
    }
  };

  input.addEventListener('change', () => {
    clearProblem();
    if (input.files === null || input.files.length === 0) {
      return;
    }
    found = backupsIn(input.files);
    which.replaceChildren(
      ...found.map((backup, index) => make('option', { value: String(index) }, backup.name)),
    );
    choice.hidden = found.length < 2;
    void inspect();
  });

  which.addEventListener('change', () => void inspect());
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
