import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { EgressEnvelope } from '../../src/host/data-flow/egress.js';
import { EgressChecker, ExportAuthorizationRequired } from '../../src/host/data-flow/egress.js';
import { OnceGrants } from '../../src/host/data-flow/grants.js';
import { MemoryLineage } from '../../src/host/data-flow/lineage.js';
import { ManagedOutlets } from '../../src/host/data-flow/outlets.js';
import { ForgetPreviews } from '../../src/host/memory/forget-preview.js';
import { ForgetRunner } from '../../src/host/memory/forget-runner.js';
import { AutoShareQuota } from '../../src/host/memory/quota.js';
import { retireShard } from '../../src/host/memory/shards.js';
import { v2Fixture, command } from './v2-fixtures.js';
import { management, shared } from './shared-fixtures.js';
const owner = { botId: 'alpha', botCreatedAt: 1 }, beta = { botId: 'beta', botCreatedAt: 2 };
async function fixture(publicSource = false) {
  const f = await v2Fixture();
  const id = publicSource ? await shared(f, 'SHARED_SOURCE') : (await f.alpha.save({ content: 'PRIVATE_SOURCE' })).id;
  const version = f.kernel.snapshot.versions.get(id); if (!version) throw new Error('Missing source');
  const grants = new OnceGrants(f.kernel), checker = new EgressChecker(f.kernel, grants,
    key => key.botId === owner.botId && key.botCreatedAt === 1 || key.botId === beta.botId && key.botCreatedAt === 2);
  const envelope: EgressEnvelope = { content: 'EXACT_OUTPUT', label: new MemoryLineage(f.kernel).label([version.versionId]),
    binding: { userScope: f.kernel.scope.scope.id, bot: owner, invocation: 'session/call', payloadVersion: randomUUID(),
      sourceVersions: [version.versionId], sourceRefs: version.sourceRefs, target: { kind: 'bot', bot: beta },
      epoch: f.kernel.epoch, policyRevision: f.kernel.policyRevision } };
  return { ...f, get kernel() { return f.kernel; }, grants, checker, envelope, id, build: () => ({ opId: randomUUID(), kind: 'cleanup' as const,
    subjectIds: [], expectedRevision: f.kernel.seq, forgetEpoch: f.kernel.epoch }) };
}
describe('I40 checker admission/dispatch contract (concrete outlets are B6b)', () => {
  it('allows shared in-domain delivery, denies external export and private crossover, and accepts an exact one-use grant', async () => {
    const f = await fixture(true);
    try {
      const send = vi.fn(async () => 'sent');
      const ticket = await f.checker.admit(f.envelope, f.build);
      await expect(f.checker.dispatch(ticket, send)).resolves.toBe('sent'); expect(send).toHaveBeenCalledTimes(1);
      await expect(f.checker.dispatch(ticket, send)).rejects.toThrow('used');
      const external = { ...f.envelope, binding: { ...f.envelope.binding, target: { kind: 'external' as const, destination: 'fixture' } } };
      expect(() => f.checker.check(external)).toThrow('authorization');
    } finally { f.checker.close(); await f.close(); }
    const p = await fixture();
    try {
      await expect(p.checker.admit(p.envelope, p.build)).rejects.toThrow('authorization');
      const grant = p.grants.issue(p.envelope.binding, p.envelope.content);
      await expect(p.checker.admit({ ...p.envelope, content: 'PRIVATE_CANARY' }, p.build, grant)).rejects.toThrow('Grant');
      await expect(p.checker.admit(p.envelope, p.build, { ...grant })).rejects.toThrow('Grant');
      const ticket = await p.checker.admit(p.envelope, p.build, grant);
      await expect(p.checker.admit(p.envelope, p.build, grant)).rejects.toThrow('consumed');
      await expect(p.checker.dispatch(ticket, async () => true)).resolves.toBe(true);
      await p.reopen(); expect(p.kernel.snapshot.grantUses.has(grant.id)).toBe(true);
    } finally { p.checker.close(); await p.close(); }
  });
  it.each(['forget', 'revise', 'policy', 'retire', 'target-birth', 'cancel'] as const)(
    'rechecks %s after admission; transport count stays zero', async mutation => {
      const f = await fixture(true);
      try {
        const signal = new AbortController(), send = vi.fn(async () => true);
        const ticket = await f.checker.admit(f.envelope, f.build);
        if (mutation === 'forget') await f.kernel.commit({ opId: randomUUID(), kind: 'forget', subjectIds: [f.id],
          expectedRevision: f.kernel.seq, forgetEpoch: f.kernel.epoch + 1 });
        if (mutation === 'revise') {
          const op = command(f); const v = op.versions[0]; if (!v) throw new Error('Missing fixture version');
          op.subjectIds = [f.id]; op.versions = [{ ...v, memoryId: f.id }]; await f.kernel.commit(op);
        }
        if (mutation === 'policy') { const quota = new AutoShareQuota(f.kernel); await quota.configure({ ...quota.policy, enabled: false }); }
        if (mutation === 'retire') await retireShard(f.kernel, owner);
        if (mutation === 'target-birth') await retireShard(f.kernel, beta);
        if (mutation === 'cancel') signal.abort();
        await expect(f.checker.dispatch(ticket, send, signal.signal)).rejects.toThrow();
        expect(send).toHaveBeenCalledTimes(0); expect(ticket.state).toBe('cancelled');
      } finally { f.checker.close(); await f.close(); }
    });
  it('holds unknown lineage, changed source refs, secret grants and forged Bot births; transport failure is unknown without retry', async () => {
    const f = await fixture();
    try {
      const grant = f.grants.issue(f.envelope.binding, f.envelope.content);
      for (const patch of [
        { label: { ...f.envelope.label, restrictions: ['secret' as const] } },
        { binding: { ...f.envelope.binding, sourceRefs: [{ sessionId: 'forged' }] } },
        { binding: { ...f.envelope.binding, bot: { ...owner, botCreatedAt: 9 } } },
        { binding: { ...f.envelope.binding, sourceVersions: [randomUUID()] } },
      ]) expect(() => f.checker.check({ ...f.envelope, ...patch }, grant)).toThrow();
      const ticket = await f.checker.admit(f.envelope, f.build, grant), send = vi.fn(async () => { throw new Error('unknown transport'); });
      await expect(f.checker.dispatch(ticket, send)).rejects.toThrow('unknown transport'); expect(ticket.state).toBe('unknown');
      await expect(f.checker.dispatch(ticket, send)).rejects.toThrow('used'); expect(send).toHaveBeenCalledTimes(1);
      f.checker.close(); expect(() => f.checker.check(f.envelope)).toThrow('stopped');
      expect(() => f.grants.issue(f.envelope.binding, f.envelope.content)).toThrow('closed');
    } finally { f.checker.close(); await f.close(); }
  });
  it('accepts multi-revision private and promoted-shared source chains while preserving forget and TOCTOU guards', async () => {
    const f = await v2Fixture();
    const grants = new OnceGrants(f.kernel);
    const checker = new EgressChecker(f.kernel, grants,
      key => key.botId === owner.botId && key.botCreatedAt === 1 || key.botId === beta.botId && key.botCreatedAt === 2);
    const outlets = new ManagedOutlets(checker);
    try {
      const { id } = await f.alpha.save({ content: 'Prior note on loop transformer' });
      await f.alpha.update(id, { tags: ['ml'] });
      await f.alpha.save({ content: 'Prior note on loop transformer', tags: ['ml', 'paper'] });
      const head = f.kernel.snapshot.versions.get(id);
      if (!head) throw new Error('Missing revised private head');
      expect(head.revision).toBe(3);
      expect(head.labels.sourceVersions).toHaveLength(2);

      const lineage = new MemoryLineage(f.kernel);
      const privateLabel = await lineage.record('revised-private-session', [head.versionId]);
      await outlets.inherit('revised-private-session', privateLabel);
      const target = { kind: 'group' as const, groupId: 'group-revised', groupCreatedAt: 1, members: [owner, beta] };
      const env = outlets.draft('group-result', owner, 'revised-private-session', 'delivery:result', target, 'PRIVATE_REVISED_REPLY');
      expect(env.binding.sourceVersions).toHaveLength(3);
      expect(() => checker.check(env)).toThrow(ExportAuthorizationRequired);

      const heldId = await outlets.holdForReview(env);
      const approvedId = await outlets.approveReview(heldId, outlets.review(heldId).digest);
      await expect(outlets.dispatch(approvedId, async () => 'sent')).resolves.toBe('sent');

      // Promoted shared fact retains shared readers even if the underlying private source is later revised.
      const { id: privateOrigId } = await f.alpha.save({ content: 'Shared architecture note' });
      const origVersion = f.kernel.snapshot.versions.get(privateOrigId);
      if (!origVersion) throw new Error('Missing private original');
      const promotedId = await management(f).confirm({
        id: privateOrigId, versionId: origVersion.versionId, botId: 'alpha', scope: 'shared', expectedRevision: f.kernel.seq,
      });
      await f.alpha.update(privateOrigId, { content: 'Revised private original note' });
      const sharedHead = f.kernel.snapshot.versions.get(promotedId);
      if (!sharedHead) throw new Error('Missing promoted shared version');
      expect(sharedHead.labels.readers).toBe('shared');
      const sharedLabel = await lineage.record('shared-beta-session', [sharedHead.versionId]);
      expect(sharedLabel.readers).toBe('shared');
      await outlets.inherit('shared-beta-session', sharedLabel);
      const sharedEnv = outlets.draft('group-result', beta, 'shared-beta-session', 'beta:result', target, 'SHARED_AFTER_PRIVATE_REVISE');
      expect(sharedEnv.label.readers).toBe('shared');
      const sharedTicket = await checker.admit(sharedEnv, () => ({
        opId: randomUUID(), kind: 'cleanup' as const, subjectIds: [], expectedRevision: f.kernel.seq, forgetEpoch: f.kernel.epoch,
      }));
      await expect(checker.dispatch(sharedTicket, async () => 'shared-sent')).resolves.toBe('shared-sent');

      // Forgetting the underlying private original cascades to promoted derivatives and invalidates egress both by epoch and after verified cleanup.
      const previews = new ForgetPreviews(f.kernel, async () => ({
        sessionIds: [], historyNodes: 0, summaries: 0, copies: 0,
        pendingMessages: 0, conservative: false, rootInstructions: false, stamp: 1,
      }));
      const runner = new ForgetRunner(f.kernel, previews, {
        drain: async () => {}, captureHeads: async () => [], history: async () => [], copies: async () => {}, verifyInventory: async () => [],
      });
      const preview = await previews.create({ memoryId: privateOrigId, mode: 'related' });
      expect(preview.targets).toContain(promotedId);
      const cleaned = await runner.choose({ previewRevision: preview.previewRevision, choice: 'clean' });
      expect(cleaned.strong).toBe(true);
      expect(f.kernel.blocked).toBe(false);
      expect(() => checker.check(sharedEnv)).toThrow('Stale egress identity, epoch or policy');
      expect(() => checker.check({
        ...sharedEnv,
        binding: { ...sharedEnv.binding, epoch: f.kernel.epoch },
      })).toThrow('changed or disappeared');
      await runner.close();
    } finally { outlets.stop(); checker.close(); await f.close(); }
  });
});
