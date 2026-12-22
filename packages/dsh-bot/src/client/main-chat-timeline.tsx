import type { Context } from '@deepseek-ai/cordis';
import type { ChatNode } from '@deepseek-ai/dsh-client-ui-chat/client';
import type { ConversationNodeDefinition } from '@deepseek-ai/dsh-client-ui-conversation/client';
import { Button, MarkdownText, writeClipboard } from '@deepseek-ai/dsh-client-ui-primitives';
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import { useState, useSyncExternalStore } from 'react';
import { useTurnOwner } from './main-chat-owner.js';
import { mainChatState, useMainChatState } from './main-chat-state.js';
import { ExecutionDetails, QuoteResult, RememberReply, RunStatus } from './components/ChatReceipt.js';
import { receiptAnchor } from './receipt-locator.js';
import { engineName } from '../shared/external-dispatch.js';
import { mainChatCommand } from '../shared/main-chat-command.js';
import type { BotRecord } from '../shared/schema.js';
import { Modal } from './components/Modal.js';
import { BotAvatar } from './components/BotAvatar.js';
import type { DispatchActions } from './components/ExternalDispatch.js';
import type { BotCatalog } from './state.js';
import { useStyleSheet } from './use-style-sheet.js';
import css from './styles/main-chat-timeline.module.css?inline';
import styles from './styles/main-chat-timeline.module.css';

type Locale = PropsLocale<'dsh-bot'>;
export function MainChatRow({ bot, sessionId, commandId, actions, historical, t }: Locale & {
  bot: BotRecord; sessionId: string; commandId: string; actions: DispatchActions; historical: boolean;
}) {
  useStyleSheet('main-chat-timeline', css);
  const store = mainChatState(actions, bot, sessionId, historical);
  const { commands, page } = useMainChatState(store, `command:${commandId}`);
  const row = commands?.get(commandId);
  const [copyState, setCopyState] = useState<boolean>();
  if (!row || !page) return null;
  const output = row.output;
  const lastExternal = !historical && !page.preference && page.rows.find(item => item.timelineCommandId)?.id === row.id;
  const labels = { code: { copyLabel: t('groups.markdownCopy'), copiedLabel: t('groups.markdownCopied') },
    footnotes: t('groups.markdownFootnotes') };
  const engine = engineName(row);
  const boundary = !row.turnId ? t('timeline.newContext', { engine })
    : row.historyCount ? t('timeline.withHistory', { engine, count: row.historyCount })
    : row.materials?.role && row.materials.instructions && !row.memoryCount && !row.materials.skills
      ? t('timeline.profileOnly', { engine }) : t('timeline.noHistory', { engine });
  return <article className={styles.turn} data-bot-main-chat-turn={row.operationId}>
    {row.startsMainChat && <p className={styles.boundary} data-bot-main-chat-context="">{boundary}</p>}
    {row.userText && <div className={styles.user} data-bot-main-chat-input="">{row.userText}</div>}
    <div className={styles.reply} data-bot-main-chat-reply="" data-state={row.state} {...receiptAnchor(row, 'conversation')}>
      <div className={styles.byline}><BotAvatar bot={bot} size={22} /><strong>{bot.name}</strong><span>{engineName(row)}</span></div>
      {row.output && <div className={styles.body}><MarkdownText text={row.output} labels={labels} /></div>}
      {(row.state !== 'completed' || !output) && <p className={styles.status}>
        {row.state === 'completed' ? t('timeline.unavailable') : <RunStatus row={row} t={t} />}</p>}
      <div className={styles.footer}>
        {output && <button type="button" onClick={async () => setCopyState(await writeClipboard(output))}>
          {t(copyState === true ? 'timeline.copied' : 'timeline.copy')}</button>}
        {!historical && (row.executor !== 'acp' || row.materials?.verifiedAcp) && <RememberReply key={row.id} {...{ bot, sessionId, actions, page, row, t }} />}
        {!historical && <QuoteResult {...{ bot, sessionId, actions, page, row, t }} />}
        {copyState === false && <span role="status">{t('timeline.copyFailed')}</span>}
        <ExecutionDetails row={row} t={t} />
      </div>
    </div>
    {lastExternal && <p className={styles.boundary} data-bot-main-chat-return="">{t('timeline.backNative')}</p>}
  </article>;
}

function PreviousChat({ bot, sessionId, actions, t }: Locale & {
  bot: BotRecord; sessionId: string; actions: DispatchActions;
}) {
  const store = mainChatState(actions, bot, sessionId);
  const { page } = useMainChatState(store);
  const [open, setOpen] = useState(false);
  useStyleSheet('main-chat-timeline', css);
  const rows = page?.rows.filter(row => row.chatId && !row.operationId && !row.timelineCommandId &&
    row.sessionId === sessionId && row.bot.botId === bot.id && row.bot.botCreatedAt === bot.createdAt &&
    row.state !== 'review' && row.state !== 'expired').reverse() ?? [];
  if (!rows.length && !page?.legacyCount) return null;
  return <>
    <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>{t('timeline.previous')}</Button>
    {open && <Modal title={t('timeline.previous')} description={t('timeline.previousNote')} className={styles.previousDialog}
      onClose={() => setOpen(false)} t={t}>
      <div className={styles.previousBody}>
        {page?.cursor && (page.legacyCount ?? 0) > rows.length &&
          <Button size="sm" variant="outline" onClick={store.more}>{t('timeline.more')}</Button>}
        {rows.map(row => <article key={row.id} className={styles.previousRow} data-bot-main-legacy={row.id}>
          {row.sentText && <><h3>{t('timeline.sent')}</h3><div className={styles.verbatim}>{row.sentText}</div></>}
          <h3>{bot.name} · {engineName(row)}</h3>
          {row.output && <div className={styles.verbatim}>{row.output}</div>}
          {(row.state !== 'completed' || !row.output) && <span>{row.state === 'completed'
            ? t('timeline.unavailable') : t(`timeline.${row.state}`)}</span>}
        </article>)}
      </div>
    </Modal>}
  </>;
}

declare module '@deepseek-ai/dsh-client-ui-chat/client' {
  interface ChatNodeDataMap { 'dsh-bot-main-turn': { commandId: string } }
}

const mainTurn: ConversationNodeDefinition<string> = {
  kind: 'dsh-bot-main-turn', target: 'chat',
  match(event) {
    if (event.type === 'command/run' && event.data.name === mainChatCommand) {
      return { id: event.data.commandId, role: 'start', exclusive: true };
    }
    if (event.type === 'command/done' && event.data.text === `${mainChatCommand}:${event.data.commandId}`) {
      return { id: event.data.commandId, role: 'update', exclusive: true };
    }
    return null;
  },
  start: context => context.id,
  update: context => context.id,
  buildViewNode(context): ChatNode<'dsh-bot-main-turn'> | null {
    const anchor = context.start ?? context.matches[0];
    if (!anchor) return null;
    return { key: context.key, id: context.id, kind: 'dsh-bot-main-turn', target: 'chat',
      anchorSeq: Number(anchor.event.seq), location: anchor.location, visibility: 'visible', groupTree: 'input',
      data: { commandId: context.id } };
  },
};

export function registerMainChatTimeline(ctx: Context, catalog: BotCatalog, actions: DispatchActions) {
  ctx.effect(() => ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
    name: 'conversation.session.header.utilities', id: 'dsh-bot-previous-codex', locale: 'dsh-bot',
  }, function History({ sessionId, t }: PropsRuntime<'conversation.session.header.utilities'> & Locale) {
    const { entries } = useSyncExternalStore(catalog.observe, catalog.getSnapshot);
    const bot = entries.find(entry => entry.status?.mainSessionId === sessionId)?.bot;
    return bot && sessionId ? <PreviousChat key={JSON.stringify([bot.id, bot.createdAt, sessionId])}
      bot={bot} sessionId={sessionId} actions={actions} t={t}/> : null;
  })), 'dsh-bot: previous external conversations');
  ctx.inject(['uiConversation'], scope => {
    scope.effect(() => scope.slots.inject('conversation.chat.node', () => scope.effect(function* () {
      yield scope.slots.register({ name: 'conversation.chat.node', key: 'dsh-bot-main-turn', locale: 'dsh-bot' },
        function Turn({ node, sessionId, t }: PropsRuntime<'conversation.chat.node', 'dsh-bot-main-turn'> & Locale) {
          const { bot, historical } = useTurnOwner(catalog, actions, sessionId, node.data.commandId);
          if (!bot || !sessionId) return null;
          return <MainChatRow key={JSON.stringify([bot.id, bot.createdAt, sessionId, node.data.commandId])}
            bot={bot} sessionId={sessionId} commandId={node.data.commandId} historical={historical} actions={actions} t={t} />;
        });
      yield scope.uiConversation.events.register(mainTurn);
    }, 'dsh-bot: native main chat replies')), 'dsh-bot: native main chat timeline');
  });
}
