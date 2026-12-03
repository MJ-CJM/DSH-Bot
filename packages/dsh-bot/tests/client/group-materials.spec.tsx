// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Context } from '@deepseek-ai/cordis';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GroupMaterialsList } from '../../src/client/components/GroupMaterials.js';
import { GroupOverview } from '../../src/client/components/GroupOverview.js';
import { createGroupActions, type GroupActions } from '../../src/client/groups-state.js';
import type { GroupMethods } from '../../src/shared/groups-contract.js';
import type { GroupView } from '../../src/shared/groups.js';
import { bots, summary, view } from './group-fixture.js';
import { button, click } from './helpers.js';
import en from '../../locale/en.json';
import zh from '../../locale/zh.json';

const cleanups: Array<() => unknown> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
function mount() {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const element = document.createElement('div'); document.body.append(element);
  const root = createRoot(element);
  cleanups.push(async () => { await act(async () => root.unmount()); element.remove(); });
  return { element, root };
}
/** Desktop 2026-12-02: one member answered two questions in the same group. */
function answered(): GroupView {
  const data = view();
  const speaker = { bot: { botId: 'alpha', botCreatedAt: 1 }, name: '通用助手' };
  const turn = (id: string, input: string) => ({ id, inputMessageId: input }) as unknown as GroupView['turns'][number];
  const delivery = (id: string, turnId: string, output: string) =>
    ({ id, turnId, state: 'completed', outputMessageId: output, memberId: 'member:alpha', bot: speaker.bot }) as unknown as GroupView['deliveries'][number];
  data.turns = [turn('turn:1', 'q:1'), turn('turn:2', 'q:2')];
  data.deliveries = [delivery('d:1', 'turn:1', 'a:1'), delivery('d:2', 'turn:2', 'a:2')];
  data.messages = [
    { id: 'q:1', seq: 1, at: Date.UTC(2026, 11, 2, 9, 29), text: '“谢谢大家”英文怎么说？', turnId: 'turn:1', authorKind: 'user' },
    { id: 'a:1', seq: 2, at: Date.UTC(2026, 11, 2, 9, 29), text: 'Thank you, everyone.', turnId: 'turn:1', speaker },
    { id: 'q:2', seq: 3, at: Date.UTC(2026, 11, 2, 9, 30), text: '“辛苦了”英文怎么说？', turnId: 'turn:2', authorKind: 'user' },
    { id: 'a:2', seq: 4, at: Date.UTC(2026, 11, 2, 9, 30), text: 'Thank you for your hard work.', turnId: 'turn:2', speaker },
  ];
  return data;
}

describe('group materials (desktop 2026-12-02)', () => {
  it('tells apart two results from the same member by their question', async () => {
    const t = (key: string, values?: Record<string, unknown>) => ((zh.ui as Record<string, string>)[key] ?? key)
      .replace(/\{(\w+)\}/gu, (_, name: string) => String(values?.[name] ?? ''));
    const openRun = vi.fn(async () => {});
    const { element, root } = mount();
    await act(async () => root.render(<GroupMaterialsList view={answered()} actions={{ openRun } as unknown as GroupActions} t={t as never} />));
    const results = [...element.querySelectorAll('[data-group-result]')];
    expect(results.map(row => row.textContent)).toEqual([
      expect.stringContaining('“谢谢大家”英文怎么说？'),
      expect.stringContaining('“辛苦了”英文怎么说？'),
    ]);
    expect(new Set(results.map(row => row.textContent)).size).toBe(2);
    expect(results.every(row => row.textContent?.startsWith('查看 通用助手 的成果'))).toBe(true);
    // Inputs stay separate cards under their own heading.
    expect(element.querySelectorAll('section > h4 ~ article')).toHaveLength(2);
    await act(async () => (results[1] as HTMLButtonElement).click());
    expect(openRun).toHaveBeenCalledWith(expect.objectContaining({ groupId: 'group:one' }), 'turn:2', expect.any(AbortSignal), { messageId: 'a:2', seq: 4 });
  });

  it('offers a Materials tab in group management', async () => {
    const ctx = new Context();
    cleanups.push(() => ctx.fiber.dispose());
    // Schema-valid view; the per-result labels are covered above.
    const data = view();
    data.messages = [...data.messages, { id: 'q:1', seq: 2, at: 2, text: '“谢谢大家”英文怎么说？', turnId: 'turn:old', authorKind: 'user' }];
    ctx.provide('remote.dshBot.groups', {
      view: async () => ({ ok: true, value: data }),
      list: async () => ({ ok: true, value: [summary()] }),
    } as unknown as GroupMethods);
    const actions = createGroupActions(ctx, {});
    await actions.catalog.refresh();
    const t = (key: string, values?: Record<string, unknown>) => ((en.ui as Record<string, string>)[key] ?? key)
      .replace(/\{(\w+)\}/gu, (_, name: string) => String(values?.[name] ?? ''));
    const { element, root } = mount();
    await act(async () => root.render(<GroupOverview summary={summary()} actions={actions} bots={bots} t={t as never} />));
    await vi.waitFor(() => expect(element.querySelector('[data-group-overview="group:one"]')).toBeTruthy());
    const tabs = [...element.querySelectorAll('[role="tab"]')].map(tab => tab.textContent);
    expect(tabs).toContain(en.ui['botMode.materials']);
    await click(button(element, en.ui['botMode.materials']));
    await vi.waitFor(() => expect(element.querySelector('[data-group-materials]')).toBeTruthy());
    expect(element.querySelector('[data-group-materials] section > h4 + article')?.textContent).toBe('“谢谢大家”英文怎么说？');
  });
});
