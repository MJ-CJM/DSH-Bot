import { afterEach, expect, test, vi } from 'vitest';
import { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { SubagentActivationSpec } from '@deepseek-ai/dsh-subagent';
import { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm';
import { createScope } from '@deepseek-ai/dsh-scope';
import { Session, SessionId } from '@deepseek-ai/dsh-session';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';
import ToolRuntime from '@deepseek-ai/dsh-tools';
import ApprovalService from '@deepseek-ai/dsh-user-approval';
import { bindings } from '../src/host/data-flow/agent-binding.js';
import { registerDelegateTool } from '../src/host/delegate/tool.js';
import { fullAccess } from '../src/host/common/confirmations.js';
import { registerMessageTool } from '../src/host/messaging/tool.js';
import { MessagingSafety } from '../src/host/messaging/safety.js';
import { teammatesGuidance } from '../src/host/messaging/guidance.js';
import { Config as RegistryConfig } from '../src/host/registry-config.js';
import en from '../locale/en.json' with { type: 'json' };

// Desktop 「完全权限」 = approval never + sandbox danger-full-access (#92): the Bot decides its own delegation.
const contexts: Context[] = [];
afterEach(async () => { await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose())); });

async function setup(policy: 'ask' | 'never', mode: 'danger-full-access' | 'workspace-write') {
  const ctx = new Context(); contexts.push(ctx);
  await ctx.plugin(SystemPrompt, {}).await();
  await ctx.plugin(ToolRuntime, { mode: 'native' }).await();
  await ctx.plugin(ApprovalService, { policy }).await();
  ctx.provide('dshBots', { config: { supergroup: { enabled: false } },
    get: async (id: string) => ({ id, name: id, createdAt: id === 'beta' ? 2 : 1, updatedAt: 3 }),
    status: async () => [{ id: 'beta', presetId: 'bot-beta', preset: { state: 'ok' } }] } as unknown as Context['dshBots']);
  ctx.provide('sandboxPolicy', { resolve: () => ({ mode, workspaceRoot: '/' }) } as never);
  ctx.provide('dshBotAutomationStores', { runs: {} } as Context['dshBotAutomationStores']);
  const startActivation = vi.fn(async (spec: SubagentActivationSpec) => ({
    childId: spec.childId ?? 'child-beta', result: new Promise<never>(() => {}), dispose: async () => {} }));
  const provider = { inheritsParentContext: false, prepareContinuable() {}, capabilities: { agentPreset: true, depthLimit: true } };
  ctx.provide('subagents', { getProvider: () => provider, startActivation } as unknown as Context['subagents']);
  let host!: Context;
  await ctx.plugin({ inject: ['tools', 'approval', 'subagents', 'dshBots', 'dshBotAutomationStores'], apply(value: Context) { host = value; } }).await();
  const id = SessionId('main-alpha');
  const session = Session.create(id, undefined, { version: 4, id, createdAt: Date.now(), isSeeded: false });
  const value = { id, session, ctx: host }, owner = value as unknown as Agent;
  value.ctx = createScope(host, owner).ctx;
  bindings.set(owner, { botId: 'alpha', botCreatedAt: 1 });
  session.append('turn/start', { turn: 0 }); session.append('step/start', { turn: 0, step: 0 });
  session.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Ask beta to translate this' }] }), { surfaceOp: 'append' });
  const approvals = vi.fn(async () => 'allowed-once' as const);
  ctx.on('approval/request', approvals);
  registerDelegateTool(owner);
  const run = () => ctx.tools.execute({ agent: owner, name: 'bot_delegate', arguments: { targetBotId: 'beta', task: 'Translate 明天见' },
    callId: ToolCallId('call'), signal: new AbortController().signal });
  return { ctx, owner, run, approvals, startActivation };
}

test('Full access delegates without a confirmation', async () => {
  const f = await setup('never', 'danger-full-access');
  expect(fullAccess(f.owner)).toBe(true);
  const result = await f.run();
  expect(result.isError).toBe(false);
  expect(JSON.stringify(result)).toContain('accepted');
  expect(f.approvals).not.toHaveBeenCalled();
  expect(f.startActivation).toHaveBeenCalledOnce();
  expect(f.startActivation.mock.calls[0]?.[0].request.agentPreset).toBe('bot-beta');
});

test('approval never without the full sandbox still explains instead of delegating', async () => {
  const f = await setup('never', 'workspace-write');
  expect(fullAccess(f.owner)).toBe(false);
  const result = await f.run();
  expect(result.isError).toBe(true);
  expect(JSON.stringify(result)).toContain(JSON.stringify(en.tools['bot_delegate.approvalOff']).slice(1, 60));
  expect(f.approvals).not.toHaveBeenCalled();
  expect(f.startActivation).not.toHaveBeenCalled();
});

test('the full sandbox with ask still asks the person before delegating', async () => {
  const f = await setup('ask', 'danger-full-access');
  expect(fullAccess(f.owner)).toBe(false);
  expect((await f.run()).isError).toBe(false);
  expect(f.approvals).toHaveBeenCalledOnce();
  expect(f.startActivation).toHaveBeenCalledOnce();
});

test('Full access lets a Bot interrupt a teammate without a confirmation, and ask still confirms it', async () => {
  for (const [policy, asked] of [['never', 0], ['ask', 1]] as const) {
    const f = await setup(policy, 'danger-full-access');
    const send = vi.fn(async () => ({ messageId: 'sent' }));
    f.ctx.provide('dshBotMessaging', { exact: async () => ({ botId: 'alpha', botCreatedAt: 1 }), send,
      provenance: () => ({ userMessageId: 'human' }), store: { get: () => undefined } } as unknown as Context['dshBotMessaging']);
    registerMessageTool(f.owner, new MessagingSafety());
    const result = await f.ctx.tools.execute({ agent: f.owner, name: 'bot_message',
      arguments: { action: 'send', to: 'beta', mode: 'ask', priority: 'interrupt', content: 'Stop and check the new brief' },
      callId: ToolCallId(`message-${policy}`), signal: new AbortController().signal });
    expect(result.isError).toBe(false);
    expect(send).toHaveBeenCalledOnce();
    expect(f.approvals).toHaveBeenCalledTimes(asked);
  }
});

test('a multi-clause dispatch that cannot be confirmed says how to quote the text, not "approval denied" (#92 review)', async () => {
  const f = await setup('never', 'danger-full-access');
  f.ctx.provide('dshBotMessaging', { exact: async () => ({ botId: 'alpha', botCreatedAt: 1 }), send: vi.fn(),
    provenance: () => ({ userMessageId: 'human' }), store: { get: () => undefined } } as unknown as Context['dshBotMessaging']);
  f.ctx.provide('dshBotCollaboration', { preparePeer: async () => { throw Object.assign(new Error('DSH-Bot: dispatch-scope'), { code: 'dsh-bot/dispatch-scope' }); },
    execute: vi.fn() } as unknown as Context['dshBotCollaboration']);
  registerMessageTool(f.owner, new MessagingSafety());
  const result = await f.ctx.tools.execute({ agent: f.owner, name: 'bot_message',
    arguments: { action: 'send', to: 'beta', mode: 'ask', content: 'Check the build' },
    callId: ToolCallId('dispatch-scope'), signal: new AbortController().signal });
  expect(result.isError).toBe(true);
  const text = JSON.stringify(result);
  expect(text).toContain(JSON.stringify(en.tools['bot_message.dispatchScope'].replace(/\{to\}/g, 'beta')).slice(1, -1));
  expect(text).toContain('automation/dispatch-scope');
  expect(text).not.toContain('approval-denied');
});

test('a plain send refuses answerIds instead of reporting a queued message without the answers (#92 review)', async () => {
  const f = await setup('never', 'danger-full-access');
  const send = vi.fn();
  f.ctx.provide('dshBotMessaging', { exact: async () => ({ botId: 'alpha', botCreatedAt: 1 }), send,
    provenance: () => ({ userMessageId: 'human' }), store: { get: () => undefined } } as unknown as Context['dshBotMessaging']);
  f.ctx.provide('dshBotCollaboration', { preparePeer: async () => undefined, execute: vi.fn() } as unknown as Context['dshBotCollaboration']);
  registerMessageTool(f.owner, new MessagingSafety());
  const result = await f.ctx.tools.execute({ agent: f.owner, name: 'bot_message',
    arguments: { action: 'send', to: 'beta', mode: 'ask', content: 'Write the outline', answerIds: ['audience'] },
    callId: ToolCallId('answers-not-sent'), signal: new AbortController().signal });
  expect(result.isError).toBe(true);
  const text = JSON.stringify(result);
  expect(text).toContain(JSON.stringify(en.tools['bot_message.answersNotSent']).slice(1, -1));
  expect(text).toContain('automation/answers-not-sent');
  expect(send).not.toHaveBeenCalled();
});

test('the teammate guidance tells only a Full access Bot that replies go through directly', () => {
  const registry = { config: RegistryConfig({}), directorySnapshot: () => [
    { id: 'alpha', name: 'Alpha', description: 'Owner' }, { id: 'beta', name: 'Beta', description: 'Teammate' }] } as unknown as Parameters<typeof teammatesGuidance>[1];
  const agent = (policy: 'ask' | 'never', mode: string) => ({ session: {}, ctx: { get: (name: string) =>
    name === 'approval' ? { overrideOf: () => undefined, config: { policy } } : name === 'sandboxPolicy' ? { resolve: () => ({ mode }) } : undefined } }) as unknown as Agent;
  const full = teammatesGuidance(agent('never', 'danger-full-access'), registry, 'alpha');
  expect(full).toContain(en.tools['bot_message.fullAccessGuidance']);
  const restricted = teammatesGuidance(agent('never', 'danger-full-access'), { ...registry,
    memoryKernel: { blocked: true } as NonNullable<typeof registry.memoryKernel> }, 'alpha');
  expect(restricted).toContain(en.tools['bot_message.scopedGuidance']);
  expect(restricted).not.toContain(en.tools['bot_message.fullAccessGuidance']);
  expect(restricted).not.toContain('action=result');
  expect(full).toContain('"id":"beta"');
  expect(full).not.toContain('"id":"alpha"');
  for (const [policy, mode] of [['ask', 'danger-full-access'], ['never', 'workspace-write']] as const)
    expect(teammatesGuidance(agent(policy, mode), registry, 'alpha')).not.toContain(en.tools['bot_message.fullAccessGuidance']);
  // Review on #92: Chief with Sidekick hears the one exception, a multi-clause dispatch, and how to quote it.
  expect(full).not.toContain(en.tools['bot_message.fullAccessDispatchGuidance']);
  const roles = new Map([['alpha', 'chief'], ['beta', 'sidekick']]);
  const team = { ...registry, botSnapshot: (id: string) => ({ builtinRole: roles.get(id) }) } as unknown as Parameters<typeof teammatesGuidance>[1];
  expect(teammatesGuidance(agent('never', 'danger-full-access'), team, 'alpha')).toContain(en.tools['bot_message.fullAccessDispatchGuidance']);
  expect(teammatesGuidance(agent('never', 'danger-full-access'), team, 'beta')).not.toContain(en.tools['bot_message.fullAccessDispatchGuidance']);
  expect(teammatesGuidance(agent('ask', 'danger-full-access'), team, 'alpha')).not.toContain(en.tools['bot_message.fullAccessDispatchGuidance']);
  // The review applies with Supergroup on as well, so the guidance does too (review on #92).
  const withSupergroup = { ...team, config: { ...registry.config, supergroup: { ...registry.config.supergroup, enabled: true } } } as unknown as Parameters<typeof teammatesGuidance>[1];
  expect(teammatesGuidance(agent('never', 'danger-full-access'), withSupergroup, 'alpha')).toContain(en.tools['bot_message.fullAccessDispatchGuidance']);
});

test('an ended, timed-out or too long teammate exchange is not reported as an approval rejection', async () => {
  for (const [failure, expected, code] of [
    [Object.assign(new Error('DSH-Bot: exchange-closed'), { code: 'dsh-bot/exchange-closed' }), en.tools['bot_message.exchangeClosed'].slice(0, 80), 'automation/exchange-closed'],
    ['deadline', en.tools['bot_message.exchangeTimedOut'].replace('{to}', 'beta').replace('{minutes}', '5').slice(0, 80), 'automation/exchange-timeout'],
    [Object.assign(new Error('DSH-Bot: message-too-large'), { code: 'dsh-bot/message-too-large' }), en.tools['bot_message.tooLarge'].split('{')[0], 'automation/message-too-large'],
  ] as const) {
    const f = await setup('never', 'danger-full-access');
    f.ctx.provide('dshBotMessaging', { exact: async () => ({ botId: 'alpha', botCreatedAt: 1 }), send: vi.fn(),
      provenance: () => ({ userMessageId: 'human' }), store: { get: () => undefined } } as unknown as Context['dshBotMessaging']);
    f.ctx.provide('dshBotCollaboration', { preparePeer: async () => ({ scope: {} }),
      execute: async () => { throw failure; } } as unknown as Context['dshBotCollaboration']);
    registerMessageTool(f.owner, new MessagingSafety());
    const result = await f.ctx.tools.execute({ agent: f.owner, name: 'bot_message',
      arguments: { action: 'send', to: 'beta', mode: 'ask', content: 'Use the confirmed scope' },
      callId: ToolCallId(`ended-${code}`), signal: new AbortController().signal });
    expect(result.isError).toBe(true);
    const text = JSON.stringify(result);
    expect(text).toContain(JSON.stringify(expected).slice(1, -1));
    expect(text).toContain('not an approval rejection');
    expect(text).not.toContain('approval-denied');
  }
});

test.each(['send','delegate'])('external recipient goes through scoped collaboration for %s even without supergroup',async action=>{
  const {peerRoute}=await import('../src/host/external-dispatch/peer.js');
  const f=await setup('never','danger-full-access');
  const bot={botId:'beta',botCreatedAt:2};
  Object.assign(f.ctx.dshBots,{memoryOutlets:{kernel:{domain:{table:()=>({get:()=>({bot,id:'new',engine:'opencode'})})}}}});
  const send=vi.fn(), execute=vi.fn(async()=>({status:'completed',childId:'one',engine:'OpenCode',result:'ok'}));
  const route=peerRoute(f.ctx.dshBots,bot);
  f.ctx.provide('dshBotMessaging',{exact:async()=>({botId:'alpha',botCreatedAt:1}),send,provenance:()=>({userMessageId:'human'})} as never);
  f.ctx.provide('dshBotCollaboration',{enabled:()=>false,preparePeer:async()=>({route,mode:'ask'}),execute} as never);
  registerMessageTool(f.owner,new MessagingSafety());
  const result=action==='delegate'?await f.run():await f.ctx.tools.execute({agent:f.owner,name:'bot_message',
    arguments:{action,to:'beta',mode:'ask',content:'Test'},
    callId:ToolCallId('peer'),signal:new AbortController().signal});
  expect(result.isError).toBe(false);
  expect(execute).toHaveBeenCalledOnce();
  expect(f.startActivation).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

test.each(['progress','runtime','tasks'])('query %s neither contacts the selected engine nor exposes owner work',async topic=>{
  const f=await setup('never','danger-full-access');
  const bot={botId:'beta',botCreatedAt:2};
  Object.assign(f.ctx.dshBots,{botSnapshot:()=>({name:'beta'}),memoryOutlets:{kernel:{domain:{table:()=>({get:()=>({bot,id:'new',engine:'opencode'})})}}}});
  const send=vi.fn(), preparePeer=vi.fn();
  f.ctx.provide('dshBotMessaging',{exact:async()=>({botId:'alpha',botCreatedAt:1}),send,provenance:()=>({userMessageId:'human'}),
    peerResult:async()=>({status:'completed',content:'PRIVATE'})} as never);
  f.ctx.provide('dshBotCollaboration',{preparePeer} as never);
  registerMessageTool(f.owner,new MessagingSafety());
  const result=await f.ctx.tools.execute({agent:f.owner,name:'bot_message',arguments:{action:'query',to:'beta',topic},
    callId:ToolCallId('local'),signal:new AbortController().signal});
  expect(result.isError).toBe(false);
  expect(JSON.stringify(result)).toContain('OpenCode');
  expect(JSON.stringify(result)).not.toContain('PRIVATE');
  expect(preparePeer).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});
