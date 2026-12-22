import { roleAliases } from './builtin-team.js';
import { GROUP_MEMBER_LIMIT } from './group-limits.js';
import type { MentionTarget } from './group-mentions.js';
import { GROUP_TEXT_MAX_BYTES } from './groups.js';
import { BOT_NAME_MAX_CHARS, utf8Bytes } from './schema.js';

const normalize = (value: string) => value.normalize('NFKC').toLocaleLowerCase('und');

/** A handoff must consist entirely of directed lines. Never scan task bodies for recipients. */
export function parseGroupHandoff(text: string, roster: MentionTarget[]): string[] {
  if (!roster.length || roster.length > GROUP_MEMBER_LIMIT || text.length > GROUP_TEXT_MAX_BYTES ||
      utf8Bytes(text) > GROUP_TEXT_MAX_BYTES || !/^[@＠]/u.test(text)) return [];
  const lines = text.split(/\r?\n/u);
  if (lines.at(-1) === '') lines.pop();
  if (lines.length > roster.length) return [];

  // Use the same aliases and normalization as resolveGroupMentions, but require
  // the entire recipient field to match. A word boundary alone is insufficient.
  const recipients = new Set<string>();
  for (const line of lines) {
    if (/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u.test(line)) return [];
    const match = /^[@＠]([^:：]+)[:：](.*)$/u.exec(line);
    const name = match?.[1], task = match?.[2]?.trim();
    if (!name || [...name].length > BOT_NAME_MAX_CHARS || !task || !/[\p{L}\p{N}]/u.test(task) ||
        /^[>＞`"'“‘「『《:：]|^~~~/u.test(task)) return [];
    const label = normalize(name);
    if (label !== label.trim() || !/^[\p{L}\p{N}][\p{L}\p{N}\p{M} ._-]*$/u.test(label) ||
        /^(?:everyone|全员|所有人|全体成员)(?:$|[ .])/u.test(label)) return [];
    const candidates = roster.filter(member =>
      [member.name, member.botId, ...roleAliases(member.builtinRole)].some(alias => normalize(alias) === label));
    const id = candidates[0]?.id;
    if (!id || candidates.length !== 1 || recipients.has(id)) return [];
    recipients.add(id);
  }
  return [...recipients];
}
