import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, test } from 'vitest';
import { harmonyConfigSchema } from '../src/host/extensions/harmony/harmony-config.js';
import { appLayout, tapPoint } from '../src/host/extensions/harmony/harmony-device.js';
import { harmonyProcessProfile } from '../src/host/extensions/harmony/harmony-process.js';
import { harmonyTask } from '../src/host/extensions/harmony/harmony-run.js';

const project = harmonyConfigSchema.parse({
  projectName: 'JetSnack', projectDir: '/projects/jetsnack', devEco: '/Tools/DevEco.app/Contents',
  product: 'default', module: 'entry', bundle: 'com.example.snack', ability: 'EntryAbility',
  operators: [{ botId: 'engineer', botCreatedAt: 1 }],
  device: { port: 15376, scenarios: [{ name: 'Home', expect: { key: 'feed_root' } }] },
});

test('only the approved app and requested device work use the migration grant', () => {
  expect(harmonyTask(project, '安装 DiceRoller 到模拟器')).toBeUndefined();
  expect(harmonyTask(project, '编译 JetSnack 并安装到模拟器')).toEqual({ device: true });
  expect(harmonyTask(project, '编译 JetSnack')).toEqual({ device: false });
  for (const input of ['编译 JetSnack，不要安装到模拟器', 'JetSnack 只编译，明天再测真机', "Build JetSnack but don't install on the emulator"])
    expect(harmonyTask(project, input)).toEqual({ device: false });
  expect(() => harmonyConfigSchema.parse({ ...project, module: 'entry;foo' })).toThrow();
  expect(() => harmonyConfigSchema.parse({ ...project, device: { ...project.device, port: 22 } })).toThrow();
  const home = { name: 'Home', expect: { key: 'feed_root' } };
  const back = { ...home, back: true };
  expect(harmonyConfigSchema.safeParse({ ...project, device: { ...project.device, scenarios: [home, back] } }).success).toBe(true);
  expect(harmonyConfigSchema.safeParse({ ...project, device: { ...project.device, scenarios: [back] } }).success).toBe(false);
  expect(harmonyConfigSchema.safeParse({ ...project, device: {
    ...project.device, scenarios: [home, { ...back, tap: { key: 'back' } }],
  } }).success).toBe(false);
});

test('click locations come only from an unambiguous in-app view', () => {
  const scene = (bundleName: string, x: number) => ({ attributes: { bundleName }, children: [
    { attributes: { key: 'search', bounds: `[${x},10][${x + 20},30]`, visible: 'true' } },
  ] });
  const own = scene(project.bundle, 30), unrelated = scene('com.example.other', 130);
  const layout = appLayout([own, unrelated], project.bundle);
  expect(tapPoint(layout, { key: 'search' })).toEqual(['40', '20']);
  expect(() => tapPoint(appLayout([own, own], project.bundle), { key: 'search' })).toThrow('ambiguous');
  expect(() => tapPoint(appLayout([unrelated], project.bundle), { key: 'search' })).toThrow('missing');
});

test.runIf(process.platform === 'darwin')('the actual macOS profile reads only the approved build inputs and cannot overwrite its policy', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-a2h-policy-test-'));
  const other = await mkdtemp(join(tmpdir(), 'dsh-a2h-private-test-'));
  try {
    const inside = join(root, 'inside.txt'), privateFile = join(other, 'outside.txt');
    const policy = join(root, 'build.sb');
    await Promise.all([writeFile(inside, 'APP_INPUT'), writeFile(privateFile, 'PRIVATE_CANARY'),
      writeFile(policy, harmonyProcessProfile(root, '/Applications/Test.app/Contents'))]);
    const run = (cmd: string, args: string[]) => spawnSync('/usr/bin/sandbox-exec', ['-f', policy, cmd, ...args], { encoding: 'utf8' });
    expect(run('/bin/cat', [inside]).stdout).toBe('APP_INPUT');
    expect(run('/bin/cat', [privateFile]).stdout).toBe('');
    expect(run('/bin/cat', [privateFile]).status).not.toBe(0);
    expect(run('/usr/bin/touch', [policy]).status).not.toBe(0);
  } finally {
    await Promise.all([rm(root, { recursive: true, force: true }), rm(other, { recursive: true, force: true })]);
  }
});
