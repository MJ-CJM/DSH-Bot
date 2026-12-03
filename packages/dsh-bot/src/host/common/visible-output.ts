import type { ContentBlock } from '@deepseek-ai/dsh-llm';

/** Blocks of a model's final answer that another reader may see. A child's reasoning and
 * tool calls stay in its own session (live run 2026-12-02: both reached a group and a parent chat). */
export function visibleOutput<T extends ContentBlock>(blocks: readonly T[]): T[] {
  return blocks.filter(block => block.type !== 'reasoning' && !(block.type as string).startsWith('tool-'));
}
