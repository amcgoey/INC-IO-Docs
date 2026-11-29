# DocumentLog Migrator

Domain-coupled Hexagonal admin CLI (`infra/admin/document-log-migrator/`) for inspecting legacy project submittal spreadsheets, authoring deterministic migration plans, running two-tier dry-run validation, and applying + verifying live `DocumentLog` writes.

Read this glossary alongside the root [`GLOSSARY.md`](../../../GLOSSARY.md). See [ADR 0026](../../../docs/adr/0026-admin-cli-zone-and-workspace-plugin-precedent.md) for the admin CLI zone boundary.

## Language

**LegacySpreadsheet**:
A pre-existing project tracking Google Sheet inspected read-only (grid values, formulas, and hyperlinks without requiring Named Ranges) as the input source for a migration.
_Avoid_: SourceSheet, OldLog, RawWorkbook

**MigrationProfile**:
A declarative `DocumentType`-keyed specification (`submittal-arch`, `submittal-ffe`) defining primary tab names, `Log - *` view tab prefix, ignored headers (`Calc *`, `Contact History`), legacy header-to-`DocumentField` mappings, `optionSourceFieldMap`, `aliasSourceKeys`, and optional `SecondarySourceProfile` joins (e.g., FF&E `Tag List`).
_Avoid_: SheetMapping, LegacyParserConfig, TypeProfile

**DraftMigrationPlan**:
The initial unrefined plan (`migration-plan.draft.json`) emitted by `inspect`, containing auto-mapped headers, `TODO:`-prefixed status/action deviations, `contactCandidates`, and per-source `OptionCandidateMapping` proposals (`target_option`, `alias_dictionary`, or `proposed`).
_Avoid_: InitialPlan, InspectDraft

**MigrationPlan**:
The complete, versioned plan (`plan.json`) produced by `plan`, binding `targetMode`, `configWriteMode`, `presets`, `statusMappings`, `actionMappings`, `valueRules`, `excludedRowNumbers`, `exclusionRules`, `rowOverrides`, `approvedPartialRows`, `configOptions`, `retainBaselineContacts`, and `removedBaselineContactKeys`.
_Avoid_: FinalPlan, AppliedConfig

**MigrationPlanRefinements**:
A partial JSON overlay merged by `plan` onto a `DraftMigrationPlan` or existing `MigrationPlan` to resolve `TODO:` deviations, add presets, normalize values, exclude or override rows, approve partial rows, or override `_Config` option tuples.
_Avoid_: PlanPatch, MigrationOverrides

**TargetWriteMode**:
The write strategy governing the target `DocumentLog` data tab during `apply`:
- `create` — provision a new `DocumentLog` from template in the `DocumentSpace` (`missing_log` only) and write rows (`fresh` batch mode).
- `fresh` — populate an existing empty target `DocumentLog` tab.
- `replace-tab` — clear and rewrite the target `DocumentLog` tab (requires existing target confirmation).
- `merge` — append non-colliding `Identity.id` rows onto an existing target `DocumentLog` while skipping colliding `Identity.id`s.
_Avoid_: WriteStrategy, SheetWriteMode

**ConfigWriteMode**:
The write strategy governing `_Config` option tables during `apply`:
- `replace` — rewrite planned option tables (default for `create`, `fresh`, `replace-tab`). When `retainBaselineContacts` is `true`, baseline `INC` (`INC Architecture`) is preserved in `contacts` unless listed in `removedBaselineContactKeys`. Blocked on `merge` if any retained target row references an omitted option key (`orphaned_option_reference`).
- `additive` — append only new option keys not already present in the target `_Config` tables (default for `merge`).
_Avoid_: OptionWriteMode, ConfigMergeMode

**PlanDigest**:
A deterministic `sha256:<hex>` digest computed over canonicalized `MigrationPlan` JSON (`computeCanonicalDigest`). Embedded in `ExpectedWarningManifest` by `dry-run` and verified by `apply` to reject stale plans or mode/target mismatches.
_Avoid_: PlanHash, Checksum

**ApprovedPartialRow**:
A `{ rowNumber, reason? }` entry in `MigrationPlan.approvedPartialRows` authorizing an included row that fails Tier 2 `DocumentSchema` compliance (missing required fields, pattern mismatch, or restricted option mismatch) to proceed as an expected `partial_hydration` warning instead of blocking `dry-run`.
_Avoid_: IgnoredErrorRow, WhitelistedRow

**ExpectedWarningManifest**:
The `dry-run` contract (`expected-warnings.manifest.json`) binding `planDigest`, `dryRunStatus`, `targetSpreadsheetId`, `targetMode`, `configWriteMode`, `expectedReadStatus` (`ready` | `partial_hydration`), and sorted `expectedWarnings` for `apply` freshness checks and `verify` live hydration comparison.
_Avoid_: WarningBaseline, DryRunLockfile

**DryRunReport**:
The human-readable Markdown summary (`dry-run-report.md`) and structured `DryRunTargetDiff` produced by `dry-run`, detailing row counts, `Identity.id` merge collisions, `_Config` table diffs, Tier 1/2 blockers, and expected `partial_hydration` warnings.
_Avoid_: PreviewReport, DiffSummary

**Tier1ValidationError**:
A hard structural or invariant error in `dry-run` that always blocks `apply` and cannot be approved away: `blank_id_group_token`, `unresolved_mapping` (`TODO:` status/action), `ambiguous_target_log`, `target_log_unavailable`, `missing_document_type_schema`, `invalid_plan_invariant`, or `orphaned_option_reference`.
_Avoid_: FatalError, HardBlocker

**Tier2BlockingError**:
An `unapproved_partial_row` error raised by `dry-run` when a row satisfies Tier 1 (`idGroup` and mappings valid) but violates `DocumentSchema` rules and is absent from `approvedPartialRows`.
_Avoid_: SoftError, SchemaWarning

**AliasDictionary (Migrator Tier 1/2/3 Interaction)**:
In core `SourceParser` ([ADR 0017](../../../docs/adr/0017-two-pass-source-parser-architecture.md)), Tier 1 local `DocumentType` `aliases` shadow Tier 2 target `_Config` `aliasesColumn` entries, while Tier 3 standalone `AliasDictionary` entries (`manifest.aliases`) augment additively. During migrator `inspect`, `resolveOptionMappings` resolves legacy cell values against target `_Config` option keys/names (`target_option`) first, then Tier 3 standalone `AliasDictionary` JSON files (`alias_dictionary`), and otherwise synthesizes a clean key (`proposed`) for review into target `_Config` `optionTables`.
_Avoid_: MatchList, SynonymMap

**ScratchWorkspace**:
The git-ignored per-project artifact directory (`scratch/document-log-migrator/<projectSlug>/` by default, or `--workspace <dir>`) storing `inspection.json`, `migration-plan.draft.json`, `plan.json`, `dry-run-report.md`, `expected-warnings.manifest.json`, `apply-result.json`, and `verify-result.json`.
_Avoid_: TempDir, MigrationCache
