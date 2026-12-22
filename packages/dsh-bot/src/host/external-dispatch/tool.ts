import { directoryRevision, directoryAccess } from '../common/workspace-write-root.js';
import { isAbsolute, relative, sep, dirname } from 'node:path';
import { realpath } from 'node:fs/promises';
import { sharedBotsRoot } from '../memory/root-instructions.js';
import { isWorkingDirectoryNotice } from '../common/working-directory-notice.js';
import { isNativeAmbientMessage } from '../common/native-ambient-source.js';
import { defineTool } from '@deepseek-ai/dsh-tools';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { z } from 'zod';
import type { BotKey } from '../../shared/identity.js';
import { registerWorkerCapability } from '../groups/worker-capabilities.js';
import { isCommittedLiveMain } from '../registry/snapshot.js';
import type { DshBotRegistry } from '../registry.js';
import { need, OperationError } from '../common/operations.js';
import type { ExternalDispatch } from './service.js';
import en from '../../../locale/en.json' with { type: 'json' };

// Cordis returns different registry proxies to the Bot agent and to the Host.
// The registry's own config object has a single identity for its lifetime.
export const dispatchServices = new WeakMap<DshBotRegistry['config'], ExternalDispatch>();
const name = 'bot_dispatch_agent';
const input = z.strictObject({
  executor: z.literal('codex'), prompt: z.string().min(1).max(65536),
  access: z.enum(['read-only', 'workspace-write']).default('read-only'),
});

export function humanRequest(agent: Agent) {
  const events = agent.session.snapshotEvents();
  const start = events.findLastIndex(e => e.type === 'turn/start');
  const turn = events.slice(start + 1);
  const messages = turn.filter(e => e.type === 'user/message').filter(e => !isNativeAmbientMessage(e.data) && !isWorkingDirectoryNotice(agent, e.data));
  const message = messages[0]?.data;
  if (start < 0 || turn.some(e => e.type === 'turn/end') || messages.length !== 1 ||
      message?.source.kind !== 'user' || !message.id || !message.content.every(b => b.type === 'text'))
    throw new OperationError('approval-denied');
  return { id: message.id, text: message.content.map(b => b.text).join('\n') };
}

export function registerAgentDispatch(agent: Agent, registry: DshBotRegistry, key: BotKey) {
  const lifetime = new AbortController();
  let release: (() => void) | undefined;
  const allowed = () => {
    const bot = registry.botSnapshot?.(key.botId, key.botCreatedAt);
    return registry.config.externalDispatch?.enabled && bot?.allowedExecutors?.includes('codex') &&
      !bot.tools.deny.some(id => [name, 'codex', 'subagent', 'subagent_codex', 'read'].includes(id));
  };
  const sync = () => {
    if (!allowed()) { release?.(); release = undefined; return; }
    if (release || lifetime.signal.aborted) return;
    release = registerWorkerCapability(agent, defineTool({
      name, description: en.tools['bot_dispatch_agent.description'],
      parameters: {
        executor: { type: 'string', enum: ['codex'], required: true },
        prompt: { type: 'string', required: true },
        access: { type: 'string', enum: ['read-only', 'workspace-write'] },
      },
      output: { schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      async execute(args, exec) {
        if (exec.agent !== agent || exec.parent !== undefined || agent.session.header.parentSession ||
            !await isCommittedLiveMain(registry, key, agent)) throw new OperationError('approval-denied');
        const { prompt, access } = input.parse(args);
        const service=need(dispatchServices.get(registry.config));
        if(!await service.taskReady())throw new Error(en.ui['dispatch.extensionMissing']);
        const signal = AbortSignal.any([exec.signal, lifetime.signal]);
        const user = humanRequest(agent);
        const directory = need(agent.ctx.get('workingDirectory')?.get(agent.session));
        const root = await realpath(directory);
        const protectedPaths = [await realpath(dirname(sharedBotsRoot())),
          await realpath(registry.config.dataDir).catch(() => registry.config.dataDir)];
        const contains = (parent: string, child: string) => {
          const path = relative(parent, child);
          return !isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`);
        };
        if (protectedPaths.some(path => contains(path, root) || contains(root, path)))
          throw new Error(en.tools['bot_dispatch_agent.project']);
        const revision = directoryRevision(agent.session);
        const validate = () => {
          signal.throwIfAborted();
          if (!allowed() || humanRequest(agent).id !== user.id || directoryRevision(agent.session) !== revision ||
              (access === 'workspace-write' && directoryAccess(agent, directory) !== 'writable') ||
              directory !== agent.ctx.get('workingDirectory')?.get(agent.session))
            throw new OperationError('conflict');
        };
        return service.delegate(key, agent,
          { op: 'prepare', executor: 'codex', sessionId: agent.id, messageId: user.id,
            directory: root, text: prompt, access, includeInstructions: false },
          { signal, validate, revision, verbatim: prompt === user.text });
      },
    }));
  };
  sync();
  const unsubscribe = agent.ctx.on('dsh-bot/changed', sync);
  const offEngines = agent.ctx.on('dsh-bot/engines-changed', sync);
  return () => { lifetime.abort(); unsubscribe(); offEngines(); release?.(); };
}
