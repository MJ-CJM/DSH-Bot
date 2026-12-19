import { checkFileCall } from '../owned-skills/paths.js';
import { isolated } from '../owned-skills/vault.js';
import en from '../../../locale/en.json' with { type: 'json' };
import { AsyncLocalStorage } from 'node:async_hooks';
import { isAbsolute } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { ToolResultMessage, UserMessage } from '@deepseek-ai/dsh-llm';
import type { ToolDefinition, ToolExecution } from '@deepseek-ai/dsh-tools';
import { sameBot, type BotKey } from '../../shared/identity.js';
import { isNativeAmbientMessage } from '../common/native-ambient-source.js';
import { nativeRelayContent } from '../common/subagent-activation.js';
import { isDirectoryChange, isWorkingDirectoryNotice } from '../common/working-directory-notice.js';
import { confirmationsOff } from '../common/confirmations.js';
import { getBotBinding } from '../data-flow/agent-binding.js';
import { ownsWorkspaceTool } from '../data-flow/native-policy.js';
import { WORKSPACE_CHILD_FIELDS, WORKSPACE_TOOL_NAMES } from '../data-flow/native-tools.js';
import { directoryRevision } from '../common/workspace-write-root.js';
import { isWorkspaceChildJobNotice } from '../common/workspace-job-notice.js';
import type { MainSessions } from '../main-session.js';

const denied = 'This workspace subagent is no longer authorized for this task.';
const toolDenied = 'This tool is unavailable to the current Bot workspace task.';
// Recognize exact historical guard results without rewriting old conversations.
const legacy = 'This project research task can only read files in its assigned directory.';
const denialContents = [denied, toolDenied, legacy,
  `${legacy} Use read, glob or grep inside the project. For truncated searches, narrow the pattern or search directory.`]
  .map(text => [{ type: 'text', text: `Error: ${text}` }]);
const fields = new Set<string>(WORKSPACE_CHILD_FIELDS);
interface TaskArgs { prompt: string; description?: string; name?: string; cwd?: '.' }
export function isWorkspaceChildRequest(value: unknown): value is TaskArgs {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const args = value as Record<string, unknown>;
  return typeof args.prompt === 'string' && args.prompt.trim().length > 0 &&
    Object.keys(args).every(key => fields.has(key) || key === 'cwd') &&
    (args.cwd === undefined || args.cwd === '.') && (args.description === undefined || typeof args.description === 'string') &&
    (args.name === undefined || typeof args.name === 'string');
}
interface Launch {
  parent: Agent; owner: BotKey; callId: string; prompt: string; directory: string;
  revision: number; grant: ReturnType<MainSessions['captureWritableDirectory']>;
  mode: string; workspaceRoot: string; active: boolean; child?: Agent;
}
export interface WorkspaceChild { readonly parent: Agent; readonly agent: Agent; readonly owner: BotKey; readonly callId: string }
interface ChildState extends WorkspaceChild { launch: Launch; definitions: Map<string, ToolDefinition>; initial?: UserMessage; turn?: number; active: boolean }
const launching = new AsyncLocalStorage<Launch>();
const children = new WeakMap<Agent, ChildState>();

// DSH 0.3 appends one native instruction to parent-delivered workspace tasks.
// It is checked only against the arriving message and never sent by the plugin.
const resultGuidance = 'Your final answer is delivered automatically if your parent is still online. Include the result and relevant evidence in that answer; the parent does not receive your full transcript, tool output, or reasoning. If your last action is a message to your parent, the completion notice omits your final answer; include the result and relevant evidence in that message.';
function matchesInitialTask(launch: Launch, message: UserMessage) {
  const { source, content } = message;
  if (source.kind === 'user') return content[0]?.type === 'text' && content[0].text === launch.prompt;
  if (source.kind !== 'agent-message' || source.form !== 'relay' || source.senderSessionId !== launch.parent.session.id ||
      launch.parent.id !== source.senderSessionId || !liveParent(launch)) return false;
  return isDeepStrictEqual(content, nativeRelayContent(launch.parent, [
    { type: 'text', text: launch.prompt }, { type: 'text', text: resultGuidance },
  ]));
}

function liveParent(launch: Launch): boolean {
  const { parent } = launch, bound = getBotBinding(parent);
  const policy = parent.ctx.get('sandboxPolicy')?.resolve({ session: parent.session });
  return !!bound && sameBot(bound, launch.owner) && parent.ctx.get('agents')?.get(parent.id) === parent &&
    parent.ctx.get('workingDirectory')?.get(parent.session) === launch.directory &&
    directoryRevision(parent.session) === launch.revision && (!launch.grant || launch.grant.current()) &&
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
      !WORKSPACE_TOOL_NAMES.some(name => ownsWorkspaceTool(parent, name))) throw new Error(denied);
  const launch: Launch = { parent, owner, callId: exec.callId, prompt: args.prompt, directory,
    revision: directoryRevision(parent.session), grant: parent.ctx.get('dshBots')?.mainSessions?.captureWritableDirectory(parent, owner),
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
  const state = children.get(agent), definition = state?.definitions.get(name);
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
  const state: ChildState = { parent: launch.parent, agent, owner: launch.owner, callId: launch.callId,
    launch, active: true, definitions: new Map() };
  children.set(agent, state);
  if (!workspaceChildIsLive(agent)) { state.active = false; throw new Error(denied); }
  agent.ctx.effect(() => {
    for (const name of WORKSPACE_TOOL_NAMES) {
      const def = agent.ctx.tools.get(name, agent);
      if (def && ownsWorkspaceTool(launch.parent, name)) state.definitions.set(name, def);
    }
    const mask = agent.ctx.tools.restrict({ allow: [...state.definitions.keys()] });
    const presentation = agent.ctx.tools.presentAs?.('native');
    // The host collects the final answer. It does not grant this child tree messaging.
    const identity = typeof (agent.ctx.tools as { setRoot?: unknown }).setRoot === 'function'
      ? agent.ctx.systemPrompt.context({ name: 'subagent:identity', order: agent.ctx.systemPrompt.getContextOrder('SUBAGENT_DELEGATION'),
        required: true, interpolate: false, text: en.tools['subagent.callerGuidance'] }) : undefined;
    const inserted = agent.ctx.on('agent/inbox/inserted', ({ agent: recipient, message }) => {
      if (recipient !== agent || state.initial || !launch.active || launching.getStore() !== launch || !message.id) return;
      if (matchesInitialTask(launch, message)) state.initial = structuredClone(message);
    });
    const step = agent.ctx.on('agent/pre-step', async (payload, next) => {
      if (payload.agent !== agent) return next();
      const decision = await next();
      if (decision.kind !== 'enter') return decision;
      const first = state.turn === undefined;
      if (!workspaceChildIsLive(agent) || !state.initial || (!first && state.turn !== payload.turn) ||
          (first && !decision.messages.some(m => workspaceChildInput(agent, m))) || !decision.messages.every(m =>
            (first && workspaceChildInput(agent, m)) || isNativeAmbientMessage(m) ||
            isWorkingDirectoryNotice(agent, m) || isWorkspaceChildJobNotice(agent, m)))
        return { kind: 'reject', reason: denied };
      state.turn = payload.turn;
      return decision;
    }, { prepend: true });
    // DSH owns path resolution, sandbox decisions, job ownership and native error details.
    const allowed = (exec: ToolExecution) => exec.agent === agent && exec.parent === undefined && allowsWorkspaceChildTool(agent, exec.name);
    const prepare = agent.ctx.on('tools/pre-execute', async (exec, next) =>
      allowed(exec) ? next() : { kind: 'deny', reason: toolDenied }, { prepend: true });
    const guard = agent.ctx.tools.guard(exec => allowed(exec) ? undefined : toolDenied);
    const execute = agent.ctx.on('tools/execute', async (exec, next) => {
      if (!allowed(exec)) throw new Error(toolDenied);
      const registry = launch.parent.ctx.get('dshBots');
      if (registry?.config && isolated(registry.config, launch.owner.botId)) await checkFileCall(exec);
      return next();
    }, { prepend: true });
    const prompt = agent.ctx.on('system-prompt/assemble', async (_assembly, _context, next) => {
      const result = await next();
      return Array.isArray(result.tools) ? { ...result, tools: result.tools.filter(t => allowsWorkspaceChildTool(agent, t.name)) } : result;
    }, { prepend: true });
    const release = launch.grant?.attach(agent);
    const retire = () => {
      if (!state.active) return;
      state.active = false;
      release?.();
    };
    const settled = agent.ctx.on('session/event', (session, event) => {
      if (session === agent.session && (event.type === 'turn/end' || isDirectoryChange(event.type))) retire();
    });
    return () => { retire(); settled(); prompt(); execute(); guard(); prepare(); step(); inserted(); identity?.(); presentation?.(); mask(); };
  }, 'dsh-bot: native workspace subagent');
  return state;
}
