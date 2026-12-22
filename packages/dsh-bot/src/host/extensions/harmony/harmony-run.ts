import type { Context } from '@deepseek-ai/cordis';
import { createHash } from 'node:crypto';
import { cp, lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { OperationError } from '../../common/operations.js';
import type { HarmonyConfig } from './harmony-config.js';
import { type HarmonyDeviceReceipt, smokeHarmony } from './harmony-device.js';
import { harmonyCommand, harmonyProcessProfile, harmonyToolchain } from './harmony-process.js';
import { assignmentWorkspace, type AssignmentWorkspace } from '../../supergroup/workspace-files.js';

export type HarmonyAction = 'build' | 'verify';
interface BuildReceipt { exitCode: number | null; durationMs: number; log: string; hap?: string; sha256?: string; error?: string }
export interface HarmonyReceipt { project: string; status: 'built' | 'verified' | 'failed'; build: BuildReceipt; device?: HarmonyDeviceReceipt; receipt: string }
interface WorkGate { signal: AbortSignal; check(): Promise<void> }
const excluded = new Set(['build', 'node_modules', 'oh_modules', 'local.properties', 'credentials.json']);
const activeDevices = new Set<number>();
const inside = (root: string, path: string) => {
  const rel = relative(root, path);
  return rel !== '' && !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`);
};

export function harmonyTask(config: HarmonyConfig, goal: string) {
  if (!goal.normalize('NFKC').toLowerCase().includes(config.projectName.normalize('NFKC').toLowerCase())) return;
  const asksForDevice = /(?:模拟器|真机|测试设备|装机|上机|\b(?:emulator|device)\b)/iu.test(goal);
  const excludesDevice = /(?:不要|无需|不用|禁止|不(?:要)?安装|只编译)[^，。;；\n]{0,20}(?:模拟器|真机|设备|装机|上机)|只(?:做)?编译|\b(?:do not|don't|no) (?:install|use (?:the )?(?:device|emulator))\b/iu.test(goal);
  return { device: Boolean(config.device && asksForDevice && !excludesDevice) };
}

function scopedProject(workspace: AssignmentWorkspace, config: HarmonyConfig) {
  const current = assignmentWorkspace(workspace.root);
  if (current.device !== workspace.device || current.inode !== workspace.inode || resolve(config.projectDir) !== config.projectDir ||
      !inside(workspace.root, config.projectDir)) throw new OperationError('approval-denied');
  return assignmentWorkspace(config.projectDir);
}

async function privateDirectory(path: string) {
  await mkdir(path, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
  const stat = await lstat(path);
  if (!stat.isDirectory() || await realpath(path) !== path || stat.uid !== process.getuid?.())
    throw new Error('Unexpected HarmonyOS output directory');
  return path;
}

async function copyProject(input: string, dest: string, signal: AbortSignal) {
  let files = 0, bytes = 0;
  await cp(input, dest, { recursive: true, errorOnExist: true, force: false, filter: async file => {
    signal.throwIfAborted();
    const name = basename(file);
    if (file !== input && (name.startsWith('.') || excluded.has(name) || /\.(?:p12|p7b|jks|pem|key|cer|hap|app)$/iu.test(name))) return false;
    const info = await lstat(file);
    files++;
    bytes += info.size;
    if (files > 30000 || bytes > 600 * 1024 * 1024) throw new Error('HarmonyOS project snapshot is too large');
    if (!info.isDirectory() && (!info.isFile() || info.nlink !== 1)) throw new Error('HarmonyOS project contains links or unsupported files');
    return true;
  } });
}

/** One build and at most one device run per active work, shared across its authorized workers. */
export class HarmonyWork {
  private buildTask?: Promise<BuildReceipt>;
  private smokeTask?: Promise<HarmonyReceipt>;
  private output?: string;
  private readonly project: AssignmentWorkspace;
  latest?: HarmonyReceipt;
  constructor(private readonly runtime: Context['subprocess'], private readonly config: HarmonyConfig,
    private readonly workspace: AssignmentWorkspace, readonly deviceAllowed: boolean) {
    this.project = scopedProject(workspace, config);
  }

  async execute(action: HarmonyAction, gate: WorkGate) {
    await gate.check();
    if (action === 'verify') {
      if (!this.deviceAllowed) throw new OperationError('approval-denied');
      this.smokeTask ??= this.verify(gate);
      return this.smokeTask;
    }
    const build = await this.build(gate);
    return this.latest?.device ? this.latest : this.record(build);
  }

  private verifyProject() {
    const current = scopedProject(this.workspace, this.config);
    if (current.device !== this.project.device || current.inode !== this.project.inode)
      throw new OperationError('conflict');
  }

  private async inRunner<T>(gate: WorkGate, use: (
    root: string, capture: (name: string, data: string | Buffer) => Promise<string>,
    command: (argv: string[], device?: boolean, timeout?: number) => ReturnType<typeof harmonyCommand>
  ) => Promise<T>) {
    if (process.platform !== 'darwin' || !this.runtime || !this.config.devEco.endsWith('.app/Contents') ||
        await realpath(this.config.devEco) !== this.config.devEco || inside(this.workspace.root, this.config.devEco))
      throw new Error('Confined DevEco execution is available only with an approved macOS toolchain');
    this.verifyProject();
    const root = await mkdtemp('/private/tmp/dsh-a2h-');
    try {
      await Promise.all(['home', 'tmp'].map(name => mkdir(join(root, name), { mode: 0o700 })));
      const buildPolicy = join(root, 'build.sb'), devicePolicy = join(root, 'device.sb');
      await Promise.all([writeFile(buildPolicy, harmonyProcessProfile(root, this.config.devEco), { mode: 0o600 }),
        writeFile(devicePolicy, harmonyProcessProfile(root, this.config.devEco, true), { mode: 0o600 })]);
      if (!this.output) {
        const state = await privateDirectory(join(this.workspace.root, '.dsh'));
        const runs = await privateDirectory(join(state, 'harmony-runs'));
        this.output = await mkdtemp(join(runs, 'run-'));
      }
      const output = this.output;
      const capture = async (name: string, data: string | Buffer) => {
        await gate.check();
        this.verifyProject();
        if (await realpath(output) !== output) throw new OperationError('conflict');
        const path = join(output, name);
        await writeFile(path, data, { flag: 'wx', mode: 0o600 });
        return path;
      };
      const command = (argv: string[], device = false, timeout = 120000) => harmonyCommand(this.runtime, {
        argv, cwd: device ? root : join(root, 'project'), root, devEco: this.config.devEco,
        policy: device ? devicePolicy : buildPolicy, timeout, signal: gate.signal,
        check: async () => { await gate.check(); this.verifyProject(); },
      });
      return await use(root, capture, command);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }

  private build(gate: WorkGate): Promise<BuildReceipt> {
    this.buildTask ??= this.inRunner<BuildReceipt>(gate, async (root, capture, command) => {
      const { devEco, product, module, bundle, ability } = this.config;
      const tools = harmonyToolchain(devEco);
      const project = join(root, 'project'), packages = join(project, 'node_modules/@ohos');
      await copyProject(this.project.root, project, gate.signal);
      await mkdir(packages, { recursive: true });
      await Promise.all([symlink(tools.core, join(packages, 'hvigor')), symlink(tools.plugin, join(packages, 'hvigor-ohos-plugin'))]);
      const start = Date.now();
      const outcome = await command([tools.node, tools.hvigor, '--mode', 'module',
        '-p', `product=${product}`, '-p', `module=${module}@default`, '-p', 'buildMode=debug', 'assembleHap', '--no-daemon']);
      const log = await capture('hvigor.log', outcome.output);
      const info = { exitCode: outcome.exitCode, durationMs: Date.now() - start, log };
      if (outcome.exitCode !== 0 || !outcome.complete) return { ...info, error: 'Hvigor build failed or was interrupted' };
      const hap = join(project, module, 'build', product, 'outputs', 'default', `${module}-default-unsigned.hap`);
      try {
        const file = await lstat(hap);
        if (!file.isFile() || file.nlink !== 1 || await realpath(hap) !== hap || file.size > 256 * 1024 * 1024)
          throw new Error('Unexpected HAP path');
        const result = await command(['/usr/bin/unzip', '-p', hap, 'module.json']);
        if (result.exitCode !== 0 || !result.complete) throw new Error('HAP manifest unavailable');
        const data = JSON.parse(result.output);
        if (data.app?.bundleName !== bundle || data.module?.name !== module || data.module?.mainElement !== ability)
          throw new Error('Generated HAP application identity differs from the approved project');
        const bytes = await readFile(hap);
        return { ...info, hap: await capture(basename(hap), bytes), sha256: createHash('sha256').update(bytes).digest('hex') };
      } catch (error) {
        gate.signal.throwIfAborted();
        return { ...info, error: error instanceof Error ? error.message : 'HAP verification failed' };
      }
    });
    return this.buildTask;
  }

  private async verify(gate: WorkGate) {
    const { device, devEco } = this.config;
    if (!device) throw new OperationError('unavailable');
    const build = await this.build(gate);
    const { hap, sha256 } = build;
    if (!hap || !sha256) return this.record(build);
    if (activeDevices.has(device.port)) return this.record(build, {
      target: `127.0.0.1:${device.port}`, installed: false, launched: false, pages: [], error: 'The approved emulator is busy',
    });
    activeDevices.add(device.port);
    try {
      const report = await this.inRunner(gate, async (root, capture, command) => {
        const staged = join(root, 'candidate.hap');
        const file = await lstat(hap);
        if (!file.isFile() || file.nlink !== 1 || await realpath(hap) !== hap || file.size > 256 * 1024 * 1024)
          throw new OperationError('conflict');
        const bytes = await readFile(hap);
        if (createHash('sha256').update(bytes).digest('hex') !== sha256) throw new OperationError('conflict');
        await writeFile(staged, bytes, { flag: 'wx', mode: 0o600 });
        const hdc = harmonyToolchain(devEco).hdc;
        return smokeHarmony(this.config, staged, root,
          args => command([hdc, '-s', '127.0.0.1:8710', '-t', `127.0.0.1:${device.port}`, ...args], true, 30000),
          capture, gate.signal);
      });
      return this.record(build, report);
    } finally { activeDevices.delete(device.port); }
  }

  private async record(build: BuildReceipt, device?: HarmonyDeviceReceipt): Promise<HarmonyReceipt> {
    if (!this.output || await realpath(this.output) !== this.output) throw new OperationError('conflict');
    const status = device ? (device.installed && device.launched && !device.error &&
      device.pages.length === this.config.device?.scenarios.length && device.pages.every(page => page.passed) ? 'verified' : 'failed')
      : build.hap ? 'built' : 'failed';
    const receipt = join(this.output, device ? 'device-receipt.json' : 'build-receipt.json');
    const result = { project: this.config.projectName, status, build, ...(device ? { device } : {}), receipt } as const;
    await writeFile(receipt, `${JSON.stringify(result, null, 2)}\n`, { mode: 0o600, flag: 'wx' })
      .catch(error => { if (error.code !== 'EEXIST') throw error; });
    if (!this.latest?.device || device) this.latest = result;
    return result;
  }
}
