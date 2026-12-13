import type { Agent } from '@deepseek-ai/dsh-agent';
import { createAssistantMessage, createToolResultMessage, createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm';
import { Session, SessionId, SessionLogOffset, type SessionEvent } from '@deepseek-ai/dsh-session';
import { expect, it } from 'vitest';
import { bindings } from '../src/host/data-flow/agent-binding.js';
import { independentSurface } from '../src/host/memory/cleanup-scope.js';
import type { MemoryKernel } from '../src/host/memory/op-log.js';
import { beginWorkspaceStep } from '../src/host/memory/stopped-chat.js';

const owner = { botId: 'alpha', botCreatedAt: 1 };
const faults = [
  'missing receipt', 'wrong owner', 'wrong parent', 'old parent', 'old child', 'wrong child', 'wrong name',
  'one-shot', 'legacy label only', 'future catalog', 'same launch', 'wrong source id', 'wrong linked event', 'wrong tool call id',
  'missing error', 'wrong code', 'wrong class', 'extra content', 'changed text', 'wrong argument', 'outside workspace',
  'invalid JSON', 'empty prompt',
] as const;

function replay(fault?: typeof faults[number]) {
  const id = SessionId('parent');
  const session = Session.create(id, [], { id, version: 4, createdAt: 3, isSeeded: false, agentPreset: 'bot-alpha' }, SessionLogOffset(0));
  const parent = { id, session, ctx: {} } as unknown as Agent;
  bindings.set(parent, owner);
  const children = new Map<string, unknown>();
  const kernel = { domain: { table: (name: string) => name === 'workspace_children' ? children : new Map() } } as unknown as MemoryKernel;
  const catalog = [1, 2, 3].map(i => {
    const name = `writer-${i}`, childId = SessionId(`child-${i}`);
    if (fault !== 'missing receipt') children.set(childId, {
      owner: fault === 'wrong owner' ? { ...owner, botCreatedAt: 2 } : owner,
      parentId: fault === 'wrong parent' ? 'other' : id, parentCreatedAt: fault === 'old parent' ? 2 : 3,
      childCreatedAt: fault === 'old child' ? 4 : i + 10, callId: fault === 'same launch' ? `launch-${i}` : `previous-${i}`,
    });
    // The desktop uses v3 names. The pinned SDK only declares v0 labels.
    const data = fault === 'legacy label only'
      ? { version: 0, label: name, mode: 'continuable', childId, childCreatedAt: i + 10 }
      : { version: 3, name: fault === 'wrong name' ? 'other' : name, mode: fault === 'one-shot' ? 'one-shot' : 'continuable',
        childId: fault === 'wrong child' ? SessionId('other') : childId, childCreatedAt: i + 10 };
    return () => session.append('subagent/catalog', data as unknown as SessionEvent<'subagent/catalog'>['data']);
  });
  if (fault !== 'future catalog') for (const append of catalog) append();
  const step = { turn: 30, step: 1 };
  session.append('turn/start', { turn: step.turn });
  const start = session.append('step/start', step);
  const blocks = [1, 2, 3].map(i => ({
    type: 'tool-call' as const, name: 'subagent', id: ToolCallId(`launch-${i}`),
    arguments: fault === 'invalid JSON' ? '{' : JSON.stringify({
      name: fault === 'wrong argument' ? 'other' : `writer-${i}`, description: 'Write a test file',
      prompt: fault === 'empty prompt' ? '' : `Create docs/test${i}.md`, cwd: fault === 'outside workspace' ? '..' : undefined,
    }),
  }));
  session.append('assistant/message', { ...step, stream: [], message: createAssistantMessage({
    source: { provider: 'test', model: 'model' }, content: blocks,
  }) }, { surfaceOp: 'append' });
  const calls = blocks.map(b => session.append('tool/call', { ...step, callId: b.id, name: b.name, arguments: b.arguments }));
  for (const [index, call] of calls.entries()) {
    const callId = call.data.callId;
    const text = `Error: agent name "writer-${index + 1}" is already used by another subagent you created; choose another name`;
    const result = createToolResultMessage({ callId, isError: true, content: [
      { type: 'text', text: fault === 'changed text' ? `${text} extra` : text },
      ...(fault === 'extra content' ? [{ type: 'text' as const, text: 'unverified' }] : []),
    ] });
    const message = { ...result,
      source: { ...result.source, callId: fault === 'wrong source id' ? ToolCallId('other') : callId },
      toolCallId: fault === 'wrong tool call id' ? ToolCallId('other') : callId };
    const error = {
      name: fault === 'wrong class' ? 'Error' : 'SubagentError',
      code: fault === 'wrong code' ? 'OTHER' : 'DUPLICATE_AGENT_NAME',
    };
    session.append('tool/result', { ...step, message, ...(fault === 'missing error' ? {} : { error }) },
      { surfaceOp: 'append', sourceEventSeqs: [fault === 'wrong linked event' ? start.seq : call.seq] });
  }
  session.append('step/end', step);
  session.append('turn/end', { turn: step.turn, reason: { kind: 'blocked' } });
  if (fault === 'future catalog') for (const append of catalog) append();
  return { parent, kernel };
}

it('admits a new prompt in the original parent after three native name collisions without changing history', () => {
  const { parent, kernel } = replay();
  const before = parent.session.seq;
  const input = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Retry with fresh names' }] });
  expect(independentSurface(parent.ctx, parent, owner, [input], false, kernel)).toBe(true);
  const retry = beginWorkspaceStep(parent.ctx, parent, kernel, owner, [input], 31, 1);
  expect(retry?.inputs.get(input.id)).toBe(input);
  expect(parent.session.seq).toBe(before);
});

it.each(faults)('rejects a duplicate-name claim with %s', fault => {
  const { parent, kernel } = replay(fault);
  expect(independentSurface(parent.ctx, parent, owner, [], false, kernel)).toBe(false);
});
