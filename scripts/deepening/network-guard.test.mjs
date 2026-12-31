import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { closeWebFixture, webHost } from './b4-web-host.mjs';
import { allowLoopbackFixturePort } from './network-guard.mjs';

test('owned fixture ports permit only exact HTTP loopback and close on disposal', async () => {
  const server = createServer((_request, response) => response.end('offline'));
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const port = server.address().port, url = `http://127.0.0.1:${port}/`;
  let release;
  try {
    assert.throws(() => fetch(url), /DP_NETWORK_BLOCKED/);
    release = allowLoopbackFixturePort(port);
    assert.equal(await (await fetch(url)).text(), 'offline');
    assert.throws(() => fetch(`https://127.0.0.1:${port}/`), /DP_NETWORK_BLOCKED/);
    assert.throws(() => fetch(`http://localhost:${port}/`), /DP_NETWORK_BLOCKED/);
    assert.throws(() => fetch('https://api.github.com/'), /DP_NETWORK_BLOCKED/);
    release(); release = undefined;
    assert.throws(() => fetch(url), /DP_NETWORK_BLOCKED/);
    assert.throws(() => allowLoopbackFixturePort(0), /Invalid fixture port/);
  } finally {
    release?.(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  }
});

test('a stuck browser fails the check and releases the fixture listener', async () => {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const stop = () => new Promise(resolve => server.close(resolve));
  try {
    const browser = { close: () => new Promise(() => {}) };
    await assert.rejects(closeWebFixture(browser, { stop }, 10), /Timed out closing/);
    assert.equal(server.listening, false);
  } finally {
    if (server.listening) await stop();
  }
});

// Exercise the real scripts/dsh child and the same shutdown boundary used
// before a cold restore. Only the DSH executable is a synthetic fixture.
for (const mode of ['clean', 'error', 'deadline', 'crash']) {
  test(`web Host waits for the log and records the actual exit (${mode})`, { skip: process.platform === 'win32' }, async () => {
    const root = resolve('.dsh-dev');
    await mkdir(root, { recursive: true });
    assert.equal(await realpath(root), root);
    const dir = await mkdtemp(join(root, 'web-stop-'));
    const cli = join(dir, 'dsh-test');
    const prior = process.env.DSH_BOT_DSH_BIN;
    try {
      await writeFile(cli, `#!/usr/bin/env node
process.on('SIGTERM', () => {
  if ('${mode}' !== 'deadline') setTimeout(() => {
    process.stdout.write('FINISHED\\n', () => process.exit(${mode === 'error' ? 9 : 0}));
  }, 25);
});
console.log('dsh web: http://127.0.0.1:1/?token=fixture-only B4_WEB_READY');
setInterval(() => {}, 1000);
`, { mode: 0o700 });
      process.env.DSH_BOT_DSH_BIN = cli;
      const host = await webHost(dir, 'shutdown', undefined, undefined, [], {
        preserveProfile: true, hostShutdownMs: mode === 'deadline' ? 100 : 5000,
      });
      const failed = mode === 'error' || mode === 'deadline';
      try {
        if (mode === 'crash') await host.crash();
      } finally {
        if (failed) await assert.rejects(host.stop(), /Host shutdown failed/);
        else await Promise.all([host.stop(), host.stop()]);
      }
      if (mode === 'clean') await assert.rejects(host.crash(), /already stopped/);
      const records = JSON.parse(await readFile(join(dir, 'commands.json'), 'utf8'));
      assert.equal(records.length, 1);
      const [record] = records;
      const killed = mode === 'crash' || mode === 'deadline';
      assert.equal(record.label, 'host');
      assert.equal(record.code, killed ? null : mode === 'error' ? 9 : 0);
      assert.equal(record.signal, killed ? 'SIGKILL' : null);
      assert.equal(record.timedOut, mode === 'deadline');
      assert.equal(record.intentionalCrash, mode === 'crash');
      const log = await readFile(join(dir, 'host.log'), 'utf8');
      assert.doesNotMatch(log, /fixture-only/);
      if (!killed) assert.match(log, /FINISHED/);
      await rename(join(dir, 'host.log'), join(dir, 'previous.log'));
      await writeFile(join(dir, 'host.log'), 'restored', { flag: 'wx' });
      assert.equal(await readFile(join(dir, 'host.log'), 'utf8'), 'restored');
    } finally {
      if (prior === undefined) delete process.env.DSH_BOT_DSH_BIN;
      else process.env.DSH_BOT_DSH_BIN = prior;
      await rm(dir, { recursive: true, force: true });
    }
  });
}
