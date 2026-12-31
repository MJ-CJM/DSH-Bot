import { codexCliVersion } from './official.js';
import { UsageMeter } from './usage.js';
import { limits, type EngineUsage } from '../../shared/engine-usage.js';
import { createRequire } from 'node:module';
import { access as checkFile, readFile } from 'node:fs/promises';
import { STATUS_CODES } from 'node:http';
import { dirname, join } from 'node:path';
import { JsonRpcLineTransport } from './wire.js';
import type { LocalProgram } from './local-program.js';
import { z } from 'zod';
import type { SubprocessHandle, SubprocessRuntime } from '@deepseek-ai/dsh-subprocess';
import { commandEvent, type DispatchAccess, type DispatchRow } from '../../shared/external-dispatch.js';
import { OperationError, need } from '../common/operations.js';

interface Wire {
  start(): void;
  close(): void;
  request(method: string, params: object, signal?: AbortSignal): Promise<unknown>;
  notify(method: string): void;
  onRequest(fn: (method: string, params: Record<string, unknown>) => Promise<unknown>): void;
  onNotification(fn: (method: string, params: Record<string, unknown>) => void): void;
}
const account = z.object({ account: z.object({ type: z.literal('chatgpt'), email: z.string().min(1) }) });
const sandbox = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('readOnly'), networkAccess: z.literal(false) }),
  z.strictObject({ type: z.literal('workspaceWrite'), writableRoots: z.array(z.string()).max(0),
    networkAccess: z.literal(false), excludeTmpdirEnvVar: z.literal(true), excludeSlashTmp: z.literal(true) }),
]);
const started = z.object({ thread: z.object({ id: z.uuid(), ephemeral: z.literal(true) }), cwd: z.string(), model: z.string(),
  modelProvider: z.literal('openai'), sandbox,
  approvalPolicy: z.literal('never'), instructionSources: z.array(z.string()).default([]) });
const errorKind = z.enum(['contextWindowExceeded', 'sessionBudgetExceeded', 'usageLimitExceeded', 'rateLimitExceeded',
  'serverOverloaded', 'cyberPolicy', 'misalignmentPolicyViolation', 'internalServerError', 'unauthorized', 'badRequest',
  'threadRollbackFailed', 'sandboxError', 'httpConnectionFailed', 'responseStreamConnectionFailed', 'responseStreamDisconnected',
  'responseTooManyFailedAttempts', 'activeTurnNotSteerable', 'other']);
const turn = z.object({ id: z.string().min(1), status: z.string(), error: z.object({
  message: z.string().nullish(), codexErrorInfo: z.unknown().optional(),
}).nullish() });
/** Preserve the provider's failure category and HTTP status without retaining request text or credentials in its message. */
function failureDescription(error: z.infer<typeof turn>['error']) {
  if (!error) return '';
  const info = error.codexErrorInfo;
  const record = z.record(z.string(), z.unknown()).safeParse(info);
  const kind = errorKind.safeParse(record.success ? Object.keys(record.data)[0] : info);
  const status = kind.success && record.success
    ? z.object({ httpStatusCode: z.number().int().min(400).max(599) }).safeParse(record.data[kind.data])
    : undefined;
  const listed = status?.success ? status.data.httpStatusCode : Number(error.message?.match(/\b(?:status(?: code)?|HTTP)[\s:=]+([45]\d{2})\b/i)?.[1]);
  return ['Codex', kind.success ? kind.data : 'turnFailed', STATUS_CODES[listed] && `HTTP ${listed} ${STATUS_CODES[listed]}`].filter(Boolean).join(' · ');
}
const commandCompleted = z.object({
  type: z.literal('commandExecution'), id: z.string().min(1).max(256),
  status: commandEvent.shape.status, exitCode: commandEvent.shape.exitCode.nullable(),
});
type Result = { state: 'completed' | 'stopped' | 'failed'; output: string; turnId: string; commandReceipt?: DispatchRow['commandReceipt'] };
function completion() {
  let resolve!: (value: Result) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<Result>((yes, no) => { resolve = yes; reject = no; });
  void promise.catch(() => {});
  return { promise, resolve, reject };
}
type Progress = NonNullable<DispatchRow['progress']>;
interface Timeouts { peerTextOnly?: boolean; chatMaxDurationMs?: number; chatInterruptTimeoutMs?: number }
interface Pending {
  progress(stage: Progress): void;
  id?: string;
  observed?: string;
  commands: Map<string, z.infer<typeof commandEvent>>;
  truncated?: true;
  answer: string;
  final: string;
  completion: ReturnType<typeof completion>;
}

function requiresLogin(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const { code, status, statusCode, httpStatusCode } = error as Record<string, unknown>;
  return [code, status, statusCode, httpStatusCode].some(value => value === 401 || value === '401') ||
    code === 'unauthorized' || code === 'token_expired';
}

async function codexExecutable(require: NodeRequire) {
  try {
    const manifestPath = require.resolve('@openai/codex/package.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    if (manifest?.version !== codexCliVersion || manifest.bin?.codex !== 'bin/codex.js')
      throw new OperationError('codex-unsupported');
    const path = join(dirname(manifestPath), manifest.bin.codex);
    await checkFile(path);
    return path;
  } catch (error) {
    if (error instanceof OperationError) throw error;
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === 'MODULE_NOT_FOUND' || code === 'ENOENT') throw new OperationError('codex-not-installed');
    if (code === 'ERR_PACKAGE_PATH_NOT_EXPORTED' || error instanceof SyntaxError) throw new OperationError('codex-unsupported');
    throw new OperationError('unavailable');
  }
}

/** Accept only Host-resolved programs or the verified extension entry. */
export async function openCodexThread(entry: string | LocalProgram, subprocess: SubprocessRuntime, cwd: string, model: string | undefined,
  timeoutMs: number, access: DispatchAccess = 'read-only', timeouts: Timeouts = {}, signal?: AbortSignal) {
  const command = typeof entry === 'string'
    ? [process.execPath, await codexExecutable(createRequire(entry))] : [entry.file];
  if (typeof entry !== 'string' && !entry.valid()) throw new OperationError('conflict');
  signal?.throwIfAborted();
  const child = subprocess.spawn({ argv: [...command, 'app-server', '--stdio'],
    cwd, stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' }, graceMs: 1500 });
  let session: CodexThread | undefined;
  try {
    child.stderr?.resume();
    session = new CodexThread(child, new JsonRpcLineTransport(need(child.stdout), need(child.stdin)), timeoutMs, timeouts);
    await session.open(cwd, model, access, signal);
    return session;
  } catch (error) {
    if (!session) child.terminate();
    const exited = session ? await session.waitForClose() :
      await child.waitForExit(AbortSignal.timeout(timeouts.chatInterruptTimeoutMs ?? 10000)).catch(() => false);
    if (!exited)
      throw new OperationError('recovery-needed');
    if (requiresLogin(error)) throw new OperationError('codex-sign-in-required');
    throw error;
  }
}

/** One local Bot binding owns one live ephemeral thread. Its ID cannot be supplied by a Remote caller. */
export class CodexThread {
  private readonly meter = new UsageMeter();
  async readLimits() {
    await this.validate();
    const result = await this.wire.request('account/rateLimits/read', {}, AbortSignal.timeout(this.timeoutMs));
    if (this.closed) throw new OperationError('conflict');
    return z.object({ rateLimits: limits }).parse(result).rateLimits;
  }
  id = '';
  email = '';
  model = '';
  instructionSources: string[] = [];
  closed = false;
  private pending?: Pending;
  private accountRevision = 0;
  private finished = new Set<string>();
  constructor(private child: SubprocessHandle, private wire: Wire, private timeoutMs: number, private timeouts: Timeouts = {}) {
    const close = () => this.close();
    void child.done.then(close, close);
    child.stdout?.once('end', close);
    wire.onRequest(async (method, params) => {
      if (!this.pending || params.threadId !== this.id || !this.matchTurn(params.turnId)) throw new OperationError('conflict');
      if (method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval') return { decision: 'decline' };
      if (method === 'item/permissions/requestApproval') return { permissions: {}, scope: 'turn' };
      throw new OperationError('unavailable');
    });
    wire.onNotification((method, params) => {
      if (method === 'account/updated') {
        // Some CLI builds announce the initial account after account/read. Re-read it
        // before binding. A subsequent account event invalidates an established session.
        this.accountRevision++;
        if (this.id) this.close();
        return;
      }
      const pending = this.pending;
      if (!pending || params.threadId !== this.id) return;
      if (method === 'thread/tokenUsage/updated') {
        if (typeof params.turnId === 'string' && !this.finished.has(params.turnId) &&
            (!pending.id || params.turnId === pending.id)) this.meter.observe(params.turnId, params.tokenUsage);
        return;
      }
      // Never expose command arguments, partial answers or the reasoning stream.
      // Only progress attributed to the confirmed turn can extend the idle clock.
      if (pending.id && params.turnId === pending.id && !this.finished.has(pending.id)) {
        if (method === 'item/completed') {
          const parsed = commandCompleted.safeParse(params.item);
          if (parsed.success && !pending.commands.has(parsed.data.id)) {
            const { id, status, exitCode } = parsed.data;
            if (pending.commands.size >= 16) pending.truncated = true;
            else pending.commands.set(id, { sequence: pending.commands.size + 1, status, ...(exitCode != null ? { exitCode } : {}) });
          }
        }
        if (method === 'item/started') {
          const item = z.object({ type: z.string() }).safeParse(params.item);
          if (item.success) pending.progress(item.data.type === 'fileChange' ? 'editing' :
            item.data.type === 'commandExecution' ? 'command' : 'thinking');
        } else if (method === 'item/commandExecution/outputDelta') pending.progress('command');
        else if (method === 'item/fileChange/outputDelta') pending.progress('editing');
        else if (['item/completed', 'item/agentMessage/delta', 'item/reasoning/summaryTextDelta'].includes(method))
          pending.progress('thinking');
      }
      if (method === 'item/completed' && this.matchTurn(params.turnId)) {
        const item = z.object({ type: z.literal('agentMessage'), text: z.string(), phase: z.string().nullish() }).safeParse(params.item);
        if (item.success && item.data.phase !== 'commentary') {
          pending.answer = item.data.text;
          if (item.data.phase === 'final_answer') pending.final = item.data.text;
        }
      }
      if (method === 'turn/completed') {
        const value = turn.safeParse(params.turn);
        if (!value.success || !this.matchTurn(value.data.id)) return;
        if (pending.id) this.finished.add(value.data.id);
        const state = value.data.status === 'completed' ? 'completed' : value.data.status === 'interrupted' ? 'stopped' : 'failed';
        const answer = pending.final || pending.answer;
        const diagnostic = state === 'failed' ? failureDescription(value.data.error) : '';
        const entries = [...pending.commands.values()];
        pending.completion.resolve({ state, output: [answer, diagnostic].filter(Boolean).join('\n\n'), turnId: value.data.id,
          ...(entries.length ? { commandReceipt: { entries, ...(pending.truncated ? { truncated: true } : {}) } } : {}) });
      }
    });
    wire.start();
  }
  private matchTurn(id: unknown) {
    const pending = this.pending;
    if (!pending || typeof id !== 'string' || !id || this.finished.has(id) ||
        (pending.id && pending.id !== id) || (pending.observed && pending.observed !== id)) return false;
    pending.observed = id;
    return true;
  }
  async open(cwd: string, model?: string, access: DispatchAccess = 'read-only', shutdown?: AbortSignal) {
    const deadline = AbortSignal.timeout(this.timeoutMs);
    const signal = shutdown ? AbortSignal.any([shutdown, deadline]) : deadline;
    try {
      await this.handshake(cwd, model, access, signal);
      signal.throwIfAborted();
    } catch (error) {
      // Closing DSH or cancelling a group also aborts the request.
      // Report a timeout only when our own deadline ended the handshake.
      if (deadline.aborted && signal.reason === deadline.reason) throw new OperationError('codex-start-timeout');
      throw error;
    }
  }
  private async handshake(cwd: string, model: string | undefined, access: DispatchAccess, signal: AbortSignal) {
    await this.wire.request('initialize', { clientInfo: { name: 'dsh_bot', version: '1' } }, signal);
    this.wire.notify('initialized');
    this.email = await this.account(signal);
    let settings: { config: { mcp_servers?: Record<string, unknown> | null } };
    let reply: z.infer<typeof started>;
    try {
      settings = z.object({ config: z.object({ mcp_servers: z.record(z.string(), z.unknown()).nullish() }) })
        .parse(await this.wire.request('config/read', { cwd, includeLayers: false }, signal));
      const mcp = Object.fromEntries(Object.keys(settings.config.mcp_servers ?? {}).map(name => [name, { enabled: false }]));
      reply = started.parse(await this.wire.request('thread/start', {
        config: { mcp_servers: mcp, web_search: 'disabled',
          sandbox_workspace_write: { writable_roots: [], network_access: false, exclude_tmpdir_env_var: true, exclude_slash_tmp: true },
          features: { ...(this.timeouts.peerTextOnly ? {shell_tool:false,unified_exec:false,shell_snapshot:false} : {}), apps: false, plugins: false, hooks: false,
          memories: false, multi_agent: false, computer_use: false, code_mode: false } },
        cwd, model, ephemeral: true, sandbox: access, approvalPolicy: 'never',
      }, signal));
    } catch (error) {
      if (error instanceof z.ZodError) throw new OperationError('codex-unsupported');
      throw error;
    }
    const expectedSandbox = access === 'workspace-write' ? 'workspaceWrite' : 'readOnly';
    if (reply.cwd !== cwd || reply.sandbox.type !== expectedSandbox || (model && reply.model !== model) || this.closed) {
      throw new OperationError('conflict');
    }
    if (this.accountRevision && this.email !== await this.account(signal)) throw new OperationError('conflict');
    this.id = reply.thread.id;
    this.model = reply.model;
    this.instructionSources = reply.instructionSources;
    await this.checkTools(signal);
  }
  private async account(signal: AbortSignal) {
    let reply: unknown;
    try { reply = await this.wire.request('account/read', { refreshToken: false }, signal); }
    catch (error) {
      if (requiresLogin(error)) throw new OperationError('codex-sign-in-required');
      throw error;
    }
    const parsed = account.safeParse(reply);
    if (parsed.success) return parsed.data.account.email;
    // Never return account payloads or provider error strings to the UI.
    if (z.object({ account: z.null() }).safeParse(reply).success) throw new OperationError('codex-sign-in-required');
    throw new OperationError('codex-unsupported');
  }
  private async checkTools(signal: AbortSignal) {
    let inventory: { nextCursor?: string | null; data: { runtimeStatus: 'disabled'; toolsError?: null; tools: Record<string, unknown> }[] };
    try {
      inventory = z.object({ nextCursor: z.string().nullish(), data: z.array(z.object({
        runtimeStatus: z.literal('disabled'), toolsError: z.null().optional(), tools: z.record(z.string(), z.unknown()),
      })) }).parse(await this.wire.request('mcpServerStatus/list', { threadId: this.id, limit: 100 }, signal));
    } catch (error) {
      if (error instanceof z.ZodError) throw new OperationError('codex-unsupported');
      throw error;
    }
    if (inventory.nextCursor || inventory.data.some(server => Object.keys(server.tools).length)) throw new OperationError('conflict');
  }
  async validate() {
    const signal = AbortSignal.timeout(this.timeoutMs);
    try {
      await this.checkTools(signal);
      if (this.closed || await this.account(signal) !== this.email) throw new OperationError('conflict');
    } catch (error) {
      this.close();
      throw error;
    }
  }
  async send(text: string, signal: AbortSignal, beforeSend: () => void, onProgress?: (stage: Progress) => void,
    onUsage?: (usage: EngineUsage) => void, received?: () => void): Promise<Result> {
    if (this.closed || this.pending) throw new OperationError('conflict');
    signal.throwIfAborted();
    beforeSend();
    let stopping = false;
    let interruptDeadline: ReturnType<typeof setTimeout> | undefined;
    const pending: Pending = { commands: new Map(), answer: '', final: '', completion: completion(), progress(stage) {
      if (!stopping) { idle.refresh(); onProgress?.(stage); }
    } };
    this.pending = pending;
    const grace = this.timeouts.chatInterruptTimeoutMs ?? 10000;
    const interrupt = () => {
      if (!pending.id || this.pending !== pending || this.closed || this.finished.has(pending.id)) return;
      void this.wire.request('turn/interrupt', { threadId: this.id, turnId: pending.id }, AbortSignal.timeout(grace))
        .catch(() => {
          if (this.pending === pending && pending.id && !this.finished.has(pending.id)) this.close();
        });
    };
    const stop = () => {
      if (stopping || this.pending !== pending) return;
      stopping = true;
      interruptDeadline = setTimeout(() => {
        if (this.pending === pending && (!pending.id || !this.finished.has(pending.id))) this.close();
      }, grace);
      interrupt();
    };
    signal.addEventListener('abort', stop, { once: true });
    const idle = setTimeout(stop, this.timeoutMs);
    const deadline = setTimeout(stop, this.timeouts.chatMaxDurationMs ?? 1800000);
    try {
      const response = z.object({ turn }).parse(await this.wire.request('turn/start', {
        threadId: this.id, input: [{ type: 'text', text, text_elements: [] }],
      }, AbortSignal.timeout(this.timeoutMs)));
      if (!this.matchTurn(response.turn.id)) throw new OperationError('conflict');
      pending.id = response.turn.id;
      received?.();
      if (stopping) interrupt();
      else pending.progress('thinking');
      const result = await pending.completion.promise;
      this.finished.add(result.turnId);
      return result;
    } catch (error) { this.close(); throw error; }
    finally {
      clearTimeout(deadline); clearTimeout(idle); clearTimeout(interruptDeadline);
      signal.removeEventListener('abort', stop); this.pending = undefined;
      const usage = this.meter.finish(pending.id);
      if (usage) onUsage?.(usage);
    }
  }
  private exiting?: Promise<boolean>;
  waitForClose() {
    this.close();
    this.exiting ??= this.child.waitForExit(AbortSignal.timeout(this.timeouts.chatInterruptTimeoutMs ?? 10000))
      .catch(() => false).then(ok => {
        if (!ok) this.exiting = undefined;
        return ok;
      });
    return this.exiting;
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.pending?.completion.reject(new OperationError('unavailable'));
    try { this.wire.close(); } finally { this.child.terminate(); }
  }
}
