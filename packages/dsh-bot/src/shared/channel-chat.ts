import { z } from 'zod';
import { checksum, uid } from './computer.js';
import { channelLabel, botMainId, deliveryPhase, deliveryState, recordSummary } from './channels.js';

export const channelActivity = '[dsh-bot:channel]';
export const syncCommand = 'dsh-bot-channel-turn';
// Only old, read-only transcript windows have this id and preset.
export const transcriptPreset = 'dsh-bot-feishu-chat';
export const transcriptId = z.string().regex(/^fs-chat-[a-f0-9]{48}$/);
export const chatMarker = z.strictObject({
  kind: z.literal('dsh-bot-feishu'),
  form: z.literal('notice'),
  summary: z.literal('Feishu'),
  key: checksum,
});
declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'dsh-bot-feishu': z.infer<typeof chatMarker>;
  }
}
export const transcriptRequest = z.strictObject({
  sessionId: z.union([botMainId, transcriptId]),
  keys: z.array(checksum).min(1).max(24),
});
export type TranscriptRequest = z.infer<typeof transcriptRequest>;
export const transcriptTurn = recordSummary
  .pick({ key: true, at: true, text: true, ticket: true, state: true, delivery: true })
  .extend({
    kind: z.enum(['group', 'dm']),
    channel: channelLabel.optional(),
    topic: z.boolean().optional(),
    desktop: deliveryState.optional(),
    route: checksum.optional(),
    name: z.string().max(512).optional(),
    bot: z.string(),
    replies: z.array(z.strictObject({ phase: deliveryPhase, text: z.string().max(4000), at: z.int() })).max(5),
    pending: z.boolean(),
  });
export type TranscriptTurn = z.infer<typeof transcriptTurn>;
export const transcriptPage = z.array(transcriptTurn).max(24);

// Only the server resolves a route to a person, thread and account.
export const syncRoute = z.strictObject({
  id: checksum,
  kind: z.enum(['dm', 'group', 'topic']),
  name: z.string().max(512).optional(),
  primary: z.boolean(),
  channel: channelLabel.optional(),
  maxText: z.int().positive().optional(),
  online: z.boolean().optional(),
});
export type SyncRoute = z.infer<typeof syncRoute>;
export const desktopPrefix = '【来自 DSH】\n';
export const maxDesktopText = 4000 - desktopPrefix.length;
export const syncInput = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('routes'), sessionId: botMainId }),
  z.strictObject({
    kind: z.literal('send'),
    sessionId: botMainId,
    route: checksum,
    nonce: uid,
    text: z.string().trim().min(1).max(maxDesktopText),
  }),
]);
export const syncView = z.strictObject({
  routes: z.array(syncRoute),
  available: z.boolean(),
  accepted: checksum.optional(),
});
export type SyncInput = z.infer<typeof syncInput>;
export type SyncView = z.infer<typeof syncView>;
