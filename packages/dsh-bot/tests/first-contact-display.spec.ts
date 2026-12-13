import type { Agent } from '@deepseek-ai/dsh-agent';
import { createUserMessage, markAgentLoopRequest, type GenerateOptions, type UserMessage } from '@deepseek-ai/dsh-llm';
import { expect, it, vi } from 'vitest';
import { appendDisplay, displayOnlyRequest, pendingDisplayHead } from '../src/host/messaging/display-turn.js';

function blank() {
  const copy = createUserMessage({ source: { kind: 'dsh-bot-message' } as UserMessage['source'],
    content: [{ type: 'text', text: 'signed synthetic display' }] });
  const human = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'follow-up' }] });
  const events: unknown[] = [];
  const matches = (_a: Agent, message: UserMessage) => message.id === copy.id && message.content[0]?.type === 'text' &&
    message.content[0].text === 'signed synthetic display';
  const messaging = { isDisplayMessage: matches, displayRecord: (a: Agent, m: UserMessage) =>
    matches(a, m) ? { delivery: 'delivering', execution: {} } : undefined };
  const dispose = vi.fn();
  const agent = { id: 'recipient', status: 'idle', inbox: { nextStep: [], nextTurn: [] }, followup: vi.fn(),
    ctx: { get: () => messaging, on: () => dispose },
    session: { header: { isSeeded: false }, snapshotEvents: () => events, surface: { nodes: [] } } } as unknown as Agent;
  return { copy, human, agent, events, dispose };
}

it('binds first-contact initialization to the live projection and the exact display copy', async () => {
  const { agent, copy, human, dispose } = blank();
  const controller = new AbortController();
  expect(pendingDisplayHead(agent, [copy])).toBe(false);
  const pending = appendDisplay(agent, copy, controller.signal);
  expect(pendingDisplayHead(agent, [structuredClone(copy)])).toBe(true);
  expect(pendingDisplayHead(agent, [copy, human])).toBe(false);
  expect(pendingDisplayHead(agent, [{ ...copy, content: human.content }])).toBe(false);
  expect(pendingDisplayHead(agent, [{ ...copy, id: human.id }])).toBe(false);
  controller.abort();
  expect(pendingDisplayHead(agent, [copy])).toBe(false);
  await expect(pending).rejects.toThrow();
  expect(dispose).toHaveBeenCalledOnce();
});

it('finishes only the matching native display step locally and keeps mixed or later inputs live', () => {
  const { agent, events, copy, human } = blank();
  const options = markAgentLoopRequest({ sessionId: agent.id } as GenerateOptions);
  events.push({ type: 'step/start' }, { type: 'user/message', data: copy });
  expect(displayOnlyRequest(agent, options)).toBe(true);
  expect(displayOnlyRequest(agent, { ...options })).toBe(false);
  expect(displayOnlyRequest(agent, markAgentLoopRequest({ sessionId: 'other' } as GenerateOptions))).toBe(false);
  events.push({ type: 'user/message', data: human });
  expect(displayOnlyRequest(agent, options)).toBe(false);
  events.pop();
  events.push({ type: 'step/end' });
  expect(displayOnlyRequest(agent, options)).toBe(false);
});
