// A delivery receipt confirms publication. An explicit first-line marker
// separately tells the Host and the reader that the work needs attention.
export function reportsBlocker(text: string) {
  const first = text.trimStart().split('\n', 1)[0]?.replace(/[*#_]/gu, '').trim();
  if (!first) return false;
  return /^(?:\[\s*(?:blocked|受阻|阻塞)\s*\]|【\s*(?:blocked|受阻|阻塞)\s*】)/iu.test(first) ||
    /^(?:(?:回执|状态|结论|任务状态|status)\s*[:：]\s*(?:受阻|阻塞|blocked)|(?:受阻|阻塞)[，。：:])/iu.test(first);
}
