# Plan Decisions & Two-Tier Validation Reference

Progressive-disclosure reference for `/migrate-plan`.

## `TargetWriteMode` (`--target-mode`)

Default on first `plan` from `DraftMigrationPlan`: `fresh`.

| Mode | Use when | Precondition & behavior |
|---|---|---|
| `create` | `target.status === 'missing_log'` | Provisions a new `DocumentLog` from template on `apply` and writes with `fresh` batch mode. |
| `fresh` | Target `DocumentLog` exists and its log tab is empty | Populates the empty tab (`allowNonEmpty: false`). |
| `replace-tab` | Replacing all rows in an existing populated target `DocumentLog` | Clears and rewrites the data tab (`allowNonEmpty: true`). `dry-run` counts existing rows in `toRemoveCount`. |
| `merge` | Appending legacy rows into an existing populated `DocumentLog` | Appends rows whose `Identity.id` is absent from target; colliding `Identity.id`s are reported in `diff.collisions` and skipped on `apply`. |

## `ConfigWriteMode` (`--config-mode`) & baseline contacts

Default: `additive` when `targetMode === 'merge'`, otherwise `replace`.

- **`replace`**: rewrites planned `_Config` option tables from `plan.configOptions`.
  - **Baseline `INC` retention**: when `retainBaselineContacts` is `true` (default), `INC` (`INC Architecture`) is preserved in `configOptions.contacts` unless `"INC"` is listed in `removedBaselineContactKeys`.
  - **Orphan guard on `merge`**: combining `targetMode: "merge"` with `configWriteMode: "replace"` triggers Tier 1 `orphaned_option_reference` if any retained target row references an option key omitted from `configOptions`.
- **`additive`**: keeps existing target `_Config` rows and appends only new keys from `plan.configOptions` not already present (case-insensitive).

## Built-in presets (`--preset <name>`)

| Preset | Effect |
|---|---|
| `legacy-status-normalization` | Maps `"No Objection as Corrected"` / `"No Objection As Corrected"` → `"Approved as Noted"` when `statusMappings` is unset or `TODO:`. |
| `strip-test-rows` | Excludes rows where `title` or `specTitle` equals `"Test"` (case-insensitive). |
| `zero-pad-number-3` | Zero-pads numeric `number` values shorter than 3 digits (e.g., `"1"` → `"001"`). |
| `trim-whitespace` | Trims all string field values across rows (whitespace-only becomes `null`). |

## `MigrationPlanRefinements` JSON shape (`--refinements <path>`)

All fields are optional; `plan` merges them onto `migration-plan.draft.json` (first run) or `plan.json` (subsequent runs):

```json
{
  "targetSpaceId": "space-id",
  "targetSpreadsheetId": "spreadsheet-id",
  "targetMode": "fresh",
  "configWriteMode": "replace",
  "presets": ["legacy-status-normalization", "zero-pad-number-3"],
  "statusMappings": { "Open - Pending": "Open" },
  "actionMappings": { "Submitted": "REC" },
  "valueRules": [{ "fieldKey": "section", "from": "71200", "to": "071200", "caseInsensitive": false }],
  "excludedRowNumbers": [42],
  "exclusionRules": [{ "fieldKey": "title", "matchesRegex": "^DRAFT", "caseInsensitive": true, "reason": "Draft row" }],
  "rowOverrides": {
    "17": { "fields": { "date": "250115" }, "link": "https://drive.google.com/file/d/..." }
  },
  "approvedPartialRows": [{ "rowNumber": 19, "reason": "Legacy row predates revision tracking" }],
  "configOptions": {
    "contacts": [{ "key": "ACME", "name": "Acme Corp", "properties": { "key": "ACME", "name": "Acme Corp" } }]
  },
  "retainBaselineContacts": true,
  "removedBaselineContactKeys": []
}
```

Transform execution order inside `transformInspectedRows`: `excludedRowNumbers` → `trim-whitespace` → `rowOverrides` → `exclusionRules` → `statusMappings`/`actionMappings` → `zero-pad-number-3` → `valueRules`.

## Two-tier validation & `ApprovedPartialRow`

### Tier 1 blocking errors (always block `dry-run` and `apply`)
- `blank_id_group_token` — a token required by `grouping.groupBy` (`idGroup`) is blank; fix via `rowOverrides` or exclude row.
- `unresolved_mapping` — row uses a `TODO:` entry in `statusMappings` or `actionMappings`; map it in refinements.
- `ambiguous_target_log` — multiple candidate logs in `DocumentSpace`; pass explicit `--log-id` or set `targetSpreadsheetId`.
- `target_log_unavailable` — target `DocumentSpace` or `DocumentLog` missing/errored (for non-`create` modes); switch to `--target-mode create` or verify space.
- `missing_document_type_schema` — `DocumentType` schema missing from `Manifest`.
- `invalid_plan_invariant` — `DocumentSchema` `grouping.groupBy` template missing.
- `orphaned_option_reference` — `merge` + `replace` drops an option key still referenced by an existing target row; use `--config-mode additive` or keep the referenced key.

### Tier 2 errors & `ApprovedPartialRow` workflow
- `unapproved_partial_row` (`Tier2BlockingError`): row passes Tier 1 (`idGroup` + mappings valid) but violates `DocumentSchema` (`required`, `minLength`, `pattern`, or restricted `options` where `allowUserInput` is falsy).
- Resolution options:
  1. Fix source fields with `rowOverrides` / `valueRules` / `presets`, or remove non-migrated rows via `excludedRowNumbers` / `exclusionRules`.
  2. When the user intentionally wants to migrate a partial legacy row as-is, add `{ "rowNumber": <n>, "reason": "<why>" }` to `approvedPartialRows`.
- Re-run `plan` then `dry-run`: approved rows move from `tier2BlockingErrors` into `expected-warnings.manifest.json` (`expectedWarnings`, setting `expectedReadStatus: "partial_hydration"`), and `dry-run` transitions to `passed`.

## `planDigest` freshness

`plan` and `dry-run` compute `planDigest` (`sha256:<hex>` via `computeCanonicalDigest(plan)`). Any edit to `plan.json` changes `planDigest` and invalidates `expected-warnings.manifest.json`, so always re-run `dry-run` after every `plan` change.
