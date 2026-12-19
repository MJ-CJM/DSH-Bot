import type { Agent } from '@deepseek-ai/dsh-agent';
import { QUOTA_EXCEEDED_CODE, type LlmFailure, type StreamChunk } from '@deepseek-ai/dsh-llm';
import { classifyModelFailure, normalizeModelFailure } from '../../shared/model-failure.js';

function normalizeErrorChunk(chunk: StreamChunk): StreamChunk {
  if (chunk.type !== 'finish' || chunk.reason.kind !== 'error') return chunk;
  const normalized = normalizeModelFailure(chunk.reason.failure);
  if (normalized === chunk.reason.failure) return chunk;
  const failure: LlmFailure = {
    ...normalized,
    code: normalized.code ?? QUOTA_EXCEEDED_CODE,
  };
  return { ...chunk, reason: { kind: 'error', failure } };
}

/**
 * Reclassify balance/resource-package exhaustion errors (such as HTTP 429 + code 1113
 * surfaced as `RATE_LIMIT`) to canonical `QUOTA` and short-circuit automatic retries
 * for non-transient account failures (`quota` and `auth`), while passing genuine
 * transient HTTP 429 (`RATE_LIMIT`) and other retryable errors through to the Host's
 * native retry policy.
 */
export function protectModelFailure(agent: Agent): () => void {
  const offStream = agent.ctx.on('llm/stream', async function* (options, next) {
    if (options.sessionId !== agent.id) {
      yield* next();
      return;
    }
    for await (const chunk of next()) {
      yield normalizeErrorChunk(chunk);
    }
  });
  const offRequestError = agent.ctx.on(
    'agent/request-error',
    async (payload, next) => {
      const { kind } = classifyModelFailure(payload.failure);
      if (kind === 'quota' || kind === 'auth') {
        return undefined;
      }
      return next();
    },
    { prepend: true },
  );
  return () => {
    offRequestError();
    offStream();
  };
}
