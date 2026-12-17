import '../../../scripts/deepening/network-guard.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Peer } from '@deepseek-ai/dsh-client-connection';
import { createUserMessage, LlmAdapter } from '@deepseek-ai/dsh-llm';

export const inject = ['loader', 'dshBots', 'dshBotGroups', 'sessionController', 'sessions', 'sessionPersistence', 'typertGateway', 'llm'];
class Fixture extends LlmAdapter {
  async listModels(provider) { return [{ provider, id: 'fixture', name: 'fixture' }]; }
  async *stream() {
    yield { type: 'block-start', index: 0, blockType: 'text' };
    yield { type: 'text-delta', index: 0, text: 'Blue notebook' };
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Blue notebook' } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  }
}
export function apply(ctx, { outputDir }) {
  return ctx.effect(() => {
    const off = ctx.llm.registerAdapter(['dp-loopback'], new Fixture());
    const stop = new AbortController();
    const save = (name, value) => writeFile(join(outputDir, name), JSON.stringify(value));
    const run = (async () => {
      assert.match(outputDir, /\/.dsh-dev\/upgrade-080-[^/]+\/profile$/);
      const stage = await readFile(join(outputDir, 'stage'), 'utf8');
      await ctx.loader.await();
      await ctx.dshBots.waitUntilReady();
      const bots = ctx.dshBots, groups = ctx.dshBotGroups;
      const peer = new Peer(ctx, { principal: { kind: 'owner' }, interactions: 'none' });
      const invoke = input => ctx.typertGateway.invoke({ namespace: 'dshBot.capabilities', method: 'request',
        args: { input }, peer, signal: stop.signal });
      const key = bot => ({ botId: bot.id, botCreatedAt: bot.createdAt });
      if (stage === 'seed') {
        for (const id of ['alpha', 'beta']) await bots.create({ id, name: id, persona: { prefix: 'Keep this role' },
          model: { provider: 'dp-loopback', model: 'fixture' } });
        const group = await groups.create({ operationId: randomUUID(), name: 'Upgrade group', mode: 'mention',
          historyConfirmed: true, members: (await bots.list()).map(key) });
        await bots.memoryFor('alpha').save({ content: 'Blue notebook', kind: 'fact', pinned: true });
        const { sessionId } = await bots.openConversation('alpha');
        const { agent } = await ctx.sessionController.resolveAgent(sessionId);
        agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Which notebook?' }] }));
        await agent.whenIdle();
        assert.ok(await ctx.sessions.flush(agent.session));
        await save('baseline.json', { sessionId, group: { groupId: group.id, groupCreatedAt: group.createdAt } });
      }
      const { sessionId, group } = JSON.parse(await readFile(join(outputDir, 'baseline.json')));
      const alpha = await bots.get('alpha');
      assert.equal((await bots.openConversation('alpha')).sessionId, sessionId);
      const reader = await ctx.sessionPersistence.open(sessionId, 'read');
      let messages;
      try {
        messages = (await reader.read()).events.filter(e => ['user/message', 'assistant/message'].includes(e.type));
      } finally { await reader.close(); }
      assert.ok(messages.some(e => e.data.message?.content?.[0]?.text === 'Blue notebook'));
      const snapshot = {
        bots: (await bots.list()).map(b => ({ ...key(b), role: b.persona.prefix })).sort((a, b) => a.botId.localeCompare(b.botId)),
        members: (await groups.view(group)).members.map(m => m.bot),
        memory: await bots.memoryFor('alpha').list(), messages,
      };
      assert.equal(snapshot.members.length, 2);
      assert.equal(snapshot.memory.length, 1);
      if (stage === 'seed') await save('before.json', snapshot);
      else assert.deepEqual(snapshot, JSON.parse(await readFile(join(outputDir, 'before.json'))));
      if (stage === 'upgrade') {
        const engines = operation => invoke({ action: 'engines', operation });
        const added = await engines({ op: 'probe', consent: true, spec: {
          name: 'Upgrade fixture', template: 'custom', path: join(outputDir, 'offline'), args: [],
        } });
        assert.ok(added.connections[0], added.problem);
        const { id, revision } = added.connections[0];
        const ready = await engines({ op: 'trial', id, revision, consent: true });
        assert.equal(ready.connections[0].state, 'ready', ready.problem);
        const dispatch = operation => invoke({ action: 'dispatch', bot: key(alpha), operation });
        const base = { engine: 'acp', sessionId, source: 'local', directory: join(outputDir, 'project'), option: ready.connections[0].option };
        const { inspection } = await dispatch({ op: 'inspectChat', ...base });
        const { chat } = await dispatch({ op: 'openChat', ...base, inspectionId: inspection.inspectionId, expectedAccount: inspection.account,
          expectedModel: inspection.model, expectedBotRevision: alpha.updatedAt, choice: { history: [], memories: [] } });
        assert.ok(chat.id);
        await dispatch({ op: 'closeChat', chatId: chat.id, sessionId });
      }
      if (stage === 'reopen') assert.equal((await invoke({ action: 'engines', operation: { op: 'list' } })).connections.length, 1);
      await save(stage + '.json', { status: 'PASS', members: snapshot.members.length, memory: snapshot.memory.length, messages: messages.length });
      console.log('B4_WEB_READY');
    })().catch(async error => {
      await save('failure.json', { stack: error.stack });
      console.error('B4_WEB_FAILED', error.message);
    });
    return async () => { stop.abort(); await run; off(); };
  }, 'Cold upgrade and complete rollback');
}
