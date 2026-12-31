import { z } from 'zod';
import { defineDomain, domainTable, type Domain } from '@deepseek-ai/dsh-storage-domain';
import { botKeySchema } from '../../shared/identity.js';
import { checksum, uid, fileName } from '../../shared/computer.js';
import {
  botMainId,
  deliveryPhase,
  deliveryState,
  channelAccount,
  channelAlias,
  platformId,
  identifier,
  recordSummary,
  ruleSummary,
  subject,
} from '../../shared/channels.js';
import { digest, OperationError } from '../common/operations.js';
import { hasCredential } from '../../shared/secrets.js';

const route = z.strictObject({
  messageId: identifier,
  conversationId: identifier,
  actorId: identifier,
  threadId: identifier.optional(),
  rootId: identifier.optional(),
  parentId: identifier.optional(),
});
const event = z.object({
  version: z.literal(1),
  channel: platformId,
  botId: identifier,
  fingerprint: checksum,
  eventId: identifier,
  messageId: identifier,
  actor: z.object({ kind: z.literal('user'), id: identifier, name: z.string().max(512).optional() }),
  conversation: z.object({ kind: z.enum(['group', 'dm']), id: identifier }),
  mentions: z.array(z.object({ id: identifier, key: identifier })).max(50),
  mentionedAccount: z.boolean(),
  text: z.string().max(16000).min(1),
  at: z.string().datetime(),
  reply: route,
});
export type Event = z.infer<typeof event>;
export interface ImService {
  contractVersion: number;
  inboundVersion: number;
  listBots(): Promise<{ botId: string; channel: string }[]>;
  describeBot(botId: string): Promise<unknown>;
  consumeInbound(
    botId: string,
    options: {
      expectedFingerprint: string;
      signal: AbortSignal;
      onEvent: (value: unknown, ctx: { signal: AbortSignal }) => Promise<{ accepted: boolean }>;
    }
  ): Promise<() => void>;
  replyChecked(
    botId: string,
    reply: Event['reply'],
    text: string,
    options: { expectedFingerprint: string; signal: AbortSignal }
  ): Promise<unknown>;
}
export function asService(v: unknown): ImService | undefined {
  const svc = v as Partial<ImService> | undefined;
  if (
    svc?.contractVersion !== 1 ||
    svc.inboundVersion !== 1 ||
    ![svc.describeBot, svc.listBots, svc.consumeInbound, svc.replyChecked].every((x) => typeof x === 'function')
  )
    return;
  return svc as ImService;
}
export async function describe(im: ImService, botId: string, platform: string) {
  const account = z
    .object({
      version: z.literal(1),
      channel: z.literal(platform),
      botId: z.literal(botId),
      account: z.object({ fingerprint: checksum, name: z.string().max(512).optional() }),
      connected: z.boolean(),
      capabilities: z.array(z.string()),
    })
    .parse(await im.describeBot(botId));
  return channelAccount.parse({
    ...account.account,
    botId,
    connected: account.connected,
    ready: ['exclusive-text-consumer', 'reply-text-checked'].every((s) => account.capabilities.includes(s)),
  });
}
export const routeSelection = z.strictObject({ provider: identifier, model: identifier });
export const rule = ruleSummary.extend({
  selection: routeSelection,
  root: z.strictObject({ root: z.string(), inode: z.number(), device: z.number() }).optional(),
  computer: z.strictObject({ id: uid, revision: z.int(), steps: z.int().min(1).max(20) }).optional(),
  since: z.int(),
});
export type Rule = z.infer<typeof rule>;
export const appBinding = z.strictObject({
  bot: botKeySchema,
  revision: z.int().positive(),
  generation: uid,
  account: channelAccount,
  alias: channelAlias.optional(),
  // Before the platform registry there was only this one stored format.
  platform: platformId.default('feishu'),
  active: z.boolean(),
  linkedAt: z.int(),

  pair: z
    .strictObject({ digest: checksum, expires: z.int(), since: z.int(), candidate: subject.optional() })
    .optional(),
  rules: z.array(rule).max(200),
});
export type Binding = z.infer<typeof appBinding>;
export const choice = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('chat'), answer: z.string().trim().min(1).max(16000) }),
  z.strictObject({ action: z.literal('task') }),
  z.strictObject({ action: z.literal('computer') }),
  z.strictObject({ action: z.literal('read'), alias: identifier, file: fileName }),
  z.strictObject({ action: z.literal('create'), alias: identifier, file: fileName }),
  z.strictObject({ action: z.literal('write'), alias: identifier, file: fileName }),
  z.strictObject({
    action: z.enum(['status', 'cancel']),
    ticket: z
      .string()
      .regex(/^T[0-9]+$/)
      .optional(),
  }),
  z.strictObject({ action: z.literal('reset') }),
]);
export type Choice = z.infer<typeof choice>;
export const row = recordSummary.extend({
  event,
  bot: botKeySchema,
  generation: uid,
  rule: uid,
  session: checksum,
  deadline: z.int(),
  request: uid,
  target: checksum.optional(),
  decision: choice.optional(),
  reviewed: z.boolean().optional(),
  reserved: z.int().nonnegative().optional(),
  notice: z.string().max(4000).optional(),
  sendingPhase: deliveryPhase.optional(),
  // Desktop turns retain the verified source route, never a synthetic inbound event.
  desktop: z.strictObject({ anchor: checksum, main: botMainId, route: checksum }).optional(),
  actionAt: z.int().optional(),
});
export type Row = z.infer<typeof row>;
export const channelDomain = defineDomain({
  // Keep the original storage name so existing installations upgrade in place.
  name: 'dsh_bot_feishu',
  version: 1,
  tables: {
    bindings: domainTable(appBinding),
    messages: domainTable(row),
    defaults: domainTable(
      z.strictObject({
        version: z.int().nonnegative(),
        primary: z.strictObject({ channelId: uid, subjectId: uid }).optional(),
      })
    ),
    timeline: domainTable(z.strictObject({ main: botMainId, bot: botKeySchema, generation: uid })),
    counters: domainTable(z.strictObject({ last: z.int().nonnegative() })),
    deliveries: domainTable(
      z.strictObject({ key: checksum, hash: checksum, phase: z.string(), state: deliveryState, time: z.int() })
    ),
  },
});
export type Store = Domain<typeof channelDomain>;
export const isActive = (r: Row) =>
  ['received', 'planning', 'waiting', 'queued', 'running', 'stopping'].includes(r.state);
export function parseEvent(raw: unknown, binding: Binding, maxAgeMs: number, now = Date.now()) {
  const parsed = event.safeParse(raw);
  if (!parsed.success) return;
  const e = parsed.data;
  const time = Date.parse(e.at);
  if (
    !binding.active ||
    e.channel !== binding.platform ||
    e.botId !== binding.account.botId ||
    e.fingerprint !== binding.account.fingerprint ||
    e.messageId !== e.reply.messageId ||
    e.conversation.id !== e.reply.conversationId ||
    e.actor.id !== e.reply.actorId ||
    time < binding.linkedAt ||
    time < now - maxAgeMs ||
    time > now + 30000 ||
    hasCredential(e.text)
  )
    return;
  let text = e.text.trim();
  if (e.conversation.kind === 'group') {
    const key = e.mentions[0]?.key;
    if (
      !e.mentionedAccount ||
      e.mentions.length !== 1 ||
      !key ||
      !text.includes(key) ||
      key === '@_all' ||
      text.split(key).length !== 2
    )
      return;
    text = text.replace(key, '').trim();
  }
  if (!text) return;
  return { e, text, key: digest([e.channel, e.fingerprint, e.messageId]), time };
}
export const bindingKey = (bot: Binding['bot']) => digest([bot.botId, bot.botCreatedAt]);
// Old installations indexed their single link by Bot. New links are indexed
// directly by their random generation, which changes on every rebind.
export function channelFor(store: Store, source: Pick<Row, 'bot' | 'generation'>) {
  const table = store.table('bindings');
  const current = table.get(source.generation) ?? table.get(bindingKey(source.bot));
  return current?.generation === source.generation &&
    current.bot.botId === source.bot.botId &&
    current.bot.botCreatedAt === source.bot.botCreatedAt
    ? current
    : undefined;
}

export const findRule = (app: Binding, e: Event) =>
  app.rules.find(
    (r) =>
      r.person.actor === e.actor.id &&
      r.person.kind === e.conversation.kind &&
      r.person.conversation === e.conversation.id
  );
export const sessionKey = (app: Binding, e: Event, policy: Rule) =>
  digest([
    app.bot.botId,
    app.bot.botCreatedAt,
    app.generation,
    e.fingerprint,
    e.conversation.kind,
    e.conversation.id,
    e.reply.threadId ?? '',
    e.actor.id,
    policy.version,
  ]);
export const syncKey = (main: string, app: Binding, e: Event, rule: Rule) =>
  digest(['sync', main, sessionKey(app, e, rule), rule.person.id]);

export function assertAllowed(ok: unknown): asserts ok {
  if (!ok) throw new OperationError('approval-denied');
}
