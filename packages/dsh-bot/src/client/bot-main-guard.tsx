import { useEffect, useState } from 'react';
import type { Context } from '@deepseek-ai/cordis';
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client';
import type { ComposerChainProps } from '@deepseek-ai/dsh-client-ui-conversation/client';
import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import type { BotCatalog } from './state.js';
import type { BotRecord } from '../shared/schema.js';
import { useStyleSheet } from './use-style-sheet.js';
import styles from './styles/groups.module.css';
import css from './styles/groups.module.css?inline';

export function unavailableBotMain(
  owner: Pick<ComposerChainProps, 'sessionId' | 'pendingInteraction'>,
  entries: ReturnType<BotCatalog['getSnapshot']>['entries'],
  preset?: string | null,
) {
  if (!owner.sessionId || owner.pendingInteraction) return null;
  const entry = entries.find(({ status }) => status?.boundMainSessionId === owner.sessionId || status?.mainSessionId === owner.sessionId);
  const status = entry?.status;
  if (!status) return null;
  return status.mainSessionState === 'unavailable' || (preset && preset !== status.presetId) ? { botId: entry.bot.id } : null;
}

/** One entry per Bot (#92): another conversation in a Bot's mode points to that Bot's main conversation.
 * A blank one (no message yet, e.g. a new conversation switched in the native mode picker) opens the
 * main conversation at once; one with history stays readable behind a card. A Bot without a main
 * conversation gets neither: its first conversation becomes the main one. A delegated child session
 * keeps its native composer so the person can add to the running task. A main that no longer opens
 * points to recovery (refresh, or a new main conversation from the Bot profile) instead. */
export function otherBotConversation(
  owner: Pick<ComposerChainProps, 'sessionId' | 'pendingInteraction'>,
  entries: ReturnType<BotCatalog['getSnapshot']>['entries'],
  preset?: string | null,
  blank = false,
  child = false,
) {
  if (!owner.sessionId || owner.pendingInteraction || !preset || child) return null;
  const entry = entries.find(({ status }) => status?.presetId === preset);
  const main = entry?.status?.boundMainSessionId ?? entry?.status?.mainSessionId;
  if (!entry || !main || main === owner.sessionId) return null;
  return { botId: entry.bot.id, sessionId: owner.sessionId, blank, unavailable: entry.status?.mainSessionState === 'unavailable' };
}

/** A known Bot main with an unconfirmed identity, or another conversation in a Bot's mode, receives a
 * pointer composer instead of the native one. Native approvals keep their own seat. */
export function registerBotMainGuard(ctx: Context, catalog: BotCatalog, onDetails: (botId: string) => void,
  onOpenMain: (bot: Pick<BotRecord, 'id' | 'createdAt'>) => Promise<void>) {
  ctx.effect(() => ctx.slots.inject('conversation.composer', () => ctx.slots.register({
    name: 'conversation.composer', locale: 'dsh-bot', priority: -15, select: owner => {
      const sessions = ctx.get('sessions') as unknown as ISessions | undefined;
      const preset = owner.sessionId && sessions?.list.getSnapshot().byId[owner.sessionId]?.projectionValues?.agentPreset;
      return unavailableBotMain(owner, catalog.getSnapshot().entries, preset ?? undefined);
    },
  }, ({ matched, t }: { matched: { botId: string } } & PropsLocale<'dsh-bot'>) => {
    useStyleSheet('groups', css);
    return <section className={`${styles.panel} ${styles.workspace} ${styles.fallbackComposer}`} data-bot-main-unavailable={matched.botId}>
      <div className={styles.fallbackCard}>
        <p role="status" className={styles.fallbackMessage}>{t('chat.identityUnavailable')}</p>
        <div className={styles.bar}>
          <Button variant="outline" size="sm" onClick={() => { void catalog.refresh(); }}>{t('bots.refresh')}</Button>
          <Button variant="ghost" size="sm" onClick={() => onDetails(matched.botId)}>{t('chat.profile')}</Button>
        </div>
      </div>
    </section>;
  },
  )), 'dsh-bot: scoped unavailable Bot composer');
  // A blank conversation opens the main one once per selection, even if this registration is replaced
  // meanwhile. DSH reuses the same blank id for later new conversations, so the record is per Bot and
  // cleared when the conversation stops matching (back to another mode). It also keeps a failed jump: a card
  // remounted by a catalog change shows the retry state, not "opening" without a jump (review on #92).
  const autoOpened = new Map<string, { botId: string; failed: boolean }>();
  const jumpChanged = new Set<() => void>();
  const registerOther = () => ctx.slots.inject('conversation.composer', () => ctx.slots.register({
    name: 'conversation.composer', locale: 'dsh-bot', priority: -15, select: owner => {
      const sessions = ctx.get('sessions') as unknown as ISessions | undefined;
      const row = owner.sessionId ? sessions?.list.getSnapshot().byId[owner.sessionId] : undefined;
      const matched = otherBotConversation(owner, catalog.getSnapshot().entries, row?.projectionValues?.agentPreset ?? undefined,
        row?.blank, Boolean(row?.parentId || row?.origin === 'subagent'));
      if (owner.sessionId && (!matched?.blank || matched.unavailable)) autoOpened.delete(owner.sessionId);
      return matched;
    },
  }, ({ matched, t }: { matched: NonNullable<ReturnType<typeof otherBotConversation>> } & PropsLocale<'dsh-bot'>) => {
    useStyleSheet('groups', css);
    const bot = catalog.getSnapshot().entries.find(entry => entry.bot.id === matched.botId)?.bot;
    const [, rerender] = useState(0);
    useEffect(() => {
      const changed = () => rerender(count => count + 1);
      jumpChanged.add(changed);
      return () => { jumpChanged.delete(changed); };
    }, []);
    const record = autoOpened.get(matched.sessionId);
    const failed = record?.botId === matched.botId && record.failed;
    const opening = matched.blank && !matched.unavailable && !failed;
    useEffect(() => {
      // Picking a Bot in a new conversation goes straight to that Bot's one conversation.
      if (!opening || !bot || autoOpened.get(matched.sessionId)?.botId === bot.id) return;
      const sessionId = matched.sessionId, mine = { botId: bot.id, failed: false };
      autoOpened.set(sessionId, mine);
      // A failed jump leaves the opening state, in whichever card shows this selection; the button below retries.
      // Only this jump's own record changes: a late failure of an earlier jump to the same Bot must not mark a
      // later one, still running, as failed (review on #92).
      void onOpenMain(bot).catch(() => {
        if (autoOpened.get(sessionId) !== mine) return;
        autoOpened.set(sessionId, { ...mine, failed: true });
        for (const changed of [...jumpChanged]) changed();
      });
    }, [bot, opening, matched.sessionId]);
    if (!bot) return null;
    if (matched.unavailable) return <section className={`${styles.panel} ${styles.workspace} ${styles.fallbackComposer}`} data-bot-other-conversation={bot.id} data-bot-main-unavailable={bot.id}>
      <div className={styles.fallbackCard}>
        <p role="status" className={styles.fallbackMessage}>{t('chat.mainUnavailable', { name: bot.name })}</p>
        <div className={styles.bar}>
          <Button variant="outline" size="sm" onClick={() => { void catalog.refresh(); }}>{t('bots.refresh')}</Button>
          <Button variant="ghost" size="sm" onClick={() => onDetails(bot.id)}>{t('chat.profile')}</Button>
        </div>
      </div>
    </section>;
    return <section className={`${styles.panel} ${styles.workspace} ${styles.fallbackComposer}`} data-bot-other-conversation={bot.id}>
      <div className={styles.fallbackCard}>
        <p role="status" className={styles.fallbackMessage}>{t(opening ? 'chat.openingMain' : 'chat.notMain', { name: bot.name })}</p>
        <div className={styles.bar}>
          <Button variant="primary" size="sm" onClick={() => { void onOpenMain(bot).catch(() => onDetails(bot.id)); }}>
            {t('sidebar.newSession', { name: bot.name })}
          </Button>
        </div>
      </div>
    </section>;
  },
  ));
  // Chain selection runs when the Conversation renders, and at startup the Bot catalog usually arrives
  // after the first render (desktop 2026-12-09: the open side conversation kept its native composer).
  // Replace the registration when the Bot-to-main mapping changes so the open conversation selects again.
  const mapping = () => JSON.stringify(catalog.getSnapshot().entries.map(({ status }) =>
    [status?.presetId, status?.boundMainSessionId ?? status?.mainSessionId, status?.mainSessionState]));
  ctx.effect(() => {
    let seen = mapping(), release = registerOther();
    // watch is passive: it must not start a Bot list read or a polling lease of its own.
    const off = catalog.watch?.(() => {
      const next = mapping();
      if (next === seen) return;
      seen = next; release(); release = registerOther();
    }) ?? (() => {});
    return () => { off(); release(); };
  }, 'dsh-bot: other Bot conversation composer');
}
