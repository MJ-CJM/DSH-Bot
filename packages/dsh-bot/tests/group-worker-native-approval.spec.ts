import { expect, it, vi } from 'vitest';
import { setApprovalPolicy } from '@deepseek-ai/dsh-user-approval';
import * as ToolBash from '@deepseek-ai/dsh-tool-bash';
import { scopeTarget } from '@deepseek-ai/dsh-scope';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm';

import { installWorkerApproval, workerApprovalMatches } from '../src/host/groups/worker-approval.js';
import { developmentCheckPermits, protectWorkerCapabilities, restrictDevelopmentTools } from '../src/host/groups/worker-capabilities.js';
import { ownsNativeTool } from '../src/host/data-flow/native-policy.js';
import { protectDataFlow } from '../src/host/data-flow/tool-guard.js';
import { flowFixture, alpha, beta } from './deepening/managed-flow-fixture.js';
import { withIntegrations } from './integration-support.js';

it.each([
  { mode: 'member', change: 'acceptance' },
  { mode: 'member', change: 'revoke' }, { mode: 'guest', change: 'revoke' }, { mode: 'supergroup', change: 'revoke' },
  { mode: 'member', change: 'none' }, { mode: 'guest', change: 'none' }, { mode: 'supergroup', change: 'none' },
  { mode: 'member', change: 'never' }, { mode: 'guest', change: 'never' }, { mode: 'supergroup', change: 'never' },
  { mode: 'member', change: 'abort' }, { mode: 'guest', change: 'abort' }, { mode: 'supergroup', change: 'abort' },
  { mode: 'member', change: 'reservation' }, { mode: 'member', change: 'root-missing' },
  { mode: 'member', change: 'root-replaced' }, { mode: 'member', change: 'root-error' }, { mode: 'member', change: 'refresh' },
  { mode: 'member', change: 'unload' }, { mode: 'member', change: 'rejected' }, { mode: 'member', change: 'unavailable' },
] as const)('native bash $mode / $change applies the expected approval boundary', async ({ mode, change }) => {
  const x = await flowFixture();
  try { await withIntegrations(async f => {
    Object.assign(f.registry, x.registry(), { config: { nativeToolPolicy: 'native' } });
    const root = f.createAgent('root'), child = f.createAgent('worker');
    const session = child.agent.session;
    const input = () => session.append('user/message',createUserMessage({
      source:{kind:'user'},content:[{type:'text',text:'Run a local check'}],
    }),{surfaceOp:'append'});
    input();
    Object.assign(child.value, { inject: vi.fn() });
    await child.scope.ctx.plugin({ inject: ['tools', 'systemPrompt', 'approval'], apply(ctx) { child.value.ctx = ctx; } }).await();
    setApprovalPolicy(root.agent.session, change === 'never' ? 'never' : 'ask'); setApprovalPolicy(child.agent.session, 'never');
    await x.flow.inherit(child.agent.session.id, { readers: [alpha, beta], originTrust: 'candidate', sourceVersions: [], restrictions: [], grants: [] });
    const operation = vi.fn(async () => ({ result: async () => ({
      exitCode: 0, signal: null, timedOut: false, aborted: false, timeoutMs: 1000,
      stdout: { text: 'SIDE_EFFECT_RAN', truncated: false }, stderr: { text: '', truncated: false },
    }) }));
    const shell = { sandboxMode: 'read-only' as string | undefined,
      resolve: (request: object) => ({ ...request, workdir: f.root, timeoutMs: 1000 }),
      execute: operation,
    };
    let policy = 'read-only';
    f.ctx.provide('shell', shell as never);
    f.ctx.provide('sandboxPolicy', { resolve: () => ({ mode: policy, workspaceRoot: f.root }) } as never);
    f.ctx.provide('workingDirectory', { ensure: async () => f.root } as never);
    f.ctx.provide('shellEnv', { collect: () => ({}) } as never);
    await f.ctx.plugin(ToolBash, { enableRunInBackground: false }).await();
    if (change === 'acceptance') f.ctx.effect(() => f.ctx.tools.register(defineTool({
      name: 'edit', description: 'inert edit', parameters: {}, execute: async () => 'edit',
      output: { schema: { type: 'string' }, render: () => [] },
    })));
    let live = true, rootAvailable = true, rootBroken = false, rootAgent = root.agent;
    let replacement: ReturnType<typeof f.createAgent> | undefined;
    const stop = installWorkerApproval(child.agent, () => {
      if (rootBroken) throw new Error('Group root unavailable');
      return live && rootAvailable ? rootAgent : undefined;
    });
    protectWorkerCapabilities(child.agent, () => live ? mode : undefined, mode, () => workerApprovalMatches(child.agent),
      change === 'acceptance' ? (name, exec) => developmentCheckPermits(child.agent, name, exec) : undefined);
    if (change === 'acceptance') child.agent.ctx.effect(() => restrictDevelopmentTools(child.agent, false));
    protectDataFlow(child.agent, alpha, f.registry, change === 'acceptance');
    if (change === 'acceptance') {
      const unmask = child.agent.ctx.effect(() => child.agent.ctx.tools.restrict({deny:['bash']}));
      expect(ownsNativeTool(child.agent,'bash')).toBe(false);
      unmask();
      expect(ownsNativeTool(child.agent,'bash')).toBe(true);
    }
    const controller = new AbortController();
    const answerer = vi.fn(async () => {
      if (change === 'revoke') {
        setApprovalPolicy(root.agent.session, 'never');
        expect(workerApprovalMatches(child.agent)).toBe(false);
      }
      if (change === 'abort') controller.abort(new Error('Group task cancelled'));
      if (change === 'reservation') live = false;
      if (change === 'root-missing') rootAvailable = false;
      if (change === 'root-error') rootBroken = true;
      if (change === 'root-replaced') {
        replacement = f.createAgent('root'); rootAgent = replacement.agent;
        setApprovalPolicy(rootAgent.session, 'ask');
      }
      if (change === 'refresh') {
        setApprovalPolicy(root.agent.session, 'never'); setApprovalPolicy(root.agent.session, 'ask');
        await f.ctx.waterfall(scopeTarget(child.agent, child.agent), 'agent/pre-step', {
          agent: child.agent, messages: [], turn: 0, step: 0, signal: new AbortController().signal,
        }, async () => ({ kind: 'enter' as const, messages: [] }));
        expect(workerApprovalMatches(child.agent)).toBe(true);
      }
      if (change === 'unload') stop();
      if (change === 'rejected' || change === 'unavailable') return change;
      return 'allowed-once' as const;
    });
    f.ctx.on('approval/request', answerer);
    if (change === 'acceptance') {
      const run = (extra: Record<string, unknown> = {}) => f.ctx.tools.execute({ agent: child.agent, name: 'bash',
        arguments: { command: 'node check.cjs', description: 'Read only check', ...extra },
        callId: ToolCallId(crypto.randomUUID()), signal: controller.signal });
      try {
        expect(root.agent.ctx.tools.get('edit', root.agent)).toBeDefined();
        expect(child.agent.ctx.tools.get('edit', child.agent)).toBeUndefined();
        expect(child.agent.ctx.tools.get('bash', child.agent)).toBeDefined();
        for (const name of ['read', 'read_image', 'glob', 'grep', 'bash'])
          expect(developmentCheckPermits(child.agent, name)).toBe(true);
        for (const name of ['write', 'edit', 'apply_patch', 'bot_follow_up', 'group_message', 'pwsh', 'web_fetch'])
          expect(developmentCheckPermits(child.agent, name)).toBe(false);
        expect((await run()).isError).toBe(false);
        for (const target of ['workspace-write', 'danger-full-access'])
          expect((await run({ sandbox_permissions: target, justification: 'Not authorized for QA' })).isError).toBe(true);
        expect((await run({ run_in_background: true })).isError).toBe(true);
        shell.sandboxMode = undefined;
        expect((await run()).isError).toBe(true);
        shell.sandboxMode = 'workspace-write';
        // A confined executor can have a writable default. The child policy
        // must still be read-only after native dispatch awaits label storage.
        const persist = x.flow.inherit.bind(x.flow);
        vi.spyOn(x.flow, 'inherit').mockImplementationOnce(async (...args) => {
          await persist(...args);
          policy = 'workspace-write';
        });
        expect((await run()).isError).toBe(true);
        expect(policy).toBe('workspace-write');
        expect((await run()).isError).toBe(true);
        expect(answerer).not.toHaveBeenCalled();
        expect(operation).toHaveBeenCalledOnce();
      } finally { child.scope.dispose(); root.scope.dispose(); }
      return;
    }
    const result = await f.ctx.tools.execute({ agent: child.agent, name: 'bash', arguments: { command: 'printf SYNTHETIC_MARKER', description: 'Local native approval fixture', sandbox_permissions: 'workspace-write', justification: 'Local native approval fixture' }, callId: ToolCallId(crypto.randomUUID()), signal: controller.signal });
    try {
      expect(answerer).toHaveBeenCalledTimes(change === 'never' ? 0 : 1);
      if (change === 'none') { expect(operation).toHaveBeenCalledOnce(); expect(result.isError).toBe(false); }
      else { expect(operation).not.toHaveBeenCalled(); expect(result.isError).toBe(true); }
      const decided = child.agent.session.snapshotEvents().findLast(event => event.type === 'approval/decided');
      expect(decided?.data.outcome).toBe(change === 'none' ? 'allowed-once' : change === 'abort' ? 'cancelled' :
        change === 'unavailable' ? 'unavailable' : 'rejected');
      if (change === 'rejected' || change === 'unavailable' || change === 'never') {
        const attempt = () => f.ctx.tools.execute({agent:child.agent,name:'bash',
          arguments:{command:'node check.cjs',description:'Read only check'},
          callId:ToolCallId(crypto.randomUUID()),signal:new AbortController().signal});
        // The fallback does not itself require an approval.
        expect((await attempt()).isError).toBe(true);
        session.append('step/end',{turn:0,step:0});
        session.append('step/start',{turn:0,step:1});
        input();
        expect((await attempt()).isError).toBe(true);
        expect(operation).not.toHaveBeenCalled();
        expect(answerer).toHaveBeenCalledTimes(change==='never'?0:1);
        session.append('step/end',{turn:0,step:1});
        session.append('turn/end',{turn:0,reason:{kind:'completed'}});
        session.append('turn/start',{turn:1});
        session.append('step/start',{turn:1,step:0});
        input();
        expect((await attempt()).isError).toBe(false);
        expect(operation).toHaveBeenCalledOnce();
      }
    } finally { child.scope.dispose(); root.scope.dispose(); replacement?.scope.dispose(); }
  }); } finally { await x.close(); }
});
