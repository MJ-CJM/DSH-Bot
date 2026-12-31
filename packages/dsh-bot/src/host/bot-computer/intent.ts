/** Filter examples and quoted instructions before checking which computer the speaker chose.
 * A positive match still requires a direct decision by the current Agent and a live grant. */
export function directInstruction(text: string) {
  const direct = text
    .replace(/\x60{3}[\s\S]*?(?:\x60{3}|$)/gu, ' ')
    .replace(/^\s*>.*$|“[^”]*”|「[^」]*」|『[^』]*』|‘[^’]*’|"[^"\n]*"/gmu, ' ')
    .trim();
  if (
    !direct ||
    /(?:请勿|不要|不用|无需|别再?|禁止|不允许|不必)\s*(?:帮我|去|在|让|真的|实际|再|直接|马上|立刻|操作|执行)*\s*(?:用|使|运行|装|安装|调|改|写|读|查|停|取消|建|创建|更新|新建|终止|删除|电脑)|\b(?:don['’]t|do not|never)\s+(?:use|install|run|write|edit|read|stop|cancel|create)\b/iu.test(
      direct
    ) ||
    /^(?:如果|假设|假如|举例|比如|示例|引用|转述|不要执行|别执行|what if\b|suppose\b|example\b|do not\b)/iu.test(
      direct
    )
  )
    return '';
  return direct;
}
