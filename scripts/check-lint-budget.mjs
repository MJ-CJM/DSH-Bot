import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

// Lint warnings may only go down. Errors already fail `biome lint`; this guards the warning count
// so new code cannot quietly add non-null assertions or similar style debt (review 2026-12-02 E3).
const budget = JSON.parse(readFileSync(new URL('./lint-budget.json', import.meta.url), 'utf8'));
const biome = join(dirname(createRequire(import.meta.url).resolve('@biomejs/biome/package.json')), 'bin', 'biome');
const run = spawnSync(process.execPath, [biome, 'lint', 'packages', '--reporter=json'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
let report;
try {
  report = JSON.parse(run.stdout);
} catch {
  console.error(run.stderr || run.stdout);
  throw new Error('Could not read the Biome JSON report');
}
const { errors, warnings } = report.summary;
if (errors > 0) {
  console.error(`FAIL: ${errors} lint errors (run scripts/pnpm lint for details).`);
  process.exitCode = 1;
} else if (warnings > budget.warnings) {
  console.error(`FAIL: ${warnings} lint warnings exceed the budget of ${budget.warnings}. Fix the new warnings instead of raising the budget.`);
  process.exitCode = 1;
} else {
  const note = warnings < budget.warnings ? ` Lower scripts/lint-budget.json to ${warnings} to lock in the improvement.` : '';
  console.log(`PASS: ${warnings} lint warnings within the budget of ${budget.warnings}.${note}`);
}
