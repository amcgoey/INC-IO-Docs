import type {
  ReadGridRequest,
  ReadGridResult,
} from '../../../../../../../src/infrastructure/sheets/types';
import type {
  LegacyLogReaderPort,
  LegacySpreadsheetGrid,
} from '../ports';

export interface ReadOnlyGridClient {
  readGrid(request: ReadGridRequest): Promise<ReadGridResult>;
}

/**
 * Strictly zero-mutation adapter implementing `LegacyLogReaderPort` over `GoogleSheetsClient.readGrid`.
 */
export class LegacySheetsReaderAdapter implements LegacyLogReaderPort {
  constructor(private readonly gridClient: ReadOnlyGridClient) {}

  async readSpreadsheetGrid(request: {
    spreadsheetId: string;
    ranges?: string[] | undefined;
  }): Promise<LegacySpreadsheetGrid> {
    const grid = await this.gridClient.readGrid({
      spreadsheetId: request.spreadsheetId,
      ...(request.ranges !== undefined ? { ranges: request.ranges } : {}),
    });
    return {
      spreadsheetId: grid.spreadsheetId,
      sheets: grid.sheets.map((sheet) => ({
        sheetId: sheet.sheetId,
        title: sheet.title,
        rows: sheet.rows.map((row) => ({
          rowNumber: row.rowNumber,
          cells: row.cells.map((cell) => ({
            columnIndex: cell.columnIndex,
            formattedValue: cell.formattedValue,
            userEnteredValue: cell.userEnteredValue,
            userEnteredFormula: cell.userEnteredFormula,
            effectiveValue: cell.effectiveValue,
            link: cell.link,
            ...(cell.linkAnomaly !== undefined ? { linkAnomaly: cell.linkAnomaly } : {}),
            ...(cell.candidateLinks !== undefined ? { candidateLinks: cell.candidateLinks } : {}),
          })),
        })),
      })),
    };
  }
}
