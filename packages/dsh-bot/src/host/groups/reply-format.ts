import { unquotedInstruction, type ReplyFormat } from '../../shared/group-reply-format.js';

// Group prompts and native worker instructions use the same validated shape.
// Describe the constraints, not a candidate answer. Never interpolate the user's text.
export function workerFormatHint(format: ReplyFormat | undefined) {
  if (!format) return '';
  switch (format.kind) {
    case 'han':
      return `请先在心中独立求解。若问缺什么，排除题中已经提供的条件，找到尚缺的那一项。核对答案的每个字，最后直接给出答案，恰好 ${format.length} 个汉字，无前缀、标点或解释。`;
    case 'name':
      return '先辨清所问对象。若问缺什么，排除题中已经提供的条件，找到尚缺的那一项。直接给出所求的名称，无前缀、冒号、标点或解释。';
    case 'number':
      return 'Return just the requested number, without a label, units, punctuation around it or Markdown.';
  }
}

export function replyFormatHint(source: string, format?: ReplyFormat): string {
  const instruction = unquotedInstruction(source);
  const compact = /(?:只|仅)(?:需|要|用)?(?:回复|回答|答|返回|输出|给出|写|回|报)|(?:一句话|不附解释|无需解释)|\b(?:answer|reply|respond|output|return) (?:with )?(?:only|just)|\bno explanation\b/iu.test(instruction);
  if (!compact) return '';
  if (!/\p{Script=Han}/u.test(instruction)) {
    return 'Give only the requested result. Check the format silently. Preserve explicit formatting and disclose missing evidence or disagreement.\n';
  }
  const shape = format?.kind === 'han' ? `最终回复必须恰好是${format.length}个汉字。` : '';
  return `输出格式：${shape}只输出该结果。省略引导语、标签、推导和复核过程，保留原题明确要求的格式。无法确定或存在分歧时如实说明，不得猜测。\n`;
}
