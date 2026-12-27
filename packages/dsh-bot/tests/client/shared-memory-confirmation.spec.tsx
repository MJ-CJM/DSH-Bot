// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { SharedMemoryPanel, type SharedMemoryBinding } from '../../src/client/components/SharedMemoryPanel.js';
import en from '../../locale/en.json';

it.each(['private', 'shared'] as const)('invalidates stale previews and confirms the reviewed version for %s', async scope => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const id = crypto.randomUUID(), first = crypto.randomUUID(), second = crypto.randomUUID();
  const owner = { botId: 'alpha', botCreatedAt: 1 };
  const page = (versionId: string, revision: number) => ({ loaded: true, revision, total: 1, input: { scope: 'private', view: 'facts' },
    rows: [{ version: { memoryId: id, versionId, scope: 'private', provenance: { bot: owner }, recordedAt: 1, trust: 'candidate',
      labels: { readers: [owner] }, sourceRefs: [] }, state: scope === 'private' ? 'proposed' : 'active',
      payload: { content: `Test entry ${revision}`, legacy: { tags: ['check this tag'], pinned: true },
        valid: { from: null, to: null, basis: 'unknown' } } }] });
  let state = page(first, 1);
  const listeners = new Set<() => void>();
  const confirm = vi.fn(async () => ({ ok: true, value: id }));
  const binding = { catalog: { select() {}, getSnapshot: () => state,
    subscribe(listener: () => void) { listeners.add(listener); return () => listeners.delete(listener); } },
    refresh: vi.fn(async () => {}), remote: () => ({ confirm, autoShareStatus: async () => ({ ok: false }),
      cleanupStatuses: async () => ({ ok: true, value: [] }) }) } as unknown as SharedMemoryBinding;
  const t = ((key: keyof typeof en.ui) => en.ui[key]) as PropsLocale<'dsh-bot'>['t'];
  const host = document.createElement('main'), root = createRoot(host);
  const action = (key: keyof typeof en.ui) => [...host.querySelectorAll('button')].find(b => b.textContent === t(key));
  const click = (key: keyof typeof en.ui) => act(async () => {
    const button = action(key);
    if (!button) throw new Error(`Missing button ${key}`);
    button.click();
  });
  try {
    await act(async () => root.render(<SharedMemoryPanel binding={binding} botId="alpha" scope="private" t={t} />));
    const review = scope === 'private' ? 'shared.reviewPrivate' : 'shared.publish';
    if (scope === 'shared') expect(action('shared.reviewPrivate')).toBeUndefined();
    await click(review);
    expect(host.querySelector('fieldset')?.textContent).toContain('Test entry 1');
    expect(host.querySelector('fieldset')?.textContent?.includes('check this tag')).toBe(scope === 'private');
    expect(host.querySelector('fieldset')?.textContent?.includes(t('memory.pinned'))).toBe(scope === 'private');
    expect(host.querySelector('fieldset')?.textContent).toContain(t(scope === 'private' ? 'shared.privateNotice' : 'shared.confirmNotice'));
    await act(async () => { state = page(second, 2); for (const listener of listeners) listener(); });
    expect(host.querySelector('fieldset')).toBeNull();
    expect(host.textContent).toContain(t('shared.previewChanged'));
    expect(confirm).not.toHaveBeenCalled();
    await click(review);
    expect(host.querySelector('fieldset')?.textContent).toContain('Test entry 2');
    await click(scope === 'private' ? 'shared.acceptPrivate' : 'shared.confirm');
    expect(confirm).toHaveBeenCalledExactlyOnceWith({ id, versionId: second, expectedRevision: 2, botId: 'alpha', scope });
  } finally { await act(async () => root.unmount()); }
});

it('only offers private assignment and search for unassigned legacy items', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const id = crypto.randomUUID(), versionId = crypto.randomUUID();
  const item = { version: { memoryId: id, versionId, scope: 'private', provenance: { bot: { botId: 'former', botCreatedAt: 1 } },
    recordedAt: 1, trust: 'candidate', labels: { readers: [] }, sourceRefs: [] }, state: 'proposed',
    payload: { content: 'Unassigned legacy note', valid: { from: null, to: null, basis: 'unknown' } } };
  const state = { loaded: true, input: { scope: 'quarantine', view: 'all' }, revision: 3, rows: [item], total: 1 };
  const confirm = vi.fn(async () => ({ ok: true })), autoShareStatus = vi.fn();
  const binding = { catalog: { select: vi.fn(), getSnapshot: () => state, subscribe: () => () => {} },
    refresh: vi.fn(), remote: () => ({ confirm, autoShareStatus, cleanupStatuses: async () => ({ ok: true, value: [] }) }) } as unknown as SharedMemoryBinding;
  const t = ((key: keyof typeof en.ui) => en.ui[key]) as PropsLocale<'dsh-bot'>['t'];
  const host = document.createElement('main'), root = createRoot(host);
  try {
    await act(async () => root.render(<SharedMemoryPanel binding={binding} botId="alpha" scope="quarantine" t={t} />));
    expect(host.querySelector('input[type=search]')).not.toBeNull();
    expect(host.querySelector('[role=tabpanel]')).toBeNull();
    expect(autoShareStatus).not.toHaveBeenCalled();
    const buttons = Array.from(host.querySelectorAll<HTMLButtonElement>('li button'));
    expect(buttons.map(b => b.textContent)).toEqual([t('shared.assign')]);
    await act(async () => buttons[0]?.click());
    expect(confirm).not.toHaveBeenCalled();
    await act(async () => host.querySelector<HTMLButtonElement>('fieldset button')?.click());
    expect(confirm).toHaveBeenCalledExactlyOnceWith({ id, versionId, botId: 'alpha', scope: 'private', expectedRevision: 3 });
  } finally { await act(async () => root.unmount()); }
});
