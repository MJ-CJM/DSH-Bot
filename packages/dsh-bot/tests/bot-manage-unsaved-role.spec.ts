import type { PreToolDecision, ToolExecutionResult } from '@deepseek-ai/dsh-tools';
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval';
import { describe, expect, it } from 'vitest';
import { UNSAVED_ROLE_GUIDANCE } from '../lib/host/tools/bot-manage.js';
import { failure, successful, withFixture } from './fixtures/bot-manage.js';
import { requireValue } from './client/test-required.js';

const ROLE = 'You are REA, a research assistant who checks sources before answering.';
const roleUpdate = (prefix = ROLE, extra: Record<string, unknown> = {}) =>
  ({ action: 'update', id: 'alpha', input: { persona: { prefix }, ...extra } });
const text = (result: ToolExecutionResult) => result.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n');
type Registry = Parameters<Parameters<typeof withFixture>[0]>[0]['registry'];
const unsaved = async (registry: Registry) => (await registry.status()).find(row => row.id === 'alpha')?.unsavedRole;

describe('bot_manage role updates that are not approved', () => {
  it.each(['rejected', 'cancelled', 'unavailable'] as const)('keeps the proposed role for the Bot panel and tells the model it was not saved (%s)',
    async (outcome: ApprovalOutcome) => withFixture(async ({ ctx, registry, create, execute }) => {
    const owner = create();
    await registry.create({ id: 'alpha', name: 'Alpha' });
    ctx.on('approval/request', async () => outcome);
    const result = await execute(owner.agent, roleUpdate());
    failure(result);
    expect(text(result)).toContain(UNSAVED_ROLE_GUIDANCE);
    expect((await registry.get('alpha')).persona.prefix).toBe('');
    expect(await unsaved(registry)).toEqual({ prefix: ROLE, at: expect.any(Number) });
  }));

  it('records a role denied by an existing policy before approval', async () => withFixture(async ({ ctx, registry, create, execute }) => {
    const owner = create();
    await registry.create({ id: 'alpha', name: 'Alpha' });
    ctx.on('approval/request', async () => 'allowed-once');
    owner.agent.ctx.on('tools/pre-execute', async (): Promise<PreToolDecision> =>
      ({ kind: 'deny', reason: 'Session policy denies Bot changes', info: { name: 'FixturePolicyError', code: 'fixture/denied' } }));
    const result = await execute(owner.agent, roleUpdate());
    failure(result, 'fixture/denied');
    expect(text(result)).toContain('Session policy denies Bot changes');
    expect(text(result)).toContain(UNSAVED_ROLE_GUIDANCE);
    expect((await unsaved(registry))?.prefix).toBe(ROLE);
  }));

  it('leaves no notice for approved saves, other fields or its own validation errors', async () => withFixture(async ({ ctx, registry, create, execute }) => {
    const owner = create();
    const bot = await registry.create({ id: 'alpha', name: 'Alpha' });
    let outcome: ApprovalOutcome = 'rejected';
    ctx.on('approval/request', async () => outcome);
    failure(await execute(owner.agent, { action: 'update', id: 'alpha', input: { name: 'Renamed' } }));
    expect(await unsaved(registry)).toBeUndefined();
    // A stale snapshot fails before any approval is asked: the model must get the Bot again.
    const stale = await execute(owner.agent, roleUpdate(ROLE, { expectedCreatedAt: bot.createdAt, expectedUpdatedAt: bot.updatedAt + 1 }));
    failure(stale, 'bot/conflict');
    expect(text(stale)).not.toContain(UNSAVED_ROLE_GUIDANCE);
    expect(await unsaved(registry)).toBeUndefined();
    outcome = 'allowed-once';
    const saved = await execute(owner.agent, roleUpdate());
    successful(saved);
    expect(text(saved)).not.toContain(UNSAVED_ROLE_GUIDANCE);
    expect(await unsaved(registry)).toBeUndefined();
  }));

  it('clears the notice when the role is saved, dismissed or the Bot is deleted', async () => withFixture(async ({ ctx, registry, create, execute }) => {
    const owner = create();
    await registry.create({ id: 'alpha', name: 'Alpha' });
    ctx.on('approval/request', async () => 'rejected');
    failure(await execute(owner.agent, roleUpdate()));
    const first = requireValue(await unsaved(registry));
    // Unrelated edits keep it; saving the proposed text from the panel resolves it.
    await registry.update('alpha', { description: 'Research help' });
    expect(await unsaved(registry)).toEqual(first);
    const current = await registry.get('alpha');
    await registry.update('alpha', { persona: { prefix: ROLE }, expectedCreatedAt: current.createdAt, expectedUpdatedAt: current.updatedAt });
    expect(await unsaved(registry)).toBeUndefined();

    failure(await execute(owner.agent, roleUpdate('A newer proposal.')));
    const second = requireValue(await unsaved(registry));
    expect(second.prefix).toBe('A newer proposal.');
    expect(second.at).toBeGreaterThan(first.at);
    // Dismissing an older notice never removes a newer one.
    await expect(registry.dismissUnsavedRole('alpha', first.at)).resolves.toBe(false);
    await expect(registry.dismissUnsavedRole('alpha', second.at)).resolves.toBe(true);
    expect(await unsaved(registry)).toBeUndefined();

    failure(await execute(owner.agent, roleUpdate('Proposed before deletion.')));
    await registry.remove('alpha', { deleteMemories: true });
    await registry.create({ id: 'alpha', name: 'Alpha again' });
    expect(await unsaved(registry)).toBeUndefined();
  }));

  it('keeps a pending draft when a rejected request did not change the saved role', async () => withFixture(async ({ ctx, registry, create, execute }) => {
    const owner = create();
    await registry.create({ id: 'alpha', name: 'Alpha', persona: { prefix: 'Role A' } });
    ctx.on('approval/request', async () => 'rejected');
    failure(await execute(owner.agent, roleUpdate('Role B')));
    const draft = requireValue(await unsaved(registry));
    expect(draft.prefix).toBe('Role B');
    // Only the supplement changes; the request carries the saved role A unchanged.
    const result = await execute(owner.agent, roleUpdate('Role A', { persona: { prefix: 'Role A', suffix: 'Answer briefly.' } }));
    failure(result);
    expect(text(result)).toContain('rejected');
    expect(text(result)).not.toContain(UNSAVED_ROLE_GUIDANCE);
    expect(await unsaved(registry)).toEqual(draft);
    // Proposing the pending text again keeps its version, so an open Dismiss still matches.
    failure(await execute(owner.agent, roleUpdate('Role B')));
    expect(await unsaved(registry)).toEqual(draft);
  }));

  it('does not mark a role unsaved when the panel saved it while approval was pending', async () => withFixture(async ({ ctx, registry, create, execute }) => {
    const owner = create();
    await registry.create({ id: 'alpha', name: 'Alpha' });
    ctx.on('approval/request', async () => {
      const current = await registry.get('alpha');
      await registry.update('alpha', { persona: { prefix: ROLE }, expectedCreatedAt: current.createdAt, expectedUpdatedAt: current.updatedAt });
      return 'rejected';
    });
    const result = await execute(owner.agent, roleUpdate());
    failure(result);
    expect(text(result)).not.toContain(UNSAVED_ROLE_GUIDANCE);
    expect((await registry.get('alpha')).persona.prefix).toBe(ROLE);
    expect(await unsaved(registry)).toBeUndefined();
  }));

  it('keeps a draft that arrived while another role was saved', async () => withFixture(async ({ ctx, registry, create, execute }) => {
    const owner = create();
    await registry.create({ id: 'alpha', name: 'Alpha' });
    ctx.on('approval/request', async () => 'rejected');
    failure(await execute(owner.agent, roleUpdate('Proposal B')));
    const draft = requireValue(await unsaved(registry));
    // The panel saves the text the user was editing (proposal A); B is not dismissed by it.
    let current = await registry.get('alpha');
    await registry.update('alpha', { persona: { prefix: 'Proposal A' }, expectedCreatedAt: current.createdAt, expectedUpdatedAt: current.updatedAt });
    expect(await unsaved(registry)).toEqual(draft);
    current = await registry.get('alpha');
    await registry.update('alpha', { persona: { prefix: 'Proposal B' }, expectedCreatedAt: current.createdAt, expectedUpdatedAt: current.updatedAt });
    expect(await unsaved(registry)).toBeUndefined();
  }));

  it('keeps the pending draft when a request that kept the role is rejected after the panel saved another one', async () => withFixture(async ({ ctx, registry, create, execute }) => {
    const owner = create();
    await registry.create({ id: 'alpha', name: 'Alpha', persona: { prefix: 'Role A' } });
    let approve = async (): Promise<ApprovalOutcome> => 'rejected';
    ctx.on('approval/request', () => approve());
    failure(await execute(owner.agent, roleUpdate('Role B')));
    const draft = requireValue(await unsaved(registry));
    // Only the supplement changes; while it awaits approval the panel saves role C.
    approve = async () => {
      const current = await registry.get('alpha');
      await registry.update('alpha', { persona: { prefix: 'Role C' }, expectedCreatedAt: current.createdAt, expectedUpdatedAt: current.updatedAt });
      return 'rejected';
    };
    const result = await execute(owner.agent, roleUpdate('Role A', { persona: { prefix: 'Role A', suffix: 'Answer briefly.' } }));
    failure(result);
    expect(text(result)).not.toContain(UNSAVED_ROLE_GUIDANCE);
    expect((await registry.get('alpha')).persona.prefix).toBe('Role C');
    expect(await unsaved(registry)).toEqual(draft);
  }));

  it('keeps the policy error and the pending draft when a denied request was based on an old version', async () => withFixture(async ({ ctx, registry, create, execute }) => {
    const owner = create();
    const bot = await registry.create({ id: 'alpha', name: 'Alpha' });
    ctx.on('approval/request', async () => 'rejected');
    failure(await execute(owner.agent, roleUpdate('Role B')));
    const draft = requireValue(await unsaved(registry));
    await registry.update('alpha', { description: 'Changed since the model read it' });
    owner.agent.ctx.on('tools/pre-execute', async (): Promise<PreToolDecision> =>
      ({ kind: 'deny', reason: 'Session policy denies Bot changes', info: { name: 'FixturePolicyError', code: 'fixture/denied' } }));
    const result = await execute(owner.agent, roleUpdate('Role Z', { expectedCreatedAt: bot.createdAt, expectedUpdatedAt: bot.updatedAt }));
    failure(result, 'fixture/denied');
    expect(text(result)).toContain('Session policy denies Bot changes');
    expect(text(result)).not.toContain(UNSAVED_ROLE_GUIDANCE);
    expect(await unsaved(registry)).toEqual(draft);
  }));

  it('keeps the Host reason and says nothing about approval when a guard blocks an approved update', async () => withFixture(async ({ ctx, registry, create, execute }) => {
    const owner = create();
    await registry.create({ id: 'alpha', name: 'Alpha' });
    ctx.on('approval/request', async () => 'allowed-once');
    owner.agent.ctx.tools.guard(exec => exec.name === 'bot_manage' ? 'Workspace policy blocks Bot changes in this session' : undefined);
    const result = await execute(owner.agent, roleUpdate());
    failure(result);
    expect(text(result)).toContain('Workspace policy blocks Bot changes in this session');
    expect(text(result)).toContain(UNSAVED_ROLE_GUIDANCE);
    expect(UNSAVED_ROLE_GUIDANCE).not.toMatch(/approv/i);
    expect((await registry.get('alpha')).persona.prefix).toBe('');
    expect((await unsaved(registry))?.prefix).toBe(ROLE);
  }));
});
