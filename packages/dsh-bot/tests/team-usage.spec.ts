import type { Context } from '@deepseek-ai/cordis';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { Session, SessionId } from '@deepseek-ai/dsh-session';
import { expect, it, vi } from 'vitest';
import en from '../locale/en.json' with { type: 'json' };
import { digest } from '../src/host/common/operations.js';
import { teamUsage } from '../src/host/messaging/team-usage.js';
import type { DshBotRegistry } from '../src/host/registry.js';

it('reads settled team usage from the cold native surface and withholds it once the original question is replaced', async () => {
  const id = SessionId('s-chief');
  const session = Session.create(id, [], { version: 4, id, isSeeded: false, createdAt: 1, agentPreset: 'bot-chief' });
  const message = (text: string) => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] });
  const question = session.append('user/message', message('question'), { surfaceOp: 'append' });
  const chief = { botId: 'chief', botCreatedAt: 1 };
  const sidekick = { botId: 'sidekick', botCreatedAt: 2 };
  const rows = (['ask', 'reply'] as const).map(mode => {
    const ask = mode === 'ask';
    const from = ask ? chief : sidekick, to = ask ? sidekick : chief;
    const fromSessionId = `s-${from.botId}`, toSessionId = `s-${to.botId}`;
    const input = message(mode);
    session.append('user/message', input, { surfaceOp: 'append' });
    return {
      envelope: { id: mode, mode, from, to, fromSessionId, toSessionId, threadId: 'thread', correlationId: 'correlation',
        origin: { bot: chief, sessionId: id, userMessageId: question.data.id }, content: mode, contentDigest: digest(mode),
        ...(!ask && { replyTo: 'ask', parentMessageId: 'ask' }) },
      execution: { phase: ask ? 'request' : 'reply', workId: 'peer:work', operationId: 'op' },
      delivery: 'delivered', processing: 'completed', response: 'replied', nativeInput: input, outgoingInput: input,
      nativeRef: { sessionId: toSessionId, messageId: input.id }, outgoingRef: { sessionId: fromSessionId, messageId: input.id },
    };
  });
  const close = vi.fn(async () => {});
  const services = new Map<string, unknown>([
    ['dshBotMessaging', { store: { rows: () => rows, peerRows: () => rows } }],
    ['sessionPersistence', { open: async () => ({ header: session.header, read: async () => ({ events: session.snapshotEvents() }), close }) }],
  ]);
  const registry = {
    config: { messagingEnabled: true, presetIdPrefix: 'bot-' }, botSnapshot: (role: string) => ({ builtinRole: role }),
    mainSessions: { boundSessionId: (bot: string) => `s-${bot}` }, supergroup: { peerReplyStatus: () => 'completed' },
  } as unknown as DshBotRegistry;
  const report = () => teamUsage(services as unknown as Context, registry, 'en', 'ask', id);
  expect(await report()).toContain(`${en.ui['teamUsage.taskId']} ask`);
  session.append('user/message', message('replacement'), {
    surfaceOp: { op: 'replace', startSeq: question.seq, endSeq: question.seq }, sourceEventSeqs: [question.seq],
  });
  expect(await report()).toBe(en.ui['teamUsage.unavailable']);
  expect(close).toHaveBeenCalledTimes(3);
});
