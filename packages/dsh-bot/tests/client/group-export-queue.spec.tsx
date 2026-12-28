// @vitest-environment jsdom
import { required } from '../fixtures/required.js';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { assert, expect, it, vi } from 'vitest';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { GroupExportQueue } from '../../src/client/components/GroupExportQueue.js';
import { GroupExportSettings } from '../../src/client/components/GroupExportSettings.js';
import { formatList } from '../../src/client/format.js';
import type { GroupActions } from '../../src/client/groups-state.js';
import type { GroupMethods } from '../../src/shared/groups-contract.js';
import type { GroupDelivery } from '../../src/shared/groups.js';
import { bots, view } from './group-fixture.js';
import { button, click } from './helpers.js';
import en from '../../locale/en.json';
import zh from '../../locale/zh.json';

async function mount(language: 'en' | 'zh' = 'en') {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const data = view(), key = { groupId: data.group.id, groupCreatedAt: data.group.createdAt };
  data.turns = [1, 2].map(index => ({ id: `turn:${index}`, group: key, operationId: `op:${index}`, requestDigest: 'digest',
    inputMessageId: `question:${index}`, createdAt: index, updatedAt: index, revision: 1, schemaVersion: 1,
    membershipRevision: 1, orderedMemberIds: ['member:alpha', 'member:beta'], mode: 'natural', state: 'partial', contextThroughSeq: 1 }));
  data.messages = [1, 2].map(index => ({ id: `question:${index}`, seq: index, at: index, text: `Question ${index}`, turnId: `turn:${index}`, authorKind: 'user' }));
  data.deliveries = Array.from({ length: 6 }, (_, index) => ({ id: `delivery:${index}`, turnId: `turn:${index < 3 ? 1 : 2}`, revision: 1,
    memberId: index % 2 ? 'member:beta' : 'member:alpha', ordinal: index, bot: { botId: index % 2 ? 'beta' : 'alpha', botCreatedAt: bots[index % 2]?.createdAt ?? 1 },
    botRevision: 1, presetId: 'bot-alpha', contextOutputMessageIds: [], contextTruncated: false, state: 'failed', reasonCode: 'export-approval-required',
    exportFlowId: crypto.randomUUID(), stopReason: 'completed' } satisfies GroupDelivery));
  const reviewExport = vi.fn<GroupMethods['reviewExport']>(async (_key, id) => ({ ok: true, value: {
    token: id.padEnd(64, '0'), deliveryRevision: 1, flowId: data.deliveries.find(row => row.id === id)?.exportFlowId ?? crypto.randomUUID(),
    groupName: data.group.name, recipients: data.members.map(member => ({ bot: member.bot, name: member.bot.botId })),
    content: `PRIVATE ${id} <img src="https://invalid.example/private">`,
  } }));
  const decideExport = vi.fn<GroupMethods['decideExport']>(async () => ({ ok: true, value: true }));
  const discardExport = vi.fn<GroupMethods['discardExport']>(async () => ({ ok: true, value: true }));
  const closeStaleExports = vi.fn<GroupMethods['closeStaleExports']>(async () => ({ ok: true, value: { closed: 0 } }));
  const refresh = vi.fn(async () => {});
  const actions = { remote: () => ({ reviewExport, decideExport, discardExport, closeStaleExports }), messageView: () => ({ refresh }), catalog: { refresh } } as unknown as GroupActions;
  const element = document.createElement('div'), root = createRoot(element); document.body.append(element);
  const t = ((key: keyof typeof en.ui, params?: Record<string, unknown>) => (language === 'en' ? en : zh).ui[key]
    .replace(/\{(\w+)\}/g, (_match, name) => String(params?.[name] ?? `{${name}}`))) as PropsLocale<'dsh-bot'>['t'];
  const render = async () => act(async () => root.render(<GroupExportQueue view={data} bots={bots} actions={actions} t={t} />));
  await render();
  expect(element.querySelector('[data-export-batch-summary]')).toBeTruthy();
  expect(element.querySelector('[data-group-export-review]')).toBeNull();
  await click(button(element, t('groups.export.queueCount', { count: 6 })));
  const row = (index: number) => element.querySelector<HTMLElement>(`[data-group-export-review="delivery:${index}"]`) as HTMLElement;
  const preview = async (index: number) => click(button(row(index), t('groups.export.review')));
  const select = async (index: number) => click(row(index).querySelector('input') as HTMLInputElement);
  return { data, element, row, root, render, t, preview, select, reviewExport, decideExport, discardExport, closeStaleExports, refresh,
    close: async () => { await act(async () => root.unmount()); element.remove(); } };
}

it.each(['en', 'zh'] as const)('%s groups six pending replies by turn and batches only individually previewed selections once', async language => {
  const f = await mount(language);
  try {
    expect(f.element.querySelectorAll('h4')).toHaveLength(2);
    expect(f.element.textContent).toContain('Question 1'); expect(f.element.textContent).toContain('Question 2');
    expect(f.element.textContent).not.toContain('PRIVATE');
    expect(f.element.querySelectorAll('input')).toHaveLength(0);
    await f.preview(0); await f.preview(1);
    expect(f.row(0).querySelector('pre')?.textContent).toContain('PRIVATE delivery:0');
    expect(f.element.querySelector('img')).toBeNull();
    expect(f.row(0).textContent).toContain('alpha'); expect(f.row(0).textContent).toContain('beta');
    expect((f.row(0).querySelector('input') as HTMLInputElement).checked).toBe(false);
    await f.select(0); await f.select(1);
    const send = button(f.element, f.t('groups.export.sendSelection', { count: 2, group: f.data.group.name, readers: 2 }));
    await act(async () => { send.click(); send.click(); });
    expect(f.decideExport.mock.calls.map(call => [call[1], call[3]])).toEqual([['delivery:0', true], ['delivery:1', true]]);
    expect(f.element.querySelectorAll('pre')).toHaveLength(0);
    expect(f.row(0).textContent).toContain(f.t('groups.export.receipt.sent'));
    expect(f.row(1).textContent).toContain(f.t('groups.export.receipt.sent'));
    expect(f.reviewExport).toHaveBeenCalledTimes(2);
  } finally { await f.close(); }
});

it.each(['en', 'zh'] as const)('%s opens the latest round with one click and sends only checked complete replies on a separate confirmation', async language => {
  const f = await mount(language);
  try {
    await click(button(f.element, f.t('groups.export.queueCount', { count: 6 })));
    await click(button(f.element, f.t('groups.export.reviewRound', { count: 3 })));
    expect(f.reviewExport.mock.calls.map(call => call[1])).toEqual(['delivery:3', 'delivery:4', 'delivery:5']);
    expect(f.decideExport).not.toHaveBeenCalled();
    expect(f.element.querySelectorAll('pre')).toHaveLength(3);
    expect(f.element.querySelectorAll('input:checked')).toHaveLength(3);
    expect(f.element.querySelectorAll('[data-send-one]')).toHaveLength(0);
    expect(f.row(2)).toBeNull();
    for (const index of [3, 4, 5]) await f.select(index);
    expect(f.element.querySelector('[data-send-selection]')).toBeNull();
    for (const index of [3, 5]) await f.select(index);
    await click(button(f.element, f.t('groups.export.sendSelection', { count: 2, group: f.data.group.name, readers: 2 })));
    expect(f.decideExport.mock.calls.map(call => call.slice(1))).toEqual([3, 5].map(index => [
      `delivery:${index}`, `delivery:${index}`.padEnd(64, '0'), true,
    ]));
    expect(f.row(4).querySelector('pre')).toBeTruthy();
    expect(f.row(4).querySelector<HTMLInputElement>('input')?.checked).toBe(false);
  } finally { await f.close(); }
});

it('freezes the displayed list and reading position while additional replies arrive in the same round', async () => {
  const f = await mount();
  try {
    await click(required(f.element.querySelector<HTMLButtonElement>('[data-review-round="turn:2"]')));
    const reading = required(f.row(4).querySelector('pre')), list = required(f.element.querySelector<HTMLElement>('[id]'));
    reading.focus(); list.scrollTop = 80;
    f.data.deliveries = [{ ...required(f.data.deliveries[5]), id: 'delivery:6', exportFlowId: crypto.randomUUID() }, ...f.data.deliveries];
    await f.render();
    expect(f.row(6)).toBeNull();
    expect(document.activeElement).toBe(reading);
    expect(list.scrollTop).toBe(80);
    expect([...f.element.querySelectorAll('input:checked')]).toHaveLength(3);
    expect(f.reviewExport).toHaveBeenCalledTimes(3);
    await click(required(f.element.querySelector<HTMLButtonElement>('[data-other-replies]')));
    expect(f.row(6).querySelector('pre')).toBeNull();
    expect(f.row(6).querySelector('input')).toBeNull();
    expect(f.decideExport).not.toHaveBeenCalled();
  } finally { await f.close(); }
});

it('keeps changed and mismatched-audience replies outside the confirmed selection and reports individual review failures', async () => {
  const f = await mount();
  try {
    const success = required(f.reviewExport.getMockImplementation());
    f.reviewExport.mockImplementation(async (group, id) => {
      const response = await success(group, id);
      if (!response.ok) return response;
      if (id === 'delivery:4') {
        response.value.recipients[1] = { ...required(response.value.recipients[0]) };
      }
      if (id === 'delivery:5') {
        response.value.deliveryRevision++;
      }
      return response;
    });
    await click(required(f.element.querySelector<HTMLButtonElement>('[data-review-round="turn:2"]')));
    for (const index of [4, 5]) {
      expect(f.row(index).querySelector('pre')).toBeNull();
      expect(f.row(index).textContent).toContain(f.t('groups.export.receipt.changed'));
    }
    expect(f.element.querySelectorAll('input:checked')).toHaveLength(1);
    await click(button(f.element, f.t('groups.export.sendSelection', { count: 1, group: f.data.group.name, readers: 2 })));
    expect(f.decideExport.mock.calls.map(call => call[1])).toEqual(['delivery:3']);
  } finally { await f.close(); }
});

it('reports partial batch failures per item, never retries unknown, and distinguishes sent content from failed preference or receipt writes', async () => {
  const f = await mount();
  try {
    for (let index = 0; index < 3; index++) { await f.preview(index); await f.select(index); }
    f.decideExport.mockResolvedValueOnce({ ok: true, value: true })
      .mockRejectedValueOnce({ code: 'dsh-bot/recovery-needed' })
      .mockRejectedValueOnce({ code: 'dsh-bot/group-export-preference-failed' });
    await click(button(f.element, f.t('groups.export.sendSelection', { count: 3, group: f.data.group.name, readers: 2 })));
    expect(f.decideExport).toHaveBeenCalledTimes(3);
    expect(f.row(0).textContent).toContain(f.t('groups.export.receipt.sent'));
    expect(f.row(1).textContent).toContain(f.t('groups.export.receipt.uncertain'));
    expect(f.row(2).textContent).toContain(f.t('groups.export.receipt.preferenceFailed'));
    await f.preview(3);
    f.decideExport.mockRejectedValueOnce({ code: 'dsh-bot/group-export-sent-receipt-failed' });
    await click(button(f.row(3), f.t('groups.export.sendToGroup', { group: f.data.group.name, readers: 2 })));
    expect(f.row(3).textContent).toContain(f.t('groups.export.receipt.sentReceiptFailed'));
    expect(f.row(1).querySelector('pre')).toBeNull();
    expect([...f.row(1).querySelectorAll('button')].some(node => node.textContent === f.t('groups.export.review'))).toBe(false);
    f.data.group = { ...f.data.group, membershipRevision: 2 };
    await f.render(); expect(f.decideExport).toHaveBeenCalledTimes(4);
    expect(f.row(0).textContent).toContain(f.t('groups.export.receipt.sent'));
    expect(f.row(1).textContent).toContain(f.t('groups.export.receipt.uncertain'));
    expect([...f.row(1).querySelectorAll('button')].some(node => node.textContent === f.t('groups.export.review'))).toBe(false);
  } finally { await f.close(); }
});

it.each(['en', 'zh'] as const)('%s removes stale reviews and their private previews while preserving a selected current review', async language => {
  const f = await mount(language);
  try {
    await f.preview(0); await f.select(0);
    f.data.group = { ...f.data.group, membershipRevision: 2 };
    f.data.turns = f.data.turns.map((turn, index) => index === 1 ? { ...turn, membershipRevision: 2 } : turn);
    f.data.deliveries = f.data.deliveries.map((delivery, index) => index === 1
      ? { ...delivery, state: 'unknown', reasonCode: 'native-failure', exportFlowId: undefined } : delivery);
    await f.render();
    expect(f.element.querySelector('[data-group-expired-exports]')?.getAttribute('data-expired-count')).toBe('3');
    expect(f.element.textContent).toContain(f.t('groups.export.expiredReason'));
    expect(button(f.element, f.t('groups.export.queueCount', { count: 3 }))).toBeTruthy();
    expect([...f.element.querySelectorAll('button')].some(node => node.textContent === f.t('groups.export.clearReceipts'))).toBe(false);
    expect(f.row(0)).toBeNull(); expect(f.row(1)).toBeNull();
    expect(f.element.textContent).not.toContain('PRIVATE delivery:0');
    expect(f.decideExport).not.toHaveBeenCalled(); expect(f.discardExport).not.toHaveBeenCalled();

    await f.preview(3); await f.select(3);
    const original = f.data.deliveries.slice(0, 3);
    f.closeStaleExports.mockImplementationOnce(async () => {
      f.data.deliveries = f.data.deliveries.map((delivery, index) => index < 3 ? { ...delivery, staleExportClosedAt: 100 } : delivery);
      return { ok: true, value: { closed: 3 } };
    });
    const closeButton = button(f.element, f.t('groups.export.closeExpired'));
    closeButton.focus();
    await act(async () => { closeButton.click(); closeButton.click(); });
    expect(document.activeElement).toBe(f.element.querySelector('[data-stale-exports-result]'));
    await f.render();
    expect(f.closeStaleExports).toHaveBeenCalledExactlyOnceWith({ groupId: f.data.group.id, groupCreatedAt: f.data.group.createdAt }, 2);
    expect(f.element.querySelector('[data-group-expired-exports]')).toBeNull();
    expect(f.element.querySelector('[data-stale-exports-result]')?.getAttribute('data-closed-count')).toBe('3');
    await click(button(f.element, f.t('groups.close')));
    expect(f.element.querySelector('[data-stale-exports-result]')).toBeNull();
    expect(f.data.deliveries.slice(0, 3)).toEqual(original.map(delivery => ({ ...delivery, staleExportClosedAt: 100 })));
    expect((f.row(3).querySelector('input') as HTMLInputElement).checked).toBe(true);
    expect(f.row(3).querySelector('pre')?.textContent).toContain('PRIVATE delivery:3');
    await click(button(f.element, f.t('groups.export.sendSelection', { count: 1, group: f.data.group.name, readers: 2 })));
    expect(f.decideExport.mock.calls.map(call => call[1])).toEqual(['delivery:3']);
  } finally { await f.close(); }
});

it('moves focus when each preview commits even if the browser has not delivered another frame', async () => {
  const f = await mount();
  const frames: FrameRequestCallback[] = [];
  const frame = vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(fn => frames.push(fn));
  try {
    for (const i of [0, 3]) {
      button(f.row(i), f.t('groups.export.review')).focus();
      await f.preview(i);
      expect(document.activeElement).toBe(f.row(i).querySelector('pre'));
    }
    const next = f.row(3).querySelector('input') as HTMLInputElement;
    next.focus();
    for (const fn of frames) fn(0);
    expect(document.activeElement).toBe(next);
  } finally { frame.mockRestore(); await f.close(); }
});

it('does not take focus from a new draft when a bulk-close receipt arrives', async () => {
  const f = await mount(), input = document.createElement('textarea');
  document.body.append(input);
  let settle: (value: Awaited<ReturnType<GroupMethods['closeStaleExports']>>) => void = () => {};
  f.closeStaleExports.mockReturnValueOnce(new Promise(resolve => { settle = resolve; }));
  try {
    f.data.group = { ...f.data.group, membershipRevision: 2 };
    await f.render();
    const trigger = button(f.element, f.t('groups.export.closeExpired'));
    trigger.focus();
    await click(trigger);
    input.value = 'draft'; input.focus();
    await act(async () => settle({ ok: true, value: { closed: 6 } }));
    expect(f.element.querySelector('[data-stale-exports-result]')?.getAttribute('data-closed-count')).toBe('6');
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe('draft');
  } finally { input.remove(); await f.close(); }
});

it('offers bulk close when every reply expired and keeps the list after a conflicting close', async () => {
  const f = await mount();
  try {
    f.data.group = { ...f.data.group, membershipRevision: 2 };
    await f.render();
    expect(f.element.querySelector('[data-group-expired-exports]')?.getAttribute('data-expired-count')).toBe('6');
    expect(f.element.querySelector('button[aria-expanded]')).toBeNull();
    expect(f.element.querySelectorAll('[data-group-export-review]')).toHaveLength(0);
    f.closeStaleExports.mockRejectedValueOnce({ code: 'dsh-bot/conflict' });
    await click(button(f.element, f.t('groups.export.closeExpired')));
    expect(f.element.querySelector('[data-stale-exports-result]')?.textContent).toBe(f.t('groups.export.closeExpiredResult.conflict'));
    expect(f.element.querySelector('[data-group-expired-exports]')?.getAttribute('data-expired-count')).toBe('6');
    expect(f.refresh).toHaveBeenCalledTimes(2);
    expect(button(f.element, f.t('groups.export.closeExpired')).disabled).toBe(false);
    expect(f.reviewExport).not.toHaveBeenCalled(); expect(f.decideExport).not.toHaveBeenCalled();
  } finally { await f.close(); }
});

it('discards a known invalid current review without revealing content', async () => {
  const f = await mount();
  try {
    f.reviewExport.mockRejectedValueOnce({ code: 'dsh-bot/group-data-blocked' });
    await f.preview(1);
    expect(f.row(1).textContent).toContain(f.t('groups.export.receipt.unavailable'));
    expect(button(f.element, f.t('groups.export.queueCount', { count: 6 }))).toBeTruthy();
    await click(button(f.row(1), f.t('groups.export.reject')));
    expect(f.discardExport).toHaveBeenCalledWith({ groupId: f.data.group.id, groupCreatedAt: f.data.group.createdAt }, 'delivery:1', 1);
    expect(f.row(1).textContent).toContain(f.t('groups.export.receipt.rejected'));
  } finally { await f.close(); }
});

it('defers a reply without granting or denying it and restores the pending item on request', async () => {
  const f = await mount();
  try {
    await f.preview(0); await f.select(0);
    await click(button(f.row(0), f.t('groups.export.close')));
    expect(f.row(0)).toBeNull();
    expect(f.decideExport).not.toHaveBeenCalled(); expect(f.discardExport).not.toHaveBeenCalled();
    await click(button(f.element, f.t('groups.export.showLater', { count: 1 })));
    expect(f.row(0).querySelector('pre')).toBeNull();
    expect(f.row(0).querySelector('input')).toBeNull();
    await f.preview(0);
    expect(f.reviewExport).toHaveBeenCalledTimes(2);
    expect((f.row(0).querySelector('input') as HTMLInputElement).checked).toBe(false);
  } finally { await f.close(); }
});

it('keeps the message-box focus when a delayed preview arrives after the user resumes typing', async () => {
  const f = await mount(), input = document.createElement('textarea');
  document.body.append(input);
  let settle: (value: Awaited<ReturnType<GroupMethods['reviewExport']>>) => void = () => {};
  f.reviewExport.mockReturnValueOnce(new Promise(accept => { settle = accept; }));
  try {
    const trigger = button(f.row(0), f.t('groups.export.review'));
    trigger.focus(); await click(trigger);
    input.value = 'My untouched draft'; input.focus();
    await act(async () => settle({ ok: true, value: { token: 't'.repeat(64), flowId: f.data.deliveries[0]?.exportFlowId ?? crypto.randomUUID(),
      deliveryRevision: 1, groupName: f.data.group.name, recipients: f.data.members.map(m => ({ bot: m.bot, name: m.bot.botId })), content: 'PRIVATE_DELAYED_REPLY' } }));
    await vi.waitFor(() => expect(f.row(0).querySelector('pre')?.textContent).toBe('PRIVATE_DELAYED_REPLY'));
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    expect(document.activeElement).toBe(input); expect(input.value).toBe('My untouched draft');
    f.data.deliveries = [...f.data.deliveries]; await f.render();
    expect(document.activeElement).toBe(input);
  } finally { input.remove(); await f.close(); }
});

it('keeps the exact legacy reconciliation revision and a sent receipt after the pending delivery disappears', async () => {
  const f = await mount(), delivery = f.data.deliveries[0] as GroupDelivery;
  try {
    f.data.deliveries[0] = { ...delivery, state: 'unknown', reasonCode: 'native-failure', exportFlowId: undefined };
    await f.render();
    const flowId = crypto.randomUUID();
    f.reviewExport.mockImplementationOnce(async () => {
      f.data.deliveries[0] = { ...delivery, revision: 2, exportFlowId: flowId };
      return { ok: true, value: { token: 'r'.repeat(64), flowId, deliveryRevision: 2, groupName: f.data.group.name, recipients: f.data.members.map(m => ({ bot: m.bot, name: m.bot.botId })), content: 'Recovered exact reply' } };
    });
    await f.preview(0); await f.render();
    f.decideExport.mockImplementationOnce(async () => {
      f.data.deliveries[0] = { ...delivery, revision: 3, reasonCode: undefined, exportFlowId: undefined, state: 'completed' };
      return { ok: true, value: true };
    });
    await click(button(f.row(0), f.t('groups.export.sendToGroup', { group: f.data.group.name, readers: 2 }))); await f.render();
    expect(f.decideExport).toHaveBeenCalledTimes(1);
    expect(f.decideExport.mock.calls[0]?.[2]).toBe('r'.repeat(64));
    expect(f.row(0).textContent).toContain(f.t('groups.export.receipt.sent'));
    expect(f.row(0).querySelector('pre')).toBeNull();
  } finally { await f.close(); }
});

it('clears selections from a different round so one batch can never span two questions', async () => {
  const f = await mount();
  try {
    await f.preview(0); await f.select(0);
    await f.preview(3); await f.select(3);
    expect((f.row(0).querySelector('input') as HTMLInputElement).checked).toBe(false);
    expect((f.row(3).querySelector('input') as HTMLInputElement).checked).toBe(true);
    await click(button(f.element, f.t('groups.export.sendSelection', { count: 1, group: f.data.group.name, readers: 2 })));
    expect(f.decideExport.mock.calls.map(call => call[1])).toEqual(['delivery:3']);
    expect(f.row(0).querySelector('pre')).toBeTruthy();
  } finally { await f.close(); }
});

it('reconciles an uncertain decision from the exact published or rejected delivery without dispatching', async () => {
  const f = await mount();
  try {
    for (const index of [0, 1]) {
      await f.preview(index);
      f.decideExport.mockRejectedValueOnce(new Error('Response lost'));
      await click(button(f.row(index), f.t('groups.export.sendToGroup', { group: f.data.group.name, readers: 2 })));
    }
    f.data.deliveries = f.data.deliveries.map((row, i) => i > 1 ? row : { ...row, revision: 2, exportFlowId: undefined,
      ...(i === 0 ? { state: 'completed', outputMessageId: 'published', outputSeq: 99, reasonCode: undefined }
        : { state: 'failed', reasonCode: 'export-rejected' }) });
    await f.render();
    expect(f.row(0).textContent).toContain(f.t('groups.export.receipt.sent'));
    expect(f.row(1).textContent).toContain(f.t('groups.export.receipt.rejected'));
    await click(button(f.element, f.t('groups.export.clearReceipts')));
    expect(f.row(0)).toBeNull(); expect(f.row(1)).toBeNull();
    expect(f.decideExport).toHaveBeenCalledTimes(2);
  } finally { await f.close(); }
});

it('opens the next question normally after clearing the last receipt', async () => {
  const f = await mount();
  try {
    const pending = f.data.deliveries[0];
    assert.isDefined(pending);
    f.data.deliveries = [pending];
    await f.render();
    await click(button(f.row(0), f.t('groups.export.reject')));
    f.data.deliveries = [{ ...pending, reasonCode: 'export-rejected', exportFlowId: undefined, revision: 2 }];
    await f.render();
    expect(f.element.textContent).not.toContain(f.t('groups.export.batchHint'));
    expect(button(f.element, f.t('groups.export.receiptCount', { count: 1 }))).toBeTruthy();
    await click(button(f.element, f.t('groups.export.clearReceipts')));
    f.data.deliveries.push({ ...pending, id: 'delivery:7', turnId: 'turn:2', exportFlowId: crypto.randomUUID() });
    await f.render();
    const toggle = f.element.querySelector<HTMLButtonElement>('[data-export-queue-toggle]');
    assert.isNotNull(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    await click(toggle);
    expect(f.row(7)).toBeTruthy();
    expect(f.reviewExport).not.toHaveBeenCalled();
  } finally { await f.close(); }
});

it('rechecks an unchanged pending decision with a fresh Host preview and no selection', async () => {
  const f = await mount();
  try {
    await f.preview(0);
    f.decideExport.mockRejectedValueOnce(new Error('Response lost'));
    await click(button(f.row(0), f.t('groups.export.sendToGroup', { group: f.data.group.name, readers: 2 })));
    await click(button(f.row(0), f.t('groups.export.checkReceipt')));
    expect(f.reviewExport).toHaveBeenCalledTimes(2);
    expect(f.row(0).querySelector('pre')).not.toBeNull();
    expect(f.row(0).querySelector<HTMLInputElement>('input')?.checked).toBe(false);
    expect(f.decideExport).toHaveBeenCalledTimes(1);
  } finally { await f.close(); }
});

it.each(['en', 'zh'] as const)('%s explains private relay recipients without offering ordinary member approval', async language => {
  const f = await mount(language);
  try {
    const [turn] = f.data.turns, [outside, member] = f.data.deliveries;
    assert.isDefined(turn); assert.isDefined(outside); assert.isDefined(member);
    assert.isDefined(outside.exportFlowId); assert.isDefined(member.exportFlowId);
    const via = { name: 'Guide', bot: member.bot, memberId: member.memberId, botRevision: 1, presetId: member.presetId };
    expect(f.element.textContent).toContain(f.t('groups.export.batchHint'));
    turn.guestQuestion = { name: 'Scout', bot: outside.bot, via };
    f.data.deliveries = [outside];
    await f.render();
    expect(f.element.textContent).not.toContain(f.t('groups.export.batchHint'));
    expect(button(f.element, f.t('groups.relay.handoffCount', { count: 1 }))).toBeTruthy();
    f.reviewExport.mockResolvedValueOnce({ ok: true, value: { token: 'a'.repeat(64), deliveryRevision: 1,
      flowId: outside.exportFlowId, groupName: f.data.group.name, recipients: [{ bot: via.bot, name: via.name }],
      sourceKind: 'local-tool', content: 'Only for Guide' } });
    await click(button(f.row(0), f.t('groups.relay.reviewHandoff', { sender: via.name })));
    expect(f.row(0).textContent).toContain(f.t('groups.relay.handoffNotice', { sender: via.name }));
    expect(f.element.querySelector('[data-send-always], [data-send-selection-always], [data-review-relay-always]')).toBeNull();
    await click(button(f.row(0), f.t('groups.relay.approveHandoff', { sender: via.name })));
    f.data.deliveries = [member];
    await f.render();
    f.reviewExport.mockResolvedValueOnce({ ok: true, value: { token: 'b'.repeat(64), deliveryRevision: 1,
      flowId: member.exportFlowId, groupName: f.data.group.name, recipients: f.data.members.map(m => ({ bot: m.bot, name: m.bot.botId })),
      sourceKind: 'local-tool', content: 'Report to the group' } });
    await f.preview(1);
    expect(f.element.textContent).not.toContain(f.t('groups.export.batchHint'));
    expect(f.row(1).textContent).toContain(f.t('groups.relay.reportNotice', { guest: 'Scout' }));
    expect(f.row(1).textContent).not.toContain(f.t('groups.export.noticeLocalTool'));
    await f.select(1);
    expect(f.element.querySelector('[data-send-always], [data-send-selection-always], [data-review-relay-always]')).toBeNull();
    expect(f.decideExport).toHaveBeenCalledTimes(1);
  } finally { await f.close(); }
});

async function reviewRelay(f: Awaited<ReturnType<typeof mount>>, step: 0 | 1,
  { stale, sourceKind = 'private-memory' }: { stale?: 'guest' | 'via' | 'reader'; sourceKind?: 'local-tool' | 'private-memory' | 'unknown' } = {}) {
  const [turn] = f.data.turns, [outside, member] = f.data.deliveries;
  assert.isDefined(turn); assert.isDefined(outside); assert.isDefined(member);
  outside.bot = { botId: 'outside', botCreatedAt: 42 };
  outside.memberId = 'guest:outside';
  const guest = { name: 'Scout', bot: outside.bot };
  const via = { name: 'Guide', bot: member.bot };
  turn.guestQuestion = { ...guest, via: { ...via, memberId: member.memberId, botRevision: 1, presetId: member.presetId } };
  turn.orderedMemberIds = [outside.memberId, member.memberId];
  const delivery = step === 0 ? outside : member;
  assert.isDefined(delivery.exportFlowId);
  f.data.deliveries = [delivery];
  await f.render();
  const readers = f.data.members.map(m => ({ bot: m.bot, name: m.id === member.memberId ? via.name : 'Alpha' }));
  const relay = structuredClone({ guest, via, readers });
  if (stale) {
    const wrong = stale === 'reader' ? relay.readers[0] : relay[stale];
    assert.isDefined(wrong);
    wrong.bot.botCreatedAt++;
  }
  const token = 'e'.repeat(64);
  f.reviewExport.mockResolvedValueOnce({ ok: true, value: { token, deliveryRevision: 1,
    flowId: delivery.exportFlowId, groupName: f.data.group.name, recipients: step === 0 ? [via] : readers,
    ...(sourceKind === 'unknown' ? {} : { sourceKind }), content: 'Confidential answer', relay } });
  if (step === 0) await click(button(f.row(0), f.t('groups.relay.reviewHandoff', { sender: via.name })));
  else await f.preview(1);
  return { guest: guest.name, via: via.name, readers: readers.map(row => row.name), token, delivery };
}

it.each(['en', 'zh'] as const)('%s asks before allowing both steps for exactly one relay and lists the full audience', async language => {
  for (const step of [0, 1] as const) {
    const f = await mount(language);
    try {
      const { guest, via, readers, token, delivery } = await reviewRelay(f, step, { sourceKind: step === 0 ? 'private-memory' : 'unknown' });
      const row = f.row(step);
      expect(row.querySelector('[data-send-always], [data-send-selection-always], [data-confirm-relay-always]')).toBeNull();
      const trigger = button(row, f.t('groups.relay.always', { guest, via }));
      await click(trigger);
      const detail = row.querySelector('fieldset');
      expect(detail).toBe(document.activeElement);
      expect(detail?.textContent).toContain(f.t('groups.relay.alwaysScope', { guest, via, group: f.data.group.name }));
      expect(detail?.textContent).toContain(f.t('groups.relay.scopeAll'));
      expect(detail?.querySelector('[data-relay-include-memory]')).toBeNull();
      expect(detail?.textContent).toContain(f.t('groups.relay.alwaysReaders', { members: formatList(readers, f.t('activity.locale')) }));
      expect(detail?.textContent).toContain(f.t('groups.relay.alwaysReset'));
      await click(button(row, f.t('groups.export.policyCancel')));
      expect(document.activeElement).toBe(trigger);
      expect(f.decideExport).not.toHaveBeenCalled();
      await click(trigger);
      await click(button(row, f.t('groups.relay.alwaysConfirm')));
      expect(f.decideExport.mock.calls).toEqual([[{ groupId: f.data.group.id, groupCreatedAt: f.data.group.createdAt }, delivery.id, token, 'relay-always']]);
      expect(row.textContent).toContain(f.t('groups.relay.alwaysSaved'));
      expect(row.textContent).toContain(step === 0 ? f.t('groups.relay.handoffApproved', { sender: via }) : f.t('groups.export.receipt.sent'));
      expect(row.querySelector('[data-review-relay-always], [data-send-one]')).toBeNull();
    } finally { await f.close(); }
  }
});

it.each(['en', 'zh'] as const)('%s limits tool-only relays by default and forgets memory consent on cancel', async language => {
  for (const step of [0, 1] as const) {
    const f = await mount(language);
    try {
      const { guest, via } = await reviewRelay(f, step, { sourceKind: 'local-tool' });
      const row = f.row(step), trigger = button(row, f.t('groups.relay.always', { guest, via }));
      const checkbox = () => {
        const input = row.querySelector<HTMLInputElement>('[data-relay-include-memory]');
        assert.isNotNull(input);
        return input;
      };
      await click(trigger);
      expect(row.textContent).toContain(f.t('groups.relay.scopeTools'));
      expect(row.textContent).toContain(f.t('groups.relay.includeMemory'));
      expect(checkbox().checked).toBe(false);
      await click(checkbox());
      expect(checkbox().checked).toBe(true);
      expect(row.textContent).toContain(f.t('groups.relay.scopeAll'));
      await click(button(row, f.t('groups.export.policyCancel')));
      await click(trigger);
      expect(checkbox().checked).toBe(false);
      if (step === 1) await click(checkbox());
      expect(f.decideExport).not.toHaveBeenCalled();
      await click(button(row, f.t('groups.relay.alwaysConfirm')));
      expect(f.decideExport.mock.calls.map(call => call[3])).toEqual([step === 0 ? 'relay-tools' : 'relay-always']);
      expect(row.textContent).toContain(f.t('groups.relay.alwaysSaved'));
    } finally { await f.close(); }
  }
});

it.each(['guest', 'via', 'reader'] as const)('keeps the single handoff when the persistent relay has a stale %s', async stale => {
  const f = await mount();
  try {
    const { via } = await reviewRelay(f, 0, { stale });
    expect(f.row(0).querySelector('[data-review-relay-always]')).toBeNull();
    await click(button(f.row(0), f.t('groups.relay.approveHandoff', { sender: via })));
    expect(f.decideExport.mock.calls.map(call => call[3])).toEqual([true]);
  } finally { await f.close(); }
});

it('withdraws an open relay confirmation when membership changes', async () => {
  const f = await mount();
  try {
    const { guest, via } = await reviewRelay(f, 1);
    await click(button(f.row(1), f.t('groups.relay.always', { guest, via })));
    f.data.group.membershipRevision++;
    await f.render();
    expect(f.element.querySelector('[data-confirm-relay-always], [data-review-relay-always]')).toBeNull();
    expect(f.decideExport).not.toHaveBeenCalled();
  } finally { await f.close(); }
});

it.each([0, 1] as const)('reports the exact step %i completed on preference failure and never retries it', async step => {
  const f = await mount('zh');
  try {
    const { guest, via } = await reviewRelay(f, step);
    f.decideExport.mockRejectedValueOnce({ code: 'dsh-bot/group-export-preference-failed' });
    await click(button(f.row(step), f.t('groups.relay.always', { guest, via })));
    await click(button(f.row(step), f.t('groups.relay.alwaysConfirm')));
    expect(f.row(step).textContent).toContain(f.t(step === 0 ? 'groups.relay.handoffSaveFailed' : 'groups.relay.reportSaveFailed'));
    expect(f.row(step).textContent).not.toContain(f.t('groups.relay.alwaysSaved'));
    expect(f.row(step).querySelector('button')).toBeNull();
    expect(f.decideExport).toHaveBeenCalledTimes(1);
  } finally { await f.close(); }
});

it('separates a private outside answer for the requesting member from that member’s group report', async () => {
  const f = await mount('zh');
  try {
    const turn = required(f.data.turns[0]), outside = required(f.data.deliveries[0]), member = required(f.data.deliveries[1]);
    const via = { name: 'Alpha', bot: member.bot, memberId: member.memberId, botRevision: 1, presetId: member.presetId };
    turn.guestQuestion = { name: 'Jarvis', bot: outside.bot, via };
    await f.render();
    await click(required(f.element.querySelector<HTMLButtonElement>('[data-review-round="turn:1"]')));
    expect(f.reviewExport.mock.calls.map(call => call[1])).toEqual(['delivery:1', 'delivery:2']);
    expect(f.row(0)).toBeNull();
    await click(required(f.element.querySelector<HTMLButtonElement>('[data-other-replies]')));
    const review = () => click(button(f.row(0), f.t('groups.relay.reviewHandoff', { sender: via.name })));
    await review();
    expect(f.row(0).querySelector('pre')).toBeNull();
    expect(f.row(0).textContent).toContain(f.t('groups.export.receipt.changed'));
    f.reviewExport.mockResolvedValueOnce({ ok: true, value: { token: 'a'.repeat(64), deliveryRevision: 1,
      flowId: required(outside.exportFlowId), groupName: f.data.group.name, recipients: [{ bot: via.bot, name: via.name }], content: 'Only for Alpha' } });
    await review();
    expect(f.row(0).textContent).toContain(f.t('groups.relay.handoffScope', { sender: via.name }));
    expect(f.row(0).textContent).not.toContain(f.t('groups.export.policySettingsHint'));
    await click(button(f.row(0), f.t('groups.relay.approveHandoff', { sender: via.name })));
    expect(f.row(0).textContent).toContain(f.t('groups.relay.handoffApproved', { sender: via.name }));
    expect(f.row(0).querySelector('input')).toBeNull();
    expect(f.row(1).textContent).toContain(f.t('groups.export.scope', { group: f.data.group.name, members: formatList(['alpha', 'beta'], f.t('activity.locale')) }));
    expect(f.row(1).textContent).not.toContain(f.t('groups.relay.handoffScope', { sender: via.name }));
  } finally { await f.close(); }
});

it('auto-previews latest held replies without stealing focus and supports single/batch always-allow and batch reject', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const data = view(), key = { groupId: data.group.id, groupCreatedAt: data.group.createdAt };
  data.turns = [{ id: 'turn:1', group: key, operationId: 'op:1', requestDigest: 'digest',
    inputMessageId: 'question:1', createdAt: 1, updatedAt: 1, revision: 1, schemaVersion: 1,
    membershipRevision: 1, orderedMemberIds: ['member:alpha', 'member:beta'], mode: 'natural', state: 'partial', contextThroughSeq: 1 }];
  data.messages = [{ id: 'question:1', seq: 1, at: 1, text: 'Question 1', turnId: 'turn:1', authorKind: 'user' }];
  data.deliveries = [0, 1].map((index) => ({
    id: `delivery:${index}`, turnId: 'turn:1', revision: 1,
    memberId: index === 0 ? 'member:alpha' : 'member:beta', ordinal: index,
    bot: { botId: index === 0 ? 'alpha' : 'beta', botCreatedAt: bots[index]?.createdAt ?? 1 },
    botRevision: 1, presetId: 'bot-alpha', contextOutputMessageIds: [], contextTruncated: false,
    state: 'failed', reasonCode: 'export-approval-required', exportFlowId: crypto.randomUUID(), stopReason: 'completed',
  }));
  const reviewExport = vi.fn<GroupMethods['reviewExport']>(async (_key, id) => ({ ok: true, value: {
    token: id.padEnd(64, '0'), deliveryRevision: 1, flowId: data.deliveries.find(row => row.id === id)?.exportFlowId ?? crypto.randomUUID(),
    groupName: data.group.name, recipients: data.members.map(member => ({ bot: member.bot, name: member.bot.botId })),
    content: `REPLY ${id}`, sourceKind: id === 'delivery:0' ? 'private-memory' : 'local-tool',
  } }));
  const decideExport = vi.fn<GroupMethods['decideExport']>(async () => ({ ok: true, value: true }));
  const actions = {
    remote: () => ({ reviewExport, decideExport, discardExport: vi.fn(), closeStaleExports: vi.fn() }),
    messageView: () => ({ refresh: vi.fn(async () => {}) }),
    catalog: { refresh: vi.fn(async () => {}) },
  } as unknown as GroupActions;
  const t = ((keyName: keyof typeof en.ui, params?: Record<string, unknown>) =>
    zh.ui[keyName].replace(/\{(\w+)\}/g, (_match, name) => String(params?.[name] ?? `{${name}}`))) as PropsLocale<'dsh-bot'>['t'];
  const element = document.createElement('div'), input = document.createElement('textarea'), root = createRoot(element);
  document.body.append(element, input);
  try {
    input.focus();
    await act(async () => {
      root.render(<GroupExportQueue view={data} bots={[...bots]} actions={{ ...actions }} autoPreviewLatest t={t} />);
      root.render(<GroupExportQueue view={data} bots={[...bots]} actions={{ ...actions }} autoPreviewLatest t={t} />);
    });
    await vi.waitFor(() => expect(element.querySelectorAll('pre')).toHaveLength(2));
    expect(document.activeElement).toBe(input);
    const header = element.querySelector('[data-export-queue-header]');
    expect(header?.querySelector('[data-export-batch-summary]')).toBeNull();
    const toggle = element.querySelector<HTMLButtonElement>('[data-export-queue-toggle]');
    if (!toggle) throw new Error('Missing export queue toggle');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    await click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(element.querySelectorAll('pre')).toHaveLength(0);
    await click(toggle);
    await vi.waitFor(() => expect(element.querySelectorAll('pre')).toHaveLength(2));
    expect(element.textContent).toContain(zh.ui['groups.export.noticeMemory']);
    const sendAlwaysBtn = element.querySelector<HTMLButtonElement>('[data-send-selection-always="2"]');
    if (!sendAlwaysBtn) throw new Error('Missing send-selection-always button');
    await click(sendAlwaysBtn);
    expect(decideExport.mock.calls.map(call => [call[1], call[3]])).toEqual([['delivery:0', 'always'], ['delivery:1', 'always']]);
  } finally { input.remove(); await act(async () => root.unmount()); element.remove(); }

  // Single-item round shows [data-send-always]; batch mode also supports [data-reject-selection].
  const firstDelivery = data.deliveries[0];
  if (!firstDelivery) throw new Error('Missing first delivery');
  data.deliveries = [firstDelivery];
  decideExport.mockClear();
  const singleEl = document.createElement('div'), singleRoot = createRoot(singleEl);
  document.body.append(singleEl);
  try {
    await act(async () => singleRoot.render(<GroupExportQueue view={data} bots={bots} actions={actions} autoPreviewLatest t={t} />));
    await vi.waitFor(() => expect(singleEl.querySelectorAll('pre')).toHaveLength(1));
    const singleAlwaysBtn = singleEl.querySelector<HTMLButtonElement>('[data-send-always]');
    if (!singleAlwaysBtn) throw new Error('Missing send-always button');
    await click(singleAlwaysBtn);
    expect(decideExport).toHaveBeenCalledWith(key, 'delivery:0', 'delivery:0'.padEnd(64, '0'), 'always');
  } finally { await act(async () => singleRoot.unmount()); singleEl.remove(); }

  const batchEl = document.createElement('div'), batchRoot = createRoot(batchEl);
  document.body.append(batchEl);
  data.deliveries = [0, 1].map((index) => ({
    id: `delivery:${index + 10}`, turnId: 'turn:1', revision: 1,
    memberId: index === 0 ? 'member:alpha' : 'member:beta', ordinal: index,
    bot: { botId: index === 0 ? 'alpha' : 'beta', botCreatedAt: bots[index]?.createdAt ?? 1 },
    botRevision: 1, presetId: 'bot-alpha', contextOutputMessageIds: [], contextTruncated: false,
    state: 'failed', reasonCode: 'export-approval-required', exportFlowId: crypto.randomUUID(), stopReason: 'completed',
  }));
  decideExport.mockClear();
  try {
    await act(async () => batchRoot.render(<GroupExportQueue view={data} bots={bots} actions={actions} autoPreviewLatest t={t} />));
    await vi.waitFor(() => expect(batchEl.querySelectorAll('pre')).toHaveLength(2));
    const rejectBtn = batchEl.querySelector<HTMLButtonElement>('[data-reject-selection="2"]');
    if (!rejectBtn) throw new Error('Missing reject-selection button');
    await click(rejectBtn);
    expect(decideExport.mock.calls.map(call => [call[1], call[3]])).toEqual([['delivery:10', false], ['delivery:11', false]]);
  } finally { await act(async () => batchRoot.unmount()); batchEl.remove(); }
});

it.each(['en', 'zh'] as const)('%s revokes only the selected relay with exact Bot generations and snapshot revisions', async language => {
  const f = await mount(language);
  try {
    const [member] = f.data.members, [source] = bots;
    assert.isDefined(member); assert.isDefined(source);
    const { group } = f.data;
    const guest = { botId: 'outside', botCreatedAt: 42 }, via = member.bot;
    const enabled = [via], approved = [
      { guest: { botId: 'other', botCreatedAt: 72 }, via },
      { guest, via, toolsOnly: true as const },
    ];
    const getExportApprovalSettings = vi.fn<GroupMethods['getExportApprovalSettings']>(async () => ({
      ok: true, value: {
        groupRevision: 7, membershipRevision: 3, canEnable: true, eligibleBots: enabled, enabledBots: enabled,
        readers: f.data.members.map(m => ({ bot: m.bot, name: m.bot.botId })), relayApprovals: approved,
      },
    }));
    const revokeRelayApproval = vi.fn<GroupMethods['revokeRelayApproval']>(async () => {
      approved.pop();
      return { ok: true, value: { ...group, revision: 8 } };
    });
    const setExportApproval = vi.fn<GroupMethods['setExportApproval']>();
    const actions = {
      remote: () => ({ getExportApprovalSettings, revokeRelayApproval, setExportApproval }),
      catalog: { refresh: f.refresh }, messageView: () => ({ refresh: f.refresh }),
    } as unknown as GroupActions;
    const roster = [{ ...source, id: guest.botId, createdAt: guest.botCreatedAt, name: 'Scout' }, { ...source, name: 'Guide' }];
    await act(async () => f.root.render(<GroupExportSettings group={group} bots={roster} actions={actions} onSaved={f.refresh} t={f.t} />));
    const row = f.element.querySelector('[data-relay-approval][data-relay-guest="outside"][data-relay-via="alpha"]');
    assert.isNotNull(row);
    const names = { guest: 'Scout', via: 'Guide' };
    expect(row.textContent).toContain(f.t('groups.relay.always', names));
    expect(row.querySelector('[data-relay-scope="tools"]')?.textContent).toBe(f.t('groups.relay.scopeTools'));
    await click(button(row, f.t('groups.relay.revokeLabel', names)));
    expect(revokeRelayApproval.mock.calls).toEqual([[{ groupId: group.id, groupCreatedAt: group.createdAt }, guest, via, 7, 3]]);
    expect(setExportApproval).not.toHaveBeenCalled();
    expect(getExportApprovalSettings).toHaveBeenCalledTimes(2);
    expect(f.element.querySelector('[data-relay-guest="outside"]')).toBeNull();
    expect(f.element.querySelector('[data-relay-guest="other"] [data-relay-scope="all"]')?.textContent).toBe(f.t('groups.relay.scopeLegacy'));
    expect(f.element.querySelector('[data-export-policy-bot="alpha"]')?.textContent).toContain(f.t('groups.export.enabled'));
  } finally { await f.close(); }
});

it('GroupExportSettings enables all remaining members sequentially with a single click', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const data = view();
  let rev = data.group.revision;
  const setExportApproval = vi.fn<GroupMethods['setExportApproval']>(async (_key, _bot, _enabled, expectedRevision) => {
    rev = expectedRevision + 1;
    return { ok: true, value: { ...data.group, revision: rev } };
  });
  const getExportApprovalSettings = vi.fn<GroupMethods['getExportApprovalSettings']>(async () => ({
    ok: true,
    value: {
      groupRevision: rev,
      membershipRevision: 1,
      readers: data.members.map(m => ({ bot: m.bot, name: m.bot.botId })),
      eligibleBots: data.members.map(m => m.bot),
      enabledBots: [],
      canEnable: true,
    },
  }));
  const actions = {
    remote: () => ({ getExportApprovalSettings, setExportApproval }),
    catalog: { refresh: vi.fn(async () => {}) },
    messageView: () => ({ refresh: vi.fn(async () => {}) }),
  } as unknown as GroupActions;
  const t = ((keyName: keyof typeof en.ui, params?: Record<string, unknown>) =>
    en.ui[keyName].replace(/\{(\w+)\}/g, (_match, name) => String(params?.[name] ?? `{${name}}`))) as PropsLocale<'dsh-bot'>['t'];
  const el = document.createElement('div'), root = createRoot(el);
  document.body.append(el);
  try {
    await act(async () => root.render(<GroupExportSettings group={data.group} actions={actions} bots={bots} onSaved={async () => {}} t={t} />));
    const enableAllBtn = el.querySelector<HTMLButtonElement>('[data-export-policy-enable-all]');
    if (!enableAllBtn) throw new Error('Missing enable-all button');
    await click(enableAllBtn);
    expect(setExportApproval.mock.calls.map(c => [c[1].botId, c[2], c[3], c[4]])).toEqual([
      ['alpha', true, 1, 1],
      ['beta', true, 2, 1],
    ]);
  } finally { await act(async () => root.unmount()); el.remove(); }
});

it.each(['zh', 'en'] as const)('%s confirms cross-round discard, preserves new arrivals and never sends', async language => {
  const f = await mount(language);
  try {
    await click(button(f.row(1), f.t('groups.export.close')));
    const start = () => click(button(f.element, f.t('groups.export.clearPending', { count: 6 })));
    await start();
    expect(f.element.textContent).toContain(f.t('groups.export.clearPrompt', { count: 6 }));
    await click(button(f.element, f.t('groups.export.policyCancel')));
    expect(f.discardExport).not.toHaveBeenCalled();
    await start();
    const first = f.data.deliveries[0];
    assert.isDefined(first);
    f.data.deliveries.push({ ...first, id: 'new', exportFlowId: crypto.randomUUID() });
    f.discardExport.mockImplementation(async (_key, id) => {
      f.data.deliveries = f.data.deliveries.map(d => d.id === id ?
        { ...d, revision: 2, reasonCode: 'export-rejected', exportFlowId: undefined } : d);
      return { ok: true, value: true };
    });
    await f.render();
    const confirm = button(f.element, f.t('groups.export.confirmClear'));
    await act(async () => { confirm.click(); confirm.click(); });
    await f.render();
    expect(f.discardExport.mock.calls.map(c => c[1])).toEqual(Array.from({ length: 6 }, (_, n) => `delivery:${n}`));
    expect(f.element.textContent).toContain(f.t('groups.export.queueCount', { count: 1 }));
    await click(button(f.element, f.t('groups.export.clearPending', { count: 1 })));
    await click(button(f.element, f.t('groups.export.confirmClear')));
    await f.render();
    expect(f.element.querySelector('[data-group-export-queue]')).toBeNull();
    expect(f.decideExport).not.toHaveBeenCalled();
    expect(f.reviewExport).not.toHaveBeenCalled();
  } finally { await f.close(); }
});

it('skips changed revisions and retains failed items during bulk discard', async () => {
  const f = await mount();
  try {
    await click(button(f.element, f.t('groups.export.clearPending', { count: 6 })));
    f.data.deliveries = f.data.deliveries.map((d, index) => index ? d : { ...d, revision: 2 });
    f.discardExport.mockRejectedValueOnce(new Error('offline'));
    await f.render();
    await click(button(f.element, f.t('groups.export.confirmClear')));
    expect(f.discardExport).toHaveBeenCalledTimes(5);
    expect(f.discardExport.mock.calls.some(c => c[1] === 'delivery:0')).toBe(false);
    expect(f.element.textContent).toContain(f.t('groups.export.clearIncomplete', { count: 2 }));
    expect(f.decideExport).not.toHaveBeenCalled();
  } finally { await f.close(); }
});

it('removes cancelled legacy entries even after an uncertain receipt without sending again', async () => {
  const f = await mount();
  try {
    f.discardExport.mockRejectedValueOnce({ code: 'dsh-bot/recovery-needed' });
    await click(button(f.row(0), f.t('groups.export.reject')));
    expect(f.row(0).textContent).toContain(f.t('groups.export.receipt.uncertain'));
    f.data.deliveries = f.data.deliveries.map(d => ({ ...d, reasonCode: 'export-closed', exportFlowId: undefined }));
    await f.render();
    expect(f.element.querySelector('[data-group-export-queue]')).toBeNull();
    expect(f.discardExport).toHaveBeenCalledOnce();
    expect(f.decideExport).not.toHaveBeenCalled();
  } finally { await f.close(); }
});
