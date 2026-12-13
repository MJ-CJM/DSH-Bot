import { AsyncLocalStorage } from 'node:async_hooks';
import { isDeepStrictEqual } from 'node:util';
import en from '../../../locale/en.json' with { type: 'json' };
import { HarnessError, type ContentBlock, type UserMessage } from '@deepseek-ai/dsh-llm';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { BotKey } from '../../shared/identity.js';
import { getBotBinding } from '../data-flow/agent-binding.js';
import { nativeRelayContent } from '../common/subagent-activation.js';
import { isLiveGroupWorker, getGroupWorkerBinding, workerReservations } from '../groups/worker-tool.js';
interface Lease { owner: Agent; from: BotKey; to: BotKey; presetId?: string; agent?: Agent; initial?: UserMessage }
const leases = new Map<string, Lease>();
const launching = new AsyncLocalStorage<{ lease: Lease; prompt: readonly ContentBlock[]; active: boolean }>();
const same = (a: BotKey | undefined, b: BotKey) => a?.botId === b.botId && a.botCreatedAt === b.botCreatedAt;
/** Reserved before native creation. Only its fresh startup Agent may claim it once. */
export function reserveDelegate(childId: string, owner: Agent, from: BotKey, to: BotKey, presetId?: string) {
  const lease: Lease = { owner, from, to, presetId };
  if (leases.has(childId)) throw new Error('Delegate identity already reserved');
  leases.set(childId, lease);
  return () => { if (leases.get(childId) === lease) leases.delete(childId); };
}

/** Only the managed caller's exact dispatch can attest a 0.3 startup relay.
 * The separate scoped-collaboration path has its own authorization. */
export async function launchDelegate<T>(childId: string, prompt: readonly ContentBlock[], start: () => Promise<T>) {
  const lease = leases.get(childId);
  if (!lease) throw new Error('Delegate activation expired');
  const launch = { lease, prompt: structuredClone(prompt), active: true };
  try { return await launching.run(launch, start); } finally { launch.active = false; }
}

export function isAdmittedDelegateInput(agent: Agent, message: UserMessage): boolean {
  const lease = leases.get(agent.session.id);
  return !!lease?.initial && lease.agent === agent && same(getBotBinding(agent), lease.to) &&
    same(getBotBinding(lease.owner), lease.from) && agent.ctx.get('agents')?.get(agent.id) === agent &&
    lease.owner.ctx.get('agents')?.get(lease.owner.id) === lease.owner &&
    agent.session.header.parentSession === lease.owner.session.id && agent.session.header.agentPreset === lease.presetId &&
    isDeepStrictEqual(message, lease.initial);
}

export function protectDelegateContinuation(agent: Agent, bot: BotKey, source: string) {
  const lease = leases.get(agent.session.id);
  if (source === 'startup' && lease && !lease.agent && same(bot, lease.to) &&
    agent.session.header.parentSession === lease.owner.session.id && agent.session.header.agentPreset === lease.presetId)
    lease.agent = agent;
  const active = () => {
    const current = leases.get(agent.session.id);
    return Boolean(current?.agent === agent && same(bot, current.to) && same(getBotBinding(current.owner), current.from) &&
      current.owner.ctx.get('agents')?.get(current.owner.session.id) === current.owner &&
      agent.session.header.parentSession === current.owner.session.id);
  };
  const header = agent.session.header;
  const child = Boolean(header.parentSession || header.origin === 'subagent' || (header.delegationDepth ?? 0));
  const group = getGroupWorkerBinding(agent);
  const freshGroup = group && (source === 'startup' || group.resumeAllowed) && workerReservations.get(agent.session.id) === group &&
    (!group.agent || group.agent === agent) && group.isActive?.();
  // Fail before native materialization publishes a default-parent activation/settlement.
  // Cold history reads do not create an Agent; an execution resume requires a fresh checked group reservation or delegate lease.
  if (child && !active() && !freshGroup)
    throw new HarnessError(en.tools['bot_delegate.continuationBlocked'], 'automation/unavailable');
  if (lease?.agent === agent && launching.getStore()?.lease === lease) {
    agent.ctx.effect(() => agent.ctx.on('agent/inbox/inserted', ({ agent: recipient, message }) => {
      const launch = launching.getStore();
      if (!launch?.active || launch.lease !== lease || recipient !== agent || lease.initial || !active() ||
          !message.id || message.source.kind !== 'agent-message' || message.source.form !== 'relay' ||
          message.source.senderSessionId !== lease.owner.session.id || lease.owner.id !== lease.owner.session.id ||
          header.origin !== 'subagent' || header.isSeeded !== false || agent.id !== agent.session.id ||
          !isDeepStrictEqual(message.content, nativeRelayContent(lease.owner, launch.prompt))) return;
      lease.initial = structuredClone(message);
    }), 'dsh-bot: native delegate startup input');
  }
  return agent.ctx.effect(() => agent.ctx.on('agent/pre-step', async (_payload, next) => {
    if (!child || isLiveGroupWorker(agent) || active()) return next();
    // Keep this Agent-owned guard after unload and after its startup lease ends.
    return { kind: 'reject' as const, reason: en.tools['bot_delegate.continuationBlocked'] };
  }, { prepend: true }), 'dsh-bot: checked delegate activation lease');
}
