import type { Agent } from '@deepseek-ai/dsh-agent';
import type { ToolResultMessage, UserMessage } from '@deepseek-ai/dsh-llm';
import { SessionLogOffset, type SessionEvent } from '@deepseek-ai/dsh-session';
import type { SubagentRunEndInfo } from '@deepseek-ai/dsh-subagent';
import { isDeepStrictEqual } from 'node:util';
import { sameBot } from '../../shared/identity.js';
import { digest } from '../common/operations.js';
import { historyBinding, type HistorySubject } from '../memory/history-subject.js';
import type { MemoryKernel } from '../memory/op-log.js';
import { isWorkspaceChildRequest, workspaceChildOf, type WorkspaceChild } from './workspace-child.js';

export function recordWorkspaceChild(kernel: MemoryKernel, child: Agent, lease: WorkspaceChild): Promise<void> {
  return kernel.serial(async () => {
    kernel.assertReadable(); kernel.assertOwnership();
    const table = kernel.domain.table('workspace_children');
    if (table.get(child.id) || lease.agent !== child || child.session.header.parentSession !== lease.parent.id)
      throw new Error('Workspace child identity changed');
    await table.put(child.id, { owner: lease.owner, parentId: lease.parent.id, parentCreatedAt: lease.parent.session.header.createdAt,
      childCreatedAt: child.session.header.createdAt, callId: lease.callId });
  });
}
export function isRecordedWorkspaceChild(kernel: MemoryKernel, agent: Agent): boolean {
  return !!kernel.domain.table('workspace_children').get(agent.id);
}
function lookup(kernel: MemoryKernel, parent: HistorySubject, childId: string) {
  const row = kernel.domain.table('workspace_children').get(childId), owner = historyBinding(parent);
  if (row && owner && sameBot(row.owner, owner) && row.parentId === parent.id && row.parentCreatedAt === parent.session.header.createdAt) return row;
}
export function matchesWorkspaceChildReceipt(kernel: MemoryKernel, lease: WorkspaceChild): boolean {
  const { agent, parent, callId } = lease;
  const row = lookup(kernel, parent, agent.id);
  return !!row && row.callId === callId && row.childCreatedAt === agent.session.header.createdAt &&
    agent.session.header.parentSession === parent.id && sameBot(lease.owner, row.owner);
}
/** Newer hosts render the native name. The rc.2 v0 catalog has only a
 * display label and renders the child ID for both creation and settlement. */
function catalogIdentity(data: SessionEvent<'subagent/catalog'>['data']): string | undefined {
  if (data.mode !== 'continuable') return;
  if ('name' in data) return typeof data.name === 'string' && data.name.trim() ? data.name : undefined;
  if (data.version === 0 && typeof data.label === 'string') return data.childId;
}
function catalogName(parent: Agent, id: string, created: number): string | undefined {
  for (const event of parent.session.snapshotEvents()) if (event.type === 'subagent/catalog') {
    const data = event.data;
    if (data.childId === id && data.childCreatedAt === created) return catalogIdentity(data);
  }
}
/** Bind the public creation tool's receipt back to the exact call
 * and local child, including after reopening the parent conversation. */
export function workspaceChildCallResult(kernel: MemoryKernel, parent: HistorySubject, callId: string, result: ToolResultMessage): boolean {
  if (result.isError || result.toolCallId !== callId) return false;
  for (const event of parent.session.snapshotEvents()) if (event.type === 'subagent/catalog') {
    const data = event.data, row = lookup(kernel, parent, data.childId);
    if (row?.callId !== callId || row.childCreatedAt !== data.childCreatedAt) continue;
    const identity = catalogIdentity(data);
    return !!identity && isDeepStrictEqual(result.content, [{ type: 'text', text: `started subagent ${identity}` }]);
  }
  return false;
}
/** A duplicate name creates no child. Verify the native rejection against the
 * earlier child in this parent without granting the failed call a receipt. */
export function workspaceChildNameConflict(kernel: MemoryKernel, parent: HistorySubject,
  call: SessionEvent<'tool/call'>, result: SessionEvent<'tool/result'>): boolean {
  const { error, message } = result.data;
  if (call.data.name !== 'subagent' || error?.name !== 'SubagentError' || error.code !== 'DUPLICATE_AGENT_NAME' ||
      message.isError !== true || message.source?.kind !== 'tool' || message.source.callId !== call.data.callId ||
      message.toolCallId !== call.data.callId) return false;
  let args: unknown;
  try { args = JSON.parse(call.data.arguments); } catch { return false; }
  if (!isWorkspaceChildRequest(args) || !args.name?.trim()) return false;
  const text = `Error: agent name ${JSON.stringify(args.name)} is already used by another subagent you created; choose another name`;
  if (!isDeepStrictEqual(message.content, [{ type: 'text', text }])) return false;
  for (const event of parent.session.snapshotEvents()) {
    if (event.type !== 'subagent/catalog' || !(event.seq < call.seq)) continue;
    const data = event.data;
    if (!('name' in data) || catalogIdentity(data) !== args.name) continue;
    const row = lookup(kernel, parent, data.childId);
    if (row && row.callId !== call.data.callId && row.childCreatedAt === data.childCreatedAt) return true;
  }
  return false;
}
export function workspaceChildNotice(kernel: MemoryKernel, parent: HistorySubject, message: UserMessage): boolean {
  if (message.source.kind !== 'subagent-settled') return false;
  const notice = lookup(kernel, parent, message.source.senderSessionId)?.notice;
  return !!notice && notice.id === message.id && notice.digest === digest(message);
}
const writing = new WeakMap<Agent, Promise<void>>();
const active = new WeakSet<Agent>();
export function waitWorkspaceChildNotices(_kernel: MemoryKernel, parent: Agent): Promise<void> | undefined {
  // Delivery can synchronously wake an idle parent before subagent/end fires.
  // Let that native delivery finish, then wait for its serialized receipt.
  return active.has(parent) ? Promise.resolve().then(() => writing.get(parent)) : writing.get(parent);
}
const endings: Record<string, string> = {
  completed: 'finished and will do no further work unless you send it more.',
  aborted: 'was stopped before it finished.', 'max-tokens': 'ran out of room before it finished.',
  refusal: 'declined the task.', error: 'failed before it finished.',
};
interface ChildRun {
  id: string; created: number; from: number; session: Agent['session']; childFrom: number;
}

/** DSH 0.3 appends a diagnostic to the notice but not to lastAssistantMessage.
 * Only one closed turn consuming work in this exact activation can attest it. */
function childDiagnostic(run: ChildRun, parent: Agent, stop: SubagentRunEndInfo['stopReason']): string | undefined {
  const { session } = run;
  if ((stop !== 'error' && stop !== 'aborted') || session.id !== run.id ||
      session.header.createdAt !== run.created || session.header.parentSession !== parent.id) return;
  const events = session.snapshotEvents(SessionLogOffset(run.childFrom));
  const starts = events.filter(e => e.type === 'turn/start'), ends = events.filter(e => e.type === 'turn/end');
  const start = starts[0], end = ends[0];
  if (starts.length !== 1 || ends.length !== 1 || !start || !end || start.data.turn !== end.data.turn ||
      !events.some(e => e.seq > start.seq && e.seq < end.seq &&
        ((e.type === 'step/start' && e.data.turn === end.data.turn) ||
          (e.type === 'agent/inbox/spliced' && !!e.data.removedCount && e.data.outcome !== 'canceled')))) return;
  const { reason } = end.data;
  if (stop === 'aborted' && reason.kind === 'aborted' && reason.reason.kind === 'user') return 'The user stopped this subagent.';
  if (stop === 'error' && reason.kind === 'error') {
    const { code, status } = reason.error;
    return `Subagent failure (code: ${code}${status === undefined ? '' : `; HTTP status: ${status}`})`;
  }
}

/** Sign only the native notice received at the end of this exact local activation.
 * Tool output and arbitrary messages bearing a child's name cannot sign themselves. */
export function observeWorkspaceChildResults(parent: Agent, kernel: MemoryKernel): () => void {
  const runs = new Map<string, ChildRun>();
  const start = parent.ctx.on('subagent/start', info => {
    if (!info.local || info.provider !== 'spawn' || ('parentSessionId' in info && info.parentSessionId !== parent.id)) return;
    const child = parent.ctx.get('agents')?.get(info.id), lease = child && workspaceChildOf(child);
    if (child && lease?.agent === child && lease.parent === parent && matchesWorkspaceChildReceipt(kernel, lease)) {
      runs.set(info.runId, { id: child.id, created: child.session.header.createdAt, from: parent.session.seq,
        session: child.session, childFrom: child.session.seq });
      active.add(parent);
    }
  });
  const end = parent.ctx.on('subagent/end', (info: SubagentRunEndInfo) => {
    const run = runs.get(info.runId); runs.delete(info.runId);
    if (!run || !info.local || info.provider !== 'spawn' || ('parentSessionId' in info && info.parentSessionId !== parent.id) || info.id !== run.id) return;
    if (!runs.size) active.delete(parent);
    const name = catalogName(parent, run.id, run.created);
    if (!name) return;
    // The parent may already have claimed the notice into a step. An inbox
    // snapshot would lose precisely the first completion that wakes the parent.
    const messages = new Map<string, UserMessage>();
    for (const event of parent.session.snapshotEvents(SessionLogOffset(run.from))) {
      if (event.type !== 'agent/inbox/spliced') continue;
      for (const message of event.data.inserted) {
        if (message.source.kind !== 'subagent-settled' || message.source.senderSessionId !== run.id) continue;
        const previous = messages.get(message.id);
        if (previous && !isDeepStrictEqual(previous, message)) return;
        messages.set(message.id, message);
      }
    }
    if (messages.size !== 1) return;
    const [message] = messages.values();
    if (message?.source.kind !== 'subagent-settled' || message.source.form !== 'notice' ||
        ('stopReason' in message.source && message.source.stopReason !== info.stopReason)) return;
    const output = (info.lastAssistantMessage ?? []).filter(b => b.type === 'text' && b.text.length > 0);
    // A workspace child cannot send a separate message, nor does it have a structured output contract.
    const [header, explanation, ...body] = message.content;
    if (header?.type !== 'text' || header.text !== `Background subagent ${name} ${endings[info.stopReason]}` || !Object.hasOwn(endings, info.stopReason) || header.text !== message.source.summary ||
        explanation?.type !== 'text' || explanation.text !== (output.length ? 'Its closing message:' : 'It left no closing message.')) return;
    if (body.length === output.length + 1 && 'stopReason' in message.source) {
      const text = childDiagnostic(run, parent, info.stopReason);
      if (!text) return;
      output.push({ type: 'text', text });
    }
    if (!isDeepStrictEqual(body, output)) return;
    const notice = { id: message.id, digest: digest(message) };
    const saving = kernel.serial(async () => {
      kernel.assertReadable(); kernel.assertOwnership();
      const row = lookup(kernel, parent, run.id);
      if (!row || row.notice || row.childCreatedAt !== run.created) return;
      await kernel.domain.table('workspace_children').put(run.id, { ...row, notice });
    }).catch(() => { parent.ctx.logger.warn('[dsh-bot] workspace child result could not be verified'); });
    writing.set(parent, saving);
    void saving.then(() => { if (writing.get(parent) === saving) writing.delete(parent); });
  });
  return () => { start(); end(); runs.clear(); active.delete(parent); };
}
