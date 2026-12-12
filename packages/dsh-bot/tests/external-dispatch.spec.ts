import { randomUUID } from 'node:crypto';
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
      const base = { ...table.get(preview.id)!, state: 'completed' as const, chatId: randomUUID(),
        sentText: 'approved text', output: 'private answer' };
      await table.put(base.id, base);
      const current = { ...base, id: randomUUID(), operationId: randomUUID(), timelineCommandId: 'anchor',
        userText: 'user text', receiptFingerprint: 'selection' };
      await table.put(current.id, current);
      const pending = await f.prepare();
      const before = await f.service.request(alpha, { op: 'list', visible: [] });
      expect(before.rows.filter(row => row.output === base.output)).toHaveLength(2);
      f.bot.allowedExecutors = [];
      const revoked = await f.service.request(alpha, { op: 'list', visible: [], known: before.revision });
      expect(revoked.unchanged).not.toBe(true);
      expect(revoked.rows.find(row => row.id === pending.id)?.state).toBe('expired');
      for (const row of revoked.rows) {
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
      await table.put(id, { ...table.get(id)!, state, sessionId: 'old', chatId: randomUUID(), output: 'private',
        operationId: randomUUID(), timelineCommandId: 'cmd-old' });
      const page = await f.list();
      expect(page.rows).toEqual([]);
      expect(page.unresolved).toEqual([{ id, directory: f.directory, sessionId: 'old', executor: 'codex', createdAt: table.get(id)!.createdAt }]);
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
      closed: false, validate: async () => {}, send, close() { this.closed = true; } };
    threads.push(instance);
    return instance as unknown as thread.CodexThread;
  });
  const provider = vi.spyOn(DispatchProviders.prototype, 'codexChat').mockReturnValue({
    entry: 'fake-entry', generation: 'fixture:1', provider: f.native.getProvider('codex')!, version: 'test', mode: 'never',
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
    const inspection = (await f.service.request(alpha, { op: 'inspectChat', ...base })).inspection!;
    const previous = (await f.list()).preference;
    return (await f.service.request(alpha, { op: 'openChat', ...base, inspectionId: inspection.inspectionId,
      includeInstructions, access: 'workspace-write', expectedAccount: inspection.account, expectedModel: inspection.model,
      expectedBotRevision: f.bot.updatedAt, replaceChatId: previous?.id, restart })).chat!;
  };
  return { ...f, open, send, flush, threads, finish: () => finish({ state: 'completed', turnId: 'test-turn', output: 'fixture complete' }),
    async close() {
      finish({ state: 'stopped', turnId: 'test-turn', output: '' });
      try { await f.close(); } finally { openThread.mockRestore(); provider.mockRestore(); }
    } };
}
describe('Codex owner main lifecycle', () => {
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
      const row = page.rows[0]!;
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
      expect(history.rows).toHaveLength(2);
      expect(history.historical).toBe(true);
      expect(await f.service.historyOwner('clean', row.timelineCommandId)).toEqual(alpha);
      f.bot.createdAt++;
      await expect(f.service.historyOwner('clean', row.timelineCommandId)).rejects.toThrow('not-found');
    } finally { await f.close(); }
  });
});
