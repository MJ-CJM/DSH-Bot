import {
  constants,
  openSync,
  closeSync,
  fstatSync,
  readFileSync,
  lstatSync,
  renameSync,
  writeFileSync,
  unlinkSync,
  linkSync,
} from 'node:fs';
import { isAbsolute, join, resolve, relative, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { isManagedWorkspacePathSync } from '../home.js';
import { assignmentWorkspace } from '../supergroup/workspace-files.js';
import { hasCredential } from '../../shared/secrets.js';
import { fileName } from '../../shared/computer.js';
import { assertAllowed, type Rule } from './contract.js';
import { digest } from '../common/operations.js';

export function projectRoot(defaultCwd: string | undefined, directory: string) {
  assertAllowed(defaultCwd && !isAbsolute(directory) && !directory.includes('\0'));
  const base = assignmentWorkspace(defaultCwd);
  const selected = resolve(base.root, directory);
  const rel = relative(base.root, selected);
  assertAllowed(!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`));
  assertAllowed(!isManagedWorkspacePathSync(selected));
  return assignmentWorkspace(selected);
}
function target(rule: Rule, name: string) {
  const pinned = rule.root;
  assertAllowed(pinned);
  const live = assignmentWorkspace(pinned.root);
  assertAllowed(live.device === pinned.device && live.inode === pinned.inode);
  // One direct child of the separately authorized directory. No executable,
  // dotfile, nested path, or implicit access to the project parent.
  assertAllowed(
    /\.(?:md|txt|csv|tsv|json|xml|ya?ml|ts|js|tsx|jsx|py|java|go|rs|css|html)$/i.test(fileName.parse(name))
  );
  return join(pinned.root, name);
}
/** An approval is bound to the directory and exact target observed when it
 * was requested. Never open a file while permission to read it is pending. */
export function fileIdentity(rule: Rule, name: string, create: boolean) {
  const path = target(rule, name);
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (create) {
    assertAllowed(!info);
    return digest([name, 'absent']);
  }
  assertAllowed(info);
  assertAllowed(info.isFile() && info.nlink === 1 && info.size <= 64000 && !(info.mode & 0o111));
  return digest([name, info.dev, info.ino, info.ctimeMs, info.mtimeMs, info.size]);
}
export function snapshot(rule: Rule, name: string, create = false) {
  const path = target(rule, name);
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (create) {
    assertAllowed(!stat);
    return { path, hash: 'absent', text: undefined };
  }
  assertAllowed(stat);
  assertAllowed(
    stat.isFile() && stat.nlink === 1 && stat.size <= 64000 && !(stat.mode & 0o111) && rule.policy.modes.read !== 'deny'
  );
  const fd = openSync(path, constants.O_NOFOLLOW | constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const current = fstatSync(fd);
    assertAllowed(current.dev === stat.dev && current.ino === stat.ino && current.isFile() && current.nlink === 1);
    const bytes = readFileSync(fd);
    assertAllowed(bytes.length <= 64000 && target(rule, name) === path);
    const text = new TextDecoder('utf8', { fatal: true }).decode(bytes);
    assertAllowed(!text.includes('\0') && !hasCredential(text));
    return { path, hash: digest([stat.dev, stat.ino, stat.mtimeMs, text]), text };
  } finally {
    closeSync(fd);
  }
}
export function writeResult(rule: Rule, name: string, base: string, text: string, check: () => void) {
  assertAllowed(!hasCredential(text) && text.length > 0 && Buffer.byteLength(text) <= 64000);
  const path = target(rule, name);
  assertAllowed(rule.root);
  const temp = join(rule.root.root, `.dsh-bot-${randomUUID()}`);
  check();
  writeFileSync(temp, text, { flag: 'wx', mode: 0o600, flush: true });
  let clean = true;
  try {
    assertAllowed(snapshot(rule, name, base === 'absent').hash === base);
    check();
    if (base === 'absent') {
      linkSync(temp, path);
      unlinkSync(temp);
    } else renameSync(temp, path);
    clean = false;
    const received = readFileSync(path, 'utf8');
    assertAllowed(target(rule, name) === path && received === text);
    return digest([name, text]);
  } finally {
    if (clean)
      try {
        unlinkSync(temp);
      } catch {
        /* never delete the requested output */
      }
  }
}
