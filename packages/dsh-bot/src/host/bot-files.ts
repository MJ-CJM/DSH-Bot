import { z } from 'zod';
import { constants, type Stats } from 'node:fs';
import { type FileHandle, chmod, link, lstat, mkdir, open, readdir, realpath, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { topicInventory, topicLink } from './bot-file-inventory.js';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { endMarker, fileOperation, legacyTopicPath, recoveryTopicPath, rootFiles, topicFolders, topicMarker, topicPath, type FileOperation, type FilePage } from '../shared/bot-files.js';
import type { BotRecord } from '../shared/schema.js';
import { digest, need, OperationError, parse } from './common/operations.js';
import { safeDirectory } from './reference-memory/files.js';
import type { MemoryManagement } from './memory/facade.js';
import { formatMemoryReference, generatedIndexSection, indexNotes, parseMemoryReference } from '../shared/bot-files.js';
import en from '../../locale/en.json' with { type: 'json' };
import zh from '../../locale/zh.json' with { type: 'json' };

const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT';
const generatedNames = ['bot.json', 'CLAUDE.md'] as const;
const agents = 'AGENTS.md';
const role = 'SOUL.md';
const index = 'MEMORY.md';
const indexRef = /^- <dsh-memory:[a-f0-9-]{36}>$/u;
const movePaths = z.strictObject({ from: legacyTopicPath, to: topicPath.refine(path => path.startsWith('memory/notes/')) });
const pendingMove = z.strictObject({
  from: recoveryTopicPath, to: recoveryTopicPath, hash: z.string().regex(/^[a-f0-9]{64}$/u), migrate: z.literal(true).optional(),
});
const pendingPromotion = z.strictObject({ path: recoveryTopicPath, hash: z.string().regex(/^[a-f0-9]{64}$/u), id: z.uuid() });
const maxBytes = 65536;
// MEMORY.md reserves separate space for the editable notes and generated index.
const maxIndexBytes = 2 * maxBytes;
const documentLimit = (name: string) => name === index ? maxIndexBytes : maxBytes;
type Hashes = Record<string, string>;
type Current = Pick<BotRecord, 'id' | 'createdAt'>;
type MigrationReason = 'notesOccupied' | 'pendingPromotion' | 'moveConflict';
const statIfPresent = (path: string) => lstat(path).catch(error => { if (!missing(error)) throw error; });

async function read(path: string, expectedLinks = 1, byteLimit = maxBytes): Promise<string | undefined> {
  await safeDirectory(dirname(path), false);
  let handle: FileHandle | undefined;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== expectedLinks || stat.size > byteLimit) throw new OperationError('invalid');
    const bytes = Buffer.alloc(byteLimit + 1);
    let n = 0;
    while (n < bytes.length) {
      const { bytesRead } = await handle.read(bytes, n, bytes.length - n, n);
      if (!bytesRead) break;
      n += bytesRead;
    }
    if (n > byteLimit) throw new OperationError('invalid');
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, n));
  } catch (e) { if (missing(e)) return undefined; throw e; }
  finally { await handle?.close(); }
}

async function write(path: string, content: string, previous: string | undefined, byteLimit = maxBytes) {
  if (Buffer.byteLength(content) > byteLimit) throw new OperationError('invalid');
  const tmp = join(dirname(path), '.write-' + randomUUID());
  await safeDirectory(dirname(path), false);
  await writeFile(tmp, content, { flag: 'wx', mode: 0o600 });
  try {
    if (await read(path, 1, byteLimit) !== previous) throw new OperationError('conflict');
    if (previous === undefined) await link(tmp, path);
    else await rename(tmp, path);
  } finally { await unlink(tmp).catch(() => {}); }
}

function instructionsOverview(bot: BotRecord): string {
  return `# ${bot.name}\n\nBot ID: ${bot.id}\n\nSOUL.md contains the role used by DSH. MEMORY.md indexes topic notes and references saved from Files. DSH chat obtains its authorized long-term memories from the memory service. Open this Bot → Files → Manage memory in DSH to review them.\n\nDefault engine: DSH\nMemory: ${bot.memory.enabled ? 'enabled' : 'disabled'}\nTemplate: ${bot.template}\n\nSee Bot settings for the active main chat engine and permissions. Saved instructions apply on the next DSH turn. A compatible external engine receives the role and work instructions only when selected for the first turn of a new connection. Selected memory versions can be matched per question and reviewed before sending. Project instructions apply separately in the conversation working directory.\n`;
}

function sources(bot: BotRecord): Record<string, string> {
  return {
    [agents]: instructionsOverview(bot) + '\n## 自定义工作指令 / Custom work instructions\n\n' + (bot.workInstructions ?? ''),
    'CLAUDE.md': '@AGENTS.md\n',
    'bot.json': JSON.stringify({ schemaVersion: 2, id: bot.id, createdAt: bot.createdAt, name: bot.name,
      description: bot.description, avatar: bot.avatar?.startsWith('data:image/') ? { source: 'bot-profile' } : bot.avatar, avatarColor: bot.avatarColor, avatarVariant: bot.avatarVariant,
      defaultEngine: 'DSH', dshDefaultModel: bot.model ?? null, allowedExecutors: bot.allowedExecutors ?? [],
      skills: { extraDirectoryCount: bot.skills.extraDirs.length }, memory: bot.memory, template: bot.template }, null, 2) + '\n',
    [role]: bot.persona.prefix,
  };
}

/** The marker binds an on-disk directory inode to one generation. Registry calls serialize mutations. */
export class BotFiles {
  constructor(private home: string) {}

  private async directory(bot: Current, create: boolean) {
    const base = join(await realpath(this.home), 'dsh-bot', 'bot-files', bot.id);
    await safeDirectory(base, create);
    for (let i = 0; i < 32; i++) {
      const root = join(base, String(bot.createdAt) + (i ? '-' + i : ''));
      let fresh = false;
      if (create) {
        try { await mkdir(root, { mode: 0o700 }); fresh = true; }
        catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
      }
      let stat: Stats;
      try { stat = await lstat(root); } catch (e) { if (!create && missing(e)) continue; throw e; }
      if (!stat.isDirectory() || stat.isSymbolicLink()) continue;
      const owner = JSON.stringify([bot.id, bot.createdAt, stat.dev, stat.ino]);
      if (fresh) await write(join(root, '.owner'), owner, undefined);
      if (await read(join(root, '.owner')) === owner) return root;
    }
    if (create) throw new OperationError('conflict');
    return undefined;
  }

  async existingDirectory(bot: Current) {
    try { return await this.directory(bot, false); } catch (e) { if (missing(e)) return undefined; throw e; }
  }

  async remove(bot: Current) {
    const root = await this.existingDirectory(bot);
    if (root) await rm(root, { recursive: true });
  }

  private inventory(root: string) { return topicInventory(root, maxBytes); }
  private async topics(root: string) { return (await this.inventory(root)).paths; }

  private async syncIndex(root: string, topics: string[], facts?: FilePage['facts']) {
    const path = join(root, index);
    const before = await read(path, 1, maxIndexBytes);
    const original = before ?? '';
    const oldBlock = original.match(generatedIndexSection)?.[0];
    const refs = facts?.map(row => `- <dsh-memory:${row.id}>`) ?? oldBlock?.split(/\r?\n/u).filter(line => indexRef.test(line)) ?? [];
    const header = [topicMarker, `# ${zh.ui['files.noteIndex']} / ${en.ui['files.noteIndex']}`, '', zh.ui['files.indexGuide'], en.ui['files.indexGuide'], '', ''].join('\n');
    const footer = endMarker + '\n';
    const notice = zh.ui['files.indexOverflow'] + '\n' + en.ui['files.indexOverflow'] + '\n';
    const refOverflow = '<!-- dsh:more-file-memories -->\n';
    const budget = Math.min(maxBytes, maxIndexBytes - Buffer.byteLength(indexNotes(original)));
    let remaining = budget - Buffer.byteLength(header + notice + refOverflow + footer);
    if (remaining < 0) return; // Preserve an oversized manual section written outside DSH.
    const rows: string[] = [];
    const append = (line: string) => {
      const size = Buffer.byteLength(line) + 1;
      if (size > remaining) return false;
      remaining -= size;
      rows.push(line + '\n');
      return true;
    };
    const moreRefs = !refs.every(append) || (!facts && !!oldBlock?.includes(refOverflow));
    const moreTopics = !topics.every(topic => append(topicLink(topic)));
    const block = header + rows.join('') + (moreRefs || moreTopics ? notice : '') + (moreRefs ? refOverflow : '') + footer;
    const text = oldBlock ? original.replace(generatedIndexSection, () => block) : block + original;
    if (text !== before) await write(path, text, before, maxIndexBytes);
  }

  private async finishMove(root: string) {
    const journal = join(root, '.move.json');
    const raw = await read(journal);
    if (raw === undefined) return;
    const { from, to, hash, migrate } = pendingMove.parse(JSON.parse(raw));
    if (migrate) movePaths.parse({ from, to });
    const source = join(root, from), target = join(root, to);
    await safeDirectory(dirname(source), false);
    await safeDirectory(dirname(target), false);
    let a = await statIfPresent(source), b = await statIfPresent(target);
    if (a && !b && digest(await read(source)) === hash) {
      await link(source, target);
      a = await lstat(source);
      b = await lstat(target);
    }
    if (a && b && a.isFile() && b.isFile() && a.dev === b.dev && a.ino === b.ino && a.nlink === 2) {
      // Both paths belong to our interrupted link/unlink operation. Verify the destination
      // before retiring the source; Finder may have changed the contents between steps.
      if (digest(await read(target, 2)) !== hash) throw new OperationError('conflict');
      await unlink(source);
    } else if (a || !b || digest(await read(target)) !== hash) {
      if (!migrate) await unlink(journal);
      throw new OperationError('conflict');
    }
    if (migrate) {
      const receipts = await safeDirectory(join(root, '.notes-migration'));
      const record = join(receipts, digest(from) + '.json');
      const previous = await read(record);
      const receipt = JSON.stringify({ from, to });
      if (previous === undefined) await write(record, receipt, undefined);
      else if (previous !== receipt) throw new OperationError('conflict');
    }
    await unlink(journal);
  }

  private async finishPromotion(root: string, resolveState: (id: string) => 'active' | 'forgotten' | 'absent' | 'ignore') {
    const marker = join(root, '.promotion.json');
    const raw = await read(marker);
    if (raw === undefined) return;
    const pending = pendingPromotion.parse(JSON.parse(raw));
    const state = resolveState(pending.id);
    if (state === 'ignore') return;
    const path = join(root, pending.path);
    if (state !== 'absent') {
      const content = await read(path);
      // A later external edit belongs to its author. Never replace it from a recovery marker.
      if (content !== undefined && digest(content) === pending.hash)
        await write(path, state === 'active' ? formatMemoryReference(pending.id) : '', content);
    }
    await unlink(marker);
  }

  private async legacyTopics(root: string): Promise<string[]> {
    const folder = join(root, topicFolders.legacy);
    const stat = await statIfPresent(folder);
    if (!stat?.isDirectory()) return [];
    await safeDirectory(folder, false);
    const entries = await readdir(folder, { withFileTypes: true });
    return entries.filter(entry => entry.isFile()).map(entry => `memory/${entry.name}`)
      .filter(path => legacyTopicPath.safeParse(path).success).sort();
  }

  private async readTopic(root: string, path: string) {
    try { return await read(join(root, path)); }
    catch (error) {
      // A Finder addition may be a binary, oversize or multiply-linked file.
      if ((error instanceof OperationError && error.code === 'dsh-bot/invalid') ||
        (error as NodeJS.ErrnoException).code === 'ERR_ENCODING_INVALID_ENCODED_DATA') return undefined;
      throw error;
    }
  }

  private async migrationReceipts(root: string) {
    const dir = join(root, '.notes-migration');
    if (!await statIfPresent(dir)) return [];
    await safeDirectory(dir, false);
    const moved: z.output<typeof movePaths>[] = [];
    for (const entry of await readdir(dir)) {
      if (!/^[a-f0-9]{64}\.json$/u.test(entry)) continue;
      const receipt = movePaths.parse(JSON.parse((await read(join(dir, entry))) ?? 'null'));
      if (entry !== digest(receipt.from) + '.json') throw new OperationError('invalid');
      moved.push(receipt);
    }
    return moved.sort((a, b) => a.from.localeCompare(b.from));
  }

  private async migrateRootNotes(root: string, moved: z.output<typeof movePaths>[]) {
    const dir = join(root, topicFolders.notes);
    const completed = new Set(moved.map(receipt => receipt.from));
    for (const from of await this.legacyTopics(root)) {
      if (completed.has(from)) continue;
      const content = await this.readTopic(root, from);
      if (content === undefined) continue;
      const name = basename(from);
      const stem = Array.from(name.slice(0, -3));
      let filename = name;
      for (let number = 2; await statIfPresent(join(dir, filename)); number++) {
        const suffix = `（迁入 ${number}）.md`;
        while (stem.length && !topicPath.safeParse(`${topicFolders.notes}/${stem.join('')}${suffix}`).success) stem.pop();
        if (!stem.length) throw new OperationError('conflict');
        filename = stem.join('') + suffix;
      }
      const to = `${topicFolders.notes}/${filename}`;
      await write(join(root, '.move.json'), JSON.stringify({ migrate: true, from, to, hash: digest(content) }), undefined);
      await this.finishMove(root);
      moved.push({ from, to });
    }
  }

  async cleanReferences(bot: Current, targets: Set<string>) {
    let root: string | undefined;
    try { root = await this.directory(bot, false); } catch (e) { if (missing(e)) return; throw e; }
    if (!root) return;
    await this.finishMove(root);
    await this.finishPromotion(root, id => targets.has(id) ? 'forgotten' : 'ignore');
    const topics = await this.topics(root);
    if (await read(join(root, '.notes-layout')) !== '1\n') topics.push(...await this.legacyTopics(root));
    for (const path of topics) {
      const file = join(root, path), content = await this.readTopic(root, path);
      const id = parseMemoryReference(content);
      if (id && targets.has(id)) await write(file, '', content);
    }
    const path = join(root, index), before = await read(path, 1, maxIndexBytes);
    if (before !== undefined) {
      const after = before.replace(generatedIndexSection, block => block.split(/(?<=\n)/u).filter(line => {
        const entry = line.trimEnd();
        return !indexRef.test(entry) || !targets.has(entry.slice(14, -1));
      }).join(''));
      if (before !== after) await write(path, after, before, maxIndexBytes);
    }
  }

  async initialize(bot: BotRecord, memory?: MemoryManagement) {
    const root = need(await this.directory(bot, true));
    await chmod(root, 0o700);
    const marker = join(root, '.notes-layout');
    const version = await read(marker);
    let reason: MigrationReason | undefined;
    try {
      await this.finishMove(root);
    } catch {
      reason = 'moveConflict';
    }
    if (!reason) {
      try {
        if (memory) await this.finishPromotion(root, id => {
          const record = memory.kernel.snapshot.versions.get(id);
          if (!record) return 'absent';
          if (record.scope !== 'private' || record.ownerBotKey.botId !== bot.id || record.ownerBotKey.botCreatedAt !== bot.createdAt)
            throw new OperationError('invalid');
          return record.status === 'forgotten' ? 'forgotten' : 'active';
        });
        if (await read(join(root, '.promotion.json')) !== undefined) reason = 'pendingPromotion';
      } catch { reason = 'pendingPromotion'; }
    }
    const moved = await this.migrationReceipts(root);
    if (version !== undefined && version !== '1\n') reason = 'moveConflict';
    if (!reason && version === undefined) {
      try { await safeDirectory(join(root, topicFolders.notes)); }
      catch { reason = 'notesOccupied'; }
      if (!reason) {
        try {
          await this.migrateRootNotes(root, moved);
        } catch { reason = 'moveConflict'; }
      }
    }
    const { paths: topics, unavailable } = await this.inventory(root);
    const meta = join(root, '.generated.json');
    const before = await read(meta);
    const hashes: Hashes = JSON.parse(before ?? '{}');
    const canonical = sources(bot);
    for (const [name, content] of Object.entries(canonical)) {
      const path = join(root, name);
      const disk = await read(path);
      if (disk === undefined || (disk !== content && hashes[name] === digest(disk))) await write(path, content, disk);
      if (disk === undefined || disk === content || hashes[name] === digest(disk)) hashes[name] = digest(content);
    }
    const after = JSON.stringify(hashes);
    if (before !== after) await write(meta, after, before);
    await this.syncIndex(root, topics);
    if (!reason && version === undefined) await write(marker, '1\n', undefined);
    const migration: FilePage['migration'] = reason ? { status: 'blocked', reason, moved }
      : moved.length ? { status: 'done', moved } : undefined;
    return { root, topics, canonical, unavailable, migration };
  }

  async run(bot: BotRecord, op: FileOperation, saveBotField: (text: string, file: typeof role | typeof agents) => Promise<BotRecord>, memory?: MemoryManagement): Promise<FilePage> {
    op = parse(fileOperation, op);
    let { root, topics, canonical, unavailable, migration } = await this.initialize(bot, memory);
    const result = (): FilePage => ({ kind: 'files', root, paths: [...rootFiles, ...topics], unavailable, migration });
    // Encoding is checked on opening or searching, so listing never reads a private note.
    const noteReadFailed = (name: string, error: unknown) => {
      if (!topics.includes(name)) return false;
      const code = (error as NodeJS.ErrnoException).code;
      unavailable.push({ folder: name.startsWith('memory/notes/') ? topicFolders.notes : topicFolders.archive,
        name: basename(name), reason: code === 'ERR_ENCODING_INVALID_ENCODED_DATA' ? 'encoding' : 'unreadable' });
      topics = topics.filter(p => p !== name);
      return true;
    };
    if (op.op === 'list') return result();
    if (op.op === 'search') {
      const paths = [];
      const query = op.query.toLocaleLowerCase();
      for (const p of result().paths) {
        try {
          if (p.toLocaleLowerCase().includes(query) || (await read(join(root, p), 1, documentLimit(p)))?.toLocaleLowerCase().includes(query)) paths.push(p);
        } catch (error) { if (!noteReadFailed(p, error)) throw error; }
      }
      return { ...result(), paths };
    }
    if (op.op === 'reveal') {
      const commands: Partial<Record<NodeJS.Platform, string>> = { darwin: 'open', win32: 'explorer.exe', linux: 'xdg-open' };
      const command = commands[process.platform];
      if (!command) throw new OperationError('unsupported');
      const directory = op.folder ? await safeDirectory(join(root, op.folder), false) : root;
      await promisify(execFile)(command, [directory], { timeout: 5000 });
      return result();
    }
    const saveFact = (content: string, factKey: string, expectedRevision: number, id?: ReturnType<typeof randomUUID>) => {
      if (!memory || !bot.memory.enabled) throw new OperationError('unavailable');
      return memory.create({ botId: bot.id, scope: 'private', kind: 'user_fact', content, factKey,
        expectedRevision, valid: { from: null, to: null, basis: 'unknown' } }, id);
    };
    const factsPage = () => {
      const rows: NonNullable<FilePage['facts']> = [];
      if (!memory) return {};
      let cursor: string | undefined;
      let revision: number;
      do {
        const facts = memory.query({ botId: bot.id, scope: 'private', view: 'facts', limit: 200, cursor });
        revision = facts.revision;
        for (const { version, payload } of facts.rows) {
          if (payload.factKey?.startsWith('dsh-bot-files:') && version.provenance.bot.botCreatedAt === bot.createdAt)
            rows.push({ id: version.memoryId, version: version.versionId, content: payload.content });
        }
        cursor = facts.next;
      } while (cursor);
      return { facts: rows, memoryRevision: revision };
    };
    const remember = op.op === 'remember' || op.op === 'revise';
    if (op.op === 'remember') await saveFact(op.content, 'dsh-bot-files:' + randomUUID(), op.expectedRevision);
    if (op.op === 'revise') {
      if (!memory || !factsPage().facts?.some(row => row.id === op.id)) throw new OperationError('conflict');
      await memory.revise({ id: op.id, expectedRevision: op.expectedRevision, patch: { content: op.content } });
    }
    let name = 'path' in op ? op.path : index;
    const path = join(root, name);
    let disk: string | undefined;
    try { disk = await read(path, 1, documentLimit(name)); }
    catch (error) {
      if (op.op === 'read' && noteReadFailed(name, error)) return result();
      throw error;
    }
    if (op.op === 'create') {
      if (disk !== undefined) throw new OperationError('conflict');
      await write(path, '', undefined); disk = '';
    } else if (disk === undefined) throw new OperationError('not-found');
    const generated = generatedNames.some(p => p === name);
    if ('hash' in op) {
      if (digest(disk) !== op.hash || (name in canonical && op.revision !== bot.updatedAt)) throw new OperationError('conflict');
      if (op.op === 'promote') {
        if (!memory || !bot.memory.enabled || !disk?.trim() || parseMemoryReference(disk)) throw new OperationError('invalid');
        const id = randomUUID();
        await write(join(root, '.promotion.json'), JSON.stringify({ path: name, hash: op.hash, id }), undefined);
        await saveFact(disk, 'dsh-bot-files:' + id, memory.kernel.seq, id);
        await this.finishPromotion(root, () => 'active');
      } else if (op.op === 'delete' || op.op === 'move') {
        if (op.op === 'move') {
          const target = join(root, op.to);
          if (await read(target) !== undefined) throw new OperationError('conflict');
          await write(join(root, '.move.json'), JSON.stringify({ from: name, to: op.to, hash: op.hash }), undefined);
          await this.finishMove(root);
          name = op.to;
        } else await unlink(path);
      } else {
        if (op.op === 'restore' ? !(name in canonical) : generated || (topicPath.safeParse(name).success && parseMemoryReference(disk)))
          throw new OperationError('invalid');
        let next = op.op === 'restore' ? need(canonical[name]) : op.content;
        if (name === index && op.op === 'write') {
          const manual = indexNotes(next);
          if (Buffer.byteLength(manual) > maxBytes) throw new OperationError('invalid');
          next = (disk?.match(generatedIndexSection)?.[0] ?? '') + manual;
        }
        if (op.op === 'write' && (name === role || name === agents)) {
          // Saving the editable section must never silently replace a Finder edit to the document.
          if (name === agents && disk !== canonical[agents]) throw new OperationError('conflict');
          bot = await saveBotField(next, name);
          canonical = sources(bot);
          next = need(canonical[name]);
        }
        await write(path, next, disk, documentLimit(name)); disk = next;
      }
    }
    if (op.op !== 'read' && !remember) {
      ({ paths: topics, unavailable } = await this.inventory(root));
      await this.syncIndex(root, topics);
      if (op.op === 'delete') return result();
      if (name in canonical) await this.initialize(bot);
      disk = await read(join(root, name), 1, documentLimit(name));
    }
    const page = result();
    const referenceId = topicPath.safeParse(name).success ? parseMemoryReference(disk) : undefined;
    if (name === index || referenceId) {
      Object.assign(page, factsPage());
      if (page.facts) await this.syncIndex(root, topics, page.facts);
      if (name === index) disk = await read(path, 1, maxIndexBytes);
      if (referenceId && page.facts) page.facts = page.facts.filter(row => row.id === referenceId);
    }
    if (disk === undefined) throw new OperationError('not-found');
    // Older clients know only the full-document read-only flag. Only an editor that
    // understands workInstructions should offer a save for this generated document.
    return { ...page, file: { path: name, content: disk, hash: digest(disk), revision: bot.updatedAt, generated: generated || name === agents,
      ...(name === agents ? { instructionsOverview: instructionsOverview(bot), workInstructions: bot.workInstructions ?? '' } : {}),
      ...(name in canonical && canonical[name] !== disk ? { canonical: canonical[name] } : {}) } };
  }
}
