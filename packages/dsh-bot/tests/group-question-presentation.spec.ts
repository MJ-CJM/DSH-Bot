import { createAssistantMessage, createUserMessage, markAgentLoopRequest, type RequestMessage } from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import { expect, it } from 'vitest';
import { digest } from '../src/host/common/operations.js';
import { nativeRelayPrefix } from '../src/host/common/subagent-activation.js';
import { groupQuestionRequest, isInlineProblem, requestedReadTool, presentGroupQuestion, questionBoundary } from '../src/host/groups/question-presentation.js';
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

it.each(['9 + 6 / 2？只回答数字。', 'What is 2.5 × 3? Answer only with a number.',
  '仅知道抵达时刻。要算旅途时长，还缺什么？只回答缺少的字段名。',
  '一桶水有 15 升，用掉 3 升，还剩多少升？只回答数字。'])(
  'recognizes a supplied problem without rewriting %s', text => expect(isInlineProblem(text)).toBe(true));

it.each(['点开日历，周五有几场会？只回答数字。', '照它的规则，加 2 后是多少？只回答数字。',
  'Look up my calendar, how many events? Reply only with the number.', 'Using that rate, what is 10%? Reply only with the number.',
  '打开 2 号目录，数一下有几份文件？只回答数字。', '查 5 号和 6 号的日程，共几项？只回答数字。',
  '昨天有 7 份，今天再取 2 份，多少份？只回答数字。', '从 8 条资料中提取 3 个字段，缺什么？只回答名称。',
  '执行 1 + 3？只回答数字。', '按上文取 3 和 2，求和是多少？只回答数字。'])(
  'keeps tools available for %s', text => expect(isInlineProblem(text)).toBe(false));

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
    expect(view?.tools[0]).toBe(glob);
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
  const originals = [native('read'),native('write'),native('bash','command')];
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
  expect(blind?.tools).toMatchObject([{name:'write',parameters:{properties:{file_path:{enum:['./a.test.cjs']}}}}]);
  const next = {...authoring,tools:originals,messages:[request,notice,response]};
  expect(groupQuestionRequest(next,member)?.tools).toMatchObject([
    {name:'write',parameters:{properties:{file_path:{enum:['./a.test.cjs']}}}},
  ]);
  expect(groupQuestionRequest(next,{...member,suite:written})?.tools).toMatchObject([
    {name:'bash',parameters:{properties:{command:{enum:[suite.command]}}}},
  ]);
  expect(originals).toEqual([native('read'),native('write'),native('bash','command')]);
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

it('offers only the existing planning tool for an admitted development decision', () => {
  const msg = { name:'group_message', description:'plan', parameters:{} };
  const options = { provider:'test', model:'mock', messages:[relay,notice], tools:[msg,{ ...msg, name:'read' }] };
  const leader: WorkerBinding = { ...binding, standaloneQuestionId:undefined, coordination:'dispatch',
    development:{ question:question.text, members:new Map([['m1','one'],['m2','two']]) } };
  const projected = groupQuestionRequest(options,leader);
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
  const view = (events:unknown[], patch: Partial<WorkerBinding>={}) => groupQuestionRequest(options,{
    ...binding,firstBuildEntry:file,buildDirectory:'/workspace',standaloneQuestionId:undefined,
    agent:{ctx:{get:()=>({get:()=>'/workspace'})},session:{snapshotEvents:()=>events}} as unknown as WorkerBinding['agent'],...patch,
  });
  const offered = (events:unknown[], patch?:Partial<WorkerBinding>)=>view(events,patch)?.tools.map(tool=>tool.name);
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
