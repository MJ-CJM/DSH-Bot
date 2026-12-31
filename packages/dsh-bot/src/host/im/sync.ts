import { hasCredential } from '../../shared/secrets.js';
import type { ChannelPlatforms } from './platforms.js';
import { desktopPrefix, syncInput, type SyncInput, type SyncRoute, type SyncView } from '../../shared/channel-chat.js';
import { sameBot } from '../../shared/identity.js';
import type { DshBotRegistry } from '../registry.js';
import { digest } from '../common/operations.js';
import { id } from '../bot-computer/protocol.js';
import {
  assertAllowed,
  bindingKey,
  findRule,
  sessionKey,
  syncKey,
  type Binding,
  type Row,
  type Rule,
  type Store,
} from './contract.js';
import { control } from './policy.js';
import { desktopText, safeReply } from './replies.js';

type Candidate = { app: Binding; summary: SyncRoute; source: Row; rule: Rule };
export const mainOf = (registry: DshBotRegistry, app: Binding) =>
  registry.mainSessions?.boundSessionId(app.bot.botId, app.bot.botCreatedAt);

export function validateSource(store: Store, app: Binding, row: Row, main: string) {
  const source = store.table('messages').get(row.key);
  const link = store.table('timeline').get(row.key);
  const e = row.event;
  const rule = findRule(app, e);
  if (
    !rule ||
    rule.person.id !== row.person.id ||
    !source ||
    source.desktop ||
    !link ||
    link.main !== main ||
    !sameBot(link.bot, app.bot) ||
    link.generation !== app.generation ||
    !app.active ||
    row.generation !== app.generation ||
    !sameBot(app.bot, row.bot) ||
    e.channel !== app.platform ||
    e.fingerprint !== app.account.fingerprint ||
    e.botId !== app.account.botId ||
    e.messageId !== e.reply.messageId ||
    e.actor.id !== e.reply.actorId ||
    e.conversation.id !== e.reply.conversationId ||
    (e.conversation.kind === 'group' && !e.mentionedAccount) ||
    row.key !== digest([e.channel, e.fingerprint, e.messageId]) ||
    (rule.policy.expires ?? Infinity) <= Date.now()
  )
    return;
  return rule;
}

// Use only genuine inbound routes. A desktop turn can never become an anchor
// for another send, including after a crash or a change of account.
function syncTargets(
  store: Store,
  apps: Binding[],
  platforms: ChannelPlatforms,
  connected: (app: Binding) => boolean,
  main: string,
  cutoff: number
) {
  const targets = new Map<string, Candidate>();
  const index = new Map(apps.map((app) => [app.generation, app]));
  assertAllowed(index.size === apps.length);
  for (const [, source] of store.table('messages').entries()) {
    const app = index.get(source.generation);
    if (!app || source.desktop || source.at < cutoff) continue;
    const adapter = platforms.get(app.platform);
    if (!adapter) continue;
    const rule = validateSource(store, app, source, main);
    if (!rule) continue;
    const e = source.event,
      route = syncKey(main, app, e, rule);
    if ((targets.get(route)?.source.at ?? -1) >= source.at) continue;
    const name = rule.person.name;
    const kind = e.conversation.kind === 'dm' ? 'dm' : e.reply.threadId ? 'topic' : 'group';
    if (!adapter.info.scopes.includes(kind)) continue;
    const primary = store.table('defaults').get(bindingKey(app.bot))?.primary;
    targets.set(route, {
      app,
      source,
      rule,
      summary: {
        id: route,
        kind,
        online: connected(app),
        channel: platforms.label(app, apps),
        maxText: adapter.info.maxText - desktopPrefix.length,
        primary: kind === 'dm' && primary?.channelId === app.generation && primary.subjectId === rule.person.id,
        ...(name && !hasCredential(name) ? { name } : {}),
      },
    });
  }
  return targets;
}

export async function submitFromDesktop(
  input: SyncInput,
  store: Store,
  registry: DshBotRegistry,
  platforms: ChannelPlatforms,
  connected: (app: Binding) => boolean,
  verify: (entry: Row) => void,
  accepted: (entry: Row) => void
): Promise<SyncView> {
  const request = syncInput.parse(input);
  const main = request.sessionId;
  const matches = Array.from(store.table('bindings').entries(), ([, b]) => b).filter(
    (b) => b.active && mainOf(registry, b) === main && registry.botSnapshot(b.bot.botId, b.bot.botCreatedAt)
  );
  const first = matches[0];
  assertAllowed(!first || matches.every((app) => sameBot(first.bot, app.bot)));
  const config = registry.config.messageChannels;
  if (!first || !config) {
    assertAllowed(request.kind === 'routes');
    return { routes: [], available: false };
  }
  const now = Date.now();
  const targets = syncTargets(store, matches, platforms, connected, main, now - config.retentionDays * 86400000);
  const view: SyncView = { available: matches.some(connected), routes: Array.from(targets.values(), (v) => v.summary) };
  if (request.kind === 'routes') return view;
  const { text, nonce, route } = request;
  const key = digest(['desktop', main, nonce]);
  const messages = store.table('messages');
  const previous = messages.get(key);
  if (previous) {
    assertAllowed(
      previous.desktop?.main === main &&
        previous.desktop.route === route &&
        previous.text === text &&
        matches.some((app) => previous.generation === app.generation && sameBot(previous.bot, app.bot))
    );
    return { ...view, accepted: key };
  }
  const target = targets.get(route);
  assertAllowed(
    target?.summary.online &&
      target.summary.maxText &&
      text.length <= target.summary.maxText &&
      safeReply(desktopText(text)) &&
      !text.includes('\0') &&
      !/DSH-[0-9A-F]{12}|@_user_\d+|@所有人|@all\b/i.test(text.normalize('NFKC'))
  );
  const { app, source, rule } = target;
  const cmd = control(text);
  assertAllowed(cmd || rule.policy.modes.chat !== 'deny' || rule.policy.modes.task !== 'deny');
  // Preserve only the verified routing envelope. Never extend the original
  // prompt's retention by copying it to a later desktop turn.
  const event = { ...source.event, text: 'DSH', mentions: [] };
  const session = sessionKey(app, event, rule);
  let at = now;
  for (const [, other] of messages.entries()) if (other.session === session) at = Math.max(at, other.at + 1);
  const row: Row = {
    key,
    request: id(),
    generation: app.generation,
    bot: app.bot,
    rule: rule.version,
    session,
    person: rule.person,
    desktop: { anchor: source.key, main, route },
    event,
    at,
    text,
    state: 'received',
    delivery: 'none',
    calls: 0,
    deadline: Math.min(now + rule.policy.ttlMinutes * 60000, rule.policy.expires ?? Infinity),
  };
  verify(row);
  await messages.put(key, row);
  accepted(row);
  return { ...view, accepted: key };
}
