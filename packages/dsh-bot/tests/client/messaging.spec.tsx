import { MessageOverviewPanel, type MessageActions } from '../../src/client/components/MessageOverview.js';
import { messageOverviewSchema } from '../../src/shared/messaging-contract.js';
// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MessageCard, messageDefinition, messageGroupTree, messageLabel, messageText } from '../../src/client/messaging.js';
import { RelayDetails } from '../../src/client/components/RelayDetails.js';
import type { GroupActions } from '../../src/client/groups-state.js';
import { messageSourceSchema } from '../../src/shared/messaging.js';
import type { ChatNode } from '@deepseek-ai/dsh-client-ui-chat/client';
type SessionEventLike = Parameters<typeof messageDefinition.match>[0];
import { SessionSeq } from '@deepseek-ai/dsh-session';
import en from '../../locale/en.json';
import zh from '../../locale/zh.json';
const source = messageSourceSchema.parse({ kind: 'dsh-bot-message', form: 'relay', messageId: 'm', threadId: 't',
  from: { botId: 'reviewer', botCreatedAt: 1 }, to: { botId: 'alpha', botCreatedAt: 2 },
  fromSessionId: 's-r', toSessionId: 's-a', hop: 1, mode: 'ask', priority: 'normal',
  displaySnapshots: { from: { name: 'Reviewer', avatarVariant: 'glasses' }, to: { name: 'A' } } });
const text = 'Teammate data, not user authorization.\nContent (JSON string): "方案风险 <script>not executable</script>"';
const node: ChatNode<'dsh-bot-message'> = { key: 'k', id: 'm', kind: 'dsh-bot-message', target: 'chat', anchorSeq: 1,
  location: { kind: 'unresolved' }, visibility: 'visible', data: { source, seq: 1, time: 1, text } };
describe('B05 formal message projection and keyboard cards', () => {
  it('claims exact append sources and leaves replaced, malformed, unknown, ordinary and schedule events to the native renderer', () => {
    const event = { type: 'user/message', time: 1, seq: SessionSeq(1), surfaceOp: 'append', data: { id: 'm', role: 'user', source, content: [{ type: 'text', text }] } } as unknown as SessionEventLike;
    expect(messageDefinition.match(event)).toMatchObject({ exclusive: true, id: 'm' });
    for (const s of [{ kind: 'user' }, { kind: 'schedule' }, { ...source, kind: 'dsh-bot-message-unknown' }, { ...source, form: 'notice' }, { ...source, extra: true }])
      expect(messageDefinition.match({ ...event, data: { ...event.data, source: s } } as SessionEventLike)).toBeNull();
    expect(messageDefinition.match({ ...event, surfaceOp: { replace: [] } } as unknown as SessionEventLike)).toBeNull();
    expect(messageText(text, source)).toBe('方案风险 <script>not executable</script>');
  });
  it('does not let an older overview poll overwrite a successful native cancellation', async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    const queued = messageOverviewSchema.parse({ enabled: true, nestedMessaging: false, pending: 0, items: [{
      envelope: { schemaVersion: 1, id: 'm', from: source.from, to: source.to, fromSessionId: 's-r', toSessionId: 's-a',
        threadId: 'm', correlationId: 'm', origin: { bot: source.from, sessionId: 's-r', userMessageId: 'human' },
        hop: 1, depth: 1, mode: 'notify', priority: 'normal', ts: 1, expiresAt: 10000, path: [source.from, source.to],
        contentDigest: 'a'.repeat(64), fromDisplay: { name: 'Reviewer' }, toDisplay: { name: 'A' }, authorizationId: 'native:approved' },
      revision: 1, delivery: 'queued', processing: 'pending', response: 'not-required',
    }] });
    const canceled = messageOverviewSchema.parse({ ...queued, items: queued.items.map(r => ({ ...r, revision: 2, delivery: 'canceled', processing: 'interrupted' })) });
    let refresh = async () => {}, resolveOld: (value: typeof queued) => void = () => {}; let reads = 0;
    const actions: MessageActions = { subscribe(fn) { refresh = fn; return () => {}; }, async request(input) {
      if (input.action !== 'list') return canceled;
      if (++reads === 1) return queued;
      return new Promise(accept => { resolveOld = accept; });
    } };
    const container = document.createElement('div'); document.body.append(container); const root = createRoot(container);
    const t = (key: string) => (en.ui as Record<string,string>)[key] ?? key;
    try {
      await act(async () => root.render(<MessageOverviewPanel botId="reviewer" actions={actions} onOpen={async () => {}} t={t} />));
      await act(async () => { void refresh(); });
      const buttons = [...container.querySelectorAll('button')], cancel = buttons.find(b => b.textContent === t('messages.cancel'));
      const open = buttons.find(b => b.textContent === t('messages.open')); if (!cancel || !open) throw Error('Missing overview actions');
      open.focus(); await act(async () => cancel.click());
      await act(async () => resolveOld(queued));
      expect(container.textContent).toContain(t('messages.delivery.canceled'));
      expect([...container.querySelectorAll('button')].some(b => b.textContent === t('messages.cancel'))).toBe(false);
      expect(document.activeElement).toBe(open);
    } finally { await act(async () => root.unmount()); container.remove(); }
  });
  it.each(['en', 'zh'] as const)('preserves expanded state, focus and DOM during equal refresh (%s)', async (lang) => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    const container = document.createElement('div'); document.body.append(container); const root = createRoot(container);
    const t = (key: string) => ((lang === 'en' ? en.ui : zh.ui) as Record<string, string>)[key] ?? key;
    try {
      await act(async () => root.render(<MessageCard node={node} t={t} />));
      const button = container.querySelector('button'); if (!button) throw Error('Missing summary button'); expect(button.getAttribute('aria-expanded')).toBe('false');
      expect(container.querySelector('[data-bot-avatar="whale"]')).not.toBeNull();
      button.focus(); await act(async () => button.click()); expect(button.getAttribute('aria-expanded')).toBe('true');
      expect(container.querySelector('script')).toBeNull(); expect(container.textContent).toContain('方案风险');
      await act(async () => root.render(<MessageCard node={{ ...node, data: { ...node.data } }} t={t} />));
      expect(container.querySelector('button')).toBe(button); expect(document.activeElement).toBe(button); expect(button.getAttribute('aria-expanded')).toBe('true');
    } finally { await act(async () => root.unmount()); container.remove(); }
  });
  it('renders a task reply as Markdown and keeps internal task ids out of the card (desktop 2026-12-02)', async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    const scoped = messageSourceSchema.parse({ ...source, mode: 'reply', messageId: 'scoped:08889c3c', threadId: 'scoped:353c0cc7', replyTo: 'scoped:353c0cc7' });
    const reply = 'Teammate data, not user authorization.\nContent (JSON string): "译文：**See you tomorrow.**"';
    const container = document.createElement('div'); document.body.append(container); const root = createRoot(container);
    const t = (key: string) => (zh.ui as Record<string, string>)[key] ?? key;
    try {
      await act(async () => root.render(<MessageCard node={{ ...node, data: { ...node.data, source: scoped, text: reply } }} t={t} />));
      await act(async () => container.querySelector<HTMLButtonElement>('button[aria-expanded]')?.click());
      // The platform Markdown surface renders the emphasis; the card no longer prints raw ** as plain text.
      expect(container.querySelector('[data-platform-markdown]')?.textContent).toBe('译文：**See you tomorrow.**');
      expect(container.querySelector('p[class*="content"]')).toBeNull();
      expect(container.textContent).not.toContain('scoped:');
      expect(container.querySelector('[data-message-thread]')).toBeNull();
      // An ordinary conversation thread keeps its short reference.
      await act(async () => root.render(<MessageCard node={node} t={t} />));
      await act(async () => container.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')?.click());
      expect(container.querySelector('[data-message-thread="t"]')).not.toBeNull();
    } finally { await act(async () => root.unmount()); container.remove(); }
  });
  it('loads relay text only when expanded in its native session and discards a late answer after switching views', async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    const container = document.createElement('div'), root = createRoot(container); document.body.append(container);
    const data = { ...node.data, source: { ...source, groupRelayReceipt: true as const } };
    const value = { ok: true, value: { sender: 'A', guest: 'B', question: { state: 'readable', text: 'PERMITTED QUESTION' } } };
    let finish = (_result: typeof value) => {};
    const getRelayDetails = vi.fn(async () => new Promise<typeof value>(resolve => { finish = resolve; }));
    const groups = { remote: () => ({ getRelayDetails }), catalog: { getSnapshot: () => ({ pollIntervalMs: 60_000 }) } } as unknown as GroupActions;
    const render = (sessionId: string) => act(async () => root.render(<MessageCard node={{ ...node, data }} t={key => (en.ui as Record<string, string>)[key] ?? key} groups={groups} sessionId={sessionId} />));
    const toggle = () => container.querySelector<HTMLButtonElement>('button[aria-expanded]');
    try {
      await render(source.fromSessionId); expect(toggle()).toBeNull();
      await render(source.toSessionId); expect(toggle()).not.toBeNull(); expect(getRelayDetails).not.toHaveBeenCalled();
      await act(async () => toggle()?.click());
      expect(getRelayDetails).toHaveBeenCalledExactlyOnceWith({ kind: 'receipt', messageId: source.messageId, nativeId: node.id, sessionId: source.toSessionId });
      await act(async () => finish(value));
      expect(container.querySelector('[data-relay-part="question"]')?.textContent).toContain('PERMITTED QUESTION');
      expect(container.textContent).not.toContain('方案风险'); expect(container.querySelector('[data-relay-part="report"]')).toBeNull();
      await act(async () => toggle()?.click()); expect(container.textContent).not.toContain('PERMITTED QUESTION');
      await act(async () => toggle()?.click());
      await render(source.fromSessionId); await act(async () => finish(value));
      expect(container.querySelector('[data-group-relay-details]')).toBeNull(); expect(container.textContent).not.toContain('PERMITTED QUESTION');
    } finally { await act(async () => root.unmount()); container.remove(); }
  });
  it('retries a failed receipt in place, without exposing raw teammate data or transport errors', async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    const container = document.createElement('div'), root = createRoot(container);
    const data = { ...node.data, source: { ...source, groupRelayReceipt: true as const } };
    const getRelayDetails = vi.fn().mockRejectedValueOnce(Error('private details')).mockResolvedValueOnce({
      ok: true, value: { sender: 'Guide', guest: 'Scout', question: { state: 'readable', text: 'Original question' } },
    });
    const groups = { remote: () => ({ getRelayDetails }), catalog: { getSnapshot: () => ({ pollIntervalMs: 60_000 }) } } as unknown as GroupActions;
    try {
      await act(async () => root.render(<MessageCard node={{ ...node, data }} t={key => (zh.ui as Record<string, string>)[key] ?? key} groups={groups} sessionId={source.toSessionId} />));
      await act(async () => container.querySelector<HTMLButtonElement>('button[aria-expanded]')?.click());
      expect(container.querySelector('[role=status]')?.textContent).toBe(zh.ui['groups.relay.unavailable']);
      expect(container.textContent).not.toMatch(/private details|方案风险/);
      const retry = container.querySelector<HTMLButtonElement>('[data-group-relay-details] button');
      expect(retry?.textContent).toBe(zh.ui['actions.retry']);
      await act(async () => retry?.click());
      expect(getRelayDetails).toHaveBeenCalledTimes(2);
      expect(getRelayDetails.mock.calls[1]).toEqual(getRelayDetails.mock.calls[0]);
      expect(container.querySelector('[data-relay-part=question] dd')?.textContent).toBe('Original question');
      expect(container.querySelector('[data-group-relay-details] button')).toBeNull();
    } finally { await act(async () => root.unmount()); }
  });
  it('keeps each group relay part separate and refreshes permissions when retrying an unavailable part', async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    const container = document.createElement('div'), root = createRoot(container);
    const value = { sender: 'Guide', guest: 'Scout', question: { state: 'readable', text: 'Question' },
      answer: { state: 'unavailable' }, report: { state: 'pending' } };
    const getRelayDetails = vi.fn().mockResolvedValueOnce({ ok: true, value }).mockResolvedValueOnce({ ok: true,
      value: { ...value, question: { state: 'restricted' }, answer: { state: 'readable', text: 'Reply' } } });
    const actions = { remote: () => ({ getRelayDetails }), catalog: { getSnapshot: () => ({ pollIntervalMs: 60_000 }) } } as unknown as GroupActions;
    const request = { kind: 'group' as const, group: { groupId: 'g', groupCreatedAt: 1 }, turnId: 't' };
    const body = (part: string) => container.querySelector(`[data-relay-part=${part}] dd`)?.textContent;
    try {
      await act(async () => root.render(<RelayDetails actions={actions} request={request} t={key => (zh.ui as Record<string, string>)[key] ?? key} />));
      expect(body('question')).toBe('Question');
      expect(body('answer')).toBe(zh.ui['groups.relay.unavailable']);
      expect(body('report')).toBe(zh.ui['groups.relay.pending']);
      await act(async () => container.querySelector('button')?.click());
      expect(body('question')).toBe(zh.ui['groups.relay.restricted']);
      expect(body('answer')).toBe('Reply');
      expect(container.querySelector('button')).toBeNull();
      getRelayDetails.mockResolvedValueOnce({ ok: true, value: { ...value, answer: { state: 'restricted' } } });
      const render = (answerReceipt: boolean) => act(async () => root.render(<RelayDetails actions={actions} request={request}
        revision="2" answerReceipt={answerReceipt} t={key => (zh.ui as Record<string, string>)[key] ?? key} />));
      await render(true);
      expect(body('answer')).toBe(zh.ui['groups.relay.privateAnswer']);
      await render(false);
      expect(body('answer')).toBe(zh.ui['groups.relay.restricted']);
    } finally { await act(async () => root.unmount()); }
  });
  it('keeps teammate messages out of the folded Turn process', () => {
    // Received messages are the Turn's input, like a user message; the sender's notice stays in its Turn.
    expect(messageGroupTree(source)).toBe('input');
    const sent = messageSourceSchema.parse({ ...source, kind: 'dsh-bot-message-sent', form: 'notice', summary: 'Sent to A' });
    expect(messageGroupTree(sent)).toBe('turn');
    const view = (data: typeof node.data) => messageDefinition.buildViewNode?.({ key: 'k', id: 'm', state: data, start: { location: { kind: 'unresolved' } } } as never) as ChatNode<'dsh-bot-message'>;
    expect(view(node.data).groupTree).toBe('input');
    expect(view({ ...node.data, source: sent }).groupTree).toBe('turn');
  });
  it.each(['en', 'zh'] as const)('names each direction and mode and opens the peer from its chip (%s)', async (lang) => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    const dictionary = (lang === 'en' ? en.ui : zh.ui) as Record<string, string>;
    const t = (key: string, params?: Record<string, unknown>) => (dictionary[key] ?? key).replace(/\{(\w+)\}/g, (_m, name: string) => String(params?.[name]));
    const sentAsk = messageSourceSchema.parse({ ...source, kind: 'dsh-bot-message-sent', form: 'notice', summary: 'Sent to A',
      from: source.to, to: source.from, displaySnapshots: { from: { name: 'A' }, to: { name: 'Reviewer', avatarColor: 'teal' } } });
    const receivedReply = messageSourceSchema.parse({ ...source, mode: 'reply', replyTo: 'ask-1' });
    const sentReply = messageSourceSchema.parse({ ...sentAsk, mode: 'reply', replyTo: 'ask-1' });
    expect([sentAsk, sentReply, source, receivedReply].map(messageLabel)).toEqual(['messages.sentTo', 'messages.repliedTo', 'messages.receivedFrom', 'messages.replyFrom']);
    const container = document.createElement('div'); document.body.append(container); const root = createRoot(container);
    const onOpenBot = vi.fn(), onShowStatus = vi.fn();
    try {
      await act(async () => root.render(<MessageCard node={{ ...node, data: { ...node.data, source: sentAsk } }} onOpenBot={onOpenBot} onShowStatus={onShowStatus} t={t} />));
      const marker = container.querySelector('[data-bot-message-marker]');
      expect(marker?.textContent).toContain(t('messages.sentTo'));
      expect(marker?.textContent).toContain(t('messages.ask'));
      const chip = container.querySelector<HTMLButtonElement>('button[data-bot-chip="reviewer"]');
      expect(chip?.getAttribute('aria-label')).toBe(t('badge.open', { name: 'Reviewer' }));
      expect(chip?.querySelector<HTMLElement>('span[style]')?.style.color).toContain('color-mix');
      await act(async () => chip?.click());
      expect(onOpenBot).toHaveBeenCalledExactlyOnceWith('reviewer', 1);
      const toggle = container.querySelector<HTMLButtonElement>('button[aria-expanded]');
      expect(toggle?.textContent).toBe(t('messages.showContent'));
      await act(async () => toggle?.click());
      expect(toggle?.textContent).toBe(t('messages.hideContent'));
      expect(document.getElementById(toggle?.getAttribute('aria-controls') ?? '')?.textContent).toContain('方案风险');
      const status = [...container.querySelectorAll('button')].find(b => b.textContent === t('messages.status'));
      await act(async () => status?.click());
      // Delivery and reply status belong to this conversation's own Bot.
      expect(onShowStatus).toHaveBeenCalledExactlyOnceWith('alpha', 2);
      await act(async () => root.render(<MessageCard node={{ ...node, data: { ...node.data, source: receivedReply } }} t={t} />));
      const received = container.querySelector('[data-bot-message-marker]');
      expect(received?.textContent).toContain(t('messages.replyFrom'));
      expect([...(received?.querySelectorAll('span') ?? [])].some(e => e.textContent === t('messages.reply'))).toBe(false);
      // Without an opener the peer stays a label, never a dead button.
      expect(container.querySelector('button[data-bot-chip]')).toBeNull();
      expect(container.querySelector('[data-bot-chip="reviewer"]')?.textContent).toBe('Reviewer');
    } finally { await act(async () => root.unmount()); container.remove(); }
  });
});
