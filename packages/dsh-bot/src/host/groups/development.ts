import { companionFile } from './acceptance-suite.js';
import { realpath, lstat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { assertPath } from '../owned-skills/paths.js';
import type { GroupMember, GroupMessage, GroupRecord, GroupTurn } from '../../shared/groups.js';
import { planMembers, requestsDispatch } from './leader-dispatch.js';
import { artifactVersion } from './task-plan.js';
import { digest, OperationError } from '../common/operations.js';
import type { GroupState } from './state.js';
import { supervised } from './supervision.js';
import { recordsEnabled } from './task-records.js';

// Only change the leader's offered plan for a concrete software deliverable.
// The actual assignees must still come from the leader's own tool call.
export function developmentRequest(text: string) {
  const request = text.normalize('NFKC').trim();
  // Keep both step bodies and later repair envelopes within the plan limits.
  if (!request || text.length > 3000) return false;
  const consultation = /[?]|如何|为什么|能否|是否|怎么|举例|假设|解释一下|先.{0,6}(?:方案|分析|计划)|只读|亲自|自己|独自|单独|(?:只|仅)(?:需|要)?(?:给|写方案|分析|讨论|评估|说明|回复|汇报|报告)/u;
  const restricted = /(?:不|别|禁止|暂缓|无需|不必|先别).{0,8}(?:开发|实现|写入|写代码|动手|委派|分派|分工|转交|安排|叫|找|让|交给|指派|协作|测试|验收|执行|运行|(?:改动|修改)(?!输入|参数|原数组)|返工|修复|复测)|(?:等|待|须|需).{0,8}(?:确认|审批|批准|同意)/u;
  const english = /\b(?:suppose|how|why|would|could|explain|discuss|yourself|alone|personally|read.only|plan only|report only|wait for|(?:do not|don't|never)\s+(?:run|delegate|assign|modify|implement|write|test|fix)|(?:no|without)\s+(?:delegat\w+|tests?|changes))\b/iu;
  if (consultation.test(request) || restricted.test(request) || english.test(request)) return false;
  // Only the part before a worked example may establish the requested change.
  // Restrictions above apply to the full message, including every example.
  const parts = request.split(/[。.,;!\n]\s*(?:例如|示例|(?:for\s+)?example\b)(?=[^。;\n]{0,140}(?:返回|输出|结果|=>|->|→|\b(?:returns?|outputs?|yields?)\b))/iu);
  if (parts.some(part=>/例如|示例|\bexample\b/iu.test(part))) return false;
  const instruction = parts[0] ?? '';
  const start = instruction.slice(0,180);
  return /实现|开发|编写|写个|写一个|新增|重构|修复|完成|构建|\b(?:implement|develop|build|write|create|refactor|fix)\b/iu.test(start) &&
    /\.(?:[cm]?[jt]sx?|py|rs|go|java|kt|swift|cpp|rb|php|vue|html|css|sh)\b|代码|模块|组件|接口|脚本|程序|应用|命令行|函数|插件|\b(?:module|script|function|app|api|component|cli|plugin|library)\b/iu.test(instruction);
}

export type Development = { question: string; members: ReadonlyMap<string,string> };
export function developmentTeam(state: GroupState, group: GroupRecord, turn: GroupTurn, owner: GroupMessage | undefined,
  roster: GroupMember[], names: string[]) {
  if (owner?.authorKind !== 'user' || owner.id !== turn.inputMessageId || owner.attachments?.length ||
      owner.hasNonText || turn.replyTo || turn.discussion || turn.delegatedEngines?.length || turn.stoppedMemberIds?.length ||
      !supervised(state,turn) || !recordsEnabled(state,group) || roster.length < 3 ||
      !developmentRequest(owner.text) || roster.some((_,i)=>!names[i]) ||
      requestsDispatch(owner.text,names.filter((_,i)=>roster[i]?.id !== turn.leaderMemberId))) return;
  const team = planMembers(group,turn,roster,names);
  if (team) return { labels:team.labels, plan:{ question:owner.text, members:team.members } };
}

// Require both a literal output name and the user's matching local import.
// Never take a path from a member's answer, an ambiguous list or a bare import.
export function developmentArtifact(question: string) {
  const paths = [...question.matchAll(/\brequire\(\s*(['"])\.\/([A-Za-z0-9_][\w.-]*(?:\/[A-Za-z0-9_][\w.-]*)*\.[cm]?js)\1\s*\)/gu)];
  const path = paths[0]?.[2], index = paths[0]?.index;
  if (!path || path.length > 240 || index === undefined || paths.length !== 1 ||
      path.split('/').some(s=>s.toLowerCase()==='node_modules' || s.endsWith('.'))) return;
  // A versioned runtime clause can appear between the requested filename
  // and its caller. Mask just the runtime's dot in this local copy. Keep
  // filenames (including Node.js), quoted paths and ambiguous lists intact.
  const prefix = question.slice(0,index).replace(
    /(?:(?:环境|运行时|\bruntime)(?:为|是|[:：])?[ \t]*|(?:运行在|支持|\bfor|\bon)[ \t]+)Node\.js(?=[ \t]+v?\d+(?:\.\d+){0,2}(?:$|[\s,，。;；]))/giu,
    match=>match.replace('.', '_'),
  );
  const names = [...prefix.matchAll(/(?:^|[\s\x60'":：])(?:\.\/)?([A-Za-z0-9_][\w./-]*\.[cm]?js)(?=$|[\s,，。;；\x60'"])/gu)];
  if (names.length !== 1 || names[0]?.[1] !== path ||
      !/(?:实现|开发|编写|创建|新增|完成|修复|重构|\b(?:implement|build|create|write|fix|refactor)\b)/iu.test(prefix.slice(0,names[0].index))) return;
  const instruction = prefix.slice(0,names[0].index);
  if (/(?:参考|读取|基于|依赖|使用已有|调用已有|不要修改|\b(?:using|from|based on|read|reference|dependency|import|without changing)\b)/iu.test(instruction)) return;
  return path;
}

// A require() alone does not distinguish a callable export from a
// namespace. Only recognize an explicit, unique direct-function contract.
export function directFunctionExport(request:string) {
  if (request.match(/\bmodule\.exports\s*=/gu)?.length !== 1) return false;
  return /(?:^|[，。；,:;：\n])\s*(?:直接导出函数|directly export (?:the )?function|export (?:the )?function directly)[\s:：\x60]*module\.exports\s*=\s*[a-zA-Z_$][\w$]*[\t \x60]*(?:$|[，。；,;\n]|\.(?=\s|$))/iu.test(request);
}

// Only retry a genuinely absent entry. Do not retry linked, inaccessible,
// empty or changed files.
export async function missingEntry(cwd:string, question:string, file?:string) {
  if (!file || !isAbsolute(cwd) || file !== developmentArtifact(question)) return;
  try {
    let current=await realpath(cwd);
    assertPath(file,current);
    for (const part of file.split('/')) {
      current=join(current,part);
      let stat: import('node:fs').Stats;
      try { stat=await lstat(current); }
      catch (e) { return (e as NodeJS.ErrnoException).code==='ENOENT' ? file : undefined; }
      if (!stat.isDirectory() || stat.isSymbolicLink()) return;
    }
  } catch { return; }
}

// Preserve the original user request in both assignments.
export function developmentSteps(plan: Development, args: {developer:string; tester:string; text?:string}) {
  const build = plan.members.get(args.developer), qa = plan.members.get(args.tester);
  if (!build || !qa || build === qa) throw new OperationError('invalid');
  const zh = /\p{Script=Han}/u.test(plan.question);
  const file = developmentArtifact(plan.question);
  const companion = companionFile(plan.question,file);
  const target = file ? (zh ? `唯一交付入口为 ${file}，不能用其他同名或近似路径替代。\n`
    : `Required entry point: ${file}. Never substitute a similar path.\n`) : '';
  // Only the restricted, user-bound entry can supply a directory hint.
  // This is guidance for the native worker. No path discovery or execution here.
  const directory = file?.includes('/') ? `./${file.slice(0,file.lastIndexOf('/'))}` : '.';
  const inspect = zh ? `只读黑盒验收。首测第一步调用 bash 执行 ls -1 ${directory}。先找同目录配套用例，存在就原样运行并报告实测总数。`
    : `Read-only acceptance. On the first check, call bash with ls -1 ${directory} first. Look for the relevant project tests, run them unchanged and report observed totals.`;
  // On a named companion task the lead selects people. It cannot append
  // new work (for example, directory cleanup) to the owner contract.
  const scope = args.text && !companion ? `\n${zh?'负责人补充 · ':'Focus · '}${args.text}` : '';
  return [
    { key:'build', to:build, ...(file && {file}), text:target+(zh?'在群目录写出精简可运行的实现。先从调用方核对文件相对路径、导出值本身的类型和调用方式。严格遵守输入输出约定，先验证原始容器和每一项的完整结构，再解构取值。不要自加包装层、目录、无用函数或冗长注释。另一位成员负责验收。\n用户需求 · '
      :'Implement in the group working directory. Check exact paths, exported value type, input structure and edge cases. No extra wrappers or directories. Leave acceptance tests to the tester.\nRequest · ')+plan.question+scope,
      criteria:zh?'交付实际文件，简述相对路径和未解决的问题。发现配套测试就原样附上文件路径，不要改写或补充示例。':'Deliver the actual files. Copy exact relative paths, including any relevant test file paths. State blockers. Do not add code examples.' },
    { key:'qa', to:qa, after:['build'], text:target+(companion ? (zh
      ? `独立黑盒验收。若获准创建 ${companion}，用 node:test 和 node:assert/strict 自行编写有明确预期值的用例，覆盖边界、组合和异常。否则按只读要求执行。不得代修。失败就停下报告反例。\n用户需求 · `
      : `Independent acceptance. If authorized, create ${companion} with node:test and node:assert/strict. Check boundaries, combinations and errors. Otherwise follow the read-only instructions. Never fix the implementation. Stop on failure.\nRequest · `)
      : inspect+(zh?'没有配套测试才用一条简短的内联命令。Node 用单引号包围代码，路径用双引号，加载接口一次，用 assert.deepStrictEqual 和 assert.throws 验证边界、组合、异常，全部通过才打印 PASS。禁止写文件、代修、多行重定向和 eval。仅打印返回值不算验收。失败停下报告反例。\n用户需求 · '
      :' Only if absent, run one short command with inline assertions on the public API for boundaries, combinations and invalid inputs. Use standard assertions like assert.deepStrictEqual and assert.throws. Print PASS only after success. Printing values alone is not a check. No writes, fixes, heredocs or eval. Stop on failure.\nRequest · '))+plan.question,
      criteria:zh?'报告原命令全文和真实结果。失败用 [FAIL] 列出输入、预期和实际。无法执行用 [BLOCKED]，通过用 [PASS]。':'Report the exact command and observed result. Use [FAIL] with input, expected and actual, [BLOCKED] if unable to run, or [PASS].' },
  ];
}

// Conflicting opening verdicts do not authorize a repair or establish success.
// Later lines can legitimately quote earlier failures.
export function conflictingVerdict(report: string) {
  const title = report.trimStart().split('\n',1)[0] ?? '';
  const marks = title.toUpperCase().match(/\[(?:FAIL|BLOCKED|PASS)\]/gu);
  return new Set(marks).size > 1;
}

// Only digests leave this check. For a simple relative test script, bind both
// the command and the script contents. A new script cannot clear a prior failure.
export async function checkFingerprints(cwd:string, turnId:string, commands:ReadonlySet<string>) {
  const result:string[] = [];
  for (const command of commands) {
    const cd = /^cd[ \t]+(['"]?)([^'"\s;&|]+)\1[ \t]*&&[ \t]*/u.exec(command);
    const relative = command.slice(cd?.[0].length ?? 0).replace(/[ \t]+2>&1$/u,'');
    const file = /^(?:node(?:\s+--test)?|python3?)\s+(['"]?)(?:\.\/)?([\w./-]+\.(?:[cm]?js|py))\1$/u.exec(relative)?.[2];
    const directory = cd?.[2]?.replace(/\/$/u,'');
    const script = file && directory && directory !== '.' && directory !== cwd
      ? `${directory.replace(/^\.\//u,'')}/${file}` : file;
    // Ad hoc inline assertions may document a first pass. A failed guess
    // without a versioned test file must never authorize an editable repair.
    if (!script) return;
    try { result.push(digest([turnId,command,await artifactVersion(cwd,script)])); }
    catch { return; }
  }
  return result;
}
