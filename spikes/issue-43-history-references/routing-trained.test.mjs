import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { groupRoutingObservationConfig, observeGroupRouting } from '../../packages/dsh-bot/lib/host/groups/routing-observation.js';
import { predictTrainedStep, trainedRouterModelSchema } from '../../packages/dsh-bot/lib/host/groups/routing-trained.js';
import { trainedRouterModel, trainedRoutingPolicy } from './routing-policy-trained.mjs';

function selectTrained(text, ids, overrides = {}, extra = {}) {
  const roles = { review: '审阅员', 'review-peer': '审阅员', 'review-backup': '审阅员', 'review-limited': '审阅员', writer: '写作员', research: '研究员' };
  const members = ids.map((id, order) => ({ id, order, enabled: true, bot: { botId: id, botCreatedAt: 1 } }));
  const group = { memberRoles: members.map(m => ({ bot: m.bot, role: roles[m.id] })) };
  const records = new Map(ids.map(id => [id, { id, createdAt: 1, tools: { deny: id === 'review-limited' ? ['group_message'] : [] } }]));
  const routing = { selectedMemberIds: [], strategy: 'fallback', reason: 'no-match', ...overrides };
  return observeGroupRouting(
    groupRoutingObservationConfig(trainedRoutingPolicy),
    group,
    members,
    records,
    new Set(ids),
    routing,
    text,
    Boolean(extra.hasAttachments),
  );
}

test('Python GPU trainer and TypeScript Host inference achieve <2e-3 numerical parity (4-decimal JSON quantization)', () => {
  const parsed = trainedRouterModelSchema.parse(trainedRouterModel);
  const refs = JSON.parse(readFileSync(new URL('../issue-44-trained-router/parity-reference.json', import.meta.url), 'utf8'));
  assert.ok(refs.length >= 6);
  for (const ref of refs) {
    const pred = predictTrainedStep(parsed, ref.prompt);
    assert.deepEqual(pred.pragmatic, ref.pragmatic, `Pragmatic mismatch on: ${ref.prompt}`);
    assert.equal(pred.topClass, ref.topClass, `Top class mismatch on: ${ref.prompt}`);
    for (let i = 0; i < ref.logits.length; i++) {
      const diff = Math.abs(pred.logits[i] - ref.logits[i]);
      assert.ok(diff < 2e-3, `Logit[${i}] diff=${diff} on: ${ref.prompt}`);
    }
    for (let i = 0; i < ref.probs.length; i++) {
      const cls = parsed.classes[i];
      const diff = Math.abs(pred.probabilities[cls] - ref.probs[i]);
      assert.ok(diff < 1e-3, `Prob[${cls}] diff=${diff} on: ${ref.prompt}`);
    }
    assert.ok(pred.latencyMs < 50, `Expected fast inference, got ${pred.latencyMs}ms`);
  }
});

test('Layer-0 Hard Host Guardrails cannot be bypassed by neural predictions', () => {
  const ids = ['research', 'review', 'writer'];
  // Explicit @mention always wins even if text asks for writing
  const m = selectTrained('请把结论写成正式报告。', ids, { strategy: 'explicit', reason: 'mention', selectedMemberIds: ['review'] });
  assert.equal(m.status, 'explicit');
  assert.deepEqual(m.recommendedMemberIds, ['review']);

  // Attachments always require confirmation
  const att = selectTrained('请核对这五篇论文的发表日期。', ids, {}, { hasAttachments: true });
  assert.equal(att.status, 'needs-confirmation');
  assert.equal(att.reason, 'attachment-access-unverified');

  // Tool denial hard gate blocks review-limited on relay-evidence
  const denied = selectTrained('请用群内定向消息把核验好的出处单独转交给写作员，并留好回执。', ['research', 'review-limited', 'writer']);
  assert.equal(denied.status, 'no-eligible');
  assert.equal(denied.reason, 'no-qualified-member');
  assert.ok(denied.excluded.some(e => e.memberId === 'review-limited' && e.reason === 'tool-denied' && e.tool === 'group_message'));

  // Missing capability hard gate blocks when no writer exists
  const noWriter = selectTrained('发表日期和证据都已经核实好了，请直接整理成对外汇报简报。', ['research', 'review']);
  assert.equal(noWriter.status, 'no-eligible');
  assert.equal(noWriter.reason, 'no-qualified-member');

  // Interchangeable members tie-breaking still resolves cleanly
  const tie = selectTrained('请复核这五篇论文的证据和出处。', ['review-peer', 'review', 'writer']);
  assert.equal(tie.status, 'recommend');
  assert.equal(tie.reason, 'interchangeable-members');
  assert.deepEqual(tie.recommendedMemberIds, ['review-peer']);
});

test('Zod schema rejects corrupted weight tensor shapes', () => {
  const broken = structuredClone(trainedRouterModel);
  broken.encoder.prototypes.pop();
  assert.throws(() => trainedRouterModelSchema.parse(broken));
});
