import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { chmod, link, lstat, mkdir, mkdtemp, open, readdir, realpath, rename, rm, rmdir, stat, unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { constants, lstatSync, realpathSync, statSync, type BigIntStats, type Stats } from 'node:fs';
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths';
import { z } from 'zod';
import { Serial } from './common/operations.js';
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
const groupIdSchema = z.string().regex(/^group:[a-f0-9]{64}$/u);
const groupDirNameSchema = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,36}[a-z0-9])?$/u);
const groupOwnerSchema = z.strictObject({
  owner: z.literal('dsh-bot-group'),
  version: z.literal(1),
  groupId: groupIdSchema,
  path: z.string(),
  dev: z.string().regex(/^\d+$/),
  ino: z.string().regex(/^\d+$/),
});
type GroupOwner = z.output<typeof groupOwnerSchema>;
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
const invalidGroupWorkspace = (message: string) => new DshBotError('bot/invalid', `Group workspace: ${message}`);

async function ensureManagedDirectory(
  path: string,
  root: string,
  create: boolean,
  onInvalid: (message: string) => DshBotError = invalidHome,
): Promise<boolean> {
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
    throw onInvalid('directory components must not be symlinks or files');
  const canonical = await realpath(path);
  const suffix = relative(root, canonical);
  if (canonical !== path || suffix === '' || suffix === '..' || suffix.startsWith(`..${sep}`) || isAbsolute(suffix)) {
    throw onInvalid('resolved directory escapes its owner root');
  }
  return true;
}

export function groupWorkspaceDirName(groupId: string, groupName?: string): string {
  const id = parseInput(groupIdSchema, groupId);
  const shortHash = id.slice('group:'.length, 'group:'.length + 12);
  const slug = (groupName ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, 24)
    .replace(/-+$/gu, '');
  const candidate = slug ? `${slug}-${shortHash}` : `group-${shortHash}`;
  return parseInput(groupDirNameSchema, candidate);
}

/** A user-selected cwd is only validated, never created, chmod'ed or deleted. */
export interface UserCwdOptions {
  dshHome?: string;
  dataDir?: string;
}

function containsPath(parent: string, child: string): boolean {
  const suffix = relative(parent, child);
  return suffix === '' || (!isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith(`..${sep}`));
}

/** Resolve the deepest existing ancestor via realpath so macOS/symlink prefixes match even before subdirs exist. */
async function canonicalizePrefix(target: string): Promise<string> {
  let current = resolve(target);
  const tail: string[] = [];
  for (;;) {
    try {
      const base = await realpath(current);
      return tail.length ? join(base, ...tail.reverse()) : base;
    } catch {
      const parent = dirname(current);
      if (parent === current) return resolve(target);
      tail.push(basename(current));
      current = parent;
    }
  }
}

/** Synchronous counterpart of `canonicalizePrefix` for fail-closed restore checks. */
function canonicalizePrefixSync(target: string): string {
  let current = resolve(target);
  const tail: string[] = [];
  for (;;) {
    try {
      const base = realpathSync(current);
      return tail.length ? join(base, ...tail.reverse()) : base;
    } catch {
      const parent = dirname(current);
      if (parent === current) return resolve(target);
      tail.push(basename(current));
      current = parent;
    }
  }
}

async function protectedRoots(options?: UserCwdOptions): Promise<string[]> {
  const candidates = [
    options?.dshHome ?? resolveDshHome(),
    ...(options?.dataDir ? [options.dataDir] : []),
  ];
  return Promise.all(candidates.map(candidate => canonicalizePrefix(candidate)));
}

function protectedRootsSync(options?: UserCwdOptions): string[] {
  const candidates = [
    options?.dshHome ?? resolveDshHome(),
    ...(options?.dataDir ? [options.dataDir] : []),
  ];
  return candidates.map(candidate => canonicalizePrefixSync(candidate));
}

async function isCanonicalManagedPath(canonical: string, options?: UserCwdOptions): Promise<boolean> {
  const roots = await protectedRoots(options);
  return roots.some(root => containsPath(root, canonical));
}

function isCanonicalManagedPathSync(canonical: string, options?: UserCwdOptions): boolean {
  const roots = protectedRootsSync(options);
  return roots.some(root => containsPath(root, canonical));
}

/** Fail-closed check: returns true for any path inside `$DSH_HOME` or `dataDir`, symlinks into them, or unreadable paths. */
export async function isManagedWorkspacePath(candidate: string, options?: UserCwdOptions): Promise<boolean> {
  if (!candidate || !isAbsolute(candidate) || candidate.includes('\0') || candidate.split(/[\\/]/u).includes('..')) {
    return true;
  }
  try {
    const canonical = await realpath(candidate);
    return await isCanonicalManagedPath(canonical, options);
  } catch {
    return true;
  }
}

/** Synchronous fail-closed check for managed DSH/Bot paths (used by synchronous writable-root restoration). */
export function isManagedWorkspacePathSync(candidate: string, options?: UserCwdOptions): boolean {
  if (!candidate || !isAbsolute(candidate) || candidate.includes('\0') || candidate.split(/[\\/]/u).includes('..')) {
    return true;
  }
  try {
    const info = lstatSync(candidate);
    if (!info.isDirectory() && !info.isSymbolicLink()) return true;
    const canonical = realpathSync(candidate);
    if (!statSync(canonical).isDirectory()) return true;
    return isCanonicalManagedPathSync(canonical, options);
  } catch {
    return true;
  }
}

/** Validate a user-supplied working directory and return its canonical realpath.
 * Rejects relative paths, parent traversal, non-directories, and any path (direct or symlink)
 * pointing to `$DSH_HOME`, `$DSH_HOME/dsh-bot/*`, DSH internal state dirs, or `config.dataDir`.
 */
export async function resolveUserCwd(path: string, options?: UserCwdOptions): Promise<string> {
  if (!isAbsolute(path) || path.includes('\0') || path.split(/[\\/]/u).includes('..'))
    throw new DshBotError('bot/invalid', 'defaultCwd must be an existing absolute directory');
  let canonical: string;
  try {
    if (!(await stat(path)).isDirectory()) throw new Error('Not a directory');
    canonical = await realpath(path);
  } catch (error) {
    throw new DshBotError('bot/invalid', 'defaultCwd must be an existing absolute directory', { cause: error });
  }
  if (await isCanonicalManagedPath(canonical, options)) {
    throw new DshBotError('bot/invalid', 'defaultCwd must not point to an internal DSH or Bot managed directory');
  }
  return canonical;
}

export async function validateDefaultCwd(path: string | undefined, options?: UserCwdOptions): Promise<void> {
  if (path === undefined) return;
  await resolveUserCwd(path, options);
}

export type PreparedHomeRemoval = (() => Promise<void>) & { readonly path?: string };

/** Directory ownership is separate from Bot records, so keeping a home across
 * Bot deletion/recreation or Host restart never silently transfers user data.
 * The marker is outside the private home; it records the exact directory inode.
 * All Bots share the workspace root, including these per-Bot markers.
 */
export class BotHomes {
  private readonly reviewKey = randomBytes(32);
  constructor(private readonly dshHome: string, private readonly volumeUuid = homeVolumeUuid) {}

  private directory(path: string, root: string, create: boolean): Promise<boolean> {
    return ensureManagedDirectory(path, root, create, invalidHome);
  }

  /** Fail-closed check for whether a candidate directory resolves inside managed DSH/Bot directories. */
  containsManagedPath(candidate: string, dataDir?: string): Promise<boolean> {
    return isManagedWorkspacePath(candidate, { dshHome: this.dshHome, ...(dataDir ? { dataDir } : {}) });
  }

  /** Read-only lookup of the shared Bots root; never creates directories. */
  async existingRoot(): Promise<string | undefined> {
    return (await this.botsRoot(false))?.path;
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
  async prepareRemoval(botId: string, reviewedHome?: string, revision?: BotRevision): Promise<PreparedHomeRemoval> {
    const paths = await this.paths(botId, false);
    if (!paths || !(await this.directory(paths.home, paths.root, false))) {
      if (reviewedHome) throw invalidHome('the reviewed directory is missing');
      return async () => {};
    }
    const removal = { reviewedHome, revision };
    const expected = await this.owned(paths, botId, removal);
    return Object.assign(async () => {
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
    }, { path: paths.home });
  }
}

async function saveGroupOwner(path: string, owner: GroupOwner) {
  const tmp = path + '.' + randomUUID();
  const handle = await open(tmp, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(JSON.stringify(owner), 'utf8');
    } finally {
      await handle.close();
    }
    await link(tmp, path);
  } finally {
    await unlink(tmp).catch(() => {});
  }
}

/** Per-group default workspace allocator under `$DSH_HOME/dsh-bot/groups/<dir>`.
 * Ownership markers live in `$DSH_HOME/dsh-bot/groups/.owners/` outside each
 * group's workspace-write root so group members cannot tamper with them.
 * Group directories are never automatically moved or deleted.
 */
export class GroupWorkspaces {
  private readonly queue = new Serial();
  constructor(private readonly dshHome: string, private readonly volumeUuid = homeVolumeUuid) {}

  private async groupsRoot(create: boolean) {
    if (create) await mkdir(this.dshHome, { recursive: true, mode: 0o700 });
    let root: string;
    try {
      root = await realpath(this.dshHome);
    } catch (error) {
      if (!create && missing(error)) return undefined;
      throw error;
    }
    let parent = root;
    for (const component of ['dsh-bot', 'groups']) {
      parent = join(parent, component);
      if (!(await ensureManagedDirectory(parent, root, create, invalidGroupWorkspace))) return undefined;
    }
    const owners = join(parent, '.owners');
    if (!(await ensureManagedDirectory(owners, root, create, invalidGroupWorkspace))) return undefined;
    return { root, path: parent, owners };
  }

  private async identity(path: string, groupId: string, info: BigIntStats): Promise<GroupOwner> {
    if (!info.isDirectory()) throw invalidGroupWorkspace('expected a group directory');
    return {
      owner: 'dsh-bot-group',
      version: 1,
      groupId,
      path: await realpath(path),
      dev: String(info.dev),
      ino: String(info.ino),
    };
  }

  private async verifyOwned(
    dir: string,
    markerPath: string,
    volumePath: string,
    root: string,
    groupsDir: string,
    groupId: string,
  ): Promise<string> {
    if (dirname(dir) !== groupsDir || !groupDirNameSchema.safeParse(basename(dir)).success)
      throw invalidGroupWorkspace('recorded directory escapes groups root');
    if (!(await ensureManagedDirectory(dir, root, false, invalidGroupWorkspace))) {
      throw invalidGroupWorkspace('recorded directory is missing');
    }
    const info = await lstat(dir, { bigint: true });
    const current = await this.identity(dir, groupId, info);
    let marker: Marker;
    let saved: GroupOwner;
    let volume: z.output<typeof volumeSchema> | undefined;
    try {
      marker = await readMarker(markerPath);
      saved = groupOwnerSchema.parse(marker.value);
      try {
        volume = volumeSchema.parse((await readMarker(volumePath)).value);
      } catch (error) {
        if (!missing(error)) throw error;
      }
    } catch (cause) {
      throw new DshBotError('bot/invalid', 'Group workspace ownership cannot be verified; existing directory was preserved', { cause });
    }
    if (saved.groupId !== groupId || saved.path !== current.path || saved.ino !== current.ino) {
      throw invalidGroupWorkspace('directory was replaced or is not owned by this group');
    }
    const mountedAsRecorded = saved.dev === current.dev;
    if (volume) {
      if (volume.markerHash !== marker.hash || volume.birthtimeNs !== String(info.birthtimeNs)) {
        throw invalidGroupWorkspace('volume evidence belongs to a different directory');
      }
      if (!mountedAsRecorded) {
        const verifiedVolume = await this.volumeUuid(dir, info.dev);
        if (!verifiedVolume || volume.volumeUuid !== verifiedVolume) {
          throw invalidGroupWorkspace('group workspace volume could not be verified');
        }
      }
    } else if (!mountedAsRecorded) {
      throw invalidGroupWorkspace('group workspace mount changed');
    } else if (info.birthtimeNs > 0n) {
      const uuid = await this.volumeUuid(dir, info.dev);
      if (uuid) {
        await saveVolume(volumePath, { version: 1, markerHash: marker.hash, birthtimeNs: String(info.birthtimeNs), volumeUuid: uuid });
      }
    }
    return current.path;
  }

  async ensure(groupId: string, groupName?: string): Promise<{ path: string }> {
    return this.queue.run(async () => {
      try {
        const id = parseInput(groupIdSchema, groupId);
        const hex = id.slice('group:'.length);
        const roots = await this.groupsRoot(true);
        if (!roots) throw invalidGroupWorkspace('root is unavailable');
        await chmod(roots.path, 0o700);
        await chmod(roots.owners, 0o700);
        const markerPath = join(roots.owners, `${hex}.json`);
        const volumePath = join(roots.owners, `${hex}.volume.json`);

        // If an ownership marker already exists for this groupId, reuse and verify it
        // rather than minting a second directory on idempotent retries.
        let existingMarker: GroupOwner | undefined;
        try {
          existingMarker = groupOwnerSchema.parse((await readMarker(markerPath)).value);
        } catch (error) {
          if (!missing(error)) {
            throw new DshBotError('bot/invalid', 'Group workspace ownership cannot be verified; existing directory was preserved', { cause: error });
          }
        }
        if (existingMarker) {
          const verified = await this.verifyOwned(existingMarker.path, markerPath, volumePath, roots.root, roots.path, id);
          await chmod(verified, 0o700);
          return { path: verified };
        }

        const dirName = groupWorkspaceDirName(id, groupName);
        const dir = join(roots.path, dirName);
        let createdDir = false;
        try {
          await mkdir(dir, { mode: 0o700 });
          createdDir = true;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
            throw invalidGroupWorkspace('unowned directory already exists at target path; existing files were preserved');
          }
          throw error;
        }
        let createdMarker = false;
        try {
          await ensureManagedDirectory(dir, roots.root, false, invalidGroupWorkspace);
          const owner = await this.identity(dir, id, await lstat(dir, { bigint: true }));
          await saveGroupOwner(markerPath, owner);
          createdMarker = true;
          const verified = await this.verifyOwned(dir, markerPath, volumePath, roots.root, roots.path, id);
          await chmod(verified, 0o700);
          return { path: verified };
        } catch (error) {
          if (createdDir) {
            if (createdMarker) {
              await unlink(markerPath).catch(() => {});
              await unlink(volumePath).catch(() => {});
            }
            await rmdir(dir).catch(() => {});
          }
          throw error;
        }
      } catch (error) {
        if (error instanceof DshBotError) throw error;
        throw new DshBotError('bot/unavailable', 'Cannot create or access the group workspace directory', { cause: error });
      }
    });
  }

  /** Whether a directory is a managed per-group workspace (`$DSH_HOME/dsh-bot/groups/<dirName>`). */
  async isManagedGroupDirectory(candidate: string): Promise<boolean> {
    try {
      const roots = await this.groupsRoot(false);
      if (!roots) return false;
      const canonical = await realpath(candidate);
      return dirname(canonical) === roots.path && groupDirNameSchema.safeParse(basename(canonical)).success;
    } catch {
      return false;
    }
  }

  async existingDirectory(groupId: string): Promise<string | undefined> {
    const id = parseInput(groupIdSchema, groupId);
    const hex = id.slice('group:'.length);
    const roots = await this.groupsRoot(false);
    if (!roots) return undefined;
    const markerPath = join(roots.owners, `${hex}.json`);
    const volumePath = join(roots.owners, `${hex}.volume.json`);
    let saved: GroupOwner;
    try {
      saved = groupOwnerSchema.parse((await readMarker(markerPath)).value);
    } catch (error) {
      if (missing(error)) return undefined;
      throw new DshBotError('bot/invalid', 'Group workspace ownership cannot be verified; existing directory was preserved', { cause: error });
    }
    return this.verifyOwned(saved.path, markerPath, volumePath, roots.root, roots.path, id);
  }
}
