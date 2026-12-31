import type { Agent } from '@deepseek-ai/dsh-agent';
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm';
import { isDeepStrictEqual } from 'node:util';
import { isNativeAmbientMessage } from './common/native-ambient-source.js';
import { isWorkingDirectoryNotice } from './common/working-directory-notice.js';
import { OperationError } from './common/operations.js';

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'dsh-bot-channel-setup': { kind: 'dsh-bot-channel-setup'; form: 'notice'; summary: 'Messaging' };
    'dsh-bot-main-setup': { kind: 'dsh-bot-main-setup'; form: 'notice'; summary: 'Bot' };
  }
}

const setupMessages = new WeakMap<Agent, UserMessage>();
export function currentSetup(agent: Agent, message: UserMessage) {
  const issued = setupMessages.get(agent);
  return !!issued && message.id === issued.id && isDeepStrictEqual(message, issued);
}

// The native session list treats even a titled command-only session as a
// reusable blank until its first turn. Give only an idle, verified Bot main
// one empty turn. Never manufacture session events or run a model for it.
export async function ensureMainVisible(agent: Agent, check: () => void, origin: 'channel' | 'create') {
  const started = () => agent.session.snapshotEvents().some((e) => e.type === 'turn/start');
  if (started()) return false;
  await agent.whenIdle();
  check();
  if (started()) return false;
  const ambient = (message: UserMessage) =>
    isNativeAmbientMessage(message) || isWorkingDirectoryNotice(agent, message);
  if (agent.status !== 'idle' || agent.inbox.nextTurn.length || !agent.inbox.nextStep.every(ambient) ||
    setupMessages.has(agent)) throw new OperationError('approval-denied');
  const source = origin === 'channel'
    ? { kind: 'dsh-bot-channel-setup', form: 'notice', summary: 'Messaging' } as const
    : { kind: 'dsh-bot-main-setup', form: 'notice', summary: 'Bot' } as const;
  const marker = createUserMessage({
    source,
    content: [{ type: 'text', text: source.summary }],
  });
  const ours = (message: UserMessage) => currentSetup(agent, message);
  let setup: { turn: number; step: number } | undefined;
  const release = agent.ctx.effect(function* () {
    yield agent.ctx.on(
      'agent/request',
      async (payload, next) => {
        if (payload.agent === agent && setup?.turn === payload.turn && setup.step === payload.step)
          throw new OperationError('unavailable');
        return next();
      },
      { prepend: true }
    );
    yield agent.ctx.on(
      'agent/pre-step',
      async (payload, next) => {
        if (payload.agent !== agent || !payload.messages.some(ours)) return next();
        const alone = payload.messages.every((m) => ours(m) || ambient(m));
        const decision = await next();
        if (decision.kind === 'reject') return decision;
        // A simultaneous user or teammate prompt keeps its own admission
        // decision. Only remove the exact internal marker from such a batch.
        if (!alone) return { ...decision, messages: decision.messages.filter((m) => !ours(m)) };
        setup = { turn: payload.turn, step: payload.step };
        return { ...decision, messages: [] };
      },
      { prepend: true }
    );
  }, 'dsh-bot: initialize an empty main conversation');
  try {
    check();
    setupMessages.set(agent, structuredClone(marker));
    agent.followup(marker);
    await agent.whenIdle();
    check();
    if (!started()) throw new OperationError('approval-denied');
    return true;
  } finally {
    setupMessages.delete(agent);
    await release();
  }
}
