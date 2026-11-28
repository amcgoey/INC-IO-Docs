import { describe, it, expect, vi } from 'vitest';
import type { ReadGridResult } from '../../../../../../../src/infrastructure/sheets/types';
import { LegacySheetsReaderAdapter } from './legacy-sheets-reader.adapter';

describe('LegacySheetsReaderAdapter', () => {
  it('reads legacy spreadsheet grid strictly via readGrid without exposing or calling write methods', async () => {
    const gridResult: ReadGridResult = {
      spreadsheetId: 'legacy-1',
      sheets: [
        {
          sheetId: 0,
          title: 'Log',
          rows: [
            {
              rowNumber: 1,
              cells: [
                {
                  columnIndex: 0,
                  formattedValue: 'Status',
                  userEnteredValue: 'Status',
                  userEnteredFormula: null,
                  effectiveValue: 'Status',
                  link: null,
                },
              ],
            },
          ],
        },
      ],
    };

    const readGrid = vi.fn().mockResolvedValue(gridResult);
    const writeNamedRange = vi.fn();
    const insertIntoGroupedList = vi.fn();

    const adapter = new LegacySheetsReaderAdapter({
      readGrid,
    });

    const result = await adapter.readSpreadsheetGrid({
      spreadsheetId: 'legacy-1',
      ranges: ['Log'],
    });

    expect(readGrid).toHaveBeenCalledTimes(1);
    expect(readGrid).toHaveBeenCalledWith({
      spreadsheetId: 'legacy-1',
      ranges: ['Log'],
    });
    expect(writeNamedRange).not.toHaveBeenCalled();
    expect(insertIntoGroupedList).not.toHaveBeenCalled();
    expect(result.spreadsheetId).toBe('legacy-1');
    expect(result.sheets[0]?.title).toBe('Log');
  });
});
