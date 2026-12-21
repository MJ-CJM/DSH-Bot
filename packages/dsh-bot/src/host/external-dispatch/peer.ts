import { modelLabel } from '../../shared/work-status.js';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { sameBot, type BotKey } from '../../shared/identity.js';
import { dispatchIntro, engineName } from '../../shared/external-dispatch.js';
import { engineUsage, type EngineUsage } from '../../shared/engine-usage.js';
import { hasCredential } from '../../shared/secrets.js';
import type { DshBotRegistry } from '../registry.js';
import { digest, need, OperationError } from '../common/operations.js';
import { fullAccess } from '../common/confirmations.js';
import { openEngineThread } from './engine-thread.js';
import { resolveEngine, type DispatchProviders } from './providers.js';
import en from '../../../locale/en.json' with { type: 'json' };
import zh from '../../../locale/zh.json' with { type: 'json' };

export const engineKey = (bot: BotKey) => `main-${digest([bot.botId, bot.botCreatedAt])}`;

/** Read the same durable selection even while a provider is unavailable. Never borrow a DM thread. */
export function botPreference(bots: DshBotRegistry, bot: BotKey) {
  const table = bots.memoryOutlets?.kernel?.domain?.table('external_main_chats');
  const current = table?.get(engineKey(bot));
  const main = !current && table && bots.mainSessions?.boundMainSnapshot?.(bot.botId, bot.botCreatedAt)?.sessionId;
  const value = current ?? (main ? table?.get(main) : undefined);
  return value && sameBot(value.bot,bot) ? value : undefined;
}
export function peerRoute(bots: DshBotRegistry, bot: BotKey) {
  const choice = botPreference(bots, bot);
  if (!choice) return;
  const kernel = bots.memoryOutlets?.kernel;
  return { name: engineName(choice), stamp: digest([choice,kernel?.epoch,kernel?.policyRevision]) };
}
export type PeerRoute = NonNullable<ReturnType<typeof peerRoute>>;
export interface PeerRun {
  agent: Agent; bot: BotKey; revision: number; route: PeerRoute; childId: string;
  signal: AbortSignal; check(): Promise<void>; start(): void; prompt: string;
}
export const peerEngines = new WeakMap<DshBotRegistry['config'],PeerEngines>();

/** One bounded exchange. No project grants, shared session, imported history or private memory. */
export class PeerEngines {
  private readonly active = new Set<{bot: BotKey; connection?: string; abort: AbortController; done: Promise<unknown>}>();
  private closed = false;
  constructor(private ctx: Context,private bots: DshBotRegistry,private providers: DispatchProviders,
    private open = openEngineThread) {}
  async invalidate(bot?: BotKey, connection?: string) {
    const tasks = [...this.active].filter(row => (!bot || sameBot(bot,row.bot)) && (!connection || connection === row.connection));
    for (const row of tasks) row.abort.abort();
    await Promise.allSettled(tasks.map(t=>t.done));
  }
  get busy() { return this.active.size > 0; }
  async close() {
    this.closed = true;
    await this.invalidate();
  }
  async run(input: PeerRun) {
    if (this.closed) throw new OperationError('unavailable');
    const abort = new AbortController();
    const choice = need(botPreference(this.bots,input.bot));
    const entry = {bot:input.bot, connection:choice.connectionId, abort,
      done:this.execute(input,AbortSignal.any([input.signal,abort.signal]))};
    this.active.add(entry);
    try { return await entry.done; } finally { this.active.delete(entry); }
  }
  private async execute(input: PeerRun, signal: AbortSignal) {
    const { bot, route, agent, childId } = input;
    const choice = need(botPreference(this.bots,bot));
    const config = this.bots.config.externalDispatch;
    const flow = need(this.bots.memoryOutlets);
    const id = choice.engine ?? 'codex';
    const current = () => {
      signal.throwIfAborted();
      const record = need(this.bots.botSnapshot(bot.botId,bot.botCreatedAt));
      if (this.closed || !config.enabled || flow.kernel.blocked || peerRoute(this.bots,bot)?.stamp !== route.stamp ||
          record.updatedAt !== input.revision || record.tools.deny.some(k =>
            ['read','subagent',`subagent_${id.replaceAll('-','_')}`,id].includes(k))) throw new OperationError('approval-denied');
      return record;
    };
    const record = current();
    await this.providers.runtime.discover(this.ctx,config);
    // The local model menu is ephemeral. Re-probe a saved ACP product option after a cold start.
    if ((id === 'opencode' || id === 'antigravity') && !resolveEngine(this.providers,id,choice.source,choice.runtimeFingerprint)) {
      await this.providers.runtime.discover(this.ctx,config,true,id,signal);
    }
    const resolve = () => {
      current();
      const runtime = need(resolveEngine(this.providers,id,choice.source,choice.runtimeFingerprint));
      const acp = runtime.acp;
      if (!choice.accountBinding || choice.source !== runtime.source || runtime.generation !== choice.runtimeFingerprint ||
          (id === 'acp' ? !(acp?.live && acp.record.id === choice.connectionId && acp.record.state === 'auth' &&
            acp.program.verifiedProduct === acp.live.product && acp.live.models.includes(runtime.model ?? '') && acp.live.valid()) :
            id !== 'codex' && !this.providers.runtime.products.supports(id,'group'))) throw new OperationError('conflict');
      return runtime;
    };
    const runtime = resolve();
    const text = [dispatchIntro(record,true,!choice.roleDisabled,!choice.instructionsDisabled),input.prompt].filter(Boolean).join('\n\n');
    if (hasCredential(text) || text.length > config.maxTaskChars) throw new OperationError('approval-denied');
    const label = flow.label(childId);
    if (label.sourceVersions.length || label.restrictions.length || label.groupCopies?.length || label.grants.length)
      throw new OperationError('approval-denied');
    await input.check();
    if (!fullAccess(agent)) {
      const describe = (locale: typeof en) => `${locale.tools['bot_message.engineReview']
        .replace('{bot}',()=>record.name).replace('{engine}',()=>route.name)}\n\n${text}`;
      const displayReason = {en:describe(en),zh:describe(zh)};
      const outcome = await agent.ctx.get('approval')?.request({agent,signal,toolName:'dsh_bot_peer_engine',
        reason:displayReason.en,displayReason});
      if (outcome !== 'allowed-once') throw new OperationError('approval-denied');
    }
    await input.check();
    resolve();
    const directory = await mkdtemp(join(await realpath(tmpdir()),'dsh-bot-peer-'));
    try {
      const thread = await this.open(runtime,need(this.ctx.get('subprocess')),directory,
        runtime.model,config.chatTimeoutMs ?? 180000,'read-only',{...config,peerTextOnly:true},signal);
      let exited = false;
      let answer: {text:string;engine:string;model?:string;usage?:EngineUsage};
      try {
        const verify = () => {
          resolve();
          if (thread.closed || digest([runtime.acp?.live ? runtime.generation : thread.email,thread.model]) !== choice.accountBinding)
            throw new OperationError('conflict');
        };
        verify();
        await thread.validate();
        await input.check();
        verify();
        const draft = flow.draft('external-dispatch',bot,childId,childId,
          {kind:'external',destination:runtime.acp?.record.id ?? id}, JSON.stringify({text,thread:thread.id,route:route.stamp}));
        const grant = flow.checker.grants.issue(draft.binding,draft.content);
        const ticket = await flow.admit(draft,grant,signal);
        let usage: EngineUsage | undefined;
        const run = await flow.dispatch(ticket,()=>{
          verify();
          input.start();
          const result = thread.send(text,signal,verify,undefined,u=>{usage=engineUsage.safeParse(u).data;});
          void result.catch(()=>{});
          return {result};
        },signal,async()=>{ await input.check(); verify(); });
        const result = await run.result;
        await thread.validate();
        verify();
        await input.check();
        if (result.state !== 'completed' || !result.output.trim() || hasCredential(result.output)) throw new OperationError('unavailable');
        answer = {text:result.output,engine:route.name,model:modelLabel(thread.model),usage};
      } finally {
        exited = await thread.waitForClose().catch(()=>false);
      }
      if (!exited) throw new OperationError('recovery-needed');
      resolve();
      return answer;
    } finally { await rm(directory,{recursive:true,force:true}); }
  }
}
