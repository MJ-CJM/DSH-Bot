import { createConnection } from 'node:net';
import { receive, socketPath } from '../src/host/bot-computer/io.js';
import { baseToolList } from '../src/shared/computer.js';
import { createInterface } from 'node:readline';
import { z } from 'zod';
import {
  ensure,
  id,
  maxFrame,
  type Job,
  plan,
  protocol,
  runResult,
  hash,
  type Plan,
} from '../src/host/bot-computer/protocol.js';
import { limitedBody } from './packages.js';
import type { Engine, Running } from './engine.js';

const messages = z
  .array(z.strictObject({ role: z.enum(['user', 'system', 'assistant']), content: z.string().max(262144) }))
  .max(30);
const desktopReply = z.union([
  z.strictObject({ text: z.string().min(1).max(32000) }),
  z.strictObject({ issue: z.enum(['limit', 'empty', 'incomplete', 'rejected', 'provider']) }),
]);
const completion = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string().min(1).max(72000) }) })).min(1),
});
export class Channel {
  private readonly pending = new Map<
    string,
    { resolve: (v: unknown) => void; reject: (e: unknown) => void }
  >();
  private thinking?: { signal: AbortSignal; sent: boolean; job: Job; error?: unknown };
  closed = false;
  baseTools?: string[];
  constructor(
    readonly engine: Engine,
    readonly running: Running
  ) {
    void this.pump().catch(() => {});
  }
  async pump() {
    try {
      for await (const line of createInterface({ input: this.running.child.stdout })) {
        if (!line.startsWith('{')) continue;
        ensure(line.length < maxFrame, 'payload');
        const packet = JSON.parse(line);
        if (packet.call) {
          void this.respond(packet.call, packet.messages);
          continue;
        }
        const p = this.pending.get(packet.request);
        if (!p) continue;
        this.pending.delete(packet.request);
        if (packet.error) p.reject(new Error(packet.error));
        else p.resolve(packet.value);
      }
    } finally {
      this.closed = true;
      for (const p of this.pending.values()) p.reject(new Error('computer-offline'));
      this.pending.clear();
    }
  }
  async respond(call: string, raw: unknown) {
    const scope = this.thinking;
    let text = '';
    try {
      ensure(scope && !scope.sent && !scope.signal.aborted, 'budget');
      scope.sent = true;
      const cfg = this.engine.config.settings;
      const input = messages.parse(raw);
      if (cfg.useDesktop) {
        const { id, calls: turn } = scope.job.receipt;
        // AgentLoop may prepend its generic system prompt. The desktop
        // provider owns its own system context. Forward exactly one task.
        const task = input.at(-1);
        ensure(
          task?.role === 'user' &&
            (input.length === 1 || (input.length === 2 && input[0]?.role === 'system')),
          'model'
        );
        const path = socketPath(this.engine.dir, `m-${id.slice(0, 16)}`);
        const client = createConnection({ path, signal: scope.signal });
        client.setTimeout(130000, () => client.destroy());
        try {
          const key = hash(this.engine.config.token + id);
          client.write(`${JSON.stringify({ key, turn, prompt: task.content })}\n`);
          const reply = desktopReply.parse(await receive(client));
          if ('issue' in reply) scope.error = new Error(`computer-output-${reply.issue}`);
          else text = reply.text;
        } finally {
          client.destroy();
        }
      } else {
        const body = JSON.stringify({ model: cfg.model, messages: input, max_tokens: 4096, stream: false });
        ensure(body.length < 390000, 'budget');
        const result = await fetch(cfg.endpoint, {
          method: 'POST',
          redirect: 'error',
          body,
          headers: { 'content-type': 'application/json' },
          signal: AbortSignal.any([scope.signal, AbortSignal.timeout(120000)]),
        });
        ensure(result.ok, 'model');
        const bytes = await limitedBody(result, { left: 524288 });
        text = completion.parse(JSON.parse(bytes.toString())).choices[0]?.message.content ?? '';
      }
    } catch (error) {
      if (scope) {
        const offline = (error as NodeJS.ErrnoException)?.code;
        if (scope.signal.aborted) scope.error = scope.signal.reason;
        else if (!this.engine.config.settings.useDesktop) scope.error = new Error('computer-model');
        else if (offline === 'ENOENT' || offline === 'ENOTDIR' || offline === 'ECONNREFUSED')
          scope.error = new Error('computer-relay');
        else scope.error = new Error('computer-desktop');
      }
    }
    this.running.child.stdin.write(`${JSON.stringify({ response: call, text })}\n`);
  }
  async rpc<T>(op: string, input: Record<string, unknown> = {}): Promise<T> {
    ensure(!this.closed, 'offline');
    const request = id();
    const line = JSON.stringify({ request, op, ...input });
    ensure(line.length < maxFrame, 'payload');
    const result = await new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(
        () => {
          this.pending.delete(request);
          reject(new Error('computer-timeout'));
        },
        // Docker Desktop can spend over 30s between attach and start. Only
        // the initial protocol handshake includes that delay.
        op === 'think' ? 135000 : op === 'hello' ? 45000 : 20000
      );
      this.pending.set(request, {
        resolve: v => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: e => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.running.child.stdin.write(`${line}\n`);
    });
    return result as T;
  }
  async ready() {
    const res = await this.rpc<{ protocol: number; baseTools?: string[] }>('hello');
    ensure(res.protocol === protocol, 'protocol');
    this.baseTools = baseToolList.optional().parse(res.baseTools);
  }
  get<T>(key: string) {
    return this.rpc<T | null>('get', { key });
  }
  put(key: string, value: unknown) {
    return this.rpc('put', { key, value });
  }
  async think(job: Job, signal: AbortSignal): Promise<Plan> {
    signal.throwIfAborted();
    this.thinking = { signal, sent: false, job };
    try {
      const result = await this.rpc('think', { job, model: this.engine.config.settings.model });
      signal.throwIfAborted();
      if (this.thinking.error) throw this.thinking.error;
      return plan.parse(result);
    } catch (e) {
      throw this.thinking.error ?? e;
    } finally {
      this.thinking = undefined;
    }
  }
  async execute(job: Job, choice: Plan, signal: AbortSignal, tools?: string) {
    signal.throwIfAborted();
    const worker = await this.engine.launch('runner', tools);
    const abort = () => {
      void worker.close().catch(() => {});
    };
    signal.addEventListener('abort', abort, { once: true });
    try {
      signal.throwIfAborted();
      worker.child.stdin.end(`${JSON.stringify({ plan: choice, files: job.input.job.files })}\n`);
      let line = '';
      worker.child.stdout.setEncoding('utf8');
      for await (const fragment of worker.child.stdout) {
        line += fragment;
        ensure(line.length < 2 * 1024 * 1024, 'output');
      }
      signal.throwIfAborted();
      ensure((await worker.done) === 0, 'worker');
      const result = runResult.parse(JSON.parse(line));
      for (const file of result.artifacts) {
        ensure(
          choice.outputs.includes(file.name) && hash(Buffer.from(file.base64, 'base64')) === file.hash,
          'artifact'
        );
      }
      return { ...result, container: worker.container };
    } finally {
      signal.removeEventListener('abort', abort);
      await worker.close();
    }
  }
}
