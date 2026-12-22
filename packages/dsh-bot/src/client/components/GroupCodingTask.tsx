import { useEffect, useRef, useState } from 'react';
import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { groupKey, type GroupView } from '../../shared/groups.js';
import type { BotRecord } from '../../shared/schema.js';
import type { DispatchOperation, DispatchPage } from '../../shared/external-dispatch.js';
import type { DispatchActions } from './ExternalDispatch.js';
import { codexSetupError } from '../main-chat-draft.js';
import styles from '../styles/groups.module.css';

type Props = PropsLocale<'dsh-bot'> & { view: GroupView; bots: readonly BotRecord[]; actions: DispatchActions };

export function GroupCodingTask(props: Props) {
  const { view, bots } = props;
  return <>{view.members.map(m => {
    const bot = bots.find(b => b.id === m.bot.botId && b.createdAt === m.bot.botCreatedAt);
    return m.enabled && !m.removedAt && bot?.allowedExecutors?.includes('codex')
      ? <MemberTask {...props} key={m.id} memberId={m.id} bot={bot} /> : null;
  })}</>;
}

function MemberTask({ view, actions, bot, memberId, t }: Props & { bot: BotRecord; memberId: string }) {
  const [page, update] = useState<DispatchPage>();
  const [busy, setBusy] = useState(false);
  const [issue, error] = useState<ReturnType<typeof codexSetupError> | 'groupCode.error'>();
  const lock = useRef(false);
  const [owner] = useState({ botId: bot.id, botCreatedAt: bot.createdAt });
  const [group] = useState({ ...groupKey(view.group), membershipRevision: view.group.membershipRevision, memberId });
  const serial = useRef(0);
  useEffect(() => {
    let live = true;
    const load = async () => {
      const token = ++serial.current;
      try {
        const scoped = await actions.request(owner, { op: 'list', group });
        if (live && token === serial.current) update(scoped);
      } catch { if (live && token === serial.current) update(undefined); }
    };
    void load();
    const off = actions.watch(load);
    return () => { live = false; off(); };
  }, [actions, group, owner]);
  async function perform(op: DispatchOperation) {
    if (lock.current) return;
    lock.current = true; setBusy(true); error(undefined);
    try {
      await actions.request(owner, op);
      ++serial.current;
      update(await actions.request(owner, { op: 'list', group }));
    } catch (reason) { error(codexSetupError(reason) ?? 'groupCode.error'); }
    finally { lock.current = false; setBusy(false); }
  }
  if (!page?.rows.some(row => row.state !== 'expired')) return null;
  return <details className={styles.codingTask}>
    <summary>{bot.name} · {t('groupCode.title')}</summary>
    {issue && <p role="alert">{t(issue)}</p>}
    {page?.rows.filter(r => r.state !== 'expired').map(row => <article key={row.id}>
      <strong>{bot.name} · Codex · {t(`dispatch.${row.state}`)}</strong> <code>{row.directory}</code>
      {['running','accepted'].includes(row.state) && <Button size="sm" disabled={busy} onClick={() => void perform({ op:'cancel', id:row.id })}>{t('engine.stop')}</Button>}
      {row.state === 'failed' && <p>{t('groupCode.failed')}</p>}
      {row.output && <pre>{row.output}</pre>}
    </article>)}
  </details>;
}
