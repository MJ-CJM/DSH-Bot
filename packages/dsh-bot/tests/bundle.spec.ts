import { required } from './fixtures/required.js';
import type {} from '@deepseek-ai/dsh-jobs';
import { readFileSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire, SourceMap } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { Context } from '@deepseek-ai/cordis';
import Storage from '@deepseek-ai/dsh-storage';
import * as storageDomain from '@deepseek-ai/dsh-storage-domain';
import * as storageJson from '@deepseek-ai/dsh-storage-json';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';
import ToolRuntime from '@deepseek-ai/dsh-tools';
import { describe, expect, it, vi } from 'vitest';
import { assertClientInput } from '../build/client-policy.js';
import * as host from '../lib/index.js';
import en from '../locale/en.json';
import zh from '../locale/zh.json';
import * as primitives from './client/platform-primitives.js';
import * as inputTrigger from './client/platform-input-trigger.js';

const require = createRequire(import.meta.url);

describe('built bundle contract', () => {
  it('excludes all test/spike registrars from the publish allowlist and production entry', () => {
    const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    expect(manifest.files).not.toContain('tests'); expect(manifest.files).not.toContain('scripts');
    expect(manifest.files).not.toContain('spikes');
    const text = readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8') + readFileSync(new URL('../lib/host/index.js', import.meta.url), 'utf8');
    expect(text).not.toMatch(/b2b-(?:spike|host|release)-profile|fixture-approved|B2B_PERSONA/);
  });
  it('distributes relocatable Client CSS labels and sourcemaps without the build checkout path', () => {
    const packageRoot = fileURLToPath(new URL('../', import.meta.url)).replace(/\/$/, '');
    for (const file of ['client.js', 'client.js.map']) {
      const text = readFileSync(new URL(`../lib/${file}`, import.meta.url), 'utf8');
      expect(text).not.toContain(packageRoot);
    }
  });
  it('allows only package Client code and the exact public Remote helper', () => {
    const packageRoot = fileURLToPath(new URL('../', import.meta.url));
    const remoteInfo = require.resolve('@deepseek-ai/dsh-typert-protocol/remote-info');
    const allowed = new Set([remoteInfo]);
    expect(() => assertClientInput(join(packageRoot, 'src/shared/remote-contract.ts'), packageRoot, allowed)).not.toThrow();
    expect(() => assertClientInput(remoteInfo, packageRoot, allowed)).not.toThrow();
    expect(() => assertClientInput(join(packageRoot, 'src/host/registry.ts'), packageRoot, allowed)).toThrow('Host module');
    expect(() => assertClientInput(require.resolve('@deepseek-ai/dsh-typert-protocol'), packageRoot, allowed))
      .toThrow('unapproved dependency');
    expect(() => assertClientInput(require.resolve('zod'), packageRoot, allowed)).toThrow('unapproved dependency');
    expect(() => assertClientInput(join(packageRoot, '../../spikes/fixture.ts'), packageRoot, allowed))
      .toThrow('outside this package');
  });

  it.each([true, false, 'corrupt-memory', 'corrupt-transfer'])('loads Host case %s and disposes exactly once', async nativeEnabled => {
    const isolatedHome = fileURLToPath(new URL('../../../.dsh-dev/', import.meta.url));
    await mkdir(isolatedHome, { recursive: true });
    const root = await mkdtemp(join(isolatedHome, 't04-bundle-'));
    const previousHome = process.env.DSH_HOME;
    process.env.DSH_HOME = root;
    const ctx = new Context();
    const messages: unknown[] = [];
    ctx.logger.exporter({ export: (message) => messages.push(message.args.length === 1 ? message.args[0] : message.args) });
    try {
      await ctx.plugin(Storage).await();
      await ctx.plugin(storageJson, { root }).await();
      await ctx.plugin(storageDomain, { backend: 'json' }).await();
      await ctx.plugin(SystemPrompt, {}).await();
      await ctx.plugin(ToolRuntime, { mode: 'native' }).await();
      ctx.provide('agentPresets', {
        async register(definition: { id: string }) { expect(definition.id).toBe('dsh-bot-group-root'); return async () => {}; },
        list: () => [],
      } as unknown as Context['agentPresets']);
      ctx.provide('loader', { await: async () => {} } as unknown as Context['loader']);
      ctx.provide('agents', { get: () => undefined } as unknown as Context['agents']);
      // This bundle test verifies activation/cleanup only; the real execution
      // services are exercised separately by automation-profile.mts.
      ctx.provide('sessionController', {} as Context['sessionController']);
      ctx.provide('sessionPersistence', {} as Context['sessionPersistence']);
      ctx.provide('sessions', {} as Context['sessions']);
      ctx.provide('workspaceRegistry', {} as Context['workspaceRegistry']);
      if (nativeEnabled) ctx.provide('schedule', { catalog: async () => [] } as unknown as Context['schedule']);
      ctx.provide('subagents', {} as Context['subagents']);
      ctx.provide('jobs', { attachController: () => () => {} } as unknown as Context['jobs']);
      const registrations: string[] = [];
      ctx.provide('typert', {
        register(contribution: { package: string }) {
          registrations.push(contribution.package);
          return async () => { registrations.splice(registrations.indexOf(contribution.package), 1); };
        },
      } as unknown as Context['typert']);
      if (nativeEnabled === 'corrupt-memory') await writeFile(join(root, 'dsh_bot_reference_memory.json'), '{synthetic-invalid');
      if (nativeEnabled === 'corrupt-transfer') await writeFile(join(root, 'dsh_bot_workspace.json'), '{synthetic-invalid');
      const fork = ctx.plugin(host, { seedExamples: false, dataDir: root, presetIdPrefix: 'bot-', presetOrder: 50 });
      await fork.await();
      // Host startup opens its durable domains while other test workers use the same disk.
      await vi.waitFor(() => {
        const failure = messages.find((message) => typeof message === 'string'
          && message.startsWith('[dsh-bot] startup failed bot='));
        if (typeof failure === 'string') throw new Error(failure);
        expect(messages).toContain('[dsh-bot] loaded');
      }, { timeout: 3000 });
      expect(await ctx.dshBotProactive.status()).toMatchObject({ state: 'disabled' });
      expect(registrations).toEqual(['dsh-bot/automation', 'dsh-bot', 'dsh-bot/proactive', 'dsh-bot/integrations', 'dsh-bot/messaging', 'dsh-bot/workspace',
        'dsh-bot/optional-v1', 'dsh-bot/collaboration', 'dsh-bot/supergroup', 'dsh-bot/groups', 'dsh-bot/town', 'dsh-bot/capabilities']);
      if (nativeEnabled === 'corrupt-memory') expect(ctx.get('dshBotReferenceMemory')).toBeUndefined();
      if (nativeEnabled === 'corrupt-transfer') expect(ctx.get('dshBotWorkspace')).toBeUndefined();
      await fork.dispose();
      await fork.dispose();
      expect(registrations).toEqual([]);
      expect(messages.filter((message) => message === '[dsh-bot] unloaded')).toHaveLength(1);
    } finally {
      try { await ctx.fiber.dispose(); } finally {
        if (previousHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = previousHome;
        await rm(root, { recursive: true, force: true });
      }
    }
  });

  it('registers a lazy Client factory using only the supplied platform require', () => {
    const source = readFileSync(require.resolve('dsh-botgroup/client'), 'utf8');
    expect(source.startsWith('window.__ModuleLoader__.load(')).toBe(true);
    const registrations: {
      id: string;
      factory: (require: (id: string) => unknown) => { inject: string[]; apply: unknown };
    }[] = [];
    runInNewContext(source, {
      window: { __ModuleLoader__: { load: (entry: typeof registrations[number]) => registrations.push(entry) } },
    }, { timeout: 1000 });
    expect(registrations).toHaveLength(1);
    const entry = registrations[0];
    expect(entry?.id).toBe('dsh-botgroup');
    const requests: string[] = [];
    const plugin = entry?.factory((id) => {
      requests.push(id);
      if (id === '@deepseek-ai/dsh-client-ui-primitives') return primitives;
      if (id === '@deepseek-ai/dsh-client-ui-input-trigger/client') return inputTrigger;
      if (!['@deepseek-ai/cordis', 'react', 'react-dom', 'react/jsx-runtime', 'zod'].includes(id)) throw new Error(`Unexpected platform import: ${id}`);
      return require(id);
    });
    expect([...new Set(requests)].sort()).toEqual(['@deepseek-ai/cordis', '@deepseek-ai/dsh-client-ui-input-trigger/client', '@deepseek-ai/dsh-client-ui-primitives', 'react', 'react-dom', 'react/jsx-runtime', 'zod']);
    expect(plugin?.inject).toEqual(['slots', 'locale', 'remote', 'uiWorkspace', 'workspaces', 'sessions', 'layout']);
    expect(typeof plugin?.apply).toBe('function');
  });

  it('ships a linked source map with original sources and correct wrapper offsets', () => {
    const clientPath = require.resolve('dsh-botgroup/client');
    const source = readFileSync(clientPath, 'utf8');
    expect(source).toMatch(/\/\/# sourceMappingURL=client\.js\.map\s*$/);
    const payload = JSON.parse(readFileSync(`${clientPath}.map`, 'utf8'));
    expect(payload.version).toBe(3);
    const dependencySources = payload.sources.filter((path: string) => path.includes('/node_modules/'));
    expect(dependencySources).toHaveLength(7);
    const publicDependency = new RegExp(`@deepseek-ai/(${[
      'dsh-typert-protocol/lib/types/remote-info\\.js', 'dsh-schedule/lib/typert\\.remote-client\\.js',
      'dsh-subagent/lib/typert\\.remote-client\\.js', 'dsh-permission-presets/lib/typert\\.remote-client\\.js',
      'dsh-session/lib/types/surface\\.js', 'schemastery/lib/index\\.mjs', 'cosmokit/lib/index\\.js',
    ].join('|')})$`);
    expect(dependencySources.every((path: string) => publicDependency.test(path))).toBe(true);
    expect(payload.sources.some((path: string) => /\/(?:host|spikes)\//.test(path))).toBe(false);
    const marker = '"dsh-bot: sidebar entry"';
    const markerIndex = source.indexOf(marker);
    expect(markerIndex).toBeGreaterThan(0);
    const markerPrefix = source.slice(0, markerIndex).split('\n');
    const generatedLine = markerPrefix.length - 1;
    const generatedColumn = (markerPrefix.at(-1) ?? '').length;
    expect(generatedLine).toBeGreaterThan(0);
    const entry = new SourceMap(payload).findEntry(generatedLine, generatedColumn);
    if (!('originalSource' in entry) || !('originalLine' in entry)) {
      throw new Error('Client registration marker is not mapped to its original source');
    }
    expect(entry.originalSource).toMatch(/src\/client\/index\.tsx$/);
    const sourceIndex = payload.sources.indexOf(entry.originalSource);
    const originalLines = payload.sourcesContent[sourceIndex].split('\n');
    expect(originalLines[entry.originalLine]).toContain("'dsh-bot: sidebar entry'");
  });

  it('ships component-owned theme CSS without literal colors or embedded shared runtimes', () => {
    const source = readFileSync(require.resolve('dsh-botgroup/client'), 'utf8');
    const payload = JSON.parse(readFileSync(`${require.resolve('dsh-botgroup/client')}.map`, 'utf8'));
    expect(source).toContain('--dsw-alias-bg-layer-1');
    expect(source).toContain('bots_page');
    // Brand artwork uses the approved repository asset's fixed colors. UI
    // styles still use theme tokens; no other source may introduce literals.
    const asset = readFileSync(fileURLToPath(new URL('../assets/logo.svg', import.meta.url)), 'utf8');
    const palette = new Set([...asset.matchAll(/fill="(#[\da-f]{6})"/gi)].map(match => required(match[1]).toLowerCase()));
    const map = new SourceMap(payload);
    for (const match of source.matchAll(/#[\da-f]{6}\b/gi)) {
      const prefix = source.slice(0, match.index), lines = prefix.split('\n');
      const entry = map.findEntry(lines.length - 1, required(lines.at(-1)).length);
      expect('originalSource' in entry && entry.originalSource).toMatch(/src\/client\/components\/BrandMark\.tsx$/);
      expect(palette.has(match[0].toLowerCase())).toBe(true);
    }
    expect(payload.sources.some((path: string) => /node_modules\/(@deepseek-ai\/cordis|react(?:-dom)?|zod)\//.test(path))).toBe(false);
    // Only the ref-counted useStyleSheet helper may create <style> elements; no bundler/dependency side-effect injections.
    const styleCreates = [...source.matchAll(/createElement\(["']style["']\)/g)];
    expect(styleCreates.length).toBeLessThanOrEqual(1);
    for (const match of styleCreates) {
      const prefix = source.slice(0, match.index), lines = prefix.split('\n');
      const entry = map.findEntry(lines.length - 1, (lines.at(-1) ?? '').length);
      expect('originalSource' in entry && entry.originalSource).toMatch(/src\/client\/use-style-sheet\.ts$/);
    }
  });

  it('exports matching bilingual resources and an SVG within the icon limit', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort());
    expect(Object.keys(en.meta).sort()).toEqual(Object.keys(zh.meta).sort());
    expect(Object.keys(en.ui).sort()).toEqual(Object.keys(zh.ui).sort());
    expect(Object.keys(en.tools).sort()).toEqual(Object.keys(zh.tools).sort());
    for (const dictionary of [en.tools, zh.tools]) {
      expect(Object.keys(dictionary).sort()).toEqual([
        'bot_computer.description', 'bot_computer.only', 'bot_computer.unavailable',
        'bot_context.notAttached',
        'bot_delegate.accepted', 'bot_delegate.approval', 'bot_delegate.approvalOff', 'bot_delegate.continuationBlocked', 'bot_delegate.description', 'bot_delegate.guidance', 'bot_delegate.scopedGuidance', 'bot_delegate.selfGuidance',
        'bot_dispatch_agent.description', 'bot_dispatch_agent.project',
        'bot_follow_up.approval', 'bot_follow_up.description', 'bot_follow_up.guidance',
        'bot_group_recall.description', 'bot_group_recall.guidance',
        'bot_harmony_verify.action', 'bot_harmony_verify.description', 'bot_harmony_verify.leader', 'bot_harmony_verify.workerWorkspace',
        'bot_manage.approval.combined', 'bot_manage.approval.create', 'bot_manage.approval.defaultCwdPreview', 'bot_manage.approval.delete',
        'bot_manage.approval.deleteMemories', 'bot_manage.approval.keepMemories', 'bot_manage.approval.personaPreview',
        'bot_manage.approval.selfDelete', 'bot_manage.approval.selfUpdate', 'bot_manage.approval.update',
        'bot_memory.confirm.approval', 'bot_message.answersNotSent', 'bot_message.approval', 'bot_message.approvalOffNotice', 'bot_message.approvalOffReply', 'bot_message.approvalOffSend', 'bot_message.description', 'bot_message.dispatchScope', 'bot_message.engineFailed', 'bot_message.engineReview', 'bot_message.engineScope', 'bot_message.exchangeClosed', 'bot_message.exchangeTimedOut', 'bot_message.failedError', 'bot_message.failedModel', 'bot_message.failedStopped', 'bot_message.fullAccessDispatchGuidance', 'bot_message.fullAccessGuidance', 'bot_message.interruptWarning', 'bot_message.peerGuidance', 'bot_message.progressEvidence', 'bot_message.progressReceipt', 'bot_message.queryProgress', 'bot_message.queryResult',
        'bot_message.recall.ambiguous', 'bot_message.recall.closed', 'bot_message.recall.failed', 'bot_message.recall.missing', 'bot_message.recall.pending', 'bot_message.recall.unknown', 'bot_message.reportReceipt', 'bot_message.reportScope', 'bot_message.requestReport', 'bot_message.scopedFailed', 'bot_message.scopedGuidance', 'bot_message.scopedNotSent', 'bot_message.scopedStatusUnavailable', 'bot_message.tooLarge', 'bot_notify.approval', 'bot_notify.description',
        'bot_supergroup.collaborationGuidance', 'bot_supergroup.collaborationRevoked', 'bot_supergroup.description', 'bot_supergroup.identity', 'bot_supergroup.instructions',
        'bot_supergroup.messageDraftInstructions', 'bot_supergroup.messageEmptyReply', 'bot_supergroup.messageFailed', 'bot_supergroup.messageNotified', 'bot_supergroup.messageReceiverInstructions',
        'bot_supergroup.scope', 'bot_supergroup.taskQuestion', 'bot_supergroup.textToolBoundary', 'bot_supergroup.unadmittedInput',
        'group_message.debate', 'group_message.followup', 'group_message.reviewAccept', 'group_message.reviewConditional', 'group_message.reviewReject', 'group_message.reviewDefer', 'group_message.reviewBasis', 'group_message.speakingOrder', 'group_message.criteria', 'group_message.missingSpeech', 'group_message.reviewDeclined', 'group_message.reviewIncomplete',
        'dataFlow.delegate.approval', 'dataFlow.export.approval', 'dataFlow.message.approval', 'group_message.approvalGuidance', 'group_message.description', 'group_message.development', 'group_message.expertGuidance', 'group_message.leader', 'group_message.leaderApprovalDenied', 'group_message.leaderIncomplete', 'group_message.leaderUnsent', 'group_message.checkExcerpts', 'group_message.receiptConflict', 'group_message.conflictingVerdict', 'group_message.nativeDenied', 'group_message.unchangedRepair', 'group_message.unverifiedRun', 'group_message.plan', 'group_message.planHeld', 'group_message.buildStep', 'group_message.qaStep', 'group_message.implementationWritten', 'group_message.noWrite', 'group_message.noTests', 'group_message.testsNotRun', 'group_message.planRejected', 'group_message.record', 'group_message.repair', 'group_message.confirmExamples', 'group_message.review', 'group_message.reviewBlocked', 'group_message.reviewHeld', 'group_message.reviewMismatch', 'group_message.reviewInputs', 'group_message.runFailed', 'list_agents.scopedGuidance', 'schedule.guidance', 'subagent.callerGuidance', 'subagent.rootGuidance', 'subagent.workspaceGuidance', 'workspace.grantGuidance',
        'bot_supergroup.assignmentDraft', 'bot_supergroup.assignmentWorker', 'bot_supergroup.assignmentWorkspace', 'bot_supergroup.dispatchMaterialUnapproved', 'bot_supergroup.dispatchMemberUnavailable', 'bot_supergroup.dispatchRecipientUnconfirmed', 'bot_supergroup.dispatchTaskUnconfirmed', 'bot_supergroup.leaderDispatchInstructions', 'bot_supergroup.leaderWorkspace', 'bot_supergroup.retainedHistoryToolRestriction', 'bot_supergroup.teamGoalUnconfirmed', 'bot_supergroup.workspaceToolBoundary',
      ].sort());
      for (const value of Object.values(dictionary)) expect(value.trim()).not.toBe('');
    }
    for (const key of Object.keys(en.tools) as Array<keyof typeof en.tools>) {
      expect(en.tools[key].match(/\{\w+\}/g)?.sort()).toEqual(zh.tools[key].match(/\{\w+\}/g)?.sort());
    }
    expect(en.meta.title).toBe('DSH-Bot Personal Agents');
    expect(zh.meta.title).toBe('DSH-Bot 个人智能体');
    expect(require.resolve('dsh-botgroup/locale/en.json')).toMatch(/locale\/en\.json$/);
    expect(require.resolve('dsh-botgroup/locale/zh.json')).toMatch(/locale\/zh\.json$/);
    const icon = require.resolve('dsh-botgroup/icon');
    expect(statSync(icon).size).toBeLessThanOrEqual(256 * 1024);
    const iconSvg = readFileSync(icon, 'utf8');
    expect(iconSvg).toContain('<svg xmlns="http://www.w3.org/2000/svg"');
    expect(iconSvg).not.toContain('<rect');
    for (const fill of ['#53D4AF', '#777AF5', '#3167FA']) expect(iconSvg).toContain(fill);
  });

  it('keeps bot_manage opt-in for standard sessions in the public Host Config', () => {
    expect(host.Config({}).get()?.enableBotManageInStandard).toBe(false);
    expect(host.Config({ enableBotManageInStandard: true }).get()?.enableBotManageInStandard).toBe(true);
    expect(() => host.Config({ enableBotManageInStandard: 'yes' } as never)).toThrow();
  });

  it.each(['native', 'missing-service', 'missing-registry', 'missing-slot', 'registration-failure'] as const)(
    'activates the built Client with a peer-owned Conversation service (%s) and releases resources',
    async (mode) => {
    const ctx = new Context();
    const active = new Set<string>();
    const releases: string[] = [];
    const register = (resource: string) => {
      active.add(resource);
      return () => { active.delete(resource); releases.push(resource); };
    };
    // Service doubles check the plugin's ownership contract, not browser rendering.
    ctx.provide('locale', {
      bind: () => (key: keyof typeof en.ui) => en.ui[key],
      register: () => {
        expect(active.has('remote.dshBot')).toBe(true);
        return register('dictionaries');
      },
    } as unknown as Context['locale']);
    ctx.provide('slots', {
      inject: (name: string, callback: () => () => void) => mode === 'missing-slot' && ['conversation.chat.node', 'conversation.chat.turnTail'].includes(name) ? () => {} : callback(),
      register: (options: { name: string; key?: string; id?: string }) => {
        const identity = options.key ?? (options.name.startsWith('conversation.input.') ? options.id : undefined);
        return register(identity ? `${options.name}:${identity}` : options.name);
      },
    } as unknown as Context['slots']);
    ctx.provide('uiWorkspace', { openWorkspace: vi.fn() } as unknown as Context['uiWorkspace']);
    ctx.provide('layout', { selectPanel: vi.fn() } as unknown as Context['layout']);
    ctx.provide('workspaces', { list: {} } as unknown as Context['workspaces']);
    ctx.provide('sessions', { list: {} } as unknown as Context['sessions']);
    const mountedEndpoints: string[] = [];
    const activeEndpoints = new Set<string>();
    ctx.provide('remote', {
      // Each Remote event subscription is its own resource, named after the event.
      $on: (event: string) => register(event === 'commands/change' ? 'commands.change' : 'schedule.changed'),
      async $mount(contribution: { package: string; descriptors: { namespace: string; method: string }[] }) {
        expect(['dsh-bot', 'dsh-bot/automation', 'dsh-bot/proactive', '@deepseek-ai/dsh-schedule', 'dsh-bot/integrations', 'dsh-bot/messaging', 'dsh-bot/workspace',
          'dsh-bot/optional-v1', 'dsh-bot/collaboration', 'dsh-bot/groups', 'dsh-bot/town', 'dsh-bot/supergroup', 'dsh-bot/capabilities', '@deepseek-ai/dsh-subagent', '@deepseek-ai/dsh-permission-presets']).toContain(contribution.package);
        await Promise.resolve();
        const endpoints = contribution.descriptors.map((entry) => `${entry.namespace}/${entry.method}`);
        for (const endpoint of endpoints) { expect(activeEndpoints.has(endpoint)).toBe(false); activeEndpoints.add(endpoint); }
        mountedEndpoints.push(...endpoints);
        const releaseSettings = contribution.package === 'dsh-bot/supergroup' ? ctx.provide('remote.dshBotSupergroup', {
          settings: vi.fn(async () => ({ ok: true, value: { enabled: false } })),
        } as never) : undefined;
        const dispose = register(contribution.package === 'dsh-bot' ? 'remote.dshBot' :
          contribution.package === 'dsh-bot/proactive' ? 'remote.proactive' :
          contribution.package === 'dsh-bot/automation' ? 'remote.automation' : contribution.package === 'dsh-bot/integrations' ?
          'remote.p34' : contribution.package === '@deepseek-ai/dsh-permission-presets' ? 'remote.permission' :
          contribution.package === 'dsh-bot/optional-v1' ? 'remote.optional' :
          contribution.package === 'dsh-bot/capabilities' ? 'remote.capabilities' : contribution.package === '@deepseek-ai/dsh-subagent' ? 'remote.subagents' :
          contribution.package === 'dsh-bot/collaboration' ? 'remote.collaboration' : contribution.package === 'dsh-bot/groups' ?
          'remote.groups' : contribution.package === 'dsh-bot/town' ? 'remote.town' : contribution.package === 'dsh-bot/supergroup' ? 'remote.supergroup' :
          contribution.package === 'dsh-bot/messaging' ? 'remote.messaging' : contribution.package === 'dsh-bot/workspace' ?
          'remote.workspace' :
          'remote.schedule');
        return async () => { await releaseSettings?.(); for (const endpoint of endpoints) expect(activeEndpoints.delete(endpoint)).toBe(true); dispose(); };
      },
    } as unknown as Context['remote']);
    let conversation: typeof import('@deepseek-ai/dsh-client-ui-conversation/client') | undefined;
    new Function('window', readFileSync(require.resolve('@deepseek-ai/dsh-client-ui-conversation/client'), 'utf8'))({
      __ModuleLoader__: { load(entry: { factory: (load: (id: string) => unknown) => typeof conversation }) {
        conversation = entry.factory(id => id === '@deepseek-ai/dsh-client-ui-primitives' ? primitives :
          id === '@deepseek-ai/dsh-client-store' ? { notifySubscribers: (listeners: Set<() => void>) => { for (const listener of listeners) listener(); } }
            : require(id));
      } },
    });
    if (!conversation) throw Error('Native Conversation factory did not load');
    const api = conversation;
    let assembly: InstanceType<typeof api.UiConversation> | undefined;
    const owner = ctx.plugin({ apply(scope: Context) {
      if (mode === 'missing-service') return;
      if (mode === 'missing-registry') { scope.provide('uiConversation', {} as Context['uiConversation']); return; }
      assembly = new api.UiConversation(scope, ctx.sessions as never);
      if (mode === 'registration-failure') vi.spyOn(assembly.events, 'register').mockImplementation(() => { throw Error('Unsupported registry'); });
    } });
    await owner.await();
    let plugin: { inject: string[]; apply: (ctx: Context) => Promise<void> } | undefined;
    runInNewContext(readFileSync(require.resolve('dsh-botgroup/client'), 'utf8'), {
      AbortController,
      window: { location: { pathname: '/' }, __ModuleLoader__: {
        load: (entry: { factory: (require: (id: string) => unknown) => typeof plugin }) => {
          plugin = entry.factory((id) => id === '@deepseek-ai/dsh-client-ui-primitives' ? primitives :
            id === '@deepseek-ai/dsh-client-ui-input-trigger/client' ? inputTrigger : require(id));
        },
      } },
    }, { timeout: 1000 });
    if (!plugin) throw new Error('Client factory did not register');
    try {
      const fork = ctx.plugin(plugin);
      await fork.await();
      expect(fork.state).toBe(2);
      expect(assembly?.events.entries().map(d => d.kind).sort() ?? []).toEqual(mode === 'native' ? ['bot-codex-dispatch', 'bot-work-status', 'dsh-bot-channel-turn', 'dsh-bot-group', 'dsh-bot-main-turn', 'dsh-bot-message', 'dsh-bot-onboarding-notice', 'supergroup-work'] : []);
      const resources = [...(mode === 'missing-slot' ? [] : ['conversation.chat.turnTail']), ...(mode === 'native' ?
        ['conversation.chat.node:bot-codex-dispatch', 'conversation.chat.node:bot-work-status', 'conversation.chat.node:dsh-bot-channel-turn', 'conversation.chat.node:dsh-bot-group', 'conversation.chat.node:dsh-bot-main-turn', 'conversation.chat.node:dsh-bot-message', 'conversation.chat.node:dsh-bot-onboarding-notice', 'conversation.chat.node:supergroup-work'] :
        // The group composer's '/' menu drops its cached native command catalog on change.
        []), 'commands.change', 'conversation.composer', 'conversation.input.dock:dsh-bot-empty-identity', 'conversation.input.dock:dsh-bot-channel-route', 'conversation.input.dock:dsh-bot-main-engine-route',
        'conversation.input.left:dsh-bot-conversation-workspace', 'conversation.input.left:dsh-bot-main-engine', 'conversation.session.header.utilities', 'dictionaries', 'main:dsh-bot',
        'plugins.bundle.config:dsh-botgroup',
        'remote.automation', 'remote.capabilities', 'remote.optional', 'remote.collaboration', 'remote.dshBot', 'remote.groups', 'remote.messaging', 'remote.p34', 'remote.permission', 'remote.proactive', 'remote.schedule', 'remote.subagents', 'remote.supergroup',
        'remote.town', 'remote.workspace', 'schedule.changed', 'shell.overlay',
        'sidebar.footer.action', 'sidebar.panellist', 'sidebar.session.row.hover', 'sidebar.session.row.leading'].sort();
      // No mode takes ownership of native navigation during initial loading.
      await vi.waitFor(() => expect([...active].sort()).toEqual(resources));
      expect(mountedEndpoints.sort()).toEqual([
        'dshBot.computer/request', 'dshBot.channels/request', 'dshBot.channels/sync', 'dshBot.channels/transcript', 'dshBot.channels/roster',
        'permissionPresets/catalog', 'dshBot.capabilities/request', 'subagents/interruptByParent', 'subagents/prompt', 'dshBot.activity/list', 'dshBot.activity/markRead', 'dshBot.automation/status',
        'dshBotSupergroup/forSession', 'dshBotSupergroup/cancel', 'dshBotSupergroup/catalog', 'dshBotSupergroup/byGroup', 'dshBotSupergroup/sendGroupInput',
        'dshBotSupergroup/settings', 'dshBotSupergroup/configure',
        'dshBotSupergroup/taskSupport', 'dshBotSupergroup/addMaterial', 'dshBotSupergroup/resumeWork', 'dshBotSupergroup/pendingTasks',
        'dshBot.collaboration/board', 'dshBot.collaboration/createTask', 'dshBot.collaboration/ensure', 'dshBot.collaboration/updateTask',
        'dshBot.connectors/applyIdle', 'dshBot.connectors/catalog', 'dshBot.connectors/importLegacy', 'dshBot.connectors/saveAssignment',
          'dshBot.connectors/saveDefinition',
        'dshBot.groups/inspectEngine', 'dshBot.groups/revokeEngineAccess', 'dshBot.groups/setEngineAccess', 'dshBot.groups/setConcurrency', 'dshBot.groups/setReplyMode', 'dshBot.groups/setWorkingDirectory', 'dshBot.groups/taskDetails', 'dshBot.groups/adjustTask',
        'dshBot.groups/getExportApprovalSettings', 'dshBot.groups/setExportApproval',
        'dshBot.groups/getRelayDetails', 'dshBot.groups/reviewExport', 'dshBot.groups/decideExport', 'dshBot.groups/discardExport', 'dshBot.groups/closeStaleExports', 'dshBot.groups/revokeExport', 'dshBot.groups/revokeRelayApproval', 'dshBot.groups/teamList', 'dshBot.groups/teamCapture', 'dshBot.groups/teamSave', 'dshBot.groups/teamRemove', 'dshBot.groups/teamPreview', 'dshBot.groups/teamApply', 'dshBot.groups/teamApplyMembers', 'dshBot.groups/editMembers', 'dshBot.groups/getMemberEditResult',
        'dshBot.groups/archive', 'dshBot.groups/cancel', 'dshBot.groups/continueTurn', 'dshBot.groups/create', 'dshBot.groups/deleteGroup', 'dshBot.groups/edit', 'dshBot.groups/list', 'dshBot.groups/markRead',
          'dshBot.groups/open', 'dshBot.groups/openAttachment', 'dshBot.groups/recallForBot', 'dshBot.groups/send', 'dshBot.groups/setModel', 'dshBot.groups/stopMember', 'dshBot.groups/operationReceipt', 'dshBot.groups/previewSend', 'dshBot.groups/historyPage', 'dshBot.groups/view',
        'dshBot.im/status', 'dshBot.memory/count', 'dshBot.memory/delete', 'dshBot.memory/removalScope', 'dshBot.memory/list', 'dshBot.memory/quarantineCount', 'dshBot.memory/save',
          'dshBot.memory/search', 'dshBot.memory/update', 'dshBot.messaging/request',
        'dshBot.nativeSchedule/aggregate', 'dshBot.nativeSchedule/deleteLegacy', 'dshBot.nativeSchedule/runNow', 'dshBot.notifications/markRead',
          'dshBot.notifications/savePolicy', 'dshBot.notifications/test', 'dshBot.referenceMemory/request', 'dshBot.run/get', 'dshBot.run/list',
          'dshBot.workspace/request',
          'dshBot.proactive/status', 'dshBot.proactive/listSuggestions', 'dshBot.proactive/changeSuggestion',
          'dshBot.proactive/followUpSummary', 'dshBot.proactive/followUpPage', 'dshBot.proactive/followUpPolicy',
          'dshBot.proactive/followUpWatchCreate', 'dshBot.proactive/followUpAction', 'dshBot.proactive/workContinuation',
          'dshBot.proactive/followUpGroupChoice', 'dshBot.proactive/followUpGroupAccept', 'dshBot.proactive/followUpGroupAbandon',
          'dshBot.proactive/accept', 'dshBot.proactive/setup', 'dshBot.proactive/submitDocument', 'dshBot.proactive/reconcileWork', 'dshBot.proactive/exportMethod', 'dshBot.proactive/importMethod', 'dshBot.proactive/cancel', 'dshBot.proactive/feedback', 'dshBot.proactive/externalNotice', 'dshBot.proactive/groupReview', 'dshBot.proactive/review', 'dshBot.proactive/listWork', 'dshBot.proactive/botWork', 'dshBot.proactive/activityPage', 'dshBot.proactive/workDetail',
          'dshBot.proactive/pause', 'dshBot.proactive/revokeSource',
          'dshBot.proactive/adjustSuggestion','dshBot.proactive/botSuggestions','dshBot.proactive/responsibilities','dshBot.proactive/changeResponsibility','dshBot.proactive/workHistory','dshBot.proactive/workspaceReview','dshBot.proactive/feedbackOverview','dshBot.proactive/feedbackContexts','dshBot.proactive/feedbackWorkflow','dshBot.proactive/feedbackCandidate','dshBot.proactive/feedbackHistory','dshBot.proactive/forgetSource',
        'dshBot/catalogInfo', 'dshBot/create', 'dshBot/createForChat', 'dshBot/startOnboarding', 'dshBot/retryOnboarding', 'dshBot/onboardingStatus', 'dshBot/delete', 'dshBot/duplicate', 'dshBot/ensureBotsWorkspace', 'dshBot/ensureHome', 'dshBot/get',
          'dshBot/installBuiltin', 'dshBot/teamUsage', 'dshBot/workStatus', 'dshBot/list', 'dshBot/openConversation', 'dshBot/openConversationExact', 'dshBot/resolveWorkspaceBlank', 'dshBot/status', 'dshBot/update', 'dshBot/dismissUnsavedRole', 'dshBot/watch',
        'schedule/catalog', 'schedule/delete', 'schedule/history', 'schedule/list', 'schedule/update',
        'dshBot.memory/previewForget', 'dshBot.memory/chooseForget', 'dshBot.memory/cleanupStatuses',
        'dshBot.memory/retryCleanup', 'dshBot.memory/rootInstructions',
        'dshBot.memory/consolidationStatus', 'dshBot.memory/consolidate', 'dshBot.memory/decideConsolidation',
        'dshBot.memory/autoShareStatus', 'dshBot.memory/setAutoShare',
        'dshBot.memory/query', 'dshBot.memory/changes', 'dshBot.memory/restore', 'dshBot.memory/createManaged', 'dshBot.memory/revise', 'dshBot.memory/confirm',
        'dshBot.memory/resolve', 'dshBot.memory/previewContribution', 'dshBot.memory/previewShared',
        'dshBot.town/assembleGroup', 'dshBot.town/captureBot', 'dshBot.town/captureGroup', 'dshBot.town/customCatalog',
          'dshBot.town/exportBundle', 'dshBot.town/importBundle', 'dshBot.town/installBot', 'dshBot.town/previewGroup',
          'dshBot.town/removeCustom', 'dshBot.town/saveCustomBot', 'dshBot.town/saveCustomGroup',
      ].sort());
      expect([...activeEndpoints].sort()).toEqual(mountedEndpoints);
      await fork.dispose();
      await fork.dispose();
      expect([...active]).toEqual([]);
      expect([...activeEndpoints]).toEqual([]);
      expect(assembly?.events.entries() ?? []).toEqual([]);
      // Failed optional renderer registration must also roll back its slot.
      const rolledBack = mode === 'registration-failure' ?
        ['conversation.chat.node:bot-codex-dispatch', 'conversation.chat.node:bot-work-status', 'conversation.chat.node:dsh-bot-channel-turn', 'conversation.chat.node:dsh-bot-group', 'conversation.chat.node:dsh-bot-main-turn', 'conversation.chat.node:dsh-bot-message', 'conversation.chat.node:dsh-bot-onboarding-notice', 'conversation.chat.node:supergroup-work'] :
        mode === 'missing-registry' ? ['conversation.chat.node:bot-codex-dispatch', 'conversation.chat.node:bot-work-status', 'conversation.chat.node:dsh-bot-channel-turn', 'conversation.chat.node:dsh-bot-main-turn', 'conversation.chat.node:dsh-bot-onboarding-notice', 'conversation.chat.node:supergroup-work'] : [];
      expect(releases.sort()).toEqual([...resources, ...rolledBack,
        // Legacy markers, Feishu, scoped input, execution, unavailable mains and existing Bot composers.
        'conversation.composer',
        'conversation.composer',
        'conversation.composer', 'conversation.composer', 'conversation.composer', 'conversation.composer',
        // Bot badge, first-chat guidance, previous Codex history and group badge.
        'conversation.session.header.utilities', 'conversation.session.header.utilities', 'conversation.session.header.utilities',
        'sidebar.session.row.leading', 'sidebar.session.row.hover'].sort());
    } finally {
      await ctx.fiber.dispose();
    }
  });
});
