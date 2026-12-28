// Isolated Web Host only. Use the real dispatch service and CLI JSON-RPC transport,
// replacing only the two downstream providers. No daily profile or model credentials.
import '../../../scripts/deepening/network-guard.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { access, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Peer } from '@deepseek-ai/dsh-client-connection';
import { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm';
import { DispatchProviders } from '../lib/host/external-dispatch/providers.js';
import { LoopbackAdapter } from './deepening/loopback-adapter.mjs';

export const name = 'bot-work-review-profile';
export const inject = ['loader', 'subagents', 'sessions', 'typertGateway', 'llm', 'dshBots', 'sessionController'];

// Both group members access their own private notes. Their final replies must
// stay in the existing approval queue until an owner acts there.
class PrivateReview extends LoopbackAdapter {
  seen = new Set();
  async *stream({ sessionId }) {
    this.count++;
    if (!this.seen.has(sessionId)) {
      this.seen.add(sessionId);
      const id = ToolCallId('private-lookup'), name = 'bot_memory_list';
      yield { type: 'block-start', index: 0, blockType: 'tool-call' };
      yield { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: '{}' };
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name, arguments: '{}' } };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
      return;
    }
    const text = 'PRIVATE_REVIEW_REPLY';
    yield { type: 'block-start', index: 0, blockType: 'text' };
    yield { type: 'text-delta', index: 0, text };
    yield { type: 'block-end', index: 0, block: { type: 'text', text } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  }
}

async function heldGroup(ctx, peer, signal) {
  for (let i = 0; i < 200 && !ctx.get('dshBotGroups'); i++) await delay(50, undefined, { signal });
  const groups = ctx.get('dshBotGroups');
  assert.ok(groups, 'Missing group service');
  const members = [];
  for (const id of ['team-a', 'team-b']) {
    const bot = await ctx.dshBots.create({ id, name: id, template: 'minimal', model: { provider: 'dp-group', model: 'fixture' } });
    members.push({ botId: id, botCreatedAt: bot.createdAt });
    await ctx.dshBots.memoryFor(id).save({ content: `PRIVATE_NOTE_${id}` });
  }
  const group = await groups.create({ operationId: randomUUID(), name: 'Reviewers', mode: 'natural',
    onDemand: false, members, historyConfirmed: true });
  const key = { groupId: group.id, groupCreatedAt: group.createdAt };
  const workers = new Set();
  const turn = await ctx.typertGateway.invoke({ namespace: 'dshBot.groups', method: 'send', peer, signal,
    args: { group: key, input: { operationId: randomUUID(), expectedMembershipRevision: group.membershipRevision,
      text: 'Review the notes' } } });
  async function check() {
    const view = await groups.view(key);
    if (!view.turns.some(item => item.id === turn.id && !['accepted', 'running'].includes(item.state))) return false;
    const held = view.deliveries.filter(row => row.turnId === turn.id && row.reasonCode === 'export-approval-required' && row.exportFlowId);
    assert.equal(held.length, 2);
    for (const row of held) workers.add(row.childSessionId);
    assert.equal(workers.size, 2);
    assert.ok(!view.messages.some(item => item.text.includes('PRIVATE_REVIEW_REPLY')));
    return true;
  }
  for (let i = 0; i < 300; i++) {
    if (await check()) return { groupId: group.id, check, workers };
    await delay(60, undefined, { signal });
  }
  assert.fail('Group did not finish within the deadline');
}

export function apply(ctx, { outputDir, endpoint, suite }) {
  assert.ok(['bot-work-review', 'bot-work-forget', 'bot-work-private'].includes(suite));
  assert.equal(process.env.DSH_HOME, join(outputDir, 'home'));
  assert.ok(outputDir.includes('/.dsh-dev/work-review-'));
  const path = file => join(outputDir, file);
  const save = (file, data) => writeFile(path(file), JSON.stringify(data));
  ctx.effect(() => {
    const stop = new AbortController();
    const peer = new Peer(ctx, { principal: { kind: 'owner' }, interactions: 'none' });
    const adapter = new LoopbackAdapter(endpoint);
    const remove = ctx.llm.registerAdapter(['dp-loopback'], adapter);
    const groupAdapter = new PrivateReview(endpoint);
    const removeGroup = ctx.llm.registerAdapter(['dp-group'], groupAdapter);
    const calls = [];
    const provider = {
      name: 'codex', inheritsParentContext: false,
      capabilities: { agentOptions: false, agentPreset: false, depthLimit: false, outputSchema: false },
      async start({ prompt }) {
        calls.push(prompt[0].text);
        return { id: randomUUID(), async dispose() {},
          result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'DISPATCH_RECEIPT' }] }) };
      },
    };
    const original = DispatchProviders.prototype.lookup;
    const originalChat = DispatchProviders.prototype.codexChat;
    const fixture = { entry: path('fixture.cjs'), generation: randomUUID(), provider,
      source: 'bundled', version: '0.153.4', location: path('node_modules/@openai/codex') };
    DispatchProviders.prototype.lookup = function (id) {
      return id === 'codex' ? { status: 'verified', ...fixture } : original.call(this, id);
    };
    DispatchProviders.prototype.codexChat = source => source === 'local' ? undefined : fixture;
    const wait = async file => {
      while (!await access(path(file)).then(() => true, () => false)) await delay(80, undefined, { signal: stop.signal });
    };
    async function run() {
      await ctx.loader.await();
      const registry = ctx.dshBots;
      await registry.waitUntilReady();
      const team = suite === 'bot-work-private' ? undefined : await heldGroup(ctx, peer, stop.signal);
      const initialGroupCalls = groupAdapter.count;
      const bot = await ctx.typertGateway.invoke({ namespace: 'dshBot', method: 'create', peer, signal: stop.signal,
        args: { input: { id: 'work-review', name: 'Researcher', template: 'minimal',
          allowedExecutors: ['codex'], model: { provider: 'dp-loopback', model: 'fixture' } } } });
      const { sessionId } = await registry.openConversation(bot.id);
      const { agent } = await ctx.sessionController.resolveAgent(sessionId);
      const memory = await registry.memoryFor(bot.id).save({ content: 'Scoped review memory' });
      async function clean() {
        const kernel = registry.memoryKernel;
        const unchanged = () => JSON.stringify([kernel.epoch, kernel.snapshot.seq, kernel.snapshot.versions.get(memory.id),
          ...['ops', 'forget_jobs', 'barriers', 'external_dispatches', 'flows'].map(table => [...kernel.domain.table(table).entries()])]);
        const before = unchanged();
        const next = await registry.memoryForget.preview(bot.id, { memoryId: memory.id, mode: 'version' });
        try {
          const result = await registry.memoryForget.choose({ previewRevision: next.previewRevision, choice: 'clean' });
          assert.ok(result.stopped, 'Expected a committed revocation');
          return { committed: true, strong: result.strong, phase: result.phase, reasons: result.reasons };
        } catch (error) {
          if (!team) throw error;
          assert.equal(unchanged(), before, 'Blocked forget changed stored memory, rights, or receipts');
          const info = [];
          for (const id of next.sessionIds) {
            const result = await ctx.sessionController.resolveAgent(id);
            info.push({ id, status: 'agent' in result ? 'ready' : 'unavailable',
              ...('error' in result ? { code: result.error?.code, message: String(result.error) } : {}) });
          }
          await save('sessions-check.json', info);
          assert.match(String(error), /History unavailable/);
          assert.ok(!info.some(row => row.id.startsWith('group-context-')));
          const busy = info.filter(row => row.status === 'unavailable');
          assert.deepEqual(new Set(busy.map(row => row.id)), team.workers);
          assert.ok(busy.every(row => row.code === 'session/agent-busy'));
          assert.ok(await team.check());
          return { committed: false, reason: 'session/agent-busy', ownedWorkers: busy.length, untouched: true };
        }
      }
      if (suite === 'bot-work-forget') {
        await save('clean.json', await clean());
        console.log('B4_WEB_READY');
        return;
      }
      const key = { botId: bot.id, botCreatedAt: bot.createdAt };
      const invoke = operation => ctx.typertGateway.invoke({ namespace: 'dshBot.capabilities', method: 'request',
        args: { input: { action: 'dispatch', bot: key, operation } }, peer, signal: stop.signal });
      const user = async text => {
        agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }));
        await agent.whenIdle();
        await ctx.sessions.flush(agent.session);
      };
      await user('Ask Codex to inspect pagination');
      const messageId = agent.session.snapshotEvents().filter(event => event.type === 'user/message' && JSON.stringify(event.data.content).includes('inspect pagination')).at(-1).data.id;
      assert.ok(messageId);
      const initialCalls = adapter.count;
      const domain = registry.memoryKernel.domain.table('external_dispatches');
      const unknown = { bot: key, sessionId, id: randomUUID(), chatId: randomUUID(), executor: 'codex',
        memoryEpoch: registry.memoryKernel.epoch, digest: '0'.repeat(64), generation: randomUUID(), createdAt: Date.now(),
        directory: path('unreachable-project'), state: 'unknown' };
      const failed = { ...unknown, id: randomUUID(), chatId: undefined, state: 'failed', directory: path('failed-project') };
      await domain.put(unknown.id, unknown);
      await domain.put(failed.id, failed);
      const { preview } = await invoke({ op: 'prepare', sessionId, messageId, executor: 'codex', directory: outputDir,
        text: 'inspect pagination', includeInstructions: false });
      const beforeReview = JSON.stringify(domain.get(preview.id));
      await save('ready.json', { sessionId, messageId, id: preview.id, groupId: team?.groupId, unknown: unknown.id, failed: failed.id });
      console.log('B4_WEB_READY');
      await wait('confirm');
      assert.equal(adapter.count, initialCalls);
      assert.equal(calls.length, 0);
      if (team) assert.ok(await team.check());
      assert.equal(JSON.stringify(domain.get(preview.id)), beforeReview);
      await invoke({ op: 'resolveUnknown', id: unknown.id });
      assert.equal(domain.get(unknown.id).state, 'unknown');
      assert.ok(domain.get(unknown.id).resolvedAt);
      const confirm = { op: 'confirm', id: preview.id, digest: preview.digest };
      await invoke(confirm);
      await assert.rejects(() => invoke(confirm));
      const getRows = async () => (await invoke({ op: 'list' })).rows;
      const waitDone = async id => {
        for (let i = 0; i < 120; i++) {
          const row = (await getRows()).find(item => item.id === id);
          if (row?.state === 'completed') return row;
          await delay(50);
        }
        assert.fail(JSON.stringify(await getRows()));
      };
      const completed = await waitDone(preview.id);
      assert.equal(completed.output, 'DISPATCH_RECEIPT');
      const { preview: manual } = await invoke({ op: 'prepare', sessionId, executor: 'codex', directory: outputDir,
        text: 'manual check', includeInstructions: false });
      await invoke({ op: 'confirm', id: manual.id, digest: manual.digest });
      assert.equal((await waitDone(manual.id)).messageId, undefined);
      const { chat } = await invoke({ op: 'openChat', sessionId, directory: outputDir });
      await save('opened.json', { chatId: chat.id, manualId: manual.id });
      await wait('back');
      const rows = (await getRows()).filter(row => row.chatId === chat.id);
      assert.deepEqual(rows.map(row => row.state), ['stopped', 'completed', 'completed']);
      assert.equal(new Set(rows.map(row => row.timelineCommandId).filter(Boolean)).size, 3);
      assert.equal(new Set(rows.map(row => row.operationId).filter(Boolean)).size, 3);
      await invoke({ op: 'closeChat', sessionId, chatId: chat.id });
      await user('Codex 任务完成了吗？');
      const reply = JSON.stringify(agent.session.snapshotEvents().filter(event => event.type === 'assistant/message').at(-1));
      assert.ok(reply.includes('以上仅依据本地回执') && !reply.includes('TURN_RECEIPT'), reply.slice(0, 350));
      assert.equal(adapter.count, initialCalls);
      await save('status.json', { stopped: rows[0].id, completed: rows[1].id });
      await wait('verify');
      const starts = (await readFile(path('turns.txt'), 'utf8')).trim().split('\n');
      assert.deepEqual(starts, ['remember TULIP', 'repeat', 'HOLD', 'interrupt']);
      assert.deepEqual(calls, ['inspect pagination', 'manual check']);
      assert.equal(adapter.count, initialCalls);
      assert.equal((await getRows()).length, 7);
      if (team) assert.ok(await team.check());
      assert.equal(groupAdapter.count, initialGroupCalls);
      await save('verified.json', { messageId, dispatched: calls.length, turns: rows.length,
        interrupts: 1, duplicateStarts: 0, extraModelCalls: adapter.count - initialCalls, localStatusOnly: true, repliesStillHeld: team ? 2 : 0 });
      // Exercise the production summary's 30-row cursor and the 5/6/7 fold
      // boundary with synthetic historical receipts, never by replaying a task.
      const history = [];
      for (const total of [6, 7, 32]) {
        await wait(`add-${total}`);
        while (history.length + 5 < total) {
          const row = { ...failed, id: randomUUID(), createdAt: failed.createdAt - 60000 - history.length };
          await domain.put(row.id, row);
          history.push(row.id);
        }
        await save(`history-${total}.json`, { last: history.at(-1) });
      }
      const unchanged = () => JSON.stringify(['external_dispatches', 'flows'].map(table =>
        [...registry.memoryKernel.domain.table(table).entries()]));
      const beforeRead = unchanged();
      await wait('revoke');
      assert.equal(unchanged(), beforeRead, 'Filtering or loading history mutated a receipt or grant');
      const permissions = async allowedExecutors => {
        const current = await registry.get(bot.id);
        return ctx.typertGateway.invoke({ namespace: 'dshBot', method: 'update', peer, signal: stop.signal,
          args: { id: bot.id, patch: { expectedCreatedAt: bot.createdAt, expectedUpdatedAt: current.updatedAt, allowedExecutors } } });
      };
      const draft = async text => (await invoke({ op: 'prepare', sessionId, executor: 'codex', directory: outputDir,
        text, includeInstructions: false })).preview;
      const reject = request => assert.rejects(() => invoke({ op: 'confirm', id: request.id, digest: request.digest }));
      const expired = await draft('Expired');
      await domain.put(expired.id, { ...domain.get(expired.id), createdAt: Date.now() - registry.config.memoryGrantTtlMs - 1 });
      await reject(expired);
      const replaced = await draft('Replaced');
      fixture.provider = { ...provider };
      try { await reject(replaced); } finally { fixture.provider = provider; }
      const revoked = await draft('Revoked');
      await permissions([]);
      await reject(revoked);
      assert.equal(calls.length, 2);
      assert.equal(domain.get(preview.id).output, 'DISPATCH_RECEIPT');
      await save('revoked.json', { expired: true, replaced: true, revoked: true });
      await wait('restore');
      await permissions(['codex']);
      await reject(revoked);
      await save('restored.json', { restored: true });
      await wait('forget');
      const forget = await clean();
      if (forget.committed) {
        assert.ok(registry.memoryKernel.epoch > completed.memoryEpoch);
        assert.equal(domain.get(preview.id).output, undefined);
        assert.equal(domain.get(rows[1].id).userText, undefined);
      } else {
        assert.equal(domain.get(preview.id).output, 'DISPATCH_RECEIPT');
        assert.equal(domain.get(rows[1].id).output, 'TURN_RECEIPT TULIP');
      }
      assert.equal(calls.length, 2);
      assert.equal(adapter.count, initialCalls);
      assert.equal(groupAdapter.count, initialGroupCalls);
      await save('forget-result.json', { stateWritesFromReading: 0, forget, modelCallsFromReading: 0 });
    }
    void run().catch(async error => {
      if (!stop.signal.aborted) { await save('failure.json', { error: error.stack }); console.log('B4_WEB_FAILED'); }
    });
    return () => {
      stop.abort(); remove(); removeGroup(); peer.dispose();
      DispatchProviders.prototype.lookup = original;
      DispatchProviders.prototype.codexChat = originalChat;
    };
  });
}
