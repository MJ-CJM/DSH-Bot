/** macOS only. This probe never uses a personal Codex home, API key or public endpoint. */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { spawn, execFile } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, realpath } from 'node:fs/promises';
import { promisify } from 'node:util';
import { join, resolve, isAbsolute, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = process.cwd();
const home = resolve(root, '.dsh-dev');
const [, , mock, bin, tgz] = process.argv;
assert.equal(mock, '--mock-only');
assert.equal(process.platform, 'darwin');
assert.equal(process.env.DSH_HOME, home);
assert.equal(await realpath(home), home);
assert.ok(bin && isAbsolute(bin) && tgz);
const dir = await mkdtemp(join(home, 'codex-cli-'));
const local = (file) => import(pathToFileURL(join(root, file)).href);
const { auditArtifact } = await local('scripts/p34-artifact.mjs');
const artifact = await auditArtifact(root, resolve(tgz), dir);
const { openCodexThread } = await local('packages/dsh-bot/lib/host/external-dispatch/codex-thread.js');
const { JsonRpcLineTransport } = await local('packages/dsh-bot/lib/host/external-dispatch/wire.js');
const requests = [],
  errors = [],
  exits = [];
const server = createServer(async (req, res) => {
  try {
    assert.equal(req.socket.remoteAddress, '127.0.0.1');
    assert.equal(req.headers.authorization, undefined);
    assert.equal(req.method, 'POST');
    assert.equal(req.url, '/v1/responses');
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    assert.equal(body.tools?.length ?? 0, 0);
    const n = requests.length + 1;
    assert.equal(body.stream, true);
    assert.equal(body.model, 'gpt-6.1-sol');
    assert(n <= 2);
    assert(JSON.stringify(body.input).includes(`CHECK-${n}`));
    if (n === 2) assert(JSON.stringify(body.input).includes('LOCAL-1'));
    requests.push(n);
    const id = `resp_offline_${n}`;
    const message = {
      id: `msg_offline_${n}`,
      type: 'message',
      role: 'assistant',
      status: 'completed',
      phase: 'final_answer',
      content: [{ type: 'output_text', text: `LOCAL-${n}`, annotations: [] }],
    };
    const response = { id, object: 'response', created_at: Math.floor(Date.now() / 1000), model: body.model };
    let sequence_number = 0;
    const emit = (type, values) =>
      res.write(
        'event: ' +
          type +
          '\ndata: ' +
          JSON.stringify({ type, sequence_number: ++sequence_number, ...values }) +
          '\n\n',
      );
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'close',
    });
    emit('response.created', { response: { ...response, status: 'in_progress', output: [] } });
    emit('response.output_item.added', {
      output_index: 0,
      item: { ...message, status: 'in_progress', content: [] },
    });
    emit('response.output_text.delta', {
      output_index: 0,
      content_index: 0,
      item_id: message.id,
      delta: `LOCAL-${n}`,
    });
    emit('response.output_item.done', { output_index: 0, item: message });
    emit('response.completed', {
      response: {
        ...response,
        status: 'completed',
        output: [message],
        usage: { input_tokens: 6, output_tokens: 2, total_tokens: 8 },
      },
    });
    res.end();
  } catch (error) {
    errors.push(error.code ?? 'response');
    res.writeHead(400).end();
  }
});
const cwd = join(dir, 'project');
const codex = join(dir, 'codex');
for (const folder of [cwd, codex, 'user', 'tmp']) await mkdir(isAbsolute(folder) ? folder : join(dir, folder));
await mkdir(join(cwd, '.git'));
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const port = server.address().port;
// Only the HTTP fixture can be reached. Use fresh file-backed CLI state. Never
// load the system credential store or send logs, user settings, or model requests off-box.
const profile =
  '(version 1)(allow default)(deny network*)(allow network* (remote ip "localhost:' +
  port +
  '"))(allow network-bind (local ip "localhost:*"))(deny file-write*)(allow file-write* (subpath ' +
  JSON.stringify(dir) +
  ')(literal "/dev/null"))';
const settings = [
  'cli_auth_credentials_store = "file"',
  'mcp_oauth_credentials_store = "file"',
  'check_for_update_on_startup = false',
  'project_doc_max_bytes = 0',
  'web_search = "disabled"',
  'sandbox_mode = "read-only"',
  'model_provider = "fixture"',
  '[model_providers.fixture]',
  'name = "Fixture"',
  `base_url = "http://127.0.0.1:${port}/v1"`,
  'wire_api = "responses"',
  'requires_openai_auth = false',
  'request_max_retries = 0',
  'stream_max_retries = 0',
  '[analytics]',
  'enabled = false',
  '[features]',
  'plugins = false',
  'hooks = false',
  'apps = false',
  '',
];
const env = {
  HOME: join(dir, 'user'),
  USER: 'synthetic',
  CODEX_HOME: codex,
  TMPDIR: `${join(dir, 'tmp')}/`,
  NO_PROXY: '127.0.0.1,localhost',
  no_proxy: '127.0.0.1,localhost',
  RUST_LOG: 'warn',
  PATH: [dirname(process.execPath), '/usr/bin', '/bin'].join(':'),
  DSH_HOME: home,
};
const sandbox = '/usr/bin/sandbox-exec';
const prefix = ['-p', profile, bin];
const params = ['-c', 'model="gpt-6.1-sol"', '-c', 'model_reasoning_effort="high"'];
const live = new Set();
let wire;
const subprocess = {
  spawn({ argv }) {
    assert.deepEqual(argv, [bin, 'app-server', '--stdio']);
    const child = spawn(sandbox, [...prefix, ...params, ...argv.slice(1)], {
      cwd,
      env,
      detached: true,
      stdio: 'pipe',
    });
    live.add(child);
    child.stderr.resume();
    const done = once(child, 'close').then(([code, signal]) => {
      exits.push({ code, signal });
      live.delete(child);
      return code === 0 && !signal;
    });
    return {
      done,
      stdout: child.stdout,
      stdin: child.stdin,
      stderr: child.stderr,
      terminate: () => child.stdin.end(),
      waitForExit: (signal) => Promise.race([done, once(signal, 'abort').then(() => false)]),
    };
  },
};
try {
  await writeFile(join(codex, 'config.toml'), settings.join('\n'), { flag: 'wx' });
  const version = (
    await promisify(execFile)(sandbox, [...prefix, '--version'], { cwd, env, timeout: 8000 })
  ).stdout.trim();
  assert.match(version, /^codex-cli \d+\.\d+\.\d+/);
  const program = { file: bin, valid: () => true };
  await assert.rejects(
    () => openCodexThread(program, subprocess, cwd, undefined, 15000),
    (error) => error.code === 'dsh-bot/codex-sign-in-required',
  );
  assert.equal(requests.length, 0);
  assert.deepEqual(errors, []);
  assert.equal(live.size, 0);
  // A different, unauthenticated CLI process exercises the public protocol against the
  // local provider directly. Never inject an account or override the plugin's login gate.
  const child = subprocess.spawn({ argv: [bin, 'app-server', '--stdio'] });
  wire = new JsonRpcLineTransport(child.stdout, child.stdin);
  const rpc = (method, args) => wire.request(method, args, AbortSignal.timeout(45000));
  const messages = [],
    completions = [];
  wire.onRequest(async (method) => {
    errors.push(method);
    throw Error('No tool requests expected');
  });
  wire.onNotification((method, data) => {
    if (method === 'item/completed' && data.item.type === 'agentMessage') messages.push(data.item.text);
    if (method === 'turn/completed') completions.push(data.turn);
    if (method === 'error') errors.push('cli');
  });
  wire.start();
  await rpc('initialize', { clientInfo: { name: 'dsh_bot', version: '1' } });
  wire.notify('initialized');
  assert.equal((await rpc('account/read', { refreshToken: false })).account, null);
  const { config } = await rpc('config/read', { cwd, includeLayers: false });
  assert.equal(config.model_providers?.fixture?.base_url, `http://127.0.0.1:${port}/v1`);
  assert.equal(config.model_provider, 'fixture');
  const mcp_servers = Object.fromEntries(
    Object.keys(config.mcp_servers ?? {}).map((k) => [k, { enabled: false }]),
  );
  const reply = await rpc('thread/start', {
    cwd,
    model: 'gpt-6.1-sol',
    ephemeral: true,
    sandbox: 'read-only',
    approvalPolicy: 'never',
    config: {
      mcp_servers,
      web_search: 'disabled',
      sandbox_workspace_write: {
        writable_roots: [],
        network_access: false,
        exclude_tmpdir_env_var: true,
        exclude_slash_tmp: true,
      },
      features: {
        shell_tool: false,
        unified_exec: false,
        shell_snapshot: false,
        apps: false,
        plugins: false,
        hooks: false,
        memories: false,
        multi_agent: false,
        computer_use: false,
        code_mode: false,
      },
    },
  });
  const threadId = reply.thread.id;
  assert.equal(reply.thread.ephemeral, true);
  assert.equal(reply.cwd, cwd);
  assert.equal(reply.modelProvider, 'fixture');
  assert.equal(reply.approvalPolicy, 'never');
  assert.deepEqual(reply.sandbox, { type: 'readOnly', networkAccess: false });
  const inventory = await rpc('mcpServerStatus/list', { threadId, limit: 100 });
  assert(
    !inventory.nextCursor &&
      inventory.data.every(
        (entry) => entry.runtimeStatus === 'disabled' && Object.keys(entry.tools).length === 0,
      ),
  );
  for (const n of [1, 2]) {
    const { turn } = await rpc('turn/start', {
      threadId,
      input: [{ type: 'text', text: `CHECK-${n}`, text_elements: [] }],
    });
    const deadline = Date.now() + 25000;
    while (completions.length < n && !errors.length && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 25));
    assert.deepEqual(errors, []);
    assert.equal(completions[n - 1]?.id, turn.id);
    assert.equal(completions[n - 1]?.status, 'completed');
    assert.equal(messages[n - 1], `LOCAL-${n}`);
  }
  assert.deepEqual(requests, [1, 2]);
  wire.close();
  child.terminate();
  assert(await child.waitForExit(AbortSignal.timeout(10000)));
  assert.equal(live.size, 0);
  assert.deepEqual(exits, [
    { code: 0, signal: null },
    { code: 0, signal: null },
  ]);
  assert.deepEqual(messages, ['LOCAL-1', 'LOCAL-2']);
  assert.deepEqual(errors, []);
  const report = {
    artifact: artifact.version,
    sha256: artifact.sha256,
    version,
    signedIn: false,
    rejectedUnsignedBinding: true,
    remoteProvider: false,
    provider: '127.0.0.1',
    apiKey: false,
    actualCliTurns: requests.length,
    sameEphemeralThread: true,
    sandbox: reply.sandbox,
    exits,
    errors,
  };
  await writeFile(join(dir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log(dir);
  console.log(JSON.stringify(report));
} finally {
  if (live.size) wire?.close();
  for (const child of live) {
    if (child.pid && child.exitCode === null && !child.signalCode) {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        /* already closed */
      }
    }
  }
  server.close();
  server.closeAllConnections();
  await once(server, 'close');
}
