---
name: migrate-apply
description: Confirm dry-run artifacts, apply a MigrationPlan to a live DocumentLog, and verify live hydration.
disable-model-invocation: true
---

Consult [`references/hydration-warnings.md`](references/hydration-warnings.md) when `apply` fails pre-flight guards or `verify` reports `failed_verification` / `failed`.

## Pre-flight confirmation gate

Before running `apply`, read `plan.json`, `dry-run-report.md`, and `expected-warnings.manifest.json` in `ScratchWorkspace` (`--project <projectSlug>` or `--workspace <dir>`) and obtain explicit user confirmation on:
1. **Freshness**: `expected-warnings.manifest.json` has `dryRunStatus: "passed"` and its `planDigest` matches `plan.json`. Re-run `/migrate-plan` if stale or `blocked`.
2. **Target & modes**: `DocumentType`, `targetSpreadsheetId` (or `null` for `create` mode), `TargetWriteMode` (`create` | `fresh` | `replace-tab` | `merge`), and `ConfigWriteMode` (`replace` | `additive`).
3. **Disambiguation**: Explicit `--log-id <selectedLogId>` is set whenever the `DocumentSpace` has `ambiguous` candidate `DocumentLog`s (`copyLog` is never called automatically).

## Steps

1. Apply the verified `MigrationPlan` (only after explicit user confirmation):
   ```bash
   npx tsx infra/admin/document-log-migrator/src/app/cli.ts apply (--project <projectSlug> | --workspace <dir>) [--space <spaceNameOrId>] [--log-id <selectedLogId>] [--mode <create|fresh|replace-tab|merge>] [--manifest <path>] [--scratch-dir <path>]
   ```
   - Writes `apply-result.json` (`status`: `applied` | `failed_verification`, `spreadsheetId`, `sheetName`, `createdNewLog`, `writtenRows`, `skippedRows`, `skippedIdentityIds`, `groupCount`, and embedded `verification`).

2. Re-run standalone live hydration verification whenever needed (e.g., after manual sheet or `_Config` remediation, or to re-check a live `DocumentLog`):
   ```bash
   npx tsx infra/admin/document-log-migrator/src/app/cli.ts verify (--project <projectSlug> | --workspace <dir>) [--space <spaceNameOrId>] [--log-id <selectedLogId>] [--mode <create|fresh|replace-tab|merge>] [--manifest <path>] [--scratch-dir <path>]
   ```
   - Writes `verify-result.json` (`status`: `passed` | `failed`, `readStatus`, `entryCount`, `actualWarnings`, `unexpectedWarnings`, `missingExpectedWarnings`, `optionTableErrors`, `summaryMessage`).

3. Report the final `apply-result.json` / `verify-result.json` summary. If status is `failed_verification` or `failed`, follow [`references/hydration-warnings.md`](references/hydration-warnings.md).

## Completion criterion

- User confirmed `planDigest`, target spreadsheet ID / `create` mode, `TargetWriteMode`, and `ConfigWriteMode` before `apply` executed.
- `apply-result.json` (and `verify-result.json` if `verify` ran) exists in `ScratchWorkspace`.
- Live hydration verification status (`passed` or exact `unexpectedWarnings` / `optionTableErrors` / count mismatch) is reported.
