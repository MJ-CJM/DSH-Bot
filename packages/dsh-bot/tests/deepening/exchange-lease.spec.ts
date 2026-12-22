import { describe, expect, it } from 'vitest';
import { cleanExchangeEnvelope, EXCHANGE_FAILED, reserveExchangeSource, scopedMessageId } from '../../src/host/memory/exchange-lease.js';
import { knownExchangeFailure } from '../../src/host/memory/historical-exchange.js';
import type { MemoryKernel } from '../../src/host/memory/op-log.js';
import { messageToolInputSchema } from '../../src/shared/messaging.js';
import en from '../../locale/en.json' with { type: 'json' };
import zh from '../../locale/zh.json' with { type: 'json' };

describe('teammate exchange during an unrelated private stop', () => {
  it('ends the clean source permission on cancellation, epoch change or release', () => {
    const sender = { botId: 'chief', botCreatedAt: 10 }, recipient = { botId: 'plugin', botCreatedAt: 20 };
    const state = { epoch: 3 }, kernel = state as MemoryKernel;
    let active = true;
    const route = { workId: 'work', operationId: 'op', from: sender, to: recipient };
    const release = reserveExchangeSource('worker-1', kernel, { ...route, phase: 'draft' }, () => active);
    const input: Parameters<typeof cleanExchangeEnvelope>[1] = { binding: { userScope: 'scope', policyRevision: 1, epoch: 3, payloadVersion: 'version', invocation: `worker-1/${scopedMessageId('work', 'op', 'request')}`, target: { kind: 'bot', bot: recipient },
      bot: sender, sourceRefs: [], sourceVersions: [] }, label: { readers: [sender, recipient], originTrust: 'candidate', sourceVersions: [], grants: [], restrictions: [] },
      outlet: 'message' };
    try {
      expect(cleanExchangeEnvelope(kernel, input)).toBe(true);
      const other = { botId: 'third-reader', botCreatedAt: 30 };
      const check = (outlet: string, call: string, bot = sender, target = recipient) =>
        cleanExchangeEnvelope(kernel, { ...input, outlet, label: { ...input.label, readers: [sender, recipient, other] },
          binding: { ...input.binding, invocation: `worker-1/${call}`, bot, target: { kind: 'bot', bot: target } } });
      expect(check('delegate-input', 'op:draft', sender, sender)).toBe(true);
      expect(check('delegate-input', 'op:reply')).toBe(true);
      expect(check('delegate-input', 'op:draft')).toBe(false);
      expect(check('delegate-input', 'op:reply', sender, other)).toBe(false);
      expect(check('message', scopedMessageId('work', 'op', 'request'), sender, other)).toBe(false);
      expect(check('message', scopedMessageId('other', 'op', 'request'))).toBe(false);
      expect(check('delegate-result', 'op', recipient, sender)).toBe(false);
      release();
      const endReply = reserveExchangeSource('worker-1', kernel, { ...route, phase: 'reply' }, () => active);
      try {
        release();
        expect(check('delegate-result', 'op', recipient, sender)).toBe(true);
        expect(check('delegate-result', 'other', recipient, sender)).toBe(false);
        expect(check('delegate-result', 'op', sender, recipient)).toBe(false);
        expect(check('message', scopedMessageId('work', 'op', 'reply'), recipient, sender)).toBe(true);
        expect(check('message', scopedMessageId('work', 'op', 'reply'), other, sender)).toBe(false);
        expect(check('delegate-input', 'op:reply')).toBe(false);
      } finally { endReply(); }
      expect(cleanExchangeEnvelope(kernel, input)).toBe(false);
    } finally { release(); }
    const finish = reserveExchangeSource('worker-1', kernel, { ...route, phase: 'draft' }, () => active);
    try {
      expect(cleanExchangeEnvelope(kernel, { ...input, outlet: 'external' })).toBe(false);
      expect(cleanExchangeEnvelope(kernel, { ...input, label: { ...input.label, sourceVersions: ['private'] } })).toBe(false);
      expect(cleanExchangeEnvelope(kernel, { ...input, binding: { ...input.binding, target: { kind: 'bot',
        bot: { ...recipient, botCreatedAt: 21 } } } })).toBe(false);
      active = false;
      expect(cleanExchangeEnvelope(kernel, input)).toBe(false);
      active = true; state.epoch++;
      expect(cleanExchangeEnvelope(kernel, input)).toBe(false);
    } finally { finish(); }
    state.epoch = 3;
    expect(cleanExchangeEnvelope(kernel, input)).toBe(false);
  });

  it('only recognizes a fixed exchange failure or the exact validation error for the archived arguments', () => {
    expect(knownExchangeFailure('bot_message', '{}', 'Error: Teammate exchange failed. Check its status before retrying.')).toBe(true);
    expect(EXCHANGE_FAILED).not.toContain('Check its status');
    for (const { tools } of [en, zh]) {
      const refused = `Error: ${tools['bot_message.scopedNotSent']}`;
      const hidden = `Error: ${tools['bot_message.scopedStatusUnavailable']}`;
      const send = '{"action":"send","to":"plugin","mode":"ask","content":"hello"}';
      expect(knownExchangeFailure('bot_message', send, refused)).toBe(true);
      expect(knownExchangeFailure('bot_message', send, hidden)).toBe(false);
      expect(knownExchangeFailure('bot_message', send, `${refused} some data`)).toBe(false);
      for (const action of ['query', 'result']) {
        const args = JSON.stringify({ action, to: 'plugin' });
        expect(knownExchangeFailure('bot_message', args, hidden)).toBe(true);
        expect(knownExchangeFailure('bot_message', args, refused)).toBe(false);
      }
    }
    const args = JSON.stringify({ action: 'send', to: 'plugin', mode: 'ask', content: 'hello', title: 'extra' });
    const parsed = messageToolInputSchema.safeParse(JSON.parse(args));
    if (parsed.success) throw new Error('Expected invalid message parameters');
    const diagnostic = `Error: ${parsed.error.message}`;
    expect(knownExchangeFailure('bot_message', args, diagnostic)).toBe(true);
    expect(knownExchangeFailure('bot_message', args, `${diagnostic} extra text`)).toBe(false);
    expect(knownExchangeFailure('bot_message', '{}', diagnostic)).toBe(false);
    expect(knownExchangeFailure('bot_delegate', '{}', `Error: ${EXCHANGE_FAILED}`)).toBe(true);
    expect(knownExchangeFailure('other', '{}', `Error: ${EXCHANGE_FAILED}`)).toBe(false);
  });
});
