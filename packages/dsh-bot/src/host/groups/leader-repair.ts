import { exampleVerdict, reviewExamples } from './expectation-input.js';
import { digest } from '../common/operations.js';
import { companionFile } from './acceptance-suite.js';
import { reportsBlocker } from '../../shared/group-report.js';
import type { GroupDelivery, GroupMessage } from '../../shared/groups.js';
import type { StepRecord, StepSpec } from '../../shared/task-plan.js';

// A blocked handoff is not proof that a test ran. Respect an explicit
// stop for review even when the prompt also mentions a future fix and retest.
export function stopAtReport(turnId: string, question: string, latest: ReadonlyMap<string, StepRecord>,
  assignments: GroupDelivery[], reports: GroupMessage[]) {
  const paused = /(?:不要|不许|不得|不准|禁止|无需|暂不|别|先不).{0,10}(?:修复|返工|改动|复测|重跑)|(?:等|待|先|须|需).{0,8}(?:我确认|审批|我批准|我同意)|(?:只|仅)(?:需)?(?:汇报|报告|上报)|\b(?:do not|don't|never|no)\s+(?:\w+\s+){0,2}(?:fix|repair|rework|retest|rerun)\b|\b(?:report only|wait for (?:my )?(?:approval|confirmation))\b/iu.test(question);
  if (paused && latest.get('build')?.reason==='artifact-unavailable') return true;
  return [...latest.values()].some(step => {
    if (step.turnId !== turnId || step.state !== 'blocked' || step.reason !== 'member-reported-blocker') return false;
    if (paused) return true;
    if (latest.size !== 2 || step.after.length !== 1) return false;
    const delivery = assignments.find(row => row.id === step.delivery && row.memberId === step.to);
    const report = delivery && reports.find(row => row.id === delivery.outputMessageId && row.seq === delivery.outputSeq);
    return !report || reportsBlocker(report.text);
  });
}

// Bind a short repair request to the exact approved two-step exchange. A
// refusal, stale artifact, missing input or parallel branch is not a failed test.
export function pairedRepair(turnId: string, question: string, latest: ReadonlyMap<string, StepRecord>,
  assignments: GroupDelivery[], requests: GroupMessage[], reports: GroupMessage[], development = false, missingFile?: string) {
  if (latest.size !== 2 || !development && (!/修复|返工|退回|退给|改为|\b(?:fix|repair|rework)\b/iu.test(question) ||
      !/复测|重跑|重新测试|\b(?:retest|rerun|re-run)\b/iu.test(question))) return;
  const test = [...latest.values()].find(step => step.after.length === 1);
  const build = test?.after[0] && latest.get(test.after[0]);
  if (development && missingFile && build && test && build.key === 'build' && test.key === 'qa' &&
      build.to !== test.to && build.file === missingFile && !build.after.length &&
      build.state === 'blocked' && build.reason === 'artifact-unavailable' &&
      test.state === 'blocked' && test.reason === 'upstream-blocked' && !test.accepted &&
      !assignments.some(d=>d.id===test.delivery) &&
      [build,test].every(s=>s.turnId===turnId && !s.automatic && !s.independent && s.attempt===1 && !s.version)) {
    const d = assignments.find(a=>a.id===build.delivery && a.memberId===build.to && a.state==='completed' &&
      a.triggerMessageId===build.request && a.stopReason==='completed' && !a.reasonCode);
    const report = d && reports.find(m=>m.id===d.outputMessageId && m.seq===d.outputSeq);
    if (!report || reportsBlocker(report.text) || !requests.some(m=>m.id===build.request)) return;
    const zh = /\p{Script=Han}/u.test(question);
    return { missingFile, required:[report.id,build.request],
      build: { key:build.key,to:build.to,after:[],file:missingFile,replaces:1,independent:false,
        criteria:zh ? '补交用户指定路径下的文件，保留原验收任务。' : 'Deliver the missing file for the original acceptance step.' },
      text: (zh ? '遗漏交付文件，请按原需求在此相对路径补交，不要替换成其他文件。' : 'Deliver the missing entry point at this exact requested path. ') + missingFile };
  }
  if (!test || !build || build.after.length || test.to === build.to || build.state !== 'submitted' ||
      test.state !== 'blocked' || test.reason !== 'member-reported-blocker' ||
      [build,test].some(s => s.turnId !== turnId || s.automatic || s.attempt >= 3)) return;
  const result = assignments.find(d => d.id === test.delivery && d.memberId === test.to &&
    d.state === 'completed' && d.reasonCode === test.reason && d.triggerMessageId === test.request);
  // A missing receipt or a tool refusal is not a reproducible product defect.
  if (!result?.outputMessageId || development && !result.verificationChecks?.length) return;
  const report = reports.find(m => m.id === result.outputMessageId && m.seq === result.outputSeq);
  const original = requests.find(m => m.id === test.request);
  if (!report || !original || !development && original.text.length > 3600) return;
  let review: { question:string; inputs:string; expectedDigest:string; artifact:string; file:string; version:string;
    suite:string; suiteVersion:string; delivery:string } | undefined;
  if (result.verificationSuite || result.expectationReview) {
    const proof = result.expectationReview;
    const inputs = /\n`([^\n`]+)`$/u.exec(report.text)?.[1];
    const suite = companionFile(question,build.file);
    if (!development || !proof || !result.verificationSuite || !inputs || digest(inputs) !== proof.inputsDigest ||
        !build.file || !suite || !build.version || test.inputs.length !== 1 ||
        !test.inputs.some(ref=>ref.key===build.key && ref.version===build.version)) return;
    review = { question, inputs, expectedDigest:proof.expectedDigest, artifact:proof.artifact,
      file:build.file, version:build.version, suite, suiteVersion:result.verificationSuite, delivery:result.id };
  }
  const revision = (s: StepRecord) => ({ key:s.key, to:s.to, after:s.after, replaces:s.attempt,
    independent:s.independent, ...(s.file && {file:s.file}), ...(s.reviewer && {reviewer:s.reviewer}) });
  const zh = /\p{Script=Han}/u.test(question);
  return {
    review, required: [report.id,original.id],
    build: { ...revision(build), criteria:review
      ? zh ? `第 ${test.attempt} 次返工。核对原需求，修复已确认的失败项。仅修改 ${review.file}，不改测试。存在争议时用 [BLOCKED] 说明原因。`
        : `Repair ${test.attempt}. Check the original request and fix verified defects only in ${review.file}. Leave tests unchanged. If disputed, report [BLOCKED] with evidence.`
      : development ? zh ? `第 ${test.attempt} 次返工。先运行原命令复现，对照原需求核实反例。优先用标准库修复确认的缺陷，不改用例。若有错误预期，用 [BLOCKED] 指明反例和证据，不要迎合错误预期。`
        : `Repair ${test.attempt}. The original request overrides proposed fixes. Reproduce with the original command, verify the reported case and fix confirmed defects. Prefer built-in libraries. For a flawed test report [BLOCKED] with reproducible evidence. Never change the suite or fit an incorrect expectation.`
      : zh ? '修复本次验收失败，交回原测试复测。' : 'Fix the reported failure for the original retest.' },
    test: { ...revision(test), criteria:zh ? '不改用例和验收标准，汇报实测结果。' : 'Keep the same test cases and criteria. Report observed results.',
      // The original request and latest approved failure are separate context
      // entries. Do not nest previous task envelopes on successive retries.
      text: development
        ? zh ? `第 ${test.attempt} 次复测。按上轮命令原样运行整套测试。报告命令和实测结果，通过用 [PASS]，失败用 [FAIL] 并列出反例，无法执行用 [BLOCKED]。`
          : `Retest ${test.attempt}. Rerun the complete suite with the same command. Report command and result with [PASS], [FAIL] with a counterexample, or [BLOCKED] if unable to run.`
        : (zh ? '实现已返工。按上轮测试报告中的原命令原样复测，禁止修改用例。原验收要求如下。' : 'The implementation was revised. Rerun the previous test command with its original tests unchanged.') +
          '\n' + original.text },
  };
}
export type PairedRepair = NonNullable<ReturnType<typeof pairedRepair>>;
// Reconstruct only what the owner actually specified. The decision is
// still gated by the digest of all failed assertions and the live versions.
export function ownerOutputs(review?: Pick<NonNullable<PairedRepair['review']>,'inputs'|'question'>) {
  if (!review) return;
  try {
    const values: unknown = JSON.parse(review.inputs);
    if (!Array.isArray(values) || !values.length || values.length > 16) return;
    const examples = reviewExamples(review.question,values);
    if (examples?.length === values.length) return examples.map(row=>JSON.parse(row.returnJson) as unknown);
  } catch { /* Invalid or partial records cannot authorize confirmation. */ }
}

// Only the initial delivery records whether the project started empty. Keep
// the same one-write presentation through a second repair only while every
// intervening submission is still attributable to that developer and file.
export function sameFreshEntry(previous: StepRecord, history: readonly StepRecord[],
  lookup: (id:string) => GroupDelivery | undefined) {
  if (previous.key !== 'build' || !previous.file?.endsWith('.cjs')) return false;
  const chain = history.filter(s=>s.turnId===previous.turnId && s.key==='build' && s.attempt<=previous.attempt);
  if (chain.length !== previous.attempt || chain.at(-1)?.delivery !== previous.delivery) return false;
  for (let i=chain.length-1; i>=0; i--) {
    const step = chain[i];
    if (!step || step.attempt !== i+1 || step.to !== previous.to || step.file !== previous.file ||
        step.state !== 'submitted' || !step.output || !step.version || step.automatic || step.independent || step.after.length) return false;
    const row = lookup(step.delivery);
    if (!row || row.id !== step.delivery || row.memberId !== step.to || row.turnId !== step.turnId ||
        row.state !== 'completed' || row.reasonCode || row.triggerMessageId !== step.request ||
        row.outputMessageId !== step.output || row.requestDigest !== digest([step.hash,step.attempt,step.inputs])) return false;
    // An initial missed delivery can be followed by a fresh submission.
    if (row.startedEmpty) return true;
  }
  return false;
}

// Quote only a complete set of user examples matching this reviewed failure.
export function repairExamples(question: string, report: string, proof: {inputsDigest: string; expectedDigest: string}) {
  const inputs = /\n\x60([^\n\x60]+)\x60$/u.exec(report)?.[1];
  if (!inputs || digest(inputs) !== proof.inputsDigest) return;
  const values = ownerOutputs({inputs, question});
  if (!values || digest(values) !== proof.expectedDigest) return;
  const args: unknown[] = JSON.parse(inputs);
  const examples = values.map((value,i) => ({input:args[i], expected:value}));
  const json = JSON.stringify(examples).replace(/[\s\p{Cf}]/gu,
    c => c.split('').map(unit => `\\u${unit.charCodeAt(0).toString(16).padStart(4,'0')}`).join(''));
  if (json.length <= 2048) return json;
}

// The native tool transports JSON inside a string. Some models quote the
// owner's Unicode notation a second time. Only a literal owner example
// for this exact argument can establish that interpretation. Never unescape
// unseen outputs, paths, raw text contracts, or a tester's expression.
export function reviewMatches(review: Pick<NonNullable<PairedRepair['review']>,'inputs'|'question'|'expectedDigest'>, outputs: unknown) {
  if (!Array.isArray(outputs)) return false;
  if (digest(outputs) === review.expectedDigest) return true;
  if (/\\\\|反斜[杠线]|转义序列|原始字符串|路径|\b(?:backslash(?:es)?|escapes?|escaped|literal|raw|paths?)\b/iu.test(review.question)) return false;
  const inputs: unknown = JSON.parse(review.inputs);
  if (!Array.isArray(inputs) || inputs.length !== outputs.length) return false;
  const values = outputs.map((output:unknown,index) => {
    if (typeof output !== 'string' || !output.includes('\\u') ||
        /\\(?!u[\da-f]{4})/iu.test(output)) return output;
    const decoded = output.replace(/\\u([\da-fA-F]{4})/gu,
      (_,hex:string)=>String.fromCharCode(Number.parseInt(hex,16)));
    if (decoded.includes('\\') || /[\ud800-\udfff]/u.test(decoded)) return output;
    const input = JSON.stringify(inputs[index]);
    return exampleVerdict(review.question,input,JSON.stringify(decoded)) === 'matches' ? decoded : output;
  });
  return digest(values) === review.expectedDigest;
}

export function repairSteps(pair: PairedRepair, instruction: string): StepSpec[] {
  if (!pair.test) return [{...pair.build,text:pair.text}];
  return [{ ...pair.build, text:instruction }, pair.test];
}

// Close only a completed rework chain. Other plans (including a third
// publication step) retain their normal review and dispatch capabilities.
export function completedRetest(turnId: string, latest: ReadonlyMap<string, StepRecord>,
  history: StepRecord[], reports: GroupMessage[]) {
  if (latest.size !== 2) return false;
  const test = [...latest.values()].find(s => s.after.length === 1);
  const build = test?.after[0] && latest.get(test.after[0]);
  if (!test || !build || build.after.length || test.to === build.to ||
      [test,build].some(s=>s.turnId !== turnId || s.state !== 'submitted' || s.attempt < 2 ||
        !s.output || !reports.some(report=>report.id === s.output))) return false;
  return history.some(s=>s.turnId === turnId && s.key === test.key && s.to === test.to &&
    s.attempt === test.attempt - 1 && s.reason === 'member-reported-blocker');
}
