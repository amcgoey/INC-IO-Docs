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

describe('LogMigrationService.inspect (Submittal FF&E)', () => {
  const readyTarget: TargetLogResolution = {
    status: 'ready',
    space: {
      id: 'space-grundy',
      typeId: 'projects',
      name: 'Grundy Project',
      abstractStorageId: 'drive-grundy',
    },
    spreadsheetId: 'target-ffe-sheet-1',
    logName: 'Grundy Project Document Log',
    optionTables: {
      statuses: [
        { key: 'Open', properties: { key: 'Open' } },
        { key: 'Closed', properties: { key: 'Closed' } },
      ],
      actions: [
        { key: 'REC', name: 'Received', properties: { key: 'REC', name: 'Received', suffix: '', order: '1' } },
      ],
      contacts: [
        { key: 'INC', name: 'INC Architecture', properties: { key: 'INC', name: 'INC Architecture' } },
      ],
      vendors: [
        { key: 'BM', name: 'Berman Falk', properties: { key: 'BM', name: 'Berman Falk' } },
      ],
    },
  };

  it('collects vendors from Log and Tag List, matches AliasDictionaries for contacts & vendors, proposes clean keys for unmatched entities, and flags Log vs Tag List disagreements without contact noise', async () => {
    const legacyGrid: LegacySpreadsheetGrid = {
      spreadsheetId: 'legacy-ffe-1',
      sheets: [
        {
          sheetId: 1,
          title: 'Log',
          rows: [
            {
              rowNumber: 1,
              cells: [
                makeCell(0, 'Status'),
                makeCell(1, 'Spec Tag'),
                makeCell(2, 'Related Tag'),
                makeCell(3, 'Revision'),
                makeCell(4, 'Spec Title'),
                makeCell(5, 'Vendor'),
                makeCell(6, 'Date'),
                makeCell(7, 'Contact'),
                makeCell(8, 'Action'),
                makeCell(9, 'Notes'),
                makeCell(10, 'Link'),
                makeCell(11, 'Calc File Name'),
              ],
            },
            // Row 2: Vendor matches via AliasDictionary ('Berman Falk' -> 'BM'), Contact matches via AliasDictionary ('Benjamin West' -> 'BW'), agrees with Tag List
            {
              rowNumber: 2,
              cells: [
                makeCell(0, 'Open'),
                makeCell(1, 'SE-101'),
                makeCell(2, ''),
                makeCell(3, '0'),
                makeCell(4, 'Lounge Chair'),
                makeCell(5, 'Berman Falk'),
                makeCell(6, '260301'),
                makeCell(7, 'Benjamin West'),
                makeCell(8, 'REC'),
                makeCell(9, 'Initial'),
                makeCell(10, 'PDF', { link: 'https://drive.google.com/file/d/ffe1/view' }),
                makeCell(11, 'SE-101-0 Berman Falk', { userEnteredFormula: '=B2&"-"&D2' }),
              ],
            },
            // Row 3: Unmatched vendor ('Herman Miller') & unmatched contact ('Studio One'), disagrees with Tag List on Vendor & Spec Title
            {
              rowNumber: 3,
              cells: [
                makeCell(0, 'Open'),
                makeCell(1, 'TB-202'),
                makeCell(2, 'SE-101'),
                makeCell(3, '1'),
                makeCell(4, 'Dining Table'),
                makeCell(5, 'Herman Miller'),
                makeCell(6, '260302'),
                makeCell(7, 'Studio One'),
                makeCell(8, 'REC'),
                makeCell(9, ''),
                makeCell(10, 'PDF', { link: 'https://drive.google.com/file/d/ffe2/view' }),
              ],
            },
          ],
        },
        {
          sheetId: 2,
          title: 'Tag List',
          rows: [
            {
              rowNumber: 1,
              cells: [
                makeCell(0, 'Spec Tag'),
                makeCell(1, 'Spec Title'),
                makeCell(2, 'Vendor Names'),
              ],
            },
            // Matches Log row 2 (BM == Berman Falk via alias/target, Lounge Chair == Lounge Chair) -> NO conflict
            {
              rowNumber: 2,
              cells: [
                makeCell(0, 'SE-101'),
                makeCell(1, 'Lounge Chair'),
                makeCell(2, 'BM'),
              ],
            },
            // Disagrees with Log row 3 on both Spec Title and Vendor; also introduces 'Ashley Lighting' vendor from Tag List
            {
              rowNumber: 3,
              cells: [
                makeCell(0, 'TB-202'),
                makeCell(1, 'Conference Table'),
                makeCell(2, 'Ashley Lighting'),
              ],
            },
          ],
        },
      ],
    };

    const legacyReader: LegacyLogReaderPort = {
      readSpreadsheetGrid: vi.fn().mockResolvedValue(legacyGrid),
    };
    const loadAliasDictionaries = vi.fn().mockResolvedValue({
      contacts: {
        INC: ['@inc.nyc', 'INC Architecture'],
        BW: ['@benjaminwest.com', 'Benjamin West'],
      },
      vendors: {
        BM: ['@bermanfalk.com', 'Berman Falk'],
        AL: ['@ashleylighting.com', 'Ashley Lighting'],
      },
    });
    const targetPort: DocumentLogTargetPort = {
      resolveSpaceAndLog: vi.fn().mockResolvedValue(readyTarget),
      loadAliasDictionaries,
    };

    const service = new LogMigrationService(legacyReader, targetPort);
    const result = await service.inspect({
      documentTypeKey: 'submittal-ffe',
      legacySpreadsheetId: 'legacy-ffe-1',
      spaceNameOrId: 'Grundy',
    });

    expect(loadAliasDictionaries).toHaveBeenCalledWith(['contacts', 'vendors']);
    expect(result.primarySheetName).toBe('Log');
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]?.fields).toMatchObject({
      status: 'Open',
      specTag: 'SE-101',
      revision: '0',
      specTitle: 'Lounge Chair',
      vendor: 'Berman Falk',
      date: '260301',
      contact: 'Benjamin West',
      action: 'REC',
    });

    // Vendors collected from BOTH Log and Tag List, matched via target option / AliasDictionary or proposed cleanly
    expect(result.draftPlan.optionMappings.vendors).toEqual({
      'Berman Falk': { rawValue: 'Berman Falk', proposedKey: 'BM', matchedBy: 'target_option' },
      BM: { rawValue: 'BM', proposedKey: 'BM', matchedBy: 'target_option' },
      'Herman Miller': { rawValue: 'Herman Miller', proposedKey: 'HM', matchedBy: 'proposed' },
      'Ashley Lighting': { rawValue: 'Ashley Lighting', proposedKey: 'AL', matchedBy: 'alias_dictionary' },
    });

    // Contacts matched via AliasDictionary or proposed cleanly
    expect(result.draftPlan.optionMappings.contacts).toEqual({
      'Benjamin West': { rawValue: 'Benjamin West', proposedKey: 'BW', matchedBy: 'alias_dictionary' },
      'Studio One': { rawValue: 'Studio One', proposedKey: 'SO', matchedBy: 'proposed' },
    });

    // Conflicts between Log and Tag List on Vendor and Spec Title for TB-202 are flagged
    const conflicts = result.warnings.filter((w) => w.code === 'secondary_source_conflict');
    expect(conflicts).toHaveLength(2);
    expect(conflicts.some((w) => w.rowNumber === 3 && w.details?.fieldKey === 'specTitle')).toBe(true);
    expect(conflicts.some((w) => w.rowNumber === 3 && w.details?.fieldKey === 'vendor')).toBe(true);

    // No conflict for SE-101 where 'Berman Falk' and 'BM' both resolve to 'BM'
    expect(conflicts.some((w) => w.rowNumber === 2)).toBe(false);

    // Expected Contacts differences (Benjamin West / Studio One not in target.optionTables.contacts) do NOT produce noise warnings
    expect(result.warnings.some((w) => w.code === 'status_deviation' || w.code === 'action_deviation')).toBe(false);
    expect(result.deviations.statuses).toEqual([]);
    expect(result.deviations.actions).toEqual([]);
  });

  it('handles missing Tag List tab gracefully and deduplicates colliding proposed option keys', async () => {
    const legacyReader: LegacyLogReaderPort = {
      readSpreadsheetGrid: vi.fn().mockResolvedValue({
        spreadsheetId: 'legacy-ffe-2',
        sheets: [
          {
            sheetId: 1,
            title: 'Submittal FF&E',
            rows: [
              {
                rowNumber: 1,
                cells: [
                  makeCell(0, 'Status'),
                  makeCell(1, 'Spec Tag'),
                  makeCell(2, 'Spec Title'),
                  makeCell(3, 'Vendor'),
                  makeCell(4, 'Contact'),
                ],
              },
              {
                rowNumber: 2,
                cells: [
                  makeCell(0, 'Open'),
                  makeCell(1, 'CH-101'),
                  makeCell(2, 'Task Chair'),
                  makeCell(3, 'Herman Miller'),
                  makeCell(4, 'Studio Alpha'),
                ],
              },
              {
                rowNumber: 3,
                cells: [
                  makeCell(0, 'Open'),
                  makeCell(1, 'CH-102'),
                  makeCell(2, 'Guest Chair'),
                  makeCell(3, 'Hallmark Mfg'),
                  makeCell(4, 'Studio Beta'),
                ],
              },
            ],
          },
        ],
      }),
    };
    const targetPort: DocumentLogTargetPort = {
      resolveSpaceAndLog: vi.fn().mockResolvedValue(readyTarget),
      loadAliasDictionaries: vi.fn().mockResolvedValue({ contacts: {}, vendors: {} }),
    };

    const service = new LogMigrationService(legacyReader, targetPort);
    const result = await service.inspect({
      documentTypeKey: 'submittal-ffe',
      legacySpreadsheetId: 'legacy-ffe-2',
      spaceNameOrId: 'Grundy',
    });

    expect(result.primarySheetName).toBe('Submittal FF&E');
    expect(result.warnings.some((w) => w.code === 'secondary_source_conflict')).toBe(false);
    expect(result.draftPlan.optionMappings.vendors).toEqual({
      'Hallmark Mfg': { rawValue: 'Hallmark Mfg', proposedKey: 'HM', matchedBy: 'proposed' },
      'Herman Miller': { rawValue: 'Herman Miller', proposedKey: 'HM2', matchedBy: 'proposed' },
    });
  });
});
