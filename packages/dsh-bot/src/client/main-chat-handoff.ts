import type { Context } from '@deepseek-ai/cordis';
import type { SessionInput } from '@deepseek-ai/dsh-client-ui-conversation/client';
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client';
import type { SessionId } from '@deepseek-ai/dsh-session/types';
import type { BotRecord } from '../shared/schema.js';
import { draftKey, readDraft, writeDraft } from './main-chat-draft.js';

type Selection = { id: string; excerpt: string };
type Receive = (target: string, value: Selection) => boolean;
const receivers = new Map<string, Set<Receive>>();

/** Quotations never travel through a cross-window channel or a persisted application store. */
export function watchMainChatQuote(sessionId: string, receive: Receive) {
  const active = receivers.get(sessionId) ?? new Set<Receive>();
  receivers.set(sessionId, active);
  active.add(receive);
  return () => {
    active.delete(receive);
    if (!active.size) receivers.delete(sessionId);
  };
}
export function publishMainChatQuote(sessionId: string, target: string, value: Selection): boolean {
  const active = receivers.get(sessionId);
  if (active?.size !== 1) return false;
  for (const receive of active) return receive(target, value) !== false;
  return false;
}

// Optional public SessionInput capability on newer hosts. Keep the development
// baseline compatible and leave editing, removal, persistence and sending to DSH.
export type QuoteDisplay = { label: string; heading?: string };
type QuoteInput = {
  insertQuote?(text: string, summary?: { label: string; title: string; body: string }): boolean;
};

export function nativeBinding(ctx: Context, sessionId: string) {
  return (ctx.get('sessions') as unknown as ISessions | undefined)?.binding(sessionId as SessionId);
}

export function inputFor(ctx: Context, sessionId: string): (SessionInput & QuoteInput) | undefined {
  const scope = nativeBinding(ctx, sessionId)?.ctx;
  return scope && ctx.get('conversation')?.input.for(scope);
}

/** Only after explicit selection and confirmation. Never submit the native input. */
export function insertNativeQuote(
  ctx: Context,
  bot: BotRecord,
  sessionId: string,
  excerpt: string,
  display?: QuoteDisplay
) {
  const input = inputFor(ctx, sessionId);
  if (!input || !excerpt.trim()) return false;
  const state = input.state.getSnapshot();
  const text = display?.heading ? [display.heading, excerpt].join('\n') : excerpt;
  const key = draftKey(bot, sessionId);
  const origin = readDraft(key);
  if (
    state.phase !== 'plain' ||
    state.attachmentIds.length ||
    origin?.pending ||
    (state.draft && origin?.target !== 'dsh')
  )
    return false;
  // A switch can finish before the dock observes the new route. Scope the
  // draft first so a synchronous editor notification never offers it elsewhere.
  const claim = origin?.target !== 'dsh';
  if (claim) writeDraft(key, { target: 'dsh', after: '' });
  let accepted = false;
  try {
    if (typeof input.insertQuote === 'function') {
      accepted = input.insertQuote(
        text,
        display
          ? {
              label: display.label,
              title: display.heading ?? display.label,
              body: excerpt,
            }
          : undefined
      );
    } else {
      // setDraft replaces the whole document. Never flatten references, or
      // retry a refused native edit as a plain-text replacement.
      if (state.occurrences?.length) return false;
      const quote = text
        .split(/\r?\n/)
        .map((line) => `> ${line}`)
        .join('\n');
      input.setDraft(`${quote}\n\n${state.draft}`);
      accepted = true;
    }
    return accepted;
  } finally {
    if (!accepted && claim) writeDraft(key, origin);
  }
}
