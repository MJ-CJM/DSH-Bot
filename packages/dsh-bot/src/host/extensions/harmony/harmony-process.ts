import type { Context } from '@deepseek-ai/cordis';
import { join } from 'node:path';

const sandbox = '/usr/bin/sandbox-exec';
const readOnlySystem = ['/System', '/usr/lib', '/usr/share', '/usr/bin', '/usr/sbin', '/bin', '/Library/Apple', '/private/var/db/timezone'];
const systemDevices = ['/dev/null', '/dev/urandom', '/dev/random', '/dev/zero'];

export function harmonyProcessProfile(root: string, devEco: string, device = false) {
  const directories = [root, devEco, ...readOnlySystem];
  const literals = systemDevices.map(path => `(literal ${JSON.stringify(path)})`).join(' ');
  const rules = directories.map(path => `(subpath ${JSON.stringify(path)})`).join(' ');
  const network = device ? '(allow network-outbound (remote tcp "localhost:8710"))' : '';
  return `(version 1)
(deny default)
(import "system.sb")
(allow process-exec process-fork sysctl-read)
(deny mach-lookup (xpc-service-name-prefix ""))
(allow file-read-metadata file-test-existence (path-ancestors ${JSON.stringify(root)}) (path-ancestors ${JSON.stringify(devEco)}))
(allow file-read* file-test-existence file-map-executable ${rules} ${literals})
(allow file-write* (subpath ${JSON.stringify(root)}) (literal "/dev/null"))
(deny file-write* (literal ${JSON.stringify(join(root, 'build.sb'))}) (literal ${JSON.stringify(join(root, 'device.sb'))}))
(deny network*)
${network}
`;
}

export interface HarmonyCommandResult { exitCode: number | null; output: string; complete: boolean }
export async function harmonyCommand(runtime: Context['subprocess'], options: {
  policy: string; argv: string[]; cwd: string; root: string; devEco: string;
  timeout: number; signal: AbortSignal; check(): Promise<void>; maxOutput?: number;
}): Promise<HarmonyCommandResult> {
  const deadline = AbortSignal.timeout(options.timeout);
  const signal = AbortSignal.any([deadline, options.signal]);
  await options.check();
  signal.throwIfAborted();
  const home = join(options.root, 'home');
  const nodeModules = join(options.root, 'project/node_modules');
  const env = {
    ...Object.fromEntries(Object.keys(process.env).map(key => [key, undefined])),
    LANG: 'C', HOME: home, TMPDIR: `${join(options.root, 'tmp')}/`,
    PATH: [join(options.devEco, 'tools/node/bin'), join(options.devEco, 'tools/ohpm/bin'), '/usr/bin', '/bin'].join(':'),
    NODE_PATH: nodeModules, DEVECO_SDK_HOME: join(options.devEco, 'sdk'), JAVA_HOME: join(options.devEco, 'jbr/Contents/Home'),
  };
  const maxBytes = options.maxOutput ?? 64 * 1024;
  const handle = runtime.spawn({
    argv: [sandbox, '-f', options.policy, ...options.argv],
    cwd: options.cwd, env, signal, graceMs: 500,
    stdio: { stdin: 'ignore', stdout: { maxBytes }, stderr: { maxBytes } },
  });
  let result: HarmonyCommandResult;
  let stopped = false;
  try {
    const exit = await handle.done;
    const stdout = handle.collected.stdout?.readFrom(0);
    const stderr = handle.collected.stderr?.readFrom(0);
    options.signal.throwIfAborted();
    const errors = stderr?.text ? `\n${stderr.text}` : '';
    result = { exitCode: exit.exitCode, output: `${stdout?.text ?? ''}${errors}`,
      complete: !deadline.aborted && !!stdout && !!stderr && !stdout.lossy && !stderr.lossy };
  } finally {
    handle.terminate();
    stopped = await handle.waitForExit(AbortSignal.timeout(2000)).catch(() => false);
  }
  if (!stopped) throw new Error('HarmonyOS command did not shut down');
  return result;
}

export function harmonyToolchain(devEco: string) {
  const hvigorDir = join(devEco, 'tools/hvigor');
  return {
    node: join(devEco, 'tools/node/bin/node'),
    hvigor: join(hvigorDir, 'hvigor/bin/hvigor.js'),
    plugin: join(hvigorDir, 'hvigor-ohos-plugin'),
    core: join(hvigorDir, 'hvigor'),
    hdc: join(devEco, 'sdk/default/openharmony/toolchains/hdc'),
  };
}
