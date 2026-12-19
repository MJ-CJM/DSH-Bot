import { useEffect, useMemo, useState } from 'react';
import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import type { DispatchPage, TurnPlan } from '../shared/external-dispatch.js';
import { payloadFingerprint, readDraft, reserveOperation, type Quotation } from './main-chat-draft.js';
import type { MainChatState } from './main-chat-state.js';
import styles from './styles/main-chat.module.css';

type Chat = NonNullable<DispatchPage['chat']>;
type Locale = PropsLocale<'dsh-bot'>;
type Preview = { operation: string; plan: TurnPlan };

export function useTurnMaterials(store: MainChatState, key: string, chat: Chat | undefined, text: string,
  quote: Quotation | undefined, paused: boolean) {
  const chatId = chat?.id, engine = chat?.runtime?.engine;
  const round = chat?.round, received = chat?.received;
  const draft = useMemo(() => ({ chatId, engine, round, received, text, quote }), [chatId, engine, round, received, text, quote]);
  const [skipped, setSkipped] = useState<{ draft: typeof draft; keys: string[] }>();
  const omit = skipped?.draft === draft ? skipped.keys : undefined;
  const request = useMemo(() => ({ draft, omit }), [draft, omit]);
  const [match, setMatch] = useState<{ request: typeof request; preview?: Preview; rechecked?: boolean }>();
  const current = match?.request === request ? match : undefined;
  const enabled = !!chat?.reviewRequired && !!text.trim() && !paused;
  useEffect(() => {
    if (skipped && skipped.draft !== draft) setSkipped(undefined);
    if (match && match.request !== request) setMatch(undefined);
  }, [draft, skipped, request, match]);
  useEffect(() => {
    if (!enabled || !chatId || current) return;
    let stale = false;
    const timer = setTimeout(async () => {
      try {
        const origin = readDraft(key);
        if (!origin || origin.pending || origin.target !== chatId) return;
        const operation = await reserveOperation(key, origin, await payloadFingerprint(text, quote, omit));
        if (stale) return;
        const { plan } = await store.materials({ op: 'planChat', engine, sessionId: store.sessionId, chatId,
          operationId: operation, text, receipt: quote, omit });
        if (!plan) throw new Error('Missing materials');
        if (!stale) setMatch({ request, preview: { plan, operation } });
      } catch {
        if (!stale) setMatch({ request });
      }
    }, 300);
    return () => { stale = true; clearTimeout(timer); };
  }, [store, key, enabled, current, request, chatId, engine, text, quote, omit]);
  return {
    omit, preview: current?.preview, failed: !!current && !current.preview,
    continuing: !!text.trim() && !current && !!chat?.contextSent && !!(chat.received || chat.restrictedHistory),
    rechecked: current?.rechecked,
    show: (preview: Preview) => setMatch({ request, preview, rechecked: true }),
    skip: (id: string) => setSkipped({ draft, keys: [...(omit ?? []), id].sort() }),
    restore: () => setSkipped(undefined),
  };
}

// A newly matched source must be approved on the visible button, including
// when the first Enter races the local lookup. A draft preview is never a grant.
export function canSendPlan(plan: TurnPlan, operation: string, previous?: Preview) {
  if (!previous) return plan.mode === 'direct';
  return previous.operation === operation && !!plan.stamp && previous.plan.stamp === plan.stamp &&
    previous.plan.mode === plan.mode;
}

export function TurnMaterials({ materials, chat, engine, busy, t }: Locale & {
  materials: ReturnType<typeof useTurnMaterials>; chat: Chat; engine: string; busy: boolean;
}) {
  const plan = materials.preview?.plan;
  const omitted = materials.omit?.length ?? 0;
  if (materials.failed) return <p role="status" className={styles.hint}>{t('materials.matchFailed')}</p>;
  // Retained sources belong in Session Materials, including during the debounce.
  // A rejected submit must still explain why no message was sent.
  const review = plan && plan.mode !== 'direct' && plan.mode !== 'continue';
  if (!omitted && !review && !materials.rechecked) return null;
  return <section className={styles.quoteChip} aria-live="polite">
    {materials.rechecked && !review && <p className={styles.hint}>{t('materials.rechecked')}</p>}
    {!!omitted && <div className={styles.quoteChipHeader}>
      <span>{t('materials.skipped', { count: omitted })}</span>
      <Button size="sm" variant="ghost" disabled={busy} onClick={materials.restore}>{t('materials.restore')}</Button>
    </div>}
    {!!plan?.added && <strong>{t('materials.new', { engine, count: plan.added })}</strong>}
    {plan?.memories?.map((content, i) => {
      const id = plan.keys?.[i];
      return <div key={id ?? content} className={styles.materialItem}>
        <p>{content}</p>
        {id && <Button size="sm" variant="outline" disabled={busy} onClick={() => materials.skip(id)}>{t('materials.omit')}</Button>}
      </div>;
    })}
    {!!plan?.initialSkills && <p className={styles.hint}>{t('materials.sendSkills', { engine, count: plan.initialSkills })}</p>}
    {review && plan.restrictedHistory && !chat.contextSent && <p className={styles.hint}>{t('materials.sendHistory',
      { engine, count: chat.historyCount ?? 0 })}</p>}
    {review && <details>
      <summary>{t('materials.raw')}</summary>
      <pre className={styles.quotePreview}>{plan.text}</pre>
    </details>}
  </section>;
}

function ReceivedMemories({ store, chat, t }: Locale & { store: MainChatState; chat: Chat }) {
  const [contents, setContents] = useState<string[]>();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    let stale = false;
    void store.materials({ op: 'readMaterials', sessionId: store.sessionId, chatId: chat.id })
      .then(page => { if (!stale) setContents(page.receivedMemories ?? []); })
      .catch(() => { if (!stale) setContents([]); });
    return () => { stale = true; };
  }, [store, chat.id, open]);
  return <details onToggle={e => {
    setOpen(e.currentTarget.open);
    if (!e.currentTarget.open) setContents(undefined);
  }}>
    <summary>{t('materials.receivedDetails')}</summary>
    {open && (contents?.length ? <pre className={styles.quotePreview}>{contents.join('\n')}</pre>
      : <p>{t(contents ? 'materials.readFailed' : 'bots.loading')}</p>)}
  </details>;
}

export function SessionMaterials({ store, chat, engine, plan, access, t }: Locale & {
  store: MainChatState; chat: Chat; engine: string; plan?: TurnPlan; access: string;
}) {
  const profile = [chat.includeRole && t('materials.profile'), chat.includeInstructions && t('materials.work'),
    !!chat.skillCount && t('materials.skills', { count: chat.skillCount })].filter(Boolean).join(' · ');
  return <div className={styles.sessionMaterials}>
    <strong>{engine} · {chat.account} · {chat.model}</strong>
    {chat.runtime?.engine !== 'acp' && <p>{chat.directory} · {access}</p>}
    <p>{chat.contextSent && chat.restrictedHistory
      ? t('materials.heldHistory', { engine, count: chat.historyCount ?? 0 })
      : t(chat.contextSent ? 'materials.loaded' : 'materials.planned', { count: chat.historyCount ?? 0 })}
      {profile && ` · ${profile}`}</p>
    {chat.restoreCount !== undefined && <p>{t('acp.restoreNotice')}</p>}
    <p>{t('materials.count', { selected: chat.memoryCount ?? 0, received: chat.received ?? 0 })}</p>
    {(chat.runtime?.engine !== 'acp' || chat.live) && <p>{t('materials.fileScope')}</p>}
    {!!chat.received && <ReceivedMemories key={chat.received} store={store} chat={chat} t={t} />}
    {(plan?.mode === 'direct' || plan?.mode === 'continue') && <details>
      <summary>{t('materials.raw')}</summary>
      <pre className={styles.quotePreview}>{plan.text}</pre>
    </details>}
    <p>{t('materials.restartHint')}</p>
  </div>;
}
