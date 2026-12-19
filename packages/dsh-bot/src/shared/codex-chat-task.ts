/** Only an explicit leading delegation in a single human text block opens a draft. */
import type { Executor } from './external-dispatch.js';
const aliases = new Map<string, Executor>([
  ['codex', 'codex'],
  ['claudecode', 'claude-code'],
  ['opencode', 'opencode'],
  ['qwencode', 'qwen-code'],
  ['devecocode', 'deveco'],
]);
export function directedTask(message: {
  source: { kind: string };
  content: readonly { type: string; text?: string }[];
}) {
  const block = message.content[0];
  if (message.source.kind !== 'user' || message.content.length !== 1 || block?.type !== 'text') return;
  const match =
    /^(?:(?:请\s*)?(?:让|用|交给|委托)\s*(codex|claude[ -]?code|opencode|qwen[ -]?code|deveco[ -]?code)(?=[\s:：，,\u3400-\u9fff])|(?:ask|have)\s+(codex|claude[ -]?code|opencode|qwen[ -]?code|deveco[ -]?code)\s+(?:to\s+)?)[\s:：，,]*([\s\S]+)$/iu.exec(
      block.text?.trim() ?? '',
    );
  const id = aliases.get((match?.[1] ?? match?.[2] ?? '').toLowerCase().replace(/[ -]/g, ''));
  const text = match?.[3]?.trim();
  if (id && text) return { executor: id, text };
}
export function codexChatTask(message: Parameters<typeof directedTask>[0]) {
  const task = directedTask(message);
  return task?.executor === 'codex' ? task.text : undefined;
}
