import { roleKeywords } from './builtin-team.js';
import type { GroupMember, GroupRecord } from './groups.js';
import type { BotRecord } from './schema.js';

export function routingMembers(members: readonly GroupMember[]) {
  return members.filter(row => row.enabled && row.removedAt === undefined).sort((a, b) => a.order - b.order);
}

export function rotationRecipient(group: GroupRecord, live: readonly GroupMember[]) {
  return live.find(row => row.id === group.nextMemberId) ?? live[0];
}

export function routingDescription(bot: Pick<BotRecord, 'name' | 'description' | 'builtinRole'>) {
  return `${bot.name} ${bot.description} ${roleKeywords(bot.builtinRole).join(' ')}`;
}

/** Used for a local consent preview and again by the Host for actual routing.
 * Group order breaks ties. Unmatched questions go to the first live member. */
export function onDemandRecipient(group: GroupRecord, live: readonly GroupMember[], text: string,
  descriptions: ReadonlyMap<string, string>) {
  try {
    const words = (value: string) => new Set(value.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]{2,}/gu)
      ?.flatMap(word => { const chars = [...word]; return /\p{Script=Han}/u.test(word) ? chars.slice(1).map((char, index) => chars[index] + char) : [word]; }) ?? []);
    const terms = live.map(member => {
      const role = group.memberRoles?.find(row => row.bot.botId === member.bot.botId && row.bot.botCreatedAt === member.bot.botCreatedAt)?.role;
      return { member, terms: words(`${member.bot.botId} ${role ?? ''} ${descriptions.get(member.id) ?? ''}`) };
    });
    const pick = (value: string) => {
      const query = words(value);
      const scored = terms.map(row => ({ member: row.member, score: [...query].filter(word => row.terms.has(word)).length }));
      const best = Math.max(...scored.map(row => row.score));
      // Ties retain a single stable member; users can explicitly request everyone with a round.
      return scored.find(row => row.score === best && best > 0)?.member;
    };
    // Quoted text is the material to work on ("把“……安排工作”翻译成英文"), not the request itself.
    const instruction = text.replace(/“[^”]*”|"[^"]*"|「[^」]*」|『[^』]*』|‘[^’]*’|`[^`]*`/gu, ' ');
    const selected = (instruction !== text ? pick(instruction) : undefined) ?? pick(text);
    return selected ? { member: selected, reason: 'role-match' as const } : { member: live[0], reason: 'no-match' as const };
  } catch {
    return { member: live[0], reason: 'failed' as const };
  }
}
