import { createServer } from 'node:net';
import { chmod } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { z } from 'zod';
import { Engine } from './engine.js';
import { Jobs } from './jobs.js';
import type { ComputerView } from '../src/shared/computer.js';
import { managerInit, managerCommand, cleanIssue, protocol } from '../src/host/bot-computer/protocol.js';
import { atomic, load, managerTimeout, receive, socketPath } from '../src/host/bot-computer/io.js';
import { assertPrivateDir } from '../src/host/bot-computer/docker.js';

process.umask(0o077);
const dir = resolve(z.string().min(1).parse(process.argv[2]));
await assertPrivateDir(dir);
const settings = join(dir, 'manager.json');
const config = managerInit.parse(await load(settings));
const socket = socketPath(dir);
const path = join(dir, 'state.json');
const engine = new Engine(config, dir);
let jobs: Jobs | undefined;
let timer: NodeJS.Timeout | undefined;
let closing = false;
let queue: Promise<unknown> = Promise.resolve();
const envelope = z.strictObject({
  protocol: z.literal(protocol),
  instance: z.literal(config.instance),
  token: z.literal(config.token),
  action: managerCommand,
});
const server = createServer(conn => {
  conn.setTimeout(60000, () => conn.destroy());
  conn.on('error', () => {});
  void receive(conn)
    .then(data => {
      const { action } = envelope.parse(data);
      conn.setTimeout(managerTimeout(action, 60000));
      const work = queue.then(async (): Promise<ComputerView> => {
        if (closing) throw new Error('computer-offline');
        if (!jobs) {
          if (action.kind !== 'status') throw new Error('computer-preparing');
          if (action.brief) return { state: 'preparing', revision: 0, tools: [], jobs: [] };
          return {
            state: 'preparing',
            revision: 0,
            computerId: config.instance,
            settings: config.settings,
            tools: [],
            jobs: [],
          };
        }
        const view = await jobs.command(action, async s => atomic(settings, { ...config, settings: s }));
        if (action.kind === 'control' && (action.op === 'shutdown' || action.op === 'unlink')) {
          closing = true;
          clearInterval(timer);
          server.close();
          await atomic(path, { state: 'offline' });
        }
        return view;
      });
      queue = work.catch(() => {});
      return work;
    })
    .then(
      // Older Hosts validate view strictly. Send live metadata separately.
      ({ toolProgress, ...view }) =>
        conn.end(
          `${JSON.stringify({ instance: config.instance, view, baseTools: jobs?.channel.baseTools, toolProgress })}\n`
        ),
      error => conn.end(`${JSON.stringify({ error: cleanIssue(error) })}\n`)
    );
});
async function stop(issue?: string) {
  if (closing) return;
  closing = true;
  clearInterval(timer);
  server.close();
  await jobs?.stopAll().catch(() => {});
  await atomic(path, { state: issue ? 'error' : 'offline', issue });
}
server.on('error', () => {
  process.exitCode = 1;
});
await new Promise<void>((res, rej) => {
  server.once('error', rej);
  server.listen(socket, () => {
    server.off('error', rej);
    res();
  });
});
await chmod(socket, 0o600);
const mark = () =>
  atomic(path, {
    state: jobs ? 'online' : 'preparing',
    pid: process.pid,
    instance: config.instance,
    briefStatus: true,
  });
await mark();
process.once('SIGTERM', () => {
  void stop();
});
process.once('SIGINT', () => {
  void stop();
});
try {
  await engine.prepare();
  if (!closing) {
    jobs = await Jobs.open(engine);
    config.engine = engine.engine;
    config.image = engine.image;
    await atomic(settings, config);
    await mark();
    timer = setInterval(() => {
      if (jobs?.disconnected) void stop('computer-offline');
      else jobs?.tick();
    }, 200);
  }
} catch (e) {
  console.error(cleanIssue(e));
  await stop(cleanIssue(e));
}
