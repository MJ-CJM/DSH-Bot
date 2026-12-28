import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { resolve, join, parse, sep } from 'node:path';
import { constants, existsSync, lstatSync, readFileSync, realpathSync, type Stats } from 'node:fs';
import { mkdir, open, lstat, type FileHandle } from 'node:fs/promises';
import { z } from 'zod';

const recordSchema = z.strictObject({ token: z.uuid(), pid: z.number().int().positive(), host: z.string(), createdAt: z.number() });
export async function ensureLeaseDirectory(path: string): Promise<string> {
  const absolute = resolve(path);
  let part = parse(absolute).root;
  for (const name of absolute.slice(part.length).split(sep).filter(Boolean)) {
    part = join(part, name);
    try { await mkdir(part, { mode: 0o700 }); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
    const stat = await lstat(part);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Memory owner path must not contain symlinks');
  }
  return absolute;
}
async function readExisting(path: string, label: string) {
  let stat: Stats;
  try { stat = await lstat(path); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  if (stat.isSymbolicLink()) throw new Error(`Invalid ${label} symlink`);
  if (!stat.isFile()) throw new Error(`Invalid ${label} file`);
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try { return await file.readFile('utf8'); } finally { await file.close(); }
}
function requireDeadOwner(pid: number) {
  try { process.kill(pid, 0); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return;
  }
  throw new Error('Memory owner is alive or cannot be verified');
}
/** Immutable successor chain: competing stale-owner recoveries create the same next path.
 * Never unlink a lock. An existing successor already fences the predecessor in assertOwner.
 * Only an unreleased local writer at the end of the chain needs a PID check.
 */
export async function acquireMemoryOwner(directory: string) {
  const root = await ensureLeaseDirectory(directory);
  let path = join(root, 'owner.json');
  let pendingPid: number | undefined;
  const seen = new Set<string>();
  const record = recordSchema.parse({ token: randomUUID(), pid: process.pid, host: hostname(), createdAt: Date.now() });
  for (let attempts = 0; attempts < 10000; attempts++) {
    const raw = await readExisting(path, 'owner');
    if (raw !== undefined) {
      const previous = recordSchema.parse(JSON.parse(raw));
      if (seen.has(previous.token)) throw new Error('Memory owner chain cycle');
      seen.add(previous.token);
      const receipt = await readExisting(join(root, `released-${previous.token}`), 'owner release');
      const released = receipt === previous.token;
      // A renamed machine still needs an exact release receipt, even for a historical record.
      if (!released && previous.host !== record.host) throw new Error('Memory writer identity unknown');
      pendingPid = released ? undefined : previous.pid;
      path = join(root, `after-${previous.token}.json`);
      continue;
    }
    if (pendingPid !== undefined) requireDeadOwner(pendingPid);
    let handle: FileHandle;
    try {
      handle = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue;
      throw error;
    }
    try { await handle.writeFile(JSON.stringify(record)); await handle.sync(); } finally { await handle.close(); }
    let released = false;
    let closing: Promise<void> | undefined;
    const releasePath = join(root, `released-${record.token}`);
    const nextPath = join(root, `after-${record.token}.json`);
    const assertOwner = () => {
      if (released || realpathSync(root) !== root || existsSync(releasePath) || existsSync(nextPath) || lstatSync(path).isSymbolicLink() ||
        recordSchema.parse(JSON.parse(readFileSync(path, 'utf8'))).token !== record.token) throw new Error('Memory owner lease lost');
    };
    return { token: record.token, assertOwner, close() { closing ??= (async () => {
      assertOwner();
      const file = await open(releasePath, 'wx', 0o600);
      try { await file.writeFile(record.token); await file.sync(); } finally { await file.close(); }
      released = true;
    })(); return closing; } };
  }
  throw new Error('Memory owner chain limit reached');
}
