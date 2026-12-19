import type { Agent } from '@deepseek-ai/dsh-agent';
import { expect, it, vi } from 'vitest';
import { visibleTools } from '../src/host/common/visible-tools.js';

it('uses the agent-scoped 0.3 root including restricted and empty catalogs', () => {
  const agent = {} as Agent;
  const getAll = vi.fn((scope: Agent) => (scope === agent ? [{ name: 'read' }] : []));
  expect(visibleTools(agent, { getAll })).toEqual([{ name: 'read' }]);
  expect(getAll).toHaveBeenCalledWith(agent);
  expect(visibleTools({} as Agent, { getAll })).toEqual([]);
});

it('preserves the old model-facing schema projection and never falls back after a failed read', () => {
  const agent = {} as Agent;
  const getAll = vi.fn(() => []);
  const schemas = vi.fn(() => [{ name: 'run_code' }]);
  expect(visibleTools(agent, { schemas, getAll })).toEqual([{ name: 'run_code' }]);
  expect(schemas).toHaveBeenCalledWith(agent);
  expect(() =>
    visibleTools(agent, {
      schemas: () => {
        throw Error('unloaded');
      },
      getAll,
    })
  ).toThrow('unloaded');
  expect(getAll).not.toHaveBeenCalled();
  expect(() => visibleTools(agent, {})).toThrow('unavailable');
});
