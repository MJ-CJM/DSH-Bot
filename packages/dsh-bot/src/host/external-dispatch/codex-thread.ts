import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { STATUS_CODES } from 'node:http';
import { dirname, join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { z } from 'zod';
import type { SubprocessHandle, SubprocessRuntime } from '@deepseek-ai/dsh-subprocess';
import type { DispatchAccess } from '../../shared/external-dispatch.js';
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
type Result = { state: 'completed' | 'stopped' | 'failed'; output: string; turnId: string };
function completion() {
  let resolve!: (value: Result) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<Result>((yes, no) => { resolve = yes; reject = no; });
  void promise.catch(() => {});
  return { promise, resolve, reject };
}
interface Pending {
  id?: string;
  observed?: string;
  answer: string;
  final: string;
  completion: ReturnType<typeof completion>;
}

/** Opens only from the already verified DSH Codex package and its own pinned dependencies. */
export async function openCodexThread(entry: string, subprocess: SubprocessRuntime, cwd: string, model: string | undefined,
  timeoutMs: number, access: DispatchAccess = 'read-only') {
  const require = createRequire(entry);
  const manifestPath = require.resolve('@openai/codex/package.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  if (manifest.version !== '0.153.4' || manifest.bin?.codex !== 'bin/codex.js') throw new OperationError('unavailable');
  const { JsonRpcLineTransport } = require('@deepseek-ai/dsh-sdk-protocol') as {
    JsonRpcLineTransport: new (input: Readable, output: Writable) => Wire;
  };
  const child = subprocess.spawn({ argv: [process.execPath, join(dirname(manifestPath), manifest.bin.codex), 'app-server', '--stdio'],
    cwd, stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' }, graceMs: 1500 });
  try {
    child.stderr?.resume();
    const session = new CodexThread(child, new JsonRpcLineTransport(need(child.stdout), need(child.stdin)), timeoutMs);
    await session.open(cwd, model, access);
    return session;
  } catch (error) { child.terminate(); throw error; }
}

/** One local Bot binding owns one live ephemeral thread. Its ID cannot be supplied by a Remote caller. */
export class CodexThread {
  id = '';
  email = '';
  model = '';
  instructionSources: string[] = [];
  closed = false;
  private pending?: Pending;
  constructor(private child: SubprocessHandle, private wire: Wire, private timeoutMs: number) {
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
      if (method === 'account/updated' && this.email) { this.close(); return; }
      const pending = this.pending;
      if (!pending || params.threadId !== this.id) return;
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
        const state = value.data.status === 'completed' ? 'completed' : value.data.status === 'interrupted' ? 'stopped' : 'failed';
        const answer = pending.final || pending.answer;
        const diagnostic = state === 'failed' ? failureDescription(value.data.error) : '';
        pending.completion.resolve({ state, output: [answer, diagnostic].filter(Boolean).join('\n\n'), turnId: value.data.id });
      }
    });
    wire.start();
  }
  private matchTurn(id: unknown) {
    const pending = this.pending;
    if (!pending || typeof id !== 'string' || !id || (pending.id && pending.id !== id) || (pending.observed && pending.observed !== id)) return false;
    pending.observed = id;
    return true;
  }
  async open(cwd: string, model?: string, access: DispatchAccess = 'read-only') {
    const signal = AbortSignal.timeout(this.timeoutMs);
    await this.wire.request('initialize', { clientInfo: { name: 'dsh_bot', version: '1' } }, signal);
    this.wire.notify('initialized');
    this.email = await this.account(signal);
    const settings = z.object({ config: z.object({ mcp_servers: z.record(z.string(), z.unknown()).nullish() }) })
      .parse(await this.wire.request('config/read', { cwd, includeLayers: false }, signal));
    const mcp = Object.fromEntries(Object.keys(settings.config.mcp_servers ?? {}).map(name => [name, { enabled: false }]));
    const reply = started.parse(await this.wire.request('thread/start', {
      config: { mcp_servers: mcp, web_search: 'disabled',
        sandbox_workspace_write: { writable_roots: [], network_access: false, exclude_tmpdir_env_var: true, exclude_slash_tmp: true },
        features: { apps: false, plugins: false, hooks: false,
        memories: false, multi_agent: false, computer_use: false, code_mode: false } },
      cwd, model, ephemeral: true, sandbox: access, approvalPolicy: 'never',
    }, signal));
    const expectedSandbox = access === 'workspace-write' ? 'workspaceWrite' : 'readOnly';
    if (reply.cwd !== cwd || reply.sandbox.type !== expectedSandbox || (model && reply.model !== model) || this.closed) {
      throw new OperationError('conflict');
    }
    this.id = reply.thread.id;
    this.model = reply.model;
    this.instructionSources = reply.instructionSources;
    await this.checkTools(signal);
  }
  private async account(signal: AbortSignal) {
    return account.parse(await this.wire.request('account/read', { refreshToken: false }, signal)).account.email;
  }
  private async checkTools(signal: AbortSignal) {
    const inventory = z.object({ nextCursor: z.string().nullish(), data: z.array(z.object({
      runtimeStatus: z.literal('disabled'), tools: z.record(z.string(), z.unknown()),
    })) }).parse(await this.wire.request('mcpServerStatus/list', { threadId: this.id, limit: 100 }, signal));
    if (inventory.nextCursor || inventory.data.some(server => Object.keys(server.tools).length)) throw new OperationError('conflict');
  }
  async validate() {
    const signal = AbortSignal.timeout(this.timeoutMs);
    await this.checkTools(signal);
    if (this.closed || await this.account(signal) !== this.email) {
      this.close();
      throw new OperationError('conflict');
    }
  }
  async send(text: string, signal: AbortSignal, beforeSend: () => void): Promise<Result> {
    if (this.closed || this.pending) throw new OperationError('conflict');
    signal.throwIfAborted();
    beforeSend();
    const pending: Pending = { answer: '', final: '', completion: completion() };
    this.pending = pending;
    const stop = () => {
      if (!pending.id || this.pending !== pending) return;
      void this.wire.request('turn/interrupt', { threadId: this.id, turnId: pending.id }, AbortSignal.timeout(this.timeoutMs))
        .catch(() => this.close());
    };
    signal.addEventListener('abort', stop, { once: true });
    const deadline = setTimeout(() => this.close(), this.timeoutMs);
    try {
      const response = z.object({ turn }).parse(await this.wire.request('turn/start', {
        threadId: this.id, input: [{ type: 'text', text, text_elements: [] }],
      }, AbortSignal.timeout(this.timeoutMs)));
      if (!this.matchTurn(response.turn.id)) throw new OperationError('conflict');
      pending.id = response.turn.id;
      if (signal.aborted) stop();
      return await pending.completion.promise;
    } catch (error) { this.close(); throw error; }
    finally { clearTimeout(deadline); signal.removeEventListener('abort', stop); this.pending = undefined; }
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.pending?.completion.reject(new OperationError('unavailable'));
    this.wire.close();
    this.child.terminate();
  }
}
