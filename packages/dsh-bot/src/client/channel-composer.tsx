import type { Context } from '@deepseek-ai/cordis';
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import { Button, IconSendOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives';
import { useEffect, useId, useRef, useSyncExternalStore } from 'react';
import { maxDesktopText, type SyncInput } from '../shared/channel-chat.js';
import { hasCredential } from '../shared/secrets.js';
import { Destination, LocalDestination, type DestinationProps } from './channel-destination.js';
import { inputFor } from './main-chat-handoff.js';
import { channelDraft } from './channel-draft.js';
import { watchChannelRoutes } from './channel-refresh.js';
import type { BotCatalog } from './state.js';
import styles from './styles/channel-composer.module.css';

type Locale = PropsLocale<'dsh-bot'>;
function Compose({ store, t, onSettings }: DestinationProps) {
  const { selected, routes, available, draft, focus } = useSyncExternalStore(store.subscribe, store.get);
  const field = useRef<HTMLTextAreaElement>(null);
  const help = useId();
  const recipient = routes.find((r) => r.id === selected);
  const text = draft.text;
  const sensitive = hasCredential(text);
  const limit = recipient?.maxText ?? maxDesktopText;
  const online = available && !!recipient && recipient.online !== false;
  const enabled = online && !draft.pending && !sensitive && text.trim() && text.length <= limit;
  const submit = () => {
    if (enabled) void store.send(selected);
  };
  useEffect(() => {
    if (focus) field.current?.focus();
  }, [focus]);
  return (
    <section
      data-channel-composer={recipient?.kind ?? 'disabled'}
      aria-busy={!!draft.pending}
      className={styles.composer}
    >
      <Destination store={store} t={t} onSettings={onSettings} help={help} />
      <textarea
        ref={field}
        rows={2}
        aria-describedby={help}
        aria-label={t('channels.prompt')}
        placeholder={t('channels.prompt')}
        value={text}
        readOnly={draft.pending}
        onChange={(e) => store.edit(selected, e.currentTarget.value)}
        onKeyDown={(e) => {
          if (
            e.key !== 'Enter' ||
            e.nativeEvent.isComposing ||
            e.keyCode === 229 ||
            e.shiftKey ||
            e.ctrlKey ||
            e.altKey ||
            e.metaKey
          )
            return;
          e.preventDefault();
          e.stopPropagation();
          if (!e.repeat) submit();
        }}
      />
      <div className={styles.bottom}>
        <div role="status">
          {sensitive ? (
            t('channels.secret')
          ) : !online ? (
            <button type="button" onClick={() => void store.refresh()}>
              {t('opt.refresh')}
            </button>
          ) : draft.failed ? (
            t('channels.sendFailed')
          ) : draft.pending ? (
            t('channels.sending')
          ) : text.length > limit - 100 ? (
            `${text.length} / ${limit}`
          ) : (
            t('channels.keyboard')
          )}
        </div>
        <Button
          data-channel-send=""
          size="sm"
          variant="primary"
          icon={<IconSendOutlineRegular size={14} />}
          disabled={!enabled}
          onClick={submit}
        >
          {t(recipient ? `channels.sendTo.${recipient.kind}` : 'channels.send')}
        </Button>
      </div>
    </section>
  );
}

export function registerChannelComposer(
  ctx: Context,
  catalog: BotCatalog,
  openSettings: (id: string, createdAt: number, channelId?: string) => void
) {
  const stores = new Map<string, Pick<DestinationProps, 'store' | 'onSettings'> & { identity: string }>();
  let reelect = () => {};
  const call = async (input: SyncInput) => {
    const result = await ctx.get('remote.dshBot.channels')?.sync(input);
    if (!result?.ok) throw new Error('unavailable');
    return result.value;
  };
  const lookup = (sessionId: string) => {
    const entry = catalog.getSnapshot().entries.find((row) => row.status?.mainSessionId === sessionId);
    if (!entry || !sessionId) return;
    const identity = JSON.stringify([entry.bot.id, entry.bot.createdAt]);
    const current = stores.get(sessionId);
    if (current?.identity === identity) return current;
    const store = channelDraft(
      sessionId,
      call,
      () => {
        const input = inputFor(ctx, sessionId)?.state.getSnapshot();
        return !!input && (!!input.draft || !!input.attachmentIds.length || input.phase !== 'plain');
      },
      () => reelect()
    );
    const { id, createdAt } = entry.bot;
    const binding = { identity, store, onSettings: (channelId?: string) => openSettings(id, createdAt, channelId) };
    stores.set(sessionId, binding);
    return binding;
  };
  ctx.effect(
    () =>
      ctx.slots.inject('conversation.composer', () => {
        const register = () =>
          ctx.slots.register(
            {
              name: 'conversation.composer',
              locale: 'dsh-bot',
              priority: -12,
              select: (owner) => {
                if (!owner.sessionId || owner.pendingInteraction) return null;
                return lookup(owner.sessionId)?.store.get().selected ? { id: owner.sessionId } : null;
              },
            },
            function Channel({ matched, t }: Locale & { matched: { id: string } }) {
              useSyncExternalStore(catalog.observe, catalog.getSnapshot);
              const binding = lookup(matched.id);
              return binding ? <Compose key={binding.identity} {...binding} t={t} /> : null;
            }
          );
        let remove = register();
        reelect = () => {
          const previous = remove;
          remove = register();
          previous();
        };
        return () => {
          reelect = () => {};
          remove();
          stores.clear();
        };
      }),
    'dsh-bot: Channel composer'
  );
  ctx.effect(
    () =>
      ctx.slots.inject('conversation.input.dock', () =>
        ctx.slots.register(
          {
            name: 'conversation.input.dock',
            id: 'dsh-bot-channel-route',
            locale: 'dsh-bot',
          },
          function Route({ sessionId, t }: PropsRuntime<'conversation.input.dock'> & Locale) {
            useSyncExternalStore(catalog.observe, catalog.getSnapshot);
            const binding = lookup(sessionId);
            const store = binding?.store;
            useEffect(() => {
              if (!store) return;
              const update = () => {
                void store.refresh();
              };
              let timer: ReturnType<typeof setTimeout> | undefined;
              let choice = 0;
              const stop = watchChannelRoutes((id, target) => {
                if (id && id !== sessionId) return;
                clearTimeout(timer);
                if (target === undefined) {
                  timer = setTimeout(update, 50);
                  return;
                }
                const ticket = ++choice;
                if (!target || store.get().routes.some((r) => r.id === target)) store.choose(target);
                else void store.refresh().then(() => {
                  if (ticket === choice) store.choose(target);
                });
              });
              update();
              window.addEventListener('focus', update);
              return () => {
                choice++;
                stop();
                clearTimeout(timer);
                window.removeEventListener('focus', update);
                store.leave();
              };
            }, [sessionId, store]);
            return binding ? <LocalDestination key={binding.identity} {...binding} t={t} /> : null;
          }
        )
      ),
    'dsh-bot: Channel Bot route'
  );
}
