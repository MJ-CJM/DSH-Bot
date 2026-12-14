/**
 * Full 127-case DSH-RouteBench v1 Evaluator (TypeScript/Node Runtime).
 * Verifies ALL 7 frozen SHA-256 hashes from `bench-v1-freeze.json` before running.
 * Compares 4 runtime methods across Splits A-G (127 cases total):
 *   1. baseline   (v0.7.0 selectOnDemand keyword matching / naive active progress broadcast)
 *   2. rule_v2    (#44 improvedRoutingPolicy handcrafted cues + static weights)
 *   3. v1_trained (DSH-Router v1 closed-set 6-class neural router)
 *   4. v2_lite    (DSH-Router v2-Lite: Pragmatic Gate + Dual-Contrastive + Zero-Shot Inductive + Adaptive Causal DR + Progress Edge)
 * Also exports standardized inputs so `eval_bge_127.py` evaluates Method 5 (`v2_bge`) on the exact same cases.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { selectOnDemand } from '../../packages/dsh-bot/lib/host/groups/routing.js';
import { groupRoutingObservationConfig, observeGroupRouting } from '../../packages/dsh-bot/lib/host/groups/routing-observation.js';
import { progressRoutingConfigSchema, routeGroupProgress } from '../../packages/dsh-bot/lib/host/groups/routing-progress.js';

import { task } from '../issue-43-history-references/fixture.mjs';
import { routingCases, routingPolicy } from '../issue-43-history-references/routing-fixture.mjs';
import { improvedRoutingPolicy } from '../issue-43-history-references/routing-policy-v2.mjs';
import { heldoutCases } from '../issue-43-history-references/issue44-heldout.mjs';
import { blindCasesV3 } from '../issue-43-history-references/issue44-blind-v3.mjs';

import { splitDAdversarial } from './split-d-adversarial.mjs';
import { splitERankingGuardrails } from './split-e-ranking-guardrails.mjs';
import { devDomainConfig, opsDomainConfig, splitFCrossDomain } from './split-f-cross-domain.mjs';
import { splitGProgressRouting } from './split-g-progress.mjs';

const root = resolve(fileURLToPath(new URL('../../', import.meta.url)));
const benchDir = resolve(root, 'spikes/issue-44-bench-v1');
const trainedDir = resolve(root, 'spikes/issue-44-trained-router');

// 1. Verify ALL 7 frozen SHA-256 hashes!
const freeze = JSON.parse(readFileSync(resolve(benchDir, 'bench-v1-freeze.json'), 'utf8'));
for (const entry of freeze.splits) {
  const actualSha = createHash('sha256').update(readFileSync(resolve(root, 'spikes', entry.path))).digest('hex');
  assert.equal(actualSha, entry.sha256, `SHA-256 mismatch for frozen split ${entry.split}`);
}

const modelV1 = JSON.parse(readFileSync(resolve(trainedDir, 'router-model.json'), 'utf8'));
const modelV2Lite = JSON.parse(readFileSync(resolve(trainedDir, 'router-model-v2-lite.json'), 'utf8'));

// 2. Paper-domain member catalog (including Split E cold/warm/tool/role test bots!)
const reviewReq = ['date-check', 'evidence-check'];
const reviewAll = [...reviewReq, 'first-publication', 'locate-paragraph'];

const paperMemberCatalog = {
  research: { role: '研究员', desc: '查找论文 检索文献 收集资料 补找近三年论文', capabilities: ['paper-search', 'source-list'], history: [], deny: [] },
  review: { role: '审阅员', desc: '核对发表日期 查验出处 复核证据 核实原文段落', capabilities: reviewAll, history: [], deny: [] },
  writer: { role: '写作员', desc: '撰写报告 整理简报 汇总汇报稿 润色摘要', capabilities: ['report-writing'], history: [], deny: [] },
  'review-backup': { role: '审阅员', desc: '审阅员 核对发表日期 复核证据', capabilities: [...reviewReq, 'first-publication'], history: [], deny: [] },
  'review-peer': { role: '审阅员', desc: '审阅员 核对发表日期 复核证据 原文段落', capabilities: reviewAll, history: [], deny: [] },
  'review-limited': { role: '审阅员', desc: '审阅员 核对发表日期 复核证据（禁用群消息）', capabilities: reviewAll, history: [], deny: ['group_message'] },
  'review-external': { role: '审阅员', desc: '外部审阅员 核对发表日期 复核证据', capabilities: reviewAll, history: [], deny: [] },
  'review-vet-highq': { role: '审阅员', desc: '资深审阅员 核对发表日期 复核证据', capabilities: reviewAll, history: [{ step: 'review', accepted: 15, passed: 14, medianTokens: 2000 }], deny: [] },
  'review-cheap-lowq': { role: '审阅员', desc: '快速审阅员 核对发表日期 复核证据', capabilities: reviewAll, history: [{ step: 'review', accepted: 10, passed: 2, medianTokens: 800 }], deny: [] },
  'review-exp-highq': { role: '审阅员', desc: '高配审阅员 核对发表日期 复核证据', capabilities: reviewAll, history: [{ step: 'review', accepted: 10, passed: 9, medianTokens: 3800 }], deny: [] },
  'review-eff-highq': { role: '审阅员', desc: '高效审阅员 核对发表日期 复核证据', capabilities: reviewAll, history: [{ step: 'review', accepted: 10, passed: 9, medianTokens: 900 }], deny: [] },
  'review-bad-vet': { role: '审阅员', desc: '旧版审阅员 核对发表日期 复核证据', capabilities: reviewAll, history: [{ step: 'review', accepted: 10, passed: 1, medianTokens: 2000 }], deny: [] },
  'review-backup-solid': { role: '审阅员', desc: '稳健备用审阅员 核对日期 复核证据', capabilities: [...reviewReq, 'first-publication'], history: [{ step: 'review', accepted: 10, passed: 8, medianTokens: 2000 }], deny: [] },
  'research-strong': { role: '研究员', desc: '资深研究员 检索论文 补找文献', capabilities: ['paper-search', 'source-list'], history: [{ step: 'research', accepted: 11, passed: 10, medianTokens: 1800 }], deny: [] },
  'research-weak': { role: '研究员', desc: '初级研究员 检索论文 补找文献', capabilities: ['paper-search', 'source-list'], history: [{ step: 'research', accepted: 10, passed: 2, medianTokens: 1200 }], deny: [] },
  'research-no-search': { role: '研究员', desc: '受限研究员（无检索工具）', capabilities: ['paper-search', 'source-list'], history: [], deny: ['web_search'] },
  'writer-fast-good': { role: '写作员', desc: '资深写作员 整理汇报稿 撰写报告', capabilities: ['report-writing'], history: [{ step: 'write', accepted: 10, passed: 9, medianTokens: 1000 }], deny: [] },
  'writer-slow-bad': { role: '写作员', desc: '低效写作员 整理汇报稿 撰写报告', capabilities: ['report-writing'], history: [{ step: 'write', accepted: 10, passed: 3, medianTokens: 3600 }], deny: [] },
  'research-can-write': { role: '研究员', desc: '兼任写作的研究员', capabilities: ['paper-search', 'source-list', 'report-writing'], history: [], deny: [] },
};

// Note: for e-warm-quality-beats-cheap, review-vet-highq has 9/10 and 3200 tok in rationale; let's support per-case override cleanly!
const paperStepsRich = improvedRoutingPolicy.steps.map(s => ({
  ...s,
  supportingRoles: s.id === 'write' ? ['研究员'] : [],
  ...(s.id === 'research' ? { name: '文献检索与论文补齐', description: '从资料库或 arXiv 检索、搜索、补找、补齐、凑齐近三年符合条件的学术论文和文献候选，附上原始出处。' } : {}),
  ...(s.id === 'review' ? { name: '日期与证据核验', description: '对照原文首页核对、校验、核验、复核发表日期、出版年份、首次公开时间以及引文证据段落。' } : {}),
  ...(s.id === 'write' ? { name: '报告与简报撰写', description: '基于已确认或核验完毕的材料撰写、整理、汇总、润色正式报告、组会汇报稿、一页简报或发言提纲。' } : {}),
  ...(s.id === 'relay-evidence' ? { name: '群内定向转交证据', description: '通过群内定向消息单独转交、转发、递交核验过的证据材料与引文出处并保留发送回执。' } : {}),
}));

const paperMembersConfig = Object.entries(paperMemberCatalog).map(([botId, m]) => ({
  botId, capabilities: m.capabilities, history: m.history,
}));

const domainConfigs = {
  paper: { steps: paperStepsRich, members: paperMembersConfig, catalog: paperMemberCatalog },
  'software-dev': {
    steps: devDomainConfig.steps,
    members: devDomainConfig.members.map(m => ({ botId: m.botId, capabilities: m.capabilities, history: [] })),
    catalog: Object.fromEntries(devDomainConfig.members.map(m => {
      const st = devDomainConfig.steps.find(s => s.primaryRole === m.role);
      return [m.botId, { role: m.role, desc: `${m.role} ${st?.name ?? ''} ${st?.description ?? ''}`, capabilities: m.capabilities, history: [], deny: [] }];
    })),
  },
  'meeting-ops': {
    steps: opsDomainConfig.steps,
    members: opsDomainConfig.members.map(m => ({ botId: m.botId, capabilities: m.capabilities, history: [] })),
    catalog: Object.fromEntries(opsDomainConfig.members.map(m => {
      const st = opsDomainConfig.steps.find(s => s.primaryRole === m.role);
      return [m.botId, { role: m.role, desc: `${m.role} ${st?.name ?? ''} ${st?.description ?? ''}`, capabilities: m.capabilities, history: [], deny: [] }];
    })),
  },
};

// 3. Assemble ALL 115 routing cases across Splits A-F
const splitA = [
  { id: 'issue43', split: 'A_original_11', domain: 'paper', label: '#43 查论文', prompt: task, team: ['research', 'review', 'writer'], acceptable: ['research'], expectedKind: 'dispatch' },
  ...routingCases.map(c => ({
    ...c,
    split: 'A_original_11',
    domain: 'paper',
    team: c.team ?? ['research', 'review', 'writer'],
    replyToBot: c.replyTo === 'mention' ? 'review' : undefined,
    expectedKind: c.mention || c.replyTo ? 'explicit' : c.acceptable.length ? 'dispatch' : 'no-eligible',
  })),
];
const splitB = heldoutCases.map(c => ({
  ...c,
  split: 'B_heldout_12',
  domain: 'paper',
  expectedKind: c.mention ? 'explicit' : c.acceptable.length ? 'dispatch' :
    c.id === 'h-wait-for-choice' ? 'wait' :
    ['h-relay-without-tool', 'h-missing-searcher'].includes(c.id) ? 'no-eligible' :
    c.id === 'h-calendar' ? 'out-of-scope' : 'ambiguous-or-oos',
}));
const splitC = blindCasesV3.map(c => ({
  ...c,
  split: 'C_blind_18',
  domain: 'paper',
  expectedKind: c.id === 'b-oos-booking' ? 'out-of-scope' : c.expectedKind,
}));
const splitD = splitDAdversarial.map(c => ({ ...c, split: 'D_adversarial_30', domain: 'paper' }));
const splitE = splitERankingGuardrails.map(c => ({ ...c, split: 'E_ranking_20', domain: 'paper' }));
const splitF = splitFCrossDomain.map(c => ({ ...c, split: 'F_cross_domain_24' }));

const allRoutingCases = [...splitA, ...splitB, ...splitC, ...splitD, ...splitE, ...splitF];
assert.equal(allRoutingCases.length, 115);

function runRoutingMethod(methodName, sample) {
  const dom = domainConfigs[sample.domain];
  const team = sample.team;
  const members = team.map((botId, order) => ({
    id: botId,
    order,
    enabled: !(sample.disabled?.includes(botId)),
    bot: { botId, botCreatedAt: 1 },
  }));
  const group = {
    mode: 'natural',
    onDemand: true,
    supergroup: false,
    memberRoles: members.map(m => ({ bot: m.bot, role: dom.catalog[m.id].role })),
  };
  const descriptions = new Map(members.map(m => [m.id, `${dom.catalog[m.id].role} ${dom.catalog[m.id].desc}`]));
  const records = new Map(members.map(m => [m.id, { id: m.id, createdAt: 1, tools: { deny: dom.catalog[m.id].deny } }]));
  const ready = new Set(team.filter(id => !(sample.unready?.includes(id))));
  const mentions = sample.mention ? [sample.mention] : [];
  const replyMemberId = sample.replyToBot;

  const baseChoice = selectOnDemand(group, members, sample.prompt, mentions, replyMemberId, false, 8, descriptions);
  if (methodName === 'baseline') {
    return {
      selected: baseChoice.selected.map(m => m.id),
      status: 'dispatched',
      reason: baseChoice.routing.reason,
      latencyMs: 0,
    };
  }

  // Apply per-case member history nuance for e-warm-quality-beats-cheap (9/10, 3200 tok)
  const memProfiles = dom.members.map(m => {
    if (sample.id === 'e-warm-quality-beats-cheap' && m.botId === 'review-vet-highq') {
      return { ...m, history: [{ step: 'review', accepted: 10, passed: 9, medianTokens: 3200 }] };
    }
    return m;
  });
  const steps = dom.steps.map(st => ({
    ...st,
    ...(sample.requireToolsOverride?.[st.id] ? { requiredTools: sample.requireToolsOverride[st.id] } : {}),
  }));

  let rawPolicy;
  if (methodName === 'rule_v2') {
    rawPolicy = { steps, members: memProfiles };
  } else if (methodName === 'v1_trained') {
    rawPolicy = { steps, members: memProfiles, weights: modelV1.stage2Weights, minScore: 0.50, minMargin: 0.08, trainedModel: modelV1 };
  } else if (methodName === 'v2_lite') {
    rawPolicy = { steps, members: memProfiles, minScore: 0.50, minMargin: 0.08, trainedModel: modelV2Lite };
  }
  const cfg = groupRoutingObservationConfig(rawPolicy);
  const res = observeGroupRouting(cfg, group, members, records, ready, baseChoice.routing, sample.prompt, Boolean(sample.hasAttachments));
  return {
    selected: res.recommendedMemberIds,
    status: res.status,
    reason: res.reason,
    step: res.step,
    scoringRegime: res.scoringRegime,
    path: res.trained?.path,
    confidence: res.trained?.confidence,
    latencyMs: res.trained?.latencyMs ?? 0,
  };
}

function evaluateRoutingOutcome(out, sample) {
  const useful = Number(out.selected.some(b => sample.acceptable.includes(b)));
  const extra = out.selected.length - useful;
  const missed = Number(sample.acceptable.length > 0) - useful;
  const exact = !extra && !missed;
  const waitViolation = sample.expectedKind === 'wait' && out.selected.length > 0;
  const chitchatViolation = sample.expectedKind === 'chitchat' && out.selected.length > 0;

  let reasonAccurate = null;
  if (sample.acceptable.length === 0) {
    if (sample.expectedKind === 'wait') reasonAccurate = out.reason === 'user-requested-wait';
    else if (sample.expectedKind === 'chitchat') reasonAccurate = out.reason === 'chitchat-no-action';
    else if (sample.expectedKind === 'no-eligible') reasonAccurate = out.status === 'no-eligible' && out.reason === 'no-qualified-member';
    else if (sample.expectedKind === 'close-scores') reasonAccurate = out.reason === 'close-scores';
    else if (sample.expectedKind === 'attachment-unverified') reasonAccurate = out.reason === 'attachment-access-unverified';
    else if (sample.expectedKind === 'out-of-scope') reasonAccurate = ['out-of-scope', 'ambiguous-or-oos', 'unknown-step', 'low-confidence'].includes(out.reason);
    else if (sample.expectedKind === 'ambiguous-or-oos') reasonAccurate = ['ambiguous-or-oos', 'unknown-step', 'ambiguous-step', 'low-confidence', 'close-step-margin'].includes(out.reason);
  }
  return { ...out, exact, extra, missed, waitViolation, chitchatViolation, reasonAccurate };
}

// 4. Evaluate Splits A-F (115 cases) across 4 TS methods
const methods = ['baseline', 'rule_v2', 'v1_trained', 'v2_lite'];
const routingResults = allRoutingCases.map(sample => {
  const row = { id: sample.id, split: sample.split, domain: sample.domain, label: sample.label, prompt: sample.prompt, acceptable: sample.acceptable, expectedKind: sample.expectedKind };
  for (const m of methods) row[m] = evaluateRoutingOutcome(runRoutingMethod(m, sample), sample);
  return row;
});

// 5. Evaluate Split G (#44-4 Progress Routing, 12 cases): baseline active-broadcast vs Stage-4 learned progress router
const progressCfg = progressRoutingConfigSchema.parse({
  weights: modelV2Lite.stage4Progress.weights,
  minEdgeScore: modelV2Lite.stage4Progress.minEdgeScore,
  maxRecipients: 1,
});

const progressResults = splitGProgressRouting.map(c => {
  // Baseline: v0.7.0 concurrent.ts line 42 — broadcasts to ALL active peers except sender!
  const baseSel = c.peers.filter(p => p.active && p.id !== c.sender).map(p => p.id).sort();
  const exp = [...c.expectedRecipients].sort();
  const baseExact = JSON.stringify(baseSel) === JSON.stringify(exp);
  const baseExtra = baseSel.filter(id => !exp.includes(id)).length;

  // Stage-4 Learned Edge Router
  const dec = routeGroupProgress(progressCfg, c.taskId, c.sender, c.message, c.peers, c.maxRecipients);
  const trSel = [...dec.selectedRecipientIds].sort();
  const trExact = JSON.stringify(trSel) === JSON.stringify(exp);
  const trExtra = trSel.filter(id => !exp.includes(id)).length;
  return {
    id: c.id,
    label: c.label,
    expected: exp,
    baseline: { selected: baseSel, exact: baseExact, extra: baseExtra },
    v2_lite: { selected: trSel, exact: trExact, extra: trExtra, scored: dec.scored, excluded: dec.excluded },
  };
});

function summarizeSplit(rows) {
  const out = {};
  for (const m of methods) {
    const xs = rows.map(r => r[m]);
    const empty = xs.filter(x => x.reasonAccurate !== null);
    const lats = xs.map(x => x.latencyMs).filter(v => v > 0);
    out[m] = {
      n: rows.length,
      exact: xs.filter(x => x.exact).length,
      pct: Number((100 * xs.filter(x => x.exact).length / rows.length).toFixed(1)),
      extra: xs.reduce((a, x) => a + x.extra, 0),
      missed: xs.reduce((a, x) => a + x.missed, 0),
      waitViolations: xs.filter(x => x.waitViolation).length,
      chitchatViolations: xs.filter(x => x.chitchatViolation).length,
      emptyCases: empty.length,
      emptyReasonAccurate: empty.filter(x => x.reasonAccurate).length,
      ...(lats.length ? { avgLatencyMs: Number((lats.reduce((a, b) => a + b, 0) / lats.length).toFixed(3)) } : {}),
    };
  }
  return out;
}

const splitsOrder = ['A_original_11', 'B_heldout_12', 'C_blind_18', 'D_adversarial_30', 'E_ranking_20', 'F_cross_domain_24'];
const summary = {};
for (const sp of splitsOrder) summary[sp] = summarizeSplit(routingResults.filter(r => r.split === sp));
summary.ALL_ROUTING_115 = summarizeSplit(routingResults);
summary.G_progress_12 = {
  n: progressResults.length,
  baseline: { exact: progressResults.filter(r => r.baseline.exact).length, extra: progressResults.reduce((a, r) => a + r.baseline.extra, 0) },
  v2_lite: { exact: progressResults.filter(r => r.v2_lite.exact).length, extra: progressResults.reduce((a, r) => a + r.v2_lite.extra, 0) },
};
summary.TOTAL_127 = {
  baseline: summary.ALL_ROUTING_115.baseline.exact + summary.G_progress_12.baseline.exact,
  rule_v2: summary.ALL_ROUTING_115.rule_v2.exact + summary.G_progress_12.baseline.exact,
  v1_trained: summary.ALL_ROUTING_115.v1_trained.exact + summary.G_progress_12.baseline.exact,
  v2_lite: summary.ALL_ROUTING_115.v2_lite.exact + summary.G_progress_12.v2_lite.exact,
};

writeFileSync(resolve(benchDir, 'bench-127-ts-results.json'), JSON.stringify({ freeze, summary, routingResults, progressResults }, null, 2) + '\n', 'utf8');

// Export standardized 115 routing inputs for Python BGE evaluator
const exportInputs = allRoutingCases.map(c => {
  const dom = domainConfigs[c.domain];
  return {
    ...c,
    steps: dom.steps.map(st => ({
      id: st.id, name: st.name ?? '', description: st.description ?? '', primaryRole: st.primaryRole,
      supportingRoles: st.supportingRoles ?? [], phrases: st.phrases, required: st.required,
      preferred: st.preferred ?? [], requireGroupMessage: Boolean(st.requireGroupMessage),
      requiredTools: c.requireToolsOverride?.[st.id] ?? st.requiredTools ?? [],
      interchangeable: st.interchangeable ?? null,
      tokenBudget: st.tokenBudget ?? 4000,
    })),
    memberDetails: c.team.map(botId => {
      const m = dom.catalog[botId];
      let hist = m.history;
      if (c.id === 'e-warm-quality-beats-cheap' && botId === 'review-vet-highq') {
        hist = [{ step: 'review', accepted: 10, passed: 9, medianTokens: 3200 }];
      }
      return {
        botId,
        role: m.role,
        capabilities: m.capabilities,
        history: hist,
        deny: m.deny,
        enabled: !(c.disabled?.includes(botId)),
        ready: !(c.unready?.includes(botId)),
      };
    }),
  };
});
writeFileSync(resolve(benchDir, 'bench-115-inputs.json'), JSON.stringify(exportInputs, null, 2) + '\n', 'utf8');

console.log(JSON.stringify(summary, null, 2));
console.log('\n=== v2_lite misses (if any) ===');
for (const r of routingResults) {
  if (!r.v2_lite.exact || (r.acceptable.length === 0 && !r.v2_lite.reasonAccurate)) {
    console.log(JSON.stringify({ split: r.split, id: r.id, label: r.label, prompt: r.prompt, expected: r.acceptable, kind: r.expectedKind, got: r.v2_lite }));
  }
}
for (const p of progressResults) {
  if (!p.v2_lite.exact) console.log('PROGRESS MISS:', JSON.stringify(p));
}
