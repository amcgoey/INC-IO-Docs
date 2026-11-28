# Apply Guards & Hydration Verification Troubleshooting

Progressive-disclosure reference for `/migrate-apply`.

## Pre-apply guard failures

`apply` aborts before writing if any check against `plan.json`, `expected-warnings.manifest.json`, or target resolution fails:

| Error | Cause | Fix |
|---|---|---|
| `dry-run status is "blocked"` | `expected-warnings.manifest.json` has `dryRunStatus !== "passed"`. | Return to `/migrate-plan`, resolve Tier 1 / Tier 2 blockers, and re-run `dry-run` until `passed`. |
| `Stale dry-run manifest: planDigest mismatch` | `plan.json` changed after the last `dry-run`. | Re-run `dry-run` to regenerate `dry-run-report.md` and `expected-warnings.manifest.json`. |
| `Stale dry-run manifest: targetMode mismatch` | `plan.targetMode`, `--mode`, and `manifest.targetMode` disagree. | Set `--target-mode` via `plan` and re-run `dry-run` before `apply`. |
| `Stale dry-run manifest: targetSpreadsheetId mismatch` | Target log ID changed or `create` mode expects `targetSpreadsheetId: null`. | Re-run `dry-run` with the confirmed `--space` / `--log-id` and `targetMode`. |
| `Ambiguous target DocumentLogs` | `DocumentSpace` contains multiple candidate logs and no `--log-id` was supplied (`copyLog` is never called). | Re-run `dry-run` and `apply` with explicit `--log-id <selectedLogId>`. |
| `No target DocumentLog found ... Use targetMode "create"` | `target.status === "missing_log"` with a non-`create` mode. | Update `plan --target-mode create`, re-run `dry-run`, then run `apply`. |
| `Cannot replace "<source>" on merge` (`orphaned_option_reference`) | Live target log gained or retains a row referencing an option key omitted from `configOptions`. | Switch to `plan --config-mode additive` (or include the referenced key in `configOptions`), re-run `dry-run`, then `apply`. |

## How `verify` compares live hydration against `expected-warnings.manifest.json`

`verifyWithResolvedTarget` reads the live `DocumentLog` via `verifyLiveHydration` and checks three pass conditions:
1. **`optionTableErrors` is empty**: every `_Config` option table and Named Range (`Options_*`, `Validation_*`) hydrated without schema or range errors.
2. **`unexpectedWarnings` is empty**: every live row hydration warning matches an entry in `expected-warnings.manifest.json` (`expectedWarnings`) on `message` and `field` (or empty `field`), consuming one expected entry per match.
3. **Row count check (`expectedRowCount`)**: when `apply` invokes verification, live `entriesCount` must be at least `writeResult.writtenRows`.

Note: `missingExpectedWarnings` (expected partial-hydration warnings that did not occur live, e.g., after a manual fix) are reported in `verify-result.json` for visibility and do not fail verification unless unexpected warnings, option table errors, or row count shortfalls occur.

## Recovering from `failed_verification` or `failed`

1. Inspect `apply-result.json` (nested `verification`) or `verify-result.json`:
   - **`unexpectedWarnings`**: compare `rowNumber`, `field`, and `message` against `expected-warnings.manifest.json`.
     - If legacy data needs cleanup or explicit `ApprovedPartialRow` approval: refine `plan.json` via `/migrate-plan`, re-run `dry-run`, and re-apply (`--target-mode replace-tab` for a clean rewrite, or `merge` if appending missing rows).
     - If fixed directly in the live Google Sheet: run `verify` again to confirm `status: "passed"`.
   - **`optionTableErrors`**: inspect the `_Config` tab Named Ranges (`Options_*`, `Validation_*`), `endMarker: "---"`, and `configOptions` columns (`Key`, `Name`, `Aliases`, etc.) in the target spreadsheet, repair `_Config` or refine `configOptions`, and re-run `verify` (or `dry-run` → `apply`).
   - **Row count shortfall (`entriesCount < writtenRows`)**: verify that the target data tab headers, formula/blank boundaries, and `DocumentLogSchema` column mappings align with the written rows; inspect `skippedRows` / `skippedIdentityIds` in `apply-result.json` when running `merge` mode.
2. Re-run `npx tsx infra/admin/document-log-migrator/src/app/cli.ts verify ...` until `verify-result.json` reports `"status": "passed"`.
