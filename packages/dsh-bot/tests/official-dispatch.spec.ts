import type { Context } from '@deepseek-ai/cordis';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { expect, it, vi } from 'vitest';
import { mountOfficial } from '../src/host/external-dispatch/official.js';

const releases = [
  ['0.3.0-rc.2', 'sha512-IBdivO62Qqvb2LBnIwv9/YcqZ04U6VZkXZB0oj7lC6+fqzaFqC4uixcw1aXp9UzrjyvXcPp9rpDNAO2IMIV8tA=='],
  ['0.3.0-rc.1', 'sha512-0FPl2cQjPa715a+tzIbEDLi3FMK3IwQlkgVLU+dqfWEtBqBcfiePi7u/F+s542kcb3ruDe975grTS3ixj/75Jg=='],
  ['0.3.0-rc.3', 'sha512-unreviewed'],
  ['0.3.0-rc.4', 'sha512-pRY8IuVNhvzdg8Tav1AkR/pjULUfp5KxkHyJZeHdXUTFQxP/Hp52Tpx/1Lhu/5MhEw+66i7fLzM1nZ6HwpTmMg=='],
] as const;
for (const [version, integrity] of releases) {

it.each(['old provider', 'wrong lock', 'modified entry', 'missing executor'])(
  'rejects %s before importing a provider on ' + version,
  async scenario => {
    const base = resolve('../../.dsh-dev');
    await mkdir(base, { recursive: true });
    const profileDir = await mkdtemp(join(base, 'official-binding-'));
    const executor = scenario === 'missing executor' ? 'claude-code' : 'codex';
    const name = '@deepseek-ai/dsh-subagent-' + executor;
    const resolution = {
      profileDir, localPackageNames: scenario === 'missing executor' ? [] : [name],
      entries: [{ scope: 'installation', name: '@deepseek-ai/dsh-subagent', version }],
    };
    const ctx = { get: (id: string) => id === 'pluginPackages' ? { resolution } : {} } as unknown as Context;
    const publish = vi.fn();
    try {
      // Missing paths would throw if the corresponding early rejection were skipped.
      if (scenario !== 'missing executor') {
        const root = join(profileDir, 'node_modules', name);
        await mkdir(join(root, 'lib'), { recursive: true });
        await writeFile(join(root, 'package.json'), JSON.stringify({
          name, version: scenario === 'old provider' ? '0.2.2-rc.5' : version, main: 'lib/index.js',
        }));
        const locked = scenario === 'wrong lock' ? 'sha512-incorrect' : integrity;
        await writeFile(join(profileDir, 'pnpm-lock.yaml'), JSON.stringify({
          packages: { [name + '@' + version]: { resolution: { integrity: locked } } },
        }));
        if (scenario === 'modified entry')
          await writeFile(join(root, 'lib/index.js'), 'throw new Error("untrusted provider loaded")');
      }
      const diagnostic = vi.fn();
      expect(await mountOfficial(ctx, executor, undefined, publish, diagnostic)).toBeUndefined();
      const reason = scenario === 'missing executor' ? 'missing' : scenario === 'old provider' ? 'version' :
        version === '0.3.0-rc.3' ? 'unreviewed' : scenario === 'wrong lock' ? 'integrity' : 'entry';
      expect(diagnostic).toHaveBeenLastCalledWith(expect.objectContaining({ reason, host: version }));
      expect(publish).not.toHaveBeenCalled();
    } finally {
      await rm(profileDir, { recursive: true, force: true });
    }
  },
);
}
