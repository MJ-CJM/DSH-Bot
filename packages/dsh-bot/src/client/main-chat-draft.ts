// Native DSH owns the draft contents. This per-window record only remembers its
// destination and the last known turn when composition began.
export interface ChatDraft {
  target: string;
  after: string;
  pending?: { id: string; fingerprint: string; textFingerprint: string };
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
export async function payloadFingerprint(text: string, quote?: { id: string; excerpt: string }) {
  const bytes = new TextEncoder().encode(JSON.stringify([text, quote?.id, quote?.excerpt]));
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
  const key = prefix + 'route/' + sessionId;
  if (!localStorage.getItem(key)) localStorage.setItem(key, '1');
}
export function knownMain(sessionId: string) {
  try { return localStorage.getItem(prefix + 'route/' + sessionId) === '1'; } catch { return false; }
}
