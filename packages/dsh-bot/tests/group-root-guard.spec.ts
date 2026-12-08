import { describe, expect, it, vi } from 'vitest';
import { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { bindScopeParent, createScope, scopeChainOf, scopeOf, scopeTarget } from '@deepseek-ai/dsh-scope';
import { SessionId } from '@deepseek-ai/dsh-session';
import * as rootGuard from '../src/host/groups/root-guard.js';
import { ROOT_MODE_UNAVAILABLE, executeRootSetup } from '../src/host/groups/root-guard.js';
import { groupRootPresetDescription } from '../src/host/groups/roots.js';
import { OperationError } from '../src/host/common/operations.js';
import { GROUP_ROOT_PRESET } from '../src/shared/groups.js';
import { withIntegrations } from './integration-support.js';
import en from '../locale/en.json' with { type: 'json' };
import zh from '../locale/zh.json' with { type: 'json' };

describe('group root setup permit', () => {
  it('requires exact Agent, id, complete message and live permit, then consumes once before work', () => withIntegrations(async f => {
    const agent = { ctx: f.ctx } as Agent, other = { ctx: f.ctx } as Agent;
    const message = createUserMessage({ source: { kind: 'dsh-bot-group-setup', group: { groupId: 'g', groupCreatedAt: 1 }, operation: 'restore', operationId: 'op' }, content: [{ type: 'text', text: 'Real workspace setup' }] });
    const run = vi.fn(async () => { expect(await executeRootSetup(agent, [message], 2)).toBe(false); });
    let live = true;
    const permit = { agent, messageId: message.id, fingerprint: JSON.stringify(message), valid: () => live, run, consumed: false, completed: false };
    expect(await executeRootSetup(agent, [message], 1)).toBe(false);
    const revoke = f.ctx.provide('dshBotGroupSetupPermit', permit);
    try {
      expect(await executeRootSetup(other, [message], 1)).toBe(false);
      expect(await executeRootSetup(agent, [{ ...message, content: [{ type: 'text', text: 'altered' }] }], 1)).toBe(false);
      expect(await executeRootSetup(agent, [{ ...message, source: { kind: 'user' } }], 1)).toBe(false);
      expect(await executeRootSetup(agent, [message, message], 1)).toBe(false);
      live = false; expect(await executeRootSetup(agent, [message], 1)).toBe(false); live = true;
      expect(await executeRootSetup(agent, [message], 1)).toBe(true);
      expect(await executeRootSetup(agent, [message], 1)).toBe(false);
      expect(run).toHaveBeenCalledTimes(1); expect(permit.completed).toBe(true);
    } finally { await revoke(); }
    expect(await executeRootSetup(agent, [message], 1)).toBe(false);
  }));
});

// Native mode selection rebinds a blank Agent under another preset scope and keeps its header (#91).
describe('group root mode chosen from the native mode picker', () => {
  async function fixture() {
    const ctx = new Context();
    const presetNames = new Map<object, string>();
    ctx.provide('agentPresets', {
      composedPreset: (context: Context) => scopeChainOf(scopeOf(context)).map(key => presetNames.get(key)).find(Boolean),
    } as unknown as Context['agentPresets']);
    let owner!: Context;
    await ctx.plugin({ inject: ['agentPresets'], apply(injected: Context) { owner = injected; } }).await();
    const preset = (id: string) => { const key = {}; presetNames.set(key, id); return { key, scope: createScope(owner, key) }; };
    const root = preset(GROUP_ROOT_PRESET), standard = preset('standard');
    await root.scope.ctx.plugin(rootGuard).await();
    let sequence = 0;
    const agent = (headerPreset: string, parent: object) => {
      const payload = { id: `guard-${++sequence}`, ctx, session: { id: SessionId(`guard-session-${sequence}`), header: { agentPreset: headerPreset } } };
      const subject = payload as unknown as Agent;
      const binding = bindScopeParent(subject, parent);
      payload.ctx = createScope(owner, subject).ctx;
      return { subject, binding };
    };
    const request = (subject: Agent) => ctx.waterfall(scopeTarget(subject, subject), 'agent/request', {
      agent: subject, turn: 1, step: 1, signal: new AbortController().signal,
    }, async () => ({ provider: 'seed', model: 'seed' }));
    return { ctx, root, standard, agent, request };
  }

  it('refuses a regular conversation switched to the group root with a bilingual reason', async () => {
    const f = await fixture();
    try {
      const regular = f.agent('standard', f.root.key);
      await expect(f.request(regular.subject)).rejects.toThrow(ROOT_MODE_UNAVAILABLE);
      expect(ROOT_MODE_UNAVAILABLE).toContain(zh.ui['groups.rootModeUnavailable']);
      expect(ROOT_MODE_UNAVAILABLE).toContain(en.ui['groups.rootModeUnavailable']);
      // Switching back before the first message restores the conversation untouched.
      regular.binding.rebind(f.standard.key);
      await expect(f.request(regular.subject)).resolves.toEqual({ provider: 'seed', model: 'seed' });
    } finally { await f.ctx.fiber.dispose(); }
  });

  it('keeps the genuine group root on its no-model refusal', async () => {
    const f = await fixture();
    try {
      const genuine = f.agent(GROUP_ROOT_PRESET, f.root.key);
      const failure = await f.request(genuine.subject).then(() => undefined, (error: unknown) => error);
      expect(failure).toBeInstanceOf(OperationError);
      expect((failure as Error).message).toBe('DSH-Bot: unavailable');
    } finally { await f.ctx.fiber.dispose(); }
  });

  it('describes the mode in the picker in the language of the group root name', () => {
    expect(groupRootPresetDescription('zh-CN')).toBe(zh.ui['groups.presetDescription']);
    expect(groupRootPresetDescription('en-US')).toBe(en.ui['groups.presetDescription']);
    expect(groupRootPresetDescription('en-US', ['总管 Bot'])).toBe(zh.ui['groups.presetDescription']);
  });
});
