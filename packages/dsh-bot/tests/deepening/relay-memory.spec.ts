import { expect, it } from 'vitest';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { ToolCallId } from '@deepseek-ai/dsh-llm';
import { createScope } from '@deepseek-ai/dsh-scope';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';
import Tools from '@deepseek-ai/dsh-tools';
import { asksAboutOwnWork } from '../../src/host/groups/guest-question.js';
import { createMemoryTools } from '../../src/host/memory/tools.js';
import { v2Fixture } from './v2-fixtures.js';
import { shared } from './shared-fixtures.js';

it.each(['shared-first', 'own-work'] as const)('records only actual reads under the %s relay policy', async policy => {
  const f = await v2Fixture();
  try {
    const { id: own } = await f.alpha.save({ content: 'PRIVATE fixture Alpha' });
    await f.beta.save({ content: 'PRIVATE fixture Beta' });
    const published = await shared(f, 'Published fixture topic');
    await f.ctx.plugin(SystemPrompt, {}).await();
    await f.ctx.plugin(Tools, { mode: 'native' }).await();
    let injected = f.ctx;
    await f.ctx.plugin({ inject: ['tools', 'systemPrompt'], apply(ctx) { injected = ctx; } }).await();
    const payload = { ctx: injected, session: { id: 'relay-memory-fixture' } };
    const agent = payload as Agent;
    const scope = createScope(injected, agent);
    payload.ctx = scope.ctx;
    const observed: string[][] = [];
    try {
      for (const tool of createMemoryTools(f.alpha, agent, async rows => { observed.push(rows.map(row => row.id)); }, policy))
        agent.ctx.effect(() => agent.ctx.tools.register(tool));
      const execute = (name: string, args: unknown) => agent.ctx.tools.execute({ name, arguments: args, agent,
        callId: ToolCallId(crypto.randomUUID()), signal: new AbortController().signal });
      expect(await execute('bot_memory_list', { limit: 1 })).toMatchObject({ isError: false, value: [{ id: published }] });
      const expected = policy === 'own-work' ? [own] : [];
      expect(await execute('bot_memory_search', { query: 'PRIVATE' })).toMatchObject({ isError: false, value: expected.map(id => ({ id })) });
      expect(await execute('bot_memory_list', { includePrivate: false })).toMatchObject({ isError: false, value: [{ id: published }] });
      expect(await execute('bot_memory_search', { query: 'PRIVATE', includePrivate: false })).toMatchObject({ isError: false, value: [] });
      expect(await execute('bot_memory_search', { query: 'PRIVATE', includePrivate: true })).toMatchObject({
        isError: false, value: [{ id: own }],
      });
      expect(observed).toEqual([[published], expected, [published], [], [own]]);
      const result = await execute('bot_memory_list', {});
      expect(result).toMatchObject({ isError: false, value: [published, ...expected].map(id => ({ id })) });
      expect(await f.alpha.list()).toContainEqual(expect.objectContaining({ id: own }));
    } finally { await scope.dispose(); }
  } finally { await f.close(); }
});

it('selects personal work only for the addressed Bot and a whole, direct question', () => {
  for (const text of ['最近有在做什么吗？', '你之前做了什么？', '前面做了哪些任务', '最近都在忙什么', 'What have you been working on lately?'])
    expect(asksAboutOwnWork(text), text).toBe(true);
  for (const text of ['他最近做了什么？', '其他人最近在做什么', '只查共享记忆，最近做了什么', '最近做了什么？不要查私有记忆',
    '请转发“你之前做了什么？”', 'What did he do?', 'What did you do? shared only', '问一下现在天气'])
    expect(asksAboutOwnWork(text), text).toBe(false);
});
