import type { GroupMessage } from '../../shared/groups.js';
import type { WorkerBinding } from './worker-tool.js';

// Presentation only. Never derive a recipient, a tool argument or a permission
// from text. A leader still has to submit an authorized assignment.
export function requestsDispatch(text: string, peers: string[]) {
  const request = text.normalize('NFKC').trim();
  if (!peers.some(name => name && request.toLowerCase().includes(name.normalize('NFKC').toLowerCase()))) return false;
  const opening = request.slice(0, 160);
  if (/[?"“”「」『』]|例[子如]|引用|假[如设]|如何|能否|是否|怎么|为什么|无需|不必|不用|禁止.{0,4}(?:派|分工)|(?:别|不要|不得|不准).{0,6}(?:派|分工|交给|安排|让)|(?:先|你|请).{0,4}(?:自己|亲自)|\b(?:example|quote|if|how|why|would|could|don't|never|yourself|not)\b/iu.test(opening.split(/(?:node|bash)\s+-/iu,1)[0] ?? '')) return false;
  return /分派|委派|派发|派给|派.{0,12}Bot|分工|交给|指派|^(?:请)?让|\b(?:assign|delegate|dispatch)\b/iu.test(opening);
}

export const dispatchHint = 'You are coordinating an explicit assignment. Use group_message now. Do not describe a dispatch without calling the tool. Use exact memberId values. Await real receipts. Stop after dispatch. Never do the assigned work yourself.';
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
  return binding.planAccepted ? 'dispatched' : binding.coordination;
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

// A leader can accidentally answer as just one specialist. For a request to
// summarize multiple checks, fall back to attributed excerpts of the exact
// published reports included in its input. Never infer a pass or quote a draft.
export function checkExcerpts(reports: readonly GroupMessage[], answer: string) {
  if (reports.length < 2 || reports.some(m=>!m.speaker || !m.text.trim() || m.attachments?.length) ||
      reports.every(m=>answer.includes(m.speaker?.name ?? ''))) return;
  const quote = (text: string) => text.replace(/\s+/gu,' ').trim().replace(/([\\\x60*_[\]<>|])/gu,'\\$1');
  return reports.map(m=>{
    const body = m.text.trim().split(/\r?\n/u).filter(line=>!line.trim().startsWith('~~~') && !line.trim().startsWith('```')).join(' ');
    const chars = Array.from(body.replace(/\s+/gu,' '));
    const excerpt = chars.length > 320 ? `${chars.slice(0,320).join('')}…` : chars.join('');
    return `- **${quote(m.speaker?.name ?? '')}** · ${quote(excerpt)}`;
  }).join('\n');
}
