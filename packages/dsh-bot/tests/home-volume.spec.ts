import { execFileSync } from 'node:child_process';
import { lstat, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { homeVolumeUuid } from '../src/host/home-volume.js';

const workspace = fileURLToPath(new URL('../../../', import.meta.url));

it('only considers existing absolute directories on the observed device', async () => {
  const dev = (await lstat(workspace, { bigint: true })).dev;
  await expect(homeVolumeUuid('.', dev)).resolves.toBeUndefined();
  await expect(homeVolumeUuid(join(workspace, 'package.json'), dev)).resolves.toBeUndefined();
  await expect(homeVolumeUuid(workspace, dev + 1n)).resolves.toBeUndefined();
  if (process.platform !== 'darwin') await expect(homeVolumeUuid(workspace, dev)).resolves.toBeUndefined();
});

it.skipIf(process.platform !== 'darwin')('detects the APFS volume UUID across directory names and rejects a symlink', async (context) => {
  const scratch = join(workspace, '.dsh-dev');
  await mkdir(scratch, { recursive: true });
  const device = execFileSync('/usr/bin/stat', ['-f', '%Sd', scratch], { encoding: 'utf8' }).trim();
  if (!/^disk\d+(?:s\d+)*$/.test(device)) return context.skip();
  const info = execFileSync('/usr/sbin/diskutil', ['info', '-plist', device], { encoding: 'utf8' });
  if (!/<key>FilesystemType<\/key>\s*<string>apfs<\/string>/.test(info)) return context.skip();
  const expected = /<key>VolumeUUID<\/key>\s*<string>([a-fA-F0-9-]+)<\/string>/.exec(info)?.[1]?.toLowerCase();
  expect(expected).toMatch(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/);
  const parent = await mkdtemp(join(scratch, 'home-volume-'));
  try {
    const child = join(parent, '目录 "quoted"');
    await mkdir(child);
    const dev = (await lstat(parent, { bigint: true })).dev;
    const uuid = await homeVolumeUuid(parent, dev);
    expect(uuid).toBe(expected);
    await expect(homeVolumeUuid(child, dev)).resolves.toBe(uuid);
    await symlink(child, join(parent, 'alias'), 'dir');
    await expect(homeVolumeUuid(join(parent, 'alias'), dev)).resolves.toBeUndefined();
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});
