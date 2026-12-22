import { expect, it } from 'vitest';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { need, Serial } from '../../src/host/common/operations.js';
import { permitGroupEnvelope, readRecoveredRelayResult } from '../../src/host/groups/cleanup-admission.js';
import { BotMemoryService } from '../../src/host/memory/service.js';
import { groupChild, groupInput, guestQuestionInput } from '../../src/host/groups/data-flow.js';
import { guestContext, guestDeliveryKey } from '../../src/host/groups/guest-question.js';
import { deliveredQuestionText, readRelayDetails } from '../../src/host/groups/relay-details.js';
import { relayWorkId } from '../../src/host/groups/relay-receipts.js';
import { groupRelayMarker, scopedMessageId } from '../../src/host/messaging/scoped-projection.js';
import type { GroupState } from '../../src/host/groups/state.js';
import { GROUP_ROOT_PRESET, type GroupTurn, type GroupDelivery, type GroupRecord } from '../../src/shared/groups.js';
import type { BotKey } from '../../src/shared/identity.js';
import { alpha as guest, beta as sender, flowFixture } from './managed-flow-fixture.js';

it('discloses only the delivered JSON question and refuses other prompt formats', () => {
  expect(deliveredQuestionText('Worker guidance\n{"question":"Line 1\\nLine 2"}')).toEqual('Line 1\nLine 2');
  expect(() => deliveredQuestionText('other instructions')).toThrow();
  expect(() => deliveredQuestionText('{"question":"q","private":"x"}')).toThrow();
});

it.each([false, true])('reopens only the delivered relay parts for their approved audiences (unrelated stop: %s)', async stopped => {
  const x = await flowFixture();
  try {
    if (stopped) {
      await x.f.bots.create({ id: 'other', name: 'Other' }, 4);
      await new BotMemoryService(x.f.store, 'other').save({ content: 'UNRELATED' });
      await x.f.store.removeByBot('other');
    }
    const third = { botId: 'third', botCreatedAt: 3 }; x.current.set('third', 3);
    const key = { groupId: 'g', groupCreatedAt: 1 };
    const group = { id: 'g', createdAt: 1, state: 'ready', rootSessionId: 'root', membershipRevision: 1 } as GroupRecord;
    const via = { bot: sender, name: 'Guide', memberId: 'member-A', botRevision: 1, presetId: 'a' };
    const input = createUserMessage({ source: { kind: 'user' as const, group: key, turnId: 'turn' },
      content: [{ type: 'text', text: '@Guide 你问下 scout 今天的项目进度如何?' }] });
    const turn: GroupTurn = { id: 'turn', group: key, inputMessageId: input.id, operationId: 'operation', membershipRevision: 1,
      requestDigest: 'request', createdAt: 1, updatedAt: 1, revision: 1, schemaVersion: 1, contextThroughSeq: 1, mode: 'natural',
      state: 'running', inputSeq: 1, orderedMemberIds: [guestDeliveryKey(guest), via.memberId],
      guestQuestion: { bot: guest, name: 'Scout', via } };
    const target = { kind: 'group' as const, ...key, members: [sender, third] };
    const first = { turnId: turn.id, id: 'turn:0', ordinal: 0, memberId: guestDeliveryKey(guest), bot: guest, botRevision: 1,
      state: 'starting' } as GroupDelivery;
    const member = { id: 'turn:1', ordinal: 1, botRevision: via.botRevision, turnId: turn.id, memberId: via.memberId,
      bot: sender, state: 'starting' } as GroupDelivery;
    const events: { type: 'user/message'; seq: number; data: typeof input }[] = [];
    const root = { session: { id: group.rootSessionId, header: { agentPreset: GROUP_ROOT_PRESET, isSeeded: false },
      snapshotEvents: () => events, eventAt: (seq: number) => events.find(e => e.seq === seq) } } as unknown as Agent;
    const workId = relayWorkId(turn), receipts = new Map();
    const receipt = (phase: 'request' | 'reply', incoming: boolean) => {
      const id = scopedMessageId(workId, turn.operationId, phase);
      const from = phase === 'request' ? sender : guest, to = phase === 'request' ? guest : sender;
      const native = { sessionId: to.botId, messageId: `${phase}-in` }, outgoing = { sessionId: from.botId, messageId: `${phase}-out` };
      receipts.set(id, { delivery: 'delivered', execution: { workId, operationId: turn.operationId, phase },
        envelope: { id, content: groupRelayMarker(phase), from, to, origin: { bot: sender, sessionId: 'root', userMessageId: input.id }, fromSessionId: from.botId, toSessionId: to.botId },
        nativeRef: native, outgoingRef: outgoing });
      const ref = incoming ? native : outgoing;
      return { kind: 'receipt' as const, messageId: id, nativeId: ref.messageId, sessionId: ref.sessionId };
    };
    const tables = { deliveries: new Map([[first.id, first], [member.id, member]]), groups: new Map([['g', group]]), turns: new Map([[turn.id, turn]]) };
    const state = { ctx: { get: () => ({ store: receipts }) }, bot: async (b: BotKey) => b, check() {},
      roots: new Map([[group.id, { agent: root }]]), workers: new Map(), queue: new Serial(),
      putDelivery: async (row: GroupDelivery) => Object.assign(need(tables.deliveries.get(row.id)), row),
      registry: { ...x.registry(), config: { groupContextMaxBytes: 4096 }, botSnapshot: () => ({ updatedAt: 1 }), onboardingSnapshot: () => ({ updatedAt: 1 }), mainSessions: { boundSessionId: (id: string) => id } },
      members: () => target.members.map(bot => ({ bot, enabled: true, id: bot === sender ? via.memberId : 'third' })), record: () => group,
      turns: () => [turn], table: (key: keyof typeof tables) => tables[key], cancelledTurns: new Set() } as unknown as GroupState;
    const signal = new AbortController().signal;
    turn.inputFlowId = need(await groupInput(state, group, root, JSON.stringify(input), turn.id));
    turn.inputFlowSessionId = need(x.flow.get(turn.inputFlowId).envelope).binding.invocation.split('/')[0];
    await x.flow.dispatch(turn.inputFlowId, () => events.push({ type: 'user/message', seq: 1, data: input }));
    const prompt = guestContext(state, group, root, turn, first).text;
    const question = need(await guestQuestionInput(state, group, root, turn, first, prompt, signal));
    await x.flow.dispatch(question.id, () => true);
    first.acceptedAt = 1;
    await x.flow.inherit(question.childId, stopped ? { ...x.flow.label(question.childId), readers: [guest] } : x.flow.label('private'));

    // A private workspace answer requires two distinct grants, one to the
    // requesting member and one for that member's own report to the group.
    async function publish(d: GroupDelivery, text: string) {
      const source = { kind: 'dsh-bot-group', group: key, turnId: turn.id, replyTo: input.id, causeId: turn.id,
        memberId: d.memberId, stopReason: 'completed', speaker: { bot: d.bot }, ...(d === first ? { guestReply: true } : { relayReply: true }) };
      const draft = x.flow.draft('group-result', d.bot, need(d.childSessionId), `${d.id}:result`,
        d === first ? { kind: 'bot', bot: sender } : target, JSON.stringify({ id: `${d.id}-output`, source, content: [{ type: 'text', text }] }));
      d.state = 'running';
      state.workers.set(need(d.childSessionId), { turnId: turn.id, deliveryId: d.id, childId: need(d.childSessionId),
        rootId: group.rootSessionId, presetId: d.bot.botId, guestQuestion: true, audience: target.members });
      const held = await x.flow.holdForReview(draft, signal, permitGroupEnvelope(state, group, root, draft));
      d.state = 'failed'; d.reasonCode = 'export-approval-required'; d.exportFlowId = held;
      state.workers.delete(need(d.childSessionId));
      const permit = permitGroupEnvelope(state, group, root, draft, { id: held, deliveryId: d.id });
      const id = await x.flow.approveReview(held, x.flow.review(held, signal, permit).digest, signal, permit);
      await x.flow.dispatch(id, () => true);
      d.state = 'completed'; d.reasonCode = undefined; d.exportFlowId = undefined;
      return id;
    }
    const groupScope = { kind: 'group' as const, group: key, turnId: turn.id };
    const expectText = (text: string) => ({ state: 'readable', text });
    expect(await readRelayDetails(state, groupScope)).toMatchObject({ question: expectText('今天的项目进度如何?'),
      answer: { state: 'pending' }, report: { state: 'pending' } });
    const id = await publish(first, 'PRIVATE HANDOFF');
    first.answeredAt = 2; first.relayAnswerFlowId = id;
    const child = need(await groupChild(state, group, root, sender, 'GROUP PROMPT', member.id, signal, [input.id]));
    await x.flow.dispatch(child.id, () => true);
    member.acceptedAt = 3;
    await x.flow.inherit(child.childId, need(x.flow.get(id).envelope).label);
    await publish(member, 'PUBLISHED REPORT');
    member.outputMessageId = `${member.id}-output`; member.outputSeq = 4;
    state.roots.clear();
    await x.reopen();
    Object.assign(state.registry, x.registry());
    expect(x.f.kernel.blocked).toBe(stopped);
    const initialSeq = x.f.kernel.seq, initialGrants = x.f.kernel.snapshot.grantUses.size;
    expect(initialGrants).toBe(2);
    expect(await readRelayDetails(state, groupScope)).toEqual({ sender: 'Guide', guest: 'Scout', question: expectText('今天的项目进度如何?'),
      answer: { state: 'restricted' }, report: expectText('PUBLISHED REPORT') });
    for (const incoming of [false, true]) {
      expect(await readRelayDetails(state, receipt('request', incoming))).toEqual({ sender: 'Guide', guest: 'Scout', question: expectText('今天的项目进度如何?') });
      expect(await readRelayDetails(state, receipt('reply', incoming))).toEqual({ sender: 'Guide', guest: 'Scout', answer: expectText('PRIVATE HANDOFF') });
    }
    // Upgrading the plugin stops a running worker. The earlier question and
    // handoff were already delivered, but no report was posted.
    const saved = { ...member };
    turn.state = 'cancelled';
    Object.assign(member, { state: 'cancelled', reasonCode: 'host-unloaded', outputMessageId: undefined, outputSeq: undefined });
    expect(await readRelayDetails(state, groupScope)).toMatchObject({ question: expectText('今天的项目进度如何?'),
      answer: { state: 'restricted' }, report: { state: 'pending' } });
    expect(await readRelayDetails(state, receipt('reply', true))).toMatchObject({ answer: expectText('PRIVATE HANDOFF') });
    member.reasonCode = 'user-task-stop';
    await expect(readRelayDetails(state, groupScope)).rejects.toThrow();
    turn.state = 'idle';
    tables.deliveries.set(member.id, saved);
    if (stopped) {
      const interrupted = { ...first, state: 'unknown' as const, relayAnswerFlowId: undefined, answeredAt: undefined };
      expect(readRecoveredRelayResult(state, group, turn, interrupted, id)).toEqual(x.flow.get(id).envelope);
      expect(() => readRecoveredRelayResult(state, group, turn, interrupted, question.id)).toThrow();
      await expect(x.flow.admit(need(x.flow.get(id).envelope))).rejects.toThrow();
    }
    expect(x.f.kernel.seq).toBe(initialSeq);
    expect(x.f.kernel.snapshot.grantUses.size).toBe(initialGrants);
    const r = receipt('reply', false);
    await expect(readRelayDetails(state, { ...r, nativeId: 'forged' })).rejects.toThrow();
    await expect(readRelayDetails(state, { ...r, sessionId: third.botId })).rejects.toThrow();
    group.membershipRevision++;
    await expect(readRelayDetails(state, groupScope)).rejects.toThrow();
    await expect(readRelayDetails(state, r)).rejects.toThrow();
    group.membershipRevision--;
    first.inputFlowSessionId = 'wrong';
    expect(await readRelayDetails(state, groupScope)).toMatchObject({ question: { state: 'unavailable' },
      answer: { state: 'restricted' }, report: expectText('PUBLISHED REPORT') });
    const row = x.flow.get(id);
    await x.f.kernel.domain.table('flows').put(id, { ...row, grantUse: crypto.randomUUID() });
    expect(await readRelayDetails(state, r)).toMatchObject({ answer: { state: 'unavailable' } });
    if (stopped) {
      const job = need([...x.f.kernel.domain.table('forget_jobs').entries()][0]?.[1]);
      const barrier = need(x.f.kernel.domain.table('barriers').get(job.id));
      await x.f.kernel.domain.table('barriers').put(job.id, { ...barrier, affectedSessionIds: [question.childId] });
      await expect(readRelayDetails(state, groupScope)).rejects.toThrow();
      return;
    }
    await x.f.kernel.commit({ opId: crypto.randomUUID(), kind: 'forget', subjectIds: [x.privateId], expectedRevision: x.f.kernel.seq, forgetEpoch: x.f.kernel.epoch + 1 });
    await expect(readRelayDetails(state, r)).rejects.toThrow();
  } finally { await x.close(); }
});
