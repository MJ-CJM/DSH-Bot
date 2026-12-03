// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import en from '../../locale/en.json';
import zh from '../../locale/zh.json';
import { BuiltinPicker, freeBuiltinId } from '../../src/client/pages/BuiltinPicker.js';
import type { BotRecord, InstallBuiltin } from '../../src/shared/schema.js';
import { bot, click } from './helpers.js';

// Review 2026-12-02 follow-up: an upgraded roster (legacy 通用助手 / 研究员) keeps its Bots and gets
// a clear card that adds the missing default teammates in one step.
function makeT(language: 'en' | 'zh'): PropsLocale<'dsh-bot'>['t'] {
  const dict: Record<string, string> = language === 'zh' ? zh.ui : en.ui;
  return ((key: string, params?: Record<string, unknown>) => {
    const template = dict[key];
    if (template === undefined) throw new Error(`Missing locale key: ${key}`);
    return template.replace(/\{(\w+)\}/g, (_m, name: string) => String(params?.[name] ?? `{${name}}`));
  }) as PropsLocale<'dsh-bot'>['t'];
}

const cleanups: Array<() => Promise<void>> = [];
beforeEach(() => {
  // The test DOM has no origin-backed storage; give the card an in-memory one.
  const values = new Map<string, string>();
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); },
      removeItem: (key: string) => { values.delete(key); },
    },
  });
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function mount(bots: BotRecord[], install: (input: InstallBuiltin) => Promise<void>, language: 'en' | 'zh' = 'zh') {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const render = (next: BotRecord[]) => act(async () => root.render(<BuiltinPicker bots={next} install={install} t={makeT(language)} />));
  await render(bots);
  cleanups.push(async () => { await act(async () => root.unmount()); container.remove(); });
  return { container, render };
}

const legacy = [bot({ id: 'assistant', name: '通用助手' }), bot({ id: 'researcher', name: '研究员' })];

describe('default teammates card', () => {
  it('explains the missing teammates and adds all of them with free IDs in the UI language', async () => {
    const install = vi.fn(async (_input: InstallBuiltin) => {});
    const app = await mount(legacy, install);
    const card = app.container.querySelector('[data-default-team-card]') as HTMLElement;
    expect(card.textContent).toContain(zh.ui['builtin.cardTitle']);
    expect(card.textContent).toContain(zh.ui['builtin.cardBody'].replace('{count}', '3'));
    expect([...card.querySelectorAll('[data-default-team-role]')].map(row => row.getAttribute('data-default-team-role'))).toEqual(['chief', 'sidekick', 'tally']);
    // No raw ID field or language switch in the main flow.
    expect(card.querySelector('input:not([type="checkbox"])')).toBeNull();

    await click(card.querySelector('[data-default-team-add-all]') as HTMLElement);
    expect(install.mock.calls.map(([input]) => input)).toEqual([
      { role: 'chief', id: 'chief', language: 'zh' },
      { role: 'sidekick', id: 'sidekick', language: 'zh' },
      { role: 'tally', id: 'tally', language: 'zh' },
    ]);
    expect(app.container.querySelector('[data-default-team-added]')?.textContent).toContain('总管 Bot');

    // Once the catalog includes all three roles, only the confirmation remains.
    await app.render([...legacy,
      { ...bot({ id: 'chief', name: '总管 Bot' }), builtinRole: 'chief' as const },
      { ...bot({ id: 'sidekick', name: '杂活哥' }), builtinRole: 'sidekick' as const },
      { ...bot({ id: 'tally', name: '额度管家' }), builtinRole: 'tally' as const }]);
    expect(app.container.querySelector('[data-default-team-card]')).toBeNull();
    expect(app.container.querySelector('[data-default-team-added]')).not.toBeNull();
  });

  it('reports partial failures and lets an existing Bot take a role explicitly', async () => {
    const install = vi.fn(async (input: InstallBuiltin) => {
      if (input.role === 'tally' && !input.existing) throw new Error('conflict');
    });
    const app = await mount(legacy, install, 'en');
    await click(app.container.querySelector('[data-default-team-add-all]') as HTMLElement);
    expect(app.container.querySelector('[data-default-team-failed]')?.textContent).toContain('Tally');

    const select = app.container.querySelector('[data-default-team-assign-bot]') as HTMLSelectElement;
    await act(async () => {
      select.value = 'assistant';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const submit = app.container.querySelector('[data-default-team-assign-submit]') as HTMLButtonElement;
    expect(submit.textContent).toBe(en.ui['builtin.assignSubmit'].replace('{bot}', '通用助手').replace('{role}', 'Chief'));
    await click(submit);
    expect(install).toHaveBeenLastCalledWith(expect.objectContaining({
      role: 'chief', id: 'assistant', existing: expect.objectContaining({ usePersona: false }),
    }));
  });

  it('collapses into a reminder that survives a remount', async () => {
    const install = vi.fn(async () => {});
    const first = await mount(legacy, install);
    await click(first.container.querySelector('[data-default-team-later]') as HTMLElement);
    expect(first.container.querySelector('[data-default-team-card]')).toBeNull();
    expect(first.container.querySelector('[data-default-team-collapsed]')?.textContent).toContain('3');
    const second = await mount(legacy, install);
    expect(second.container.querySelector('[data-default-team-collapsed]')).not.toBeNull();
  });

  it('picks the seeded ID when free and avoids every taken one', () => {
    expect(freeBuiltinId('chief', new Set())).toBe('assistant');
    expect(freeBuiltinId('chief', new Set(['assistant']))).toBe('chief');
    expect(freeBuiltinId('tally', new Set(['tally', 'tally-team']))).toBe('tally-2');
  });
});
