import type { Context } from '@deepseek-ai/cordis';
import type { ChatNode } from '@deepseek-ai/dsh-client-ui-chat/client';
import type { ConversationNodeDefinition } from '@deepseek-ai/dsh-client-ui-conversation/client';
import { Button, MarkdownText, writeClipboard } from '@deepseek-ai/dsh-client-ui-primitives';
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { DispatchRow } from '../shared/external-dispatch.js';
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
interface Rows { current: ReadonlyMap<string, DispatchRow>; previous: readonly DispatchRow[] }
const empty: Rows = { current: new Map(), previous: [] };

/** One authorized read/subscription shared by all mounted native rows of a session. */
function createReader(actions: DispatchActions) {
  const sessions = new Map<string, {
    rows: Rows; listeners: Set<(rows: Rows) => void>; stop(): void;
  }>();
  return (botId: string, botCreatedAt: number, sessionId: string, notify: (rows: Rows) => void) => {
    const key = JSON.stringify([botId, botCreatedAt, sessionId]);
    let store = sessions.get(key);
    if (!store) {
      const current = { rows: empty, listeners: new Set<(rows: Rows) => void>(), stop() {} };
      store = current;
      sessions.set(key, current);
      let sequence = 0;
      async function refresh() {
        const seq = ++sequence;
        let rows: Rows = empty;
        try {
          const page = await actions.request({ botId, botCreatedAt }, { op: 'list' });
          if (page.sessionId === sessionId) {
            const authorized = new Map<string, DispatchRow>();
            const previous: DispatchRow[] = [];
            for (const row of page.rows) {
              if (!row.chatId || row.sessionId !== sessionId || row.bot.botId !== botId ||
                row.bot.botCreatedAt !== botCreatedAt) continue;
              if (row.timelineCommandId) authorized.set(row.timelineCommandId, row);
              else if (!row.operationId && row.state !== 'review' && row.state !== 'expired') previous.push(row);
            }
            rows = { current: authorized, previous: previous.reverse() };
          }
        } catch { /* Revoked and unavailable data must not remain visible. */ }
        if (seq !== sequence || sessions.get(key) !== current) return;
        current.rows = rows;
        for (const listener of current.listeners) listener(rows);
      }
      current.stop = actions.watch(refresh);
      void refresh();
    }
    store.listeners.add(notify);
    notify(store.rows);
    return () => {
      store.listeners.delete(notify);
      if (!store.listeners.size) { sessions.delete(key); store.stop(); }
    };
  };
}

function MainChatRow({ bot, sessionId, commandId, read, t }: Locale & {
  bot: BotRecord; sessionId: string; commandId: string; read: ReturnType<typeof createReader>;
}) {
  useStyleSheet('main-chat-timeline', css);
  const [row, setRow] = useState<DispatchRow>();
  const [copyState, setCopyState] = useState<boolean>();
  useEffect(() => read(bot.id, bot.createdAt, sessionId, rows => setRow(rows.current.get(commandId))),
    [read, bot.id, bot.createdAt, sessionId, commandId]);
  if (!row?.timelineCommandId || row.timelineCommandId !== commandId || row.sessionId !== sessionId) return null;
  const labels = { code: { copyLabel: t('groups.markdownCopy'), copiedLabel: t('groups.markdownCopied') },
    footnotes: t('groups.markdownFootnotes') };
  return <article className={styles.turn} data-bot-main-chat-turn={row.operationId}>
    {row.startsMainChat && <p className={styles.boundary} data-bot-main-chat-context="">{t('timeline.newContext')}</p>}
    {row.userText && <div className={styles.user} data-bot-main-chat-input="">{row.userText}</div>}
    <div className={styles.reply} data-bot-main-chat-reply="" data-state={row.state}>
      <div className={styles.byline}><BotAvatar bot={bot} size={22} /><strong>{bot.name}</strong><span>Codex</span></div>
      {row.output && <div className={styles.body}><MarkdownText text={row.output} labels={labels} /></div>}
      {(row.state !== 'completed' || !row.output) && <p className={styles.status} role="status">{
        row.state === 'completed' && !row.output ? t('timeline.unavailable') : t(`timeline.${row.state}`)}</p>}
      <div className={styles.footer}>
        {row.output && <button type="button" onClick={async () => setCopyState(await writeClipboard(row.output!))}>
          {t(copyState === true ? 'timeline.copied' : 'timeline.copy')}</button>}
        {copyState === false && <span role="status">{t('timeline.copyFailed')}</span>}
        <details><summary>{t('timeline.details')}</summary>
          <dl><dt>{t('dispatch.executor')}</dt><dd>Codex</dd>
            {row.engineModel && <><dt>{t('groups.model')}</dt><dd>{row.engineModel}</dd></>}
            <dt>{t('dispatch.directory')}</dt><dd>{row.directory}</dd>
            {row.access && <><dt>{t('timeline.access')}</dt><dd>{t(`dispatch.${row.access}`)}</dd></>}
            <dt>{t('timeline.state')}</dt><dd>{t(`timeline.${row.state}`)}</dd>
          </dl>
        </details>
      </div>
    </div>
  </article>;
}

function PreviousChat({ bot, sessionId, read, t }: Locale & {
  bot: BotRecord; sessionId: string; read: ReturnType<typeof createReader>;
}) {
  const [rows, setRows] = useState<readonly DispatchRow[]>([]);
  const [open, setOpen] = useState(false);
  useStyleSheet('main-chat-timeline', css);
  useEffect(() => read(bot.id, bot.createdAt, sessionId, page => setRows(page.previous)), [read, bot.id, bot.createdAt, sessionId]);
  if (!rows.length) return null;
  return <>
    <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>{t('timeline.previous')}</Button>
    {open && <Modal title={t('timeline.previous')} description={t('timeline.previousNote')}
      onClose={() => setOpen(false)} t={t}>
      {rows.map(row => <article key={row.id} className={styles.previousRow} data-bot-main-legacy={row.id}>
        {row.sentText && <><h3>{t('timeline.sent')}</h3><div className={styles.verbatim}>{row.sentText}</div></>}
        <h3>{bot.name} · Codex</h3>
        {row.output && <div className={styles.verbatim}>{row.output}</div>}
        {(row.state !== 'completed' || !row.output) && <span>{row.state === 'completed'
          ? t('timeline.unavailable') : t(`timeline.${row.state}`)}</span>}
      </article>)}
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
    if (event.type === 'command/done' && event.data.text === mainChatCommand + ':' + event.data.commandId) {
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
  const read = createReader(actions);
  ctx.effect(() => ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
    name: 'conversation.session.header.utilities', id: 'dsh-bot-previous-codex', locale: 'dsh-bot',
  }, function History({ sessionId, t }: PropsRuntime<'conversation.session.header.utilities'> & Locale) {
    const { entries } = useSyncExternalStore(catalog.observe, catalog.getSnapshot);
    const bot = entries.find(entry => entry.status?.mainSessionId === sessionId)?.bot;
    return bot && sessionId ? <PreviousChat key={JSON.stringify([bot.id, bot.createdAt, sessionId])}
      bot={bot} sessionId={sessionId} read={read} t={t}/> : null;
  })), 'dsh-bot: previous Codex conversations');
  ctx.inject(['uiConversation'], scope => {
    scope.effect(() => scope.slots.inject('conversation.chat.node', () => scope.effect(function* () {
      yield scope.slots.register({ name: 'conversation.chat.node', key: 'dsh-bot-main-turn', locale: 'dsh-bot' },
        function Turn({ node, sessionId, t }: PropsRuntime<'conversation.chat.node', 'dsh-bot-main-turn'> & Locale) {
          const { entries } = useSyncExternalStore(catalog.observe, catalog.getSnapshot);
          const bot = entries.find(entry => entry.status?.mainSessionId === sessionId)?.bot;
          if (!bot || !sessionId) return null;
          return <MainChatRow key={JSON.stringify([bot.id, bot.createdAt, sessionId, node.data.commandId])}
            bot={bot} sessionId={sessionId} commandId={node.data.commandId} read={read} t={t} />;
        });
      yield scope.uiConversation.events.register(mainTurn);
    }, 'dsh-bot: native main chat replies')), 'dsh-bot: native main chat timeline');
  });
}
