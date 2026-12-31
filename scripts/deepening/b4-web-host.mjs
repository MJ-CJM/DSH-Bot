import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { createServer } from 'node:http';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { auditArtifact, auditInstalled, sha256 } from '../p34-artifact.mjs';

// A browser can exit before its platform helpers release inherited pipes.
// Bound shutdown, always release the local listener and fail the run on timeout.
export async function closeWebFixture(browser, host, timeoutMs = 30_000) {
  let timer;
  try {
    if (browser) await Promise.race([
      browser.close(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Timed out closing the fixture browser')), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    await host?.stop();
  }
}

/** Real DSH Web profile and shipped Client; all data and credentials paths are isolated under .dsh-dev. */
export async function webHost(dir, suite, artifact, fixturePath, fixtureConfig = [], { offline = true, mockRoute, localModelFixture = false, mockModel = true, artifactAudit, preserveProfile = false, compatArtifact, additionalBundles = [], seedProfile, nativeAccountHomes, hostTimeoutMs = 300000, hostShutdownMs = 30_000 } = {}) {
  const root = process.cwd(), commands = [], profile = 'b4-browser';
  const env = { PATH: process.env.PATH, USER: nativeAccountHomes ? process.env.USER : 'synthetic', SHELL: process.env.SHELL,
    ...(process.env.DSH_BOT_DSH_BIN ? { DSH_BOT_DSH_BIN: process.env.DSH_BOT_DSH_BIN } : {}),
    ...(nativeAccountHomes && { CODEX_HOME: nativeAccountHomes.codex, ...(nativeAccountHomes.claude && { CLAUDE_CONFIG_DIR: nativeAccountHomes.claude }) }),
    HOME: nativeAccountHomes?.home ?? resolve(dir, 'environment-home'), DSH_HOME: resolve(dir, 'home'), TMPDIR: resolve(dir, 'tmp'),
    DSH_AGENTS_HOME: resolve(dir, 'agents-home'), XDG_STATE_HOME: resolve(dir, 'state'),
    DSH_TELEMETRY_DISABLED: '1', pnpm_config_offline: String(offline),
    pnpm_config_store_dir: resolve(root, '.dsh-dev/pnpm-store'), pnpm_config_cache_dir: resolve(root, '.dsh-dev/pnpm-cache') };
  await mkdir(env.HOME, { recursive: true }); await mkdir(env.TMPDIR, { recursive: true });
  let count = 0, startupMs, finishHost;
  const server = createServer(async (req, res) => {
    if (req.url?.startsWith('/v1/') && mockRoute) {
      try { await mockRoute(req, res); }
      catch { res.writeHead(400).end(); }
      return;
    }
    let body = ''; for await (const chunk of req) body += chunk;
    assert.equal(req.url, '/capture'); JSON.parse(body); count++;
    res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}');
  });
  await new Promise((accept, reject) => {
    server.once('error', reject); server.listen(0, '127.0.0.1', accept);
  });
  env.DP_MOCK_PORT = String(server.address().port); env.DP_NETWORK_RECEIPT = resolve(dir, 'network-denials.jsonl');
  const endpoint = `http://127.0.0.1:${server.address().port}/capture`;
  if (localModelFixture) {
    assert.ok(mockRoute && !nativeAccountHomes && offline);
    env.LOCAL_MODEL_API_KEY = 'isolated-acceptance';
    await mkdir(resolve(env.HOME, '.qwen'), {recursive:true});
    await writeFile(resolve(env.HOME,'.qwen/settings.json'),JSON.stringify({
      security:{auth:{selectedType:'openai'}}, model:{name:'first'},
      modelProviders:{openai:['first','second'].map(id=>({id,envKey:'LOCAL_MODEL_API_KEY',baseUrl:new URL(endpoint).origin+'/v1'}))}
    }),{flag:'wx',mode:0o600});
  }
  async function command(args, label, live = false) {
    const started = Date.now();
    const child = spawn(resolve(root, 'scripts/dsh'), args, { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '', closed = false, timedOut = false, spawnError;
    for (const stream of [child.stdout, child.stderr]) stream.on('data', b => { output += b; });
    const done = new Promise(accept => {
      child.on('error', error => { spawnError = error.code ?? 'child-error'; });
      child.once('close', (code, signal) => {
        closed = true;
        clearTimeout(timer);
        accept({ code, signal });
      });
    });
    const expire = () => {
      timedOut = true;
      child.kill('SIGKILL');
      // A helper may keep an inherited pipe open after the CLI itself exits.
      child.stdout.destroy();
      child.stderr.destroy();
    };
    let timer = setTimeout(expire, live ? hostTimeoutMs : 90000);
    const save = async (intentionalCrash = false, shutdownStart) => {
      const { code, signal } = await done;
      const receipt = { args, label, code, signal, timedOut, spawnError, durationMs: Date.now() - started,
        ...(live && { startupMs, intentionalCrash, shutdownMs: Date.now() - shutdownStart }) };
      await writeFile(resolve(dir, `${label}.log`), output.replace(/([?&]token=)[^\s&"'<>]+/g, '$1[redacted]'));
      commands.push(receipt);
      const expected = intentionalCrash ? code === null && signal === 'SIGKILL' : code === 0 && !signal;
      assert.ok(expected && !timedOut && !spawnError,
        `${live ? 'Host shutdown failed' : label + ' failed'}: code=${code}, signal=${signal}, timedOut=${timedOut}, error=${spawnError ?? 'none'}. See ${label}.log`);
      return receipt;
    };
    if (!live) return save();
    // One owner must finish writing host.log before the fixture can copy,
    // rename or restore this directory. Only the explicit crash path accepts a kill.
    let finishing;
    finishHost = (crash = false) => {
      if (finishing) return finishing;
      const shutdownStart = Date.now();
      clearTimeout(timer);
      const intentionalCrash = crash && !closed && !timedOut && child.kill('SIGKILL');
      if (!closed && !timedOut) {
        timer = setTimeout(expire, hostShutdownMs);
        if (!crash) child.kill('SIGTERM');
      }
      finishing = save(intentionalCrash, shutdownStart);
      return finishing;
    };
    const deadline = Date.now() + 60000;
    while (!closed && !/B4_WEB_(READY|FAILED)/.test(output) && Date.now() < deadline) await delay(50);
    startupMs = Date.now() - started;
    assert.match(output.replace(/([?&]token=)[^\s&"'<>]+/g, '$1[redacted]'), /B4_WEB_READY/, `Host fixture failed: ${dir}`);
    const url = output.match(/dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?token=[^\s]+)/)?.[1];
    assert.ok(url); return url;
  }
  let stopping;
  const stop = () => stopping ??= (async () => {
    try { await finishHost?.(); }
    finally {
      const closed = new Promise(accept => server.close(accept));
      server.closeAllConnections();
      await closed;
      await writeFile(resolve(dir, 'commands.json'), JSON.stringify(commands, null, 2));
    }
  })();
  try {
    if (seedProfile) {
      // Share unchanged dependency blocks on copy-on-write filesystems while keeping each profile independent.
      await cp(seedProfile, resolve(env.DSH_HOME, 'profiles', profile), {
        recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE,
      });
    } else if (!preserveProfile) {
      await command(['--profile', profile, '--from-default-profile', 'web', '--dump-config'], 'initialize');
      await command(['plugin', '--profile', profile, 'add', artifact ?? resolve(root, 'packages/dsh-bot')], 'install');
      for (const [index, bundle] of additionalBundles.entries()) await command(['plugin', '--profile', profile, 'add', bundle], 'install-executor-' + index);
      if (compatArtifact) {
        await command(['plugin', '--profile', profile, 'add', resolve(compatArtifact)], 'install-compat');
        const path = resolve(env.DSH_HOME, 'profiles', profile, 'package.json');
        const manifest = JSON.parse(await readFile(path, 'utf8'));
        const bundles = ['@deepseek-ai/dsh-base', 'dsh-bot-web-app', 'dsh-botgroup'];
        assert.deepEqual(manifest.dsh.profile.bundles.filter(name => name !== '@deepseek-ai/dsh-web-app').sort(), [...bundles].sort());
        manifest.dsh.profile.bundles = bundles;
        await writeFile(path, JSON.stringify(manifest, null, 2) + '\n');
      }
    }
    if (artifact) {
      if (artifactAudit) assert.equal(sha256(await readFile(artifact)), artifactAudit.sha256, 'The frozen package changed');
      await auditInstalled(env.DSH_HOME, profile, artifactAudit ?? await auditArtifact(root, artifact, dir));
    }
    const fixtureEntries = typeof fixtureConfig === 'function' ? fixtureConfig(new URL(endpoint).origin) : fixtureConfig;
    const patch = [
      '- id: storage-json', '  config:', `    root: ${JSON.stringify(resolve(dir, 'storage'))}`,
      // Deletion fixtures must use the native home boundary. Other suites
      // keep their existing, separately inspected sessions directory.
      '- id: session-persistence-jsonl', '  config:', `    root: ${JSON.stringify(resolve(['group-delete','native-bots-workspace','role-description','group-api'].includes(suite) ? env.DSH_HOME : dir, 'sessions'))}`,
      '- id: credentials-local', '  config:', `    path: ${JSON.stringify(resolve(dir, 'synthetic-credentials.yml'))}`, '    watch: false',
      '- id: dsh-bot', '  config:', '    seedExamples: false', `    dataDir: ${JSON.stringify(resolve(dir, 'bots'))}`,
      ...(mockModel ? ['- id: agent-default-model', '  config:', '    provider: dp-loopback', '    model: fixture'] : []),
      ...['llm-deepseek', 'llm-deepseek-account', 'llm-pi-ai', 'session-title-llm', 'llm-retry',
        'session-log-deepseek', 'session-telemetry-otel', 'desktop-product-telemetry'].flatMap(id => [`- id: ${id}`, '  disabled: true']),
      // Synthetic browser suites do not run desktop automation. Without
      // its native runtime, the web Host can complete its welcome step.
      ...(!nativeAccountHomes && !fixtureEntries.includes('- id: cua-runtime') ? ['- id: cua-runtime', '  disabled: true'] : []),
      ...fixtureEntries,
      '- insert:', '    - id: b4-web-fixture',
      `      name: ${JSON.stringify(fixturePath ?? resolve(root, 'packages/dsh-bot/tests/deepening/b4-web-profile.mjs'))}`,
      '      config:', `        outputDir: ${JSON.stringify(dir)}`, `        endpoint: ${JSON.stringify(endpoint)}`, `        suite: ${suite}`,
    ].join('\n');
    if (!preserveProfile) await writeFile(resolve(env.DSH_HOME, 'profiles', profile, 'cordis.patch.yml'), `${patch}\n`);
    const url = await command(['--profile', profile, '--no-open', '--host', '127.0.0.1', '--port', '0'], 'host', true);
    return { url, env, stop, startupMs, requests: () => count, async crash() {
      assert.ok(!stopping, 'Host is already stopped');
      const receipt = await finishHost(true);
      assert.ok(receipt.intentionalCrash, 'Host exited before the requested crash');
    } };
  } catch (error) {
    try { await stop(); }
    catch (shutdownError) { throw new AggregateError([error, shutdownError], 'Host setup and shutdown failed'); }
    throw error;
  }
}
