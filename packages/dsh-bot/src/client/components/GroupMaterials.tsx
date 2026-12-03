import { useEffect, useRef, useState } from 'react';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import { groupKey, type GroupView } from '../../shared/groups.js';
import { unwrapGroup, type GroupActions } from '../groups-state.js';
import styles from '../styles/groups.module.css';

/** First line of a question, short enough to tell two results by the same member apart. */
function excerpt(text: string, limit = 28) {
  const line = text.trim().split(/\r?\n/u)[0] ?? '';
  return [...line].length > limit ? `${[...line].slice(0, limit).join('')}…` : line;
}

/** Public results and shared inputs of one group, read from an already loaded view. */
export function GroupMaterialsList({ view, actions, t }: { view: GroupView; actions: GroupActions } & PropsLocale<'dsh-bot'>) {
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
    {!results.length && !inputs.length && <p className={styles.modeHint}>{t('botMode.materialsEmpty')}</p>}
  </section>;
}
