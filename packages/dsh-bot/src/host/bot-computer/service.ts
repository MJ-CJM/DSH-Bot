import type { Context } from '@deepseek-ai/cordis';
import { DesktopModel } from './relay.js';
import { restrictsInstallation } from './assignment.js';
import type { Observation, OwnerObservation } from './awareness.js';
import { activeStates } from '../../shared/computer.js';
import { defineDomain, domainTable, type Domain } from '@deepseek-ai/dsh-storage-domain';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, lstat, unlink } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { resolve, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { botKeySchema, sameBot, type BotKey } from '../../shared/identity.js';
import {
  uid,
  computerInput,
  computerSettings,
  type ComputerInput,
  type ComputerView,
  type ComputerRequest,
} from '../../shared/computer.js';
import { OperationError, Serial } from '../common/operations.js';
import type { DshBotRegistry } from '../registry.js';
import { assertPrivateDir, probeDocker, safeEnv } from './docker.js';
import { atomic, connect, load, socketPath } from './io.js';
import {
  hash,
  id,
  ensure,
  managerInit,
  protocol,
  type Command,
  type ManagerInit,
  cleanIssue,
} from './protocol.js';

const binding = z.strictObject({
  bot: botKeySchema,
  instance: uid,
  revision: z.int().positive(),
  linked: z.boolean(),
  settings: computerSettings,
});
type Binding = z.infer<typeof binding>;
export const computerDomain = defineDomain({
  name: 'dsh_bot_computers',
  version: 1,
  tables: { bindings: domainTable(binding) },
});
const blank = (state: ComputerView['state'], row?: Binding): ComputerView => ({
  state,
  revision: row?.revision ?? 0,
  computerId: row?.instance,
  settings: row?.settings,
  tools: [],
  jobs: [],
});
const tableKey = (bot: BotKey) => hash(JSON.stringify([bot.botId, bot.botCreatedAt]));
interface Marker {
  pid?: number;
  state: string;
  issue?: string;
  briefStatus?: boolean;
  instance?: string;
}
function alive(pid: number | undefined) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export class Computers {
  private queue = new Serial();
  private desktop?: DesktopModel;
  // DSH 0.4 captures the tool catalog before asynchronous prompt assembly.
  // This is a display hint only. A fresh owner observation is still required to execute.
  private readonly online = new Map<string, number>();
  constructor(
    private registry: DshBotRegistry,
    private domain: Domain<typeof computerDomain>,
    ctx?: Context
  ) {
    if (ctx) this.desktop = new DesktopModel(ctx, registry);
  }
  private get table() {
    return this.domain.table('bindings');
  }
  canOfferChat(bot: BotKey) {
    const row = this.table.get(tableKey(bot));
    return !!row?.linked && sameBot(row.bot, bot) && !!row.settings.model.trim() &&
      this.online.get(row.instance) === row.revision;
  }
  async restoreChatOffers() {
    // A paused manager survives the desktop. Never launch one to populate this cache.
    const pending = [];
    for (const [, row] of this.table.entries()) {
      if (row.linked && row.settings.model.trim()) pending.push(this.observe(row.bot));
    }
    await Promise.allSettled(pending);
  }
  private rememberStatus(row: Binding, state: Observation['state']) {
    const live = this.table.get(tableKey(row.bot));
    if (live?.instance !== row.instance || live.revision !== row.revision) return;
    if (live.linked && state === 'online') this.online.set(row.instance, row.revision);
    else this.online.delete(row.instance);
  }
  private dir(row: Binding) {
    return resolve(this.registry.config.dataDir, 'computers', row.instance);
  }
  private async paired(row: Binding) {
    const dir = this.dir(row);
    await assertPrivateDir(dir);
    const setup = managerInit.parse(await load(join(dir, 'manager.json')));
    ensure(setup.instance === row.instance && sameBot(setup.bot, row.bot), 'identity');
    return setup;
  }
  private async launch(row: Binding, first = false) {
    const options = this.registry.config.botComputer;
    ensure(options, 'config');
    // Desktop generation limits belong to the Host, never the independent VM.
    const { desktopMaxOutputTokens: _hostOnly, presenceTimeoutMs: _presence, ...config } = options;
    await probeDocker(config.docker);
    const dir = this.dir(row);
    const base = fileURLToPath(new URL('../../computer/', import.meta.url));
    const file = join(base, 'manager.mjs');
    const manifest = JSON.parse(await readFile(join(base, 'manifest.json'), 'utf8'));
    ensure(hash(await readFile(file)) === manifest['manager.mjs'], 'recipe');
    let setup: ManagerInit;
    if (first) {
      await mkdir(dir, { mode: 0o700, recursive: true });
      await assertPrivateDir(dir);
      setup = managerInit.parse({
        bot: row.bot,
        instance: row.instance,
        token: randomBytes(32).toString('hex'),
        protocol,
        settings: row.settings,
        ...config,
      });
    } else {
      setup = await this.paired(row);
      const marker = await load<Marker>(join(dir, 'state.json'));
      ensure(!alive(marker?.pid), 'busy');
      const sock = socketPath(dir);
      const stale = await lstat(sock).catch(() => null);
      if (stale) {
        ensure(stale.isSocket() && stale.uid === process.getuid?.(), 'socket-owner');
        await unlink(sock);
      }
      setup = { ...setup, ...config, settings: row.settings };
    }
    await atomic(join(dir, 'manager.json'), setup);
    // Independent lifecycle. The desktop owns this connection, not accepted jobs.
    const child = spawn(process.execPath, [file, dir], {
      // This private directory survives profile swaps and keeps relative
      // model sockets valid even if the original .tgz is upgraded offline.
      cwd: dir,
      stdio: 'ignore',
      detached: true,
      windowsHide: true,
      env: { ...safeEnv(), ELECTRON_RUN_AS_NODE: '1' },
    });
    await new Promise<void>((ok, fail) => {
      child.once('spawn', () => ok());
      child.once('error', fail);
    });
    child.unref();
    for (let i = 0; i < 60; i++) {
      if (child.exitCode !== null) break;
      const marker = await load<Marker>(join(dir, 'state.json'));
      if (marker?.pid === child.pid) return;
      await delay(50);
    }
    throw new Error('computer-startup');
  }
  private async rpc(row: Binding, command: Command, authorize?: () => void) {
    const setup = await this.paired(row);
    if (command.kind === 'submit' && row.settings.useDesktop) {
      ensure(
        this.desktop &&
          setup.settings.useDesktop &&
          setup.settings.provider === row.settings.provider &&
          setup.settings.model === row.settings.model,
        'model'
      );
      await this.desktop.offer(this.dir(row), setup, command.input, () => {
        const current = this.table.get(tableKey(row.bot));
        return !!(
          current?.linked &&
          current.instance === row.instance &&
          current.settings.useDesktop &&
          current.settings.model === row.settings.model &&
          current.settings.provider === row.settings.provider
        );
      });
    }
    authorize?.();
    const state = await connect(this.dir(row), setup.token, row.instance, command);
    if (this.desktop)
      for (const job of state.jobs) if (!activeStates.has(job.state)) this.desktop.finish(job.id);
    return { ...state, revision: row.revision };
  }
  private async status(row: Binding): Promise<ComputerView> {
    if (!row.linked) {
      this.online.delete(row.instance);
      return blank('unlinked', row);
    }
    try {
      const view = await this.rpc(row, { kind: 'status' });
      this.rememberStatus(row, view.state);
      return view;
    } catch {
      this.rememberStatus(row, 'linked');
      const marker = await load<Marker>(join(this.dir(row), 'state.json')).catch(() => undefined);
      return { ...blank(marker?.issue ? 'error' : 'offline', row), issue: marker?.issue };
    }
  }
  private async owner(bot: BotKey) {
    const record = await this.registry.get(bot.botId);
    if (record.createdAt !== bot.botCreatedAt) throw new OperationError('conflict');
    return record;
  }
  async request(raw: ComputerInput, authorize?: () => void) {
    const { bot, action, revision } = computerInput.parse(raw);
    return this.queue.run(async (): Promise<ComputerView> => {
      const record = await this.owner(bot);
      authorize?.();
      const key = tableKey(bot);
      const row = this.table.get(key);
      if (action.kind === 'status') return row ? this.status(row) : blank('absent');
      if ((row?.revision ?? 0) !== revision) throw new OperationError('conflict');
      if (action.kind === 'check') {
        try {
          const { engine, platform } = await probeDocker(
            this.registry.config.botComputer?.docker ?? 'docker'
          );
          return { ...(row ? await this.status(row) : blank('absent')), engine, platform };
        } catch {
          return { ...(row ? await this.status(row) : blank('absent')), issue: 'computer-docker' };
        }
      }
      if (action.kind === 'create' || action.kind === 'configure') {
        if (action.settings.useDesktop) {
          ensure(this.desktop, 'model');
          Object.assign(action.settings, this.desktop.selection(bot));
        } else delete action.settings.provider;
      }
      if (action.kind === 'create') {
        if (row) throw new OperationError('conflict');
        const next = { bot, instance: id(), settings: action.settings, revision: 1, linked: true };
        try {
          await this.launch(next, true);
          await this.owner(bot);
          await this.table.put(key, next);
        } catch (e) {
          await this.rpc(next, { kind: 'control', op: 'unlink' }).catch(() => {});
          return { ...blank('absent'), issue: cleanIssue(e) };
        }
        return this.status(next);
      }
      if (!row) throw new OperationError('unavailable');
      if (action.kind === 'control') {
        const { op } = action;
        const next = { ...row, revision: row.revision + 1, linked: op !== 'unlink' };
        if (
          op === 'relink' ||
          (op === 'resume' && ['offline', 'error'].includes((await this.status(row)).state))
        ) {
          if (row.linked !== (op === 'resume')) throw new OperationError('conflict');
          await this.launch(next);
          await this.table.put(key, next);
          return this.status(next);
        }
        if (!row.linked) throw new OperationError('conflict');
        if (op !== 'unlink' || (await this.status(row)).state !== 'offline')
          await this.rpc(row, { kind: 'control', op });
        await this.table.put(key, next);
        return this.status(next);
      }
      if (!row.linked) throw new OperationError('unavailable');
      if (action.kind === 'configure') {
        const value = await this.rpc(row, action);
        const next = { ...row, settings: action.settings, revision: row.revision + 1 };
        await this.table.put(key, next);
        this.rememberStatus(next, value.state);
        return { ...value, revision: next.revision };
      }
      if (action.kind === 'submit') {
        return this.rpc(
          row,
          {
            kind: 'submit',
            input: {
              job: action.job,
              title: record.name,
              role: authorize ? '' : record.description.slice(0, 8192),
              install: row.settings.install && !restrictsInstallation(action.job.prompt),
              expires: Date.now() + row.settings.minutes * 60000,
            },
          },
          authorize
        );
      }
      return this.rpc(row, action);
    });
  }
  /** Read only. Neither start the computer nor enter a queue that may be waiting for a model. */
  async observe(bot: BotKey, expected?: { id: string; revision: number }): Promise<Observation | undefined> {
    const key = tableKey(bot);
    const row = this.table.get(key);
    if (row && !sameBot(row.bot, bot)) return;
    if (expected && (!row?.linked || row.instance !== expected.id || row.revision !== expected.revision))
      return;
    // Admission can be later than assembly. Never apply the result to a replacement or a new policy.
    const current = () => {
      const live = this.table.get(key);
      return (
        live?.instance === row?.instance && live?.revision === row?.revision && live?.linked === row?.linked
      );
    };
    if (!row?.linked) return { state: row ? 'unlinked' : 'absent', current };
    const dir = this.dir(row);
    let state: ComputerView['state'] | 'linked' = 'linked';
    let baseTools: string[] | undefined;
    try {
      const setup = await this.paired(row);
      const marker = await load<Marker>(join(dir, 'state.json'));
      // Managers already running at upgrade time only accept the original status command.
      const brief = marker?.briefStatus === true && marker.instance === row.instance;
      const view = await connect(
        dir,
        setup.token,
        row.instance,
        brief ? { kind: 'status', brief: true } : { kind: 'status' },
        this.registry.config.botComputer?.presenceTimeoutMs ?? 800
      );
      state = view.state;
      baseTools = view.baseTools;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ECONNREFUSED') {
        const marker = await load<Marker>(join(dir, 'state.json')).catch(() => undefined);
        state = marker?.issue ? 'error' : 'offline';
      }
      // Timeouts, malformed data and identity mismatches cannot prove the computer is offline.
    }
    this.rememberStatus(row, state);
    return { state, install: row.settings.install, baseTools, current };
  }
  /** A private main-turn grant. Only a verified online observation can supply one.
   * Once accepted the owner's job remains independent of the chat view. */
  async observeOwner(bot: BotKey): Promise<OwnerObservation | undefined> {
    const row = this.table.get(tableKey(bot));
    const observed = await this.observe(bot);
    if (!row?.linked || observed?.state !== 'online' || !observed.current() || !row.settings.model.trim())
      return observed;
    const { revision } = row;
    return {
      ...observed,
      deliver: async (id, prompt, signal, check) => {
        const authorize = () => {
          check();
          if (!observed.current()) throw new OperationError('conflict');
        };
        let view = await this.request(
          { bot, revision, action: { kind: 'submit', job: { id, prompt, files: [] } } },
          authorize
        );
        const interval = Math.min(1500, (this.registry.config.botComputer?.leaseMs ?? 45000) / 4);
        for (;;) {
          authorize();
          const job = view.jobs.find((item) => item.id === id && item.source === 'owner');
          if (!job) throw new OperationError('unavailable');
          if (!activeStates.has(job.state) || Date.now() >= job.expires) return job;
          await delay(interval, undefined, { signal });
          authorize();
          view = await this.rpc(row, { kind: 'status' }, authorize);
        }
      },
    };
  }
  async binding(bot: BotKey) {
    await this.owner(bot);
    const row = this.table.get(tableKey(bot));
    return row?.linked ? { id: row.instance, revision: row.revision, settings: row.settings } : undefined;
  }
  async external(
    bot: BotKey,
    instance: string,
    revision: number,
    scope: string,
    action:
      | { kind: 'submit'; job: ComputerRequest; expires: number; install: boolean }
      | { kind: 'status' | 'stop' | 'renew'; id: string }
  ) {
    const record = await this.owner(bot);
    const row = this.table.get(tableKey(bot));
    ensure(row?.linked, 'offline');
    ensure(
      row?.linked && row.instance === instance && (row.revision === revision || action.kind === 'stop'),
      'changed'
    );
    const jobId = action.kind === 'submit' ? action.job.id : action.id;
    const cmd: Command =
      action.kind === 'submit'
        ? {
            kind: 'submit',
            input: {
              job: action.job,
              title: record.name,
              role: '',
              install: action.install && row.settings.install && !restrictsInstallation(action.job.prompt),
              scope,
              expires: action.expires,
            },
          }
        : action.kind === 'renew'
          ? { kind: 'renew', id: jobId, scope }
          : action.kind === 'status'
            ? { kind: 'lookup', id: jobId, scope }
            : { kind: 'stop', id: jobId, scope };
    const view = await this.rpc(row, cmd);
    return view.jobs.find((job) => job.id === jobId && job.source !== 'owner');
  }
  changed(botId: string) {
    return this.queue.run(async () => {
      for (const [key, row] of this.table.entries()) {
        if (row.bot.botId !== botId || !row.linked) continue;
        const current = await this.registry.get(botId).catch(() => undefined);
        if (current?.createdAt === row.bot.botCreatedAt) continue;
        await this.table.put(key, { ...row, linked: false, revision: row.revision + 1 });
        this.online.delete(row.instance);
        await this.rpc(row, { kind: 'control', op: 'unlink' }).catch(() => {});
      }
    });
  }
  async close() {
    await this.queue.close();
    this.online.clear();
    await this.desktop?.close();
    await this.domain.close();
  }
}
