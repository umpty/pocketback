import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import init from '@sqlite.org/sqlite-wasm';
import { database } from '../support/content.ts';
import { type Item, makeBackup } from '../support/maker.ts';

export const bulkPassword = 'bulk';

function messageStatements(count: number): string[] {
  const start = 1_700_000_000;
  const statements = [
    'create table handle (ROWID integer primary key, id text, service text)',
    'create table chat (ROWID integer primary key, chat_identifier text, display_name text, service_name text, style integer)',
    'create table message (ROWID integer primary key, guid text, text text, attributedBody blob, handle_id integer, date integer, is_from_me integer, service text, cache_has_attachments integer)',
    'create table chat_message_join (chat_id integer, message_id integer)',
    'create table chat_handle_join (chat_id integer, handle_id integer)',
    'create table attachment (ROWID integer primary key, filename text, mime_type text, transfer_name text, total_bytes integer)',
    'create table message_attachment_join (message_id integer, attachment_id integer)',
    "insert into handle values (1, '+31600000001', 'iMessage')",
    "insert into chat values (1, '+31600000001', null, 'iMessage', 45)",
    'insert into chat_handle_join values (1, 1)',
    `with recursive n(i) as (select 1 union all select i + 1 from n where i < ${count}) insert into message select i, 'g' || i, 'Message number ' || i || ' with some words in it to give it a size', null, 1, (${start} - 978307200 + i * 60) * 1000000000, i % 2, 'iMessage', 0 from n`,
    `insert into chat_message_join select 1, ROWID from message`,
  ];
  return statements;
}

/** Writes a backup with the given number of small files and messages, and the usual contents, into a directory. */
export async function makeBulk(directory: string, count: number, messages = 0): Promise<void> {
  const sqlite3 = await init();
  const filler: Item[] = Array.from({ length: count }, (_, index) => ({
    domain: 'AppDomain-com.example.bulk',
    path: `Documents/file-${index}.txt`,
    data: new TextEncoder().encode(`file ${index}`),
  }));
  const chat: Item[] =
    messages > 0
      ? [
          {
            domain: 'HomeDomain',
            path: 'Library/SMS/sms.db',
            data: database(sqlite3, messageStatements(messages)),
          },
        ]
      : [];
  const items = [...filler, ...chat];
  const folder = await makeBackup(sqlite3, {
    password: bulkPassword,
    first: 1000,
    second: 1000,
    items,
  });
  for (const [path, bytes] of folder) {
    const target = join(directory, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes);
  }
}
