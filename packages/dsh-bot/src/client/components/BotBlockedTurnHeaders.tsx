import type { SessionEventLikeEntry, SessionEventSource, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client';
import type { TurnLocation } from '@deepseek-ai/dsh-client-ui-conversation/client';
import type {} from '@deepseek-ai/dsh-client-ui-chat/client';
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import type { SubagentAddress } from '@deepseek-ai/dsh-subagent/client';
import type { BotCatalog } from '../state.js';

export interface BotTurnHeaderInjected {
  hooks: { catalog: Pick<BotCatalog, 'getSnapshot' | 'subscribe'> };
  turnEvents?: SessionEventSource;
}
type Props = PropsRuntime<'conversation.chat.turnTail'> & PropsLocale<'dsh-bot'> & InjectFace<BotTurnHeaderInjected>;

/** Only a direct child opened by a native address can inherit its parent's Bot identity. */
export function botTurnOwner(sessionId: string, row: SessionSummary | undefined, address: SubagentAddress | undefined) {
  if (!row) return undefined;
  if (!address) return row.origin === 'subagent' || row.parentId ? undefined : sessionId;
  if (address.childSessionId !== sessionId || address.parentSessionId === sessionId ||
      (row.parentId && row.parentId !== address.parentSessionId)) return undefined;
  return address.parentSessionId;
}

/** A consecutive, zero-step native notice has no user-visible work of its own. */
export function redundantBackgroundTurn(turn: TurnLocation, previous: TurnLocation | undefined, entries: readonly SessionEventLikeEntry[]) {
  if (turn.end?.data.reason.kind !== 'blocked' || previous?.end?.data.reason.kind !== 'blocked'
    || !turn.start || turn.steps.length) return false;
  const wakeSeq = turn.start.seq - 1;
  const wake = entries.findLast(({ event }) => event.seq === wakeSeq)?.event;
  return wake?.type === 'agent/inbox/spliced' && wake.data.target === 'next-turn' && !wake.data.removedCount &&
    wake.data.inserted.length > 0 && wake.data.inserted.every(message => {
      const source: { kind: string; form?: unknown } = message.source;
      return source?.form === 'notice' && (source.kind === 'subagent-settled' || source.kind === 'tool-jobs');
    });
}

/** An idle Bot can get one empty native turn to keep its named row in Bots.
 * Never suppress a different empty turn, a partial history or a real step. */
export function emptyMainSetup(turn: TurnLocation, entries: readonly SessionEventLikeEntry[]) {
  if (turn.turn !== 1 || turn.status !== 'closed' || turn.end?.data.reason.kind !== 'completed' ||
    !turn.start || turn.steps.length) return false;
  const wakeSeq = turn.start.seq - 1;
  const wake = entries.find(({ event }) => event.seq === wakeSeq)?.event;
  if (wake?.type !== 'agent/inbox/spliced' || wake.data.target !== 'next-turn' ||
    wake.data.removedCount || wake.data.inserted.length !== 1) return false;
  const message = wake.data.inserted[0];
  const source: { kind: string; form?: unknown; summary?: unknown } | undefined = message?.source;
  const label = source?.kind === 'dsh-bot-main-setup' ? 'Bot' :
    source?.kind === 'dsh-bot-channel-setup' ? 'Messaging' : undefined;
  return !!label && source?.form === 'notice' && source.summary === label &&
    message?.content.length === 1 && message.content[0]?.type === 'text' && message.content[0].text === label;
}

/** The turn-tail seat supplies the actual viewed session, including a child shown in another pane. */
export function BotBlockedTurnHeaders(props: Props) {
  return props.turn.status === 'closed' && (props.turn.end?.data.reason.kind === 'blocked' ||
    (props.turn.turn === 1 && emptyMainSetup(props.turn, props.turnEvents?.getSnapshot().entries ?? [])))
    ? <BlockedHeader {...props} /> : null;
}

function BlockedHeader({ sessionId, useSession, useSessions, useCatalog, useChat, turn, turnEvents, t }: Props) {
  const address = useSession(value => value.subagent?.address);
  const identity = useSessions(state => {
    const id = botTurnOwner(sessionId, state.byId[sessionId], address);
    return id && state.byId[id as typeof sessionId];
  });
  const owned = useCatalog(state => !!identity && !identity.parentId && identity.origin !== 'subagent'
    && state.entries.some(({ status }) => status?.mainSessionId === identity.id &&
      (!identity.projectionValues?.agentPreset || status.presetId === identity.projectionValues.agentPreset)));
  const previous = useChat(chat => chat.timeline.turns.get(turn.turn - 1));
  if (!owned) return null;
  const header = `[data-conversation-content][data-conversation-session="${CSS.escape(sessionId)}"] [data-chat-flow-kind="turn-process"][data-chat-turn="${turn.turn}"]`;
  if (turn.end?.data.reason.kind === 'completed')
    return address ? null : <style>{`${header} { display: none; }`}</style>;
  if (redundantBackgroundTurn(turn, previous, turnEvents?.getSnapshot().entries ?? [])) {
    return <style>{`${header} { display: none; }`}</style>;
  }
  // rc.2 and rc.5 label blocked turns as completed. Keep the native disclosure
  // and keyboard behavior, and remove its contradictory live announcement.
  const label = JSON.stringify(t('chat.turnBlocked'));
  return <style>{`${header} [data-turn-process] > span { display: none; }
    ${header} [data-turn-process]::before { content: ${label}; }
    ${header} [role="status"] { visibility: hidden; }`}</style>;
}
