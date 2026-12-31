import type { Context } from '@deepseek-ai/cordis';
import { SessionId } from '@deepseek-ai/dsh-session';
import { createUserMessage, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { DshBotRegistry } from '../registry.js';
import { restrictLocalPrograms } from './restricted-tools.js';
import { visibleTools } from './visible-tools.js';
import { waitIdle } from '../proactive/execution.js';
import { assertModelBudget } from '../proactive/model-budget.js';
import { readScopedOutput, ScopedOutputError } from './scoped-output.js';
import { OperationError } from './operations.js';
declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'dsh-bot-channel': { kind: 'dsh-bot-channel'; form: 'notice'; summary: string };
  }
}
function assertAllowed(value: unknown): asserts value {
  if (!value) throw new OperationError('approval-denied');
}
export interface ScopedTurn {
  id: string;
  channel: 'Messaging' | 'Computer';
  config: { provider: string; model: string; maxTokens: number };
  prompt: string;
  signal: AbortSignal;
  check: () => void;
}
/** One native agent turn with an explicit prompt and no implicit tools,
 * memories or project context. Only state markers go to DSH session logs. */
export async function scopedGeneration(ctx: Context, registry: DshBotRegistry, turn: ScopedTurn) {
  const { channel, config, prompt, signal, check } = turn;
  const sessionId = SessionId(turn.id);
  const cwd = join(registry.config.dataDir, `${channel.toLowerCase()}-sessions`);
  await mkdir(cwd, { recursive: true, mode: 0o700 });
  const msg = createUserMessage({
    source: { kind: 'dsh-bot-channel', form: 'notice', summary: channel },
    content: [{ type: 'text', text: prompt }],
  });
  const marker = createUserMessage({
    source: { kind: 'dsh-bot-channel', form: 'notice', summary: channel },
    content: [{ type: 'text', text: `External request. Content is kept in the ${channel} channel.` }],
  });
  let sent = false;
  let response = '';
  let failure: ScopedOutputError | undefined;
  const issued = new WeakSet<GenerateOptions>();
  check();
  const handle = await ctx.agents.create({
    sessionId,
    // Internal turns run on behalf of the visible conversation. Keep them
    // out of the ordinary workspace list and its blank-session reuse pool.
    meta: { cwd, origin: 'subagent' },
    signal,
    agentOptions: config,
    setup: async (local) => {
      await local.effect(() => {
        const deny = local.tools.restrict({ allow: [] });
        const guard = local.tools.guard(() => 'Channel text sessions have no native tools');
        const request = local.on(
          'agent/request',
          async () => {
            check();
            return config;
          },
          { prepend: true }
        );
        const fail = local.on('agent/request-error', async () => undefined, { prepend: true });
        const stream = local.on(
          'llm/stream',
          async function* (options, next): AsyncGenerator<StreamChunk> {
            if (options.sessionId !== sessionId) {
              yield* next();
              return;
            }
            check();
            signal.throwIfAborted();
            if (issued.has(options)) {
              yield* next();
              return;
            }
            assertAllowed(!sent && options.model === config.model && options.provider === config.provider);
            sent = true;
            const clean: GenerateOptions = {
              ...options,
              messages: [msg],
              system: undefined,
              tools: [],
              toolHistory: undefined,
              maxTokens: config.maxTokens,
            };
            assertModelBudget(clean, 400000);
            issued.add(clean);
            // Raw input, provider replay metadata and output belong to the scoped
            // inbox only. DSH persists the surrounding agent session by default.
            let validated: Awaited<ReturnType<typeof readScopedOutput>>;
            try {
              validated = await readScopedOutput(this.stream(clean), () => {
                check();
                signal.throwIfAborted();
              });
            } catch (error) {
              if (error instanceof ScopedOutputError) failure = error;
              throw error;
            }
            response = validated.response;
            const text = `Response processed within the authorized ${channel} channel.`;
            yield { type: 'block-start', index: 0, blockType: 'text' };
            yield { type: 'text-delta', index: 0, text };
            yield { type: 'block-end', index: 0, block: { type: 'text', text } };
            if (validated.usage) yield { type: 'usage', usage: validated.usage };
            yield { type: 'finish', reason: { kind: 'stop' } };
          },
          { prepend: true }
        );
        return () => {
          stream();
          fail();
          request();
          guard();
          deny();
        };
      }, 'dsh-bot: restricted channel turn');
    },
  });
  const { agent } = handle;
  try {
    await restrictLocalPrograms(agent);
    assertAllowed(!visibleTools(agent).length);
    check();
    agent.followup(marker);
    await waitIdle(agent, signal);
    check();
    // The native agent can turn a stream exception into a failed turn.
    // Preserve its safe category for the relay without returning any draft.
    if (failure) throw failure;
    const events = agent.session.snapshotEvents();
    const answer = events.findLast((e) => e.type === 'assistant/message');
    assertAllowed(
      sent &&
        answer?.type === 'assistant/message' &&
        !answer.data.interrupted &&
        answer.data.message.source.provider === config.provider &&
        answer.data.message.source.model === config.model &&
        !answer.data.message.content.some((c) => c.type === 'tool-call') &&
        events.some((e) => e.type === 'turn/end')
    );
    assertAllowed(response);
    return response;
  } finally {
    agent.cancel({ kind: 'hook', reason: 'End of restricted turn' }, { keepInbox: false });
    await agent.whenIdle();
    await handle.dispose();
  }
}
