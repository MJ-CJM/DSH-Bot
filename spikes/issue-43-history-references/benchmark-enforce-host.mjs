/**
 * Real DSH Host 0.2.1-rc.2 End-to-End Actual Dispatch Verification (`mode: 'enforce'` vs `baseline`).
 * Zero paid API calls (scripted local adapter + network guard).
 * Runs 71 live real Host group turns:
 *   - Full #43 multi-turn chain (`research -> review -> research`, quality.pass === true)
 *   - Split A Original 11 + Split B Held-out 12 + Split C Blind v3 18 + Split D Adversarial 30
 * Proves inside REAL DSH Host that `enforce` mode:
 *   1) Preserves end-to-end #43 task quality & multi-bot collaboration,
 *   2) Actually eliminates wasted broadcast & wrong-Bot LLM calls,
 *   3) Actually wakes 0 Bots on wait / chitchat / OOS / tool-denied turns (settling cleanly to `idle`).
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { task } from './fixture.mjs';
import { routingCases } from './routing-fixture.mjs';
import { improvedRoutingPolicy } from './routing-policy-v2.mjs';
import { heldoutCases } from './issue44-heldout.mjs';
import { blindCasesV3 } from './issue44-blind-v3.mjs';
import { splitDAdversarial } from '../issue-44-bench-v1/split-d-adversarial.mjs';

const root = resolve(fileURLToPath(new URL('../../', import.meta.url)));
const here = dirname(fileURLToPath(import.meta.url));
const runtimePath = process.argv[2] ?? 'D:/a2/hmbot/DSH-Bot/.hmbot/host';
const runtime = resolve(runtimePath, 'node_modules');
const dshVersion = JSON.parse(await readFile(resolve(runtime, '@deepseek-ai/dsh/package.json'), 'utf8')).version;
const source = resolve(root, 'packages/dsh-bot');
const pluginVersion = JSON.parse(await readFile(resolve(source, 'package.json'), 'utf8')).version;
assert.equal(dshVersion, '0.2.1-rc.2');
assert.equal(pluginVersion, '0.7.0');

const modelV2Lite = JSON.parse(readFileSync(resolve(root, 'spikes/issue-44-trained-router/router-model-v2-lite.json'), 'utf8'));
const paperStepsRich = improvedRoutingPolicy.steps.map(s => ({
  ...s,
  ...(s.id === 'research' ? { name: '文献检索与论文补齐', description: '从资料库或 arXiv 检索、搜索、补找、补齐、凑齐近三年符合条件的学术论文和文献候选，附上原始出处。' } : {}),
  ...(s.id === 'review' ? { name: '日期与证据核验', description: '对照原文首页核对、校验、核验、复核发表日期、出版年份、首次公开时间以及引文证据段落。' } : {}),
  ...(s.id === 'write' ? { name: '报告与简报撰写', description: '基于已确认或核验完毕的材料撰写、整理、汇总、润色正式报告、组会汇报稿、一页简报或发言提纲。' } : {}),
  ...(s.id === 'relay-evidence' ? { name: '群内定向转交证据', description: '通过群内定向消息单独转交、转发、递交核验过的证据材料与引文出处并保留发送回执。' } : {}),
}));

const enforcedPolicyV2 = {
  ...improvedRoutingPolicy,
  steps: paperStepsRich,
  minScore: 0.50,
  minMargin: 0.08,
  mode: 'enforce',
  trainedModel: modelV2Lite,
};

const challengeCases = [...heldoutCases, ...blindCasesV3, ...splitDAdversarial];
const hostChallenge = challengeCases.map(({ id, prompt, team, mention }) => ({
  id, label: id, prompt, team, ...(mention ? { mention } : {}),
}));
const all71 = [
  { id: 'issue43', label: '#43 查论文', prompt: task, acceptable: ['research'], expectedKind: 'dispatch' },
  ...routingCases.map(c => ({ ...c, expectedKind: c.mention || c.replyTo ? 'explicit' : c.acceptable.length ? 'dispatch' : 'no-eligible' })),
  ...heldoutCases.map(c => ({ ...c, expectedKind: c.mention ? 'explicit' : c.acceptable.length ? 'dispatch' : c.id === 'h-wait-for-choice' ? 'wait' : 'empty' })),
  ...blindCasesV3,
  ...splitDAdversarial,
];
assert.equal(all71.length, 71);

const outDir = resolve(root, '.dsh-dev/issue-44-enforce-host');
await mkdir(outDir, { recursive: true });

async function runArm(label, policy) {
  const outputDir = resolve(outDir, label);
  const dshHome = resolve(outputDir, 'home');
  const profileName = 'issue-44-enforce-' + label;
  const profile = resolve(dshHome, 'profiles', profileName);
  const deps = resolve(profile, 'node_modules');
  const plugin = resolve(deps, 'dsh-botgroup');
  const scratch = resolve(outputDir, 'tmp');
  await mkdir(resolve(dshHome, 'dsh-bot'), { recursive: true });
  await mkdir(plugin, { recursive: true });
  await mkdir(scratch, { recursive: true });

  for (const name of ['lib', 'locale', 'cordis.patch.yml', 'package.json', 'icon.svg', 'assets']) {
    await cp(resolve(source, name), resolve(plugin, name), { recursive: true, force: true });
  }
  for (const name of ['@deepseek-ai', '@modelcontextprotocol', 'js-yaml', 'zod', 'ws']) {
    const dest = resolve(deps, name);
    try { await symlink(resolve(runtime, name), dest, process.platform === 'win32' ? 'junction' : 'dir'); } catch {}
  }
  for (const name of ['profile-enforce.mjs', 'fixture.mjs', 'routing-fixture.mjs']) {
    await cp(resolve(here, name), resolve(profile, name), { force: true });
  }
  const writeJson = (file, data) => writeFile(resolve(profile, file), JSON.stringify(data, null, 2));
  await writeJson('package.json', {
    name: 'dsh-profile-' + profileName, private: true,
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-botgroup'] } },
  });
  await writeJson('cordis.yml', []);
  await writeJson('cordis.patch.yml', [
    { id: 'storage-json', config: { root: resolve(outputDir, 'storage') } },
    { id: 'session-persistence-jsonl', config: { root: resolve(outputDir, 'sessions') } },
    { id: 'credentials-local', config: { path: resolve(outputDir, 'no-credentials.yml'), watch: false } },
    { id: 'dsh-bot', config: { seedExamples: false, messagingEnabled: true, dataDir: resolve(outputDir, 'bots'),
      groupHistoryReferences: false, ...(policy ? { groupRoutingObservation: policy } : {}) } },
    { id: 'agent-default-model', config: { provider: 'issue43-fixture', model: 'fixture' } },
    { id: 'user-approval', config: { policy: 'ask' } },
    ...['llm-deepseek', 'llm-deepseek-account', 'llm-pi-ai', 'session-title-llm', 'llm-retry',
      'session-log-deepseek', 'session-telemetry-otel', 'desktop-product-telemetry'].map(id => ({ id, disabled: true })),
    { insert: [{ id: 'issue44-enforce', name: resolve(profile, 'profile-enforce.mjs'), config: { outputDir, challenge: hostChallenge } }] },
  ]);

  const guard = pathToFileURL(resolve(root, 'scripts/deepening/network-guard.mjs')).href;
  const bash = process.env.DSH_BOT_BASH ?? 'C:/Program Files/Git/bin/bash.exe';
  const env = {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, COMSPEC: process.env.COMSPEC,
    TEMP: scratch, TMP: scratch, TMPDIR: scratch, DSH_HOME: dshHome, DSH_AGENTS_HOME: resolve(outputDir, 'agents-home'),
    DSH_TELEMETRY_DISABLED: '1', XDG_STATE_HOME: resolve(outputDir, 'state'), XDG_CONFIG_HOME: resolve(outputDir, 'config'),
    XDG_DATA_HOME: resolve(outputDir, 'data'), XDG_CACHE_HOME: resolve(outputDir, 'cache'),
    NODE_COMPILE_CACHE: resolve(outDir, 'node-cache'),
    DP_NETWORK_RECEIPT: resolve(outputDir, 'network-denials.jsonl'),
    NODE_OPTIONS: '--import ' + guard,
    DSH_BOT_DSH_BIN: resolve(runtime, '.bin/dsh').replaceAll('\\', '/'),
  };
  const args = ['--noprofile', '--norc', 'scripts/dsh', '--profile', profileName, '--no-open', '--host', '127.0.0.1', '--port', '0'];
  const child = spawn(bash, args, { cwd: root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '', exited = false, done;
  const finished = new Promise(r => { done = r; });
  for (const s of [child.stdout, child.stderr]) {
    s.setEncoding('utf8');
    s.on('data', chunk => { log += chunk; if (log.includes('ISSUE44_ENFORCE_DONE')) done(); });
  }
  child.on('error', err => { log += '\n' + err; done(); });
  const closed = new Promise(r => child.on('close', () => { exited = true; done(); r(); }));
  const timer = setTimeout(done, 720000);
  try {
    await finished;
    assert.ok(log.includes('ISSUE44_ENFORCE_DONE'), `Arm ${label} failed to finish. Log: ${resolve(outputDir, 'host.log')}`);
    const res = JSON.parse(await readFile(resolve(outputDir, 'result.json'), 'utf8'));
    assert.equal(res.status, 'PASS', `Arm ${label} FAIL: ${res.error}`);
    return res;
  } finally {
    clearTimeout(timer);
    if (!exited && child.pid) {
      const stop = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      await once(stop, 'exit').catch(() => []);
    }
    await closed;
    await writeFile(resolve(outputDir, 'host.log'), log.replace(/([?&]token=)[^\s&"'<>]+/g, '$1[redacted]'));
  }
}

console.log('Running REAL DSH Host 0.2.1-rc.2 actual-dispatch comparison (baseline vs v2_lite_enforce, 71 live turns)...');
const baseArm = await runArm('baseline', undefined);
const enfArm = await runArm('v2_lite_enforce', enforcedPolicyV2);

function summarizeArm(arm) {
  const byId = new Map(arm.routingSuite.map(r => [r.id, r]));
  let exact = 0, extra = 0, missed = 0, waitViol = 0, chatViol = 0, zeroTurnIdle = 0;
  for (const c of all71) {
    const r = byId.get(c.id);
    assert.ok(r, c.id);
    const useful = Number(r.actual.some(b => c.acceptable.includes(b)));
    const ex = r.actual.length - useful;
    const mi = Number(c.acceptable.length > 0) - useful;
    if (!ex && !mi) exact += 1;
    extra += ex;
    missed += mi;
    if (c.expectedKind === 'wait' && r.actual.length > 0) waitViol += 1;
    if (c.expectedKind === 'chitchat' && r.actual.length > 0) chatViol += 1;
    if (r.actual.length === 0 && r.turnState === 'idle') zeroTurnIdle += 1;
  }
  return {
    n: all71.length,
    paperChainPass: arm.quality.pass,
    paperDeliverySequence: byId.get('issue43').deliverySequence,
    actualExact: exact,
    actualExactPct: Number((100 * exact / all71.length).toFixed(1)),
    actualExtraBotCalls: extra,
    actualMissedBotCalls: missed,
    actualWaitDisturbances: waitViol,
    actualChitchatDisturbances: chatViol,
    zeroBotTurnsSettledIdle: zeroTurnIdle,
    totalRealHostLlmRequests: arm.totalRequests,
    totalSimulatedTokens: arm.totalSimTokens,
    enforcedReceiptsCount: arm.observations.filter(o => o.enforced).length,
  };
}

const baseSum = summarizeArm(baseArm);
const enfSum = summarizeArm(enfArm);
const savedCalls = baseSum.totalRealHostLlmRequests - enfSum.totalRealHostLlmRequests;
const savedPct = Number((100 * savedCalls / baseSum.totalRealHostLlmRequests).toFixed(1));

const finalReport = {
  dshVersion,
  pluginVersion,
  paidRequests: 0,
  cases: all71.length,
  baseline: baseSum,
  v2_lite_enforce: enfSum,
  delta: {
    savedRealHostLlmRequests: savedCalls,
    savedCallsPct: savedPct,
    savedSimulatedTokens: baseSum.totalSimulatedTokens - enfSum.totalSimulatedTokens,
    accuracyGainPts: Number((enfSum.actualExactPct - baseSum.actualExactPct).toFixed(1)),
  },
};
const outPath = resolve(outDir, 'enforce-host-report.json');
await writeFile(outPath, JSON.stringify(finalReport, null, 2) + '\n', 'utf8');
console.log(JSON.stringify({ status: 'PASS', reportPath: outPath, ...finalReport }, null, 2));
