import fs, { lstatSync, realpathSync } from 'node:fs';
import nodePath, { isAbsolute, join } from 'node:path';
import util from 'node:util';
import { isBuiltin } from 'node:module';
import { compileFunction } from 'node:vm';
import { artifactVersion } from './task-plan.js';
import { blockedSuiteAction, blockedSuiteWrite, suiteReadDenial, suitePermits, type AcceptanceSuite } from './acceptance-suite.js';
import { registeredTool } from '../data-flow/tool-definition.js';
import { NATIVE_TOOL_NAMES } from '../data-flow/native-tools.js';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { ToolDefinition, ToolExecution } from '@deepseek-ai/dsh-tools';
import { OperationError } from '../common/operations.js';
import { nativeApprovalDenied } from './worker-result.js';

export type GroupWorkerMode = 'member' | 'guest' | 'memory' | 'supergroup';

const toolsByMode: Record<GroupWorkerMode, readonly string[]> = {
  member: ['bot_task_status', 'bot_knowledge_check', 'group_message', 'bot_follow_up', 'bot_memory_search', 'bot_memory_list', 'bot_memory_save', 'bot_memory_forget'],
  guest: ['bot_memory_search', 'bot_memory_list'],
  memory: ['bot_memory_search', 'bot_memory_list', 'bot_memory_save'],
  supergroup: ['group_message'],
};
const definitions = new WeakMap<Agent, Set<ToolDefinition>>();
const protectedAgents = new WeakSet<Agent>();
type WorkerScope = (name: string, exec?: ToolExecution) => boolean;
const executionGuards = new WeakMap<Agent, WorkerScope>();
const externalCapabilities = new WeakMap<Agent, (name: string) => boolean>();
export const executionWorkerMode = (mode: GroupWorkerMode | undefined): boolean =>
  mode === 'member' || mode === 'guest' || mode === 'supergroup';
/** Only the retained data-flow guard may admit native definitions and managed connectors. */
export function registerWorkerExternalCapabilities(agent: Agent, permits: (name: string) => boolean) {
  externalCapabilities.set(agent, permits);
  return () => { if (externalCapabilities.get(agent) === permits) externalCapabilities.delete(agent); };
}
/** Recheck after asynchronous persistence/approval, immediately before the real tool dispatch. */
export function assertWorkerExecution(agent: Agent, name: string, exec?: ToolExecution) {
  if (protectedAgents.has(agent) && !executionGuards.get(agent)?.(name, exec)) throw new OperationError('approval-denied');
}

// Keep a syntax diagnostic only on the rejected native execution. Never
// resolve imports, invoke the compiled function or echo the source text.
const entrySyntaxErrors = new WeakMap<ToolExecution,string>();
// A standalone empty-project entry has no installed packages. Diagnose
// only unambiguous literal imports at the start of the program. Do not
// resolve dependencies, scan inside string literals, or load user code.
const coreNamespaces = new Map<string,object>([['fs',fs],['path',nodePath],['util',util]]);
// Check only a complete, plain property chain in a destructuring initializer.
// Accessors, calls, fallback values and dynamic expressions remain unknown.
// Do not import a candidate module or execute its top-level statements.
function coreNamespace(core: object, suffix: string) {
  const field = /\.\s*([a-zA-Z_$][\w$]*)[ \t]*/uy;
  let offset = 0, value: unknown = core;
  for (;;) {
    const name = field.exec(suffix)?.[1];
    if (!name) break;
    offset = field.lastIndex;
    if (value == null) continue;
    if (typeof value !== 'object' && typeof value !== 'function') return;
    const descriptor = Object.getOwnPropertyDescriptor(value,name);
    if (descriptor ? !('value' in descriptor) : name in value) return;
    value = descriptor?.value;
  }
  if (!offset) return;
  const rest = suffix.slice(offset);
  const missing = value == null;
  if (rest.startsWith(';')) return { missing, length:offset+1 };
  if (!rest) return { missing, length:offset };
  // A line break alone does not end an initializer followed by e.g. ?? {}.
  if (!/^(?:\/\/[^\r\n]*)?\r?\n/u.test(rest)) return;
  const next = rest.replace(/^(?:\s+|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/)*/u,'');
  if (!next || /^[a-zA-Z_$;}]/u.test(next)) return { missing, length:offset };
}

function preludeProblem(source: string) {
  const prefix = /\s*(?:\/\/[^\r\n\u2028\u2029]*|\/\*[\s\S]*?\*\/|['"]use strict['"]\s*;?|(?:(?:const|let|var)\s+(?:[\w$]+|\{[\w$,\s:]+\})\s*=\s*)?require\(\s*(['"])([@\w./:-]+)\1\s*\)\s*;?)/uy;
  for (;;) {
    const match = prefix.exec(source);
    if (!match) return;
    if (!match[2]) continue;
    if (!isBuiltin(match[2])) return 'dependency';
    // A destructuring binding cannot use an absent namespace. Check only
    // already imported modules, without evaluating a getter or loading code.
    const core = coreNamespaces.get(match[2].replace(/^node:/u,''));
    if (core && /^\s*(?:const|let|var)\s*\{/u.test(match[0]) && !match[0].endsWith(';')) {
      const chain = coreNamespace(core,source.slice(prefix.lastIndex));
      if (chain?.missing) return 'namespace';
      if (chain) prefix.lastIndex += chain.length;
    }
  }
}
function validEntryWrite(exec:ToolExecution, args:object, standalone:boolean, directFunction:boolean) {
  if (!('content' in args) || typeof args.content !== 'string') return false;
  try {
    const problem = standalone && preludeProblem(args.content);
    if (problem === 'namespace') {
      entrySyntaxErrors.set(exec,'No file was written. The destructuring import uses a namespace missing from the Node built-in. The module would fail to load. Use standard JavaScript methods and resubmit the complete implementation with write.');
      return false;
    }
    if (problem === 'dependency') {
      entrySyntaxErrors.set(exec,'No file was written. This empty project has no installed dependencies. Use JavaScript and Node built-ins only. Retry write with the complete implementation at the same file_path.');
      return false;
    }
    void compileFunction(args.content,['exports','require','module','__filename','__dirname'],{filename:'entry.cjs'});
    // A final shorthand object cannot be invoked as a function. Deliberately
    // leave aliases, expressions and other uncertain cases to the real tests.
    if (standalone && directFunction &&
        /(?:^|[\r\n])[ \t]*module\.exports\s*=\s*\{\s*[a-zA-Z_$][\w$]*(?:\s*,)?\s*\}(?:\s*;)?\s*$/u.test(args.content)) {
      entrySyntaxErrors.set(exec,'No file was written. The user requires a directly callable CommonJS function. The last assignment exports an object. Remove the braces around the function name in module.exports. Retry write with the complete implementation.');
      return false;
    }
    return true;
  } catch (error) {
    if (error && typeof error === 'object' && 'name' in error && error.name === 'SyntaxError') {
      const line = 'stack' in error && typeof error.stack === 'string' ? /^entry\.cjs:(\d+)\b/u.exec(error.stack)?.[1] : undefined;
      entrySyntaxErrors.set(exec,`No file was written. CommonJS syntax error${line ? ` near line ${line}` : ''}. Check quotes, escapes, parentheses and braces. Retry write with the complete corrected content at the same file_path.`);
    }
    return false;
  }
}

// The developer owns a single entry, including during an authorized repair.
// Only the independent tester may run the suite.
export const buildTools: readonly string[] = ['read','write','edit'];
export function firstBuildPermits(agent: Agent, entry: string, name: string, exec?: ToolExecution,
  expectedCwd = agent.session.header.cwd, standalone = false, directFunction = false) {
  if (!buildTools.includes(name)) return false;
  if (!exec) return true;
  const args = exec.arguments;
  if (exec.name !== name || !args || typeof args !== 'object' || Array.isArray(args) || 'sandbox_permissions' in args ||
      'run_in_background' in args || 'workdir' in args || 'cwd' in args ||
      !('file_path' in args) || typeof args.file_path !== 'string') return false;
  const parts = entry.split('/');
  if (/[\\:\0]/u.test(entry) || parts.some(part=>!part || part==='.' || part==='..')) return false;
  try {
    const cwd = agent.ctx.get('workingDirectory')?.get(agent.session);
    if (!cwd || cwd !== expectedCwd || !isAbsolute(cwd) || realpathSync(cwd) !== cwd || !lstatSync(cwd).isDirectory()) return false;
    const target = join(cwd,entry);
    if (![entry,`./${entry}`,target].includes(args.file_path)) return false;
    // Recheck every component at dispatch, including a dangling link in an
    // otherwise new path. Only write may create an absent regular file.
    let path = cwd;
    for (const part of parts) {
      path = join(path,part);
      const stat = lstatSync(path,{throwIfNoEntry:false});
      if (!stat) {
        if (name !== 'write') return false;
        break;
      }
      if (path === target) {
        if (!stat.isFile() || stat.nlink !== 1 || realpathSync(path) !== path) return false;
        break;
      }
      if (!stat.isDirectory()) return false;
    }
    return name !== 'write' || !entry.endsWith('.cjs') || validEntryWrite(exec,args,standalone,directFunction);
  } catch { /* A missing or changed working directory cannot grant access. */ }
  return false;
}

export const acceptanceTools: readonly string[] = ['read', 'read_image', 'glob', 'grep', 'bash'];

// Apply the mask to the session registry before the Host caches a catalog.
// Prompt assembly and dispatch still enforce the live policy independently.
export function restrictDevelopmentTools(agent: Agent, build: boolean, author = false) {
  const tools = build ? buildTools : author ? ['read','write','bash'] : acceptanceTools;
  return agent.ctx.tools.restrict({ allow: tools.filter(name => registeredTool(agent,name) !== undefined) });
}

// A native shell without a sandboxing executor does not consume the session
// override. Recheck both services on dispatch, including after persistence.
export function developmentCheckPermits(agent: Agent, name: string, exec?: ToolExecution, suite?: AcceptanceSuite) {
  try {
    if (suite && (!exec || name !== 'bash')) return suitePermits(agent,suite,name,exec);
    if (!acceptanceTools.includes(name) || suite && !suitePermits(agent,suite,name,exec)) return false;
    if (agent.ctx.get('sandboxPolicy')?.resolve({ session: agent.session }).mode !== 'read-only') return false;
    if (name === 'bash') {
      const shell = agent.ctx.get('shell') as { sandboxMode?: string } | undefined;
      if (!['read-only', 'workspace-write', 'danger-full-access'].includes(shell?.sandboxMode ?? '')) return false;
    }
  } catch { return false; }
  if (!exec) return true; // Tool catalog only.
  const args = exec.arguments;
  return !!args && typeof args === 'object' && !Array.isArray(args) &&
    !('sandbox_permissions' in args) && !('run_in_background' in args && args.run_in_background !== false);
}
export const groupWorkerPermits = (mode: GroupWorkerMode | undefined, name: string): boolean =>
  mode !== undefined && toolsByMode[mode].includes(name);

/** Remember the actual capability bound to this Agent, never trust a tool name by itself. */
export function registerWorkerCapability(agent: Agent, definition: ToolDefinition) {
  const unregister = agent.ctx.tools.register(definition);
  const owned = definitions.get(agent) ?? new Set<ToolDefinition>();
  definitions.set(agent, owned);
  owned.add(definition);
  return () => { owned.delete(definition); unregister(); };
}
export function ownsWorkerCapability(agent: Agent, name: string): boolean {
  const definition = registeredTool(agent, name);
  return definition !== undefined && definitions.get(agent)?.has(definition) === true;
}

// rc.5 resolves Web readiness per route after the worker mask is installed.
// restrict() accepts a registered inherited candidate before it is visible
// to this Agent. Leave readiness, other masks and pinned identity checks intact.
function workerMask(agent: Agent, mode: GroupWorkerMode | undefined) {
  if (!executionWorkerMode(mode)) return agent.ctx.tools.restrict({ allow: [] });
  const visible = NATIVE_TOOL_NAMES.filter(name => name !== 'send_message' && registeredTool(agent, name) !== undefined);
  const deferred = (['web_search', 'web_fetch'] as const).filter(name => !visible.includes(name));
  // Some presets register only one or neither. Try successively narrower
  // masks; a failure to apply even the original restriction must propagate.
  if (mode === 'member' || mode === 'guest') {
    const candidates = deferred.length > 1 ? [deferred, ...deferred.map(name => [name])] : deferred.map(name => [name]);
    for (const names of candidates) {
      try { return agent.ctx.tools.restrict({ allow: [...visible, ...names] }); }
      catch (error) {
        if (!(error instanceof Error) || !/^tools\.restrict\(\) names unknown (?:global|inherited) tool/u.test(error.message)) throw error;
      }
    }
  }
  return agent.ctx.tools.restrict({ allow: visible });
}

export interface RepairProof {
  cwd: string; entry: string; version: string; suite: string; suiteVersion: string; wholeFile: boolean;
}

// The same worker may serve later turns. Key the one-write reservation by
// the live assignment (or its repair proof), never by the session or path.
type ImplementationWrite = RepairProof | { firstBuildEntry?: string; buildDirectory?: string };

/** The agent owns the guard through unload and loss of the worker reservation. */
export function protectWorkerCapabilities(agent: Agent, currentMode: () => GroupWorkerMode | undefined, initialMode = currentMode(),
  executionPermitted: (name: string) => boolean = () => true,
  inScope: WorkerScope = () => true, currentSuite?: () => AcceptanceSuite | undefined,
  currentWrite?: () => ImplementationWrite | undefined) {
  if (protectedAgents.has(agent)) return;
  // Use the same durable approval pair as settlement. A new model step (or
  // an ambient message) must not reopen the tools for this delivery. DSH
  // reuses workers, so never carry a refusal into the next native turn.
  let checked = -1, refused = false;
  const denied = () => {
    const events = agent.session.snapshotEvents();
    if (checked !== events.length) {
      const turn = events.findLastIndex(e=>e.type==='turn/start');
      const input = events.find((e,i)=>i>turn && e.type==='user/message');
      refused = input?.type === 'user/message' && nativeApprovalDenied(events,input.data.id);
      checked = events.length;
    }
    return refused;
  };
  const permits: WorkerScope = (name, exec) => {
    // Native parent messages would bypass the group's result and approval path.
    if (denied() || !inScope(name, exec) || name === 'send_message') return false;
    const write = currentWrite?.();
    if (write && !('version' in write) && name !== 'write') return false;
    const mode = currentMode();
    if (groupWorkerPermits(mode, name) && ownsWorkerCapability(agent, name)) return true;
    return executionWorkerMode(mode) && executionPermitted(name) && externalCapabilities.get(agent)?.(name) === true;
  };
  agent.ctx.effect(() => {
    const mask = workerMask(agent, initialMode);
    // rc.2 has selectable PTC presentation. rc.5 moved presentation off ToolRuntime.
    // Dispatch and nested-call isolation are enforced independently on both hosts.
    const presentation = agent.ctx.tools.presentAs?.('native');
    const allowed = (exec: ToolExecution) => exec.agent === agent && exec.parent === undefined && permits(exec.name, exec);
    const reason = 'This task may only use its authorized Bot tools';
    const prepare = agent.ctx.on('tools/pre-execute', async (exec, next) => {
      entrySyntaxErrors.delete(exec);
      if (allowed(exec)) return next();
      if (denied()) return {kind:'deny',reason:'Approval declined. Stop using tools for this turn.'};
      const suite = currentSuite?.();
      const syntax = entrySyntaxErrors.get(exec);
      if (syntax && !suite && currentMode() === 'member' && permits('write'))
        return { kind:'deny', reason:syntax };
      if (suite && ['edit','bash'].includes(exec.name) && currentMode() === 'member' && permits('bash') &&
          (suite.version || permits('write'))) {
        const denial = blockedSuiteAction(agent,suite,exec);
        if (denial) return denial;
      }
      if (suite?.author && !suite.version && exec.agent === agent && !exec.parent && exec.name === 'read' &&
          currentMode() === 'member' && permits('read')) {
        const denial = suiteReadDenial(suite,exec.arguments);
        if (denial) return denial;
      }
      if (suite && exec.name === 'write' && currentMode() === 'member' && permits('write')) {
        const denial = blockedSuiteWrite(agent,suite,exec);
        if (denial) return denial;
      }
      // An unrecognized denial after the blind write invalidates the receipt.
      // Keep explicit pre-dispatch corrections above, never repeat a blocked run.
      if (suite?.startedEmpty && suite.version && exec.agent === agent && !exec.parent && exec.name === 'bash') {
        suite.finished = true;
        return {kind:'deny',reason:'Test execution denied. Stop using tools and report [BLOCKED].'};
      }
      return { kind:'deny', reason };
    }, { prepend: true });
    const guard = agent.ctx.tools.guard(exec => allowed(exec) ? undefined : reason);
    const issued = new WeakSet<ImplementationWrite>();
    const dispatch = agent.ctx.on('tools/execute', async (exec, next) => {
      if (!allowed(exec)) throw new OperationError('approval-denied');
      const proof = currentWrite?.();
      if (proof && (exec.name === 'write' || exec.name === 'edit')) {
        // A read, model step or interactive approval may take minutes.
        // Never apply a repair to a new version or launch two competing edits.
        // A new entry must still be absent, even after a text-only reminder.
        const matches = 'version' in proof
          ? await Promise.all([
            artifactVersion(proof.cwd,proof.entry), artifactVersion(proof.cwd,proof.suite),
          ]).then(([entry,suite]) => entry === proof.version && suite === proof.suiteVersion, () => false)
          : proof.buildDirectory && proof.firstBuildEntry &&
            !lstatSync(join(proof.buildDirectory,proof.firstBuildEntry),{throwIfNoEntry:false});
        if (!matches || issued.has(proof) || currentWrite?.() !== proof || exec.signal.aborted || !allowed(exec))
          throw new OperationError('group-data-blocked');
        issued.add(proof);
      }
      return next();
    }, { prepend: true });
    const prompt = agent.ctx.on('system-prompt/assemble', async (_assembly, _context, next) => {
      const result = await next();
      return Array.isArray(result.tools) ? { ...result, tools: result.tools.filter(tool => permits(tool.name)) } : result;
    }, { prepend: true });
    executionGuards.set(agent, permits);
    protectedAgents.add(agent);
    return () => { protectedAgents.delete(agent); executionGuards.delete(agent); prompt(); dispatch(); guard(); prepare(); presentation?.(); mask(); };
  }, 'dsh-bot: group worker tool isolation');
}
