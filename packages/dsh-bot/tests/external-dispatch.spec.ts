import { AcpDirectory } from '../src/host/external-dispatch/acp-directory.js';
import { acpOperation } from '../src/shared/acp.js';
import { randomUUID } from 'node:crypto';
import { ProductDirectory } from '../src/host/external-dispatch/products.js';
import * as local from '../src/host/external-dispatch/local-agent.js';
import * as thread from '../src/host/external-dispatch/codex-thread.js';
import { registerMainChatTimelineCommand } from '../src/host/external-dispatch/timeline.js';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { SubagentProvider, SubagentResult, SubagentRuntime } from '@deepseek-ai/dsh-subagent';
import { alpha, beta, flowFixture } from './deepening/managed-flow-fixture.js';
import { bindings } from '../src/host/data-flow/agent-binding.js';
import { codexChatTask } from '../src/shared/codex-chat-task.js';
import { ExternalDispatch } from '../src/host/external-dispatch/service.js';
import { DispatchProviders } from '../src/host/external-dispatch/providers.js';
import { CapabilitiesRemote } from '../lib/host/capabilities/remote.js';
import { dispatchIntro, type DispatchPage } from '../src/shared/external-dispatch.js';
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
    const route = required(routes.get(spec.provider));
    if (!route.start) throw new Error('Missing provider start handler');
    await route.start({ ...spec.request, cwd: required(spec.request.cwd), signal: spec.signal });
    return activation;
  });
  const native = { registerProvider(p: SubagentProvider) { routes.set(p.name,p); return () => routes.delete(p.name); },
    getProvider: (id: string) => id === 'codex' ? provider : routes.get(id), startActivation: start } as unknown as SubagentRuntime;
  const agent = { id: 'clean', session: { header: {} } } as Agent;
  bindings.set(agent, alpha);
  const listeners = new Set<(name: string) => void>();
  const ctx = { on: (_event: string, cb: (name: string) => void) => { listeners.add(cb); return () => listeners.delete(cb); },
    get: (name: string) => name === 'subagents' ? native : name === 'dshBotGroups' ? undefined : { get: () => agent } } as unknown as Context;
  const config = { externalDispatch: { enabled: true, maxTaskChars: 1024, resultPreviewChars: 32 }, memoryGrantTtlMs: 300000 };
  const registry = { memoryOutlets: ledger.flow, config, get: async () => bot, botSnapshot: () => bot,
    dispatchAccessSnapshot: () => new Map([[bot.id, bot]]),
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
  return { ledger, bot, agent, service, prepare, confirm, list, start, directory, settle, native, registry, ctx, config, product,
    registerAgain: () => { for (const cb of listeners) cb('codex'); },
    moveMain: () => { sessionId = 'other'; }, replace: () => { provider = { ...original }; }, changeGeneration: () => { generation = 'fixture:2'; },
    async close() { settle({ output: [], stopReason: 'completed' }); await service.close(); await ledger.close(); } };
}
describe('owner single-task dispatch', () => {
  it('projects preview expiry without modifying reviews, starting providers or granting another confirmation', async () => {
    const f = await fixture();
    try {
      const preview = await f.prepare();
      const query = { action: 'dispatchSummary', bot: alpha } as const;
      const live = f.service.summary(query);
      expect(live).toMatchObject({ pending: 1, rows: [{ id: preview.id, state: 'review', chat: false }] });
      const ttl = f.config.memoryGrantTtlMs;
      f.config.memoryGrantTtlMs = 0;
      expect(f.service.summary({ ...query, knownRevision: live.revision })).toMatchObject({ pending: 0, rows: [{ state: 'expired' }] });
      expect(f.ledger.f.kernel.domain.table('external_dispatches').get(preview.id)?.state).toBe('review');
      f.config.memoryGrantTtlMs = ttl;
      expect(f.service.summary({ ...query, id: preview.id })).toMatchObject({ pending: 1, rows: [{ state: 'review' }] });
      expect(f.start).not.toHaveBeenCalled();
      await f.confirm(preview);
      await expect(f.confirm(preview)).rejects.toThrow();
      await vi.waitFor(() => expect(f.start).toHaveBeenCalledTimes(1));
      const next = await f.prepare();
      f.registerAgain();
      expect(f.service.summary({ ...query, id: next.id })).toMatchObject({ pending: 0, rows: [{ state: 'expired' }] });
      await expect(f.confirm(next)).rejects.toThrow();
    } finally { await f.close(); }
  });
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
      const row = required(table.get(preview.id));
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
      if (change === 'directory') { await rename(f.directory, `${f.directory}-old`); await mkdir(f.directory); }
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
      const row = required(draft.rows.find(r => r.id === draft.preview?.id));
      expect(row.messageId).toBe(request.messageId);
      await f.ledger.f.kernel.domain.table('external_dispatches').put(row.id, { ...row, access: 'read-only' });
      await expect(f.confirm(required(draft.preview))).rejects.toThrow();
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
          {action:'engines',operation:{op:'list'}})).rejects.toThrow('Owner access required');
        await expect(CapabilitiesRemote.prototype.request.call(receiver as unknown as CapabilitiesRemote,
          {action:'dispatch',bot:alpha,operation:{op:'list'}})).rejects.toThrow('Owner access required');
        await expect(CapabilitiesRemote.prototype.request.call(receiver as unknown as CapabilitiesRemote,
          {action:'dispatchSummary'})).rejects.toThrow('Owner access required');
        await expect(CapabilitiesRemote.prototype.request.call(receiver as unknown as CapabilitiesRemote,
          {action:'dispatchSummary',bot:alpha,id:randomUUID()})).rejects.toThrow('Owner access required');
      }
      expect(request).not.toHaveBeenCalled(); expect(f.start).not.toHaveBeenCalled();
    } finally { await f.close(); }
  });
});

describe('dispatch admission and recovery', () => {
  it('masks an executor on revocation and shutdown without destroying its receipts or exposing legacy data to a new generation', async () => {
    const f = await fixture();
    try {
      const preview = await f.prepare();
      const table = f.ledger.f.kernel.domain.table('external_dispatches');
      const base = { ...required(table.get(preview.id)), state: 'completed' as const, chatId: randomUUID(),
        sentText: 'approved text', output: 'private answer' };
      await table.put(base.id, base);
      const current = { ...base, id: randomUUID(), operationId: randomUUID(), timelineCommandId: 'anchor',
        userText: 'user text', receiptFingerprint: 'selection' };
      await table.put(current.id, current);
      const task = { ...current, id:randomUUID(), chatId:undefined, operationId:undefined, timelineCommandId:undefined, output:'task reply' };
      await table.put(task.id, task);
      const pending = await f.prepare();
      const before = await f.service.request(alpha, { op: 'list', visible: [] });
      expect(before.rows.filter(row => row.output === base.output)).toHaveLength(2);
      f.bot.allowedExecutors = [];
      const revoked = await f.service.request(alpha, { op: 'list', visible: [], known: before.revision });
      expect(revoked.unchanged).not.toBe(true);
      expect(revoked.rows.find(row => row.id === pending.id)?.state).toBe('expired');
      expect(revoked.rows.find(row => row.id === current.id)?.output).toBe(current.output);
      expect(revoked.rows.find(row => row.id === task.id)?.output).toBeUndefined();
      for (const row of revoked.rows.filter(row => !row.chatId)) {
        for (const field of ['output', 'userText', 'sentText', 'receiptFingerprint'] as const) expect(row[field]).toBeUndefined();
      }
      f.bot.allowedExecutors = ['codex'];
      await expect(f.confirm(pending)).rejects.toThrow('conflict');
      f.config.externalDispatch.enabled = false;
      expect((await f.list()).rows.every(row => row.output === undefined && row.sentText === undefined)).toBe(true);
      expect(table.get(current.id)).toMatchObject(current);
      delete f.bot.allowedExecutors;
      const migrated = (await f.list()).rows;
      expect(migrated.find(row => row.id === base.id)?.output).toBe(base.output);
      expect(migrated.find(row => row.id === current.id)?.output).toBeUndefined();
      f.bot.createdAt++;
      await expect(f.list()).rejects.toThrow('conflict');
    } finally { await f.close(); }
  });
  it('distinguishes missing and unsupported Codex packages before any subprocess is started', async () => {
    const f = await fixture();
    try {
      const root = join(f.directory, 'node_modules', '@openai', 'codex');
      await mkdir(root, { recursive: true });
      const manifest = join(root, 'package.json');
      const spawn = vi.fn();
      const runtime = { spawn } as unknown as Parameters<typeof thread.openCodexThread>[1];
      const open = () => thread.openCodexThread(join(f.directory, 'index.js'), runtime, f.directory, undefined, 1000);
      await writeFile(manifest, JSON.stringify({ version: '1.2.3', bin: { codex: 'bin/codex.js' } }));
      await expect(open()).rejects.toMatchObject({ code: 'dsh-bot/codex-unsupported' });
      await writeFile(manifest, JSON.stringify({ version: '0.153.4', bin: { codex: 'bin/codex.js' } }));
      await expect(open()).rejects.toMatchObject({ code: 'dsh-bot/codex-not-installed' });
      expect(spawn).not.toHaveBeenCalled();
    } finally { await f.close(); }
  });
  it.each(['accepted', 'running', 'stopping', 'unknown'] as const)('requires explicit verification for an orphaned %s task', async state => {
    const f = await fixture();
    try {
      const preview = await f.prepare();
      const table = f.ledger.f.kernel.domain.table('external_dispatches');
      const { id } = preview;
      await table.put(id, { ...required(table.get(id)), state, sessionId: 'old', chatId: randomUUID(), output: 'private',
        operationId: randomUUID(), timelineCommandId: 'cmd-old' });
      const page = await f.list();
      expect(page.rows).toEqual([]);
      expect(page.unresolved).toEqual([{ id, directory: f.directory, sessionId: 'old', executor: 'codex', createdAt: required(table.get(id)).createdAt }]);
      const other = await f.prepare();
      await expect(f.confirm(other)).rejects.toThrow('conflict');
      const previous = await f.service.request(alpha, { op: 'list', sessionId: 'old' });
      expect(previous).toMatchObject({ historical: true, online: false, enabled: false, rows: [{ id, state: 'unknown' }] });
      expect(await f.service.historyOwner('old', 'cmd-old')).toEqual(alpha);
      await expect(f.service.historyOwner('clean', 'cmd-old')).rejects.toThrow('not-found');
      await expect(f.service.request(alpha, { op: 'list', sessionId: 'elsewhere' })).rejects.toThrow('not-found');
      await expect(f.service.request(beta, { op: 'resolveUnknown', id })).rejects.toThrow();
      expect(f.product).not.toHaveBeenCalled();
      const released = await f.service.request(alpha, { op: 'resolveUnknown', id });
      expect(released.unresolved).toEqual([]);
      expect(table.get(id)).toMatchObject({ state: 'unknown', resolvedAt: expect.any(Number) });
      expect(f.product).not.toHaveBeenCalled();
      await f.confirm(other);
      await vi.waitFor(() => expect(f.product).toHaveBeenCalledTimes(1));
      await expect(f.service.request(alpha, { op: 'resolveUnknown', id: other.id })).rejects.toThrow('conflict');
    } finally { await f.close(); }
  });
  it('allows cancellation while another Bot is stalled; switching mains must wait until terminal', async () => {
    const f = await fixture();
    let release!: () => void, enter!: () => void;
    const barrier = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { enter = resolve; });
    try {
      const preview = await f.prepare(); await f.confirm(preview);
      await vi.waitFor(async () => expect((await f.list()).rows[0]?.state).toBe('running'));
      const change = vi.fn(async () => f.moveMain());
      await expect(f.service.switchMain(alpha, 'clean', change)).rejects.toThrow('busy');
      expect(change).not.toHaveBeenCalled();
      vi.spyOn(f.registry, 'botSnapshot').mockImplementation(id => id === 'beta' ? { ...f.bot, id, createdAt: 2 } : f.bot);
      vi.spyOn(f.registry, 'get').mockImplementation(async id => {
        if (id === 'beta') { enter(); await barrier; return { ...f.bot, id, createdAt: 2 }; }
        return f.bot;
      });
      const slow = f.service.request(beta, { op: 'list' });
      await started;
      const stopped = f.service.request(alpha, { op: 'cancel', id: preview.id });
      await vi.waitFor(() => expect(f.start.mock.calls[0]?.[0].signal.aborted).toBe(true));
      release(); await slow; await stopped;
      await vi.waitFor(async () => expect((await f.list()).rows[0]?.state).toBe('stopped'));
      await f.service.switchMain(alpha, 'clean', change);
      expect(change).toHaveBeenCalledOnce();
      expect((await f.list()).rows).toEqual([]);
    } finally { release(); await f.close(); }
  });
});

async function chatFixture(flushed = true) {
  const f = await fixture();
  const recordActivity = vi.fn<DshBotRegistry['recordActivity']>(async () => {});
  const emit = vi.fn();
  Object.assign(f.registry, { recordActivity });
  Object.assign(f.ctx, { emit });
  type Result = Awaited<ReturnType<thread.CodexThread['send']>>;
  let finish!: (result: Result) => void;
  const result = new Promise<Result>(resolve => { finish = resolve; });
  const send = vi.fn<thread.CodexThread['send']>(async (_text, signal, beforeSend, notify) => {
    beforeSend();
    notify?.('command');
    signal.addEventListener('abort', () => finish({ state: 'stopped', turnId: 'test-turn', output: '' }));
    return result;
  });
  const threads: { id: string; closed: boolean }[] = [];
  const openThread = vi.spyOn(thread, 'openCodexThread').mockImplementation(async () => {
    const instance = { id: randomUUID(), email: 'mock@example.invalid', model: 'fixture', instructionSources: [],
      closed: false, validate: async () => {}, send, waitForClose() { this.close(); return Promise.resolve(true); }, close() { this.closed = true; } };
    threads.push(instance);
    return instance as unknown as thread.CodexThread;
  });
  const provider = vi.spyOn(DispatchProviders.prototype, 'codexChat').mockReturnValue({
    entry: 'fake-entry', generation: 'fixture:1', source:'bundled', location:'fixture', version: 'test', mode: 'never',
  });
  type Handler = (data: { agent: Agent; signal: AbortSignal; rawInput: string; commandId: string }) => unknown;
  let handler!: Handler;
  const flush = vi.fn(async () => flushed);
  const commands = {
    register(definition: { handler: Handler }) { handler = definition.handler; },
    async execute(agent: Agent, cmd: string, _attachments: unknown, signal: AbortSignal) {
      const commandId = randomUUID();
      return { result: await handler({ agent, signal, rawInput: cmd.slice(cmd.indexOf(' ')), commandId }), commandId };
    },
  };
  const parentCtx = { get: () => commands, commands, sessions: { flush },
    inject: (_: unknown, cb: (ctx: Context) => void) => cb(parentCtx), effect: (func: () => void) => func() } as unknown as Context;
  registerMainChatTimelineCommand(parentCtx);
  Object.assign(f.agent, { ctx: parentCtx });
  Object.assign(f.agent.session, { seq: 1 });
  const open = async (includeInstructions = false, restart?: true) => {
    const base = { sessionId: 'clean', directory: f.directory };
    const inspection = required((await f.service.request(alpha, { op: 'inspectChat', ...base })).inspection);
    const previous = (await f.list()).preference;
    return required((await f.service.request(alpha, { op: 'openChat', ...base, inspectionId: inspection.inspectionId,
      includeInstructions, access: 'workspace-write', expectedAccount: inspection.account, expectedModel: inspection.model,
      expectedBotRevision: f.bot.updatedAt, replaceChatId: previous?.id, restart })).chat);
  };
  return { ...f, open, send, flush, threads, recordActivity, emit, finish: () => finish({ state: 'completed', turnId: 'test-turn', output: 'fixture complete' }),
    async close() {
      finish({ state: 'stopped', turnId: 'test-turn', output: '' });
      try { await f.close(); } finally { openThread.mockRestore(); provider.mockRestore(); }
    } };
}
describe('Codex owner main lifecycle', () => {
  it.each(['inspectChat', 'openChat'] as const)('explains an unattached retained main after reload during %s without starting a thread', async stage => {
    const f = await chatFixture();
    try {
      const request = { sessionId: 'clean', directory: f.directory };
      const checked = stage === 'openChat'
        ? required((await f.service.request(alpha, { op: 'inspectChat', ...request })).inspection)
        : undefined;
      const before = f.threads.length;
      const resolveAgent = vi.fn(async () => ({ agent: f.agent }));
      const get = f.ctx.get.bind(f.ctx);
      Object.assign(f.ctx, { get: (key: Parameters<typeof get>[0]) => key === 'sessionController' ? { resolveAgent } : get(key) });
      // The persisted binding is still valid. Only its old preset's runtime was disposed.
      bindings.delete(f.agent);
      const change = checked
        ? f.service.request(alpha, { op: 'openChat', ...request, inspectionId: checked.inspectionId,
          expectedAccount: checked.account, expectedModel: checked.model, expectedBotRevision: f.bot.updatedAt })
        : f.service.request(alpha, { op: 'inspectChat', ...request });
      await expect(change).rejects.toMatchObject({ code: 'dsh-bot/main-not-attached' });
      expect(resolveAgent).toHaveBeenCalledWith('clean');
      expect(f.threads).toHaveLength(before);
      expect(f.send).not.toHaveBeenCalled();
      expect(bindings.has(f.agent)).toBe(false);
      expect((await f.list()).preference).toBeUndefined();
      // A later native reattachment to the same Bot can use the original session.
      bindings.set(f.agent, alpha);
      expect((await f.open()).id).toBe(f.threads.at(-1)?.id);
    } finally { await f.close(); }
  });

  it.each(['foreign', 'missing', 'replaced', 'moved'] as const)('keeps an unverified %s main unavailable after native resolution', async mode => {
    const f = await chatFixture();
    try {
      bindings.delete(f.agent);
      if (mode === 'foreign') bindings.set(f.agent, beta);
      const resolveAgent = async () => {
        if (mode === 'moved') f.moveMain();
        if (mode === 'missing') return { error: 'missing' };
        return { agent: mode === 'replaced' ? { ...f.agent } : f.agent };
      };
      const get = f.ctx.get.bind(f.ctx);
      Object.assign(f.ctx, { get: (key: Parameters<typeof get>[0]) => key === 'sessionController' ? { resolveAgent } : get(key) });
      await expect(f.service.request(alpha, { op: 'inspectChat', sessionId: 'clean', directory: f.directory }))
        .rejects.toMatchObject({ code: 'dsh-bot/unavailable' });
      expect(f.threads).toHaveLength(0);
      expect(f.send).not.toHaveBeenCalled();
    } finally { await f.close(); }
  });

  it('updates only the accepted main turn with a body-free activity, once per owner operation', async () => {
    const f = await chatFixture();
    try {
      const chat = await f.open();
      const op = { op: 'sendChat', sessionId: 'clean', operationId: randomUUID(), chatId: chat.id, text: 'private fixture' } as const;
      expect(f.recordActivity).not.toHaveBeenCalled();
      const page = await f.service.request(alpha, op);
      await f.service.request(alpha, op);
      const row = required(page.rows.find(v => v.operationId === op.operationId));
      expect(f.recordActivity.mock.calls).toEqual([[{
        sessionId: 'clean', botId: alpha.botId, expectedBotCreatedAt: alpha.botCreatedAt,
        text: '[dsh-bot:chat:codex]', role: 'user', at: row.createdAt,
      }]]);
      expect(f.emit.mock.calls).toEqual([['api-session/activity', 'clean', row.createdAt]]);
      f.finish();
      await vi.waitFor(async () => expect((await f.list()).rows[0]?.state).toBe('completed'));
      expect(f.recordActivity).toHaveBeenCalledOnce();
      expect(f.send).toHaveBeenCalledOnce();
    } finally { await f.close(); }
  });
  it('does not resend a main turn or report a model failure when the activity store is offline', async () => {
    const f = await chatFixture();
    try {
      const chat = await f.open();
      f.recordActivity.mockRejectedValueOnce(new Error('offline'));
      const op = { op: 'sendChat', sessionId: 'clean', operationId: randomUUID(), chatId: chat.id, text: 'private fixture' } as const;
      await f.service.request(alpha, op);
      f.finish();
      await vi.waitFor(async () => expect((await f.service.request(alpha, op)).rows[0]?.state).toBe('completed'));
      expect(f.recordActivity).toHaveBeenCalledOnce();
      expect(f.emit).not.toHaveBeenCalled();
      expect(f.send).toHaveBeenCalledOnce();
    } finally { await f.close(); }
  });
  it('retains terminal command metadata on the matching main receipt only', async () => {
    const f = await chatFixture();
    try {
      const chat = await f.open();
      const commandReceipt = { entries: [{ sequence: 1, status: 'failed' as const, exitCode: 2 }] };
      f.send.mockImplementationOnce(async (_text, _signal, before) => {
        before();
        return { state: 'completed', output: 'text reply', turnId: 'attached', commandReceipt };
      });
      const operationId = randomUUID();
      await f.service.request(alpha, { op: 'sendChat', sessionId: 'clean', operationId, chatId: chat.id, text: 'test' });
      await vi.waitFor(async () => expect((await f.list()).rows.find(r => r.operationId === operationId))
        .toMatchObject({ turnId: 'attached', output: 'text reply', commandReceipt }));
    } finally { await f.close(); }
  });
  it('labels only the selected Bot file sections without copying unrelated settings or file paths', async () => {
    const f = await fixture();
    try {
      const bot = { ...f.bot, persona: { ...f.bot.persona, prefix: 'ROLE_MARKER', suffix: 'PRIVATE_SUFFIX' } };
      const role = dispatchIntro(bot, true, true, false);
      expect(role).toMatch(/SOUL\.md.*\nROLE_MARKER/);
      expect(role).not.toMatch(/AGENTS\.md|Review evidence|PRIVATE_SUFFIX|bot-files\//);
      const work = dispatchIntro(bot, true, false, true);
      expect(work).toMatch(/AGENTS\.md.*\nReview evidence/);
      expect(work).not.toMatch(/SOUL\.md|ROLE_MARKER|PRIVATE_SUFFIX/);
      expect(dispatchIntro(bot, true, false, false)).not.toContain('.md');
    } finally { await f.close(); }
  });
  it('keeps an engine approval valid across replacement of the official task provider', async()=>{
    const f=await chatFixture();
    try {
      const chat=await f.open();
      const preview=required((await f.service.request(alpha,{op:'prepare',chatId:chat.id,sessionId:'clean',
        directory:f.directory,access:'workspace-write',executor:'codex',includeInstructions:false,text:'proof'})).preview);
      f.replace();f.registerAgain();
      await expect(f.prepare()).rejects.toThrow();
      await f.confirm(preview);
      f.finish();
      await vi.waitFor(async()=>expect((await f.list()).rows[0]?.output).toBe('fixture complete'));
      expect(f.start).not.toHaveBeenCalled();
      expect((await f.list()).chat?.id).toBe(chat.id);
    } finally {await f.close();}
  });
  it('uses an owner-bound main chat without a delegation grant and rejects independent tasks', async () => {
    const f = await chatFixture();
    try {
      delete f.bot.allowedExecutors;
      expect((await f.list()).chatAvailable).toBe(true);
      await expect(f.prepare()).rejects.toThrow('unavailable');
      const chat = await f.open();
      const op = { op: 'sendChat', sessionId: 'clean', operationId: randomUUID(), chatId: chat.id, text: 'test' } as const;
      await f.service.request(alpha, op);
      f.finish();
      await vi.waitFor(async () => expect((await f.list()).rows[0]?.output).toBe('fixture complete'));
      f.bot.allowedExecutors = [];
      f.bot.updatedAt++;
      expect((await f.list()).chat?.id).toBe(chat.id);
      await expect(f.prepare()).rejects.toThrow('unavailable');
      await f.service.request(alpha, {op:'closeChat',sessionId:'clean',chatId:chat.id});
      expect((await f.list()).preference).toBeUndefined();
      expect((await f.list()).rows[0]?.output).toBe('fixture complete');
    } finally { await f.close(); }
  });
  it('never starts a turn after an unsuccessful timeline flush, including repeated operation IDs', async () => {
    const f = await chatFixture(false);
    try {
      const chat = await f.open();
      const op = { op: 'sendChat', sessionId: 'clean', operationId: randomUUID(), chatId: chat.id, text: 'test' } as const;
      await expect(f.service.request(alpha, op)).rejects.toThrow('unavailable');
      const page = await f.service.request(alpha, op);
      expect(page.rows[0]?.state).toBe('failed');
      expect(page.rows[0]?.timelineCommandId).toBeUndefined();
      expect(f.flush).toHaveBeenCalledOnce();
      expect(f.send).not.toHaveBeenCalled();
      expect(f.recordActivity).not.toHaveBeenCalled();
    } finally { await f.close(); }
  });
  it('restarts an unchanged thread only after an explicit fresh inspection and replacement', async () => {
    const f = await chatFixture();
    try {
      const chat = await f.open(true);
      await expect(f.service.request(alpha, { op: 'openChat', sessionId: 'clean', directory: chat.directory,
        replaceChatId: chat.id, restart: true })).rejects.toThrow('conflict');
      expect((await f.list()).chat?.id).toBe(chat.id);
      const next = await f.open(true, true);
      expect(next.id).not.toBe(chat.id);
      expect(f.threads.find(t => t.id === chat.id)?.closed).toBe(true);
      expect(f.send).not.toHaveBeenCalled();
    } finally { await f.close(); }
  });
  it('keeps an unchanged active thread across visual edits and rejects oversize instructions during binding', async () => {
    const f = await chatFixture();
    try {
      const first = await f.open(true);
      const repeated = await f.open(true);
      expect(repeated.id).toBe(first.id);
      expect(repeated.remainingTaskChars).toBeLessThan(f.config.externalDispatch.maxTaskChars);
      f.bot.updatedAt++;
      f.bot.avatarColor = 'teal';
      expect((await f.list()).chat?.id).toBe(first.id);
      f.bot.workInstructions = 'x'.repeat(8500);
      f.bot.updatedAt++;
      expect((await f.list()).chat).toBeUndefined();
      expect(f.threads.find(t => t.id === first.id)?.closed).toBe(true);
      await expect(f.open(true)).rejects.toThrow('message-too-large');
      expect(f.send).not.toHaveBeenCalled();
    } finally { await f.close(); }
  });
  it('uses one turn per operation, quotes only a delivered answer, retires the old thread on a successful switch', async () => {
    const f = await chatFixture();
    try {
      const chat = await f.open(true);
      const op = { op: 'sendChat', sessionId: 'clean', operationId: randomUUID(), chatId: chat.id, text: 'test' } as const;
      await Promise.all([f.service.request(alpha, op), f.service.request(alpha, op)]);
      await vi.waitFor(async () => expect((await f.list()).rows[0]).toMatchObject({ state: 'running', progress: 'command' }));
      expect(f.flush).toHaveBeenCalledOnce();
      expect(f.send).toHaveBeenCalledOnce();
      await expect(f.service.switchMain(alpha, 'clean', async () => f.moveMain())).rejects.toThrow('busy');
      f.finish();
      await vi.waitFor(async () => expect((await f.list()).rows[0]?.state).toBe('completed'));
      const page = await f.list();
      expect(page.chat).toMatchObject({ contextSent: true, remainingTaskChars: f.config.externalDispatch.maxTaskChars });
      const row = required(page.rows[0]);
      const reply = { ...op, operationId: randomUUID(), receipt: { id: row.id, excerpt: 'complete' } };
      await expect(f.service.request(alpha, { ...reply, receipt: { id: row.id, excerpt: 'Review evidence' } })).rejects.toThrow('conflict');
      await f.service.request(alpha, reply);
      await vi.waitFor(async () => expect((await f.list()).rows.filter(r => r.state === 'completed')).toHaveLength(2));
      expect(f.send.mock.calls[1]?.[0]).toBe('complete\n\ntest');
      await f.service.switchMain(alpha, 'clean', async () => f.moveMain());
      expect(f.threads.find(t => t.id === chat.id)?.closed).toBe(true);
      expect((await f.list()).rows).toEqual([]);
      const history = await f.service.request(alpha, { op: 'list', sessionId: 'clean' });
      expect(history.chat).toBeUndefined();
      expect(history.preference).toBeUndefined();
      expect(history.engineDefaults).toBeUndefined();
      expect(history.rows).toHaveLength(2);
      expect(history.historical).toBe(true);
      expect(await f.service.historyOwner('clean', row.timelineCommandId)).toEqual(alpha);
      f.bot.createdAt++;
      await expect(f.service.historyOwner('clean', row.timelineCommandId)).rejects.toThrow('not-found');
    } finally { await f.close(); }
  });
});

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('Expected a dispatch result');
  return value;
}

it('binds an approved memory by version, sends it once and keeps the body out of receipts', async () => {
  const f = await chatFixture();
  try {
    Object.assign(f.agent.session, { id: 'clean', surface:{ nodes:[] }, snapshotEvents: () => [] });
    const base = { sessionId:'clean', directory:f.directory };
    const inspected = required((await f.service.request(alpha, { op:'inspectChat', ...base, withContext:true })).inspection);
    const version = required(inspected.context?.memories.find(m => m.text === 'PRIVATE_CANARY_B6B')).key;
    const op = { op:'openChat', ...base, expectedBotRevision:f.bot.updatedAt, expectedAccount:inspected.account,
      expectedModel:inspected.model, inspectionId:inspected.inspectionId, choice:{history:[],memories:[version]} } as const;
    await expect(f.service.request(alpha, { ...op, choice:{history:[],memories:['unknown']} })).rejects.toThrow();
    const chat = required((await f.service.request(alpha, { ...op, choice:{history:[],memories:[version]} })).chat);
    await expect(f.service.request(alpha, { ...op, replaceChatId:chat.id, choice:{history:[],memories:[version]} })).rejects.toThrow('conflict');
    const send = {op:'sendChat', sessionId:'clean', text:'Current question', operationId:randomUUID(), chatId:chat.id} as const;
    await f.service.request(alpha, send);
    await vi.waitFor(() => expect(f.send).toHaveBeenCalledOnce());
    expect(f.send.mock.calls[0]?.[0]).toContain('PRIVATE_CANARY_B6B');
    f.finish();
    await vi.waitFor(async () => expect((await f.list()).rows[0]?.state).toBe('completed'));
    expect(JSON.stringify(await f.list())).not.toContain('PRIVATE_CANARY_B6B');
    await f.service.request(alpha, send);
    expect(f.send).toHaveBeenCalledOnce();
    await f.service.request(alpha, {...send,operationId:randomUUID()});
    await vi.waitFor(() => expect(f.send).toHaveBeenCalledTimes(2));
    expect(f.send.mock.calls[1]?.[0]).toBe('Current question');
  } finally { await f.close(); }
});

it('expires context previews and binds them to the reviewed file access', async () => {
  const f = await chatFixture();
  try {
    Object.assign(f.agent.session, { id: 'clean', surface:{ nodes:[] }, snapshotEvents: () => [] });
    const base = { sessionId:'clean', directory:f.directory };
    const inspect = async () => required((await f.service.request(alpha, { op:'inspectChat', ...base, withContext:true })).inspection);
    const reviewed = await inspect();
    const op = { ...base, expectedBotRevision:f.bot.updatedAt, expectedAccount:reviewed.account,
      expectedModel:reviewed.model, choice:{history:[],memories:[]} };
    await expect(f.service.request(alpha, { ...op, op:'openChat', inspectionId:reviewed.inspectionId,
      access:'workspace-write' })).rejects.toThrow('conflict');
    f.config.memoryGrantTtlMs = 0;
    const expired = await inspect();
    expect(expired.inspectionId).not.toBe(reviewed.inspectionId);
    await expect(f.service.request(alpha, { ...op, op:'openChat', inspectionId:expired.inspectionId })).rejects.toThrow('conflict');
    expect(f.send).not.toHaveBeenCalled();
  } finally { await f.close(); }
});

it('limits group analysis to an enabled member and reviewed read-only directory', async () => {
  const f = await fixture();
  try {
    let enabled = true;
    const get = f.ctx.get.bind(f.ctx);
    Object.assign(f.ctx, { get: (id: Parameters<typeof get>[0]) => id === 'dshBotGroups' ?
      { dispatchDirectory: () => enabled ? f.directory : undefined, allowsReadOnlyDispatch: () => enabled } : get(id) });
    const group = { groupId:'test', groupCreatedAt:1, membershipRevision:1, memberId:'alpha' };
    const op = { op:'prepare',sessionId:'clean',executor:'codex',directory:f.directory,group,includeInstructions:false,
      text:'Analyze the sample',access:'read-only' } as const;
    await expect(f.service.request(alpha,{...op,access:'workspace-write'})).rejects.toThrow();
    const p = required((await f.service.request(alpha,op)).preview);
    expect(p.text).toBe(op.text);
    enabled = false;
    await expect(f.confirm(p)).rejects.toThrow();
    expect(f.start).not.toHaveBeenCalled();
    expect((await f.service.request(alpha,{op:'list',group})).rows).toHaveLength(0);
  } finally { await f.close(); }
});

describe('model-initiated Codex delegation', () => {
  function ask(f: Awaited<ReturnType<typeof fixture>>, messageId: string, signal = new AbortController().signal,
    verbatim = false, access: 'read-only' | 'workspace-write' = 'read-only') {
    return f.service.delegate(alpha, f.agent, { op: 'prepare', executor: 'codex', sessionId: 'clean', directory: f.directory,
      messageId, access, text: 'Review this project', includeInstructions: false }, { signal, validate() {}, verbatim });
  }
  it('suspends only the tool, requires a matching confirmation and returns one receipt to its caller', async () => {
    const f = await fixture();
    try {
      const result = ask(f, 'question');
      const preview = required((await f.list()).toolReview);
      expect(preview.text).toBe('Review this project');
      expect(f.start).not.toHaveBeenCalled();
      await expect(ask(f, 'question')).rejects.toThrow('conflict');
      const confirm = () => f.service.request(alpha, { op: 'confirm', id: preview.id, digest: preview.digest });
      await confirm();
      await expect(confirm()).rejects.toThrow('conflict');
      f.settle({ output: [{ type:'text', text:'Result from Codex' }], stopReason:'completed' });
      await expect(result).resolves.toMatchObject({ id: preview.id, state: 'completed', untrustedCodexOutput: 'Result from Codex' });
      expect(f.start).toHaveBeenCalledOnce();
      expect((await f.list()).toolReview).toBeUndefined();
    } finally { await f.close(); }
  });
  it('cancels an unapproved proposal and blocks stale confirmation', async () => {
    const f = await fixture(), controller = new AbortController();
    try {
      const result = ask(f, 'cancel', controller.signal);
      const preview = required((await f.list()).toolReview);
      controller.abort();
      await expect(result).rejects.toThrow();
      await expect(f.service.request(alpha, { op: 'confirm', id: preview.id, digest: preview.digest })).rejects.toThrow();
      expect(f.start).not.toHaveBeenCalled();
    } finally { await f.close(); }
  });
  it('limits opt-in to unmodified read-only requests, and supports revocation', async () => {
    const f = await fixture();
    try {
      const initial = ask(f, 'one');
      const preview = required((await f.list()).toolReview);
      await f.service.request(alpha, { op: 'confirm', id: preview.id, digest: preview.digest, allowReadOnly: true });
      f.settle({ output: [], stopReason:'completed' });
      await initial;
      await expect(ask(f, 'two', undefined, true)).resolves.toMatchObject({ state: 'completed' });
      for (const [message, verbatim, access] of [['rewrite',false,'read-only'],['edit',true,'workspace-write'],['revoked',true,'read-only']] as const) {
        if (message === 'revoked') await f.service.request(alpha, { op: 'revokeReadOnly', sessionId: 'clean' });
        const task = ask(f, message, undefined, verbatim, access);
        const pending = required((await f.list()).toolReview);
        await f.service.request(alpha, { op: 'cancel', id: pending.id });
        await expect(task).resolves.toMatchObject({ state: 'stopped' });
      }
      expect(f.start).toHaveBeenCalledTimes(2);
    } finally { await f.close(); }
  });
});

async function unifiedFixture(mode: 'dynamic' | 'once' | 'skill' = 'dynamic') {
  const f = await chatFixture();
  try {
    Object.assign(f.agent.session, { id:'clean', surface:{nodes:[]}, snapshotEvents:()=>[] });
    const { alpha: memory, root } = f.ledger.f;
    Object.assign(f.registry, { memoryFor: () => memory });
    Object.assign(f.config, { dataDir: root });
    const folder = join(root,'bots','alpha','skills','check');
    await mkdir(folder, {recursive:true});
    const skill = join(folder,'SKILL.md');
    await writeFile(skill,'Compare evidence against CHECK_173.');
    const report = await memory.save({content:'报告格式 先列预期再列实际 FORMAT77 示例规范'});
    await memory.save({content:'测试命名 test_module_boundary.py NAMING88 示例规范'});
    await memory.save({content:'测试命名 UNSELECTED99'});
    await f.ledger.f.beta.save({content:'测试命名 OTHERBOT'});
    const base = {sessionId:'clean',directory:f.directory};
    const inspection = required((await f.service.request(alpha,{op:'inspectChat',...base,withContext:true})).inspection);
    const context = required(inspection.context);
    expect(JSON.stringify(context)).not.toContain('OTHERBOT');
    const memories = context.memories.filter(m=>/FORMAT77|NAMING88/.test(m.text)).map(m=>m.key);
    expect(memories).toHaveLength(2);
    const chat = required((await f.service.request(alpha,{op:'openChat', ...base, expectedBotRevision:f.bot.updatedAt,
      expectedAccount:inspection.account,expectedModel:inspection.model,inspectionId:inspection.inspectionId,
      includeInstructions:true,choice:{dynamic:true,history:[], memories,
        skills: mode==='skill' ? [required(context.skills?.[0]).key] : [], oneTurn:mode==='once'?true:undefined}})).chat);
    const plan = async (text:string) => {
      const message = { sessionId:'clean',chatId:chat.id, operationId:randomUUID(), text };
      const preview=required((await f.service.request(alpha,{...message,op:'planChat'})).plan);
      return {preview, send:{...message,op:'sendChat' as const,planId:preview.id}};
    };
    return {...f,chat,plan,report,memory,skill};
  } catch(e) {await f.close();throw e;}
}

it('distinguishes selected restricted history from unrelated candidate memories on follow-ups', async () => {
  const f = await chatFixture();
  try {
    Object.assign(f.agent.session, { id:'clean', surface:{nodes:[2,3]}, snapshotEvents:()=>[
      {type:'turn/start', data:{turn:1}},
      {type:'user/message', seq:2, surfaceOp:'append', data:{source:{kind:'user'},content:[{type:'text',text:'Earlier question'}]}},
      {type:'assistant/message', seq:3, surfaceOp:'append', data:{turn:1,message:{content:[{type:'text',text:'Earlier answer'}]}}},
      {type:'turn/end',seq:4,data:{turn:1,reason:{kind:'completed'}}},
    ] });
    await f.ledger.flow.inherit('clean',{readers:[alpha],originTrust:'candidate',restrictions:['no-egress'],sourceVersions:[],grants:[]});
    const base = { sessionId:'clean', directory:f.directory };
    const inspect = required((await f.service.request(alpha,{...base,op:'inspectChat',withContext:true})).inspection);
    const history = [required(inspect.context?.history[0]).key];
    const chat = required((await f.service.request(alpha,{op:'openChat',...base, inspectionId:inspect.inspectionId,
      expectedAccount:inspect.account,expectedModel:inspect.model,expectedBotRevision:f.bot.updatedAt,
      choice:{dynamic:true,history,memories:[]} })).chat);
    expect(chat.restrictedHistory).toBe(true);
    const message = { sessionId:'clean', chatId:chat.id, operationId:randomUUID(), text:'Hello' };
    const first = required((await f.service.request(alpha,{...message,op:'planChat'})).plan);
    expect(first.mode).toBe('confirm');
    expect(first.text).toContain('Earlier answer');
    expect(first.text).toContain('DSH memory service');
    expect(first.text).not.toContain('authorizedMemories');
    await f.service.request(alpha,{...message,op:'sendChat',planId:first.id});
    f.finish();
    await vi.waitFor(async()=>expect((await f.list()).rows[0]?.state).toBe('completed'));
    const next = required((await f.service.request(alpha,{...message,operationId:randomUUID(),op:'planChat',previewOnly:true})).plan);
    expect(next.mode).toBe('continue');
    expect(next.text).not.toContain('Earlier answer');
  } finally { await f.close(); }
});

it('keeps typing private, never arms a send from a draft and leaves the other editor’s confirmation intact', async () => {
  const f = await unifiedFixture();
  try {
    const { send, preview } = await f.plan('报告格式');
    const message = { chatId:f.chat.id, sessionId:'clean', operationId:randomUUID(), text:'hello!' };
    const { plan, rows } = await f.service.request(alpha, { ...message, op:'planChat', previewOnly:true });
    expect(rows).toEqual([]);
    expect(plan).toMatchObject({ mode:'direct', added:0, received:0 });
    expect(preview).toMatchObject({ mode:'confirm', added:1 });
    expect(plan?.text).not.toMatch(/FORMAT77|NAMING88/);
    await expect(f.service.request(alpha, { ...message, op:'sendChat', planId:required(plan).id })).rejects.toThrow();
    expect((await f.list()).rows).toHaveLength(0);
    expect(f.send).not.toHaveBeenCalled();
    await f.service.request(alpha,send);
    f.finish();
    await vi.waitFor(async () => expect((await f.list()).chat?.received).toBe(1));
    const follow = await f.plan('hello!');
    expect(follow.preview).toMatchObject({ mode:'continue', received:1, added:0 });
    expect(JSON.stringify(follow.preview)).not.toContain('FORMAT77');
    const read = { op:'readMaterials' as const, sessionId:'clean', chatId:f.chat.id };
    await expect(f.service.request(alpha,{ ...read, chatId:randomUUID() })).rejects.toThrow();
    const detail = await f.service.request(alpha,read);
    expect(detail.receivedMemories).toEqual([expect.stringContaining('FORMAT77')]);
    expect(JSON.stringify(detail)).not.toMatch(/NAMING88|UNSELECTED99|OTHERBOT/);
    expect(follow.preview.text).toBe('hello!');
    expect(JSON.stringify(await f.list())).not.toContain('FORMAT77');
    await f.service.request(alpha,follow.send);
    await vi.waitFor(() => expect(f.send).toHaveBeenCalledTimes(2));
  } finally { await f.close(); }
});

it.each(['dynamic','once'] as const)('subtracts only selected versions in %s mode and binds omissions to the approved payload', async mode => {
  const f = await unifiedFixture(mode);
  try {
    const message = { chatId:f.chat.id, sessionId:'clean', operationId:randomUUID(), text:'示例规范' };
    if (mode === 'dynamic') {
      expect((await f.plan(message.text)).preview.added).toBe(2);
      Object.assign(f.config.externalDispatch,{ memoryItems:1 });
    }
    const first = required((await f.service.request(alpha,{...message, op:'planChat', previewOnly:true})).plan);
    expect(first.added).toBe(mode === 'once' ? 2 : 1);
    const omit = [required(first.keys?.[0])];
    const removed = required(first.memories?.[0]);
    await expect(f.service.request(alpha, {...message, op:'planChat',omit:['foreign']})).rejects.toThrow();
    const plan = required((await f.service.request(alpha, {...message, op:'planChat',omit})).plan);
    expect(plan.added).toBe(first.added - 1);
    expect(plan.mode).toBe(mode === 'once' ? 'confirm' : 'direct');
    expect(plan.text).not.toContain(removed);
    expect(plan.stamp).not.toBe(first.stamp);
    const send = { ...message, op:'sendChat' as const, planId:plan.id };
    await expect(f.service.request(alpha,send)).rejects.toThrow();
    await f.service.request(alpha,{...send,omit});
    await f.service.request(alpha,{...send,omit});
    await vi.waitFor(() => expect(f.send).toHaveBeenCalledOnce());
    expect(f.send.mock.calls[0]?.[0]).toBe(plan.text);
    f.finish();
    await vi.waitFor(async () => expect((await f.list()).rows[0]?.state).toBe('completed'));
    if (mode === 'dynamic') {
      expect((await f.list()).chat?.received).toBe(0);
      expect((await f.plan(message.text)).preview.memories).toContain(removed);
    }
  } finally { await f.close(); }
});

it('only allows a read-only preview to exceed the remaining question budget', async () => {
  const f = await unifiedFixture();
  try {
    const text = `报告格式${'x'.repeat(950)}`;
    const op = { chatId:f.chat.id, sessionId:'clean', operationId:randomUUID(), text, op:'planChat' as const };
    const { plan } = await f.service.request(alpha, {...op, previewOnly:true});
    expect(required(plan).text.length).toBeGreaterThan(f.config.externalDispatch.maxTaskChars);
    await expect(f.service.request(alpha,op)).rejects.toThrow();
    expect(f.send).not.toHaveBeenCalled();
  } finally { await f.close(); }
});

it('uses approved, relevant deltas and rechecks the exact question and operation before a single send',async()=>{
  const f=await unifiedFixture();
  try {
    const stale=await f.plan('报告格式');
    const {preview,send}=await f.plan('按我的报告格式给个复现用例。');
    expect(preview.text).toContain('FORMAT77');
    expect(preview.text).toContain('Review evidence');
    expect(preview.text).toContain('AGENTS.md');
    expect(preview.text).not.toContain('SOUL.md');
    expect(preview.text.match(/"authorizedMemories":/g)).toHaveLength(1);
    expect(preview.text).not.toContain('"authorizedMemories":[]');
    expect(preview.text).not.toMatch(/NAMING88|UNSELECTED99|OTHERBOT/);
    for(const op of [stale.send,{...send,planId:undefined},{...send,text:'another'},{...send,operationId:randomUUID()}])
      await expect(f.service.request(alpha,op)).rejects.toThrow();
    expect(f.send).not.toHaveBeenCalled();
    await f.service.request(alpha,send);
    await vi.waitFor(()=>expect(f.send).toHaveBeenCalledOnce());
    expect((await f.list()).chat?.contextSent).toBe(false);
    expect(f.send.mock.calls[0]?.[0]).toBe(preview.text);
    f.finish();
    await vi.waitFor(async()=>expect((await f.list()).chat?.received).toBe(1));
    const next=await f.plan('按我的测试命名规则，脚本叫什么？');
    expect(next.preview.text).toContain('NAMING88');
    expect(next.preview.text).not.toMatch(/FORMAT77|UNSELECTED99|OTHERBOT|Review evidence/);
    await f.service.request(alpha,next.send);
    await f.service.request(alpha,next.send);
    await vi.waitFor(async()=>expect((await f.list()).chat?.received).toBe(2));
    expect(f.send).toHaveBeenCalledTimes(2);
    const page=await f.list();
    expect(page.rows[0]).toMatchObject({memoryCount:1,memoryDerived:true,materials:{cumulative:2}});
    expect(JSON.stringify(page)).not.toMatch(/FORMAT77|NAMING88/);
    expect((await f.plan('报告格式')).preview.added).toBe(0);
    const row=required(page.rows[0]);
    const save={op:'rememberChat' as const,id:row.id,sessionId:row.sessionId,epoch:row.memoryEpoch,content:'Edited suggestion'};
    await expect(f.service.request(alpha,{...save,epoch:save.epoch+1})).rejects.toThrow();
    expect((await f.service.request(alpha,save)).savedMemory).toBe(true);
    expect((await f.memory.list()).find(m=>m.content===save.content)?.source).toMatchObject({by:'model',sessionId:'clean'});
  } finally {await f.close();}
});

it('drops changed memory authorizations before sending and retires the old thread',async()=>{
  const f=await unifiedFixture();
  try {
    const {send}=await f.plan('报告格式');
    await f.ledger.f.store.update('alpha',f.report.id,{content:'NEW_FORMAT'});
    await expect(f.service.request(alpha,send)).rejects.toThrow();
    expect(f.send).not.toHaveBeenCalled();
    expect((await f.list()).chat).toBeUndefined();
    await vi.waitFor(()=>expect(f.threads.find(t=>t.id===f.chat.id)?.closed).toBe(true));
  } finally {await f.close();}
});

it('offers a reviewed text skill and rejects an edited SKILL.md before dispatch',async()=>{
  const f=await unifiedFixture('skill');
  try {
    const {send,preview}=await f.plan('unrelated');
    expect(preview.text).toContain('CHECK_173');
    expect(preview.added).toBe(0);
    await writeFile(f.skill,'Changed instructions');
    await expect(f.service.request(alpha,send)).rejects.toThrow();
    expect(f.send).not.toHaveBeenCalled();
  } finally {await f.close();}
});

it('closes a one-turn context even when the Bot preference stays on Codex',async()=>{
  const f=await unifiedFixture('once');
  try {
    const {send,preview}=await f.plan('test');
    expect(preview.added).toBe(2);
    await f.service.request(alpha,send); f.finish();
    await vi.waitFor(async()=>expect((await f.list()).chat).toBeUndefined());
    expect((await f.list()).rows[0]?.state).toBe('completed');
    await vi.waitFor(()=>expect(f.threads.find(t=>t.id===f.chat.id)?.closed).toBe(true));
  } finally {await f.close();}
});

it('never stores an invisible suggestion or widens an old session, and accepts a separate owner note', async () => {
  const f = await unifiedFixture();
  try {
    const { send } = await f.plan('报告格式');
    await f.service.request(alpha, send);
    f.finish();
    await vi.waitFor(async () => expect((await f.list()).rows[0]?.state).toBe('completed'));
    const row = required((await f.list()).rows[0]);
    const save = { op: 'rememberChat' as const, id: row.id, sessionId: row.sessionId, epoch: row.memoryEpoch, content: 'fixture complete' };
    await expect(f.service.request(alpha, { ...save, independent: true })).rejects.toThrow();
    const flow = f.ledger.flow;
    await flow.inherit(row.sessionId, { readers: [], restrictions: ['no-egress'], originTrust: 'candidate', sourceVersions: [], grants: [] });
    const seq = flow.kernel.seq;
    expect((await f.service.request(alpha, save)).memoryRestricted).toBe(true);
    await expect(f.service.request(alpha, { ...save, independent: true })).rejects.toThrow();
    expect(flow.kernel.seq).toBe(seq);
    const manual = { ...save, independent: true as const, content: 'Owner supplied new note' };
    expect((await f.service.request(alpha, manual)).savedMemory).toBe(true);
    expect((await f.service.request(alpha, manual)).savedMemory).toBe(true);
    expect(flow.kernel.seq).toBe(seq + 1);
    expect(flow.label(row.sessionId).readers).toEqual([]);
    expect((await f.memory.list()).find(m => m.content === manual.content)?.source?.by).toBe('user');
    expect((await f.ledger.f.beta.list()).some(m => m.content === manual.content)).toBe(false);
    await flow.inherit(row.sessionId, { readers: [], restrictions: ['revoked'], originTrust: 'candidate', sourceVersions: [], grants: [] });
    await expect(f.service.request(alpha, manual)).rejects.toThrow();
  } finally { await f.close(); }
});

it('restricts an ACP chat to the selected Bot name, projects once and blocks a stale selection',async()=>{
  const f=await chatFixture();
  const id=`acp:${randomUUID()}`,generation=`acp:fixture:${randomUUID()}`;
  const program={file:'/test',stamp:'test',version:'1',valid:()=>true,fingerprint:'abc',stage:async()=>({argv:[],env:{}})};
  const bind=vi.spyOn(AcpDirectory.prototype,'bind').mockResolvedValue(undefined);
  const lookup=vi.spyOn(ProductDirectory.prototype,'get').mockImplementation((engine,option)=>engine==='acp'&&option===generation?{
    engine,model:'fixture',mode:'never',source:'local',location:'Offline',version:'1',generation,entry:program,
    acp:{program,record:{name:'Offline',id,path:'/test',revision:randomUUID(),state:'ready',version:'1',template:'custom',args:[],fingerprint:'abc'}}
  }:undefined);
  const open=vi.spyOn(local,'openAgent').mockImplementation(async()=>({
    id:randomUUID(),email:'Offline',model:'fixture',instructionSources:[],closed:false,
    readLimits:async()=>{throw Error('no limits');},validate:async()=>{},close:()=>{},waitForClose:async()=>true,send:f.send,
  }));
  try{
    Object.assign(f.agent.session,{id:'clean',surface:{nodes:[]},snapshotEvents:()=>[]});
    f.bot.allowedExecutors=[];
    const base={engine:'acp',source:'local',sessionId:'clean',directory:f.directory,option:generation} as const;
    const inspection=required((await f.service.request(alpha,{op:'inspectChat',...base,withContext:true})).inspection);
    expect(inspection.context).toBeUndefined();
    expect(open).not.toHaveBeenCalled();
    const op={op:'openChat' as const,...base,expectedBotRevision:f.bot.updatedAt,expectedAccount:inspection.account,
      expectedModel:inspection.model,inspectionId:inspection.inspectionId,choice:{history:[],memories:[]}};
    for(const patch of [{includeRole:true},{includeInstructions:true},{choice:{history:['h'],memories:[]}},{access:'workspace-write' as const}]){
      await expect(f.service.request(alpha,{...op,...patch})).rejects.toThrow();
    }
    const page=await f.service.request(alpha,op);
    expect(page.preference).toMatchObject({engine:'acp',connectionId:id,engineName:'Offline'});
    expect(f.ledger.f.kernel.domain.table('layout').get('acp-fence')).toMatchObject({acpVersion:1});
    await expect(f.service.request(alpha,op)).rejects.toThrow();
    expect(open).toHaveBeenCalledOnce();
    const chat=required(page.chat);
    const send={op:'sendChat',sessionId:'clean',text:'question',operationId:randomUUID(),chatId:chat.id,engine:'acp'} as const;
    await f.service.request(alpha,send);
    await vi.waitFor(()=>expect(f.send).toHaveBeenCalledOnce());
    expect(f.send.mock.calls[0]?.[0]).toBe(`Your Bot name is ${JSON.stringify(f.bot.name)}.\n\nquestion`);
    f.finish();
    await vi.waitFor(async()=>expect((await f.list()).rows[0]).toMatchObject({executor:'acp',connectionId:id,engineName:'Offline',state:'completed',output:'fixture complete'}));
    await f.service.request(alpha,send);
    expect(f.send).toHaveBeenCalledOnce();
    expect(f.flush).toHaveBeenCalledOnce();
    expect(f.start).not.toHaveBeenCalled();
    lookup.mockReturnValue(undefined);
    expect((await f.list()).chat).toBeUndefined();
    await f.service.request(alpha,{op:'closeChat',sessionId:'clean',chatId:chat.id});
    expect((await f.list()).preference).toBeUndefined();
  }finally{await f.close();open.mockRestore();lookup.mockRestore();bind.mockRestore();}
});

it('requires owner consent and rejects shell or credential arguments for ACP',()=>{
  const spec={name:'fixture',template:'custom',path:'/bin/example',args:['--acp']};
  for(const args of [['-c'],['-efoo'],['sk-example'],['--eval'],['--token'],['sh -c test'],['--key=anything']]){
    expect(acpOperation.safeParse({op:'probe',consent:true,spec:{...spec,args}}).success).toBe(false);
  }
  expect(acpOperation.safeParse({op:'probe',spec}).success).toBe(false);
  expect(acpOperation.safeParse({op:'probe',consent:true,spec}).success).toBe(true);
});

it.each(['opencode','claude-code'] as const)('keeps %s on the original timeline and requires exact approval',async engine=>{
  const f=await chatFixture();
  const lookup=vi.spyOn(ProductDirectory.prototype,'get').mockImplementation(id=>id===engine?{
    engine,model:'fixture',mode:'never',source:'local',location:'fixture',version:'1',generation:'local-test',
    entry:{file:'/test',stamp:'test',version:'1',valid:()=>true},
  }:undefined);
  const open=vi.spyOn(local,'openAgent').mockImplementation(async()=>({
    id:randomUUID(),email:'test-account',model:'fixture',instructionSources:[],closed:false,
    readLimits:async()=>{throw Error('no limits');},validate:async()=>{},close:()=>{},waitForClose:async()=>true,send:f.send,
  }));
  try {
    Object.assign(f.agent.session,{id:'clean',surface:{nodes:[]},snapshotEvents:()=>[]});
    f.bot.allowedExecutors=[];
    const base={engine,source:'local',sessionId:'clean',directory:f.directory} as const;
    const inspected=required((await f.service.request(alpha,{op:'inspectChat',...base,withContext:true})).inspection);
    expect(f.send).not.toHaveBeenCalled();
    const version=required(inspected.context?.memories.find(m=>m.text==='PRIVATE_CANARY_B6B')).key;
    const op={op:'openChat',...base,expectedBotRevision:f.bot.updatedAt,expectedAccount:inspected.account,
      includeInstructions:true,expectedModel:inspected.model,inspectionId:inspected.inspectionId} as const;
    await expect(f.service.request(alpha,op)).rejects.toThrow();
    const page=await f.service.request(alpha,{...op,choice:{history:[],memories:[version]}});
    expect(page.preference?.engine).toBe(engine);
    const chat=required(page.chat);
    const send={op:'sendChat',sessionId:'clean',text:'question',operationId:randomUUID(),chatId:chat.id} as const;
    await expect(f.service.request(alpha,send)).rejects.toThrow('conflict');
    await f.service.request(alpha,{...send,engine});
    await vi.waitFor(()=>expect(f.send).toHaveBeenCalledOnce());
    expect(f.send.mock.calls[0]?.[0]).toContain('Review evidence');
    expect(f.send.mock.calls[0]?.[0]).toContain('PRIVATE_CANARY_B6B');
    f.finish();
    await vi.waitFor(async()=>expect((await f.list()).rows[0]).toMatchObject({executor:engine,state:'completed',output:'fixture complete'}));
    await f.service.request(alpha,{...send,engine});
    expect(f.send).toHaveBeenCalledOnce();
    expect(f.start).not.toHaveBeenCalled();
    expect(f.flush).toHaveBeenCalledOnce();
    expect(JSON.stringify(await f.list())).not.toContain('PRIVATE_CANARY_B6B');
    lookup.mockReturnValue(undefined);
    expect((await f.list()).chat).toBeUndefined();
  } finally {await f.close();open.mockRestore();lookup.mockRestore();}
});

it.each(['qwen','goose'] as const)('closes %s after a profile-only turn and rechecks memory on process replacement',async product=>{
  const f=await chatFixture();
  const generation=randomUUID(), id=`acp:${randomUUID()}`;
  const program={file:'/fixture',stamp:'audit',version:'1',fingerprint:'abc',valid:()=>true,
    stage:async()=>({argv:[],env:{}}),verifiedProduct:product};
  const bind=vi.spyOn(AcpDirectory.prototype,'bind').mockResolvedValue(undefined);
  const lookup=vi.spyOn(ProductDirectory.prototype,'get').mockImplementation((engine,option)=>
    engine==='acp' && option===generation ? {
      engine,model:'fixture',mode:'never',source:'local',location:'test',version:'1',generation,entry:program,
      acp:{program,record:{name:'Audit',id,path:'/test',revision:randomUUID(),state:'auth',version:'1',
        template:product==='qwen'?'qwen':'custom',args:[],fingerprint:'abc'},
        live:{provider:'test-account',product,identity:'fixture',models:['fixture'],valid:()=>true,
          endpoint:'local',variable:'TEST',authorize:()=> 'fixture'}},
    }:undefined);
  const open=vi.spyOn(local,'openAgent').mockImplementation(async()=>({
    id:randomUUID(),email:'test-account',model:'fixture',instructionSources:[],closed:false,
    readLimits:async()=>{throw Error('n/a')},validate:async()=>{},close:()=>{},waitForClose:async()=>true,send:f.send,
  }));
  try {
    Object.assign(f.agent.session,{id:'clean',surface:{nodes:[]},snapshotEvents:()=>[]});
    f.bot.persona={...f.bot.persona,prefix:'ROLE47'}; f.bot.workInstructions='WORK82'; f.bot.allowedExecutors=[];
    f.config.externalDispatch.maxTaskChars=8192;
    const {alpha:memory,root}=f.ledger.f;
    Object.assign(f.registry,{memoryFor:()=>memory}); Object.assign(f.config,{dataDir:root});
    await memory.save({content:'报告格式 核验码 MEM96'});
    await memory.save({content:'报告格式 另一条 HIDDEN99'});
    const base={sessionId:'clean',directory:f.directory,engine:'acp',source:'local',option:generation} as const;
    const first=required((await f.service.request(alpha,{op:'inspectChat',...base,withContext:true})).inspection);
    const once=required((await f.service.request(alpha,{op:'openChat',...base,
      inspectionId:first.inspectionId,expectedAccount:first.account,expectedModel:first.model,
      expectedBotRevision:f.bot.updatedAt,access:'read-only',includeRole:true,includeInstructions:true,
      choice:{history:[],memories:[],dynamic:true,oneTurn:true}})).chat);
    f.send.mockImplementationOnce(async (_text, _signal, before) => {
      before(); return {state:'completed',output:'first',turnId:randomUUID()};
    });
    const single={op:'sendChat' as const,sessionId:'clean',chatId:once.id,engine:'acp' as const,operationId:randomUUID(),text:'profile'};
    await f.service.request(alpha,single);
    await vi.waitFor(async()=>expect((await f.list()).chat).toBeUndefined());
    await expect(f.service.request(alpha,{...single,operationId:randomUUID()})).rejects.toThrow();
    expect(f.send).toHaveBeenCalledTimes(1);
    f.send.mockClear();
    const ins=required((await f.service.request(alpha,{op:'inspectChat',...base,withContext:true})).inspection);
    const m=required(ins.context?.memories.find(m=>m.text.includes('MEM96'))).key;
    const chat=required((await f.service.request(alpha,{op:'openChat',...base,
      inspectionId:ins.inspectionId,expectedAccount:ins.account,expectedModel:ins.model,
      expectedBotRevision:f.bot.updatedAt,access:'read-only',includeRole:true,includeInstructions:true,
      replaceChatId:(await f.list()).preference?.id, choice:{history:[],memories:[m],dynamic:true}})).chat);
    const msg={sessionId:'clean',chatId:chat.id,engine:'acp' as const,operationId:randomUUID(),text:'报告格式'};
    const plan=required((await f.service.request(alpha,{op:'planChat',...msg})).plan);
    expect(plan.mode).toBe('confirm');
    const finishOnce=(state:'stopped'|'completed')=>f.send.mockImplementationOnce(async(_text,_signal,before)=>{
      before(); return {state,output:state==='stopped'?'':'answered',turnId:randomUUID()};
    });
    finishOnce('completed');
    await f.service.request(alpha,{op:'sendChat',...msg,planId:plan.id});
    await vi.waitFor(async()=>expect((await f.list()).chat?.received).toBe(1));
    const row=required((await f.list()).rows[0]);
    expect(row.materials?.verifiedAcp).toBe(true);
    const follow={...msg,text:'普通问题',operationId:randomUUID()};
    const p2=required((await f.service.request(alpha,{op:'planChat',...follow})).plan);
    finishOnce('stopped');
    await f.service.request(alpha,{op:'sendChat',...follow,planId:p2.id});
    await vi.waitFor(async()=>expect((await f.list()).rows[0]?.state).toBe('stopped'));
    const retry={...msg,operationId:randomUUID()};
    const next=required((await f.service.request(alpha,{op:'planChat',...retry})).plan);
    expect(next).toMatchObject({mode:'confirm',received:0,added:1});
    expect(next.text).toMatch(/ROLE47/);expect(next.text).toMatch(/WORK82/);
    expect(next.text).toContain('MEM96');expect(next.text).not.toMatch(/HIDDEN99|answered/);
    await expect(f.service.request(alpha,{op:'sendChat',...retry,planId:plan.id})).rejects.toThrow();
    expect(f.send).toHaveBeenCalledTimes(2);
    const save={op:'rememberChat' as const,id:row.id,sessionId:row.sessionId,epoch:row.memoryEpoch,content:'Reviewed item'};
    expect((await f.service.request(alpha,save)).savedMemory).toBe(true);
    expect((await f.ledger.f.beta.list()).some(m=>m.content===save.content)).toBe(false);
  }finally{await f.close();bind.mockRestore();lookup.mockRestore();open.mockRestore()}
});

describe('Bot engine defaults', () => {
  it('falls back to an existing private home for an idle owner only, without creating a session or a directory', async () => {
    const f = await chatFixture();
    try {
      Object.assign(f.agent.session.header, { parentSession: 'other' });
      const existing = vi.fn(async () => ({ home: f.directory, root: f.ledger.f.root }));
      Object.assign(f.registry, { existingBotDirectories: existing });
      expect((await f.list()).chatDirectory).toBe(f.directory);
      expect(existing).toHaveBeenCalledWith(f.bot);
      const group = { groupId: 'g', groupCreatedAt: 1, membershipRevision: 1, memberId: 'alpha' };
      expect((await f.service.request(alpha, { op: 'list', group })).chatDirectory).toBeUndefined();
      f.config.externalDispatch.enabled = false;
      expect((await f.list()).chatDirectory).toBeUndefined();
      f.config.externalDispatch.enabled = true;
      f.bot.defaultCwd = join(f.directory, 'custom');
      expect((await f.list()).chatDirectory).toBeUndefined();
      expect(existing).toHaveBeenCalledOnce();
      expect(thread.openCodexThread).not.toHaveBeenCalled();
    } finally { await f.close(); }
  });

  it('prefills from a pre-upgrade completed main turn only for this Bot, session, epoch and matching engine', async () => {
    const f = await chatFixture();
    try {
      Object.assign(f.agent.session, { id: 'clean', surface: { nodes: [] }, snapshotEvents: () => [] });
      const { domain, epoch } = f.ledger.f.kernel;
      const table = domain.table('external_dispatches');
      const row = {
        bot: alpha, sessionId: 'clean', memoryEpoch: epoch, id: randomUUID(), chatId: randomUUID(), operationId: randomUUID(),
        timelineCommandId: 'test', digest: '0'.repeat(64), createdAt: 1, directory: f.directory, state: 'completed' as const,
        executor: 'codex' as const, generation: 'fixture:1', engineModel: 'fixture',
      };
      const op = { op: 'inspectChat', source: 'bundled', sessionId: 'clean', directory: f.directory,
        useSavedModel: true, withContext: true } as const;
      const group = { groupId: 'g', groupCreatedAt: 1, membershipRevision: 1, memberId: 'alpha' };
      for (const patch of [{ memoryEpoch: epoch + 1 }, { chatId: undefined }, { operationId: undefined }, { group },
        { sessionId: 'other' }, { state: 'failed' as const }, { generation: 'changed' }, { timelineCommandId: undefined },
        { bot: { ...alpha, botCreatedAt: alpha.botCreatedAt + 1 } }]) {
        await table.put(row.id, { ...row, ...patch });
        expect((await f.list()).engineDefaults).toBeUndefined();
        await expect(f.service.request(alpha, op)).rejects.toThrow('conflict');
      }
      expect(thread.openCodexThread).not.toHaveBeenCalled();
      await table.put(row.id, row);
      const page = await f.list();
      expect(page.engineDefaults).toEqual({ directory: f.directory,
        choices: [{ engine: 'codex', source: 'bundled', model: 'fixture', option: 'fixture:1' }] });
      expect(page.preference).toBeUndefined();
      await f.service.request(alpha, op);
      expect(vi.mocked(thread.openCodexThread).mock.calls.at(-1)?.[3]).toBe('fixture');
      expect([...domain.table('external_engine_defaults').keys()]).toHaveLength(0);
      expect(f.send).not.toHaveBeenCalled();
      // A pre-upgrade binding can remain after the process exited. Retiring it
      // must not replace the verified model with an empty value.
      await domain.table('external_main_chats').put('clean', {
        bot: alpha, id: row.chatId, engine: row.executor, directory: f.directory, source: 'bundled', runtimeFingerprint: row.generation,
      });
      const closed = await f.service.request(alpha, { op: 'closeChat', sessionId: 'clean', chatId: row.chatId });
      expect(closed.preference).toBeUndefined();
      expect(closed.engineDefaults).toEqual(page.engineDefaults);
      await table.delete(row.id);
      expect((await f.list()).engineDefaults).toEqual(page.engineDefaults);
    } finally { await f.close(); }
  });

  it('retains two confirmed choices through DSH and cold storage, with no active engine or grants', async () => {
    const f = await chatFixture();
    const lookup = vi.spyOn(ProductDirectory.prototype, 'get').mockImplementation(engine => engine === 'claude-code' ? {
      engine, model: 'sonnet', mode: 'never', source: 'local', location: 'fixture', version: '1', generation: 'api-sonnet',
      profile: { auth: 'api', identity: 'private-api-identity', key: () => 'never-persist', valid: () => true },
      entry: { file: '/test', stamp: 'test', version: '1', valid: () => true },
    } : undefined);
    const localOpen = vi.spyOn(local, 'openAgent').mockImplementation(async () => ({
      id: randomUUID(), email: 'private-account', model: 'sonnet', instructionSources: [], closed: false,
      readLimits: async () => { throw Error('no limits'); }, validate: async () => {}, close: () => {},
      waitForClose: async () => true, send: f.send,
    }));
    try {
      Object.assign(f.agent.session, { id: 'clean', surface: { nodes: [] }, snapshotEvents: () => [] });
      const first = await f.open(true);
      const next = join(f.directory, 'chosen');
      await mkdir(next);
      const base = { sessionId: 'clean', directory: next, engine: 'claude-code', option: 'api-sonnet', source: 'local' } as const;
      const preview = required((await f.service.request(alpha, { ...base, op: 'inspectChat', withContext: true })).inspection);
      const op = {
        ...base, op: 'openChat' as const, inspectionId: preview.inspectionId, expectedAccount: preview.account, expectedModel: preview.model,
        expectedBotRevision: f.bot.updatedAt, replaceChatId: first.id, choice: { history: [], memories: [] },
      };
      await expect(f.service.request(alpha, { ...op, expectedModel: 'wrong' })).rejects.toThrow('conflict');
      expect((await f.list()).engineDefaults?.directory).toBe(first.directory);
      const second = await f.service.request(alpha, op);
      expect(second.preference?.engine).toBe('claude-code');
      const closed = await f.service.request(alpha, { op: 'closeChat', sessionId: 'clean', chatId: required(second.chat).id });
      expect(closed.preference).toBeUndefined();
      expect(closed.chat).toBeUndefined();
      expect(closed.engineDefaults).toEqual({
        directory: required(second.chat).directory,
        choices: [
          { engine: 'claude-code', source: 'local', option: 'api-sonnet', auth: 'api', model: 'sonnet' },
          { engine: 'codex', source: 'bundled', option: 'fixture:1', model: 'fixture' },
        ],
      });
      expect(JSON.stringify(closed.engineDefaults)).not.toMatch(/account|private|approve|write|memory|history|include|binding/i);
      expect(f.start).not.toHaveBeenCalled();
      expect(f.send).not.toHaveBeenCalled();
      await f.service.close();
      await f.ledger.reopen();
      const rows = [...f.ledger.f.kernel.domain.table('external_engine_defaults').entries()];
      expect(rows).toHaveLength(1);
      expect(rows[0]?.[1].bot).toEqual(alpha);
      expect(rows[0]?.[1].directory).toEqual(closed.engineDefaults?.directory);
      expect(rows[0]?.[1].choices).toEqual(closed.engineDefaults?.choices);
      expect(JSON.stringify(rows)).not.toMatch(/@example|private-account|never-persist|private-api-identity|workspace-write|PRIVATE_CANARY/);
      expect([...f.ledger.f.kernel.domain.table('external_main_chats').entries()]).toEqual([]);
    } finally { await f.close(); localOpen.mockRestore(); lookup.mockRestore(); }
  });

  it('passes the saved Codex model only to the checked executable and detects account changes', async () => {
    const f = await chatFixture();
    try {
      Object.assign(f.agent.session, { id: 'clean', surface: { nodes: [] }, snapshotEvents: () => [] });
      const first = await f.open();
      await f.service.request(alpha, { op: 'closeChat', sessionId: 'clean', chatId: first.id });
      const op = { op: 'inspectChat', source: 'bundled', sessionId: 'clean', directory: f.directory,
        useSavedModel: true, withContext: true } as const;
      const threadOpen = vi.mocked(thread.openCodexThread);
      const prior = required(threadOpen.getMockImplementation());
      threadOpen.mockImplementationOnce(async (...args) => Object.assign(await prior(...args), { email: 'different@example.invalid' }));
      const changed = required((await f.service.request(alpha, op)).inspection);
      expect(threadOpen.mock.calls.at(-1)?.[3]).toBe('fixture');
      expect(changed.accountChanged).toBe(true);
      await expect(f.service.request(alpha, { ...op, op: 'openChat', expectedAccount: changed.account, expectedModel: changed.model,
        inspectionId: changed.inspectionId, expectedBotRevision: f.bot.updatedAt, choice: { history: [], memories: [] } })).rejects.toThrow('conflict');
      const provider = vi.mocked(DispatchProviders.prototype.codexChat);
      const original = required(provider('bundled'));
      const count = threadOpen.mock.calls.length;
      for (const runtime of [{ ...original, generation: 'new' }, { ...original, source: 'local' as const }, { ...original, model: 'pinned' }]) {
        provider.mockReturnValue(runtime);
        expect((await f.list()).engineDefaults?.choices[0]?.model).toBeUndefined();
        await expect(f.service.request(alpha, op)).rejects.toThrow('conflict');
      }
      await expect(f.service.request(alpha, { ...op, engine: 'claude-code' })).rejects.toThrow('invalid');
      expect(threadOpen.mock.calls.length).toBe(count);
      expect((await f.list()).preference).toBeUndefined();
      expect(f.send).not.toHaveBeenCalled();
    } finally { await f.close(); }
  });

  it('imports the last active pre-upgrade binding only for its Bot generation, excluding disabled and group views', async () => {
    const f = await chatFixture();
    try {
      const chat = await f.open();
      const table = f.ledger.f.kernel.domain.table('external_engine_defaults');
      for (const key of table.keys()) await table.delete(key);
      expect((await f.list()).engineDefaults).toBeUndefined();
      const closed = await f.service.request(alpha, { op: 'closeChat', sessionId: 'clean', chatId: chat.id });
      expect(closed.engineDefaults?.choices[0]).toMatchObject({ engine: 'codex', source: 'bundled', model: 'fixture' });
      f.config.externalDispatch.enabled = false;
      expect((await f.list()).engineDefaults).toBeUndefined();
      f.config.externalDispatch.enabled = true;
      const group = { groupId: 'g', groupCreatedAt: 1, membershipRevision: 1, memberId: 'alpha' };
      expect((await f.service.request(alpha, { op: 'list', group })).engineDefaults).toBeUndefined();
      f.bot.createdAt++;
      expect((await f.service.request({ ...alpha, botCreatedAt: f.bot.createdAt }, { op: 'list' })).engineDefaults).toBeUndefined();
    } finally { await f.close(); }
  });
});
