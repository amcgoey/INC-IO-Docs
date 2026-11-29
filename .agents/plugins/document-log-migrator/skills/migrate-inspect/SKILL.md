---
name: migrate-inspect
description: Inspect a LegacySpreadsheet for a DocumentType (submittal-arch, submittal-ffe) and target DocumentSpace, producing inspection.json and migration-plan.draft.json before planning. Use when starting a DocumentLog migration, auditing legacy tabs/headers/deviations, or diagnosing ambiguous target logs.
---

Read [`infra/admin/document-log-migrator/GLOSSARY.md`](../../../../../infra/admin/document-log-migrator/GLOSSARY.md) and root [`GLOSSARY.md`](../../../../../GLOSSARY.md) before interpreting outputs.

## Inputs

Collect before running:
1. `DocumentType` key (`submittal-arch`, `submittal-ffe`, etc.).
2. `legacySpreadsheetId` (Google Spreadsheet ID).
3. Target `DocumentSpace` name or ID (`spaceNameOrId`).
4. Optional `--log-id <selectedLogId>` (when disambiguating multiple candidate `DocumentLog`s).

## Steps

1. Run inspection:
   ```bash
   npx tsx infra/admin/document-log-migrator/src/app/cli.ts inspect --type <documentTypeKey> --legacy-id <legacySpreadsheetId> --space <spaceNameOrId> [--log-id <selectedLogId>] [--manifest <path>] [--scratch-dir <path>]
   ```
   Outputs to `scratch/document-log-migrator/<projectSlug>/`:
   - `inspection.json` — mapped/ignored/unmapped headers, skipped blank/`#REF!` rows, extracted rows, `deviations`, `warnings`, and `target` resolution.
   - `migration-plan.draft.json` — initial `DraftMigrationPlan` (`columnMappings`, `statusMappings`, `actionMappings`, `contactCandidates`, `optionMappings`).

2. Load `DocumentType`-specific quirks reference **only for the active branch**:
   - When `DocumentType` is `submittal-arch`, read [`references/legacy-arch-quirks.md`](references/legacy-arch-quirks.md).
   - When `DocumentType` is `submittal-ffe`, read [`references/legacy-ffe-quirks.md`](references/legacy-ffe-quirks.md).

3. Inspect `inspection.json` and summarize for human review:
   - **Headers**: `headers.mapped`, `headers.ignored`, and `headers.unmapped`.
   - **Row totals**: `rows.length` extracted and `skippedBlankOrErrorRows` skipped.
   - **Deviations**: `deviations.statuses` and `deviations.actions` marked `TODO:*` in `migration-plan.draft.json`.
   - **Warnings** (list every occurrence with tab and row number): `manual_view_tab_row`, `link_anomaly`, `secondary_source_conflict`, `ambiguous_target_log`, `target_log_unavailable`, and `unmapped_header`.
   - **Target resolution**: `target.status` (`ready` spreadsheet ID + name, `ambiguous` candidate list with IDs/URLs, `missing_log` expected folder + `create` availability, or `missing_space`/`error`).

4. Stop at the human-review boundary. Hand off to `/migrate-plan` once the user confirms how to resolve `TODO:` deviations, warnings, and target selection.

## Completion criterion

- `inspection.json` and `migration-plan.draft.json` exist in `ScratchWorkspace`.
- Every header category, deviation, warning code present, and `target.status` outcome is reported to the user.
- Execution stops before running `plan`, `dry-run`, or `apply`.
