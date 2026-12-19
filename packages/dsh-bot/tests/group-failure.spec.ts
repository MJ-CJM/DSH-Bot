import { describe, expect, it } from 'vitest';
import { Session, type SessionId } from '@deepseek-ai/dsh-session';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { groupFailureCode, groupFailureText } from '../src/client/group-failure.js';
import { memberRunFailure } from '../src/host/groups/failure.js';
import { GROUP_FAILURE_MESSAGE_MAX, groupFailureSchema } from '../src/shared/groups.js';
import en from '../locale/en.json';
import zh from '../locale/zh.json';

const child = () => {
  const id = 'child' as SessionId;
  return { session: Session.create(id, undefined, { version: 4, id, createdAt: Date.now(), isSeeded: false }) };
};
const fail = (agent: ReturnType<typeof child>, turn: number, error: { message: string; code: string; status?: number }) => {
  agent.session.append('turn/start', { turn });
  agent.session.append('turn/end', { turn, reason: { kind: 'error', error } });
};

describe('member run failure', () => {
  it('reads the native LlmFailure facts from the child turn/end', () => {
    const agent = child(), startedAt = Date.now();
    fail(agent, 1, { message: 'Insufficient Balance (request_id: r-1)', code: 'QUOTA', status: 402 });
    expect(memberRunFailure(agent, startedAt)).toEqual({ code: 'QUOTA', status: 402, requestId: 'r-1',
      message: 'Insufficient Balance (request_id: r-1)' });
  });
  it('reclassifies GLM 429/1113 balance-or-package exhaustion to QUOTA while keeping plain 429 as RATE_LIMIT', () => {
    const quotaAgent = child(), startedAt = Date.now();
    fail(quotaAgent, 1, { message: 'HTTP 429, code 1113: 余额不足或无可用资源包，请充值', code: 'RATE_LIMIT', status: 429 });
    const quotaFailure = memberRunFailure(quotaAgent, startedAt);
    expect(quotaFailure).toEqual({
      code: 'QUOTA',
      status: 429,
      message: 'HTTP 429, code 1113: 余额不足或无可用资源包，请充值',
    });

    const rateAgent = child();
    fail(rateAgent, 1, { message: 'Too Many Requests', code: 'RATE_LIMIT', status: 429 });
    const rateFailure = memberRunFailure(rateAgent, startedAt);
    expect(rateFailure).toEqual({ code: 'RATE_LIMIT', status: 429, message: 'Too Many Requests' });
    if (!rateFailure) throw new Error('Expected rate failure');

    const tEn = ((key: keyof typeof en.ui) => en.ui[key]) as PropsLocale<'dsh-bot'>['t'];
    const tZh = ((key: keyof typeof zh.ui) => zh.ui[key]) as PropsLocale<'dsh-bot'>['t'];
    const legacyMisclassified = { code: 'RATE_LIMIT', status: 429, message: 'HTTP 429 code 1113: 余额不足或无可用资源包，请充值' };
    expect(groupFailureCode(legacyMisclassified)).toBe('QUOTA · 429');
    expect(groupFailureText(legacyMisclassified, tZh)).toBe(zh.ui['groups.failure.quota']);
    expect(groupFailureText(legacyMisclassified, tEn)).toBe(en.ui['groups.failure.quota']);
    expect(groupFailureCode(rateFailure)).toBe('RATE_LIMIT · 429');
    expect(groupFailureText(rateFailure, tZh)).toBe(zh.ui['groups.failure.rateLimit']);
    expect(groupFailureText(rateFailure, tEn)).toBe(en.ui['groups.failure.rateLimit']);
  });
  it('never attributes an earlier or later-successful turn to this run', () => {
    const agent = child();
    fail(agent, 1, { message: 'old failure', code: 'QUOTA' });
    expect(memberRunFailure(agent, Date.now() + 60_000)).toBeUndefined();
    agent.session.append('turn/start', { turn: 2 });
    agent.session.append('turn/end', { turn: 2, reason: { kind: 'completed' } });
    expect(memberRunFailure(agent, 0)).toBeUndefined();
    expect(memberRunFailure(undefined, 0)).toBeUndefined();
  });
  it('bounds provider text to the shared schema without splitting a surrogate pair', () => {
    const agent = child();
    fail(agent, 1, { message: `${'x'.repeat(GROUP_FAILURE_MESSAGE_MAX - 2)}😀😀tail`, code: 'UNKNOWN' });
    const failure = memberRunFailure(agent, 0);
    expect(groupFailureSchema.safeParse(failure).success).toBe(true);
    expect(failure?.message.endsWith('x…')).toBe(true);
    expect(failure).not.toHaveProperty('status');
  });
});
