import { mkdir, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { SubagentProvider, SubagentResult, SubagentRuntime } from '@deepseek-ai/dsh-subagent';
import { alpha, flowFixture } from './deepening/managed-flow-fixture.js';
import { bindings } from '../src/host/data-flow/agent-binding.js';
import { codexChatTask } from '../src/shared/codex-chat-task.js';
import { ExternalDispatch } from '../src/host/external-dispatch/service.js';
import { DispatchProviders } from '../src/host/external-dispatch/providers.js';
import { CapabilitiesRemote } from '../lib/host/capabilities/remote.js';
import type { DispatchPage } from '../src/shared/external-dispatch.js';
import type { DshBotRegistry } from '../src/host/registry.js';
import type { BotRecord } from '../src/shared/schema.js';

async function fixture() {
  const ledger = await flowFixture();
  const bot: BotRecord = { ...ledger.f.bots.get(alpha.botId), allowedExecutors: ['codex'], workInstructions: 'Review evidence' };
  let sessionId = 'clean', generation = 'fixture:1';
  const product = vi.fn(async () => ({ id:'fixture-child', result, dispose: activation.dispose }));
  const original = { name: 'codex', start: product };
  let provider = original;
  let settle: (value: SubagentResult) => void = () => {};
  const result = new Promise<SubagentResult>(resolve => { settle = resolve; });
  const activation = { childId: 'fixture-child', result, dispose: vi.fn(async () => settle({ output: [], stopReason: 'aborted' })) };
  const routes = new Map<string, SubagentProvider>();
  const start = vi.fn(async (spec: Parameters<SubagentRuntime['startActivation']>[0]) => {
    await routes.get(spec.provider)!.start!({ ...spec.request, cwd: spec.request.cwd!, signal: spec.signal });
    return activation;
  });
  const native = { registerProvider(p: SubagentProvider) { routes.set(p.name,p); return () => routes.delete(p.name); },
    getProvider: (id: string) => id === 'codex' ? provider : routes.get(id), startActivation: start } as unknown as SubagentRuntime;
  const agent = { id: 'clean', session: { header: {} } } as Agent;
  bindings.set(agent, alpha);
  const listeners = new Set<(name: string) => void>();
  const ctx = { on: (_event: string, cb: (name: string) => void) => { listeners.add(cb); return () => listeners.delete(cb); }, get: (name: string) => name === 'subagents' ? native : { get: () => agent } } as unknown as Context;
  const config = { externalDispatch: { enabled: true, maxTaskChars: 1024, resultPreviewChars: 32 }, memoryGrantTtlMs: 300000 };
  const registry = { memoryOutlets: ledger.flow, config, get: async () => bot, botSnapshot: () => bot,
    mainSessions: { boundMainSnapshot: () => ({ sessionId }) } } as unknown as DshBotRegistry;
  const providers = new DispatchProviders(() => native, (_id, object) => Object.is(object, original) ? generation : undefined);
  const service = new ExternalDispatch(ctx, registry, providers);
  const directory = join(ledger.f.root, 'project'); await mkdir(directory);
  const prepare = async () => {
    const page = await service.request(alpha, { op: 'prepare', text: 'Check code', directory, executor: 'codex', includeInstructions: true, sessionId });
    if (!page.preview) throw new Error('Missing review');
    return page.preview;
  };
  const confirm = (p: NonNullable<DispatchPage['preview']>) => service.request(alpha, { op: 'confirm', id: p.id, digest: p.digest });
  const list = () => service.request(alpha, { op: 'list' });
  return { ledger, bot, service, prepare, confirm, list, start, directory, settle, native, registry, ctx, config, product,
    registerAgain: () => { for (const cb of listeners) cb('codex'); },
    moveMain: () => { sessionId = 'other'; }, replace: () => { provider = { ...original }; }, changeGeneration: () => { generation = 'fixture:2'; },
    async close() { settle({ output: [], stopReason: 'completed' }); await service.close(); await ledger.close(); } };
}
describe('owner single-task dispatch', () => {
  it('recognizes only explicit Codex requests from a single human text block', () => {
    const task = (text: string, kind = 'user') => ({ source: { kind }, content: [{ type: 'text', text }] });
    expect(codexChatTask(task('请让 Codex 修复分页'))).toBe('修复分页');
    expect(codexChatTask(task('Ask Codex to fix pagination'))).toBe('fix pagination');
    expect(codexChatTask(task('解释“让 Codex 修分页”是什么意思'))).toBeUndefined();
    expect(codexChatTask(task('让 Codex 修分页', 'agent-instructions'))).toBeUndefined();
    expect(codexChatTask({ ...task('让 Codex 修分页'), content: [{ type: 'text', text: '让 Codex 修分页' }, { type: 'image' }] })).toBeUndefined();
  });
  it('sends one immutable approved task and stores only a caller-delivered result', async () => {
    const f = await fixture();
    try {
      const p = await f.prepare(); expect(p.text).toBe('Review evidence\n\nCheck code');
      expect((await f.service.request(alpha,{op:'review',id:p.id})).preview).toEqual(p);
      await f.confirm(p); await expect(f.confirm(p)).rejects.toThrow();
      await vi.waitFor(() => expect(f.start).toHaveBeenCalledTimes(1));
      expect(f.start).toHaveBeenCalledWith(expect.objectContaining({ provider: expect.stringMatching(/^dsh-bot-dispatch-/), delivery: 'caller', prompt: [{type:'text', text:p.id}] }));
      await vi.waitFor(() => expect(f.product).toHaveBeenCalledWith(expect.objectContaining({cwd:f.directory, prompt:[{type:'text',text:p.text}]})));
      const blocked = await f.prepare(); await expect(f.confirm(blocked)).rejects.toThrow();
      f.settle({ stopReason: 'completed', output: [{ type: 'text', text: 'External result' }] });
      await vi.waitFor(async () => expect((await f.list()).rows.find(r => r.id === p.id)).toMatchObject({ state:'completed', output:'External result' }));
      expect(f.start).toHaveBeenCalledTimes(1);
      await f.ledger.f.alpha.forget({ id: f.ledger.privateId });
      expect((await f.list()).rows.find(r => r.id === p.id)?.output).toBeUndefined();
      expect(f.ledger.f.kernel.domain.table('external_dispatches').get(p.id)?.output).toBeUndefined();
    } finally { await f.close(); }
  });
  it('erases an interrupted main-chat draft and its selected-quote fingerprint when memory is forgotten', async () => {
    const f = await fixture();
    try {
      const preview = await f.prepare();
      const table = f.ledger.f.kernel.domain.table('external_dispatches');
      const row = table.get(preview.id)!;
      await table.put(row.id, { ...row, state: 'unknown', userText: 'Private draft',
        timelineCommandId: 'cmd-test', receiptFingerprint: 'quote-digest' });
      await f.ledger.f.alpha.forget({ id: f.ledger.privateId });
      for (const record of [table.get(row.id), (await f.list()).rows.find(item => item.id === row.id)]) {
        expect(record?.timelineCommandId).toBe('cmd-test');
        expect(record?.userText).toBeUndefined();
        expect(record?.receiptFingerprint).toBeUndefined();
      }
    } finally { await f.close(); }
  });
  it.each(['digest','directory','provider','reregistered','generation','main','revoked','recreated','text','expired','cancelled'])('rejects changed or invalid approval: %s', async change => {
    const f = await fixture();
    try {
      const p = await f.prepare();
      if (change === 'digest') p.digest = '0'.repeat(64);
      if (change === 'directory') { await rename(f.directory, f.directory + '-old'); await mkdir(f.directory); }
      if (change === 'provider') f.replace();
      if (change === 'reregistered') f.registerAgain();
      if (change === 'generation') f.changeGeneration();
      if (change === 'main') f.moveMain();
      if (change === 'revoked') f.bot.allowedExecutors = [];
      if (change === 'recreated') f.bot.createdAt++;
      if (change === 'text') f.bot.workInstructions = 'Changed';
      if (change === 'expired') f.config.memoryGrantTtlMs = 0;
      if (change === 'cancelled') await f.service.request(alpha,{op:'cancel',id:p.id});
      await expect(f.confirm(p)).rejects.toThrow(); expect(f.start).toHaveBeenCalledTimes(0);
    } finally { await f.close(); }
  });
  it('binds workspace access and originating chat message to a single review', async () => {
    const f = await fixture();
    try {
      const read = await f.prepare();
      expect(read.access).toBe('read-only');
      const request = { op: 'prepare', sessionId: 'clean', text: 'Fix pagination', executor: 'codex',
        access: 'workspace-write', messageId: 'human-turn', directory: f.directory, includeInstructions: false } as const;
      const draft = await f.service.request(alpha, request);
      expect(draft.preview?.access).toBe('workspace-write');
      await expect(f.service.request(alpha, request)).rejects.toThrow();
      const row = draft.rows.find(r => r.id === draft.preview?.id)!;
      expect(row.messageId).toBe(request.messageId);
      await f.ledger.f.kernel.domain.table('external_dispatches').put(row.id, { ...row, access: 'read-only' });
      await expect(f.confirm(draft.preview!)).rejects.toThrow();
      expect(f.product).not.toHaveBeenCalled();
    } finally { await f.close(); }
  });
  it('stops a live activation and treats an interrupted receipt as unknown without replaying', async () => {
    const f = await fixture();
    try {
      const p = await f.prepare(); await f.confirm(p);
      await vi.waitFor(async () => expect((await f.list()).rows[0]?.state).toBe('running'));
      const stopping = await f.service.request(alpha, {op:'cancel',id:p.id}); expect(stopping.rows[0]?.state).toBe('stopping');
      await vi.waitFor(async () => expect((await f.list()).rows[0]?.state).toBe('stopped'));
      const row = (await f.list()).rows[0]; if (!row) throw new Error('Missing record');
      await f.ledger.f.kernel.domain.table('external_dispatches').put(row.id,{...row,state:'accepted'});
      const restarted = new ExternalDispatch(f.ctx,f.registry);
      try { expect((await restarted.request(alpha,{op:'list'})).rows[0]?.state).toBe('unknown'); }
      finally { await restarted.close(); }
      expect(f.start).toHaveBeenCalledTimes(1);
    } finally { await f.close(); }
  });
  it('refuses unverified names and non-owner Remote invocations before reading or sending', async () => {
    const f = await fixture();
    try {
      expect(new DispatchProviders(() => f.native).lookup('codex').status).toBe('unverified');
      const request = vi.fn();
      for (const principal of ['agent','anonymous',undefined]) {
        const receiver = { ctx: { invocation: principal && {peer:{principal:{kind:principal}}} }, capabilities:{request} };
        await expect(CapabilitiesRemote.prototype.request.call(receiver as unknown as CapabilitiesRemote,
          {action:'dispatch',bot:alpha,operation:{op:'list'}})).rejects.toThrow('Owner access required');
      }
      expect(request).not.toHaveBeenCalled(); expect(f.start).not.toHaveBeenCalled();
    } finally { await f.close(); }
  });
});
