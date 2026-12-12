import type { Context } from '@deepseek-ai/cordis';
import type { SubagentActivation, SubagentProvider } from '@deepseek-ai/dsh-subagent';
import { SessionId } from '@deepseek-ai/dsh-session';
import { realpath, stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { randomUUID } from 'node:crypto';
import { dispatchIntro, remainingTaskChars } from '../../shared/external-dispatch.js';
import type { DispatchAccess, DispatchOperation, DispatchPage, DispatchRow } from '../../shared/external-dispatch.js';
import type { DispatchSummaryRequest, DispatchSummaryRow } from '../../shared/dispatch-summary.js';
import { sameBot, type BotKey } from '../../shared/identity.js';
import { startBoundActivation } from './bound-activation.js';
import { digest as fingerprint, need, OperationError, Serial } from '../common/operations.js';
import { getBotBinding } from '../data-flow/agent-binding.js';
import type { DshBotRegistry } from '../registry.js';
import { openCodexThread, type CodexThread } from './codex-thread.js';
import { DispatchProviders } from './providers.js';
import { historyPage } from './history.js';
import { summaryWindow } from './summary.js';
import type { BotRecord } from '../../shared/schema.js';
import { projectMainChatTurn } from './timeline.js';

type Prepare = Extract<DispatchOperation, { op: 'prepare' }>;
type Open = Extract<DispatchOperation, { op: 'openChat' | 'inspectChat' }>;
type DispatchReader = Pick<BotRecord, 'allowedExecutors' | 'updatedAt'>;
const preferenceKey = (bot: BotKey) => 'main-' + fingerprint([bot.botId, bot.botCreatedAt]);
interface Review { input: Prepare; provider: SubagentProvider; snapshot: string; text: string; revision: number; epoch: number }
interface Run { progress?: DispatchRow['progress']; controller: AbortController; activation?: SubagentActivation; disposal?: Promise<void>; done?: Promise<void> }
const unresolved = (row: DispatchRow) => row.resolvedAt === undefined && ['accepted', 'running', 'stopping', 'unknown'].includes(row.state);

// A visual edit must never kill a live project task. Keep every other field in
// the authorization snapshot so future permissions invalidate by default.
function contextRevision(record: BotRecord) {
  const { avatar, avatarColor, avatarVariant, description, order, updatedAt, townCardId, ...context } = record;
  return fingerprint(context);
}

export class ExternalDispatch {
  private readonly chats = new Map<string, {
    session: CodexThread; directory: string; bot: BotKey; revision: string; generation: string; epoch: number; inode: string; round: number;
    access: DispatchAccess; shareName: boolean; includeRole: boolean; includeInstructions: boolean;
  }>();
  // A provider handshake may take minutes. Serialize one Bot incarnation at
  // a time while reserving operation IDs and project roots across all Bots.
  private readonly queues = new Map<string, Serial>();
  private readonly accepting = new Set<string>();
  private readonly submitting = new Set<string>();
  private queue(bot: BotKey) {
    const key = preferenceKey(bot);
    let queue = this.queues.get(key);
    if (!queue) { queue = new Serial(); this.queues.set(key, queue); }
    return queue;
  }
  private readonly reviews = new Map<string, Review>();
  private readonly runs = new Map<string, Run>();
  private readonly epochs = new Map<string, number>();
  private stopChatObserver?: () => void;
  private stopObserving?: () => void;
  private closed = false;
  constructor(private ctx: Context, private bots: DshBotRegistry,
    private connections = new DispatchProviders(() => ctx.get('subagents'))) {}
  private get flow() { return need(this.bots.memoryOutlets); }
  private get preferences() { return this.flow.kernel.domain.table('external_main_chats'); }
  private get table() { return this.flow.kernel.domain.table('external_dispatches'); }
  private visibleRow(row: DispatchRow, reader?: BotRecord): DispatchRow {
    // A persisted receipt follows the memory epoch. The permission mask only
    // applies to an owner read, so revoking access never destroys the record.
    const legacy = reader?.allowedExecutors === undefined && !row.operationId && !row.timelineCommandId &&
      !!(row.chatId || row.messageId) && ['completed', 'failed', 'stopped'].includes(row.state);
    if (row.memoryEpoch === this.flow.kernel.epoch && (!reader || legacy ||
        (this.bots.config.externalDispatch.enabled && reader.allowedExecutors?.includes(row.executor)))) return row;
    const { receiptFingerprint: _selection, userText: _userText, sentText: _sentText, output: _output, ...redacted } = row;
    return redacted;
  }
  private async put(row: DispatchRow) { await this.table.put(row.id, this.visibleRow(row)); }
  private main(bot: BotKey) { return this.bots.mainSessions?.boundMainSnapshot(bot.botId, bot.botCreatedAt)?.sessionId; }
  /** A synchronous owner read. Do not enter request('list'): mounting providers,
   * migrating preferences, retiring chats and deleting reviews are all writes. */
  summary(query: DispatchSummaryRequest) {
    if (this.closed) throw new OperationError('unavailable');
    if (!this.bots.config.externalDispatch.enabled) return summaryWindow(query, [], 'disabled');
    const kernel = this.flow.kernel;
    kernel.assertOwnership();
    kernel.assertReadable();
    if (kernel.blocked) throw new OperationError('unavailable');
    const owners = this.bots.dispatchAccessSnapshot(query.bot?.botId);
    const mains = new Map<string, string | undefined>();
    const owner = (bot: BotKey) => {
      const record = owners.get(bot.botId);
      return record?.createdAt === bot.botCreatedAt ? record : undefined;
    };
    if (query.bot && !owner(query.bot)) throw new OperationError('conflict');
    const rows: DispatchSummaryRow[] = [];
    const project = (row: DispatchRow) => {
      if (row.memoryEpoch !== kernel.epoch || (query.bot && !sameBot(row.bot, query.bot))) return;
      const chat = !!row.chatId;
      // Chat preparation is internal. A normal reply is not an action item.
      if (chat && (row.state === 'review' || (!query.id && row.state === 'completed'))) return;
      const current = owner(row.bot);
      if (!current?.allowedExecutors?.includes(row.executor)) return;
      if (!mains.has(row.bot.botId)) mains.set(row.bot.botId, this.main(row.bot));
      const historical = mains.get(row.bot.botId) !== row.sessionId;
      const state = this.projectedState(row, historical, current);
      rows.push({
        id: row.id, bot: row.bot, sessionId: row.sessionId, executor: row.executor, createdAt: row.createdAt,
        state, chat, historical,
        ...(row.resolvedAt !== undefined ? { resolvedAt: row.resolvedAt } : {}),
        ...(chat && row.timelineCommandId ? { timelineCommandId: row.timelineCommandId } : {}),
        ...(!chat && row.messageId ? { messageId: row.messageId } : {}),
      });
    };
    const table = this.table;
    if (query.id) {
      if (!query.bot) throw new OperationError('invalid');
      const row = table.get(query.id);
      if (row?.id === query.id) project(row);
    } else {
      for (const [id, row] of table.entries()) if (id === row.id) project(row);
    }
    return summaryWindow(query, rows);
  }
  private parent(bot: BotKey, session: string) {
    const agent = this.ctx.get('agents')?.get(SessionId(session));
    const binding = agent && getBotBinding(agent);
    return agent && binding && sameBot(binding, bot) && !agent.session.header.parentSession ? agent : undefined;
  }
  async historyOwner(sessionId: string, commandId?: string, messageId?: string) {
    if (this.closed || !!commandId === !!messageId) throw new OperationError('invalid');
    this.flow.kernel.assertOwnership();
    this.flow.kernel.assertReadable();
    let owner: BotKey | undefined;
    for (const [, row] of this.table.entries()) {
      if (row.sessionId !== sessionId ||
          !(commandId ? row.chatId && row.timelineCommandId === commandId : !row.chatId && row.messageId === messageId)) continue;
      if (owner && !sameBot(owner, row.bot)) throw new OperationError('conflict');
      owner = row.bot;
    }
    const record = owner && this.bots.botSnapshot(owner.botId, owner.botCreatedAt);
    if (!owner || !record || record.id !== owner.botId || record.createdAt !== owner.botCreatedAt)
      throw new OperationError('not-found');
    return owner;
  }
  /** Sole owner path to replace a saved main. Keep the dispatch admission
   * barrier through the native compare-and-swap, including its final flush. */
  switchMain<T>(bot: BotKey, previous: string | null, change: () => Promise<T>): Promise<T> {
    return this.queue(bot).run(async () => {
      if (this.closed) throw new OperationError('unavailable');
      if (previous && this.bots.memoryOutlets && [...this.table.entries()].some(([, row]) =>
          sameBot(row.bot, bot) && row.sessionId === previous && unresolved(row))) throw new OperationError('busy');
      if (previous && this.bots.memoryOutlets) await this.preference(bot, previous);
      const result = await change();
      if (previous) {
        const binding = this.chats.get(previous);
        if (binding && sameBot(binding.bot, bot)) {
          binding.session.close();
          this.chats.delete(previous);
        }
        for (const [id, review] of this.reviews)
          if (review.input.sessionId === previous) this.reviews.delete(id);
      }
      return result;
    });
  }
  private matchesContext(bot: BotKey, revision: string) {
    const record = this.bots.botSnapshot(bot.botId, bot.botCreatedAt);
    return record && record.id === bot.botId && record.createdAt === bot.botCreatedAt &&
      record.allowedExecutors?.includes('codex') && contextRevision(record) === revision;
  }
  private retireChat(sessionId: string) {
    const binding = this.chats.get(sessionId);
    if (!binding) return;
    this.chats.delete(sessionId);
    const active = [...this.runs.entries()].find(([id]) => this.table.get(id)?.chatId === binding.session.id);
    if (!active) { binding.session.close(); return; }
    const [, run] = active;
    // Revocation blocks new sends immediately. Let a delivered turn acknowledge
    // interrupt before tearing down its process, bounded by the interrupt timer.
    run.controller.abort();
    void run.done?.finally(() => binding.session.close()).catch(() => {});
  }
  private chat(bot: BotKey, sessionId: string) {
    const binding = this.chats.get(sessionId);
    if (!binding || !sameBot(binding.bot, bot)) return;
    if (binding.session.closed || this.main(bot) !== sessionId ||
        !this.bots.config.externalDispatch.enabled || this.flow.kernel.epoch !== binding.epoch ||
        this.connections.codexChat()?.generation !== binding.generation ||
        !this.matchesContext(bot, binding.revision)) {
      this.retireChat(sessionId);
      return;
    }
    return binding;
  }
  private async preference(bot: BotKey, sessionId: string) {
    const key = preferenceKey(bot);
    const current = this.preferences.get(key);
    if (current) return sameBot(current.bot, bot) ? current : undefined;
    const legacy = this.preferences.get(sessionId);
    if (legacy && sameBot(legacy.bot, bot) && this.main(bot) === sessionId) {
      // Copy first: a crash can leave two references, but never drops this choice.
      await this.preferences.put(key, legacy);
      await this.preferences.delete(sessionId);
      return legacy;
    }
  }
  private async openChat(bot: BotKey, op: Open): Promise<DispatchPage['inspection']> {
    const record = need(this.bots.botSnapshot(bot.botId, bot.botCreatedAt));
    if (this.closed || this.main(bot) !== op.sessionId || !record.allowedExecutors?.includes('codex') ||
        !this.bots.config.externalDispatch.enabled || !isAbsolute(op.directory)) throw new OperationError('unavailable');
    const connection = this.connections.codexChat();
    if (!connection) throw new OperationError(this.connections.lookup('codex').status === 'absent'
      ? 'codex-not-installed' : 'codex-unsupported');
    if (!this.parent(bot, op.sessionId)) await this.ctx.get('sessionController')?.resolveAgent(SessionId(op.sessionId));
    const parent = need(this.parent(bot, op.sessionId));
    const directory = await realpath(op.directory);
    const info = await stat(directory, { bigint: true });
    if (!info.isDirectory()) throw new OperationError('invalid');
    const inode = String(info.dev) + '/' + String(info.ino);
    const existing = this.chat(bot, op.sessionId);
    const epoch = this.flow.kernel.epoch;
    const access = op.op === 'openChat' ? op.access ?? 'read-only' : 'read-only';
    const shareName = op.op === 'openChat' && !!op.inspectionId;
    if (op.op === 'openChat') {
      const preference = await this.preference(bot, op.sessionId);
      const explicit = op.access !== undefined || op.includeRole !== undefined || op.includeInstructions !== undefined ||
        op.expectedAccount !== undefined || op.expectedModel !== undefined || op.expectedBotRevision !== undefined || shareName;
      if (explicit && (!shareName || !op.expectedAccount || !op.expectedModel || op.expectedBotRevision !== record.updatedAt))
        throw new OperationError('conflict');
      if (op.restart && (!shareName || !op.replaceChatId || !existing)) throw new OperationError('conflict');
      if (op.replaceChatId !== undefined && op.replaceChatId !== preference?.id) throw new OperationError('conflict');
      if (existing && !op.replaceChatId) {
        if (explicit || existing.directory !== directory || existing.access !== 'read-only') throw new OperationError('conflict');
        return;
      }
      if (explicit && preference && !op.replaceChatId) throw new OperationError('conflict');
      if (!remainingTaskChars(this.bots.config.externalDispatch.maxTaskChars, dispatchIntro(record, shareName, op.includeRole, op.includeInstructions)))
        throw new OperationError('message-too-large');
      if (preference && [...this.runs.keys()].some(id => this.table.get(id)?.chatId === preference.id)) throw new OperationError('conflict');
    }
    const session = await openCodexThread(need(connection.entry), need(this.ctx.get('subprocess')), directory, connection.model,
      this.bots.config.externalDispatch.chatTimeoutMs ?? 180000, access, this.bots.config.externalDispatch);
    let retained = false;
    try {
      const current = this.bots.botSnapshot(bot.botId, bot.botCreatedAt);
      if (this.closed || !this.bots.config.externalDispatch.enabled || !current || current.updatedAt !== record.updatedAt ||
          this.main(bot) !== op.sessionId || this.parent(bot, op.sessionId) !== parent || this.flow.kernel.epoch !== epoch ||
          this.connections.codexChat()?.generation !== connection.generation) throw new OperationError('conflict');
      const inspection = { account: session.email, model: session.model, directory, sources: session.instructionSources };
      const inspectionId = fingerprint([bot.botId, bot.botCreatedAt, op.sessionId, record.updatedAt, connection.generation, epoch, inode, inspection]);
      if (op.op === 'inspectChat') return { ...inspection, inspectionId };
      if (shareName && (op.inspectionId !== inspectionId || op.expectedAccount !== session.email || op.expectedModel !== session.model))
        throw new OperationError('conflict');
      if (!op.restart && existing && !existing.session.closed && existing.inode === inode && existing.directory === directory &&
          existing.shareName === shareName && existing.includeRole === !!op.includeRole &&
          existing.includeInstructions === !!op.includeInstructions && existing.access === access &&
          existing.session.email === session.email && existing.session.model === session.model &&
          fingerprint(existing.session.instructionSources) === fingerprint(session.instructionSources)) {
        await existing.session.validate();
        if (this.chat(bot, op.sessionId) !== existing) throw new OperationError('conflict');
        return;
      }
      this.stopChatObserver ??= this.ctx.on('dsh-bot/changed', change => {
        for (const [id, binding] of this.chats) {
          if (binding.bot.botId === change.id && !this.matchesContext(binding.bot, binding.revision)) {
            this.retireChat(id);
          }
        }
      });
      await this.preferences.put(preferenceKey(bot), { id: session.id, directory, bot });
      existing?.session.close();
      this.chats.set(op.sessionId, { session, directory, bot, revision: contextRevision(record), generation: connection.generation,
        epoch, inode, round: 0, access, shareName, includeRole: op.includeRole ?? false, includeInstructions: op.includeInstructions ?? false });
      retained = true;
    } finally {
      if (!retained) session.close();
    }
  }
  private checked(bot: BotKey, input: Prepare) {
    const config = this.bots.config.externalDispatch;
    if (input.access && input.executor !== 'codex') throw new OperationError('invalid');
    const record = need(this.bots.botSnapshot(bot.botId, bot.botCreatedAt));
    const connection = this.connections.lookup(input.executor);
    if (this.closed || !config.enabled || !record.allowedExecutors?.includes(input.executor) ||
      connection.status !== 'verified' || this.main(bot) !== input.sessionId) throw new OperationError('unavailable');
    const binding = input.chatId ? this.chat(bot, input.sessionId) : undefined;
    if (input.chatId) {
      if (!binding || binding.session.id !== input.chatId || input.executor !== 'codex' || input.access !== binding.access ||
          input.directory !== binding.directory || input.messageId) throw new OperationError('conflict');
    } else if (input.includeRole || input.receipt) throw new OperationError('invalid');
    if (input.receipt) {
      const source = need(this.table.get(input.receipt.id));
      if (!record.allowedExecutors?.includes(source.executor) || source.state !== 'completed' || source.sessionId !== input.sessionId ||
          !sameBot(source.bot, bot) || source.memoryEpoch !== this.flow.kernel.epoch ||
          !source.output?.includes(input.receipt.excerpt) || !source.grantId) throw new OperationError('conflict');
      const grant = this.flow.get(source.grantId);
      const delivered = grant.envelope;
      if (grant.state !== 'delivered' || !grant.grantUse || !this.flow.kernel.snapshot.grantUses.has(grant.grantUse) ||
          !delivered || delivered.outlet !== 'external-dispatch' || !sameBot(delivered.binding.bot, bot) ||
          delivered.binding.epoch !== source.memoryEpoch || !delivered.binding.invocation.startsWith(source.sessionId + '/') ||
          delivered.binding.target.kind !== 'external' || delivered.binding.target.destination !== source.executor)
        throw new OperationError('conflict');
    }
    const first = binding?.round === 0 && binding.shareName ? binding : undefined;
    const prefix = dispatchIntro(record, !!first, input.includeRole || first?.includeRole, input.includeInstructions || first?.includeInstructions);
    const text = [prefix, input.receipt?.excerpt, input.text].filter(Boolean).join('\n\n');
    if (!input.text.trim() || [...text].length > config.maxTaskChars) throw new OperationError('invalid');
    return { connection, text, revision: record.updatedAt, epoch: this.epochs.get(input.executor) ?? 0 };
  }
  private async snapshot(bot: BotKey, input: Prepare) {
    if (!isAbsolute(input.directory)) throw new OperationError('invalid');
    const directory = await realpath(input.directory);
    const info = await stat(directory, { bigint: true });
    if (!info.isDirectory()) throw new OperationError('invalid');
    const { connection, text, revision, epoch } = this.checked(bot, input);
    const access = input.executor === 'codex' ? input.access ?? 'read-only' : undefined;
    const chat = input.chatId ? need(this.chat(bot, input.sessionId)) : undefined;
    if (chat && chat.inode !== String(info.dev) + '/' + String(info.ino)) throw new OperationError('conflict');
    const payload = JSON.stringify({ chatId: input.chatId, round: chat?.round, receipt: input.receipt?.id, includeRole: input.includeRole, access, messageId: input.messageId, sessionId: input.sessionId, executor: input.executor, generation: connection.generation,
      directory, epoch, device: String(info.dev), inode: String(info.ino), revision, includeInstructions: input.includeInstructions, text });
    return { access, connection, text, directory, payload, revision, epoch };
  }
  private async prepare(bot: BotKey, op: Prepare,
    timeline?: Pick<DispatchRow, 'operationId' | 'startsMainChat' | 'engineModel' | 'receiptFingerprint' | 'userText' | 'timelineSeq' | 'timelineOrder'>) {
    this.stopObserving ??= this.ctx.on('subagent/provider-removed', name => {
      if (name === 'codex' || name === 'claude-code') this.epochs.set(name, (this.epochs.get(name) ?? 0) + 1);
    });
    if (op.messageId && [...this.table.entries()].some(([, row]) => row.messageId === op.messageId &&
        row.sessionId === op.sessionId && sameBot(row.bot, bot) && (row.state === 'review' ? this.fresh(row) : !['expired', 'stopped', 'failed'].includes(row.state))))
      throw new OperationError('conflict');
    if (op.chatId) await need(this.chat(bot, op.sessionId)).session.validate();
    const s = await this.snapshot(bot, op);
    if (!this.parent(bot, op.sessionId)) {
      await this.ctx.get('sessionController')?.resolveAgent(SessionId(op.sessionId));
      this.checked(bot, op);
    }
    const envelope = this.flow.draft('external-dispatch', bot, op.sessionId, randomUUID(),
      { kind: 'external', destination: op.executor }, s.payload);
    const id = await this.flow.holdForReview(envelope);
    const { digest } = this.flow.review(id);
    const row: DispatchRow = { id, bot, chatId: op.chatId, sessionId: op.sessionId, executor: op.executor, access: s.access, messageId: op.messageId, generation: s.connection.generation,
        directory: s.directory, memoryEpoch: envelope.binding.epoch, createdAt: Date.now(), digest, state: 'review', ...timeline };
    try {
      await this.put(row);
    } catch (error) { await this.flow.rejectReview(id); throw error; }
    this.reviews.set(id, { input: op, provider: s.connection.provider, snapshot: s.payload, text: s.text, revision: s.revision, epoch: s.epoch });
    return { id, digest, executor: op.executor, access: s.access, directory: s.directory, text: s.text, version: s.connection.version, mode: s.connection.mode, model: s.connection.model };
  }
  private async sendChat(bot: BotKey, op: Extract<DispatchOperation, { op: 'sendChat' }>) {
    if (this.main(bot) !== op.sessionId) throw new OperationError('conflict');
    const rows = [...this.table.entries()].map(([, row]) => row);
    const receiptFingerprint = op.receipt ? fingerprint([op.receipt.id, op.receipt.excerpt]) : undefined;
    const existing = rows.find(row => row.operationId === op.operationId);
    if (existing) {
      if (!sameBot(bot, existing.bot) || this.main(bot) !== op.sessionId || existing.sessionId !== op.sessionId ||
          existing.chatId !== op.chatId || existing.memoryEpoch !== this.flow.kernel.epoch || existing.userText !== op.text || existing.receiptFingerprint !== receiptFingerprint)
        throw new OperationError('conflict');
      // A request interrupted between persistence and acceptance is never replayed after reconnect.
      if (existing.state === 'review') throw new OperationError('recovery-needed');
      return;
    }
    const chat = need(this.chat(bot, op.sessionId));
    if (chat.session.id !== op.chatId) throw new OperationError('conflict');
    const parent = need(this.parent(bot, op.sessionId));
    // A new private main has no model request yet to register its reader. Never
    // repair an unlabelled historical conversation by assuming a clean origin.
    if (!this.flow.kernel.domain.table('flow_sessions').get(op.sessionId) && parent.status === 'idle' &&
        !parent.inbox.nextStep.length && !parent.inbox.nextTurn.length && !parent.session.surface.nodes.length &&
        !parent.session.snapshotEvents().some(event => ['user/message', 'assistant/message', 'tool/result'].includes(event.type))) {
      await this.flow.inherit(op.sessionId, { readers: [bot], originTrust: 'candidate', sourceVersions: [], restrictions: [], grants: [] });
    }
    const startsMainChat = !rows.some(row => row.chatId === op.chatId && row.sessionId === op.sessionId &&
      sameBot(row.bot, bot) && (row.timelineCommandId || row.turnId));
    const timelineOrder = rows.reduce((last, row) =>
      row.sessionId === op.sessionId && sameBot(row.bot, bot) ? Math.max(last, row.timelineOrder ?? 0) : last, 0) + 1;
    const preview = await this.prepare(bot, {
      op: 'prepare', executor: 'codex', sessionId: op.sessionId, directory: chat.directory, access: chat.access,
      text: op.text, chatId: op.chatId, includeInstructions: false, receipt: op.receipt,
    }, { operationId: op.operationId, startsMainChat, engineModel: chat.session.model, receiptFingerprint, userText: op.text, timelineOrder, timelineSeq: parent.session.seq });
    let row = need(this.table.get(preview.id));
    try {
      const timelineCommandId = await projectMainChatTurn(parent.ctx, parent, op.operationId);
      row = { ...row, timelineCommandId };
      await this.put(row);
      await this.confirm(row, preview.digest);
    } catch (error) {
      if (this.table.get(row.id)?.state === 'review') {
        await this.flow.rejectReview(row.id);
        this.reviews.delete(row.id);
        await this.put({ ...row, state: 'failed' });
      }
      throw error;
    }
  }
  request(bot: BotKey, op: DispatchOperation) {
    if (this.closed) return Promise.reject(new OperationError('unavailable'));
    return this.queue(bot).run(async (): Promise<DispatchPage> => {
      if (this.closed) throw new OperationError('unavailable');
      if (this.bots.config.externalDispatch.enabled && op.op !== 'cancel' && op.op !== 'resolveUnknown')
        await this.connections.mount(this.ctx, this.bots.config.externalDispatch, op.op === 'refreshConnections');
      const initial = await this.bots.get(bot.botId);
      if (initial.id !== bot.botId || initial.createdAt !== bot.botCreatedAt) throw new OperationError('conflict');
      this.flow.kernel.assertOwnership();
      this.flow.kernel.assertReadable();
      let preview: DispatchPage['preview'];
      let inspection: DispatchPage['inspection'];
      if (op.op === 'openChat' || op.op === 'inspectChat') inspection = await this.openChat(bot, op);
      else if (op.op === 'closeChat') {
        const preference = need(await this.preference(bot, op.sessionId));
        if (this.main(bot) !== op.sessionId || !sameBot(preference.bot, bot) || preference.id !== op.chatId ||
            [...this.runs.keys()].some(id => this.table.get(id)?.chatId === op.chatId)) throw new OperationError('conflict');
        const legacy = this.preferences.get(op.sessionId);
        if (legacy && sameBot(legacy.bot, bot)) await this.preferences.delete(op.sessionId);
        await this.preferences.delete(preferenceKey(bot));
        this.chats.get(op.sessionId)?.session.close(); this.chats.delete(op.sessionId);
      } else if (op.op === 'prepare') {
        preview = await this.prepare(bot, op);
      } else if (op.op === 'sendChat') {
        if (this.submitting.has(op.operationId)) throw new OperationError('conflict');
        this.submitting.add(op.operationId);
        try { await this.sendChat(bot, op); }
        finally { this.submitting.delete(op.operationId); }
      } else if (op.op !== 'list' && op.op !== 'refreshConnections') {
        const row = need(this.table.get(op.id));
        if (!sameBot(bot, row.bot)) throw new OperationError('conflict');
        if (op.op === 'resolveUnknown') {
          if (this.runs.has(row.id) || !unresolved(row)) throw new OperationError('conflict');
          // Manual reconciliation releases the project; it never claims a
          // terminal outcome, replays the request or recycles its grant.
          await this.put({ ...row, state: 'unknown', resolvedAt: Date.now() });
        } else if (op.op === 'cancel' && this.runs.has(row.id)) await this.cancel(row);
        else if (this.main(bot) !== row.sessionId) throw new OperationError('conflict');
        else if (op.op === 'cancel') await this.cancel(row);
        else if (op.op === 'review') {
          const review = await this.validateReview(row);
          const { digest } = this.flow.review(row.id);
          if (digest !== row.digest) throw new OperationError('conflict');
          const binding = this.connections.lookup(row.executor);
          preview = { id: row.id, digest, executor: row.executor, access: row.access, directory: row.directory, text: review.text, version: binding.version, mode: binding.mode, model: binding.model };
        } else await this.confirm(row, op.digest);
      }
      const current = this.main(bot);
      const sessionId = (op.op === 'list' && op.sessionId) || current;
      const historical = !!sessionId && sessionId !== current;
      const preference = !historical && sessionId ? await this.preference(bot, sessionId) : undefined;
      // No await after this point. A forget or Bot replacement during a slow
      // handshake must never make an old snapshot visible on the way out.
      this.flow.kernel.assertOwnership();
      this.flow.kernel.assertReadable();
      const record = this.bots.botSnapshot(bot.botId, bot.botCreatedAt);
      if (!record || record.id !== bot.botId || record.createdAt !== bot.botCreatedAt || current !== this.main(bot))
        throw new OperationError('conflict');
      if (preview && (!this.bots.config.externalDispatch.enabled || !record.allowedExecutors?.includes(preview.executor) ||
          this.reviews.get(preview.id)?.revision !== record.updatedAt || this.table.get(preview.id)?.memoryEpoch !== this.flow.kernel.epoch))
        throw new OperationError('conflict');
      const rows: DispatchRow[] = [];
      const orphans: NonNullable<DispatchPage['unresolved']> = [];
      for (const [, row] of this.table.entries()) {
        if (!sameBot(row.bot, bot)) continue;
        if (!historical && unresolved(row) && !this.runs.has(row.id)) {
          const { id, sessionId, directory, executor, createdAt } = row;
          orphans.push({ id, sessionId, directory, executor, createdAt });
        }
        if (row.sessionId !== sessionId) continue;
        const state = this.projectedState(row, historical, record);
        if (!historical && row.state === 'review' && state === 'expired') this.reviews.delete(row.id);
        rows.push({ ...this.visibleRow(row, record), state, progress: state === 'running' ? this.runs.get(row.id)?.progress : undefined });
      }
      if (historical && !rows.length) throw new OperationError('not-found');
      const config = this.bots.config.externalDispatch;
      const binding = !historical && sessionId && this.chat(bot, sessionId);
      const page: DispatchPage = { inspection, historical, maxTaskChars: config.maxTaskChars, unresolved: orphans,
        preference: preference && sameBot(preference.bot, bot) ? preference : undefined,
        chatAvailable: !historical && !!this.connections.codexChat()?.entry && config.enabled && record.allowedExecutors?.includes('codex'),
        chat: binding ? { id: binding.session.id, account: binding.session.email, directory: binding.directory, model: binding.session.model, sources: binding.session.instructionSources, access: binding.access, includeRole: binding.includeRole, includeInstructions: binding.includeInstructions,
          contextSent: binding.round > 0, remainingTaskChars: remainingTaskChars(config.maxTaskChars, binding.round === 0 && binding.shareName
            ? dispatchIntro(record, true, binding.includeRole, binding.includeInstructions) : '') } : undefined,
        kind: 'dispatch', enabled: !historical && config.enabled, sessionId, online: !historical && !!sessionId && !!this.parent(bot, sessionId),
        previewChars: config.resultPreviewChars, connections: historical ? [] : this.connections.list(), rows: rows.sort((a,b) => b.createdAt - a.createdAt), preview };
      return historyPage(page, op);
    });
  }
  private projectedState(row: DispatchRow, historical: boolean, reader: DispatchReader): DispatchRow['state'] {
    if (unresolved(row) && !this.runs.has(row.id)) return 'unknown';
    if (row.state === 'review' && (historical || !this.fresh(row, reader))) return 'expired';
    return row.state;
  }
  private fresh(row: DispatchRow, snapshot?: DispatchReader) {
    const review = this.reviews.get(row.id);
    if (!review || review.epoch !== (this.epochs.get(row.executor) ?? 0) ||
        !this.bots.config.externalDispatch.enabled || this.flow.kernel.epoch !== row.memoryEpoch ||
        Date.now() >= row.createdAt + this.bots.config.memoryGrantTtlMs) return false;
    const record = snapshot ?? this.bots.botSnapshot(row.bot.botId, row.bot.botCreatedAt);
    if (!record?.allowedExecutors?.includes(row.executor) || record.updatedAt !== review.revision) return false;
    return !row.chatId || this.chat(row.bot, row.sessionId)?.session.id === row.chatId;
  }
  private async validateSnapshot(row: DispatchRow, review: Review) {
    const next = await this.snapshot(row.bot, review.input);
    if (row.access !== next.access || review.snapshot !== next.payload || review.provider !== next.connection.provider) throw new OperationError('conflict');
  }
  private async validateReview(row: DispatchRow) {
    if (row.state !== 'review' || !this.fresh(row)) throw new OperationError('conflict');
    const review = need(this.reviews.get(row.id));
    await this.validateSnapshot(row, review);
    return review;
  }
  private async confirm(row: DispatchRow, digest: string) {
    if (row.digest !== digest) throw new OperationError('conflict');
    if (row.chatId && ['accepted','running','stopping','completed','stopped','unknown','failed'].includes(row.state)) return;
    const review = await this.validateReview(row);
    if (!this.parent(row.bot, row.sessionId)) throw new OperationError('unavailable');
    if (this.accepting.has(row.directory) || [...this.table.entries()].some(([, other]) =>
        unresolved(other) && other.directory === row.directory)) throw new OperationError('conflict');
    this.accepting.add(row.directory);
    let grantId: string;
    try {
      grantId = await this.flow.approveReview(row.id, digest);
      this.reviews.delete(row.id);
      await this.put({ ...row, grantId, state: 'accepted' });
    } finally { this.accepting.delete(row.directory); }
    const accepted = { ...row, grantId, state: 'accepted' as const };
    const run: Run = { controller: new AbortController() };
    this.runs.set(row.id, run);
    const execution = row.chatId ? this.executeChat(accepted, grantId, review, run) : this.execute(accepted, grantId, review, run);
    run.done = execution.finally(() => this.runs.delete(row.id));
    void run.done.catch(() => this.ctx.logger.warn('[dsh-bot] External dispatch receipt unavailable', { id: row.id }));
  }
  private async executeChat(row: DispatchRow, grantId: string, review: Review, run: Run) {
    let sent = false;
    try {
      const binding = need(this.chat(row.bot, row.sessionId));
      const data = await this.flow.dispatch(grantId, (envelope, signal) => {
        if (envelope.content !== review.snapshot) throw new OperationError('conflict');
        const result = binding.session.send(review.text, signal, () => {
          this.checked(row.bot, review.input);
          if (this.parent(row.bot, row.sessionId) === undefined || Date.now() >= row.createdAt + this.bots.config.memoryGrantTtlMs)
            throw new OperationError('conflict');
          binding.round++;
          sent = true;
        }, progress => { run.progress = progress; });
        void result.catch(() => {});
        return { result };
      }, run.controller.signal, async () => {
        await binding.session.validate();
        await this.validateSnapshot(row, review);
      });
      void data.result.catch(() => {});
      await this.queue(row.bot).run(() => this.put({ ...row, state: run.controller.signal.aborted ? 'stopping' : 'running' }));
      const result = await data.result;
      await this.queue(row.bot).run(() => this.flow.kernel.serial(async () => {
        const retain = row.memoryEpoch === this.flow.kernel.epoch && this.flow.get(grantId).state === 'delivered';
        await this.put({ ...row, turnId: result.turnId, childId: binding.session.id, state: result.state,
          ...(retain ? { sentText: review.text, output: result.output } : {}) });
      }));
    } catch {
      await this.queue(row.bot).run(() => this.put({ ...row, state: sent ? 'unknown' : run.controller.signal.aborted ? 'stopped' : 'failed' }));
    }
  }
  private async execute(row: DispatchRow, grantId: string, review: Review, run: Run) {
    const signal = run.controller.signal;
    const unsubscribe = this.ctx.on('subagent/provider-removed', name => {
      if (name === row.executor) run.controller.abort();
    });
    const stopWatching = this.ctx.on('dsh-bot/changed', change => {
      if (change.id !== row.bot.botId ||
          this.bots.botSnapshot(row.bot.botId, row.bot.botCreatedAt)?.allowedExecutors?.includes(row.executor)) return;
      run.controller.abort();
      if (run.activation) void this.disposeRun(run).catch(() => {});
    });
    let attempted = false;
    try {
      const activation = await this.flow.dispatch(grantId, (envelope, flowSignal) => {
        const { connection, text, revision, epoch } = this.checked(row.bot, review.input);
        if (epoch !== review.epoch || revision !== review.revision || text !== review.text || connection.provider !== review.provider || connection.generation !== row.generation || envelope.content !== review.snapshot)
          throw new OperationError('conflict');
        const parent = need(this.parent(row.bot, row.sessionId));
        const native = need(this.ctx.get('subagents'));
        if (Date.now() >= row.createdAt + this.bots.config.memoryGrantTtlMs) throw new OperationError('conflict');
        flowSignal.throwIfAborted();
        return startBoundActivation(this.ctx, native, {
          operation: row.id, access: row.access, target: review.provider, directory: row.directory, text, parent, signal: flowSignal,
          validate: () => this.validateSnapshot(row, review),
          beforeStart: () => {
            const current = this.checked(row.bot, review.input);
            if (current.connection.provider !== review.provider || current.connection.generation !== row.generation ||
              current.epoch !== review.epoch || current.revision !== review.revision || current.text !== text ||
              this.parent(row.bot, row.sessionId) !== parent || Date.now() >= row.createdAt + this.bots.config.memoryGrantTtlMs)
              throw new OperationError('conflict');
            attempted = true;
          },
        }).then(activation => {
          run.activation = activation;
          void activation.result.catch(() => {});
          return activation;
        });
      }, signal, () => this.validateSnapshot(row, review));
      row.childId = activation.childId;
      await this.queue(row.bot).run(async () => {
        if (this.table.get(row.id)?.state !== 'unknown') await this.put({ ...row, state: signal.aborted ? 'stopping' : 'running' });
      });
      if (signal.aborted) await this.disposeRun(run);
      const result = await activation.result;
      const output = result.output.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n');
      const state = result.stopReason === 'completed' ? 'completed' : result.stopReason === 'aborted' ? 'stopped' : 'failed';
      await this.queue(row.bot).run(() => this.flow.kernel.serial(async () => {
        if (this.table.get(row.id)?.state === 'unknown') return;
        const retain = row.memoryEpoch === this.flow.kernel.epoch && this.flow.get(grantId).state === 'delivered';
        await this.put({ ...row, state, ...(retain ? { output: [output, result.diagnostic].filter(Boolean).join('\n') } : {}) });
      }));
    } catch {
      if (run.activation) await this.disposeRun(run).catch(() => {});
      await this.queue(row.bot).run(async () => this.put({ ...row, state: attempted ? 'unknown' : signal.aborted ? 'stopped' : 'failed' }));
    } finally { stopWatching(); unsubscribe(); }
  }
  private disposeRun(run: Run) {
    run.disposal ??= need(run.activation).dispose();
    return run.disposal;
  }
  private async cancel(row: DispatchRow) {
    if (row.state === 'review') {
      await this.flow.rejectReview(row.id);
      this.reviews.delete(row.id);
      await this.put({ ...row, state: 'stopped' });
      return;
    }
    const run = this.runs.get(row.id);
    if (!run || !['running', 'accepted'].includes(row.state)) return;
    await this.put({ ...row, state: 'stopping' });
    run.controller.abort();
    if (run.activation) void this.disposeRun(run).catch(() => this.queue(row.bot).run(async () => {
      if (this.table.get(row.id)?.state === 'stopping') await this.put({ ...row, state: 'unknown' });
    })).catch(() => {});
  }
  async close() {
    this.closed = true;
    await Promise.all([...this.queues.values()].map(queue => queue.run(async () => {})));
    for (const run of this.runs.values()) {
      run.controller.abort();
      if (run.activation) void this.disposeRun(run).catch(() => {});
    }
    for (const binding of this.chats.values()) binding.session.close();
    this.chats.clear();
    this.stopChatObserver?.();
    this.stopObserving?.();
    this.reviews.clear();
    await Promise.allSettled([...this.runs.values()].map(run => run.done));
    await this.connections.close();
    await Promise.all([...this.queues.values()].map(queue => queue.close()));
    this.queues.clear();
  }
}
