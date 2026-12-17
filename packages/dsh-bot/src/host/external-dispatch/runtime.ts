import { directEngineHost } from './local-program.js';
import { ProductDirectory } from './products.js';
import type { Executor } from '../../shared/external-dispatch.js';
import { OPERATION_CODES } from '../../shared/operation-errors.js';
import type { Context } from '@deepseek-ai/cordis';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join, isAbsolute, dirname } from 'node:path';
import { readdir, realpath } from 'node:fs/promises';
import type { DispatchPage, RuntimeSource } from '../../shared/external-dispatch.js';
import { digest, OperationError } from '../common/operations.js';
import type { Config } from '../registry-config.js';
import { codexCliVersion, resolveOfficial } from './official.js';
import { verifyProgram, type LocalProgram } from './local-program.js';

type Settings = Config['externalDispatch'];
export type Runtime = { acp?:import('./acp-program.js').AcpBinding; profile?:import("./cli-profile.js").CliProfile; project?: import('./project-snapshot.js').ProjectScope; engine?:Executor; entry: LocalProgram | string; generation: string; model?: string; version: string;
  source: RuntimeSource; location: string; mode: 'never' };
export function describeRuntime(r: Runtime) {
  return { ...(r.acp?{connectionId:r.acp.record.id,engineName:r.acp.record.name}:{}), ...(r.engine ? {engine:r.engine} : {}), source:r.source, version:r.version, location:r.location };
}
async function localPath(ctx: Context, path?: string) {
  if (path !== undefined) {
    if (!isAbsolute(path)) throw new OperationError('codex-unsupported');
    return path;
  }
  const detected = await ctx.get('subprocess')?.resolveExecutable('codex').catch(()=>undefined);
  if (detected && !detected.includes('.app/Contents/')) return detected;
  // Finder launches often have no shell PATH. Never source nvm or guess among multiple installations.
  const base = join(homedir(),'.nvm/versions/node');
  const folders = await readdir(base).catch(()=>[]);
  const candidates = await Promise.all(folders.filter(v=>/^v\d+\.\d+\.\d+$/.test(v)).map(async v=>{
    const file = join(base,v,'bin/codex');
    return await realpath(file).catch(()=>undefined) ? file : undefined;
  }));
  const found = candidates.filter(Boolean);
  if (found.length !== 1 || !found[0]) {
    if (detected) return detected;
    throw new OperationError('codex-not-installed');
  }
  return found[0];
}

/** Passive discovery never spawns a process. Explicit probes run only the selected CLI. The profile owns the source policy. */
export class CodexRuntimeResolver {
  readonly products = new ProductDirectory();
  private cache = new Map<RuntimeSource,Runtime>();
  private pending?: Promise<void>;
  private scanning=false;
  private issue: DispatchPage['engineIssue'];
  discover(ctx:Context, config:Settings, refresh=false,probe?:Executor,signal?:AbortSignal): Promise<void> {
    if (probe && this.scanning && this.pending) return this.pending.then(()=>this.discover(ctx,config,true,probe,signal));
    if (!this.pending || (refresh && !this.scanning)) {
      this.scanning=true;
      this.pending = Promise.all([this.scan(ctx,config),this.products.scan(ctx,config,probe,signal)]).then(()=>{}).catch(()=>{
        this.cache.clear();
        this.issue='unsupported';
      }).finally(()=>{this.scanning=false;});
    }
    return this.pending;
  }
  private async scan(ctx:Context, config:Settings) {
    const {source='auto',path} = config.codexRuntime ?? {};
    const services = ctx.get('pluginPackages') as {resolution?:{entries:{scope:string;name:string;version?:string}[]}} | undefined;
    const host = services?.resolution?.entries.find(e=>
      e.scope==='installation' && e.name==='@deepseek-ai/dsh-subagent')?.version;
    const direct = directEngineHost(host) && process.platform==='darwin' && process.arch==='arm64';
    const next = new Map<RuntimeSource, Runtime>();
    const model = config.codexModel?.trim() || undefined;
    const add = (kind:RuntimeSource, entry:Runtime['entry'], location:string) => {
      const version = typeof entry==='string' ? codexCliVersion : entry.version;
      const stamp = typeof entry==='string' ? entry : [entry.file,entry.stamp];
      const generation = [kind,version,digest([host,model,kind,stamp])].join(':');
      next.set(kind,{ entry, version, generation, source:kind, location, model, mode:'never' });
    };
    let failed = false;
    if (direct && source!=='bundled') {
      try {
        const file = await localPath(ctx,path);
        const program = await verifyProgram(file);
        add('local',program, file.includes('/.nvm/')?'nvm · …/bin/codex':'…/bin/codex');
      } catch (error) { failed = !(error instanceof OperationError && error.code===OPERATION_CODES['codex-not-installed']); }
    }
    if (source!=='local' && path===undefined) {
      try {
        const extension = await resolveOfficial(ctx,'codex',d=>{if(d.reason!=='host' && d.reason!=='missing')failed=true;});
        if (extension) {
          let entry: Runtime['entry'] = extension.entry;
          if (direct) {
            const manifest = createRequire(entry).resolve('@openai/codex/package.json');
            entry = await verifyProgram(join(dirname(manifest),'bin/codex.js'));
            if (entry.version !== codexCliVersion) throw new OperationError('codex-unsupported');
          }
          add('bundled',entry,'@deepseek-ai/dsh-subagent-codex · '+extension.version);
        }
      } catch { failed = true; }
    }
    this.cache = next;
    this.issue = next.size ? undefined : failed ? 'unsupported':'missing';
  }
  get(source?:RuntimeSource) {
    const r = source ? this.cache.get(source) : this.cache.get('local') ?? this.cache.get('bundled');
    if (r && (typeof r.entry==='string' || r.entry.valid())) return r;
    if (r) this.issue='changed';
  }
  view() {
    const runtimes = [...this.cache.values()].filter(r=>this.get(r.source)).map(describeRuntime);
    return { runtimes, engineIssue:this.issue, ...this.products.view() };
  }
}
