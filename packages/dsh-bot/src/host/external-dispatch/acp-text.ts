import { completionUsage } from './agent-usage.js';
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { ProfileError, type LiveProfile } from './acp-profile.js';

// 0.29.8 exposes deferred tools after disabling its eager tools. Also verify every
// model request at the network boundary. A new CLI build requires a separate review.
const deny = [
  'ask_user_question',
  'edit',
  'enter_plan_mode',
  'exit_plan_mode',
  'glob',
  'grep_search',
  'read_file',
  'run_shell_command',
  'skill',
  'tool_call',
  'tool_search',
  'write_file',
  'agent',
  'cron_create',
  'cron_delete',
  'cron_list',
  'enter_worktree',
  'exit_worktree',
  'get_goal',
  'list_agents',
  'loop_wakeup',
  'read_mcp_resource',
  'record_artifact',
  'report_findings',
  'send_message',
  'task_stop',
  'update_goal',
  'web_fetch',
];
const text = z.union([z.string(), z.array(z.object({ type: z.literal('text'), text: z.string() }))]);
const chat = z.object({
  model: z.string(),
  messages: z
    .array(
      z.object({
        role: z.enum(['system', 'user', 'assistant', 'developer']),
        content: text,
        tool_calls: z.array(z.never()).max(0).optional(),
      }),
    )
    .min(1),
  tools: z.array(z.unknown()).optional(),
  stream: z.boolean().optional(),
});
const response = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({
          content: z.string().min(1).max(1048576),
          tool_calls: z.never().optional(),
          function_call: z.never().optional(),
        }),
        finish_reason: z.literal('stop'),
      }),
    )
    .length(1),
});
type Permit = { usage?: ReturnType<typeof completionUsage>; text: string; controller: AbortController; consumed: boolean; completed: boolean };
export type TextGate = Awaited<ReturnType<typeof openTextGate>>;

// The verified program receives only a session-local bearer and one loopback port.
// Never pass CLI headers, paths, provider keys, arbitrary parameters or tool calls through.
export async function openTextGate(
  profile: LiveProfile,
  model: string,
  stage: { argv: string[]; env: NodeJS.ProcessEnv },
) {
  if (
    !profile.models.includes(model) ||
    !profile.valid() ||
    stage.argv[0] !== '/usr/bin/sandbox-exec' ||
    stage.argv[1] !== '-p' ||
    !stage.env.HOME
  )
    throw new ProfileError('changed');
  const goose = profile.product === 'goose';
  // Rebuild context from authorized, completed text. Never forward CLI system data,
  // tool definitions, local metadata, title requests or extra client-supplied history.
  const history: { role: string; content: string }[] = [];
  const nonce = randomUUID();
  let permit: Permit | undefined;
  let error: ProfileError | undefined;
  let closing = false;
  const serve = async (req: IncomingMessage, res: ServerResponse) => {
    const grant = permit;
    if (closing || req.headers.authorization !== 'Bearer ' + nonce) {
      res.writeHead(403).end();
      return;
    }
    if (goose && req.method === 'GET' && req.url === '/v1/models') {
      res
        .writeHead(200, { 'content-type': 'application/json' })
        .end(
          JSON.stringify({
            object: 'list',
            data: profile.models.map((id) => ({ id, object: 'model', created: 0, owned_by: 'profile' })),
          }),
        );
      return;
    }
    if (!grant || grant.consumed || req.method !== 'POST' || req.url !== '/v1/chat/completions') {
      res.writeHead(403).end();
      return;
    }
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const part of req) {
      bytes += part.length;
      if (bytes > 4 * 1024 * 1024) throw new ProfileError('capability');
      chunks.push(part);
    }
    const parsed = chat.safeParse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    if (!parsed.success) throw new ProfileError('capability');
    const { messages: incoming, model: requested, stream, tools } = parsed.data;
    const last = incoming.at(-1);
    const raw = typeof last?.content === 'string' ? last.content : last?.content.at(-1)?.text;
    if (
      goose &&
      !tools?.length &&
      raw?.startsWith('---BEGIN HINTS') &&
      raw.trimEnd().endsWith('Generate a short title for the above messages.')
    ) {
      res.writeHead(400).end();
      return;
    }
    if (permit !== grant || grant.consumed) {
      res.writeHead(403).end();
      return;
    }
    const submitted = goose
      ? raw?.replace(/\n<turn-context>\n<current-time>[^\n]+\n<working-directory>[^\n]+\n<\/turn-context>\s*$/, '')
      : raw;
    if (last?.role !== 'user' || submitted !== grant.text || requested !== model || (!goose && tools?.length))
      throw new ProfileError('model');
    grant.consumed = true;
    res.on('close', () => {
      if (!res.writableEnded) grant.controller.abort();
    });
    const question = { role: 'user', content: grant.text };
    const messages = [...history, question];
    const upstream = await fetch(profile.endpoint + '/chat/completions', {
      method: 'POST',
      redirect: 'error',
      signal: grant.controller.signal,
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + profile.authorize() },
      body: JSON.stringify({ model, messages, stream: false }),
    });
    if (!upstream.ok || !upstream.body) {
      await upstream.body?.cancel();
      throw new ProfileError(
        upstream.status === 401
          ? 'auth'
          : upstream.status === 403
            ? 'denied'
            : upstream.status === 429
              ? 'quota'
              : upstream.status === 404
                ? 'model'
                : 'network',
      );
    }
    const parts: Buffer[] = [];
    bytes = 0;
    for await (const part of upstream.body) {
      bytes += part.byteLength;
      if (bytes > 4 * 1024 * 1024) throw new ProfileError('capability');
      parts.push(Buffer.from(part));
    }
    const payload = JSON.parse(Buffer.concat(parts).toString('utf8'));
    const answer = response.safeParse(payload);
    if (!answer.success || !answer.data.choices[0]) throw new ProfileError('capability');
    if (permit !== grant || !profile.valid()) throw new ProfileError('changed');
    const content = answer.data.choices[0].message.content;
    const info = { id: 'chatcmpl-' + randomUUID(), model, created: Math.floor(Date.now() / 1000) };
    history.push(question, { role: 'assistant', content });
    while (history.length > 40 || JSON.stringify(history).length > 1048576) history.splice(0, 2);
    grant.usage = completionUsage(payload.usage);
    grant.completed = true;
    if (!stream) {
      res
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ ...info, object: 'chat.completion', choices: answer.data.choices }));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const [delta, finish_reason] of [
      [{ role: 'assistant', content }, null],
      [{}, 'stop'],
    ]) {
      res.write(
        'data: ' +
          JSON.stringify({
            ...info,
            object: 'chat.completion.chunk',
            choices: [{ index: 0, delta, finish_reason }],
          }) +
          '\n\n',
      );
    }
    res.end('data: [DONE]\n\n');
  };
  const server = createServer((req, res) => {
    const owner = permit;
    void serve(req, res).catch((e) => {
      if (owner && owner === permit) error = e instanceof ProfileError ? e : new ProfileError('network');
      if (!res.headersSent) res.writeHead(400);
      res.end();
    });
  });
  function finish() {
    permit?.controller.abort();
    permit = undefined;
  }
  function close() {
    if (closing) return;
    closing = true;
    finish();
    server.close();
    server.closeAllConnections();
  }
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new ProfileError('network');
    const baseUrl = 'http://127.0.0.1:' + addr.port + '/v1';
    if (goose) {
      Object.assign(stage.env, {
        GOOSE_PATH_ROOT: stage.env.HOME,
        GOOSE_PROVIDER: 'openai',
        GOOSE_MODEL: model,
        GOOSE_MODE: 'approve',
        GOOSE_DISABLE_KEYRING: '1',
        OPENAI_HOST: baseUrl.slice(0, -3),
        OPENAI_API_KEY: nonce,
      });
    } else {
      const dir = join(stage.env.HOME, 'profile');
      await mkdir(dir, { mode: 0o700 });
      await writeFile(
        join(dir, 'settings.json'),
        JSON.stringify({
          $version: 4,
          security: { auth: { selectedType: 'openai' } },
          model: { name: profile.models[0] },
          modelProviders: { openai: profile.models.map((id) => ({ id, envKey: 'DSH_ACP_SESSION', baseUrl })) },
          permissions: { deny },
          ui: { enableFollowupSuggestions: false },
          memory: {
            enableManagedAutoMemory: false,
            enableManagedAutoDream: false,
            enableTeamMemory: false,
            enableAutoSkill: false,
          },
        }),
        { mode: 0o600, flag: 'wx' },
      );
      stage.env.QWEN_HOME = dir;
      stage.env.DSH_ACP_SESSION = nonce;
    }
    stage.argv[2] += '(allow network-outbound (remote ip "localhost:' + addr.port + '"))';
    return {
      close,
      finish,
      begin(value: string) {
        if (closing || permit || !profile.valid()) throw new ProfileError('changed');
        error = undefined;
        permit = { text: value, controller: new AbortController(), consumed: false, completed: false };
      },
      check() {
        if (error) throw error;
        if (!permit?.completed) throw new ProfileError('capability');
        return permit.usage;
      },
      failure() {
        return error;
      },
    };
  } catch (e) {
    close();
    throw e;
  }
}
