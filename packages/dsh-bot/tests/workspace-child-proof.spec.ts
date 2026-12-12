import type { Agent } from '@deepseek-ai/dsh-agent';
import { createUserMessage, createToolResultMessage, ToolCallId } from '@deepseek-ai/dsh-llm';
import { afterEach, expect, it, vi } from 'vitest';
import { bindings } from '../src/host/data-flow/agent-binding.js';
import * as childScope from '../src/host/delegate/workspace-child.js';
import { matchesWorkspaceChildReceipt, observeWorkspaceChildResults, recordWorkspaceChild, waitWorkspaceChildNotices,
  workspaceChildCallResult, workspaceChildNotice } from '../src/host/delegate/workspace-child-proof.js';
import type { MemoryKernel } from '../src/host/memory/op-log.js';

afterEach(() => vi.restoreAllMocks());

it('checks the native completion after the first notice has already woken the parent and left its inbox', async () => {
  const owner = { botId: 'alpha', botCreatedAt: 1 };
  const hooks = new Map<string, (info: unknown) => void>();
  const records: unknown[] = [];
  const table = new Map();
  const kernel = { domain: { table: () => ({ get: table.get.bind(table), put: table.set.bind(table) }) },
    assertReadable() {}, assertOwnership() {}, serial: (work: () => Promise<void>) => Promise.resolve().then(work) } as unknown as MemoryKernel;
  const child = { id: 'child', session: { header: { createdAt: 30, parentSession: 'root' } } } as unknown as Agent;
  const parent = { id: 'root', inbox: { nextStep: [], nextTurn: [] }, ctx: {
    on(name: string, fn: (info: unknown) => void) { hooks.set(name, fn); return () => hooks.delete(name); },
    get: () => new Map([[child.id, child]]) }, session: { seq: 0, header: { createdAt: 12 }, snapshotEvents: () => records } } as unknown as Agent;
  bindings.set(parent, owner);
  const lease = { agent: child, parent, owner, callId: 'call-1', root: '/project' };
  vi.spyOn(childScope, 'workspaceChildOf').mockReturnValue(lease);
  expect(matchesWorkspaceChildReceipt(kernel, lease)).toBe(false);
  await recordWorkspaceChild(kernel, child, lease);
  expect(matchesWorkspaceChildReceipt(kernel, lease)).toBe(true);
  expect(matchesWorkspaceChildReceipt(kernel, { ...lease, callId: 'another-launch' })).toBe(false);
  const newChild = { id: child.id, session: { header: { ...child.session.header, createdAt: 31 } } } as Agent;
  expect(matchesWorkspaceChildReceipt(kernel, { ...lease, agent: newChild })).toBe(false);
  const off = observeWorkspaceChildResults(parent, kernel);
  const info = { local: true, provider: 'spawn', runId: 'r1', parentSessionId: parent.id, id: child.id };
  hooks.get('subagent/start')?.(info);
  records.push({ type: 'subagent/catalog', data: { childId: child.id, childCreatedAt: 30, mode: 'continuable', name: 'reader' } });
  const receipt = createToolResultMessage({ callId: ToolCallId('call-1'), isError: false, content: [{ type: 'text', text: 'started subagent reader' }] });
  expect(workspaceChildCallResult(kernel, parent, 'call-1', receipt)).toBe(true);
  expect(workspaceChildCallResult(kernel, parent, 'call-2', receipt)).toBe(false);
  const summary = 'Background subagent reader finished and will do no further work unless you send it more.';
  const output = [{ type: 'text' as const, text: 'from the file' }];
  const notice = createUserMessage({ source: { kind: 'subagent-settled', senderSessionId: child.id, form: 'notice', summary },
    content: [{ type: 'text', text: summary }, { type: 'text', text: 'Its closing message:' }, ...output] });
  records.push({ type: 'agent/inbox/spliced', data: { inserted: [notice] } }, { type: 'agent/inbox/spliced', data: { inserted: [] } });
  const pending = waitWorkspaceChildNotices(kernel, parent);
  expect(workspaceChildNotice(kernel, parent, notice)).toBe(false);
  hooks.get('subagent/end')?.({ ...info, runId: 'unrelated', stopReason: 'completed', lastAssistantMessage: output });
  expect(workspaceChildNotice(kernel, parent, notice)).toBe(false);
  hooks.get('subagent/end')?.({ ...info, stopReason: 'completed', lastAssistantMessage: output });
  await pending;
  expect(workspaceChildNotice(kernel, parent, structuredClone(notice))).toBe(true);
  expect(workspaceChildNotice(kernel, parent, { ...notice, content: [{ type: 'text', text: 'unrelated' }] })).toBe(false);
  bindings.set(parent, { ...owner, botCreatedAt: 2 });
  expect(matchesWorkspaceChildReceipt(kernel, lease)).toBe(false);
  expect(workspaceChildNotice(kernel, parent, notice)).toBe(false);
  off();
});
