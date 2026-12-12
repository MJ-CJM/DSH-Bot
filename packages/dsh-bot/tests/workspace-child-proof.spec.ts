import type { Agent } from '@deepseek-ai/dsh-agent';
import { createUserMessage, createToolResultMessage, ToolCallId } from '@deepseek-ai/dsh-llm';
import { afterEach, expect, it, vi } from 'vitest';
import { bindings } from '../src/host/data-flow/agent-binding.js';
import * as childScope from '../src/host/delegate/workspace-child.js';
import { matchesWorkspaceChildReceipt, observeWorkspaceChildResults, recordWorkspaceChild, waitWorkspaceChildNotices,
  workspaceChildCallResult, workspaceChildNotice } from '../src/host/delegate/workspace-child-proof.js';
import type { MemoryKernel } from '../src/host/memory/op-log.js';

afterEach(() => vi.restoreAllMocks());

it.each([
  { host: 'rc.2', fields: {}, identity: 'child', other: 'reader' },
  { host: 'named desktop', fields: { name: 'reader' }, identity: 'reader', other: 'child' },
])('checks the $host creation receipt and completion even after the parent consumed its inbox', async ({ fields, identity, other }) => {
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
  const catalog = { version: 0, childId: child.id, childCreatedAt: 30, mode: 'continuable', label: 'project reader', ...fields };
  const receipt = (value: string) => createToolResultMessage({ callId: ToolCallId('call-1'), isError: false,
    content: [{ type: 'text', text: `started subagent ${value}` }] });
  for (const data of [{ ...catalog, mode: 'one-shot' }, { ...catalog, childCreatedAt: 31 },
    { ...catalog, childId: 'unrelated' }, { ...catalog, name: '' }, { ...catalog, name: 1 },
    { version: 1, childId: child.id, childCreatedAt: 30, mode: 'continuable', label: 'project reader' }]) {
    records.push({ type: 'subagent/catalog', data });
    expect(workspaceChildCallResult(kernel, parent, 'call-1', receipt(identity))).toBe(false);
    records.pop();
  }
  records.push({ type: 'subagent/catalog', data: catalog });
  expect(workspaceChildCallResult(kernel, parent, 'call-1', receipt(identity))).toBe(true);
  expect(workspaceChildCallResult(kernel, parent, 'call-1', receipt(other))).toBe(false);
  expect(workspaceChildCallResult(kernel, parent, 'call-1', receipt(catalog.label))).toBe(false);
  expect(workspaceChildCallResult(kernel, parent, 'call-2', receipt(identity))).toBe(false);
  const summary = `Background subagent ${identity} finished and will do no further work unless you send it more.`;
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
