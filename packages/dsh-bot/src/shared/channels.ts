import { z } from 'zod';
import { hasCredential } from './secrets.js';
import { botKeySchema } from './identity.js';
import { checksum, uid } from './computer.js';

export const identifier = z.string().trim().min(1).max(512);
export const platformId = z.string().regex(/^[a-z][a-z0-9-]{0,47}$/);
export const localizedText = z.strictObject({ zh: identifier, en: z.string().trim().min(1).max(1600) });
export const platformInfo = z.strictObject({
  id: platformId,
  name: localizedText,
  setup: localizedText,
  takeover: localizedText,
  trust: localizedText,
  scopes: z
    .array(z.enum(['dm', 'group', 'topic']))
    .min(1)
    .max(3),
  maxText: z.int().min(64).max(4000),
  availability: z.enum(['missing', 'incompatible', 'ready']).optional(),
});
export type PlatformInfo = z.infer<typeof platformInfo>;
// Group screens need the binding count, never account names, addresses or grants.
export const channelRoster = z.array(
  z.strictObject({ bot: botKeySchema, platform: platformId, name: localizedText, count: z.int().positive() })
);
export type ChannelRoster = z.infer<typeof channelRoster>;
export const channelAlias = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u)
  .refine((value) => !hasCredential(value) && !/DSH-[0-9A-F]{12}/i.test(value.normalize('NFKC')));
export const channelLabel = z.strictObject({
  alias: channelAlias.optional(),
  shortId: z
    .string()
    .regex(/^[a-f0-9]{6,32}$/)
    .optional(),
  id: uid,
  platform: platformId,
  name: localizedText,
  account: identifier,
});
export type ChannelLabel = z.infer<typeof channelLabel>;
export const connectionState = z.enum([
  'off',
  'missing',
  'incompatible',
  'connecting',
  'connected',
  'disconnected',
  'conflict',
  'changed',
  'error',
]);
export const channelAccount = z.strictObject({
  botId: identifier,
  name: z.string().max(512).optional(),
  fingerprint: checksum.optional(),
  connected: z.boolean(),
  ready: z.boolean(),
});
export const subject = z.strictObject({
  id: uid,
  kind: z.enum(['dm', 'group']),
  actor: identifier,
  name: z.string().max(512).optional(),
  conversation: identifier,
});
export type Subject = z.infer<typeof subject>;
export const decision = z.enum(['allow', 'ask', 'deny']);
export const ruleModes = z.strictObject({
  chat: decision,
  task: decision,
  status: decision,
  cancel: decision,
  computer: decision,
  read: decision,
  create: decision,
  write: decision,
});
export type Modes = z.infer<typeof ruleModes>;
export type Permission = keyof Modes;
export const policy = z.strictObject({
  modes: ruleModes,
  install: z.boolean(),
  reply: z.enum(['status', 'summary', 'text']),
  role: z.string().max(3000),
  daily: z.int().min(1).max(1000),
  modelCalls: z.int().min(1).max(2000),
  ttlMinutes: z.int().min(1).max(120),
  expires: z.int().positive().optional(),
  project: z.strictObject({ alias: z.string().trim().min(1).max(80), directory: z.string().max(500) }).optional(),
});
export type Policy = z.infer<typeof policy>;
export const defaultPolicy = (task: boolean): Policy => ({
  modes: {
    chat: 'allow',
    task: task ? 'allow' : 'deny',
    status: task ? 'allow' : 'deny',
    cancel: task ? 'allow' : 'deny',
    computer: 'deny',
    read: 'deny',
    create: 'deny',
    write: 'deny',
  },
  install: true,
  reply: task ? 'text' : 'status',
  role: '',
  daily: 30,
  modelCalls: 100,
  ttlMinutes: 15,
});
export const ruleSummary = z.strictObject({ person: subject, policy, version: uid, model: z.string().max(512) });
export const botMainId = z.string().regex(/^(?:session-)?[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i);
export const deliveryPhase = z.enum(['waiting', 'ack', 'answer', 'control', 'result']);
export const deliveryState = z.enum(['none', 'sending', 'sent', 'unknown', 'refused']);
export const recordSummary = z.strictObject({
  key: checksum,
  person: subject,
  at: z.int(),
  calls: z.int().nonnegative(),
  text: z.string().max(16000),
  state: z.enum([
    'received',
    'planning',
    'waiting',
    'queued',
    'running',
    'stopping',
    'done',
    'stopped',
    'denied',
    'failed',
    'uncertain',
  ]),
  action: z.enum(['chat', 'task', 'computer', 'read', 'create', 'write', 'status', 'cancel', 'reset']).optional(),
  pending: z.array(z.keyof(ruleModes)).optional(),
  output: z.string().max(32000).optional(),
  issue: z.enum(['expired', 'interrupted', 'timeout', 'execution', 'budget', 'computer', 'changed']).optional(),
  ticket: z.string().max(32).optional(),
  delivery: deliveryState,
  detail: z.string().max(1024).optional(),
});
export type RecordSummary = z.infer<typeof recordSummary>;
export const channelView = z.strictObject({
  revision: z.int().nonnegative(),
  state: connectionState,
  account: channelAccount.optional(),
  channelId: uid.optional(),
  platforms: z.array(platformInfo).optional(),
  channels: z.array(channelLabel.extend({ state: connectionState })).optional(),
  primary: z.strictObject({ channelId: uid, subjectId: uid }).optional(),
  defaultVersion: z.int().nonnegative().optional(),
  syncSubject: uid.optional(),
  choices: z.array(channelAccount).optional(),
  // Discovery only. Keep other Bots' app names, identifiers and owners private.
  hasBoundAccounts: z.boolean().optional(),
  code: z.string().max(64).optional(),
  until: z.int().optional(),
  candidate: subject.optional(),
  rules: z.array(ruleSummary),
  records: z.array(
    recordSummary.extend({
      reserved: z.int().nonnegative().optional(),
      nativeSessionId: botMainId.optional(),
      fromDesktop: z.boolean().optional(),
    })
  ),
  preview: z
    .strictObject({ action: z.keyof(ruleModes), mode: decision, reason: z.string().max(128).optional() })
    .optional(),
});
export type ChannelView = z.infer<typeof channelView>;
export const channelAction = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('status') }),
  z.strictObject({ kind: z.literal('discover'), platform: platformId.optional() }),
  z.strictObject({
    kind: z.literal('bind'),
    platform: platformId.optional(),
    account: identifier,
    fingerprint: checksum,
    internalOnly: z.literal(true),
  }),
  z.strictObject({ kind: z.literal('rename'), alias: channelAlias.nullable() }),
  z.strictObject({ kind: z.literal('pair') }),
  z.strictObject({ kind: z.literal('cancelPair') }),
  z.strictObject({ kind: z.literal('save'), subjectId: uid, policy }),
  z.strictObject({ kind: z.literal('preview'), subjectId: uid, text: z.string().trim().min(1).max(16000), policy }),
  z.strictObject({ kind: z.literal('sync'), subjectId: uid.nullable() }),
  z.strictObject({ kind: z.literal('revoke'), subjectId: uid }),
  z.strictObject({ kind: z.literal('review'), key: checksum, allow: z.boolean() }),
  z.strictObject({ kind: z.literal('stop'), key: checksum }),
  z.strictObject({ kind: z.literal('unbind') }),
]);
export const channelInput = z.strictObject({
  bot: botKeySchema,
  channelId: uid.optional(),
  defaultVersion: z.int().nonnegative().optional(),
  revision: z.int().nonnegative(),
  action: channelAction,
});
export type ChannelInput = z.infer<typeof channelInput>;
