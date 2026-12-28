// Isolated web Host fixture for the Bot panel's role description (角色说明). Scripted in-process model, no network.
// REA has a one-line intro, no role and one greeting turn. A role proposed in chat whose save was not approved is
// recorded through the registry entry point bot_manage uses; the browser saves it from the panel, the next turn's
// request must carry it in the system prompt, and a later proposal is dismissed through the real Remote.
import '../../../scripts/deepening/network-guard.mjs';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm';

export const name = 'role-description-fixture';
export const inject = ['loader', 'llm', 'agents', 'dshBots', 'sessionController', 'sessions', 'dshBotMemory'];

export const INTRO = '帮你整理周报';
export const PROPOSED = '你是 REA，研究助理。回答前先核对来源，并注明出处。';
export const ADDED = '每周五整理一次本周进展。';
export const DISMISSED = 'A proposal the user dismisses.';
const WORK_RULE = '交付调研报告时，在结论后列出复核依据。';
const RETAINED_RULE = '日结时单独列出仍待核实的事项。';

// 0.4 emits independent section deltas. Renaming the Bot changes the
// identity section but must not discard an earlier, still active role.
function effectiveSystem(request) {
  const { messages, system } = JSON.parse(request);
  const active = new Map();
  for (const { role, source, content } of messages) {
    if (role !== 'system') continue;
    if (!source?.sections) { active.clear(); active.set('system', content); continue; }
    if (source.reset) active.clear();
    for (const section of source.sections) {
      if (section.state === 'retired') active.delete(section.name);
      else active.set(section.name, content[section.contentIndex]);
    }
  }
  return JSON.stringify(active.size ? [...active.values()] : system ?? '');
}

/** Answers every turn with one short line and keeps each request for inspection. */
class ScriptedAdapter extends LlmAdapter {
  requests = [];
  async listModels(provider) { return [{ provider, id: 'fixture', name: 'Synthetic role fixture' }]; }
  async resolveModel(provider, id) { return { provider, id, name: 'Synthetic role fixture' }; }
  async *stream(options) {
    this.requests.push(JSON.stringify({ sessionId: options.sessionId, system: options.system, messages: options.messages }));
    yield { type: 'block-start', index: 0, blockType: 'text' };
    yield { type: 'text-delta', index: 0, text: '你好。' };
    yield { type: 'block-end', index: 0, block: { type: 'text', text: '你好。' } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  }
}

export function apply(ctx, config) {
  ctx.effect(() => {
    const lifetime = new AbortController(), checks = [], adapter = new ScriptedAdapter();
    const off = ctx.llm.registerAdapter(['dp-loopback'], adapter);
    const save = (file, value) => writeFile(join(config.outputDir, `${file}.json`), JSON.stringify(value, null, 2));
    const asked = file => readFile(join(config.outputDir, `${file}.json`), 'utf8').then(() => true, () => false);
    const wait = async (check, label, ms = 240000) => {
      const until = Date.now() + ms;
      for (;;) {
        lifetime.signal.throwIfAborted();
        const value = await check(); if (value) return value;
        if (Date.now() > until) throw new Error(`Timed out: ${label}`);
        await delay(25, undefined, { signal: lifetime.signal });
      }
    };
    const ok = (label, value) => { assert.ok(value, label); checks.push(label); };
    const unsaved = async () => (await ctx.dshBots.status()).find(row => row.id === 'rea')?.unsavedRole;
    let phase = 'startup';
    void (async () => {
      await ctx.loader.await(); await ctx.dshBots.waitUntilReady();
      if (await asked('cold-start')) {
        const saved = await ctx.dshBots.get('rea'), old = await ctx.dshBots.get('legacy-files');
        const file = (record, path) => ctx.dshBots.botFiles({ botId: record.id, botCreatedAt: record.createdAt }, { op: 'read', path });
        const soul = await file(saved, 'SOUL.md');
        assert.equal(soul.file.content, `${PROPOSED}\n${ADDED}`);
        assert.equal((await file(saved, 'memory/archive/Weekly.md')).file.content, 'First window draft');
        assert.equal((await file(old, 'SOUL.md')).file.content, 'Legacy role');
        assert.equal((await file(saved, 'AGENTS.md')).file.workInstructions, RETAINED_RULE);
        const renamed = await ctx.dshBots.update(saved.id, { name: 'REA renamed', expectedCreatedAt: saved.createdAt, expectedUpdatedAt: saved.updatedAt });
        const instructions = (await file(renamed, 'AGENTS.md')).file;
        assert.ok(instructions.content.includes('REA renamed'));
        assert.equal(instructions.workInstructions, RETAINED_RULE);
        const main = await ctx.dshBots.openConversation(saved.id);
        const restored = await ctx.sessionController.resolveAgent(main.sessionId);
        if ('error' in restored) throw restored.error;
        restored.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Resume this chat' }] }));
        await restored.agent.whenIdle();
        await save('cold-model', adapter.requests.map(request => {
          const { sessionId, messages, system } = JSON.parse(request);
          const effective = effectiveSystem(request);
          return { sameSession: sessionId === main.sessionId, input: request.includes('Resume this chat'),
            hasSystem: !!system, roles: messages.map(row => row.role), effectiveChars: effective.length,
            prefix: effective.includes(PROPOSED), edit: effective.includes(ADDED), work: effective.includes(RETAINED_RULE),
            name: effective.includes('REA renamed'), legacy: effective.includes('Legacy role'),
            cleared: !request.includes('FileMemoryFixture9973') };
        }));
        assert.equal(adapter.requests.length, 1);
        assert.equal(JSON.parse(adapter.requests[0]).sessionId, main.sessionId);
        assert.ok(adapter.requests[0].includes('Resume this chat'));
        assert.ok(effectiveSystem(adapter.requests[0]).includes(ADDED));
        assert.ok(effectiveSystem(adapter.requests[0]).includes(RETAINED_RULE));
        assert.ok(!effectiveSystem(adapter.requests[0]).includes(WORK_RULE));
        assert.ok(!adapter.requests[0].includes('FileMemoryFixture9973'));
        await save('cold-result', { status: 'PASS', sessionId: main.sessionId, root: soul.root });
        console.log('B4_WEB_READY');
        return;
      }
      const legacy = await ctx.dshBots.create({ id: 'legacy-files', name: 'Legacy', persona: { prefix: 'Legacy role' } });
      const bot = await ctx.dshBots.create({ id: 'rea', name: 'REA', description: INTRO, model: { provider: 'dp-loopback', model: 'fixture' } });
      const { sessionId } = await ctx.dshBots.openConversation('rea');
      const resolved = await ctx.sessionController.resolveAgent(sessionId);
      if ('error' in resolved) throw resolved.error;
      const agent = resolved.agent;
      const prompt = async (value, target = agent) => {
        target.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: value }] }));
        await target.whenIdle();
      };
      await prompt('你好');
      assert.equal(await ctx.sessions.flush(agent.session), true);
      const key = { id: bot.id, createdAt: bot.createdAt };
      ctx.dshBots.noteUnsavedRole(key, PROPOSED);
      ok('a chat proposal that was not approved is reported with the Bot status', (await unsaved())?.prefix === PROPOSED);
      await save('ready', { sessionId, createdAt: bot.createdAt, legacyCreatedAt: legacy.createdAt,
        workRule: WORK_RULE, retainedRule: RETAINED_RULE });
      console.log('B4_WEB_READY');

      phase = 'save';
      const saved = await wait(async () => { const row = await ctx.dshBots.get('rea'); return row.persona.prefix && row; }, 'role saved from the panel');
      ok('the panel saved the reviewed text as persona.prefix', saved.persona.prefix === `${PROPOSED}\n${ADDED}`);
      ok('the panel left the one-line intro unchanged', saved.description === INTRO);
      // The panel saved an edited text, so the Host keeps the draft; the panel then dismisses the one it opened.
      ok('saving the role cleared the notice it was opened from',
        await wait(async () => (await unsaved()) === undefined, 'notice cleared after the panel save', 30000));
      const before = adapter.requests.length;
      await prompt('这周有什么要做的？');
      const request = adapter.requests.slice(before).join('\n');
      ok('the next turn sends the saved role in its model request', request.includes(PROPOSED) && request.includes(ADDED));
      await save('saved', { updatedAt: saved.updatedAt });

      phase = 'dismiss';
      await wait(() => asked('propose'), 'browser asks for a proposal to dismiss');
      ctx.dshBots.noteUnsavedRole(key, DISMISSED);
      const at = (await unsaved())?.at;
      await save('proposed', { at });
      await wait(async () => (await unsaved()) === undefined, 'Dismiss reaches the Host');
      ok('Dismiss cleared the notice through dshBot/dismissUnsavedRole and kept the saved role',
        (await ctx.dshBots.get('rea')).persona.prefix === saved.persona.prefix);
      await save('dismissed', {});

      phase = 'custom-instructions';
      const nextSystem = async (value, target = agent, expectedSessionId = sessionId) => {
        const first = adapter.requests.length;
        await prompt(value, target);
        const requests = adapter.requests.slice(first);
        assert.equal(requests.length, 1, 'expected exactly one model request for this turn');
        assert.equal(JSON.parse(requests[0]).sessionId, expectedSessionId, 'the same main chat submitted the turn');
        return effectiveSystem(requests[0]);
      };
      await wait(() => asked('work-saved'), 'browser saves work instructions');
      const mainSystem = await nextSystem('整理今天的进展。');
      ok('the next model request in the already-open main chat contains the saved work instructions and role',
        mainSystem.includes(WORK_RULE) && mainSystem.includes(ADDED));
      const otherMain = await ctx.dshBots.openConversation(legacy.id);
      assert.notEqual(otherMain.sessionId, sessionId);
      const other = await ctx.sessionController.resolveAgent(otherMain.sessionId);
      if ('error' in other) throw other.error;
      const otherSystem = await nextSystem('整理今天的进展。', other.agent, otherMain.sessionId);
      ok('a second Bot sharing the workspace receives only its own instructions',
        otherSystem.includes('Legacy role') && !otherSystem.includes(WORK_RULE));
      await save('work-active', {});
      await wait(() => asked('work-cleared'), 'browser clears work instructions');
      const clearedSystem = await nextSystem('再整理一次今天的进展。');
      ok('clearing work instructions removes them from the next effective system prompt and preserves the role',
        !clearedSystem.includes(WORK_RULE) && clearedSystem.includes(ADDED));
      await save('work-inactive', {});

      phase = 'screenshots';
      await wait(() => asked('propose-shots'), 'browser asks for the screenshot proposal');
      ctx.dshBots.noteUnsavedRole(key, PROPOSED);
      await save('proposed-shots', {});
      await wait(() => asked('done'), 'browser finishes');
      phase = 'file-memory';
      const owner = { botId: bot.id, botCreatedAt: bot.createdAt };
      const files = op => ctx.dshBots.botFiles(owner, op);
      const sentinel = 'FileMemoryFixture9973';
      const note = (await files({ op: 'create', path: 'memory/notes/Fixture.md' })).file;
      const savedNote = (await files({ op: 'write', path: note.path, content: sentinel, hash: note.hash, revision: note.revision })).file;
      await prompt('Review my work preferences');
      ok('a free note is absent from the next model request', !adapter.requests.at(-1).includes(sentinel));
      const linked = await files({ op: 'promote', path: note.path, hash: savedNote.hash, revision: savedNote.revision });
      const reference = await readFile(join(linked.root, note.path), 'utf8');
      ok('Finder explains how to open the saved fact without storing its content in the note',
        reference.startsWith(`dsh-memory:${linked.facts[0].id}\n`) && reference.includes('在 DSH 打开此主题') && !reference.includes(sentinel));
      const count = adapter.requests.length;
      await prompt('Review my work preferences again');
      ok('the next model request receives the explicitly promoted private fact', adapter.requests.length > count && adapter.requests.at(-1).includes(sentinel));
      const preview = await ctx.dshBotMemory.previewForget(bot.id, { memoryId: linked.facts[0].id, mode: 'related' });
      const receipt = await ctx.dshBotMemory.chooseForget({ previewRevision: preview.previewRevision, choice: 'clean' });
      ok('forget committed and cleared the topic reference', receipt.stopped && (await readFile(join(linked.root, note.path), 'utf8')) === '');
      const next = adapter.requests.length;
      await prompt('What should I review next?');
      ok('after forgetting, subsequent requests omit the fact or admission blocks the turn', !adapter.requests.slice(next).some(text => text.includes(sentinel)));
      await save('forget-receipt', { strong: receipt.strong, phase: receipt.phase, reasons: receipt.reasons, modelCallsAfter: adapter.requests.length - next });
      await save('result', { status: 'PASS', checks, modelRequests: adapter.requests.length });
    })().catch(async error => {
      if (lifetime.signal.aborted) return;
      if (phase === 'startup') console.log('B4_WEB_FAILED');
      await save('result', { status: 'FAIL', phase, error: String(error?.stack ?? error), checks }).catch(() => {});
    });
    return () => { lifetime.abort(); off(); };
  });
}
