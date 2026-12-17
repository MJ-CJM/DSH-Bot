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
  if (trailing) {
    const question = trailing[1]!.trim();
    const identities = directory.filter(bot => [bot.name, bot.id, ...roleAliases(bot.builtinRole)].some(alias => {
      if (!alias) return false;
      const escaped = alias.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
      return new RegExp(`(?<![a-z0-9_-])${escaped}(?![a-z0-9_-])`, 'iu').test(question);
    }));
    if (identities.length === 1 && identities[0]!.id === targetId && !hasCredential(question)) return { text: question, quoted: false };
  }
  // Only an affirmative instruction at the start can introduce this form.
  // Never search arbitrary prose for a command or forward its surrounding text.
  const directed = /^(?:(?:连通性|通信|消息|协作)?(?:验证|测试|复验|复测)[。！：:]\s*)?(?:请|麻烦)?(?:你)?(?:帮我)?(?:(?:用|通过)\s*bot_message\s*)?向\s*[@＠]?/iu.exec(input);
  const prefix = directed ?? /^(?:[@＠]|(?:请|麻烦)?(?:你)?(?:再|直接)?(?:帮我)?(?:转?问(?:问|一下|下)?|让|请|告诉|通知|转告|追问|交给|转给|派给|交由)\s*[@＠]?|(?:please\s+)?(?:ask|tell|notify|message|hand\s+(?:(?:this|it)\s+)?(?:off\s+)?to)\s+[@＠]?)/iu.exec(input);
  if (!prefix) return;
  const rest = input.slice(prefix[0].length);
  const matches = directory.flatMap(bot => [...new Set([bot.name, bot.id, ...roleAliases(bot.builtinRole)])].filter(alias => {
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
