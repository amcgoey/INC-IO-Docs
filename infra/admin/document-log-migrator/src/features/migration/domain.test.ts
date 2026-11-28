import { describe, it, expect, vi } from 'vitest';
import type {
  DocumentLogTargetPort,
  LegacyGridCell,
  LegacyLogReaderPort,
  LegacySpreadsheetGrid,
  TargetLogResolution,
} from './ports';
import { LogMigrationService } from './domain';

function makeCell(
  columnIndex: number,
  formattedValue: string | null,
  overrides: Partial<LegacyGridCell> = {}
): LegacyGridCell {
  return {
    columnIndex,
    formattedValue,
    userEnteredValue: formattedValue,
    userEnteredFormula: null,
    effectiveValue: formattedValue,
    link: null,
    ...overrides,
  };
}

describe('LogMigrationService.inspect (Submittal Arch)', () => {
  const readyTarget: TargetLogResolution = {
    status: 'ready',
    space: {
      id: 'space-26e35',
      typeId: 'projects',
      name: '26E35 Project',
      abstractStorageId: 'drive-26e35',
    },
    spreadsheetId: 'target-sheet-1',
    logName: '26E35 Project Document Log',
    optionTables: {
      statuses: [
        { key: 'Open', properties: { key: 'Open' } },
        { key: 'Closed', properties: { key: 'Closed' } },
      ],
      actions: [
        { key: 'REC', name: 'Received', properties: { key: 'REC', name: 'Received', suffix: '', order: '1' } },
        { key: 'RR', name: 'Revise and Resubmit', properties: { key: 'RR', name: 'Revise and Resubmit', suffix: ' RR', order: '2' } },
      ],
      contacts: [
        { key: 'INC', name: 'INC Architecture', properties: { key: 'INC', name: 'INC Architecture' } },
      ],
    },
  };

  it('inspects Submittal Arch by header name, skips blank/#REF! rows, ignores derived columns, warns on manual Log - * rows, and flags deviations & link anomalies', async () => {
    const legacyGrid: LegacySpreadsheetGrid = {
      spreadsheetId: 'legacy-arch-1',
      sheets: [
        {
          sheetId: 1,
          title: 'Log',
          rows: [
            {
              rowNumber: 1,
              cells: [makeCell(0, '26E35 Submittal Log')],
            },
            {
              rowNumber: 2,
              cells: [
                makeCell(0, 'Title'),
                makeCell(1, 'Status'),
                makeCell(2, 'Section'),
                makeCell(3, 'Number'),
                makeCell(4, 'Revision'),
                makeCell(5, 'Date'),
                makeCell(6, 'Contact'),
                makeCell(7, 'Action'),
                makeCell(8, 'Notes'),
                makeCell(9, 'Link'),
                makeCell(10, 'Calc File Name'),
                makeCell(11, 'Contact History'),
                makeCell(12, 'Custom Column'),
              ],
            },
            {
              rowNumber: 3,
              cells: [
                makeCell(0, 'Waterproofing'),
                makeCell(1, 'Open'),
                makeCell(2, '071200'),
                makeCell(3, '001'),
                makeCell(4, '0'),
                makeCell(5, '260115'),
                makeCell(6, 'INC'),
                makeCell(7, 'REC'),
                makeCell(8, 'Initial submission'),
                makeCell(9, 'PDF', { link: 'https://drive.google.com/file/d/pdf1/view' }),
                makeCell(10, '071200-001-0 Waterproofing', { userEnteredFormula: '=B3&"-"&C3' }),
                makeCell(11, 'INC'),
                makeCell(12, 'extra'),
              ],
            },
            // Multi-row #REF! / whitespace formula row -> must be skipped
            {
              rowNumber: 4,
              cells: [
                makeCell(0, '#REF!', { userEnteredFormula: '=A3', effectiveValue: '#REF!' }),
                makeCell(1, '   ', { userEnteredFormula: '=IF(A4="","",A4)' }),
                makeCell(2, ''),
                makeCell(10, '#REF!', { userEnteredFormula: '=A4' }),
              ],
            },
            // Blank row separating groups -> must be skipped
            {
              rowNumber: 5,
              cells: [makeCell(0, ''), makeCell(1, null)],
            },
            // Row with legacy status/action deviation and multi-link anomaly
            {
              rowNumber: 6,
              cells: [
                makeCell(0, 'Stone Cladding'),
                makeCell(1, 'No Objection as Corrected'),
                makeCell(2, '044300'),
                makeCell(3, '002'),
                makeCell(4, '1'),
                makeCell(5, '260201'),
                makeCell(6, 'PMG'),
                makeCell(7, 'Custom Action'),
                makeCell(8, ''),
                makeCell(9, 'Two Links', {
                  link: null,
                  linkAnomaly: 'multiple_links',
                  candidateLinks: [
                    'https://drive.google.com/file/d/a/view',
                    'https://drive.google.com/file/d/b/view',
                  ],
                }),
              ],
            },
          ],
        },
        {
          sheetId: 2,
          title: 'Log - Open',
          rows: [
            {
              rowNumber: 1,
              cells: [makeCell(0, 'Status'), makeCell(1, 'Title')],
            },
            // Formula-driven row -> should NOT warn
            {
              rowNumber: 2,
              cells: [
                makeCell(0, 'Open', { userEnteredFormula: '=FILTER(Log!A3:B10, Log!B3:B10="Open")' }),
                makeCell(1, 'Waterproofing'),
              ],
            },
            // Manual non-formula row -> MUST warn
            {
              rowNumber: 3,
              cells: [makeCell(0, 'Open'), makeCell(1, 'Manual Entry Without Formula')],
            },
          ],
        },
      ],
    };

    const legacyReader: LegacyLogReaderPort = {
      readSpreadsheetGrid: vi.fn().mockResolvedValue(legacyGrid),
    };
    const targetPort: DocumentLogTargetPort = {
      resolveSpaceAndLog: vi.fn().mockResolvedValue(readyTarget),
      loadAliasDictionaries: vi.fn().mockResolvedValue({ contacts: { INC: ['@inc.nyc'] } }),
    };

    const service = new LogMigrationService(legacyReader, targetPort);
    const result = await service.inspect({
      documentTypeKey: 'submittal-arch',
      legacySpreadsheetId: 'legacy-arch-1',
      spaceNameOrId: '26E35',
    });

    expect(result.primarySheetName).toBe('Log');
    expect(result.skippedBlankOrErrorRows).toBe(2);
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]).toMatchObject({
      rowNumber: 3,
      fields: {
        title: 'Waterproofing',
        status: 'Open',
        section: '071200',
        number: '001',
        revision: '0',
        date: '260115',
        contact: 'INC',
        action: 'REC',
        notes: 'Initial submission',
      },
      link: 'https://drive.google.com/file/d/pdf1/view',
    });

    expect(result.headers.ignored).toEqual(['Calc File Name', 'Contact History']);
    expect(result.headers.unmapped).toEqual(['Custom Column']);

    expect(result.deviations.statuses).toEqual(['No Objection as Corrected']);
    expect(result.deviations.actions).toEqual(['Custom Action']);

    expect(result.warnings.some((w) => w.code === 'manual_view_tab_row' && w.sheetName === 'Log - Open' && w.rowNumber === 3)).toBe(true);
    expect(result.warnings.some((w) => w.code === 'manual_view_tab_row' && w.rowNumber === 2)).toBe(false);
    expect(result.warnings.some((w) => w.code === 'link_anomaly' && w.rowNumber === 6)).toBe(true);
    expect(result.warnings.some((w) => w.code === 'status_deviation')).toBe(true);
    expect(result.warnings.some((w) => w.code === 'action_deviation')).toBe(true);

    expect(result.draftPlan.targetSpreadsheetId).toBe('target-sheet-1');
    expect(result.draftPlan.contactCandidates).toEqual(['INC', 'PMG']);
  });

  it('surfaces ambiguous target DocumentSpace with 2+ logs', async () => {
    const legacyReader: LegacyLogReaderPort = {
      readSpreadsheetGrid: vi.fn().mockResolvedValue({
        spreadsheetId: 'legacy-arch-1',
        sheets: [
          {
            sheetId: 1,
            title: 'Log',
            rows: [
              {
                rowNumber: 1,
                cells: [makeCell(0, 'Status'), makeCell(1, 'Section'), makeCell(2, 'Number'), makeCell(3, 'Title')],
              },
              {
                rowNumber: 2,
                cells: [makeCell(0, 'Open'), makeCell(1, '071200'), makeCell(2, '001'), makeCell(3, 'Test')],
              },
            ],
          },
        ],
      }),
    };
    const targetPort: DocumentLogTargetPort = {
      resolveSpaceAndLog: vi.fn().mockResolvedValue({
        status: 'ambiguous',
        space: {
          id: 'space-1',
          typeId: 'projects',
          name: '26E35 Project',
          abstractStorageId: 'drive-1',
        },
        candidates: [
          { id: 'log-1', name: '26E35 Document Log', url: 'https://docs.google.com/spreadsheets/d/log-1' },
          { id: 'log-2', name: '26E35 Document Log Copy', url: 'https://docs.google.com/spreadsheets/d/log-2' },
        ],
        message: 'Multiple DocumentLogs found',
      }),
      loadAliasDictionaries: vi.fn().mockResolvedValue({}),
    };

    const service = new LogMigrationService(legacyReader, targetPort);
    const result = await service.inspect({
      documentTypeKey: 'submittal-arch',
      legacySpreadsheetId: 'legacy-arch-1',
      spaceNameOrId: '26E35',
    });

    expect(result.target.status).toBe('ambiguous');
    if (result.target.status === 'ambiguous') {
      expect(result.target.candidates).toHaveLength(2);
    }
    expect(result.warnings.some((w) => w.code === 'ambiguous_target_log')).toBe(true);
    expect(result.draftPlan.targetSpreadsheetId).toBeUndefined();
  });
});
