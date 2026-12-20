import { directEngineHost } from './local-program.js';
import { apiProfile, cliProfile, findCli, validModel, type CliProfile } from './cli-profile.js';
import type { LocalProgram } from './local-program.js';
import type { ModelMenu } from './local-agent.js';

import type { Context } from '@deepseek-ai/cordis';
import { OperationError, digest } from '../common/operations.js';
import { hasOperationCode } from '../../shared/operation-errors.js';
import type { Config } from '../registry-config.js';
import type { DispatchPage, Executor } from '../../shared/external-dispatch.js';
import { verifyProgram } from './local-program.js';
import { projectScope } from './project-snapshot.js';
import type { Runtime } from './runtime.js';

type Product = NonNullable<DispatchPage['products']>[number];
type Agent = NonNullable<Config['externalDispatch']['agents']>[number];
export const releases = {
  'claude-code': new Map([
    ['a95db1e78c6bc8c8554f5b88f3db8876b0990f60947bfc394bfd6aab237dedfc', '2.1.348'],
    ['5dc9dac5dede526b8c9fc7b8cceebc3c8b731f0bf705ba59b569897412894e57', '2.1.347'],
    ['b76fab0438c7eecafb5461d11bec1fa038268f393795bed932f3b124bb12d27c', '2.1.335']]),
  opencode: new Map([
    ['4f257ba99f62159f66a449b3142b094789a65b24cdfc6954aecb4d707dd3bd05', '2.5.1'],
    ['52dc2da18359f8f0b39d7fafed41a530bdb6dbcf2a8a7715bbc19b69d9b2b815', '2.5.0'],
  ]),
  antigravity: new Map([
    ['dac8e7543ff4327494157505beac2f0ceb9f4f36c8a2040a7508da451c3c202f', '1.6.1'],
    ['9889c696113f356c7e76061a569c38a992d375c55b611a27b4081a3f8ca74a4f', '1.6.0'],
  ]),
  'qwen-code': new Map<string, string>(),
  deveco: new Map<string, string>(),
};

export class ProductDirectory {
  readonly acp = new Map<string,Runtime>();
  private rows = new Map<Executor, Product>();
  // This snapshot is descriptive only. It never creates an API profile or grants a model.
  private claudeCheck?: { signature: string; login: 'subscription' | 'signedOut' | 'unknown'; checkedAt: number };
  private antigravityCheck?: { signature: string; login: 'signedIn' | 'signedOut' | 'unknown'; checkedAt: number; account?: string };
  private connections = new Map<Executor, Map<string, Runtime>>();
  private menus = new Map<string, ModelMenu & { signature: string; accounts?: Map<string, string> }>();
  clear() {
    this.rows.clear();
    this.connections.clear();
    this.menus.clear();
    this.claudeCheck = undefined;
    this.antigravityCheck = undefined;
  }
  has(id: Executor) {
    return this.rows.has(id);
  }
  get(id: Executor, option?: string) {
    if(id==='acp'){
      const r=option && this.acp.get(option);
      return r && typeof r.entry!=='string' && r.entry.valid() ? r : undefined;
    }
    const choices = this.connections.get(id);
    const preferred = this.rows.get(id)?.options?.find((o) => o.preferred);
    const r = choices?.get(option ?? preferred?.option ?? '');
    return r && typeof r.entry !== 'string' && r.entry.valid() ? r : undefined;
  }
  supports(id: Executor, use: 'group' | 'project' | 'write') {
    if(id==='acp')return false;
    return (
      id === 'codex' || !!(this.rows.get(id)?.[use] && this.rows.get(id)?.options?.some((o) => this.get(id, o.option)))
    );
  }
  view() {
    if (!this.rows.size) return {};
    return {
      products: [...this.rows.values()].map((r) => {
        const valid = new Map<string, boolean>();
        const options = r.options?.filter((o) => {
          if (!valid.has(o.auth)) valid.set(o.auth, !!this.get(r.engine, o.option));
          return valid.get(o.auth);
        });
        return { ...r, options, status: r.status === 'ready' && !options?.length ? ('unverified' as const) : r.status };
      }),
    };
  }
  async scan(ctx: Context, config: Config['externalDispatch'], probe?: Executor, signal?: AbortSignal) {
    const packages = ctx.get('pluginPackages') as
      | { resolution?: { entries: { scope: string; name: string; version: string }[] } }
      | undefined;
    const host = packages?.resolution?.entries.find(
      (e) => e.scope === 'installation' && e.name === '@deepseek-ai/dsh-subagent',
    )?.version;
    const settings: Agent[] = config.agents?.filter((a) => a.enabled) ?? [];
    if (config.enabled && directEngineHost(host) && process.platform === 'darwin' && process.arch === 'arm64') {
      for (const id of ['claude-code', 'opencode', 'antigravity'] as const)
        if (!config.agents?.some((a) => a.id === id)) settings.push({ id, enabled: true, auth: 'cli' });
    }
    const next = new ProductDirectory();
    next.menus = new Map(this.menus);
    next.claudeCheck = this.claudeCheck;
    next.antigravityCheck = this.antigravityCheck;
    for (const item of settings) {
      const row: Product = { engine: item.id, status: 'unsupported', group: false, project: false, write: false };
      next.rows.set(item.id, row);
      if (!directEngineHost(host) || settings.filter((a) => a.id === item.id).length !== 1) continue;
      try {
        await next.resolve(ctx, item, row, host, probe === item.id, signal, config.chatTimeoutMs);
      } catch (error) {
        next.connections.delete(item.id);
        row.options = undefined;
        row.status =
          (error as NodeJS.ErrnoException).code === 'ENOENT' || hasOperationCode(error, 'codex-not-installed')
            ? 'missing'
            : 'unsupported';
      }
    }
    if (signal?.aborted) return;
    this.rows = next.rows;
    this.connections = next.connections;
    this.menus = next.menus;
    this.claudeCheck = next.rows.get('claude-code')?.checkedAt ? next.claudeCheck : undefined;
    this.antigravityCheck = next.rows.get('antigravity')?.checkedAt ? next.antigravityCheck : undefined;
  }
  private async resolve(
    ctx: Context,
    item: Agent,
    row: Product,
    host: string,
    probe: boolean,
    signal = new AbortController().signal,
    timeout = 15000,
  ) {
    const { id } = item;
    if (id==='qwen-code'||id==='deveco'|| !Object.hasOwn(releases, id) || !releases[id].size) {
      row.status = 'unverified';
      return;
    }
    const path = item.path ?? (await findCli(ctx, id));
    if (!path) {
      row.status = 'missing';
      return;
    }
    const binary = await verifyProgram(path, releases[id]);
    row.version = binary.version;
    const project = item.project && projectScope(item.project);
    const choices = new Map<string, Runtime>();
    this.connections.set(id, choices);
    row.options = [];
    // Existing pinned path/model configurations keep their original API identity.
    const legacy = !item.auth && item.path && item.model;
    let cli = legacy || item.auth === 'api' ? undefined : cliProfile(id);
    const api = apiProfile(id);
    row.defaultModel = item.model ?? cli?.model;
    row.login = cli?.authFile ? 'profile' : cli?.key?.() ? 'api' : 'unknown';
    if (cli && id === 'claude-code' && !cli.key?.() && !api) {
      const signature = digest([host, binary.file, binary.stamp, cli.identity]);
      if (probe) {
        const { claudeStatus } = await import('./cli-status.js');
        const login = await claudeStatus(ctx, binary, signal);
        this.claudeCheck = { signature, login, checkedAt: Date.now() };
      }
      if (this.claudeCheck?.signature === signature && cli.valid() && binary.valid()) {
        row.login = this.claudeCheck.login;
        row.checkedAt = this.claudeCheck.checkedAt;
      }
    } else if (id === 'claude-code' && api) {
      row.login = 'api';
    } else if (cli && id === 'antigravity' && !cli.key?.() && !api) {
      // A malformed explicit key is not consent to switch billing identity.
      if (process.env.GEMINI_API_KEY || process.env.DSH_BOT_ANTIGRAVITY_API_KEY) throw new OperationError('unavailable');
      // Passive discovery never starts agy or checks the system login.
      const signature = digest([host, binary.file, binary.stamp, cli.identity]);
      if (probe) {
        this.menus.delete('antigravity:cli');
        const { antigravityStatus } = await import('./cli-status.js');
        let account: string | undefined;
        const login = await antigravityStatus(ctx, binary, signal, value => { account = value; });
        this.antigravityCheck = { signature, login, checkedAt: Date.now(), account };
      }
      if (this.antigravityCheck?.signature === signature && cli.valid() && binary.valid()) {
        row.login = this.antigravityCheck.login;
        row.checkedAt = this.antigravityCheck.checkedAt;
      }
      const account = this.antigravityCheck?.account;
      const original = cli;
      cli = row.login === 'signedIn' && account ? {
        auth: 'cli', agyLogin: true, identity: digest([signature, account]),
        valid: () => original.valid() && !process.env.DSH_BOT_ANTIGRAVITY_API_KEY,
        verify: async stop => {
          const { antigravityStatus } = await import('./cli-status.js');
          let current: string | undefined;
          const state = await antigravityStatus(ctx, binary, stop, value => { current = value; });
          if (state !== 'signedIn' || current !== account) throw new OperationError('unavailable');
        },
      } : undefined;
    } else if (id === 'antigravity' && (cli?.key?.() || api)) {
      row.login = 'api';
    }
    for (const profile of [cli, api]) {
      if (!profile || (!profile.key?.() && !profile.authFile && !profile.database && !profile.agyLogin)) continue;
      const cache = id + ':' + profile.auth;
      const signature = digest([binary.stamp, profile.identity]);
      const cached = this.menus.get(cache);
      let menu = cached?.signature === signature ? cached : undefined;
      if (probe) {
        const { openAgent } = await import('./local-agent.js');
        const { openCodeAccounts } = await import('./cli-status.js');
        const accounts = profile.database ? await openCodeAccounts(ctx, binary, profile.database, signal) : undefined;
        const service = ctx.get('subprocess');
        if (!service) throw Error('subprocess unavailable');
        if (id === 'antigravity') row.checkedAt = Date.now();
        // A failed refresh cannot leave an older menu available on the next passive scan.
        this.menus.delete(cache);
        let discovered: ModelMenu | undefined;
        try {
          const thread = await openAgent(id, binary, service, '', Math.min(timeout, 15000), {}, signal, profile, (m) => {
            discovered = m;
          });
          if (!(await thread.waitForClose())) throw new OperationError('recovery-needed');
          if (profile.agyLogin) await profile.verify?.(signal);
          if (!discovered || !profile.valid()) throw Error('probe failed');
          menu = { ...discovered, signature, accounts };
          this.menus.set(cache, menu);
        } catch (error) {
          if (id !== 'antigravity' || signal.aborted) throw error;
          if (hasOperationCode(error, 'recovery-needed')) {
            row.probeIssue = 'recovery';
            throw error;
          }
          row.probeIssue = 'handshake';
          continue;
        }
      }
      if (id === 'antigravity' && !menu?.models.some(m => validModel(id, m))) {
        if (probe) row.probeIssue = 'models';
        this.menus.delete(cache);
        continue;
      }
      if (profile.database) {
        if (!menu?.accounts?.size) continue;
        row.login = 'profile';
      }
      const allowed = (m: string) =>
        validModel(id, m) &&
        (id !== 'opencode' ||
          (profile.auth === 'api'
            ? m.startsWith('anthropic/')
            : profile.database
              ? menu?.accounts?.has(m.split('/', 1)[0] ?? '')
              : !m.startsWith('opencode/') || m === cli?.model));
      const preferred = item.model ?? (profile.auth === 'cli' ? profile.model : undefined) ?? menu?.current;
      if (preferred && allowed(preferred) && !row.defaultModel) row.defaultModel = preferred;
      const models = [...new Set([...(preferred ? [preferred] : []), ...(menu?.models ?? [])])]
        .filter(allowed)
        .slice(0, 512);
      for (const model of models) {
        if ((id === 'opencode' || id === 'antigravity') && menu && !menu.models.includes(model)) continue;
        const provider = model.split('/', 1)[0] ?? '';
        const account = menu?.accounts?.get(provider);
        const database = profile.database;
        const bound =
          database && account
            ? {
                ...profile,
                identity: digest([profile.identity, provider, account]),
                verify: async (stop: AbortSignal) => {
                  const { openCodeAccounts } = await import('./cli-status.js');
                  if (
                    !profile.valid() ||
                    (await openCodeAccounts(ctx, binary, database, stop)).get(provider) !== account
                  )
                    throw Error('OpenCode account changed');
                },
              }
            : profile;
        const runtime = this.runtime(id, host, binary, bound, model, project);
        choices.set(runtime.generation, runtime);
        row.options.push({ auth: profile.auth, model, option: runtime.generation, preferred: preferred === model });
      }
    }
    row.status = choices.size ? 'ready' : 'identity';
    row.group = choices.size > 0;
    row.project = !!project;
    row.write = !!project?.editable;
  }
  private runtime(
    id: Executor,
    host: string,
    binary: LocalProgram,
    profile: CliProfile,
    model: string,
    project: Runtime['project'],
  ): Runtime {
    const generation = [
      'local',
      binary.version,
      digest([host, id, model, binary.file, binary.stamp, binary.version, profile.identity, project]),
    ].join(':');
    return {
      project,
      engine: id,
      source: 'local',
      profile,
      entry: { ...binary, valid: () => binary.valid() && profile.valid() },
      model,
      generation,
      version: binary.version,
      location: '…/' + id,
      mode: 'never',
    };
  }
}
