import { isAbsolute } from 'node:path';
import type { DispatchPage, DispatchRow, EngineDefaults } from '../../shared/external-dispatch.js';
import { sameBot, type BotKey } from '../../shared/identity.js';
import { modelLabel } from '../../shared/work-status.js';
import { digest, OperationError } from '../common/operations.js';
import type { MemoryDomain } from '../memory/domain-v2.js';
import type { MemoryKernel } from '../memory/op-log.js';
import { engineKey } from './peer.js';
import type { DispatchProviders } from './providers.js';
import type { Runtime } from './runtime.js';

type Preference = NonNullable<DispatchPage['preference']>;
type Choice = EngineDefaults['choices'][number];
type Confirmed = { preference: Preference; runtime?: Runtime; model?: string };
type Storage = Pick<MemoryKernel, 'domain' | 'epoch'>;

function read(domain: MemoryDomain, bot: BotKey) {
  const value = domain.table('external_engine_defaults').get(engineKey(bot));
  return value && sameBot(value.bot, bot) ? value : undefined;
}

// The Codex CLI reports its model at thread/start. Never take a model string from
// the client, override a new Host pin, or use a model from a different executable.
function codexModel(choice: Choice, runtime?: Runtime) {
  if (!runtime || choice.engine !== 'codex' || choice.source !== runtime.source ||
    choice.option !== runtime.generation || (runtime.model && runtime.model !== choice.model)) return;
  return modelLabel(choice.model);
}

// Older versions removed the preference on return to DSH. Only completed
// main-chat turns have a checked model. Never infer one from a task or its text.
function* storedTurns(domain: MemoryDomain) {
  for (const [, row] of domain.table('external_dispatches').entries()) yield row;
}

function priorTurns(rows: Iterable<DispatchRow>, bot: BotKey, sessionId: string, epoch: number) {
  const latest = new Map<string, DispatchRow>();
  for (const row of rows) {
    if (!sameBot(row.bot, bot) || row.sessionId !== sessionId || row.memoryEpoch !== epoch || row.group ||
      !row.chatId || !row.operationId || !row.timelineCommandId || row.state !== 'completed') continue;
    const key = row.connectionId ?? row.executor;
    const prior = latest.get(key);
    if (!prior || prior.createdAt < row.createdAt) latest.set(key, row);
  }
  return latest;
}

export function savedCodexModel({ domain, epoch }: Storage, bot: BotKey, runtime: Runtime, sessionId: string) {
  const choice = read(domain, bot)?.choices.find(c => c.engine === 'codex');
  let model = choice && codexModel(choice, runtime);
  if (!choice) {
    const prior = priorTurns(storedTurns(domain), bot, sessionId, epoch).get('codex');
    if (prior?.executor === 'codex' && prior.generation === runtime.generation && (!runtime.model || runtime.model === prior.engineModel))
      model = modelLabel(prior.engineModel);
  }
  if (!model || (runtime.engine && runtime.engine !== 'codex')) throw new OperationError('conflict');
  return model;
}

export function changedCodexAccount(domain: MemoryDomain, bot: BotKey, account: string, model: string) {
  const binding = read(domain, bot)?.codexBinding;
  return binding && binding !== digest([account, model]) ? true : undefined;
}

export function engineFormDefaults(
  { domain, epoch }: Storage, bot: BotKey, providers: DispatchProviders, sessionId: string, rows: DispatchRow[],
): EngineDefaults | undefined {
  const saved = read(domain, bot);
  const choices: Choice[] = (saved?.choices ?? []).map(c => c.engine === 'codex' && !codexModel(c, providers.codexChat(c.source))
    ? { engine: c.engine, source: c.source } : c);
  let latest: DispatchRow | undefined;
  for (const row of priorTurns(rows, bot, sessionId, epoch).values()) {
    const engine = row.executor;
    if (choices.some(c => c.engine === engine && c.connectionId === row.connectionId)) continue;
    const model = modelLabel(row.engineModel);
    if (!model || !isAbsolute(row.directory)) continue;
    const runtime = engine === 'codex'
      ? [providers.codexChat('local'), providers.codexChat('bundled')].find(r => r?.generation === row.generation)
      : providers.runtime.products.get(engine, row.generation);
    if (!runtime || runtime.generation !== row.generation || (runtime.model && runtime.model !== model) ||
      (runtime.engine ?? 'codex') !== engine || runtime.acp?.record.id !== row.connectionId ||
      (engine === 'acp' && !runtime.acp?.live)) continue;
    choices.push({ engine, connectionId: row.connectionId, source: runtime.source, auth: runtime.profile?.auth,
      option: engine === 'acp' ? undefined : row.generation, model });
    if (!latest || latest.createdAt < row.createdAt) latest = row;
  }
  const directory = saved?.directory ?? latest?.directory;
  return directory && choices.length ? { directory, choices } : undefined;
}

// Called under the Bot queue only after the real binding was committed. Fold an
// older installation's active choice in before replacing it or returning to DSH.
export async function rememberEngines({ domain, epoch }: Storage, bot: BotKey, sessionId: string, selections: Confirmed[]) {
  const saved = read(domain, bot);
  let choices = saved?.choices ?? [];
  let codexBinding = saved?.codexBinding;
  let directory = saved?.directory;
  for (const { preference, runtime, model } of selections) {
    if (!sameBot(preference.bot, bot)) continue;
    directory = preference.directory;
    const engine = preference.engine ?? 'codex';
    const { connectionId, runtimeFingerprint } = preference;
    const source = preference.source ?? 'bundled';
    const matches = (c: Choice) => c.engine === engine && c.connectionId === connectionId;
    const old = choices.find(matches);
    // A cold/closed thread may no longer report a model. Keep the checked value.
    if (!runtime && old && old.source === source && (engine === 'acp' || old.option === runtimeFingerprint)) continue;
    // A pre-upgrade active binding may outlive its process. Only its own
    // completed turn can fill in a missing model when retiring that binding.
    const prior = !runtime && !model && engine !== 'acp'
      ? priorTurns(storedTurns(domain), bot, sessionId, epoch).get(engine) : undefined;
    const checked = prior && prior.chatId === preference.id && prior.generation === runtimeFingerprint
      ? prior.engineModel : undefined;
    const choice: Choice = {
      engine, connectionId, source,
      // ACP live options are short-lived. Match a model only within the same ready connection.
      option: engine === 'acp' ? undefined : runtimeFingerprint,
      auth: runtime?.profile?.auth,
      model: engine === 'acp' && !runtime?.acp?.live ? undefined : modelLabel(model ?? checked),
    };
    if (engine === 'codex') codexBinding = preference.accountBinding;
    choices = [choice, ...choices.filter(c => !matches(c))];
  }
  if (directory && (directory !== saved?.directory || choices !== saved.choices)) {
    await domain.table('external_engine_defaults').put(engineKey(bot), { bot, directory, choices, codexBinding });
  }
}
