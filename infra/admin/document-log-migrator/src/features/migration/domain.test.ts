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

describe('LogMigrationService.plan', () => {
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
        { key: 'Approved as Noted', properties: { key: 'Approved as Noted' } },
        { key: 'Closed', properties: { key: 'Closed' } },
      ],
      actions: [
        { key: 'REC', name: 'Received', properties: { key: 'REC', name: 'Received', suffix: '', order: '1' } },
      ],
      contacts: [
        { key: 'INC', name: 'INC Architecture', properties: { key: 'INC', name: 'INC Architecture' } },
      ],
    },
  };

  function makeSampleInspection() {
    return {
      documentTypeKey: 'submittal-arch',
      legacySpreadsheetId: 'legacy-arch-1',
      primarySheetName: 'Log',
      headers: {
        mapped: { Status: 'status', Section: 'section', Number: 'number', Revision: 'revision', Title: 'title', Date: 'date', Contact: 'contact', Action: 'action' },
        ignored: [],
        unmapped: [],
      },
      skippedBlankOrErrorRows: 0,
      rows: [
        {
          rowNumber: 2,
          fields: { status: 'Open', section: '000000', number: '000', revision: '0', title: 'Test', date: '260101', contact: 'INC', action: 'REC' },
          link: null,
        },
        {
          rowNumber: 3,
          fields: { status: 'No Objection as Corrected', section: '071200', number: '001', revision: '0', title: 'Waterproofing', date: '260115', contact: 'PMG', action: 'REC' },
          link: 'https://drive.google.com/file/d/pdf1/view',
        },
        {
          rowNumber: 4,
          fields: { status: 'Open', section: '044300', number: '002', revision: null, title: 'Stone Cladding', date: '260201', contact: 'INC', action: 'REC' },
          link: null,
        },
      ],
      deviations: { statuses: ['No Objection as Corrected'], actions: [] },
      target: readyTarget,
      warnings: [],
      draftPlan: {
        version: 1 as const,
        documentTypeKey: 'submittal-arch',
        legacySpreadsheetId: 'legacy-arch-1',
        legacyTabName: 'Log',
        targetSpaceId: 'space-26e35',
        targetSpreadsheetId: 'target-sheet-1',
        columnMappings: { Status: 'status', Section: 'section', Number: 'number', Revision: 'revision', Title: 'title', Date: 'date', Contact: 'contact', Action: 'action' },
        statusMappings: { Open: 'Open', 'No Objection as Corrected': 'TODO:No Objection as Corrected' },
        actionMappings: { REC: 'REC' },
        contactCandidates: ['INC', 'PMG'],
        optionMappings: {},
        rowCount: 3,
      },
    };
  }

  function makeService() {
    const legacyReader: LegacyLogReaderPort = { readSpreadsheetGrid: vi.fn() };
    const targetPort: DocumentLogTargetPort = {
      resolveSpaceAndLog: vi.fn().mockResolvedValue(readyTarget),
      loadAliasDictionaries: vi.fn().mockResolvedValue({}),
    };
    return new LogMigrationService(legacyReader, targetPort);
  }

  it('refines draftPlan with presets, valueRules, row exclusions, row overrides, and baseline INC retention on fresh replace', async () => {
    const service = makeService();
    const inspection = makeSampleInspection();

    const result = await service.plan({
      inspection,
      basePlan: inspection.draftPlan,
      refinements: {
        targetMode: 'fresh',
        presets: ['legacy-status-normalization', 'strip-test-rows'],
        valueRules: [{ fieldKey: 'title', from: 'Stone Cladding', to: 'Exterior Stone Cladding' }],
        rowOverrides: { '4': { fields: { revision: '0' } } },
        configOptions: {
          contacts: [{ key: 'PMG', name: 'PMG Consultants', properties: { key: 'PMG', name: 'PMG Consultants' } }],
        },
      },
    });

    expect(result.plan.targetMode).toBe('fresh');
    expect(result.plan.configWriteMode).toBe('replace');
    expect(result.appliedPresets).toEqual(['legacy-status-normalization', 'strip-test-rows']);
    expect(result.plan.statusMappings['No Objection as Corrected']).toBe('Approved as Noted');
    expect(result.excludedRowCount).toBe(1);
    expect(result.includedRowCount).toBe(2);
    expect(result.plan.configOptions.contacts?.map((c) => c.key)).toEqual(['INC', 'PMG']);
    expect(result.planDigest).toMatch(/^sha256:[a-f0-9]{64}$/);
  });

  it('allows explicit removal of baseline INC in contacts and defaults configWriteMode to additive on merge', async () => {
    const service = makeService();
    const inspection = makeSampleInspection();

    const freshRemoved = await service.plan({
      inspection,
      basePlan: inspection.draftPlan,
      refinements: {
        targetMode: 'fresh',
        removedBaselineContactKeys: ['INC'],
        configOptions: {
          contacts: [{ key: 'PMG', name: 'PMG Consultants', properties: { key: 'PMG', name: 'PMG Consultants' } }],
        },
      },
    });
    expect(freshRemoved.plan.configOptions.contacts?.map((c) => c.key)).toEqual(['PMG']);

    const mergePlan = await service.plan({
      inspection,
      basePlan: inspection.draftPlan,
      refinements: {
        targetMode: 'merge',
      },
    });
    expect(mergePlan.plan.targetMode).toBe('merge');
    expect(mergePlan.plan.configWriteMode).toBe('additive');
  });
});

describe('LogMigrationService.dryRun', () => {
  const archSchemaSnapshot = {
    documentTypeKey: 'submittal-arch',
    fields: [
      { key: 'status', name: 'Status', required: true, options: { source: 'statuses', key: 'key' } },
      { key: 'section', name: 'Section', required: true, pattern: '^\\d{6}$' },
      { key: 'number', name: 'Number', required: true, pattern: '^\\d{3,}$' },
      { key: 'revision', name: 'Revision', required: true, minLength: 1, pattern: '^.*\\S+.*$' },
      { key: 'title', name: 'Title', required: true, minLength: 1, pattern: '^.*\\S+.*$' },
      { key: 'date', name: 'Date', required: true },
      { key: 'contact', name: 'Contact', required: true, minLength: 1, pattern: '^.*\\S+.*$', options: { source: 'contacts', key: 'key', name: 'name', allowUserInput: true } },
      { key: 'action', name: 'Action', required: true, options: { source: 'actions', key: 'key', name: 'name' } },
      { key: 'notes', name: 'Notes', required: false },
    ],
    optionSources: {
      statuses: { provider: 'document_log', properties: ['key'] },
      actions: { provider: 'document_log', properties: ['key', 'name', 'suffix', 'order'] },
      contacts: { provider: 'document_log', properties: ['key', 'name'] },
    },
    identity: {
      idGroup: '{{section}}-{{number}}',
      idDocument: '{{section}}-{{number}}-{{revision}}',
      id: '{{section}}-{{number}}-{{revision}}-{{date}}-{{action.order}}-{{contact.key}}',
    },
    grouping: {
      groupBy: 'idGroup',
      sortBy: 'id',
      groupSortOrder: 'asc' as const,
      rowSortOrder: 'asc' as const,
      duplicatePolicy: 'insert',
    },
  };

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
        { key: 'Approved as Noted', properties: { key: 'Approved as Noted' } },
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

  function makeInspection(rows: Array<{ rowNumber: number; fields: Record<string, string | null>; link?: string | null }>) {
    return {
      documentTypeKey: 'submittal-arch',
      legacySpreadsheetId: 'legacy-arch-1',
      primarySheetName: 'Log',
      headers: {
        mapped: { Status: 'status', Section: 'section', Number: 'number', Revision: 'revision', Title: 'title', Date: 'date', Contact: 'contact', Action: 'action' },
        ignored: [],
        unmapped: [],
      },
      skippedBlankOrErrorRows: 0,
      rows: rows.map((r) => ({ rowNumber: r.rowNumber, fields: r.fields, link: r.link ?? null })),
      deviations: { statuses: [], actions: [] },
      target: readyTarget,
      warnings: [],
      draftPlan: {
        version: 1 as const,
        documentTypeKey: 'submittal-arch',
        legacySpreadsheetId: 'legacy-arch-1',
        legacyTabName: 'Log',
        targetSpaceId: 'space-26e35',
        targetSpreadsheetId: 'target-sheet-1',
        columnMappings: { Status: 'status', Section: 'section', Number: 'number', Revision: 'revision', Title: 'title', Date: 'date', Contact: 'contact', Action: 'action' },
        statusMappings: { Open: 'Open' },
        actionMappings: { REC: 'REC' },
        contactCandidates: ['INC'],
        optionMappings: {},
        rowCount: rows.length,
      },
    };
  }

  it('Tier 1 blocks when any token referenced by grouping.groupBy (idGroup) is blank, even if row is in approvedPartialRows', async () => {
    const inspection = makeInspection([
      {
        rowNumber: 3,
        fields: { status: 'Open', section: '071200', number: null, revision: '0', title: 'Waterproofing', date: '260115', contact: 'INC', action: 'REC' },
      },
    ]);
    const legacyReader: LegacyLogReaderPort = { readSpreadsheetGrid: vi.fn() };
    const targetPort: DocumentLogTargetPort = {
      resolveSpaceAndLog: vi.fn().mockResolvedValue(readyTarget),
      loadAliasDictionaries: vi.fn().mockResolvedValue({}),
      loadDocumentTypeSchema: vi.fn().mockResolvedValue(archSchemaSnapshot),
      readTargetLogEntries: vi.fn().mockResolvedValue([]),
    };
    const service = new LogMigrationService(legacyReader, targetPort);
    const { plan } = await service.plan({
      inspection,
      basePlan: inspection.draftPlan,
      refinements: {
        targetMode: 'fresh',
        approvedPartialRows: [{ rowNumber: 3, reason: 'Try approving blank number' }],
      },
    });

    const dryRun = await service.dryRun({ plan, inspection });
    expect(dryRun.status).toBe('blocked');
    expect(dryRun.tier1Errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'blank_id_group_token',
          rowNumber: 3,
          field: 'number',
        }),
      ])
    );
  });

  it('Tier 2 blocks unapproved DocumentSchema violations and permits approved partial rows while emitting expected partial_hydration manifest', async () => {
    const inspection = makeInspection([
      {
        rowNumber: 3,
        fields: { status: 'Open', section: '071200', number: '001', revision: null, title: 'Waterproofing', date: '260115', contact: 'INC', action: 'REC' },
      },
      {
        rowNumber: 4,
        fields: { status: 'Open', section: '044300', number: '002', revision: '0', title: 'Stone', date: '260201', contact: 'INC', action: 'REC' },
      },
    ]);
    const legacyReader: LegacyLogReaderPort = { readSpreadsheetGrid: vi.fn() };
    const targetPort: DocumentLogTargetPort = {
      resolveSpaceAndLog: vi.fn().mockResolvedValue(readyTarget),
      loadAliasDictionaries: vi.fn().mockResolvedValue({}),
      loadDocumentTypeSchema: vi.fn().mockResolvedValue(archSchemaSnapshot),
      readTargetLogEntries: vi.fn().mockResolvedValue([]),
    };
    const service = new LogMigrationService(legacyReader, targetPort);

    const unapprovedPlan = await service.plan({
      inspection,
      basePlan: inspection.draftPlan,
      refinements: { targetMode: 'fresh' },
    });
    const blocked = await service.dryRun({ plan: unapprovedPlan.plan, inspection });
    expect(blocked.status).toBe('blocked');
    expect(blocked.tier1Errors).toHaveLength(0);
    expect(blocked.tier2BlockingErrors).toHaveLength(1);
    expect(blocked.tier2BlockingErrors[0]).toMatchObject({
      code: 'unapproved_partial_row',
      rowNumber: 3,
      idGroup: '071200-001',
    });

    const approvedPlan = await service.plan({
      inspection,
      basePlan: inspection.draftPlan,
      refinements: {
        targetMode: 'fresh',
        approvedPartialRows: [{ rowNumber: 3, reason: 'Legacy row missing revision' }],
      },
    });
    const passed = await service.dryRun({ plan: approvedPlan.plan, inspection });
    expect(passed.status).toBe('passed');
    expect(passed.planDigest).toBe(approvedPlan.planDigest);
    expect(passed.manifest).toMatchObject({
      version: 1,
      documentTypeKey: 'submittal-arch',
      planDigest: approvedPlan.planDigest,
      targetSpreadsheetId: 'target-sheet-1',
      targetMode: 'fresh',
      configWriteMode: 'replace',
      expectedReadStatus: 'partial_hydration',
    });
    expect(passed.manifest.expectedWarnings).toEqual([
      expect.objectContaining({
        rowNumber: 3,
        idGroup: '071200-001',
        field: 'revision',
      }),
    ]);
    expect(passed.reportMarkdown).toContain('PASSED');
    expect(passed.reportMarkdown).toContain(approvedPlan.planDigest);
  });

  it('diffs merge mode with Identity.id (including contact.key) collision preview and additive _Config diff', async () => {
    const inspection = makeInspection([
      {
        rowNumber: 3,
        fields: { status: 'Open', section: '071200', number: '001', revision: '0', title: 'Waterproofing', date: '260115', contact: 'INC', action: 'REC' },
      },
      {
        rowNumber: 4,
        fields: { status: 'Open', section: '071200', number: '001', revision: '0', title: 'Waterproofing', date: '260115', contact: 'PMG', action: 'REC' },
      },
    ]);
    const legacyReader: LegacyLogReaderPort = { readSpreadsheetGrid: vi.fn() };
    const targetPort: DocumentLogTargetPort = {
      resolveSpaceAndLog: vi.fn().mockResolvedValue(readyTarget),
      loadAliasDictionaries: vi.fn().mockResolvedValue({}),
      loadDocumentTypeSchema: vi.fn().mockResolvedValue(archSchemaSnapshot),
      readTargetLogEntries: vi.fn().mockResolvedValue([
        { rowNumber: 5, identityId: '071200-001-0-260115-1-INC', idGroup: '071200-001' },
      ]),
    };
    const service = new LogMigrationService(legacyReader, targetPort);
    const { plan } = await service.plan({
      inspection,
      basePlan: inspection.draftPlan,
      refinements: {
        targetMode: 'merge',
        configOptions: {
          contacts: [
            { key: 'INC', name: 'INC Architecture', properties: { key: 'INC', name: 'INC Architecture' } },
            { key: 'PMG', name: 'PMG Consultants', properties: { key: 'PMG', name: 'PMG Consultants' } },
          ],
        },
      },
    });

    const dryRun = await service.dryRun({ plan, inspection });
    expect(dryRun.status).toBe('passed');
    expect(dryRun.diff.existingRowCount).toBe(1);
    expect(dryRun.diff.plannedRowCount).toBe(2);
    expect(dryRun.diff.collisions).toEqual([
      {
        rowNumber: 3,
        idGroup: '071200-001',
        identityId: '071200-001-0-260115-1-INC',
        reason: 'duplicate_identity_id',
      },
    ]);
    expect(dryRun.diff.toAddCount).toBe(1);
    expect(dryRun.diff.configDiff.contacts).toMatchObject({
      mode: 'additive',
      existingCount: 1,
      plannedCount: 2,
      toAddKeys: ['PMG'],
    });
  });

  it('supports create and replace-tab target modes and generic submittal-ffe DocumentTypeDefinition', async () => {
    const ffeSchemaSnapshot = {
      documentTypeKey: 'submittal-ffe',
      fields: [
        { key: 'status', name: 'Status', required: true, options: { source: 'statuses', key: 'key' } },
        { key: 'specTag', name: 'Spec Tag', required: true, minLength: 1, pattern: '^.*\\S+.*$', options: { source: 'specs', key: 'key', allowUserInput: true } },
        { key: 'revision', name: 'Revision', required: true, minLength: 1, pattern: '^.*\\S+.*$' },
        { key: 'specTitle', name: 'Spec Title', required: true, minLength: 1, pattern: '^.*\\S+.*$' },
        { key: 'vendor', name: 'Vendor', required: true, minLength: 1, pattern: '^.*\\S+.*$', options: { source: 'vendors', key: 'key', name: 'name', allowUserInput: true } },
        { key: 'date', name: 'Date', required: true },
        { key: 'contact', name: 'Contact', required: true, minLength: 1, pattern: '^.*\\S+.*$', options: { source: 'contacts', key: 'key', name: 'name', allowUserInput: true } },
        { key: 'action', name: 'Action', required: true, options: { source: 'actions', key: 'key', name: 'name' } },
      ],
      optionSources: {
        statuses: { provider: 'document_log', properties: ['key'] },
        actions: { provider: 'document_log', properties: ['key', 'name', 'suffix', 'order'] },
        contacts: { provider: 'document_log', properties: ['key', 'name'] },
      },
      identity: {
        idGroup: '{{specTag.key}}',
        idDocument: '{{specTag.key}}-{{revision}}',
        id: '{{specTag.key}}-{{revision}}-{{date}}-{{action.order}}-{{contact.key}}',
      },
      grouping: {
        groupBy: 'idGroup',
        sortBy: 'id',
        groupSortOrder: 'asc' as const,
        rowSortOrder: 'asc' as const,
        duplicatePolicy: 'insert',
      },
    };

    const ffeInspection = {
      ...makeInspection([
        {
          rowNumber: 3,
          fields: { status: 'Open', specTag: 'LT-108', revision: '0', specTitle: 'Pendant', vendor: 'FLOS', date: '260115', contact: 'INC', action: 'REC' },
        },
      ]),
      documentTypeKey: 'submittal-ffe',
      target: {
        status: 'missing_log' as const,
        space: readyTarget.space,
        expectedFolderPath: '3 FFE',
        message: 'No DocumentLog found',
      },
      draftPlan: {
        version: 1 as const,
        documentTypeKey: 'submittal-ffe',
        legacySpreadsheetId: 'legacy-ffe-1',
        legacyTabName: 'Log',
        targetSpaceId: 'space-26e35',
        columnMappings: {},
        statusMappings: { Open: 'Open' },
        actionMappings: { REC: 'REC' },
        contactCandidates: ['INC'],
        optionMappings: {},
        rowCount: 1,
      },
    };

    const legacyReader: LegacyLogReaderPort = { readSpreadsheetGrid: vi.fn() };
    const targetPort: DocumentLogTargetPort = {
      resolveSpaceAndLog: vi.fn().mockResolvedValue(ffeInspection.target),
      loadAliasDictionaries: vi.fn().mockResolvedValue({}),
      loadDocumentTypeSchema: vi.fn().mockResolvedValue(ffeSchemaSnapshot),
      readTargetLogEntries: vi.fn().mockResolvedValue([]),
    };
    const service = new LogMigrationService(legacyReader, targetPort);
    const { plan } = await service.plan({
      inspection: ffeInspection,
      basePlan: ffeInspection.draftPlan,
      refinements: {
        targetMode: 'create',
        configOptions: {
          statuses: [{ key: 'Open', properties: { key: 'Open' } }],
          actions: [{ key: 'REC', name: 'Received', properties: { key: 'REC', name: 'Received', suffix: '', order: '1' } }],
        },
      },
    });

    const dryRun = await service.dryRun({ plan, inspection: ffeInspection });
    expect(dryRun.status).toBe('passed');
    expect(dryRun.manifest.targetSpreadsheetId).toBeNull();
    expect(dryRun.manifest.targetMode).toBe('create');
    expect(dryRun.diff.toAddCount).toBe(1);
    expect(dryRun.diff.toRemoveCount).toBe(0);
  });
});

describe('LogMigrationService.apply & verify (Ticket #399)', () => {
  const readyTarget = {
    status: 'ready' as const,
    space: {
      id: 'space-26e35',
      typeId: 'projects',
      name: '26E35 Project',
      abstractStorageId: 'drive-26e35',
    },
    spreadsheetId: 'target-log-1',
    logName: '26E35 Project Document Log',
    optionTables: {
      statuses: [{ key: 'Open', properties: { key: 'Open' } }],
      actions: [{ key: 'REC', name: 'Received', properties: { key: 'REC', name: 'Received', suffix: '', order: '1' } }],
      contacts: [{ key: 'INC', name: 'INC Architecture', properties: { key: 'INC', name: 'INC Architecture' } }],
    },
  };

  const archSchemaSnapshot = {
    documentTypeKey: 'submittal-arch',
    fields: [
      { key: 'status', name: 'Status', required: true, options: { source: 'statuses', key: 'key' } },
      { key: 'section', name: 'Section', required: true },
      { key: 'number', name: 'Number', required: true },
      { key: 'revision', name: 'Revision', required: true },
      { key: 'title', name: 'Title', required: true },
      { key: 'date', name: 'Date', required: true },
      { key: 'contact', name: 'Contact', required: true, options: { source: 'contacts', key: 'key', allowUserInput: true } },
      { key: 'action', name: 'Action', required: true, options: { source: 'actions', key: 'key', name: 'name' } },
    ],
    identity: {
      idGroup: '{{section}}-{{number}}',
      idDocument: '{{section}}-{{number}}-{{revision}}',
      id: '{{section}}-{{number}}-{{revision}}-{{date}}-{{action.order}}-{{contact.key}}',
    },
    grouping: {
      groupBy: 'idGroup',
      sortBy: 'id',
      groupSortOrder: 'asc' as const,
      rowSortOrder: 'asc' as const,
      duplicatePolicy: 'insert',
    },
  };

  function makeApplyFixture(overrides?: {
    target?: TargetLogResolution;
  }) {
    const target = overrides?.target ?? readyTarget;
    const inspection = {
      documentTypeKey: 'submittal-arch',
      legacySpreadsheetId: 'legacy-arch-1',
      primarySheetName: 'Log',
      headers: { mapped: {}, ignored: [], unmapped: [] },
      skippedBlankOrErrorRows: 0,
      rows: [
        {
          rowNumber: 3,
          fields: {
            status: 'Open',
            section: '071200',
            number: '001',
            revision: '0',
            title: 'Waterproofing',
            date: '260115',
            contact: 'INC',
            action: 'REC',
          },
          link: 'https://drive.google.com/file/d/pdf-1',
        },
      ],
      deviations: { statuses: [], actions: [] },
      target,
      warnings: [],
      draftPlan: {
        version: 1 as const,
        documentTypeKey: 'submittal-arch',
        legacySpreadsheetId: 'legacy-arch-1',
        legacyTabName: 'Log',
        targetSpaceId: 'space-26e35',
        ...(target.status === 'ready' ? { targetSpreadsheetId: target.spreadsheetId } : {}),
        columnMappings: {},
        statusMappings: { Open: 'Open' },
        actionMappings: { REC: 'REC' },
        contactCandidates: ['INC'],
        optionMappings: {},
        rowCount: 1,
      },
    };
    return inspection;
  }

  it('rejects apply when dry-run manifest is stale (planDigest, targetSpreadsheetId, targetMode, or blocked status)', async () => {
    const inspection = makeApplyFixture();
    const targetPort: DocumentLogTargetPort = {
      resolveSpaceAndLog: vi.fn().mockResolvedValue(readyTarget),
      loadAliasDictionaries: vi.fn().mockResolvedValue({}),
      loadDocumentTypeSchema: vi.fn().mockResolvedValue(archSchemaSnapshot),
      readTargetLogEntries: vi.fn().mockResolvedValue([]),
      writeLogBatch: vi.fn(),
      verifyLiveHydration: vi.fn(),
    };
    const service = new LogMigrationService({ readSpreadsheetGrid: vi.fn() }, targetPort);
    const { plan } = await service.plan({
      inspection,
      basePlan: inspection.draftPlan,
      refinements: { targetMode: 'fresh' },
    });
    const dryRun = await service.dryRun({ plan, inspection });
    expect(dryRun.status).toBe('passed');

    // 1. Stale planDigest
    await expect(
      service.apply({
        plan: { ...plan, presets: ['some-new-preset'] },
        inspection,
        expectedWarningManifest: dryRun.manifest,
        dryRunStatus: dryRun.status,
      })
    ).rejects.toThrow(/planDigest/i);

    // 2. Target spreadsheet ID mismatch
    await expect(
      service.apply({
        plan,
        inspection,
        expectedWarningManifest: { ...dryRun.manifest, targetSpreadsheetId: 'other-log' },
        dryRunStatus: dryRun.status,
      })
    ).rejects.toThrow(/targetSpreadsheetId/i);

    // 3. Target mode mismatch
    await expect(
      service.apply({
        plan,
        inspection,
        expectedWarningManifest: { ...dryRun.manifest, targetMode: 'merge' },
        dryRunStatus: dryRun.status,
      })
    ).rejects.toThrow(/targetMode/i);

    // 4. Blocked dry-run status
    await expect(
      service.apply({
        plan,
        inspection,
        expectedWarningManifest: dryRun.manifest,
        dryRunStatus: 'blocked',
      })
    ).rejects.toThrow(/blocked/i);

    expect(targetPort.writeLogBatch).not.toHaveBeenCalled();
  });

  it('provisions a fresh DocumentLog via copyLog when missing and targetMode is create, bulk-writes rows, and runs immediate live verify', async () => {
    const missingTarget = {
      status: 'missing_log' as const,
      space: readyTarget.space,
      expectedFolderPath: '3 Submittals',
      message: 'No DocumentLog found',
    };
    const inspection = makeApplyFixture({ target: missingTarget });

    const provisionFreshLog = vi.fn().mockResolvedValue({
      created: true,
      spreadsheetId: 'created-log-99',
      logName: '26E35 Project Document Log',
    });
    const writeLogBatch = vi.fn().mockResolvedValue({
      spreadsheetId: 'created-log-99',
      sheetName: 'Submittal Arch',
      writtenRows: 1,
      groupCount: 1,
    });
    const verifyLiveHydration = vi.fn().mockResolvedValue({
      spreadsheetId: 'created-log-99',
      sheetName: 'Submittal Arch',
      entriesCount: 1,
      warnings: [],
      optionTableErrors: [],
    });

    const targetPort: DocumentLogTargetPort = {
      resolveSpaceAndLog: vi.fn().mockResolvedValue(missingTarget),
      loadAliasDictionaries: vi.fn().mockResolvedValue({}),
      loadDocumentTypeSchema: vi.fn().mockResolvedValue(archSchemaSnapshot),
      provisionFreshLog,
      writeLogBatch,
      verifyLiveHydration,
    };
    const service = new LogMigrationService({ readSpreadsheetGrid: vi.fn() }, targetPort);
    const { plan } = await service.plan({
      inspection,
      basePlan: inspection.draftPlan,
      refinements: {
        targetMode: 'create',
        configOptions: readyTarget.optionTables,
      },
    });
    const dryRun = await service.dryRun({ plan, inspection });
    expect(dryRun.status).toBe('passed');

    const applyResult = await service.apply({
      plan,
      inspection,
      expectedWarningManifest: dryRun.manifest,
      dryRunStatus: dryRun.status,
    });

    expect(provisionFreshLog).toHaveBeenCalledTimes(1);
    expect(writeLogBatch).toHaveBeenCalledTimes(1);
    expect(writeLogBatch.mock.calls[0]?.[0]?.selectedLogId).toBe('created-log-99');
    expect(writeLogBatch.mock.calls[0]?.[0]?.allowNonEmpty).toBe(false);
    expect(verifyLiveHydration).toHaveBeenCalledTimes(1);
    expect(applyResult.status).toBe('applied');
    expect(applyResult.createdNewLog).toBe(true);
    expect(applyResult.spreadsheetId).toBe('created-log-99');
    expect(applyResult.verification.status).toBe('passed');
  });

  it('requires explicit --log-id and never calls provisionFreshLog (copyLog) when space is ambiguous', async () => {
    const ambiguousTarget = {
      status: 'ambiguous' as const,
      space: readyTarget.space,
      candidates: [
        { id: 'log-a', name: 'Log A', url: 'https://docs.google.com/spreadsheets/d/log-a' },
        { id: 'log-b', name: 'Log B', url: 'https://docs.google.com/spreadsheets/d/log-b' },
      ],
      message: 'Multiple DocumentLogs found',
    };
    const inspection = makeApplyFixture({ target: ambiguousTarget });
    const provisionFreshLog = vi.fn();
    const writeLogBatch = vi.fn();

    const targetPort: DocumentLogTargetPort = {
      resolveSpaceAndLog: vi.fn().mockResolvedValue(ambiguousTarget),
      loadAliasDictionaries: vi.fn().mockResolvedValue({}),
      loadDocumentTypeSchema: vi.fn().mockResolvedValue(archSchemaSnapshot),
      provisionFreshLog,
      writeLogBatch,
    };

    const service = new LogMigrationService({ readSpreadsheetGrid: vi.fn() }, targetPort);
    const { plan, planDigest } = await service.plan({
      inspection,
      basePlan: inspection.draftPlan,
      refinements: { targetMode: 'create' },
    });

    await expect(
      service.apply({
        plan,
        inspection,
        expectedWarningManifest: {
          version: 1,
          documentTypeKey: 'submittal-arch',
          planDigest,
          targetSpreadsheetId: null,
          targetMode: 'create',
          configWriteMode: 'replace',
          expectedReadStatus: 'ready',
          expectedWarnings: [],
        },
        dryRunStatus: 'passed',
      })
    ).rejects.toThrow(/--log-id|ambiguous/i);

    expect(provisionFreshLog).not.toHaveBeenCalled();
    expect(writeLogBatch).not.toHaveBeenCalled();
  });

  it('fails verify when live hydration returns an unexpected warning not in expected-warnings.manifest.json, and passes when warnings match manifest', async () => {
    const verifyLiveHydration = vi
      .fn()
      .mockResolvedValueOnce({
        spreadsheetId: 'target-log-1',
        sheetName: 'Submittal Arch',
        entriesCount: 1,
        warnings: [
          { rowNumber: 6, field: 'title', message: 'Field "title" (Title) is required.' },
        ],
        optionTableErrors: [],
      })
      .mockResolvedValueOnce({
        spreadsheetId: 'target-log-1',
        sheetName: 'Submittal Arch',
        entriesCount: 1,
        warnings: [
          { rowNumber: 6, field: 'title', message: 'Field "title" (Title) is required.' },
          { rowNumber: 6, field: 'action', message: 'value "BAD" is not a valid option in "actions"' },
        ],
        optionTableErrors: [],
      });

    const targetPort: DocumentLogTargetPort = {
      resolveSpaceAndLog: vi.fn().mockResolvedValue(readyTarget),
      loadAliasDictionaries: vi.fn().mockResolvedValue({}),
      verifyLiveHydration,
    };
    const service = new LogMigrationService({ readSpreadsheetGrid: vi.fn() }, targetPort);

    const manifest = {
      version: 1 as const,
      documentTypeKey: 'submittal-arch',
      planDigest: 'abc',
      targetSpreadsheetId: 'target-log-1',
      targetMode: 'fresh' as const,
      configWriteMode: 'replace' as const,
      expectedReadStatus: 'partial_hydration' as const,
      expectedWarnings: [
        {
          rowNumber: 3,
          idGroup: '071200-001',
          identityId: '071200-001-0-260115-1-INC',
          field: 'title',
          message: 'Field "title" (Title) is required.',
        },
      ],
    };

    const passRes = await service.verify({
      documentTypeKey: 'submittal-arch',
      spaceNameOrId: 'space-26e35',
      selectedLogId: 'target-log-1',
      expectedWarningManifest: manifest,
      expectedRowCount: 1,
    });
    expect(passRes.status).toBe('passed');
    expect(passRes.unexpectedWarnings).toEqual([]);

    const failRes = await service.verify({
      documentTypeKey: 'submittal-arch',
      spaceNameOrId: 'space-26e35',
      selectedLogId: 'target-log-1',
      expectedWarningManifest: manifest,
      expectedRowCount: 1,
    });
    expect(failRes.status).toBe('failed');
    expect(failRes.unexpectedWarnings).toHaveLength(1);
    expect(failRes.unexpectedWarnings[0]?.field).toBe('action');
  });

  it('blocks dryRun and apply when configWriteMode is replace on merge targetMode and a retained target row references a removed option (orphaned-option pre-flight guard)', async () => {
    const targetWithCustomContact = {
      ...readyTarget,
      optionTables: {
        ...readyTarget.optionTables,
        contacts: [
          { key: 'INC', name: 'INC Architecture', properties: { key: 'INC', name: 'INC Architecture' } },
          { key: 'LEGACY_C', name: 'Legacy Consultant', properties: { key: 'LEGACY_C', name: 'Legacy Consultant' } },
        ],
      },
    };
    const inspection = makeApplyFixture({ target: targetWithCustomContact });
    const writeLogBatch = vi.fn();
    const targetPort: DocumentLogTargetPort = {
      resolveSpaceAndLog: vi.fn().mockResolvedValue(targetWithCustomContact),
      loadAliasDictionaries: vi.fn().mockResolvedValue({ contacts: {}, vendors: {}, specs: {} }),
      loadDocumentTypeSchema: vi.fn().mockResolvedValue(archSchemaSnapshot),
      readTargetLogEntries: vi.fn().mockResolvedValue([
        {
          rowNumber: 6,
          identityId: '071200-001-0-260110-1-LEGACY_C',
          idGroup: '071200-001',
          data: { contact: 'LEGACY_C', status: 'Open', action: 'REC' },
        },
      ]),
      writeLogBatch,
    };

    const service = new LogMigrationService({ readSpreadsheetGrid: vi.fn() }, targetPort);
    const { plan, planDigest } = await service.plan({
      inspection,
      basePlan: inspection.draftPlan,
      refinements: {
        targetMode: 'merge',
        configWriteMode: 'replace',
        configOptions: {
          contacts: [
            { key: 'INC', name: 'INC Architecture', properties: { key: 'INC', name: 'INC Architecture' } },
          ],
        },
      },
    });

    const dryRunRes = await service.dryRun({ plan, inspection });
    expect(dryRunRes.status).toBe('blocked');
    expect(dryRunRes.tier1Errors.some((e) => e.code === 'orphaned_option_reference')).toBe(true);

    await expect(
      service.apply({
        plan,
        inspection,
        expectedWarningManifest: {
          version: 1,
          dryRunStatus: 'passed',
          documentTypeKey: 'submittal-arch',
          planDigest,
          targetSpreadsheetId: 'target-log-1',
          targetMode: 'merge',
          configWriteMode: 'replace',
          expectedReadStatus: 'ready',
          expectedWarnings: [],
        },
        dryRunStatus: 'passed',
      })
    ).rejects.toThrow(/orphan/i);
    expect(writeLogBatch).not.toHaveBeenCalled();
  });

  it('passes configOptions and configWriteMode as optionWrites from apply to writeLogBatch (including 0-item replace and retained INC) and verifies hydrated option tables', async () => {
    const missingLogTarget = {
      status: 'missing_log' as const,
      space: readyTarget.space,
      expectedFolderPath: '3 Submittals',
      message: 'No log found',
    };
    const inspection = makeApplyFixture({ target: missingLogTarget });
    const writeLogBatch = vi.fn().mockResolvedValue({
      spreadsheetId: 'new-log-1',
      sheetName: 'Submittal Arch',
      writtenRows: 1,
      groupCount: 1,
    });
    const targetPort: DocumentLogTargetPort = {
      resolveSpaceAndLog: vi.fn().mockResolvedValue(missingLogTarget),
      loadAliasDictionaries: vi.fn().mockResolvedValue({ contacts: {}, vendors: {}, specs: {} }),
      loadDocumentTypeSchema: vi.fn().mockResolvedValue(archSchemaSnapshot),
      provisionFreshLog: vi.fn().mockResolvedValue({
        created: true,
        spreadsheetId: 'new-log-1',
        logName: '26E35 Submittal Log',
      }),
      writeLogBatch,
      verifyLiveHydration: vi.fn().mockResolvedValue({
        spreadsheetId: 'new-log-1',
        sheetName: 'Submittal Arch',
        entriesCount: 1,
        warnings: [],
        optionTableErrors: [],
      }),
    };

    const service = new LogMigrationService({ readSpreadsheetGrid: vi.fn() }, targetPort);
    const { plan } = await service.plan({
      inspection,
      basePlan: inspection.draftPlan,
      refinements: {
        targetMode: 'create',
        configWriteMode: 'replace',
        configOptions: {
          contacts: [
            { key: 'ACME', name: 'Acme Corp', properties: { key: 'ACME', name: 'Acme Corp' } },
          ],
          vendors: [],
        },
      },
    });

    // Baseline INC is retained in contacts alongside ACME
    expect(plan.configOptions.contacts?.map((c) => c.key)).toEqual(['INC', 'ACME']);
    expect(plan.configOptions.vendors).toEqual([]);

    const dryRunRes = await service.dryRun({ plan, inspection });
    expect(dryRunRes.status).toBe('passed');

    const applyRes = await service.apply({
      plan,
      inspection,
      expectedWarningManifest: dryRunRes.manifest,
      dryRunStatus: dryRunRes.status,
    });

    expect(applyRes.status).toBe('applied');
    expect(writeLogBatch).toHaveBeenCalledTimes(1);
    const writeReq = writeLogBatch.mock.calls[0]?.[0];
    expect(writeReq?.optionWrites).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceKey: 'contacts',
          mode: 'replace',
          items: expect.arrayContaining([
            expect.objectContaining({ key: 'INC' }),
            expect.objectContaining({ key: 'ACME' }),
          ]),
        }),
        expect.objectContaining({
          sourceKey: 'vendors',
          mode: 'replace',
          items: [],
        }),
      ])
    );
  });

  it('apply forwards writeMode replace-tab and allowNonEmpty: true, and rejects mismatched targetMode override', async () => {
    const inspection = makeApplyFixture({ target: readyTarget });
    const writeLogBatch = vi.fn().mockResolvedValue({
      spreadsheetId: readyTarget.spreadsheetId,
      sheetName: 'Submittal Arch',
      writtenRows: 1,
      groupCount: 1,
    });
    const targetPort: DocumentLogTargetPort = {
      resolveSpaceAndLog: vi.fn().mockResolvedValue(readyTarget),
      loadAliasDictionaries: vi.fn().mockResolvedValue({ contacts: {}, vendors: {}, specs: {} }),
      loadDocumentTypeSchema: vi.fn().mockResolvedValue(archSchemaSnapshot),
      readTargetLogEntries: vi.fn().mockResolvedValue([
        { rowNumber: 6, idGroup: '03 30 00-001-0', identityId: '03 30 00-001-0-260110-INC' },
      ]),
      writeLogBatch,
      verifyLiveHydration: vi.fn().mockResolvedValue({
        spreadsheetId: readyTarget.spreadsheetId,
        sheetName: 'Submittal Arch',
        entriesCount: 1,
        warnings: [],
        optionTableErrors: [],
      }),
    };

    const service = new LogMigrationService({ readSpreadsheetGrid: vi.fn() }, targetPort);
    const { plan } = await service.plan({
      inspection,
      basePlan: inspection.draftPlan,
      refinements: { targetMode: 'replace-tab' },
    });
    const dryRunRes = await service.dryRun({ plan, inspection });
    expect(dryRunRes.status).toBe('passed');

    // Freshness gate rejects mismatched --mode
    await expect(
      service.apply({
        plan,
        inspection,
        expectedWarningManifest: dryRunRes.manifest,
        dryRunStatus: dryRunRes.status,
        targetMode: 'merge',
      })
    ).rejects.toThrow(/targetMode/i);
    expect(writeLogBatch).not.toHaveBeenCalled();

    const applyRes = await service.apply({
      plan,
      inspection,
      expectedWarningManifest: dryRunRes.manifest,
      dryRunStatus: dryRunRes.status,
      targetMode: 'replace-tab',
    });

    expect(applyRes.status).toBe('applied');
    expect(writeLogBatch).toHaveBeenCalledWith(
      expect.objectContaining({
        writeMode: 'replace-tab',
        allowNonEmpty: true,
      })
    );
  });

  it('apply on merge defaults configWriteMode to additive, forwards writeMode merge, and surfaces skippedRows/skippedIdentityIds', async () => {
    const inspection = makeApplyFixture({ target: readyTarget });
    const writeLogBatch = vi.fn().mockResolvedValue({
      spreadsheetId: readyTarget.spreadsheetId,
      sheetName: 'Submittal Arch',
      writtenRows: 0,
      skippedRows: 1,
      skippedIdentityIds: ['03 30 00-001-0-260115-INC'],
      groupCount: 0,
    });
    const targetPort: DocumentLogTargetPort = {
      resolveSpaceAndLog: vi.fn().mockResolvedValue(readyTarget),
      loadAliasDictionaries: vi.fn().mockResolvedValue({ contacts: {}, vendors: {}, specs: {} }),
      loadDocumentTypeSchema: vi.fn().mockResolvedValue(archSchemaSnapshot),
      readTargetLogEntries: vi.fn().mockResolvedValue([
        { rowNumber: 6, idGroup: '03 30 00-001-0', identityId: '03 30 00-001-0-260115-INC' },
      ]),
      writeLogBatch,
      verifyLiveHydration: vi.fn().mockResolvedValue({
        spreadsheetId: readyTarget.spreadsheetId,
        sheetName: 'Submittal Arch',
        entriesCount: 1,
        warnings: [],
        optionTableErrors: [],
      }),
    };

    const service = new LogMigrationService({ readSpreadsheetGrid: vi.fn() }, targetPort);
    const { plan } = await service.plan({
      inspection,
      basePlan: inspection.draftPlan,
      refinements: { targetMode: 'merge' },
    });
    expect(plan.configWriteMode).toBe('additive');

    const dryRunRes = await service.dryRun({ plan, inspection });
    expect(dryRunRes.status).toBe('passed');

    const applyRes = await service.apply({
      plan,
      inspection,
      expectedWarningManifest: dryRunRes.manifest,
      dryRunStatus: dryRunRes.status,
      targetMode: 'merge',
    });

    expect(applyRes.status).toBe('applied');
    expect(applyRes.skippedRows).toBe(1);
    expect(applyRes.skippedIdentityIds).toEqual(['03 30 00-001-0-260115-INC']);
    expect(writeLogBatch).toHaveBeenCalledWith(
      expect.objectContaining({
        writeMode: 'merge',
        allowNonEmpty: true,
        optionWrites: expect.arrayContaining([
          expect.objectContaining({ mode: 'additive' }),
        ]),
      })
    );
  });

  it('dryRun with targetMode create passes when target.status is missing_log and blocks on missing_space, error, or ambiguous', async () => {
    const space = readyTarget.space;

    const createServiceForTarget = (target: TargetLogResolution) => {
      const targetPort: DocumentLogTargetPort = {
        resolveSpaceAndLog: vi.fn().mockResolvedValue(target),
        loadAliasDictionaries: vi.fn().mockResolvedValue({ contacts: {}, vendors: {}, specs: {} }),
        loadDocumentTypeSchema: vi.fn().mockResolvedValue(archSchemaSnapshot),
      };
      return new LogMigrationService({ readSpreadsheetGrid: vi.fn() }, targetPort);
    };

    const runDryRunForTarget = async (target: TargetLogResolution) => {
      const inspection = makeApplyFixture({ target });
      const service = createServiceForTarget(target);
      const { plan } = await service.plan({
        inspection,
        basePlan: inspection.draftPlan,
        refinements: { targetMode: 'create' },
      });
      return service.dryRun({ plan, inspection });
    };

    const missingLogRes = await runDryRunForTarget({
      status: 'missing_log',
      space,
      expectedFolderPath: '03-Submittals',
      message: 'No existing log found.',
    });
    expect(missingLogRes.status).toBe('passed');
    expect(missingLogRes.tier1Errors).toEqual([]);

    const missingSpaceRes = await runDryRunForTarget({
      status: 'missing_space',
      message: 'Space not found.',
    });
    expect(missingSpaceRes.status).toBe('blocked');
    expect(missingSpaceRes.tier1Errors).toContainEqual(
      expect.objectContaining({ code: 'target_log_unavailable', message: 'Space not found.' })
    );

    const errorRes = await runDryRunForTarget({
      status: 'error',
      message: 'Drive API error.',
    });
    expect(errorRes.status).toBe('blocked');
    expect(errorRes.tier1Errors).toContainEqual(
      expect.objectContaining({ code: 'target_log_unavailable', message: 'Drive API error.' })
    );

    const ambiguousRes = await runDryRunForTarget({
      status: 'ambiguous',
      space,
      candidates: [
        { id: 's1', name: 'Log 1', url: 'https://docs.google.com/spreadsheets/d/s1' },
        { id: 's2', name: 'Log 2', url: 'https://docs.google.com/spreadsheets/d/s2' },
      ],
      message: 'Multiple target logs found.',
    });
    expect(ambiguousRes.status).toBe('blocked');
    expect(ambiguousRes.tier1Errors).toContainEqual(
      expect.objectContaining({ code: 'ambiguous_target_log', message: 'Multiple target logs found.' })
    );
  });
});
