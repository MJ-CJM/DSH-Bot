import { directInstruction } from './intent.js';

// Chat, message channels and the computer service share the same job policy.
// Keep new policy exports off the older, independently cached text filter.
const target =
  /(?:你(?:自己)?|Bot|自己)\s*的?\s*(?:那台|这台|专属|独立)?电脑|\byour (?:own |dedicated )?computer\b/iu;
const request =
  /(?:请|帮我|替我|给我|(?:使用|用|让|在|交给|交由|到|拿)\s*(?:你|Bot|自己))|\b(?:please|use|using|could you|can you|would you)\b/iu;
const work =
  /运行|执行|测试|验证|跑|处理|保存|编译|安装|生成|创建|检查|计算|算[下个一]|分析|整理|统计|输出|构建|写|打印|转换|比较|复现|调试|新建|下载|汇总|导出|\b(?:run|execute|verify|test|build|save|install|create|process|calculate|check|write|compute|analyze|print|compile|generate|compare|count)\b/iu;

// A limit can only reduce the permissions of the current job. This check is
// independent of the model and also covers text submitted from Bot settings.
export function restrictsInstallation(text: string) {
  return /(?:不要|不必|不用|无需|无须|请勿|禁止|不|勿)\s*安装|\b(?:(?:don['’]t|do not|never)\s+install|without\s+installing)\b/iu.test(text);
}

// Only separate a complete trailing condition. Keep the full prompt for the
// computer. Removing arbitrary negated clauses could turn a refusal into work.
const limitZh =
  /[。！!；;，,\n]\s*请?(?:勿|不要|不必|不用|无需|无须|禁止|不)\s*安装(?:任何)?(?:新的?|额外的?|第三方)?(?:工具|软件|依赖包?|依赖项|库|包)(?:[、，,或和](?:不?读写文件|不?联网|不?访问网络)){0,2}[。！!]?\s*$/u;
const limitEn =
  /(?:[.!;,，\n]\s*(?:please\s+)?(?:do not|don['’]t|never)\s+install|\bwithout\s+installing)\s+(?:any\s+)?(?:(?:new|extra|additional)\s+)?(?:tools?|software|packages?|dependencies)[.!]?\s*$/iu;

export function computerQuestion(text: string) {
  return (
    /电脑|computer\b/iu.test(text) &&
    /有吗|有么|有没有|有.{0,48}[吗么]|在不在|什么状态|在线|可用|能用|开通|启用|哪[台种]|是否有|支持哪些|有什么|能做什么|^\s*(?:do you (?:have|own)|(?:is|are)\b|what(?:'s| is) (?:the status of )?your)/iu.test(
      text
    ) &&
    !(request.test(text) && work.test(text))
  );
}

/** No implicit forwarding of a workspace request, capability question or quoted command. */
export function computerAssignment(text: string): boolean {
  if (text.length > 16000 || !target.test(text)) return false;
  const tail = text.slice(-256);
  const limit = restrictsInstallation(tail) && (limitZh.exec(tail) ?? limitEn.exec(tail));
  const instruction = limit ? text.slice(0, -limit[0].length) : text;
  const direct = directInstruction(instruction).replace(/\x60[^\x60\n]*\x60/g, ' ');
  if (!target.test(direct) || computerQuestion(direct)) return false;
  if (
    limit &&
    (!work.test(direct) || /安装|下载|请问|解释|举个例子|\b(?:install|download|explain|suppose)\b/iu.test(direct))
  )
    return false;
  if (/不(?:运行|执行|安装)|请勿|无须/iu.test(direct)) return false;
  if (
    /不要|不用|无需|不必|禁止|不允许|先别|别用|勿用|只(?:是|想)?(?:问|聊|解释)|假如|假设|如果|比如|举例|如何|怎么|怎样|什么意思|是否支持|有什么|为什么|我[的这台]*电脑|本机上|宿主机上/iu.test(
      direct
    )
  )
    return false;
  if (
    /\b(?:not|never|don['’]t|without|hypothetical|example|my computer|how (?:do|to|can)|can your|is your|does your)\b/iu.test(
      direct
    )
  )
    return false;
  if (
    /电脑.{0,32}(?:什么|哪些|是否|能否|能不能|可以.{0,24}[吗么？?]|安装了|运行着|在跑)/iu.test(direct) &&
    !/帮我|请用|替我/iu.test(direct)
  )
    return false;
  if (!request.test(direct))
    return (
      work.test(direct) && /\bon your (?:own |dedicated )?computer\b/iu.test(direct) && !direct.includes('?')
    );
  const remainder = direct.split(target).at(-1)?.trim();
  return (
    work.test(direct) || (!!remainder && /[\p{L}\d]{2,}/u.test(remainder) && !/[吗么?？]\s*$/u.test(direct))
  );
}
