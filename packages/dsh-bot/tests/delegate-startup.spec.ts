import type { Agent } from '@deepseek-ai/dsh-agent';
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import type { SubagentActivationSpec } from '@deepseek-ai/dsh-subagent';
import { describe, expect, it, vi } from 'vitest';
import { bindings } from '../src/host/data-flow/agent-binding.js';
import { startDelegate } from '../src/host/data-flow/delegation.js';
import { isAdmittedDelegateInput, protectDelegateContinuation } from '../src/host/delegate/continuation.js';

const alpha = { botId: 'alpha', botCreatedAt: 1 }, beta = { botId: 'beta', botCreatedAt: 2 };

describe('caller-delivered native delegate', () => {
  it.each([true, false])('binds only the exact 0.3 relay during approved dispatch (inserted during startup=%s)', async inserted => {
    const live = new Map<string, Agent>();
    const task = { type: 'text' as const, text: 'analyze' };
    const prompt = [task];
    const relay = createUserMessage({
      source: { kind: 'agent-message', form: 'relay', senderSessionId: SessionId('parent') },
      content: [{ type: 'text', text: 'Agent lead sent a message: ' }, ...structuredClone(prompt)],
    });
    let receive!: (payload: { agent: Agent; message: UserMessage }) => void;
    let child!: Agent;
    const flow = {
      draft: vi.fn(() => ({ label: { readers: [alpha, beta] } })),
      request: async () => { task.text = 'unapproved edit'; },
      admit: async () => 'input', inherit: vi.fn(),
      dispatch: async (_id: string, send: (env: unknown, signal: AbortSignal) => unknown) => send({}, new AbortController().signal),
    };
    const native = {
      namesOf: () => ({ self: 'lead' }),
      startActivation: async (spec: SubagentActivationSpec & SubagentActivationSpec['request']) => {
        const id = spec.childId;
        expect(spec.delivery).toBe('caller');
        expect(flow.inherit).toHaveBeenCalledWith(id, { readers: [alpha, beta] });
        expect(spec.prompt).toEqual([{ type: 'text', text: 'analyze' }]);
        expect(spec.request.prompt).toEqual(spec.prompt);
        child = {
          id, session: { id, header: { parentSession: 'parent', agentPreset: 'bot-beta', origin: 'subagent', isSeeded: false } },
          ctx: { get: () => live, effect: (install: () => () => void) => install(),
            on: (event: string, callback: typeof receive) => { if (event === 'agent/inbox/inserted') receive = callback; return () => {}; } },
        } as unknown as Agent;
        live.set(child.id, child);
        bindings.set(child, beta);
        protectDelegateContinuation(child, beta, 'startup');
        const bad: UserMessage[] = [
          { ...relay, source: { kind: 'agent-message', form: 'relay', senderSessionId: SessionId('stranger') } },
          { ...relay, content: [{ type: 'text', text: 'Agent parent sent a message: ' }, ...spec.prompt] },
          { ...relay, content: [...relay.content, ...prompt] },
          { ...relay, content: [...relay.content.slice(0, 1), ...prompt] },
        ];
        for (const message of bad) {
          receive({ agent: child, message });
          expect(isAdmittedDelegateInput(child, message)).toBe(false);
        }
        if (inserted) receive({ agent: child, message: relay });
        return { childId: id, result: new Promise(() => {}), dispose: async () => {} };
      },
    };
    const owner = { id: 'parent', session: { id: 'parent' },
      ctx: { get: (key: string) => key === 'subagents' ? native : live } } as unknown as Agent;
    live.set(owner.id, owner);
    bindings.set(owner, alpha);
    const activation = await startDelegate({ memoryKernel: {}, memoryOutlets: flow } as never, owner, alpha, beta, 'call', {
      request: { prompt, agentPreset: 'bot-beta' },
    } as SubagentActivationSpec);
    try {
      receive({ agent: child, message: relay });
      expect(isAdmittedDelegateInput(child, relay)).toBe(inserted);
      expect(isAdmittedDelegateInput(child, createUserMessage({ source: relay.source, content: [...relay.content] }))).toBe(false);
      expect(isAdmittedDelegateInput(child, { ...relay, content: prompt })).toBe(false);
      bindings.set(child, { ...beta, botCreatedAt: 3 });
      expect(isAdmittedDelegateInput(child, relay)).toBe(false);
      bindings.set(child, beta);
      live.delete(owner.id);
      expect(isAdmittedDelegateInput(child, relay)).toBe(false);
      live.set(owner.id, owner);
    } finally { await activation.dispose(); }
    expect(isAdmittedDelegateInput(child, relay)).toBe(false);
  });
});
