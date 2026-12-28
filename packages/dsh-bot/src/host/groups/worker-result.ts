import { isSuiteReminder } from './suite-reminder.js';
import { runtimeFailures } from './expectation-review.js';
import { suiteCommand, suiteDirectoryDenial, suiteEditDenial, suiteReadDenial, suiteNotWrittenDenial, maxSuiteWriteErrors, suiteWriteCheck, suiteHash, type AcceptanceSuite } from './acceptance-suite.js';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { SessionId, type SessionEvent } from '@deepseek-ai/dsh-session';
import type { UserMessage } from '@deepseek-ai/dsh-llm';
import type { SubagentResult } from '@deepseek-ai/dsh-subagent';
import { isNativeAmbientMessage } from '../common/native-ambient-source.js';
import { digest } from '../common/operations.js';
import { untilAbort } from './recall-sessions.js';
import type { GroupState } from './state.js';

/** A retained input prevents native settlement. Only match the latest terminal
 * turn, and only if that turn claimed the exact accepted input and put it back. */
function blockedInputs(events: readonly SessionEvent[]) {
  const last = events.findLast(e => e.type === 'turn/start' || e.type === 'turn/end');
  if (last?.type !== 'turn/end' || last.data.reason.kind !== 'blocked') return [];
  const queues: Record<'next-step' | 'next-turn', UserMessage[]> = { 'next-step': [], 'next-turn': [] };
  const claimed = new Map<string, UserMessage>();
  let current = false;
  for (const e of events) {
    if (e.type === 'turn/start') { current = e.data.turn === last.data.turn; claimed.clear(); }
    if (e.type === 'step/start') claimed.clear(); // The preceding claim was admitted.
    if (e.type === 'turn/end') current = false;
    if (e.type !== 'agent/inbox/spliced') continue;
    const { target, start, removedCount = 0, inserted, outcome } = e.data;
    const queue = queues[target];
    if (start < 0 || start + removedCount > queue.length) return [];
    for (const message of queue.splice(start, removedCount, ...inserted)) {
      if (current && outcome !== 'canceled') claimed.set(message.id, message);
      else claimed.delete(message.id);
    }
  }
  return [...queues['next-turn'], ...queues['next-step']].filter(m => isDeepStrictEqual(claimed.get(m.id), m));
}

/** DSH can finish a turn as blocked yet keep the activation open while its inbox
 * is nonempty. Keep native results authoritative for all other termination paths. */
export async function workerResult(state: GroupState, childId: string, inputId: string | undefined,
  result: Promise<SubagentResult>, signal: AbortSignal, admission: AbortController) {
  const worker = state.workers.get(childId);
  const agent = inputId && worker ? state.ctx.agents.get(SessionId(childId)) : undefined;
  if (admission.signal.aborted || !agent || !worker || !inputId || (worker.agent && worker.agent !== agent) ||
      agent.session.id !== childId || agent.session.header.parentSession !== worker.rootId ||
      agent.session.header.agentPreset !== worker.presetId) return untilAbort(() => result, signal);
  const refusal: SubagentResult = { output: [], stopReason: 'refusal' };
  const deliveryId = worker.deliveryId;
  const owns = (message: UserMessage) => {
    if (message.id === inputId) return true;
    const source = message.source;
    if (source.kind !== 'user' || !('rpcId' in source) || !source.rpcId || !message.id) return false;
    const pending = worker.followupInputs?.get(source.rpcId);
    if (!pending || (pending.id && pending.id !== message.id) || pending.digest !== digest(message.content)) return false;
    // The native step can run before prompt returns its receipt. The group
    // persisted the exact operation and destination before dispatching it.
    return state.table('turns').get(worker.turnId)?.followups?.some(row =>
      row.operationId === source.rpcId && row.deliveryId === deliveryId &&
      (row.state === 'dispatching' || (row.state === 'accepted' && row.childMessageId === message.id)));
  };
  let retained: UserMessage[] = [];
  let refuse!: () => void;
  const blocked = new Promise<SubagentResult>(resolve => { refuse = () => resolve(refusal); });
  const check = () => {
    if (signal.aborted || admission.signal.aborted || state.workers.get(childId) !== worker ||
        worker.deliveryId !== deliveryId || state.ctx.agents.get(agent.id) !== agent) return;
    retained = blockedInputs(agent.session.snapshotEvents()).filter(owns);
    if (retained.length) {
      admission.abort();
      refuse();
    }
  };
  const off = agent.ctx.effect(() => agent.ctx.on('session/event', (session, e) => {
    if (session === agent.session && (e.type === 'turn/end' && e.data.reason.kind === 'blocked' ||
        e.type === 'agent/inbox/spliced' && e.data.inserted.length)) check();
  }), 'dsh-bot: exact blocked group input');
  try {
    check(); // A pre-step hook can reject before startActivation returns.
    const value = await untilAbort(() => Promise.race([result, blocked]), signal);
    // A resumed worker has no activation handle. Hosts without drainChildren
    // can release it by cancelling only the exact, already refused delivery.
    if (value === refusal && worker.resumeAllowed && typeof state.ctx.subagents.drainChildren !== 'function' &&
        state.ctx.agents.get(agent.id) === agent && state.workers.get(childId) === worker && worker.deliveryId === deliveryId) {
      for (const message of retained) agent.inbox.remove(message.id);
    }
    return value;
  } finally { off(); }
}

/** A worker session may be reused for a repair. Only count a native decision
 * paired with an ask after this delivery's accepted input in the same turn. */
export function nativeApprovalDenied(events: readonly SessionEvent[], inputId?: string) {
  if (!inputId) return false;
  const index = events.findLastIndex(event => event.type === 'user/message' && event.data.id === inputId);
  if (index < 0) return false;
  const pending = new Set<string>();
  for (let i = index + 1; i < events.length; i++) {
    const event = events[i];
    if (!event || event.type === 'turn/start' || event.type === 'turn/end') break;
    if (event.type === 'approval/asked') pending.add(event.data.id);
    if (event.type === 'approval/decided' && pending.delete(event.data.id) && event.data.outcome !== 'allowed-once') return true;
  }
  return false;
}

// A read, a failed write or an earlier delivery on a reused session cannot
// substantiate a claim that this request created a file.
export function writeReceipt(events: readonly SessionEvent[], inputId?: string,
  target?: { cwd:string; entry:string; version:string }) {
  if (!inputId) return false;
  const from = events.findLastIndex(e => e.type === 'user/message' && e.data.id === inputId);
  if (from < 0) return false;
  const pending = new Set<string>();
  for (const e of events.slice(from + 1)) {
    if (e.type === 'turn/start' || e.type === 'turn/end') break;
    if (e.type === 'tool/call' && ['write', 'edit', 'apply_patch'].includes(e.data.name)) {
      // A named implementation receipt needs a complete write of these
      // exact bytes. A patch alone cannot attest to the resulting file.
      if (target) {
        if (e.data.name !== 'write') continue;
        try {
          const args: unknown = JSON.parse(e.data.arguments);
          if (!args || typeof args !== 'object' || !('content' in args) || typeof args.content !== 'string' ||
              !('file_path' in args) || typeof args.file_path !== 'string' ||
              ![target.entry,`./${target.entry}`,join(target.cwd,target.entry)].includes(args.file_path) ||
              suiteHash(args.content) !== target.version) continue;
        } catch { continue; }
      }
      pending.add(e.data.callId);
    }
    if (e.type === 'tool/result' && pending.delete(e.data.message.toolCallId) && !e.data.message.isError) return true;
  }
  return false;
}

// This is a display distinction only. A file receipt without a command is
// never a test verdict. Do not imply that an attempted command is safe to repeat.
export function wroteTestsWithoutRun(events: readonly SessionEvent[], inputId: string | undefined, suite: AcceptanceSuite) {
  if (!suite.author || !suite.startedEmpty || !suite.version || !inputId ||
      !writeReceipt(events,inputId,{cwd:suite.cwd,entry:suite.file,version:suite.version})) return false;
  const from = events.findLastIndex(e => e.type === 'user/message' && e.data.id === inputId);
  for (const e of events.slice(from+1)) {
    if (e.type === 'turn/end') return e.data.reason.kind === 'completed';
    if (e.type === 'turn/start' || e.type.startsWith('approval/')) return false;
    if (e.type === 'tool/call' && e.data.name !== 'write') return false;
    if (e.type === 'assistant/message' && e.data.message.content.some(c=>c.type==='tool-call' && c.name !== 'write')) return false;
  }
  return false;
}

// A coordinator may describe its next call and then finish without making it.
// Only a complete native text-only turn can be prompted once more. Never
// replay a tool, an approval, a refusal or a run with an uncertain outcome.
export function unissuedIntent(events: readonly SessionEvent[], inputId?: string, singleAction = false) {
  if (!inputId) return false;
  const from = events.findLastIndex(e => e.type === 'user/message' && e.data.id === inputId);
  if (from < 0) return false;
  let intent = false;
  for (const e of events.slice(from + 1)) {
    if (e.type === 'turn/end') return intent && e.data.reason.kind === 'completed';
    if (e.type === 'turn/start' || e.type.startsWith('approval/') || e.type.startsWith('tool/')) return false;
    if (e.type !== 'assistant/message') continue;
    const content = e.data.message.content;
    if (content.some(b => b.type !== 'text' && b.type !== 'reasoning')) return false;
    const text = content.map(b=>b.type==='text'?b.text:'').join('');
    // A constrained planning or repair step has only one available action.
    // A completed text answer cannot have sent it, regardless of wording.
    // Request a fresh decision, never dispatch the text on the model's behalf.
    if (!text.trim() || /[?？]|无法|不允许|不能|拒绝|确认|审批|批准|未授权|不要修复|暂不|等待|受阻|阻塞|\b(?:blocked|cannot|denied|unable|approval|refused?|permission|confirm|wait)\b/iu.test(text)) return false;
    intent = singleAction || /(?:现在|立即|需要|将|让我).{0,18}(?:调用|使用).{0,15}group_message|\b(?:I will|I need to|let me)\s+(?:now )?(?:call|use)\s+.{0,5}group_message/iu.test(text);
  }
  return false;
}

// A text-only answer is not evidence for an explicitly assigned CLI check.
// Recognize simple invocations only. Never execute or reconstruct a command.
export function requestedRuntime(question: string) {
  if (/不要运行|无需执行|禁止执行|禁止运行|不必运行|无需运行|举例|如何运行|\b(?:example|do not run|never run|how to run)\b/iu.test(question)) return;
  return /(?:运行|执行|\b(?:run|execute)\s+)(?:\s*bash)?\s*(?:命令)?[\s:*：\x60'"“]*(node|python3?|pytest|npm|pnpm|bun|deno|cargo|go)\s+\S/iu.exec(question)?.[1]?.toLowerCase();
}

export function runtimeReceipt(events: readonly SessionEvent[], inputId: string | undefined, runtime: string) {
  if (!inputId) return false;
  const from = events.findLastIndex(e=>e.type==='user/message' && e.data.id===inputId);
  if (from < 0) return false;
  const pending = new Set<string>();
  for (const e of events.slice(from+1)) {
    if (e.type==='turn/start' || e.type==='turn/end') break;
    if (e.type==='assistant/message') {
      for (const block of e.data.message.content) {
        if (block.type!=='tool-call' || block.name!=='bash') continue;
        let command: unknown;
        try { command = JSON.parse(block.arguments).command; } catch { continue; }
        if (typeof command !== 'string') continue;
        const executable = /^\s*(?:cd\s+[^;&|\n]+\s*&&\s*)?(?:\/[^\s]+\/)?(\w+)\s+\S/u.exec(command)?.[1];
        if (executable === runtime) pending.add(block.id);
      }
    }
    if (e.type==='tool/result' && pending.delete(e.data.message.toolCallId) && !e.data.message.isError) return true;
  }
  return false;
}

// Inline probes often print an example while debugging. Require an assertion
// or a conditional failure. Do not count the text of a printed string.
function inlineCheck(source: string, python: boolean) {
  if (/\b(?:writeFileSync|writeFile|write_text|write_bytes|open\([^)]*,\s*["'](?:w|a))/u.test(source)) return false;
  const code = source.replace(/\brequire\(\s*['"](?:node:)?assert(?:\/strict)?['"]\s*\)/gu, 'assert')
    .replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|\x60(?:[^\x60\\]|\\.)*\x60/gu, '""');
  if (python) return /(?:^|[;\n])\s*assert(?:\s+|\()/u.test(code) ||
    /\bif\b[^:]+:\s*(?:raise\s+\w+|(?:sys\.)?exit\(\s*[1-9]\d*\s*\))/u.test(code);
  return /(?:^|[^.\w])assert(?:\.\w+)*\s*\(/u.test(code) ||
    /\bif\s*\([^;]+\)\s*\{?\s*(?:throw\s+|process\.(?:exit\(\s*[1-9]\d*\s*\)|exitCode\s*=\s*[1-9]\d*))/u.test(code);
}

// Only recognize direct test invocations. In particular, a shell pipeline or
// fallback can report success even when the test process failed.
function directCommand(raw: string) {
  return raw.replace(/[ \t]+2>&1$/u,'').replace(/^cd[ \t]+[^;&|\n<>$\x60]+?&&[ \t]*/u, '')
    .replace(/^\/[\w./-]*\//u, '');
}

function isVerificationCommand(raw: string) {
  const command = directCommand(raw);
  const inline = /^(?:node\s+(?:-e|--eval)|python3?\s+-c)\s+(?:'([^']+)'|"((?:[^"\\$\x60]|\\.)+)")$/u.exec(command);
  if (inline) return inlineCheck(inline[1] ?? inline[2] ?? '', command.startsWith('python'));
  // A single quoted delimiter disables shell interpolation. Never accept
  // another command after the first closing delimiter.
  const here = /^(node|python3?)[ \t]+(?:-[ \t]+)?<<[ \t]*(['"])([A-Za-z_]\w*)\2[ \t]*\n/u.exec(command);
  if (here) {
    const lines = command.slice(here[0].length).split('\n');
    return lines.pop() === here[3] && !lines.includes(here[3] ?? '') &&
      inlineCheck(lines.join('\n'),here[1] !== 'node');
  }
  if (/[;&|\n<>$\x60\\]/u.test(command)) return false;
  return /^node\s+(?:--test|["']?[^-\s"']\S*\.[cm]?js["']?)(?:\s|$)/u.test(command) ||
    /^python3?\s+(?:-m\s+(?:pytest|unittest)|["']?[^-\s"']\S*\.py["']?)(?:\s|$)/u.test(command) ||
    /^(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test|(?:go|cargo|deno)\s+test|pytest|vitest|jest)(?:\s|$)/u.test(command);
}

function verificationCommand(raw: string, suite?: AcceptanceSuite) {
  let args: { command?: unknown; run_in_background?: unknown; workdir?: unknown };
  try { args = JSON.parse(raw); } catch { return; }
  if (suite) return suiteCommand(suite,args);
  if (typeof args?.command !== 'string' || args.run_in_background) return;
  const command = args.command.trim();
  if (!isVerificationCommand(command)) return;
  if (args.workdir === undefined || args.workdir === '.' || args.workdir === './') return command;
  // Native bash can change directories separately from the command string.
  // Keep the directory in the receipt and script digest. This key only goes
  // to the existing cd parser, never to a shell. Ambiguous locations cannot
  // clear a failure, even when a later call has the same basename.
  if (typeof args.workdir !== 'string' || /^cd\s/u.test(command) ||
      !/^(?:\.\/)?[\p{L}\p{N}_][\p{L}\p{N}_.-]*(?:\/[\p{L}\p{N}_][\p{L}\p{N}_.-]*)*\/?$/u.test(args.workdir)) return null;
  const directory = args.workdir.replace(/^\.\//u,'').replace(/\/$/u,'');
  return `cd ${directory} && ${command}`;
}

// Some hand-written runners print their failure count and still exit zero.
// Match summary lines, not arbitrary mentions of past or expected failures.
function verificationFailed(output: string) {
  if (/(?:^|\n)\[exit code: [1-9]\d*\]$/u.test(output) || /^\s*\[FAIL\]/imu.test(output)) return true;
  const summary = output.split(/\r?\n/u).at(-1)?.trim() ?? '';
  return /^(?:有\s*)?[1-9]\d*\s*项测试失败[！!]\s*FAIL$/iu.test(summary) ||
    /^(?:\d+ passed[,，]?\s+)?[1-9]\d* failed(?:[,，]?\s+\d+ (?:passed|skipped))?[.!]?$/iu.test(summary) ||
    /^(?:测试(?:完成|结果)\s*[:：]\s*)?(?:通过\s*[:：]?\s*\d+\s*(?:个|项)?\s*[,，]\s*)?失败\s*[:：]?\s*[1-9]\d*\s*(?:个|项)?[。！]?$/u.test(summary);
}

// The inline checker itself did not compile. A syntax error in a required
// module or an assertion from a running checker still counts as a real failure.
function inlineSetupError(command: string, output: string) {
  const direct = directCommand(command);
  // Some shells create temporary files before feeding even a quoted
  // heredoc to stdin. The read-only sandbox can reject that setup.
  if (/^(?:node|python3?)[ \t]+(?:-[ \t]+)?<</u.test(direct) &&
      /^\[stderr\]\r?\nbash: cannot create temp file for here document: Operation not permitted\r?\n\[sandbox: file access denied under read-only mode\]/u.test(output) &&
      /\[exit code: 1\]$/u.test(output)) return true;
  return /^node\s+(?:-e|--eval)\s/u.test(direct) &&
    /^(?:\[stderr\]\r?\n)?\[eval\]:\d+\r?\n[^\n]*\n[ \t]*\^+\s*\nSyntaxError: [^\n]+\n\s+at makeContextifyScript \(node:internal\/vm:/u.test(output) &&
    /\[exit code: 1\]$/u.test(output);
}

// A receipt proves a command ran, not that its assertions cover the request.
// A failure can only be cleared by the same command started after that result.
// Node's spec and TAP reporters must agree with the process verdict. A
// skipped, empty or truncated run is not a passing acceptance receipt.
function nodeTotals(output: string, failed: boolean, suite: AcceptanceSuite) {
  const file = suite.file;
  // node --test also reports a plain script as one passing file. Require
  // named cases, and never send a file loading error back as an assertion.
  const cases = output.split(/^✖ failing tests:/mu,1)[0] ?? '';
  const names = [...cases.matchAll(/^(?:[✔✖] (.+?) \([\d.]+ms\)|(?:not )?ok \d+ - (.+))$/gmu)];
  if (!names.length || names.some(m => (m[1] ?? m[2])?.endsWith(file.split('/').at(-1) ?? file)) ||
      /^(?:ℹ|#) (?:skipped|cancelled|todo) [1-9]/mu.test(output)) return;
  const counts = new Map<string,number>();
  for (const [,name,value] of output.matchAll(/^(?:ℹ|#) (tests|pass|fail) (\d+)\s*$/gmu)) {
    if (!name || counts.has(name)) return;
    counts.set(name,Number(value));
  }
  const fail = counts.get('fail'), pass = counts.get('pass');
  if (fail === undefined || pass === undefined || counts.get('tests') !== names.length || pass+fail !== names.length ||
      names.filter(m=>/^(?:✖|not ok)/u.test(m[0])).length !== fail) return;
  // A single AssertionError also prints the code in its heading. Count
  // only the diagnostic code fields, one per failed case. A mixed suite
  // with a broken test cannot establish a replayable implementation fix.
  const assertions = output.match(/^[ \t]+code: ['"]ERR_ASSERTION['"],?[ \t]*$/gmu)?.length ?? 0;
  if ((fail>0) !== failed) return;
  // A crash at the same entry point is evidence of a failed run, never
  // authorization by itself. Each counterexample still requires review.
  if (assertions === fail || !assertions && runtimeFailures(output,fail,suite)) return {fail,pass};
}

export function verificationEvidence(events: readonly SessionEvent[], inputId: string | undefined, suite?: AcceptanceSuite,
  onFailure?: (diagnostic:{text:string;count:number})=>void,
  onTotals?: (counts:{pass:number;fail:number})=>void) {
  if (!inputId) return;
  const from = events.findLastIndex(e => e.type === 'user/message' && e.data.id === inputId);
  if (from < 0) return;
  let write: { id:string; version:string } | undefined;
  let expected: string | undefined;
  let writeErrors = 0;
  const deniedIds = new Set<string>();
  let suiteVersion = suite?.author ? undefined : suite?.version;
  let denialCall: { name:string; id:string; args:string; denial:{reason:string;info:{name:string;code:string}}; called:boolean } | undefined;
  let deniedAction = false;
  const approvals = new Set<string>();
  const suiteCalls = new Set<string>();
  let diagnostic: {text:string;count:number} | undefined;
  let invalidCheck: string | undefined;
  const pending = new Map<string, { command: string; priorFailure: string | undefined; invalidCheck?: string }>();
  const failures = new Map<string, string>();
  const observed = new Set<string>();
  let totals: {pass:number;fail:number} | undefined;
  let reminded = false;
  for (const e of events.slice(from + 1)) {
    if (e.type === 'user/message' && isSuiteReminder(suite,e.data)) {
      if (reminded || pending.size || approvals.size || observed.size || write || denialCall) return;
      reminded = true;
      continue;
    }
    if (e.type === 'turn/start' || e.type === 'turn/end') break;
    if (e.type === 'user/message' && (!e.data.source || !isNativeAmbientMessage(e.data))) break;
    if (suite && e.type === 'approval/asked') {
      if (denialCall) return;
      approvals.add(e.data.id);
    }
    if (suite && e.type === 'approval/decided' &&
        (e.data.outcome !== 'allowed-once' || !approvals.delete(e.data.id))) return;
    if (suite && e.type === 'tool/call' && deniedIds.has(e.data.callId)) return;
    if (suite && e.type === 'tool/call' && (e.data.name === 'edit' || denialCall)) {
      if (!denialCall || denialCall.name !== e.data.name || denialCall.called || denialCall.id !== e.data.callId || denialCall.args !== e.data.arguments) return;
      denialCall.called = true;
    }
    if (e.type === 'assistant/message') {
      for (const block of e.data.message.content) {
        if (block.type !== 'tool-call') continue;
        if (suite) {
          if (!block.id || suiteCalls.has(block.id) || denialCall) return;
          suiteCalls.add(block.id);
          if (block.name === 'read' && suite.author && !suite.startedEmpty && !suiteVersion && !write) {
            try {
              const denial = suiteReadDenial(suite,JSON.parse(block.arguments));
              if (denial) {
                if (deniedAction || approvals.size) return;
                denialCall = { name:block.name, id:block.id, args:block.arguments, denial, called:false };
              }
            } catch { return; }
            continue;
          }
          if (block.name === 'edit' || block.name === 'bash' && (!suiteVersion || !verificationCommand(block.arguments,suite))) {
            if (deniedAction || write || approvals.size || observed.size || pending.size) return;
            if (!suiteVersion && (block.name !== 'bash' || !writeErrors)) return;
            try {
              const check = !suiteVersion ? suiteNotWrittenDenial : block.name === 'edit' ? suiteEditDenial : suiteDirectoryDenial;
              const denial = check(suite,JSON.parse(block.arguments));
              if (!denial) return;
              denialCall = { name:block.name, id:block.id, args:block.arguments, denial, called:false };
            } catch { return; }
            continue;
          }
          if (block.name !== 'bash' && block.name !== 'write') return;
        }
        if (suite && block.name === 'write') {
          if (!suite.author || write || suiteVersion || !block.id) return;
          try {
            const check = suiteWriteCheck(suite,JSON.parse(block.arguments),expected);
            if (!check) return;
            if (check.kind === 'valid') {
              write = {id:block.id,version:check.version};
            } else {
              if (approvals.size || ++writeErrors >= maxSuiteWriteErrors) return;
              expected = check.expected;
              denialCall = {name:block.name,id:block.id,args:block.arguments,denial:check.denial,called:false};
            }
          } catch { return; }
          continue;
        }
        if (block.name !== 'bash') continue;
        const command = verificationCommand(block.arguments,suite);
        if (suite && (!suiteVersion || command !== suite.command || observed.size || pending.size)) return;
        if (command === null) return;
        if (!command) continue;
        if (!block.id || pending.has(block.id)) return;
        pending.set(block.id, { command, priorFailure: failures.get(command), invalidCheck });
      }
    }
    if (e.type === 'tool/result') {
      const { message, error } = e.data;
      // A rejected operation grants nothing. Require its native pre-dispatch
      // identity, then wait for a separate foreground test and its result.
      if (deniedIds.has(message.toolCallId)) return;
      if (denialCall && message.toolCallId === denialCall.id) {
        if (!denialCall.called || !message.isError || e.data.meta !== undefined ||
            !isDeepStrictEqual(error,denialCall.denial.info) || message.content.length !== 1 ||
            message.content[0]?.type !== 'text' || message.content[0].text !== `Error: ${denialCall.denial.reason}`) return;
        deniedIds.add(denialCall.id);
        if (denialCall.name !== 'write') deniedAction = true;
        denialCall = undefined;
        continue;
      }
      if (write && message.toolCallId === write.id) {
        if (error || message.isError || !message.content?.length) return;
        suiteVersion = write.version;
        write = undefined;
        continue;
      }
      if (suite && (error || message.isError || denialCall)) return;
      const call = pending.get(message.toolCallId);
      if (!call || error || message.isError || !message.content?.length) continue;
      const raw = message.content.map(b => b.type === 'text' ? b.text : '').join('');
      const output = raw.trim();
      if (inlineSetupError(call.command, output)) {
        pending.delete(message.toolCallId);
        invalidCheck = message.toolCallId;
        continue;
      }
      if (!output || /^(?:started background job |\[(?:sandbox:|timed out |still running |stopped:|killed by signal:))/mu.test(output)) continue;
      pending.delete(message.toolCallId);
      if (call.invalidCheck === invalidCheck) invalidCheck = undefined;
      const failed = verificationFailed(output);
      if (suite) {
        totals = nodeTotals(output,failed,suite);
        if (!totals) return;
        if (failed && onFailure) diagnostic = {text:raw,count:totals.fail};
      }
      // Existing projects can use their own runner. A direct Node invocation
      // that explicitly reports zero passes cannot verify an implementation.
      if (!suite && !failed && /^node\s+--test(?:\s|$)/u.test(directCommand(call.command)) &&
          /^(?:ℹ|#) (?:tests|pass) 0\s*$/mu.test(output)) return;
      observed.add(call.command);
      if (failed) {
        failures.set(call.command, message.toolCallId);
      } else {
        if (call.priorFailure === failures.get(call.command)) failures.delete(call.command);
      }
    }
  }
  if (!observed.size || pending.size || approvals.size || (invalidCheck && !failures.size)) return;
  // Keep raw output transient and out of persisted receipts and group messages.
  if (diagnostic) onFailure?.(diagnostic);
  if (totals) onTotals?.(totals);
  return { verdict: failures.size ? 'fail' as const : 'pass' as const, observed, ...(suiteVersion && { suiteVersion }) };
}

export function verificationReceipt(events: readonly SessionEvent[], inputId: string | undefined) {
  return verificationEvidence(events,inputId)?.verdict;
}

// Treat a failing test as unresolved even if the specialist paraphrases its
// verdict. A command must be paired with its own result in this exact turn.
// Do not copy local command output into the group or infer anything from a
// non-zero exit alone (grep, probes and intentional failures use those too).
export function failedTestCommand(events: readonly SessionEvent[], inputId: string | undefined, step?: {after:readonly string[]}) {
  if (!inputId || !step?.after.length) return false;
  const from = events.findLastIndex(e=>e.type==='user/message' && e.data.id===inputId);
  if (from < 0) return false;
  let last: string | undefined;
  let failed = false;
  for (const e of events.slice(from+1)) {
    if (e.type==='turn/start' || e.type==='turn/end') break;
    if (e.type==='assistant/message') {
      for (const block of e.data.message.content) {
        if (block.type==='tool-call' && block.name==='bash') {
          last=block.id;
          failed=false;
        }
      }
    }
    if (last && e.type==='tool/result' && e.data.message.toolCallId===last) {
      const output = e.data.message.content.map(b=>b.type==='text'?b.text:'').join('').trim();
      failed = /^\[FAIL\](?:\s|$)/iu.test(output) && /\[exit code: [1-9]\d*\]$/u.test(output);
      last=undefined;
    }
  }
  return failed;
}
