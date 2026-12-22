import type { EngineUsage } from '../../shared/engine-usage.js';
import { realpathSync, statSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { Context } from '@deepseek-ai/cordis';
import type { GroupDelivery, GroupRecord, GroupSetEngineAccess, GroupView } from '../../shared/groups.js';
import { sameBot, type BotKey } from '../../shared/identity.js';
import { followsBot } from '../../shared/group-engine.js';
import { isDirectoryChange } from '../common/working-directory-notice.js';
import { directoryAccess } from '../common/workspace-write-root.js';
import { isolated } from '../owned-skills/vault.js';
import { digest, need, OperationError, Serial } from '../common/operations.js';
import type { DshBotRegistry } from '../registry.js';
import type { GroupState } from './state.js';
import type { DispatchProviders } from '../external-dispatch/providers.js';
import { openEngineThread, type EngineThread } from '../external-dispatch/engine-thread.js';
import { resolveEngine } from '../external-dispatch/providers.js';

export const engines = new WeakMap<DshBotRegistry, GroupEngines>();
export { engineKey } from '../external-dispatch/peer.js';
import { botPreference } from '../external-dispatch/peer.js';
type Permission = NonNullable<GroupDelivery['codex']>;
type Route = NonNullable<GroupView['engines']>[number];
type BoundRoute = Route & { binding: string };
type AccessChoice = Pick<Permission, 'write' | 'instructions'>;
type Check = { scope: string; page?: AccessChoice & { writer?: symbol } };
function savedProof(route: Route, permission: Pick<Permission, 'scope' | 'instructions' | 'write'>) {
  return !!route.access && route.access.proof === permission.scope &&
    route.access.instructions === permission.instructions && (!permission.write || route.access.write);
}
interface Lease {
  closing?: Promise<boolean>;
  connectionId?: string; bot: BotKey; group: string; binding: string; thread: EngineThread;
  controller: AbortController; valid(): boolean; idle?: ReturnType<typeof setTimeout>; busy: boolean; retire?: boolean; lineage?: string;
}

/** The persisted Bot preference selects the transport only. A group never obtains the private thread. */
export class GroupEngines {
  private leases = new Map<string, Lease>();
  private lanes = new Map<string, { queue: Serial; users: number }>();
  private shutdown = new AbortController();
  private readonly nonce = randomUUID();
  private pending = new Set<Promise<boolean>>();
  private writes = new Set<string>();
  // An unconfirmed writer still owns its directory. No timer can prove process exit.
  private retiringWrites = new Map<string, { thread?: EngineThread; check?: Promise<boolean> }>();
  constructor(private ctx: Context, private bots: DshBotRegistry, private providers: DispatchProviders,
    private occupied: (directory:string) => boolean, private open = openEngineThread) {}

  writing(directory:string) { return this.writes.has(directory); }
  async recoverWrite(directory:string) {
    const entry = this.retiringWrites.get(directory);
    if (!entry) return;
    if (!entry.thread) throw new OperationError('recovery-needed');
    const thread = entry.thread;
    entry.check ??= Promise.resolve().then(() => thread.waitForClose()).catch(() => false)
      .finally(() => { entry.check = undefined; });
    if (!await entry.check) throw new OperationError('recovery-needed');
    if (this.retiringWrites.get(directory) === entry) {
      this.retiringWrites.delete(directory);
      this.writes.delete(directory);
    }
  }
  private preference(bot: BotKey) {
    return botPreference(this.bots,bot);
  }

  inherits(bot: BotKey) { return !!this.preference(bot); }
  private readonly checks = new Map<string, Check>();
  private checking = new Set<string>();
  private issue(proof: string, check: Check) {
    if (this.checks.size >= 256) this.checks.delete(need(this.checks.keys().next().value));
    this.checks.set(proof, check);
  }
  approved(scope: string, proof: string, choice?: AccessChoice & { remember?: true; delegate?: true }, writer?: symbol) {
    const check = this.checks.get(proof);
    if (!scope || check?.scope !== scope) return false;
    const page = check.page;
    return !page || (!!choice && !choice.remember && !choice.delegate && choice.instructions === page.instructions &&
      (!choice.write || (page.write && (!page.writer || page.writer === writer))));
  }
  async inspect(state:GroupState, g:GroupRecord, scope:string, signal?:AbortSignal) {
    const route=this.options(state,g).find(r=>r.scope && r.scope===scope);
    if (!route) throw new OperationError('dispatch-scope');
    const member=need(state.members(g).find(m=>m.id===route.memberId));
    const p=route.inherited ? need(this.preference(member.bot)) : undefined;
    const runtime=need(resolveEngine(this.providers,p?.engine,p?.source,p?.runtimeFingerprint));
    const combined=AbortSignal.any([this.shutdown.signal,state.startup.signal,...(signal?[signal]:[])]);
    combined.throwIfAborted();
    if(this.checking.has(scope))throw new OperationError('conflict');
    this.checking.add(scope);
    try {
      return await this.checkAccount(state,g,scope,combined,route.directory,runtime,p?.accountBinding);
    } finally {this.checking.delete(scope);}
  }
  private async checkAccount(state:GroupState,g:GroupRecord,scope:string,combined:AbortSignal,directory:string,
    runtime:NonNullable<ReturnType<DispatchProviders['codexChat']>>,expected?:string) {
    const settings=this.bots.config.externalDispatch;
    const thread=await this.open(runtime,need(this.ctx.get('subprocess')),directory,
      runtime.model,settings.chatTimeoutMs??180000,'read-only',settings,combined);
    let exited = false;
    try {
      await thread.validate();
      combined.throwIfAborted();
      exited=await thread.waitForClose();
      if(!exited)throw new OperationError('recovery-needed');
      combined.throwIfAborted();
      const account=digest([runtime.acp?.live ? runtime.generation : thread.email,thread.model]);
      if (expected && account!==expected) throw new OperationError('conflict');
      if (!this.options(state,state.record({groupId:g.id,groupCreatedAt:g.createdAt})).some(r=>r.scope===scope))
        throw new OperationError('dispatch-scope');
      const files=runtime.project?.directory===directory ? thread.instructionSources : [];
      const proof=digest([this.nonce,scope,account,...files]);
      this.issue(proof, { scope });
      return { proof, account:thread.email, model:thread.model, source:runtime.source, version:runtime.version };
    } finally {
      if(!exited)await thread.waitForClose().catch(()=>false);
    }
  }

  options(state: GroupState, g: GroupRecord): Route[] {
    return this.routes(state, g).map(({ binding: _binding, ...route }) => route);
  }

  // The stable digest remains in the Host. A saved choice confers no reusable
  // bearer token across Host restarts, directory changes or revocation.
  private routes(state: GroupState, g: GroupRecord): BoundRoute[] {
    if (g.archived || g.supergroup || g.state !== 'ready') return [];
    const root = state.roots.get(g.id)?.agent;
    if (!root) return [];
    const directory = root.ctx.get('workingDirectory')?.get(root.session);
    if (!directory) return [];
    const rows = state.members(g).flatMap(m => {
      if (!m.enabled || m.removedAt !== undefined) return [];
      const bot = this.bots.botSnapshot(m.bot.botId,m.bot.botCreatedAt);
      if (!bot) return [];
      const p = this.preference(m.bot);
      // A DSH override must not turn the Bot's saved engine into a one-off grant.
      if (!(p && followsBot(g, m.id)) && !bot.allowedExecutors?.includes('codex')) return [];
      return [{m,bot,p}];
    });
    if (!rows.length) return [];
    let inode = '', writable = false;
    try {
      const stat = statSync(directory,{bigint:true});
      if (stat.isDirectory() && realpathSync(directory) === directory) {
        inode = `${String(stat.dev)}/${String(stat.ino)}`;
        writable = directoryAccess(root,directory) === 'writable';
      }
    } catch { /* Display an unavailable route without substituting a native model. */ }
    const kernel = this.bots.memoryOutlets?.kernel;
    const revision = inode && root.session.snapshotEvents().findLast(event =>
      isDirectoryChange(event.type) || event.type === 'approval/policy' || String(event.type) === 'sandbox/mode')?.seq;
    return rows.map(({m,bot,p}) => {
      const inherited = !!p && followsBot(g,m.id);
      const runtime=resolveEngine(this.providers,inherited?p?.engine:undefined,inherited?p?.source:undefined,inherited?p?.runtimeFingerprint:undefined);
      const engine=inherited?p?.engine:undefined;
      const acp = runtime?.acp;
      // A group is a separate recipient. Bind to the exact approved product, account
      // and model generation, never a similarly named custom or offline program.
      const supported = engine === 'acp'
        ? !!(inherited && acp?.live && acp.record.id === p?.connectionId && acp.record.state === 'auth' &&
          acp.program.verifiedProduct === acp.live.product && acp.live.models.includes(runtime?.model ?? '') &&
          acp.live.valid())
        : !engine || this.providers.runtime.products.supports(engine,'group');
      // A previous Host selection starts read-only. Only a separate settings
      // change can confirm the inspected account/model for this group member.
      const current = !!runtime && p?.runtimeFingerprint === runtime.generation;
      const reviewUpgrade = (!engine || engine === 'codex') && runtime?.source === 'local' &&
        !!runtime.previousHostFingerprint && p?.runtimeFingerprint === runtime.previousHostFingerprint;
      const ready=supported && this.bots.config.externalDispatch.enabled && runtime && (!inherited ||
        (p?.source===runtime.source && (current || reviewUpgrade) && !!p.accountBinding));
      const project=runtime?.project?.directory===directory?runtime.project:undefined;
      const reviewable = inherited && !current && reviewUpgrade && !runtime?.project;
      const mayWrite = inherited && (current || reviewable) && writable && engine !== 'acp' &&
        !bot.tools.deny.some(k => k === 'write' || k === 'edit') &&
        (!engine || reviewable || (!!project?.editable && this.providers.runtime.products.supports(engine, 'write')));
      const binding = !ready || !inode || !kernel || kernel.blocked ||
        bot.tools.deny.some(k => ['read','subagent',`subagent_${(engine??'codex').replaceAll('-','_')}`,engine??'codex'].includes(k)) ? '' :
        digest([g.id, g.createdAt, g.rootSessionId, g.membershipRevision, g.modelRevision, g.playbook, g.memberRoles,
          m.id, m.bot, bot.updatedAt, p?.id, engine, p?.source, p?.accountBinding, p?.runtimeFingerprint,
          runtime.generation, inherited, directory, inode, revision, writable, mayWrite, kernel.epoch, kernel.policyRevision,
          ...(reviewable ? ['host-review'] : [])]);
      const saved = binding ? state.table('engine_access').get(m.id) : undefined;
      const scope = binding ? digest([this.nonce, binding, saved?.id]) : '';
      const grant = saved?.grant;
      const validGrant = grant?.binding === binding && (!grant.write || mayWrite);
      const reviewed = !!scope && reviewable && (validGrant ||
        [...this.checks.values()].some(check => check.scope === scope && check.page));
      const canWrite = mayWrite && (current || reviewed);
      const rememberable = !!scope && inherited && ((current && !engine && !runtime?.project) || reviewed);
      const access = rememberable && validGrant
        ? { write: grant.write, instructions: grant.instructions, proof: digest([this.nonce, scope, 'saved', grant]) }
        : undefined;
      return { ...(engine==='acp'?{engineName:p?.engineName}:{}), ...(engine?{engine,files:project?.files,editable:project?.editable}:{}),
        ...(scope && reviewable && !reviewed ? { hostReview: { writable: mayWrite } } : {}),
        memberId: m.id, inherited, binding, scope, directory, writable: canWrite, ...(rememberable ? { rememberable: true as const } : {}), ...(access ? { access } : {}) };
    });
  }

  // Admission and standalone changes share the same queue and scope rotation.
  // Only an inspection can authorize a change, never an existing access receipt.
  async setAccess(state: GroupState, g: GroupRecord, input: GroupSetEngineAccess) {
    const route = this.routes(state, g).find(r => r.scope === input.scope);
    if (!route) throw new OperationError('dispatch-scope');
    return this.changeAccess(state, g, route, input, true);
  }

  async remember(state: GroupState, g: GroupRecord, permission: Permission): Promise<Permission> {
    const route = this.routes(state, g).find(r => r.memberId === permission.memberId);
    if (!route || permission.engine || permission.once) throw new OperationError('approval-denied');
    const receipt = await this.changeAccess(state, g, route, {
      scope: route.scope, proof: permission.scope, write: permission.write, instructions: permission.instructions, remember: true,
    });
    return { ...permission, scope: receipt.proof };
  }

  private async changeAccess(state: GroupState, g: GroupRecord, route: BoundRoute, input: GroupSetEngineAccess, standalone = false) {
    const member = state.members(g).find(m => m.id === route.memberId && m.enabled && m.removedAt === undefined);
    const account = member && this.preference(member.bot)?.accountBinding;
    const review = standalone ? route.hostReview : undefined;
    if ((!route.rememberable && !review) || !member || isolated(this.bots.config, member.bot.botId) || !account ||
        !this.approved(route.scope, input.proof) || input.proof !== digest([this.nonce, route.scope, account]) ||
        (input.write && !route.writable && !review?.writable))
      throw new OperationError('approval-denied');
    const group = { groupId: g.id, groupCreatedAt: g.createdAt };
    const id = randomUUID();
    const choice = { write: input.write, instructions: input.instructions };
    await state.table('engine_access').put(route.memberId, {
      group, id, ...(input.remember ? { grant: { binding: route.binding, ...choice } } : {}),
    });
    const scope = digest([this.nonce, route.binding, id]);
    // Install the page receipt before publishing the route. It also records
    // this Host's temporary review, and the member lane consumes its one write.
    const proof = digest([this.nonce, scope, 'page', account, choice]);
    if (!input.remember) this.issue(proof, { scope, page: choice });
    state.changed();
    await this.invalidate();
    const updated = this.options(state, state.record(group)).find(r => r.memberId === route.memberId && r.scope === scope);
    if (!updated?.rememberable || !!updated.access !== input.remember) {
      if (!input.remember) this.checks.delete(proof);
      throw new OperationError('dispatch-scope');
    }
    return { scope, proof: updated.access?.proof ?? proof };
  }

  async revoke(state: GroupState, g: GroupRecord, scope: string) {
    // A page-only choice can come from settings or the original send dialog.
    // Rotate its scope too, so pending work and active threads lose access.
    const checked = [...this.checks.values()].some(check => check.scope === scope);
    const route = this.options(state, g).find(r => r.scope === scope && r.inherited && (r.access || checked));
    if (!route) throw new OperationError('dispatch-scope');
    await state.table('engine_access').put(route.memberId, {
      group: { groupId: g.id, groupCreatedAt: g.createdAt }, id: randomUUID(),
    });
    state.changed();
    await this.invalidate();
    return true;
  }

  private release(key:string, lease:Lease) {
    if (lease.closing) return lease.closing;
    clearTimeout(lease.idle);
    if (this.leases.get(key)===lease) this.leases.delete(key);
    const exit = Promise.resolve().then(() => lease.thread.waitForClose()).catch(() => false);
    lease.closing = exit;
    this.pending.add(exit);
    void exit.then(ok=>{this.pending.delete(exit);if(!ok)this.ctx.logger.warn('[dsh-bot] Group agent exit unconfirmed');});
    return exit;
  }
  async invalidateConnection(id: string) {
    const exits = [];
    for (const [key, lease] of this.leases) {
      if (lease.connectionId !== id) continue;
      if (lease.busy) { lease.retire = true; lease.controller.abort(); }
      else exits.push(this.release(key, lease));
    }
    await Promise.all(exits);
  }
  async invalidate(bot?:BotKey) {
    const exits = [];
    for(const [key,lease] of this.leases) {
      if(bot && !sameBot(bot,lease.bot))continue;
      if(!bot && lease.valid())continue;
      if(lease.busy) { lease.retire=true; lease.controller.abort(); }
      else exits.push(this.release(key,lease));
    }
    await Promise.all(exits);
  }
  get busy() { return this.lanes.size > 0 || this.checking.size > 0; }
  async close() {
    this.shutdown.abort();
    await Promise.all([...this.leases].map(([key,lease])=>this.release(key,lease)));
    await Promise.all([...this.lanes.values()].map(lane=>lane.queue.close()));
    await Promise.allSettled([...this.pending]);
    await Promise.allSettled([...this.retiringWrites.keys()].map(directory => this.recoverWrite(directory)));
    this.lanes.clear();
  }

  run(state:GroupState,g:GroupRecord,bot:BotKey,permission:Permission,childId:string,text:string,signal:AbortSignal,
    publish:(answer:string,thread:string,verify:()=>Promise<void>)=>Promise<boolean>, onUsage?: (usage: EngineUsage) => void) {
    const key = digest([g.id,g.createdAt,bot,permission.memberId]);
    const lane = this.lanes.get(key) ?? { queue: new Serial(), users: 0 };
    lane.users++;
    this.lanes.set(key,lane);
    const controller = new AbortController();
    const combined = AbortSignal.any([signal,this.shutdown.signal,state.startup.signal,controller.signal]);
    return lane.queue.run(async()=>{
      combined.throwIfAborted();
      const config = this.bots.config.externalDispatch;
      const preference=permission.once?undefined:need(this.preference(bot));
      if (permission.engine === 'acp' && (permission.once || permission.write || preference?.engine !== 'acp'))
        throw new OperationError('approval-denied');
      const source=preference?.source;
      const connection = need(resolveEngine(this.providers,permission.engine,source,preference?.runtimeFingerprint));
      const writer = Symbol();
      const route = () => this.options(state,state.record({groupId:g.id,groupCreatedAt:g.createdAt}))
        .find(r=>r.memberId===permission.memberId && r.engine===permission.engine && r.scope && (this.approved(r.scope, permission.scope, permission, writer) || savedProof(r, permission)) && r.inherited!==permission.once && (!permission.write || r.writable));
      const valid = () => {
        try {return !state.stopped && !this.shutdown.signal.aborted && !!route() &&
          resolveEngine(this.providers,permission.engine,source,preference?.runtimeFingerprint)?.generation===connection.generation;}catch{return false;}
      };
      const approved = route();
      if (!approved) throw new OperationError('approval-denied');
      const page = this.checks.get(permission.scope)?.page;
      if (page && permission.write) page.writer = writer;
      const {directory} = approved;
      const revision=need(this.bots.botSnapshot(bot.botId,bot.botCreatedAt)).updatedAt;
      const kernel = need(this.bots.memoryOutlets).kernel;
      const policy = [kernel.epoch, kernel.policyRevision, statSync(directory,{bigint:true}).ino];
      const binding=digest([permission,connection.generation]);
      const verify=()=>{
        combined.throwIfAborted();
        if(!valid())throw new OperationError('conflict');
      };
      const old=this.leases.get(key);
      if(old && (permission.once || old.binding!==binding || old.thread.closed || !old.valid())) {
        if(!await this.release(key,old))throw new OperationError('recovery-needed');
      }
      await this.recoverWrite(directory);
      if(this.writes.has(directory)||this.occupied(directory))throw new OperationError('conflict');
      if(permission.write)this.writes.add(directory);
      let lease=this.leases.get(key),success=false;
      try {
        verify();
        if(!lease) {
          const thread=await this.open(connection,need(this.ctx.get('subprocess')),directory,
            connection.model,config.chatTimeoutMs??180000,permission.write?'workspace-write':'read-only',config,combined);
          lease={connectionId:connection.acp?.record.id,thread,group:g.id,bot,binding,valid,busy:true,controller};
          this.leases.set(key,lease);
        }
        clearTimeout(lease.idle);
        lease.controller=controller;
        lease.busy=true;
        const {thread}=lease;
        const account=this.preference(bot)?.accountBinding;
        const actual=digest([connection.acp?.live ? connection.generation : thread.email,thread.model]);
        const files=connection.project?.directory===directory ? thread.instructionSources : [];
        const checked = need(route());
        if ((!permission.once && account !== actual) ||
            (page || savedProof(checked, permission) ? !!connection.project || permission.once :
              digest([this.nonce, checked.scope, actual, ...files]) !== permission.scope))
          throw new OperationError('conflict');
        await thread.validate();
        verify();
        const flow=need(this.bots.memoryOutlets);
        if(lease.lineage)await flow.inherit(childId,flow.label(lease.lineage));
        const envelope=flow.draft('external-dispatch',bot,childId,randomUUID(),{kind:'external',destination:connection.acp?.record.id??permission.engine??'codex'},
          JSON.stringify({group:g.id,scope:permission.scope,directory,thread:thread.id,permission,text,files}));
        const grant=flow.checker.grants.issue(envelope.binding,envelope.content);
        const id=await flow.admit(envelope,grant,combined);
        const run=await flow.dispatch(id,()=>{
          verify();
          const result=thread.send(text,combined,verify,undefined,onUsage,undefined,()=>{
            verify();
            if(!permission.write || kernel.blocked || policy[0]!==kernel.epoch || policy[1]!==kernel.policyRevision ||
              this.bots.botSnapshot(bot.botId,bot.botCreatedAt)?.updatedAt!==revision) throw new OperationError('conflict');
          });
          void result.catch(()=>{});
          return {result};
        },combined,async()=>{verify();});
        const result=await run.result;
        combined.throwIfAborted();
        if(result.state!=='completed'||!result.output.trim())throw new OperationError('unavailable');
        const verifyPublish=async()=>{
          verify();
          const current=state.record({groupId:g.id,groupCreatedAt:g.createdAt});
          if(kernel.blocked || policy[0]!==kernel.epoch || policy[1]!==kernel.policyRevision ||
            realpathSync(directory)!==directory || statSync(directory,{bigint:true}).ino!==policy[2] ||
            current.archived||current.membershipRevision!==g.membershipRevision ||
            state.roots.get(g.id)?.agent.ctx.get('workingDirectory')?.get(need(state.roots.get(g.id)).agent.session)!==directory ||
            this.bots.botSnapshot(bot.botId,bot.botCreatedAt)?.updatedAt!==revision)
            throw new OperationError('conflict');
        };
        await verifyPublish();
        success=await publish(result.output,thread.id,verifyPublish);
        lease.lineage=childId;

      } catch (error) {
        // A failed open can report an unconfirmed child without returning a handle.
        if (permission.write && !lease && error instanceof OperationError && error.code === 'dsh-bot/recovery-needed')
          this.retiringWrites.set(directory, {});
        throw error;
      } finally {
        if(lease) {
          lease.busy=false;
          if(!success || lease.retire || permission.once || permission.write || !valid()) {
            const exited = await this.release(key,lease);
            if (!exited && permission.write) this.retiringWrites.set(directory, { thread: lease.thread });
          }
          else {
            const idle = lease;
            idle.idle=setTimeout(()=>void this.release(key,idle),config.groupIdleMs??300000);
          }
        }
        if (permission.write && !this.retiringWrites.has(directory)) this.writes.delete(directory);
      }
     }).finally(() => {
      if (--lane.users === 0) this.lanes.delete(key);
    });
  }
}
