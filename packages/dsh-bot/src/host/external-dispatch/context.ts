import type { Agent } from '@deepseek-ai/dsh-agent';
import type { ContextChoice, ContextPreview, DispatchRow } from '../../shared/external-dispatch.js';
import { hasCredential } from '../../shared/secrets.js';
import { sameBot, type BotKey } from '../../shared/identity.js';
import { isNativeAmbientMessage } from '../common/native-ambient-source.js';
import { digest, OperationError } from '../common/operations.js';
import { readableFacts, rankFacts } from '../memory/query.js';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { botSkillsDirectory } from '../composer.js';
import { checkedFile, safeDirectory } from '../reference-memory/files.js';
import { skillName } from '../../shared/capabilities-contract.js';
import type { MemoryKernel } from '../memory/op-log.js';
import type { DshBotRegistry } from '../registry.js';
import type { BotRecord } from '../../shared/schema.js';

function candidates(kernel: MemoryKernel, bot: BotKey, record: BotRecord, limit: number) {
  if (!record.memory.enabled || record.tools.deny.includes('bot_memory_search') || !limit) return [];
  const now = Date.now();
  return readableFacts(kernel, bot, { at: now })
    .filter(({ state, version: v, payload }) => state === 'active' && !v.labels.groupCopies?.length &&
      !v.labels.restrictions.some(r => r !== 'no-egress') && !hasCredential(payload.content) && [...payload.content].length <= limit &&
      kernel.snapshot.versions.get(v.memoryId)?.versionId === v.versionId)
    .sort((a, b) => b.version.commitSeq - a.version.commitSeq);
}

export function availableMemories(kernel: MemoryKernel, bot: BotKey, record: BotRecord, limit: number) {
  return candidates(kernel, bot, record, limit)
    .map(({ version, payload }) => ({ key: version.versionId, text: payload.content, scope: version.scope }));
}

export function nativeRounds(session: Agent['session']) {
  const visible = new Set(session.surface.nodes);
  const rounds: { seq: number; question: string; answer: string }[] = [];
  let question = '', answer = '', turn: number | undefined, invalid = false;
  for (const e of session.snapshotEvents()) {
    if (e.type === 'turn/start') {
      turn = e.data.turn;
      question = answer = '';
      invalid = false;
    } else if (turn !== undefined && e.type === 'user/message') {
      if (isNativeAmbientMessage(e.data)) continue;
      const [block] = e.data.content;
      if (question || !visible.has(e.seq) || e.surfaceOp !== 'append' || e.data.source.kind !== 'user' ||
          Object.keys(e.data.source).some(k => !['kind','rpcId','clientTimeZone'].includes(k)) ||
          e.data.content.length !== 1 || block?.type !== 'text') invalid = true;
      else question = block.text;
    } else if (e.type === 'assistant/message' && e.data.turn === turn) {
      answer = !e.data.interrupted && visible.has(e.seq) && e.surfaceOp === 'append' &&
        !e.data.message.content.some(b => b.type === 'tool-call') ?
        e.data.message.content.flatMap(b => b.type === 'text' ? [b.text] : []).join('\n') : '';
    } else if (e.type === 'turn/end' && e.data.turn === turn) {
      if (!invalid && question.trim() && answer.trim() && e.data.reason.kind === 'completed')
        rounds.push({ seq: e.seq, question, answer });
      turn = undefined;
    }
  }
  return rounds;
}

export function conversationPreview(agent: Agent, bot: BotKey, record: BotRecord, kernel: MemoryKernel,
  config: DshBotRegistry['config']['externalDispatch'], rows: DispatchRow[]): ContextPreview {
  const { historyRounds = 6, historyChars = 3000, memoryItems = 3, memoryChars = 800 } = config;
  const turns = nativeRounds(agent.session);
  for (const row of rows) {
    if (!row.group && row.chatId && row.timelineCommandId && row.timelineSeq !== undefined &&
        row.sessionId === agent.session.id && sameBot(row.bot, bot) && row.memoryEpoch === kernel.epoch &&
        row.state === 'completed' && row.userText && row.output && !row.memoryDerived)
      turns.push({ seq: row.timelineSeq, question: row.userText, answer: row.output });
  }
  let left = historyChars;
  const history: ContextPreview['history'] = [];
  for (const item of turns.sort((a,b) => a.seq - b.seq).reverse()) {
    if (history.length >= historyRounds) break;
    const size = [...item.question].length + [...item.answer].length;
    if (size > left || hasCredential(item.question) || hasCredential(item.answer)) continue;
    left -= size;
    history.unshift({ key: digest(item), question: item.question, answer: item.answer });
  }
  return { history, omitted: turns.length - history.length, memoryItems, memoryChars,
    memories: memoryItems ? availableMemories(kernel, bot, record, memoryChars).slice(0, 32) : [] };
}

export function validateChoice(preview: ContextPreview, choice: ContextChoice) {
  const selected = preview.memories.filter(m => choice.memories.includes(m.key));
  const skills = choice.skills ?? [];
  if ((preview.skills ?? []).filter(s => skills.includes(s.key)).length !== skills.length ||
      (skills.length && !choice.dynamic) || (choice.oneTurn && !choice.dynamic) ||
      selected.length !== choice.memories.length || (!(choice.dynamic && !choice.oneTurn) && (selected.length > preview.memoryItems ||
      selected.reduce((n, m) => n + [...m.text].length, 0) > preview.memoryChars)) ||
      preview.history.filter(h => choice.history.includes(h.key)).length !== choice.history.length)
    throw new OperationError('conflict');
}

/** Filter before scoring. Never let a non-selected memory affect ranking or IDF. */
export function relevantMemories(kernel: MemoryKernel, bot: BotKey, record: BotRecord,
  choice: ContextChoice, received: ReadonlySet<string>, query: string, budget: Pick<ContextPreview,'memoryChars'|'memoryItems'>) {
  const rows = candidates(kernel, bot, record, budget.memoryChars)
    .filter(r => choice.memories.includes(r.version.versionId) && !received.has(r.version.versionId));
  const selected: ContextPreview['memories'] = [];
  let left = budget.memoryChars;
  if (!query.trim()) return selected;
  for (const { version, payload } of rankFacts(rows, query, rows.length, kernel.retrievalConfig)) {
    if (selected.length >= budget.memoryItems) break;
    const size = [...payload.content].length;
    if (size > left) continue;
    selected.push({ key: version.versionId, text: payload.content, scope: version.scope });
    left -= size;
  }
  return selected;
}

// Only Bot-owned Markdown. Never resolve linked files, extra directories, templates or scripts.
export async function skillTexts(record: BotRecord, config: DshBotRegistry['config']) {
  const skills: NonNullable<ContextPreview['skills']> = [];
  if (!config.dataDir || record.tools.deny.includes('skill')) return skills;
  const root = botSkillsDirectory(record.id, config);
  try {
    await safeDirectory(root, false);
    const entries = await readdir(root, { withFileTypes: true });
    for (const entry of entries.sort((a,b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory() || !skillName.safeParse(entry.name).success) continue;
      const text = await checkedFile(join(root, entry.name, 'SKILL.md'), 65536).catch(() => undefined);
      if (!text?.trim() || hasCredential(text) || text.includes('\0') || [...text].length > config.externalDispatch.maxTaskChars) continue;
      skills.push({ key: digest([entry.name, text]), name: entry.name, text });
      if (skills.length >= 32) break;
    }
  } catch { return []; }
  return skills;
}
