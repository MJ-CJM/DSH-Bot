import { SessionSeq, type SessionEvent } from '@deepseek-ai/dsh-session';
import { isAgentLoopRequest } from '@deepseek-ai/dsh-llm';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { matchAddressedBot } from '../../shared/addressed-bot.js';
import { usageQuestion } from '../../shared/usage-query.js';
import type { BotRecord } from '../../shared/schema.js';
import type { GroupRecord, GroupTurn } from '../../shared/groups.js';
import { sameBot } from '../../shared/identity.js';
import type { GroupState } from './state.js';
import type { WorkerBinding } from './worker-tool.js';
import { publishedGroupCopy, assertGroupAudience, groupPublicationIndex } from './context-flow.js';
import { groupReaders } from './supergroup-admission.js';
import { childUsage } from '../messaging/team-usage.js';
import en from '../../../locale/en.json' with { type: 'json' };
import zh from '../../../locale/zh.json' with { type: 'json' };

/** An owner addresses Tally and replies to a published turn in this ordinary group. */
export function registerGroupUsage(state: GroupState, agent: Agent, binding: WorkerBinding, group: GroupRecord, turn: GroupTurn, bot: BotRecord) {
  const root = state.roots.get(group.id)?.agent;
  const input = turn.inputSeq === undefined ? undefined : root?.session.eventAt(SessionSeq(turn.inputSeq));
  if (!root || input?.type !== 'user/message' || input.data.id !== turn.inputMessageId || input.data.source.kind !== 'user' ||
    input.data.content.length !== 1 || input.data.content[0]?.type !== 'text') return;
  const match = matchAddressedBot(input.data.content[0].text, [bot]);
  if (match?.kind !== 'match' || !usageQuestion(match.question)) return;
  const ui = (/\p{Script=Han}/u.test(match.question) ? zh : en).ui;
  const read = async () => {
    assertGroupAudience(state, group);
    const audience = {kind: 'group' as const, groupId: group.id, groupCreatedAt: group.createdAt, members: groupReaders(state, group)};
    const visible = new Set(root.session.surface.nodes);
    const events = root.session.snapshotEvents().filter((e): e is SessionEvent<'user/message'> => e.type === 'user/message' && visible.has(e.seq));
    const referenced = events.find(e => e.data.id === turn.replyTo);
    if (!referenced) return ui['teamUsage.reply'];
    const source = referenced.data.source;
    const prior = source.kind === 'dsh-bot-group' ? state.table('turns').get(source.turnId) :
      state.turns(group).find(t => t.inputMessageId === referenced.data.id);
    if (!prior || prior.id === turn.id || prior.group.groupId !== group.id || prior.group.groupCreatedAt !== group.createdAt ||
      prior.membershipRevision !== group.membershipRevision || prior.guestQuestion || prior.ownerFollowUp || prior.proactive)
      return ui['teamUsage.unavailable'];
    const targetId = prior.id;
    const rows = state.deliveries(targetId).filter(d => !d.joinedDeliveryId && d.reasonCode !== 'message-published');
    const children = new Set(rows.map(row => row.childSessionId).filter(Boolean));
    if (state.turns(group).some(t => t.id !== targetId && state.deliveries(t.id).some(row => row.childSessionId && children.has(row.childSessionId))))
      return ui['teamUsage.unavailable'];
    const index = groupPublicationIndex(state.registry);
    const readable = (e: SessionEvent<'user/message'>) => publishedGroupCopy(state.registry, group, e.data, audience, index).id;
    const outputs = rows.map(row => events.find(e => e.data.id === row.outputMessageId && e.seq === row.outputSeq &&
      e.data.source.kind === 'dsh-bot-group' && e.data.source.turnId === targetId && sameBot(e.data.source.speaker.bot, row.bot)));
    if (!readable(input) || !readable(referenced) || !rows.length ||
      rows.some((row, i) => row.state !== 'completed' || !row.childSessionId || !outputs[i] || !readable(outputs[i]!)) ||
      new Set(rows.map(row => row.childSessionId)).size !== rows.length) return ui['teamUsage.unavailable'];
    const parts = await Promise.all(rows.map(row => childUsage(state.ctx, row.childSessionId, group.rootSessionId)));
    assertGroupAudience(state, group);
    if (!binding.isActive?.() || !readable(input) || !readable(referenced) || outputs.some(e => !e || !readable(e)))
      return ui['teamUsage.unavailable'];
    const measured = parts.reduce((n, p) => n + (p?.measured ?? 0), 0);
    const unknown = parts.reduce((n, p) => n + (p?.unknown ?? 0), 0);
    return [ui['teamUsage.total'] + ' ' + (measured ? parts.reduce((n, p) => n + (p?.tokens ?? 0), 0) : ui['teamUsage.unknown']) + ' tokens',
      ...rows.map((row, i) => row.bot.botId + ' · ' + (parts[i]?.measured ? parts[i].tokens : ui['teamUsage.unknown'])),
      ui['teamUsage.measured'] + ' ' + measured + '/' + (measured + unknown),
      ...(parts.some(p => !p || !p.measured && !p.unknown) ? [ui['teamUsage.partial']] : []), ui['teamUsage.fees'], new Date().toISOString(), targetId].join('\n');
  };
  agent.ctx.effect(() => agent.ctx.on('llm/stream', async function* (options, next) {
    if (options.sessionId !== agent.id || options.purpose || !isAgentLoopRequest(options)) { yield* next(); return; }
    if (state.workers.get(agent.id) !== binding || !binding.isActive?.()) throw Error('Group task expired');
    const text = await read();
    options.signal?.throwIfAborted();
    yield { type:'block-start', index:0, blockType:'text' };
    yield { type:'text-delta', index:0, text };
    yield { type:'block-end', index:0, block:{type:'text',text} };
    yield { type:'finish', reason:{kind:'stop'} };
  }), 'group task usage');
}
