import { spawn } from 'node:child_process';
import { writeFile, open, mkdir } from 'node:fs/promises';
import { constants } from 'node:fs';
import { ensure, hash, material, type Artifact } from '../src/host/bot-computer/protocol.js';
import { readLines } from '../src/host/bot-computer/io.js';

await readLines(async raw => {
  const { plan, files } = material.parse(raw);
  const cwd = '/work/job';
  await mkdir(cwd, { mode: 0o700 });
  for (const file of files) await writeFile(`${cwd}/${file.name}`, file.text, { flag: 'wx' });
  const [cmd, entry] = (
    { python: ['python3', '.work.py'], node: ['node', '.work.cjs'], sh: ['sh', '.work.sh'] } as const
  )[plan.language];
  await writeFile(`${cwd}/${entry}`, plan.script, { flag: 'wx' });
  const child = spawn(cmd, [entry], {
    cwd,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      PATH: '/tools/python/bin:/tools/node_modules/.bin:/tools/bin:/usr/local/bin:/usr/bin:/bin',
      HOME: '/tmp',
      NODE_PATH: '/tools/node_modules',
      LANG: 'C.UTF-8',
      PYTHONDONTWRITEBYTECODE: '1',
      PYTHONNOUSERSITE: '1',
    },
  });
  let stdout = '',
    stderr = '',
    overflow = false;
  child.stdout.setEncoding('utf8').on('data', (v: string) => {
    overflow ||= stdout.length + v.length > 8192;
    stdout = (stdout + v).slice(0, 8192);
  });
  child.stderr.setEncoding('utf8').on('data', (v: string) => {
    stderr = (stderr + v).slice(-4096);
  });
  const code = await new Promise<number>((resolve, reject) => {
    child.on('error', reject).on('close', n => resolve(n ?? 1));
  });
  const artifacts: Artifact[] = [];
  let size = 0;
  // Keep failed test reports too. A missing declared output is a failed
  // verification that the model can correct, not a transport error.
  for (const name of new Set(plan.outputs)) {
    const file = await open(
      `${cwd}/${name}`,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
    ).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return;
      throw error;
    });
    if (!file) continue;
    try {
      const info = await file.stat();
      size += info.size;
      ensure(info.isFile() && info.nlink === 1 && size <= 1024 * 1024, 'output');
      const data = Buffer.alloc(info.size);
      ensure((await file.read(data)).bytesRead === info.size, 'changed');
      artifacts.push({ name, hash: hash(data), base64: data.toString('base64') });
    } finally {
      await file.close();
    }
  }
  process.stdout.write(
    `${JSON.stringify({ code: overflow ? 75 : code, stdout, stderr: overflow ? 'stdout limit' : stderr, artifacts })}\n`
  );
});
