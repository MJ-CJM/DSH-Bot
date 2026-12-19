import { CodexRuntimeResolver, type Runtime } from './runtime.js';
import type { RuntimeSource } from '../../shared/external-dispatch.js';
import type { Context } from '@deepseek-ai/cordis';
import type { SubagentProvider, SubagentRuntime } from '@deepseek-ai/dsh-subagent';
import { taskExecutorIds, type Executor, type ConnectorDiagnostic } from '../../shared/external-dispatch.js';
import { mountOfficial, type OfficialBinding } from './official.js';

export type ProviderVerification = (id: Executor, provider: SubagentProvider) => string | undefined;

export function resolveEngine(providers: DispatchProviders, engine: Executor = 'codex', source?:RuntimeSource,option?:string): Runtime | undefined {
  return engine === 'codex' ? providers.codexChat(source)
    : source === 'local' ? providers.runtime.products.get(engine,option) : undefined;
}

export class DispatchProviders {
  private issues = new Map<Executor, ConnectorDiagnostic>();
  private productGeneration=new Map<Executor,string>();
  private bindings = new Map<Executor, OfficialBinding>();
  private releases = new Map<Executor, () => unknown>();
  private mounting?: Promise<void>;
  private closed = false;
  constructor(private native: () => SubagentRuntime | undefined,
    private verification: ProviderVerification = () => undefined) {}
  mount(ctx: Context, config: { codexModel?: string; claudeCodeModel?: string }, refresh = false) {
    const changed = (['opencode','claude-code'] as const).some(id=>this.productGeneration.get(id)!==this.runtime.products.get(id)?.generation);
    if ((refresh || (this.mounting && changed)) && !this.closed) {
      // Retry missing registrations without disturbing a live, attested object.
      const previous = this.mounting;
      this.mounting = previous?.then(() => this.mountMissing(ctx, config)) ?? this.mountMissing(ctx, config);
    }
    this.mounting ??= this.mountMissing(ctx, config);
    return this.mounting;
  }
  private mountMissing(ctx: Context, config: { codexModel?: string; claudeCodeModel?: string }) {
    return Promise.all(taskExecutorIds.map(async id => {
      const product=this.runtime.products.get(id);
      if (this.productGeneration.has(id) && this.productGeneration.get(id)!==product?.generation) this.bindings.delete(id);
      if (this.closed || this.bindings.has(id) || (id !== 'codex' && id !== 'claude-code' && !this.runtime.products.has(id))) return;
      try {
        const releasePrevious = this.releases.get(id);
        if (releasePrevious) { await releasePrevious(); this.releases.delete(id); }
        if (this.closed) return;
        this.issues.delete(id);
        const release = await mountOfficial(ctx, id, (id === 'codex' ? config.codexModel : config.claudeCodeModel)?.trim() || undefined, value => {
          if (value && !this.closed) {
            this.issues.delete(id);
            if(product)this.productGeneration.set(id,product.generation);
            this.bindings.set(id, value);
          }
          else this.bindings.delete(id);
        }, issue => this.issues.set(id, issue),product);
        if (release) this.releases.set(id, release);
      } catch { ctx.logger.warn('[dsh-bot] Official dispatch connector unavailable', { id }); }
    })).then(() => {});
  }
  async close() {
    this.closed = true;
    this.bindings.clear();
    await this.mounting;
    await Promise.allSettled([...this.releases.values()].map(release => release()));
    this.releases.clear();
  }
  lookup(id: Executor) {
    const official = this.bindings.get(id);
    if(this.productGeneration.has(id) && this.productGeneration.get(id)!==this.runtime.products.get(id)?.generation)
      return {status:'unverified' as const};
    if (official) return { status: 'verified' as const, ...official };
    const provider = this.native()?.getProvider(id);
    if (!provider) return { status: 'absent' as const };
    const generation = this.verification(id, provider);
    if (!generation || provider.name !== id || provider.inheritsParentContext || provider.prepareContinuable || !provider.start)
      return { status: 'unverified' as const };
    return { status: 'verified' as const, provider, generation, version: undefined, mode: undefined, model: undefined };
  }
  readonly runtime = new CodexRuntimeResolver();
  codexChat(source?:RuntimeSource) { return this.runtime.get(source); }
  get checked() { return !!this.mounting; }
  list() {
    return taskExecutorIds.filter(id=>id==='codex'||id==='claude-code'||this.runtime.products.has(id)).map(executor => {
      const { status,version } = this.lookup(executor);
      return { executor, status, version, diagnostic: status === 'verified' ? undefined : this.issues.get(executor) };
    });
  }
}
