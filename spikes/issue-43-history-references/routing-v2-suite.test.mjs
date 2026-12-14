import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { groupRoutingObservationConfig, observeGroupRouting } from '../../packages/dsh-bot/lib/host/groups/routing-observation.js';
import { progressRoutingConfigSchema, routeGroupProgress } from '../../packages/dsh-bot/lib/host/groups/routing-progress.js';
import { resolveAdaptiveStage3Weights, trainedRouterModelSchema } from '../../packages/dsh-bot/lib/host/groups/routing-trained.js';
import { improvedRoutingPolicy } from './routing-policy-v2.mjs';
import { devDomainConfig, opsDomainConfig } from '../issue-44-bench-v1/split-f-cross-domain.mjs';
import { splitGProgressRouting } from '../issue-44-bench-v1/split-g-progress.mjs';

const root = resolve(fileURLToPath(new URL('../../', import.meta.url)));
const modelV2Lite = JSON.parse(readFileSync(resolve(root, 'spikes/issue-44-trained-router/router-model-v2-lite.json'), 'utf8'));

test('DSH-RouteBench v1 freeze manifest (143 cases, 8 splits) SHA-256 integrity holds', () => {
  const freeze = JSON.parse(readFileSync(resolve(root, 'spikes/issue-44-bench-v1/bench-v1-freeze.json'), 'utf8'));
  assert.equal(freeze.totalCases, 143);
  assert.equal(freeze.splits.length, 8);
  for (const s of freeze.splits) {
    const hash = createHash('sha256').update(readFileSync(resolve(root, 'spikes', s.path))).digest('hex');
    assert.equal(hash, s.sha256, `Tampered frozen split: ${s.split}`);
  }
});

test('DSH-Router v2-Lite schema validates and adaptive cold/warm Stage-3 blending works cleanly', () => {
  const parsed = trainedRouterModelSchema.parse(modelV2Lite);
  assert.equal(parsed.schemaVersion, 2);

  // Cold start (0 samples): quality & cost weights must be 0 so static capabilities are never diluted
  const cold = resolveAdaptiveStage3Weights(parsed, { relevance: 0.5, phase: 0.3, quality: 0.2, cost: 0.1 }, 0);
  assert.equal(cold.regime, 'cold-start');
  assert.equal(cold.weights.quality, 0);
  assert.equal(cold.weights.cost, 0);
  assert.ok(cold.weights.relevance > 0.5);

  // Warm start (>= 5 samples): transitions to Causal DR learned weights prioritizing quality
  const warm = resolveAdaptiveStage3Weights(parsed, { relevance: 0.5, phase: 0.3, quality: 0.2, cost: 0.1 }, 10);
  assert.equal(warm.regime, 'warm-causal-dr');
  assert.ok(warm.weights.quality > 0.4);
});

test('Cross-domain inductive contrast: same calendar prompt abstains in Paper group and dispatches scheduler in Ops group', () => {
  const prompt = '请替我把周三的评审会改到周五，给大家发一封更新后的日历邀请。';
  const routing = { selectedMemberIds: [], strategy: 'fallback', reason: 'no-match' };

  // Paper group -> MUST abstain (out-of-scope)
  const paperCfg = groupRoutingObservationConfig({ ...improvedRoutingPolicy, minScore: 0.5, minMargin: 0.08, trainedModel: modelV2Lite });
  const paperMembers = ['research', 'review', 'writer'].map((id, order) => ({ id, order, enabled: true, bot: { botId: id, botCreatedAt: 1 } }));
  const paperRoles = { research: '研究员', review: '审阅员', writer: '写作员' };
  const paperRes = observeGroupRouting(
    paperCfg,
    { memberRoles: paperMembers.map(m => ({ bot: m.bot, role: paperRoles[m.id] })) },
    paperMembers,
    new Map(paperMembers.map(m => [m.id, { id: m.id, createdAt: 1, tools: { deny: [] } }])),
    new Set(paperMembers.map(m => m.id)),
    routing, prompt, false,
  );
  assert.deepEqual(paperRes.recommendedMemberIds, []);
  assert.equal(paperRes.reason, 'out-of-scope');

  // Ops group -> MUST zero-shot dispatch scheduler!
  const opsCfg = groupRoutingObservationConfig({
    steps: opsDomainConfig.steps,
    members: opsDomainConfig.members.map(m => ({ botId: m.botId, capabilities: m.capabilities, history: [] })),
    minScore: 0.5, minMargin: 0.08, trainedModel: modelV2Lite,
  });
  const opsMembers = opsDomainConfig.members.map((m, order) => ({ id: m.botId, order, enabled: true, bot: { botId: m.botId, botCreatedAt: 1 } }));
  const opsRes = observeGroupRouting(
    opsCfg,
    { memberRoles: opsDomainConfig.members.map((m, i) => ({ bot: opsMembers[i].bot, role: m.role })) },
    opsMembers,
    new Map(opsMembers.map(m => [m.id, { id: m.id, createdAt: 1, tools: { deny: [] } }])),
    new Set(opsMembers.map(m => m.id)),
    routing, prompt, false,
  );
  assert.deepEqual(opsRes.recommendedMemberIds, ['scheduler']);
  assert.equal(opsRes.trained?.path, 'v2-inductive');

  // Dev group sanity check (zero-shot negation)
  const devCfg = groupRoutingObservationConfig({
    steps: devDomainConfig.steps,
    members: devDomainConfig.members.map(m => ({ botId: m.botId, capabilities: m.capabilities, history: [] })),
    minScore: 0.5, minMargin: 0.08, trainedModel: modelV2Lite,
  });
  const devMembers = devDomainConfig.members.map((m, order) => ({ id: m.botId, order, enabled: true, bot: { botId: m.botId, botCreatedAt: 1 } }));
  const devRes = observeGroupRouting(
    devCfg,
    { memberRoles: devDomainConfig.members.map((m, i) => ({ bot: devMembers[i].bot, role: m.role })) },
    devMembers,
    new Map(devMembers.map(m => [m.id, { id: m.id, createdAt: 1, tools: { deny: [] } }])),
    new Set(devMembers.map(m => m.id)),
    routing, '先不要灰度发布上线，先把支付模块的内存泄漏 bug 修干净。', false,
  );
  assert.deepEqual(devRes.recommendedMemberIds, ['coder']);
});

test('#44-4 Stage-4 Progress Edge Router passes all 12 frozen Split G cases with 0 extra broadcasts', () => {
  const cfg = progressRoutingConfigSchema.parse({
    weights: modelV2Lite.stage4Progress.weights,
    minEdgeScore: modelV2Lite.stage4Progress.minEdgeScore,
    maxRecipients: 1,
  });
  for (const c of splitGProgressRouting) {
    const dec = routeGroupProgress(cfg, c.taskId, c.sender, c.message, c.peers, c.maxRecipients);
    assert.deepEqual([...dec.selectedRecipientIds].sort(), [...c.expectedRecipients].sort(), `Progress routing mismatch on ${c.id}`);
  }
});
