import { createAssistantMessage, createUserMessage, markAgentLoopRequest, type RequestMessage } from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import { expect, it } from 'vitest';
import { digest } from '../src/host/common/operations.js';
import { nativeRelayPrefix } from '../src/host/common/subagent-activation.js';
import { reviewBoundary, addressedProblem, assignmentBoundary, literalQuestion, groupQuestionRequest, isInlineProblem, requestedReadTool, presentGroupQuestion, questionBoundary } from '../src/host/groups/question-presentation.js';
import { groupContext } from '../src/host/groups/routing.js';
import type { WorkerBinding } from '../src/host/groups/worker-tool.js';
import { MemoryAdmission } from '../src/host/memory/admission.js';
import { fixture, input } from './deepening/fixtures.js';
import { v2Fixture } from './deepening/v2-fixtures.js';

const rootId = SessionId('group-root');
const childId = SessionId('worker');
const question = { id: 'question-id', seq: 1, at: 0, turnId: 'test', authorKind: 'user' as const,
  text: '有 4 枚邮票，又买了 2 枚，共有几枚？只回答数字。' };
const context = groupContext('private-title', 'member', ['member', 'peer'], question, [], [], 32768);
const relay = createUserMessage({ source: { kind: 'agent-message', form: 'relay', senderSessionId: rootId },
  content: [{ type: 'text', text: nativeRelayPrefix('lead') }, { type: 'text', text: context.text }] });
// DSH 0.3 emits a runtime-context source absent from the pinned 0.2 types.
const notice = { ...input(questionBoundary), source: { kind: 'runtime-context' } } as unknown as typeof relay;
const proof = { id: relay.id, digest: digest(relay.content) };
const binding: WorkerBinding = { rootId, childId, presetId: 'member', audience: [], turnId: 'test', deliveryId: 'initial',
  standaloneQuestionId: context.standaloneQuestionId, approvedInputs: [proof] };

it.each([
  '请给出方案。不用工具。',
  '@测试 不使用工具，直接回答：16 × 19 等于多少？只发数字。',
  '请列出三个风险，不调用任何工具，不要创建文件。',
  'Answer briefly. Do not use any tools.',
  'Give your opinion, no tools.',
])('respects a direct text-only instruction: %s',text=>{
  const packet = groupContext('team','member',[],{...question,text},[],[],32768,'member',false,undefined,undefined,'peer');
  expect(packet.textOnly).toBe(true);
  expect(packet.text).not.toContain('group_message');
  expect(packet.text).toContain(text);
  expect(groupContext('team','member',[],{...question,text,authorKind:'bot'},[],[],32768).textOnly).toBeUndefined();
  expect(groupContext('team','member',[],{...question,text},[],[],32768,undefined,false,undefined,undefined,'lead').textOnly).toBeUndefined();
});

it.each(['读文件，查找“不用工具”。','请判断他说的是否正确。\n> 不用工具。','如果有把握，不用工具。','无需外部服务，不用搜索工具。',
  '不使用工具的方案有哪些？','请回复，不要修改文件。','Look up an example. “No tools.”','If possible, no tools.'])(
  'does not infer tool restrictions from %s',text=>{
    expect(groupContext('team','member',[],{...question,text},[],[],32768).textOnly).toBeUndefined();
  });

it.each(['请计算：31÷2 等于多少？请只输出数字。', '不使用工具，直接回答：16 × 19 等于多少？只发数字。',
  '9 + 6 / 2？只回答数字。', 'What is 2.5 × 3? Answer only with a number.',
  '仅知道抵达时刻。要算旅途时长，还缺什么？只回答缺少的字段名。',
  '一桶水有 15 升，用掉 3 升，还剩多少升？只回答数字。'])(
  'recognizes a supplied problem without rewriting %s', text => expect(isInlineProblem(text)).toBe(true));

it.each(['直接回答：上一轮的 16×19 等于多少？只发数字。','用工具计算：16×19 等于多少？只发数字。',
  '验收时，读取表格里的 2 到 8 行，上界是多少？只回答数字。',
  '验收时，按上一次 2 到 5 的规则，下界是多少？只回答数字。',
  '测试时，从 1 到 9 的数据里查找，最大值是多少？只回答数字。',
  '测试验收时，打开附件，范围是 3 到 7，下界是多少？只回答数字。',
  '点开日历，周五有几场会？只回答数字。', '照它的规则，加 2 后是多少？只回答数字。',
  'Look up my calendar, how many events? Reply only with the number.', 'Using that rate, what is 10%? Reply only with the number.',
  '打开 2 号目录，数一下有几份文件？只回答数字。', '查 5 号和 6 号的日程，共几项？只回答数字。',
  '昨天有 7 份，今天再取 2 份，多少份？只回答数字。', '从 8 条资料中提取 3 个字段，缺什么？只回答名称。',
  '执行 1 + 3？只回答数字。', '按上文取 3 和 2，求和是多少？只回答数字。'])(
  'keeps tools available for %s', text => expect(isInlineProblem(text)).toBe(false));

it.each([
  '测试验收时，输入范围是 1 到 5 的整数。刚好超过上界的整数是多少？只回答一个数字。',
  '验收中，温度范围是 -17 到 9 度。低于下限的最大整数是多少？只回答数字。',
  '测试验收：闭区间 [1, 5] 之外，大于上界的最小整数是多少？只回答一个数字。',
  '测试时，取值范围是 50 到 70。允许的最小值是多少？只回答数字。',
  '测试验收时，整数温度范围是 17 到 29 度。刚好低于下界的整数是多少？只回答一个数字。',
  '长度的测量范围是 0.5 至 2.5 米。下限是多少？只回答数字。',
])('keeps an explicit numeric condition and its inequality intact for %s',text=>{
  expect(isInlineProblem(text)).toBe(true);
  const packet = groupContext('team','测试',['开发','测试'],{ ...question,text },[],[],32768,'测试');
  const message = createUserMessage({ source:relay.source, content:[{type:'text',text:nativeRelayPrefix('lead')},{type:'text',text:packet.text}] });
  const member = { ...binding,approvedInputs:[{id:message.id,digest:digest(message.content)}] };
  const options = { provider:'test',model:'mock',messages:[message,notice],tools:[{name:'read',description:'read',parameters:{}}] };
  const projected = groupQuestionRequest(options,member);
  expect(projected?.tools).toEqual([]);
  const blocks = projected?.messages.at(-1)?.content;
  expect(blocks?.[0]).toEqual({type:'text',text});
  expect(blocks?.[1]).toMatchObject({type:'text',text:expect.stringContaining('只输出最终数值')});
  expect(JSON.stringify(blocks?.[1]).includes('相邻整数')).toBe(text.includes('整数'));
  expect(JSON.stringify(blocks?.[1])).not.toMatch(/\d/u);
  expect(groupQuestionRequest({...options,messages:[...options.messages,input('next')]},member)).toBeUndefined();
});

it('presents one owner question without exposing packet metadata or changing the durable proof', () => {
  const original = [relay, notice];
  const view = presentGroupQuestion(original, binding);
  expect(view).toHaveLength(2);
  expect(view[1]).toEqual({ ...relay, content: [{ type: 'text', text: question.text }] });
  expect(view[0]).toBe(notice);
  expect(Object.isFrozen(view[1])).toBe(true);
  expect(original[0]?.content).toHaveLength(2);
  expect(digest(relay.content)).toBe(proof.digest);
  expect(JSON.stringify(view)).not.toContain('private-title');
});

it('drops stale catalog entries for an explicit tool opt-out without changing the saved request',()=>{
  const tools = [{name:'read',description:'read',parameters:{}}];
  const options = {provider:'test',model:'mock',messages:[relay,notice],tools};
  const worker = {...binding,standaloneQuestionId:undefined,textOnly:true};
  expect(groupQuestionRequest(options,worker)).toEqual({messages:[relay,notice],tools:[]});
  expect(options.tools).toHaveLength(1);
  expect(groupQuestionRequest(options,{...worker,textOnly:false})).toBeUndefined();
});

it.each([true,false])('keeps the original task visible on a verified supplement (text only: %s)',textOnly=>{
  const old = createAssistantMessage({source:{provider:'test',model:'mock'},content:[{type:'text',text:'unpublished response'}]});
  const follow = {...input('请补充恢复流程。'),source:{kind:'user' as const,rpcId:'extra'}};
  const entry = {id:follow.id,digest:digest(follow.content)};
  const member = {...binding,textOnly,standaloneQuestionId:undefined,followupInputs:new Map([['extra',entry]])};
  const tools = [{name:'read',description:'read',parameters:{}}];
  const options = {provider:'test',model:'mock',messages:[relay,notice,old,follow],tools};
  const view = groupQuestionRequest(options,member);
  expect(view?.messages.slice(0,3)).toEqual([relay,notice,old]);
  expect(view?.messages.at(-1)?.content[0]).toEqual(follow.content[0]);
  expect(view?.messages.at(-1)?.content[1]).toMatchObject({text:expect.stringContaining('最后一条')});
  expect(JSON.stringify(view?.messages.at(-1))).not.toContain('unpublished response');
  if(textOnly)expect(view?.tools).toEqual([]);
  else expect(view?.tools).toBe(tools);
  expect(digest(follow.content)).toBe(entry.digest);
  expect(follow.content).toHaveLength(1);
  for(const candidate of [
    {...member,resumeAllowed:true}, {...member,approvedInputs:[]}, {...member,guestQuestion:true as const},
    {...member,followupInputs:new Map([['extra',{...entry,digest:'changed'}]])},
    {...member,followupInputs:new Map([['extra',{...entry,id:'other'}]])},
    {...member,followupInputs:new Map([['other',entry]])},
  ]) expect(groupQuestionRequest(options,{...candidate,textOnly:false})).toBeUndefined();
  for(const messages of [[relay,notice,follow],[relay,notice,old,follow,old],[relay,notice,old,follow,input('new')]])
    expect(groupQuestionRequest({...options,messages},{...member,textOnly:false})).toBeUndefined();
});

it('never claims a pending input, trusts another source or projects a resumed, shared or amended request', () => {
  const absent = [relay];
  expect(presentGroupQuestion(absent, binding)).toBe(absent);
  const messages = [relay, notice];
  for (const changes of [
    { standaloneQuestionId: 'other' }, { approvedInputs: [{ digest: proof.digest }] },
    { approvedInputs: [{ ...proof, id: 'other' }] }, { approvedInputs: [proof, proof] },
    { approvedInputs: [{ ...proof, digest: 'other' }] }, { resumeAllowed: true }, { guestQuestion: true as const },
    { automaticSupergroup: true }, { restrictedInputId: 'test' }, { rootId: 'another-root' },
    { followupInputs: new Map([['another', proof]]) },
  ]) expect(presentGroupQuestion(messages, { ...binding, ...changes })).toBe(messages);
  const others: RequestMessage[][] = [[relay, relay], [relay, input('another')], [input(context.text)],
    [{ role: 'user', content: relay.content }], [{ ...relay, content: [...relay.content, { type: 'text', text: 'extra' }] }]];
  for (const other of others) {
    other.push(notice);
    expect(presentGroupQuestion(other, binding)).toBe(other);
  }
});

it.each(['这个群里一共几个人？只回答数字。', '当前群聊叫什么？只回答名称。', '问一下 Tally 共有多少项？只回答数字。',
  'How many people are in this group? Answer only with a number.', '本条发给谁？只回答名称。', '打开 README，版本是多少？只回答数字。', '已有 3 个文件，目录中还有多少个？只回答数字。',
  'Check the repo, how many files? Answer only with a number.', '列出任务，我该先做哪项？只回答名称。', '你叫什么？只回答名字。'])(
  'retains routing context for %s', text => {
    expect(groupContext('g', 'b', [], { ...question, text }, [], [], 32768).standaloneQuestionId).toBeUndefined();
  });

it('keeps history, quotes, missing sources, roles, playbooks and collaboration on the full request', () => {
  const prior = { ...question, id: 'earlier' };
  for (const result of [
    groupContext('g', 'b', [], question, [prior], [], 32768),
    groupContext('g', 'b', [], { ...question, replyTo: 'earlier' }, [], [], 32768),
    groupContext('g', 'b', [], question, [], [], 32768, 'reviewer'),
    groupContext('g', 'b', [], question, [], [], 32768, undefined, false, undefined, 'playbook'),
    groupContext('g', 'b', [], question, [], [], 32768, undefined, false, undefined, undefined, 'peer', undefined, undefined, true),
    groupContext('g', 'b', [], { ...question, text: `@peer ${question.text}` }, [], [], 32768),
    groupContext('g', 'b', [], question, [], [], 32768, undefined, false, undefined, undefined, 'joint'),
  ]) expect(result.standaloneQuestionId).toBeUndefined();
});

it.each([
  '原有 42 件，出库 16 件，退货入库 3 件。账面结余是 23 件。请说明账面是否正确，给出实际结余和算式。',
  '水箱中有 20 升水，流入 7 升，用掉 5 升。剩余 21 升是否正确？请列出算式。',
])('preserves the supplied quantities in a self-contained calculation check: %s', text => {
  expect(literalQuestion(text)).toBe(true);
  const task=groupContext('team','b',[],{...question,text},[],[],32768,'developer');
  const msg=createUserMessage({source:relay.source,content:[
    {type:'text',text:nativeRelayPrefix('lead')},{type:'text',text:task.text}]});
  const owner={...binding,approvedInputs:[{id:msg.id,digest:digest(msg.content)}]};
  const view=groupQuestionRequest({provider:'test',model:'mock',messages:[msg,notice],
    tools:[{name:'read',description:'read',parameters:{}}]},owner);
  expect(view?.tools).toEqual([]);
  expect(view?.messages.at(-1)?.content[0]).toEqual({type:'text',text});
  expect(view?.messages.at(-1)?.content[1]).toMatchObject({type:'text',text:expect.stringContaining('题面')});
});

it.each(['来自附件的 2 个批次，出货 5 件。是否正确？请列出算式。',
  '同上，增加 10，减少 5。是否正确？请列出算式。','库存 3，变化 5。请使用工具检查是否正确并列出算式。',
  '“购买 3 件，每件 7 元。总价对吗？请列出算式。”','先问同事，货物 2 件，各 2 元。金额是否正确？请列出算式。',
  '原有 15 箱，减少 2 箱。请把结论发给小组。账面是否正确？列出算式。',
  '原有 15 箱，减少 2 箱。给商家寄信。账面是否正确？请列出算式。',
  '库存有 3 件，另有两箱。请安排补货并给出算式。','有 4 箱，退回 1 箱。请根据表格判断是否正确，给出算式。'])(
  'does not shorten open-ended calculations or remove their tools: %s', text=>expect(literalQuestion(text)).toBe(false));

it('focuses a numeric follow-up on a verified reply without deriving or correcting its value', () => {
  const before = {...question, id:'source', turnId:'earlier', text:'上一次的问题，含数字 70。'};
  const reply = {...before, id:'reply', authorKind:'bot' as const, replyTo:before.id, text:'58', stopReason:'completed' as const};
  const quoted = {...question, replyTo:reply.id, text:'把引用回复里的天数增加一天，是多少？只回答数字。'};
  const previous = {...question,text:'承接上一个答案，把上次得到的数再加 3，结果是多少？只回答数字。'};
  const sibling = {...reply,id:'other'};
  const test = (source:typeof question & {replyTo?:string}, history:(typeof before | typeof reply)[],
      patch:Partial<WorkerBinding>={},playbook?:string,omitted=false) => {
    const packet = groupContext('g','member',[],source,history,[],32768,'developer',false,undefined,playbook,'peer',undefined,undefined,omitted);
    const incoming=createUserMessage({source:{kind:'agent-message',form:'relay',senderSessionId:rootId},
      content:[{type:'text',text:nativeRelayPrefix('lead')},{type:'text',text:packet.text}]});
    const options = {provider:'test',model:'mock',messages:[incoming,notice],tools:[{name:'read',description:'read',parameters:{}}]};
    const view=groupQuestionRequest(options,{...binding,standaloneQuestionId:undefined,numericFollowupId:packet.numericFollowupId,
      approvedInputs:[{id:incoming.id,digest:digest(incoming.content)}],...patch});
    expect(packet.text).toContain(before.text);
    expect(options.tools).toHaveLength(1);
    expect(options.messages[0]).toBe(incoming);
    if (!view) return;
    expect(view.tools).toEqual([]);
    expect(view.messages[0]).toBe(notice);
    expect(view.messages.at(-1)).toMatchObject({id:incoming.id,source:incoming.source});
    return view.messages.at(-1)?.content.map(c=>c.type==='text'?c.text:'').join('');
  };
  for (const [source,history] of [[quoted,[before,reply]], [previous,[before,reply,sibling]],
    [{...quoted,text:'Add 4 to the quoted reply. Answer only with a number.'},[before,reply]]] as const) {
    const shown=test(source,[...history]);
    expect(shown).toContain(source.text);
    expect(shown).toContain('58');
    expect(shown).not.toMatch(/70|59|61|62|botId|group_message/u);
  }
  for(const patch of [{resumeAllowed:true},{numericFollowupId:'other'}, {approvedInputs:[{...proof,digest:'other'}]},
    {followupInputs:new Map([['x',proof]])}, {guestQuestion:true as const}]) expect(test(quoted,[before,reply],patch)).toBeUndefined();
  expect(test(quoted,[before,reply],{},'workflow')).toBeUndefined();
  expect(test(quoted,[before,reply],{},undefined,true)).toBeUndefined();
  expect(test(quoted,[before,reply,sibling])).toBeUndefined();
  expect(test(previous,[before,reply,{...sibling,text:'57'}])).toBeUndefined();
  expect(test({...quoted,replyTo:'missing'},[before,reply])).toBeUndefined();
  for (const text of ['58 或 59','58。请发给同事','<think>58','-','58 kg'])
    expect(test(quoted,[before,{...reply,text}])).toBeUndefined();
  for(const text of ['请查看文件后把引用回复加一天，是多少？只回答数字。','把引用回复增加一天，解释原因。',
    '上次得到的数再加 3，结果是多少？只回答数字。','引用回复可靠吗？只回答数字。','引用回复加数据库里的数，是多少？只回答数字。'])
    expect(test({...quoted,text},[before,reply])).toBeUndefined();
});

it('makes only one provider call under the original lease, and never simplifies non-loop requests', async () => {
  const f = await fixture(), v = await v2Fixture();
  const admission = new MemoryAdmission(f.ctx);
  try {
    admission.start(v.kernel);
    const agent = await f.harness.create(childId, { provider: 'dp-fixture', model: 'current' });
    admission.protect(agent);
    const off = admission.registerToolReplay(agent, options => groupQuestionRequest(options, binding));
    const controller = new AbortController();
    const options = markAgentLoopRequest(Object.freeze({
      sessionId: childId, provider: 'dp-fixture', model: 'current', messages: [relay, notice], signal: controller.signal,
      tools: [{ name: 'read', description: 'fixture', parameters: {} }],
    }));
    f.adapter.onRequest = () => expect(admission.inFlight).toBe(1);
    for await (const _ of f.ctx.llm.stream(options)) {}
    expect(f.adapter.requests).toHaveLength(1);
    expect(f.adapter.requests[0]?.messages).toEqual([notice, { ...relay, content: [{ type: 'text', text: question.text }] }]);
    expect(options.messages).toEqual([relay, notice]);
    expect(f.adapter.requests[0]?.tools).toEqual([]);
    expect(options.tools).toHaveLength(1);
    expect(admission.inFlight).toBe(0);
    for await (const _ of f.ctx.llm.stream({ ...options })) {}
    expect(f.adapter.requests[1]?.messages).toEqual([relay, notice]);
    agent.ctx.emit('llm/adapters-updated');
    for await (const _ of f.ctx.llm.stream(markAgentLoopRequest({ ...options }))) {}
    expect(f.adapter.requests).toHaveLength(3);
    expect(f.adapter.requests[2]?.messages).toEqual([relay, notice]);
    expect(f.adapter.requests[2]?.tools).toEqual(options.tools);
    controller.abort();
    expect(f.adapter.requests[0]?.signal?.aborted).toBe(true);
    off();
  } finally { await admission.close(); await f.close(); await v.close(); }
});

it.each(['请仅使用 glob 工具统计当前目录有几份示例文件？只回答数字。',
  'Use only the glob tool. How many example files exist? Reply only with the number.'])(
  'offers just the explicitly requested existing tool for %s', text => {
    const packet = groupContext('g', 'b', [], { ...question, text }, [], [], 32768);
    expect(packet.text).not.toMatch(/题面自足时不用工具|self-contained tasks use no tools/u);
    const original = { ...relay, content: [{ type: 'text' as const, text: nativeRelayPrefix('lead') },
      { type: 'text' as const, text: packet.text }] };
    const owner = { ...binding, standaloneQuestionId: packet.standaloneQuestionId,
      approvedInputs: [{ id: original.id, digest: digest(original.content) }] };
    const glob = { name: 'glob', description: 'fixture', parameters: {} };
    const request = { provider: 'test', model: 'mock', messages: [original, notice], tools: [glob, { ...glob, name: 'read' }] };
    const view = groupQuestionRequest(request, owner);
    expect(view?.tools).toEqual([glob]);
    expect(view?.tools?.[0]).toBe(glob);
    expect(view?.messages.at(-1)?.content[0]).toEqual({ type: 'text', text });
    expect(groupQuestionRequest({ ...request, tools: [] }, owner)).toBeUndefined();
    expect(groupQuestionRequest({ ...request, tools: [glob, glob] }, owner)).toBeUndefined();
    expect(request.tools).toHaveLength(2);
  });

it.each(['不要使用 glob 工具。', '“请仅使用 glob 工具”是什么意思？', '只使用 bash 工具', 'Use only the write tool.',
  'Do not use only the read tool.', '仅使用 glob 和 grep 工具。'])(
  'does not treat %s as an exclusive read request', text => expect(requestedReadTool(text)).toBeUndefined());

it('offers the native shell only for the initial approved verification input', () => {
  const shell = { name:'bash', description:'execute', parameters:{} };
  const options = { provider:'test', model:'mock', messages:[relay,notice], tools:[shell,{ ...shell, name:'read' }] };
  const tester: WorkerBinding = { ...binding, standaloneQuestionId:undefined, verifyDevelopment:true };
  const projected = groupQuestionRequest(options,tester);
  expect(projected?.messages).toEqual([notice,relay]);
  expect(projected?.tools).toEqual([shell]);
  expect(projected?.tools?.[0]).toBe(shell);
  expect(options.tools).toHaveLength(2);
  expect(groupQuestionRequest({ ...options,tools:options.tools.slice(1) },tester)).toBeUndefined();
  expect(groupQuestionRequest({ ...options,messages:[relay,notice,input('next')] },tester)).toBeUndefined();
  const response = createAssistantMessage({source:{provider:'test',model:'mock'},content:[{type:'text',text:'observed'}]});
  expect(groupQuestionRequest({ ...options,messages:[relay,notice,response] },tester)).toBeUndefined();
  expect(groupQuestionRequest(options,{...tester,approvedInputs:[]})).toBeUndefined();
  expect(groupQuestionRequest(options,{...tester,resumeAllowed:true})).toBeUndefined();
  const suite = { author:true, entry:'a.cjs', file:'a.test.cjs', cwd:'/project', command:'node --test a.test.cjs' };
  expect(groupQuestionRequest(options,{...tester,suite})?.tools).toEqual([options.tools[1]]);
  const written = { ...suite, version:'a'.repeat(64) };
  const follow = { ...options, messages:[relay,notice,response] };
  const write = { ...shell, name:'write' };
  const catalog = [...options.tools, write, {...shell, name:'glob'}, {...shell, name:'edit'}];
  const authoring = { ...follow, tools:catalog };
  const native = (name:string, key='file_path') => ({
    name,description:'native',parameters:{type:'object',properties:{[key]:{type:'string',description:'native'}}},
  });
  const bash = native('bash','command');
  bash.parameters.properties.workdir = { type:'string', description:'optional' };
  const writer = native('write');
  writer.parameters.properties.sandbox_permissions = {type:'string',description:'optional'};
  const originals = [native('read'),writer,bash];
  const originalSchemas = structuredClone(originals);
  const task = groupContext('Inbox','Tester',[],{...question,id:'qa',text:`QA ${question.text}`},
    [question],[],32768,undefined,false,undefined,undefined,'acceptance',undefined,undefined,false,undefined,suite,undefined,question);
  const request = createUserMessage({ source:{ kind:'agent-message', form:'relay', senderSessionId:rootId },
    content:[{type:'text',text:nativeRelayPrefix('lead')},{type:'text',text:task.text}] });
  const member = {...tester, suite, approvedInputs:[{id:request.id,digest:digest(request.content)}]};
  const start = groupQuestionRequest({...options,messages:[request,notice],tools:originals},member);
  expect(start?.messages).toEqual([notice,request]);
  expect(start?.tools).toMatchObject([{name:'read',parameters:{properties:{file_path:{enum:['./a.cjs']}}}}]);
  const blind = groupQuestionRequest({...options,messages:[request,notice],tools:originals},
    {...member,suite:{...suite,startedEmpty:true}});
  expect(blind?.messages).toEqual([notice,request]);
  expect(blind?.tools?.[0]?.parameters.properties).not.toHaveProperty('sandbox_permissions');
  expect(blind?.tools).toMatchObject([{name:'write',parameters:{properties:{file_path:{enum:['./a.test.cjs']}}}}]);
  const next = {...authoring,tools:originals,messages:[request,notice,response]};
  expect(groupQuestionRequest(next,member)?.tools).toMatchObject([
    {name:'write',parameters:{properties:{file_path:{enum:['./a.test.cjs']}}}},
  ]);
  expect(groupQuestionRequest(next,{...member,suite:written})?.tools?.[0]?.parameters.properties).not.toHaveProperty('workdir');
  expect(bash.parameters.properties).toHaveProperty('workdir');
  expect(groupQuestionRequest(next,{...member,suite:written})?.tools).toMatchObject([
    {name:'bash',parameters:{properties:{command:{enum:[suite.command]}}}},
  ]);
  expect(originals).toEqual(originalSchemas);
  const author = groupQuestionRequest(authoring,{...tester,suite});
  expect(author?.tools).toEqual([write]);
  expect(author?.messages).toEqual(follow.messages);
  expect(groupQuestionRequest(follow,{...tester,suite})?.tools).toEqual([]);
  expect(groupQuestionRequest(authoring,{...tester,suite:written})?.tools).toEqual([shell]);
  expect(groupQuestionRequest(authoring,{...tester,suite:{...written,author:false}})?.tools).toEqual([shell]);
  expect(catalog).toHaveLength(5);
  expect(groupQuestionRequest(follow,{...tester,suite:written})?.tools).toEqual([shell]);
  for (const author of [true,false]) {
    const report = groupQuestionRequest(follow,{...tester,suite:{...written,author,finished:true}});
    expect(report?.tools).toEqual([]);
    expect(report?.messages).toEqual(follow.messages);
  }
});

it('keeps direct write requests at user level with their conditions and the original tool set',()=>{
  const text='@开发 请用 write 工具在本群项目创建 demo.txt。若未获批准，请停止。';
  const payload=groupContext('team','开发',['开发','QA'],{...question,text},[],[],32768);
  const task=createUserMessage({source:relay.source,content:[{type:'text',text:nativeRelayPrefix('lead')},
    {type:'text',text:payload.text}]});
  const member={...binding,standaloneQuestionId:question.id,approvedInputs:[{id:task.id,digest:digest(task.content)}]};
  const tools=[{name:'write',description:'native',parameters:{}},{name:'read',description:'native',parameters:{}}];
  const opts={provider:'test',model:'mock',messages:[task,notice],tools};
  const projected=groupQuestionRequest(opts,member);
  expect(projected?.messages.at(-1)?.content[0]).toEqual({type:'text',text:text.slice(4)});
  expect(projected?.tools).toEqual(tools);
  expect(groupQuestionRequest({...opts,tools:[]},member)?.tools).toEqual([]);
  expect(addressedProblem(text,['开发'])).toBe(false);
  expect(groupQuestionRequest(opts,{...member,standaloneQuestionId:undefined})).toBeUndefined();
});

it('presents the verified one-pass task last, retaining owner constraints and the Bot sender',()=>{
  const owner={...question,text:'请分别委派，开发计算第一项，测试计算第二项。不可写文件。'};
  const task={...question,id:'assigned',seq:2,replyTo:owner.id,authorKind:'bot' as const,
    speaker:{name:'lead',bot:{botId:'lead-private-id',botCreatedAt:1}},text:'请计算 18 × 7 的结果。只回复计算结果。'};
  const prompt=groupContext('private-team','developer',['lead-private-id','developer'],task,[owner],[],32768,
    '开发',false,undefined,undefined,'assignment');
  const assigned=createUserMessage({source:relay.source,
    content:[{type:'text',text:nativeRelayPrefix('lead')},{type:'text',text:prompt.text}]});
  const assignment={ownerId:owner.id,id:task.id,target:'developer',role:'开发'};
  const member:WorkerBinding={...binding,standaloneQuestionId:undefined,assignment,
    approvedInputs:[{id:assigned.id,digest:digest(assigned.content)}]};
  const instruction={...notice,content:[{type:'text' as const,text:assignmentBoundary}]};
  const options={provider:'test',model:'mock',messages:[assigned,instruction],tools:[{name:'read',description:'read',parameters:{}}]};
  const result=groupQuestionRequest(options,member);
  expect(result?.messages[0]).toBe(instruction);
  expect(result?.tools).toEqual(options.tools);
  const last=result?.messages.at(-1);
  expect(last).toMatchObject({id:assigned.id,source:assigned.source});
  const part=last?.content[0];
  if (part?.type!=='text') throw new Error('Missing verified assignment');
  expect(JSON.parse(part.text.split('\n')[0]??'')).toEqual({member:'developer',rolePreference:'开发',
    userRequest:owner.text,assignedByBot:'lead',yourTask:task.text});
  expect(part.text).not.toContain('lead-private-id');
  expect(options.messages[0]).toBe(assigned);
  for (const patch of [{resumeAllowed:true},{assignment:{...assignment,ownerId:'changed'}},
    {assignment:{...assignment,id:'changed'}},{restrictedInputId:'other'},{approvedInputs:[proof]}])
    expect(groupQuestionRequest(options,{...member,...patch})).toBeUndefined();
  for (const messages of [[assigned,notice],[assigned,instruction,input('supplement')],[relay,instruction]])
    expect(groupQuestionRequest({...options,messages},member)).toBeUndefined();
});

it('offers only the existing planning tool for an admitted development decision', () => {
  const msg = { name:'group_message', description:'plan', parameters:{} };
  const options = { provider:'test', model:'mock', messages:[relay,notice], tools:[msg,{ ...msg, name:'read' }] };
  const leader: WorkerBinding = { ...binding, standaloneQuestionId:undefined, coordination:'dispatch',
    development:{ question:question.text, members:new Map([['m1','one'],['m2','two']]) } };
  const projected = groupQuestionRequest(options,leader);
  const dispatch = {...leader,development:undefined,recipientAliases:new Map([['m2','two']])};
  expect(groupQuestionRequest(options,dispatch)).toEqual({messages:[notice,relay],tools:[msg]});
  expect(groupQuestionRequest({...options,messages:[relay,notice,input('other')]},dispatch)).toBeUndefined();
  expect(groupQuestionRequest(options,{...dispatch,resumeAllowed:true})).toBeUndefined();
  expect(groupQuestionRequest(options,{...dispatch,recipientAliases:undefined})).toBeUndefined();
  const monitor = { ...binding, standaloneQuestionId:undefined, coordination:'summary' as const };
  const review = { ...monitor, coordination:'review' as const, repair:{ review:{inputs:'[1]'} } as WorkerBinding['repair'] };
  const after = { ...options, messages:[...options.messages,
    createAssistantMessage({source:{provider:'test',model:'mock'},content:[{type:'text',text:'done'}]})] };
  expect(groupQuestionRequest(options,review)?.tools).toEqual([msg]);
  for (const decision of [{planAccepted:true},{planRejected:true}])
    expect(groupQuestionRequest(after,{...review,...decision})).toEqual({ messages:after.messages,tools:[] });
  const observation = groupQuestionRequest(options,monitor);
  expect(observation?.tools).toEqual([]);
  expect(observation?.messages).toEqual(options.messages);
  expect(groupQuestionRequest({ ...options, messages:[relay,input('another')] },monitor)).toBeUndefined();
  expect(projected?.messages).toEqual([notice,relay]);
  expect(projected?.messages.at(-1)).toBe(relay);
  expect(projected?.tools).toEqual([msg]);
  expect(projected?.tools?.[0]).toBe(msg);
  expect(options.messages).toEqual([relay,notice]);
  for (const changes of [{ planAccepted:true }, { planRejected:true }, { resumeAllowed:true },
    { followupInputs:new Map([['extra',proof]]) },{ approvedInputs:[{ ...proof,digest:'changed' }] }])
    expect(groupQuestionRequest(options,{ ...leader,...changes })).toBeUndefined();
  expect(groupQuestionRequest({ ...options,tools:[] },leader)).toBeUndefined();
  expect(groupQuestionRequest({ ...options,tools:[msg,msg] },leader)).toBeUndefined();
  expect(groupQuestionRequest({ ...options,messages:[relay,notice,input('another')] },leader)).toBeUndefined();
});

it('offers a single entry write or a read before repair, then only a handoff for this approved input', () => {
  const file = 'entry.cjs';
  const step = (name:string, path=file, isError=false) => [
    {type:'tool/call',data:{name,callId:name,arguments:JSON.stringify({file_path:path})}},
    {type:'tool/result',data:{message:{toolCallId:name,isError,content:[{type:'text',text:'native result'}]}}},
  ];
  const user = {type:'user/message',data:relay};
  const tools = ['read','write','bash','edit','web_fetch','schedule_create'].map(name=>({name,description:'native',parameters:{}}));
  const options = {provider:'test',model:'mock',messages:[relay,notice],tools};
  const view = (events:unknown[], patch: Partial<WorkerBinding>={}, catalog=tools) => groupQuestionRequest({...options,tools:catalog},{
    ...binding,firstBuildEntry:file,buildDirectory:'/workspace',standaloneQuestionId:undefined,
    agent:{ctx:{get:()=>({get:()=>'/workspace'})},session:{snapshotEvents:()=>events}} as unknown as WorkerBinding['agent'],...patch,
  });
  const offered = (events:unknown[], patch?:Partial<WorkerBinding>)=>view(events,patch)?.tools?.map(tool=>tool.name);
  const repair = {firstBuildEntry:undefined,repairEntry:file};
  const read = step('read','./entry.cjs'), write = step('write','/workspace/entry.cjs');
  expect(offered([user])).toEqual(['write']);
  expect(view([user])?.messages).toEqual([notice,relay]);
  expect(offered([user,...step('write',file,true)])).toEqual(['write']);
  const denied = [...step('list','.',true),...step('unknown','.',true)];
  expect(offered([user,...denied])).toEqual(['write']);
  expect(offered([user,...denied,...write])).toEqual([]);
  expect(offered([user,...denied,...step('list','.',true)])).toEqual([]);
  expect(offered([user,...step('list','.',true)],repair)).toEqual(['read']);
  expect(view([user,...write])).toEqual({messages:options.messages,tools:[]});
  expect(offered([user],repair)).toEqual(['read']);
  expect(offered([user,...step('read',file,true)],repair)).toEqual(['read']);
  expect(offered([user,...read],repair)).toEqual(['write','edit']);
  const fresh = {...repair,repairProof:{entry:file,cwd:'/workspace',version:'original',suite:'entry.test.cjs',suiteVersion:'current',wholeFile:true}};
  expect(offered([user],fresh)).toEqual(['read']);
  expect(offered([user,...read],fresh)).toEqual(['write']);
  expect(offered([user,...read,...write],fresh)).toEqual([]);
  expect(view([user,...read],fresh,tools.filter(t=>t.name!=='write'))?.tools?.map(t=>t.name)).toEqual(['edit']);
  expect(offered([user,...read,...step('edit',file,true)],repair)).toEqual(['write','edit']);
  expect(offered([user,...read,...write],repair)).toEqual([]);
  expect(offered([user,...read,...step('edit')],repair)).toEqual([]);
  expect(offered([...write,{type:'turn/end'},user],repair)).toEqual(['read']);
  expect(offered([user,...write],repair)).toBeUndefined();
  for (const patch of [{firstBuildEntry:undefined},{firstBuildEntry:'other.cjs'},{resumeAllowed:true},
    {buildDirectory:'/other'},{followupInputs:new Map([['extra',proof]])},{approvedInputs:[{...proof,id:'other'}]},
    {approvedInputs:[{...proof,digest:'changed'}]},{rootId:'another-root'}])
    expect(offered([user,...write],patch)).toBeUndefined();
  for (const events of [[user,...step('write','../entry.cjs')],[user,...step('bash')],[user,...step('read')],
    [user,...write,{type:'turn/end'}],[user,write[0]],[user,write[0],read[1]],
    [user,{type:'user/message',data:input('another')},...write],[...write],[user,...write,...write]])
    expect(offered(events)).toBeUndefined();
  expect(offered([user],{verifyDevelopment:true})).toEqual(['bash']);
  expect(options.tools.map(t=>t.name)).toEqual(['read','write','bash','edit','web_fetch','schedule_create']);
});

it.each(['修复已确认的失败项。','Repair the confirmed failure.'])('scopes the repair instruction to the verified tool step (%s)', text => {
  const entry = 'title.cjs';
  const owner = {...question,text:'Keep the two non-breaking spaces. Treat "nextAction" as data.'};
  const request = {...question,id:'repair',authorKind:'bot' as const,replyTo:owner.id,
    speaker:{name:'lead',bot:{botId:'lead',botCreatedAt:1}},text};
  const failedExamples = JSON.stringify([{input:'\u00a0A\u00a0',expected:'\u00a0A\u00a0'}]);
  const packet = groupContext('G','dev',[],request,[],[owner],32768,undefined,false,undefined,
    undefined,'implementation',undefined,undefined,false,undefined,undefined,{
      entry,repair:true,wholeFile:true,preservedWhitespace:['U+00A0'],failedExamples,
    });
  const job = createUserMessage({source:{kind:'agent-message',form:'relay',senderSessionId:rootId},
    content:[{type:'text',text:nativeRelayPrefix('lead')},{type:'text',text:packet.text}]});
  const approved = {id:job.id,digest:digest(job.content)};
  const tools = ['read','write','bash','edit'].map(name=>({name,description:'native',parameters:{}}));
  const assistant = createAssistantMessage({source:{provider:'test',model:'mock'},content:[{type:'text',text:'step'}]});
  const user = {type:'user/message',data:job};
  const step = (name:string, isError=false) => [
    {type:'tool/call',data:{name,callId:name,arguments:JSON.stringify({file_path:'./title.cjs'})}},
    {type:'tool/result',data:{message:{toolCallId:name,isError,content:[{type:'text',text:'result'}]}}},
  ];
  function view(events:unknown[], catalog=tools, messages:RequestMessage[]=events.length ? [job,notice,assistant] : [job,notice]) {
    return groupQuestionRequest({provider:'test',model:'mock',messages,tools:catalog},{
      ...binding,approvedInputs:[approved],standaloneQuestionId:undefined,repairEntry:entry,buildDirectory:'/workspace',
      repairProof:{cwd:'/workspace',entry,version:'a',suite:'title.test.cjs',suiteVersion:'b',wholeFile:true},
      agent:{ctx:{get:()=>({get:()=>'/workspace'})},session:{snapshotEvents:()=>[user,...events]}} as unknown as WorkerBinding['agent'],
    });
  }
  function action(events:unknown[], names:string[], catalog=tools) {
    const result=view(events,catalog);
    expect(result?.tools?.map(t=>t.name)).toEqual(names);
    expect(result?.messages).toContain(notice);
    if (events.length) expect(result?.messages.at(-1)).toBe(assistant);
    const message=result?.messages.find(m=>m.role==='user' && m.id===job.id);
    const part=message?.content[1];
    if (part?.type!=='text') throw new Error('missing worker request');
    const body=JSON.parse(part.text.slice(part.text.lastIndexOf('\n')+1));
    expect({...body,nextAction:null}).toEqual({...JSON.parse(packet.text.slice(packet.text.lastIndexOf('\n')+1)),nextAction:null});
    expect(body.history[0].text).toBe(owner.text);
    expect(body.failedUserExamples).toBe(failedExamples);
    return body.nextAction as string;
  }
  const rejected=step('write',true), read=step('read');
  const first = action([],['read']);
  expect(first).toContain('read');
  expect(first).toContain('./title.cjs');
  expect(first).not.toMatch(/write|edit|content|bash/u);
  expect(action(rejected,['read'])).toBe(first);
  expect(action([...rejected,...rejected],['read'])).toBe(first);
  expect(action([...rejected,...rejected,...read,...step('run_command',true)],[])).toContain('[BLOCKED]');
  expect(action(step('read',true),['read'])).toBe(first);
  const update=action([...rejected,...read],['write']);
  expect(update).toContain('write');
  expect(update).toContain('content');
  expect(update).toContain('U+00A0');
  expect(update).not.toMatch(/\b(?:read|edit|bash)\b/u);
  expect(action(read,['edit'],tools.filter(t=>t.name!=='write'))).not.toMatch(/\bwrite\b/u);
  expect(action([...read,...step('write')],[])).not.toMatch(/\b(?:read|write|edit|bash)\b/u);
  expect(view([],tools,[job,notice,input('extra')])?.messages[0]).toBe(job);
  expect(view([],tools,[{...job,content:relay.content},notice])?.messages[0]?.content).toEqual(relay.content);
  expect(digest(job.content)).toBe(approved.digest);
});

it('only shortens independent questions for a resolved audience', () => {
  const names = ['开发', '测试'];
  expect(addressedProblem('@开发 @测试 请各自只回答 9 减 5 的结果。', names)).toBe(true);
  expect(addressedProblem('@everyone 11 + 4？只回答数字。', names)).toBe(true);
  expect(addressedProblem('@测试 只输出 17.2 × 3 的结果。', names)).toBe(true);
  for (const text of ['@群外 请只回答 2+3 的结果。', '@开发 请转问 @测试 只回答 2+3 的结果。',
    '@开发 请读项目，查一下还有几项？只回答数字。', '@测试 只回答 7-4 的结果。随后写入文件。',
    '@测试 根据上文回答 9-2 的结果。', '请分别只回答 8-2 的结果。', '@开发 @测试 请一起验收。']) {
    expect(addressedProblem(text, names)).toBe(false);
  }
});

it.each([
  ['@everyone ', '8 × 3？只回答数字。'],
  ['', '不使用工具，直接回答：16 × 19 等于多少？只发数字。'],
  ['@开发 ', '字母 p 的大写是什么？只回答一个字母。'],
  ['', '小写的字母 B 是什么？只回答一个字母。'],
])('keeps the original relay but presents only the literal task for %s', (prefix, body) => {
  const text = prefix + body;
  const packet = groupContext('team', '开发', ['开发', '测试'], { ...question, text }, [], [], 32768, '开发', false, undefined, undefined, 'peer');
  const message = createUserMessage({ source: relay.source, content: [{ type: 'text', text: nativeRelayPrefix('lead') }, { type:'text', text:packet.text }] });
  const receipt = { id:message.id, digest:digest(message.content) };
  const member = { ...binding, approvedInputs:[receipt] };
  const options = { provider:'test', model:'mock', messages:[message,notice], tools:[{name:'read', description:'read', parameters:{}}] };
  const projected = groupQuestionRequest(options,member);
  expect(projected?.tools).toEqual([]);
  expect(projected?.messages).toHaveLength(2);
  expect(projected?.messages[0]).toBe(notice);
  expect(projected?.messages.at(-1)?.content[0]).toEqual({type:'text', text:body});
  const reminder = projected?.messages.at(-1)?.content[1];
  if (body.includes('字母')) expect(reminder).toMatchObject({ text:expect.stringContaining(body.includes('小写') ? '小写英文字母' : '大写英文字母') });
  if (prefix) expect(JSON.stringify(projected?.messages)).not.toContain(prefix.trim());
  expect(packet.text).toContain(text);
  expect(digest(message.content)).toBe(receipt.digest);
  expect(groupQuestionRequest(options,{...member,approvedInputs:[{...receipt,digest:'changed'}]})).toBeUndefined();
  expect(groupQuestionRequest(options,{...member,resumeAllowed:true})).toBeUndefined();
});

it.each([
  ['@开发 @测试 请各自只回答 9 减 5 的结果。','9 减 5'],
  ['@开发 @测试 请各自只回答 17 减 8 的结果。','17 减 8'],
  ['请只回答 +7.5 乘以 -3 的结果。','+7.5 乘以 -3'],
  ['请依次各自回答 13 × 4 的结果，每人只输出数字。','13 × 4'],
  ['请轮流计算 2.5 加 3，各自只回复一个数字。','2.5 加 3'],
  ['请分别回答 -4.5 ÷ +3 + 2 的结果，每位成员只回复数字。','-4.5 ÷ +3 + 2'],
  ['@开发 @测试 请各自计算 9 减 5，只回复一个数字。','9 减 5'],
])('leaves coordination to the host and preserves the exact expression in %s',(text, expression)=>{
  const packet = groupContext('team','开发',['开发','测试'],{ ...question,text },[],[],32768,'开发');
  const message = createUserMessage({ source:relay.source, content:[{type:'text',text:nativeRelayPrefix('lead')},{type:'text',text:packet.text}] });
  const receipt = { id:message.id,digest:digest(message.content) };
  const member = { ...binding,approvedInputs:[receipt] };
  const options = { provider:'test',model:'mock',messages:[message,notice],tools:[{name:'read',description:'read',parameters:{}}] };
  const projected = groupQuestionRequest(options,member);
  expect(projected?.messages).toEqual([notice,{...message,content:[{type:'text',text:expression+' 等于多少？只回答数字。'}]}]);
  expect(projected?.tools).toEqual([]);
  expect(packet.text).toContain(text);
  expect(digest(message.content)).toBe(receipt.digest);
  expect(groupQuestionRequest(options,{...member,resumeAllowed:true})).toBeUndefined();
});

it('keeps the transcript and tools available for dependent or qualified requests to all members', () => {
  for (const text of ['根据上一位的结果再加 3，每人只输出数字。','查一下文件，每人只输出数字。',
    '按整轮发言先后各加 2，每人只输出数字。','回答 8 加 3 的结果，每人只输出数字或名称。',
    '回答 8 加 3 的结果，每人只输出数字。请接着分析。','请各自回答 8 + 3 的结果并写入文件。'])
    expect(literalQuestion(text)).toBe(false);
});

it('keeps full support for indirect questions even when the answer is a single letter', () => {
  for (const text of ['根据上文，只回答一个字母。','文档中的代号是什么？只回答一个字母。','字母 B 的大写是什么？只回答一个字母。然后发送。'])
    expect(literalQuestion(text)).toBe(false);
});

it('keeps the original motion next to the current task without giving a speaker new tools', () => {
  const instructions = '针对原题反驳', motion = '听证会应不应该延长？';
  const data = { earlierContentOmitted:false, history:[{speaker:'owner',authorKind:'user',text:motion},
    {speaker:'Blue',authorKind:'bot',text:'仅在周末延长。'}],
    questionSource:{authorKind:'bot',speaker:{name:'Leader'}},question:'红方举一个反例',nextAction:instructions };
  const packet = 'Group: "test"\nAssigned role (preference only): "coding"\n'+JSON.stringify(data);
  const msg = createUserMessage({ source:{kind:'agent-message',form:'relay',senderSessionId:rootId},
    content:[{type:'text',text:nativeRelayPrefix('lead')},{type:'text',text:packet}] });
  const runtime = {...input(reviewBoundary),source:{kind:'runtime-context'}} as unknown as typeof msg;
  const options = {provider:'test',model:'mock',messages:[msg,runtime],
    tools:['group_message','read'].map(name=>({name,description:'test',parameters:{}}))};
  const member: WorkerBinding = {...binding,standaloneQuestionId:undefined,coordination:'summary',
    approvedInputs:[{id:msg.id,digest:digest(msg.content)}],structuredReview:{chinese:true,instructions}};
  const responsive=groupQuestionRequest(options,{...member,structuredReview:{chinese:true,instructions,speaking:'assigned'}});
  const one=JSON.stringify(responsive?.messages.at(-1)?.content);
  expect(one).toContain('上一位成员的原话');
  expect(one?.indexOf(motion)).toBeLessThan(one?.indexOf('仅在周末延长。') ?? -1);
  expect(one?.split('仅在周末延长。')).toHaveLength(2);
  const projected = groupQuestionRequest(options,member);
  expect(projected?.tools).toEqual([]);
  expect(projected?.messages[0]).toBe(runtime);
  expect(projected?.messages[1]).toMatchObject({id:msg.id,source:msg.source});
  const view = JSON.stringify(projected?.messages[1]?.content);
  for (const text of [motion,'仅在周末延长。',data.question,instructions]) expect(view).toContain(text);
  expect(view).not.toContain('coding');
  expect(options.messages[0]).toBe(msg);
  const chair: WorkerBinding = {...member,coordination:'review',structuredReview:{chinese:true,instructions,
    action:{kind:'followup',number:2,blue:'b',red:'r'}}};
  expect(groupQuestionRequest(options,chair)?.tools).toEqual([options.tools[0]]);
  expect(groupQuestionRequest(options,{...chair,reviewChoice:'reject'})?.tools).toEqual([]);
  expect(groupQuestionRequest(options,{...chair,approvedInputs:[{id:msg.id,digest:'wrong'}]})).toBeUndefined();
  expect(groupQuestionRequest({...options,messages:[msg,notice]},chair)).toBeUndefined();
  expect(groupQuestionRequest(options,{...chair,restrictedInputId:'other'})).toBeUndefined();
});

it('keeps the admitted roster at user level and offers only the actual selection tool to a new chair', () => {
  const instructions = '选两人', motion = '蓝方给方案，红方测试后给出裁决。';
  const data = {earlierContentOmitted:false,history:[],questionSource:{authorKind:'user'},question:motion,nextAction:instructions};
  const directory='Members: '+JSON.stringify(['Leader','Blue (memberId=m2)','Red (memberId=m3)']);
  const runtime = {...input(reviewBoundary),source:{kind:'runtime-context'}} as unknown as ReturnType<typeof createUserMessage>;
  const projected=(members:string, change:Partial<WorkerBinding>={}, request:unknown=data)=>{
    const packet='Group: "test"\n'+members+'\nTarget: "Leader"\n'+JSON.stringify(request);
    const msg = createUserMessage({source:{kind:'agent-message',form:'relay',senderSessionId:rootId},
      content:[{type:'text',text:nativeRelayPrefix('lead')},{type:'text',text:packet}]});
    const options={provider:'test',model:'mock',messages:[msg,runtime],
      tools:['group_message','read'].map(name=>({name,description:'test',parameters:{}}))};
    const chair:WorkerBinding={...binding,standaloneQuestionId:undefined,coordination:'dispatch',
      approvedInputs:[{id:msg.id,digest:digest(msg.content)}],structuredReview:{chinese:true,instructions,
        action:{kind:'start',members:new Map([['m2','blue'],['m3','red']])}},...change};
    return groupQuestionRequest(options,chair);
  };
  const first=projected(directory);
  expect(first?.messages[0]).toBe(runtime);
  expect(first?.tools?.map(t=>t.name)).toEqual(['group_message']);
  const visible=JSON.stringify(first?.messages[1]?.content);
  expect(visible).toContain('memberId=m2');
  expect(visible).toContain(motion);
  expect(visible).not.toContain('questionSource');
  expect(projected(directory,{approvedInputs:[]})).toBeUndefined();
  const stale=projected(directory,{coordination:'summary'});
  expect(stale?.tools).toEqual([]);
  expect(JSON.stringify(stale?.messages[0]?.content)).toContain('questionSource');
  expect(projected('Members: {}')).toBeUndefined();
  expect(projected(directory,{}, {...data,history:[{authorKind:'bot',text:'prior',speaker:'one'}]})).toBeUndefined();
});
