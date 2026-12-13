import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm';
import { Session, SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session';
import { describe, expect, it } from 'vitest';
import { bindings } from '../../src/host/data-flow/agent-binding.js';
import type { MemoryKernel } from '../../src/host/memory/op-log.js';
import { beginStoppedChat, matchesStoppedStep, stoppedChatOwner } from '../../src/host/memory/stopped-chat.js';
import { directoryRevision } from '../../src/host/common/workspace-write-root.js';
import { isWorkingDirectoryNotice } from '../../src/host/common/working-directory-notice.js';

const owner = { botId: 'new-bot', botCreatedAt: 10 };
const id = SessionId('new-bot-main');
function fixture() {
  const session = Session.create(id, [], { id, version: 4, createdAt: 11, cwd: '/original', isSeeded: false, agentPreset: 'bot-new-bot' }, SessionLogOffset(0));
  const agent = { session } as Agent;
  bindings.set(agent, owner);
  const openings = new Set<string>();
  const ctx = { get: (name: string) => name === 'dshBots'
    ? { botSnapshot: () => owner, mainSessions: { isBoundLiveMain: () => true }, onboarding: { owns: () => false,
      inputState: (_agent: Agent, _owner: typeof owner, m: UserMessage) => openings.has(m.id) ? 'settled' : undefined } }
    : { composedPreset: () => 'bot-new-bot' } } as unknown as Context;
  const rows = new Map<string, Map<string, unknown>>();
  function table(name: string) {
    let result = rows.get(name);
    if (!result) { result = new Map(); rows.set(name, result); }
    return result;
  }
  const kernel = { epoch: 2, domain: { table }, snapshot: { retired: new Set() } } as unknown as MemoryKernel;
  const message = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'hello' }] });
  return { agent, session, ctx, kernel, message, table, openings, proof: () => beginStoppedChat(ctx, agent, kernel, owner, [message], 1, 1) };
}
describe('text chat admission during another Bot’s private stop', () => {
  it('allows a native directory notice beside the original pending text but requires the recorded transition and inbox identity', () => {
    const f = fixture(), source = { kind: 'working-directory' as const };
    const content = [{ type: 'text' as const, text: 'The working directory changed from "/original" to "/selected".' }];
    const actual = createUserMessage({ source, content }), duplicate = createUserMessage({ source, content });
    f.session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [f.message] });
    f.session.append('working-directory/change', { cwd: '/selected' });
    f.session.append('agent/inbox/spliced', { target: 'next-step', start: 0, inserted: [actual] });
    expect(isWorkingDirectoryNotice(f.agent, actual)).toBe(true);
    expect(isWorkingDirectoryNotice(f.agent, duplicate)).toBe(false);
    f.session.append('agent/inbox/spliced', { target: 'next-step', start: 1, inserted: [duplicate] });
    expect(isWorkingDirectoryNotice(f.agent, duplicate)).toBe(false);
    expect(beginStoppedChat(f.ctx, f.agent, f.kernel, owner, [actual], 1, 1)).toBeUndefined();
    expect(beginStoppedChat(f.ctx, f.agent, f.kernel, owner, [duplicate, f.message], 1, 1)).toBeUndefined();
    const proof = beginStoppedChat(f.ctx, f.agent, f.kernel, owner, [actual, f.message], 1, 1);
    if (!proof) throw Error('Expected native pending text to be admitted');
    f.session.append('step/start', { turn: 1, step: 1 });
    f.session.append('user/message', actual, { surfaceOp: 'append' });
    f.session.append('user/message', f.message, { surfaceOp: 'append' });
    expect(matchesStoppedStep(f.agent, proof)).toBe(true);
    f.session.append('user/message', duplicate, { surfaceOp: 'append' });
    expect(matchesStoppedStep(f.agent, proof)).toBe(false);
  });
  it('replays old cd and Host moves independently, including a retry and an unavailable directory', () => {
    const f = fixture();
    function move(type: string, cwd: string, text: string) {
      const notice = createUserMessage({ source: { kind: 'working-directory' },
        content: [{ type: 'text', text }] });
      const revision = f.session.seq;
      f.session.append(type as 'working-directory/change', { cwd });
      f.session.append('agent/inbox/spliced', { target: 'next-step', start: 0, inserted: [notice] });
      expect(directoryRevision(f.session)).toBe(revision);
      return notice;
    }
    const old = move('working-directory/change', '/project', 'The working directory changed from "/original" to "/project".');
    const current = move('workspace-root/change', '/project', 'The working directory changed from "/original" to "/project".');
    const recovered = move('workspace-root/change', '/original', 'The working directory "/project" is unavailable. The working directory is now "/original".');
    f.session.append('agent/inbox/spliced', { target: 'next-step', start: 0, removedCount: 2, inserted: [] });
    f.session.append('agent/inbox/spliced', { target: 'next-step', start: 0, inserted: [recovered, current] });
    for (const message of [old, current, recovered]) expect(isWorkingDirectoryNotice(f.agent, message)).toBe(true);
    const wrong = move('workspace-root/change', '/tmp', 'The working directory changed from "/project" to "/tmp".');
    expect(isWorkingDirectoryNotice(f.agent, wrong)).toBe(false);
    expect(isWorkingDirectoryNotice(f.agent, { ...current, id: wrong.id })).toBe(false);
    expect(isWorkingDirectoryNotice(f.agent, { ...current, content: wrong.content })).toBe(false);
  });
  it('requires an empty or previously admitted surface and the exact newly claimed input', () => {
    const f = fixture();
    f.session.append('turn/start', { turn: 1 });
    const ambient = createUserMessage({ source: { kind: 'user-approval', form: 'notice', summary: 'ambient' },
      content: [{ type: 'text', text: 'ambient' }] });
    expect(beginStoppedChat(f.ctx, f.agent, f.kernel, owner, [ambient], 1, 1)).toBeUndefined();
    const proof = beginStoppedChat(f.ctx, f.agent, f.kernel, owner, [ambient, f.message], 1, 1);
    if (!proof) throw Error('Expected native text chat admission');
    f.session.append('step/start', { turn: 1, step: 1 });
    expect(matchesStoppedStep(f.agent, proof)).toBe(false);
    f.session.append('user/message', f.message, { surfaceOp: 'append' });
    expect(matchesStoppedStep(f.agent, proof)).toBe(true);
    expect(f.proof()).toBeUndefined();
    const row = { owner, epoch: 2, turn: 1, step: 1, createdAt: f.session.header.createdAt, nextSeq: f.session.seq };
    f.table('chat_checkpoints').set(id, row);
    expect(f.proof()).toBeDefined();
    for (const change of [{ epoch: 1 }, { createdAt: 0 }, { owner: { ...owner, botCreatedAt: 0 } }, { nextSeq: 100 }]) {
      f.table('chat_checkpoints').set(id, { ...row, ...change });
      expect(f.proof()).toBeUndefined();
    }
  });
  it('keeps the original no-egress label and refuses unknown ingress and contaminated receipts', () => {
    const f = fixture();
    const label = { readers: [], restrictions: ['no-egress'], grants: [], sourceVersions: [] };
    f.table('flow_sessions').set(id, { label });
    f.table('receipts').set('inbox', { state: 'read', epoch: 2, sessionId: id, versionIds: [] });
    expect(stoppedChatOwner(f.ctx, f.agent, f.kernel, 'bot-')).toEqual(owner);
    expect(f.table('flow_sessions').get(id)).toEqual({ label });
    const imported = createUserMessage({ content: f.message.content, source: {
      kind: 'dsh-bot-onboarding', ...owner, operationId: 'inactive', sessionId: id, inputId: f.message.id,
      context: { form: 'notice', summary: 'old opening' },
    } });
    expect(beginStoppedChat(f.ctx, f.agent, f.kernel, owner, [imported], 1, 1)).toBeUndefined();
    expect(f.proof()).toBeUndefined();
    f.session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [imported] });
    expect(f.proof()).toBeUndefined();
    f.openings.add(imported.id);
    expect(f.proof()).toBeDefined();
    expect(beginStoppedChat(f.ctx, f.agent, f.kernel, owner, [imported], 1, 1)).toBeUndefined();
    f.table('receipts').set('inbox', { state: 'read', epoch: 1, sessionId: id, versionIds: [] });
    expect(stoppedChatOwner(f.ctx, f.agent, f.kernel, 'bot-')).toBeUndefined();
    f.table('receipts').set('inbox', { state: 'read', epoch: 2, sessionId: id, versionIds: ['old-private-version'] });
    expect(stoppedChatOwner(f.ctx, f.agent, f.kernel, 'bot-')).toBeUndefined();
    f.table('receipts').clear();
    f.table('forget_jobs').set('old', { sessionIds: [id] });
    expect(stoppedChatOwner(f.ctx, f.agent, f.kernel, 'bot-')).toBeUndefined();
  });
});
