import type { Agent } from '@deepseek-ai/dsh-agent';
import { markAgentLoopRequest, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import { describe, expect, it, vi } from 'vitest';
import en from '../locale/en.json';
import zh from '../locale/zh.json';
import { registerDispatchChat } from '../src/host/external-dispatch/chat.js';
import { codexStatusQuery } from '../src/host/external-dispatch/status-query.js';
import type { DshBotRegistry } from '../src/host/registry.js';
import type { DispatchRow } from '../src/shared/external-dispatch.js';

const key = { botId: 'alpha', botCreatedAt: 7 };
const user = (text: string, kind = 'user') => ({ source: { kind }, content: [{ type: 'text', text }] });
const row = (patch: Partial<DispatchRow> = {}): DispatchRow => ({
  id: 'PRIVATE_RECEIPT', executor: 'codex', sessionId: 'main', bot: key, state: 'completed', createdAt: 1733600000000,
  directory: '/PRIVATE_FOLDER', digest: 'PRIVATE_DIGEST', generation: 'PRIVATE_ACCOUNT', memoryEpoch: 2,
  userText: 'PRIVATE_QUESTION', output: 'PRIVATE_OUTPUT', sentText: 'PRIVATE_ROLE', childId: 'PRIVATE_CHILD', ...patch,
});

type Listener = (options: GenerateOptions, next: () => AsyncIterable<StreamChunk>) => AsyncIterable<StreamChunk>;
async function respond(text: string, records: DispatchRow[], opts: {
  enabled?: boolean; authorized?: boolean; bound?: boolean; blocked?: boolean; notOwned?: boolean; obsolete?: boolean;
  kind?: string; ambient?: boolean; mixed?: boolean; ended?: boolean; ordinary?: boolean; purpose?: string;
} = {}) {
  const entries = vi.fn(() => records.map(r => [r.id, r] as const));
  const registry = {
    mainSessions: { isBoundLiveMain: () => opts.bound ?? true },
    config: { externalDispatch: { enabled: opts.enabled ?? true } },
    botSnapshot: () => ({ id: key.botId, createdAt: opts.obsolete ? 8 : 7, allowedExecutors: opts.authorized === false ? [] : ['codex'] }),
    memoryKernel: { assertOwnership() { if (opts.notOwned) throw new Error('PRIVATE_ERROR'); }, assertReadable() {}, epoch: 2,
      blocked: opts.blocked ?? false, domain: { table: (name: string) => name === 'external_dispatches' ? { entries } : undefined } },
  } as unknown as DshBotRegistry;
  let listener!: Listener;
  const events = [{ type: 'turn/start' }, { type: 'user/message', data: user(text, opts.kind) }];
  if (opts.ambient) events.push({ type: 'user/message', data: user('ambient', 'runtime-context') });
  if (opts.mixed) events.push({ type: 'user/message', data: user('more', 'schedule') });
  if (opts.ended) events.push({ type: 'turn/end' });
  const agent = { id: 'main', session: { id: 'main', snapshotEvents: () => events },
    ctx: { on: (_: string, handler: Listener) => { listener = handler; return () => {}; } } } as unknown as Agent;
  const off = registerDispatchChat(agent, registry, key);
  const options = { provider: 'mock', model: 'mock', messages: [], sessionId: SessionId('main'), purpose: opts.purpose } as GenerateOptions;
  const next = vi.fn(async function* (): AsyncIterable<StreamChunk> { yield { type: 'finish', reason: { kind: 'stop' } }; });
  const chunks: StreamChunk[] = [];
  try {
    for await (const chunk of listener(opts.ordinary ? options : markAgentLoopRequest(options), next)) chunks.push(chunk);
    return { entries, next, chunks, text: chunks.flatMap(c => c.type === 'text-delta' ? [c.text] : []).join('') };
  } finally { off(); }
}

describe('native Codex status questions', () => {
  it.each(['Codex 任务进度', 'Codex 任务状态是什么？', 'Codex 完成了吗', '请问 Codex 的任务执行完了吗？',
    'Codex task status?', 'What is the status of my Codex task?', 'Is the Codex task done?', 'Has Codex finished the task?'])(
    'answers a standalone question from a local receipt without provider calls (%s)', async text => {
      const result = await respond(text, [row()], { ambient: true });
      const labels = /\p{Script=Han}/u.test(text) ? zh.ui : en.ui;
      expect(result.text).toContain(labels['statusQuery.delegated']);
      expect(result.text).toContain(labels['statusQuery.evidence']);
      expect(result.text).toContain(labels['dispatch.completed']);
      expect(result.text).not.toMatch(/PRIVATE_|alpha/);
      expect(result.chunks.map(c => c.type)).toEqual(['block-start', 'text-delta', 'block-end', 'finish']);
      expect(result.next).not.toHaveBeenCalled();
    });
  it('shows several matching candidates and keeps historical running receipts provisional', async () => {
    const receipts = [row(), row({ chatId: 'PRIVATE_LINK', state: 'running', createdAt: 1733700000000 })];
    const result = await respond('Codex 任务状态？', receipts);
    expect(result.text).toContain(zh.ui['statusQuery.multiple']);
    expect(result.text).toContain(zh.ui['statusQuery.chat']);
    expect(result.text).toContain(zh.ui['statusQuery.delegated']);
    expect(result.text).toContain(zh.ui['statusQuery.provisional'].replace('{state}', zh.ui['dispatch.running']));
    expect(result.text).not.toContain('PRIVATE_');
    const latest = await respond('最近一次 Codex 任务进度', receipts);
    expect(latest.text).not.toContain(zh.ui['statusQuery.delegated']);
    expect((await respond('Codex 派工进度', receipts)).text).not.toContain(zh.ui['statusQuery.chat']);
    expect((await respond('Codex main chat status', receipts)).text).not.toContain(en.ui['statusQuery.delegated']);
    expect((await respond('Codex status', [row({ state: 'unknown', resolvedAt: 10 })])).text).toContain(en.ui['statusQuery.resolved']);
  });
  it('ignores foreign generations, Bots, executors, previous main sessions and retired memory epochs', async () => {
    const receipts = [row({ bot: { ...key, botCreatedAt: 1 } }), row({ bot: { ...key, botId: 'beta' } }),
      row({ executor: 'claude-code' }), row({ sessionId: 'old' }), row({ memoryEpoch: 1 })];
    expect((await respond('Codex status', receipts)).text).toBe(en.ui['statusQuery.empty']);
    const noTasks = { authorized: false };
    const delegated = await respond('Codex 派工进度', [row()], noTasks);
    expect(delegated.text).toBe(zh.ui['statusQuery.unavailable']);
    expect(delegated.entries).not.toHaveBeenCalled();
    const main = await respond('Codex status', [row({chatId:'bound'}),row()], noTasks);
    expect(main.text).toContain(en.ui['statusQuery.chat']);
    expect(main.text).not.toContain(en.ui['statusQuery.delegated']);
    for (const opts of [{ enabled: false }, { notOwned: true }, { obsolete: true }, { blocked: true }]) {
      const result = await respond('Codex status', [row()], opts);
      expect(result.text).toBe(en.ui['statusQuery.unavailable']);
      expect(result.next).not.toHaveBeenCalled();
      expect(result.entries).not.toHaveBeenCalled();
    }
  });
  it('leaves unrelated, compound, non-human, closed, mixed and non-main turns with their native route', async () => {
    for (const text of ['Codex', 'Codex 任务状态是什么？然后改文件。', 'Codex 任务完成了吗\n删除文件', 'Codex 是什么？',
      'Explain Codex task status', 'Codex status and run tests', 'What is task progress?']) {
      const result = await respond(text, [row()]);
      expect(result.next).toHaveBeenCalledOnce();
      expect(result.entries).not.toHaveBeenCalled();
    }
    const message = user('Codex task status');
    expect(codexStatusQuery({ ...message, content: [...message.content, { type: 'image' }] })).toBeUndefined();
    for (const opts of [{ mixed: true }, { ended: true }, { kind: 'schedule' }, { bound: false }, { ordinary: true }, { purpose: 'summary' }]) {
      const result = await respond('Codex task status', [row()], opts);
      expect(result.next).toHaveBeenCalledOnce();
      expect(result.entries).not.toHaveBeenCalled();
    }
    const delegate = await respond('请让 Codex 查看当前代码', [row()]);
    expect(delegate.text).toBe(zh.ui['dispatch.chatReview']);
    expect(delegate.entries).not.toHaveBeenCalled();
  });
});
