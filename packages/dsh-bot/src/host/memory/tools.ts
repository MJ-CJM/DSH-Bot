import type { MemoryRecord } from '../../shared/schema.js';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { HarnessError } from '@deepseek-ai/dsh-llm';
import { defineTool, type ToolRunContext, type ValueSchemaSpec } from '@deepseek-ai/dsh-tools';
import { DshBotError } from '../errors.js';
import type { BotMemoryService } from './service.js';

export const MEMORY_TOOL_NAMES: readonly string[] = ['bot_memory_save', 'bot_memory_search', 'bot_memory_list', 'bot_memory_forget'];

const recordSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    botId: { type: 'string', required: true },
    kind: { type: 'string', enum: ['profile', 'preference', 'fact', 'note'], required: true },
    content: { type: 'string', required: true },
    tags: { type: 'array', items: { type: 'string' }, required: true },
    pinned: { type: 'boolean', required: true },
    createdAt: { type: 'integer', required: true },
    updatedAt: { type: 'integer', required: true },
    scope: { type: 'string', enum: ['private', 'shared'] },
    source: {
      type: 'object',
      additionalProperties: false,
      properties: {
        sessionId: { type: 'string' },
        at: { type: 'integer', required: true },
        by: { type: 'string', enum: ['model', 'user'], required: true },
      },
    },
  },
} as const satisfies ValueSchemaSpec;

const listOutput = {
  schema: { type: 'array', items: recordSchema } as const,
  render: (_args: unknown, value: unknown) => [{ type: 'text' as const, text: JSON.stringify(value) }],
};

/** Definitions bind both the trusted Bot service and the owning Agent, never model arguments. */
export function createMemoryTools(memory: BotMemoryService, owner: Agent, observed: (rows: MemoryRecord[]) => Promise<void> = async () => {},
  policy: 'standard' | 'private' | 'shared-first' | 'own-work' = 'standard', onSaved?: (result: { id: string; deduplicated: boolean }) => Promise<void>) {
  const sharedOnly = (includePrivate?: boolean) => policy === 'shared-first' ? includePrivate !== true :
    policy === 'own-work' && includePrivate === false;
  const sourceChoice: Record<string, { type: 'boolean'; description: string }> = policy !== 'standard' && policy !== 'private' ? { includePrivate: { type: 'boolean',
    description: policy === 'own-work' ? "This question is about your own work. Includes your own readable private records by default. Set false to use published shared facts only." :
      "Only set true when the answer needs this Bot's own saved knowledge or experience. Private sources may require approval before sharing." } } : {};
  const authorize = (exec: ToolRunContext) => {
    if (exec.agent !== owner) throw new DshBotError('bot/invalid', 'Memory tool belongs to another agent');
    exec.signal.throwIfAborted();
  };
  return [
    defineTool({
      name: 'bot_memory_save',
      description:
        'Save explicit user preferences or durable facts for this Bot. Facts (kind=fact) await owner confirmation before recall. ' +
        'Do not save one-off information, secrets, or API keys.',
      parameters: {
        content: {
          type: 'string',
          required: true,
          description: 'A durable fact or explicit preference; at most 2048 UTF-8 bytes.',
        },
        kind: { type: 'string', enum: ['profile', 'preference', 'fact', 'note'] },
        tags: { type: 'array', items: { type: 'string' } },
        pinned: { type: 'boolean' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            id: { type: 'string', required: true },
            deduplicated: { type: 'boolean', required: true },
          },
        },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      async execute(args, exec) {
        authorize(exec);
        try {
          const result = await memory.save(args, { sessionId: owner.session.id, at: Date.now(), by: 'model' }, exec.signal);
          if (result.deduplicated) await onSaved?.(result);
          return result;
        } catch (error) {
          // rc.2 ToolRuntime preserves structured codes only from HarnessError.
          if (error instanceof DshBotError && error.code === 'memory/rejected') {
            throw new HarnessError(error.message, error.code);
          }
          throw error;
        }
      },
    }),
    defineTool({
      name: 'bot_memory_search',
      description: policy === 'private' ? 'Search this Bot’s own private memories.' : policy === 'shared-first' ? 'Search published shared facts relevant to the question. Prefer the supplied material first.' :
        "Search this Bot's private memories and published user-shared facts before asking the user again.",
      parameters: {
        ...sourceChoice,
        query: { type: 'string', required: true },
        limit: { type: 'integer', description: 'Maximum results, from 1 to 200.' },
      },
      output: listOutput,
      async execute(args, exec) {
        authorize(exec);
        const { includePrivate, ...fields } = args as typeof args & { includePrivate?: boolean };
        return memory.search(fields, exec.signal, observed, sharedOnly(includePrivate));
      },
    }),
    defineTool({
      name: 'bot_memory_list',
      description: policy === 'private' ? 'List this Bot’s own private memories.' : policy === 'shared-first' ? "List published shared facts. An empty shared list says nothing about this Bot's private memory." :
        "List this Bot's private memories and published shared facts; candidates and conflicts are excluded.",
      parameters: {
        ...sourceChoice,
        tag: { type: 'string' },
        pinned: { type: 'boolean' },
        limit: { type: 'integer', description: 'Maximum results, from 1 to 200.' },
      },
      output: listOutput,
      async execute(args, exec) {
        authorize(exec);
        const { includePrivate, ...fields } = args as typeof args & { includePrivate?: boolean };
        return memory.list(fields, exec.signal, observed, sharedOnly(includePrivate));
      },
    }),
    defineTool({
      name: 'bot_memory_forget',
      description: 'Stop using a memory belonging to this Bot. Affected sessions stay blocked until history and copy cleanup is verified.',
      parameters: { id: { type: 'string', required: true } },
      output: { schema: { type: 'null' }, render: () => [{ type: 'text',
        text: 'Stopped using this memory. Strong forgetting is pending; affected sessions remain blocked.' }] },
      async execute(args, exec) {
        authorize(exec);
        await memory.forget(args, exec.signal);
        return null;
      },
    }),
  ];
}
