import { createHash } from 'node:crypto';
import { chmod, lstat, mkdir, mkdtemp, readFile, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BotHomes, HomeCleanupRecovery, HomeRemovalReview, validateDefaultCwd } from '../src/host/home.js';

const isolatedHome = fileURLToPath(new URL('../../../.dsh-dev/', import.meta.url));
async function facility(run: (root: string, homes: BotHomes) => Promise<void>) {
  await mkdir(isolatedHome, { recursive: true });
  const root = await mkdtemp(join(isolatedHome, 't08h-home-'));
  try { await run(root, new BotHomes(root)); }
  finally { await rm(root, { recursive: true, force: true }); }
}

describe('owned Bot private homes', () => {
  it('keeps the shared root and sibling Bots after deleting the last file in one private home', async () => facility(async (root, homes) => {
    const shared = await homes.ensureRoot();
    expect(shared.path).toBe(join(root, 'dsh-bot', 'bots'));
    const alpha = (await homes.ensure('alpha')).path;
    const beta = (await homes.ensure('beta')).path;
    await writeFile(join(beta, 'keep.txt'), 'Other Bot');
    await (await homes.prepareRemoval('alpha'))();
    await expect(stat(join(alpha, '..'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await stat(shared.path)).isDirectory()).toBe(true);
    expect(await readFile(join(beta, 'keep.txt'), 'utf8')).toBe('Other Bot');
    await (await homes.prepareRemoval('beta'))();
    expect((await stat(shared.path)).isDirectory()).toBe(true);
    expect((await stat(shared.path)).mode & 0o777).toBe(0o700);
  }));
  it('creates only on demand, uses 0700, is idempotent and verifies persisted ownership after restart', async () => facility(async (root, homes) => {
    const path = join(root, 'dsh-bot', 'bots', 'alpha', 'home');
    await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await homes.ensure('alpha')).toEqual({ path });
    const before = await stat(path);
    expect(before.mode & 0o777).toBe(0o700);
    await writeFile(join(path, 'note.txt'), 'Kept content');
    await chmod(path, 0o755);
    expect(await new BotHomes(root).ensure('alpha')).toEqual({ path });
    expect((await stat(path)).ino).toBe(before.ino);
    expect((await stat(path)).mode & 0o777).toBe(0o700);
    expect(await readFile(join(path, 'note.txt'), 'utf8')).toBe('Kept content');
    expect((await stat(join(root, 'dsh-bot', 'bots', 'alpha', '.home-owner.json'))).mode & 0o777).toBe(0o600);
  }));

  it('rejects traversing ids and symlink escapes at every managed directory level', async () => facility(async (root, homes) => {
    for (const id of ['../escape', 'alpha/../beta', 'alpha/home', '/absolute', '..', 'a\\b']) {
      await expect(homes.ensure(id)).rejects.toMatchObject({ code: 'bot/invalid' });
    }
    const outside = join(root, 'outside');
    await mkdir(outside);
    for (const components of [['dsh-bot'], ['dsh-bot', 'bots'], ['dsh-bot', 'bots', 'alpha'], ['dsh-bot', 'bots', 'alpha', 'home']]) {
      await rm(join(root, 'dsh-bot'), { recursive: true, force: true });
      const parent = join(root, ...components.slice(0, -1));
      await mkdir(parent, { recursive: true });
      await symlink(outside, join(root, ...components), 'dir');
      await expect(homes.ensure('alpha')).rejects.toMatchObject({ code: 'bot/invalid' });
      await expect(stat(join(outside, 'home'))).rejects.toMatchObject({ code: 'ENOENT' });
    }
  }));

  it('does not adopt an existing unmarked home, replaced inode, or symlinked marker', async () => facility(async (root, homes) => {
    const path = join(root, 'dsh-bot', 'bots', 'alpha', 'home');
    await mkdir(path, { recursive: true });
    await writeFile(join(path, 'user.txt'), 'Never delete');
    await expect(homes.ensure('alpha')).rejects.toMatchObject({ code: 'bot/invalid' });
    await expect(homes.prepareRemoval('alpha')).rejects.toMatchObject({ code: 'bot/invalid' });
    expect(await readFile(join(path, 'user.txt'), 'utf8')).toBe('Never delete');
    const beta = (await homes.ensure('beta')).path;
    await rename(beta, `${beta}-saved`);
    await mkdir(beta);
    await expect(homes.ensure('beta')).rejects.toMatchObject({ code: 'bot/invalid' });
    await expect(homes.prepareRemoval('beta')).rejects.toMatchObject({ code: 'bot/invalid' });
    const gamma = (await homes.ensure('gamma')).path;
    const marker = join(gamma, '..', '.home-owner.json');
    await rename(marker, `${marker}.saved`);
    await symlink(`${marker}.saved`, marker);
    await expect(homes.ensure('gamma')).rejects.toMatchObject({ code: 'bot/invalid' });
  }));

  it('removes only the owned home; child symlinks never delete their targets or sibling skills', async () => facility(async (root, homes) => {
    const home = (await homes.ensure('alpha')).path;
    const user = join(root, 'user-project');
    const skills = join(home, '..', 'skills');
    await mkdir(user); await mkdir(skills);
    await writeFile(join(user, 'keep.txt'), 'User directory');
    await writeFile(join(skills, 'SKILL.md'), 'Sibling skills');
    await symlink(user, join(home, 'outside'), 'dir');
    const remove = await homes.prepareRemoval('alpha');
    await remove();
    await expect(lstat(home)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(join(user, 'keep.txt'), 'utf8')).toBe('User directory');
    expect(await readFile(join(skills, 'SKILL.md'), 'utf8')).toBe('Sibling skills');
    expect((await homes.ensure('alpha')).path).toBe(home);
  }));

  it('uses the enrolled volume UUID across a device-number change, refusing a different or unreadable volume', async () => facility(async root => {
    let volume: string | undefined = '11111111-1111-4111-8111-111111111111';
    const homes = new BotHomes(root, async () => volume);
    const { path } = await homes.ensure('alpha');
    const marker = join(path, '..', '.home-owner.json'), witness = join(path, '..', '.home-volume.json');
    const saved = JSON.parse(await readFile(marker, 'utf8'));
    // Model a remount: both saved records predate the new st_dev.
    const oldBytes = JSON.stringify({ ...saved, dev: String(BigInt(saved.dev) + 1n) });
    const proof = JSON.parse(await readFile(witness, 'utf8'));
    await writeFile(marker, oldBytes);
    await writeFile(witness, JSON.stringify({ ...proof, markerHash: createHash('sha256').update(oldBytes).digest('hex') }));
    await writeFile(join(path, 'keep.txt'), 'Private data');
    volume = '22222222-2222-4222-8222-222222222222';
    await expect(homes.prepareRemoval('alpha')).rejects.toMatchObject({ code: 'bot/invalid' });
    volume = undefined;
    await expect(homes.prepareRemoval('alpha')).rejects.toMatchObject({ code: 'bot/invalid' });
    expect(await readFile(join(path, 'keep.txt'), 'utf8')).toBe('Private data');
    volume = proof.volumeUuid;
    expect(await homes.ensure('alpha')).toEqual({ path });
    await (await homes.prepareRemoval('alpha'))();
    await expect(lstat(join(path, '..'))).rejects.toMatchObject({ code: 'ENOENT' });
  }));

  it('enrolls a matching legacy home while preserving the original marker for older clients', async () => facility(async root => {
    const before = new BotHomes(root, async () => undefined);
    const { path } = await before.ensure('alpha');
    const marker = join(path, '..', '.home-owner.json'), witness = join(path, '..', '.home-volume.json');
    const original = await readFile(marker);
    const uuid = '11111111-1111-4111-8111-111111111111';
    await new BotHomes(root, async () => uuid).ensure('alpha');
    expect(JSON.parse(await readFile(witness, 'utf8')).volumeUuid).toBe(uuid);
    expect(await readFile(marker)).toEqual(original);
  }));

  it('requires review of the current legacy directory and rejects stale confirmations', async () => facility(async root => {
    const homes = new BotHomes(root, async () => '11111111-1111-4111-8111-111111111111');
    const before = new BotHomes(root, async () => undefined);
    const { path } = await before.ensure('alpha');
    const marker = join(path, '..', '.home-owner.json'), witness = join(path, '..', '.home-volume.json');
    const owner = JSON.parse(await readFile(marker, 'utf8'));
    const saved = JSON.stringify({ ...owner, dev: String(BigInt(owner.dev) + 1n) });
    await writeFile(marker, saved);
    const rev = { createdAt: 7, updatedAt: 9 };
    const err = await homes.prepareRemoval('alpha', undefined, rev).catch(e => e);
    expect(err).toBeInstanceOf(HomeRemovalReview);
    expect(err.path).toBe(path);
    await expect(homes.ensure('alpha')).rejects.toMatchObject({ code: 'bot/invalid' });
    await expect(lstat(witness)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(homes.prepareRemoval('alpha', err.token, { ...rev, updatedAt: 10 })).rejects.toBeInstanceOf(HomeRemovalReview);
    const remove = await homes.prepareRemoval('alpha', err.token, rev);
    await rename(path, `${path}-kept`);
    await mkdir(path);
    await writeFile(join(path, 'foreign'), 'Protected');
    await expect(remove()).rejects.toMatchObject({ code: 'bot/invalid' });
    expect(await readFile(join(path, 'foreign'), 'utf8')).toBe('Protected');
    expect(await readFile(marker, 'utf8')).toBe(saved);
  }));

  it('makes absent-home removal a no-op and rechecks ownership immediately before deletion', async () => facility(async (root, homes) => {
    await (await homes.prepareRemoval('absent'))();
    await expect(stat(join(root, 'dsh-bot'))).rejects.toMatchObject({ code: 'ENOENT' });
    const home = (await homes.ensure('alpha')).path;
    const remove = await homes.prepareRemoval('alpha');
    await rename(home, `${home}-saved`);
    await mkdir(home);
    await writeFile(join(home, 'user.txt'), 'Replaced');
    await expect(remove()).rejects.toMatchObject({ code: 'bot/invalid' });
    expect(await readFile(join(home, 'user.txt'), 'utf8')).toBe('Replaced');
  }));

  it.each(['home', '.home-owner.json', '.home-volume.json'])('preserves a replacement at %s during the final volume query', async name => facility(async root => {
    let onQuery: (() => Promise<void>) | undefined;
    const homes = new BotHomes(root, async () => {
      await onQuery?.();
      return '11111111-1111-4111-8111-111111111111';
    });
    const { path } = await homes.ensure('alpha');
    await writeFile(join(path, 'original'), 'Original private data');
    const finish = await homes.prepareRemoval('alpha');
    const entry = join(path, '..', name);
    onQuery = async () => {
      onQuery = undefined;
      await rename(entry, `${entry}-saved`);
      if (name === 'home') {
        await mkdir(entry);
        await writeFile(join(entry, 'foreign'), 'Concurrent directory');
      } else {
        await writeFile(entry, 'Concurrent marker');
      }
    };
    const error: unknown = await finish().catch(cause => cause);
    expect(error).toBeInstanceOf(HomeCleanupRecovery);
    if (!(error instanceof HomeCleanupRecovery)) throw new Error('Missing recovery path');
    if (name === 'home') {
      expect(await readFile(join(error.path, name, 'foreign'), 'utf8')).toBe('Concurrent directory');
      expect(await readFile(join(`${entry}-saved`, 'original'), 'utf8')).toBe('Original private data');
    } else {
      expect(await readFile(join(error.path, name), 'utf8')).toBe('Concurrent marker');
      expect(await readFile(join(error.path, 'home', 'original'), 'utf8')).toBe('Original private data');
    }
  }));

  it('leaves a new public home untouched after the approved home has been staged', async () => facility(async root => {
    let recreate: ((queried: string) => Promise<void>) | undefined;
    const homes = new BotHomes(root, async queried => {
      await recreate?.(queried);
      return '11111111-1111-4111-8111-111111111111';
    });
    const { path } = await homes.ensure('alpha');
    const finish = await homes.prepareRemoval('alpha');
    recreate = async queried => {
      if (queried === path) return;
      await mkdir(path);
      await writeFile(join(path, 'new'), 'Keep the new public home');
    };
    await finish();
    expect(await readFile(join(path, 'new'), 'utf8')).toBe('Keep the new public home');
  }));
});

describe('defaultCwd validation', () => {
  it('accepts existing absolute directories and rejects relative, missing, file and invalid paths', async () => facility(async (root) => {
    const options = { dshHome: join(root, 'host') };
    await mkdir(options.dshHome);
    await expect(validateDefaultCwd(options.dshHome, options)).rejects.toMatchObject({ code: 'bot/invalid' });
    const file = join(root, 'file');
    await writeFile(file, 'Not a directory');
    await expect(validateDefaultCwd(root, options)).resolves.toBeUndefined();
    await expect(validateDefaultCwd(undefined)).resolves.toBeUndefined();
    for (const value of ['relative', '', '~/directory', join(root, 'missing'), file, `${root}\0bad`]) {
      await expect(validateDefaultCwd(value, options)).rejects.toMatchObject({ code: 'bot/invalid' });
    }
    const selected = join(root, 'selected-link');
    await symlink(root, selected, 'dir');
    await expect(validateDefaultCwd(selected, options)).resolves.toBeUndefined();
  }));
});
