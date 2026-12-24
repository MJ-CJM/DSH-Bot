import type { Agent } from '@deepseek-ai/dsh-agent';
import { GROUP_FAILURE_MESSAGE_MAX, type GroupFailure } from '../../shared/groups.js';
import { normalizeModelFailure } from '../../shared/model-failure.js';
import { MEMORY_TOOL_BLOCKED } from '../memory/cleanup-scope.js';

const clip = (text: string) => {
  if (text.length <= GROUP_FAILURE_MESSAGE_MAX) return text;
  let end = GROUP_FAILURE_MESSAGE_MAX - 1;
  if (/[\uD800-\uDBFF]/.test(text.charAt(end - 1))) end--;
  return `${text.slice(0, end)}…`;
};

/**
 * Read one member run's native terminal failure from the child's own Session log.
 * A local `spawn` result reports only `stopReason: 'error'` (it fills `diagnostic`
 * for out-of-process runs only); the structured `LlmFailure` is on `turn/end`.
 * Only a turn that ended after this delivery started counts, so an earlier run's
 * failure is never attributed to a later one.
 */
export function memberRunFailure(agent: Pick<Agent, 'session'> | undefined, startedAt: number, stopReason = 'error'): GroupFailure | undefined {
  const events = agent?.session.snapshotEvents() ?? [];
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index];
    if (event?.type === 'turn/start') return undefined;
    if (event?.type !== 'turn/end') continue;
    const reason = event.data.reason;
    if (event.time < startedAt) return undefined;
    // A blocked step has no native error payload. Never infer the cause
    // from model prose, an earlier failed call, or an unrelated cancellation.
    if (stopReason === 'refusal' && reason.kind === 'blocked') {
      const last = events.slice(0, index).findLast(e => e.surfaceOp || e.type === 'turn/start' || e.type === 'step/start');
      if (last?.type === 'tool/result' && last.time >= startedAt && last.data.turn === event.data.turn) {
        const { message } = last.data;
        if (message.isError && message.source?.kind === 'tool' && message.source.callId === message.toolCallId &&
            message.content.length === 1 && message.content[0]?.type === 'text' && message.content[0].text === `Error: ${MEMORY_TOOL_BLOCKED}`)
          return { code: 'DSH_BOT_MEMORY_TOOL_BLOCKED', message: MEMORY_TOOL_BLOCKED };
      }
      return undefined;
    }
    if (stopReason === 'aborted' && reason.kind === 'aborted' && reason.reason.kind === 'hook' &&
        reason.reason.reason === 'Memory admission blocked')
      return { code: 'DSH_BOT_MEMORY_ADMISSION', message: reason.reason.reason };
    if (stopReason !== 'error' || reason.kind !== 'error') return undefined;
    const normalized = normalizeModelFailure(reason.error);
    const { code, status, message } = normalized;
    const requestId = reason.error.requestId ?? /\brequest_id\s*[:=]\s*([\w.-]{1,128})(?=[\s),"'\]]|$)/i.exec(message)?.[1];
    return {
      ...(code ? { code: code.slice(0, 64) } : {}),
      ...(Number.isInteger(status) ? { status } : {}),
      ...(requestId && /^[\w.-]{1,128}$/.test(requestId) ? { requestId } : {}),
      message: clip(message),
    };
  }
  return undefined;
}
