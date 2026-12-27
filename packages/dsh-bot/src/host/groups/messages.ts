import { historyQuerySchema, type GroupHistoryResult } from '../../shared/group-history.js';
import { historyTurns, type HistoryTurns } from './history-index.js';
import { deliveryWindow, GroupEventWindow, historySelection } from './history-page.js';
import { engines } from './engines.js';
import { currentBook, deriveBook, recordsEnabled } from './task-records.js';
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session';
import {
  GROUP_ROOT_PRESET,
  GROUP_TIMELINE_LIMIT,
  groupPageSchema,
  groupMessageAttachment,
  groupFailureSchema,
  groupKey,
  type GroupKey,
  type GroupRecord,
  type GroupMessage,
  type GroupView,
  type GroupSummary,
  type GroupTurn,
} from '../../shared/groups.js';
import { OperationError, parse } from '../common/operations.js';

import { sameBot, textOf, terminal } from './model.js';
import type { GroupState } from './state.js';
import type { GroupRoots } from './roots.js';
import { relayMarkerIssue } from './relay-receipts.js';
import { countPendingGroupExports, projectExportReview } from './export-pending.js';
export class GroupMessages {
  constructor(
    private state: GroupState,
    private roots: GroupRoots,
  ) {}
  messages(g: GroupRecord, turns = this.state.turns(g), latestOnly = false): GroupMessage[] {
    const events = this.eventWindow(g, historyTurns(this.state, g, turns));
    return latestOnly ? events.latest() : events.all();
  }
  private eventWindow(g: GroupRecord, turns: HistoryTurns) {
    const agent = this.state.roots.get(g.id)?.agent ?? this.state.ctx.agents.get(g.rootSessionId as SessionId);
    const events = agent?.session.header.agentPreset === GROUP_ROOT_PRESET ? agent.session.snapshotEvents() : [];
    return new GroupEventWindow(events, (e: SessionEvent, headerOnly): GroupMessage[] => {
      if (e.type !== 'user/message') return [];
      const s = e.data.source;
      if (s.kind === 'dsh-bot-group') {
        if (s.group.groupId !== g.id || s.group.groupCreatedAt !== g.createdAt) return [];
        const guest = turns.get(s.turnId)?.guestQuestion;
        if (s.guestReply || s.relayReply || guest) {
          const receipt = this.state.table('deliveries').get(`${s.turnId}:${guest?.via ? 1 : 0}`);
          if (!guest || (guest.via ? !s.relayReply || s.guestReply : !s.guestReply || s.relayReply) || !sameBot(s.speaker.bot, guest.via?.bot ?? guest.bot) || !receipt ||
            receipt.state !== 'completed' || receipt.outputMessageId !== e.data.id || receipt.outputSeq !== Number(e.seq)) return [];
        }
      }
      const turn = turns.input(e.data.id);
      const turnId = turn?.id;
      const uploadSource = s.kind === 'user' ? s as typeof s & { group?: GroupKey; turnId?: string; rpcId?: string } : undefined;
      const legacyUpload = turnId !== undefined && uploadSource?.rpcId === turnId && uploadSource.turnId === turnId &&
        uploadSource.group?.groupId === g.id && uploadSource.group.groupCreatedAt === g.createdAt;
      // The directory only needs the latest sequence, time and speaker.
      const content = headerOnly ? [] : e.data.content;
      const attachments = content.flatMap(block => {
        if (block.type !== 'image' && block.type !== 'file') return [];
        const attachment = groupMessageAttachment(block, legacyUpload);
        return attachment ? [attachment] : [];
      });
      if (s.kind === 'dsh-bot-group') {
        const receipts = !headerOnly && !s.guestReply && !s.relayReply ? this.state.deliveries(s.turnId) : [];
        return [
          {
            id: e.data.id,
            seq: Number(e.seq),
            at: e.time,
            text: textOf(content),
            ...(attachments.length ? { attachments } : {}),
            ...(content.some((b) => b.type !== 'text') ? { hasNonText: true } : {}),
            turnId: s.turnId,
            speaker: s.speaker,
            ...(receipts.some(d => d.codex && d.outputMessageId === e.data.id)
              ? { executor: receipts.find(d => d.outputMessageId === e.data.id)?.codex?.engine ?? 'codex' as const } : {}),
            authorKind: 'bot' as const,
            replyTo: s.replyTo,
            causeId: s.causeId,
            ...(s.relayReply ? { relayReply: true as const } : s.guestReply ? { guestReply: true as const } : { childSessionId: s.childSessionId }),
            stopReason: s.stopReason,
            // Persisted log data: a malformed record drops only the detail, never the message.
            ...(!headerOnly && !s.guestReply && groupFailureSchema.safeParse(s.failure).success ? { failure: s.failure } : {}),
          },
        ];
      }
      if (s.kind === 'dsh-bot-group-followup' && s.group.groupId === g.id && s.group.groupCreatedAt === g.createdAt)
        return [{ id: e.data.id, seq: Number(e.seq), at: e.time, text: textOf(content), turnId: s.turnId, authorKind: 'user' as const, replyTo: s.replyTo }];
      if ((s.kind === 'dsh-bot-group-proactive' || s.kind === 'dsh-bot-group-owner-followup' || s.kind === 'dsh-bot-supergroup') &&
        s.group.groupId === g.id && s.group.groupCreatedAt === g.createdAt)
        return [{ id: e.data.id, seq: Number(e.seq), at: e.time, text: textOf(content), turnId: s.turnId, authorKind: 'proactive' as const }];
      if (g.supergroup && s.kind === 'user' && (s as { supergroupWorkId?: string }).supergroupWorkId === g.supergroup.workId &&
        (s as { group?: GroupKey }).group?.groupId === g.id && (s as { group?: GroupKey }).group?.groupCreatedAt === g.createdAt)
        return [{ id: e.data.id, seq: Number(e.seq), at: e.time, text: textOf(content), turnId: turnId ?? '', authorKind: 'user' as const }];
      return turnId ? [{ id: e.data.id, seq: Number(e.seq), at: e.time, text: textOf(content), turnId, ...(attachments.length ? { attachments, hasNonText: true } : {}), authorKind: 'user' as const, replyTo: turn?.replyTo }] : [];
    });
  }
  async openAttachment(key: GroupKey, messageId: string, attachmentId: string, signal = this.state.startup.signal) {
    const path = await this.state.queue.run(async () => {
      signal.throwIfAborted();
      const g = this.state.record(key);
      await this.roots.restore(g);
      const [message] = this.eventWindow(g, historyTurns(this.state, g)).byId(messageId),
        block = message?.attachments?.find(a => a.attachment.attachmentId === attachmentId);
      if (!block) throw new OperationError('not-found');
      const store = this.state.ctx.get('attachments');
      if (!store) throw new OperationError('unsupported');
      const path = block.type === 'file'
        ? store.fileHostPath(block.attachment as Parameters<typeof store.fileHostPath>[0])
        : store.imageHostPath(block.attachment as Parameters<typeof store.imageHostPath>[0]);
      if (!path) throw new OperationError('unsupported');
      return path;
    });
    signal.throwIfAborted();
    const controller = this.state.ctx.get('sessionController');
    if (!controller?.workspaceDesktop().available) throw new OperationError('unsupported');
    return controller.openWorkspacePath({ path }, signal);
  }
  async summary(g: GroupRecord, turns?: GroupTurn[], messages?: GroupMessage[]): Promise<GroupSummary> {
    if (!turns || !messages) {
      const lookup = historyTurns(this.state, g, turns);
      turns ??= lookup.candidates;
      messages ??= this.eventWindow(g, lookup).latest();
    }
    const members = this.state.members(g),
      unavailable: string[] = [];
    for (const m of members.filter((m) => m.enabled)) {
      try {
        await this.state.bot(m.bot);
      } catch {
        unavailable.push(m.id);
      }
    }
    const latest = messages.at(-1),
      read = this.state.table('read_state').get(g.id);
    const exportPendingCount = countPendingGroupExports(this.state, g, turns);
    return {
      ...(exportPendingCount === undefined ? {} : { exportPendingCount }),
      group: g,
      members,
      unread: Boolean(latest && latest.seq > (read?.throughSeq ?? -1)),
      readRevision: read?.revision ?? 0,
      ...(latest
        ? { latest: { seq: latest.seq, at: latest.at, ...(latest.speaker ? { speaker: latest.speaker } : {}) } }
        : {}),
      unavailableMemberIds: unavailable,
      running: turns.some((t) => !terminal(t)),
      ...(this.state.reasons.has(g.id) ? { reason: this.state.reasons.get(g.id) } : {}),
    };
  }
  async markRead(key: GroupKey, throughSeq: number, expectedRevision: number) {
    return this.state.queue.run(async () => {
      const g = this.state.record(key),
        old = this.state.table('read_state').get(g.id);
      if ((old?.revision ?? 0) !== expectedRevision) throw new OperationError('conflict');
      if (!this.eventWindow(g, historyTurns(this.state, g)).hasSequence(throughSeq)) throw new OperationError('invalid');
      const at = Date.now();
      await this.state.table('read_state').put(g.id, {
        id: g.id,
        group: key,
        throughSeq: Math.max(old?.throughSeq ?? -1, throughSeq),
        revision: expectedRevision + 1,
        createdAt: old?.createdAt ?? at,
        updatedAt: at,
        schemaVersion: 1,
      });
      this.state.changed();
      return true;
    });
  }
  async list() {
    return this.state.queue.run(async () => {
      this.state.check();
      return Promise.all(
        [...this.state.table('groups').entries()].map(([, value]) => value).map((g) => this.summary(g)),
      );
    });
  }
  async view(key: GroupKey, page: unknown = {}, owner = false) {
    const p = parse(groupPageSchema, page);
    return this.state.queue.run(async (): Promise<GroupView> => {
      const g = this.state.record(key);
      await this.roots.restore(g).catch(() => {});
      const turns = this.state.turns(g);
      const messages = this.messages(g, turns);
      const { beforeSeq } = p;
      const rows = beforeSeq === undefined ? messages : messages.filter(m => m.seq < beforeSeq);
      return {
        ...(await this.metadata(g, turns, messages, owner)),
        ...(owner && recordsEnabled(this.state,g) ? {taskIndex:deriveBook(currentBook(this.state,g),turns,messages)} : {}),
        turns: this.projectTurns(turns),
        deliveries: this.projectDeliveries(g, turns, owner).rows,
        messages: rows.slice(-p.limit),
        hasEarlier: rows.length > p.limit,
      };
    });
  }
  private async metadata(g: GroupRecord, turns: GroupTurn[], messages: GroupMessage[], owner: boolean) {
    return {
      ...(await this.summary(g, turns, messages)),
      ...(owner && !g.supergroup ? { jointReply: true as const } : {}),
      engines: engines.get(this.state.registry)?.options(this.state,g).map(({ access, ...route }) =>
        owner && access ? { ...route, access } : route),
      memberLimit: this.state.memberLimit(Boolean(g.supergroup)),
      ...(this.state.registry.config?.groupConcurrentMembers === undefined ? {}
        : { concurrentMembersDefault: this.state.registry.config.groupConcurrentMembers }),
    };
  }
  private projectTurns(turns: GroupTurn[]) {
    return turns.map(({ delegatedEngines: _grants, jointReplyDigest: _review, ...turn }) => turn);
  }
  private projectDeliveries(g: GroupRecord, turns: GroupTurn[], owner: boolean, page?: { after?: string }) {
    const closed = this.state.closedExportReviews(groupKey(g));
    const deliveries = turns.flatMap(turn => this.state.deliveries(turn.id).map(stored => ({ id: stored.id, turn, stored })));
    // Slice receipts before accessing review or relay state. A continuation
    // must not repeat private lookups for the preceding delivery window.
    const window = page ? deliveryWindow(deliveries, page.after) : { rows: deliveries, nextDelivery: undefined };
    const rows: GroupView['deliveries'] = window.rows.map(({ turn: t, stored }) => {
      const delivery = projectExportReview(this.state, stored);
      const staleExportClosedAt = closed.get(delivery.id);
      if(delivery.codex){
        const {childSessionId, nativeRunId, codexThread, inputFlowId, inputFlowSessionId, ...receipt}=delivery;
        // Keep the engine label and permission mode visible, never the owner's proof.
        return { ...receipt, codex: owner ? delivery.codex : { ...delivery.codex, scope: 'redacted' },
          ...(staleExportClosedAt !== undefined ? { staleExportClosedAt } : {}) };
      }
      if (t.guestQuestion) {
        // Only the delivery receipt and approved answer are group-visible. The guest's session
        // handle, raw native errors and input-flow identifiers are private execution details.
        const { childSessionId, childMessageId, nativeRunId, failure, inputFlowId, inputFlowSessionId, relayAnswerFlowId, ...receipt } = delivery;
        const relayMarker = relayMarkerIssue(this.state, t, delivery);
        return { ...receipt, ...(relayMarker ? { relayMarker } : {}), ...(staleExportClosedAt !== undefined ? { staleExportClosedAt } : {}) };
      }
      return staleExportClosedAt === undefined ? delivery : { ...delivery, staleExportClosedAt };
    });
    return { rows, nextDelivery: window.nextDelivery };
  }
  async historyPage(key: GroupKey, raw: unknown, owner = false) {
    const query = parse(historyQuerySchema, raw);
    return this.state.queue.run(async (): Promise<GroupHistoryResult> => {
      const g = this.state.record(key);
      await this.roots.restore(g).catch(() => {});
      const turns = historyTurns(this.state, g);
      const events = this.eventWindow(g, turns);
      const page = historySelection(this.state, g, turns, events, query);
      const { current, directory, hasEarlier, throughSeq } = page;
      const taskIndex = owner && directory && recordsEnabled(this.state, g)
        ? deriveBook(currentBook(this.state, g), directory, events.all()) : undefined;
      const tasks = directory && query.scope === 'directory' && query.taskPage
        ? events.taskPage(directory, taskIndex, throughSeq, query.beforeTurnId, query.limit ?? GROUP_TIMELINE_LIMIT)
        : undefined;
      const { selected, rows, nextTurn } = tasks ?? page;
      // Ordinary directories jump directly to a published message. Only
      // the owner's task book displays execution state and needs receipts.
      const window = this.projectDeliveries(g, tasks && !taskIndex ? [] : selected, owner, {
        after: query.scope === 'route' ? undefined : query.afterDeliveryId,
      });
      const ids = new Set(selected.map(turn => turn.id));
      return {
        throughSeq, nextTurn, nextDelivery: window.nextDelivery,
        ...(tasks && { taskNumbers: tasks.taskNumbers }),
        view: {
          ...(await this.metadata(g, turns.candidates, current, owner)),
          ...(taskIndex && { taskIndex: { revision: taskIndex.revision, rows: taskIndex.rows.filter(row => ids.has(row.turnId)) } }),
          turns: this.projectTurns(selected), deliveries: window.rows, messages: rows, hasEarlier,
        },
      };
    });
  }
  async hasMessage(key: GroupKey, messageId: string): Promise<boolean> {
    return this.state.queue.run(async () => {
      const g = this.state.record(key);
      await this.roots.restore(g).catch(() => {});
      return this.eventWindow(g, historyTurns(this.state, g)).byId(messageId, Number.MAX_SAFE_INTEGER, true).length > 0;
    });
  }
}
