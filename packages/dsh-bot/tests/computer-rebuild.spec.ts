import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Jobs } from '../computer/jobs.js';
import type { Engine, Running } from '../computer/engine.js';
import { managerTimeout } from '../src/host/bot-computer/io.js';
import { hash, protocol } from '../src/host/bot-computer/protocol.js';
import { computerDefaults } from '../src/shared/computer.js';

const token = 'b'.repeat(64), instance = 'a'.repeat(32);
const initial = { owner: hash(token + instance), ids: [], tools: [], paused: false };
const configure = async () => {};
const rebuild = { kind: 'control', op: 'rebuild' } as const;

function service(options: { delay?: number; stored?: typeof initial; incompatible?: boolean; silentRead?: boolean } = {}) {
  const stdin = new PassThrough(), stdout = new PassThrough();
  const close = vi.fn(async () => {
    stdout.end();
    stdin.end();
  });
  const calls: string[] = [];
  stdin.setEncoding('utf8');
  stdin.on('data', (raw: string) => {
    const { op, request } = JSON.parse(raw);
    calls.push(op);
    if (op === 'get' && options.silentRead) return;
    const value = op === 'hello'
      ? { protocol: options.incompatible ? protocol + 1 : protocol }
      : options.stored ?? initial;
    const reply = () => {
      if (!stdout.writableEnded) stdout.write(`${JSON.stringify({ request, value })}\n`);
    };
    if (options.delay && op === 'hello') setTimeout(reply, options.delay);
    else reply();
  });
  return { running: { child: { stdin, stdout }, close } as unknown as Running, calls, close };
}

async function fixture(options: Parameters<typeof service>[0]) {
  const first = service(), next = service(options);
  const launch = vi.fn().mockResolvedValueOnce(first.running).mockResolvedValueOnce(next.running);
  const config = { token, instance, settings: { ...computerDefaults, model: 'test' }, startDelayMs: 0 };
  const engine = { config, launch } as unknown as Engine;
  const jobs = await Jobs.open(engine);
  return { jobs, first, next, launch };
}

async function finalWrite() {
  const { jobs } = await fixture({});
  const id = 'e'.repeat(32);
  const input = {
    title: 'test', role: 'test', install: false, expires: Date.now() + 60000,
    job: { id, prompt: 'test', files: [] },
  };
  await jobs.command({ kind: 'submit', input }, configure);
  vi.spyOn(jobs.channel, 'think').mockResolvedValue({
    language: 'sh', script: 'echo 42', packages: [], outputs: [], reason: 'test',
  });
  vi.spyOn(jobs.channel, 'execute').mockResolvedValue({
    code: 0, stdout: '42', stderr: '', artifacts: [], container: hash('container'),
  });
  let notify!: () => void, finish!: () => void, fail!: (error: Error) => void;
  const started = new Promise<void>(resolve => { notify = resolve; });
  const blocked = new Promise<void>((resolve, reject) => { finish = resolve; fail = reject; });
  vi.spyOn(jobs.channel, 'put').mockImplementation(async key => {
    if (key === id && jobs.rows.get(id)?.receipt.state === 'completed') {
      notify();
      await blocked;
    }
  });
  jobs.tick();
  await started;
  return { jobs, finish, fail };
}

describe('publishing a finished computer job', () => {
  const change = { kind: 'configure', settings: { ...computerDefaults, model: 'changed' } } as const;
  it('keeps the presence probe responsive but waits for the receipt before reporting completion', async () => {
    const { jobs, finish } = await finalWrite();
    const seen = vi.fn();
    const view = jobs.command({ kind: 'status' }, configure).then(value => { seen(); return value; });
    const presence = await jobs.command({ kind: 'status', brief: true }, configure);
    expect(presence).toMatchObject({ state: 'online', jobs: [] });
    expect(seen).not.toHaveBeenCalled();
    finish();
    expect((await view).jobs[0]?.state).toBe('completed');
    expect(jobs.running).toBeUndefined();
    await jobs.stopAll();
  });
  it('accepts an immediate save after the last task, without relaxing the active-job guard', async () => {
    const { jobs, finish } = await finalWrite();
    const save = vi.fn(configure);
    const result = expect(jobs.command(change, save)).resolves.toMatchObject({ settings: change.settings });
    await Promise.resolve();
    expect(save).not.toHaveBeenCalled();
    finish();
    await result;
    expect(save).toHaveBeenCalledTimes(1);
    await jobs.stopAll();
  });
  it('does not acknowledge an unpersisted result or change settings on a failed write', async () => {
    const { jobs, fail } = await finalWrite();
    const save = vi.fn(configure);
    const result = expect(jobs.command(change, save)).rejects.toThrow('computer-offline');
    fail(new Error('no storage'));
    await result;
    await expect(jobs.command({ kind: 'status' }, configure)).resolves.toMatchObject({ state: 'offline', jobs: [] });
    expect((await jobs.command({ kind: 'status', brief: true }, configure)).state).toBe('offline');
    expect(save).not.toHaveBeenCalled();
    await jobs.stopAll();
  });
  it('still refuses changes when there is queued work', async () => {
    const { jobs } = await fixture({});
    const job = { id: 'f'.repeat(32), prompt: 'test', files: [] };
    const input = { job, title: 'test', role: 'test', install: false, expires: Date.now() + 60000 };
    await jobs.command({ kind: 'submit', input }, configure);
    await expect(jobs.command(change, configure)).rejects.toThrow('computer-busy');
    await expect(jobs.command(rebuild, configure)).rejects.toThrow('computer-busy');
    await jobs.stopAll();
  });
});

describe('computer service replacement', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('reserves time on both manager sockets only for the rebuild operation', () => {
    for (const normal of [30000, 60000]) {
      expect(managerTimeout(rebuild, normal)).toBe(90000);
      expect(managerTimeout({ kind: 'control', op: 'pause' }, normal)).toBe(normal);
      expect(managerTimeout({ kind: 'status' }, normal)).toBe(normal);
    }
  });

  it('waits for Docker start and verifies the saved volume before offering the new service', async () => {
    const { jobs, first, next, launch } = await fixture({ delay: 30112 });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const result = expect(jobs.command(rebuild, configure)).resolves.toMatchObject({ state: 'online' });
    await vi.advanceTimersByTimeAsync(30000);
    expect(jobs.channel.running).toBe(first.running);
    expect(jobs.disconnected).toBe(false);
    expect(next.calls).toEqual(['hello']);
    await vi.advanceTimersByTimeAsync(112);
    await result;
    expect(jobs.channel.running).toBe(next.running);
    expect(next.calls).toEqual(['hello', 'get']);
    expect(launch).toHaveBeenCalledTimes(2);
    await jobs.stopAll();
    expect(next.close).toHaveBeenCalledTimes(1);
  });

  it.each([
    [{ incompatible: true }, 'computer-protocol'],
    [{ stored: { ...initial, owner: 'c'.repeat(64) } }, 'computer-volume'],
    [{ stored: { ...initial, paused: true } }, 'computer-storage'],
  ] as const)('rejects an unverified replacement and stops it before accepting commands (%j)', async (options, issue) => {
    const { jobs, next } = await fixture(options);
    await expect(jobs.command(rebuild, configure)).rejects.toThrow(issue);
    expect(next.close).toHaveBeenCalledTimes(1);
    expect(jobs.disconnected).toBe(true);
    expect((await jobs.command({ kind: 'status', brief: true }, configure)).state).toBe('offline');
    await expect(jobs.command({ kind: 'control', op: 'pause' }, configure)).rejects.toThrow('computer-offline');
    expect(next.calls).not.toContain('put');
  });

  it('does not publish a replacement if shutdown wins the handshake', async () => {
    const { jobs, next } = await fixture({ delay: 1000 });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const result = expect(jobs.command(rebuild, configure)).rejects.toThrow('computer-offline');
    await vi.advanceTimersByTimeAsync(1);
    expect(next.calls).toEqual(['hello']);
    await jobs.stopAll();
    await vi.advanceTimersByTimeAsync(1000);
    await result;
    expect(next.close).toHaveBeenCalledTimes(1);
    expect(jobs.disconnected).toBe(true);
  });

  it.each([
    [{ delay: 60000 }, 45000],
    [{ silentRead: true }, 20000],
  ] as const)('keeps a bounded handshake and the ordinary read deadline (%j)', async (options, timeout) => {
    const { jobs, next } = await fixture(options);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const result = expect(jobs.command(rebuild, configure)).rejects.toThrow('computer-timeout');
    await vi.advanceTimersByTimeAsync(timeout);
    await result;
    expect(next.close).toHaveBeenCalledTimes(1);
    expect(jobs.disconnected).toBe(true);
    expect((await jobs.command({ kind: 'status' }, configure)).state).toBe('offline');
  });
});
