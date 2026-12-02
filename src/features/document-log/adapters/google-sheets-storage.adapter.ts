import { extractHttpStatusCode, isRateLimitOrQuotaError } from '../../../infrastructure/google/retry';
import {
  GoogleSheetsApiError,
  GoogleSheetsOptionTableConfigError,
  type RowRecord,
  type SheetsClient,
} from '../../../infrastructure/sheets';
import {
  DocumentLogConfigurationError,
  DocumentLogError,
  LogStorageInaccessibleError,
  type LogStoragePort,
} from '../ports';

const SHEETS_ERROR_NAME_REGEX = /^GoogleSheets[A-Za-z]*Error$/;
const SHEETS_ERROR_PREFIX_REGEX = /^GoogleSheets[A-Za-z]*Error:\s*/;

function sanitizeSheetsErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message.trim() : String(error).trim();
  const sanitized = raw.replace(SHEETS_ERROR_PREFIX_REGEX, '').trim();
  return sanitized.length > 0 ? sanitized : 'Unable to read Document Log storage.';
}

function extractSheetsErrorStatusCode(error: unknown): number | undefined {
  if (error instanceof GoogleSheetsApiError && error.statusCode !== undefined) {
    return error.statusCode;
  }
  const directStatus = extractHttpStatusCode(error);
  if (directStatus !== undefined) {
    return directStatus;
  }
  if (error && typeof error === 'object' && 'cause' in error) {
    return extractHttpStatusCode((error as { cause?: unknown }).cause);
  }
  return undefined;
}

function mapSheetsStorageError(error: unknown, spreadsheetId?: string): never {
  const statusCode = extractSheetsErrorStatusCode(error);
  if (statusCode === 404 || (statusCode === 403 && !isRateLimitOrQuotaError(error))) {
    throw new LogStorageInaccessibleError(sanitizeSheetsErrorMessage(error), {
      cause: error,
      ...(spreadsheetId !== undefined ? { spreadsheetId } : {}),
      statusCode,
    });
  }
  if (
    error instanceof GoogleSheetsApiError ||
    (error instanceof Error &&
      (SHEETS_ERROR_NAME_REGEX.test(error.name) ||
        SHEETS_ERROR_PREFIX_REGEX.test(error.message))) ||
    (typeof error === 'string' && SHEETS_ERROR_PREFIX_REGEX.test(error.trim()))
  ) {
    throw new DocumentLogError(sanitizeSheetsErrorMessage(error), { cause: error });
  }
  throw error;
}

/**
 * Adapts `SheetsClient` to the `DocumentLog` `LogStoragePort` seam.
 */
export function createSheetsStorageAdapter(sheetsClient: SheetsClient): LogStoragePort {
  return {
    insertRow: async (request) => {
      try {
        const res = await sheetsClient.insertIntoGroupedList({
          target: request.target,
          rowData: request.rowData,
          ...(request.rowKeyExtractor !== undefined
            ? { rowKeyExtractor: (row: RowRecord) => request.rowKeyExtractor!(row) }
            : {}),
          ...(request.targetKeys !== undefined ? { targetKeys: request.targetKeys } : {}),
          ...(request.groupSortOrder !== undefined
            ? { groupSortOrder: request.groupSortOrder }
            : {}),
          ...(request.rowSortOrder !== undefined ? { rowSortOrder: request.rowSortOrder } : {}),
          ...(request.duplicatePolicy !== undefined
            ? { duplicatePolicy: request.duplicatePolicy }
            : {}),
          ...(request.readOnlyColumns !== undefined
            ? { readOnlyColumns: request.readOnlyColumns }
            : {}),
          ...(request.optionWrites !== undefined
            ? { optionWrites: request.optionWrites }
            : {}),
          ...(request.templateSpreadsheetId !== undefined
            ? { templateSpreadsheetId: request.templateSpreadsheetId }
            : {}),
        });
        return {
          rowNumber: res.rowNumber,
          action: res.action,
          ...(res.sheetId !== undefined ? { sheetId: res.sheetId } : {}),
        };
      } catch (error) {
        if (error instanceof GoogleSheetsOptionTableConfigError) {
          throw new DocumentLogConfigurationError(sanitizeSheetsErrorMessage(error), {
            cause: error,
          });
        }
        throw error;
      }
    },
    ...(sheetsClient.writeGroupedListBatch
      ? {
          writeRowsBatch: async (request) => {
            try {
              const res = await sheetsClient.writeGroupedListBatch!({
                target: request.target,
                rows: request.rows.map((r) => ({
                  rowData: r.rowData,
                  targetKeys: r.targetKeys,
                })),
                ...(request.writeMode !== undefined ? { writeMode: request.writeMode } : {}),
                ...(request.rowKeyExtractor !== undefined
                  ? { rowKeyExtractor: request.rowKeyExtractor }
                  : {}),
                ...(request.groupSortOrder !== undefined
                  ? { groupSortOrder: request.groupSortOrder }
                  : {}),
                ...(request.rowSortOrder !== undefined
                  ? { rowSortOrder: request.rowSortOrder }
                  : {}),
                ...(request.readOnlyColumns !== undefined
                  ? { readOnlyColumns: request.readOnlyColumns }
                  : {}),
                ...(request.allowNonEmpty !== undefined
                  ? { allowNonEmpty: request.allowNonEmpty }
                  : {}),
                ...(request.optionWrites !== undefined
                  ? { optionWrites: request.optionWrites }
                  : {}),
                ...(request.templateSpreadsheetId !== undefined
                  ? { templateSpreadsheetId: request.templateSpreadsheetId }
                  : {}),
              });
              return {
                writtenRows: res.writtenRows,
                groupCount: res.groupCount,
                ...(res.sheetId !== undefined ? { sheetId: res.sheetId } : {}),
                ...(res.firstRowNumber !== undefined
                  ? { firstRowNumber: res.firstRowNumber }
                  : {}),
                ...(res.lastRowNumber !== undefined ? { lastRowNumber: res.lastRowNumber } : {}),
              };
            } catch (error) {
              if (error instanceof GoogleSheetsOptionTableConfigError) {
                throw new DocumentLogConfigurationError(sanitizeSheetsErrorMessage(error), {
                  cause: error,
                });
              }
              mapSheetsStorageError(error, request.target.spreadsheetId);
            }
          },
        }
      : {}),
    readRows: async (request) => {
      try {
        return await sheetsClient.readTable({
          target: request.target,
          ...(request.linkColumns !== undefined ? { linkColumns: request.linkColumns } : {}),
        });
      } catch (error) {
        mapSheetsStorageError(error, request.target.spreadsheetId);
      }
    },
    readNamedRanges: async (request, options) => {
      if (!sheetsClient.readNamedRangesBatch) {
        throw new Error('SheetsClient.readNamedRangesBatch is not implemented.');
      }
      try {
        const batchRequest = {
          spreadsheetId: request.spreadsheetId,
          targets: request.targets,
        };
        return options?.signal
          ? await sheetsClient.readNamedRangesBatch(batchRequest, { signal: options.signal })
          : await sheetsClient.readNamedRangesBatch(batchRequest);
      } catch (error) {
        mapSheetsStorageError(error, request.spreadsheetId);
      }
    },
  };
}
