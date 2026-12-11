import type { Context } from '@deepseek-ai/cordis';
import type { SubagentActivation, SubagentProvider } from '@deepseek-ai/dsh-subagent';
import { SessionId } from '@deepseek-ai/dsh-session';
import { realpath, stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { DispatchAccess, DispatchOperation, DispatchPage, DispatchRow } from '../../shared/external-dispatch.js';
import { sameBot, type BotKey } from '../../shared/identity.js';
import { startBoundActivation } from './bound-activation.js';
import { digest as fingerprint, need, OperationError, Serial } from '../common/operations.js';
import { getBotBinding } from '../data-flow/agent-binding.js';
import type { DshBotRegistry } from '../registry.js';
import { openCodexThread, type CodexThread } from './codex-thread.js';
import { DispatchProviders } from './providers.js';
import { projectMainChatTurn } from './timeline.js';

type Prepare = Extract<DispatchOperation, { op: 'prepare' }>;
type Open = Extract<DispatchOperation, { op: 'openChat' | 'inspectChat' }>;
const preferenceKey = (bot: BotKey) => 'main-' + fingerprint([bot.botId, bot.botCreatedAt]);
interface Review { input: Prepare; provider: SubagentProvider; snapshot: string; text: string; revision: number; epoch: number }
interface Run { controller: AbortController; activation?: SubagentActivation; disposal?: Promise<void>; done?: Promise<void> }
const unresolved = (row: DispatchRow) => ['accepted', 'running', 'stopping', 'unknown'].includes(row.state);

export class ExternalDispatch {
  private readonly chats = new Map<string, {
    session: CodexThread; directory: string; bot: BotKey; revision: number; generation: string; epoch: number; inode: string; round: number;
    access: DispatchAccess; shareName: boolean; includeRole: boolean; includeInstructions: boolean;
  }>();
  private readonly queue = new Serial();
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
  private visibleRow(row: DispatchRow): DispatchRow {
    if (row.memoryEpoch === this.flow.kernel.epoch) return row;
    const { receiptFingerprint: _selection, userText: _userText, sentText: _sentText, output: _output, ...redacted } = row;
    return redacted;
  }
  private async put(row: DispatchRow) { await this.table.put(row.id, this.visibleRow(row)); }
  private main(bot: BotKey) { return this.bots.mainSessions?.boundMainSnapshot(bot.botId, bot.botCreatedAt)?.sessionId; }
  private parent(bot: BotKey, session: string) {
    const agent = this.ctx.get('agents')?.get(SessionId(session));
    const binding = agent && getBotBinding(agent);
    return agent && binding && sameBot(binding, bot) && !agent.session.header.parentSession ? agent : undefined;
  }
  private chat(bot: BotKey, sessionId: string) {
    const binding = this.chats.get(sessionId);
    if (!binding || !sameBot(binding.bot, bot)) return;
    if (binding.session.closed || this.main(bot) !== sessionId ||
        !this.bots.config.externalDispatch.enabled || this.flow.kernel.epoch !== binding.epoch ||
        this.connections.codexChat()?.generation !== binding.generation ||
        this.bots.botSnapshot(bot.botId, bot.botCreatedAt)?.updatedAt !== binding.revision) {
      binding.session.close();
      this.chats.delete(sessionId);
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
    const connection = need(this.connections.codexChat());
    if (this.closed || this.main(bot) !== op.sessionId || !record.allowedExecutors?.includes('codex') ||
        !this.bots.config.externalDispatch.enabled || !isAbsolute(op.directory)) throw new OperationError('unavailable');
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
      if (op.replaceChatId !== undefined && op.replaceChatId !== preference?.id) throw new OperationError('conflict');
      if (existing && !op.replaceChatId) {
        if (explicit || existing.directory !== directory || existing.access !== 'read-only') throw new OperationError('conflict');
        return;
      }
      if (explicit && preference && !op.replaceChatId) throw new OperationError('conflict');
      if (preference && [...this.runs.keys()].some(id => this.table.get(id)?.chatId === preference.id)) throw new OperationError('conflict');
    }
    const session = await openCodexThread(need(connection.entry), need(this.ctx.get('subprocess')), directory, connection.model,
      this.bots.config.externalDispatch.chatTimeoutMs ?? 180000, access);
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
      this.stopChatObserver ??= this.ctx.on('dsh-bot/changed', change => {
        for (const [id, binding] of this.chats) {
          if (binding.bot.botId === change.id && this.bots.botSnapshot(binding.bot.botId, binding.bot.botCreatedAt)?.updatedAt !== binding.revision) {
            binding.session.close(); this.chats.delete(id);
          }
        }
      });
      await this.preferences.put(preferenceKey(bot), { id: session.id, directory, bot });
      existing?.session.close();
      this.chats.set(op.sessionId, { session, directory, bot, revision: record.updatedAt, generation: connection.generation,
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
      if (source.chatId || source.state !== 'completed' || source.sessionId !== input.sessionId ||
          !sameBot(source.bot, bot) || source.memoryEpoch !== this.flow.kernel.epoch ||
          !source.output?.includes(input.receipt.excerpt) || !source.grantId ||
          this.flow.get(source.grantId).state !== 'delivered') throw new OperationError('conflict');
    }
    const first = binding?.round === 0 && binding.shareName ? binding : undefined;
    const identity = first?.shareName ? 'Your Bot name is ' + JSON.stringify(record.name) + '.' : undefined;
    const role = (input.includeRole || first?.includeRole) ? record.persona.prefix : undefined;
    const instructions = (input.includeInstructions || first?.includeInstructions) ? record.workInstructions : undefined;
    const text = [identity, role, instructions, input.receipt?.excerpt, input.text].filter(Boolean).join('\n\n');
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
    return this.queue.run(async (): Promise<DispatchPage> => {
      if (this.bots.config.externalDispatch.enabled) await this.connections.mount(this.ctx, this.bots.config.externalDispatch);
      const record = await this.bots.get(bot.botId);
      if (record.createdAt !== bot.botCreatedAt) throw new OperationError('conflict');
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
        await this.sendChat(bot, op);
      } else if (op.op !== 'list') {
        const row = need(this.table.get(op.id));
        if (!sameBot(bot, row.bot) || this.main(bot) !== row.sessionId) throw new OperationError('conflict');
        if (op.op === 'cancel') await this.cancel(row);
        else if (op.op === 'review') {
          const review = await this.validateReview(row);
          const { digest } = this.flow.review(row.id);
          if (digest !== row.digest) throw new OperationError('conflict');
          const binding = this.connections.lookup(row.executor);
          preview = { id: row.id, digest, executor: row.executor, access: row.access, directory: row.directory, text: review.text, version: binding.version, mode: binding.mode, model: binding.model };
        } else await this.confirm(row, op.digest);
      }
      const sessionId = this.main(bot);
      const rows: DispatchRow[] = [];
      for (const [, row] of this.table.entries()) {
        if (!sameBot(row.bot, bot) || row.sessionId !== sessionId) continue;
        let state = row.state;
        if (unresolved(row) && !this.runs.has(row.id)) state = 'unknown';
        if (state === 'review' && !this.fresh(row)) {
          this.reviews.delete(row.id);
          state = 'expired';
        }
        rows.push({ ...this.visibleRow(row), state });
      }
      const config = this.bots.config.externalDispatch;
      const binding = sessionId && this.chat(bot, sessionId);
      const preference = sessionId ? await this.preference(bot, sessionId) : undefined;
      return { inspection, preference: preference && sameBot(preference.bot, bot) ? preference : undefined, chatAvailable: !!this.connections.codexChat()?.entry && config.enabled && record.allowedExecutors?.includes('codex'),
        chat: binding ? { id: binding.session.id, account: binding.session.email, directory: binding.directory, model: binding.session.model, sources: binding.session.instructionSources, access: binding.access, includeRole: binding.includeRole, includeInstructions: binding.includeInstructions } : undefined,
        kind: 'dispatch', enabled: config.enabled, sessionId, online: !!sessionId && !!this.parent(bot, sessionId),
        previewChars: config.resultPreviewChars, connections: this.connections.list(), rows: rows.sort((a,b) => b.createdAt - a.createdAt), preview };
    });
  }
  private fresh(row: DispatchRow) {
    if (row.chatId && this.chat(row.bot, row.sessionId)?.session.id !== row.chatId) return false;
    return this.reviews.has(row.id) && Date.now() < row.createdAt + this.bots.config.memoryGrantTtlMs;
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
    if ([...this.table.entries()].some(([, other]) => unresolved(other) && other.directory === row.directory && (!row.chatId || other.state !== 'unknown' || !other.chatId || other.chatId === row.chatId))) throw new OperationError('conflict');
    const grantId = await this.flow.approveReview(row.id, digest);
    this.reviews.delete(row.id);
    const accepted = { ...row, grantId, state: 'accepted' as const };
    await this.put(accepted);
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
        });
        void result.catch(() => {});
        return { result };
      }, run.controller.signal, async () => {
        await binding.session.validate();
        await this.validateSnapshot(row, review);
      });
      void data.result.catch(() => {});
      await this.queue.run(() => this.put({ ...row, state: run.controller.signal.aborted ? 'stopping' : 'running' }));
      const result = await data.result;
      await this.queue.run(() => this.flow.kernel.serial(async () => {
        const retain = row.memoryEpoch === this.flow.kernel.epoch && this.flow.get(grantId).state === 'delivered';
        await this.put({ ...row, turnId: result.turnId, childId: binding.session.id, state: result.state,
          ...(retain ? { sentText: review.text, output: result.output } : {}) });
      }));
    } catch {
      await this.queue.run(() => this.put({ ...row, state: sent ? 'unknown' : run.controller.signal.aborted ? 'stopped' : 'failed' }));
    }
  }
  private async execute(row: DispatchRow, grantId: string, review: Review, run: Run) {
    const signal = run.controller.signal;
    const unsubscribe = this.ctx.on('subagent/provider-removed', name => {
      if (name === row.executor) run.controller.abort();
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
      await this.queue.run(async () => {
        if (this.table.get(row.id)?.state !== 'unknown') await this.put({ ...row, state: signal.aborted ? 'stopping' : 'running' });
      });
      if (signal.aborted) await this.disposeRun(run);
      const result = await activation.result;
      const output = result.output.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n');
      const state = result.stopReason === 'completed' ? 'completed' : result.stopReason === 'aborted' ? 'stopped' : 'failed';
      await this.queue.run(() => this.flow.kernel.serial(async () => {
        if (this.table.get(row.id)?.state === 'unknown') return;
        const retain = row.memoryEpoch === this.flow.kernel.epoch && this.flow.get(grantId).state === 'delivered';
        await this.put({ ...row, state, ...(retain ? { output: [output, result.diagnostic].filter(Boolean).join('\n') } : {}) });
      }));
    } catch {
      if (run.activation) await this.disposeRun(run).catch(() => {});
      await this.queue.run(async () => this.put({ ...row, state: attempted ? 'unknown' : signal.aborted ? 'stopped' : 'failed' }));
    } finally { unsubscribe(); }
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
    if (run.activation) void this.disposeRun(run).catch(() => this.queue.run(async () => {
      if (this.table.get(row.id)?.state === 'stopping') await this.put({ ...row, state: 'unknown' });
    })).catch(() => {});
  }
  async close() {
    this.closed = true;
    await this.queue.run(async () => {
      for (const run of this.runs.values()) {
        run.controller.abort();
        if (run.activation) void this.disposeRun(run).catch(() => {});
      }
      for (const binding of this.chats.values()) binding.session.close();
      this.chats.clear();
      this.stopChatObserver?.();
      this.stopObserving?.();
      this.reviews.clear();
    });
    await Promise.allSettled([...this.runs.values()].map(run => run.done));
    await this.connections.close();
    await this.queue.close();
  }
}
