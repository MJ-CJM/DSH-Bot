import { questionBeforeReplyFormat, unquotedInstruction } from '../../shared/group-reply-format.js';
import type { GroupMessage } from '../../shared/groups.js';

// These cues select from an already authorised transcript. They do not
// dispatch a member, grant permissions or turn quoted material into a request.
const reset = /新(?:话题|问题|任务|的一题)|独立(?:问题|任务)|另一个问题|换(?:一)?个话题|仅根据本条|(?:忽略|不要参考|不参考|不要沿用|无需参考)(?:之前|历史|上[文一]|前面)|\b(?:new (?:topic|question|task)|start (?:over|fresh)|ignore (?:the )?(?:previous|prior|earlier|history))\b/u;
const transcript = /群聊记录|聊天记录|历史消息|对话历史|之前的讨论|(?:汇总|回顾|总结)(?:一下)?(?:本群|这段对话|我们|以上|前面|之前)|\b(?:chat history|conversation so far|previous messages|summari[sz]e (?:this|the|our) (?:chat|conversation|discussion))\b/u;
// A position within the input (e.g. 前面的段) is not a prior chat turn.
const previous = /上(?:一次|一个|一条|一轮|一题|次|条|轮|文|面|述)|刚才|方才|接着|继续|追问|前面(?:说|提|的(?=$|[\s，,。!?]|回答|答案|回复|消息|记录|对话|讨论|内容|结论|建议|结果|说明|需求|要求|方案|格式|代码|任务|例子|问题|改|换|翻译|整理|继续|再))|你(?:说|提到)的|(?:这条|那条|刚发的)(?:消息|笔记|备注|记录)|(?:这个|该)(?:方案|结果|答案|结论)|(?:再|重新)(?:算|检查|说|试|核实|核对|验证|分析)/u;
const previousEn = /\b(?:continue|go on|follow up|as before|try again|what about|how about|previous (?:question|answer|reply|result)|your (?:reply|answer)|you (?:said|mentioned)|expand on|elaborate|that (?:answer|result)|(?:review|summari[sz]e|explain|check|translate) (?:the|that|this) (?:message|note|post))\b/u;
const shortReply = /^(?:那.+呢|为什么|然后呢|还有呢|再来一次|why|and then|please expand)$/u;
// Short editing instructions without source material usually refer to the last response.
const revision = /^(?:请|麻烦|能否|可以)?(?:帮我)?(?:再)?(?:(?:把|将)(?:它|它们|这段|这条|这份|这个|原文)(?:改|翻译|换|转|写|整理|压缩|精简|总结|展开|解释|扩写|润色)|(?:改|换|转|翻译|整理|写|做)成(?:表格|列表|英文|中文|日文|法文|markdown|json)|(?:短|长|简短|简洁|详细|具体|精简)(?:一?点|一?些)|换个说法|第[一二三四五六七八九十百两\d]+(?:条|点|项|种|步|段|句|行)(?:为什么|怎么|哪里|不对|不行|展开|详细))/u;
const revisionEn = /^(?:(?:can|could|would) you )?(?:please )?(?:(?:make|turn|put|rewrite|translate|expand|shorten|explain|rephrase|simplify) (?:it|that)\b|(?:shorter|longer|in english|in chinese)(?:,? please)?$|why (?:is|does|did|doesn’t|doesn't) (?:the )?(?:first|second|third|last) (?:point|one|item)\b)/u;
const jointReference = /(?:(?:再|一起|共同|协同|合作|联合)(?:调研|研究|分析|排查|复核|核实|评审|审查|讨论|测试|调查|对比)(?:一下|下|一轮|一次)?(?:这个问题|这件事|此事)?(?:吗|吧|么|好吗)?|(?:review|verify|analyze|research|test) (?:this|it)(?: with [\p{L}\p{N} ._-]+)?(?: again)?)$/u;

function normalizedInstruction(text: string) {
  return text.normalize('NFKC').toLowerCase()
    .replace(/^@[^\s:,]+[\s:,]+/u, '')
    .replace(/“[^”]*”|"[^"]*"|「[^」]*」|『[^』]*』|‘[^’]*’|`[^`]*`|^[ \t]*>.*$/gmu, ' ')
    .trim().replace(/[?!.。]+$/u, '').trimEnd();
}

// A change without a starting quantity refers to the preceding exchange.
// Match the entire short question so an existing premise or another task
// cannot pull in stale answers. Retain the actual messages, including units
// and conflicting replies. Never infer an operation or compute a value here.
function quantityFollowup(text: string) {
  if (text.length > 256 || unquotedInstruction(text) !== text) return false;
  const body = normalizedInstruction(questionBeforeReplyFormat(text) ?? text);
  if (/^(?:(?:那|现在|那么)\s*)?(?:(?:还|尚)?剩(?:下|余)?|还有)(?:多少|几)\p{Script=Han}{0,4}(?:呢|了)?$/u.test(body) ||
      /^how (?:much|many)(?: [a-z]+)? (?:(?:is|are) (?:left|remaining)|remains?)$/u.test(body)) return true;
  const clauses = body.split(/[。,;!?]\s*|\.\s+/u);
  const [change, ask] = clauses;
  if (!change || clauses.length > 2) return false;
  if (/^(?:那么?|如果|假如|然后|接下来|现在|请)?\s*(?:又|再|另|还要)\p{Script=Han}{1,5}\s*(?:\d+(?:\.\d+)?|[一二两三四五六七八九十百千万]+)\s*\p{Script=Han}{0,5}$/u.test(change))
    return !ask || /^(?:那|现在|那么)?\p{Script=Han}{0,5}(?:多少|几)\p{Script=Han}{0,5}$/u.test(ask);
  // Keep the particle in "give away", "hand out", "put back", etc.
  // A fixed shape before the quantity excludes a separate starting premise.
  const delta = /^(?:(?:then|what if|and|now|if) )?(?:(?:we|i|you|they) )?[a-z]+(?: (?:away|out|back|up|off|in|on|down))? (another )?(?:\d+(?:\.\d+)?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)( more)?(?: [a-z]+){0,3}$/u.exec(change);
  if (!delta?.[1] && !delta?.[2]) return false;
  return !ask || /^how (?:much|many)\b[a-z ]{0,40}$/u.test(ask);
}

function reference(text: string, joint: boolean) {
  // A request to keep working without another user message is not a
  // reference to the preceding task. Preserve other references in the input.
  const instruction = normalizedInstruction(text)
    .replace(/(?:不(?:要|用|必|需(?:要)?)|无须|无需)等我(?:再)?(?:说|发|回复|输入)?\s*继续/gu, '')
    .replace(/(?:do not|don't|no need to) wait for me to (?:say|type|send) continue\b/gu, '');
  if (reset.test(instruction)) return 'fresh';
  if (transcript.test(instruction)) return 'transcript';
  // A counted reference after an inline list can name the input data
  // just defined. Preserve explicit chat references elsewhere in the text.
  const list = instruction.indexOf('、');
  const cues = list < 0 ? instruction : instruction.slice(0,list) + instruction.slice(list)
    .replace(/上述(?=\s*[一二两三四五六七八九十\d]+\s*(?:种|类|个|组)(?:空白|字符|数值|数字|字段|元素|类型|格式|输入|参数|区间|数据))/gu, '');
  if (previous.test(cues) || previousEn.test(instruction) || shortReply.test(instruction)) return 'previous';
  if (quantityFollowup(text)) return 'quantity';
  // An exact answer format can follow a short question. Match the whole
  // remaining question, never just its opening words or a quoted example.
  const stem = questionBeforeReplyFormat(text);
  const followUp = stem && normalizedInstruction(stem).replace(/[,;]$/u, '');
  if (followUp && shortReply.test(followUp) && !/[,:;?!.。\n]/u.test(followUp)) return 'previous';
  if (!/[:\n]/u.test(instruction) && (revision.test(instruction) || revisionEn.test(instruction) ||
      (joint && jointReference.test(instruction)))) return 'previous';
  return 'unmarked';
}

/** Only for ordinary owner messages. The caller supplies readable, pre-admission
 * rows in session order. Follow the last user request, never a late worker
 * response from an unrelated turn. A quote takes precedence over proximity.
 */
export function questionHistory(question: GroupMessage, history: GroupMessage[], joint: boolean,
  fallback: 'empty' | 'conversation' = 'empty'): GroupMessage[] {
  if (!history.length) return [];
  const scope = question.replyTo ? 'quote' : reference(question.text, joint);
  // Unmarked rounds may be an ongoing conversation. An explicit reset or
  // a request for the last answer must still take precedence in that mode.
  if (scope === 'unmarked') return fallback === 'conversation' ? history : [];
  if (scope === 'fresh') return [];
  if (scope === 'transcript') return history;
  const target = scope === 'quote' ? history.find(row => row.id === question.replyTo)
    : history.findLast(row => row.authorKind === 'user');
  if (!target) return [];
  if (!target.turnId) return [target];
  if (scope === 'quantity' && quantityFollowup(target.text)) {
    const chain = quantityChain(history, target);
    if (chain) return chain;
  }
  // Selecting one answer must not bring in contrasting answers from its peers.
  return history.filter(row => row.turnId === target.turnId &&
    (target.authorKind === 'user' || row.authorKind === 'user' || row.id === target.id));
}

// "Two more boxes" may need a conversion factor from the original question.
// Walk the authorised suffix once. Cross only adjacent, complete numeric
// exchanges. A missing owner, a late delivery, a quote or a non-text source
// breaks the chain. The usual context budget applies to this selection too.
function quantityChain(history: GroupMessage[], target: GroupMessage) {
  let end = history.length;
  while (end > 0) {
    let start = end - 1;
    const turn = history[start]?.turnId;
    while (start > 0 && history[start - 1]?.turnId === turn) start--;
    const owner = history[start];
    if (!turn || !owner || owner.authorKind !== 'user' || owner.replyTo || owner.hasNonText ||
        owner.attachments?.length || end - start < 2 || (end === history.length && owner !== target)) return;
    for (let i = start + 1; i < end; i++) {
      const reply = history[i];
      if (reply?.authorKind !== 'bot' || reply.replyTo !== owner.id || reply.stopReason !== 'completed' ||
          reply.guestReply || reply.relayReply || reply.failure ||
          reply.hasNonText || reply.attachments?.length || !/^[+−-]?\d+(?:[.,]\d+)?$/u.test(reply.text.trim())) return;
    }
    if (!quantityFollowup(owner.text)) {
      return /\d|[一二两三四五六七八九十百千万]/u.test(unquotedInstruction(owner.text)) ? history.slice(start) : undefined;
    }
    end = start;
  }
}
