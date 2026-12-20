import { required } from './fixtures/required.js';
import { link, lstat, mkdir, mkdtemp, readFile, readdir, rm, rmdir, symlink, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BotFiles } from '../src/host/bot-files.js';
import { digest } from '../src/host/common/operations.js';
import { botCreateSchema, botSchema, type BotRecord } from '../src/shared/schema.js';
import { fileOperation, indexNotes, rootFiles, type FileOperation } from '../src/shared/bot-files.js';
import { fileURLToPath } from 'node:url';

async function fixture(test: (home: string, bot: BotRecord, files: BotFiles) => Promise<void>) {
  const base = fileURLToPath(new URL('../../../.dsh-dev/', import.meta.url));
  await mkdir(base, { recursive: true });
  const home = await mkdtemp(join(base, 'files-test-'));
  try {
    const bot = botSchema.parse({ ...botCreateSchema.parse({ id: 'alpha', name: 'Alpha', persona: { prefix: 'Research', suffix: 'Verify' } }),
      createdAt: 10, updatedAt: 10, schemaVersion: 1 });
    await test(home, bot, new BotFiles(home));
  } finally { await rm(home, { recursive: true, force: true }); }
}

describe('generation-owned Bot files', () => {
  it('exports defaults and configured executors without live authorization, directory paths or credentials', () => fixture(async (_home, bot, files) => {
    bot.allowedExecutors = ['codex'];
    bot.defaultCwd = '/PRIVATE_PROJECT';
    bot.skills.extraDirs = ['/PRIVATE_SKILLS'];
    bot.model = { provider: 'dsh-provider', model: 'native-model' };
    bot.channels = [{ kind: 'desktop', target: 'not-exported@example.invalid', credentialRef: 'PRIVATE_CREDENTIAL',
      policy: { dailyLimit: 0, cooldownSec: 0 } }];
    const read = async (path: string) => required((await files.run(bot, { op: 'read', path }, async () => bot)).file).content;
    const config = await read('bot.json');
    expect(JSON.parse(config)).toMatchObject({ schemaVersion: 2, defaultEngine: 'DSH', dshDefaultModel: bot.model,
      allowedExecutors: ['codex'], skills: { extraDirectoryCount: 1 } });
    expect(JSON.parse(config)).not.toHaveProperty('engine');
    const instructions = await read('AGENTS.md');
    expect(instructions).toContain('Default engine: DSH');
    expect(instructions).toContain('first turn of a new connection');
    expect(config + instructions).not.toMatch(/PRIVATE_|@example\.invalid/);
  }));
  it('upgrades a managed legacy AGENTS.md and requires explicit recovery of external changes', () => fixture(async (home, bot, files) => {
    const commit = async (text: string, path: 'AGENTS.md' | 'SOUL.md') => {
      expect(path).toBe('AGENTS.md');
      bot = { ...bot, updatedAt: bot.updatedAt + 1, workInstructions: text };
      return bot;
    };
    const read = { op: 'read', path: 'AGENTS.md' } as const;
    const { root, file } = await files.run(bot, read, commit);
    const legacy = required(file?.instructionsOverview);
    const path = join(root, 'AGENTS.md');
    const metaPath = join(root, '.generated.json');
    const hashes = JSON.parse(await readFile(metaPath, 'utf8'));
    await writeFile(path, legacy);
    await writeFile(metaPath, JSON.stringify({ ...hashes, 'AGENTS.md': digest(legacy) }));
    const upgraded = required((await new BotFiles(home).run(bot, read, commit)).file);
    expect(upgraded.generated).toBe(true);
    expect(upgraded.workInstructions).toBe('');
    expect(upgraded.canonical).toBeUndefined();
    expect(upgraded.content).toContain(legacy);
    expect(upgraded.content).not.toBe(legacy);
    await expect(files.run(bot, { ...read, op: 'write', hash: upgraded.hash, revision: upgraded.revision, content: upgraded.content }, commit))
      .rejects.toThrow();

    await writeFile(path, 'External draft from Finder');
    const drift = required((await files.run(bot, read, commit)).file);
    expect(drift.content).toBe('External draft from Finder');
    expect(drift.canonical).toBe(upgraded.content);
    await expect(files.run(bot, { ...read, op: 'write', section: 'workInstructions', hash: drift.hash, revision: drift.revision, content: 'Replace' }, commit))
      .rejects.toThrow();
    expect(bot.workInstructions).toBeUndefined();
    expect(await readFile(path, 'utf8')).toBe(drift.content);
    const reset = required((await files.run(bot, { ...read, op: 'restore', hash: drift.hash, revision: drift.revision }, commit)).file);
    expect(reset.content).toBe(upgraded.content);
    const saved = required((await files.run(bot, { ...read, op: 'write', section: 'workInstructions', hash: reset.hash, revision: reset.revision, content: 'Committed working instructions' }, commit)).file);
    expect(saved.workInstructions).toBe(bot.workInstructions);
    expect(saved.content).toContain('Committed working instructions');
    expect(saved.instructionsOverview).not.toContain('Committed working instructions');
  }));

  it('backfills, reconciles role and generated files, rejects stale saves and survives cold reopen', () => fixture(async (home, bot, files) => {
    const save = async (prefix: string) => { bot.persona.prefix = prefix; bot.updatedAt++; return bot; };
    const run = (op: FileOperation) => files.run(bot, op, save);
    const { root, paths } = await run({ op: 'list' });
    expect(paths).toEqual(rootFiles); expect(root).not.toContain('/bots/');
    expect((await lstat(root)).mode & 0o777).toBe(0o700);
    const read = async (path: string) => required((await run({ op: 'read', path })).file);
    expect((await read('CLAUDE.md')).content).toBe('@AGENTS.md\n');
    const initial = await read('SOUL.md');
    await run({ op: 'write', path: initial.path, revision: initial.revision, hash: initial.hash, content: 'Updated' });
    expect(bot.persona).toEqual({ prefix: 'Updated', suffix: 'Verify' });
    await expect(run({ op: 'write', path: initial.path, revision: initial.revision, hash: initial.hash, content: 'Lost' })).rejects.toThrow();
    await writeFile(join(root, 'SOUL.md'), 'Edited outside');
    await save('From chat');
    const diverged = await read('SOUL.md');
    expect(diverged).toMatchObject({ content: 'Edited outside', canonical: 'From chat' });
    await run({ op: 'write', path: initial.path, revision: diverged.revision, hash: diverged.hash, content: diverged.content });
    expect((await new BotFiles(home).run(bot, { op: 'read', path: initial.path }, save)).file?.content).toBe('Edited outside');
    await writeFile(join(root, 'CLAUDE.md'), 'External');
    const changed = await read('CLAUDE.md');
    expect(changed.canonical).toBe('@AGENTS.md\n');
    await run({ op: 'restore', path: changed.path, revision: changed.revision, hash: changed.hash });
    expect((await read(changed.path)).content).toBe(changed.canonical);
    const replacement = { ...bot, createdAt: 30, updatedAt: 30, persona: { prefix: 'New' } };
    expect((await files.run(replacement, { op: 'read', path: 'SOUL.md' }, save)).file?.content).toBe('New');
    await files.remove(replacement);
    expect(await readFile(join(root, 'SOUL.md'), 'utf8')).toBe('Edited outside');
  }));

  it('preserves occupied locations and maintains the index through the topic lifecycle', () => fixture(async (home, bot, files) => {
    const occupied = join(home, 'dsh-bot/bot-files/alpha/10');
    await mkdir(occupied, { recursive: true });
    await writeFile(join(occupied, 'SOUL.md'), 'existing');
    const run = (op: FileOperation) => files.run(bot, op, async () => bot);
    const page = await run({ op: 'create', path: 'memory/notes/周报.md' });
    expect(page.root).not.toBe(occupied);
    const f = required(page.file);
    const note = required((await run({ op: 'write', path: f.path, hash: f.hash, revision: f.revision, content: 'needle' })).file);
    expect((await run({ op: 'search', query: 'needle' })).paths).toEqual([f.path]);
    const archived = required((await run({ op: 'move', path: note.path, hash: note.hash, revision: note.revision, to: 'memory/archive/New.md' })).file);
    const index = required((await run({ op: 'read', path: 'MEMORY.md' })).file);
    expect(index.content).toContain(archived.path); expect(index.content).not.toContain(note.path);
    await run({ op: 'write', path: index.path, hash: index.hash, revision: index.revision, content: 'Personal index\n' + index.content });
    await run({ op: 'delete', path: archived.path, hash: archived.hash, revision: archived.revision });
    expect((await run({ op: 'read', path: index.path })).file?.content).toContain('Personal index');
    expect(await readFile(join(occupied, 'SOUL.md'), 'utf8')).toBe('existing');
    await files.remove(bot);
    expect(await readdir(occupied)).toEqual(['SOUL.md']);
  }));

  it('recovers the older move journal before listing the migrated layout', () => fixture(async (home, bot, files) => {
    const { root } = await files.initialize(bot);
    await unlink(join(root, '.notes-layout'));
    const from = 'memory/Before.md', to = 'memory/After.md';
    await writeFile(join(root, from), 'draft');
    await writeFile(join(root, '.move.json'), JSON.stringify({ from, to, hash: digest('draft') }));
    await link(join(root, from), join(root, to));
    const page = await new BotFiles(home).run(bot, { op: 'read', path: 'MEMORY.md' }, async () => bot);
    expect(page.paths).toContain('memory/notes/After.md');
    expect(page.paths).not.toContain(from);
    expect(page.file?.content).toContain('memory/notes/After.md');
    expect(await readdir(join(root, 'memory'))).toEqual(expect.arrayContaining(['notes', 'archive']));
    expect((await lstat(join(root, 'memory/notes/After.md'))).nlink).toBe(1);
  }));

  it('migrates once without overwriting a same-named note and keeps the old to new paths across restarts', () => fixture(async (home, bot, files) => {
    const saveRole = async () => bot;
    const legacy = 'memory/Weekly.md', current = 'memory/notes/Weekly.md', archived = 'memory/archive/Weekly.md';
    const { root } = await files.initialize(bot);
    await unlink(join(root, '.notes-layout'));
    await writeFile(join(root, legacy), 'old note');
    await writeFile(join(root, current), 'new note');
    await writeFile(join(root, archived), 'archived note');
    const alternate = 'memory/notes/Weekly（迁入 2）.md';
    const page = await new BotFiles(home).run(bot, { op: 'read', path: 'MEMORY.md' }, saveRole);
    expect(page.paths).toEqual(expect.arrayContaining([alternate, current, archived]));
    expect(page.paths).not.toContain(legacy);
    expect(page.migration).toEqual({ status: 'done', moved: [{ from: legacy, to: alternate }] });
    expect(await readFile(join(root, alternate), 'utf8')).toBe('old note');
    expect(await readFile(join(root, current), 'utf8')).toBe('new note');
    expect(await readFile(join(root, archived), 'utf8')).toBe('archived note');
    await expect(lstat(join(root, legacy))).rejects.toMatchObject({ code: 'ENOENT' });
    await writeFile(join(root, legacy), 'added after migration');
    expect((await new BotFiles(home).run(bot, { op: 'list' }, saveRole)).migration).toEqual(page.migration);
    expect(await readFile(join(root, legacy), 'utf8')).toBe('added after migration');
    await expect(files.run(bot, { op: 'read', path: legacy }, saveRole)).rejects.toThrow();
  }));

  it.each(['linked', 'moved'])('replays an interrupted migration journal (%s) against the recorded destination', phase => fixture(async (home, bot, files) => {
    const { root } = await files.initialize(bot);
    await unlink(join(root, '.notes-layout'));
    const from = 'memory/Before.md', to = 'memory/notes/Before（迁入 2）.md';
    await writeFile(join(root, from), 'private draft');
    await writeFile(join(root, '.move.json'), JSON.stringify({ migrate: true, from, to, hash: digest('private draft') }));
    await link(join(root, from), join(root, to));
    if (phase === 'moved') await unlink(join(root, from));
    const page = await new BotFiles(home).run(bot, { op: 'list' }, async () => bot);
    expect(page.migration).toEqual({ status: 'done', moved: [{ from, to }] });
    expect(await readFile(join(root, to), 'utf8')).toBe('private draft');
    await expect(lstat(join(root, from))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readdir(join(root, 'memory/notes'))).toEqual(['Before（迁入 2）.md']);
  }));

  it('protects a pending legacy promotion until resolved and lets forgetting clean its source before migration', () => fixture(async (_, bot, files) => {
    const { root } = await files.initialize(bot);
    await unlink(join(root, '.notes-layout'));
    const id = 'd9e78d6f-0d74-435f-95e2-82c408ee1b02', from = 'memory/Meeting.md', to = 'memory/notes/Meeting.md';
    await writeFile(join(root, from), 'original detail');
    await writeFile(join(root, '.promotion.json'), JSON.stringify({ path: from, id, hash: digest('original detail') }));
    const page = await files.run(bot, { op: 'read', path: 'SOUL.md' }, async () => bot);
    expect(page.migration).toEqual({ status: 'blocked', reason: 'pendingPromotion', moved: [] });
    expect(await readFile(join(root, from), 'utf8')).toBe('original detail');
    await files.cleanReferences(bot, new Set([id]));
    expect(await readFile(join(root, from), 'utf8')).toBe('');
    const retry = await files.run(bot, { op: 'list' }, async () => bot);
    expect(retry.migration).toEqual({ status: 'done', moved: [{ from, to }] });
    expect(await readFile(join(root, to), 'utf8')).toBe('');
  }));

  it('clears forgotten references in the notes directory while retaining an unrelated legacy note', () => fixture(async (_, bot, files) => {
    const { root } = await files.initialize(bot);
    const id = 'd9e78d6f-0d74-435f-95e2-82c408ee1b02';
    const current = join(root, 'memory/notes/Meeting.md');
    const legacy = join(root, 'memory/Meeting.md');
    await writeFile(current, 'dsh-memory:' + id + '\n');
    await writeFile(legacy, 'keep this note');
    await files.cleanReferences(bot, new Set([id]));
    expect(await readFile(current, 'utf8')).toBe('');
    expect(await readFile(legacy, 'utf8')).toBe('keep this note');
  }));

  it.each(['file', 'symlink'])('keeps material accessible if %s occupies notes and resumes migration after removal', kind => fixture(async (home, bot, files) => {
    const { root } = await files.initialize(bot);
    await unlink(join(root, '.notes-layout'));
    const notes = join(root, 'memory/notes');
    await rmdir(notes);
    const outside = join(home, 'outside');
    await mkdir(outside);
    await writeFile(join(outside, 'External.md'), 'leave alone');
    if (kind === 'file') await writeFile(notes, 'original file');
    else await symlink(outside, notes, 'dir');
    const from = 'memory/Weekly.md', to = 'memory/notes/Weekly.md';
    await writeFile(join(root, from), 'keep me');
    const run = (op: FileOperation) => files.run(bot, op, async () => bot);
    const index = await run({ op: 'read', path: 'MEMORY.md' });
    expect(index.migration).toEqual({ status: 'blocked', reason: 'notesOccupied', moved: [] });
    expect(index.file?.content).not.toContain('External.md');
    expect(await readFile(join(root, from), 'utf8')).toBe('keep me');
    expect(await readdir(outside)).toEqual(['External.md']);
    if (kind === 'file') expect(await readFile(notes, 'utf8')).toBe('original file');
    await unlink(notes);
    expect((await run({ op: 'list' })).migration).toEqual({ status: 'done', moved: [{ from, to }] });
    expect(await readFile(join(root, to), 'utf8')).toBe('keep me');
  }));

  it('keeps every topic accessible and the full manual section editable when encoded links exceed the index budget', () => fixture(async (home, bot, files) => {
    const { root } = await files.initialize(bot);
    const run = (op: FileOperation) => files.run(bot, op, async () => bot);
    const paths = Array.from({ length: 128 }, (_, i) => `memory/notes/${String(i).padStart(3, '0')}-${'会'.repeat(65)}.md`);
    await Promise.all(paths.map(path => writeFile(join(root, path), 'note')));
    const manual = 'x'.repeat(65536);
    await writeFile(join(root, 'MEMORY.md'), manual);

    expect((await run({ op: 'list' })).paths).toEqual(expect.arrayContaining(paths));
    const document = required((await run({ op: 'read', path: 'MEMORY.md' })).file);
    expect(indexNotes(document.content)).toBe(manual);
    expect(Buffer.byteLength(document.content)).toBeLessThanOrEqual(2 * 65536);
    expect(document.content).toContain('其余笔记请到文件树查看');
    const links = document.content.split('\n').filter(line => line.startsWith('- ['));
    expect(links.length).toBeGreaterThan(0);
    expect(links.length).toBeLessThan(paths.length);
    expect(links.every(line => line.endsWith('.md)'))).toBe(true);
    expect((await run({ op: 'read', path: required(paths.at(-1)) })).file?.content).toBe('note');
    const revised = 'y'.repeat(65536);
    await run({ op: 'write', path: document.path, revision: document.revision, hash: document.hash, content: revised });
    const cold = await new BotFiles(home).run(bot, { op: 'read', path: 'MEMORY.md' }, async () => bot);
    expect(indexNotes(required(cold.file).content)).toBe(revised);
    expect((await run({ op: 'search', query: 'yyyy' })).paths).toEqual(['MEMORY.md']);
  }));

  it('rejects escape paths and symlinks without touching their targets', () => fixture(async (home, bot, files) => {
    const { root } = await files.initialize(bot);
    const outside = join(home, 'outside');
    await writeFile(outside, 'private', { mode: 0o600 });
    await symlink(outside, join(root, 'memory/notes/Linked.md'));
    expect(fileOperation.safeParse({ op: 'read', path: 'memory/../../outside' }).success).toBe(false);
    expect(fileOperation.safeParse({ op: 'create', path: 'memory/facts/Unknown.md' }).success).toBe(false);
    expect(fileOperation.safeParse({ op: 'create', path: 'memory/notes/sub/Unknown.md' }).success).toBe(false);
    await expect(files.run(bot, { op: 'read', path: 'memory/notes/Linked.md' }, async () => bot)).rejects.toThrow();
    expect(await readFile(outside, 'utf8')).toBe('private');
  }));
});
