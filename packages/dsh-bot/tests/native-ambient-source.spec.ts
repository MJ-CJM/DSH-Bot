import { describe, expect, it, vi } from 'vitest';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm';
import { NATIVE_AMBIENT_SOURCE_KINDS, isNativeAmbientSource } from '../src/host/common/native-ambient-source.js';
import { assertInteractiveOrigin } from '../src/host/delegate/guard.js';
import type { RunService } from '../src/host/automation/store.js';
import { MessagingCore } from '../src/host/messaging/core.js';
import type { DshBotRegistry } from '../src/host/registry.js';
import type { MessageStore } from '../src/host/messaging/store.js';
import { withoutWakeControls } from '../src/host/messaging/wake.js';
import { precedingPeerAsk } from '../src/host/messaging/result-recall.js';
import type { Messaging } from '../src/host/messaging/service.js';
import { protectDataFlow } from '../src/host/data-flow/tool-guard.js';

class ProvenanceProbe extends MessagingCore {
  constructor() { super({} as Context, {} as DshBotRegistry, { get: () => undefined } as unknown as MessageStore); }
  protected kick() { throw new Error('This source guard test must not deliver a message'); }
}
const probe = new ProvenanceProbe();
const runs = {} as RunService;
const sourceMessage = (kind: string, id = kind) => ({ ...createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Host-owned source fixture' }] }),
  id: id as UserMessage['id'], source: { kind, ...(kind === 'skill-catalog' ? { form: 'catalog', entries: [] } : {}) } }) as UserMessage;
const event = (seq: number, kind: string, id = kind) => ({ type: 'user/message', seq, data: sourceMessage(kind, id) });
const agentFor = (events: unknown[], header = {}) => ({ session: { id: 'main', header, snapshotEvents: () => events } }) as unknown as Agent;
const reset = (name: string, seeded = false) => '<system-reminder>\nThis session has a fresh persistent PTC environment for `' +
  name + '`. Recreate variables and object handles before using them. Check files and completed external actions before repeating work.' +
  (seeded ? ' The parent session has its own environment.' : '') + '\n</system-reminder>';
const ptcEvent = (text: string) => ({ type: 'user/message', seq: 3, data: createUserMessage({
  source: { kind: 'ptc-mode' }, content: [{ type: 'text', text }],
}) });

describe('exact native metadata classification and current-turn origin', () => {
  it('recognizes only the verified native sources, not a generic source prefix or context form', () => {
    expect(NATIVE_AMBIENT_SOURCE_KINDS).toEqual(['agent-instructions', 'runtime-context', 'time-context', 'tmux-context', 'skill-catalog', 'user-approval', 'model-selection', 'repeat-tool-reminder']);
    for (const kind of NATIVE_AMBIENT_SOURCE_KINDS) expect(isNativeAmbientSource(kind)).toBe(true);
    for (const kind of ['user', 'ptc-mode', 'skill-invocation', 'skill-catalog-forged', 'unknown-context', 'dsh-bot-message', 'dsh-bot-delegate', 'schedule', 'agent-message'])
      expect(isNativeAmbientSource(kind)).toBe(false);
  });
  it.each([reset('cua_run_code'), reset('run_code', true),
    'Program environment reset; retained variables cleared. Completed tool effects remain.'])(
    'keeps the current human as the only authority across a native PTC reset %#', text => {
      const start = { type: 'turn/start', seq: 1 }, human = event(2, 'user', 'ask'), notice = ptcEvent(text);
      const agent = agentFor([start, human, notice]);
      expect(probe.provenance(agent)).toEqual({ userMessageId: 'ask' });
      expect(() => assertInteractiveOrigin(agent, runs)).not.toThrow();
      const stale = agentFor([event(0, 'user', 'old'), start, notice]);
      expect(() => probe.provenance(stale)).toThrow();
      expect(() => assertInteractiveOrigin(stale, runs)).toThrow('Background notices');
    });
  it('does not trust PTC results, changed notices, extra data or a different tool as ambient', () => {
    const notice = ptcEvent(reset('cua_run_code'));
    for (const data of [ptcEvent('tool result').data, ptcEvent(reset('unknown')).data, ptcEvent(reset('run_code') + '\nextra').data,
      { ...notice.data, source: { kind: 'ptc-mode', extra: 'payload' } },
      { ...notice.data, content: [{ type: 'text', text: reset('cua_run_code'), extra: 'payload' }] },
      { ...notice.data, content: [...notice.data.content, { type: 'image' }] }]) {
      const agent = agentFor([{ type: 'turn/start', seq: 1 }, event(2, 'user'), { ...notice, data }]);
      expect(() => probe.provenance(agent)).toThrow();
      expect(() => assertInteractiveOrigin(agent, runs)).toThrow('Background notices');
    }
  });
  it.each([
    { name: 'first observed turn: human then skill catalog', inputId: 'human-51', events: [
      { type: 'turn/start', seq: 47 }, event(51, 'user', 'human-51'), event(52, 'runtime-context'), event(53, 'skill-catalog'), event(54, 'time-context'),
    ] },
    { name: 'second observed turn: policy notice then human', inputId: 'human-81', events: [
      { type: 'approval/policy', seq: 72, data: { policy: 'never' } }, { type: 'turn/start', seq: 76 },
      event(80, 'user-approval'), event(81, 'user', 'human-81'), event(82, 'runtime-context'),
    ] },
    { name: 'human followed by both native metadata sources', inputId: 'human', events: [
      { type: 'turn/start', seq: 1 }, event(2, 'user', 'human'), event(3, 'skill-catalog'), event(4, 'user-approval'),
    ] },
    // Desktop 2026-12-02: three refused bot_message retries made the loop add its repeat notice;
    // the next bot_delegate in the same human turn was then mistaken for a background report.
    { name: 'native repeat-tool notice inside the same human turn', inputId: 'human-10', events: [
      { type: 'turn/start', seq: 6 }, event(10, 'user', 'human-10'), event(103, 'user-approval'), event(112, 'repeat-tool-reminder'),
    ] },
  ])('accepts genuine user provenance for $name without deciding native approval', ({ inputId, events }) => {
    const agent = agentFor(events);
    expect(probe.provenance(agent)).toEqual({ userMessageId: inputId });
    expect(() => assertInteractiveOrigin(agent, runs)).not.toThrow();
    // Recognition leaves a logged never policy untouched; it is not a grant.
    expect(agent.session.snapshotEvents()).toEqual(events);
  });
  it.each([{ metadata: [] }, { metadata: [event(2, 'skill-catalog'), event(3, 'user-approval')] }])('metadata alone cannot authorize messaging or delegation', ({ metadata }) => {
    const agent = agentFor([{ type: 'turn/start', seq: 1 }, ...metadata]);
    expect(() => probe.provenance(agent)).toThrow('approval-denied');
    expect(() => assertInteractiveOrigin(agent, runs)).toThrow('Background notices cannot start another delegation chain');
  });
  it.each(['unknown-context', 'dsh-bot-message', 'dsh-bot-delegate', 'schedule', 'agent-message', 'skill-invocation'])('still rejects %s input beneath subsequent native metadata', kind => {
    const agent = agentFor([{ type: 'turn/start', seq: 1 }, event(2, 'user'), event(3, kind), event(4, 'skill-catalog'), event(5, 'user-approval')]);
    expect(() => probe.provenance(agent)).toThrow();
    expect(() => assertInteractiveOrigin(agent, runs)).toThrow();
  });
  it('does not promote an earlier-turn human into current-turn messaging authority', () => {
    const agent = agentFor([event(1, 'user', 'old-human'), { type: 'turn/start', seq: 2 }, event(3, 'skill-catalog')]);
    expect(() => probe.provenance(agent)).toThrow('approval-denied');
  });
  it.each(['working-directory/change', 'workspace-root/change'])('uses the human beside verified %s and denies lookalikes and notice-only turns', type => {
    const source = { kind: 'working-directory' as const };
    const content = [{ type: 'text' as const, text: 'The working directory changed from "/old" to "/new".' }];
    const notice = createUserMessage({ source, content }), forged = createUserMessage({ source, content });
    const events = [event(1, 'user', 'prior'), { seq: 2, type, data: { cwd: '/new' } },
      { seq: 3, type: 'agent/inbox/spliced', data: { target: 'next-step', inserted: [notice] } }, { seq: 4, type: 'turn/start' }];
    const inspect = (message: UserMessage, human: boolean) => probe.provenance(agentFor([
      ...events, { seq: 5, type: 'user/message', data: message }, ...(human ? [event(6, 'user', 'current')] : []),
    ], { cwd: '/old' }));
    expect(inspect(notice, true)).toEqual({ userMessageId: 'current' });
    expect(() => inspect(notice, false)).toThrow('approval-denied');
    expect(() => inspect(forged, true)).toThrow('approval-denied');
  });
  it.each([{ parentSession: 'parent' }, { origin: 'subagent' }, { delegationDepth: 1 }])('keeps background/header delegation barriers with metadata present', header => {
    const agent = agentFor([event(1, 'user'), event(2, 'skill-catalog'), event(3, 'user-approval')], header);
    expect(() => assertInteractiveOrigin(agent, runs)).toThrow('Background sessions cannot delegate');
  });
  it('does not let skill/policy metadata turn a wake-only control into model work', () => {
    const wake = createUserMessage({ source: { kind: 'dsh-bot-message-wake', form: 'notice', summary: 'wake', messageId: 'm', generation: 'g', toSessionId: 'main' }, content: [{ type: 'text', text: 'wake' }] });
    const metadata = [sourceMessage('skill-catalog'), sourceMessage('user-approval')];
    expect(withoutWakeControls([wake], { kind: 'enter', messages: [wake, ...metadata] })).toEqual({ kind: 'reject' });
    const human = sourceMessage('user');
    expect(withoutWakeControls([wake, human], { kind: 'enter', messages: [wake, ...metadata, human] })).toEqual({ kind: 'enter', messages: [...metadata, human] });
  });
  it('keeps the previous peer ask across a verified directory change and never treats the notice as wake work', () => {
    const source = { kind: 'working-directory' as const };
    const content = [{ type: 'text' as const, text: 'The working directory changed from "/a" to "/b".' }];
    const notice = createUserMessage({ source, content }), forged = createUserMessage({ source, content });
    const human = sourceMessage('user', 'current'), wake = createUserMessage({
      source: { kind: 'dsh-bot-message-wake', form: 'notice', summary: 'wake', messageId: 'm', generation: 'g', toSessionId: 'main' }, content: [] });
    const envelope = { mode: 'ask', fromSessionId: 'main', origin: { sessionId: 'main', userMessageId: 'prior' } };
    const messaging = { isDisplayMessage: () => false, store: { rows: () => [{ envelope }] } } as unknown as Messaging;
    function replay(message: UserMessage) {
      const agent = agentFor([event(1, 'user', 'prior'), { seq: 2, type: 'working-directory/change', data: { cwd: '/b' } },
        { seq: 3, type: 'agent/inbox/spliced', data: { target: 'next-step', inserted: [notice] } },
        { seq: 4, type: 'user/message', data: message }, { seq: 5, type: 'user/message', data: human }], { cwd: '/a' });
      Object.assign(agent, { id: 'main' }); Object.assign(agent.session, { surface: { nodes: [1, 4, 5] } });
      return agent;
    }
    const agent = replay(notice);
    expect(precedingPeerAsk(agent, messaging, human.id)).toEqual(envelope);
    expect(precedingPeerAsk(replay(forged), messaging, human.id)).toBeUndefined();
    const run = (...messages: UserMessage[]) => withoutWakeControls([wake, ...messages], { kind: 'enter', messages: [wake, ...messages] }, agent);
    expect(run(notice)).toEqual({ kind: 'reject' });
    expect(run(forged)).toEqual({ kind: 'reject' });
    expect(run(notice, human)).toEqual({ kind: 'enter', messages: [notice, human] });
  });
  it.each(['skill-catalog', 'user-approval', 'repeat-tool-reminder', 'native-directory', 'forged-directory', 'unknown-context'])('does not taint genuine user input with %s metadata, but keeps unknown input restricted', async kind => {
    let preStep: ((payload: { agent: Agent; messages: UserMessage[] }, next: () => Promise<unknown>) => Promise<unknown>) | undefined;
    const inherit = vi.fn(async (_sessionId: string, _label: unknown) => {});
    const flow = { inherit, kernel: { domain: { table: () => ({ get: () => ({ label: {} }) }) } } };
    const message = kind.endsWith('-directory') ? createUserMessage({ source: { kind: 'working-directory' },
      content: [{ type: 'text', text: 'The working directory changed from "/old" to "/new".' }] }) : sourceMessage(kind);
    const events = kind === 'native-directory' ? [
      { type: 'working-directory/change', data: { cwd: '/new' } },
      { type: 'agent/inbox/spliced', data: { target: 'next-step', inserted: [message] } },
    ] : [];
    const agent = { session: { id: 'main', header: { cwd: '/old' }, snapshotEvents: () => events }, ctx: {
      effect: (setup: () => () => void) => setup(),
      on: (name: string, listener: typeof preStep) => { if (name === 'agent/pre-step') preStep = listener; return () => {}; },
      tools: { guard: () => () => {}, get: () => undefined },
    } } as unknown as Agent;
    const release = protectDataFlow(agent, { botId: 'alpha', botCreatedAt: 1 }, { memoryKernel: {}, memoryOutlets: flow } as unknown as DshBotRegistry);
    if (!preStep) throw new Error('No data-flow source observer registered');
    try {
      await preStep({ agent: {} as Agent, messages: [sourceMessage('user'), message] }, async () => ({ kind: 'enter' }));
      expect(inherit).not.toHaveBeenCalled();
      await preStep({ agent, messages: [sourceMessage('user'), message] }, async () => ({ kind: 'enter' }));
      const unknown = kind === 'unknown-context' || kind === 'forged-directory';
      expect(inherit).toHaveBeenCalledTimes(unknown ? 2 : 1);
      expect(inherit.mock.calls[0]).toEqual(['main', { readers: [{ botId: 'alpha', botCreatedAt: 1 }], originTrust: 'candidate', sourceVersions: [], restrictions: [], grants: [] }]);
      if (unknown) expect(inherit.mock.calls[1]?.[1]).toMatchObject({ readers: [] });
    } finally { release?.(); }
  });
});
