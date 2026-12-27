import { required } from './fixtures/required.js';
import { MemoryConsolidation } from '../src/host/memory/consolidation.js';
import { Config as ConsolidationConfig } from '../src/host/memory/consolidation-config.js';
import { randomUUID } from 'node:crypto';
import { memorySchema } from '../src/shared/schema.js';
import { formatMemoryReference, indexNotes, parseMemoryReference } from '../src/shared/bot-files.js';
import { digest } from '../src/host/common/operations.js';
import { privateVersion } from '../src/host/memory/version.js';
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Context, Service } from '@deepseek-ai/cordis';
import type { PresetDefinition } from '@deepseek-ai/dsh-agent-preset-registry';
import Storage from '@deepseek-ai/dsh-storage';
import type { KvUnit } from '@deepseek-ai/dsh-storage';
import * as storageDomain from '@deepseek-ai/dsh-storage-domain';
import * as storageJson from '@deepseek-ai/dsh-storage-json';
import { describe, expect, it, vi } from 'vitest';
// Compile first, as registry.spec does, to exercise standard Remote decorators.
import { DshBotMemoryRemote } from '../lib/host/memory/remote.js';
import { DshBotRegistry } from '../lib/host/registry.js';
import { TYPERT } from '../lib/typert.host.js';
import type { MemoryRecord } from '../src/shared/schema.js';
import { MemoryForgetting } from '../src/host/memory/forget-service.js';

const isolatedHome = fileURLToPath(new URL('../../../.dsh-dev/', import.meta.url));

class Presets extends Service {
  private readonly entries = new Map<string, PresetDefinition>();
  constructor(ctx: Context) { super(ctx, 'agentPresets'); }
  async readDocument(agentPreset: string) {
    return { agentPreset, content: '- id: persona\n  name: "@deepseek-ai/dsh-persona"\n- id: skill-filesystem\n  name: "@deepseek-ai/dsh-skill-filesystem"\n' };
  }
  async register(definition: PresetDefinition) {
    if (this.entries.has(definition.id)) throw new Error('Duplicate preset');
    this.entries.set(definition.id, definition);
    return async () => { this.entries.delete(definition.id); };
  }
  async list() {
    return [...this.entries.values()].map(({ id, name }) => ({ id, name, isDefault: false }));
  }
}

async function facility() {
  await mkdir(isolatedHome, { recursive: true });
  const root = await mkdtemp(join(isolatedHome, 't09-memory-remote-'));
  const previousHome = process.env.DSH_HOME;
  process.env.DSH_HOME = root;
  const restoreHome = () => {
    if (previousHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = previousHome;
  };
  const ctx = new Context();
  try {
    await ctx.plugin(Storage).await();
    await ctx.plugin(storageJson, { root }).await();
    await ctx.plugin(storageDomain, { backend: 'json' }).await();
    await ctx.plugin(Presets).await();
    const kv = ctx.storage.backend.get('json').kv;
    if (!kv) throw new Error('Missing JSON backend');
    let unit!: KvUnit;
    const open = kv.open.bind(kv);
    const opening = vi.spyOn(kv, 'open').mockImplementation(async (descriptor) => {
      const opened = await open(descriptor);
      if (descriptor.name === 'dsh_bot_memory') unit = opened;
      return opened;
    });
    const host = ctx.plugin({
      inject: ['storageDomain', 'agentPresets'],
      apply(ctx: Context) {
        new DshBotRegistry(ctx, DshBotRegistry.Config({
          seedExamples: false, memoryListLimit: 1, dataDir: join(root, 'data'),
        }));
        new DshBotMemoryRemote(ctx);
      },
    });
    await host.await();
    const registry = ctx.dshBots;
    await registry.waitUntilReady();
    await registry.create({ id: 'alpha', name: 'Alpha' });
    await registry.create({ id: 'beta', name: 'Beta', memory: { enabled: false, injectLimit: 20 } });
    return {
      ctx, registry, remote: ctx.dshBotMemory, unit, host,
      close: async () => {
        opening.mockRestore();
        try { await ctx.fiber.dispose(); } finally { restoreHome(); await rm(root, { recursive: true, force: true }); }
      },
    };
  } catch (error) {
    try { await ctx.fiber.dispose(); } finally { restoreHome(); await rm(root, { recursive: true, force: true }); }
    throw error;
  }
}

async function withFacility(run: (fixture: Awaited<ReturnType<typeof facility>>) => Promise<void>) {
  const fixture = await facility();
  try { await run(fixture); } finally { await fixture.close(); }
}

describe('memory Remote methods over the T06 registry queue and actual JSON domain', () => {
  it('recognizes only whole-file managed references, preserving Markdown examples', () => {
    const id = randomUUID(), header = `dsh-memory:${id}`, current = formatMemoryReference(id);
    for (const content of [header, `${header}\n`, current, current.trimEnd(), current.replaceAll('\n', '\r\n')]) {
      expect(parseMemoryReference(content)).toBe(id);
    }
    for (const content of ['dsh-memory:example', `${header}\n\n`, `  ${header}`, `Example\n${current}`, `${current}my notes`]) {
      expect(parseMemoryReference(content)).toBeUndefined();
    }
  });

  it('recovers an already committed private fact before migrating its legacy topic', async () => withFacility(async ({ registry }) => {
    const bot = await registry.get('alpha'), owner = { botId: bot.id, botCreatedAt: bot.createdAt };
    const run = (op: import('../src/shared/bot-files.js').FileOperation) => registry.botFiles(owner, op);
    const empty = await run({ op: 'read', path: 'MEMORY.md' });
    const content = 'Recover this memory exactly once';
    const saved = await run({ op: 'remember', content, expectedRevision: required(empty.memoryRevision) });
    const id = required(saved.facts?.[0]).id;
    const from = 'memory/旧主题.md', to = 'memory/notes/旧主题.md';
    await unlink(join(saved.root, '.notes-layout'));
    await writeFile(join(saved.root, from), content);
    await writeFile(join(saved.root, '.promotion.json'), JSON.stringify({ id, path: from, hash: digest(content) }));

    const recovered = await run({ op: 'read', path: to });
    expect(recovered.migration).toEqual({ status: 'done', moved: [{ from, to }] });
    expect(recovered.file?.content).toBe(formatMemoryReference(id));
    expect(recovered.facts).toEqual(saved.facts);
    expect((await run({ op: 'read', path: 'MEMORY.md' })).facts).toEqual(saved.facts);
    await expect(readFile(join(saved.root, from))).rejects.toMatchObject({ code: 'ENOENT' });
  }));

  it.each(['current', 'legacy'])('resolves, revises and forgets a %s topic reference through native private memory', async format => withFacility(async ({ registry, remote, ctx }) => {
    const bot = await registry.get('alpha'), owner = { botId: bot.id, botCreatedAt: bot.createdAt };
    const run = (op: import('../src/shared/bot-files.js').FileOperation) => registry.botFiles(owner, op);
    const note = required((await run({ op: 'create', path: 'memory/notes/Review.md' })).file);
    const long = required((await run({ op: 'create', path: 'memory/notes/Long.md' })).file);
    const longText = '长'.repeat(683);
    const longNote = required((await run({ op: 'write', path: long.path, content: longText, hash: long.hash, revision: long.revision })).file);
    await expect(run({ op: 'promote', path: long.path, hash: longNote.hash, revision: longNote.revision })).rejects.toThrow();
    expect((await run({ op: 'read', path: long.path })).file?.content).toBe(longText);
    const text = 'Fixture private detail';
    const saved = required((await run({ op: 'write', path: note.path, hash: note.hash, revision: note.revision, content: text })).file);
    expect((await remote.query({ botId: 'alpha', scope: 'private', view: 'facts' })).rows).toEqual([]);
    const promoted = await run({ op: 'promote', path: saved.path, hash: saved.hash, revision: saved.revision });
    const fact = required(promoted.facts?.[0]);
    expect(fact.content).toBe(text);
    const topicFile = join(promoted.root, note.path), indexFile = join(promoted.root, 'MEMORY.md');
    const disk = await readFile(topicFile, 'utf8');
    expect(disk).toBe(formatMemoryReference(fact.id));
    expect(disk).toContain('在 DSH 打开此主题');
    expect(disk).not.toContain(text);
    if (format === 'legacy') await writeFile(topicFile, `dsh-memory:${fact.id}\n`);
    const opened = await run({ op: 'read', path: note.path });
    expect(opened.facts?.[0]?.id).toBe(fact.id);
    const { hash, revision } = required(opened.file);
    await expect(run({ op: 'promote', path: note.path, hash, revision })).rejects.toThrow();
    const markerExample = `dsh-memory:${fact.id}\nExample for a colleague\n`;
    await writeFile(join(promoted.root, 'memory/notes/Example.md'), markerExample);
    expect((await run({ op: 'read', path: 'memory/notes/Example.md' })).facts).toBeUndefined();
    const manual = 'Personal notes  \n\n';
    await writeFile(indexFile, `${manual}${await readFile(indexFile, 'utf8')}My own footer\n`);
    const index = required((await run({ op: 'read', path: 'MEMORY.md' })).file);
    expect(index.content).toContain('文件 → 管理记忆');
    expect(index.content).toContain(fact.id);
    expect(indexNotes(index.content)).toBe(`${manual}My own footer\n`);
    const chat = await remote.save('alpha', { content: 'Chat-only saved fact' });
    const indexOnly = await run({ op: 'read', path: 'MEMORY.md' });
    expect(indexOnly.facts?.map(row => row.id)).toEqual([fact.id]);
    expect(indexOnly.file?.content).not.toContain(chat.id);
    expect((await remote.query({ botId: 'beta', scope: 'private', view: 'facts' })).rows).toEqual([]);
    const edited = await run({ op: 'revise', id: fact.id, expectedRevision: required(indexOnly.memoryRevision), content: 'Updated detail' });
    expect(edited.facts?.[0]?.version).not.toBe(fact.version);
    expect((await run({ op: 'read', path: note.path })).facts?.[0]?.content).toBe('Updated detail');
    registry.memoryForget = new MemoryForgetting(ctx, registry);
    const preview = await remote.previewForget('alpha', { memoryId: fact.id, mode: 'related' });
    const receipt = await remote.chooseForget({ previewRevision: preview.previewRevision, choice: 'clean' });
    expect(receipt.stopped).toBe(true);
    expect(await readFile(join(promoted.root, note.path), 'utf8')).toBe('');
    expect(await readFile(join(promoted.root, 'memory/notes/Example.md'), 'utf8')).toBe(markerExample);
    expect(await readFile(join(promoted.root, 'MEMORY.md'), 'utf8')).not.toContain(fact.id);
    expect((await run({ op: 'read', path: 'MEMORY.md' })).facts).toEqual([]);
    await expect(registry.botFiles({ ...owner, botCreatedAt: owner.botCreatedAt + 1 }, { op: 'list' })).rejects.toThrow();
  }));

  it('admits independent private manual additions after a stop, keeping imports and dependent writes blocked', async () =>
    withFacility(async ({ registry, remote }) => {
      const kernel = registry.memoryKernel;
      if (!kernel) throw new Error('Missing memory kernel');
      const original = await remote.save('alpha', { content: 'Stopped alpha row' });
      await remote.remove('alpha', original.id);
      expect(kernel.blocked).toBe(true);
      const manual = await remote.save('beta', { content: 'Independent private note' });
      const create = (scope: 'private' | 'shared', botId = 'beta') => remote.createManaged({
        botId, scope, content: 'Directly entered fact', kind: 'user_fact', expectedRevision: kernel.seq,
        valid: { from: null, to: null, basis: 'unknown' },
      });
      const managed = await create('private');
      const rows = await remote.list('beta', { limit: 10 });
      expect(new Set(rows.map(r => r.id))).toEqual(new Set([manual.id, managed]));
      expect(rows.every(r => r.source?.by === 'user')).toBe(true);
      const seq = kernel.seq;
      await expect(create('shared')).rejects.toThrow('cleanup pending');
      await expect(create('private', 'alpha')).rejects.toThrow('cleanup pending');
      await expect(remote.save('alpha', { content: 'Stopped alpha row' })).rejects.toThrow('cleanup pending');
      await expect(remote.save('beta', { content: 'Independent private note', pinned: true })).rejects.toThrow('cleanup pending');
      await expect(remote.update('beta', manual.id, { pinned: true })).rejects.toThrow('cleanup pending');
      const beta = registry.memoryFor('beta');
      await expect(beta.save({ content: 'Derived' }, { by: 'model', sessionId: 'unknown', at: 1 })).rejects.toThrow('cleanup pending');
      await expect(beta.save({ content: 'Import' }, { by: 'user', at: 1 })).rejects.toThrow('cleanup pending');
      await expect(beta.saveBatch([{ content: 'Imported snapshot' }], () => {})).rejects.toThrow('cleanup pending');
      expect(kernel.seq).toBe(seq);
      expect(kernel.blocked).toBe(true);
      expect(await remote.count('alpha')).toBe(0);
    }));
  it('exposes a management-only global count for orphaned quarantine rows without adding them to private reads', async () =>
    withFacility(async ({ registry, remote }) => {
      const kernel = registry.memoryKernel;
      if (!kernel) throw new Error('Missing memory kernel');
      const record = memorySchema.parse({ id: 'orphan', botId: 'deleted', content: 'SYNTHETIC_QUARANTINE',
        kind: 'note', tags: [], pinned: true, createdAt: 1, updatedAt: 1 });
      const { version, payload } = privateVersion(kernel, record, { botId: 'deleted', botCreatedAt: 0 });
      version.status = 'proposed';
      const opId = randomUUID();
      await kernel.domain.table('migration_items').put(record.id, { legacyId: record.id, memoryId: version.memoryId,
        versionId: version.versionId, opId, contentRef: version.contentRef, quarantine: true });
      await kernel.commit({ opId, kind: 'migration', subjectIds: [version.memoryId], expectedRevision: kernel.seq,
        forgetEpoch: kernel.epoch, versions: [version], payloads: { [version.contentRef]: payload } });
      expect(await remote.quarantineCount()).toBe(1);
      expect(await remote.count('alpha')).toBe(0);
      expect(await remote.list('alpha', {})).toEqual([]);
      expect(await remote.list('beta', {})).toEqual([]);
    }));

  it('lists, searches and pages within the selected Bot; persists manual provenance and updates', async () => withFacility(async ({ remote, registry }) => {
    const first = await remote.save('alpha', { content: 'Prefer short titles', kind: 'preference', tags: ['writing'] });
    const second = await remote.save('alpha', { content: 'Prefer long reports', tags: ['writing'], pinned: true });
    const third = await remote.save('alpha', { content: 'A separate fact', tags: ['reference'] });
    await remote.save('beta', { content: 'Other Bot only', pinned: true });
    // Management remains available when model memory is disabled.
    expect(await remote.count('beta')).toBe(1);
    expect(await remote.count('alpha')).toBe(3);
    const page = await remote.list('alpha', {});
    expect(page.map(({ id }) => id)).toEqual([second.id]); // configured default = 1
    const last = page[0];
    if (!last) throw new Error('Missing first page');
    const rest = await remote.list('alpha', { limit: 50, before: {
      id: last.id, pinned: last.pinned, updatedAt: last.updatedAt,
    } });
    expect(rest.map(({ id }) => id)).toEqual([third.id, first.id]);
    expect(await remote.search('alpha', { query: 'prefer', tag: 'writing', limit: 50 }))
      .toMatchObject([{ id: second.id }, { id: first.id }]);
    expect(await remote.search('beta', { query: 'Prefer', limit: 50 })).toEqual([]);
    const original = rest.find(({ id }) => id === first.id);
    expect(original?.source).toEqual({ by: 'user', at: expect.any(Number) });
    const changed = await remote.update('alpha', first.id, { pinned: true, kind: 'fact', tags: ['edited'] });
    expect(changed).toMatchObject({ id: first.id, botId: 'alpha', pinned: true, kind: 'fact', tags: ['edited'], source: original?.source });
    expect(changed.updatedAt).toBeGreaterThan(original?.updatedAt ?? 0);
    expect(await registry.memoryFor('alpha').list({ limit: 50 })).toContainEqual(changed);
    await remote.remove('alpha', second.id);
    expect(await remote.count('alpha')).toBe(2);
    await expect(remote.remove('alpha', second.id)).rejects.toMatchObject({ code: 'memory/not-found' });
  }));

  it('preserves deduplication and model provenance when a user saves an existing memory', async () => withFacility(async ({ remote, registry }) => {
    const originalSource = { by: 'model' as const, sessionId: 'session-origin', at: 1 };
    const original = await registry.memoryFor('alpha').save({ content: 'Keep concise', tags: ['model'] }, originalSource);
    expect(await remote.save('alpha', { content: '  Keep\nconcise ', pinned: true, tags: ['user'] }))
      .toEqual({ id: original.id, deduplicated: true });
    expect(await remote.list('alpha', {})).toMatchObject([
      { id: original.id, source: originalSource, pinned: true, tags: ['model', 'user'] },
    ]);
  }));

  // Writes more than one page of records to real JSON storage, so allow extra I/O time.
  it('counts all records beyond the page cap without including another Bot', async () => withFacility(async ({ remote, registry }) => {
    for (let index = 0; index < 205; index++) {
      await registry.memoryFor('alpha').save({ content: `Fact ${index}`, pinned: index % 2 === 0 });
    }
    await remote.save('beta', { content: 'Not counted' });
    expect(await remote.list('alpha', { limit: 200 })).toHaveLength(200);
    expect(await remote.count('alpha')).toBe(205);
  }), 20_000);

  it('rejects cross-Bot mutation, absent Bots and forged provenance with existing error codes', async () => withFacility(async ({ remote }) => {
    const { id } = await remote.save('alpha', { content: 'Alpha only' });
    await expect(remote.update('beta', id, { content: 'Stolen' })).rejects.toMatchObject({ code: 'memory/not-found' });
    await expect(remote.remove('beta', id)).rejects.toMatchObject({ code: 'memory/not-found' });
    await expect(remote.list('missing', {})).rejects.toMatchObject({ code: 'bot/not-found' });
    await expect(remote.count('../bad')).rejects.toMatchObject({ code: 'bot/invalid' });
    await expect(remote.save('alpha', { content: 'x'.repeat(2049) })).rejects.toMatchObject({ code: 'memory/too-large' });
    await expect(remote.save('alpha', { content: 'Forged', source: { by: 'model', at: 0 } } as never))
      .rejects.toMatchObject({ code: 'bot/invalid' });
    for (const patch of [{ source: { by: 'user', at: 0 } }, { botId: 'beta' }, { id: 'chosen' }, { updatedAt: 0 }]) {
      await expect(remote.update('alpha', id, patch as never)).rejects.toMatchObject({ code: 'bot/invalid' });
    }
    await expect(remote.list('alpha', { query: 'unsupported' } as never)).rejects.toMatchObject({ code: 'bot/invalid' });
    await expect(remote.search('alpha', {} as never)).rejects.toMatchObject({ code: 'bot/invalid' });
    expect(await remote.list('alpha', {})).toMatchObject([{ id, content: 'Alpha only' }]);
  }));

  it('rejects credential signatures in manual save or edits before parsing, without echoing them', async () => withFacility(async ({ remote }) => {
    const { id } = await remote.save('alpha', { content: 'Safe content' });
    const secret = `sk-${'s'.repeat(24)}`;
    for (const input of [{ content: secret }, { content: 'Safe content', tags: [secret] }, { content: `${'x'.repeat(2050)} ${secret}` }]) {
      const error = await remote.save('alpha', input).catch((error: unknown) => error);
      expect(error).toMatchObject({ code: 'memory/rejected' });
      expect(String(error)).not.toContain(secret);
      expect(error).not.toHaveProperty('cause');
    }
    for (const patch of [{ content: secret }, { tags: [secret] }]) {
      await expect(remote.update('alpha', id, patch)).rejects.toMatchObject({ code: 'memory/rejected' });
    }
    expect(await remote.count('alpha')).toBe(1);
    expect(await remote.list('alpha', {})).toMatchObject([{ id, content: 'Safe content', tags: [] }]);
  }));

  it('keeps mutations in the registry lifecycle queue and propagates storage failure', async () => withFacility(async ({ remote, registry, unit,
    host, ctx }) => {
    const originalPut = unit.putRecord.bind(unit);
    const put = vi.spyOn(unit, 'putRecord').mockRejectedValueOnce(new Error('disk unavailable'));
    await expect(remote.save('alpha', { content: 'Must fail' })).rejects.toMatchObject({ code: 'store/unavailable' });
    put.mockRestore();
    expect(await remote.count('alpha')).toBe(0);
    let entered!: () => void;
    const started = new Promise<void>((resolve) => { entered = resolve; });
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    const waiting = vi.spyOn(unit, 'putRecord').mockImplementation(async (...args) => {
      entered();
      await blocked;
      return originalPut(...args);
    });
    const saving = remote.save('alpha', { content: 'Accepted before unload' });
    await started;
    const queued = remote.list('alpha', {});
    let stopped = false;
    const stopping = host.dispose().then(() => { stopped = true; });
    await Promise.resolve();
    expect(stopped).toBe(false);
    release();
    const { id } = await saving;
    expect(await queued).toMatchObject([{ id, content: 'Accepted before unload' }]);
    await stopping;
    waiting.mockRestore();
    expect(ctx.get('dshBotMemory')).toBeUndefined();
    expect(ctx.get('dshBots')).toBeUndefined();
    expect(() => registry.memoryFor('alpha')).toThrow();
  }));

  it('publishes decorator names and strict codecs for all actual Host methods', async () => withFacility(async ({ remote, registry, ctx }) => {
    expect(remote.typertRemote.namespace).toBe('dshBot.memory');
    registry.memoryForget = new MemoryForgetting(ctx, registry);
    const target = await registry.memoryFor('alpha').save({ content: 'Synthetic forget target' });
    const cases: Record<string, unknown[]> = {
      autoShareStatus: [],
      list: ['alpha', {}], search: ['alpha', { query: 'absent' }],
      save: ['alpha', { content: 'Codec result' }], count: ['alpha'], removalScope: ['alpha'], quarantineCount: [],
      previewForget: ['alpha', { memoryId: target.id, mode: 'version' }], cleanupStatuses: [], rootInstructions: [],
    };
    const restoreId = await remote.createManaged({ botId: 'alpha', scope: 'private', kind: 'user_fact', content: 'Restore codec original',
      valid: { from: null, to: null, basis: 'unknown' }, expectedRevision: registry.memoryKernel?.seq ?? 0 });
    const restoreVersionId = (await remote.changes({ botId: 'alpha' })).rows.find(row => row.version.memoryId === restoreId)?.version.versionId;
    if (!restoreVersionId) throw new Error('Missing restore version');
    await remote.revise({ id: restoreId, expectedRevision: registry.memoryKernel?.seq ?? 0, patch: { content: 'Restore codec edited' } });
    const memoryKernel = registry.memoryKernel; if (!memoryKernel) throw new Error('Missing memory kernel');
    const consolidation = new MemoryConsolidation(memoryKernel, ConsolidationConfig({ enabled: true }), () => true,
      async ({ run }) => ({ text: JSON.stringify({ content: 'CODEC_CANDIDATE', sourceIds: run.sourceIds }) }));
    vi.spyOn(registry, 'memoryConsolidation').mockResolvedValue(consolidation);
    ctx.effect(() => () => consolidation.close(), 'fixture consolidation');
    let managedId = '', publishedId = '';
    const runId = randomUUID(), consolidationSourceId = required(memoryKernel.snapshot.versions.get(target.id)).versionId;
    let saved: MemoryRecord | undefined;
    for (const descriptor of TYPERT.invocations.filter(({ namespace }) => namespace === 'dshBot.memory')) {
      if (descriptor.result.mode !== 'strict') throw new Error('Expected strict result');
      const method = descriptor.implementation ?? descriptor.method;
      const kernel = registry.memoryKernel; if (!kernel) throw new Error('Missing kernel');
      Object.assign(cases, {
        consolidationStatus: ['alpha'],
        consolidate: [{ operationId: runId, botId: 'alpha', expectedRevision: kernel.seq,
          sourceIds: [consolidationSourceId], provider: 'fixture', model: 'fixture' }],
        decideConsolidation: [{ operationId: randomUUID(), runId, botId: 'alpha', expectedRevision: kernel.seq, action: 'reject' }],
        setAutoShare: [{ enabled: false, expectedRevision: kernel.policyRevision }],
        query: [{ botId: 'alpha', scope: 'shared', view: 'all' }],
        changes: [{ botId: 'alpha' }],
        restore: [{ botId: 'alpha', id: restoreId, versionId: restoreVersionId, expectedRevision: kernel.seq }],
        createManaged: [{ botId: 'alpha', scope: 'shared', kind: 'user_fact', content: 'MANAGED', subject: 'user',
          factKey: 'preference', valid: { from: 1, to: null, basis: 'explicit' }, expectedRevision: kernel.seq }],
        revise: [{ id: managedId, expectedRevision: kernel.seq, patch: { content: 'MANAGED_EDIT' } }],
        confirm: [{ id: target.id, versionId: kernel.snapshot.versions.get(target.id)?.versionId ?? consolidationSourceId, botId: 'alpha', scope: 'shared', expectedRevision: kernel.seq }],
        resolve: [{ ids: [managedId], selected: managedId, choice: 'select', expectedRevision: kernel.seq }],
        previewContribution: [publishedId], previewShared: [{ memoryId: publishedId, mode: 'related' }],
      });
      const args = descriptor.method === 'update' ? ['alpha', saved?.id, { pinned: true }]
        : descriptor.method === 'delete' ? ['alpha', saved?.id] : cases[descriptor.method];
      if (!args) throw new Error(`Missing case for ${method}`);
      const result = await Reflect.apply(Reflect.get(remote, method), remote, args);
      expect(descriptor.result.create().parse(result)).toEqual(result);
      if (descriptor.method === 'createManaged') managedId = result as string;
      if (descriptor.method === 'confirm') publishedId = result as string;
      if (descriptor.method === 'previewForget') cases.chooseForget = [{
        previewRevision: (result as { previewRevision: string }).previewRevision, choice: 'stop',
      }];
      if (descriptor.method === 'chooseForget') cases.retryCleanup = [(result as { id: string }).id];
      if (descriptor.method === 'save') saved = (await remote.list('alpha', {}))[0];
    }
  }));
});
