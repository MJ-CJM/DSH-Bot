import type { Context } from '@deepseek-ai/cordis';
import type { ChatNode } from '@deepseek-ai/dsh-client-ui-chat/client';
import type { ConversationNodeDefinition } from '@deepseek-ai/dsh-client-ui-conversation/client';
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import { useEffect, useState } from 'react';
import { channelTitle } from './channel-label.js';
import { refreshChannelRoutes, watchChannelRoutes } from './channel-refresh.js';
import { chatMarker, syncCommand, transcriptId, type TranscriptTurn } from '../shared/channel-chat.js';
import { useStyleSheet } from './use-style-sheet.js';
import css from './styles/channel-transcript.module.css?inline';
import styles from './styles/channel-transcript.module.css';

type Locale = PropsLocale<'dsh-bot'>;
declare module '@deepseek-ai/dsh-client-ui-chat/client' {
  interface ChatNodeDataMap {
    'dsh-bot-channel-turn': { key: string };
  }
}
export const channelMessage: ConversationNodeDefinition<string> = {
  kind: 'dsh-bot-channel-turn',
  target: 'chat',
  match(event) {
    if (event.type === 'command/run' && event.data.name === syncCommand)
      return { id: event.data.commandId, role: 'start', exclusive: true };
    if (
      event.type === 'command/done' &&
      event.data.text?.startsWith(`${syncCommand}:`) &&
      /^[a-f0-9]{64}$/.test(event.data.text.slice(syncCommand.length + 1))
    )
      return { id: event.data.commandId, role: 'update', exclusive: true };
    if (event.type !== 'user/message') return null;
    const marker = chatMarker.safeParse(event.data.source);
    if (!marker.success) return null;
    return { id: marker.data.key, role: 'start', exclusive: true };
  },
  start: (c) => c.id,
  update: (c) => c.id,
  buildViewNode(c): ChatNode<'dsh-bot-channel-turn'> | null {
    const anchor = c.start ?? c.matches[0];
    const result = c.matches.find((m) => m.event.type === 'command/done')?.event;
    const key =
      anchor?.event.type === 'user/message'
        ? c.id
        : result?.type === 'command/done'
          ? result.data.text?.slice(syncCommand.length + 1)
          : undefined;
    return anchor && key
      ? {
          key: c.key,
          id: c.id,
          kind: 'dsh-bot-channel-turn',
          target: 'chat',
          anchorSeq: Number(anchor.event.seq),
          location: anchor.location,
          visibility: 'visible',
          groupTree: 'input',
          data: { key },
        }
      : null;
  },
};

type Snapshot = TranscriptTurn | 'missing' | 'error' | 'loading';
type Listener = (row: Snapshot) => void;
type Read = (sessionId: string, keys: string[]) => Promise<TranscriptTurn[]>;
// Only mounted messages are requested. Coalesce simultaneous mounts and
// poll unsettled turns together without a timer per message.
export function transcriptSource(read: Read) {
  const sessions = new Map<string, Map<string, Set<Listener>>>();
  const dirty = new Map<string, Set<string>>();
  // When Desktop restores its last tab the timeline can mount before the
  // Host has registered its owner-only Remote. Retry that read in batches.
  // An authoritative empty response (expired or unbound) is never retried.
  let failures = new WeakMap<Set<Listener>, number>();
  let timer: ReturnType<typeof setTimeout> | undefined,
    loading = false,
    closed = false;
  const schedule = (ms: number) => {
    if (closed || loading || !dirty.size) return;
    if (timer && ms) return;
    clearTimeout(timer);
    timer = setTimeout(() => void flush(), ms);
  };
  function request(id: string, key: string) {
    if (closed || !sessions.get(id)?.has(key)) return;
    const keys = dirty.get(id) ?? new Set<string>();
    keys.add(key);
    dirty.set(id, keys);
  }
  async function flush() {
    timer = undefined;
    loading = true;
    const batch = Array.from(dirty);
    dirty.clear();
    const pending: [string, string][] = [];
    for (const [id, keys] of batch) {
      const subscriptions = sessions.get(id);
      if (!subscriptions) continue;
      const list = Array.from(keys);
      for (let i = 0; i < list.length && !closed; i += 24) {
        const chunk = list.slice(i, i + 24).filter((k) => subscriptions.has(k));
        if (!chunk.length) continue;
        const result = await read(id, chunk).catch(() => null);
        if (closed || sessions.get(id) !== subscriptions) continue;
        for (const key of chunk) {
          const listeners = subscriptions.get(key);
          if (!listeners) continue;
          const row = result?.find((r) => r.key === key);
          const misses = result ? 0 : (failures.get(listeners) ?? 0) + 1;
          if (misses) failures.set(listeners, misses);
          else failures.delete(listeners);
          const trying = misses > 0 && misses <= 12;
          if (row?.pending || trying) pending.push([id, key]);
          for (const notify of listeners) notify(row ?? (result ? 'missing' : trying ? 'loading' : 'error'));
        }
      }
    }
    loading = false;
    const immediate = dirty.size > 0;
    for (const [id, key] of pending) request(id, key);
    schedule(immediate ? 0 : 1500);
  }
  return {
    subscribe(id: string, key: string, notify: Listener) {
      const messages = sessions.get(id) ?? new Map<string, Set<Listener>>();
      const listeners = messages.get(key) ?? new Set<Listener>();
      listeners.add(notify);
      messages.set(key, listeners);
      sessions.set(id, messages);
      request(id, key);
      schedule(0);
      return () => {
        listeners.delete(notify);
        if (!listeners.size) messages.delete(key);
        if (!messages.size) sessions.delete(id);
      };
    },
    refresh() {
      failures = new WeakMap();
      for (const [id, items] of sessions) for (const key of items.keys()) request(id, key);
      schedule(0);
    },
    close() {
      closed = true;
      clearTimeout(timer);
      sessions.clear();
      dirty.clear();
    },
  };
}
type Source = ReturnType<typeof transcriptSource>;

export function ChannelExchange({ source, id, entry, t }: Locale & { source: Source; id: string; entry: string }) {
  useStyleSheet('channel-transcript', css);
  const [row, update] = useState<Snapshot>('loading');
  useEffect(() => source.subscribe(id, entry, update), [source, id, entry]);
  const route = typeof row !== 'string' && row.route;
  useEffect(() => {
    if (route) refreshChannelRoutes(id);
  }, [route, id]);
  if (row === 'error')
    return (
      <p role="status">
        {t('channels.disabledTranscript')}{' '}
        <button type="button" onClick={source.refresh}>
          {t('channels.retryTranscript')}
        </button>
      </p>
    );
  if (typeof row === 'string')
    return (
      <p role="status" className={styles.note}>
        {t(row === 'loading' ? 'channels.loadingTranscript' : 'channels.noTranscript')}
      </p>
    );
  const timestamp = (at: number) => (
    <time dateTime={new Date(at).toISOString()}>{new Date(at).toLocaleString(t('activity.locale'))}</time>
  );
  return (
    <article
      data-channel-exchange={row.desktop ? 'desktop' : 'incoming'}
      data-channel-scope={row.topic ? 'topic' : row.kind}
      className={styles.turn}
    >
      <div className={styles.incoming}>
        <small>
          <bdi>{row.desktop ? t('channels.fromDesktop') : row.name || t('channels.speaker')}</bdi>
          {row.channel && (
            <>
              {' '}
              · <bdi>{channelTitle(t, row.channel)}</bdi>
            </>
          )}
          {' · '}
          {t(
            row.kind === 'dm' ? 'channels.channel.dm' : row.topic ? 'channels.channel.topic' : 'channels.channel.group'
          )}
          {' · '}
          {timestamp(row.at)}
        </small>
        <div className={styles.bubble} dir="auto">
          {row.text}
        </div>
        {row.desktop && row.desktop !== 'sent' && (
          <small role="status">
            {t(row.desktop === 'unknown' || row.desktop === 'refused' ? 'channels.echoFailed' : 'channels.echoing')}
          </small>
        )}
        {route && (
          <button type="button" className={styles.resume} onClick={() => refreshChannelRoutes(id, route)}>
            {t('channels.continue')}
          </button>
        )}
      </div>
      <div className={styles.replies}>
        <small>
          <strong>
            <bdi>{row.bot}</bdi>
          </strong>{' '}
          · {row.ticket && `${row.ticket} · `}
          {t(`channels.state.${row.state}`)} · {t(`channels.delivery.${row.delivery}`)}
        </small>
        {row.replies.map((r) => (
          <div className={styles.reply} key={r.phase}>
            <div dir="auto">{r.text}</div>
            {timestamp(r.at)}
          </div>
        ))}
        {row.delivery === 'unknown' && <p className={styles.note}>{t('channels.unknownHint')}</p>}
      </div>
    </article>
  );
}

export function registerChannelTranscript(ctx: Context) {
  const source = transcriptSource(async (sessionId, keys) => {
    const remote = ctx.get('remote.dshBot.channels');
    if (!remote) throw new Error('unavailable');
    const result = await remote.transcript({ sessionId, keys });
    if (!result.ok) throw result.error;
    return result.value;
  });
  ctx.effect(() => {
    const unwatch = watchChannelRoutes((id) => {
      if (!id) source.refresh();
    });
    window.addEventListener?.('focus', source.refresh);
    return () => {
      window.removeEventListener?.('focus', source.refresh);
      unwatch();
      source.close();
    };
  }, 'dsh-bot: channel timeline source');
  ctx.effect(
    () =>
      ctx.slots.inject('conversation.composer', () =>
        ctx.slots.register(
          {
            name: 'conversation.composer',
            locale: 'dsh-bot',
            priority: -35,
            select: (owner) => (transcriptId.safeParse(owner.sessionId).success ? { id: owner.sessionId } : null),
          },
          function ArchivedTranscript({ t }: Locale) {
            useStyleSheet('channel-transcript', css);
            return (
              <p className={styles.info} data-channel-transcript="">
                {t('channels.transcriptHelp')}
              </p>
            );
          }
        )
      ),
    'dsh-bot: archived Feishu transcript'
  );
  ctx.inject(['uiConversation'], (scope) => {
    scope.effect(
      () =>
        scope.slots.inject('conversation.chat.node', () =>
          scope.effect(function* () {
            yield scope.slots.register(
              { name: 'conversation.chat.node', key: 'dsh-bot-channel-turn', locale: 'dsh-bot' },
              function Turn({
                node,
                sessionId,
                t,
              }: PropsRuntime<'conversation.chat.node', 'dsh-bot-channel-turn'> & Locale) {
                if (!sessionId) return null;
                return (
                  <ChannelExchange
                    key={`${sessionId}:${node.data.key}`}
                    id={sessionId}
                    entry={node.data.key}
                    t={t}
                    source={source}
                  />
                );
              }
            );
            yield scope.uiConversation.events.register(channelMessage);
          }, 'dsh-bot: channel message view')
        ),
      'dsh-bot: channel timeline'
    );
  });
}
