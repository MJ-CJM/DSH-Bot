import css from './styles/messages.module.css?inline';
import type { Context } from '@deepseek-ai/cordis';
import type { ConversationNodeDefinition } from '@deepseek-ai/dsh-client-ui-conversation/client';
import type { ChatGroupTree, ChatNode } from '@deepseek-ai/dsh-client-ui-chat/client';
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import { IconChevronDownOutlineRegular, IconRightUpOutlineRegular, MarkdownText, type MarkdownLabels } from '@deepseek-ai/dsh-client-ui-primitives';
import { isAppendSurfaceEvent } from '@deepseek-ai/dsh-session/surface';
import { useId, useMemo, useState } from 'react';
import { RelayDetails } from './components/RelayDetails.js';
import type { GroupActions } from './groups-state.js';
import { messageSourceSchema, type MessageSource } from '../shared/messaging.js';
import { BotAvatar, avatarColors, defaultAvatarColor } from './components/BotAvatar.js';
import { useStyleSheet } from './use-style-sheet.js';
import styles from './styles/messages.module.css';
export interface MessageCardData { source: MessageSource; text: string; time: number; seq: number }
declare module '@deepseek-ai/dsh-client-ui-chat/client' {
  interface ChatNodeDataMap { 'dsh-bot-message': MessageCardData }
}
export function messageText(text: string, source: MessageSource): string {
  const marker = 'Content (JSON string): ';
  const raw = source.kind === 'dsh-bot-message' ? text.slice(text.lastIndexOf(marker) + marker.length) : text.slice(text.lastIndexOf('\n') + 1);
  try { const value: unknown = JSON.parse(raw); return typeof value === 'string' ? value : text; } catch { return text; }
}
/**
 * Native Chat folds nodes without a group-tree position into the step run, which
 * hides them behind a completed Turn's process disclosure. A received message
 * is the Turn's input, like a user message; the sender's own notice stays in its
 * Turn outside the process so the exchange remains visible after completion.
 */
export function messageGroupTree(source: MessageSource): ChatGroupTree {
  return source.kind === 'dsh-bot-message' ? 'input' : 'turn';
}
export const messageDefinition: ConversationNodeDefinition<MessageCardData> = {
  kind: 'dsh-bot-message', target: 'chat',
  match(event) {
    if (event.type !== 'user/message' || !isAppendSurfaceEvent(event) || !messageSourceSchema.safeParse(event.data.source).success) return null;
    return { id: String(event.data.id), role: 'start', exclusive: true };
  },
  start(_context, match) {
    const e = match.event;
    if (e.type !== 'user/message') throw Error('Message event required');
    return { source: messageSourceSchema.parse(e.data.source), time: e.time, seq: e.seq,
      text: e.data.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n') };
  },
  update: (c) => c.state,
  buildViewNode(c): ChatNode<'dsh-bot-message'> | null {
    if (!c.state) return null;
    return { key: c.key, id: c.id, kind: 'dsh-bot-message', target: 'chat', anchorSeq: c.state.seq,
      location: c.start?.location ?? { kind: 'unresolved' }, visibility: 'visible', groupTree: messageGroupTree(c.state.source), data: c.state };
  },
};
type MessageLabel = 'messages.sentTo' | 'messages.repliedTo' | 'messages.receivedFrom' | 'messages.replyFrom';
export function messageLabel(source: MessageSource): MessageLabel {
  const sent = source.kind === 'dsh-bot-message-sent', reply = source.mode === 'reply';
  return sent ? (reply ? 'messages.repliedTo' : 'messages.sentTo') : (reply ? 'messages.replyFrom' : 'messages.receivedFrom');
}
export interface MessageCardActions {
  groups?: GroupActions;
  usage?(id: string, session: string, language: 'zh' | 'en'): Promise<string>;
  /** Open a Bot's details beside the conversation. */
  onOpenBot?(botId: string, botCreatedAt: number): void;
  /** Show this conversation's Bot with its delivery and reply status. */
  onShowStatus?(botId: string, botCreatedAt: number): void;
}
/** Keep original text folded until requested, including group relay receipts. */
export function MessageCard({ node, sessionId, t, onOpenBot, onShowStatus, groups, usage }: { sessionId?: string; node: ChatNode<'dsh-bot-message'> } & MessageCardActions & PropsLocale<'dsh-bot'>) {
  useStyleSheet('messages', css);
  const [open, setOpen] = useState(false);
  const [report, setReport] = useState<{ id: string; text: string }>();
  const bodyId = useId();
  const { source: s, text, time } = node.data;
  const content = messageText(text, s);
  const { replyTo } = s;
  const internalThread = s.threadId.startsWith('scoped:') || Boolean(replyTo?.startsWith('scoped:'));
  const labels = useMemo<MarkdownLabels>(() => ({ code: { copyLabel: t('groups.markdownCopy'), copiedLabel: t('groups.markdownCopied') },
    footnotes: t('groups.markdownFootnotes') }), [t]);
  const sent = s.kind === 'dsh-bot-message-sent', peer = sent ? s.to : s.from, owner = sent ? s.from : s.to;
  const receipt = s.groupRelayReceipt && groups && sessionId === (sent ? s.fromSessionId : s.toSessionId) ?
    { kind: 'receipt' as const, messageId: s.messageId, nativeId: node.id, sessionId } : undefined;
  const display = sent ? s.displaySnapshots.to : s.displaySnapshots.from;
  const bot = { id: peer.botId, ...display };
  const color = avatarColors[display.avatarColor ?? defaultAvatarColor(peer.botId)].color;
  const name = <><BotAvatar bot={bot} size={18} /><span className={styles.chipName} style={{ color }}>{display.name}</span></>;
  const label = t('badge.open', { name: display.name });
  return <article className={styles.card} data-bot-message={s.messageId} data-group-relay-receipt={s.groupRelayReceipt ? '' : undefined} data-message-direction={sent ? 'sent' : 'received'} data-message-mode={s.mode}>
    <div className={styles.marker} data-bot-message-marker="">
      <span className={sent ? styles.direction : `${styles.direction} ${styles.received}`} aria-hidden="true"><IconRightUpOutlineRegular size={14} /></span>
      <span>{t(messageLabel(s))}</span>
      {onOpenBot
        ? <button type="button" className={styles.chip} data-bot-chip={peer.botId} aria-label={label} title={label} onClick={() => onOpenBot(peer.botId, peer.botCreatedAt)}>{name}</button>
        : <span className={styles.chip} data-bot-chip={peer.botId}>{name}</span>}
      {s.peerEngine && <span className={styles.meta} data-peer-engine={s.peerEngine}>{s.peerEngine}{s.peerModel?` · ${s.peerModel}`:''}</span>}
      {s.groupRelayReceipt && <span className={styles.meta}>{t('groups.relay.marker')}</span>}
      {!s.groupRelayReceipt && s.mode !== 'reply' && <span className={styles.meta}>{t(`messages.${s.mode}`)}</span>}
      {s.priority === 'interrupt' && <span className={styles.meta}>{t('messages.interrupt')}</span>}
      <time className={styles.meta} dateTime={new Date(time).toISOString()}>{new Date(time).toLocaleTimeString(t('activity.locale'), { hour: '2-digit', minute: '2-digit' })}</time>
      {(!s.groupRelayReceipt || receipt) && <button type="button" className={styles.toggle} aria-expanded={open} aria-controls={open ? bodyId : undefined} onClick={() => setOpen(!open)}>
        <span>{t(open ? 'messages.hideContent' : 'messages.showContent')}</span>
        <IconChevronDownOutlineRegular size={14} className={open ? styles.chevronOpen : undefined} />
      </button>}
    </div>
    {usage && !sent && s.mode === 'reply' && !s.groupRelayReceipt && replyTo?.startsWith('scoped:') && sessionId === s.toSessionId &&
      <button type="button" className={styles.link} onClick={() => {
        const id = s.messageId;
        void usage(replyTo, s.toSessionId, t('activity.locale').startsWith('zh') ? 'zh' : 'en')
          .then(text => setReport({ id, text }), () => setReport({ id, text: t('teamUsage.unavailable') }));
      }}>{t('teamUsage.action')}</button>}
    {report && report.id === s.messageId && <pre aria-live="polite">{report.text}</pre>}
    {open && receipt && groups && <div id={bodyId} className={styles.relayBody}><RelayDetails actions={groups} request={receipt} t={t} /></div>}
    {open && !s.groupRelayReceipt && <div id={bodyId} className={styles.body}>
      <div className={styles.content}><MarkdownText text={content} labels={labels} /></div>
      <p className={styles.caption}>{t('messages.data')}</p>
      {/* A task-scoped exchange has no conversation thread a person could use; its ids are internal. */}
      {!internalThread && <p className={styles.caption} title={`${s.threadId}${s.replyTo ? ` · ${t('messages.replyTo')}: ${s.replyTo}` : ''}`} data-message-thread={s.threadId}>
        {t('messages.thread')}: {s.threadId.slice(0, 8)}{s.replyTo ? ` · ${t('messages.replyTo')}: ${s.replyTo.slice(0, 8)}` : ''}
      </p>}
      {onShowStatus && <button type="button" className={styles.link} onClick={() => onShowStatus(owner.botId, owner.botCreatedAt)}>{t('messages.status')}</button>}
    </div>}
  </article>;
}
export function registerMessaging(ctx: Context, actions: MessageCardActions = {}) {
  ctx.inject(['uiConversation'], (scope) => {
    // Optional registry/slot support must never prevent the Bots workspace from booting.
    if (typeof scope.uiConversation.events?.register !== 'function') return;
    scope.effect(() => scope.slots.inject('conversation.chat.node', () => {
      try {
        // Claim messages only while a renderer is installed. Cordis rolls back
        // either registration if setup fails and owns both on slot/plugin unload.
        return scope.effect(function* () {
          yield scope.slots.register({
            name: 'conversation.chat.node', key: 'dsh-bot-message', locale: 'dsh-bot',
          }, (props: PropsRuntime<'conversation.chat.node', 'dsh-bot-message'> & PropsLocale<'dsh-bot'>) => <MessageCard {...props} {...actions} />);
          yield scope.uiConversation.events.register(messageDefinition);
        }, 'dsh-bot: message card');
      } catch {
        console.warn('DSH-Bot: message card unavailable; retaining native rendering');
        return () => {};
      }
    }), 'dsh-bot: message renderer');
  });
}
