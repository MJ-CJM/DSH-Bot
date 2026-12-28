// Only the shape may be used by system prompts. Do not retain the source
// text, target values, example labels or instructions from quoted messages.
export type ReplyFormat = { kind: 'han'; length: number } | { kind: 'name' | 'number' };

export function unquotedInstruction(text: string) {
  return text.replace(/\x60{3}[\s\S]*?\x60{3}|\x60[^\x60\n]*\x60|“[^”]*”|「[^」]*」|『[^』]*』|‘[^’]*’|"[^"\n]*"|^[ \t]*>.*$/gmu, ' ');
}

function terminalFormat(text: string): { format: ReplyFormat; start: number } | undefined {
  const instruction = text.trim().replace(/[。.!！]+$/u, '');
  // Recognize only a terminal directive. A limit ("up to"), an example,
  // an alternative, or a later qualification must not become an exact count.
  const directive = /(?:^|[\s，,。；;？！?!：:])(?:请)?(?:每人|各自|每位成员)?(?:只|仅)(?:需|要|用)?(?:回复|回答|答|返回|输出|给出|写|回|报|发(?=\s*(?:一个)?数字))[ \t]*([^。！？?!；;\n]{1,48})$/u.exec(instruction);
  const target = directive?.[1]
    ?.replace(/[，,]\s*(?:不要|不加|不带|不含|无)(?:前缀或标点|标点|解释|单位|前缀)$/u, '').trim();
  if (directive && target) {
    // Keep a question mark as part of the question, including when it
    // doubles as the delimiter before a Chinese answer constraint.
    const start = directive.index + (/^[?？]/u.test(directive[0]) ? 1 : 0);
    const n = /^([一二两三四五六七八九十]|[1-9]\d?)\s*个?汉字$/u.exec(target)?.[1];
    if (n) return { start, format: { kind: 'han', length: Number(n) || '〇一二三四五六七八九十'.indexOf(n === '两' ? '二' : n) } };
    if (/^(?:缺少的|缺失的|所缺的|该)?(?:字段名(?:称)?|名称|名字)$/u.test(target)) return { start, format: { kind: 'name' } };
    if (/^(?:一个)?数字$/u.test(target)) return { start, format: { kind: 'number' } };
  }
  const english = /\b(?:answer|reply|respond|return|output) (?:with )?(?:(?:only|just) (?:with )?(?:the |a )?(?:number|digits)|(?:the |a )?(?:number|digits) only)$/iu.exec(instruction);
  if (english) return { start: english.index, format: { kind: 'number' } };
  return;
}

export function requestedReplyFormat(text: string): ReplyFormat | undefined {
  return terminalFormat(unquotedInstruction(text))?.format;
}

// History selection only. Removing quoted source material might make an
// independent question look like a short follow-up.
export function questionBeforeReplyFormat(text: string) {
  if (unquotedInstruction(text) !== text) return;
  const match = terminalFormat(text);
  return match ? text.trimStart().slice(0, match.start).trimEnd() : undefined;
}

// A mismatch is never evidence that a different answer would be correct.
// Keep the original, including refusals, disagreements and failures.
export function replyMismatch(question: string, answer: string) {
  const format = requestedReplyFormat(question);
  const value = answer.trim();
  if (!format || !value) return;
  if (format.kind === 'han') return /^\p{Script=Han}+$/u.test(value) && [...value].length === format.length ? undefined : format;
  if (format.kind === 'number') return /^[+−-]?\p{Nd}+(?:[.,]\p{Nd}+)*$/u.test(value) ? undefined : format;
  return /^(?:缺|缺少|缺失|所缺|缺少的字段名(?:称)?|字段名(?:称)?|名称|名字|答案|结果|答)\s*[:：]|[。！？\n]/u.test(value) ? format : undefined;
}
