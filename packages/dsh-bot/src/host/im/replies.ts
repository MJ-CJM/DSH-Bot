import { digest } from '../common/operations.js';
import type { DshBotRegistry } from '../registry.js';
import { desktopPrefix } from '../../shared/channel-chat.js';
import { hasCredential } from '../../shared/secrets.js';
import { assertAllowed, type ImService, type Row, type Store } from './contract.js';

export const receivedTask = (ticket: string) => `已接下 ${ticket}，完成后发在这里。要取消，请说「停止 ${ticket}」。`;
export const approvalRequired = '这项操作需要主人在桌面确认。';

export interface Delivery {
  record: Row;
  phase: NonNullable<Row['sendingPhase']> | 'desktop';
  text: string;
  check: () => void;
  signal: AbortSignal;
  im: ImService;
}
export type Sender = (d: Delivery) => Promise<void>;

export function managedSender(registry: DshBotRegistry): Sender {
  return async ({ record, check, phase, text, signal, im }) => {
    const outlets = registry.memoryOutlets;
    const event = record.event;
    assertAllowed(outlets && !hasCredential(text));
    const session = `${event.channel}-${record.session}`;
    const destination = `${event.channel}:${digest([event.fingerprint, event.conversation.kind, event.reply, record.generation, record.rule])}`;
    check();
    await outlets.inherit(session, {
      readers: [record.bot],
      originTrust: 'candidate',
      sourceVersions: [],
      grants: [],
      restrictions: [],
    });
    check();
    // The connector envelope already supports an exact external destination.
    // Keep the 0.9.1 persisted enum readable on rollback.
    const envelope = outlets.draft(
      'connector',
      record.bot,
      session,
      `${record.key}-${phase}`,
      { kind: 'external', destination },
      text
    );
    assertAllowed(
      !envelope.label.restrictions.length &&
        !envelope.label.sourceVersions.length &&
        !envelope.label.groupCopies?.length
    );
    const grant = outlets.checker.grants.issue(envelope.binding, text);
    const handle = await outlets.admit(envelope, grant, signal);
    await outlets.dispatch(
      handle,
      async (sent, abort) => {
        check();
        abort.throwIfAborted();
        assertAllowed(
          sent.content === text &&
            sent.binding.target.kind === 'external' &&
            sent.binding.target.destination === destination
        );
        const result = await im.replyChecked(event.botId, structuredClone(event.reply), text, {
          signal: abort,
          expectedFingerprint: event.fingerprint,
        });
        assertAllowed(result && typeof result === 'object' && 'sent' in result && result.sent === true);
      },
      signal,
      async () => check()
    );
  };
}

// An IM send and the domain's final message write cannot be atomic. Keep
// only the permitted text in the message, and only its hash in the receipt.
// A cold start can reconcile a completed POST without ever issuing a second.
export function settleDelivery(store: Store, row: Row): Row {
  if (row.delivery !== 'sending') return row;
  const { sendingPhase: phase, notice, ...rest } = row;
  const saved = phase && store.table('deliveries').get(digest([row.key, phase]));
  if (
    saved &&
    saved.phase === phase &&
    notice &&
    !hasCredential(notice) &&
    saved.hash === digest([row.event.reply, notice.trim()])
  ) {
    if (saved.state === 'sent') return { ...rest, delivery: 'sent', notice };
    if (saved.state === 'refused') return { ...rest, delivery: 'refused' };
  }
  return { ...rest, delivery: 'unknown' };
}

export function safeReply(text: string) {
  return !!text && text.length <= 4000 && !hasCredential(text) && !/<at\s|@_all|<at_all>/i.test(text);
}

export const desktopText = (text: string) => desktopPrefix + text;
export function desktopReceipt(store: Store, row: Row) {
  const stored = store.table('deliveries').get(digest([row.key, 'desktop']));
  if (!stored) return row.state === 'received' ? ('none' as const) : ('refused' as const);
  if (stored.phase !== 'desktop' || stored.hash !== digest([row.event.reply, desktopText(row.text)]))
    return 'unknown' as const;
  return stored.state;
}

export async function deliver(store: Store, send: Sender, data: Delivery) {
  const { record, phase, check } = data;
  const text = data.text.trim();
  const table = store.table('deliveries');
  const key = digest([record.key, phase]);
  const old = table.get(key);
  const intent = { key, phase, time: Date.now(), hash: digest([record.event.reply, text]) };
  if (old) return old.state === 'sending' || old.phase !== phase || old.hash !== intent.hash ? 'unknown' : old.state;
  if (!safeReply(text)) {
    await table.put(key, { ...intent, state: 'refused' });
    return 'refused' as const;
  }
  check();
  await table.put(key, { ...intent, state: 'sending' });
  let attempted = false;
  try {
    check();
    attempted = true;
    await send({ ...data, text });
    await table.put(key, { ...intent, state: 'sent' });
    return 'sent' as const;
  } catch {
    const state = attempted ? 'unknown' : 'refused';
    await table.put(key, { ...intent, state });
    return state;
  }
}
