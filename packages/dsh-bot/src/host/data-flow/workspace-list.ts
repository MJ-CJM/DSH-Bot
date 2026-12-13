import { isDeepStrictEqual } from 'node:util';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import type { SessionEvent } from '@deepseek-ai/dsh-session';
import { sameBot } from '../../shared/identity.js';
import { isDirectoryChange } from '../common/working-directory-notice.js';
import { isWorkspaceChildRequest } from '../delegate/workspace-child.js';
import { historyBinding, type HistorySubject } from '../memory/history-subject.js';
import type { MemoryKernel } from '../memory/op-log.js';
import type { DshBotRegistry } from '../registry.js';

interface Capacity { capacityOf?(agent: Agent): { running: number; limit: number } }
const scopedLists = new WeakMap<ToolDefinition, Agent>();

/** A creation receipt and the parent's visible native result must agree. Never
 * walk the global tree: its other branches and labels can contain forgotten data.
 * Replaying a past list uses only entries already visible when it was issued. */
function children(kernel: MemoryKernel, parent: HistorySubject, before = Infinity) {
  const owner = historyBinding(parent);
  if (!owner || parent.session.header.parentSession) return [];
  const calls = new Map<string, SessionEvent<'tool/call'>>();
  const verified = new Map<string, { name: string; childId: Agent['id']; created: number }>();
  const rows = [];
  for (const event of parent.session.snapshotEvents()) {
    if (event.seq >= before) break;
    if (isDirectoryChange(event.type)) {
      calls.clear(); verified.clear(); rows.length = 0;
    } else if (event.type === 'tool/call' && event.data.name === 'subagent') {
      calls.set(event.data.callId, event);
    } else if (event.type === 'subagent/catalog') {
      const data = event.data;
      if (!('name' in data) || typeof data.name !== 'string' || !data.name.trim() || /[\r\n]/u.test(data.name) ||
          data.mode !== 'continuable') continue;
      const proof = kernel.domain.table('workspace_children').get(data.childId);
      if (!proof || !sameBot(owner, proof.owner) || proof.parentId !== parent.id ||
          proof.parentCreatedAt !== parent.session.header.createdAt || proof.childCreatedAt !== data.childCreatedAt) continue;
      const call = calls.get(proof.callId);
      if (!call) continue;
      let args: unknown;
      try { args = JSON.parse(call.data.arguments); } catch { continue; }
      if (!isWorkspaceChildRequest(args) || (args.name && args.name !== data.name)) continue;
      verified.set(proof.callId, { name: data.name, childId: data.childId, created: data.childCreatedAt });
    } else if (event.type === 'tool/result') {
      const message = event.data.message, id = message.toolCallId, call = calls.get(id), row = verified.get(id);
      if (row && call && !message.isError && message.source?.kind === 'tool' && message.source.callId === id &&
          event.surfaceOp === 'append' && isDeepStrictEqual(event.sourceEventSeqs, [call.seq]) &&
          isDeepStrictEqual(message.content, [{ type: 'text', text: `started subagent ${row.name}` }])) rows.push(row);
      verified.delete(id); calls.delete(id);
    }
  }
  return rows;
}

export function canListWorkspace(kernel: MemoryKernel, agent: Agent) {
  return !!(agent.ctx.tools as { setRoot?: unknown }).setRoot &&
    typeof (agent.ctx.get('subagents') as Capacity | undefined)?.capacityOf === 'function' && children(kernel, agent).length > 0;
}

export function ownsWorkspaceList(agent: Agent, exec: { arguments?: unknown }) {
  const definition = (exec as { definition?: ToolDefinition }).definition;
  return !!definition && scopedLists.get(definition) === agent && definition === agent.ctx.tools.get('list_agents', agent) &&
    isDeepStrictEqual(exec.arguments, {});
}

/** 0.3 validates and renders this value with list_agents' native output schema.
 * A call to the original (whole-tree) definition never gets this capability. */
export function bindWorkspaceList(entry: ToolDefinition, parent: Agent, current: () => DshBotRegistry | undefined) {
  Object.defineProperty(entry, 'execute', { value: async (_: unknown, exec: Parameters<ToolDefinition['execute']>[1]) => {
    const registry = current(), kernel = registry?.memoryKernel;
    if (!registry || !kernel || !registry.memoryAdmission || exec.agent !== parent || !ownsWorkspaceList(parent, exec))
      throw new Error('Workspace list authorization expired');
    exec.signal.throwIfAborted();
    registry.memoryAdmission.assertToolAllowed(exec);
    const capacity = (parent.ctx.get('subagents') as Capacity | undefined)?.capacityOf?.(parent);
    const agents = parent.ctx.get('agents'), rows = children(kernel, parent);
    if (!capacity || !agents || !rows.length) throw new Error('Workspace list unavailable');
    return { running: capacity.running, limit: capacity.limit, agents: rows.map(({ name, childId, created }) => {
      const child = agents.get(childId);
      if (child && (child.session.header.parentSession !== parent.id || child.session.header.createdAt !== created))
        throw new Error('Workspace child identity changed');
      return { name, status: child?.status === 'running' ? 'running' : 'inactive' };
    }) };
  } });
  scopedLists.set(entry, parent);
}

/** Accept only the exact native 0.3 rendering of a scoped status snapshot.
 * Counts and activity are historical, but names must still match their receipts. */
export function workspaceListResult(kernel: MemoryKernel, parent: HistorySubject,
  call: SessionEvent<'tool/call'>, event: SessionEvent<'tool/result'>): boolean {
  const { message } = event.data;
  if (call.data.name !== 'list_agents' || message.isError || message.source?.kind !== 'tool' ||
      message.source.callId !== call.data.callId || message.toolCallId !== call.data.callId) return false;
  try { if (!isDeepStrictEqual(JSON.parse(call.data.arguments), {})) return false; } catch { return false; }
  const [block] = message.content;
  if (block?.type !== 'text' || !isDeepStrictEqual(message.content, [{ type: 'text', text: block.text }])) return false;
  const [header, ...lines] = block.text.split('\n');
  if (!header || !/^Subagent capacity: running=\d{1,9}, limit=\d{1,9}$/u.test(header)) return false;
  const rows = children(kernel, parent, call.seq);
  return rows.length > 0 && rows.length === lines.length &&
    rows.every(({ name }, i) => lines[i] === `${name} [running]` || lines[i] === `${name} [inactive]`);
}
