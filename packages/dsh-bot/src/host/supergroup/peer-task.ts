import { roleAliases, type BuiltinRole } from '../../shared/builtin-team.js';
import { hasCredential } from '../../shared/secrets.js';

type Directory = readonly { id: string; name: string; builtinRole?: BuiltinRole }[];
type PeerMaterial = { text: string; quoted: boolean; directQuestion?: true };

/** A request for a particular reply is itself the question. The requested words alone would change its meaning. */
export const asksForSpecificReply = (text: string) =>
  /^(?:请?(?:只|仅)(?:回复|回答|答复|答|输出|返回)|(?:please\s+)?(?:only\s+(?:reply|respond|answer|return|output)|(?:reply|respond|answer|return|output)\s+only)\b)/iu.test(text);

// Only a fixed negative tool constraint may cross a clause boundary. Do not authorize arbitrary trailing prose.
const noToolsSuffix = /^[，,][ \t]*(?:请?(?:不用|不(?:要)?(?:调用|使用)|无需(?:调用|使用)?)(?:任何|其他|其它)?工具|(?:do not use|without(?: using)?|no)(?: any| other)? tools?)[。.!！]?$/iu;

export function addressedPeerTask(raw: string, targetId: string, directory: Directory, completeBody = false) {
  return addressedPeerMaterial(raw, targetId, directory, completeBody)?.text;
}

/** Extract the addressed part of a real human input. Never accept the main model's proposed
 * text as evidence that a private chat fragment can be forwarded. */
export function addressedPeerMaterial(raw: string, targetId: string, directory: Directory, completeBody = false): PeerMaterial | undefined {
  const input = raw.trimStart();
  // "What can Jarvis do? Ask him." Limit the projection to the last self-contained
  // question and require an unambiguous directory identity in that question.
  const trailing = /([^\n\r:：,，;；。！？!?]+[?？])\s*(?:你(?:再|帮我)?)?(?:问问|问一下|问下)(?:他|她|对方)[。！!]?\s*$/u.exec(input);
  if (trailing?.[1]) {
    const question = trailing[1].trim();
    const identities = directory.filter(bot => [bot.name, bot.id, ...roleAliases(bot.builtinRole)].some(alias => {
      if (!alias) return false;
      const escaped = alias.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
      return new RegExp(`(?<![a-z0-9_-])${escaped}(?![a-z0-9_-])`, 'iu').test(question);
    }));
    // Follow-up aliases can add several directory rows for the same recipient.
    if (identities.length > 0 && identities.every(bot => bot.id === targetId) && !hasCredential(question))
      return { text: question, quoted: false };
  }
  // Only an affirmative instruction at the start can introduce this form.
  // Never search arbitrary prose for a command or forward its surrounding text.
  const directed = /^(?:(?:连通性|通信|消息|协作)?(?:验证|测试|复验|复测)[。！：:]\s*)?(?:请|麻烦)?(?:你)?(?:帮我)?(?:(?:用|通过)\s*bot_message\s*)?向\s*[@＠]?/iu.exec(input);
  const prefix = directed ?? /^(?:[@＠]|(?:请|麻烦)?(?:你)?(?:再|直接)?(?:帮我)?(?:转?问(?:问|一下|下)?|让|请|告诉|通知|转告|追问|交给|转给|派给|交由)\s*[@＠]?|(?:please\s+)?(?:ask|tell|notify|message|hand\s+(?:(?:this|it)\s+)?(?:off\s+)?to)\s+[@＠]?)/iu.exec(input);
  if (!prefix) return;
  const rest = input.slice(prefix[0].length);
  // Keep the entire recipient span in the tie check. A literal name such as
  // 「Desk」 must not win over an equally valid quoted reference to Desk.
  const quotedName = directed && /^(?:「[^」\r\n]+」|“[^”\r\n]+”|"[^"\r\n]+")(?=\s*(?:提问|询问)\s*[:：]?\s*[「“"])/u.exec(rest)?.[0];
  const aliases = (bot: Directory[number]) => {
    const names = new Set([bot.name, bot.id, ...roleAliases(bot.builtinRole)]);
    if (quotedName) {
      const inner = quotedName.slice(1, -1).normalize('NFKC').toLowerCase();
      if ([...names].some(name => name && name.normalize('NFKC').toLowerCase() === inner)) names.add(quotedName);
    }
    return [...names];
  };
  const matches = directory.flatMap(bot => aliases(bot).filter(alias => {
    if (!alias || rest.slice(0, alias.length).normalize('NFKC').toLowerCase() !== alias.normalize('NFKC').toLowerCase()) return false;
    const after = rest.slice(alias.length);
    if (directed) return /^\s*(?:提问|询问)\s*[:：]?\s*[「“"]/u.test(after) ||
      /^\s*(?:询问|查询|了解)(?:一下|下)?(?:当前|目前|现在|最新)?(?:的)?(?:工作|任务)?(?:进度|进展|状态)[。？?！!]?\s*$/u.test(after);
    if (/^[「“"]/u.test(after)) return true;
    // The name must end at a separator or a task verb. Desktop 2026-12-03: "交给杂活哥翻译 …" was missed.
    return /^(?:\s|[：:,，]|把|查|调研|研究|分析|解释|比较|总结|核对|给|看看|帮|再|搜|为什么|有啥|有什么|有哪些|有没有|如何|怎么|能否|是否|翻译|翻成|译成|译|写|改写|改|润色|校对|检查|整理|起草|拟|处理|做|计算|算|统计|列|找|生成|准备|回答|回复|答|画|设计|规划|安排|用的是|使用的是|汇报|报告|反馈|汇总|评估|估算|介绍|讲|说明|想)/u.test(after);
  }).map(alias => ({ id: bot.id, length: alias.length }))).sort((a, b) => b.length - a.length);
  const match = matches[0];
  // A user may also delegate the choice of teammate to their Bot.
  const anyPeer = /^(?:(?:一位|一个|其他|别的|合适的)(?:合适的)?\s*(?:bot|机器人|助手)|(?:a|another) teammate)\s*/iu.exec(rest);
  if (match && (match.id !== targetId || matches.some(row => row.length === match.length && row.id !== targetId))) return;
  const length = match?.length ?? (directed ? undefined : anyPeer?.[0].length);
  if (!length) return;
  const task = rest.slice(length);
  const body = (directed ? task.replace(/^\s*(?:提问|询问|查询|了解)(?:一下|下)?/u, '') : task).replace(/^\s*[:：,，]?\s*/u, '');
  // Explicit quotes delimit the entire intended material. For an unquoted directive,
  // take only the addressed clause, excluding following commentary to the main Bot.
  const quoted = /^(?:「([^」]+)」|“([^”]+)”|"([^"]+)")/u.exec(body);
  if (!quoted && /^["“「]/u.test(body)) return;
  if (!quoted && completeBody) return body.trim() && !hasCredential(body) ? { text: body.trim(), quoted: false } : undefined;
  const text = (quoted ? quoted[1] ?? quoted[2] ?? quoted[3] : /^[^\n\r，,;；。！？!?]+[。！？!?]?/u.exec(body)?.[0]?.split(/\.\s/u)[0])?.trim();
  if (!text || hasCredential(text)) return;
  // A single complete, explicitly addressed question needs no rewriting. A
  // fragment of a longer task or a request to choose a peer is still a draft.
  if (match && !quoted && /(?:问(?:问|下|一下)?|ask)\s*[@＠]?$/iu.test(prefix[0])) {
    const whole = body.trim(), specific = asksForSpecificReply(text);
    if (text === whole && (specific || (/[?？]$/u.test(text) && text.length > 1))) {
      return { text, quoted: false, directQuestion: true };
    }
    // A multi-clause dispatch to Sidekick retains the existing review of the complete body.
    if (specific && noToolsSuffix.test(whole.slice(text.length)) &&
        !directory.some(bot => bot.id === targetId && bot.builtinRole === 'sidekick')) {
      return { text: whole, quoted: false, directQuestion: true };
    }
  }
  return { text, quoted: !!quoted && !!match };
}

const taskQuote = /^(?:「([^」]+)」|“([^”]+)”|"([^"]+)")/u;
const privateDispatch = /仅供你|仅给你|只(?:供|给)你|(?:不要|别|不许)(?:转发|分享|派发|外传)|仅限私聊|\b(?:do not|don't) (?:forward|share|delegate)\b/iu;
const dispatchPrefix = /^(?:[@＠]|(?:请|麻烦)?(?:你)?(?:再|直接)?(?:帮我)?(?:问(?:问|一下|下)?|让|请|告诉|通知|转告|追问|交给|转给|派给|交由)\s*[@＠]?|(?:please\s+)?(?:ask|tell|notify|message|assign\s+to|hand\s+(?:(?:this|it)\s+)?(?:off\s+)?to)\s+[@＠]?)/iu;
const taskBoundary = /^(?:\s|[：:,，]|把|查|调研|研究|分析|解释|比较|总结|核对|给|看看|帮|再|搜|为什么|如何|怎么|能否|是否|翻译|翻成|译成|译|写|改写|改|润色|校对|检查|整理|起草|拟|处理|做|计算|算|统计|列|找|生成|准备|回答|回复|答|画|设计|规划|安排|汇总|评估|估算|介绍|讲|说明|想)/u;
const assignmentVerb = /^(?:派发(?:任务)?|发(?:送)?(?:一条|条|个)?(?:任务|指令|消息)|下达(?:任务|指令))\s*[:：]\s*/u;
const jointRecipient = /^(?:和|或|与|及|、|跟|并请|and\b|or\b)/iu;
const quoteText = (match: RegExpExecArray) => (match[1] ?? match[2] ?? match[3])?.trim();

export function addressedDispatchTask(raw: string, targetId: string, directory: Directory) {
  if (privateDispatch.test(raw)) return;
  return projectPeerTask(raw, targetId, directory, { namedOnly: true });
}

function matchDispatchName(input: string, directory: Directory) {
  const quote = taskQuote.exec(input);
  const key = (name: string) => name.normalize('NFKC').toLowerCase().replace(/\s+/gu, '');
  const matches = [];
  for (const { id, name, builtinRole } of directory) {
    for (const alias of [id, name, ...roleAliases(builtinRole)]) {
      if (!alias) continue;
      if (quote) {
        if (key(quoteText(quote) ?? '') === key(alias)) matches.push({ id, length: quote[0].length });
        continue;
      }
      const pattern = alias.trim().split(/\s+/u).map(part => part.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'))
        .join(/\p{Script=Han}/u.test(alias) ? '[ \t]*' : '[ \t]+');
      const raw = new RegExp(`^(?:${pattern})`, 'iu').exec(input)?.[0];
      if (!raw) continue;
      const after = input.slice(raw.length);
      if (!after || taskBoundary.test(after) || /^(?:修复|修改|测试|补齐|发(?:送)?|派发|下达|、)/u.test(after)) {
        matches.push({ id, length: raw.length });
      }
    }
  }
  const first = matches.sort((a, b) => b.length - a.length)[0];
  if (!first) return;
  const botId = matches.some(match => match.length === first.length && match.id !== first.id) ? undefined : first.id;
  return { botId, length: first.length };
}

function namedTask(body: string): string | undefined {
  if (!/[\p{L}\p{N}]/u.test(body) || jointRecipient.test(body)) return;
  const quoted = taskQuote.exec(body);
  if (quoted) return quoteText(quoted);
  if (/^["“「]|^(?:发|派发|发送|下达)(?:一条|条|个)?(?:任务|指令|消息)[。！!]?$|^(?:刚才|上一(?:个|条|轮)|[这那][个条份段])/u.test(body)) return;
  const structured = leaderDispatchTask(body);
  if (structured) return structured;
  const clause = /^[^\n\r，,;；。！？!?]+[。！？!?]?/u.exec(body)?.[0]?.split(/\.\s/u)[0]?.trim();
  return clause === body ? clause : undefined;
}

/** Bind explicit addressees before the model can exercise a leader's selection grant. */
export function namedDispatchIntent(raw: string, directory: Directory): { botId?: string; task?: string } | undefined {
  const input = raw.trim();
  const taskFirst = /^(?:请|麻烦)?(?:你)?(?:帮我)?(?:把|将)(.+)(?:派发给|分配给|指派给|交由|交给|派给)([^。！!\r\n]+)[。！!]?$/su.exec(input);
  const suffixName = taskFirst?.[2]?.trim();
  const suffixTask = taskFirst?.[1]?.trim();
  if (suffixName && suffixTask) {
    const name = matchDispatchName(suffixName, directory);
    if (!name || name.length !== suffixName.length) return {};
    return { botId: name.botId, task: privateDispatch.test(input) ? undefined : namedTask(suffixTask) };
  }

  const prefix = /^(?:请|麻烦)?(?:你)?(?:再|直接)?(?:帮我)?(?:派发给|分配给|指派给|安排|给)\s*[@＠]?/u.exec(input) ?? dispatchPrefix.exec(input);
  const rest = input.slice(prefix?.[0].length ?? 0);
  const name = matchDispatchName(rest, directory);
  if (!name) return;
  const remainder = rest.slice(name.length);
  if (!prefix && !/^\s*[:：,，]/u.test(remainder)) return;
  const body = remainder.replace(/^\s*[:：,，]?\s*/u, '');
  if (jointRecipient.test(body) || matchDispatchName(body, directory)) return {};
  if (privateDispatch.test(input)) return { botId: name.botId };
  if (/^发(?:送)?(?:一条|条|个)?(?:派发)?测试消息[。！!]?$/u.test(body)) {
    return { botId: name.botId, task: '请回复「收到」，用于验证派发。' };
  }
  return { botId: name.botId, task: namedTask(body.replace(assignmentVerb, '')) };
}

/** Project only the current, self-contained assignment. Quotes can delimit a larger task. */
export function leaderDispatchTask(raw: string) {
  const input = raw.trim();
  if (privateDispatch.test(input)) return;
  const delegation = /^(?:请|麻烦)?(?:你)?(?:帮我)?(?:安排|选|找|交给|派给|让)\s*(?:一位|一个|一名)?\s*(?:合适的?|其他|别的)\s*(?:成员|队友|同事|机器人|agent\b|bot\b)\s*[:：]?\s*/iu.exec(input) ??
    /^(?:please\s+)?(?:ask|assign|have)\s+(?:an appropriate|a suitable|another)\s+(?:member|teammate|agent|bot)\b\s*[:：]?\s*/iu.exec(input);
  const body = delegation ? input.slice(delegation[0].length) : input;
  const quoted = taskQuote.exec(body);
  const task = quoted ? quoteText(quoted) : body.trim();
  if (!task || /^[「“"]/u.test(task) || !/[\p{L}\p{N}]/u.test(task)) return;
  const directive = /^(?:请|麻烦)?(?:你)?(?:帮我)?(?:核对|审核|审查|评审|检查|整理|总结|比较|评估|验证|起草|列出|编写|翻译|输出|产出|调研|实现|修改|修复|补齐|测试|(?:只)?回复)\s*/u.exec(task) ??
    /^(?:please\s+)?(?:review|check|compare|summarize|draft|verify|translate|list|fix|implement|update|write|test|reply with)\s+/iu.exec(task);
  const subject = directive ? task.slice(directive[0].length) : task;
  if (!/^[^，,。！？!?]*[\p{L}\p{N}]/u.test(subject) ||
    /^(?:一下[。.!！]?$|刚才|上一(?:个|条|轮)|前面|[这那][个条份段]|(?:this|that|the previous)\b)/iu.test(subject)) return;
  if (quoted) return delegation ? task : undefined;
  if (!directive || /[\n\r]|[;；。！？!?].|[？?]$|\.\s+\S/u.test(task)) return;
  const qualifiers = task.split(/[，,]/u).slice(1);
  const taskQualifier = /^(?:(?:重点|范围|格式|输出|列出|只看|并给出)\s*\S|(?:focus on|format|limit to|include)\b[:\s]+\S)/iu;
  if (qualifiers.some(clause => !taskQualifier.test(clause.trim()))) return;
  return task;
}

const teamBriefBoundary = /[\r\n]+|[。！？!?；;]+|\.\s+/u;
const explicitTeamSelection = /(?:你(?:可|来)?|请|由\s*(?:Leader|组长)\s*)(?:自主|自行|自己)\s*(?:选|组队|安排)|(?:choose|select|pick)\b[^\r\n。！？!?]{0,80}\b(?:yourself|on your own)\b/iu;
const doNotShareBrief = /(?:^|[\r\n])\s*(?:[-*]\s+)?(?:私人备注|仅限本人|私下说明|private notes?)\s*[:：]/iu;

function goalStatement(input: string, compound: boolean) {
  if (!input || /[？?]$/u.test(input)) return false;
  if (leaderDispatchTask(input)) return true;
  const opening = /^(?:我(?:想要|想|要|希望)|我们(?:想|要)|目标是|请帮我|帮我)\s*|^(?:请)?(?:验收|迁移|建|开发|设计|筹备|组织|搭建|制作|完成|准备|创建|写|做)\s*|^(?:请)?(?:把|将)\s*(?=.+迁移)|^(?:I (?:want|need) to |we want to |(?:please )?(?:build|create|plan|design|develop|organize|prepare|migrate)\s+)/iu.exec(input);
  const goal = opening && input.slice(opening[0].length).trim();
  return !!goal && !/^(?:刚才|上次|继续|知道|了解|问|确认能否|(?:that|it|continue|know|ask)\b)/iu.test(goal) &&
    !(compound ? /^[这那][个条份段件](?:任务|东西|问题|材料|安排|活|事)?[。！.!]?$/u
      : /^[这那][个条份段件]/u).test(goal) && /[\p{L}\p{N}]/u.test(goal);
}

/** A compound brief must explicitly entrust selection before we share all of its clauses. */
export function leaderTeamGoal(raw: string) {
  if (privateDispatch.test(raw) || doNotShareBrief.test(raw)) return;
  const assignment = leaderDispatchTask(raw);
  if (assignment) return assignment;
  const input = raw.trim();
  const [opening] = input.split(/\r?\n/u);
  const first = opening?.split(teamBriefBoundary, 1)[0]?.trim();
  const compound = /[\r\n]|[。！？!?].|\.\s+\S/u.test(input);
  if (!first || !goalStatement(first, compound) || /[？?]$/u.test(input)) return;
  if (compound && !explicitTeamSelection.test(opening ?? '')) return;
  return input;
}

export function hasAddressedTeamDispatch(raw: string, directory: Directory) {
  const addressed = (text: string) => Boolean(namedDispatchIntent(text, directory) ||
    directory.some(bot => addressedDispatchTask(text, bot.id, directory)));
  return addressed(raw) || raw.split(/[，,]|[\r\n]+|[。！？!?；;]+|\.\s+/u).some(clause =>
    addressed(clause.trim().replace(/^(?:[-*•]\s+|\d+[.)、]\s*)/u, '')));
}

function projectPeerTask(raw: string, targetId: string, directory: Directory,
  { completeBody, namedOnly }: { completeBody?: boolean; namedOnly?: boolean }) {
  const input = raw.trimStart();
  // "What can Jarvis do? Ask him." Limit the projection to the last self-contained
  // question and require an unambiguous directory identity in that question.
  const trailing = /([^\n\r:：,，;；。！？!?]+[?？])\s*(?:你(?:再|帮我)?)?(?:问问|问一下|问下)(?:他|她|对方)[。！!]?\s*$/u.exec(input);
  if (trailing?.[1]) {
    const question = trailing[1].trim();
    const identities = directory.filter(bot => [bot.name, bot.id, ...roleAliases(bot.builtinRole)].some(alias => {
      if (!alias) return false;
      const escaped = alias.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
      return new RegExp(`(?<![a-z0-9_-])${escaped}(?![a-z0-9_-])`, 'iu').test(question);
    }));
    if (identities.length === 1 && identities[0]?.id === targetId && !hasCredential(question)) return question;
  }
  const prefix = dispatchPrefix.exec(input);
  if (!prefix) return;
  const rest = input.slice(prefix[0].length);
  const quotedName = namedOnly ? /^(?:「([^」]+)」|“([^”]+)”|"([^"\n]+)")/u.exec(rest) : undefined;
  const matches = directory.flatMap(bot => [...new Set([bot.name, bot.id, ...roleAliases(bot.builtinRole)])].filter(alias => {
    if (quotedName) return alias.normalize('NFKC').toLowerCase() === (quotedName[1] ?? quotedName[2] ?? quotedName[3])?.normalize('NFKC').toLowerCase();
    if (!alias || rest.slice(0, alias.length).normalize('NFKC').toLowerCase() !== alias.normalize('NFKC').toLowerCase()) return false;
    const after = rest.slice(alias.length);
    // The name must end at a separator or a task verb. Desktop 2026-12-03: "交给杂活哥翻译 …" was missed.
    return taskBoundary.test(after);
  }).map(alias => ({ id: bot.id, length: quotedName?.[0].length ?? alias.length }))).sort((a, b) => b.length - a.length);
  const match = matches[0];
  // A user may also delegate the choice of teammate to their Bot.
  const anyPeer = /^(?:(?:一位|一个|其他|别的|合适的)(?:合适的)?\s*(?:bot|机器人|助手)|(?:a|another) teammate)\s*/iu.exec(rest);
  if (match && (match.id !== targetId || matches.some(row => row.length === match.length && row.id !== targetId))) return;
  const length = match?.length ?? (namedOnly ? undefined : anyPeer?.[0].length);
  if (!length) return;
  const body = rest.slice(length).replace(/^\s*[:：,，]?\s*/u, '');
  if (namedOnly && /^(?:和|或|与|及|、|跟|或者|以及|并请|and\b|or\b)/iu.test(body)) return;
  // Explicit quotes delimit the entire intended material. For an unquoted directive,
  // take only the addressed clause, excluding following commentary to the main Bot.
  const quoted = taskQuote.exec(body);
  if (!quoted && /^["“「]/u.test(body)) return;
  if (!quoted && completeBody) return body.trim() && !hasCredential(body) ? body.trim() : undefined;
  const text = (quoted ? quoted[1] ?? quoted[2] ?? quoted[3] : /^[^\n\r，,;；。！？!?]+[。！？!?]?/u.exec(body)?.[0]?.split(/\.\s/u)[0])?.trim();
  // Ask for explicit quotes instead of silently dropping an unquoted constraint.
  if (namedOnly && !quoted && text !== body.trim()) return;
  return text && !hasCredential(text) ? text : undefined;
}
