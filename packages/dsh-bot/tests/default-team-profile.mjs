// Real native DSH tool routing with only local synthetic Bot identities and model calls.
import '../../../scripts/deepening/network-guard.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Peer } from '@deepseek-ai/dsh-client-connection';
import { LlmAdapter, ToolCallId, createUserMessage } from '@deepseek-ai/dsh-llm';

export const inject = ['loader', 'agents', 'llm', 'dshBots', 'dshBotGroups', 'typertGateway', 'sessionController', 'sessionPersistence', 'sessions'];
const text = message => (message?.content ?? []).filter(block => block.type === 'text').map(block => block.text).join('\n');
function *say(value, measured = true) {
  yield { type: 'block-start', index: 0, blockType: 'text' };
  yield { type: 'text-delta', index: 0, text: value };
  yield { type: 'block-end', index: 0, block: { type: 'text', text: value } };
  if (measured) yield { type: 'usage', usage: { inputTokens: 12, outputTokens: 3 } };
  yield { type: 'finish', reason: { kind: 'stop' } };
}
function *tool(args) {
  const id = ToolCallId(randomUUID()), json = JSON.stringify(args);
  yield { type: 'block-start', index: 0, blockType: 'tool-call' };
  yield { type: 'tool-call-delta', index: 0, id, name: 'bot_message', argumentsDelta: json };
  yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name: 'bot_message', arguments: json } };
  yield { type: 'usage', usage: { inputTokens: 12, outputTokens: 3 } };
  yield { type: 'finish', reason: { kind: 'tool-calls' } };
}

const notice = '周六下午两点，社区图书馆有免费读书会。';
const body = 'The community library is hosting a free book club at 2 p.m. on Saturday.\n1. Read Together This Saturday\n2. Free Book Club at the Community Library\n3. Join the 2 p.m. Book Club';
const instructions = [
  '请让杂活哥：「把这条公开通知翻成英文，再给三个英文标题。通知原文：' + notice + '」',
  'Ask Sidekick: “Translate this public notice into English and suggest three English headlines. Source text: ' + notice + '”',
];

export function apply(ctx, config) {
  return ctx.effect(() => {
    let groupRoot, missingUsage = false;
    const reviews = [];
    const cleanup = [], calls = [], cases = [], agents = {};
    const report = (file, data) => writeFile(join(config.outputDir, file + '.json'), JSON.stringify(data, null, 2));
    const events = agent => agent.session.snapshotEvents();
    const prompt = async (agent, value) => {
      const since = events(agent).at(-1)?.seq ?? -1;
      agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: value }] }));
      await agent.whenIdle();
      return events(agent).filter(event => event.seq > since && event.type === 'assistant/message').map(event => text(event.data.message)).join('\n');
    };
    class Adapter extends LlmAdapter {
      async listModels(provider) { return ['fixture', 'economy'].map(id => ({ provider, id, name: id })); }
      async resolveModel(provider, id) { return { provider, id, name: id }; }
      async *stream(options) {
        const agent = ctx.agents.get(options.sessionId);
        if (groupRoot && agent.session.header.parentSession === groupRoot) {
          yield* say('Present.'); return;
        }
        const history = events(agent);
        const input = history.findLast(event => event.type === 'user/message' && event.data.source.kind === 'user');
        let packet;
        try { packet = JSON.parse(text(input?.data)); } catch {}
        const stage = packet?.kind ?? (history.some(event => event.seq > input.seq && event.type === 'tool/result') ? 'summary' : 'analysis');
        calls.push({ stage, provider: options.provider, model: options.model });
        if (stage === 'dsh-bot-message-draft') {
          assert.ok(packet.userTask.includes(notice));
          yield* say(packet.userTask); return;
        }
        if (stage === 'dsh-bot-message-request') {
          assert.match(packet.question, /三个英文标题|three English headlines/);
          assert.ok(packet.question.includes(notice));
          assert.equal(options.model, 'economy');
          yield* say(body, !missingUsage); return;
        }
        assert.equal(agent, agents.chief);
        assert.equal(options.model, 'fixture');
        if (stage === 'summary') {
          assert.ok(history.some(event => event.seq > input.seq && event.type === 'tool/result' && text(event.data.message).includes(body.split('\n')[0])));
          yield* say(body);
        } else yield* tool({ action: 'send', mode: 'ask', to: 'sidekick', priority: 'normal', content: 'draft' });
      }
    }
    const run = (async () => {
      await ctx.loader.await(); await ctx.dshBots.waitUntilReady();
      const roster = await ctx.dshBots.list();
      assert.deepEqual(roster.map(bot => [bot.id, bot.builtinRole]), [['assistant','chief'],['sidekick','sidekick'],['tally','tally']]);
      assert.deepEqual(ctx.llm.listProviders(), []);
      if (config.suite === 'default-team-directory') {
        console.log('B4_WEB_READY');
        return;
      }
      const prior = await readFile(join(config.outputDir, 'verified.json'), 'utf8').then(JSON.parse).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (prior) {
        const peer = new Peer(ctx, { principal: { kind: 'owner' }, interactions: 'none' });
        const saved = await ctx.typertGateway.invoke({ namespace: 'dshBot', method: 'teamUsage',
          args: {requestId: prior.cases[0].requestId, sessionId: prior.chiefSession, language: 'en'}, peer, signal: new AbortController().signal });
        assert.match(saved, /Known total 60 tokens/);
        assert.deepEqual(roster.map(bot => bot.createdAt), prior.generations);
        await report('verified-cold', { status: 'PASS', saved, providerCalls: 0 });
        console.log('B4_WEB_READY'); return;
      }
      cleanup.push(ctx.llm.registerAdapter(['dp-loopback'], new Adapter()));
      for (const bot of roster) {
        if (bot.builtinRole !== 'tally') await ctx.dshBots.update(bot.id, {model: {provider: 'dp-loopback', model: bot.builtinRole === 'sidekick' ? 'economy' : 'fixture'}});
        const main = await ctx.dshBots.openConversation(bot.id);
        const resolved = await ctx.sessionController.resolveAgent(main.sessionId);
        if ('error' in resolved) throw resolved.error;
        agents[bot.builtinRole] = resolved.agent;
      }
      assert.equal(calls.length, 0);
      if (config.suite === 'default-team-first-chat') {
        await report('browser-input', { instructions, body, chief: agents.chief.id, tally: agents.tally.id });
        console.log('B4_WEB_READY');
        return;
      }
      for (const [index, instruction] of instructions.entries()) {
        const before = calls.length;
        assert.ok((await prompt(agents.chief, instruction)).includes(body), 'product delivered to Chief');
        const asks = ctx.get('dshBotMessaging').store.rows().filter(row => row.envelope.mode === 'ask' && row.response === 'replied');
        assert.equal(asks.length, index + 1);
        const requestId = asks.find(row => !cases.some(previous => previous.requestId === row.envelope.id)).envelope.id;
        const lookup = index ? '@Tally How many tokens did this task use? ' + requestId : '@额度管家 刚才这单用了多少 token？';
        const answer = await prompt(agents.tally, lookup);
        assert.match(answer, /60 tokens/);
        assert.match(answer, /4\/4/);
        assert.equal(calls.length - before, 4, 'reading the report does not enter the provider');
        cases.push({ instruction, requestId, stages: calls.slice(before), answer });
      }
      assert.match(await prompt(agents.tally, 'What was the usage for this task?'), /Choose a task/);
      assert.equal(calls.length, 8);
      const groups = ctx.dshBotGroups;
      const members = roster.map(bot => ({botId: bot.id, botCreatedAt: bot.createdAt}));
      const group = await groups.create({ operationId: randomUUID(), name: 'Team mentions', members, mode: 'natural', historyConfirmed: true });
      groupRoot = group.rootSessionId;
      const groupKey = {groupId: group.id, groupCreatedAt: group.createdAt};
      const peer = new Peer(ctx, { principal: { kind: 'owner' }, interactions: 'none' });
      const mentions = [];
      let referencedMessage;
      for (const [alias, index] of [['总管 Bot',0],['CHIEF',0],['杂活哥',1],['Sidekick',1],['额度管家',2],['Tally',2]]) {
        const input = {text: '@' + alias + ' 请回应', operationId: randomUUID(), expectedMembershipRevision: group.membershipRevision};
        const turn = await ctx.typertGateway.invoke({ namespace: 'dshBot.groups', method: 'send', args: { group: groupKey, input }, peer, signal: new AbortController().signal });
        const deadline = Date.now() + 8000;
        for (;;) {
          const view = await groups.view(groupKey);
          const rows = view.deliveries.filter(d => d.turnId === turn.id);
          if (rows.length === 1 && rows[0].outputMessageId) {
            assert.deepEqual(rows[0].bot, members[index]); mentions.push({ alias, to: rows[0].bot.botId }); referencedMessage = rows[0].outputMessageId; break;
          }
          assert.ok(Date.now() < deadline, 'group mention ' + alias + ' ' + JSON.stringify(rows));
          await delay(35);
        }
      }
      const queryTurn = await ctx.typertGateway.invoke({ namespace: 'dshBot.groups', method: 'send', args: { group: groupKey, input: {
        text: '@额度管家 这一单用了多少 token？', replyTo: referencedMessage, operationId: randomUUID(), expectedMembershipRevision: group.membershipRevision
      } }, peer, signal: new AbortController().signal });
      let groupAnswer;
      for (let i = 0; i < 200 && !groupAnswer; i++) {
        const view = await groups.view(groupKey);
        groupAnswer = view.messages.find(m => m.speaker && m.turnId === queryTurn.id)?.text;
        if (!groupAnswer) await delay(35);
      }
      assert.match(groupAnswer ?? '', /15 tokens/);
      assert.match(await prompt(agents.tally, 'How many free requests do I have left today?'), /provider dashboard/i);
      const before = calls.length;
      await prompt(agents.chief, '整单只用免费模型，请翻译。');
      assert.equal(calls.length, before, 'whole-task free requirement stops before any paid route');
      missingUsage = true;
      cleanup.push(ctx.on('approval/request', request => {
        if (request.toolName !== 'dsh_bot_review_dispatch') return 'rejected';
        assert.ok(request.displayReason.zh.includes(notice) && request.displayReason.zh.includes('dp-loopback/economy'));
        reviews.push(request.toolName);
        return 'allowed-once';
      }, {prepend:true}));
      const natural = '请让杂活哥把公告翻成英文，再给三个英文标题。公告：' + notice;
      assert.ok((await prompt(agents.chief, natural)).includes(body));
      assert.deepEqual(reviews, ['dsh_bot_review_dispatch']);
      const ask = ctx.get('dshBotMessaging').store.rows().find(row => row.envelope.mode === 'ask' && !cases.some(c => c.requestId === row.envelope.id));
      const partial = await prompt(agents.tally, 'Check task usage ' + ask.envelope.id);
      assert.match(partial, /45 tokens/); assert.match(partial, /3\/4/); assert.match(partial, /Sidekick · Execution Unknown/);
      const lastCount = calls.length;
      await ctx.dshBots.update('sidekick', {model:null});
      await prompt(agents.sidekick, 'Summarize the notice.');
      assert.equal(calls.length, lastCount, 'unconfigured Sidekick cannot enter the default provider');
      await report('verified', { status: 'PASS', generations: roster.map(bot => bot.createdAt), chiefSession: agents.chief.id, mentions, groupAnswer, partial, reviews, cases });
      console.log('B4_WEB_READY');
    })().catch(async error => {
      const traces = Object.fromEntries(Object.entries(agents).map(([id, agent]) => [id, events(agent).filter(e => ['turn/end','tool/result','assistant/message'].includes(e.type)).slice(-10)]));
      await report('fixture-error', { error: error.stack, calls, cases, traces });
      console.error('B4_WEB_FAILED', error.message);
    });
    return async () => { for (const off of cleanup.reverse()) off(); await run; };
  }, 'default team acceptance');
}
