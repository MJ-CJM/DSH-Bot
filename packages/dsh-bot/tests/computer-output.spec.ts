import { expect, it, vi } from 'vitest';
import { Jobs } from '../computer/jobs.js';
import type { Engine } from '../computer/engine.js';
import { computerDefaults } from '../src/shared/computer.js';

vi.mock('../computer/channel.js', () => ({
  Channel: class {
    ready = async () => {};
    get = async () => undefined;
    put = async () => {};
    running = { close: async () => {} };
    think = vi.fn();
    execute = vi.fn();
  },
}));

async function simulate(issue: string, steps = 6, desktop = true) {
  const engine = {
    config: {
      settings: { ...computerDefaults, model: 'fixture', useDesktop: desktop, steps },
      instance: 'a'.repeat(32),
      token: '0'.repeat(64),
      startDelayMs: 0,
    },
    launch: async () => ({}),
  } as unknown as Engine;
  const jobs = await Jobs.open(engine);
  try {
    const think = vi.mocked(jobs.channel.think).mockRejectedValue(new Error(issue));
    const key = '1'.repeat(32);
    await jobs.command(
      {
        kind: 'submit',
        input: {
          job: { id: key, prompt: 'synthetic', files: [] },
          title: 'Demo',
          role: '',
          install: false,
          expires: Date.now() + 60000,
        },
      },
      async () => {
        throw Error('unexpected configuration');
      }
    );
    jobs.tick();
    await jobs.running?.done;
    expect(jobs.channel.execute).not.toHaveBeenCalled();
    const receipt = jobs.rows.get(key)?.receipt;
    expect(receipt).toMatchObject({ state: 'failed', issue, attempts: [] });
    expect(think).toHaveBeenCalledTimes(receipt?.calls ?? 0);
    return receipt?.calls;
  } finally {
    await jobs.stopAll();
  }
}

it('charges both generations but never retries a second truncation', async () => {
  expect(await simulate('computer-output-limit')).toBe(2);
});
it('never spends a second step beyond the original budget or on an independent provider', async () => {
  expect(await simulate('computer-output-limit', 1)).toBe(1);
  expect(await simulate('computer-output-limit', 6, false)).toBe(1);
});
it.each(['rejected', 'empty', 'incomplete', 'provider'])('does not retry %s responses', async (code) => {
  expect(await simulate(`computer-output-${code}`)).toBe(1);
});
