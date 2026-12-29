import { expect, test, vi } from 'vitest';
import page from '../../index.html?raw';
import { run } from '../../src/app.ts';
import { Client } from '../../src/client.ts';
import type { Folder } from '../support/maker.ts';
import { make, secret } from './support.ts';

export const clients: Client[] = [];

export function ui(name: string, body: () => Promise<void>): void {
  test(name, body, 90_000);
}

export function mount(): void {
  const parsed = new DOMParser().parseFromString(page, 'text/html');
  document.body.replaceChildren(...parsed.body.children);
  run(() => {
    const client = new Client();
    clients.push(client);
    return client;
  });
}

export function element<T extends Element>(selector: string, type: new () => T): T {
  const found = document.querySelector(selector);
  if (!(found instanceof type)) {
    throw new Error(`no ${selector}`);
  }
  return found;
}

export function filesOf(folder: Folder, root = 'Backup'): File[] {
  return [...folder].map(([path, data]) => {
    const file = new File([Uint8Array.from(data)], path.slice(path.lastIndexOf('/') + 1));
    Object.defineProperty(file, 'webkitRelativePath', { value: `${root}/${path}` });
    return file;
  });
}

export function pickFolder(files: File[]): void {
  const input = element('#folder', HTMLInputElement);
  Object.defineProperty(input, 'files', { value: files, configurable: true });
  input.dispatchEvent(new Event('change'));
}

export async function until(check: () => unknown): Promise<void> {
  await vi.waitFor(() => expect(check()).toBeTruthy(), { timeout: 15_000, interval: 25 });
}

export function text(selector: string): string {
  return document.querySelector(selector)?.textContent ?? '';
}

export async function openBackup(folder?: Folder): Promise<void> {
  mount();
  pickFolder(filesOf(folder ?? (await make())));
  await until(() => !element('#unlock', HTMLElement).hidden);
  element('#password', HTMLInputElement).value = secret;
  element('#form', HTMLFormElement).requestSubmit();
  await until(() => !element('#view', HTMLElement).hidden);
}

export function tab(name: RegExp): HTMLButtonElement {
  const found = [...document.querySelectorAll('[role="tab"]')].find((control) =>
    name.test(control.textContent ?? ''),
  );
  if (!(found instanceof HTMLButtonElement)) {
    throw new Error(`no tab ${name}`);
  }
  return found;
}

export async function show(name: RegExp): Promise<void> {
  tab(name).click();
  await until(() => !document.querySelector('#panel [data-state="loading"]'));
}

export function button(label: string, root: ParentNode = document): HTMLButtonElement {
  const found = [...root.querySelectorAll('button')].find(
    (control) => control.textContent === label,
  );
  if (found === undefined) {
    throw new Error(`no button ${label}`);
  }
  return found;
}
