import type { Agent } from '@deepseek-ai/dsh-agent';
import { z } from 'zod';

/** The native question tool. Its answers come from the person through the native question card. */
export const NATIVE_ASK_TOOL = 'ask_user_question';
const callSchema = z.object({ questions: z.array(z.object({ id: z.string(), question: z.string().optional(),
  header: z.string().optional() })) });
const resultSchema = z.object({ answers: z.array(z.object({ id: z.string(), selected: z.array(z.string()).default([]),
  custom: z.string().optional() })) });
export interface HumanAnswer { question: string; answer: string }
type Answered = HumanAnswer & { id: string; resultId?: string };

/**
 * The person's own answers to native questions asked after one message of this session (live run 2026-12-09: a
 * confirmed report scope was dropped because the clean draft saw only "写个 loop transformer 的报告"). The person
 * read each question and chose or typed the answer, so it is their input for this turn, like a message they sent.
 * Errors, compacted or malformed results are skipped. `asked` maps each question id to every card that used it,
 * answered or not: a card the person closed still makes its ids ambiguous (review on #92).
 */
function answered(agent: Agent, messageId: string): { answers: Answered[]; asked: Map<string, Set<string>> } {
  const events = agent.session.snapshotEvents(), asked = new Map<string, Set<string>>();
  const start = events.findLastIndex(event => event.type === 'user/message' && event.data.id === messageId);
  if (start < 0) return { answers: [], asked };
  const calls = new Map<string, z.output<typeof callSchema>['questions']>(), answers: Answered[] = [];
  for (const event of events.slice(start + 1)) {
    if (event.type === 'tool/call' && event.data.name === NATIVE_ASK_TOOL) {
      const parsed = parseJson(callSchema, event.data.arguments);
      if (parsed) calls.set(event.data.callId, parsed.questions);
      for (const question of parsed?.questions ?? []) asked.set(question.id, (asked.get(question.id) ?? new Set()).add(event.data.callId));
      continue;
    }
    if (event.type !== 'tool/result' || event.data.message.isError) continue;
    const questions = calls.get(event.data.message.toolCallId);
    calls.delete(event.data.message.toolCallId);
    const content = event.data.message.content;
    if (!questions || content.length !== 1 || content[0]?.type !== 'text') continue;
    for (const row of parseJson(resultSchema, content[0].text)?.answers ?? []) {
      const asked = questions.find(question => question.id === row.id);
      const answer = [...row.selected, ...(row.custom?.trim() ? [row.custom.trim()] : [])].join('; ');
      const question = asked?.question?.trim() || asked?.header?.trim();
      if (question && answer) answers.push({ id: row.id, question, answer, resultId: event.data.message.id });
    }
  }
  return { answers, asked };
}
/**
 * The answers to the questions `ids` names, as draft material, most recent kept within `maxBytes`. One message can
 * carry a task for a teammate and a private matter for this Bot alone (review on #92): only the answers the Bot
 * ties to this task by question id leave the conversation; any other answer stays here. An id that two cards in
 * this turn both used (say `time` for a team review and for a private reminder), whether or not each was answered,
 * cannot say which card it means, so no answer goes with it.
 */
export function humanAnswers(agent: Agent, messageId: string, maxBytes: number, ids: readonly string[]): HumanAnswer[] {
  const wanted = new Set(ids), { answers: rows, asked } = answered(agent, messageId);
  const answers = rows.filter(row => wanted.has(row.id) && asked.get(row.id)?.size === 1)
    .map(({ question, answer }) => ({ question, answer }));
  while (answers.length && Buffer.byteLength(JSON.stringify(answers)) > maxBytes) answers.shift();
  return answers;
}
/** The native id of the latest result that carried an answer: the person's own input in this turn. */
export function latestAnswerId(agent: Agent, messageId: string): string | undefined {
  return answered(agent, messageId).answers.findLast(row => row.resultId)?.resultId;
}
function parseJson<S extends z.ZodType>(schema: S, text: string): z.output<S> | undefined {
  try { const parsed = schema.safeParse(JSON.parse(text)); return parsed.success ? parsed.data : undefined; }
  catch { return undefined; }
}
