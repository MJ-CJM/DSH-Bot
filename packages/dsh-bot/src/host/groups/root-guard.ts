import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { UserMessage } from '@deepseek-ai/dsh-llm';
import { GROUP_ROOT_PRESET } from '../../shared/groups.js';
import { OperationError } from '../common/operations.js';
import en from '../../../locale/en.json' with { type: 'json' };
import zh from '../../../locale/zh.json' with { type: 'json' };
export const name = 'dsh-bot-group-root-guard';
/** Host errors carry no reader locale, so the refusal states both languages. */
export const ROOT_MODE_UNAVAILABLE = `${zh.ui['groups.rootModeUnavailable']}\n${en.ui['groups.rootModeUnavailable']}`;
interface SetupPermit {
  agent: Agent; messageId: string; fingerprint: string; valid: () => boolean;
  run: () => Promise<void>; consumed: boolean; completed: boolean; turn?: number;
}
declare module '@deepseek-ai/cordis' { interface Context { dshBotGroupSetupPermit: SetupPermit } }
/** Exact Agent and complete-message check; a machine source alone grants no authority. */
export async function executeRootSetup(agent: Agent, messages: readonly UserMessage[], turn: number): Promise<boolean> {
  const permit = agent.ctx.get('dshBotGroupSetupPermit', false);
  if (!permit || permit.agent !== agent || permit.consumed || !permit.valid() || messages.length !== 1) return false;
  const message = messages[0];
  if (message?.source.kind !== 'dsh-bot-group-setup' || message.id !== permit.messageId || JSON.stringify(message) !== permit.fingerprint) return false;
  permit.consumed = true; permit.turn = turn;
  await permit.run();
  if (!permit.valid()) throw new OperationError('recovery-needed');
  permit.completed = true;
  return true;
}
/** Execute genuine root setup inside a native no-model turn. Callers serialize the entire idle pair. */
export async function runRootSetup(agent: Agent, message: UserMessage, valid: () => boolean, run: () => Promise<void>) {
  await agent.whenIdle();
  if (!valid() || agent.ctx.get('dshBotGroupSetupPermit', false) || agent.inbox.nextTurn.length || agent.inbox.nextStep.length)
    throw new OperationError('recovery-needed');
  const offset = agent.session.seq;
  const permit: SetupPermit = { agent, messageId: message.id, fingerprint: JSON.stringify(message), valid, run, consumed: false, completed: false };
  // Cordis service names are shared. The Groups queue serializes this short-lived lease, whose
  // identity is additionally bound to one Agent. Dynamic lookup survives retained preset modules.
  const revoke = agent.ctx.effect(() => agent.ctx.provide('dshBotGroupSetupPermit', permit), 'dsh-bot: group setup permit');
  try {
    agent.followup(message);
    // Do not race cancellation: the queue must retain ownership until all callback writes finish.
    await agent.whenIdle();
    const ended = agent.session.snapshotEvents(offset).find(event => event.type === 'turn/end' && event.data.turn === permit.turn);
    if (!valid() || !permit.consumed || !permit.completed || ended?.type !== 'turn/end' || ended.data.reason.kind !== 'completed')
      throw new OperationError('recovery-needed');
  } finally { await revoke(); }
}
/** Retained preset generation owns the listener, even for a Controller-owned root. */
export function apply(ctx: Context) {
  ctx.effect(() => ctx.on('agent/pre-step', async ({ agent, messages, turn }, next) => {
    if (agent.session.header.agentPreset !== GROUP_ROOT_PRESET) return next();
    const decision = await next();
    if (decision.kind !== 'reject' && await executeRootSetup(agent, messages, turn))
      return { kind: 'enter' as const, messages: [] };
    return { kind: 'reject' as const };
  }, { prepend: true }), 'dsh-bot: group root no-model guard');
  ctx.effect(() => ctx.on('agent/request', async ({ agent }, next) => {
    if (agent.session.header.agentPreset === GROUP_ROOT_PRESET) throw new OperationError('unavailable');
    // The native mode picker can switch a blank regular conversation to this preset in place: its
    // header keeps the original mode, so the guard above does not see it. It has no group to run.
    if (ctx.get('agentPresets')?.composedPreset(agent.ctx) === GROUP_ROOT_PRESET) throw new Error(ROOT_MODE_UNAVAILABLE);
    return next();
  }, { prepend: true }), 'dsh-bot: group root request prohibition');
}
