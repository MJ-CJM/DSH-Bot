import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

// Exact candidates share the same public workspace and subprocess contracts.
export const desktop040Versions = Object.freeze(['0.4.0-rc.1', '0.4.0-rc.2']);

function cliVersion() {
  assert.equal(process.env.DSH_HOME, resolve('.dsh-dev'));
  return execFileSync(resolve('scripts/dsh'), ['--version'], { encoding: 'utf8', timeout: 30000 }).trim();
}

// A desktop compatibility run selects a CLI, never the user's profile.
export function desktop040(selected) {
  if (selected !== 'desktop040') return [];
  const cli = process.env.DSH_BOT_DSH_BIN;
  assert.ok(cli, 'Set DSH_BOT_DSH_BIN to the desktop CLI');
  const version = cliVersion();
  assert.ok(desktop040Versions.includes(version), `Unexpected desktop CLI ${version}`);
  return [{ id: selected, version, cli }];
}

export function selectFixtureCli(selected) {
  assert.equal(process.env.DSH_HOME, resolve('.dsh-dev'));
  const [desktop] = desktop040(selected);
  if (desktop) return;
  process.env.DSH_BOT_DSH_BIN = selected === 'rc2' ? resolve('.dsh-dev/proactive-bot/host-runtime/node_modules/.bin/dsh')
    : '/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh';
}

// Preserve the pinned development runtime unless this suite opts in to the
// isolated desktop CLI. Record the version that actually ran each fixture.
export function proactiveRuntime(selected = process.env.DSH_BOT_PROACTIVE_RUNTIME ?? 'rc2') {
  assert.equal(process.env.DSH_HOME, resolve('.dsh-dev'));
  const [desktop] = desktop040(selected);
  assert.ok(desktop || selected === 'rc2', 'Unknown proactive fixture runtime');
  if (desktop) return desktop.version;
  const version = cliVersion();
  assert.equal(version, '0.2.1-rc.2');
  return version;
}
