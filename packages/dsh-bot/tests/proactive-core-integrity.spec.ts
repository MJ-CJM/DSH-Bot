import { appendFile, cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test } from 'vitest';

const { readVerifiedCore } = await import(pathToFileURL(resolve('build/verified-core.mjs')).href) as {
  readVerifiedCore: (directory: string) => Promise<{ verified: Map<string, Buffer> }>;
};

test('verifies original and local bytes independently, including unchanged files and the patch list', async () => {
  const fixture = await mkdtemp(join(tmpdir(), 'dsh-coordinator-'));
  try {
    for (const item of ['vendor', 'core', 'core-patches.json']) {
      await cp(resolve('coordinator', item), join(fixture, item), { recursive: true });
    }
    const { verified } = await readVerifiedCore(fixture);
    const key = 'src/core/evals.ts';
    const original = join(fixture, 'vendor', key);
    const local = join(fixture, 'core/evals.ts');
    const bundled = verified.get(original);
    expect(bundled).toEqual(await readFile(local));
    expect(bundled).not.toEqual(await readFile(original));

    for (const [file, error] of [
      [original, 'Pinned upstream file changed: src/core/evals.ts'],
      [local, 'Local core changed: src/core/evals.ts'],
      [join(fixture, 'core/ids.ts'), 'Local core changed: src/core/ids.ts'],
    ] as const) {
      const bytes = await readFile(file);
      await appendFile(file, '\n');
      await expect(readVerifiedCore(fixture)).rejects.toThrow(error);
      await writeFile(file, bytes);
    }
    const manifest = join(fixture, 'core-patches.json');
    const patches = JSON.parse(await readFile(manifest, 'utf8'));
    await writeFile(manifest, JSON.stringify({ ...patches, revision: 'different' }));
    await expect(readVerifiedCore(fixture)).rejects.toThrow('different upstream revision');
    await writeFile(manifest, JSON.stringify({ ...patches, files: { ...patches.files, 'src/core/extra.ts': patches.files[key] } }));
    await expect(readVerifiedCore(fixture)).rejects.toThrow('Unpinned core patch');
    await writeFile(manifest, JSON.stringify(patches));
    await writeFile(join(fixture, 'core/extra.ts'), 'export {}');
    await expect(readVerifiedCore(fixture)).rejects.toThrow('Core file set changed');
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});
