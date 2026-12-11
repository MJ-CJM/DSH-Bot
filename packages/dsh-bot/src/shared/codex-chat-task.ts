/** Only an explicit leading delegation in a single human text block opens a draft. */
export function codexChatTask(message: { source: { kind: string }; content: readonly { type: string; text?: string }[] }) {
  const block = message.content[0];
  if (message.source.kind !== 'user' || message.content.length !== 1 || block?.type !== 'text') return;
  const match = /^(?:(?:请\s*)?(?:让|交给|委托)\s*codex(?=[\s:：，,\u3400-\u9fff])|(?:ask|have)\s+codex\s+(?:to\s+)?)[\s:：，,]*([\s\S]+)$/iu.exec(block.text?.trim() ?? '');
  return match?.[1]?.trim() || undefined;
}
