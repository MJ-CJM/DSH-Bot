import './deepening/network-guard.mjs';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { writeFile, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
const req = createRequire(new URL('../packages/dsh-bot/package.json', import.meta.url));
const { createUserMessage, LlmAdapter } = await import(req.resolve('@deepseek-ai/dsh-llm'));
export const inject = ['loader', 'llm', 'agents', 'sessions', 'dshBots', 'dshBotGroups'];
export function apply(ctx, config) {
  return ctx.effect(() => {
    let release;
    const run = (async () => {
      await ctx.loader.await();
      assert.deepEqual(ctx.llm.listProviders(), []);
      class Offline extends LlmAdapter {
        async listModels(provider) {
          return [{ provider, id: 'fixture', name: 'Offline only' }];
        }
        stream() {
          throw Error('This read-only fixture must not invoke a model');
        }
      }
      release = ctx.llm.registerAdapter(['fold-offline'], new Offline());
      await ctx.dshBots.waitUntilReady();
      const file = resolve(config.outputDir, 'fixture.json');
      if (existsSync(file)) {
        const { key } = JSON.parse(await readFile(file, 'utf8'));
        const page = await ctx.dshBotGroups.historyPage(key, { scope: 'messages', limit: 1 });
        assert.equal(page.view.messages[0]?.text, 'Review 10000');
        console.log('B4_WEB_READY');
        return;
      }
      const members = [];
      for (const name of ['reader-alpha', 'reader-beta']) {
        const bot = await ctx.dshBots.create({
          id: name,
          name,
          template: 'minimal',
          memory: { enabled: false, injectLimit: 20 },
          model: { provider: 'fold-offline', model: 'fixture' },
        });
        members.push({ botId: bot.id, botCreatedAt: bot.createdAt });
      }
      const group = await ctx.dshBotGroups.create({
        operationId: 'offline-history',
        name: 'History 10k',
        members,
        historyConfirmed: true,
        mode: 'natural',
        onDemand: true,
      });
      const key = { groupId: group.id, groupCreatedAt: group.createdAt };
      const {
        members: [member],
      } = await ctx.dshBotGroups.view(key);
      const session = ctx.agents.get(group.rootSessionId).session;
      const turns = {},
        deliveries = {};
      for (let i = 1; i <= 10000; i++) {
        const id = `turn:${i}`,
          memberId = member.id;
        const input = session.append(
          'user/message',
          createUserMessage({
            source: { kind: 'user', group: key, turnId: id, rpcId: id },
            content: [{ type: 'text', text: `Question ${i}` }],
          }),
          { surfaceOp: 'append' },
        );
        const reply = session.append(
          'user/message',
          createUserMessage({
            source: {
              kind: 'dsh-bot-group',
              group: key,
              turnId: id,
              memberId,
              speaker: { bot: member.bot, name: 'reader-alpha' },
              replyTo: input.data.id,
              causeId: id,
              stopReason: 'completed',
            },
            content: [{ type: 'text', text: `Review ${i}` }],
          }),
          { surfaceOp: 'append' },
        );
        turns[id] = {
          id,
          group: key,
          inputMessageId: input.data.id,
          inputSeq: input.seq,
          state: 'completed',
          mode: 'natural',
          operationId: `op:${i}`,
          requestDigest: 'digest',
          revision: 1,
          schemaVersion: 1,
          createdAt: group.createdAt + i,
          updatedAt: group.createdAt + i,
          orderedMemberIds: [memberId],
          contextThroughSeq: input.seq - 1,
          membershipRevision: group.membershipRevision,
        };
        deliveries[`${id}:0`] = {
          id: `${id}:0`,
          ordinal: 0,
          turnId: id,
          state: 'completed',
          memberId,
          bot: member.bot,
          botRevision: member.bot.botCreatedAt,
          presetId: 'bot-reader-alpha',
          contextOutputMessageIds: [],
          contextTruncated: false,
          outputMessageId: reply.data.id,
          outputSeq: reply.seq,
          revision: 1,
        };
        if (i % 1000 === 0) await new Promise((resolve) => setImmediate(resolve));
      }
      assert.ok(await ctx.sessions.flush(session));
      await writeFile(resolve(config.outputDir, 'seed.json'), JSON.stringify({ turns, deliveries }));
      await writeFile(file, JSON.stringify({ rootSession: group.rootSessionId, key, seq: session.seq }));
      console.log('B4_WEB_READY');
    })().catch(async (e) => {
      await writeFile(resolve(config.outputDir, 'fixture-error.txt'), String(e.stack));
      console.log('B4_WEB_FAILED');
    });
    return async () => {
      await run;
      release?.();
    };
  }, 'History browser fixture');
}
