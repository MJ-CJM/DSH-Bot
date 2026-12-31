// Read the closed fixture's durable tables and native archives independently
// from the client. No simulated platform acknowledgements count as UI proof.
import assert from 'node:assert/strict';
import { readFile, glob } from 'node:fs/promises';
import { join } from 'node:path';
import { zstdDecompressSync } from 'node:zlib';

export const json = async file => JSON.parse(await readFile(file, 'utf8'));
export const tables = async (dir, name) => (await json(join(dir, 'storage', `${name}.json`))).tables;

export async function verifyChannelGroupLogs({ dir, journal, checks, resume, capacity, linkedMembers = false }) {
  const { participants, group, other } = await json(join(dir, 'journey.json'));
  const [primary, peer] = participants;
  if (linkedMembers) assert.ok(capacity && resume);
  const full = capacity ? await json(join(dir, 'capacity.json')) : undefined;
  if (full) participants.push(...full.additions);
  const storage = await tables(dir, 'dsh_bot_groups');
  const turns = Object.values(storage.turns);
  const deliveries = Object.values(storage.deliveries);
  assert.equal(turns.length, linkedMembers ? 11 : capacity ? 9 : resume ? 8 : 7);
  assert.equal(turns.filter(v => v.state === 'cancelled').length, 1);
  assert.equal(turns.filter(v => v.state === 'idle').length, turns.length - 1);
  assert.equal(deliveries.length, linkedMembers ? 32 : capacity ? 28 : resume ? 12 : 11);
  assert.equal(deliveries.filter(d => d.codex).length, linkedMembers ? 7 : capacity ? 6 : resume ? 5 : 4);
  assert.equal(deliveries.filter(d => d.state === 'cancelled').length, 2);
  assert.ok(deliveries.every(d => ['completed','cancelled'].includes(d.state)));
  assert.equal(new Set(deliveries.map(d => d.id)).size, deliveries.length);
  const native = journal.filter(r => r.native);
  assert.equal(native.length, linkedMembers ? 26 : capacity ? 23 : 8);
  if (full) {
    const batch = deliveries.filter(r => r.turnId === full.turnId);
    assert.equal(batch.length, 16);
    assert.equal(new Set(batch.map(r => r.bot.botId)).size, 16);
    assert.ok(batch.every(r => r.state === 'completed' && r.bot.botId !== full.additions.at(-1).botId));
    assert.equal(native.filter(r => r.key === 'JA-FULL').length, 15);
  }
  assert.equal(native.filter(r => r.session === primary.sessionId && r.key === 'JA-LOCAL').length, 1);
  assert.equal(journal.filter(r => r.interrupted).length, 2);
  assert.deepEqual(new Set(native.filter(r => r.key === 'JA-HOLD').map(r => r.session)),
    new Set(journal.filter(r => r.interrupted).map(r => r.interrupted)));
  for (const d of deliveries.filter(d => !d.codex)) assert.ok(native.some(r => d.childSessionId === r.session));
  const channels = await tables(dir, 'dsh_bot_feishu');
  const messages = Object.values(channels.messages);
  const bySession = new Map([[primary.sessionId, []]]);
  if (linkedMembers) bySession.set(peer.sessionId, []);
  assert.equal(messages.length, linkedMembers ? 9 : resume ? 5 : 4);
  assert.equal(Object.keys(channels.timeline).length, messages.length);
  for (const m of messages) {
    assert.equal(m.state, 'done');
    assert.equal(m.delivery, 'sent');
    const bot = participants.find(p => p.botId === m.bot.botId && p.botCreatedAt === m.bot.botCreatedAt);
    assert.ok(bot && bySession.has(bot.sessionId));
    assert.deepEqual(channels.timeline[m.key], { main: bot.sessionId, bot: m.bot, generation: m.generation });
    bySession.get(bot.sessionId).push(m);
  }
  assert.equal(bySession.get(primary.sessionId).length, linkedMembers ? 6 : resume ? 5 : 4);
  for (const rows of bySession.values()) {
    assert.equal(rows.filter(v => v.desktop).length, 1);
    assert.equal(new Set(rows.map(v => v.generation)).size, 1);
  }
  if (linkedMembers) {
    const a = bySession.get(primary.sessionId);
    const b = bySession.get(peer.sessionId);
    assert.equal(b.length, 3);
    assert.notEqual(a[0].generation, b[0].generation);
    assert.notEqual(a[0].event.botId, b[0].event.botId);
    const inbound = b.filter(r => !r.desktop);
    assert.deepEqual(inbound.map(v => v.event.conversation.kind).sort(), ['dm', 'group']);
    for (const row of inbound) {
      const twin = a.filter(v => !v.desktop && v.event.messageId === row.event.messageId);
      assert.equal(twin.length, 1);
      assert.deepEqual(twin[0].event.reply, row.event.reply);
      assert.notEqual(twin[0].key, row.key);
    }
    assert.equal(native.filter(r => r.key === 'JA-NATIVE').length, 1);
    assert.equal(native.filter(r => r.key === 'JA-LINKED').length, 2);
    checks.push('same-ids-distinct-generations-timelines-and-exact-peer-markers');
  }
  const model = journal.filter(r => r.plan !== undefined);
  assert.equal(model.length, linkedMembers ? 11 : resume ? 7 : 6);
  assert.equal(model.filter(r => r.actor === primary.name).length, linkedMembers ? 8 : model.length);
  assert.deepEqual(model.filter(r => r.actor === peer.name).map(r => r.history), linkedMembers ? [0, 0, 1] : []);
  assert.ok(model.every(r => r.tools === 0));
  let redacted = 0, timelines = 0, rooms = 0, initialized = 0;
  for await (const file of glob(join(dir, 'sessions', '*', '*', 'session*.zstd'))) {
    const id = file.split('/').at(-2);
    const raw = zstdDecompressSync(await readFile(file)).toString();
    assert.doesNotMatch(raw, /河流私信|河流话题|河流接话|鸢尾话题|点名另一位|来自飞书的接话|来自客户端的接话|未点名|未经配对的群成员|请整理回归清单|退出后不可访问|DSH-[A-F0-9]{12}/);
    if (participants.some(p => p.sessionId === id)) {
      const events = raw.trim().split('\n').map(s => JSON.parse(s));
      const starts = events.filter(e => e.type === 'agent/inbox/spliced' &&
        e.data.inserted.some(m => m.source.kind === 'dsh-bot-main-setup'));
      assert.equal(starts.length, 1);
      const first = events.findIndex(e => e.type === 'turn/start');
      const end = events.findIndex(e => e.type === 'turn/end');
      assert.ok(first >= 0 && end > first);
      const empty = events.slice(0, bySession.has(id) ? end : undefined);
      assert.ok(!empty.some(e => /^(?:user\/message|assistant\/message|tool\/|step\/start)/.test(e.type)));
      if (!bySession.has(id)) assert.equal(events.filter(e => e.type === 'turn/start').length, 1);
      initialized++;
    }
    if (id.startsWith('msg-')) {
      assert.match(raw, /External request\. Content is kept in the Messaging channel/);
      assert.doesNotMatch(raw, /JA-[A-Z]+|CODEXONLY|DSHONLY/);
      redacted++;
    }
    if (raw.includes('dsh-bot-channel-turn:')) {
      timelines++;
      assert.ok(bySession.has(id));
      if (id === primary.sessionId) assert.match(raw, /JA-LOCAL/);
      else assert.doesNotMatch(raw, /JA-LOCAL|CODEXONLY|DSHONLY/);
      assert.doesNotMatch(raw, /GROUPONLY|JA-PAIR|JA-SECOND|JA-HOLD/);
      const events = raw.trim().split('\n').map(s => JSON.parse(s));
      const markers = events.filter(e => e.type === 'command/done' && e.data.text?.startsWith('dsh-bot-channel-turn:'));
      assert.deepEqual(markers.map(e => e.data.text).sort(),
        bySession.get(id).map(row => `dsh-bot-channel-turn:${row.key}`).sort());
    }
    if (id === full?.crew.session) {
      assert.match(raw, /JA-FULL/);
      assert.doesNotMatch(raw, /DSHONLY|CODEXONLY|JA-IRIS|JA-SECOND|JA-ALL/);
    }
    if (id === group.session || id === other.session) {
      rooms++;
      assert.doesNotMatch(raw, /CODEXONLY|DSHONLY|TURN_RECEIPT undefined|PASSED JA-HOLD/);
      assert.match(raw, id === group.session ? /PASSED JA-NEXT/ : /TURN_RECEIPT JA-SECOND/);
      assert.doesNotMatch(raw, id === group.session ? /JA-SECOND/ : /JA-PAIR|JA-IRIS|JA-ALL/);
    }
  }
  assert.equal(initialized, participants.length);
  assert.deepEqual({ redacted, timelines, rooms }, { redacted: model.length, timelines: bySession.size, rooms: 2 });
  for (const room of [group, other]) {
    const cwd = storage.groups[room.id].cwd;
    const requests = await readFile(join(cwd, 'turns.txt'), 'utf8');
    assert.doesNotMatch(requests, /CODEXONLY|DSHONLY|来自飞书|退出后不可访问|河流私信|河流话题|河流接话|鸢尾话题|点名另一位/);
    assert.doesNotMatch(requests, room === group ? /JA-SECOND/ : /JA-IRIS|JA-ALL|JA-PAIR/);
  }
  checks.push('verified-identity-grants-counts-local-and-channel-archives-redaction');
  if (!resume) checks.push('journey-ready-for-restart');
  return {
    mains: initialized,
    groups: Object.keys(storage.groups).length,
    groupTurns: turns.length,
    deliveries: deliveries.length,
    completed: deliveries.filter(d => d.state === 'completed').length,
    cancelled: deliveries.filter(d => d.state === 'cancelled').length,
    groupCodex: deliveries.filter(d => d.codex).length,
    nativeRequests: native.length,
    channelMessages: messages.length,
    channelRequests: model.length,
    ...(linkedMembers && { linkedMembers: bySession.size }),
    redactedSessions: redacted,
    ...(full && { peak: full.peak, fullGroupSize: full.crew.members.length }),
  };
}
