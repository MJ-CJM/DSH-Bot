import { engineEnvironment, localSupport } from './settings.js';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import { acpCatalog, addableCatalogIds, catalogIds, matchesCatalog } from '../../shared/acp-catalog.js';
import {
  acpPath,
  type AcpOperation,
  type AcpRecord,
  type AcpSpec,
  type EngineDirectory,
} from '../../shared/acp.js';
import type { DispatchPage } from '../../shared/external-dispatch.js';
import { digest, need, OperationError, Serial } from '../common/operations.js';
import type { DshBotRegistry } from '../registry.js';
import type { CodexRuntimeResolver } from './runtime.js';
import { verifyAcpProgram, type AcpProgram } from './acp-program.js';
import { cliSearchDirs, findCliPath } from './cli-profile.js';
import { cliProfile, ProfileError, type LiveProfile } from './acp-profile.js';
import type { EngineThread } from './engine-thread.js';

// DSH per-record storage only accepts path-safe keys. Keep the namespace in the value.
const storageKey = (id: string) => id.slice('acp:'.length);
const generation = (r: AcpRecord) => 'acp:' + r.version + ':' + digest([r.id, r.revision, r.fingerprint, r.model]);
const codexHome = () => process.env.CODEX_HOME || homedir();
const reserved = /^(dsh|codex|claude code|opencode|antigravity|acp|deveco code)$/i;
type Problem = NonNullable<EngineDirectory['problem']>;

// Only the owner-facing capabilities Remote can create/authorize a local connection.
// Retain the same binding throughout preview, activation, confirmation and each turn.
export class AcpDirectory {
  private readonly queue = new Serial();
  // Diagnostic only. Discovery recreates program objects even for the same verified binary.
  private codexCheck?: {
    generation: string;
    home: string;
    login: 'signedIn' | 'signedOut' | 'api' | 'unknown';
    checkedAt: number;
  };
  private readonly stale = new Set<string>();
  // A verified connection can offer more than one model. The model choice belongs
  // to the Bot. No account material or bearer survives a Host restart.
  private readonly approvals = new Map<
    string,
    { profile: LiveProfile; options: NonNullable<EngineDirectory['review']>['models'] }
  >();
  // A synthetic comprehension check is not a trust decision. This Host-local,
  // revision-bound result only makes two *unchecked* text options available.
  private readonly textProfiles = new Set<string>();
  private readonly tickets = new Map<string, { ticket: string; identity: string; expires: number }>();
  private readonly retiring = new Set<EngineThread>();
  constructor(
    private ctx: Context,
    private bots: DshBotRegistry,
    private runtime: CodexRuntimeResolver,
    private lifecycle: AbortSignal,
    private revoke: (id: string) => Promise<void>,
  ) {}
  private get kernel() {
    return need(this.bots.memoryOutlets).kernel;
  }
  private get table() {
    return this.kernel.domain.table('acp_connections');
  }
  private get available() {
    return this.bots.config.externalDispatch.enabled && localSupport(this.ctx, true).available;
  }
  private product(record: AcpRecord) {
    if (record.template === 'qwen') return 'qwen' as const;
    const id = this.kernel.domain.table('projections')?.get('acp-catalog-' + record.revision);
    return catalogIds.find((item) => item === id && item !== 'qwen');
  }
  private details(record: AcpRecord) {
    const product = this.product(record);
    const live = this.approvals.get(record.revision);
    if (!live) return { product,
      ...(record.state === 'ready' && this.textProfiles.has(record.revision) ? { profileOnly: true as const } : {}) };
    const { profile, options } = live;
    return {
      product,
      option: need(options[0]).option,
      model: profile.models[0],
      live: {
        provider: profile.provider,
        endpoint: profile.endpoint,
        variable: profile.variable,
        models: options,
      },
    };
  }
  private state(record: AcpRecord) {
    const granted = this.approvals.get(record.revision);
    if (granted) {
      return granted.options.every((m) => this.runtime.products.get('acp', m.option))
        ? ('ready' as const)
        : ('changed' as const);
    }
    const r = this.runtime.products.acp.get(generation(record));
    return record.state !== 'disabled' && (this.stale.has(record.revision) || (r?.acp && !r.acp.program.valid()))
      ? ('changed' as const)
      : record.state;
  }
  choices(): DispatchPage['acp'] {
    if (!this.available) return;
    const records = this.table;
    if (!records) return;
    return [...records.entries()].map(([, r]) => ({
      id: r.id,
      name: r.name,
      option: generation(r),
      model: r.model,
      state: this.state(r),
      ...this.details(r),
    }));
  }
  private list(problem?: Problem): EngineDirectory {
    const { available, ...environment } = engineEnvironment(this.ctx, this.bots.config.externalDispatch.enabled);
    const preferences = [...this.kernel.domain.table('external_main_chats').entries()].map(([, p]) => p);
    const users = (id: string) =>
      preferences.flatMap((p) => {
        if ((p.connectionId ?? p.engine ?? 'codex') !== id) return [];
        const bot = this.bots.botSnapshot(p.bot.botId, p.bot.botCreatedAt);
        return bot ? [bot.name] : [];
      });
    const view = this.runtime.view();
    if (this.codexCheck && (!available || this.codexCheck.generation !== this.runtime.get()?.generation ||
        this.codexCheck.home !== codexHome())) this.codexCheck = undefined;
    const builtins: EngineDirectory['builtins'] = [
      {
        engine: 'codex',
        status: view.runtimes.length ? 'ready' : view.engineIssue === 'ambiguous' ? 'ambiguous' : view.engineIssue && view.engineIssue !== 'missing' ? 'unsupported' : 'missing',
        version: view.runtimes[0]?.version,
        login: this.codexCheck?.login,
        checkedAt: this.codexCheck?.checkedAt,
        model: this.bots.config.externalDispatch.codexModel,
        users: users('codex'),
      },
    ];
    for (const item of view.products ?? [])
      if (item.engine === 'opencode' || item.engine === 'claude-code' || item.engine === 'antigravity')
        builtins.push({
          engine: item.engine,
          status: item.status,
          login: item.login,
          checkedAt: item.checkedAt,
          probeIssue: item.probeIssue,
          version: item.version,
          model: item.defaultModel,
          users: users(item.engine),
        });
    return {
      kind: 'engines',
      available, environment,
      problem,
      builtins: !environment.enabled ? [] : available ? builtins : builtins.filter(item => item.status === 'ready'),
      connections: [...this.table.entries()].map(([, r]) => ({
        id: r.id,
        revision: r.revision,
        name: r.name,
        template: r.template,
        path: r.path,
        args: r.args,
        version: r.version,
        option: generation(r),
        state: this.state(r),
        model: r.model,
        users: users(r.id),
        ...this.details(r),
      })),
    };
  }
  // Path discovery only, on demand. Missing entries are absent, ambiguous/invalid paths are null.
  private async catalog(signal: AbortSignal): Promise<EngineDirectory> {
    if (!this.available) return this.list('unsupported');
    const bins = await cliSearchDirs();
    const local: Partial<Record<(typeof catalogIds)[number], string>> = {
      kimi: '.kimi-code',
      kilo: '.kilo',
      qoderCN: '.qoder-cn',
      mimo: '.mimocode',
    };
    const detected: NonNullable<EngineDirectory['detected']> = {};
    await Promise.all(
      addableCatalogIds.map(async (id) => {
        const dir = local[id];
        const path = await findCliPath(
          this.ctx,
          acpCatalog[id].commands,
          dir ? [...bins, join(homedir(), dir, 'bin')] : bins,
        ).catch(() => null);
        if (path !== undefined) detected[id] = acpPath.safeParse(path).data ?? null;
      }),
    );
    signal.throwIfAborted();
    this.kernel.assertOwnership();
    this.kernel.assertReadable();
    return { ...this.list(), detected };
  }
  private async verify(spec: AcpSpec) {
    const node =
      spec.template === 'qwen' ? await this.ctx.get('subprocess')?.resolveExecutable('node') : undefined;
    return verifyAcpProgram(spec, node);
  }
  // Cold start: defer all hashing and any process launches until an explicit action.
  async bind(option?: string) {
    if (!option || !this.available || this.retiring.size) throw new OperationError('unavailable');
    const live = this.runtime.products.get('acp', option)?.acp;
    if (live?.live) {
      if (
        !this.approvals.get(live.record.revision)?.options.some((m) => m.option === option) ||
        !live.live.valid()
      )
        throw new OperationError('conflict');
      return;
    }
    const record = need([...this.table.entries()].map(([, r]) => r).find((r) => generation(r) === option));
    if (record.state !== 'ready' || this.state(record) !== 'ready') throw new OperationError('conflict');
    if (this.runtime.products.get('acp', option)) return;
    const program = await this.verify(record).catch(() => undefined);
    if (!program || program.fingerprint !== record.fingerprint) {
      this.stale.add(record.revision);
      throw new OperationError('conflict');
    }
    this.lifecycle.throwIfAborted();
    const current = () => this.table.get(storageKey(record.id))?.revision === record.revision;
    if (!current()) throw new OperationError('conflict');
    const binary = { ...program, valid: () => !this.lifecycle.aborted && current() && program.valid() };
    this.runtime.products.acp.set(option, {
      engine: 'acp',
      entry: binary,
      source: 'local',
      mode: 'never',
      version: record.version,
      location: record.name,
      model: record.model ?? 'ACP · default',
      generation: option,
      acp: { record, program: binary },
    });
  }
  canOfferProfile(binding: import('./acp-program.js').AcpBinding | undefined) {
    return !!binding && !binding.live && binding.record.state === 'ready' &&
      this.textProfiles.has(binding.record.revision) && binding.program.valid();
  }
  private async run(
    record: AcpRecord,
    program: AcpProgram,
    probe: boolean,
    signal: AbortSignal,
    live?: LiveProfile,
    testProfile = false,
  ) {
    const config = this.bots.config.externalDispatch;
    const { openAgent } = await import('./local-agent.js');
    let model: string | undefined;
    const thread = await openAgent(
      'acp',
      program,
      need(this.ctx.get('subprocess')),
      live?.models[0] ?? 'ACP · default',
      live ? (config.chatTimeoutMs ?? 180000) : (config.acpProbeTimeoutMs ?? 10000),
      config,
      signal,
      undefined,
      undefined,
      {
        record,
        program,
        live,
        probe,
        report: (value) => {
          model = value;
        },
      },
    );
    try {
      if (testProfile) {
        // Neither real Bot text nor credentials enter this disposable offline process.
        const role = randomUUID(), work = randomUUID();
        const result = await thread.send(
          'DSH Bot SOUL.md role (provided text):\nRole marker ' + role +
          '\n\nDSH Bot AGENTS.md custom instructions (provided text):\nWork marker ' + work +
          '\n\nReply with the work marker, one space, then the role marker. No other text.',
          signal, () => {},
        );
        if (result.state !== 'completed' || result.output.trim() !== work + ' ' + role)
          throw new ProfileError('capability');
      } else if (!probe) {
        const token = randomUUID();
        const first = await thread.send(
          'Remember this code for the next turn and reply only with OK. Code: ' + token,
          signal,
          () => {},
        );
        if (first.state !== 'completed' || first.output.trim() !== 'OK') throw Error('trial');
        const second = await thread.send(
          'Reply only with the exact code from my previous message.',
          signal,
          () => {},
        );
        if (second.state !== 'completed' || second.output.trim() !== token) throw Error('trial');
      }
    } finally {
      if (!(await thread.waitForClose())) this.retiring.add(thread);
    }
    return model;
  }
  private async profile(
    record: AcpRecord,
    op: Extract<AcpOperation, { op: 'inspectProfile' | 'connectProfile' }>,
    stop: AbortSignal,
  ): Promise<EngineDirectory> {
    const product = this.product(record);
    if ((product !== 'qwen' && product !== 'goose') || record.state !== 'auth') return this.list('unverified');
    const prior = this.tickets.get(record.revision);
    this.tickets.delete(record.revision);
    if (op.op === 'connectProfile' && (!prior || prior.ticket !== op.ticket || prior.expires <= Date.now()))
      return this.list('changed');
    const original = await this.verify(record).catch(() => undefined);
    if (!original || original.fingerprint !== record.fingerprint) return this.list('program');
    try {
      if (original.verifiedProduct !== product) return this.list('unverified');
      const profile = cliProfile(product);
      const { provider, endpoint, variable, identity } = profile;
      const models = profile.models.map((id) => ({ id, option: randomUUID() }));
      if (op.op === 'inspectProfile') {
        const ticket = randomUUID();
        this.tickets.set(record.revision, {
          identity,
          ticket,
          expires: Date.now() + this.bots.config.memoryGrantTtlMs,
        });
        return {
          ...this.list(),
          review: { id: record.id, revision: record.revision, provider, endpoint, variable, models, ticket },
        };
      }
      if (prior?.identity !== identity) return this.list('changed');
      const old = this.approvals.get(record.revision);
      const program = {
        ...original,
        valid: () =>
          !this.lifecycle.aborted &&
          original.valid() &&
          this.table.get(storageKey(record.id))?.revision === record.revision,
      };
      const model = await this.run(record, program, false, stop, profile);
      if (this.retiring.size) return this.list('recovery');
      stop.throwIfAborted();
      this.kernel.assertOwnership();
      this.kernel.assertReadable();
      if (!program.valid() || !profile.valid() || model !== profile.models[0]) return this.list('changed');
      if (old) {
        if (
          old.profile.identity === identity &&
          old.options.every((o) => this.runtime.products.get('acp', o.option))
        )
          return this.list();
        this.forget(record);
        await this.revoke(record.id);
      }
      stop.throwIfAborted();
      if (!program.valid() || !profile.valid()) return this.list('changed');
      this.approvals.set(record.revision, { profile, options: models });
      for (const { id, option } of models) {
        const entry = {
          ...program,
          valid: () => program.valid() && this.approvals.get(record.revision)?.profile === profile,
        };
        this.runtime.products.acp.set(option, {
          engine: 'acp',
          source: 'local',
          mode: 'never',
          entry,
          version: record.version,
          generation: option,
          location: record.name,
          model: id,
          acp: { program: entry, record, live: profile },
        });
      }
      this.bots.invalidate?.();
      return this.list();
    } catch (e) {
      return this.list(this.retiring.size ? 'recovery' : e instanceof ProfileError ? e.problem : 'trial');
    }
  }
  private forget(record: AcpRecord) {
    this.textProfiles.delete(record.revision);
    this.tickets.delete(record.revision);
    for (const choice of this.approvals.get(record.revision)?.options ?? [])
      this.runtime.products.acp.delete(choice.option);
    this.approvals.delete(record.revision);
  }
  request(op: AcpOperation, signal?: AbortSignal) {
    return this.queue.run(async () => {
      const stop = signal ? AbortSignal.any([this.lifecycle, signal]) : this.lifecycle;
      stop.throwIfAborted();
      this.kernel.assertOwnership();
      this.kernel.assertReadable();
      if (op.op === 'configure') throw new OperationError('invalid');
      if (op.op === 'catalog') return this.catalog(stop);
      if (op.op === 'checkLogin') {
        if (op.engine === 'codex') this.codexCheck = undefined;
        if (!this.available) return this.list('unsupported');
        const config = this.bots.config.externalDispatch;
        await this.runtime.discover(this.ctx, config, true, op.engine, stop);
        stop.throwIfAborted();
        if (op.engine !== 'codex') return this.list();
        const runtime = this.runtime.get();
        if (!runtime || typeof runtime.entry === 'string') return this.list();
        const home = codexHome();
        const { codexStatus } = await import('./cli-status.js');
        const login = await codexStatus(this.ctx, runtime.entry, stop);
        stop.throwIfAborted();
        if (this.runtime.get()?.entry !== runtime.entry || home !== codexHome())
          return this.list('changed');
        this.codexCheck = { generation: runtime.generation, home, login, checkedAt: Date.now() };
        return this.list();
      }
      if (this.bots.config.externalDispatch.enabled)
        await this.runtime.discover(this.ctx, this.bots.config.externalDispatch, op.op === 'refresh');
      if (op.op === 'refresh') {
        for (const [, record] of [...this.table.entries()]) {
          const approved = this.approvals.get(record.revision);
          if (!approved) continue;
          const verified = await this.verify(record).catch(() => undefined);
          stop.throwIfAborted();
          if (verified?.fingerprint === record.fingerprint && approved.profile.valid()) continue;
          this.forget(record);
          if (verified?.fingerprint !== record.fingerprint) this.stale.add(record.revision);
          await this.revoke(record.id);
          this.bots.invalidate?.();
        }
      }
      if (op.op === 'list' || op.op === 'refresh') return this.list();
      const ref = op.op === 'probe' ? op.replace : op;
      const old = ref ? this.table.get(storageKey(ref.id)) : undefined;
      if (ref && (!old || old.revision !== ref.revision)) return this.list('changed');
      if (op.op === 'remove' || op.op === 'disable') {
        const record = need(old);
        const revision = randomUUID();
        const product = this.product(record);
        if (op.op === 'disable' && product && product !== 'qwen')
          await this.kernel.domain.table('projections').put('acp-catalog-' + revision, product);
        await this.update(record, op.op === 'remove' ? undefined : { ...record, revision, state: 'disabled' });
        return this.list();
      }
      if (!this.available) return this.list('unsupported');
      for (const thread of this.retiring) if (await thread.waitForClose()) this.retiring.delete(thread);
      if (this.retiring.size) return this.list('recovery');
      if (op.op === 'testProfile') {
        const record = need(old);
        if (record.state !== 'ready' || this.textProfiles.has(record.revision)) return this.list('changed');
        const program = await this.verify(record).catch(() => undefined);
        if (!program || program.fingerprint !== record.fingerprint) return this.list('program');
        try {
          await this.run(record, program, false, stop, undefined, true);
        } catch {
          return this.list(this.retiring.size ? 'recovery' : 'capability');
        }
        stop.throwIfAborted();
        this.kernel.assertOwnership();
        if (this.retiring.size || !program.valid() || this.table.get(storageKey(record.id))?.revision !== record.revision)
          return this.list('changed');
        this.textProfiles.add(record.revision);
        this.bots.invalidate?.();
        return this.list();
      }
      if (op.op === 'inspectProfile' || op.op === 'connectProfile') return this.profile(need(old), op, stop);
      const input = op.op === 'probe' ? op.spec : need(old);
      if (input.template === 'antigravity' || !matchesCatalog(input)) return this.list('program');
      const spec = { ...input, template: input.template === 'qwen' ? ('qwen' as const) : ('custom' as const) };
      if (op.op === 'trial' && old?.state !== 'pending') return this.list('changed');
      if (
        reserved.test(spec.name) ||
        [...this.table.entries()].some(
          ([, r]) => r.id !== old?.id && r.name.toLowerCase() === spec.name.toLowerCase(),
        )
      )
        return this.list('duplicate');
      const program = await this.verify(spec).catch(() => undefined);
      if (!program) return this.list('program');
      if (op.op === 'trial' && old && old.fingerprint !== program.fingerprint) {
        this.stale.add(old.revision);
        return this.list('changed');
      }
      const record: AcpRecord = {
        ...spec,
        revision: randomUUID(),
        id: old?.id ?? 'acp:' + randomUUID(),
        version: program.version,
        fingerprint: program.fingerprint,
        state: 'pending',
      };
      try {
        record.model = await this.run(record, program, op.op === 'probe', stop);
      } catch {
        return this.list(this.retiring.size ? 'recovery' : op.op === 'trial' ? 'trial' : 'protocol');
      }
      if (this.retiring.size) return this.list('recovery');
      stop.throwIfAborted();
      if (!program.valid()) return this.list('changed');
      if (op.op === 'trial') record.state = 'ready';
      // This pinned CLI advertises an external credential. No network or credentials
      // are granted to the offline template. Never promote a handshake to chat.
      const product = op.op === 'probe' ? op.spec.template : old && this.product(old);
      if (product && program.verifiedProduct === product) record.state = 'auth';
      if (product && product !== 'custom' && product !== 'qwen')
        await this.kernel.domain.table('projections').put('acp-catalog-' + record.revision, product);
      await this.update(old, record);
      return this.list();
    });
  }
  private async update(old: AcpRecord | undefined, next: AcpRecord | undefined) {
    this.kernel.assertOwnership();
    this.lifecycle.throwIfAborted();
    if (old && this.table.get(storageKey(old.id))?.revision !== old.revision) throw new OperationError('conflict');
    if (next) await this.table.put(storageKey(next.id), next);
    else await this.table.delete(storageKey(need(old).id));
    if (old) {
      this.forget(old);
      this.stale.delete(old.revision);
      this.runtime.products.acp.delete(generation(old));
      await this.revoke(old.id);
      await this.kernel.domain.table('projections')?.delete('acp-catalog-' + old.revision);
    }
    this.bots.invalidate?.();
  }
  async close() {
    await this.queue.close();
    await Promise.allSettled([...this.retiring].map((t) => t.waitForClose()));
    this.runtime.products.acp.clear();
    this.approvals.clear();
    this.textProfiles.clear();
    this.tickets.clear();
  }
}
