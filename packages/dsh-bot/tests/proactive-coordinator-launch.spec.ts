import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Context } from '@deepseek-ai/cordis';
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local';
import { assert, expect, test } from 'vitest';
import { CoordinatorClient } from '../lib/host/proactive/coordinator-client.js';
import { coordinatorEnvironment } from '../src/host/proactive/coordinator-environment.js';

test.each(['SystemRoot', 'SYSTEMROOT', 'systemroot'])('forwards only the Windows system directory (%s) from the host', key => {
  const parent = { [key]: 'D:\\Windows', PATH: 'search path', NODE_OPTIONS: 'host options', GITHUB_TOKEN: 'fixture', DSH_BOT_IPC_KEY: 'old' };
  const env = coordinatorEnvironment('fresh', 'win32', parent);
  expect(env).toStrictEqual({ [key]: 'D:\\Windows', PATH: undefined, NODE_OPTIONS: undefined, GITHUB_TOKEN: undefined, LANG: 'C', DSH_BOT_IPC_KEY: 'fresh' });
  expect(coordinatorEnvironment('fresh', 'darwin', parent)).toStrictEqual({ ...env, [key]: undefined });
});

test('the Host launches the packaged coordinator and reads a fresh Bot’s follow-up state (#71)', async () => {
  const base = fileURLToPath(new URL('../../../.dsh-dev/', import.meta.url));
  await mkdir(base, { recursive: true });
  const home = await mkdtemp(join(await realpath(base), 'coordinator launch-'));
  const ctx = new Context();
  try {
    await ctx.plugin(LocalSubprocessRuntime).await();
    const client = await CoordinatorClient.launch(
      ctx.subprocess, process.execPath, join(home, 'dsh-bot-proactive'), home, 10_000,
    );
    let storeId: string | undefined;
    try {
      const hello = await client.request({ kind: 'hello', installationId: randomUUID(), expectedStoreId: null });
      assert(hello.kind === 'hello', 'The packaged coordinator must complete the startup handshake');
      storeId = hello.storeId;
      const subject = { kind: 'bot', bot: { botId: 'test-bot', botCreatedAt: 1 } } as const;
      expect(await client.request({ kind: 'follow-up-summary', storeId, subject })).toMatchObject({
        kind: 'follow-up-summary', summary: { policy: { subject, localEnabled: false }, rows: [] },
      });
      expect(await client.request({ kind: 'suggestions', storeId, owner: subject.bot }))
        .toMatchObject({ kind: 'suggestions', suggestions: [] });
      expect(await client.request({ kind: 'responsibilities', storeId, owner: subject.bot }))
        .toMatchObject({ kind: 'responsibilities', rows: [] });
    } finally {
      await client.close(storeId);
    }
    await expect(client.process.done).resolves.toMatchObject({ exitCode: 0 });
  } finally {
    try {
      await ctx.fiber.dispose();
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  }
}, 30_000);
