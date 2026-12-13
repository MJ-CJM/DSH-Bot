import { useEffect, useRef, useState } from 'react';
import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import type { GroupMethods } from '../../shared/groups-contract.js';
import { groupKey, type GroupRecord } from '../../shared/groups.js';
import { type BotKey, sameBot } from '../../shared/identity.js';
import { hasOperationCode } from '../../shared/operation-errors.js';
import type { BotRecord } from '../../shared/schema.js';
import { type GroupActions, unwrapGroup } from '../groups-state.js';
import styles from '../styles/groups.module.css';

type ExportSettings = Extract<Awaited<ReturnType<GroupMethods['getExportApprovalSettings']>>, { ok: true }>['value'];

export function GroupExportSettings({ group, actions, bots, onSaved, t }: {
  group: GroupRecord;
  actions: GroupActions;
  bots: readonly BotRecord[];
  onSaved(): Promise<unknown>;
} & PropsLocale<'dsh-bot'>) {
  const [settings, setSettings] = useState<ExportSettings>();
  const [selected, setSelected] = useState<{ bot: BotKey; settings: ExportSettings }>();
  const [problem, setProblem] = useState<'load' | 'changed' | 'save'>();
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const lock = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const confirmation = useRef<HTMLFieldSetElement>(null);
  const trigger = useRef<HTMLButtonElement>();
  const { id, createdAt, revision, membershipRevision } = group;
  // biome-ignore lint/correctness/useExhaustiveDependencies: Revisions and manual refresh invalidate the remote reader snapshot.
  useEffect(() => {
    const remote = actions.remote();
    if (!remote.getExportApprovalSettings) return;
    let current = true;
    setSettings(undefined);
    void remote.getExportApprovalSettings({ groupId: id, groupCreatedAt: createdAt }).then(unwrapGroup).then(value => {
      if (current) {
        setSettings(value);
        setProblem(previous => previous === 'load' ? undefined : previous);
      }
    }).catch(() => {
      if (current) setProblem(value => value ?? 'load');
    });
    return () => { current = false; };
  }, [actions, id, createdAt, revision, membershipRevision, attempt]);
  const nameOf = (bot: BotKey) => bots.find(row => row.id === bot.botId && row.createdAt === bot.botCreatedAt)?.name
    ?? settings?.readers.find(row => sameBot(row.bot, bot))?.name ?? bot.botId;
  const refresh = () => { setProblem(undefined); setAttempt(value => value + 1); };
  const update = async (change: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setProblem(undefined);
    setSelected(undefined);
    try {
      await change();
    } catch (error) {
      if (mounted.current) setProblem(hasOperationCode(error, 'conflict') ? 'changed' : 'save');
    } finally {
      if (mounted.current) setAttempt(value => value + 1);
      await Promise.allSettled([onSaved(), actions.catalog.refresh(), actions.messageView(groupKey(group)).refresh()]);
      lock.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  const save = (bot: BotKey, enabled: boolean, snapshot: ExportSettings) => update(async () => {
    unwrapGroup(await actions.remote().setExportApproval(groupKey(group), bot, enabled, snapshot.groupRevision, snapshot.membershipRevision));
  });
  const revokeRelay = (guest: BotKey, via: BotKey, snapshot: ExportSettings) => update(async () => {
    unwrapGroup(await actions.remote().revokeRelayApproval(groupKey(group), guest, via, snapshot.groupRevision, snapshot.membershipRevision));
  });
  const saveAll = (snapshot: ExportSettings) => {
    const targets = snapshot.eligibleBots.filter(bot => !snapshot.enabledBots.some(row => sameBot(row, bot)));
    if (!snapshot.canEnable || !targets.length) return;
    return update(async () => {
      let revision = snapshot.groupRevision;
      const membershipRevision = snapshot.membershipRevision;
      for (const bot of targets) {
        const updated = unwrapGroup(
          await actions.remote().setExportApproval(groupKey(group), bot, true, revision, membershipRevision),
        );
        revision = typeof updated?.revision === 'number' ? updated.revision : revision + 1;
      }
    });
  };
  const confirm = selected && settings && selected.settings.groupRevision === settings.groupRevision &&
    selected.settings.membershipRevision === settings.membershipRevision && settings.canEnable ? selected : undefined;
  useEffect(() => { if (confirm) confirmation.current?.focus(); }, [confirm]);
  const members = settings ? [...settings.eligibleBots, ...settings.enabledBots.filter(bot =>
    !settings.eligibleBots.some(member => sameBot(bot, member)))] : [];
  const unenabledBots = settings ? settings.eligibleBots.filter(bot =>
    !settings.enabledBots.some(row => sameBot(row, bot))) : [];
  return <section className={styles.exportPolicySettings} aria-label={t('groups.export.policies')} data-group-export-settings={id}>
    <div className={styles.exportPolicyHeader}>
      <h4>{t('groups.export.policies')}</h4>
      {settings?.canEnable && unenabledBots.length > 0 && (
        <Button type="button" variant="outline" size="sm" data-export-policy-enable-all="" disabled={busy}
          onClick={() => { void saveAll(settings); }}>{t('groups.export.policyEnableAll')}</Button>
      )}
    </div>
    <p>{t('groups.export.policyFutureOnly')}</p>
    {problem && <p role="alert">{t(problem === 'changed' ? 'groups.export.policyChanged' : problem === 'save' ? 'groups.export.policySaveFailed' : 'groups.export.policyLoadFailed')} <Button variant="ghost" size="sm" type="button" disabled={busy} onClick={refresh}>{t('bots.refresh')}</Button></p>}
    {!settings && !problem && <p role="status">{t('groups.loading')}</p>}
    {settings && <>
      {!settings.canEnable && <p role="status">{t('groups.export.policyUnavailable')}</p>}
      {settings.canEnable && members.length === 0 && <p>{t('groups.export.policyEmpty')}</p>}
      <ul className={styles.exportPolicyList}>
        {members.map(bot => {
          const enabled = settings.enabledBots.some(row => sameBot(row, bot));
          return <li key={JSON.stringify(bot)} data-export-policy-bot={bot.botId}>
            <span className={styles.exportPolicyMember}><strong>{nameOf(bot)}</strong><small>{t(enabled ? 'groups.export.enabled' : 'groups.export.policyOff')}</small></span>
            <Button type="button" variant="ghost" size="sm" data-export-policy-action="" disabled={busy || !enabled && !settings.canEnable}
              onClick={event => {
                if (enabled) void save(bot, false, settings);
                else { trigger.current = event.currentTarget; setSelected({ bot, settings }); }
              }}>
              {t(enabled ? 'groups.export.disable' : 'groups.export.policyEnable')}
            </Button>
          </li>;
        })}
      </ul>
      {Boolean(settings.relayApprovals?.length) && <>
        <h4>{t('groups.relay.approvals')}</h4>
        <p>{t('groups.relay.approvalsHint')}</p>
        <ul className={styles.exportPolicyList}>
          {settings.relayApprovals?.map(({ guest, via, toolsOnly, includeActivity }) => {
            const names = { guest: nameOf(guest), via: nameOf(via) };
            return <li key={JSON.stringify([guest, via])} data-relay-approval="" data-relay-guest={guest.botId} data-relay-via={via.botId}>
              <span className={styles.exportPolicyMember}>
                <strong>{t('groups.relay.always', names)}</strong>
                <small data-relay-scope={toolsOnly ? 'tools' : 'all'}>{t(toolsOnly ? 'groups.relay.scopeTools' : includeActivity ? 'groups.relay.scopeAll' : 'groups.relay.scopeLegacy')}</small>
              </span>
              <Button type="button" variant="ghost" size="sm" data-revoke-relay-approval="" disabled={busy}
                aria-label={t('groups.relay.revokeLabel', names)}
                onClick={() => { void revokeRelay(guest, via, settings); }}>{t('groups.relay.revoke')}</Button>
            </li>;
          })}
        </ul>
      </>}
    </>}
    {confirm && <fieldset ref={confirmation} tabIndex={-1} className={styles.exportPolicyConfirm} aria-label={t('groups.export.policyConfirm', { bot: nameOf(confirm.bot) })}>
      <p>{t('groups.export.policyReaders', { bot: nameOf(confirm.bot), members: confirm.settings.readers.map(row => row.name).join(t('groups.export.policyReaderSeparator')) })}</p>
      <Button type="button" size="sm" data-export-policy-confirm="" disabled={busy}
        onClick={() => { void save(confirm.bot, true, confirm.settings); }}>{t('groups.export.policyConfirm', { bot: nameOf(confirm.bot) })}</Button>
      <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => { setSelected(undefined); trigger.current?.focus(); }}>{t('groups.export.policyCancel')}</Button>
    </fieldset>}
  </section>;
}
