import { createServer, type Socket } from 'node:net';
import { chmod } from 'node:fs/promises';
import type { Context } from '@deepseek-ai/cordis';
import { z } from 'zod';
import { ScopedOutputError } from '../common/scoped-output.js';
import { scopedGeneration } from '../common/scoped-generation.js';
import type { DshBotRegistry } from '../registry.js';
import { hasCredential } from '../../shared/secrets.js';
import { receive, socketPath } from './io.js';
import { ensure, hash, type Instruction, type ManagerInit } from './protocol.js';

/** A short-lived, authenticated Unix socket for one accepted job. The
 * desktop retains its own credentials. No network listener or agent tools. */
export class DesktopModel {
  private readonly active = new Map<string, () => void>();
  private readonly requests = new Set<Promise<void>>();
  private closing = false;
  constructor(
    private ctx: Context,
    private registry: DshBotRegistry
  ) {}
  selection(bot: ManagerInit['bot']) {
    const record = this.registry.botSnapshot(bot.botId, bot.botCreatedAt);
    ensure(record, 'identity');
    const model = record.model ?? this.ctx.get('agentDefaultModel')?.currentSelection();
    ensure(model?.provider && model.model, 'model');
    return { model: model.model, provider: model.provider };
  }
  async offer(dir: string, setup: ManagerInit, input: Instruction, live: () => boolean) {
    const { id } = input.job;
    if (this.active.has(id)) return;
    const { model, provider, steps } = setup.settings;
    ensure(!this.closing && provider && model, 'model');
    const channel = socketPath(dir, `m-${id.slice(0, 16)}`);
    const packet = z.strictObject({
      key: z.literal(hash(setup.token + id)),
      prompt: z.string().min(1).max(360000),
      turn: z.int().min(1).max(steps),
    });
    const consumed = new Set<number>();
    const limit = this.registry.config.botComputer?.desktopMaxOutputTokens ?? 4096;
    let retryTurn: number | undefined;
    const controller = new AbortController();
    const deadline = Math.min(input.expires, Date.now() + 60000 * setup.settings.minutes);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const serve = async (conn: Socket) => {
      conn.setTimeout(150000, () => conn.destroy());
      const disconnected = new AbortController();
      conn.once('close', () => disconnected.abort());
      conn.once('error', () => disconnected.abort());
      const { prompt, turn } = packet.parse(await receive(conn));
      const check = () => {
        signal.throwIfAborted();
        const selection = this.selection(setup.bot);
        ensure(
          live() && selection.model === model && selection.provider === provider && Date.now() < deadline,
          'changed'
        );
      };
      const signal = AbortSignal.any([disconnected.signal, controller.signal, AbortSignal.timeout(125000)]);
      check();
      ensure(!hasCredential(prompt) && !consumed.has(turn), 'budget');
      consumed.add(turn);
      try {
        const retry = turn === retryTurn;
        const text = await scopedGeneration(this.ctx, this.registry, {
          id: `computer-${id}-${turn}`,
          channel: 'Computer',
          config: { provider, model, maxTokens: retry ? limit : Math.min(4096, limit) },
          prompt: retry
            ? `The prior response exceeded its output limit. Return a compact complete plan. Do not include explanations.\n${prompt}`
            : prompt,
          signal,
          check,
        });
        check();
        conn.end(`${JSON.stringify({ text })}\n`);
      } catch (error) {
        check();
        if (!(error instanceof ScopedOutputError)) throw error;
        if (error.issue === 'limit' && retryTurn === undefined) retryTurn = turn + 1;
        conn.end(`${JSON.stringify({ issue: error.issue })}\n`);
      }
    };
    const server = createServer((conn) => {
      const work = serve(conn)
        .catch(() => {
          conn.destroy();
        })
        .finally(() => this.requests.delete(work));
      this.requests.add(work);
    });
    const stop = () => {
      controller.abort();
      clearTimeout(timer);
      server.close();
      this.active.delete(id);
    };
    await new Promise<void>((ok, fail) => {
      server.once('error', fail);
      server.listen(channel, () => {
        server.off('error', fail);
        server.on('error', stop);
        ok();
      });
    });
    try {
      await chmod(channel, 0o600);
      ensure(!this.closing && Date.now() < deadline, 'expired');
      this.active.set(id, stop);
      timer = setTimeout(stop, deadline - Date.now());
      timer.unref?.();
    } catch (e) {
      stop();
      throw e;
    }
  }
  finish(id: string) {
    this.active.get(id)?.();
  }
  async close() {
    this.closing = true;
    for (const cancel of this.active.values()) cancel();
    await Promise.allSettled(this.requests);
  }
}
