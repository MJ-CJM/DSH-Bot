import { OperationError } from '../common/operations.js';
import type { EngineThread } from './engine-thread.js';
import type { DispatchRow } from '../../shared/external-dispatch.js';
import { hasCredential } from '../../shared/secrets.js';

// Stable DSH operation/authorization ID, replaceable ACP process. Never retry a prompt.
export async function restartableThread(
  start: (signal: AbortSignal) => Promise<EngineThread>,
  signal: AbortSignal,
  valid: () => boolean,
): Promise<EngineThread> {
  const first = await start(signal);
  const lifetime = new AbortController();
  let child: EngineThread | undefined = first;
  let opening: Promise<EngineThread> | undefined;
  let busy = false;
  const invalid = () => new OperationError('conflict');
  const close = () => {
    lifetime.abort();
    child?.close();
  };
  return {
    id: first.id,
    currentContext: () => child?.currentContext?.(),
    email: first.email,
    model: first.model,
    instructionSources: [],
    get closed() {
      return lifetime.signal.aborted || !!child?.closed;
    },
    close,
    async waitForClose() {
      close();
      const pending = await opening?.catch(() => undefined);
      return (await (pending ?? child)?.waitForClose()) ?? true;
    },
    async validate() {
      if (lifetime.signal.aborted || !valid()) throw invalid();
      await child?.validate();
    },
    async readLimits() {
      throw invalid();
    },
    async send(text, cancel, ...rest) {
      if (busy || lifetime.signal.aborted || !valid()) throw invalid();
      busy = true;
      try {
        if (!child) {
          opening = start(AbortSignal.any([lifetime.signal, cancel]));
          child = await opening;
          opening = undefined;
          if (lifetime.signal.aborted || child.email !== first.email || child.model !== first.model || !valid()) {
            close();
            throw invalid();
          }
        }
        const result = await child.send(text, cancel, ...rest);
        if (result.state === 'stopped') {
          if (!(await child.waitForClose())) {
            close();
            throw new OperationError('recovery-needed');
          }
          child = undefined;
        }
        return result;
      } catch (e) {
        close();
        throw e;
      } finally {
        busy = false;
      }
    },
  };
}

// Only turns that already went to this exact, still-active logical conversation.
export function recoveryHistory(
  rows: DispatchRow[],
  chatId: string,
  epoch: number,
  limit: number,
  budget: number,
) {
  const pairs: { question: string; answer: string }[] = [];
  for (const r of rows
    .filter(
      (r) =>
        r.chatId === chatId &&
        r.memoryEpoch === epoch &&
        !r.group &&
        r.state === 'completed' &&
        r.executor === 'acp' &&
        r.timelineCommandId &&
        !r.memoryDerived,
    )
    .sort((a, b) => b.createdAt - a.createdAt)) {
    if (pairs.length >= limit) break;
    if (!r.userText || !r.output || hasCredential(r.userText) || hasCredential(r.output)) continue;
    const next = { question: r.userText, answer: r.output };
    if ([...JSON.stringify([next, ...pairs])].length > budget) break;
    pairs.unshift(next);
  }
  return pairs;
}
