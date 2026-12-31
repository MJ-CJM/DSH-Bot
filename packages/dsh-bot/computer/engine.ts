import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readFile, readdir, rm, stat } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { atomic, load } from '../src/host/bot-computer/io.js';
import { probeDocker, safeEnv } from '../src/host/bot-computer/docker.js';
import { ensure, hash, id, type ManagerInit } from '../src/host/bot-computer/protocol.js';

const exec = promisify(execFile);
const label = 'io.dsh.bot-computer';
const root = dirname(fileURLToPath(import.meta.url));
type Role = 'service' | 'install' | 'verify' | 'runner';
export interface Running {
  child: ChildProcessWithoutNullStreams;
  container: string;
  close: () => Promise<void>;
  done: Promise<number>;
}
const validImage = (raw: string) => /^sha256:[a-f0-9]{64}$/.test(raw);
export class Engine {
  engine = '';
  platform = '';
  image = '';
  toolRuntime = '';
  private endpoint = '';
  private readonly name: string;
  constructor(
    readonly config: ManagerInit,
    readonly dir: string
  ) {
    this.name = `dsh-bot-${config.instance}`;
  }
  private async run(args: string[], timeout = 30000) {
    const { stdout } = await exec(this.config.docker, ['--host', this.endpoint, ...args], {
      timeout,
      env: safeEnv(),
      maxBuffer: 4 * 1024 * 1024,
    });
    return stdout.trim();
  }
  private async verifyImage(img: string, key: string) {
    ensure(validImage(img), 'image');
    const info = JSON.parse(await this.run(['image', 'inspect', '--format', '{{json .}}', img]));
    ensure(
      info.Id === img &&
        info.Config.Labels[`${label}.recipe`] === key &&
        `${info.Os}/${info.Architecture}` === this.platform,
      'image'
    );
    return img;
  }
  private async build() {
    const manifest = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8'));
    const files = ['Dockerfile', 'service.mjs', 'install.mjs', 'runner.mjs', 'llm.json'];
    const hashes = [];
    ensure((await readdir(join(root, 'image'))).length === files.length, 'recipe');
    for (const file of files) {
      const digest = hash(await readFile(join(root, 'image', file)));
      ensure(digest === manifest[`image/${file}`], 'recipe');
      hashes.push(digest);
    }
    // The recipe locks the OS, Node and Python. A change limited to the
    // service or runner need not invalidate a tested, read-only tools volume.
    this.toolRuntime = hash(
      JSON.stringify([this.platform, manifest['image/Dockerfile'], manifest['image/install.mjs']])
    );
    const key = hash(JSON.stringify([this.platform, ...hashes]));
    const cache = join(dirname(this.dir), `image-${hash(this.engine + key)}`);
    const cached = async () => {
      const image = await load<string>(cache);
      if (!image) return;
      try {
        return await this.verifyImage(image, key);
      } catch {
        return;
      }
    };
    const lock = `${cache}.building`;
    const start = Date.now();
    for (;;) {
      const old = await cached();
      if (old) return old;
      try {
        await mkdir(lock, { mode: 0o700 });
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        ensure(Date.now() - start < 1200000, 'build-timeout');
        const st = await stat(lock).catch(() => undefined);
        if (st && Date.now() - st.mtimeMs > 1210000) await rm(lock, { recursive: true, force: true });
        await delay(400);
      }
    }
    try {
      const old = await cached();
      if (old) return old;
      // Docker Desktop can drop the old index when a different profile
      // rebuilds the same recipe under the same mutable tag. The cache and
      // lock are shared by all Bots under this data root, so scope the tag
      // identically. Always launch the verified image ID, never the tag.
      const namespace = hash(dirname(this.dir)).slice(0, 16);
      const tag = `dsh-bot-computer:${key.slice(0, 24)}-${namespace}`;
      await this.run(
        [
          'build',
          '--platform',
          this.platform,
          '--label',
          `${label}.recipe=${key}`,
          '--tag',
          tag,
          '--iidfile',
          join(lock, 'image.id'),
          join(root, 'image'),
        ],
        1200000
      );
      const built = (await readFile(join(lock, 'image.id'), 'utf8')).trim();
      const image = await this.verifyImage(built, key);
      await atomic(cache, image);
      return image;
    } finally {
      await rm(lock, { recursive: true, force: true });
    }
  }
  async prepare() {
    const info = await probeDocker(this.config.docker);
    ensure(!this.config.engine || this.config.engine === info.engine, 'engine');
    this.engine = info.engine;
    this.platform = info.platform;
    this.endpoint = info.endpoint;
    this.image = await this.build();
    const existing = await this.run([
      'ps',
      '-aq',
      '--no-trunc',
      '--filter',
      `label=${label}=${this.config.instance}`,
    ]);
    for (const cid of existing.split('\n').filter(Boolean)) await this.remove(cid);
    await this.volume('vault', !this.config.engine);
  }
  private async remove(cid: string) {
    ensure(/^[a-f0-9]{64}$/.test(cid), 'identity');
    const info = JSON.parse(
      await this.run(['inspect', '--type', 'container', '--format', '{{json .}}', cid])
    );
    ensure(
      info.Id === cid &&
        info.Config.Labels[label] === this.config.instance &&
        info.Config.Labels[`${label}.owner`] === hash(this.config.token),
      'identity'
    );
    await this.run(['rm', '-f', cid]);
  }
  private async volume(key: string, create: boolean) {
    ensure(/^(vault|[a-f0-9]{32})$/.test(key), 'volume');
    const vol = `${this.name}-${key}`;
    const owner = hash(this.config.token + key);
    const inspect = async () =>
      JSON.parse(await this.run(['volume', 'inspect', '--format', '{{json .}}', vol]));
    let v = await inspect().catch(() => undefined);
    if (!v && create) {
      await this.run([
        'volume',
        'create',
        '--label',
        `${label}=${this.config.instance}`,
        '--label',
        `${label}.owner=${owner}`,
        vol,
      ]);
      v = await inspect();
    }
    ensure(
      v?.Name === vol &&
        v.Driver === 'local' &&
        !Object.keys(v.Options ?? {}).length &&
        v.Labels?.[`${label}.owner`] === owner,
      'volume'
    );
    return vol;
  }
  async forgetCandidate(key: string) {
    ensure(key !== 'vault', 'volume');
    const vol = await this.volume(key, false);
    await this.run(['volume', 'rm', vol]);
  }
  async launch(role: Role, tool?: string): Promise<Running> {
    const { settings, instance, token } = this.config;
    // Carve the job's private build directory out of the existing scratch budget.
    // Only the disposable runner needs to execute freshly compiled programs.
    const scratch = Math.min(512, Math.floor(settings.memoryMiB / 2));
    const temp = role === 'runner' ? Math.floor(scratch / 4) : scratch;
    const args = [
      'create',
      '-i',
      '--pull=never',
      '--network=none',
      '--read-only',
      '--cap-drop=ALL',
      '--security-opt=no-new-privileges',
      `--memory=${settings.memoryMiB}m`,
      '--cpus=1',
      '--pids-limit=96',
      '--init',
      '--tmpfs',
      `/tmp:rw,nosuid,nodev,noexec,size=${temp}m,mode=1777`,
      '--user',
      role === 'service' ? '4100:4100' : role === 'install' ? '4101:4101' : '4102:4102',
      '--label',
      `${label}=${instance}`,
      '--label',
      `${label}.owner=${hash(token)}`,
      '--label',
      `${label}.role=${role}`,
      '--name',
      `${this.name}-${role}-${id().slice(0, 12)}`,
    ];
    // npm's background version check can still be waiting on the registry
    // when the installer exits. Only dependency requests belong on this pipe.
    if (role === 'install' || role === 'verify') args.push('--env', 'npm_config_update_notifier=false');
    if (role === 'runner')
      args.push('--tmpfs', `/work:rw,nosuid,nodev,exec,size=${scratch - temp}m,mode=0700,uid=4102,gid=4102`);
    if (role === 'service')
      args.push('--mount', `type=volume,src=${await this.volume('vault', false)},dst=/vault`);
    else if (tool)
      args.push(
        '--mount',
        'type=volume,src=' +
          (await this.volume(tool, role === 'install')) +
          ',dst=/tools' +
          (role === 'install' ? '' : ',readonly')
      );
    args.push(this.image, `/opt/computer/${role === 'verify' ? 'install' : role}.mjs`);
    const cid = await this.run(args);
    ensure(/^[a-f0-9]{64}$/.test(cid), 'identity');
    const child = spawn(this.config.docker, ['--host', this.endpoint, 'start', '-ai', cid], {
      env: safeEnv(),
      stdio: 'pipe',
    });
    child.stdin.on('error', () => {});
    child.stderr.resume();
    const done = new Promise<number>(resolve => {
      child.once('error', () => resolve(125));
      child.once('close', code => resolve(code ?? 125));
    });
    let closing: Promise<void> | undefined;
    const close = () =>
      (closing ??= (async () => {
        try {
          await this.remove(cid);
          await done;
        } catch {
          throw new Error('computer-stop-unconfirmed');
        }
      })());
    return { child, container: cid, done, close };
  }
}
