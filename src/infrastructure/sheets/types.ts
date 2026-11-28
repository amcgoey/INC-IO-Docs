import type { GoogleAuth, OAuth2Client } from 'google-auth-library';
import type { sheets_v4 } from '@googleapis/sheets';
import { Type, type Static } from '@sinclair/typebox';
import type { KeyedAsyncLock } from './keyed-lock';
import type { GoogleApiRetryOptions } from '../google/retry';

export const CellValueSchema = Type.Union([
  Type.String(),
  Type.Number(),
  Type.Boolean(),
  Type.Null(),
]);
export type CellValue = Static<typeof CellValueSchema>;

export const SheetFormulaCellSchema = Type.Object({
  formula: Type.String(),
});
export type SheetFormulaCell = Static<typeof SheetFormulaCellSchema>;

export const SheetCellInputSchema = Type.Union([
  CellValueSchema,
  SheetFormulaCellSchema,
]);
export type SheetCellInput = Static<typeof SheetCellInputSchema>;

export const RowRecordSchema = Type.Record(Type.String(), CellValueSchema);
export type RowRecord = Static<typeof RowRecordSchema>;

export const NamedRangeTargetSchema = Type.Object({
  spreadsheetId: Type.String({ minLength: 1 }),
  sheetName: Type.String({ minLength: 1 }),
  rangeName: Type.String({ minLength: 1 }),
});
export type NamedRangeTarget = Static<typeof NamedRangeTargetSchema>;

export const PositiveTableTargetSchema = Type.Object({
  spreadsheetId: Type.String({ minLength: 1 }),
  sheetName: Type.String({ minLength: 1 }),
  rangeName: Type.String({ minLength: 1 }),
  extentMarker: Type.String({ minLength: 1 }),
  groupDividerMarker: Type.String({ minLength: 1 }),
});
export type PositiveTableTarget = Static<typeof PositiveTableTargetSchema>;

export const ReadPositiveTableRequestSchema = Type.Object({
  target: PositiveTableTargetSchema,
  linkColumns: Type.Optional(Type.Union([Type.Array(Type.String()), Type.Undefined()])),
});
export type ReadPositiveTableRequest = Static<typeof ReadPositiveTableRequestSchema>;

export const PositiveTableRowSchema = Type.Object({
  rowNumber: Type.Number(),
  values: RowRecordSchema,
  links: Type.Optional(
    Type.Union([
      Type.Record(Type.String(), Type.Union([Type.String(), Type.Null()])),
      Type.Undefined(),
    ])
  ),
});
export type PositiveTableRow = Static<typeof PositiveTableRowSchema>;

export const PositiveTableReadResultSchema = Type.Object({
  headers: Type.Array(Type.String()),
  formulaColumns: Type.Array(Type.String()),
  rows: Type.Array(PositiveTableRowSchema),
});
export type PositiveTableReadResult = Static<typeof PositiveTableReadResultSchema>;

export const RowKeySchema = Type.Object({
  groupKey: Type.String(),
  sortKey: Type.String(),
});
export type RowKey = Static<typeof RowKeySchema>;

export const InsertGroupedRowResultSchema = Type.Object({
  rowNumber: Type.Number(),
  action: Type.Union([Type.Literal('inserted'), Type.Literal('updated')]),
  sheetId: Type.Optional(Type.Union([Type.Number(), Type.Undefined()])),
});
export type InsertGroupedRowResult = Static<typeof InsertGroupedRowResultSchema>;

export const OptionTableWriteItemSchema = Type.Object({
  key: Type.String(),
  values: Type.Record(Type.String(), Type.String()),
});
export type OptionTableWriteItem = Static<typeof OptionTableWriteItemSchema>;

export const OptionTableWriteModeSchema = Type.Union([
  Type.Literal('additive'),
  Type.Literal('replace'),
]);
export type OptionTableWriteMode = Static<typeof OptionTableWriteModeSchema>;

export const OptionTableWriteTargetSchema = Type.Object({
  sheetName: Type.String(),
  rangeName: Type.String(),
  validationRangeName: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
  endMarker: Type.String(),
  columns: Type.Record(Type.String(), Type.String()),
  keyProperty: Type.Optional(Type.Union([Type.String(), Type.Undefined()])),
  mode: Type.Optional(Type.Union([OptionTableWriteModeSchema, Type.Undefined()])),
  items: Type.Array(OptionTableWriteItemSchema),
});
export type OptionTableWriteTarget = Static<typeof OptionTableWriteTargetSchema>;

export interface InsertPositiveGroupedRowRequest {
  target: PositiveTableTarget;
  rowData: Record<string, SheetCellInput>;
  rowKeyExtractor?: ((row: RowRecord) => RowKey | null) | undefined;
  targetKeys?: RowKey | undefined;
  groupSortOrder?: 'asc' | 'desc' | undefined;
  rowSortOrder?: 'asc' | 'desc' | undefined;
  duplicatePolicy?: 'insert' | 'upsert' | 'reject' | undefined;
  readOnlyColumns?: string[] | undefined;
  optionWrites?: readonly OptionTableWriteTarget[] | undefined;
  templateSpreadsheetId?: string | undefined;
}

export interface WriteGroupedListBatchRow {
  rowData: Record<string, SheetCellInput>;
  targetKeys: RowKey;
}

export interface WriteGroupedListBatchRequest {
  target: PositiveTableTarget;
  rows: readonly WriteGroupedListBatchRow[];
  writeMode?: 'fresh' | 'replace-tab' | 'merge' | undefined;
  rowKeyExtractor?: ((row: RowRecord) => RowKey | null) | undefined;
  groupSortOrder?: 'asc' | 'desc' | undefined;
  rowSortOrder?: 'asc' | 'desc' | undefined;
  readOnlyColumns?: string[] | undefined;
  allowNonEmpty?: boolean | undefined;
  optionWrites?: readonly OptionTableWriteTarget[] | undefined;
  templateSpreadsheetId?: string | undefined;
}

export interface WriteGroupedListBatchResult {
  writtenRows: number;
  groupCount: number;
  sheetId?: number | undefined;
  firstRowNumber?: number | undefined;
  lastRowNumber?: number | undefined;
}

export const ReadNamedRangeRequestSchema = NamedRangeTargetSchema;
export type ReadNamedRangeRequest = Static<typeof ReadNamedRangeRequestSchema>;

export const BatchNamedRangeTargetSchema = Type.Object({
  key: Type.String({ minLength: 1 }),
  sheetName: Type.String({ minLength: 1 }),
  rangeName: Type.String({ minLength: 1 }),
});
export type BatchNamedRangeTarget = Static<typeof BatchNamedRangeTargetSchema>;

export const ReadNamedRangesBatchRequestSchema = Type.Object({
  spreadsheetId: Type.String(),
  targets: Type.Array(BatchNamedRangeTargetSchema),
});
export type ReadNamedRangesBatchRequest = Static<typeof ReadNamedRangesBatchRequestSchema>;

export const ReadNamedRangeBatchEntrySchema = Type.Union([
  Type.Object({
    status: Type.Literal('found'),
    values: Type.Array(Type.Array(CellValueSchema)),
  }),
  Type.Object({
    status: Type.Literal('missing_range'),
    errorMessage: Type.String(),
  }),
]);
export type ReadNamedRangeBatchEntry = Static<typeof ReadNamedRangeBatchEntrySchema>;

export const WriteNamedRangeRequestSchema = Type.Intersect([
  NamedRangeTargetSchema,
  Type.Object({
    values: Type.Array(Type.Array(CellValueSchema)),
    insertRows: Type.Optional(Type.Boolean()),
  }),
]);
export type WriteNamedRangeRequest = Static<typeof WriteNamedRangeRequestSchema>;

export type SheetsRetryOptions = GoogleApiRetryOptions;

export interface SheetsConfigProvider {
  getSheetsConfig(): Promise<{
    maxRetries?: number | undefined;
    initialDelayMs?: number | undefined;
    backoffFactor?: number | undefined;
  } | undefined>;
}

export interface GoogleSheetsClientOptions {
  auth?: OAuth2Client | GoogleAuth | string | undefined;
  sheets?: sheets_v4.Sheets | undefined;
  retryOptions?: SheetsRetryOptions | undefined;
  configProvider?: SheetsConfigProvider | undefined;
  lock?: KeyedAsyncLock | undefined;
}

export interface SheetsOperationOptions {
  signal?: AbortSignal | undefined;
}

export const ReadGridRequestSchema = Type.Object({
  spreadsheetId: Type.String({ minLength: 1 }),
  ranges: Type.Optional(Type.Union([Type.Array(Type.String({ minLength: 1 })), Type.Undefined()])),
});
export type ReadGridRequest = Static<typeof ReadGridRequestSchema>;

export const GridCellLinkAnomalySchema = Type.Union([
  Type.Literal('multiple_links'),
  Type.Literal('non_http_link'),
]);
export type GridCellLinkAnomaly = Static<typeof GridCellLinkAnomalySchema>;

export const GridCellDataSchema = Type.Object({
  columnIndex: Type.Number(),
  formattedValue: Type.Union([Type.String(), Type.Null()]),
  userEnteredValue: CellValueSchema,
  userEnteredFormula: Type.Union([Type.String(), Type.Null()]),
  effectiveValue: CellValueSchema,
  link: Type.Union([Type.String(), Type.Null()]),
  linkAnomaly: Type.Optional(Type.Union([GridCellLinkAnomalySchema, Type.Undefined()])),
  candidateLinks: Type.Optional(Type.Union([Type.Array(Type.String()), Type.Undefined()])),
});
export type GridCellData = Static<typeof GridCellDataSchema>;

export const GridRowDataSchema = Type.Object({
  rowNumber: Type.Number(),
  cells: Type.Array(GridCellDataSchema),
});
export type GridRowData = Static<typeof GridRowDataSchema>;

export const GridSheetDataSchema = Type.Object({
  sheetId: Type.Number(),
  title: Type.String(),
  rows: Type.Array(GridRowDataSchema),
});
export type GridSheetData = Static<typeof GridSheetDataSchema>;

export const ReadGridResultSchema = Type.Object({
  spreadsheetId: Type.String(),
  sheets: Type.Array(GridSheetDataSchema),
});
export type ReadGridResult = Static<typeof ReadGridResultSchema>;

export interface SheetsClient {
  readTable(request: ReadPositiveTableRequest): Promise<PositiveTableReadResult>;
  insertIntoGroupedList(request: InsertPositiveGroupedRowRequest): Promise<InsertGroupedRowResult>;
  writeGroupedListBatch?(
    request: WriteGroupedListBatchRequest
  ): Promise<WriteGroupedListBatchResult>;
  readNamedRange(request: ReadNamedRangeRequest): Promise<CellValue[][]>;
  readNamedRangesBatch?(
    request: ReadNamedRangesBatchRequest,
    options?: SheetsOperationOptions
  ): Promise<Record<string, ReadNamedRangeBatchEntry>>;
  readGrid?(
    request: ReadGridRequest,
    options?: SheetsOperationOptions
  ): Promise<ReadGridResult>;
  writeNamedRange(request: WriteNamedRangeRequest): Promise<void>;
}
