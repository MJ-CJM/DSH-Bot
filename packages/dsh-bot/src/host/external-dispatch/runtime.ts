import { directEngineHost, resolveProgramTarget, verifyProgram, type LocalProgram } from './local-program.js';
import { ProductDirectory } from './products.js';
import type { ConnectorDiagnostic, Executor } from '../../shared/external-dispatch.js';
import { OPERATION_CODES } from '../../shared/operation-errors.js';
import type { Context } from '@deepseek-ai/cordis';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join, isAbsolute, dirname } from 'node:path';
import { readdir, realpath, stat } from 'node:fs/promises';
import type { DispatchPage, RuntimeSource } from '../../shared/external-dispatch.js';
import { digest, OperationError } from '../common/operations.js';
import type { Config } from '../registry-config.js';
import { codexCliVersion, hasOfficialPin, resolveOfficial, safeVersion } from './official.js';

type Settings = Config['externalDispatch'];
export type Runtime = { acp?:import('./acp-program.js').AcpBinding; profile?:import("./cli-profile.js").CliProfile; project?: import('./project-snapshot.js').ProjectScope; engine?:Executor; entry: LocalProgram | string; generation: string; previousHostFingerprint?: string; model?: string; version: string;
  source: RuntimeSource; location: string; mode: 'never' };
export function describeRuntime(r: Runtime) {
  return { ...(r.acp?{connectionId:r.acp.record.id,engineName:r.acp.record.name}:{}), ...(r.engine ? {engine:r.engine} : {}), source:r.source, version:r.version, location:r.location };
}
async function codexSearchDirs(): Promise<string[]> {
  const home = homedir();
  const dirs = [join(home, '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin'];
  const base = join(home, '.nvm/versions/node');
  const folders = await readdir(base).catch(()=>[]);
  for (const v of folders) if (/^v\d+\.\d+\.\d+$/.test(v)) dirs.push(join(base, v, 'bin'));
  return dirs;
}

const inAppBundle = (file: string) => file.includes('.app/Contents/');
function canonicalTarget(file: string, real: string) {
  try { return resolveProgramTarget(file); } catch { return real; }
}

export async function localPath(ctx: Context, path?: string, searchDirs?: readonly string[]) {
  if (path !== undefined) {
    if (!isAbsolute(path)) throw new OperationError('codex-unsupported');
    return path;
  }
  const detected = await ctx.get('subprocess')?.resolveExecutable('codex').catch(()=>undefined);
  if (detected && isAbsolute(detected) && !inAppBundle(detected)) {
    const info = await stat(detected).catch(() => undefined);
    const detectedReal = info?.isFile() && (info.mode & 0o111) ? await realpath(detected).catch(() => undefined) : undefined;
    if (detectedReal && !inAppBundle(detectedReal) && !inAppBundle(canonicalTarget(detected, detectedReal))) return detected;
  }
  // Finder launches often have no shell PATH. Never source shell profiles, adopt .app/Contents/ bundles, or guess among multiple installations.
  const dirs = searchDirs ?? await codexSearchDirs();
  const candidates = await Promise.all(dirs.map(async dir => {
    const file = join(dir, 'codex');
    if (inAppBundle(file)) return;
    const info = await stat(file).catch(() => undefined);
    if (!info?.isFile() || !(info.mode & 0o111)) return;
    const real = await realpath(file).catch(() => undefined);
    if (!real || inAppBundle(real)) return;
    const canonical = canonicalTarget(file, real);
    if (inAppBundle(canonical)) return;
    return { file, canonical };
  }));
  const byTarget = new Map<string, string>();
  for (const item of candidates) if (item && !byTarget.has(item.canonical)) byTarget.set(item.canonical, item.file);
  if (byTarget.size > 1) throw new OperationError('codex-ambiguous');
  const [first] = byTarget.values();
  if (first) return first;
  throw new OperationError('codex-not-installed');
}

/** Passive discovery never spawns a process. Explicit probes run only the selected CLI. The profile owns the source policy. */
export class CodexRuntimeResolver {
  readonly products = new ProductDirectory();
  private cache = new Map<RuntimeSource,Runtime>();
  private pending?: Promise<void>;
  private queued?: Promise<void>;
  private queuedArgs?: { ctx: Context; config: Settings };
  private queuedSignals = new Set<AbortSignal | undefined>();
  private scanning=false;
  private issue: DispatchPage['engineIssue'];
  private diagnostic?: ConnectorDiagnostic;
  constructor(private readonly searchDirs?: readonly string[]) {}
  discover(ctx:Context, config:Settings, refresh=false,probe?:Executor,signal?:AbortSignal): Promise<void> {
    if (refresh && this.scanning && this.pending) {
      if (signal?.aborted) return Promise.resolve();
      if (probe) return this.pending.then(()=>signal?.aborted ? undefined : this.discover(ctx,config,true,probe,signal));
      this.queuedArgs = { ctx, config };
      this.queuedSignals.add(signal);
      this.queued ??= this.pending.then(() => {
        const latest = this.queuedArgs ?? { ctx, config };
        const signals = [...this.queuedSignals];
        this.queuedArgs = undefined;
        this.queuedSignals.clear();
        this.queued = undefined;
        if (signals.every(s => s?.aborted)) return;
        const activeSignal = signals.some(s => !s) ? undefined : signals.find(s => !s?.aborted);
        return this.discover(latest.ctx, latest.config, true, undefined, activeSignal);
      });
      return this.queued;
    }
    if (!this.pending || (refresh && !this.scanning)) {
      this.scanning=true;
      this.pending = Promise.all([
        this.scan(ctx,config).catch(()=>{
          this.cache.clear();
          this.issue='unsupported';
          this.diagnostic=undefined;
        }),
        this.products.scan(ctx,config,probe,signal).catch(()=>{
          this.products.clear();
        }),
      ]).then(()=>{}).finally(()=>{this.scanning=false;});
    }
    return this.pending;
  }
  private async scan(ctx:Context, config:Settings) {
    const rawPath = config.codexRuntime?.path;
    const path = rawPath === '' ? undefined : rawPath;
    const source = config.codexRuntime?.source ?? 'auto';
    const services = ctx.get('pluginPackages') as {resolution?:{entries:{scope:string;name:string;version?:string}[]}} | undefined;
    const host = services?.resolution?.entries.find(e=>
      e.scope==='installation' && e.name==='@deepseek-ai/dsh-subagent')?.version;
    const supportedPlatform = process.platform==='darwin' && process.arch==='arm64';
    const hasSubprocess = !!ctx.get('subprocess');
    const direct = directEngineHost(host) && hasSubprocess && supportedPlatform;
    const next = new Map<RuntimeSource, Runtime>();
    const model = config.codexModel?.trim() || undefined;
    const add = (kind:RuntimeSource, entry:Runtime['entry'], location:string) => {
      const version = typeof entry==='string' ? codexCliVersion : entry.version;
      const stamp = typeof entry==='string' ? entry : [entry.file,entry.stamp];
      const fingerprint = (release: string | undefined) => [kind,version,digest([release,model,kind,stamp])].join(':');
      // A desktop upgrade changes the Host component even for the same verified
      // local binary. Only group inspection may use this to request fresh consent.
      const previousHost = host === '0.4.0-rc.1' ? '0.3.0-rc.5' : host === '0.3.0-rc.5' ? '0.3.0-rc.4' : host === '0.3.0-rc.4' ? '0.3.0-rc.3' : undefined;
      const previousHostFingerprint = kind === 'local' && previousHost ? fingerprint(previousHost) : undefined;
      next.set(kind,{ entry, version, generation:fingerprint(host), previousHostFingerprint, source:kind, location, model, mode:'never' });
    };
    let localError: 'unsupported' | 'ambiguous' | undefined;
    let officialFailed = false;
    let officialDiagnostic: ConnectorDiagnostic | undefined;
    if (direct && source!=='bundled') {
      try {
        const file = await localPath(ctx, path, this.searchDirs);
        const program = await verifyProgram(file);
        add('local',program, file.includes('/.nvm/')?'nvm · …/bin/codex':'…/bin/codex');
      } catch (error) {
        if (error instanceof OperationError && error.code===OPERATION_CODES['codex-ambiguous']) localError = 'ambiguous';
        else if (!(error instanceof OperationError && error.code===OPERATION_CODES['codex-not-installed'])) localError = 'unsupported';
      }
    }
    if (source!=='local' && path===undefined) {
      try {
        const extension = await resolveOfficial(ctx,'codex',d=>{
          if(d.reason!=='host' && d.reason!=='missing') {
            officialFailed=true;
            officialDiagnostic=d;
          }
        });
        if (extension) {
          let entry: Runtime['entry'] = extension.entry;
          if (direct) {
            const manifest = createRequire(entry).resolve('@openai/codex/package.json');
            entry = await verifyProgram(join(dirname(manifest),'bin/codex.js'));
            if (entry.version !== codexCliVersion) throw new OperationError('codex-unsupported');
          }
          add('bundled',entry,`@deepseek-ai/dsh-subagent-codex · ${extension.version}`);
        }
      } catch { officialFailed = true; }
    }
    this.cache = next;
    if (next.size) {
      this.issue = undefined;
      this.diagnostic = undefined;
    } else if (localError) {
      this.issue = localError;
      this.diagnostic = undefined;
    } else if (officialFailed) {
      this.issue = 'unsupported';
      this.diagnostic = officialDiagnostic;
    } else if (!hasSubprocess || !host) {
      this.issue = 'unsupported';
      this.diagnostic = { host: safeVersion(host), reason: 'host' };
    } else if ((source === 'local' || path !== undefined) && !direct) {
      this.issue = 'unsupported';
      this.diagnostic = supportedPlatform && !directEngineHost(host) && !hasOfficialPin(host, 'codex')
        ? { host: safeVersion(host), reason: 'unreviewed' } : undefined;
    } else if (!direct && !hasOfficialPin(host, 'codex')) {
      this.issue = 'unsupported';
      this.diagnostic = supportedPlatform || source === 'bundled'
        ? { host: safeVersion(host), reason: 'unreviewed' } : undefined;
    } else {
      this.issue = 'missing';
      this.diagnostic = undefined;
    }
  }
  get(source?:RuntimeSource): Runtime | undefined {
    if (source) {
      const r = this.cache.get(source);
      if (r && (typeof r.entry==='string' || r.entry.valid())) return r;
      if (r) this.issue='changed';
      return;
    }
    return this.get('local') ?? this.get('bundled');
  }
  codexDiagnostic() {
    return this.get() ? undefined : this.diagnostic;
  }
  view() {
    const runtimes = [...this.cache.values()].filter(r=>this.get(r.source)).map(describeRuntime);
    const diagnostic = runtimes.length ? undefined : this.diagnostic;
    return { runtimes, engineIssue:this.issue, ...(diagnostic ? { codexDiagnostic: diagnostic } : {}), ...this.products.view() };
  }
}
