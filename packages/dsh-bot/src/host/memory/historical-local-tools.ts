import { z } from 'zod';
import { sameBot, type BotKey } from '../../shared/identity.js';
import { botIdSchema, memoryIdSchema } from '../../shared/ids.js';
import { botPatchSchema, botRecordFields } from '../../shared/schema.js';
import { NATIVE_ASK_TOOL } from '../common/human-answers.js';
import type { MemoryKernel } from './op-log.js';
import { memorySaveInputSchema } from './service.js';

const saved = z.strictObject({ id: memoryIdSchema, deduplicated: z.boolean() });
const list = z.strictObject({ todos: z.array(z.strictObject({
  content: z.string().trim().min(1), status: z.enum(['pending', 'in_progress', 'completed']),
})) });
const questions = z.strictObject({
  questions: z.array(z.strictObject({
    id: z.string().min(1), question: z.string().min(1), header: z.string().optional(), multi_select: z.boolean().optional(),
    options: z.array(z.strictObject({ label: z.string(), description: z.string().optional() })).optional(),
  })).min(1),
  timeout: z.union([z.literal(-1), z.number().int().positive().max(2147483)]).optional(),
});
const answers = z.strictObject({ answers: z.array(z.strictObject({
  id: z.string(), selected: z.array(z.string()), custom: z.string().optional(),
})) });
const management = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('get'), id: botIdSchema }),
  z.strictObject({ action: z.literal('update'), id: botIdSchema, input: botPatchSchema }),
]);
const view = botRecordFields.omit({ builtinRole: true, onboarding: true, townCardId: true, starterPrompt: true })
  .extend({ avatar: z.union([botRecordFields.shape.avatar, z.literal('[data-url avatar]')]) });
const managed = z.strictObject({ action: z.enum(['get', 'update']), bots: z.tuple([view]) });

/** Native JSON renderers serialize one object. Reject hidden duplicate keys in an otherwise valid receipt. */
function receipt(text: string): unknown {
  const value: unknown = JSON.parse(text);
  return JSON.stringify(value) === text ? value : undefined;
}

function answered(input: unknown, text: string): boolean {
  const { questions: cards } = questions.parse(input);
  const pending = new Map(cards.map(card => [card.id, card]));
  if (pending.size !== cards.length) return false;
  for (const answer of answers.parse(receipt(text)).answers) {
    const card = pending.get(answer.id);
    if (!card || (!card.multi_select && answer.selected.length > 1) ||
        new Set(answer.selected).size !== answer.selected.length ||
        !answer.selected.every(label => card.options?.some(option => option.label === label))) return false;
    pending.delete(answer.id);
  }
  return pending.size === 0;
}

function ownManagement(input: unknown, text: string, isError: boolean, owner: BotKey): boolean {
  const request = management.parse(input);
  // A failed lookup by name only echoed the caller's identifier. No other Bot record was returned.
  if (isError && request.action === 'get') return text === `Error: Bot '${request.id}' was not found`;
  if (request.id !== owner.botId) return false;
  if (request.action === 'update') {
    const { expectedCreatedAt, expectedUpdatedAt } = request.input;
    if ((expectedCreatedAt === undefined) !== (expectedUpdatedAt === undefined) ||
        (expectedCreatedAt !== undefined && expectedCreatedAt !== owner.botCreatedAt)) return false;
  }
  if (isError) return request.action === 'update' && text === 'Error: the user rejected tool "bot_manage"';
  const header = `Bot ${request.action} completed.\n`;
  if (!text.startsWith(header)) return false;
  const { action, bots: [bot] } = managed.parse(receipt(text.slice(header.length)));
  return action === request.action && bot.id === owner.botId && bot.createdAt === owner.botCreatedAt && bot.updatedAt >= bot.createdAt;
}

/** The caller has linked a prior native assistant call, tool event and result in this main session.
 * This check never authorizes a live tool, adds readers, or sends old answers to another Bot. */
export function reviewedLocalResult(name: string, args: string, text: string, isError: boolean,
  owner: BotKey, kernel: MemoryKernel, sessionId: string): boolean {
  try {
    if (name === 'bot_manage') return ownManagement(JSON.parse(args), text, isError, owner);
    if (isError) return false;
    if (name === 'bot_memory_save') {
      if (!memorySaveInputSchema.safeParse(JSON.parse(args)).success) return false;
      const { id, deduplicated } = saved.parse(receipt(text));
      const snapshot = kernel.snapshot, version = snapshot.versions.get(id);
      // Deduplication keeps the original source, which can be a different session of this Bot.
      return !!version && !snapshot.forgotten.has(id) && version.status !== 'forgotten' &&
        version.memoryId === id && version.scope === 'private' && version.userScope === kernel.scope.scope.id &&
        sameBot(version.ownerBotKey, owner) && (deduplicated || version.sourceRefs.some(ref => ref.sessionId === sessionId));
    }
    if (name === NATIVE_ASK_TOOL) return answered(JSON.parse(args), text);
    if (name === 'todo_write') {
      const { todos } = list.parse(JSON.parse(args));
      if (new Set(todos.map(todo => todo.content)).size !== todos.length) return false;
      const counts = { pending: 0, in_progress: 0, completed: 0 };
      for (const todo of todos) counts[todo.status]++;
      return text === `Updated todo list: ${counts.pending} pending, ${counts.in_progress} in progress, ${counts.completed} completed.`;
    }
  } catch { return false; }
  return false;
}
