import { describe, expect, it } from 'vitest';
import { prepareTools, satisfies } from '../computer/packages.js';
import type { Engine } from '../computer/engine.js';
import { hash, type Plan } from '../src/host/bot-computer/protocol.js';
import type { PackageRequest, ToolSet } from '../src/shared/computer.js';

const python = (name: string, version?: string): PackageRequest => ({ kind: 'python', name, version });
const npm = (name: string, version?: string): PackageRequest => ({ kind: 'npm', name, version });
const unpinned = python('pytest');
const pinned = python('pytest', '8.3.5');
const freeze = 'iniconfig==2.3.1\npackaging==26.4\npluggy==1.7.0\npytest==8.3.5';

describe('tool preparation status follows the selected volume', () => {
  const pythonIndex = 'https://python.invalid', npmIndex = 'https://npm.invalid';
  const installed: ToolSet = {
    id: 'a'.repeat(32), packages: [unpinned], versions: freeze, source: hash(JSON.stringify([pythonIndex, npmIndex, []])),
    lock: hash('lock'), runtime: hash('runtime'), image: 'previous', bytes: 10, installed: 1, reason: 'test',
  };
  const plan: Plan = { packages: [pinned], language: 'python', script: 'pass', outputs: [], reason: 'test' };
  function fixture() {
    const seen: string[] = [];
    const engine = {
      image: 'current',
      toolRuntime: installed.runtime,
      config: { pythonIndex, npmIndex, cli: [], settings: { install: true, toolsMiB: 32 } },
      launch: async (role: string) => {
        seen.push(`launch ${role}`);
        throw new Error('fixture-stop');
      },
      forgetCandidate: async () => {},
    } as unknown as Engine;
    const run = (tools: ToolSet[], allow = true, choice = plan) =>
      prepareTools(engine, choice, tools, allow, new AbortController().signal, async kind => { seen.push(kind); });
    return { seen, run };
  }
  it('checks an equivalent saved environment even with installation disabled', async () => {
    const { run, seen } = fixture();
    await expect(run([installed], false)).rejects.toThrow('fixture-stop');
    expect(seen).toEqual(['verify', 'launch verify']);
  });
  it.each([
    ['new package', []],
    ['runtime change', [{ ...installed, runtime: hash('old') }]],
    ['source change', [{ ...installed, source: hash('old') }]],
    ['version change', [{ ...installed, versions: 'pytest==7.0.0' }]],
  ] as const)('reports installation for a %s', async (_, tools) => {
    const { run, seen } = fixture();
    await expect(run([...tools])).rejects.toThrow('fixture-stop');
    expect(seen).toEqual(['install', 'launch install']);
  });
  it('does not announce an installer when there are no packages, no permission or no space', async () => {
    const { run, seen } = fixture();
    expect(await run([], true, { ...plan, packages: [] })).toBeUndefined();
    await expect(run([], false)).rejects.toThrow('computer-installation-denied');
    await expect(run([{ ...installed, runtime: hash('other'), bytes: 32 * 1024 * 1024 }])).rejects.toThrow('computer-budget');
    expect(seen).toEqual([]);
  });
});

describe('matching saved computer tools against exact versions', () => {
  it('uses the resolved Python version for an unpinned first install', () => {
    expect(satisfies([pinned], [unpinned], freeze)).toBe(true);
    expect(satisfies([unpinned], [pinned], freeze)).toBe(true);
    expect(satisfies([python('pytest', '8.3.4')], [unpinned], freeze)).toBe(false);
    expect(satisfies([pinned], [python('pytest', '8.3.4')], freeze)).toBe(false);
  });
  it('normalizes Python project names but does not select a transitive or differently named dependency', () => {
    expect(satisfies([python('Test_pkg', '1.4')], [python('test-pkg')], 'test.pkg==1.4')).toBe(true);
    expect(satisfies([python('pluggy', '1.7.0')], [unpinned], freeze)).toBe(false);
    expect(satisfies([pinned], [unpinned], 'a-pytest==8.3.5')).toBe(false);
    expect(satisfies([pinned], [unpinned], 'pytest==8.3.50')).toBe(false);
  });
  it('uses only a root npm package with the same scope and kind', () => {
    const selected = [npm('@org/tool', '7.0.0')];
    const installed = [npm('@org/tool')];
    expect(satisfies(selected, installed, '@org/tool@7.0.0')).toBe(true);
    expect(satisfies(selected, installed, 'dep/node_modules/@org/tool@7.0.0')).toBe(false);
    expect(satisfies(selected, installed, '@other/tool@7.0.0')).toBe(false);
    expect(satisfies([npm('pytest', '8.3.5')], [unpinned], freeze)).toBe(false);
    expect(satisfies([pinned], [unpinned], 'pytest@8.3.5')).toBe(false);
  });
  it('requires every direct request and rejects ambiguous or truncated version evidence', () => {
    expect(satisfies([pinned, npm('x', '1.0.0')], [unpinned, npm('x')], freeze)).toBe(false);
    expect(satisfies([pinned, npm('x', '1.0.0')], [unpinned, npm('x')], `${freeze}\nx@1.0.0`)).toBe(true);
    expect(satisfies([pinned], [unpinned], `${freeze}\npytest==8.3.50`)).toBe(false);
    expect(satisfies([pinned], [unpinned], `\n${freeze}`.padStart(6000, 'x'))).toBe(false);
    expect(satisfies([pinned], [unpinned], '')).toBe(false);
    expect(satisfies([{ kind: 'cli', name: 'count' }], [{ kind: 'cli', name: 'COUNT' }], '')).toBe(false);
  });
});
