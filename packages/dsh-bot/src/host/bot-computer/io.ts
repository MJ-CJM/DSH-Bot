import { createInterface } from 'node:readline';
import { createConnection, type Socket } from 'node:net';
import { writeFile, rename, readFile, stat } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { ensure, id, maxFrame, protocol, type Command } from './protocol.js';
import { baseToolList, computerView, liveComputerView, type ComputerView } from '../../shared/computer.js';

export async function atomic(path: string, value: unknown) {
  const tmp = `${path}.${id()}`;
  await writeFile(tmp, JSON.stringify(value), { mode: 0o600, flag: 'wx', flush: true });
  await rename(tmp, path);
}
export async function load<T>(path: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
}
export function socketPath(dir: string, name = 'manager.sock') {
  const path = join(dir, name);
  // A desktop upgrade can move the profile directory while its detached
  // manager is running. Avoid resolving against a cached, stale cwd. Only
  // long paths need the short form to fit the Unix socket address.
  if (Buffer.byteLength(path) < 103) return path;
  const rel = relative(process.cwd(), path);
  ensure(Buffer.byteLength(rel) < 103, 'socket-path');
  return rel;
}
// Rebuilding includes stopping the old container, waiting for Docker to
// start the service, and verifying its saved inventory over a second RPC.
export function managerTimeout(action: Command, normal: number) {
  return action.kind === 'control' && action.op === 'rebuild' ? 90000 : normal;
}
export async function connect(
  dir: string,
  token: string,
  instance: string,
  action: Command,
  timeout = managerTimeout(action, 30000)
) {
  const path = socketPath(dir);
  const st = await stat(path);
  ensure(st.isSocket() && st.uid === process.getuid?.() && !(st.mode & 0o077), 'socket-owner');
  const client = createConnection(path);
  client.setTimeout(timeout, () => client.destroy(new Error('computer-timeout')));
  try {
    client.write(`${JSON.stringify({ protocol, token, instance, action })}\n`);
    const data = await receive(client);
    if (data?.error) throw new Error(String(data.error));
    ensure(data?.instance === instance, 'changed');
    const view: ComputerView = computerView.parse(data.view);
    if (data.baseTools !== undefined) view.baseTools = baseToolList.parse(data.baseTools);
    if (data.toolProgress !== undefined) {
      const progress = liveComputerView.shape.toolProgress.safeParse(data.toolProgress).data;
      if (progress && view.jobs.some(j => j.id === progress.jobId && j.state === 'installing'))
        view.toolProgress = progress;
    }
    return view;
  } finally {
    client.destroy();
  }
}
export async function receive(client: Socket) {
  let raw = '';
  client.setEncoding('utf8');
  for await (const chunk of client.iterator({ destroyOnReturn: false })) {
    raw += chunk;
    ensure(raw.length <= maxFrame, 'payload');
    if (raw.includes('\n')) return JSON.parse(raw.slice(0, raw.indexOf('\n')));
  }
  throw new Error('computer-offline');
}
export async function readLines(onLine: (request: Record<string, unknown>) => Promise<void>) {
  const stream = createInterface({ input: process.stdin });
  for await (const line of stream) {
    ensure(line.length <= maxFrame, 'payload');
    await onLine(JSON.parse(line));
  }
}
