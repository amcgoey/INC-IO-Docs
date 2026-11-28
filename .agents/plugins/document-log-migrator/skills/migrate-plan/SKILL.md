---
name: migrate-plan
description: Build and dry-run a MigrationPlan from an inspection workspace until dry-run passes.
disable-model-invocation: true
---

Consult [`references/plan-decisions.md`](references/plan-decisions.md) when choosing `TargetWriteMode`, `ConfigWriteMode`, presets, `MigrationPlanRefinements`, or resolving Tier 1 / Tier 2 dry-run errors.

## Steps

1. Confirm the active `DocumentType` (`plan.documentTypeKey` / `inspection.json`) and `ScratchWorkspace` (`--project <projectSlug>` or `--workspace <dir>`).

2. Author or update `MigrationPlan` (`plan.json`) from `migration-plan.draft.json` (first run) or existing `plan.json` (subsequent runs):
   ```bash
   npx tsx infra/admin/document-log-migrator/src/app/cli.ts plan (--project <projectSlug> | --workspace <dir>) [--refinements <path>] [--target-mode <create|fresh|replace-tab|merge>] [--config-mode <replace|additive>] [--preset <name>]... [--manifest <path>] [--scratch-dir <path>]
   ```
   - Reads `inspection.json` and `migration-plan.draft.json` (or `plan.json`).
   - Writes `plan.json` and prints `planDigest`, `targetMode`, `configWriteMode`, `appliedPresets`, `excludedRowCount`, and `includedRowCount`.
   - Set `targetMode` via `plan --target-mode` (not `dry-run --mode`) so `plan.json` and `expected-warnings.manifest.json` stay aligned.

3. Run two-tier dry-run validation against target `DocumentSchema` and `DocumentLog`:
   ```bash
   npx tsx infra/admin/document-log-migrator/src/app/cli.ts dry-run (--project <projectSlug> | --workspace <dir>) [--space <spaceNameOrId>] [--log-id <selectedLogId>] [--mode <create|fresh|replace-tab|merge>] [--manifest <path>] [--scratch-dir <path>]
   ```
   - Reads `inspection.json` and `plan.json`.
   - Writes `dry-run-report.md` and `expected-warnings.manifest.json`.

4. Evaluate `dry-run-report.md`:
   - If `status` is `blocked` with `Tier1ValidationError`s, update refinements/target selection and repeat Steps 2–3.
   - If `status` is `blocked` solely with `Tier2BlockingError`s (`unapproved_partial_row`), present each row's `idGroup` and field violations to the user; either fix/exclude the rows or add `ApprovedPartialRow` entries (`approvedPartialRows`) with user consent, then repeat Steps 2–3.
   - If `status` is `passed`, present the `DryRunReport` summary (`planDigest`, `targetSpreadsheetId`, `targetMode`, `configWriteMode`, row counts, `Identity.id` merge collisions, `_Config` diff, and `expectedWarnings`).

5. Stop at the human-review boundary and hand off to `/migrate-apply`.

## Completion criterion

- `plan.json`, `dry-run-report.md`, and `expected-warnings.manifest.json` exist in `ScratchWorkspace` with matching `planDigest`.
- `dry-run` status is `passed` (or every remaining blocker and `ApprovedPartialRow` candidate is surfaced to the user).
- Execution stops before running `apply`.
