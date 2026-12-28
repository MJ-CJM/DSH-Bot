// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client';
import type { BotsPageInjected } from '../../src/client/pages/bots-page-types.js';
import { BotComposerIdentity } from '../../src/client/components/BotComposerIdentity.js';
import { FirstChatHint, type FirstChatActions } from '../../src/client/components/FirstChatHint.js';
import type { SessionBotBadgeProps } from '../../src/client/components/SessionBotBadge.js';
import { SessionBotLeading } from '../../src/client/components/SessionBotLeading.js';
import { GroupAvatar } from '../../src/client/components/GroupAvatar.js';
import { onboardingNoticeDefinition } from '../../src/client/onboarding-notice.js';
import type { OnboardingStatus } from '../../src/shared/onboarding.js';
import { bot, button, click, field, fill, submit, mountClient } from './helpers.js';
import { openProfile } from './bot-ui-helpers.js';
import en from '../../locale/en.json';
import zh from '../../locale/zh.json';
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const disposers: Array<() => Promise<void>> = [];
afterEach(async () => { for (const dispose of disposers.splice(0).reverse()) await dispose(); vi.useRealTimers(); });
async function surface() {
  const container = document.createElement('div'); document.body.append(container);
  const root: Root = createRoot(container);
  disposers.push(async () => { await act(async () => root.unmount()); container.remove(); });
  return { container, root };
}
const operationId = '00000000-0000-4000-8000-000000000001';
const sessionId = 'first-chat' as SessionBotBadgeProps['sessionId'];
const record = bot({ id: 'new-bot', name: 'Migration helper', avatar: '🐙' });
const defaultCatalogEntry = { bot: record,
  status: { id: record.id, mainSessionId: sessionId, presetId: 'preset', preset: { state: 'ok' as const } } };
const catalog = { loaded: true, loading: false, pollIntervalMs: 5000, entries: [defaultCatalogEntry] };
const emptyActivity = { loaded: true, loading: false, pollIntervalMs: 5000, sessions: [], bots: [] };
function props(language: 'en' | 'zh' = 'en', selectedBot = record): SessionBotBadgeProps {
  return { sessionId, useCatalog: (selector: Parameters<SessionBotBadgeProps['useCatalog']>[0]) => selector({ ...catalog, entries: [{ ...defaultCatalogEntry, bot: selectedBot }] }), useActivity: (selector: Parameters<SessionBotBadgeProps['useActivity']>[0]) => selector(emptyActivity),
    t: (key: keyof typeof en.ui, params?: Record<string, unknown>) => (language === 'en' ? en.ui : zh.ui)[key]
      .replace(/\{(\w+)\}/g, (token, name) => String(params?.[name] ?? token)),
    onMarkRead: vi.fn(), onOpenBot: vi.fn() } as unknown as SessionBotBadgeProps;
}
it('explains an exhausted greeting budget without inviting a duplicate model call', async () => {
  const { root, container } = await surface();
  await act(async () => root.render(<FirstChatHint {...props('zh')} onOnboardingStatus={async () => ({
    botId: record.id, operationId, sessionId, state: 'failed', reason: 'welcome-output-limit', retryable: false,
  })} onRetryOnboarding={vi.fn()} />));
  expect(container.textContent).toContain(zh.ui['onboarding.outputLimit']);
  expect(container.querySelector('button')).toBeNull();
});
it.each([
  ['quota-exhausted', 'onboarding.quotaExhausted'],
  ['rate-limited', 'onboarding.rateLimited'],
  ['auth-failed', 'onboarding.authFailed'],
  ['model-request-failed', 'onboarding.modelFailed'],
] as const)('renders actionable onboarding failure hint and manual retry for %s in en and zh', async (reason, key) => {
  for (const language of ['en', 'zh'] as const) {
    const { root, container } = await surface();
    const ui = (language === 'en' ? en : zh).ui;
    let state: OnboardingStatus = { botId: record.id, operationId, sessionId, state: 'failed', reason, retryable: true };
    const read = vi.fn(async () => state);
    const retry = vi.fn(async () => { state = { ...state, state: 'submitted', reason: undefined, retryable: false }; return state; });
    await act(async () => root.render(<FirstChatHint {...props(language)} onOnboardingStatus={read} onRetryOnboarding={retry} />));
    expect(container.textContent).toContain(ui[key]);
    expect(container.querySelector('[data-bot-first-chat]')?.getAttribute('data-onboarding-reason')).toBe(reason);
    const btn = container.querySelector('button');
    expect(btn?.textContent).toBe(ui['onboarding.retry']);
    expect(retry).not.toHaveBeenCalled();
    await act(async () => btn?.click());
    expect(retry).toHaveBeenCalledExactlyOnceWith({ botId: record.id, operationId, sessionId });
    expect(container.querySelector('button')).toBeNull();
  }
});
it.each(['quota-exhausted', 'auth-failed', 'rate-limited'] as const)(
  'stops polling and never auto-triggers manual recovery for failed onboarding (%s)',
  async (reason) => {
    vi.useFakeTimers();
    const { root, container } = await surface();
    const read = vi.fn(async (): Promise<OnboardingStatus> => ({
      botId: record.id, operationId, sessionId, state: 'failed', reason, retryable: true,
    }));
    const retry = vi.fn(async (): Promise<OnboardingStatus> => ({
      botId: record.id, operationId, sessionId, state: 'submitted', retryable: false,
    }));
    await act(async () => root.render(<FirstChatHint {...props('zh')} onOnboardingStatus={read} onRetryOnboarding={retry} />));
    expect(read).toHaveBeenCalledTimes(1);
    expect(retry).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(read).toHaveBeenCalledTimes(1);
    expect(retry).not.toHaveBeenCalled();
    expect(container.querySelector('button')?.textContent).toBe(zh.ui['onboarding.retry']);
  },
);
it('keeps the direct greeting request compatible after successful native navigation', async () => {
  const app = await mountClient(); disposers.push(app.dispose);
  const page = app.main.inject?.() as unknown as BotsPageInjected;
  await act(async () => { await page.onCreateForChat?.({ id: 'new-bot', name: 'Migration helper' }, operationId, 'zh'); });
  expect(app.remote.methods.create).not.toHaveBeenCalled();
  expect(app.remote.methods.createForChat).toHaveBeenCalledExactlyOnceWith({ operationId, language: 'zh', bot: { id: 'new-bot', name: 'Migration helper' } });
  app.openSession.mockImplementationOnce(() => { throw new Error('navigation failed'); });
  await expect(page.onStartCreated?.('new-bot', operationId)).rejects.toThrow('navigation failed');
  expect(app.remote.methods.startOnboarding).not.toHaveBeenCalled();
  app.remote.methods.startOnboarding.mockRejectedValueOnce(new Error('no model'));
  // Native navigation may synchronously unmount the creation page and abort
  // its waiter. A successful open still binds this one creation operation.
  const navigation = new AbortController();
  app.openSession.mockImplementationOnce(() => navigation.abort());
  await act(async () => { await page.onStartCreated?.('new-bot', operationId, navigation.signal); });
  expect(app.openSession).toHaveBeenCalledTimes(2);
  expect(app.remote.methods.createForChat).toHaveBeenCalledTimes(1);
  expect(app.remote.methods.startOnboarding).toHaveBeenCalledExactlyOnceWith({ botId: 'new-bot', operationId, sessionId: 'test-created-session' });
  await act(async () => { await page.onStart('new-bot'); });
  expect(app.remote.methods.startOnboarding).toHaveBeenCalledTimes(1);
});
it.each([true, false])('refreshes a stale native preset and opens the confirmed Bot main (listed: %s)', async listed => {
  const app = await mountClient([record]); disposers.push(app.dispose);
  const id = 'test-created-session' as Parameters<ISessions['refreshProjections']>[0];
  const load = async () => app.setSessions({ ids: [id], byId: { [id]: { id, displayTitle: 'Migration helper', blank: true,
    updatedAt: 1, running: false, retainedBy: {}, projectionValues: { agentPreset: 'standard' } } } });
  const sessions = app.ctx.sessions as unknown as ISessions;
  const refreshList = vi.mocked(sessions.refresh).mockImplementation(load);
  const refresh = vi.mocked(sessions.refreshProjections).mockImplementation(async () => {
    expect(sessions.list.getSnapshot().byId[id]).toBeDefined();
  });
  if (listed) await load();
  const page = app.main.inject?.() as unknown as BotsPageInjected;
  if (!listed) {
    app.remote.data.statuses = [{ id: record.id, presetId: 'bot-new-bot', preset: { state: 'ok' },
      boundMainSessionId: id, mainSessionState: 'unavailable' }];
    await act(async () => page.onRefresh());
  }
  await act(async () => page.onStartExact?.(record));
  expect(app.remote.methods.openConversationExact).toHaveBeenCalledExactlyOnceWith({ botId: record.id, botCreatedAt: record.createdAt });
  expect(refresh).toHaveBeenCalledExactlyOnceWith(id);
  if (listed) expect(refreshList).not.toHaveBeenCalled();
  else expect(refreshList).toHaveBeenCalledBefore(refresh);
  expect(refresh).toHaveBeenCalledBefore(app.openSession);
  expect(app.openSession).toHaveBeenCalledExactlyOnceWith(id);
  expect(app.remote.methods.startOnboarding).not.toHaveBeenCalled();
});
it.each(['en', 'zh'] as const)('keeps a readable failure fallback and only offers the Host-approved retry in %s', async language => {
  const { root, container } = await surface();
  let state: OnboardingStatus = { botId: record.id, operationId, sessionId, state: 'failed', retryable: true };
  const read = vi.fn(async () => state); const retry = vi.fn(async () => { state = { ...state, state: 'submitted', retryable: false }; return state; });
  await act(async () => root.render(<FirstChatHint {...props(language)} onOnboardingStatus={read} onRetryOnboarding={retry} />));
  expect(container.textContent).toContain((language === 'en' ? en.ui : zh.ui)['onboarding.failed']);
  expect(container.querySelector('textarea, input')).toBeNull();
  await act(async () => container.querySelector('button')?.click());
  expect(retry).toHaveBeenCalledExactlyOnceWith({ botId: record.id, operationId, sessionId });
  expect(container.querySelector('button')).toBeNull();
});
it.each(['en', 'zh'] as const)('introduces each built-in role and gives one example in %s', async language => {
  const { root, container } = await surface();
  const ui = (language === 'zh' ? zh : en).ui;
  for (const role of ['chief', 'sidekick', 'tally'] as const) {
    await act(async () => root.render(<FirstChatHint {...props(language, { ...record, builtinRole: role })} />));
    const note = container.querySelector('[role="note"]');
    const example = ui[`builtin.${role}.example`];
    expect(note?.textContent).toContain(ui[`builtin.${role}.firstChat`]);
    expect(note?.textContent?.split(example)).toHaveLength(2);
    const draft = vi.fn(() => true);
    await act(async () => root.render(<FirstChatHint {...props(language, { ...record, builtinRole: role })} onDraftExample={draft} />));
    const action = button(container, ui['chat.draftExample']);
    expect(document.getElementById(action.getAttribute('aria-describedby') ?? '')?.textContent).toBe(example);
    await click(action);
    expect(draft).toHaveBeenCalledExactlyOnceWith(sessionId, { id: record.id, createdAt: record.createdAt }, example);
  }
  await act(async () => root.render(<FirstChatHint {...props(language, { ...record, name: 'Tally' })} />));
  expect(container.querySelector('[role="note"]')?.textContent).toBe(ui['chat.firstMessage']);
});
it('shows a template example just once, including when the native composer already has a draft', async () => {
  const { root, container } = await surface();
  const example = 'Keep my draft';
  const draft = vi.fn(() => false);
  const data = { ...record, builtinRole: 'chief' as const, starterPrompt: example };
  await act(async () => root.render(<FirstChatHint {...props('en', data)} onDraftExample={draft} />));
  await click(button(container, en.ui['chat.draftExample']));
  expect(container.textContent?.split(example)).toHaveLength(2);
  expect(container.textContent).not.toContain(en.ui['builtin.chief.example']);
  expect(container.querySelector('[role="status"]')?.textContent).toBe(en.ui['chat.exampleBlocked']);
  expect(draft).toHaveBeenCalledExactlyOnceWith(sessionId, { id: record.id, createdAt: record.createdAt }, example);
});

it('never exposes a blind retry for uncertain delivery and releases pending status polling on unmount', async () => {
  vi.useFakeTimers();
  const { root, container } = await surface();
  let state: OnboardingStatus = { botId: record.id, operationId, sessionId, state: 'pending', retryable: false };
  const read = vi.fn(async () => state);
  await act(async () => root.render(<FirstChatHint {...props()} onOnboardingStatus={read} onRetryOnboarding={vi.fn()} />));
  expect(vi.getTimerCount()).toBe(1);
  state = { ...state, state: 'uncertain', retryable: true };
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(container.querySelector('button')).toBeNull();
  expect(container.textContent).toBe(en.ui['onboarding.uncertain']);
  await act(async () => root.render(null));
  expect(vi.getTimerCount()).toBe(0);
});
it('identifies an empty native main Session from Host status and shows each custom Bot avatar', async () => {
  const { root, container } = await surface();
  await act(async () => root.render(<SessionBotLeading {...props()} />));
  expect(container.querySelector('[data-bot-avatar="emoji"]')?.textContent).toBe('🐙');
  expect(container.querySelector('[data-bot-session-leading]')?.getAttribute('data-session-id')).toBe(sessionId);
});
it('uses the three-whale group mark at the native 16px size with an accessible name', async () => {
  const { root, container } = await surface();
  await act(async () => root.render(<GroupAvatar size={16} label="Group chat" />));
  const avatar = container.querySelector('[data-group-avatar="whales"]');
  expect(avatar?.getAttribute('role')).toBe('img');
  expect(avatar?.getAttribute('aria-label')).toBe('Group chat');
  expect(avatar?.querySelector('svg')?.getAttribute('width')).toBe('16');
  expect(avatar?.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
  expect([...container.querySelectorAll('[data-bot-brand-part]')].map(node => node.getAttribute('data-bot-brand-part')))
    .toEqual(['glasses', 'sleeping', 'classic']);
});
it('claims only the strict onboarding source with its exact input id, never human or other plugin messages', () => {
  const source = { kind: 'dsh-bot-onboarding', botId: record.id, botCreatedAt: record.createdAt, operationId, sessionId,
    inputId: 'input-one', context: { form: 'notice', summary: 'New Bot introduction' } };
  const event = { surfaceOp: 'append', type: 'user/message', data: { id: 'input-one', source }, seq: 1, time: 1 } as never;
  expect(onboardingNoticeDefinition.match(event)).toMatchObject({ id: 'input-one', exclusive: true });
  expect(onboardingNoticeDefinition.match({ ...event as object, data: { id: 'other-input', source } } as never)).toBeNull();
  expect(onboardingNoticeDefinition.match({ ...event as object, data: { id: 'input-one', source: { kind: 'user' } } } as never)).toBeNull();
  expect(onboardingNoticeDefinition.match({ ...event as object, data: { id: 'input-one', source: { ...source, unexpected: true } } } as never)).toBeNull();
});

it('reuses a stable operation after a lost committed-create response and never claims a same-name Bot', async () => {
  const app = await mountClient(); disposers.push(app.dispose);
  const create = app.remote.methods.createForChat.getMockImplementation();
  if (!create) throw new Error('Missing create double');
  app.remote.methods.createForChat.mockImplementationOnce(async input => { await create(input); throw new Error('response lost'); });
  await click(button(app.container, en.ui['bots.create']));
  await fill(field(app.container, en.ui['editor.name']), 'Name alone');
  await submit(app.container);
  expect(app.remote.data.records).toHaveLength(1);
  expect(app.openSession).not.toHaveBeenCalled();
  expect(field(app.container, en.ui['editor.name']).matches(':disabled')).toBe(true);
  expect(button(app.container, en.ui['chat.checkCreation'])).toBeDefined();
  await submit(app.container);
  expect(app.remote.methods.createForChat).toHaveBeenCalledTimes(2);
  expect(app.remote.methods.createForChat.mock.calls[0]).toEqual(app.remote.methods.createForChat.mock.calls[1]);
  expect(app.remote.data.records).toHaveLength(1);
  expect(app.openSession).toHaveBeenCalledOnce();
  expect(app.remote.methods.startOnboarding).not.toHaveBeenCalled();
});
it('retains the committed owner across open failures and refuses to open a replacement with the same ID', async () => {
  const app = await mountClient(); disposers.push(app.dispose);
  app.remote.methods.openConversationExact.mockRejectedValueOnce(new Error('failed to open'));
  await click(button(app.container, en.ui['bots.create']));
  await fill(field(app.container, en.ui['editor.name']), 'Review');
  await submit(app.container);
  const saved = app.remote.data.records[0];
  if (!saved) throw new Error('Missing created Bot');
  app.remote.data.records = [{ ...saved, createdAt: 2, updatedAt: 2 }];
  await submit(app.container);
  expect(app.remote.methods.createForChat).toHaveBeenCalledOnce();
  expect(app.remote.methods.openConversationExact).toHaveBeenLastCalledWith({ botId: saved.id, botCreatedAt: saved.createdAt });
  expect(app.openSession).not.toHaveBeenCalled();
  expect(app.remote.methods.startOnboarding).not.toHaveBeenCalled();
  expect(app.container.textContent).toContain(en.ui['chat.savedOpenFailed']);
});
it.each(['en', 'zh'] as const)('offers a free example draft and waits for an explicit greeting action (%s)', async language => {
  vi.useFakeTimers();
  const { root, container } = await surface();
  const ui = language === 'zh' ? zh.ui : en.ui;
  let status: OnboardingStatus = { botId: record.id, operationId, sessionId, state: 'pending', reason: 'not-dispatched', retryable: true };
  const read = vi.fn(async () => status);
  const generate = vi.fn(async () => { status = { ...status, state: 'submitted', retryable: false }; return status; });
  const draft = vi.fn(() => false);
  await act(async () => root.render(<FirstChatHint {...props(language)} onOnboardingStatus={read} onRetryOnboarding={generate} onDraftExample={draft} />));
  expect(container.textContent).toContain(ui['chat.firstMessage']);
  expect(vi.getTimerCount()).toBe(0);
  await click(button(container, ui['chat.draftExample']));
  expect(draft).toHaveBeenCalledExactlyOnceWith(sessionId, { id: record.id, createdAt: record.createdAt }, ui['chat.firstExample']);
  expect(container.textContent).toContain(ui['chat.exampleBlocked']);
  expect(generate).not.toHaveBeenCalled();
  await click(button(container, ui['onboarding.generate']));
  expect(generate).toHaveBeenCalledExactlyOnceWith({ botId: record.id, operationId, sessionId });
  expect(container.querySelector('button')).toBeNull();
});
it('does not attribute unversioned or old-generation historical activity to a recreated Bot', async () => {
  const { root, container } = await surface();
  const current = { ...record, createdAt: 200, updatedAt: 200 };
  const snapshot = { ...catalog, entries: [{ bot: current }] };
  const activity = { ...emptyActivity, sessions: [{ sessionId, botId: current.id, botCreatedAt: 1, updatedAt: 300,
    unread: false, lastMessage: { role: 'assistant' as const, preview: 'late old-generation reply', at: 300 } }] };
  const render = async (birthday?: number) => { await act(async () => root.render(<SessionBotLeading {...props()}
    useCatalog={selector => selector(snapshot)} useActivity={selector => selector({ ...activity,
      sessions: activity.sessions.map(row => ({ ...row, botCreatedAt: birthday })) })} />)); };
  await render(1); expect(container.querySelector('[data-bot-avatar]')).toBeNull();
  await render(); expect(container.querySelector('[data-bot-avatar]')).toBeNull();
  await render(200); expect(container.querySelector('[data-bot-avatar]')).not.toBeNull();
});
it.each(['en', 'zh'] as const)('shows the committed persona and initializes a native draft without sending in %s', async language => {
  const role = '  Exact lasting role\nwith line breaks  ';
  const entry = bot({ id: 'alpha-bot', name: 'Role helper', persona: { prefix: role, suffix: 'private suffix', complete: false } });
  const app = await mountClient([entry], language); disposers.push(app.dispose);
  const init = vi.fn((): 'applied' | 'blocked' => 'applied');
  const send = vi.fn();
  app.ctx.provide('conversation', { input: { requestDraftInitialization: init }, send } as never);
  const ready = { ctx: app.ctx };
  const using = vi.fn(async (_id: unknown, _options: unknown, operation: (reference: unknown) => Promise<void>) => operation({ ready: Promise.resolve(ready) }));
  Object.assign(app.ctx.sessions, { using });
  await openProfile(app, language);
  expect(app.container.querySelector('[data-bot-persona]')?.textContent).toContain(role);
  expect(app.container.querySelector('[data-bot-persona]')?.textContent).not.toContain('private suffix');
  const page = app.main.inject?.() as unknown as BotsPageInjected;
  await act(async () => page.onEditPersona?.(entry));
  expect(init).toHaveBeenCalledExactlyOnceWith(ready, { prompt: (language === 'en' ? en.ui : zh.ui)['persona.prompt'] });
  expect(app.openSession).toHaveBeenCalledExactlyOnceWith('test-created-session');
  expect(send).not.toHaveBeenCalled();
  expect(app.remote.methods.update).not.toHaveBeenCalled();
  const copy = language === 'en' ? en.ui : zh.ui;
  init.mockReturnValueOnce('blocked');
  await click(button(app.container, copy['persona.edit']));
  expect(app.container.textContent).toContain(copy['persona.draftBlocked']);
  expect(app.container.textContent).not.toContain(copy['errors.start']);
  expect(app.openSession).toHaveBeenCalledTimes(1);
  expect(send).not.toHaveBeenCalled();
});

it('shows a failed start transport only with Host-proven safe recovery and never retries automatically', async () => {
  const app = await mountClient(); disposers.push(app.dispose);
  const page = app.main.inject?.() as unknown as BotsPageInjected;
  await act(async () => page.onCreateForChat?.({ id: record.id, name: record.name }, operationId, 'en'));
  app.remote.methods.startOnboarding.mockRejectedValueOnce(new Error('connection lost before Host admission'));
  await act(async () => page.onStartCreated?.(record.id, operationId));
  const targetId = 'test-created-session' as SessionBotBadgeProps['sessionId'];
  app.remote.data.onboarding.set(record.id, { botId: record.id, operationId, sessionId: targetId,
    state: 'pending', retryable: true, reason: 'not-dispatched' });
  const actions = app.core.entries('conversation.input.dock').find(row => row.options.id === 'dsh-bot-empty-identity')?.inject?.() as unknown as FirstChatActions;
  const dock = { ...props(), sessionId: targetId, useCatalog: ((selector: Parameters<SessionBotBadgeProps['useCatalog']>[0]) => selector({ ...catalog,
    entries: [{ ...catalog.entries[0], bot: record, status: { ...catalog.entries[0]?.status, id: record.id, mainSessionId: targetId, presetId: 'preset', preset: { state: 'ok' as const } } }] })) as SessionBotBadgeProps['useCatalog'] };
  const { root, container } = await surface();
  await act(async () => root.render(<FirstChatHint {...dock} {...actions} />));
  expect(container.textContent).toContain(en.ui['onboarding.deliveryFailed']);
  expect(container.querySelector('button')).not.toBeNull();
  expect(app.remote.methods.startOnboarding).toHaveBeenCalledTimes(1);
  expect(app.remote.methods.retryOnboarding).not.toHaveBeenCalled();
  await act(async () => container.querySelector('button')?.click());
  expect(app.remote.methods.retryOnboarding).toHaveBeenCalledExactlyOnceWith({ botId: record.id, operationId, sessionId: targetId });
  expect(container.querySelector('button')).toBeNull();
  expect(app.remote.methods.createForChat).toHaveBeenCalledTimes(1);
  await act(async () => root.render(<FirstChatHint {...dock} {...actions} onOnboardingStatus={async () => ({ botId: record.id,
    operationId, sessionId: targetId, state: 'uncertain', retryable: false })} />));
  expect(container.querySelector('button')).toBeNull();
  expect(app.remote.methods.retryOnboarding).toHaveBeenCalledTimes(1);
});
it('places empty Bot identity in the public native input dock and releases it when the Session is no longer blank', async () => {
  const app = await mountClient([record]); disposers.push(app.dispose);
  expect(app.core.entries('conversation.input.dock').find(row => row.options.id === 'dsh-bot-empty-identity')?.component).toBe(BotComposerIdentity);
  const { root, container } = await surface();
  const render = async (blank: boolean) => { await act(async () => root.render(<BotComposerIdentity {...props()}
    useSessions={selector => selector({ byId: { [sessionId]: { blank } } } as never)} />)); };
  await render(true);
  expect(container.querySelector('[data-bot-composer-identity]')?.textContent).toContain(record.name);
  expect(container.querySelector('[data-bot-avatar="emoji"]')).not.toBeNull();
  expect(container.querySelector('[data-bot-first-chat]')).not.toBeNull();
  await render(false);
  expect(container.querySelector('[data-bot-composer-identity]')).toBeNull();
});

it('explains a memory block in the composer of an existing Bot conversation', async () => {
  const { root, container } = await surface();
  const blocked = { ...catalog, entries: catalog.entries.map(row => ({
    ...row, status: { ...row.status, memoryBlock: 'legacy-proof' as const },
  })) };
  await act(async () => root.render(<BotComposerIdentity {...props()}
    useCatalog={select => select(blocked)} useSessions={select => select({ byId: { [sessionId]: { blank: false } } } as never)} />));
  expect(container.querySelector('[data-bot-memory-block]')?.textContent).toContain(en.ui['forget.composerLegacy']);
});
