import { execFile } from 'node:child_process';
import { lstat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { promisify } from 'node:util';
import { Serial } from './common/operations.js';

const exec = promisify(execFile);
const queries = new Serial();
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Foundation returns the persistent volume UUID for the supplied URL, even
// when the macOS Data volume is reached through a firmlink under /Users.
const readVolume = `
ObjC.import("Foundation");
function run(args) {
  const [path, device] = args;
  const attrs = $.NSFileManager.defaultManager.attributesOfFileSystemForPathError(path, null);
  if (String(attrs.objectForKey($.NSFileSystemNumber).unsignedLongLongValue) !== device) return "";
  const url = $.NSURL.fileURLWithPath(path);
  const persistent = Ref(), uuid = Ref();
  if (!url.getResourceValueForKeyError(persistent, $.NSURLVolumeSupportsPersistentIDsKey, null)
      || !ObjC.unwrap(persistent[0])) return "";
  if (!url.getResourceValueForKeyError(uuid, $.NSURLVolumeUUIDStringKey, null)) return "";
  return ObjC.unwrap(uuid[0]);
}`;

/** Optional evidence for owned directories. Filesystems without persistent IDs
 * and Hosts unable to run the system Foundation query retain the legacy guard. */
export async function homeVolumeUuid(path: string, dev: bigint): Promise<string | undefined> {
  if (process.platform !== 'darwin' || !isAbsolute(path)) return undefined;
  return queries.run(async () => {
    try {
      const before = await lstat(path, { bigint: true });
      if (!before.isDirectory() || before.dev !== dev) return undefined;
      const { stdout } = await exec('/usr/bin/osascript', ['-l', 'JavaScript', '-e', readVolume, path, String(dev)], {
        timeout: 2_000, maxBuffer: 4096, env: { PATH: '/usr/bin:/bin' },
      });
      const uuid = stdout.trim().toLowerCase();
      if (!uuidPattern.test(uuid) || uuid === '00000000-0000-0000-0000-000000000000') return undefined;
      const after = await lstat(path, { bigint: true });
      return after.isDirectory() && after.dev === dev && after.ino === before.ino ? uuid : undefined;
    } catch {
      return undefined;
    }
  });
}
