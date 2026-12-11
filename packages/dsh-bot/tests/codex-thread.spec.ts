import { PassThrough } from 'node:stream';
import type { SubprocessHandle } from '@deepseek-ai/dsh-subprocess';
import { describe, expect, it, vi } from 'vitest';
import { CodexThread } from '../src/host/external-dispatch/codex-thread.js';

const projectPolicy = { type: 'workspaceWrite', writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: true, excludeSlashTmp: true };
function fixture(sandbox: object = { type: 'readOnly', networkAccess: false }, cwd = '/project') {
  const id = '9117a193-a63e-49b3-ba82-60c462adde09';
  let notify!: (method: string, params: Record<string, unknown>) => void;
  let ask!: (method: string, params: Record<string, unknown>) => Promise<unknown>;
  let email = 'first@example.invalid';
  let tools: unknown[] = [];
  const calls: string[] = [];
  const params = new Map<string, object>();
  const wire = {
    start() {}, close() {}, notify() {},
    onRequest(handler: typeof ask) { ask = handler; }, onNotification(handler: typeof notify) { notify = handler; },
    async request(method: string, requestParams: object) {
      calls.push(method);
      params.set(method, requestParams);
      if (method === 'account/read') return { account: { type: 'chatgpt', email } };
      if (method === 'config/read') return { config: {} };
      if (method === 'mcpServerStatus/list') return { data: tools };
      if (method === 'thread/start') return { cwd, model: 'test', modelProvider: 'openai', approvalPolicy: 'never',
        sandbox, thread: { id, ephemeral: true } };
      if (method === 'turn/start') return { turn: { id: 'round', status: 'inProgress' } };
      return {};
    },
  };
  const child = { stdout: new PassThrough(), done: new Promise(() => {}), terminate: vi.fn() };
  const session = new CodexThread(child as unknown as SubprocessHandle, wire, 5000);
  return { session, calls, params, child, id, ask: (method: string, data: Record<string, unknown>) => ask(method, data),
    notify: (method: string, data: Record<string, unknown>) => notify(method, data), account: () => { email = 'other@example.invalid'; },
    enableTool: () => { tools = [{ runtimeStatus: 'connected', tools: { send: {} } }]; } };
}
describe('live Codex thread', () => {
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
