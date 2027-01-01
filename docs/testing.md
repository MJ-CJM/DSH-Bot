# Testing from a clean checkout

Use a supported Node version from `package.json`, then run these commands at the repository root:

```sh
scripts/pnpm install --frozen-lockfile
scripts/pnpm check
```

`check` builds the current source, runs the default Vitest suite, checks TypeScript, and lints the package. `scripts/pnpm test` alone expects that build to exist. No historical tarballs, existing DSH profile, desktop installation, model credentials, or Git history are needed. Test-owned temporary files and synthetic receipts are created under `.dsh-dev/`; existing local data is preserved.

For the separate API probes, run `scripts/pnpm check:spikes` after the commands above. If you only need the probes, run `scripts/pnpm install --frozen-lockfile`, `scripts/pnpm build`, then `scripts/pnpm check:spikes`. Install the full workspace so each probe has its own dependencies. The P34 probe imports the built Host registry from `packages/dsh-bot/lib/host/registry.js`.

The default suite includes real Node subprocesses, local loopback fixtures, property sequences, and DOM doubles. A passing default check does not prove complete DSH CLI Host activation, desktop/browser interaction, or real-model behavior. Existing `it.fails` cases retain their explicit expected-failure semantics.

Linux and macOS CI run the full default suite and the POSIX tooling fixtures. Windows Server 2025 CI builds the plugin with native Node and runs the client, Host main-session and dependency-notice tests. It checks access to the coordinator's SQLite directory and launches the packaged worker through DSH on Node 24.18.0 and 26.1.0 to read a Bot's follow-up state. All three jobs typecheck, lint, check manifest paths and module stamping, and verify the packed plugin before uploading it. Windows desktop installation and UI are separate runtime checks.

The default worker limit is two because many suites fsync real JSON files or launch subprocesses. Running one worker per available CPU can overload local storage and expire workflow polling deadlines. This bound preserves test assertions and timeouts; do not run full Host/browser suites concurrently with the unit suite.

The [memory write cost test](../packages/dsh-bot/tests/deepening/write-cost.spec.ts) measures thread CPU time. A Linux guest can report zero for a short batch. On Linux the test times eight independent copies of each history together and divides by the number of writes. Each copy still spans 500–599 or 5,000–5,099 entries. Both medians must be positive, and the larger history must stay within twice the cost of the smaller one. A detailed receipt is written to `.dsh-dev/deepening/b5-rework-2/write-regression.json`.

The [follow-up migration test](../packages/dsh-bot/tests/proactive-follow-up.spec.ts) starts the packaged coordinator seven times in sequence. Those starts alone took 4.943 seconds in a timed Linux x64 emulation run. This test has a 15-second total limit. The coordinator’s startup rules, SQLite checks and per-request deadlines remain unchanged.

The [Antigravity account recheck](../packages/dsh-bot/tests/antigravity-engine.spec.ts) uses local doubles for seven login checks and four ACP connections. In Linux x64 emulation, ten empty Node launches took 5.116 seconds. The full sequence took 6.326 seconds. This sequence and the separate 12-process failure case each have a 15-second budget. Each connection still has five seconds, and a changed account must block delivery and prevent another ACP launch.

The [built client stylesheet test](../packages/dsh-bot/tests/client/ui-editor.spec.tsx) evaluates the actual plugin bundle five times in one React lifecycle. It also has a 15-second budget after taking 5.486 seconds on its own under x64 emulation. The test checks both removal of the previous style element and exact CSS equality after each reload. The global test timeout stays unchanged.

## Current packed installation and cache guards

`tests/deepening/v041-cache.spec.ts` packs the current build using `scripts/pnpm pack` into a unique `.dsh-dev/current-cache/` directory, then extracts it into independent installations. The shared `scripts/verify-package.mjs` audits packed metadata, source bytes, publication allowlist, notices, and complete Host manifest coverage. Cold Node processes also verify every Host manifest digest and concrete package export. They exercise fresh linkage, changed/missing modules, linker failures, missing/invalid/version-mismatched manifests, cached unversioned or wrong-version namespaces, and an already-cached bootstrap after disk replacement. Failed installations must show the bilingual restart message before accessing Host services. These deliberate mutations are synthetic current-install tests, not historical release reconstructions.

The tarball and installations are removed when the suite finishes. No `dist/` fixture is read or overwritten. Focused verification after building:

```sh
scripts/pnpm -F dsh-botgroup exec vitest run --config ../../vitest.config.ts tests/deepening/v041-cache.spec.ts tests/deepening/release-fixtures.spec.ts tests/deepening/catalog-validation.spec.ts
```

## Main chat, engine selection and the default team

Set `DSH_HOME="$PWD/.dsh-dev"`, `DSH_BOT_DSH_BIN` (isolated 0.4.0-rc.1 CLI), `DSH_BOT_CHROMIUM` and `artifact` (the built plugin archive). The Web profiles use a local package cache, a loopback model and synthetic accounts. A C compiler builds the handshake fixture. No provider credentials are needed.

```sh
node scripts/engine-defaults-browser.mjs --mock-only "$artifact"
CHROMIUM_EXECUTABLE_PATH="$DSH_BOT_CHROMIUM" node scripts/default-team-browser.mjs --first-chat "$artifact"
```

The engine test installs and audits the tarball, reopens the same profile twice, and checks nine views, model removal, account changes, cancellation and a second Bot. The default-team check covers native grouping, private working directories, restoring a detached main on explicit open, and first-turn delegation. On legacy Hosts the private workspace still owns the main.

## Bot creation, messaging channels and group dispatch

The [group walkthrough](acceptance/bot-computer-feishu-2026-12-28/group-journey.md) covers new main sessions, engine reuse, SDK traffic on loopback, the owner-only binding summary, group permissions and dispatch from a signed, isolated macOS client or Web host. See [reproduction commands and prerequisites](acceptance/bot-computer-feishu-2026-12-28/reproduce.md). Run the initial journey before restarting the same isolated profile. The archive audit checks member identities and message keys against native session logs. An SDK acknowledgement alone cannot pass this test. The separate Codex CLI probe uses a new account-free environment and scripted responses on loopback.

## Background work and follow-up

Run from the checkout root after building and packing. Export `DSH_HOME="$PWD/.dsh-dev"`, `DSH_BOT_DSH_BIN` for the isolated CLI and `DSH_BOT_CHROMIUM` for a local Chromium executable. Set `artifact` to the packed tgz. The suite defaults to the pinned development CLI. To verify Desktop 0.4.0-rc.1, select its CLI and export `DSH_BOT_PROACTIVE_RUNTIME=desktop040`. The wrapper checks the exact version. Run each version in a separate invocation.

```sh
node scripts/proactive-bot-suite.mjs "$artifact" packages/dsh-bot/lib/proactive-coordinator/main.mjs
node scripts/proactive-bot-setup.mjs "$artifact"
node scripts/proactive-bot-cd.mjs "$artifact" --ui
```

The fixtures use separate profiles, a loopback model and simulated CI responses. Verify local reminders separately from the administrator-enabled shared source. For a group review, check three 60-token receipts and two unmetered attempts before and after restart. The execution boundary test requires automatic workspace repair to remain closed. The historical positive workspace fixture predates that restriction.

## Cold upgrade and rollback

For 0.10.1, put the [published 0.10.0 archive](https://registry.npmjs.org/dsh-botgroup/-/dsh-botgroup-0.10.0.tgz) in the checkout as `OLD` and the [published 0.10.1 archive](https://registry.npmjs.org/dsh-botgroup/-/dsh-botgroup-0.10.1.tgz) as `NEW`. Check SHA-256 against `c89519c3bdfa73a29feb93990fa8164cd13616e3caab2d6077189c36105731c3` and `e941b83644bd5f9028b0eff6be7063c3ed2c05855c643d3faf4a3687077ff421` respectively. Use the same DSH 0.4.0-rc.2 CLI for both versions. Unset `DSH_BOT_BASELINE_DSH_BIN`, set `DSH_HOME="$PWD/.dsh-dev"` and follow the [upgrade and restore procedure](community-release.md#host界面与升级). Check the four stages against the [0.10.1 verification record](acceptance/bot-computer-feishu-2026-12-28/release-0.10.1.md).

For 0.10.0, use the [published npm 0.9.1 archive](https://registry.npmjs.org/dsh-botgroup/-/dsh-botgroup-0.9.1.tgz) as `OLD` and the [published npm 0.10.0 archive](https://registry.npmjs.org/dsh-botgroup/-/dsh-botgroup-0.10.0.tgz) as `NEW`. Verify the 0.10.0 SHA-256 against `c89519c3bdfa73a29feb93990fa8164cd13616e3caab2d6077189c36105731c3`. Keep both in the checkout. The expected SHA-256 for 0.9.1 is `972dde00166e0e94682c05db1de5951840a27e8d394ba29ea3c70af144c1dbae`. Set `DSH_HOME="$PWD/.dsh-dev"`, select the 0.4.0-rc.1 CLI, and unset `DSH_BOT_BASELINE_DSH_BIN`. Run the shared command below with a C compiler and cached dependencies. The separate read-only Feishu upgrade uses the earlier development archive documented in the [optional services acceptance guide](acceptance/bot-computer-feishu-2026-12-28/reproduce.md).

For 0.9.1 on Apple silicon, place the [published npm 0.9.0 archive](https://registry.npmjs.org/dsh-botgroup/-/dsh-botgroup-0.9.0.tgz) and the frozen 0.9.1 candidate inside the checkout. Set `OLD` and `NEW` to their absolute paths. Use a C compiler, cached installer dependencies and two verified CLI executables. Set `DSH_BOT_BASELINE_DSH_BIN` to the DSH 0.3.0-rc.5 executable and `DSH_BOT_DSH_BIN` to the 0.4.0-rc.1 executable. Check the selection before running the shared command below.

```sh
export DSH_HOME="$PWD/.dsh-dev"
export DSH_BOT_BASELINE_DSH_BIN DSH_BOT_DSH_BIN
DSH_BOT_DSH_BIN="$DSH_BOT_BASELINE_DSH_BIN" scripts/dsh --version
scripts/dsh --version
```

The older CLI seeds and restores the 0.9.0 profile. DSH 0.4.0-rc.1 rejects the original 0.9.0 manifest, so use that CLI only to install, open and reopen 0.9.1. Confirm the `seed`, `upgrade`, `reopen` and `restore` receipts and compare the final SHA-256 with the frozen candidate. For older single-host pairs, unset `DSH_BOT_BASELINE_DSH_BIN` and select the matching CLI with `DSH_BOT_DSH_BIN`.

For 0.9.0 on Apple silicon with DSH 0.3.0-rc.5, a C compiler and cached installer dependencies, set `OLD` to the [published npm 0.8.2 package](https://registry.npmjs.org/dsh-botgroup/-/dsh-botgroup-0.8.2.tgz) and `NEW` to the packed 0.9.0 candidate, both inside the repository. The runner selects the matching target version by the baseline SHA-256. A local build of a prior tag cannot stand in for the published bytes.

The older 0.7.10 to 0.8.0 pair used DSH 0.3.0-rc.2. Set `OLD` to the [original 0.7.10 archive](https://github.com/MJ-CJM/DSH-Bot/releases/download/v0.7.10/dsh-botgroup-0.7.10.tgz) and `NEW` to the packed 0.8.0 candidate, both inside the repository.

```sh
export DSH_HOME="$PWD/.dsh-dev"
node scripts/v080-upgrade.mjs "$OLD" "$NEW"
```

The script pins the original SHA-256, matches the candidate against the current build and checks installed bytes on each boot. It creates a disposable Web profile with synthetic messages, two Bots, a group and a memory. It upgrades the profile, opens an offline ACP thread, verifies the storage marker, restarts, then restores the entire pre-upgrade snapshot at the original path. Both copies remain under the printed run directory. The test requires no real provider credentials. It covers a different upgrade path from the historical ESM suite below.

For the Web UI checks, pass the same candidate as the optional second argument to `scripts/acp-browser.mjs` (offline C fixture) or `scripts/acp-live-browser.mjs` (supported Qwen CLI with a local synthetic endpoint). Omitting the archive tests the workspace build.

## Historical release suite

Historical cache/upgrade checks are deliberately excluded from the default configuration and retained in `tests/deepening/v041-cache.release.spec.ts`. Run them explicitly:

```sh
node packages/dsh-bot/tests/deepening/release-fixtures.mjs
scripts/pnpm test:release
```

The suite requires the original release archives at the following paths. The SHA256 values are pinned in the verifier, anchored by the original tracked acceptance receipts; local `.sha256` sidecars are not trusted.

| Required original artifact | SHA256 | Original receipt |
| --- | --- | --- |
| `dist/dsh-bot-0.3.2.tgz` | `1cad1685ae60deef5197a374d2213bb160cb5246eea4ad3e449035de050f986b` | [V032](acceptance/V032-bot-to-bot.md) |
| `dist/dsh-bot-0.4.0.tgz` | `361481e8a623a5473bb897553f9508346dcfa39014c7506ddda788d93b1498b1` | [Deepening](acceptance/deepening.md) |
| `dist/dsh-bot-0.4.1.tgz` | `3675fdb29a16f679aa5cfc1097afb839a54b1c8d8d8c78ad19d44f4f66f2f9eb` | [V041](deepening/V041.md) |

Obtain these exact archived bytes from the release maintainer or a published release carrying the same checksum. The repository does not ship or automatically download those archives, and does not claim an unverified download URL exists. Do not build current source under an old version number or rename a current tarball. Missing or modified archives produce a nonzero exit with every failed path and expected checksum. There is no skip-on-missing mode. The verifier CLI optionally accepts an alternate directory for read-only preflight; the release suite itself always uses `dist/`.

The six retained cases are fresh 0.4.1, genuine 0.3.2 schema cache → 0.4.0 `memoryFields` link failure → 0.4.1 safe rejection, mixed install, linker error, cached 0.4.0 module, and cached entry after disk replacement. This proves native Node ESM boundaries with real packages. Complete CLI Host hot upgrade/cold recovery remains a separate explicitly invoked workflow documented in [V041](deepening/V041.md); this suite never claims that evidence.

## Default-suite local-input audit

| Input family | Reproducibility |
| --- | --- |
| `packages/dsh-bot/lib/` and package self-exports | Generated by `check`'s build step; bundle tests and the current packed-install test validate actual outputs. |
| `node_modules/` and public DSH packages | Supplied by the frozen lockfile installation. No global packages or reference checkout are used by the default tests. |
| `evals/`, `docs/implementation/v061-permission-locales.json`, tests' JSON/YAML/snapshots | Tracked inputs, including retrieval freeze hashes and expected counterexamples. |
| `scripts/deepening/`, `evals/scorers/`, `spikes/p34/src/`, package screenshot helpers | Tracked tooling transitively imported by default tests; local synthetic processes use these sources. Manual profile/release/performance scripts that read older receipts are not discovered as default tests. |
| `.dsh-dev/` | Created before use by test fixtures. No old Host receipts/profile are required; the platform launcher `--check` reports an absent profile without failing. |
| `.codex/runs/PROGRESS.md` | Optional live catalog delta input only. Its absence is supported. The historical catalog uses the already tracked `evals/inputs/failures-progress.md`, never requires a local progress log. |
| Baseline Git objects | Replaced at runtime with `evals/inputs/failure-sources.json`: 49 original tracked blobs from commit `66db1ea03b52237ba499a3c2642a4caf4c6d12f9`, 649,229 bytes. Existing `failures.json` and `manifests/failures.json` verify their original SHA256 values. |
| Historical `dist/*.tgz` | Used only by the explicit release suite above. No default test depends on these ignored archives. |

The catalog regression creates a source-only fixture tree without `.git` or `.codex/runs` and validates it in a child process whose `PATH` cannot resolve Git. The snapshot contains only the original tracked `docs/`, `tasks/`, and one package source blob; it adds no ignored progress/log content. If the historical baseline is intentionally changed, maintainers with the original Git objects can regenerate this snapshot using `node scripts/deepening/freeze-source-blobs.mjs` after removing only the obsolete snapshot under review. The command validates all original digests and refuses to overwrite any existing snapshot. Routine checks neither regenerate nor update frozen evidence.
