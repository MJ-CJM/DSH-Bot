import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { chmod, link, lstat, mkdir, mkdtemp, open, readdir, realpath, rename, rm, rmdir, stat, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { constants, type BigIntStats, type Stats } from 'node:fs';
import { z } from 'zod';
import { homeVolumeUuid } from './home-volume.js';
import { botIdSchema } from '../shared/ids.js';
import { DshBotError, parseInput } from './errors.js';

const ownerSchema = z.strictObject({
  owner: z.literal('dsh-bot'),
  version: z.literal(1),
  botId: botIdSchema,
  path: z.string(),
  dev: z.string().regex(/^\d+$/),
  ino: z.string().regex(/^\d+$/),
});
type Owner = z.output<typeof ownerSchema>;
type HomePaths = { root: string; home: string; marker: string; volumeMarker: string };
type BotRevision = { createdAt: number; updatedAt: number };
type Removal = { reviewedHome?: string; revision?: BotRevision };
const volumeSchema = z.strictObject({ version: z.literal(1), markerHash: z.string(), volumeUuid: z.string().uuid(), birthtimeNs: z.string() });

/** Only raised for a readable v1 marker whose sole mismatch is the mount's device number. */
export class HomeRemovalReview extends Error {
  constructor(readonly path: string, readonly token: string) {
    super('Review the private directory at this path before removing it.');
  }
}

export class HomeCleanupRecovery extends Error {
  constructor(readonly path: string, options: ErrorOptions) {
    super('Private directory cleanup stopped. The remaining entries are preserved at the recovery path.', options);
  }
}

async function readMarker(path: string) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat({ bigint: true });
    if (!info.isFile()) throw invalidHome('ownership marker is not a file');
    const bytes = await handle.readFile('utf8');
    return { info, value: JSON.parse(bytes) as unknown, hash: createHash('sha256').update(bytes).digest('hex') };
  } finally {
    await handle.close();
  }
}

type Marker = Awaited<ReturnType<typeof readMarker>>;
function sameFile(first: BigIntStats, second: BigIntStats): boolean {
  // Moving an entry can change ctime even when its identity stays the same.
  return first.dev === second.dev && first.ino === second.ino && first.birthtimeNs === second.birthtimeNs;
}
function sameMarker(first?: Marker, second?: Marker): boolean {
  if (!first || !second) return first === second;
  return sameFile(first.info, second.info) && first.hash === second.hash;
}
async function claimMarker(source: string, target: string, expected: Marker) {
  await rename(source, target);
  if (!sameMarker(expected, await readMarker(target))) throw invalidHome('ownership marker changed before removal');
}

// Read only the staged directory tree before removing anything. Leave mounted
// children untouched. Node's native rm handles the actual unlink traversal.
async function verifyRemovalTree(path: string, dev: bigint): Promise<void> {
  const before = await lstat(path, { bigint: true });
  if (!before.isDirectory() || before.dev !== dev || await realpath(path) !== path)
    throw invalidHome('private directory tree changed or contains a separate mount');
  const entries = await readdir(path, { withFileTypes: true });
  if (!sameFile(before, await lstat(path, { bigint: true }))) throw invalidHome('private directory tree changed');
  for (const entry of entries) {
    if (entry.isDirectory()) await verifyRemovalTree(join(path, entry.name), dev);
  }
}

// Publish a complete sidecar without replacing an existing entry. The v1 marker
// stays byte-identical so older clients and backups can still read it.
async function saveVolume(path: string, proof: z.output<typeof volumeSchema>) {
  const tmp = path + '.' + randomUUID();
  const handle = await open(tmp, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(JSON.stringify(proof));
    } finally {
      await handle.close();
    }
    try {
      await link(tmp, path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const existing = volumeSchema.parse((await readMarker(path)).value);
      if (existing.markerHash !== proof.markerHash || existing.birthtimeNs !== proof.birthtimeNs || existing.volumeUuid !== proof.volumeUuid)
        throw invalidHome('conflicting volume evidence');
    }
  } finally {
    await unlink(tmp);
  }
}
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
const invalidHome = (message: string) => new DshBotError('bot/invalid', `Private home: ${message}`);

/** A user-selected cwd is only validated, never created, chmod'ed or deleted. */
export async function validateDefaultCwd(path: string | undefined): Promise<void> {
  if (path === undefined) return;
  if (!isAbsolute(path) || path.includes('\0'))
    throw new DshBotError('bot/invalid', 'defaultCwd must be an existing absolute directory');
  try {
    if (!(await stat(path)).isDirectory()) throw new Error('Not a directory');
  } catch (error) {
    throw new DshBotError('bot/invalid', 'defaultCwd must be an existing absolute directory', { cause: error });
  }
}

/** Directory ownership is separate from Bot records, so keeping a home across
 * Bot deletion/recreation or Host restart never silently transfers user data.
 * The marker is outside the private home; it records the exact directory inode.
 * All Bots share the workspace root, including these per-Bot markers.
 */
export class BotHomes {
  private readonly reviewKey = randomBytes(32);
  constructor(private readonly dshHome: string, private readonly volumeUuid = homeVolumeUuid) {}

  private async directory(path: string, root: string, create: boolean): Promise<boolean> {
    if (create) {
      try {
        await mkdir(path, { mode: 0o700 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
    }
    let info: Stats;
    try {
      info = await lstat(path);
    } catch (error) {
      if (!create && missing(error)) return false;
      throw error;
    }
    if (!info.isDirectory() || info.isSymbolicLink())
      throw invalidHome('directory components must not be symlinks or files');
    const canonical = await realpath(path);
    const suffix = relative(root, canonical);
    if (canonical !== path || suffix === '' || suffix === '..' || suffix.startsWith(`..${sep}`) || isAbsolute(suffix)) {
      throw invalidHome('resolved directory escapes its owner root');
    }
    return true;
  }

  private async botsRoot(create: boolean) {
    if (create) await mkdir(this.dshHome, { recursive: true, mode: 0o700 });
    let root: string;
    try {
      root = await realpath(this.dshHome);
    } catch (error) {
      if (!create && missing(error)) return undefined;
      throw error;
    }
    let parent = root;
    for (const component of ['dsh-bot', 'bots']) {
      parent = join(parent, component);
      if (!(await this.directory(parent, root, create))) return undefined;
    }
    return { root, path: parent };
  }

  /** Shared cwd, separate from configurable skills data; never follows a managed symlink. */
  async ensureRoot(): Promise<{ path: string }> {
    try {
      const result = await this.botsRoot(true);
      if (!result) throw invalidHome('root is unavailable');
      await chmod(result.path, 0o700);
      return { path: result.path };
    } catch (error) {
      if (error instanceof DshBotError) throw error;
      throw new DshBotError('bot/unavailable', 'Cannot create or access the shared Bots root', { cause: error });
    }
  }

  private async paths(botId: string, create: boolean): Promise<HomePaths | undefined> {
    const id = parseInput(botIdSchema, botId);
    const root = await this.botsRoot(create);
    if (!root) return undefined;
    const parent = join(root.path, id);
    if (!(await this.directory(parent, root.root, create))) return undefined;
    return { root: root.root, home: join(parent, 'home'), marker: join(parent, '.home-owner.json'), volumeMarker: join(parent, '.home-volume.json') };
  }

  private async identity(path: string, botId: string, info: BigIntStats): Promise<Owner> {
    if (!info.isDirectory()) throw invalidHome('expected a private directory');
    return {
      owner: 'dsh-bot',
      version: 1,
      botId,
      path: await realpath(path),
      dev: String(info.dev),
      ino: String(info.ino),
    };
  }

  private async owned(paths: HomePaths, botId: string, removal?: Removal) {
    await this.directory(paths.home, paths.root, false);
    const info = await lstat(paths.home, { bigint: true });
    const current = await this.identity(paths.home, botId, info);
    let marker: Marker;
    let saved: Owner;
    let volumeMarker: Marker | undefined;
    let volume: z.output<typeof volumeSchema> | undefined;
    try {
      marker = await readMarker(paths.marker);
      saved = ownerSchema.parse(marker.value);
      try {
        volumeMarker = await readMarker(paths.volumeMarker);
        volume = volumeSchema.parse(volumeMarker.value);
      } catch (error) {
        if (!missing(error)) throw error;
      }
    } catch (cause) {
      throw new DshBotError('bot/invalid', 'Private home ownership cannot be verified; existing directory was preserved', { cause });
    }
    if (saved.botId !== botId || saved.path !== current.path || saved.ino !== current.ino)
      throw invalidHome('directory was replaced or is not owned by this Bot');

    const mountedAsRecorded = saved.dev === current.dev;
    let verifiedVolume: string | undefined;
    if (volume) {
      if (volume.markerHash !== marker.hash || volume.birthtimeNs !== String(info.birthtimeNs))
        throw invalidHome('volume evidence belongs to a different directory');
      if (removal || !mountedAsRecorded) {
        verifiedVolume = await this.volumeUuid(paths.home, info.dev);
        if (volume.volumeUuid !== verifiedVolume) throw invalidHome('private directory volume could not be verified');
      }
    } else if (!mountedAsRecorded) {
      // v1 cannot prove the old volume. Only an owner reviewing the exact
      // current directory may authorize removal; never adopt it during ensure().
      if (!removal || info.birthtimeNs <= 0n || info.dev !== marker.info.dev || marker.info.nlink !== 1n)
        throw invalidHome('private directory mount changed');
      for (const ancestor of [dirname(paths.home), dirname(dirname(paths.home)), paths.root]) {
        if ((await lstat(ancestor, { bigint: true })).dev !== info.dev) throw invalidHome('private directory mount changed');
      }
      const uuid = await this.volumeUuid(paths.home, info.dev);
      if (!uuid) throw invalidHome('private directory volume could not be identified');
      const token = createHmac('sha256', this.reviewKey).update(JSON.stringify([
        botId, current.path, uuid, current.dev, current.ino, String(info.birthtimeNs), String(info.ctimeNs),
        marker.hash, String(marker.info.ino), String(marker.info.ctimeNs), removal.revision,
      ])).digest('hex');
      if (removal.reviewedHome !== token) throw new HomeRemovalReview(current.path, token);
      return { info, marker, volumeMarker, verifiedVolume: uuid };
    } else if (!removal && info.birthtimeNs > 0n) {
      const uuid = await this.volumeUuid(paths.home, info.dev);
      if (uuid) await saveVolume(paths.volumeMarker, { version: 1, markerHash: marker.hash, birthtimeNs: String(info.birthtimeNs), volumeUuid: uuid });
    }
    if (removal?.reviewedHome) throw invalidHome('the reviewed directory has changed');
    return { info, marker, volumeMarker, verifiedVolume };
  }

  async ensure(botId: string): Promise<{ path: string }> {
    try {
      const paths = await this.paths(botId, true);
      if (!paths) throw invalidHome('root is unavailable');
      let created = false;
      try {
        await mkdir(paths.home, { mode: 0o700 });
        created = true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
      await this.directory(paths.home, paths.root, false);
      if (created) {
        const marker = await open(paths.marker, 'wx', 0o600);
        try {
          await marker.writeFile(JSON.stringify(await this.identity(paths.home, botId, await lstat(paths.home, { bigint: true }))), 'utf8');
        } finally {
          await marker.close();
        }
      }
      await this.owned(paths, botId);
      await chmod(paths.home, 0o700);
      return { path: paths.home };
    } catch (error) {
      if (error instanceof DshBotError) throw error;
      throw new DshBotError('bot/unavailable', 'Cannot create or access the Bot private home', { cause: error });
    }
  }

  async existingDirectory(botId: string): Promise<string | undefined> {
    const paths = await this.paths(botId, false);
    if (!paths || !(await this.directory(paths.home, paths.root, false))) return undefined;
    await this.owned(paths, botId);
    return paths.home;
  }

  /** Validate before deleting a Bot. Recheck after its successful store commit;
   * an absent home is a no-op, and unowned paths are never adopted or deleted. */
  async prepareRemoval(botId: string, reviewedHome?: string, revision?: BotRevision): Promise<() => Promise<void>> {
    const paths = await this.paths(botId, false);
    if (!paths || !(await this.directory(paths.home, paths.root, false))) {
      if (reviewedHome) throw invalidHome('the reviewed directory is missing');
      return async () => {};
    }
    const removal = { reviewedHome, revision };
    const expected = await this.owned(paths, botId, removal);
    return async () => {
      const current = await this.paths(botId, false);
      if (!current || current.home !== paths.home) throw invalidHome('directory changed before removal');
      const actual = await this.owned(current, botId, removal);
      if (!sameFile(actual.info, expected.info) || !sameMarker(actual.marker, expected.marker) ||
          actual.verifiedVolume !== expected.verifiedVolume || !sameMarker(actual.volumeMarker, expected.volumeMarker))
        throw invalidHome('directory changed before removal');
      // Atomically take each public entry, then validate what was actually
      // moved. New arrivals at its former name are never deleted or overwritten.
      const staging = await mkdtemp(join(dirname(current.home), '.home-removal-'));
      const home = join(staging, 'home'), marker = join(staging, '.home-owner.json'), volume = join(staging, '.home-volume.json');
      try {
        await this.directory(staging, current.root, false);
        await rename(current.home, home);
        const held = await lstat(home, { bigint: true });
        if (!held.isDirectory() || !sameFile(expected.info, held)) throw invalidHome('a different directory was moved');
        if (expected.verifiedVolume && expected.verifiedVolume !== await this.volumeUuid(home, held.dev))
          throw invalidHome('the moved directory is on a different volume');
        await claimMarker(current.marker, marker, expected.marker);
        if (expected.volumeMarker) await claimMarker(current.volumeMarker, volume, expected.volumeMarker);
        await verifyRemovalTree(home, held.dev);
        await rm(home, { recursive: true });
        await unlink(marker);
        if (expected.volumeMarker) await unlink(volume);
        await rmdir(staging);
      } catch (cause) {
        // A bare rename back could overwrite an entry that appeared meanwhile.
        // Leave anything already moved accessible at the reported recovery path.
        try { await rmdir(staging); } catch { throw new HomeCleanupRecovery(staging, { cause }); }
        throw cause;
      }
      // Only an empty Bot parent may disappear. Never recursively remove it:
      // sibling skills/user files and every other Bot must survive.
      try {
        await rmdir(dirname(current.home));
      } catch (error) {
        if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      }
    };
  }
}
