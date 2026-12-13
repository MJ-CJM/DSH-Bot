import { randomUUID } from 'node:crypto';
import type { Context } from '@deepseek-ai/cordis';
import { describe, expect, it, vi } from 'vitest';
import { historicalGroupPost } from '../../src/host/memory/historical-group-post.js';
import type { MemoryKernel } from '../../src/host/memory/op-log.js';
import type { FlowEnvelope, FlowRecord } from '../../src/shared/managed-flow.js';
import type { MemoryVersion } from '../../src/shared/memory-v2.js';

function fixture() {
  const guest = { botId: 'guest', botCreatedAt: 1 }, member = { botId: 'member', botCreatedAt: 2 };
  const sessions = new Set(['guest-main']), userScope = randomUUID(), copy = randomUUID();
  const version: MemoryVersion = {
    schemaVersion: 2, memoryId: randomUUID(), versionId: randomUUID(), userScope, contentRef: randomUUID(),
    revision: 1, commitSeq: 1, recordedAt: 1, kind: 'user_event', status: 'active', trust: 'candidate',
    scope: 'private', ownerBotKey: guest, shard: guest, provenance: { channel: 'model', bot: guest },
    sourceRefs: [{ sessionId: 'guest-main', eventSeq: 7 }],
    labels: { readers: [guest], originTrust: 'candidate', sourceVersions: [], grants: [], restrictions: ['no-egress'] },
  };
  const versions = new Map([[version.versionId, version]]), forgotten = new Set<string>();
  const independent = vi.fn((id: string) => id === version.versionId && !forgotten.has(version.memoryId));
  function delivered(bot: typeof guest, invocation: string, target: FlowEnvelope['binding']['target']) {
    const envelope: FlowEnvelope = {
      outlet: 'group-result', content: 'reply',
      binding: { bot, invocation, target, userScope, payloadVersion: randomUUID(), epoch: 3, policyRevision: 2,
        sourceVersions: [version.versionId], sourceRefs: structuredClone(version.sourceRefs) },
      label: { ...structuredClone(version.labels), sourceVersions: [version.versionId] },
    };
    return { id: randomUUID(), state: 'delivered', grantUse: randomUUID(), envelope } satisfies FlowRecord;
  }
  const answer = delivered(guest, 'guest-worker/turn:0:result', { kind: 'bot', bot: member });
  const post = delivered(member, 'member-worker/turn:1:result',
    { kind: 'group', groupId: 'group', groupCreatedAt: 4, members: [member] });
  post.envelope.label.groupCopies = [copy];
  const grantUses = new Set<string>([answer.grantUse, post.grantUse]);
  const ops = new Map([answer, post].map(row => [row.id, { grantUse: row.grantUse }]));
  const tables = { flows: new Map([[answer.id, answer]]), ops,
    flow_sessions: new Map([['member-worker', { label: structuredClone(post.envelope.label) }]]) };
  const kernel = { epoch: 4, policyRevision: 3, scope: { scope: { id: userScope } }, snapshot: { grantUses },
    domain: { table: (name: keyof typeof tables) => tables[name] } } as unknown as MemoryKernel;
  const route = { workerGroupHandoff: vi.fn(() => answer.id), isWorkerGroupPost: vi.fn(() => true) };
  const checkGroupCopies = vi.fn(), memoryOutlets = { kernel, checker: { checkGroupCopies } };
  const ctx = { get: (name: string) => name === 'dshBotGroups' ? route : name === 'dshBots' ? { memoryOutlets } : undefined } as unknown as Context;
  const verify = () => historicalGroupPost(ctx, kernel, guest, sessions, post, versions, independent);
  return { verify, answer, post, guest, sessions, copy, grantUses, ops, route, version, forgotten, independent, checkGroupCopies };
}

describe('historical group posts citing a guest’s private memory', () => {
  it('recognizes both delivered legs after an unrelated epoch change without consuming another grant', () => {
    const x = fixture();
    expect(x.verify()).toBe(true);
    expect(x.route.workerGroupHandoff).toHaveBeenCalledWith(x.post);
    expect(x.route.isWorkerGroupPost).toHaveBeenCalledWith(x.post, x.answer, x.guest, x.sessions);
    expect(x.checkGroupCopies).toHaveBeenCalledWith([x.copy], x.post.envelope.binding.target);
    expect(x.grantUses).toEqual(new Set([x.answer.grantUse, x.post.grantUse]));
  });

  it('rejects a fabricated source even if both legs agree on the altered event', () => {
    const x = fixture();
    for (const row of [x.answer, x.post]) row.envelope.binding.sourceRefs = [{ sessionId: 'guest-main', eventSeq: 8 }];
    expect(x.verify()).toBe(false);
    expect(x.checkGroupCopies).not.toHaveBeenCalled();
  });

  it.each(['answer', 'post'] as const)('requires consumed, independently logged approval for the %s', leg => {
    const x = fixture(), row = x[leg], id = row.grantUse;
    x.ops.delete(row.id);
    expect(x.verify()).toBe(false);
    x.ops.set(row.id, { grantUse: id });
    x.grantUses.delete(id);
    expect(x.verify()).toBe(false);
    x.grantUses.add(id);
    Object.assign(row, { grantUse: undefined });
    expect(x.verify()).toBe(false);
    expect(x.checkGroupCopies).not.toHaveBeenCalled();
  });

  it('rejects approval reuse even when both operation records refer to that approval', () => {
    const x = fixture();
    x.post.grantUse = x.answer.grantUse;
    x.ops.set(x.post.id, { grantUse: x.answer.grantUse });
    expect(x.verify()).toBe(false);
  });

  it('rejects a stale handoff and revisions beyond the current kernel', () => {
    const x = fixture(), a = x.answer.envelope.binding, b = x.post.envelope.binding;
    a.epoch = b.epoch - 1;
    expect(x.verify()).toBe(false);
    a.epoch = b.epoch = 5;
    expect(x.verify()).toBe(false);
    a.epoch = b.epoch = 3;
    a.policyRevision = b.policyRevision = 4;
    expect(x.verify()).toBe(false);
  });

  it('rejects a forgotten source even when the historical version still exists', () => {
    const x = fixture();
    x.forgotten.add(x.version.memoryId);
    expect(x.verify()).toBe(false);
    expect(x.independent.mock.calls[0]?.[0]).toBe(x.version.versionId);
    expect(x.checkGroupCopies).not.toHaveBeenCalled();
  });

  it('fails closed on invalid group copies', () => {
    const x = fixture();
    x.checkGroupCopies.mockImplementation(() => { throw new Error('copy unavailable'); });
    expect(x.verify()).toBe(false);
    expect(x.checkGroupCopies).toHaveBeenCalledOnce();
  });

  it('requires a matching handoff, group route and worker session label', () => {
    const x = fixture();
    x.route.workerGroupHandoff.mockReturnValueOnce(randomUUID());
    expect(x.verify()).toBe(false);
    x.route.isWorkerGroupPost.mockReturnValueOnce(false);
    expect(x.verify()).toBe(false);
    x.post.envelope.binding.invocation = 'guest-main/turn:1:result';
    expect(x.verify()).toBe(false);
    x.post.envelope.binding.invocation = 'member-worker/turn:1:result';
    x.post.envelope.label.groupCopies = [randomUUID()];
    expect(x.verify()).toBe(false);
    expect(x.checkGroupCopies).not.toHaveBeenCalled();
  });
});
