import { required } from './fixtures/required.js';
import { link, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { BotFiles } from '../src/host/bot-files.js';
import { fileOperation, filePage, topicPath, type FileOperation } from '../src/shared/bot-files.js';
import { botCreateSchema, botSchema } from '../src/shared/schema.js';

it('reads Finder names and lists unsupported items without following links or searching their contents', async () => {
  const base = fileURLToPath(new URL('../../../.dsh-dev/', import.meta.url));
  await mkdir(base, { recursive: true });
  const home = await mkdtemp(join(base, 'files-finder-'));
  try {
    const files = new BotFiles(home);
    const bot = botSchema.parse({ ...botCreateSchema.parse({ id: 'fixture', name: 'Fixture' }),
      createdAt: 10, updatedAt: 10, schemaVersion: 1 });
    const run = async (op: FileOperation) => filePage.parse(await files.run(bot, fileOperation.parse(op), async () => bot));
    const { root } = await run({ op: 'list' });
    const folder = 'memory/notes';
    const names = ['会议纪要（12月）.md', 'v1.2 计划.md', '风险，待确认.md', 'Weekly [QA] (a)#1%.md'];
    for (const name of names) await writeFile(join(root, folder, name), 'visible content');
    const path = names.map(name => `${folder}/${name}`);
    await writeFile(join(root, folder, 'Report.csv'), 'skipme');
    await writeFile(join(root, folder, 'Invalid.md'), Buffer.from([0xff]));
    await writeFile(join(root, folder, 'Large.md'), Buffer.alloc(65537));
    await writeFile(join(root, folder, 'desktop.ini'), 'skipme');
    await writeFile(join(root, 'memory', 'NewRoot.md'), 'skipme');
    await mkdir(join(root, folder, 'meeting'));
    await writeFile(join(root, folder, 'meeting', 'internal.md'), 'skipme');
    const outside = join(home, 'outside');
    await writeFile(outside, 'skipme');
    await link(outside, join(root, folder, 'Hard.md'));
    await symlink(outside, join(root, folder, 'Soft.md'));

    const list = await run({ op: 'list' });
    expect(list.paths).toEqual(expect.arrayContaining(path));
    expect(list.unavailable).toEqual(expect.arrayContaining([
      { folder, name: 'Report.csv', reason: 'format' }, { folder, name: 'Large.md', reason: 'size' },
      { folder, name: 'meeting', reason: 'directory' }, { folder: 'memory', name: 'NewRoot.md', reason: 'location' },
      { folder, name: 'Soft.md', reason: 'link' }, { folder, name: 'Hard.md', reason: 'link' },
    ]));
    expect(list.unavailable?.map(i => i.name)).not.toContain('desktop.ini');
    const index = (await run({ op: 'read', path: 'MEMORY.md' })).file?.content;
    expect(index).toContain('- [Weekly \\[QA\\] (a)#1%](memory/notes/Weekly%20%5BQA%5D%20%28a%29%231%25.md)');
    const note = required((await run({ op: 'read', path: required(path[0]) })).file);
    await run({ op: 'write', path: note.path, hash: note.hash, revision: note.revision, content: 'updated content' });
    expect((await run({ op: 'search', query: 'updated content' })).paths).toEqual([note.path]);
    const search = await run({ op: 'search', query: 'skipme' });
    expect(search.paths).toEqual([]);
    expect(search.unavailable).toContainEqual({ folder, name: 'Invalid.md', reason: 'encoding' });
    const invalid = await run({ op: 'read', path: 'memory/notes/Invalid.md' });
    expect(invalid.file).toBeUndefined();
    expect(invalid.paths).not.toContain('memory/notes/Invalid.md');
    expect(invalid.unavailable).toContainEqual({ folder, name: 'Invalid.md', reason: 'encoding' });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

it('accepts only portable, single-segment filenames in managed note directories', () => {
  for (const path of ['memory/legacy.md', 'memory/notes/../SOUL.md', 'memory/notes/CON.topic.md',
    'memory/notes/Bad\\name.md', 'memory/notes/COM¹.md', 'memory/notes/Bad:Name.md', 'memory/notes/.private.md']) {
    expect(topicPath.safeParse(path).success).toBe(false);
  }
});
