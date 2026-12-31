import { it, expect } from 'vitest';
import type { StreamChunk } from '@deepseek-ai/dsh-llm';
import { readScopedOutput } from '../src/host/common/scoped-output.js';

const text = (value: string): StreamChunk => ({ type: 'text-delta', index: 0, text: value });
const stop: StreamChunk = { type: 'finish', reason: { kind: 'stop' } };
const read = (...chunks: StreamChunk[]) =>
  readScopedOutput(
    (async function* () {
      yield* chunks;
    })(),
    () => {}
  );

it('only returns a complete text response', async () => {
  expect(await read(text('  done '), stop)).toMatchObject({ response: 'done' });
  await expect(read(stop)).rejects.toMatchObject({ issue: 'empty' });
  await expect(read(text('unsent'))).rejects.toMatchObject({ issue: 'incomplete' });
  await expect(read(text('draft'), stop, text('more'))).rejects.toMatchObject({ issue: 'incomplete' });
});

it('rejects even parseable drafts at a model limit without reflecting content', async () => {
  const result = read(text('{"script":"private-draft"}'), { type: 'finish', reason: { kind: 'max-tokens' } });
  await expect(result).rejects.toMatchObject({ issue: 'limit', message: 'channel-output-limit' });
});
it('rejects tool calls and credential-shaped output instead of treating them as truncation', async () => {
  await expect(read({ type: 'block-start', index: 0, blockType: 'tool-call' }, stop)).rejects.toMatchObject({
    issue: 'rejected',
  });
  await expect(read(text('draft'), { type: 'finish', reason: { kind: 'tool-calls' } })).rejects.toMatchObject({
    issue: 'rejected',
  });
  await expect(read(text(`sk-${'x'.repeat(22)}`), stop)).rejects.toMatchObject({ issue: 'rejected' });
});
it('rechecks authority while reading and honors cancellation before release', async () => {
  let active = true;
  const stream = (async function* () {
    yield text('discard');
    yield stop;
    active = false;
  })();
  await expect(
    readScopedOutput(stream, () => {
      if (!active) throw new Error('revoked');
    })
  ).rejects.toThrow('revoked');
});
