import { randomBytes } from 'node:crypto';
import { chmod, link, lstat, mkdir, mkdtemp, readFile, readdir, rename, symlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { constants, zstdCompressSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { inspectSessionFile, moveSessionFile, wasSessionMoved } from '../src/host/registry/native-session-files.js';

const isolatedHome = fileURLToPath(new URL('../../../.dsh-dev/', import.meta.url));
const uuid = '22222222-3333-4444-8555-666666666666';
const unsafe = 'Unsupported, unsafe or changed native session';

async function fixture(id = 'session-' + uuid, compressed = false, text = 'private') {
  await mkdir(isolatedHome, { recursive: true });
  const home = await mkdtemp(join(isolatedHome, 'native-session-'));
  const project = join(home, 'sessions', '--test--');
  const dir = join(project, id);
  const name = compressed ? 'session.v4.jsonl.zstd' : 'session.v4.jsonl';
  const path = join(dir, name);
  const lock = join(dir, 'session.lock');
  const recovery = join(home, 'dsh-bot-session-recovery');
  const header = { type: 'session', version: 4, id, cwd: '/test', createdAt: 123, isSeeded: false, delegationDepth: 0 };
  const frames = [Buffer.from(JSON.stringify(header) + '\n'), Buffer.from(JSON.stringify({ type: 'event', text }) + '\n')];
  const bytes = Buffer.concat(compressed ? frames.map(frame =>
    zstdCompressSync(frame, { params: { [constants.ZSTD_c_checksumFlag]: 1 } })) : frames);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeFile(path, bytes, { mode: 0o600 });
  await writeFile(lock, '', { mode: 0o644 });
  const snapshot = { header, sizeBytes: bytes.length, location: { kind: 'jsonl', path }, revision: 'opaque' };
  const inspect = () => inspectSessionFile(home, id, snapshot);
  const move = (key: string) => moveSessionFile(home, id, snapshot, key);
  const moved = (key: string) => wasSessionMoved(home, id, key);
  return { home, id, dir, project, path, name, lock, recovery, bytes, snapshot, inspect, move, moved };
}

describe.skipIf(process.platform !== 'darwin' && process.platform !== 'linux')('native JSONL session removal', () => {
  it('moves an exact group-root UUID without touching a similarly named sibling', async () => {
    const f = await fixture('group-root-' + uuid, true);
    const sibling = join(f.project, 'session-' + uuid);
    await mkdir(sibling);
    await writeFile(join(sibling, 'untouched'), 'same uuid');
    const fp = await f.inspect();
    await f.move(fp);
    expect(await f.moved(fp)).toBe(true);
    expect(await readFile(join(sibling, 'untouched'), 'utf8')).toBe('same uuid');
    const invalid = await fixture('group-root-session-' + uuid);
    await expect(invalid.inspect()).rejects.toThrow(unsafe);
  });
  it.each([false, true])('moves exactly the reviewed directory with its POSIX lease (zstd=%s)', async compressed => {
    const f = await fixture(compressed ? uuid : 'session-' + uuid, compressed);
    const key = await f.inspect();
    const dest = join(f.recovery, key, f.id);
    const original = await lstat(f.dir, { bigint: true });
    const sibling = join(f.project, 'unrelated');
    await mkdir(sibling);
    await writeFile(join(sibling, 'keep'), 'mine');
    expect(key).toMatch(/^[a-f0-9]{64}$/);
    expect(await f.moved(key)).toBe(false);
    await writeFile(f.lock, 'updated lease');
    expect(await f.inspect()).toBe(key);
    await f.move(key);
    await expect(lstat(f.dir)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(join(sibling, 'keep'), 'utf8')).toBe('mine');
    expect((await lstat(dest, { bigint: true })).ino).toBe(original.ino);
    expect(await readFile(join(dest, f.name))).toEqual(f.bytes);
    expect(await readFile(join(dest, 'session.lock'), 'utf8')).toBe('updated lease');
    for (const path of [f.recovery, join(f.recovery, key)]) {
      expect((await lstat(path)).mode & 0o777).toBe(0o700);
    }
    expect(await f.moved(key)).toBe(true);
    expect(await f.moved('../' + key)).toBe(false);
    await mkdir(f.dir);
    expect(await f.moved(key)).toBe(false);
  });

  it('permits a new lock during native write-open but refuses a move without one', async () => {
    const f = await fixture();
    const saved = join(f.home, 'saved');
    await rename(f.lock, saved);
    const key = await f.inspect();
    await expect(f.move(key)).rejects.toThrow(unsafe);
    await writeFile(f.lock, '', { mode: 0o644 });
    expect(await f.inspect()).toBe(key);
    await f.move(key);
    expect(await f.moved(key)).toBe(true);
  });

  it.each(['large plaintext', 'large artifact'])('isolates the header from a second Zstandard frame with %s', async size => {
    const text = size === 'large plaintext' ? 'a'.repeat(190_000) : randomBytes(150_000).toString('base64');
    const f = await fixture(uuid, true, text);
    expect(text.length).toBeGreaterThan(65_536);
    expect(f.bytes.length > 65_536).toBe(size === 'large artifact');
    const key = await f.inspect();
    await f.move(key);
    expect(await f.moved(key)).toBe(true);
    const path = join(f.recovery, key, f.id, f.name);
    expect((await readFile(path)).equals(f.bytes)).toBe(true);
    const edited = Buffer.from(f.bytes);
    edited.writeUInt8(edited.readUInt8(edited.length - 1) ^ 1, edited.length - 1);
    await writeFile(path, edited);
    expect(await f.moved(key)).toBe(false);
  });

  it('does not read through a truncated or corrupt Zstandard header', async () => {
    const f = await fixture(uuid, true);
    for (const data of [f.bytes.subarray(0, 15), Buffer.alloc(50)]) {
      await writeFile(f.path, data);
      await expect(inspectSessionFile(f.home, f.id, { ...f.snapshot, sizeBytes: data.length })).rejects.toThrow(unsafe);
    }
  });

  it('requires a current explicit JSONL snapshot with exact path, header and physical size', async () => {
    const f = await fixture();
    const { path, id, home, snapshot } = f;
    for (const location of [
      undefined, { kind: 'sqlite', path }, { path }, { kind: 'jsonl' },
      { kind: 'jsonl', path: f.dir + '/../' + id + '/' + f.name },
      { kind: 'jsonl', path: path + '.zstd' }, { kind: 'jsonl', path: join(home, 'elsewhere', id, f.name) },
    ]) {
      await expect(inspectSessionFile(home, id, { ...snapshot, location })).rejects.toThrow(unsafe);
    }
    for (const patch of [{ header: { id: uuid } }, { sizeBytes: undefined }, { sizeBytes: 1 }, { revision: null }]) {
      await expect(inspectSessionFile(home, id, { ...snapshot, ...patch })).rejects.toThrow(unsafe);
    }
    await expect(inspectSessionFile(home, '../' + id, snapshot)).rejects.toThrow(unsafe);
    await expect(inspectSessionFile(home + '/.', id, snapshot)).rejects.toThrow(unsafe);
    expect(await readFile(path)).toEqual(f.bytes);
  });

  it('rejects a mismatched physical header and never reports parser details', async () => {
    const f = await fixture();
    for (const data of [
      f.bytes.toString().replace(f.id, f.id.replace('2222', '7777')),
      f.bytes.toString().replace('"version":4', '"version":3'),
      'private input is not JSON\n',
    ]) {
      await writeFile(f.path, data);
      await expect(inspectSessionFile(f.home, f.id, { ...f.snapshot, sizeBytes: Buffer.byteLength(data) }))
        .rejects.toEqual(new Error(unsafe));
    }
  });

  it.each(['session.v3.jsonl', 'session.v4.jsonl.zstd', 'notes', '.extra'])('leaves mixed session directory containing %s alone', async name => {
    const f = await fixture();
    const key = await f.inspect();
    await writeFile(join(f.dir, name), 'keep');
    await expect(f.move(key)).rejects.toThrow(unsafe);
    expect(await readFile(join(f.dir, name), 'utf8')).toBe('keep');
    expect(await readFile(f.path)).toEqual(f.bytes);
  });

  it('rejects a duplicate ID, including a legacy flat artifact in another project', async () => {
    const f = await fixture();
    const key = await f.inspect();
    const sibling = join(f.home, 'sessions', '_no-cwd');
    const duplicate = join(sibling, f.id);
    await mkdir(duplicate, { recursive: true });
    await expect(f.move(key)).rejects.toThrow(unsafe);
    await rename(duplicate, join(sibling, 'other'));
    await writeFile(duplicate + '.jsonl.zstd', 'keep');
    await expect(f.move(key)).rejects.toThrow(unsafe);
    expect(await readFile(f.path)).toEqual(f.bytes);
  });

  it.each(['path', 'lock', 'dir', 'project'] as const)('refuses symlink substitution at %s', async field => {
    const f = await fixture();
    const key = await f.inspect();
    const original = join(f.home, 'original');
    await rename(f[field], original);
    await symlink(original, f[field]);
    await expect(f.move(key)).rejects.toThrow(unsafe);
    expect(await readFile(f.path)).toEqual(f.bytes);
  });

  it.each(['path', 'lock'] as const)('rejects hard links to %s', async field => {
    const f = await fixture();
    const key = await f.inspect();
    await link(f[field], join(f.home, 'alias'));
    await expect(f.move(key)).rejects.toThrow(unsafe);
    expect(await readFile(f.path)).toEqual(f.bytes);
  });

  it('refuses equal-sized edits and byte-identical replacement files and directories', async () => {
    const f = await fixture();
    const timestamp = 1_700_000_000;
    await utimes(f.path, timestamp, timestamp);
    const key = await f.inspect();
    await writeFile(f.path, f.bytes.toString().replace('private', 'changed'));
    await utimes(f.path, timestamp, timestamp);
    await expect(f.move(key)).rejects.toThrow(unsafe);
    await rename(f.path, join(f.home, 'edited'));
    await writeFile(f.path, f.bytes, { mode: 0o600 });
    await utimes(f.path, timestamp, timestamp);
    await expect(f.move(key)).rejects.toThrow(unsafe);
    const next = await f.inspect();
    const old = join(f.home, 'old');
    await rename(f.dir, old);
    await mkdir(f.dir, { mode: 0o700 });
    for (const name of [f.name, 'session.lock']) await rename(join(old, name), join(f.dir, name));
    await expect(f.move(next)).rejects.toThrow(unsafe);
    expect(await readFile(f.path)).toEqual(f.bytes);
  });

  it('never reuses a reservation, follows a recovery link or adopts an insecure parent', async () => {
    const f = await fixture();
    const key = await f.inspect();
    const outside = join(f.home, 'outside');
    await mkdir(outside, { mode: 0o700 });
    await symlink(outside, f.recovery);
    await expect(f.move(key)).rejects.toThrow(unsafe);
    expect(await readdir(outside)).toEqual([]);
    await rename(f.recovery, join(f.home, 'link'));
    await mkdir(f.recovery);
    await chmod(f.recovery, 0o755);
    await expect(f.move(key)).rejects.toThrow(unsafe);
    await chmod(f.recovery, 0o700);
    const reservation = join(f.recovery, key);
    await mkdir(reservation, { mode: 0o700 });
    await expect(f.move(key)).rejects.toThrow(unsafe);
    expect(await readdir(reservation)).toEqual([]);
    expect(await readFile(f.path)).toEqual(f.bytes);
    expect(await f.moved(key)).toBe(false);
  });

  it('does not infer success from missing source, replaced target, altered content or recreated project', async () => {
    const f = await fixture();
    const key = await f.inspect();
    await f.move(key);
    expect(await f.moved(key)).toBe(true);
    const old = join(f.home, 'old');
    await rename(f.project, old);
    await mkdir(f.project);
    expect(await f.moved(key)).toBe(false);
    await rename(f.project, join(f.home, 'other'));
    await rename(old, f.project);
    expect(await f.moved(key)).toBe(true);
    const path = join(f.recovery, key, f.id, f.name);
    await rename(path, old);
    expect(await f.moved(key)).toBe(false);
    await writeFile(path, f.bytes, { mode: 0o600 });
    expect(await f.moved(key)).toBe(false);
    await rename(path, join(f.home, 'copy'));
    await rename(old, path);
    expect(await f.moved(key)).toBe(true);
    await writeFile(path, f.bytes.toString().replace('private', 'changed'));
    expect(await f.moved(key)).toBe(false);
  });
});
