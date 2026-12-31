import { describe, expect, it, vi } from 'vitest';
import { PassThrough } from 'node:stream';
import { stat } from 'node:fs/promises';
import { Channel } from '../computer/channel.js';
import type { Engine, Running } from '../computer/engine.js';
import type { Job } from '../src/host/bot-computer/protocol.js';
import { createConnection, Socket } from 'node:net';
import { join, resolve } from 'node:path';
import { connect, socketPath } from '../lib/host/bot-computer/io.js';
import { computerView } from '../lib/shared/computer.js';

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, stat: vi.fn(fs.stat) };
});

vi.mock('node:net', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:net')>()),
  createConnection: vi.fn(),
}));

describe('computer manager and desktop model sockets', () => {
  it('keeps short absolute sockets independent of a movable plugin installation', () => {
    const root = resolve('profile', '..', 'vault');
    const name = 'm-1234567890abcdef';
    const absolute = join(root, name);
    // The temporary installation path on CI can itself exceed sun_path.
    if (Buffer.byteLength(absolute) < 103) expect(socketPath(root, name)).toBe(absolute);
    else expect(resolve(socketPath(root, name))).toBe(absolute);
  });
  it('supports deep data directories and rejects paths too long even relative to the stable working directory', () => {
    const base = resolve('x'.repeat(56));
    expect(resolve(socketPath(base))).toBe(join(base, 'manager.sock'));
    expect(() => socketPath(resolve('x'.repeat(110)))).toThrow('computer-socket-path');
    expect(() => socketPath(resolve('长'.repeat(46)))).toThrow('computer-socket-path');
  });

  it('reports an unreachable desktop relay separately and never supplies a script', async () => {
    const engine = {
      dir: resolve('vault'),
      config: { settings: { model: 'test', useDesktop: true }, token: 'synthetic' },
    } as unknown as Engine;
    const stdin = new PassThrough(),
      stdout = new PassThrough();
    const channel = new Channel(engine, { child: { stdin, stdout } } as unknown as Running);
    vi.mocked(createConnection).mockClear().mockImplementationOnce(() => {
      throw Object.assign(new Error('missing fixture socket'), { code: 'ENOENT' });
    });
    let request: string | undefined;
    let response: string | undefined;
    stdin.setEncoding('utf8');
    stdin.on('data', (raw: string) => {
      const msg = JSON.parse(raw);
      if (msg.op === 'think') {
        request = msg.request;
        stdout.write(`${JSON.stringify({ call: 'fixture', messages: [{ role: 'user', content: 'plan' }] })}\n`);
      } else {
        response = msg.text;
        stdout.write(`${JSON.stringify({ request, error: 'computer-plan' })}\n`);
      }
    });
    try {
      const job = { receipt: { id: 'b'.repeat(32), calls: 1 } } as Job;
      await expect(channel.think(job, new AbortController().signal)).rejects.toThrow('computer-relay');
      expect(response).toBe('');
      expect(createConnection).toHaveBeenCalledTimes(1);
    } finally {
      stdin.end();
      stdout.end();
    }
  });

  it('accepts live progress separately from the strict v1 view, only for the preparing job', async () => {
    const id = 'a'.repeat(32);
    const progress = { jobId: id, kind: 'verify' };
    const exchange = async (metadata?: unknown, state = 'installing') => {
      const view = computerView.parse({
        state: 'online', revision: 0, tools: [],
        jobs: [{
          id, source: 'owner', prompt: 'test', state, calls: 1, result: '', attempts: [],
          created: 1, updated: 2, expires: 3, image: 'base', platform: 'linux/arm64', inputHash: 'c'.repeat(64),
        }],
      });
      const socket = new Socket();
      vi.spyOn(socket, 'write').mockImplementationOnce(() => {
        socket.push(`${JSON.stringify({ instance: id, view, toolProgress: metadata })}\n`);
        return true;
      });
      vi.mocked(stat).mockResolvedValueOnce({
        isSocket: () => true, uid: process.getuid?.(), mode: 0o600,
      } as Awaited<ReturnType<typeof stat>>);
      vi.mocked(createConnection).mockReturnValueOnce(socket);
      const result = await connect(resolve('vault'), 'fixture', id, { kind: 'status' });
      expect(result.jobs).toEqual(view.jobs);
      expect(socket.destroyed).toBe(true);
      return result.toolProgress;
    };
    expect(await exchange(progress)).toEqual(progress);
    expect(await exchange()).toBeUndefined();
    expect(await exchange({ ...progress, jobId: 'b'.repeat(32) })).toBeUndefined();
    expect(await exchange({ ...progress, kind: 'future' })).toBeUndefined();
    expect(await exchange(progress, 'completed')).toBeUndefined();
  });
});
