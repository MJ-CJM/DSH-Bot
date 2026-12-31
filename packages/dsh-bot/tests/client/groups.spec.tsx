// @vitest-environment jsdom
import { required } from '../fixtures/required.js';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Context } from '@deepseek-ai/cordis';
import { describe, expect, it, vi } from 'vitest';
import { createGroupActions } from '../../src/client/groups-state.js';
import type { GroupPermissionSnapshot, GroupPermissionState } from '../../src/client/group-permission-state.js';
import type { GroupMethods } from '../../src/shared/groups-contract.js';
import { GroupConversation } from '../../src/client/components/GroupsPanel.js';
import { GroupMessageCard, GroupTimeline } from '../../src/client/components/GroupTimeline.js';
import { selectGroupComposer, groupMessageDefinition } from '../../src/client/workspace-group.js';
import { GroupReplyFolds } from '../../src/client/group-reply-folds.js';
import { bots, view, summary, configure } from './group-fixture.js';
import { bot, mountClient, button, click, fill, field } from './helpers.js';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import en from '../../locale/en.json';
import zh from '../../locale/zh.json';
async function composer(language: 'en' | 'zh' = 'en', workspace = true, catalog = bots, permissionState?: GroupPermissionState) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const ctx = new Context(); const data = view(); data.group.mode = 'natural';
  const send = vi.fn<GroupMethods['send']>(async () => { throw new Error('uncertain'); });
  const cancel = vi.fn<GroupMethods['cancel']>();
  const inspectEngine = vi.fn<GroupMethods['inspectEngine']>(async () => ({ ok: true, value: {
    proof: 'f'.repeat(64), source: 'local', model: 'fixture-model', version: '1.2.3', account: 'fixture@example.invalid',
  } }));
  const markRead = vi.fn(async () => { data.unread = false; return { ok: true, value: true }; });
  const setReplyMode = vi.fn<GroupMethods['setReplyMode']>(async (_key, input) => {
    data.group = { ...data.group, revision: data.group.revision + 1, replyMode: input.replyMode ?? undefined };
    return { ok: true, value: data.group };
  });
  let sequence = 0;
  const setEngineAccess = vi.fn<GroupMethods['setEngineAccess']>(async (_group, input) => {
    const scope = String(++sequence).repeat(64), proof = 'e'.repeat(64);
    const access = input.remember ? { proof, write: input.write, instructions: input.instructions } : undefined;
    data.engines = data.engines?.map(r => r.scope === input.scope ? {
      ...r, scope, access, writable: r.hostReview?.writable ?? r.writable, hostReview: undefined, rememberable: true as const,
    } : r);
    return { ok: true, value: { scope, proof } };
  });
  const revokeEngineAccess = vi.fn<GroupMethods['revokeEngineAccess']>(async (_group, scope) => {
    data.engines = data.engines?.map(r => r.scope === scope ? { ...r, scope: 'c'.repeat(64), access: undefined } : r);
    return { ok: true, value: true };
  });
  const remote = { setEngineAccess, revokeEngineAccess, setReplyMode, view: async () => ({ ok: true, value: data }), list: async () => ({ ok: true, value: [summary()] }), send, cancel, markRead, inspectEngine } as unknown as GroupMethods;
  ctx.provide('remote.dshBot.groups', remote);
  const actions = createGroupActions(ctx, {}), element = document.createElement('div'); document.body.append(element);
  let root = createRoot(element); const t = ((key: keyof typeof en.ui, params?: Record<string, unknown>) =>
    (language === 'en' ? en : zh).ui[key].replace(/\{(\w+)\}/g, (_match, k) => String(params?.[k] ?? k))) as PropsLocale<'dsh-bot'>['t'];
  const render = async () => { await act(async () => root.render(<GroupConversation workspace={workspace} permissionState={permissionState} summary={summary()} actions={actions} bots={catalog}
    expandedTurns={{}} onExpandTurn={() => {}} onOpenSession={async () => {}} t={t} />));
    await vi.waitFor(() => expect(element.querySelector('textarea')).toBeTruthy()); };
  await render();
  return { element, actions, send, cancel, markRead, inspectEngine, setEngineAccess, revokeEngineAccess, setReplyMode, t, data,
    async remount() { await act(async () => root.unmount()); root = createRoot(element); await render(); },
    async refresh() { await act(async () => { for (const listener of [] as Array<() => void>) listener(); await actions.catalog.refresh(); }); },
    async close() { await act(async () => root.unmount()); await ctx.fiber.dispose(); element.remove(); },
  };
}
describe('workspace group composer and management', () => {
  it('previews the configured leader until the owner chooses a different recipient', async () => {
    const f = await composer();
    try {
      f.data.group.leader = required(f.data.members[1]).bot;
      f.data.engines = [{ memberId: 'member:beta', scope: 'a'.repeat(64), directory: '/project', inherited: true, writable: true, rememberable: true }];
      await f.remount();
      expect(f.element.textContent).not.toContain(f.t('groupCode.read', { engine: 'Codex' }));
      const picker = () => required(f.element.querySelector<HTMLButtonElement>('[data-group-reply-picker]'));
      expect(picker().textContent).toContain('beta');
      await fill(field(f.element, f.t('groups.message')), '@alpha hello');
      expect(picker().textContent).toContain('alpha');
      await fill(field(f.element, f.t('groups.message')), 'Next question');
      await click(picker());
      await click(required(f.element.querySelector('[data-reply-member="member:alpha"]')?.closest('button')));
      expect(picker().textContent).toContain('alpha');
      await click(picker());
      await click(button(f.element, f.t('groups.replyPicker.default', { rule: f.t('groups.replyPicker.lead', { name: 'Same name (beta)' }) })));
      expect(picker().textContent).toContain('beta');
      expect(f.setReplyMode).not.toHaveBeenCalled();
    } finally { await f.close(); }
  });
  it.each(['en', 'zh'] as const)('%s picks a stable member, previews explicit overrides and restores the group rule', async language => {
    const f = await composer(language);
    try {
      const trigger = () => required(f.element.querySelector<HTMLButtonElement>('[data-group-reply-picker]'));
      const draft = field(f.element, f.t('groups.message'));
      await fill(draft, 'A draft');
      await click(trigger());
      expect(f.element.querySelectorAll('[data-reply-member]')).toHaveLength(2);
      const row = () => required(f.element.querySelector('[data-reply-member="member:beta"]')?.closest('button'));
      expect(row().textContent).toContain('beta');
      await click(row());
      expect(f.setReplyMode).not.toHaveBeenCalled();
      expect(draft.value).toBe('A draft');
      expect(trigger().textContent).toContain('beta');
      await fill(draft, '@alpha hello');
      expect(trigger().textContent).toContain('alpha');
      expect(f.element.querySelector('[data-group-recipient-conflict]')).not.toBeNull();
      expect(button(f.element, f.t('groups.send')).disabled).toBe(true);
      await click(trigger());
      expect(row().hasAttribute('data-menu-selected')).toBe(true);
      await click(trigger());
      await fill(draft, '@everyone hello');
      expect(trigger().textContent).toContain(f.t('groups.replyPicker.all'));
      expect(button(f.element, f.t('groups.send')).disabled).toBe(true);
      await fill(draft, 'A draft');
      await f.remount();
      expect(trigger().textContent).toContain('beta');
      await click(button(f.element, f.t('groups.send')));
      expect(f.send.mock.calls[0]?.[1]).toMatchObject({ text: 'A draft', memberIds: ['member:beta'], round: false });
      expect(trigger().textContent).toContain('beta');
      f.send.mockResolvedValueOnce({ ok: true, value: { id: 'turn:once' } as never });
      await click(button(f.element, f.t('groups.send')));
      expect(f.send.mock.calls[1]?.[1]).toEqual(f.send.mock.calls[0]?.[1]);
      expect(trigger().textContent).toContain(f.t('groups.replyPicker.all'));
      expect(f.setReplyMode).not.toHaveBeenCalled();
    } finally { await f.close(); }
  });
  it('sends a selected subset as separate replies in roster order, without touching the message text', async () => {
    const f = await composer();
    try {
      f.data.members.push({ ...required(f.data.members[0]), bot: { botId: 'gamma', botCreatedAt: 1 }, id: 'member:gamma', order: 2 });
      await f.remount();
      const draft = field(f.element, f.t('groups.message'));
      await fill(draft, 'Check the release plan');
      await click(required(f.element.querySelector<HTMLButtonElement>('[data-group-reply-picker]')));
      await click(button(f.element, f.t('groups.replyPicker.multiple')));
      const modal = required(document.querySelector('[data-group-multiple-replies]'));
      await click(required(modal.querySelector<HTMLInputElement>('input[value="member:gamma"]')));
      expect(button(modal, f.t('groups.replyPicker.individual', { count: 1 })).disabled).toBe(true);
      await click(required(modal.querySelector<HTMLInputElement>('input[value="member:alpha"]')));
      await click(button(modal, f.t('groups.replyPicker.individual', { count: 2 })));
      expect(draft.value).toBe('Check the release plan');
      expect(f.send).not.toHaveBeenCalled();
      expect(f.element.querySelector('[data-group-reply-picker]')?.textContent).toContain(f.t('groups.replyPicker.individual', { count: 2 }));
      await click(button(f.element, f.t('groups.send')));
      expect(f.send.mock.calls[0]?.[1]).toMatchObject({ text: draft.value, round: false, memberIds: ['member:alpha', 'member:gamma'] });
      expect(f.setReplyMode).not.toHaveBeenCalled();
    } finally { await f.close(); }
  });
  it.each(['en', 'zh'] as const)('%s inserts an editable joint request only into an empty draft, without sending', async language => {
    const f = await composer(language, true, bots.map(b => ({ ...b, name: b.id === 'alpha' ? 'Reviewer' : 'Researcher' })));
    try {
      f.data.jointReply = true;
      await f.remount();
      const choose = async () => {
        await click(required(f.element.querySelector<HTMLButtonElement>('[data-group-reply-picker]')));
        await click(button(f.element, f.t('groups.replyPicker.multiple')));
        const modal = required(document.querySelector('[data-group-multiple-replies]'));
        for (const check of modal.querySelectorAll<HTMLInputElement>('input')) await click(check);
        return modal;
      };
      const modal = await choose();
      expect(modal.querySelector('[data-review-subject]')?.textContent).toContain('Historic reply');
      await click(button(modal, f.t('groups.replyPicker.reviewer', { name: 'Reviewer' })));
      const draft = field(f.element, f.t('groups.message'));
      expect(draft.value).toBe(f.t('groups.replyPicker.jointDraft', { first: 'Researcher', last: 'Reviewer' }));
      expect(f.element.querySelector('[data-group-joint-preview]')?.textContent).toBe(f.t('groups.replyPicker.joint', { first: 'Researcher', last: 'Reviewer' }));
      expect(f.send).not.toHaveBeenCalled();
      expect(f.actions.draft('group-root-one').replyTo?.id).toBe('historic-beta');
      const original = draft.value;
      await fill(draft, `${original} Additional text`);
      expect(button(f.element, f.t('groups.send')).disabled).toBe(true);
      expect(f.element.querySelector('[data-group-review-changed]')).toBeTruthy();
      expect(f.send).not.toHaveBeenCalled();
      await fill(draft, original);
      expect(f.element.querySelector('[data-group-joint-preview]')).toBeTruthy();
      expect(f.element.querySelector('[data-group-review-changed]')).toBeNull();
      await click(button(f.element, f.t('groups.clearReply')));
      expect(button(f.element, f.t('groups.send')).disabled).toBe(true);
      expect(f.element.textContent).toContain(f.t('groups.replyPicker.reviewChanged'));
      await fill(draft, 'Keep this draft');
      expect(button(f.element, f.t('groups.send')).disabled).toBe(true);
      await click(button(f.element, f.t('groups.replyPicker.releaseReview')));
      expect(f.actions.draft('group-root-one').jointDraft).toBeUndefined();
      expect(f.send).not.toHaveBeenCalled();
      const current = await choose();
      expect(current.textContent).not.toContain(f.t('groups.replyPicker.synthesize'));
      expect(current.querySelector('[data-review-guidance]')?.textContent).toBe(f.t('groups.replyPicker.reviewGuide'));
      expect(draft.value).toBe('Keep this draft');
    } finally { await f.close(); }
  });
  it('requires an explicit subject and binds both recipients and the selected message even after a newer answer', async () => {
    const f = await composer('zh', true, bots.map(b => ({ ...b, name: b.id === 'alpha' ? '总管' : '研究员' })));
    try {
      f.data.jointReply = true;
      const target = required(f.data.messages[0]);
      f.data.messages.push({ ...target, id: 'newer', text: 'Different answer', seq: 2 });
      await f.remount();
      const draft = field(f.element, f.t('groups.message'));
      await fill(draft, '@总管 请与研究员一起分析一下这个方案吧。');
      expect(button(f.element, f.t('groups.send')).disabled).toBe(true);
      expect(f.element.textContent).toContain(f.t('groups.replyPicker.quoteHint'));
      await act(async () => f.actions.reply('group-root-one', target));
      await click(button(f.element, f.t('groups.send')));
      expect(f.send).toHaveBeenCalledTimes(1);
      expect(f.send.mock.calls[0]?.[1]).toMatchObject({
        replyTo: 'historic-beta', memberIds: ['member:alpha'], jointPartnerId: 'member:beta',
      });
    } finally { await f.close(); }
  });
  it('sends to all once and restores the saved quiet preference after a successful submission', async () => {
    const f = await composer();
    try {
      f.data.group.replyMode = { kind: 'mentions' };
      await f.remount();
      await click(required(f.element.querySelector<HTMLButtonElement>('[data-group-reply-picker]')));
      await click(button(f.element, f.t('groups.replyPicker.all')));
      await fill(field(f.element, f.t('groups.message')), 'Please check');
      f.send.mockResolvedValueOnce({ ok: true, value: { id: 'turn:once' } as never });
      await click(button(f.element, f.t('groups.send')));
      expect(f.send.mock.calls[0]?.[1]).toMatchObject({ text: 'Please check', round: true, memberIds: [], expectedReplyMode: { kind: 'mentions' } });
      expect(f.element.querySelector('[data-group-reply-picker]')?.textContent).toContain(f.t('groups.replyPicker.mentions'));
      expect(f.setReplyMode).not.toHaveBeenCalled();
    } finally { await f.close(); }
  });
  it('does not consume saved write access when the picker selects a fixed recipient temporarily', async () => {
    const f = await composer();
    try {
      const route = { memberId: 'member:beta', scope: 'a'.repeat(64), inherited: true, directory: '/project', writable: true, rememberable: true as const,
        access: { proof: 'b'.repeat(64), write: true, instructions: true } };
      f.data.group.replyMode = { kind: 'member', memberId: route.memberId };
      f.data.engines = [route];
      await f.remount();
      await click(required(f.element.querySelector<HTMLButtonElement>('[data-group-reply-picker]')));
      await click(required(f.element.querySelector('[data-reply-member="member:beta"]')?.closest('button')));
      await fill(field(f.element, f.t('groups.message')), 'Read the sources');
      await click(button(f.element, f.t('groups.send')));
      expect(f.send).not.toHaveBeenCalled();
      expect(f.inspectEngine).toHaveBeenCalledOnce();
      const dialog = required(document.querySelector('[data-group-engine-consent]'));
      expect(dialog.textContent).not.toContain(f.t('groupCode.writeOnce'));
      await click(button(document, f.t('groupCode.sendRead')));
      expect(f.send.mock.calls[0]?.[1]).toMatchObject({
        memberIds: [route.memberId], engines: [{ memberId: route.memberId, write: false, instructions: false }],
      });
      expect(f.send.mock.calls[0]?.[1].engines?.[0]).not.toHaveProperty('defaultTarget');
      expect(f.send.mock.calls[0]?.[1].engines?.[0]).not.toHaveProperty('remember');
    } finally { await f.close(); }
  });
  it('previews a matching joint request in execution order and requests read-only access for its peer alone', async () => {
    const f = await composer('zh', true, bots.map(b => ({ ...b, name: b.id === 'alpha' ? '总管' : '研究员' })));
    try {
      f.data.engines = [{ memberId: 'member:beta', scope: 'a'.repeat(64), directory: '/project', inherited: true, writable: true, rememberable: true }];
      await f.remount();
      const draft = field(f.element, f.t('groups.message'));
      const request = '@总管 请与研究员一起分析一下这个方案吧。';
      const preview = () => f.element.querySelector('[data-group-joint-preview]');
      await fill(draft, '@总管 @研究员 一起研究');
      expect(preview()).toBeNull();
      await fill(draft, request);
      expect(preview()?.textContent).toBe(f.t('groups.replyPicker.joint', { first: '研究员', last: '总管' }));
      expect(f.element.querySelector('[data-group-reply-picker]')?.textContent).toContain(f.t('groups.replyPicker.count', { count: 2 }));
      await click(button(f.element, f.t('groups.send')));
      expect(f.inspectEngine).toHaveBeenCalledOnce();
      await click(button(document, f.t('groupCode.sendRead')));
      expect(f.send.mock.calls[0]?.[1]).toMatchObject({
        text: request, memberIds: ['member:alpha'], engines: [{ memberId: 'member:beta', delegate: true, write: false }],
      });
      await act(async () => f.actions.reply('group-root-one', required(f.data.messages[0])));
      expect(preview()).toBeNull();
    } finally { await f.close(); }
  });
  it('keeps a legacy Host default read-only without manufacturing a mention', async () => {
    const f = await composer();
    try {
      const mode = { kind: 'member' as const, memberId: 'member:beta' };
      f.data.group.replyMode = mode;
      f.data.engines = f.data.members.map((member, i) => ({ memberId: member.id, scope: String(i).repeat(64),
        inherited: true, directory: '/workspace/project', writable: true }));
      await f.remount();
      await fill(field(f.element, f.t('groups.message')), 'Check this');
      await click(button(f.element, f.t('groups.send')));
      expect(f.inspectEngine).toHaveBeenCalledOnce();
      expect(f.inspectEngine.mock.calls[0]?.[1]).toBe('1'.repeat(64));
      expect(document.querySelector('[data-group-engine-consent]')?.textContent).not.toContain(f.t('groupCode.writeOnce'));
      await click(button(document, f.t('groupCode.sendRead')));
      expect(f.send.mock.calls[0]?.[1]).toMatchObject({ text: 'Check this', memberIds: [], expectedReplyMode: mode,
        engines: [{ memberId: 'member:beta', write: false }] });
    } finally { await f.close(); }
  });
  it.each(['en', 'zh'] as const)('%s configures Codex from an empty composer, persists and downgrades without sending', async language => {
    const f = await composer(language);
    try {
      const memberId = 'member:beta', scope = 'a'.repeat(64), engine = 'Codex';
      f.data.group.replyMode = { kind: 'member', memberId };
      f.data.engines = [{ memberId, scope, directory: '/project', inherited: true, writable: true, rememberable: true }];
      await f.remount();
      const open = (key: 'groupCode.read' | 'groupCode.edit' | 'groupCode.editNext') =>
        click(button(f.element, f.t(key, { engine })));
      const save = () => click(button(document, f.t('groupCode.save')));
      const draft = () => field(f.element, f.t('groups.message'));
      expect(draft().value).toBe('');
      expect(button(f.element, f.t('groups.send')).disabled).toBe(true);
      await open('groupCode.read');
      await click(field(document, f.t('groupCode.writeAlways')));
      await click(field(document, f.t('groupCode.instructions')));
      await save();
      expect(f.setEngineAccess.mock.calls[0]?.[1]).toEqual({ scope, proof: 'f'.repeat(64), write: true, instructions: true, remember: true });
      expect(draft().value).toBe('');
      expect(button(f.element, f.t('groupCode.edit', { engine })).disabled).toBe(false);
      await f.remount();
      await fill(draft(), 'Draft stays here');
      await open('groupCode.edit');
      expect(field(document, f.t('groupCode.writeAlways'))).toMatchObject({ checked: true });
      expect(field(document, f.t('groupCode.instructions'))).toMatchObject({ checked: true });
      await click(field(document, f.t('groupCode.readOnly')));
      await click(button(document, f.t('actions.cancel')));
      expect(f.setEngineAccess).toHaveBeenCalledOnce();
      await open('groupCode.edit');
      await click(field(document, f.t('groupCode.writeNext')));
      await save();
      expect(f.setEngineAccess.mock.calls[1]?.[1]).toMatchObject({ write: true, instructions: true, remember: false });
      expect(f.data.engines?.[0]?.access).toBeUndefined();
      expect(draft().value).toBe('Draft stays here');
      expect(f.send).not.toHaveBeenCalled();
      expect(button(f.element, f.t('groupCode.editNext', { engine })).disabled).toBe(false);
      f.send.mockResolvedValueOnce({ ok: true, value: { id: 'turn:once' } as never });
      await click(button(f.element, f.t('groups.send')));
      expect(f.send.mock.calls[0]?.[1].engines).toEqual([{ memberId, defaultTarget: true, write: true, instructions: true, scope: 'e'.repeat(64) }]);
      expect(button(f.element, f.t('groupCode.read', { engine })).disabled).toBe(false);
      await fill(draft(), 'Read this time');
      await click(button(f.element, f.t('groups.send')));
      expect(f.send.mock.calls[1]?.[1].engines).toMatchObject([{ memberId, write: false, instructions: true }]);
      await f.remount();
      await open('groupCode.read');
      expect(field(document, f.t('groupCode.readOnly'))).toMatchObject({ checked: true });
      expect(field(document, f.t('groupCode.instructions'))).toMatchObject({ checked: false });
      await click(field(document, f.t('groupCode.readAlways')));
      await save();
      await f.remount();
      await open('groupCode.read');
      expect(field(document, f.t('groupCode.readAlways'))).toMatchObject({ checked: true });
      await click(field(document, f.t('groupCode.readOnly')));
      await save();
      expect(f.data.engines?.[0]?.access).toBeUndefined();
      expect(f.send).toHaveBeenCalledTimes(2);
    } finally { await f.close(); }
  });

  it.each([true, false])('offers a new, scoped Codex review after a Host upgrade, directory writable=%s', async writable => {
    const f = await composer('zh');
    try {
      const memberId = 'member:beta', scope = 'a'.repeat(64), engine = 'Codex';
      f.data.group.replyMode = { kind: 'member', memberId };
      f.data.engines = [{ memberId, scope, directory: '/project', inherited: true, writable: false, hostReview: { writable } }];
      await f.remount();
      const open = () => click(button(f.element, f.t('groupCode.read', { engine })));
      expect(field(f.element, f.t('groups.message')).value).toBe('');
      f.inspectEngine.mockRejectedValueOnce(new Error('account changed'));
      await open();
      expect(button(document, f.t('groupCode.save')).disabled).toBe(true);
      await click(button(document, f.t('actions.cancel')));
      expect(f.setEngineAccess).not.toHaveBeenCalled();
      await open();
      const dialog = required(document.querySelector<HTMLElement>('[data-group-engine-consent]'));
      expect(dialog.textContent).toContain(f.t('groupCode.hostReview'));
      expect(dialog.textContent?.includes(f.t('groupCode.writeAlways'))).toBe(writable);
      await click(field(dialog, f.t(writable ? 'groupCode.writeAlways' : 'groupCode.readAlways')));
      await click(button(document, f.t('groupCode.save')));
      expect(f.setEngineAccess.mock.calls[0]?.[1]).toEqual({ scope, proof: 'f'.repeat(64), write: writable, remember: true, instructions: false });
      expect(f.send).not.toHaveBeenCalled();
      await f.remount();
      expect(button(f.element, f.t(writable ? 'groupCode.edit' : 'groupCode.read', { engine })).disabled).toBe(false);
      await fill(field(f.element, f.t('groups.message')), 'After upgrade');
      await click(button(f.element, f.t('groups.send')));
      expect(f.send.mock.calls[0]?.[1].engines).toMatchObject([{ memberId, write: writable, defaultTarget: true, scope: 'e'.repeat(64) }]);
      expect(f.inspectEngine).toHaveBeenCalledTimes(2);
    } finally { await f.close(); }
  });

  it('retains the next-turn receipt for an uncertain retry and rotates page access on revoke', async () => {
    const f = await composer();
    try {
      const memberId = 'member:beta', scope = 'a'.repeat(64);
      f.data.group.replyMode = { kind: 'member', memberId };
      f.data.engines = [{ memberId, scope, directory: '/project', inherited: true, writable: true, rememberable: true }];
      await f.remount();
      const open = () => click(button(f.element, f.t('groupCode.read', { engine: 'Codex' })));
      await open();
      await click(field(document, f.t('groupCode.writeNext')));
      await click(button(document, f.t('groupCode.save')));
      await fill(field(f.element, f.t('groups.message')), 'Edit once');
      const send = () => click(button(f.element, f.t('groups.send')));
      await send();
      const first = required(f.send.mock.calls[0])[1];
      expect(first.engines).toMatchObject([{ memberId, write: true }]);
      f.send.mockResolvedValueOnce({ ok: true, value: { id: 'turn:receipt' } as never });
      await send();
      expect(f.send.mock.calls[1]?.[1]).toEqual(first);
      await open();
      await click(button(document, f.t('groupCode.revoke')));
      expect(f.revokeEngineAccess.mock.calls[0]?.[1]).toBe('1'.repeat(64));
      expect(f.send).toHaveBeenCalledTimes(2);
    } finally { await f.close(); }
  });

  it('keeps blank access changes separate from sending on a failed save or stale review', async () => {
    const f = await composer();
    try {
      const memberId = 'member:beta', scope = 'a'.repeat(64);
      const route = { memberId, scope, directory: '/project', inherited: true, writable: true, rememberable: true as const };
      f.data.group.replyMode = { kind: 'member', memberId };
      f.data.engines = [route];
      await f.remount();
      const open = () => click(button(f.element, f.t('groupCode.read', { engine: 'Codex' })));
      await open();
      await click(field(document, f.t('groupCode.writeAlways')));
      f.setEngineAccess.mockRejectedValueOnce(new Error('offline'));
      await click(button(document, f.t('groupCode.save')));
      expect(f.element.textContent).toContain(f.t('groupCode.saveFailed'));
      await open();
      f.data.engines = [{ ...route, scope: 'd'.repeat(64), writable: false }];
      await act(async () => f.actions.refreshRoster({ groupId: f.data.group.id, groupCreatedAt: f.data.group.createdAt }));
      expect(button(document, f.t('groupCode.save')).disabled).toBe(true);
      expect(f.setEngineAccess).toHaveBeenCalledOnce();
      expect(f.send).not.toHaveBeenCalled();
    } finally { await f.close(); }
  });

  it.each(['en', 'zh'] as const)('%s offers scoped access for the saved responder and revokes without sending a message', async language => {
    const f = await composer(language);
    try {
      const memberId = 'member:beta', scope = 'a'.repeat(64);
      const mode = { kind: 'member' as const, memberId };
      const route = { memberId, scope, directory: '/project', inherited: true, writable: true, rememberable: true as const };
      f.data.group.replyMode = mode;
      f.data.engines = [route];
      await f.remount();
      const send = async (text: string) => {
        await fill(field(f.element, f.t('groups.message')), text);
        await click(button(f.element, f.t('groups.send')));
      };
      await send('Read this');
      const dialog = required(document.querySelector<HTMLElement>('[data-group-engine-consent]'));
      expect(field(dialog, f.t('groupCode.readOnly'))).toMatchObject({ checked: true });
      await click(field(dialog, f.t('groupCode.writeOnce')));
      await click(field(dialog, f.t('groupCode.writeAlways')));
      expect(field(dialog, f.t('groupCode.writeOnce'))).toMatchObject({ checked: false });
      await click(field(dialog, f.t('groupCode.instructions')));
      await click(button(document, f.t('groupCode.saveSend')));
      expect(f.send.mock.calls[0]?.[1]).toMatchObject({ expectedReplyMode: mode, memberIds: [],
        engines: [{ memberId, instructions: true, defaultTarget: true, write: true, remember: true }] });
      const access = { proof: 'd'.repeat(64), write: true, instructions: true };
      f.data.engines = [{ ...route, scope: 'b'.repeat(64), access }];
      await f.remount();
      await send('Edit this');
      expect(f.inspectEngine).toHaveBeenCalledOnce();
      expect(document.querySelector('[data-group-engine-consent]')).toBeNull();
      expect(f.send.mock.calls[1]?.[1].engines).toEqual([{ memberId, instructions: true, defaultTarget: true, write: true, scope: access.proof }]);
      await fill(field(f.element, f.t('groups.message')), '');
      await click(button(f.element, f.t('groupCode.edit', { engine: 'Codex' })));
      expect(field(document, f.t('groupCode.writeAlways'))).toMatchObject({ checked: true });
      await click(button(document, f.t('groupCode.revoke')));
      expect(f.revokeEngineAccess.mock.calls[0]?.[1]).toBe('b'.repeat(64));
      expect(f.send).toHaveBeenCalledTimes(2);
      await send('After revoke');
      expect(f.inspectEngine).toHaveBeenCalledTimes(3);
      expect(field(document, f.t('groupCode.writeAlways'))).toMatchObject({ checked: false });
    } finally { await f.close(); }
  });
  it.each([
    ['antigravity', 'engine.antigravityGroupUnavailable'],
    ['acp', 'acp.groupUnavailable'],
    ['codex', 'groupCode.unsupported'],
  ] as const)('keeps handoff visible while %s is unavailable and requires fresh consent after refresh', async (engine, issue) => {
    const f = await composer('zh');
    try {
      const mode = { kind: 'member' as const, memberId: 'member:beta' };
      const primary = engine === 'acp' ? [] : [{ memberId: mode.memberId, scope: 'a'.repeat(64),
        directory: '/project', inherited: true, writable: true }];
      const peer = { memberId: 'member:alpha', engine, directory: '/project', inherited: true, writable: false };
      f.data.group.replyMode = mode;
      f.data.engines = [...primary, { ...peer, scope: '' }];
      await f.remount();
      const text = '请安排同伴核对文档';
      await fill(field(f.element, f.t('groups.message')), text);
      const handoff = () => click(button(f.element, f.t('groupCode.handoff')));
      await handoff();
      expect(f.element.textContent).toContain(f.t(issue));
      expect(field(f.element, f.t('groups.message')).value).toBe(text);
      expect(document.querySelector('[data-group-engine-consent]')).toBeNull();
      expect(f.inspectEngine).not.toHaveBeenCalled();
      expect(f.send).not.toHaveBeenCalled();

      const scope = 'b'.repeat(64);
      f.data.engines = [...primary, { ...peer, scope }];
      await act(async () => f.actions.refreshRoster({ groupId: f.data.group.id, groupCreatedAt: f.data.group.createdAt }));
      expect(f.inspectEngine).not.toHaveBeenCalled();
      await handoff();
      expect(f.element.textContent).not.toContain(f.t(issue));
      expect(f.inspectEngine.mock.calls.map(([, value]) => value)).toEqual([...primary.map(r => r.scope), scope]);
      expect(f.send).not.toHaveBeenCalled();
      await click(button(document, f.t('groupCode.sendRead')));
      expect(f.send.mock.calls[0]?.[1]).toMatchObject({ text, expectedReplyMode: mode, engines: [
        ...primary.map(r => ({ memberId: r.memberId, write: false })),
        { memberId: peer.memberId, engine, delegate: true, write: false, scope: 'f'.repeat(64) },
      ] });
    } finally { await f.close(); }
  });
  it('only offers scoped peers when another inherited engine is unavailable', async () => {
    const unavailable = bot({ id: 'gamma', name: 'Offline peer' });
    const f = await composer('en', true, [...bots, unavailable]);
    try {
      f.data.members.push({ ...required(f.data.members[0]), id: 'member:gamma', order: 2,
        bot: { botId: unavailable.id, botCreatedAt: unavailable.createdAt } });
      f.data.group.replyMode = { kind: 'member', memberId: 'member:beta' };
      const peer = { memberId: 'member:alpha', scope: 'b'.repeat(64), directory: '/project', inherited: true, writable: false };
      f.data.engines = [peer, { ...peer, memberId: 'member:gamma', engine: 'antigravity', scope: '' }];
      await f.remount();
      await fill(field(f.element, f.t('groups.message')), 'Ask a teammate to check.');
      await click(button(f.element, f.t('groupCode.handoff')));
      expect(f.inspectEngine.mock.calls.map(([, scope]) => scope)).toEqual([peer.scope]);
      expect(required(document.querySelector('[data-group-engine-consent]')).textContent).not.toContain(unavailable.name);
      await click(button(document, f.t('groupCode.sendRead')));
      expect(f.send.mock.calls[0]?.[1].engines).toMatchObject([{ memberId: peer.memberId, delegate: true, write: false }]);
    } finally { await f.close(); }
  });
  it('requests separate read-only engine delegation without carrying a saved write into a team', async () => {
    const f = await composer();
    try {
      const route = { memberId: 'member:beta', scope: 'a'.repeat(64), directory: '/project', inherited: true, writable: true,
        rememberable: true as const, access: { proof: 'd'.repeat(64), write: true, instructions: true } };
      f.data.group.replyMode = { kind: 'member', memberId: route.memberId };
      f.data.engines = [route, { memberId: 'member:alpha', scope: 'b'.repeat(64), directory: '/project',
        inherited: true, writable: false, engine: 'antigravity' }];
      await f.remount();
      await fill(field(f.element, f.t('groups.message')), 'Ask alpha to check.');
      await click(button(f.element, f.t('groupCode.handoff')));
      expect(f.inspectEngine).toHaveBeenCalledTimes(2);
      expect(f.send).not.toHaveBeenCalled();
      expect(document.querySelector('[data-group-engine-consent]')?.textContent).toContain(f.t('groupCode.handoffHint'));
      await click(field(document, 'Same name'));
      expect(button(document, f.t('groupCode.sendRead')).disabled).toBe(true);
      expect(document.querySelector('[data-group-engine-consent] [role="status"]')?.textContent).toBe(f.t('groupCode.chooseDelegate'));
      await click(field(document, 'Same name'));
      expect(document.querySelector('[data-group-engine-consent] [role="status"]')).toBeNull();
      await click(button(document, f.t('groupCode.sendRead')));
      const grants = f.send.mock.calls[0]?.[1].engines;
      expect(grants).toMatchObject([{ memberId: route.memberId, write: false },
        { memberId:'member:alpha', engine:'antigravity', delegate:true, write:false }]);
      expect(grants?.[0]?.delegate).toBeUndefined();
      expect(grants?.[0]?.scope).not.toBe(route.access.proof);
    } finally { await f.close(); }
  });
  it('retries the original request after remembering access rotates the proof and the response is lost', async () => {
    const f = await composer();
    try {
      const memberId = 'member:beta', text = 'Append one line';
      const route = { memberId, scope: 'a'.repeat(64), directory: '/project', inherited: true, writable: true, rememberable: true as const };
      f.data.group.replyMode = { kind: 'member', memberId };
      f.data.engines = [route];
      await f.remount();
      const send = () => click(button(f.element, f.t('groups.send')));
      await fill(field(f.element, f.t('groups.message')), text);
      await send();
      await click(field(document, f.t('groupCode.writeAlways')));
      await click(button(document, f.t('groupCode.saveSend')));
      const original = required(f.send.mock.calls[0])[1];
      expect(original.engines).toMatchObject([{ memberId, write: true, remember: true }]);
      expect(f.element.textContent).toContain(f.t('groups.export.sendFailed'));

      const access = { proof: 'd'.repeat(64), write: true, instructions: false };
      f.data.engines = [{ ...route, scope: 'b'.repeat(64), access }];
      f.data.turns.push({
        id: 'turn:saved', group: { groupId: f.data.group.id, groupCreatedAt: 1 }, operationId: original.operationId,
        requestDigest: 'hash', inputMessageId: 'msg:saved', createdAt: 1, updatedAt: 1, revision: 1,
        schemaVersion: 1, membershipRevision: 1, orderedMemberIds: [memberId], mode: 'natural',
        contextThroughSeq: -1, state: 'completed',
      });
      await f.remount();
      f.send.mockResolvedValueOnce({ ok: true, value: required(f.data.turns[0]) });
      await send();
      expect(f.send.mock.calls[1]?.[1]).toEqual(original);
      expect(field(f.element, f.t('groups.message')).value).toBe('');
      await fill(field(f.element, f.t('groups.message')), text);
      await send();
      const next = required(f.send.mock.calls[2])[1];
      expect(next.operationId).not.toBe(original.operationId);
      expect(next.engines).toMatchObject([{ memberId, scope: access.proof, write: true }]);
      expect(f.inspectEngine).toHaveBeenCalledOnce();
    } finally { await f.close(); }
  });
  it.each(['rotation', 'role', 'fallback', 'preference', 'mention'] as const)('keeps attachments on the selected DSH member despite an unavailable bystander (%s)', async rule => {
    const f = await composer();
    try {
      const [alpha, beta] = [required(f.data.members[0]), required(f.data.members[1])];
      const group = f.data.group;
      group.mode = rule === 'rotation' || rule === 'preference' ? 'round-robin' : 'natural';
      group.nextMemberId = rule === 'rotation' ? beta.id : alpha.id;
      group.onDemand = group.mode === 'natural';
      group.memberRoles = [{ bot: rule === 'mention' ? alpha.bot : beta.bot, role: 'proofreading' }];
      if (rule === 'preference') group.replyMode = { kind: 'member', memberId: beta.id };
      f.data.members.reverse();
      f.data.engines = [{ memberId: rule === 'fallback' ? beta.id : alpha.id,
        scope: '', inherited: true, directory: '/project', writable: false, engine: 'antigravity' }];
      await f.remount();
      const text = rule === 'fallback' ? 'unmatched' : rule === 'mention' ? '@beta proofreading' : 'proofreading';
      await fill(field(f.element, f.t('groups.message')), text);
      await act(async () => f.actions.patchDraft(group.rootSessionId, value => ({ ...value,
        uploads: [{ id: 'a', name: 'file.txt', bytes: 3, state: 'uploaded', receiptId: 'receipt' }] })));
      await click(button(f.element, f.t('groups.send')));
      expect(f.inspectEngine).not.toHaveBeenCalled();
      expect(f.send.mock.calls[0]?.[1]).toMatchObject({ text, fileReceiptIds: ['receipt'], memberIds: rule === 'mention' ? [beta.id] : [] });
      expect(f.send.mock.calls[0]?.[1].engines).toBeUndefined();
    } finally { await f.close(); }
  });
  it.each(['round-robin', 'natural'] as const)('only inspects the intended external respondent in %s and keeps broadcast checks', async mode => {
    const f = await composer();
    try {
      const beta = required(f.data.members[1]);
      Object.assign(f.data.group, { mode, nextMemberId: beta.id, onDemand: mode === 'natural',
        memberRoles: [{ bot: beta.bot, role: 'proofreading' }] });
      f.data.engines = f.data.members.map(member => ({ memberId: member.id, inherited: true, directory: '/project',
        scope: member.id === beta.id ? 'b'.repeat(64) : '', writable: true }));
      await f.remount();
      await fill(field(f.element, f.t('groups.message')), 'proofreading');
      await click(button(f.element, f.t('groups.send')));
      expect(f.inspectEngine.mock.calls.map(([, scope]) => scope)).toEqual(['b'.repeat(64)]);
      expect(f.send).not.toHaveBeenCalled();
      await click(button(document, f.t('groupCode.sendRead')));
      expect(f.send.mock.calls[0]?.[1]).toMatchObject({ memberIds: [], engines: [{ memberId: beta.id, write: false }] });
      if (mode === 'natural') await fill(field(f.element, f.t('groups.message')), '@everyone proofreading');
      await click(button(f.element, f.t(mode === 'natural' ? 'groups.send' : 'groups.round')));
      expect(f.element.textContent).toContain(f.t('groupCode.unsupported'));
      expect(f.send).toHaveBeenCalledOnce();
    } finally { await f.close(); }
  });
  it.each(['zh', 'en'] as const)('%s explains how to switch a supervised leader before inspecting an external engine', async language => {
    const f = await composer(language);
    try {
      const leader = required(f.data.members[0]);
      Object.assign(f.data.group, { leader: leader.bot, supervision: true });
      f.data.engines = [{ memberId: leader.id, scope: 'a'.repeat(64), inherited: true, directory: '/project', writable: true }];
      await f.remount();
      const draft = field(f.element, f.t('groups.message'));
      await fill(draft, 'Coordinate this');
      expect(f.element.querySelector('[data-group-supervision-model]')?.textContent).toBe(f.t('groups.supervisionNativeLeader'));
      expect(button(f.element, f.t('groups.send')).disabled).toBe(true);
      await act(async () => draft.closest('form')?.requestSubmit());
      expect(f.inspectEngine).not.toHaveBeenCalled();
      expect(f.send).not.toHaveBeenCalled();
      expect(draft.value).toBe('Coordinate this');

      f.data.engines = [];
      f.data.group.memberModelSelections = [{ memberId: leader.id, modelSelection: { provider: 'fixture', model: 'native' } }];
      await act(async () => f.actions.refreshRoster({ groupId: f.data.group.id, groupCreatedAt: f.data.group.createdAt }));
      expect(f.element.querySelector('[data-group-supervision-model]')).toBeNull();
      await click(button(f.element, f.t('groups.send')));
      expect(f.send.mock.calls[0]?.[1].text).toBe('Coordinate this');
    } finally { await f.close(); }
  });
  it.each(['default', 'member', 'mentions'])('requires new read-only consent for every supervised team turn with %s replies', async rule => {
    const f=await composer();
    try {
      const leader=f.data.members[0];
      if (!leader) throw new Error('missing leader');
      Object.assign(f.data.group,{mode:'natural',leader:leader.bot,supervision:true});
      if (rule === 'member') f.data.group.replyMode = { kind: 'member', memberId: leader.id };
      if (rule === 'mentions') f.data.group.replyMode = { kind: 'mentions' };
      f.data.engines=[{memberId:'member:beta',scope:'b'.repeat(64),inherited:true,directory:'/workspace/project',writable:true}];
      await f.remount();
      for (const check of ['First check','Second check']) {
        const text = rule === 'mentions' ? `@alpha ${check}` : check;
        await fill(field(f.element,f.t('groups.message')),text);
        await click(button(f.element,f.t('groups.send')));
        const dialog=document.querySelector('[data-group-engine-consent]');
        expect(dialog?.textContent).toContain(f.t('groupCode.team'));
        expect(dialog?.textContent).not.toContain(f.t('groupCode.writeOnce'));
        await click(button(document,f.t('groupCode.sendRead')));
        expect(f.send.mock.calls.at(-1)?.[1]).toMatchObject({text,engines:[{memberId:'member:beta',delegate:true,write:false}]});
      }
      expect(f.inspectEngine).toHaveBeenCalledTimes(2);
    } finally { await f.close(); }
  });
  it.each(['offline', 'upload', 'excluded'])('keeps an ordinary supervised request native when an external peer is %s', async condition => {
    const f = await composer();
    try {
      const group = f.data.group;
      Object.assign(group, { leader: required(f.data.members[0]).bot, supervision: true });
      f.data.engines = [{ memberId: 'member:beta', scope: condition === 'offline' ? '' : 'b'.repeat(64),
        inherited: true, directory: '/project', writable: true }];
      await f.remount();
      const text = 'Coordinate this';
      await fill(field(f.element, f.t('groups.message')), text);
      if (condition === 'upload') await act(async () => f.actions.patchDraft(group.rootSessionId, value => ({ ...value,
        uploads: [{ id: 'a', name: 'file.txt', bytes: 3, state: 'uploaded', receiptId: 'receipt' }] })));
      await click(button(f.element, f.t('groups.send')));
      if (condition === 'excluded') {
        expect(f.send).not.toHaveBeenCalled();
        await click(field(document, 'Same name'));
        await click(button(document, f.t('groupCode.sendRead')));
      } else expect(f.inspectEngine).not.toHaveBeenCalled();
      const sent = required(f.send.mock.calls[0])[1];
      expect(sent).toMatchObject({ text, memberIds: [], fileReceiptIds: condition === 'upload' ? ['receipt'] : [] });
      expect(sent.engines).toBeUndefined();
    } finally { await f.close(); }
  });
  it.each(['default', 'mentions'])('requires every external participant in a planned discussion with %s replies', async rule => {
    const gamma = bot({ id: 'gamma', name: 'Third member' });
    const f = await composer('zh', true, [...bots, gamma]);
    try {
      const leader = required(f.data.members[0]);
      const group = f.data.group;
      Object.assign(group, { leader: leader.bot, supervision: true });
      if (rule === 'mentions') group.replyMode = { kind: 'mentions' };
      f.data.members.push({ ...leader, id: 'member:gamma', order: 2, bot: { botId: gamma.id, botCreatedAt: gamma.createdAt } });
      const peer = { memberId: 'member:beta', scope: 'b'.repeat(64), inherited: true, directory: '/project', writable: true };
      const offline = { ...peer, memberId: 'member:gamma', engine: 'antigravity' as const, scope: '' };
      f.data.engines = [peer, offline];
      await f.remount();
      const text = rule === 'mentions' ? '@alpha 请主持两轮讨论' : '请主持两轮讨论';
      const draft = field(f.element, f.t('groups.message'));
      await fill(draft, text);
      await click(button(f.element, f.t('groups.send')));
      expect(f.element.textContent).toContain(f.t('engine.antigravityGroupUnavailable'));
      expect(f.inspectEngine).not.toHaveBeenCalled();
      expect(f.send).not.toHaveBeenCalled();
      expect(draft.value).toBe(text);
      f.data.engines = [peer, { ...offline, scope: 'c'.repeat(64) }];
      await act(async () => f.actions.refreshRoster({ groupId: group.id, groupCreatedAt: group.createdAt }));
      await click(button(f.element, f.t('groups.send')));
      expect(f.inspectEngine.mock.calls.map(([, scope]) => scope)).toEqual([peer.scope, 'c'.repeat(64)]);
      expect(f.send).not.toHaveBeenCalled();
      const dialog = required(document.querySelector('[data-group-engine-consent]'));
      expect(dialog.textContent).toContain(gamma.name);
      expect(dialog.querySelectorAll('input[type=checkbox]')).toHaveLength(1); // Instructions only.
      await click(button(document, f.t('groupCode.sendRead')));
      expect(f.send.mock.calls[0]?.[1]).toMatchObject({ text, engines: [
        { memberId: peer.memberId, delegate: true, write: false },
        { memberId: offline.memberId, delegate: true, write: false },
      ] });
    } finally { await f.close(); }
  });
  it('blocks a stale one-off selection and skips engine checks after clearing it for a quiet post', async () => {
    const f = await composer();
    try {
      f.data.group.replyMode = { kind: 'mentions' };
      f.data.engines = [{ memberId: 'member:alpha', scope: 'a'.repeat(64), inherited: true, directory: '/project', writable: true }];
      await f.remount();
      const draft = field(f.element, f.t('groups.message'));
      await fill(draft, 'For the record');
      await click(required(f.element.querySelector<HTMLButtonElement>('[data-group-reply-picker]')));
      await click(button(f.element, f.t('groups.replyPicker.all')));
      f.data.group.membershipRevision++;
      await act(async () => f.actions.refreshRoster({ groupId: f.data.group.id, groupCreatedAt: 1 }));
      expect(f.element.textContent).toContain(f.t('groups.replyPicker.stale'));
      expect(button(f.element, f.t('groups.send')).disabled).toBe(true);
      await click(button(f.element, f.t('groups.replyPicker.reset')));
      expect(f.setReplyMode).not.toHaveBeenCalled();
      expect(draft.value).toBe('For the record');
      await click(button(f.element, f.t('groups.send')));
      expect(f.inspectEngine).not.toHaveBeenCalled();
      expect(f.send.mock.calls[0]?.[1]).toMatchObject({ text: draft.value, memberIds: [], expectedReplyMode: { kind: 'mentions' } });
    } finally { await f.close(); }
  });
  it.each(['projection', 'command'] as const)('refreshes the Antigravity scope before the first inspection after a permission %s change', async change => {
    const listeners = new Set<() => void>();
    let snapshot: GroupPermissionSnapshot = { catalog: null, currentValue: 'workspace-write', loading: false,
      saving: false, loadError: false, saveError: false, catalogVersion: 1 };
    const publish = (patch: Partial<GroupPermissionSnapshot>) => {
      snapshot = { ...snapshot, ...patch };
      for (const listener of listeners) listener();
    };
    const f = await composer('zh', true, bots, {
      rootSessionId: summary().group.rootSessionId,
      store: { getSnapshot: () => snapshot, subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; } },
      select: vi.fn(), refresh: vi.fn(), dispose: vi.fn(),
    });
    try {
      const route = { memberId: 'member:beta', engine: 'antigravity' as const, inherited: true, directory: '/project', writable: false };
      f.data.group.replyMode = { kind: 'member', memberId: route.memberId };
      f.data.engines = [{ ...route, scope: 'a'.repeat(64) }];
      await f.remount();
      const draft = field(f.element, f.t('groups.message'));
      await fill(draft, '第一次核对');
      f.data.engines = [{ ...route, scope: 'b'.repeat(64) }];
      // Permission commands can finish before their native projection arrives.
      await act(async () => {
        if (change === 'command') { publish({ saving: true }); publish({ saving: false }); }
        else publish({ currentValue: 'read-only' });
      });
      await click(button(f.element, f.t('groups.send')));
      expect(f.inspectEngine.mock.calls.map(call => call[1])).toEqual(['b'.repeat(64)]);
      if (change === 'command') await act(async () => publish({ currentValue: 'read-only' }));
      expect(f.send).not.toHaveBeenCalled();
      expect(button(document, f.t('groupCode.sendRead')).disabled).toBe(false);
      expect(document.querySelector('[data-group-engine-consent]')?.textContent).not.toContain(f.t('groupCode.writeOnce'));
      await click(button(document, f.t('groupCode.sendRead')));
      expect(f.send).toHaveBeenCalledOnce();
      expect(f.send.mock.calls[0]?.[1].engines).toEqual([{ memberId: route.memberId, engine: 'antigravity',
        scope: 'f'.repeat(64), write: false, instructions: false }]);
    } finally { await f.close(); }
    expect(listeners.size).toBe(0);
  });
  it.each(['en', 'zh'] as const)('%s shows the current member while checking without enabling a partial grant', async language => {
    const f = await composer(language, true, [bot({ id: 'alpha', name: 'North' }), bot({ id: 'beta', name: 'West' })]);
    try {
      f.data.engines = f.data.members.map((member, i) => ({ memberId: member.id, scope: String(i).repeat(64),
        inherited: true, directory: '/project', writable: false }));
      type Result = Awaited<ReturnType<GroupMethods['inspectEngine']>>;
      const finish: ((value: Result) => void)[] = [];
      f.inspectEngine.mockImplementation(() => new Promise<Result>(resolve => { finish.push(resolve); }));
      await f.remount();
      const draft = field(f.element, f.t('groups.message'));
      await fill(draft, 'Compare the two plans');
      await click(button(f.element, f.t('groups.send')));
      const status = () => document.querySelector('[data-group-engine-consent] [role="status"]');
      expect(status()?.textContent).toBe(f.t('groupCode.checkingMember', { name: 'North', index: 1, total: 2 }));
      expect(status()?.nextElementSibling?.textContent).toContain(f.t('timeline.elapsed', { seconds: 0 }));
      expect(button(document, f.t('groupCode.sendRead')).disabled).toBe(true);
      const value = { proof: 'a'.repeat(64), source: 'local' as const, model: 'model', account: 'test', version: '1' };
      await act(async () => required(finish[0])({ ok: true, value }));
      expect(status()?.textContent).toBe(f.t('groupCode.checkingMember', { name: 'West', index: 2, total: 2 }));
      expect(button(document, f.t('groupCode.sendRead')).disabled).toBe(true);
      await click(button(document, f.t('actions.cancel')));
      await act(async () => required(finish[1])({ ok: true, value }));
      expect(document.querySelector('[data-group-engine-consent]')).toBeNull();
      expect(draft.value).toBe('Compare the two plans');
      expect(f.send).not.toHaveBeenCalled();
    } finally { await f.close(); }
  });
  it('joins only the in-flight check on cancel and reopen, without resuming a dismissed review', async () => {
    const f = await composer();
    try {
      f.data.engines = f.data.members.map((member, i) => ({ memberId: member.id, scope: String(i).repeat(64),
        inherited: true, directory: '/project', writable: false }));
      let finish!: (value: Awaited<ReturnType<GroupMethods['inspectEngine']>>) => void;
      f.inspectEngine.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
      await f.remount();
      const draft = field(f.element, f.t('groups.message'));
      await fill(draft, 'Hello everyone');
      const open = () => click(button(f.element, f.t('groups.send')));
      await open();
      await click(button(document, f.t('actions.cancel')));
      await open();
      expect(f.inspectEngine).toHaveBeenCalledOnce();
      expect(button(document, f.t('groupCode.sendRead')).disabled).toBe(true);
      await act(async () => finish({ ok: true, value: { proof: 'a'.repeat(64), source: 'local', model: 'model', account: 'fixture', version: '1' } }));
      expect(f.inspectEngine).toHaveBeenCalledTimes(2);
      expect(button(document, f.t('groupCode.sendRead')).disabled).toBe(false);
      await click(button(document, f.t('actions.cancel')));
      await open();
      expect(f.inspectEngine).toHaveBeenCalledTimes(4);
      expect(draft.value).toBe('Hello everyone');
      expect(f.send).not.toHaveBeenCalled();
    } finally { await f.close(); }
  });
  it.each(['zh', 'en'] as const)('%s distinguishes scope changes and only rechecks the new route on demand', async language => {
    const f = await composer(language);
    try {
      const route = { memberId: 'member:alpha', inherited: true, directory: '/project', writable: false };
      f.data.engines = [{ ...route, scope: 'a'.repeat(64) }];
      await f.remount();
      const draft = field(f.element, f.t('groups.message'));
      await fill(draft, 'Only review');
      f.data.engines = [{ ...route, scope: 'b'.repeat(64) }];
      f.inspectEngine.mockRejectedValueOnce({ code: 'dsh-bot/dispatch-scope' });
      await click(button(f.element, f.t('groups.send')));
      const notice = document.querySelector('[data-group-engine-consent] [role="alert"]');
      expect(notice?.textContent).toContain(f.t('groupCode.scopeChanged'));
      expect(notice?.textContent).not.toContain(f.t('engine.changed'));
      expect(button(document, f.t('groupCode.sendRead')).disabled).toBe(true);
      expect(f.inspectEngine).toHaveBeenCalledOnce();
      await click(button(document, f.t('actions.cancel')));
      await click(button(f.element, f.t('groups.send')));
      expect(f.inspectEngine.mock.calls.map(call => call[1])).toEqual(['a'.repeat(64), 'b'.repeat(64)]);
      expect(button(document, f.t('groupCode.sendRead')).disabled).toBe(false);
      expect(draft.value).toBe('Only review');
      expect(f.send).not.toHaveBeenCalled();
    } finally { await f.close(); }
  });
  it('revokes a visible review if the engine becomes unavailable while the dialog is open', async () => {
    const f = await composer();
    try {
      const route = { memberId: 'member:alpha', inherited: true, engine: 'antigravity' as const, directory: '/project', writable: false };
      f.data.engines = [{ ...route, scope: 'a'.repeat(64) }];
      await f.remount();
      const draft = field(f.element, f.t('groups.message'));
      await fill(draft, 'Keep this');
      await click(button(f.element, f.t('groups.send')));
      expect(button(document, f.t('groupCode.sendRead')).disabled).toBe(false);
      f.data.engines = [{ ...route, scope: '' }];
      await act(async () => f.actions.refreshRoster({ groupId: f.data.group.id, groupCreatedAt: f.data.group.createdAt }));
      expect(document.querySelector('[data-group-engine-consent] [role="alert"]')?.textContent).toContain(f.t('groupCode.scopeChanged'));
      expect(button(document, f.t('groupCode.sendRead')).disabled).toBe(true);
      expect(draft.value).toBe('Keep this');
      expect(f.send).not.toHaveBeenCalled();
    } finally { await f.close(); }
  });
  it('keeps sending disabled when one of several recipients fails inspection', async () => {
    const f = await composer();
    try {
      f.data.engines = f.data.members.map((member, i) => ({ memberId: member.id, scope: String(i).repeat(64),
        inherited: true, directory: '/workspace/project', writable: true }));
      f.inspectEngine.mockResolvedValueOnce({ ok: true, value: { proof: 'b'.repeat(64), account: 'fixture',
        model: 'model', version: '1.0', source: 'bundled' } }).mockRejectedValueOnce(new Error('unavailable'));
      await f.remount();
      await fill(field(f.element, f.t('groups.message')), 'Hello everyone');
      await click(button(f.element, f.t('groups.send')));
      expect(f.inspectEngine).toHaveBeenCalledTimes(2);
      expect(document.querySelector('[data-group-engine-consent] [role="alert"]')?.textContent).toContain(f.t('engine.changed'));
      expect(button(document, f.t('groupCode.sendRead')).disabled).toBe(true);
      expect(f.send).not.toHaveBeenCalled();
    } finally { await f.close(); }
  });
  it.each(['en', 'zh'] as const)('%s keeps the draft and asks for fresh consent after an engine rejection', async language => {
    const f = await composer(language, true, [bot({ id: 'alpha', name: 'Alpha' }), bot({ id: 'beta', name: 'Beta' })]);
    try {
      f.data.engines = [{ memberId: 'member:alpha', scope: 'a'.repeat(64), inherited: true, directory: '/workspace/project', writable: true }];
      await f.remount();
      const draft = field(f.element, f.t('groups.message'));
      await fill(draft, '@Alpha review');
      f.send.mockRejectedValueOnce({ code: 'dsh-bot/approval-denied' });
      await click(button(f.element, f.t('groups.send')));
      await click(button(document, f.t('groupCode.sendRead')));
      expect(f.element.textContent).toContain(f.t('groups.engineDenied'));
      expect(draft.value).toBe('@Alpha review');
      await click(button(f.element, f.t('groups.send')));
      expect(document.querySelector('[data-group-engine-consent]')).toBeTruthy();
      expect(f.send).toHaveBeenCalledOnce();
    } finally { await f.close(); }
  });

  it.each(['en', 'zh'] as const)('%s reviews the actual engine, preserves a cancelled draft and grants edits only on confirmation', async language => {
    const f = await composer(language, true, [bot({ id: 'alpha', name: 'Alpha' }), bot({ id: 'beta', name: 'Beta' })]);
    try {
      f.data.engines = [{ memberId: 'member:alpha', scope: 'a'.repeat(64), inherited: true, directory: '/workspace/project', writable: true }];
      await f.remount();
      const draft = field(f.element, f.t('groups.message'));
      const open = async () => {
        await click(button(f.element, f.t('groups.send')));
        return required(document.querySelector<HTMLElement>('[data-group-engine-consent]'));
      };
      await fill(draft, '@Alpha hello');
      const review = await open();
      for (const part of ['Alpha', 'Codex', 'fixture-model', 'fixture@example.invalid', '/workspace/project', 'SOUL.md', 'AGENTS.md']) {
        expect(review.textContent).toContain(part);
      }
      expect(review.querySelectorAll('input:checked')).toHaveLength(0);
      await click(field(review, f.t('groupCode.writeOnce')));
      expect(review.textContent).toContain(f.t('groupCode.writable'));
      await click(button(document, f.t('actions.cancel')));
      expect(draft.value).toBe('@Alpha hello');
      expect(f.send).not.toHaveBeenCalled();
      const again = await open();
      expect(again.querySelectorAll('input:checked')).toHaveLength(0);
      await click(field(again, f.t('groupCode.instructions')));
      await click(field(again, f.t('groupCode.writeOnce')));
      await click(button(document, f.t('groupCode.sendWrite')));
      expect(f.send).toHaveBeenCalledOnce();
      expect(f.send.mock.calls[0]?.[1].engines).toEqual([{ memberId: 'member:alpha', scope: 'f'.repeat(64), instructions: true, write: true }]);
    } finally { await f.close(); }
  });
  it('marks an unchanged unread message once on returning to the foreground', async () => {
    const f = await composer();
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    try {
      const key = { groupId: f.data.group.id, groupCreatedAt: f.data.group.createdAt };
      f.data.unread = true;
      await act(async () => f.actions.messageView(key).refresh());
      expect(f.markRead).not.toHaveBeenCalled();
      visibility.mockReturnValue('visible');
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(f.markRead).toHaveBeenCalledExactlyOnceWith(key, 1, 0);
    } finally { visibility.mockRestore(); await f.close(); }
  });
  it.each(['en', 'zh'] as const)('%s retains draft/focus and failed request id, with no second message timeline', async language => {
    const f = await composer(language);
    try {
      const draft = field(f.element, f.t('groups.message')) as HTMLTextAreaElement;
      expect(f.element.querySelector('[role="log"]')).toBeNull();
      await fill(draft, 'ordinary message'); draft.focus(); draft.setSelectionRange(2, 4);
      expect(document.activeElement).toBe(draft);
      await click(button(f.element, f.t('groups.send')));
      expect(f.element.textContent).toContain(f.t('groups.export.sendFailed')); expect(draft.value).toBe('ordinary message');
      const first = f.send.mock.calls[0]?.[1];
      await f.remount();
      expect((field(f.element, f.t('groups.message')) as HTMLTextAreaElement).value).toBe('ordinary message');
      await click(button(f.element, f.t('groups.send')));
      expect(f.send.mock.calls[1]?.[1].operationId).toBe(first?.operationId);
    } finally { await f.close(); }
  });
  it('sends an explicit plain-text question to a guest by its exact identity', async () => {
    const text = '问 Jarvis：请介绍你自己';
    const jarvis = bot({ id: 'outside', name: 'Jarvis' }), f = await composer('zh', true, [...bots, jarvis]);
    try {
      await fill(field(f.element, f.t('groups.message')), text);
      await click(button(f.element, f.t('groups.send')));
      expect(f.send.mock.calls[0]?.[1]).toMatchObject({ text, expectedGuest: { botId: 'outside', botCreatedAt: jarvis.createdAt },
        memberIds: [] });
      expect(f.send.mock.calls[0]?.[1]).not.toHaveProperty('expectedRelay');
    } finally { await f.close(); }
  });
  it.each(['你问下 Jarvis 最近有和这个相关的吗？', '@Beta 问下 Jarvis 最近有和这个相关的吗？',
    '@Beta 请帮我转问 Jarvis 最近有和这个相关的吗？'])('submits the named relay and only the human-supplied topic: %s', async text => {
    const jarvis = bot({ id: 'outside', name: 'Jarvis' });
    const f = await composer('zh', true, [bot({ id: 'alpha', name: 'Alpha' }), bot({ id: 'beta', name: 'Beta' }), jarvis]);
    try {
      const quoted = required(f.data.messages[0]);
      if (!text.startsWith('@')) await act(async () => f.actions.reply('group-root-one', quoted));
      await fill(field(f.element, f.t('groups.message')), text);
      expect(f.element.textContent).toContain(f.t('groups.relay.hint', { sender: 'Beta', guest: 'Jarvis' }));
      await click(button(f.element, f.t('groups.send')));
      expect(f.send).not.toHaveBeenCalled();
      expect(f.element.textContent).toContain(f.t('groups.relay.topicRequired'));
      await fill(field(f.element, f.t('groups.relay.topicLabel')), 'HarmonyOS migration');
      await f.remount();
      expect(field(f.element, f.t('groups.relay.topicLabel')).value).toBe('HarmonyOS migration');
      await click(button(f.element, f.t('groups.send')));
      const request = f.send.mock.calls[0]?.[1];
      expect(request).toMatchObject({ text, expectedGuest: { botId: 'outside', botCreatedAt: jarvis.createdAt },
        expectedRelay: { botId: 'beta', botCreatedAt: 1 }, relayTopic: 'HarmonyOS migration', memberIds: ['member:beta'] });
      expect(request?.replyTo).toBe(text.startsWith('@') ? undefined : quoted.id);
      expect(JSON.stringify(request)).not.toContain(quoted.text);
    } finally { await f.close(); }
  });
  it('keeps an unresolved relay in the draft instead of sending a normal member task', async () => {
    const f = await composer('zh', true, [bot({ id: 'alpha', name: 'Alpha' }), bot({ id: 'beta', name: 'Beta' })]);
    try {
      const input = field(f.element, f.t('groups.message'));
      const text = '@Beta 请帮我转问 Missing，进展如何？';
      await fill(input, text);
      await click(button(f.element, f.t('groups.send')));
      expect(f.send).not.toHaveBeenCalled();
      expect(input.value).toBe(text);
      expect(f.element.textContent).toContain(f.t('groups.guest.ambiguous'));
    } finally { await f.close(); }
  });
  it.each([true, false])('only lists everyone and available group members in the @ menu (workspace=%s)', async workspace => {
    const f = await composer('zh', workspace, [...bots, bot({ id: 'outside', name: 'Jarvis' })]);
    try {
      const member = required(f.data.members[0]);
      f.data.members.push({ ...member, id: 'disabled-member', bot: { botId: 'disabled', botCreatedAt: 2 }, enabled: false },
        { ...member, id: 'removed-member', bot: { botId: 'removed', botCreatedAt: 3 }, removedAt: 4 });
      f.data.unavailableMemberIds.push(required(f.data.members[1]).id);
      await f.remount();
      const draft = field(f.element, f.t('groups.message'));
      for (const text of ['@', '请 @']) {
        await fill(draft, text);
        await vi.waitFor(() => expect(Array.from(f.element.querySelectorAll('[role=option] strong'), el => el.textContent))
          .toEqual([f.t('groups.everyone'), 'Same name']));
      }
      await fill(draft, '@Jar');
      await vi.waitFor(() => expect(f.element.querySelector('[role=option]')).toBeNull());
      expect(draft.value).toBe('@Jar');
      await fill(draft, '@everyone check in');
      await click(button(f.element, f.t('groups.send')));
      expect(f.send.mock.calls[0]?.[1].memberIds).toEqual([member.id]);
    } finally { await f.close(); }
  });
  it('updates an open mention menu when members leave or are disabled without editing the draft', async () => {
    const f = await composer('en', true, [bot({ id: 'alpha', name: 'Alpha' }), bot({ id: 'beta', name: 'Beta' })]);
    try {
      const draft = field(f.element, f.t('groups.message'));
      const options = () => Array.from(f.element.querySelectorAll('[role=option] strong'), el => el.textContent);
      await fill(draft, '@');
      await vi.waitFor(() => expect(options()).toEqual([f.t('groups.everyone'), 'Alpha', 'Beta']));
      required(f.data.members[0]).enabled = false;
      required(f.data.members[1]).removedAt = 4;
      f.data.group.membershipRevision++;
      await act(async () => f.actions.messageView({ groupId: f.data.group.id, groupCreatedAt: f.data.group.createdAt }).refresh());
      await vi.waitFor(() => expect(options()).toEqual([f.t('groups.everyone')]));
      expect(draft.value).toBe('@');
      expect(f.send).not.toHaveBeenCalled();
    } finally { await f.close(); }
  });
  it.each(['@Jarvis 请介绍你自己', '请 @Jarvis 核实', '＠Jarvis 请介绍你自己', '让 Beta 问 @Jarvis：核实版本'])(
    'keeps an out-of-group @ in the draft without dispatching: %s', async text => {
      const f = await composer('zh', true, [bot({ id: 'alpha', name: 'Alpha' }), bot({ id: 'beta', name: 'Beta' }),
        bot({ id: 'outside', name: 'Jarvis' })]);
      try {
        const draft = field(f.element, f.t('groups.message'));
        await fill(draft, text);
        await click(button(f.element, f.t('groups.send')));
        expect(f.send).not.toHaveBeenCalled();
        expect(draft.value).toBe(text);
        expect(Array.from(f.element.querySelectorAll('[role=alert]'), el => el.textContent).join(' ')).toContain('@');
      } finally { await f.close(); }
    });
  it('retains old guest picks in the draft without routing them to a namesake group member', async () => {
    const jarvis = bot({ id: 'outside', name: 'Jarvis' });
    const f = await composer('zh', true, [bot({ id: 'alpha', name: 'Jarvis' }), jarvis]);
    try {
      const text = '@Jarvis 请核实版本';
      const mention = '@Jarvis';
      await act(async () => f.actions.patchDraft(f.data.group.rootSessionId, draft => ({ ...draft, text,
        mentionBindings: [{ start: 0, end: mention.length, text: mention, memberId: `guest:${JSON.stringify([jarvis.id, jarvis.createdAt])}` }] })));
      await f.remount();
      await click(button(f.element, f.t('groups.send')));
      expect(f.send).not.toHaveBeenCalled();
      expect(field(f.element, f.t('groups.message')).value).toBe(text);
    } finally { await f.close(); }
  });
  it('resolves a typed member @ within the group even if a guest has the same display name', async () => {
    const f = await composer('zh', true, [bot({ id: 'alpha', name: 'Jarvis' }), bot({ id: 'guest-duplicate', name: 'Jarvis' })]);
    try {
      await fill(field(f.element, f.t('groups.message')), '@Jarvis how are you?');
      await click(button(f.element, f.t('groups.send')));
      const request = f.send.mock.calls[0]?.[1];
      expect(request?.memberIds).toEqual(['member:alpha']);
      expect(request).not.toHaveProperty('expectedGuest');
    } finally { await f.close(); }
  });
  it.each(['guest-ambiguous', 'guest-unavailable', 'guest-changed'] as const)('shows the host reason for a rejected guest question: %s', async code => {
    const f = await composer();
    try {
      f.send.mockRejectedValueOnce({ code: `dsh-bot/${code}` });
      await fill(field(f.element, f.t('groups.message')), 'Ask Jarvis what is the status?');
      await click(button(f.element, f.t('groups.send')));
      expect(f.element.textContent).toContain(f.t(code === 'guest-unavailable' ? 'groups.guest.unavailable' : code === 'guest-ambiguous' ? 'groups.guest.ambiguous' : 'groups.guest.changed'));
      expect(f.send).toHaveBeenCalledTimes(1);
    } finally { await f.close(); }
  });
  it.each(['group-data-blocked', 'conflict', 'member-limit'] as const)('shows a specific %s refusal and retains the draft', async code => {
    const f = await composer();
    try {
      f.send.mockRejectedValueOnce({ code: `dsh-bot/${code}` });
      await fill(field(f.element, f.t('groups.message')), 'keep this draft');
      await click(button(f.element, f.t('groups.send')));
      expect(f.element.textContent).toContain(f.t(code === 'group-data-blocked' ? 'groups.export.dataBlocked' : code === 'member-limit' ? 'groups.memberLimitFailed' : 'groups.conflict', { limit: 16 }));
      expect(field(f.element, f.t('groups.message')).value).toBe('keep this draft');
      expect(f.send).toHaveBeenCalledTimes(1);
    } finally { await f.close(); }
  });
  it.each(['en', 'zh'] as const)('%s names only unavailable current members and opens a manual repair without resending', async language => {
    const replacement = { ...bot({ id: 'assistant', name: 'Different generation' }), createdAt: 902 };
    const f = await composer(language, true, [...bots, replacement]);
    try {
      const key = { groupId: f.data.group.id, groupCreatedAt: f.data.group.createdAt };
      const member = f.data.members[0];
      if (!member) throw new Error('Missing group member fixture');
      f.data.members = [member, ...['assistant', 'researcher', 'disabled', 'removed'].map((id, i) => ({
        ...member, id: `member:${id}`, bot: { botId: id, botCreatedAt: 3 }, order: i + 1,
        enabled: id !== 'disabled', ...(id === 'removed' ? { removedAt: 10 } : {}),
      }))];
      f.data.unavailableMemberIds = f.data.members.slice(1).map(row => row.id);
      await act(async () => f.actions.messageView(key).refresh());
      f.send.mockRejectedValueOnce({ code: 'dsh-bot/conflict' });
      await fill(field(f.element, f.t('groups.message')), 'keep this draft');
      await click(button(f.element, f.t('groups.send')));
      const alert = f.element.querySelector('[role="alert"]');
      expect(alert?.textContent).toContain('assistant');
      expect(alert?.textContent).toContain('researcher');
      expect(alert?.textContent).not.toMatch(/Different generation|disabled|removed/);
      expect(alert?.textContent).not.toContain(f.t('groups.conflict'));
      expect(alert?.textContent).toContain('2');
      const operation = f.actions.draft(f.data.group.rootSessionId).operation;
      expect(operation?.request.operationId).toBe(f.send.mock.calls[0]?.[1].operationId);
      await click(button(f.element, f.t('groups.roster.manage')));
      expect(document.querySelector('[data-roster-management]')).toBeTruthy();
      expect(f.actions.draft(f.data.group.rootSessionId).text).toBe('keep this draft');
      expect(f.send).toHaveBeenCalledOnce();
    } finally { await f.close(); }
  });
  it.each(['unavailable', 'group-data-blocked'] as const)('shows member guidance for %s without hiding a data policy refusal', async code => {
    const f = await composer();
    try {
      const key = { groupId: f.data.group.id, groupCreatedAt: f.data.group.createdAt };
      f.data.unavailableMemberIds = ['member:beta'];
      await act(async () => f.actions.messageView(key).refresh());
      f.send.mockRejectedValueOnce({ code: `dsh-bot/${code}` });
      await fill(field(f.element, f.t('groups.message')), 'draft text');
      await click(button(f.element, f.t('groups.send')));
      const alert = f.element.querySelector('[role="alert"]');
      expect(alert?.textContent).toContain('beta');
      if (code === 'group-data-blocked') expect(alert?.textContent).toContain(f.t('groups.export.dataBlocked'));
      f.data.unavailableMemberIds = [];
      await act(async () => f.actions.messageView(key).refresh());
      expect(f.element.querySelector('[role="alert"]')?.textContent).not.toContain('beta');
      expect(f.send).toHaveBeenCalledOnce();
      expect(field(f.element, f.t('groups.message')).value).toBe('draft text');
    } finally { await f.close(); }
  });
  it('cleared reply does not resurrect after switch and staged receipts persist', async () => {
    const f = await composer();
    try {
      await act(async () => f.actions.reply('group-root-one', view().messages[0] as NonNullable<ReturnType<typeof view>['messages'][0]>));
      await click(button(f.element, f.t('groups.clearReply')));
      await act(async () => f.actions.patchDraft('group-root-one', value => ({ ...value, uploads: [{ id: 'a', name: 'file.txt', bytes: 3, state: 'uploaded', receiptId: 'real-receipt' }] })));
      await f.remount();
      expect(f.actions.draft('group-root-one').replyTo).toBeUndefined();
      expect(f.element.textContent).toContain('file.txt');
      await click(button(f.element, f.t('groups.send')));
      expect(f.send.mock.calls[0]?.[1].fileReceiptIds).toEqual(['real-receipt']);
    } finally { await f.close(); }
  });
  it('late acceptance clears only sent data even after unmount while preserving a newer draft', async () => {
    const f = await composer(); let settle!: (value: Awaited<ReturnType<GroupMethods['send']>>) => void;
    try {
      f.send.mockReturnValueOnce(new Promise(resolve => { settle = resolve; }));
      await fill(field(f.element, f.t('groups.message')), 'sent text'); await click(button(f.element, f.t('groups.send')));
      await f.remount(); expect(button(f.element, f.t('groups.send')).disabled).toBe(true);
      await fill(field(f.element, f.t('groups.message')), 'new text');
      await act(async () => settle({ ok: true, value: {} as never }));
      expect(field(f.element, f.t('groups.message')).value).toBe('new text');
      expect(f.actions.draft('group-root-one').operation).toBeUndefined();
      expect(button(f.element, f.t('groups.send')).disabled).toBe(false);
    } finally { await f.close(); }
  });
  it.each(['Enter', 'Shift', 'IME', '229'] as const)('keyboard gating %s', async mode => {
    const f = await composer();
    try {
      const draft = field(f.element, f.t('groups.message')); await fill(draft, 'keyboard');
      await act(async () => draft.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true,
        shiftKey: mode === 'Shift', isComposing: mode === 'IME', keyCode: mode === '229' ? 229 : 13 })));
      expect(f.send).toHaveBeenCalledTimes(mode === 'Enter' ? 1 : 0);
    } finally { await f.close(); }
  });
  it('exact roots select the replacement; ordinary conversations keep the native composer', async () => {
    const f = await composer();
    try {
      await f.actions.catalog.refresh();
      expect(selectGroupComposer({ sessionId: 'normal' as never }, f.actions)).toBeNull();
      expect(selectGroupComposer({ sessionId: 'group-root-one' as never }, f.actions)).toEqual({ sessionId: 'group-root-one' });
      expect(selectGroupComposer({ sessionId: 'group-root-fake' as never }, f.actions)).toBeNull();
    } finally { await f.close(); }
  });
  it('plugin group page manages and opens the workspace, without a parallel chat', async () => {
    const app = await mountClient(bots, 'en', configure);
    try {
      await click(button(app.container, en.ui['groups.title']));
      await click(app.container.querySelector('[data-group-directory-row="group:one"]') as HTMLElement);
      await vi.waitFor(() => expect(app.container.textContent).toContain('Synthetic group'));
      expect(app.container.querySelector('[role="log"]')).toBeNull();
      expect(app.container.querySelector('textarea')).toBeNull();
      expect(button(app.container, en.ui['groups.open'])).toBeTruthy();
    } finally { await app.dispose(); }
  });
});

describe('exclusive native group message projection', () => {
  it('claims only canonical appended Bot messages, preserving normal user and malformed-source fallback', () => {
    const event = { type: 'user/message', surfaceOp: 'append', data: { id: 'bot-message', source: { kind: 'dsh-bot-group',
      group: { groupId: 'g', groupCreatedAt: 1 }, memberId: 'a', turnId: 'turn', speaker: { bot: { botId: 'alpha', botCreatedAt: 1 }, name: 'Alpha' } } } };
    expect(groupMessageDefinition.match(event as never)?.exclusive).toBe(true);
    expect(groupMessageDefinition.match({ ...event, data: { ...event.data, source: { kind: 'user' } } } as never)).toBeNull();
    expect(groupMessageDefinition.match({ ...event, data: { ...event.data, source: { kind: 'dsh-bot-group' } } } as never)).toBeNull();
  });
  it.each(['completed', 'group-message', 'error', 'aborted', 'max-tokens', 'refusal'] as const)('native card preserves real partial state: %s', async reason => {
    const element = document.createElement('div'), root = createRoot(element);
    try {
      await act(async () => root.render(<GroupMessageCard message={{ ...(view().messages[0] ?? {}), id: 'message', seq: 1, at: 1, text: 'reply', turnId: 'turn', stopReason: reason }}
        labels={{ code: { copyLabel: 'copy', copiedLabel: 'copied' }, footnotes: 'footnotes' }} onReply={() => {}} onOpenAttachment={async () => {}}
        onOpenSession={async () => {}} t={(key => en.ui[key as keyof typeof en.ui]) as PropsLocale<'dsh-bot'>['t']} />));
      expect(element.textContent?.includes(en.ui['groups.partial'])).toBe(!['completed', 'group-message'].includes(reason));
      // The raw native stop value is never the only explanation.
      expect(element.querySelector('[data-group-stop]')?.textContent?.trim().endsWith(` · ${reason}`) ?? false).toBe(false);
    } finally { await act(async () => root.unmount()); }
  });
  it.each([
    [{ code: 'QUOTA', status: 402, message: 'Insufficient Balance (request_id: r-1)' }, en.ui['groups.failure.quota'], 'QUOTA · 402'],
    [{ code: 'ACCOUNT_QUOTA', message: 'quota' }, en.ui['groups.failure.quota'], 'ACCOUNT_QUOTA'],
    [{ code: 'UNKNOWN', message: en.ui['teamUsage.chooseModel'] }, en.ui['groups.failure.sidekickModel'], 'UNKNOWN'],
    [{ code: 'DSH_BOT_MODEL_UNAVAILABLE', message: 'Unavailable' }, en.ui['groups.failure.modelUnavailable'], 'DSH_BOT_MODEL_UNAVAILABLE', '未知 / unknown'],
    [{ code: 'AUTH', status: 401, message: 'bad key' }, en.ui['groups.failure.auth'], 'AUTH · 401'],
    [{ code: 'APPROVAL_REJECTED', message: 'the user rejected tool "bot_delegate"' }, en.ui['groups.failure.approvalRejected'], 'APPROVAL_REJECTED'],
    // An adapter's own code shows locally; only known public codes reach the issue draft (#92 review).
    [{ code: 'UPSTREAM', status: 503, message: 'Service temporarily unavailable' }, 'Service temporarily unavailable', 'UPSTREAM · 503', '503'],
    [undefined, en.ui['groups.stop.error'], ''],
  ] as const)('names the native failure cause on a partial reply: %o', async (failure, text, code, reported: string = code) => {
    const element = document.createElement('div'), root = createRoot(element);
    try {
      await act(async () => root.render(<GroupMessageCard message={{ ...(view().messages[0] ?? {}), id: 'message', seq: 1, at: 1, text: 'reply', turnId: 'turn',
        stopReason: 'error', ...(failure ? { failure } : {}) }}
        labels={{ code: { copyLabel: 'copy', copiedLabel: 'copied' }, footnotes: 'footnotes' }} onReply={() => {}} onOpenAttachment={async () => {}}
        onOpenSession={async () => {}} t={(key => en.ui[key as keyof typeof en.ui]) as PropsLocale<'dsh-bot'>['t']} />));
      const status = element.querySelector('[data-group-stop="error"]');
      expect(status?.textContent).toBe(`${en.ui['groups.partial']} · ${text}${code}`);
      // Report entry beside the failure: the code reaches the draft, the provider's message does not.
      const draft = new URL(element.querySelector<HTMLAnchorElement>('[data-report-issue] a')?.href ?? '').searchParams.get('body') ?? '';
      expect(draft).toContain(`Error code: ${reported || '未知 / unknown'}`);
      if (failure) expect(draft).not.toContain(failure.message);
    } finally { await act(async () => root.unmount()); }
  });
  it('keeps a claimed Bot message when its stored failure detail is malformed', () => {
    const source = { kind: 'dsh-bot-group', group: { groupId: 'g', groupCreatedAt: 1 }, memberId: 'a', turnId: 'turn',
      speaker: { bot: { botId: 'alpha', botCreatedAt: 1 }, name: 'Alpha' }, stopReason: 'error' };
    const event = (extra: object) => ({ type: 'user/message', surfaceOp: 'append', seq: 3, time: 1,
      data: { id: 'bot-message', content: [{ type: 'text', text: 'partial' }], source: { ...source, ...extra } } });
    const failure = { code: 'QUOTA', status: 402, message: 'Insufficient Balance' };
    const start = (value: ReturnType<typeof event>) => groupMessageDefinition.start({} as never, { event: value } as never, undefined as never).message;
    expect(start(event({ failure })).failure).toEqual(failure);
    expect(groupMessageDefinition.match(event({ failure: { status: 'bad' } }) as never)?.exclusive).toBe(true);
    expect(start(event({ failure: { status: 'bad' } }))).not.toHaveProperty('failure');
  });
});


describe('caret group mention UI', () => {
  it('selects same-name member by stable identity with Tab; remount keeps text and binding', async () => {
    const f = await composer();
    try {
      const input = field(f.element, f.t('groups.message')) as HTMLTextAreaElement;
      await fill(input, 'hello @');
      await vi.waitFor(() => expect(f.element.querySelectorAll('[role="option"]')).toHaveLength(3));
      await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })));
      await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })));
      expect(input.value).toBe('hello @Same name ');
      expect(f.send).not.toHaveBeenCalled();
      await f.remount();
      await click(button(f.element, f.t('groups.send')));
      expect(f.send.mock.calls[0]?.[1].memberIds).toEqual(['member:alpha']);
      expect(f.element.querySelector('select')).toBeNull();
      expect(f.element.querySelectorAll('input[type="checkbox"]')).toHaveLength(0);
    } finally { await f.close(); }
  });
  it('composition closing Enter cannot select or send; next ordinary Enter can select', async () => {
    const f = await composer();
    try {
      const input = field(f.element, f.t('groups.message')) as HTMLTextAreaElement;
      await fill(input, '@');
      await vi.waitFor(() => expect(f.element.querySelectorAll('[role="option"]')).toHaveLength(3));
      await act(async () => { input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })); input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })); input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
      expect(input.value).toBe('@'); expect(f.send).not.toHaveBeenCalled();
      await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
      expect(input.value).toBe('@everyone '); expect(f.send).not.toHaveBeenCalled();
    } finally { await f.close(); }
  });
});

it('public conversation projection keeps user authorship and explicit reply metadata', () => {
  for (const kind of ['user', 'dsh-bot-group-user', 'dsh-bot-group-followup']) {
    const event = { type: 'user/message', surfaceOp: 'append', time: 1, seq: 2, data: { id: 'user-reply', content: [{ type: 'text', text: 'Follow up' }], source: { kind, group: { groupId: 'g', groupCreatedAt: 1 }, turnId: 'turn', replyTo: 'original' } } };
    expect(groupMessageDefinition.match(event as never)?.exclusive).toBe(true);
    const result = groupMessageDefinition.start({} as never, { event } as never, {} as never);
    expect(result.message.authorKind).toBe('user'); expect(result.message.speaker).toBeUndefined(); expect(result.message.replyTo).toBe('original');
  }
});

it('folds group-only task inputs, owner follow-ups and unassigned Supergroup messages in their owning session', async () => {
  const { WorkspaceMessage } = await import('../../src/client/workspace-group.js');
  const data = view(), group = { groupId: data.group.id, groupCreatedAt: data.group.createdAt };
  const t = ((name: keyof typeof en.ui) => en.ui[name]) as PropsLocale<'dsh-bot'>['t'];
  const content = [{ type: 'text', text: 'Public question\n\nSecond paragraph.' }];
  const event = (id: string, source: object) => ({ type: 'user/message', surfaceOp: 'append', seq: 3, time: 1, data: { id, source, content } });
  const followup = { kind: 'dsh-bot-group-owner-followup', group, turnId: 'turn', cardId: 'card', predecessorTurnId: 'previous' };
  const task = { kind: 'dsh-bot-supergroup', group, turnId: 'turn', workId: 'work' };
  const ownerInput = { kind: 'user', group, supergroupWorkId: 'work', operationId: 'send' };
  const input = (id: string, source: object) => {
    const row = event(id, source);
    expect(groupMessageDefinition.match(row as never)?.exclusive).toBe(true);
    return groupMessageDefinition.start({} as never, { event: row } as never, {} as never);
  };
  // The worker receives a separate native prompt with the same kind and card.
  expect(groupMessageDefinition.match(event('private-worker-message', followup) as never)).toBeNull();
  expect(groupMessageDefinition.match(event('historical-user-input', { kind: 'user' }) as never)).toBeNull();
  data.turns = [{ id: 'turn', group, mode: 'natural', state: 'completed', operationId: 'op', requestDigest: 'digest',
    inputMessageId: 'question', inputSeq: 3, revision: 1, createdAt: 1, updatedAt: 1, schemaVersion: 1, membershipRevision: 1, contextThroughSeq: 0,
    orderedMemberIds: ['member:alpha'], ownerFollowUp: { cardId: 'card', cardRevision: 1, predecessorTurnId: 'previous', predecessorTurnRevision: 1,
      membershipRevision: 1, modelRevision: 0, memberId: 'member:alpha', bot: { botId: 'alpha', botCreatedAt: 1 }, botRevision: 1,
      modelSelection: { provider: 'local', model: 'fixture' } } }];
  const snapshot = { view: data };
  const actions = { messageView: () => ({ subscribe: () => () => {}, getSnapshot: () => snapshot }), replyFolds: new GroupReplyFolds() } as unknown as import('../../src/client/groups-state.js').GroupActions;
  const element = document.createElement('div'), root = createRoot(element);
  const render = (id: string, source: object, sessionId = data.group.rootSessionId) => act(async () => {
    root.render(<WorkspaceMessage sessionId={sessionId} node={{ data: input(id, source) } as never} actions={actions} onOpenSession={async () => {}} t={t} />);
  });
  const fold = async (kind: 'user' | 'proactive') => {
    const button = element.querySelector<HTMLButtonElement>(`[data-group-author="${kind}"] [data-group-reply-toggle]`);
    if (!button) throw Error('Missing public message fold control');
    expect(button.getAttribute('aria-expanded')).toBe('true');
    await click(button);
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(element.querySelector('[data-group-reply-preview]')?.textContent).toBe('Public question');
    await click(button);
  };
  try {
    const publicFollowup = { ...followup, groupRootSessionId: data.group.rootSessionId };
    await render('question', publicFollowup);
    await fold('proactive');
    for (const [id, changes, session] of [
      ['private-worker-message', {}, data.group.rootSessionId],
      ['question', {}, 'worker-session'],
      ['question', { predecessorTurnId: 'another' }, data.group.rootSessionId],
    ] as const) {
      await render(id, { ...publicFollowup, ...changes }, session);
      expect(element.childElementCount).toBe(0);
    }
    data.group.supergroup = { workId: 'work', originSessionId: 'origin', originMessageId: 'original', owner: { botId: 'alpha', botCreatedAt: 1 },
      readers: [{ botId: 'alpha', botCreatedAt: 1 }], expiresAt: 1000 };
    await render('question', task);
    await fold('proactive');
    await render('question', { ...task, workId: 'other' });
    expect(element.childElementCount).toBe(0);
    await render('unassigned', ownerInput);
    await fold('user');
    await render('unassigned', ownerInput, 'private-session');
    expect(element.childElementCount).toBe(0);
  } finally { await act(async () => root.unmount()); }
});

it('projects a legacy wrapped upload only when its native receipt belongs to that input', () => {
  const attachment = { type: 'file', attachment: { attachmentId: 'known-file', name: 'from-history.txt', bytes: 5 } };
  const project = (rpcId: string) => groupMessageDefinition.start({} as never, { event: { type: 'user/message', time: 1, seq: 2,
    data: { id: 'original-input', content: [{ type: 'file', attachment }],
      source: { kind: 'user', group: { groupId: 'g', groupCreatedAt: 1 }, turnId: 'turn', rpcId } } } } as never, {} as never).message;
  expect(project('turn')).toMatchObject({ id: 'original-input', text: '', attachments: [attachment] });
  expect(project('other').attachments).toEqual([]);
});

it('sent quotes render real authors, invoke original jump, and show unavailable explicitly', async () => {
  const element = document.createElement('div'), root = createRoot(element), jump = vi.fn();
  const t = ((key: keyof typeof en.ui) => en.ui[key]) as PropsLocale<'dsh-bot'>['t'];
  const message = { id: 'reply', seq: 2, at: 1, text: 'Reply', turnId: 'turn', authorKind: 'user' as const, replyTo: 'original' };
  const quoted = { ...message, id: 'original', replyTo: undefined, text: 'User original' };
  try {
    const render = async (hasQuote: boolean) => { await act(async () => root.render(<GroupMessageCard message={message} quoted={hasQuote ? quoted : undefined} onJump={jump}
      labels={{ code: { copyLabel: 'copy', copiedLabel: 'copied' }, footnotes: 'footnotes' }} onReply={() => {}} onOpenAttachment={async () => {}} onOpenSession={async () => {}} t={t} />)); };
    await render(true); expect(element.querySelector('blockquote')?.textContent).toContain('You');
    await click(element.querySelector('blockquote button') as HTMLButtonElement); expect(jump).toHaveBeenCalledWith('original');
    await render(false); expect(element.textContent).toContain(en.ui['groups.quoteUnavailable']);
  } finally { await act(async () => root.unmount()); }
});

it.each(['en', 'zh'] as const)('%s task source and quoted fallback follow exact Supergroup metadata in both renderers', async language => {
  const { WorkspaceMessage } = await import('../../src/client/workspace-group.js');
  const element = document.createElement('div'), root = createRoot(element);
  const data = view(), key = { groupId: data.group.id, groupCreatedAt: data.group.createdAt };
  const input = { id: 'task-source', seq: 1, at: 1, text: 'Authorized task text', turnId: 'task-turn', authorKind: 'proactive' as const };
  const reply = { ...input, id: 'task-reply', seq: 2, replyTo: input.id, text: 'Task reference' };
  data.messages = [input, reply];
  const snapshot = { view: data };
  const actions = { messageView: () => ({ subscribe: () => () => {}, getSnapshot: () => snapshot }) } as unknown as import('../../src/client/groups-state.js').GroupActions;
  const labels = language === 'en' ? en : zh;
  const t = ((name: keyof typeof en.ui) => labels.ui[name]) as PropsLocale<'dsh-bot'>['t'];
  const setSupergroup = () => { data.group.supergroup = { workId: 'work', originSessionId: 'origin', originMessageId: 'origin-input',
    owner: { botId: 'alpha', botCreatedAt: 1 }, readers: [{ botId: 'alpha', botCreatedAt: 1 }], expiresAt: 1000 }; };
  try {
    for (const automatic of [false, true]) {
      if (automatic) setSupergroup(); else delete data.group.supergroup;
      const expected = t(automatic ? 'groups.collaborationSource' : 'proactive.groupSource');
      await act(async () => root.render(<GroupTimeline view={data} messages={data.messages} lookup={() => undefined}
        expanded={{}} onExpand={() => {}} busy={false} onCancel={() => {}} onReply={() => {}} onOpenSession={async () => {}} onOpenAttachment={async () => {}} t={t} />));
      expect(element.querySelector('blockquote strong')?.textContent).toBe(expected);
      expect([...element.querySelectorAll('[data-group-author="proactive"] strong')].every(node => node.textContent === expected)).toBe(true);
      await act(async () => root.render(<WorkspaceMessage node={{ data: { group: key, message: reply } } as never} actions={actions} onOpenSession={async () => {}} t={t} />));
      expect(element.querySelector('blockquote strong')?.textContent).toBe(expected);
      expect([...element.querySelectorAll('[data-group-author="proactive"] strong')].every(node => node.textContent === expected)).toBe(true);
    }
    // A stale or mismatched generation cannot classify another group's source.
    data.group.createdAt = 999;
    await act(async () => root.render(<WorkspaceMessage node={{ data: { group: key, message: reply } } as never} actions={actions} onOpenSession={async () => {}} t={t} />));
    expect(element.querySelector('blockquote strong')?.textContent).toBe(t('proactive.groupSource'));
    expect(element.textContent).not.toContain(t('groups.collaborationSource'));
    expect(data.messages.map(message => message.authorKind)).toEqual(['proactive', 'proactive']);
  } finally { await act(async () => root.unmount()); }
});

it('native quote lookup reports loading until async resolution, and unavailable only after a missing result', async () => {
  const { WorkspaceMessage } = await import('../../src/client/workspace-group.js');
  const element = document.createElement('div'), root = createRoot(element);
  const quoted = { id: 'quoted', seq: 1, at: 1, text: 'Original is available', turnId: 'turn', authorKind: 'user' as const };
  let settle!: (message: typeof quoted | undefined) => void;
  const lookup = vi.fn(() => new Promise<typeof quoted | undefined>(resolve => { settle = resolve; }));
  const snapshot = { view: undefined };
  const actions = { messageView: () => ({ subscribe: () => () => {}, getSnapshot: () => snapshot }), quotedMessage: lookup } as unknown as import('../../src/client/groups-state.js').GroupActions;
  const t = ((key: keyof typeof en.ui) => en.ui[key]) as PropsLocale<'dsh-bot'>['t'];
  const render = async (id: string) => { await act(async () => root.render(<WorkspaceMessage key={id} node={{ data: { group: { groupId: 'g', groupCreatedAt: 1 }, message: { ...quoted, id, replyTo: 'quoted' } } } as never} actions={actions} onOpenSession={async () => {}} t={t} />)); };
  try {
    await render('reply-a');
    expect(element.textContent).toContain(en.ui['groups.quoteLoading']); expect(element.textContent).not.toContain(en.ui['groups.quoteUnavailable']);
    await act(async () => settle(quoted));
    expect(element.querySelector('blockquote')?.textContent).toContain(quoted.text); expect(element.textContent).not.toContain(en.ui['groups.quoteUnavailable']);
    await render('reply-b');
    expect(element.textContent).toContain(en.ui['groups.quoteLoading']);
    await act(async () => settle(undefined));
    expect(element.textContent).toContain(en.ui['groups.quoteUnavailable']); expect(element.textContent).not.toContain(en.ui['groups.quoteLoading']);
  } finally { await act(async () => root.unmount()); }
});

async function armMemory(f: Awaited<ReturnType<typeof composer>>) {
  await click(f.element.querySelector('[data-group-command-launcher]') as HTMLElement);
  await vi.waitFor(() => expect(f.element.querySelector('[data-group-command="memory"]')).not.toBeNull());
  await click(f.element.querySelector('[data-group-command="memory"]') as HTMLElement);
}

it('pins the single suggested memory reference while a new group reply arrives', async () => {
  const f = await composer('zh');
  try {
    const quoted = required(f.data.messages[0]), group = f.data.group, member = required(f.data.members[1]);
    f.data.turns.push({ id: quoted.turnId, group: { groupId: group.id, groupCreatedAt: group.createdAt }, operationId: 'previous',
      requestDigest: 'digest', inputMessageId: 'question', createdAt: 1, updatedAt: 1, revision: 1, schemaVersion: 1,
      membershipRevision: group.membershipRevision, orderedMemberIds: [member.id], mode: 'natural', contextThroughSeq: 1, state: 'completed' });
    const delivery = { id: 'reply-delivery', turnId: quoted.turnId, memberId: member.id, ordinal: 0, bot: member.bot,
      botRevision: 1, presetId: 'bot-beta', contextOutputMessageIds: [], contextTruncated: false, state: 'completed' as const, outputMessageId: quoted.id };
    f.data.deliveries.push(delivery);
    await f.remount();
    await fill(field(f.element, f.t('groups.message')), '只记下来。');
    expect(f.element.querySelector('[data-group-memory-reference]')?.textContent).toContain(quoted.text);
    f.data.messages.push({ ...quoted, id: 'another', seq: 2, text: 'Different reply' });
    f.data.deliveries.push({ ...delivery, id: 'another-delivery', outputMessageId: 'another' });
    await f.remount();
    await click(button(f.element, f.t('groups.send')));
    expect(f.send.mock.calls.at(-1)?.[1]).toMatchObject({ memoryStatusOnly: true, replyTo: quoted.id });
    await fill(field(f.element, f.t('groups.message')), 'new draft');
    await fill(field(f.element, f.t('groups.message')), '只记下来');
    await click(button(f.element, f.t('groups.send')));
    expect(f.send).toHaveBeenCalledTimes(1);
    expect(f.element.textContent).toContain(f.t('groups.memoryStatus.needsText'));
  } finally { await f.close(); }
});

it('records an explicit memory instruction, asking for a reference only when the material is missing', async () => {
  const f = await composer('zh');
  try {
    const draft = field(f.element, f.t('groups.message')), send = button(f.element, f.t('groups.send'));
    await fill(draft, '只记下来');
    await click(send);
    expect(f.send).not.toHaveBeenCalled();
    expect(f.element.textContent).toContain(f.t('groups.memoryStatus.needsText'));
    const quoted = required(f.data.messages[0]);
    await act(async () => f.actions.reply(f.data.group.rootSessionId, quoted));
    await click(send);
    expect(f.send.mock.calls.at(-1)?.[1]).toMatchObject({ memoryStatusOnly: true, replyTo: quoted.id, text: '只记下来' });
    await click(button(f.element, f.t('groups.clearReply')));
    await fill(draft, '只记下来：先核对旧版的行为');
    await click(send);
    expect(f.send.mock.calls.at(-1)?.[1]).toMatchObject({ memoryStatusOnly: true, text: '只记下来：先核对旧版的行为' });
    await fill(draft, '你刚才说的“只记下来”是什么意思？');
    await click(send);
    expect(f.send.mock.calls.at(-1)?.[1]).not.toHaveProperty('memoryStatusOnly');
    const count = f.send.mock.calls.length;
    await act(async () => f.actions.patchDraft(f.data.group.rootSessionId, old => ({ ...old, followup: { deliveryId: 'active', turnId: 'active-turn' } })));
    await fill(draft, '只记下来：仅保存状态');
    expect(send.disabled).toBe(true);
    expect(f.element.textContent).toContain(f.t('groups.memoryStatus.incompatible'));
    expect(f.send).toHaveBeenCalledTimes(count);
  } finally { await f.close(); }
});

it.each(['en', 'zh'] as const)('opts into memory from +, retains failure/remount and clears the successful draft (%s)', async language => {
  const f = await composer(language);
  try {
    await fill(field(f.element, f.t('groups.message')), 'Remember my preferred review format');
    expect(f.element.querySelector('[data-group-memory-status]')).toBeNull();
    expect(f.element.querySelector('input[type="checkbox"]')).toBeNull();
    await armMemory(f);
    expect(f.element.querySelector('[data-group-memory-status]')?.textContent).toContain(f.t('groups.memoryStatus.toggle'));
    expect(document.activeElement).toBe(field(f.element, f.t('groups.message')));
    expect(field(f.element, f.t('groups.message')).value).toBe('Remember my preferred review format');
    await click(button(f.element, f.t('groups.send')));
    expect(f.send.mock.calls[0]?.[1].memoryStatusOnly).toBe(true);
    expect(f.element.querySelector('[data-group-memory-status]')).not.toBeNull();
    expect(f.actions.draft(f.data.group.rootSessionId).memoryStatusOnly).toBe(true);
    await f.remount();
    expect(f.element.querySelector('[data-group-memory-status]')).not.toBeNull();
    expect(field(f.element, f.t('groups.message')).value).toBe('Remember my preferred review format');
    f.send.mockResolvedValueOnce({ ok: true, value: { id: 'turn:status-only' } as never });
    await click(button(f.element, f.t('groups.send')));
    expect(f.send.mock.calls[1]?.[1].operationId).toBe(f.send.mock.calls[0]?.[1].operationId);
    expect(f.element.querySelector('[data-group-memory-status]')).toBeNull();
    expect(field(f.element, f.t('groups.message')).value).toBe('');
  } finally { await f.close(); }
});

it.each([true, false])('cancels memory mode without losing text or focus (workspace=%s)', async workspace => {
  const f = await composer('en', workspace);
  try {
    await fill(field(f.element, f.t('groups.message')), 'Keep this draft');
    await armMemory(f);
    await click(button(f.element, f.t('groups.memoryStatus.cancel')));
    expect(f.element.querySelector('[data-group-memory-status]')).toBeNull();
    expect(field(f.element, f.t('groups.message')).value).toBe('Keep this draft');
    expect(document.activeElement).toBe(field(f.element, f.t('groups.message')));
    await click(button(f.element, f.t('groups.send')));
    expect(f.send.mock.calls[0]?.[1]).not.toHaveProperty('memoryStatusOnly');
  } finally { await f.close(); }
});

it('does not treat an IME confirmation as a send or cancel the armed memory mode', async () => {
  const f = await composer('zh');
  try {
    await armMemory(f);
    const input = field(f.element, f.t('groups.message')) as HTMLTextAreaElement;
    await fill(input, '记住评审格式');
    await act(async () => { input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })); input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })); input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
    expect(f.send).not.toHaveBeenCalled();
    expect(input.value).toBe('记住评审格式');
    expect(f.element.querySelector('[data-group-memory-status]')).not.toBeNull();
  } finally { await f.close(); }
});

it.each(['memory', 'reply'] as const)('requires an explicit choice between a reply and memory-only mode: %s', async choice => {
  const f = await composer();
  try {
    await armMemory(f);
    await act(async () => f.actions.reply(f.data.group.rootSessionId, view().messages[0] as NonNullable<ReturnType<typeof view>['messages'][0]>));
    expect(f.element.querySelector('[data-group-memory-status]')).not.toBeNull();
    await fill(field(f.element, f.t('groups.message')), 'Keep my draft');
    const send = button(f.element, f.t('groups.send'));
    expect(send.disabled).toBe(true);
    expect(f.element.textContent).toContain(f.t('groups.memoryStatus.incompatible'));
    expect(f.send).not.toHaveBeenCalled();
    await click(choice === 'memory' ? button(f.element, f.t('groups.clearReply'))
      : f.element.querySelector('[data-group-memory-cancel]') as HTMLElement);
    f.send.mockResolvedValueOnce({ ok: true, value: { id: 'turn:choice' } as never });
    await click(send);
    const request = required(f.send.mock.calls[0])[1];
    expect(request.memoryStatusOnly).toBe(choice === 'memory' ? true : undefined);
    expect(request.replyTo).toBe(choice === 'reply' ? view().messages[0]?.id : undefined);
    expect(f.element.querySelector('[data-group-memory-status]')).toBeNull();
    expect(field(f.element, f.t('groups.message')).value).toBe('');
  } finally { await f.close(); }
});

it.each([true, false])('rechecks changed recipients before replacing a rejected request, confirmed=%s', async confirmed => {
  const f = await composer();
  try {
    await fill(field(f.element, f.t('groups.message')), 'Keep my draft');
    f.send.mockImplementationOnce(async () => {
      f.data.group = { ...f.data.group, membershipRevision: 2 };
      if (confirmed) throw { code: 'dsh-bot/conflict' };
      throw new Error('Transport lost');
    });
    const send = button(f.element, f.t('groups.send'));
    await click(send);
    const first = required(f.send.mock.calls[0])[1];
    expect(first.expectedMembershipRevision).toBe(1);
    expect(f.send).toHaveBeenCalledTimes(1);
    expect(field(f.element, f.t('groups.message')).value).toBe('Keep my draft');
    if (confirmed) expect(f.element.textContent).toContain('Group members changed');
    const key = { groupId: f.data.group.id, groupCreatedAt: f.data.group.createdAt };
    await act(async () => { await f.actions.messageView(key).refresh(); });
    await click(send);
    const second = required(f.send.mock.calls[1])[1];
    expect(second.expectedMembershipRevision).toBe(confirmed ? 2 : 1);
    expect(second.operationId === first.operationId).toBe(!confirmed);
  } finally { await f.close(); }
});

it('limits file selection across batches before uploading and blocks oversized retained drafts', async () => {
  const f = await composer();
  try {
    const id = f.data.group.rootSessionId;
    const upload = vi.spyOn(f.actions, 'upload').mockImplementation(async (_, file) => ({receiptId: file.name, name: file.name, bytes: file.size}));
    const input = required(f.element.querySelector<HTMLInputElement>('input[type="file"]'));
    const choose = (count: number, prefix: string) => act(async () => {
      Object.defineProperty(input, 'files', {configurable: true, value: Array.from({length: count}, (_, i) => new File(['hello'], prefix+i))});
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await choose(15, 'first');
    await choose(2, 'next');
    expect(upload).toHaveBeenCalledTimes(16);
    expect(f.element.textContent).toContain(f.t('groups.attachmentLimit', {limit: 16}));
    expect(f.actions.draft(id).uploads).toHaveLength(16);
    const send = button(f.element, f.t('groups.send'));
    expect(send.disabled).toBe(false);
    await act(async () => { f.actions.patchDraft(id, draft => ({...draft, uploads: [...draft.uploads, {id:'old',name:'old',bytes:1,state:'uploaded',receiptId:'old'}]})); });
    expect(send.disabled).toBe(true);
    expect(f.send).not.toHaveBeenCalled();
  } finally { await f.close(); }
});

describe('group send error classification and pre-flight guards (#54)', () => {
  it('blocks ended supplement targets before sending, clears on close, and handles racing unavailable responses', async () => {
    const f = await composer('en', true, [bot({ id: 'alpha', name: 'Alpha' }), bot({ id: 'beta', name: 'Beta' })]);
    try {
      const id = f.data.group.rootSessionId;
      f.data.turns.push({
        id: 'turn:one', group: { groupId: f.data.group.id, groupCreatedAt: 1 }, operationId: 'op:one',
        requestDigest: 'hash', inputMessageId: 'msg:one', createdAt: 1, updatedAt: 1, revision: 1,
        schemaVersion: 1, membershipRevision: 1, orderedMemberIds: ['member:alpha'], mode: 'natural',
        contextThroughSeq: -1, state: 'idle',
      });
      f.data.deliveries.push({
        id: 'delivery:done', turnId: 'turn:one', memberId: 'member:alpha', ordinal: 0,
        bot: { botId: 'alpha', botCreatedAt: 1 }, botRevision: 1, presetId: 'bot-alpha',
        contextOutputMessageIds: [], contextTruncated: false, state: 'completed',
      });
      await f.remount();
      await act(async () => f.actions.patchDraft(id, old => ({ ...old, followup: { turnId: 'turn:one', deliveryId: 'delivery:done' } })));
      expect(f.element.textContent).toContain(f.t('groups.supplementEndedShort'));
      const draft = field(f.element, f.t('groups.message'));
      await fill(draft, 'Late supplement');
      await click(button(f.element, f.t('groups.send')));
      expect(f.send).not.toHaveBeenCalled();
      expect(f.element.textContent).toContain(f.t('groups.supplementEnded'));
      expect(f.element.textContent).not.toContain(f.t('groups.export.sendFailed'));

      await click(button(f.element, f.t('groups.close')));
      expect(f.element.textContent).not.toContain(f.t('groups.supplementEnded'));

      // Now simulate a racing delivery that was still running locally but finished on the Host.
      required(f.data.turns[0]).state = 'running';
      required(f.data.deliveries[0]).state = 'running';
      await f.remount();
      await act(async () => f.actions.patchDraft(id, old => ({ ...old, followup: { turnId: 'turn:one', deliveryId: 'delivery:done' } })));
      f.send.mockRejectedValueOnce({ code: 'dsh-bot/unavailable' });
      await click(button(f.element, f.t('groups.send')));
      expect(f.send).toHaveBeenCalledTimes(1);
      expect(f.element.textContent).toContain(f.t('groups.supplementEnded'));
      expect(f.element.textContent).not.toContain(f.t('groups.export.sendFailed'));
      expect(f.actions.draft(id).operation).toBeUndefined();
    } finally { await f.close(); }
  });

  it('classifies mention-only Host rejection without @mention and blocks oversized drafts before RPC', async () => {
    const f = await composer('zh', true, [bot({ id: 'alpha', name: 'Alpha' }), bot({ id: 'beta', name: 'Beta' })]);
    try {
      f.data.group.mode = 'mention';
      await f.remount();
      const draft = field(f.element, f.t('groups.message'));
      await fill(draft, '未提及任何成员的消息');
      f.send.mockRejectedValueOnce({ code: 'dsh-bot/invalid' });
      await click(button(f.element, f.t('groups.send')));
      expect(f.send).toHaveBeenCalledTimes(1);
      expect(f.element.textContent).toContain(f.t('groups.mentionRequired'));
      expect(f.element.textContent).not.toContain(f.t('groups.export.sendFailed'));
      expect(f.actions.draft(f.data.group.rootSessionId).operation).toBeUndefined();

      // Editing clears the definitive validation alert, and @mentioning sends normally.
      await fill(draft, '@Alpha 请看下');
      expect(f.element.textContent).not.toContain(f.t('groups.mentionRequired'));
      f.send.mockResolvedValueOnce({ ok: true, value: { id: 'turn:mention-ok' } as never });
      await click(button(f.element, f.t('groups.send')));
      expect(f.send).toHaveBeenCalledTimes(2);

      // Oversized text (> 64KB) is blocked before RPC.
      await fill(draft, 'a'.repeat(70000));
      await click(button(f.element, f.t('groups.send')));
      expect(f.send).toHaveBeenCalledTimes(2);
      expect(f.element.textContent).toContain(f.t('groups.messageTooLong'));
    } finally { await f.close(); }
  });

  it.each([
    ['dsh-bot/invalid', 'groups.sendInvalid'],
    ['gateway/input-invalid', 'groups.sendInvalid'],
    ['dsh-bot/unavailable', 'groups.sendUnavailable'],
    ['dsh-bot/approval-denied', 'groups.sendDenied'],
    ['dsh-bot/unsupported', 'groups.sendUnsupported'],
    ['dsh-bot/not-found', 'groups.sendNotFound'],
  ] as const)('classifies definitive pre-dispatch rejection %s without misreporting sendFailed', async (code, key) => {
    const f = await composer('en');
    try {
      const draft = field(f.element, f.t('groups.message'));
      await fill(draft, 'Definitive rejection test');
      f.send.mockRejectedValueOnce({ code });
      await click(button(f.element, f.t('groups.send')));
      expect(f.element.textContent).toContain(f.t(key));
      expect(f.element.textContent).not.toContain(f.t('groups.export.sendFailed'));
      expect(f.actions.draft(f.data.group.rootSessionId).operation).toBeUndefined();
      await fill(draft, 'Edited after definitive rejection');
      expect(f.element.textContent).not.toContain(f.t(key));
    } finally { await f.close(); }
  });

  it.each(['dsh-bot/recovery-needed', 'gateway/internal'] as const)('retains sendFailed, diagnostic code, and idempotency key for uncertain failure %s', async code => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const f = await composer('en');
    try {
      const draft = field(f.element, f.t('groups.message'));
      await fill(draft, 'Uncertain send test');
      f.send.mockRejectedValueOnce({ code });
      await click(button(f.element, f.t('groups.send')));
      expect(f.element.textContent).toContain(`${f.t('groups.export.sendFailed')} (${code})`);
      const firstId = f.actions.draft(f.data.group.rootSessionId).operation?.request.operationId;
      expect(firstId).toBeTruthy();
      expect(warn).toHaveBeenCalledWith('[dsh-bot] Group operation did not complete', { code });
      // Editing does not silently discard an uncertain acceptance warning.
      await fill(draft, 'Uncertain send test edited');
      expect(f.element.textContent).toContain(f.t('groups.export.sendFailed'));
    } finally {
      warn.mockRestore();
      await f.close();
    }
  });

  it('allows idempotent retry of an unconfirmed supplement even after the delivery completes (#54)', async () => {
    const f = await composer('zh');
    try {
      const id = f.data.group.rootSessionId;
      f.data.turns.push({
        id: 'turn:retry', group: { groupId: f.data.group.id, groupCreatedAt: 1 }, operationId: 'op:turn',
        requestDigest: 'hash', inputMessageId: 'msg:turn', createdAt: 1, updatedAt: 1, revision: 1,
        schemaVersion: 1, membershipRevision: 1, orderedMemberIds: ['member:alpha'], mode: 'natural',
        contextThroughSeq: -1, state: 'running',
      });
      f.data.deliveries.push({
        id: 'delivery:retry', turnId: 'turn:retry', memberId: 'member:alpha', ordinal: 0,
        bot: { botId: 'alpha', botCreatedAt: 1 }, botRevision: 1, presetId: 'bot-alpha',
        contextOutputMessageIds: [], contextTruncated: false, state: 'running',
      });
      await f.remount();
      await act(async () => f.actions.patchDraft(id, old => ({ ...old, followup: { turnId: 'turn:retry', deliveryId: 'delivery:retry' } })));
      const draft = field(f.element, f.t('groups.message'));
      await fill(draft, 'Lost-response supplement');
      // First attempt loses the response in transit; client keeps operationId and shows sendFailed.
      await click(button(f.element, f.t('groups.send')));
      expect(f.send).toHaveBeenCalledTimes(1);
      const originalOpId = f.actions.draft(id).operation?.request.operationId;
      expect(originalOpId).toBeTruthy();
      expect(f.element.textContent).toContain(f.t('groups.export.sendFailed'));

      // Delivery finishes on the Host and the view refreshes before the user retries.
      required(f.data.turns[0]).state = 'idle';
      required(f.data.deliveries[0]).state = 'completed';
      await f.remount();
      expect(f.element.textContent).not.toContain(f.t('groups.supplementEndedShort'));

      // Second click must retry with the exact same operationId and clear the draft when Host confirms.
      f.send.mockResolvedValueOnce({ ok: true, value: { id: 'turn:retry' } as never });
      await click(button(f.element, f.t('groups.send')));
      expect(f.send).toHaveBeenCalledTimes(2);
      expect(f.send.mock.calls[1]?.[1].operationId).toBe(originalOpId);
      expect(f.element.textContent).not.toContain(f.t('groups.supplementEnded'));
      expect((field(f.element, f.t('groups.message')) as HTMLTextAreaElement).value).toBe('');
      expect(f.actions.draft(id).followup).toBeUndefined();
      expect(f.actions.draft(id).operation).toBeUndefined();

      // If an unconfirmed supplement retry fails with unavailable and live view confirms it was never persisted,
      // then it releases operationId and reports supplementEnded.
      required(f.data.turns[0]).state = 'running';
      required(f.data.deliveries[0]).state = 'running';
      await f.remount();
      await act(async () => f.actions.patchDraft(id, old => ({ ...old, followup: { turnId: 'turn:retry', deliveryId: 'delivery:retry' } })));
      await fill(field(f.element, f.t('groups.message')), 'Unreceived supplement');
      await click(button(f.element, f.t('groups.send')));
      expect(f.send).toHaveBeenCalledTimes(3);
      const secondOpId = f.actions.draft(id).operation?.request.operationId;
      required(f.data.turns[0]).state = 'idle';
      required(f.data.deliveries[0]).state = 'completed';
      await f.remount();
      f.send.mockRejectedValueOnce({ code: 'dsh-bot/unavailable' });
      await click(button(f.element, f.t('groups.send')));
      expect(f.send).toHaveBeenCalledTimes(4);
      expect(f.send.mock.calls[3]?.[1].operationId).toBe(secondOpId);
      await vi.waitFor(() => expect(f.element.textContent).toContain(f.t('groups.supplementEnded')));
      expect(f.actions.draft(id).operation).toBeUndefined();
    } finally { await f.close(); }
  });

  it('does not misclassify automatic group unavailable errors as not-sent (#54)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const f = await composer('en');
    try {
      const owner = required(f.data.members[0]).bot;
      f.data.group.supergroup = {
        workId: 'work:1', originSessionId: 'origin', originMessageId: 'origin-msg',
        owner, readers: f.data.members.map(m => m.bot), expiresAt: 99999,
      };
      await f.remount();
      const sendSpy = vi.spyOn(f.actions, 'send').mockRejectedValueOnce({ code: 'dsh-bot/unavailable' });
      await fill(field(f.element, f.t('groups.message')), 'Automatic group input');
      await click(button(f.element, f.t('groups.send')));
      expect(sendSpy).toHaveBeenCalledTimes(1);
      expect(f.element.textContent).toContain(`${f.t('groups.export.sendFailed')} (dsh-bot/unavailable)`);
      expect(f.element.textContent).not.toContain(f.t('groups.sendUnavailable'));
      expect(f.actions.draft(f.data.group.rootSessionId).operation?.request.operationId).toBeTruthy();
    } finally {
      warn.mockRestore();
      await f.close();
    }
  });

  it('retains operationId and send-failed when navigation cancels retry receipt confirmation (#54)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const ctx = new Context();
    const data = view();
    data.group.mode = 'natural';
    const turn = {
      id: 'turn:nav', group: { groupId: data.group.id, groupCreatedAt: data.group.createdAt }, operationId: 'op:nav-turn',
      requestDigest: 'hash', inputMessageId: 'msg:nav-turn', createdAt: 1, updatedAt: 1, revision: 1,
      schemaVersion: 1 as const, membershipRevision: 1, orderedMemberIds: ['member:alpha'], mode: 'natural' as const,
      contextThroughSeq: -1, state: 'running' as const, followups: [] as Array<{
        operationId: string; requestDigest: string; deliveryId: string; messageId: string; state: 'accepted';
      }>,
    };
    data.turns.push(turn);
    data.deliveries.push({
      id: 'delivery:nav', turnId: 'turn:nav', memberId: 'member:alpha', ordinal: 0,
      bot: { botId: 'alpha', botCreatedAt: 1 }, botRevision: 1, presetId: 'bot-alpha',
      contextOutputMessageIds: [], contextTruncated: false, state: 'running',
    });
    const stalePreSendSnapshot = structuredClone(data);
    const acceptedFollowups: string[] = [];
    let holdConfirmView = false;
    let releaseConfirmView: ((result: { ok: true; value: ReturnType<typeof view> }) => void) | undefined;
    let confirmViewStarted!: () => void;
    const confirmViewEntered = new Promise<void>(resolve => { confirmViewStarted = resolve; });
    const remoteView = vi.fn<GroupMethods['view']>(async () => {
      if (holdConfirmView) {
        holdConfirmView = false;
        confirmViewStarted();
        return new Promise(resolve => { releaseConfirmView = resolve; });
      }
      return { ok: true, value: structuredClone(data) };
    });
    let sendCount = 0;
    const remoteSend = vi.fn<GroupMethods['send']>(async (_key, request) => {
      sendCount++;
      if (sendCount === 1) {
        // 1st attempt: Host accepts and persists the supplement, then the response is lost in transit.
        acceptedFollowups.push(request.operationId);
        turn.followups.push({
          operationId: request.operationId, requestDigest: 'digest', deliveryId: 'delivery:nav',
          messageId: 'msg:followup-1', state: 'accepted',
        });
        throw new Error('response-lost');
      }
      if (sendCount === 2) {
        // 2nd attempt: route read already saw the receipt, then send hits Host unload unavailable;
        // hold the follow-up confirmation view pending while the user navigates away.
        holdConfirmView = true;
        throw { code: 'dsh-bot/unavailable' };
      }
      // 3rd attempt (after returning to the group): must reuse the exact original operationId.
      if (!acceptedFollowups.includes(request.operationId)) acceptedFollowups.push(request.operationId);
      return { ok: true, value: { id: 'turn:nav' } as never };
    });
    ctx.provide('remote.dshBot.groups', {
      view: remoteView,
      list: async () => ({ ok: true, value: [summary()] }),
      send: remoteSend,
      cancel: vi.fn(),
    } as unknown as GroupMethods);
    const actions = createGroupActions(ctx, {});
    const element = document.createElement('div');
    document.body.append(element);
    let root = createRoot(element);
    const t = ((key: keyof typeof en.ui) => en.ui[key]) as PropsLocale<'dsh-bot'>['t'];
    const mount = async () => {
      await act(async () => root.render(<GroupConversation workspace summary={summary()} actions={actions} bots={bots}
        expandedTurns={{}} onExpandTurn={() => {}} onOpenSession={async () => {}} t={t} />));
      await vi.waitFor(() => expect(element.querySelector('textarea')).toBeTruthy());
    };
    const rootId = data.group.rootSessionId;
    try {
      await mount();
      await act(async () => actions.patchDraft(rootId, old => ({ ...old, followup: { turnId: 'turn:nav', deliveryId: 'delivery:nav' } })));
      await fill(field(element, t('groups.message')), 'Accepted supplement whose response dropped');

      // 1st submit: accepted on Host, response lost -> operationId retained.
      await click(button(element, t('groups.send')));
      expect(remoteSend).toHaveBeenCalledTimes(1);
      const originalOpId = actions.draft(rootId).operation?.request.operationId;
      expect(originalOpId).toBeTruthy();
      expect(acceptedFollowups).toEqual([originalOpId]);

      // 2nd submit: send throws unavailable; confirmation view hangs while user navigates away.
      await act(async () => {
        button(element, t('groups.send')).click();
      });
      await confirmViewEntered;

      // Navigate away (unmount component while confirmation view is still pending).
      await act(async () => root.unmount());
      await vi.waitFor(() => expect(actions.draft(rootId).sending).toBe(false));

      // Even if the stale in-flight view resolves late after unmount, operationId must stay intact.
      releaseConfirmView?.({ ok: true, value: stalePreSendSnapshot });
      await act(async () => { await Promise.resolve(); });

      expect(actions.draft(rootId).operation?.request.operationId).toBe(originalOpId);
      expect(actions.draft(rootId).errorCode).toBe('send-failed');
      expect(actions.draft(rootId).errorCode).not.toBe('followup-ended');

      // Return to the same group and retry the unmodified draft -> must reuse exact originalOpId.
      root = createRoot(element);
      await mount();
      await click(button(element, t('groups.send')));
      expect(remoteSend).toHaveBeenCalledTimes(3);
      expect(remoteSend.mock.calls[2]?.[1].operationId).toBe(originalOpId);
      expect(acceptedFollowups).toEqual([originalOpId]);
      expect(actions.draft(rootId).operation).toBeUndefined();
      expect((field(element, t('groups.message')) as HTMLTextAreaElement).value).toBe('');
    } finally {
      warn.mockRestore();
      await act(async () => root.unmount());
      await ctx.fiber.dispose();
      element.remove();
    }
  });
});
