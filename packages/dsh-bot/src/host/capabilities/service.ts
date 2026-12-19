import { visibleTools } from '../common/visible-tools.js';
import { detectRootInstructions, sharedBotsRoot } from '../memory/root-instructions.js';
import { saveEngineSwitch } from '../external-dispatch/settings.js';
import { ExternalDispatch } from '../external-dispatch/service.js';
import { canReadLabel } from '../data-flow/labels.js';
import { platformCapabilities } from './platform.js';
import { constants } from 'node:fs';
import { open, readdir, writeFile, unlink, rename } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { load } from 'js-yaml';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { SessionId } from '@deepseek-ai/dsh-session';
import { capabilityRequest, capabilityResult, skillName, type dataFlowDiagnosticSchema } from '../../shared/capabilities-contract.js';
import type { z } from 'zod';
import type { DshBotRegistry } from '../registry.js';
import { getBotBinding } from '../bot-context.js';
import { isolated, vault } from '../owned-skills/vault.js';
import { botSkillsDirectory } from '../composer.js';
import { checkedFile, contained, safeDirectory } from '../reference-memory/files.js';
import { digest, OperationError, parse, Serial } from '../common/operations.js';
// A preview must not create a directory, start a model or consult the
// workspace's global skill providers. Verify the file on the opened handle.
async function localSkill(root: string, name: string) {
  const folder = contained(root, skillName.parse(name));
  await safeDirectory(folder, false);
  const handle = await open(join(folder, 'SKILL.md'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 65536) throw new OperationError('invalid');
    return await handle.readFile('utf8');
  } finally { await handle.close(); }
}
async function localCatalog(root: string) {
  try { await safeDirectory(root, false); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  const items: { name: string; description?: string }[] = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || !skillName.safeParse(entry.name).success) continue;
    let text: string;
    try { text = await localSkill(root, entry.name); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw error; }
    const front = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(text)?.[1];
    let description: string | undefined;
    if (front) {
      try {
        const meta = load(front);
        if (meta && typeof meta === 'object' && 'description' in meta && typeof meta.description === 'string')
          description = meta.description.trim().slice(0, 400);
      } catch { /* Keep a malformed document available for plain text review. */ }
    }
    items.push({ name: entry.name, description });
  }
  return items.sort((a, b) => a.name.localeCompare(b.name));
}

interface NativeSkills { list(options: { scope: Agent; cwd?: string }): Promise<{ name: string; description: string; provider: string }[]> }
/** Thin native read bridge and bounded own-directory editor; never starts an Agent or model turn. */
export class Capabilities {
  private dispatch: ExternalDispatch;
  private queue = new Serial();
  constructor(private ctx: Context, private registry: DshBotRegistry) { this.dispatch = new ExternalDispatch(ctx, registry); }
  private readonly switches = new Serial();
  private reset?: Promise<void>;
  private stopped = false;
  engineChanged() {
    if (this.registry.config.externalDispatch.enabled || this.reset || this.stopped) return;
    // Retire all threads and previews on disable. Keep durable choices and connection records.
    this.reset = this.dispatch.close().then(() => {
      if (!this.stopped) this.dispatch = new ExternalDispatch(this.ctx, this.registry);
      this.reset = undefined;
    });
    void this.reset.catch(() => this.ctx.logger.error('[dsh-bot] Engine shutdown failed'));
  }
  async close() {
    this.stopped = true;
    await this.switches.close();
    await this.queue.close();
    await (this.reset ?? this.dispatch.close());
  }
  async request(input: z.input<typeof capabilityRequest>, signal?: AbortSignal) {
    const r = parse(capabilityRequest, input);
    if (r.action === 'engines') {
      const op = r.operation;
      if (op.op === 'configure') return this.switches.run(async () => {
        await this.reset;
        const check = () => {
          signal?.throwIfAborted();
          if (this.stopped || op.expectedEnabled !== this.registry.config.externalDispatch.enabled ||
            op.enabled === op.expectedEnabled) return 'changed' as const;
          if (!op.enabled && this.dispatch.busy) return 'busy' as const;
        };
        const problem = check() ?? await saveEngineSwitch(this.ctx, op.expectedEnabled, check,
          () => !this.stopped && this.registry.config.externalDispatch.enabled === op.enabled);
        await this.reset;
        const directory = await this.dispatch.acp.request({ op: 'list' }, signal);
        return capabilityResult.parse({ ...directory, problem });
      });
      await this.reset;
      return capabilityResult.parse(await this.dispatch.acp.request(op, signal));
    }
    if (r.action === 'dispatchSummary') return this.dispatch.summary(r);
    if (r.action === 'dispatch') return this.dispatch.request(r.bot, r.operation);
    if (r.action === 'dispatchOwner') return capabilityResult.parse({ kind: 'dispatchOwner',
      bot: await this.dispatch.historyOwner(r.sessionId, r.commandId, r.messageId) });
    return this.queue.run(async () => {
      const llm = this.ctx.get('llm');
      if (r.action === 'models') {
        if (!llm) throw new OperationError('unavailable');
        const providers = await Promise.all(llm.listProviders().map(async provider => {
          try { return { ...provider, available: true, models: await llm.listModels(provider.id) }; }
          catch { return { ...provider, available: false, models: [] }; }
        }));
        return capabilityResult.parse({ kind: 'models', providers });
      }
      if (r.action === 'modelInfo') {
        if (!llm?.listProviders().some(row => row.id === r.provider)) throw new OperationError('unavailable');
        // Resolve advertised routes only; no credential discovery or model generation.
        if (!(await llm.listModels(r.provider)).some(row => row.id === r.model)) throw new OperationError('invalid');
        return capabilityResult.parse({ kind: 'modelInfo', model: await llm.resolveModelInfo(r.provider, r.model) });
      }
      const bot = await this.registry.get(r.bot.botId);
      if (bot.createdAt !== r.bot.botCreatedAt) throw new OperationError('conflict');
      if (r.action === 'files') return capabilityResult.parse(await this.registry.botFiles(r.bot, r.operation));
      if (r.action === 'fileLocations') return capabilityResult.parse(await this.registry.botFileLocations(r.bot));
      if (r.action === 'workspace') {
        const roots = await detectRootInstructions(sharedBotsRoot());
        if ((await this.registry.get(bot.id)).createdAt !== bot.createdAt) throw new OperationError('conflict');
        const mainSessionId = this.registry.mainSessions?.boundMainSnapshot(bot.id, bot.createdAt)?.sessionId;
        const session = mainSessionId ? this.ctx.get('sessions')?.get(SessionId(mainSessionId)) : undefined;
        const coldHeader = mainSessionId && !session
          ? (await this.ctx.get('sessionPersistence')?.stat(SessionId(mainSessionId)))?.header
          : undefined;
        const sessionCwd = session
          ? (this.ctx.get('workingDirectory')?.get(session) ?? session.header.cwd)
          : coldHeader?.cwd;
        const pending = session && this.ctx.get('sessionProjections')?.stateOf(session, 'modelSelection')?.pending;
        const logged = session?.requestHeader()?.config;
        let defaultModel: { provider: string; model: string } | undefined;
        try { defaultModel = this.ctx.get('agentDefaultModel')?.currentSelection(); }
        catch { /* A Host can have no configured default. */ }
        return capabilityResult.parse({ kind: 'workspace', roots, homeLocation: join(roots.root, bot.id, 'home'),
          mainSessionId, sessionCwd, defaultModel, sessionModel: pending ? { ...pending, source: 'pending' }
            : logged ? { ...logged, source: 'lastUsed' } : undefined });
      }
      if (r.action === 'setWorkingDirectory' || r.action === 'directoryAccess') {
        const mains = this.registry.mainSessions, id = SessionId(r.sessionId);
        if (!mains || mains.boundSessionId(bot.id, bot.createdAt) !== id) throw new OperationError('conflict');
        const live = this.ctx.agents.get(id);
        const resolved = live ? { agent: live } : await this.ctx.sessionController.resolveAgent(id);
        if (!('agent' in resolved)) throw new OperationError('unavailable');
        const { agent } = resolved;
        if (agent.session.id !== id) throw new OperationError('conflict');
        if (r.action === 'directoryAccess') {
          const access = await mains.workingDirectoryAccess(agent, r.bot, r.expectedCwd);
          return capabilityResult.parse({ kind: 'directoryAccess', sessionId: id, cwd: r.expectedCwd, access });
        }
        const cwd = await mains.changeWorkingDirectory(agent, r.bot, r.expectedCwd, r.path, r.allowWorkspaceWrite === true, signal);
        return capabilityResult.parse({ kind: 'workingDirectory', sessionId: id, cwd });
      }
      if (r.action === 'freshConversation') {
        const mains = this.registry.mainSessions; if (!mains) throw new OperationError('unavailable');
        const result = await this.dispatch.switchMain(r.bot, r.expectedSessionId,
          () => mains.fresh(bot.id, bot.createdAt, r.expectedSessionId));
        return capabilityResult.parse({ kind: 'conversation', sessionId: result.sessionId });
      }
      const privateMode = isolated(this.registry.config, bot.id);
      if (r.action === 'ownedSkills' || r.action === 'previewSkill') {
        const store = privateMode ? vault(this.registry.config, r.bot) : undefined;
        const directory = botSkillsDirectory(bot.id, this.registry.config);
        const result = r.action === 'ownedSkills' ? {
          kind: 'ownedSkills', readOnly: privateMode,
          items: store ? (await store.list(undefined, true)).map(({ name, description }) => ({ name, description }))
            : await localCatalog(directory),
        } : {
          kind: 'previewSkill', name: r.name,
          content: store ? (await store.get(r.name, true))?.content : await localSkill(directory, r.name),
        };
        signal?.throwIfAborted();
        if ((await this.registry.get(bot.id)).createdAt !== r.bot.botCreatedAt) throw new OperationError('conflict');
        return capabilityResult.parse(result);
      }
      if (privateMode && r.action !== 'inspect') throw new OperationError('unavailable');
      const root = botSkillsDirectory(bot.id, this.registry.config);
      if (!privateMode) await safeDirectory(root);
      if (r.action === 'inspect') {
        const main = await this.registry.mainSessions?.find(bot.id);
        const mainSessionId = this.registry.mainSessions?.boundSessionId?.(bot.id, bot.createdAt) ?? main?.sessionId;
        let dataFlow: z.output<typeof dataFlowDiagnosticSchema> = { state: 'unknown', reasons: ['unknown-lineage'] };
        if (mainSessionId) {
          const flow = this.registry.memoryOutlets;
          if (!flow) dataFlow = { state: 'unknown', reasons: ['unavailable'] };
          else try {
            const label = flow.label(mainSessionId), reasons: z.output<typeof dataFlowDiagnosticSchema>['reasons'] = [...label.restrictions];
            if (label.readers !== 'shared' && !label.readers.length) reasons.push('unknown-lineage');
            if (!canReadLabel(label, r.bot)) reasons.push('reader-mismatch');
            dataFlow = { state: reasons.length ? 'restricted' : 'clear', reasons: [...new Set(reasons)] };
          } catch { dataFlow = { state: 'unknown', reasons: ['unknown-lineage'] }; }
        }
        const agent = main && this.ctx.get('agents')?.get(SessionId(main.sessionId));
        const binding = agent && getBotBinding(agent);
        const online = !!agent && binding?.botId === bot.id && binding.botCreatedAt === bot.createdAt;
        const skills = online ? agent.ctx.get('skills') as NativeSkills | undefined : undefined;
        let loaded: Awaited<ReturnType<NativeSkills['list']>> = [], skillsAvailable = false;
        if (privateMode) {
          const own = await vault(this.registry.config,r.bot).list();
          return capabilityResult.parse({kind:'inspect',mainSessionId,dataFlow,platform:platformCapabilities(this.ctx),online,
            skillsAvailable:true,skills:own,privateSkills:true,ownSkills:own.map(s=>s.name),extraDirs:[],
            tools: online && agent ? visibleTools(agent).map(tool=>tool.name) : []});
        }
        if (skills && agent) {
          try { const workingDirectory = agent.ctx.get('workingDirectory');
            const cwd = workingDirectory ? await workingDirectory.ensure(agent, new AbortController().signal) : bot.defaultCwd;
            loaded = await skills.list({ scope: agent, cwd }); skillsAvailable = true; } catch { /* provider diagnostics stay unavailable */ }
        }
        const candidates = (await readdir(root, { withFileTypes: true })).filter(entry => entry.isDirectory() && !entry.isSymbolicLink() && skillName.safeParse(entry.name).success);
        const ownSkills = (await Promise.all(candidates.map(async entry =>
          await checkedFile(join(root, entry.name, 'SKILL.md'), 65536) === undefined ? undefined : entry.name))).filter((name): name is string => name !== undefined);
        return capabilityResult.parse({ kind: 'inspect', mainSessionId, dataFlow, platform: platformCapabilities(this.ctx), online, skillsAvailable, skills: loaded,
          ownSkills, tools: online && agent ? visibleTools(agent).map(tool => tool.name) : [], extraDirs: bot.skills.extraDirs });
      }
      const folder = contained(root, r.name); await safeDirectory(folder);
      const file = join(folder, 'SKILL.md'); const before = await checkedFile(file, 65536);
      const hash = before === undefined ? null : digest(before);
      if (r.action === 'skillRead') return capabilityResult.parse({ kind: 'skill', name: r.name, content: before, hash });
      if (r.expectedHash !== hash) throw new OperationError('conflict');
      // Recheck generation at the actual write boundary, after filesystem awaits.
      if ((await this.registry.get(bot.id)).createdAt !== bot.createdAt) throw new OperationError('conflict');
      if (r.action === 'skillRemove') { await unlink(file); return capabilityResult.parse({ kind: 'removed' }); }
      const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(r.content);
      if (!match || Buffer.byteLength(r.content) > 65536) throw new OperationError('invalid');
      let front: unknown; try { front = load(match[1] ?? ''); } catch { throw new OperationError('invalid'); }
      if (!front || typeof front !== 'object' || !('name' in front) || front.name !== r.name || !('description' in front) || typeof front.description !== 'string' || !front.description.trim()) throw new OperationError('invalid');
      // Atomic replacement after CAS, using the existing managed-file symlink checks.
      const temporary = join(folder, `.skill-${randomUUID()}.tmp`);
      try { await writeFile(temporary, r.content, { flag: 'wx', mode: 0o600 });
        if ((await checkedFile(file, 65536)) !== before) throw new OperationError('conflict');
        await rename(temporary, file);
      } finally { await unlink(temporary).catch(() => {}); }
      return capabilityResult.parse({ kind: 'skill', name: r.name, content: r.content, hash: digest(r.content) });
    });
  }
}
