import type { Context } from '@deepseek-ai/cordis';
import type { AgentOptions } from '@deepseek-ai/dsh-agent';
import { ReasoningEffortId } from '@deepseek-ai/dsh-llm';
import type { BotRecord } from '../../shared/schema.js';
import { DshBotError } from '../errors.js';

type Catalog = Pick<Context['llm'], 'listProviders' | 'listModels'>;

export interface BotAgentRoute extends AgentOptions {
  provider: string;
  model: string;
}

/** Narrow an optional or stubbed llm service to the public catalog contract. */
export function isModelCatalog(value: unknown): value is Catalog {
  return typeof value === 'object' && value !== null
    && typeof (value as Partial<Catalog>).listProviders === 'function'
    && typeof (value as Partial<Catalog>).listModels === 'function';
}

/** Native subagent AgentOptions derived from a Bot's configured default model.
 * Returns undefined when the Bot has no configured model so native delegation
 * preserves parent route inheritance. Explicit undefined on reasoningEffort
 * clears any same-route effort inherited from the parent's creation options. */
export function botAgentOptions(bot: Pick<BotRecord, 'model'>): BotAgentRoute | undefined {
  const model = bot.model;
  if (!model) return undefined;
  return {
    provider: model.provider,
    model: model.model,
    reasoningEffort: model.reasoningEffort === undefined ? undefined : ReasoningEffortId(model.reasoningEffort),
  };
}

/** Model routes the Host advertises, as `provider/model`, through the public llm catalog only.
 * A catalog lookup may call an adapter; a provider that fails to list is skipped, not guessed. */
export async function availableRoutes(llm: Catalog | undefined, limit = 12): Promise<string[]> {
  if (!llm) return [];
  const routes: string[] = [];
  for (const provider of llm.listProviders()) {
    let models: readonly { id: string }[];
    try { models = await llm.listModels(provider.id); } catch { continue; }
    for (const model of models) {
      routes.push(`${provider.id}/${model.id}`);
      if (routes.length >= limit) return routes;
    }
  }
  return routes;
}

/** The Bot preset's refusal of a Bot model the Host does not advertise. A catalog failure refuses too. */
export async function assertBotRoute(
  llm: Catalog,
  botId: string,
  route: { provider: string; model: string },
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  let onAbort: (() => void) | undefined;
  const aborted = signal
    ? new Promise<never>((_resolve, reject) => {
        onAbort = () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
        signal.addEventListener('abort', onAbort, { once: true });
      })
    : undefined;
  try {
    if (!llm.listProviders().some(provider => provider.id === route.provider))
      throw new Error(`Provider '${route.provider}' is unavailable`);
    const listed = llm.listModels(route.provider);
    if (aborted) void listed.catch(() => {});
    const models = aborted ? await Promise.race([listed, aborted]) : await listed;
    signal?.throwIfAborted();
    if (!models.some(model => model.id === route.model))
      throw new Error(`Model '${route.model}' is not advertised by provider '${route.provider}'`);
  } catch (cause) {
    if (signal?.aborted) throw cause;
    throw new DshBotError('bot/preset-failed',
      `Bot '${botId}' model '${route.provider}/${route.model}' is unavailable: ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause });
  } finally {
    if (signal && onAbort) signal.removeEventListener('abort', onAbort);
  }
}

/** Same advertised-catalog rule the Bot preset applies before it uses a Bot model. */
export async function routeAdvertised(llm: Catalog, route: { provider: string; model: string }): Promise<boolean> {
  if (!llm.listProviders().some(provider => provider.id === route.provider)) return false;
  try { return (await llm.listModels(route.provider)).some(model => model.id === route.model); }
  catch { return false; }
}
