import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { LlmAdapter, ToolCallId } from '@deepseek-ai/dsh-llm';
import { SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session';
import { appendHistory, bots, checkAnswer, papers, receipt, referenceAnswer, resumeInstruction, review, task } from './fixture.mjs';
import { extraBots, routingCases } from './routing-fixture.mjs';

export const name = 'issue-44-enforce-host';
export const inject = ['loader', 'llm', 'agents', 'dshBots', 'sessionQuery', 'sessionProjections'];
const route = { provider: 'issue43-fixture', model: 'fixture' };
const sampleUsage = { input: 100, inputHit: 25, inputMiss: 75, output: 20 };

function startedMembers(view, turnId) {
  return view.deliveries
    .filter(row => row.turnId === turnId && row.startedAt !== undefined && row.reasonCode !== 'message-published')
    .map(row => row.bot.botId);
}

async function runCases(ctx, groups, keys, wait, challenge = []) {
  const actors = [...bots, ...extraBots];
  const botKeys = new Map(keys.map(key => [key.botId, key]));
  for (const bot of extraBots) {
    const entry = await ctx.dshBots.create({
      id: bot.id, name: bot.name, description: bot.description, template: 'minimal',
      persona: { prefix: bot.marker }, model: route, ...(bot.tools ? { tools: bot.tools } : {}),
    });
    botKeys.set(bot.id, { botId: entry.id, botCreatedAt: entry.createdAt });
  }
  const requests = [];
  let totalSimTokens = 0;

  class SelectionAdapter extends LlmAdapter {
    async listModels(provider) { return [{ provider, id: route.model, name: 'Issue #44 enforce probe' }]; }
    async *stream(options) {
      const content = JSON.stringify(options.messages);
      const bot = actors.find(row => content.includes(row.marker));
      assert.ok(bot, 'Unexpected agent in selection probe');
      requests.push(bot.id);
      totalSimTokens += 120;
      const text = '已收到测试任务。';
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'text-delta', index: 0, text };
      yield { type: 'block-end', index: 0, block: { type: 'text', text } };
      yield { type: 'usage', usage: { inputTokens: 75, cacheReadTokens: 25, cacheWriteTokens: 0, outputTokens: 20 } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  }
  const unregister = ctx.llm.registerAdapter([route.provider], new SelectionAdapter());
  try {
    const results = new Map();
    for (const sample of [...routingCases, ...challenge]) {
      const reply = sample.replyTo ? results.get(sample.replyTo) : undefined;
      let key = reply?.group;
      if (!key) {
        const members = sample.team.map(botId => botKeys.get(botId));
        const group = await groups.create({
          operationId: 'enforce-grp-' + sample.id, name: sample.label,
          mode: 'natural', onDemand: true, members, historyConfirmed: true,
          memberRoles: members.map(bot => ({ bot, role: actors.find(row => row.id === bot.botId).role })),
        });
        key = { groupId: group.id, groupCreatedAt: group.createdAt };
      }
      const before = await groups.view(key);
      const byMemberId = Object.fromEntries(before.members.map(row => [row.id, row.bot.botId]));
      const from = requests.length;
      const input = {
        operationId: 'enforce-turn-' + sample.id, text: sample.prompt, expectedMembershipRevision: 1,
        ...(sample.mention ? { memberIds: [before.members.find(row => row.bot.botId === sample.mention).id] } : {}),
        ...(reply?.outputMessageId ? { replyTo: reply.outputMessageId } : {}),
      };
      const turn = await groups.send(key, input);
      const settled = await wait(async () => {
        const view = await groups.view(key);
        return view.turns.some(row => row.id === turn.id && !['accepted', 'running', 'paused'].includes(row.state)) && view;
      });
      const finalTurn = settled.turns.find(row => row.id === turn.id);
      assert.equal(finalTurn.state, 'idle', `Turn ${sample.id} ended in ${finalTurn.state} instead of idle`);
      const actual = startedMembers(settled, turn.id);
      const planned = turn.orderedMemberIds.map(id => byMemberId[id]);
      assert.deepEqual([...actual].sort(), [...planned].sort());
      assert.deepEqual(requests.slice(from).sort(), [...actual].sort());
      // Idempotent retry check
      assert.equal((await groups.send(key, input)).id, turn.id);
      const outputMessageId = settled.deliveries.find(row => row.turnId === turn.id && row.state === 'completed')?.outputMessageId;
      results.set(sample.id, {
        id: sample.id, group: key, turnId: turn.id, byMemberId, outputMessageId,
        actual, planned, requests: requests.length - from, turnState: finalTurn.state, reason: turn.routing?.reason,
      });
    }
    return { rows: [...results.values()], totalSuiteRequests: requests.length, totalSimTokens };
  } finally {
    unregister();
  }
}

export function apply(ctx, config) {
  ctx.effect(() => {
    const abort = new AbortController();
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(720000)]);
    const handoff = appendHistory(0);
    const requests = [];
    const observations = [];
    const stopObserving = ctx.on('dsh-bot/group-routing-observed', r => observations.push(r));
    let groupView, reviewerId, researchId, error, unregister;
    const save = (file, data) => writeFile(resolve(config.outputDir, file + '.json'), JSON.stringify(data, null, 2));
    const finish = status => process.stdout.write('ISSUE44_ENFORCE_DONE\n', () => process.exit(status));
    const wait = async fn => {
      for (;;) {
        signal.throwIfAborted();
        const v = await fn();
        if (v) return v;
        await delay(30, undefined, { signal });
      }
    };

    class Adapter extends LlmAdapter {
      async listModels(provider) { return [{ provider, id: route.model, name: 'Issue #43 paper review' }]; }
      async *stream(options) {
        const raw = JSON.stringify(options.messages);
        const bot = bots.find(row => raw.includes(row.marker));
        assert.ok(bot && bot.id !== 'writer');
        const research = bot.id === 'research';
        const count = requests.filter(c => c.bot === 'research').length;
        const phase = research ? ['prepare', 'receipt', 'resume'][count] : 'review';
        assert.ok(phase);
        requests.push({ phase, bot: bot.id, sessionId: options.sessionId });
        try {
          if (phase === 'review') {
            assert.ok(papers.every(([id]) => raw.includes('paper-fixture:' + id)));
            await wait(async () => (await groupView()).deliveries.some(d => d.bot.botId === 'research' && d.state === 'completed'));
          }
          let toolCall;
          let text = phase === 'review' ? review : phase === 'resume' ? JSON.stringify(referenceAnswer) : receipt;
          if (phase === 'prepare') toolCall = { name: 'group_message', arguments: JSON.stringify({ action: 'send', to: reviewerId, kind: 'request', text: handoff, requestReply: true }) };
          const id = ToolCallId('paper-' + phase);
          const block = toolCall ? { type: 'tool-call', id, ...toolCall } : { type: 'text', text };
          yield { type: 'block-start', index: 0, blockType: block.type };
          yield toolCall ? { type: 'tool-call-delta', index: 0, id, name: toolCall.name, argumentsDelta: toolCall.arguments } : { type: 'text-delta', index: 0, text };
          yield { type: 'block-end', index: 0, block };
          yield { type: 'usage', usage: { inputTokens: sampleUsage.inputMiss, cacheReadTokens: sampleUsage.inputHit, cacheWriteTokens: 0, outputTokens: sampleUsage.output } };
          yield { type: 'finish', reason: { kind: toolCall ? 'tool-calls' : 'stop' } };
        } catch (f) { error = f; throw f; }
      }
    }

    const run = (async () => {
      await ctx.loader.await();
      unregister = ctx.llm.registerAdapter([route.provider], new Adapter());
      await ctx.dshBots.waitUntilReady();
      const groups = await wait(() => ctx.get('dshBotGroups'));
      const keys = [];
      for (const bot of bots) {
        const entry = await ctx.dshBots.create({ id: bot.id, name: bot.role, description: bot.description, template: 'minimal', persona: { prefix: bot.marker }, model: route });
        keys.push({ botId: entry.id, botCreatedAt: entry.createdAt });
      }
      const group = await groups.create({
        operationId: 'paper-group', name: '#43 查论文', mode: 'natural', onDemand: true, members: keys,
        memberRoles: keys.map((bot, i) => ({ bot, role: bots[i].role })), historyConfirmed: true,
      });
      const key = { groupId: group.id, groupCreatedAt: group.createdAt };
      groupView = () => groups.view(key);
      const { members } = await groupView();
      researchId = members.find(row => row.bot.botId === 'research')?.id;
      reviewerId = members.find(row => row.bot.botId === 'review')?.id;
      const turn = await groups.send(key, { operationId: 'paper-compare', text: task, expectedMembershipRevision: 1 });
      assert.deepEqual(turn.orderedMemberIds, [researchId]);
      const settled = await wait(async () => {
        if (error) throw error;
        const view = await groupView();
        const cur = view.turns.find(r => r.id === turn.id);
        return cur && !['accepted', 'running', 'paused'].includes(cur.state) && view;
      });
      const deliveries = settled.deliveries.filter(r => r.turnId === turn.id && r.state === 'completed');
      assert.deepEqual(deliveries.map(r => r.bot.botId), ['research', 'review', 'research']);
      assert.equal(deliveries[0].childSessionId, deliveries[2].childSessionId);
      const reply = settled.messages.find(r => r.id === deliveries[2].outputMessageId)?.text;
      const quality = checkAnswer(reply);
      assert.equal(quality.pass, true);
      // Verify session persistence
      for (const sid of new Set(deliveries.map(r => r.childSessionId))) {
        const log = await ctx.sessionQuery.readSession(SessionId(sid));
        ctx.sessionProjections.restore({}, log.events, SessionLogOffset(0), log.session, log.inheritedEventCount);
      }
      unregister();
      unregister = undefined;

      const byMemberId = Object.fromEntries(members.map(r => [r.id, r.bot.botId]));
      const suite = await runCases(ctx, groups, keys, wait, config.challenge);
      const routingSuite = [
        { id: 'issue43', turnId: turn.id, byMemberId, actual: turn.orderedMemberIds.map(id => byMemberId[id]), deliverySequence: startedMembers(settled, turn.id), requests: requests.length, turnState: 'idle', reason: turn.routing?.reason },
        ...suite.rows,
      ];
      await save('result', {
        status: 'PASS', quality, routingSuite, observations,
        totalRequests: requests.length + suite.totalSuiteRequests,
        totalSimTokens: requests.length * 120 + suite.totalSimTokens,
      });
      finish(0);
    })().catch(async f => {
      await save('result', { status: 'FAIL', error: String(f), stack: f.stack });
      finish(1);
    });
    return async () => { abort.abort(); try { await run; } finally { stopObserving?.(); unregister?.(); } };
  });
}
