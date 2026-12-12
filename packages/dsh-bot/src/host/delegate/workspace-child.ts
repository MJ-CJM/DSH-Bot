import { AsyncLocalStorage } from 'node:async_hooks';
import { realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { ToolResultMessage, UserMessage } from '@deepseek-ai/dsh-llm';
import type { ToolDefinition, ToolExecution } from '@deepseek-ai/dsh-tools';
import { sameBot, type BotKey } from '../../shared/identity.js';
import { isNativeAmbientSource } from '../common/native-ambient-source.js';
import { isWorkingDirectoryNotice } from '../common/working-directory-notice.js';
import { confirmationsOff } from '../common/confirmations.js';
import { getBotBinding } from '../data-flow/agent-binding.js';
import { ownsWorkspaceTool } from '../data-flow/native-policy.js';

const readers = ['read', 'glob', 'grep', 'read_image'] as const;
const denied = 'This project research task can only read files in its assigned directory.';
const toolDenied = `${denied} Use read, glob or grep inside the project. For truncated searches, narrow the pattern or search directory.`;
const denialContents = [denied, toolDenied].map(text => [{ type: 'text', text: `Error: ${text}` }]);
interface TaskArgs { prompt: string; description?: string; name?: string; cwd?: '.' }
export function isWorkspaceChildRequest(value: unknown): value is TaskArgs {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const args = value as Record<string, unknown>;
  return typeof args.prompt === 'string' && args.prompt.trim().length > 0 &&
    Object.keys(args).every(key => ['prompt', 'description', 'name', 'cwd'].includes(key)) &&
    (args.cwd === undefined || args.cwd === '.') && (args.description === undefined || typeof args.description === 'string') &&
    (args.name === undefined || typeof args.name === 'string');
}
interface Launch {
  parent: Agent; owner: BotKey; callId: string; root: string; prompt: string; directory: string;
  mode: string; workspaceRoot: string; active: boolean; child?: Agent;
}
export interface WorkspaceChild { readonly parent: Agent; readonly agent: Agent; readonly owner: BotKey; readonly callId: string; readonly root: string }
interface ChildState extends WorkspaceChild { launch: Launch; reads: Map<string, ToolDefinition>; initial?: UserMessage; turn?: number; active: boolean }
const launching = new AsyncLocalStorage<Launch>();
const children = new WeakMap<Agent, ChildState>();

function liveParent(launch: Launch): boolean {
  const { parent } = launch, bound = getBotBinding(parent);
  const policy = parent.ctx.get('sandboxPolicy')?.resolve({ session: parent.session });
  return !!bound && sameBot(bound, launch.owner) && parent.ctx.get('agents')?.get(parent.id) === parent &&
    parent.ctx.get('workingDirectory')?.get(parent.session) === launch.directory &&
    policy?.mode === launch.mode && policy.workspaceRoot === launch.workspaceRoot;
}

/** Only called by the guard owning the exact native non-fork tool, after memory admission. */
export async function runWorkspaceChildCall<T>(exec: ToolExecution, owner: BotKey, next: () => Promise<T>): Promise<T> {
  const parent = exec.agent, args = exec.arguments;
  if (!parent || children.has(parent) || exec.name !== 'subagent' || exec.parent !== undefined || exec.rootCallId !== exec.callId ||
      !isWorkspaceChildRequest(args)) throw new Error(denied);
  const directory = parent.ctx.get('workingDirectory')?.get(parent.session);
  const policy = parent.ctx.get('sandboxPolicy')?.resolve({ session: parent.session });
  const provider = parent.ctx.get('subagents')?.getProvider('spawn');
  if (!directory || !isAbsolute(directory) || !policy || !provider || provider.inheritsParentContext ||
      !readers.some(name => ownsWorkspaceTool(parent, name))) throw new Error(denied);
  const launch: Launch = { parent, owner, callId: exec.callId, prompt: args.prompt, root: realpathSync(directory), directory,
    mode: policy.mode, workspaceRoot: policy.workspaceRoot, active: true };
  if (!liveParent(launch)) throw new Error(denied);
  try { return await launching.run(launch, next); } finally { launch.active = false; }
}

/** Presence is retained after authorization expires; never turn an old worker into a standard root. */
export function workspaceChildOf(agent: Agent): WorkspaceChild | undefined { return children.get(agent); }
export function workspaceChildIsLive(agent: Agent): boolean {
  const s = children.get(agent);
  if (!s?.active || !liveParent(s.launch) || agent.ctx.get('agents')?.get(agent.id) !== agent ||
      agent.ctx.get('workingDirectory')?.get(agent.session) !== s.launch.directory || !confirmationsOff(agent)) return false;
  const sandbox = agent.ctx.get('sandboxPolicy')?.resolve({ session: agent.session });
  return sandbox?.mode === s.launch.mode && sandbox.workspaceRoot === s.launch.workspaceRoot;
}
export function allowsWorkspaceChildTool(agent: Agent, name: string): boolean {
  const state = children.get(agent), definition = state?.reads.get(name);
  return !!state && !!definition && workspaceChildIsLive(agent) && agent.ctx.tools.get(name, agent) === definition &&
    ownsWorkspaceTool(state.parent, name);
}
export function workspaceChildInput(agent: Agent, message: UserMessage): boolean {
  const initial = children.get(agent)?.initial;
  return !!initial && message.id === initial.id && isDeepStrictEqual(message, initial);
}

export function isWorkspaceChildScopeDenial(agent: Agent, result: ToolResultMessage): boolean {
  return result.isError === true && workspaceChildIsLive(agent) && denialContents.some(content => isDeepStrictEqual(result.content, content));
}

function targetFor(agent: Agent, exec: ToolExecution): string | undefined {
  if (exec.agent !== agent || exec.parent !== undefined || !allowsWorkspaceChildTool(agent, exec.name)) return;
  const state = children.get(agent);
  if (!state || !exec.arguments || typeof exec.arguments !== 'object') return;
  const search = exec.name === 'glob' || exec.name === 'grep', args = exec.arguments as Record<string, unknown>;
  const path = search ? args.path ?? '.' : args.file_path;
  if (typeof path !== 'string' || !path.trim() || /^~(?:[/\\]|$)/.test(path) || path.split(/[/\\]/).includes('..')) return;
  try {
    // The desktop file and ripgrep services resolve native paths from this directory.
    // Check the canonical search root too, since ripgrep follows an explicit symlink argument.
    if (realpathSync(state.launch.directory) !== state.root) return;
    const target = realpathSync(resolve(state.root, path)), rel = relative(state.root, target);
    if (isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) return;
    const stat = statSync(target);
    if (stat.isFile() && exec.name !== 'glob' || stat.isDirectory() && exec.name !== 'read_image') return target;
  } catch { /* Unavailable or unresolvable targets carry no authority. */ }
}

/** Native preparation appends the descriptor, sets cwd/sandbox and publishes the child
 * through agent/created before queuing its initial input. Each concurrent call can claim
 * one fresh, unseeded child; neither a resume nor a fork may take its place. */
export function claimWorkspaceChild(agent: Agent, source: string): WorkspaceChild | undefined {
  const existing = children.get(agent);
  if (existing) return existing;
  const launch = launching.getStore();
  if (!launch?.active || source !== 'startup' || agent.session.header.parentSession !== launch.parent.session.id) return;
  const { header } = agent.session;
  const descriptor = agent.session.snapshotEvents().find(e => e.type === 'subagent/descriptor');
  if (launch.child || !liveParent(launch) || header.origin !== 'subagent' || header.isSeeded !== false ||
      header.cwd !== launch.parent.session.header.cwd || header.delegationDepth !== 1 ||
      descriptor?.type !== 'subagent/descriptor' || descriptor.data.provider !== 'spawn' || descriptor.data.mode !== 'continuable') throw new Error(denied);
  launch.child = agent;
  const state: ChildState = { parent: launch.parent, agent, owner: launch.owner, callId: launch.callId, root: launch.root,
    launch, active: true, reads: new Map() };
  children.set(agent, state);
  if (!workspaceChildIsLive(agent)) { state.active = false; throw new Error(denied); }
  agent.ctx.effect(() => {
    for (const name of readers) {
      const def = agent.ctx.tools.get(name, agent);
      if (def && ownsWorkspaceTool(launch.parent, name)) state.reads.set(name, def);
    }
    const mask = agent.ctx.tools.restrict({ allow: [...state.reads.keys()] });
    const presentation = agent.ctx.tools.presentAs?.('native');
    const inserted = agent.ctx.on('agent/inbox/inserted', ({ agent: recipient, message }) => {
      if (recipient !== agent || state.initial || !launch.active || launching.getStore() !== launch || message.source.kind !== 'user') return;
      if (message.content[0]?.type === 'text' && message.content[0].text === launch.prompt) state.initial = structuredClone(message);
    });
    const step = agent.ctx.on('agent/pre-step', async (payload, next) => {
      if (payload.agent !== agent) return next();
      const decision = await next();
      if (decision.kind !== 'enter') return decision;
      const first = state.turn === undefined;
      if (!workspaceChildIsLive(agent) || !state.initial || (!first && state.turn !== payload.turn) ||
          (first && !decision.messages.some(m => workspaceChildInput(agent, m))) || !decision.messages.every(m =>
            (first && workspaceChildInput(agent, m)) || isNativeAmbientSource(m.source.kind) || isWorkingDirectoryNotice(agent, m)))
        return { kind: 'reject', reason: denied };
      state.turn = payload.turn;
      return decision;
    }, { prepend: true });
    const prepare = agent.ctx.on('tools/pre-execute', async (exec, next) =>
      targetFor(agent, exec) ? next() : { kind: 'deny', reason: toolDenied }, { prepend: true });
    const guard = agent.ctx.tools.guard(exec => targetFor(agent, exec) ? undefined : toolDenied);
    const execute = agent.ctx.on('tools/execute', async (exec, next) => {
      const target = targetFor(agent, exec);
      if (!target) throw new Error(toolDenied);
      if (exec.name === 'read' || exec.name === 'read_image') {
        const fs = agent.ctx.get('fs');
        if (!fs) throw new Error(toolDenied);
        const { file_path } = exec.arguments as { file_path: string };
        const native = await fs.resolve(file_path, { cwd: launch.directory, signal: exec.signal });
        if (fs.processPath(native) !== fs.processPathFromHostPath(target) || targetFor(agent, exec) !== target) throw new Error(toolDenied);
      }
      return next();
    }, { prepend: true });
    const prompt = agent.ctx.on('system-prompt/assemble', async (_assembly, _context, next) => {
      const result = await next();
      return Array.isArray(result.tools) ? { ...result, tools: result.tools.filter(t => allowsWorkspaceChildTool(agent, t.name)) } : result;
    }, { prepend: true });
    return () => { state.active = false; prompt(); execute(); guard(); prepare(); step(); inserted(); presentation?.(); mask(); };
  }, 'dsh-bot: read-only workspace subagent');
  return state;
}
