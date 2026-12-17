import type { Agent } from '@deepseek-ai/dsh-agent';
import type { StreamChunk } from '@deepseek-ai/dsh-llm';
import type { DispatchPage } from '../../shared/external-dispatch.js';

type Issue = NonNullable<DispatchPage['timelineIssue']>;
const failures = new WeakMap<Agent, { seq: number; issue: Issue }>();

function failureKind(error: unknown, fallback: Issue): Issue {
  const { code, name } = (error ?? {}) as { code?: unknown; name?: unknown };
  if ((error instanceof Error && error.message === 'Timeline summary timed out') ||
      name === 'TimeoutError' || code === 'TIMEOUT' || code === 'ETIMEDOUT') return 'timeout';
  if (name === 'AbortError' || code === 'ABORTED') return 'cancelled';
  if (code === 'PERMISSION_DENIED' || code === 'MISSING_CREDENTIAL' || code === 'UNAUTHORIZED') return 'denied';
  return fallback;
}

/** Observe, never consume, repair or replay the native report stream. */
export async function* observeReport(agent: Agent, signal: AbortSignal | undefined,
  stream: AsyncIterable<StreamChunk>, admitted: () => boolean) {
  const seq = agent.session.seq;
  let issue: Issue | undefined = 'missing';
  try {
    for await (const chunk of stream) {
      if (chunk.type === 'finish') {
        const reason = chunk.reason;
        issue = reason.kind === 'stop' ? undefined :
          reason.kind === 'aborted' ? failureKind(reason.failure, 'cancelled') :
          reason.kind === 'error' ? failureKind(reason.failure, 'error') :
          reason.kind === 'max-tokens' ? 'limit' : 'abnormal';
      }
      yield chunk;
    }
  } catch (cause) {
    issue = failureKind(cause, admitted() ? 'error' : 'denied');
    throw cause;
  } finally {
    if (signal?.aborted) issue = failureKind(signal.reason, 'cancelled');
    if (issue && seq >= (failures.get(agent)?.seq ?? -1)) failures.set(agent, { seq, issue });
  }
}

export function timelineIssue(agent: Agent | undefined): Issue | undefined {
  if (!agent?.session.snapshotEvents) return;
  const failure = failures.get(agent);
  const event = agent.session.snapshotEvents().findLast(e =>
    ['plugin:timeline/report', 'plugin:timeline/failure'].includes(String(e.type)));
  if (!event || (failure && failure.seq > event.seq)) return failure?.issue;
  if (String(event.type) === 'plugin:timeline/report') return;
  // Use known host signals only. Provider errors can contain private prompts.
  const message = (event.data as { message?: unknown } | undefined)?.message;
  if (message === 'Timeline could not save the Session. Check storage and retry.' ||
      message === 'Timeline requires durable session persistence') return 'storage';
  if (message === 'Timeline summary timed out') return 'timeout';
  return failure?.issue ?? 'abnormal';
}
