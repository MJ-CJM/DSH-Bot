import { PassThrough } from 'node:stream';
import type { SubprocessHandle } from '@deepseek-ai/dsh-subprocess';
import { describe, expect, it, vi } from 'vitest';
import { CodexThread } from '../src/host/external-dispatch/codex-thread.js';

const projectPolicy = { type: 'workspaceWrite', writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: true, excludeSlashTmp: true };
function fixture(sandbox: object = { type: 'readOnly', networkAccess: false }, cwd = '/project',
  timing: { chatMaxDurationMs?: number; chatInterruptTimeoutMs?: number } = {}) {
  const id = '9117a193-a63e-49b3-ba82-60c462adde09';
  let notify!: (method: string, params: Record<string, unknown>) => void;
  let ask!: (method: string, params: Record<string, unknown>) => Promise<unknown>;
  let email: string | undefined = 'first@example.invalid';
  let tools: unknown[] = [];
  const calls: string[] = [];
  const params = new Map<string, object>();
  const wire = {
    start() {}, close() {}, notify() {},
    onRequest(handler: typeof ask) { ask = handler; }, onNotification(handler: typeof notify) { notify = handler; },
    async request(method: string, requestParams: object): Promise<unknown> {
      calls.push(method);
      params.set(method, requestParams);
      if (method === 'account/read') return { account: email ? { type: 'chatgpt', email } : null };
      if (method === 'config/read') return { config: {} };
      if (method === 'mcpServerStatus/list') return { data: tools };
      if (method === 'thread/start') return { cwd, model: 'test', modelProvider: 'openai', approvalPolicy: 'never',
        sandbox, thread: { id, ephemeral: true } };
      if (method === 'turn/start') return { turn: { id: 'round', status: 'inProgress' } };
      return {};
    },
  };
  const child = { stdout: new PassThrough(), done: new Promise(() => {}), waitForExit: vi.fn(async () => true), terminate: vi.fn() };
  const session = new CodexThread(child as unknown as SubprocessHandle, wire, 5000, timing);
  return { session, wire, calls, params, child, id, ask: (method: string, data: Record<string, unknown>) => ask(method, data),
    notify: (method: string, data: Record<string, unknown>) => notify(method, data), account: () => { email = 'other@example.invalid'; },
    logout: () => { email = undefined; },
    enableTool: () => { tools = [{ runtimeStatus: 'connected', tools: { send: {} } }]; } };
}
describe('live Codex thread', () => {
  it('binds bounded command metadata to confirmed turns without retaining input, output or unrelated events', async () => {
    const f = fixture();
    try {
      await f.session.open('/project', 'test');
      const response = f.session.send('exit code 0', new AbortController().signal, () => {});
      await Promise.resolve();
      const base = { threadId: f.id, turnId: 'round' };
      const item = { type: 'commandExecution', id: 'x', command: 'private input', aggregatedOutput: 'secret',
        cwd: 'private path', status: 'failed', exitCode: 2 };
      f.notify('item/completed', { ...base, threadId: 'other', item: { ...item, id: 'other' } });
      f.notify('item/completed', { ...base, turnId: 'old', item: { ...item, id: 'old' } });
      f.notify('item/completed', { ...base, item: { ...item, exitCode: '0', id: 'invalid' } });
      f.notify('item/completed', { ...base, item });
      f.notify('item/completed', { ...base, item: { ...item, exitCode: 0 } });
      f.notify('item/completed', { ...base, item: { ...item, id: 'y', status: 'declined', exitCode: null } });
      for (let i = 0; i < 17; i++)
        f.notify('item/completed', { ...base, item: { ...item, id: String(i), status: 'completed', exitCode: 0 } });
      f.notify('turn/completed', { threadId: f.id, turn: { id: 'round', status: 'completed' } });
      const result = await response;
      expect(result.state).toBe('completed');
      expect(result.commandReceipt).toEqual({ truncated: true, entries: [
        { sequence: 1, status: 'failed', exitCode: 2 }, { sequence: 2, status: 'declined' },
        ...Array.from({ length: 14 }, (_, i) => ({ sequence: i + 3, status: 'completed', exitCode: 0 })),
      ] });
      expect(JSON.stringify(result)).not.toMatch(/private|secret|other|invalid/);
    } finally { f.session.close(); }
  });
  it('rechecks startup account notices and retires a live binding on account changes',async()=>{
    const f=fixture();
    const request=f.wire.request.bind(f.wire);
    f.wire.request=async(method,params)=>{
      if(method==='thread/start')f.notify('account/updated',{});
      return request(method,params);
    };
    await f.session.open('/project','test');
    expect(f.calls.filter(c=>c==='account/read')).toHaveLength(2);
    f.notify('account/updated',{});
    expect(f.session.closed).toBe(true);
  });
  it('rejects incomplete MCP inventories even when the server claims to be disabled',async()=>{
    const f=fixture();
    const request=f.wire.request.bind(f.wire);
    f.wire.request=async(method,params)=>method==='mcpServerStatus/list'?
      {data:[{runtimeStatus:'disabled',tools:{},toolsError:'failed'}]}:request(method,params);
    try {await expect(f.session.open('/project','test')).rejects.toThrow();}
    finally {f.session.close();}
  });
  it('reports a signed-out account distinctly, including loss of the account after binding', async () => {
    const first = fixture(), second = fixture();
    try {
      first.logout();
      await expect(first.session.open('/project', 'test')).rejects.toMatchObject({ code: 'dsh-bot/codex-sign-in-required' });
      expect(first.calls).not.toContain('thread/start');
      await second.session.open('/project', 'test');
      second.logout();
      await expect(second.session.validate()).rejects.toMatchObject({ code: 'dsh-bot/codex-sign-in-required' });
      expect(second.child.terminate).toHaveBeenCalledOnce();
      expect(second.calls).not.toContain('turn/start');
    } finally { first.session.close(); second.session.close(); }
  });
  it.each(['startup', 'shutdown'] as const)('classifies %s cancellation by the signal that ended the Codex handshake', async cause => {
    const f = fixture();
    const timeout = new AbortController(), shutdown = new AbortController();
    const clock = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(timeout.signal);
    const request = f.wire.request.bind(f.wire);
    const rejection = new DOMException('slow', 'TimeoutError');
    f.wire.request = async (method, params, signal?: AbortSignal) => {
      if (method === 'thread/start') {
        (cause === 'startup' ? timeout : shutdown).abort(rejection);
        signal?.throwIfAborted();
      }
      return request(method, params);
    };
    try {
      const attempt = f.session.open('/project', 'test', 'read-only', shutdown.signal);
      if (cause === 'startup') await expect(attempt).rejects.toMatchObject({ code: 'dsh-bot/codex-start-timeout' });
      else await expect(attempt).rejects.toBe(rejection);
      expect(f.calls).not.toContain('turn/start');
      expect(f.calls).not.toContain('mcpServerStatus/list');
    } finally {
      clock.mockRestore();
      await f.session.waitForClose();
      expect(f.child.terminate).toHaveBeenCalledTimes(1);
    }
  });
  it('counts only matching progress, interrupts idle work once and waits for a terminal receipt', async () => {
    vi.useFakeTimers();
    const f = fixture();
    try {
      await f.session.open('/project', 'test');
      const progress = vi.fn();
      const turn = f.session.send('test', new AbortController().signal, () => {}, progress);
      await vi.advanceTimersByTimeAsync(4000);
      f.notify('item/started', { threadId: f.id, turnId: 'round', item: { type: 'fileChange', path: 'private' } });
      expect(progress.mock.calls).toEqual([['thinking'], ['editing']]);
      await vi.advanceTimersByTimeAsync(4000);
      expect(f.calls).not.toContain('turn/interrupt');
      f.notify('item/commandExecution/outputDelta', { threadId: f.id, turnId: 'old', delta: 'secret' });
      await vi.advanceTimersByTimeAsync(1100);
      expect(f.calls.filter(name => name === 'turn/interrupt')).toHaveLength(1);
      expect(f.child.terminate).not.toHaveBeenCalled();
      f.notify('turn/completed', { threadId: f.id, turn: { id: 'round', status: 'interrupted' } });
      expect(await turn).toMatchObject({ state: 'stopped', output: '' });
    } finally { f.session.close(); vi.useRealTimers(); }
  });
  it('bounds an active turn and closes an unacknowledged interrupt without faking success', async () => {
    vi.useFakeTimers();
    const f = fixture(undefined, '/project', { chatMaxDurationMs: 6000, chatInterruptTimeoutMs: 1000 });
    try {
      await f.session.open('/project', 'test');
      const turn = f.session.send('test', new AbortController().signal, () => {});
      const rejected = expect(turn).rejects.toThrow('unavailable');
      await vi.advanceTimersByTimeAsync(4000);
      f.notify('item/commandExecution/outputDelta', { threadId: f.id, turnId: 'round', delta: 'private' });
      await vi.advanceTimersByTimeAsync(2000);
      expect(f.calls).toContain('turn/interrupt');
      expect(f.child.terminate).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1000);
      await rejected;
      expect(f.child.terminate).toHaveBeenCalledOnce();
    } finally { f.session.close(); vi.useRealTimers(); }
  });
  it('checks the approved project, disables additional roots and keeps write scope on its live thread', async () => {
    const f = fixture(projectPolicy);
    await f.session.open('/project', 'test', 'workspace-write');
    expect(f.params.get('thread/start')).toMatchObject({ cwd: '/project', approvalPolicy: 'never', ephemeral: true,
      sandbox: 'workspace-write', config: { sandbox_workspace_write: {
        writable_roots: [], network_access: false, exclude_tmpdir_env_var: true, exclude_slash_tmp: true,
      } } });
    await f.session.validate();
    f.session.close();
  });
  it.each([
    ['extra root', { ...projectPolicy, writableRoots: ['/another'] }],
    ['network', { ...projectPolicy, networkAccess: true }],
    ['temporary directory', { ...projectPolicy, excludeTmpdirEnvVar: false }],
    ['/tmp', { ...projectPolicy, excludeSlashTmp: false }],
    ['read-only response', { type: 'readOnly', networkAccess: false }],
    ['full access', { type: 'dangerFullAccess' }],
  ] as const)('rejects a workspace handshake with %s before the first turn', async (_reason, sandbox) => {
    const f = fixture(sandbox);
    await expect(f.session.open('/project', 'test', 'workspace-write')).rejects.toThrow();
    expect(f.calls).not.toContain('turn/start');
    f.session.close();
  });
  it('rejects write mode for a read-only request and a substituted working directory', async () => {
    const elevated = fixture(projectPolicy);
    await expect(elevated.session.open('/project', 'test')).rejects.toThrow();
    elevated.session.close();
    const wrongDirectory = fixture(projectPolicy, '/different');
    await expect(wrongDirectory.session.open('/project', 'test', 'workspace-write')).rejects.toThrow();
    expect(wrongDirectory.calls).not.toContain('turn/start');
    wrongDirectory.session.close();
  });
  it('reports the confirmed provider error code without echoing its private HTTP message', async () => {
    const f = fixture(); await f.session.open('/project', 'test');
    const result = f.session.send('private prompt', new AbortController().signal, () => {});
    await Promise.resolve();
    f.notify('turn/completed', { threadId: f.id, turn: { id: 'round', status: 'failed', error: {
      message: 'Exceeded retry limit; last status: 429 Too Many Requests. private prompt, token=secret',
      codexErrorInfo: { responseTooManyFailedAttempts: { httpStatusCode: null } },
    } } });
    expect(await result).toEqual({state:'failed', output:'Codex · responseTooManyFailedAttempts · HTTP 429 Too Many Requests', turnId:'round'});
    f.session.close();
  });
  it('declines product permissions for this turn, rejects stale requests, and waits for the matching terminal after interrupt', async () => {
    const f = fixture();
    await f.session.open('/project', 'test');
    const controller = new AbortController();
    const result = f.session.send('test', controller.signal, () => {});
    await Promise.resolve();
    const operation = { threadId: f.id, turnId: 'round', itemId: 'tool' };
    expect(await f.ask('item/commandExecution/requestApproval', operation)).toEqual({ decision: 'decline' });
    expect(await f.ask('item/fileChange/requestApproval', operation)).toEqual({ decision: 'decline' });
    expect(await f.ask('item/permissions/requestApproval', operation)).toEqual({permissions:{}, scope:'turn'});
    await expect(f.ask('item/fileChange/requestApproval', { ...operation, turnId: 'other' })).rejects.toThrow();
    controller.abort();
    expect(f.calls.filter(method => method === 'turn/interrupt')).toHaveLength(1);
    f.notify('turn/completed', {threadId:'another', turn:{id:'round',status:'completed'}});
    f.notify('turn/completed', {threadId:f.id, turn:{id:'round',status:'interrupted'}});
    expect((await result).state).toBe('stopped');
    await expect(f.ask('item/commandExecution/requestApproval', operation)).rejects.toThrow();
    f.session.close();
  });
  it('rejects changed connections and an active external tool before sending any text', async () => {
    const f = fixture(); await f.session.open('/project','test'); f.account();
    await expect(f.session.validate()).rejects.toThrow();
    expect(f.child.terminate).toHaveBeenCalledTimes(1);
    const other = fixture(); other.enableTool();
    await expect(other.session.open('/project','test')).rejects.toThrow();
    expect([...f.calls, ...other.calls]).not.toContain('turn/start');
    other.session.close();
  });
  it('a disconnect rejects an outstanding turn and never retries it', async () => {
    const f = fixture(); await f.session.open('/project','test');
    const result = f.session.send('only once',new AbortController().signal,()=>{});
    await Promise.resolve(); f.child.stdout.emit('end');
    await expect(result).rejects.toThrow();
    expect(f.calls.filter(method=>method==='turn/start')).toHaveLength(1);
  });
});

it('shares exit observation and allows retry after an unconfirmed termination', async () => {
  const f = fixture();
  f.child.waitForExit.mockResolvedValueOnce(false);
  expect(await Promise.all([f.session.waitForClose(), f.session.waitForClose()])).toEqual([false, false]);
  expect(await f.session.waitForClose()).toBe(true);
  expect(f.child.terminate).toHaveBeenCalledOnce();
  expect(f.child.waitForExit).toHaveBeenCalledTimes(2);
});

it('does not tear down the next turn on a late interrupt rejection', async () => {
  const f = fixture();
  await f.session.open('/project', 'test');
  const original = f.wire.request.bind(f.wire);
  let late!: () => void, i = 0;
  vi.spyOn(f.wire, 'request').mockImplementation(async (method, params) => {
    if (method === 'turn/interrupt') return new Promise<never>((_, reject) => { late = () => reject(new Error('late')); });
    if (method === 'turn/start') return { turn: { id: String(++i), status: 'inProgress' } };
    return original(method, params);
  });
  const controller = new AbortController();
  const a = f.session.send('a', controller.signal, () => {});
  await Promise.resolve();
  controller.abort();
  await vi.waitFor(() => expect(late).toBeDefined());
  f.notify('turn/completed', { threadId: f.id, turn: { id: '1', status: 'interrupted' } });
  expect((await a).state).toBe('stopped');
  const b = f.session.send('b', new AbortController().signal, () => {});
  late();
  await new Promise(resolve => setTimeout(resolve, 1));
  expect(f.session.closed).toBe(false);
  f.notify('item/completed', { threadId: f.id, turnId:'2', item:{ type:'agentMessage', text:'ok' } });
  f.notify('turn/completed', { threadId: f.id, turn: { id:'2', status:'completed' } });
  expect((await b).output).toBe('ok');
  f.session.close();
});

describe('Codex metering', () => {
  const tokens = (n: number) => ({ inputTokens: 80 * n, cachedInputTokens: 30 * n,
    cacheWriteInputTokens: 5 * n, outputTokens: 20 * n, reasoningOutputTokens: 4 * n, totalTokens: 100 * n });
  it('attributes only the confirmed turn, even before acknowledgment or during interrupt', async () => {
    const f = fixture();
    try {
      await f.session.open('/project', 'test');
      const report = vi.fn();
      const result = f.session.send('test', new AbortController().signal, () => {}, undefined, report);
      const send = (turnId: string, n: number, threadId = f.id) =>
        f.notify('thread/tokenUsage/updated', { threadId, turnId,
          tokenUsage: { total: tokens(n), last: tokens(1), modelContextWindow: 8000 } });
      send('foreign', 8); send('round', 7, 'other'); send('round', 2); send('round', 2); send('round', 1);
      await Promise.resolve();
      f.notify('turn/completed', { threadId: f.id, turn: { id: 'round', status: 'interrupted' } });
      await expect(result).resolves.toMatchObject({ state: 'stopped' });
      expect(report).toHaveBeenCalledExactlyOnceWith({ uncachedInputTokens: 90, cacheReadTokens: 60,
        cacheWriteTokens: 10, outputTokens: 40, reasoningTokens: 8, totalTokens: 200, contextUsed: 100, contextWindow: 8000 });
      expect(f.calls).not.toContain('account/rateLimits/read');
    } finally { f.session.close(); }
  });
  it('counts only deltas and never bills a missing turn to a later question', async () => {
    const { UsageMeter } = await import('../src/host/external-dispatch/usage.js');
    const meter = new UsageMeter();
    const read = (n: number) => {
      meter.observe('turn', { total: tokens(n), last: tokens(1) });
      return meter.finish('turn');
    };
    expect(read(2)?.totalTokens).toBe(200);
    expect(read(5)?.totalTokens).toBe(300);
    meter.observe('turn', { total: { ...tokens(6), cachedInputTokens: -1 }, last: tokens(1) });
    expect(meter.finish('turn')).toBeUndefined();
    expect(read(8)).toBeUndefined();
    expect(read(9)?.totalTokens).toBe(100);
  });
  it('isolates rate limits from account data and refuses a switched account', async () => {
    const f = fixture();
    try {
      await f.session.open('/project', 'test');
      const original = f.wire.request;
      f.wire.request = async (method, params) => method === 'account/rateLimits/read'
        ? { rateLimits: { primary: { usedPercent: 41, ignored: 'secret' }, email: 'private' } }
        : original(method, params);
      expect(await f.session.readLimits()).toEqual({ primary: { usedPercent: 41 } });
      f.account();
      await expect(f.session.readLimits()).rejects.toThrow('conflict');
    } finally { f.session.close(); }
  });
});
