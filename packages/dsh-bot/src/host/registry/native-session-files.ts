import { createHash } from 'node:crypto';
import { type BigIntStats, constants, lstatSync, readdirSync, realpathSync, renameSync } from 'node:fs';
import { lstat, mkdir, open, readdir, readFile, realpath } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import * as zlib from 'node:zlib';

type Snapshot = {
  header: { id: string };
  sizeBytes?: number;
  revision: unknown;
  location?: unknown;
};

const sessionId = /^(?:session-|group-root-)?[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const projectKey = /^(?:--[a-zA-Z0-9._~-]{1,251}--|_no-cwd)$/;
const digest = /^[a-f0-9]{64}$/;
const logs = ['session.v4.jsonl', 'session.v4.jsonl.zstd'];
const lock = 'session.lock';
const recovery = 'dsh-bot-session-recovery';
const readSize = 64 * 1024;

function check(value: unknown): asserts value {
  if (!value) throw new Error('Unsafe JSONL session');
}

// Neither JSON parser errors nor filesystem exceptions may reach the client.
async function guarded<T>(run: () => Promise<T>): Promise<T> {
  try { return await run(); }
  catch { throw new Error('Unsupported, unsafe or changed native session'); }
}

function identity(stat: BigIntStats, device: bigint, directory: boolean, privateDir = false): string {
  check(stat.uid === BigInt(process.geteuid?.() ?? -1) && stat.dev === device && stat.ino > 0n);
  check(directory ? stat.isDirectory() : stat.isFile() && stat.nlink === 1n);
  check((stat.mode & 0o022n) === 0n && (!privateDir || (stat.mode & 0o7777n) === 0o700n));
  // Renaming a directory changes its ctime. Acquiring a lease can create a
  // lock and change its mtime. Neither timestamp identifies the directory.
  return [stat.dev, stat.ino, stat.birthtimeNs, stat.uid, stat.mode].join('/');
}

async function directory(path: string, device: bigint, privateDir = false) {
  const stat = await lstat(path, { bigint: true });
  check(await realpath(path) === path);
  return identity(stat, device, true, privateDir);
}

// Linux bind mounts can preserve st_dev. An unreadable mount table is not
// sufficient evidence that these trees are local and free of aliases.
async function rejectBindMounts(home: string) {
  if (process.platform !== 'linux') return;
  const roots = [join(home, 'sessions'), join(home, recovery)];
  const table = await readFile('/proc/self/mountinfo', 'utf8');
  check(table.length);
  for (const line of table.trimEnd().split('\n')) {
    const field = line.split(' ', 5)[4];
    check(field);
    const path = field.replace(/\\([0-7]{3})/g, (_, digits: string) => String.fromCharCode(Number.parseInt(digits, 8)));
    for (const root of roots) check(path !== root && !path.startsWith(root + '/'));
  }
}

async function scope(home: string, id: string) {
  check(process.platform === 'darwin' || process.platform === 'linux');
  check(sessionId.test(id) && resolve(home) === home && dirname(home) !== home);
  const device = (await lstat(home, { bigint: true })).dev;
  const homeKey = await directory(home, device);
  await rejectBindMounts(home);
  const sessions = join(home, 'sessions');
  const sessionsKey = await directory(sessions, device);
  return { home, id, device, homeKey, sessions, sessionsKey };
}

type Scope = Awaited<ReturnType<typeof scope>>;

// A second project, a dangling symlink or an obsolete flat file with this ID
// makes ownership ambiguous. Never pick a winner based on enumeration order.
async function projects(root: Scope, expected?: string) {
  const result = new Map<string, string>();
  for (const entry of await readdir(root.sessions, { withFileTypes: true })) {
    check(!entry.isSymbolicLink());
    if (!entry.isDirectory()) continue;
    const path = join(root.sessions, entry.name);
    const key = await directory(path, root.device);
    const names = await readdir(path);
    const conflicts = names.filter(name => {
      const lower = name.toLowerCase();
      return lower === root.id || lower === root.id + '.jsonl' || lower === root.id + '.jsonl.zstd';
    });
    if (entry.name === expected) check(conflicts.length === 1 && conflicts[0] === root.id);
    else check(!conflicts.length);
    if (projectKey.test(entry.name)) result.set(entry.name, key);
  }
  if (expected !== undefined) check(result.has(expected));
  return result;
}

function fileKey(stat: BigIntStats, device: bigint) {
  check(stat.size > 0n && stat.size <= BigInt(Number.MAX_SAFE_INTEGER));
  return [identity(stat, device, false), stat.size, stat.mtimeNs].join('/');
}

// Desktop v4 puts the header in one Zstandard frame. Node can decode
// concatenated frames, so a fixed-size file prefix can expand into an entire
// conversation or end in a partial event frame. Isolate the first complete
// frame using the RFC 8878 frame and block lengths before invoking zlib.
function headerFrame(bytes: Buffer) {
  check(bytes.readUInt32LE(0) === 0xfd2fb528);
  const descriptor = bytes.readUInt8(4);
  check((descriptor & 0x18) === 0);
  const single = (descriptor & 32) !== 0;
  const sizeFlag = descriptor >>> 6;
  const dictionary = descriptor & 3;
  const sizeBytes = sizeFlag ? 2 ** sizeFlag : Number(single);
  let offset = 5 + Number(!single) + sizeBytes + (dictionary === 3 ? 4 : dictionary);
  while (offset + 3 <= bytes.length) {
    const block = bytes.readUIntLE(offset, 3);
    const kind = (block >>> 1) & 3;
    check(kind !== 3);
    // A run-length block stores just one byte, regardless of decoded length.
    offset += 3 + (kind === 1 ? 1 : block >>> 3);
    if (block & 1) {
      if (descriptor & 4) offset += 4;
      check(offset <= bytes.length);
      return bytes.subarray(0, offset);
    }
  }
  throw new Error('Missing or oversized Zstandard header frame');
}

function verifyHeader(prefix: Buffer, name: string, id: string) {
  const compressed = name.endsWith('.zstd');
  const bytes = compressed
    ? zlib.zstdDecompressSync(headerFrame(prefix), { maxOutputLength: readSize })
    : prefix;
  const end = bytes.indexOf(10);
  check(end > 0 && (!compressed || end === bytes.length - 1));
  const header = JSON.parse(bytes.toString('utf8', 0, end));
  check(header?.type === 'session' && header.version === 4 && header.id === id);
}

async function readLog(path: string, root: Scope, size?: number) {
  const key = fileKey(await lstat(path, { bigint: true }), root.device);
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await handle.stat({ bigint: true });
    check(fileKey(before, root.device) === key && (size === undefined || Number(before.size) === size));
    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(readSize);
    let remaining = Number(before.size);
    while (remaining > 0) {
      const wanted = Math.min(remaining, buffer.length);
      const { bytesRead } = await handle.read(buffer, 0, wanted, null);
      check(bytesRead === wanted);
      const bytes = buffer.subarray(0, bytesRead);
      if (remaining === Number(before.size)) verifyHeader(bytes, basename(path), root.id);
      hash.update(bytes);
      remaining -= bytesRead;
    }
    const after = await handle.stat({ bigint: true });
    check(fileKey(after, root.device) === key && after.ctimeNs === before.ctimeNs);
    return { key, content: hash.digest('hex') };
  } finally { await handle.close(); }
}

// Perform the final metadata checks and rename in one JS turn, while the
// caller still holds the native write lease. No path is followed as a link.
function layout(root: Scope, path: string, requireLock: boolean) {
  check(realpathSync.native(path) === path);
  const dir = identity(lstatSync(path, { bigint: true }), root.device, true);
  const names = readdirSync(path);
  const [name, ...others] = names.filter(n => n !== lock);
  check(name && logs.includes(name) && !others.length);
  const file = fileKey(lstatSync(join(path, name), { bigint: true }), root.device);
  const lease = names.includes(lock)
    ? identity(lstatSync(join(path, lock), { bigint: true }), root.device, false)
    : undefined;
  check(!requireLock || lease);
  return { name, dir, file, lease };
}

async function artifact(root: Scope, path: string, requireLock: boolean, size?: number) {
  const before = layout(root, path, requireLock);
  const { key, content } = await readLog(join(path, before.name), root, size);
  const after = layout(root, path, requireLock);
  check(key === before.file && key === after.file && before.dir === after.dir && before.name === after.name);
  if (requireLock) check(before.lease === after.lease);
  return { ...after, content };
}

type Artifact = Awaited<ReturnType<typeof artifact>>;

function fingerprintFor(root: Scope, name: string, project: string, log: Artifact) {
  return createHash('sha256').update(JSON.stringify([
    'dsh-bot/jsonl-v4', root.homeKey, root.sessionsKey, name, project,
    root.id, log.dir, log.name, log.file, log.content,
  ])).digest('hex');
}

async function source(home: string, id: string, snapshot: Snapshot, requireLock: boolean) {
  const root = await scope(home, id);
  const location = snapshot.location;
  check(snapshot.header.id === id && snapshot.revision != null && Number.isSafeInteger(snapshot.sizeBytes));
  check(location && typeof location === 'object' && 'kind' in location && location.kind === 'jsonl');
  check('path' in location && typeof location.path === 'string');
  const path = dirname(location.path);
  const name = basename(dirname(path));
  const filename = basename(location.path);
  check(projectKey.test(name) && logs.includes(filename) && location.path === join(root.sessions, name, id, filename));
  const project = (await projects(root, name)).get(name);
  check(project);
  const log = await artifact(root, path, requireLock, snapshot.sizeBytes);
  check(filename === log.name);
  return { root, path, project, log, fingerprint: fingerprintFor(root, name, project, log) };
}

export async function inspectSessionFile(home: string, id: string, snapshot: Snapshot): Promise<string> {
  return guarded(async () => (await source(home, id, snapshot, false)).fingerprint);
}

/** Only call under sessionPersistence.open(id, 'write') after rechecking logical ownership. */
export async function moveSessionFile(home: string, id: string, snapshot: Snapshot, fingerprint: string): Promise<void> {
  return guarded(async () => {
    const item = await source(home, id, snapshot, true);
    check(item.fingerprint === fingerprint);
    const { root, path, log } = item;
    const name = basename(dirname(path));
    // Hashing a large log can take time. Recheck uniqueness before reserving
    // the destination, while the source is still untouched.
    await rejectBindMounts(home);
    check((await projects(root, name)).get(name) === item.project);
    const parent = join(home, recovery);
    try { await mkdir(parent, { mode: 0o700 }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    const parentKey = await directory(parent, root.device, true);
    const reservation = join(parent, fingerprint);
    // Exclusive mkdir owns the destination namespace. Never adopt a previous
    // reservation, even an empty one left by a failed or interrupted move.
    await mkdir(reservation, { mode: 0o700 });
    const destinationKey = await directory(reservation, root.device, true);
    const final = layout(root, path, true);
    check(final.name === log.name && final.file === log.file && final.dir === log.dir && final.lease === log.lease);
    for (const [dir, key] of [
      [home, root.homeKey], [root.sessions, root.sessionsKey], [dirname(path), item.project],
      [parent, parentKey], [reservation, destinationKey],
    ] as const) {
      check(realpathSync.native(dir) === dir && identity(lstatSync(dir, { bigint: true }), root.device, true) === key);
    }
    check(readdirSync(reservation).length === 0);
    renameSync(path, join(reservation, id));
    check(await wasSessionMoved(home, id, fingerprint));
  });
}

/** A missing source alone is never proof of a successful move. */
export async function wasSessionMoved(home: string, id: string, fingerprint: string): Promise<boolean> {
  try {
    check(digest.test(fingerprint));
    const root = await scope(home, id);
    const parent = join(home, recovery);
    const reservation = join(parent, fingerprint);
    await directory(parent, root.device, true);
    await directory(reservation, root.device, true);
    const names = await readdir(reservation);
    check(names.length === 1 && names[0] === id);
    const log = await artifact(root, join(reservation, id), true);
    // The original project directory remains in place. Rebind its identity
    // without trusting or storing an extra manifest of user paths.
    for (const [name, key] of await projects(root)) {
      if (fingerprintFor(root, name, key, log) === fingerprint) return true;
    }
  } catch { return false; }
  return false;
}
