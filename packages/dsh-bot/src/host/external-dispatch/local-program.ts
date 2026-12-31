import { createHash } from 'node:crypto';
import { createReadStream, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { OperationError } from '../common/operations.js';

// Direct local CLIs use the public subprocess service. Official extensions have a separate integrity matrix.
const directHosts = {
  '0.3.0-rc.2': undefined,
  '0.3.0-rc.3': undefined,
  '0.3.0-rc.4': '0.3.0-rc.3',
  '0.3.0-rc.5': '0.3.0-rc.4',
  '0.4.0-rc.1': '0.3.0-rc.5',
  '0.4.0-rc.2': '0.4.0-rc.1',
} as const;
export const directEngineHost = (host?: string): host is keyof typeof directHosts =>
  host !== undefined && Object.hasOwn(directHosts, host);
export const previousEngineHost = (host?: string) => directEngineHost(host) ? directHosts[host] : undefined;

// SHA-256 of the actual Apple Silicon binary inside the integrity-checked npm release.
// The npm entry point is only a hint. Never evaluate it or use its choice of node.
const versions = new Map([
  ['f30a99714dc984876864239ef60563949b1e21421a7c9180422f51fd39186bc6', '0.172.0'],
  ['b973d440acac501fd2594a43e7ca9ce41e0a65b9dfb28d0d7a7837c99e1261e3', '0.153.4'],
]);
export const codexVersions = [...versions.values()];
function identity(file: string) {
  const stat = statSync(file, { bigint: true });
  if (!stat.isFile() || (stat.mode & 0o022n) || !(stat.mode & 0o111n) ||
      (stat.uid !== 0n && stat.uid !== BigInt(process.getuid?.() ?? -1)))
    throw new OperationError('codex-unsupported');
  return [stat.dev, stat.ino, stat.size, stat.ctimeNs, stat.mtimeNs].join(':');
}
function target(path: string) {
  if (process.platform !== 'darwin' || process.arch !== 'arm64' || !isAbsolute(path))
    throw new OperationError('codex-unsupported');
  let real: string;
  try { real = realpathSync(path); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new OperationError('codex-not-installed');
    throw error;
  }
  if (!real.endsWith('/@openai/codex/bin/codex.js')) return real;
  const root = dirname(dirname(real));
  for (const folder of [join(root, 'node_modules/@openai'), dirname(root)]) {
    const binary = join(folder, 'codex-darwin-arm64/vendor/aarch64-apple-darwin/bin/codex');
    try { return realpathSync(binary); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  throw new OperationError('codex-not-installed');
}
export function resolveProgramTarget(path: string) {
  return target(path);
}
export interface LocalProgram { file: string; version: string; stamp: string; valid(): boolean }
export async function verifyProgram(path: string, releases: ReadonlyMap<string,string> = versions): Promise<LocalProgram> {
  const file = target(path);
  const stamp = identity(file);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  const version = releases.get(hash.digest('hex'));
  if (!version) throw new OperationError('codex-unsupported');
  const valid = () => {
    try { return target(path) === file && identity(file) === stamp; } catch { return false; }
  };
  if (!valid()) throw new OperationError('conflict');
  return { file, version, stamp, valid };
}
