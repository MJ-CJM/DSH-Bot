import '../../../scripts/deepening/network-guard.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Peer } from '@deepseek-ai/dsh-client-connection';
import { LlmAdapter, ToolCallId } from '@deepseek-ai/dsh-llm';

export const inject = [
  'loader',
  'agents',
  'llm',
  'dshBots',
  'typertGateway',
  'sessionController',
  'sessionPersistence',
  'sessions',
];

const textOf = (message) =>
  (message?.content ?? [])
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('\n');

function* say(value) {
  yield { type: 'block-start', index: 0, blockType: 'text' };
  yield { type: 'text-delta', index: 0, text: value };
  yield { type: 'block-end', index: 0, block: { type: 'text', text: value } };
  yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 4 } };
  yield { type: 'finish', reason: { kind: 'stop' } };
}

export function apply(ctx, config) {
  return ctx.effect(() => {
    const cleanup = [];
    const seenWorkerPrompts = [];
    const calls = new Map();
    const report = (file, data) => writeFile(join(config.outputDir, `${file}.json`), JSON.stringify(data, null, 2));

    class Adapter extends LlmAdapter {
      async listModels(provider) {
        return [{ provider, id: 'fixture', name: 'fixture' }];
      }
      async resolveModel(provider, id) {
        return { provider, id, name: id };
      }
      async *stream(options) {
        const count = calls.get(options.sessionId) ?? 0;
        calls.set(options.sessionId, count + 1);
        const agent = ctx.agents.get(options.sessionId);
        const events = agent?.session.snapshotEvents() ?? [];
        const userText = events
          .filter((e) => e.type === 'user/message')
          .map((e) => textOf(e.data))
          .join('\n');
        seenWorkerPrompts.push({ sessionId: options.sessionId, text: userText });
        if (config.suite === 'bot-town-export-ui' && count === 0) {
          const id = ToolCallId('private-read');
          yield { type: 'block-start', index: 0, blockType: 'tool-call' };
          yield { type: 'tool-call-delta', index: 0, id, name: 'bot_memory_list', argumentsDelta: '{}' };
          yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name: 'bot_memory_list', arguments: '{}' } };
          yield { type: 'finish', reason: { kind: 'tool-calls' } };
          return;
        }
        yield* say(
          config.suite === 'bot-town-export-ui'
            ? 'Team synthesis based on private notes: recommend keeping confirmation before sharing.'
            : 'Acknowledged with playbook context.',
        );
      }
    }

    const run = (async () => {
      await ctx.loader.await();
      await ctx.dshBots.waitUntilReady();
      const peer = new Peer(ctx, { principal: { kind: 'owner' }, interactions: 'none' });
      const waitDeadline = Date.now() + 10000;
      for (;;) {
        const st = await ctx.typertGateway.invoke({
          namespace: 'dshBot.automation',
          method: 'status',
          args: {},
          peer,
          signal: new AbortController().signal,
        });
        if (st?.state === 'ready') break;
        assert.ok(st?.state !== 'failed', `dsh-bot startup failed: ${JSON.stringify(st)}`);
        assert.ok(Date.now() < waitDeadline, `Timed out waiting for dsh-bot ready: ${JSON.stringify(st)}`);
        await delay(25);
      }
      const dshBotGroups = ctx.get('dshBotGroups');
      const callTown = (method, args = {}) =>
        ctx.typertGateway.invoke({
          namespace: 'dshBot.town',
          method,
          args,
          peer,
          signal: new AbortController().signal,
        });

      if (config.suite === 'bot-town-browser') {
        assert.deepEqual(ctx.llm.listProviders(), []);
        console.log('B4_WEB_READY');
        return;
      }

      if (config.suite === 'bot-town-export-ui') {
        cleanup.push(ctx.llm.registerAdapter(['dp-loopback'], new Adapter()));
        const roster = await ctx.dshBots.list();
        const pair = roster.slice(0, 2);
        assert.equal(pair.length, 2);
        for (const bot of pair) {
          await ctx.dshBots.update(bot.id, { model: { provider: 'dp-loopback', model: 'fixture' } });
          const saved = await ctx.dshBots.memoryFor(bot.id).save({
            content: `PRIVATE_QUEUE_LAYOUT_NOTE_${bot.id}`,
            kind: 'fact',
            pinned: false,
          });
          await ctx.dshBots.memoryFor(bot.id).update(saved.id, { pinned: true, tags: ['revised'] });
        }
        const created = await ctx.typertGateway.invoke({
          namespace: 'dshBot.groups',
          method: 'create',
          args: {
            input: {
              operationId: randomUUID(),
              name: 'Queue Layout Check',
              members: pair.map((bot) => ({ botId: bot.id, botCreatedAt: bot.createdAt })),
              mode: 'natural',
              onDemand: false,
              autoAllowExport: false,
              historyConfirmed: true,
            },
          },
          peer,
          signal: new AbortController().signal,
        });
        const groupKey = { groupId: created.id, groupCreatedAt: created.createdAt };
        const turn = await ctx.typertGateway.invoke({
          namespace: 'dshBot.groups',
          method: 'send',
          args: {
            group: groupKey,
            input: {
              text: 'Share a concise two-line recommendation for this team.',
              operationId: randomUUID(),
              expectedMembershipRevision: created.membershipRevision,
            },
          },
          peer,
          signal: new AbortController().signal,
        });
        const deadline = Date.now() + 15000;
        let heldView;
        while (Date.now() < deadline) {
          const currentView = await dshBotGroups.view(groupKey);
          const deliveries = currentView.deliveries.filter((d) => d.turnId === turn.id);
          if (deliveries.length === 2 && deliveries.every((d) => d.reasonCode === 'export-approval-required' && d.exportFlowId)) {
            heldView = currentView;
            break;
          }
          await delay(40);
        }
        assert.ok(heldView, 'Expected both deliveries in Queue Layout Check to settle as export-approval-required');
        await report('export-ui', {
          status: 'PASS',
          groupId: created.id,
          rootSessionId: created.rootSessionId,
          groupName: created.name,
          deliveryIds: heldView.deliveries.map((d) => d.id),
        });
        console.log('B4_WEB_READY');
        return;
      }

      if (config.suite === 'bot-town-upgrade') {
        const legacy = await readFile(join(config.outputDir, 'legacy.json'), 'utf8')
          .then(JSON.parse)
          .catch((e) => {
            if (e.code !== 'ENOENT') throw e;
          });
        const roster = await ctx.dshBots.list();
        if (!legacy) {
          assert.ok(roster.some((b) => b.id === 'assistant'));
          const custom = await ctx.dshBots.create({
            id: 'legacy-helper',
            name: 'Legacy Helper',
            persona: { prefix: 'Legacy baseline persona.' },
          });
          const members = roster.slice(0, 2).map((b) => ({ botId: b.id, botCreatedAt: b.createdAt }));
          const legacyGroup = await dshBotGroups.create({
            operationId: randomUUID(),
            name: 'Legacy Group',
            members,
            mode: 'mention',
            historyConfirmed: true,
          });
          await report('legacy', {
            status: 'PASS',
            roster: await ctx.dshBots.list(),
            customId: custom.id,
            groupId: legacyGroup.id,
            groupCreatedAt: legacyGroup.createdAt,
          });
          console.log('B4_WEB_READY');
          return;
        }

        assert.deepEqual(roster, legacy.roster);
        const groups = await dshBotGroups.list();
        assert.ok(groups.some((row) => row.group.id === legacy.groupId && row.group.name === 'Legacy Group'));
        const catalog = await callTown('customCatalog');
        assert.deepEqual(catalog, { bots: [], groups: [] });
        const preview = await callTown('previewGroup', {
          input: { cardId: 'T05', language: 'zh', slotOverrides: [] },
        });
        assert.equal(preview.slots.length, 3);
        assert.equal(preview.slots[0].mode, 'reuse');
        assert.equal(preview.slots[0].bot?.botId, 'assistant');
        await report('upgrade', {
          status: 'PASS',
          preservedBots: roster.length,
          preservedGroup: legacy.groupId,
          matchedT05Slots: preview.slots.map((s) => ({ roleId: s.roleId, mode: s.mode, match: s.match, botId: s.bot?.botId ?? s.newBotId })),
        });
        console.log('B4_WEB_READY');
        return;
      }

      const prior = await readFile(join(config.outputDir, 'verified.json'), 'utf8')
        .then(JSON.parse)
        .catch((e) => {
          if (e.code !== 'ENOENT') throw e;
        });

      if (prior) {
        const custom = await callTown('customCatalog');
        const roster = await ctx.dshBots.list();
        const groups = await dshBotGroups.list();
        const manualGroup = groups.find((row) => row.group.name === 'Manual Collaboration Crew');
        assert.ok(manualGroup, 'Manual Collaboration Crew must persist across restart');
        assert.equal(manualGroup.group.memberRoles?.length, 2);
        assert.equal(manualGroup.group.playbook, undefined);
        assert.equal(manualGroup.group.starterPrompt, undefined);
        assert.equal(custom.bots.length, 1);
        assert.equal(custom.groups.length, 1);
        assert.ok(roster.some((b) => b.id === 'researcher-1' && b.townCardId === 'G07'));
        await report('verified-cold', {
          status: 'PASS',
          customBots: custom.bots.map((b) => b.id),
          customGroups: custom.groups.map((g) => g.id),
          manualGroupId: manualGroup.group.id,
          providerCalls: 0,
        });
        console.log('B4_WEB_READY');
        return;
      }

      const initCustom = await callTown('customCatalog');
      assert.deepEqual(initCustom, { bots: [], groups: [] });

      const researcher = await callTown('installBot', {
        input: {
          cardId: 'G07',
          botId: 'researcher-1',
          language: 'en',
          params: { 关注领域: 'Local AI Security' },
        },
      });
      assert.equal(researcher.townCardId, 'G07');
      assert.ok(researcher.persona.prefix.includes('Local AI Security'));
      assert.ok(researcher.starterPrompt);

      const preview = await callTown('previewGroup', {
        input: { cardId: 'T04', language: 'en', slotOverrides: [] },
      });
      assert.equal(preview.slots[0].mode, 'reuse');
      assert.equal(preview.slots[0].bot.botId, 'researcher-1');
      assert.equal(preview.slots[1].mode, 'create');
      assert.equal(preview.slots[2].mode, 'create');

      const assembled = await callTown('assembleGroup', {
        input: {
          operationId: randomUUID(),
          cardId: 'T04',
          groupName: 'Security Job Crew',
          language: 'en',
          params: { 你的名字: 'Sam' },
          slots: preview.slots.map((slot) =>
            slot.mode === 'reuse'
              ? { roleId: slot.roleId, mode: 'reuse', bot: slot.bot }
              : { roleId: slot.roleId, mode: 'create', newBotId: slot.newBotId, newBotName: slot.newBotName },
          ),
        },
      });
      assert.equal(assembled.createdBots.length, 2);
      assert.equal(assembled.group.townCardId, 'T04');
      assert.equal(assembled.group.mode, 'natural');
      assert.equal(assembled.group.onDemand, true);
      assert.equal(assembled.group.exportApprovals?.length, 3);
      assert.ok(assembled.group.playbook);
      assert.equal(seenWorkerPrompts.length, 0);

      // Private memory on researcher-1 must never leak into group worker turns.
      await ctx.dshBots.memoryFor('researcher-1').save({
        content: 'PRIVATE_SECRET_MEMORY_MARKER',
        kind: 'fact',
        pinned: true,
      });

      cleanup.push(ctx.llm.registerAdapter(['dp-loopback'], new Adapter()));
      for (const b of [researcher, ...assembled.createdBots]) {
        await ctx.dshBots.update(b.id, { model: { provider: 'dp-loopback', model: 'fixture' } });
      }

      const groupKey = { groupId: assembled.group.id, groupCreatedAt: assembled.group.createdAt };
      const turn = await ctx.typertGateway.invoke({
        namespace: 'dshBot.groups',
        method: 'send',
        args: {
          group: groupKey,
          input: {
            text: `@${researcher.name} summarize the company research rule`,
            operationId: randomUUID(),
            expectedMembershipRevision: assembled.group.membershipRevision,
          },
        },
        peer,
        signal: new AbortController().signal,
      });

      const deadline = Date.now() + 10000;
      let replied = false;
      while (Date.now() < deadline && !replied) {
        const view = await dshBotGroups.view(groupKey);
        if (view.deliveries.some((d) => d.turnId === turn.id && d.state === 'completed')) {
          replied = true;
          break;
        }
        await delay(40);
      }
      assert.equal(replied, true, 'Expected group turn delivery to complete');
      assert.equal(seenWorkerPrompts.length, 1);
      assert.ok(seenWorkerPrompts[0].text.includes('Group playbook'), 'Group playbook must be injected into worker context');
      assert.equal(
        seenWorkerPrompts[0].text.includes('PRIVATE_SECRET_MEMORY_MARKER'),
        false,
        'Private memory must never leak into group worker context',
      );

      // Plain un-@-ed message uses natural + onDemand routing just like standard Bot groups.
      const beforeNatural = seenWorkerPrompts.length;
      const turn2 = await ctx.typertGateway.invoke({
        namespace: 'dshBot.groups',
        method: 'send',
        args: {
          group: groupKey,
          input: {
            text: 'Summarize the company research focus for this role',
            operationId: randomUUID(),
            expectedMembershipRevision: assembled.group.membershipRevision,
          },
        },
        peer,
        signal: new AbortController().signal,
      });
      const deadline2 = Date.now() + 10000;
      let view2;
      let replied2 = false;
      while (Date.now() < deadline2 && !replied2) {
        view2 = await dshBotGroups.view(groupKey);
        if (view2.deliveries.some((d) => d.turnId === turn2.id && d.state === 'completed')) {
          replied2 = true;
          break;
        }
        await delay(40);
      }
      assert.equal(replied2, true, 'Expected natural un-@-ed group turn delivery to complete');
      assert.equal(view2.exportPendingCount ?? 0, 0);
      assert.ok(view2.messages.some((m) => m.turnId === turn2.id && m.speaker));
      assert.ok(seenWorkerPrompts.length > beforeNatural);
      assert.ok(seenWorkerPrompts.slice(beforeNatural).every((p) => p.text.includes('Group playbook')));
      assert.ok(seenWorkerPrompts.slice(beforeNatural).every((p) => !p.text.includes('PRIVATE_SECRET_MEMORY_MARKER')));

      const capturedBot = await callTown('captureBot', {
        input: { bot: { botId: researcher.id, botCreatedAt: researcher.createdAt }, district: 'office' },
      });
      const capturedGroup = await callTown('captureGroup', {
        input: { group: groupKey },
      });
      const exported = await callTown('exportBundle', { input: {} });
      assert.equal(exported.bots.length, 1);
      assert.equal(exported.groups.length, 1);

      await callTown('removeCustom', { id: capturedBot.id });
      await callTown('importBundle', { bundle: exported });

      const manualCreated = await ctx.typertGateway.invoke({
        namespace: 'dshBot.groups',
        method: 'create',
        args: {
          input: {
            operationId: randomUUID(),
            name: 'Manual Collaboration Crew',
            members: [
              { botId: researcher.id, botCreatedAt: researcher.createdAt },
              { botId: assembled.createdBots[0].id, botCreatedAt: assembled.createdBots[0].createdAt },
            ],
            mode: 'natural',
            onDemand: true,
            memberRoles: [{ bot: { botId: researcher.id, botCreatedAt: researcher.createdAt }, role: 'Lead Analyst' }],
            playbook: 'Initial manual playbook.',
            starterPrompt: 'Manual starter prompt.',
            historyConfirmed: true,
          },
        },
        peer,
        signal: new AbortController().signal,
      });
      const manualKey = { groupId: manualCreated.id, groupCreatedAt: manualCreated.createdAt };
      const manualRolesEdited = await ctx.typertGateway.invoke({
        namespace: 'dshBot.groups',
        method: 'editMembers',
        args: {
          group: manualKey,
          input: {
            operationId: randomUUID(),
            expectedRevision: manualCreated.revision,
            expectedMembershipRevision: manualCreated.membershipRevision,
            members: [
              { botId: researcher.id, botCreatedAt: researcher.createdAt },
              { botId: assembled.createdBots[0].id, botCreatedAt: assembled.createdBots[0].createdAt },
            ],
            memberRoles: [
              { bot: { botId: researcher.id, botCreatedAt: researcher.createdAt }, role: 'Coordination Lead' },
              { bot: { botId: assembled.createdBots[0].id, botCreatedAt: assembled.createdBots[0].createdAt }, role: 'Fact Checker' },
            ],
          },
        },
        peer,
        signal: new AbortController().signal,
      });
      assert.equal(manualRolesEdited.status, 'saved');
      assert.equal(manualRolesEdited.group.memberRoles.length, 2);
      const manualCleared = await ctx.typertGateway.invoke({
        namespace: 'dshBot.groups',
        method: 'edit',
        args: {
          group: manualKey,
          input: {
            expectedRevision: manualRolesEdited.group.revision,
            expectedMembershipRevision: manualRolesEdited.group.membershipRevision,
            name: manualCreated.name,
            mode: 'natural',
            onDemand: true,
            members: [
              { botId: researcher.id, botCreatedAt: researcher.createdAt },
              { botId: assembled.createdBots[0].id, botCreatedAt: assembled.createdBots[0].createdAt },
            ],
            playbook: null,
            starterPrompt: null,
          },
        },
        peer,
        signal: new AbortController().signal,
      });
      assert.equal(manualCleared.playbook, undefined);
      assert.equal(manualCleared.starterPrompt, undefined);

      await report('verified', {
        status: 'PASS',
        installedBotId: researcher.id,
        assembledGroupId: assembled.group.id,
        createdMemberIds: assembled.createdBots.map((b) => b.id),
        manualCollaborationGroupId: manualCreated.id,
        playbookVerified: true,
        privateMemoryIsolated: true,
        exportedCards: exported.bots.length + exported.groups.length,
        capturedGroupId: capturedGroup.id,
      });
      console.log('B4_WEB_READY');
    })().catch(async (error) => {
      await report('fixture-error', { error: error.stack ?? String(error) });
      console.error('B4_WEB_FAILED', error.message);
    });

    return async () => {
      for (const off of cleanup.reverse()) off();
      await run;
    };
  }, 'bot-town acceptance');
}
