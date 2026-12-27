import { GROUPS_REMOTE, groupsSpec } from '../src/shared/groups-contract.js';
import { GROUP_ROOT_PRESET } from '../src/shared/groups.js';
import { memoryResultCases } from './fixtures/memory-result-cases.js';
import { createRequire } from 'node:module';
import { Context } from '@deepseek-ai/cordis';
import * as Gateway from '@deepseek-ai/dsh-api-gateway/client';
import { type ConnectionHandle, installConnection } from '@deepseek-ai/dsh-client-connection/client';
import { RemoteError, remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol';
import type { RemoteResult, RemoteStreamHandle, TypertRemoteNamespaceMap } from '@deepseek-ai/dsh-typert-protocol';
import TypertRegistry from '@deepseek-ai/dsh-typert-registry';
import { describe, expect, expectTypeOf, it } from 'vitest';
import type { DshBotRegistry } from '../src/host/registry.js';
import type { DshBotMemoryRemote } from '../src/host/memory/remote.js';
import type { DshBotActivityRemote } from '../src/host/activity/remote.js';
import { DshBotError } from '../src/host/errors.js';
import {
  type CatalogInfo, type BotStatus, type DshBotMethods, type DshBotMemoryMethods,
  type DshBotMemoryRemoteMethods, type DshBotRemoteMethods, dshBotRemoteSpec,
  type DshBotActivityMethods, type DshBotActivityRemoteMethods, type BotChange,
} from '../src/shared/remote-contract.js';
import { type BotRecord, type BotRemoveOptions, botCreateSchema, botSchema, memorySchema } from '../src/shared/schema.js';
import TYPERT from '../src/typert.host.js';
import TYPERT_REMOTE from '../src/typert.remote-client.js';
import { createActivityCatalog, type ActivityCatalog } from '../src/client/activity-state.js';

const require = createRequire(import.meta.url);
const record = botSchema.parse({
  ...botCreateSchema.parse({ id: 'test-bot', name: '测试 Bot' }),
  createdAt: 1, updatedAt: 1, schemaVersion: 1,
});
const memory = memorySchema.parse({
  id: 'memory-1', botId: 'test-bot', content: 'Prefer concise text', kind: 'preference', tags: [], pinned: true,
  source: { by: 'user', at: 1 }, createdAt: 1, updatedAt: 1,
});
describe('single-source Remote contract', () => {
  it('loads activity from a plugin scope through real Gateway result decoding and rejects storage fields on the wire', async () => {
    const ctx = new Context();
    const row = { sessionId: 'session-1', botId: 'test-bot', lastMessage: { role: 'assistant', preview: 'Reply', at: 1 }, updatedAt: 1, unread: true };
    let invalid = false;
    let catalog: ActivityCatalog | undefined;
    try {
      new TypertRegistry(ctx);
      installConnection(ctx, { interactions: 'none', transport: { async fetch(_input, init) {
        const { rpcId } = JSON.parse(String(init.body));
        return Response.json({ type: 'server-response', rpcId, result: { ok: true, value: {
          sessions: [{ ...row, ...(invalid ? { lastEventSeq: 3 } : {}) }], bots: [],
        } } });
      } } });
      await ctx.plugin(Gateway).await();
      await ctx.effect(() => ctx.remote.$mount(TYPERT_REMOTE));
      await ctx.plugin({ inject: ['remote'], apply(owner: Context) { catalog = createActivityCatalog(owner); } }).await();
      if (!catalog) throw new Error('Missing production catalog');
      await catalog.refresh();
      expect(catalog.getSnapshot().error).toBeUndefined();
      expect(catalog.getSnapshot().sessions).toEqual([row]);
      invalid = true;
      await catalog.refresh();
      expect(catalog.getSnapshot().error).toBeDefined();
      expect(catalog.getSnapshot().sessions).toEqual([row]);
      for (const method of ['list', 'markRead']) {
        const result = TYPERT_REMOTE.descriptors.find((descriptor) => descriptor.namespace === 'dshBot.activity' && descriptor.method === method)?.result;
        if (result?.mode !== 'strict' || !result.encode || !result.decode) throw new Error('Missing activity wire validation');
        const valid = method === 'list' ? { sessions: [row], bots: [] } : row;
        const bad = method === 'list' ? { sessions: [{ ...row, lastEventSeq: 3 }], bots: [] } : { ...row, lastEventSeq: 3 };
        expect(result.decode(JSON.parse(JSON.stringify(result.encode(valid, () => null))))).toEqual(valid);
        expect(() => result.encode?.(bad, () => null)).toThrow();
        expect(() => result.decode?.(bad)).toThrow();
      }
    } finally { await ctx.fiber.dispose(); }
  });
  it.each([
    new DshBotError('bot/not-found', 'Missing Bot'),
    new RemoteError('bot/home-removal-review', 'Review the private directory before deleting it.',
      { path: '/profile/dsh-bot/bots/test-bot/home', token: 'a'.repeat(64) }),
    new RemoteError('bot/home-cleanup-failed', 'Cleanup incomplete', { recoveryPath: '/profile/retained-files' }),
    new DshBotError('bot/session-removal-blocked', 'Cannot remove the native main session.'),
    new DshBotError('bot/session-cleanup-failed', 'Bot deleted, session cleanup incomplete.'),
  ])('preserves $code details through the published Connection JSON response parser', async error => {
    const ctx = new Context();
    let omitDetails = false;
    try {
      expect(remoteErrorOf(error)).toMatchObject({ code: error.code, details: error.details });
      installConnection(ctx, {
        interactions: 'none',
        transport: {
          async fetch(_input, init) {
            const { rpcId } = JSON.parse(String(init.body));
            return Response.json({
              type: 'server-response', rpcId,
              result: { ok: false, error: {
                code: error.code, message: error.message,
                details: omitDetails ? undefined : error.details,
              } },
            });
          },
        },
      });
      const connection = ctx.get('connection') as ConnectionHandle;
      await expect(connection.rpc.call('/api', 'dshBot/delete', { args: { id: 'test-bot' } }))
        .resolves.toEqual({ ok: false, error: { code: error.code, message: error.message, details: error.details } });
      omitDetails = true;
      await expect(connection.rpc.call('/api', 'dshBot/delete', { args: { id: 'test-bot' } }))
        .rejects.toThrow('invalid server-response failure');
    } finally { await ctx.fiber.dispose(); }
  });
  it('mounts the real published Gateway namespace and observes its explicit optional-argument convention', async () => {
    const ctx = new Context();
    const calls: { endpoint: string; payload: unknown }[] = [];
    try {
      new TypertRegistry(ctx);
      // Only the carrier is doubled; namespace reservation, mounting, invocation
      // arity and unmounting run through the published Gateway implementation.
      ctx.provide('connection', {
        interactions: 'none',
        rpc: {
          open() { throw new Error('Unary methods must not open a stream'); },
          async call(_path: string, endpoint: string, payload: unknown) {
            calls.push({ endpoint, payload });
            return { ok: true, value: undefined };
          },
        },
      } as unknown as ConnectionHandle);
      const gateway = ctx.plugin(Gateway);
      await gateway.await();
      expect(ctx.get('remote.dshBot')).toBeUndefined();
      const unmount = await ctx.effect(() => ctx.remote.$mount(TYPERT_REMOTE));
      expect(ctx.get('remote.dshBot')).toBeDefined();
      await expect(ctx.remote.dshBot.delete('test-bot', undefined)).resolves.toEqual({ ok: true, value: undefined });
      expect(calls).toEqual([{ endpoint: 'dshBot/delete', payload: { args: { id: 'test-bot' } } }]);
      expect(ctx.get('remote.dshBot.memory')).toBeDefined();
      await ctx.remote.dshBot.memory.list('test-bot', { limit: 50 });
      await ctx.remote.dshBot.memory.search('test-bot', { query: 'concise' });
      await ctx.remote.dshBot.memory.save('test-bot', { content: 'Prefer concise text' });
      await ctx.remote.dshBot.memory.update('test-bot', 'memory-1', { pinned: false });
      await ctx.remote.dshBot.memory.delete('test-bot', 'memory-1');
      await ctx.remote.dshBot.memory.count('test-bot');
      expect(calls.slice(1)).toEqual([
        { endpoint: 'dshBot.memory/list', payload: { args: { botId: 'test-bot', options: { limit: 50 } } } },
        { endpoint: 'dshBot.memory/search', payload: { args: { botId: 'test-bot', input: { query: 'concise' } } } },
        { endpoint: 'dshBot.memory/save', payload: { args: { botId: 'test-bot', input: { content: 'Prefer concise text' } } } },
        { endpoint: 'dshBot.memory/update', payload: { args: { botId: 'test-bot', id: 'memory-1', patch: { pinned: false } } } },
        { endpoint: 'dshBot.memory/delete', payload: { args: { botId: 'test-bot', id: 'memory-1' } } },
        { endpoint: 'dshBot.memory/count', payload: { args: { botId: 'test-bot' } } },
      ]);
      expect(ctx.get('remote.dshBot.activity')).toBeDefined();
      await ctx.remote.dshBot.activity.list();
      await ctx.remote.dshBot.activity.markRead('session-1');
      expect(calls.slice(-2)).toEqual([
        { endpoint: 'dshBot.activity/list', payload: { args: {} } },
        { endpoint: 'dshBot.activity/markRead', payload: { args: { sessionId: 'session-1' } } },
      ]);
      await expect(Reflect.apply(ctx.remote.dshBot.delete, ctx.remote.dshBot, ['test-bot']))
        .rejects.toThrow('expected 2 argument(s), got 1');
      await unmount();
      expect(ctx.get('remote.dshBot')).toBeUndefined();
      expect(ctx.get('remote.dshBot.memory')).toBeUndefined();
      expect(ctx.get('remote.dshBot.activity')).toBeUndefined();
    } finally { await ctx.fiber.dispose(); }
  });
  it('matches all Host and Client method signatures at compile time', () => {
    expectTypeOf<DshBotRegistry['watch']>().toEqualTypeOf<DshBotMethods['watch']>();
    expectTypeOf<DshBotRemoteMethods['watch']>().toEqualTypeOf<(signal?: AbortSignal) => RemoteStreamHandle<BotChange, never>>();
    expectTypeOf<DshBotActivityRemote['list']>().toEqualTypeOf<DshBotActivityMethods['list']>();
    expectTypeOf<DshBotActivityRemote['markRead']>().toEqualTypeOf<DshBotActivityMethods['markRead']>();
    expectTypeOf<TypertRemoteNamespaceMap['dshBot.activity']>().toEqualTypeOf<DshBotActivityRemoteMethods>();
    expectTypeOf<DshBotRemoteMethods['activity']>().toEqualTypeOf<DshBotActivityRemoteMethods>();
    expectTypeOf<DshBotRegistry['catalogInfo']>().toEqualTypeOf<DshBotMethods['catalogInfo']>();
    expectTypeOf<DshBotRemoteMethods['catalogInfo']>().toEqualTypeOf<() => Promise<RemoteResult<CatalogInfo>>>();
    expectTypeOf<DshBotRegistry['status']>().toEqualTypeOf<DshBotMethods['status']>();
    expectTypeOf<DshBotRemoteMethods['status']>().toEqualTypeOf<() => Promise<RemoteResult<BotStatus[]>>>();
    expectTypeOf<DshBotRegistry['list']>().toEqualTypeOf<DshBotMethods['list']>();
    expectTypeOf<DshBotRegistry['get']>().toEqualTypeOf<DshBotMethods['get']>();
    expectTypeOf<DshBotRegistry['openConversation']>().toEqualTypeOf<DshBotMethods['openConversation']>();
    expectTypeOf<DshBotRegistry['openConversationExact']>().toEqualTypeOf<DshBotMethods['openConversationExact']>();
    expectTypeOf<DshBotRegistry['resolveWorkspaceBlank']>().toEqualTypeOf<DshBotMethods['resolveWorkspaceBlank']>();
    expectTypeOf<DshBotRegistry['ensureHome']>().toEqualTypeOf<DshBotMethods['ensureHome']>();
    expectTypeOf<DshBotRemoteMethods['ensureHome']>().toEqualTypeOf<(botId: string) => Promise<RemoteResult<{ path: string }>>>();
    expectTypeOf<DshBotRegistry['ensureBotsWorkspace']>().toEqualTypeOf<DshBotMethods['ensureBotsWorkspace']>();
    expectTypeOf<DshBotRemoteMethods['ensureBotsWorkspace']>().toEqualTypeOf<() => Promise<RemoteResult<{ workspaceId: string; path: string }>>>();
    expectTypeOf<DshBotRegistry['create']>().toEqualTypeOf<DshBotMethods['create']>();
    expectTypeOf<DshBotRegistry['update']>().toEqualTypeOf<DshBotMethods['update']>();
    expectTypeOf<DshBotRegistry['duplicate']>().toEqualTypeOf<DshBotMethods['duplicate']>();
    expectTypeOf<DshBotRegistry['remove']>().toEqualTypeOf<DshBotMethods['remove']>();
    expectTypeOf<DshBotMemoryRemote['list']>().toEqualTypeOf<DshBotMemoryMethods['list']>();
    expectTypeOf<DshBotMemoryRemote['search']>().toEqualTypeOf<DshBotMemoryMethods['search']>();
    expectTypeOf<DshBotMemoryRemote['save']>().toEqualTypeOf<DshBotMemoryMethods['save']>();
    expectTypeOf<DshBotMemoryRemote['update']>().toEqualTypeOf<DshBotMemoryMethods['update']>();
    expectTypeOf<DshBotMemoryRemote['remove']>().toEqualTypeOf<DshBotMemoryMethods['remove']>();
    expectTypeOf<DshBotMemoryRemote['count']>().toEqualTypeOf<DshBotMemoryMethods['count']>();
    expectTypeOf<TypertRemoteNamespaceMap['dshBot.memory']>().toEqualTypeOf<DshBotMemoryRemoteMethods>();
    expectTypeOf<DshBotRemoteMethods['memory']>().toEqualTypeOf<DshBotMemoryRemoteMethods>();
    expectTypeOf<TypertRemoteNamespaceMap['dshBot']>().toEqualTypeOf<DshBotRemoteMethods>();
    expectTypeOf<DshBotRemoteMethods['get']>().toEqualTypeOf<(id: string) => Promise<RemoteResult<BotRecord>>>();
    expectTypeOf<DshBotRemoteMethods['delete']>()
      .toEqualTypeOf<(id: string, options: BotRemoveOptions | undefined) => Promise<RemoteResult<void>>>();
    expectTypeOf<keyof DshBotRemoteMethods>()
      .toEqualTypeOf<'installBuiltin' | 'workStatus' | 'teamUsage' | 'watch' | 'list' | 'status' | 'catalogInfo' | 'get' | 'openConversation' | 'openConversationExact' | 'resolveWorkspaceBlank' | 'ensureHome' | 'ensureBotsWorkspace'
        | 'create' | 'createForChat' | 'startOnboarding' | 'retryOnboarding' | 'onboardingStatus' | 'update' | 'dismissUnsavedRole' | 'duplicate' | 'delete' | 'memory' | 'activity'>();
    expectTypeOf<DshBotRemoteMethods['dismissUnsavedRole']>().toEqualTypeOf<(id: string, at: number) => Promise<RemoteResult<boolean>>>();
    expectTypeOf<keyof DshBotMemoryRemoteMethods>().toEqualTypeOf<'list' | 'search' | 'save' | 'update' | 'delete' | 'count'
      | 'consolidationStatus' | 'consolidate' | 'decideConsolidation' | 'autoShareStatus' | 'setAutoShare' | 'query' | 'changes' | 'restore' | 'createManaged' | 'revise' | 'confirm' | 'resolve' | 'previewContribution' | 'previewShared'
      | 'removalScope' | 'quarantineCount' | 'previewForget' | 'chooseForget' | 'cleanupStatuses' | 'retryCleanup' | 'rootInstructions'>();
  });
  it('shares all strict descriptors between Host and Client exports', () => {
    expect(require.resolve('dsh-botgroup/host-contract')).toMatch(/lib\/typert\.host\.js$/);
    // The Host owns registration in ctx.effect. ./typert would also be picked
    // up by the DSH typert-loader, causing a startup-order-dependent duplicate.
    expect(() => require.resolve('dsh-botgroup/typert')).toThrow();
    expect(require.resolve('dsh-botgroup/remote')).toMatch(/lib\/typert\.remote-client\.js$/);
    expect(TYPERT.invocations).toBe(TYPERT_REMOTE.descriptors);
    expect(TYPERT.invocations).toHaveLength(51);
    expect(TYPERT.invocations.map((entry) => `${entry.namespace}/${entry.method}`))
      .toEqual(Object.keys(dshBotRemoteSpec.methods));
    for (const descriptor of TYPERT.invocations) {
      expect(descriptor.service).toBe(descriptor.namespace === 'dshBot.memory' ? 'dshBotMemory'
        : descriptor.namespace === 'dshBot.activity' ? 'dshBotActivity' : 'dshBots');
      expect(descriptor.invocation).toEqual({ kind: 'direct' });
      expect(descriptor.result.mode).toBe('strict');
      expect(descriptor.parameters.every((parameter) => parameter.codec.mode === 'strict')).toBe(true);
    }
    expect(TYPERT_REMOTE.descriptors.find((entry) => entry.method === 'delete'))
      .toMatchObject({ implementation: 'remove', namespace: 'dshBot' });
  });
  it('declares a zero-argument Bots workspace Remote and validates its path and identity on both wire directions', () => {
    const descriptor = TYPERT_REMOTE.descriptors.find((entry) => entry.method === 'ensureBotsWorkspace');
    expect(descriptor?.parameters).toEqual([]);
    if (descriptor?.result.mode !== 'strict' || !descriptor.result.encode || !descriptor.result.decode) throw new Error('Missing workspace codec');
    const result = descriptor.result;
    const valid = { workspaceId: 'workspace-one', path: '/dsh/dsh-bot/bots' };
    expect(result.decode?.(result.encode?.(valid, () => null))).toEqual(valid);
    for (const invalid of [{ ...valid, workspaceId: '' }, { ...valid, path: 'relative' }, { ...valid, cwd: valid.path }, {}]) {
      expect(() => result.encode?.(invalid, () => null)).toThrow();
      expect(() => result.decode?.(invalid)).toThrow();
    }
  });
  it('requires the exact Bot generation and selected session in a workspace blank request', () => {
    const codec = TYPERT_REMOTE.methods['dshBot/resolveWorkspaceBlank']?.input({ strict: true }).create();
    if (!codec) throw new Error('Missing workspace blank input');
    const target = { botId: 'test-bot', botCreatedAt: 10, sessionId: 'main' };
    expect(codec.parse({ input: target })).toEqual({ input: target });
    for (const input of [{ botId: 'test-bot', sessionId: 'main' }, { ...target, sessionId: '' }, { ...target, agentPreset: 'standard' }])
      expect(() => codec.parse({ input })).toThrow();
  });
  it('declares a zero-argument cancellable stream and validates every invalidation frame', () => {
    const watch = TYPERT_REMOTE.descriptors.find((entry) => entry.method === 'watch');
    expect(watch).toMatchObject({ service: 'dshBots', namespace: 'dshBot', mode: 'stream', parameters: [], cancellation: { parameter: 'signal' } });
    if (watch?.result.mode !== 'strict' || !watch.result.encode || !watch.result.decode) throw new Error('Missing watch codec');
    const result = watch.result;
    expect(result.decode?.(result.encode?.({ revision: 0 }, () => null))).toEqual({ revision: 0 });
    for (const invalid of [{ revision: -1 }, { revision: 0.5 }, { revision: 1, title: 'private' }, {}]) {
      expect(() => result.encode?.(invalid, () => null)).toThrow();
      expect(() => result.decode?.(invalid)).toThrow();
    }
  });
  it('strictly validates activity arguments and wrapped unknown-session errors', () => {
    const list = TYPERT_REMOTE.methods['dshBot.activity/list']?.input({ strict: true }).create();
    const mark = TYPERT_REMOTE.methods['dshBot.activity/markRead']?.input({ strict: true }).create();
    expect(list?.parse({})).toEqual({});
    expect(() => list?.parse({ botId: 'test-bot' })).toThrow();
    expect(mark?.parse({ sessionId: 'session-1' })).toEqual({ sessionId: 'session-1' });
    expect(() => mark?.parse({ sessionId: '' })).toThrow();
    expect(() => mark?.parse({ sessionId: 'session-1', lastReadAt: 99 })).toThrow();
    expect(remoteErrorOf(new DshBotError('activity/not-found', 'Unknown activity')))
      .toMatchObject({ code: 'activity/not-found', details: {} });
  });
  it('validates every memory method with strict identity, cursor and provenance boundaries', () => {
    const input = (method: string, value: unknown) => {
      const descriptor = TYPERT_REMOTE.methods[`dshBot.memory/${method}`];
      if (!descriptor) throw new Error(`Missing memory descriptor: ${method}`);
      return descriptor.input({ strict: true }).create().parse(value);
    };
    const before = { id: 'memory-1', updatedAt: 1, pinned: true };
    expect(input('list', { botId: 'test-bot', options: { limit: 50, before } }))
      .toEqual({ botId: 'test-bot', options: { limit: 50, before } });
    expect(input('search', { botId: 'test-bot', input: { query: 'text', tag: 'writing' } }))
      .toEqual({ botId: 'test-bot', input: { query: 'text', tag: 'writing' } });
    expect(input('save', { botId: 'test-bot', input: { content: 'Text' } }))
      .toEqual({ botId: 'test-bot', input: { content: 'Text', kind: 'note', tags: [], pinned: false } });
    expect(input('update', { botId: 'test-bot', id: 'memory-1', patch: { pinned: false } }))
      .toEqual({ botId: 'test-bot', id: 'memory-1', patch: { pinned: false } });
    expect(input('delete', { botId: 'test-bot', id: 'memory-1' })).toEqual({ botId: 'test-bot', id: 'memory-1' });
    expect(input('count', { botId: 'test-bot' })).toEqual({ botId: 'test-bot' });
    for (const value of [
      { content: 'Text', botId: 'other' }, { content: 'Text', id: 'chosen' },
      { content: 'Text', source: { by: 'model', at: 0, sessionId: 'forged' } },
      { content: 'Text', unknown: true }, { content: 'a'.repeat(2049) },
    ]) expect(() => input('save', { botId: 'test-bot', input: value })).toThrow();
    for (const patch of [{ source: { by: 'user', at: 0 } }, { botId: 'other' }, { createdAt: 0 }]) {
      expect(() => input('update', { botId: 'test-bot', id: 'memory-1', patch })).toThrow();
    }
    expect(() => input('list', { botId: 'test-bot', options: { limit: 201 } })).toThrow();
    expect(() => input('list', { botId: 'test-bot', options: { before: { ...before, unknown: true } } })).toThrow();
    expect(() => input('search', { botId: 'test-bot', input: {} })).toThrow();
    expect(() => input('delete', { botId: '../escape', id: 'memory-1' })).toThrow();
    expect(() => input('count', { botId: 'test-bot', unknown: true })).toThrow();
  });
  it('validates arguments, defaults and unknown fields with the T03 schemas', () => {
    const input = (method: string, value: unknown) => {
      const descriptor = TYPERT_REMOTE.methods[`dshBot/${method}`];
      if (!descriptor) throw new Error(`Missing descriptor: ${method}`);
      return descriptor.input({ strict: true }).create().parse(value);
    };
    expect(input('list', {})).toEqual({});
    expect(input('get', { id: 'test-bot' })).toEqual({ id: 'test-bot' });
    expect(input('ensureHome', { botId: 'test-bot' })).toEqual({ botId: 'test-bot' });
    expect(() => input('ensureHome', { botId: '../escape' })).toThrow();
    expect(input('create', { input: { id: 'test-bot', name: '测试 Bot' } }))
      .toEqual({ input: botCreateSchema.parse({ id: 'test-bot', name: '测试 Bot' }) });
    expect(input('update', { id: 'test-bot', patch: { name: 'Changed' } }))
      .toEqual({ id: 'test-bot', patch: { name: 'Changed' } });
    expect(input('duplicate', { id: 'test-bot', newId: 'clone-bot' }))
      .toEqual({ id: 'test-bot', newId: 'clone-bot' });
    expect(input('delete', { id: 'test-bot' })).toEqual({ id: 'test-bot' });
    expect(input('delete', { id: 'test-bot', options: {} }))
      .toEqual({ id: 'test-bot', options: { deleteMemories: true, deleteHome: false, deleteSession: false } });
    expect(input('delete', { id: 'test-bot', options: { deleteHome: true } }))
      .toEqual({ id: 'test-bot', options: { deleteMemories: true, deleteHome: true, deleteSession: false } });
    const reviewed = { reviewedHome: 'a'.repeat(64), deleteHome: true, expectedCreatedAt: 123, expectedUpdatedAt: 456 };
    expect(input('delete', { id: 'test-bot', options: reviewed }))
      .toEqual({ id: 'test-bot', options: { deleteMemories: true, deleteSession: false, ...reviewed } });
    for (const override of [{ deleteHome: false }, { expectedCreatedAt: undefined }, { expectedUpdatedAt: undefined }, { reviewedHome: 'typo' }]) {
      expect(() => input('delete', { id: 'test-bot', options: { ...reviewed, ...override } })).toThrow();
    }
    expect(() => input('list', { unknown: true })).toThrow();
    expect(() => input('get', { id: '../escape' })).toThrow();
    expect(() => input('create', { input: { id: 'test-bot', name: 'Bot', unexpected: true } })).toThrow();
    expect(() => input('update', { id: 'test-bot', patch: { id: 'other' } })).toThrow();
    expect(() => input('duplicate', { id: 'test-bot' })).toThrow();
    expect(() => input('delete', { id: 'test-bot', options: { deleteMemories: 'yes' } })).toThrow();
  });
  it('requires both reviewed Bot timestamps for native main session removal on Client and Host', () => {
    const id = 'test-bot';
    const client = TYPERT_REMOTE.methods['dshBot/delete']?.input({ strict: true }).create();
    const codec = TYPERT.invocations.find(entry => entry.namespace === 'dshBot' && entry.method === 'delete')?.parameters[1]?.codec;
    if (!client || codec?.mode !== 'strict') throw new Error('Missing Bot deletion codec');
    const host = codec.create();
    const options = { deleteSession: true, deleteMemories: false, expectedCreatedAt: 123, expectedUpdatedAt: 456 };
    const parsed = client.parse({ id, options });
    expect(parsed).toEqual({ id, options: { ...options, deleteHome: false } });
    expect(host.parse(JSON.parse(JSON.stringify(parsed)).options)).toEqual({ ...options, deleteHome: false });
    expect(host.parse({ deleteSession: false })).toEqual({ deleteSession: false, deleteMemories: true, deleteHome: false });
    for (const invalid of [
      { deleteSession: true }, { ...options, expectedCreatedAt: undefined }, { ...options, expectedUpdatedAt: undefined },
      { ...options, deleteSession: 'true' }, { ...options, sessionId: 'unrelated' },
    ]) {
      expect(() => client.parse({ id, options: invalid })).toThrow();
      expect(() => host.parse(invalid)).toThrow();
    }
  });
  it('preserves explicit optional-field clears through strict Client codec, JSON and Host codec', () => {
    const descriptor = TYPERT_REMOTE.methods['dshBot/update'];
    if (!descriptor) throw new Error('Missing update descriptor');
    const input = descriptor.input({ strict: true }).create();
    expect(input.parse({ id: 'test-bot', patch: {} })).toEqual({ id: 'test-bot', patch: {} });
    expect(input.parse({ id: 'test-bot', patch: { avatarVariant: 'hat', avatarColor: 'purple' } }))
      .toEqual({ id: 'test-bot', patch: { avatarVariant: 'hat', avatarColor: 'purple' } });
    expect(() => input.parse({ id: 'test-bot', patch: { avatarVariant: 'unknown' } })).toThrow();
    const patch = { avatar: null, avatarColor: null, avatarVariant: null, model: null, defaultCwd: null, order: null };
    const parsed = input.parse({ id: 'test-bot', patch });
    expect(parsed).toEqual({ id: 'test-bot', patch });
    const wire = JSON.parse(JSON.stringify(parsed));
    expect(wire).toEqual({ id: 'test-bot', patch });
    const hostPatch = TYPERT.invocations.find((entry) => entry.method === 'update')?.parameters[1]?.codec;
    if (hostPatch?.mode !== 'strict') throw new Error('Missing strict Host patch codec');
    expect(hostPatch.create().parse(wire.patch)).toEqual(patch);
    for (const field of ['name', 'description', 'persona', 'template', 'tools', 'skills', 'memory', 'mcpServers', 'channels']) {
      expect(() => input.parse({ id: 'test-bot', patch: { [field]: null } })).toThrow();
    }
  });
  it('accepts complete stored records and rejects malformed successful results', () => {
    for (const descriptor of TYPERT.invocations) {
      if (descriptor.result.mode !== 'strict') throw new Error('Expected strict result codec');
      const codec = descriptor.result.create();
      if (descriptor.namespace === 'dshBot.activity') {
        const session = { sessionId: 'session-1', botId: 'test-bot',
          lastMessage: { role: 'assistant', preview: 'Hello', at: 1 }, updatedAt: 1, unread: true };
        const value = descriptor.method === 'list' ? { sessions: [session], bots: [{
          botId: 'test-bot', lastActivityAt: 1, unreadCount: 1,
          latest: { sessionId: 'session-1', role: 'assistant', preview: 'Hello', at: 1 },
        }] } : session;
        expect(codec.parse(value)).toEqual(value);
        expect(() => codec.parse({ ...value, unexpected: true })).toThrow();
        expect(() => codec.parse({ sessions: [], bots: [{ botId: 'test-bot', unreadCount: -1 }] })).toThrow();
      } else if (descriptor.namespace === 'dshBot.memory') {
        const values = memoryResultCases(memory);
        const value = values[descriptor.method];
        if (!value) throw new Error(`Missing memory result case ${descriptor.method}`);
        expect(codec.parse(value[0])).toEqual(value[0]);
        expect(() => codec.parse(value[1])).toThrow();
      } else if(descriptor.method==='workStatus'){
        expect(codec.parse([])).toEqual([]);
        expect(()=>codec.parse([{private:true}])).toThrow();
      } else if (descriptor.method === 'teamUsage') {
        expect(codec.parse('15 tokens')).toEqual('15 tokens');
        expect(() => codec.parse({ total: -1 })).toThrow();
      } else if (descriptor.method === 'watch') {
        expect(codec.parse({ revision: 0 })).toEqual({ revision: 0 });
        expect(() => codec.parse({ revision: -1 })).toThrow();
      } else if (descriptor.method === 'openConversation' || descriptor.method === 'openConversationExact' || descriptor.method === 'resolveWorkspaceBlank') {
        expect(codec.parse({ sessionId: 'main' })).toEqual({ sessionId: 'main' });
        expect(() => codec.parse({ sessionId: '' })).toThrow();
      } else if (descriptor.method === 'ensureHome') {
        expect(codec.parse({ path: '/private/home' })).toEqual({ path: '/private/home' });
        expect(() => codec.parse({ path: 'relative' })).toThrow();
        expect(() => codec.parse({ path: '/home', unexpected: true })).toThrow();
      } else if (descriptor.method === 'ensureBotsWorkspace') {
        const value = { workspaceId: 'workspace-one', path: '/private/bots' };
        expect(codec.parse(value)).toEqual(value);
        expect(() => codec.parse({ ...value, workspaceId: '' })).toThrow();
      } else if (descriptor.method === 'catalogInfo') {
        expect(codec.parse({ presetIdPrefix: 'custom-' })).toEqual({ presetIdPrefix: 'custom-' });
        expect(() => codec.parse({ presetIdPrefix: '', extra: true })).toThrow();
      } else if (descriptor.method === 'dismissUnsavedRole') {
        expect(codec.parse(true)).toBe(true);
        expect(() => codec.parse({ dismissed: true })).toThrow();
      } else if (descriptor.method === 'status') {
        const value = [{ id: 'test-bot', presetId: 'custom-test-bot', preset: { state: 'broken', reason: 'Failed' } }];
        expect(codec.parse(value)).toEqual(value);
        const unsaved = [{ ...value[0], unsavedRole: { prefix: 'Proposed role', at: 1 } }];
        expect(codec.parse(unsaved)).toEqual(unsaved);
        expect(() => codec.parse([{ ...value[0], unsavedRole: { prefix: 'Proposed role', at: -1 } }])).toThrow();
        expect(() => codec.parse([{ ...value[0], preset: { state: 'unknown' } }])).toThrow();
        expect(() => codec.parse([{ id: 'test-bot', preset: { state: 'ok' } }])).toThrow();
      } else if (descriptor.method === 'delete') {
        expect(codec.parse(undefined)).toBeUndefined();
        expect(() => codec.parse({ removed: true })).toThrow();
      } else if (['startOnboarding', 'retryOnboarding', 'onboardingStatus'].includes(descriptor.method)) {
        const result = { botId: 'alpha', state: 'pending', retryable: false };
        expect(codec.parse(result)).toEqual(result);
        expect(() => codec.parse({ ...result, state: 'fake' })).toThrow();
      } else {
        const result = descriptor.method === 'list' ? [record] : record;
        expect(codec.parse(result)).toEqual(result);
        expect(() => codec.parse(descriptor.method === 'list' ? [{ id: 'bad' }] : { id: 'bad' })).toThrow();
        const invalid = { ...record, unexpected: true };
        expect(() => codec.parse(descriptor.method === 'list' ? [invalid] : invalid)).toThrow();
      }
    }
  });
});


describe('Groups portable recipe Remote contract', () => {
  const group = { id: 'group:test', operationId: 'operation:test', createDigest: 'digest', createdAt: 1, updatedAt: 1,
    schemaVersion: 1 as const, name: 'Group', rootSessionId: 'root:test', rootPresetId: GROUP_ROOT_PRESET,
    cwd: '/fixture', mode: 'natural' as const, membershipRevision: 1, revision: 1, archived: false, state: 'ready' as const };
  const key = { groupId: group.id, groupCreatedAt: group.createdAt };
  const bots = [{ botId: 'alpha', botCreatedAt: 1 }, { botId: 'beta', botCreatedAt: 2 }];
  const recipe = { format: 'dsh-bot-team', version: 1, name: 'Portable', mode: 'natural', onDemand: true,
    roles: bots.map((bot, index) => ({ id: `role-${index}`, role: bot.botId, preferredBotId: bot.botId, template: 'minimal' })) };
  const mappings = bots.map((bot, index) => ({ roleId: `role-${index}`, bot }));
  const saved = { id: 'team:test', savedAt: 1, recipe };
  const cases: Record<string, { args: Record<string, unknown>; valid: unknown; invalid: unknown }> = {
    historyPage: { args: { group: key, query: { scope: 'messages', limit: 1, beforeSeq: 21, throughSeq: 30 } },
      valid: { throughSeq: 30, view: { group, members: [], running: false, unavailableMemberIds: [], readRevision: 0,
        unread: false, turns: [], deliveries: [], messages: [], hasEarlier: false } }, invalid: { throughSeq: -1 } },
    previewSend: { args: { group: key, input: { operationId: 'send', text: 'test', expectedMembershipRevision: 1, round: false, memberIds: [], fileReceiptIds: [] } },
      valid: { group: key, operationId: 'send', decision: { version: 1, id: 'a'.repeat(64) }, memberIds: ['member'], maxTurns: 2 },
      invalid: { group: key, operationId: 'send', decision: { version: 2, id: 'a'.repeat(64) }, memberIds: [], maxTurns: 2 } },
    operationReceipt: { args: { group: key, input: { operationId: 'send', text: 'test', expectedMembershipRevision: 1, round: false, memberIds: [], fileReceiptIds: [] } },
      valid: { group: key, operationId: 'send', status: 'accepted', turnId: 'turn' }, invalid: { group: key, operationId: 'send', status: 'unknown', turnId: 'turn' } },
    editMembers: { args: { group: key, input: { operationId: 'edit-op', expectedRevision: 1, expectedMembershipRevision: 1, members: bots } }, valid: { operationId: 'edit-op', status: 'saved', group }, invalid: { operationId: 'edit-op', status: 'saved' } },
    getMemberEditResult: { args: { group: key, operationId: 'edit-op' }, valid: { operationId: 'edit-op', status: 'unknown' }, invalid: { operationId: 'edit-op', status: 'unknown', group } },
    teamApplyMembers: { args: { group: key, recipe, mappings, expectedRevision: 1, expectedMembershipRevision: 1, options: { operationId: 'edit-op' } }, valid: { operationId: 'edit-op', status: 'saved', group }, invalid: { operationId: 'edit-op', status: 'not-found', group } },
    deleteGroup: { args: { group: key, expectedRevision: 1 }, valid: true, invalid: { deleted: true } },
    getExportApprovalSettings: { args: { group: key }, valid: { groupRevision: 1, membershipRevision: 1,
      readers: bots.map(bot => ({ bot, name: bot.botId })), eligibleBots: bots, enabledBots: [], canEnable: true }, invalid: { canEnable: true } },
    revokeRelayApproval: { args: { group: key, guest: bots[0], via: bots[1], expectedRevision: 1, expectedMembershipRevision: 1 }, valid: group, invalid: { ...group, authority: {} } },
    setExportApproval: { args: { group: key, bot: bots[0], enabled: true, expectedRevision: 1, expectedMembershipRevision: 1 }, valid: group, invalid: { ...group, authority: {} } },
    getRelayDetails: { args: { request: { kind: 'receipt', messageId: 'marker', nativeId: 'native', sessionId: 'session' } },
      valid: { sender: 'A', guest: 'B', answer: { state: 'readable', text: 'answer' } },
      invalid: { sender: 'A', guest: 'B', answer: { state: 'restricted', text: 'private' } } },
    setWorkingDirectory: { args: { group: key, expectedCwd: '/fixture', path: '/project' },
      valid: { sessionId: group.rootSessionId, cwd: '/project' }, invalid: { sessionId: group.rootSessionId, cwd: 'relative' } },
    closeStaleExports: { args: { group: key, expectedMembershipRevision: 1 }, valid: { closed: 2 }, invalid: { closed: -1 } },
    revokeEngineAccess: { args: { group:key,scope:'1'.repeat(64) },valid:true,invalid:'true' },
    setEngineAccess: { args: { group: key, input: { scope: '1'.repeat(64), proof: '2'.repeat(64), write: true, instructions: false, remember: true } },
      valid: { scope: '3'.repeat(64), proof: '4'.repeat(64) }, invalid: { scope: '3'.repeat(64) } },
    inspectEngine: { args: { group:key,scope:'1'.repeat(64) },valid:{proof:'2'.repeat(64),account:'fixture',model:'test',source:'local',version:'0.172.0'},invalid:{} },
    setReplyMode: { args: { group: key, input: { expectedRevision: 1, replyMode: { kind: 'member', memberId: 'member:one' } } },
      valid: { ...group, replyMode: { kind: 'all' } }, invalid: { ...group, replyMode: { kind: 'member' } } },
    setConcurrency: { args: { group: key, input: { concurrentMembers: 6, expectedConcurrentMembers: null } },
      valid: { ...group, concurrentMembers: 6 }, invalid: { ...group, concurrentMembers: 17 } },
    teamList: { args: {}, valid: [saved], invalid: [{ ...saved, authority: {} }] },
    teamCapture: { args: { group: key, name: 'Portable' }, valid: recipe, invalid: { ...recipe, version: 2 } },
    teamSave: { args: { recipe }, valid: saved, invalid: { ...saved, history: [] } },
    teamRemove: { args: { id: saved.id }, valid: true, invalid: { removed: true } },
    teamPreview: { args: { recipe, mappings: [] }, valid: { recipe, roles: mappings.map(row => ({ ...row,
      match: 'preferred', capabilityMatch: true, candidates: [] })) }, invalid: { recipe, roles: [{ roleId: 'role-0', match: 'forged', capabilityMatch: true, candidates: [] }] } },
    teamApply: { args: { group: key, recipe, mappings, expectedRevision: 1, expectedMembershipRevision: 1 }, valid: group, invalid: { ...group, authority: {} } },
  };
  it('lists all Groups methods exactly and validates every portable recipe argument/result on both wire directions', () => {
    expect(GROUPS_REMOTE.descriptors.map(row => `${row.namespace}/${row.method}`)).toEqual(Object.keys(groupsSpec.methods));
    expect(GROUPS_REMOTE.descriptors.map(row => row.method).sort()).toEqual(['archive', 'cancel', 'continueTurn', 'create', 'deleteGroup', 'edit', 'list', 'markRead',
      'open', 'openAttachment', 'recallForBot', 'send', 'setModel', 'stopMember', 'operationReceipt', 'previewSend', 'historyPage', 'view',
      'getRelayDetails', 'getExportApprovalSettings', 'setExportApproval', 'reviewExport', 'decideExport', 'discardExport', 'closeStaleExports', 'revokeExport', 'revokeRelayApproval', 'teamList', 'teamCapture', 'teamSave', 'teamRemove', 'teamPreview', 'teamApply', 'teamApplyMembers', 'editMembers', 'getMemberEditResult', 'inspectEngine', 'revokeEngineAccess', 'setEngineAccess', 'setConcurrency', 'setReplyMode', 'setWorkingDirectory', 'taskDetails', 'adjustTask'].sort());
    for (const [name, value] of Object.entries(cases)) {
      const method = GROUPS_REMOTE.methods[`dshBot.groups/${name}`];
      if (!method) throw new Error(`Missing Groups method ${name}`);
      const input = method.input({ strict: true }).create();
      expect(input.parse(value.args)).toEqual(value.args);
      expect(() => input.parse({ ...value.args, authority: {} })).toThrow();
      const descriptor = GROUPS_REMOTE.descriptors.find(row => row.method === name);
      if (descriptor?.result.mode !== 'strict' || !descriptor.result.encode || !descriptor.result.decode) throw new Error(`Missing Groups wire codec ${name}`);
      const result = descriptor.result;
      expect(result.decode?.(JSON.parse(JSON.stringify(result.encode?.(value.valid, () => null))))).toEqual(value.valid);
      expect(() => result.encode?.(value.invalid, () => null)).toThrow();
      expect(() => result.decode?.(value.invalid)).toThrow();
    }
  });
  it('rejects private content, version mismatches and missing application revisions before Remote dispatch', () => {
    const input = (name: string, value: unknown) => GROUPS_REMOTE.methods[`dshBot.groups/${name}`]?.input({ strict: true }).create().parse(value);
    for (const extra of [{ history: [] }, { memories: [] }, { credentials: {} }, { authority: {} }])
      expect(() => input('teamSave', { recipe: { ...recipe, ...extra } })).toThrow();
    expect(() => input('teamPreview', { recipe: { ...recipe, version: 2 }, mappings: [] })).toThrow();
    expect(() => input('teamApply', { group: key, recipe, mappings })).toThrow();
    expect(() => input('teamApply', { ...cases.teamApply?.args, mappings: [] })).toThrow();
    expect(() => input('teamApply', { ...cases.teamApply?.args, expectedRevision: 0 })).toThrow();
    expect(() => input('closeStaleExports', { group: key })).toThrow();
    expect(() => input('closeStaleExports', { group: key, expectedMembershipRevision: 0 })).toThrow();
    const access = { scope: '1'.repeat(64), proof: '2'.repeat(64), write: false, instructions: true, remember: false };
    for (const patch of [{ text: 'message' }, { write: 'yes' }, { remember: undefined }, { scope: '' }, { proof: 'bad' }]) {
      expect(() => input('setEngineAccess', { group: key, input: { ...access, ...patch } })).toThrow();
    }
  });
});
