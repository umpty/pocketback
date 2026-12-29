import { expect, test } from 'vitest';
import { Client, Failed } from '../../src/client.ts';
import { asSource, bytesOf, make, secret } from './support.ts';

test('the page talks to the worker: inspect, open, read, save and a failure with its reason', async () => {
  const client = new Client();
  const folder = await make();
  const info = await client.call('inspect', [[...asSource(folder)]]);
  expect(info.name).toBe('iPhone of A.');
  const stages: string[] = [];
  const summary = await client.call('open', [bytesOf(secret)], {
    progress: (tick) => stages.push(tick.stage ?? ''),
  });
  expect(summary.photos).toBe(4);
  expect(stages).toContain('key');
  const list = await client.call('list', ['readme', 0, 10]);
  const row = list.entries[0]?.row ?? 0;
  const pieces: number[] = [];
  const saved = await client.call('save', [row], {
    chunk: async (chunk) => {
      pieces.push(chunk.length);
    },
  });
  expect(saved.size).toBe(24);
  expect(pieces).toEqual([24]);
  const ticks: number[] = [];
  await client.call('check', [], { progress: (tick) => ticks.push(tick.done ?? 0) });
  expect((await client.call('report', [])).done).toBe(true);
  await expect(
    client.call('save', [99_999], { chunk: async () => undefined }),
  ).rejects.toBeInstanceOf(Failed);
  await client.call('close', []);
  client.stop();
});

test('a sink that fails ends the call with an error', async () => {
  const client = new Client();
  const folder = await make();
  await client.call('inspect', [[...asSource(folder)]]);
  await client.call('open', [bytesOf(secret)]);
  const list = await client.call('list', ['readme', 0, 10]);
  await expect(
    client.call('save', [list.entries[0]?.row ?? 0], {
      chunk: async () => {
        throw new Error('disk full');
      },
    }),
  ).rejects.toThrow('disk full');
  client.stop();
});

test('stopping the worker ends what is waiting, and a wrong password has its reason', async () => {
  const client = new Client();
  const folder = await make();
  await client.call('inspect', [[...asSource(folder)]]);
  await expect(client.call('open', [bytesOf('wrong')])).rejects.toMatchObject({
    reason: 'wrong-password',
  });
  const waiting = client.call('open', [bytesOf(secret)]).catch((error: unknown) => error);
  client.stop();
  expect(await waiting).toBeInstanceOf(Error);
});
