// Docker Desktop integration for the signed, temporary Desktop Host profile.
// The user's Docker context and CLI config remain read-only.
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, realpath, readdir, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { connect } from '../../lib/host/bot-computer/io.js';
import { hash } from '../../lib/host/bot-computer/protocol.js';

const run = (args, env = process.env) =>
  execFileSync('docker', args, { env, encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
export async function prepareLocalDocker(env) {
  const uri = run(['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}']);
  assert.equal(uri, `unix://${join(process.env.HOME, '.docker/run/docker.sock')}`);
  const socket = await realpath(uri.slice(7));
  const testHome = join(env.HOME, '.docker');
  await mkdir(join(testHome, 'run'), { recursive: true });
  await symlink(socket, join(testHome, 'run/docker.sock'));
  await mkdir(join(testHome, 'cli-plugins'));
  await symlink(
    await realpath(join(process.env.HOME, '.docker/cli-plugins/docker-buildx')),
    join(testHome, 'cli-plugins/docker-buildx')
  );
  run(['context', 'create', 'fixture', '--docker', `host=${uri}`], env);
  run(['context', 'use', 'fixture'], env);
  assert.equal(run(['info', '--format', '{{.ID}}'], env), run(['info', '--format', '{{.ID}}']));
}
export async function computers(dir) {
  const root = join(dir, 'bots/computers');
  const items = await readdir(root).catch(() => []);
  const found = [];
  for (const instance of items.filter((s) => /^[a-f0-9]{32}$/.test(s))) {
    const folder = join(root, instance);
    const settings = JSON.parse(await readFile(join(folder, 'manager.json'), 'utf8'));
    assert.equal(settings.instance, instance);
    const filter = `label=io.dsh.bot-computer=${instance}`;
    const request = (action) => connect(folder, settings.token, instance, action);
    found.push({
      snapshot: () => request({ kind: 'status' }),
      async verifyManagerDirectory() {
        const { pid } = JSON.parse(await readFile(join(folder, 'state.json'), 'utf8'));
        assert.ok(Number.isInteger(pid) && pid > 1);
        const lines = execFileSync('/usr/sbin/lsof', ['-nP', '-a', '-p', String(pid), '-d', 'cwd', '-Fn'], {
          encoding: 'utf8',
          timeout: 15000,
        });
        assert.ok(
          lines.split('\n').includes(`n${await realpath(folder)}`),
          'detached manager must outlive desktop installation upgrades'
        );
      },
      request,
      runners: () =>
        run(['ps', '-q', '--no-trunc', '--filter', filter, '--filter', 'label=io.dsh.bot-computer.role=runner']),
      async shutdown() {
        // A failed UI assertion can leave the manager mid-build. Wait for it to
        // accept control commands before inspecting or removing its volumes.
        for (let i = 0; i < 300; i++) {
          const status = await request({ kind: 'status' }).catch(() => null);
          if (status?.state !== 'preparing') break;
          await delay(1000);
        }
        const status = await request({ kind: 'status' }).catch(() => null);
        if (status) await request({ kind: 'control', op: 'shutdown' });
        for (let i = 0; i < 60 && run(['ps', '-aq', '--filter', filter]); i++) await delay(200);
        assert.equal(run(['ps', '-aq', '--filter', filter]), '');
        const volumeNames = run(['volume', 'ls', '-q', '--filter', filter]).split('\n').filter(Boolean);
        for (const volume of volumeNames) {
          assert.ok(volume.startsWith(`dsh-bot-${instance}-`));
          const key = volume.slice(`dsh-bot-${instance}-`.length);
          const owner = run(['volume', 'inspect', '--format', '{{index .Labels "io.dsh.bot-computer.owner"}}', volume]);
          assert.equal(owner, hash(settings.token + key));
          run(['volume', 'rm', volume]);
        }
      },
    });
  }
  return found;
}
