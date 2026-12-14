/**
 * Evaluates Split H (16 extreme zero-literal-overlap cases) across:
 *   baseline, rule_v2, v2_lite (Pure-TS), and exports inputs for v2_bge & v2_hybrid comparison.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { selectOnDemand } from '../../packages/dsh-bot/lib/host/groups/routing.js';
import { groupRoutingObservationConfig, observeGroupRouting } from '../../packages/dsh-bot/lib/host/groups/routing-observation.js';
import { improvedRoutingPolicy } from '../issue-43-history-references/routing-policy-v2.mjs';
import { devDomainConfig, opsDomainConfig } from './split-f-cross-domain.mjs';
import { splitHZeroOverlap } from './split-h-zero-overlap.mjs';

const root = resolve(fileURLToPath(new URL('../../', import.meta.url)));
const benchDir = resolve(root, 'spikes/issue-44-bench-v1');
const trainedDir = resolve(root, 'spikes/issue-44-trained-router');
const freeze = JSON.parse(readFileSync(resolve(benchDir, 'bench-v1-freeze.json'), 'utf8'));
const hEntry = freeze.splits.find(s => s.split === 'H_zero_overlap_16');
assert.equal(createHash('sha256').update(readFileSync(resolve(benchDir, 'split-h-zero-overlap.mjs'))).digest('hex'), hEntry.sha256);

const modelV2Lite = JSON.parse(readFileSync(resolve(trainedDir, 'router-model-v2-lite.json'), 'utf8'));
const reviewAll = ['date-check', 'evidence-check', 'first-publication', 'locate-paragraph'];
const paperStepsRich = improvedRoutingPolicy.steps.map(s => ({
  ...s,
  ...(s.id === 'research' ? { name: '文献检索与论文补齐', description: '从资料库或 arXiv 检索、搜索、补找、补齐、凑齐近三年符合条件的学术论文和文献候选，附上原始出处。' } : {}),
  ...(s.id === 'review' ? { name: '日期与证据核验', description: '对照原文首页核对、校验、核验、复核发表日期、出版年份、首次公开时间以及引文证据段落。' } : {}),
  ...(s.id === 'write' ? { name: '报告与简报撰写', description: '基于已确认或核验完毕的材料撰写、整理、汇总、润色正式报告、组会汇报稿、一页简报或发言提纲。' } : {}),
  ...(s.id === 'relay-evidence' ? { name: '群内定向转交证据', description: '通过群内定向消息单独转交、转发、递交核验过的证据材料与引文出处并保留发送回执。' } : {}),
}));

const domains = {
  paper: {
    steps: paperStepsRich,
    members: [
      { botId: 'research', capabilities: ['paper-search', 'source-list'], history: [] },
      { botId: 'review', capabilities: reviewAll, history: [] },
      { botId: 'writer', capabilities: ['report-writing'], history: [] },
    ],
    roles: { research: '研究员', review: '审阅员', writer: '写作员' },
  },
  'software-dev': {
    steps: devDomainConfig.steps,
    members: devDomainConfig.members.map(m => ({ botId: m.botId, capabilities: m.capabilities, history: [] })),
    roles: Object.fromEntries(devDomainConfig.members.map(m => [m.botId, m.role])),
  },
  'meeting-ops': {
    steps: opsDomainConfig.steps,
    members: opsDomainConfig.members.map(m => ({ botId: m.botId, capabilities: m.capabilities, history: [] })),
    roles: Object.fromEntries(opsDomainConfig.members.map(m => [m.botId, m.role])),
  },
};

function runOne(method, sample) {
  const d = domains[sample.domain];
  const members = sample.team.map((botId, order) => ({ id: botId, order, enabled: true, bot: { botId, botCreatedAt: 1 } }));
  const group = { mode: 'natural', onDemand: true, supergroup: false, memberRoles: members.map(m => ({ bot: m.bot, role: d.roles[m.id] })) };
  const descriptions = new Map(members.map(m => {
    const st = d.steps.find(s => s.primaryRole === d.roles[m.id]);
    return [m.id, `${d.roles[m.id]} ${st?.name ?? ''} ${st?.description ?? ''}`];
  }));
  const records = new Map(members.map(m => [m.id, { id: m.id, createdAt: 1, tools: { deny: [] } }]));
  const baseChoice = selectOnDemand(group, members, sample.prompt, [], undefined, false, 8, descriptions);
  if (method === 'baseline') return { selected: baseChoice.selected.map(m => m.id), status: 'dispatched', reason: baseChoice.routing.reason };
  const rawPolicy = method === 'rule_v2'
    ? { steps: d.steps, members: d.members }
    : { steps: d.steps, members: d.members, minScore: 0.50, minMargin: 0.08, trainedModel: modelV2Lite };
  const res = observeGroupRouting(groupRoutingObservationConfig(rawPolicy), group, members, records, new Set(sample.team), baseChoice.routing, sample.prompt, false);
  return { selected: res.recommendedMemberIds, status: res.status, reason: res.reason, step: res.step, path: res.trained?.path, confidence: res.trained?.confidence, probs: res.trained?.probabilities };
}

function exactOk(sel, acc) {
  const useful = Number(sel.some(b => acc.includes(b)));
  return (sel.length - useful) === 0 && (Number(acc.length > 0) - useful) === 0;
}

const rows = splitHZeroOverlap.map(c => {
  const base = runOne('baseline', c);
  const rv2 = runOne('rule_v2', c);
  const lite = runOne('v2_lite', c);
  return {
    ...c,
    steps: domains[c.domain].steps,
    memberDetails: c.team.map(botId => ({
      botId, role: domains[c.domain].roles[botId],
      capabilities: domains[c.domain].members.find(m => m.botId === botId).capabilities,
      history: [], deny: [], enabled: true, ready: true,
    })),
    baseline: { ...base, exact: exactOk(base.selected, c.acceptable) },
    rule_v2: { ...rv2, exact: exactOk(rv2.selected, c.acceptable) },
    v2_lite: { ...lite, exact: exactOk(lite.selected, c.acceptable) },
  };
});

writeFileSync(resolve(benchDir, 'split-h-ts-results.json'), JSON.stringify(rows, null, 2) + '\n', 'utf8');
console.log('Split H (16 zero-overlap cases) TS results:', {
  baseline: rows.filter(r => r.baseline.exact).length + '/16',
  rule_v2: rows.filter(r => r.rule_v2.exact).length + '/16',
  v2_lite: rows.filter(r => r.v2_lite.exact).length + '/16',
});
for (const r of rows.filter(x => !x.v2_lite.exact)) {
  console.log('v2_lite miss:', r.id, r.label, 'expected:', r.acceptable, 'got:', r.v2_lite.selected, r.v2_lite.reason, r.v2_lite.probs);
}
