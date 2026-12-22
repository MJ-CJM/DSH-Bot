import type { Agent } from '@deepseek-ai/dsh-agent';
import { bindings } from '../src/host/data-flow/agent-binding.js';
import { vault, vaultName } from '../src/host/owned-skills/vault.js';
import { CapabilitiesRemote } from '../lib/host/capabilities/remote.js';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import { describe, expect, it, vi } from 'vitest';
import { Capabilities } from '../src/host/capabilities/service.js';
import type { DshBotRegistry } from '../src/host/registry.js';
vi.mock('../src/host/bot-context.js', () => ({ getBotBinding: (agent: { fixtureBinding: unknown }) => agent.fixtureBinding }));
const key = { botId: 'alpha', botCreatedAt: 1 };
const content = '---\nname: review\ndescription: Review changes\n---\n\nCheck changes carefully.\n';
async function fixture(run: (f: Awaited<ReturnType<typeof setup>>) => Promise<void>) {
  const f = await setup(); try { await run(f); } finally { await f.service.close(); await f.ctx.fiber.dispose(); await rm(f.root, { recursive: true, force: true }); }
}
async function setup() {
  const base = join(process.cwd(), '../../.dsh-dev/capabilities-tests'); await mkdir(base, { recursive: true });
  const root = await mkdtemp(join(base, 'case-')); const ctx = new Context();
  const bot = { id: 'alpha', createdAt: 1, skills: { extraDirs: ['/configured-only'] } };
  const registry = { get: async () => bot, config: { dataDir: root }, mainSessions: { find: async () => ({ sessionId: 'main' }) } } as unknown as DshBotRegistry;
  const llm = { listProviders: vi.fn(() => [{ id: 'mock', name: 'Mock provider' }]),
    listModels: vi.fn(async () => [{ provider: 'mock', id: 'small', name: 'Small', inputModalities: ['text'] }]),
    resolveModelInfo: vi.fn(async () => ({ provider: 'mock', id: 'small', name: 'Small', reasoning: { efforts: [{ id: 'high', name: 'High' }] } })),
    discoverModels: vi.fn(), generate: vi.fn() };
  ctx.provide('llm', llm as never); const agents = { get: vi.fn<() => unknown>(() => undefined) }; ctx.provide('agents', agents as never);
  const service = new Capabilities(ctx, registry); return { root, ctx, bot, registry, llm, agents, service, skillsPath: join(root, 'bots/alpha/skills') };
}
describe('public capability bridge and own skill management', () => {
  it('reads workspace metadata without loading skills, memory bodies or starting a session', async () => fixture(async f => {
    const expected = { provider: 'fixture', model: 'default' };
    const pending = { ...expected, model: 'selected' };
    const logged = { ...expected, model: 'last' };
    const bound = vi.fn<() => { sessionId: string } | undefined>(() => ({ sessionId: 'main' }));
    Object.assign(f.registry.mainSessions ?? {}, { boundMainSnapshot: bound });
    f.ctx.provide('agentDefaultModel', { currentSelection: () => expected } as never);
    const stateOf = vi.fn<() => { pending: typeof pending | null }>(() => ({ pending }));
    f.ctx.provide('sessionProjections', { stateOf } as never);
    const get = vi.fn(() => ({ header: { cwd: '/project' }, requestHeader: () => ({ config: logged }) }));
    f.ctx.provide('sessions', { get } as never);
    const read = () => f.service.request({ action: 'workspace', bot: key });
    expect(await read()).toMatchObject({ kind: 'workspace', defaultModel: expected, mainSessionId: 'main', sessionCwd: '/project',
      sessionModel: { ...pending, source: 'pending' }, roots: { files: expect.arrayContaining([
        { path: expect.stringMatching(/AGENTS[.]md$/), state: expect.stringMatching(/present|absent|unknown/) },
      ]) }, homeLocation: expect.stringMatching(/alpha[/]home$/) });
    stateOf.mockReturnValue({ pending: null });
    expect(await read()).toMatchObject({ sessionModel: { ...logged, source: 'lastUsed' } });
    bound.mockReturnValue(undefined);
    expect(await read()).toMatchObject({ sessionModel: undefined });
    expect(get).toHaveBeenCalledTimes(2);
    expect(f.agents.get).not.toHaveBeenCalled();
    expect(f.llm.generate).not.toHaveBeenCalled();
    await expect(readFile(f.skillsPath)).rejects.toMatchObject({ code: 'ENOENT' });
    vi.spyOn(f.registry, 'get').mockResolvedValueOnce(f.bot as never).mockResolvedValueOnce({ ...f.bot, createdAt: 2 } as never);
    await expect(read()).rejects.toThrow();
  }));
  it('lists only registered adapters and advertised models without discovery or generation', async () => fixture(async f => {
    expect(await f.service.request({ action: 'models' })).toMatchObject({ kind: 'models', providers: [{ id: 'mock', available: true, models: [{ id: 'small' }] }] });
    expect(await f.service.request({ action: 'modelInfo', provider: 'mock', model: 'small' })).toMatchObject({ kind: 'modelInfo', model: { reasoning: { efforts: [{ id: 'high' }] } } });
    await expect(f.service.request({ action: 'modelInfo', provider: 'mock', model: 'forged' })).rejects.toThrow();
    expect(f.llm.discoverModels).not.toHaveBeenCalled(); expect(f.llm.generate).not.toHaveBeenCalled();
  }));
  it('shows adapter catalog failure explicitly without presenting a loaded empty provider', async () => fixture(async f => {
    f.llm.listModels.mockRejectedValue(new Error('private adapter failure'));
    expect(await f.service.request({ action: 'models' })).toEqual({ kind: 'models', providers: [{ id: 'mock', name: 'Mock provider', available: false, models: [] }] });
  }));
  it('distinguishes configured skill roots from live scoped loading and tool visibility', async () => fixture(async f => {
    expect(await f.service.request({ action: 'inspect', bot: key })).toMatchObject({ online: false, skillsAvailable: false, skills: [], extraDirs: ['/configured-only'], tools: [] });
    const list = vi.fn(async () => [{ name: 'native-review', description: 'Loaded by native provider', provider: 'filesystem' }]);
    const agent = { fixtureBinding: key, ctx: { get: (name: string) => name === 'skills' ? { list } : undefined,
      tools: { schemas: () => [{ name: 'read_file' }] } } };
    f.agents.get.mockReturnValue(agent);
    expect(await f.service.request({ action: 'inspect', bot: key })).toMatchObject({ online: true, skillsAvailable: true, skills: [{ name: 'native-review' }], tools: ['read_file'] });
    expect(list).toHaveBeenCalledWith({ scope: agent, cwd: undefined });
  }));
  it('reports existing main data-flow restrictions without mutating labels or exposing lineage records', async () => fixture(async f => {
    const label = { readers: [], originTrust: 'candidate', sourceVersions: ['private-version'], restrictions: ['no-egress', 'revoked'], grants: [] };
    const read = vi.fn(() => label), before = JSON.stringify(label);
    Object.assign(f.registry, { memoryOutlets: { label: read } });
    const result = await f.service.request({ action: 'inspect', bot: key });
    expect(result).toMatchObject({ mainSessionId: 'main', dataFlow: { state: 'restricted', reasons: ['no-egress', 'revoked', 'unknown-lineage', 'reader-mismatch'] } });
    expect(read).toHaveBeenCalledWith('main'); expect(JSON.stringify(label)).toBe(before);
    expect(JSON.stringify(result)).not.toContain('private-version');
  }));
  it('requires explicit fresh action, passes exact generation/main CAS and returns the created native address', async () => fixture(async f => {
    const fresh = vi.fn(async () => ({ sessionId: 'new-native-main' })); Object.assign(f.registry.mainSessions ?? {}, { fresh });
    await f.service.request({ action: 'inspect', bot: key }); expect(fresh).not.toHaveBeenCalled();
    expect(await f.service.request({ action: 'freshConversation', bot: key, expectedSessionId: 'main' })).toEqual({ kind: 'conversation', sessionId: 'new-native-main' });
    expect(fresh).toHaveBeenCalledExactlyOnceWith('alpha', 1, 'main');
    await expect(f.service.request({ action: 'freshConversation', bot: { ...key, botCreatedAt: 99 }, expectedSessionId: 'main' })).rejects.toThrow();
    expect(fresh).toHaveBeenCalledTimes(1);
  }));
  it('routes an owner directory selection to the exact live main and forwards write consent', async () => fixture(async f => {
    const agent = { session: { id: 'main' } };
    f.agents.get.mockReturnValue(agent);
    const change = vi.fn(async () => '/selected');
    Object.assign(f.registry.mainSessions ?? {}, { boundSessionId: () => 'main', changeWorkingDirectory: change });
    const request = { action: 'setWorkingDirectory' as const, bot: key, sessionId: 'main', expectedCwd: '/before', path: '/selected' };
    for (const stale of [{ sessionId: 'other' }, { bot: { ...key, botCreatedAt: 99 } }, { path: 'relative' }])
      await expect(f.service.request({ ...request, ...stale })).rejects.toThrow();
    expect(change).not.toHaveBeenCalled();
    await f.service.request(request);
    expect(change).toHaveBeenLastCalledWith(agent, key, '/before', '/selected', false, undefined);
    expect(await f.service.request({ ...request, allowWorkspaceWrite: true })).toEqual({ kind: 'workingDirectory', sessionId: 'main', cwd: '/selected' });
    expect(change).toHaveBeenLastCalledWith(agent, key, '/before', '/selected', true, undefined);
  }));
  it('creates, reads and edits own SKILL.md with hash CAS; stale editor cannot overwrite', async () => fixture(async f => {
    const first = await f.service.request({ action: 'skillWrite', bot: key, name: 'review', content, expectedHash: null });
    if (first.kind !== 'skill') throw new Error('Missing receipt');
    expect(first.hash).toBeTruthy();
    expect(await f.service.request({ action: 'skillRead', bot: key, name: 'review' })).toEqual(first);
    await expect(f.service.request({ action: 'skillWrite', bot: key, name: 'review', content: `${content}stale`, expectedHash: null })).rejects.toThrow();
    expect(await readFile(join(f.skillsPath, 'review/SKILL.md'), 'utf8')).toBe(content);
    const changed = await f.service.request({ action: 'skillWrite', bot: key, name: 'review', content: `${content}Update`, expectedHash: first.hash });
    if (changed.kind !== 'skill' || !changed.hash) throw new Error('Missing updated receipt');
    await writeFile(join(f.skillsPath, 'review/asset.txt'), 'Preserved');
    await f.service.request({ action: 'skillRemove', bot: key, name: 'review', expectedHash: changed.hash });
    expect(await readFile(join(f.skillsPath, 'review/asset.txt'), 'utf8')).toBe('Preserved');
    expect(await f.service.request({ action: 'inspect', bot: key })).toMatchObject({ ownSkills: [] });
  }));
  it('rejects traversal, symlink, stale Bot generation, and invalid frontmatter', async () => fixture(async f => {
    await expect(f.service.request({ action: 'skillRead', bot: key, name: '../outside' })).rejects.toThrow();
    await f.service.request({ action: 'inspect', bot: key });
    const outside = join(f.root, 'outside'); await mkdir(outside); await writeFile(join(outside, 'SKILL.md'), 'SECRET');
    await symlink(outside, join(f.skillsPath, 'linked'));
    await expect(f.service.request({ action: 'skillRead', bot: key, name: 'linked' })).rejects.toThrow();
    await expect(f.service.request({ action: 'skillWrite', bot: key, name: 'review', content: 'invalid', expectedHash: null })).rejects.toThrow();
    f.bot.createdAt = 2; await expect(f.service.request({ action: 'inspect', bot: key })).rejects.toThrow();
    expect(await readFile(join(outside, 'SKILL.md'), 'utf8')).toBe('SECRET');
  }));
});

describe('owner-only Bot skill previews', () => {
  it('loads verified entries only and never opens drafts, stale identities, or private editing', async () => fixture(async f => {
    f.registry.config.selfSkillBotIds = [key.botId];
    const store = vault(f.registry.config, key);
    const agent = { session: { id: 'test' } } as unknown as Agent;
    bindings.set(agent, key);
    const skill = { name: `1-${'x'.repeat(70)}`, description: 'Sample description', content: 'Sample body' };
    const id = await store.draft(agent, skill, 'test');
    const list = { action: 'ownedSkills', bot: key } as const;
    const preview = { action: 'previewSkill', bot: key, name: skill.name } as const;
    expect(await f.service.request(list)).toEqual({ kind: 'ownedSkills', readOnly: true, items: [] });
    await expect(f.service.request(preview)).rejects.toThrow();
    await store.activate(skill.name, id, 'verified');
    const items = await f.service.request(list);
    expect(items).toEqual({ kind: 'ownedSkills', readOnly: true, items: [{ name: skill.name, description: skill.description }] });
    expect(await f.service.request(preview)).toEqual({ kind: 'previewSkill', name: skill.name, content: skill.content });
    expect(await f.service.request({ action: 'inspect', bot: key })).toMatchObject({ privateSkills: true, ownSkills: [skill.name] });
    await expect(f.service.request({ ...preview, bot: { ...key, botCreatedAt: 2 } })).rejects.toThrow();
    await expect(f.service.request({ action: 'skillRead', bot: key, name: 'foo' })).rejects.toThrow();
    await expect(f.service.request({ action: 'skillWrite', bot: key, name: 'foo', content, expectedHash: null })).rejects.toThrow();
    await writeFile(join(f.root, vaultName, 'alpha', '1', `${skill.name}.active`), '{}');
    await expect(f.service.request(preview)).rejects.toThrow();
    await expect(f.service.request(list)).rejects.toThrow();
    expect(f.llm.generate).not.toHaveBeenCalled();
  }));
  it('does not read another location or invent a directory when previewing ordinary skills', async () => fixture(async f => {
    const list = { action: 'ownedSkills', bot: key } as const;
    expect(await f.service.request(list)).toMatchObject({ items: [], readOnly: false });
    await expect(readFile(f.skillsPath)).rejects.toMatchObject({ code: 'ENOENT' });
    await mkdir(join(f.skillsPath, 'review'), { recursive: true });
    await writeFile(join(f.skillsPath, 'review', 'SKILL.md'), content);
    await symlink(join(f.skillsPath, 'review'), join(f.skillsPath, 'redirect'));
    expect(await f.service.request(list)).toMatchObject({ items: [{ name: 'review', description: 'Review changes' }] });
    expect(await f.service.request({ action: 'previewSkill', bot: key, name: 'review' })).toMatchObject({ content });
    for (const name of ['../review', 'redirect', 'absent'])
      await expect(f.service.request({ action: 'previewSkill', bot: key, name })).rejects.toThrow();
  }));
  it('rejects preview requests without an owner principal', async () => {
    const request = vi.fn();
    const remote = Object.assign(Object.create(CapabilitiesRemote.prototype), {
      ctx: { invocation: { peer: { principal: { kind: 'guest' } } } }, capabilities: { request },
    }) as CapabilitiesRemote;
    await expect(remote.request({ action: 'ownedSkills', bot: key })).rejects.toThrow();
    await expect(remote.request({ action: 'previewSkill', bot: key, name: 'review' })).rejects.toThrow('Owner access required');
    expect(request).not.toHaveBeenCalled();
  });
});
