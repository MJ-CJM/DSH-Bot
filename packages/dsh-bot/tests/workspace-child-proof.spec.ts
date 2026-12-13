import type { Agent } from '@deepseek-ai/dsh-agent';
import { createUserMessage, createToolResultMessage, ToolCallId } from '@deepseek-ai/dsh-llm';
import { afterEach, expect, it, vi } from 'vitest';
import { bindings } from '../src/host/data-flow/agent-binding.js';
import * as childScope from '../src/host/delegate/workspace-child.js';
import { matchesWorkspaceChildReceipt, observeWorkspaceChildResults, recordWorkspaceChild, waitWorkspaceChildNotices,
  workspaceChildCallResult, workspaceChildNotice } from '../src/host/delegate/workspace-child-proof.js';
import type { MemoryKernel } from '../src/host/memory/op-log.js';

afterEach(() => vi.restoreAllMocks());

async function fixture() {
  const owner = { botId: 'alpha', botCreatedAt: 1 };
  const hooks = new Map<string, (info: unknown) => void>();
  const records: unknown[] = [];
  const table = new Map();
  const kernel = { domain: { table: () => ({ get: table.get.bind(table), put: table.set.bind(table) }) },
    assertReadable() {}, assertOwnership() {}, serial: (work: () => Promise<void>) => Promise.resolve().then(work) } as unknown as MemoryKernel;
  const events: unknown[] = [];
  const child = { id: 'child', session: { id: 'child', header: { createdAt: 30, parentSession: 'root' },
    get seq() { return events.length; }, snapshotEvents: (from: number) => events.slice(from) } } as unknown as Agent;
  const parent = { id: 'root', inbox: { nextStep: [], nextTurn: [] }, ctx: {
    on(name: string, fn: (info: unknown) => void) { hooks.set(name, fn); return () => hooks.delete(name); },
    get: () => new Map([[child.id, child]]) }, session: { seq: 0, header: { createdAt: 12 }, snapshotEvents: () => records } } as unknown as Agent;
  bindings.set(parent, owner);
  const lease = { agent: child, parent, owner, callId: 'call-1', root: '/project' };
  vi.spyOn(childScope, 'workspaceChildOf').mockReturnValue(lease);
  expect(matchesWorkspaceChildReceipt(kernel, lease)).toBe(false);
  await recordWorkspaceChild(kernel, child, lease);
  const off = observeWorkspaceChildResults(parent, kernel);
  const info = { local: true, provider: 'spawn', runId: 'r1', parentSessionId: parent.id, id: child.id };
  return { hooks, parent, child, kernel, info, records, owner, lease, off, events };
}

it.each([
  { host: 'rc.2', fields: {}, identity: 'child', other: 'reader' },
  { host: 'named desktop', fields: { name: 'reader' }, identity: 'reader', other: 'child' },
])('checks the $host creation receipt and completion even after the parent consumed its inbox', async ({ fields, identity, other }) => {
  const { hooks, parent, child, kernel, info, records, owner, lease, off } = await fixture();
  expect(matchesWorkspaceChildReceipt(kernel, lease)).toBe(true);
  expect(matchesWorkspaceChildReceipt(kernel, { ...lease, callId: 'another-launch' })).toBe(false);
  const newChild = { id: child.id, session: { header: { ...child.session.header, createdAt: 31 } } } as Agent;
  expect(matchesWorkspaceChildReceipt(kernel, { ...lease, agent: newChild })).toBe(false);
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

const failed = { kind: 'error', error: { code: 'UNKNOWN', status: 429, message: 'provider details stay private' } };
const diagnostic = 'Subagent failure (code: UNKNOWN; HTTP status: 429)';
const stopped = { kind: 'aborted', reason: { kind: 'user' } };
const userStop = 'The user stopped this subagent.';
it.each([
  { title: '0.2 failure without a diagnostic', reason: failed, tail: [], legacy: true, valid: true },
  { title: 'provider error', reason: failed, tail: [diagnostic], valid: true },
  { title: 'provider error without status', reason: { kind: 'error', error: { code: 'IO' } }, tail: ['Subagent failure (code: IO)'], valid: true },
  { title: 'user cancellation before the first step', reason: stopped, tail: [userStop], claimed: true, valid: true },
  { title: 'parent cancellation', reason: { kind: 'aborted', reason: { kind: 'parent' } }, tail: [userStop], valid: false },
  { title: 'unverified HTTP status', reason: failed, tail: ['Subagent failure (code: UNKNOWN; HTTP status: 403)'], valid: false },
  { title: 'extra trailing content', reason: failed, tail: [diagnostic, 'unrelated'], valid: false },
  { title: 'legacy notice with a suffix', reason: failed, tail: [diagnostic], legacy: true, valid: false },
  { title: 'mismatched child identity', reason: failed, tail: [diagnostic], changed: true, valid: false },
  { title: 'turn before the activation', reason: failed, tail: [diagnostic], stale: true, valid: false },
  { title: 'mismatched end turn', reason: failed, tail: [diagnostic], mismatch: true, valid: false },
  { title: 'multiple turns in one activation', reason: failed, tail: [diagnostic], multiple: true, valid: false },
  { title: 'no actual work', reason: failed, tail: [diagnostic], empty: true, valid: false },
])('verifies the child settlement for $title', async test => {
  const { hooks, parent, child, kernel, info, records, events, off } = await fixture();
  const turn = [
    { type: 'turn/start', seq: 0, data: { turn: 1 } },
    ...(test.empty ? [] : [test.claimed ? { type: 'agent/inbox/spliced', seq: 1, data: { removedCount: 1 } }
      : { type: 'step/start', seq: 1, data: { turn: 1 } }]),
    { type: 'turn/end', seq: 2, data: { turn: test.mismatch ? 2 : 1, reason: test.reason } },
  ];
  if (test.stale) events.push(...turn);
  hooks.get('subagent/start')?.(info);
  if (!test.stale) events.push(...turn);
  if (test.multiple) events.push(...turn);
  if (test.changed) Object.assign(child.session.header, { createdAt: 31 });
  const stopReason = test.reason.kind;
  const summary = `Background subagent reader ${stopReason === 'error' ? 'failed before it finished.' : 'was stopped before it finished.'}`;
  const output = test.claimed ? [] : [{ type: 'text' as const, text: 'partial response' }];
  const notice = createUserMessage({ source: { kind: 'subagent-settled', senderSessionId: child.id, form: 'notice', summary,
    ...test.legacy ? {} : { stopReason } }, content: [{ type: 'text', text: summary },
    { type: 'text', text: output.length ? 'Its closing message:' : 'It left no closing message.' },
    ...output, ...test.tail.map(text => ({ type: 'text' as const, text }))] });
  records.push({ type: 'subagent/catalog', data: { name: 'reader', mode: 'continuable', childId: child.id, childCreatedAt: 30 } },
    { type: 'agent/inbox/spliced', data: { inserted: [notice] } });
  hooks.get('subagent/end')?.({ ...info, stopReason, lastAssistantMessage: output });
  await waitWorkspaceChildNotices(kernel, parent);
  expect(workspaceChildNotice(kernel, parent, notice)).toBe(test.valid);
  off();
});
