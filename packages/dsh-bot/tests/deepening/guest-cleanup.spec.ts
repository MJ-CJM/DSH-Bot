import type { Agent } from '@deepseek-ai/dsh-agent';
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm';
import { expect, it, vi } from 'vitest';
import { need, Serial } from '../../src/host/common/operations.js';
import { groupInput, groupResult, guestQuestionInput } from '../../src/host/groups/data-flow.js';
import { guestContext, guestDeliveryKey } from '../../src/host/groups/guest-question.js';
import type { GroupState } from '../../src/host/groups/state.js';
import { GROUP_ROOT_PRESET, type GroupDelivery, type GroupRecord, type GroupTurn } from '../../src/shared/groups.js';
import { alpha, beta, flowFixture } from './managed-flow-fixture.js';

const teal = { botId: 'teal', botCreatedAt: 4 };
async function withQuestion(run: (q: Awaited<ReturnType<typeof question>>) => Promise<void>, guest = teal) {
  const x = await flowFixture();
  try {
    await x.f.beta.save({ content: 'FORGOTTEN_PRIVATE' });
    await x.f.store.removeByBot('beta');
    expect(x.f.kernel.blocked).toBe(true);
    await run(await question(x, guest));
  } finally { await x.close(); }
}

async function question(x: Awaited<ReturnType<typeof flowFixture>>, guest: typeof teal) {
  const readers = [alpha, { botId: 'gamma', botCreatedAt: 3 }];
  for (const bot of [...readers, guest]) x.current.set(bot.botId, bot.botCreatedAt);
  const key = { groupId: 'ordinary', groupCreatedAt: 1 };
  const group = { id: key.groupId, createdAt: key.groupCreatedAt, rootSessionId: 'group-root-fixture',
    membershipRevision: 1, state: 'ready' } as GroupRecord;
  const events: { type: 'user/message'; seq: number; data: UserMessage }[] = [];
  const root = { session: { id: group.rootSessionId, header: { agentPreset: GROUP_ROOT_PRESET, isSeeded: false },
    snapshotEvents: () => events, eventAt: (seq: number) => events.find(e => e.seq === seq) } } as unknown as Agent;
  const memberId = guestDeliveryKey(guest);
  const input = createUserMessage({ source: { kind: 'user' as const, group: key, turnId: 'turn' },
    content: [{ type: 'text', text: `你问下 ${guest.botId} 23加14等于多少？只答数字。` }] });
  const turn: GroupTurn = { id: 'turn', group: key, membershipRevision: 1, state: 'running', inputSeq: 1, inputMessageId: input.id,
    createdAt: 1, updatedAt: 1, revision: 1, schemaVersion: 1, operationId: 'op', requestDigest: 'request',
    contextThroughSeq: 1, mode: 'natural', guestQuestion: { bot: guest, name: guest.botId }, orderedMemberIds: [memberId] };
  const delivery = { id: 'turn:0', turnId: turn.id, ordinal: 0, memberId, state: 'starting', bot: guest,
    botRevision: 1, presetId: `bot-${guest.botId}` } as GroupDelivery;
  const deliveries = new Map([[delivery.id, delivery]]);
  const state = { registry: Object.assign(x.registry(), { config: { groupContextMaxBytes: 4096 },
    botSnapshot: () => ({ updatedAt: 1 }), onboardingSnapshot: () => ({ updatedAt: 1 }) }),
    bot: (key: typeof alpha) => ({ name: key.botId }), record: () => group, queue: new Serial(),
    members: () => readers.map((bot, i) => ({ id: String(i), bot, enabled: true })),
    roots: new Map([[group.id, { agent: root }]]), workers: new Map(), cancelledTurns: new Set(),
    table: (name: string) => name === 'groups' ? new Map([[group.id, group]]) : name === 'turns' ? new Map([[turn.id, turn]]) : deliveries,
    putDelivery: async (row: GroupDelivery) => { deliveries.set(row.id, row); } } as unknown as GroupState;
  const id = need(await groupInput(state, group, root, JSON.stringify(input), turn.id));
  turn.inputFlowId = id;
  turn.inputFlowSessionId = need(x.flow.get(id).envelope).binding.invocation.split('/')[0];
  await x.flow.persist(id, () => Promise.resolve());
  await x.flow.dispatch(id, () => events.push({ type: 'user/message', seq: 1, data: input }));
  const signal = new AbortController().signal;
  const prompt = guestContext(state, group, root, turn, delivery).text;
  const admit = async (text = prompt) => need(await guestQuestionInput(state, group, root, turn, delivery, text, signal));
  const send = vi.fn(() => 'appended');
  const launch = async () => {
    const result = await admit();
    await x.flow.dispatch(result.id, () => true);
    state.workers.set(result.childId, { turnId: turn.id, deliveryId: delivery.id, childId: result.childId,
      rootId: group.rootSessionId, presetId: delivery.presetId, audience: readers, guestQuestion: true, isActive: () => true });
    await state.putDelivery({ ...need(deliveries.get(delivery.id)), state: 'running', acceptedAt: 1 });
    const source = { kind: 'dsh-bot-group', group: key, turnId: turn.id, memberId, guestReply: true,
      stopReason: 'completed', replyTo: input.id, causeId: turn.id, speaker: { bot: guest } };
    const answer = (override = {}, recipient?: typeof alpha) => groupResult(state, group, guest, result.childId, root,
      JSON.stringify({ source: { ...source, ...override }, content: [{ type: 'text', text: '37' }] }),
      delivery.id + ':result', send, signal, false, false, recipient);
    return { answer, ...result };
  };
  return { x, state, turn, prompt, admit, launch, send, events };
}

it('allows a clean addressed guest to answer only the original question and audience during unrelated cleanup', () =>
  withQuestion(async ({ x, prompt, admit, launch, send }) => {
    await expect(admit(prompt + ' OTHER_HISTORY')).rejects.toThrow();
    const { answer, childId, id } = await launch();
    expect(x.flow.label(childId).groupCopies ?? []).toEqual([]);
    expect(x.flow.label(childId).sourceVersions).toEqual([]);
    await expect(x.flow.admit(need(x.flow.get(id).envelope))).rejects.toThrow();
    await expect(answer({ replyTo: 'different' })).rejects.toThrow();
    await expect(answer({}, alpha)).rejects.toThrow();
    await expect(answer()).resolves.toBe('appended');
    expect(send).toHaveBeenCalledTimes(1);
    expect(x.f.kernel.snapshot.grantUses.size).toBe(0);
  }));

it('refuses dispatch if the guest question has been cancelled since admission', () =>
  withQuestion(async ({ x, admit, state, turn, send }) => {
    const { id } = await admit();
    state.cancelledTurns.add(turn.id);
    await expect(x.flow.dispatch(id, send)).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  }));

it('rejects substituted native question bytes before returning a guest result', () =>
  withQuestion(async ({ launch, events, send }) => {
    const { answer } = await launch();
    const event = need(events[0]);
    event.data = { ...event.data, content: [{ type: 'text', text: '你问下 teal other question' }] };
    await expect(answer()).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  }));

it('refuses to address the guest whose own data is pending cleanup', () =>
  withQuestion(async ({ admit }) => { await expect(admit()).rejects.toThrow(); }, beta));
