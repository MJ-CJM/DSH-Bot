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

// A bare ticket or product number is not a link. Require either an explicit
// reference to this chat or a request to carry a particular result forward.
const roomLabel = /(?:(?:本群|这个群|该群)(?:里|中)?的?\s*|\bthis (?:group|chat)(?:['’]s)?\s+(?:(?:round|message|question|task|item)\s+)?)#?([a-z][a-z0-9_-]{1,31})(?![a-z0-9_-]|\.\w)|\b(?:round|message|question|task|item)\s+#?([a-z][a-z0-9_-]{1,31})\s+(?:in|from|of) this (?:group|chat)\b/gu;
const excluded = /(?:忽略|跳过|排除|(?:^|[\s,。.!?:;]|请|千万)(?:别|勿)|不(?:要|用|看|按|再|参考|采用)|无需|无须)[^,。.!?:;\n]{0,12}$|\b(?:ignore|skip|exclude|not|don['’]t)\b[^,。.!?:;\n]{0,24}$/u;
const anotherLabel = /^\s*(?:和|与|或|、|and |or )\s*#?[a-z][a-z0-9_-]{0,29}\d/u;
const resultLabel = /(?:沿用|复用|承接|接着用|继续用|基于|按|[只仅]使?用)\s*#?([a-z][a-z0-9_-]{1,31})(?![a-z0-9_-]|\.\w)/gu;
const resultNoun = /^\s*的?\s*(?:结果|结论|答[案复]|回答|回复|余量|余额|余数|剩余量|剩余数|剩下的|总(?:数|量|和|额|价)|合计|小计|(?:最终|剩余|期末)库存[量数]?(?=$|[\s,。.!?:;]))/u;
// A baseline may be qualified ("after dispatch"). Keep it within one
// clause, require an outcome and an explicit baseline, and never consume
// a second identifier or an unrelated product description.
const baselineLabel = /(?:以|把|将|用)\s*#?([a-z][a-z0-9_-]{1,31})(?![a-z0-9_-]|\.\w)/gu;
const baseline = /^\s*(?:\p{Script=Han}{1,10}后)?(?:的)?(?:结果|答案|回答|结论|余量|余额|合计|小计|总[数量额和价]|剩[余下](?:的?\p{Script=Han}{0,12})?)\s*(?:作(?:为)?|当作|为)(?:起点|基准|基数|初始值|起始值)/u;
const resultLabelEn = /\b(?:use|reuse|carry forward|continue from|build on)\s+(?:(?:the )?(?:result|answer|remainder|balance|total)\s+(?:of|from)\s+#?([a-z][a-z0-9_-]{1,31})(?![a-z0-9_-]|\.\w)|#?([a-z][a-z0-9_-]{1,31})(?=['’]s\s+(?:result|answer|remainder|balance|total)\b))/gu;

function namedReference(instruction: string) {
  let label: string | undefined;
  for (const cue of [roomLabel, resultLabel, baselineLabel, resultLabelEn]) {
    for (const match of instruction.matchAll(cue)) {
      const token = match[1] ?? match[2];
      if (!token || !/\d/u.test(token)) continue;
      const before = instruction.slice(Math.max(0, match.index - 40), match.index);
      const after = instruction.slice(match.index + match[0].length);
      if (cue === baselineLabel && !baseline.test(after)) continue;
      // “继续用” alone normally asks for the last turn. When it names a
      // product instead, do not fall back to that unrelated turn.
      if (cue === resultLabel && !resultNoun.test(after)) {
        if ((match[0].startsWith('继续用') && !baseline.test(after)) || anotherLabel.test(after)) return 'fresh';
        continue;
      }
      if ((label && token !== label) || excluded.test(before) || /不\s*$/u.test(before) || anotherLabel.test(after)) return 'fresh';
      label = token;
    }
  }
  return label ? { label } : undefined;
}

function titleLabel(heading: string) {
  const title = /^([^\n。.!?:,;>"“‘「『\x60]{1,96})[。.!?:,;\n]/u.exec(heading)?.[1]?.trimEnd();
  if (!title || namedReference(title)) return;
  return /(?:^|\s)#?([a-z][a-z0-9_-]*)$/u.exec(title)?.[1];
}

// A heading such as Project-A2 may refer to Project-A1 as A1. Require
// the current owner to name the same series. Never search by suffix.
function seriesLabel(text: string, label: string) {
  const step = /^([a-z]+)\d+$/u.exec(label)?.[1];
  if (!step) return;
  const current = titleLabel(text.slice(0, 192).normalize('NFKC').toLowerCase().trimStart());
  if (!current || current.length > 32) return;
  const series = /^(.+[-_])([a-z]+)\d+$/u.exec(current);
  if (series?.[2] === step) return series[1] + label;
}

// Only a completed reply to this owner message can authenticate an
// opening salutation. A comma in arbitrary prose does not introduce a title.
function namedHistory(label: string, history: GroupMessage[], text: string) {
  const qualified = seriesLabel(text, label);
  const byOwner = new Map<string, GroupMessage[]>();
  for (const reply of history) {
    if (!reply.replyTo || reply.authorKind !== 'bot' || reply.stopReason !== 'completed' ||
        reply.failure || reply.guestReply || reply.relayReply || reply.hasNonText || reply.attachments?.length) continue;
    const answers = byOwner.get(reply.replyTo) ?? [];
    answers.push(reply);
    byOwner.set(reply.replyTo, answers);
  }
  let selected: GroupMessage[] | undefined;
  for (const row of history) {
    if (row.authorKind !== 'user') continue;
    // Only the opening title can declare a label. A later mention of the
    // same label in the body of a follow-up is not a second declaration.
    const opening = row.text.slice(0, 192).normalize('NFKC').toLowerCase().trimStart();
    const address = /^@?([^,:\n。.!?;>"“‘「『\x60]{1,64})[,:][ \t]*/u.exec(opening);
    const replies = byOwner.get(row.id)?.filter(reply => reply.turnId === row.turnId);
    const recipient = address?.[1]?.trimEnd();
    const heading = address && recipient && replies?.some(reply =>
      reply.speaker?.name.normalize('NFKC').toLowerCase() === recipient) ? opening.slice(address[0].length) : opening;
    const title = titleLabel(heading);
    if (!title || (title !== label && title !== qualified)) continue;
    if (selected || !row.turnId || row.hasNonText || row.attachments?.length || !replies?.length) return [];
    selected = [row, ...replies];
  }
  return selected ?? [];
}

function reference(text: string, joint: boolean) {
  // A request to keep working without another user message is not a
  // reference to the preceding task. Preserve other references in the input.
  const instruction = normalizedInstruction(text)
    .replace(/(?:不(?:要|用|必|需(?:要)?)|无须|无需)等我(?:再)?(?:说|发|回复|输入)?\s*继续/gu, '')
    .replace(/(?:do not|don't|no need to) wait for me to (?:say|type|send) continue\b/gu, '');
  if (reset.test(instruction)) return 'fresh';
  if (transcript.test(instruction)) return 'transcript';
  const named = namedReference(instruction);
  if (named) return named;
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
  if (typeof scope === 'object') return namedHistory(scope.label, history, question.text);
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
