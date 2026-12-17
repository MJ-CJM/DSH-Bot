// Offline ACP capability probe. This is deliberately not a new executable registration.
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import { initializeAcp } from '../packages/dsh-bot/lib/host/external-dispatch/local-agent.js';

assert.equal(process.env.DSH_HOME, resolve('.dsh-dev'));
const tarball = resolve(process.argv[2]);
const integrity = 'EiRheXtFhJkaD2yMVuLO7pSMRuDuLdHLgxZTsTeAJhl3ARxiVQiVMSFxWnxTqVyobq3oTaMl9O9OuEAuZbywzw==';
assert.equal(createHash('sha512').update(readFileSync(tarball)).digest('base64'), integrity);
const cwd = realpathSync(mkdtempSync(resolve(process.env.DSH_HOME, 'acp-probe-')));
try {
  execFileSync('/usr/bin/tar', ['-xf', tarball, '-C', cwd]);
  assert.doesNotMatch(cwd + process.execPath, /["\\\p{Cc}]/u);
  const profile =
    '(version 1)(allow default)(deny network*)(deny file-write*)(deny process-exec)(allow process-exec (literal "' +
    process.execPath +
    '"))(allow file-write* (subpath "' +
    cwd +
    '") (literal "/dev/null"))';
  const child = spawn(
    '/usr/bin/sandbox-exec',
    ['-p', profile, process.execPath, cwd + '/package/cli-entry.js', '--acp'],
    { cwd, env: { HOME: cwd, TMPDIR: cwd, PATH: '/usr/bin:/bin', XDG_CONFIG_HOME: cwd }, stdio: 'pipe' },
  );
  const end = once(child, 'close');
  child.stderr.resume();
  const stop = setTimeout(() => child.kill('SIGKILL'), 15000);
  try {
    const { hello } = await initializeAcp(child, async () => {});
    assert.equal(hello.agentInfo.name, 'qwen-code');
    assert.equal(hello.agentInfo.version, '0.29.8');
    console.log(hello.agentInfo, 'ACP', hello.protocolVersion);
  } finally {
    child.stdin.end();
    const [code] = await end;
    clearTimeout(stop);
    assert.equal(code, 0);
  }
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
