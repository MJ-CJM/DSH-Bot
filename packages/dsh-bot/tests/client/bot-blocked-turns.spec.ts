import { expect, it } from 'vitest';
import type { SessionEventLikeEntry } from '@deepseek-ai/dsh-api-session-controller/client';
import type { ConversationTimelineSnapshot } from '@deepseek-ai/dsh-client-ui-conversation/client';
import { emptyMainSetup, redundantBackgroundTurn, botTurnOwner } from '../../src/client/components/BotBlockedTurnHeaders.js';

it('coalesces only consecutive blocked background notices with a complete, zero-step history', () => {
  const samples = [
    { number: 6, reason: 'blocked', steps: 11 },
    { number: 7, reason: 'blocked', source: 'subagent-settled' },
    { number: 8, reason: 'blocked', source: 'subagent-settled' },
    { number: 9, reason: 'blocked', source: 'tool-jobs' },
    { number: 10, reason: 'blocked', source: 'user' },
    { number: 11, reason: 'completed' },
    { number: 12, reason: 'blocked', source: 'tool-jobs' },
    { number: 13, reason: 'error', source: 'tool-jobs' },
    { number: 14, reason: 'aborted', source: 'tool-jobs' },
    { number: 15, reason: 'interrupted', source: 'tool-jobs' },
    { number: 16, reason: 'blocked' },
    { number: 17, reason: 'blocked', source: 'tool-jobs', partial: true },
    { number: 18, reason: 'blocked', source: 'tool-jobs', steps: 1 },
    { number: 19, reason: 'blocked', source: 'future-source' },
  ];
  const timeline = {
    turnOrder: samples.map(({ number }) => number),
    turns: new Map(samples.map(({ number, reason, steps, partial }) => [number, {
      status: 'closed', start: partial ? undefined : { seq: number * 10 },
      end: { data: { reason: { kind: reason } } }, steps: Array(steps ?? 0),
    }])),
  } as unknown as ConversationTimelineSnapshot;
  const entries = samples.flatMap(({ number, source }) => !source ? [] : [{
    type: 'event', event: { type: 'agent/inbox/spliced', seq: number * 10 - 1, data: { target: 'next-turn', inserted: [{ source: { kind: source, form: 'notice' } }] } },
  }]) as unknown as SessionEventLikeEntry[];
  const hidden = (window: SessionEventLikeEntry[]) => [...timeline.turns].filter(([n, turn]) =>
    redundantBackgroundTurn(turn, timeline.turns.get(n - 1), window)).map(([n]) => n);
  expect(hidden(entries)).toEqual([7, 8, 9]);
  expect(hidden([])).toEqual([]);
});

it('borrows only a verified direct parent and keeps other session scopes separate', () => {
  const row = (value: object) => value as Parameters<typeof botTurnOwner>[1];
  const address = (childSessionId: string, parentSessionId: string) => ({ childSessionId, parentSessionId, mode: 'continuable' }) as Parameters<typeof botTurnOwner>[2];
  expect(botTurnOwner('bot', row({}), undefined)).toBe('bot');
  expect(botTurnOwner('child', row({ origin: 'subagent', parentId: 'bot' }), address('child', 'bot'))).toBe('bot');
  expect(botTurnOwner('child', row({ origin: 'subagent' }), undefined)).toBeUndefined();
  expect(botTurnOwner('child', row({ parentId: 'other' }), address('child', 'bot'))).toBeUndefined();
  expect(botTurnOwner('child', row({}), address('sibling', 'bot'))).toBeUndefined();
  expect(botTurnOwner('child', row({}), address('child', 'child'))).toBeUndefined();
});

it('recognizes only the completed empty initialization of a new main or a linked channel', () => {
  const turn = { turn: 1, status: 'closed', start: { seq: 7 },
    end: { data: { reason: { kind: 'completed' } } }, steps: [] };
  const marker = (kind = 'dsh-bot-main-setup', summary = 'Bot') => ({
    source: { kind, summary, form: 'notice' }, content: [{ type: 'text', text: summary }],
  });
  const check = (timeline = {}, inserted = [marker()], seq = 6) => emptyMainSetup(
    { ...turn, ...timeline } as unknown as Parameters<typeof emptyMainSetup>[0],
    [{ type: 'event', event: { type: 'agent/inbox/spliced', seq, data: { target: 'next-turn', inserted } } }] as unknown as SessionEventLikeEntry[]
  );
  expect(check()).toBe(true);
  expect(check({}, [marker('dsh-bot-channel-setup', 'Messaging')])).toBe(true);
  for (const changed of [{ status: 'running' }, { steps: [{}] }, { turn: 2 }, { start: undefined },
    { end: { data: { reason: { kind: 'blocked' } } } }]) expect(check(changed)).toBe(false);
  for (const input of [[], [marker('user')], [marker('dsh-bot-main-setup', 'unexpected')], [marker(), marker('user')]])
    expect(check({}, input)).toBe(false);
  expect(check({}, [marker()], 4)).toBe(false);
});
