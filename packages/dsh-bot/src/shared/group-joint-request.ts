import { GROUP_MEMBER_LIMIT } from './group-limits.js';
import { GROUP_TEXT_MAX_BYTES, type GroupDelivery, type GroupTurn } from './groups.js';
import { utf8Bytes } from './schema.js';

const normalize = (s: string) => s.normalize('NFKC').toLocaleLowerCase('und');
const invitation = /^(?:请|麻烦|劳烦)?你?(?:能否|可以|能不能|可不可以|能)?(?:帮我|帮忙)?(?:继续|再)?(?:和|跟|与|联合|叫上) */u;
const jointAction = /^(?:再|继续)?(?:一起|共同|协同|合作|联合)?(?:再|继续)?(?:做|进行|开展)?(?:一轮|新一轮|第二轮|下一轮|一次)?(?:联合|协作)?(?:调研|研究|分析|排查|复核|核查|核实|验证|评审|审查|讨论|测试|检查|调查|对比)(?:一下|下|一轮|一次)?(?:这个问题|这个方案|这件事|此事|该方案)?(?:吗|吧|么|可以吗|好吗)?$/u;
const english = /^(?:(?:can|could|would) you )?(?:please )?(?:(?:team up|collaborate|work) with |(?:research|investigate|review|analyze|verify|test|do another round of research)(?: this| it)? with )/u;
const englishTask = /^to (?:research|investigate|review|analyze|verify|test)(?: this| it)?(?: again)?$/u;

/** A joint assignment is bound to the owner's input. A normal handoff uses a later Bot message. */
export function isJointAssignment(turn: GroupTurn, delivery: GroupDelivery) {
  return turn.mentionHandoff && delivery.automatic && delivery.id.startsWith('group-handoff:') &&
    delivery.triggerMessageId === turn.inputMessageId;
}

// Match the entire user request. Never extract names from arbitrary task text,
// prior messages, a quoted example or a model's suggestion to contact a peer.
export function jointRecipient(text: string, addressed: string,
  members: readonly { id: string; name: string }[]): string | undefined {
  if (members.length < 2 || members.length > GROUP_MEMBER_LIMIT || text.length > GROUP_TEXT_MAX_BYTES ||
      utf8Bytes(text) > GROUP_TEXT_MAX_BYTES || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u.test(text)) return;
  const input = normalize(text.trim());
  if (!input.startsWith('@') || input.includes('@', 1)) return;
  const roster = members.map(m => ({ id: m.id, name: normalize(m.name) }));
  const lead = roster.find(m => m.id === addressed);
  const unique = (label: string) => /^[\p{L}\p{N}][\p{L}\p{N}\p{M} ._-]*$/u.test(label) &&
    !/^(?:everyone|全员|所有人|全体成员)$/u.test(label) && roster.filter(m => m.name === label).length === 1;
  if (!lead || !unique(lead.name) || !input.startsWith(lead.name, 1)) return;
  const body = input.slice(1 + lead.name.length);
  if (!/^[ ,:]/u.test(body)) return;
  const request = body.replace(/^ *[,:]? */u, '').replace(/[?!.。]$/u, '').trim();
  const cn = invitation.exec(request)?.[0];
  const prefix = cn ?? english.exec(request)?.[0];
  if (!prefix) return;
  const rest = request.slice(prefix.length);
  const matches = roster.filter(peer => {
    if (!rest.startsWith(peer.name)) return false;
    const task = rest.slice(peer.name.length);
    if (cn) return jointAction.test(task.trimStart());
    if (/\b(?:team up|collaborate|work) with $/u.test(prefix)) return task.startsWith(' ') && englishTask.test(task.trimStart());
    return /^(?: again| together)?$/u.test(task);
  });
  const peer = matches[0];
  if (matches.length === 1 && peer && peer.id !== addressed && unique(peer.name)) return peer.id;
}
