// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Context } from '@deepseek-ai/cordis';
import { describe, expect, it, vi } from 'vitest';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import type { GroupMethods } from '../../src/shared/groups-contract.js';
import type { GroupRecord } from '../../src/shared/groups.js';
import { OPERATION_CODES } from '../../src/shared/operation-errors.js';
import { createGroupActions } from '../../src/client/groups-state.js';
import { GroupConcurrencyControl } from '../../src/client/components/GroupConcurrencyControl.js';
import { GroupOverview } from '../../src/client/components/GroupOverview.js';
import { bots, summary, view } from './group-fixture.js';
import { button, click, fill, submit } from './helpers.js';
import en from '../../locale/en.json';
import zh from '../../locale/zh.json';

type Key = keyof typeof en.ui;
const translate = (language: 'en' | 'zh') => ((key: Key, params?: Record<string, unknown>) =>
  (language === 'en' ? en : zh).ui[key].replace(/\{(\w+)\}/g, (match, name: string) => params && name in params ? String(params[name]) : match)) as PropsLocale<'dsh-bot'>['t'];
const conflict = Object.assign(new Error('conflict'), { code: OPERATION_CODES.conflict });

function host(initial?: number) {
  let group: GroupRecord = { ...view().group, ...(initial === undefined ? {} : { concurrentMembers: initial }) };
  const setConcurrency = vi.fn(async (_key: unknown, input: { concurrentMembers: number | null; expectedConcurrentMembers: number | null }) => {
    if (input.expectedConcurrentMembers !== (group.concurrentMembers ?? null)) return { ok: false as const, error: conflict };
    const { concurrentMembers: _old, ...record } = group;
    group = { ...record, ...(input.concurrentMembers === null ? {} : { concurrentMembers: input.concurrentMembers }), revision: group.revision + 1 };
    return { ok: true as const, value: group };
  });
  return { get group() { return group; }, set group(next: GroupRecord) { group = next; }, setConcurrency };
}

async function mountControl(language: 'en' | 'zh', remote: ReturnType<typeof host>, fallback?: number) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const t = translate(language), onSaved = vi.fn();
  const element = document.createElement('div'); document.body.append(element); const root = createRoot(element);
  const render = () => root.render(<GroupConcurrencyControl group={remote.group} fallback={fallback}
    actions={{ remote: () => ({ setConcurrency: remote.setConcurrency }) as unknown as GroupMethods }} onSaved={() => { onSaved(); render(); }} t={t} />);
  await act(async () => render());
  return { element, t, onSaved, input: () => element.querySelector<HTMLInputElement>('input') as HTMLInputElement,
    rerender: async () => { await act(async () => render()); },
    close: async () => { await act(async () => root.unmount()); element.remove(); } };
}

describe('group concurrency control', () => {
  it.each(['en', 'zh'] as const)('%s shows the default in the label and saves a value for this group', async language => {
    const remote = host(), f = await mountControl(language, remote, 4);
    try {
      expect(f.element.querySelector('label')?.textContent).toBe(f.t('groupConcurrency.label', { default: 4 }));
      expect(f.input().value).toBe('');
      expect(f.input().placeholder).toBe(f.t('groupConcurrency.placeholder', { default: 4 }));
      expect([f.input().min, f.input().max]).toEqual(['1', '16']);
      expect(f.element.textContent).toContain(f.t('groupConcurrency.currentDefault', { value: 4 }));
      expect(f.element.textContent).toContain(f.t('groupConcurrency.cost'));
      expect(() => button(f.element, f.t('groupConcurrency.useDefault'))).toThrow();
      expect(button(f.element, f.t('groupConcurrency.save')).disabled).toBe(true);
      await fill(f.input(), '6'); await submit(f.element);
      expect(remote.setConcurrency).toHaveBeenCalledExactlyOnceWith({ groupId: remote.group.id, groupCreatedAt: remote.group.createdAt },
        { concurrentMembers: 6, expectedConcurrentMembers: null });
      expect(f.onSaved).toHaveBeenCalled();
      expect(f.element.querySelector('[role="status"]')?.textContent).toBe(f.t('groupConcurrency.saved'));
      expect(f.input().value).toBe('6');
      expect(f.element.textContent).toContain(f.t('groupConcurrency.currentOwn', { value: 6 }));
    } finally { await f.close(); }
  });

  it('uses the built-in default in the label when an older Host does not report one', async () => {
    const f = await mountControl('en', host());
    try { expect(f.element.querySelector('label')?.textContent).toBe(f.t('groupConcurrency.label', { default: 4 })); }
    finally { await f.close(); }
  });

  it('refuses out-of-range or fractional values before calling the Host', async () => {
    const remote = host(), f = await mountControl('en', remote, 4);
    try {
      for (const text of ['17', '0', '2.5']) {
        await fill(f.input(), text);
        expect(f.element.querySelector('[role="alert"]')?.textContent).toBe(f.t('groupConcurrency.invalid', { min: 1, max: 16 }));
        expect(f.input().getAttribute('aria-invalid')).toBe('true');
        expect(button(f.element, f.t('groupConcurrency.save')).disabled).toBe(true);
        await submit(f.element);
      }
      expect(remote.setConcurrency).not.toHaveBeenCalled();
    } finally { await f.close(); }
  });

  it('clears a group value back to the plugin default, by button or by saving an empty field', async () => {
    const remote = host(6), f = await mountControl('zh', remote, 3);
    try {
      expect(f.input().value).toBe('6');
      expect(f.element.textContent).toContain(f.t('groupConcurrency.currentOwn', { value: 6 }));
      await click(button(f.element, f.t('groupConcurrency.useDefault')));
      expect(remote.setConcurrency).toHaveBeenLastCalledWith(expect.anything(), { concurrentMembers: null, expectedConcurrentMembers: 6 });
      expect(remote.group).not.toHaveProperty('concurrentMembers');
      expect(f.element.textContent).toContain(f.t('groupConcurrency.currentDefault', { value: 3 }));
      await fill(f.input(), '5'); await submit(f.element);
      await fill(f.input(), ''); await submit(f.element);
      expect(remote.setConcurrency).toHaveBeenLastCalledWith(expect.anything(), { concurrentMembers: null, expectedConcurrentMembers: 5 });
      expect(remote.group).not.toHaveProperty('concurrentMembers');
    } finally { await f.close(); }
  });

  it('reports a change made elsewhere as a conflict and keeps the typed draft', async () => {
    const remote = host(), f = await mountControl('en', remote, 4);
    try {
      await fill(f.input(), '8');
      remote.group = { ...remote.group, concurrentMembers: 5 };
      await submit(f.element);
      expect(f.element.querySelector('[role="alert"]')?.textContent).toBe(f.t('groupConcurrency.conflict'));
      expect(f.input().value).toBe('8');
      expect(f.element.textContent).toContain(f.t('groupConcurrency.currentOwn', { value: 5 }));
    } finally { await f.close(); }
  });
});

it('appears in the group Settings tab beside the model settings and saves through the group Remote', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const t = translate('en');
  const data = { ...view(), concurrentMembersDefault: 4 };
  const setConcurrency = vi.fn(async (_key: unknown, input: { concurrentMembers: number | null }) => {
    data.group = { ...data.group, ...(input.concurrentMembers === null ? {} : { concurrentMembers: input.concurrentMembers }), revision: data.group.revision + 1 };
    return { ok: true as const, value: data.group };
  });
  const remote = { view: async () => ({ ok: true, value: structuredClone(data) }), list: async () => ({ ok: true, value: [summary()] }),
    getExportApprovalSettings: async () => ({ ok: true, value: { groupRevision: data.group.revision, membershipRevision: data.group.membershipRevision,
      readers: [], eligibleBots: [], enabledBots: [], canEnable: false } }), setConcurrency } as unknown as GroupMethods;
  const ctx = new Context(); ctx.provide('remote.dshBot.groups', remote);
  const actions = createGroupActions(ctx, {});
  const element = document.createElement('div'), root = createRoot(element);
  try {
    await act(async () => root.render(<GroupOverview summary={summary()} actions={actions} bots={bots} onEdit={() => {}} t={t} />));
    await vi.waitFor(() => expect(button(element, t('groups.view.settings'))).toBeTruthy());
    await click(button(element, t('groups.view.settings')));
    const section = await vi.waitFor(() => {
      const found = element.querySelector('[data-group-settings-concurrency]');
      if (!found) throw new Error('missing');
      return found;
    });
    expect(section.closest('[role="tabpanel"]')?.querySelector('[data-group-settings-info]')).toBeTruthy();
    expect(section.querySelector('label')?.textContent).toBe(t('groupConcurrency.label', { default: 4 }));
    await fill(section.querySelector('input') as HTMLInputElement, '6');
    await submit(section);
    expect(setConcurrency).toHaveBeenCalledExactlyOnceWith({ groupId: data.group.id, groupCreatedAt: data.group.createdAt },
      { concurrentMembers: 6, expectedConcurrentMembers: null });
    await vi.waitFor(() => expect(section.textContent).toContain(t('groupConcurrency.currentOwn', { value: 6 })));
  } finally { await act(async () => root.unmount()); await ctx.fiber.dispose(); }
});
