import { execFile } from 'node:child_process';
import { lstat, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { ensure } from './protocol.js';

const exec = promisify(execFile);
export const safeEnv = () =>
  Object.fromEntries(
    ['PATH', 'HOME', 'TMPDIR', 'USER', 'LANG', 'SystemRoot', 'ELECTRON_RUN_AS_NODE'].flatMap((k) => {
      const value = process.env[k];
      return value ? [[k, value]] : [];
    })
  );
export async function probeDocker(docker: string) {
  ensure(process.platform === 'darwin' || process.platform === 'linux', 'platform');
  ensure(!process.env.DOCKER_HOST && !process.env.DOCKER_CONTEXT && !process.env.DOCKER_CONFIG, 'remote-engine');
  const query = async (args: string[]) =>
    (await exec(docker, args, { env: safeEnv(), timeout: 12000, maxBuffer: 16384 })).stdout.trim();
  const host = await query(['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}']);
  ensure(host.startsWith('unix:///'), 'remote-engine');
  const path = await realpath(host.slice(7));
  const known = [
    '/var/run/docker.sock',
    '/run/docker.sock',
    join(homedir(), '.docker/run/docker.sock'),
    `/run/user/${process.getuid?.()}/docker.sock`,
  ];
  const candidates = await Promise.all(known.map((f) => realpath(f).catch(() => undefined)));
  const info = await stat(path);
  ensure(
    candidates.includes(path) && info.isSocket() && (info.uid === process.getuid?.() || info.uid === 0),
    'remote-engine'
  );
  const endpoint = `unix://${path}`;
  const [engine, os, arch] = (
    await query(['--host', endpoint, 'info', '--format', '{{.ID}} {{.OSType}} {{.Architecture}}'])
  ).split(' ');
  ensure(engine && os === 'linux' && arch && ['arm64', 'aarch64', 'x86_64', 'amd64'].includes(arch), 'platform');
  return { endpoint, engine, platform: `${os}/${['arm64', 'aarch64'].includes(arch) ? 'arm64' : 'amd64'}` };
}
export async function assertPrivateDir(dir: string) {
  const st = await lstat(dir);
  ensure(st.isDirectory() && st.uid === process.getuid?.() && !(st.mode & 0o077), 'directory');
}
