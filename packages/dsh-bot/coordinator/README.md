# Coordinator core

The upstream project is [DeepSeek SuperAgent](https://github.com/deepseek-ai/dsh-superagent-prototype/tree/8c32a9dc5d72c033816c6a8110b37f40cf94fba4), distributed under the [MIT license](vendor/LICENSE).

- `vendor/` holds the original files and their upstream hashes in `vendor/pin.json`. The [PB00 probe](../../../spikes/proactive-bot/README.md) compares these with a clean checkout at the pinned commit and runs the upstream control.
- `core/` holds the production TypeScript sources, originally the second copy under PB00. Regular package lint and type checks cover these files. Local imports use the project's ESM `.js` specifiers. The remaining upstream app code imports this same core at build time.
- [The build](../build/proactive-coordinator.mjs) first [verifies](../build/verified-core.mjs) every original hash, the matching revision, both core file lists, and each local file. A file must match its upstream hash unless [the patch manifest](core-patches.json) supplies its reviewed SHA-256. The bundler consumes the verified bytes once per module. The packaged `provenance.json` covers the resulting core and worker.

## Review of the 29 diagnostics

Locations refer to the original source at the pinned commit. Two diagnostics are unused imports. The other 27 are non-null assertions.

| File | Original lines | Count | Handling |
| --- | --- | ---: | --- |
| assignments.ts | 52, 69 | 2 | Return the running assignment together with its ticket. Ignore stale delivery and turn callbacks. |
| engine.ts | 4, 119 | 2 | Remove unused ChannelRef. Reject a missing ticket after wake inside the transaction. |
| evals.ts | 62, 63, 72 | 3 | Pass the active evaluation to expiry. Require the scheduled thread. |
| evals.ts | 89 (twice), 137, 143 (twice), 149 | 6 | Index accepted decisions with a known ticket ID. Reuse the primary thread and active evaluation during replay. |
| evals.ts | 187, 202, 224, 225, 226, 234, 238 | 7 | Reject a missing handback trigger. Check the primary thread, reassessment state and candidate before use. |
| intake.ts | 53 | 1 | Collect direct and context deliveries from the same deduplicated entries. |
| memory.ts | 21 | 1 | Pair each rollback snapshot with its own map. |
| model.ts, part.ts | 82, 58 | 2 | Validate the primary thread for stored and incoming triggers. |
| replies.ts | 84 | 1 | Resolve the answer channel only from the question, retaining both rejection paths. |
| tickets.ts | 4, 41, 42, 100 | 4 | Remove unused latestReport. Validate trigger IDs, preserve legacy origin selection and select the last relevant closure, including ties. |

## Updating the core

Compare each changed file with its counterpart under `vendor/src/core/`. Review the diff before recording its digest in `core-patches.json`. Remove an entry if its source matches upstream again. Never regenerate the upstream pin to accept a local edit. A new upstream revision requires reviewing all local differences against that revision and rerunning PB00.

From the repository root run `scripts/pnpm check`, `scripts/pnpm check:spikes` and the standalone PB00 checks. The [bundle tests](../tests/proactive-core.spec.ts) exercise the compiled module. The [integrity tests](../tests/proactive-core-integrity.spec.ts) change temporary copies of the inputs and require verification to fail.
