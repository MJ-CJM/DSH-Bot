import type { GroupMember, GroupMessage, GroupRecord, GroupTurn } from '../../shared/groups.js';
import { sameBot } from '../../shared/identity.js';
import type { WorkerBinding } from './worker-tool.js';

// Use the order of the active roster. The leader is never a worker option.
export function planMembers(group: GroupRecord, turn: GroupTurn, roster: GroupMember[], names: string[]) {
  const members = new Map<string,string>();
  const labels = roster.map((m,i)=>{
    if (m.id === turn.leaderMemberId) return names[i] ?? '';
    const address = `m${i+1}`;
    members.set(address,m.id);
    const role = group.memberRoles?.find(r=>sameBot(r.bot,m.bot))?.role;
    return `${names[i]} (memberId=${address})${role ? ` · ${role}` : ''}`;
  });
  if (members.size < 2 || members.size !== roster.length - 1 || roster.some((_,i)=>!names[i])) return;
  return { labels, members };
}

// Presentation only. Never derive a recipient, a tool argument or a permission
// from text. A leader still has to submit an authorized assignment.
export function requestsDispatch(text: string, peers: string[]) {
  const request = text.normalize('NFKC').trim();
  if (!peers.some(name => name && request.toLowerCase().includes(name.normalize('NFKC').toLowerCase()))) return false;
  let opening = request.slice(0, 160);
  const firstQuote = opening.search(/["“”「」『』]/u);
  if (firstQuote >= 0) {
    // A named assignment can contain quoted data. Neither an instruction
    // nor the recipient may be inferred from the quoted part.
    const prefix = opening.slice(0, firstQuote).toLowerCase();
    if (peers.some(name => name && prefix.includes(name.normalize('NFKC').toLowerCase()))) {
      opening = opening.replace(/「[^「」]*」|『[^『』]*』|“[^“”]*”|"[^"]*"/gu, quoted => {
        const data = quoted.slice(1, -1);
        if (!/^[\p{L}\p{N} 、,_-]{1,64}$/u.test(data) ||
            /派|分工|安排|交给|指令|不要|禁止|不用|不许|别让|\b(?:assign|delegate|dispatch|never|not)\b/iu.test(data)) return quoted;
        return ' ';
      });
    }
  }
  // “分别委派” asks for separate assignments. An actual prohibition such
  // as “别分别委派” must still win before offering the dispatch-only prompt.
  if (/[?"“”「」『』]|例[子如]|引用|假[如设]|如何|能否|是否|怎么|为什么|无需|不必|不用|禁止.{0,4}(?:派|分工)|(?:(?<!分)别|不要|不得|不准).{0,6}(?:派|分工|交给|安排|让)|(?:先|你|请).{0,4}(?:自己|亲自)|\b(?:example|quote|if|how|why|would|could|don't|never|yourself|not)\b/iu.test(opening.split(/(?:node|bash)\s+-/iu,1)[0] ?? '')) return false;
  return /分派|委派|派发|派给|派.{0,12}Bot|分工|交给|指派|^(?:请)?(?:分别)?让|\b(?:assign|delegate|dispatch)\b/iu.test(opening);
}

export const dispatchHint = 'You are coordinating an explicit assignment. Call group_message immediately. Send each distinct task once to its exact memberId. The host collects the replies. Stop after dispatch. Do not narrate the plan or do the assigned work yourself.';
export const reviewHint = 'Coordinate using bot_task_status and group_message. Check the latest receipts. Repair failed work and schedule its retest, or accurately report an outstanding block. Never bypass a refusal or claim unverified success.';

// Filter the native assembly before the Host snapshots the tool header. Some
// providers reuse that snapshot for subsequent steps of the same turn.
export function coordinationScope(binding?: WorkerBinding) {
  if (binding?.repair?.review) {
    return binding.planAccepted || binding.planRejected || binding.coordination !== 'review' ||
      binding.restrictedInputId || binding.followupInputs?.size ? 'dispatched' : 'prediction';
  }
  if (!binding?.coordination || binding.guestQuestion || binding.automaticSupergroup ||
      binding.restrictedInputId || binding.followupInputs?.size) return;
  return binding.planAccepted || binding.reviewChoice ? 'dispatched' : binding.coordination;
}

export function coordinationTool(scope: ReturnType<typeof coordinationScope>, name: string) {
  if (scope === 'prediction') return name === 'group_message';
  return !scope || (scope !== 'dispatched' && scope !== 'summary' && (name === 'group_message' || name === 'bot_task_status'));
}

// The model may copy the displayed name into the address field. Only
// accept a literal, unique name the owner used in this request. Never use
// prefix matching or shadow another member's ID or short address.
export function recipientDirectory(roster: readonly {id:string}[], names: string[], question: string) {
  const aliases = new Map(roster.map((member,i)=>[`m${i+1}`,member.id]));
  for (const [i,name] of names.entries()) {
    const member = roster[i];
    if (!member || !name || !question.includes(name) || /^(?:m\d+$|member:)/iu.test(name) ||
        names.indexOf(name)!==names.lastIndexOf(name) || roster.some(row=>row.id===name)) continue;
    aliases.set(name,member.id);
  }
  return aliases;
}

// For a straight roll-up of actual replies the original evidence is the
// answer. A request for analysis still needs the leader's synthesis.
export function wantsExactReports(text: string) {
  return /(?:汇总|总结).{0,36}(?:实际|真实|原始)(?:结果|回复|答复|回答|输出)|\b(?:summari[sz]e|collect)\b.{0,48}\b(?:actual|original|verbatim) (?:replies|results|responses)\b/iu.test(text) &&
    !/分析|比较|判断|建议|决策|裁决|结论|推荐|推导|解释|\b(?:analy[sz]e|compare|recommend|explain|decide|verdict|conclusion)\b/iu.test(text);
}

// A leader can accidentally answer as just one specialist. For a request to
// summarize multiple checks, fall back to attributed excerpts of the exact
// published reports included in its input. Never infer a pass or quote a draft.
export function checkExcerpts(reports: readonly GroupMessage[], answer: string, question: string) {
  if (wantsExactReports(question) || !reports.every(m=>answer.includes(m.speaker?.name ?? ''))) return publishedExcerpts(reports);
}

export const quoteReport = (text: string) => text.replace(/\s+/gu,' ').trim().replace(/([\\\x60*_[\]<>|])/gu,'\\$1');

export function publishedExcerpts(reports: readonly GroupMessage[]) {
  if (reports.length < 2 || reports.some(m=>!m.speaker || !m.text.trim() || m.attachments?.length || m.hasNonText)) return;
  return reports.map(m=>{
    const body = m.text.trim().split(/\r?\n/u).filter(line=>!line.trim().startsWith('~~~') && !line.trim().startsWith('```')).join(' ');
    const chars = Array.from(body.replace(/\s+/gu,' '));
    const excerpt = chars.length > 320 ? `${chars.slice(0,320).join('')}…` : chars.join('');
    return `- **${quoteReport(m.speaker?.name ?? '')}** · ${quoteReport(excerpt)}`;
  }).join('\n');
}
