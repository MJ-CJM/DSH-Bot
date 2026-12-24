import { roleAliases, type BuiltinRole } from './builtin-team.js';
export interface MentionTarget { builtinRole?: BuiltinRole; id: string; name: string; botId: string }
export interface MentionBinding { start: number; end: number; text: string; memberId: string }
// A forwarded line in an already addressed message is reference material. Keep
// its offsets so editor bindings and the host's unbound parse agree. Leave normal
// task lists ("分工：@A ... @B ...") and subsequent lines addressable.
const forwarded = /(?:(?:发(?:送)?|转发|转述|引用)(?:给[^：:\n]{1,80}?)?的(?:原文|消息|内容)|(?:引用|转发|转述)(?:原文|消息|内容)?|原文(?:如下)?|(?:original|forwarded|quoted) message)\s*[:：][ \t]*/iu;
function addressText(text: string) {
  if (!/^\s*[@＠]/u.test(text)) return text;
  return text.split('\n').map(line => {
    const match = forwarded.exec(line);
    if (!match) return line;
    const end = match.index + match[0].length;
    return line.slice(0, end) + ' '.repeat(line.length - end);
  }).join('\n');
}
export function ignoredMentionPosition(text: string, position: number) {
  const prefix = text.slice(0, position), line = prefix.slice(prefix.lastIndexOf('\n') + 1);
  return (prefix.match(/```/g)?.length ?? 0) % 2 === 1 || /^\s*>/.test(line) || (line.match(/`/g)?.length ?? 0) % 2 === 1;
}
/** Bound selections win over display names and never silently disappear into natural broadcast. */
export function resolveGroupMentions(text: string, targets: MentionTarget[], selected: string[] = [], bindings: MentionBinding[] = []) {
  const normalize = (value: string) => value.normalize('NFKC').toLocaleLowerCase('und');
  const memberIds = new Set<string>(), issues: Array<{ mention: string; reason: 'unknown' | 'ambiguous' }> = [];
  let unbound = addressText(text);
  for (const binding of bindings) {
    if (binding.start < 0 || unbound.slice(binding.start, binding.end) !== binding.text || ignoredMentionPosition(text, binding.start)) continue;
    if (binding.memberId === 'everyone') for (const target of targets) memberIds.add(target.id);
    else if (targets.some(target => target.id === binding.memberId)) memberIds.add(binding.memberId);
    else issues.push({ mention: binding.text.slice(1), reason: 'unknown' });
    unbound = unbound.slice(0, binding.start) + ' '.repeat(binding.end - binding.start) + unbound.slice(binding.end);
  }
  const aliases = targets.flatMap(target => [target.name, target.botId, ...roleAliases(target.builtinRole)].filter(Boolean).map(name => ({ target, name: normalize(name) }))).sort((a, b) => b.name.length - a.name.length);
  const input = normalize(unbound);
  const repeated = new Map<string, { occurrences: number; selected: MentionTarget[] }>();
  for (const occurrence of input.matchAll(/(^|[\s(（，,。:：])@/gu)) {
    const start = occurrence.index + occurrence[0].length;
    if (ignoredMentionPosition(input, start - 1)) continue;
    if (/^everyone(?:$|[\s.,!?，。！？:;：；)）])/u.test(input.slice(start))) { for (const target of targets) memberIds.add(target.id); continue; }
    const matches = aliases.filter(alias => input.startsWith(alias.name, start) && /^(?:$|[\s.,!?，。！？:;：；)）])/u.test(input.slice(start + alias.name.length)));
    const longest = matches[0]?.name;
    const candidates = [...new Map(matches.filter(alias => alias.name === longest).map(alias => [alias.target.id, alias.target])).values()];
    const chosen = candidates.filter(target => selected.includes(target.id));
    if (candidates.length === 1 || chosen.length === 1) for (const target of chosen.length ? chosen : candidates) memberIds.add(target.id);
    else if (longest && chosen.length > 1) {
      const group = repeated.get(longest);
      if (group) group.occurrences++;
      else repeated.set(longest, { occurrences: 1, selected: chosen });
    }
    else issues.push({ mention: longest ?? input.slice(start).match(/^[^\s.,!?，。！？:;：；)）]+/u)?.[0] ?? '', reason: candidates.length ? 'ambiguous' : 'unknown' });
  }
  // Submitted requests carry distinct selected IDs, without the editor's per-occurrence bindings.
  for (const [mention, group] of repeated) {
    if (group.occurrences < group.selected.length) issues.push({ mention, reason: 'ambiguous' });
    else for (const target of group.selected) memberIds.add(target.id);
  }
  return { memberIds: [...memberIds], issues };
}
