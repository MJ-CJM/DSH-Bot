import { BlockAssembler, type StreamChunk } from '@deepseek-ai/dsh-llm';
import { hasCredential } from '../../shared/secrets.js';

export class ScopedOutputError extends Error {
  constructor(readonly issue: 'limit' | 'rejected' | 'empty' | 'incomplete' | 'provider') {
    super(`channel-output-${issue}`);
  }
}

// Do not forward any provider data until an entire plain-text response has
// passed validation. The error contains only a closed category, never body,
// replay metadata, reasoning, tool arguments or provider diagnostics.
export async function readScopedOutput(stream: AsyncIterable<StreamChunk>, check: () => void) {
  const assembled = new BlockAssembler();
  let finished = false;
  for await (const chunk of stream) {
    check();
    if (
      chunk.type === 'tool-call-delta' ||
      (chunk.type === 'block-start' && chunk.blockType === 'tool-call') ||
      (chunk.type === 'block-end' && chunk.block.type === 'tool-call')
    )
      throw new ScopedOutputError('rejected');
    if (finished) throw new ScopedOutputError('incomplete');
    if (chunk.type === 'finish') finished = true;
    assembled.push(chunk);
  }
  check();
  if (!finished) throw new ScopedOutputError('incomplete');
  const kind = assembled.finish.kind;
  if (kind === 'tool-calls') throw new ScopedOutputError('rejected');
  if (kind === 'max-tokens') throw new ScopedOutputError('limit');
  if (kind !== 'stop') throw new ScopedOutputError('provider');
  const response = assembled
    .blocks()
    .flatMap((b) => (b.type === 'text' ? [b.text] : []))
    .join('')
    .trim();
  if (!response) throw new ScopedOutputError('empty');
  if (response.length > 32000 || hasCredential(response)) throw new ScopedOutputError('rejected');
  return { response, usage: assembled.usage };
}
