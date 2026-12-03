import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-llm';
import { DshBotError } from '../errors.js';

type Catalog = Pick<Context['llm'], 'listProviders' | 'listModels'>;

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
export async function assertBotRoute(llm: Catalog, botId: string, route: { provider: string; model: string }): Promise<void> {
  try {
    if (!llm.listProviders().some(provider => provider.id === route.provider))
      throw new Error(`Provider '${route.provider}' is unavailable`);
    if (!(await llm.listModels(route.provider)).some(model => model.id === route.model))
      throw new Error(`Model '${route.model}' is not advertised by provider '${route.provider}'`);
  } catch (cause) {
    throw new DshBotError('bot/preset-failed',
      `Bot '${botId}' model '${route.provider}/${route.model}' is unavailable: ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause });
  }
}

/** Same advertised-catalog rule the Bot preset applies before it uses a Bot model. */
export async function routeAdvertised(llm: Catalog, route: { provider: string; model: string }): Promise<boolean> {
  if (!llm.listProviders().some(provider => provider.id === route.provider)) return false;
  try { return (await llm.listModels(route.provider)).some(model => model.id === route.model); }
  catch { return false; }
}
