import { useEffect, useRef, useState } from 'react';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import { groupKey, type GroupView } from '../../shared/groups.js';
import { readGroupPage, mergeGroupHistory } from '../group-history.js';
import { unwrapGroup, type GroupActions } from '../groups-state.js';
import styles from '../styles/groups.module.css';

/** First line of a question, short enough to tell two results by the same member apart. */
function excerpt(text: string, limit = 28) {
  const line = text.trim().split(/\r?\n/u)[0] ?? '';
  return [...line].length > limit ? `${[...line].slice(0, limit).join('')}…` : line;
}

/** Discard historical pages on a new group generation or a change of readers. */
export function GroupMaterialsList(props: { view: GroupView; actions: GroupActions } & PropsLocale<'dsh-bot'>) {
  const g = props.view.group;
  return <Materials key={JSON.stringify([g.id, g.createdAt, g.rootSessionId, g.membershipRevision])} {...props} />;
}
function Materials({ view: latest, actions, t }: { view: GroupView; actions: GroupActions } & PropsLocale<'dsh-bot'>) {
  const [history, setHistory] = useState<GroupView>();
  const view = history ? mergeGroupHistory(latest, history) : latest;
  const more = history?.hasEarlier ?? latest.hasEarlier;
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const lifecycle = useRef<AbortController | undefined>(undefined);
  useEffect(() => {
    const owner = new AbortController();
    lifecycle.current = owner;
    return () => owner.abort();
  }, []);
  const open = (action: (signal: AbortSignal) => Promise<unknown>) => {
    const signal = lifecycle.current?.signal;
    if (lock.current || !signal || signal.aborted) return;
    lock.current = true;
    setBusy(true);
    setFailed(false);
    void action(signal).catch(() => { if (!signal.aborted) setFailed(true); }).finally(() => {
      lock.current = false;
      if (!signal.aborted) setBusy(false);
    });
  };
  const key = groupKey(view.group);
  const loadOlder = () => open(async signal => {
    const beforeSeq = view.messages[0]?.seq;
    if (beforeSeq === undefined) throw new Error('Missing group message cursor');
    const page = await readGroupPage(actions.remote(), key, {
      scope: 'messages', beforeSeq, throughSeq: history?.latest?.seq ?? latest.latest?.seq,
    }, signal);
    if (signal.aborted) return;
    if (page.hasEarlier && (page.messages[0]?.seq ?? beforeSeq) >= beforeSeq) throw new Error('Invalid group message cursor');
    setHistory({ ...mergeGroupHistory(page, view), latest: history?.latest ?? latest.latest });
  });
  const locale = t('activity.locale');
  const results = view.deliveries.flatMap(delivery => {
    const message = view.messages.find(row => row.id === delivery.outputMessageId);
    if (delivery.state !== 'completed' || !message) return [];
    const turn = view.turns.find(row => row.id === delivery.turnId);
    const question = view.messages.find(row => row.id === turn?.inputMessageId)?.text ?? '';
    return [{ delivery, message, question: excerpt(question) }];
  });
  const inputs = view.messages.filter(message => message.authorKind === 'user' || message.attachments?.length);
  return <section aria-busy={busy} data-group-materials="">
    {failed && <p role="alert">{t('activity.openError')}</p>}
    {results.length > 0 && <section className={styles.materialResults}><h4>{t('botMode.results')}</h4>{results.map(({ delivery, message, question }) =>
      <Button key={delivery.id} disabled={busy} variant="ghost" data-group-result={delivery.id}
        onClick={() => open(signal => actions.openRun(key, delivery.turnId, signal, { messageId: message.id, seq: message.seq }))}>
        <span className={styles.materialResultLabel}>
          <span>{t('botMode.resultBy', { name: message.speaker?.name ?? view.group.name })}</span>
          <small>{[question, new Date(message.at).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })].filter(Boolean).join(' · ')}</small>
        </span>
      </Button>)}</section>}
    {inputs.length > 0 && <section className={styles.materialInputs}><h4>{t('botMode.inputs')}</h4>{inputs.map(message => <article key={message.id}>
      {message.authorKind === 'user' && <p>{message.text}</p>}
      {message.attachments?.map(attachment => <Button key={attachment.attachment.attachmentId} variant="ghost" disabled={busy}
        onClick={() => open(async () => unwrapGroup(await actions.remote().openAttachment(key, message.id, attachment.attachment.attachmentId)))}>
        {attachment.type === 'file' ? attachment.attachment.name : t('groups.attachments')}
      </Button>)}
    </article>)}</section>}
    {more && <Button disabled={busy} variant="ghost" data-group-earlier-materials="" onClick={loadOlder}>
      {t(busy ? 'groups.loading' : 'groups.older')}
    </Button>}
    {!more && !results.length && !inputs.length && <p className={styles.modeHint}>{t('botMode.materialsEmpty')}</p>}
  </section>;
}
