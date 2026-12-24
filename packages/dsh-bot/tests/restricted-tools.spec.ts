import type { Agent } from '@deepseek-ai/dsh-agent';
import { expect, it, vi } from 'vitest';
import { restrictLocalPrograms } from '../src/host/common/restricted-tools.js';
import { usesStockNativeExecutor } from '../src/host/data-flow/tool-catalog.js';

vi.mock('../src/host/data-flow/tool-catalog.js', () => ({ usesStockNativeExecutor: vi.fn(() => true) }));
vi.mock('../src/host/data-flow/workspace-root-registry.js', () => ({
  nativeRegistry: async () => class {
    get(name: string) { return this.getAll().find(tool => tool.name === name); }
    getAll() { return [{ name: 'cua_run_code' }, { name: 'bot_memory_save' }, { name: 'unknown' }]; }
  },
}));

function fixture() {
  const dispose = vi.fn();
  const setRoot = vi.fn((_root: {
    get(name: string, scope: Agent): unknown;
    getAll(scope: Agent): { name: string }[];
  }) => dispose);
  const get = vi.fn((): unknown => ({ name: 'cua_run_code' }));
  const scoped = vi.fn(setRoot);
  const plugin = vi.fn(({ apply }: { apply(owner: unknown): void }) => ({
    await: async () => apply({ tools: { setRoot: scoped, get } }),
  }));
  const agent = { ctx: { tools: { setRoot, get }, plugin } } as unknown as Agent;
  return { agent, setRoot, get, plugin, scoped, dispose };
}

it('restricts both lookup and declaration only for the selected worker, retaining other tools for the final checks', async () => {
  const f = fixture();
  await restrictLocalPrograms(f.agent);
  const [root] = f.setRoot.mock.calls[0] ?? [];
  if (!root) throw new Error('Missing native root');
  expect(root.get('cua_run_code', f.agent)).toBeUndefined();
  expect(root.getAll(f.agent)).toEqual([{ name: 'bot_memory_save' }, { name: 'unknown' }]);
  const other = fixture().agent;
  expect(root.get('cua_run_code', other)).toEqual({ name: 'cua_run_code' });
  expect(root.getAll(other)).toHaveLength(3);
  expect(f.plugin).toHaveBeenCalledTimes(1);
  f.scoped.mock.results[0]?.value();
  expect(f.dispose).toHaveBeenCalledTimes(1);
});

it('keeps an existing custom root, an already empty catalog and a legacy host unchanged', async () => {
  const f = fixture();
  vi.mocked(usesStockNativeExecutor).mockReturnValueOnce(false);
  await restrictLocalPrograms(f.agent);
  f.get.mockReturnValue(undefined);
  await restrictLocalPrograms(f.agent);
  await restrictLocalPrograms({ ctx: { tools: {} } } as Agent);
  expect(f.setRoot).not.toHaveBeenCalled();
  await restrictLocalPrograms(f.agent, true);
  expect(f.setRoot).toHaveBeenCalledTimes(1);
});
