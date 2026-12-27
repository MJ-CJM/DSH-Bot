import { expect, it, vi } from 'vitest';
import { digest } from '../src/host/common/operations.js';
import { GroupMessages } from '../src/host/groups/messages.js';
import { groupsDomain } from '../src/host/groups/model.js';
import { operationReceipt } from '../src/host/groups/operation-receipt.js';
import { GroupRoots } from '../src/host/groups/roots.js';
import { GroupState } from '../src/host/groups/state.js';
import type { GroupTurnRunner } from '../src/host/groups/turn-runner.js';
import { GroupTurns } from '../src/host/groups/turns.js';
import { checkGroupOperation } from '../src/client/group-operation.js';
import { GROUP_ROOT_PRESET, groupKey, groupRecordSchema, groupSendSchema, type GroupSend, type GroupTurn } from '../src/shared/groups.js';
import type { GroupMethods } from '../src/shared/groups-contract.js';
import { withIntegrations } from './integration-support.js';

const group = groupRecordSchema.parse({
  id: 'group', operationId: 'op', createDigest: 'digest', createdAt: 1, updatedAt: 1, schemaVersion: 1,
  name: 'Research', rootSessionId: 'root', rootPresetId: GROUP_ROOT_PRESET, cwd: '/group',
  mode: 'natural', membershipRevision: 1, revision: 1, archived: false, state: 'ready',
});
const key = groupKey(group);
const ask = { operationId: 'send:first', text: 'original text', expectedMembershipRevision: 1 };
const turnId = `turn:${digest([key, ask.operationId])}`;
const target = { turnId, deliveryId: 'delivery:first' };
const supplement = { ...ask, text: 'more', operationId: 'send:second', followup: target };
// Simulate the records written by the pre-pagination Host, without calling the new helper.
const oldDigest = (input: GroupSend) => digest({ ...groupSendSchema.parse(input), fileReceiptIds: undefined });
const first: GroupTurn = {
  id: turnId, group: key, operationId: ask.operationId, requestDigest: oldDigest(ask),
  inputMessageId: 'input', inputSeq: 1, createdAt: 1, updatedAt: 1, revision: 1, schemaVersion: 1,
  membershipRevision: 1, orderedMemberIds: [], mode: 'natural', contextThroughSeq: -1, state: 'completed',
  followups: [{ operationId: supplement.operationId, requestDigest: oldDigest(supplement),
    deliveryId: target.deliveryId, messageId: 'followup', state: 'accepted', childMessageId: 'private' }],
};

it('recovers both receipts beyond two pages after reopening the store, without writing or dispatching', () =>
  withIntegrations(async f => {
    const open = async () => new GroupState(f.ctx, f.registry, await f.ctx.storageDomain.open(groupsDomain), vi.fn());
    let state = await open();
    try {
      await state.table('groups').put(group.id, group);
      await state.putTurn(first);
      for (let i = 2; i <= 205; i++) await state.putTurn({ ...first, id: `later:${i}`, operationId: `later:${i}`,
        inputMessageId: `input:${i}`, inputSeq: i, followups: undefined, createdAt: i });
      state.closeIndex();
      await state.domain.close();
      state = await open();
      const roots = new GroupRoots(state);
      const turns = new GroupTurns(state, roots, new GroupMessages(state, roots), {} as GroupTurnRunner);
      for (const input of [ask, supplement]) {
        const result = await operationReceipt(state, key, input, true);
        expect(result).toEqual({ status: 'accepted', group: key, operationId: input.operationId, turnId,
          ...(input === supplement && { deliveryId: target.deliveryId }) });
        await expect(turns.sendOwner(key, input)).resolves.toMatchObject({ id: turnId });
        const altered = { ...input, text: 'different content' };
        expect(await operationReceipt(state, key, altered, true)).toMatchObject({ status: 'conflict' });
        await expect(turns.sendOwner(key, altered)).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
      }
      expect(state.changed).not.toHaveBeenCalled();
      expect(state.turns(group)).toHaveLength(205);
      expect(state.table('turns').get(turnId)?.followups).toHaveLength(1);
      expect(await operationReceipt(state, key, { ...ask, operationId: 'missing' }, true)).toMatchObject({ status: 'absent', membershipRevision: 1 });
      expect(await operationReceipt(state, { ...key, groupCreatedAt: 2 }, ask, true)).toMatchObject({ status: 'unknown' });
      state.reasons.set(group.id, 'recovery-needed');
      expect(await operationReceipt(state, key, ask, true)).toMatchObject({ status: 'unknown' });
      state.reasons.clear();
      for (const phase of ['dispatching', 'unknown'] as const) {
        await state.putTurn({ ...first, followups: first.followups?.map(row => ({ ...row, state: phase })) });
        expect(await operationReceipt(state, key, supplement, true)).toMatchObject({ status: 'unknown' });
        await expect(turns.sendOwner(key, supplement)).rejects.toMatchObject({ code: 'dsh-bot/recovery-needed' });
      }
      state.closeIndex();
      expect(await operationReceipt(state, key, ask, true)).toMatchObject({ status: 'unknown' });
    } finally { state.closeIndex(); await state.domain.close(); }
  }), 30000);

it('never infers absence from an unrelated or unresolved receipt, a timeout or a cancelled read', async () => {
  const controller = new AbortController();
  const view = vi.fn();
  const accepted = { group: key, operationId: supplement.operationId, status: 'accepted', ...target };
  for (const value of [{ ...accepted, operationId: 'different' }, { ...accepted, turnId: 'other' },
    { ...accepted, deliveryId: 'other' }, { ...accepted, group: { ...key, groupCreatedAt: 2 } }, { ...accepted, private: true }]) {
    const remote = { view, operationReceipt: async () => ({ ok: true, value }) } as unknown as GroupMethods;
    expect(await checkGroupOperation(remote, key, supplement, controller.signal, true)).toMatchObject({ status: 'unknown' });
  }
  const remote = { view, operationReceipt: async () => { throw new Error('timeout'); } } as unknown as GroupMethods;
  expect(await checkGroupOperation(remote, key, ask, controller.signal, true)).toMatchObject({ status: 'unknown' });
  const blocked: GroupMethods = { ...remote, operationReceipt: () => new Promise(() => {}) };
  const pending = checkGroupOperation(blocked, key, ask, controller.signal, true);
  controller.abort();
  expect(await pending).toMatchObject({ status: 'unknown' });
  expect(view).not.toHaveBeenCalled();
});
