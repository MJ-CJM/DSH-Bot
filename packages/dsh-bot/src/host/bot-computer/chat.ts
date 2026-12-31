import type { Agent } from '@deepseek-ai/dsh-agent';
import { defineTool, type ToolDefinition, type ToolExecution } from '@deepseek-ai/dsh-tools';
import { z } from 'zod';
import en from '../../../locale/en.json' with { type: 'json' };
import type { Receipt } from '../../shared/computer.js';
import { computerRequest } from '../../shared/computer.js';
import type { BotKey } from '../../shared/identity.js';
import { syncCommand } from '../../shared/channel-chat.js';
import { hasCredential } from '../../shared/secrets.js';
import { digest, OperationError } from '../common/operations.js';
import { matchesRegistration } from '../data-flow/tool-definition.js';
import { humanRequest } from '../external-dispatch/tool.js';
import type { DshBotRegistry } from '../registry.js';
import { computerAssignment } from './assignment.js';

export const computerTool = 'bot_computer';
const noArgs = z.strictObject({});
const tools = new WeakMap<Agent, { definition: ToolDefinition; available(): boolean }>();
export type Deliver = (
  id: string,
  prompt: string,
  signal: AbortSignal,
  check: () => void
) => Promise<Receipt>;

// Earlier channel-only mains acquired an unknown label from an empty title-setting
// turn. Do not reset that label, even when we recognize this exact setup.
function emptyChannelStart(agent: Agent) {
  const events = agent.session.snapshotEvents();
  const start = events.findIndex((e) => e.type === 'turn/start');
  const end = events.findIndex((e) => e.type === 'turn/end');
  if (
    start < 1 ||
    end <= start ||
    events
      .slice(start, end)
      .some(
        (e) =>
          e.type === 'user/message' ||
          e.type === 'assistant/message' ||
          e.type === 'tool/call' ||
          e.type === 'tool/result'
      )
  )
    return false;
  const terminal = events[end];
  return (
    terminal?.type === 'turn/end' &&
    terminal.data.reason.kind === 'completed' &&
    events
      .slice(0, start)
      .some(
        (e) =>
          e.type === 'agent/inbox/spliced' &&
          e.data.inserted.some(
            (m) =>
              m.source.kind === 'dsh-bot-channel-setup' &&
              m.source.form === 'notice' &&
              m.source.summary === 'Messaging' &&
              m.content.length === 1 &&
              m.content[0]?.type === 'text' &&
              m.content[0].text === 'Messaging'
          )
      ) &&
    events.some(
      (e) =>
        e.type === 'command/done' &&
        e.data.kind === 'success' &&
        e.data.text?.startsWith(`${syncCommand}:`) &&
        /^[a-f0-9]{64}$/.test(e.data.text.slice(syncCommand.length + 1))
    )
  );
}

export function ownsComputerTool(agent: Agent, name: string) {
  const entry = tools.get(agent);
  return name === computerTool && !!entry && matchesRegistration(agent, name, entry.definition);
}

export function offersComputerTool(agent: Agent, name: string) {
  return ownsComputerTool(agent, name) && tools.get(agent)?.available() === true;
}

// Only the receipt for this exact input crosses back. No queue, scripts, diagnostics or file contents.
function summary(receipt: Receipt) {
  const last = receipt.attempts.at(-1);
  const verified = receipt.state === 'completed' && last?.passed === true && last.code === 0;
  const status = {
    id: receipt.id,
    state: verified || receipt.state !== 'completed' ? receipt.state : 'uncertain',
    verified,
  };
  if (!verified) return status;
  const payload = {
    output: receipt.result,
    files: last.artifacts.map((f) => ({ name: f.name, bytes: f.bytes })),
  };
  return hasCredential(JSON.stringify(payload)) ? { ...status, withheld: true } : { ...status, ...payload };
}

// The model chooses a tool. It cannot choose the computer, task body, files, model, budget or install policy.
export function registerComputerChat(
  agent: Agent,
  registry: DshBotRegistry,
  bot: BotKey,
  current: () => Deliver | undefined,
  canOffer: () => boolean
) {
  const lifetime = new AbortController();
  let typed: string | undefined;
  const permitted = () => {
    const record = registry.botSnapshot(bot.botId, bot.botCreatedAt);
    const header = agent.session.header;
    return (
      !!record &&
      !record.tools.deny.includes(computerTool) &&
      !header.parentSession &&
      header.origin !== 'subagent' &&
      !header.delegationDepth &&
      registry.mainSessions?.isBoundLiveMain?.(bot.botId, bot.botCreatedAt, agent) === true
    );
  };
  const available = () => !!current() && permitted();
  const assignment = () => {
    try {
      const user = humanRequest(agent);
      if (computerAssignment(user.text)) return user;
    } catch {
      /* no single direct user instruction in this turn */
    }
  };
  const guard = (exec: ToolExecution) => {
    if (exec.agent !== agent) return;
    if (exec.name !== computerTool) {
      if (registry.mainSessions?.isBoundLiveMain?.(bot.botId, bot.botCreatedAt, agent) && assignment())
        return en.tools['bot_computer.only'];
      return;
    }
    if (
      exec.parent !== undefined ||
      !ownsComputerTool(agent, exec.name) ||
      !noArgs.safeParse(exec.arguments).success ||
      !available() ||
      !assignment()
    )
      return en.tools['bot_computer.unavailable'];
  };
  let last: { id: string; promise: Promise<ReturnType<typeof summary>> } | undefined;
  const definition = defineTool({
    name: computerTool,
    description: en.tools['bot_computer.description'],
    parameters: {},
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(_args, exec) {
      const user = assignment();
      const deliver = current();
      if (!user || !deliver || exec.agent !== agent || guard(exec))
        throw new OperationError('approval-denied');
      const signal = AbortSignal.any([exec.signal, lifetime.signal]);
      const check = () => {
        signal.throwIfAborted();
        const live = assignment();
        if (
          !live ||
          live.id !== user.id ||
          live.text !== user.text ||
          !permitted() ||
          !ownsComputerTool(agent, computerTool) ||
          !current()
        )
          throw new OperationError('conflict');
        const label = registry.memoryOutlets?.label(agent.session.id);
        if (registry.memoryKernel && !label) throw new OperationError('unavailable');
        // No model-supplied data can leave the main. Even on a legacy empty first turn
        // we require the current desktop input to match the original native claim.
        if (
          label?.restrictions.length &&
          !(
            label.restrictions.length === 1 &&
            label.restrictions[0] === 'no-egress' &&
            label.readers.length === 0 &&
            !label.sourceVersions.length &&
            !label.groupCopies?.length &&
            !label.grants.length &&
            typed === digest([live.id, live.text]) &&
            emptyChannelStart(agent)
          )
        )
          throw new OperationError('approval-denied');
      };
      check();
      const id = digest([computerTool, bot.botId, bot.botCreatedAt, agent.session.id, user.id]).slice(0, 32);
      const job = computerRequest.safeParse({ id, prompt: user.text, files: [] });
      if (!job.success) throw new OperationError('invalid');
      if (last?.id !== id) {
        const promise = deliver(id, job.data.prompt, signal, check)
          .then((receipt) => {
            if (receipt.source !== 'owner' || receipt.id !== id || receipt.prompt !== job.data.prompt)
              throw new OperationError('conflict');
            return summary(receipt);
          })
          .catch(() => ({ id, state: 'uncertain' as const, verified: false }));
        last = { id, promise };
      }
      const result = await last.promise;
      check();
      return result;
    },
  });
  // Native tools are enumerated before the asynchronous assembly waterfall.
  // Register only for a bound main, then require an online observation before use.
  let release: (() => void) | undefined;
  const enabled = () => !lifetime.signal.aborted && canOffer() && permitted();
  const unregister = () => {
    if (tools.get(agent)?.definition === definition) tools.delete(agent);
    release?.();
    release = undefined;
  };
  const sync = () => {
    if (!enabled()) return unregister();
    if (release) return;
    release = agent.ctx.tools.register(definition);
    tools.set(agent, { definition, available: enabled });
  };
  let stopClaim: (() => void) | undefined;
  try {
    sync();
    stopClaim = agent.ctx.on('agent/inbox/claimed', ({ message }) => {
      sync();
      if (message.source.kind !== 'user') return;
      typed =
        'rpcId' in message.source &&
        typeof message.source.rpcId === 'string' &&
        message.source.rpcId &&
        message.content.length === 1 &&
        message.content[0]?.type === 'text'
          ? digest([message.id, message.content[0].text])
          : undefined;
    });
    const removeGuard = agent.ctx.tools.guard(guard);
    return {
      sync,
      close() {
        lifetime.abort();
        typed = undefined;
        stopClaim?.();
        removeGuard();
        unregister();
      },
    };
  } catch (error) {
    stopClaim?.();
    unregister();
    throw error;
  }
}
