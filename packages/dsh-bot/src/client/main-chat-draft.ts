import { executionAllowed } from '../shared/external-dispatch.js';
import { hasOperationCode } from '../shared/operation-errors.js';
import type { BotRecord } from '../shared/schema.js';
import type { DispatchPage, DispatchRow } from '../shared/external-dispatch.js';

export class PreservedPersonaDraft extends Error {}

export function codexSetupError(reason: unknown) {
  if (hasOperationCode(reason, 'main-not-attached')) return 'engine.mainNotAttached';
  if (hasOperationCode(reason, 'codex-not-installed')) return 'engine.codexNotInstalled';
  if (hasOperationCode(reason, 'codex-ambiguous')) return 'engine.codexAmbiguous';
  if (hasOperationCode(reason, 'codex-unsupported')) return 'engine.codexUnsupported';
  if (hasOperationCode(reason, 'codex-start-timeout')) return 'engine.codexStartTimeout';
  if (hasOperationCode(reason, 'codex-sign-in-required')) return 'engine.codexSignInRequired';
}

// Native DSH owns the draft contents. This per-window record only remembers its
// destination and the last known turn when composition began.
export interface ChatDraft {
  target: string;
  after: string;
  pending?: { id: string; fingerprint: string; textFingerprint: string };
}
export interface Quotation { id: string; excerpt: string }
export function canQuote(row: DispatchRow, bot: BotRecord, sessionId: string) {
  return row.state === 'completed' && !!row.output && row.sessionId === sessionId &&
    row.bot.botId === bot.id && row.bot.botCreatedAt === bot.createdAt && executionAllowed(bot, row);
}
export function quotationSource(page: DispatchPage, bot: BotRecord, sessionId: string, value: Quotation) {
  if (!value.excerpt.trim() || page.historical || page.sessionId !== sessionId) return;
  return page.rows.find(row => row.id === value.id && canQuote(row, bot, sessionId) && row.output?.includes(value.excerpt));
}

type Budget = { maxTaskChars?: number; chat?: { remainingTaskChars?: number } };
/** The Host joins each nonempty part with two line breaks and counts code points. */
export function draftBudget(page: Budget | undefined, text: string, quotation?: Quotation) {
  const max = page?.maxTaskChars;
  const remaining = page?.chat?.remainingTaskChars ?? max;
  const context = max !== undefined && remaining !== undefined ? max - remaining : 0;
  const shared = context + (quotation ? [...quotation.excerpt].length + 2 : 0);
  const used = [...text].length + shared;
  return { max, shared, used, over: max !== undefined && used > max };
}

/** A failed projection can persist a row without ever displaying or running the message. */
export function sendDisposition(row: Pick<DispatchRow, 'state' | 'timelineCommandId' | 'turnId' | 'resolvedAt'> | undefined) {
  if (!row) return 'missing';
  if (row.state === 'review') return 'unresolved';
  // A projected/started turn has its own recovery UI, even if its executor later failed.
  if (row.timelineCommandId || row.turnId) return 'received';
  if (row.state === 'failed' || row.state === 'expired' || row.resolvedAt !== undefined) return 'rejected';
  if (row.state === 'unknown') return 'unresolved';
  return 'received';
}
const prefix = 'dsh-bot/main-chat/';
export function draftKey(bot: { id: string; createdAt: number }, sessionId: string) {
  return prefix + JSON.stringify([bot.id, bot.createdAt, sessionId]);
}
export function readDraft(key: string): ChatDraft | undefined {
  const value = sessionStorage.getItem(key);
  if (!value) return undefined;
  const parsed = JSON.parse(value) as ChatDraft;
  if (typeof parsed.target !== 'string' || typeof parsed.after !== 'string') throw new Error('Invalid draft binding');
  return parsed;
}
export function writeDraft(key: string, draft?: ChatDraft) {
  if (draft) sessionStorage.setItem(key, JSON.stringify(draft));
  else sessionStorage.removeItem(key);
}
export function lastOperation(rows: readonly { chatId?: string; operationId?: string; timelineOrder?: number; createdAt: number }[], target: string): string {
  return rows.filter(row => row.chatId === target && row.operationId)
    .sort((a, b) => (b.timelineOrder ?? b.createdAt) - (a.timelineOrder ?? a.createdAt))[0]?.operationId ?? '';
}
export async function payloadFingerprint(text: string, quote?: Quotation, omit?: string[]) {
  const parts = [text, quote?.id, quote?.excerpt];
  if (omit?.length) parts.push(JSON.stringify(omit));
  const bytes = new TextEncoder().encode(JSON.stringify(parts));
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
}
// Editors that began the same draft against the same conversation position
// share admission even when the reply was lost or another window is closing.
// A freshly typed repeat following an acknowledged reply has a new position.
export async function reserveOperation(key: string, draft: ChatDraft, fingerprint: string) {
  if (draft.pending && draft.pending.fingerprint !== fingerprint) throw new Error('Original payload changed');
  if (draft.pending) return draft.pending.id;
  // RFC 9562 UUIDv8: SHA-256 truncated to 122 usable bits. The random
  // binding ID and previous operation scope the digest to one compose intent.
  const hash = await payloadFingerprint(JSON.stringify([key, draft.target, draft.after, fingerprint]));
  const variant = ((parseInt(hash.substring(16, 17), 16) & 3) | 8).toString(16);
  return hash.slice(0,8) + '-' + hash.slice(8,12) + '-8' + hash.slice(13,16) + '-' +
    variant + hash.slice(17,20) + '-' + hash.slice(20,32);
}
export function rememberMain(sessionId: string) {
  const key = `${prefix}route/${sessionId}`;
  if (!localStorage.getItem(key)) localStorage.setItem(key, '1');
}
export function knownMain(sessionId: string) {
  try { return localStorage.getItem(`${prefix}route/${sessionId}`) === '1'; } catch { return false; }
}
