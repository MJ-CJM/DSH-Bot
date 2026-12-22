// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { BotSkills } from '../../src/client/components/BotSkills.js';
import type { ModelActions } from '../../src/client/model-catalog-state.js';
import en from '../../locale/en.json';

const t = ((key: keyof typeof en.ui) => en.ui[key]) as PropsLocale<'dsh-bot'>['t'];
const bot = { id: 'alpha', createdAt: 1 };
it('reads only the selected skill, ignores a late response and renders text without executing markup', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const el = document.createElement('div'), root = createRoot(el);
  let finish: (value: string) => void = () => { throw new Error('Missing test resolver'); };
  const first = new Promise<string>(resolve => { finish = resolve; });
  const ownedSkills = vi.fn(async () => ({ items: [{ name: 'first' }, { name: 'next' }], readOnly: true }));
  const previewSkill = vi.fn(async (_bot: unknown, name: string) => name === 'first' ? first : '<img src="remote">');
  const actions = { ownedSkills, previewSkill } as unknown as ModelActions;
  try {
    await act(async () => root.render(<BotSkills bot={bot} actions={actions} t={t} />));
    expect(ownedSkills).toHaveBeenCalledWith(bot);
    expect(previewSkill).not.toHaveBeenCalled();
    for (const name of ['first', 'next']) {
      await act(async () => el.querySelector<HTMLButtonElement>(`[data-bot-skill="${name}"]`)?.click());
    }
    await act(async () => finish('stale text'));
    expect(el.querySelector('pre')?.textContent).toBe('<img src="remote">');
    expect(el.querySelector('img')).toBeNull();
    expect(el.textContent).not.toContain('stale text');
    await act(async () => el.querySelector<HTMLButtonElement>('button')?.click());
    expect(el.querySelector('pre')).toBeNull();
  } finally { await act(async () => root.unmount()); }
});

it('distinguishes a failed listing from a verified empty catalog and retries', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const el = document.createElement('div'), root = createRoot(el);
  const ownedSkills = vi.fn().mockRejectedValueOnce(new Error('private error')).mockResolvedValue({ items: [], readOnly: true });
  const actions = { ownedSkills } as unknown as ModelActions;
  try {
    await act(async () => root.render(<BotSkills bot={bot} actions={actions} t={t} />));
    expect(el.querySelector('[role=alert]')?.textContent).toBe(t('detail.skillError'));
    expect(el.querySelector('[data-skill-count]')).toBeNull();
    await act(async () => el.querySelector<HTMLButtonElement>('button')?.click());
    expect(el.querySelector('[data-skill-count]')?.textContent).toBe('0');
    expect(el.textContent).toContain(t('detail.skillPrivateEmpty'));
  } finally { await act(async () => root.unmount()); }
});
