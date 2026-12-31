import { expect, it } from 'vitest';
import { z } from 'zod';
import { codexSetupError, draftBudget, draftKey, lastOperation, payloadFingerprint, reserveOperation, sendDisposition } from '../../src/client/main-chat-draft.js';

const bot = { id: 'researcher', createdAt: 10 };
const key = draftKey(bot, 'main');
const draft = { target: 'binding-a', after: '' };
it('two independent windows and an unanswered restart resolve a logical submission to the same accepted UUID', async () => {
  const fingerprint = await payloadFingerprint('line one\nline two');
  const [one, two] = await Promise.all([reserveOperation(key, draft, fingerprint), reserveOperation(key, { ...draft }, fingerprint)]);
  expect(z.uuid().parse(one)).toBe(two);
  const restored = { ...draft, pending: { id: one, fingerprint, textFingerprint: fingerprint } };
  expect(await reserveOperation(key, restored, fingerprint)).toBe(one);
  await expect(reserveOperation(key, restored, await payloadFingerprint('edited'))).rejects.toThrow();
});
it('isolates Bot generations, sessions, new bindings and newly composed repeats at the next real turn', async () => {
  const fingerprint = await payloadFingerprint('again');
  const first = await reserveOperation(key, draft, fingerprint);
  const rows = [{ chatId: draft.target, operationId: first, timelineOrder: 3, createdAt: 60 },
    { chatId: draft.target, operationId: 'older', timelineOrder: 2, createdAt: 80 },
    { chatId: 'other', operationId: 'unrelated', timelineOrder: 9, createdAt: 90 }];
  const after = lastOperation(rows, draft.target);
  expect(after).toBe(first);
  const ids = await Promise.all([
    reserveOperation(key, { ...draft, after }, fingerprint),
    reserveOperation(key, { ...draft, target: 'other-binding' }, fingerprint),
    reserveOperation(draftKey({ ...bot, createdAt: 11 }, 'main'), draft, fingerprint),
    reserveOperation(draftKey(bot, 'next-session'), draft, fingerprint),
  ]);
  expect(new Set([first, ...ids]).size).toBe(5);
});
it('pins an outstanding send to its exact original receipt excerpt', async () => {
  const text = 'summarize';
  const plain = await payloadFingerprint(text);
  const quoted = await payloadFingerprint(text, { id: 'source', excerpt: 'A' });
  const different = await payloadFingerprint(text, { id: 'source', excerpt: 'B' });
  expect(new Set([plain, quoted, different]).size).toBe(3);
  const pending = { id: await reserveOperation(key, draft, quoted), fingerprint: quoted, textFingerprint: plain };
  await expect(reserveOperation(key, { ...draft, pending }, plain)).rejects.toThrow();
  await expect(reserveOperation(key, { ...draft, pending }, different)).rejects.toThrow();
});

it('counts code points and exactly one extra separator for the quoted passage', () => {
  const page = { maxTaskChars: 12, chat: { remainingTaskChars: 7 } };
  const quote = { id: 'result', excerpt: '🌎中' };
  expect(draftBudget(page, '🌿12', quote)).toEqual({ max: 12, used: 12, shared: 9, over: false });
  expect(draftBudget(page, '🌿123', quote).over).toBe(true);
  expect(draftBudget(page, '1234567')).toEqual({ max: 12, used: 12, shared: 5, over: false });
  expect(draftBudget({ maxTaskChars: 7 }, '12345678').over).toBe(true);
  expect(draftBudget(undefined, 'anything').over).toBe(false);
});
it('distinguishes an unprojected send from an accepted turn whose executor failed', () => {
  expect(sendDisposition(undefined)).toBe('missing');
  expect(sendDisposition({ state: 'review' })).toBe('unresolved');
  expect(sendDisposition({ state: 'unknown' })).toBe('unresolved');
  expect(sendDisposition({ state: 'expired' })).toBe('rejected');
  expect(sendDisposition({ state: 'failed' })).toBe('rejected');
  expect(sendDisposition({ state: 'failed', timelineCommandId: 'projected' })).toBe('received');
  expect(sendDisposition({ state: 'failed', turnId: 'accepted' })).toBe('received');
  expect(sendDisposition({ state: 'unknown', timelineCommandId: 'projected' })).toBe('received');
});

it('only identifies typed Codex setup refusals, never an ambiguous transport message', () => {
  expect(codexSetupError({ code: 'dsh-bot/codex-not-installed' })).toBe('engine.codexNotInstalled');
  expect(codexSetupError({ code: 'dsh-bot/codex-ambiguous' })).toBe('engine.codexAmbiguous');
  expect(codexSetupError({ code: 'dsh-bot/codex-unsupported' })).toBe('engine.codexUnsupported');
  expect(codexSetupError({ code: 'dsh-bot/codex-sign-in-required' })).toBe('engine.codexSignInRequired');
  expect(codexSetupError({ code: 'dsh-bot/main-not-attached' })).toBe('engine.mainNotAttached');
  expect(codexSetupError(new Error('dsh-bot/main-not-attached'))).toBeUndefined();
  expect(codexSetupError({ code: 'dsh-bot/codex-start-timeout' })).toBe('engine.codexStartTimeout');
  expect(codexSetupError(new Error('dsh-bot/codex-start-timeout'))).toBeUndefined();
  expect(codexSetupError(new Error('dsh-bot/codex-sign-in-required'))).toBeUndefined();
});
