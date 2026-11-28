import { describe, it, expect, vi } from 'vitest';
import { DocumentLogTargetAdapter, type TargetSpaceLookupPort, type TargetDocumentLogPort } from './document-log-target.adapter';

describe('DocumentLogTargetAdapter', () => {
  const space = {
    id: 'space-1',
    typeId: 'projects',
    name: '26E35 Project',
    abstractStorageId: 'drive-1',
  };

  it('resolves ready DocumentSpace and DocumentLog with _Config option tables', async () => {
    const spaceLookup: TargetSpaceLookupPort = {
      findSpace: vi.fn().mockResolvedValue(space),
    };
    const logPort: TargetDocumentLogPort = {
      resolveLog: vi.fn().mockResolvedValue({
        status: 'resolved',
        candidate: {
          id: 'log-1',
          name: '26E35 Project Document Log',
          webViewLink: 'https://docs.google.com/spreadsheets/d/log-1',
        },
        candidates: [
          {
            id: 'log-1',
            name: '26E35 Project Document Log',
            webViewLink: 'https://docs.google.com/spreadsheets/d/log-1',
          },
        ],
      }),
      readOptionTables: vi.fn().mockResolvedValue({
        status: 'ready',
        spreadsheetId: 'log-1',
        tables: {
          statuses: {
            status: 'ready',
            tuples: [{ key: 'Open', properties: { key: 'Open' } }],
          },
          actions: {
            status: 'ready',
            tuples: [{ key: 'REC', name: 'Received', properties: { key: 'REC', name: 'Received' } }],
          },
        },
      }),
    };

    const adapter = new DocumentLogTargetAdapter(
      spaceLookup,
      logPort,
      vi.fn().mockResolvedValue({ contacts: { INC: ['@inc.nyc'] } })
    );

    const res = await adapter.resolveSpaceAndLog({
      spaceNameOrId: '26E35',
      documentTypeKey: 'submittal-arch',
    });

    expect(res.status).toBe('ready');
    if (res.status === 'ready') {
      expect(res.spreadsheetId).toBe('log-1');
      expect(res.optionTables.statuses).toHaveLength(1);
      expect(res.optionTables.actions[0]?.key).toBe('REC');
    }

    const aliases = await adapter.loadAliasDictionaries(['contacts']);
    expect(aliases.contacts?.INC).toEqual(['@inc.nyc']);
  });

  it('initializes schemaRegistry before calling documentLogPort.resolveLog in resolveSpaceAndLog', async () => {
    const callOrder: string[] = [];
    const spaceLookup: TargetSpaceLookupPort = {
      findSpace: vi.fn().mockResolvedValue(space),
    };
    const logPort: TargetDocumentLogPort = {
      resolveLog: vi.fn().mockImplementation(async () => {
        callOrder.push('resolveLog');
        return {
          status: 'missing',
          expectedFolderPath: '1 Admin',
        };
      }),
      readOptionTables: vi.fn(),
    };
    const schemaRegistry = {
      initialize: vi.fn().mockImplementation(async () => {
        callOrder.push('initialize');
      }),
      getDocumentLogSchema: vi.fn(),
      getTargetSchema: vi.fn(),
    };

    const adapter = new DocumentLogTargetAdapter(
      spaceLookup,
      logPort,
      vi.fn(),
      schemaRegistry
    );

    const res = await adapter.resolveSpaceAndLog({
      spaceNameOrId: '26E35',
      documentTypeKey: 'submittal-arch',
    });

    expect(res.status).toBe('missing_log');
    expect(callOrder).toEqual(['initialize', 'resolveLog']);
    expect(schemaRegistry.initialize).toHaveBeenCalledTimes(1);
  });

  it('preserves flat option tuple properties (e.g., folder, suffix, order) returned by parseOptionTableEntry', async () => {
    const spaceLookup: TargetSpaceLookupPort = {
      findSpace: vi.fn().mockResolvedValue(space),
    };
    const logPort: TargetDocumentLogPort = {
      resolveLog: vi.fn().mockResolvedValue({
        status: 'resolved',
        candidate: {
          id: 'log-1',
          name: '26E35 Project Document Log',
          webViewLink: 'https://docs.google.com/spreadsheets/d/log-1',
        },
        candidates: [
          {
            id: 'log-1',
            name: '26E35 Project Document Log',
            webViewLink: 'https://docs.google.com/spreadsheets/d/log-1',
          },
        ],
      }),
      readOptionTables: vi.fn().mockResolvedValue({
        status: 'ready',
        spreadsheetId: 'log-1',
        tables: {
          actions: {
            status: 'ready',
            tuples: [{ key: 'REC', name: 'Received', suffix: '', order: '1' }],
          },
          csiDivisions: {
            status: 'ready',
            tuples: [{ key: '01', folder: '01 General' }],
          },
        },
      }),
    };

    const adapter = new DocumentLogTargetAdapter(spaceLookup, logPort, vi.fn());
    const res = await adapter.resolveSpaceAndLog({
      spaceNameOrId: '26E35',
      documentTypeKey: 'submittal-arch',
    });

    expect(res.status).toBe('ready');
    if (res.status === 'ready') {
      expect(res.optionTables.actions[0]?.properties).toEqual({
        key: 'REC',
        name: 'Received',
        suffix: '',
        order: '1',
      });
      expect(res.optionTables.csiDivisions[0]?.properties).toEqual({
        key: '01',
        folder: '01 General',
      });
    }
  });

  it('surfaces ambiguous DocumentSpace with 2+ logs', async () => {
    const spaceLookup: TargetSpaceLookupPort = {
      findSpace: vi.fn().mockResolvedValue(space),
    };
    const logPort: TargetDocumentLogPort = {
      resolveLog: vi.fn().mockResolvedValue({
        status: 'ambiguous',
        candidates: [
          { id: 'log-1', name: 'Log A', webViewLink: 'https://docs.google.com/spreadsheets/d/log-1' },
          { id: 'log-2', name: 'Log B', webViewLink: 'https://docs.google.com/spreadsheets/d/log-2' },
        ],
      }),
      readOptionTables: vi.fn(),
    };

    const adapter = new DocumentLogTargetAdapter(spaceLookup, logPort, vi.fn());
    const res = await adapter.resolveSpaceAndLog({
      spaceNameOrId: '26E35',
      documentTypeKey: 'submittal-arch',
    });

    expect(res.status).toBe('ambiguous');
    if (res.status === 'ambiguous') {
      expect(res.candidates).toHaveLength(2);
    }
    expect(logPort.readOptionTables).not.toHaveBeenCalled();
  });

  it('loads DocumentTypeSchemaSnapshot from LogSchemaRegistryPort and reads target log entries', async () => {
    const spaceLookup: TargetSpaceLookupPort = {
      findSpace: vi.fn().mockResolvedValue(space),
    };
    const logPort: TargetDocumentLogPort = {
      resolveLog: vi.fn(),
      readOptionTables: vi.fn(),
      readLog: vi.fn().mockResolvedValue({
        spreadsheetId: 'log-1',
        sheetName: 'Submittal Arch',
        warnings: [],
        entries: [
          {
            rowNumber: 5,
            valid: true,
            document: {
              id: '071200-001-0-260115-1-INC',
              idGroup: '071200-001',
              data: { section: '071200', number: '001' },
            },
          },
        ],
      }),
    };
    const schemaRegistry = {
      initialize: vi.fn().mockResolvedValue(undefined),
      getDocumentLogSchema: vi.fn().mockReturnValue({
        provider: 'google_sheets',
        target: { sheetName: 'Submittal Arch', rangeName: 'Log_Submittal_Arch', extentMarker: '<--->', groupDividerMarker: '---' },
        grouping: { groupBy: 'idGroup', sortBy: 'id', groupSortOrder: 'asc', rowSortOrder: 'asc', duplicatePolicy: 'insert' },
        columns: {},
        historyDisplay: { topLabel: '', text: '', bottomLabel: '' },
      }),
      getTargetSchema: vi.fn().mockReturnValue({
        fields: [{ key: 'section', name: 'Section', type: 'string', required: true, pattern: '^\\d{6}$' }],
        identity: { idGroup: '{{section}}-{{number}}', id: '{{section}}-{{number}}-{{revision}}-{{date}}-{{action.order}}-{{contact.key}}' },
      }),
    };

    const adapter = new DocumentLogTargetAdapter(spaceLookup, logPort, vi.fn(), schemaRegistry);
    const snapshot = await adapter.loadDocumentTypeSchema('submittal-arch');
    expect(snapshot).toMatchObject({
      documentTypeKey: 'submittal-arch',
      grouping: { groupBy: 'idGroup', sortBy: 'id' },
      identity: { idGroup: '{{section}}-{{number}}' },
    });
    expect(snapshot?.fields[0]?.key).toBe('section');

    const entries = await adapter.readTargetLogEntries({
      documentTypeKey: 'submittal-arch',
      space,
      selectedLogId: 'log-1',
    });
    expect(entries).toEqual([
      {
        rowNumber: 5,
        identityId: '071200-001-0-260115-1-INC',
        idGroup: '071200-001',
        data: { section: '071200', number: '001' },
      },
    ]);
  });

  it('delegates provisionFreshLog to copyLog, writeLogBatch to DocumentLogBulkAdminPort, and verifyLiveHydration to readOptionTables + readLog', async () => {
    const spaceLookup: TargetSpaceLookupPort = {
      findSpace: vi.fn().mockResolvedValue(space),
    };
    const logPort: TargetDocumentLogPort = {
      resolveLog: vi.fn(),
      copyLog: vi.fn().mockResolvedValue({
        created: true,
        candidate: { id: 'new-log-1', name: '26E35 Project Document Log' },
        folderPath: '3 Submittals',
      }),
      readOptionTables: vi.fn().mockResolvedValue({
        status: 'ready',
        spreadsheetId: 'new-log-1',
        tables: {
          statuses: { status: 'ready', tuples: [{ key: 'Open', properties: { key: 'Open' } }] },
          contacts: { status: 'config_error', tuples: [], errorMessage: 'Missing ---' },
        },
      }),
      readLog: vi.fn().mockResolvedValue({
        spreadsheetId: 'new-log-1',
        sheetName: 'Submittal Arch',
        entries: [
          {
            rowNumber: 6,
            valid: true,
            document: { type: 'submittal-arch', id: '071200-001-0-260115-1-INC', idGroup: '071200-001', data: {} },
          },
        ],
        warnings: [{ rowNumber: 6, field: 'title', message: 'Field "title" (Title) is required.' }],
      }),
    };
    const bulkAdminPort = {
      writeLogBatch: vi.fn().mockResolvedValue({
        spreadsheetId: 'new-log-1',
        sheetName: 'Submittal Arch',
        writtenRows: 1,
        groupCount: 1,
      }),
    };

    const adapter = new DocumentLogTargetAdapter(
      spaceLookup,
      logPort,
      vi.fn(),
      undefined,
      bulkAdminPort
    );

    const provisioned = await adapter.provisionFreshLog({ space });
    expect(provisioned).toEqual({
      created: true,
      spreadsheetId: 'new-log-1',
      logName: '26E35 Project Document Log',
    });

    const batchRes = await adapter.writeLogBatch({
      documentTypeKey: 'submittal-arch',
      space,
      selectedLogId: 'new-log-1',
      items: [{ document: { type: 'submittal-arch', space, data: { status: 'Open' } } }],
      allowNonEmpty: false,
    });
    expect(batchRes.writtenRows).toBe(1);
    expect(bulkAdminPort.writeLogBatch).toHaveBeenCalledTimes(1);

    const verifyRes = await adapter.verifyLiveHydration({
      documentTypeKey: 'submittal-arch',
      space,
      selectedLogId: 'new-log-1',
    });
    expect(verifyRes.entriesCount).toBe(1);
    expect(verifyRes.warnings).toHaveLength(1);
    expect(verifyRes.optionTableErrors).toEqual([
      { sourceKey: 'contacts', errorMessage: 'Missing ---' },
    ]);
  });

  it('maps optionWrites via DocumentLogSchema.optionBindings (including mode, validationRangeName, endMarker, and columns) when calling bulkAdminPort.writeLogBatch', async () => {
    const spaceLookup: TargetSpaceLookupPort = {
      findSpace: vi.fn().mockResolvedValue(space),
    };
    const logPort: TargetDocumentLogPort = {
      resolveLog: vi.fn(),
      readOptionTables: vi.fn(),
    };
    const schemaRegistry = {
      initialize: vi.fn().mockResolvedValue(undefined),
      getDocumentLogSchema: vi.fn().mockReturnValue({
        provider: 'google_sheets',
        target: { sheetName: 'Submittal Arch', rangeName: 'Log_Submittal_Arch', extentMarker: '<--->', groupDividerMarker: '---' },
        grouping: { groupBy: 'idGroup', sortBy: 'id', groupSortOrder: 'asc', rowSortOrder: 'asc', duplicatePolicy: 'insert' },
        columns: {},
        optionBindings: {
          contacts: {
            sheetName: '_Config Submittal Arch',
            rangeName: 'Options_Submittal_Arch_Contacts',
            validationRangeName: 'Validation_Submittal_Arch_Contacts',
            endMarker: '---',
            columns: { Contact: 'key', Name: 'name' },
          },
        },
      }),
      getTargetSchema: vi.fn().mockReturnValue({ fields: [], identity: {} }),
    };
    const bulkAdminPort = {
      writeLogBatch: vi.fn().mockResolvedValue({
        spreadsheetId: 'log-1',
        sheetName: 'Submittal Arch',
        writtenRows: 0,
        groupCount: 0,
      }),
    };

    const adapter = new DocumentLogTargetAdapter(
      spaceLookup,
      logPort,
      vi.fn(),
      schemaRegistry,
      bulkAdminPort
    );

    await adapter.writeLogBatch({
      documentTypeKey: 'submittal-arch',
      space,
      selectedLogId: 'log-1',
      items: [],
      allowNonEmpty: false,
      optionWrites: [
        {
          sourceKey: 'contacts',
          mode: 'replace',
          items: [{ key: 'INC', name: 'INC Architecture', properties: { key: 'INC', name: 'INC Architecture' } }],
        },
      ],
    });

    expect(bulkAdminPort.writeLogBatch).toHaveBeenCalledWith(
      expect.objectContaining({
        optionWrites: [
          {
            sheetName: '_Config Submittal Arch',
            rangeName: 'Options_Submittal_Arch_Contacts',
            validationRangeName: 'Validation_Submittal_Arch_Contacts',
            endMarker: '---',
            columns: { Contact: 'key', Name: 'name' },
            mode: 'replace',
            items: [{ key: 'INC', values: { key: 'INC', name: 'INC Architecture' } }],
          },
        ],
      })
    );
  });

  it('forwards writeMode and returns skippedRows and skippedIdentityIds from bulkAdminPort.writeLogBatch', async () => {
    const bulkAdminPort = {
      writeLogBatch: vi.fn().mockResolvedValue({
        spreadsheetId: 'log-1',
        sheetName: 'Log_Submittal_Arch',
        writtenRows: 2,
        skippedRows: 1,
        skippedIdentityIds: ['03 30 00-001-0-260115-INC'],
        groupCount: 1,
      }),
    };

    const adapter = new DocumentLogTargetAdapter(
      {
        findSpace: vi.fn(),
      },
      {
        resolveLog: vi.fn(),
        copyLog: vi.fn(),
        readOptionTables: vi.fn(),
        readLog: vi.fn(),
      },
      vi.fn(),
      undefined,
      bulkAdminPort
    );

    const res = await adapter.writeLogBatch({
      documentTypeKey: 'submittal-arch',
      space,
      selectedLogId: 'log-1',
      items: [],
      writeMode: 'merge',
      allowNonEmpty: true,
    });

    expect(bulkAdminPort.writeLogBatch).toHaveBeenCalledWith(
      expect.objectContaining({
        writeMode: 'merge',
        allowNonEmpty: true,
      })
    );
    expect(res.skippedRows).toBe(1);
    expect(res.skippedIdentityIds).toEqual(['03 30 00-001-0-260115-INC']);
  });
});
