import { createHash } from 'node:crypto';
import { createReadStream, realpathSync, statSync } from 'node:fs';
import { chmod, copyFile, mkdir, open, readdir } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { acpCatalog, matchesCatalog } from '../../shared/acp-catalog.js';
import type { AcpRecord, AcpSpec } from '../../shared/acp.js';
import { digest } from '../common/operations.js';
import type { LocalProgram } from './local-program.js';

// SHA256 over the ordered npm runtime files (not the shell launcher or node_modules).
// The tarball is SHA512 pinned by scripts/multi-engine-acp.mjs.
const qwenDigest = '8ef00c5891d078192aa229e0d7e2f940eadc13a8c4fd5254e24aa67b5af54c75';
// Official v1.63.0 arm64 executable. An identical name or ACP handshake does not certify a binary.
const gooseDigest = '7a21c5f987fa266a35b8f9f1b8a389978410e2af5278fd5e28e40bc9208cfd0f';
const nodeDigest = '266dec4dce3a6cdcf5cdc38722a00cf5ae6a12cc51068d2a227655bbb75751ec';
const unavailable = () => Error('Unsupported ACP program');

function stamp(path: string) {
  const file = realpathSync(path);
  const s = statSync(file, { bigint: true });
  if (
    !s.isFile() ||
    s.size > 536870912n ||
    s.mode & 0o022n ||
    !(s.mode & 0o111n) ||
    (s.uid !== 0n && s.uid !== BigInt(process.getuid?.() ?? -1))
  )
    throw unavailable();
  return [file, s.dev, s.ino, s.size, s.ctimeNs, s.mtimeNs].join(':');
}
async function sha(path: string) {
  const hash = createHash('sha256');
  for await (const data of createReadStream(path)) hash.update(data);
  return hash.digest();
}
async function qwenFiles(root: string, destination?: string) {
  const hash = createHash('sha256');
  const chunks = await readdir(join(root, 'chunks'));
  if (chunks.length > 1024 || chunks.some((n) => !/^[-\w.]+\.js$/.test(n))) throw unavailable();
  if (destination) await mkdir(join(destination, 'chunks'), { recursive: true });
  for (const name of ['cli-entry.js', 'cli.js', 'package.json', ...chunks.sort().map((n) => 'chunks/' + n)]) {
    const file = join(root, name);
    if (realpathSync(file) !== file || !statSync(file).isFile()) throw unavailable();
    const copy = destination ? join(destination, name) : file;
    if (destination) await copyFile(file, copy);
    hash.update(name + '\0').update(await sha(copy));
  }
  if (hash.digest('hex') !== qwenDigest) throw unavailable();
}
export type AcpProgram = LocalProgram & {
  verifiedProduct?: 'qwen' | 'goose';
  fingerprint: string;
  stage(home: string): Promise<{ argv: string[]; env: NodeJS.ProcessEnv }>;
};
export async function verifyAcpProgram(spec: AcpSpec, nodePath?: string): Promise<AcpProgram> {
  if (spec.template === 'antigravity' || !matchesCatalog(spec) || /^agy$/i.test(basename(spec.path))) throw unavailable();
  const qwen = spec.template === 'qwen';
  if (process.platform !== 'darwin' || process.arch !== 'arm64' || (qwen && (!nodePath || spec.args.length)))
    throw unavailable();
  const entry = realpathSync(spec.path);
  const launchPath = qwen ? nodePath : entry;
  if (!launchPath) throw unavailable();
  const file = realpathSync(launchPath);
  if (
    !qwen &&
    /^(?:sh|bash|dash|zsh|fish|env|node|npm|npx|deno|bun|python[\d.]*|ruby|perl|codex|claude|opencode|agy|qwen)$/i.test(
      basename(file),
    )
  )
    throw unavailable();
  const identity = () => digest([stamp(spec.path), stamp(launchPath)]);
  const before = identity();
  const header = Buffer.alloc(16);
  const handle = await open(file, 'r');
  try {
    await handle.read(header, 0, 16, 0);
  } finally {
    await handle.close();
  }
  // Only standalone arm64 Mach-O executables. Never execute an npm shim or shebang.
  if (
    header.readUInt32LE() !== 0xfeedfacf ||
    header.readUInt32LE(4) !== 0x0100000c ||
    header.readUInt32LE(12) !== 2
  )
    throw unavailable();
  const binary = (await sha(file)).toString('hex');
  if (qwen) {
    if (!entry.endsWith('/cli-entry.js') || binary !== nodeDigest) throw unavailable();
    await qwenFiles(dirname(entry));
  }
  const valid = () => {
    try {
      return identity() === before;
    } catch {
      return false;
    }
  };
  if (!valid()) throw unavailable();
  const goose = !qwen && binary === gooseDigest && matchesCatalog({ template: 'goose', args: spec.args });
  const fingerprint = digest([spec.template, spec.args, binary, before, qwen ? qwenDigest : null]);
  return {
    file,
    stamp: before,
    verifiedProduct: qwen ? 'qwen' : goose ? 'goose' : undefined,
    version: qwen ? '0.29.8' : goose ? '1.63.0' : binary.slice(0, 12),
    fingerprint,
    valid,
    async stage(home) {
      if (/["\\\p{Cc}]/u.test(home) || !valid()) throw unavailable();
      // Pin a private copy before spawn. No unverified path from the UI reaches exec.
      const executable = join(home, 'program');
      const cwd = join(home, 'chat');
      await mkdir(cwd);
      await copyFile(file, executable);
      await chmod(executable, 0o500);
      if ((await sha(executable)).toString('hex') !== binary || !valid()) throw unavailable();
      if (qwen) await qwenFiles(dirname(entry), join(home, 'package'));
      // Do not reuse the OpenCode login sandbox. No network (including loopback),
      // fork, daemon, inherited profile, project, terminal or MCP service.
      const literal = JSON.stringify;
      const profile =
        '(version 1)(deny default)(allow file-read*)(deny file-read-data (regex #"^/"))' +
        '(allow file-map-executable)(allow sysctl-read)(allow file-read-data (literal "/") (subpath "/System") (subpath "/usr/lib") (subpath ' +
        literal(home) +
        '))' +
        '(allow file-write* (subpath ' +
        literal(cwd) +
        ')(literal "/dev/null"))(allow process-exec (literal ' +
        literal(executable) +
        '))';
      return {
        argv: [
          '/usr/bin/sandbox-exec',
          '-p',
          profile,
          executable,
          ...(qwen ? [join(home, 'package/cli.js'), ...acpCatalog.qwen.args] : spec.args),
        ],
        env: {
          HOME: cwd,
          TMPDIR: cwd,
          PATH: join(home, 'empty'),
          XDG_CONFIG_HOME: cwd,
          ...(qwen ? { QWEN_CODE_NO_RELAUNCH: '1' } : {}),
        },
      };
    },
  };
}
export type AcpBinding = {
  live?: import('./acp-profile.js').LiveProfile;
  record: AcpRecord;
  program: AcpProgram;
  probe?: boolean;
  report?(model?: string): void;
};
