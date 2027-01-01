import type { Context } from '@deepseek-ai/cordis';
import { randomBytes } from 'node:crypto';
import type { DshBotRegistry } from '../registry.js';
import { OperationError, Serial, digest } from '../common/operations.js';
import {
  channelInput,
  recordSummary,
  ruleSummary,
  type ChannelInput,
  type ChannelView,
  type ChannelRoster,
  type Policy,
  type Subject,
} from '../../shared/channels.js';
import { sameBot, type BotKey } from '../../shared/identity.js';
import { hasCredential } from '../../shared/secrets.js';
import type { Computers } from '../bot-computer/service.js';
import { id } from '../bot-computer/protocol.js';
import {
  appBinding,
  channelFor,
  assertAllowed,
  bindingKey,
  describe,
  findRule,
  isActive,
  parseEvent,
  sessionKey,
  syncKey,
  type Binding,
  type ImService,
  type Row,
  type Rule,
  type Store,
} from './contract.js';
import type { ChannelPlatforms } from './platforms.js';
import { control, decide, previewAction } from './policy.js';
import { managedSender, settleDelivery, type Sender } from './replies.js';
import { nativeChannel, type Generate } from './agent.js';
import { projectRoot } from './project.js';
import { ChannelTranscripts } from './transcript.js';
import { mainOf, submitFromDesktop, validateSource } from './sync.js';
import type { SyncInput, TranscriptRequest } from '../../shared/channel-chat.js';
import { Worker } from './worker.js';

interface Claim {
  generation: string;
  im: ImService;
  controller: AbortController;
  dispose?: () => void;
  state: ChannelView['state'];
}
export class MessageChannels {
  private readonly admin = new Serial();
  private readonly inbox = new Serial();
  private readonly claims = new Map<string, Claim>();
  private readonly worker: Worker;
  private readonly transcripts?: ChannelTranscripts;
  private stopping = false;
  private timer?: ReturnType<typeof setInterval>;
  private refreshing = false;
  constructor(
    private ctx: Context,
    private registry: DshBotRegistry,
    private store: Store,
    private platforms: ChannelPlatforms,
    private computers?: Computers,
    generate?: Generate,
    send?: Sender
  ) {
    if (ctx.sessionController && ctx.agents) this.transcripts = new ChannelTranscripts(ctx, registry, store, platforms);
    this.worker = new Worker(
      registry,
      store,
      (r) => this.authority(r),
      generate ?? nativeChannel(ctx, registry),
      send ?? managedSender(registry),
      computers
    );
  }
  private get bindings() {
    return this.store.table('bindings');
  }
  private get messages() {
    return this.store.table('messages');
  }
  private get config() {
    const cfg = this.registry.config.messageChannels;
    assertAllowed(cfg);
    return cfg;
  }
  private service(app: Binding) {
    return this.platforms.get(app.platform)?.transport(this.ctx);
  }
  private links(bot: BotKey) {
    return [...this.bindings.entries()].filter(([, app]) => app.active && sameBot(bot, app.bot));
  }
  // Binding is independent of current connectivity and permission to deliver.
  // No per-member IM calls or rules, message previews or channel IDs in group UI.
  roster(): ChannelRoster {
    if (this.stopping) return [];
    const rows = new Map<string, ChannelRoster[number]>();
    let directory: ReturnType<DshBotRegistry['dispatchAccessSnapshot']> | undefined;
    for (const [, link] of this.bindings.entries()) {
      if (!link.active) continue;
      const adapter = this.platforms.get(link.platform);
      if (!adapter) continue;
      directory ??= this.registry.dispatchAccessSnapshot();
      const { botId, botCreatedAt } = link.bot;
      if (directory.get(botId)?.createdAt !== botCreatedAt) continue;
      const key = JSON.stringify([botId, link.platform]);
      const current = rows.get(key);
      if (current) current.count++;
      else rows.set(key, {
        bot: { botId, botCreatedAt },
        platform: adapter.info.id,
        name: { ...adapter.info.name },
        count: 1,
      });
    }
    return Array.from(rows.values());
  }
  private snapshot(bot: BotKey) {
    const record = this.registry.botSnapshot(bot.botId, bot.botCreatedAt);
    assertAllowed(record);
    return record;
  }
  private selected(bot: BotKey) {
    const selected = this.snapshot(bot).model ?? this.ctx.get('agentDefaultModel')?.currentSelection();
    assertAllowed(selected?.provider && selected.model);
    return { provider: selected.provider, model: selected.model };
  }
  private authority(row: Row) {
    const app = channelFor(this.store, row),
      current = this.claims.get(row.generation);
    assertAllowed(
      !this.stopping &&
        app?.active &&
        app.generation === row.generation &&
        current?.state === 'connected' &&
        current.im === this.service(app) &&
        row.event.channel === app.platform &&
        row.event.botId === app.account.botId &&
        current.generation === app.generation &&
        !current.controller.signal.aborted &&
        row.event.fingerprint === app.account.fingerprint
    );
    const rule = findRule(app, row.event);
    assertAllowed(
      rule &&
        rule.version === row.rule &&
        sessionKey(app, row.event, rule) === row.session &&
        (!rule.policy.expires || rule.policy.expires > Date.now())
    );
    if (row.desktop) {
      const { anchor, main, route } = row.desktop;
      const source = this.messages.get(anchor);
      assertAllowed(
        source &&
          mainOf(this.registry, app) === main &&
          source.at >= Date.now() - this.config.retentionDays * 86400000 &&
          validateSource(this.store, app, source, main)?.version === rule.version &&
          syncKey(main, app, source.event, rule) === route &&
          row.person.id === rule.person.id &&
          digest(row.event.reply) === digest(source.event.reply) &&
          row.event.botId === source.event.botId
      );
    }
    const bot = this.snapshot(row.bot);
    if (!control(row.text)) assertAllowed(digest(this.selected(row.bot)) === digest(rule.selection));
    if (rule.root && rule.policy.project)
      assertAllowed(digest(projectRoot(bot.defaultCwd, rule.policy.project.directory)) === digest(rule.root));
    const adapter = this.platforms.get(app.platform);
    assertAllowed(adapter);
    assertAllowed(
      adapter.info.scopes.includes(row.event.conversation.kind) &&
        (!row.event.reply.threadId || adapter.info.scopes.includes('topic'))
    );
    return { im: current.im, rule, name: bot.name, maxText: adapter.info.maxText };
  }
  private release(key: string) {
    const claim = this.claims.get(key);
    this.claims.delete(key);
    if (claim) {
      claim.controller.abort();
      try {
        claim.dispose?.();
      } catch {
        /* the signal already invalidated ingress */
      }
    }
  }
  private async connect(storageKey: string, app: Binding) {
    const key = app.generation,
      im = this.service(app);
    const old = this.claims.get(key);
    if (old && old.generation === app.generation && old.im === im && old.state === 'connected') return;
    this.release(key);
    if (!im || !app.active || this.stopping) return;
    const current: Claim = { generation: app.generation, im, controller: new AbortController(), state: 'connecting' };
    this.claims.set(key, current);
    try {
      const account = await describe(im, app.account.botId, app.platform);
      if (!account.connected) {
        current.state = 'disconnected';
        return;
      }
      if (!account.ready || !account.fingerprint || account.fingerprint !== app.account.fingerprint) {
        current.state = 'changed';
        return;
      }
      const signal = current.controller.signal;
      signal.throwIfAborted();
      const off = await im.consumeInbound(account.botId, {
        expectedFingerprint: account.fingerprint,
        signal,
        onEvent: (event, delivery) =>
          this.intake(storageKey, current, event, AbortSignal.any([signal, delivery.signal])),
      });
      if (this.stopping || im !== this.service(app) || signal.aborted || this.claims.get(key) !== current) {
        off();
        return;
      }
      current.dispose = off;
      current.state = 'connected';
    } catch (error) {
      current.controller.abort();
      current.state = (error as { code?: string }).code === 'consumer-conflict' ? 'conflict' : 'disconnected';
    }
  }
  private intake(key: string, claim: Claim, raw: unknown, signal: AbortSignal) {
    return this.inbox.run(async () => {
      const ignore = { accepted: true };
      signal.throwIfAborted();
      const app = structuredClone(this.bindings.get(key));
      assertAllowed(
        !this.stopping &&
          app?.active &&
          this.claims.get(app.generation) === claim &&
          claim.im === this.service(app) &&
          app.generation === claim.generation
      );
      if (!this.registry.botSnapshot(app.bot.botId, app.bot.botCreatedAt)) return ignore;
      const adapter = this.platforms.get(app.platform);
      assertAllowed(adapter);
      const packet = parseEvent(adapter.normalize ? adapter.normalize(raw) : raw, app, this.config.maxAgeMs);
      if (
        !packet ||
        !adapter.info.scopes.includes(packet.e.conversation.kind) ||
        (packet.e.reply.threadId && !adapter.info.scopes.includes('topic'))
      )
        return ignore;
      const { e, text, time, key: msg } = packet;
      const prev = this.messages.get(msg);
      if (prev) {
        if (
          prev.generation === app.generation &&
          prev.event.actor.id === e.actor.id &&
          (prev.event.text !== e.text || digest(prev.event.reply) !== digest(e.reply))
        ) {
          const rule = app.rules.find((r) => r.version === prev.rule);
          if (rule) void this.worker.cancel(prev, rule).catch(() => {});
        }
        return ignore;
      }
      if (
        Array.from(this.messages.entries()).some(
          ([, r]) => r.generation === app.generation && r.event.eventId === e.eventId
        )
      )
        return ignore;
      const now = Date.now();
      if (app.pair && app.pair.expires > now && time >= app.pair.since && digest(text) === app.pair.digest) {
        if (app.pair.candidate) return ignore;
        const existing = findRule(app, e);
        app.pair.candidate = {
          id: existing?.person.id ?? id(),
          actor: e.actor.id,
          conversation: e.conversation.id,
          kind: e.conversation.kind,
          ...(e.actor.name ? { name: e.actor.name } : {}),
        };
        app.revision++;
        signal.throwIfAborted();
        await this.bindings.put(key, app);
        return ignore;
      }
      if (/^DSH-[A-F0-9]{12}$/i.test(text)) return ignore;
      const rule = findRule(app, e);
      if (!rule || time < rule.since || (rule.policy.expires ?? Infinity) <= now) return ignore;
      const command = control(text);
      if (!command && rule.policy.modes.chat === 'deny' && rule.policy.modes.task === 'deny') return ignore;
      // Several deliveries, including a reset, can share a millisecond. A
      // later message must never enter an earlier turn's model context.
      const session = sessionKey(app, e, rule);
      let at = now;
      for (const [, previous] of this.messages.entries())
        if (previous.session === session) at = Math.max(at, previous.at + 1);
      const entry: Row = {
        key: msg,
        request: id(),
        bot: app.bot,
        person: rule.person,
        event: e,
        generation: app.generation,
        text,
        at,
        session,
        rule: rule.version,
        calls: 0,
        state: 'received',
        delivery: 'none',
        deadline: Math.min(now + rule.policy.ttlMinutes * 60000, rule.policy.expires ?? Infinity),
      };
      signal.throwIfAborted();
      await this.messages.put(msg, entry);
      this.transcripts?.schedule(entry);
      if (!signal.aborted && claim.state === 'connected') this.worker.schedule(entry);
      return ignore;
    });
  }
  private async refresh() {
    for (const [key, app] of this.bindings.entries()) {
      if (!app.active || this.stopping) continue;
      if (!this.registry.botSnapshot(app.bot.botId, app.bot.botCreatedAt)) {
        await this.retire(key, app);
        continue;
      }
      const claim = this.claims.get(app.generation);
      if (claim?.state === 'connected') {
        try {
          assertAllowed(claim.im === this.service(app));
          const account = await describe(claim.im, app.account.botId, app.platform);
          if (account.ready && account.connected && account.fingerprint === app.account.fingerprint) continue;
        } catch {
          /* release an unverifiable account */
        }
        this.release(app.generation);
        await Promise.allSettled(app.rules.map((r) => this.worker.revoke(r.version, r)));
      }
      await this.connect(key, app);
    }
    const cutoff = Date.now() - this.config.retentionDays * 86400000;
    for (const [key, d] of this.store.table('deliveries').entries()) {
      if (d.time < cutoff) await this.store.table('deliveries').delete(key);
    }
    const journal = Array.from(this.messages.entries(), ([, r]) => r).sort((a, b) => a.at - b.at);
    for (const r of journal) {
      if (r.at >= cutoff || isActive(r)) this.transcripts?.schedule(r);
      if (!isActive(r)) {
        if (r.at < cutoff) {
          await this.messages.delete(r.key);
          this.transcripts?.forget(r.key);
          await this.store.table('timeline').delete(r.key);
        }
        continue;
      }
      if (r.deadline <= Date.now()) {
        if (r.state === 'waiting' || r.state === 'received' || r.state === 'queued' || this.worker.canResume(r))
          await this.messages.put(r.key, { ...r, state: 'failed', issue: 'expired' });
        continue;
      }
      const state = this.claims.get(r.generation);
      if (state?.state !== 'connected' || state.generation !== r.generation) continue;
      if (r.state === 'received' || r.state === 'queued' || this.worker.canResume(r)) this.worker.schedule(r);
    }
  }
  start() {
    const update = () => {
      if (this.refreshing || this.stopping) return;
      this.refreshing = true;
      void this.admin
        .run(() => this.refresh())
        .catch(() => {})
        .finally(() => {
          this.refreshing = false;
        });
    };
    this.timer = setInterval(update, this.config.pollMs);
    this.timer.unref?.();
    return this.admin.run(async () => {
      for (const [key, stored] of this.messages.entries()) {
        const r = settleDelivery(this.store, stored);
        if (['running', 'planning', 'stopping'].includes(r.state) && !this.worker.canResume(r)) {
          await this.messages.put(key, { ...r, state: 'uncertain', issue: 'interrupted' });
        } else if (r !== stored) await this.messages.put(key, r);
      }
      for (const [key, delivery] of this.store.table('deliveries').entries()) {
        if (delivery.state === 'sending')
          await this.store.table('deliveries').put(key, { ...delivery, state: 'unknown' });
      }
      await this.refresh();
    });
  }
  sync(input: SyncInput) {
    return this.inbox.run(async () => {
      assertAllowed(!this.stopping);
      return submitFromDesktop(
        input,
        this.store,
        this.registry,
        this.platforms,
        (app) => {
          const claim = this.claims.get(app.generation);
          return (
            claim?.state === 'connected' &&
            claim.im === this.service(app) &&
            !claim.controller.signal.aborted &&
            claim.generation === app.generation
          );
        },
        (row) => this.authority(row),
        (row) => {
          this.transcripts?.schedule(row);
          this.worker.schedule(row);
        }
      );
    });
  }
  transcript(input: TranscriptRequest) {
    if (!this.transcripts) throw new OperationError('unavailable');
    return this.transcripts.read(input).map((r) => ({ ...r, pending: r.pending || this.worker.inFlight(r.key) }));
  }
  private view(bot: BotKey, selected?: string): ChannelView {
    const links = this.links(bot).map(([, link]) => link);
    const platforms = this.platforms.list().map((p) => {
      const adapter = this.platforms.get(p.id);
      const availability = adapter?.transport(this.ctx)
        ? ('ready' as const)
        : adapter?.installed(this.ctx)
          ? ('incompatible' as const)
          : ('missing' as const);
      return { ...p, availability };
    });
    const stateOf = (link: Binding): ChannelView['state'] => {
      const adapter = this.platforms.get(link.platform);
      if (!adapter) return 'incompatible';
      if (!adapter.installed(this.ctx)) return 'missing';
      if (!adapter.transport(this.ctx)) return 'incompatible';
      return this.claims.get(link.generation)?.state ?? 'disconnected';
    };
    const defaults = this.store.table('defaults').get(bindingKey(bot));
    const target = defaults?.primary;
    const primary = links.some(
      (a) =>
        a.generation === target?.channelId &&
        a.rules.some(
          (rule) =>
            rule.person.id === target.subjectId &&
            rule.person.kind === 'dm' &&
            (rule.policy.expires ?? Infinity) > Date.now() &&
            (rule.policy.modes.chat !== 'deny' || rule.policy.modes.task !== 'deny')
        )
    )
      ? target
      : undefined;
    const channels = links.map((a) => ({ ...this.platforms.label(a, links), state: stateOf(a) }));
    const directory = { channels, platforms, primary, defaultVersion: defaults?.version ?? 0 };
    const app =
      links.find((a) => a.generation === selected) ??
      links.find((a) => a.generation === primary?.channelId) ??
      links[0];
    if (!app) {
      const state = platforms.some((p) => this.platforms.get(p.id)?.transport(this.ctx))
        ? 'off'
        : platforms.some((p) => this.platforms.get(p.id)?.installed(this.ctx))
          ? 'incompatible'
          : 'missing';
      return { ...directory, revision: 0, state, rules: [], records: [] };
    }
    const records = Array.from(this.messages.entries(), ([, r]) => r)
      .filter((r) => r.generation === app.generation)
      .sort((a, b) => Number(isActive(b)) - Number(isActive(a)) || b.at - a.at)
      .filter((r, i) => isActive(r) || i < 60)
      .map((r) => ({
        ...recordSummary.strip().parse(r),
        reserved: r.reserved,
        ...(r.desktop ? { fromDesktop: true } : {}),
        nativeSessionId: this.transcripts?.sessionFor(r.key),
      }));
    const pair = app.pair && app.pair.expires > Date.now() ? app.pair : undefined;
    return {
      ...directory,
      channelId: app.generation,
      revision: app.revision,
      state: stateOf(app),
      account: app.account,
      syncSubject: primary?.channelId === app.generation ? primary.subjectId : undefined,
      candidate: pair?.candidate,
      until: pair?.expires,
      rules: app.rules.map((r) => ruleSummary.strip().parse(r)),
      records,
    };
  }
  private async retire(key: string, app: Binding) {
    this.release(app.generation);
    await this.inbox.run(async () => {
      await this.bindings.put(key, { ...app, active: false, revision: app.revision + 1, rules: [], pair: undefined });
      await this.clearDefault(app);
    });
    await Promise.allSettled(app.rules.map((r) => this.worker.revoke(r.version, r)));
  }
  private async clearDefault(app: Binding, subject?: string) {
    const index = this.store.table('defaults'),
      key = bindingKey(app.bot),
      saved = index.get(key);
    if (saved?.primary?.channelId === app.generation && (!subject || subject === saved.primary.subjectId))
      await index.put(key, { version: saved.version + 1 });
  }
  async changed(botId: string) {
    return this.admin.run(async () => {
      for (const [key, app] of this.bindings.entries())
        if (app.active && app.bot.botId === botId && !this.registry.botSnapshot(botId, app.bot.botCreatedAt))
          await this.retire(key, app);
    });
  }
  private async makeRule(bot: BotKey, person: Subject, policy: Policy): Promise<Rule> {
    const selection = this.selected(bot);
    assertAllowed(!hasCredential(policy.role) && (!policy.expires || policy.expires > Date.now()));
    const rule: Rule = {
      person,
      version: id(),
      selection,
      model: `${selection.provider}/${selection.model}`,
      since: Date.now(),
      policy,
    };
    if (policy.modes.computer !== 'deny') {
      const pc = await this.computers?.binding(bot);
      assertAllowed(pc?.settings.model);
      rule.computer = { id: pc.id, revision: pc.revision, steps: pc.settings.steps };
    }
    if (policy.modes.read !== 'deny' || policy.modes.create !== 'deny' || policy.modes.write !== 'deny') {
      assertAllowed(policy.project);
      rule.root = projectRoot(this.snapshot(bot).defaultCwd, policy.project.directory);
    }
    return rule;
  }
  async request(input: ChannelInput): Promise<ChannelView> {
    const { bot, channelId, defaultVersion, revision, action } = channelInput.parse(input);
    this.snapshot(bot);
    if (action.kind === 'status') return this.view(bot, channelId);
    return this.admin.run(async () => {
      this.snapshot(bot);
      const links = this.links(bot);
      const current = links.find(([, a]) => a.generation === channelId);
      // Never apply a mutation to a different/default account. The id is
      // scoped to one particular binding, even when an account is re-linked.
      if (channelId && !current) throw new OperationError('conflict');
      if ((current?.[1].revision ?? 0) !== revision) throw new OperationError('conflict');
      if (action.kind === 'discover' || action.kind === 'bind') {
        const adapter = this.platforms.get(action.platform);
        const im = adapter?.transport(this.ctx);
        if (!adapter || !im) throw new OperationError('unavailable');
        const platform = adapter.info.id;
        const taken = (id: string, fingerprint?: string) =>
          Array.from(this.bindings.entries()).some(
            ([, b]) =>
              b.active &&
              b.platform === platform &&
              (b.account.botId === id || (fingerprint && b.account.fingerprint === fingerprint))
          );
        if (action.kind === 'discover') {
          const accounts = (await im.listBots()).filter((item) => item.channel === platform);
          const choices: NonNullable<ChannelView['choices']> = [];
          for (const { botId } of accounts) {
            if (taken(botId)) continue;
            const candidate = await describe(im, botId, platform).catch(() => ({
              botId,
              connected: false,
              ready: false,
              fingerprint: undefined,
            }));
            if (!taken(botId, candidate.fingerprint)) choices.push(candidate);
          }
          return {
            ...this.view(bot, channelId),
            choices,
            ...(choices.length < accounts.length ? { hasBoundAccounts: true } : {}),
          };
        }
        const account = await describe(im, action.account, platform);
        assertAllowed(
          account.connected &&
            account.ready &&
            account.fingerprint === action.fingerprint &&
            action.internalOnly &&
            im === adapter.transport(this.ctx)
        );
        if (taken(account.botId, account.fingerprint)) throw new OperationError('conflict');
        const binding = appBinding.parse({
          bot,
          platform,
          generation: id(),
          account,
          revision: 1,
          active: true,
          rules: [],
          linkedAt: Date.now(),
        });
        this.snapshot(bot);
        assertAllowed(!this.bindings.get(binding.generation));
        await this.bindings.put(binding.generation, binding);
        await this.connect(binding.generation, binding);
        return this.view(bot, binding.generation);
      }
      assertAllowed(current);
      const [key, stored] = current;
      const app = structuredClone(stored);
      assertAllowed(app.active);
      if (action.kind === 'unbind') {
        await this.retire(key, app);
        return this.view(bot);
      }
      if (action.kind === 'review' || action.kind === 'stop') {
        const r = structuredClone(this.messages.get(action.key));
        assertAllowed(r && sameBot(r.bot, bot) && app.generation === r.generation && isActive(r));
        const rule = app.rules.find((v) => v.version === r.rule);
        assertAllowed(rule);
        if (action.kind === 'stop' || !action.allow) {
          await this.worker.cancel(r, rule);
        } else {
          this.authority(r);
          assertAllowed(r.state === 'waiting' && r.deadline > Date.now() && !r.reviewed);
          r.reviewed = true;
          r.state = 'queued';
          await this.messages.put(r.key, r);
          this.worker.schedule(r);
        }
        return this.view(bot, channelId);
      }
      let code: string | undefined, prior: Rule | undefined;
      if (action.kind === 'rename') {
        if (action.alias) app.alias = action.alias;
        else delete app.alias;
      } else if (action.kind === 'pair') {
        code = `DSH-${randomBytes(6).toString('hex').toUpperCase()}`;
        app.pair = { digest: digest(code), since: Date.now(), expires: Date.now() + this.config.pairMs };
      } else if (action.kind === 'cancelPair') delete app.pair;
      else if (action.kind === 'sync') {
        const subjectId = action.subjectId;
        const preferences = this.store.table('defaults');
        const owner = bindingKey(app.bot);
        await this.inbox.run(async () => {
          const old = preferences.get(owner);
          if (this.bindings.get(key)?.revision !== revision || (old?.version ?? 0) !== defaultVersion)
            throw new OperationError('conflict');
          if (subjectId) {
            const rule = app.rules.find((r) => r.person.id === subjectId);
            assertAllowed(
              rule?.person.kind === 'dm' &&
                (rule.policy.expires ?? Infinity) > Date.now() &&
                (rule.policy.modes.chat !== 'deny' || rule.policy.modes.task !== 'deny')
            );
          } else assertAllowed(!old?.primary || old.primary.channelId === app.generation);
          this.snapshot(bot);
          await preferences.put(owner, {
            version: (old?.version ?? 0) + 1,
            ...(subjectId ? { primary: { channelId: app.generation, subjectId } } : {}),
          });
        });
        return this.view(bot, channelId);
      } else {
        prior = app.rules.find((r) => r.person.id === action.subjectId);
        const candidate = app.pair?.candidate;
        const person =
          prior?.person ??
          (candidate?.id === action.subjectId && (app.pair?.expires ?? 0) > Date.now() ? candidate : undefined);
        assertAllowed(person);
        if (action.kind === 'preview') {
          const op = previewAction(action.text);
          const { mode } = decide(action.policy, op);
          return { ...this.view(bot, channelId), preview: { action: op, mode } };
        }
        app.rules = app.rules.filter((r) => r.person.id !== action.subjectId);
        if (action.kind === 'save') {
          app.rules.push(await this.makeRule(bot, person, action.policy));
          if (candidate?.id === action.subjectId) delete app.pair;
        } else {
          assertAllowed(prior);
        }
      }
      await this.inbox.run(async () => {
        if (this.bindings.get(key)?.revision !== revision) throw new OperationError('conflict');
        this.snapshot(bot);
        await this.bindings.put(key, { ...app, revision: revision + 1 });
        if (
          action.kind === 'revoke' ||
          (action.kind === 'save' && action.policy.modes.task === 'deny' && action.policy.modes.chat === 'deny')
        )
          await this.clearDefault(app, action.subjectId);
      });
      if (prior) await this.worker.revoke(prior.version, prior);
      return { ...this.view(bot, channelId), code };
    });
  }
  async close() {
    this.stopping = true;
    clearInterval(this.timer);
    for (const key of this.claims.keys()) this.release(key);
    await this.admin.close();
    await this.inbox.close();
    await this.transcripts?.close();
    await this.worker.close();
    await this.store.close();
  }
}
