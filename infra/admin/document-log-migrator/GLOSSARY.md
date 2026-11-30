# DocumentLog Migrator

Admin CLI tool for inspecting legacy project submittal spreadsheets, authoring deterministic migration plans, running two-tier dry-run validation, and applying and verifying **DocumentLog** writes.

Read this glossary alongside the root [`GLOSSARY.md`](../../../GLOSSARY.md).

## Language

**LegacySpreadsheet**:
A pre-existing project tracking spreadsheet inspected read-only as the input source for a **DocumentLog** migration.
_Avoid_: SourceSheet, OldLog, RawWorkbook

**MigrationProfile**:
A declarative **DocumentType**-keyed specification defining how a **LegacySpreadsheet**'s tabs, headers, secondary sources, and option fields map onto **DocumentField**s.
_Avoid_: SheetMapping, LegacyParserConfig, TypeProfile

**DraftMigrationPlan**:
The initial unrefined plan produced from inspecting a **LegacySpreadsheet**, containing auto-mapped headers, unresolved status or action deviations, and proposed option mappings for human review.
_Avoid_: InitialPlan, InspectDraft

**MigrationPlan**:
The complete, versioned plan governing a migration's target and option write modes, field mappings, value rules, row exclusions, overrides, approved partial rows, and option tables.
_Avoid_: FinalPlan, AppliedConfig

**MigrationPlanRefinements**:
A partial overlay merged onto a **DraftMigrationPlan** or existing **MigrationPlan** to resolve deviations, normalize values, exclude or override rows, approve partial rows, or adjust option tables.
_Avoid_: PlanPatch, MigrationOverrides

**TargetWriteMode**:
The write strategy governing whether applying a **MigrationPlan** creates a new **DocumentLog**, populates an empty one, replaces an existing log tab, or merges non-colliding **Identity** rows into an existing **DocumentLog**.
_Avoid_: WriteStrategy, SheetWriteMode

**ConfigWriteMode**:
The write strategy governing whether applying a **MigrationPlan** replaces or additively extends a target **DocumentLog**'s option tables.
_Avoid_: OptionWriteMode, ConfigMergeMode

**PlanDigest**:
A deterministic cryptographic digest computed over a canonicalized **MigrationPlan**, embedded in an **ExpectedWarningManifest** and verified before applying to reject stale plans or mode and target mismatches.
_Avoid_: PlanHash, Checksum

**ApprovedPartialRow**:
An explicitly authorized row in a **MigrationPlan** that fails **DocumentSchema** compliance yet is permitted to migrate as an expected partial-hydration warning rather than blocking dry-run validation.
_Avoid_: IgnoredErrorRow, WhitelistedRow

**ExpectedWarningManifest**:
The dry-run verification contract binding a **PlanDigest**, target log, write modes, and expected hydration warnings for pre-apply freshness checks and post-apply live verification.
_Avoid_: WarningBaseline, DryRunLockfile

**DryRunReport**:
The human-readable summary and structured target diff produced during dry-run validation, detailing row counts, **Identity** merge collisions, option-table diffs, validation blockers, and expected warnings.
_Avoid_: PreviewReport, DiffSummary

**Tier1ValidationError**:
A hard structural or invariant error during dry-run validation that always blocks applying a **MigrationPlan** and cannot be approved away.
_Avoid_: FatalError, HardBlocker

**Tier2BlockingError**:
A **DocumentSchema** compliance error raised during dry-run validation for a structurally valid row that has not been listed as an **ApprovedPartialRow**.
_Avoid_: SoftError, SchemaWarning

**ScratchWorkspace**:
The git-ignored per-project artifact directory holding inspection outputs, plans, dry-run reports, warning manifests, and apply or verification results.
_Avoid_: TempDir, MigrationCache
