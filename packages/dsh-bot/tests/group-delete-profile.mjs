import '../../../scripts/deepening/network-guard.mjs';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { basename, dirname, join, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Peer } from '@deepseek-ai/dsh-client-connection';
import { LlmAdapter } from '@deepseek-ai/dsh-llm';

export const inject = ['loader', 'agents', 'sessions', 'sessionPersistence', 'sessionController', 'sessionQuery',
  'workspaceRegistry', 'dshBots', 'typertGateway', 'llm'];

const contentHash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const groupKey = g => ({ groupId: g.id, groupCreatedAt: g.createdAt });
const fileHash = async path => {
  assert.equal(await realpath(path), path);
  const bytes = await readFile(path);
  assert.ok(bytes.length);
  return { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
};

async function checkNative(ctx, id, present, signal) {
  const stat = await ctx.sessionPersistence.stat(id, { signal });
  assert.equal(stat?.header.id, present ? id : undefined);
  assert.equal((await ctx.sessionPersistence.list({ signal })).some(s => s.header.id === id), present);
  assert.equal((await ctx.sessionQuery.listSessions(signal)).some(s => s.header.id === id), present);
  assert.equal((await ctx.sessionController.list({}, signal)).items.some(s => s.sessionId === id), present);
  assert.equal(ctx.workspaceRegistry.list().some(w => w.sessionIds.includes(id)), present);
  assert.ok(!ctx.workspaceRegistry.archivedSessionIds.includes(id));
  if (!present) {
    assert.equal(ctx.sessions.get(id), undefined);
    assert.equal(ctx.agents.get(id), undefined);
    assert.ok(!ctx.workspaceRegistry.pinnedSessionIds.includes(id));
  }
  return stat;
}

async function checkRecovery(home, saved) {
  await assert.rejects(realpath(saved.path), { code: 'ENOENT' });
  const root = join(home, 'dsh-bot-session-recovery');
  const dirs = await readdir(root);
  assert.equal(dirs.length, 1);
  assert.match(dirs[0], /^[a-f0-9]{64}$/);
  const file = join(root, dirs[0], saved.root, basename(saved.path));
  assert.deepEqual(await fileHash(file), saved.file);
}

async function run(ctx, outputDir, signal) {
  const home = join(outputDir, 'home');
  assert.equal(process.env.DSH_HOME, home);
  assert.equal(await realpath(home), home);
  await ctx.loader.await();
  assert.deepEqual(ctx.llm.listProviders(), []);
  await ctx.dshBots.waitUntilReady();
  while (!ctx.get('dshBotGroups')) await delay(25, undefined, { signal });
  const groups = ctx.get('dshBotGroups');
  const gate = Promise.withResolvers();
  const calls = [];
  const answer = 'Public group reply in the deletion test';
  class Fixture extends LlmAdapter {
    async listModels(provider) { return [{ provider, id: 'fixture', name: 'Local fixture' }]; }
    async *stream({ sessionId }) {
      calls.push(sessionId);
      await gate.promise;
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'text-delta', index: 0, text: answer };
      yield { type: 'block-end', index: 0, block: { type: 'text', text: answer } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  }
  const release = ctx.llm.registerAdapter(['dp-loopback'], new Fixture());
  const archiveWrites = [];
  let pinObserved = false;
  const off = ctx.on('domain/changed', change => {
    if (change.domain !== 'workspace' || change.table !== '' || change.operation !== 'put') return;
    if (change.value.archivedSessionIds.length) archiveWrites.push([...change.value.archivedSessionIds]);
    if (change.value.pinnedSessionIds.length === 2) pinObserved = true;
  }, { global: true });
  const owner = new Peer(ctx, { principal: { kind: 'owner' }, interactions: 'none' });
  const guest = new Peer(ctx, { principal: { kind: 'fixture-guest' }, interactions: 'none' });
  const remove = (peer, group, expectedRevision) => ctx.typertGateway.invoke({
    namespace: 'dshBot.groups', method: 'deleteGroup', args: { group, expectedRevision }, peer, signal,
  });
  const savedPath = join(outputDir, 'identities.json');
  const retained = existsSync(join(outputDir, 'expect-retained'));
  const logHash = async (id, count) => {
    const handle = await ctx.sessionPersistence.open(id, 'read');
    try {
      const { events } = await handle.read(0, count);
      assert.ok(events.length > 0);
      return { count: events.length, hash: contentHash(events) };
    } finally { await handle.close(); }
  };
  const memories = async ids => Promise.all(ids.map(async id => {
    const entries = await ctx.dshBots.memoryFor(id).list();
    assert.ok(entries.some(entry => entry.content === `Fixture private memory for ${id}`));
    assert.ok(!entries.some(entry => ids.some(other => other !== id && entry.content === `Fixture private memory for ${other}`)));
    return contentHash(entries);
  }));
  try {
    let saved = await readFile(savedPath, 'utf8').then(JSON.parse).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    const cold = Boolean(saved);
    assert.deepEqual(ctx.workspaceRegistry.archivedSessionIds, []);
    if (!saved) {
      const members = [];
      for (const id of ['delete-fixture-a', 'delete-fixture-b']) {
        const bot = await ctx.dshBots.create({ id, name: id, template: 'minimal', memory: { enabled: true, injectLimit: 0 } });
        await ctx.dshBots.memoryFor(id).save({ content: `Fixture private memory for ${id}` });
        members.push({ botId: id, botCreatedAt: bot.createdAt });
      }
      const input = { operationId: randomUUID(), name: 'Same name', mode: 'natural', members, historyConfirmed: true };
      const target = await groups.create(input);
      const survivor = await groups.create({ ...input, operationId: randomUUID() });
      const key = groupKey(target);
      const ids = members.map(member => member.botId);
      const view = await groups.view(key);
      const turn = await groups.send(key, { operationId: randomUUID(), text: 'A public fixture question',
        memberIds: [view.members[0].id], expectedMembershipRevision: view.group.membershipRevision });
      while (!calls.length) await delay(25, undefined, { signal });
      await assert.rejects(remove(owner, key, (await groups.view(key)).group.revision));
      gate.resolve();
      let finished;
      for (let attempt = 0; attempt < 400; attempt++) {
        finished = await groups.view(key);
        if (finished.turns.some(item => item.id === turn.id && item.state === 'idle') && !groups.lifecycle().workers) break;
        await delay(50, undefined, { signal });
      }
      // In protocol 2 the turn becomes idle and its individual delivery completes.
      const settled = finished.turns.find(item => item.id === turn.id);
      assert.equal(settled.protocol, 2);
      assert.equal(settled.state, 'idle');
      assert.equal(groups.lifecycle().workers, 0);
      const deliveries = finished.deliveries.filter(item => item.turnId === turn.id);
      assert.equal(deliveries.length, 1);
      const [delivery] = deliveries;
      assert.equal(delivery.state, 'completed');
      assert.equal(delivery.stopReason, 'completed');
      assert.equal(delivery.memberId, view.members[0].id);
      assert.deepEqual(calls, [delivery.childSessionId]);
      const reply = finished.messages.find(item => item.turnId === turn.id && item.id === delivery.outputMessageId);
      assert.equal(reply.authorKind, 'bot');
      assert.deepEqual(reply.speaker.bot, members[0]);
      assert.equal(reply.text, answer, 'The public reply reached the original group');
      const revision = finished.group.revision;
      const privateSessions = [];
      for (const member of members) privateSessions.push((await ctx.dshBots.openConversationExact(member)).sessionId);
      const root = target.rootSessionId;
      assert.ok(await ctx.sessions.flush(ctx.agents.get(root).session));
      const { location } = await checkNative(ctx, root, true, signal);
      if (retained) assert.equal(location, undefined);
      else {
        assert.equal(location?.kind, 'jsonl');
        assert.ok(location.path.startsWith(join(home, 'sessions') + sep));
        assert.equal(basename(dirname(location.path)), root);
      }
      saved = { key, root, revision, privateSessions, survivor: groupKey(survivor),
        ...(retained ? { messages: contentHash(finished.messages) } : { path: location.path, file: await fileHash(location.path) }),
        survivorLog: await logHash(survivor.rootSessionId),
        privateLogs: await Promise.all(privateSessions.map(id => logHash(id))),
        survivorRoot: survivor.rootSessionId, input, ids, memories: await memories(ids), originalLog: await logHash(target.rootSessionId) };
      await assert.rejects(remove(guest, key, revision));
      await assert.rejects(remove(owner, { ...key, groupCreatedAt: key.groupCreatedAt + 1 }, revision));
      await assert.rejects(remove(owner, key, revision + 1));
      assert.equal((await groups.view(key)).group.revision, revision);
      assert.ok(!ctx.workspaceRegistry.archivedSessionIds.includes(target.rootSessionId));
      await ctx.workspaceRegistry.pinSession(survivor.rootSessionId);
      await ctx.workspaceRegistry.pinSession(target.rootSessionId);
      assert.ok(ctx.workspaceRegistry.pinnedSessionIds.includes(target.rootSessionId));
      assert.ok(pinObserved, 'The workspace listener observed the pin transaction');
      assert.deepEqual(await logHash(root, saved.originalLog.count), saved.originalLog);
      if (!retained) {
        assert.equal(await remove(owner, key, revision), true);
        await checkNative(ctx, root, false, signal);
      }
      await writeFile(savedPath, JSON.stringify(saved));
    }
    if (retained) {
      // Never infer the on-disk path from the ID on older hosts. Exercise the
      // actual owner Remote before and after restart, then verify both groups.
      const before = await checkNative(ctx, saved.root, true, signal);
      assert.equal(before.location, undefined);
      await assert.rejects(remove(owner, saved.key, saved.revision), /recovery-needed/);
      const current = await groups.view(saved.key);
      assert.equal(current.group.rootSessionId, saved.root);
      assert.equal(current.group.revision, saved.revision);
      assert.equal(current.group.state, 'ready');
      assert.equal(contentHash(current.messages), saved.messages);
      assert.equal((await groups.list()).length, 2);
      await checkNative(ctx, saved.root, true, signal);
      assert.ok(ctx.workspaceRegistry.pinnedSessionIds.includes(saved.root));
      assert.deepEqual(await logHash(saved.root, saved.originalLog.count), saved.originalLog);
      await assert.rejects(realpath(join(home, 'dsh-bot-session-recovery')), { code: 'ENOENT' });
    } else {
      await checkNative(ctx, saved.root, false, signal);
      await checkRecovery(home, saved);
      assert.deepEqual((await groups.list()).map(row => groupKey(row.group)), [saved.survivor]);
      await assert.rejects(groups.view(saved.key));
      assert.equal(await remove(owner, saved.key, saved.revision), true);
      await assert.rejects(groups.create(saved.input));
      await checkNative(ctx, saved.root, false, signal);
      await checkRecovery(home, saved);
    }
    const survivor = (await groups.view(saved.survivor)).group;
    assert.equal(survivor.rootSessionId, saved.survivorRoot);
    assert.equal(survivor.name, saved.input.name);
    assert.equal(survivor.state, 'ready');
    await checkNative(ctx, saved.survivorRoot, true, signal);
    assert.ok(ctx.workspaceRegistry.pinnedSessionIds.includes(saved.survivorRoot));
    assert.deepEqual(await logHash(saved.survivorRoot, saved.survivorLog.count), saved.survivorLog);
    assert.deepEqual(await memories(saved.ids), saved.memories);
    for (const [index, member] of saved.input.members.entries()) {
      await checkNative(ctx, saved.privateSessions[index], true, signal);
      assert.deepEqual(await logHash(saved.privateSessions[index], saved.privateLogs[index].count), saved.privateLogs[index]);
      const { sessionId } = await ctx.dshBots.openConversationExact(member);
      assert.equal(sessionId, saved.privateSessions[index]);
      assert.ok(!ctx.workspaceRegistry.archivedSessionIds.includes(sessionId));
    }
    assert.deepEqual(ctx.workspaceRegistry.archivedSessionIds, []);
    assert.deepEqual(archiveWrites, []);
    assert.equal(calls.length, cold ? 0 : 1);
    await writeFile(join(outputDir, cold ? 'cold-result.json' : 'result.json'), JSON.stringify({
      status: 'PASS', cold, originalNativeLogEvents: saved.originalLog.count, privateMemoryStoresVerified: saved.ids.length,
      survivingSameNameGroup: true, archiveWrites, syntheticRequests: calls.length,
      ...(retained
        ? { rootRemoved: false, retainedReason: 'missing-location', originalMessagesVerified: true }
        : { rootRemoved: true, recovery: saved.file, deletedGroupCreateReplayBlocked: true }),
    }, null, 2));
  } finally { gate.resolve(); off(); await release(); await Promise.all([owner.dispose(), guest.dispose()]); }
}

export function apply(ctx, { outputDir }) {
  ctx.effect(() => {
    const controller = new AbortController();
    const task = run(ctx, outputDir, controller.signal).then(() => console.log('B4_WEB_READY')).catch(async error => {
      await writeFile(join(outputDir, 'error.txt'), String(error.stack ?? error));
      console.log('B4_WEB_FAILED');
    });
    return async () => { controller.abort(); await task; };
  });
}
