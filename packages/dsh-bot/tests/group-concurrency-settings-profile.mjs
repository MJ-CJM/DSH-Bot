// Isolated web Host fixture: a synthetic in-process model whose streams stay open until released.
// No credentials, no network model calls. Two six-member groups: one gets its own limit from the UI, one keeps the default.
// Once the browser asks, the Host sends a change push every 2 ms until the end, faster than one groups.view round trip,
// as running members do on the desktop (#79): every UI check after that must still show current values.
import '../../../scripts/deepening/network-guard.mjs';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { LlmAdapter } from '@deepseek-ai/dsh-llm';

export const name = 'group-concurrency-settings-fixture';
export const inject = ['loader', 'dshBots', 'dshBotGroups', 'llm'];

class HoldingAdapter extends LlmAdapter {
  calls = []; active = new Set(); maxActive = 0;
  async listModels(provider) { return [{ provider, id: 'fixture', name: 'Synthetic concurrency fixture' }]; }
  async *stream(options) {
    const call = { sessionId: options.sessionId, startedAt: Date.now() };
    this.calls.push(call); this.active.add(call); this.maxActive = Math.max(this.maxActive, this.active.size);
    try {
      await new Promise(resolve => {
        call.release = resolve;
        options.signal?.addEventListener('abort', resolve, { once: true });
      });
      options.signal?.throwIfAborted();
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'text-delta', index: 0, text: 'Synthetic reply' };
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Synthetic reply' } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    } finally { call.endedAt = Date.now(); this.active.delete(call); }
  }
}

export function apply(ctx, config) {
  ctx.effect(() => {
    const adapter = new HoldingAdapter(), lifetime = new AbortController(), checks = [];
    const off = ctx.llm.registerAdapter(['dp-loopback'], adapter);
    const save = (file, value) => writeFile(join(config.outputDir, `${file}.json`), JSON.stringify(value, null, 2));
    const wait = async (check, label, ms = 60000) => {
      const until = Date.now() + ms;
      for (;;) {
        lifetime.signal.throwIfAborted();
        const value = await check(); if (value) return value;
        if (Date.now() > until) throw new Error(`Timed out: ${label}`);
        await delay(20, undefined, { signal: lifetime.signal });
      }
    };
    const ok = (label, value) => { assert.ok(value, label); checks.push(label); };
    const releaseAll = () => { for (const call of adapter.active) call.release?.(); };
    let burst, pushes = 0;
    const stopBurst = () => { clearInterval(burst); burst = undefined; };
    const burstWhenAsked = () => wait(async () => (await readFile(join(config.outputDir, 'push-burst.json'), 'utf8').catch(() => '')) !== '',
      'browser asks for a push burst', 240000).then(async () => {
      burst = setInterval(() => { pushes++; ctx.dshBots.invalidate(); }, 2);
      await save('push-burst-on', { intervalMs: 2, at: Date.now() });
    }).catch(() => {});
    let phase = 'startup';
    const run = (async () => {
      await ctx.loader.await(); await ctx.dshBots.waitUntilReady();
      const groups = ctx.dshBotGroups;
      const makeGroup = async (prefix, name) => {
        const bots = [];
        for (let index = 1; index <= 6; index++) bots.push(await ctx.dshBots.create({
          id: `${prefix}-${index}`, name: `${name} ${index}`, template: 'minimal', model: { provider: 'dp-loopback', model: 'fixture' },
        }));
        const group = await groups.create({ operationId: `concurrency:${prefix}`, name, mode: 'natural',
          members: bots.map(bot => ({ botId: bot.id, botCreatedAt: bot.createdAt })), historyConfirmed: true });
        const key = { groupId: group.id, groupCreatedAt: group.createdAt };
        return { group, key, members: (await groups.view(key)).members };
      };
      const own = await makeGroup('own', '自设并发 Own limit'), plain = await makeGroup('plain', '默认并发 Default limit');
      ok('two six-member groups', own.members.length === 6 && plain.members.length === 6);
      ok('neither group has its own value yet', own.group.concurrentMembers === undefined && plain.group.concurrentMembers === undefined);
      ok('plugin default is 4', ctx.dshBots.config.groupConcurrentMembers === 4);
      await save('groups', { own: { ...own.key, name: own.group.name }, plain: { ...plain.key, name: plain.group.name } });
      const send = (target, operationId) => groups.send(target.key, { operationId, text: operationId,
        memberIds: target.members.map(m => m.id), expectedMembershipRevision: 1 });
      const states = async (target, turnId) => (await groups.view(target.key)).deliveries
        .filter(d => d.turnId === turnId && !d.requestDigest).map(d => d.state);
      const count = (rows, state) => rows.filter(s => s === state).length;
      const settled = (target, turnId) => wait(async () => {
        const turn = (await groups.view(target.key)).turns.find(row => row.id === turnId);
        return turn && !['accepted', 'running'].includes(turn.state) && turn;
      }, `turn ${turnId} settles`);
      const ownValue = async () => (await groups.view(own.key)).group.concurrentMembers;
      console.log('B4_WEB_READY');

      phase = 'wave-default';
      const first = await send(own, 'OWN_BEFORE');
      await wait(() => adapter.active.size === 4, 'four streams');
      await delay(800); // Stable window: members five and six must still be queued.
      const before = await states(own, first.id);
      ok('before the change: four members run, five and six are pending', adapter.active.size === 4 && count(before, 'running') === 4 && count(before, 'pending') === 2);
      await save('wave-default', { active: adapter.active.size, deliveryStates: before });
      void burstWhenAsked();

      phase = 'await-ui-change';
      const changedAt = await wait(async () => await ownValue() === 6 && Date.now(), 'UI saves 6 for the first group', 240000);
      await wait(() => adapter.active.size === 6, 'queued members start after the save', 15000);
      const hot = await states(own, first.id);
      ok('members five and six start right after the save, before any release', count(hot, 'running') === 6 && adapter.calls.slice(0, 4).every(call => !call.endedAt));
      await save('hot-admit', { active: adapter.active.size, admittedAfterSaveMs: adapter.calls.slice(4, 6).map(call => call.startedAt - changedAt), deliveryStates: hot });
      releaseAll(); ok('first task finishes', (await settled(own, first.id)).state === 'idle');

      phase = 'two-groups';
      const callsBefore = adapter.calls.length;
      const ownTurn = await send(own, 'OWN_SIX'), plainTurn = await send(plain, 'PLAIN_DEFAULT');
      await wait(() => adapter.active.size === 10, 'six plus four streams');
      await delay(800);
      const ownStates = await states(own, ownTurn.id), plainStates = await states(plain, plainTurn.id);
      ok('the group set to 6 runs all six members together', count(ownStates, 'running') === 6);
      ok('the group without a value still runs 4 at a time', count(plainStates, 'running') === 4 && count(plainStates, 'pending') === 2);
      ok('no other streams started', adapter.calls.length - callsBefore === 10 && adapter.active.size === 10);
      await save('two-groups', { active: adapter.active.size, own: ownStates, plain: plainStates });
      releaseAll();
      await wait(() => adapter.active.size === 2, 'pending default-group members start as slots free');
      releaseAll();
      ok('both tasks finish', (await settled(own, ownTurn.id)).state === 'idle' && (await settled(plain, plainTurn.id)).state === 'idle');

      phase = 'await-clear';
      await save('ready-to-clear', { at: Date.now() });
      await wait(async () => await ownValue() === undefined, 'UI clears the value back to the default', 120000);
      ok('the cleared group record has no value of its own', !Object.hasOwn((await groups.view(own.key)).group, 'concurrentMembers'));
      ok('group roots never call the model', adapter.calls.every(call => call.sessionId !== own.group.rootSessionId && call.sessionId !== plain.group.rootSessionId));
      ok('the Host kept pushing changes through the UI checks', burst !== undefined && pushes > 1000);
      stopBurst();
      await save('result', { status: 'PASS', checks, modelRequests: adapter.calls.length, maxActive: adapter.maxActive, realModelRequests: 0, pushes });
      console.log('GROUP_CONCURRENCY_SETTINGS_DONE');
    })().catch(async error => {
      stopBurst();
      await save('result', { status: 'FAIL', phase, error: String(error), stack: error?.stack, checks, calls: adapter.calls.length, pushes });
      console.log(phase === 'startup' ? 'B4_WEB_FAILED' : 'GROUP_CONCURRENCY_SETTINGS_FAILED');
    });
    return async () => { lifetime.abort(); stopBurst(); releaseAll(); await run; off(); };
  }, 'dsh-bot: group concurrency settings fixture');
}
