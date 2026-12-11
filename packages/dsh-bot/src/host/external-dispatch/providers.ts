import type { Context } from '@deepseek-ai/cordis';
import type { SubagentProvider, SubagentRuntime } from '@deepseek-ai/dsh-subagent';
import { executorIds, type Executor } from '../../shared/external-dispatch.js';
import { mountOfficial, type OfficialBinding } from './official.js';

export type ProviderVerification = (id: Executor, provider: SubagentProvider) => string | undefined;

export class DispatchProviders {
  private bindings = new Map<Executor, OfficialBinding>();
  private releases: (() => unknown)[] = [];
  private mounting?: Promise<void>;
  private closed = false;
  constructor(private native: () => SubagentRuntime | undefined,
    private verification: ProviderVerification = () => undefined) {}
  mount(ctx: Context, config: { codexModel?: string; claudeCodeModel?: string }) {
    this.mounting ??= Promise.all(executorIds.map(async id => {
      try {
        const release = await mountOfficial(ctx, id, (id === 'codex' ? config.codexModel : config.claudeCodeModel)?.trim() || undefined, value => {
          if (value && !this.closed) this.bindings.set(id, value);
          else this.bindings.delete(id);
        });
        if (release) this.releases.push(release);
      } catch { ctx.logger.warn('[dsh-bot] Official dispatch connector unavailable', { id }); }
    })).then(() => {});
    return this.mounting;
  }
  async close() {
    this.closed = true;
    this.bindings.clear();
    await this.mounting;
    await Promise.allSettled(this.releases.splice(0).map(release => release()));
  }
  lookup(id: Executor) {
    const official = this.bindings.get(id);
    if (official) return { status: 'verified' as const, ...official };
    const provider = this.native()?.getProvider(id);
    if (!provider) return { status: 'absent' as const };
    const generation = this.verification(id, provider);
    if (!generation || provider.name !== id || provider.inheritsParentContext || provider.prepareContinuable || !provider.start)
      return { status: 'unverified' as const };
    return { status: 'verified' as const, provider, generation, version: undefined, mode: undefined, model: undefined };
  }
  codexChat() { return this.bindings.get('codex'); }
  list() { return executorIds.map(executor => ({ executor, status: this.lookup(executor).status })); }
}
