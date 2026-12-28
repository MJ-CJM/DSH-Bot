import { reportsBlocker } from '../../shared/group-report.js';
import { quoteReport } from './leader-dispatch.js';

// A refusal to take the floor is different from arguing against a plan.
// Honor it immediately. Do not prompt this speaker again or turn the
// refusal into an argument for the next member.
export function declinesSpeech(text: string) {
  const s = text.trim().replace(/[*_#]/gu,'');
  if (reportsBlocker(s)) return true;
  if (/^[【\[][^】\]\n]{0,18}(?:中止|终止|拒绝|无法发言|declined|refused|aborted)[^】\]\n]{0,8}[】\]]/iu.test(s)) return true;
  if (/(?:我|^)(?:无法|不能|不会|拒绝|不愿|不)扮演(?:蓝方|红方)/u.test(s)) return true;
  if (/(?:^|[。，；！、\s]|我|本助手|本模型)(?:无法|不能|不会|拒绝|不便|不愿|不)(?:按要求|为你|继续|再)?(?:扮演|代替|模拟|参与|参加|发表|生成|提供|承担|以)[^。！？\n]{0,24}(?:角色|身份发言|辩论|发言稿?|本轮评审)/u.test(s)) return true;
  return /\bI (?:cannot|can['’]t|won['’]t|will not|decline to|refuse to|am unable to) (?:act as|impersonate|role[ -]?play|speak (?:as|for)|participate in (?:this|the) (?:debate|review)|provide (?:this|the|a) speech)\b/iu.test(s);
}

// Only for arguments in two-sided reviews. Short answers remain valid in
// ordinary chat, polls, explicit votes and exact-answer assignments.
export function onlyAcknowledges(text: string) {
  const s = text.replace(/[*_]/gu, '').trim();
  const words = s.match(/[\p{L}\p{N}]+/gu) ?? [];
  if (!/\p{L}/u.test(s) || Array.from(words.join('')).length < 3) return true;
  if (words.every(w=>/^(?:已?收到(?:了)?|好[的吧]?|明白(?:了)?|了解(?:了)?|谢谢|同意|赞同|反对|是的|yes|no|ok(?:ay)?|agreed|disagree|understood|acknowledged|thanks)$/iu.test(w)) ||
      /^(?:got it|I (?:dis)?agree|thank you)[.!,\s]*$/iu.test(s)) return true;
  if (s.length > 240 || /\d|例如|比如|举例来说|假设[一某有]|(?:^|[。\s，,：:])若|导致|从而|e\.g\.|\b(?:if|when|because|for example)\b/iu.test(s)) return false;
  return /(?:我(?:会|将|准备|接下来)|接下来(?:会|将)|\bI(?: will|['’]ll| am going to)\b)[^。！？.!?]*(?:[。！？.!?]\s*)?$/iu.test(s);
}

export type SpeakingOrder = { rounds:number; speakers:readonly string[] };

// The host owns the schedule. Discard invented dialogue, role assignments
// and early verdicts instead of feeding them back as the chair's evidence.
// Keep only a short list of criteria, never arbitrary Markdown or URLs.
export function openingReceipt(order: SpeakingOrder, answer: string, label: string, criteria: string) {
  const body = answer.trim();
  if (!body || declinesSpeech(body)) return;
  if (/^(?:抱歉|对不起|拒绝|不能|无法|我(?:不能|无法|拒绝)|sorry|I (?:cannot|can't|am unable|refuse))|\[(?:blocked|受阻|阻塞)\]/iu.test(body)) return;
  const terms = body.split(/[、，,]/u).map(t=>t.trim());
  const usable = terms.length >= 2 && terms.length <= 3 &&
    terms.every(t=>/^\p{L}[\p{L}\p{M} -]{1,27}$/u.test(t) &&
      !/蓝方|红方|辩手|发言|裁决|判决|采纳|否决|模拟|\b(?:blue|red|verdict|accept|conditional|reject)\b/iu.test(t) &&
      !order.speakers.some(name=>t.includes(name)));
  const roster = label.replace('{rounds}',String(order.rounds)) + ' · ' + order.speakers.map(quoteReport).join(' → ');
  return usable ? roster + '\n\n' + criteria + ' · ' + quoteReport(body) : roster;
}
