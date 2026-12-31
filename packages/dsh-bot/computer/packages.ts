import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { z } from 'zod';
import { ensure, hash, id, type ManagerInit, type Plan } from '../src/host/bot-computer/protocol.js';
import { checksum, type ToolProgress, type ToolSet, type PackageRequest } from '../src/shared/computer.js';
import type { Engine, Running } from './engine.js';

const probe = z.strictObject({ versions: z.string().max(6000), bytes: z.int().positive(), lock: checksum });
const resource = z.strictObject({
  request: z.string().regex(/^[a-f0-9]{32}$/),
  kind: z.enum(['python', 'wheel', 'npm', 'cli']),
  path: z.string().max(1024),
});
type Resource = z.infer<typeof resource>;

export function source(req: Resource, config: ManagerInit, packages: PackageRequest[]) {
  const { path, kind } = req;
  const match = config.cli.find(c => c.name === path);
  if (kind === 'cli') {
    ensure(match && packages.some(p => p.kind === 'cli' && p.name === path), 'source');
    return { url: match.url, digest: match.sha256 };
  }
  ensure(!path.includes('..') && !path.includes('\\') && !path.includes('//'), 'source');
  const python = new URL(config.pythonIndex);
  const npm = new URL(config.npmIndex);
  if (kind === 'python') {
    ensure(/^\/simple\/[a-z0-9._-]+\/?$/i.test(path), 'source');
    return { url: new URL(path, python.origin).href };
  }
  if (kind === 'wheel') {
    ensure(/^\/packages\/[a-f0-9/]+\/[a-z0-9_.+-]+\.whl(?:\.metadata)?$/i.test(path), 'source');
    return {
      url: new URL(path, python.hostname === 'pypi.org' ? 'https://files.pythonhosted.org' : python.origin).href,
    };
  }
  ensure(
    /^\/(?:@[a-z0-9._-]+(?:%2f|\/))?[a-z0-9_~-][a-z0-9._~-]*(?:\/-\/[A-Za-z0-9_.+-]+\.tgz)?$/i.test(path),
    'source'
  );
  return { url: new URL(path, npm.origin).href };
}
export async function limitedBody(response: Response, budget: { left: number }) {
  ensure(response.ok && response.body, 'download');
  const chunks: Buffer[] = [];
  for await (const data of response.body) {
    budget.left -= data.length;
    ensure(budget.left >= 0, 'budget');
    chunks.push(Buffer.from(data));
  }
  return Buffer.concat(chunks);
}
async function transfer(child: Running, req: Resource, data?: Buffer) {
  for (let at = 0; data && at < data.length; at += 65536) {
    const chunk = data.subarray(at, at + 65536).toString('base64');
    const input = child.child.stdin;
    if (!input.write(`${JSON.stringify({ request: req.request, chunk })}\n`)) {
      await once(input, 'drain', { signal: AbortSignal.timeout(10000) });
    }
  }
  child.child.stdin.write(`${JSON.stringify({ request: req.request, last: true, error: !data })}\n`);
}
async function stage(engine: Engine, key: string, packages: PackageRequest[], verify: boolean, signal: AbortSignal) {
  signal.throwIfAborted();
  const running = await engine.launch(verify ? 'verify' : 'install', key);
  const cancel = () => {
    void running.close().catch(() => {});
  };
  signal.addEventListener('abort', cancel, { once: true });
  const pending = new Set<Promise<void>>();
  const ended = new AbortController();
  void running.done.then(() => ended.abort());
  const lifetime = AbortSignal.any([signal, ended.signal]);
  const budget = { left: engine.config.settings.downloadMiB * 1024 * 1024 };
  let failure: unknown;
  let data: unknown;
  async function get(req: Resource) {
    try {
      signal.throwIfAborted();
      const { url, digest } = source(req, engine.config, packages);
      const headers = {
        accept:
          req.kind === 'python'
            ? 'text/html'
            : req.kind === 'npm' && !url.endsWith('.tgz')
              ? 'application/vnd.npm.install-v1+json'
              : '*/*',
      };
      // Registry GETs are side-effect free. Keep byte charges from incomplete
      // transfers and stop as soon as the installer exits or loses its lease.
      let body: Buffer | undefined;
      for (let attempt = 0; attempt < 2; attempt++) {
        lifetime.throwIfAborted();
        try {
          const response = await fetch(url, {
            headers,
            signal: AbortSignal.any([lifetime, AbortSignal.timeout(25000)]),
            redirect: 'error',
          });
          if (!response.ok) {
            await response.body?.cancel();
            if (response.status >= 500 && attempt === 0) continue;
            throw new Error('computer-download');
          }
          body = await limitedBody(response, budget);
          break;
        } catch (error) {
          lifetime.throwIfAborted();
          const transient = error instanceof TypeError || (error instanceof Error && error.name === 'TimeoutError');
          if (!transient) throw error;
          // Keep raw URLs and network diagnostics out of the user-facing receipt.
          if (attempt > 0) throw new Error('computer-download', { cause: error });
        }
      }
      ensure(body, 'download');
      ensure(!digest || hash(body) === digest, 'integrity');
      await transfer(running, req, body);
    } catch (err) {
      failure ??= err;
      if (!lifetime.aborted) await transfer(running, req).catch(() => {});
    }
  }
  try {
    signal.throwIfAborted();
    running.child.stdin.write(`${JSON.stringify({ packages, verify })}\n`);
    for await (const line of createInterface({ input: running.child.stdout })) {
      ensure(line.length < 50000, 'install');
      const packet = JSON.parse(line);
      if (packet.data) {
        data = packet.data;
        running.child.stdin.end();
        continue;
      }
      ensure(!verify && !data && pending.size < 32, 'source');
      const p = get(resource.parse(packet));
      pending.add(p);
      void p.finally(() => pending.delete(p));
    }
    await Promise.all(pending);
    signal.throwIfAborted();
    if (failure) throw failure;
    ensure((await running.done) === 0 && data, 'install');
    return { data, bytes: engine.config.settings.downloadMiB * 1024 * 1024 - budget.left };
  } finally {
    signal.removeEventListener('abort', cancel);
    await running.close();
  }
}
const pythonName = (s: string) => s.toLowerCase().replace(/[-_.]+/g, '-');

// The original request can omit a version. Resolve only a direct dependency,
// using the pip freeze / npm lock entries recorded by the installer. The last
// line of the length-limited list may be a prefix of a longer version.
function resolvedVersion(p: Exclude<PackageRequest, { kind: 'cli' }>, versions: string) {
  const lines = versions.split('\n');
  if (versions.length >= 6000) lines.pop();
  const found: string[] = [];
  for (const line of lines) {
    if (p.kind === 'python') {
      const match = /^([a-z0-9._-]+)==([^\s=]+)$/i.exec(line);
      if (match?.[1] && match[2] && pythonName(match[1]) === pythonName(p.name)) found.push(match[2]);
    } else if (line.startsWith(`${p.name}@`)) {
      found.push(line.slice(p.name.length + 1));
    }
  }
  return found.length === 1 ? found[0] : undefined;
}

export function satisfies(wanted: PackageRequest[], installed: PackageRequest[], versions: string) {
  return wanted.every(p =>
    installed.some(q => {
      if (p.kind !== q.kind) return false;
      if (p.kind === 'cli' || q.kind === 'cli') return p.name === q.name;
      const same = p.kind === 'python' ? pythonName(p.name) === pythonName(q.name) : p.name === q.name;
      return same && (!p.version || (q.version ?? resolvedVersion(p, versions)) === p.version);
    })
  );
}
export async function prepareTools(
  engine: Engine,
  plan: Plan,
  tools: ToolSet[],
  allowed: boolean,
  signal: AbortSignal,
  onPrepare?: (kind: ToolProgress['kind']) => Promise<void>
) {
  const settings = engine.config.settings;
  if (!plan.packages.length) return;
  const sourceFor = (packages: PackageRequest[]) =>
    hash(
      JSON.stringify([
        engine.config.pythonIndex,
        engine.config.npmIndex,
        packages.filter(p => p.kind === 'cli').map(p => engine.config.cli.find(c => c.name === p.name)),
      ])
    );
  const matching = tools.filter(
    t => t.source === sourceFor(t.packages) && satisfies(plan.packages, t.packages, t.versions)
  );
  const ready = matching.findLast(t => t.image === engine.image || (t.runtime && t.runtime === engine.toolRuntime));
  if (ready) {
    await onPrepare?.('verify');
    const actual = probe.parse((await stage(engine, ready.id, ready.packages, true, signal)).data);
    ensure(ready.lock === actual.lock && ready.versions === actual.versions, 'integrity');
    return ready;
  }
  ensure(allowed && settings.install, 'installation-denied');
  const space = settings.toolsMiB * 1024 * 1024 - tools.reduce((n, item) => n + item.bytes, 0);
  ensure(space > 0 && tools.length < 100, 'budget');
  const key = id();
  // On an incompatible base, reproduce the prior set in a fresh volume.
  // Never publish a changed dependency graph as a successful migration.
  const prior = matching.at(-1);
  const packages = prior?.packages ?? plan.packages;
  await onPrepare?.('install');
  try {
    const install = await stage(engine, key, packages, false, signal);
    const { lock } = z.strictObject({ lock: checksum }).parse(install.data);
    ensure(!prior || prior.lock === lock, 'integrity');
    const check = probe.parse((await stage(engine, key, packages, true, signal)).data);
    ensure(check.lock === lock, 'integrity');
    ensure(check.bytes <= space, 'budget');
    signal.throwIfAborted();
    return {
      id: key,
      packages,
      runtime: engine.toolRuntime,
      source: sourceFor(packages),
      downloadBytes: install.bytes,
      ...check,
      reason: plan.reason,
      installed: Date.now(),
      image: engine.image,
    };
  } catch (e) {
    await engine.forgetCandidate(key).catch(() => {});
    throw e;
  }
}
