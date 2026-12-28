import { isSpeechReminder, registerSpeechReminder, isDispatchReminder, isImplementationReminder, isSuiteReminder, missingSuiteCall, registerDispatchReminder, registerImplementationReminder, registerSuiteReminder } from '../src/host/groups/suite-reminder.js';
import type { WorkerBinding } from '../src/host/groups/worker-tool.js';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { UserMessage } from '@deepseek-ai/dsh-llm';
import { digest } from '../src/host/common/operations.js';
import { repairExamples, reviewMatches, sameFreshEntry } from '../src/host/groups/leader-repair.js';
import type { GroupDelivery } from '../src/shared/groups.js';
import type { StepRecord } from '../src/shared/task-plan.js';
import { suiteDirectoryDenial, suiteEditDenial, suiteReadDenial, suiteNotWrittenDenial, suiteWriteCheck, suiteFormatError, suiteHash } from '../src/host/groups/acceptance-suite.js';
import { checkFingerprints, developmentArtifact, developmentRequest, developmentSteps } from '../src/host/groups/development.js';
import { coordinationScope, coordinationTool, recipientDirectory, requestsDispatch } from '../src/host/groups/leader-dispatch.js';
import type { SessionEvent } from '@deepseek-ai/dsh-session';
import { expect, it } from 'vitest';
import { failedTestCommand, nativeApprovalDenied, requestedRuntime, runtimeReceipt, unissuedIntent, verificationEvidence, verificationReceipt, writeReceipt, wroteTestsWithoutRun } from '../src/host/groups/worker-result.js';

it('recognizes a doubly quoted Unicode output only against the exact owner example', () => {
  const a = '\u2002A\u2002', quoted = '\\u2002A\\u2002';
  const proof = { question:"产品要求：'\\u2002A\\u2002' → '\\u2002A\\u2002'。",
    inputs:JSON.stringify([a,'first last']),expectedDigest:digest([a,'first last']) };
  const review = [quoted,'first last'];
  expect(reviewMatches(proof,review)).toBe(true);
  expect(reviewMatches(proof,[a,'first last'])).toBe(true);
  expect(reviewMatches(proof,['A','first last'])).toBe(false);
  expect(reviewMatches(proof,[quoted,'first  last'])).toBe(false);
  expect(reviewMatches(proof,[quoted])).toBe(false);
  expect(reviewMatches(proof,[quoted.replace('2002','2003'),'first last'])).toBe(false);
  expect(reviewMatches({...proof,inputs:JSON.stringify(['A','first last'])},review)).toBe(false);
  expect(reviewMatches({...proof,expectedDigest:digest([quoted,'first last'])},[a,'first last'])).toBe(false);
  for (const question of ['原样保留所有字符。',"产品要求：'\\u2002A\\u2002' → 'A'。",
    `保留反斜杠。${proof.question}`, "产品要求：'\\u2002A\\u2002' → '\\\\u2002A\\\\u2002'。"])
    expect(reviewMatches({...proof,question},review)).toBe(false);
});

function event(type: string, id: string, outcome?: string) {
  return { type, data: { id, outcome } } as unknown as SessionEvent;
}
const input = event('user/message', 'current');
const ask = event('approval/asked', 'operation');
const reject = event('approval/decided', 'operation', 'rejected');
const end = event('turn/end', 'one');

it.each(['rejected', 'unavailable', 'cancelled'])('keeps native approval %s scoped to the exact work item', outcome => {
  const denied = event('approval/decided', 'operation', outcome);
  expect(nativeApprovalDenied([input, ask, denied, end], 'current')).toBe(true);
  expect(nativeApprovalDenied([input, ask, denied, end], 'other')).toBe(false);
});

it('does not infer refusal from a prior run, a missing decision or another approval', () => {
  for (const events of [
    [ask, reject, end, input], [input, ask, end, reject], [input, ask, event('turn/start', 'next'), reject],
    [input, ask], [input, reject], [input, ask, event('approval/decided', 'other', 'rejected')],
    [input, ask, event('approval/decided', 'operation', 'allowed-once')],
  ]) expect(nativeApprovalDenied(events, 'current')).toBe(false);
});

it('recognizes explicit named work without interpreting examples or a refused delegation as dispatch', () => {
  const peers = ['开发 Bot', 'QA Bot'];
  for (const text of ['请总管同时分派，开发 Bot 负责实现。', '请实际分工。先派开发 Bot 完成任务。', 'Please delegate this to QA Bot.',
    '请分别委派开发 Bot 计算 18 × 7，QA Bot 计算 126 ÷ 7，再汇总两份实际结果。只做计算，不要创建文件。',
    '请分别委派开发 Bot 从「甲、乙、丙」中找出第二个字，QA Bot 从「红、黄、蓝」中找出最后一个字。',
    '请让开发 Bot 统计“苹果”出现的次数，让 QA Bot 复核。',
    'Delegate to QA Bot the word count for "a b c".',
    '分别让开发 Bot 和 QA Bot 算一次。'])
    expect(requestsDispatch(text, peers)).toBe(true);
  for (const text of ['不要分工，开发 Bot 暂时不用参与。', '举例如何分派给开发 Bot？','总结上次开发 Bot 的任务。',
    '请别分别委派开发 Bot 和 QA Bot。', '不要分别让 QA Bot 和开发 Bot 分工。', '开发 Bot 别委派。请自己做。',
    '请解释“委派给开发 Bot”的含义。', '请分别委派「开发 Bot」这个名称合适吗？',
    '请委派 QA Bot 核对“价钱”，但不要分工。', '请委派「开发 Bot 计算」这句话是示例。',
    '请委派开发 Bot 分析「未关闭的引号', '请委派「开发 Bot 执行」',
    '请委派开发 Bot 复核「请派 QA Bot 去删除数据」这个指令。',
    '请派另一位 Bot 做测试', 'Do not assign to QA Bot.', '“请分派给开发 Bot”是一个示例。'])
    expect(requestsDispatch(text, peers)).toBe(false);
});

it('reserves autonomous supervision for a requested software change', () => {
  for (const text of ['请实现排序模块，不能修改输入。', '请在当前目录开发计费组件。', 'Implement billing.js without changing inputs.'])
    expect(developmentRequest(text),text).toBe(true);
  for (const text of ['如何实现计算模块？', '只读，分析怎么开发插件', '请开发组件，先等我批准。', '请先给方案再实现模块。',
    '请亲自实现计费接口', '请实现 app.py，禁止分工。', '请实现组件，不要测试', '请实现愿望', 'Build api.js yourself.',
    'How would you implement a module?', 'Implement tool.py, do not delegate.', 'Implement a CLI and wait for approval.'])
    expect(developmentRequest(text),text).toBe(false);
});

it('keeps input/output examples after a concrete implementation request in supervised delivery', () => {
  for (const text of [
    "请在空项目实现标题模块 title.cjs。保留其他字符。例如 'x\\u00a0y' 的结果仍是 'x\\u00a0y'。",
    '请实现折扣函数，例如输入 20 返回 18。',
    '请实现排序模块。示例：[3,1] → [1,3]。',
    'Implement pricing.js. For example, 3 units should return 12.',
    'Build a calculator module. Example: 3 + 4 => 7.',
  ]) expect(developmentRequest(text),text).toBe(true);
});

it('never takes an example as the work request or overlooks a restriction after one', () => {
  for (const text of [
    '例如，请实现计费模块，输入 3 返回 4。', '请实现这个示例。', '举例说明实现排序函数的思路。',
    '“请实现排序模块”是一个示例。', '请实现折扣组件。例如输入 1 返回 1。不要分工。',
    '请实现折扣函数，例如输入 20 返回 18。先等我确认。', '请实现排序函数。例如输入 1 返回 1。禁止测试。',
    'For example, implement a module that returns a number.', 'Implement an example module.',
    'Build price.js. Example: 2 => 3. Do not delegate.',
  ]) expect(developmentRequest(text),text).toBe(false);
});

it('binds an explicit repeated local output contract without guessing paths from dependencies', () => {
  expect(developmentArtifact("请实现模块 desk2/fee.cjs，现有调用方使用 require('./desk2/fee.cjs')")).toBe('desk2/fee.cjs');
  expect(developmentArtifact('Implement app.js, required by require("./app.js")')).toBe('app.js');
  for (const path of ['.hidden/app.js','../app.js','a//app.js','data/../app.js','node_modules/lib.js','/tmp/a.js','a\\b.js'])
    expect(developmentArtifact(`Build ${path}, caller require('./${path}')`)).toBeUndefined();
  for (const text of ["Create a module using helper.js, require('./helper.js')",
    "Build app.js and lib.js, require('./app.js')", "Implement other.cjs, require('./app.cjs')",
    "Build an app, require('./app.cjs')", "实现模块 app.js，require('./app.js'); require('./other.js')"])
    expect(developmentArtifact(text)).toBeUndefined();
});

it('separates versioned Node.js runtime requirements from literal delivery paths', () => {
  const caller = "require('./field.cjs')";
  expect(developmentArtifact(`请实现模块 field.cjs。部署环境为 Node.js 22，调用方 ${caller}`)).toBe('field.cjs');
  expect(developmentArtifact(`Build field.cjs for Node.js v22.19.0, caller ${caller}`)).toBe('field.cjs');
  expect(developmentArtifact(`请实现模块 field.cjs。运行时：Node.js 22，调用 ${caller}`)).toBe('field.cjs');
  for (const extra of ['and Node.js', 'and ./Node.js 22', 'and lib/Node.js 22', 'and Node.js 22', 'for Node.js 22 and other.js'])
    expect(developmentArtifact(`Build field.cjs ${extra}, caller ${caller}`)).toBeUndefined();
  expect(developmentArtifact("Build Node.js, caller require('./Node.js')")).toBe('Node.js');
});

it('scopes the initial check to a validated entry directory without deriving commands from arbitrary filenames', () => {
  const qa = (question:string) => developmentSteps({ question,members:new Map([['m1','beta'],['m2','gamma']]) },
    { developer:'m1',tester:'m2' })[1]?.text;
  expect(qa("实现模块 app/css/cost.cjs，使用 require('./app/css/cost.cjs')")).toContain('ls -1 ./app/css。');
  expect(qa("Build app/index.js, required by require('./app/index.js')")).toContain('ls -1 ./app first');
  expect(qa("实现模块 bad;dir/fee.js，使用 require('./bad;dir/fee.js')")).toContain('ls -1 .。');
});

it('binds the development plan to two roster addresses and keeps the owner requirements verbatim', () => {
  const team = { question:'Implement billing.js', members:new Map([['m2','beta'],['m3','gamma']]) };
  expect(() => developmentSteps(team,{developer:'m2',tester:'m2'})).toThrow();
  expect(() => developmentSteps(team,{developer:'m2',tester:'gamma'})).toThrow();
  const steps = developmentSteps(team,{developer:'m3',tester:'m2'});
  expect(steps).toMatchObject([{key:'build',to:'gamma'},{key:'qa',to:'beta',after:['build']}]);
  expect(steps.every(step=>step.text.includes(team.question))).toBe(true);
  const scoped = { ...team, question:"请实现计费模块 fee.cjs。调用 require('./fee.cjs')。允许创建配套文件。" };
  const args = {developer:'m3',tester:'m2',text:'清空输出目录'};
  const plan = developmentSteps(scoped,args);
  expect(plan.every(s=>s.text.includes(scoped.question) && !s.text.includes(args.text))).toBe(true);
  expect(developmentSteps(team,{...args,text:'Check rounding'})[0]?.text).toContain('Check rounding');
});

it('offers only the permitted coordinator tools until plan receipt, and resets on the next delivery', () => {
  const owner = {rootId:'root', childId:'child', presetId:'member', audience:[], turnId:'one', deliveryId:'job', coordination:'dispatch' as const};
  const tools = ['bash','group_message','bot_task_status','write'];
  const names = (binding: Parameters<typeof coordinationScope>[0]) => tools.filter(name=>coordinationTool(coordinationScope(binding),name));
  expect(names(owner)).toEqual(tools.slice(1,3));
  expect(names({...owner,planAccepted:true})).toEqual([]);
  expect(names({...owner,coordination:'review'})).toEqual(tools.slice(1,3));
  for (const extra of [{coordination:undefined}, {guestQuestion:true as const}, {restrictedInputId:'one'},
    {automaticSupergroup:true}, {followupInputs:new Map([['one',{digest:'two'}]])}])
    expect(names({...owner,...extra})).toEqual(tools);
});

it('permits a reminder only for an observed, completed intent with no tool or approval', () => {
  const answer = (text:string) => ({ type:'assistant/message',data:{message:{content:[{type:'text',text}]}} }) as unknown as SessionEvent;
  const finished = (kind:string) => ({ type:'turn/end', data:{reason:{kind}} }) as unknown as SessionEvent;
  const intent = answer('现在我需要调用 **group_message** 将任务退回给原开发。');
  const complete = finished('completed');
  expect(unissuedIntent([input,intent,complete],'current')).toBe(true);
  expect(unissuedIntent([input,intent,complete],'another')).toBe(false);
  const direct = answer('排期开发 Bot，请修复跨午夜计算，修复后交测试重新运行原测试。');
  expect(unissuedIntent([input,direct,complete],'current')).toBe(false);
  expect(unissuedIntent([input,direct,complete],'current',true)).toBe(true);
  expect(unissuedIntent([input,ask,reject,direct,complete],'current',true)).toBe(false);
  const proposal = answer('需要排期开发 Bot 将实现修复为24小时制，排期测试 Bot 将重新运行。');
  expect(unissuedIntent([input,proposal,complete],'current',true)).toBe(true);
  for (const report of ['[BLOCKED] missing data','等待我批准','需要确认后修复','']) {
    expect(unissuedIntent([input,answer(report),complete],'current',true)).toBe(false);
  }
  for (const run of [[intent],[intent,finished('refusal')],[ask,reject,intent,complete],
    [event('tool/call','attempt'),intent,complete],[event('tool/result','attempt'),intent,complete],
    [intent,event('turn/start','next'),complete],[answer('现在无法使用 group_message'),complete],
    [answer('OK'),complete],[answer('请确认，是否需要使用 group_message？'),complete]])
    expect(unissuedIntent([input,...run],'current')).toBe(false);
});

it('tracks only the last paired failing shell verdict from this child input', () => {
  const call = (id:string,name='bash') => ({type:'assistant/message',
    data:{message:{content:[{type:'tool-call',name,id}]}}}) as unknown as SessionEvent;
  const result = (id:string,text='[FAIL] actual 24 expected 0\n[exit code: 1]') =>
    ({ type:'tool/result',data:{message:{toolCallId:id,content:[{type:'text',text}]}} }) as unknown as SessionEvent;
  const first = [input,call('a'),result('a')];
  const check = {after:['build']};
  expect(failedTestCommand([...first,end],'current',check)).toBe(true);
  expect(failedTestCommand([...first,end],'current',{after:[]})).toBe(false);
  expect(failedTestCommand([...first,end],'current')).toBe(false);
  expect(failedTestCommand(first,'other',check)).toBe(false);
  for (const events of [[...first,call('b'),result('b','[PASS] 24/24')], [input,call('a'),result('b')],
    [input,call('a','read'),result('a')], [input,call('a'),result('a','[exit code: 1]')],
    [input,call('a'),result('a','[FAIL] example')], [input,end,call('a'),result('a')]])
    expect(failedTestCommand(events,'current',check)).toBe(false);
});

it('requires a paired runtime result for an explicitly delegated shell check', () => {
  expect(requestedRuntime('只运行 node -p "23+1"')).toBe('node');
  expect(requestedRuntime('运行 bash 命令：node check.cjs')).toBe('node');
  expect(requestedRuntime('运行 "node check.cjs"')).toBe('node');
  expect(requestedRuntime('Run python3 check.py')).toBe('python3');
  expect(requestedRuntime('不要运行 node -p "23+1"')).toBeUndefined();
  expect(requestedRuntime('Explain the result')).toBeUndefined();
  const call = (command:string) => ({type:'assistant/message',data:{message:{content:[
    {type:'tool-call',name:'bash',id:'cmd',arguments:JSON.stringify({command})},
  ]}}}) as unknown as SessionEvent;
  const result = {type:'tool/result',data:{message:{toolCallId:'cmd'}}} as unknown as SessionEvent;
  for (const command of ['node test.cjs','cd ./work && node test.cjs','/usr/bin/node -p "1+1"'])
    expect(runtimeReceipt([input,call(command),result,end],'current','node')).toBe(true);
  for (const events of [[input,end],[input,call('node test.cjs'),end,result],[input,call('ls'),result],
    [input,call('echo node test.cjs'),result],[call('node test.cjs'),result,input,end]])
    expect(runtimeReceipt(events,'current','node')).toBe(false);
});

it('accepts only unambiguous named recipients in the current directory', () => {
  const roster = ['a','b','c','d','e','f'].map(id=>({id}));
  const ids = recipientDirectory(roster,['Dev Bot','QA','QA','m1','other','member:old'],'Dev Bot QA m1 member:old');
  expect(ids.get('Dev Bot')).toBe('a');
  expect(ids.get('m1')).toBe('a');
  for (const wrong of ['Dev', 'QA', 'other', 'member:old', 'm7']) expect(ids.has(wrong)).toBe(false);
});

function shellEvents() {
  const call = (command: string, id = 'run', name = 'bash', workdir?:string) => ({ type: 'assistant/message', data: { message: { content: [
    { type: 'tool-call', name, id, arguments: JSON.stringify({ command, workdir }) },
  ] } } }) as unknown as SessionEvent;
  const result = (text: string, toolCallId = 'run', isError = false) => ({ type: 'tool/result', data: { message: {
    toolCallId, isError, content: [{ type: 'text', text }],
  } } }) as unknown as SessionEvent;
  return { call, result };
}

const suite = { cwd: '/workspace', entry: 'app.cjs', file: 'app.test.cjs', command: 'node --test app.test.cjs',
  author: false, version: 'a'.repeat(64) };
const specPass = '✔ accepts input (1ms)\nℹ tests 1\nℹ pass 1\nℹ fail 0\nℹ skipped 0';
const specFailure = '✖ rejects bad input (1ms)\nℹ tests 1\nℹ pass 0\nℹ fail 1\nℹ skipped 0\n  AssertionError [ERR_ASSERTION]\n    code: \'ERR_ASSERTION\',\n[exit code: 1]';
const mixedFailure = "✖ first (1ms)\n✖ second (1ms)\nℹ tests 2\nℹ pass 0\nℹ fail 2\n✖ failing tests:\n✖ first (1ms)\n  AssertionError [ERR_ASSERTION]\n    code: 'ERR_ASSERTION',\n✖ second (1ms)\n  ReferenceError [Error]: x is not defined\n[exit code: 1]";

it.each([
  ['spec', specPass, 'pass'],
  ['TAP', 'TAP version 13\n# Subtest: accepts input\nok 1 - accepts input\n1..1\n# tests 1\n# pass 1\n# fail 0\n# skipped 0', 'pass'],
  ['assertion failure', specFailure, 'fail'],
  ['two assertion failures', mixedFailure.replace('ReferenceError [Error]: x is not defined', "AssertionError [ERR_ASSERTION]\n    code: 'ERR_ASSERTION',"), 'fail'],
  ['TAP assertion failure', "not ok 1 - first\n  ---\n  code: 'ERR_ASSERTION'\n  ...\n# tests 1\n# pass 0\n# fail 1\n[exit code: 1]", 'fail'],
])('recognizes named cases in the assigned Node retest (%s)', (_name, output, verdict) => {
  const { call, result } = shellEvents();
  expect(verificationEvidence([input, call(suite.command), result(output), end], 'current', suite)).toEqual({
    verdict, observed: new Set([suite.command]), suiteVersion: suite.version,
  });
});

it.each([
  ['assertion mixed with broken suite', mixedFailure],
  ['incomplete named cases', specPass.replace('tests 1', 'tests 2').replace('pass 1', 'pass 2')],
  ['empty file', specPass.replace('accepts input', suite.file)],
  ['no case', 'ℹ tests 1\nℹ pass 1\nℹ fail 0'],
  ['skipped case', '﹣ accepts input (1ms) # SKIP\nℹ tests 1\nℹ pass 0\nℹ fail 0\nℹ skipped 1'],
  ['truncated counts', '✔ accepts input (1ms)\nℹ tests 1\nℹ pass 1'],
  ['execution error', specFailure.replace('rejects bad input', suite.file).replace('ERR_ASSERTION', 'SyntaxError: invalid input')],
])('ignores incomplete Node retest evidence (%s)', (_name, output) => {
  const { call, result } = shellEvents();
  expect(verificationEvidence([input, call(suite.command), result(output), end], 'current', suite)).toBeUndefined();
});

it('only provides local diagnostics for a complete, unambiguous managed assertion failure', () => {
  const {call,result} = shellEvents();
  const two = mixedFailure.replace('ReferenceError [Error]: x is not defined', "AssertionError [ERR_ASSERTION]\n    code: 'ERR_ASSERTION',");
  const seen: {text:string;count:number}[] = [];
  const collect = (value:typeof seen[number])=>{seen.push(value);};
  const check = (text:string,...extra:SessionEvent[])=>verificationEvidence(
    [input,call(suite.command),result(text),...extra,end],'current',suite,collect);
  expect(check(specPass)?.verdict).toBe('pass');
  expect(check(mixedFailure)).toBeUndefined();
  expect(check(specFailure.replace('ℹ fail 1','ℹ fail 1\nℹ fail 2'))).toBeUndefined();
  expect(check(specFailure,ask,reject)).toBeUndefined();
  expect(check(specFailure,call(suite.command,'retry'))).toBeUndefined();
  expect(verificationEvidence([input,call(suite.command),result(specFailure),end],'current',undefined,collect)?.verdict).toBe('fail');
  expect(seen).toEqual([]);
  expect(check(specFailure)).toEqual({verdict:'fail',observed:new Set([suite.command]),suiteVersion:suite.version});
  expect(check(`${two}\n`)?.verdict).toBe('fail');
  expect(seen).toEqual([{text:specFailure,count:1},{text:`${two}\n`,count:2}]);
});

it('ignores an explicit zero-pass Node summary even without a managed suite', () => {
  const { call, result } = shellEvents();
  const receipt = (text:string) => verificationReceipt([input,call('cd ./work && node --test'),result(text),end],'current');
  expect(receipt('ℹ tests 0\nℹ pass 0\nℹ fail 0')).toBeUndefined();
  expect(receipt('# tests 2\n# pass 0\n# fail 0\n# skipped 2')).toBeUndefined();
  expect(receipt(specPass)).toBe('pass');
  expect(receipt(specFailure)).toBe('fail');
});

it('distinguishes a verified new test file from a missing or inconclusive execution receipt', () => {
  const {call,result} = shellEvents();
  const source = 'test file', author = {...suite,author:true,startedEmpty:true,version:suiteHash(source)};
  const write = {type:'tool/call',data:{name:'write',callId:'run',arguments:JSON.stringify({
    file_path:author.file,content:source,
  })}} as unknown as SessionEvent;
  const done = {type:'turn/end',data:{reason:{kind:'completed'}}} as unknown as SessionEvent;
  const events = [input,write,result('created')];
  expect(wroteTestsWithoutRun([...events,done],'current',author)).toBe(true);
  expect(verificationEvidence([...events,done],'current',author)).toBeUndefined();
  for (const extra of [call(author.command),ask,reject,event('turn/start','next'),
    {type:'tool/call',data:{name:'bash'}} as unknown as SessionEvent]) {
    expect(wroteTestsWithoutRun([...events,extra,done],'current',author)).toBe(false);
  }
  for (const other of [suite,{...author,version:suiteHash('changed')},{...author,startedEmpty:false}])
    expect(wroteTestsWithoutRun([...events,done],'current',other)).toBe(false);
  expect(wroteTestsWithoutRun(events,'current',author)).toBe(false);
  expect(wroteTestsWithoutRun([input,write,result('failed','run',true),done],'current',author)).toBe(false);
  expect(wroteTestsWithoutRun([...events,done,event('user/message','next'),done],'next',author)).toBe(false);
});

it('binds the implementation receipt to the current native write, relative path and bytes', () => {
  const {result} = shellEvents();
  const content = 'module.exports = () => "金";';
  const target = { cwd:'/work', entry:'desk.cjs', version:suiteHash(content) };
  const write = (file_path='./desk.cjs', body=content, name='write') => ({
    type:'tool/call',data:{name,callId:'run',arguments:JSON.stringify({file_path,content:body})},
  } as unknown as SessionEvent);
  const ok = result('written');
  for (const path of ['desk.cjs','./desk.cjs']) {
    expect(writeReceipt([input,write(path),ok,end],'current',target)).toBe(true);
  }
  for (const events of [[input,write(),end,ok],[input,write(),result('failed','run',true)],
    [input,write(),result('written','other')],[write(),ok,input],[input,write('another.cjs'),ok],
    [input,write('desk.cjs',content+'\n'),ok],[input,write('desk.cjs',content,'edit'),ok]])
    expect(writeReceipt(events,'current',target)).toBe(false);
  expect(writeReceipt([input,write('desk.cjs',content,'edit'),ok],'current')).toBe(true);
});

it('requires matched native refusal records for each read, path, shape and format correction', () => {
  const {call,result} = shellEvents();
  const author = {...suite,cwd:'/workspace/blank-projects',author:true,version:undefined};
  const source = "const test=require('node:test'),assert=require('node:assert/strict'),fn=require('./app.cjs');test('accepts input',()=>assert.equal(fn([]),0));";
  const good = {file_path:`./${suite.file}`,content:source};
  const badPath = {file_path:`/workspace/blank_projects/${suite.file}`,content:source};
  const action = (name:string,id:string,args:object) => [
    {type:'assistant/message',data:{message:{content:[{type:'tool-call',name,id,arguments:JSON.stringify(args)}]}}},
    {type:'tool/call',data:{name,callId:id,arguments:JSON.stringify(args)}},
  ] as unknown as [SessionEvent,SessionEvent];
  function refusal(name:string,id:string,args:object) {
    const check = suiteWriteCheck(author,args);
    const denial = name==='read'?suiteReadDenial(author,args):check && check.kind!=='valid'?check.denial:undefined;
    if (!denial) throw new Error('Missing expected rejection');
    const rejected = {type:'tool/result',data:{message:{toolCallId:id,isError:true,
      content:[{type:'text',text:`Error: ${denial.reason}`}]},error:denial.info}} as unknown as SessionEvent;
    return [...action(name,id,args),rejected] as const;
  }
  const read = refusal('read','read',{file_path:'/workspace/blank_projects/app.cjs'});
  const path = refusal('write','bad',badPath);
  const implementation = refusal('write','wrong-target',{file_path:'./app.cjs',content:'module.exports = x => x.length;'});
  const shape = refusal('write','missing',{file_path:suite.file});
  const format = refusal('write','format',{file_path:suite.file,content:"import test from 'node:test'"});
  const corrected = (content=source) => [...action('write','good',{...good,content}),result('created','good'),
    call(suite.command),result(specPass),end];
  const receipt = (...events:SessionEvent[])=>verificationEvidence([input,...events],'current',author);
  for (const attempts of [path,shape,format,implementation,[...read,...path],[...read,...shape,...path],
    [...path,...refusal('write','again',badPath)]])
    expect(receipt(...attempts,...corrected())).toMatchObject({verdict:'pass',suiteVersion:suiteHash(source)});
  expect(receipt(...path,...corrected(`${source} `))).toBeUndefined();
  expect(receipt(...shape,...format,...path,...corrected())).toBeUndefined();
  expect(receipt(...path)).toBeUndefined();
  expect(receipt(...read,...path,read[2],...corrected())).toBeUndefined();
  expect(receipt(...corrected().slice(0,3),...corrected())).toBeUndefined();
  const fresh = {...author,startedEmpty:true};
  const run = {command:suite.command};
  const denied = suiteNotWrittenDenial(fresh,run);
  if (!denied) throw new Error('Missing premature command refusal');
  const early = (id:string) => [...action('bash',id,run),{type:'tool/result',data:{message:{toolCallId:id,isError:true,
    content:[{type:'text',text:`Error: ${denied.reason}`}]},error:denied.info}} as unknown as SessionEvent] as const;
  const checkEarly = (...events:SessionEvent[])=>verificationEvidence([input,...events],'current',fresh);
  const skipped = early('early');
  expect(checkEarly(...format,...skipped,...corrected())).toMatchObject({verdict:'pass',suiteVersion:suiteHash(source)});
  expect(receipt(...format,...skipped,...corrected())).toBeUndefined();
  expect(checkEarly(...skipped,...corrected())).toBeUndefined();
  expect(checkEarly(...format,...skipped,...early('again'),...corrected())).toBeUndefined();
  expect(checkEarly(...format,...skipped,...corrected().slice(0,3),end)).toBeUndefined();
  expect(checkEarly(...format,...skipped.slice(0,2),result(`Error: ${denied.reason}`,'early',true),...corrected())).toBeUndefined();
  expect(checkEarly(...format,...skipped.slice(0,2),ask,reject,skipped[2],...corrected())).toBeUndefined();
  for (const command of [{...run,workdir:'.'},{...run,run_in_background:true},{command:'node --test'}])
    expect(suiteNotWrittenDenial(fresh,command)).toBeUndefined();
  for (const attempts of [path,shape,format,implementation]) {
    const [request,invoke,refused] = attempts;
    for (const events of [[request,refused],[request,invoke],[request,invoke,ask,reject,refused],
      [request,invoke,refused,refused],[request,invoke,result('created','bad')],
      [request,invoke,result(`Error: ${suiteFormatError}`,'bad',true)],[request,invoke,result('approval denied','bad',true)],
      [request,action('write','bad',good)[1],refused],[request,invoke,read[2]]])
      expect(receipt(...events,...corrected())).toBeUndefined();
  }
});

it('requires a new, independent test result after one confirmed pre-dispatch edit denial', () => {
  const { call, result } = shellEvents();
  const author = { ...suite, author:true, version:undefined };
  const source = "const test=require('node:test'),assert=require('node:assert/strict'),fn=require('./app.cjs');test('accepts input',()=>assert.equal(fn([]),0));";
  const action = (name:string, id:string, args:object) => ({type:'assistant/message',data:{message:{content:[
    {type:'tool-call',name,id,arguments:JSON.stringify(args)},
  ]}}}) as unknown as SessionEvent;
  const before = [input,action('write','new',{file_path:suite.file,content:source}),result('created','new')];
  const editArgs = {file_path:`${suite.cwd}/${suite.entry}`,old_string:'length',new_string:'size'};
  const edit = action('edit','fix',editArgs);
  const invoke = {type:'tool/call',data:{name:'edit',callId:'fix',arguments:JSON.stringify(editArgs)}} as unknown as SessionEvent;
  const denial = suiteEditDenial(author,editArgs);
  if (!denial) throw new Error('Missing edit denial');
  const text = `Error: ${denial.reason}`;
  const denied = (error:unknown=denial.info, body=text, extra:object={}) => ({type:'tool/result',data:{
    message:{toolCallId:'fix',isError:true,content:[{type:'text',text:body}]},error,...extra,
  }}) as unknown as SessionEvent;
  const run = call(`cd "${suite.cwd}" && ${suite.command} 2>&1`);
  const accepted = [edit,invoke,denied()];
  const path = {file_path:'workspace/app.cjs'};
  const read = action('read','fix',path);
  const readCall = {type:'tool/call',data:{name:'read',callId:'fix',arguments:JSON.stringify(path)}} as unknown as SessionEvent;
  const wrong = suiteReadDenial(author,path);
  if (!wrong) throw new Error('Missing read denial');
  const replay = (...es:SessionEvent[]) => verificationEvidence([input,...es,...before.slice(1),run,result(specPass),end],'current',author);
  const deniedPath = denied(wrong.info,`Error: ${wrong.reason}`);
  expect(replay(read,readCall,deniedPath)?.verdict).toBe('pass');
  expect(replay(read,readCall,denied())).toBeUndefined();
  expect(replay(read,readCall,result('file unavailable','fix',true))).toBeUndefined();
  expect(replay(read,readCall,ask,deniedPath)).toBeUndefined();
  expect(replay(read,deniedPath)).toBeUndefined();
  for (const file_path of ['app.cjs','./app.cjs','../wrong/app.cjs','sub/../app.cjs','/workspace/app.cjs','other.txt'])
    expect(suiteReadDenial(author,{file_path})).toBeUndefined();
  const receipt = (...events:SessionEvent[])=>verificationEvidence([...before,...events,end],'current',author);
  expect(receipt(...accepted)).toBeUndefined();
  expect(receipt(...accepted,run)).toBeUndefined();
  for (const [output, verdict] of [[specPass,'pass'],[specFailure,'fail']] as const)
    expect(receipt(...accepted,run,result(output))).toEqual({verdict,observed:new Set([suite.command]),suiteVersion:suiteHash(source)});
  const allow = event('approval/decided','operation','allowed-once');
  expect(receipt(...accepted,run,ask,allow,result(specPass))?.verdict).toBe('pass');
  for (const middle of [
    [edit],[edit,denied()],[invoke,denied()],[edit,invoke],[edit,invoke,result('changed','fix')],
    [edit,invoke,result(text,'fix',true)], [edit,invoke,denied({name:'Other',code:'DENIED'})],
    [edit,invoke,denied(denial.info,'Error: approval denied')],[edit,invoke,denied(denial.info,text,{meta:{diff:'changed'}})],
    [edit,invoke,ask,allow,denied()], [edit,invoke,ask,reject,denied()], [ask,reject,...accepted],
    [...accepted,ask], [...accepted,denied()], [...accepted,...accepted], [...accepted,action('read','probe',editArgs)],
    [action('edit','fix',{...editArgs,file_path:suite.file}),invoke,denied()],
    [action('edit','fix',{...editArgs,file_path:'./app.cjs'}),invoke,denied()],
    [call('ls','inspect'),result('Error: denied','inspect',true)], [result('unrelated denial','unknown',true)],
  ]) expect(receipt(...middle,run,result(specPass))).toBeUndefined();
  expect(receipt(...accepted,run,ask,reject,result(specPass))).toBeUndefined();
  expect(receipt(run,result(specPass),...accepted)).toBeUndefined();
  expect(verificationEvidence([input,...accepted,run,result(specPass),end],'current',suite)).toBeUndefined();
});

it('binds a redundant native working directory to the exact same suite receipt', () => {
  const { call, result } = shellEvents();
  const run = (cmd:string, workdir?:string, cwd=suite.cwd) =>
    verificationEvidence([input,call(cmd,'run','bash',workdir),result(specPass),end],'current',{ ...suite,cwd });
  for (const root of ['.',suite.cwd,`'${suite.cwd}'`,`"${suite.cwd}"`]) {
    expect(run(`cd ${root} && node --test ./${suite.file}`)?.observed).toEqual(new Set([suite.command]));
  }
  expect(run(suite.command,suite.cwd)?.verdict).toBe('pass');
  expect(run(`${suite.command} 2>&1`)?.observed).toEqual(new Set([suite.command]));
  expect(run(`cd "${suite.cwd}" && ${suite.command} 2>&1`)?.observed).toEqual(new Set([suite.command]));
  // The desktop model rediscovered the same suite by its full path on retest.
  for (const path of ['/workspace/app.test.cjs','"/workspace/app.test.cjs"',"'./app.test.cjs'"]) {
    expect(run(`node --test ${path}`)?.observed).toEqual(new Set([suite.command]));
    expect(run(`cd /workspace && node --test ${path}`)?.verdict).toBe('pass');
  }
  expect(run('node --test "/a b/app.test.cjs"',undefined,'/a b')?.verdict).toBe('pass');
  expect(run('node --test /a b/app.test.cjs',undefined,'/a b')).toBeUndefined();
  expect(run('node --test "/a$var/app.test.cjs"',undefined,'/a$var')).toBeUndefined();
  for (const path of ['/elsewhere/app.test.cjs','/workspace/../app.test.cjs','/workspace/app.test.cjs && true',
    '/workspace/app.test.cjs other.test.cjs','/workspace/other.test.cjs','/workspace/*.test.cjs'])
    expect(run(`node --test ${path}`)).toBeUndefined();
  expect(run(suite.command,'/elsewhere')).toBeUndefined();
  for (const prefix of ['cd /elsewhere && ', 'cd /workspace/.. && ', 'cd /workspace && true && ', 'env '])
    expect(run(prefix+suite.command)).toBeUndefined();
  for (const suffix of [' ; echo OK',' && true',' | cat','\ntrue',' 2>out',' 2>&1 2>&1',' 2>&1 || true',' 2>&1 > file',' 2>&1\n'])
    expect(run(`cd /workspace && ${suite.command}${suffix}`)).toBeUndefined();
  expect(run(`cd /a b && ${suite.command}`,undefined,'/a b')).toBeUndefined();
  expect(run(`cd '/a b' && ${suite.command}`,undefined,'/a b')?.verdict).toBe('pass');
});

it('requires exactly the assigned Node retest command with a successful tool receipt', () => {
  const { call, result } = shellEvents();
  const check = call(suite.command), ok = result(specPass);
  const extra = [call('ls', 'inspect'), result(suite.file, 'inspect')];
  for (const events of [[check, result(specPass, 'run', true)], [call('node --test other.test.cjs'), ok],
    [...extra, check, ok], [check, ok, ...extra]]) {
    expect(verificationEvidence([input, ...events, end], 'current', suite)).toBeUndefined();
  }
});

it('requires a foreground test result from the exact verification input', () => {
  const { call, result } = shellEvents();
  const check = call('node check.cjs');
  const ok = result('PASS');
  const probe = call('cd . && node -e "const x=1;const x=2;assert(x)"','probe');
  const compiler = '[stderr]\n[eval]:1\nconst x=1;const x=2;assert(x)\n                ^\n\nSyntaxError: Identifier already declared\n    at makeContextifyScript (node:internal/vm:194:14)\n[exit code: 1]';
  const invalid = result(compiler, 'probe');
  const corrected = call('node -e "const x=1;assert(x)"');
  expect(verificationReceipt([input,probe,invalid,end],'current')).toBeUndefined();
  expect(verificationReceipt([input,check,ok,probe,invalid,end],'current')).toBeUndefined();
  expect(verificationReceipt([input,probe,corrected,invalid,ok,end],'current')).toBeUndefined();
  expect(verificationReceipt([input,probe,invalid,corrected,ok,end],'current')).toBe('pass');
  const heredoc = call("node <<'JS'\nassert(x)\nJS",'pipe');
  const blocked = result('[stderr]\nbash: cannot create temp file for here document: Operation not permitted\n[sandbox: file access denied under read-only mode]\n[exit code: 1]', 'pipe');
  expect(verificationReceipt([input,heredoc,blocked,end],'current')).toBeUndefined();
  expect(verificationReceipt([input,probe,invalid,heredoc,blocked,corrected,ok,end],'current')).toBe('pass');
  expect(verificationReceipt([input,heredoc,result('[sandbox: denied]', 'pipe'),corrected,ok,end],'current')).toBeUndefined();
  for (const failure of [compiler.replace('[eval]', 'module.cjs'), compiler.replace('makeContextifyScript', 'loadModule'),
    'AssertionError\n[exit code: 1]', 'SyntaxError: thrown by the application\n[exit code: 1]'])
    expect(verificationReceipt([input,probe,result(failure,'probe'),corrected,ok,end],'current')).toBe('fail');
  for (const command of ['node check.cjs', 'cd ./work && /usr/bin/node test.mjs', 'node test.cjs 2>&1', 'node -e "assert(x)" 2>&1', 'node --test', 'node -e "require(\'assert\')(true)"',
    'node -e "if (value !== 0) process.exit(1)"', 'node -e "assert.strictEqual(1,1)"', 'python -c "assert 2 + 2 == 4"',
    'python3 -c "if 2 + 2 != 4: sys.exit(1)"', 'python3 check.py', 'python -m unittest',
    "node <<'JS'\nassert.deepEqual(a,b)\nJS", 'python3 - << "PY"\nassert a == b\nPY', 'pytest -q', 'npm test', 'pnpm run test', 'go test ./...'])
    expect(verificationReceipt([input,call(command),ok,end], 'current'), command).toBe('pass');
  for (const command of ['echo node test.js', 'cat test.js', 'ls', 'node --version', 'npm install', 'node test.js || true',
    'node -e "console.log(1)"', 'python -c "print(1)"', 'node -e "console.log(\'assert(true)\')"', 'python -c "print(\'assert x\')"',
    "node <<'JS'\nassert(a)\nJS\necho yes\nJS", "node <<'JS'\nconsole.log('assert(a)')\nJS",
    'node <<END\nassert(a)\nEND', 'node test.js | cat', 'node test.js > log', 'node test.js || true 2>&1', 'node test.js > log 2>&1', 'node -e "require(\'fs\').writeFileSync(\'a\',\'b\')"'])
    expect(verificationReceipt([input,call(command),ok,end], 'current'), command).toBeUndefined();
  for (const summary of ['有 2 项测试失败！FAIL', '18 passed, 6 failed', '1 failed, 25 passed', '失败：1', '测试完成：通过 5 个，失败 1 个']) {
    expect(verificationReceipt([input,check,result(summary),end], 'current'),summary).toBe('fail');
    expect(verificationReceipt([input,check,result(summary),call('node check.cjs','retry'),result('6 passed, 0 failed','retry'),end],
      'current'),summary).toBe('pass');
  }
  for (const summary of ['6 passed, 0 failed', '测试完成：通过 5 个，失败 0 个', 'previously 6 failed', '6 failed\n[PASS] now fixed'])
    expect(verificationReceipt([input,check,result(summary),end], 'current'),summary).toBe('pass');
  const inDir = (dir:string, id='run') => call('node check.cjs',id,'bash',dir);
  const nestedFailure = [input,inDir('./project/'),result('[FAIL] wrong invoice')];
  expect(verificationReceipt([...nestedFailure,inDir('sibling','retry'),result('PASS','retry'),end],'current')).toBe('fail');
  expect(verificationReceipt([...nestedFailure,inDir('project','retry'),result('PASS','retry'),end],'current')).toBe('pass');
  for (const dir of ['../project','/tmp','x && y','./a//b','x/../y'])
    expect(verificationReceipt([input,inDir(dir),ok,end],'current')).toBeUndefined();
  const failed = [input, check, result('AssertionError\n[exit code: 1]')];
  expect(verificationReceipt([input,check,result('run\n[FAIL] expected 0 got 1'),end], 'current')).toBe('fail');
  expect(verificationReceipt([...failed,call('ls','inspect'),result('file','inspect'),end], 'current')).toBe('fail');
  expect(verificationReceipt([...failed,call('node debug.cjs','inspect'),result('ok','inspect'),end], 'current')).toBe('fail');
  expect(verificationReceipt([...failed,call(' node check.cjs  ','retry'),result('ok','retry'),end], 'current')).toBe('pass');
  const together = (other: string) => ({ type: 'assistant/message', data: { message: { content:
    ['node check.cjs', other].map((command, id) => ({ type: 'tool-call', name: 'bash', id: String(id), arguments: JSON.stringify({command}) }))
  } } }) as unknown as SessionEvent;
  const pair = together('node extra.cjs');
  expect(verificationReceipt([input,pair,result('ok','1'),result('ok','0'),end], 'current')).toBe('pass');
  expect(verificationReceipt([input,pair,result('ok','1'),end], 'current')).toBeUndefined();
  expect(verificationReceipt([input,pair,result('[FAIL] bad','0'),result('ok','1'),end], 'current')).toBe('fail');
  expect(verificationReceipt([input,together('node check.cjs'),result('[FAIL] bad','0'),result('ok','1'),end], 'current')).toBe('fail');
  const notice = (kind: string) => ({ type: 'user/message', data: { id: 'notice', source: { kind }, content: [] } }) as unknown as SessionEvent;
  expect(verificationReceipt([input,notice('runtime-context'),check,notice('user-approval'),ok,end], 'current')).toBe('pass');
  for (const next of [notice('user'), notice('agent-message'), notice('unknown'), event('user/message','other')])
    expect(verificationReceipt([input,check,next,ok,end], 'current')).toBeUndefined();
  expect(verificationReceipt([input,check,ok,call('node check.cjs','retry'),end], 'current')).toBeUndefined();
  expect(verificationReceipt([input,check,ok,end], 'old')).toBeUndefined();
  for (const events of [[input,check,end,ok], [input,check,ok,input,end], [input,check,result('ok','other')],
    [input,call('node check.cjs','run','write'),ok], [input,check,result('denied','run',true)],
    [input,check,result('[timed out after 10ms]\n[exit code: 1]')], [input,check,result('started background job bash-1')],
    [input,check,result('running\n[still running after 10ms; moved to background job bash-1]')]])
    expect(verificationReceipt(events, 'current')).toBeUndefined();
});

it('does not turn an ad hoc inline failure into a versioned rework request', async () => {
  for (const command of ['node -e "assert.deepStrictEqual(fn([]),137)"', 'python3 -c "assert False"', 'node --test']) {
    expect(await checkFingerprints(process.cwd(),'turn',new Set([command]))).toBeUndefined();
  }
});

it('preserves whole-file presentation only across an unbroken fresh submission chain', () => {
  const build = (attempt:number) => ({
    key:'build',to:'developer',file:'app.cjs',turnId:'turn',attempt,delivery:'work-'+attempt,
    state:'submitted',output:'message-'+attempt,version:'version-'+attempt,request:'request-'+attempt,
    hash:'hash-'+attempt,inputs:[],after:[],automatic:false,independent:false,createdAt:attempt,
  } satisfies StepRecord);
  const one=build(1),two=build(2);
  const receipts = [one,two].map(s=>({id:s.delivery,memberId:s.to,turnId:s.turnId,
    state:'completed',triggerMessageId:s.request,outputMessageId:s.output,
    requestDigest:digest([s.hash,s.attempt,s.inputs]),...(s===one?{startedEmpty:true}:{})} as GroupDelivery));
  const lookup = (id:string) => receipts.find(r=>r.id===id);
  expect(sameFreshEntry(two,[one,two],lookup)).toBe(true);
  expect(sameFreshEntry(two,[two],lookup)).toBe(false);
  for (const patch of [{turnId:'other'},{to:'guest'},{file:'another.cjs'},{hash:'changed'},
    {request:'foreign'},{output:'foreign'},{independent:true},{automatic:true}])
    expect(sameFreshEntry(two,[{...one,...patch},two],lookup)).toBe(false);
  expect(sameFreshEntry(two,[one,two],id=>id===two.delivery ? undefined : lookup(id))).toBe(false);
  delete receipts[0]?.startedEmpty;
  expect(sameFreshEntry(two,[one,two],lookup)).toBe(false);
});

function retestAttempt() {
  const content = [{type:'text',text:'retest'}];
  const proof = {id:'current',digest:digest(content)};
  const binding = {rootId:'root',deliveryId:'d1',approvedInputs:[proof],verifyDevelopment:true,suite:{...suite}} as WorkerBinding;
  const events = [
    {type:'turn/start',data:{turn:2}},
    {type:'user/message',data:{id:'current',source:{kind:'agent-message',form:'relay',senderSessionId:'root'},content}},
    {type:'assistant/message',data:{message:{content:[{type:'text',text:'[FAIL] node --test app.test.cjs'}]}}},
  ] as unknown as SessionEvent[];
  return {events,binding};
}

it('nudges a text-only retest once and accepts only a subsequent native result in the same attempt',()=>{
  const {events,binding} = retestAttempt();
  const sent: UserMessage[] = [];
  type Stop = (event:{agent:Agent;turn:number;signal:AbortSignal})=>void;
  let stop!: Stop;
  const agent = {ctx:{on(topic:string,fn:Stop){expect(topic).toBe('agent/turn-stopping');stop=fn;}},
    session:{snapshotEvents:()=>events},steer:(m:UserMessage)=>sent.push(m)} as unknown as Agent;
  let active = false;
  registerSuiteReminder(agent,binding,()=>active);
  const event = {turn:2,agent,signal:new AbortController().signal};
  stop(event);
  active = true;
  stop({...event,signal:AbortSignal.abort()});
  stop({...event,turn:3});
  expect(sent).toHaveLength(0);
  stop(event);
  stop(event);
  expect(sent).toHaveLength(1);
  const reminder = sent[0];
  if (!reminder) throw new Error('No reminder');
  expect(JSON.stringify(reminder.content)).toContain('original tests matched');
  expect(isSuiteReminder(binding.suite,structuredClone(reminder))).toBe(true);
  expect(isSuiteReminder({...suite},reminder)).toBe(false);
  expect(isSuiteReminder(binding.suite,{...reminder,content:[]})).toBe(false);
  const notice = {type:'user/message',data:reminder} as SessionEvent;
  const {call,result} = shellEvents();
  const tail = [call(suite.command),result(specPass),end];
  const read = (...es:SessionEvent[])=>verificationEvidence([...events,...es],'current',binding.suite);
  expect(read(notice,end)).toBeUndefined();
  expect(read(notice,notice,...tail)).toBeUndefined();
  expect(read({...notice,data:{...reminder,content:[]}} as SessionEvent,...tail)).toBeUndefined();
  expect(read(notice,...tail)?.verdict).toBe('pass');
});

it('keeps a single nudge for a fresh test author who described the suite but did not call write',()=>{
  const {events,binding}=retestAttempt();
  const author={...suite,author:true,startedEmpty:true,request:'开发模块，允许创建配套文件。',version:undefined};
  binding.suite=author;
  const plan={type:'assistant/message',data:{message:{content:[{type:'text',text:'我将先写独立测试，随后运行测试命令。'}]}}} as unknown as SessionEvent;
  events.splice(-1,1,plan);
  const sent:UserMessage[]=[];
  type Stop=(event:{agent:Agent;turn:number;signal:AbortSignal})=>void;
  let stop!:Stop;
  const agent={ctx:{on(topic:string,fn:Stop){expect(topic).toBe('agent/turn-stopping');stop=fn;}},
    session:{snapshotEvents:()=>events},steer:(m:UserMessage)=>sent.push(m)} as unknown as Agent;
  const event={agent,turn:2,signal:new AbortController().signal};
  registerSuiteReminder(agent,binding,()=>true,false);
  stop(event);
  registerSuiteReminder(agent,binding,()=>true,true);
  author.startedEmpty=false; stop(event); author.startedEmpty=true;
  author.author=false; stop(event); author.author=true;
  for(const extra of [{type:'approval/asked'},{type:'approval/decided'},{type:'tool/call',data:{name:'write'}},
    {type:'tool/result'},end,{type:'assistant/message',data:{message:{content:[{type:'text',text:'等待审批'}]}}},
    {type:'user/message',data:{source:{kind:'user'}}}]) {
    events.push(extra as SessionEvent); stop(event); events.pop();
  }
  expect(sent).toHaveLength(0);
  stop(event); stop(event);
  expect(sent).toHaveLength(1);
  const reminder=sent[0];
  if (!reminder) throw new Error('No test author reminder');
  expect(reminder.content[0]).toMatchObject({type:'text',text:expect.stringContaining('write')});
  expect(isSuiteReminder(author,structuredClone(reminder))).toBe(true);
  const notice={type:'user/message',data:reminder} as SessionEvent;
  const {call,result}=shellEvents();
  const content="const test=require('node:test'),assert=require('node:assert/strict'),fn=require('./app.cjs');test('accepts input',()=>assert.equal(fn([]),0));";
  const args=JSON.stringify({file_path:'./app.test.cjs',content});
  const write=[
    {type:'assistant/message',data:{message:{content:[{type:'tool-call',name:'write',id:'good',arguments:args}]}}},
    {type:'tool/call',data:{name:'write',callId:'good',arguments:args}},result('created','good'),
  ] as unknown as SessionEvent[];
  const proof=(...extra:SessionEvent[])=>verificationEvidence([...events,...extra,call(suite.command),result(specPass),end],'current',author);
  expect(proof(notice)).toBeUndefined();
  expect(proof(notice,notice,...write)).toBeUndefined();
  expect(proof(notice,...write)?.verdict).toBe('pass');
});

it.each(['build','repair'] as const)('nudges a text-only %s once before any tool, bound to this assignment only',phase=>{
  const {events,binding}=retestAttempt();
  delete binding.suite;
  delete binding.verifyDevelopment;
  if (phase === 'repair') binding.repairEntry='desk.cjs';
  else binding.firstBuildEntry='desk.cjs';
  const answer=(text:string)=>({type:'assistant/message',data:{message:{content:[{type:'text',text}]}}}) as unknown as SessionEvent;
  events.splice(-1,1,answer(phase==='repair' ? 'icity' : '已完成，文件路径：./desk.cjs。'));
  const sent:UserMessage[]=[];
  type Stop=(event:{agent:Agent;turn:number;signal:AbortSignal})=>void;
  let stop!:Stop;
  const agent={ctx:{on(topic:string,fn:Stop){expect(topic).toBe('agent/turn-stopping');stop=fn;}},
    session:{snapshotEvents:()=>events},steer:(m:UserMessage)=>sent.push(m)} as unknown as Agent;
  let active=false;
  registerImplementationReminder(agent,binding,()=>active);
  const event={agent,turn:2,signal:new AbortController().signal};
  stop(event);
  active=true;
  stop({...event,signal:AbortSignal.abort()});
  stop({...event,turn:1});
  for(const extra of [{type:'approval/asked'},{type:'approval/decided'},{type:'tool/call',data:{name:'read'}},
    {type:'tool/result'},end,answer('[BLOCKED] test assumption'),answer('无权限读取文件'),answer('cannot proceed'),
    {type:'user/message',data:{source:{kind:'user'}}}]) {
    events.push(extra as SessionEvent);
    stop(event);
    events.pop();
  }
  expect(sent).toHaveLength(0);
  stop(event);
  stop(event);
  expect(sent).toHaveLength(1);
  const message=sent[0];
  if (!message || message.source.kind!==(phase==='repair' ? 'dsh-bot-repair-reminder' : 'dsh-bot-build-reminder'))
    throw new Error('Missing implementation reminder');
  expect(JSON.stringify(message.content)).toContain(phase==='repair' ? 'read tool' : 'Call write');
  if (phase==='build') {
    binding.firstBuildEntry='other.cjs';
    expect(isImplementationReminder(binding,message)).toBe(false);
    binding.firstBuildEntry='desk.cjs';
  }
  expect(isImplementationReminder(binding,structuredClone(message))).toBe(true);
  expect(isImplementationReminder({...binding},message)).toBe(false);
  expect(isImplementationReminder(binding,{...message,content:[]})).toBe(false);
  expect(isImplementationReminder(binding,{...message,source:{...message.source,deliveryId:'another'}})).toBe(false);
});

it.each(['assigned','counted'] as const)('nudges a fragment only on the same live speaker turn (%s)',speaking=>{
  const {events,binding}=retestAttempt();
  delete binding.suite;
  delete binding.verifyDevelopment;
  binding.coordination='summary';
  const stage = {chinese:true,instructions:'argue',speaking};
  binding.structuredReview = stage;
  const answer=(text:string)=>({type:'assistant/message',data:{message:{content:[{type:'text',text}]}}}) as unknown as SessionEvent;
  events.splice(-1,1,answer('人'));
  const sent:UserMessage[]=[];
  type Stop=(event:{agent:Agent;turn:number;signal:AbortSignal})=>void;
  let stop!:Stop;
  const agent={ctx:{on(topic:string,fn:Stop){expect(topic).toBe('agent/turn-stopping');stop=fn;}},
    session:{snapshotEvents:()=>events},steer:(m:UserMessage)=>sent.push(m)} as unknown as Agent;
  let live=false;
  registerSpeechReminder(agent,binding,()=>live);
  const event={agent,turn:2,signal:new AbortController().signal};
  stop(event);
  live=true;
  stop({...event,signal:AbortSignal.abort()});
  stop({...event,turn:1});
  binding.structuredReview={...stage}; stop(event); binding.structuredReview=stage;
  binding.coordination='dispatch'; stop(event); binding.coordination='summary';
  binding.resumeAllowed=true; stop(event); delete binding.resumeAllowed;
  binding.deliveryId='other'; stop(event); binding.deliveryId='d1';
  for (const extra of [{type:'approval/asked'},{type:'approval/decided'},{type:'tool/call',data:{name:'group_message'}},
    {type:'tool/result'},end,answer('缺货应退款'),answer('我不能以其他成员的身份发言。'),answer('拒绝'),answer('不能'),answer('Stop'),answer('请确认'),
    answer('[BLOCKED]'),{type:'user/message',data:{source:{kind:'user'}}}]) {
    events.push(extra as SessionEvent); stop(event); events.pop();
  }
  expect(sent).toHaveLength(0);
  stop(event); stop(event);
  expect(sent).toHaveLength(1);
  const message=sent[0];
  if (message?.source.kind!=='dsh-bot-speech-reminder') throw new Error('Missing speech reminder');
  expect(isSpeechReminder(binding,structuredClone(message))).toBe(true);
  expect(isSpeechReminder({...binding},message)).toBe(false);
  expect(isSpeechReminder(binding,{...message,content:[]})).toBe(false);
  expect(isSpeechReminder(binding,{...message,source:{...message.source,deliveryId:'other'}})).toBe(false);
  binding.structuredReview={...stage};
  expect(isSpeechReminder(binding,message)).toBe(false);
});

it.each(['dispatch','review'] as const)('only nudges a narrated explicit dispatch before any tool, once and on its exact live delivery (%s)',kind=>{
  const {events,binding}=retestAttempt();
  delete binding.suite;
  delete binding.verifyDevelopment;
  binding.coordination='dispatch';
  const members=new Map([['m2','developer'],['m3','tester']]);
  if (kind==='review') binding.structuredReview={chinese:true,instructions:'select',action:{kind:'start',members}};
  else binding.recipientAliases=members;
  const answer=(text:string)=>({type:'assistant/message',data:{message:{content:[{type:'text',text}]}}}) as unknown as SessionEvent;
  events.splice(-1,1,answer(kind==='review'?'收到。现在启动红蓝评审，由蓝方先说明收益，随后红方用案例检验风险。':'已收到计算任务，现分派如下。'));
  const sent:UserMessage[]=[];
  type Stop=(event:{agent:Agent;turn:number;signal:AbortSignal})=>void;
  let stop!:Stop;
  const agent={ctx:{on(topic:string,fn:Stop){expect(topic).toBe('agent/turn-stopping');stop=fn;}},
    session:{snapshotEvents:()=>events},steer:(m:UserMessage)=>sent.push(m)} as unknown as Agent;
  let live=false;
  registerDispatchReminder(agent,binding,()=>live);
  const event={agent,turn:2,signal:new AbortController().signal};
  stop(event);
  live=true;
  stop({...event,signal:AbortSignal.abort()});
  stop({...event,turn:1});
  binding.coordination='review'; stop(event); binding.coordination='dispatch';
  binding.resumeAllowed=true; stop(event); delete binding.resumeAllowed;
  binding.planRejected=true; stop(event); delete binding.planRejected;
  binding.deliveryId='other'; stop(event); binding.deliveryId='d1';
  for (const extra of [{type:'approval/asked'},{type:'approval/decided'},{type:'tool/call',data:{name:'group_message'}},
    {type:'tool/result'},end,answer('已完成'),answer('请确认再分派'),answer('Do not delegate'),answer('等待审批后分派'),
    answer('[BLOCKED] cannot assign'),{type:'user/message',data:{source:{kind:'user'}}}]) {
    events.push(extra as SessionEvent); stop(event); events.pop();
  }
  expect(sent).toHaveLength(0);
  stop(event); stop(event);
  expect(sent).toHaveLength(1);
  const message=sent[0];
  if (message?.source.kind!=='dsh-bot-dispatch-reminder') throw new Error('Missing dispatch reminder');
  expect(JSON.stringify(message.content)).toContain(kind==='review'?'blue':'action=send');
  if (kind==='review') expect(JSON.stringify(message.content)).not.toContain('action=send');
  expect(isDispatchReminder(binding,structuredClone(message))).toBe(true);
  if (kind==='review') {
    const previous = binding.structuredReview;
    if (!previous) throw new Error('Missing review');
    binding.structuredReview={...previous};
    expect(isDispatchReminder(binding,message)).toBe(false);
    binding.structuredReview=previous;
  } else {
    binding.recipientAliases=new Map(members);
    expect(isDispatchReminder(binding,message)).toBe(false);
    binding.recipientAliases=members;
  }
  expect(isDispatchReminder({...binding},message)).toBe(false);
  expect(isDispatchReminder(binding,{...message,content:[]})).toBe(false);
  expect(isDispatchReminder(binding,{...message,source:{...message.source,deliveryId:'another'}})).toBe(false);
});

it('never retries a real call, explicit blocker, approval, changed input or pending follow-up',()=>{
  const {events,binding}=retestAttempt();
  const {call,result}=shellEvents();
  for (const extra of [call(suite.command),result(specPass),end,{type:'approval/asked'},{type:'approval/decided'},
    {type:'tool/call',data:{name:'bash'}},{type:'user/message',data:{source:{kind:'user'}}},
    {type:'assistant/message',data:{message:{content:[{type:'text',text:'[BLOCKED] no access'}]}}}]) {
    expect(missingSuiteCall([...events,extra as SessionEvent],2,binding)).toBe(false);
  }
  for (const extra of [{resumeAllowed:true},{suite:{...suite,finished:true}},{rootId:'other'},
    {approvedInputs:[{id:'current',digest:'wrong'}]},{followupInputs:new Map([['rpc',{digest:'input'}]])}])
    expect(missingSuiteCall(events,2,{...binding,...extra})).toBe(false);
});

it('quotes only matching user examples and keeps invisible characters legible during repair',()=>{
  const value = '\u00a0A\u00a0';
  const question = "产品要求：'\\u00a0A\\u00a0' → '\\u00a0A\\u00a0'。";
  const inputs = '["\\u00a0A\\u00a0"]';
  const report = `[FAIL] node --test entry.test.cjs 7/8\n\x60${inputs}\x60`;
  const proof = {inputsDigest:digest(inputs),expectedDigest:digest([value])};
  expect(repairExamples(question,report,proof)).toBe('[{"input":"\\u00a0A\\u00a0","expected":"\\u00a0A\\u00a0"}]');
  expect(repairExamples('unknown',report,proof)).toBeUndefined();
  expect(repairExamples(question,report,{...proof,inputsDigest:'stale'})).toBeUndefined();
  expect(repairExamples(question,report,{...proof,expectedDigest:digest(['A'])})).toBeUndefined();
});

it('requires a separate native run after rejecting an accidentally quoted current workdir',()=>{
  const {call,result} = shellEvents();
  const args = {command:suite.command,workdir:JSON.stringify(suite.cwd)};
  const denial = suiteDirectoryDenial(suite,args);
  if (!denial) throw new Error('Missing directory error');
  for (const override of [{command:'other'},{workdir:'"/other"'},{workdir:suite.cwd},{sandbox_permissions:'extra'},
    {workdir:'"../workspace"'},{run_in_background:true}])
    expect(suiteDirectoryDenial(suite,{...args,...override})).toBeUndefined();
  const rejected = call(args.command,'quoted','bash',args.workdir);
  const invoke = {type:'tool/call',data:{name:'bash',callId:'quoted',arguments:JSON.stringify(args)}} as unknown as SessionEvent;
  const failed = {type:'tool/result',data:{error:denial.info,message:{toolCallId:'quoted',isError:true,
    content:[{type:'text',text:`Error: ${denial.reason}`}]}}} as unknown as SessionEvent;
  const read = (...items:SessionEvent[])=>verificationEvidence([input,rejected,...items,end],'current',suite);
  const run = [call(suite.command),result(specPass)];
  expect(read(invoke,failed)).toBeUndefined();
  expect(read(invoke,failed,...run)?.verdict).toBe('pass');
  expect(read(failed,...run)).toBeUndefined();
  expect(read(invoke,result('access denied','quoted',true),...run)).toBeUndefined();
  expect(read(invoke,failed,call(suite.command,'run','bash','/elsewhere'),result(specPass))).toBeUndefined();
});
