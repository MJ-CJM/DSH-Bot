// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { transcriptSource } from '../../src/client/channel-transcript.js';
import type { TranscriptTurn } from '../../src/shared/channel-chat.js';

const turn = (key: string, pending = false): TranscriptTurn => ({
  key,
  text: 'hello',
  at: 1000,
  bot: 'sample',
  kind: 'dm',
  pending,
  state: pending ? 'running' : 'done',
  delivery: pending ? 'none' : 'sent',
  replies: pending ? [] : [{ phase: 'answer', text: 'ready', at: 1002 }],
});

it('retries a restored tab until the Host is ready and polls only the active exchanges in one batch', async () => {
  vi.useFakeTimers();
  let active = false,
    ready = false;
  const read = vi.fn(async (_id: string, keys: string[]) => {
    if (!ready) throw Error('starting');
    return keys.filter((k) => k !== 'expired').map((k) => turn(k, active && k === '0'));
  });
  const source = transcriptSource(read);
  try {
    const listeners = Array.from({ length: 25 }, () => vi.fn());
    const off = listeners.map((fn, i) => source.subscribe('dm', String(i), fn));
    const expired = vi.fn();
    source.subscribe('dm', 'expired', expired);
    await vi.advanceTimersByTimeAsync(1);
    expect(read.mock.calls.map((c) => c[1].length)).toEqual([24, 2]);
    expect(listeners[0]).toHaveBeenLastCalledWith('loading');
    off[24]?.();
    active = true;
    ready = true;
    await vi.advanceTimersByTimeAsync(1500);
    expect(listeners[0]).toHaveBeenLastCalledWith(turn('0', true));
    expect(listeners[1]).toHaveBeenLastCalledWith(turn('1'));
    expect(listeners[24]).toHaveBeenCalledTimes(1);
    expect(expired).toHaveBeenLastCalledWith('missing');
    active = false;
    await vi.advanceTimersByTimeAsync(8000);
    expect(read).toHaveBeenCalledTimes(5);
    expect(read).toHaveBeenLastCalledWith('dm', ['0']);
    expect(listeners[0]).toHaveBeenLastCalledWith(turn('0'));
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    source.close();
    vi.useRealTimers();
  }
});

it('bounds unavailable reads, permits manual retry and drops in-flight results after unmount', async () => {
  vi.useFakeTimers();
  const read = vi.fn(async (_id: string, _keys: string[]): Promise<TranscriptTurn[]> => {
    throw Error('offline');
  });
  const source = transcriptSource(read);
  try {
    const old = vi.fn();
    const off = source.subscribe('dm', 'x', old);
    await vi.advanceTimersByTimeAsync(30000);
    expect(old).toHaveBeenLastCalledWith('error');
    expect(vi.getTimerCount()).toBe(0);
    old.mockClear();
    let resolve!: (value: TranscriptTurn[]) => void;
    read.mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolve = r;
        })
    );
    source.refresh();
    await vi.advanceTimersByTimeAsync(1);
    off();
    const other = vi.fn();
    read.mockResolvedValueOnce([turn('y')]);
    source.subscribe('group', 'y', other);
    resolve([turn('x')]);
    await vi.advanceTimersByTimeAsync(5);
    expect(old).not.toHaveBeenCalled();
    expect(other).toHaveBeenCalledWith(turn('y'));
    source.close();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    source.close();
    vi.useRealTimers();
  }
});
