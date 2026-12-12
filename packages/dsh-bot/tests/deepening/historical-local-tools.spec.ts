import { describe, expect, it } from 'vitest';
import { reviewedLocalResult } from '../../src/host/memory/historical-local-tools.js';
import type { MemoryKernel } from '../../src/host/memory/op-log.js';
import { botCreateSchema } from '../../src/shared/schema.js';
import { v2Fixture } from './v2-fixtures.js';

const owner = { botId: 'alpha', botCreatedAt: 1 };
const sessionId = 'original-main';
const kernel = {} as MemoryKernel; // Non-memory receipts must not touch the memory store.
const check = (tool: string, input: object, result: string, isError = false) =>
  reviewedLocalResult(tool, JSON.stringify(input), result, isError, owner, kernel, sessionId);

describe('historical local results after an unrelated memory stop', () => {
  it('accepts only a private, retained save receipt from the same Bot generation', async () => {
    const v = await v2Fixture();
    try {
      const input = { content: 'Local preference' };
      const source = { sessionId, by: 'model' as const, at: 10 };
      const local = await v.alpha.save(input, source);
      const foreign = await v.beta.save(input, source);
      const duplicate = await v.alpha.save(input, { ...source, sessionId: 'other-main' });
      const accepts = (result: object, id = sessionId, key = owner, args: object = input) =>
        reviewedLocalResult('bot_memory_save', JSON.stringify(args), JSON.stringify(result), false, key, v.kernel, id);
      expect(accepts(local)).toBe(true);
      expect(accepts(duplicate, 'other-main')).toBe(true);
      expect(accepts(local, 'other-main')).toBe(false);
      expect(accepts(local, sessionId, { ...owner, botCreatedAt: 99 })).toBe(false);
      expect(accepts(foreign)).toBe(false);
      expect(accepts({ ...foreign, deduplicated: true })).toBe(false);
      expect(accepts({ ...local, content: 'extra' })).toBe(false);
      expect(accepts(local, sessionId, owner, { ...input, botId: 'beta' })).toBe(false);
      await v.store.removeByBot('beta');
      expect(accepts(local)).toBe(true);
      await v.store.removeByBot('alpha');
      expect(accepts(local)).toBe(false);
    } finally { await v.close(); }
  });

  it('checks the native todo summary against the complete submitted list', () => {
    const todos = [
      { content: 'read', status: 'completed' }, { content: 'test', status: 'in_progress' },
      { content: 'write', status: 'pending' }, { content: 'verify', status: 'pending' },
    ];
    const text = 'Updated todo list: 2 pending, 1 in progress, 1 completed.';
    expect(check('todo_write', { todos }, text)).toBe(true);
    expect(check('todo_write', { todos: todos.slice(1) }, text)).toBe(false);
    expect(check('todo_write', { todos }, text + 'extra')).toBe(false);
    expect(check('todo_write', { todos }, text, true)).toBe(false);
    expect(check('unknown_tool', { todos }, text)).toBe(false);
  });

  it('pairs unique native questions with their selected options, custom and skipped answers', () => {
    const choice = { id: 'method', header: 'Mode', question: 'How?', options: [{ label: 'A' }, { label: 'B' }] };
    const input = { questions: [choice, { id: 'note', question: 'Why?' }, { id: 'skip', question: 'When?' }] };
    const answers = [{ id: 'method', selected: ['A'] }, { id: 'note', selected: [], custom: 'local' }, { id: 'skip', selected: [] }];
    const result = JSON.stringify({ answers });
    const ask = (row: object) => check('ask_user_question', input, JSON.stringify({ answers: [row, ...answers.slice(1)] }));
    expect(check('ask_user_question', input, result)).toBe(true);
    expect(ask({ id: 'method', selected: [], custom: 'none' })).toBe(true);
    expect(ask({ id: 'note', selected: [] })).toBe(false);
    expect(ask({ id: 'other', selected: [] })).toBe(false);
    expect(ask({ id: 'method', selected: ['unknown'] })).toBe(false);
    expect(ask({ id: 'method', selected: ['A', 'B'] })).toBe(false);
    expect(ask({ id: 'method', selected: [], extra: true })).toBe(false);
    expect(check('ask_user_question', { questions: [{ ...choice, extra: true }, ...input.questions.slice(1)] }, result)).toBe(false);
    expect(check('ask_user_question', { questions: [choice, choice] }, result)).toBe(false);
    expect(check('ask_user_question', input, result, true)).toBe(false);
  });

  it('recognizes a failed lookup by name only if the error echoes that exact identifier', () => {
    const byName = { action: 'get', id: 'deep' };
    const missing = "Error: Bot 'deep' was not found";
    expect(check('bot_manage', byName, missing, true)).toBe(true);
    expect(check('bot_manage', byName, missing)).toBe(false);
    expect(check('bot_manage', byName, missing + ' extra', true)).toBe(false);
    expect(check('bot_manage', { ...byName, id: 'other' }, missing, true)).toBe(false);
    expect(check('bot_manage', { ...byName, action: 'update', input: { name: 'Deep' } }, missing, true)).toBe(false);
  });

  it('requires management receipts for this identity and only the precise local rejection', () => {
    const bot = { ...botCreateSchema.parse({ id: owner.botId, name: 'Alpha' }), createdAt: 1, updatedAt: 2, schemaVersion: 1 };
    const get = { action: 'get', id: owner.botId };
    const update = { action: 'update', id: owner.botId, input: { name: 'Alpha' } };
    const render = (action: string, row: object = bot) => `Bot ${action} completed.\n${JSON.stringify({ action, bots: [row] })}`;
    const denied = 'Error: the user rejected tool "bot_manage"';
    expect(check('bot_manage', get, render('get'))).toBe(true);
    expect(check('bot_manage', update, render('update'))).toBe(true);
    expect(check('bot_manage', update, denied, true)).toBe(true);
    expect(check('bot_manage', get, render('update'))).toBe(false);
    expect(check('bot_manage', get, render('get', { ...bot, createdAt: 2 }))).toBe(false);
    expect(check('bot_manage', get, render('get', { ...bot, id: 'beta' }))).toBe(false);
    expect(check('bot_manage', { ...get, id: 'beta' }, render('get'))).toBe(false);
    expect(check('bot_manage', { ...update, id: 'beta' }, denied, true)).toBe(false);
    expect(check('bot_manage', update, denied)).toBe(false);
    expect(check('bot_manage', update, denied + ' extra', true)).toBe(false);
    expect(check('bot_manage', update, 'Error: the user rejected tool "bot_delegate"', true)).toBe(false);
    expect(check('bot_manage', get, 'Bot get completed.\n{')).toBe(false);
  });
});
