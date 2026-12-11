import { expect, it } from 'vitest';
import { z } from 'zod';
import { draftKey, lastOperation, payloadFingerprint, reserveOperation } from '../../src/client/main-chat-draft.js';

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
