import type { Context } from '@deepseek-ai/cordis';
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client';
import type { SessionId } from '@deepseek-ai/dsh-session/types';
import type { BotRecord } from '../shared/schema.js';
import { draftKey, readDraft } from './main-chat-draft.js';

type Selection = { id: string; excerpt: string };
type Receive = (target: string, value: Selection) => boolean | void;
const receivers = new Map<string, Set<Receive>>();

/** Quotations never travel through a cross-window channel or a persisted application store. */
export function watchMainChatQuote(sessionId: string, receive: Receive) {
  const active = receivers.get(sessionId) ?? new Set<Receive>();
  receivers.set(sessionId, active);
  active.add(receive);
  return () => { active.delete(receive); if (!active.size) receivers.delete(sessionId); };
}
export function publishMainChatQuote(sessionId: string, target: string, value: Selection): boolean {
  const active = receivers.get(sessionId);
  if (active?.size !== 1) return false;
  for (const receive of active) return receive(target, value) !== false;
  return false;
}

/** Only after explicit selection and confirmation. Never submit the native input. */
export function insertNativeQuote(ctx: Context, bot: BotRecord, sessionId: string, excerpt: string) {
  const sessions = ctx.get('sessions') as unknown as ISessions | undefined;
  const scope = sessions?.binding(sessionId as SessionId)?.ctx;
  const input = scope && ctx.get('conversation')?.input.for(scope);
  if (!input) return false;
  const state = input.state.getSnapshot();
  const origin = readDraft(draftKey(bot, sessionId));
  if (state.phase !== 'plain' || state.attachmentIds.length || origin?.pending ||
      (state.draft && origin?.target !== 'dsh')) return false;
  // Keep the quotation visibly separate from instructions and avoid command/delegation prefixes.
  const quote = excerpt.split(/\r?\n/).map(line => '> ' + line).join('\n');
  input.setDraft(quote + '\n\n' + state.draft);
  return true;
}
