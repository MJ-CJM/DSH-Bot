import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { dependencySet } from '../src/shared/computer.js';
import { ensure, hash, id } from '../src/host/bot-computer/protocol.js';

const exec = promisify(execFile);
const tools = '/tools';
const python = `${tools}/python/bin/python3`;
const limits = { cwd: tools, timeout: 120000, maxBuffer: 1024 * 1024 };
const pending = new Map<string, { chunks: Buffer[]; finish: (v: Buffer) => void; fail: (err: Error) => void }>();
function ask(kind: string, path: string) {
  const request = id();
  return new Promise<Buffer>((finish, fail) => {
    pending.set(request, { chunks: [], finish, fail });
    process.stdout.write(`${JSON.stringify({ request, kind, path })}\n`);
  });
}
async function verify() {
  const lock = await readFile(`${tools}/lock.json`, 'utf8');
  const data = JSON.parse(lock);
  const packages = dependencySet.parse(data.packages);
  if (packages.some(p => p.kind === 'python')) {
    await exec(python, ['-m', 'pip', 'check'], limits);
    const list = packages.filter(p => p.kind === 'python').map(p => p.name);
    await exec(
      python,
      ['-c', 'import importlib.metadata as m, sys; [m.version(p) for p in sys.argv[1:]]', ...list],
      limits
    );
    if (list.includes('pytest')) await exec(python, ['-m', 'pytest', '--version'], limits);
  }
  if (packages.some(p => p.kind === 'npm'))
    await exec('npm', ['ls', '--offline', '--ignore-scripts', '--depth=0'], limits);
  for (const item of packages) if (item.kind === 'cli') await exec(`${tools}/bin/${item.name}`, ['--version'], limits);
  const size = Number((await exec('du', ['-sb', tools], limits)).stdout.split(/\s/)[0]);
  return { lock: hash(lock), bytes: size, versions: String(data.versions).slice(0, 6000) };
}
async function install(input: unknown) {
  const packages = dependencySet.parse(input);
  const py: string[] = [],
    npm: string[] = [],
    cli: string[] = [];
  for (const entry of packages) {
    if (entry.kind === 'python') py.push(entry.name + (entry.version ? `==${entry.version}` : ''));
    else if (entry.kind === 'npm') npm.push(entry.name + (entry.version ? `@${entry.version}` : ''));
    else cli.push(entry.name);
  }
  // This network namespace only has loopback. The host broker resolves approved
  // package coordinates; neither pip nor npm can connect to the Internet.
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', address);
      const kind = url.pathname.split('/')[1] ?? '';
      const path = url.pathname.slice(kind.length + 1);
      ensure(req.method === 'GET' && ['python', 'wheel', 'npm'].includes(kind), 'source');
      let body = await ask(kind, path);
      if (kind === 'python') {
        res.setHeader('Content-Type', 'text/html');
        body = Buffer.from(body.toString().replaceAll('https://files.pythonhosted.org/', `${address}/wheel/`));
      } else if (kind === 'npm' && !path.endsWith('.tgz')) {
        res.setHeader('Content-Type', 'application/json');
        body = Buffer.from(body.toString().replaceAll('https://registry.npmjs.org/', `${address}/npm/`));
      }
      res.end(body);
    } catch {
      res.writeHead(403).end();
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const sock = server.address();
  ensure(sock && typeof sock === 'object', 'install');
  const address = `http://127.0.0.1:${sock.port}`;
  const versions: string[] = [];
  const files: Record<string, string> = {};
  try {
    if (py.length) {
      await exec('python3', ['-m', 'venv', `${tools}/python`], limits);
      await exec(
        python,
        [
          '-m',
          'pip',
          'download',
          '--disable-pip-version-check',
          '--no-cache-dir',
          '--retries',
          '0',
          '--timeout',
          '60',
          '--only-binary=:all:',
          '--index-url',
          `${address}/python/simple/`,
          '--dest',
          '/tmp/wheels',
          ...py,
        ],
        limits
      );
      for (const filename of (await readdir('/tmp/wheels')).sort()) {
        ensure(filename.endsWith('.whl'), 'wheel');
        files[filename] = hash(await readFile(`/tmp/wheels/${filename}`));
      }
      await exec(
        python,
        [
          '-m',
          'pip',
          'install',
          '--no-index',
          '--no-cache-dir',
          '--only-binary=:all:',
          '--find-links',
          '/tmp/wheels',
          ...py,
        ],
        limits
      );
      versions.push((await exec(python, ['-m', 'pip', 'freeze', '--disable-pip-version-check'], limits)).stdout.trim());
    }
    if (npm.length) {
      await writeFile(`${tools}/package.json`, '{"name":"computer-tools","private":true}');
      await exec(
        'npm',
        [
          'install',
          `--registry=${address}/npm/`,
          '--fetch-retries=0',
          '--no-audit',
          '--no-fund',
          '--ignore-scripts',
          '--save-exact',
          '--replace-registry-host=never',
          ...npm,
        ],
        limits
      );
      const lock = (await readFile(`${tools}/package-lock.json`, 'utf8')).replaceAll(
        `${address}/npm/`,
        'https://registry.npmjs.org/'
      );
      const index = JSON.parse(lock);
      for (const [key, entry] of Object.entries(index.packages) as [string, { version: string; integrity: string }][]) {
        if (!key) continue;
        ensure(/^sha(256|384|512)-/.test(entry.integrity), 'integrity');
        versions.push(`${key.replace(/^node_modules\//, '')}@${entry.version}`);
      }
      files['package-lock.json'] = hash(lock);
      await writeFile(`${tools}/package-lock.json`, lock);
    }
    if (cli.length) await mkdir(`${tools}/bin`);
    for (const name of cli) {
      const binary = await ask('cli', name);
      files[name] = hash(binary);
      await writeFile(`${tools}/bin/${name}`, binary, { mode: 0o755, flag: 'wx' });
      versions.push(`${name} ${files[name]}`);
    }
  } finally {
    server.closeAllConnections();
    server.close();
  }
  const lock = JSON.stringify({ packages, files, versions: versions.join('\n') });
  await writeFile(`${tools}/lock.json`, lock, { flag: 'wx' });
  return { lock: hash(lock) };
}
const reader = createInterface({ input: process.stdin });
let started = false;
reader.on('line', line => {
  const message = JSON.parse(line);
  if (!started) {
    started = true;
    void (message.verify ? verify() : install(message.packages))
      .then(data => process.stdout.write(`${JSON.stringify({ data })}\n`))
      .catch((e: unknown) => {
        console.error(e instanceof Error ? e.message.slice(0, 1500) : 'install failed');
        process.exitCode = 1;
      })
      .finally(() => {
        reader.close();
        process.stdin.pause();
      });
  } else {
    const record = pending.get(message.request);
    if (!record) return;
    if (message.chunk) record.chunks.push(Buffer.from(message.chunk, 'base64'));
    if (message.last) {
      pending.delete(message.request);
      if (message.error) record.fail(new Error('computer-download'));
      else record.finish(Buffer.concat(record.chunks));
    }
  }
});
