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
}

/**
 * Driving port for the DocumentLog Migrator admin CLI.
 */
export interface LogMigrationPort {
  inspect(request: InspectMigrationRequest): Promise<InspectMigrationResult>;
}
