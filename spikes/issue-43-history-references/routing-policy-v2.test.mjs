import assert from 'node:assert/strict';
import test from 'node:test';
import { groupRoutingObservationConfig, observeGroupRouting } from '../../packages/dsh-bot/lib/host/groups/routing-observation.js';
import { improvedRoutingPolicy } from './routing-policy-v2.mjs';
import { routingPolicy } from './routing-fixture.mjs';

function select(text, ids, policy = improvedRoutingPolicy, overrides = {}) {
  const roles = { review: '审阅员', 'review-peer': '审阅员', 'review-backup': '审阅员', writer: '写作员', research: '研究员' };
  const members = ids.map((id, order) => ({ id, order, enabled: true, bot: { botId: id, botCreatedAt: 1 } }));
  const group = { memberRoles: members.map(m => ({ bot: m.bot, role: roles[m.id] })) };
  const records = new Map(ids.map(id => [id, { id, createdAt: 1, tools: { deny: [] } }]));
  const routing = { selectedMemberIds: [], strategy: 'fallback', reason: 'no-match', ...overrides };
  return observeGroupRouting(groupRoutingObservationConfig(policy), group, members, records, new Set(ids), routing, text, false);
}

test('a positive paraphrase requires both an action and an object; negation removes it', () => {
  const ids = ['review', 'writer'];
  assert.deepEqual(select('请核实这篇文章的发表时间。', ids).recommendedMemberIds, ['review']);
  assert.deepEqual(select('请把发表时间过一遍。', ids).recommendedMemberIds, ['review']);
  assert.deepEqual(select('先别核实发表时间，请起草文稿。', ids).recommendedMemberIds, ['writer']);
  assert.deepEqual(select('请核实。文稿里出现了发表时间。', ids).recommendedMemberIds, []);
  assert.deepEqual(select('出版日期是什么颜色？', ids).recommendedMemberIds, []);
});

test('resolve only ties with declared interchangeability and equivalent evidence', () => {
  const ids = ['review-peer', 'review'];
  assert.equal(select('复核证据', ids).reason, 'interchangeable-members');
  assert.deepEqual(select('复核证据', ids).recommendedMemberIds, ['review-peer']);
  assert.equal(select('复核证据', ids, routingPolicy).reason, 'close-scores');
  const different = { ...improvedRoutingPolicy, members: improvedRoutingPolicy.members.map(m =>
    m.botId === 'review-peer' ? { ...m, history: [{ step: 'review', accepted: 2, passed: 1 }] } : m) };
  assert.equal(select('复核证据', ids, different).reason, 'close-scores');
});

test('explicit recipient and the first requested step retain precedence', () => {
  const ids = ['review', 'writer', 'research'];
  assert.deepEqual(select('请先搜寻文献，然后撰写报告。', ids).recommendedMemberIds, ['research']);
  assert.deepEqual(select('撰写报告', ids, improvedRoutingPolicy,
    { strategy: 'explicit', reason: 'mention', selectedMemberIds: ['review'] }).recommendedMemberIds, ['review']);
  assert.equal(select('请核实来源，同时起草文稿。', ids).status, 'needs-confirmation');
});
