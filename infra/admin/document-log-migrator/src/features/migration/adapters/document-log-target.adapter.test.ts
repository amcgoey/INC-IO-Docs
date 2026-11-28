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
      { rowNumber: 5, identityId: '071200-001-0-260115-1-INC', idGroup: '071200-001' },
    ]);
  });
});
