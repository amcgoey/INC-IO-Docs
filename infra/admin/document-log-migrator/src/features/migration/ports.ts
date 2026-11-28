import { Type, type Static } from '@sinclair/typebox';

export const LegacyCellLinkAnomalySchema = Type.Union([
  Type.Literal('multiple_links'),
  Type.Literal('non_http_link'),
]);
export type LegacyCellLinkAnomaly = Static<typeof LegacyCellLinkAnomalySchema>;

export const LegacyCellValueSchema = Type.Union([
  Type.String(),
  Type.Number(),
  Type.Boolean(),
  Type.Null(),
]);
export type LegacyCellValue = Static<typeof LegacyCellValueSchema>;

export const LegacyGridCellSchema = Type.Object({
  columnIndex: Type.Number(),
  formattedValue: Type.Union([Type.String(), Type.Null()]),
  userEnteredValue: LegacyCellValueSchema,
  userEnteredFormula: Type.Union([Type.String(), Type.Null()]),
  effectiveValue: LegacyCellValueSchema,
  link: Type.Union([Type.String(), Type.Null()]),
  linkAnomaly: Type.Optional(Type.Union([LegacyCellLinkAnomalySchema, Type.Undefined()])),
  candidateLinks: Type.Optional(Type.Union([Type.Array(Type.String()), Type.Undefined()])),
});
export type LegacyGridCell = Static<typeof LegacyGridCellSchema>;

export const LegacyGridRowSchema = Type.Object({
  rowNumber: Type.Number(),
  cells: Type.Array(LegacyGridCellSchema),
});
export type LegacyGridRow = Static<typeof LegacyGridRowSchema>;

export const LegacyGridSheetSchema = Type.Object({
  sheetId: Type.Number(),
  title: Type.String(),
  rows: Type.Array(LegacyGridRowSchema),
});
export type LegacyGridSheet = Static<typeof LegacyGridSheetSchema>;

export const LegacySpreadsheetGridSchema = Type.Object({
  spreadsheetId: Type.String(),
  sheets: Type.Array(LegacyGridSheetSchema),
});
export type LegacySpreadsheetGrid = Static<typeof LegacySpreadsheetGridSchema>;

export const TargetSpaceSummarySchema = Type.Object({
  id: Type.String(),
  typeId: Type.String(),
  name: Type.String(),
  abstractStorageId: Type.String(),
});
export type TargetSpaceSummary = Static<typeof TargetSpaceSummarySchema>;

export const TargetLogCandidateSchema = Type.Object({
  id: Type.String(),
  name: Type.String(),
  url: Type.String(),
});
export type TargetLogCandidate = Static<typeof TargetLogCandidateSchema>;

export const TargetOptionTupleSchema = Type.Object({
  key: Type.String(),
  name: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
  properties: Type.Record(Type.String(), Type.String()),
});
export type TargetOptionTuple = Static<typeof TargetOptionTupleSchema>;

export const TargetLogResolutionSchema = Type.Union([
  Type.Object({
    status: Type.Literal('ready'),
    space: TargetSpaceSummarySchema,
    spreadsheetId: Type.String(),
    logName: Type.String(),
    optionTables: Type.Record(Type.String(), Type.Array(TargetOptionTupleSchema)),
  }),
  Type.Object({
    status: Type.Literal('ambiguous'),
    space: TargetSpaceSummarySchema,
    candidates: Type.Array(TargetLogCandidateSchema),
    message: Type.String(),
  }),
  Type.Object({
    status: Type.Literal('missing_space'),
    message: Type.String(),
  }),
  Type.Object({
    status: Type.Literal('missing_log'),
    space: TargetSpaceSummarySchema,
    expectedFolderPath: Type.String(),
    message: Type.String(),
  }),
  Type.Object({
    status: Type.Literal('error'),
    message: Type.String(),
  }),
]);
export type TargetLogResolution = Static<typeof TargetLogResolutionSchema>;

export const InspectMigrationRequestSchema = Type.Object({
  documentTypeKey: Type.String({ minLength: 1 }),
  legacySpreadsheetId: Type.String({ minLength: 1 }),
  spaceNameOrId: Type.String({ minLength: 1 }),
  selectedLogId: Type.Optional(Type.Union([Type.String({ minLength: 1 }), Type.Undefined()])),
});
export type InspectMigrationRequest = Static<typeof InspectMigrationRequestSchema>;

export const MigrationWarningSchema = Type.Object({
  code: Type.Union([
    Type.Literal('manual_view_tab_row'),
    Type.Literal('status_deviation'),
    Type.Literal('action_deviation'),
    Type.Literal('link_anomaly'),
    Type.Literal('unmapped_header'),
    Type.Literal('ambiguous_target_log'),
    Type.Literal('target_log_unavailable'),
    Type.Literal('secondary_source_conflict'),
  ]),
  message: Type.String(),
  sheetName: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
  rowNumber: Type.Optional(Type.Union([Type.Number(), Type.Undefined()])),
  details: Type.Optional(Type.Union([Type.Record(Type.String(), Type.Unknown()), Type.Undefined()])),
});
export type MigrationWarning = Static<typeof MigrationWarningSchema>;

export const OptionCandidateMappingSchema = Type.Object({
  rawValue: Type.String(),
  proposedKey: Type.String(),
  matchedBy: Type.Union([
    Type.Literal('target_option'),
    Type.Literal('alias_dictionary'),
    Type.Literal('proposed'),
  ]),
});
export type OptionCandidateMapping = Static<typeof OptionCandidateMappingSchema>;

export const InspectedLegacyRowSchema = Type.Object({
  rowNumber: Type.Number(),
  fields: Type.Record(Type.String(), Type.Union([Type.String(), Type.Null()])),
  link: Type.Union([Type.String(), Type.Null()]),
  linkAnomaly: Type.Optional(Type.Union([LegacyCellLinkAnomalySchema, Type.Undefined()])),
  candidateLinks: Type.Optional(Type.Union([Type.Array(Type.String()), Type.Undefined()])),
});
export type InspectedLegacyRow = Static<typeof InspectedLegacyRowSchema>;

export const DraftMigrationPlanSchema = Type.Object({
  version: Type.Literal(1),
  documentTypeKey: Type.String(),
  legacySpreadsheetId: Type.String(),
  legacyTabName: Type.String(),
  targetSpaceId: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
  targetSpreadsheetId: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
  columnMappings: Type.Record(Type.String(), Type.String()),
  statusMappings: Type.Record(Type.String(), Type.String()),
  actionMappings: Type.Record(Type.String(), Type.String()),
  contactCandidates: Type.Array(Type.String()),
  optionMappings: Type.Record(
    Type.String(),
    Type.Record(Type.String(), OptionCandidateMappingSchema)
  ),
  rowCount: Type.Number(),
});
export type DraftMigrationPlan = Static<typeof DraftMigrationPlanSchema>;

export const TargetWriteModeSchema = Type.Union([
  Type.Literal('create'),
  Type.Literal('fresh'),
  Type.Literal('replace-tab'),
  Type.Literal('merge'),
]);
export type TargetWriteMode = Static<typeof TargetWriteModeSchema>;

export const ConfigWriteModeSchema = Type.Union([
  Type.Literal('replace'),
  Type.Literal('additive'),
]);
export type ConfigWriteMode = Static<typeof ConfigWriteModeSchema>;

export const ValueNormalizationRuleSchema = Type.Object({
  fieldKey: Type.String({ minLength: 1 }),
  from: Type.String(),
  to: Type.String(),
  caseInsensitive: Type.Optional(Type.Union([Type.Boolean(), Type.Undefined()])),
});
export type ValueNormalizationRule = Static<typeof ValueNormalizationRuleSchema>;

export const RowExclusionRuleSchema = Type.Object({
  fieldKey: Type.String({ minLength: 1 }),
  equals: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
  matchesRegex: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
  caseInsensitive: Type.Optional(Type.Union([Type.Boolean(), Type.Undefined()])),
  reason: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
});
export type RowExclusionRule = Static<typeof RowExclusionRuleSchema>;

export const RowOverrideSchema = Type.Object({
  fields: Type.Optional(
    Type.Union([Type.Record(Type.String(), Type.Union([Type.String(), Type.Null()])), Type.Undefined()])
  ),
  link: Type.Optional(Type.Union([Type.String(), Type.Null(), Type.Undefined()])),
});
export type RowOverride = Static<typeof RowOverrideSchema>;

export const ApprovedPartialRowSchema = Type.Object({
  rowNumber: Type.Number(),
  reason: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
});
export type ApprovedPartialRow = Static<typeof ApprovedPartialRowSchema>;

export const MigrationPlanSchema = Type.Object({
  version: Type.Literal(1),
  documentTypeKey: Type.String({ minLength: 1 }),
  legacySpreadsheetId: Type.String({ minLength: 1 }),
  legacyTabName: Type.String({ minLength: 1 }),
  targetSpaceId: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
  targetSpreadsheetId: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
  targetMode: TargetWriteModeSchema,
  configWriteMode: ConfigWriteModeSchema,
  presets: Type.Array(Type.String()),
  columnMappings: Type.Record(Type.String(), Type.String()),
  statusMappings: Type.Record(Type.String(), Type.String()),
  actionMappings: Type.Record(Type.String(), Type.String()),
  valueRules: Type.Array(ValueNormalizationRuleSchema),
  excludedRowNumbers: Type.Array(Type.Number()),
  exclusionRules: Type.Array(RowExclusionRuleSchema),
  rowOverrides: Type.Record(Type.String(), RowOverrideSchema),
  approvedPartialRows: Type.Array(ApprovedPartialRowSchema),
  contactCandidates: Type.Array(Type.String()),
  configOptions: Type.Record(Type.String(), Type.Array(TargetOptionTupleSchema)),
  retainBaselineContacts: Type.Boolean(),
  removedBaselineContactKeys: Type.Array(Type.String()),
  rowCount: Type.Number(),
});
export type MigrationPlan = Static<typeof MigrationPlanSchema>;

export const MigrationPlanRefinementsSchema = Type.Object({
  targetSpaceId: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
  targetSpreadsheetId: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
  targetMode: Type.Optional(Type.Union([TargetWriteModeSchema, Type.Undefined()])),
  configWriteMode: Type.Optional(Type.Union([ConfigWriteModeSchema, Type.Undefined()])),
  presets: Type.Optional(Type.Union([Type.Array(Type.String()), Type.Undefined()])),
  statusMappings: Type.Optional(Type.Union([Type.Record(Type.String(), Type.String()), Type.Undefined()])),
  actionMappings: Type.Optional(Type.Union([Type.Record(Type.String(), Type.String()), Type.Undefined()])),
  valueRules: Type.Optional(Type.Union([Type.Array(ValueNormalizationRuleSchema), Type.Undefined()])),
  excludedRowNumbers: Type.Optional(Type.Union([Type.Array(Type.Number()), Type.Undefined()])),
  exclusionRules: Type.Optional(Type.Union([Type.Array(RowExclusionRuleSchema), Type.Undefined()])),
  rowOverrides: Type.Optional(Type.Union([Type.Record(Type.String(), RowOverrideSchema), Type.Undefined()])),
  approvedPartialRows: Type.Optional(Type.Union([Type.Array(ApprovedPartialRowSchema), Type.Undefined()])),
  configOptions: Type.Optional(
    Type.Union([Type.Record(Type.String(), Type.Array(TargetOptionTupleSchema)), Type.Undefined()])
  ),
  retainBaselineContacts: Type.Optional(Type.Union([Type.Boolean(), Type.Undefined()])),
  removedBaselineContactKeys: Type.Optional(Type.Union([Type.Array(Type.String()), Type.Undefined()])),
});
export type MigrationPlanRefinements = Static<typeof MigrationPlanRefinementsSchema>;

export const InspectMigrationResultSchema = Type.Object({
  documentTypeKey: Type.String(),
  legacySpreadsheetId: Type.String(),
  primarySheetName: Type.String(),
  headers: Type.Object({
    mapped: Type.Record(Type.String(), Type.String()),
    ignored: Type.Array(Type.String()),
    unmapped: Type.Array(Type.String()),
  }),
  skippedBlankOrErrorRows: Type.Number(),
  rows: Type.Array(InspectedLegacyRowSchema),
  deviations: Type.Object({
    statuses: Type.Array(Type.String()),
    actions: Type.Array(Type.String()),
  }),
  target: TargetLogResolutionSchema,
  warnings: Type.Array(MigrationWarningSchema),
  draftPlan: DraftMigrationPlanSchema,
});
export type InspectMigrationResult = Static<typeof InspectMigrationResultSchema>;

export const DocumentFieldSchemaSnapshotSchema = Type.Object({
  key: Type.String(),
  name: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
  required: Type.Optional(Type.Union([Type.Boolean(), Type.Undefined()])),
  minLength: Type.Optional(Type.Union([Type.Number(), Type.Undefined()])),
  pattern: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
  defaultValue: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
  options: Type.Optional(
    Type.Union([
      Type.Object({
        source: Type.String(),
        key: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
        name: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
        allowUserInput: Type.Optional(Type.Union([Type.Boolean(), Type.Undefined()])),
      }),
      Type.Undefined(),
    ])
  ),
});
export type DocumentFieldSchemaSnapshot = Static<typeof DocumentFieldSchemaSnapshotSchema>;

export const DocumentTypeSchemaSnapshotSchema = Type.Object({
  documentTypeKey: Type.String(),
  fields: Type.Array(DocumentFieldSchemaSnapshotSchema),
  optionSources: Type.Optional(
    Type.Union([
      Type.Record(
        Type.String(),
        Type.Object({
          provider: Type.String(),
          properties: Type.Optional(Type.Union([Type.Array(Type.String()), Type.Undefined()])),
        })
      ),
      Type.Undefined(),
    ])
  ),
  identity: Type.Record(Type.String(), Type.String()),
  grouping: Type.Object({
    groupBy: Type.String(),
    sortBy: Type.String(),
    groupSortOrder: Type.Union([Type.Literal('asc'), Type.Literal('desc')]),
    rowSortOrder: Type.Union([Type.Literal('asc'), Type.Literal('desc')]),
    duplicatePolicy: Type.String(),
  }),
  optionBindings: Type.Optional(
    Type.Union([
      Type.Record(
        Type.String(),
        Type.Object({
          sheetName: Type.String(),
          rangeName: Type.String(),
          columns: Type.Record(Type.String(), Type.String()),
        })
      ),
      Type.Undefined(),
    ])
  ),
});
export type DocumentTypeSchemaSnapshot = Static<typeof DocumentTypeSchemaSnapshotSchema>;

export const TargetLogEntrySummarySchema = Type.Object({
  rowNumber: Type.Number(),
  identityId: Type.Union([Type.String(), Type.Null()]),
  idGroup: Type.Union([Type.String(), Type.Null()]),
  data: Type.Optional(Type.Union([Type.Record(Type.String(), Type.Unknown()), Type.Undefined()])),
});
export type TargetLogEntrySummary = Static<typeof TargetLogEntrySummarySchema>;

export const PlanMigrationRequestSchema = Type.Object({
  inspection: InspectMigrationResultSchema,
  basePlan: Type.Union([MigrationPlanSchema, DraftMigrationPlanSchema]),
  refinements: Type.Optional(Type.Union([MigrationPlanRefinementsSchema, Type.Undefined()])),
});
export type PlanMigrationRequest = Static<typeof PlanMigrationRequestSchema>;

export const PlanMigrationResultSchema = Type.Object({
  plan: MigrationPlanSchema,
  planDigest: Type.String(),
  appliedPresets: Type.Array(Type.String()),
  excludedRowCount: Type.Number(),
  includedRowCount: Type.Number(),
});
export type PlanMigrationResult = Static<typeof PlanMigrationResultSchema>;

export const Tier1ValidationErrorSchema = Type.Object({
  code: Type.Union([
    Type.Literal('blank_id_group_token'),
    Type.Literal('unresolved_mapping'),
    Type.Literal('ambiguous_target_log'),
    Type.Literal('target_log_unavailable'),
    Type.Literal('missing_document_type_schema'),
    Type.Literal('invalid_plan_invariant'),
    Type.Literal('orphaned_option_reference'),
  ]),
  rowNumber: Type.Optional(Type.Union([Type.Number(), Type.Undefined()])),
  field: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
  message: Type.String(),
});
export type Tier1ValidationError = Static<typeof Tier1ValidationErrorSchema>;

export const Tier2BlockingErrorSchema = Type.Object({
  code: Type.Literal('unapproved_partial_row'),
  rowNumber: Type.Number(),
  idGroup: Type.String(),
  violations: Type.Array(
    Type.Object({
      field: Type.String(),
      message: Type.String(),
    })
  ),
  message: Type.String(),
});
export type Tier2BlockingError = Static<typeof Tier2BlockingErrorSchema>;

export const ExpectedPartialHydrationWarningSchema = Type.Object({
  rowNumber: Type.Number(),
  idGroup: Type.String(),
  identityId: Type.String(),
  field: Type.String(),
  message: Type.String(),
});
export type ExpectedPartialHydrationWarning = Static<typeof ExpectedPartialHydrationWarningSchema>;

export const ExpectedWarningManifestSchema = Type.Object({
  version: Type.Literal(1),
  dryRunStatus: Type.Optional(Type.Union([Type.Literal('passed'), Type.Literal('blocked'), Type.Undefined()])),
  documentTypeKey: Type.String(),
  planDigest: Type.String(),
  targetSpreadsheetId: Type.Union([Type.String(), Type.Null()]),
  targetMode: TargetWriteModeSchema,
  configWriteMode: ConfigWriteModeSchema,
  expectedReadStatus: Type.Union([Type.Literal('ready'), Type.Literal('partial_hydration')]),
  expectedWarnings: Type.Array(ExpectedPartialHydrationWarningSchema),
});
export type ExpectedWarningManifest = Static<typeof ExpectedWarningManifestSchema>;

export const DryRunTargetDiffSchema = Type.Object({
  existingRowCount: Type.Number(),
  plannedRowCount: Type.Number(),
  toAddCount: Type.Number(),
  toRemoveCount: Type.Number(),
  collisions: Type.Array(
    Type.Object({
      rowNumber: Type.Number(),
      idGroup: Type.String(),
      identityId: Type.String(),
      reason: Type.Literal('duplicate_identity_id'),
    })
  ),
  configDiff: Type.Record(
    Type.String(),
    Type.Object({
      mode: ConfigWriteModeSchema,
      existingCount: Type.Number(),
      plannedCount: Type.Number(),
      toAddKeys: Type.Array(Type.String()),
    })
  ),
});
export type DryRunTargetDiff = Static<typeof DryRunTargetDiffSchema>;

export const DryRunMigrationRequestSchema = Type.Object({
  plan: MigrationPlanSchema,
  inspection: InspectMigrationResultSchema,
  spaceNameOrId: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
  selectedLogId: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
});
export type DryRunMigrationRequest = Static<typeof DryRunMigrationRequestSchema>;

export const DryRunMigrationResultSchema = Type.Object({
  status: Type.Union([Type.Literal('passed'), Type.Literal('blocked')]),
  planDigest: Type.String(),
  tier1Errors: Type.Array(Tier1ValidationErrorSchema),
  tier2BlockingErrors: Type.Array(Tier2BlockingErrorSchema),
  manifest: ExpectedWarningManifestSchema,
  diff: DryRunTargetDiffSchema,
  reportMarkdown: Type.String(),
});
export type DryRunMigrationResult = Static<typeof DryRunMigrationResultSchema>;

export interface RowHydrationWarningSummary {
  rowNumber: number;
  field?: string | undefined;
  message: string;
}

export interface VerifyMigrationRequest {
  documentTypeKey: string;
  spaceNameOrId?: string | undefined;
  selectedLogId?: string | undefined;
  expectedWarningManifest: ExpectedWarningManifest;
  expectedRowCount?: number | undefined;
}

export interface VerifyMigrationResult {
  status: 'passed' | 'failed';
  spreadsheetId: string;
  sheetName: string;
  readStatus: 'ready' | 'partial_hydration';
  entryCount: number;
  actualWarnings: RowHydrationWarningSummary[];
  unexpectedWarnings: RowHydrationWarningSummary[];
  missingExpectedWarnings: ExpectedPartialHydrationWarning[];
  optionTableErrors: Array<{
    sourceKey: string;
    errorMessage: string;
  }>;
  summaryMessage: string;
}

export interface ApplyMigrationRequest {
  plan: MigrationPlan;
  inspection: InspectMigrationResult;
  expectedWarningManifest: ExpectedWarningManifest;
  dryRunStatus?: 'passed' | 'blocked' | undefined;
  targetMode?: TargetWriteMode | undefined;
  spaceNameOrId?: string | undefined;
  selectedLogId?: string | undefined;
}

export interface ApplyMigrationResult {
  status: 'applied' | 'failed_verification';
  planDigest: string;
  spreadsheetId: string;
  sheetName: string;
  createdNewLog: boolean;
  writtenRows: number;
  skippedRows?: number | undefined;
  skippedIdentityIds?: string[] | undefined;
  groupCount: number;
  verification: VerifyMigrationResult;
}

/**
 * Strictly read-only driven port for reading legacy spreadsheets without Named Ranges or mutations.
 */
export interface LegacyLogReaderPort {
  readSpreadsheetGrid(request: {
    spreadsheetId: string;
    ranges?: string[] | undefined;
  }): Promise<LegacySpreadsheetGrid>;
}

/**
 * Driven port for resolving target DocumentSpace/DocumentLog metadata, option tables, and AliasDictionaries.
 */
export interface DocumentLogTargetPort {
  resolveSpaceAndLog(request: {
    spaceNameOrId: string;
    documentTypeKey: string;
    selectedLogId?: string | undefined;
  }): Promise<TargetLogResolution>;
  loadAliasDictionaries(sourceKeys: readonly string[]): Promise<Record<string, Record<string, string[]>>>;
  loadDocumentTypeSchema?(documentTypeKey: string): Promise<DocumentTypeSchemaSnapshot | undefined>;
  readTargetLogEntries?(request: {
    documentTypeKey: string;
    space: TargetSpaceSummary;
    selectedLogId: string;
  }): Promise<TargetLogEntrySummary[]>;
  provisionFreshLog?(request: {
    space: TargetSpaceSummary;
  }): Promise<{
    created: boolean;
    spreadsheetId: string;
    logName: string;
  }>;
  writeLogBatch?(request: {
    documentTypeKey: string;
    space: TargetSpaceSummary;
    selectedLogId: string;
    items: Array<{
      document: {
        type: string;
        space: TargetSpaceSummary;
        data: Record<string, unknown>;
      };
      fileUri?: string | undefined;
    }>;
    allowNonEmpty?: boolean | undefined;
    writeMode?: 'fresh' | 'replace-tab' | 'merge' | undefined;
    optionWrites?: Array<{
      sourceKey: string;
      mode: ConfigWriteMode;
      items: TargetOptionTuple[];
    }> | undefined;
  }): Promise<{
    spreadsheetId: string;
    sheetName: string;
    writtenRows: number;
    skippedRows?: number | undefined;
    skippedIdentityIds?: string[] | undefined;
    groupCount: number;
  }>;
  verifyLiveHydration?(request: {
    documentTypeKey: string;
    space: TargetSpaceSummary;
    selectedLogId: string;
  }): Promise<{
    spreadsheetId: string;
    sheetName: string;
    entriesCount: number;
    warnings: RowHydrationWarningSummary[];
    optionTableErrors: Array<{ sourceKey: string; errorMessage: string }>;
  }>;
}

/**
 * Driving port for the DocumentLog Migrator admin CLI.
 */
export interface LogMigrationPort {
  inspect(request: InspectMigrationRequest): Promise<InspectMigrationResult>;
  plan(request: PlanMigrationRequest): Promise<PlanMigrationResult>;
  dryRun(request: DryRunMigrationRequest): Promise<DryRunMigrationResult>;
  apply(request: ApplyMigrationRequest): Promise<ApplyMigrationResult>;
  verify(request: VerifyMigrationRequest): Promise<VerifyMigrationResult>;
}
