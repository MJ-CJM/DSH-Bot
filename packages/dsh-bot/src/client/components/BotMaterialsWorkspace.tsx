import { useEffect, useRef, useState } from 'react';
import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import type { WorkspaceSummary } from '../../shared/capabilities-contract.js';
import type { BotKey } from '../../shared/identity.js';
import type { BotRecord } from '../../shared/schema.js';
import type { BotCatalogEntry } from '../state.js';
import { WorkMaterials, type WorkMaterialsActions } from '../work-materials.js';
import { useStyleSheet } from '../use-style-sheet.js';
import { MainChatEngine } from './MainChatEngine.js';
import { mainChatState, useMainChatState } from '../main-chat-state.js';
import { BotFileBrowser } from './BotFileBrowser.js';
import type { FileOperation, FilePage } from '../../shared/bot-files.js';
import { RoleSection } from './RoleSection.js';
import styles from '../styles/bot-panel.module.css';
import css from '../styles/bot-panel.module.css?inline';

export interface MaterialsWorkspaceActions {
  dispatch?: import('./ExternalDispatch.js').DispatchActions;
  read(owner: BotKey): Promise<WorkspaceSummary>;
  files?(owner: BotKey, operation: FileOperation): Promise<FilePage>;
  watchFiles?(refresh: () => Promise<void>): () => void;
  work: WorkMaterialsActions;
  onSaveRole(bot: BotRecord, prefix: string, seenUnsavedAt?: number): Promise<void>;
  onDismissUnsavedRole(owner: BotKey, at: number): Promise<void>;
}

type WorkspaceProps = PropsLocale<'dsh-bot'> & {
  entry: BotCatalogEntry;
  actions: MaterialsWorkspaceActions;
  onMemory?(): void;
  onSkills?(): void;
  onSettings?(): void;
};
export function BotMaterialsWorkspace(props: WorkspaceProps) {
  if (props.actions.files) return <BotFileBrowser key={JSON.stringify([props.entry.bot.id, props.entry.bot.createdAt])}
    entry={props.entry} watch={props.actions.watchFiles} request={props.actions.files} onMemory={props.onMemory} onSettings={props.onSettings ?? props.onSkills} t={props.t} />;
  return <WorkspaceDiagnostics {...props} />;
}
/** Display runtime grants only in the owning Bot's live settings, never in generated files. */
export function ChatEngineProfile({ bot, sessionId, actions, t }: PropsLocale<'dsh-bot'> & {
  bot: BotRecord; sessionId: string; actions: NonNullable<MaterialsWorkspaceActions['dispatch']>;
}) {
  useStyleSheet('bot-panel', css);
  const store = mainChatState(actions, bot, sessionId);
  const { page, failed } = useMainChatState(store);
  const authorized = bot.allowedExecutors?.includes('codex') && page?.chatAvailable;
  const chat = authorized && page?.preference?.id === page?.chat?.id ? page?.chat : undefined;
  const sharing = (enabled: boolean, present: boolean) => {
    if (!present) return t('profile.notConfigured');
    if (!enabled) return t('profile.notShared');
    if (chat?.contextSent === undefined) return t('profile.authorized');
    return t(chat.contextSent ? 'profile.sharedOnFirstTurn' : 'profile.shareOnFirstTurn');
  };
  return <section className={styles.section} data-chat-engine-profile="">
    <div className={styles.sectionHeader}>
      <h3>{t('profile.engine')}</h3>
      {page && (page.preference || authorized)
        ? <MainChatEngine bot={bot} sessionId={sessionId} actions={actions} t={t} />
        : page ? <span>DSH</span> : failed
          ? <Button size="sm" variant="ghost" onClick={() => void store.refresh()}>{t('bots.refresh')}</Button>
          : <span role="status">{t('bots.loading')}</span>}
    </div>
    {failed && <p className={styles.warning} role="alert">{t('engine.connectError')}</p>}
    {page?.preference && !chat && <p className={styles.notice} role="status">{t(authorized ? 'engine.reconnect' : 'engine.codexUnavailable')}</p>}
    {chat && <>
      <dl className={styles.facts}>
        <dt>{t('profile.connectedModel')}</dt><dd>{chat.model}</dd>
        <dt>{t('dispatch.directory')}</dt><dd>{chat.directory}</dd>
        <dt>{t('timeline.access')}</dt><dd>{t(`dispatch.${chat.access}`)}</dd>
        <dt>{t('persona.title')}</dt><dd>{sharing(chat.includeRole, !!bot.persona.prefix)}</dd>
        <dt>{t('files.workInstructions')}</dt><dd>{sharing(chat.includeInstructions, !!bot.workInstructions)}</dd>
      </dl>
      <p className={styles.notice}>{t('profile.codexContext')}</p>
    </>}
  </section>;
}
export function WorkspaceDiagnostics({ entry, actions, onMemory, onSkills, t }: WorkspaceProps) {
  useStyleSheet('bot-panel', css);
  const { bot, status } = entry;
  const { id, createdAt } = bot;
  const sessionId = status?.mainSessionId;
  const [summary, setSummary] = useState<WorkspaceSummary>();
  const [failed, setFailed] = useState(false);
  const refresh = useRef<() => void>(undefined);
  useEffect(() => {
    let request = 0;
    const read = () => {
      const attempt = ++request;
      setSummary(undefined);
      setFailed(false);
      void actions.read({ botId: id, botCreatedAt: createdAt }).then(value => {
        if (attempt === request) setSummary(value.mainSessionId === sessionId ? value : { ...value, sessionModel: undefined });
      }, () => { if (attempt === request) setFailed(true); });
    };
    refresh.current = read;
    read();
    return () => { request++; refresh.current = undefined; };
  }, [actions, id, createdAt, sessionId]);
  const main = sessionId && summary?.mainSessionId === sessionId ? summary : undefined;
  const sessionModel = main?.sessionModel;
  const format = (route?: { provider: string; model: string }) => route ? `${route.provider} / ${route.model}` : t('profile.unknown');
  const owner = { botId: id, botCreatedAt: createdAt };
  return <section className={styles.section} data-bot-materials={id} aria-label={t('detail.materials')}>
    {!actions.files && <RoleSection bot={bot} unsaved={status?.unsavedRole} t={t}
      onSave={(prefix, seenAt) => actions.onSaveRole(bot, prefix, seenAt)}
      onDismiss={at => actions.onDismissUnsavedRole(owner, at)} />}
    <div className={styles.sectionHeader}><h3>{t('profile.execution')}</h3>
      <Button size="sm" variant="ghost" onClick={() => {
        refresh.current?.();
        if (actions.dispatch && sessionId) void mainChatState(actions.dispatch, bot, sessionId).refresh();
      }}>{t('bots.refresh')}</Button></div>
    {failed && <p role="alert">{t('profile.readError')}</p>}
    {!failed && !summary && <p role="status">{t('bots.loading')}</p>}
    {actions.dispatch && sessionId && <ChatEngineProfile bot={bot} sessionId={sessionId} actions={actions.dispatch} t={t} />}
    <dl className={styles.facts}>
      <dt>{t('profile.defaultEngine')}</dt><dd>DSH</dd>
      <dt>{t('profile.hostModel')}</dt><dd>{format(summary?.defaultModel)}</dd>
      <dt>{t('profile.botModel')}</dt><dd>{bot.model ? format(bot.model) : t('profile.inheritModel')}</dd>
      <dt>{t(sessionModel?.source === 'lastUsed' ? 'profile.lastUsed' : 'profile.nextModel')}</dt><dd>{format(sessionModel)}</dd>
    </dl>
    <h3>{t('profile.context')}</h3>
    <p className={styles.notice}>{t(bot.memory.enabled ? 'profile.memoryEnabled' : 'memory.disabled')} · {t('profile.contextScopes')}</p>
    <div className={styles.actions}>
      {onMemory && <Button variant="ghost" size="sm" onClick={onMemory}>{t('profile.memory')}</Button>}
      {onSkills && <Button variant="ghost" size="sm" onClick={onSkills}>{t('profile.skills')}</Button>}
    </div>
    <h3>{t('profile.instructions')}</h3>
    {summary && <><dl className={styles.facts}>
      <dt>{t('profile.sharedRoot')}</dt><dd>{summary.roots.root}</dd>
      <dt>{t('profile.homeLocation')}</dt><dd>{summary.homeLocation}</dd>
      {main?.sessionCwd && <><dt>{t('profile.sessionCwd')}</dt><dd>{main.sessionCwd}</dd></>}
    </dl><ul>{summary.roots.files.map(file => <li key={file.path}>
      <code>{file.path.slice(summary.roots.root.length + 1)}</code> · {t(`profile.file.${file.state}`)}
    </li>)}</ul></>}
    {!actions.files && <><h3>{t('taskSupport.title')}</h3>
    {sessionId ? <WorkMaterials scope={{ bot: owner }} sessionId={sessionId} actions={actions.work} bots={[bot]} t={t} />
      : <p className={styles.notice}>{t('botPanel.taskEmpty')}</p>}</>}
  </section>;
}
