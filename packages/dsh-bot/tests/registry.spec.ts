import { required } from './fixtures/required.js';
import { mkdir, readFile, rename, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SessionId } from '@deepseek-ai/dsh-session';
import { remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol';
import { describe, expect, it, vi } from 'vitest';
// Like bundle.spec, run against the current build produced by pnpm check.
// This also exercises TypeScript's lowering of the standard Remote decorators.
import { Config, } from '../lib/host/registry.js';
import { BotHomes, HomeCleanupRecovery } from '../lib/host/home.js';

import { withFacility, } from './fixtures/registry.js';

describe('DshBotRegistry with JSON storage and a preset service double', () => {
  it('keeps preset checks independent of private chat lookup and scopes migration reads to one catalog', async () => withFacility(async ({ start }) => {
    const { registry } = await start();
    await registry.create({ id: 'alpha', name: 'Alpha' });
    await registry.create({ id: 'beta', name: 'Beta' });
    const find = vi.fn(async (_id: string, _read?: object) => undefined);
    registry.mainSessions = { find } as unknown as NonNullable<typeof registry.mainSessions>;
    expect((await registry.presetStatus()).map(row => row.preset.state)).toEqual(['ok', 'ok']);
    expect(find).not.toHaveBeenCalled();
    await registry.status();
    await registry.listActivity();
    const reads = find.mock.calls.map(([, read]) => read);
    expect(reads).toHaveLength(4);
    expect(reads[0]).toBeDefined();
    expect(reads[0]).toBe(reads[1]);
    expect(reads[2]).toBeDefined();
    expect(reads[2]).toBe(reads[3]);
    expect(reads[0]).not.toBe(reads[2]);
  }));
  it('keeps edited AGENTS.md instructions across other settings and restart, and rejects stale or oversized saves', async () => withFacility(async ({ start }) => {
    const { registry, stop } = await start();
    const original = await registry.create({ id: 'alpha', name: 'Alpha' });
    const other = await registry.create({ id: 'beta', name: 'Beta' });
    const key = { botId: original.id, botCreatedAt: original.createdAt };
    const path = 'AGENTS.md';
    const initial = required((await registry.botFiles(key, { op: 'read', path })).file);
    const write = { op: 'write', path, section: 'workInstructions', hash: initial.hash, revision: initial.revision } as const;
    await expect(registry.botFiles(key, { ...write, content: '界'.repeat(5500) })).rejects.toThrow();
    expect((await registry.get('alpha')).workInstructions).toBeUndefined();
    const text = 'For each conclusion, include the supporting source.';
    await registry.botFiles(key, { ...write, content: text });
    await expect(registry.botFiles(key, { ...write, content: 'Stale' })).rejects.toThrow();
    const renamed = await registry.update('alpha', { name: 'New name' });
    expect(renamed.workInstructions).toBe(text);
    await stop();
    const restarted = (await start()).registry;
    const doc = required((await restarted.botFiles(key, { op: 'read', path })).file);
    expect(doc).toMatchObject({ workInstructions: text, revision: renamed.updatedAt });
    expect(doc.content).toContain('New name');
    const beta = required((await restarted.botFiles({ botId: other.id, botCreatedAt: other.createdAt }, { op: 'read', path })).file);
    expect(beta.workInstructions).toBe('');
    expect(beta.content).not.toContain(text);
    await expect(restarted.botFiles({ ...key, botCreatedAt: key.botCreatedAt - 1 }, { ...write, content: 'Wrong generation' })).rejects.toThrow();
    await restarted.botFiles(key, { ...write, hash: doc.hash, revision: doc.revision, content: '' });
    expect(await restarted.get('alpha')).not.toHaveProperty('workInstructions');
    const cleared = required((await restarted.botFiles(key, { op: 'read', path })).file);
    expect(cleared.workInstructions).toBe('');
    expect(cleared.content).not.toContain(text);
  }));
  it('reports unavailable main identity per Bot while preserving the exact stored pointer and other directory rows', async () => withFacility(async ({ start }) => {
    const { registry } = await start();
    const alpha = await registry.create({ id: 'alpha', name: 'Alpha' });
    const beta = await registry.create({ id: 'beta', name: 'Beta' });
    registry.mainSessions = {
      boundSessionId: (id: string, birthday: number) => id === 'alpha' && birthday === alpha.createdAt ? 'kept-alpha-main'
        : id === 'beta' && birthday === beta.createdAt ? 'beta-main' : undefined,
      find: async (id: string) => { if (id === 'alpha') throw Error('Synthetic cold identity read failed'); return { sessionId: 'beta-main' }; },
    } as unknown as NonNullable<typeof registry.mainSessions>;
    const status = await registry.status();
    expect(status.find(row => row.id === 'alpha')).toMatchObject({ boundMainSessionId: 'kept-alpha-main', mainSessionState: 'unavailable' });
    expect(status.find(row => row.id === 'alpha')?.mainSessionId).toBeUndefined();
    expect(status.find(row => row.id === 'beta')).toMatchObject({ boundMainSessionId: 'beta-main', mainSessionId: 'beta-main', mainSessionState: 'ready' });
  }));
  it('exposes a retained main as detached without losing its original address', async () => withFacility(async ({ start }) => {
    const { registry } = await start();
    const alpha = await registry.create({ id: 'alpha', name: 'Alpha' });
    const isDetachedMain = vi.fn(() => true);
    registry.mainSessions = {
      boundSessionId: () => 'same-main',
      find: async () => ({ sessionId: 'same-main' }),
      isDetachedMain,
    } as unknown as NonNullable<typeof registry.mainSessions>;
    const status = () => registry.status().then(rows => rows.find(row => row.id === alpha.id));
    expect(await status()).toMatchObject({ boundMainSessionId: 'same-main', mainSessionId: 'same-main', mainSessionState: 'detached' });
    expect(isDetachedMain).toHaveBeenCalledWith(alpha.id, alpha.createdAt, 'same-main');
    isDetachedMain.mockReturnValue(false);
    expect(await status()).toMatchObject({ mainSessionId: 'same-main', mainSessionState: 'ready' });
  }));
  it('passes exact-generation opens to the Host guard while legacy opens keep their original single argument', async () => withFacility(async ({ start }) => {
    const { registry } = await start();
    const bot = await registry.create({ id: 'alpha', name: 'Alpha' });
    const open = vi.fn(async () => ({ sessionId: 'main' }));
    registry.mainSessions = { open } as unknown as NonNullable<typeof registry.mainSessions>;
    await registry.openConversation('alpha');
    expect(open).toHaveBeenLastCalledWith('alpha');
    await registry.openConversationExact({ botId: 'alpha', botCreatedAt: bot.createdAt });
    expect(open).toHaveBeenLastCalledWith('alpha', bot.createdAt);
  }));
  it('requires an owner to resolve a reused native workspace blank', async () => withFacility(async ({ start }) => {
    const { registry } = await start();
    const resolveWorkspaceBlank = vi.fn();
    registry.mainSessions = { resolveWorkspaceBlank } as unknown as NonNullable<typeof registry.mainSessions>;
    await expect(registry.resolveWorkspaceBlank({ botId: 'alpha', botCreatedAt: 10, sessionId: 'main' }))
      .rejects.toThrow('Owner access required');
    expect(resolveWorkspaceBlank).not.toHaveBeenCalled();
  }));
  it('keeps historical avatar identities while the inbox summary includes only the main conversation', async () => withFacility(async ({ start }) => {
    const { registry } = await start();
    const bot = await registry.create({ id: 'alpha', name: 'Alpha' });
    for (const [sessionId, at] of [['main', 1], ['history', 2]] as const) {
      await registry.recordActivity({ sessionId, botId: bot.id, expectedBotCreatedAt: bot.createdAt,
        role: 'assistant', text: sessionId, at });
    }
    registry.mainSessions = { find: async () => ({ sessionId: 'main' }) } as unknown as NonNullable<typeof registry.mainSessions>;
    const result = await registry.listActivity();
    expect(result.sessions.map(row => row.sessionId)).toEqual(['history', 'main']);
    expect(result.bots[0]).toMatchObject({ unreadCount: 1, latest: { sessionId: 'main' } });
  }));
  it('creates a single 0700 shared workspace on startup and persists its id for concurrent ensures', async () => withFacility(async ({ ctx,
    start, root, workspaces }) => {
    const { registry: native } = await workspaces();
    const create = vi.spyOn(native, 'create');
    const { registry } = await start();
    const path = join(root, 'dsh-bot', 'bots');
    expect(native.list()).toHaveLength(1);
    const shared = native.list()[0];
    if (!shared) throw new Error('Shared Bots workspace was not created');
    expect(shared).toMatchObject({ path, title: 'Bots' });
    expect((await stat(path)).mode & 0o777).toBe(0o700);
    expect(await Promise.all(Array.from({ length: 12 }, () => registry.ensureBotsWorkspace())))
      .toEqual(Array.from({ length: 12 }, () => ({ workspaceId: shared.id, path })));
    expect(create).toHaveBeenCalledTimes(1);
    expect(ctx.storageDomain.get('dsh_bot')?.table('registry_state').get('bots-workspace')).toEqual({ botsWorkspaceId: shared.id });
  }));

  it('reuses the canonical path without overwriting user titles and repairs a stale stored id', async () => withFacility(async ({ ctx, start,
    root, workspaces }) => {
    const { registry: native } = await workspaces();
    const path = join(root, 'dsh-bot', 'bots');
    await mkdir(path, { recursive: true });
    const existing = await native.create(path, 'My renamed bots');
    const { registry, stop } = await start();
    expect(await registry.ensureBotsWorkspace()).toEqual({ workspaceId: existing.id, path });
    expect(existing.title).toBe('My renamed bots');
    const domain = ctx.storageDomain.get('dsh_bot');
    if (!domain) throw new Error('Bot storage domain was not opened');
    const state = domain.table('registry_state');
    await state.put('bots-workspace', { botsWorkspaceId: 'stale-workspace-id' });
    await stop();
    const restarted = await start();
    expect(await restarted.registry.ensureBotsWorkspace()).toEqual({ workspaceId: existing.id, path });
    expect(native.list()).toHaveLength(1);
    expect(ctx.storageDomain.get('dsh_bot')?.table('registry_state').get('bots-workspace')).toEqual({ botsWorkspaceId: existing.id });
    expect(existing.title).toBe('My renamed bots');
  }));

  it('recreates a deleted workspace on demand and restart, preserving history, archive and unrelated workspaces',
    async () => withFacility(async ({ ctx, start, root, workspaces }) => {
    const { registry: native, headers } = await workspaces();
    const { registry, stop } = await start();
    const first = native.list()[0];
    if (!first) throw new Error('Shared Bots workspace was not created');
    const sessionId = SessionId('historical-bot');
    headers.push({ id: sessionId, cwd: first.path, createdAt: 1 });
    await first.attachSession(sessionId);
    await native.archiveSession(sessionId);
    const unrelated = await native.create(root, 'Keep this workspace');
    await registry.create({ id: 'alpha', name: 'Alpha' });
    await registry.recordActivity({ sessionId, botId: 'alpha', role: 'assistant', text: 'Historic reply', at: 1 });
    await native.delete(first.id);
    expect(native.archivedSessionIds).toEqual([sessionId]);
    const next = await registry.ensureBotsWorkspace();
    expect(next.workspaceId).not.toBe(first.id);
    expect(native.list().find((entry) => entry.id === next.workspaceId)?.sessionIds).toEqual([]);
    expect(native.archivedSessionIds).toEqual([sessionId]);
    expect((await registry.listActivity()).sessions).toHaveLength(1);
    expect((await stat(first.path)).isDirectory()).toBe(true);
    const nextEntity = native.list().find((entry) => entry.id === next.workspaceId);
    if (!nextEntity) throw new Error('Shared Bots workspace was not recreated');
    await native.delete(nextEntity.id);
    await stop();
    const restarted = await start();
    const final = await restarted.registry.ensureBotsWorkspace();
    expect(final.workspaceId).not.toBe(next.workspaceId);
    expect(native.list().find((entry) => entry.id === unrelated.id)?.title).toBe('Keep this workspace');
    expect(native.list()).toHaveLength(2);
    expect(ctx.storageDomain.get('dsh_bot')?.table('registry_state').get('bots-workspace')).toEqual({ botsWorkspaceId: final.workspaceId });
  }));

  it('keeps Bot management ready on workspace failure and retries without creating duplicate workspaces',
    async () => withFacility(async ({ start, workspaces, unit }) => {
    const { registry: native } = await workspaces();
    const create = vi.spyOn(native, 'create').mockRejectedValueOnce(new Error('Workspace backend unavailable'));
    const { registry } = await start();
    await registry.create({ id: 'alpha', name: 'Alpha' });
    expect(await registry.list()).toHaveLength(1);
    const write = vi.spyOn(unit(), 'putRecord').mockRejectedValueOnce(new Error('Bot storage unavailable'));
    await expect(registry.ensureBotsWorkspace()).rejects.toMatchObject({ code: 'store/unavailable' });
    write.mockRestore();
    expect(native.list()).toHaveLength(1);
    const result = await registry.ensureBotsWorkspace();
    expect(result.workspaceId).toBe(native.list()[0]?.id);
    expect(create).toHaveBeenCalledTimes(2); // failed startup, then one actual create
  }));

  it('ensures a private home under the public DSH home, separately from configured skill data', async () => withFacility(async ({ start, root, userDir }) => {
    const { registry, stop } = await start();
    await registry.create({ id: 'alpha', name: 'Alpha', defaultCwd: userDir });
    const expected = join(root, 'dsh-bot', 'bots', 'alpha', 'home');
    await expect(stat(expected)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await registry.ensureHome('alpha')).toEqual({ path: expected });
    expect(await registry.ensureHome('alpha')).toEqual({ path: expected });
    expect((await stat(expected)).mode & 0o777).toBe(0o700);
    await expect(registry.ensureHome('missing')).rejects.toMatchObject({ code: 'bot/not-found' });
    await expect(registry.ensureHome('../escape')).rejects.toMatchObject({ code: 'bot/invalid' });
    await stop();
    const restarted = await start();
    expect(await restarted.registry.ensureHome('alpha')).toEqual({ path: expected });
  }));

  it('validates supplied default directories before changing storage or presets', async () => withFacility(async ({ start, root, userDir, presets }) => {
    const { registry } = await start();
    const file = join(userDir, 'plain-file');
    await writeFile(file, 'Not a directory');
    const storages = join(root, 'storages');
    const credentials = join(root, 'credentials');
    await mkdir(storages, { recursive: true });
    await mkdir(credentials, { recursive: true });
    const original = await registry.create({ id: 'alpha', name: 'Alpha', defaultCwd: userDir });
    const calls = [...presets.calls];
    for (const defaultCwd of ['./relative', '', join(userDir, 'missing'), file, root, join(root, 'dsh-bot'), storages, credentials]) {
      await expect(registry.create({ id: 'beta', name: 'Beta', defaultCwd })).rejects.toMatchObject({ code: 'bot/invalid' });
      await expect(registry.update('alpha', { defaultCwd })).rejects.toMatchObject({ code: 'bot/invalid' });
    }
    expect(presets.calls).toEqual(calls);
    expect(await registry.get('alpha')).toEqual(original);
    // Unrelated updates still work when a previously saved defaultCwd later vanishes on disk.
    const ephemeral = join(userDir, 'ephemeral-project');
    await mkdir(ephemeral);
    await registry.update('alpha', { defaultCwd: ephemeral });
    await rm(ephemeral, { recursive: true });
    expect((await registry.update('alpha', { name: 'Alpha Renamed' })).name).toBe('Alpha Renamed');
    await expect(registry.update('alpha', { defaultCwd: ephemeral })).rejects.toMatchObject({ code: 'bot/invalid' });
    expect(await registry.update('alpha', { defaultCwd: null })).not.toHaveProperty('defaultCwd');
  }));

  it('preserves homes by default and deletes only explicitly requested owned homes, never defaultCwd', async () => withFacility(async ({ start, userDir }) => {
    const { registry } = await start();
    const user = join(userDir, 'chosen-directory');
    await mkdir(user); await writeFile(join(user, 'keep.txt'), 'User data');
    const original = await registry.create({ id: 'alpha', name: 'Alpha', defaultCwd: user });
    const owner = { botId: original.id, botCreatedAt: original.createdAt };
    const originalFiles = (await registry.botFiles(owner, { op: 'list' })).root;
    expect(await registry.botFileLocations(owner)).toEqual({ kind: 'fileLocations', files: originalFiles, home: null });
    const home = (await registry.ensureHome('alpha')).path;
    await writeFile(join(home, 'keep.txt'), 'Private data');
    await registry.remove('alpha');
    expect(await readFile(join(home, 'keep.txt'), 'utf8')).toBe('Private data');
    expect((await stat(originalFiles)).isDirectory()).toBe(true);
    const next = await registry.create({ id: 'alpha', name: 'Recreated', defaultCwd: user });
    const nextOwner = { botId: next.id, botCreatedAt: next.createdAt };
    await expect(registry.botFileLocations(owner)).rejects.toMatchObject({ code: 'bot/conflict' });
    const nextFiles = (await registry.botFiles(nextOwner, { op: 'list' })).root;
    expect(await registry.ensureHome('alpha')).toEqual({ path: home });
    expect(await registry.botFileLocations(nextOwner)).toEqual({ kind: 'fileLocations', files: nextFiles, home });
    await registry.remove('alpha', { deleteHome: true, deleteMemories: false });
    await expect(stat(home)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(stat(nextFiles)).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await stat(originalFiles)).isDirectory()).toBe(true);
    expect(await readFile(join(user, 'keep.txt'), 'utf8')).toBe('User data');
  }));

  it('rejects stale deletion confirmations before touching memory, homes or a recreated identity', async () => withFacility(async ({ start, memories }) => {
    const { registry } = await start();
    const original = await registry.create({ id: 'alpha', name: 'Alpha' });
    const home = (await registry.ensureHome('alpha')).path;
    await writeFile(join(home, 'keep.txt'), 'Private data');
    await memories().add({ botId: 'alpha', content: 'Remember this' });
    const snapshot = { expectedCreatedAt: original.createdAt, expectedUpdatedAt: original.updatedAt,
      deleteMemories: true, deleteHome: true };
    const updated = await registry.update('alpha', { name: 'Updated' });
    await expect(registry.remove('alpha', snapshot)).rejects.toMatchObject({ code: 'bot/conflict' });
    expect(await registry.get('alpha')).toEqual(updated);
    expect(memories().listByBot('alpha', { limit: 10 })).toHaveLength(1);
    expect(await readFile(join(home, 'keep.txt'), 'utf8')).toBe('Private data');
    await registry.remove('alpha', { deleteMemories: false, expectedCreatedAt: updated.createdAt,
      expectedUpdatedAt: updated.updatedAt });
    const recreated = await registry.create({ id: 'alpha', name: 'Recreated' });
    await memories().add({ botId: 'alpha', content: 'New private memory' });
    await expect(registry.remove('alpha', { ...snapshot, expectedUpdatedAt: recreated.updatedAt }))
      .rejects.toMatchObject({ code: 'bot/conflict' });
    expect(await registry.get('alpha')).toEqual(recreated);
    expect(memories().listByBot('alpha', { limit: 10 })).toHaveLength(1);
    expect(await readFile(join(home, 'keep.txt'), 'utf8')).toBe('Private data');
    await registry.remove('alpha', { ...snapshot, expectedCreatedAt: recreated.createdAt,
      expectedUpdatedAt: recreated.updatedAt });
    await expect(registry.get('alpha')).rejects.toMatchObject({ code: 'bot/not-found' });
    await expect(stat(home)).rejects.toMatchObject({ code: 'ENOENT' });
  }));

  it('rejects unsafe home cleanup before Bot deletion, while default deletion never touches an unowned home',
    async () => withFacility(async ({ start, root }) => {
    const { registry } = await start();
    await registry.create({ id: 'alpha', name: 'Alpha' });
    const home = join(root, 'dsh-bot', 'bots', 'alpha', 'home');
    await mkdir(join(home, '..'), { recursive: true });
    const outside = join(root, 'user-directory');
    await mkdir(outside); await writeFile(join(outside, 'keep.txt'), 'User data');
    await symlink(outside, home, 'dir');
    await expect(registry.remove('alpha', { deleteHome: true })).rejects.toMatchObject({ code: 'bot/home-removal-blocked' });
    expect((await registry.get('alpha')).name).toBe('Alpha');
    await registry.remove('alpha');
    expect(await readFile(join(outside, 'keep.txt'), 'utf8')).toBe('User data');
    expect((await stat(home)).isDirectory()).toBe(true);
  }));

  it.each(['keep', 'reviewed cleanup'] as const)('deletes with %s after reviewing a legacy home with a changed device number', async choice => withFacility(async ({ ctx, start, memories, root }) => {
    const { registry } = await start();
    Object.assign(registry, { homes: new BotHomes(root, async () => '11111111-1111-4111-8111-111111111111') });
    const bot = await registry.create({ id: 'alpha', name: 'Alpha' });
    const home = (await registry.ensureHome(bot.id)).path;
    await unlink(join(home, '..', '.home-volume.json'));
    const marker = join(home, '..', '.home-owner.json');
    const originalMarker = JSON.parse(await readFile(marker, 'utf8'));
    const legacyMarker = { ...originalMarker, dev: String(BigInt(originalMarker.dev) + 1n) };
    await writeFile(marker, JSON.stringify(legacyMarker));
    const saved = await memories().add({ botId: bot.id, content: 'Keep this memory' });
    const options = { expectedCreatedAt: bot.createdAt, expectedUpdatedAt: bot.updatedAt, deleteMemories: true };
    const owner = ctx.extend({ invocation: { peer: { principal: { kind: 'owner' } } } }).dshBots;
    const guest = ctx.extend({ invocation: { peer: { principal: { kind: 'guest' } } } }).dshBots;
    await expect(guest.remove(bot.id, { ...options, deleteHome: true })).rejects.toThrow('Owner access required');
    const refusal = await owner.remove(bot.id, { ...options, deleteHome: true }).then(() => undefined, remoteErrorOf);
    expect(refusal).toMatchObject({ code: 'bot/home-removal-review', details: { path: home, token: expect.stringMatching(/^[a-f0-9]{64}$/) } });
    if (refusal?.code !== 'bot/home-removal-review') throw new Error('Missing directory review');
    const reviewedHome = refusal.details.token;
    await expect(guest.remove(bot.id, { ...options, deleteHome: true, reviewedHome })).rejects.toThrow('Owner access required');
    await expect(owner.remove(bot.id, { ...options, deleteHome: true, reviewedHome: '0'.repeat(64) }))
      .rejects.toMatchObject({ code: 'bot/home-removal-review' });
    await expect(owner.remove(bot.id, { ...options, deleteHome: true, reviewedHome, expectedUpdatedAt: bot.updatedAt + 1 }))
      .rejects.toMatchObject({ code: 'bot/conflict' });
    expect(await registry.get(bot.id)).toEqual(bot);
    expect(memories().listByBot(bot.id, { limit: 10 })).toContainEqual(saved);
    await memories().add({ botId: bot.id, content: 'This identity is still writable' });

    if (choice === 'reviewed cleanup') {
      const updated = await registry.update(bot.id, { name: 'Revised' });
      const revisedOptions = { ...options, expectedUpdatedAt: updated.updatedAt, deleteHome: true };
      const revised = await owner.remove(bot.id, { ...revisedOptions, reviewedHome }).then(() => undefined, remoteErrorOf);
      if (revised?.code !== 'bot/home-removal-review') throw new Error('Expected the revised Bot to require a new review');
      expect(revised.details.token).not.toBe(reviewedHome);
      await owner.remove(bot.id, { ...revisedOptions, reviewedHome: revised.details.token });
      await expect(stat(home)).rejects.toMatchObject({ code: 'ENOENT' });
    } else {
      await registry.remove(bot.id, { ...options, deleteHome: false });
      expect((await stat(home)).isDirectory()).toBe(true);
      expect(JSON.parse(await readFile(marker, 'utf8'))).toEqual(legacyMarker);
    }
    await expect(registry.get(bot.id)).rejects.toMatchObject({ code: 'bot/not-found' });
  }));

  it('keeps home data and restores the preset if record deletion fails', async () => withFacility(async ({ start, unit }) => {
    const { registry } = await start();
    const original = await registry.create({ id: 'alpha', name: 'Alpha' });
    const home = (await registry.ensureHome('alpha')).path;
    await writeFile(join(home, 'keep.txt'), 'Preserved');
    const deletion = vi.spyOn(unit(), 'deleteRecord').mockRejectedValueOnce(new Error('Injected deletion failure'));
    try { await expect(registry.remove('alpha', { deleteHome: true })).rejects.toMatchObject({ code: 'store/unavailable' }); }
    finally { deletion.mockRestore(); }
    expect(await registry.get('alpha')).toEqual(original);
    expect(await readFile(join(home, 'keep.txt'), 'utf8')).toBe('Preserved');
  }));

  it('reports committed deletion separately if home ownership changes before cleanup', async () => withFacility(async ({ start, unit }) => {
    const { registry } = await start();
    await registry.create({ id: 'alpha', name: 'Alpha' });
    const home = (await registry.ensureHome('alpha')).path;
    const originalDelete = unit().deleteRecord.bind(unit());
    const deletion = vi.spyOn(unit(), 'deleteRecord').mockImplementationOnce(async (...args) => {
      const result = await originalDelete(...args);
      await rename(home, `${home}-saved`);
      await mkdir(home);
      await writeFile(join(home, 'user.txt'), 'Not our inode');
      return result;
    });
    try {
      await expect(registry.remove('alpha', { deleteHome: true })).rejects.toMatchObject({
        code: 'bot/home-cleanup-failed', message: expect.stringContaining('Bot was deleted'), details: {},
      });
    } finally { deletion.mockRestore(); }
    await expect(registry.get('alpha')).rejects.toMatchObject({ code: 'bot/not-found' });
    expect(await readFile(join(home, 'user.txt'), 'utf8')).toBe('Not our inode');
  }));

  it.each(['owner', 'guest'])('only discloses retained files to the owner after committed cleanup fails (%s)',
    async kind => withFacility(async ({ ctx, start }) => {
      const { registry } = await start();
      const bot = await registry.create({ id: 'alpha', name: 'Alpha' });
      const home = (await registry.ensureHome(bot.id)).path;
      const recoveryPath = join(home, '..', '.retained-files');
      await writeFile(join(home, 'retained.txt'), 'Private files');
      const cleanup = vi.spyOn(BotHomes.prototype, 'prepareRemoval').mockResolvedValueOnce(async () => {
        await rename(home, recoveryPath);
        throw new HomeCleanupRecovery(recoveryPath, { cause: new Error('Synthetic failure removing staged files') });
      });
      try {
        const caller = ctx.extend({ invocation: { peer: { principal: { kind } } } }).dshBots;
        const failure = await caller.remove(bot.id, { deleteHome: true }).then(() => undefined, remoteErrorOf);
        expect(failure?.code).toBe('bot/home-cleanup-failed');
        expect(failure?.details).toEqual(kind === 'owner' ? { recoveryPath } : {});
        expect(failure?.message).not.toContain(recoveryPath);
      } finally { cleanup.mockRestore(); }
      await expect(registry.get(bot.id)).rejects.toMatchObject({ code: 'bot/not-found' });
      expect(await readFile(join(recoveryPath, 'retained.txt'), 'utf8')).toBe('Private files');
    }));

  it('streams opening and coalesced catalog/activity invalidations, and drains cancelled/Host-disposed watchers',
    async () => withFacility(async ({ start }) => {
    const { registry, stop } = await start();
    const abort = new AbortController();
    const iterator = registry.watch(abort.signal)[Symbol.asyncIterator]();
    expect(await iterator.next()).toEqual({ done: false, value: { revision: 0 } });
    await registry.create({ id: 'alpha', name: 'Alpha' });
    await registry.update('alpha', { name: 'Updated' });
    // Slow readers get the latest invalidation instead of an unbounded queue.
    expect(await iterator.next()).toEqual({ done: false, value: { revision: 2 } });
    const input = { sessionId: 'session-1', botId: 'alpha', role: 'assistant' as const, text: 'Reply', at: 100, seq: 1 };
    await registry.recordActivity(input);
    expect(await iterator.next()).toEqual({ done: false, value: { revision: 3 } });
    await registry.recordActivity(input); // replay does not invalidate
    await registry.markActivityRead('session-1');
    expect(await iterator.next()).toEqual({ done: false, value: { revision: 4 } });
    const pending = iterator.next();
    abort.abort();
    expect(await pending).toEqual({ done: true, value: undefined });
    const stopped = new AbortController(); stopped.abort();
    expect(await registry.watch(stopped.signal)[Symbol.asyncIterator]().next()).toEqual({ done: true, value: undefined });
    const next = registry.watch(new AbortController().signal)[Symbol.asyncIterator]();
    expect(await next.next()).toEqual({ done: false, value: { revision: 4 } });
    const waiting = next.next();
    await stop();
    expect(await waiting).toEqual({ done: true, value: undefined });
  }));

  it('validates configurable activity retention limits', () => {
    expect(Config({})).toMatchObject({ activityMaxSessionsPerBot: 50, activityMaxSessionsTotal: 1000 });
    for (const field of ['activityMaxSessionsPerBot', 'activityMaxSessionsTotal']) {
      for (const value of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
        expect(() => Config({ [field]: value })).toThrow();
      }
      expect(Config({ [field]: 2 })).toHaveProperty(field, 2);
    }
  });

  it('keeps the preset creation identity equal to storage across delayed activation', async () => withFacility(async ({ start, presets }) => {
    const { registry } = await start();
    const now = vi.spyOn(Date, 'now').mockReturnValue(100);
    let generationCreatedAt = 0;
    presets.beforeRegister = async () => {
      generationCreatedAt = registry.presetBot('alpha').createdAt;
      now.mockReturnValue(200);
    };
    try {
      const bot = await registry.create({ id: 'alpha', name: 'Alpha' });
      expect(bot.createdAt).toBe(generationCreatedAt);
      await registry.recordActivity({ sessionId: 'session-1', botId: 'alpha', role: 'assistant',
        text: 'Completed', at: 200, seq: 1, expectedBotCreatedAt: generationCreatedAt });
      expect((await registry.listActivity()).sessions[0]).toMatchObject({ unread: true, lastMessage: { preview: 'Completed' } });
    } finally { now.mockRestore(); }
  }));

  it('rejects old Agent activity after same-id recreation when the clock does not advance', async () => withFacility(async ({ start }) => {
    const { registry } = await start();
    const now = vi.spyOn(Date, 'now').mockReturnValue(100);
    try {
      const old = await registry.create({ id: 'alpha', name: 'Old' });
      await registry.remove('alpha');
      now.mockReturnValue(50);
      const current = await registry.create({ id: 'alpha', name: 'New' });
      expect(current.createdAt).toBeGreaterThan(old.createdAt);
      await registry.recordActivity({ sessionId: 'old-session', botId: 'alpha', role: 'assistant', text: 'Late',
        at: 100, seq: 1, expectedBotCreatedAt: old.createdAt });
      expect((await registry.listActivity()).sessions).toEqual([]);
      await registry.recordActivity({ sessionId: 'new-session', botId: 'alpha', role: 'assistant', text: 'Current',
        at: 100, seq: 1, expectedBotCreatedAt: current.createdAt });
      expect((await registry.listActivity()).sessions).toHaveLength(1);
    } finally { now.mockRestore(); }
  }));

});

it('keeps healthy main-conversation previews and historical rows when a single main lookup fails, then recovers', async () => withFacility(async ({ start }) => {
  const { registry } = await start();
  for (const id of ['alpha', 'beta']) {
    const bot = await registry.create({ id, name: id });
    await registry.recordActivity({ botId: id, expectedBotCreatedAt: bot.createdAt, sessionId: `${id}-main`, role: 'assistant', text: id, at: 3 });
  }
  let offline = true;
  registry.mainSessions = { find: async (id: string) => {
    if (offline && id === 'beta') throw Error('Unavailable main');
    return { sessionId: `${id}-main` };
  } } as unknown as NonNullable<typeof registry.mainSessions>;
  const partial = await registry.listActivity();
  expect(partial.sessions).toHaveLength(2);
  expect(partial.bots.find(row => row.botId === 'alpha')).toMatchObject({ unreadCount: 1, latest: { preview: 'alpha' } });
  expect(partial.bots.find(row => row.botId === 'beta')).toEqual({ botId: 'beta', lastActivityAt: 0, unreadCount: 0, mainSessionState: 'unavailable' });
  offline = false;
  expect((await registry.listActivity()).bots.find(row => row.botId === 'beta')).toEqual({ botId: 'beta', lastActivityAt: 3, unreadCount: 1,
    latest: { sessionId: 'beta-main', role: 'assistant', preview: 'beta', at: 3 } });
}));
